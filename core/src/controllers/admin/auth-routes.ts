import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

const { version } = require('../../../package.json');
const { getRuntimeConfig } = require('../../config/config');
const { getSchedulerRegistrySnapshot } = require('../../services/scheduler');
const { createModuleLogger } = require('../../services/logger');
const { getActiveWebBuildId } = require('./web-version');
const adminStore = require('../../models/admin-store');
const userStore = require('../../models/user-store');
const sessionRegistry = require('../../models/session-registry');
const security = require('../../models/auth-security');

const {
    getClientIp,
    issueToken,
    createAuthRequired,
    getAccId,
    handleApiError,
} = require('./middleware');

const adminLogger = createModuleLogger('admin');

function publicLoginPayload(user: any, extra: any = {}): any {
    return {
        token: extra.token,
        role: user.role,
        user: { username: user.username },
        expiresAt: user.expiresAt || 0,
        mustChangePassword: user.mustChangePassword === true,
    };
}

function mountAuthRoutes(app: Application, ctx: AdminContext): void {
    const authRequired = createAuthRequired(ctx);

    app.post('/api/login', (req: Request, res: Response) => {
        const { username, password } = req.body || {};
        if (!username || !password) {
            return res.status(401).json({ ok: false, error: '请输入用户名和密码' });
        }

        const clientIp = getClientIp(req);
        const inputName = String(username).trim();

        // 超级管理员沿用原来的限流与锁定策略
        const adminInfo = adminStore.getAdminInfo();
        if (inputName === adminInfo.username) {
            const result = adminStore.validateAdmin(inputName, String(password), clientIp);
            if (result?.error) {
                const statusCode = result.error === 'rate_limit' ? 429 : result.error === 'locked' ? 423 : 401;
                adminLogger.warn('登录失败', { username: inputName, error: result.error, ip: clientIp });
                return res.status(statusCode).json({
                    ok: false,
                    error: result.message,
                    errorType: result.error,
                    remainingMs: result.remainingMs,
                });
            }
            const token = issueToken();
            sessionRegistry.create(token, { userId: 'admin', username: result.username, role: 'admin' });
            ctx.tokens.add(token);
            adminLogger.info('超级管理员登录成功', { username: result.username, ip: clientIp });
            return res.json({
                ok: true,
                data: publicLoginPayload({ username: result.username, role: 'admin', mustChangePassword: result.mustChangePassword }, { token }),
            });
        }

        const result = userStore.validateUser(inputName, String(password), clientIp);
        if (result?.error) {
            const statusCode = result.error === 'rate_limit' ? 429 : result.error === 'locked' ? 423 : 401;
            adminLogger.warn('普通用户登录失败', { username: inputName, error: result.error, ip: clientIp });
            return res.status(statusCode).json({
                ok: false,
                error: result.message,
                errorType: result.error,
                remainingMs: result.remainingMs,
            });
        }

        const token = issueToken();
        sessionRegistry.create(token, result.user);
        ctx.tokens.add(token);
        adminLogger.info('普通用户登录成功', { username: result.user.username, ip: clientIp });
        return res.json({
            ok: true,
            data: publicLoginPayload({
                username: result.user.username,
                role: result.user.role,
                expiresAt: result.user.expiresAt,
                mustChangePassword: result.user.mustChangePassword,
            }, { token }),
        });
    });

    // 卡密注册：卡密即开通时长，注册后立即可登录
    app.post('/api/register', (req: Request, res: Response) => {
        const { username, password, cardCode } = req.body || {};
        const cardStore = require('../../models/card-store');
        const clientIp = getClientIp(req);
        try {
            if (!username || !password) {
                return res.status(400).json({ ok: false, error: '请填写用户名和密码' });
            }
            security.loadLoginAttempts();
            const limit = security.checkRateLimit(clientIp);
            if (!limit.allowed) {
                return res.status(429).json({ ok: false, error: '操作过于频繁，请稍后再试', errorType: 'rate_limit', remainingMs: limit.remainingMs });
            }

            const usernameError = userStore.validateUsername(String(username));
            if (usernameError) return res.status(400).json({ ok: false, error: usernameError });

            const strength = security.validatePasswordStrength(String(password));
            if (!strength.valid) return res.status(400).json({ ok: false, error: strength.errors.join('；') });

            // 注册必须凭卡密激活：卡密的天数写入初始有效期、额度加到默认额度(2)上。
            const code = String(cardCode || '').trim();
            if (!code) {
                return res.status(400).json({ ok: false, error: '请填写卡密，凭卡密激活后才能使用' });
            }
            const redeemed = cardStore.redeem(code);
            if (!redeemed.ok) {
                return res.status(400).json({ ok: false, error: redeemed.error || '卡密无效' });
            }
            const card = redeemed.card as any;
            const addMs = (Number(card.days) || 0) * 24 * 60 * 60 * 1000 + (Number(card.hours) || 0) * 60 * 60 * 1000;
            const expiresAt = addMs > 0 ? Date.now() + addMs : 0;
            const created = userStore.createUser({
                username: String(username).trim(),
                password: String(password),
                expiresAt,
                quota: 2 + (card.quota || 0),
                cardCode: code,
            });
            if (!created.ok) {
                // 用户创建失败（如并发重名）时把卡密恢复为未使用，避免白白核销
                cardStore.rollback(code, card.usedAt);
                return res.status(400).json({ ok: false, error: created.error || '注册失败' });
            }
            cardStore.markUsedBy(code, created.user!.id);

            const token = issueToken();
            const user = created.user!;
            sessionRegistry.create(token, { userId: user.id, username: user.username, role: 'user', expiresAt: user.expiresAt });
            ctx.tokens.add(token);
            adminLogger.info('新用户注册成功', { username: user.username, ip: clientIp });

            return res.json({
                ok: true,
                data: publicLoginPayload({ username: user.username, role: 'user', expiresAt: user.expiresAt }, { token }),
            });
        } catch (e: any) {
            return handleApiError(res, e);
        }
    });

    // 找回密码：必须持有「时间卡密」——该用户名下用过（注册或续费）、且含有效天数的卡。
    app.post('/api/forgot-password', (req: Request, res: Response) => {
        const { username, cardCode, newPassword } = req.body || {};
        const clientIp = getClientIp(req);
        const cardStore = require('../../models/card-store');
        try {
            if (!username || !cardCode || !newPassword) {
                return res.status(400).json({ ok: false, error: '请填写用户名、时间卡密和新密码' });
            }
            security.loadLoginAttempts();
            const limit = security.checkRateLimit(clientIp);
            if (!limit.allowed) {
                return res.status(429).json({ ok: false, error: '操作过于频繁，请稍后再试', errorType: 'rate_limit', remainingMs: limit.remainingMs });
            }
            const strength = security.validatePasswordStrength(String(newPassword));
            if (!strength.valid) return res.status(400).json({ ok: false, error: strength.errors.join('；') });

            const user = userStore.findByUsername(String(username).trim());
            if (!user) return res.status(400).json({ ok: false, error: '用户不存在' });

            const queried = cardStore.queryCard(String(cardCode));
            if (!queried.ok || !queried.card) {
                return res.status(400).json({ ok: false, error: '卡密不存在' });
            }
            const card = queried.card;
            if (!(Number(card.days) > 0)) {
                return res.status(400).json({ ok: false, error: '仅支持时间卡密（卡内需含有效天数），额度卡不能用于找回密码' });
            }
            if (String(card.usedBy || '') !== String(user.id)) {
                return res.status(400).json({ ok: false, error: '卡密与该用户不匹配：只能使用该用户名下用过的注册卡或续费卡' });
            }

            const result = userStore.setPassword(String(user.id), String(newPassword));
            if (!result.ok) {
                return res.status(400).json({ ok: false, error: result.error || '重置失败' });
            }
            // 改密后踢掉该用户已有会话，强制用新密码重新登录
            sessionRegistry.removeByUser(String(user.id));
            adminLogger.info('卡密找回密码成功', { username: user.username, ip: clientIp });
            return res.json({ ok: true, message: '密码已重置，请用新密码登录' });
        } catch (e: any) {
            return handleApiError(res, e);
        }
    });

    // 更新日志：登录页展示仓库最近提交（日期 + 标题），未登录可用；5 分钟缓存。
    let changelogCache: { at: number; items: Array<{ hash: string; date: string; subject: string }> } | null = null;
    app.get('/api/changelog', (_req: Request, res: Response) => {
        try {
            if (changelogCache && Date.now() - changelogCache.at < 5 * 60 * 1000) {
                return res.json({ ok: true, data: { items: changelogCache.items } });
            }
            const { execSync } = require('node:child_process');
            // git 1.8.3 不支持 --date=format:（2.7+ 才有），用 iso 输出后裁剪到分钟
            const repoRoot = process.env.FARM_REPO_ROOT || process.cwd();
            const out = execSync(
                "git log --no-merges -25 --pretty=format:'%h|%ad|%s' --date=iso",
                { cwd: repoRoot, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] },
            ) || '';
            const items = out.split('\n').filter(Boolean).map((line: string) => {
                const first = line.indexOf('|');
                const second = line.indexOf('|', first + 1);
                if (first < 0 || second < 0) return null;
                return {
                    hash: line.slice(0, first),
                    date: line.slice(first + 1, second).trim().slice(0, 16),
                    subject: line.slice(second + 1).trim(),
                };
            }).filter(Boolean) as Array<{ hash: string; date: string; subject: string }>;
            changelogCache = { at: Date.now(), items };
            return res.json({ ok: true, data: { items } });
        } catch (e: any) {
            return handleApiError(res, e);
        }
    });

    // 账号续费：到期用户凭新买的「时间卡密」自助续费（未登录可用，IP 限频）。
    // 与找回密码的区别：这里用的是全新未核销的卡，不要求 usedBy 匹配。
    app.post('/api/account-renew', (req: Request, res: Response) => {
        const { username, cardCode } = req.body || {};
        const clientIp = getClientIp(req);
        const cardStore = require('../../models/card-store');
        try {
            if (!username || !cardCode) {
                return res.status(400).json({ ok: false, error: '请填写用户名和时间卡密' });
            }
            security.loadLoginAttempts();
            const limit = security.checkRateLimit(clientIp);
            if (!limit.allowed) {
                return res.status(429).json({ ok: false, error: '操作过于频繁，请稍后再试', errorType: 'rate_limit', remainingMs: limit.remainingMs });
            }

            const user = userStore.findByUsername(String(username).trim());
            if (!user) return res.status(400).json({ ok: false, error: '用户不存在' });
            if (Number(user.expiresAt) === 0) {
                return res.status(400).json({ ok: false, error: '该账号已是永久有效，无需续费' });
            }

            const queried = cardStore.queryCard(String(cardCode));
            if (!queried.ok || !queried.card) return res.status(400).json({ ok: false, error: '卡密不存在' });
            if (queried.card.disabled) return res.status(400).json({ ok: false, error: '卡密已作废' });
            if (queried.card.usedAt) return res.status(400).json({ ok: false, error: '卡密已被使用' });
            const addMs = (Number(queried.card.days) || 0) * 24 * 60 * 60 * 1000 + (Number(queried.card.hours) || 0) * 60 * 60 * 1000;
            if (!(addMs > 0)) {
                return res.status(400).json({ ok: false, error: '仅支持时间卡密（含有效天数/小时），额度卡不能用于续费' });
            }

            const redeemed = cardStore.redeem(String(cardCode));
            if (!redeemed.ok) return res.status(400).json({ ok: false, error: redeemed.error || '核销失败' });
            const card = redeemed.card!;
            const base = Math.max(Date.now(), Number(user.expiresAt) || 0);
            userStore.setExpires(String(user.id), { expiresAt: base + addMs });
            cardStore.markUsedBy(card.code, String(user.id));

            const timeParts: string[] = [];
            if (card.days > 0) timeParts.push(`${card.days} 天`);
            if (card.hours > 0) timeParts.push(`${card.hours} 小时`);
            const fresh = userStore.findById(String(user.id));
            const newExp = Number(fresh?.expiresAt) || 0;
            adminLogger.info('账号自助续费', { username: user.username, card: card.code, add: timeParts.join(''), ip: clientIp });
            return res.json({
                ok: true,
                message: `续费成功：有效期 +${timeParts.join('')}，新到期时间 ${new Date(newExp).toLocaleString('zh-CN', { hour12: false })}`,
            });
        } catch (e: any) {
            return handleApiError(res, e);
        }
    });

    app.post('/api/logout', authRequired, (req: Request, res: Response) => {
        const token = (req as any).adminToken;
        if (token) {
            sessionRegistry.remove(token);
            ctx.tokens.delete(token);
        }
        if (ctx.io && token) {
            for (const socket of ctx.io.sockets.sockets.values()) {
                if (String((socket.data as any).adminToken || '') === String(token)) socket.disconnect(true);
            }
        }
        res.json({ ok: true });
    });

    app.post('/api/user/change-password', authRequired, (req: Request, res: Response) => {
        const { oldPassword, newPassword } = req.body || {};
        const user = (req as any).user;
        if (!oldPassword || !newPassword) {
            return res.status(400).json({ ok: false, error: '请提供原密码和新密码' });
        }
        if (!user || user.role !== 'admin') {
            const result = userStore.changePassword(String(user.userId), String(oldPassword), String(newPassword));
            return res.json(result);
        }
        const result = adminStore.changePassword(String(oldPassword), String(newPassword));
        if (result.ok) ctx.tokens.clear();
        return res.json(result);
    });

    app.use('/api', (req: Request, res: Response, next: any) => {
        // 抓包登录的根证书必须能被手机浏览器直接下载（装到手机才能解密），
        // 证书本身是公开信息、不含任何账号数据，所以单独放行这一条。
        if (req.path === '/capture-login/cert') return next();
        if (req.path === '/login' || req.path === '/register' || req.path === '/game-version') return next();
        return authRequired(req, res, next);
    });

    app.get('/api/ping', (_req: Request, res: Response) => {
        res.json({ ok: true, data: { ok: true, uptime: process.uptime(), version, webBuildId: getActiveWebBuildId() } });
    });

    app.get('/api/game-version', async (_req: Request, res: Response) => {
        const { clientVersion, wxClientVersion } = getRuntimeConfig();
        const { getServiceSummary } = require('../../session/ipc');
        res.json({ ok: true, clientVersion, wxClientVersion, botVersion: version, serviceSummary: await getServiceSummary() });
    });

    app.get('/api/auth/validate', (_req: Request, res: Response) => {
        res.json({ ok: true, data: { valid: true } });
    });

    app.get('/api/user/me', (req: Request, res: Response) => {
        const user = (req as any).user;
        if (!user || user.role !== 'admin') {
            const record = user ? userStore.findById(user.userId) : null;
            return res.json({
                ok: true,
                data: {
                    username: user?.username || '',
                    role: 'user',
                    expiresAt: user?.expiresAt || 0,
                    remainingDays: record ? userStore.toPublic(record).remainingDays : 0,
                    quota: record ? userStore.toPublic(record).quota : 2,
                    mustChangePassword: false,
                },
            });
        }
        res.json({ ok: true, data: adminStore.getAdminInfo() });
    });

    app.get('/api/scheduler', async (req: Request, res: Response) => {
        try {
            const id = getAccId(ctx, req);
            if (ctx.provider && typeof ctx.provider.getSchedulerStatus === 'function') {
                const data = await ctx.provider.getSchedulerStatus(id);
                return res.json({ ok: true, data });
            }
            return res.json({
                ok: true,
                data: {
                    runtime: getSchedulerRegistrySnapshot(),
                    worker: null,
                    workerError: 'DataProvider does not support scheduler status',
                },
            });
        } catch (e: any) {
            return handleApiError(res, e);
        }
    });
}

module.exports = { mountAuthRoutes };
