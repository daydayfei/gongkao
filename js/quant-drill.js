// =========================================================================
// 公考通 · 数量关系 25 秒建模快练引擎 (js/quant-drill.js)
// 专治考场长题干读题慢、建框架慢：限时读题 → 直觉选法 → 核对骨架与更优解 → 1/2/3 秒评
// 独立数据字段 userData.quantDrill，不污染正式做题记录与错题本
// =========================================================================

const QUANT_DRILL_METHODS = [
    { id: '代入/整除', label: '代入 / 整除' },
    { id: '赋值法', label: '赋值法' },
    { id: '比例/十字', label: '比例 / 十字' },
    { id: '列表/方程', label: '列表 / 方程' },
    { id: '画图/公式', label: '画图 / 公式' },
    { id: '考场直接跳', label: '考场直接跳' }
];

const QUANT_DRILL_SUBMODS = [
    '和差倍比与方程',
    '行程问题',
    '经济利润',
    '工程问题',
    '几何问题',
    '排列组合与概率',
    '最值与构造',
    '周期日期与其他',
    '牛吃草问题',
    '数字推理'
];

const quantDrillConfig = {
    scope: 'math',        // 'math' (不含数推) | 'all' (含数推) | 'weak' (仅重刷卡壳题)
    selectedSubs: [],     // 空数组表示不限二级题型
    count: 20,
    limitSec: 25,
    preferFresh: true
};

const quantDrillSession = {
    activePaperId: '',
    index: 0,
    limitSec: 25,
    remainingSec: 25,
    elapsedSec: 0,
    paused: false,
    revealed: false,
    selectedMethod: '',
    timerId: null,
    results: {},          // { [idx]: { qId, subModule, status, method, sec, stem } }
    finished: false
};

function _qdEscape(str) {
    if (typeof escapeHtml === 'function') return escapeHtml(str);
    if (typeof GKTUI !== 'undefined' && GKTUI.escapeHtml) return GKTUI.escapeHtml(str);
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function _qdGetRecords() {
    if (typeof GKTStore !== 'undefined' && GKTStore.readUserDataSnapshot) {
        const snap = GKTStore.readUserDataSnapshot();
        return (snap && snap.quantDrill && typeof snap.quantDrill === 'object') ? snap.quantDrill : {};
    }
    return {};
}

function _qdGetQuestionKey(q) {
    if (!q) return '';
    return String(q.id || `${q.originPaperId || q.paperId || 'q'}_${q.originSerialNumber || q.serialNumber || 0}`);
}

function _qdGetSubModule(q) {
    if (!q) return '数量关系';
    const raw = q.subModule || '';
    if (typeof resolveCanonicalSubModule === 'function') {
        return resolveCanonicalSubModule('xingce', '数量关系', raw) || raw || '数量关系';
    }
    return raw || '数量关系';
}

function _qdIsNumberSeries(q) {
    const sub = _qdGetSubModule(q);
    if (sub === '数字推理') return true;
    if (Array.isArray(q.tags) && q.tags.some(t => /数列|数推/.test(String(t)))) return true;
    return false;
}

// =========================================================================
// 1. 启动配置弹窗（index.html & practice.html 通用）
// =========================================================================
function _ensureQuantDrillModalDom() {
    let modal = document.getElementById('quant-drill-modal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'quant-drill-modal';
    modal.className = 'modal-overlay';
    modal.style.display = 'none';
    modal.innerHTML = `
        <div class="modal-card qd-setup-card" onclick="event.stopPropagation()">
            <div class="qd-setup-head">
                <div>
                    <h3 style="margin:0; font-size:17px; font-weight:800; color:#0f172a;">数量 25 秒建模快练</h3>
                    <div class="qd-setup-stats" id="qd-setup-stats">正在加载数量题池...</div>
                </div>
                <button type="button" class="qd-icon-btn" onclick="closeQuantDrillModal()" aria-label="关闭">✕</button>
            </div>
            <div class="qd-setup-body" id="qd-setup-body"></div>
            <div class="qd-setup-foot">
                <button type="button" class="btn btn-sm" onclick="closeQuantDrillModal()">取消</button>
                <button type="button" class="btn btn-sm btn-primary" id="qd-btn-launch" onclick="launchQuantDrillSession()">开始建模快练</button>
            </div>
        </div>`;
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeQuantDrillModal();
    });
    document.body.appendChild(modal);
    return modal;
}

let _qdCachedPool = null;

async function _loadQuantPool() {
    if (Array.isArray(_qdCachedPool) && _qdCachedPool.length > 0) return _qdCachedPool;
    const pool = (typeof loadDomainFilterIndex === 'function')
        ? await loadDomainFilterIndex('xingce')
        : ((typeof loadDomainQuestionPool === 'function') ? await loadDomainQuestionPool('xingce') : []);
    _qdCachedPool = (pool || []).filter(q => q && q.module === '数量关系');
    return _qdCachedPool;
}

async function openQuantDrillModal() {
    const modal = _ensureQuantDrillModalDom();
    modal.style.display = 'flex';
    const bodyEl = document.getElementById('qd-setup-body');
    if (bodyEl) bodyEl.innerHTML = '<div style="padding:24px; text-align:center; color:#64748b; font-size:13px;">正在读取 10 年数量关系真题池...</div>';
    await _loadQuantPool();
    renderQuantDrillSetupBody();
}

function closeQuantDrillModal() {
    const modal = document.getElementById('quant-drill-modal');
    if (modal) modal.style.display = 'none';
}

