<script setup lang="ts">
import { NCard } from 'naive-ui/es/card'
import { NModal } from 'naive-ui/es/modal'
import { NRadio, NRadioGroup } from 'naive-ui/es/radio'
import { NTab, NTabs } from 'naive-ui/es/tabs'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import BaseTextarea from '@/components/ui/BaseTextarea.vue'
import { useToastStore } from '@/stores/toast'
import { runWxLoginStatusPoll } from '@/utils/wx-login-poll'

const props = defineProps<{
  show: boolean
  editData?: any
}>()

const emit = defineEmits(['close', 'saved'])

const loading = ref(false)
const errorMessage = ref('')
// 保存成功但需要提醒的情况（例如登录码是之前用过的）：不能当成失败，
// 但也不能一声不响地关窗——用户会以为已经上线了。
const warningMessage = ref('')
const activeLoginTab = ref<'code' | 'wx_qr' | 'qq_qr' | 'capture'>('code')
const loginSettingsLoaded = ref(false)
const loginSettings = ref({
  wechatQrLogin: true,
  qqQrLogin: false,
  napCatEndpoint: '',
  napCatSignature: '',
})
let loginSettingsRequestVersion = 0
const wxTaskId = ref('')
const wxStatus = ref('')
const wxError = ref('')
const wxLoading = ref(false)
const wxQrUrl = ref('')

interface WxScanChannel {
  id: string
  label: string
  description: string
  can_refresh: boolean
  available: boolean
}

// 渠道列表与顺序全部由后端注册表下发；这里只保留一份兜底，避免旧服务端接口缺失时无法扫码。
const wxChannels = ref<WxScanChannel[]>([])
const wxChannel = ref('gameassist')
const wxActiveChannelCanRefresh = ref(true)
const wxChannelOptions = computed(() => wxChannels.value.map(item => ({
  label: item.available ? item.label : `${item.label}(已失效)`,
  value: item.id,
  disabled: !item.available,
})))
const wxChannelDescription = computed(() => {
  const active = wxChannels.value.find(item => item.id === wxChannel.value)
  if (!active)
    return ''
  return active.available ? active.description : `${active.description} · 该渠道已停用`
})

async function loadWxChannels() {
  try {
    const { data } = await api.get('/api/wx-login/channels', { timeout: 15000, skipErrorToast: true } as any)
    const list = data?.data?.channels
    if (!data?.ok || !Array.isArray(list))
      return
    wxChannels.value = list as WxScanChannel[]
    // 编辑态优先沿用账号原来的可用渠道，其次用服务端默认（PC 应用宝）。
    const preferred = String(props.editData?.wxLoginProvider || '')
    const usable = (id: string) => list.some((item: any) => item.id === id && item.available)
    if (preferred && usable(preferred))
      wxChannel.value = preferred
    else if (!usable(wxChannel.value))
      wxChannel.value = String(data.data.default_channel || list.find((item: any) => item.available)?.id || 'appstore')
  }
  catch {
    if (!wxChannels.value.length) {
      wxChannels.value = [
        { id: 'appstore', label: '应用宝', description: '微信扫码 · 需小游戏权限', can_refresh: true, available: true },
        { id: 'gameassist', label: '腾讯手游助手', description: '微信扫码 · 支持自动连回', can_refresh: true, available: true },
        { id: 'ldplayer', label: '雷电模拟器', description: '微信扫码 · 一次性票据，掉线需重扫', can_refresh: false, available: true },
      ]
    }
  }
}

// 渠道一换，旧二维码就属于上一个渠道，必须重新取码。
function onWxChannelChange() {
  if (props.show && activeLoginTab.value === 'wx_qr')
    void startWxLogin()
}
let wxPollTimer: ReturnType<typeof setTimeout> | undefined
let wxQrObjectUrl = ''
let wxFlowVersion = 0
let wxPollController: AbortController | undefined
let wxPollInFlight: Promise<void> | undefined
let wxPollKey = ''
let wxPendingCode = ''
// 编辑态扫码时，后端 /api/wx-login/tasks/:id/code 已经把 Code 和凭据写回账号；
// 后续保存账号接口必须知道这一点，否则会把同一个 Code 误判成「已经用过」。
let wxPendingCodeSaved = false
// 扫码确认后后端会返回续期凭据（refreshtoken 等），随账号一起保存才能免扫码续期。
let wxPendingCredential: Record<string, any> | null = null
const qqTaskId = ref('')
const qqStatus = ref('')
const qqError = ref('')
const qqLoading = ref(false)
const qqQrUrl = ref('')

// ===== 抓包登录：复用 fark.qsxfr.top 上的 farm-capture 服务 =====
const captureSession = ref<any>(null)
const captureStatus = ref('')
const captureCode = ref('')
const captureLoading = ref(false)
const captureError = ref('')
const captureCertUrl = '/api/capture-login/cert'
let capturePollTimer: ReturnType<typeof setTimeout> | undefined

function stopCapturePolling() {
  if (capturePollTimer) {
    clearTimeout(capturePollTimer)
    capturePollTimer = undefined
  }
}

