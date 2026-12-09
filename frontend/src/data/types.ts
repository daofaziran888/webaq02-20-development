/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}

/** 方位文件随交付流转的状态：在途（未取得接件资格）→ 可接件（可逐方位受理）。 */
export type DirectionStatus = '在途' | '可接件'

/** 交付整体状态：待受理（尚无方位受理）→ 部分受理 → 已受理。 */
export type DeliveryStatus = '待受理' | '部分受理' | '已受理' | '已撤回'

/**
 * 交付里逐方位的凭据。受理时按 photoId 对回照片登记，
 * 只承认「可接件」且确实收到的方位，后来补拍不会自动算进已办结的受理。
 */
export type DeliveryDirection = {
  photoId: string
  direction: string
  status: DirectionStatus
  arrivedAt: string | null
  accepted: boolean
  acceptedAt: string | null
}

/** 一次由单张已确认照片发起的标石方位交付。 */
export type Delivery = {
  id: string
  subject: string
  archiveNo: string
  originPhotoId: string
  status: DeliveryStatus
  createdAt: string
  /** 最近一次受理实际确认的方位凭据快照，重新打开时据此复核收到的内容。 */
  lastAcceptedPhotoIds: string[]
  directions: DeliveryDirection[]
}