function setQuantDrillConfig(key, val) {
    quantDrillConfig[key] = val;
    if (key === 'scope' && val !== 'all') {
        quantDrillConfig.selectedSubs = quantDrillConfig.selectedSubs.filter(s => s !== '数字推理');
    }
    renderQuantDrillSetupBody();
}

function toggleQuantDrillSub(sub) {
    const idx = quantDrillConfig.selectedSubs.indexOf(sub);
    if (idx >= 0) quantDrillConfig.selectedSubs.splice(idx, 1);
    else quantDrillConfig.selectedSubs.push(sub);
    if (sub === '数字推理' && quantDrillConfig.selectedSubs.includes('数字推理') && quantDrillConfig.scope === 'math') {
        quantDrillConfig.scope = 'all';
    }
    renderQuantDrillSetupBody();
}

function _getFilteredQuantCandidates(pool, records) {
    return (pool || []).filter(q => {
        const qKey = _qdGetQuestionKey(q);
        const rec = records[qKey];
        if (quantDrillConfig.scope === 'math' && _qdIsNumberSeries(q)) return false;
        if (quantDrillConfig.scope === 'weak' && (!rec || rec.status !== 'slow')) return false;
        if (quantDrillConfig.selectedSubs.length > 0) {
            const sub = _qdGetSubModule(q);
            if (!quantDrillConfig.selectedSubs.includes(sub)) return false;
        }
        return true;
    });
}

function renderQuantDrillSetupBody() {
    const pool = _qdCachedPool || [];
    const records = _qdGetRecords();
    const mathCount = pool.filter(q => !_qdIsNumberSeries(q)).length;
    const weakCount = pool.filter(q => {
        const r = records[_qdGetQuestionKey(q)];
        return r && r.status === 'slow';
    }).length;
    const fastCount = pool.filter(q => {
        const r = records[_qdGetQuestionKey(q)];
        return r && r.status === 'fast';
    }).length;

    if (quantDrillConfig.scope === 'weak' && weakCount === 0) {
        quantDrillConfig.scope = 'math';
    }

    const statsEl = document.getElementById('qd-setup-stats');
    if (statsEl) {
        statsEl.innerHTML = `数学运算 <strong>${mathCount}</strong> 题 · 已秒出 <strong>${fastCount}</strong> · 卡壳池 <strong>${weakCount}</strong>`;
    }

    const subCounts = {};
    pool.forEach(q => {
        if (quantDrillConfig.scope === 'math' && _qdIsNumberSeries(q)) return;
        if (quantDrillConfig.scope === 'weak') {
            const r = records[_qdGetQuestionKey(q)];
            if (!r || r.status !== 'slow') return;
        }
        const sub = _qdGetSubModule(q);
        subCounts[sub] = (subCounts[sub] || 0) + 1;
    });

    const filtered = _getFilteredQuantCandidates(pool, records);
    const launchBtn = document.getElementById('qd-btn-launch');
    if (launchBtn) {
        const actualCnt = Math.min(quantDrillConfig.count, filtered.length);
        launchBtn.disabled = filtered.length === 0;
        launchBtn.textContent = filtered.length > 0 ? `开始快练（${actualCnt} 题）` : '暂无匹配题目';
    }

    const visibleSubs = QUANT_DRILL_SUBMODS.filter(s => (subCounts[s] || 0) > 0);
    const bodyEl = document.getElementById('qd-setup-body');
    if (!bodyEl) return;

    bodyEl.innerHTML = `
        <div class="qd-field">
            <div class="qd-field-label">训练范围</div>
            <div class="qd-pill-row">
                <button type="button" class="qd-pill ${quantDrillConfig.scope === 'math' ? 'active' : ''}" onclick="setQuantDrillConfig('scope','math')">数学运算（不含数推）</button>
                <button type="button" class="qd-pill ${quantDrillConfig.scope === 'all' ? 'active' : ''}" onclick="setQuantDrillConfig('scope','all')">全部（含数推）</button>
                <button type="button" class="qd-pill ${quantDrillConfig.scope === 'weak' ? 'active' : ''}" ${weakCount === 0 ? 'disabled' : ''} onclick="setQuantDrillConfig('scope','weak')">重刷卡壳池 (${weakCount})</button>
            </div>
        </div>

        <div class="qd-field">
            <div class="qd-field-label">题型筛选 <span class="qd-field-sub">（不选默认全混刷）</span></div>
            <div class="qd-pill-row">
                <button type="button" class="qd-pill ${quantDrillConfig.selectedSubs.length === 0 ? 'active' : ''}" onclick="setQuantDrillConfig('selectedSubs',[])">全题型</button>
                ${visibleSubs.map(s => `
                    <button type="button" class="qd-pill ${quantDrillConfig.selectedSubs.includes(s) ? 'active' : ''}" onclick="toggleQuantDrillSub('${_qdEscape(s)}')">
                        ${_qdEscape(s)} <span class="qd-pill-cnt">${subCounts[s]}</span>
                    </button>`).join('')}
            </div>
        </div>

        <div class="qd-field-grid">
            <div class="qd-field">
                <div class="qd-field-label">每组题量</div>
                <div class="qd-pill-row">
                    ${[10, 15, 20, 30].map(n => `
                        <button type="button" class="qd-pill ${quantDrillConfig.count === n ? 'active' : ''}" onclick="setQuantDrillConfig('count',${n})">${n} 题</button>
                    `).join('')}
                </div>
            </div>
            <div class="qd-field">
                <div class="qd-field-label">单题限时</div>
                <div class="qd-pill-row">
                    ${[15, 25, 35].map(sec => `
                        <button type="button" class="qd-pill ${quantDrillConfig.limitSec === sec ? 'active' : ''}" onclick="setQuantDrillConfig('limitSec',${sec})">${sec} 秒</button>
                    `).join('')}
                </div>
            </div>
        </div>

        <label class="qd-check-row">
            <input type="checkbox" ${quantDrillConfig.preferFresh ? 'checked' : ''} onchange="setQuantDrillConfig('preferFresh', this.checked)">
            <span>优先抽取未练过及卡壳题（当前匹配 ${filtered.length} 题）</span>
        </label>
    `;
}

