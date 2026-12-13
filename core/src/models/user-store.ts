export {};

const fs = require('node:fs');
const crypto = require('node:crypto');
const { getDataFile, ensureDataDir } = require('../config/runtime-paths');
const { writeJsonFileAtomic } = require('../services/json-db');
const security = require('./auth-security');

const USERS_FILE: string = getDataFile('users.json');
const DAY_MS = 24 * 60 * 60 * 1000;
const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,32}$/;

export interface UserRecord {
    id: string;
    username: string;
    password: string;
    role: 'user' | 'admin';
    createdAt: number;
    expiresAt: number;
    enabled: boolean;
    lastLoginAt: number;
    cardCode: string;
    /** 登录额度上限（QQ+微信总登录位），默认 2，卡密可增加 */
    quota?: number;
    mustChangePassword?: boolean;
}

export interface PublicUser {
    id: string;
    username: string;
    role: 'user' | 'admin';
    createdAt: number;
    expiresAt: number;
    enabled: boolean;
    lastLoginAt: number;
    cardCode: string;
    quota: number;
    expired: boolean;
    remainingDays: number;
}

interface UsersData {
    nextId: number;
    users: UserRecord[];
}

let cache: UsersData | null = null;

function normalize(raw: any): UsersData {
    const data: any = raw && typeof raw === 'object' ? raw : {};
    const users: UserRecord[] = (Array.isArray(data.users) ? data.users : [])
        .map((item: any) => {
            const id = String(item?.id || '').trim();
            const username = String(item?.username || '').trim();
            if (!id || !username || !String(item?.password || '')) return null;
            return {
                id,
                username,
                password: String(item.password),
                role: (item.role === 'admin' ? 'admin' : 'user') as 'user' | 'admin',
                createdAt: Number(item.createdAt) || Date.now(),
                expiresAt: Number(item.expiresAt) || 0,
                enabled: item.enabled !== false,
                lastLoginAt: Number(item.lastLoginAt) || 0,
                cardCode: String(item.cardCode || ''),
                mustChangePassword: item.mustChangePassword === true || undefined,
            };
        })
        .filter(Boolean) as UserRecord[];
    let nextId = Number.parseInt(data.nextId, 10);
    const maxId = users.reduce((m: number, u: UserRecord) => {
        const n = Number.parseInt(String(u.id).replace(/^u/, ''), 10) || 0;
        return Math.max(m, n);
    }, 0);
    if (!Number.isFinite(nextId) || nextId <= maxId) nextId = maxId + 1;
    return { nextId, users };
}

