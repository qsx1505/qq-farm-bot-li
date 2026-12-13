import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

/**
 * 用户与卡密管理接口（仅超级管理员）。
 *
 * - 普通用户由卡密注册产生，也可以由管理员直接建号；
 * - 卡密以"时长"为核心：生成时指定天数，注册核销后写入用户到期时间；
 * - 到期或禁用的用户，其会话会在下一次请求时立即失效。
 */

const userStore = require('../../models/user-store');
const sessionRegistry = require('../../models/session-registry');
const { createAuthRequired, requireAdmin, handleApiError, getAccountList } = require('./middleware');
const cardStore = require('../../models/card-store');

function mountUserRoutes(app: Application, ctx: AdminContext): void {
    const authRequired = createAuthRequired(ctx);

    /** 核销一张卡密到指定用户：天数加到期时间、额度加登录额度上限。 */
    function redeemToUser(rawCode: string, userId: string): { ok: boolean; error?: string; card?: any } {
        const user = userStore.findById(userId);
        if (!user) return { ok: false, error: '用户不存在' };
        const result = cardStore.redeem(rawCode);
        if (!result.ok) return { ok: false, error: result.error };
        const card = result.card as any;
        const addMs = (Number(card.days) || 0) * 24 * 60 * 60 * 1000 + (Number(card.hours) || 0) * 60 * 60 * 1000;
        // 永久有效（expiresAt=0）的用户不因兑时间卡降级为有限期
        if (addMs > 0 && Number(user.expiresAt) !== 0) {
            const base = Math.max(Date.now(), Number(user.expiresAt) || 0);
            userStore.setExpires(userId, { expiresAt: base + addMs });
        }
        if (card.quota > 0) userStore.addQuota(userId, card.quota);
        cardStore.markUsedBy(card.code, userId);
        return { ok: true, card };
    }

    // ===== 卡密管理（仅超级管理员）=====
    app.get('/api/cards', authRequired, requireAdmin, (_req: Request, res: Response) => {
        try {
            res.json({ ok: true, data: { cards: cardStore.listCards() } });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/cards', authRequired, requireAdmin, (req: Request, res: Response) => {
        try {
            const result = cardStore.createCards(req.body || {});
            if (!result.ok) return res.json({ ok: false, error: result.error });
            res.json({ ok: true, data: { cards: result.cards }, message: `已生成 ${result.cards!.length} 张卡密` });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/cards/:code/disable', authRequired, requireAdmin, (req: Request, res: Response) => {
        try {
            const result = cardStore.disableCard(String(req.params.code || ''));
            res.json(result.ok ? { ok: true, message: '卡密已作废' } : result);
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.delete('/api/cards/:code', authRequired, requireAdmin, (req: Request, res: Response) => {
        try {
            const result = cardStore.deleteCard(String(req.params.code || ''));
            res.json(result.ok ? { ok: true, message: '卡密已删除' } : result);
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // 卡密查询（登录即可）：兑换前确认可用性与卡内天数/额度
    app.post('/api/cards/query', authRequired, (req: Request, res: Response) => {
        try {
            const result = cardStore.queryCard(String(req.body?.code || ''));
            if (!result.ok) {
                return res.json({ ok: true, data: { status: 'not_found', days: 0, quota: 0 } });
            }
            const card = result.card!;
            res.json({
                ok: true,
                data: {
                    status: result.status,
                    days: card.days,
                    hours: card.hours || 0,
                    quota: card.quota,
                    usedAt: card.usedAt || 0,
                    disabled: card.disabled,
                },
            });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/users/:id/role', authRequired, requireAdmin, (req: Request, res: Response) => {
        try {
            const result = userStore.setRole(String(req.params.id || ''), String(req.body?.role || ''));
            res.json(result.ok ? { ok: true, message: '角色已更新' } : result);
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // ===== 卡密兑换 =====
    // 管理员代某用户兑换（续费 / 购买额度）
    app.post('/api/users/:id/redeem', authRequired, requireAdmin, (req: Request, res: Response) => {
        try {
            const result = redeemToUser(String(req.body?.code || ''), String(req.params.id || ''));
            if (!result.ok) return res.json({ ok: false, error: result.error });
            const card = result.card;
            const parts: string[] = [];
            const timeParts: string[] = [];
            if (card.days > 0) timeParts.push(`${card.days} 天`);
            if (card.hours > 0) timeParts.push(`${card.hours} 小时`);
            if (timeParts.length) parts.push(`有效期 +${timeParts.join('')}`);
            if (card.quota > 0) parts.push(`登录额度 +${card.quota}`);
            res.json({ ok: true, data: { card }, message: `兑换成功：${parts.join('，') || '已核销'}` });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // 本人兑换（续费入口）
    app.post('/api/redeem', authRequired, (req: Request, res: Response) => {
        try {
            const user = (req as any).user;
            if (!user) return res.status(401).json({ ok: false, error: '未登录' });
            const result = redeemToUser(String(req.body?.code || ''), String(user.userId));
            if (!result.ok) return res.json({ ok: false, error: result.error });
            const card = result.card;
            const parts: string[] = [];
            const timeParts: string[] = [];
            if (card.days > 0) timeParts.push(`${card.days} 天`);
            if (card.hours > 0) timeParts.push(`${card.hours} 小时`);
            if (timeParts.length) parts.push(`有效期 +${timeParts.join('')}`);
            if (card.quota > 0) parts.push(`登录额度 +${card.quota}`);
            res.json({ ok: true, data: { card }, message: `兑换成功：${parts.join('，') || '已核销'}` });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // ===== 用户管理 =====
    app.get('/api/users', authRequired, requireAdmin, (_req: Request, res: Response) => {
        try {
            const accounts = getAccountList(ctx);
        const users = userStore.listUsers().map((u: any) => ({
            ...u,
            quotaUsed: accounts.filter((a: any) => String(a?.ownerId || '') === String(u.id)).length,
        }));
            res.json({
                ok: true,
                data: {
                    users,
                    total: users.length,
                    active: users.filter((u: any) => u.enabled && !u.expired).length,
                    expired: users.filter((u: any) => u.expired).length,
                    disabled: users.filter((u: any) => !u.enabled).length,
                },
            });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/users', authRequired, requireAdmin, (req: Request, res: Response) => {
        try {
            const { username, password, days, role } = req.body || {};
            // 新建用户默认长期有效；需要限时由管理员后续在列表里设置到期时间。
            const durationDays = Number(days) > 0 ? Math.max(1, Math.min(3650, Math.round(Number(days)))) : 0;
            const finalPassword = String(password || '').trim() || userStore.randomPassword(12);
            const created = userStore.createUser({
                username: String(username || '').trim(),
                password: finalPassword,
                expiresAt: durationDays > 0 ? Date.now() + durationDays * 24 * 60 * 60 * 1000 : 0,
                role: role === 'admin' ? 'admin' : 'user',
                cardCode: 'ADMIN',
            });
            if (!created.ok) return res.json({ ok: false, error: created.error });
            res.json({
                ok: true,
                data: {
                    user: created.user,
                    password: String(password || '').trim() ? '' : finalPassword,
                },
                message: String(password || '').trim() ? '用户已创建' : `用户已创建，初始密码：${finalPassword}`,
            });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/users/:id/enabled', authRequired, requireAdmin, (req: Request, res: Response) => {
        try {
            const enabled = req.body?.enabled === true;
            const result = userStore.setEnabled(String(req.params.id), enabled);
            if (!result.ok) return res.json(result);
            if (!enabled) sessionRegistry.removeByUser(String(req.params.id));
            res.json(result);
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/users/:id/password', authRequired, requireAdmin, (req: Request, res: Response) => {
        try {
            const raw = String(req.body?.password || '').trim();
            const password = raw || userStore.randomPassword(12);
            const result = userStore.setPassword(String(req.params.id), password);
            if (result.ok) sessionRegistry.removeByUser(String(req.params.id));
            res.json({
                ...result,
                data: { password: raw ? '' : password },
                message: result.ok ? (raw ? '密码已重置' : `新密码：${password}`) : result.error,
            });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/users/:id/expires', authRequired, requireAdmin, (req: Request, res: Response) => {
        try {
            const result = userStore.setExpires(String(req.params.id), req.body || {});
            res.json(result);
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.delete('/api/users/:id', authRequired, requireAdmin, (req: Request, res: Response) => {
        try {
            const id = String(req.params.id);
            const result = userStore.deleteUser(id);
            if (result.ok) sessionRegistry.removeByUser(id);
            res.json(result);
        } catch (e: any) {
            handleApiError(res, e);
        }
    });
}

module.exports = { mountUserRoutes };
