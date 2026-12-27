// 公考通 · 独立题库、试卷与机构管理后台 (js/manage.js)
// 公共常量、覆写补丁、分片加载与防覆盖云同步均由 js/store.js 统一提供

let appCatalog = [];
let appTaxonomy = null;
let appTeachers = [];

let customPapers = {};
let customTeachers = [];
let paperOverrides = {};
let questionPatches = {};

let activeTab = 'papers';
let editingPaperId = null;
let editingOrgId = null;
let selectedQuestionPaperId = '';
let importMode = 'new';
let orgFormKind = 'org';
let currentEditingQuestions = [];
let qeAnswerVersions = [];

function showToast(msg, type = 'info') {
    if (window.GKTUI && GKTUI.showToast) {
        GKTUI.showToast(msg, type);
    }
}

function getTaxonomyModules(domainId) {
    return getTaxonomyModulesFrom(appTaxonomy, domainId);
}

function getMergedTeachers(domainId = null) {
    return getMergedTeachersFrom(appTeachers, customTeachers, getAllMergedPapers(), domainId);
}

function applyOverride(baseObj) {
    const ov = paperOverrides[baseObj.id];
    const merged = { ...baseObj, _hasOverride: false };
    if (ov && typeof ov === 'object') {
        ['name', 'domain', 'module', 'examKind', 'paperType', 'region', 'year', 'paperLevel', 'teacherId', 'hidden'].forEach(k => {
            if (ov[k] !== undefined) merged[k] = ov[k];
        });
        if (Array.isArray(ov.questions)) {
            merged.total = ov.questions.filter(q => !q._deleted && !q.deleted).length;
            merged._hasQuestionOverride = true;
        }
        merged._hasOverride = true;
    }
    return merged;
}

function getAllMergedPapers() {
    const list = [];
    const seen = new Set();
    appCatalog.forEach(c => {
        seen.add(c.id);
        list.push(applyOverride({ ...c, _isBuiltin: true }));
    });
    Object.values(customPapers || {}).forEach(cp => {
        if (!cp || !cp.id || seen.has(cp.id)) return;
        const activeCount = Array.isArray(cp.questions)
            ? cp.questions.filter(q => !q._deleted && !q.deleted).length
            : (cp.total || 0);
        list.push(applyOverride({ ...cp, _isCustom: true, total: activeCount }));
    });
    return list;
}

// ========================================================
// 1. 多页面安全持久化与云同步（绝不覆盖 index.html 的刷题进度）
// ========================================================
function loadLocalState() {
    customPapers = GKTStore.readCustomPapersSnapshot();
    const snap = GKTStore.readUserDataSnapshot();
    customTeachers = Array.isArray(snap.customTeachers) ? snap.customTeachers : [];
    paperOverrides = (snap.paperOverrides && typeof snap.paperOverrides === 'object') ? snap.paperOverrides : {};
    questionPatches = (snap.questionPatches && typeof snap.questionPatches === 'object') ? snap.questionPatches : {};
}

function persistManageState(autoSync = true, extraPatch = null) {
    GKTStore.saveCustomPapersAsync(customPapers).catch(() => {
        alert('保存自定义试卷失败：本地存储异常，请检查浏览器存储权限或空间！');
    });
    try {
        const patchObj = {
            customTeachers,
            paperOverrides,
            questionPatches,
            ...(extraPatch || {})
        };
        GKTStore.mergeAndSaveUserData(patchObj);
    } catch (e) {
        alert('保存管理配置失败：本地存储空间不足！');
    }
    renderStoragePill();
    updateTopCounts();
    if (autoSync) {
        clearTimeout(window._mgrSyncTimer);
        window._mgrSyncTimer = setTimeout(() => triggerManageCloudSync(true), 1200);
    }
}

async function triggerManageCloudSync(silent = false) {
    const btn = document.getElementById('btn-mgr-sync');
    if (btn && !silent) btn.innerText = '☁️ 同步中...';
    try {
        await GKTStore.pushCloudProgress({ customTeachers, paperOverrides, questionPatches });
        if (btn) btn.innerText = '☁️ 已同步';
        if (!silent) showToast('☁️ 已安全合并并同步至云端');
    } catch (e) {
        if (btn) btn.innerText = '☁️ 同步云端';
        if (!silent) showToast('本地已保存（当前环境未连接云端 API）');
    }
}

function renderStoragePill() {
    const el = document.getElementById('mgr-storage-pill');
    if (!el) return;
    let total = 0;
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            total += (k.length + (localStorage.getItem(k) || '').length) * 2;
        }
    } catch (e) {}
    const quota = 5 * 1024 * 1024;
    const pct = Math.min(100, (total / quota) * 100);
    const usedStr = total >= 1024 * 1024 ? `${(total / (1024 * 1024)).toFixed(2)} MB` : `${(total / 1024).toFixed(1)} KB`;
    const cls = pct >= 80 ? 'danger' : (pct >= 55 ? 'warn' : '');
    el.innerHTML = `
        <div style="display:flex; justify-content:space-between; gap:10px; font-weight:700; color:#334155;">
            <span>本地存储</span>
            <span>${usedStr} / 5 MB (${pct.toFixed(1)}%)</span>
        </div>
        <div class="pm-storage-track"><div class="pm-storage-fill ${cls}" style="width:${pct.toFixed(1)}%;"></div></div>`;
}

function updateTopCounts() {
    const pEl = document.getElementById('mgr-cnt-papers');
    const oEl = document.getElementById('mgr-cnt-orgs');
    const activeFullPapers = getAllMergedPapers().filter(p => !p.isModulePool && !p.hidden);
    if (pEl) pEl.innerText = String(activeFullPapers.length);
    if (oEl) oEl.innerText = String(getMergedTeachers().length);

    // 同步左侧菜单栏的「按学科 / 按类型」实时计数
    const domCounts = { all: activeFullPapers.length, xingce: 0, police: 0, shenlun: 0 };
    const kindCounts = { all: activeFullPapers.length, '真题': 0, '模拟': 0, '专题': 0 };
    activeFullPapers.forEach(p => {
        if (domCounts[p.domain] !== undefined) domCounts[p.domain]++;
        const k = inferPaperExamKind(p);
        if (kindCounts[k] !== undefined) kindCounts[k]++;
    });
    Object.entries(domCounts).forEach(([k, v]) => {
        const el = document.getElementById(`mgr-cnt-dom-${k}`);
        if (el) el.innerText = String(v);
    });
    Object.entries(kindCounts).forEach(([k, v]) => {
        const el = document.getElementById(`mgr-cnt-kind-${k}`);
        if (el) el.innerText = String(v);
    });
}

function syncManageSidebarFilterUI() {
    const fDom = document.getElementById('filter-domain')?.value || 'all';
    const fKind = document.getElementById('filter-kind')?.value || 'all';
    document.querySelectorAll('.mgr-side-item[data-side-domain]').forEach(btn => {
        btn.classList.toggle('active', activeTab === 'papers' && btn.dataset.sideDomain === fDom);
    });
    document.querySelectorAll('.mgr-side-item[data-side-kind]').forEach(btn => {
        btn.classList.toggle('active', activeTab === 'papers' && btn.dataset.sideKind === fKind);
    });
}

function setManageSidebarDomain(dom) {
    const sel = document.getElementById('filter-domain');
    if (sel) sel.value = dom || 'all';
    if (activeTab !== 'papers') {
        switchManageTab('papers');
    } else {
        syncManageSidebarFilterUI();
        renderAllPapersList();
    }
}

function setManageSidebarKind(kind) {
    const sel = document.getElementById('filter-kind');
    if (sel) sel.value = kind || 'all';
    if (activeTab !== 'papers') {
        switchManageTab('papers');
    } else {
        syncManageSidebarFilterUI();
        renderAllPapersList();
    }
}

function onManageKeywordInput() {
    const inp = document.getElementById('filter-keyword');
    const clr = document.getElementById('btn-filter-kw-clear');
    if (clr) clr.classList.toggle('visible', !!(inp && inp.value.trim()));
    renderAllPapersList();
}

function clearManageKeyword() {
    const inp = document.getElementById('filter-keyword');
    if (inp) inp.value = '';
    onManageKeywordInput();
}

function resetManagePaperFilters() {
    const dSel = document.getElementById('filter-domain');
    const kSel = document.getElementById('filter-kind');
    const rSel = document.getElementById('filter-region');
    const ySel = document.getElementById('filter-year');
    const sSel = document.getElementById('filter-source');
    const kwEl = document.getElementById('filter-keyword');
    if (dSel) dSel.value = 'all';
    if (kSel) kSel.value = 'all';
    if (rSel) rSel.value = 'all';
    if (ySel) ySel.value = 'all';
    if (sSel) sSel.value = 'all';
    if (kwEl) kwEl.value = '';
    const clr = document.getElementById('btn-filter-kw-clear');
    if (clr) clr.classList.remove('visible');
    syncManageSidebarFilterUI();
    renderAllPapersList();
}

function clearSingleManageFilter(key) {
    if (key === 'domain') setManageSidebarDomain('all');
    else if (key === 'kind') setManageSidebarKind('all');
    else if (key === 'region') { const el = document.getElementById('filter-region'); if (el) el.value = 'all'; renderAllPapersList(); }
    else if (key === 'year') { const el = document.getElementById('filter-year'); if (el) el.value = 'all'; renderAllPapersList(); }
    else if (key === 'source') { const el = document.getElementById('filter-source'); if (el) el.value = 'all'; renderAllPapersList(); }
    else if (key === 'keyword') clearManageKeyword();
}

// ========================================================
// 2. 顶层 Tab 切换
// ========================================================
function switchManageTab(tab) {
    activeTab = ['papers', 'questions', 'orgs', 'import'].includes(tab) ? tab : 'papers';
    ['papers', 'questions', 'orgs', 'import'].forEach(t => {
        document.getElementById('mgr-tab-' + t)?.classList.toggle('active', activeTab === t);
        document.getElementById('mgr-pane-' + t)?.classList.toggle('active', activeTab === t);
    });
    if (activeTab === 'papers') {
        syncManageSidebarFilterUI();
        renderAllPapersList();
    } else if (activeTab === 'questions') {
        syncManageSidebarFilterUI();
        syncQuestionPaperSelector();
        if (selectedQuestionPaperId) loadAndRenderQuestionsForPaper(selectedQuestionPaperId);
    } else if (activeTab === 'orgs') {
        syncManageSidebarFilterUI();
        syncManageOrgModules();
        renderManageOrgsList();
    } else if (activeTab === 'import') {
        syncManageSidebarFilterUI();
        syncManageImportOptions();
        syncManageAppendSelect();
    }
}

// ========================================================
// 3. Tab 1: 全库试卷管理
// ========================================================
const MGR_VIEW_PREF_KEY = 'gongkaotong_mgr_explorer_prefs';
const mgrExplorerPrefs = (() => {
    const def = { groupBy: 'kind', sortBy: 'year_desc', viewMode: 'md' };
    try {
        const raw = localStorage.getItem(MGR_VIEW_PREF_KEY);
        if (raw) return { ...def, ...(JSON.parse(raw) || {}) };
    } catch (e) {}
    return def;
})();
const mgrCollapsedGroups = {};

