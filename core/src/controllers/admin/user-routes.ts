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
const { createAuthRequired, requireAdmin, handleApiError } = require('./middleware');

function mountUserRoutes(app: Application, ctx: AdminContext): void {
    const authRequired = createAuthRequired(ctx);

    // ===== 用户管理 =====
    app.get('/api/users', authRequired, requireAdmin, (_req: Request, res: Response) => {
        try {
            const users = userStore.listUsers();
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