function _qdShuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

async function launchQuantDrillSession(customQuestions = null, customLimitSec = null) {
    const limitSec = customLimitSec || quantDrillConfig.limitSec || 25;
    let hydratedQs = [];

    if (Array.isArray(customQuestions) && customQuestions.length > 0) {
        hydratedQs = customQuestions.map((q, idx) => ({ ...q, serialNumber: idx + 1 }));
    } else {
        const pool = await _loadQuantPool();
        const records = _qdGetRecords();
        const candidates = _getFilteredQuantCandidates(pool, records);
        if (candidates.length === 0) {
            if (typeof GKTUI !== 'undefined' && GKTUI.showToast) GKTUI.showToast('当前条件下暂无可用题目', 'warn');
            return;
        }
        let ordered = [];
        if (quantDrillConfig.preferFresh && quantDrillConfig.scope !== 'weak') {
            const weak = _qdShuffle(candidates.filter(q => records[_qdGetQuestionKey(q)] && records[_qdGetQuestionKey(q)].status === 'slow'));
            const fresh = _qdShuffle(candidates.filter(q => !records[_qdGetQuestionKey(q)]));
            const rest = _qdShuffle(candidates.filter(q => {
                const r = records[_qdGetQuestionKey(q)];
                return r && r.status !== 'slow';
            }));
            // 优先混入最多 30% 卡壳题 + 未练新题
            const weakQuota = Math.min(weak.length, Math.max(2, Math.floor(quantDrillConfig.count * 0.3)));
            ordered = [...weak.slice(0, weakQuota), ...fresh, ...weak.slice(weakQuota), ...rest];
        } else {
            ordered = _qdShuffle(candidates);
        }
        const picked = ordered.slice(0, Math.min(quantDrillConfig.count, ordered.length));
        const btn = document.getElementById('qd-btn-launch');
        if (btn) {
            btn.disabled = true;
            btn.textContent = '加载题目中...';
        }
        const rawHydrated = (typeof hydrateQuestionsFromIndex === 'function')
            ? await hydrateQuestionsFromIndex(picked)
            : picked;
        hydratedQs = (rawHydrated || []).map((q, idx) => ({ ...q, serialNumber: idx + 1 }));
    }

    if (hydratedQs.length === 0) {
        if (typeof GKTUI !== 'undefined' && GKTUI.showToast) GKTUI.showToast('题目加载失败，请重试', 'error');
        return;
    }

    closeQuantDrillModal();

    const vId = 'paper_quant_drill';
    const subTitle = quantDrillConfig.selectedSubs.length === 1
        ? ` · ${quantDrillConfig.selectedSubs[0]}`
        : (quantDrillConfig.scope === 'weak' ? ' · 卡壳复刷' : '');
    const drillPaper = {
        id: vId,
        name: `数量 ${limitSec}s 建模快练${subTitle} (${hydratedQs.length}题)`,
        domain: 'xingce',
        total: hydratedQs.length,
        questions: hydratedQs,
        category: '建模快练',
        _loaded: true,
        _isVirtualFilter: true,
        _isQuantDrill: true,
        _drillLimitSec: limitSec
    };

    const histEntry = {
        key: 'quant_drill_session',
        title: drillPaper.name,
        domain: 'xingce',
        mode: 'quant_drill',
        paperId: vId,
        currentIndex: 1,
        total: hydratedQs.length,
        sourceType: 'random'
    };

    if (typeof IS_PRACTICE_PAGE !== 'undefined' && !IS_PRACTICE_PAGE && typeof launchQueueInPracticePage === 'function') {
        if (launchQueueInPracticePage(drillPaper, 'quant_drill', 1, histEntry)) return;
    }

    if (typeof allPapers !== 'undefined') allPapers[vId] = drillPaper;
    if (typeof enterPracticeViewUI === 'function') enterPracticeViewUI();
    _resetQuantDrillSession(vId, limitSec);
    if (typeof currentMode !== 'undefined') currentMode = 'quant_drill';
    if (typeof switchPaper === 'function') {
        await switchPaper(vId, true);
    }
    if (typeof switchMode === 'function') {
        await switchMode('quant_drill');
    }
}

// =========================================================================
// 2. 专注快练状态机与计时器
// =========================================================================
function stopQuantDrillTimer() {
    if (quantDrillSession.timerId) {
        clearInterval(quantDrillSession.timerId);
        quantDrillSession.timerId = null;
    }
}

function _resetQuantDrillSession(paperId, limitSec) {
    stopQuantDrillTimer();
    quantDrillSession.activePaperId = paperId || '';
    quantDrillSession.index = 0;
    quantDrillSession.limitSec = Number(limitSec) || 25;
    quantDrillSession.remainingSec = quantDrillSession.limitSec;
    quantDrillSession.elapsedSec = 0;
    quantDrillSession.paused = false;
    quantDrillSession.revealed = false;
    quantDrillSession.selectedMethod = '';
    quantDrillSession.results = {};
    quantDrillSession.finished = false;
}