function syncManageExplorerControlsUI() {
    const gEl = document.getElementById('mgr-group-by');
    const sEl = document.getElementById('mgr-sort-by');
    if (gEl) gEl.value = mgrExplorerPrefs.groupBy;
    if (sEl) sEl.value = mgrExplorerPrefs.sortBy;
    document.querySelectorAll('.mgr-view-btn[data-view]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.view === mgrExplorerPrefs.viewMode);
    });
}

function setManageExplorerPref(key, val) {
    mgrExplorerPrefs[key] = val;
    try { localStorage.setItem(MGR_VIEW_PREF_KEY, JSON.stringify(mgrExplorerPrefs)); } catch (e) {}
    syncManageExplorerControlsUI();
    renderAllPapersList();
}

function toggleManageGroupCollapse(groupKey) {
    mgrCollapsedGroups[groupKey] = !mgrCollapsedGroups[groupKey];
    const el = document.querySelector(`.mgr-group-block[data-gkey="${CSS.escape(groupKey)}"]`);
    if (el) el.classList.toggle('collapsed', !!mgrCollapsedGroups[groupKey]);
}

function getManagePaperCircle(p, kind) {
    if (kind === '模拟') return { abbr: '模', cls: 'rb-amber' };
    if (kind === '专题') return { abbr: '专', cls: 'rb-indigo' };
    const r = String(p.region || '').trim().replace(/(?:省|市|自治区|特别行政区|省考)$/g, '');
    const map = {
        '浙江': { abbr: '浙', cls: 'rb-zj' }, '国考': { abbr: '国', cls: 'rb-gk' }, '全国': { abbr: '国', cls: 'rb-gk' },
        '福建': { abbr: '闽', cls: 'rb-fj' }, '联考': { abbr: '联', cls: 'rb-indigo' }, '北京': { abbr: '京', cls: 'rb-gk' },
        '天津': { abbr: '津', cls: 'rb-zj' }, '上海': { abbr: '沪', cls: 'rb-zj' }, '重庆': { abbr: '渝', cls: 'rb-amber' },
        '河北': { abbr: '冀', cls: 'rb-indigo' }, '山西': { abbr: '晋', cls: 'rb-amber' }, '辽宁': { abbr: '辽', cls: 'rb-zj' },
        '吉林': { abbr: '吉', cls: 'rb-fj' }, '黑龙江': { abbr: '黑', cls: 'rb-indigo' }, '江苏': { abbr: '苏', cls: 'rb-indigo' },
        '安徽': { abbr: '皖', cls: 'rb-fj' }, '江西': { abbr: '赣', cls: 'rb-fj' }, '山东': { abbr: '鲁', cls: 'rb-indigo' },
        '河南': { abbr: '豫', cls: 'rb-amber' }, '湖北': { abbr: '鄂', cls: 'rb-zj' }, '湖南': { abbr: '湘', cls: 'rb-gk' },
        '广东': { abbr: '粤', cls: 'rb-amber' }, '海南': { abbr: '琼', cls: 'rb-fj' }, '四川': { abbr: '川', cls: 'rb-amber' },
        '贵州': { abbr: '黔', cls: 'rb-fj' }, '云南': { abbr: '滇', cls: 'rb-fj' }, '陕西': { abbr: '陕', cls: 'rb-gk' },
        '甘肃': { abbr: '甘', cls: 'rb-amber' }, '青海': { abbr: '青', cls: 'rb-zj' }, '内蒙古': { abbr: '蒙', cls: 'rb-fj' },
        '广西': { abbr: '桂', cls: 'rb-fj' }, '西藏': { abbr: '藏', cls: 'rb-indigo' }, '宁夏': { abbr: '宁', cls: 'rb-indigo' },
        '新疆': { abbr: '新', cls: 'rb-amber' }, '新疆兵团': { abbr: '兵', cls: 'rb-indigo' },
        '深圳': { abbr: '深', cls: 'rb-zj' }, '广州': { abbr: '穗', cls: 'rb-amber' },
        '公安联考': { abbr: '警', cls: 'rb-gk' }, '选调': { abbr: '选', cls: 'rb-indigo' }
    };
    return map[r] || { abbr: (r ? r.slice(0, 1) : '真'), cls: 'rb-default' };
}

const mgrGroupRenderLimits = {};
function expandManageGroup(groupKey) {
    const prevY = window.scrollY;
    mgrGroupRenderLimits[groupKey] = (mgrGroupRenderLimits[groupKey] || 60) + 120;
    renderAllPapersList();
    if (Math.abs(window.scrollY - prevY) > 2) window.scrollTo(0, prevY);
}

function syncManageRegionFilterOptions(allPapersList) {
    const sel = document.getElementById('filter-region');
    if (sel) {
        const curVal = sel.value || 'all';
        const order = { '国考': 1, '全国': 2, '浙江': 3, '福建': 4 };
        const regs = [...new Set(allPapersList.map(p => p && p.region).filter(Boolean))]
            .sort((a, b) => ((order[a] || 99) - (order[b] || 99)) || a.localeCompare(b, 'zh-CN'));
        const sig = regs.join('|');
        if (sel.dataset.sig !== sig) {
            sel.dataset.sig = sig;
            sel.innerHTML = `<option value="all">全部地区 (${regs.length})</option>` +
                regs.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
            sel.value = regs.includes(curVal) ? curVal : 'all';
        }
    }
    const ySel = document.getElementById('filter-year');
    if (ySel) {
        const curY = ySel.value || 'all';
        const yrs = [...new Set(allPapersList.map(p => p && p.year).filter(Boolean))].sort((a, b) => b - a);
        const ySig = yrs.join('|');
        if (ySel.dataset.sig !== ySig) {
            ySel.dataset.sig = ySig;
            ySel.innerHTML = `<option value="all">全部年份</option>` +
                yrs.map(y => `<option value="${y}">${y}年</option>`).join('');
            ySel.value = yrs.map(String).includes(curY) ? curY : 'all';
        }
    }
}

function setManageFilterValue(filterKey, val) {
    const idMap = { region: 'filter-region', year: 'filter-year', source: 'filter-source' };
    const el = document.getElementById(idMap[filterKey]);
    if (el) el.value = val || 'all';
    renderAllPapersList();
}

function renderManagePillFilters(allPapersList) {
    const box = document.getElementById('mgr-pill-filters-box');
    if (!box) return;
    const fDom = document.getElementById('filter-domain')?.value || 'all';
    const fKind = document.getElementById('filter-kind')?.value || 'all';
    const fReg = document.getElementById('filter-region')?.value || 'all';
    const fYear = document.getElementById('filter-year')?.value || 'all';
    const fSrc = document.getElementById('filter-source')?.value || 'all';

    // 根据当前学科与类型动态列出可选地区与年份
    const scoped = allPapersList.filter(p => {
        if (fDom !== 'all' && p.domain !== fDom) return false;
        if (fKind !== 'all' && inferPaperExamKind(p) !== fKind) return false;
        if (fSrc === 'all' && (p.isModulePool || p.hidden)) return false;
        return true;
    });

    const regOrder = { '国考': 1, '全国': 2, '浙江': 3, '福建': 4 };
    const regs = [...new Set(scoped.map(p => p && p.region).filter(Boolean))]
        .sort((a, b) => ((regOrder[a] || 99) - (regOrder[b] || 99)) || a.localeCompare(b, 'zh-CN'));
    const yrs = [...new Set(scoped.map(p => p && p.year).filter(Boolean))].sort((a, b) => b - a);
    const srcOpts = [
        ['all', '全部套卷'],
        ['video', '含视频精讲'],
        ['builtin', '内置'],
        ['custom', '自导入'],
        ['pools', '底层题池'],
        ['overridden', '已覆写'],
        ['hidden', '已隐藏']
    ];

    const regHtml = regs.length > 1 ? `
        <div class="home-paper-region-bar">
            <span class="home-paper-region-label">地区筛选</span>
            <div class="home-paper-region-pills">
                <button type="button" class="home-paper-region-pill ${fReg === 'all' ? 'active' : ''}" onclick="setManageFilterValue('region', 'all')">全部</button>
                ${regs.map(r => `<button type="button" class="home-paper-region-pill ${fReg === r ? 'active' : ''}" onclick="setManageFilterValue('region', '${escapeHtml(r)}')">${escapeHtml(r)}</button>`).join('')}
            </div>
        </div>` : '';

    const yearHtml = yrs.length > 1 ? `
        <div class="home-paper-region-bar">
            <span class="home-paper-region-label">年份筛选</span>
            <div class="home-paper-region-pills">
                <button type="button" class="home-paper-region-pill ${fYear === 'all' ? 'active' : ''}" onclick="setManageFilterValue('year', 'all')">全部</button>
                ${yrs.map(y => `<button type="button" class="home-paper-region-pill ${fYear === String(y) ? 'active' : ''}" onclick="setManageFilterValue('year', '${y}')">${y}</button>`).join('')}
            </div>
        </div>` : '';

    const srcHtml = `
        <div class="home-paper-region-bar">
            <span class="home-paper-region-label">来源状态</span>
            <div class="home-paper-region-pills">
                ${srcOpts.map(([k, lbl]) => `<button type="button" class="home-paper-region-pill ${fSrc === k ? 'active' : ''}" onclick="setManageFilterValue('source', '${k}')">${lbl}</button>`).join('')}
            </div>
        </div>`;

    box.innerHTML = regHtml + yearHtml + srcHtml;
}

