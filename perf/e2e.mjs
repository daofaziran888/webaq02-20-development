// End-to-end browser check for the photo-delivery narrative.
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const BASE = 'http://127.0.0.1:4180'
const userDir = mkdtempSync(path.join(tmpdir(), 'cdp-e2e-'))
const port = 9355
const browser = spawn(
  'chromium',
  ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${userDir}`, 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore'] },
)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let mid = 0
const pending = new Map()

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

const ws = new WebSocket(await pageWs())
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true })
  ws.addEventListener('error', rej, { once: true })
})
const events = []
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result)
  } else if (msg.method) {
    events.push(msg)
  }
})
const send = (method, params = {}) => {
  const id = ++mid
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((res, rej) => pending.set(id, { resolve: res, reject: rej }))
}
const evalJs = async (expression) =>
  (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value

await send('Page.enable')
await send('Runtime.enable')

// 每次运行都清空本地存储，避免上一轮的交付/受理残留
await goto('/')
await evalJs(`localStorage.clear()`)

const results = []
function check(name, cond, detail = '') {
  results.push({ name, pass: Boolean(cond), detail })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

async function goto(route) {
  await send('Page.navigate', { url: BASE + route })
  await sleep(700)
}
const text = async (sel) =>
  evalJs(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`)
const count = async (sel) => evalJs(`document.querySelectorAll(${JSON.stringify(sel)}).length`)
const setVal = async (sel, val) =>
  evalJs(`(function(){const el=document.querySelector(${JSON.stringify(sel)});el.value=${JSON.stringify(val)};el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return el.value;})()`)
const click = async (sel) =>
  evalJs(`document.querySelector(${JSON.stringify(sel)})?.click() ?? 'missing'`)

// ---------- 1. 首屏种子照片存在 ----------
await goto('/photo')
await sleep(300)
const seedIds = await evalJs(`Array.from(document.querySelectorAll('[data-testid^="row-"]')).map(r=>r.querySelector('td')?.textContent)`)
check('照片工作台渲染含 D4-E / D4-N / D40-N', ['D4-E', 'D4-N', 'D40-N'].every((x) => seedIds.includes(x)), JSON.stringify(seedIds))

// ---------- 2. 精确过滤：填「标石 D4」下载清单不含 D40 ----------
await setVal('[data-testid="filter-拍摄对象"]', '标石 D4')
await click('[data-testid="query"]')
await sleep(300)
const filtered = await evalJs(`Array.from(document.querySelectorAll('[data-testid^="row-"]')).map(r=>r.querySelector('td')?.textContent)`)
check('过滤「标石 D4」只显示 D4 三张照片', filtered.length === 3 && !filtered.includes('D40-N'), JSON.stringify(filtered))

// 拦截下载，读取 CSV 内容
const csv = await evalJs(`(async function(){
  let captured = null
  const NativeBlob = window.Blob
  const SpyBlob = function(parts, opts){
    captured = parts.map(p => String(p)).join('')
    return new NativeBlob(parts, opts)
  }
  SpyBlob.prototype = NativeBlob.prototype
  window.Blob = SpyBlob
  const origClick = HTMLAnchorElement.prototype.click
  HTMLAnchorElement.prototype.click = function(){}
  document.querySelector('[data-testid="export"]').click()
  await new Promise(r=>setTimeout(r,200))
  window.Blob = NativeBlob
  HTMLAnchorElement.prototype.click = origClick
  return captured
})()`)
check('photo.csv 含 D4-E 且不含 D40-N', csv.includes('D4-E') && !csv.includes('D40-N'), csv.split('\n').length + ' 行')

// ---------- 3. 从已确认照片 D4-E 发起交付 ----------
await click('[data-testid="reset"]')
await sleep(300)
const hasDeliverBtn = await count('[data-testid^="deliver-"]')
check('已确认照片出现「发起交付」按钮', hasDeliverBtn >= 1, `${hasDeliverBtn} 个`)
await click('[data-testid="deliver-4"]') // id 4 = D4-E
await sleep(800)
const url1 = await evalJs('location.pathname')
check('发起后跳转到交付接件页', url1 === '/photo-deliveries', url1)
const deliveryCount = await count('[data-testid^="delivery-DLV"]')
check('生成一轮交付单', deliveryCount === 1, `${deliveryCount} 单`)
const deliveryId = await evalJs(`document.querySelector('[data-testid^="delivery-DLV"]')?.getAttribute('data-testid').replace('delivery-','')`)
const firstRow = await evalJs(`document.querySelector('[data-testid^="delivery-DLV"]')?.textContent`)
check('交付单由 D4-E 发起、对象为标石 D4、含东向可接件', firstRow.includes('D4-E') && firstRow.includes('标石 D4') && firstRow.includes('东向'), firstRow)

// ---------- 4. 同一标石再发起（D4-S）→ 接续原交付，不新建 ----------
await setVal('[data-testid="new-delivery-photo"]', 'D4-S')
await click('[data-testid="initiate-delivery"]')
await sleep(400)
const stillOne = await count('[data-testid^="delivery-DLV"]')
check('同标石再次发起接续原交付，不产生第二单', stillOne === 1, `${stillOne} 单`)

