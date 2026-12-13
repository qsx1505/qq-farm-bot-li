<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { NInput } from 'naive-ui/es/input'
import { NModal } from 'naive-ui/es/modal'
import { NPopconfirm } from 'naive-ui/es/popconfirm'
import { NSelect } from 'naive-ui/es/select'
import { NSwitch } from 'naive-ui/es/switch'
import { NTag } from 'naive-ui/es/tag'
import { computed, onMounted, ref } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import ConfirmModal from '@/components/ConfirmModal.vue'
import { useToastStore } from '@/stores/toast'

/** 用户管理（仅超级管理员可见）：列表 / 启停 / 改密 / 到期 / 兑换卡密 / 删除 / 新建，以及卡密池。 */
interface ManagedUser {
  id: string
  username: string
  role: string
  createdAt: number
  expiresAt: number
  enabled: boolean
  lastLoginAt: number
  cardCode?: string
  expired: boolean
  remainingDays: number
  quota?: number
  quotaUsed?: number
}

interface CardItem {
  code: string
  days: number
  hours: number
  quota: number
  createdAt: number
  usedAt: number
  usedBy: string
  disabled: boolean
  status: 'unused' | 'used' | 'disabled' | string
}

const toast = useToastStore()

const loading = ref(false)
const actingId = ref('')
const users = ref<ManagedUser[]>([])
const summary = ref({ total: 0, active: 0, expired: 0, disabled: 0 })

// 新建用户
const createOpen = ref(false)
const creating = ref(false)
const createForm = ref({ username: '', password: '', days: '', role: 'user' })
const roleOptions = [
  { label: '普通用户', value: 'user' },
  { label: '超级管理员', value: 'admin' },
]

// 行内编辑：改密码 / 设到期 / 兑换卡密
const pwdRowId = ref('')
const pwdValue = ref('')
const pwdBusy = ref(false)
const expRowId = ref('')
const expDays = ref('')
const expBusy = ref(false)

// 删除确认
const delTarget = ref<ManagedUser | null>(null)
const delBusy = ref(false)

// 卡密池
const cards = ref<CardItem[]>([])
const cardsLoading = ref(false)
const genOpen = ref(false)
const genBusy = ref(false)
const genForm = ref({ kind: 'time' as 'time' | 'quota', count: '10', days: '', hours: '', quota: '1' })
const cardKindOptions = [
  { label: '时间卡（按天 / 小时计时长）', value: 'time' },
  { label: '额度卡（按个增加登录位）', value: 'quota' },
]
const disableBusy = ref('')
const removeBusy = ref('')

async function load() {
  loading.value = true
  try {
    const { data } = await api.get('/api/users')
    if (data.ok) {
      users.value = data.data?.users || []
      summary.value = {
        total: data.data?.total ?? 0,
        active: data.data?.active ?? 0,
        expired: data.data?.expired ?? 0,
        disabled: data.data?.disabled ?? 0,
      }
    }
    else {
      toast.error(getApiErrorMessage(data, '加载用户失败'))
    }
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '加载用户失败'))
  }
  finally {
    loading.value = false
  }
}

async function loadCards() {
  cardsLoading.value = true
  try {
    const { data } = await api.get('/api/cards')
    if (data.ok)
      cards.value = data.data?.cards || []
    else
      toast.error(getApiErrorMessage(data, '加载卡密失败'))
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '加载卡密失败'))
  }
  finally {
    cardsLoading.value = false
  }
}

async function generateCards() {
  const count = Number(genForm.value.count)
  if (!Number.isFinite(count) || count < 1) {
    toast.warning('请填写生成数量')
    return
  }
  const payload: Record<string, any> = { count }
  if (genForm.value.kind === 'time') {
    payload.days = Number(genForm.value.days) || 0
    payload.hours = Number(genForm.value.hours) || 0
    if (!payload.days && !payload.hours) {
      toast.warning('时间卡请填写天数或小时')
      return
    }
  }
  else {
    payload.quota = Number(genForm.value.quota) || 0
    if (!payload.quota) {
      toast.warning('额度卡请填写个数')
      return
    }
  }
  genBusy.value = true
  try {
    const { data } = await api.post('/api/cards', payload)
    if (data.ok) {
      toast.success(data.message || '卡密已生成')
      genOpen.value = false
      await loadCards()
    }
    else {
      toast.error(getApiErrorMessage(data, '生成失败'))
    }
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '生成失败'))
  }
  finally {
    genBusy.value = false
  }
}

