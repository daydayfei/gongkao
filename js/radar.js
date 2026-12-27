// =========================================================================
// 公考通 · 雷达（抖音 / B站 博主追更、视频速览提取与知识蒸馏台）(js/radar.js)
// =========================================================================

const STORAGE_KEY_LOCAL_RADAR_COOKIES = 'gongkaotong_local_radar_cookies'; // 严格本地隔离，绝不上传 KV
const STORAGE_KEY_RADAR_SUMMARY = 'gkt_radar_summary_v1'; // 轻量跨页摘要，供首页大厅展示「广场续学」卡片

const radarState = {
    captureOpen: false,   // 默认折叠顶部导入框，为内容区释放首屏空间
    mode: 'online',       // 'online' (在线追更) | 'local' (本地体系课)
    localView: 'mindmap', // 'mindmap' (交互思维导图) | 'outline' (目录清单)
    collapsedBranches: new Set(),
    theaterHandoutPath: '',
    view: 'all',          // 'all' | 'unread' | 'pool'
    subject: '',          // '' | '面试' | '行测' | '申论' | '技巧'
    platform: '',         // '' | 'douyin' | 'bilibili' | 'qstheory'
    issue: '',            // '' | '2026年第24期'（仅求是期刊筛选）
    extractFilter: '',    // '' | 'done' | 'raw'
    creatorId: '',        // '' | creator.id
    layout: 'grid',       // 'grid' | 'list'
    theaterItemId: '',    // 当前影院分屏大视图打开的视频 ID
    theaterTab: 'ai',     // 'ai' (AI提炼) | 'transcript' (完整文稿)
    theaterPasteMode: false,
    theaterMaximized: false,
    theaterSplitPct: Number(localStorage.getItem('gkt_radar_split_pct')) || 44,
    liveStreamMap: {},    // { [itemId]: { status, pct, text } } 实时流式转写缓冲
    playbackRate: 1.25,   // 页内播放默认倍速
    sortBy: 'time',       // 'time' (按真实创作时间) | 'likes' (按点赞)
    feedLimit: 20,        // 20 | 50 | 100 | 200
    selectedIds: new Set(),
    extractingIds: new Set(),
    batchRunning: false,
    batchCancel: false,
    batchQueue: [],       // [{ id, title, status: 'pending'|'running'|'done'|'error', pct, chars, msg }]
    queueCollapsed: false,
    search: '',
    companionOnline: false,
    companionInfo: null,
    distillCreatorId: '',
    distillAbort: null,
    askCreatorId: '',
    askItemId: '',
    askMessages: [],
    askAbort: null
};

const RADAR_PLATFORM_META = {
    douyin: { label: '抖音', cls: 'is-douyin' },
    bilibili: { label: 'B站', cls: 'is-bilibili' },
    qstheory: { label: '求是', cls: 'is-qstheory' },
    local: { label: '本地课', cls: 'is-local' }
};

const RADAR_SUMMARIZE_PROMPT = `请你作为资深公考教研助手，提炼以下短视频口播文稿的核心干货，严格返回 JSON（不要附加解释文字）：
{
  "title": "如果原标题为空请拟一个15字以内精准标题，否则沿用原标题",
  "summary": [
    "核心速览第1条（一句话说明讲了什么题型/核心结论）",
    "核心速览第2条（核心破题框架或解题步骤）",
    "核心速览第3条（关键反模板/避坑亮点）"
  ],
  "takeaways": "可直接复用的口诀、框架模板或高分金句（纯文本，可换行）"
}`;

function _rdEsc(s) {
    return (typeof GKTUI !== 'undefined' && GKTUI.escapeHtml)
        ? GKTUI.escapeHtml(s)
        : String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function _rdToast(msg, type = 'info') {
    if (typeof GKTUI !== 'undefined' && GKTUI.showToast) GKTUI.showToast(msg, type);
    else alert(msg);
}

// =========================================================================
// 0. 无限容量双层存储层：浏览器 IndexedDB + 本机伴侣硬盘 (companion/data/radar_db.json)
//    彻底剥离 localStorage 5MB 容量上限，防止海量文稿触发 QuotaExceededError
// =========================================================================
const _RD_IDB_NAME = 'gongkaotong_radar_idb';
const _RD_IDB_STORE = 'kv';
const _RD_IDB_KEY = 'radar_main';

let _rdMemRadar = null;
let _rdDiskSyncTimer = null;
let _rdDiskSyncedOnce = false;

function _rdOpenIdb() {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') return reject(new Error('No IndexedDB'));
        const req = indexedDB.open(_RD_IDB_NAME, 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(_RD_IDB_STORE)) {
                db.createObjectStore(_RD_IDB_STORE);
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
    });
}

async function _rdIdbRead() {
    try {
        const db = await _rdOpenIdb();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(_RD_IDB_STORE, 'readonly');
            const req = tx.objectStore(_RD_IDB_STORE).get(_RD_IDB_KEY);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => reject(req.error);
        });
    } catch (e) {
        return null;
    }
}

async function _rdIdbWrite(radarObj) {
    try {
        const db = await _rdOpenIdb();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(_RD_IDB_STORE, 'readwrite');
            const req = tx.objectStore(_RD_IDB_STORE).put(radarObj, _RD_IDB_KEY);
            req.onsuccess = () => resolve(true);
            req.onerror = () => reject(req.error);
        });
    } catch (e) {
        console.warn('[Radar IDB] 写入失败:', e);
    }
}

function _rdNormalizeRadarObj(raw) {
    const r = (raw && typeof raw === 'object') ? raw : {};
    return {
        creators: Array.isArray(r.creators) ? r.creators : [],
        items: Array.isArray(r.items) ? r.items : [],
        deletedCreatorIds: (r.deletedCreatorIds && typeof r.deletedCreatorIds === 'object') ? r.deletedCreatorIds : {},
        deletedItemIds: (r.deletedItemIds && typeof r.deletedItemIds === 'object') ? r.deletedItemIds : {},
        companionUrl: String(r.companionUrl || 'http://127.0.0.1:8787').replace(/\/+$/, ''),
        updatedAt: Number(r.updatedAt || 0)
    };
}

function _rdSlimRadarForLocalStorage(r) {
    // localStorage 仅保留轻量配置与博主列表，绝不存大体积 items 文稿
    return {
        creators: Array.isArray(r.creators) ? r.creators : [],
        items: [],
        deletedCreatorIds: r.deletedCreatorIds || {},
        deletedItemIds: r.deletedItemIds || {},
        companionUrl: r.companionUrl || 'http://127.0.0.1:8787',
        updatedAt: Number(r.updatedAt || Date.now()),
        storedInIdb: true
    };
}

function _rdCountDistilledSummaries(r) {
    return ((r && r.items) || []).filter(it => Array.isArray(it.summary) && it.summary.length > 0).length;
}

function _rdScheduleDiskSync() {
    if (!radarState.companionOnline || !_rdMemRadar) return;
    clearTimeout(_rdDiskSyncTimer);
    _rdDiskSyncTimer = setTimeout(async () => {
        try {
            const snap = GKTStore.readUserDataSnapshot();
            const sh = snap.studyHub || {};
            const url = `${_rdResolveCompanionUrl(_rdMemRadar.companionUrl)}/api/radar/storage`;
            await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    version: 1,
                    updatedAt: _rdMemRadar.updatedAt || Date.now(),
                    radar: _rdMemRadar,
                    masterSkillByTeacher: sh.masterSkillByTeacher || {},
                    customTeachers: sh.customTeachers || []
                })
            });
        } catch (e) {
            console.warn('[Radar Disk] 同步硬盘失败:', e);
        }
    }, 450);
}

async function _rdSyncWithCompanionDisk() {
    if (!radarState.companionOnline) return;
    const cur = _rdReadData();
    const baseUrl = cur.companionUrl || 'http://127.0.0.1:8787';
    try {
        const res = await GKTStore.fetchWithTimeout(`${baseUrl}/api/radar/storage`, { method: 'GET' }, 8000);
        if (!res.ok) return;
        const j = await res.json();
        if (j && j.exists && j.data && j.data.radar) {
            const diskRadar = _rdNormalizeRadarObj(j.data.radar);
            const diskTs = Number(j.data.updatedAt || diskRadar.updatedAt || 0);
            const memTs = Number((_rdMemRadar && _rdMemRadar.updatedAt) || 0);
            const memItems = (_rdMemRadar && _rdMemRadar.items) ? _rdMemRadar.items.length : 0;
            const diskSumCnt = _rdCountDistilledSummaries(diskRadar);
            const memSumCnt = _rdCountDistilledSummaries(_rdMemRadar);

            // 若硬盘库更新、或内存为空、或硬盘包含更多已完成提炼的数据，或硬盘补齐了博主真实头像/简介，则同步本机硬盘
            const memCreators = (_rdMemRadar && Array.isArray(_rdMemRadar.creators)) ? _rdMemRadar.creators : [];
            const diskHasNewProfile = (diskRadar.creators || []).some(dc => {
                const mc = memCreators.find(x => x.id === dc.id);
                if (!mc) return false;
                return (dc.avatar && dc.avatar !== mc.avatar) || (dc.bio && !mc.bio);
            });
            if (memItems === 0 || diskTs > memTs || diskSumCnt > memSumCnt) {
                diskRadar.updatedAt = Math.max(diskTs, Date.now());
                _rdMemRadar = diskRadar;
                await _rdIdbWrite(_rdMemRadar);

                // 同步硬盘中的蒸馏总纲 (masterSkillByTeacher) 与名师档案到轻量 studyHub
                const diskSkills = (j.data.masterSkillByTeacher && typeof j.data.masterSkillByTeacher === 'object') ? j.data.masterSkillByTeacher : {};
                const diskTeachers = Array.isArray(j.data.customTeachers) ? j.data.customTeachers : [];
                try {
                    GKTStore.saveUserDataPatch(latest => {
                        const prevSh = latest.studyHub || {};
                        const nextSkills = { ...(prevSh.masterSkillByTeacher || {}), ...diskSkills };
                        const prevTeachers = Array.isArray(prevSh.customTeachers) ? [...prevSh.customTeachers] : [];
                        diskTeachers.forEach(dt => {
                            if (!dt || !dt.id) return;
                            const idx = prevTeachers.findIndex(t => t.id === dt.id);
                            if (idx >= 0) prevTeachers[idx] = { ...prevTeachers[idx], ...dt };
                            else prevTeachers.push(dt);
                        });
                        return {
                            radar: _rdSlimRadarForLocalStorage(_rdMemRadar),
                            studyHub: { ...prevSh, masterSkillByTeacher: nextSkills, customTeachers: prevTeachers }
                        };
                    });
                } catch (e) {}

                renderRadarAll();
                _rdSyncSummarySnapshot(_rdMemRadar);
                _tryConsumePendingRadarDeepLink();
                if (!_rdDiskSyncedOnce) {
                    _rdDiskSyncedOnce = true;
                    _rdToast(`已从本机硬盘加载 ${diskRadar.items.length} 条广场数据（IndexedDB + 硬盘双备份）`, 'success');
                }
                return;
            } else if (diskHasNewProfile && _rdMemRadar) {
                const diskCreatorMap = {};
                (diskRadar.creators || []).forEach(dc => { diskCreatorMap[dc.id] = dc; });
                _rdMemRadar.creators = _rdMemRadar.creators.map(mc => {
                    const dc = diskCreatorMap[mc.id];
                    if (!dc) return mc;
                    return {
                        ...mc,
                        avatar: dc.avatar || mc.avatar || '',
                        bio: (dc.avatar && dc.bio) ? dc.bio : (mc.bio || dc.bio || '')
                    };
                });
                await _rdIdbWrite(_rdMemRadar);
                try { GKTStore.saveUserDataPatch({ radar: _rdSlimRadarForLocalStorage(_rdMemRadar) }); } catch (e) {}
                renderRadarAll();
                _rdDiskSyncedOnce = true;
                return;
            }
        }
        // 若硬盘尚无数据或浏览器有更新的离线编辑，回写到本机硬盘
        if (_rdMemRadar && _rdMemRadar.items.length > 0) {
            _rdScheduleDiskSync();
        }
        _rdDiskSyncedOnce = true;
    } catch (e) {
        console.warn('[Radar Disk] 检查硬盘库异常:', e);
    }
}

async function _rdHydrateFromIdb() {
    const idbData = await _rdIdbRead();
    const snap = GKTStore.readUserDataSnapshot();
    const lsRadar = _rdNormalizeRadarObj(snap.radar);

    if (idbData && Array.isArray(idbData.items) && idbData.items.length > 0) {
        _rdMemRadar = _rdNormalizeRadarObj(idbData);
        // 若旧版 localStorage 仍残留大量 items，自动瘦身释放 5MB 配额
        if (lsRadar.items.length > 0) {
            try { GKTStore.saveUserDataPatch({ radar: _rdSlimRadarForLocalStorage(_rdMemRadar) }); } catch (e) {}
        }
    } else if (lsRadar.items.length > 0 || lsRadar.creators.length > 0) {
        // 首次无缝迁移：从旧 localStorage 迁入 IndexedDB，并立刻瘦身释放 localStorage
        lsRadar.updatedAt = lsRadar.updatedAt || Date.now();
        _rdMemRadar = lsRadar;
        await _rdIdbWrite(_rdMemRadar);
        try { GKTStore.saveUserDataPatch({ radar: _rdSlimRadarForLocalStorage(_rdMemRadar) }); } catch (e) {}
    } else {
        _rdMemRadar = lsRadar;
    }
}

function _rdResolveCompanionUrl(rawUrl) {
    const clean = String(rawUrl || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
    try {
        const host = window.location && window.location.hostname;
        const isLanHost = host && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
        if (isLanHost && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(clean)) {
            const portM = clean.match(/:(\d+)$/);
            const port = portM ? portM[1] : '8787';
            return `http://${host}:${port}`;
        }
    } catch (e) {}
    return clean;
}

function _rdReadData() {
    const snap = GKTStore.readUserDataSnapshot();
    const r = _rdMemRadar || _rdNormalizeRadarObj(snap.radar);
    return {
        creators: Array.isArray(r.creators) ? r.creators : [],
        items: Array.isArray(r.items) ? r.items : [],
        deletedCreatorIds: (r.deletedCreatorIds && typeof r.deletedCreatorIds === 'object') ? r.deletedCreatorIds : {},
        deletedItemIds: (r.deletedItemIds && typeof r.deletedItemIds === 'object') ? r.deletedItemIds : {},
        companionUrl: _rdResolveCompanionUrl(r.companionUrl),
        studyHub: snap.studyHub || {}
    };
}

function _rdSaveRadarPatch(updater) {
    const latest = GKTStore.readUserDataSnapshot();
    const cur = _rdMemRadar || _rdNormalizeRadarObj(latest.radar);
    const nextRadar = updater({
        creators: Array.isArray(cur.creators) ? [...cur.creators] : [],
        items: Array.isArray(cur.items) ? [...cur.items] : [],
        deletedCreatorIds: { ...(cur.deletedCreatorIds || {}) },
        deletedItemIds: { ...(cur.deletedItemIds || {}) },
        companionUrl: cur.companionUrl || 'http://127.0.0.1:8787'
    }, latest);

    let extraPatch = null;
    if (nextRadar && nextRadar._extraUserPatch) {
        extraPatch = nextRadar._extraUserPatch;
        delete nextRadar._extraUserPatch;
    }

    const normalized = _rdNormalizeRadarObj(nextRadar);
    normalized.updatedAt = Date.now();
    _rdMemRadar = normalized;

    // 1. 异步写入浏览器 IndexedDB（百 MB～GB 级，永不爆 localStorage）
    _rdIdbWrite(_rdMemRadar);
    _rdSyncSummarySnapshot(_rdMemRadar);
    // 2. 伴侣在线时异步原子写入本机硬盘 companion/data/radar_db.json
    _rdScheduleDiskSync();

    // 3. localStorage 只存轻量元数据 + 额外 studyHub 补丁（如 masterSkill）
    try {
        const lsPatch = { ...(extraPatch || {}), radar: _rdSlimRadarForLocalStorage(_rdMemRadar) };
        GKTStore.saveUserDataPatch(lsPatch);
    } catch (e) {
        console.warn('[Radar] 轻量 localStorage 写入告警（数据已安全写入 IndexedDB 与硬盘）:', e);
    }
    return _rdMemRadar;
}

function _rdReadLocalCookies() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY_LOCAL_RADAR_COOKIES);
        const obj = raw ? JSON.parse(raw) : {};
        return {
            douyin: String(obj.douyin || ''),
            bilibili: String(obj.bilibili || '')
        };
    } catch (e) {
        return { douyin: '', bilibili: '' };
    }
}

function _rdSaveLocalCookies(douyin, bilibili) {
    try {
        localStorage.setItem(STORAGE_KEY_LOCAL_RADAR_COOKIES, JSON.stringify({
            douyin: String(douyin || '').trim(),
            bilibili: String(bilibili || '').trim()
        }));
    } catch (e) {}
}

function normalizeSocialUrl(rawInput) {
    const raw = String(rawInput || '').trim();
    if (!raw) return { url: '', platform: 'douyin' };
    // 提取抖音/B站分享口令里的 URL
    const urlMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);
    let url = urlMatch ? urlMatch[0].replace(/[，。！？、）】]+$/, '') : raw;
    // 兼容直接粘贴 BV 号
    if (!/^https?:\/\//i.test(url) && /^BV[0-9A-Za-z]{8,14}$/i.test(url)) {
        url = `https://www.bilibili.com/video/${url}`;
    }
    let platform = 'douyin';
    if (/qstheory\.cn/i.test(url)) {
        platform = 'qstheory';
    } else if (/bilibili\.com|b23\.tv|^BV[0-9A-Za-z]{8,14}$/i.test(url)) {
        platform = 'bilibili';
    } else if (/douyin\.com|iesdouyin\.com/i.test(url)) {
        platform = 'douyin';
    }
    return { url, platform };
}

function _rdIsArticleItem(it) {
    if (!it) return false;
    return it.platform === 'qstheory' || it.contentType === 'article' || /\/article\/\d{10,25}/i.test(String(it.url || ''));
}

function _rdInferDouyinTimestamp(url) {
    // 抖音视频/专栏 ID 为 64 位雪花 ID，高 32 位即为精确的创作 Unix 秒时间戳（无需任何网络请求）
    const m = String(url || '').match(/\/(?:video|note|article)\/(\d{15,22})/);
    if (!m) return 0;
    try {
        const sec = Number(BigInt(m[1]) >> 32n);
        if (sec > 1480000000 && sec < 2100000000) return sec * 1000;
    } catch (e) {}
    return 0;
}

function _rdGetEffectivePubTime(it) {
    if (!it) return 0;
    // 抖音视频优先从 64 位雪花 ID 直接解出真实创作时间（彻底覆盖历史旧导入留下的导入日期）
    const inferred = _rdInferDouyinTimestamp(it.url);
    if (inferred > 0) return inferred;
    return Number(it.publishedAt || 0);
}

function _rdFormatTranscriptParagraphs(raw) {
    const str = String(raw || '').trim();
    if (!str) return [];
    // 若本身已按空行分段且每段合理，直接保留
    const existingParas = str.split(/\n\s*\n+/).map(p => p.trim()).filter(Boolean);
    if (existingParas.length >= 2 && existingParas.every(p => p.split('\n').length <= 3)) {
        return existingParas.map(p => p.replace(/\n+/g, ''));
    }
    // 将碎行智能合并成 150~220 字的自然段落
    const lines = str.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length <= 1) return [str];
    const paras = [];
    let buf = '';
    for (const line of lines) {
        if (buf) {
            const last = buf[buf.length - 1];
            if (!/[。！？，、；：,.!?;:]/.test(last)) {
                buf += '，';
            }
        }
        buf += line;
        const tail = buf[buf.length - 1];
        if ((buf.length >= 150 && /[。！？!?]/.test(tail)) || buf.length >= 230) {
            if (!/[。！？!?]/.test(tail)) buf += '。';
            paras.push(buf);
            buf = '';
        }
    }
    if (buf) paras.push(buf);
    return paras;
}

function _rdFormatSecTag(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function _rdRenderTimedTranscriptHtml(timedParas) {
    if (!Array.isArray(timedParas) || timedParas.length === 0) return '';
    return timedParas.map(para => {
        if (!Array.isArray(para) || para.length === 0) return '';
        const firstSec = Number(para[0].s || 0);
        const sentsHtml = para.map(seg => {
            const s = Number(seg.s || 0);
            const e = Number(seg.e || (s + 3));
            return `<span class="rd-sent" data-start="${s}" data-end="${e}" onclick="seekRadarVideo(${s})" title="点击跳转到 ${_rdFormatSecTag(s)}">${_rdEsc(seg.t)}</span>`;
        }).join('');
        return `<p class="rd-timed-para"><button type="button" class="rd-ts-chip" onclick="seekRadarVideo(${firstSec})" title="跳转到 ${_rdFormatSecTag(firstSec)}">${_rdFormatSecTag(firstSec)}</button>${sentsHtml}</p>`;
    }).join('');
}

function seekRadarVideo(sec) {
    const targetSec = Math.max(0, Number(sec) || 0);
    const v = document.getElementById('rd-theater-video');
    if (v) {
        try {
            v.currentTime = targetSec;
            v.play().catch(() => {});
            syncRadarActiveSentence(targetSec);
            return;
        } catch (e) {}
    }
    const iframe = document.querySelector('#rd-theater-left .rd-theater-iframe');
    if (iframe) {
        const curSrc = iframe.getAttribute('src') || '';
        const nextSrc = curSrc.replace(/&t=\d+/g, '') + `&t=${Math.floor(targetSec)}`;
        iframe.setAttribute('src', nextSrc);
        return;
    }
    _rdToast(`请先在左侧开启播放以跳转到 ${_rdFormatSecTag(targetSec)}`, 'info');
}

function syncRadarActiveSentence(currentSec) {
    const t = Number(currentSec) || 0;
    const nodes = document.querySelectorAll('#rd-theater-right .rd-sent');
    if (!nodes || nodes.length === 0) return;
    let activeNode = null;
    nodes.forEach(el => {
        const s = Number(el.dataset.start || 0);
        const e = Number(el.dataset.end || 0);
        const hit = (t >= s && t < e);
        el.classList.toggle('is-playing', hit);
        if (hit) activeNode = el;
    });
    if (activeNode) {
        const prev = document.querySelector('#rd-theater-right .rd-sent.is-playing');
        if (prev && prev === activeNode) return;
    }
}

function _rdParseStampedTranscript(raw) {
    // 识别豆包 / Kimi / SRT 等外部文稿里的时间戳：[00:15]、(01:32)、【02:10】、00:01:32 或行首 01:32
    const str = String(raw || '').trim();
    if (!str) return null;
    const tsRe = /(?:\[|\(|【|^|\n)\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\.\d+)?\s*(?:\]|\)|】|\s+)?/g;
    const matches = [];
    let m;
    while ((m = tsRe.exec(str)) !== null) {
        const h = m[1] ? Number(m[1]) : 0;
        const min = Number(m[2]);
        const sec = Number(m[3]);
        if (min >= 60 || sec >= 60) continue;
        matches.push({
            index: m.index,
            endIndex: tsRe.lastIndex,
            sec: h * 3600 + min * 60 + sec
        });
    }
    if (matches.length < 2) return null;

    const timedParas = [];
    for (let i = 0; i < matches.length; i++) {
        const cur = matches[i];
        const next = matches[i + 1];
        const body = str
            .slice(cur.endIndex, next ? next.index : str.length)
            .replace(/\r?\n+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (!body) continue;
        const endSec = next ? Math.max(cur.sec + 1, next.sec) : (cur.sec + 15);
        timedParas.push([{ s: cur.sec, e: endSec, t: body }]);
    }
    return timedParas.length >= 2 ? timedParas : null;
}

function _rdRenderTranscriptHtml(raw, timedParas = null) {
    if (Array.isArray(timedParas) && timedParas.length > 0) {
        return _rdRenderTimedTranscriptHtml(timedParas);
    }
    const parsedFromRaw = _rdParseStampedTranscript(raw);
    if (parsedFromRaw) {
        return _rdRenderTimedTranscriptHtml(parsedFromRaw);
    }
    const paras = _rdFormatTranscriptParagraphs(raw);
    if (paras.length === 0) return '';
    return paras.map(p => `<p>${_rdEsc(p)}</p>`).join('');
}

function _applyRadarTheaterSplit() {
    const shell = document.getElementById('rd-theater-shell');
    if (!shell) return;
    const pct = Math.max(26, Math.min(68, Number(radarState.theaterSplitPct) || 44));
    shell.style.setProperty('--rd-split-left', pct + '%');
    shell.classList.toggle('is-max', !!radarState.theaterMaximized);
}

function toggleRadarTheaterMax() {
    radarState.theaterMaximized = !radarState.theaterMaximized;
    _applyRadarTheaterSplit();
    const btn = document.getElementById('rd-btn-th-max');
    if (btn) btn.title = radarState.theaterMaximized ? '恢复窗口大小' : '全屏放大';
    if (btn) btn.textContent = radarState.theaterMaximized ? '❐' : '⛶';
}

function _initRadarTheaterResizer() {
    const resizer = document.getElementById('rd-theater-resizer');
    const shell = document.getElementById('rd-theater-shell');
    if (!resizer || !shell || resizer.dataset.inited) return;
    resizer.dataset.inited = '1';

    let dragging = false;
    resizer.addEventListener('pointerdown', (e) => {
        if (window.innerWidth <= 860) return;
        dragging = true;
        resizer.classList.add('dragging');
        resizer.setPointerCapture(e.pointerId);
        e.preventDefault();
    });
    resizer.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const rect = shell.getBoundingClientRect();
        if (rect.width <= 0) return;
        const pct = Math.round(((e.clientX - rect.left) / rect.width) * 100);
        radarState.theaterSplitPct = Math.max(26, Math.min(68, pct));
        _applyRadarTheaterSplit();
    });
    const endDrag = () => {
        if (!dragging) return;
        dragging = false;
        resizer.classList.remove('dragging');
        try { localStorage.setItem('gkt_radar_split_pct', String(radarState.theaterSplitPct)); } catch (e) {}
    };
    resizer.addEventListener('pointerup', endDrag);
    resizer.addEventListener('pointercancel', endDrag);
    resizer.addEventListener('dblclick', () => {
        radarState.theaterSplitPct = 44;
        _applyRadarTheaterSplit();
        try { localStorage.setItem('gkt_radar_split_pct', '44'); } catch (e) {}
    });
}

