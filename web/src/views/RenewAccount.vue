<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import api, { getApiErrorMessage } from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BrandMark from '@/components/ui/BrandMark.vue'

/**
 * 账号续费：到期后向管理员购买时间卡密，在此输入用户名 + 卡密自助续费。
 * 仅支持时间卡（含有效天数），核销后加到该账号到期时间上。
 */
const router = useRouter()
const username = ref('')
const cardCode = ref('')
const loading = ref(false)
const error = ref('')
const success = ref('')

async function handleSubmit() {
  error.value = ''
  success.value = ''
  const u = username.value.trim()
  const c = cardCode.value.trim()
  if (!u || !c) {
    error.value = '请填写用户名和时间卡密'
    return
  }
  loading.value = true
  try {
    const { data } = await api.post('/api/account-renew', {
      username: u,
      cardCode: c,
    })
    if (data.ok) {
      success.value = data.message || '续费成功，正在跳转登录…'
      setTimeout(() => {
        router.push('/login')
      }, 1600)
    }
    else {
      error.value = getApiErrorMessage(data, '续费失败')
    }
  }
  catch (e: any) {
    error.value = getApiErrorMessage(e, '续费失败，请稍后再试')
  }
  finally {
    loading.value = false
  }
}
</script>

<template>
  <main class="login-container">
    <section class="login-card">
      <header class="logo-area">
        <BrandMark class="logo-icon" :size="58" />
        <div>
          <span class="logo-kicker">QQ FARM</span>
          <h1 class="logo-title">
            QQ农场智能助手
          </h1>
          <p class="logo-subtitle">
            账号续费
          </p>
        </div>
      </header>

      <form class="form-area" @submit.prevent="handleSubmit">
        <div class="form-group">
          <label class="form-label" for="username">
            <span class="i-carbon-user" />
            用户名
          </label>
          <BaseInput
            id="username"
            v-model="username"
            type="text"
            placeholder="到期账号的用户名"
            autocomplete="username"
            required
          />
        </div>

        <div class="form-group">
          <label class="form-label" for="card-code">
            <span class="i-carbon-ticket" />
            时间卡密
          </label>
          <BaseInput
            id="card-code"
            v-model="cardCode"
            type="text"
            placeholder="向管理员购买的时间卡密"
            autocomplete="off"
            required
          />
          <p class="form-hint">
            仅支持时间卡密（含有效天数），核销后加到该账号的到期时间上
          </p>
        </div>

        <div v-if="error" class="message error-message" role="alert">
          <span class="i-carbon-warning-alt" />
          <div>{{ error }}</div>
        </div>
        <div v-if="success" class="message success-message" role="status">
          <span class="i-carbon-checkmark-filled" />
          {{ success }}
        </div>

        <BaseButton type="submit" variant="primary" block :loading="loading" class="submit-btn">
          <span v-if="!loading" class="inline-flex items-center gap-2">
            <span class="i-carbon-renew" />
            续费
          </span>
        </BaseButton>
      </form>

      <div class="register-entry">
        <RouterLink to="/login" class="register-link">
          返回登录
        </RouterLink>
        <template v-if="true">
          <span class="register-sep"> · </span>
          <RouterLink to="/forgot-password" class="register-link">
            忘记密码
          </RouterLink>
        </template>
      </div>
    </section>
  </main>
</template>

<style scoped>
.login-container {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: linear-gradient(160deg, #eaf3ec 0%, #f7faf8 45%, #eef4f0 100%);
}

.login-card {
  width: 100%;
  max-width: 420px;
  background: #fff;
  border: 1px solid rgba(128, 128, 128, .18);
  border-radius: 16px;
  box-shadow: 0 12px 40px rgba(31, 43, 35, .08);
  padding: 32px 28px 24px;
}

.logo-area {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 22px;
}

.logo-icon {
  flex-shrink: 0;
}

.logo-kicker {
  display: block;
  font-size: 11px;
  letter-spacing: .18em;
  color: #3f7d54;
  font-weight: 700;
}

.logo-title {
  margin: 2px 0 0;
  font-size: 20px;
  font-weight: 700;
  color: #1f2b23;
}

.logo-subtitle {
  margin: 2px 0 0;
  font-size: 13px;
  color: #6b7a70;
}

.form-area {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: #3a473f;
}

.form-hint {
  margin: 0;
  font-size: 12px;
  color: #8a978f;
  line-height: 1.5;
}

.message {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.5;
}

.error-message {
  background: rgba(196, 60, 45, .09);
  color: #b42318;
}

.success-message {
  background: rgba(34, 139, 84, .1);
  color: #1a7f37;
}

.submit-btn {
  margin-top: 4px;
}

.register-entry {
  margin-top: 16px;
  color: #6b7a70;
  font-size: 12px;
  text-align: center;
}

.register-link {
  color: #2f7d4f;
  font-weight: 600;
  text-decoration: none;
}

.register-link:hover {
  text-decoration: underline;
}

.register-sep {
  margin: 0 4px;
  color: #b7c2bb;
}
</style>