async function pollCaptureSession() {
  const session = captureSession.value
  if (!session?.id) return
  try {
    const res = await api.get(`/api/capture-login/session/${session.id}`, { skipErrorToast: true } as any)
    const next = res.data?.session || {}
    captureStatus.value = String(next.status || '')
    if (next.code) {
      captureCode.value = String(next.code)
      // 直接填进 Code 输入框，用户点保存就走原有保存流程。
      // 平台一并改成 qq：这条码是 QQ 抓来的，不能沿用「手动填码」里选过的微信。
      form.code = String(next.code)
      form.platform = 'qq'
      // 抓包同时拿到头像地址时一并写入：后端要从这里的 openid 预绑用户上下文，
      // 否则 TSDK 加密会因缺少用户信息崩在 memory access out of bounds。
      if (next.avatar)
        form.avatar = String(next.avatar)
      stopCapturePolling()
      toast.success('已抓到 Code，已填入输入框，点保存即可')
      return
    }
  } catch {}
  if (captureStatus.value !== 'stopped' && captureSession.value?.id) {
    capturePollTimer = setTimeout(() => void pollCaptureSession(), 2000)
  }
}

async function startCapture() {
  captureError.value = ''
  captureCode.value = ''
  stopCapturePolling()
  captureLoading.value = true
  try {
    // 抓包登录只做 QQ 小程序（微信对腾讯域名做了证书校验，抓包解不开）
    const res = await api.post('/api/capture-login/session/start', { platform: 'qq' }, { timeout: 30000 } as any)
    const session = res.data?.session || {}
    if (!session.id) {
      captureError.value = '抓包服务没有返回会话'
      return
    }
    captureSession.value = session
    captureStatus.value = String(session.status || 'waiting')
    capturePollTimer = setTimeout(() => void pollCaptureSession(), 1500)
  } catch (e: any) {
    captureError.value = getApiErrorMessage(e?.response?.data, e?.message || '启动抓取失败')
  } finally {
    captureLoading.value = false
  }
}

async function stopCapture() {
  stopCapturePolling()
  const session = captureSession.value
  captureSession.value = null
  captureStatus.value = ''
  if (!session?.id) return
  try {
    await api.post(`/api/capture-login/session/${session.id}/stop`, {}, { skipErrorToast: true } as any)
  } catch {}
}

function useCaptureCode() {
  if (!captureCode.value) return
  form.code = captureCode.value
  activeLoginTab.value = 'code'
}

let qqPollTimer: ReturnType<typeof setTimeout> | undefined
let qqFlowVersion = 0
let qqPollController: AbortController | undefined
let qqPollInFlight: Promise<void> | undefined
let qqPollKey = ''
let qqPendingCode = ''
let qrNameSubmitTimer: ReturnType<typeof setTimeout> | undefined

const wechatQrLoginEnabled = computed(() => loginSettingsLoaded.value && loginSettings.value.wechatQrLogin)
const qqQrLoginEnabled = computed(() => loginSettingsLoaded.value && loginSettings.value.qqQrLogin)

// 表单数据
const form = reactive({
  name: '',
  code: '',
  avatar: '',
  platform: 'qq' as 'qq' | 'wx',
})

// 添加账号
const toast = useToastStore()

async function addAccount(data: any, isRelogin = false) {
  const name = String(data?.name || '').trim()
  if (!isRelogin && !name) {
    errorMessage.value = '请输入账号备注'
    return false
  }

  loading.value = true
  errorMessage.value = ''
  warningMessage.value = ''
  try {
    const res = await api.post('/api/accounts', { ...data, name })
    if (res.data.ok) {
      const warning = String(res.data.warning || '').trim()
      // 存进去了就关窗。账号是否真的连上，账号列表里的状态点会如实显示；
      // 卡在窗口里反而让人以为保存失败。
      emit('saved')
      close()
      if (warning)
        toast.warning(warning)
      return true
    }
    else {
      errorMessage.value = `保存失败: ${getApiErrorMessage(res.data, '请求失败')}`
    }
  }
  catch (e: any) {
    errorMessage.value = `保存失败: ${getApiErrorMessage(e, '请求失败')}`
  }
  finally {
    loading.value = false
  }

  return false
}

function clearQrNameSubmitTimer() {
  if (qrNameSubmitTimer) {
    clearTimeout(qrNameSubmitTimer)
    qrNameSubmitTimer = undefined
  }
}

/** 扫码拿不到昵称时的默认账号名，带时分避免重名。 */
function defaultQrName(platform: 'wx' | 'qq') {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const suffix = `${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}`
  return platform === 'wx' ? `微信${suffix}` : `QQ${suffix}`
}