async function disableCard(code: string) {
  disableBusy.value = code
  try {
    const { data } = await api.post(`/api/cards/${encodeURIComponent(code)}/disable`)
    if (data.ok) {
      toast.success('卡密已作废')
      await loadCards()
    }
    else {
      toast.error(getApiErrorMessage(data, '作废失败'))
    }
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '作废失败'))
  }
  finally {
    disableBusy.value = ''
  }
}

async function removeCard(code: string) {
  removeBusy.value = code
  try {
    const { data } = await api.delete(`/api/cards/${encodeURIComponent(code)}`)
    if (data.ok) {
      toast.success('卡密已删除')
      await loadCards()
    }
    else {
      toast.error(getApiErrorMessage(data, '删除失败'))
    }
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '删除失败'))
  }
  finally {
    removeBusy.value = ''
  }
}

async function copyCode(code: string) {
  try {
    await navigator.clipboard.writeText(code)
    toast.success('卡密已复制')
  }
  catch {
    toast.warning(`复制失败，请手动选择：${code}`)
  }
}

async function createUser() {
  const username = createForm.value.username.trim()
  if (!username) {
    toast.warning('请填写用户名')
    return
  }
  creating.value = true
  try {
    const days = Number(createForm.value.days)
    const { data } = await api.post('/api/users', {
      username,
      password: createForm.value.password.trim(),
      days: Number.isFinite(days) && days > 0 ? days : undefined,
      role: createForm.value.role,
    })
    if (data.ok) {
      toast.success(data.message || '用户已创建')
      createForm.value = { username: '', password: '', days: '', role: 'user' }
      createOpen.value = false
      await load()
    }
    else {
      toast.error(getApiErrorMessage(data, '创建失败'))
    }
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '创建失败'))
  }
  finally {
    creating.value = false
  }
}

async function toggleEnabled(user: ManagedUser, enabled: boolean) {
  actingId.value = user.id
  try {
    const { data } = await api.post(`/api/users/${user.id}/enabled`, { enabled })
    if (data.ok) {
      toast.success(enabled ? `已启用 ${user.username}` : `已禁用 ${user.username}`)
      await load()
    }
    else {
      toast.error(getApiErrorMessage(data, '操作失败'))
    }
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '操作失败'))
  }
  finally {
    actingId.value = ''
  }
}

async function submitPassword() {
  const user = pwdRowId.value ? users.value.find(u => u.id === pwdRowId.value) : null
  if (!user)
    return
  pwdBusy.value = true
  try {
    const { data } = await api.post(`/api/users/${user.id}/password`, { password: pwdValue.value.trim() })
    if (data.ok) {
      toast.success(data.message || '密码已重置')
      pwdRowId.value = ''
      pwdValue.value = ''
      await load()
    }
    else {
      toast.error(getApiErrorMessage(data, '重置失败'))
    }
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '重置失败'))
  }
  finally {
    pwdBusy.value = false
  }
}

async function submitExpires() {
  const user = expRowId.value ? users.value.find(u => u.id === expRowId.value) : null
  if (!user)
    return
  expBusy.value = true
  try {
    const days = Number(expDays.value)
    const payload = expDays.value.trim() !== '' && Number.isFinite(days) ? { addDays: days } : { expiresAt: 0 }
    const { data } = await api.post(`/api/users/${user.id}/expires`, payload)
    if (data.ok) {
      toast.success('有效期已更新')
      expRowId.value = ''
      expDays.value = ''
      await load()
    }
    else {
      toast.error(getApiErrorMessage(data, '设置失败'))
    }
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '设置失败'))
  }
  finally {
    expBusy.value = false
  }
}

// ===== 编辑用户 =====
const editOpen = ref(false)
const editBusy = ref(false)
const editTarget = ref<ManagedUser | null>(null)
const editForm = ref({ role: 'user', expiresAt: '' })