function renderAllPapersList() {
    const box = document.getElementById('mgr-papers-list');
    if (!box) return;
    const allMerged = getAllMergedPapers();
    syncManageRegionFilterOptions(allMerged);
    syncManageSidebarFilterUI();
    renderManagePillFilters(allMerged);
    const fDom = document.getElementById('filter-domain')?.value || 'all';
    const fKind = document.getElementById('filter-kind')?.value || 'all';
    const fReg = document.getElementById('filter-region')?.value || 'all';
    const fYear = document.getElementById('filter-year')?.value || 'all';
    const fSrc = document.getElementById('filter-source')?.value || 'all';
    const kw = (document.getElementById('filter-keyword')?.value || '').trim().toLowerCase();

    const allOrgs = getMergedTeachers();
    const userAnsMap = (GKTStore.readUserDataSnapshot().userAnswers) || {};
    syncManageExplorerControlsUI();

    const papers = allMerged.filter(p => {
        if (fDom !== 'all' && p.domain !== fDom) return false;
        if (fKind !== 'all' && inferPaperExamKind(p) !== fKind) return false;
        if (fReg !== 'all' && p.region !== fReg) return false;
        if (fYear !== 'all' && String(p.year || '') !== fYear) return false;
        if (fSrc === 'all' && (p.isModulePool || p.hidden)) return false;
        if (fSrc === 'video' && (!p.hasVideo || p.isModulePool || p.hidden)) return false;
        if (fSrc === 'builtin' && (!p._isBuiltin || p.isModulePool || p.hidden)) return false;
        if (fSrc === 'custom' && (!p._isCustom || p.hidden)) return false;
        if (fSrc === 'pools' && !p.isModulePool) return false;
        if (fSrc === 'overridden' && !p._hasOverride) return false;
        if (fSrc === 'hidden' && !p.hidden) return false;
        if (kw) {
            const hay = `${p.name} ${p.id} ${p.region || ''} ${p.year || ''} ${p.paperLevel || ''} ${p.module || ''}`.toLowerCase();
            if (!hay.includes(kw)) return false;
        }
        return true;
    });

    const totalQsSum = papers.reduce((acc, p) => acc + (Number(p.total) || 0), 0);
    const sumEl = document.getElementById('mgr-papers-count-summary');
    if (sumEl) sumEl.textContent = `命中 ${papers.length} 套 · ${totalQsSum.toLocaleString()} 题`;

    // 渲染当前激活筛选条件胶囊与重置按钮
    const chips = [];
    const domLabels = { xingce: '行测', police: '公安', shenlun: '申论' };
    const srcLabels = { video: '含视频精讲', builtin: '内置试卷', custom: '自导入试卷', pools: '底层题池', overridden: '已覆写', hidden: '已隐藏' };
    if (fDom !== 'all') chips.push({ key: 'domain', text: domLabels[fDom] || fDom });
    if (fKind !== 'all') chips.push({ key: 'kind', text: fKind === '模拟' ? '模考' : fKind });
    if (fReg !== 'all') chips.push({ key: 'region', text: fReg });
    if (fYear !== 'all') chips.push({ key: 'year', text: `${fYear}年` });
    if (fSrc !== 'all') chips.push({ key: 'source', text: srcLabels[fSrc] || fSrc });
    if (kw) chips.push({ key: 'keyword', text: `"${kw}"` });
    const chipsEl = document.getElementById('mgr-active-chips');
    if (chipsEl) {
        chipsEl.innerHTML = chips.map(c => `<button type="button" class="mgr-active-chip" onclick="clearSingleManageFilter('${c.key}')" title="点击取消该筛选">${escapeHtml(c.text)} ×</button>`).join('');
    }
    const resetBtn = document.getElementById('btn-mgr-reset-filters');
    if (resetBtn) resetBtn.style.display = chips.length > 0 ? 'inline-flex' : 'none';

    const hiddenCnt = allMerged.filter(p => p && p.hidden).length;
    const unhideBannerHtml = hiddenCnt > 0
        ? `<div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:9px 14px; margin-bottom:12px; border-radius:9px; background:#fffbeb; border:1px solid #fde68a; font-size:12.5px; color:#92400e;">
            <span>当前有 <strong>${hiddenCnt}</strong> 套试卷处于「已隐藏」状态</span>
            <button type="button" class="btn btn-sm btn-primary" onclick="unhideAllPapers()">一键全部恢复显示</button>
           </div>`
        : '';

    if (papers.length === 0) {
        box.innerHTML = unhideBannerHtml + `<div class="pm-empty-tip">未找到符合条件的试卷</div>`;
        return;
    }

    // 排序（同年份模考按阿拉伯数字季数精确倒序：终极 > 第42季 > 第8季 > 第2季）
    const sortBy = mgrExplorerPrefs.sortBy || 'year_desc';
    papers.sort((a, b) => {
        const ya = Number(a.year) || 0;
        const yb = Number(b.year) || 0;
        const sa = typeof extractPaperSeasonNum === 'function' ? extractPaperSeasonNum(a.name) : 0;
        const sb = typeof extractPaperSeasonNum === 'function' ? extractPaperSeasonNum(b.name) : 0;
        const ta = Number(a.total) || 0;
        const tb = Number(b.total) || 0;
        if (sortBy === 'year_asc') return (ya - yb) || (sa - sb) || String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
        if (sortBy === 'total_desc') return (tb - ta) || (yb - ya) || (sb - sa);
        if (sortBy === 'name_asc') return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
        // default year_desc
        return (yb - ya) || (sb - sa) || String(a.region || '').localeCompare(String(b.region || ''), 'zh-CN') || String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
    });

    // 分组
    const groupBy = mgrExplorerPrefs.groupBy || 'kind';
    const groupMap = new Map();
    const getGroupKey = (p) => {
        if (groupBy === 'none') return '全部试卷';
        if (groupBy === 'kind') return inferPaperExamKind(p);
        if (groupBy === 'domain') return (DOMAIN_META[p.domain] || DOMAIN_META.xingce).shortName;
        if (groupBy === 'region') return p.region || '其他地区';
        if (groupBy === 'year') return p.year ? `${p.year} 年` : '未标年份';
        return '全部试卷';
    };
    papers.forEach(p => {
        const gk = getGroupKey(p);
        if (!groupMap.has(gk)) groupMap.set(gk, []);
        groupMap.get(gk).push(p);
    });

    const groupEntries = Array.from(groupMap.entries());
    if (groupBy === 'kind') {
        const ord = { '真题': 1, '模拟': 2, '专题': 3 };
        groupEntries.sort((a, b) => (ord[a[0]] || 9) - (ord[b[0]] || 9));
    } else if (groupBy === 'domain') {
        const ord = { '行测': 1, '公安': 2, '申论': 3 };
        groupEntries.sort((a, b) => (ord[a[0]] || 9) - (ord[b[0]] || 9));
    } else if (groupBy === 'region') {
        const ord = { '国考': 1, '全国': 2, '浙江': 3, '福建': 4 };
        groupEntries.sort((a, b) => ((ord[a[0]] || 99) - (ord[b[0]] || 99)) || a[0].localeCompare(b[0], 'zh-CN'));
    } else if (groupBy === 'year') {
        groupEntries.sort((a, b) => (parseInt(b[0], 10) || 0) - (parseInt(a[0], 10) || 0));
    }

    const viewMode = mgrExplorerPrefs.viewMode || 'md';

    const renderSingleItem = (p) => {
        const dMeta = DOMAIN_META[p.domain] || DOMAIN_META.xingce;
        const kind = inferPaperExamKind(p);
        const orgObj = p.teacherId ? allOrgs.find(t => t.id === p.teacherId) : null;
        const isEditing = editingPaperId === p.id;
        const circle = getManagePaperCircle(p, kind);
        const doneCnt = userAnsMap[p.id]
            ? Object.values(userAnsMap[p.id]).filter(a => Array.isArray(a) && a.length > 0).length
            : 0;
        let editHtml = '';

        if (isEditing) {
            const mods = getTaxonomyModules(p.domain || 'xingce');
            const domOrgs = getMergedTeachers(p.domain || 'xingce');
            editHtml = `
            <div class="pm-edit-box">
                <div class="teacher-form-group" style="margin-bottom:8px;">
                    <label>试卷名称</label>
                    <input type="text" id="ep-name-${p.id}" value="${escapeHtml(p.name || '')}">
                </div>
                <div class="pm-form-grid-3" style="margin-bottom:8px;">
                    <div class="teacher-form-group" style="margin-bottom:0;">
                        <label>学科</label>
                        <select id="ep-domain-${p.id}" onchange="syncEditDomainOptions('${p.id}')">
                            <option value="xingce" ${p.domain === 'xingce' ? 'selected' : ''}>行测</option>
                            <option value="police" ${p.domain === 'police' ? 'selected' : ''}>公安</option>
                            <option value="shenlun" ${p.domain === 'shenlun' ? 'selected' : ''}>申论</option>
                        </select>
                    </div>
                    <div class="teacher-form-group" style="margin-bottom:0;">
                        <label>一级模块</label>
                        <select id="ep-module-${p.id}">
                            <option value="综合" ${(!p.module || p.module === '综合') ? 'selected' : ''}>综合</option>
                            ${mods.map(m => `<option value="${escapeHtml(m.name)}" ${p.module === m.name ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('')}
                        </select>
                    </div>
                    <div class="teacher-form-group" style="margin-bottom:0;">
                        <label>试卷类型</label>
                        <select id="ep-kind-${p.id}">
                            <option value="真题" ${kind === '真题' ? 'selected' : ''}>真题</option>
                            <option value="模拟" ${kind === '模拟' ? 'selected' : ''}>模拟</option>
                            <option value="专题" ${kind === '专题' ? 'selected' : ''}>专题</option>
                        </select>
                    </div>
                </div>
                <div class="pm-form-grid-3" style="margin-bottom:8px;">
                    <div class="teacher-form-group" style="margin-bottom:0;">
                        <label>地区</label>
                        <input type="text" id="ep-region-${p.id}" value="${escapeHtml(p.region || '全国')}">
                    </div>
                    <div class="teacher-form-group" style="margin-bottom:0;">
                        <label>年份</label>
                        <input type="number" id="ep-year-${p.id}" value="${p.year || ''}" min="2015" max="2035">
                    </div>
                    <div class="teacher-form-group" style="margin-bottom:0;">
                        <label>卷别</label>
                        <input type="text" id="ep-level-${p.id}" value="${escapeHtml(p.paperLevel || '')}" placeholder="C卷 / 行政执法卷">
                    </div>
                </div>
                <div class="teacher-form-group" style="margin-bottom:10px;">
                    <label>归属机构 / 名师</label>
                    <select id="ep-org-${p.id}">
                        <option value="">不归属机构/名师</option>
                        ${domOrgs.map(t => `<option value="${escapeHtml(t.id)}" ${p.teacherId === t.id ? 'selected' : ''}>${escapeHtml(t.name)}</option>`).join('')}
                    </select>
                </div>
                <div style="display:flex; justify-content:flex-end; gap:8px;">
                    <button type="button" class="btn btn-sm" onclick="toggleEditPaper(null)">取消</button>
                    <button type="button" class="btn btn-sm btn-primary" onclick="savePaperMetaEdit('${p.id}')">保存属性</button>
                </div>
            </div>`;
        }

        const actionsHtml = `
            <a href="practice.html?paper=${encodeURIComponent(p.id)}" class="btn btn-sm btn-primary" style="text-decoration:none;">开刷</a>
            <button type="button" class="btn btn-sm" onclick="toggleEditPaper('${p.id}')">${isEditing ? '收起' : '编辑'}</button>
            <button type="button" class="btn btn-sm" onclick="openPaperQuestionsManager('${p.id}')">题目</button>
            ${p.hidden
                ? `<button type="button" class="btn btn-sm" style="color:#16a34a;" onclick="toggleHidePaper('${p.id}')">恢复</button>`
                : `<button type="button" class="btn btn-sm" style="color:#dc2626;" onclick="${p._isCustom ? `deleteCustomPaperFromManage('${p.id}')` : `toggleHidePaper('${p.id}')`}">删除</button>`}`;

        const smart = typeof formatSmartPaperDisplay === 'function'
            ? formatSmartPaperDisplay(p)
            : { title: p.name, levelBadge: null };
        const lvlPillHtml = smart.levelBadge
            ? `<span class="paper-lvl-pill ${smart.levelBadge.cls}">${escapeHtml(smart.levelBadge.text)}</span>`
            : '';

        const statusBadges = [
            p._isCustom ? `<span class="pm-badge green">自导入</span>` : '',
            p.isModulePool ? `<span class="pm-badge">题池</span>` : '',
            p.hidden ? `<span class="pm-badge" style="background:#fee2e2; color:#dc2626;">已隐藏</span>` : ''
        ].filter(Boolean).join('');

        const isRealKind = (kind === '真题');
        const regionBadgeHtml = isRealKind
            ? `<span class="region-circle-badge ${circle.cls}" aria-hidden="true">${escapeHtml(circle.abbr)}</span>`
            : '';

        if (viewMode === 'detail') {
            const regionOrg = orgObj ? orgObj.name : (p.region || '-');
            const yrLvl = [p.year || '', smart.levelBadge ? smart.levelBadge.text : (p.paperLevel || '')].filter(Boolean).join(' · ') || '-';
            return `
            <div class="mgr-detail-row ${p.hidden ? 'is-hidden' : ''} ${isEditing ? 'is-editing' : ''}">
                <div class="mgr-detail-main">
                    <div style="display:flex; align-items:center; gap:7px; min-width:0;">
                        ${regionBadgeHtml}
                        <span class="mgr-row-title mgr-row-title-link" style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${escapeHtml(p.name)}" onclick="location.href='practice.html?paper=${encodeURIComponent(p.id)}'">${escapeHtml(smart.title)}</span>
                        ${lvlPillHtml}${statusBadges}
                    </div>
                    <div><span class="pm-badge">${dMeta.shortName}</span></div>
                    <div style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(regionOrg)}</div>
                    <div style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(yrLvl)}</div>
                    <div style="font-weight:700; color:#0f172a; font-variant-numeric:tabular-nums;">${p.total || 0}题${doneCnt > 0 ? `<span class="mgr-done-pill" style="margin-left:3px;">(${doneCnt})</span>` : ''}</div>
                    <div class="mgr-detail-actions">${actionsHtml}</div>
                </div>
                ${editHtml}
            </div>`;
        }

        const kindPrefix = (groupBy !== 'kind' && kind === '模拟') ? '模考' : (groupBy !== 'kind' && kind === '专题' ? '专题' : '');
        const metaParts = [kindPrefix, orgObj ? orgObj.name : '', `${p.total || 0}题`].filter(Boolean).join(' · ');
        const cardActionsHtml = `
            <button type="button" class="btn btn-sm" onclick="event.stopPropagation(); toggleEditPaper('${p.id}')">${isEditing ? '收起' : '编辑'}</button>
            <button type="button" class="btn btn-sm" onclick="event.stopPropagation(); openPaperQuestionsManager('${p.id}')">题目</button>
            ${p.hidden
                ? `<button type="button" class="btn btn-sm" style="color:#15803d;" onclick="event.stopPropagation(); toggleHidePaper('${p.id}')">恢复</button>`
                : (p._isCustom
                    ? `<button type="button" class="btn btn-sm" style="color:#dc2626;" onclick="event.stopPropagation(); deleteCustomPaperFromManage('${p.id}')">删除</button>`
                    : `<button type="button" class="btn btn-sm" style="color:#dc2626;" onclick="event.stopPropagation(); toggleHidePaper('${p.id}')">隐藏</button>`)}
        `;
        return `
        <div class="mgr-paper-row ${p.hidden ? 'is-hidden' : ''} ${isEditing ? 'is-editing' : ''}">
            <div class="mgr-card-top">
                ${regionBadgeHtml}
                <div class="mgr-card-info">
                    <div class="mgr-row-title mgr-row-title-link" title="${escapeHtml(p.name)}（点击直接开刷）" onclick="location.href='practice.html?paper=${encodeURIComponent(p.id)}'">${escapeHtml(smart.title)}</div>
                    <div class="mgr-card-meta-slot">
                        <div class="mgr-card-meta">
                            ${lvlPillHtml}
                            <span>${escapeHtml(metaParts)}</span>
                            ${doneCnt > 0 ? `<span class="mgr-done-pill">已做${doneCnt}</span>` : ''}
                            ${statusBadges}
                        </div>
                        <div class="mgr-col-actions">${cardActionsHtml}</div>
                    </div>
                </div>
            </div>
            ${editHtml}
        </div>`;
    };

    if (groupBy === 'none') {
        const lim = mgrGroupRenderLimits['__all__'] || 80;
        const sliced = papers.slice(0, lim);
        const inner = sliced.map(renderSingleItem).join('');
        const moreBtn = papers.length > sliced.length
            ? `<div style="margin-top:10px; text-align:center;"><button type="button" class="btn btn-sm" onclick="expandManageGroup('__all__')">展开更多（已显示 ${sliced.length} / 共 ${papers.length} 套）▾</button></div>`
            : '';
        box.innerHTML = unhideBannerHtml + (viewMode === 'detail'
            ? `<div class="mgr-detail-list">${inner}</div>`
            : `<div class="mgr-papers-grid view-${viewMode}">${inner}</div>`) + moreBtn;
        return;
    }

    box.innerHTML = unhideBannerHtml + groupEntries.map(([gName, gList]) => {
        const collapsed = !!mgrCollapsedGroups[gName];
        const lim = mgrGroupRenderLimits[gName] || 60;
        const sliced = gList.slice(0, lim);
        const inner = sliced.map(renderSingleItem).join('');
        const moreBtn = gList.length > sliced.length
            ? `<div style="margin-top:8px; text-align:center;"><button type="button" class="btn btn-sm" onclick="expandManageGroup('${escapeHtml(gName)}')">展开更多（已显示 ${sliced.length} / 共 ${gList.length} 套）▾</button></div>`
            : '';
        const bodyHtml = (viewMode === 'detail'
            ? `<div class="mgr-detail-list">${inner}</div>`
            : `<div class="mgr-papers-grid view-${viewMode}">${inner}</div>`) + moreBtn;
        return `
        <div class="mgr-group-block ${collapsed ? 'collapsed' : ''}" data-gkey="${escapeHtml(gName)}">
            <div class="mgr-group-head" onclick="toggleManageGroupCollapse('${escapeHtml(gName)}')">
                <span class="mgr-group-chevron">▾</span>
                <span class="mgr-group-title">${escapeHtml(gName)}</span>
                <span class="mgr-group-cnt">${gList.length}</span>
                <span class="mgr-group-line"></span>
            </div>
            ${bodyHtml}
        </div>`;
    }).join('');
}

function toggleEditPaper(pid) {
    editingPaperId = (editingPaperId === pid) ? null : pid;
    renderAllPapersList();
}

function syncEditDomainOptions(pid) {
    const dom = document.getElementById('ep-domain-' + pid)?.value || 'xingce';
    const modSel = document.getElementById('ep-module-' + pid);
    const orgSel = document.getElementById('ep-org-' + pid);
    if (modSel) {
        modSel.innerHTML = `<option value="综合">综合</option>` +
            getTaxonomyModules(dom).map(m => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`).join('');
    }
    if (orgSel) {
        orgSel.innerHTML = `<option value="">不归属机构/名师</option>` +
            getMergedTeachers(dom).map(t => `<option value="${escapeHtml(t.id)}">${getOrgIcon(t)} ${escapeHtml(t.name)}</option>`).join('');
    }
}