async function addQrAccount(platform: 'wx' | 'qq', code: string, nickname: string, credential: Record<string, any> | null = null, codeSaved = false) {
  const name = form.name.trim() || nickname || defaultQrName(platform)
  // 扫码拿到的就是刚签发、可用的登录码，必须同步进表单。
  // 编辑已有账号时 form.code 预填的是存档里的旧 code；不同步的话，
  // 用户扫完码点「保存」，提交上去的仍是旧 code，后端会判成「码没变化」。
  form.code = code
  if (platform === 'wx') {
    wxPendingCode = code
    wxPendingCodeSaved = codeSaved
    // 部分环境不回传 refreshtoken，但 loginBuffer 仍是长效凭证，
    // 不能因为缺刷新令牌就把整套续期凭据丢掉。
    if (credential && (credential.refreshtoken || credential.loginBuffer || credential.expires_at))
      wxPendingCredential = credential
  }
  else {
    qqPendingCode = code
  }

  // 昵称拿不到不算失败，用可读的默认名先把账号存下来。
  const resolvedName = name || defaultQrName(platform)
  form.name = resolvedName
  await submitPendingQrAccount(platform)
}

async function submitPendingQrAccount(platform: 'wx' | 'qq') {
  const name = form.name.trim() || props.editData?.name || ''
  const code = platform === 'wx' ? wxPendingCode : qqPendingCode
  const codeSaved = platform === 'wx' && wxPendingCodeSaved
  console.log('[qr-save] 尝试保存', { platform, name: name || '(空)', codeLen: code ? code.length : 0, show: props.show, tab: activeLoginTab.value, editId: props.editData?.id || '(新增)' })
  if (!name || !code || !props.show || activeLoginTab.value !== `${platform}_qr`) {
    console.warn('[qr-save] 守卫拦下，未提交', { reason: !name ? '昵称为空' : !code ? '无待提交code' : !props.show ? '弹窗已关' : 'Tab不是扫码页' })
    return
  }

  if (platform === 'wx') {
    wxPendingCode = ''
    wxPendingCodeSaved = false
    wxError.value = ''
    wxStatus.value = props.editData ? '正在重新登录...' : '正在添加账号...'
  }
  else {
    qqPendingCode = ''
    qqError.value = ''
    qqStatus.value = props.editData ? '正在重新登录...' : '正在添加账号...'
  }

  const credential = platform === 'wx' ? wxPendingCredential : null
  const payload: any = {
    // 编辑态重扫时直接更新原账号，不再靠备注名碰巧匹配（不匹配会新增重复账号）。
    ...(props.editData?.id ? { id: String(props.editData.id) } : {}),
    name,
    code,
    platform,
    loginType: 'manual',
    // 重新登录即代表上一次的续期失败已恢复：显式清空失败标记，
    // 否则账号管理页会一直显示「待续期」的琥珀色。
    wxCredentialRefreshError: '',
    wxCredentialLastAttemptAt: Date.now(),
    ...(codeSaved ? { wxQrCodeSaved: true } : {}),
    ...(credential
      ? {
          wxid: credential.wxid,
          refreshtoken: credential.refreshtoken,
          accesstoken: credential.accesstoken,
          loginBuffer: credential.loginBuffer,
          wxLoginProvider: credential.wxLoginProvider,
          expires_in: credential.expires_in,
          expires_at: credential.expires_at,
          wxCredentialRefreshedAt: Number(credential.wxCredentialRefreshedAt) || Date.now(),
        }
      : {}),
  }
  console.log('[qr-save] 提交 payload', { id: payload.id || '(新)', name: payload.name, codeLen: String(payload.code || '').length })
  const saved = await addAccount(payload, !!props.editData)
  console.log('[qr-save] 后端返回 saved=', saved, 'warning=', warningMessage.value || '(无)')
  if (saved) {
    wxPendingCredential = null
    wxPendingCodeSaved = false
    // 提交用的是哪个码，就把它落回表单，避免后续再点保存时又退回旧码。
    form.code = code
  }
  else if (props.show && activeLoginTab.value === `${platform}_qr`) {
    if (platform === 'wx') {
      wxPendingCode = code
      wxPendingCodeSaved = codeSaved
    }
    else {
      qqPendingCode = code
    }
  }
}

async function loadLoginSettings() {
  const requestVersion = ++loginSettingsRequestVersion
  loginSettingsLoaded.value = false
  try {
    const response = await api.get('/api/settings/login-config', { skipErrorToast: true } as any)
    if (requestVersion !== loginSettingsRequestVersion)
      return
    const data = response.data?.data
    loginSettings.value = {
      wechatQrLogin: typeof data?.wechatQrLogin === 'boolean' ? data.wechatQrLogin : true,
      qqQrLogin: typeof data?.qqQrLogin === 'boolean' ? data.qqQrLogin : false,
      napCatEndpoint: typeof data?.napCatEndpoint === 'string' ? data.napCatEndpoint : '',
      napCatSignature: typeof data?.napCatSignature === 'string' ? data.napCatSignature : '',
    }
  }
  catch {
    if (requestVersion !== loginSettingsRequestVersion)
      return
    // Keep the existing login entries available when an older server has no endpoint yet.
    loginSettings.value = {
      wechatQrLogin: true,
      qqQrLogin: false,
      napCatEndpoint: '',
      napCatSignature: '',
    }
  }
  finally {
    if (requestVersion === loginSettingsRequestVersion) {
      loginSettingsLoaded.value = true
      if (activeLoginTab.value === 'wx_qr' && !loginSettings.value.wechatQrLogin)
        activeLoginTab.value = 'code'
      if (activeLoginTab.value === 'qq_qr' && !loginSettings.value.qqQrLogin)
        activeLoginTab.value = 'code'
      if (activeLoginTab.value === 'qq_qr' && loginSettings.value.qqQrLogin && !qqTaskId.value)
        void startQqLogin()
    }
  }
}

