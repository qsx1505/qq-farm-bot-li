import type { LoginSettings } from '../../types/config';
export {};

const axios = require('axios').default;
const store = require('../../models/store');
const crypto = require('node:crypto');
const fs = require('node:fs');
const QRCode = require('qrcode');

const QQ_MINIAPP_APP_ID = '1112386029';
const REQUEST_TIMEOUT_MS = 120_000;
/** 二维码接口单独用短超时：它就是个「立刻返回当前码」的本地调用，
 *  卡住说明登录服务被占住了，与其干等 120 秒，不如 15 秒就判失败去恢复。 */
const QR_REQUEST_TIMEOUT_MS = 15_000;
const TTL_MS = 120000;
const TOKEN_FILE = process.env.NAPCAT_TOKEN_FILE || '/app/napcat-auth/token';

let webUiCredential = '';

// 全局任务存储
declare global {
    var _qqLoginTask: {
        id: string;
        owner: string;
        status: QqLoginTaskStatus;
        qrImage: string;
        expiresAt: number;
        user?: any;
        result?: { code: string; uin: string; nickname: string };
        cleanupPromise?: Promise<void>;
    } | undefined;
}

export type QqLoginTaskStatus
    = 'waiting_scan'
    | 'scanned'
    | 'confirmed'
    | 'cancelled'
    | 'expired'
    | 'failed'
    | 'cleaning'
    | 'cleanup_failed';

export interface QqLoginTask {
    taskId: string;
    status: QqLoginTaskStatus;
    qrImage: string;
    expiresAt: number;
}

function readTokenFrom(file: string): string {
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        return String((parsed && parsed.token) || '').trim();
    } catch {
        return '';
    }
}

// NapCat 这里其实是**两把互不相同的钥匙**，混用会 401：
//   1) WebUI token  —— webui.json 里那一把，/auth/login 用它算 hash 换登录凭证，
//                      之后所有原生接口（/api/QQLogin/*）都靠这个登录凭证。
//   2) 插件 token   —— qq-miniapp-openauth/config.json 里那一把，插件自己的 /api/* 只认它。
// 历史 bug：插件请求也用 WebUI token ⇒ 插件一直回 401 ⇒ /status 永远等不到 ready
// ⇒ 「QQ 已确认登录，但 NapCat 上下文尚未就绪」，重试多少次都没用。
function webUiToken(): string {
    const webuiFile = process.env.NAPCAT_WEBUI_FILE || '/opt/napcat/config/webui.json';
    const fromWebui = readTokenFrom(webuiFile);
    if (fromWebui) return fromWebui;
    try {
        return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    } catch {
        return '';
    }
}

function pluginToken(): string {
    const pluginConfigFile = process.env.NAPCAT_OPENAUTH_CONFIG_FILE
        || '/opt/napcat/config/plugins/qq-miniapp-openauth/config.json';
    const fromPlugin = readTokenFrom(pluginConfigFile);
    if (fromPlugin) return fromPlugin;
    // 插件没单独配 token 时退回 WebUI token（复用同一把 token 的部署仍能工作）
    return webUiToken();
}

/**
 * NapCat 地址。
 *
 * 默认走 127.0.0.1：NapCat 用 Docker 跑时 6099 已映射到宿主机，宿主机直连即可。
 * 早期这里默认写的是 `http://napcat:6099`——那是容器网络内部的主机名，
 * 面板跑在宿主机时解析不了，表现就是扫码一直取不到二维码。
 * 真把面板也放进容器时，用环境变量覆盖回 napcat:6099。
 */
function napCatEndpoint(): string {
    return process.env.NAPCAT_WEBUI_URL || 'http://127.0.0.1:6099/api';
}

function napCatOpenAuthEndpoint(): string {
    return process.env.NAPCAT_OPENAUTH_URL || 'http://127.0.0.1:6099/plugin/qq-miniapp-openauth/api';
}

function loginSettings(): LoginSettings {
    const settings = store.getLoginSettings();
    if (!settings?.qqQrLogin)
        throw new Error('QQ扫码登录未开启');
    return settings;
}

