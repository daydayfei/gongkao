// =========================================================================
// 公考通 · 学习中心本地文件夹工作区 + 名师两级 Skill + PDF/PPTX 解析工作台 (js/study.js)
// =========================================================================

let stCatalog = [];
let stTaxonomy = null;
let stBuiltinTeachers = [];
let stKnowledgeCache = {};

const stState = {
    fsStatus: 'checking', // 'checking' | 'unsupported' | 'none' | 'prompt' | 'granted'
    fsRootName: '',
    localFolders: [], // GKTLocalFS.listTeacherFolders()
    viewType: 'public', // 'public' | 'teacher'
    publicDomain: 'xingce',
    publicSubTab: 'all',
    publicSearch: '',
    activeFolderName: '',
    activeTeacherId: '',
    teacherTab: 'files', // 'files' | 'skills' | 'outputs'
    fileFilter: 'all', // 'all' | 'subtitle' | 'pdf' | 'ppt'
    scanCache: { files: [], skillFiles: [], parsedFiles: [] },
    chapterSkillsContent: {}, // relPath -> text
    chapterSkillsChecked: {}, // relPath -> boolean
    expandedSkillPath: '',
    masterSkillText: '',
    // 弹窗上下文
    csContext: null, // { folderName, baseName, targetRelPath, sourceName }
    eqContext: null, // { folderName, baseName, targetRelPath }
    // PDF 工作台状态
    pdfState: {
        folderName: '',
        relPath: '',
        baseName: '',
        pdfDoc: null,
        totalPages: 0,
        currentPage: 1,
        pagesTextMap: {}, // { [pageNum]: { text, ocr: boolean } }
        scannedPages: [],
        ocrRunning: false,
        ocrPaused: false
    }
};

function showStToast(msg, type = 'info') {
    if (window.GKTUI && GKTUI.showToast) {
        GKTUI.showToast(msg, type);
    }
}

function formatFileSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateShort(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function copyTextSafe(text, okMsg = '已复制到剪贴板') {
    if (window.GKTUI && GKTUI.copyText) {
        return GKTUI.copyText(text, okMsg);
    }
}

// 动态按需加载外部解析库（pdf.js / Tesseract.js / JSZip），失败自动清理缓存可重试 + 主备 CDN 顺序切换
const _loadedScripts = {};
function loadExternalScriptOnce(url, globalCheck, timeoutMs = 15000) {
    if (globalCheck && globalCheck()) return Promise.resolve(url);
    if (_loadedScripts[url]) return _loadedScripts[url];
    _loadedScripts[url] = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = url;
        s.async = true;
        let done = false;
        const timer = setTimeout(() => {
            if (done) return;
            done = true;
            delete _loadedScripts[url];
            s.remove();
            reject(new Error(`加载超时：${url}`));
        }, timeoutMs);
        s.onload = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve(url);
        };
        s.onerror = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            delete _loadedScripts[url];
            s.remove();
            reject(new Error(`加载解析库失败：${url}`));
        };
        document.head.appendChild(s);
    });
    return _loadedScripts[url];
}

async function loadScriptWithFallback(urls, globalCheck) {
    if (globalCheck && globalCheck()) return urls[0];
    let lastErr = null;
    for (const url of urls) {
        try {
            await loadExternalScriptOnce(url, globalCheck);
            if (!globalCheck || globalCheck()) return url;
        } catch (e) {
            lastErr = e;
            console.warn('CDN 加载失败，尝试备用源:', url, e.message);
        }
    }
    throw lastErr || new Error('所有 CDN 源均加载失败，请检查网络后重试');
}

async function ensurePdfJsLoaded() {
    const cdnPairs = [
        {
            lib: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
            worker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
        },
        {
            lib: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js',
            worker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js'
        },
        {
            lib: 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.min.js',
            worker: 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js'
        }
    ];
    const usedLib = await loadScriptWithFallback(cdnPairs.map(p => p.lib), () => Boolean(window.pdfjsLib));
    const matched = cdnPairs.find(p => p.lib === usedLib) || cdnPairs[0];
    if (window.pdfjsLib && window.pdfjsLib.GlobalWorkerOptions) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = matched.worker;
    }
    return window.pdfjsLib;
}

async function ensureTesseractLoaded() {
    await loadScriptWithFallback([
        'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js',
        'https://unpkg.com/tesseract.js@5/dist/tesseract.min.js',
        'https://cdnjs.cloudflare.com/ajax/libs/tesseract.js/5.1.1/tesseract.min.js'
    ], () => Boolean(window.Tesseract));
    return window.Tesseract;
}

async function ensureJsZipLoaded() {
    await loadScriptWithFallback([
        'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
        'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
        'https://unpkg.com/jszip@3.10.1/dist/jszip.min.js'
    ], () => Boolean(window.JSZip));
    return window.JSZip;
}

function cleanSubtitleText(raw, ext) {
    let txt = String(raw || '').replace(/^\uFEFF/, '');
    if (ext === 'srt' || ext === 'vtt') {
        txt = txt
            .replace(/^WEBVTT.*$/gmi, '')
            .replace(/^\d+\s*$/gm, '')
            .replace(/\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{3}.*$/gm, '')
            .replace(/<[^>]+>/g, '')
            .replace(/\r?\n{2,}/g, '\n');
    }
    return txt.trim();
}

function getStudyMergedTeachers() {
    const userData = GKTStore.readUserDataSnapshot();
    const customTeachers = Array.isArray(userData.customTeachers) ? userData.customTeachers : [];
    const customPapers = GKTStore.readCustomPapersSnapshot();
    const allPapersList = [...stCatalog, ...Object.values(customPapers || {})];
    return getMergedTeachersFrom(stBuiltinTeachers, customTeachers, allPapersList);
}

