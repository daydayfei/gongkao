export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. API 路由处理：/api/progress
    if (url.pathname === '/api/progress') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type'
          }
        });
      }

      const kv = env.PROGRESS_KV || env.MY_BINDING;

      if (request.method === 'GET') {
        if (kv) {
          try {
            const raw = await kv.get('user_progress');
            if (raw) {
              return new Response(raw, {
                headers: {
                  'Content-Type': 'application/json',
                  'Cache-Control': 'no-store, no-cache',
                  'Access-Control-Allow-Origin': '*'
                }
              });
            }
          } catch (e) {}
        }
        return new Response(JSON.stringify({ success: true, data: null }), {
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          }
        });
      }

      if (request.method === 'POST') {
        try {
          const body = await request.text();
          if (kv) {
            await kv.put('user_progress', body);
          }
          return new Response(JSON.stringify({ success: true, timestamp: Date.now() }), {
            headers: {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': '*'
            }
          });
        } catch (err) {
          return new Response(JSON.stringify({ success: false, error: err.message }), {
            status: 500,
            headers: {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': '*'
            }
          });
        }
      }
    }

    // 2. 静态资源自动托管兜底 (index.html, images, icons, sw.js 等)
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Worker running, ASSETS binding not found', { status: 404 });
  }
};