function _startQuantDrillQuestionTimer() {
    stopQuantDrillTimer();
    if (quantDrillSession.revealed || quantDrillSession.finished || quantDrillSession.paused) return;
    quantDrillSession.timerId = setInterval(() => {
        if (quantDrillSession.paused || quantDrillSession.revealed || quantDrillSession.finished) {
            stopQuantDrillTimer();
            return;
        }
        quantDrillSession.elapsedSec += 1;
        if (quantDrillSession.remainingSec > 0) {
            quantDrillSession.remainingSec -= 1;
        }
        _updateQuantDrillTimerDom();
    }, 1000);
}

function _updateQuantDrillTimerDom() {
    const limit = quantDrillSession.limitSec || 25;
    const rem = quantDrillSession.remainingSec;
    const pct = Math.max(0, Math.min(100, (rem / limit) * 100));
    const bar = document.getElementById('qd-timer-fill');
    const txt = document.getElementById('qd-timer-text');
    const hint = document.getElementById('qd-timer-hint');

    let state = 'normal';
    if (rem <= 0) state = 'over';
    else if (rem <= 10) state = 'warn';

    if (bar) {
        bar.style.width = `${pct}%`;
        bar.className = `qd-timer-fill is-${state}`;
    }
    if (txt) {
        txt.className = `qd-timer-badge is-${state}`;
        txt.textContent = rem > 0 ? `${rem}s` : `超时 +${Math.max(0, quantDrillSession.elapsedSec - limit)}s`;
    }
    if (hint) {
        if (rem <= 0) hint.textContent = '已到限时，建议立刻揭晓或果断跳过';
        else if (rem <= 10) hint.textContent = '最后 10 秒：若还没看到等量关系，考场应果断跳过';
        else hint.textContent = '只找题型与核心骨架，不要陷入计算';
    }
}

function toggleQuantDrillPause() {
    if (quantDrillSession.revealed || quantDrillSession.finished) return;
    quantDrillSession.paused = !quantDrillSession.paused;
    const btn = document.getElementById('qd-btn-pause');
    if (btn) btn.textContent = quantDrillSession.paused ? '继续' : '暂停';
    if (quantDrillSession.paused) stopQuantDrillTimer();
    else _startQuantDrillQuestionTimer();
}

function selectQuantDrillMethod(methodId) {
    if (quantDrillSession.revealed) return;
    quantDrillSession.selectedMethod = (quantDrillSession.selectedMethod === methodId) ? '' : methodId;
    document.querySelectorAll('.qd-method-pill').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.method === quantDrillSession.selectedMethod);
    });
}

function revealQuantDrillSkeleton() {
    if (quantDrillSession.revealed || quantDrillSession.finished) return;
    stopQuantDrillTimer();
    quantDrillSession.revealed = true;
    const container = document.getElementById('questions-list');
    if (container && typeof getQuestions === 'function') {
        renderQuantDrillView(container, getQuestions(), false);
    }
}

function rateQuantDrillQuestion(status) {
    if (quantDrillSession.finished || typeof getQuestions !== 'function') return;
    const qs = getQuestions();
    const idx = quantDrillSession.index;
    const q = qs[idx];
    if (!q) return;

    stopQuantDrillTimer();
    const qKey = _qdGetQuestionKey(q);
    const subModule = _qdGetSubModule(q);
    const sec = Math.max(1, quantDrillSession.elapsedSec);
    const method = quantDrillSession.selectedMethod || (status === 'skip' ? '考场直接跳' : '');
    const stemPreview = (typeof getQuestionStem === 'function' ? getQuestionStem(q) : (q.stem || '')).replace(/\s+/g, ' ').slice(0, 72);

    quantDrillSession.results[idx] = {
        qId: qKey,
        subModule,
        status,
        method,
        sec,
        stem: stemPreview,
        question: q
    };

    // 独立持久化到 userData.quantDrill（不影响 userAnswers / globalWrongBank）
    if (typeof GKTStore !== 'undefined' && GKTStore.saveUserDataPatch) {
        try {
            GKTStore.saveUserDataPatch(latest => ({
                quantDrill: {
                    ...(latest.quantDrill || {}),
                    [qKey]: {
                        status,
                        method,
                        sec,
                        subModule,
                        updatedAt: Date.now()
                    }
                }
            }));
            if (typeof GKTStore.recordDailyActivity === 'function') {
                GKTStore.recordDailyActivity({
                    answered: 1,
                    correct: status === 'fast' ? 1 : 0
                });
            }
            if (typeof GKTStore.scheduleCloudPush === 'function') {
                GKTStore.scheduleCloudPush();
            }
        } catch (e) {
            console.warn('保存建模快练记录失败:', e);
        }
    }

    // 自动进入下一题或展示本轮复盘
    if (idx + 1 < qs.length) {
        goQuantDrillQuestion(idx + 1);
    } else {
        finishQuantDrillSession();
    }
}

function goQuantDrillQuestion(targetIdx) {
    if (typeof getQuestions !== 'function') return;
    const qs = getQuestions();
    if (!qs || qs.length === 0) return;
    const clamped = Math.max(0, Math.min(qs.length - 1, targetIdx));
    stopQuantDrillTimer();
    quantDrillSession.index = clamped;
    quantDrillSession.finished = false;
    const existing = quantDrillSession.results[clamped];
    quantDrillSession.revealed = !!existing;
    quantDrillSession.selectedMethod = existing ? (existing.method || '') : '';
    quantDrillSession.elapsedSec = existing ? (existing.sec || 0) : 0;
    quantDrillSession.remainingSec = existing ? Math.max(0, quantDrillSession.limitSec - existing.sec) : quantDrillSession.limitSec;
    quantDrillSession.paused = false;

    if (typeof currentQuestionIndex !== 'undefined') currentQuestionIndex = clamped + 1;

    const container = document.getElementById('questions-list');
    if (container) {
        renderQuantDrillView(container, qs, false);
        window.scrollTo({ top: 0, behavior: 'instant' });
    }
}