// 将本地老师文件夹自动绑定到 customTeachers 中的 teacherId（确保与刷题页「问名师」无缝打通）
async function ensureTeacherLinkedForFolder(folderObj) {
    if (!folderObj) return '';
    const teachers = getStudyMergedTeachers();
    if (folderObj.teacherId && teachers.some(t => t.id === folderObj.teacherId)) {
        return folderObj.teacherId;
    }
    const byName = teachers.find(t => t.name === folderObj.displayName || t.name === folderObj.folderName);
    if (byName) {
        if (stState.fsStatus === 'granted') {
            await GKTLocalFS.createTeacherFolder(folderObj.folderName, {
                teacherId: byName.id,
                name: byName.name,
                domain: byName.domain || 'xingce',
                module: byName.module || '',
                desc: byName.desc || ''
            }).catch(() => {});
        }
        folderObj.teacherId = byName.id;
        return byName.id;
    }
    // 自动在 customTeachers 注册新老师档案
    const newId = folderObj.teacherId || ('teacher_local_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5));
    const snap = GKTStore.readUserDataSnapshot();
    const list = Array.isArray(snap.customTeachers) ? [...snap.customTeachers] : [];
    list.push({
        id: newId,
        name: folderObj.displayName || folderObj.folderName,
        kind: 'teacher',
        domain: folderObj.domain || 'xingce',
        module: folderObj.module || '',
        desc: folderObj.desc || '',
        paperIds: []
    });
    GKTStore.mergeAndSaveUserData({ customTeachers: list });
    GKTStore.pushCloudProgress({ customTeachers: list }).catch(() => {});
    if (stState.fsStatus === 'granted') {
        await GKTLocalFS.createTeacherFolder(folderObj.folderName, {
            teacherId: newId,
            name: folderObj.displayName || folderObj.folderName,
            domain: folderObj.domain || 'xingce',
            module: folderObj.module || '',
            desc: folderObj.desc || ''
        }).catch(() => {});
    }
    folderObj.teacherId = newId;
    return newId;
}

// ========================================================
// 1. 顶部本地工作区状态条 & 句柄连接管理
// ========================================================
function renderFsStatusBar() {
    const bar = document.getElementById('st-fs-bar');
    if (!bar) return;
    bar.className = 'st-fs-bar';

    if (stState.fsStatus === 'unsupported') {
        bar.classList.add('warn');
        bar.innerHTML = `
            <div class="st-fs-status-text">
                <span>本地文件夹管理仅支持桌面端 Chrome / Edge</span>
                <span class="st-fs-sub">当前环境仍可正常浏览公共知识库与已同步的名师总 Skill</span>
            </div>`;
        return;
    }

    if (stState.fsStatus === 'granted') {
        bar.classList.add('connected');
        bar.innerHTML = `
            <div class="st-fs-status-text">
                <span>当前工作区：<strong>${escapeHtml(stState.fsRootName)}</strong></span>
                <span class="st-fs-sub">所有原始字幕/PDF/PPT 与章节 Skill 直接读写于本机硬盘，仅轻量总 Skill 同步至云端</span>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <button type="button" class="btn btn-sm" onclick="rescanLocalWorkspace()">重新扫描本地变更</button>
                <button type="button" class="btn btn-sm" onclick="handlePickWorkspaceRoot()">切换目录</button>
            </div>`;
        return;
    }

    if (stState.fsStatus === 'prompt') {
        bar.classList.add('warn');
        bar.innerHTML = `
            <div class="st-fs-status-text">
                <span>检测到上次工作区：<strong>${escapeHtml(stState.fsRootName)}</strong></span>
                <span class="st-fs-sub">刷新浏览器后需点击一次授权以恢复读写连接</span>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <button type="button" class="btn btn-sm btn-primary" onclick="handleRestoreWorkspacePermission()">恢复本地目录连接：${escapeHtml(stState.fsRootName)}</button>
                <button type="button" class="btn btn-sm" onclick="handlePickWorkspaceRoot()">更换其他目录</button>
            </div>`;
        return;
    }

    bar.innerHTML = `
        <div class="st-fs-status-text">
            <span>尚未连接本机学习工作区</span>
            <span class="st-fs-sub">选择硬盘上的「公考资料」根目录，即可直接管理各名师文件夹、提炼两级 Skill 与按页解析 PDF</span>
        </div>
        <button type="button" class="btn btn-sm btn-primary" onclick="handlePickWorkspaceRoot()">选择本机工作区目录</button>`;
}

async function handlePickWorkspaceRoot() {
    try {
        const res = await GKTLocalFS.pickWorkspaceRoot();
        stState.fsStatus = res.status;
        stState.fsRootName = res.name;
        await rescanLocalWorkspace(false);
        showStToast(`已连接工作区：${res.name}`);
    } catch (e) {
        if (e && e.name !== 'AbortError') {
            alert('连接目录失败：' + e.message);
        }
    }
}

async function handleRestoreWorkspacePermission() {
    try {
        const res = await GKTLocalFS.requestStoredRootPermission();
        if (res.status === 'granted') {
            stState.fsStatus = 'granted';
            stState.fsRootName = res.name;
            await rescanLocalWorkspace(false);
            showStToast(`已恢复连接：${res.name}`);
        } else {
            showStToast('未获得目录读写权限');
        }
    } catch (e) {
        alert('恢复连接失败：' + e.message);
    }
}

async function rescanLocalWorkspace(showToast = true) {
    renderFsStatusBar();
    if (stState.fsStatus !== 'granted') {
        stState.localFolders = [];
        renderSidebar();
        return;
    }
    try {
        stState.localFolders = await GKTLocalFS.listTeacherFolders();
        renderSidebar();
        if (stState.viewType === 'teacher' && stState.activeFolderName) {
            await loadActiveTeacherLocalData();
            renderWorkspace();
        }
        if (showToast) showStToast(`扫描完成，发现 ${stState.localFolders.length} 个老师/机构目录`);
    } catch (e) {
        alert('扫描目录失败：' + e.message);
    }
}

// ========================================================
// 2. 左侧边栏渲染（公共知识库 + 本地老师/机构目录）
// ========================================================
function renderSidebar() {
    document.querySelectorAll('#st-public-nav .st-side-item').forEach(btn => {
        btn.classList.toggle('active', stState.viewType === 'public' && btn.dataset.pub === stState.publicDomain);
    });

    const heading = document.getElementById('st-side-teachers-heading');
    const navEl = document.getElementById('st-teacher-nav');
    if (!navEl) return;

    const isConnected = stState.fsStatus === 'granted';
    if (heading) {
        heading.textContent = isConnected ? '本地老师 / 机构目录' : '已同步名师总 Skill';
    }

    if (isConnected) {
        if (stState.localFolders.length === 0) {
            navEl.innerHTML = `<div style="font-size:12px; color:#94a3b8; padding:12px 8px; text-align:center;">当前工作区暂无子文件夹，点击右上角「+ 新建目录」或在 Windows 资源管理器中新建文件夹后刷新。</div>`;
            return;
        }
        const domains = [
            { id: 'xingce', label: '行测' },
            { id: 'police', label: '公安' },
            { id: 'shenlun', label: '申论' }
        ];
        let html = '';
        domains.forEach(d => {
            const list = stState.localFolders.filter(f => (f.domain || 'xingce') === d.id);
            if (list.length === 0) return;
            html += `<div class="st-side-domain-label">${d.label}</div>`;
            list.forEach(f => {
                const isActive = stState.viewType === 'teacher' && stState.activeFolderName === f.folderName;
                html += `
                    <button type="button" class="st-side-item ${isActive ? 'active' : ''}" onclick="selectLocalTeacherFolder('${escapeHtml(f.folderName)}')">
                        <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(f.displayName)}</span>
                        <span class="st-side-badges">
                            ${f.hasMasterSkill ? `<span class="st-side-skill-dot">总Skill</span>` : ''}
                            <span class="st-side-cnt">${f.fileCount}</span>
                        </span>
                    </button>`;
            });
        });
        navEl.innerHTML = html;
        return;
    }

    // 未连接本地目录或移动端降级：展示已同步的名师与总 Skill
    const teachers = getStudyMergedTeachers();
    if (teachers.length === 0) {
        navEl.innerHTML = `<div style="font-size:12px; color:#94a3b8; padding:12px 8px; text-align:center;">连接本地工作区后自动加载老师目录</div>`;
        return;
    }
    navEl.innerHTML = teachers.map(t => {
        const hasMaster = Boolean(GKTStore.getTeacherMasterSkill(t.id));
        const isActive = stState.viewType === 'teacher' && !stState.activeFolderName && stState.activeTeacherId === t.id;
        return `
            <button type="button" class="st-side-item ${isActive ? 'active' : ''}" onclick="selectSyncedTeacher('${escapeHtml(t.id)}')">
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(t.name)}</span>
                <span class="st-side-badges">
                    ${hasMaster ? `<span class="st-side-skill-dot">总Skill</span>` : ''}
                </span>
            </button>`;
    }).join('');
}

function selectPublicKnowledge(domainId) {
    stState.viewType = 'public';
    stState.publicDomain = domainId;
    stState.publicSubTab = 'all';
    stState.publicSearch = '';
    renderSidebar();
    renderWorkspace();
}

async function selectLocalTeacherFolder(folderName, tab = null) {
    const fObj = stState.localFolders.find(f => f.folderName === folderName);
    if (!fObj) return;
    stState.viewType = 'teacher';
    stState.activeFolderName = folderName;
    stState.activeTeacherId = await ensureTeacherLinkedForFolder(fObj);
    if (tab) stState.teacherTab = tab;
    await loadActiveTeacherLocalData();
    renderSidebar();
    renderWorkspace();
}

function selectSyncedTeacher(teacherId) {
    stState.viewType = 'teacher';
    stState.activeFolderName = '';
    stState.activeTeacherId = teacherId;
    stState.teacherTab = 'skills';
    const ms = GKTStore.getTeacherMasterSkill(teacherId);
    stState.masterSkillText = ms ? ms.content : '';
    renderSidebar();
    renderWorkspace();
}

async function loadActiveTeacherLocalData() {
    if (stState.fsStatus !== 'granted' || !stState.activeFolderName) return;
    const scan = await GKTLocalFS.scanTeacherFolder(stState.activeFolderName);
    stState.scanCache = scan;
    // 读取本地 master_skill.md
    const localMaster = await GKTLocalFS.readTextOptional(stState.activeFolderName, '_workspace/master_skill.md');
    if (localMaster !== null) {
        stState.masterSkillText = localMaster;
    } else {
        const synced = GKTStore.getTeacherMasterSkill(stState.activeTeacherId);
        stState.masterSkillText = synced ? synced.content : '';
    }
    // 初始化章节勾选态（默认全选）
    const nextChecked = {};
    scan.skillFiles.forEach(sf => {
        nextChecked[sf.relPath] = stState.chapterSkillsChecked[sf.relPath] !== undefined ? stState.chapterSkillsChecked[sf.relPath] : true;
    });
    stState.chapterSkillsChecked = nextChecked;
}

function switchTeacherTab(tab) {
    stState.teacherTab = tab;
    renderWorkspace();
}

function setFileFilter(kind) {
    stState.fileFilter = kind;
    renderWorkspace();
}

// ========================================================
// 3. 公共知识与申论素材库视图（完整保留）
// ========================================================
async function loadPublicKnowledgeData(domainId) {
    if (stKnowledgeCache[domainId]) return stKnowledgeCache[domainId];
    const urlMap = {
        xingce: 'data/knowledge/changshi_points.json',
        police: 'data/knowledge/police_points.json',
        shenlun: 'data/shenlun/topics_sop.json'
    };
    const url = urlMap[domainId];
    if (!url) return null;
    try {
        const res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok) return null;
        const data = await res.json();
        stKnowledgeCache[domainId] = data;
        return data;
    } catch (e) {
        return null;
    }
}

function toggleKbMasteredStudy(cardId) {
    const kbMap = GKTStore.readJsonStorage(STORAGE_KEY_KB_MASTERED, {});
    kbMap[cardId] = !kbMap[cardId];
    try { localStorage.setItem(STORAGE_KEY_KB_MASTERED, JSON.stringify(kbMap)); } catch (e) {}
    renderWorkspace();
}

function setPublicSubTab(tab) { stState.publicSubTab = tab; renderWorkspace(); }
function setPublicSearch(val) {
    stState.publicSearch = val || '';
    const listWrap = document.getElementById('st-public-list-body');
    if (listWrap) {
        updatePublicListOnly();
    } else {
        renderWorkspace();
    }
}

async function updatePublicListOnly() {
    const listWrap = document.getElementById('st-public-list-body');
    if (!listWrap) return;
    const d = stState.publicDomain;
    const data = await loadPublicKnowledgeData(d);
    const kbMap = GKTStore.readJsonStorage(STORAGE_KEY_KB_MASTERED, {});
    const q = (stState.publicSearch || '').trim().toLowerCase();
    if (d === 'xingce' && data) {
        listWrap.innerHTML = buildPublicXingceListHtml(data, kbMap, q);
    } else if (d === 'shenlun' && data) {
        listWrap.innerHTML = buildPublicShenlunListHtml(data, q);
    }
}

function buildPublicXingceListHtml(data, kbMap, q) {
    const cards = Array.isArray(data.changshiCards) ? data.changshiCards : [];
    const guides = Array.isArray(data.shizhengGuides) ? data.shizhengGuides : [];
    const activeTab = stState.publicSubTab === 'guides' ? 'guides' : 'cards';
    if (activeTab === 'cards') {
        const filtered = cards.filter(c => !q || (c.title || '').toLowerCase().includes(q) || (c.core || '').toLowerCase().includes(q));
        return filtered.map(c => {
            const isMastered = Boolean(kbMap[c.id]);
            const secHtml = (c.sections || []).map(sec => `
                <div style="margin-top:8px; padding:9px 12px; border-radius:8px; background:#f8fafc; font-size:12.5px; line-height:1.65; color:#334155;">
                    <div style="font-weight:700; color:#0f172a; margin-bottom:3px;">${escapeHtml(sec.label || '')}</div>
                    <div>${escapeHtml(sec.content || '')}</div>
                </div>`).join('');
            const copyPayload = `${c.title}\n${c.core || ''}`;
            return `
                <div class="st-kb-card ${isMastered ? 'mastered' : ''}">
                    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap;">
                        <div>
                            <span class="st-tag gray" style="margin-right:6px;">${escapeHtml(c.module || '常识')}</span>
                            ${c.badge ? `<span class="st-tag">${escapeHtml(c.badge)}</span>` : ''}
                            <h3 style="margin:6px 0 0; font-size:15px; font-weight:800;">${escapeHtml(c.title)}</h3>
                        </div>
                        <div style="display:flex; gap:6px;">
                            <button type="button" class="btn btn-sm" onclick="copyTextSafe(decodeURIComponent('${encodeURIComponent(copyPayload)}'))">复制</button>
                            <button type="button" class="btn btn-sm ${isMastered ? 'btn-primary' : ''}" onclick="toggleKbMasteredStudy('${escapeHtml(c.id)}')">${isMastered ? '已背会' : '标记已背'}</button>
                        </div>
                    </div>
                    ${c.core ? `<div style="margin-top:10px; font-size:13px; color:#334155; line-height:1.7; white-space:pre-wrap;">${escapeHtml(c.core)}</div>` : ''}
                    ${secHtml}
                </div>`;
        }).join('') || `<div style="text-align:center; color:#94a3b8; padding:24px;">无匹配卡片</div>`;
    }
    return guides.filter(g => !q || JSON.stringify(g).toLowerCase().includes(q)).map((g, idx) => {
        const gid = g.id || `sz_guide_${idx}`;
        const isMastered = Boolean(kbMap[gid]);
        const text = g.content || g.summary || (Array.isArray(g.points) ? g.points.join('\n') : '');
        return `
            <div class="st-kb-card ${isMastered ? 'mastered' : ''}">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                    <h3 style="margin:0; font-size:15px; font-weight:800;">${escapeHtml(g.title || `专题 ${idx + 1}`)}</h3>
                    <button type="button" class="btn btn-sm ${isMastered ? 'btn-primary' : ''}" onclick="toggleKbMasteredStudy('${escapeHtml(gid)}')">${isMastered ? '已背会' : '标记已背'}</button>
                </div>
                <div style="margin-top:8px; font-size:13px; color:#334155; line-height:1.7; white-space:pre-wrap;">${escapeHtml(text)}</div>
            </div>`;
    }).join('') || `<div style="text-align:center; color:#94a3b8; padding:24px;">无匹配导学卡</div>`;
}

