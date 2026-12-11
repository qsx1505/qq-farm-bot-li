export {};

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { getRuntimePaths } = require('../config/runtime-paths');
const { writeJsonFileAtomic } = require('../services/json-db');
const userStore = require('./user-store');

/**
 * 登录会话登记表：token → 登录身份。
 *
 * 原来的面板只有单管理员，token 只需判断「存在与否」；
 * 引入普通用户后，每条请求都要知道是哪个用户在操作，才能做账号归属过滤。
 */
export interface SessionUser {
    userId: string;
    username: string;
    role: 'admin' | 'user';
    expiresAt?: number;
}

const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface SessionEntry {
    userId: string;
    username: string;
    role: 'admin' | 'user';
    issuedAt: number;
}

let entries: Map<string, SessionEntry> | null = null;

function sessionFile(): string {
    return path.join(getRuntimePaths().runtimeDir, 'user-sessions.json');
}

function hashToken(token: string): string {
    return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function load(): Map<string, SessionEntry> {
    if (entries) return entries;
    entries = new Map();
    try {
        const file = sessionFile();
        if (!fs.existsSync(file)) return entries;
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        const list = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
        const now = Date.now();
        for (const item of list) {
            const hash = String(item?.hash || '');
            const issuedAt = Number(item?.issuedAt) || 0;
            if (!/^[a-f0-9]{64}$/i.test(hash)) continue;
            if (now - issuedAt >= DEFAULT_TTL_MS) continue;
            entries.set(hash, {
                userId: String(item?.userId || ''),
                username: String(item?.username || ''),
                role: item?.role === 'admin' ? 'admin' : 'user',
                issuedAt,
            });
        }
    } catch {
        entries = new Map();
    }
    return entries;
}

function persist(): void {
    const map = load();
    try {
        writeJsonFileAtomic(sessionFile(), {
            sessions: Array.from(map, ([hash, entry]) => ({ hash, ...entry })),
        });
    } catch {
        // 会话文件写失败不应阻断登录，退化为内存会话
    }
}

function create(token: string, user: SessionUser): void {
    const map = load();
    map.set(hashToken(token), {
        userId: String(user.userId),
        username: String(user.username),
        role: user.role,
        issuedAt: Date.now(),
    });
    persist();
}

/** 读取并校验会话；普通用户到期或禁用后立即失效。 */
function get(token: string): SessionUser | null {
    const raw = String(token || '').trim();
    if (!raw) return null;
    const map = load();
    const hash = hashToken(raw);
    const entry = map.get(hash);
    if (!entry) return null;
    if (Date.now() - entry.issuedAt >= DEFAULT_TTL_MS) {
        map.delete(hash);
        persist();
        return null;
    }
    if (entry.role === 'admin') {
        return { userId: 'admin', username: entry.username || 'admin', role: 'admin' };
    }
    const user = userStore.findById(entry.userId);
    if (!user || !user.enabled) {
        map.delete(hash);
        persist();
        return null;
    }
    if (user.expiresAt > 0 && Date.now() >= user.expiresAt) {
        map.delete(hash);
        persist();
        return null;
    }
    return { userId: user.id, username: user.username, role: 'user', expiresAt: user.expiresAt };
}

function remove(token: string): void {
    const map = load();
    if (map.delete(hashToken(String(token || '')))) persist();
}

function removeByUser(userId: string): void {
    const map = load();
    let changed = false;
    for (const [hash, entry] of map.entries()) {
        if (entry.userId === userId) {
            map.delete(hash);
            changed = true;
        }
    }
    if (changed) persist();
}

function clear(): void {
    const map = load();
    map.clear();
    persist();
}

module.exports = { create, get, remove, removeByUser, clear };
