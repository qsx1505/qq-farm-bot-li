import type { Application, Response } from 'express';
import type { AdminContext } from './context';
export {};

/**
 * 抓包登录：把 farm-capture（Docker 里的 Go 抓包服务，监听 127.0.0.1:8080）
 * 的接口转发到面板的同源路径 /api/capture-login/*。
 *
 * 为什么由面板代转而不是前端直连 fark.qsxfr.top：
 *   1. 同源，省掉跨域与浏览器对混合内容的限制；
 *   2. 抓包服务只在内网监听时也能用，出口收敛在面板这一处。
 *
 * 上游接口：
 *   GET  /api/health
 *   GET  /api/addresses
 *   GET  /api/cert                （返回 PEM，需要原样透传）
 *   POST /api/session/start       { platform: 'qq' | 'wx' }
 *   GET  /api/session/:id
 *   POST /api/session/:id/stop
 */

const http = require('node:http');

const CAPTURE_BASE = process.env.FARM_CAPTURE_BASE || 'http://127.0.0.1:8080';

function forwardToCapture(method: string) {
    return (req: any, res: Response) => {
        // /api/capture-login/session/start → /api/session/start
        // 注意要补回 /api：farm-capture 的接口本身带 /api 前缀，
        // 旧写法替换成空串会打到 /health 而不是 /api/health，结果 404。
        let suffix = String(req.originalUrl || '').replace(/^\/api\/capture-login/, '/api');
        if (!suffix.startsWith('/')) suffix = `/${suffix}`;

        let target: URL;
        try {
            target = new URL(CAPTURE_BASE + suffix);
        } catch {
            res.status(500).json({ ok: false, error: '抓包服务地址配置无效' });
            return;
        }

        const hasBody = method === 'POST' || method === 'PUT' || method === 'PATCH';
        let body: string | null = null;
        if (hasBody) {
            const raw = req.body && Object.keys(req.body).length ? req.body : {};
            body = JSON.stringify(raw);
        }

        const headers: Record<string, any> = { accept: '*/*' };
        if (body !== null) {
            headers['content-type'] = 'application/json';
            headers['content-length'] = Buffer.byteLength(body);
        }

        const upstream = http.request({
            hostname: target.hostname,
            port: target.port || 80,
            path: target.pathname + target.search,
            method,
            headers,
            timeout: 20_000,
        }, (up: any) => {
            res.status(up.statusCode || 502);
            const contentType = up.headers['content-type'];
            if (contentType) res.setHeader('content-type', contentType);
            const disposition = up.headers['content-disposition'];
            if (disposition) res.setHeader('content-disposition', disposition);
            // 证书是二进制/PEM，必须原样透传，不能按 JSON 处理
            up.pipe(res);
        });

        upstream.on('timeout', () => {
            try { upstream.destroy(new Error('抓包服务响应超时')); } catch {}
        });

        upstream.on('error', (err: any) => {
            if (!res.headersSent) {
                res.status(502).json({
                    ok: false,
                    error: `抓包服务不可用（farm-capture）: ${err && err.message || err}`,
                });
            } else {
                try { res.end(); } catch {}
            }
        });

        if (body !== null) upstream.write(body);
        upstream.end();
    };
}

function mountCaptureLoginRoutes(app: Application, _ctx: AdminContext): void {
    app.get('/api/capture-login/health', forwardToCapture('GET'));
    app.get('/api/capture-login/addresses', forwardToCapture('GET'));
    app.get('/api/capture-login/cert', forwardToCapture('GET'));
    app.post('/api/capture-login/session/start', forwardToCapture('POST'));
    app.get('/api/capture-login/session/:id', forwardToCapture('GET'));
    app.post('/api/capture-login/session/:id/stop', forwardToCapture('POST'));
}

module.exports = { mountCaptureLoginRoutes };
export {};
