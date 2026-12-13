// 公考通 · 首页大厅 (#home-hub-view)、双视图路由、刷题历史、收藏/笔记聚合与多维零卡顿筛选 (hub.js)
// DOMAIN_META / STORAGE_KEY_KB_MASTERED / getOrgIcon / inferPaperExamKind 由 js/store.js 提供

let activeAppView = 'home'; // 'home' | 'practice' | 'knowledge'
let activeHistoryKey = null;

let hubState = {
    domain: 'xingce',   // 默认首页展示行测（支持 xingce | police | shenlun）
    paperTab: '真题',    // '真题' | '模拟' | '专题'
    paperRegion: '全部', // 真题 Tab 地区筛选：'全部' | '浙江' | '国考' 等
    module: '',         // '' = 全部
    subModule: '',      // '' = 全部, '__empty__' = 其他
    paperType: 'all',   // 'all' | 'real' | 'mock' | 'teacher'
    teacherId: '',
    year: 'all',        // 'all' 或具体年份
    region: 'all',      // 'all' 或地区
    difficulty: 'all',  // 'all' | 'S' | 'A' | 'B' | 'C'
    hasTipOnly: false,
    tag: '',
    kvTab: 'all',
    kvSearch: ''
};

let currentFilteredPool = [];
let kbMasteredMap = {};

try {
    kbMasteredMap = JSON.parse(localStorage.getItem(STORAGE_KEY_KB_MASTERED) || '{}') || {};
} catch (e) {
    kbMasteredMap = {};
}

// ========================================================
// 1. 视图路由（首页大厅 <-> 沉浸式刷题页 <-> 知识/素材视图）
// ========================================================
function setAppView(view) {
    activeAppView = view;
    document.body.classList.remove('view-home', 'view-practice', 'view-knowledge');
    document.body.classList.add('view-' + view);
    if (view !== 'practice') {
        stopAllTimersAndCountdowns();
        stopTimer();
    }
}

async function returnToHomeHub() {
    // 返回首页前更新一次当前刷题历史进度
    if (activeAppView === 'practice') {
        updateActiveHistoryProgress();
    }
    setAppView('home');
    // 彻底清空刷题区 DOM，确保首页大厅零题目 DOM、零内存负担
    const qList = document.getElementById('questions-list');
    if (qList) qList.innerHTML = '';
    const pgBar = document.getElementById('questions-pagination-bar');
    if (pgBar) pgBar.innerHTML = '';
    updateDomainNavActiveUI();
    await renderHomeHubView();
    window.scrollTo({ top: 0, behavior: 'instant' });
}

function enterPracticeViewUI() {
    setAppView('practice');
    window.scrollTo({ top: 0, behavior: 'instant' });
}

async function openKnowledgeView(domainId = null) {
    if (domainId && DOMAIN_META[domainId]) {
        hubState.domain = domainId;
    }
    hubState.kvTab = hubState.domain === 'shenlun' ? 'sop' : 'all';
    hubState.kvSearch = '';
    const dMeta = DOMAIN_META[hubState.domain] || DOMAIN_META.xingce;
    const titleEl = document.getElementById('knowledge-view-title');
    if (titleEl) titleEl.innerText = `${dMeta.icon} ${dMeta.shortName} · ${dMeta.knowledgeLabel.replace(/^[^\u4e00-\u9fa5A-Za-z]+/, '')}`;
    setAppView('knowledge');
    await renderKnowledgeView();
    window.scrollTo({ top: 0, behavior: 'instant' });
}

// ========================================================
// 2. Taxonomy 与名师合并读取
// ========================================================
function getTaxonomyDomain(domainId) {
    if (!appTaxonomy || !Array.isArray(appTaxonomy.domains)) return null;
    return appTaxonomy.domains.find(d => d.id === domainId) || null;
}

function getTaxonomyModules(domainId) {
    const d = getTaxonomyDomain(domainId);
    return (d && Array.isArray(d.modules)) ? d.modules : [];
}

function getMergedTeachers(domainId = null, moduleName = '') {
    const map = {};
    (appTeachers || []).forEach(t => {
        if (!t || !t.id) return;
        map[t.id] = { ...t, paperIds: Array.isArray(t.paperIds) ? [...t.paperIds] : [], _isBuiltin: true };
    });
    (customTeachers || []).forEach(t => {
        if (!t || !t.id) return;
        if (map[t.id]) {
            const mergedPids = [...new Set([...(map[t.id].paperIds || []), ...(t.paperIds || [])])];
            map[t.id] = { ...map[t.id], ...t, paperIds: mergedPids };
        } else {
            map[t.id] = { ...t, paperIds: Array.isArray(t.paperIds) ? [...t.paperIds] : [], _isCustom: true };
        }
    });
    for (let pid in allPapers) {
        const p = allPapers[pid];
        if (p && p.teacherId && map[p.teacherId] && !map[p.teacherId].paperIds.includes(pid)) {
            map[p.teacherId].paperIds.push(pid);
        }
    }
    return Object.values(map).filter(t => {
        if (domainId && t.domain !== domainId) return false;
        if (moduleName && t.module && t.module !== moduleName) return false;
        return true;
    });
}

function getDomainPaperIds(domainId, { includeModulePools = true, includeCompiled = false } = {}) {
    const ids = [];
    for (let pid in allPapers) {
        const p = allPapers[pid];
        if (!p || p.hidden || p.isCardDraw || p._isVirtualFilter || pid === 'paper_filtered_view' || pid === 'paper_flagged_view') continue;
        if (p.domain !== domainId) continue;
        const isCompiled = !!(p._isCompiledRealPaper || (Array.isArray(p.sourcePapers) && p.sourcePapers.length > 0));
        if (isCompiled && !includeCompiled) continue;
        if (p.isModulePool && !includeModulePools) continue;
        ids.push(pid);
    }
    return ids;
}

function formatRealPaperTitle(p) {
    if (!p) return '';
    if (p.year && p.region) {
        const lvl = p.paperLevel ? ` ${p.paperLevel}` : '';
        return `${p.year}年 ${p.region}${lvl}`;
    }
    return p.name || '';
}

async function loadDomainQuestionPool(domainId) {
    // 题池仅加载原始分片（含模块专项池），跳过动态聚合的虚拟真题套卷以避免重复计题
    const pids = getDomainPaperIds(domainId, { includeModulePools: true, includeCompiled: false });
    await ensurePapersLoaded(pids);
    const pool = [];
    pids.forEach(pid => {
        const p = allPapers[pid];
        if (!p || !Array.isArray(p.questions)) return;
        p.questions.forEach(q => {
            pool.push({
                ...q,
                originPaperId: q.originPaperId || pid,
                originSerialNumber: q.originSerialNumber || q.serialNumber,
                paperType: q.paperType || p.paperType || (p.teacherId ? 'teacher' : 'mock'),
                teacherId: q.teacherId || p.teacherId || null,
                region: q.region || p.region || null,
                year: q.year || p.year || null
            });
        });
    });
    return pool;
}

function resolveCanonicalSubModule(domainId, moduleName, rawSub) {
    const s = String(rawSub || '').trim();
    if (!s) return '';
    const modDef = getTaxonomyModules(domainId).find(m => m.name === moduleName);
    if (!modDef || !Array.isArray(modDef.subModules)) return s;
    for (let sm of modDef.subModules) {
        if (sm.name === s) return sm.name;
        if (Array.isArray(sm.aliases) && sm.aliases.includes(s)) return sm.name;
    }
    return s;
}

// ========================================================
// 3. 刷题历史管理（最多保留最近 5 条，随本地与云端同步）
// ========================================================
function recordPracticeHistory(entry) {
    if (!entry || !entry.key) return;
    activeHistoryKey = entry.key;
    const now = Date.now();
    const record = {
        key: entry.key,
        title: entry.title || '刷题练习',
        domain: entry.domain || hubState.domain || 'xingce',
        mode: entry.mode || currentMode || 'practice',
        paperId: entry.paperId || currentPaperId,
        filterState: entry.filterState || null,
        currentIndex: Math.max(1, Number(entry.currentIndex) || 1),
        total: Math.max(0, Number(entry.total) || 0),
        updatedAt: now
    };
    const next = (practiceHistory || []).filter(h => h && h.key !== record.key);
    next.unshift(record);
    practiceHistory = next.slice(0, 5);
    persistUserData();
}