function buildPublicShenlunListHtml(data, q) {
    const sops = Array.isArray(data.sops) ? data.sops : [];
    const cases = Array.isArray(data.cases) ? data.cases : [];
    const quotes = Array.isArray(data.quotes) ? data.quotes : [];
    const activeTab = ['sops', 'cases', 'quotes'].includes(stState.publicSubTab) ? stState.publicSubTab : 'sops';
    if (activeTab === 'sops') {
        return sops.filter(s => !q || JSON.stringify(s).toLowerCase().includes(q)).map(s => {
            const txt = Array.isArray(s.blocks) ? s.blocks.join('\n\n') : (s.content || '');
            return `
                <div class="st-kb-card">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                        <h3 style="margin:0; font-size:15px; font-weight:800;">${escapeHtml(s.title || '')}</h3>
                        <button type="button" class="btn btn-sm" onclick="copyTextSafe(decodeURIComponent('${encodeURIComponent(txt)}'))">复制全文</button>
                    </div>
                    <div style="margin-top:8px; font-size:13px; color:#334155; line-height:1.7; white-space:pre-wrap;">${escapeHtml(txt)}</div>
                </div>`;
        }).join('') || `<div style="text-align:center; color:#94a3b8; padding:24px;">无匹配模板</div>`;
    }
    if (activeTab === 'cases') {
        return cases.filter(c => !q || JSON.stringify(c).toLowerCase().includes(q)).map(c => {
            const txt = `${c.title || ''}\n${c.detail || c.content || ''}`;
            return `
                <div class="st-kb-card">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                        <h3 style="margin:0; font-size:15px; font-weight:800;">${escapeHtml(c.title || '')}</h3>
                        <button type="button" class="btn btn-sm" onclick="copyTextSafe(decodeURIComponent('${encodeURIComponent(txt)}'))">复制案例</button>
                    </div>
                    <div style="margin-top:8px; font-size:13px; color:#334155; line-height:1.7; white-space:pre-wrap;">${escapeHtml(c.detail || c.content || '')}</div>
                </div>`;
        }).join('') || `<div style="text-align:center; color:#94a3b8; padding:24px;">无匹配案例</div>`;
    }
    return quotes.filter(x => !q || JSON.stringify(x).toLowerCase().includes(q)).map(x => {
        const txt = typeof x === 'string' ? x : (x.text || x.quote || '');
        return `
            <div class="st-kb-card">
                <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
                    <div style="font-size:13.5px; color:#0f172a; line-height:1.7;">${escapeHtml(txt)}</div>
                    <button type="button" class="btn btn-sm" style="flex-shrink:0;" onclick="copyTextSafe(decodeURIComponent('${encodeURIComponent(txt)}'))">复制</button>
                </div>
            </div>`;
    }).join('') || `<div style="text-align:center; color:#94a3b8; padding:24px;">无匹配金句</div>`;
}

async function renderPublicWorkspace(container) {
    const d = stState.publicDomain;
    const data = await loadPublicKnowledgeData(d);
    const kbMap = GKTStore.readJsonStorage(STORAGE_KEY_KB_MASTERED, {});
    const q = (stState.publicSearch || '').trim().toLowerCase();

    if (d === 'police') {
        const items = (data && Array.isArray(data.items)) ? data.items : [];
        const cntEl = document.getElementById('cnt-pub-police');
        if (cntEl) cntEl.textContent = String(items.length);
        container.innerHTML = `
            <div class="st-card">
                <h1 class="st-teacher-name">公安专业科目知识点库</h1>
                <p style="font-size:13.5px; color:#64748b; margin:10px 0 0; line-height:1.7;">
                    当前静态公安知识点库暂无预设条目。连接本机工作区后，可在左侧新建公安名师文件夹，导入字幕或 PDF 讲义提炼专属章节 Skill 与总纲。
                </p>
            </div>`;
        return;
    }

    if (d === 'xingce' && data) {
        const cards = Array.isArray(data.changshiCards) ? data.changshiCards : [];
        const guides = Array.isArray(data.shizhengGuides) ? data.shizhengGuides : [];
        const cntEl = document.getElementById('cnt-pub-xingce');
        if (cntEl) cntEl.textContent = String(cards.length + guides.length);
        const activeTab = stState.publicSubTab === 'guides' ? 'guides' : 'cards';
        let listHtml = '';

        if (activeTab === 'cards') {
            const filtered = cards.filter(c => !q || (c.title || '').toLowerCase().includes(q) || (c.core || '').toLowerCase().includes(q));
            listHtml = filtered.map(c => {
                const isMastered = Boolean(kbMap[c.id]);
                const secHtml = (c.sections || []).map(sec => `
                    <div style="margin-top:8px; padding:9px 12px; border-radius:8px; background:#f8fafc; font-size:12.5px; line-height:1.65; color:#334155;">
                        <div style="font-weight:700; color:#0f172a; margin-bottom:3px;">${escapeHtml(sec.label || '')}</div>
                        <div>${escapeHtml(sec.content || '')}</div>
                    </div>`).join('');
                const copyPayload = `${c.title}\n${c.core || ''}`;
                return `
                    <div class="st-kb-card ${isMastered ? 'mastered' : ''}">
                        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap;">
                            <div>
                                <span class="st-tag gray" style="margin-right:6px;">${escapeHtml(c.module || '常识')}</span>
                                ${c.badge ? `<span class="st-tag">${escapeHtml(c.badge)}</span>` : ''}
                                <h3 style="margin:6px 0 0; font-size:15px; font-weight:800;">${escapeHtml(c.title)}</h3>
                            </div>
                            <div style="display:flex; gap:6px;">
                                <button type="button" class="btn btn-sm" onclick="copyTextSafe(decodeURIComponent('${encodeURIComponent(copyPayload)}'))">复制</button>
                                <button type="button" class="btn btn-sm ${isMastered ? 'btn-primary' : ''}" onclick="toggleKbMasteredStudy('${escapeHtml(c.id)}')">${isMastered ? '已背会' : '标记已背'}</button>
                            </div>
                        </div>
                        ${c.core ? `<div style="margin-top:10px; font-size:13px; color:#334155; line-height:1.7; white-space:pre-wrap;">${escapeHtml(c.core)}</div>` : ''}
                        ${secHtml}
                    </div>`;
            }).join('') || `<div style="text-align:center; color:#94a3b8; padding:24px;">无匹配卡片</div>`;
        } else {
            listHtml = guides.filter(g => !q || JSON.stringify(g).toLowerCase().includes(q)).map((g, idx) => {
                const gid = g.id || `sz_guide_${idx}`;
                const isMastered = Boolean(kbMap[gid]);
                const text = g.content || g.summary || (Array.isArray(g.points) ? g.points.join('\n') : '');
                return `
                    <div class="st-kb-card ${isMastered ? 'mastered' : ''}">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                            <h3 style="margin:0; font-size:15px; font-weight:800;">${escapeHtml(g.title || `专题 ${idx + 1}`)}</h3>
                            <button type="button" class="btn btn-sm ${isMastered ? 'btn-primary' : ''}" onclick="toggleKbMasteredStudy('${escapeHtml(gid)}')">${isMastered ? '已背会' : '标记已背'}</button>
                        </div>
                        <div style="margin-top:8px; font-size:13px; color:#334155; line-height:1.7; white-space:pre-wrap;">${escapeHtml(text)}</div>
                    </div>`;
            }).join('') || `<div style="text-align:center; color:#94a3b8; padding:24px;">无匹配导学卡</div>`;
        }

        const masteredCnt = [...cards, ...guides].filter((x, i) => kbMap[x.id || `sz_guide_${i}`]).length;
        container.innerHTML = `
            <div class="st-card">
                <div class="st-teacher-head">
                    <div>
                        <h1 class="st-teacher-name">政治理论与常识判断核心背诵卡</h1>
                        <div class="st-teacher-meta"><span class="st-tag green">已背会 ${masteredCnt} / ${cards.length + guides.length}</span></div>
                    </div>
                </div>
                <div class="st-tabs">
                    <button type="button" class="st-tab-btn ${activeTab === 'cards' ? 'active' : ''}" onclick="setPublicSubTab('cards')">常识高频卡 (${cards.length})</button>
                    <button type="button" class="st-tab-btn ${activeTab === 'guides' ? 'active' : ''}" onclick="setPublicSubTab('guides')">时政专题导学 (${guides.length})</button>
                </div>
                <div style="margin:14px 0;"><input type="text" class="st-input" style="max-width:340px;" value="${escapeHtml(stState.publicSearch)}" placeholder="搜索关键词..." oninput="setPublicSearch(this.value)"></div>
                <div id="st-public-list-body">${listHtml}</div>
            </div>`;
        return;
    }

    if (d === 'shenlun' && data) {
        const sops = Array.isArray(data.sops) ? data.sops : [];
        const cases = Array.isArray(data.cases) ? data.cases : [];
        const quotes = Array.isArray(data.quotes) ? data.quotes : [];
        const cntEl = document.getElementById('cnt-pub-shenlun');
        if (cntEl) cntEl.textContent = String(sops.length + cases.length + quotes.length);
        const activeTab = ['sops', 'cases', 'quotes'].includes(stState.publicSubTab) ? stState.publicSubTab : 'sops';
        let bodyHtml = '';

        if (activeTab === 'sops') {
            bodyHtml = sops.filter(s => !q || JSON.stringify(s).toLowerCase().includes(q)).map(s => {
                const txt = Array.isArray(s.blocks) ? s.blocks.join('\n\n') : (s.content || '');
                return `
                    <div class="st-kb-card">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                            <h3 style="margin:0; font-size:15px; font-weight:800;">${escapeHtml(s.title || '')}</h3>
                            <button type="button" class="btn btn-sm" onclick="copyTextSafe(decodeURIComponent('${encodeURIComponent(txt)}'))">复制全文</button>
                        </div>
                        <div style="margin-top:10px; font-size:13px; color:#334155; line-height:1.75; white-space:pre-wrap;">${escapeHtml(txt)}</div>
                    </div>`;
            }).join('');
        } else if (activeTab === 'cases') {
            bodyHtml = cases.filter(c => !q || JSON.stringify(c).toLowerCase().includes(q)).map((c, idx) => {
                const cid = c.id || `sl_case_${idx}`;
                const isMastered = Boolean(kbMap[cid]);
                const txt = c.content || c.summary || c.detail || '';
                return `
                    <div class="st-kb-card ${isMastered ? 'mastered' : ''}">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                            <h3 style="margin:0; font-size:14.5px; font-weight:800;">${escapeHtml(c.title || `高分案例 ${idx + 1}`)}</h3>
                            <div style="display:flex; gap:6px;">
                                <button type="button" class="btn btn-sm" onclick="copyTextSafe(decodeURIComponent('${encodeURIComponent((c.title || '') + '\n' + txt)}'))">复制</button>
                                <button type="button" class="btn btn-sm ${isMastered ? 'btn-primary' : ''}" onclick="toggleKbMasteredStudy('${escapeHtml(cid)}')">${isMastered ? '已背会' : '标记已背'}</button>
                            </div>
                        </div>
                        <div style="margin-top:8px; font-size:13px; color:#334155; line-height:1.7; white-space:pre-wrap;">${escapeHtml(txt)}</div>
                    </div>`;
            }).join('');
        } else {
            bodyHtml = quotes.filter(x => !q || JSON.stringify(x).toLowerCase().includes(q)).map((qt, idx) => {
                const qid = qt.id || `sl_quote_${idx}`;
                const isMastered = Boolean(kbMap[qid]);
                const quoteText = qt.quote || qt.text || qt.content || '';
                const theme = qt.theme || qt.category || qt.usage || '';
                return `
                    <div class="st-kb-card ${isMastered ? 'mastered' : ''}">
                        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                            <div style="flex:1;">
                                ${theme ? `<span class="st-tag gray" style="margin-bottom:6px;">${escapeHtml(theme)}</span>` : ''}
                                <div style="font-size:14px; font-weight:700; line-height:1.65;">${escapeHtml(quoteText)}</div>
                            </div>
                            <div style="display:flex; gap:6px; flex-shrink:0;">
                                <button type="button" class="btn btn-sm" onclick="copyTextSafe(decodeURIComponent('${encodeURIComponent(quoteText)}'))">复制金句</button>
                                <button type="button" class="btn btn-sm ${isMastered ? 'btn-primary' : ''}" onclick="toggleKbMasteredStudy('${escapeHtml(qid)}')">${isMastered ? '已背会' : '标记已背'}</button>
                            </div>
                        </div>
                    </div>`;
            }).join('');
        }

        container.innerHTML = `
            <div class="st-card">
                <h1 class="st-teacher-name">浙江申论（C卷）SOP、高分案例与金句库</h1>
                <div class="st-tabs">
                    <button type="button" class="st-tab-btn ${activeTab === 'sops' ? 'active' : ''}" onclick="setPublicSubTab('sops')">答题 SOP (${sops.length})</button>
                    <button type="button" class="st-tab-btn ${activeTab === 'cases' ? 'active' : ''}" onclick="setPublicSubTab('cases')">高分案例 (${cases.length})</button>
                    <button type="button" class="st-tab-btn ${activeTab === 'quotes' ? 'active' : ''}" onclick="setPublicSubTab('quotes')">通用金句 (${quotes.length})</button>
                </div>
                <div style="margin:14px 0;"><input type="text" class="st-input" style="max-width:340px;" value="${escapeHtml(stState.publicSearch)}" placeholder="搜索 SOP / 案例 / 金句..." oninput="setPublicSearch(this.value)"></div>
                <div id="st-public-list-body">${bodyHtml || '<div style="text-align:center; color:#94a3b8; padding:24px;">无匹配内容</div>'}</div>
            </div>`;
    }
}

