// @ts-nocheck
/**
 * 标石方位交付（照片 → 成果归档）关键链路测试。
 * 覆盖：单张已确认照片发起、D4/D40 精确过滤、逐方位受理、
 * 在途补拍不可确认、受理快照复核、同一标石只允许一轮在途交付。
 */
import { describe, it, expect, beforeEach } from 'vitest'

import { resetRows, listRows } from '../data/local-store'
import { resetDeliveries, allDeliveries } from '../data/delivery-store'
import {
  listEntries,
  filterRows,
  createEntry,
  runAction,
  exportEntries,
} from '../api/local-service'
import {
  initiateDelivery,
  markDirectionArrived,
  registerInTransitDirection as markDirectionInTransit,
  acceptDirections,
  reconcileDelivery,
  exportDeliveryManifest,
  withdrawDelivery,
  listDeliveries,
} from '../domain/delivery'

function photoRows() {
  return listRows('photo')
}

beforeEach(() => {
  resetRows('photo')
  resetRows('monument')
  resetDeliveries()
})

describe('照片清单精确过滤：D4 不再带入 D40', () => {
  it('拍摄对象整值过滤「标石 D4」只返回 D4，不含南岭 D40', () => {
    const result = listEntries('photo', { 拍摄对象: '标石 D4' })
    const ids = result.items.map((r) => r['照片编号']).sort()
    expect(ids).toEqual(['D4-E', 'D4-N', 'D4-S'])
    expect(ids).not.toContain('D40-N')
  })

  it('过滤「标石 D40」只命中 D40，不串到 D4', () => {
    const result = listEntries('photo', { 拍摄对象: '标石 D40' })
    expect(result.items.map((r) => r['照片编号'])).toEqual(['D40-N'])
  })

  it('下载 photo.csv 同样遵守精确过滤，不包含 D40', () => {
    const { filename, content } = exportEntries('photo', { 拍摄对象: '标石 D4' })
    expect(filename).toBe('photo.csv')
    expect(content).toContain('D4-E')
    expect(content).not.toContain('D40-N')
    expect(content).not.toContain('标石 D40')
  })

  it('其他字段仍为包含匹配，保持原有检索体验', () => {
    const result = filterRows(photoRows(), { 照片编号: 'D4' }, 'photo')
    // 照片编号不是精确字段，D4-E/D4-N/D4-S 与 D40-N 都包含子串 D4
    expect(result.length).toBe(4)
  })
})

describe('发起交付：单张已确认照片', () => {
  it('由 D4-E 发起一轮交付，发起照片成为首个可接件方位', () => {
    const result = initiateDelivery('D4-E', 'ARCH-0004')
    expect(result.ok).toBe(true)
    const delivery = allDeliveries().find((d) => d.id === result.deliveryId)
    expect(delivery.subject).toBe('标石 D4')
    expect(delivery.originPhotoId).toBe('D4-E')
    expect(delivery.status).toBe('待受理')
    expect(delivery.directions).toHaveLength(1)
    expect(delivery.directions[0]).toMatchObject({
      photoId: 'D4-E',
      direction: '东向',
      status: '可接件',
      accepted: false,
    })
  })

  it('未确认照片不能发起交付', async () => {
    const created = await createEntry('photo', {
      照片编号: 'D4-W',
      拍摄对象: '标石 D4',
      拍摄方位: '西向',
    })
    expect(created.ok).toBe(true)
    const result = initiateDelivery('D4-W')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('已确认')
  })

  it('不存在的照片发起交付报错', () => {
    expect(initiateDelivery('NOPE').ok).toBe(false)
  })
})

describe('逐方位受理：只确认实际收到且可接件的凭据', () => {
  it('首次只受理东向 D4-E，北向补拍在途时留待补件', () => {
    const delivery = initiateDelivery('D4-E').deliveryId
    const accept = acceptDirections(delivery, ['D4-E'])
    expect(accept.ok).toBe(true)
    const refreshed = listDeliveries().find((d) => d.id === delivery)
    expect(refreshed.status).toBe('已受理')
    expect(refreshed.lastAcceptedPhotoIds).toEqual(['D4-E'])
  })

  it('不能确认仍在途中、未取得可接件资格的方位', () => {
    const delivery = initiateDelivery('D4-E').deliveryId
    // 北向补拍已在交付清单登记，但送达途中、尚未取得可接件资格
    markDirectionInTransit(delivery, 'D4-N')
    const reject = acceptDirections(delivery, ['D4-E', 'D4-N'])
    expect(reject.ok).toBe(false)
    expect(reject.message).toContain('在途')
    // 在途方位不会被受理，东向仍可单独受理
    expect(acceptDirections(delivery, ['D4-E']).ok).toBe(true)
    const stored = listDeliveries().find((d) => d.id === delivery)
    expect(stored.lastAcceptedPhotoIds).toEqual(['D4-E'])
    expect(stored.directions.find((d) => d.photoId === 'D4-N').accepted).toBe(false)
  })

  it('补拍送达后同一轮交付可继续逐方位受理，状态变为部分受理', () => {
    const delivery = initiateDelivery('D4-E').deliveryId
    acceptDirections(delivery, ['D4-E'])
    // 北向补拍在发送途中取得可接件资格
    const arrived = markDirectionArrived(delivery, 'D4-N')
    expect(arrived.ok).toBe(true)
    const after = listDeliveries().find((d) => d.id === delivery)
    // 东向已受理、北向可接件但未受理 → 部分受理
    expect(after.status).toBe('部分受理')
    expect(after.directions.find((d) => d.photoId === 'D4-N').status).toBe('可接件')

    const partial = acceptDirections(delivery, ['D4-N'])
    expect(partial.ok).toBe(true)
    const done = listDeliveries().find((d) => d.id === delivery)
    expect(done.status).toBe('已受理')
    expect(done.lastAcceptedPhotoIds).toEqual(['D4-E', 'D4-N'])
  })
})