function apiUrl(endpoint: string, path: string): string {
    return `${endpoint.replace(/\/+$/, '')}${path}`;
}

async function webUiLogin(): Promise<string> {
    if (webUiCredential) return webUiCredential;
    
    const token = webUiToken();
    if (!token) throw new Error('NapCat Token 文件不存在或为空');
    
    const hash = crypto.createHash('sha256').update(`${token}.napcat`).digest('hex');
    const endpoint = napCatEndpoint();
    
    console.log('[QQ Login] 尝试登录NapCat WebUI...');
    
    try {
        const response = await axios.post(apiUrl(endpoint, '/auth/login'), { hash }, {
            timeout: REQUEST_TIMEOUT_MS,
            validateStatus: status => status === 200,
            headers: { 'Content-Type': 'application/json' },
        });
        const credential = response?.data?.data?.Credential || '';
        if (!credential) throw new Error('NapCat WebUI 登录失败');
        webUiCredential = credential;
        console.log('[QQ Login] WebUI登录成功');
        return credential;
    } catch (error: any) {
        console.error('[QQ Login] WebUI登录失败:', error.message);
        throw new Error(`NapCat WebUI 登录失败: ${error.message}`);
    }
}

/** 连接层面断掉（NapCat 正在重启）这类错误，等一会儿重试就能过。 */
function isTransientTransportError(message: string): boolean {
    return /socket hang up|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network error/i.test(message);
}

