const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024; // 2MB 上限

function resolveSyncKey(request, url) {
  const raw = request.headers.get('X-Sync-Key') || url.searchParams.get('syncKey') || 'user_progress';
  const cleaned = String(raw).trim().replace(/[^A-Za-z0-9_.-]/g, '');
  return cleaned ? cleaned.slice(0, 64) : 'user_progress';
}

function buildCorsHeaders(request, url) {
  const origin = request.headers.get('Origin') || '';
  const isSameOrigin = origin && origin === url.origin;
  const isLocalDev = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin);
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Sync-Key',
    'Vary': 'Origin'
  };
  if (isSameOrigin || isLocalDev) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. API 路由处理：/api/progress（唯一后端实现，支持 X-Sync-Key / syncKey 空间隔离）
    if (url.pathname === '/api/progress') {
      const corsHeaders = buildCorsHeaders(request, url);

      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      const kv = env.PROGRESS_KV || env.MY_BINDING || env.GONGKAO_KV;
      const syncKey = resolveSyncKey(request, url);

      if (!kv) {
        return new Response(JSON.stringify({
          success: false,
          kvBound: false,
          syncKey,
          error: 'Cloudflare Worker 尚未绑定 KV 命名空间 (PROGRESS_KV)'
        }), { status: 200, headers: corsHeaders });
      }

      if (request.method === 'GET') {
        try {
          const raw = await kv.get(syncKey);
          if (raw) {
            const parsed = JSON.parse(raw);
            return new Response(JSON.stringify({ ...parsed, success: true, kvBound: true, syncKey }), {
              status: 200,
              headers: corsHeaders
            });
          }
          return new Response(JSON.stringify({ success: true, kvBound: true, syncKey, data: null }), {
            status: 200,
            headers: corsHeaders
          });
        } catch (err) {
          return new Response(JSON.stringify({ success: false, kvBound: true, syncKey, error: err.message }), {
            status: 500,
            headers: corsHeaders
          });
        }
      }

      if (request.method === 'POST') {
        try {
          const contentLen = Number(request.headers.get('Content-Length') || 0);
          if (contentLen > MAX_PAYLOAD_BYTES) {
            return new Response(JSON.stringify({
              success: false,
              kvBound: true,
              syncKey,
              error: 'Payload Too Large: 单次同步体积不能超过 2MB'
            }), { status: 413, headers: corsHeaders });
          }

          const bodyText = await request.text();
          const byteLen = new TextEncoder().encode(bodyText).length;
          if (byteLen > MAX_PAYLOAD_BYTES) {
            return new Response(JSON.stringify({
              success: false,
              kvBound: true,
              syncKey,
              error: 'Payload Too Large: 单次同步体积不能超过 2MB'
            }), { status: 413, headers: corsHeaders });
          }

          let incoming = null;
          try {
            incoming = JSON.parse(bodyText);
          } catch (parseErr) {
            return new Response(JSON.stringify({
              success: false,
              kvBound: true,
              syncKey,
              error: 'Bad Request: 非法 JSON 请求体'
            }), { status: 400, headers: corsHeaders });
          }

          if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming) || Object.keys(incoming).length === 0) {
            return new Response(JSON.stringify({
              success: false,
              kvBound: true,
              syncKey,
              error: 'Bad Request: 同步数据必须为非空 JSON 对象'
            }), { status: 400, headers: corsHeaders });
          }

          // 服务端二次防御：剥离任何意外携带的本地 API Key 字段
          delete incoming.localAiConfig;
          delete incoming.apiKey;

          await kv.put(syncKey, JSON.stringify(incoming));
          return new Response(JSON.stringify({
            success: true,
            kvBound: true,
            syncKey,
            timestamp: Date.now()
          }), { status: 200, headers: corsHeaders });
        } catch (err) {
          return new Response(JSON.stringify({ success: false, kvBound: true, syncKey, error: err.message }), {
            status: 500,
            headers: corsHeaders
          });
        }
      }
    }

    // 2. 静态资源自动托管兜底 (index.html, css, js, data, images, icons, sw.js 等)
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Worker running, ASSETS binding not found', { status: 404 });
  }
};
