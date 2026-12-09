<template>
  <section class="page" data-module="photo-delivery">
    <header class="page-head">
      <div>
        <h2>标石方位交付接件</h2>
        <p class="page-desc">
          由单张已确认照片发起交付并生成关联方位清单，档案员核对发起照片后逐方位受理；
          只确认实际收到、已可接件的凭据，在途补拍留待另办。
        </p>
      </div>
      <div class="page-actions">
        <RouterLink class="btn ghost" to="/photo">返回实地拍照</RouterLink>
      </div>
    </header>

    <form class="filter-bar" @submit.prevent="initiate">
      <label class="filter-item">
        <span>发起照片编号</span>
        <input v-model="newPhotoId" data-testid="new-delivery-photo" placeholder="如 D4-E" />
      </label>
      <label class="filter-item">
        <span>关联档案编号（可选）</span>
        <input v-model="newArchiveNo" data-testid="new-delivery-archive" placeholder="如 ARCH-0004" />
      </label>
      <button class="btn primary" data-testid="initiate-delivery" type="submit" :disabled="busy">
        发起交付
      </button>
    </form>

    <p v-if="message" class="page-foot" :class="messageOk ? '' : 'error-text'">{{ message }}</p>

    <div class="table-scroll">
      <table class="data-table" data-testid="delivery-table">
        <thead>
          <tr>
            <th>交付编号</th>
            <th>拍摄对象</th>
            <th>发起照片</th>
            <th>档案编号</th>
            <th>状态</th>
            <th>方位凭据</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="delivery in deliveries" :key="delivery.id" :data-testid="`delivery-${delivery.id}`">
            <td>{{ delivery.id }}</td>
            <td>{{ delivery.subject }}</td>
            <td>{{ delivery.originPhotoId }}</td>
            <td>{{ delivery.archiveNo || '—' }}</td>
            <td>{{ delivery.status }}</td>
            <td>
              <span
                v-for="d in delivery.directions"
                :key="d.photoId"
                class="legend-item"
                :data-testid="`dir-${delivery.id}-${d.photoId}`"
              >
                {{ d.direction }}·{{ d.photoId }}·{{ d.status }}{{ d.accepted ? '·已受理' : '' }}
              </span>
            </td>
            <td class="row-actions">
              <button
                class="link"
                type="button"
                :data-testid="`open-${delivery.id}`"
                @click="openReconcile(delivery.id)"
              >
                复核接件
              </button>
              <button
                class="link"
                type="button"
                :data-testid="`arrive-${delivery.id}`"
                @click="openArrive(delivery)"
              >
                补拍送达
              </button>
              <button
                class="link"
                type="button"
                :data-testid="`manifest-${delivery.id}`"
                @click="downloadManifest(delivery.id)"
              >
                方位清单
              </button>
            </td>
          </tr>
          <tr v-if="!deliveries.length">
            <td colspan="7" class="empty-state">暂无交付，可先在实地拍照用一张已确认照片发起。</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="active" class="modal-backdrop" data-testid="reconcile-modal">
      <form class="modal" @submit.prevent="confirmAccept">
        <h3>复核接件 · {{ active.delivery.id }}</h3>
        <p class="page-desc">
          发起照片 {{ active.delivery.originPhotoId }}，拍摄对象 {{ active.delivery.subject }}；
          当前状态「{{ active.delivery.status }}」。
        </p>

        <div v-if="active.conflicts.length" class="error-text" data-testid="conflicts">
          <p v-for="(conflict, i) in active.conflicts" :key="i">{{ conflict }}</p>
        </div>
        <p v-else class="page-foot" data-testid="evidence-ok">受理凭据与实际收到内容一致。</p>

        <table class="data-table">
          <thead>
            <tr><th>选办</th><th>方位</th><th>凭据照片</th><th>送达状态</th><th>受理情况</th></tr>
          </thead>
          <tbody>
            <tr v-for="d in active.directions" :key="d.photoId" :data-testid="`reconcile-row-${d.photoId}`">
              <td>
                <input
                  v-model="selected"
                  type="checkbox"
                  :value="d.photoId"
                  :disabled="d.status !== '可接件' || d.accepted"
                  :data-testid="`pick-${d.photoId}`"
                />
              </td>
              <td>{{ d.direction }}</td>
              <td>{{ d.photoId }}</td>
              <td :class="d.status === '在途' ? 'error-text' : ''">{{ d.status }}</td>
              <td>{{ d.accepted ? '已受理' : '待受理' }}</td>
            </tr>
          </tbody>
        </table>

        <p v-if="active.inTransit.length" class="page-foot error-text" data-testid="in-transit-note">
          在途留补：{{ active.inTransit.map((d: DeliveryDirection) => `${d.direction}(${d.photoId})`).join('、') }}
          尚未取得可接件资格，本次不能确认。
        </p>
        <p v-if="active.arrivedButUnaccepted.length" class="page-foot" data-testid="arrived-note">
          已可接件未受理：{{ active.arrivedButUnaccepted.map((d: DeliveryDirection) => `${d.direction}(${d.photoId})`).join('、') }}
        </p>

        <div class="page-actions">
          <button class="btn" type="button" @click="active = null">关闭</button>
          <button
            v-if="active.delivery.status !== '已受理'"
            class="btn ghost"
            type="button"
            data-testid="withdraw"
            @click="withdraw"
          >
            撤回交付
          </button>
          <button class="btn primary" type="submit" data-testid="confirm-accept" :disabled="busy">
            受理所选方位
          </button>
        </div>
      </form>
    </div>

    <div v-if="arriveTarget" class="modal-backdrop" data-testid="arrive-modal">
      <form class="modal" @submit.prevent="markArrived">
        <h3>补拍送达登记 · {{ arriveTarget.id }}</h3>
        <label class="create-field">
          <span>补拍照片编号（须为 {{ arriveTarget.subject }} 的已确认照片）</span>
          <input v-model="arrivePhotoId" data-testid="arrive-photo" placeholder="如 D4-N" />
        </label>
        <label class="create-field">
          <span>送达状态</span>
          <select v-model="arriveStatus" data-testid="arrive-status">
            <option value="可接件">已送达·取得可接件资格</option>
            <option value="在途">仍在发送途中·暂不可接件</option>
          </select>
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="arriveTarget = null">取消</button>
          <button class="btn primary" type="submit" data-testid="arrive-confirm" :disabled="busy">
            登记补拍
          </button>
        </div>
      </form>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'

