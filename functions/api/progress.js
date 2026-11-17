// Cloudflare Pages Function: /api/progress
// 负责在 Cloudflare Edge 边缘网络处理全量做题进度、选项与错题本的无感持久化

export async function onRequestGet(context) {
    const { env } = context;
    try {
        if (env && env.PROGRESS_KV) {
            const raw = await env.PROGRESS_KV.get('user_progress');
            if (raw) {
                return new Response(raw, {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/json',
                        'Cache-Control': 'no-store, no-cache, must-revalidate',
                        'Access-Control-Allow-Origin': '*'
                    }
                });
            }
        }
        return new Response(JSON.stringify({ 
            success: true, 
            data: null, 
            message: '云端暂无历史进度或尚未绑定 KV 命名空间' 
        }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
        });
    } catch (err) {
        return new Response(JSON.stringify({ 
            success: false, 
            error: err.message 
        }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' }
        });
    }
}

export async function onRequestPost(context) {
    const { request, env } = context;
    try {
        const bodyText = await request.text();
        if (!bodyText) {
            return new Response(JSON.stringify({ success: false, error: 'Empty body' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json' }
            });
        }

        // 基础验证是否合法 JSON
        JSON.parse(bodyText);

        if (env && env.PROGRESS_KV) {
            await env.PROGRESS_KV.put('user_progress', bodyText);
            return new Response(JSON.stringify({ 
                success: true, 
                timestamp: Date.now() 
            }), {
                status: 200,
                headers: {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*'
                }
            });
        }

        return new Response(JSON.stringify({ 
            success: false, 
            error: 'KV namespace PROGRESS_KV not bound yet' 
        }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
        });
    } catch (err) {
        return new Response(JSON.stringify({ 
            success: false, 
            error: err.message 
        }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' }
        });
    }
}

export async function onRequestOptions() {
    return new Response(null, {
        status: 204,
        headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type'
        }
    });
}
