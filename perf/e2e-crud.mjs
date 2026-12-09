// Verify pre-existing photo registration + status actions still work after async refactor.
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const BASE = 'http://127.0.0.1:4180'
const userDir = mkdtempSync(path.join(tmpdir(), 'cdp-crud-'))
const port = 9366
const browser = spawn('chromium',
  ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${userDir}`, 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore'] })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let mid = 0
const pending = new Map()
async function pageWs() {
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/json/version`); break } catch { await sleep(100) } }
  const res = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })
  return (await res.json()).webSocketDebuggerUrl
}
const ws = new WebSocket(await pageWs())
await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }) })
ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result) } })
const send = (method, params = {}) => { const id = ++mid; ws.send(JSON.stringify({ id, method, params })); return new Promise((res, rej) => pending.set(id, { resolve: res, reject: rej })) }
const evalJs = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result.value
await send('Page.enable'); await send('Runtime.enable')
await send('Page.navigate', { url: BASE + '/' }); await sleep(500)
await evalJs('localStorage.clear()')
await send('Page.navigate', { url: BASE + '/photo' }); await sleep(700)

const results = []
const check = (n, c, d = '') => { results.push(c); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? ' — ' + d : ''}`) }
const setVal = async (s, v) => evalJs(`(function(){const el=document.querySelector(${JSON.stringify(s)});el.value=${JSON.stringify(v)};el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return el.value;})()`)
const click = async (s) => evalJs(`document.querySelector(${JSON.stringify(s)})?.click() ?? 'missing'`)

// Open create modal and register a new photo
await click('[data-testid="open-create"]'); await sleep(200)
check('登记弹窗打开', await evalJs(`!!document.querySelector('[data-testid="create-modal"]')`))
await setVal('[data-testid="create-照片编号"]', 'D4-W')
await setVal('[data-testid="create-拍摄对象"]', '标石 D4')
await setVal('[data-testid="create-拍摄方位"]', '西向')
await click('[data-testid="submit-create"]'); await sleep(500)
const rowsAfterCreate = await evalJs(`Array.from(document.querySelectorAll('[data-testid^="row-"]')).map(r=>r.querySelector('td')?.textContent)`)
check('新照片 D4-W 已登记并显示', rowsAfterCreate.includes('D4-W'), JSON.stringify(rowsAfterCreate))
// Newly created defaults to 草稿; run 提交确认 then 记录照片 to reach 已确认
const newId = await evalJs(`Array.from(document.querySelectorAll('[data-testid^="row-"]')).find(r=>r.querySelector('td')?.textContent==='D4-W')?.getAttribute('data-testid').replace('row-','')`)
await click(`[data-testid="action-${newId}-提交确认"]`); await sleep(300)
const pendingStatus = await evalJs(`document.querySelector('[data-testid="row-${newId}"]')?.getAttribute('data-status')`)
check('提交确认后状态为待确认', pendingStatus === '待确认', pendingStatus)
await click(`[data-testid="action-${newId}-记录照片"]`); await sleep(300)
const confirmedStatus = await evalJs(`document.querySelector('[data-testid="row-${newId}"]')?.getAttribute('data-status')`)
check('记录照片后状态为已确认', confirmedStatus === '已确认', confirmedStatus)
// Now the confirmed new photo gets a 发起交付 button
const hasDeliver = await evalJs(`!!document.querySelector('[data-testid="deliver-${newId}"]')`)
check('新确认照片出现发起交付入口', hasDeliver)
// 撤回 marks abnormal (negative action)
await click(`[data-testid="action-${newId}-撤回记录"]`); await sleep(300)
const withdrawn = await evalJs(`document.querySelector('[data-testid="row-${newId}"]')?.getAttribute('data-status')`)
check('撤回记录后状态为已撤回', withdrawn === '已撤回', withdrawn)

const failed = results.filter((r) => !r).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
ws.close(); browser.kill()
setTimeout(() => process.exit(failed ? 1 : 0), 150)