import type { ActionResult } from '@/data/types'
import type { Delivery } from '@/data/types'
import {
  acceptDirections,
  downloadDeliveryManifest,
  initiateDelivery,
  listDeliveries,
  markDirectionArrived,
  reconcileDelivery,
  registerInTransitDirection,
  withdrawDelivery,
} from '@/domain/delivery'
import type { ReconcileResult } from '@/domain/delivery'
import type { DeliveryDirection } from '@/data/types'

const deliveries = ref<Delivery[]>([])
const message = ref('')
const messageOk = ref(true)
const busy = ref(false)
const newPhotoId = ref('')
const newArchiveNo = ref('')
const active = ref<ReconcileResult | null>(null)
const selected = ref<string[]>([])
const arriveTarget = ref<Delivery | null>(null)
const arrivePhotoId = ref('')
const arriveStatus = ref<'可接件' | '在途'>('可接件')

function notify(result: ActionResult) {
  messageOk.value = result.ok
  message.value = result.message
}

function reload() {
  deliveries.value = listDeliveries()
}

async function initiate() {
  busy.value = true
  try {
    const result = initiateDelivery(newPhotoId.value.trim(), newArchiveNo.value)
    notify(result)
    if (result.ok) {
      newPhotoId.value = ''
      newArchiveNo.value = ''
      reload()
    }
  } finally {
    busy.value = false
  }
}

function openReconcile(id: string) {
  const result = reconcileDelivery(id)
  if ('ok' in result && result.ok === false) {
    notify(result)
    return
  }
  active.value = result as ReconcileResult
  selected.value = (result as ReconcileResult).directions
    .filter((d: DeliveryDirection) => d.status === '可接件' && !d.accepted)
    .map((d: DeliveryDirection) => d.photoId)
}

async function confirmAccept() {
  if (!active.value) return
  busy.value = true
  try {
    const result = acceptDirections(active.value.delivery.id, selected.value)
    notify(result)
    if (result.ok) {
      reload()
      openReconcile(active.value.delivery.id)
    }
  } finally {
    busy.value = false
  }
}

async function withdraw() {
  if (!active.value) return
  busy.value = true
  try {
    const result = withdrawDelivery(active.value.delivery.id)
    notify(result)
    if (result.ok) {
      active.value = null
      reload()
    }
  } finally {
    busy.value = false
  }
}

async function markArrived() {
  if (!arriveTarget.value) return
  busy.value = true
  try {
    const photoId = arrivePhotoId.value.trim()
    const result =
      arriveStatus.value === '在途'
        ? registerInTransitDirection(arriveTarget.value.id, photoId)
        : markDirectionArrived(arriveTarget.value.id, photoId)
    notify(result)
    if (result.ok) {
      arriveTarget.value = null
      arrivePhotoId.value = ''
      arriveStatus.value = '可接件'
      reload()
    }
  } finally {
    busy.value = false
  }
}

function openArrive(delivery: Delivery) {
  message.value = ''
  arriveTarget.value = delivery
  arrivePhotoId.value = ''
  arriveStatus.value = '可接件'
}

function downloadManifest(id: string) {
  try {
    downloadDeliveryManifest(id)
    notify({ ok: true, message: '方位清单已下载，可逐方位核对接收' })
  } catch (error) {
    notify({ ok: false, message: error instanceof Error ? error.message : '清单下载失败' })
  }
}

onMounted(reload)
</script>