// 手动提交
async function submitManual() {
  errorMessage.value = ''
  warningMessage.value = ''
  if (!props.editData && !form.name.trim()) {
    errorMessage.value = '请输入账号备注'
    return
  }
  // 扫码 tab 下刚扫出来的 code 优先：编辑态表单里预填的是旧 code，
  // 用户扫完码再点保存时，要提交的是新扫出来的那个。
  const pendingCode = activeLoginTab.value === 'wx_qr'
    ? wxPendingCode
    : activeLoginTab.value === 'qq_qr' ? qqPendingCode : ''

  if (!pendingCode && !form.code) {
    errorMessage.value = '请输入Code'
    return
  }
  form.name = form.name.trim()

  let code = (pendingCode || form.code).trim()
  const match = code.match(/[?&]code=([^&]+)/i)
  if (match && match[1]) {
    code = decodeURIComponent(match[1])
    form.code = code
  }

  const payload: any = {
    // 编辑态必须带 id，否则后端按「新增」处理：
    // 结果是多出一个同名账号，而原来的账号一点没变。
    ...(props.editData?.id ? { id: String(props.editData.id) } : {}),
    name: form.name,
    code,
    platform: props.editData ? (props.editData.platform || 'qq') : form.platform,
    loginType: 'manual',
    ...(form.avatar ? { avatar: form.avatar } : {}),
  }

  await addAccount(payload, !!props.editData)
}

function stopWxPolling() {
  if (wxPollTimer) {
    clearTimeout(wxPollTimer)
    wxPollTimer = undefined
  }
  wxPollController?.abort()
  wxPollController = undefined
}

function resetWxLogin() {
  const oldTaskId = wxTaskId.value
  wxFlowVersion += 1
  stopWxPolling()
  if (oldTaskId) {
    void api.delete(`/api/wx-login/tasks/${oldTaskId}`, { skipErrorToast: true } as any).catch(() => undefined)
  }
  if (wxQrObjectUrl) {
    URL.revokeObjectURL(wxQrObjectUrl)
    wxQrObjectUrl = ''
  }
  wxTaskId.value = ''
  wxStatus.value = ''
  wxError.value = ''
  wxQrUrl.value = ''
  wxLoading.value = false
  wxPendingCredential = null
  wxPendingCode = ''
  wxPendingCodeSaved = false
  clearQrNameSubmitTimer()
}

function isWxFlowActive(taskId: string, flowVersion: number) {
  return flowVersion === wxFlowVersion && taskId === wxTaskId.value
}

async function getWxCodeAndAdd(taskId: string, flowVersion: number) {
  if (!isWxFlowActive(taskId, flowVersion))
    return
  // 编辑态重扫把账号 id 一并交给后端，让新凭据直接写回原账号；
  // 即便前端后续保存失败，也不会留下旧 token / 旧错误标记。
  const editAccountId = props.editData?.id ? String(props.editData.id) : ''
  const codeResult = await api.post(`/api/wx-login/tasks/${taskId}/code`, editAccountId ? { account_id: editAccountId } : undefined)
  if (!isWxFlowActive(taskId, flowVersion))
    return
  const code = String(codeResult.data?.data?.code || '').trim()
  const nickname = String(codeResult.data?.data?.nickname || '').trim()
  const credential = codeResult.data?.data?.credential || null
  const codeSaved = codeResult.data?.data?.code_saved === true
  if (!code)
    throw new Error('未获取到登录 Code')

  await addQrAccount('wx', code, nickname, credential, codeSaved)
}

async function confirmWxLogin(taskId: string, flowVersion: number) {
  if (!isWxFlowActive(taskId, flowVersion))
    return
  wxStatus.value = '正在建立登录会话...'
  await api.post(`/api/wx-login/tasks/${taskId}/confirm`)
  if (!isWxFlowActive(taskId, flowVersion))
    return
  await getWxCodeAndAdd(taskId, flowVersion)
}

async function pollWxLoginRequest(taskId: string, flowVersion: number) {
  if (!isWxFlowActive(taskId, flowVersion))
    return

  const controller = new AbortController()
  wxPollController = controller
  try {
    const response = await runWxLoginStatusPoll(() => api.get(`/api/wx-login/tasks/${taskId}/status`, {
      timeout: 40000,
      signal: controller.signal,
      skipErrorToast: true,
    } as any))
    if (!isWxFlowActive(taskId, flowVersion))
      return
    const status = response.data?.data?.status
    if (status === 'waiting') {
      wxStatus.value = '等待微信扫码'
    }
    else if (status === 'scanned') {
      wxStatus.value = '已扫码，请在手机上确认'
    }
    else if (status === 'authorized') {
      stopWxPolling()
      await confirmWxLogin(taskId, flowVersion)
      return
    }
    else if (['cancelled', 'expired', 'failed'].includes(status)) {
      wxError.value = '二维码已失效，请重新获取'
      return
    }
    wxPollTimer = setTimeout(() => void pollWxLogin(taskId, flowVersion), 1200)
  }
  catch (error: any) {
    if (!isWxFlowActive(taskId, flowVersion) || error?.name === 'CanceledError' || error?.code === 'ERR_CANCELED')
      return
    wxError.value = getApiErrorMessage(error, '登录状态检查失败')
  }
  finally {
    if (wxPollController === controller)
      wxPollController = undefined
  }
}

