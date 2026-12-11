import type { NextFunction, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

const crypto = require('node:crypto');
const store = require('../../models/store');
const { normalizeAccountRef, resolveAccountId } = require('../../services/account-resolver');
const sessionRegistry = require('../../models/session-registry');
const { runWithUser, getCurrentUser, isAdmin } = require('../../models/auth-context');

interface AuthenticatedRequest extends Request {
    adminToken?: string;
    user?: any;
}

function getClientIp(req: Request): string {
    const cfIp = req.headers['cf-connecting-ip'];
    if (cfIp) return String(cfIp).trim();
    const realIp = req.headers['x-real-ip'];
    if (realIp) return String(realIp).trim();
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) {
        const first = String(forwarded).split(',').map(item => item.trim()).find(Boolean);
        if (first) return first;
    }
    const address = req.ip || (req as any).connection?.remoteAddress || req.socket?.remoteAddress;
    return String(address || 'unknown').replace(/^::ffff:/, '');
}

const issueToken = (): string => crypto.randomBytes(24).toString('hex');

function createAuthRequired(ctx: AdminContext) {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
        const token = String(req.headers['x-admin-token'] || '');
        const user = token ? sessionRegistry.get(token) : null;
        if (!user) {
            res.status(401).json({ ok: false, error: '登录已过期，请重新登录' });
            return;
        }
        req.adminToken = token;
        req.user = user;
        // 把登录身份放进当前请求的异步上下文，供账号归属过滤使用
        runWithUser(user, () => next());
    };
}

/** 管理员专属接口：用户管理、卡密管理。 */
function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
    const user = req.user || getCurrentUser();
    if (!user || user.role !== 'admin') {
        res.status(403).json({ ok: false, error: '仅超级管理员可执行此操作' });
        return;
    }
    next();
}

/** 账号归属：没有 ownerId 的历史账号归超级管理员。 */
function accountOwnerId(account: any): string {
    const owner = String(account?.ownerId || '').trim();
    return owner || 'admin';
}

function rawAccountList(ctx: AdminContext): any[] {
    try {
        if (ctx.provider && typeof ctx.provider.getAccounts === 'function') {
            const data = ctx.provider.getAccounts();
            if (Array.isArray(data?.accounts)) return data.accounts;
        }
    } catch {
        // Fall back to persistent storage.
    }
    const data = store.getAccounts ? store.getAccounts() : { accounts: [] };
    return Array.isArray(data.accounts) ? data.accounts : [];
}

function getAccountList(ctx: AdminContext): any[] {
    const all = rawAccountList(ctx);
    const user = getCurrentUser();
    if (!user || user.role === 'admin') return all;
    return all.filter((account: any) => accountOwnerId(account) === user.userId);
}

function getAccountIds(ctx: AdminContext): string[] {
    return getAccountList(ctx).map((account: any) => String(account.id || '')).filter(Boolean);
}

function isAccountVisible(ctx: AdminContext, accountId: string): boolean {
    const id = String(accountId || '').trim();
    if (!id) return false;
    return getAccountList(ctx).some((account: any) => String(account.id || '') === id);
}

const isSoftRuntimeError = (err: any): boolean => {
    const message = String(typeof err === 'string' ? err : err?.message || '');
    return message === '账号未运行' || message === 'API Timeout';
};

function isGatewayProtocolError(err: any): boolean {
    const message = String(typeof err === 'string' ? err : err?.message || '').trim();
    return String(err?.name || '') === 'GatewayError'
        || typeof err?.errorMessage === 'string'
        || typeof err?.error_message === 'string'
        || /^(?:[\w-]+\.)+[\w-]+(?:\s+.*?)?\bcode=\d+(?:\s|$)/.test(message);
}

function getProtocolErrorMessage(err: any): string {
    const direct = String(err?.errorMessage || err?.error_message || '').trim();
    if (direct) return direct;

    const message = String(typeof err === 'string' ? err : err?.message || '').trim();
    if (!isGatewayProtocolError(err)) return '';
    return message.match(/\bcode=\d+\b\s*(.*)$/)?.[1]?.trim() || '';
}

function handleApiError(res: Response, err: any): void {
    const protocolMessage = getProtocolErrorMessage(err);
    const payload: any = {
        ok: false,
        error: protocolMessage || (typeof err === 'string' ? err : err?.message) || 'Unknown error',
    };
    if (protocolMessage) payload.errorMessage = protocolMessage;
    const errorCode = Number(err?.code);
    if (Number.isFinite(errorCode) && errorCode !== 0) payload.errorCode = errorCode;
    if (isSoftRuntimeError(err) || isGatewayProtocolError(err)) {
        res.json(payload);
        return;
    }
    res.status(500).json(payload);
}

function resolveAccId(ctx: AdminContext, rawRef: any): string {
    const input = normalizeAccountRef(rawRef);
    if (!input) return '';
    if (ctx.provider && typeof ctx.provider.resolveAccountId === 'function') {
        const resolvedByProvider = normalizeAccountRef(ctx.provider.resolveAccountId(input));
        if (resolvedByProvider && isAccountVisible(ctx, resolvedByProvider)) return resolvedByProvider;
    }
    const resolved = resolveAccountId(getAccountList(ctx), input);
    if (resolved) return resolved;
    // 普通用户不能通过猜 ID 操作别人的账号
    if (!isAdmin()) return '';
    return input;
}

function getAccId(ctx: AdminContext, req: Request): string {
    return resolveAccId(ctx, req.headers['x-account-id']);
}

function buildKnownFriendGidSettings(accountId: string): {
    knownFriendGids: any[];
    knownFriendGidSyncCooldownSec: number;
    friendsListCacheTtlSec: number;
} {
    return {
        knownFriendGids: store.getKnownFriendGids(accountId),
        knownFriendGidSyncCooldownSec: store.getKnownFriendGidSyncCooldownSec(accountId),
        friendsListCacheTtlSec: store.getFriendsListCacheTtlSec(accountId),
    };
}

module.exports = {
    getClientIp,
    issueToken,
    createAuthRequired,
    requireAdmin,
    getAccountList,
    getAccountIds,
    isAccountVisible,
    accountOwnerId,
    isSoftRuntimeError,
    isGatewayProtocolError,
    getProtocolErrorMessage,
    handleApiError,
    resolveAccId,
    getAccId,
    buildKnownFriendGidSettings,
    getCurrentUser,
};
