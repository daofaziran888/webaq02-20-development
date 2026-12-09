/**
 * 标石方位交付领域规则。
 *
 * 流程由单张「已确认」照片发起，为该照片的拍摄对象（标石）生成一轮交付，
 * 交付内按拍摄方位各持一份方位文件，档案员逐方位受理：
 *
 * - 只有「可接件」的方位才能受理；还在途中的补拍只能留待补件，不能确认。
 * - 受理只确认本次实际收到的证据，并落一份受理快照，重开时按快照复核。
 * - 同一拍摄对象同时只允许一轮在途交付：再发起时接续原交付，避免两份不一致清单。
 * - 后到的补拍不会自动并入已办结的受理：已办结交付遇到补拍会回到「部分受理」待复核，
 *   由档案员决定本轮加受理，或留待另办新一轮；补拍在被明确受理前始终不算已办结凭据。
 */
import { listRows } from '@/data/local-store'
import {
  allDeliveries,
  directionFromPhoto,
  findDelivery,
  openDeliveryForSubject,
  upsertDelivery,
} from '@/data/delivery-store'
import type { ActionResult } from '@/data/types'
import type { Delivery, DeliveryDirection } from '@/data/types'

const PHOTO_MODULE = 'photo'
const CONFIRMED = '已确认'

function ok(message: string, delivery?: Delivery): ActionResult & { deliveryId?: string } {
  return { ok: true, message, deliveryId: delivery?.id }
}

function fail(message: string): ActionResult {
  return { ok: false, message }
}

function findPhoto(photoId: string) {
  return listRows(PHOTO_MODULE).find((row) => String(row['照片编号']) === photoId)
}

/** 方位必须与发起照片同一拍摄对象，且只能由该对象自己的已确认照片填补。 */
function photoBelongsToSubject(photo: Record<string, string | number | boolean>, subject: string) {
  return String(photo['拍摄对象']) === subject && photo.status === CONFIRMED
}

function deliverySeq(subject: string): number {
  return allDeliveries().filter((item) => item.subject === subject).length + 1
}

function newDeliveryId(subject: string): string {
  return `DLV-${subject.replace(/\s+/g, '')}-${String(deliverySeq(subject)).padStart(2, '0')}`
}

/**
 * 从单张已确认照片发起一轮交付。
 * 同一拍摄对象已有在途交付时不另起炉灶，返回原交付让其接续办理。
 */
export function initiateDelivery(photoId: string, archiveNo = ''): ActionResult & { deliveryId?: string } {
  const photo = findPhoto(photoId)
  if (!photo) {
    return fail(`没有找到照片编号为 ${photoId} 的实地拍照登记`)
  }
  if (photo.status !== CONFIRMED) {
    return fail(`照片 ${photoId} 当前为「${photo.status}」，只有已确认照片才能发起交付`)
  }
  const subject = String(photo['拍摄对象'])
  const existing = openDeliveryForSubject(subject)
  if (existing) {
    return {
      ok: true,
      message: `拍摄对象 ${subject} 已有在途交付 ${existing.id}，已为你接续该轮交付`,
      deliveryId: existing.id,
    }
  }
  const direction = directionFromPhoto(photo, true)
  const delivery: Delivery = {
    id: newDeliveryId(subject),
    subject,
    archiveNo: archiveNo.trim(),
    originPhotoId: photoId,
    status: '待受理',
    createdAt: new Date().toISOString(),
    lastAcceptedPhotoIds: [],
    directions: [direction],
  }
  upsertDelivery(delivery)
  return ok(`已由照片 ${photoId} 发起交付 ${delivery.id}，含方位「${direction.direction}」`, delivery)
}

/**
 * 补拍已纳入本轮交付、但仍在发送途中（尚未取得可接件资格）。
 * 登记后档案员复核时能看到该方位，受理阶段会被「在途」规则拦下。
 */
export function registerInTransitDirection(deliveryId: string, photoId: string): ActionResult {
  const delivery = findDelivery(deliveryId)
  if (!delivery) {
    return fail(`没有找到交付编号为 ${deliveryId} 的交付`)
  }
  const photo = findPhoto(photoId)
  if (!photo) {
    return fail(`没有找到照片编号为 ${photoId} 的实地拍照登记`)
  }
  if (!photoBelongsToSubject(photo, delivery.subject)) {
    return fail(`照片 ${photoId} 不属于拍摄对象 ${delivery.subject}，不能纳入该交付`)
  }
  const direction = String(photo['拍摄方位'])
  if (delivery.directions.some((item) => item.direction === direction)) {
    return fail(`方位「${direction}」已在交付 ${deliveryId} 清单内`)
  }
  delivery.directions.push(directionFromPhoto(photo, false))
  recomputeStatus(delivery)
  upsertDelivery(delivery)
  return ok(`照片 ${photoId}（${direction}）已纳入交付，仍在途，暂不可接件`)
}