async function pollWxLogin(taskId: string, flowVersion: number) {
  if (!isWxFlowActive(taskId, flowVersion))
    return

  const previous = wxPollInFlight
  const previousKey = wxPollKey
  if (previous) {
    await previous.catch(() => undefined)
    if (!isWxFlowActive(taskId, flowVersion))
      return
    if (previousKey === `${taskId}:${flowVersion}`)
      return
  }

  const current = pollWxLoginRequest(taskId, flowVersion)
  wxPollInFlight = current
  wxPollKey = `${taskId}:${flowVersion}`
  try {
    await current
  }
  finally {
    if (wxPollInFlight === current) {
      wxPollInFlight = undefined
      wxPollKey = ''
    }
  }
}

async function startWxLogin() {
  if (!wechatQrLoginEnabled.value) {
    activeLoginTab.value = 'code'
    return
  }
  resetWxLogin()
  const flowVersion = wxFlowVersion
  wxLoading.value = true
  try {
    const response = await api.post('/api/wx-login/tasks', { app_id: 'wx5306c5978fdb76e4', channel: wxChannel.value })
    const task = response.data?.data
    const taskId = String(task?.task_id || '')
    if (!taskId)
      throw new Error('未创建登录任务')
    wxActiveChannelCanRefresh.value = task?.can_refresh !== false
    if (flowVersion !== wxFlowVersion) {
      void api.delete(`/api/wx-login/tasks/${taskId}`, { skipErrorToast: true } as any).catch(() => undefined)
      return
    }
    wxTaskId.value = taskId
    const qrResponse = await api.get(task.qr_url, { responseType: 'blob' })
    if (!isWxFlowActive(taskId, flowVersion))
      return
    wxQrObjectUrl = URL.createObjectURL(qrResponse.data)
    wxQrUrl.value = wxQrObjectUrl
    wxStatus.value = '等待微信扫码'
    void pollWxLogin(taskId, flowVersion)
  }
  catch (error: any) {
    if (flowVersion !== wxFlowVersion)
      return
    wxError.value = getApiErrorMessage(error, '二维码获取失败')
  }
  finally {
    if (flowVersion === wxFlowVersion)
      wxLoading.value = false
  }
}

function stopQqPolling() {
  if (qqPollTimer) {
    clearTimeout(qqPollTimer)
    qqPollTimer = undefined
  }
  qqPollController?.abort()
  qqPollController = undefined
}

function resetQqLogin() {
  const taskId = qqTaskId.value
  qqFlowVersion += 1
  stopQqPolling()
  if (taskId)
    void cancelQqLoginTask(taskId)
  qqTaskId.value = ''
  qqStatus.value = ''
  qqError.value = ''
  qqQrUrl.value = ''
  qqLoading.value = false
  qqPendingCode = ''
  clearQrNameSubmitTimer()
}

function isQqFlowActive(taskId: string, flowVersion: number) {
  return flowVersion === qqFlowVersion && taskId === qqTaskId.value
}

function ensureQqApiOk(response: any, fallback: string) {
  const payload = response?.data
  if (payload?.ok === false)
    throw new Error(getApiErrorMessage(payload, fallback))
  return payload
}

async function getQqCodeAndAdd(taskId: string, flowVersion: number) {
  if (!isQqFlowActive(taskId, flowVersion))
    return
  qqLoading.value = true
  qqStatus.value = '正在获取小程序授权 Code...'
  try {
    // 后端取码要等 NapCat 内核上下文就绪（最长 180 秒），这里必须比它更长，
  // 否则前端先超时，用户只看到 timeout 而不是后端给出的具体原因。
  const response = await api.post(`/api/qq-login/tasks/${taskId}/code`, undefined, { timeout: 200000 } as any)
    if (!isQqFlowActive(taskId, flowVersion))
      return
    const payload = ensureQqApiOk(response, '获取小程序授权 Code 失败')
    const code = String(payload?.data?.code || '').trim()
    const nickname = String(payload?.data?.nickname || '').trim()
    if (!code)
      throw new Error('未获取到登录 Code')
    await addQrAccount('qq', code, nickname)
  }
  catch (error: any) {
    if (isQqFlowActive(taskId, flowVersion))
      qqError.value = getApiErrorMessage(error, '获取小程序授权 Code 失败')
  }
  finally {
    if (isQqFlowActive(taskId, flowVersion))
      qqLoading.value = false
  }
}