function toLocalInput(ts: number): string {
  if (!ts)
    return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function openEdit(user: ManagedUser) {
  editTarget.value = user
  editForm.value = {
    role: user.role === 'admin' ? 'admin' : 'user',
    expiresAt: toLocalInput(Number(user.expiresAt) || 0),
  }
  editOpen.value = true
}

async function saveEdit() {
  const user = editTarget.value
  if (!user)
    return
  editBusy.value = true
  try {
    if (editForm.value.role !== user.role) {
      const r = await api.post(`/api/users/${user.id}/role`, { role: editForm.value.role })
      if (!r.data.ok) {
        toast.error(getApiErrorMessage(r.data, '角色更新失败'))
        return
      }
    }
    const raw = editForm.value.expiresAt.trim()
    const nextTs = raw ? new Date(raw).getTime() : 0
    if (Number.isFinite(nextTs) && nextTs !== (Number(user.expiresAt) || 0)) {
      const r = await api.post(`/api/users/${user.id}/expires`, { expiresAt: nextTs })
      if (!r.data.ok) {
        toast.error(getApiErrorMessage(r.data, '到期更新失败'))
        return
      }
    }
    toast.success('用户信息已更新')
    editOpen.value = false
    await load()
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '保存失败'))
  }
  finally {
    editBusy.value = false
  }
}

async function confirmDelete() {
  const user = delTarget.value
  if (!user)
    return
  delBusy.value = true
  try {
    const { data } = await api.delete(`/api/users/${user.id}`)
    if (data.ok) {
      toast.success(`已删除 ${user.username}`)
      delTarget.value = null
      await load()
    }
    else {
      toast.error(getApiErrorMessage(data, '删除失败'))
    }
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '删除失败'))
  }
  finally {
    delBusy.value = false
  }
}

function fmtTime(ts: number): string {
  if (!ts)
    return '—'
  return new Date(ts).toLocaleString('zh-CN', { hour12: false })
}

function expiryText(user: ManagedUser): string {
  if (!user.expiresAt)
    return '永久'
  if (user.expired)
    return `已过期（${fmtTime(user.expiresAt)}）`
  return `${fmtTime(user.expiresAt)}（剩 ${user.remainingDays} 天）`
}

function quotaText(user: ManagedUser): string {
  if (user.role === 'admin')
    return `${user.quotaUsed ?? 0} / 不限`
  return `${user.quotaUsed ?? 0} / ${user.quota ?? 2}`
}

const stats = computed(() => [
  { label: '用户总数', value: summary.value.total },
  { label: '正常', value: summary.value.active },
  { label: '已过期', value: summary.value.expired },
  { label: '已禁用', value: summary.value.disabled },
])

function durationText(card: CardItem): string {
  const parts: string[] = []
  if (card.days > 0)
    parts.push(`${card.days} 天`)
  if (card.hours > 0)
    parts.push(`${card.hours} 小时`)
  return parts.join('') || '—'
}

const unusedCount = computed(() => cards.value.filter(c => c.status === 'unused').length)

onMounted(() => {
  load()
  loadCards()
})
</script>