function finishQuantDrillSession() {
    stopQuantDrillTimer();
    quantDrillSession.finished = true;
    const container = document.getElementById('questions-list');
    if (container && typeof getQuestions === 'function') {
        renderQuantDrillView(container, getQuestions(), false);
        window.scrollTo({ top: 0, behavior: 'instant' });
    }
}

function retryQuantDrillWeakInSession() {
    const slowQs = Object.values(quantDrillSession.results)
        .filter(r => r && r.status === 'slow' && r.question)
        .map(r => r.question);
    if (slowQs.length === 0) return;
    launchQuantDrillSession(slowQs, quantDrillSession.limitSec);
}

// =========================================================================
// 3. 解析拆解：优先提取「考场更优解 / 速解技巧」与「常规解」
// =========================================================================
function _splitQuantAnalysisSections(q) {
    const tip = String(q.tip || '').trim();
    const rawAna = (typeof getQuestionAnalysis === 'function') ? getQuestionAnalysis(q) : String(q.analysis || '').trim();
    let bestPart = '';
    let normalPart = rawAna;

    if (rawAna) {
        // 识别之前写入全库数量题的【考场更优解】/【更优解】/【速解】/【秒杀】标记
        const optMatch = rawAna.match(/(【(?:考场更优解|更优解|速解法|秒杀思路|技巧解|巧解)[^】]*】[\s\S]*)/);
        if (optMatch) {
            bestPart = optMatch[1].trim();
            normalPart = rawAna.slice(0, optMatch.index).trim();
        }
    }

    return { tip, bestPart, normalPart };
}

function _renderRichMathHtml(rawText) {
    if (!rawText) return '';
    let src = String(rawText);
    if (src.includes('![')) {
        src = src.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (match, alt, url) => {
            const cleanUrl = String(url || '').trim();
            if (!/^(?:https?:\/\/|\/|images\/|\.\/|data:image\/)/i.test(cleanUrl)) return match;
            const altText = alt || '配图';
            const isFormula = (altText === '公式') || /planet\/accessories\/formulas/i.test(cleanUrl);
            const cls = isFormula ? 'formula-inline-img' : 'q-pic zoomable-img';
            return `<img src="${_qdEscape(cleanUrl)}" class="${cls}" alt="${_qdEscape(altText)}" loading="lazy" referrerpolicy="no-referrer">`;
        });
    }
    const html = src.replace(/\n/g, '<br>');
    if (typeof GKTStore !== 'undefined' && typeof GKTStore.sanitizeSafeHtml === 'function') {
        return GKTStore.sanitizeSafeHtml(html);
    }
    return html;
}

function _triggerMathRender(el) {
    if (!el) return;
    if (typeof renderMathInElement === 'function') {
        try {
            renderMathInElement(el, {
                delimiters: [
                    { left: '$$', right: '$$', display: true },
                    { left: '$', right: '$', display: false },
                    { left: '\\(', right: '\\)', display: false },
                    { left: '\\[', right: '\\]', display: true }
                ],
                throwOnError: false
            });
        } catch (e) {}
    } else if (typeof scheduleMathRender === 'function') {
        scheduleMathRender();
    }
}