// ========================================================
// 4. 右侧工作区：老师文件夹 3 大核心标签页
// ========================================================
function renderTeacherWorkspace(container) {
    const isLocalMode = stState.fsStatus === 'granted' && Boolean(stState.activeFolderName);
    const folderObj = isLocalMode ? stState.localFolders.find(f => f.folderName === stState.activeFolderName) : null;
    const teacherObj = getStudyMergedTeachers().find(t => t.id === stState.activeTeacherId) || null;
    const displayName = (folderObj && folderObj.displayName) || (teacherObj && teacherObj.name) || stState.activeFolderName || '名师工作区';
    const domainId = (folderObj && folderObj.domain) || (teacherObj && teacherObj.domain) || 'xingce';
    const moduleName = (folderObj && folderObj.module) || (teacherObj && teacherObj.module) || '';
    const dName = (DOMAIN_META[domainId] && DOMAIN_META[domainId].shortName) || '行测';

    const files = isLocalMode ? (stState.scanCache.files || []) : [];
    const skillFiles = isLocalMode ? (stState.scanCache.skillFiles || []) : [];
    const parsedFiles = isLocalMode ? (stState.scanCache.parsedFiles || []) : [];

    const customPapers = GKTStore.readCustomPapersSnapshot();
    const teacherPapers = [...stCatalog, ...Object.values(customPapers || {})].filter(p => p && p.teacherId === stState.activeTeacherId);

    let tabBodyHtml = '';

    if (stState.teacherTab === 'files') {
        if (!isLocalMode) {
            tabBodyHtml = `<div style="text-align:center; padding:32px 16px; color:#64748b; font-size:13.5px;">连接桌面端本地工作区目录后，可在此直接管理原始字幕、PDF 讲义与 PPT 文件。</div>`;
        } else {
            const filtered = files.filter(f => stState.fileFilter === 'all' || f.kind === stState.fileFilter);
            const rowsHtml = filtered.length > 0 ? filtered.map(f => {
                const statusBadge = f.status === 'skill_done'
                    ? `<span class="st-tag green">已提炼 Skill</span>`
                    : (f.status === 'parsed' ? `<span class="st-tag">已解析缓存</span>` : `<span class="st-tag amber">待处理</span>`);
                let actionBtn = '';
                if (f.kind === 'subtitle') {
                    actionBtn = `<button type="button" class="btn btn-sm btn-primary" onclick="openChapterSkillFromSubtitle('${escapeHtml(f.relPath)}', '${escapeHtml(f.baseName)}', '${escapeHtml(f.ext)}')">提炼本章 Skill</button>`;
                } else if (f.kind === 'pdf') {
                    actionBtn = `<button type="button" class="btn btn-sm btn-primary" onclick="openPdfWorkbench('${escapeHtml(f.relPath)}', '${escapeHtml(f.baseName)}')">预览与解析</button>`;
                } else if (f.kind === 'ppt') {
                    actionBtn = `<button type="button" class="btn btn-sm btn-primary" onclick="parsePptxAndExtract('${escapeHtml(f.relPath)}', '${escapeHtml(f.baseName)}')">解析 PPT 文字</button>`;
                }
                return `
                    <div class="st-file-row">
                        <div class="st-file-main">
                            <div class="st-file-name">${escapeHtml(f.relPath)}</div>
                            <div class="st-file-meta">
                                ${statusBadge}
                                <span>.${escapeHtml(f.ext.toUpperCase())}</span>
                                <span>${formatFileSize(f.size)}</span>
                                <span>${formatDateShort(f.lastModified)}</span>
                            </div>
                        </div>
                        <div class="st-file-actions">
                            ${actionBtn}
                            <button type="button" class="btn btn-sm" style="color:#dc2626;" onclick="deleteLocalSourceFile('${escapeHtml(f.relPath)}')">删除</button>
                        </div>
                    </div>`;
            }).join('') : `<div style="text-align:center; padding:28px; color:#94a3b8; font-size:13px;">当前筛选下暂无文件，可拖拽或点击上方区域上传，或在本地文件夹放好文件后点击顶部「重新扫描本地变更」。</div>`;

            tabBodyHtml = `
                <div class="st-dropzone" id="st-upload-dropzone"
                     onclick="document.getElementById('st-local-upload-input').click()"
                     ondragover="event.preventDefault(); this.classList.add('dragover');"
                     ondragleave="this.classList.remove('dragover');"
                     ondrop="handleLocalFolderDrop(event)">
                    <div style="font-size:14px; font-weight:800; color:#1d4ed8;">上传讲义、PDF 或字幕到本目录</div>
                    <div style="font-size:12px; color:#64748b; margin-top:4px;">支持 .srt / .vtt / .txt / .md / .pdf / .pptx，选完直接写入本机文件夹（也可直接在 Windows 文件夹放好后点顶部刷新）</div>
                    <input type="file" id="st-local-upload-input" multiple accept=".srt,.vtt,.txt,.md,.pdf,.pptx" style="display:none;" onchange="handleLocalFolderFilePick(event)">
                </div>

                <div class="st-filter-pills">
                    <button type="button" class="st-pill ${stState.fileFilter === 'all' ? 'active' : ''}" onclick="setFileFilter('all')">全部 (${files.length})</button>
                    <button type="button" class="st-pill ${stState.fileFilter === 'subtitle' ? 'active' : ''}" onclick="setFileFilter('subtitle')">字幕 / 文本 (${files.filter(x => x.kind === 'subtitle').length})</button>
                    <button type="button" class="st-pill ${stState.fileFilter === 'pdf' ? 'active' : ''}" onclick="setFileFilter('pdf')">PDF 讲义 (${files.filter(x => x.kind === 'pdf').length})</button>
                    <button type="button" class="st-pill ${stState.fileFilter === 'ppt' ? 'active' : ''}" onclick="setFileFilter('ppt')">PPTX (${files.filter(x => x.kind === 'ppt').length})</button>
                </div>

                <div style="display:flex; flex-direction:column; gap:8px;">${rowsHtml}</div>`;
        }
    } else if (stState.teacherTab === 'skills') {
        const syncedMeta = GKTStore.getTeacherMasterSkill(stState.activeTeacherId);
        const masterLen = (stState.masterSkillText || '').trim().length;

        const chaptersHtml = isLocalMode ? (skillFiles.length > 0 ? skillFiles.map(sf => {
            const isChecked = stState.chapterSkillsChecked[sf.relPath] !== false;
            const isExp = stState.expandedSkillPath === sf.relPath;
            const contentVal = stState.chapterSkillsContent[sf.relPath] || '';
            return `
                <div class="st-skill-card">
                    <div class="st-skill-head">
                        <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:13.5px; font-weight:700;">
                            <input type="checkbox" ${isChecked ? 'checked' : ''} onchange="toggleChapterSkillCheck('${escapeHtml(sf.relPath)}', this.checked)" style="width:16px; height:16px; accent-color:#2563eb;">
                            <span>${escapeHtml(sf.name)}</span>
                        </label>
                        <div style="display:flex; gap:6px; align-items:center;">
                            <span style="font-size:11.5px; color:#64748b;">${formatDateShort(sf.lastModified)}</span>
                            <button type="button" class="btn btn-sm" onclick="toggleExpandChapterSkill('${escapeHtml(sf.relPath)}')">${isExp ? '收起' : '查看 / 编辑'}</button>
                            <button type="button" class="btn btn-sm" style="color:#dc2626;" onclick="deleteChapterSkillFile('${escapeHtml(sf.relPath)}')">删除</button>
                        </div>
                    </div>
                    <div class="st-skill-editor ${isExp ? 'open' : ''}">
                        <textarea class="st-textarea" id="skill-edit-${encodeURIComponent(sf.relPath)}" style="min-height:170px;">${escapeHtml(contentVal)}</textarea>
                        <div style="display:flex; justify-content:flex-end; margin-top:8px;">
                            <button type="button" class="btn btn-sm btn-primary" onclick="saveEditedChapterSkill('${escapeHtml(sf.relPath)}')">写回本地文件</button>
                        </div>
                    </div>
                </div>`;
        }).join('') : `<div style="text-align:center; padding:24px; color:#94a3b8; font-size:13px;">暂无章节 Skill。请先到「本地文件管理」对字幕或 PDF 讲义点击「提炼本章 Skill」。</div>`) : `<div style="font-size:12.5px; color:#64748b;">连接本地工作区后可管理分章 Skill 文件；当前可直接查看或编辑已同步的总 Skill。</div>`;

        tabBodyHtml = `
            <div style="border:1px solid #bfdbfe; background:#f8fafc; border-radius:12px; padding:16px 18px; margin-bottom:18px;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px;">
                    <div>
                        <div style="font-size:15px; font-weight:800; color:#0f172a;">名师总 Skill（master_skill.md）</div>
                        <div style="font-size:12px; color:#475569; margin-top:2px;">
                            刷题页「问名师」选中该老师时将优先自动注入此总纲 · 当前约 <strong>${masterLen}</strong> 字${syncedMeta && syncedMeta.chapterCount ? ` · 基于 ${syncedMeta.chapterCount} 讲提炼` : ''}
                        </div>
                    </div>
                    <div style="display:flex; gap:8px; flex-wrap:wrap;">
                        ${isLocalMode ? `<button type="button" class="btn btn-sm btn-primary" onclick="openMasterSkillSynthesisModal()">从章节 Skill 汇总生成总 Skill</button>` : ''}
                        <button type="button" class="btn btn-sm" onclick="saveMasterSkillManualEdit()">保存并同步总 Skill</button>
                    </div>
                </div>
                <textarea id="st-master-skill-editor" class="st-textarea" style="min-height:220px; background:#ffffff;" placeholder="尚未生成总 Skill。可先在「本地文件管理」提炼几讲章节 Skill，再点击上方「从章节 Skill 汇总生成总 Skill」一键融合为 1500~2500 字总纲...">${escapeHtml(stState.masterSkillText || '')}</textarea>
            </div>

            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
                <div style="font-size:14px; font-weight:800; color:#0f172a;">章节 Skill 列表（_workspace/chapter_skills/ · 共 ${skillFiles.length} 份）</div>
                <span style="font-size:12px; color:#64748b;">勾选要参与汇总的章节</span>
            </div>
            <div style="display:flex; flex-direction:column; gap:10px;">${chaptersHtml}</div>`;
    } else {
        const parsedHtml = isLocalMode && parsedFiles.length > 0 ? parsedFiles.map(pf => {
            const isQ = pf.name.endsWith('_questions.json');
            return `
                <div class="st-file-row">
                    <div class="st-file-main">
                        <div class="st-file-name">${escapeHtml(pf.name)}</div>
                        <div class="st-file-meta">
                            <span class="st-tag ${isQ ? 'green' : 'gray'}">${isQ ? '标准题库 JSON' : 'PDF 文本缓存'}</span>
                            <span>${formatFileSize(pf.size)}</span>
                            <span>${formatDateShort(pf.lastModified)}</span>
                        </div>
                    </div>
                    <div class="st-file-actions">
                        ${isQ ? `<button type="button" class="btn btn-sm btn-primary" onclick="importLocalQuestionsJsonFile('${escapeHtml(pf.relPath)}', '${escapeHtml(pf.name)}')">导入到刷题库</button>` : ''}
                        <button type="button" class="btn btn-sm" style="color:#dc2626;" onclick="deleteLocalWorkspaceArtifact('${escapeHtml(pf.relPath)}')">删除</button>
                    </div>
                </div>`;
        }).join('') : `<div style="font-size:13px; color:#94a3b8; padding:14px; text-align:center; background:#f8fafc; border-radius:10px;">暂无本地 PDF/PPT 解析产物</div>`;

        const papersHtml = teacherPapers.length > 0 ? teacherPapers.map(p => `
            <div class="st-file-row">
                <div class="st-file-main">
                    <div class="st-file-name">${escapeHtml(p.name)}</div>
                    <div class="st-file-meta"><span>${escapeHtml(p.module || '综合')}</span><span>${p.total || (p.questions && p.questions.length) || 0} 题</span></div>
                </div>
                <a href="practice.html?paper=${encodeURIComponent(p.id)}" class="btn btn-sm btn-primary" style="text-decoration:none;">开刷</a>
            </div>`).join('') : `<div style="font-size:13px; color:#94a3b8; padding:14px; text-align:center; background:#f8fafc; border-radius:10px;">暂无归属该老师的已入库试卷</div>`;

        tabBodyHtml = `
            <div style="font-size:14px; font-weight:800; color:#0f172a; margin-bottom:10px;">本地解析缓存与题库产物（_workspace/parsed_pdf/）</div>
            <div style="display:flex; flex-direction:column; gap:8px; margin-bottom:20px;">${parsedHtml}</div>
            <div style="font-size:14px; font-weight:800; color:#0f172a; margin-bottom:10px;">已入库配套讲义试卷（共 ${teacherPapers.length} 套）</div>
            <div style="display:flex; flex-direction:column; gap:8px;">${papersHtml}</div>`;
    }

    container.innerHTML = `
        <div class="st-card">
            <div class="st-teacher-head">
                <div>
                    <h1 class="st-teacher-name">${escapeHtml(displayName)}</h1>
                    <div class="st-teacher-meta">
                        <span class="st-tag">${escapeHtml(dName)}</span>
                        ${moduleName ? `<span class="st-tag gray">${escapeHtml(moduleName)}</span>` : ''}
                        ${isLocalMode ? `<span class="st-tag gray">本地目录：${escapeHtml(stState.activeFolderName)}</span>` : ''}
                    </div>
                </div>
            </div>

            <div class="st-tabs">
                <button type="button" class="st-tab-btn ${stState.teacherTab === 'files' ? 'active' : ''}" onclick="switchTeacherTab('files')">本地文件管理 (${files.length})</button>
                <button type="button" class="st-tab-btn ${stState.teacherTab === 'skills' ? 'active' : ''}" onclick="switchTeacherTab('skills')">名师 Skill 中心 (${skillFiles.length})</button>
                <button type="button" class="st-tab-btn ${stState.teacherTab === 'outputs' ? 'active' : ''}" onclick="switchTeacherTab('outputs')">配套题库与解析产物 (${parsedFiles.length + teacherPapers.length})</button>
            </div>

            <div style="margin-top:16px;">${tabBodyHtml}</div>
        </div>`;
}