async function requestWebUI(path: string, body: any = {}, options: { timeout?: number, retries?: number } = {}): Promise<any> {
    const endpoint = napCatEndpoint();
    const timeout = options.timeout ?? REQUEST_TIMEOUT_MS;
    // NapCat 重启窗口就几秒，默认重试 2 次（等 1.5s、3s）足以扛过去。
    // 只对连接类错误重试：token 不对、业务报错这些重试多少次都没用。
    // 实测重启引发的连接中断只持续 1~2 秒，间隔要密一些才盖得住。
    const retries = options.retries ?? 5;
    let lastError: any;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const credential = await webUiLogin();
            const response = await axios.post(apiUrl(endpoint, path), body, {
                timeout,
                validateStatus: status => status === 200,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${credential}`,
                },
            });
            const data = response?.data;
            if (data?.code !== undefined && Number(data.code) !== 0) {
                throw new Error(data.message || 'NapCat WebUI 请求失败');
            }
            return normalize(data);
        } catch (error: any) {
            lastError = error;
            const message = String(error?.message || '');
            if (/unauthorized|credential|凭证|认证/i.test(message)) {
                webUiCredential = '';
            }
            if (attempt === retries || !isTransientTransportError(message)) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 800 * (attempt + 1)));
        }
    }
    throw lastError;
}

function normalize(value: any): any {
    if (!value || typeof value !== 'object') return value;
    return { ...value, ...(value.data || {}), ...(value.result || {}), ...(value.data?.result || {}) };
}

function hasQqSession(state: any): boolean {
    return state?.isLogin === true || state?.isOffline === true;
}

async function logout(): Promise<void> {
    const openAuthEndpoint = napCatOpenAuthEndpoint();
    const token = pluginToken();
    // 清除快速登录（防止NapCat重启后恢复会话）
    await requestWebUI('/QQLogin/SetQuickLoginQQ', { uin: '' }).catch(() => {});
    // 调用插件登出
    try {
        await axios.post(apiUrl(openAuthEndpoint, '/logout'), undefined, {
            timeout: 10000,
            headers: { 'Authorization': `Bearer ${token}` },
        });
    } catch {}
    // 等待并确认登出
    await new Promise(resolve => setTimeout(resolve, 250));
    try {
        const state = await requestWebUI('/QQLogin/CheckLoginStatus');
        if (!hasQqSession(state)) return;
    } catch {}
    // 仍未登出，重启NapCat
    await resetNapcat();
}

async function resetNapcat(): Promise<void> {
    await requestWebUI('/QQLogin/RestartNapCat').catch(() => {});
    for (let i = 0; i < 24; i++) {
        await new Promise(resolve => setTimeout(resolve, i ? 250 : 1000));
        try {
            const state = await requestWebUI('/QQLogin/CheckLoginStatus');
            if (!hasQqSession(state)) return;
        } catch {}
    }
    console.warn('[QQ Login] NapCat 重启后仍未确认退出登录');
}

/** 二维码相关失败的识别：这些都是「登录服务本身没起来」，不是网络抖动，重试没用。 */
function isQrServiceError(message: string): boolean {
    return /QRCode Refresh Error|二维码刷新超时|QRCode Get Error|未返回新的二维码|获取二维码失败/i.test(message);
}

/**
 * 把 NapCat 的 QQ 登录服务拉回可用状态。
 *
 * 实测会卡成两种样子：
 *   1) 上一次登录残留了快速登录账号，NapCat 一直拿它重连、占着唯一的登录服务
 *      ⇒ 外部请求二维码超时（QRCode Refresh Error）；
 *   2) 登录服务进程本身没起来，loginPhase 停在 offline、qrcodeurl 为空。
 *
 * 顺序很关键：先清快速登录（不重启就能救回大部分情况），再不行才重启服务。
 */
async function recoverQrService(): Promise<void> {
    // 残留的快速登录账号是头号元凶：NapCat 会一直尝试重连它。
    await requestWebUI('/QQLogin/SetQuickLoginQQ', { uin: '' }, { timeout: QR_REQUEST_TIMEOUT_MS }).catch(() => {});
    try {
        const state = await requestWebUI('/QQLogin/CheckLoginStatus', {}, { timeout: QR_REQUEST_TIMEOUT_MS });
        if (state?.isLogin === true) await logout().catch(() => {});
    } catch {}
    // 清完先自己探一次：能取到码就说明登录服务已经回来了。
    // 这里以前是无条件 resetNapcat()，等于每次二维码抖一下就把整个登录服务重启一遍，
    // 花掉几十秒还要求用户重新扫码，反而把「偶发超时」放大成「扫码失败」。
    try {
        const probe = await requestWebUI('/QQLogin/RefreshQRcode', {}, { timeout: QR_REQUEST_TIMEOUT_MS });
        if (probe && (probe.qrcodeurl || probe.qrcode)) return;
    } catch {}
    // 探测还是拿不到，才判定登录服务进程本身没了，重启它。
    await resetNapcat().catch(() => {});
}

async function clearStaleSession(): Promise<void> {
    try {
        const state = await requestWebUI('/QQLogin/CheckLoginStatus');
        if (hasQqSession(state)) await logout();
    } catch (error: any) {
        if (!/QQ Is Logined/i.test(error.message)) return;
        await logout();
    }
}

function taskPublic(task: any) {
    return { taskId: task.id, status: task.status, qrImage: task.qrImage || '', expiresAt: task.expiresAt };
}

async function createLoginTask(): Promise<QqLoginTask> {
    loginSettings();
    
    console.log('[QQ Login] 开始创建登录任务...');
    
    const current = globalThis._qqLoginTask;
    if (current && current.expiresAt > Date.now()) {
        if (current.status === 'cleaning') {
            throw new Error('上一账号正在清理 QQ 会话，请稍候');
        }
        if (current.status === 'cleanup_failed') {
            // 清理失败的任务，重启NapCat后重试
            await resetNapcat();
        } else {
            // 返回现有任务
            return taskPublic(current);
        }
    }
    
    // 清除旧的credential
    webUiCredential = '';
    
    // 清理可能存在的旧会话
    await clearStaleSession();
    
    // 刷新二维码
    try {
        console.log('[QQ Login] 刷新二维码...');
        await requestWebUI('/QQLogin/RefreshQRcode', {}, { timeout: QR_REQUEST_TIMEOUT_MS });
        await new Promise(resolve => setTimeout(resolve, 300));
    } catch (error: any) {
        // 这里以前是直接抛出，前端只看到「二维码获取失败」。
        // 实际上 NapCat 只是登录服务被上一次的快速登录账号占住了，
        // 清一下 + 重启就能恢复，不该让用户自己去猜。
        if (isQrServiceError(error?.message || '')) {
            console.warn('[QQ Login] 二维码服务异常，尝试自动恢复:', error.message);
            await recoverQrService();
            await requestWebUI('/QQLogin/RefreshQRcode', {}, { timeout: QR_REQUEST_TIMEOUT_MS });
            await new Promise(resolve => setTimeout(resolve, 300));
        }
        else {
            throw error;
        }
    }
    
    // 获取二维码
    console.log('[QQ Login] 获取二维码...');
    let result;
    try {
        result = await requestWebUI('/QQLogin/GetQQLoginQrcode', {}, { timeout: QR_REQUEST_TIMEOUT_MS });
    } catch (error: any) {
        if (/QQ Is Logined/i.test(error.message)) {
            await logout();
        }
        // 登录服务被残留的快速登录账号占住时，单纯 Refresh 一次救不回来，
        // 要清掉那个账号（必要时重启登录服务）再取。
        if (isQrServiceError(error?.message || '')) {
            console.warn('[QQ Login] 取二维码异常，尝试自动恢复:', error.message);
            await recoverQrService();
        }
        await requestWebUI('/QQLogin/RefreshQRcode', {}, { timeout: QR_REQUEST_TIMEOUT_MS });
        await new Promise(resolve => setTimeout(resolve, 300));
        result = await requestWebUI('/QQLogin/GetQQLoginQrcode', {}, { timeout: QR_REQUEST_TIMEOUT_MS });
    }
    
    const raw = result.qrcode || result.qrCode || result.qrUrl || result.qr_url || result.image || result.base64;
    if (!raw) {
        console.error('[QQ Login] NapCat返回数据:', JSON.stringify(result));
        throw new Error('NapCat 未返回登录二维码');
    }
    
    console.log('[QQ Login] 二维码获取成功');
    
    let qrImage: string;
    if (/^data:image\//i.test(raw)) {
        qrImage = raw;
    } else if (/^[a-z0-9+/]+={0,2}$/i.test(raw) && raw.length > 128) {
        qrImage = `data:image/png;base64,${raw}`;
    } else {
        qrImage = await QRCode.toDataURL(raw, { width: 280, margin: 1 });
    }
    
    const task = {
        id: crypto.randomBytes(18).toString('hex'),
        owner: '',
        status: 'waiting_scan' as QqLoginTaskStatus,
        qrImage,
        expiresAt: Date.now() + TTL_MS,
    };
    
    // 保存任务到全局变量
    globalThis._qqLoginTask = task;
    
    console.log('[QQ Login] 登录任务创建成功，ID:', task.id);
    
    return taskPublic(task);
}

async function queryLoginStatus(taskId: string): Promise<QqLoginTask> {
    loginSettings();
    const task = globalThis._qqLoginTask;
    
    if (!task || task.id !== taskId) {
        throw new Error('登录任务不存在或已过期');
    }
    
    if (task.result) return taskPublic(task);
    
    if (task.expiresAt <= Date.now()) {
        throw new Error('登录任务已过期');
    }
    
    const state = await requestWebUI('/QQLogin/CheckLoginStatus');
    const text = `${state.status || ''} ${state.message || ''}`.toLowerCase();
    
    if (state.isLogin === true) {
        task.status = 'confirmed';
        try {
            const user = normalize(await requestWebUI('/QQLogin/GetQQLoginInfo'));
            if (user.uin) {
                task.user = user;
            }
        } catch {}
    } else if (/scanned|待确认|等待确认/.test(text)) {
        task.status = 'scanned';
    } else if (/expired|timeout|过期|失效/.test(text)) {
        task.status = 'expired';
    }
    
    return taskPublic(task);
}

async function getMiniappCode(taskId: string): Promise<{ code: string; nickname: string }> {
    loginSettings();
    const task = globalThis._qqLoginTask;
    
    if (!task || task.id !== taskId) {
        throw new Error('登录任务不存在或已过期');
    }
    
    if (task.result) return { code: task.result.code, nickname: task.result.nickname };
    
    if (task.status !== 'confirmed') {
        throw new Error('请先完成 QQ 扫码确认');
    }
    
    const token = pluginToken();
    const openAuthEndpoint = napCatOpenAuthEndpoint();
    
    // 检查插件状态。
    // 扫码确认后 QQ 要重新建立内核上下文，ready 会滞后几秒到几十秒；
    // 面板上「确认登录」按下去到真正能取码之间的空窗就靠这里轮询兜住。
    // 窗口给到 180 秒：慢一点的手机扫码 + 二次确认 + 内核初始化都够用，
    // 太短会在用户还在扫码时就把任务判失败。
    let ready = false;
    let unauthorized = 0;
    let lastReason = '';
    for (let i = 0; i < 360; i++) {
        try {
            const health = await axios.get(apiUrl(openAuthEndpoint, '/status'), {
                timeout: 5000,
                headers: { 'Authorization': `Bearer ${token}` },
                // 插件在 QQ 未登录时返回 503，这不是异常，是「还在等登录」的中间态，
                // 必须当正常响应读出来，否则重试多少次都只看到 throw。
                validateStatus: status => status === 200 || status === 503,
            });
            if (health.data?.ok === true && health.data?.ready === true) {
                ready = true;
                break;
            }
            const reason = String((health.data && health.data.message) || '').trim();
            if (reason) lastReason = reason;
            if (health.status === 401) unauthorized += 1;
        } catch (error: any) {
            if (error?.response?.status === 401) unauthorized += 1;
        }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    
    if (!ready) {
        // 认证失败和「QQ 还没登录上」是两回事，别混成一句话：
        // token 不对的话再等多久都不会好，直接指出去改哪个文件。
        if (unauthorized >= 3) {
            throw new Error('NapCat 插件认证失败（401）：插件 token 与程序读取的不一致，请检查 qq-miniapp-openauth/config.json 的 token');
        }
        if (/context not available/i.test(lastReason)) {
            throw new Error('QQ 还没有登录成功：NapCat 内核上下文未建立，请在手机 QQ 上完成扫码并点击确认后重新获取');
        }
        throw new Error(`QQ 已确认登录，但 NapCat 上下文尚未就绪，请稍后重试${lastReason ? '（' + lastReason + '）' : ''}`);
    }
    
    // 获取小程序授权码
    const result = await axios.post(apiUrl(openAuthEndpoint, '/miniapp'),
        { appId: QQ_MINIAPP_APP_ID, interactive: true },
        {
            timeout: REQUEST_TIMEOUT_MS,
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`,
            },
        }
    );
    
    const authCode = String(result.data?.code || '').trim();
    if (!result.data?.ok || !authCode) {
        throw new Error(result.data?.error || 'NapCat 未返回小程序授权 Code');
    }
    
    // 保存结果
    task.result = {
        code: authCode,
        uin: String(result.data?.uin || task.user?.uin || '').trim(),
        nickname: String(result.data?.nickname || task.user?.nickname || '').trim(),
    };
    
    // 登出NapCat临时会话，节省资源并避免QQ异地登录被封
    console.log('[QQ Login] 获取授权码成功，登出NapCat会话...');
    task.status = 'cleaning';
    task.cleanupPromise = logout()
        .catch((error) => {
            task.status = 'cleanup_failed';
            console.error('[QQ Login] 登出失败:', error.message);
        });
    
    return { code: authCode, nickname: task.result.nickname };
}

async function cancelLoginTask(taskId: string): Promise<void> {
    const task = globalThis._qqLoginTask;
    if (!task || task.id !== taskId) return;
    
    if (task.status === 'confirmed' || task.status === 'scanned') {
        await logout().catch(() => {});
    }
    delete globalThis._qqLoginTask;
}

export {
    cancelLoginTask,
    createLoginTask,
    getMiniappCode,
    QQ_MINIAPP_APP_ID,
    queryLoginStatus,
};