async function cancelQqLoginTask(taskId: string) {
  if (!taskId)
    return
  try {
    const response = await api.post(`/api/qq-login/tasks/${taskId}/cancel`, undefined, {
      timeout: 120000,
      skipErrorToast: true,
    } as any)
    ensureQqApiOk(response, 'QQ 登录任务取消失败')
  }
  catch {}
}

async function pollQqLoginRequest(taskId: string, flowVersion: number) {
  if (!isQqFlowActive(taskId, flowVersion))
    return

  const controller = new AbortController()
  qqPollController = controller
  try {
    const response = await api.post(`/api/qq-login/tasks/${taskId}/status`, undefined, {
      timeout: 120000,
      signal: controller.signal,
      skipErrorToast: true,
    } as any)
    if (!isQqFlowActive(taskId, flowVersion))
      return

    const payload = ensureQqApiOk(response, 'QQ 登录状态检查失败')
    const task = payload?.data
    if (!task)
      throw new Error('QQ 登录状态返回无效')
    const status = String(task?.status || '').trim()
    const qrImage = String(task?.qr_image || '').trim()
    if (qrImage)
      qqQrUrl.value = qrImage

    if (status === 'waiting_scan') {
      qqStatus.value = '等待 QQ 扫码'
    }
    else if (status === 'scanned') {
      qqStatus.value = '已扫码，请在手机上确认'
    }
    else if (status === 'confirmed') {
      stopQqPolling()
      await getQqCodeAndAdd(taskId, flowVersion)
      return
    }
    else if (['cancelled', 'expired', 'failed'].includes(status)) {
      qqError.value = '二维码已失效，请重新获取'
      return
    }
    if (!status) {
      qqError.value = 'QQ 登录状态异常，请重新获取二维码'
      return
    }
    qqPollTimer = setTimeout(() => void pollQqLogin(taskId, flowVersion), 1200)
  }
  catch (error: any) {
    if (!isQqFlowActive(taskId, flowVersion) || error?.name === 'CanceledError' || error?.code === 'ERR_CANCELED')
      return
    qqError.value = getApiErrorMessage(error, 'QQ 登录状态检查失败')
  }
  finally {
    if (qqPollController === controller)
      qqPollController = undefined
  }
}

async function pollQqLogin(taskId: string, flowVersion: number) {
  if (!isQqFlowActive(taskId, flowVersion))
    return

  const previous = qqPollInFlight
  const previousKey = qqPollKey
  if (previous) {
    await previous.catch(() => undefined)
    if (!isQqFlowActive(taskId, flowVersion))
      return
    if (previousKey === `${taskId}:${flowVersion}`)
      return
  }

  const current = pollQqLoginRequest(taskId, flowVersion)
  qqPollInFlight = current
  qqPollKey = `${taskId}:${flowVersion}`
  try {
    await current
  }
  finally {
    if (qqPollInFlight === current) {
      qqPollInFlight = undefined
      qqPollKey = ''
    }
  }
}

async function startQqLogin() {
  if (!qqQrLoginEnabled.value) {
    activeLoginTab.value = 'code'
    return
  }
  resetQqLogin()
  const flowVersion = qqFlowVersion
  qqLoading.value = true
  qqStatus.value = '正在准备二维码...'
  try {
    // 首次取码要登录 NapCat WebUI、清理旧会话、向 QQ 服务要码；
    // 万一登录服务被占住，后端还要清残留账号并重启服务，可能要几十秒。
    // 沿用全局 10 秒超时的话，用户只会看到 timeout of 10000ms exceeded。
    const response = await api.post('/api/qq-login/tasks', undefined, { timeout: 180000 } as any)
    const payload = ensureQqApiOk(response, 'QQ 登录二维码获取失败')
    const task = payload?.data
    const taskId = String(task?.task_id || '')
    const qrImage = String(task?.qr_image || '')
    if (!taskId || !qrImage)
      throw new Error('未创建 QQ 登录任务')
    if (flowVersion !== qqFlowVersion)
      return
    qqTaskId.value = taskId
    qqQrUrl.value = qrImage
    qqStatus.value = '等待 QQ 扫码'
    void pollQqLogin(taskId, flowVersion)
  }
  catch (error: any) {
    if (flowVersion === qqFlowVersion)
      qqError.value = getApiErrorMessage(error, 'QQ 登录二维码获取失败')
  }
  finally {
    if (flowVersion === qqFlowVersion)
      qqLoading.value = false
  }
}

function close() {
  resetWxLogin()
  resetQqLogin()
  emit('close')
}

watch(() => props.show, (newVal) => {
  if (newVal) {
    errorMessage.value = ''
    warningMessage.value = ''
    activeLoginTab.value = 'code'
    resetWxLogin()
    void loadWxChannels()
    void loadLoginSettings()
    if (props.editData) {
      form.name = props.editData.name || ''
      form.code = props.editData.code || ''
      form.platform = props.editData.platform || 'qq'
    }
    else {
      form.name = ''
      form.code = ''
      form.platform = 'qq'
    }
  }
})