function load(): UsersData {
    if (cache) return cache;
    try {
        ensureDataDir();
        if (fs.existsSync(USERS_FILE)) {
            cache = normalize(JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')));
        } else {
            cache = { nextId: 1, users: [] };
        }
    } catch {
        cache = { nextId: 1, users: [] };
    }
    return cache;
}

function save(): void {
    const data = load();
    ensureDataDir();
    writeJsonFileAtomic(USERS_FILE, data);
}

function toPublic(user: UserRecord): PublicUser {
    const now = Date.now();
    const remainingMs = Math.max(0, Number(user.expiresAt) - now);
    return {
        id: user.id,
        username: user.username,
        role: user.role === 'admin' ? 'admin' : 'user',
        createdAt: user.createdAt,
        expiresAt: user.expiresAt,
        enabled: user.enabled,
        lastLoginAt: user.lastLoginAt,
        cardCode: user.cardCode,
        quota: Number((user as any).quota) > 0 ? Math.round(Number((user as any).quota)) : 2,
        expired: user.expiresAt > 0 && now >= user.expiresAt,
        remainingDays: user.expiresAt > 0 ? Math.ceil(remainingMs / DAY_MS) : 0,
    };
}

function listUsers(): PublicUser[] {
    return load().users.map(toPublic);
}

function findByUsername(username: string): UserRecord | undefined {
    const name = String(username || '').trim().toLowerCase();
    return load().users.find((u: UserRecord) => u.username.toLowerCase() === name);
}

function findById(id: string): UserRecord | undefined {
    return load().users.find((u: UserRecord) => u.id === id);
}

function validateUsername(username: string): string {
    const name = String(username || '').trim();
    if (!USERNAME_PATTERN.test(name)) return '用户名需为 3-32 位字母、数字或下划线';
    if (name.toLowerCase() === 'admin') return '该用户名已被占用';
    return '';
}

function createUser(input: any): { ok: boolean; error?: string; user?: PublicUser } {
    const username = String(input?.username || '').trim();
    const password = String(input?.password || '');
    const expiresAt = Number(input?.expiresAt) || 0;
    const cardCode = String(input?.cardCode || '');
    const quotaInput = Number(input?.quota);
    const quota = Number.isFinite(quotaInput) && quotaInput >= 0 ? Math.round(quotaInput) : 2;
    const role: 'user' | 'admin' = input?.role === 'admin' ? 'admin' : 'user';

    const usernameError = validateUsername(username);
    if (usernameError) return { ok: false, error: usernameError };
    if (findByUsername(username)) return { ok: false, error: '用户名已存在' };

    const strength = security.validatePasswordStrength(password);
    if (!strength.valid) return { ok: false, error: strength.errors.join('；') };

    const data = load();
    const user: UserRecord = {
        id: `u${data.nextId}`,
        username,
        password: security.hashPassword(password),
        role,
        createdAt: Date.now(),
        expiresAt,
        enabled: true,
        lastLoginAt: 0,
        cardCode,
        quota,
    };
    data.nextId += 1;
    data.users.push(user);
    save();
    return { ok: true, user: toPublic(user) };
}

function validateUser(username: string, password: string, ip: string = 'unknown'): any {
    security.loadLoginAttempts();
    const rateLimit = security.checkRateLimit(ip);
    if (!rateLimit.allowed) return { error: 'rate_limit', ...rateLimit };

    const user = findByUsername(username);
    if (!user || !security.verifyPassword(password, user.password)) {
        const attempt = security.recordFailedAttempt();
        return attempt.locked
            ? { error: 'locked', message: attempt.message }
            : { error: 'invalid_credentials', message: `用户名或密码错误，剩余尝试次数: ${attempt.remainingAttempts}` };
    }

    security.clearFailedAttempts();

    if (!user.enabled) return { error: 'disabled', message: '该账号已被禁用，请联系管理员' };
    if (user.expiresAt > 0 && Date.now() >= user.expiresAt) {
        return { error: 'expired', message: '该账号已过期，请使用新的卡密续期或联系管理员' };
    }

    if (security.needsRehash(user.password)) {
        user.password = security.hashPassword(password);
        save();
    }
    user.lastLoginAt = Date.now();
    save();

    return {
        ok: true,
        user: {
            userId: user.id,
            username: user.username,
            role: user.role === 'admin' ? 'admin' : 'user',
            expiresAt: user.expiresAt,
            mustChangePassword: user.mustChangePassword === true,
        },
    };
}

function changePassword(userId: string, oldPassword: string, newPassword: string): { ok: boolean; error?: string; message?: string } {
    const user = findById(userId);
    if (!user) return { ok: false, error: '用户不存在' };
    if (!security.verifyPassword(oldPassword, user.password)) return { ok: false, error: '当前密码错误' };
    const validation = security.validatePasswordStrength(newPassword);
    if (!validation.valid) return { ok: false, error: validation.errors.join('；') };
    user.password = security.hashPassword(newPassword);
    delete user.mustChangePassword;
    save();
    return { ok: true, message: '密码修改成功' };
}

function setPassword(userId: string, newPassword: string): { ok: boolean; error?: string; message?: string } {
    const user = findById(userId);
    if (!user) return { ok: false, error: '用户不存在' };
    const validation = security.validatePasswordStrength(newPassword);
    if (!validation.valid) return { ok: false, error: validation.errors.join('；') };
    user.password = security.hashPassword(newPassword);
    save();
    return { ok: true, message: '密码已重置' };
}

function setEnabled(userId: string, enabled: boolean): { ok: boolean; error?: string; user?: PublicUser } {
    const user = findById(userId);
    if (!user) return { ok: false, error: '用户不存在' };
    user.enabled = enabled === true;
    save();
    return { ok: true, user: toPublic(user) };
}

/** 直接设置到期时间，或按天追加（addDays 优先）。 */
function setExpires(userId: string, payload: any): { ok: boolean; error?: string; user?: PublicUser } {
    const user = findById(userId);
    if (!user) return { ok: false, error: '用户不存在' };
    const addDays = Number(payload?.addDays);
    if (Number.isFinite(addDays) && addDays !== 0) {
        const base = Math.max(Date.now(), Number(user.expiresAt) || 0);
        user.expiresAt = base + Math.round(addDays * DAY_MS);
    } else {
        const expiresAt = Number(payload?.expiresAt);
        // 0 表示永久有效（面板上的「设为永久」）
        if (!Number.isFinite(expiresAt) || expiresAt < 0) return { ok: false, error: '到期时间无效' };
        user.expiresAt = Math.floor(expiresAt);
    }
    save();
    return { ok: true, user: toPublic(user) };
}

/** 修改用户角色（user / admin）。 */
function setRole(userId: string, role: string): { ok: boolean; error?: string; user?: PublicUser } {
    const user = findById(userId);
    if (!user) return { ok: false, error: '用户不存在' };
    if (role !== 'admin' && role !== 'user') return { ok: false, error: '角色无效' };
    user.role = role;
    save();
    return { ok: true, user: toPublic(user) };
}

/** 购买额度：给用户增加登录额度上限。 */
function addQuota(userId: string, amount: number): { ok: boolean; error?: string; user?: PublicUser } {
    const user = findById(userId);
    if (!user) return { ok: false, error: '用户不存在' };
    const add = Math.round(Number(amount) || 0);
    if (!add) return { ok: false, error: '额度数量无效' };
    const current = Number(user.quota) > 0 ? Number(user.quota) : 2;
    user.quota = Math.max(0, current + add);
    save();
    return { ok: true, user: toPublic(user) };
}

function deleteUser(userId: string): { ok: boolean; error?: string } {
    const data = load();
    const index = data.users.findIndex((u: UserRecord) => u.id === userId);
    if (index < 0) return { ok: false, error: '用户不存在' };
    data.users.splice(index, 1);
    save();
    return { ok: true };
}

/** 生成一次性的随机密码，供管理员建号或重置使用。 */
function randomPassword(length: number = 12): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const bytes = crypto.randomBytes(length);
    let out = '';
    for (let i = 0; i < length; i += 1) out += alphabet[bytes[i] % alphabet.length];
    return out;
}

module.exports = {
    listUsers,
    findByUsername,
    findById,
    validateUsername,
    createUser,
    validateUser,
    changePassword,
    setPassword,
    setEnabled,
    setExpires,
    addQuota,
    setRole,
    deleteUser,
    randomPassword,
    toPublic,
    DAY_MS,
};