function renderWorkspace() {
    const container = document.getElementById('st-main-workspace');
    if (!container) return;
    if (stState.viewType === 'public') {
        renderPublicWorkspace(container);
    } else {
        renderTeacherWorkspace(container);
    }
}

// ========================================================
// 5. 新建本地老师/机构文件夹 & 文件上传/删除
// ========================================================
function syncNewFolderModuleOptions() {
    const domain = document.getElementById('st-nf-domain')?.value || 'xingce';
    const sel = document.getElementById('st-nf-module');
    if (!sel) return;
    const mods = getTaxonomyModulesFrom(stTaxonomy, domain);
    sel.innerHTML = `<option value="">综合 / 全部模块</option>` + mods.map(m => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`).join('');
}

function openNewFolderModal() {
    document.getElementById('st-nf-name').value = '';
    document.getElementById('st-nf-desc').value = '';
    syncNewFolderModuleOptions();
    document.getElementById('modal-new-folder').classList.add('open');
}
function closeNewFolderModal() {
    document.getElementById('modal-new-folder').classList.remove('open');
}

async function confirmCreateTeacherFolder() {
    const name = (document.getElementById('st-nf-name').value || '').trim();
    const domain = document.getElementById('st-nf-domain').value || 'xingce';
    const module = document.getElementById('st-nf-module').value || '';
    const desc = (document.getElementById('st-nf-desc').value || '').trim();
    if (!name) { alert('请填写老师 / 机构名称'); return; }

    const snap = GKTStore.readUserDataSnapshot();
    const list = Array.isArray(snap.customTeachers) ? [...snap.customTeachers] : [];
    let existing = list.find(t => t.name === name);
    const teacherId = existing ? existing.id : ('teacher_local_' + Date.now());
    if (!existing) {
        list.push({ id: teacherId, name, kind: 'teacher', domain, module, desc, paperIds: [] });
        GKTStore.mergeAndSaveUserData({ customTeachers: list });
        GKTStore.pushCloudProgress({ customTeachers: list }).catch(() => {});
    }

    if (stState.fsStatus === 'granted') {
        try {
            const created = await GKTLocalFS.createTeacherFolder(name, { teacherId, name, domain, module, desc });
            closeNewFolderModal();
            await rescanLocalWorkspace(false);
            await selectLocalTeacherFolder(created.folderName, 'files');
            showStToast(`已在本地工作区创建目录：${created.folderName}`);
            return;
        } catch (e) {
            alert('创建本地目录失败：' + e.message);
            return;
        }
    }

    closeNewFolderModal();
    selectSyncedTeacher(teacherId);
    showStToast(`已添加老师档案：${name}`);
}

async function handleLocalFolderFilePick(event) {
    const files = event.target.files;
    event.target.value = '';
    if (!files || files.length === 0) return;
    await uploadFilesToActiveFolder(files);
}

async function handleLocalFolderDrop(event) {
    event.preventDefault();
    const dz = document.getElementById('st-upload-dropzone');
    if (dz) dz.classList.remove('dragover');
    const files = event.dataTransfer && event.dataTransfer.files;
    if (!files || files.length === 0) return;
    await uploadFilesToActiveFolder(files);
}

async function uploadFilesToActiveFolder(fileList) {
    if (stState.fsStatus !== 'granted' || !stState.activeFolderName) return;
    try {
        const copied = await GKTLocalFS.copyFilesToTeacherFolder(stState.activeFolderName, fileList);
        await rescanLocalWorkspace(false);
        showStToast(`已写入本机目录 ${copied.length} 个文件`);
    } catch (e) {
        alert('写入本地文件失败：' + e.message);
    }
}

async function deleteLocalSourceFile(relPath) {
    if (!confirm(`确定从本机硬盘删除文件「${relPath}」吗？（此操作不可撤销）`)) return;
    try {
        await GKTLocalFS.deleteFile(stState.activeFolderName, relPath);
        await rescanLocalWorkspace(false);
        showStToast('已删除本地文件');
    } catch (e) {
        alert('删除失败：' + e.message);
    }
}

// ========================================================
// 6. 单章 Skill 提炼弹窗（字幕 / PDF / PPTX 统一入口）
// ========================================================
async function openChapterSkillFromSubtitle(relPath, baseName, ext) {
    try {
        const raw = await GKTLocalFS.readText(stState.activeFolderName, relPath);
        const cleaned = cleanSubtitleText(raw, ext);
        openChapterSkillModalWithText(baseName, cleaned, relPath);
    } catch (e) {
        alert('读取字幕文件失败：' + e.message);
    }
}

async function openChapterSkillModalWithText(baseName, cleanedText, sourceName) {
    const safeBase = String(baseName || 'lesson').replace(/[\\/:*?"<>|]/g, '_');
    const targetRelPath = `_workspace/chapter_skills/${safeBase}_skill.md`;
    stState.csContext = { folderName: stState.activeFolderName, baseName: safeBase, targetRelPath, sourceName };

    document.getElementById('st-cs-title').textContent = `提炼本章 Skill · ${sourceName || safeBase}`;
    document.getElementById('st-cs-target-path').value = `${stState.activeFolderName}/${targetRelPath}`;
    document.getElementById('st-cs-source').value = cleanedText || '';

    const existing = stState.fsStatus === 'granted'
        ? await GKTLocalFS.readTextOptional(stState.activeFolderName, targetRelPath)
        : null;
    stState._csInitialOutput = existing || '';
    document.getElementById('st-cs-output').value = stState._csInitialOutput;

    const hasApi = GKTStore.hasLocalAiConfig();
    const btn = document.getElementById('btn-cs-local-api');
    const hint = document.getElementById('st-cs-api-hint');
    if (btn) { btn.disabled = !hasApi; btn.style.opacity = hasApi ? '1' : '0.55'; }
    if (hint) hint.textContent = hasApi ? '已配置本机 API，可一键直出' : '未配置 API（可使用模式 A 复制给外部 AI）';

    document.getElementById('modal-chapter-skill').classList.add('open');
}

function closeChapterSkillModal(force = false) {
    if (!force) {
        const cur = (document.getElementById('st-cs-output')?.value || '');
        const dirty = cur !== (stState._csInitialOutput || '');
        if ((dirty || stAiControllers.chapter) && !confirm('当前有未保存的单章 Skill 内容或正在生成中，确定要关闭吗？')) {
            return;
        }
    }
    stopStudyLocalAi('chapter');
    document.getElementById('modal-chapter-skill').classList.remove('open');
}

function buildChapterSkillFullPrompt() {
    const basePrompt = GKTStore.getChapterSkillPrompt();
    const src = (document.getElementById('st-cs-source').value || '').trim();
    const folderObj = stState.localFolders.find(f => f.folderName === stState.activeFolderName);
    const tName = (folderObj && folderObj.displayName) || stState.activeFolderName || '';
    return `${basePrompt}\n\n授课老师：${tName}\n课程文件：${stState.csContext ? stState.csContext.sourceName : ''}\n\n【本讲清洗后课程文本】：\n${src}`;
}

function copyChapterSkillPrompt() {
    copyTextSafe(buildChapterSkillFullPrompt(), '已复制「单章提炼 Prompt + 原文」，粘贴给外部 AI 后将结果贴回下方即可');
}

const stAiControllers = { chapter: null, master: null, questions: null };

function stopStudyLocalAi(kind) {
    if (stAiControllers[kind]) {
        try { stAiControllers[kind].abort(); } catch (e) {}
    }
}

async function runLocalApiChapterSkill() {
    const btn = document.getElementById('btn-cs-local-api');
    const stopBtn = document.getElementById('btn-cs-stop-api');
    const oldText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'AI 提炼中...';
    if (stopBtn) stopBtn.style.display = 'inline-flex';
    stAiControllers.chapter = new AbortController();
    try {
        const reply = await GKTStore.callLocalAiChat([
            { role: 'system', content: '你是专业公考教研专家，擅长从课程字幕与讲义中提炼高密度、可直接复用的方法论与讲题风格。' },
            { role: 'user', content: buildChapterSkillFullPrompt() }
        ], { temperature: 0.35, maxTokens: 3200, timeoutMs: 60000, signal: stAiControllers.chapter.signal });
        document.getElementById('st-cs-output').value = reply.trim();
        showStToast('本章 Skill 提炼完成，请检查后点击写入本地');
    } catch (e) {
        if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
            showStToast(e.message);
        } else {
            alert('本地 API 调用失败：' + e.message + '\n\n请改用模式 A 复制给外部 AI。');
        }
    } finally {
        stAiControllers.chapter = null;
        btn.disabled = false;
        btn.textContent = oldText;
        if (stopBtn) stopBtn.style.display = 'none';
    }
}

async function saveChapterSkillToDisk() {
    const ctx = stState.csContext;
    const content = (document.getElementById('st-cs-output').value || '').trim();
    if (!ctx || !content) { alert('请先生成或粘贴单章 Skill 内容'); return; }
    try {
        await GKTLocalFS.writeText(ctx.folderName, ctx.targetRelPath, content);
        stState.chapterSkillsContent[ctx.targetRelPath] = content;
        GKTStore.recordDailyActivity('lessons', 1);
        closeChapterSkillModal(true);
        await rescanLocalWorkspace(false);
        showStToast(`已写入本地 ${ctx.targetRelPath}（今日听课 +1）`);
    } catch (e) {
        alert('写入本地文件失败：' + e.message);
    }
}

// ========================================================
// 7. 名师总 Skill 中心（章节编辑 + 汇总生成 + 双向同步）
// ========================================================
function toggleChapterSkillCheck(relPath, checked) {
    stState.chapterSkillsChecked[relPath] = Boolean(checked);
}

async function toggleExpandChapterSkill(relPath) {
    if (stState.expandedSkillPath === relPath) {
        stState.expandedSkillPath = '';
        renderWorkspace();
        return;
    }
    try {
        stState.chapterSkillsContent[relPath] = await GKTLocalFS.readText(stState.activeFolderName, relPath);
    } catch (e) {
        stState.chapterSkillsContent[relPath] = '';
    }
    stState.expandedSkillPath = relPath;
    renderWorkspace();
}

async function saveEditedChapterSkill(relPath) {
    const ta = document.getElementById(`skill-edit-${encodeURIComponent(relPath)}`);
    if (!ta) return;
    try {
        await GKTLocalFS.writeText(stState.activeFolderName, relPath, ta.value);
        stState.chapterSkillsContent[relPath] = ta.value;
        showStToast('章节 Skill 已写回本地文件');
    } catch (e) {
        alert('写回失败：' + e.message);
    }
}

async function deleteChapterSkillFile(relPath) {
    if (!confirm(`确定删除章节 Skill「${relPath}」吗？`)) return;
    try {
        await GKTLocalFS.deleteFile(stState.activeFolderName, relPath);
        await rescanLocalWorkspace(false);
        showStToast('已删除章节 Skill');
    } catch (e) {
        alert('删除失败：' + e.message);
    }
}

async function saveMasterSkillManualEdit() {
    const txt = (document.getElementById('st-master-skill-editor')?.value || '').trim();
    stState.masterSkillText = txt;
    const chapterCount = (stState.scanCache.skillFiles || []).length;
    if (stState.fsStatus === 'granted' && stState.activeFolderName) {
        try {
            await GKTLocalFS.writeText(stState.activeFolderName, '_workspace/master_skill.md', txt);
        } catch (e) {
            console.warn('本地 master_skill.md 写入失败，继续同步至浏览器存储:', e);
        }
    }
    if (stState.activeTeacherId) {
        GKTStore.saveTeacherMasterSkill(stState.activeTeacherId, txt, chapterCount, true);
    }
    if (stState.fsStatus === 'granted' && stState.activeFolderName) {
        await rescanLocalWorkspace(false);
    } else {
        renderWorkspace();
    }
    showStToast('名师总 Skill 已保存并同步（刷题页「问名师」已即时生效）');
}

async function openMasterSkillSynthesisModal() {
    const selectedPaths = (stState.scanCache.skillFiles || [])
        .map(sf => sf.relPath)
        .filter(p => stState.chapterSkillsChecked[p] !== false);
    if (selectedPaths.length === 0) {
        alert('请先在下方勾选至少 1 份章节 Skill。');
        return;
    }
    for (const p of selectedPaths) {
        if (!stState.chapterSkillsContent[p]) {
            stState.chapterSkillsContent[p] = await GKTLocalFS.readText(stState.activeFolderName, p).catch(() => '');
        }
    }
    stState._synthesisPaths = selectedPaths;
    document.getElementById('st-ms-summary').textContent = `已选中 ${selectedPaths.length} 份章节 Skill 参与汇总去重，将融合生成约 1500~2500 字的《名师方法论与风格总纲》。`;
    stState._msInitialOutput = stState.masterSkillText || '';
    document.getElementById('st-ms-output').value = stState._msInitialOutput;

    const hasApi = GKTStore.hasLocalAiConfig();
    const btn = document.getElementById('btn-ms-local-api');
    const hint = document.getElementById('st-ms-api-hint');
    if (btn) { btn.disabled = !hasApi; btn.style.opacity = hasApi ? '1' : '0.55'; }
    if (hint) hint.textContent = hasApi ? '已配置本机 API，可一键汇总' : '未配置 API（可使用模式 A 复制汇总 Prompt）';

    document.getElementById('modal-master-skill').classList.add('open');
}
function closeMasterSkillModal(force = false) {
    if (!force) {
        const cur = (document.getElementById('st-ms-output')?.value || '');
        const dirty = cur !== (stState._msInitialOutput || '');
        if ((dirty || stAiControllers.master) && !confirm('当前有未保存的总 Skill 内容或正在汇总中，确定要关闭吗？')) {
            return;
        }
    }
    stopStudyLocalAi('master');
    document.getElementById('modal-master-skill').classList.remove('open');
}

function buildMasterSkillSynthesisPrompt() {
    const basePrompt = GKTStore.getMasterSkillPrompt();
    const folderObj = stState.localFolders.find(f => f.folderName === stState.activeFolderName);
    const tName = (folderObj && folderObj.displayName) || stState.activeFolderName || '';
    const paths = stState._synthesisPaths || [];
    const body = paths.map((p, i) => `### 【第 ${i + 1} 份章节 Skill：${p.split('/').pop()}】\n${stState.chapterSkillsContent[p] || ''}`).join('\n\n---\n\n');
    return `${basePrompt}\n\n目标名师：${tName}\n参与汇总章节数：${paths.length} 份\n\n${body}`;
}

function copyMasterSkillPrompt() {
    copyTextSafe(buildMasterSkillSynthesisPrompt(), '已复制「总 Skill 汇总 Prompt + 全部章节 Skill」，贴给外部 AI 后将总纲贴回下方保存');
}

async function runLocalApiMasterSkill() {
    const btn = document.getElementById('btn-ms-local-api');
    const stopBtn = document.getElementById('btn-ms-stop-api');
    const oldText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'AI 正在汇总总纲...';
    if (stopBtn) stopBtn.style.display = 'inline-flex';
    stAiControllers.master = new AbortController();
    try {
        const reply = await GKTStore.callLocalAiChat([
            { role: 'system', content: '你是公考教研架构师，擅长将多份零散章节教学笔记融合去重为精炼、可直接作为 System Prompt 使用的名师总纲。' },
            { role: 'user', content: buildMasterSkillSynthesisPrompt() }
        ], { temperature: 0.35, maxTokens: 4096, timeoutMs: 60000, signal: stAiControllers.master.signal });
        document.getElementById('st-ms-output').value = reply.trim();
        showStToast('总 Skill 汇总完成，核对后点击确认写入');
    } catch (e) {
        if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
            showStToast(e.message);
        } else {
            alert('本地 API 汇总失败：' + e.message + '\n\n请改用模式 A 复制给外部 AI。');
        }
    } finally {
        stAiControllers.master = null;
        btn.disabled = false;
        btn.textContent = oldText;
        if (stopBtn) stopBtn.style.display = 'none';
    }
}