<template>
  <div class="users-panel space-y-4">
    <!-- 概览统计 -->
    <div class="users-panel__stats">
      <div v-for="s in stats" :key="s.label" class="users-panel__stat">
        <b>{{ s.value }}</b>
        <span>{{ s.label }}</span>
      </div>
    </div>

    <!-- 工具栏 -->
    <div class="users-panel__bar">
      <NButton size="small" type="primary" @click="createOpen = !createOpen">
        新建用户
      </NButton>
      <NButton size="small" :loading="loading" @click="load">
        刷新
      </NButton>
      <span class="users-panel__hint">禁用或过期的用户，其会话会在下一次请求时立即失效；额度超限的用户无法再登录新账号</span>
    </div>

    <!-- 新建用户弹窗 -->
    <NModal
      v-model:show="createOpen"
      preset="card"
      title="新建用户"
        :style="{ width: '380px' }"
      :bordered="false"
      :mask-closable="!creating"
      :close-on-esc="!creating"
    >
      <div class="users-panel__modal-form">
        <div class="users-panel__modal-row">
          <label>用户名</label>
          <NInput v-model:value="createForm.username" placeholder="必填，3-32 位字母数字下划线" />
        </div>
        <div class="users-panel__modal-row">
          <label>密码</label>
          <NInput
            v-model:value="createForm.password"
            type="password"
            show-password-on="click"
            placeholder="留空则自动生成"
          />
        </div>
        <div class="users-panel__modal-row">
          <label>有效天数</label>
          <NInput v-model:value="createForm.days" placeholder="留空 = 永久有效" />
        </div>
        <div class="users-panel__modal-row">
          <label>角色</label>
          <NSelect v-model:value="createForm.role" :options="roleOptions" />
        </div>
      </div>
      <template #footer>
        <div class="users-panel__modal-footer">
          <NButton :disabled="creating" @click="createOpen = false">
            取消
          </NButton>
          <NButton type="primary" :loading="creating" @click="createUser">
            创建
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 用户列表 -->
    <div class="users-panel__table-wrap">
      <table class="users-panel__table">
        <thead>
          <tr>
            <th>用户名</th>
            <th>角色</th>
            <th>状态</th>
            <th>额度</th>
            <th>创建时间</th>
            <th>最后登录</th>
            <th>有效期</th>
            <th class="users-panel__ops-th">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="user in users" :key="user.id">
            <td class="users-panel__name">
              {{ user.username }}
            </td>
            <td>
              <NTag size="small" :type="user.role === 'admin' ? 'warning' : 'default'">
                {{ user.role === 'admin' ? '管理员' : '用户' }}
              </NTag>
            </td>
            <td>
              <NTag v-if="user.expired" size="small" type="error">
                已过期
              </NTag>
              <NTag v-else-if="!user.enabled" size="small" type="default">
                已禁用
              </NTag>
              <NTag v-else size="small" type="success">
                正常
              </NTag>
            </td>
            <td class="users-panel__quota">
              {{ quotaText(user) }}
            </td>
            <td class="users-panel__time">
              {{ fmtTime(user.createdAt) }}
            </td>
            <td class="users-panel__time">
              {{ fmtTime(user.lastLoginAt) }}
            </td>
            <td class="users-panel__time">
              {{ expiryText(user) }}
            </td>
            <td class="users-panel__ops">
              <NSwitch
                size="small"
                :value="user.enabled"
                :loading="actingId === user.id"
                @update:value="(v: boolean) => toggleEnabled(user, v)"
              />
              <NButton
                size="tiny"
                quaternary
                type="primary"
                @click="openEdit(user)"
              >
                编辑
              </NButton>
              <NButton
                size="tiny"
                quaternary
                type="primary"
                @click="pwdRowId = pwdRowId === user.id ? '' : user.id; pwdValue = ''"
              >
                改密
              </NButton>
              <NButton
                size="tiny"
                quaternary
                type="primary"
                @click="expRowId = expRowId === user.id ? '' : user.id; expDays = ''"
              >
                到期
              </NButton>
              <NPopconfirm @positive-click="delTarget = user">
                <template #trigger>
                  <NButton size="tiny" quaternary type="error">
                    删除
                  </NButton>
                </template>
                确认删除用户「{{ user.username }}」？其会话会立即失效。
              </NPopconfirm>
            </td>
          </tr>
          <tr v-if="!users.length">
            <td colspan="8" class="users-panel__empty">
              {{ loading ? '加载中…' : '暂无用户' }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 行内：重置密码 -->
    <div v-if="pwdRowId" class="users-panel__inline">
      <span>重置「{{ users.find(u => u.id === pwdRowId)?.username }}」的密码：</span>
      <NInput
        v-model:value="pwdValue"
        size="small"
        type="password"
        show-password-on="click"
        placeholder="留空则自动生成新密码"
        class="users-panel__field"
      />
      <NButton size="small" type="primary" :loading="pwdBusy" @click="submitPassword">
        确定
      </NButton>
      <NButton size="small" quaternary @click="pwdRowId = ''">
        取消
      </NButton>
    </div>

    <!-- 行内：设置有效期 -->
    <div v-if="expRowId" class="users-panel__inline">
      <span>调整「{{ users.find(u => u.id === expRowId)?.username }}」的有效期：</span>
      <NInput
        v-model:value="expDays"
        size="small"
        placeholder="增加天数（可为负）"
        class="users-panel__field--short"
      />
      <NButton size="small" type="primary" :loading="expBusy" @click="submitExpires">
        应用增量
      </NButton>
      <NButton size="small" :loading="expBusy" @click="expDays = ''; submitExpires()">
        设为永久
      </NButton>
      <NButton size="small" quaternary @click="expRowId = ''">
        取消
      </NButton>
    </div>

    <!-- ===== 卡密池 ===== -->
    <div class="users-panel__cards">
      <div class="users-panel__bar">
        <h4 class="users-panel__subtitle">
          卡密池
        </h4>
        <NButton size="small" type="primary" @click="genOpen = !genOpen">
          生成卡密
        </NButton>
        <NButton size="small" :loading="cardsLoading" @click="loadCards">
          刷新
        </NButton>
        <span class="users-panel__hint">未用 {{ unusedCount }} 张 · 注册激活 / 续费 / 购买额度均凭卡密</span>
      </div>

      <!-- 生成卡密弹窗 -->
      <NModal
        v-model:show="genOpen"
        preset="card"
        title="生成卡密"
        :style="{ width: '380px' }"
        :bordered="false"
        :mask-closable="!genBusy"
        :close-on-esc="!genBusy"
      >
        <div class="users-panel__modal-form">
          <div class="users-panel__modal-row">
            <label>类型</label>
            <NSelect v-model:value="genForm.kind" :options="cardKindOptions" />
          </div>
          <div class="users-panel__modal-row">
            <label>数量</label>
            <NInput v-model:value="genForm.count" placeholder="1 - 200" />
          </div>
          <template v-if="genForm.kind === 'time'">
            <div class="users-panel__modal-row">
              <label>天</label>
              <NInput v-model:value="genForm.days" placeholder="如 30" />
            </div>
            <div class="users-panel__modal-row">
              <label>小时</label>
              <NInput v-model:value="genForm.hours" placeholder="如 12" />
            </div>
          </template>
          <div v-else class="users-panel__modal-row">
            <label>额度</label>
            <NInput v-model:value="genForm.quota" placeholder="个数，如 1" />
          </div>
          <p class="users-panel__modal-tip">
            时间卡按天/小时计时长（用于激活与续费）；额度卡按个增加登录位
          </p>
        </div>
        <template #footer>
          <div class="users-panel__modal-footer">
            <NButton :disabled="genBusy" @click="genOpen = false">
              取消
            </NButton>
            <NButton type="primary" :loading="genBusy" @click="generateCards">
              生成
            </NButton>
          </div>
        </template>
      </NModal>

      <div class="users-panel__table-wrap">
        <table class="users-panel__table">
          <thead>
            <tr>
              <th>卡密</th>
              <th>类型</th>
              <th>时长</th>
              <th>额度</th>
              <th>状态</th>
              <th>生成时间</th>
              <th>使用时间</th>
              <th class="users-panel__ops-th">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="card in cards" :key="card.code">
              <td class="users-panel__code">
                {{ card.code }}
              </td>
              <td>
                <NTag size="small" :type="(card.days || card.hours) ? 'success' : 'info'">
                  {{ (card.days || card.hours) ? '时间卡' : '额度卡' }}
                </NTag>
              </td>
              <td>{{ durationText(card) }}</td>
              <td>{{ card.quota || '—' }}</td>
              <td>
                <NTag v-if="card.status === 'unused'" size="small" type="success">
                  未使用
                </NTag>
                <NTag v-else-if="card.status === 'used'" size="small" type="default">
                  已使用
                </NTag>
                <NTag v-else size="small" type="error">
                  已作废
                </NTag>
              </td>
              <td class="users-panel__time">
                {{ fmtTime(card.createdAt) }}
              </td>
              <td class="users-panel__time">
                {{ card.usedAt ? fmtTime(card.usedAt) : '—' }}
              </td>
              <td class="users-panel__ops">
                <NButton size="tiny" quaternary @click="copyCode(card.code)">
                  复制
                </NButton>
                <NPopconfirm
                  v-if="card.status === 'unused'"
                  @positive-click="disableCard(card.code)"
                >
                  <template #trigger>
                    <NButton size="tiny" quaternary type="error" :loading="disableBusy === card.code">
                      作废
                    </NButton>
                  </template>
                  确认作废卡密 {{ card.code }}？
                </NPopconfirm>
                <NPopconfirm @positive-click="removeCard(card.code)">
                  <template #trigger>
                    <NButton size="tiny" quaternary type="error" :loading="removeBusy === card.code">
                      删除
                    </NButton>
                  </template>
                  确认删除卡密 {{ card.code }}？记录将被永久移除。
                </NPopconfirm>
              </td>
            </tr>
            <tr v-if="!cards.length">
              <td colspan="8" class="users-panel__empty">
                {{ cardsLoading ? '加载中…' : '暂无卡密，点「生成卡密」创建' }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 编辑用户弹窗 -->
    <NModal
      v-model:show="editOpen"
      preset="card"
      title="编辑用户"
      :style="{ width: '380px' }"
      :bordered="false"
      :mask-closable="!editBusy"
      :close-on-esc="!editBusy"
    >
      <div class="users-panel__modal-form">
        <div class="users-panel__modal-row">
          <label>用户名</label>
          <NInput :value="editTarget?.username || ''" disabled />
        </div>
        <div class="users-panel__modal-row">
          <label>角色</label>
          <NSelect v-model:value="editForm.role" :options="roleOptions" />
        </div>
        <div class="users-panel__modal-row">
          <label>到期时间</label>
          <NInput v-model:value="editForm.expiresAt" type="datetime-local" />
        </div>
        <p class="users-panel__modal-tip">
          到期时间留空表示永久有效；改密与启停请用列表上的独立按钮
        </p>
      </div>
      <template #footer>
        <div class="users-panel__modal-footer">
          <NButton :disabled="editBusy" @click="editOpen = false">
            取消
          </NButton>
          <NButton type="primary" :loading="editBusy" @click="saveEdit">
            保存
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 删除确认 -->
    <ConfirmModal
      :show="!!delTarget"
      title="删除用户"
      :message="`确定删除用户「${delTarget?.username || ''}」？删除后其会话立即失效，且不可恢复。`"
      confirm-text="删除"
      type="danger"
      :loading="delBusy"
      @confirm="confirmDelete"
      @cancel="delTarget = null"
    />
  </div>
</template>

<style scoped>
.users-panel__stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.users-panel__stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  border: 1px solid rgba(128, 128, 128, .25);
  border-radius: 10px;
  background: rgba(128, 128, 128, .06);
}

.users-panel__stat b {
  font-size: 20px;
}

.users-panel__stat span {
  font-size: 12px;
  opacity: .7;
}

.users-panel__bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.users-panel__subtitle {
  font-size: 14px;
  font-weight: 700;
  margin-right: 4px;
}

.users-panel__hint {
  font-size: 12px;
  opacity: .6;
}

.users-panel__create,
.users-panel__inline {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border: 1px dashed rgba(128, 128, 128, .4);
  border-radius: 10px;
}

.users-panel__cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 8px;
  border-top: 1px solid rgba(128, 128, 128, .2);
}

