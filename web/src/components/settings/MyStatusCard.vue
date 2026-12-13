<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { NInput } from 'naive-ui/es/input'
import { computed, ref } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'
import { useUserStore } from '@/stores/user'

/** 我的状态：到期时间、登录额度、卡密兑换（续费 / 购买额度）。 */
const userStore = useUserStore()
const accountStore = useAccountStore()
const toast = useToastStore()

const code = ref('')
const redeeming = ref(false)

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

async function redeem() {
  const value = code.value.trim()
  if (!value) {
    toast.warning('请输入卡密')
    return
  }
  redeeming.value = true
  try {
    const { data } = await api.post('/api/redeem', { code: value })
    if (data.ok) {
      toast.success(data.message || '兑换成功')
      code.value = ''
      await userStore.fetchUserInfo()
    }
    else {
      toast.error(getApiErrorMessage(data, '兑换失败'))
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
    <div class="status-card__redeem">
      <NInput
        v-model:value="code"
        size="small"
        placeholder="输入卡密：续费或购买额度"
        class="status-card__input"
        @keyup.enter="redeem"
      />
      <NButton size="small" type="primary" :loading="redeeming" @click="redeem">
        兑换
      </NButton>
      <span class="status-card__hint">卡密由管理员在「用户管理」中生成</span>
    </div>
  </div>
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

.status-card__redeem {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 280px;
}

.status-card__input {
  width: 240px;
}

.status-card__hint {
  font-size: 12px;
  opacity: .6;
}
</style>