function savePaperMetaEdit(pid) {
    const name = (document.getElementById('ep-name-' + pid)?.value || '').trim();
    if (!name) { alert('试卷名称不能为空'); return; }
    const domain = document.getElementById('ep-domain-' + pid)?.value || 'xingce';
    const mod = document.getElementById('ep-module-' + pid)?.value || '综合';
    const examKind = document.getElementById('ep-kind-' + pid)?.value || '模拟';
    const region = (document.getElementById('ep-region-' + pid)?.value || '').trim() || '全国';
    const rawYear = document.getElementById('ep-year-' + pid)?.value;
    const year = rawYear ? Number(rawYear) : null;
    const paperLevel = (document.getElementById('ep-level-' + pid)?.value || '').trim();
    const teacherId = document.getElementById('ep-org-' + pid)?.value || null;
    const paperType = examKind === '真题' ? 'real' : (examKind === '模拟' ? 'mock' : 'teacher');

    if (customPapers[pid]) {
        const cp = customPapers[pid];
        Object.assign(cp, { name, domain, module: mod, examKind, paperType, region, year, paperLevel, teacherId });
        if (Array.isArray(cp.questions)) {
            cp.questions.forEach(q => {
                q.domain = domain;
                if (mod && mod !== '综合') q.module = mod;
                q.examKind = examKind;
                q.paperType = paperType;
                q.region = region;
                q.year = year;
                q.paperLevel = paperLevel;
                q.teacherId = teacherId;
            });
        }
    } else {
        paperOverrides[pid] = {
            ...(paperOverrides[pid] || {}),
            name, domain, module: mod, examKind, paperType, region, year, paperLevel, teacherId,
            updatedAt: Date.now()
        };
    }
    editingPaperId = null;
    persistManageState();
    renderAllPapersList();
    showToast('✓ 试卷属性已保存并生效');
}

function toggleHidePaper(pid) {
    if (customPapers[pid]) {
        customPapers[pid].hidden = !customPapers[pid].hidden;
    } else {
        const cur = !!(paperOverrides[pid] && paperOverrides[pid].hidden);
        paperOverrides[pid] = { ...(paperOverrides[pid] || {}), hidden: !cur, updatedAt: Date.now() };
    }
    persistManageState();
    renderAllPapersList();
    showToast('✓ 首页显示状态已更新');
}

function unhideAllPapers() {
    let restored = 0;
    Object.keys(paperOverrides || {}).forEach(pid => {
        if (paperOverrides[pid] && paperOverrides[pid].hidden) {
            paperOverrides[pid] = { ...paperOverrides[pid], hidden: false, updatedAt: Date.now() };
            restored++;
        }
    });
    Object.keys(customPapers || {}).forEach(pid => {
        if (customPapers[pid] && customPapers[pid].hidden) {
            customPapers[pid].hidden = false;
            restored++;
        }
    });
    persistManageState();
    const sSel = document.getElementById('filter-source');
    if (sSel && sSel.value === 'hidden') sSel.value = 'all';
    renderAllPapersList();
    showToast(`✓ 已一键恢复 ${restored} 套隐藏试卷`);
}

function resetBuiltinOverride(pid) {
    if (!confirm('确定清除该内置试卷的属性覆写，恢复为 data/ 原始版本吗？')) return;
    delete paperOverrides[pid];
    delete GKTStore._shardCache[pid];
    persistManageState();
    renderAllPapersList();
    showToast('↺ 已恢复内置原始属性');
}

function deleteCustomPaperFromManage(pid) {
    const cp = customPapers[pid];
    if (!cp) return;
    if (!confirm(`确定删除自导入试卷「${cp.name}」吗？`)) return;
    delete customPapers[pid];
    delete paperOverrides[pid];
    delete GKTStore._shardCache[pid];
    customTeachers.forEach(t => {
        if (Array.isArray(t.paperIds)) t.paperIds = t.paperIds.filter(x => x !== pid);
    });
    persistManageState();
    renderAllPapersList();
    showToast('🗑️ 已删除自定义试卷');
}