function _rdFormatShortDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const nowY = new Date().getFullYear();
    return (y === nowY) ? `${m}-${day}` : `${y}-${m}-${day}`;
}

function _rdFormatDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function _rdGetCreatorSkill(creatorId, studyHub) {
    const map = (studyHub && studyHub.masterSkillByTeacher) || {};
    return map[creatorId] || null;
}

// =========================================================================
// 1. 初始化与全页渲染
// =========================================================================
let _rdPendingDeepLinkItemId = '';
let _rdPendingDeepLinkBvid = '';
let _rdPendingDeepLinkCreatorName = '';
let _rdPendingDeepLinkSeekSec = 0;

function _rdSyncSummarySnapshot(r, watchedItem = null) {
    try {
        const prev = JSON.parse(localStorage.getItem(STORAGE_KEY_RADAR_SUMMARY) || '{}') || {};
        const items = Array.isArray(r && r.items) ? r.items : [];
        const creators = Array.isArray(r && r.creators) ? r.creators : [];
        const onlineItems = items.filter(it => it.platform !== 'local');
        const localItems = items.filter(it => it.platform === 'local');
        let lastWatched = prev.lastWatched || null;
        if (watchedItem && watchedItem.id) {
            lastWatched = {
                id: watchedItem.id,
                title: String(watchedItem.title || '').slice(0, 60),
                creatorId: watchedItem.creatorId || '',
                creatorName: watchedItem.creatorName || '',
                platform: watchedItem.platform || 'douyin',
                section: watchedItem.section || '',
                chapter: watchedItem.chapter || '',
                lastPosSec: Number(watchedItem.lastPosSec || 0),
                updatedAt: Date.now()
            };
        }
        const summary = {
            onlineTotal: onlineItems.length,
            onlineUnread: onlineItems.filter(it => !it.read).length,
            localCourses: creators.filter(c => c.platform === 'local').length,
            localLessons: localItems.length,
            localDone: localItems.filter(it => it.read).length,
            lastWatched,
            updatedAt: Date.now()
        };
        localStorage.setItem(STORAGE_KEY_RADAR_SUMMARY, JSON.stringify(summary));
    } catch (e) {}
}

function _tryConsumePendingRadarDeepLink() {
    const data = _rdReadData();
    if (_rdPendingDeepLinkItemId || _rdPendingDeepLinkBvid) {
        let hit = null;
        if (_rdPendingDeepLinkItemId) {
            hit = data.items.find(x => x.id === _rdPendingDeepLinkItemId);
        }
        if (!hit && _rdPendingDeepLinkBvid) {
            const bvLower = _rdPendingDeepLinkBvid.toLowerCase();
            hit = data.items.find(x => String(x.url || '').toLowerCase().includes(bvLower));
        }
        if (!hit) return;
        const targetId = hit.id;
        _rdPendingDeepLinkItemId = '';
        _rdPendingDeepLinkBvid = '';
        _rdPendingDeepLinkCreatorName = '';
        if (hit.platform === 'local') {
            radarState.mode = 'local';
            if (hit.creatorId) radarState.creatorId = hit.creatorId;
        } else {
            radarState.mode = 'online';
            if (hit.creatorId) radarState.creatorId = hit.creatorId;
        }
        renderRadarAll();
        openRadarTheater(targetId, _rdPendingDeepLinkSeekSec > 0 ? 'transcript' : '');
        return;
    }

    if (_rdPendingDeepLinkCreatorName) {
        const kw = _rdPendingDeepLinkCreatorName.trim().toLowerCase();
        const creator = data.creators.find(c => String(c.name || '').toLowerCase().includes(kw));
        if (!creator) return;
        _rdPendingDeepLinkCreatorName = '';
        radarState.mode = (creator.platform === 'local') ? 'local' : 'online';
        radarState.creatorId = creator.id;
        renderRadarAll();
    }
}

function toggleRadarCaptureDrawer(forceState) {
    radarState.captureOpen = (typeof forceState === 'boolean') ? forceState : !radarState.captureOpen;
    const card = document.getElementById('rd-capture-card');
    if (card) card.classList.toggle('is-open', radarState.captureOpen);
    const btn = document.getElementById('rd-btn-toggle-capture');
    if (btn) btn.classList.toggle('is-primary', radarState.captureOpen);
    if (radarState.captureOpen) {
        const inp = document.getElementById('rd-quick-url');
        if (inp) setTimeout(() => inp.focus(), 60);
    }
}

async function initRadarPage() {
    if (typeof GKTUI !== 'undefined' && GKTUI.renderNavbar) {
        GKTUI.renderNavbar('radar', { mountSelector: '#radar-navbar' });
    }
    if (typeof GKTStore !== 'undefined' && GKTStore.initCustomPapersStorage) {
        try { await GKTStore.initCustomPapersStorage(); } catch (e) {}
    }
    // 优先从浏览器 IndexedDB 水合大体积广场文稿（并自动瘦身旧 localStorage）
    await _rdHydrateFromIdb();
    _rdSyncSummarySnapshot(_rdMemRadar);

    // 解析跨页深链参数（如 radar.html?mode=local&item=xxx 或 radar.html?creator=xxx）
    try {
        const sp = new URLSearchParams(window.location.search);
        const qMode = sp.get('mode');
        const qCreator = sp.get('creator');
        const qCreatorName = sp.get('creatorName');
        const qItem = sp.get('item');
        const qBvid = sp.get('bvid');
        const qSeek = parseInt(sp.get('t') || '0', 10);
        if (qMode === 'local') {
            radarState.mode = 'local';
            const data0 = _rdReadData();
            const localCourses = data0.creators.filter(c => c.platform === 'local');
            radarState.creatorId = qCreator || (localCourses[0] ? localCourses[0].id : '');
        } else if (qCreator) {
            radarState.creatorId = qCreator;
        }
        if (qItem) _rdPendingDeepLinkItemId = qItem;
        if (qBvid) _rdPendingDeepLinkBvid = qBvid.trim();
        if (qCreatorName) _rdPendingDeepLinkCreatorName = qCreatorName.trim();
        if (Number.isFinite(qSeek) && qSeek > 0) _rdPendingDeepLinkSeekSec = qSeek;
    } catch (e) {}

    // 跨标签页同步监听
    window.addEventListener('storage', (e) => {
        if (e.key === STORAGE_KEY_DATA) renderRadarAll();
    });

    renderRadarAll();
    _tryConsumePendingRadarDeepLink();
    const ok = await checkCompanionHealth(false);
    if (ok) {
        await _rdSyncWithCompanionDisk();
    }
}

function renderRadarAll() {
    const data = _rdReadData();
    renderRadarSidebar(data);
    renderRadarQuickSelects(data);
    renderRadarCreatorBanner(data);
    renderRadarFeed(data);
}

function setRadarMode(mode) {
    radarState.mode = (mode === 'local') ? 'local' : 'online';
    const data = _rdReadData();
    if (radarState.mode === 'local') {
        const localCourses = data.creators.filter(c => c.platform === 'local');
        const cur = localCourses.find(c => c.id === radarState.creatorId);
        radarState.creatorId = cur ? cur.id : (localCourses[0] ? localCourses[0].id : '');
        radarState.platform = '';
        radarState.issue = '';
    } else {
        const cur = data.creators.find(c => c.id === radarState.creatorId);
        if (cur && cur.platform === 'local') radarState.creatorId = '';
    }
    radarState.selectedIds.clear();
    renderRadarAll();
}

function _rdRenderAvatarHtml(creator, baseClass, plat, initial) {
    const avatarUrl = String((creator && creator.avatar) || '').trim();
    const safeInitial = _rdEsc(initial);
    if (avatarUrl && (/^https?:\/\//i.test(avatarUrl) || /^images\//i.test(avatarUrl) || /^icons\//i.test(avatarUrl) || /^data:image\//i.test(avatarUrl))) {
        return `<span class="${baseClass} ${plat.cls} has-img" data-fallback="${safeInitial}"><img src="${_rdEsc(avatarUrl)}" alt="${_rdEsc((creator && creator.name) || '')}" referrerpolicy="no-referrer" loading="lazy" onerror="var p=this.parentElement;if(p){p.classList.remove('has-img');p.textContent=p.dataset.fallback||'';}"></span>`;
    }
    return `<span class="${baseClass} ${plat.cls}">${safeInitial}</span>`;
}

function _rdFormatBioInline(bio) {
    return String(bio || '').replace(/\r?\n+/g, ' · ').replace(/\s{2,}/g, ' ').trim();
}

function renderRadarSidebar(data) {
    const isLocalMode = radarState.mode === 'local';
    document.querySelectorAll('#rd-mode-switch .rd-mode-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.mode === radarState.mode);
    });
    const onlineNavCard = document.getElementById('rd-online-nav-card');
    if (onlineNavCard) onlineNavCard.style.display = isLocalMode ? 'none' : '';
    const captureCard = document.getElementById('rd-capture-card');
    if (captureCard) {
        if (isLocalMode) {
            radarState.captureOpen = false;
            captureCard.classList.remove('is-open');
        }
        captureCard.style.display = isLocalMode ? 'none' : '';
    }
    const toggleCaptureBtn = document.getElementById('rd-btn-toggle-capture');
    if (toggleCaptureBtn) toggleCaptureBtn.classList.toggle('is-primary', !isLocalMode && radarState.captureOpen);
    const feedToolbar = document.getElementById('rd-feed-toolbar');
    if (feedToolbar) feedToolbar.style.display = isLocalMode ? 'none' : '';

    const sideTitle = document.getElementById('rd-creators-side-title');
    const sideActions = document.getElementById('rd-creators-side-actions');
    if (sideTitle) sideTitle.textContent = isLocalMode ? '本地体系课' : '订阅博主 / 专栏';
    if (sideActions) {
        sideActions.innerHTML = isLocalMode
            ? `<button type="button" class="rd-mini-btn is-primary" onclick="openLocalCourseModal()">+ 挂载课程</button>`
            : `<button type="button" class="rd-mini-btn" style="color:#b91c1c; border-color:#fecaca; background:#fef2f2;" onclick="quickSubscribeQstheory()" title="一键订阅《求是》杂志（仅抓 2026 年起最新期刊）">+ 求是</button>
               <button type="button" class="rd-mini-btn" onclick="openCreatorModal()">+ 订阅</button>`;
    }

    const onlineItems = data.items.filter(it => it.platform !== 'local');
    const unreadAll = onlineItems.filter(it => !it.read).length;
    const poolAll = onlineItems.filter(it => it.inDistillPool).length;

    const elAll = document.getElementById('rd-cnt-all');
    const elUnread = document.getElementById('rd-cnt-unread');
    const elPool = document.getElementById('rd-cnt-pool');
    if (elAll) elAll.textContent = String(onlineItems.length);
    if (elUnread) elUnread.textContent = String(unreadAll);
    if (elPool) elPool.textContent = String(poolAll);

    document.querySelectorAll('#rd-view-tabs .rd-nav-item').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.view === radarState.view && !radarState.creatorId);
    });
    document.querySelectorAll('#rd-subject-pills .rd-sub-pill').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.sub === radarState.subject);
    });
    document.querySelectorAll('#rd-platform-pills .rd-plat-pill').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.plat === radarState.platform);
    });
    document.querySelectorAll('#rd-extract-pills .rd-plat-pill').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.ext === radarState.extractFilter);
    });
    document.querySelectorAll('#rd-layout-pills .rd-plat-pill').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.layout === radarState.layout);
    });

    const listEl = document.getElementById('rd-creators-list');
    if (!listEl) return;

    const creators = data.creators.filter(c => isLocalMode ? (c.platform === 'local') : (c.platform !== 'local'));
    if (creators.length === 0) {
        listEl.innerHTML = isLocalMode
            ? `<div class="rd-empty-side">暂未挂载本地课程<br>点右上角「+ 挂载课程」添加目录</div>`
            : `<div class="rd-empty-side">暂无订阅博主<br>点右上角「+ 订阅」添加来源</div>`;
        return;
    }

    listEl.innerHTML = creators.map(c => {
        const cItems = data.items.filter(it => it.creatorId === c.id);
        const cDone = cItems.filter(it => it.read).length;
        const cUnread = cItems.length - cDone;
        const skill = _rdGetCreatorSkill(c.id, data.studyHub);
        const hasSkill = !!(skill && String(skill.content || '').trim());
        const plat = RADAR_PLATFORM_META[c.platform] || RADAR_PLATFORM_META.douyin;
        const initial = String(c.name || '博').replace(/^[《「【(\d\s]+/, '').trim().slice(0, 1) || '课';
        const active = radarState.creatorId === c.id;

        const bioInline = !isLocalMode ? _rdFormatBioInline(c.bio) : '';
        return `
            <button type="button" class="rd-creator-row ${active ? 'active' : ''}" onclick="selectRadarCreator('${_rdEsc(c.id)}')">
                ${_rdRenderAvatarHtml(c, 'rd-creator-avatar', plat, initial)}
                <span class="rd-creator-info">
                    <span class="rd-creator-name">${_rdEsc(c.name)}</span>
                    ${bioInline ? `<span class="rd-creator-bio" title="${_rdEsc(c.bio)}">${_rdEsc(bioInline)}</span>` : ''}
                    <span class="rd-creator-meta">${isLocalMode ? `已学 ${cDone}/${cItems.length} 节` : `${plat.label} · ${_rdEsc(c.subject || '综合')}${hasSkill ? ' · 已蒸馏' : ''}`}</span>
                </span>
                ${isLocalMode ? `<span class="rd-count">${cItems.length}</span>` : (cUnread > 0 ? `<span class="rd-unread-badge">${cUnread}</span>` : `<span class="rd-count">${cItems.length}</span>`)}
            </button>`;
    }).join('');
}

function renderRadarQuickSelects(data) {
    const sel = document.getElementById('rd-quick-creator');
    if (!sel) return;
    const prev = sel.value || radarState.creatorId || '';
    sel.innerHTML = `<option value="">自动识别博主</option>` + data.creators.map(c => {
        const plat = (RADAR_PLATFORM_META[c.platform] || RADAR_PLATFORM_META.douyin).label;
        return `<option value="${_rdEsc(c.id)}">${_rdEsc(c.name)}（${plat}）</option>`;
    }).join('');
    if (prev && data.creators.some(c => c.id === prev)) sel.value = prev;
}

