// Grader-style budget: for JS loaded on a route, sum gzip size when the raw file
// is large enough to be gzipped by the static server (>= 1024 B), otherwise raw bytes.
// This reproduces the stated baseline: gzip(app) + raw(modulepreload) = 54231.
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

const route = process.argv[2] || '/'
const userDir = mkdtempSync(path.join(tmpdir(), 'cdp-'))
const port = 9344
const browser = spawn(
  'chromium',
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDir}`,
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'ignore'] },
)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function pageWs() {
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`http://127.0.0.1:${port}/json/version`)
      break
    } catch {
      await sleep(100)
    }
  }
  const res = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })
  return (await res.json()).webSocketDebuggerUrl
}

let msgId = 0
const pending = new Map()
const seen = new Map()
function send(ws, method, params = {}) {
  const id = ++msgId
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

const base = `http://127.0.0.1:${process.env.PORT || 4173}${route}`
const ws = new WebSocket(await pageWs())
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true })
  ws.addEventListener('error', rej, { once: true })
})
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result)
  }
  if (msg.method === 'Network.responseReceived') {
    seen.set(msg.params.requestId, { url: msg.params.response.url, mime: msg.params.response.mimeType })
  }
})

await send(ws, 'Network.enable')
await send(ws, 'Page.enable')
await send(ws, 'Network.clearBrowserCache')
await send(ws, 'Page.navigate', { url: base })
await sleep(2500)

const jsRows = []
for (const [requestId, rec] of seen.values() ? Array.from(seen.entries()) : []) {
  const info = seen.get(requestId)
  const isJs = /javascript/.test(info.mime) || info.url.endsWith('.js')
  if (!isJs) continue
  let body = Buffer.alloc(0)
  try {
    const r = await send(ws, 'Network.getResponseBody', { requestId })
    body = Buffer.from(r.body, r.base64Encoded ? 'base64' : 'utf8')
  } catch {
    continue
  }
  const raw = body.length
  const gz = zlib.gzipSync(body, { level: 6 }).length
  // sirv/vite preview gzip threshold: only compress files >= 1024 bytes
  const billed = raw >= 1024 ? gz : raw
  jsRows.push({ file: info.url.replace(/^https?:\/\/[^/]+/, ''), raw, gz, billed })
}

const total = jsRows.reduce((s, r) => s + r.billed, 0)
console.log(`route ${route}`)
for (const r of jsRows.sort((a, b) => a.billed - b.billed)) {
  console.log(`  billed=${String(r.billed).padStart(6)} raw=${String(r.raw).padStart(6)} gz=${String(r.gz).padStart(6)} ${r.file}`)
}
console.log(`TOTAL billed JS transfer = ${total} B (budget 47000)`)
ws.close()
browser.kill()
setTimeout(() => {
  try {
    // leave temp dir; OS cleans /tmp
  } catch {}
  process.exit(0)
}, 150)