describe('补拍与跨标石隔离', () => {
  it('D40-N 不属于标石 D4，不能填补 D4 北向', () => {
    const delivery = initiateDelivery('D4-E').deliveryId
    const result = markDirectionArrived(delivery, 'D40-N')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('不属于拍摄对象')
  })

  it('已办结交付遇到后到补拍不会自动确认，而是回到部分受理待复核', () => {
    const first = initiateDelivery('D4-E').deliveryId
    acceptDirections(first, ['D4-E'])
    const before = listDeliveries().find((d) => d.id === first)
    expect(before.status).toBe('已受理')
    const result = markDirectionArrived(first, 'D4-N')
    expect(result.ok).toBe(true)
    const after = listDeliveries().find((d) => d.id === first)
    // 补拍未被自动受理，交付重新打开为部分受理，留档案员决定加受理或另办
    expect(after.status).toBe('部分受理')
    const north = after.directions.find((d) => d.photoId === 'D4-N')
    expect(north.status).toBe('可接件')
    expect(north.accepted).toBe(false)
    expect(after.lastAcceptedPhotoIds).toEqual(['D4-E'])
  })

  it('同一拍摄对象在途时再次发起，接续原交付而非新建', () => {
    const first = initiateDelivery('D4-E')
    const again = initiateDelivery('D4-S')
    expect(again.ok).toBe(true)
    expect(again.deliveryId).toBe(first.deliveryId)
    // 接续时不会重复创建第二张交付单
    expect(allDeliveries().filter((d) => d.subject === '标石 D4')).toHaveLength(1)
  })
})

describe('复核接件：受理凭据与实收内容对账', () => {
  it('重新打开时区分在途、可接件未受理、已受理', () => {
    const delivery = initiateDelivery('D4-E').deliveryId
    acceptDirections(delivery, ['D4-E'])
    markDirectionArrived(delivery, 'D4-S')
    const report = reconcileDelivery(delivery)
    expect(report.acceptedEvidenceMatches).toBe(true)
    expect(report.directions.find((d) => d.photoId === 'D4-E').accepted).toBe(true)
    expect(report.arrivedButUnaccepted.map((d) => d.photoId)).toEqual(['D4-S'])
  })

  it('受理快照被篡改时复核报冲突，避免确认两份不一致清单', () => {
    const delivery = initiateDelivery('D4-E').deliveryId
    acceptDirections(delivery, ['D4-E'])
    const stored = allDeliveries().find((d) => d.id === delivery)
    stored.lastAcceptedPhotoIds = ['D4-E', 'D4-N']
    const report = reconcileDelivery(delivery)
    expect(report.acceptedEvidenceMatches).toBe(false)
    expect(report.conflicts.join(' ')).toContain('受理快照')
  })

  it('受理凭据照片若被撤回（不再是已确认），复核标记证据失效', async () => {
    const delivery = initiateDelivery('D4-E').deliveryId
    acceptDirections(delivery, ['D4-E'])
    const row = listRows('photo').find((r) => r['照片编号'] === 'D4-E')
    const withdraw = await runAction('photo', Number(row.id), '撤回记录')
    expect(withdraw.ok).toBe(true)
    const report = reconcileDelivery(delivery)
    const dir = report.directions.find((d) => d.photoId === 'D4-E')
    expect(dir.photoConfirmed).toBe(false)
    expect(dir.evidenceValid).toBe(false)
    expect(report.acceptedEvidenceMatches).toBe(false)
  })
})

describe('关联方位清单文件', () => {
  it('清单写明发起照片编号并逐方位列出送达/受理状态', () => {
    const delivery = initiateDelivery('D4-E', 'ARCH-0004').deliveryId
    acceptDirections(delivery, ['D4-E'])
    markDirectionArrived(delivery, 'D4-N')
    const { filename, content } = exportDeliveryManifest(delivery)
    expect(filename).toContain(delivery)
    expect(filename).toContain('方位清单.csv')
    expect(content).toContain('D4-E')
    expect(content).toContain('发起照片编号')
    expect(content).toContain('东向')
    expect(content).toContain('北向')
    expect(content).toContain('已受理')
    expect(content).toContain('未受理')
  })
})

describe('撤回与恢复', () => {
  it('未办结交付可撤回，撤回后可重新发起新一轮', () => {
    const delivery = initiateDelivery('D4-E').deliveryId
    expect(withdrawDelivery(delivery).ok).toBe(true)
    expect(listDeliveries().find((d) => d.id === delivery).status).toBe('已撤回')
    const again = initiateDelivery('D4-E')
    expect(again.ok).toBe(true)
    expect(again.deliveryId).not.toBe(delivery)
  })

  it('已办结交付不能撤回', () => {
    const delivery = initiateDelivery('D4-E').deliveryId
    acceptDirections(delivery, ['D4-E'])
    expect(withdrawDelivery(delivery).ok).toBe(false)
  })
})