// ---------- 5. 复核接件：东向先到，北向在途不可确认 ----------
// 通过 UI 把 D4-N 登记为在途（模拟发送途中、尚未取得可接件资格）
await click(`[data-testid="arrive-${deliveryId}"]`)
await sleep(300)
await setVal('[data-testid="arrive-photo"]', 'D4-N')
await setVal('[data-testid="arrive-status"]', '在途')
await click('[data-testid="arrive-confirm"]')
await sleep(400)
// 整页刷新后内存缓存从 localStorage 重建，再打开复核弹窗
await goto('/photo-deliveries')
await click(`[data-testid="open-${deliveryId}"]`)
await sleep(400)
const modalOpen = await count('[data-testid="reconcile-modal"]')
check('复核接件弹窗打开', modalOpen === 1)
const inTransitNote = await text('[data-testid="in-transit-note"]')
check('北向在途时提示留补、不可确认', Boolean(inTransitNote) && inTransitNote.includes('D4-N'), inTransitNote)
const northDisabled = await evalJs(`document.querySelector('[data-testid="pick-D4-N"]')?.disabled`)
check('在途 D4-N 勾选框禁用', northDisabled === true)
const eastPickable = await evalJs(`document.querySelector('[data-testid="pick-D4-E"]')?.disabled`)
check('东向 D4-E 可勾选受理', eastPickable === false)
// 默认勾选所有可接件未受理（此时仅东向）
await click('[data-testid="confirm-accept"]')
await sleep(400)
const accepted = await evalJs(`localStorage.getItem('survey-field-desk:photo-deliveries')`)
const parsed = JSON.parse(accepted).find((d) => d.id === deliveryId)
check('只受理东向，受理快照仅 D4-E', parsed.lastAcceptedPhotoIds.join() === 'D4-E' && parsed.directions.find((d) => d.photoId === 'D4-N').accepted === false, JSON.stringify(parsed.lastAcceptedPhotoIds))

// ---------- 6. 北向送达取得可接件资格，交付回到部分受理 ----------
await goto('/photo-deliveries')
await click(`[data-testid="arrive-${deliveryId}"]`)
await sleep(300)
await setVal('[data-testid="arrive-photo"]', 'D4-N')
await click('[data-testid="arrive-confirm"]')
await sleep(400)
const afterArrive = JSON.parse((await evalJs(`localStorage.getItem('survey-field-desk:photo-deliveries')`))).find((d) => d.id === deliveryId)
check('北向送达后状态为部分受理，且未被自动受理', afterArrive.status === '部分受理' && afterArrive.directions.find((d) => d.photoId === 'D4-N').accepted === false, afterArrive.status)

// ---------- 7. D40-N 不能填补 D4 北向 ----------
await click(`[data-testid="arrive-${deliveryId}"]`)
await sleep(300)
await setVal('[data-testid="arrive-photo"]', 'D40-N')
await click('[data-testid="arrive-confirm"]')
await sleep(400)
const errMsg = await evalJs(`document.querySelector('.error-text')?.textContent ?? ''`)
check('D40-N 被拒绝（不属于标石 D4）', errMsg.includes('不属于拍摄对象'), errMsg)

// ---------- 8. 复核：受理凭据与实收一致 ----------
await click(`[data-testid="open-${deliveryId}"]`)
await sleep(400)
const evidenceOk = await text('[data-testid="evidence-ok"]')
check('重新复核显示受理凭据一致', Boolean(evidenceOk), evidenceOk)

// ---------- 9. 方位清单文件内容 ----------
const manifest = await evalJs(`(async function(){
  let captured=null
  const NB=window.Blob
  const SB=function(parts,opts){captured=parts.map(p=>String(p)).join('');return new NB(parts,opts)}
  SB.prototype=NB.prototype
  window.Blob=SB
  const ac=HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click=function(){}
  document.querySelector(${JSON.stringify(`[data-testid="manifest-${deliveryId}"]`)}).click()
  await new Promise(r=>setTimeout(r,200))
  window.Blob=NB; HTMLAnchorElement.prototype.click=ac
  return captured
})()`)
check('方位清单含发起照片与逐方位状态', manifest.includes('发起照片编号') && manifest.includes('D4-E') && manifest.includes('北向') && manifest.includes('东向'), manifest.split('\n').length + ' 行')

// ---------- 10. 完成北向受理，整单办结 ----------
await goto('/photo-deliveries')
await click(`[data-testid="open-${deliveryId}"]`)
await sleep(400)
await click('[data-testid="confirm-accept"]')
await sleep(400)
const finalState = JSON.parse((await evalJs(`localStorage.getItem('survey-field-desk:photo-deliveries')`))).find((d) => d.id === deliveryId)
check('补受理北向后整单已受理，快照含两个方位', finalState.status === '已受理' && finalState.lastAcceptedPhotoIds.sort().join() === 'D4-E,D4-N', finalState.status)

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
ws.close()
browser.kill()
setTimeout(() => process.exit(failed.length ? 1 : 0), 150)