function updateActiveHistoryProgress() {
    if (!activeHistoryKey || !Array.isArray(practiceHistory)) return;
    const item = practiceHistory.find(h => h && h.key === activeHistoryKey);
    if (!item) return;
    const qs = getQuestions();
    item.currentIndex = Math.max(1, currentQuestionIndex);
    item.mode = currentMode;
    if (qs && qs.length > 0) item.total = qs.length;
    item.updatedAt = Date.now();
    // 置顶最近一次刷题记录
    practiceHistory = [item, ...practiceHistory.filter(h => h !== item)].slice(0, 5);
}

function formatRelativeTime(ts) {
    if (!ts) return '';
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 60) return '刚刚';
    if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`;
    return `${Math.floor(diff / 86400)}天前`;
}

async function resumePracticeHistory(idx) {
    const item = (practiceHistory || [])[idx];
    if (!item) return;
    hubState.domain = DOMAIN_META[item.domain] ? item.domain : 'xingce';
    updateDomainNavActiveUI();

    if (item.mode === 'wrong') {
        await enterWrongPractice(item.currentIndex);
        return;
    }
    if (item.paperId === 'paper_flagged_view') {
        await enterFlaggedPractice(false, item.currentIndex);
        return;
    }
    if (item.paperId === 'paper_filtered_view' && item.filterState) {
        Object.assign(hubState, item.filterState);
        await startFilteredPractice(item.mode, item.currentIndex);
        return;
    }
    if (allPapers[item.paperId]) {
        await enterPaperPractice(item.paperId, item.mode, item.currentIndex);
        return;
    }
    alert('该历史记录对应的试卷已不存在或为临时抽卡卷。');
}

// ========================================================
// 4. 收藏 / 标记聚合统计与进入复习
// ========================================================
function getFlaggedPointers(domainFilter = null) {
    const pointers = [];
    for (let pid in flaggedQuestions) {
        if (pid === 'paper_card_draw' || pid === 'paper_filtered_view' || pid === 'paper_flagged_view') continue;
        const pFlags = flaggedQuestions[pid];
        if (!pFlags) continue;
        const pMeta = allPapers[pid];
        if (domainFilter && pMeta && pMeta.domain !== domainFilter) continue;
        for (let s in pFlags) {
            if (pFlags[s]) {
                pointers.push({ paperId: pid, serialNumber: Number(s) || s, domain: pMeta ? pMeta.domain : 'police' });
            }
        }
    }
    return pointers;
}

async function enterFlaggedPractice(onlyCurrentDomain = false, restoreIndex = 1) {
    const pointers = getFlaggedPointers(onlyCurrentDomain ? hubState.domain : null);
    if (pointers.length === 0) {
        alert('当前暂无收藏 / 存疑标记的题目！在刷题页点击星标/旗帜（或按 F 键）即可收藏题目。');
        return;
    }
    await ensurePapersLoaded(pointers.map(p => p.paperId));
    const qs = [];
    pointers.forEach(pt => {
        const qObj = getQuestionByPointer(pt.paperId, pt.serialNumber, null);
        if (!qObj) return;
        qs.push({
            ...qObj,
            originPaperId: pt.paperId,
            originSerialNumber: pt.serialNumber,
            serialNumber: qs.length + 1
        });
    });
    if (qs.length === 0) {
        alert('未能解析到收藏题目，请稍后再试。');
        return;
    }

    const vId = 'paper_flagged_view';
    const dMeta = DOMAIN_META[hubState.domain] || DOMAIN_META.xingce;
    const title = onlyCurrentDomain ? `我的收藏 · ${dMeta.shortName} (${qs.length}题)` : `全站收藏与标记 (${qs.length}题)`;
    allPapers[vId] = {
        id: vId,
        name: title,
        domain: hubState.domain,
        total: qs.length,
        questions: qs,
        category: '收藏',
        _loaded: true,
        _isVirtualFilter: true
    };
    userAnswers[vId] = userAnswers[vId] || {};
    answerTimestamps[vId] = answerTimestamps[vId] || {};
    multiSubmitted[vId] = multiSubmitted[vId] || {};
    flaggedQuestions[vId] = flaggedQuestions[vId] || {};
    questionTimeSpent[vId] = questionTimeSpent[vId] || {};

    enterPracticeViewUI();
    currentMode = 'browse';
    await switchPaper(vId, true);
    if (restoreIndex > 1 && restoreIndex <= qs.length) {
        updateFocusCard(restoreIndex, false);
    }
    recordPracticeHistory({
        key: onlyCurrentDomain ? `flagged_${hubState.domain}` : 'flagged_all',
        title,
        domain: hubState.domain,
        mode: currentMode,
        paperId: vId,
        currentIndex: currentQuestionIndex,
        total: qs.length
    });
}

async function enterWrongPractice(restoreIndex = 1) {
    const activeWrongs = getActiveWrongsList();
    if (activeWrongs.length === 0) {
        alert('🎉 当前暂无未掌握错题！去刷题或模考后再来复习吧。');
        return;
    }
    enterPracticeViewUI();
    await switchMode('wrong');
    const qs = getQuestions();
    if (restoreIndex > 1 && restoreIndex <= qs.length) {
        updateFocusCard(restoreIndex, false);
    }
    recordPracticeHistory({
        key: 'wrong_center',
        title: `我的错题本 (${qs.length}题)`,
        domain: hubState.domain,
        mode: 'wrong',
        paperId: currentPaperId,
        currentIndex: currentQuestionIndex,
        total: qs.length
    });
}

async function enterPaperPractice(paperId, targetMode = null, restoreIndex = 1) {
    const paper = await ensurePaperLoaded(paperId);
    if (!paper) return;
    if (DOMAIN_META[paper.domain]) {
        hubState.domain = paper.domain;
        updateDomainNavActiveUI();
    }
    enterPracticeViewUI();
    if (targetMode) currentMode = targetMode;
    else if (currentMode === 'wrong') currentMode = 'practice';
    await switchPaper(paperId, true);
    const total = (paper.questions || []).length;
    if (restoreIndex > 1 && restoreIndex <= total) {
        updateFocusCard(restoreIndex, false);
    }
    recordPracticeHistory({
        key: `paper_${paperId}`,
        title: paper.name,
        domain: paper.domain || hubState.domain,
        mode: currentMode,
        paperId,
        currentIndex: currentQuestionIndex,
        total
    });
}

// ========================================================
// 5. 首页大厅初始化、科目切换与零卡顿多维筛选
// ========================================================
async function initUnifiedDomainHub() {
    // 应用个人中心保存的基础默认偏好（默认首页学科 & 默认真题地区）
    if (typeof GKTStore !== 'undefined') {
        const snap = GKTStore.readUserDataSnapshot();
        const prefs = snap.profilePrefs || {};
        if (prefs.defaultDomain && DOMAIN_META[prefs.defaultDomain]) {
            hubState.domain = prefs.defaultDomain;
        }
        if (prefs.defaultRegion) {
            hubState.paperRegion = prefs.defaultRegion;
        }
    }

    setAppView('home');
    updateDomainNavActiveUI();
    syncImportTeacherOptions();
    syncImportModuleOptions();

    const urlParams = new URLSearchParams(window.location.search);
    const launchPaperId = urlParams.get('paper');
    const launchView = urlParams.get('view');
    const resumeIdx = urlParams.get('resume');

    if (launchPaperId && allPapers[launchPaperId]) {
        await enterPaperPractice(launchPaperId);
        return;
    }
    if (launchView === 'wrong') {
        await enterWrongPractice();
        return;
    }
    if (launchView === 'flagged') {
        await enterFlaggedPractice(false);
        return;
    }
    if (launchView === 'notes') {
        await openReviewNotesCenter();
        return;
    }
    if (resumeIdx !== null && resumeIdx !== '' && !isNaN(Number(resumeIdx))) {
        await resumePracticeHistory(Number(resumeIdx));
        return;
    }
    await renderHomeHubView();
}

function updateDomainNavActiveUI() {
    ['xingce', 'police', 'shenlun'].forEach(d => {
        const topBtn = document.getElementById('domain-tab-' + d);
        if (topBtn) topBtn.classList.toggle('active', hubState.domain === d);
        const mHomeBtn = document.getElementById('m-home-domain-' + d);
        if (mHomeBtn) mHomeBtn.classList.toggle('active', hubState.domain === d);
        const drawerBtn = document.getElementById('drawer-domain-' + d);
        if (drawerBtn) drawerBtn.classList.toggle('active', hubState.domain === d);
    });
}

async function switchDomain(domainId) {
    if (!DOMAIN_META[domainId]) return;
    hubState.domain = domainId;
    hubState.paperTab = '真题';
    hubState.paperRegion = '全部';
    hubState.module = '';
    hubState.subModule = '';
    hubState.paperType = 'all';
    hubState.teacherId = '';
    hubState.year = 'all';
    hubState.region = 'all';
    hubState.difficulty = 'all';
    hubState.hasTipOnly = false;
    hubState.tag = '';
    updateDomainNavActiveUI();
    if (activeAppView === 'knowledge') {
        await openKnowledgeView(domainId);
        return;
    }
    await renderHomeHubView();
}

function setHubPaperTab(tab) {
    hubState.paperTab = tab;
    if (tab !== '真题') hubState.paperRegion = '全部';
    renderHomePaperSectionOnly();
}

function setHubPaperRegion(rg) {
    hubState.paperRegion = rg;
    renderHomePaperSectionOnly();
}

function buildHomePaperSectionInnerHtml() {
    const dMeta = DOMAIN_META[hubState.domain] || DOMAIN_META.xingce;
    const cardPids = getDomainPaperIds(hubState.domain, { includeModulePools: false, includeCompiled: true });
    const allCardPapers = cardPids.map(pid => allPapers[pid]).filter(Boolean);

    const realPapers = allCardPapers
        .filter(p => inferPaperExamKind(p) === '真题')
        .sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0));
    const mockPapers = allCardPapers
        .filter(p => inferPaperExamKind(p) === '模拟')
        .sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0));
    const topicPapers = allCardPapers
        .filter(p => inferPaperExamKind(p) === '专题');

    const baseRegions = hubState.domain === 'xingce' ? ['全部', '浙江', '国考'] : ['全部', '浙江'];
    realPapers.forEach(p => {
        if (p.region && !baseRegions.includes(p.region)) baseRegions.push(p.region);
    });
    const activePaperTab = hubState.paperTab || '真题';
    const activePaperRegion = baseRegions.includes(hubState.paperRegion) ? hubState.paperRegion : '全部';

    const knowledgeCardHtml = `
        <button type="button" class="home-paper-item knowledge-item" onclick="openKnowledgeView('${hubState.domain}')">
            <div class="home-paper-name">${dMeta.knowledgeLabel}</div>
            <div class="home-paper-meta">
                <span class="home-paper-tag" style="background:#bbf7d0; color:#166534;">背诵 / 素材库</span>
                <span>点击进入 →</span>
            </div>
        </button>`;

    let paperRegionBarHtml = '';
    let paperGridHtml = '';

    if (activePaperTab === '真题') {
        paperRegionBarHtml = `
        <div class="home-paper-region-bar">
            <span class="home-paper-region-label">地区筛选：</span>
            ${baseRegions.map(rg => `<button type="button" class="home-paper-region-pill ${activePaperRegion === rg ? 'active' : ''}" onclick="setHubPaperRegion('${escapeHtml(rg)}')">${escapeHtml(rg)}</button>`).join('')}
        </div>`;

        const shownReals = activePaperRegion === '全部'
            ? realPapers
            : realPapers.filter(p => p.region === activePaperRegion);

        if (shownReals.length > 0) {
            paperGridHtml = shownReals.map(p => {
                const displayTitle = formatRealPaperTitle(p);
                const countStr = p.fullTotal && p.total < p.fullTotal
                    ? `已收录 ${p.total}/${p.fullTotal} 题`
                    : `${p.total || (p.questions && p.questions.length) || 0} 题`;
                const subTag = p.missingNote
                    ? `<span class="home-paper-tag" style="background:#e0f2fe; color:#0369a1;">${escapeHtml(p.missingNote)}</span>`
                    : `<span class="home-paper-tag">${escapeHtml(p.region || '真题')}真题</span>`;
                return `
                <button type="button" class="home-paper-item" onclick="enterPaperPractice('${p.id}')">
                    <div class="home-paper-name">${escapeHtml(displayTitle)}</div>
                    <div class="home-paper-meta">
                        ${subTag}
                        <span>${countStr}</span>
                    </div>
                </button>`;
            }).join('');
        } else {
            const rgLabel = activePaperRegion === '全部' ? '' : activePaperRegion;
            paperGridHtml = `
            <div class="home-paper-empty">
                暂无${escapeHtml(rgLabel)}完整真题套卷，可前往 <a href="manage.html?tab=import" style="color:var(--primary); font-weight:700; text-decoration:none;">题库管理后台</a> 导入整卷，或使用下方多维精准筛选刷题。
            </div>`;
        }
    } else if (activePaperTab === '模拟') {
        if (mockPapers.length > 0) {
            paperGridHtml = mockPapers.map(p => {
                const cleanTitle = p.name.replace(/2027年度?|2027年?|全量题库与答案/g, '').trim() || p.name;
                const orgObj = p.teacherId ? getMergedTeachers().find(t => t.id === p.teacherId) : null;
                const badgeHtml = orgObj
                    ? `<span class="home-paper-tag" style="background:#eff6ff; color:#1d4ed8;">${escapeHtml(orgObj.name)}</span>`
                    : `<span class="home-paper-tag">模拟 / 押题</span>`;
                return `
                <button type="button" class="home-paper-item" onclick="enterPaperPractice('${p.id}')">
                    <div class="home-paper-name">${escapeHtml(cleanTitle)}</div>
                    <div class="home-paper-meta">
                        ${badgeHtml}
                        <span>${p.total || (p.questions && p.questions.length) || 0} 题</span>
                    </div>
                </button>`;
            }).join('');
        } else {
            paperGridHtml = `
            <div class="home-paper-empty">
                当前【${dMeta.shortName}】暂无模拟/押题套卷，可前往 <a href="manage.html?tab=import" style="color:var(--primary); font-weight:700; text-decoration:none;">题库管理后台</a> 上传新模拟卷。
            </div>`;
        }
    } else {
        const topicHtml = topicPapers.map(p => {
            const cleanTitle = p.name.replace(/2027年度?|2027年?|全量题库与答案/g, '').trim() || p.name;
            const teacherObj = p.teacherId ? getMergedTeachers().find(t => t.id === p.teacherId) : null;
            const badgeText = teacherObj ? teacherObj.name : '专项专题';
            return `
            <button type="button" class="home-paper-item teacher-item" onclick="enterPaperPractice('${p.id}')">
                <div class="home-paper-name">${escapeHtml(cleanTitle)}</div>
                <div class="home-paper-meta">
                    <span class="home-paper-tag" style="background:#fef3c7; color:#b45309;">${escapeHtml(badgeText)}</span>
                    <span>${p.total || (p.questions && p.questions.length) || 0} 题</span>
                </div>
            </button>`;
        }).join('');
        paperGridHtml = topicHtml + knowledgeCardHtml;
    }

    return `
        <div class="home-card-head">
            <div class="home-paper-tabs" role="tablist">
                <button type="button" class="home-paper-tab ${activePaperTab === '真题' ? 'active' : ''}" onclick="setHubPaperTab('真题')">
                    真题 <span class="home-paper-tab-cnt">${realPapers.length}</span>
                </button>
                <button type="button" class="home-paper-tab ${activePaperTab === '模拟' ? 'active' : ''}" onclick="setHubPaperTab('模拟')">
                    模考 <span class="home-paper-tab-cnt">${mockPapers.length}</span>
                </button>
                <button type="button" class="home-paper-tab ${activePaperTab === '专题' ? 'active' : ''}" onclick="setHubPaperTab('专题')">
                    专题 <span class="home-paper-tab-cnt">${topicPapers.length + 1}</span>
                </button>
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <a href="manage.html?tab=papers" class="hub-btn-outline" style="text-decoration:none;">题库与机构管理</a>
            </div>
        </div>
        ${paperRegionBarHtml}
        <div class="home-paper-grid">
            ${paperGridHtml}
        </div>`;
}

// 切换试卷 Tab 或地区时仅局部重绘试卷卡片区，绝不触发 loadDomainQuestionPool() 全量扫题池
function renderHomePaperSectionOnly() {
    const card = document.getElementById('home-paper-section-card');
    if (card) {
        card.innerHTML = buildHomePaperSectionInnerHtml();
    }
}

async function switchDomainFromDrawer(domainId) {
    hubState.domain = domainId;
    updateDomainNavActiveUI();
    renderMobileDrawerContent();
}

// 首页筛选器 setters：仅内存计算并重绘首页大厅，绝不渲染任何题目 DOM
async function setHubModule(mod) {
    hubState.module = mod;
    hubState.subModule = '';
    hubState.teacherId = '';
    hubState.tag = '';
    await renderHomeHubView();
}
async function setHubSubModule(subMod) { hubState.subModule = subMod; await renderHomeHubView(); }
async function setHubPaperType(pt) {
    hubState.paperType = pt;
    if (pt !== 'teacher') hubState.teacherId = '';
    await renderHomeHubView();
}
async function setHubTeacher(tid) {
    hubState.teacherId = (hubState.teacherId === tid) ? '' : tid;
    if (hubState.teacherId) {
        const t = getMergedTeachers().find(x => x.id === hubState.teacherId);
        if (t && t.module && !hubState.module) hubState.module = t.module;
    }
    await renderHomeHubView();
}
async function setHubYear(yr) {
    hubState.year = (String(hubState.year) === String(yr)) ? 'all' : yr;
    await renderHomeHubView();
}
async function setHubRegion(rg) {
    hubState.region = (hubState.region === rg) ? 'all' : rg;
    await renderHomeHubView();
}
async function setHubDifficulty(diff) {
    hubState.difficulty = (hubState.difficulty === diff) ? 'all' : diff;
    await renderHomeHubView();
}
async function toggleHubHasTip() { hubState.hasTipOnly = !hubState.hasTipOnly; await renderHomeHubView(); }
async function setHubTag(tag) {
    hubState.tag = (hubState.tag === tag) ? '' : tag;
    await renderHomeHubView();
}
async function resetHubFilters() {
    hubState.module = '';
    hubState.subModule = '';
    hubState.paperType = 'all';
    hubState.teacherId = '';
    hubState.year = 'all';
    hubState.region = 'all';
    hubState.difficulty = 'all';
    hubState.hasTipOnly = false;
    hubState.tag = '';
    await renderHomeHubView();
}

function filterPoolByState(pool) {
    return pool.filter(q => {
        if (hubState.module && q.module !== hubState.module) return false;
        if (hubState.subModule) {
            const canonSub = resolveCanonicalSubModule(hubState.domain, q.module, q.subModule);
            if (hubState.subModule === '__empty__') {
                if (canonSub !== '') return false;
            } else if (canonSub !== hubState.subModule) {
                return false;
            }
        }
        if (hubState.paperType !== 'all' && q.paperType !== hubState.paperType) return false;
        if (hubState.teacherId && q.teacherId !== hubState.teacherId) return false;
        if (hubState.year !== 'all' && String(q.year || '') !== String(hubState.year)) return false;
        if (hubState.region !== 'all' && String(q.region || '') !== String(hubState.region)) return false;
        if (hubState.difficulty !== 'all' && q.difficulty !== hubState.difficulty) return false;
        if (hubState.hasTipOnly && !q.hasTip) return false;
        if (hubState.tag && !(Array.isArray(q.tags) && q.tags.includes(hubState.tag))) return false;
        return true;
    });
}

function buildFilterQueueTitle() {
    const dMeta = DOMAIN_META[hubState.domain] || DOMAIN_META.xingce;
    const parts = [dMeta.shortName];
    if (hubState.module) parts.push(hubState.module);
    if (hubState.subModule && hubState.subModule !== '__empty__') parts.push(hubState.subModule);
    if (hubState.teacherId) {
        const t = getMergedTeachers().find(x => x.id === hubState.teacherId);
        if (t) parts.push(t.name);
    }
    if (hubState.year !== 'all') parts.push(hubState.year + '年');
    if (hubState.region !== 'all') parts.push(hubState.region);
    if (hubState.difficulty !== 'all') parts.push(hubState.difficulty + '级');
    if (hubState.hasTipOnly) parts.push('含速解');
    if (hubState.tag) parts.push(hubState.tag);
    return parts.join(' · ');
}

// 点击首页「开始刷题（XX 题）」才真正切入 #practice-view 并渲染分页题目
async function startFilteredPractice(targetMode = null, restoreIndex = 1) {
    const pool = await loadDomainQuestionPool(hubState.domain);
    const filtered = filterPoolByState(pool);
    currentFilteredPool = filtered;
    if (filtered.length === 0) {
        alert('当前筛选条件下暂无题目，请放宽条件后重试！');
        return;
    }

    const queueQuestions = filtered.map((q, idx) => ({
        ...q,
        serialNumber: idx + 1
    }));

    const baseTitle = buildFilterQueueTitle();
    const fullTitle = `${baseTitle}（${queueQuestions.length}题）`;
    const vPaperId = 'paper_filtered_view';
    allPapers[vPaperId] = {
        id: vPaperId,
        name: fullTitle,
        domain: hubState.domain,
        module: hubState.module || '综合',
        category: inferLegacyCategory({ domain: hubState.domain, module: hubState.module }),
        total: queueQuestions.length,
        questions: queueQuestions,
        _loaded: true,
        _isVirtualFilter: true
    };
    userAnswers[vPaperId] = userAnswers[vPaperId] || {};
    answerTimestamps[vPaperId] = answerTimestamps[vPaperId] || {};
    multiSubmitted[vPaperId] = multiSubmitted[vPaperId] || {};
    flaggedQuestions[vPaperId] = flaggedQuestions[vPaperId] || {};
    questionTimeSpent[vPaperId] = questionTimeSpent[vPaperId] || {};

    enterPracticeViewUI();
    if (targetMode) currentMode = targetMode;
    else if (currentMode === 'wrong') currentMode = 'practice';
    await switchPaper(vPaperId, true);
    if (restoreIndex > 1 && restoreIndex <= queueQuestions.length) {
        updateFocusCard(restoreIndex, false);
    }

    const filterSnapshot = {
        domain: hubState.domain,
        module: hubState.module,
        subModule: hubState.subModule,
        paperType: hubState.paperType,
        teacherId: hubState.teacherId,
        year: hubState.year,
        region: hubState.region,
        difficulty: hubState.difficulty,
        hasTipOnly: hubState.hasTipOnly,
        tag: hubState.tag
    };
    recordPracticeHistory({
        key: 'filter_' + JSON.stringify(filterSnapshot),
        title: fullTitle,
        domain: hubState.domain,
        mode: currentMode,
        paperId: vPaperId,
        filterState: filterSnapshot,
        currentIndex: currentQuestionIndex,
        total: queueQuestions.length
    });
}

async function startCardDrawFromCurrentFilter() {
    const pool = (currentFilteredPool && currentFilteredPool.length > 0)
        ? currentFilteredPool.slice()
        : filterPoolByState(await loadDomainQuestionPool(hubState.domain));
    if (pool.length === 0) {
        alert('当前筛选条件下暂无可用题目！');
        return;
    }
    for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const drawCount = Math.min(cardDrawConfig.count || 20, pool.length);
    const selectedQuestions = pool.slice(0, drawCount).map((q, idx) => ({
        ...q,
        originPaperId: q.originPaperId || q.paperId,
        originSerialNumber: q.originSerialNumber || q.serialNumber,
        serialNumber: idx + 1
    }));

    const paperId = 'paper_card_draw';
    const drawTitle = `极速抽卡 · ${buildFilterQueueTitle()} (${drawCount}题 · 50s冲刺)`;
    allPapers[paperId] = {
        id: paperId,
        name: drawTitle,
        domain: hubState.domain,
        total: drawCount,
        questions: selectedQuestions,
        category: '抽卡',
        isCardDraw: true,
        cardDrawMode: 'exam',
        _loaded: true
    };
    userAnswers[paperId] = {};
    answerTimestamps[paperId] = {};
    multiSubmitted[paperId] = {};
    flaggedQuestions[paperId] = {};
    questionTimeSpent[paperId] = {};
    questionNotes[paperId] = {};

    enterPracticeViewUI();
    await switchPaper(paperId, true);
    await switchMode('practice');
}

// ========================================================
// 6. 渲染首页大厅 (#home-hub-content) —— 严禁渲染任何题目 DOM
// ========================================================
async function renderHomeHubView() {
    const container = document.getElementById('home-hub-content');
    if (!container) return;

    const dMeta = DOMAIN_META[hubState.domain] || DOMAIN_META.xingce;
    const pool = await loadDomainQuestionPool(hubState.domain);
    const filtered = filterPoolByState(pool);
    currentFilteredPool = filtered;

    // 1. 当前科目试卷与专题三栏（纯元数据渲染，切换 Tab/地区时独立局部刷新，不触碰题池）
    const paperSectionHtml = buildHomePaperSectionInnerHtml();

    // 2. 右侧合并卡片：我的错题 + 我的收藏 + 我的笔记 + 刷题历史（最多最近 5 条）
    const modeLabelMap = { browse: '背题', exam: '模考', practice: '刷题', wrong: '错题' };
    const histList = (practiceHistory || []).slice(0, 5);
    const historyHtml = histList.length > 0 ? histList.map((h, idx) => {
        const cleanHistTitle = String(h.title || '').replace(/^[\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE0F\s]+/gu, '').trim() || h.title;
        return `
        <button type="button" class="home-history-item" onclick="resumePracticeHistory(${idx})">
            <div class="home-history-main">
                <div class="home-history-title">${escapeHtml(cleanHistTitle)}</div>
                <div class="home-history-meta">
                    <span>${modeLabelMap[h.mode] || '刷题'}模式</span>
                    <span>·</span>
                    <span>${formatRelativeTime(h.updatedAt)}</span>
                </div>
            </div>
            <span class="home-history-progress">第 ${h.currentIndex || 1}/${h.total || '?'} 题</span>
        </button>`;
    }).join('') : `<div class="home-history-empty" style="padding:20px 10px;">暂无刷题历史<br>进入任意试卷或筛选刷题后会自动记录进度（最多保留 5 条）</div>`;

    const activeWrongs = getActiveWrongsList();
    const secWrongs = activeWrongs.filter(w => isSecurityQuestion(w)).length;
    const xcWrongs = activeWrongs.length - secWrongs;

    const allFlags = getFlaggedPointers(null);
    const curDomainFlags = getFlaggedPointers(hubState.domain);
    const allNotesCount = getAllReviewNotesList().length;

    // 4. 下层：多维精准筛选组卷区（平铺年份按钮组，不用下拉框）
    const modCounts = {};
    pool.forEach(q => {
        const m = q.module || '其他';
        modCounts[m] = (modCounts[m] || 0) + 1;
    });
    const taxMods = getTaxonomyModules(hubState.domain).map(m => m.name);
    const orderedMods = [...taxMods];
    Object.keys(modCounts).forEach(m => { if (m && !orderedMods.includes(m)) orderedMods.push(m); });

    // 二级子模块（0 题隐藏，空 "" 归其他）
    let subModRowHtml = '';
    if (hubState.module) {
        const modPool = pool.filter(q => q.module === hubState.module);
        const subCounts = {};
        let emptySubCount = 0;
        modPool.forEach(q => {
            const canon = resolveCanonicalSubModule(hubState.domain, hubState.module, q.subModule);
            if (!canon) emptySubCount++;
            else subCounts[canon] = (subCounts[canon] || 0) + 1;
        });
        const taxModDef = getTaxonomyModules(hubState.domain).find(m => m.name === hubState.module);
        const taxSubs = (taxModDef && Array.isArray(taxModDef.subModules)) ? taxModDef.subModules.map(s => s.name) : [];
        const orderedSubs = [];
        taxSubs.forEach(s => { if ((subCounts[s] || 0) > 0) orderedSubs.push(s); });
        Object.keys(subCounts).forEach(s => { if (s && (subCounts[s] || 0) > 0 && !orderedSubs.includes(s)) orderedSubs.push(s); });

        if (orderedSubs.length > 0) {
            subModRowHtml = `
            <div class="hub-filter-row">
                <span class="hub-filter-label">二级模块</span>
                <div class="hub-pill-list">
                    <button type="button" class="hub-pill ${hubState.subModule === '' ? 'active' : ''}" onclick="setHubSubModule('')">全部 <span class="pill-cnt">${modPool.length}</span></button>
                    ${orderedSubs.map(s => `<button type="button" class="hub-pill ${hubState.subModule === s ? 'active' : ''}" onclick="setHubSubModule('${escapeHtml(s)}')">${escapeHtml(s)} <span class="pill-cnt">${subCounts[s]}</span></button>`).join('')}
                    ${emptySubCount > 0 ? `<button type="button" class="hub-pill ${hubState.subModule === '__empty__' ? 'active' : ''}" onclick="setHubSubModule('__empty__')">其他 <span class="pill-cnt">${emptySubCount}</span></button>` : ''}
                </div>
            </div>`;
        }
    }

    // 机构 / 名师筛选行
    const teachers = getMergedTeachers(hubState.domain, hubState.module);
    const teacherRowHtml = teachers.length > 0 ? `
        <div class="hub-filter-row">
            <span class="hub-filter-label">机构 / 名师</span>
            <div class="hub-pill-list">
                ${teachers.map(t => {
                    const cnt = pool.filter(q => q.teacherId === t.id && (!hubState.module || q.module === hubState.module)).length;
                    return `<button type="button" class="hub-pill pill-teacher ${hubState.teacherId === t.id ? 'active' : ''}" onclick="setHubTeacher('${escapeHtml(t.id)}')" title="${escapeHtml(t.desc || '')}">${escapeHtml(t.name)} <span class="pill-cnt">${cnt}</span></button>`;
                }).join('')}
                <a href="manage.html?tab=orgs" class="hub-btn-outline" style="padding:3px 9px; font-size:12px; text-decoration:none;">+ 添加机构 / 名师</a>
            </div>
        </div>` : '';

    // 公安来源筛选
    const sourceRowHtml = hubState.domain === 'police' ? `
        <div class="hub-filter-row">
            <span class="hub-filter-label">题目来源</span>
            <div class="hub-pill-list">
                <button type="button" class="hub-pill ${hubState.paperType === 'all' ? 'active' : ''}" onclick="setHubPaperType('all')">全部来源</button>
                <button type="button" class="hub-pill ${hubState.paperType === 'real' ? 'active' : ''}" onclick="setHubPaperType('real')">历年真题</button>
                <button type="button" class="hub-pill ${hubState.paperType === 'mock' ? 'active' : ''}" onclick="setHubPaperType('mock')">模拟套卷</button>
                <button type="button" class="hub-pill ${hubState.paperType === 'teacher' ? 'active' : ''}" onclick="setHubPaperType('teacher')">机构 / 名师</button>
            </div>
        </div>` : '';

    // 作用域题池（用于提取平铺年份、地区、难度、速解、标签）
    const scopedPool = hubState.module ? pool.filter(q => q.module === hubState.module) : pool;
    const years = [...new Set(scopedPool.map(q => q.year).filter(y => y !== null && y !== undefined && String(y).trim() !== ''))]
        .sort((a, b) => Number(b) - Number(a));
    const yearRowHtml = years.length > 0 ? `
        <div class="hub-filter-row">
            <span class="hub-filter-label">年份筛选</span>
            <div class="hub-pill-list">
                <button type="button" class="hub-pill ${hubState.year === 'all' ? 'active' : ''}" onclick="setHubYear('all')">全部年份</button>
                ${years.map(y => `<button type="button" class="hub-pill ${String(hubState.year) === String(y) ? 'active' : ''}" onclick="setHubYear('${y}')">${y}年</button>`).join('')}
            </div>
        </div>` : '';

    const regions = [...new Set(scopedPool.map(q => q.region).filter(Boolean))];
    const regionRowHtml = (hubState.domain === 'shenlun' && regions.length > 0) ? `
        <div class="hub-filter-row">
            <span class="hub-filter-label">地区筛选</span>
            <div class="hub-pill-list">
                <button type="button" class="hub-pill ${hubState.region === 'all' ? 'active' : ''}" onclick="setHubRegion('all')">全部地区</button>
                ${regions.map(r => `<button type="button" class="hub-pill ${hubState.region === r ? 'active' : ''}" onclick="setHubRegion('${escapeHtml(r)}')">${escapeHtml(r)}</button>`).join('')}
            </div>
        </div>` : '';

    const hasDiff = scopedPool.some(q => q.difficulty);
    const hasTip = scopedPool.some(q => q.hasTip);
    const diffRowHtml = (hasDiff || hasTip) ? `
        <div class="hub-filter-row">
            <span class="hub-filter-label">难度与技巧</span>
            <div class="hub-pill-list">
                ${hasDiff ? `
                    <button type="button" class="hub-pill ${hubState.difficulty === 'all' ? 'active' : ''}" onclick="setHubDifficulty('all')">全部难度</button>
                    <button type="button" class="hub-pill pill-diff-S ${hubState.difficulty === 'S' ? 'active' : ''}" onclick="setHubDifficulty('S')">S级·最难</button>
                    <button type="button" class="hub-pill pill-diff-A ${hubState.difficulty === 'A' ? 'active' : ''}" onclick="setHubDifficulty('A')">A级·较难</button>
                    <button type="button" class="hub-pill pill-diff-B ${hubState.difficulty === 'B' ? 'active' : ''}" onclick="setHubDifficulty('B')">B级·适中</button>
                    <button type="button" class="hub-pill pill-diff-C ${hubState.difficulty === 'C' ? 'active' : ''}" onclick="setHubDifficulty('C')">C级·送分</button>
                ` : ''}
                ${hasTip ? `<button type="button" class="hub-pill pill-tip ${hubState.hasTipOnly ? 'active' : ''}" onclick="toggleHubHasTip()">仅看含速解技巧</button>` : ''}
            </div>
        </div>` : '';

    const tagFreq = {};
    scopedPool.forEach(q => { (q.tags || []).forEach(t => { if (t) tagFreq[t] = (tagFreq[t] || 0) + 1; }); });
    const topTags = Object.entries(tagFreq).sort((a, b) => b[1] - a[1]).slice(0, 14);
    const tagsRowHtml = (topTags.length > 0 && (hubState.module || hubState.domain === 'shenlun')) ? `
        <div class="hub-filter-row">
            <span class="hub-filter-label">高频标签</span>
            <div class="hub-pill-list">
                <button type="button" class="hub-pill ${hubState.tag === '' ? 'active' : ''}" onclick="setHubTag('')">全部标签</button>
                ${topTags.map(([tName, tCnt]) => `<button type="button" class="hub-pill ${hubState.tag === tName ? 'active' : ''}" onclick="setHubTag('${escapeHtml(tName)}')">${escapeHtml(tName)} <span class="pill-cnt">${tCnt}</span></button>`).join('')}
            </div>
        </div>` : '';

    // 备考目标倒计时一行极简状态条（读取 userData.profileGoal）
    let goalStripHtml = '';
    if (typeof GKTStore !== 'undefined') {
        const snap = GKTStore.readUserDataSnapshot();
        const goal = snap.profileGoal || {};
        if (goal.examName || goal.examDate) {
            let dayText = '';
            if (goal.examDate) {
                const today = new Date();
                today.setHours(0, 0, 0, 0);
                const target = new Date(goal.examDate + 'T00:00:00');
                const diff = Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
                dayText = diff > 0 ? `距离考试还剩 <strong style="color:#1d4ed8;">${diff}</strong> 天` : (diff === 0 ? `<strong style="color:#16a34a;">就在今天，加油！</strong>` : `已过 ${Math.abs(diff)} 天`);
            }
            goalStripHtml = `
                <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:8px 14px; border-radius:10px; background:#ffffff; border:1px solid #e2e8f0; margin-bottom:14px; font-size:13px; color:#334155;">
                    <div><strong>备考目标：</strong>${escapeHtml(goal.examName || '目标考试')}${dayText ? ` · ${dayText}` : ''}</div>
                    <a href="profile.html" style="font-size:12px; color:#2563eb; font-weight:600; text-decoration:none;">个人中心设置 →</a>
                </div>`;
        }
    }

    container.innerHTML = `
        ${goalStripHtml}
        <!-- 上层核心区：左主（快速刷题 + 真题/模考/专题三栏）右辅（错题/收藏 + 刷题历史合并卡片） -->
        <div class="home-top-grid">
            <div class="home-primary-col">
                <!-- 1. 快速刷题 -->
                <div class="home-card home-quick-card">
                    <div class="home-quick-info">
                        <h2>快速刷题 · 智能随机组卷</h2>
                        <p>跨科/按模块/按难度自由抽题，支持普通练习与 50 秒考场冲刺倒计时</p>
                    </div>
                    <button type="button" class="btn-quick-start" onclick="openCardDrawModal()">
                        立即随机组卷
                    </button>
                </div>

                <!-- 2. 试卷与专题（真题 | 模考 | 专题，独立局部刷新） -->
                <div class="home-card" id="home-paper-section-card">
                    ${paperSectionHtml}
                </div>
            </div>

            <!-- 3. 右侧合并卡片：我的错题 + 我的收藏 + 我的笔记 + 刷题历史（最多最近 5 条） -->
            <div class="home-card home-right-card">
                <div class="home-right-shortcuts">
                    <div class="home-right-shortcut wrong-shortcut" onclick="enterWrongPractice()">
                        <div class="home-right-shortcut-top">
                            <span class="home-right-shortcut-title">错题</span>
                            <span class="home-right-shortcut-num">${activeWrongs.length}</span>
                        </div>
                        <div class="home-right-shortcut-sub">
                            <a href="review.html" onclick="event.stopPropagation()" style="color:var(--primary); text-decoration:none; font-weight:700;">诊断→</a>
                        </div>
                    </div>
                    <div class="home-right-shortcut flag-shortcut" onclick="enterFlaggedPractice(false)">
                        <div class="home-right-shortcut-top">
                            <span class="home-right-shortcut-title">收藏</span>
                            <span class="home-right-shortcut-num">${allFlags.length}</span>
                        </div>
                        <div class="home-right-shortcut-sub">
                            ${dMeta.shortName} ${curDomainFlags.length} 题
                        </div>
                    </div>
                    <div class="home-right-shortcut note-shortcut" onclick="openReviewNotesCenter()">
                        <div class="home-right-shortcut-top">
                            <span class="home-right-shortcut-title">笔记</span>
                            <span class="home-right-shortcut-num">${allNotesCount}</span>
                        </div>
                        <div class="home-right-shortcut-sub">
                            复盘汇总
                        </div>
                    </div>
                </div>

                <hr class="home-right-divider">

                <div class="home-card-head" style="margin-bottom:4px;">
                    <div class="home-card-title" style="font-size:14.5px;">刷题历史</div>
                    <span class="home-card-sub">最近 5 条 · 云端同步</span>
                </div>
                <div class="home-history-list">
                    ${historyHtml}
                </div>
            </div>
        </div>

        <!-- 下层：多维精准筛选组卷区（零题目 DOM，内存实时计数） -->
        <div class="home-card">
            <div class="home-card-head">
                <div class="home-card-title">${dMeta.shortName} · 多维精准筛选组卷</div>
                <button type="button" class="hub-btn-outline" style="padding:3px 9px; font-size:12px;" onclick="resetHubFilters()">重置筛选</button>
            </div>
            <div class="hub-filter-row">
                <span class="hub-filter-label">一级模块</span>
                <div class="hub-pill-list">
                    <button type="button" class="hub-pill ${hubState.module === '' ? 'active' : ''}" onclick="setHubModule('')">全部 <span class="pill-cnt">${pool.length}</span></button>
                    ${orderedMods.map(m => `<button type="button" class="hub-pill ${hubState.module === m ? 'active' : ''}" onclick="setHubModule('${escapeHtml(m)}')">${escapeHtml(m)} <span class="pill-cnt">${modCounts[m] || 0}</span></button>`).join('')}
                </div>
            </div>
            ${subModRowHtml}
            ${teacherRowHtml}
            ${sourceRowHtml}
            ${yearRowHtml}
            ${regionRowHtml}
            ${diffRowHtml}
            ${tagsRowHtml}

            <div class="hub-filter-footer">
                <div style="font-size:13px; color:#475569;">
                    已选条件：<strong style="color:#0f172a;">${escapeHtml(buildFilterQueueTitle())}</strong>
                </div>
                <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
                    ${hubState.domain !== 'shenlun' && filtered.length > 0 ? `<button type="button" class="hub-btn-outline" style="padding:8px 14px; font-size:13px;" onclick="startCardDrawFromCurrentFilter()">随机抽卡 (${Math.min(20, filtered.length)}题)</button>` : ''}
                    <button type="button" class="hub-btn-accent" id="btn-start-filtered-practice" ${filtered.length === 0 ? 'disabled' : ''} onclick="startFilteredPractice()">
                        开始刷题（${filtered.length} 题）
                    </button>
                </div>
            </div>
        </div>
    `;
}

// ========================================================
// 7. 知识点背诵视图 & 申论 SOP/案例/金句素材库视图
// ========================================================
function toggleKbMastered(id) {
    kbMasteredMap[id] = !kbMasteredMap[id];
    try { localStorage.setItem(STORAGE_KEY_KB_MASTERED, JSON.stringify(kbMasteredMap)); } catch (e) {}
    renderKnowledgeView();
}
function setKvTab(tab) { hubState.kvTab = tab; renderKnowledgeView(); }
function setKvSearch(val) { hubState.kvSearch = val; renderKnowledgeView(); }

function copyKnowledgeText(encodedText, btn) {
    const text = decodeURIComponent(encodedText);
    copyTextToClipboard(text).then(() => {
        if (btn) {
            const old = btn.innerText;
            btn.innerText = '✓ 已复制';
            setTimeout(() => { btn.innerText = old; }, 1400);
        }
    });
}

async function renderKnowledgeView() {
    const panel = document.getElementById('knowledge-view-panel');
    if (!panel) return;

    if (hubState.domain === 'police') {
        const data = await loadKnowledgeData('data/knowledge/police_points.json');
        const points = (data && Array.isArray(data.points)) ? data.points : [];
        if (points.length === 0) {
            const mods = (data && Array.isArray(data.modules)) ? data.modules : ['职业素养', '公安基础知识', '法律基础知识', '业务能力与警务技能'];
            panel.innerHTML = `
                <div class="kv-empty-state">
                    <div class="empty-icon">🛡️</div>
                    <h3 style="color:#0f172a; margin-bottom:8px;">公安专业科目知识点库（预留骨架）</h3>
                    <p style="font-size:13.5px; max-width:520px; margin:0 auto 16px auto;">
                        当前 <code>data/knowledge/police_points.json</code> 已就绪并预置 4 大公安核心模块骨架，后续向 JSON 追加考点条目即可自动在此处渲染背诵卡片。
                    </p>
                    <div style="display:flex; justify-content:center; flex-wrap:wrap; gap:8px;">
                        ${mods.map(m => `<span class="hub-pill">${escapeHtml(m)}</span>`).join('')}
                    </div>
                </div>`;
            return;
        }
        panel.innerHTML = `<div class="kv-card-grid">${points.map(p => `
            <div class="kv-card">
                <div class="kv-card-head"><div class="kv-card-title">${escapeHtml(p.title || '')}</div></div>
                <div class="kv-card-body">${escapeHtml(p.content || p.core || '')}</div>
            </div>`).join('')}</div>`;
        return;
    }

    if (hubState.domain === 'xingce') {
        const data = await loadKnowledgeData('data/knowledge/changshi_points.json');
        if (!data) {
            panel.innerHTML = '<div class="kv-empty-state">知识点加载失败，请刷新重试。</div>';
            return;
        }
        const csCards = data.changshiCards || [];
        const szGuides = data.shizhengGuides || [];
        const kw = (hubState.kvSearch || '').trim().toLowerCase();

        let items = [];
        if (hubState.kvTab === 'all' || hubState.kvTab === 'changshi') items = items.concat(csCards.map(c => ({ ...c, _kind: 'changshi' })));
        if (hubState.kvTab === 'all' || hubState.kvTab === 'shizheng') items = items.concat(szGuides.map(g => ({ ...g, _kind: 'shizheng' })));
        if (kw) {
            items = items.filter(it =>
                (it.title || '').toLowerCase().includes(kw) ||
                (it.core || '').toLowerCase().includes(kw) ||
                (it.topicTitle || '').toLowerCase().includes(kw) ||
                (it.sections || []).some(s => (s.content || '').toLowerCase().includes(kw))
            );
        }
        const masteredCnt = items.filter(it => kbMasteredMap[it.id]).length;

        panel.innerHTML = `
            <div class="kv-toolbar">
                <div class="hub-pill-list">
                    <button type="button" class="hub-pill ${hubState.kvTab === 'all' ? 'active' : ''}" onclick="setKvTab('all')">全部 (${csCards.length + szGuides.length})</button>
                    <button type="button" class="hub-pill ${hubState.kvTab === 'changshi' ? 'active' : ''}" onclick="setKvTab('changshi')">📘 常识必背卡 (${csCards.length})</button>
                    <button type="button" class="hub-pill ${hubState.kvTab === 'shizheng' ? 'active' : ''}" onclick="setKvTab('shizheng')">🔥 时政专题导学 (${szGuides.length})</button>
                    <span style="font-size:12px; color:#16a34a; font-weight:600; margin-left:6px;">已背会 ${masteredCnt}/${items.length}</span>
                </div>
                <input type="text" class="kv-search-input" placeholder="🔍 搜索考点关键词..." value="${escapeHtml(hubState.kvSearch)}" oninput="setKvSearch(this.value)">
            </div>
            <div class="kv-card-grid">
                ${items.length === 0 ? '<div class="kv-empty-state">未匹配到相关知识点</div>' : items.map(it => {
                    const isM = !!kbMasteredMap[it.id];
                    return `
                    <article class="kv-card ${isM ? 'mastered' : ''}">
                        <div class="kv-card-head">
                            <div>
                                <span class="kv-badge ${it.priority === 'hot' || it._kind === 'shizheng' ? 'hot' : ''}">${escapeHtml(it.badge || (it._kind === 'shizheng' ? '时政导学' : '常识考点'))}</span>
                                <span class="kv-card-title">${escapeHtml(it.title)}</span>
                                <div style="font-size:11.5px; color:#64748b; margin-top:3px;">${escapeHtml(it.topicTitle || '')}</div>
                            </div>
                            <button type="button" class="hub-btn-outline" style="flex-shrink:0; ${isM ? 'color:#16a34a; border-color:#86efac; background:#f0fdf4;' : ''}" onclick="toggleKbMastered('${escapeHtml(it.id)}')">
                                ${isM ? '✓ 已背会' : '○ 标记已背'}
                            </button>
                        </div>
                        <div class="kv-card-body">${escapeHtml(it.core || '')}</div>
                        ${(it.sections || []).map(sec => `
                            <div class="kv-subblock">
                                <span class="kv-subblock-label">${escapeHtml(sec.label || '核心细节')}</span>
                                <div>${escapeHtml(sec.content || '').replace(/\n/g, '<br>')}</div>
                            </div>
                        `).join('')}
                    </article>`;
                }).join('')}
            </div>`;
        return;
    }

    if (hubState.domain === 'shenlun') {
        const data = await loadKnowledgeData('data/shenlun/topics_sop.json');
        if (!data) {
            panel.innerHTML = '<div class="kv-empty-state">申论素材库加载失败，请刷新重试。</div>';
            return;
        }
        const sops = data.sops || [];
        const cases = data.cases || [];
        const quotes = data.quotes || [];
        const activeTab = ['sop', 'cases', 'quotes'].includes(hubState.kvTab) ? hubState.kvTab : 'sop';
        const kw = (hubState.kvSearch || '').trim().toLowerCase();

        let bodyHtml = '';
        if (activeTab === 'sop') {
            const list = sops.filter(s => !kw || (s.title || '').toLowerCase().includes(kw) || (s.blocks || []).join('\n').toLowerCase().includes(kw));
            bodyHtml = list.map(s => `
                <article class="kv-card">
                    <div class="kv-card-head"><div><span class="kv-badge">${escapeHtml(s.category || 'SOP')}</span><span class="kv-card-title">${escapeHtml(s.title)}</span></div></div>
                    ${(s.blocks || []).map(b => `<div class="kv-subblock">${escapeHtml(b).replace(/\n/g, '<br>')}</div>`).join('')}
                </article>`).join('');
        } else if (activeTab === 'cases') {
            const list = cases.filter(c => !kw || (c.title || '').toLowerCase().includes(kw) || (c.body || '').toLowerCase().includes(kw) || (c.category || '').toLowerCase().includes(kw));
            bodyHtml = list.map(c => `
                <article class="kv-card">
                    <div class="kv-card-head">
                        <div><span class="kv-badge">${escapeHtml(c.category || '案例')}</span><span class="kv-card-title">${escapeHtml(c.title)}</span></div>
                        <button type="button" class="hub-btn-outline" onclick="copyKnowledgeText('${encodeURIComponent(c.title + '\n' + c.body)}', this)">📋 复制案例</button>
                    </div>
                    <div class="kv-card-body">${escapeHtml(c.body)}</div>
                    ${c.usage ? `<div class="kv-subblock">${escapeHtml(c.usage)}</div>` : ''}
                </article>`).join('');
        } else {
            const list = quotes.filter(q => !kw || (q.text || '').toLowerCase().includes(kw) || (q.usage || '').toLowerCase().includes(kw) || (q.category || '').toLowerCase().includes(kw));
            bodyHtml = list.map(q => `
                <article class="kv-card">
                    <div class="kv-card-head">
                        <div><span class="kv-badge hot">${escapeHtml(q.category || '金句')}</span><span style="font-size:12px; color:#64748b;">${escapeHtml(q.source || '')}</span></div>
                        <button type="button" class="hub-btn-outline" onclick="copyKnowledgeText('${encodeURIComponent(q.text)}', this)">📋 复制金句</button>
                    </div>
                    <div class="kv-card-title" style="margin-bottom:6px;">${escapeHtml(q.text)}</div>
                    ${q.usage ? `<div class="kv-card-body" style="font-size:13px; color:#475569;">${escapeHtml(q.usage)}</div>` : ''}
                </article>`).join('');
        }

        panel.innerHTML = `
            <div class="kv-toolbar">
                <div class="hub-pill-list">
                    <button type="button" class="hub-pill ${activeTab === 'sop' ? 'active' : ''}" onclick="setKvTab('sop')">🧭 满分 SOP 与框架 (${sops.length})</button>
                    <button type="button" class="hub-pill ${activeTab === 'cases' ? 'active' : ''}" onclick="setKvTab('cases')">🏛️ 浙江高分案例 (${cases.length})</button>
                    <button type="button" class="hub-pill ${activeTab === 'quotes' ? 'active' : ''}" onclick="setKvTab('quotes')">💬 破题高分金句 (${quotes.length})</button>
                </div>
                <input type="text" class="kv-search-input" placeholder="🔍 搜索申论素材..." value="${escapeHtml(hubState.kvSearch)}" oninput="setKvSearch(this.value)">
            </div>
            <div class="kv-card-grid">${bodyHtml || '<div class="kv-empty-state">未匹配到相关素材</div>'}</div>`;
    }
}

// ========================================================
// 8. 兼容跳转别名（题库与机构管理已迁移至独立后台 manage.html）
// ========================================================
function openTeacherModal() {
    window.location.href = 'manage.html?tab=orgs';
}
function closeTeacherModal() {}
function syncImportTeacherOptions() {}
function syncImportModuleOptions() {}


// ========================================================
// 9. 阶段 2B：📒 我的复盘笔记聚合中心（按标签/关键词筛选 + 展开原题/跳转复习）
// ========================================================
let notesFilterTag = '';
let notesFilterKw = '';

function getAllReviewNotesList() {
    const out = [];
    for (const pid in questionNotes) {
        if (pid === 'paper_card_draw' || pid === 'paper_filtered_view' || pid === 'paper_flagged_view') continue;
        const pNotes = questionNotes[pid];
        if (!pNotes || typeof pNotes !== 'object') continue;
        const pMeta = allPapers[pid];
        for (const s in pNotes) {
            const obj = pNotes[s];
            if (!obj || typeof obj !== 'object') continue;
            const tags = Array.isArray(obj.tags) ? obj.tags.filter(Boolean) : [];
            const note = String(obj.note || '').trim();
            if (tags.length === 0 && !note) continue;
            out.push({
                paperId: pid,
                serialNumber: Number(s) || s,
                tags,
                note,
                paperName: (pMeta && pMeta.name) ? pMeta.name : pid,
                domain: (pMeta && pMeta.domain) ? pMeta.domain : 'xingce'
            });
        }
    }
    return out;
}

async function openReviewNotesCenter() {
    notesFilterTag = '';
    notesFilterKw = '';
    const notes = getAllReviewNotesList();
    const titleEl = document.getElementById('knowledge-view-title');
    if (titleEl) titleEl.innerText = `📒 我的复盘笔记中心（共 ${notes.length} 条）`;
    setAppView('knowledge');
    if (notes.length > 0) {
        await ensurePapersLoaded(notes.map(n => n.paperId));
    }
    renderReviewNotesCenter();
    window.scrollTo({ top: 0, behavior: 'instant' });
}

function setNotesFilterTag(tag) {
    notesFilterTag = (notesFilterTag === tag) ? '' : tag;
    renderReviewNotesCenter();
}

function setNotesFilterKw(kw) {
    notesFilterKw = kw || '';
    renderReviewNotesCenter();
}

async function jumpToNoteQuestion(paperId, serialNumber) {
    if (!allPapers[paperId]) {
        alert('该笔记对应的试卷已不存在。');
        return;
    }
    await ensurePaperLoaded(paperId);
    const qs = (allPapers[paperId] && allPapers[paperId].questions) || [];
    const idx = qs.findIndex(q => Number(q.serialNumber) === Number(serialNumber));
    await enterPaperPractice(paperId, 'browse', idx >= 0 ? (idx + 1) : 1);
}

function renderReviewNotesCenter() {
    const panel = document.getElementById('knowledge-view-panel');
    if (!panel) return;
    const allNotes = getAllReviewNotesList();
    if (allNotes.length === 0) {
        panel.innerHTML = `<div class="kv-empty-state">📒 暂无复盘笔记<br>在刷题页点击每题右上角的「✏️ 复盘记录」写下错因标签或心得，即可自动汇总到此处！</div>`;
        return;
    }

    const tagCounts = {};
    allNotes.forEach(n => n.tags.forEach(t => { tagCounts[t] = (tagCounts[t] || 0) + 1; }));
    const sortedTags = Object.entries(tagCounts).sort((a, b) => b[1] - a[1]);

    const kw = notesFilterKw.trim().toLowerCase();
    const filtered = allNotes.filter(n => {
        if (notesFilterTag && !n.tags.includes(notesFilterTag)) return false;
        if (kw) {
            const qObj = getQuestionByPointer(n.paperId, n.serialNumber, null);
            const hay = `${n.paperName} ${n.note} ${n.tags.join(' ')} ${(qObj && getQuestionStem(qObj)) || ''}`.toLowerCase();
            if (!hay.includes(kw)) return false;
        }
        return true;
    });

    panel.innerHTML = `
        <div class="kv-toolbar">
            <div class="hub-pill-list">
                <button type="button" class="hub-pill ${notesFilterTag === '' ? 'active' : ''}" onclick="setNotesFilterTag('')">全部笔记 (${allNotes.length})</button>
                ${sortedTags.map(([t, c]) => `<button type="button" class="hub-pill ${notesFilterTag === t ? 'active' : ''}" onclick="setNotesFilterTag('${escapeHtml(t)}')">🏷️ ${escapeHtml(t)} (${c})</button>`).join('')}
            </div>
            <input type="text" class="kv-search-input" placeholder="🔍 搜索笔记内容 / 题干 / 试卷..." value="${escapeHtml(notesFilterKw)}" oninput="setNotesFilterKw(this.value)">
        </div>
        <div class="kv-card-grid">
            ${filtered.length > 0 ? filtered.map((n, idx) => {
                const qObj = getQuestionByPointer(n.paperId, n.serialNumber, null);
                const stemPreview = qObj ? getQuestionStem(qObj) : '';
                const ansStr = qObj ? getQuestionAnswer(qObj) : '';
                const anaStr = qObj ? getQuestionAnalysis(qObj) : '';
                const dMeta = DOMAIN_META[n.domain] || DOMAIN_META.xingce;
                return `
                <article class="kv-card">
                    <div class="kv-card-head">
                        <div>
                            <span class="kv-badge">${dMeta.icon} ${escapeHtml(n.paperName)} · 第${n.serialNumber}题</span>
                            <div style="display:flex; gap:5px; flex-wrap:wrap; margin-top:6px;">
                                ${n.tags.map(t => `<span class="pm-badge amber">🏷️ ${escapeHtml(t)}</span>`).join('')}
                            </div>
                        </div>
                        <button type="button" class="hub-btn-outline" style="flex-shrink:0;" onclick="jumpToNoteQuestion('${escapeHtml(n.paperId)}', ${Number(n.serialNumber) || 1})">▶ 跳转原题</button>
                    </div>
                    ${n.note ? `<div class="kv-card-body" style="font-weight:600; color:#1e293b;">📝 ${escapeHtml(n.note).replace(/\n/g, '<br>')}</div>` : ''}
                    ${qObj ? `
                        <details style="margin-top:8px;">
                            <summary style="cursor:pointer; font-size:12.5px; color:#2563eb; font-weight:600;">展开查看对应原题与解析</summary>
                            <div class="kv-subblock" style="margin-top:6px;">
                                <div style="font-weight:600; color:#0f172a; margin-bottom:6px;">${escapeHtml(stemPreview)}</div>
                                ${ansStr ? `<div style="font-size:12px; color:#16a34a; font-weight:700; margin-bottom:4px;">标准答案：${escapeHtml(ansStr)}</div>` : ''}
                                ${anaStr ? `<div style="font-size:12.5px; color:#475569; line-height:1.6;">${escapeHtml(anaStr).slice(0, 400).replace(/\n/g, '<br>')}</div>` : ''}
                            </div>
                        </details>
                    ` : ''}
                </article>`;
            }).join('') : '<div class="kv-empty-state">未匹配到相关复盘笔记</div>'}
        </div>`;
}
