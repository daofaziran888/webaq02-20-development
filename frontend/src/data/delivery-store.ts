/**
 * 标石方位交付（照片 → 成果归档）数据层。
 *
 * 与主台账 `survey-field-desk:entries` 分开存放：交付/接件是照片登记之外的
 * 独立业务，首次打开工作台并不需要它，避免把交付逻辑塞进首屏脚本。
 */
import type { Delivery, DeliveryDirection } from './types'

const STORAGE_KEY = 'survey-field-desk:photo-deliveries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readStorage(): Delivery[] {
  if (typeof window === 'undefined' || !window.localStorage) {
    return []
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as Delivery[]) : []
  } catch {
    return []
  }
}

let cache: Delivery[] | null = null

export function allDeliveries(): Delivery[] {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function findDelivery(id: string): Delivery | undefined {
  return allDeliveries().find((item) => item.id === id)
}

/** 同一标石拍摄对象的在途交付（待受理/部分受理），恢复接件时据此判断是续办还是另办。 */
export function openDeliveryForSubject(subject: string): Delivery | undefined {
  return allDeliveries().find(
    (item) => item.subject === subject && item.status !== '已受理' && item.status !== '已撤回',
  )
}

export function saveDeliveries(deliveries: Delivery[]): void {
  cache = deliveries
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(deliveries))
  }
}

export function upsertDelivery(delivery: Delivery): Delivery[] {
  const rest = allDeliveries().filter((item) => item.id !== delivery.id)
  const next = [...rest, delivery]
  saveDeliveries(next)
  return next
}

export function resetDeliveries(): Delivery[] {
  saveDeliveries([])
  return []
}

export function deliveryStorageKey(): string {
  return STORAGE_KEY
}

/** 从一张照片快照生成一条方位文件。新交付默认把发起照片作为首批可接件凭据。 */
export function directionFromPhoto(
  photo: Record<string, string | number | boolean>,
  arrived: boolean,
): DeliveryDirection {
  const arrivedAt = arrived ? new Date().toISOString() : null
  return {
    photoId: String(photo['照片编号']),
    direction: String(photo['拍摄方位']),
    status: arrived ? '可接件' : '在途',
    arrivedAt,
    accepted: false,
    acceptedAt: null,
  }
}

export function cloneDelivery(delivery: Delivery): Delivery {
  return clone(delivery)
}
