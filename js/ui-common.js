// =========================================================================
// 公考通 · 全站公共 UI 与工具底座 (js/ui-common.js)
// 统一收口：escapeHtml / copyText / showToast / extractJsonFromAiText / renderNavbar
// 由 index.html / study.html / review.html / manage.html / profile.html 共用
// =========================================================================

(function () {
    const NAV_ITEMS = [
        { key: 'index', label: '首页大厅', href: 'index.html' },
        { key: 'study', label: '学习中心', href: 'study.html' },
        { key: 'radar', label: '广场', href: 'radar.html' },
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

    const BRAND_LOGO_SVG = `<img class="gkt-brand-svg" src="icons/logo.png?v=3" width="28" height="28" alt="公考通" style="object-fit:contain;">`;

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

    function _injectNavSpeculationRules() {
        try {
            if (typeof HTMLScriptElement === 'undefined' || typeof HTMLScriptElement.supports !== 'function') return;
            if (!HTMLScriptElement.supports('speculationrules')) return;
            if (document.querySelector('script[type="speculationrules"]')) return;
            const s = document.createElement('script');
            s.type = 'speculationrules';
            s.textContent = JSON.stringify({
                prefetch: [{
                    where: { selector_matches: '.gkt-nav-link' },
                    eagerness: 'moderate'
                }]
            });
            document.head.appendChild(s);
        } catch (e) {}
    }

    // 自动挂载带有 data-gkt-navbar 属性的顶栏占位符
    document.addEventListener('DOMContentLoaded', () => {
        _injectNavSpeculationRules();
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