// =========================================================================
// 4. 主界面渲染（单题专注屏 + 结营复盘卡）
// =========================================================================
function renderQuantDrillView(container, questions, isFreshEntry = true) {
    if (!container) return;
    const paper = (typeof allPapers !== 'undefined' && typeof currentPaperId !== 'undefined')
        ? allPapers[currentPaperId]
        : null;

    // 若不是数量快练队列，也允许对当前试卷里的数量题直接做建模快练
    const qs = Array.isArray(questions) ? questions : [];
    if (qs.length === 0) {
        container.innerHTML = `
            <div class="qd-stage-card" style="text-align:center; padding:42px 24px;">
                <div style="font-size:15px; font-weight:700; color:#0f172a; margin-bottom:8px;">当前暂无可训练的题目</div>
                <div style="font-size:13px; color:#64748b; margin-bottom:18px;">点击下方从 10 年真题库抽取一组数量关系开始 25 秒建模快练</div>
                <button type="button" class="btn btn-primary" onclick="openQuantDrillModal()">配置并开始快练</button>
            </div>`;
        return;
    }

    const curPid = (typeof currentPaperId !== 'undefined') ? currentPaperId : '';
    const desiredLimit = (paper && paper._drillLimitSec) ? paper._drillLimitSec : (quantDrillConfig.limitSec || 25);
    if (isFreshEntry || quantDrillSession.activePaperId !== curPid) {
        _resetQuantDrillSession(curPid, desiredLimit);
    }

    if (quantDrillSession.finished) {
        _renderQuantDrillSummary(container, qs);
        return;
    }

    const idx = Math.max(0, Math.min(qs.length - 1, quantDrillSession.index));
    quantDrillSession.index = idx;
    const q = qs[idx];
    const total = qs.length;
    const ratedCount = Object.keys(quantDrillSession.results).length;
    const existingRes = quantDrillSession.results[idx] || null;

    const stemText = (typeof getQuestionStem === 'function') ? getQuestionStem(q) : (q.stem || '');
    const stemImgs = (typeof getQuestionStemImages === 'function') ? getQuestionStemImages(q) : [];
    const options = Array.isArray(q.options) ? q.options : [];
    const subMod = _qdGetSubModule(q);
    const yearTxt = q.year ? `${q.year}年` : '';
    const regionTxt = q.region || '';
    const sourceMeta = [yearTxt, regionTxt].filter(Boolean).join(' · ');

    const limit = quantDrillSession.limitSec || 25;
    const rem = quantDrillSession.remainingSec;
    const pct = Math.max(0, Math.min(100, (rem / limit) * 100));
    const timerState = rem <= 0 ? 'over' : (rem <= 10 ? 'warn' : 'normal');

    const stemImgsHtml = stemImgs.length > 0 ? `
        <div class="qd-img-row">
            ${stemImgs.map(src => `<img src="${_qdEscape(src)}" data-lightbox-src="${_qdEscape(src)}" class="q-pic zoomable-img" loading="lazy" referrerpolicy="no-referrer" alt="题干配图">`).join('')}
        </div>` : '';

    const optionsHtml = options.length > 0 ? `
        <div class="qd-options-grid">
            ${options.map(opt => {
                const k = String(opt.key || opt.label || '').toUpperCase();
                const t = opt.text || opt.content || '';
                const ans = (typeof getQuestionAnswer === 'function') ? getQuestionAnswer(q) : String(q.answer || '').toUpperCase();
                const isRight = quantDrillSession.revealed && ans && ans.includes(k);
                return `
                    <div class="qd-opt-chip ${isRight ? 'is-answer' : ''}">
                        <span class="qd-opt-key">${_qdEscape(k)}</span>
                        <span class="qd-opt-text">${_renderRichMathHtml(t)}</span>
                    </div>`;
            }).join('')}
        </div>` : '';

    let bottomSectionHtml = '';
    if (!quantDrillSession.revealed) {
        const methodPillsHtml = QUANT_DRILL_METHODS.map(m => `
            <button type="button" class="qd-method-pill ${quantDrillSession.selectedMethod === m.id ? 'active' : ''}"
                    data-method="${_qdEscape(m.id)}" onclick="selectQuantDrillMethod('${_qdEscape(m.id)}')">
                ${_qdEscape(m.label)}
            </button>`).join('');

        bottomSectionHtml = `
            <div class="qd-intuition-box">
                <div class="qd-intuition-label">第一反应方法 <span style="font-weight:400; color:#94a3b8;">（选填，练条件反射）</span></div>
                <div class="qd-method-row">${methodPillsHtml}</div>
            </div>
            <div class="qd-action-bar">
                <button type="button" class="qd-btn-skip-now" onclick="rateQuantDrillQuestion('skip')" title="快捷键 3">
                    考场果断跳过 <kbd>3</kbd>
                </button>
                <button type="button" class="qd-btn-reveal" onclick="revealQuantDrillSkeleton()" title="快捷键 Space">
                    看骨架与解法 <kbd>Space</kbd>
                </button>
            </div>`;
    } else {
        const ans = (typeof getQuestionAnswer === 'function') ? getQuestionAnswer(q) : String(q.answer || '').toUpperCase();
        const tags = Array.isArray(q.tags) ? q.tags.filter(t => t && t !== subMod).slice(0, 4) : [];
        const { tip, bestPart, normalPart } = _splitQuantAnalysisSections(q);
        const anaImgs = (typeof getQuestionAnalysisImages === 'function') ? getQuestionAnalysisImages(q) : [];

        const anaImgsHtml = anaImgs.length > 0 ? `
            <div class="qd-img-row" style="margin-top:8px;">
                ${anaImgs.map(src => `<img src="${_qdEscape(src)}" data-lightbox-src="${_qdEscape(src)}" class="q-pic zoomable-img" loading="lazy" referrerpolicy="no-referrer" alt="解析配图">`).join('')}
            </div>` : '';

        const intuitionSummary = quantDrillSession.selectedMethod
            ? `<span class="qd-meta-pill">直觉：${_qdEscape(quantDrillSession.selectedMethod)}</span>`
            : '';

        bottomSectionHtml = `
            <div class="qd-skeleton-panel">
                <div class="qd-skeleton-head">
                    <div class="qd-skeleton-badges">
                        <span class="qd-sub-badge">${_qdEscape(subMod)}</span>
                        ${tags.map(t => `<span class="qd-tag-badge">${_qdEscape(t)}</span>`).join('')}
                        ${ans ? `<span class="qd-ans-badge">答案 ${_qdEscape(ans)}</span>` : ''}
                    </div>
                    <div class="qd-skeleton-meta">
                        ${intuitionSummary}
                        <span class="qd-meta-pill">用时 ${quantDrillSession.elapsedSec}s</span>
                        ${typeof openAiTutorDrawer === 'function' ? `<button type="button" class="qd-mini-link" onclick="openAiTutorDrawer(${idx + 1})">问名师</button>` : ''}
                    </div>
                </div>

                ${(tip || bestPart) ? `
                    <div class="qd-best-box">
                        <div class="qd-best-title">考场骨架与更优解</div>
                        ${tip ? `<div class="qd-best-tip">${_renderRichMathHtml(tip)}</div>` : ''}
                        ${bestPart ? `<div class="qd-best-body">${_renderRichMathHtml(bestPart)}</div>` : ''}
                    </div>` : ''}

                ${normalPart ? `
                    <div class="qd-normal-box">
                        <div class="qd-normal-title">${bestPart ? '常规思路 / 完整解析' : '解析与建模思路'}</div>
                        <div class="qd-normal-body">${_renderRichMathHtml(normalPart)}</div>
                        ${anaImgsHtml}
                    </div>` : (anaImgsHtml ? `<div class="qd-normal-box">${anaImgsHtml}</div>` : '')}
            </div>

            <div class="qd-rate-bar">
                <button type="button" class="qd-rate-btn is-fast ${existingRes && existingRes.status === 'fast' ? 'selected' : ''}" onclick="rateQuantDrillQuestion('fast')">
                    <span class="qd-rate-main">一眼出骨架</span>
                    <span class="qd-rate-sub">已形成条件反射 <kbd>1</kbd></span>
                </button>
                <button type="button" class="qd-rate-btn is-slow ${existingRes && existingRes.status === 'slow' ? 'selected' : ''}" onclick="rateQuantDrillQuestion('slow')">
                    <span class="qd-rate-main">慢了 / 没想到更优法</span>
                    <span class="qd-rate-sub">收进卡壳池复刷 <kbd>2</kbd></span>
                </button>
                <button type="button" class="qd-rate-btn is-skip ${existingRes && existingRes.status === 'skip' ? 'selected' : ''}" onclick="rateQuantDrillQuestion('skip')">
                    <span class="qd-rate-main">考场应跳过</span>
                    <span class="qd-rate-sub">锻炼止损直觉 <kbd>3</kbd></span>
                </button>
            </div>`;
    }

    container.innerHTML = `
        <div class="qd-stage-wrap">
            <div class="qd-topbar">
                <div class="qd-topbar-left">
                    <span class="qd-progress-text">第 <strong>${idx + 1}</strong> / ${total} 题</span>
                    ${sourceMeta ? `<span class="qd-source-pill">${_qdEscape(sourceMeta)}</span>` : ''}
                    <button type="button" class="qd-tool-btn" onclick="toggleScratchpad()" title="打开透明草稿纸 (D)">草稿纸 <kbd>D</kbd></button>
                </div>
                <div class="qd-topbar-right">
                    <span class="qd-timer-badge is-${timerState}" id="qd-timer-text">${rem > 0 ? `${rem}s` : `超时 +${Math.max(0, quantDrillSession.elapsedSec - limit)}s`}</span>
                    ${!quantDrillSession.revealed ? `<button type="button" class="qd-tool-btn" id="qd-btn-pause" onclick="toggleQuantDrillPause()">${quantDrillSession.paused ? '继续' : '暂停'}</button>` : ''}
                    <button type="button" class="qd-tool-btn" onclick="finishQuantDrillSession()">结束本轮 (${ratedCount}/${total})</button>
                </div>
            </div>

            <div class="qd-timer-track">
                <div class="qd-timer-fill is-${timerState}" id="qd-timer-fill" style="width:${quantDrillSession.revealed ? 100 : pct}%;"></div>
            </div>
            ${!quantDrillSession.revealed ? `<div class="qd-timer-hint" id="qd-timer-hint">${rem <= 0 ? '已到限时，建议立刻揭晓或果断跳过' : (rem <= 10 ? '最后 10 秒：若还没看到等量关系，考场应果断跳过' : '只找题型与核心骨架，不要陷入计算')}</div>` : ''}

            <div class="qd-stage-card">
                <div class="qd-stem-text">${_renderRichMathHtml(stemText)}</div>
                ${stemImgsHtml}
                ${optionsHtml}
                ${bottomSectionHtml}
            </div>

            <div class="qd-nav-footer">
                <button type="button" class="qd-tool-btn" ${idx === 0 ? 'disabled' : ''} onclick="goQuantDrillQuestion(${idx - 1})">← 上一题</button>
                <div class="qd-dots">
                    ${qs.map((_, i) => {
                        const r = quantDrillSession.results[i];
                        const st = r ? `is-${r.status}` : '';
                        const cur = i === idx ? 'is-current' : '';
                        return `<button type="button" class="qd-dot ${st} ${cur}" onclick="goQuantDrillQuestion(${i})" title="第 ${i + 1} 题"></button>`;
                    }).join('')}
                </div>
                <button type="button" class="qd-tool-btn" ${idx + 1 >= total ? 'disabled' : ''} onclick="goQuantDrillQuestion(${idx + 1})">下一题 →</button>
            </div>
        </div>`;

    _triggerMathRender(container);
    if (!quantDrillSession.revealed && !quantDrillSession.paused) {
        _startQuantDrillQuestionTimer();
    }
}