/**
 * 补拍送达：把同一拍摄对象的已确认照片登记为某方位的可接件凭据。
 *
 * 已办结（已受理）的交付遇到后到补拍时不会自动确认它，而是把交付重新打开为
 * 「部分受理」，档案员复核后可选择本轮加受理，或留待另办新一轮。
 */
export function markDirectionArrived(deliveryId: string, photoId: string): ActionResult {
  const delivery = findDelivery(deliveryId)
  if (!delivery) {
    return fail(`没有找到交付编号为 ${deliveryId} 的交付`)
  }
  if (delivery.status === '已撤回') {
    return fail(`交付 ${deliveryId} 已撤回，不能再登记补拍，请重新发起一轮交付`)
  }
  const photo = findPhoto(photoId)
  if (!photo) {
    return fail(`没有找到照片编号为 ${photoId} 的实地拍照登记`)
  }
  if (!photoBelongsToSubject(photo, delivery.subject)) {
    return fail(`照片 ${photoId} 不属于拍摄对象 ${delivery.subject}，不能填补该交付的方位`)
  }
  const direction = String(photo['拍摄方位'])
  const known = delivery.directions.find((item) => item.direction === direction)
  if (known) {
    if (known.photoId !== photoId) {
      return fail(`方位「${direction}」已由照片 ${known.photoId} 凭据，不能再挂照片 ${photoId}`)
    }
    if (known.status === '可接件') {
      return fail(`照片 ${photoId} 的方位「${direction}」已是可接件状态`)
    }
    known.status = '可接件'
    known.arrivedAt = new Date().toISOString()
  } else {
    delivery.directions.push(directionFromPhoto(photo, true))
  }
  // 新方位尚未受理，若原本已办结，交付回到部分受理，绝不把补拍自动算进已办结接件。
  recomputeStatus(delivery)
  upsertDelivery(delivery)
  return ok(`照片 ${photoId}（${direction}）已取得可接件资格，可逐方位受理`)
}

function recomputeStatus(delivery: Delivery) {
  const accepted = delivery.directions.filter((item) => item.accepted).length
  if (accepted === 0) delivery.status = '待受理'
  else if (accepted === delivery.directions.length) delivery.status = '已受理'
  else delivery.status = '部分受理'
  delivery.lastAcceptedPhotoIds = delivery.directions
    .filter((item) => item.accepted)
    .map((item) => item.photoId)
    .sort()
}

/**
 * 逐方位受理：只确认本次确实可接件（已送达）的方位。
 * 在途补拍、不存在的照片一律不能确认；受理后落快照，保证凭据与实收内容一致。
 */
export function acceptDirections(deliveryId: string, photoIds: string[]): ActionResult {
  const delivery = findDelivery(deliveryId)
  if (!delivery) {
    return fail(`没有找到交付编号为 ${deliveryId} 的交付`)
  }
  const wanted = [...new Set(photoIds.map((id) => String(id)).filter(Boolean))]
  if (wanted.length === 0) {
    return fail('请至少选择一个本次实际收到的方位再受理')
  }
  for (const photoId of wanted) {
    const direction = delivery.directions.find((item) => item.photoId === photoId)
    if (!direction) {
      return fail(`照片 ${photoId} 不在交付 ${deliveryId} 的方位清单内，不能受理`)
    }
    if (direction.status !== '可接件') {
      return fail(`照片 ${photoId}（${direction.direction}）仍在途中，未取得可接件资格，不能确认`)
    }
  }
  for (const photoId of wanted) {
    const direction = delivery.directions.find((item) => item.photoId === photoId)!
    if (!direction.accepted) {
      direction.accepted = true
      direction.acceptedAt = new Date().toISOString()
    }
  }
  recomputeStatus(delivery)
  upsertDelivery(delivery)
  return ok(
    `交付 ${deliveryId} 已受理 ${wanted.length} 个方位，当前状态「${delivery.status}」`,
  )
}