.users-panel__field {
  width: 200px;
}

.users-panel__field--short {
  width: 130px;
}

.users-panel__table-wrap {
  overflow-x: auto;
}

.users-panel__table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.users-panel__table th,
.users-panel__table td {
  padding: 8px 10px;
  border-bottom: 1px solid rgba(128, 128, 128, .18);
  text-align: left;
  white-space: nowrap;
}

.users-panel__table th {
  font-weight: 600;
  opacity: .75;
}

.users-panel__name {
  font-weight: 600;
}

.users-panel__code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  letter-spacing: .04em;
}

.users-panel__quota {
  font-variant-numeric: tabular-nums;
}

.users-panel__time {
  opacity: .8;
  font-variant-numeric: tabular-nums;
}

.users-panel__ops,
.users-panel__ops-th {
  display: flex;
  align-items: center;
  gap: 6px;
}

.users-panel__empty {
  text-align: center;
  opacity: .6;
  padding: 24px 0;
}
</style>

<style>
.users-panel__modal-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.users-panel__modal-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.users-panel__modal-row label {
  width: 64px;
  flex-shrink: 0;
  font-size: 13px;
  opacity: .75;
}

.users-panel__modal-row .n-input,
.users-panel__modal-row .n-select {
  flex: 1;
}

.users-panel__modal-tip {
  margin: 0;
  font-size: 12px;
  opacity: .6;
}

.users-panel__modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