function _renderQuantDrillSummary(container, qs) {
    const entries = Object.values(quantDrillSession.results);
    const totalDone = entries.length;
    const fastCnt = entries.filter(r => r.status === 'fast').length;
    const slowEntries = entries.filter(r => r.status === 'slow');
    const skipCnt = entries.filter(r => r.status === 'skip').length;
    const fastRate = totalDone > 0 ? Math.round((fastCnt / totalDone) * 100) : 0;
    const avgSec = totalDone > 0
        ? Math.round(entries.reduce((acc, r) => acc + (r.sec || 0), 0) / totalDone)
        : 0;

    // 按二级题型统计卡壳分布
    const subStats = {};
    entries.forEach(r => {
        const s = r.subModule || '其他';
        if (!subStats[s]) subStats[s] = { total: 0, fast: 0, slow: 0, skip: 0 };
        subStats[s].total++;
        if (r.status === 'fast') subStats[s].fast++;
        else if (r.status === 'slow') subStats[s].slow++;
        else subStats[s].skip++;
    });
    const sortedSubs = Object.entries(subStats).sort((a, b) => (b[1].slow - a[1].slow) || (b[1].total - a[1].total));

    const subRowsHtml = sortedSubs.length > 0 ? sortedSubs.map(([sub, st]) => {
        const slowPct = Math.round((st.slow / st.total) * 100);
        return `
            <div class="qd-sum-subrow">
                <span class="qd-sum-subname">${_qdEscape(sub)}</span>
                <div class="qd-sum-bar-wrap">
                    <div class="qd-sum-bar-fast" style="width:${Math.round((st.fast / st.total) * 100)}%;"></div>
                    <div class="qd-sum-bar-slow" style="width:${slowPct}%;"></div>
                </div>
                <span class="qd-sum-substat">秒出 ${st.fast} / 卡壳 ${st.slow} / 跳过 ${st.skip}</span>
            </div>`;
    }).join('') : '<div style="color:#94a3b8; font-size:13px;">本轮暂未评定题目</div>';

    const slowListHtml = slowEntries.length > 0 ? `
        <div class="qd-sum-section">
            <div class="qd-sum-sec-title">本轮卡壳题（已自动加入卡壳池）</div>
            <div class="qd-sum-slow-list">
                ${slowEntries.map(r => `
                    <div class="qd-sum-slow-item">
                        <div class="qd-sum-slow-head">
                            <span class="qd-sub-badge">${_qdEscape(r.subModule)}</span>
                            <span style="font-size:12px; color:#64748b;">${r.method ? `直觉：${_qdEscape(r.method)} · ` : ''}${r.sec}s</span>
                        </div>
                        <div class="qd-sum-slow-stem">${_qdEscape(r.stem)}${r.stem.length >= 72 ? '...' : ''}</div>
                    </div>`).join('')}
            </div>
        </div>` : '';

    container.innerHTML = `
        <div class="qd-stage-wrap">
            <div class="qd-stage-card qd-summary-card">
                <div class="qd-summary-head">
                    <h2 style="margin:0; font-size:19px; font-weight:800; color:#0f172a;">本轮建模快练复盘</h2>
                    <span style="font-size:12.5px; color:#64748b;">已完成 ${totalDone} / ${qs.length} 题 · 单题限时 ${quantDrillSession.limitSec}s</span>
                </div>

                <div class="qd-kpi-grid">
                    <div class="qd-kpi-box">
                        <div class="qd-kpi-val" style="color:#16a34a;">${fastRate}%</div>
                        <div class="qd-kpi-label">一眼出骨架率</div>
                    </div>
                    <div class="qd-kpi-box">
                        <div class="qd-kpi-val" style="color:#1e3a8a;">${avgSec}s</div>
                        <div class="qd-kpi-label">平均反应时间</div>
                    </div>
                    <div class="qd-kpi-box">
                        <div class="qd-kpi-val" style="color:#d97706;">${slowEntries.length}</div>
                        <div class="qd-kpi-label">卡壳待巩固</div>
                    </div>
                    <div class="qd-kpi-box">
                        <div class="qd-kpi-val" style="color:#64748b;">${skipCnt}</div>
                        <div class="qd-kpi-label">果断止损跳过</div>
                    </div>
                </div>

                <div class="qd-sum-section">
                    <div class="qd-sum-sec-title">各题型反应分布</div>
                    ${subRowsHtml}
                </div>

                ${slowListHtml}

                <div class="qd-summary-actions">
                    ${slowEntries.length > 0 ? `<button type="button" class="btn btn-primary" onclick="retryQuantDrillWeakInSession()">重刷本轮卡壳题 (${slowEntries.length} 题)</button>` : ''}
                    <button type="button" class="btn ${slowEntries.length === 0 ? 'btn-primary' : ''}" onclick="openQuantDrillModal()">再来一组新题</button>
                    <button type="button" class="btn" onclick="returnToHomeHub()">返回首页</button>
                </div>
            </div>
        </div>`;
}