async function saveSynthesizedMasterSkill() {
    const txt = (document.getElementById('st-ms-output').value || '').trim();
    if (!txt) { alert('总 Skill 内容不能为空'); return; }
    const chCnt = (stState._synthesisPaths || []).length || (stState.scanCache.skillFiles || []).length;
    stState.masterSkillText = txt;
    if (stState.fsStatus === 'granted' && stState.activeFolderName) {
        await GKTLocalFS.writeText(stState.activeFolderName, '_workspace/master_skill.md', txt);
    }
    if (stState.activeTeacherId) {
        GKTStore.saveTeacherMasterSkill(stState.activeTeacherId, txt, chCnt, true);
    }
    closeMasterSkillModal(true);
    await rescanLocalWorkspace(false);
    showStToast('已写入 master_skill.md 并同步至刷题页「问名师」');
}

// ========================================================
// 8. PDF 按需阅读与解析工作台（pdf.js 懒加载 + Tesseract.js 按需 OCR）
// ========================================================
async function destroyCurrentPdfDocAndCanvas() {
    const ps = stState.pdfState;
    if (ps.pdfDoc) {
        try { await ps.pdfDoc.destroy(); } catch (_) {}
        ps.pdfDoc = null;
    }
    const canvas = document.getElementById('st-pdf-canvas');
    if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
    }
}

