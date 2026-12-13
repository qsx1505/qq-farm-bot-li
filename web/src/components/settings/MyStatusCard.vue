<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { NInput } from 'naive-ui/es/input'
import { NModal } from 'naive-ui/es/modal'
import { computed, ref } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'
import { useUserStore } from '@/stores/user'

/** 我的状态：到期时间、登录额度、卡密查询弹窗（查询后可在弹窗内兑换）。 */
const userStore = useUserStore()
const accountStore = useAccountStore()
const toast = useToastStore()

const info = computed(() => (userStore.userInfo || {}) as Record<string, any>)
const isAdmin = computed(() => info.value.role === 'admin')
const quotaUsed = computed(() => (accountStore.accounts || []).length)
const quota = computed(() => {
  const q = Number(info.value.quota)
  return Number.isFinite(q) && q > 0 ? Math.round(q) : 2
})
const quotaText = computed(() => (isAdmin.value ? `${quotaUsed.value} / 不限` : `${quotaUsed.value} / ${quota.value}`))
const expiresAt = computed(() => Number(info.value.expiresAt) || 0)
const remainingDays = computed(() => Number(info.value.remainingDays) || 0)
const expiryText = computed(() => {
  if (isAdmin.value || !expiresAt.value)
    return '永久有效'
  const d = new Date(expiresAt.value)
  return `${d.toLocaleString('zh-CN', { hour12: false })}（剩 ${remainingDays.value} 天）`
})

// ===== 卡密查询弹窗 =====
const queryOpen = ref(false)
const queryValue = ref('')
const querying = ref(false)
const redeeming = ref(false)
const queryResult = ref<{ kind: 'ok' | 'bad'; usable: boolean; text: string } | null>(null)

function openQuery() {
  queryOpen.value = true
  queryValue.value = ''
  queryResult.value = null
}

async function queryCard() {
  const value = queryValue.value.trim()
  if (!value) {
    toast.warning('请输入卡密')
    return
  }
  querying.value = true
  try {
    const { data } = await api.post('/api/cards/query', { code: value })
    if (!data.ok) {
      queryResult.value = { kind: 'bad', usable: false, text: '查询失败，请稍后再试' }
      return
    }
    const d = data.data || {}
    const content: string[] = []
    if (Number(d.days) > 0)
      content.push(`${d.days} 天`)
    if (Number(d.hours) > 0)
      content.push(`${d.hours} 小时`)
    if (Number(d.quota) > 0)
      content.push(`额度 +${d.quota}`)
    const contentText = content.join(' · ') || '无附加内容'
    if (d.status === 'unused') {
      queryResult.value = { kind: 'ok', usable: true, text: `可用：${contentText}` }
    }
    else if (d.status === 'used') {
      const at = d.usedAt ? new Date(Number(d.usedAt)).toLocaleString('zh-CN', { hour12: false }) : '未知时间'
      queryResult.value = { kind: 'bad', usable: false, text: `不可用：已被使用（${at}）· 卡内含 ${contentText}` }
    }
    else if (d.status === 'disabled') {
      queryResult.value = { kind: 'bad', usable: false, text: `不可用：已作废 · 卡内含 ${contentText}` }
    }
    else {
      queryResult.value = { kind: 'bad', usable: false, text: '不可用：卡密不存在' }
    }
  }
  catch {
    queryResult.value = { kind: 'bad', usable: false, text: '查询失败，请稍后再试' }
  }
  finally {
    querying.value = false
  }
}

async function redeemInDialog() {
  const value = queryValue.value.trim()
  if (!value) {
    toast.warning('请输入卡密')
    return
  }
  redeeming.value = true
  try {
    const { data } = await api.post('/api/redeem', { code: value })
    if (data.ok) {
      toast.success(data.message || '兑换成功')
      queryOpen.value = false
      queryValue.value = ''
      queryResult.value = null
      await userStore.fetchUserInfo()
    }
    else {
      toast.error(getApiErrorMessage(data, '兑换失败'))
      // 兑换失败（如刚好被用掉）刷新查询结果
      await queryCard()
    }
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '兑换失败'))
  }
  finally {
    redeeming.value = false
  }
}
</script>

<template>
  <div class="status-card">
    <div class="status-card__item">
      <span>到期时间</span>
      <b>{{ expiryText }}</b>
    </div>
    <div class="status-card__item">
      <span>登录额度（QQ+微信）</span>
      <b>{{ quotaText }}</b>
    </div>
    <NButton size="small" type="primary" @click="openQuery">
      查询卡密
    </NButton>
  </div>

  <!-- 卡密查询弹窗：查询可用后可直接在弹窗内兑换 -->
  <NModal
    v-model:show="queryOpen"
    preset="card"
    title="查询卡密"
    :style="{ width: '420px' }"
    :bordered="false"
    :mask-closable="!redeeming && !querying"
    :close-on-esc="!redeeming && !querying"
  >
    <div class="status-card__query-form">
      <div class="status-card__query-row">
        <label>卡密</label>
        <NInput
          v-model:value="queryValue"
          placeholder="XXXX-XXXX-XXXX-XXXX"
          @keyup.enter="queryCard"
        />
        <NButton size="small" :loading="querying" @click="queryCard">
          查询
        </NButton>
      </div>
      <div
        v-if="queryResult"
        class="status-card__query-result"
        :class="queryResult.kind === 'ok' ? 'is-ok' : 'is-bad'"
      >
        {{ queryResult.text }}
      </div>
      <p v-else class="status-card__query-tip">
        查询只读、不核销卡密；确认可用后再兑换
      </p>
    </div>
    <template #footer>
      <div class="status-card__query-footer">
        <NButton :disabled="redeeming || querying" @click="queryOpen = false">
          关闭
        </NButton>
        <NButton
          v-if="queryResult?.usable"
          type="primary"
          :loading="redeeming"
          @click="redeemInDialog"
        >
          兑换
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.status-card {
  display: flex;
  align-items: center;
  gap: 20px;
  flex-wrap: wrap;
  padding: 12px 16px;
  border: 1px solid rgba(128, 128, 128, .25);
  border-radius: 10px;
  background: rgba(128, 128, 128, .06);
}

.status-card__item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.status-card__item span {
  font-size: 12px;
  opacity: .7;
}

.status-card__item b {
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}

/* 弹窗内容为 teleport 到 body，样式需全局生效 */
</style>

<style>
.status-card__query-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.status-card__query-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.status-card__query-row label {
  flex-shrink: 0;
  font-size: 13px;
  opacity: .75;
}

.status-card__query-row .n-input {
  flex: 1;
}

.status-card__query-result {
  font-size: 13px;
  padding: 8px 10px;
  border-radius: 8px;
}

.status-card__query-result.is-ok {
  color: #1a7f37;
  background: rgba(26, 127, 55, .1);
}

.status-card__query-result.is-bad {
  color: #b42318;
  background: rgba(180, 35, 24, .1);
}

.status-card__query-tip {
  margin: 0;
  font-size: 12px;
  opacity: .6;
}

.status-card__query-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