/** 撤回一个还没办结的交付（在途/部分受理均可撤回重办）。 */
export function withdrawDelivery(deliveryId: string): ActionResult {
  const delivery = findDelivery(deliveryId)
  if (!delivery) {
    return fail(`没有找到交付编号为 ${deliveryId} 的交付`)
  }
  if (delivery.status === '已受理') {
    return fail(`交付 ${deliveryId} 已办结，不能撤回`)
  }
  delivery.status = '已撤回'
  upsertDelivery(delivery)
  return ok(`交付 ${deliveryId} 已撤回`)
}

export type DirectionReconcile = DeliveryDirection & {
  photoExists: boolean
  photoConfirmed: boolean
  subjectMatches: boolean
  evidenceValid: boolean
}

export type ReconcileResult = {
  delivery: Delivery
  directions: DirectionReconcile[]
  /** 受理快照里的凭据是否仍与照片登记对得上。 */
  acceptedEvidenceMatches: boolean
  /** 已可接件但本次尚未受理的方位——恢复时需要判断是否另办。 */
  arrivedButUnaccepted: DeliveryDirection[]
  /** 仍在途中、不能确认的方位。 */
  inTransit: DeliveryDirection[]
  conflicts: string[]
}

/** 重新打开接件时复核：实际收到什么、受理了什么、补拍是否尚需另办。 */
export function reconcileDelivery(deliveryId: string): ReconcileResult | ActionResult {
  const delivery = findDelivery(deliveryId)
  if (!delivery) {
    return fail(`没有找到交付编号为 ${deliveryId} 的交付`)
  }
  const conflicts: string[] = []
  const directions: DirectionReconcile[] = delivery.directions.map((direction) => {
    const photo = findPhoto(direction.photoId)
    const photoExists = Boolean(photo)
    const photoConfirmed = photo?.status === CONFIRMED
    const subjectMatches = photo ? String(photo['拍摄对象']) === delivery.subject : false
    const evidenceValid = photoExists && photoConfirmed && subjectMatches
    if (direction.accepted && !evidenceValid) {
      conflicts.push(
        `已受理凭据 ${direction.photoId}（${direction.direction}）与当前照片登记对不上`,
      )
    }
    return { ...direction, photoExists, photoConfirmed, subjectMatches, evidenceValid }
  })

  const snapshotAccepted = [...delivery.lastAcceptedPhotoIds].sort()
  const currentAccepted = delivery.directions
    .filter((item) => item.accepted)
    .map((item) => item.photoId)
    .sort()
  const snapshotMatches =
    snapshotAccepted.length === currentAccepted.length &&
    snapshotAccepted.every((id, index) => id === currentAccepted[index])
  if (!snapshotMatches) {
    conflicts.push('受理快照与当前受理方位不一致，需重新核对本次交付')
  }

  return {
    delivery,
    directions,
    acceptedEvidenceMatches: conflicts.length === 0,
    arrivedButUnaccepted: delivery.directions.filter((item) => item.status === '可接件' && !item.accepted),
    inTransit: delivery.directions.filter((item) => item.status === '在途'),
    conflicts,
  }
}

export function listDeliveries(): Delivery[] {
  return allDeliveries()
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

/** 生成关联方位清单：档案员凭发起照片编号核对本轮交付由哪张照片发起，并逐方位接收。 */
export function exportDeliveryManifest(deliveryId: string): { filename: string; content: string } {
  const delivery = findDelivery(deliveryId)
  if (!delivery) {
    throw new Error(`没有找到交付编号为 ${deliveryId} 的交付`)
  }
  const header = [
    '交付编号',
    '发起照片编号',
    '拍摄对象',
    '档案编号',
    '交付状态',
    '方位',
    '凭据照片编号',
    '送达状态',
    '是否受理',
    '受理时间',
  ]
  const lines = [header.map(csvCell).join(',')]
  for (const direction of delivery.directions) {
    lines.push(
      [
        delivery.id,
        delivery.originPhotoId,
        delivery.subject,
        delivery.archiveNo,
        delivery.status,
        direction.direction,
        direction.photoId,
        direction.status,
        direction.accepted ? '已受理' : '未受理',
        direction.acceptedAt ?? '',
      ]
        .map(csvCell)
        .join(','),
    )
  }
  return {
    filename: `${delivery.id}-方位清单.csv`,
    content: `﻿${lines.join('\n')}`,
  }
}

export function downloadDeliveryManifest(deliveryId: string): void {
  const { filename, content } = exportDeliveryManifest(deliveryId)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}
