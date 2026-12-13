export {};

const { getDataFile } = require('../config/runtime-paths');

/**
 * 卡密池：激活（注册）、续费、购买登录额度都走这里。
 *
 * - days   加到用户到期时间（0 表示不改时长，纯额度卡）
 * - quota  加到用户登录额度上限（默认额度 2，见 user-store）
 * - 核销后记录 usedAt/usedBy；注册失败等场景可 rollback 恢复为未使用
 * - disabled 由管理员作废，作废的卡不可再核销
 */

const CARDS_FILE: string = getDataFile('cards.json');

interface CardRecord {
    code: string;
    days: number;
    hours: number;
    quota: number;
    createdAt: number;
    usedAt: number;
    usedBy: string;
    disabled: boolean;
}

interface CardsData {
    cards: CardRecord[];
}

// 去掉易混字符（0/O、1/I/L），生成 16 位 XXXX-XXXX-XXXX-XXXX
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function randomCode(): string {
    let out = '';
    for (let i = 0; i < 16; i++) {
        if (i > 0 && i % 4 === 0) out += '-';
        out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    }
    return out;
}

function normalize(raw: any): CardsData {
    const cards = Array.isArray(raw?.cards) ? raw.cards : [];
    return {
        cards: cards.map((item: any) => ({
            code: String(item?.code || ''),
            days: Math.max(0, Math.round(Number(item?.days) || 0)),
            hours: Math.max(0, Math.round(Number(item?.hours) || 0)),
            quota: Math.max(0, Math.round(Number(item?.quota) || 0)),
            createdAt: Number(item?.createdAt) || 0,
            usedAt: Number(item?.usedAt) || 0,
            usedBy: String(item?.usedBy || ''),
            disabled: !!item?.disabled,
        })).filter((item: CardRecord) => item.code),
    };
}

function load(): CardsData {
    try {
        const fs = require('node:fs');
        if (!fs.existsSync(CARDS_FILE)) return { cards: [] };
        return normalize(JSON.parse(fs.readFileSync(CARDS_FILE, 'utf8')));
    } catch {
        return { cards: [] };
    }
}

function save(data: CardsData): void {
    const fs = require('node:fs');
    const path = require('node:path');
    fs.mkdirSync(path.dirname(CARDS_FILE), { recursive: true });
    fs.writeFileSync(CARDS_FILE, JSON.stringify(data, null, 2), 'utf8');
}

function cardStatus(card: CardRecord): 'unused' | 'used' | 'disabled' {
    if (card.disabled) return 'disabled';
    if (card.usedAt) return 'used';
    return 'unused';
}

function listCards(): Array<CardRecord & { status: string }> {
    return load().cards
        .slice()
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(card => ({ ...card, status: cardStatus(card) }));
}

function createCards(input: { count?: any; days?: any; hours?: any; quota?: any }): { ok: boolean; error?: string; cards?: string[] } {
    const count = Math.max(1, Math.min(200, Math.round(Number(input?.count) || 0)));
    const days = Math.max(0, Math.min(3650, Math.round(Number(input?.days) || 0)));
    const hours = Math.max(0, Math.min(24 * 30, Math.round(Number(input?.hours) || 0)));
    const quota = Math.max(0, Math.min(100, Math.round(Number(input?.quota) || 0)));
    // 时间卡按天/小时计时长，额度卡按个增加登录位，二者至少填一项
    if (!days && !hours && !quota) return { ok: false, error: '时间卡填天数或小时，额度卡填个数，至少填一项' };

    const data = load();
    const codes: string[] = [];
    for (let i = 0; i < count; i++) {
        let code = randomCode();
        let guard = 0;
        while (data.cards.some(c => c.code === code) && guard++ < 20) code = randomCode();
        data.cards.push({
            code,
            days,
            hours,
            quota,
            createdAt: Date.now(),
            usedAt: 0,
            usedBy: '',
            disabled: false,
        });
        codes.push(code);
    }
    save(data);
    return { ok: true, cards: codes };
}

/** 核销：标记已用并返回卡信息；失败时 error 为中文原因。 */
function redeem(code: string): { ok: boolean; error?: string; card?: CardRecord } {
    const normalized = String(code || '').trim().toUpperCase();
    if (!normalized) return { ok: false, error: '请填写卡密' };
    const data = load();
    const card = data.cards.find(c => c.code.toUpperCase() === normalized);
    if (!card) return { ok: false, error: '卡密不存在' };
    if (card.disabled) return { ok: false, error: '卡密已作废' };
    if (card.usedAt) return { ok: false, error: '卡密已被使用' };
    card.usedAt = Date.now();
    save(data);
    return { ok: true, card: { ...card } };
}

/** 核销失败回滚（例如用户创建失败时把卡恢复为未使用）。 */
function rollback(code: string, usedAt: number): void {
    const data = load();
    const card = data.cards.find(c => c.code === String(code || '').trim().toUpperCase());
    if (card && card.usedAt === usedAt) {
        card.usedAt = 0;
        card.usedBy = '';
        save(data);
    }
}

function markUsedBy(code: string, userId: string): void {
    const data = load();
    const card = data.cards.find(c => c.code === String(code || '').trim().toUpperCase());
    if (card) {
        card.usedBy = String(userId || '');
        save(data);
    }
}

/** 只读查询：返回卡密状态与内容，不改变任何状态（兑换前先查可用性）。 */
function queryCard(code: string): { ok: boolean; status: string; card?: CardRecord } {
    const normalized = String(code || '').trim().toUpperCase();
    if (!normalized) return { ok: false, status: 'not_found' };
    const card = load().cards.find(c => c.code.toUpperCase() === normalized);
    if (!card) return { ok: false, status: 'not_found' };
    return { ok: true, status: cardStatus(card), card };
}

/** 删除卡密记录（任何状态均可删，用于清理）。 */
function deleteCard(code: string): { ok: boolean; error?: string } {
    const normalized = String(code || '').trim().toUpperCase();
    const data = load();
    const index = data.cards.findIndex(c => c.code.toUpperCase() === normalized);
    if (index < 0) return { ok: false, error: '卡密不存在' };
    data.cards.splice(index, 1);
    save(data);
    return { ok: true };
}

function disableCard(code: string): { ok: boolean; error?: string } {
    const normalized = String(code || '').trim().toUpperCase();
    const data = load();
    const card = data.cards.find(c => c.code.toUpperCase() === normalized);
    if (!card) return { ok: false, error: '卡密不存在' };
    if (card.usedAt) return { ok: false, error: '卡密已使用，无法作废' };
    card.disabled = true;
    save(data);
    return { ok: true };
}

module.exports = {
    listCards,
    createCards,
    redeem,
    rollback,
    markUsedBy,
    disableCard,
    deleteCard,
    queryCard,
};