watch(activeLoginTab, (tab) => {
  if (tab !== 'capture') void stopCapture()
  if (tab === 'wx_qr' && wechatQrLoginEnabled.value && !wxTaskId.value)
    void startWxLogin()
  else if (tab === 'wx_qr' && !wechatQrLoginEnabled.value)
    activeLoginTab.value = 'code'
  else if (tab === 'qq_qr' && qqQrLoginEnabled.value && !qqTaskId.value)
    void startQqLogin()
  else if (tab === 'qq_qr' && !qqQrLoginEnabled.value)
    activeLoginTab.value = 'code'
  if (tab !== 'wx_qr')
    resetWxLogin()
  if (tab !== 'qq_qr')
    resetQqLogin()
})

watch(() => form.name, (name) => {
  clearQrNameSubmitTimer()
  if (!name.trim())
    return
  const platform = activeLoginTab.value === 'wx_qr'
    ? 'wx'
    : activeLoginTab.value === 'qq_qr' ? 'qq' : undefined
  if (!platform || !(platform === 'wx' ? wxPendingCode : qqPendingCode))
    return
  qrNameSubmitTimer = setTimeout(() => void submitPendingQrAccount(platform), 800)
})

onBeforeUnmount(() => {
  resetWxLogin()
  resetQqLogin()
})
</script>