// =========================================================================
// 5. 键盘快捷键拦截（由 app.js 键盘事件委托调用）
// =========================================================================
function handleQuantDrillKeydown(e) {
    if (quantDrillSession.finished) return false;
    const modal = document.getElementById('quant-drill-modal');
    if (modal && modal.style.display === 'flex') {
        if (e.key === 'Escape') {
            closeQuantDrillModal();
            return true;
        }
        return false;
    }

    const k = e.key;
    const up = k.toUpperCase();
    if (up === 'D') {
        e.preventDefault();
        if (typeof toggleScratchpad === 'function') toggleScratchpad();
        return true;
    }
    if (k === ' ' || k === 'Enter') {
        e.preventDefault();
        if (!quantDrillSession.revealed) {
            revealQuantDrillSkeleton();
        } else if (quantDrillSession.results[quantDrillSession.index]) {
            goQuantDrillQuestion(quantDrillSession.index + 1);
        }
        return true;
    }
    if (k === '1' && quantDrillSession.revealed) {
        e.preventDefault();
        rateQuantDrillQuestion('fast');
        return true;
    }
    if (k === '2' && quantDrillSession.revealed) {
        e.preventDefault();
        rateQuantDrillQuestion('slow');
        return true;
    }
    if (k === '3') {
        e.preventDefault();
        rateQuantDrillQuestion('skip');
        return true;
    }
    if (k === 'ArrowLeft') {
        e.preventDefault();
        goQuantDrillQuestion(quantDrillSession.index - 1);
        return true;
    }
    if (k === 'ArrowRight') {
        e.preventDefault();
        goQuantDrillQuestion(quantDrillSession.index + 1);
        return true;
    }
    return true;
}