function renderRadarCreatorBanner(data) {
    const banner = document.getElementById('rd-creator-banner');
    if (!banner) return;
    if (!radarState.creatorId) {
        banner.style.display = 'none';
        return;
    }
    const creator = data.creators.find(c => c.id === radarState.creatorId);
    if (!creator) {
        radarState.creatorId = '';
        banner.style.display = 'none';
        return;
    }

    const plat = RADAR_PLATFORM_META[creator.platform] || RADAR_PLATFORM_META.douyin;
    const cItems = data.items.filter(it => it.creatorId === creator.id);
    const poolCount = cItems.filter(it => it.inDistillPool).length;
    const isQsCreator = creator.platform === 'qstheory';
    const isLocalCourse = creator.platform === 'local';
    const initial = String(creator.name || '博').replace(/^[《「【(\d\s]+/, '').trim().slice(0, 1) || '课';

    if (isLocalCourse) {
        const doneCnt = cItems.filter(it => it.read).length;
        const pct = cItems.length > 0 ? Math.round((doneCnt / cItems.length) * 100) : 0;
        const handouts = Array.isArray(creator.handouts) ? creator.handouts : [];
        const pdfHandouts = handouts.filter(h => (h.ext || '').toLowerCase() === 'pdf');
        banner.style.display = 'block';
        banner.innerHTML = `
            <div class="rd-banner-top">
                <div class="rd-banner-left">
                    <span class="rd-banner-avatar is-local">${_rdEsc(initial)}</span>
                    <div>
                        <div class="rd-banner-title-row">
                            <h3>${_rdEsc(creator.name)}</h3>
                            <span class="rd-plat-tag is-local">本地体系课</span>
                            <span class="rd-sub-tag">${_rdEsc(creator.subject || '行测')}</span>
                        </div>
                        <div class="rd-banner-bio" title="${_rdEsc(creator.localRoot || '')}">
                            共 ${cItems.length} 节视频课${handouts.length ? ` · ${handouts.length} 份随堂讲义` : ''} · 零拷贝本地直播
                        </div>
                    </div>
                </div>
                <div class="rd-banner-actions">
                    <div class="rd-platform-pills">
                        <button type="button" class="rd-plat-pill ${radarState.localView === 'mindmap' ? 'active' : ''}" onclick="setLocalCourseView('mindmap')">思维导图</button>
                        <button type="button" class="rd-plat-pill ${radarState.localView === 'outline' ? 'active' : ''}" onclick="setLocalCourseView('outline')">目录清单</button>
                    </div>
                    <button type="button" class="btn btn-sm" id="rd-btn-rescan-local" onclick="rescanLocalCourse('${_rdEsc(creator.id)}')">重新扫描</button>
                    <button type="button" class="rd-mini-btn is-danger" onclick="deleteRadarCreator('${_rdEsc(creator.id)}')">移除</button>
                </div>
            </div>
            <div class="rd-lc-progress-wrap">
                <div class="rd-lc-progress-bar"><div class="rd-lc-progress-fill" style="width:${pct}%;"></div></div>
                <span style="font-size:12px; font-weight:700; color:#0f766e; white-space:nowrap;">已学 ${doneCnt} / ${cItems.length} 节 (${pct}%)</span>
            </div>
            ${pdfHandouts.length > 0 ? `
                <div class="rd-lc-handout-bar">
                    <span style="font-size:12px; font-weight:700; color:#475569;">配套 PDF 讲义：</span>
                    ${pdfHandouts.map(h => `<button type="button" class="rd-lc-handout-pill" onclick="openLocalHandoutPreview('${_rdEsc(creator.id)}', '${_rdEsc(h.localPath)}')">📄 ${_rdEsc(h.title)} (${h.sizeMB}MB)</button>`).join('')}
                </div>` : ''}`;
        return;
    }

    const missingMetaCount = isQsCreator ? 0 : cItems.filter(it => it.url && (!it.cover || !it.publishedAt || _rdIsPlaceholderTitle(it.title))).length;
    const hasNormalCovered = cItems.some(it => it.cover && Number(it.likes || 0) > 0);
    const strayItems = hasNormalCovered ? cItems.filter(it => !it.cover && Number(it.likes || 0) === 0 && _rdNeedsTranscript(it)) : [];
    const skill = _rdGetCreatorSkill(creator.id, data.studyHub);
    const hasSkill = !!(skill && String(skill.content || '').trim());

    const bioHtml = creator.bio
        ? _rdEsc(creator.bio).replace(/\r?\n/g, '<br>')
        : `已收录 ${cItems.length} 期内容 · 蒸馏池 ${poolCount} 期`;

    banner.style.display = 'block';
    banner.innerHTML = `
        <div class="rd-banner-top">
            <div class="rd-banner-left">
                ${_rdRenderAvatarHtml(creator, 'rd-banner-avatar', plat, initial)}
                <div>
                    <div class="rd-banner-title-row">
                        <h3>${_rdEsc(creator.name)}</h3>
                        <span class="rd-plat-tag ${plat.cls}">${plat.label}</span>
                        <span class="rd-sub-tag">${_rdEsc(creator.subject || '综合')}</span>
                        ${hasSkill ? `<span class="rd-skill-tag">已蒸馏 Skill</span>` : ''}
                        ${creator.homeUrl ? `<a class="rd-banner-home-link" href="${_rdEsc(creator.homeUrl)}" target="_blank" rel="noopener noreferrer">前往${plat.label}主页 ↗</a>` : ''}
                    </div>
                    <div class="rd-banner-bio">${bioHtml}</div>
                </div>
            </div>
            <div class="rd-banner-actions">
                <select class="rd-select" style="padding:5px 7px; font-size:12px;" onchange="radarState.feedLimit = Number(this.value) || 20" aria-label="拉取条数">
                    <option value="20" ${radarState.feedLimit === 20 ? 'selected' : ''}>${isQsCreator ? '拉最新 1 期' : '拉 20 条'}</option>
                    <option value="50" ${radarState.feedLimit === 50 ? 'selected' : ''}>${isQsCreator ? '拉最新 3 期' : '拉 50 条'}</option>
                    <option value="100" ${radarState.feedLimit === 100 ? 'selected' : ''}>${isQsCreator ? '拉最新 6 期' : '拉 100 条'}</option>
                    <option value="200" ${radarState.feedLimit === 200 ? 'selected' : ''}>${isQsCreator ? '拉 2026 全年' : '拉 200 条'}</option>
                </select>
                <button type="button" class="btn btn-sm" id="rd-btn-sync-creator" onclick="checkCreatorUpdates('${_rdEsc(creator.id)}')">${isQsCreator ? '拉取期刊目录' : '拉取目录'}</button>
                ${isQsCreator ? '' : `<button type="button" class="btn btn-sm" onclick="openBatchImportModal('${_rdEsc(creator.id)}')">批量导入</button>`}
                ${missingMetaCount > 0 ? `<button type="button" class="btn btn-sm" id="rd-btn-backfill-covers" onclick="backfillCreatorCovers('${_rdEsc(creator.id)}')">补齐标题与封面 (${missingMetaCount})</button>` : ''}
                ${strayItems.length > 0 ? `<button type="button" class="rd-mini-btn is-danger" onclick="cleanStrayRadarItems('${_rdEsc(creator.id)}')">清理杂项 (${strayItems.length})</button>` : ''}
                <button type="button" class="btn btn-sm" onclick="openDistillModal('${_rdEsc(creator.id)}')">${hasSkill ? '更新蒸馏' : '蒸馏博主'} (${poolCount})</button>
                <button type="button" class="btn btn-sm btn-primary" onclick="openRadarAskDrawer('${_rdEsc(creator.id)}')">向 TA 提问</button>
                <button type="button" class="rd-mini-btn" onclick="openCreatorModal('${_rdEsc(creator.id)}')">编辑</button>
                <button type="button" class="rd-mini-btn is-danger" onclick="deleteRadarCreator('${_rdEsc(creator.id)}')">删</button>
            </div>
        </div>
        ${hasSkill ? `
            <details class="rd-skill-preview">
                <summary>查看已蒸馏的博主方法论总纲（${String(skill.content).length} 字 · 点击展开）</summary>
                <div class="rd-skill-preview-body">${_rdRenderSimpleMd(skill.content)}</div>
            </details>` : ''}
    `;
}

function _rdIsPlaceholderTitle(title) {
    const t = String(title || '').trim();
    if (!t) return true;
    return /^(未命名视频|无标题视频|新发布视频|视频情报|B站视频\s+BV[0-9A-Za-z]+|抖音视频\s+\d+)$/i.test(t);
}

function _rdNeedsTranscript(it) {
    if (!it) return false;
    if (it.hasFullTranscript) return false;
    const t = String(it.transcript || '').trim();
    const title = String(it.title || '').trim();
    return t.length === 0 || t.length <= title.length + 12;
}

function _rdFormatLikes(n) {
    const num = Number(n) || 0;
    if (num <= 0) return '';
    if (num >= 10000) return `${(num / 10000).toFixed(1)}w`;
    return String(num);
}

function _rdFormatDur(sec) {
    const s = Number(sec) || 0;
    if (s <= 0) return '';
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
}

function _getFilteredRadarItems(data) {
    const kw = radarState.search.trim().toLowerCase();
    const list = data.items.filter(it => {
        if (radarState.mode === 'online' && it.platform === 'local') return false;
        if (radarState.mode === 'local' && it.platform !== 'local') return false;
        if (radarState.creatorId && it.creatorId !== radarState.creatorId) return false;
        if (!radarState.creatorId && radarState.mode === 'online') {
            if (radarState.view === 'unread' && it.read) return false;
            if (radarState.view === 'pool' && !it.inDistillPool) return false;
        }
        if (radarState.subject && it.subject !== radarState.subject) return false;
        if (radarState.platform && it.platform !== radarState.platform) return false;
        if (radarState.issue && (it.issue || '') !== radarState.issue) return false;
        if (radarState.extractFilter === 'done' && _rdNeedsTranscript(it)) return false;
        if (radarState.extractFilter === 'raw' && !_rdNeedsTranscript(it)) return false;
        if (kw) {
            const hay = `${it.title || ''} ${it.creatorName || ''} ${it.section || ''} ${it.chapter || ''} ${(it.summary || []).join(' ')} ${it.takeaways || ''} ${it.transcript || ''}`.toLowerCase();
            if (!hay.includes(kw)) return false;
        }
        return true;
    });
    if (radarState.mode === 'local') {
        return list.sort((a, b) => (Number(a.orderIdx ?? 99999) - Number(b.orderIdx ?? 99999)));
    }
    if (radarState.sortBy === 'likes') {
        return list.sort((a, b) => (Number(b.likes || 0) - Number(a.likes || 0)) || (_rdGetEffectivePubTime(b) - _rdGetEffectivePubTime(a)));
    }
    return list.sort((a, b) => (_rdGetEffectivePubTime(b) - _rdGetEffectivePubTime(a)) || (Number(b.createdAt || 0) - Number(a.createdAt || 0)));
}

function _renderRadarBatchBar() {
    const bar = document.getElementById('rd-batch-bar');
    if (!bar) return;
    const cnt = radarState.selectedIds.size;
    if (cnt === 0 && !radarState.batchRunning) {
        bar.style.display = 'none';
        return;
    }
    bar.style.display = 'flex';
    if (radarState.batchRunning) {
        bar.innerHTML = `
            <span id="rd-batch-status-text" style="font-weight:700; color:#1d4ed8;">正在排队批量转写中...</span>
            <button type="button" class="rd-mini-btn is-danger" onclick="cancelBatchExtract()">停止队列</button>`;
    } else {
        bar.innerHTML = `
            <span>已勾选 <strong>${cnt}</strong> 条视频</span>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <button type="button" class="btn btn-sm btn-primary" onclick="runBatchExtractSelected()">批量提取文稿 (${cnt})</button>
                <button type="button" class="rd-mini-btn is-danger" onclick="batchDeleteSelectedRadarItems()">批量删除 (${cnt})</button>
                <button type="button" class="rd-mini-btn" onclick="clearRadarSelection()">清空选择</button>
            </div>`;
    }
}

function _renderRadarIssueBar(data) {
    const bar = document.getElementById('rd-issue-bar');
    if (!bar) return;
    // 仅在查看求是平台或求是杂志博主时显示期数快捷筛选条
    const curCreator = radarState.creatorId ? data.creators.find(c => c.id === radarState.creatorId) : null;
    const isQsScope = radarState.platform === 'qstheory' || (curCreator && curCreator.platform === 'qstheory');
    if (!isQsScope) {
        if (radarState.issue) radarState.issue = '';
        bar.style.display = 'none';
        return;
    }
    const qsItems = data.items.filter(it => {
        if (it.platform !== 'qstheory') return false;
        if (radarState.creatorId && it.creatorId !== radarState.creatorId) return false;
        return Boolean(it.issue);
    });
    const issueMap = {};
    qsItems.forEach(it => { issueMap[it.issue] = (issueMap[it.issue] || 0) + 1; });
    const issues = Object.keys(issueMap).sort((a, b) => {
        const ma = a.match(/(\d{4})年第(\d+)期/);
        const mb = b.match(/(\d{4})年第(\d+)期/);
        const va = ma ? (Number(ma[1]) * 100 + Number(ma[2])) : 0;
        const vb = mb ? (Number(mb[1]) * 100 + Number(mb[2])) : 0;
        return vb - va;
    });
    if (issues.length === 0) {
        bar.style.display = 'none';
        return;
    }
    bar.style.display = 'flex';
    const curCount = radarState.issue ? (issueMap[radarState.issue] || 0) : qsItems.length;
    bar.innerHTML = `
        <div class="rd-issue-bar-head">
            <span class="rd-issue-year">2026 年刊期</span>
            <button type="button" class="rd-issue-num is-all ${!radarState.issue ? 'active' : ''}" onclick="setRadarIssue('')" title="查看全部 ${qsItems.length} 篇">全部</button>
            <div class="rd-issue-nums">
                ${issues.map(iss => {
                    const m = iss.match(/第(\d+)期/);
                    const num = m ? m[1] : iss;
                    return `<button type="button" class="rd-issue-num ${radarState.issue === iss ? 'active' : ''}" onclick="setRadarIssue('${_rdEsc(iss)}')" title="${_rdEsc(iss)}（共 ${issueMap[iss]} 篇）">${_rdEsc(num)}</button>`;
                }).join('')}
            </div>
            <span class="rd-issue-stat">${radarState.issue ? _rdEsc(radarState.issue) : '全年'} · ${curCount} 篇</span>
        </div>`;
}

function setRadarIssue(iss) {
    radarState.issue = (radarState.issue === iss) ? '' : iss;
    renderRadarAll();
}

async function quickSubscribeQstheory() {
    const data = _rdReadData();
    let existing = data.creators.find(c => c.platform === 'qstheory' || /qstheory\.cn/i.test(c.homeUrl || ''));
    if (!existing) {
        const now = Date.now();
        existing = {
            id: 'rd_creator_qstheory_2026',
            name: '《求是》杂志',
            platform: 'qstheory',
            subject: '申论',
            homeUrl: 'https://www.qstheory.cn/qs/mulu.htm',
            avatar: 'images/avatars/qstheory.png',
            bio: '中共中央委员会机关刊《求是》杂志主办的理论宣传研究平台，突出权威性、理论性与指导性。',
            createdAt: now,
            updatedAt: now
        };
        _rdSaveRadarPatch(r => {
            r.creators.unshift(existing);
            delete r.deletedCreatorIds[existing.id];
            return r;
        });
    }
    radarState.creatorId = existing.id;
    radarState.platform = '';
    radarState.issue = '';
    renderRadarAll();
    _rdToast('已订阅《求是》杂志，正在拉取 2026 最新一期目录...', 'info');
    await checkCreatorUpdates(existing.id);
}

function setLocalCourseView(view) {
    radarState.localView = (view === 'outline') ? 'outline' : 'mindmap';
    renderRadarAll();
}

function toggleLocalBranchCollapse(branchKey) {
    if (radarState.collapsedBranches.has(branchKey)) radarState.collapsedBranches.delete(branchKey);
    else radarState.collapsedBranches.add(branchKey);
    renderRadarFeed(_rdReadData());
}

function setAllLocalBranchesCollapsed(collapseChapters) {
    const data = _rdReadData();
    const items = _getFilteredRadarItems(data);
    radarState.collapsedBranches.clear();
    if (collapseChapters) {
        items.forEach(it => {
            const ck = `chap::${it.section || '全部课程'}::${it.chapter || '主目录'}`;
            radarState.collapsedBranches.add(ck);
        });
    }
    renderRadarFeed(data);
}

function toggleLocalLessonDone(itemId, done) {
    _rdSaveRadarPatch(r => {
        r.items = r.items.map(it => it.id === itemId ? { ...it, read: Boolean(done), updatedAt: Date.now() } : it);
        return r;
    });
    renderRadarAll();
    if (radarState.theaterItemId === itemId) _renderRadarTheater(false);
}

let _rdLastPosSavedTs = 0;
function saveLocalLessonProgress(itemId, currentTime, duration) {
    const now = Date.now();
    if (now - _rdLastPosSavedTs < 4000) return;
    _rdLastPosSavedTs = now;
    const sec = Math.floor(Number(currentTime) || 0);
    if (sec < 2) return;
    const autoDone = (duration && duration > 30 && (currentTime / duration) >= 0.92);
    _rdSaveRadarPatch(r => {
        r.items = r.items.map(it => it.id === itemId ? {
            ...it,
            lastPosSec: sec,
            read: autoDone ? true : it.read,
            updatedAt: now
        } : it);
        return r;
    });
}

function openLocalHandoutPreview(creatorId, pdfPath) {
    const data = _rdReadData();
    const firstLesson = data.items.find(it => it.creatorId === creatorId);
    radarState.theaterHandoutPath = pdfPath;
    if (firstLesson) {
        openRadarTheater(firstLesson.id, 'handout');
    } else {
        window.open(`${data.companionUrl}/api/local_file?path=${encodeURIComponent(pdfPath)}`, '_blank');
    }
}

function _renderLocalCourseFeed(data, listEl) {
    const creator = data.creators.find(c => c.id === radarState.creatorId && c.platform === 'local');
    listEl.classList.remove('is-grid', 'is-bili-grid', 'is-qs-list');
    if (!creator) {
        listEl.innerHTML = `
            <div class="rd-empty-feed">
                <div class="rd-empty-feed-title">还没有挂载本地体系课</div>
                <div class="rd-empty-feed-sub">把你网盘下载好的课程文件夹路径粘贴进来，1 秒自动生成交互式思维导图，支持左视频 + 右 PDF 讲义同屏学。</div>
                <div style="margin-top:14px;">
                    <button type="button" class="btn btn-sm btn-primary" onclick="openLocalCourseModal()">+ 挂载第一套本地体系课</button>
                </div>
            </div>`;
        return;
    }

    const lessons = _getFilteredRadarItems(data);
    // 构建 Section -> Chapter -> Lessons 三级树
    const secMap = new Map();
    lessons.forEach(it => {
        const sec = it.section || '全部课程';
        const chap = it.chapter || '主目录';
        if (!secMap.has(sec)) secMap.set(sec, new Map());
        const cm = secMap.get(sec);
        if (!cm.has(chap)) cm.set(chap, []);
        cm.get(chap).push(it);
    });

    if (radarState.localView === 'mindmap') {
        const secHtml = Array.from(secMap.entries()).map(([secName, chapMap]) => {
            const sk = `sec::${secName}`;
            const secCollapsed = radarState.collapsedBranches.has(sk);
            const totalInSec = Array.from(chapMap.values()).reduce((a, b) => a + b.length, 0);
            const chapHtml = secCollapsed ? '' : Array.from(chapMap.entries()).map(([chapName, arr]) => {
                const ck = `chap::${secName}::${chapName}`;
                const chapCollapsed = radarState.collapsedBranches.has(ck);
                const doneInChap = arr.filter(x => x.read).length;
                const allDone = doneInChap === arr.length && arr.length > 0;
                const leavesHtml = chapCollapsed ? '' : arr.map(it => {
                    const posTag = it.read ? '✓' : (it.lastPosSec > 5 ? _rdFormatSecTag(it.lastPosSec) : `${it.sizeMB || 0}M`);
                    return `
                        <button type="button" class="rd-mm-leaf ${it.read ? 'is-done' : ''} ${it.lastPosSec > 5 && !it.read ? 'is-playing' : ''}" onclick="openRadarTheater('${_rdEsc(it.id)}')" title="${_rdEsc(it.title)}">
                            <span class="rd-mm-leaf-title">${_rdEsc(it.title)}</span>
                            <span class="rd-mm-leaf-tag">${_rdEsc(posTag)}</span>
                        </button>`;
                }).join('');
                return `
                    <div class="rd-mm-chap-group">
                        <button type="button" class="rd-mm-chap-node ${allDone ? 'is-done' : ''}" onclick="toggleLocalBranchCollapse('${_rdEsc(ck)}')" title="点击展开/收起本章节课时">
                            <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${chapCollapsed ? '▸' : '▾'} ${_rdEsc(chapName)}</span>
                            <span style="font-size:11px; opacity:0.8; flex-shrink:0;">${doneInChap}/${arr.length}</span>
                        </button>
                        ${chapCollapsed ? '' : `<div class="rd-mm-leaves">${leavesHtml}</div>`}
                    </div>`;
            }).join('');

            return `
                <div class="rd-mm-sec-group">
                    <button type="button" class="rd-mm-sec-node" onclick="toggleLocalBranchCollapse('${_rdEsc(sk)}')" title="点击展开/收起模块">
                        <div>${secCollapsed ? '▸' : '▾'} ${_rdEsc(secName)}</div>
                        <div style="font-size:11px; font-weight:500; opacity:0.8; margin-top:2px;">${chapMap.size} 章节 · ${totalInSec} 节</div>
                    </button>
                    ${secCollapsed ? '' : `<div class="rd-mm-chapters">${chapHtml}</div>`}
                </div>`;
        }).join('');

        listEl.innerHTML = `
            <div class="rd-mm-toolbar">
                <span style="font-size:12.5px; color:#64748b;">点击任意章节节点可折叠/展开，点击任意课时直接弹出<strong>「左视频 + 右讲义」</strong>影院开播</span>
                <div style="display:flex; gap:6px;">
                    <button type="button" class="rd-mini-btn" onclick="setAllLocalBranchesCollapsed(false)">全部展开</button>
                    <button type="button" class="rd-mini-btn" onclick="setAllLocalBranchesCollapsed(true)">仅看章节大纲</button>
                </div>
            </div>
            <div class="rd-mm-canvas">
                <div class="rd-mm-root-row">
                    <div class="rd-mm-root-node">
                        <div>${_rdEsc(creator.name)}</div>
                        <div class="rd-mm-root-sub">${lessons.length} 节视频 · 点击即播</div>
                    </div>
                    <div class="rd-mm-sections">${secHtml}</div>
                </div>
            </div>`;
        return;
    }

    // 目录清单视图
    const outlineHtml = Array.from(secMap.entries()).map(([secName, chapMap]) => {
        return Array.from(chapMap.entries()).map(([chapName, arr]) => {
            const ck = `chap::${secName}::${chapName}`;
            const collapsed = radarState.collapsedBranches.has(ck);
            const doneInChap = arr.filter(x => x.read).length;
            return `
                <div class="rd-lc-chap-card">
                    <div class="rd-lc-chap-head" onclick="toggleLocalBranchCollapse('${_rdEsc(ck)}')">
                        <span>${collapsed ? '▸' : '▾'} ${_rdEsc(secName)} / ${_rdEsc(chapName)}</span>
                        <span style="font-size:12px; color:#64748b; font-weight:600;">已学 ${doneInChap} / ${arr.length} 节</span>
                    </div>
                    ${collapsed ? '' : `
                        <div class="rd-lc-chap-grid">
                            ${arr.map(it => {
                                const hasTx = !_rdNeedsTranscript(it);
                                const posTxt = it.lastPosSec > 5 ? `续播 ${_rdFormatSecTag(it.lastPosSec)}` : `${it.sizeMB || 0} MB`;
                                return `
                                    <div class="rd-lc-lesson-row ${it.read ? 'is-done' : ''}" onclick="openRadarTheater('${_rdEsc(it.id)}')">
                                        <input type="checkbox" ${it.read ? 'checked' : ''} onclick="event.stopPropagation()" onchange="toggleLocalLessonDone('${_rdEsc(it.id)}', this.checked)" title="标记已学完" style="accent-color:#0d9488; cursor:pointer;">
                                        <div style="flex:1; min-width:0;">
                                            <div style="font-size:13px; font-weight:600; color:#0f172a; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${_rdEsc(it.title)}">${_rdEsc(it.title)}</div>
                                            <div style="font-size:11.5px; color:#64748b; margin-top:2px;">${_rdEsc(posTxt)}${hasTx ? ' · ✓ 已转写文稿' : ''}</div>
                                        </div>
                                    </div>`;
                            }).join('')}
                        </div>`}
                </div>`;
        }).join('');
    }).join('');

    listEl.innerHTML = `<div class="rd-lc-outline">${outlineHtml}</div>`;
}

function renderRadarFeed(data) {
    const listEl = document.getElementById('rd-feed-list');
    if (!listEl) return;
    if (radarState.mode === 'local') {
        const bar = document.getElementById('rd-issue-bar');
        if (bar) bar.style.display = 'none';
        _renderLocalCourseFeed(data, listEl);
        return;
    }
    _renderRadarIssueBar(data);
    const filtered = _getFilteredRadarItems(data);

    if (filtered.length === 0) {
        listEl.classList.remove('is-grid', 'is-bili-grid', 'is-qs-list');
        listEl.innerHTML = `
            <div class="rd-empty-feed">
                <div class="rd-empty-feed-title">这里还没有内容</div>
                <div class="rd-empty-feed-sub">点击上方「+ 导入链接」粘贴抖音 / B站 / 求是文章链接，或点「+ 订阅博主」开启追更。</div>
                <div style="display:flex; gap:8px; justify-content:center; margin-top:14px;">
                    <button type="button" class="btn btn-sm btn-primary" onclick="openCreatorModal()">+ 订阅博主</button>
                    <button type="button" class="btn btn-sm" onclick="quickSubscribeQstheory()">+ 一键订阅《求是》2026</button>
                </div>
            </div>`;
        return;
    }

    const creatorMap = {};
    data.creators.forEach(c => { creatorMap[c.id] = c; });
    _renderRadarBatchBar();

    // 若当前列表全部为《求是》期刊文章，自动切换为高密度「双栏杂志目录」排版
    const allQs = filtered.length > 0 && filtered.every(it => it.platform === 'qstheory');
    if (allQs) {
        listEl.classList.remove('is-grid', 'is-bili-grid');
        listEl.classList.add('is-qs-list');
        const showIssueTag = !radarState.issue;
        listEl.innerHTML = filtered.map((it, idx) => {
            const needsExtract = _rdNeedsTranscript(it);
            const isExtracting = radarState.extractingIds.has(it.id);
            const isChecked = radarState.selectedIds.has(it.id);
            const shortDate = _rdFormatShortDate(_rdGetEffectivePubTime(it));
            const shortIss = String(it.issue || '').replace(/^\d{4}年第(\d+)期$/, '第$1期');
            const numStr = String(idx + 1).padStart(2, '0');
            return `
                <article class="rd-qs-row ${it.read ? '' : 'is-unread'} ${isChecked ? 'is-selected' : ''}" onclick="openRadarTheater('${_rdEsc(it.id)}')">
                    <input type="checkbox" class="rd-qs-check ${isChecked ? 'is-checked' : ''}" ${isChecked ? 'checked' : ''} onclick="event.stopPropagation()" onchange="toggleRadarSelectItem('${_rdEsc(it.id)}', this.checked)" title="勾选用于批量提取或删除">
                    <span class="rd-qs-idx">${numStr}</span>
                    <div class="rd-qs-main">
                        <div class="rd-qs-title">${_rdEsc(it.title || '求是文章')}</div>
                        <div class="rd-qs-meta">
                            ${showIssueTag && shortIss ? `<span class="rd-qs-iss-mini">${_rdEsc(shortIss)}</span>` : ''}
                            ${shortDate ? `<span>${_rdEsc(shortDate)}</span>` : ''}
                            ${!needsExtract ? `<span class="rd-qs-done-txt">✓ ${String(it.transcript || '').length}字</span>` : ''}
                            ${isExtracting ? `<span class="rd-qs-ext-txt">提取中...</span>` : ''}
                            ${it.inDistillPool ? `<span class="rd-qs-pool-txt">蒸馏池</span>` : ''}
                        </div>
                    </div>
                </article>`;
        }).join('');
        if (radarState.theaterItemId) _renderRadarTheater(false);
        return;
    }

    listEl.classList.remove('is-qs-list');
    listEl.classList.toggle('is-grid', radarState.layout === 'grid');

    if (radarState.layout === 'grid') {
        const allBili = filtered.length > 0 && filtered.every(it => it.platform === 'bilibili');
        listEl.classList.toggle('is-bili-grid', allBili);
        listEl.innerHTML = filtered.map(it => {
            const plat = RADAR_PLATFORM_META[it.platform] || RADAR_PLATFORM_META.douyin;
            const likesTxt = _rdFormatLikes(it.likes);
            const pubTs = _rdGetEffectivePubTime(it);
            const shortDate = _rdFormatShortDate(pubTs);
            const fullDate = _rdFormatDate(pubTs);
            const needsExtract = _rdNeedsTranscript(it);
            const isExtracting = radarState.extractingIds.has(it.id);
            const isChecked = radarState.selectedIds.has(it.id);
            const isBili = it.platform === 'bilibili';
            const isQs = it.platform === 'qstheory';
            const safeUrl = /^https?:\/\//i.test(it.url || '') ? it.url : '';
            const rawCover = String(it.cover || '').trim();
            const safeCover = rawCover.startsWith('//')
                ? ('https:' + rawCover)
                : (/^https?:\/\//i.test(rawCover) ? rawCover.replace(/^http:\/\//i, 'https://') : '');
            const shortPosterTitle = String(it.title || '无标题视频').replace(/#[^\s#]+/g, '').trim().slice(0, 22) || '视频情报';

            return `
                <article class="rd-grid-card ${it.read ? '' : 'is-unread'} ${isBili ? 'is-bilibili-card' : ''}" onclick="openRadarTheater('${_rdEsc(it.id)}')">
                    <div class="rd-poster-box ${isBili ? 'is-landscape' : ''}">
                        ${safeCover
                            ? `<img src="${_rdEsc(safeCover)}" class="rd-poster-img" loading="lazy" referrerpolicy="no-referrer" alt="${_rdEsc(shortPosterTitle)}" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
                               <div class="rd-poster-fallback ${isQs ? 'is-qs-cover' : ''}" style="display:none;"><span>${_rdEsc(shortPosterTitle)}</span></div>`
                            : `<div class="rd-poster-fallback ${isQs ? 'is-qs-cover' : ''}"><span>${isQs && it.issue ? `《求是》${_rdEsc(it.issue)}<br>` : ''}${_rdEsc(shortPosterTitle)}</span></div>`}
                        <div class="rd-poster-top">
                            <div style="display:flex; align-items:center; gap:5px;">
                                <input type="checkbox" class="rd-poster-check ${isChecked ? 'is-checked' : ''}" ${isChecked ? 'checked' : ''} onclick="event.stopPropagation()" onchange="toggleRadarSelectItem('${_rdEsc(it.id)}', this.checked)" title="勾选用于批量提取或删除">
                                ${isExtracting ? `<span class="rd-poster-state is-raw">提取中</span>` : (!needsExtract ? `<span class="rd-poster-state is-done">${_rdIsArticleItem(it) ? '✓ 全文' : '✓ 文稿'}</span>` : '')}
                            </div>
                            ${shortDate ? `<span class="rd-poster-date" title="发布时间：${_rdEsc(fullDate)}">${_rdEsc(shortDate)}</span>` : ''}
                        </div>
                        <div class="rd-poster-bottom">
                            <span class="rd-poster-likes">${likesTxt ? `♡ ${likesTxt}` : ''}</span>
                            <span class="rd-poster-plat">${_rdIsArticleItem(it) ? '专栏' : plat.label}</span>
                        </div>
                    </div>
                    <div class="rd-grid-title" title="${_rdEsc(it.title || '')}">${_rdEsc(it.title || '无标题视频')}</div>
                </article>`;
        }).join('');
        if (radarState.theaterItemId) _renderRadarTheater(false);
        return;
    }
    listEl.classList.remove('is-bili-grid');

    listEl.innerHTML = filtered.map(it => {
        const plat = RADAR_PLATFORM_META[it.platform] || RADAR_PLATFORM_META.douyin;
        const cObj = it.creatorId ? creatorMap[it.creatorId] : null;
        const cName = (cObj && cObj.name) || it.creatorName || '未归属博主';
        const dateStr = _rdGetEffectivePubTime(it) ? _rdFormatDate(_rdGetEffectivePubTime(it)) : '';
        const likesTxt = _rdFormatLikes(it.likes);
        const durTxt = _rdFormatDur(it.durationSec);
        const needsExtract = _rdNeedsTranscript(it);
        const isExtracting = radarState.extractingIds.has(it.id);
        const isChecked = radarState.selectedIds.has(it.id);
        const summaryArr = Array.isArray(it.summary)
            ? it.summary.filter(Boolean)
            : String(it.summary || '').split('\n').map(s => s.trim()).filter(Boolean);

        const summaryHtml = (!needsExtract && summaryArr.length > 0) ? `
            <ul class="rd-summary-list">
                ${summaryArr.map(line => `<li>${_rdEsc(line.replace(/^[-•\d.、\s]+/, ''))}</li>`).join('')}
            </ul>` : (needsExtract
                ? `<div class="rd-no-summary">目录项（尚未转写口播文稿）· 点下方「提取文稿」即可转写并生成 3 行速览</div>`
                : `<div class="rd-no-summary">暂未提炼速览 · 点下方「编辑」可用 AI 一键生成</div>`);

        const takeawaysHtml = String(it.takeaways || '').trim() ? `
            <div class="rd-takeaways-box">
                <span class="rd-takeaways-label">核心要点</span>
                <div class="rd-takeaways-text">${_rdEsc(it.takeaways).replace(/\n/g, '<br>')}</div>
            </div>` : '';

        const transcriptHtml = (!needsExtract && String(it.transcript || '').trim()) ? `
            <details class="rd-transcript-details" ontoggle="if(this.open) markRadarItemRead('${_rdEsc(it.id)}', true)">
                <summary>展开完整口播文稿（${String(it.transcript).length} 字）</summary>
                <div class="rd-transcript-body">${_rdEsc(it.transcript).replace(/\n/g, '<br>')}</div>
            </details>` : '';

        const safeUrl = /^https?:\/\//i.test(it.url || '') ? it.url : '';

        return `
            <article class="rd-item-card ${it.read ? '' : 'is-unread'}">
                <div class="rd-item-head">
                    <div class="rd-item-badges">
                        ${safeUrl && needsExtract ? `<input type="checkbox" class="rd-item-check" ${isChecked ? 'checked' : ''} onchange="toggleRadarSelectItem('${_rdEsc(it.id)}', this.checked)" title="勾选用于批量提取文稿">` : ''}
                        ${!it.read ? '<span class="rd-unread-dot" title="未读"></span>' : ''}
                        <span class="rd-plat-tag ${plat.cls}">${plat.label}</span>
                        <span class="rd-sub-tag">${_rdEsc(it.subject || '综合')}</span>
                        ${likesTxt ? `<span class="rd-stat-tag">赞 ${likesTxt}</span>` : ''}
                        ${durTxt ? `<span class="rd-stat-tag">${durTxt}</span>` : ''}
                        ${cObj
                            ? `<button type="button" class="rd-creator-link" onclick="selectRadarCreator('${_rdEsc(cObj.id)}')">${_rdEsc(cName)}</button>`
                            : `<span class="rd-creator-plain">${_rdEsc(cName)}</span>`}
                    </div>
                    <span class="rd-item-date">${_rdEsc(dateStr)}</span>
                </div>

                <div class="rd-item-title-row">
                    ${safeUrl
                        ? `<a href="${_rdEsc(safeUrl)}" target="_blank" rel="noopener noreferrer" class="rd-item-title" onclick="markRadarItemRead('${_rdEsc(it.id)}', true)">${_rdEsc(it.title || '无标题视频')}</a>`
                        : `<div class="rd-item-title">${_rdEsc(it.title || '无标题视频')}</div>`}
                </div>

                ${summaryHtml}
                ${takeawaysHtml}
                ${transcriptHtml}

                <div class="rd-item-foot">
                    <div class="rd-item-foot-left">
                        ${safeUrl ? `<a href="${_rdEsc(safeUrl)}" target="_blank" rel="noopener noreferrer" class="rd-foot-link" onclick="markRadarItemRead('${_rdEsc(it.id)}', true)">去${plat.label}看原片 ↗</a>` : ''}
                        ${safeUrl && needsExtract ? `<button type="button" class="rd-foot-btn is-extract" ${isExtracting ? 'disabled' : ''} onclick="extractTranscriptForItem('${_rdEsc(it.id)}')">${isExtracting ? '转写中...' : '提取文稿与速览'}</button>` : ''}
                        <button type="button" class="rd-foot-btn ${it.inDistillPool ? 'is-active' : ''}" onclick="toggleRadarDistillPool('${_rdEsc(it.id)}')">
                            ${it.inDistillPool ? '✓ 已在蒸馏池' : '+ 加入蒸馏池'}
                        </button>
                        <button type="button" class="rd-foot-btn" onclick="openRadarAskDrawer('${_rdEsc(it.creatorId || '')}', '${_rdEsc(it.id)}')">问这期</button>
                    </div>
                    <div class="rd-item-foot-right">
                        ${!it.read ? `<button type="button" class="rd-mini-btn" onclick="markRadarItemRead('${_rdEsc(it.id)}', false)">标已读</button>` : ''}
                        <button type="button" class="rd-mini-btn" onclick="openManualItemModal('${_rdEsc(it.id)}')">编辑</button>
                        <button type="button" class="rd-mini-btn is-danger" onclick="deleteRadarItem('${_rdEsc(it.id)}')">删</button>
                    </div>
                </div>
            </article>`;
    }).join('');
}

// =========================================================================
// 2. 筛选切换与互动操作
// =========================================================================
function setRadarView(view) {
    radarState.view = view;
    radarState.creatorId = '';
    renderRadarAll();
}

function setRadarSubject(sub) {
    radarState.subject = sub;
    renderRadarAll();
}

function setRadarPlatform(plat) {
    radarState.platform = plat;
    renderRadarAll();
}

function setRadarSearch(val) {
    radarState.search = val || '';
    renderRadarFeed(_rdReadData());
}

function setRadarExtractFilter(ext) {
    radarState.extractFilter = ext || '';
    closeRadarTheater();
    renderRadarAll();
}

function setRadarSort(val) {
    radarState.sortBy = val || 'time';
    renderRadarFeed(_rdReadData());
}

function setRadarPlaybackRate(rate) {
    radarState.playbackRate = Number(rate) || 1;
    const v = document.getElementById('rd-theater-video');
    if (v) v.playbackRate = radarState.playbackRate;
    document.querySelectorAll('.rd-speed-pill').forEach(b => {
        b.classList.toggle('active', Number(b.dataset.rate) === radarState.playbackRate);
    });
}

function cleanStrayRadarItems(creatorId) {
    const data = _rdReadData();
    const stray = data.items.filter(it => it.creatorId === creatorId && !it.cover && Number(it.likes || 0) === 0 && _rdNeedsTranscript(it));
    if (stray.length === 0) {
        _rdToast('没有检测到无封面异常杂项', 'info');
        return;
    }
    if (!confirm(`检测到 ${stray.length} 条无封面且 0 点赞的疑似推荐/广告杂项，确定一键清理吗？`)) return;
    const idSet = new Set(stray.map(x => x.id));
    const now = Date.now();
    _rdSaveRadarPatch(r => {
        r.items = r.items.filter(it => !idSet.has(it.id));
        stray.forEach(x => { r.deletedItemIds[x.id] = now; });
        return r;
    });
    renderRadarAll();
    _rdToast(`已清理 ${stray.length} 条异常杂项`, 'success');
}

function setRadarLayout(layout) {
    radarState.layout = (layout === 'list') ? 'list' : 'grid';
    renderRadarAll();
}

// =========================================================================
// 影院式左右分屏大视图：左栏即开即播 + 右栏「AI 提炼 | 完整文稿」
// =========================================================================
function openRadarTheater(itemId, forceTab = '') {
    const data = _rdReadData();
    const it = data.items.find(x => x.id === itemId);
    const isArticle = _rdIsArticleItem(it);
    const isLocal = !!(it && it.platform === 'local');
    const creator = it ? data.creators.find(c => c.id === it.creatorId) : null;
    const pdfHandouts = (creator && Array.isArray(creator.handouts))
        ? creator.handouts.filter(h => (h.ext || '').toLowerCase() === 'pdf')
        : [];
    radarState.theaterItemId = itemId;
    if (forceTab) {
        radarState.theaterTab = forceTab;
    } else if (isLocal && pdfHandouts.length > 0) {
        radarState.theaterTab = 'handout';
    } else {
        radarState.theaterTab = isArticle ? 'transcript' : 'ai';
    }
    if (isLocal && pdfHandouts.length > 0 && !pdfHandouts.some(h => h.localPath === radarState.theaterHandoutPath)) {
        radarState.theaterHandoutPath = pdfHandouts[0].localPath;
    }
    radarState.theaterPasteMode = false;
    if (!isLocal) markRadarItemRead(itemId, true);
    if (it) _rdSyncSummarySnapshot(_rdMemRadar || data, it);
    const modal = document.getElementById('rd-theater-modal');
    if (modal) modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';
    _applyRadarTheaterSplit();
    _initRadarTheaterResizer();
    _renderRadarTheater(true);
    // 《求是》文章 0.2 秒即可无损加载，点开未提取的文章时自动秒拉正文！
    if (it && it.platform === 'qstheory' && _rdNeedsTranscript(it) && radarState.companionOnline && !radarState.extractingIds.has(itemId)) {
        extractTranscriptForItem(itemId, true);
    }
}

function _rdRenderInteractiveHandoutHtml(rawText) {
    const lines = String(rawText || '').split('\n').map(s => s.trim()).filter(Boolean);
    const out = [];
    let qIdx = 0;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        // 模块/考点小标题
        if (/^【(?:考点筑基|母题提升|强化飞跃|巩固练习|方法篇|能力扩展|示范)[^】]*】/.test(line)) {
            out.push(`<div class="rd-ho-sec">${_rdEsc(line)}</div>`);
            continue;
        }
        // 可点击的选项行（支持 "A. xxx B. xxx" 或单行 "A. xxx"）
        if (/^[A-D][.、．]\s*/.test(line)) {
            const parts = line.split(/(?=[A-D][.、．]\s*)/).map(s => s.trim()).filter(Boolean);
            const btns = parts.map(p => `<button type="button" class="rd-ho-opt" onclick="this.classList.toggle('is-picked')">${_rdEsc(p)}</button>`).join('');
            out.push(`<div class="rd-ho-opts">${btns}</div>`);
            continue;
        }
        // 题干行（如 【母题1】 / 【例1】 / 1. xxx）
        if (/^(?:【(?:母题|例)\d+[^】]*】|\d+[.、．]\s*)/.test(line)) {
            qIdx++;
            out.push(`<div class="rd-ho-q" data-q="${qIdx}">${_rdEsc(line)}</div>`);
            continue;
        }
        out.push(`<p class="rd-ho-p">${_rdEsc(line)}</p>`);
    }
    return out.join('');
}

function copyLocalLessonHandout(itemId) {
    const data = _rdReadData();
    const it = data.items.find(x => x.id === itemId);
    if (!it || !it.handoutText) return;
    GKTUI.copyText(it.handoutText);
    _rdToast('已复制本节讲义文本', 'success');
}

function setRadarTheaterHandout(pdfPath) {
    radarState.theaterHandoutPath = pdfPath;
    radarState.theaterTab = 'handout';
    _renderRadarTheater(false);
}

function closeRadarTheater() {
    radarState.theaterItemId = '';
    radarState.theaterPasteMode = false;
    const modal = document.getElementById('rd-theater-modal');
    if (modal) modal.style.display = 'none';
    const leftEl = document.getElementById('rd-theater-left');
    if (leftEl) leftEl.replaceChildren(); // 彻底停止视频/音频播放
    document.body.style.overflow = '';
}

function setRadarTheaterTab(tab) {
    radarState.theaterTab = (tab === 'transcript' || tab === 'handout') ? tab : 'ai';
    radarState.theaterPasteMode = false;
    _renderRadarTheater(false);
}

function openLocalCoursePracticeBank(creatorId) {
    const data = _rdReadData();
    const creator = data.creators.find(c => c.id === creatorId);
    const cName = String((creator && creator.name) || '');
    const kw = cName.replace(/20\d{2}年?|数量关系|行测|申论|面试|本地体系课/g, '').trim();
    const customPapers = (typeof GKTStore !== 'undefined' && GKTStore.readCustomPapers)
        ? GKTStore.readCustomPapers()
        : {};
    const matched = Object.values(customPapers || {}).find(p => {
        if (!p || !p.id) return false;
        const pName = String(p.name || '');
        if (kw && pName.includes(kw)) return true;
        if (cName.includes('宋捏捏') && (pName.includes('宋捏捏') || pName.includes('秒杀'))) return true;
        return false;
    });
    if (matched) {
        window.location.href = `practice.html?paper=${encodeURIComponent(matched.id)}`;
        return;
    }
    // 未找到已导入的专属套卷时，直接进入首页行测专题刷题或题库管理
    window.location.href = 'index.html';
}

function openRadarTheaterPasteMode() {
    radarState.theaterTab = 'transcript';
    radarState.theaterPasteMode = true;
    _renderRadarTheater(false);
}

function navigateRadarTheater(delta) {
    const data = _rdReadData();
    const list = _getFilteredRadarItems(data);
    const idx = list.findIndex(x => x.id === radarState.theaterItemId);
    if (idx === -1) return;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= list.length) {
        _rdToast(delta < 0 ? '已经是第一条了' : '已经是最后一条了', 'info');
        return;
    }
    openRadarTheater(list[nextIdx].id);
}

function copyRadarItemUrl(itemId) {
    const data = _rdReadData();
    const it = data.items.find(x => x.id === itemId);
    if (!it || !it.url) return;
    const text = `请帮我提取这个视频的全部口播逐字稿（要求：1. 保留原话、不要总结省略；2. 补充规范标点并按语义逻辑自然分段；3. 在每一段开头标注对应视频时间戳，格式如 [00:15]、[01:32]）：\n${it.url}`;
    GKTUI.copyText(text);
    _rdToast('已复制「带时间戳提取指令 + 视频链接」，粘贴给豆包后贴回即可点击跳转！', 'success');
}

async function aiSmartFormatTranscript(itemId) {
    const data = _rdReadData();
    const it = data.items.find(x => x.id === itemId);
    if (!it || !it.transcript) return;
    const cfg = GKTStore.readLocalAiConfig();
    if (!cfg.baseUrl || !cfg.apiKey || !cfg.modelName) {
        GKTUI.copyText(`请帮我将以下视频口播逐字稿进行语义智能分段与错别字校对（要求：1. 严禁删减或总结原话；2. 修正语音识别产生的同音错别字，如“六尺象→六尺巷”“光服→光伏”；3. 按论述逻辑合理分段，段落间空一行，便于阅读）：\n\n${it.transcript}`);
        _rdToast('未配置本地 API，已复制「智能分段校对指令 + 文稿」，可直接发给外部 AI', 'info');
        return;
    }
    const btn = document.getElementById('rd-btn-smart-seg');
    if (btn) { btn.disabled = true; btn.textContent = 'AI 分段校对中...'; }
    try {
        const cleaned = await GKTStore.callLocalAiChat([
            {
                role: 'system',
                content: '你是专业的中文公考文稿校对编辑。请对用户提供的语音转写逐字稿进行语义智能分段与同音错别字修正（如专有名词、政策术语）。严格遵守：1. 绝不删减、绝不总结，保留全部原话内容；2. 按论述逻辑划分为清晰自然的段落，段落之间用一个空行分隔；3. 直接输出整理后的纯文本，不要输出多余说明。'
            },
            {
                role: 'user',
                content: `视频标题：${it.title || ''}\n\n原始逐字稿：\n${String(it.transcript).slice(0, 14000)}`
            }
        ], { temperature: 0.2, maxTokens: 8192, timeoutMs: 90000 });
        const finalTxt = String(cleaned || '').trim();
        if (!finalTxt) throw new Error('AI 返回内容为空');
        _rdSaveRadarPatch(r => {
            r.items = r.items.map(x => x.id === itemId ? {
                ...x,
                transcript: finalTxt,
                hasFullTranscript: true,
                updatedAt: Date.now()
            } : x);
            return r;
        });
        _renderRadarTheater(false);
        _rdToast('已完成 AI 语义分段与错别字校对！', 'success');
    } catch (e) {
        _rdToast(e.message || 'AI 智能分段失败', 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'AI 智能分段'; }
    }
}

function copyRadarItemTranscript(itemId) {
    const data = _rdReadData();
    const it = data.items.find(x => x.id === itemId);
    if (!it || !it.transcript) return;
    GKTUI.copyText(it.transcript);
    _rdToast('已复制完整口播文稿', 'success');
}

async function regenerateRadarAiSummary(itemId) {
    const data = _rdReadData();
    const it = data.items.find(x => x.id === itemId);
    if (!it || !it.transcript) return;
    const btn = document.getElementById('rd-btn-regen-ai');
    if (btn) { btn.disabled = true; btn.textContent = 'AI 提炼中...'; }
    try {
        const aiRes = await _summarizeWithLocalAiIfConfigured(it.title, it.transcript);
        if (!aiRes) {
            _rdToast('尚未配置本地 API，请前往「个人中心 → 偏好与 AI」配置', 'warn');
            return;
        }
        _rdSaveRadarPatch(r => {
            r.items = r.items.map(x => x.id === itemId ? {
                ...x,
                summary: Array.isArray(aiRes.summary) ? aiRes.summary : x.summary,
                takeaways: aiRes.takeaways ? String(aiRes.takeaways) : x.takeaways,
                updatedAt: Date.now()
            } : x);
            return r;
        });
        _renderRadarTheater(false);
        _rdToast('AI 提炼已更新！', 'success');
    } catch (e) {
        _rdToast(e.message || 'AI 提炼失败', 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = '重新 AI 提炼'; }
    }
}

async function savePastedTranscriptForItem(itemId, runAiSummary = true) {
    const ta = document.getElementById(`rd-paste-ta-${itemId}`);
    const text = (ta ? ta.value : '').trim();
    if (!text) {
        _rdToast('请先粘贴从豆包等工具提取出的文稿内容', 'warn');
        return;
    }
    const data = _rdReadData();
    const it = data.items.find(x => x.id === itemId);
    if (!it) return;

    const btn = document.getElementById(`rd-paste-btn-${itemId}`);
    if (btn && runAiSummary) { btn.disabled = true; btn.textContent = 'AI 提炼中...'; }

    let summary = Array.isArray(it.summary) ? it.summary : [];
    let takeaways = it.takeaways || '';
    if (runAiSummary) {
        try {
            const aiRes = await _summarizeWithLocalAiIfConfigured(it.title, text);
            if (aiRes) {
                if (Array.isArray(aiRes.summary) && aiRes.summary.length > 0) summary = aiRes.summary;
                if (aiRes.takeaways) takeaways = String(aiRes.takeaways);
            }
        } catch (e) {
            console.warn('AI 提炼失败（已保存文稿）:', e);
        }
    }

    const parsedTimed = _rdParseStampedTranscript(text);
    _rdSaveRadarPatch(r => {
        r.items = r.items.map(x => x.id === itemId ? {
            ...x,
            transcript: text,
            timedParas: parsedTimed || x.timedParas || null,
            hasFullTranscript: true,
            summary,
            takeaways,
            inDistillPool: x.inDistillPool || !!x.creatorId,
            updatedAt: Date.now()
        } : x);
        return r;
    });
    radarState.theaterPasteMode = false;
    radarState.theaterTab = summary.length > 0 ? 'ai' : 'transcript';
    renderRadarAll();
    _renderRadarTheater(false);
    _rdToast(`已保存文稿（${text.length} 字）${parsedTimed ? `，识别到 ${parsedTimed.length} 个可跳转时间点` : ''}${summary.length > 0 ? '并生成 AI 提炼' : ''}！`, 'success');
}

function batchDeleteSelectedRadarItems() {
    const ids = Array.from(radarState.selectedIds);
    if (ids.length === 0) return;
    if (!confirm(`确定删除已勾选的 ${ids.length} 条视频吗？`)) return;
    const idSet = new Set(ids);
    const now = Date.now();
    _rdSaveRadarPatch(r => {
        r.items = r.items.filter(it => !idSet.has(it.id));
        ids.forEach(id => { r.deletedItemIds[id] = now; });
        return r;
    });
    radarState.selectedIds.clear();
    if (idSet.has(radarState.theaterItemId)) closeRadarTheater();
    renderRadarAll();
    _rdToast(`已批量删除 ${ids.length} 条视频`, 'info');
}

function _renderRadarTheater(rerenderVideo = true) {
    if (!radarState.theaterItemId) return;
    const data = _rdReadData();
    const list = _getFilteredRadarItems(data);
    const curIdx = list.findIndex(x => x.id === radarState.theaterItemId);
    const it = data.items.find(x => x.id === radarState.theaterItemId);
    if (!it) {
        closeRadarTheater();
        return;
    }

    const plat = RADAR_PLATFORM_META[it.platform] || RADAR_PLATFORM_META.douyin;
    const likesTxt = _rdFormatLikes(it.likes);
    const dateStr = _rdGetEffectivePubTime(it) ? _rdFormatDate(_rdGetEffectivePubTime(it)) : '';
    const needsExtract = _rdNeedsTranscript(it);
    const isExtracting = radarState.extractingIds.has(it.id);
    const safeUrl = /^https?:\/\//i.test(it.url || '') ? it.url : '';
    const rawCover = String(it.cover || '').trim();
    const safeCover = rawCover.startsWith('//')
        ? ('https:' + rawCover)
        : (/^https?:\/\//i.test(rawCover) ? rawCover.replace(/^http:\/\//i, 'https://') : '');

    const isArticle = _rdIsArticleItem(it);
    const isLocal = it.platform === 'local';
    const localCreator = isLocal ? data.creators.find(c => c.id === it.creatorId) : null;
    const pdfHandouts = (localCreator && Array.isArray(localCreator.handouts))
        ? localCreator.handouts.filter(h => (h.ext || '').toLowerCase() === 'pdf')
        : [];
    const shellEl = document.querySelector('#rd-theater-modal .rd-theater-shell');
    if (shellEl) shellEl.classList.toggle('is-article-mode', isArticle);

    // 1. 左侧影院播放器（纯文章/专栏模式自动隐藏左栏，变身为清爽单栏阅读弹窗）
    const leftEl = document.getElementById('rd-theater-left');
    if (leftEl && isArticle) {
        leftEl.replaceChildren();
    } else if (leftEl && (rerenderVideo || !leftEl.innerHTML.trim())) {
        const curRate = radarState.playbackRate || 1.25;
        let mediaHtml = '';
        let showSpeed = false;

        if (isLocal && (it.localPath || it.url) && radarState.companionOnline) {
            const localPath = it.localPath || it.url;
            const streamUrl = `${data.companionUrl}/api/local_file?path=${encodeURIComponent(localPath)}`;
            const resumeSec = Number(it.lastPosSec || 0);
            const onLoaded = `this.playbackRate=${curRate};${resumeSec > 3 ? `if(${resumeSec} < (this.duration||99999)-5) this.currentTime=${resumeSec};` : ''}`;
            mediaHtml = `<video id="rd-theater-video" class="rd-theater-video" controls autoplay playsinline src="${_rdEsc(streamUrl)}" onloadedmetadata="${onLoaded}" ontimeupdate="syncRadarActiveSentence(this.currentTime); saveLocalLessonProgress('${_rdEsc(it.id)}', this.currentTime, this.duration)"></video>`;
            showSpeed = true;
        } else if (safeUrl && radarState.companionOnline) {
            const cookies = _rdReadLocalCookies();
            const cookieParam = (it.platform === 'bilibili' && cookies.bilibili) ? `&cookie=${encodeURIComponent(cookies.bilibili)}` : '';
            const streamUrl = `${data.companionUrl}/api/stream?platform=${encodeURIComponent(it.platform || 'douyin')}&url=${encodeURIComponent(safeUrl)}${cookieParam}`;
            const deepSeek = _rdPendingDeepLinkSeekSec > 0 ? _rdPendingDeepLinkSeekSec : 0;
            if (deepSeek > 0) _rdPendingDeepLinkSeekSec = 0;
            const onLoaded = `this.playbackRate=${curRate};${deepSeek > 0 ? `if(${deepSeek}<(this.duration||99999)-2){this.currentTime=${deepSeek};}` : ''}`;
            mediaHtml = `<video id="rd-theater-video" class="rd-theater-video" controls autoplay playsinline poster="${_rdEsc(safeCover)}" src="${_rdEsc(streamUrl)}" onloadedmetadata="${onLoaded}" ontimeupdate="syncRadarActiveSentence(this.currentTime)"></video>`;
            showSpeed = true;
        } else if (safeUrl && it.platform === 'bilibili') {
            const bvm = safeUrl.match(/(BV[0-9A-Za-z]{8,14})/i);
            if (bvm) {
                const deepSeek = _rdPendingDeepLinkSeekSec > 0 ? _rdPendingDeepLinkSeekSec : 0;
                if (deepSeek > 0) _rdPendingDeepLinkSeekSec = 0;
                const tParam = deepSeek > 0 ? `&t=${deepSeek}` : '';
                mediaHtml = `<iframe class="rd-theater-iframe" src="https://player.bilibili.com/player.html?bvid=${_rdEsc(bvm[1])}${tParam}&high_quality=1&danmaku=0&autoplay=1" allowfullscreen="true" scrolling="no" frameborder="0"></iframe>`;
            }
        }

        if (!mediaHtml) {
            mediaHtml = `
                <div class="rd-theater-poster-fallback">
                    ${safeCover ? `<img src="${_rdEsc(safeCover)}" referrerpolicy="no-referrer" alt="封面">` : ''}
                    <div class="rd-theater-poster-overlay">
                        <div style="font-size:13.5px; font-weight:700; margin-bottom:10px;">开启本机伴侣即可直接在此播放</div>
                        <div style="display:flex; gap:8px; justify-content:center; flex-wrap:wrap;">
                            ${safeUrl ? `<a href="${_rdEsc(safeUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary" style="text-decoration:none;">去${plat.label}看原片 ↗</a>` : ''}
                            <button type="button" class="btn btn-sm" style="background:rgba(255,255,255,0.14); color:#fff; border-color:rgba(255,255,255,0.28);" onclick="launchOrRestartCompanion()">一键启动伴侣</button>
                        </div>
                    </div>
                </div>`;
        }

        leftEl.innerHTML = `
            <div class="rd-theater-stage">${mediaHtml}</div>
            <div class="rd-theater-bar">
                ${showSpeed ? `
                    <div class="rd-theater-speeds">
                        ${[1, 1.25, 1.5, 1.75, 2].map(r => `<button type="button" class="rd-speed-pill ${curRate === r ? 'active' : ''}" data-rate="${r}" onclick="setRadarPlaybackRate(${r})">${r}x</button>`).join('')}
                    </div>` : `<span style="font-size:12px; color:#94a3b8;">${plat.label}播放器</span>`}
                ${isLocal
                    ? `<button type="button" class="rd-speed-pill ${it.read ? 'active' : ''}" onclick="toggleLocalLessonDone('${_rdEsc(it.id)}', ${!it.read})">${it.read ? '✓ 已学完' : '标为已学完'}</button>`
                    : (safeUrl ? `<a href="${_rdEsc(safeUrl)}" target="_blank" rel="noopener noreferrer" class="rd-theater-ext-link">去${plat.label}原片 ↗</a>` : '')}
            </div>`;
    }

    // 2. 右侧清爽阅读区（AI 提炼 | 完整文稿）
    const rightEl = document.getElementById('rd-theater-right');
    if (!rightEl) return;

    const summaryArr = Array.isArray(it.summary)
        ? it.summary.filter(Boolean)
        : String(it.summary || '').split('\n').map(s => s.trim()).filter(Boolean);
    const hasAiContent = summaryArr.length > 0 || Boolean(String(it.takeaways || '').trim());
    const hasTranscript = !needsExtract && Boolean(String(it.transcript || '').trim());

    let tabBodyHtml = '';
    if (radarState.theaterTab === 'handout' && isLocal) {
        const hasNativeHandout = Boolean(String(it.handoutText || '').trim());
        const activePdf = pdfHandouts.find(h => h.localPath === radarState.theaterHandoutPath) || pdfHandouts[0] || null;
        const pdfOpenUrl = (activePdf && radarState.companionOnline)
            ? `${data.companionUrl}/api/local_file?path=${encodeURIComponent(activePdf.localPath)}`
            : '';
        if (hasNativeHandout) {
            tabBodyHtml = `
                <div class="rd-th-sec-head" style="margin-bottom:10px;">
                    <span style="font-weight:700; color:#0f766e;">${_rdEsc(it.handoutTitle || '本节配套讲义与题目')}${it.handoutSource ? ` · ${_rdEsc(it.handoutSource)}` : ''}</span>
                    <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                        <button type="button" class="rd-mini-btn is-primary" onclick="openLocalCoursePracticeBank('${_rdEsc(it.creatorId || '')}')">去刷专题题库 →</button>
                        <button type="button" class="rd-mini-btn" onclick="copyLocalLessonHandout('${_rdEsc(it.id)}')">复制讲义</button>
                        ${pdfOpenUrl ? `<a href="${_rdEsc(pdfOpenUrl)}" target="_blank" rel="noopener noreferrer" class="rd-mini-btn" style="text-decoration:none;">原PDF ↗</a>` : ''}
                    </div>
                </div>
                <div class="rd-ho-wrap">${_rdRenderInteractiveHandoutHtml(it.handoutText)}</div>`;
        } else if (pdfHandouts.length > 0 && radarState.companionOnline) {
            const pdfUrl = `${data.companionUrl}/api/local_file?path=${encodeURIComponent(activePdf.localPath)}#view=FitH`;
            tabBodyHtml = `
                <div class="rd-th-pdf-bar">
                    ${pdfHandouts.map(h => `<button type="button" class="rd-mini-btn ${h.localPath === activePdf.localPath ? 'is-primary' : ''}" onclick="setRadarTheaterHandout('${_rdEsc(h.localPath)}')">📄 ${_rdEsc(h.title)}</button>`).join('')}
                </div>
                <iframe class="rd-th-pdf-frame" src="${_rdEsc(pdfUrl)}" title="${_rdEsc(activePdf.title)}"></iframe>`;
        } else {
            tabBodyHtml = `<div class="rd-th-empty"><div class="rd-th-empty-title">本节课暂无对应题册讲义（通常为导学/安排课）</div></div>`;
        }
    } else if (radarState.theaterTab === 'ai') {
        if (hasAiContent) {
            tabBodyHtml = `
                ${summaryArr.length > 0 ? `
                    <div class="rd-th-section">
                        <div class="rd-th-sec-head">
                            <span>核心速览</span>
                            ${hasTranscript ? `<button type="button" class="rd-mini-btn" id="rd-btn-regen-ai" onclick="regenerateRadarAiSummary('${_rdEsc(it.id)}')">重新 AI 提炼</button>` : ''}
                        </div>
                        <ul class="rd-summary-list" style="margin:0;">${summaryArr.map(l => `<li>${_rdEsc(l.replace(/^[-•\d.、\s]+/, ''))}</li>`).join('')}</ul>
                    </div>` : ''}
                ${String(it.takeaways || '').trim() ? `
                    <div class="rd-takeaways-box" style="margin:0;">
                        <span class="rd-takeaways-label">核心要点与金句</span>
                        <div class="rd-takeaways-text">${_rdEsc(it.takeaways).replace(/\n/g, '<br>')}</div>
                    </div>` : ''}`;
        } else if (hasTranscript) {
            tabBodyHtml = `
                <div class="rd-th-empty">
                    <div class="rd-th-empty-title">已有完整口播文稿（${String(it.transcript).length} 字），尚未生成 AI 提炼</div>
                    <div class="rd-th-empty-actions">
                        <button type="button" class="btn btn-sm btn-primary" id="rd-btn-regen-ai" onclick="regenerateRadarAiSummary('${_rdEsc(it.id)}')">一键生成 AI 速览与要点</button>
                        <button type="button" class="btn btn-sm" onclick="setRadarTheaterTab('transcript')">先看完整文稿</button>
                    </div>
                </div>`;
        } else {
            tabBodyHtml = `
                <div class="rd-th-empty">
                    <div class="rd-th-empty-title">这条视频还没有提取文稿与 AI 速览</div>
                    <div class="rd-th-empty-sub">可以边看左侧视频，同时任选一种方式提取文字：</div>
                    <div class="rd-th-empty-actions">
                        ${(safeUrl || isLocal) ? `<button type="button" class="btn btn-sm btn-primary" ${isExtracting ? 'disabled' : ''} onclick="extractTranscriptForItem('${_rdEsc(it.id)}')">${isExtracting ? '本机转写中...' : (isLocal ? 'GPU 极速转写本节课' : '本机伴侣自动转写')}</button>` : ''}
                        <button type="button" class="btn btn-sm" onclick="openRadarTheaterPasteMode()">贴入豆包 / 外部文稿</button>
                        ${safeUrl ? `<button type="button" class="rd-mini-btn" onclick="copyRadarItemUrl('${_rdEsc(it.id)}')">复制链接去豆包</button>` : ''}
                    </div>
                </div>`;
        }
    } else {
        // 完整文稿 Tab（支持实时流式转写展示 + 自然分段排版）
        const live = radarState.liveStreamMap[it.id];
        if (live) {
            tabBodyHtml = `
                <div class="rd-live-bar">
                    <span>${_rdEsc(live.status || '正在实时转写...')}</span>
                    <strong>${live.pct > 0 ? `${live.pct}%` : ''} · ${(live.text || '').length} 字</strong>
                </div>
                <div class="rd-live-track"><div class="rd-live-fill" style="width:${Math.max(4, live.pct || 4)}%;"></div></div>
                <div class="rd-th-transcript" id="rd-live-stream-text">${(live.timedParas || live.text) ? _rdRenderTranscriptHtml(live.text, live.timedParas) : '<p style="color:#94a3b8;">正在识别第一句，请稍候...</p>'}</div>`;
        } else if (radarState.theaterPasteMode || !hasTranscript) {
            tabBodyHtml = `
                <div class="rd-th-paste-wrap">
                    <div class="rd-th-sec-head" style="margin-bottom:8px;">
                        <span>${hasTranscript ? '替换 / 补充口播文稿' : '粘贴从豆包 / Kimi 等提取的文稿'}</span>
                        ${safeUrl ? `<button type="button" class="rd-mini-btn" onclick="copyRadarItemUrl('${_rdEsc(it.id)}')">复制视频链接</button>` : ''}
                    </div>
                    <textarea id="rd-paste-ta-${_rdEsc(it.id)}" class="rd-textarea rd-th-textarea" rows="11" placeholder="粘贴口播逐字稿或课堂笔记...">${hasTranscript ? _rdEsc(it.transcript) : ''}</textarea>
                    <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:10px;">
                        <button type="button" class="btn btn-sm btn-primary" id="rd-paste-btn-${_rdEsc(it.id)}" onclick="savePastedTranscriptForItem('${_rdEsc(it.id)}', true)">保存并生成 AI 提炼</button>
                        <button type="button" class="btn btn-sm" onclick="savePastedTranscriptForItem('${_rdEsc(it.id)}', false)">仅保存文稿</button>
                        ${(safeUrl || isLocal) ? `<button type="button" class="rd-mini-btn is-primary" ${isExtracting ? 'disabled' : ''} onclick="extractTranscriptForItem('${_rdEsc(it.id)}')">${isExtracting ? '转写中...' : '改用本机转写'}</button>` : ''}
                        ${hasTranscript ? `<button type="button" class="rd-mini-btn" onclick="radarState.theaterPasteMode=false; _renderRadarTheater(false);">取消</button>` : ''}
                    </div>
                </div>`;
        } else {
            tabBodyHtml = `
                <div class="rd-th-sec-head" style="margin-bottom:10px;">
                    <span>共 ${String(it.transcript).length} 字${Array.isArray(it.timedParas) && it.timedParas.length > 0 ? ' · 点击任意句子可跳转视频进度' : ''}</span>
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                        ${_rdIsArticleItem(it) && safeUrl ? `<button type="button" class="rd-mini-btn is-primary" ${isExtracting ? 'disabled' : ''} onclick="extractTranscriptForItem('${_rdEsc(it.id)}')">${isExtracting ? '提取中...' : '重新提取全文'}</button>` : `<button type="button" class="rd-mini-btn is-primary" id="rd-btn-smart-seg" onclick="aiSmartFormatTranscript('${_rdEsc(it.id)}')" title="用 AI 按语义逻辑重新分段并顺手修正语音同音错别字">AI 智能分段</button>`}
                        <button type="button" class="rd-mini-btn" onclick="copyRadarItemTranscript('${_rdEsc(it.id)}')">复制文稿</button>
                        ${isArticle ? '' : `<button type="button" class="rd-mini-btn" onclick="openRadarTheaterPasteMode()">贴豆包稿替换</button>`}
                    </div>
                </div>
                <div class="rd-th-transcript ${it.platform === 'qstheory' ? 'is-qstheory' : ''}">${it.platform === 'qstheory' ? _rdRenderQstheoryArticleHtml(it.transcript, it.title) : (_rdIsArticleItem(it) ? _rdRenderSimpleMd(it.transcript) : _rdRenderTranscriptHtml(it.transcript, it.timedParas))}</div>`;
        }
    }

    rightEl.innerHTML = `
        <div class="rd-th-head">
            <div style="min-width:0; flex:1;">
                <h3 class="rd-th-title">${_rdEsc(it.title || '无标题视频')}</h3>
                <div class="rd-th-meta">
                    <span class="rd-plat-tag ${plat.cls}">${plat.label}</span>
                    <span class="rd-sub-tag">${_rdEsc(it.subject || '综合')}</span>
                    ${it.issue ? `<span>${_rdEsc(it.issue)}</span>` : ''}
                    ${it.creatorName ? `<span>${_rdEsc(it.creatorName)}</span>` : ''}
                    ${likesTxt ? `<span>♡ ${likesTxt}</span>` : ''}
                    ${dateStr ? `<span>${_rdEsc(dateStr)}</span>` : ''}
                    ${isArticle && safeUrl ? `<a href="${_rdEsc(safeUrl)}" target="_blank" rel="noopener noreferrer" style="color:#2563eb; text-decoration:none; font-weight:600;">去${plat.label}看原文 ↗</a>` : ''}
                </div>
            </div>
            <div style="display:flex; gap:6px; flex-shrink:0;">
                <button type="button" class="rd-close-btn" id="rd-btn-th-max" onclick="toggleRadarTheaterMax()" title="${radarState.theaterMaximized ? '恢复窗口大小' : '全屏放大'}">${radarState.theaterMaximized ? '❐' : '⛶'}</button>
                <button type="button" class="rd-close-btn" onclick="closeRadarTheater()" title="关闭 (Esc)">✕</button>
            </div>
        </div>

        <div class="rd-th-tabs">
            ${isLocal && (it.handoutText || pdfHandouts.length > 0) ? `
                <button type="button" class="rd-th-tab ${radarState.theaterTab === 'handout' ? 'active' : ''}" onclick="setRadarTheaterTab('handout')">
                    随堂讲义与题目 ${it.handoutText ? '<span class="rd-th-dot"></span>' : ''}
                </button>` : ''}
            <button type="button" class="rd-th-tab ${radarState.theaterTab === 'ai' ? 'active' : ''}" onclick="setRadarTheaterTab('ai')">
                AI 提炼 ${hasAiContent ? '<span class="rd-th-dot"></span>' : ''}
            </button>
            <button type="button" class="rd-th-tab ${radarState.theaterTab === 'transcript' ? 'active' : ''}" onclick="setRadarTheaterTab('transcript')">
                完整文稿 ${hasTranscript ? `<span class="rd-th-len">${String(it.transcript).length}字</span>` : ''}
            </button>
        </div>

        <div class="rd-th-body">${tabBodyHtml}</div>

        <div class="rd-th-foot">
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <button type="button" class="rd-foot-btn ${it.inDistillPool ? 'is-active' : ''}" onclick="toggleRadarDistillPool('${_rdEsc(it.id)}'); _renderRadarTheater(false);">${it.inDistillPool ? '✓ 已在蒸馏池' : '+ 加入蒸馏池'}</button>
                <button type="button" class="rd-foot-btn" onclick="openRadarAskDrawer('${_rdEsc(it.creatorId || '')}', '${_rdEsc(it.id)}')">问这期</button>
                <button type="button" class="rd-mini-btn" onclick="openManualItemModal('${_rdEsc(it.id)}')">编辑</button>
                <button type="button" class="rd-mini-btn is-danger" onclick="deleteRadarItem('${_rdEsc(it.id)}'); closeRadarTheater();">删</button>
            </div>
            <div style="display:flex; gap:6px; align-items:center;">
                <button type="button" class="rd-mini-btn" ${curIdx <= 0 ? 'disabled' : ''} onclick="navigateRadarTheater(-1)" title="上一条 (←)">← 上一条</button>
                <button type="button" class="rd-mini-btn" ${curIdx < 0 || curIdx >= list.length - 1 ? 'disabled' : ''} onclick="navigateRadarTheater(1)" title="下一条 (→)">下一条 →</button>
            </div>
        </div>`;
}

function toggleRadarSelectItem(itemId, checked) {
    if (checked) radarState.selectedIds.add(itemId);
    else radarState.selectedIds.delete(itemId);
    _renderRadarBatchBar();
}

function clearRadarSelection() {
    radarState.selectedIds.clear();
    renderRadarFeed(_rdReadData());
}

function selectAllUnextractedVisible() {
    const data = _rdReadData();
    const visibleRaw = _getFilteredRadarItems(data).filter(it => it.url && _rdNeedsTranscript(it));
    if (visibleRaw.length === 0) {
        _rdToast('当前列表没有未提取的视频', 'info');
        return;
    }
    const allAlready = visibleRaw.every(it => radarState.selectedIds.has(it.id));
    if (allAlready) {
        visibleRaw.forEach(it => radarState.selectedIds.delete(it.id));
        _rdToast('已取消全选', 'info');
    } else {
        visibleRaw.forEach(it => radarState.selectedIds.add(it.id));
        _rdToast(`已全选当前列表 ${visibleRaw.length} 条未提取视频，点击上方蓝色栏即可批量提取`, 'success');
    }
    renderRadarFeed(data);
}

function toggleQueueDockCollapse() {
    radarState.queueCollapsed = !radarState.queueCollapsed;
    _renderBatchQueueDock();
}

function closeBatchQueueDock() {
    if (radarState.batchRunning) {
        if (!confirm('队列仍在运行中，确定停止并关闭队列面板吗？')) return;
        radarState.batchCancel = true;
    }
    radarState.batchQueue = [];
    _renderBatchQueueDock();
}

function _renderBatchQueueDock() {
    const dock = document.getElementById('rd-queue-dock');
    if (!dock) return;
    const q = radarState.batchQueue || [];
    if (q.length === 0) {
        dock.style.display = 'none';
        return;
    }
    dock.style.display = 'flex';
    const doneCnt = q.filter(x => x.status === 'done').length;
    const errCnt = q.filter(x => x.status === 'error').length;
    const runningItem = q.find(x => x.status === 'running');

    const headText = radarState.batchRunning
        ? `批量转写队列 (${doneCnt}/${q.length}${runningItem && runningItem.pct ? ` · 当前 ${runningItem.pct}%` : ''})`
        : `转写队列已完成 (${doneCnt}/${q.length}${errCnt ? ` · 失败 ${errCnt}` : ''})`;

    const rowsHtml = q.map((item, idx) => {
        let badge = `<span class="rd-q-badge is-wait">${item.prefetchState === 'ready' ? '已预载' : (item.prefetchState === 'downloading' ? '预下载中' : '排队中')}</span>`;
        if (item.status === 'running') {
            badge = `<span class="rd-q-badge is-run">${item.pct > 0 ? `${item.pct}%` : '转写中'}${item.chars ? ` · ${item.chars}字` : ''}</span>`;
        } else if (item.status === 'done') {
            badge = `<span class="rd-q-badge is-done">✓ ${item.chars || 0}字${item.aiPending ? ' · 速览中' : ''}</span>`;
        } else if (item.status === 'error') {
            badge = `<span class="rd-q-badge is-err">失败</span>`;
        }
        return `
            <div class="rd-q-row is-${item.status}" onclick="openRadarTheater('${_rdEsc(item.id)}')" title="${_rdEsc(item.msg || item.title)}">
                <span class="rd-q-idx">${idx + 1}</span>
                <div class="rd-q-main">
                    <div class="rd-q-title">${_rdEsc(item.title)}</div>
                    ${item.status === 'running' ? `<div class="rd-q-prog"><div class="rd-q-prog-fill" style="width:${Math.max(4, item.pct || 4)}%;"></div></div>` : ''}
                </div>
                ${badge}
            </div>`;
    }).join('');

    const prevBody = dock.querySelector('.rd-q-body');
    const savedScrollTop = prevBody ? prevBody.scrollTop : 0;

    dock.innerHTML = `
        <div class="rd-q-head">
            <span class="rd-q-head-title">${_rdEsc(headText)}</span>
            <div style="display:flex; gap:4px; align-items:center;">
                ${radarState.batchRunning ? `<button type="button" class="rd-mini-btn is-danger" style="padding:2px 7px; font-size:11px;" onclick="cancelBatchExtract()">停止</button>` : ''}
                ${(!radarState.batchRunning && errCnt > 0) ? `<button type="button" class="rd-mini-btn is-primary" style="padding:2px 7px; font-size:11px;" onclick="retryFailedBatchItems()">重试失败(${errCnt})</button>` : ''}
                <button type="button" class="rd-mini-btn" style="padding:2px 7px; font-size:11px;" onclick="toggleQueueDockCollapse()">${radarState.queueCollapsed ? '展开' : '收起'}</button>
                ${!radarState.batchRunning ? `<button type="button" class="rd-mini-btn" style="padding:2px 6px; font-size:11px;" onclick="closeBatchQueueDock()">✕</button>` : ''}
            </div>
        </div>
        ${radarState.queueCollapsed ? '' : `<div class="rd-q-body" style="overscroll-behavior:contain;">${rowsHtml}</div>`}`;

    if (savedScrollTop > 0) {
        const nextBody = dock.querySelector('.rd-q-body');
        if (nextBody) nextBody.scrollTop = savedScrollTop;
    }
}

const _rdBgAiTasks = [];
let _rdBgAiActive = 0;

function _enqueueBgAiSummary(itemId, title, transcript) {
    if (!transcript) return;
    _rdBgAiTasks.push({ itemId, title, transcript });
    _drainBgAiQueue();
}

function _drainBgAiQueue() {
    while (_rdBgAiActive < 2 && _rdBgAiTasks.length > 0) {
        const task = _rdBgAiTasks.shift();
        _rdBgAiActive++;
        (async () => {
            try {
                const aiRes = await _summarizeWithLocalAiIfConfigured(task.title, task.transcript);
                if (aiRes && ((Array.isArray(aiRes.summary) && aiRes.summary.length > 0) || aiRes.takeaways)) {
                    _rdSaveRadarPatch(r => {
                        r.items = r.items.map(it => it.id === task.itemId ? {
                            ...it,
                            summary: (Array.isArray(aiRes.summary) && aiRes.summary.length > 0) ? aiRes.summary : (it.summary || []),
                            takeaways: aiRes.takeaways ? String(aiRes.takeaways) : (it.takeaways || ''),
                            updatedAt: Date.now()
                        } : it);
                        return r;
                    });
                    if (radarState.theaterItemId === task.itemId) _renderRadarTheater(false);
                }
            } catch (e) {
                console.warn('后台 AI 速览失败（文稿已保存）:', e);
            } finally {
                const qEntry = (radarState.batchQueue || []).find(q => q.id === task.itemId);
                if (qEntry) {
                    qEntry.aiPending = false;
                    _renderBatchQueueDock();
                }
                _rdBgAiActive--;
                _drainBgAiQueue();
            }
        })();
    }
}

function _triggerCompanionPrefetch(companionUrl, queueSlice, itemMap, cookies) {
    if (!companionUrl || !Array.isArray(queueSlice) || queueSlice.length === 0) return;
    const payloadItems = [];
    const urlToEntry = {};
    queueSlice.forEach(q => {
        if (q.status !== 'pending') return;
        const it = itemMap[q.id];
        if (!it || !it.url) return;
        payloadItems.push({
            url: it.url,
            platform: it.platform || 'douyin',
            cookie: it.platform === 'bilibili' ? cookies.bilibili : cookies.douyin
        });
        urlToEntry[it.url] = q;
        if (!q.prefetchState) q.prefetchState = 'downloading';
    });
    if (payloadItems.length === 0) return;
    _renderBatchQueueDock();
    fetch(`${companionUrl}/api/prefetch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: payloadItems })
    }).then(r => r.ok ? r.json() : null).then(res => {
        if (!res || !res.statuses) return;
        let changed = false;
        Object.keys(res.statuses).forEach(u => {
            const q = urlToEntry[u];
            if (q && q.status === 'pending' && q.prefetchState !== res.statuses[u]) {
                q.prefetchState = res.statuses[u];
                changed = true;
            }
        });
        if (changed) _renderBatchQueueDock();
    }).catch(() => {});
}

function cancelBatchExtract() {
    radarState.batchCancel = true;
    const data = _rdReadData();
    if (data && data.companionUrl) {
        fetch(`${data.companionUrl}/api/prefetch_clear`, { method: 'POST' }).catch(() => {});
    }
    _rdToast('将在当前一条转写完成后停止队列', 'info');
}

async function extractTranscriptForItem(itemId, silentToast = false, options = {}) {
    const data = _rdReadData();
    const item = data.items.find(it => it.id === itemId);
    const targetMedia = (item.platform === 'local') ? (item.localPath || item.url) : item.url;
    if (!item || !targetMedia) return false;

    if (!radarState.companionOnline) {
        const ok = await checkCompanionHealth(false);
        if (!ok) {
            openCompanionModal();
            _rdToast('提取文稿需要启动本机伴侣服务（companion/start.bat）', 'warn');
            return false;
        }
    }

    radarState.extractingIds.add(itemId);
    radarState.liveStreamMap[itemId] = { status: '正在连接伴侣并准备音频...', pct: 2, text: '' };
    if (radarState.theaterItemId === itemId) {
        radarState.theaterTab = 'transcript';
        radarState.theaterPasteMode = false;
        _renderRadarTheater(false);
    }
    renderRadarFeed(_rdReadData());

    try {
        const cookies = _rdReadLocalCookies();
        const reqBody = JSON.stringify({
            url: targetMedia,
            platform: item.platform || 'douyin',
            cookie: item.platform === 'bilibili' ? cookies.bilibili : cookies.douyin
        });

        let extracted = null;
        // 优先走实时流式转写接口 /api/extract_stream，边转写边上屏；旧版伴侣自动降级 /api/extract
        const streamRes = await fetch(`${data.companionUrl}/api/extract_stream`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: reqBody
        });

        if (streamRes.ok && streamRes.body && typeof streamRes.body.getReader === 'function') {
            const reader = streamRes.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buf = '';
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buf += decoder.decode(value, { stream: true });
                const lines = buf.split('\n');
                buf = lines.pop() || '';
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed) continue;
                    try {
                        const ev = JSON.parse(trimmed);
                        if (ev.type === 'status') {
                            const nextPct = ev.pct !== undefined ? ev.pct : (radarState.liveStreamMap[itemId]?.pct || 5);
                            radarState.liveStreamMap[itemId] = {
                                ...(radarState.liveStreamMap[itemId] || {}),
                                status: ev.message,
                                pct: nextPct
                            };
                            const qEntry = (radarState.batchQueue || []).find(q => q.id === itemId);
                            if (qEntry) {
                                qEntry.pct = Math.max(qEntry.pct || 0, nextPct);
                                qEntry.msg = ev.message || qEntry.msg;
                                _renderBatchQueueDock();
                            }
                        } else if (ev.type === 'meta') {
                            extracted = { ...(extracted || {}), ...ev };
                        } else if (ev.type === 'seg') {
                            const pct = ev.total > 0 ? Math.min(99, Math.round((ev.end / ev.total) * 100)) : 0;
                            const nextText = ev.formatted || ((radarState.liveStreamMap[itemId]?.text || '') + '\n' + ev.text);
                            radarState.liveStreamMap[itemId] = {
                                status: `实时转写中（${Math.round(ev.end)}s / ${Math.round(ev.total)}s）`,
                                pct,
                                text: nextText,
                                timedParas: ev.timedParas || null
                            };
                            const qEntry = (radarState.batchQueue || []).find(q => q.id === itemId);
                            if (qEntry) {
                                qEntry.pct = pct;
                                qEntry.chars = nextText.length;
                                _renderBatchQueueDock();
                            }
                        } else if (ev.type === 'done') {
                            extracted = { ...(extracted || {}), ...ev };
                        } else if (ev.type === 'error') {
                            throw new Error(ev.message || '流式转写失败');
                        }
                        if (radarState.theaterItemId === itemId && radarState.theaterTab === 'transcript') {
                            _renderRadarTheater(false);
                            const bodyEl = document.querySelector('#rd-theater-right .rd-th-body');
                            if (bodyEl) bodyEl.scrollTop = bodyEl.scrollHeight;
                        }
                    } catch (parseErr) {
                        if (parseErr && parseErr.message && parseErr.message.includes('转写')) throw parseErr;
                    }
                }
            }
        } else {
            radarState.liveStreamMap[itemId] = {
                status: '当前伴侣尚未重启（重启 start.bat 后可实时逐句显示），正在整段转写中...',
                pct: 15,
                text: ''
            };
            if (radarState.theaterItemId === itemId) _renderRadarTheater(false);
            const res = await GKTStore.fetchWithTimeout(`${data.companionUrl}/api/extract`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: reqBody
            }, 300000);
            if (!res.ok) {
                const errTxt = await res.text().catch(() => '');
                throw new Error(`转写失败 (HTTP ${res.status})${errTxt ? '：' + errTxt.slice(0, 120) : ''}`);
            }
            extracted = await res.json();
        }

        if (!extracted) throw new Error('未收到转写结果');
        const transcript = String(extracted.transcript || '').trim();
        let summary = Array.isArray(item.summary) ? item.summary : [];
        let takeaways = item.takeaways || '';
        let title = (_rdIsPlaceholderTitle(item.title) && extracted.title) ? extracted.title : (item.title || extracted.title || '未命名视频');

        // 暂不自动调用 AI 总结（避免免费模型质量不佳或拖慢转写）；如需提炼可在影院右侧点「AI 提炼」手动触发
        _rdSaveRadarPatch(r => {
            r.items = r.items.map(it => it.id === itemId ? {
                ...it,
                title,
                contentType: extracted.contentType || it.contentType || '',
                cover: extracted.cover || it.cover || '',
                likes: Number(extracted.likes || it.likes || 0),
                publishedAt: Number(extracted.publishedAt || it.publishedAt || 0),
                transcript: transcript || it.transcript || '',
                timedParas: Array.isArray(extracted.timedParas) ? extracted.timedParas : (it.timedParas || null),
                hasFullTranscript: transcript.length > title.length + 12,
                summary,
                takeaways,
                inDistillPool: it.inDistillPool || !!it.creatorId,
                updatedAt: Date.now()
            } : it);
            return r;
        });
        radarState.selectedIds.delete(itemId);
        if (!silentToast) _rdToast(`文稿提取完成（${transcript.length} 字）`, 'success');
        radarState.lastExtractError = '';
        return true;
    } catch (e) {
        radarState.lastExtractError = (e && e.message) ? String(e.message) : '提取失败';
        if (!silentToast) _rdToast(radarState.lastExtractError, 'error');
        return false;
    } finally {
        radarState.extractingIds.delete(itemId);
        delete radarState.liveStreamMap[itemId];
        renderRadarAll();
        if (radarState.theaterItemId === itemId) _renderRadarTheater(false);
    }
}

async function runBatchExtractSelected() {
    const ids = Array.from(radarState.selectedIds);
    if (ids.length === 0 || radarState.batchRunning) return;
    const data = _rdReadData();
    const itemMap = {};
    data.items.forEach(it => { itemMap[it.id] = it; });

    radarState.batchRunning = true;
    radarState.batchCancel = false;
    radarState.queueCollapsed = false;
    radarState.batchQueue = ids.map(id => ({
        id,
        title: (itemMap[id] && itemMap[id].title) || '未命名视频',
        status: 'pending',
        pct: 0,
        chars: 0,
        msg: ''
    }));
    _renderRadarBatchBar();
    _renderBatchQueueDock();

    const cookies = _rdReadLocalCookies();
    const PREFETCH_AHEAD = 3;
    let doneCnt = 0;
    for (let i = 0; i < radarState.batchQueue.length; i++) {
        if (radarState.batchCancel) break;
        const entry = radarState.batchQueue[i];
        entry.status = 'running';
        entry.pct = entry.prefetchState === 'ready' ? 16 : 2;
        _renderBatchQueueDock();
        const stEl = document.getElementById('rd-batch-status-text');
        if (stEl) stEl.textContent = `流水线加速中：第 ${i + 1} / ${radarState.batchQueue.length} 条 GPU 转写中，后台同步预下载后续视频...`;

        // 触发后续 3 条视频的并发预下载（抖音分享页自动节流防限流，MP4 流多线程并发下载）
        const upcoming = radarState.batchQueue.slice(i + 1, i + 1 + PREFETCH_AHEAD);
        if (upcoming.length > 0) {
            _triggerCompanionPrefetch(data.companionUrl, upcoming, itemMap, cookies);
        }

        const ok = await extractTranscriptForItem(entry.id, true, { deferAiSummary: true });
        if (ok) {
            const latestItem = _rdReadData().items.find(x => x.id === entry.id);
            entry.status = 'done';
            entry.pct = 100;
            entry.chars = latestItem ? String(latestItem.transcript || '').length : entry.chars;
            doneCnt++;
        } else {
            entry.status = 'error';
            entry.msg = radarState.lastExtractError || '转写失败，可点击重试或手动贴文稿';
        }
        _renderBatchQueueDock();
    }
    radarState.batchRunning = false;
    radarState.batchCancel = false;
    renderRadarAll();
    _renderBatchQueueDock();
    _rdToast(`批量提取结束：成功 ${doneCnt} / ${radarState.batchQueue.length} 条`, doneCnt > 0 ? 'success' : 'warn');
}

async function retryFailedBatchItems() {
    if (radarState.batchRunning) return;
    const failedIds = (radarState.batchQueue || []).filter(q => q.status === 'error').map(q => q.id);
    if (failedIds.length === 0) return;
    radarState.selectedIds = new Set(failedIds);
    await runBatchExtractSelected();
}

function selectRadarCreator(cid) {
    const data = _rdReadData();
    const target = data.creators.find(c => c.id === cid);
    if (target && target.platform === 'local') {
        radarState.mode = 'local';
        radarState.creatorId = cid;
    } else {
        radarState.mode = 'online';
        radarState.creatorId = (radarState.creatorId === cid) ? '' : cid;
    }
    renderRadarAll();
}

function openLocalCourseModal() {
    document.getElementById('rd-lc-path').value = '';
    document.getElementById('rd-lc-name').value = '';
    document.getElementById('rd-lc-subject').value = '行测';
    document.getElementById('rd-local-course-modal').style.display = 'flex';
}

function closeLocalCourseModal() {
    document.getElementById('rd-local-course-modal').style.display = 'none';
}

function autoFillLocalCourseName(rawPath) {
    const p = String(rawPath || '').trim().replace(/^["']|["']$/g, '').replace(/[\\/]+$/, '');
    const parts = p.split(/[\\/]/).filter(Boolean);
    const nameEl = document.getElementById('rd-lc-name');
    if (parts.length > 0 && nameEl && !nameEl.dataset.manual) {
        nameEl.value = parts[parts.length - 1].replace(/^【\d+】/, '').trim();
    }
}

async function _applyLocalCourseScanResult(creatorId, courseName, subject, scanRes) {
    const now = Date.now();
    const lessons = Array.isArray(scanRes.lessons) ? scanRes.lessons : [];
    const handouts = Array.isArray(scanRes.handouts) ? scanRes.handouts : [];
    _rdSaveRadarPatch(r => {
        const prevCreator = r.creators.find(c => c.id === creatorId);
        const nextCreator = {
            ...(prevCreator || {}),
            id: creatorId,
            name: courseName || scanRes.folderName || '本地体系课',
            platform: 'local',
            subject: subject || '行测',
            homeUrl: '',
            localRoot: scanRes.rootPath,
            handouts,
            bio: `本地目录：${scanRes.rootPath}`,
            createdAt: prevCreator ? prevCreator.createdAt : now,
            updatedAt: now
        };
        const cIdx = r.creators.findIndex(c => c.id === creatorId);
        if (cIdx >= 0) r.creators[cIdx] = nextCreator;
        else r.creators.unshift(nextCreator);
        delete r.deletedCreatorIds[creatorId];

        const prevMap = {};
        r.items.filter(it => it.creatorId === creatorId).forEach(it => { prevMap[it.localPath || it.id] = it; });
        const others = r.items.filter(it => it.creatorId !== creatorId);
        const mapped = lessons.map((ls, idx) => {
            const old = prevMap[ls.localPath] || prevMap[ls.id];
            return {
                ...(old || {}),
                id: (old && old.id) || ls.id,
                platform: 'local',
                creatorId,
                creatorName: nextCreator.name,
                subject: nextCreator.subject,
                title: ls.title,
                url: ls.localPath,
                localPath: ls.localPath,
                relPath: ls.relPath,
                section: ls.section,
                chapter: ls.chapter,
                sizeMB: ls.sizeMB,
                orderIdx: idx,
                transcript: (old && old.transcript) || '',
                timedParas: (old && old.timedParas) || null,
                hasFullTranscript: Boolean(old && old.hasFullTranscript),
                summary: (old && old.summary) || [],
                takeaways: (old && old.takeaways) || '',
                read: Boolean(old && old.read),
                lastPosSec: Number((old && old.lastPosSec) || 0),
                inDistillPool: Boolean(old && old.inDistillPool),
                publishedAt: ls.publishedAt || now,
                createdAt: (old && old.createdAt) || now,
                updatedAt: now
            };
        });
        r.items = [...mapped, ...others];
        return r;
    });
}

async function mountLocalCourseFromModal() {
    const rawPath = (document.getElementById('rd-lc-path')?.value || '').trim();
    const courseName = (document.getElementById('rd-lc-name')?.value || '').trim();
    const subject = (document.getElementById('rd-lc-subject')?.value || '行测').trim();
    if (!rawPath) {
        _rdToast('请粘贴本地课程文件夹路径', 'warn');
        return;
    }
    const data = _rdReadData();
    if (!radarState.companionOnline) {
        const ok = await checkCompanionHealth(false);
        if (!ok) {
            _rdToast('扫描本地课程需要启动本机伴侣，请先点左侧「一键启动」', 'warn');
            return;
        }
    }
    const btn = document.getElementById('rd-btn-mount-local');
    if (btn) { btn.disabled = true; btn.textContent = '扫描目录中...'; }
    try {
        const res = await GKTStore.fetchWithTimeout(`${data.companionUrl}/api/local_course/scan`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ rootPath: rawPath, courseName, subject })
        }, 25000);
        const scanRes = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(scanRes.detail || `HTTP ${res.status}`);
        const creatorId = 'rd_local_' + Date.now();
        await _applyLocalCourseScanResult(creatorId, courseName || scanRes.folderName, subject, scanRes);
        closeLocalCourseModal();
        radarState.mode = 'local';
        radarState.creatorId = creatorId;
        radarState.localView = 'mindmap';
        renderRadarAll();
        _rdToast(`已挂载「${courseName || scanRes.folderName}」：${scanRes.totalLessons} 节视频 + ${scanRes.totalHandouts} 份讲义！`, 'success');
    } catch (e) {
        _rdToast(e.message || '挂载失败', 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = '扫描并生成导图'; }
    }
}

async function rescanLocalCourse(creatorId) {
    const data = _rdReadData();
    const creator = data.creators.find(c => c.id === creatorId && c.platform === 'local');
    if (!creator || !creator.localRoot) return;
    const btn = document.getElementById('rd-btn-rescan-local');
    if (btn) { btn.disabled = true; btn.textContent = '扫描中...'; }
    try {
        const res = await GKTStore.fetchWithTimeout(`${data.companionUrl}/api/local_course/scan`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ rootPath: creator.localRoot, courseName: creator.name, subject: creator.subject })
        }, 25000);
        const scanRes = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(scanRes.detail || `HTTP ${res.status}`);
        await _applyLocalCourseScanResult(creator.id, creator.name, creator.subject, scanRes);
        renderRadarAll();
        _rdToast(`目录已更新：共 ${scanRes.totalLessons} 节视频 + ${scanRes.totalHandouts} 份讲义`, 'success');
    } catch (e) {
        _rdToast(e.message || '重新扫描失败', 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = '重新扫描'; }
    }
}

function markRadarItemRead(itemId, silent = false) {
    _rdSaveRadarPatch(r => {
        r.items = r.items.map(it => it.id === itemId ? { ...it, read: true, updatedAt: Date.now() } : it);
        return r;
    });
    if (!silent) renderRadarAll();
    else {
        const data = _rdReadData();
        renderRadarSidebar(data);
    }
}

function markVisibleRadarRead() {
    const data = _rdReadData();
    const ids = new Set(_getFilteredRadarItems(data).filter(it => !it.read).map(it => it.id));
    if (ids.size === 0) {
        _rdToast('当前列表没有未读项', 'info');
        return;
    }
    _rdSaveRadarPatch(r => {
        r.items = r.items.map(it => ids.has(it.id) ? { ...it, read: true, updatedAt: Date.now() } : it);
        return r;
    });
    renderRadarAll();
    _rdToast(`已将 ${ids.size} 条标为已读`, 'success');
}

function toggleRadarDistillPool(itemId) {
    let nextState = false;
    _rdSaveRadarPatch(r => {
        r.items = r.items.map(it => {
            if (it.id !== itemId) return it;
            nextState = !it.inDistillPool;
            return { ...it, inDistillPool: nextState, updatedAt: Date.now() };
        });
        return r;
    });
    renderRadarAll();
    _rdToast(nextState ? '已加入博主蒸馏池' : '已移出蒸馏池', 'info');
}

function deleteRadarItem(itemId) {
    if (!confirm('确定删除这条视频内容吗？')) return;
    _rdSaveRadarPatch(r => {
        r.items = r.items.filter(it => it.id !== itemId);
        r.deletedItemIds[itemId] = Date.now();
        return r;
    });
    renderRadarAll();
    _rdToast('已删除', 'info');
}

// =========================================================================
// 3. 博主订阅管理
// =========================================================================
function openCreatorModal(editId = '') {
    const data = _rdReadData();
    const existing = editId ? data.creators.find(c => c.id === editId) : null;
    document.getElementById('rd-creator-modal-title').textContent = existing ? '编辑订阅博主' : '订阅博主主页';
    document.getElementById('rd-c-id').value = existing ? existing.id : '';
    document.getElementById('rd-c-platform').value = existing ? (existing.platform || 'douyin') : 'douyin';
    document.getElementById('rd-c-subject').value = existing ? (existing.subject || '面试') : (radarState.subject || '面试');
    document.getElementById('rd-c-name').value = existing ? (existing.name || '') : '';
    document.getElementById('rd-c-url').value = existing ? (existing.homeUrl || '') : '';
    const avEl = document.getElementById('rd-c-avatar');
    if (avEl) avEl.value = existing ? (existing.avatar || '') : '';
    document.getElementById('rd-c-bio').value = existing ? (existing.bio || '') : '';
    document.getElementById('rd-creator-modal').style.display = 'flex';
}

function closeCreatorModal() {
    document.getElementById('rd-creator-modal').style.display = 'none';
}

async function fetchCreatorProfileIntoModal() {
    const rawUrl = (document.getElementById('rd-c-url')?.value || '').trim();
    const platSel = document.getElementById('rd-c-platform')?.value || 'douyin';
    if (!rawUrl) {
        _rdToast('请先填写主页链接', 'warn');
        return;
    }
    if (!radarState.companionOnline) {
        const ok = await checkCompanionHealth(false);
        if (!ok) {
            _rdToast('需要本地抓取伴侣在线才能自动获取头像与简介', 'warn');
            return;
        }
    }
    const btn = document.getElementById('rd-btn-fetch-profile');
    if (btn) { btn.disabled = true; btn.textContent = '读取中...'; }
    try {
        const data = _rdReadData();
        const norm = normalizeSocialUrl(rawUrl);
        const res = await GKTStore.fetchWithTimeout(`${data.companionUrl}/api/creator/profile`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ homeUrl: norm.url || rawUrl, platform: norm.platform || platSel })
        }, 20000);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const prof = await res.json();
        const nameEl = document.getElementById('rd-c-name');
        const avEl = document.getElementById('rd-c-avatar');
        const bioEl = document.getElementById('rd-c-bio');
        if (prof.name && nameEl && !nameEl.value.trim()) nameEl.value = prof.name;
        if (prof.avatar && avEl) avEl.value = prof.avatar;
        if (prof.bio && bioEl) bioEl.value = prof.bio;
        if (prof.avatar || prof.bio) {
            _rdToast('已自动读取官方头像与简介', 'success');
        } else {
            _rdToast('未能从该链接解析出头像或简介，请检查链接或手动填写', 'warn');
        }
    } catch (e) {
        _rdToast(`读取头像与简介失败：${e.message || e}`, 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = '自动读取头像与简介'; }
    }
}

async function _rdBackfillCreatorProfile(creatorId) {
    if (!radarState.companionOnline) return;
    const data = _rdReadData();
    const c = data.creators.find(x => x.id === creatorId);
    if (!c || !c.homeUrl || (c.avatar && c.bio)) return;
    try {
        const res = await GKTStore.fetchWithTimeout(`${data.companionUrl}/api/creator/profile`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ homeUrl: c.homeUrl, platform: c.platform })
        }, 18000);
        if (!res.ok) return;
        const prof = await res.json();
        if (!prof || (!prof.avatar && !prof.bio)) return;
        _rdSaveRadarPatch(r => {
            const idx = r.creators.findIndex(x => x.id === creatorId);
            if (idx >= 0) {
                r.creators[idx] = {
                    ...r.creators[idx],
                    avatar: r.creators[idx].avatar || prof.avatar || '',
                    bio: r.creators[idx].bio || prof.bio || '',
                    updatedAt: Date.now()
                };
            }
            return r;
        });
        renderRadarAll();
    } catch (e) {}
}

function saveCreatorFromModal() {
    const id = document.getElementById('rd-c-id').value.trim() || ('radar_creator_' + Date.now());
    const platform = document.getElementById('rd-c-platform').value || 'douyin';
    const subject = document.getElementById('rd-c-subject').value || '面试';
    const name = document.getElementById('rd-c-name').value.trim();
    const rawUrl = document.getElementById('rd-c-url').value.trim();
    const avatarInput = (document.getElementById('rd-c-avatar')?.value || '').trim();
    const bio = document.getElementById('rd-c-bio').value.trim();

    if (!name) {
        _rdToast('请填写博主名称', 'warn');
        return;
    }
    const norm = rawUrl ? normalizeSocialUrl(rawUrl) : { url: '', platform };
    const finalPlat = rawUrl ? norm.platform : platform;
    const now = Date.now();

    _rdSaveRadarPatch(r => {
        const idx = r.creators.findIndex(c => c.id === id);
        const prev = idx >= 0 ? r.creators[idx] : null;
        const rec = {
            ...(prev || {}),
            id,
            name,
            platform: finalPlat,
            subject,
            homeUrl: norm.url || rawUrl,
            avatar: avatarInput,
            bio,
            createdAt: prev ? (prev.createdAt || now) : now,
            updatedAt: now
        };
        if (idx >= 0) r.creators[idx] = rec;
        else r.creators.unshift(rec);
        delete r.deletedCreatorIds[id];
        return r;
    });

    closeCreatorModal();
    radarState.creatorId = id;
    renderRadarAll();
    _rdToast(`已保存「${name}」`, 'success');
    if ((norm.url || rawUrl) && (!avatarInput || !bio)) {
        _rdBackfillCreatorProfile(id);
    }
}

function deleteRadarCreator(cid) {
    const data = _rdReadData();
    const c = data.creators.find(x => x.id === cid);
    if (!c) return;
    if (!confirm(`确定取消订阅「${c.name}」吗？（已提取的视频内容会保留，仅解除归属）`)) return;
    _rdSaveRadarPatch(r => {
        r.creators = r.creators.filter(x => x.id !== cid);
        r.items = r.items.map(it => it.creatorId === cid ? { ...it, creatorId: '', updatedAt: Date.now() } : it);
        r.deletedCreatorIds[cid] = Date.now();
        return r;
    });
    if (radarState.creatorId === cid) radarState.creatorId = '';
    renderRadarAll();
    _rdToast(`已取消订阅「${c.name}」`, 'info');
}

// =========================================================================
// 4. 本地伴侣通信（提取单条视频 + 检查博主更新）
// =========================================================================
async function checkCompanionHealth(showFeedback = false) {
    const data = _rdReadData();
    const dot = document.getElementById('rd-companion-dot');
    const txt = document.getElementById('rd-companion-status');
    const launchBtn = document.getElementById('rd-btn-launch-companion');
    try {
        const res = await GKTStore.fetchWithTimeout(`${data.companionUrl}/api/health`, { method: 'GET' }, 3500);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const info = await res.json();
        radarState.companionOnline = true;
        radarState.companionInfo = info;
        if (dot) dot.className = 'rd-status-dot is-online';
        if (txt) {
            const asrLabel = info.asr ? ` · ASR: ${info.asr}` : '';
            txt.textContent = `已连接本机伴侣${asrLabel}`;
        }
        if (launchBtn) {
            launchBtn.textContent = '重启伴侣';
            launchBtn.classList.remove('is-primary');
        }
        if (showFeedback) _rdToast('本机抓取伴侣已连接！', 'success');
        if (!_rdDiskSyncedOnce) _rdSyncWithCompanionDisk();
        return true;
    } catch (e) {
        radarState.companionOnline = false;
        radarState.companionInfo = null;
        if (dot) dot.className = 'rd-status-dot';
        if (txt) txt.textContent = '未连接本机伴侣（点下方一键启动）';
        if (launchBtn) {
            launchBtn.textContent = '一键启动';
            launchBtn.classList.add('is-primary');
        }
        if (showFeedback) _rdToast('未检测到本机伴侣，可点「一键启动」直接拉起', 'warn');
        return false;
    }
}

async function launchOrRestartCompanion() {
    const data = _rdReadData();
    const btn = document.getElementById('rd-btn-launch-companion');
    if (btn) { btn.disabled = true; btn.textContent = radarState.companionOnline ? '重启中...' : '启动中...'; }

    let usedApiRestart = false;
    if (radarState.companionOnline) {
        try {
            const res = await GKTStore.fetchWithTimeout(`${data.companionUrl}/api/restart`, { method: 'POST' }, 3000);
            if (res.ok) usedApiRestart = true;
        } catch (e) {}
    }

    if (!usedApiRestart) {
        // 通过本机注册的 gkt-companion:// 自定义协议直接唤起 companion/start.bat
        const a = document.createElement('a');
        a.href = 'gkt-companion://start';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => a.remove(), 500);
        _rdToast(radarState.companionOnline ? '正在通过本机协议重启伴侣...' : '正在唤起本机伴侣（首次弹出浏览器确认框请勾选「始终允许」）...', 'info');
    } else {
        _rdToast('正在原地重启本机伴侣，请稍候 2 秒...', 'info');
    }

    // 轮询等待伴侣就绪（最多 15 秒）
    const startTs = Date.now();
    await new Promise(r => setTimeout(r, usedApiRestart ? 1800 : 1200));
    let ok = false;
    while (Date.now() - startTs < 15000) {
        ok = await checkCompanionHealth(false);
        if (ok) break;
        await new Promise(r => setTimeout(r, 1000));
    }
    if (btn) btn.disabled = false;
    if (ok) {
        _rdToast('本机伴侣已就绪！', 'success');
        if (radarState.theaterItemId) _renderRadarTheater(true);
    } else {
        _rdToast('暂未检测到连接，请确认浏览器弹窗已点「允许」，或手动运行一次 companion/register_protocol.bat', 'warn');
    }
}

async function openDouyinLoginWindow() {
    const data = _rdReadData();
    if (!radarState.companionOnline) {
        const ok = await checkCompanionHealth(false);
        if (!ok) {
            _rdToast('请先点「一键启动」拉起本机伴侣，再点「登录抖音」', 'warn');
            return;
        }
    }
    try {
        const res = await GKTStore.fetchWithTimeout(`${data.companionUrl}/api/douyin/login`, { method: 'POST' }, 8000);
        const info = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(info.detail || `HTTP ${res.status}`);
        _rdToast(info.message || '已弹出 Edge 登录窗口，扫码登录抖音后直接关闭窗口即可', 'success');
    } catch (e) {
        _rdToast(e.message || '打开登录窗口失败（请先点「重启伴侣」加载新功能）', 'error');
    }
}

function openCompanionModal() {
    const data = _rdReadData();
    const cookies = _rdReadLocalCookies();
    document.getElementById('rd-comp-url').value = data.companionUrl || 'http://127.0.0.1:8787';
    document.getElementById('rd-comp-dy-cookie').value = cookies.douyin;
    document.getElementById('rd-comp-bili-cookie').value = cookies.bilibili;
    document.getElementById('rd-companion-modal').style.display = 'flex';
}

function closeCompanionModal() {
    document.getElementById('rd-companion-modal').style.display = 'none';
}

async function saveCompanionConfig() {
    const url = (document.getElementById('rd-comp-url').value || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
    const dy = document.getElementById('rd-comp-dy-cookie').value.trim();
    const bili = document.getElementById('rd-comp-bili-cookie').value.trim();
    _rdSaveLocalCookies(dy, bili);
    _rdSaveRadarPatch(r => ({ ...r, companionUrl: url }));
    closeCompanionModal();
    await checkCompanionHealth(true);
}

function _setExtractProgress(msg) {
    const el = document.getElementById('rd-extract-progress');
    if (!el) return;
    if (!msg) {
        el.style.display = 'none';
        el.textContent = '';
    } else {
        el.style.display = 'block';
        el.textContent = msg;
    }
}

async function _summarizeWithLocalAiIfConfigured(title, transcript) {
    const cfg = GKTStore.readLocalAiConfig();
    if (!cfg.enabled || !cfg.baseUrl || !cfg.apiKey || !cfg.modelName || !transcript) return null;
    const raw = await GKTStore.callLocalAiChat([
        { role: 'system', content: RADAR_SUMMARIZE_PROMPT },
        { role: 'user', content: `原标题：${title || '（无）'}\n\n口播文稿：\n${String(transcript).slice(0, 12000)}` }
    ], { temperature: 0.3, maxTokens: 1600, timeoutMs: 45000 });
    return GKTUI.extractJsonFromAiText(raw);
}

async function handleQuickExtractUrl() {
    const inputEl = document.getElementById('rd-quick-url');
    const rawVal = (inputEl ? inputEl.value : '').trim();
    if (!rawVal) {
        _rdToast('请先粘贴抖音或 B站 视频链接', 'warn');
        return;
    }
    const { url, platform } = normalizeSocialUrl(rawVal);
    const subject = (document.getElementById('rd-quick-subject') || {}).value || '面试';
    const chosenCreatorId = (document.getElementById('rd-quick-creator') || {}).value || '';

    // 若本机伴侣未连接，先轻量探测一次；仍未连接则无缝打开手动录入弹窗并预填链接
    if (!radarState.companionOnline) {
        const ok = await checkCompanionHealth(false);
        if (!ok) {
            openManualItemModal('', { url, platform, subject, creatorId: chosenCreatorId });
            _rdToast('本机伴侣未启动，已为你预填链接，可直接粘贴文稿或启动 companion/start.bat', 'info');
            return;
        }
    }

    const btn = document.getElementById('rd-btn-extract');
    if (btn) btn.disabled = true;
    _setExtractProgress(`正在通过本机伴侣抓取${platform === 'bilibili' ? 'B站' : '抖音'}视频并转写口播文稿（首次加载语音模型约需 10~30 秒）...`);

    try {
        const data = _rdReadData();
        const cookies = _rdReadLocalCookies();
        const res = await GKTStore.fetchWithTimeout(`${data.companionUrl}/api/extract`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                url,
                platform,
                cookie: platform === 'bilibili' ? cookies.bilibili : cookies.douyin
            })
        }, 300000);
        if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            throw new Error(`抓取失败 (HTTP ${res.status})${errTxt ? '：' + errTxt.slice(0, 160) : ''}`);
        }
        const extracted = await res.json();
        let title = extracted.title || '未命名视频';
        const transcript = String(extracted.transcript || extracted.description || '').trim();
        let summary = [];
        let takeaways = '';

        // 自动匹配已订阅博主
        let finalCreatorId = chosenCreatorId;
        const authorName = String(extracted.author || '').trim();
        if (!finalCreatorId && authorName) {
            const hit = data.creators.find(c => c.name === authorName || (extracted.authorUrl && c.homeUrl && c.homeUrl.includes(extracted.authorUrl)));
            if (hit) finalCreatorId = hit.id;
        }

        // 暂不自动调用 AI 总结；转写完成后直接保存文稿，需要时可在影院页手动点「AI 提炼」

        const now = Date.now();
        const item = {
            id: 'rd_item_' + now,
            platform: extracted.platform || platform,
            url: extracted.url || url,
            title,
            subject,
            creatorId: finalCreatorId,
            creatorName: authorName,
            cover: extracted.cover || '',
            likes: Number(extracted.likes || 0),
            transcript,
            hasFullTranscript: transcript.length > title.length + 12,
            summary,
            takeaways,
            read: false,
            inDistillPool: !!finalCreatorId,
            publishedAt: extracted.publishedAt || now,
            createdAt: now,
            updatedAt: now
        };

        _rdSaveRadarPatch(r => {
            r.items.unshift(item);
            return r;
        });

        if (inputEl) inputEl.value = '';
        renderRadarAll();
        _rdToast(`已提取「${title.slice(0, 22)}」`, 'success');
    } catch (e) {
        _rdToast(e.message || '提取失败，可改用手动录入', 'error');
    } finally {
        if (btn) btn.disabled = false;
        _setExtractProgress('');
    }
}

async function checkCreatorUpdates(creatorId) {
    const data = _rdReadData();
    const creator = data.creators.find(c => c.id === creatorId);
    if (!creator) return;
    if (!creator.homeUrl) {
        _rdToast('请先在「编辑」中填写该博主的主页链接', 'warn');
        return;
    }
    if (!radarState.companionOnline) {
        const ok = await checkCompanionHealth(false);
        if (!ok) {
            openCompanionModal();
            _rdToast('自动追更需要启动本机伴侣服务（companion/start.bat）', 'warn');
            return;
        }
    }

    const btn = document.getElementById('rd-btn-sync-creator');
    if (btn) { btn.disabled = true; btn.textContent = '检查中...'; }

    try {
        const cookies = _rdReadLocalCookies();
        const res = await GKTStore.fetchWithTimeout(`${data.companionUrl}/api/creator/feed`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                homeUrl: creator.homeUrl,
                platform: creator.platform,
                limit: radarState.feedLimit || 20,
                cookie: creator.platform === 'bilibili' ? cookies.bilibili : cookies.douyin
            })
        }, 90000);
        if (!res.ok) {
            let errDetail = '';
            try {
                const j = await res.json();
                errDetail = j && j.detail ? j.detail : '';
            } catch (e) {
                errDetail = await res.text().catch(() => '');
            }
            throw new Error(errDetail || `拉取主页失败 (HTTP ${res.status})`);
        }
        const payload = await res.json();
        const prof = (payload && payload.profile && typeof payload.profile === 'object') ? payload.profile : null;
        if (prof && (prof.avatar || prof.bio)) {
            const needProfileSync = (!creator.avatar && prof.avatar) || (!creator.bio && prof.bio);
            if (needProfileSync) {
                _rdSaveRadarPatch(r => {
                    const idx = r.creators.findIndex(c => c.id === creator.id);
                    if (idx >= 0) {
                        r.creators[idx] = {
                            ...r.creators[idx],
                            avatar: r.creators[idx].avatar || prof.avatar || '',
                            bio: r.creators[idx].bio || prof.bio || '',
                            updatedAt: Date.now()
                        };
                    }
                    return r;
                });
            }
        }
        const feed = Array.isArray(payload.items) ? payload.items : [];
        const existingUrls = new Set(data.items.map(it => String(it.url || '').split('?')[0]));
        const fresh = feed.filter(f => f && f.url && !existingUrls.has(String(f.url).split('?')[0]));

        if (fresh.length === 0) {
            renderRadarAll();
            _rdToast(`「${creator.name}」暂无新发布视频（已检查 ${feed.length} 条）`, 'info');
            return;
        }

        const now = Date.now();
        const newRecords = fresh.map((f, idx) => ({
            id: `rd_item_${now}_${idx}`,
            platform: creator.platform,
            contentType: f.contentType || '',
            issue: f.issue || '',
            url: f.url,
            title: f.title || '新发布视频',
            cover: f.cover || '',
            subject: creator.subject || '面试',
            creatorId: creator.id,
            creatorName: creator.name,
            transcript: f.transcript || '',
            hasFullTranscript: Boolean(f.transcript && String(f.transcript).length > 30),
            likes: Number(f.likes || 0),
            durationSec: Number(f.durationSec || 0),
            summary: [],
            takeaways: '',
            read: false,
            inDistillPool: false,
            publishedAt: f.publishedAt || (now - idx * 1000),
            createdAt: now - idx * 1000,
            updatedAt: now
        }));

        _rdSaveRadarPatch(r => {
            r.items = [...newRecords, ...r.items];
            return r;
        });
        renderRadarAll();
        _rdToast(`发现 ${newRecords.length} 条新视频，已加入追更流！`, 'success');
    } catch (e) {
        _rdToast(e.message || '检查更新失败', 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = '拉取目录'; }
    }
}

// =========================================================================
// 5. 手动录入 / 编辑视频情报 + AI 速览提炼
// =========================================================================
function openManualItemModal(editId = '', prefill = null) {
    const data = _rdReadData();
    const existing = editId ? data.items.find(it => it.id === editId) : null;
    const creatorSel = document.getElementById('rd-i-creator');
    if (creatorSel) {
        creatorSel.innerHTML = `<option value="">未归属博主</option>` + data.creators.map(c =>
            `<option value="${_rdEsc(c.id)}">${_rdEsc(c.name)}</option>`
        ).join('');
    }

    document.getElementById('rd-item-modal-title').textContent = existing ? '编辑视频内容' : '手动录入视频内容';
    document.getElementById('rd-i-id').value = existing ? existing.id : '';
    document.getElementById('rd-i-url').value = existing ? (existing.url || '') : ((prefill && prefill.url) || '');
    document.getElementById('rd-i-platform').value = existing ? (existing.platform || 'douyin') : ((prefill && prefill.platform) || 'douyin');
    document.getElementById('rd-i-subject').value = existing ? (existing.subject || '面试') : ((prefill && prefill.subject) || radarState.subject || '面试');
    document.getElementById('rd-i-creator').value = existing ? (existing.creatorId || '') : ((prefill && prefill.creatorId) || radarState.creatorId || '');
    document.getElementById('rd-i-title').value = existing ? (existing.title || '') : '';
    document.getElementById('rd-i-transcript').value = existing ? (existing.transcript || '') : '';
    document.getElementById('rd-i-summary').value = existing
        ? (Array.isArray(existing.summary) ? existing.summary.join('\n') : String(existing.summary || ''))
        : '';
    document.getElementById('rd-i-takeaways').value = existing ? (existing.takeaways || '') : '';
    document.getElementById('rd-item-modal').style.display = 'flex';
}

function closeItemModal() {
    document.getElementById('rd-item-modal').style.display = 'none';
}

function autoDetectModalPlatform(val) {
    const { platform } = normalizeSocialUrl(val);
    const sel = document.getElementById('rd-i-platform');
    if (sel && /bilibili|b23\.tv|^BV|douyin/i.test(val)) {
        sel.value = platform;
    }
}

function copyRadarSummarizePrompt() {
    const title = document.getElementById('rd-i-title').value.trim();
    const transcript = document.getElementById('rd-i-transcript').value.trim();
    if (!transcript) {
        _rdToast('请先粘贴视频口播文稿或笔记', 'warn');
        return;
    }
    const pkg = `${RADAR_SUMMARIZE_PROMPT}\n\n原标题：${title || '（无）'}\n\n口播文稿：\n${transcript}`;
    GKTUI.copyText(pkg);
    _rdToast('已复制提炼 Prompt + 文稿，可粘贴给外部 AI', 'success');
}

async function aiSummarizeModalTranscript() {
    const titleEl = document.getElementById('rd-i-title');
    const transcript = document.getElementById('rd-i-transcript').value.trim();
    if (!transcript) {
        _rdToast('请先填入视频口播文稿', 'warn');
        return;
    }
    const btn = document.getElementById('rd-btn-ai-sum');
    if (btn) { btn.disabled = true; btn.textContent = 'AI 提炼中...'; }
    try {
        const res = await _summarizeWithLocalAiIfConfigured(titleEl.value.trim(), transcript);
        if (!res) {
            _rdToast('尚未配置本地 API，请前往「个人中心 → 偏好与 AI」配置，或点左侧「复制提炼 Prompt」', 'warn');
            return;
        }
        if (!titleEl.value.trim() && res.title) titleEl.value = res.title;
        if (Array.isArray(res.summary)) {
            document.getElementById('rd-i-summary').value = res.summary.join('\n');
        }
        if (res.takeaways) {
            document.getElementById('rd-i-takeaways').value = String(res.takeaways);
        }
        _rdToast('AI 速览与要点已填充！', 'success');
    } catch (e) {
        _rdToast(e.message || 'AI 提炼失败', 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'AI 生成速览与要点'; }
    }
}

function saveItemFromModal() {
    const id = document.getElementById('rd-i-id').value.trim() || ('rd_item_' + Date.now());
    const rawUrl = document.getElementById('rd-i-url').value.trim();
    const norm = rawUrl ? normalizeSocialUrl(rawUrl) : { url: '', platform: 'douyin' };
    const platform = document.getElementById('rd-i-platform').value || norm.platform;
    const subject = document.getElementById('rd-i-subject').value || '面试';
    const creatorId = document.getElementById('rd-i-creator').value || '';
    const title = document.getElementById('rd-i-title').value.trim() || '未命名视频';
    const transcript = document.getElementById('rd-i-transcript').value.trim();
    const summary = document.getElementById('rd-i-summary').value.split('\n').map(s => s.trim()).filter(Boolean);
    const takeaways = document.getElementById('rd-i-takeaways').value.trim();

    const data = _rdReadData();
    const cObj = data.creators.find(c => c.id === creatorId);
    const now = Date.now();

    _rdSaveRadarPatch(r => {
        const idx = r.items.findIndex(it => it.id === id);
        const prev = idx >= 0 ? r.items[idx] : null;
        const rec = {
            ...(prev || {}),
            id,
            url: norm.url || rawUrl,
            platform,
            subject,
            creatorId,
            creatorName: cObj ? cObj.name : (prev ? prev.creatorName : ''),
            title,
            transcript,
            hasFullTranscript: transcript.length > title.length + 12,
            summary,
            takeaways,
            read: prev ? prev.read : false,
            inDistillPool: prev ? prev.inDistillPool : !!creatorId,
            publishedAt: prev ? (prev.publishedAt || now) : now,
            createdAt: prev ? (prev.createdAt || now) : now,
            updatedAt: now
        };
        if (idx >= 0) r.items[idx] = rec;
        else r.items.unshift(rec);
        delete r.deletedItemIds[id];
        return r;
    });

    closeItemModal();
    renderRadarAll();
    if (radarState.theaterItemId === id) _renderRadarTheater(false);
    _rdToast('已保存到广场', 'success');
}

// =========================================================================
// 5b. 批量导入链接 / 抖音主页 DOM 目录导出（绕开抖音 403 签名风控）
// =========================================================================
const DOUYIN_DOM_EXTRACT_SNIPPET = `(()=>{const root=document.querySelector('[data-e2e="user-post-list"]')||Array.from(document.querySelectorAll('ul')).sort((a,b)=>b.querySelectorAll('a[href*="/video/"]').length-a.querySelectorAll('a[href*="/video/"]').length)[0]||document;const seen=new Set(),out=[];root.querySelectorAll('a[href*="/video/"]').forEach(a=>{const m=(a.getAttribute('href')||'').match(/\\/video\\/(\\d{10,25})/);if(!m||seen.has(m[1]))return;const card=a.closest('li')||a.parentElement||a;const rawText=(card.innerText||'');if(/广告|赞助|直播中/.test(rawText))return;const imgs=Array.from(card.querySelectorAll('img')).sort((x,y)=>(y.naturalWidth||y.width||0)-(x.naturalWidth||x.width||0));const img=imgs[0];const cover=img?(img.currentSrc||img.src||img.getAttribute('data-src')||''):'';const lines=rawText.split('\\n').map(s=>s.trim()).filter(Boolean);let likes=0,title='';for(const l of lines){const lm=l.match(/^(\\d+(?:\\.\\d+)?)\\s*([万wW])?$/);if(lm&&!likes){likes=Math.round(parseFloat(lm[1])*(lm[2]?10000:1));continue;}if(!/^\\d{1,2}:\\d{2}$/.test(l)&&l!=='置顶'&&l.length>title.length)title=l;}if(!cover&&likes===0)return;seen.add(m[1]);out.push({platform:'douyin',url:'https://www.douyin.com/video/'+m[1],title:title||('抖音视频 '+m[1]),likes,cover});});copy(JSON.stringify(out));console.log('已精准复制博主主页 '+out.length+' 条纯作品（已自动过滤广告与推荐杂项）到剪贴板！');})();`;

const BILIBILI_DOM_EXTRACT_SNIPPET = `(()=>{const seen=new Set(),out=[],nowY=new Date().getFullYear();const parseDate=t=>{if(!t)return 0;const s=t.trim();let m=s.match(/(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})/);if(m)return new Date(+m[1],+m[2]-1,+m[3]).getTime();m=s.match(/(\\d{1,2})月(\\d{1,2})日/);if(m)return new Date(nowY,+m[1]-1,+m[2]).getTime();m=s.match(/^(\\d{1,2})-(\\d{1,2})$/);if(m)return new Date(nowY,+m[1]-1,+m[2]).getTime();if(/昨天/.test(s))return Date.now()-86400000;if(/小时前|分钟前|刚刚/.test(s))return Date.now();return 0;};document.querySelectorAll('a[href*="/video/BV"]').forEach(a=>{const m=(a.getAttribute('href')||'').match(/\\/video\\/(BV[0-9A-Za-z]{8,14})/);if(!m||seen.has(m[1]))return;seen.add(m[1]);const card=a.closest('.bili-video-card,.small-item,.upload-video-card,li')||a.parentElement||a;const img=card.querySelector('img');let cover=img?(img.currentSrc||img.src||img.getAttribute('data-src')||''):'';if(cover.startsWith('//'))cover='https:'+cover;cover=cover.replace(/^http:\\/\\//,'https://');const tEl=card.querySelector('.bili-video-card__title a, .bili-video-card__title, a.title, .title');const rawT=(tEl?.getAttribute('title')||tEl?.innerText||a.getAttribute('title')||img?.getAttribute('alt')||'').trim();const title=(rawT&&rawT!=='新发布视频')?rawT:('B站视频 '+m[1]);const dateText=(card.querySelector('.bili-video-card__subtitle,.time')?.innerText||card.innerText||'');const publishedAt=parseDate(dateText);out.push({platform:'bilibili',url:'https://www.bilibili.com/video/'+m[1],title,likes:0,cover,publishedAt});});copy(JSON.stringify(out));console.log('已复制 '+out.length+' 条 B站投稿目录（含真实标题、横版封面与发布日期）到剪贴板！');})();`;

function copyBilibiliDomExtractor() {
    GKTUI.copyText(BILIBILI_DOM_EXTRACT_SNIPPET);
    _rdToast('已复制 B站空间提取脚本！切到 B站 UP 主投稿页 F12 控制台粘贴回车即可', 'success');
}

async function backfillCreatorCovers(creatorId) {
    const data = _rdReadData();
    const targets = data.items.filter(it => it.creatorId === creatorId && it.url && (!it.cover || !it.publishedAt || _rdIsPlaceholderTitle(it.title)));
    if (targets.length === 0) {
        _rdToast('所有视频都已有完整标题、封面图和发布日期', 'info');
        return;
    }
    if (!radarState.companionOnline) {
        const ok = await checkCompanionHealth(false);
        if (!ok) {
            openCompanionModal();
            _rdToast('补齐封面需要启动本机伴侣服务（companion/start.bat）', 'warn');
            return;
        }
    }
    const btn = document.getElementById('rd-btn-backfill-covers');
    let done = 0;
    let finished = 0;
    const cookies = _rdReadLocalCookies();
    const isDouyin = targets.some(t => (t.platform || 'douyin') === 'douyin');
    // 抖音分享页并发容易触发同 IP 频控，改为低并发 + 350ms 节流并边拉边存；B站轻量接口保持 3 路并发
    const CONCURRENCY = isDouyin ? 1 : 3;
    let cursor = 0;

    const saveOne = (id, meta) => {
        const now = Date.now();
        _rdSaveRadarPatch(r => {
            r.items = r.items.map(x => x.id === id ? {
                ...x,
                title: (_rdIsPlaceholderTitle(x.title) && meta.title) ? meta.title : (x.title || meta.title || '未命名视频'),
                cover: meta.cover || x.cover || '',
                likes: Number(meta.likes || x.likes || 0),
                publishedAt: Number(meta.publishedAt || x.publishedAt || 0),
                updatedAt: now
            } : x);
            return r;
        });
    };

    const worker = async () => {
        while (cursor < targets.length) {
            const it = targets[cursor++];
            try {
                const res = await GKTStore.fetchWithTimeout(`${data.companionUrl}/api/meta`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        url: it.url,
                        platform: it.platform || 'douyin',
                        cookie: it.platform === 'bilibili' ? cookies.bilibili : cookies.douyin
                    })
                }, 18000);
                if (res.ok) {
                    const meta = await res.json();
                    saveOne(it.id, meta);
                    done++;
                }
            } catch (e) {}
            finished++;
            if (btn) {
                btn.disabled = true;
                btn.textContent = `补齐中 ${finished}/${targets.length}（已成功 ${done}）`;
            }
            if (done > 0 && (finished % 3 === 0 || finished === targets.length)) {
                renderRadarFeed(_rdReadData());
            }
            if (isDouyin && cursor < targets.length) {
                await new Promise(r => setTimeout(r, 350));
            }
        }
    };

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, () => worker()));
    renderRadarAll();
    _rdToast(`补齐完成：${done} / ${targets.length} 条原视频封面与创作日期！`, done > 0 ? 'success' : 'warn');
}

function openBatchImportModal(presetCreatorId = '') {
    const data = _rdReadData();
    const cid = presetCreatorId || radarState.creatorId || '';
    const sel = document.getElementById('rd-bi-creator');
    if (sel) {
        sel.innerHTML = `<option value="">未归属博主</option>` + data.creators.map(c =>
            `<option value="${_rdEsc(c.id)}">${_rdEsc(c.name)}</option>`
        ).join('');
        if (cid) sel.value = cid;
    }
    const cObj = data.creators.find(c => c.id === cid);
    const subSel = document.getElementById('rd-bi-subject');
    if (subSel) subSel.value = (cObj && cObj.subject) || radarState.subject || '面试';
    const inp = document.getElementById('rd-bi-input');
    if (inp) inp.value = '';
    document.getElementById('rd-batch-import-modal').style.display = 'flex';
}

function closeBatchImportModal() {
    document.getElementById('rd-batch-import-modal').style.display = 'none';
}

function copyDouyinDomExtractor() {
    GKTUI.copyText(DOUYIN_DOM_EXTRACT_SNIPPET);
    _rdToast('已复制主页提取脚本！切到抖音博主主页 F12 控制台粘贴回车即可', 'success');
}

function importBatchRadarItems() {
    const raw = (document.getElementById('rd-bi-input').value || '').trim();
    if (!raw) {
        _rdToast('请先粘贴目录 JSON 或视频链接', 'warn');
        return;
    }
    const creatorId = document.getElementById('rd-bi-creator').value || '';
    const subject = document.getElementById('rd-bi-subject').value || '面试';
    const data = _rdReadData();
    const cObj = data.creators.find(c => c.id === creatorId);
    const existingUrls = new Set(data.items.map(it => String(it.url || '').split('?')[0]));

    let parsedEntries = [];
    if (raw.startsWith('[') || raw.startsWith('{')) {
        try {
            const j = JSON.parse(raw);
            const arr = Array.isArray(j) ? j : (Array.isArray(j.items) ? j.items : [j]);
            parsedEntries = arr.filter(x => x && x.url).map(x => {
                const norm = normalizeSocialUrl(x.url);
                return {
                    url: norm.url || x.url,
                    platform: x.platform || norm.platform,
                    title: String(x.title || '').trim() || '未命名视频',
                    cover: String(x.cover || '').trim(),
                    likes: Number(x.likes || 0),
                    durationSec: Number(x.durationSec || 0),
                    publishedAt: Number(x.publishedAt || 0),
                    sourceOrder: (x.sourceOrder !== undefined && x.sourceOrder !== null) ? Number(x.sourceOrder) : undefined
                };
            });
        } catch (e) {
            _rdToast('JSON 格式解析失败，请重新复制脚本输出', 'error');
            return;
        }
    } else {
        const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        lines.forEach(line => {
            const norm = normalizeSocialUrl(line);
            if (!norm.url || !/^https?:\/\//i.test(norm.url)) return;
            parsedEntries.push({
                url: norm.url,
                platform: norm.platform,
                title: line.replace(norm.url, '').trim() || '待提取视频',
                likes: 0,
                durationSec: 0
            });
        });
    }

    // 对已存在的视频自动补齐封面图和点赞数，新视频直接入库
    const updateByUrl = {};
    parsedEntries.forEach(e => {
        const key = String(e.url).split('?')[0];
        if (existingUrls.has(key)) updateByUrl[key] = e;
    });
    const fresh = parsedEntries.filter(e => !existingUrls.has(String(e.url).split('?')[0]));
    const updatedExistingCount = Object.values(updateByUrl).filter(e => e.cover || e.likes).length;

    if (fresh.length === 0 && updatedExistingCount === 0) {
        _rdToast('没有发现新的不重复视频链接', 'info');
        return;
    }

    const now = Date.now();
    const newRecords = fresh.map((f, idx) => ({
        id: `rd_item_${now}_${idx}`,
        platform: f.platform || 'douyin',
        url: f.url,
        title: f.title,
        cover: f.cover || '',
        subject,
        creatorId,
        creatorName: cObj ? cObj.name : '',
        transcript: '',
        hasFullTranscript: false,
        likes: f.likes || 0,
        durationSec: f.durationSec || 0,
        sourceOrder: f.sourceOrder !== undefined ? f.sourceOrder : idx,
        summary: [],
        takeaways: '',
        read: false,
        inDistillPool: false,
        publishedAt: Number(f.publishedAt || 0) || _rdInferDouyinTimestamp(f.url),
        createdAt: now - idx * 1000,
        updatedAt: now
    }));

    _rdSaveRadarPatch(r => {
        const patchedExisting = r.items.map(it => {
            const key = String(it.url || '').split('?')[0];
            const up = updateByUrl[key];
            if (!up) return it;
            return {
                ...it,
                cover: up.cover || it.cover || '',
                likes: up.likes || it.likes || 0,
                sourceOrder: up.sourceOrder !== undefined ? up.sourceOrder : it.sourceOrder,
                updatedAt: now
            };
        });
        r.items = [...newRecords, ...patchedExisting];
        return r;
    });

    closeBatchImportModal();
    renderRadarAll();
    if (fresh.length > 0 && updatedExistingCount > 0) {
        _rdToast(`已导入 ${fresh.length} 条新视频，并为 ${updatedExistingCount} 条补齐封面图！`, 'success');
    } else if (fresh.length > 0) {
        _rdToast(`已成功导入 ${fresh.length} 条目录！`, 'success');
    } else {
        _rdToast(`已为现有 ${updatedExistingCount} 条视频补齐封面图与点赞数！`, 'success');
    }
}

// =========================================================================
// 6. 博主知识蒸馏（沉淀为 master_skill 并同步至 studyHub + customTeachers）
// =========================================================================
function _buildDistillPromptForCreator(creator, poolItems, existingSkill) {
    const corpus = poolItems.map((it, idx) => {
        const sum = Array.isArray(it.summary) ? it.summary.join('；') : '';
        const txt = String(it.transcript || '').slice(0, 2600);
        return `### 第 ${idx + 1} 期：${it.title}\n- 核心速览：${sum || '无'}\n- 提炼要点：${it.takeaways || '无'}\n- 口播摘录：${txt || '无'}`;
    }).join('\n\n');

    const baseInstruction = `请你作为公考教研架构师，将【${creator.name}】（平台：${creator.platform === 'bilibili' ? 'B站' : '抖音'}，主攻：${creator.subject || '公考'}）的以下 ${poolItems.length} 期精选干货视频，蒸馏升级为一份可直接作为 AI System Prompt 使用的《博主方法论与风格总纲》（纯 Markdown，1500~2500 字）：

## 一、核心思维与反模板风格
- 概括该博主的底层视角、切入习惯、标志性表达与语言风格

## 二、分题型核心框架与解题步骤
- 去重整合他最常讲的题型分类、破题抓手与标准答题/解题动作

## 三、高频金句 / 秒杀口诀 / 亮点论据
- 浓缩可以直接在考场复用的话术、口诀与经典论证思路

## 四、常见踩坑与避雷红线
- 汇总他反复批评的低分模板、审题陷阱与扣分点

## 五、给 AI 扮演该博主答疑的执行规则
- 要求回答用户问题时，严格按上述框架与口吻先给破题切入点，再给完整示范，绝不讲空话套话。`;

    const prevBlock = existingSkill
        ? `\n\n【已有历史总纲（请在此基础上增量融合，不要丢失原有精华）】：\n${existingSkill}\n`
        : '';

    return `${baseInstruction}${prevBlock}\n\n【本次待蒸馏的视频干货池】：\n${corpus}`;
}

function openDistillModal(creatorId) {
    const data = _rdReadData();
    const creator = data.creators.find(c => c.id === creatorId);
    if (!creator) return;
    radarState.distillCreatorId = creatorId;

    const poolItems = data.items.filter(it => it.creatorId === creatorId && it.inDistillPool);
    const allItems = data.items.filter(it => it.creatorId === creatorId);
    const skill = _rdGetCreatorSkill(creatorId, data.studyHub);

    document.getElementById('rd-distill-title').textContent = `蒸馏「${creator.name}」方法论`;
    document.getElementById('rd-distill-info').innerHTML = poolItems.length > 0
        ? `当前蒸馏池共有 <strong>${poolItems.length}</strong> 期精选视频（该博主总收录 ${allItems.length} 期）。蒸馏保存后将自动同步至全站「问名师」与本页问答。`
        : `当前蒸馏池为空（该博主共有 ${allItems.length} 期视频）。请先在视频卡片底部点「+ 加入蒸馏池」，或直接在下方粘贴你整理好的总纲。`;
    document.getElementById('rd-distill-output').value = (skill && skill.content) ? skill.content : '';
    document.getElementById('rd-distill-modal').style.display = 'flex';
}

function closeDistillModal() {
    stopLocalAiDistill();
    document.getElementById('rd-distill-modal').style.display = 'none';
}

function copyDistillPromptPackage() {
    const data = _rdReadData();
    const creator = data.creators.find(c => c.id === radarState.distillCreatorId);
    if (!creator) return;
    const poolItems = data.items.filter(it => it.creatorId === creator.id && it.inDistillPool);
    if (poolItems.length === 0) {
        _rdToast('请先至少将 1 期视频加入该博主的蒸馏池', 'warn');
        return;
    }
    const existing = document.getElementById('rd-distill-output').value.trim();
    const prompt = _buildDistillPromptForCreator(creator, poolItems, existing);
    GKTUI.copyText(prompt);
    _rdToast(`已复制 ${poolItems.length} 期蒸馏 Prompt，可发给外部 AI 后贴回下方保存`, 'success');
}

async function runLocalAiDistill() {
    const data = _rdReadData();
    const creator = data.creators.find(c => c.id === radarState.distillCreatorId);
    if (!creator) return;
    const poolItems = data.items.filter(it => it.creatorId === creator.id && it.inDistillPool);
    if (poolItems.length === 0) {
        _rdToast('请先至少将 1 期视频加入蒸馏池', 'warn');
        return;
    }

    const runBtn = document.getElementById('rd-btn-run-distill');
    const stopBtn = document.getElementById('rd-btn-stop-distill');
    const outEl = document.getElementById('rd-distill-output');
    const existing = outEl.value.trim();
    const prompt = _buildDistillPromptForCreator(creator, poolItems, existing);

    radarState.distillAbort = new AbortController();
    if (runBtn) { runBtn.disabled = true; runBtn.textContent = '正在蒸馏中...'; }
    if (stopBtn) stopBtn.style.display = 'inline-flex';

    try {
        const md = await GKTStore.callLocalAiChat([
            { role: 'user', content: prompt }
        ], { temperature: 0.35, maxTokens: 4096, signal: radarState.distillAbort.signal, timeoutMs: 90000 });
        outEl.value = md.trim();
        _rdToast('蒸馏完成！请检查无误后点击「保存并同步 Skill」', 'success');
    } catch (e) {
        if (e.name !== 'AbortError') {
            _rdToast(e.message || '蒸馏失败', 'error');
        }
    } finally {
        radarState.distillAbort = null;
        if (runBtn) { runBtn.disabled = false; runBtn.textContent = '调用本地 AI 增量蒸馏'; }
        if (stopBtn) stopBtn.style.display = 'none';
    }
}

function stopLocalAiDistill() {
    if (radarState.distillAbort) {
        try { radarState.distillAbort.abort(); } catch (e) {}
        radarState.distillAbort = null;
    }
}

function saveDistilledSkill() {
    const data = _rdReadData();
    const creator = data.creators.find(c => c.id === radarState.distillCreatorId);
    if (!creator) return;
    const content = document.getElementById('rd-distill-output').value.trim();
    if (!content) {
        _rdToast('方法论总纲不能为空', 'warn');
        return;
    }
    const poolCnt = data.items.filter(it => it.creatorId === creator.id && it.inDistillPool).length;
    const now = Date.now();
    const domainMap = { '面试': 'shenlun', '申论': 'shenlun', '行测': 'xingce', '技巧': 'xingce' };

    _rdSaveRadarPatch((r, latest) => {
        const nextStudy = {
            ...(latest.studyHub || {}),
            masterSkillByTeacher: {
                ...((latest.studyHub && latest.studyHub.masterSkillByTeacher) || {}),
                [creator.id]: {
                    content,
                    updatedAt: now,
                    chapterCount: poolCnt
                }
            }
        };
        // 同步注册为名师档案，使刷题页「问名师」也能直接选到该博主
        const teacherRec = {
            id: creator.id,
            name: creator.name,
            kind: 'teacher',
            domain: domainMap[creator.subject] || 'xingce',
            module: creator.subject || '综合',
            bio: creator.bio || `${creator.platform === 'bilibili' ? 'B站' : '抖音'}订阅博主（雷达蒸馏）`,
            updatedAt: now
        };
        r._extraUserPatch = {
            studyHub: nextStudy,
            customTeachers: [teacherRec]
        };
        return r;
    });

    closeDistillModal();
    renderRadarAll();
    _rdToast(`已保存「${creator.name}」的蒸馏 Skill，现在可以直接向 TA 提问！`, 'success');
}

// =========================================================================
// 7. 向“蒸馏后的博主”提问抽屉（Master Skill + 轻量关键词 RAG）
// =========================================================================
function openRadarAskDrawer(creatorId = '', focusItemId = '') {
    const data = _rdReadData();
    const focusItem = focusItemId ? data.items.find(it => it.id === focusItemId) : null;
    const cid = creatorId || (focusItem && focusItem.creatorId) || '';
    const creator = cid ? data.creators.find(c => c.id === cid) : null;

    radarState.askCreatorId = creator ? creator.id : '';
    radarState.askItemId = focusItem ? focusItem.id : '';
    radarState.askMessages = [];

    const skill = creator ? _rdGetCreatorSkill(creator.id, data.studyHub) : null;
    const hasSkill = !!(skill && String(skill.content || '').trim());
    const subject = (creator && creator.subject) || (focusItem && focusItem.subject) || '面试';

    document.getElementById('rd-ask-title').textContent = creator ? `向「${creator.name}」提问` : '向本期视频提问';
    document.getElementById('rd-ask-sub').textContent = focusItem
        ? `聚焦单期：${focusItem.title.slice(0, 26)}${hasSkill ? ' · 已挂载总 Skill' : ''}`
        : (hasSkill ? `已挂载博主蒸馏 Skill（${String(skill.content).length} 字）+ 自动检索相关视频` : '尚未蒸馏总 Skill，将基于已收录视频原稿回答');

    const quickPrompts = subject === '面试'
        ? ['按你的框架给我这道题的破题切入点', '帮我写一份反模板高分示范稿', '点评我这段答题思路的扣分点']
        : ['按你的方法拆解这道题', '总结成 1 句考场避坑口诀', '举一个同类真题应用案例'];

    document.getElementById('rd-ask-quick').innerHTML = quickPrompts.map(q =>
        `<button type="button" class="rd-ask-chip" onclick="useRadarQuickAsk('${_rdEsc(q)}')">${_rdEsc(q)}</button>`
    ).join('');

    _renderRadarAskMessages();
    document.getElementById('rd-ask-backdrop').classList.add('open');
    document.getElementById('rd-ask-drawer').classList.add('open');
}

function closeRadarAskDrawer() {
    stopRadarAsk();
    document.getElementById('rd-ask-backdrop').classList.remove('open');
    document.getElementById('rd-ask-drawer').classList.remove('open');
}

function useRadarQuickAsk(text) {
    const inp = document.getElementById('rd-ask-input');
    if (!inp) return;
    inp.value = inp.value.trim() ? `${inp.value.trim()}\n${text}` : text;
    inp.focus();
}

function _buildRadarAskSystemPrompt(userQuestion) {
    const data = _rdReadData();
    const creator = radarState.askCreatorId ? data.creators.find(c => c.id === radarState.askCreatorId) : null;
    const focusItem = radarState.askItemId ? data.items.find(it => it.id === radarState.askItemId) : null;
    const skill = creator ? _rdGetCreatorSkill(creator.id, data.studyHub) : null;

    // 轻量关键词 RAG：从该博主视频池里挑出最相关的 3 期内容
    let refItems = [];
    if (focusItem) {
        refItems = [focusItem];
    } else if (creator) {
        const pool = data.items.filter(it => it.creatorId === creator.id);
        const tokens = String(userQuestion || '').toLowerCase().match(/[\u4e00-\u9fa5]{2,}|[a-z0-9]{2,}/g) || [];
        const scored = pool.map(it => {
            const hay = `${it.title || ''} ${(it.summary || []).join(' ')} ${it.takeaways || ''} ${String(it.transcript || '').slice(0, 1200)}`.toLowerCase();
            let score = it.inDistillPool ? 2 : 0;
            tokens.forEach(tk => { if (hay.includes(tk)) score += 3; });
            return { it, score };
        }).sort((a, b) => b.score - a.score);
        refItems = scored.slice(0, 3).map(x => x.it);
    }

    const parts = [];
    if (creator) {
        parts.push(`请你深度扮演公考博主「${creator.name}」（主攻：${creator.subject || '公考'}），用他的思维框架、反模板视角和表达习惯来解答用户的问题，禁止讲空话套话。`);
    } else {
        parts.push('请你作为资深公考教练，结合以下视频干货精准回答用户的问题。');
    }
    if (skill && skill.content) {
        parts.push(`【该博主的蒸馏方法论总纲（最高优先级）】\n${skill.content}`);
    }
    if (refItems.length > 0) {
        const refText = refItems.map((it, i) => {
            const sum = Array.isArray(it.summary) ? it.summary.join('；') : '';
            return `[参考视频 ${i + 1}] ${it.title}\n速览：${sum}\n要点：${it.takeaways || '无'}\n文稿节选：${String(it.transcript || '').slice(0, 1400)}`;
        }).join('\n\n');
        parts.push(`【参考视频原文资料】\n${refText}`);
    }
    return parts.join('\n\n');
}

function copyRadarAskPackage() {
    const q = (document.getElementById('rd-ask-input').value || '').trim() || '请按你的框架帮我梳理核心答题思路。';
    const sys = _buildRadarAskSystemPrompt(q);
    GKTUI.copyText(`${sys}\n\n---\n【我的提问】\n${q}`);
    _rdToast('已复制完整提问包（含博主 Skill + 相关视频原稿），可直接贴给外部 AI', 'success');
}

async function sendRadarAskMessage() {
    const inp = document.getElementById('rd-ask-input');
    const q = (inp ? inp.value : '').trim();
    if (!q) return;

    const cfg = GKTStore.readLocalAiConfig();
    if (!cfg.baseUrl || !cfg.apiKey || !cfg.modelName) {
        copyRadarAskPackage();
        _rdToast('未配置本地 API，已自动复制完整提问包到剪贴板', 'info');
        return;
    }

    if (inp) inp.value = '';
    radarState.askMessages.push({ role: 'user', content: q });
    radarState.askMessages.push({ role: 'assistant', content: '正在按博主思路思考中...', pending: true });
    _renderRadarAskMessages();

    const sendBtn = document.getElementById('rd-ask-send');
    const stopBtn = document.getElementById('rd-ask-stop');
    if (sendBtn) sendBtn.disabled = true;
    if (stopBtn) stopBtn.style.display = 'inline-flex';
    radarState.askAbort = new AbortController();

    try {
        const sysPrompt = _buildRadarAskSystemPrompt(q);
        const history = radarState.askMessages.filter(m => !m.pending).slice(-8).map(m => ({ role: m.role, content: m.content }));
        const reply = await GKTStore.callLocalAiChat([
            { role: 'system', content: sysPrompt },
            ...history
        ], { temperature: 0.45, maxTokens: 4096, signal: radarState.askAbort.signal, timeoutMs: 60000 });
        radarState.askMessages[radarState.askMessages.length - 1] = { role: 'assistant', content: reply };
    } catch (e) {
        radarState.askMessages[radarState.askMessages.length - 1] = {
            role: 'assistant',
            content: e.name === 'AbortError' ? '（已停止生成）' : `请求失败：${e.message}`
        };
    } finally {
        radarState.askAbort = null;
        if (sendBtn) sendBtn.disabled = false;
        if (stopBtn) stopBtn.style.display = 'none';
        _renderRadarAskMessages();
    }
}

function stopRadarAsk() {
    if (radarState.askAbort) {
        try { radarState.askAbort.abort(); } catch (e) {}
        radarState.askAbort = null;
    }
}

function _rdRenderQstheoryArticleHtml(raw, title = '') {
    const cleanTitle = String(title || '').replace(/※/g, '').trim();
    const blocks = String(raw || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/\r\n/g, '\n')
        .split(/\n+/)
        .map(s => s.replace(/^[\s\u3000\u2003\u2002\u00a0]+/, '').trim())
        .filter(Boolean);
    if (blocks.length === 0) return '';

    const fmtInline = (txt) => _rdEsc(txt)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '<em>$1</em>');

    return blocks.map((line, idx) => {
        if (/^###\s+/.test(line)) return `<h4 class="rd-qs-subhead">${fmtInline(line.replace(/^###\s+/, ''))}</h4>`;
        if (/^##?\s+/.test(line)) return `<h3 class="rd-qs-subhead">${fmtInline(line.replace(/^##?\s+/, ''))}</h3>`;
        // 首段若与文章标题重合（含尾标 ※），渲染为居中刊物标题
        if (idx === 0 && cleanTitle && line.replace(/※/g, '').trim() === cleanTitle) {
            return `<div class="rd-qs-lead-title">${fmtInline(line)}</div>`;
        }
        // 括号出处/时间注记，如（2017年10月18日在……上的报告）
        if (/^（\d{4}年[^）]{2,80}）$/.test(line) || /^\(\d{4}年[^)]{2,80}\)$/.test(line)) {
            return `<div class="rd-qs-cite">${fmtInline(line)}</div>`;
        }
        // 新闻图片图注（末尾带 /摄 或 供图）
        if (/(?:新华社记者|本刊记者|记者)[^\n]{1,20}\/摄$/.test(line) || /\/摄$/.test(line)) {
            return `<div class="rd-qs-caption">${fmtInline(line)}</div>`;
        }
        // 一级/二级小标题（如 “一、xxx” / “（一）xxx”，较短且不以句号结尾）
        if (line.length <= 40 && /^(?:[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）)/.test(line) && !/[。；？！]$/.test(line)) {
            return `<h3 class="rd-qs-subhead">${fmtInline(line)}</h3>`;
        }
        return `<p class="rd-qs-p">${fmtInline(line)}</p>`;
    }).join('');
}

function _rdRenderSimpleMd(raw) {
    const cleaned = String(raw || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/\r\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n');
    const safe = _rdEsc(cleaned);
    return safe
        .replace(/^###\s+(.+)$/gm, '<h4 style="margin:12px 0 6px; font-size:15px; color:#0f172a;">$1</h4>')
        .replace(/^##\s+(.+)$/gm, '<h3 style="margin:14px 0 6px; font-size:16px; color:#0f172a;">$1</h3>')
        .replace(/^#\s+(.+)$/gm, '<h3 style="margin:16px 0 8px; font-size:17px; color:#0f172a;">$1</h3>')
        .replace(/^&gt;\s*(.+)$/gm, '<blockquote style="margin:8px 0; padding:6px 12px; border-left:3px solid #93c5fd; background:#f8fafc; color:#475569; border-radius:0 6px 6px 0;">$1</blockquote>')
        .replace(/^(?:---|\*\*\*|___)\s*$/gm, '<hr style="border:none; border-top:1px solid #e2e8f0; margin:12px 0;">')
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '<em>$1</em>')
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/^[-*]\s+(.+)$/gm, '• $1')
        .replace(/\n/g, '<br>')
        .replace(/(<\/(?:h3|h4|blockquote|hr)>)(?:<br>)+/g, '$1');
}

function _renderRadarAskMessages() {
    const box = document.getElementById('rd-ask-messages');
    if (!box) return;
    if (radarState.askMessages.length === 0) {
        box.innerHTML = `<div class="rd-ask-empty">贴入一道面试真题、申论观点或行测题，试试让这位蒸馏后的博主按他的套路为你拆解。</div>`;
        return;
    }
    box.innerHTML = radarState.askMessages.map(m => `
        <div class="rd-ask-msg ${m.role === 'user' ? 'is-user' : 'is-ai'}">
            ${m.role === 'user' ? _rdEsc(m.content).replace(/\n/g, '<br>') : _rdRenderSimpleMd(m.content)}
        </div>`).join('');
    box.scrollTop = box.scrollHeight;
}

// 点击遮罩关闭轻量弹窗 + 影院视图键盘快捷键（Esc / ← / →）
document.addEventListener('DOMContentLoaded', () => {
    ['rd-creator-modal', 'rd-companion-modal', 'rd-batch-import-modal'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('click', (e) => { if (e.target === el) el.style.display = 'none'; });
    });
    const theaterEl = document.getElementById('rd-theater-modal');
    if (theaterEl) {
        theaterEl.addEventListener('click', (e) => { if (e.target === theaterEl) closeRadarTheater(); });
    }
    document.addEventListener('keydown', (e) => {
        if (!radarState.theaterItemId) return;
        const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
        if (e.key === 'Escape') { e.preventDefault(); closeRadarTheater(); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); navigateRadarTheater(-1); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); navigateRadarTheater(1); }
    });
    initRadarPage();
});