async function openPdfWorkbench(relPath, baseName) {
    await destroyCurrentPdfDocAndCanvas();
    document.getElementById('modal-pdf-workbench').classList.add('open');
    document.getElementById('st-pdf-title').textContent = `PDF 预览与解析 · ${relPath}`;
    document.getElementById('st-pdf-page-info').textContent = '正在加载 PDF...';
    document.getElementById('st-pdf-extracted-text').value = '';
    document.getElementById('st-pdf-ocr-bar').style.display = 'none';

    const ps = stState.pdfState;
    ps.folderName = stState.activeFolderName;
    ps.relPath = relPath;
    ps.baseName = baseName;
    ps.pagesTextMap = {};
    ps.scannedPages = [];
    ps.ocrRunning = false;
    ps.ocrPaused = false;

    try {
        const pdfjsLib = await ensurePdfJsLoaded();
        const file = await GKTLocalFS.readFileBlob(ps.folderName, relPath);
        const buf = await file.arrayBuffer();
        const doc = await pdfjsLib.getDocument({ data: buf }).promise;
        ps.pdfDoc = doc;
        ps.totalPages = doc.numPages;
        ps.currentPage = 1;

        document.getElementById('st-pdf-range-start').value = '1';
        document.getElementById('st-pdf-range-end').value = String(Math.min(20, doc.numPages));
        document.getElementById('st-pdf-range-end').max = String(doc.numPages);

        // 若本地已有解析缓存，先恢复
        const cacheRaw = await GKTLocalFS.readTextOptional(ps.folderName, `_workspace/parsed_pdf/${baseName}_text.json`);
        if (cacheRaw) {
            try {
                const cached = JSON.parse(cacheRaw);
                if (cached && cached.pages && typeof cached.pages === 'object') {
                    ps.pagesTextMap = cached.pages;
                    refreshPdfExtractedTextarea();
                    showStToast(`已载入本地缓存（已解析 ${Object.keys(ps.pagesTextMap).length} 页）`);
                }
            } catch (e) {}
        }

        await renderPdfSinglePage(1);
    } catch (e) {
        alert('打开 PDF 失败：' + e.message);
    }
}

async function closePdfWorkbenchModal(force = false) {
    if (!force && stState.pdfState.ocrRunning) {
        if (!confirm('当前正在执行本地 OCR 识别（已识别页已自动缓存），确定暂停并关闭工作台吗？')) {
            return;
        }
    }
    stState.pdfState.ocrPaused = true;
    document.getElementById('modal-pdf-workbench').classList.remove('open');
    await destroyCurrentPdfDocAndCanvas();
}

