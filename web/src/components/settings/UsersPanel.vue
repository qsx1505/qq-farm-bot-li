<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { NInput } from 'naive-ui/es/input'
import { NPopconfirm } from 'naive-ui/es/popconfirm'
import { NSelect } from 'naive-ui/es/select'
import { NSwitch } from 'naive-ui/es/switch'
import { NTag } from 'naive-ui/es/tag'
import { computed, onMounted, ref } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import ConfirmModal from '@/components/ConfirmModal.vue'
import { useToastStore } from '@/stores/toast'

/** 用户管理（仅超级管理员可见）：列表 / 启停 / 改密 / 到期 / 删除 / 新建。 */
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

// 行内编辑：改密码 / 设到期
const pwdRowId = ref('')
const pwdValue = ref('')
const pwdBusy = ref(false)
const expRowId = ref('')
const expDays = ref('')
const expBusy = ref(false)

// 删除确认
const delTarget = ref<ManagedUser | null>(null)
const delBusy = ref(false)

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

const stats = computed(() => [
  { label: '用户总数', value: summary.value.total },
  { label: '正常', value: summary.value.active },
  { label: '已过期', value: summary.value.expired },
  { label: '已禁用', value: summary.value.disabled },
])

onMounted(load)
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
        {{ createOpen ? '收起' : '新建用户' }}
      </NButton>
      <NButton size="small" :loading="loading" @click="load">
        刷新
      </NButton>
      <span class="users-panel__hint">禁用或过期的用户，其会话会在下一次请求时立即失效</span>
    </div>

    <!-- 新建用户表单 -->
    <div v-if="createOpen" class="users-panel__create">
      <NInput
        v-model:value="createForm.username"
        size="small"
        placeholder="用户名（必填）"
        class="users-panel__field"
      />
      <NInput
        v-model:value="createForm.password"
        size="small"
        type="password"
        show-password-on="click"
        placeholder="密码（留空自动生成）"
        class="users-panel__field"
      />
      <NInput
        v-model:value="createForm.days"
        size="small"
        placeholder="有效天数（留空=永久）"
        class="users-panel__field--short"
      />
      <NSelect
        v-model:value="createForm.role"
        size="small"
        :options="roleOptions"
        class="users-panel__field--short"
      />
      <NButton size="small" type="primary" :loading="creating" @click="createUser">
        创建
      </NButton>
    </div>

    <!-- 用户列表 -->
    <div class="users-panel__table-wrap">
      <table class="users-panel__table">
        <thead>
          <tr>
            <th>用户名</th>
            <th>角色</th>
            <th>状态</th>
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
            <td colspan="7" class="users-panel__empty">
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
