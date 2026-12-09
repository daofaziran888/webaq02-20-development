// Measure network transfer for a fresh Chromium load via CDP.
// Usage: node measure.mjs <url> [--until=load|networkIdle]
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

const url = process.argv[2]
if (!url) {
  console.error('need url')
  process.exit(1)
}
const userDir = mkdtempSync(path.join(tmpdir(), 'cdp-'))
const port = 9333
const browser = spawn(
  'chromium',
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDir}`,
    '--disable-application-cache',
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'ignore'] },
)

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function getWsUrl() {
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`http://127.0.0.1:${port}/json/version`)
      break
    } catch {
      await sleep(100)
    }
  }
  // page-level target so domain commands (Network.enable) are available
  const res = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
    method: 'PUT',
  })
  const json = await res.json()
  return json.webSocketDebuggerUrl
}

let msgId = 0
const pending = new Map()
const responses = new Map()

function send(ws, method, params = {}) {
  const id = ++msgId
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

async function main() {
  const wsUrl = await getWsUrl()
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  ws.addEventListener('message', async (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(JSON.stringify(msg.error)))
      else resolve(msg.result)
      return
    }
    if (msg.method === 'Network.responseReceived') {
      responses.set(msg.params.requestId, { meta: msg.params.response, body: null })
    }
    if (msg.method === 'Network.loadingFinished') {
      const rec = responses.get(msg.params.requestId)
      if (rec) rec.encoded = msg.params.encodedDataLength
    }
  })

  await send(ws, 'Network.enable')
  await send(ws, 'Page.enable')
  await send(ws, 'Network.clearBrowserCache')
  await send(ws, 'Page.navigate', { url })
  // wait for network to settle
  await sleep(2500)

  const rows = []
  for (const [requestId, rec] of responses) {
    let body = Buffer.alloc(0)
    try {
      const r = await send(ws, 'Network.getResponseBody', { requestId })
      body = Buffer.from(r.body, r.base64Encoded ? 'base64' : 'utf8')
    } catch {
      // body may be unavailable
    }
    const isJs = /javascript/.test(rec.meta.mimeType) || rec.meta.url.endsWith('.js')
    rows.push({
      url: rec.meta.url.replace(/^https?:\/\/[^/]+/, ''),
      mime: rec.meta.mimeType,
      status: rec.meta.status,
      encoding: rec.meta.headers['content-encoding'] || '',
      encoded: rec.encoded ?? 0,
      raw: body.length,
      gzipNode: isJs ? zlib.gzipSync(body, { level: 6 }).length : 0,
      isJs,
    })
  }

  const js = rows.filter((r) => r.isJs)
  const report = {
    url,
    jsCount: js.length,
    jsEncodedWire: js.reduce((s, r) => s + r.encoded, 0),
    jsRawBody: js.reduce((s, r) => s + r.raw, 0),
    jsGzipNodeSum: js.reduce((s, r) => s + r.gzipNode, 0),
    allEncodedWire: rows.reduce((s, r) => s + r.encoded, 0),
    allRawBody: rows.reduce((s, r) => s + r.raw, 0),
  }
  console.log(JSON.stringify(report, null, 2))
  console.log('--- JS resources ---')
  for (const r of js) {
    console.log(
      `${r.encoded}\traw=${r.raw}\tgzip=${r.gzipNode}\tenc=${r.encoding || '-'}\t${r.url}`,
    )
  }
  ws.close()
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => {
    browser.kill()
    setTimeout(() => {
      try {
        rmSync(userDir, { recursive: true, force: true })
      } catch {
        // best-effort cleanup
      }
      process.exit(process.exitCode || 0)
    }, 150)
  })
