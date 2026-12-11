export {};

const { AsyncLocalStorage } = require('node:async_hooks');

/**
 * 登录用户的环境上下文。
 *
 * 面板里几乎所有账号相关逻辑（getAccountList / resolveAccId / 各类 provider 调用）
 * 都以 ctx 为参数，没有 req。与其把 user 一路手工透传到每个函数签名，
 * 不如在鉴权中间件入口用 AsyncLocalStorage 打一次标记：
 * 后续整条同步/异步调用链都能读到当前请求的登录用户，用于账号归属过滤。
 */
export interface AuthUser {
    userId: string;
    username: string;
    role: 'admin' | 'user';
    expiresAt?: number;
}

const storage: any = new AsyncLocalStorage();

function runWithUser<T>(user: AuthUser | null, fn: () => T): T {
    if (!user) return fn();
    return storage.run({ user }, fn);
}

function getCurrentUser(): AuthUser | null {
    const store: any = storage.getStore();
    return store && store.user ? store.user : null;
}

function isAdmin(user: AuthUser | null = getCurrentUser()): boolean {
    return !!user && user.role === 'admin';
}

module.exports = { runWithUser, getCurrentUser, isAdmin };