function downloadJSONFile(filename, dataObj) {
    const blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

function exportLatestCatalogJSON() {
    const merged = getAllMergedPapers()
        .filter(p => !p.hidden)
        .map(p => {
            const safeId = p.id.replace(/[^a-zA-Z0-9_-]/g, '_');
            const folder = p.domain === 'police' ? 'police' : (p.domain === 'shenlun' ? 'shenlun' : 'xingce');
            const out = {
                id: p.id,
                name: p.name,
                domain: p.domain,
                module: p.module || '综合',
                paperType: p.paperType || (inferPaperExamKind(p) === '真题' ? 'real' : (inferPaperExamKind(p) === '模拟' ? 'mock' : 'teacher')),
                examKind: inferPaperExamKind(p),
                teacherId: p.teacherId || null,
                region: p.region || '全国',
                year: p.year || null,
                paperLevel: p.paperLevel || '',
                total: p.total || 0
            };
            if (p.isModulePool) out.isModulePool = true;
            if (p.isYearPoolRef) out.isYearPoolRef = true;
            if (p.excludeFromPool) out.excludeFromPool = true;
            if (p.fullTotal) out.fullTotal = p.fullTotal;
            if (p.sourcePapers) {
                out.sourcePapers = p.sourcePapers;
                out.filterYear = p.filterYear;
                out.filterPaperLevel = p.filterPaperLevel;
            } else {
                out.dataFile = p.dataFile || `data/${folder}/${safeId}.json`;
            }
            return out;
        });
    downloadJSONFile('catalog.json', merged);
    showToast('📦 已导出最新 catalog.json');
}

async function exportPaperShardJSON(pid) {
    const p = getAllMergedPapers().find(x => x.id === pid);
    if (!p) return;
    const qs = await GKTStore.loadPaperQuestions(pid, {
        catalog: appCatalog, customPapers, paperOverrides, questionPatches, includeDeleted: false
    });
    const safeSlug = pid.replace(/[^a-zA-Z0-9_-]/g, '_');
    const folder = p.domain === 'police' ? 'police' : (p.domain === 'shenlun' ? 'shenlun' : 'xingce');
    const dataFile = p.dataFile || `data/${folder}/${safeSlug}.json`;
    const shard = {
        id: safeSlug,
        name: p.name,
        domain: p.domain,
        module: p.module || '综合',
        paperType: p.paperType || 'mock',
        examKind: inferPaperExamKind(p),
        teacherId: p.teacherId || null,
        region: p.region || '全国',
        year: p.year || null,
        paperLevel: p.paperLevel || '',
        total: qs.length,
        questions: qs
    };
    downloadJSONFile(`${safeSlug}.json`, shard);

    const snippet = {
        id: safeSlug, name: p.name, domain: p.domain, module: p.module || '综合',
        paperType: shard.paperType, examKind: shard.examKind, teacherId: shard.teacherId,
        region: shard.region, year: shard.year, paperLevel: shard.paperLevel,
        total: qs.length, dataFile
    };
    const box = document.getElementById('mgr-snippet-box');
    const code = document.getElementById('mgr-snippet-code');
    if (box && code) {
        code.textContent = JSON.stringify(snippet, null, 2);
        box.style.display = 'block';
        box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    showToast(`📦 已导出分片 ${safeSlug}.json`);
}

function copyManageSnippet(btn) {
    const txt = document.getElementById('mgr-snippet-code')?.textContent || '';
    if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
    if (btn) {
        const old = btn.innerText;
        btn.innerText = '✓ 已复制';
        setTimeout(() => { btn.innerText = old; }, 1400);
    }
}

// ========================================================
// 4. Tab 2: 单卷题目管理（轻量单题补丁 questionPatches + 软删除不重排题号 + 多版本答案）
// ========================================================
function syncQuestionPaperSelector() {
    const sel = document.getElementById('q-paper-select');
    if (!sel) return;
    const papers = getAllMergedPapers();
    sel.innerHTML = `<option value="">-- 请选择要管理题目的试卷 --</option>` +
        papers.map(p => `<option value="${escapeHtml(p.id)}" ${selectedQuestionPaperId === p.id ? 'selected' : ''}>[${p._isCustom ? '自导入' : '内置'}] ${escapeHtml(p.name)} (${p.total || 0}题)</option>`).join('');
}

function openPaperQuestionsManager(pid) {
    selectedQuestionPaperId = pid;
    switchManageTab('questions');
}

async function onSelectQuestionPaper(pid) {
    selectedQuestionPaperId = pid;
    closeQuestionEditor();
    await loadAndRenderQuestionsForPaper(pid);
}

async function loadAndRenderQuestionsForPaper(pid) {
    const listEl = document.getElementById('mgr-questions-list');
    if (!pid) {
        if (listEl) listEl.innerHTML = `<div class="pm-empty-tip">请在上方选择一套试卷</div>`;
        return;
    }
    if (listEl) listEl.innerHTML = `<div class="pm-empty-tip">正在加载试卷题目...</div>`;
    const qs = await GKTStore.loadPaperQuestions(pid, {
        catalog: appCatalog, customPapers, paperOverrides, questionPatches, includeDeleted: true
    });
    currentEditingQuestions = qs.map(q => ({ ...q }));

    const resetBtn = document.getElementById('btn-reset-paper-qs');
    if (resetBtn) {
        const hasAnyPatch = !customPapers[pid] && (
            (paperOverrides[pid] && Array.isArray(paperOverrides[pid].questions)) ||
            currentEditingQuestions.some(q => !!q._hasPatch)
        );
        resetBtn.style.display = hasAnyPatch ? 'inline-flex' : 'none';
    }
    renderQuestionsManagerList();
}

function renderQuestionsManagerList() {
    const listEl = document.getElementById('mgr-questions-list');
    const sumEl = document.getElementById('mgr-q-summary');
    if (!listEl) return;
    const kw = (document.getElementById('q-search-input')?.value || '').trim().toLowerCase();

    const activeCount = currentEditingQuestions.filter(q => !q._deleted && !q.deleted).length;
    const matched = currentEditingQuestions
        .map((q, idx) => ({ q, idx }))
        .filter(({ q, idx }) => {
            if (!kw) return true;
            const sn = String(q.serialNumber || (idx + 1));
            const hay = `${sn} ${q.id || ''} ${q.stem || q.question || ''} ${q.module || ''} ${q.subModule || ''}`.toLowerCase();
            return hay.includes(kw);
        });

    if (sumEl) {
        sumEl.innerText = `共 ${currentEditingQuestions.length} 条记录（有效 ${activeCount} 题），当前匹配 ${matched.length} 条`;
    }

    if (matched.length === 0) {
        listEl.innerHTML = `<div class="pm-empty-tip">暂无匹配题目</div>`;
        return;
    }

    listEl.innerHTML = matched.slice(0, 200).map(({ q, idx }) => {
        const sn = q.serialNumber || (idx + 1);
        const stemText = (q.stem || q.question || '').replace(/\s+/g, ' ').slice(0, 140);
        const ans = Array.isArray(q.answer) ? q.answer.join('') : (q.answer || '');
        const isDel = !!(q._deleted || q.deleted);
        const ansVerCount = Array.isArray(q.answers) ? q.answers.length : 0;
        return `
        <div class="mgr-q-row" style="${isDel ? 'opacity:0.55; background:#f8fafc; border-style:dashed;' : ''}">
            <div class="mgr-q-head">
                <div style="min-width:0; flex:1;">
                    <div class="pm-item-badges">
                        <span class="pm-badge blue">第 ${sn} 题</span>
                        ${isDel ? `<span class="pm-badge" style="background:#fee2e2; color:#dc2626;">已软删除（保留原题号防错位）</span>` : ''}
                        ${q._hasPatch ? `<span class="pm-badge amber">单题补丁</span>` : ''}
                        ${q.module ? `<span class="pm-badge">${escapeHtml(q.module)}</span>` : ''}
                        ${q.subModule ? `<span class="pm-badge">${escapeHtml(q.subModule)}</span>` : ''}
                        ${q.year ? `<span class="pm-badge">${q.year}年</span>` : ''}
                        ${ans ? `<span class="pm-badge green">答案：${escapeHtml(ans)}</span>` : ''}
                        ${ansVerCount > 0 ? `<span class="pm-badge blue">📑 ${ansVerCount}版答案</span>` : ''}
                    </div>
                    <div class="mgr-q-stem">${escapeHtml(stemText)}</div>
                </div>
                <div class="pm-item-actions">
                    <button type="button" class="btn btn-sm" onclick="openEditQuestionEditor(${idx})">编辑</button>
                    <button type="button" class="btn btn-sm" style="color:${isDel ? '#16a34a' : '#dc2626'};" onclick="toggleSoftDeleteQuestion(${idx})">
                        ${isDel ? '恢复' : '删除'}
                    </button>
                </div>
            </div>
        </div>`;
    }).join('');
    if (typeof GKTUI !== 'undefined' && typeof GKTUI.renderMath === 'function') {
        GKTUI.renderMath(listEl);
    }
}

// 多版本答案编辑器渲染与操作
function renderQeAnswerVersions() {
    const box = document.getElementById('qe-answers-list');
    if (!box) return;
    if (!qeAnswerVersions.length) {
        box.innerHTML = `<div style="font-size:12px; color:#94a3b8;">暂未配置多版本答案（默认将上方“深度解析”作为官方/机构版展示）。</div>`;
        return;
    }
    box.innerHTML = qeAnswerVersions.map((v, i) => `
        <div style="padding:10px; border:1px solid #cbd5e1; border-radius:8px; background:#f8fafc;">
            <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:6px;">
                <select class="mgr-select" style="padding:4px 8px; font-size:12px;" onchange="updateQeAnswerField(${i}, 'sourceType', this.value)">
                    <option value="official" ${v.sourceType === 'official' ? 'selected' : ''}>🏢 官方/机构</option>
                    <option value="ai" ${v.sourceType === 'ai' ? 'selected' : ''}>🤖 AI 生成（必填模型名）</option>
                    <option value="user" ${v.sourceType === 'user' ? 'selected' : ''}>👤 个人版</option>
                </select>
                <input type="text" class="mgr-input" style="padding:4px 8px; font-size:12px; width:170px; display:${v.sourceType === 'ai' ? 'inline-block' : 'none'};"
                    placeholder="必填：如 DeepSeek-R1 / Gemini 2.5" value="${escapeHtml(v.modelName || '')}"
                    oninput="updateQeAnswerField(${i}, 'modelName', this.value)">
                <input type="text" class="mgr-input" style="padding:4px 8px; font-size:12px; width:140px;"
                    placeholder="作者/来源备注" value="${escapeHtml(v.author || '')}"
                    oninput="updateQeAnswerField(${i}, 'author', this.value)">
                <button type="button" class="btn btn-sm" style="margin-left:auto; color:#dc2626; padding:2px 8px;" onclick="removeQeAnswerVersion(${i})">删除</button>
            </div>
            <textarea class="mgr-textarea" rows="3" placeholder="请输入该版本的答案或深度解析..." oninput="updateQeAnswerField(${i}, 'content', this.value)">${escapeHtml(v.content || '')}</textarea>
        </div>
    `).join('');
}

function addQuestionAnswerVersionRow() {
    qeAnswerVersions.push({
        id: 'ans_' + Date.now() + '_' + qeAnswerVersions.length,
        sourceType: 'ai',
        modelName: '',
        author: '',
        createdAt: new Date().toISOString().slice(0, 10),
        content: ''
    });
    renderQeAnswerVersions();
}

function updateQeAnswerField(idx, field, val) {
    if (!qeAnswerVersions[idx]) return;
    qeAnswerVersions[idx][field] = val;
    if (field === 'sourceType') renderQeAnswerVersions();
}

function removeQeAnswerVersion(idx) {
    qeAnswerVersions.splice(idx, 1);
    renderQeAnswerVersions();
}

function openAddQuestionEditor() {
    if (!selectedQuestionPaperId) { alert('请先选择一套试卷！'); return; }
    if (!customPapers[selectedQuestionPaperId]) {
        alert('内置试卷请使用「编辑」对单题打轻量补丁；如需新增新题，请使用「📥 导入与备份」创建自定义试卷或追加到自定义试卷。');
        return;
    }
    const p = getAllMergedPapers().find(x => x.id === selectedQuestionPaperId);
    document.getElementById('qe-index').value = '-1';
    document.getElementById('mgr-q-editor-title').innerText = '➕ 手动新增单题';
    document.getElementById('qe-module').value = (p && p.module && p.module !== '综合') ? p.module : '';
    document.getElementById('qe-submodule').value = '';
    document.getElementById('qe-year').value = (p && p.year) ? p.year : new Date().getFullYear();
    document.getElementById('qe-answer').value = 'A';
    document.getElementById('qe-ismulti').checked = false;
    document.getElementById('qe-stem').value = '';
    ['A', 'B', 'C', 'D'].forEach(k => { document.getElementById('qe-opt-' + k).value = ''; });
    document.getElementById('qe-analysis').value = '';
    qeAnswerVersions = [];
    renderQeAnswerVersions();
    document.getElementById('mgr-q-editor-box').style.display = 'block';
    document.getElementById('mgr-q-editor-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function openEditQuestionEditor(idx) {
    const q = currentEditingQuestions[idx];
    if (!q) return;
    document.getElementById('qe-index').value = String(idx);
    document.getElementById('mgr-q-editor-title').innerText = `✏️ 编辑第 ${q.serialNumber || (idx + 1)} 题`;
    document.getElementById('qe-module').value = q.module || '';
    document.getElementById('qe-submodule').value = q.subModule || '';
    document.getElementById('qe-year').value = q.year || '';
    document.getElementById('qe-answer').value = Array.isArray(q.answer) ? q.answer.join('') : (q.answer || '');
    document.getElementById('qe-ismulti').checked = !!q.is_multi;
    document.getElementById('qe-stem').value = q.stem || q.question || '';
    const opts = q.options || [];
    ['A', 'B', 'C', 'D'].forEach(k => {
        const found = opts.find(o => (o.key || o.option || o.label) === k);
        document.getElementById('qe-opt-' + k).value = found ? (found.text ?? found.content ?? '') : '';
    });
    document.getElementById('qe-analysis').value = q.analysis || q.explanation || '';
    qeAnswerVersions = Array.isArray(q.answers) ? q.answers.map(v => ({ ...v })) : [];
    renderQeAnswerVersions();
    document.getElementById('mgr-q-editor-box').style.display = 'block';
    document.getElementById('mgr-q-editor-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function closeQuestionEditor() {
    const box = document.getElementById('mgr-q-editor-box');
    if (box) box.style.display = 'none';
}

function saveQuestionEditor() {
    const pid = selectedQuestionPaperId;
    if (!pid) return;
    const idx = parseInt(document.getElementById('qe-index').value, 10);
    const stem = (document.getElementById('qe-stem').value || '').trim();
    if (!stem) { alert('题干不能为空！'); return; }

    // 校验多版本答案：选择 AI 来源时强制校验填写模型名
    for (let i = 0; i < qeAnswerVersions.length; i++) {
        const v = qeAnswerVersions[i];
        if (v.sourceType === 'ai' && !(v.modelName || '').trim()) {
            alert(`第 ${i + 1} 个答案版本选择了「AI 生成」，请务必填写 AI 模型名称（如 DeepSeek-R1 / Gemini 2.5 Pro）！`);
            return;
        }
    }
    const cleanAnswers = qeAnswerVersions
        .filter(v => (v.content || '').trim() !== '')
        .map(v => ({ ...v, modelName: (v.modelName || '').trim(), author: (v.author || '').trim(), content: v.content.trim() }));

    const ans = (document.getElementById('qe-answer').value || '').trim().toUpperCase();
    const isMulti = document.getElementById('qe-ismulti').checked || ans.length > 1;
    const opts = ['A', 'B', 'C', 'D'].map(k => ({
        key: k,
        text: (document.getElementById('qe-opt-' + k).value || '').trim()
    })).filter(o => o.text !== '');

    const mod = (document.getElementById('qe-module').value || '').trim();
    const subMod = (document.getElementById('qe-submodule').value || '').trim();
    const yVal = document.getElementById('qe-year').value;
    const year = yVal ? Number(yVal) : null;
    const analysis = (document.getElementById('qe-analysis').value || '').trim();

    if (customPapers[pid]) {
        // 自定义试卷直接更新原数组，保持原题号不重排
        const cp = customPapers[pid];
        if (!Array.isArray(cp.questions)) cp.questions = [];
        if (idx >= 0 && cp.questions[idx]) {
            const target = cp.questions[idx];
            Object.assign(target, {
                stem, options: opts.length ? opts : target.options, answer: ans,
                is_multi: isMulti, type_label: isMulti ? '多选题' : '单选题',
                module: mod || target.module || '综合', subModule: subMod,
                year: year ?? target.year, analysis
            });
            if (cleanAnswers.length > 0) target.answers = cleanAnswers;
            else delete target.answers;
            currentEditingQuestions[idx] = { ...target };
        } else {
            const maxSn = cp.questions.reduce((m, x) => Math.max(m, Number(x.serialNumber) || 0), 0);
            const newQ = {
                id: `${pid}_q_${Date.now()}`,
                paperId: pid,
                serialNumber: maxSn + 1,
                domain: cp.domain || 'xingce',
                module: mod || cp.module || '综合',
                subModule: subMod,
                year: year || cp.year || null,
                stem, options: opts, answer: ans, is_multi: isMulti,
                type_label: isMulti ? '多选题' : '单选题', analysis,
                ...(cleanAnswers.length > 0 ? { answers: cleanAnswers } : {})
            };
            cp.questions.push(newQ);
            currentEditingQuestions.push({ ...newQ });
        }
        cp.total = cp.questions.filter(q => !q._deleted && !q.deleted).length;
    } else {
        // 内置试卷：绝不整卷拷贝，仅写入轻量单题补丁 questionPatches[patchKey]
        const origQ = currentEditingQuestions[idx];
        if (!origQ) return;
        const patchKey = getQuestionPatchKey(origQ, pid);
        const patch = {
            ...(questionPatches[patchKey] || {}),
            stem,
            answer: ans,
            is_multi: isMulti,
            type_label: isMulti ? '多选题' : '单选题',
            analysis,
            updatedAt: Date.now()
        };
        if (opts.length > 0) patch.options = opts;
        if (mod) patch.module = mod;
        if (subMod !== undefined) patch.subModule = subMod;
        if (year !== null) patch.year = year;
        if (cleanAnswers.length > 0) patch.answers = cleanAnswers;
        else delete patch.answers;

        questionPatches[patchKey] = patch;
        currentEditingQuestions[idx] = applyQuestionPatch(origQ, questionPatches, pid);
    }

    persistManageState();
    closeQuestionEditor();
    renderQuestionsManagerList();
    showToast(customPapers[pid] ? '✓ 自定义题目已保存' : '✓ 已写入轻量单题补丁（零整卷拷贝）');
}

// 软删除 / 恢复单题：绝不重排 serialNumber，防止历史 userAnswers / flaggedQuestions / questionNotes 错位
function toggleSoftDeleteQuestion(idx) {
    const pid = selectedQuestionPaperId;
    const q = currentEditingQuestions[idx];
    if (!pid || !q) return;
    const nextDeleted = !(q._deleted || q.deleted);
    if (nextDeleted && !confirm(`确定隐藏/软删除第 ${q.serialNumber || (idx + 1)} 题吗？（保留原题号，防止其他题作答进度错位）`)) return;

    if (customPapers[pid] && customPapers[pid].questions && customPapers[pid].questions[idx]) {
        customPapers[pid].questions[idx]._deleted = nextDeleted;
        customPapers[pid].questions[idx].deleted = nextDeleted;
        customPapers[pid].total = customPapers[pid].questions.filter(x => !x._deleted && !x.deleted).length;
        currentEditingQuestions[idx]._deleted = nextDeleted;
        currentEditingQuestions[idx].deleted = nextDeleted;
    } else {
        const patchKey = getQuestionPatchKey(q, pid);
        questionPatches[patchKey] = {
            ...(questionPatches[patchKey] || {}),
            deleted: nextDeleted,
            _deleted: nextDeleted,
            updatedAt: Date.now()
        };
        currentEditingQuestions[idx] = applyQuestionPatch(q, questionPatches, pid);
        currentEditingQuestions[idx]._deleted = nextDeleted;
        currentEditingQuestions[idx].deleted = nextDeleted;
    }

    persistManageState();
    renderQuestionsManagerList();
    showToast(nextDeleted ? '🗑️ 已软删除（原题号已保留）' : '↺ 已恢复该题');
}

async function resetCurrentPaperQuestionsOverride() {
    const pid = selectedQuestionPaperId;
    if (!pid) return;
    if (!confirm('确定清除该内置试卷的所有单题补丁与历史题目覆写，恢复原始内置题目吗？')) return;
    if (paperOverrides[pid]) {
        delete paperOverrides[pid].questions;
        if (Object.keys(paperOverrides[pid]).filter(k => k !== 'updatedAt').length === 0) {
            delete paperOverrides[pid];
        }
    }
    currentEditingQuestions.forEach(q => {
        const k1 = getQuestionPatchKey(q, pid);
        const k2 = `${pid}_${q.serialNumber}`;
        delete questionPatches[k1];
        delete questionPatches[k2];
    });
    delete GKTStore._shardCache[pid];
    persistManageState();
    await loadAndRenderQuestionsForPaper(pid);
    showToast('↺ 已恢复内置原始题目');
}

function handleQuickAppendQuestionsFile(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file || !selectedQuestionPaperId) return;
    if (!customPapers[selectedQuestionPaperId]) {
        alert('内置试卷为静态分片，建议先在「📥 导入与备份」中新建自定义试卷或追加到已有自定义试卷！');
        return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            const parsed = cleanAndParseAiJson(e.target.result);
            const arr = Array.isArray(parsed) ? parsed : (parsed.questions || parsed.data || []);
            if (!arr.length) { alert('未在 JSON 中找到题目数组'); return; }
            appendQuestionsToCustomPaper(selectedQuestionPaperId, arr);
            loadAndRenderQuestionsForPaper(selectedQuestionPaperId);
        } catch (err) {
            alert('JSON 解析失败：' + err.message);
        }
    };
    reader.readAsText(file);
}

// ========================================================
// 5. Tab 3: 机构与名师管理
// ========================================================
function setManageOrgKind(kind) {
    orgFormKind = (kind === 'teacher') ? 'teacher' : 'org';
    document.getElementById('mgr-kind-org')?.classList.toggle('active', orgFormKind === 'org');
    document.getElementById('mgr-kind-teacher')?.classList.toggle('active', orgFormKind === 'teacher');
}

function syncManageOrgModules() {
    const dom = document.getElementById('mgr-org-domain')?.value || 'xingce';
    const sel = document.getElementById('mgr-org-module');
    if (!sel) return;
    const prev = sel.value;
    const mods = getTaxonomyModules(dom);
    sel.innerHTML = `<option value="">综合 / 全部模块</option>` +
        mods.map(m => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`).join('');
    if (prev && mods.some(m => m.name === prev)) sel.value = prev;
}

function resetManageOrgForm() {
    const nEl = document.getElementById('mgr-org-name');
    const dEl = document.getElementById('mgr-org-desc');
    if (nEl) nEl.value = '';
    if (dEl) dEl.value = '';
    setManageOrgKind('org');
}

// 机构与名师改为「当前行内原地编辑」，不再塞回顶部表单
function toggleEditManageOrg(id) {
    editingOrgId = (editingOrgId === id) ? null : id;
    renderManageOrgsList();
}

function syncInlineOrgModules(id) {
    const dom = document.getElementById('eo-domain-' + id)?.value || 'xingce';
    const sel = document.getElementById('eo-module-' + id);
    if (!sel) return;
    sel.innerHTML = `<option value="">综合 / 全部模块</option>` +
        getTaxonomyModules(dom).map(m => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`).join('');
}

function saveInlineManageOrg(id) {
    const ct = customTeachers.find(t => t.id === id);
    if (!ct) return;
    const name = (document.getElementById('eo-name-' + id)?.value || '').trim();
    if (!name) { alert('名称不能为空'); return; }
    const kind = document.getElementById('eo-kind-' + id)?.value === 'org' ? 'org' : 'teacher';
    const domain = document.getElementById('eo-domain-' + id)?.value || 'xingce';
    const mod = document.getElementById('eo-module-' + id)?.value || '';
    const desc = (document.getElementById('eo-desc-' + id)?.value || '').trim();

    Object.assign(ct, { name, kind, domain, module: mod, desc: desc || `${name} 题库`, updatedAt: Date.now() });
    editingOrgId = null;
    persistManageState();
    renderManageOrgsList();
    showToast('已更新机构 / 名师档案');
}

function saveManageOrg() {
    const name = document.getElementById('mgr-org-name').value.trim();
    const domain = document.getElementById('mgr-org-domain').value || 'xingce';
    const mod = document.getElementById('mgr-org-module').value || '';
    const desc = document.getElementById('mgr-org-desc').value.trim();
    if (!name) { alert('请填写机构或名师名称！'); return; }

    customTeachers.push({
        id: 'teacher_custom_' + Date.now(),
        name, kind: orgFormKind, domain, module: mod,
        desc: desc || `${name} 题库`, paperIds: [], updatedAt: Date.now()
    });
    resetManageOrgForm();
    persistManageState();
    renderManageOrgsList();
    showToast('已新增机构 / 名师档案');
}

function deleteManageOrg(id) {
    const ct = customTeachers.find(t => t.id === id);
    if (!ct) return;
    if (!confirm(`确定删除档案「${ct.name}」吗？关联试卷将自动解绑并保留题目。`)) return;
    customTeachers = customTeachers.filter(t => t.id !== id);
    Object.values(customPapers).forEach(cp => { if (cp.teacherId === id) cp.teacherId = null; });
    Object.values(paperOverrides).forEach(ov => { if (ov.teacherId === id) ov.teacherId = null; });
    if (editingOrgId === id) editingOrgId = null;
    persistManageState(true, { deletedTeacherIds: { [id]: Date.now() } });
    renderManageOrgsList();
    showToast('已删除档案并解绑关联试卷');
}

function renderManageOrgsList() {
    const box = document.getElementById('mgr-orgs-list');
    if (!box) return;
    const allPapersMap = {};
    getAllMergedPapers().forEach(p => { allPapersMap[p.id] = p; });
    const list = getMergedTeachers();

    box.innerHTML = list.map(t => {
        const dMeta = DOMAIN_META[t.domain] || DOMAIN_META.xingce;
        const linked = (t.paperIds || []).map(pid => allPapersMap[pid]).filter(Boolean);
        const isEditing = editingOrgId === t.id && !t._isBuiltin;
        let editHtml = '';

        if (isEditing) {
            const mods = getTaxonomyModules(t.domain || 'xingce');
            editHtml = `
            <div class="pm-edit-box">
                <div class="pm-form-grid-3" style="margin-bottom:8px;">
                    <div class="teacher-form-group" style="margin-bottom:0;">
                        <label>类型</label>
                        <select id="eo-kind-${escapeHtml(t.id)}">
                            <option value="org" ${t.kind === 'org' ? 'selected' : ''}>机构</option>
                            <option value="teacher" ${t.kind !== 'org' ? 'selected' : ''}>名师</option>
                        </select>
                    </div>
                    <div class="teacher-form-group" style="margin-bottom:0;">
                        <label>名称</label>
                        <input type="text" id="eo-name-${escapeHtml(t.id)}" value="${escapeHtml(t.name || '')}">
                    </div>
                    <div class="teacher-form-group" style="margin-bottom:0;">
                        <label>主攻学科</label>
                        <select id="eo-domain-${escapeHtml(t.id)}" onchange="syncInlineOrgModules('${escapeHtml(t.id)}')">
                            <option value="xingce" ${t.domain === 'xingce' ? 'selected' : ''}>行测</option>
                            <option value="police" ${t.domain === 'police' ? 'selected' : ''}>公安</option>
                            <option value="shenlun" ${t.domain === 'shenlun' ? 'selected' : ''}>申论</option>
                        </select>
                    </div>
                </div>
                <div class="pm-form-grid-2" style="margin-bottom:10px;">
                    <div class="teacher-form-group" style="margin-bottom:0;">
                        <label>一级模块</label>
                        <select id="eo-module-${escapeHtml(t.id)}">
                            <option value="">综合 / 全部模块</option>
                            ${mods.map(m => `<option value="${escapeHtml(m.name)}" ${t.module === m.name ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('')}
                        </select>
                    </div>
                    <div class="teacher-form-group" style="margin-bottom:0;">
                        <label>简介</label>
                        <input type="text" id="eo-desc-${escapeHtml(t.id)}" value="${escapeHtml(t.desc || '')}">
                    </div>
                </div>
                <div style="display:flex; justify-content:flex-end; gap:8px;">
                    <button type="button" class="btn btn-sm" onclick="toggleEditManageOrg(null)">取消</button>
                    <button type="button" class="btn btn-sm btn-primary" onclick="saveInlineManageOrg('${escapeHtml(t.id)}')">保存修改</button>
                </div>
            </div>`;
        }

        return `
        <div class="mgr-paper-row ${isEditing ? 'is-editing' : ''}">
            <div class="pm-item-top">
                <div style="min-width:0; flex:1;">
                    <div class="pm-item-title">${escapeHtml(t.name)}</div>
                    <div class="pm-item-badges">
                        <span class="pm-badge ${t.kind === 'org' ? 'blue' : 'amber'}">${t.kind === 'org' ? '机构' : '名师'}</span>
                        <span class="pm-badge">${dMeta.shortName}</span>
                        ${t.module ? `<span class="pm-badge">${escapeHtml(t.module)}</span>` : ''}
                        <span class="pm-badge green">关联 ${linked.length} 套卷</span>
                    </div>
                    ${t.desc ? `<div style="font-size:12px; color:#64748b; margin-top:5px;">${escapeHtml(t.desc)}</div>` : ''}
                    ${linked.length > 0 ? `<div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;">
                        ${linked.map(lp => `<a href="practice.html?paper=${encodeURIComponent(lp.id)}" class="pm-badge blue" style="text-decoration:none;">${escapeHtml(lp.name)}</a>`).join('')}
                    </div>` : ''}
                </div>
                <div class="pm-item-actions">
                    ${!t._isBuiltin ? `
                        <button type="button" class="btn btn-sm" onclick="toggleEditManageOrg('${escapeHtml(t.id)}')">${isEditing ? '收起' : '编辑'}</button>
                        <button type="button" class="btn btn-sm" style="color:#dc2626;" onclick="deleteManageOrg('${escapeHtml(t.id)}')">删除</button>
                    ` : ''}
                </div>
            </div>
            ${editHtml}
        </div>`;
    }).join('');
}

// ========================================================
// 6. Tab 4: 🤖 AI 制卷 Prompt + 剪贴板容错直贴导入 + 文件导入与备份
// ========================================================
const AI_PAPER_PROMPT_TEMPLATE = `请你作为公考题库结构化助手，将我发送的题目文本严格转换为以下标准 JSON 格式（只输出合法 JSON，不要附带额外解释）：
{
  "name": "试卷名称（如：2027粉笔浙江行测模考第1季）",
  "domain": "xingce | police | shenlun",
  "module": "综合",
  "examKind": "真题 | 模拟 | 专题",
  "region": "浙江",
  "year": 2027,
  "paperLevel": "C卷",
  "questions": [
    {
      "serialNumber": 1,
      "domain": "xingce",
      "module": "一级模块（如：政治理论/常识判断/言语理解与表达/数量关系/判断推理/资料分析）",
      "subModule": "二级模块（可选，如无留空字符串）",
      "type_label": "单选题 | 多选题",
      "is_multi": false,
      "stem": "题干文本",
      "options": [
        { "key": "A", "text": "选项A内容" },
        { "key": "B", "text": "选项B内容" },
        { "key": "C", "text": "选项C内容" },
        { "key": "D", "text": "选项D内容" }
      ],
      "answer": "A",
      "analysis": "完整文字解析",
      "tableData": null
    }
  ]
}
注意：
1. 若为资料分析/情境题，可为同组题加 "material": { "passageId": "mat_1", "text": "材料全文", "images": [] }。
2. 若题干含表格，可将 tableData 写成 { "headers": ["列1","列2"], "rows": [["值1","值2"]] }。
3. 严禁省略题号、选项或解析。`;

function copyAiPaperPrompt(btn) {
    const promptText = GKTStore.getAiPaperPrompt();
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(promptText).catch(() => {});
    }
    if (btn) {
        const old = btn.innerText;
        btn.innerText = 'Prompt 已复制';
        setTimeout(() => { btn.innerText = old; }, 1600);
    }
    showToast('标准 AI 制卷 Prompt 已复制到剪贴板');
}

// 容错 JSON 清洗器：剥离 ```json 代码块、移除尾部多余逗号、自动兼容对象格式选项 {"A":"..."}
function cleanAndParseAiJson(rawText) {
    let s = String(rawText || '').trim();
    // 1. 剥离 Markdown 代码块标记
    const fenceMatch = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch) s = fenceMatch[1].trim();
    // 2. 截取首个 { 或 [ 到末尾 } 或 ]
    const firstBrace = s.search(/[\{\[]/);
    if (firstBrace > 0) s = s.slice(firstBrace);
    const lastBrace = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
    if (lastBrace >= 0) s = s.slice(0, lastBrace + 1);
    // 3. 移除对象/数组结尾多余逗号
    s = s.replace(/,\s*([\}\]])/g, '$1');
    const parsed = JSON.parse(s);

    // 4. 兼容选项格式 {"A":"...", "B":"..."} -> [{"key":"A","text":"..."}]
    const normalizeOpts = (q) => {
        if (!q || typeof q !== 'object') return q;
        if (q.options && !Array.isArray(q.options) && typeof q.options === 'object') {
            q.options = Object.keys(q.options).map(k => ({
                key: String(k).trim().toUpperCase(),
                text: String(q.options[k] ?? '')
            }));
        } else if (Array.isArray(q.options)) {
            q.options = q.options.map((o, idx) => {
                if (typeof o === 'string') {
                    const m = o.match(/^([A-H])[\.、\s]+([\s\S]*)$/);
                    return m ? { key: m[1], text: m[2].trim() } : { key: String.fromCharCode(65 + idx), text: o };
                }
                return {
                    ...o,
                    key: o.key || o.option || o.label || String.fromCharCode(65 + idx),
                    text: o.text !== undefined ? o.text : (o.content || '')
                };
            });
        }
        return q;
    };

    if (Array.isArray(parsed)) return parsed.map(normalizeOpts);
    if (parsed && Array.isArray(parsed.questions)) parsed.questions = parsed.questions.map(normalizeOpts);
    if (parsed && Array.isArray(parsed.data)) parsed.data = parsed.data.map(normalizeOpts);
    return parsed;
}

function handleAiClipboardImport() {
    const raw = (document.getElementById('mgr-ai-paste-input')?.value || '').trim();
    if (!raw) { alert('请先粘贴 AI 生成的 JSON 内容！'); return; }
    try {
        const imported = cleanAndParseAiJson(raw);
        processImportedPaperPayload(imported, 'AI导入试卷_' + new Date().toISOString().slice(5, 10));
        document.getElementById('mgr-ai-paste-input').value = '';
    } catch (err) {
        alert('清洗解析失败，请检查 JSON 结构是否完整：' + err.message);
    }
}

function setManageImportMode(mode) {
    importMode = (mode === 'append') ? 'append' : 'new';
    document.getElementById('mgr-imp-mode-new')?.classList.toggle('active', importMode === 'new');
    document.getElementById('mgr-imp-mode-append')?.classList.toggle('active', importMode === 'append');
    document.getElementById('mgr-imp-new-box').style.display = importMode === 'new' ? 'block' : 'none';
    document.getElementById('mgr-imp-append-box').style.display = importMode === 'append' ? 'block' : 'none';
    document.getElementById('mgr-dz-title').innerText = importMode === 'append'
        ? '点击或拖拽 JSON 文件追加题目到所选自定义试卷'
        : '点击或拖拽试卷 JSON 文件至此导入';
    if (importMode === 'append') syncManageAppendSelect();
}

function syncManageImportOptions() {
    const dom = document.getElementById('mgr-imp-domain')?.value || 'xingce';
    const modSel = document.getElementById('mgr-imp-module');
    const orgSel = document.getElementById('mgr-imp-org');
    if (modSel) {
        modSel.innerHTML = `<option value="">自动识别 / 综合</option>` +
            getTaxonomyModules(dom).map(m => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`).join('');
    }
    if (orgSel) {
        orgSel.innerHTML = `<option value="">不归属机构/名师（作为普通题库）</option>` +
            getMergedTeachers(dom).map(t => `<option value="${escapeHtml(t.id)}">${getOrgIcon(t)} ${escapeHtml(t.name)}</option>`).join('');
    }
}

function syncManageAppendSelect() {
    const sel = document.getElementById('mgr-imp-append-select');
    if (!sel) return;
    const customs = Object.values(customPapers || {});
    if (customs.length === 0) {
        sel.innerHTML = `<option value="">暂无自定义试卷（请先使用“新建自定义试卷”）</option>`;
        return;
    }
    sel.innerHTML = customs.map(p =>
        `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}（当前 ${(p.questions || []).filter(q => !q._deleted && !q.deleted).length} 题）</option>`
    ).join('');
}

function appendQuestionsToCustomPaper(targetId, questions) {
    const cp = customPapers[targetId];
    if (!cp) { alert('目标自定义试卷不存在！'); return; }
    if (!Array.isArray(cp.questions)) cp.questions = [];
    let maxSn = cp.questions.reduce((m, q) => Math.max(m, Number(q.serialNumber) || 0), 0);
    questions.forEach((q, idx) => {
        maxSn++;
        const item = {
            ...q,
            id: q.id || `${targetId}_imp_${Date.now()}_${idx}`,
            paperId: targetId,
            serialNumber: maxSn,
            domain: q.domain || cp.domain || 'xingce',
            module: q.module || cp.module || '综合',
            region: q.region || cp.region || null,
            year: q.year || cp.year || null
        };
        if (typeof GKTStore !== 'undefined' && GKTStore.autoClassifyQuestion) {
            GKTStore.autoClassifyQuestion(item);
        }
        cp.questions.push(item);
    });
    cp.total = cp.questions.filter(q => !q._deleted && !q.deleted).length;
    persistManageState();
    showToast(`➕ 已追加 ${questions.length} 题至「${cp.name}」（共 ${cp.total} 题）`);
}

function processImportedPaperPayload(imported, fallbackName) {
    const questions = Array.isArray(imported) ? imported : (imported.questions || imported.data || []);
    if (!questions.length) { alert('未找到有效题目数组！'); return; }

    if (importMode === 'append') {
        const targetId = document.getElementById('mgr-imp-append-select')?.value;
        if (!targetId || !customPapers[targetId]) {
            alert('请先选择有效的目标自定义试卷！');
            return;
        }
        appendQuestionsToCustomPaper(targetId, questions);
        switchManageTab('papers');
        return;
    }

    const domain = document.getElementById('mgr-imp-domain').value || imported.domain || 'xingce';
    const mod = document.getElementById('mgr-imp-module').value || imported.module || '综合';
    const examKind = document.getElementById('mgr-imp-kind').value || imported.examKind || '模拟';
    const region = document.getElementById('mgr-imp-region').value || imported.region || '全国';
    const year = Number(document.getElementById('mgr-imp-year').value) || imported.year || new Date().getFullYear();
    const paperLevel = document.getElementById('mgr-imp-level').value || imported.paperLevel || '';
    const teacherId = document.getElementById('mgr-imp-org').value || imported.teacherId || null;
    const paperType = examKind === '真题' ? 'real' : (examKind === '模拟' ? 'mock' : 'teacher');
    const newId = 'custom_paper_' + Date.now();
    const newName = imported.name || fallbackName;

    const normQs = questions.map((q, i) => {
        const item = {
            ...q,
            id: q.id || `${newId}_${i + 1}`,
            paperId: newId,
            serialNumber: Number(q.serialNumber) || (i + 1),
            domain,
            module: q.module || mod,
            examKind,
            paperType,
            region: q.region || region,
            year: q.year || year,
            paperLevel: q.paperLevel || paperLevel,
            teacherId
        };
        if (typeof GKTStore !== 'undefined' && GKTStore.autoClassifyQuestion) {
            GKTStore.autoClassifyQuestion(item);
        }
        return item;
    });

    customPapers[newId] = {
        id: newId, name: newName, domain, module: mod, examKind, paperType,
        region, year, paperLevel, teacherId, total: normQs.length,
        questions: normQs, _loaded: true, _isCustom: true
    };

    if (teacherId) {
        const ct = customTeachers.find(t => t.id === teacherId);
        if (ct) {
            if (!Array.isArray(ct.paperIds)) ct.paperIds = [];
            if (!ct.paperIds.includes(newId)) ct.paperIds.push(newId);
            ct.updatedAt = Date.now();
        }
    }

    persistManageState();
    showToast(`🎉 已导入「${newName}」（${normQs.length} 题）`);
    switchManageTab('papers');
}

function handleManageImportFile(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            const imported = cleanAndParseAiJson(e.target.result);
            processImportedPaperPayload(imported, file.name.replace(/\.json$/i, ''));
        } catch (err) {
            alert('导入失败：' + err.message);
        }
    };
    reader.readAsText(file);
}

function exportAllCustomPapersJSON() {
    downloadJSONFile(`custom_papers_backup_${new Date().toISOString().slice(0, 10)}.json`, customPapers);
    showToast('📥 已导出全部自定义试卷');
}

function exportManageWrongsJSON() {
    downloadJSONFile(`global_wrongs_${new Date().toISOString().slice(0, 10)}.json`, GKTStore.readWrongsSnapshot());
    showToast('📥 已导出全局错题本');
}

// ========================================================
// 7. 启动入口
// ========================================================
async function initManagePage() {
    await GKTStore.initCustomPapersStorage();
    loadLocalState();
    const meta = await GKTStore.loadCoreMetadataFiles();
    appCatalog = meta.catalog;
    appTaxonomy = meta.taxonomy;
    appTeachers = meta.teachers;

    const dz = document.getElementById('mgr-drop-zone');
    if (dz) {
        dz.addEventListener('dragover', e => { e.preventDefault(); dz.style.borderColor = '#2563eb'; });
        dz.addEventListener('dragleave', () => { dz.style.borderColor = ''; });
        dz.addEventListener('drop', e => {
            e.preventDefault();
            dz.style.borderColor = '';
            if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                handleManageImportFile({ target: { files: e.dataTransfer.files, value: '' } });
            }
        });
    }

    renderStoragePill();
    updateTopCounts();

    const params = new URLSearchParams(window.location.search);
    const initialTab = params.get('tab') || 'papers';
    const targetPaper = params.get('paper') || '';
    if (targetPaper) selectedQuestionPaperId = targetPaper;
    switchManageTab(initialTab);
}

window.addEventListener('gkt-custom-papers-updated', () => {
    loadLocalState();
    renderStoragePill();
    updateTopCounts();
    if (typeof activeTab !== 'undefined' && activeTab === 'papers') {
        renderAllPapersList();
    }
});

// 跨标签页同步：当其他页面更新了自定义老师、覆写或自定义试卷时静默刷新本地状态
window.addEventListener('storage', (ev) => {
    if (!ev || !ev.key) return;
    if (ev.key === STORAGE_KEY_DATA || ev.key === STORAGE_KEY_PAPERS) {
        loadLocalState();
        renderStoragePill();
        updateTopCounts();
        if (typeof activeTab !== 'undefined') {
            if (activeTab === 'papers') renderAllPapersList();
            else if (activeTab === 'orgs') renderManageOrgsList();
        }
    }
});

document.addEventListener('DOMContentLoaded', initManagePage);
