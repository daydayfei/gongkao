// 公考通 · 首页大厅 (#home-hub-view)、双视图路由、刷题历史、收藏/笔记聚合与多维零卡顿筛选 (hub.js)
// DOMAIN_META / STORAGE_KEY_KB_MASTERED / getOrgIcon / inferPaperExamKind 由 js/store.js 提供

let activeAppView = 'home'; // 'home' | 'practice' | 'knowledge'
let activeHistoryKey = null;

let hubState = {
    domain: 'xingce',   // 默认首页展示行测（支持 xingce | police | shenlun）
    paperTab: '真题',    // '真题' | '模拟' | '专题'
    paperRegion: '全部', // 真题 Tab 地区筛选：'全部' | '浙江' | '福建' | '国考' 等
    paperYear: '全部',   // 真题 Tab 年份筛选：'全部' 或具体年份字符串
    mockYear: '全部',    // 模考 Tab 年份筛选
    mockFilter: '全部',  // 模考 Tab 分类筛选：'全部' | '含视频精讲' | '副省级' | '地市级' | '行政执法'
    mockModule: '整卷',  // 模考 Tab 模块直刷：'整卷' | '资料分析' | '数量关系' | '言语理解与表达' | '判断推理'
    topicType: '全部',   // 专题 Tab 类型筛选：'全部' | '博主视频精讲' | '专项题库'
    topicModule: '全部', // 专题 Tab 模块筛选
    paperVisibleLimit: 24,
    historyTab: '全部',  // 刷题历史分类 Tab：'全部' | '真题' | '模拟' | '专题' | '随机抽题'
    randomDrawCount: 15, // 底部专项筛选「随机抽练」题量：10 | 15 | 20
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

let hubVideoCollections = null;
let hubVideoCollectionsPromise = null;

function ensureVideoCollectionsLoaded() {
    if (Array.isArray(hubVideoCollections)) return Promise.resolve(hubVideoCollections);
    if (hubVideoCollectionsPromise) return hubVideoCollectionsPromise;
    hubVideoCollectionsPromise = fetch('data/video_links_bank.json')
        .then(r => (r.ok ? r.json() : null))
        .then(d => {
            hubVideoCollections = (d && Array.isArray(d.collections)) ? d.collections : [];
            if (typeof renderHomePaperSectionOnly === 'function') {
                renderHomePaperSectionOnly();
            }
            return hubVideoCollections;
        })
        .catch(() => {
            hubVideoCollections = [];
            return hubVideoCollections;
        });
    return hubVideoCollectionsPromise;
}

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
const IS_PRACTICE_PAGE = /(?:^|\/)practice(?:\.html)?\/?$/i.test(window.location.pathname || '')
    || (typeof document !== 'undefined' && document.body && document.body.classList.contains('view-practice'));
const PRACTICE_QUEUE_SESSION_KEY = 'gkt_practice_queue_v1';

function buildPracticePageUrl(opts = {}) {
    const params = new URLSearchParams();
    if (opts.queue) params.set('queue', '1');
    if (opts.paperId) params.set('paper', opts.paperId);
    if (opts.view) params.set('view', opts.view);
    if (opts.mode) params.set('mode', opts.mode);
    if (opts.q && Number(opts.q) > 1) params.set('q', String(Number(opts.q)));
    if (opts.resume !== undefined && opts.resume !== null) params.set('resume', String(opts.resume));
    const qs = params.toString();
    return qs ? `practice.html?${qs}` : 'practice.html';
}

function launchQueueInPracticePage(paperObj, targetMode, restoreIndex = 1, historyEntry = null) {
    if (IS_PRACTICE_PAGE) return false;
    try {
        sessionStorage.setItem(PRACTICE_QUEUE_SESSION_KEY, JSON.stringify({
            paper: paperObj,
            mode: targetMode || 'practice',
            q: restoreIndex || 1,
            historyEntry: historyEntry || null
        }));
        window.location.href = buildPracticePageUrl({ queue: true, mode: targetMode || 'practice', q: restoreIndex });
        return true;
    } catch (e) {
        console.warn('[PracticeNav] sessionStorage 写入失败，回退页内渲染:', e);
        return false;
    }
}

function syncPracticeUrlParams() {
    if (!IS_PRACTICE_PAGE || typeof history === 'undefined' || !history.replaceState) return;
    try {
        const params = new URLSearchParams();
        if (currentMode === 'wrong') {
            params.set('mode', 'wrong');
        } else if (currentPaperId === 'paper_card_draw' || currentPaperId === 'paper_filtered_view' || currentPaperId === 'paper_flagged_view' || currentPaperId === 'paper_quant_drill') {
            params.set('queue', '1');
            if (currentMode) params.set('mode', currentMode);
        } else if (currentPaperId) {
            params.set('paper', currentPaperId);
            if (currentMode) params.set('mode', currentMode);
        }
        if (currentQuestionIndex > 1) {
            params.set('q', String(currentQuestionIndex));
        }
        const basePath = window.location.pathname || 'practice.html';
        const nextUrl = `${basePath}${params.toString() ? '?' + params.toString() : ''}`;
        history.replaceState(null, '', nextUrl);
    } catch (e) {}
}

function setAppView(view) {
    activeAppView = view;
    document.body.classList.remove('view-home', 'view-practice', 'view-knowledge');
    document.body.classList.add('view-' + view);
    if (view !== 'practice') {
        stopAllTimersAndCountdowns();
        stopTimer();
        if (typeof closeAiTutorDrawer === 'function' && typeof aiTutorState !== 'undefined' && aiTutorState.open) {
            closeAiTutorDrawer();
        }
        if (typeof toggleScratchpad === 'function' && typeof scratchpadState !== 'undefined' && scratchpadState.open) {
            toggleScratchpad(false);
        }
    }
}

async function returnToHomeHub() {
    // 返回首页前更新一次当前刷题历史进度
    if (activeAppView === 'practice') {
        updateActiveHistoryProgress();
    }
    if (IS_PRACTICE_PAGE) {
        window.location.href = 'index.html';
        return;
    }
    setAppView('home');
    // 彻底清空刷题区 DOM，确保首页大厅零题目 DOM、零内存负担
    const qList = document.getElementById('questions-list');
    if (qList) qList.replaceChildren();
    const pgBar = document.getElementById('questions-pagination-bar');
    if (pgBar) pgBar.replaceChildren();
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

function getDomainPaperIds(domainId, { includeModulePools = true, includeCompiled = false, includeArchive = true } = {}) {
    const ids = [];
    for (let pid in allPapers) {
        const p = allPapers[pid];
        if (!p || p.hidden || p.isCardDraw || p._isVirtualFilter || pid === 'paper_filtered_view' || pid === 'paper_flagged_view') continue;
        if (p.domain !== domainId) continue;
        const isCompiled = !!(p._isCompiledRealPaper || (Array.isArray(p.sourcePapers) && p.sourcePapers.length > 0));
        if (isCompiled && !includeCompiled) continue;
        if (p.isModulePool && !includeModulePools) continue;
        if (p.excludeFromPool && !includeArchive) continue;
        ids.push(pid);
    }
    return ids;
}

function formatRealPaperTitle(p) {
    if (!p) return '';
    if (p.year && p.region) {
        const rawLvl = String(p.paperLevel || '').replace(/卷$/, '').trim();
        const lvl = rawLvl ? ` ${rawLvl}` : '';
        return `${p.year}年 ${p.region}${lvl}`;
    }
    return p.name || '';
}

const _yearPoolRawCache = {};
const _domainFilterIndexCache = {};

// 轻量筛选索引加载器：仅 fetch 1 个极简 filter_index.json（不含题干/选项/解析），再叠加本地 customPapers 与运行时补丁
async function loadDomainFilterIndex(domainId) {
    let baseRows = _domainFilterIndexCache[domainId];
    if (!baseRows) {
        try {
            const res = await fetch(`data/${domainId}/filter_index.json`, { cache: 'no-cache' });
            if (res.ok) {
                const raw = await res.json();
                const ptNames = ['real', 'mock', 'teacher'];
                if (raw && Array.isArray(raw.rows)) {
                    const papers = raw.papers || [];
                    const files = raw.files || [];
                    const mods = raw.mods || [];
                    const subs = raw.subs || [];
                    const regions = raw.regions || [];
                    const teachers = raw.teachers || [];
                    const tags = raw.tags || [];
                    const mats = raw.mats || [];
                    baseRows = raw.rows.map(r => {
                        const flags = r[11] || 0;
                        const pid = papers[r[1]] || '';
                        const sn = r[2] || 1;
                        return {
                            id: r[0],
                            paperId: pid,
                            originPaperId: pid,
                            serialNumber: sn,
                            originSerialNumber: sn,
                            dataFile: files[r[3]] || '',
                            domain: domainId,
                            module: mods[r[4]] || '综合',
                            subModule: subs[r[5]] || '',
                            year: r[6] || null,
                            region: regions[r[7]] || '',
                            paperType: ptNames[r[8]] || 'real',
                            teacherId: teachers[r[9]] || null,
                            difficulty: r[10] || null,
                            hasTip: !!(flags & 1),
                            is_multi: !!(flags & 2),
                            hasMat: !!(flags & 4),
                            matKey: mats[r[12]] || '',
                            tags: Array.isArray(r[13]) ? r[13].map(idx => tags[idx]).filter(Boolean) : [],
                            _isIndexItem: true
                        };
                    });
                    _domainFilterIndexCache[domainId] = baseRows;
                }
            }
        } catch (e) {
            console.warn('[FilterIndex] 轻量索引拉取失败，回退至全量加载:', e);
        }
    }

    if (!baseRows) {
        return loadDomainQuestionPool(domainId);
    }

    const patches = (typeof questionPatches !== 'undefined' && questionPatches) ? questionPatches : {};
    const hiddenPids = new Set();
    for (const pid in allPapers) {
        if (allPapers[pid] && allPapers[pid].hidden) hiddenPids.add(pid);
    }

    const pool = [];
    const seenIds = new Set();

    // 1. 纳入内置轻量索引（实时合并 paperOverrides 与 questionPatches，跳过已删除/已隐藏卷）
    const ovMap = (typeof paperOverrides !== 'undefined' && paperOverrides) ? paperOverrides : {};
    for (let i = 0; i < baseRows.length; i++) {
        const it = baseRows[i];
        if (hiddenPids.has(it.paperId)) continue;
        const pKey = it.id || `${it.paperId}_${it.serialNumber}`;
        const patch = patches[pKey] || patches[`${it.paperId}_${it.serialNumber}`];
        if (patch && (patch._deleted || patch.deleted)) continue;
        const ov = ovMap[it.paperId];
        if (ov && ov.hidden) continue;
        seenIds.add(it.id);
        if (patch || ov) {
            pool.push({
                ...it,
                region: (ov && ov.region) || it.region,
                year: (patch && patch.year !== undefined ? patch.year : ((ov && ov.year) || it.year)),
                teacherId: (ov && ov.teacherId !== undefined) ? ov.teacherId : it.teacherId,
                paperType: (ov && ov.paperType) || it.paperType,
                module: (patch && patch.module) || it.module,
                subModule: (patch && patch.subModule !== undefined) ? patch.subModule : it.subModule,
                difficulty: (patch && patch.difficulty !== undefined) ? patch.difficulty : it.difficulty,
                is_multi: (patch && patch.is_multi !== undefined) ? !!patch.is_multi : it.is_multi,
                hasTip: !!(it.hasTip || (patch && (patch.tip || patch.hasTip))),
                tags: (patch && Array.isArray(patch.tags)) ? patch.tags : it.tags
            });
        } else {
            pool.push(it);
        }
    }

    // 2. 实时并入用户在 IndexedDB 自导入的 customPapers（已在内存中，零网络开销）
    for (const pid in allPapers) {
        const p = allPapers[pid];
        if (!p || p.hidden || p.isCardDraw || p._isVirtualFilter || p.domain !== domainId) continue;
        if (!p._isCustom || !Array.isArray(p.questions)) continue;
        for (let idx = 0; idx < p.questions.length; idx++) {
            const rawQ = p.questions[idx];
            if (!rawQ || rawQ._deleted) continue;
            const q = (typeof GKTStore !== 'undefined' && typeof GKTStore.autoClassifyQuestion === 'function')
                ? GKTStore.autoClassifyQuestion({ ...rawQ }, { domain: p.domain, module: p.module, year: p.year, region: p.region })
                : rawQ;
            const sn = q.serialNumber || (idx + 1);
            const qid = String(q.id || `${pid}_${sn}`);
            if (seenIds.has(qid)) continue;
            seenIds.add(qid);
            const mat = (typeof getQuestionMaterial === 'function') ? getQuestionMaterial(q) : null;
            const hasMat = !!mat;
            const matKey = hasMat ? `${pid}|${mat.passageId || String(mat.text || '').slice(0, 24) || (mat.images || []).join(',').slice(0, 24)}` : '';
            pool.push({
                ...q,
                id: qid,
                paperId: pid,
                originPaperId: q.originPaperId || pid,
                serialNumber: sn,
                originSerialNumber: q.originSerialNumber || sn,
                domain: domainId,
                module: q.module || p.module || '综合',
                subModule: q.subModule || '',
                year: q.year || p.year || null,
                region: q.region || p.region || '',
                paperType: q.paperType || p.paperType || (p.teacherId ? 'teacher' : 'mock'),
                teacherId: q.teacherId || p.teacherId || null,
                hasTip: !!(q.hasTip || q.tip),
                hasMat,
                matKey,
                _isIndexItem: false
            });
        }
    }

    return pool;
}

// 按需水合：仅对用户真正选中/抽中的题目列表，按需拉取对应分片 JSON 还原完整题干、材料与解析
async function hydrateQuestionsFromIndex(items) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const needYearPoolFiles = new Set();
    const needRegularPaperIds = new Set();

    items.forEach(it => {
        if (!it || !it._isIndexItem) return;
        const df = it.dataFile || '';
        const pid = it.originPaperId || it.paperId || '';
        const catEntry = (appCatalog || []).find(c => c && c.id === pid);
        if ((catEntry && catEntry.isYearPoolRef) || /\/zhenti\//.test(df)) {
            if (df) needYearPoolFiles.add(df);
        } else if (pid && allPapers[pid]) {
            if (!allPapers[pid]._loaded) needRegularPaperIds.add(pid);
        } else if (df) {
            needYearPoolFiles.add(df);
        }
    });

    const tasks = [];
    if (needRegularPaperIds.size > 0) {
        tasks.push(ensurePapersLoaded(Array.from(needRegularPaperIds)));
    }
    Array.from(needYearPoolFiles).forEach(df => {
        if (_yearPoolRawCache[df]) return;
        tasks.push((async () => {
            try {
                const res = await fetch(df, { cache: 'no-cache' });
                if (res.ok) _yearPoolRawCache[df] = await res.json();
            } catch (e) {}
        })());
    });
    if (tasks.length > 0) await Promise.all(tasks);

    const hydratedList = [];
    const patches = (typeof questionPatches !== 'undefined' && questionPatches) ? questionPatches : {};

    items.forEach(it => {
        if (!it) return;
        if (!it._isIndexItem) {
            hydratedList.push(it);
            return;
        }
        const pid = it.originPaperId || it.paperId || '';
        const sn = it.originSerialNumber || it.serialNumber || 1;
        const df = it.dataFile || '';
        let fullQ = null;

        // 1. 优先从已加载的常规试卷查（先精确按 id 匹配，未命中再回退 serialNumber，防止申论多年份同题号串题）
        const pObj = allPapers[pid];
        if (pObj && Array.isArray(pObj.questions) && pObj.questions.length > 0) {
            if (it.id) {
                fullQ = pObj.questions.find(q => q.id === it.id) || null;
            }
            if (!fullQ) {
                fullQ = pObj.questions.find(q => Number(q.serialNumber) === Number(sn)) || null;
            }
        }

        // 2. 从年度去重池查
        if (!fullQ && df && _yearPoolRawCache[df]) {
            const raw = _yearPoolRawCache[df];
            if (raw && raw.questionsById && raw.questionsById[it.id]) {
                const baseQ = raw.questionsById[it.id];
                const matsById = raw.materialsById || {};
                let matId = baseQ.materialId || null;
                if (!matId && raw.paperDefs && raw.paperDefs[pid]) {
                    const ref = (raw.paperDefs[pid].refs || []).find(r => r && r.id === it.id);
                    if (ref && ref.materialId) matId = ref.materialId;
                }
                const merged = {
                    ...baseQ,
                    serialNumber: sn,
                    paperId: pid,
                    originPaperId: pid,
                    originSerialNumber: sn,
                    module: it.module || baseQ.module,
                    subModule: it.subModule || baseQ.subModule || '',
                    region: it.region || baseQ.region || raw.region || null,
                    year: it.year || baseQ.year || raw.year || null
                };
                if (matId && matsById[matId]) {
                    merged.material = { ...matsById[matId], passageId: matId };
                }
                fullQ = (typeof normalizeQuestionSchema === 'function')
                    ? normalizeQuestionSchema(merged, { id: pid, domain: it.domain || 'xingce' }, sn)
                    : merged;
            }
        }

        if (fullQ) {
            const resolvedSn = fullQ.serialNumber || sn;
            const pKey = fullQ.id || `${pid}_${resolvedSn}`;
            const patch = patches[pKey] || patches[`${pid}_${resolvedSn}`];
            const finalQ = (patch && typeof applyQuestionPatch === 'function')
                ? applyQuestionPatch({ ...fullQ }, patch)
                : (patch ? { ...fullQ, ...patch } : { ...fullQ });
            finalQ.originPaperId = finalQ.originPaperId || pid;
            finalQ.originSerialNumber = fullQ.originSerialNumber || fullQ.serialNumber || sn;
            hydratedList.push(finalQ);
        }
    });

    return hydratedList;
}

async function loadDomainQuestionPool(domainId) {
    // 1. 加载常规原始分片（模块精选、名师卷、自定义卷），优先保留精标 difficulty / hasTip
    const pids = getDomainPaperIds(domainId, { includeModulePools: true, includeCompiled: false, includeArchive: false });
    await ensurePapersLoaded(pids);
    const pool = [];
    const seenIds = new Set();
    const seenStemFp = new Set();

    const makeStemFp = (q) => {
        const clean = String(q.stem || '').replace(/[\s\u3000，。、；：？！“”‘’（）()【】\[\]《》—\-·.,;:?!\"'…_]+/g, '').slice(0, 32);
        return clean.length >= 10 ? `${q.module || ''}|${q.year || ''}|${clean}` : '';
    };

    const pushIfUnique = (qObj) => {
        if (!qObj) return;
        if (typeof GKTStore !== 'undefined' && GKTStore.autoClassifyQuestion) {
            if (!qObj.subModule || !Array.isArray(qObj.tags) || qObj.tags.length === 0) {
                GKTStore.autoClassifyQuestion(qObj);
            }
        }
        const qid = String(qObj.id || '').trim();
        if (qid && seenIds.has(qid)) return;
        const fp = makeStemFp(qObj);
        if (fp && seenStemFp.has(fp)) return;
        if (qid) seenIds.add(qid);
        if (fp) seenStemFp.add(fp);
        pool.push(qObj);
    };

    pids.forEach(pid => {
        const p = allPapers[pid];
        if (!p || !Array.isArray(p.questions)) return;
        p.questions.forEach(q => {
            pushIfUnique({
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

    // 2. 接入 2017–2027 年度去重池（如 data/xingce/zhenti/*.json），按去重母题直接入池、零重复
    const yearPoolFiles = [...new Set(
        (appCatalog || [])
            .filter(c => c && c.domain === domainId && c.isYearPoolRef && c.dataFile)
            .map(c => c.dataFile)
    )];

    if (yearPoolFiles.length > 0) {
        const loadedPools = await Promise.all(yearPoolFiles.map(async (df) => {
            if (_yearPoolRawCache[df]) return _yearPoolRawCache[df];
            try {
                const res = await fetch(df, { cache: 'no-cache' });
                if (!res.ok) return null;
                const json = await res.json();
                _yearPoolRawCache[df] = json;
                return json;
            } catch (e) {
                return null;
            }
        }));

        loadedPools.forEach(data => {
            if (!data || !data.questionsById) return;
            const matsById = data.materialsById || {};
            const qRefLookup = {};
            Object.entries(data.paperDefs || {}).forEach(([defPid, pDef]) => {
                (pDef.refs || []).forEach(ref => {
                    if (ref && ref.id && !qRefLookup[ref.id]) {
                        qRefLookup[ref.id] = {
                            paperId: defPid,
                            serialNumber: ref.serialNumber,
                            materialId: ref.materialId || null,
                            module: ref.module || null
                        };
                    }
                });
            });

            Object.values(data.questionsById).forEach(baseQ => {
                if (!baseQ || !baseQ.id) return;
                const refInfo = qRefLookup[baseQ.id];
                const origPid = (refInfo && refInfo.paperId) || data.poolId || 'zhenti_pool';
                const origSn = (refInfo && refInfo.serialNumber) || 1;
                const matId = (refInfo && refInfo.materialId) || baseQ.materialId;
                const hydrated = {
                    ...baseQ,
                    serialNumber: origSn,
                    paperId: origPid,
                    originPaperId: origPid,
                    originSerialNumber: origSn,
                    module: (refInfo && refInfo.module) || baseQ.module,
                    paperType: baseQ.paperType || 'real',
                    region: baseQ.region || data.region || null,
                    year: baseQ.year || data.year || null
                };
                if (matId && matsById[matId]) {
                    hydrated.material = matsById[matId];
                }
                const norm = (typeof normalizeQuestionSchema === 'function')
                    ? normalizeQuestionSchema(hydrated, { id: origPid, domain: domainId }, origSn)
                    : hydrated;
                pushIfUnique(norm);
            });
        });
    }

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
    // 智能关键词归并兜底：将自导入模考卷里的细分子题型（如“几何公式类-平面图形”“给完工时间型”）归入标准二级模块
    if (domainId === 'xingce') {
        if (moduleName === '数量关系') {
            if (/牛吃草/.test(s)) return '牛吃草问题';
            if (/工程|完工|效率比例/.test(s)) return '工程问题';
            if (/行程|相遇|追及|行船|钟表|火车/.test(s)) return '行程问题';
            if (/利润|折扣|计费|经济/.test(s)) return '经济利润';
            if (/概率|排列|组合/.test(s)) return '排列组合与概率';
            if (/几何|图形|三角形|圆形|立体/.test(s)) return '几何问题';
            if (/最值|最不利|构造|统筹/.test(s)) return '最值与构造';
            if (/数列|数推/.test(s)) return '数字推理';
            if (/周期|日期|星期|容斥|集合|年龄|溶液|浓度|植树/.test(s)) return '周期日期与其他';
            if (/方程|和差|倍比|计算/.test(s)) return '和差倍比与方程';
        } else if (moduleName === '资料分析') {
            if (/综合/.test(s)) return '综合分析';
            if (/比重/.test(s)) return '比重问题';
            if (/平均|倍数/.test(s)) return '平均数与倍数';
            if (/增长量/.test(s)) return '增长量';
            if (/增长率|增速|增幅/.test(s)) return '增长率';
            if (/基期|现期/.test(s)) return '现期与基期';
            if (/简单|比较|读数/.test(s)) return '简单计算';
        } else if (moduleName === '判断推理') {
            if (/空间|立体|六面体|截面|视图|重构|拼合/.test(s)) return '空间图推';
            if (/图推|图形|平面/.test(s)) return '平面图推';
            if (/定义/.test(s)) return '定义判断';
            if (/类比/.test(s)) return '类比推理';
            if (/逻辑|论证|削弱|加强|翻译|推理|排列|结论|真假/.test(s)) return '逻辑判断';
        }
    }
    return s;
}

// ========================================================
// 3. 刷题历史管理（最多保留最近 10 条，随本地与云端同步）
// ========================================================
function inferHistorySourceType(entry) {
    if (!entry) return '专题';
    if (entry.sourceType) return entry.sourceType;
    if (entry.mode === 'wrong' || entry.key === 'wrong_center') return 'wrong';
    if (entry.paperId === 'paper_flagged_view') return 'flagged';
    if (entry.paperId === 'paper_card_draw' || entry.paperId === 'paper_filtered_view' || entry.filterState) return 'random';
    const p = entry.paperId ? allPapers[entry.paperId] : null;
    if (p) return inferPaperExamKind(p);
    return '专题';
}

function recordPracticeHistory(entry) {
    if (!entry || !entry.key) return;
    activeHistoryKey = entry.key;
    const now = Date.now();
    const record = {
        key: entry.key,
        title: entry.title || '刷题练习',
        domain: entry.domain || hubState.domain || 'xingce',
        mode: entry.mode || currentMode || 'practice',
        sourceType: inferHistorySourceType(entry),
        paperId: entry.paperId || currentPaperId,
        filterState: entry.filterState || null,
        currentIndex: Math.max(1, Number(entry.currentIndex) || 1),
        total: Math.max(0, Number(entry.total) || 0),
        updatedAt: now
    };
    const next = (practiceHistory || []).filter(h => h && h.key !== record.key);
    next.unshift(record);
    practiceHistory = (typeof GKTStore !== 'undefined' && GKTStore.trimPracticeHistoryPerCategory)
        ? GKTStore.trimPracticeHistoryPerCategory(next, 10, allPapers)
        : next.slice(0, 40);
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
    // 置顶最近一次刷题记录（按分类各自保留 10 条）
    const next = [item, ...practiceHistory.filter(h => h !== item)];
    practiceHistory = (typeof GKTStore !== 'undefined' && GKTStore.trimPracticeHistoryPerCategory)
        ? GKTStore.trimPracticeHistoryPerCategory(next, 10, allPapers)
        : next.slice(0, 40);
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
    if (item.paperId === 'paper_card_draw') {
        if (allPapers['paper_card_draw'] && Array.isArray(allPapers['paper_card_draw'].questions) && allPapers['paper_card_draw'].questions.length > 0) {
            await enterPaperPractice('paper_card_draw', item.mode || 'practice', item.currentIndex);
            return;
        }
        if (typeof openCardDrawModal === 'function') {
            openCardDrawModal();
            return;
        }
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
    const flaggedPaper = {
        id: vId,
        name: title,
        domain: hubState.domain,
        total: qs.length,
        questions: qs,
        category: '收藏',
        _loaded: true,
        _isVirtualFilter: true
    };
    const histEntry = {
        key: onlyCurrentDomain ? `flagged_${hubState.domain}` : 'flagged_all',
        title,
        domain: hubState.domain,
        mode: 'browse',
        paperId: vId,
        currentIndex: restoreIndex || 1,
        total: qs.length
    };
    if (!IS_PRACTICE_PAGE && launchQueueInPracticePage(flaggedPaper, 'browse', restoreIndex, histEntry)) {
        return;
    }
    allPapers[vId] = flaggedPaper;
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
    recordPracticeHistory({ ...histEntry, currentIndex: currentQuestionIndex });
    syncPracticeUrlParams();
}

async function enterWrongPractice(restoreIndex = 1) {
    const activeWrongs = getActiveWrongsList();
    if (activeWrongs.length === 0) {
        alert('当前暂无未掌握错题！去刷题或模考后再来复习吧。');
        return;
    }
    if (!IS_PRACTICE_PAGE) {
        window.location.href = buildPracticePageUrl({ mode: 'wrong', q: restoreIndex });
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
    syncPracticeUrlParams();
}

async function enterPaperModulePractice(paperId, moduleName, customTitle = '') {
    const paper = await ensurePaperLoaded(paperId);
    if (!paper) {
        alert('未找到对应试卷数据，请稍后重试。');
        return;
    }
    const targetMod = String(moduleName || '').trim();
    const qs = (paper.questions || []).filter(q => {
        if (!targetMod || targetMod === '整卷') return true;
        const m = String(q.module || '').trim();
        return m === targetMod || (targetMod === '言语理解' && m.includes('言语'));
    });
    if (qs.length === 0) {
        alert(`《${paper.name}》中暂未找到「${targetMod}」模块题目。`);
        return;
    }
    const safeModSlug = targetMod.replace(/\s+/g, '_');
    const vId = `mod_${paperId}_${safeModSlug}`;
    const vTitle = customTitle || `${paper.name} · ${targetMod}（${qs.length}题）`;
    const virtualPaper = {
        id: vId,
        name: vTitle,
        domain: paper.domain || 'xingce',
        module: targetMod,
        paperType: paper.paperType || 'mock',
        examKind: inferPaperExamKind(paper),
        region: paper.region || '国考',
        year: paper.year || 2027,
        total: qs.length,
        questions: qs.map((q, i) => ({ ...q, serialNumber: q.serialNumber || (i + 1) }))
    };
    const histEntry = {
        key: `paper_${vId}`,
        title: vTitle,
        domain: virtualPaper.domain,
        mode: 'practice',
        sourceType: '专题',
        paperId: vId,
        total: qs.length
    };
    if (!IS_PRACTICE_PAGE && launchQueueInPracticePage(virtualPaper, 'practice', 1, histEntry)) {
        return;
    }
    allPapers[vId] = virtualPaper;
    userAnswers[vId] = userAnswers[vId] || {};
    answerTimestamps[vId] = answerTimestamps[vId] || {};
    multiSubmitted[vId] = multiSubmitted[vId] || {};
    flaggedQuestions[vId] = flaggedQuestions[vId] || {};
    questionTimeSpent[vId] = questionTimeSpent[vId] || {};
    enterPracticeViewUI();
    currentMode = 'practice';
    await switchPaper(vId, true);
    recordPracticeHistory({ ...histEntry, currentIndex: currentQuestionIndex });
    syncPracticeUrlParams();
}

async function enterPaperPractice(paperId, targetMode = null, restoreIndex = 1) {
    const safeCurMode = (currentMode === 'browse' || currentMode === 'practice' || currentMode === 'exam') ? currentMode : 'practice';
    if (!IS_PRACTICE_PAGE) {
        const nextMode = targetMode || safeCurMode;
        window.location.href = buildPracticePageUrl({ paperId, mode: nextMode, q: restoreIndex });
        return;
    }
    const paper = await ensurePaperLoaded(paperId);
    if (!paper) return;
    if (DOMAIN_META[paper.domain]) {
        hubState.domain = paper.domain;
        updateDomainNavActiveUI();
    }
    enterPracticeViewUI();
    if (targetMode && (targetMode !== 'quant_drill' || paperId === 'paper_quant_drill' || paper.module === '数量关系')) {
        currentMode = targetMode;
    } else {
        currentMode = safeCurMode;
    }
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
    syncPracticeUrlParams();
}

// ========================================================
// 5. 首页大厅与独立刷题页 (practice.html) 初始化
// ========================================================
async function initUnifiedDomainHub() {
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

    const urlParams = new URLSearchParams(window.location.search);
    const launchPaperId = urlParams.get('paper');
    const launchView = urlParams.get('view');
    const launchMode = urlParams.get('mode');
    const launchQ = Math.max(1, parseInt(urlParams.get('q') || '1', 10) || 1);
    const launchQueue = urlParams.get('queue');
    const resumeIdx = urlParams.get('resume');

    // 独立刷题页 practice.html 启动分支
    if (IS_PRACTICE_PAGE) {
        setAppView('practice');
        if (launchQueue === '1') {
            try {
                const raw = sessionStorage.getItem(PRACTICE_QUEUE_SESSION_KEY);
                if (raw) {
                    const payload = JSON.parse(raw);
                    if (payload && payload.paper && payload.paper.id && Array.isArray(payload.paper.questions)) {
                        const p = payload.paper;
                        allPapers[p.id] = p;
                        userAnswers[p.id] = userAnswers[p.id] || {};
                        answerTimestamps[p.id] = answerTimestamps[p.id] || {};
                        multiSubmitted[p.id] = multiSubmitted[p.id] || {};
                        flaggedQuestions[p.id] = flaggedQuestions[p.id] || {};
                        questionTimeSpent[p.id] = questionTimeSpent[p.id] || {};
                        const targetMode = launchMode || payload.mode || 'practice';
                        currentMode = targetMode;
                        await switchPaper(p.id, true);
                        await switchMode(targetMode);
                        const qIdx = launchQ > 1 ? launchQ : (Number(payload.q) || 1);
                        if (qIdx > 1 && qIdx <= p.questions.length) {
                            updateFocusCard(qIdx, false);
                        }
                        if (payload.historyEntry) {
                            recordPracticeHistory({ ...payload.historyEntry, mode: currentMode, currentIndex: currentQuestionIndex });
                        }
                        if (p.cardDrawMode === 'exam' && targetMode === 'practice') {
                            startSprintCountdown();
                        }
                        syncPracticeUrlParams();
                        return;
                    }
                }
            } catch (e) {
                console.warn('[PracticeNav] 恢复临时题单失败:', e);
            }
        }
        if (launchMode === 'wrong' || launchView === 'wrong') {
            await enterWrongPractice(launchQ);
            return;
        }
        if (launchView === 'flagged') {
            await enterFlaggedPractice(false, launchQ);
            return;
        }
        if (resumeIdx !== null && resumeIdx !== '' && !isNaN(Number(resumeIdx))) {
            await resumePracticeHistory(Number(resumeIdx));
            return;
        }
        if (launchPaperId && allPapers[launchPaperId]) {
            await enterPaperPractice(launchPaperId, launchMode || null, launchQ);
            return;
        }
        // 无参数兜底加载上次试卷
        const fallbackPid = allPapers[currentPaperId] ? currentPaperId : ((appCatalog[0] && appCatalog[0].id) || Object.keys(allPapers)[0]);
        if (fallbackPid) {
            await enterPaperPractice(fallbackPid, launchMode || null, launchQ);
            return;
        }
        window.location.href = 'index.html';
        return;
    }

    // 首页大厅 index.html：兼容旧书签参数自动重定向到 practice.html
    if (launchPaperId && allPapers[launchPaperId]) {
        window.location.replace(buildPracticePageUrl({ paperId: launchPaperId, mode: launchMode || null, q: launchQ }));
        return;
    }
    if (launchView === 'wrong') {
        window.location.replace(buildPracticePageUrl({ mode: 'wrong', q: launchQ }));
        return;
    }
    if (launchView === 'flagged') {
        window.location.replace(buildPracticePageUrl({ view: 'flagged', q: launchQ }));
        return;
    }
    if (resumeIdx !== null && resumeIdx !== '' && !isNaN(Number(resumeIdx))) {
        window.location.replace(buildPracticePageUrl({ resume: Number(resumeIdx) }));
        return;
    }

    setAppView('home');
    updateDomainNavActiveUI();
    syncImportTeacherOptions();
    syncImportModuleOptions();

    if (launchView === 'notes') {
        await openReviewNotesCenter();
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
    hubState.paperYear = '全部';
    hubState.paperRegionsExpanded = false;
    hubState.filterRegionsExpanded = false;
    hubState.paperVisibleLimit = 24;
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
    hubState.paperVisibleLimit = 24;
    if (tab !== '真题') {
        hubState.paperRegion = '全部';
        hubState.paperYear = '全部';
    }
    if (tab === '专题') {
        ensureVideoCollectionsLoaded();
    }
    renderHomePaperSectionOnly();
}

function setHubPaperRegion(rg) {
    hubState.paperRegion = rg;
    hubState.paperYear = '全部';
    hubState.paperVisibleLimit = 24;
    renderHomePaperSectionOnly();
}

function setHubPaperYear(yr) {
    hubState.paperYear = String(yr || '全部');
    hubState.paperVisibleLimit = 24;
    renderHomePaperSectionOnly();
}

function setHubMockYear(yr) {
    hubState.mockYear = String(yr || '全部');
    hubState.paperVisibleLimit = 24;
    renderHomePaperSectionOnly();
}

function setHubMockFilter(flt) {
    hubState.mockFilter = String(flt || '全部');
    hubState.paperVisibleLimit = 24;
    renderHomePaperSectionOnly();
}

function setHubMockModule(mod) {
    hubState.mockModule = String(mod || '整卷');
    renderHomePaperSectionOnly();
}

function setHubTopicType(t) {
    hubState.topicType = String(t || '全部');
    renderHomePaperSectionOnly();
}

function setHubTopicModule(m) {
    hubState.topicModule = String(m || '全部');
    renderHomePaperSectionOnly();
}

function loadMoreHubRealPapers(step) {
    if (step === 'all') {
        hubState.paperVisibleLimit = 9999;
    } else {
        hubState.paperVisibleLimit = (hubState.paperVisibleLimit || 24) + (Number(step) || 48);
    }
    renderHomePaperSectionOnly(true);
}

function getRegionBadgeMeta(region) {
    const r = String(region || '').trim().replace(/(?:省|市|自治区|特别行政区|省考)$/g, '');
    const map = {
        '浙江': { abbr: '浙', cls: 'rb-zj' },
        '国考': { abbr: '国', cls: 'rb-gk' },
        '全国': { abbr: '国', cls: 'rb-gk' },
        '福建': { abbr: '闽', cls: 'rb-fj' },
        '联考': { abbr: '联', cls: 'rb-indigo' },
        '北京': { abbr: '京', cls: 'rb-gk' },
        '天津': { abbr: '津', cls: 'rb-zj' },
        '上海': { abbr: '沪', cls: 'rb-zj' },
        '重庆': { abbr: '渝', cls: 'rb-amber' },
        '河北': { abbr: '冀', cls: 'rb-indigo' },
        '山西': { abbr: '晋', cls: 'rb-amber' },
        '辽宁': { abbr: '辽', cls: 'rb-zj' },
        '吉林': { abbr: '吉', cls: 'rb-fj' },
        '黑龙江': { abbr: '黑', cls: 'rb-indigo' },
        '江苏': { abbr: '苏', cls: 'rb-indigo' },
        '安徽': { abbr: '皖', cls: 'rb-fj' },
        '江西': { abbr: '赣', cls: 'rb-fj' },
        '山东': { abbr: '鲁', cls: 'rb-indigo' },
        '河南': { abbr: '豫', cls: 'rb-amber' },
        '湖北': { abbr: '鄂', cls: 'rb-zj' },
        '湖南': { abbr: '湘', cls: 'rb-gk' },
        '广东': { abbr: '粤', cls: 'rb-amber' },
        '海南': { abbr: '琼', cls: 'rb-fj' },
        '四川': { abbr: '川', cls: 'rb-amber' },
        '贵州': { abbr: '黔', cls: 'rb-fj' },
        '云南': { abbr: '滇', cls: 'rb-fj' },
        '陕西': { abbr: '陕', cls: 'rb-gk' },
        '甘肃': { abbr: '甘', cls: 'rb-amber' },
        '青海': { abbr: '青', cls: 'rb-zj' },
        '内蒙古': { abbr: '蒙', cls: 'rb-fj' },
        '广西': { abbr: '桂', cls: 'rb-fj' },
        '西藏': { abbr: '藏', cls: 'rb-indigo' },
        '宁夏': { abbr: '宁', cls: 'rb-indigo' },
        '新疆': { abbr: '新', cls: 'rb-amber' },
        '新疆兵团': { abbr: '兵', cls: 'rb-indigo' },
        '深圳': { abbr: '深', cls: 'rb-zj' },
        '广州': { abbr: '穗', cls: 'rb-amber' },
        '公安联考': { abbr: '警', cls: 'rb-gk' },
        '选调': { abbr: '选', cls: 'rb-indigo' },
        '香港': { abbr: '港', cls: 'rb-gk' },
        '澳门': { abbr: '澳', cls: 'rb-fj' },
        '台湾': { abbr: '台', cls: 'rb-zj' }
    };
    if (map[r]) return map[r];
    if (!r) return { abbr: '真', cls: 'rb-default' };
    const palette = ['rb-zj', 'rb-gk', 'rb-fj', 'rb-indigo', 'rb-amber'];
    let hash = 0;
    for (let i = 0; i < r.length; i++) hash = (hash * 31 + r.charCodeAt(i)) >>> 0;
    return { abbr: r.slice(0, 1), cls: palette[hash % palette.length] };
}

function getPaperRegionRank(region) {
    const r = String(region || '').trim();
    if (r === '国考') return 1;
    if (r === '浙江') return 2;
    if (r === '福建') return 3;
    return 99;
}

function getPaperLevelRank(level, name) {
    const lv = String(level || name || '').trim();
    if (/A[类卷]/i.test(lv)) return 1;
    if (/B[类卷]/i.test(lv)) return 2;
    if (/C[类卷]/i.test(lv)) return 3;
    if (/D[类卷]/i.test(lv)) return 4;
    if (/副省/.test(lv)) return 1;
    if (/地市/.test(lv)) return 2;
    if (/行政执法/.test(lv)) return 3;
    if (/省市/.test(lv)) return 1;
    if (/县[乡级]/.test(lv)) return 2;
    if (/乡镇/.test(lv)) return 3;
    if (/通用|统考/.test(lv)) return 4;
    return 50;
}

function compareRealPapers(a, b) {
    const yearDiff = (Number(b.year) || 0) - (Number(a.year) || 0);
    if (yearDiff !== 0) return yearDiff;
    const regDiff = getPaperRegionRank(a.region) - getPaperRegionRank(b.region);
    if (regDiff !== 0) return regDiff;
    const lvDiff = getPaperLevelRank(a.paperLevel, a.name) - getPaperLevelRank(b.paperLevel, b.name);
    if (lvDiff !== 0) return lvDiff;
    return String(a.name || a.id || '').localeCompare(String(b.name || b.id || ''), 'zh-CN');
}

function buildHomePaperSectionInnerHtml() {
    const dMeta = DOMAIN_META[hubState.domain] || DOMAIN_META.xingce;
    const cardPids = getDomainPaperIds(hubState.domain, { includeModulePools: false, includeCompiled: true });
    const allCardPapers = cardPids.map(pid => allPapers[pid]).filter(Boolean);

    const realPapers = allCardPapers
        .filter(p => inferPaperExamKind(p) === '真题')
        .sort(compareRealPapers);
    const mockPapers = allCardPapers
        .filter(p => inferPaperExamKind(p) === '模拟')
        .sort((a, b) => {
            const ya = Number(a.year) || 0;
            const yb = Number(b.year) || 0;
            if (yb !== ya) return yb - ya;
            const sa = typeof extractPaperSeasonNum === 'function' ? extractPaperSeasonNum(a.name) : 0;
            const sb = typeof extractPaperSeasonNum === 'function' ? extractPaperSeasonNum(b.name) : 0;
            if (sb !== sa) return sb - sa;
            return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
        });
    const topicPapers = allCardPapers
        .filter(p => inferPaperExamKind(p) === '专题');

    const pinnedRegions = (hubState.domain === 'xingce' || hubState.domain === 'shenlun')
        ? ['全部', '国考', '浙江', '福建']
        : ['全部', '浙江'];
    const extraRegions = [];
    realPapers.forEach(p => {
        if (p.region && !pinnedRegions.includes(p.region) && !extraRegions.includes(p.region)) {
            extraRegions.push(p.region);
        }
    });
    extraRegions.sort((a, b) => a.localeCompare(b, 'zh-CN'));
    const baseRegions = [...pinnedRegions, ...extraRegions];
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
        const regionFiltered = activePaperRegion === '全部'
            ? realPapers
            : realPapers.filter(p => p.region === activePaperRegion);

        const availYears = [...new Set(regionFiltered.map(p => p.year).filter(Boolean))].sort((a, b) => b - a);
        const activePaperYear = (hubState.paperYear && hubState.paperYear !== '全部' && availYears.includes(Number(hubState.paperYear)))
            ? String(hubState.paperYear)
            : '全部';

        const yearBarHtml = availYears.length > 1
            ? `<div class="home-paper-region-bar" style="margin-top:4px;">
                <span class="home-paper-region-label">年份筛选</span>
                <div class="home-paper-region-pills">
                    <button type="button" class="home-paper-region-pill ${activePaperYear === '全部' ? 'active' : ''}" onclick="setHubPaperYear('全部')">全部</button>
                    ${availYears.map(yr => `<button type="button" class="home-paper-region-pill ${activePaperYear === String(yr) ? 'active' : ''}" onclick="setHubPaperYear('${yr}')">${yr}</button>`).join('')}
                </div>
            </div>`
            : '';

        // 省份标签全部直接展开，不做折叠隐藏
        paperRegionBarHtml = `
        <div class="home-paper-region-bar">
            <span class="home-paper-region-label">地区筛选</span>
            <div class="home-paper-region-pills">
                ${baseRegions.map(rg => `<button type="button" class="home-paper-region-pill ${activePaperRegion === rg ? 'active' : ''}" onclick="setHubPaperRegion('${escapeHtml(rg)}')">${escapeHtml(rg)}</button>`).join('')}
            </div>
        </div>${yearBarHtml}`;

        const shownReals = activePaperYear === '全部'
            ? regionFiltered
            : regionFiltered.filter(p => String(p.year) === activePaperYear);

        if (shownReals.length > 0) {
            const limit = Math.max(24, Number(hubState.paperVisibleLimit) || 24);
            const slicedReals = shownReals.slice(0, limit);
            paperGridHtml = slicedReals.map(p => {
                const rawDisplay = formatRealPaperTitle(p);
                const smart = typeof formatSmartPaperDisplay === 'function'
                    ? formatSmartPaperDisplay({ ...p, name: rawDisplay })
                    : { title: rawDisplay, levelBadge: null };
                const lvlPillHtml = smart.levelBadge
                    ? `<span class="paper-lvl-pill ${smart.levelBadge.cls}">${escapeHtml(smart.levelBadge.text)}</span>`
                    : '';
                const totalCnt = p.total || (p.questions && p.questions.length) || 0;
                const doneCnt = (userAnswers && userAnswers[p.id])
                    ? Object.values(userAnswers[p.id]).filter(a => Array.isArray(a) && a.length > 0).length
                    : 0;
                const badge = getRegionBadgeMeta(p.region);
                const countStr = p.fullTotal && totalCnt < p.fullTotal
                    ? `${totalCnt}/${p.fullTotal} 题`
                    : `${totalCnt} 题`;
                const progressHtml = doneCnt > 0
                    ? `<span class="home-paper-done">已做 ${doneCnt}/${totalCnt}</span>`
                    : (p.missingNote
                        ? `<span class="home-paper-tag" style="background:#e0f2fe; color:#0369a1;">${escapeHtml(p.missingNote)}</span>`
                        : '');
                return `
                <button type="button" class="home-paper-item real-item" onclick="enterPaperPractice('${p.id}')" title="${escapeHtml(p.name)}">
                    <span class="region-circle-badge ${badge.cls}" aria-hidden="true">${escapeHtml(badge.abbr)}</span>
                    <div class="home-paper-body">
                        <div class="home-paper-name">${escapeHtml(smart.title)}</div>
                        <div class="home-paper-meta">
                            <span style="display:inline-flex; align-items:center; gap:5px; flex-wrap:wrap;">${lvlPillHtml}${progressHtml}</span>
                            <span>${countStr}</span>
                        </div>
                    </div>
                </button>`;
            }).join('');
            if (shownReals.length > slicedReals.length) {
                const remain = shownReals.length - slicedReals.length;
                paperGridHtml += `
                <div class="home-paper-loadmore-row">
                    <button type="button" class="home-paper-loadmore-btn" onclick="loadMoreHubRealPapers(48)">展开更多（已显示 ${slicedReals.length} / 共 ${shownReals.length} 套，剩余 ${remain} 套）▾</button>
                    <button type="button" class="home-paper-loadmore-btn secondary" onclick="loadMoreHubRealPapers('all')">全部展开</button>
                </div>`;
            }
        } else {
            paperGridHtml = `
            <div class="home-paper-empty">
                暂无套卷，<a href="manage.html?tab=import" style="color:var(--primary); font-weight:700; text-decoration:none;">去导入</a>
            </div>`;
        }
    } else if (activePaperTab === '模拟') {
        const mockYears = [...new Set(mockPapers.map(p => p.year).filter(Boolean))].sort((a, b) => b - a);
        const activeMockYear = (hubState.mockYear && hubState.mockYear !== '全部' && mockYears.includes(Number(hubState.mockYear)))
            ? String(hubState.mockYear)
            : '全部';
        const activeMockFilter = hubState.mockFilter || '全部';
        const activeMockModule = hubState.mockModule || '整卷';
        const videoMockCnt = mockPapers.filter(p => p.hasVideo).length;

        const mockFilterOpts = ['全部', ...(videoMockCnt > 0 ? ['含视频精讲'] : []), '副省级', '地市级', '行政执法'];
        const mockModOpts = hubState.domain === 'xingce'
            ? ['整卷', '资料分析', '数量关系', '言语理解与表达', '判断推理']
            : ['整卷'];

        paperRegionBarHtml = `
        ${mockYears.length > 1 ? `<div class="home-paper-region-bar">
            <span class="home-paper-region-label">年份筛选</span>
            <div class="home-paper-region-pills">
                <button type="button" class="home-paper-region-pill ${activeMockYear === '全部' ? 'active' : ''}" onclick="setHubMockYear('全部')">全部</button>
                ${mockYears.map(yr => `<button type="button" class="home-paper-region-pill ${activeMockYear === String(yr) ? 'active' : ''}" onclick="setHubMockYear('${yr}')">${yr}</button>`).join('')}
            </div>
        </div>` : ''}
        <div class="home-paper-region-bar" style="margin-top:4px;">
            <span class="home-paper-region-label">分类筛选</span>
            <div class="home-paper-region-pills">
                ${mockFilterOpts.map(opt => {
                    const lbl = opt === '含视频精讲' ? `🎬 含视频精讲 (${videoMockCnt})` : opt;
                    return `<button type="button" class="home-paper-region-pill ${activeMockFilter === opt ? 'active' : ''}" onclick="setHubMockFilter('${escapeHtml(opt)}')">${escapeHtml(lbl)}</button>`;
                }).join('')}
            </div>
        </div>
        ${mockModOpts.length > 1 ? `<div class="home-paper-region-bar" style="margin-top:4px;">
            <span class="home-paper-region-label">专项直刷</span>
            <div class="home-paper-region-pills">
                ${mockModOpts.map(m => {
                    const shortLabel = m === '言语理解与表达' ? '只刷言语' : (m === '整卷' ? '整卷模考' : `只刷${m}`);
                    return `<button type="button" class="home-paper-region-pill ${activeMockModule === m ? 'active' : ''}" onclick="setHubMockModule('${escapeHtml(m)}')">${escapeHtml(shortLabel)}</button>`;
                }).join('')}
            </div>
        </div>` : ''}`;

        const filteredMocks = mockPapers.filter(p => {
            if (activeMockYear !== '全部' && String(p.year) !== activeMockYear) return false;
            if (activeMockFilter === '含视频精讲' && !p.hasVideo) return false;
            if (activeMockFilter === '副省级' && !(p.name || '').includes('副省')) return false;
            if (activeMockFilter === '地市级' && !(p.name || '').includes('地市')) return false;
            if (activeMockFilter === '行政执法' && !(p.name || '').includes('执法')) return false;
            return true;
        });

        if (filteredMocks.length > 0) {
            const limit = Math.max(24, Number(hubState.paperVisibleLimit) || 24);
            const slicedMocks = filteredMocks.slice(0, limit);
            paperGridHtml = slicedMocks.map(p => {
                const smart = typeof formatSmartPaperDisplay === 'function'
                    ? formatSmartPaperDisplay(p)
                    : { title: p.name.replace(/全量题库与答案/g, '').trim() || p.name, levelBadge: null };
                const orgObj = p.teacherId ? getMergedTeachers().find(t => t.id === p.teacherId) : null;
                const lvlPill = smart.levelBadge
                    ? `<span class="paper-lvl-pill ${smart.levelBadge.cls}">${escapeHtml(smart.levelBadge.text)}</span>`
                    : '';
                let badgeHtml = orgObj
                    ? `<span class="home-paper-tag" style="background:#eff6ff; color:#1d4ed8;">${escapeHtml(orgObj.name)}</span>`
                    : (lvlPill || `<span class="paper-lvl-pill">模考</span>`);
                if (p.hasVideo && activeMockFilter === '含视频精讲') {
                    badgeHtml = `${lvlPill}<span class="paper-lvl-pill lvl-video">精讲</span>`;
                }
                const clickAction = activeMockModule !== '整卷'
                    ? `enterPaperModulePractice('${p.id}', '${escapeHtml(activeMockModule)}')`
                    : `enterPaperPractice('${p.id}')`;
                const countHint = activeMockModule !== '整卷'
                    ? `直刷${activeMockModule === '言语理解与表达' ? '言语' : activeMockModule} →`
                    : `${p.total || (p.questions && p.questions.length) || 0} 题`;
                return `
                <button type="button" class="home-paper-item" onclick="${clickAction}" title="${escapeHtml(p.name)}">
                    <div class="home-paper-name">${escapeHtml(smart.title)}</div>
                    <div class="home-paper-meta">
                        <span style="display:inline-flex; align-items:center; gap:4px; flex-wrap:wrap;">${badgeHtml}</span>
                        <span>${escapeHtml(countHint)}</span>
                    </div>
                </button>`;
            }).join('');
            if (filteredMocks.length > slicedMocks.length) {
                const remain = filteredMocks.length - slicedMocks.length;
                paperGridHtml += `
                <div class="home-paper-loadmore-row">
                    <button type="button" class="home-paper-loadmore-btn" onclick="loadMoreHubRealPapers(48)">展开更多（已显示 ${slicedMocks.length} / 共 ${filteredMocks.length} 套，剩余 ${remain} 套）▾</button>
                    <button type="button" class="home-paper-loadmore-btn secondary" onclick="loadMoreHubRealPapers('all')">全部展开</button>
                </div>`;
            }
        } else {
            paperGridHtml = `
            <div class="home-paper-empty">
                当前筛选下暂无模拟卷，试试切换其他条件
            </div>`;
        }
    } else {
        if (hubVideoCollections === null) ensureVideoCollectionsLoaded();
        const vCols = (hubState.domain === 'xingce' && Array.isArray(hubVideoCollections)) ? hubVideoCollections : [];
        const activeTopicType = hubState.topicType || '全部';
        const activeTopicMod = hubState.topicModule || '全部';
        const topicModOpts = hubState.domain === 'xingce'
            ? ['全部', '资料分析', '数量关系', '言语理解', '判断推理', '常识/政治']
            : ['全部'];

        paperRegionBarHtml = `
        <div class="home-paper-region-bar">
            <span class="home-paper-region-label">专题类型</span>
            <div class="home-paper-region-pills">
                ${['全部', '博主视频精讲', '专项题库'].map(t => {
                    const lbl = t === '博主视频精讲' ? `博主视频精讲 (${vCols.length})` : t;
                    return `<button type="button" class="home-paper-region-pill ${activeTopicType === t ? 'active' : ''}" onclick="setHubTopicType('${escapeHtml(t)}')">${escapeHtml(lbl)}</button>`;
                }).join('')}
            </div>
        </div>
        ${topicModOpts.length > 1 ? `<div class="home-paper-region-bar" style="margin-top:4px;">
            <span class="home-paper-region-label">模块筛选</span>
            <div class="home-paper-region-pills">
                ${topicModOpts.map(m => `<button type="button" class="home-paper-region-pill ${activeTopicMod === m ? 'active' : ''}" onclick="setHubTopicModule('${escapeHtml(m)}')">${escapeHtml(m)}</button>`).join('')}
            </div>
        </div>` : ''}`;

        const matchTopicMod = (modText) => {
            if (activeTopicMod === '全部') return true;
            const t = String(modText || '');
            if (activeTopicMod === '常识/政治') return t.includes('常识') || t.includes('政治');
            return t.includes(activeTopicMod);
        };

        let videoBlocksHtml = '';
        if (activeTopicType === '全部' || activeTopicType === '博主视频精讲') {
            const shownCols = vCols.filter(c => matchTopicMod(c.module));
            videoBlocksHtml = shownCols.map(col => {
                const items = Array.isArray(col.items) ? col.items : [];
                const totalQs = items.reduce((acc, it) => acc + (Number(it.count) || 0), 0);
                const years = [...new Set(items.map(it => it.year).filter(Boolean))].sort((a, b) => b - a);
                const renderItemPill = (it) => `
                    <button type="button" class="creator-season-pill" onclick="enterPaperModulePractice('${escapeHtml(it.paperId)}', '${escapeHtml(it.module || col.module)}', '${escapeHtml(it.label)}（${escapeHtml(col.creatorName)}精讲）')">
                        <span class="creator-season-name">${escapeHtml(it.season ? `第${it.season}季` : it.label)}</span>
                        <span class="creator-season-cnt">${it.count || 20}题</span>
                    </button>`;
                let bodyGridHtml = '';
                if (years.length > 1) {
                    bodyGridHtml = `<div class="creator-year-groups">${years.map(yr => {
                        const yrItems = items.filter(it => it.year === yr).sort((a, b) => (b.season || 0) - (a.season || 0));
                        return `
                        <div class="creator-year-row">
                            <span class="creator-year-label">${yr}年</span>
                            <div class="creator-season-grid">${yrItems.map(renderItemPill).join('')}</div>
                        </div>`;
                    }).join('')}</div>`;
                } else {
                    const yrPrefix = years.length === 1 ? `<span class="creator-year-label">${years[0]}年</span>` : '';
                    bodyGridHtml = yrPrefix
                        ? `<div class="creator-year-groups"><div class="creator-year-row">${yrPrefix}<div class="creator-season-grid">${items.map(renderItemPill).join('')}</div></div></div>`
                        : `<div class="creator-season-grid">${items.map(renderItemPill).join('')}</div>`;
                }
                return `
                <div class="creator-collection-card is-video">
                    <div class="creator-collection-head">
                        <div class="creator-collection-title">
                            <strong>${escapeHtml(col.title)}</strong>
                        </div>
                        <div class="creator-collection-badges">
                            <span class="home-paper-tag home-paper-video-tag">${escapeHtml(col.module || '综合')}</span>
                            <span class="creator-collection-meta">${items.length}期 · ${totalQs}题</span>
                        </div>
                    </div>
                    ${bodyGridHtml}
                </div>`;
            }).join('');
        }

        let topicHtml = '';
        if (activeTopicType === '全部' || activeTopicType === '专项题库') {
            const filteredTopics = topicPapers.filter(p => matchTopicMod(`${p.module || ''} ${p.name || ''}`));
            // 按老师/来源自动归组，与上方「博主视频精讲」采用完全一致的合集卡片布局
            const groupsMap = new Map();
            const mergedTeachers = getMergedTeachers();
            filteredTopics.forEach(p => {
                const teacherObj = p.teacherId ? mergedTeachers.find(t => t.id === p.teacherId) : null;
                const gKey = teacherObj ? `teacher_${teacherObj.id}` : `mod_${p.module || '专项'}`;
                const gTitle = teacherObj ? `${teacherObj.name} · 专项题库` : `${p.module || '行测'} · 专项题库`;
                const gMod = p.module || (teacherObj && teacherObj.module) || '综合';
                if (!groupsMap.has(gKey)) {
                    groupsMap.set(gKey, { title: gTitle, module: gMod, papers: [] });
                }
                groupsMap.get(gKey).papers.push(p);
            });

            topicHtml = Array.from(groupsMap.values()).map(g => {
                const totalQs = g.papers.reduce((acc, p) => acc + (p.total || (p.questions && p.questions.length) || 0), 0);
                const pillsHtml = g.papers.map(p => {
                    const cleanTitle = p.name.replace(/2027年度?|2027年?|全量题库与答案/g, '').trim() || p.name;
                    const cnt = p.total || (p.questions && p.questions.length) || 0;
                    return `
                    <button type="button" class="creator-season-pill" onclick="enterPaperPractice('${p.id}')">
                        <span class="creator-season-name">${escapeHtml(cleanTitle)}</span>
                        <span class="creator-season-cnt">${cnt}题</span>
                    </button>`;
                }).join('');
                return `
                <div class="creator-collection-card is-topic">
                    <div class="creator-collection-head">
                        <div class="creator-collection-title">
                            <strong>${escapeHtml(g.title)}</strong>
                        </div>
                        <div class="creator-collection-badges">
                            <span class="home-paper-tag" style="background:#fef3c7; color:#b45309;">${escapeHtml(g.module)}</span>
                            <span class="creator-collection-meta">${g.papers.length}套 · ${totalQs}题</span>
                        </div>
                    </div>
                    <div class="creator-season-grid">${pillsHtml}</div>
                </div>`;
            }).join('');

            if (activeTopicMod === '全部') {
                topicHtml += `
                <div class="creator-collection-card is-knowledge">
                    <div class="creator-collection-head">
                        <div class="creator-collection-title">
                            <strong>背诵与素材库</strong>
                        </div>
                        <div class="creator-collection-badges">
                            <span class="home-paper-tag" style="background:#dcfce7; color:#166534;">背诵 / 素材</span>
                        </div>
                    </div>
                    <div class="creator-season-grid">
                        <button type="button" class="creator-season-pill" onclick="openKnowledgeView('${hubState.domain}')">
                            <span class="creator-season-name">${escapeHtml(dMeta.knowledgeLabel)}</span>
                            <span class="creator-season-cnt">进入 →</span>
                        </button>
                    </div>
                </div>`;
            }
        }

        paperGridHtml = videoBlocksHtml + topicHtml;
        if (!paperGridHtml) {
            paperGridHtml = `<div class="home-paper-empty">该模块下暂无专题合集，后续在广场添加新博主后将自动汇入此处</div>`;
        }
    }

    const topicTotalCnt = topicPapers.length + 1 + ((hubState.domain === 'xingce' && Array.isArray(hubVideoCollections)) ? hubVideoCollections.length : 0);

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
                    专题 <span class="home-paper-tab-cnt">${topicTotalCnt}</span>
                </button>
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <a href="manage.html?tab=papers" class="hub-btn-outline" style="text-decoration:none;">题库与机构管理</a>
            </div>
        </div>
        ${paperRegionBarHtml}
        <div class="home-paper-grid">
            ${paperGridHtml}
        </div>
        <div class="home-resize-handle-right" data-home-resize="left-w" title="左右拖动调节左栏宽度（双击恢复默认）"></div>
        <div class="home-resize-handle-bottom" data-home-resize="left-h" title="上下拖动调节左栏高度（双击恢复默认）"><span></span></div>
        <div class="home-resize-handle-corner" data-home-resize="left-both" title="拖拽右下角同步调节左栏宽高（双击恢复默认）"></div>`;
}

// 绑定试卷列表触底自动加载，兼顾手动点击「展开更多」且保持滚动条原地不动
function bindHomePaperGridAutoLoad(card) {
    if (!card) return;
    const grid = card.querySelector('.home-paper-grid');
    if (!grid || !grid.querySelector('.home-paper-loadmore-row')) return;
    let loading = false;
    let lastTop = grid.scrollTop;
    grid.addEventListener('scroll', () => {
        const curTop = grid.scrollTop;
        const scrollingDown = curTop > lastTop;
        lastTop = curTop;
        if (loading || !scrollingDown || curTop <= 20) return;
        if (curTop + grid.clientHeight >= grid.scrollHeight - 48) {
            loading = true;
            loadMoreHubRealPapers(48);
        }
    }, { passive: true });
}

// 切换试卷 Tab 或地区时仅局部重绘试卷卡片区，绝不触发 loadDomainQuestionPool() 全量扫题池
function renderHomePaperSectionOnly(preserveScroll = false) {
    const card = document.getElementById('home-paper-section-card');
    if (!card) return;
    const oldGrid = card.querySelector('.home-paper-grid');
    const prevScrollTop = (preserveScroll && oldGrid) ? oldGrid.scrollTop : 0;
    const prevWinY = preserveScroll ? window.scrollY : 0;

    card.innerHTML = buildHomePaperSectionInnerHtml();

    if (preserveScroll) {
        const newGrid = card.querySelector('.home-paper-grid');
        if (newGrid) newGrid.scrollTop = prevScrollTop;
        if (Math.abs(window.scrollY - prevWinY) > 2) window.scrollTo(0, prevWinY);
    }
    requestAnimationFrame(() => bindHomePaperGridAutoLoad(card));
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

// 点击首页「顺序全刷（XX 题）」时按需拉取命中题目的完整题干并进入刷题页
async function startFilteredPractice(targetMode = null, restoreIndex = 1) {
    const pool = await loadDomainFilterIndex(hubState.domain);
    const filteredIndex = filterPoolByState(pool);
    currentFilteredPool = filteredIndex;
    if (filteredIndex.length === 0) {
        alert('当前筛选条件下暂无题目，请放宽条件后重试！');
        return;
    }

    let toHydrate = filteredIndex;
    if (filteredIndex.length > 300) {
        const ok = confirm(`当前筛选共命中 ${filteredIndex.length} 题，全量拉取会加载过多试卷分片。建议先按模块/年份/地区缩小范围或点击右侧「随机抽练」。\n\n是否先加载前 200 题开始顺序刷题？`);
        if (!ok) return;
        toHydrate = filteredIndex.slice(0, 200);
    }

    const hydrated = await hydrateQuestionsFromIndex(toHydrate);
    if (hydrated.length === 0) {
        alert('题目加载失败，请刷新页面重试！');
        return;
    }

    const queueQuestions = hydrated.map((q, idx) => ({
        ...q,
        serialNumber: idx + 1
    }));

    const baseTitle = buildFilterQueueTitle();
    const fullTitle = `${baseTitle}（${queueQuestions.length}题）`;
    const vPaperId = 'paper_filtered_view';
    const nextMode = targetMode || (currentMode === 'wrong' ? 'practice' : 'practice');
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
    const filteredPaperObj = {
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
    const histEntry = {
        key: 'filter_' + JSON.stringify(filterSnapshot),
        title: fullTitle,
        domain: hubState.domain,
        mode: nextMode,
        paperId: vPaperId,
        filterState: filterSnapshot,
        currentIndex: restoreIndex || 1,
        total: queueQuestions.length
    };
    if (!IS_PRACTICE_PAGE && launchQueueInPracticePage(filteredPaperObj, nextMode, restoreIndex, histEntry)) {
        return;
    }
    allPapers[vPaperId] = filteredPaperObj;
    userAnswers[vPaperId] = userAnswers[vPaperId] || {};
    answerTimestamps[vPaperId] = answerTimestamps[vPaperId] || {};
    multiSubmitted[vPaperId] = multiSubmitted[vPaperId] || {};
    flaggedQuestions[vPaperId] = flaggedQuestions[vPaperId] || {};
    questionTimeSpent[vPaperId] = questionTimeSpent[vPaperId] || {};

    enterPracticeViewUI();
    currentMode = nextMode;
    await switchPaper(vPaperId, true);
    if (restoreIndex > 1 && restoreIndex <= queueQuestions.length) {
        updateFocusCard(restoreIndex, false);
    }
    recordPracticeHistory({ ...histEntry, currentIndex: currentQuestionIndex });
    syncPracticeUrlParams();
}

function setHubRandomDrawCount(n) {
    hubState.randomDrawCount = Number(n) || 15;
    renderHomeHubView();
}

async function startCardDrawFromCurrentFilter() {
    const pool = (currentFilteredPool && currentFilteredPool.length > 0)
        ? currentFilteredPool.slice()
        : filterPoolByState(await loadDomainFilterIndex(hubState.domain));
    if (pool.length === 0) {
        alert('当前筛选条件下暂无可用题目！');
        return;
    }
    const allowedCounts = hubState.domain === 'shenlun' ? [3, 5, 10] : [10, 15, 20];
    const defaultDrawCnt = hubState.domain === 'shenlun' ? 5 : 15;
    const chosenCnt = allowedCounts.includes(Number(hubState.randomDrawCount)) ? Number(hubState.randomDrawCount) : defaultDrawCnt;
    const wantCount = Math.min(chosenCnt, pool.length);
    const hasMaterials = hubState.module === '资料分析' || pool.some(q => !!(q.hasMat || (q.material && (q.material.text || (q.material.images && q.material.images.length)))));
    const sampledIndex = (typeof smartSampleQuestions === 'function')
        ? smartSampleQuestions(pool, wantCount, { preferUnanswered: true, keepMaterialIntact: hasMaterials })
        : pool.slice(0, wantCount);

    const hydrated = await hydrateQuestionsFromIndex(sampledIndex);
    const selectedQuestions = hydrated.map((q, idx) => ({
        ...q,
        originPaperId: q.originPaperId || q.paperId,
        originSerialNumber: q.originSerialNumber || q.serialNumber,
        serialNumber: idx + 1
    }));

    const paperId = 'paper_card_draw';
    const drawTitle = `专项随机抽练 · ${buildFilterQueueTitle()} (${selectedQuestions.length}题)`;
    const drawPaperObj = {
        id: paperId,
        name: drawTitle,
        domain: hubState.domain,
        total: selectedQuestions.length,
        questions: selectedQuestions,
        category: '抽卡',
        isCardDraw: true,
        cardDrawMode: 'practice',
        _loaded: true
    };
    const drawHistEntry = {
        key: `card_draw_filter_${hubState.domain}_${hubState.module || 'all'}_${hubState.subModule || 'all'}`,
        title: drawTitle,
        domain: hubState.domain,
        mode: 'practice',
        sourceType: 'random',
        paperId: paperId,
        currentIndex: 1,
        total: selectedQuestions.length
    };
    if (!IS_PRACTICE_PAGE && launchQueueInPracticePage(drawPaperObj, 'practice', 1, drawHistEntry)) {
        return;
    }
    allPapers[paperId] = drawPaperObj;
    userAnswers[paperId] = {};
    answerTimestamps[paperId] = {};
    multiSubmitted[paperId] = {};
    flaggedQuestions[paperId] = {};
    questionTimeSpent[paperId] = {};
    questionNotes[paperId] = {};
    examSubmitted[paperId] = false;

    enterPracticeViewUI();
    await switchPaper(paperId, true);
    await switchMode('practice');
    recordPracticeHistory(drawHistEntry);
    syncPracticeUrlParams();
}

const HOME_PLAN_COLORS = [
    { id: 'blue', label: '基础夯实', hex: '#2563eb', soft: '#dbeafe' },
    { id: 'purple', label: '专项刷题', hex: '#7c3aed', soft: '#ede9fe' },
    { id: 'amber', label: '套卷模考', hex: '#d97706', soft: '#fef3c7' },
    { id: 'green', label: '查漏补缺', hex: '#059669', soft: '#d1fae5' },
    { id: 'red', label: '考前冲刺', hex: '#dc2626', soft: '#fee2e2' }
];

const homeGoalCalState = {
    open: false,
    dragging: false,
    dragStart: '',
    dragEnd: '',
    selStart: '',
    selEnd: '',
    draftColor: 'blue',
    draftTitle: ''
};

function getResolvedGoalMeta() {
    if (typeof GKTStore === 'undefined') return null;
    const snap = GKTStore.readUserDataSnapshot();
    const goal = snap.profileGoal || {};
    if (!goal.examName && !goal.examDate) return null;
    const msPerDay = 1000 * 60 * 60 * 24;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const fmtDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    let startObj = null;
    let targetObj = null;
    if (goal.examDate) {
        targetObj = new Date(goal.examDate + 'T00:00:00');
        if (goal.startDate) startObj = new Date(goal.startDate + 'T00:00:00');
        else if (goal.updatedAt) { startObj = new Date(goal.updatedAt); startObj.setHours(0, 0, 0, 0); }
        if (!startObj || isNaN(startObj.getTime()) || startObj.getTime() >= targetObj.getTime()) {
            startObj = new Date(Math.min(today.getTime(), targetObj.getTime() - 90 * msPerDay));
            startObj.setHours(0, 0, 0, 0);
        }
    }
    return {
        goal,
        today,
        todayStr: fmtDate(today),
        startObj,
        startStr: startObj ? fmtDate(startObj) : '',
        targetObj,
        targetStr: targetObj ? fmtDate(targetObj) : ''
    };
}

function getStudyPlansList() {
    if (typeof GKTStore === 'undefined') return [];
    const snap = GKTStore.readUserDataSnapshot();
    return Array.isArray(snap.studyPlans) ? snap.studyPlans : [];
}

function getNormalizedRange(a, b) {
    if (!a && !b) return ['', ''];
    if (!b) return [a, a];
    if (!a) return [b, b];
    return a <= b ? [a, b] : [b, a];
}

function countDaysInclusive(s, e) {
    if (!s || !e) return 0;
    const d1 = new Date(s + 'T00:00:00');
    const d2 = new Date(e + 'T00:00:00');
    return Math.max(1, Math.round((d2.getTime() - d1.getTime()) / (1000 * 60 * 60 * 24)) + 1);
}

function buildHomeGoalCalendarHtml() {
    if (!homeGoalCalState.open) return '';
    const meta = getResolvedGoalMeta();
    const activity = (typeof GKTStore !== 'undefined' && GKTStore.ensureDailyActivityInitialized)
        ? (GKTStore.ensureDailyActivityInitialized() || {})
        : {};
    const plans = getStudyPlansList();

    // 生成从备考起始月到考试目标月的全部月份列表（最多 12 个月，保证大局全览不卡顿）
    const now = new Date();
    let fromY = (meta && meta.startObj) ? meta.startObj.getFullYear() : now.getFullYear();
    let fromM = (meta && meta.startObj) ? meta.startObj.getMonth() : now.getMonth();
    let toY = (meta && meta.targetObj) ? meta.targetObj.getFullYear() : now.getFullYear();
    let toM = (meta && meta.targetObj) ? meta.targetObj.getMonth() : now.getMonth() + 2;

    const months = [];
    let cy = fromY, cm = fromM;
    while ((cy < toY || (cy === toY && cm <= toM)) && months.length < 12) {
        months.push({ y: cy, m: cm });
        cm++;
        if (cm > 11) { cm = 0; cy++; }
    }
    if (months.length === 0) months.push({ y: now.getFullYear(), m: now.getMonth() });

    const todayStr = meta ? meta.todayStr : '';
    const startStr = meta ? meta.startStr : '';
    const targetStr = meta ? meta.targetStr : '';
    const [selA, selB] = getNormalizedRange(homeGoalCalState.selStart, homeGoalCalState.selEnd);

    const colorMap = {};
    HOME_PLAN_COLORS.forEach(c => { colorMap[c.id] = c; });

    let totalActiveDays = 0;
    const monthCardsHtml = months.map(({ y, m }) => {
        const firstDay = new Date(y, m, 1);
        const daysInMonth = new Date(y, m + 1, 0).getDate();
        const startOffset = (firstDay.getDay() + 6) % 7;
        const cells = [];
        for (let i = 0; i < startOffset; i++) {
            cells.push('<div class="hgc-mcell empty"></div>');
        }
        for (let d = 1; d <= daysInMonth; d++) {
            const key = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            const rec = activity[key] || null;
            const ans = (rec && rec.answered) || 0;
            const notes = (rec && rec.notes) || 0;
            const lessons = (rec && rec.lessons) || 0;
            const isActive = (ans + notes + lessons) > 0;
            const inSpan = (!startStr || key >= startStr) && (!targetStr || key <= targetStr);
            if (isActive && inSpan) totalActiveDays++;

            const isToday = key === todayStr;
            const isStart = key === startStr;
            const isTarget = key === targetStr;
            const isSelected = selA && selB && key >= selA && key <= selB;

            // 查找覆盖该日的阶段规划（取最后一条展示顶部色条）
            const matchedPlans = plans.filter(p => p.start && p.end && key >= p.start && key <= p.end);
            const topPlan = matchedPlans.length > 0 ? matchedPlans[matchedPlans.length - 1] : null;
            const pColor = topPlan ? (colorMap[topPlan.color] || HOME_PLAN_COLORS[0]) : null;

            const cls = ['hgc-mcell'];
            if (!inSpan) cls.push('out-span');
            if (isActive) cls.push('is-active');
            if (isToday) cls.push('is-today');
            if (isStart) cls.push('is-start');
            if (isTarget) cls.push('is-target');
            if (isSelected) cls.push('is-selected');

            const barStyle = pColor ? `style="--plan-hex:${pColor.hex}; --plan-soft:${pColor.soft};"` : '';
            const planBarHtml = pColor ? `<span class="hgc-plan-bar"></span>` : '';
            const dotHtml = isActive ? `<span class="hgc-mdot"></span>` : '';
            const markHtml = isTarget ? '<span class="hgc-mtag exam">考</span>' : (isStart ? '<span class="hgc-mtag start">起</span>' : '');

            const tips = [key];
            if (isTarget) tips.push('考试日');
            if (isStart) tips.push('备考起点');
            if (matchedPlans.length > 0) tips.push('规划：' + matchedPlans.map(p => p.title).join(' / '));
            if (isActive) tips.push(`刷题${ans}道`);

            cells.push(`
                <div class="${cls.join(' ')}" data-date="${key}" ${barStyle} title="${escapeHtml(tips.join(' · '))}"
                     onpointerdown="onGoalCalPointerDown('${key}', event)"
                     onpointerenter="onGoalCalPointerEnter('${key}')">
                    ${planBarHtml}
                    <span class="hgc-mday">${d}</span>
                    ${markHtml}
                    ${dotHtml}
                </div>`);
        }
        return `
            <div class="hgc-month-card">
                <div class="hgc-month-card-title">${y}年 ${m + 1}月</div>
                <div class="hgc-mweekdays"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>
                <div class="hgc-mgrid">${cells.join('')}</div>
            </div>`;
    }).join('');

    const cols = months.length <= 2 ? months.length : (months.length === 3 ? 3 : 4);

    // 选定区间后的行内规划编辑器
    let editorHtml = '';
    if (selA && selB) {
        const spanDays = countDaysInclusive(selA, selB);
        const rangeLabel = selA === selB ? `${selA}（单日）` : `${selA} ~ ${selB}（${spanDays} 天）`;
        const presetsHtml = HOME_PLAN_COLORS.map(c => `
            <button type="button" class="hgc-preset-pill ${homeGoalCalState.draftColor === c.id ? 'active' : ''}"
                    style="--c-hex:${c.hex}; --c-soft:${c.soft};"
                    onclick="pickGoalPlanPreset('${c.id}', '${c.label}')">
                <i style="background:${c.hex};"></i>${c.label}
            </button>`).join('');
        editorHtml = `
            <div class="hgc-plan-editor">
                <div class="hgc-plan-editor-top">
                    <span class="hgc-plan-range-badge">${rangeLabel}</span>
                    <div class="hgc-preset-list">${presetsHtml}</div>
                </div>
                <div class="hgc-plan-editor-row">
                    <input type="text" id="hgc-plan-title-input" class="hgc-plan-input"
                           value="${escapeHtml(homeGoalCalState.draftTitle)}"
                           placeholder="输入该阶段目标或当日任务（如：主攻资料分析+数量 / 第一次模考）..."
                           oninput="homeGoalCalState.draftTitle = this.value"
                           onkeydown="if(event.key==='Enter'){ event.preventDefault(); saveGoalStudyPlan(); }">
                    <button type="button" class="btn btn-sm btn-primary" onclick="saveGoalStudyPlan()">保存规划</button>
                    <button type="button" class="btn btn-sm" onclick="clearGoalCalSelection()">取消</button>
                </div>
            </div>`;
    }

    // 已有阶段规划列表
    const plansListHtml = plans.length > 0 ? `
        <div class="hgc-plans-list">
            ${plans.map(p => {
                const c = colorMap[p.color] || HOME_PLAN_COLORS[0];
                const dCnt = countDaysInclusive(p.start, p.end);
                const rangeTxt = p.start === p.end ? p.start.slice(5) : `${p.start.slice(5)}~${p.end.slice(5)}`;
                return `
                    <div class="hgc-plan-chip" style="border-color:${c.soft}; background:${c.soft}40;" onclick="highlightGoalPlanRange('${p.start}', '${p.end}')">
                        <span class="hgc-plan-chip-dot" style="background:${c.hex};"></span>
                        <span class="hgc-plan-chip-title">${escapeHtml(p.title)}</span>
                        <span class="hgc-plan-chip-date">${rangeTxt} · ${dCnt}天</span>
                        <button type="button" class="hgc-plan-chip-del" onclick="event.stopPropagation(); deleteGoalStudyPlan('${escapeHtml(p.id)}')" title="删除规划">×</button>
                    </div>`;
            }).join('')}
        </div>` : '';

    return `
        <div class="home-goal-calendar" id="home-goal-calendar-panel">
            <div class="hgc-multi-grid" style="--hgc-cols:${cols};">
                ${monthCardsHtml}
            </div>
            ${editorHtml}
            ${plansListHtml}
            <div class="hgc-foot">
                <span>全程共 <strong>${months.length}</strong> 个月 · 已打卡 <strong>${totalActiveDays}</strong> 天 · 拖拽或点击日期可规划阶段目标</span>
                <div class="hgc-legend">
                    <span><i class="hgc-leg-dot active"></i>已打卡</span>
                    <span><i class="hgc-leg-dot today"></i>今日</span>
                    <span><i class="hgc-leg-dot exam"></i>考试日</span>
                </div>
            </div>
        </div>`;
}

function updateGoalCalDragVisuals() {
    const panel = document.getElementById('home-goal-calendar-panel');
    if (!panel) return;
    const [a, b] = getNormalizedRange(homeGoalCalState.dragStart, homeGoalCalState.dragEnd);
    panel.querySelectorAll('.hgc-mcell[data-date]').forEach(el => {
        const d = el.dataset.date;
        el.classList.toggle('is-selected', Boolean(a && b && d >= a && d <= b));
    });
}

function onGoalCalPointerDown(dateStr, ev) {
    if (ev && ev.button !== 0) return;
    homeGoalCalState.dragging = true;
    homeGoalCalState.dragStart = dateStr;
    homeGoalCalState.dragEnd = dateStr;
    updateGoalCalDragVisuals();
}

function onGoalCalPointerEnter(dateStr) {
    if (!homeGoalCalState.dragging) return;
    homeGoalCalState.dragEnd = dateStr;
    updateGoalCalDragVisuals();
}

window.addEventListener('pointerup', () => {
    if (!homeGoalCalState.dragging) return;
    homeGoalCalState.dragging = false;
    const [a, b] = getNormalizedRange(homeGoalCalState.dragStart, homeGoalCalState.dragEnd);
    homeGoalCalState.selStart = a;
    homeGoalCalState.selEnd = b;
    refreshHomeGoalCalendarPanel();
    setTimeout(() => {
        document.getElementById('hgc-plan-title-input')?.focus();
    }, 30);
});

function pickGoalPlanPreset(colorId, label) {
    homeGoalCalState.draftColor = colorId;
    if (!homeGoalCalState.draftTitle || HOME_PLAN_COLORS.some(c => c.label === homeGoalCalState.draftTitle)) {
        homeGoalCalState.draftTitle = label;
    }
    refreshHomeGoalCalendarPanel();
    const inp = document.getElementById('hgc-plan-title-input');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
}

function clearGoalCalSelection() {
    homeGoalCalState.selStart = '';
    homeGoalCalState.selEnd = '';
    homeGoalCalState.draftTitle = '';
    refreshHomeGoalCalendarPanel();
}

function highlightGoalPlanRange(s, e) {
    homeGoalCalState.selStart = s;
    homeGoalCalState.selEnd = e;
    refreshHomeGoalCalendarPanel();
}

function saveGoalStudyPlan() {
    const [a, b] = getNormalizedRange(homeGoalCalState.selStart, homeGoalCalState.selEnd);
    if (!a || !b) return;
    const inp = document.getElementById('hgc-plan-title-input');
    const title = ((inp ? inp.value : homeGoalCalState.draftTitle) || '').trim();
    if (!title) {
        if (window.GKTUI) GKTUI.showToast('请输入规划内容或点击上方阶段预设', 'warn');
        inp?.focus();
        return;
    }
    const plans = getStudyPlansList().slice();
    plans.push({
        id: 'plan_' + Date.now(),
        start: a,
        end: b,
        title,
        color: homeGoalCalState.draftColor || 'blue',
        updatedAt: Date.now()
    });
    plans.sort((x, y) => String(x.start).localeCompare(String(y.start)));
    GKTStore.saveUserDataPatch({ studyPlans: plans });
    GKTStore.pushCloudProgress({ studyPlans: plans }).catch(() => {});
    homeGoalCalState.selStart = '';
    homeGoalCalState.selEnd = '';
    homeGoalCalState.draftTitle = '';
    refreshHomeGoalCalendarPanel();
    if (window.GKTUI) GKTUI.showToast('阶段规划已保存', 'success');
}

function deleteGoalStudyPlan(planId) {
    const plans = getStudyPlansList().filter(p => p.id !== planId);
    const delPatch = { [planId]: Date.now() };
    GKTStore.saveUserDataPatch((latest) => ({
        studyPlans: plans,
        deletedPlanIds: { ...(latest.deletedPlanIds || {}), ...delPatch }
    }));
    GKTStore.pushCloudProgress({ studyPlans: plans }).catch(() => {});
    refreshHomeGoalCalendarPanel();
}

function refreshHomeGoalCalendarPanel() {
    const slot = document.getElementById('home-goal-calendar-slot');
    if (slot) slot.innerHTML = buildHomeGoalCalendarHtml();
    const btn = document.getElementById('btn-home-goal-cal');
    if (btn) {
        btn.classList.toggle('active', homeGoalCalState.open);
        btn.textContent = homeGoalCalState.open ? '收起全局日历 ▴' : '全局日历 ▾';
    }
}

function toggleHomeGoalCalendar() {
    homeGoalCalState.open = !homeGoalCalState.open;
    if (!homeGoalCalState.open) {
        homeGoalCalState.selStart = '';
        homeGoalCalState.selEnd = '';
    }
    refreshHomeGoalCalendarPanel();
}

function setHubHistoryTab(tab) {
    hubState.historyTab = tab || '全部';
    const box = document.getElementById('home-history-section');
    if (box) {
        box.innerHTML = buildHomeHistorySectionInnerHtml();
    }
}

const HOME_RIGHT_LAYOUT_KEY = 'gkt_home_right_layout_v1';
let homeRightLayout = {
    rightWidth: null,       // px (240..720)
    shortcutsHeight: null,  // px (56..240)
    historyHeight: null,    // px (220..960)
    leftPaperHeight: null   // px (260..1100)
};

try {
    const savedLayout = JSON.parse(localStorage.getItem(HOME_RIGHT_LAYOUT_KEY) || 'null');
    if (savedLayout && typeof savedLayout === 'object') {
        if (Number.isFinite(Number(savedLayout.rightWidth)) && Number(savedLayout.rightWidth) >= 240) {
            homeRightLayout.rightWidth = Math.round(Number(savedLayout.rightWidth));
        }
        if (Number.isFinite(Number(savedLayout.shortcutsHeight)) && Number(savedLayout.shortcutsHeight) >= 52) {
            homeRightLayout.shortcutsHeight = Math.round(Number(savedLayout.shortcutsHeight));
        }
        if (Number.isFinite(Number(savedLayout.historyHeight)) && Number(savedLayout.historyHeight) >= 200) {
            homeRightLayout.historyHeight = Math.round(Number(savedLayout.historyHeight));
        }
        if (Number.isFinite(Number(savedLayout.leftPaperHeight)) && Number(savedLayout.leftPaperHeight) >= 240) {
            homeRightLayout.leftPaperHeight = Math.round(Number(savedLayout.leftPaperHeight));
        }
    }
} catch (e) {}

function saveHomeRightLayout() {
    try {
        localStorage.setItem(HOME_RIGHT_LAYOUT_KEY, JSON.stringify(homeRightLayout));
    } catch (e) {}
}

function hasCustomHomeRightLayout() {
    return !!(homeRightLayout.rightWidth || homeRightLayout.shortcutsHeight || homeRightLayout.historyHeight || homeRightLayout.leftPaperHeight);
}

function getShortcutsDensityMode(h) {
    if (!h) return 'normal';
    if (h < 84) return 'compact';
    if (h >= 140) return 'tall';
    return 'normal';
}

function applyHomeRightLayoutToDom() {
    const grid = document.getElementById('home-top-grid');
    if (grid) {
        if (homeRightLayout.rightWidth) {
            grid.style.setProperty('--home-right-w', `${homeRightLayout.rightWidth}px`);
            grid.classList.add('has-custom-right-w');
        } else {
            grid.style.removeProperty('--home-right-w');
            grid.classList.remove('has-custom-right-w');
        }
    }
    const scCard = document.getElementById('home-right-shortcuts-card');
    if (scCard) {
        if (homeRightLayout.shortcutsHeight) {
            scCard.style.height = `${homeRightLayout.shortcutsHeight}px`;
            scCard.dataset.density = getShortcutsDensityMode(homeRightLayout.shortcutsHeight);
        } else {
            scCard.style.height = '';
            scCard.dataset.density = 'normal';
        }
    }
    const histCard = document.getElementById('home-right-history-card');
    if (histCard) {
        if (homeRightLayout.historyHeight) {
            histCard.style.height = `${homeRightLayout.historyHeight}px`;
            histCard.classList.add('has-custom-height');
        } else {
            histCard.style.height = '';
            histCard.classList.remove('has-custom-height');
        }
    }
    const leftPaperCard = document.getElementById('home-paper-section-card');
    if (leftPaperCard) {
        if (homeRightLayout.leftPaperHeight) {
            leftPaperCard.style.height = `${homeRightLayout.leftPaperHeight}px`;
            leftPaperCard.classList.add('has-custom-height');
        } else {
            leftPaperCard.style.height = '';
            leftPaperCard.classList.remove('has-custom-height');
        }
    }
    const resetBtn = document.getElementById('btn-home-layout-reset');
    if (resetBtn) {
        resetBtn.style.display = hasCustomHomeRightLayout() ? 'inline-flex' : 'none';
    }
}

function resetHomeRightLayout(scope = 'all') {
    if (scope === 'width') homeRightLayout.rightWidth = null;
    else if (scope === 'shortcuts') homeRightLayout.shortcutsHeight = null;
    else if (scope === 'history') homeRightLayout.historyHeight = null;
    else if (scope === 'leftPaper') homeRightLayout.leftPaperHeight = null;
    else {
        homeRightLayout.rightWidth = null;
        homeRightLayout.shortcutsHeight = null;
        homeRightLayout.historyHeight = null;
        homeRightLayout.leftPaperHeight = null;
    }
    saveHomeRightLayout();
    applyHomeRightLayoutToDom();
}

function alignRightHistoryToLeftCol() {
    const leftCol = document.querySelector('#home-top-grid .home-primary-col');
    const scCard = document.getElementById('home-right-shortcuts-card');
    const histCard = document.getElementById('home-right-history-card');
    if (!leftCol || !scCard || !histCard) return;
    const leftH = leftCol.getBoundingClientRect().height;
    const scH = scCard.getBoundingClientRect().height;
    const gap = 14;
    const targetH = Math.max(220, Math.min(960, Math.round(leftH - scH - gap)));
    homeRightLayout.historyHeight = targetH;
    saveHomeRightLayout();
    applyHomeRightLayoutToDom();
}

(function initHomeRightResizeController() {
    if (typeof document === 'undefined' || window.__gktHomeResizeBound) return;
    window.__gktHomeResizeBound = true;

    let dragState = null;
    let tipEl = null;

    function showSizeTip(x, y, text) {
        if (!tipEl) {
            tipEl = document.createElement('div');
            tipEl.className = 'home-resize-size-tip';
            document.body.appendChild(tipEl);
        }
        tipEl.textContent = text;
        tipEl.style.left = `${Math.min(window.innerWidth - 150, Math.max(12, x + 12))}px`;
        tipEl.style.top = `${Math.min(window.innerHeight - 40, Math.max(12, y - 34))}px`;
        tipEl.style.display = 'block';
    }

    function hideSizeTip() {
        if (tipEl) tipEl.style.display = 'none';
    }

    document.addEventListener('dblclick', (e) => {
        const handle = e.target && e.target.closest ? e.target.closest('[data-home-resize]') : null;
        if (!handle) return;
        const kind = handle.getAttribute('data-home-resize');
        if (kind === 'col-w' || kind === 'left-w') resetHomeRightLayout('width');
        else if (kind === 'sc-h') resetHomeRightLayout('shortcuts');
        else if (kind === 'hist-h') resetHomeRightLayout('history');
        else if (kind === 'left-h') resetHomeRightLayout('leftPaper');
        else if (kind === 'left-both') { homeRightLayout.rightWidth = null; homeRightLayout.leftPaperHeight = null; saveHomeRightLayout(); applyHomeRightLayoutToDom(); }
        else if (kind === 'sc-both') { homeRightLayout.rightWidth = null; homeRightLayout.shortcutsHeight = null; saveHomeRightLayout(); applyHomeRightLayoutToDom(); }
        else if (kind === 'hist-both') { homeRightLayout.rightWidth = null; homeRightLayout.historyHeight = null; saveHomeRightLayout(); applyHomeRightLayoutToDom(); }
    });

    document.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || window.innerWidth <= 1024) return;
        const handle = e.target && e.target.closest ? e.target.closest('[data-home-resize]') : null;
        if (!handle) return;
        const grid = document.getElementById('home-top-grid');
        const rightCol = document.getElementById('home-right-col');
        const scCard = document.getElementById('home-right-shortcuts-card');
        const histCard = document.getElementById('home-right-history-card');
        const leftPaperCard = document.getElementById('home-paper-section-card');
        if (!grid || !rightCol) return;

        e.preventDefault();
        e.stopPropagation();

        const kind = handle.getAttribute('data-home-resize');
        const gridRect = grid.getBoundingClientRect();
        const rightRect = rightCol.getBoundingClientRect();
        const scRect = scCard ? scCard.getBoundingClientRect() : null;
        const histRect = histCard ? histCard.getBoundingClientRect() : null;
        const leftPaperRect = leftPaperCard ? leftPaperCard.getBoundingClientRect() : null;

        dragState = {
            kind,
            handle,
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            gridWidth: gridRect.width,
            startRightW: rightRect.width,
            startScH: scRect ? scRect.height : 96,
            startHistH: histRect ? histRect.height : 480,
            startLeftPaperH: leftPaperRect ? leftPaperRect.height : 520
        };

        handle.classList.add('is-dragging');
        document.body.classList.add('gkt-home-resizing');
        try { handle.setPointerCapture(e.pointerId); } catch (err) {}
    });

    document.addEventListener('pointermove', (e) => {
        if (!dragState) return;
        const dx = e.clientX - dragState.startX;
        const dy = e.clientY - dragState.startY;
        const maxRightW = Math.min(720, Math.max(360, Math.floor(dragState.gridWidth - 360)));
        const minRightW = 240;

        let tipParts = [];
        if (dragState.kind === 'col-w') {
            const nextW = Math.round(Math.max(minRightW, Math.min(maxRightW, dragState.startRightW - dx)));
            homeRightLayout.rightWidth = nextW;
            tipParts.push(`右栏宽 ${nextW}px`);
        } else if (dragState.kind === 'left-w') {
            const nextRightW = Math.round(Math.max(minRightW, Math.min(maxRightW, dragState.startRightW - dx)));
            homeRightLayout.rightWidth = nextRightW;
            const leftW = Math.max(320, Math.round(dragState.gridWidth - nextRightW - 14));
            tipParts.push(`左栏宽 ${leftW}px`);
        } else if (dragState.kind === 'left-h') {
            const nextH = Math.round(Math.max(260, Math.min(1100, dragState.startLeftPaperH + dy)));
            homeRightLayout.leftPaperHeight = nextH;
            tipParts.push(`左栏高 ${nextH}px`);
        } else if (dragState.kind === 'left-both') {
            const nextRightW = Math.round(Math.max(minRightW, Math.min(maxRightW, dragState.startRightW - dx)));
            const nextH = Math.round(Math.max(260, Math.min(1100, dragState.startLeftPaperH + dy)));
            homeRightLayout.rightWidth = nextRightW;
            homeRightLayout.leftPaperHeight = nextH;
            const leftW = Math.max(320, Math.round(dragState.gridWidth - nextRightW - 14));
            tipParts.push(`左栏 ${leftW} × ${nextH}px`);
        } else if (dragState.kind === 'sc-h') {
            const nextH = Math.round(Math.max(56, Math.min(240, dragState.startScH + dy)));
            homeRightLayout.shortcutsHeight = nextH;
            tipParts.push(`快捷栏高 ${nextH}px`);
        } else if (dragState.kind === 'hist-h') {
            const nextH = Math.round(Math.max(220, Math.min(960, dragState.startHistH + dy)));
            homeRightLayout.historyHeight = nextH;
            tipParts.push(`历史栏高 ${nextH}px`);
        } else if (dragState.kind === 'sc-both') {
            // 右下角拉动：向右拉增宽右栏（同步微调左栏），向下拉增高快捷栏
            const nextW = Math.round(Math.max(minRightW, Math.min(maxRightW, dragState.startRightW + dx)));
            const nextH = Math.round(Math.max(56, Math.min(240, dragState.startScH + dy)));
            homeRightLayout.rightWidth = nextW;
            homeRightLayout.shortcutsHeight = nextH;
            tipParts.push(`${nextW} × ${nextH}px`);
        } else if (dragState.kind === 'hist-both') {
            const nextW = Math.round(Math.max(minRightW, Math.min(maxRightW, dragState.startRightW + dx)));
            const nextH = Math.round(Math.max(220, Math.min(960, dragState.startHistH + dy)));
            homeRightLayout.rightWidth = nextW;
            homeRightLayout.historyHeight = nextH;
            tipParts.push(`${nextW} × ${nextH}px`);
        }

        applyHomeRightLayoutToDom();
        if (tipParts.length > 0) {
            showSizeTip(e.clientX, e.clientY, tipParts.join(' · '));
        }
    });

    function finishDrag() {
        if (!dragState) return;
        dragState.handle.classList.remove('is-dragging');
        try { dragState.handle.releasePointerCapture(dragState.pointerId); } catch (err) {}
        document.body.classList.remove('gkt-home-resizing');
        hideSizeTip();
        saveHomeRightLayout();
        dragState = null;
    }

    document.addEventListener('pointerup', finishDrag);
    document.addEventListener('pointercancel', finishDrag);
})();

function buildHomeHistorySectionInnerHtml() {
    const modeLabelMap = { browse: '背题', exam: '模考', practice: '刷题', wrong: '错题', answer_sheet: '极速录卡' };
    const allHist = Array.isArray(practiceHistory) ? practiceHistory : [];
    const activeTab = hubState.historyTab || '全部';
    const tabs = ['全部', '真题', '模拟', '专题', '随机抽题'];
    const bucketOf = (h) => (typeof GKTStore !== 'undefined' && GKTStore.getHistoryBucket)
        ? GKTStore.getHistoryBucket(h, allPapers)
        : '专题';

    const tabCounts = { '全部': allHist.length, '真题': 0, '模拟': 0, '专题': 0, '随机抽题': 0 };
    allHist.forEach(h => {
        const b = bucketOf(h);
        if (tabCounts[b] !== undefined) tabCounts[b]++;
    });

    const filteredWithOrigIdx = [];
    allHist.forEach((h, origIdx) => {
        if (activeTab === '全部' || bucketOf(h) === activeTab) {
            filteredWithOrigIdx.push({ h, origIdx });
        }
    });
    const visibleList = filteredWithOrigIdx.slice(0, 10);

    const tabsHtml = `
        <div class="home-history-tabs">
            ${tabs.map(t => `<button type="button" class="home-history-tab ${activeTab === t ? 'active' : ''}" onclick="setHubHistoryTab('${t}')">${t}${tabCounts[t] > 0 ? ` <span class="tab-cnt">${tabCounts[t]}</span>` : ''}</button>`).join('')}
        </div>`;

    const listHtml = visibleList.length > 0 ? visibleList.map(({ h, origIdx }) => {
        const cleanHistTitle = String(h.title || '').replace(/^[\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE0F\s]+/gu, '').trim() || h.title;
        const badge = (typeof GKTStore !== 'undefined' && GKTStore.getHistorySourceBadge)
            ? GKTStore.getHistorySourceBadge(h, allPapers)
            : { label: '练习', bg: '#f1f5f9', color: '#475569' };
        return `
        <button type="button" class="home-history-item" onclick="resumePracticeHistory(${origIdx})">
            <div class="home-history-main">
                <div class="home-history-title-row">
                    <span class="home-history-badge" style="background:${badge.bg}; color:${badge.color};">${escapeHtml(badge.label)}</span>
                    <span class="home-history-title">${escapeHtml(cleanHistTitle)}</span>
                </div>
                <div class="home-history-meta">
                    <span>${modeLabelMap[h.mode] || '刷题'}模式</span>
                    <span>·</span>
                    <span>${formatRelativeTime(h.updatedAt)}</span>
                </div>
            </div>
            <span class="home-history-progress">第 ${h.currentIndex || 1}/${h.total || '?'} 题</span>
        </button>`;
    }).join('') : `<div class="home-history-empty" style="padding:18px 10px; color:var(--text-sub);">完成任意一套卷后自动沉淀做题轨迹</div>`;

    return `
        <div class="home-card-head" style="margin-bottom:6px;">
            <div class="home-card-title" style="font-size:14.5px;">刷题历史</div>
            <div class="home-right-head-tools">
                <button type="button" class="home-layout-mini-btn" onclick="alignRightHistoryToLeftCol()" title="自动拉齐右侧历史栏与左侧底边">对齐左栏</button>
                <button type="button" class="home-layout-mini-btn is-reset" id="btn-home-layout-reset" style="display:${hasCustomHomeRightLayout() ? 'inline-flex' : 'none'};" onclick="resetHomeRightLayout('all')" title="恢复默认宽高度">重置尺寸</button>
            </div>
        </div>
        ${tabsHtml}
        <div class="home-history-list">${listHtml}</div>`;
}

// ========================================================
// 6. 渲染首页大厅 (#home-hub-content) —— 严禁渲染任何题目 DOM
// ========================================================
async function renderHomeHubView() {
    const container = document.getElementById('home-hub-content');
    if (!container) return;

    const dMeta = DOMAIN_META[hubState.domain] || DOMAIN_META.xingce;
    const pool = await loadDomainFilterIndex(hubState.domain);
    const filtered = filterPoolByState(pool);
    currentFilteredPool = filtered;

    // 1. 当前科目试卷与专题三栏（纯元数据渲染，切换 Tab/地区时独立局部刷新，不触碰题池）
    const paperSectionHtml = buildHomePaperSectionInnerHtml();

    // 2. 右侧合并卡片：我的错题 + 我的收藏 + 我的笔记 + 分类型刷题历史（每类各 10 条）
    const historySectionHtml = buildHomeHistorySectionInnerHtml();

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

    const regionOrder = { '国考': 1, '浙江': 2, '福建': 3 };
    const regions = [...new Set(scopedPool.map(q => q.region).filter(Boolean))]
        .sort((a, b) => ((regionOrder[a] || 99) - (regionOrder[b] || 99)) || a.localeCompare(b, 'zh-CN'));
    // 省份标签直接全部展开
    const regionRowHtml = ((hubState.domain === 'xingce' || hubState.domain === 'shenlun') && regions.length > 1) ? `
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
    const noisyTagRe = /^(?:20\d{2}\s*(?:国考|浙江|福建|省考|联考|行政执法|副省|地市).*|(?:浙江|国考|福建)行测.*)$/;
    scopedPool.forEach(q => {
        (q.tags || []).forEach(t => {
            const cleanT = String(t || '').trim();
            if (cleanT && !noisyTagRe.test(cleanT)) {
                tagFreq[cleanT] = (tagFreq[cleanT] || 0) + 1;
            }
        });
    });
    const topTags = Object.entries(tagFreq).sort((a, b) => b[1] - a[1]).slice(0, 14);
    const tagsRowHtml = (topTags.length > 0 && (hubState.module || hubState.domain === 'shenlun')) ? `
        <div class="hub-filter-row">
            <span class="hub-filter-label">高频标签</span>
            <div class="hub-pill-list">
                <button type="button" class="hub-pill ${hubState.tag === '' ? 'active' : ''}" onclick="setHubTag('')">全部标签</button>
                ${topTags.map(([tName, tCnt]) => `<button type="button" class="hub-pill ${hubState.tag === tName ? 'active' : ''}" onclick="setHubTag('${escapeHtml(tName)}')">${escapeHtml(tName)} <span class="pill-cnt">${tCnt}</span></button>`).join('')}
            </div>
        </div>` : '';

    // 备考目标倒计时进度条卡片（按剩余天数自动切换常规/冲刺月/决战两周/考试日主题）
    let goalStripHtml = '';
    if (typeof GKTStore !== 'undefined') {
        const snap = GKTStore.readUserDataSnapshot();
        const goal = snap.profileGoal || {};
        if (goal.examName || goal.examDate) {
            const msPerDay = 1000 * 60 * 60 * 24;
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            const fmtDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

            let themeClass = 'goal-normal';
            let stageTag = '';
            let remainHtml = '';
            let barHtml = '';

            if (goal.examDate) {
                const target = new Date(goal.examDate + 'T00:00:00');
                const remainDays = Math.ceil((target.getTime() - today.getTime()) / msPerDay);

                let startObj = null;
                if (goal.startDate) {
                    startObj = new Date(goal.startDate + 'T00:00:00');
                } else if (goal.updatedAt) {
                    startObj = new Date(goal.updatedAt);
                    startObj.setHours(0, 0, 0, 0);
                }
                if (!startObj || isNaN(startObj.getTime()) || startObj.getTime() >= target.getTime()) {
                    const fallbackMs = Math.min(today.getTime(), target.getTime() - 90 * msPerDay);
                    startObj = new Date(fallbackMs);
                    startObj.setHours(0, 0, 0, 0);
                }

                const totalDays = Math.max(1, Math.round((target.getTime() - startObj.getTime()) / msPerDay));
                const elapsedDays = Math.max(0, Math.min(totalDays, Math.round((today.getTime() - startObj.getTime()) / msPerDay)));
                const pct = remainDays <= 0 ? 100 : Math.max(2, Math.min(99, Math.round((elapsedDays / totalDays) * 100)));

                if (remainDays > 30) {
                    themeClass = 'goal-normal';
                    stageTag = '';
                    remainHtml = `剩 <strong>${remainDays}</strong> 天`;
                } else if (remainDays > 14) {
                    themeClass = 'goal-sprint';
                    stageTag = '<span class="home-goal-stage">冲刺月</span>';
                    remainHtml = `剩 <strong>${remainDays}</strong> 天`;
                } else if (remainDays > 0) {
                    themeClass = 'goal-urgent';
                    stageTag = '<span class="home-goal-stage">最后两周</span>';
                    remainHtml = `仅剩 <strong>${remainDays}</strong> 天`;
                } else if (remainDays === 0) {
                    themeClass = 'goal-today';
                    stageTag = '<span class="home-goal-stage">考试日</span>';
                    remainHtml = `<strong>今日上岸</strong>`;
                } else {
                    themeClass = 'goal-done';
                    stageTag = '';
                    remainHtml = `已过 <strong>${Math.abs(remainDays)}</strong> 天`;
                }

                barHtml = `
                    <div class="home-goal-track">
                        <div class="home-goal-fill" style="width:${pct}%;">
                            <span class="home-goal-dot"></span>
                        </div>
                    </div>
                    <div class="home-goal-foot">
                        <span>始于 ${fmtDate(startObj)} · 已过 ${elapsedDays} 天</span>
                        <span>考试 ${escapeHtml(goal.examDate)} · ${pct}%</span>
                    </div>`;
            }

            goalStripHtml = `
                <div class="home-goal-card ${themeClass}">
                    <div class="home-goal-top">
                        <div class="home-goal-title-wrap">
                            <span class="home-goal-name">${escapeHtml(goal.examName || '目标考试')}</span>
                            ${stageTag}
                        </div>
                        <div class="home-goal-right">
                            ${remainHtml ? `<span class="home-goal-remain">${remainHtml}</span>` : ''}
                            <button type="button" class="home-goal-edit ${homeGoalCalState.open ? 'active' : ''}" id="btn-home-goal-cal" onclick="toggleHomeGoalCalendar()">${homeGoalCalState.open ? '收起全局日历 ▴' : '全局日历 ▾'}</button>
                            <a href="profile.html#overview" class="home-goal-edit">设置</a>
                        </div>
                    </div>
                    ${barHtml}
                    <div id="home-goal-calendar-slot">${buildHomeGoalCalendarHtml()}</div>
                </div>`;
        }
    }

    // 更新首行控制条右侧的「广场续学与动态」紧凑槽位（与三科切换同行，消除冗余多行堆叠）
    const radarSlot = document.getElementById('home-radar-inline-slot');
    if (radarSlot) {
        try {
            const rs = JSON.parse(localStorage.getItem('gkt_radar_summary_v1') || 'null');
            if (rs && (rs.lastWatched || rs.localLessons > 0 || rs.onlineUnread > 0 || rs.onlineTotal > 0)) {
                const lw = rs.lastWatched;
                const parts = [];
                if (lw && lw.id) {
                    const resumeUrl = `radar.html?mode=${lw.platform === 'local' ? 'local' : 'online'}&item=${encodeURIComponent(lw.id)}`;
                    const shortLabel = `${lw.creatorName ? `${lw.creatorName} · ` : ''}${lw.title || ''}`;
                    parts.push(`
                        <a href="${resumeUrl}" class="home-radar-resume-chip" title="继续学习：${escapeHtml(shortLabel)}">
                            <span class="home-radar-play">▶</span>
                            <span class="home-radar-chip-text">${escapeHtml(shortLabel)}</span>
                        </a>`);
                }
                if (rs.localLessons > 0) {
                    parts.push(`<a href="radar.html?mode=local" class="home-radar-pill is-local">本地课 ${rs.localDone || 0}/${rs.localLessons}</a>`);
                } else {
                    parts.push(`<a href="radar.html?mode=local" class="home-radar-pill is-local">本地体系课</a>`);
                }
                if (rs.onlineUnread > 0) {
                    parts.push(`<a href="radar.html" class="home-radar-pill is-unread">追更未读 ${rs.onlineUnread}</a>`);
                } else {
                    parts.push(`<a href="radar.html" class="home-radar-pill">在线追更 / 求是</a>`);
                }
                radarSlot.innerHTML = parts.join('');
            }
        } catch (e) {}
    }

    const gridStyleAttr = homeRightLayout.rightWidth ? ` style="--home-right-w:${homeRightLayout.rightWidth}px;"` : '';
    const gridCustomCls = homeRightLayout.rightWidth ? ' has-custom-right-w' : '';
    const scStyleAttr = homeRightLayout.shortcutsHeight ? ` style="height:${homeRightLayout.shortcutsHeight}px;"` : '';
    const scDensity = getShortcutsDensityMode(homeRightLayout.shortcutsHeight);
    const histStyleAttr = homeRightLayout.historyHeight ? ` style="height:${homeRightLayout.historyHeight}px;"` : '';
    const histCustomCls = homeRightLayout.historyHeight ? ' has-custom-height' : '';
    const leftPaperStyleAttr = homeRightLayout.leftPaperHeight ? ` style="height:${homeRightLayout.leftPaperHeight}px;"` : '';
    const leftPaperCustomCls = homeRightLayout.leftPaperHeight ? ' has-custom-height' : '';

    container.innerHTML = `
        ${goalStripHtml}
        <!-- 上层核心区：左主（快速刷题 + 真题/模考/专题三栏）+ 可拖拽分隔条 + 右辅（错题收藏笔记框 + 刷题历史框，均支持调节宽高并自动排版） -->
        <div class="home-top-grid${gridCustomCls}" id="home-top-grid"${gridStyleAttr}>
            <div class="home-primary-col">
                <!-- 1. 快速刷题 -->
                <div class="home-card home-quick-card">
                    <div class="home-quick-info">
                        <h2>快速刷题</h2>
                        <p>30 题 · 60 题 · 自选模块</p>
                    </div>
                    <div class="home-quick-actions">
                        ${hubState.domain === 'xingce' ? `
                        <button type="button" class="btn-quant-drill-entry" onclick="openQuantDrillModal()" title="25 秒限时读题建框架，不陷入计算">
                            数量 25s 建模
                        </button>` : ''}
                        <button type="button" class="btn-quick-start" onclick="openCardDrawModal()">
                            开始组卷
                        </button>
                    </div>
                </div>

                <!-- 2. 试卷与专题（真题 | 模考 | 专题，独立局部刷新，支持自由调节宽高） -->
                <div class="home-card home-left-paper-card${leftPaperCustomCls}" id="home-paper-section-card"${leftPaperStyleAttr}>
                    ${paperSectionHtml}
                </div>
            </div>

            <!-- 左右分栏宽度拖拽条（双击恢复默认宽度） -->
            <div class="home-col-splitter" data-home-resize="col-w" role="separator" aria-orientation="vertical" aria-label="左右拖动调节右栏宽度" title="左右拖动调节右栏宽度（双击恢复默认）">
                <span class="home-col-splitter-grip"></span>
            </div>

            <!-- 3. 右侧可调尺寸双框：快捷入口框 + 刷题历史框 -->
            <div class="home-right-col" id="home-right-col">
                <div class="home-card home-right-box home-right-shortcuts-card" id="home-right-shortcuts-card" data-density="${scDensity}"${scStyleAttr}>
                    <div class="home-right-shortcuts">
                        <button type="button" class="home-right-shortcut wrong-shortcut" onclick="enterWrongPractice()">
                            <div class="home-right-shortcut-top">
                                <span class="home-right-shortcut-title">错题</span>
                                <span class="home-right-shortcut-num">${activeWrongs.length}</span>
                            </div>
                            <div class="home-right-shortcut-sub">诊断复盘 →</div>
                        </button>
                        <button type="button" class="home-right-shortcut flag-shortcut" onclick="enterFlaggedPractice(false)">
                            <div class="home-right-shortcut-top">
                                <span class="home-right-shortcut-title">收藏</span>
                                <span class="home-right-shortcut-num">${allFlags.length}</span>
                            </div>
                            <div class="home-right-shortcut-sub">${dMeta.shortName} ${curDomainFlags.length} 题 →</div>
                        </button>
                        <button type="button" class="home-right-shortcut note-shortcut" onclick="openReviewNotesCenter()">
                            <div class="home-right-shortcut-top">
                                <span class="home-right-shortcut-title">笔记</span>
                                <span class="home-right-shortcut-num">${allNotesCount}</span>
                            </div>
                            <div class="home-right-shortcut-sub">复盘汇总 →</div>
                        </button>
                    </div>
                    <div class="home-resize-handle-left" data-home-resize="col-w" title="左右拖动调节宽度（双击恢复）"></div>
                    <div class="home-resize-handle-bottom" data-home-resize="sc-h" title="上下拖动调节高度（双击恢复）"><span></span></div>
                    <div class="home-resize-handle-corner" data-home-resize="sc-both" title="拖动同时调节宽度与高度（双击恢复）"></div>
                </div>

                <div class="home-card home-right-box home-right-history-card${histCustomCls}" id="home-right-history-card"${histStyleAttr}>
                    <div id="home-history-section">
                        ${historySectionHtml}
                    </div>
                    <div class="home-resize-handle-left" data-home-resize="col-w" title="左右拖动调节宽度（双击恢复）"></div>
                    <div class="home-resize-handle-bottom" data-home-resize="hist-h" title="上下拖动调节高度（双击恢复）"><span></span></div>
                    <div class="home-resize-handle-corner" data-home-resize="hist-both" title="拖动同时调节宽度与高度（双击恢复）"></div>
                </div>
            </div>
        </div>

        <!-- 下层：筛选组卷区 -->
        <div class="home-card">
            <div class="home-card-head">
                <div class="home-card-title">${dMeta.shortName} · 筛选组卷</div>
                <button type="button" class="hub-btn-outline" style="padding:3px 9px; font-size:12px;" onclick="resetHubFilters()">重置</button>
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
                    <span style="margin-left:8px; color:var(--text-muted);">共命中 <strong style="color:var(--primary);">${filtered.length}</strong> 题</span>
                </div>
                <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
                    ${(() => {
                        const drawCounts = hubState.domain === 'shenlun' ? [3, 5, 10] : [10, 15, 20];
                        const defaultCnt = hubState.domain === 'shenlun' ? 5 : 15;
                        const curCnt = drawCounts.includes(Number(hubState.randomDrawCount)) ? Number(hubState.randomDrawCount) : defaultCnt;
                        const actualCnt = Math.min(curCnt, filtered.length);
                        return `
                        <div style="display:inline-flex; align-items:center; gap:4px; background:#f1f5f9; padding:3px; border-radius:9px;">
                            ${drawCounts.map(n => `<button type="button" class="home-history-tab ${curCnt === n ? 'active' : ''}" style="padding:3px 8px; border:none;" onclick="setHubRandomDrawCount(${n})">${n}题</button>`).join('')}
                        </div>
                        <button type="button" class="hub-btn-accent" ${filtered.length === 0 ? 'disabled' : ''} onclick="startCardDrawFromCurrentFilter()">
                            随机抽练（${actualCnt} 题）
                        </button>`;
                    })()}
                </div>
            </div>
        </div>
    `;
    bindHomePaperGridAutoLoad(document.getElementById('home-paper-section-card'));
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