async function renderPdfSinglePage(pageNum) {
    const ps = stState.pdfState;
    if (!ps.pdfDoc) return;
    const clamped = Math.max(1, Math.min(ps.totalPages, Number(pageNum) || 1));
    ps.currentPage = clamped;
    document.getElementById('st-pdf-page-info').textContent = `第 ${clamped} / ${ps.totalPages} 页`;

    const page = await ps.pdfDoc.getPage(clamped);
    const viewport = page.getViewport({ scale: 1.35 });
    const canvas = document.getElementById('st-pdf-canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: ctx, viewport }).promise;
}

function pdfStepPage(delta) {
    renderPdfSinglePage(stState.pdfState.currentPage + delta);
}
function pdfJumpToPage() {
    const v = parseInt(document.getElementById('st-pdf-jump-in')?.value || '1', 10);
    renderPdfSinglePage(v);
}

function refreshPdfExtractedTextarea() {
    const ps = stState.pdfState;
    const pageNums = Object.keys(ps.pagesTextMap).map(Number).sort((a, b) => a - b);
    const combined = pageNums.map(n => `--- 第 ${n} 页 ---\n${(ps.pagesTextMap[n] && ps.pagesTextMap[n].text) || ''}`).join('\n\n');
    const ta = document.getElementById('st-pdf-extracted-text');
    if (ta) ta.value = combined;
}

async function persistPdfTextCache() {
    const ps = stState.pdfState;
    const payload = {
        fileName: ps.relPath,
        totalPages: ps.totalPages,
        updatedAt: Date.now(),
        pages: ps.pagesTextMap
    };
    await GKTLocalFS.writeText(ps.folderName, `_workspace/parsed_pdf/${ps.baseName}_text.json`, JSON.stringify(payload, null, 2));
}

async function extractPdfPages(startPage, endPage) {
    const ps = stState.pdfState;
    if (!ps.pdfDoc) return;
    const s = Math.max(1, Math.min(ps.totalPages, Number(startPage) || 1));
    const e = Math.max(s, Math.min(ps.totalPages, Number(endPage) || s));
    const scanned = [];

    showStToast(`正在提取 P${s} - P${e} 文字...`);
    for (let p = s; p <= e; p++) {
        // 如果已 OCR 过且文字有效，则不覆盖
        if (ps.pagesTextMap[p] && ps.pagesTextMap[p].ocr && (ps.pagesTextMap[p].text || '').trim().length >= 25) {
            continue;
        }
        const page = await ps.pdfDoc.getPage(p);
        const textContent = await page.getTextContent();
        const text = textContent.items.map(it => it.str || '').join(' ').replace(/\s+/g, ' ').trim();
        ps.pagesTextMap[p] = { text, ocr: false };
        const effectiveLen = text.replace(/\s+/g, '').length;
        if (effectiveLen < 25) scanned.push(p);
    }

    ps.scannedPages = scanned;
    await persistPdfTextCache();
    refreshPdfExtractedTextarea();
    await rescanLocalWorkspace(false);

    const ocrBar = document.getElementById('st-pdf-ocr-bar');
    const ocrMsg = document.getElementById('st-pdf-ocr-msg');
    if (scanned.length > 0 && ocrBar && ocrMsg) {
        ocrBar.style.display = 'block';
        ocrMsg.textContent = `检测到 ${scanned.length} 页疑似纯图片扫描页（有效字数 < 25）：P${scanned.slice(0, 8).join(', P')}${scanned.length > 8 ? '…' : ''}。可点击下方按钮逐页本地 OCR（每页实时落盘缓存，随时可暂停）。`;
        document.getElementById('st-pdf-ocr-fill').style.width = '0%';
    } else if (ocrBar) {
        ocrBar.style.display = 'none';
        showStToast(`P${s}-P${e} 文字提取完成并已缓存到本地`);
    }
}

function extractPdfTextRange() {
    const s = document.getElementById('st-pdf-range-start')?.value || 1;
    const e = document.getElementById('st-pdf-range-end')?.value || 20;
    extractPdfPages(s, e);
}

function extractPdfTextAll() {
    extractPdfPages(1, stState.pdfState.totalPages);
}

function pausePdfOcr() {
    stState.pdfState.ocrPaused = true;
    showStToast('正在暂停 OCR（当前页完成后停止，已识别页已缓存）');
}

async function runPdfOcrOnScannedPages() {
    const ps = stState.pdfState;
    if (!ps.pdfDoc || !ps.scannedPages || ps.scannedPages.length === 0) return;
    if (ps.ocrRunning) return;

    ps.ocrRunning = true;
    ps.ocrPaused = false;
    const startBtn = document.getElementById('btn-pdf-start-ocr');
    const pauseBtn = document.getElementById('btn-pdf-pause-ocr');
    const msgEl = document.getElementById('st-pdf-ocr-msg');
    const fillEl = document.getElementById('st-pdf-ocr-fill');
    if (startBtn) startBtn.disabled = true;
    if (pauseBtn) pauseBtn.style.display = 'inline-flex';

    let worker = null;
    try {
        if (msgEl) msgEl.textContent = '正在加载 Tesseract.js 与中文语言包（首次需下载模型，请稍候）...';
        const Tesseract = await ensureTesseractLoaded();
        worker = await Tesseract.createWorker('chi_sim+eng');

        const targets = ps.scannedPages.filter(pNum => !(ps.pagesTextMap[pNum] && ps.pagesTextMap[pNum].ocr && ps.pagesTextMap[pNum].text));
        if (targets.length === 0) {
            if (msgEl) msgEl.textContent = '所有扫描页均已识别并缓存，无需重复 OCR。';
            return;
        }
        const offCanvas = document.createElement('canvas');
        const offCtx = offCanvas.getContext('2d');

        for (let i = 0; i < targets.length; i++) {
            if (ps.ocrPaused) break;
            const pNum = targets[i];
            if (msgEl) msgEl.textContent = `正在本地 OCR 第 ${pNum} 页（${i + 1} / ${targets.length}）...`;
            const page = await ps.pdfDoc.getPage(pNum);
            const vp = page.getViewport({ scale: 1.8 });
            offCanvas.width = vp.width;
            offCanvas.height = vp.height;
            await page.render({ canvasContext: offCtx, viewport: vp }).promise;

            const { data } = await worker.recognize(offCanvas);
            ps.pagesTextMap[pNum] = { text: (data && data.text ? data.text.trim() : ''), ocr: true };
            // 每识别完 1 页立刻写入本地缓存，中断不丢进度
            await persistPdfTextCache();
            refreshPdfExtractedTextarea();
            if (fillEl) fillEl.style.width = `${Math.round(((i + 1) / targets.length) * 100)}%`;
        }

        if (msgEl) {
            msgEl.textContent = ps.ocrPaused
                ? 'OCR 已暂停，已识别的页面已全部写入本地缓存，下次可继续。'
                : '扫描页本地 OCR 全部完成并已写入缓存！';
        }
        await rescanLocalWorkspace(false);
    } catch (e) {
        alert('本地 OCR 失败：' + e.message);
    } finally {
        if (worker) { try { await worker.terminate(); } catch (e) {} }
        ps.ocrRunning = false;
        if (startBtn) startBtn.disabled = false;
        if (pauseBtn) pauseBtn.style.display = 'none';
    }
}

function sendExtractedTextToChapterSkill() {
    const txt = (document.getElementById('st-pdf-extracted-text')?.value || '').trim();
    if (!txt) { alert('请先提取 PDF 文字'); return; }
    const ps = stState.pdfState;
    closePdfWorkbenchModal();
    openChapterSkillModalWithText(ps.baseName, txt, ps.relPath);
}

// ========================================================
// 9. PPTX 解析 & PDF/PPTX 文本拆解为标准题库 JSON
// ========================================================
async function parsePptxAndExtract(relPath, baseName) {
    try {
        showStToast('正在解析 PPTX 幻灯片文字...');
        const JSZip = await ensureJsZipLoaded();
        const file = await GKTLocalFS.readFileBlob(stState.activeFolderName, relPath);
        const zip = await JSZip.loadAsync(file);
        const slideNames = Object.keys(zip.files)
            .filter(name => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
            .sort((a, b) => {
                const na = parseInt(a.match(/slide(\d+)/i)[1], 10);
                const nb = parseInt(b.match(/slide(\d+)/i)[1], 10);
                return na - nb;
            });

        const parser = new DOMParser();
        const slidesText = [];
        for (let i = 0; i < slideNames.length; i++) {
            const xmlStr = await zip.files[slideNames[i]].async('string');
            const xmlDoc = parser.parseFromString(xmlStr, 'application/xml');
            const nodes = xmlDoc.getElementsByTagName('a:t');
            const texts = [];
            for (let j = 0; j < nodes.length; j++) {
                const t = (nodes[j].textContent || '').trim();
                if (t) texts.push(t);
            }
            if (texts.length > 0) {
                slidesText.push(`--- 幻灯片 ${i + 1} ---\n${texts.join(' ')}`);
            }
        }
        const merged = slidesText.join('\n\n');
        if (!merged) {
            alert('该 PPTX 中未提取到文本内容（可能是纯图片 PPT）。');
            return;
        }
        await GKTLocalFS.writeText(stState.activeFolderName, `_workspace/parsed_pdf/${baseName}_text.json`, JSON.stringify({
            fileName: relPath,
            slideCount: slideNames.length,
            updatedAt: Date.now(),
            text: merged
        }, null, 2));
        await rescanLocalWorkspace(false);
        openChapterSkillModalWithText(baseName, merged, relPath);
    } catch (e) {
        alert('解析 PPTX 失败：' + e.message);
    }
}

function openQuestionsExtractModalFromPdf() {
    const txt = (document.getElementById('st-pdf-extracted-text')?.value || '').trim();
    if (!txt) { alert('请先提取文字'); return; }
    const ps = stState.pdfState;
    closePdfWorkbenchModal();
    openExtractQuestionsModal(ps.baseName, txt);
}

function openExtractQuestionsModal(baseName, sourceText) {
    const safeBase = String(baseName || 'handout').replace(/[\\/:*?"<>|]/g, '_');
    stState.eqContext = {
        folderName: stState.activeFolderName,
        baseName: safeBase,
        targetRelPath: `_workspace/parsed_pdf/${safeBase}_questions.json`
    };
    document.getElementById('st-eq-title').textContent = `拆解讲义为标准题库 JSON · ${safeBase}`;
    document.getElementById('st-eq-source').value = sourceText || '';
    document.getElementById('st-eq-json').value = '';

    const hasApi = GKTStore.hasLocalAiConfig();
    const btn = document.getElementById('btn-eq-local-api');
    const hint = document.getElementById('st-eq-api-hint');
    if (btn) { btn.disabled = !hasApi; btn.style.opacity = hasApi ? '1' : '0.55'; }
    if (hint) hint.textContent = hasApi ? '已配置本机 API，可直接拆题' : '未配置 API（可使用模式 A 复制发外部 AI）';

    document.getElementById('modal-extract-questions').classList.add('open');
}
function closeExtractQuestionsModal(force = false) {
    if (!force) {
        const cur = (document.getElementById('st-eq-json')?.value || '').trim();
        if ((cur || stAiControllers.questions) && !confirm('当前有未保存的拆题 JSON 或正在生成中，确定要关闭吗？')) {
            return;
        }
    }
    stopStudyLocalAi('questions');
    document.getElementById('modal-extract-questions').classList.remove('open');
}

function copyExtractQuestionsPrompt() {
    const basePrompt = GKTStore.getAiPaperPrompt();
    const src = (document.getElementById('st-eq-source').value || '').trim();
    copyTextSafe(`${basePrompt}\n\n【讲义原文】：\n${src}`, '已复制「制卷 Prompt + 讲义原文」');
}

async function runLocalApiExtractQuestions() {
    const btn = document.getElementById('btn-eq-local-api');
    const stopBtn = document.getElementById('btn-eq-stop-api');
    const oldText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'AI 拆题中...';
    if (stopBtn) stopBtn.style.display = 'inline-flex';
    stAiControllers.questions = new AbortController();
    try {
        const basePrompt = GKTStore.getAiPaperPrompt();
        const src = (document.getElementById('st-eq-source').value || '').trim();
        const reply = await GKTStore.callLocalAiChat([
            { role: 'system', content: '你是公考题库结构化助手，只输出严格合法的标准 JSON。' },
            { role: 'user', content: `${basePrompt}\n\n【讲义原文】：\n${src}` }
        ], { temperature: 0.25, maxTokens: 4096, timeoutMs: 60000, signal: stAiControllers.questions.signal });
        document.getElementById('st-eq-json').value = reply.trim();
        showStToast('拆题完成，请检查 JSON 后保存');
    } catch (e) {
        if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
            showStToast(e.message);
        } else {
            alert('拆题失败：' + e.message);
        }
    } finally {
        stAiControllers.questions = null;
        btn.disabled = false;
        btn.textContent = oldText;
        if (stopBtn) stopBtn.style.display = 'none';
    }
}

async function saveExtractedQuestionsToDisk(andImport) {
    const raw = (document.getElementById('st-eq-json').value || '').trim();
    if (!raw) { alert('请先生成或粘贴标准题库 JSON'); return; }
    try {
        const parsed = GKTStore.cleanAndParseAiJson(raw);
        const qList = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.questions) ? parsed.questions : []);
        if (qList.length === 0) throw new Error('JSON 中未找到有效 questions 题目数组');
        const ctx = stState.eqContext;
        if (stState.fsStatus === 'granted' && ctx) {
            await GKTLocalFS.writeText(ctx.folderName, ctx.targetRelPath, JSON.stringify(parsed, null, 2));
        }
        if (andImport) {
            importQuestionsObjectToCustomPapers(parsed, (parsed && parsed.name) || (ctx && ctx.baseName) || '讲义例题');
        }
        closeExtractQuestionsModal(true);
        await rescanLocalWorkspace(false);
        showStToast(andImport ? `已保存至本地并导入 ${qList.length} 道题到刷题库` : `已保存至本地 ${ctx.targetRelPath}`);
    } catch (e) {
        alert('JSON 校验或保存失败：' + e.message);
    }
}

function importQuestionsObjectToCustomPapers(parsed, fallbackName) {
    const qList = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.questions) ? parsed.questions : []);
    const folderObj = stState.localFolders.find(f => f.folderName === stState.activeFolderName);
    const teacherName = (folderObj && folderObj.displayName) || stState.activeFolderName || '讲义';
    const domain = (parsed && parsed.domain) || (folderObj && folderObj.domain) || 'xingce';
    const mod = (parsed && parsed.module) || (folderObj && folderObj.module) || '综合';

    const customPapers = GKTStore.readCustomPapersSnapshot();
    const pid = `paper_local_${Date.now()}`;
    const normQs = qList.map((q, idx) => {
        let opts = q.options || [];
        if (!Array.isArray(opts) && opts && typeof opts === 'object') {
            opts = Object.entries(opts).map(([k, v]) => ({ key: k, text: String(v) }));
        }
        const baseObj = {
            id: `${pid}_${idx + 1}`,
            paperId: pid,
            serialNumber: idx + 1,
            domain: q.domain || domain,
            module: q.module || mod,
            subModule: q.subModule || '',
            type_label: q.type_label || (q.is_multi ? '多选题' : '单选题'),
            is_multi: Boolean(q.is_multi),
            stem: q.stem || q.name || '',
            options: opts,
            answer: q.answer || '',
            analysis: q.analysis || '',
            tip: q.tip || '',
            hasTip: Boolean(q.tip || q.hasTip),
            teacherId: stState.activeTeacherId || null
        };
        return (typeof GKTStore !== 'undefined' && typeof GKTStore.autoClassifyQuestion === 'function')
            ? GKTStore.autoClassifyQuestion(baseObj, { domain, module: mod })
            : baseObj;
    });
    customPapers[pid] = {
        id: pid,
        name: (parsed && parsed.name) ? parsed.name : `${teacherName} · ${fallbackName}`,
        domain,
        module: mod,
        examKind: '专题',
        paperType: 'teacher',
        teacherId: stState.activeTeacherId || null,
        total: normQs.length,
        questions: normQs,
        createdAt: Date.now()
    };
    GKTStore.saveCustomPapersAsync(customPapers).catch(e => {
        console.error('保存讲义题库失败:', e);
    });
}

async function importLocalQuestionsJsonFile(relPath, fileName) {
    try {
        const raw = await GKTLocalFS.readText(stState.activeFolderName, relPath);
        const parsed = GKTStore.cleanAndParseAiJson(raw);
        importQuestionsObjectToCustomPapers(parsed, fileName.replace(/_questions\.json$/i, ''));
        renderWorkspace();
        showStToast('已导入到刷题库，可在下方点击「开刷」');
    } catch (e) {
        alert('导入失败：' + e.message);
    }
}

async function deleteLocalWorkspaceArtifact(relPath) {
    if (!confirm(`确定删除本地缓存产物「${relPath}」吗？`)) return;
    try {
        await GKTLocalFS.deleteFile(stState.activeFolderName, relPath);
        await rescanLocalWorkspace(false);
        showStToast('已删除解析产物');
    } catch (e) {
        alert('删除失败：' + e.message);
    }
}

// ========================================================
// 10. 页面启动初始化
// ========================================================
async function initStudyPage() {
    await GKTStore.initCustomPapersStorage();
    const meta = await GKTStore.loadCoreMetadataFiles();
    stCatalog = meta.catalog;
    stTaxonomy = meta.taxonomy;
    stBuiltinTeachers = meta.teachers;

    const fsRes = await GKTLocalFS.restoreWorkspaceRoot();
    stState.fsStatus = fsRes.status;
    stState.fsRootName = fsRes.name || '';
    renderFsStatusBar();

    if (stState.fsStatus === 'granted') {
        stState.localFolders = await GKTLocalFS.listTeacherFolders();
    }

    renderSidebar();
    renderWorkspace();
}

window.addEventListener('gkt-custom-papers-updated', () => {
    renderSidebar();
    if (stState.viewType === 'teacher' && stState.teacherTab === 'outputs') {
        renderWorkspace();
    }
});

// 跨标签页同步：当其他页面更新了自定义老师或学习中心数据时静默刷新侧边栏
window.addEventListener('storage', (ev) => {
    if (!ev || !ev.key) return;
    if (ev.key === STORAGE_KEY_DATA || ev.key === STORAGE_KEY_PAPERS) {
        renderSidebar();
        if (stState.viewType === 'teacher' && !stState.activeFolderName && stState.activeTeacherId) {
            const ms = GKTStore.getTeacherMasterSkill(stState.activeTeacherId);
            stState.masterSkillText = ms ? ms.content : '';
            renderWorkspace();
        }
    }
});

document.addEventListener('DOMContentLoaded', initStudyPage);