<template>
  <NModal
    :show="show"
    :mask-closable="!loading && !wxLoading && !qqLoading"
    :close-on-esc="!loading && !wxLoading && !qqLoading"
    @update:show="value => !value && close()"
  >
    <NCard
      class="account-modal-card"
      :title="editData ? '编辑账号' : '添加账号'"
      :bordered="false"
      :closable="!loading && !wxLoading && !qqLoading"
      @close="close"
    >
      <div class="account-modal-content dialog-scroll overflow-y-auto">
        <!-- 错误信息 -->
        <div v-if="errorMessage" class="mb-4 rounded-xl p-3 text-sm" style="background: rgba(239, 68, 68, 0.1); color: #ef4444">
          {{ errorMessage }}
        </div>

        <!-- 已保存但需要用户再做一步 -->
        <div v-if="warningMessage" class="mb-4 rounded-xl p-3 text-sm" style="background: rgba(245, 158, 11, 0.12); color: #b45309">
          {{ warningMessage }}
        </div>

        <NTabs v-if="loginSettingsLoaded" v-model:value="activeLoginTab" class="login-tabs mb-4" type="line">
          <NTab name="code">
            Code 登录
          </NTab>
          <NTab v-if="wechatQrLoginEnabled" name="wx_qr">
            微信扫码
          </NTab>
          <NTab v-if="qqQrLoginEnabled" name="qq_qr">
            QQ扫码
          </NTab>
          <NTab name="capture">
            抓包登录
          </NTab>
        </NTabs>

        <div v-if="activeLoginTab === 'code'" class="space-y-4">
          <BaseInput
            v-if="!editData"
            v-model="form.name"
            label="账号备注（必填）"
            placeholder="请输入账号备注"
            class="farm-input"
          />

          <BaseTextarea
            v-model="form.code"
            label="Code"
            placeholder="请输入登录 Code"
            :rows="3"
            class="farm-input"
          />

          <NRadioGroup v-if="!editData" v-model:value="form.platform" name="account-platform">
            <div class="flex gap-5">
              <NRadio value="qq">
                QQ 小程序
              </NRadio>
              <NRadio value="wx">
                微信小程序
              </NRadio>
            </div>
          </NRadioGroup>

          <div class="flex justify-end gap-2 pt-4">
            <BaseButton variant="outline" @click="close">
              取消
            </BaseButton>
            <BaseButton variant="primary" :loading="loading" @click="submitManual">
              {{ editData ? '保存' : '添加' }}
            </BaseButton>
          </div>
        </div>
        <div v-else-if="activeLoginTab === 'wx_qr'" class="space-y-4" role="tabpanel" aria-label="微信扫码登录">
          <BaseInput
            v-model="form.name"
            label="账号备注（可留空）"
            placeholder="留空时使用微信昵称"
            class="farm-input"
          />
          <div class="space-y-1.5">
            <BaseSelect
              v-model="wxChannel"
              label="扫码渠道"
              placeholder="请选择扫码渠道"
              :options="wxChannelOptions"
              :disabled="wxLoading"
              @change="onWxChannelChange"
            />
            <p v-if="wxChannelDescription" class="text-xs" :style="{ color: 'var(--theme-text)', opacity: 0.65 }">
              {{ wxChannelDescription }}
            </p>
            <p v-if="!wxActiveChannelCanRefresh" class="text-xs text-amber-600">
              当前渠道为一次性票据，掉线后需重新扫码
            </p>
          </div>
          <div class="min-h-64 flex flex-col items-center justify-center gap-3">
            <div v-if="wxQrUrl" class="bg-white p-2">
              <img :src="wxQrUrl" alt="微信登录二维码" class="h-52 w-52">
            </div>
            <div v-else class="h-52 w-52 flex items-center justify-center text-sm opacity-60">
              {{ wxLoading ? '正在获取二维码...' : '二维码不可用' }}
            </div>
            <p class="text-sm" :style="{ color: 'var(--theme-text)' }">
              {{ wxStatus }}
            </p>
            <p v-if="wxError" class="text-sm text-red-500">
              {{ wxError }}
            </p>
          </div>
          <div class="flex justify-end gap-2">
            <BaseButton variant="outline" @click="startWxLogin">
              刷新二维码
            </BaseButton>
            <BaseButton variant="outline" @click="close">
              取消
            </BaseButton>
          </div>
        </div>
        <div v-else-if="activeLoginTab === 'qq_qr'" class="space-y-4" role="tabpanel" aria-label="QQ扫码登录">
          <BaseInput
            v-model="form.name"
            label="账号备注（可留空）"
            placeholder="留空时使用 QQ 昵称"
            class="farm-input"
          />
          <div class="min-h-64 flex flex-col items-center justify-center gap-3">
            <div v-if="qqQrUrl" class="bg-white p-2">
              <img :src="qqQrUrl" alt="QQ登录二维码" class="h-52 w-52">
            </div>
            <div v-else class="h-52 w-52 flex items-center justify-center text-sm opacity-60">
              {{ qqLoading ? '正在获取二维码...' : '二维码不可用' }}
            </div>
            <p class="text-sm" :style="{ color: 'var(--theme-text)' }">
              {{ qqStatus }}
            </p>
            <p v-if="qqError" class="text-sm text-red-500">
              {{ qqError }}
            </p>
          </div>
          <div class="flex justify-end gap-2">
            <BaseButton variant="outline" :loading="qqLoading" @click="startQqLogin">
              刷新二维码
            </BaseButton>
            <BaseButton variant="outline" @click="close">
              取消
            </BaseButton>
          </div>
        </div>
        <div v-else-if="activeLoginTab === 'capture'" class="space-y-4" role="tabpanel" aria-label="抓包登录">
          <BaseInput
            v-model="form.name"
            label="账号备注（可留空）"
            placeholder="留空时使用默认账号名"
            class="farm-input"
          />
          <p class="text-sm opacity-70">
            抓包登录当前只支持 QQ 小程序。
          </p>
          <details class="rounded-lg p-3 text-sm" style="background: rgba(0,0,0,0.03)">
            <summary class="cursor-pointer">
              使用说明
            </summary>
            <ol class="mt-2 ml-4 list-decimal space-y-1 opacity-80">
              <li>先下载根证书，在手机上安装并设为信任</li>
              <li>手机连的 WiFi 代理设为「手动」，服务器和端口填下面显示的地址</li>
              <li>点「开始抓取」，然后在手机小程序里正常登录一次农场</li>
              <li>抓到 Code 后会自动填进输入框，点保存即可</li>
            </ol>
          </details>
          <div class="flex flex-wrap items-center gap-2">
            <BaseButton :loading="captureLoading" @click="startCapture">
              开始抓取
            </BaseButton>
            <BaseButton v-if="captureSession" variant="outline" @click="stopCapture">
              停止
            </BaseButton>
            <a
              :href="captureCertUrl"
              target="_blank"
              rel="noopener"
              class="text-sm underline"
              :style="{ color: 'var(--theme-primary, #0ea5a4)' }"
            >下载证书</a>
          </div>
          <div
            v-if="captureSession"
            class="rounded-lg p-3 text-sm"
            style="background: rgba(14, 165, 164, 0.08)"
          >
            <div>
              代理地址：<b>{{ captureSession.host }}:{{ captureSession.port }}</b>
            </div>
            <div class="mt-1">
              状态：{{ captureStatus || '等待中' }}
            </div>
            <div v-if="captureCode" class="mt-1 break-all">
              已抓到 Code：{{ captureCode }}
            </div>
          </div>
          <p v-if="captureError" class="text-sm text-red-500">
            {{ captureError }}
          </p>
          <div v-if="captureCode" class="flex justify-end">
            <BaseButton variant="outline" @click="useCaptureCode">
              改用此 Code 手动确认
            </BaseButton>
          </div>
        </div>
      </div>
    </NCard>
  </NModal>
</template>

<style scoped>
.account-modal-card {
  width: min(448px, calc(100vw - 32px));
}

.account-modal-content {
  max-height: calc(90vh - 100px);
}

/* 登录方式 tab 的合计宽度会超过弹窗宽度（手机上尤其明显），
   不处理的话最后一个「抓包登录」会只露出半个字、也点不到。
   这里让 tab 栏横向滚动，滚动条隐藏，手指左右划即可滑到抓包登录。 */
.login-tabs :deep(.n-tabs-nav-scroll-content) {
  overflow-x: auto;
  overflow-y: hidden;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.login-tabs :deep(.n-tabs-nav-scroll-content)::-webkit-scrollbar {
  display: none;
}

/* Naive UI 的 tab 容器是 .n-tabs-tab-wrapper（没有 -inner 这层），
   让它按内容自然宽度撑开，容器才会真正溢出、滚动才有效。 */
.login-tabs :deep(.n-tabs-tab-wrapper) {
  min-width: max-content;
  flex-wrap: nowrap;
}

.login-tabs :deep(.n-tabs-tab) {
  flex-shrink: 0;
  white-space: nowrap;
}
</style>
