export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. API 路由处理：/api/progress
    if (url.pathname === '/api/progress') {
      const corsHeaders = {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      };

      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      const kv = env.PROGRESS_KV || env.MY_BINDING || env.GONGKAO_KV;
      if (!kv) {
        return new Response(JSON.stringify({
          success: false,
          kvBound: false,
          error: 'Cloudflare Worker 尚未绑定 KV 命名空间 (PROGRESS_KV)'
        }), { status: 200, headers: corsHeaders });
      }

      if (request.method === 'GET') {
        try {
          const raw = await kv.get('user_progress');
          if (raw) {
            const parsed = JSON.parse(raw);
            return new Response(JSON.stringify({ ...parsed, success: true, kvBound: true }), {
              status: 200,
              headers: corsHeaders
            });
          }
          return new Response(JSON.stringify({ success: true, kvBound: true, data: null }), {
            status: 200,
            headers: corsHeaders
          });
        } catch (err) {
          return new Response(JSON.stringify({ success: false, kvBound: true, error: err.message }), {
            status: 500,
            headers: corsHeaders
          });
        }
      }

      if (request.method === 'POST') {
        try {
          const bodyText = await request.text();
          const incoming = JSON.parse(bodyText);
          await kv.put('user_progress', JSON.stringify(incoming));
          return new Response(JSON.stringify({
            success: true,
            kvBound: true,
            timestamp: Date.now()
          }), { status: 200, headers: corsHeaders });
        } catch (err) {
          return new Response(JSON.stringify({ success: false, kvBound: true, error: err.message }), {
            status: 500,
            headers: corsHeaders
          });
        }
      }
    }

    // 2. 静态资源自动托管兜底 (index.html, css, js, images, icons, sw.js 等)
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Worker running, ASSETS binding not found', { status: 404 });
  }
};
