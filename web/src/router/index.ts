import { useStorage } from '@vueuse/core'
import axios from 'axios'
import NProgress from 'nprogress'
import { createRouter, createWebHistory } from 'vue-router'
import { useAppUpdateStore } from '@/stores/app-update'
import { allMenuRoutes } from './menu'
import 'nprogress/nprogress.css'

NProgress.configure({ showSpinner: false })

type TokenCheckResult = 'valid' | 'unauthorized' | 'unavailable'

const adminToken = useStorage('admin_token', '')
const VALIDATED_TOKEN_KEY = 'qq_farm_validated_token'
// 同一浏览器里整页刷新不必重跑 /api/auth/validate（省约 300ms 首屏阻塞）。
// token 过期时后端各 API 会各自 401，此处只是省一次前置校验，不影响安全性。
function readValidatedToken(): string {
  try {
    return typeof sessionStorage !== 'undefined' ? (sessionStorage.getItem(VALIDATED_TOKEN_KEY) || '') : ''
  }
  catch {
    return ''
  }
}
function writeValidatedToken(token: string): void {
  try {
    if (typeof sessionStorage === 'undefined')
      return
    if (token)
      sessionStorage.setItem(VALIDATED_TOKEN_KEY, token)
    else
      sessionStorage.removeItem(VALIDATED_TOKEN_KEY)
  }
  catch {
    // 忽略存储异常：退化为每次校验即可
  }
}
let validatedToken = readValidatedToken()
let validatingPromise: Promise<TokenCheckResult> | null = null

async function ensureTokenValid(): Promise<TokenCheckResult> {
  const token = String(adminToken.value || '').trim()
  if (!token)
    return 'unauthorized'

  if (validatedToken && validatedToken === token)
    return 'valid'

  if (validatingPromise)
    return validatingPromise

  validatingPromise = axios.get('/api/auth/validate', {
    headers: { 'x-admin-token': token },
    timeout: 6000,
  }).then((res): TokenCheckResult => {
    const ok = !!(res.data && res.data.ok)
    if (ok) {
      validatedToken = token
      writeValidatedToken(token)
      useAppUpdateStore().notifyBackendReachable()
      return 'valid'
    }
    return 'unauthorized'
  }).catch((err: any): TokenCheckResult => {
    const status = Number(err?.response?.status || 0)
    if (status === 401 || status === 403)
      return 'unauthorized'
    useAppUpdateStore().notifyBackendUnavailable()
    return 'unavailable'
  }).finally(() => {
    validatingPromise = null
  })

  return validatingPromise
}

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      component: () => import('@/layouts/DefaultLayout.vue'),
      children: allMenuRoutes.map(route => ({
        path: route.path,
        name: route.name,
        component: route.component,
        meta: route.meta,
      })),
    },
    {
      path: '/mystery-shop',
      name: 'mystery-shop',
      redirect: to => ({ name: 'game-mall', query: { ...to.query, tab: 'mystery' }, hash: to.hash }),
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('@/views/Login.vue'),
    },
    {
      path: '/register',
      name: 'register',
      component: () => import('@/views/Register.vue'),
    },
    {
      path: '/forgot-password',
      name: 'forgot-password',
      component: () => import('@/views/ForgotPassword.vue'),
    },
    {
      path: '/renew',
      name: 'renew',
      component: () => import('@/views/RenewAccount.vue'),
    },
  ],
})

router.beforeEach(async (to, _from) => {
  NProgress.start()

  if (to.name === 'login' || to.name === 'register' || to.name === 'forgot-password' || to.name === 'renew') {
    if (!adminToken.value) {
      validatedToken = ''
    writeValidatedToken('')
      return true
    }
    const result = await ensureTokenValid()
    if (result === 'valid')
      return { name: 'dashboard' }
    if (result === 'unauthorized') {
      adminToken.value = ''
      validatedToken = ''
    writeValidatedToken('')
    }
    return true
  }

  if (!adminToken.value) {
    validatedToken = ''
    writeValidatedToken('')
    return { name: 'login' }
  }

  const result = await ensureTokenValid()
  if (result === 'unauthorized') {
    adminToken.value = ''
    validatedToken = ''
    writeValidatedToken('')
    return { name: 'login' }
  }

  return true
})

router.afterEach(() => {
  NProgress.done()
})

export default router
