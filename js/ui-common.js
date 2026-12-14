// =========================================================================
// 公考通 · 全站公共 UI 与工具底座 (js/ui-common.js)
// 统一收口：escapeHtml / copyText / showToast / extractJsonFromAiText / renderNavbar
// 由 index.html / study.html / review.html / manage.html / profile.html 共用
// =========================================================================

(function () {
    const NAV_ITEMS = [
        { key: 'index', label: '首页大厅', href: 'index.html' },
        { key: 'study', label: '学习中心', href: 'study.html' },
        { key: 'review', label: '诊断复盘', href: 'review.html' },
        { key: 'manage', label: '题库管理', href: 'manage.html' },
        { key: 'profile', label: '个人中心', href: 'profile.html' }
    ];

    function escapeHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function showToast(msg, type = 'info', duration = 2400) {
        if (!msg) return;
        let el = document.getElementById('gkt-global-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'gkt-global-toast';
            el.className = 'gkt-toast';
            el.setAttribute('role', 'status');
            el.setAttribute('aria-live', 'polite');
            document.body.appendChild(el);
        }
        el.className = `gkt-toast gkt-toast-${type || 'info'}`;
        el.textContent = String(msg);
        // 触发重排保证连续 toast 动画生效
        void el.offsetWidth;
        el.classList.add('show');
        clearTimeout(el._timer);
        el._timer = setTimeout(() => {
            el.classList.remove('show');
        }, Math.max(1200, Number(duration) || 2400));
    }

    function copyText(text, okMsg = '') {
        const str = String(text ?? '');
        const finish = (ok) => {
            if (ok && okMsg) showToast(okMsg, 'success');
            if (!ok) showToast('复制失败，请手动选中复制', 'error');
            return ok;
        };
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            return navigator.clipboard.writeText(str)
                .then(() => finish(true))
                .catch(() => finish(fallbackCopy(str)));
        }
        return Promise.resolve(finish(fallbackCopy(str)));
    }

    function fallbackCopy(str) {
        try {
            const ta = document.createElement('textarea');
            ta.value = str;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            return Boolean(ok);
        } catch (e) {
            return false;
        }
    }

    function extractJsonFromAiText(rawText) {
        let txt = String(rawText || '').trim();
        if (!txt) throw new Error('输入内容为空');
        // 剥离 Markdown 代码块围栏
        const fenced = txt.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
        if (fenced && fenced[1]) {
            txt = fenced[1].trim();
        } else {
            txt = txt.replace(/^```(?:json|JSON)?\s*/i, '').replace(/\s*```$/i, '').trim();
        }
        // 智能截取最外层 {...} 或 [...]
        const firstBrace = txt.indexOf('{');
        const firstBracket = txt.indexOf('[');
        let start = -1;
        let end = -1;
        if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
            start = firstBrace;
            end = txt.lastIndexOf('}');
        } else if (firstBracket !== -1) {
            start = firstBracket;
            end = txt.lastIndexOf(']');
        }
        if (start !== -1 && end > start) {
            txt = txt.slice(start, end + 1);
        }
        // 移除对象/数组尾部多余逗号
        txt = txt.replace(/,\s*([}\]])/g, '$1');
        return JSON.parse(txt);
    }

    const BRAND_LOGO_SVG = `<svg class="gkt-brand-svg" width="26" height="26" viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect x="2" y="2" width="60" height="60" rx="15" fill="#1e3a8a"/><path d="M17 2 H47 C55.3 2 62 8.7 62 17 V30 L2 46 V17 C2 8.7 8.7 2 17 2 Z" fill="#2563eb"/><path d="M32 9.5 L50 16.5 V30.5 C50 43.2 42.2 51.6 32 55.5 C21.8 51.6 14 43.2 14 30.5 V16.5 L32 9.5 Z" fill="#1e40af" stroke="#ffffff" stroke-width="2.8" stroke-linejoin="round"/><path d="M19.5 27.5 C24.2 26.3 28.4 27.8 32 30.6 C35.6 27.8 39.8 26.3 44.5 27.5 V40.5 C39.8 39.3 35.6 40.8 32 43.5 C28.4 40.8 24.2 39.3 19.5 40.5 V27.5 Z" fill="#ffffff"/><path d="M32 30.2 V43.8" stroke="#1e40af" stroke-width="2.2" stroke-linecap="round"/><polygon points="32,13.8 34.2,18.3 39.1,19.0 35.5,22.4 36.4,27.3 32,25.0 27.6,27.3 28.5,22.4 24.9,19.0 29.8,18.3" fill="#fbbf24"/></svg>`;

    function renderNavbar(activeKey, { title = '', rightExtraHtml = '', mountSelector = null } = {}) {
        const linksHtml = NAV_ITEMS.map(item => {
            const isActive = item.key === activeKey;
            return `<a href="${item.href}" class="gkt-nav-link${isActive ? ' active' : ''}"${isActive ? ' aria-current="page"' : ''}>${escapeHtml(item.label)}</a>`;
        }).join('');

        const extraBlock = (rightExtraHtml && rightExtraHtml.trim())
            ? `<div class="gkt-nav-right">${rightExtraHtml}</div>`
            : '';

        const html = `
            <div class="gkt-navbar-inner">
                <div class="gkt-nav-left">
                    <a href="index.html" class="gkt-brand-link" title="返回首页大厅">
                        ${BRAND_LOGO_SVG}
                        <span class="gkt-brand-text">公考通</span>
                    </a>
                </div>
                <nav class="gkt-nav-links" aria-label="全站导航">
                    ${linksHtml}
                </nav>
                ${extraBlock}
            </div>`;

        if (mountSelector) {
            const el = (typeof mountSelector === 'string') ? document.querySelector(mountSelector) : mountSelector;
            if (el) {
                el.classList.add('gkt-navbar');
                el.innerHTML = html;
            }
        }
        return html;
    }

    function renderMath(rootEl) {
        const el = rootEl || document.body;
        if (!el) return;
        const run = () => {
            if (typeof window.renderMathInElement !== 'function') return false;
            try {
                window.renderMathInElement(el, {
                    delimiters: [
                        { left: '$$', right: '$$', display: true },
                        { left: '$', right: '$', display: false },
                        { left: '\\(', right: '\\)', display: false },
                        { left: '\\[', right: '\\]', display: true }
                    ],
                    throwOnError: false,
                    strict: 'ignore',
                    ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code']
                });
                return true;
            } catch (e) {
                return false;
            }
        };
        if (!run()) {
            window.addEventListener('load', () => run(), { once: true });
        }
    }

    window.GKTUI = {
        escapeHtml,
        copyText,
        showToast,
        extractJsonFromAiText,
        renderNavbar,
        renderMath,
        NAV_ITEMS
    };

    // 全局兼容挂载：避免任何现有模板或事件中调用 escapeHtml 报 ReferenceError
    window.escapeHtml = escapeHtml;

    // 自动挂载带有 data-gkt-navbar 属性的顶栏占位符
    document.addEventListener('DOMContentLoaded', () => {
        document.querySelectorAll('[data-gkt-navbar]').forEach(el => {
            const key = el.getAttribute('data-gkt-navbar') || '';
            const title = el.getAttribute('data-gkt-title') || '';
            const extraTplId = el.getAttribute('data-gkt-extra-id') || '';
            let rightExtraHtml = '';
            if (extraTplId) {
                const tpl = document.getElementById(extraTplId);
                if (tpl) rightExtraHtml = tpl.innerHTML;
            }
            renderNavbar(key, { title, rightExtraHtml, mountSelector: el });
        });
    });
})();
