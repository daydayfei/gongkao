// 公考通 · 核心业务逻辑、分片数据引擎、状态瘦身与云同步控制器 (app.js)
// 公共常量 STORAGE_KEY_* / DEFAULT_SYNC_KEY / DOMAIN_META 由 js/store.js 提供
const STORAGE_KEY_ZJ_CLEANED = 'gongkaotong_zj_keys_cleaned_v2';

// 高清板书灯箱全屏放大函数
function openImageLightbox(src) {
    const modal = document.getElementById('image-lightbox-modal');
    const img = document.getElementById('lightbox-modal-img');
    if (!modal || !img) return;
    img.referrerPolicy = 'no-referrer';
    img.src = src;
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
}

function closeImageLightbox() {
    const modal = document.getElementById('image-lightbox-modal');
    if (!modal) return;
    modal.classList.remove('active');
    document.body.style.overflow = '';
    resumeTimersIfAllowed();
}

// 将文本中的 Markdown 图片语法 ![alt](url) 安全转换为可点击放大的 <img>（统一采用 data-lightbox-src 事件委托，无内联脚本拼接）
function isSafeImageUrl(url) {
    return /^(?:https?:\/\/|\/|images\/|\.\/|data:image\/(?:png|jpeg|jpg|gif|webp);base64,)/i.test(String(url || '').trim());
}

function formatMaterialTextHtml(rawText, hasImages) {
    const src = String(rawText || '').trim();
    if (!src) return '';
    const lines = src.split(/\r?\n/);
    const outBlocks = [];
    let textBuf = [];

    const flushText = () => {
        if (!textBuf.length) return;
        const joined = textBuf.join('\n').trim();
        textBuf = [];
        if (!joined) return;
        const rendered = renderMarkdownImagesInEscapedHtml(escapeHtml(joined), {
            wrapClass: 'material-img-wrap',
            imgClass: 'zoomable-img'
        }).replace(/\n/g, '<br>');
        outBlocks.push(`<div class="material-para">${rendered}</div>`);
    };

    const isPipeRow = (ln) => /^\s*\|.*\|\s*$/.test(ln);
    const isSepRow = (ln) => /^\s*\|[\s:\-\|]+\|\s*$/.test(ln) && /-/.test(ln);
    const parseCells = (ln) => ln.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());

    let i = 0;
    while (i < lines.length) {
        if (isPipeRow(lines[i]) && i + 1 < lines.length && isSepRow(lines[i + 1])) {
            flushText();
            const headerCells = parseCells(lines[i]);
            i += 2;
            const bodyRows = [];
            while (i < lines.length && isPipeRow(lines[i])) {
                bodyRows.push(parseCells(lines[i]));
                i++;
            }
            // 下方已有原版表格配图时，剥离冗余手打 Markdown 表格
            if (!hasImages) {
                const thHtml = headerCells.map(c => `<th>${escapeHtml(c)}</th>`).join('');
                const tbHtml = bodyRows.map(r => `<tr>${r.map(c => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('');
                outBlocks.push(`<div class="material-table-scroll"><table class="material-md-table"><thead><tr>${thHtml}</tr></thead><tbody>${tbHtml}</tbody></table></div>`);
            }
        } else {
            textBuf.push(lines[i]);
            i++;
        }
    }
    flushText();
    return outBlocks.join('');
}

function renderMarkdownImagesInEscapedHtml(escapedHtml, opts = {}) {
    if (!escapedHtml || !escapedHtml.includes('![')) return escapedHtml || '';
    const wrapClass = opts.wrapClass || 'stem-img-wrap';
    const imgClass = opts.imgClass || 'q-pic zoomable-img';
    return escapedHtml.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (match, alt, url) => {
        const cleanUrl = String(url || '').trim();
        const rawCheckUrl = cleanUrl.replace(/&amp;/g, '&');
        if (!isSafeImageUrl(rawCheckUrl)) return match;
        const altText = alt || '配图';
        const isInlineFormula = (altText === '公式') || /planet\/accessories\/formulas/i.test(rawCheckUrl);
        if (isInlineFormula) {
            return `<img src="${cleanUrl}" class="formula-inline-img" alt="公式" loading="lazy" referrerpolicy="no-referrer">`;
        }
        return `<div class="${wrapClass}" data-lightbox-src="${cleanUrl}"><img src="${cleanUrl}" class="${imgClass}" alt="${altText}" loading="lazy" referrerpolicy="no-referrer"></div>`;
    });
}

// 全局图片灯箱事件委托（彻底取代内联 onclick="openImageLightbox('...')" 拼接）
document.addEventListener('click', (e) => {
    const target = e.target && e.target.closest ? e.target.closest('[data-lightbox-src]') : null;
    if (!target) return;
    const src = target.getAttribute('data-lightbox-src') || '';
    if (!isSafeImageUrl(src)) return;
    if (target.closest('.option-row') || target.classList.contains('opt-img-wrap') || target.classList.contains('opt-inline-img')) {
        e.stopPropagation();
    }
    openImageLightbox(src);
});

function formatTranscriptHtml(text) {
    if (!text) return '';
    return text.split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean)
        .map(l => {
            let s = escapeHtml(l);
            s = renderMarkdownImagesInEscapedHtml(s, { wrapClass: 'analysis-img-wrap', imgClass: 'q-pic zoomable-img' });
            s = s.replace(/【(.*?)】/g, '<strong class="transcript-section-title">【$1】</strong>');
            if (s.startsWith('<div class="analysis-img-wrap"')) return s;
            return '<p>' + s + '</p>';
        })
        .join('');
}

// ========================================================
// 分片题库内存缓存与新旧 Schema 统一适配层
// ========================================================
let appCatalog = [];       // data/catalog.json
let appTaxonomy = null;    // data/taxonomy.json
let appTeachers = [];      // data/teachers.json
let customTeachers = [];   // 用户自建机构/名师档案（随本地与云同步备份）
let practiceHistory = [];  // 刷题历史（真题/模拟/专题/随机抽题各自独立保留 10 条，随本地与云同步备份）
let paperOverrides = {};   // 运行时试卷元数据覆写层（支持覆写内置与自定义卷属性及 hidden）
let questionPatches = {};  // 轻量级单题增量补丁 { [patchKey]: { stem?, options?, answer?, analysis?, tip?, answers?, deleted? } }
let aiReviewReports = [];  // 外部 AI 诊断报告列表（随本地与云同步）
let paperDataCache = {};   // { [paperId]: normalizedPaperObj }

// 桌面端分页防卡顿状态（25 题/页，材料题整组不拆页；移动端仅渲染当前题）
const DESKTOP_PAGE_SIZE = 25;
let currentDesktopPage = 1;
let cachedPageRanges = [];
let isPrintingFullPaper = false;
let knowledgeCache = {};   // { [path]: data }
let customPapers = {};     // 仅存用户自主导入的自定义试卷
let currentSyncKey = DEFAULT_SYNC_KEY;

// 运行时变量
let allPapers = {};
let currentPaperId = 'paper_29';
let currentMode = 'practice'; // 'browse' | 'exam' | 'practice' | 'wrong' | 'answer_sheet' | 'quant_drill'
function getSafePaperMode(m, fallback = 'practice') {
    return (m === 'browse' || m === 'practice' || m === 'exam') ? m : fallback;
}
let browseShowAnswers = true;
let userAnswers = {}; // { paperId: { serialNumber: ['A'] } }
let answerTimestamps = {}; // { paperId: { serialNumber: timestampMs } }
let paperResetAt = {}; // { paperId: timestampMs }
let multiSubmitted = {}; // { paperId: { serialNumber: boolean } }
let examSubmitted = {}; // { paperId: boolean }
let examRemainingTime = {}; // { paperId: seconds }
let flaggedQuestions = {}; // { paperId: { serialNumber: boolean } }
let questionTimeSpent = {}; // { paperId: { serialNumber: seconds } }
// 瘦身后的全局错题池：仅存轻量指针，严禁拷贝 qObj
// { [id]: { id, paperId, serialNumber, wrongCount, correctStreak, mastered, lastWrongTime, updatedAt, deletedAt } }
let globalWrongBank = {};

let onlyWrongFilter = false;
let onlyFlagFilter = false;
let currentQuestionIndex = 1;
let examTimerInterval = null;
let activeQuestionEnterTime = Date.now();

// 自动跳题与复盘笔记全局状态
let autoJumpOnCorrect = true;
let questionNotes = {}; // { [paperId]: { [serialNumber]: { tags: [], note: "" } } }
let openedNotePanels = {}; // { [serialNumber]: boolean }

// 极速抽卡全局配置与倒计时（支持跨科 / 按模块 / 按难度）
let cardDrawConfig = {
    cat: 'xingce',
    paper: 'all',
    difficulty: 'all',
    count: 20,
    mode: 'exam'
};
let sprintRemainingSec = 50;
let sprintTimerInterval = null;

// 一次性清空 zj.html 遗留的 localStorage 键（所有 zj_* 前缀键）
function cleanupLegacyZjStorageKeys() {
    try {
        if (localStorage.getItem(STORAGE_KEY_ZJ_CLEANED) === '1') return;
        const keysToRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.startsWith('zj_')) {
                keysToRemove.push(k);
            }
        }
        keysToRemove.forEach(k => localStorage.removeItem(k));
        localStorage.setItem(STORAGE_KEY_ZJ_CLEANED, '1');
    } catch (e) {
        console.warn('清理旧 zj.html 缓存键失败:', e);
    }
}

// 统一 Schema 访问器与规范化函数（兼容阶段一新 Schema 与用户导入的旧格式试卷）
function getQuestionStem(q) {
    if (!q) return '';
    return q.stem || q.name || '';
}

function getQuestionStemImages(q) {
    if (!q) return [];
    const imgs = [];
    if (Array.isArray(q.stemImages)) {
        q.stemImages.forEach(u => { if (u && !imgs.includes(u)) imgs.push(u); });
    }
    if (q.pictureUrl && !imgs.includes(q.pictureUrl)) imgs.push(q.pictureUrl);
    if (q.local_picture_path && !imgs.includes(q.local_picture_path)) imgs.push(q.local_picture_path);
    return imgs;
}

function getQuestionMaterial(q) {
    if (!q) return null;
    if (q.material && typeof q.material === 'object') {
        const text = (q.material.text || '').trim();
        const images = Array.isArray(q.material.images) ? q.material.images.filter(Boolean) : [];
        const tables = Array.isArray(q.material.tables) ? q.material.tables.filter(Boolean) : [];
        if (text || images.length > 0 || tables.length > 0) {
            return {
                passageId: q.material.passageId || '',
                text,
                images,
                tables
            };
        }
    }
    if (q.materialName || q.materialImgUrl || (Array.isArray(q.materialImgUrls) && q.materialImgUrls.length > 0)) {
        const images = [];
        if (Array.isArray(q.materialImgUrls)) {
            q.materialImgUrls.forEach(u => { if (u && !images.includes(u)) images.push(u); });
        }
        if (q.materialImgUrl && !images.includes(q.materialImgUrl)) images.push(q.materialImgUrl);
        return {
            passageId: '',
            text: String(q.materialName || '').trim(),
            images
        };
    }
    return null;
}

function renderMaterialTablesHtml(tables) {
    if (!Array.isArray(tables) || tables.length === 0) return '';
    return tables.map(tbl => {
        if (!tbl || !Array.isArray(tbl.rows)) return '';
        const titleHtml = tbl.title ? `<div class="mat-table-title">${escapeHtml(String(tbl.title))}</div>` : '';
        const unitHtml = tbl.unit ? `<div class="mat-table-unit">${escapeHtml(String(tbl.unit))}</div>` : '';
        const headerRows = Array.isArray(tbl.headerRows)
            ? tbl.headerRows
            : (Array.isArray(tbl.headers) ? [tbl.headers] : []);
        const theadHtml = headerRows.length > 0
            ? `<thead>${headerRows.map(hRow => `<tr>${(Array.isArray(hRow) ? hRow : []).map(cell => {
                const isObj = cell && typeof cell === 'object';
                const txt = escapeHtml(String(isObj ? (cell.text || '') : cell)).replace(/\n/g, '<br>');
                const rs = (isObj && Number(cell.rowspan) > 1) ? ` rowspan="${Math.floor(Number(cell.rowspan))}"` : '';
                const cs = (isObj && Number(cell.colspan) > 1) ? ` colspan="${Math.floor(Number(cell.colspan))}"` : '';
                return `<th${rs}${cs}>${txt}</th>`;
            }).join('')}</tr>`).join('')}</thead>`
            : '';
        const tbodyHtml = `<tbody>${tbl.rows.map(row => `<tr>${(Array.isArray(row) ? row : []).map((cell, cIdx) => {
            const isObj = cell && typeof cell === 'object';
            const txt = escapeHtml(String(isObj ? (cell.text || '') : cell));
            const rs = (isObj && Number(cell.rowspan) > 1) ? ` rowspan="${Math.floor(Number(cell.rowspan))}"` : '';
            const cs = (isObj && Number(cell.colspan) > 1) ? ` colspan="${Math.floor(Number(cell.colspan))}"` : '';
            const alignCls = cIdx === 0 ? ' class="mat-td-label"' : '';
            return `<td${alignCls}${rs}${cs}>${txt}</td>`;
        }).join('')}</tr>`).join('')}</tbody>`;
        const noteHtml = tbl.note ? `<div class="mat-table-note">${escapeHtml(String(tbl.note))}</div>` : '';
        return `<div class="mat-table-block">
            ${titleHtml}${unitHtml}
            <div class="mat-table-scroll"><table class="mat-vector-table">${theadHtml}${tbodyHtml}</table></div>
            ${noteHtml}
        </div>`;
    }).join('');
}

function getQuestionMaterialGroupKey(q) {
    const mat = getQuestionMaterial(q);
    if (!mat) return '';
    return mat.passageId || mat.text || (mat.images && mat.images.join('|')) || (mat.tables && mat.tables.length ? `tbl:${mat.tables[0].title || mat.tables.length}` : '') || '';
}

function getQuestionAnswer(q) {
    if (!q) return '';
    return String(q.answer || q.correctOptions || q.official_answer || '').trim().toUpperCase();
}

function getQuestionAnalysis(q) {
    if (!q) return '';
    return String(q.analysis || q.answerExplanation || q.official_analysis || q.cleanExplanation || '').trim();
}

function getQuestionAnalysisImages(q) {
    if (!q) return [];
    const imgs = [];
    if (Array.isArray(q.analysisImages)) {
        q.analysisImages.forEach(u => { if (u && !imgs.includes(u)) imgs.push(u); });
    }
    if (q.answerUrl && !imgs.includes(q.answerUrl)) imgs.push(q.answerUrl);
    return imgs;
}

function getQuestionItemJudgments(q) {
    if (!q) return null;
    const explicit = q.itemJudgments || q.item_judgments || null;
    if (explicit && Object.keys(explicit).length > 0) return explicit;

    // 运行时兜底：若题干含 ①-⑩，自动从解析句式或组合选项中提取 ✔/✖（排除排序题）
    const stem = getQuestionStem(q);
    if (!stem) return null;
    if (/排序|语序|先后顺序|重新排列|正确顺序/.test(stem)) return null;
    const markers = [...new Set(stem.match(/[①②③④⑤⑥⑦⑧⑨⑩]/g) || [])];
    if (markers.length < 2) return null;

    const analysis = getQuestionAnalysis(q);
    const inferred = {};
    const posWords = new Set(['正确', '均正确', '都正确', '符合题意', '符合', '当选', '相符', '一致', '体现', '均体现']);

    if (analysis) {
        // 1) 紧邻写法：如 “①正确”“②③错误”“①体现”“④未体现”
        const reAdjacent = /([①②③④⑤⑥⑦⑧⑨⑩](?:[、，,与和]?[①②③④⑤⑥⑦⑧⑨⑩])*)\s*(?:项|句|说法|表述|观点|内容)?\s*(均正确|都正确|均错误|都错误|正确|错误|不正确|有误|表述有误|符合题意|不符合题意|符合|不符合|当选|不当选|相符|不相符|一致|不一致|均体现|体现|未体现|不体现)/g;
        let m;
        while ((m = reAdjacent.exec(analysis)) !== null) {
            const mks = m[1].match(/[①②③④⑤⑥⑦⑧⑨⑩]/g) || [];
            const isTrue = posWords.has(m[2]);
            mks.forEach(mk => {
                if (markers.includes(mk) && inferred[mk] === undefined) {
                    inferred[mk] = isTrue;
                }
            });
        }

        // 2) 句末判定写法：如 “①明确“两个确立”的决定性意义，正确；”
        const cleanedAnalysis = analysis.replace(/【答案】[^【\n]*|【解析】/g, '\n');
        const clauses = cleanedAnalysis.split(/[；;。\n]+/);
        const reClauseStart = /^[^\u4e00-\u9fa5①-⑩]*([①②③④⑤⑥⑦⑧⑨⑩](?:[、，,与和]?[①②③④⑤⑥⑦⑧⑨⑩])*)/;
        const reClauseEnd = /(?:，|,|\s)(均正确|都正确|均错误|都错误|正确|错误|不正确|有误|表述有误|符合题意|不符合题意|符合|不符合|当选|不当选|相符|不相符|一致|不一致|均体现|体现|未体现|不体现)[！!]*$/;
        clauses.forEach(rawClause => {
            const c = rawClause.trim();
            if (!c) return;
            const sm = c.match(reClauseStart);
            const em = c.match(reClauseEnd);
            if (sm && em) {
                const mks = sm[1].match(/[①②③④⑤⑥⑦⑧⑨⑩]/g) || [];
                const isTrue = posWords.has(em[1]);
                mks.forEach(mk => {
                    if (markers.includes(mk) && inferred[mk] === undefined) {
                        inferred[mk] = isTrue;
                    }
                });
            }
        });
    }

    // 3) 组合选项兜底：如答案选项本身为 “①③” 或 “①②③”，自动标出入选 ✔ 与未选 ✖
    if (Object.keys(inferred).length < markers.length && hasOfficialAnswer(q)) {
        const ansKey = getQuestionAnswer(q);
        const optObj = (q.options || []).find(o => String(o.key || o.option || '').trim().toUpperCase() === ansKey);
        const optText = optObj ? String(optObj.text || optObj.content || '').trim() : '';
        if (optText && /^[①②③④⑤⑥⑦⑧⑨⑩\s、，,]+$/.test(optText)) {
            const picked = new Set(optText.match(/[①②③④⑤⑥⑦⑧⑨⑩]/g) || []);
            const isNegativeAsk = /不正确|错误|不属于|不符合|未体现|没有体现/.test(stem);
            if (picked.size > 0 && picked.size < markers.length) {
                markers.forEach(mk => {
                    if (inferred[mk] === undefined) {
                        inferred[mk] = isNegativeAsk ? !picked.has(mk) : picked.has(mk);
                    }
                });
            }
        }
    }

    return Object.keys(inferred).length >= 2 ? inferred : null;
}

function normalizeQuestionSchema(rawQ, paperMeta, fallbackIdx) {
    const serial = Number(rawQ.serialNumber) || fallbackIdx;
    const pid = rawQ.paperId || (paperMeta && paperMeta.id) || currentPaperId;
    const ans = getQuestionAnswer(rawQ);
    const isMulti = (typeof rawQ.is_multi === 'boolean') ? rawQ.is_multi : (ans.length > 1 && ans !== 'NONE');
    const options = (rawQ.options || []).map(o => ({
        key: String(o.key || o.option || '').trim(),
        text: String(o.text !== undefined ? o.text : (o.content || '')),
        image: o.image || null
    }));

    const normalized = {
        ...rawQ,
        id: rawQ.id || `${pid}_${serial}`,
        serialNumber: serial,
        paperId: pid,
        domain: rawQ.domain || (paperMeta && paperMeta.domain) || 'police',
        module: rawQ.module || (paperMeta && paperMeta.module) || '',
        subModule: rawQ.subModule || '',
        tags: Array.isArray(rawQ.tags) ? rawQ.tags : [],
        type_label: rawQ.type_label || (isMulti ? '多选题' : '单选题'),
        is_multi: isMulti,
        stem: getQuestionStem(rawQ),
        stemImages: getQuestionStemImages(rawQ),
        options,
        answer: ans,
        analysis: getQuestionAnalysis(rawQ),
        analysisImages: getQuestionAnalysisImages(rawQ)
    };

    const mat = getQuestionMaterial(rawQ);
    if (mat) normalized.material = mat;

    const ij = getQuestionItemJudgments(rawQ);
    if (ij && Object.keys(ij).length > 0) normalized.itemJudgments = ij;

    return normalized;
}

function inferLegacyCategory(meta) {
    if (!meta) return '其他';
    if (meta.isCardDraw) return '抽卡';
    if (meta.category) return meta.category;
    if (meta.domain === 'police') return '公安';
    if (meta.domain === 'shenlun') return '申论';
    if (meta.domain === 'xingce') {
        if (meta.module === '政治理论' || meta.teacherId === 'teacher_xiaohei') return '政治';
        return '行测';
    }
    return '其他';
}

function getPaperExamDuration(paper) {
    const len = (paper && Array.isArray(paper.questions) && paper.questions.length)
        ? paper.questions.length
        : (paper && paper.total ? paper.total : 100);
    if (len >= 90) return 120 * 60;
    return Math.max(20, Math.round(len * 1.2)) * 60;
}

// 将 paperOverrides（元数据/历史整卷副本）与 questionPatches（轻量单题增量补丁 + 软删除）合并到试卷对象
function applyPaperOverrideToObj(paperObj, pid) {
    if (!paperObj || !pid) return paperObj;
    const ov = paperOverrides && paperOverrides[pid];
    const merged = { ...paperObj };
    if (ov && typeof ov === 'object') {
        ['name', 'domain', 'module', 'examKind', 'paperType', 'region', 'year', 'paperLevel', 'teacherId', 'hidden'].forEach(k => {
            if (ov[k] !== undefined) merged[k] = ov[k];
        });
        if (merged.examKind && !ov.paperType) {
            merged.paperType = merged.examKind === '真题' ? 'real' : (merged.examKind === '模拟' ? 'mock' : 'teacher');
        }
        // 向下兼容历史上已存入 paperOverrides[pid].questions 的副本
        if (Array.isArray(ov.questions)) {
            const normQs = ov.questions.map((q, i) => normalizeQuestionSchema(q, merged, i + 1));
            merged.questions = normQs;
            merged._loaded = true;
        }
        merged._hasOverride = true;
    }
    if (Array.isArray(merged.questions) && merged.questions.length > 0) {
        const patchedQs = merged.questions
            .map(q => (typeof applyQuestionPatch === 'function' ? applyQuestionPatch(q, questionPatches, pid) : q))
            .filter(q => !q._deleted && !q.deleted);
        merged.questions = patchedQs;
        merged.total = patchedQs.length;
    }
    merged.category = inferLegacyCategory(merged);
    return merged;
}

// 启动时拉取核心元数据：catalog / taxonomy / teachers
async function loadCoreMetadata() {
    const [catRes, taxRes, teaRes] = await Promise.all([
        fetch('data/catalog.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : []).catch(() => []),
        fetch('data/taxonomy.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).catch(() => null),
        fetch('data/teachers.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : []).catch(() => [])
    ]);

    appCatalog = Array.isArray(catRes) ? catRes : [];
    appTaxonomy = taxRes;
    appTeachers = Array.isArray(teaRes) ? teaRes : [];

    allPapers = {};
    const catalogIds = new Set();

    appCatalog.forEach(entry => {
        catalogIds.add(entry.id);
        const baseObj = {
            ...entry,
            category: inferLegacyCategory(entry),
            questions: [],
            _loaded: false,
            _isBuiltin: true
        };
        allPapers[entry.id] = applyPaperOverrideToObj(baseObj, entry.id);
    });

    // 合并用户自定义导入试卷，同时清理历史混入 STORAGE_KEY_PAPERS 的内置试卷
    let cleanedCustom = false;
    for (let pid in customPapers) {
        if (catalogIds.has(pid) || pid === 'paper_card_draw') {
            delete customPapers[pid];
            cleanedCustom = true;
            continue;
        }
        const cp = customPapers[pid];
        const normQs = (cp.questions || []).map((q, i) => normalizeQuestionSchema(q, cp, i + 1));
        const baseCustom = {
            ...cp,
            category: inferLegacyCategory(cp),
            questions: normQs,
            total: normQs.length,
            _loaded: true,
            _isCustom: true
        };
        allPapers[pid] = applyPaperOverrideToObj(baseCustom, pid);
    }
    if (cleanedCustom) {
        saveCustomPapersToStorage();
    }
}

function saveCustomPapersToStorage() {
    try {
        GKTStore.saveCustomPapers(customPapers);
    } catch (e) {
        console.warn('保存自定义试卷失败:', e);
    }
}

// 按需拉取并缓存单个分片试卷 JSON
async function ensurePaperLoaded(paperId) {
    if (!paperId) return null;
    if (paperDataCache[paperId]) {
        allPapers[paperId] = paperDataCache[paperId];
        return paperDataCache[paperId];
    }
    const existing = allPapers[paperId];
    if (existing && existing._loaded && Array.isArray(existing.questions) && existing.questions.length > 0) {
        return existing;
    }
    const meta = appCatalog.find(c => c.id === paperId) || existing;
    if (!meta) return existing || null;

    // 支持按官方真题顺序动态聚合的虚拟套卷（如浙江行测 C卷 2022–2026，零冗余复用分片题库）
    if (Array.isArray(meta.sourcePapers) && meta.sourcePapers.length > 0) {
        try {
            await ensurePapersLoaded(meta.sourcePapers);
            const merged = [];
            meta.sourcePapers.forEach(spid => {
                const sp = allPapers[spid];
                if (!sp || !Array.isArray(sp.questions)) return;
                sp.questions.forEach(q => {
                    if (meta.filterYear && Number(q.year) !== Number(meta.filterYear)) return;
                    if (meta.filterPaperLevel) {
                        const ql = q.paperLevel || (String(q.id || '').includes('-A') ? 'A卷' : 'C卷');
                        if (ql !== meta.filterPaperLevel) return;
                    }
                    merged.push({
                        ...q,
                        originPaperId: q.originPaperId || spid,
                        originSerialNumber: q.originSerialNumber || q.serialNumber
                    });
                });
            });
            // 严格按粉笔官方真题题号升序排列
            merged.sort((a, b) => (Number(a.serialNumber) || 0) - (Number(b.serialNumber) || 0));
            const compiledPaper = applyPaperOverrideToObj({
                ...meta,
                id: paperId,
                category: inferLegacyCategory(meta),
                questions: merged,
                total: merged.length,
                _loaded: true,
                _isBuiltin: true,
                _isCompiledRealPaper: true
            }, paperId);
            paperDataCache[paperId] = compiledPaper;
            allPapers[paperId] = compiledPaper;
            return compiledPaper;
        } catch (err) {
            console.error(`聚合真题套卷失败 [${paperId}]:`, err);
            return existing || null;
        }
    }

    if (!meta.dataFile) return existing || null;

    try {
        // 按 dataFile 缓存原始分片 JSON（同年份 A/B/C 或副省/地市/执法共用一份去重池文件，切换零二次请求）
        if (!window._gktRawFileCache) window._gktRawFileCache = {};
        let data = window._gktRawFileCache[meta.dataFile];
        if (!data) {
            const res = await fetch(meta.dataFile, { cache: 'no-cache' });
            if (!res.ok) throw new Error(`HTTP ${res.status} (${meta.dataFile})`);
            data = await res.json();
            window._gktRawFileCache[meta.dataFile] = data;
        }

        let rawQs = [];
        if (Array.isArray(data.questions)) {
            rawQs = data.questions;
        } else if (data.questionsById && data.paperDefs && data.paperDefs[paperId]) {
            // 按年份去重池（如 data/xingce/zhenti/gk_2026.json）：按原卷题号引用拼装，跨卷共享唯一题目 id
            const pDef = data.paperDefs[paperId];
            const matsById = data.materialsById || {};
            rawQs = (pDef.refs || []).map(ref => {
                const baseQ = data.questionsById[ref.id];
                if (!baseQ) return null;
                const hydrated = {
                    ...baseQ,
                    id: ref.id,
                    serialNumber: ref.serialNumber,
                    paperId: paperId,
                    module: ref.module || baseQ.module
                };
                if (ref.materialId && matsById[ref.materialId]) {
                    hydrated.material = matsById[ref.materialId];
                }
                return hydrated;
            }).filter(Boolean);
        } else if (Array.isArray(data.papers)) {
            // 申论真题集（data/shenlun/papers_zj.json）展平为可浏览题目列表，同时挂载材料
            let seq = 0;
            data.papers.forEach(sp => {
                (sp.questions || []).forEach(sq => {
                    seq++;
                    rawQs.push({
                        ...sq,
                        serialNumber: seq,
                        paperId: paperId,
                        material: sp.material ? { passageId: sp.id, text: sp.material, images: [] } : undefined
                    });
                });
            });
        }

        const normQs = rawQs.map((q, i) => normalizeQuestionSchema(q, meta, i + 1));
        const loadedPaper = applyPaperOverrideToObj({
            ...meta,
            id: paperId,
            category: inferLegacyCategory(meta),
            questions: normQs,
            total: normQs.length,
            _loaded: true,
            _isBuiltin: true
        }, paperId);
        paperDataCache[paperId] = loadedPaper;
        allPapers[paperId] = loadedPaper;
        return loadedPaper;
    } catch (err) {
        console.error(`按需加载题库分片失败 [${paperId}]:`, err);
        return existing || null;
    }
}

async function ensurePapersLoaded(paperIds) {
    const uniqueIds = [...new Set((paperIds || []).filter(Boolean))];
    await Promise.all(uniqueIds.map(pid => ensurePaperLoaded(pid)));
}

// 按需拉取知识点 / 申论素材 JSON（带内存缓存）
async function loadKnowledgeData(dataPath) {
    if (!dataPath) return null;
    if (knowledgeCache[dataPath]) return knowledgeCache[dataPath];
    try {
        const res = await fetch(dataPath, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        knowledgeCache[dataPath] = json;
        return json;
    } catch (e) {
        console.error('加载知识点数据失败:', dataPath, e);
        return null;
    }
}

// 按模块/学科/名师条件按需抽题引擎（供后续模块练题与抽卡使用）
async function queryQuestionsByFilter({ domain, module, subModule, teacherId, paperType } = {}) {
    const candidateIds = appCatalog
        .filter(c => (!c.sourcePapers || c.sourcePapers.length === 0)
            && (!domain || c.domain === domain)
            && (!teacherId || c.teacherId === teacherId)
            && (!paperType || c.paperType === paperType)
            && (!module || c.module === module || c.module === '综合'))
        .map(c => c.id);
    await ensurePapersLoaded(candidateIds);
    const out = [];
    candidateIds.forEach(pid => {
        const p = allPapers[pid];
        if (!p || !Array.isArray(p.questions)) return;
        p.questions.forEach(q => {
            if (domain && q.domain !== domain) return;
            if (module && q.module !== module) return;
            if (subModule && q.subModule !== subModule) return;
            if (teacherId && q.teacherId !== teacherId) return;
            if (paperType && q.paperType !== paperType) return;
            out.push(q);
        });
    });
    return out;
}

// 轻量错题指针清洗（剥离历史冗余 qObj，归位抽卡临时 ID）
function slimWrongRecord(w, fallbackKey) {
    if (!w || typeof w !== 'object') return null;
    let pid = w.paperId || (w.qObj && w.qObj.originPaperId) || '';
    let serial = Number(w.serialNumber || (w.qObj && (w.qObj.originSerialNumber || w.qObj.serialNumber))) || 0;

    if (pid === 'paper_card_draw') {
        pid = (w.qObj && w.qObj.originPaperId) || '';
        serial = Number(w.qObj && w.qObj.originSerialNumber) || 0;
        if (!pid || !serial || pid === 'paper_card_draw') return null;
    }

    if ((!pid || !serial) && fallbackKey) {
        const m = String(fallbackKey).match(/^(.+)_(\d+)$/);
        if (m) {
            if (!pid) pid = m[1];
            if (!serial) serial = Number(m[2]);
        }
    }
    if (!pid) return null;

    const id = (w.id && !String(w.id).startsWith('paper_card_draw_'))
        ? String(w.id)
        : (serial ? `${pid}_${serial}` : String(fallbackKey || ''));
    if (!id) return null;

    const lastWrongTime = Number(w.lastWrongTime) || 0;
    const deletedAt = w.deletedAt ? Number(w.deletedAt) : null;
    const updatedAt = Number(w.updatedAt) || Math.max(lastWrongTime, deletedAt || 0) || Date.now();

    return {
        id,
        paperId: pid,
        serialNumber: serial,
        wrongCount: Number(w.wrongCount) || 1,
        correctStreak: Number(w.correctStreak) || 0,
        mastered: !!w.mastered,
        lastWrongTime,
        updatedAt,
        ...(deletedAt ? { deletedAt } : {})
    };
}

function getQuestionByPointer(paperId, serialNumber, qid) {
    const p = allPapers[paperId];
    if (!p || !Array.isArray(p.questions)) return null;
    if (qid) {
        const byId = p.questions.find(q => q.id === qid);
        if (byId) return byId;
    }
    if (serialNumber) {
        const bySerial = p.questions.find(q => Number(q.serialNumber) === Number(serialNumber));
        if (bySerial) return bySerial;
    }
    return null;
}

// 初始化
let isAppBooting = true;
window.addEventListener('DOMContentLoaded', async () => {
    isAppBooting = true;
    cleanupLegacyZjStorageKeys();
    await GKTStore.initCustomPapersStorage();
    loadStorageData();
    initSyncKeyUI();
    await loadCoreMetadata();

    if (!allPapers[currentPaperId]) {
        currentPaperId = (appCatalog[0] && appCatalog[0].id) || Object.keys(allPapers)[0] || 'paper_29';
    }

    initPaperSelector();
    updateWrongBadge();
    if (typeof initUnifiedDomainHub === 'function') {
        await initUnifiedDomainHub();
    } else {
        await switchPaper(currentPaperId, false);
    }
    setupKeyboardListeners();
    initTouchSwipe();
    initDrawerSwipeClose();
    updateAutoJumpBtn();
    await fetchCloudProgressOnBoot(false);
    isAppBooting = false;
});

// 读取 localStorage 数据（仅读用户自定义试卷 + 轻量状态）
function loadStorageData() {
    try {
        // 同步空间码（开发分支默认隔离至 user_progress_v2_dev）
        const savedSyncKey = localStorage.getItem(STORAGE_KEY_SYNC_KEY);
        currentSyncKey = (savedSyncKey && savedSyncKey.trim()) ? savedSyncKey.trim() : DEFAULT_SYNC_KEY;

        // 仅读取用户自主导入的自定义试卷（优先从 IndexedDB 内存镜像缓存读取）
        const parsedPapers = GKTStore.readCustomPapersSnapshot() || {};
        customPapers = {};
        for (let k in parsedPapers) {
            if (k !== 'paper_card_draw' && parsedPapers[k] && Array.isArray(parsedPapers[k].questions)) {
                customPapers[k] = parsedPapers[k];
            }
        }

        // 用户作答与运行态
        const storedUserData = localStorage.getItem(STORAGE_KEY_DATA);
        if (storedUserData) {
            const parsed = JSON.parse(storedUserData);
            userAnswers = parsed.userAnswers || {};
            answerTimestamps = parsed.answerTimestamps || {};
            paperResetAt = parsed.paperResetAt || {};
            multiSubmitted = parsed.multiSubmitted || {};
            examSubmitted = parsed.examSubmitted || {};
            examRemainingTime = parsed.examRemainingTime || {};
            flaggedQuestions = parsed.flaggedQuestions || {};
            questionTimeSpent = parsed.questionTimeSpent || {};
            questionNotes = parsed.questionNotes || {};
            customTeachers = Array.isArray(parsed.customTeachers) ? parsed.customTeachers : [];
            practiceHistory = Array.isArray(parsed.practiceHistory) ? GKTStore.trimPracticeHistoryPerCategory(parsed.practiceHistory, 10, allPapers) : [];
            paperOverrides = (parsed.paperOverrides && typeof parsed.paperOverrides === 'object') ? parsed.paperOverrides : {};
            questionPatches = (parsed.questionPatches && typeof parsed.questionPatches === 'object') ? parsed.questionPatches : {};
            aiReviewReports = Array.isArray(parsed.aiReviewReports) ? parsed.aiReviewReports : [];
            if (localStorage.getItem('gongkaotong_autojump') !== null) {
                autoJumpOnCorrect = localStorage.getItem('gongkaotong_autojump') === 'true';
            }
            if (parsed.lastPaperId) {
                currentPaperId = parsed.lastPaperId;
            }
            if (parsed.lastMode) {
                currentMode = getSafePaperMode(parsed.lastMode, 'practice');
            }
        }

        // 全局错题池（自动瘦身清洗历史冗余 qObj 与抽卡临时 ID）
        const storedWrongs = localStorage.getItem(STORAGE_KEY_WRONGS);
        if (storedWrongs) {
            const rawWrongs = JSON.parse(storedWrongs) || {};
            globalWrongBank = {};
            let hadLegacyQObj = false;
            for (let k in rawWrongs) {
                const rawW = rawWrongs[k];
                if (rawW && rawW.qObj) hadLegacyQObj = true;
                const slim = slimWrongRecord(rawW, k);
                if (!slim) continue;
                const existing = globalWrongBank[slim.id];
                if (!existing || slim.updatedAt >= existing.updatedAt) {
                    globalWrongBank[slim.id] = slim;
                }
            }
            if (hadLegacyQObj) {
                try {
                    localStorage.setItem(STORAGE_KEY_WRONGS, JSON.stringify(globalWrongBank));
                } catch (e) {}
            }
        }
    } catch (e) {
        console.error('加载本地存储失败:', e);
        customPapers = {};
    }
}

// ========================================================
// 云端自动静默同步与实时持久化引擎（支持 KV 空间隔离与墓碑合并）
// ========================================================
let cloudSyncTimer = null;
let lastCloudSyncPayload = null;
let isCloudKvBound = true;

function sanitizeSyncKey(raw) {
    const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64);
    return cleaned || DEFAULT_SYNC_KEY;
}

function initSyncKeyUI() {
    const input = document.getElementById('input-sync-key');
    const hint = document.getElementById('sync-key-hint');
    if (input) input.value = currentSyncKey;
    if (hint) hint.innerText = `当前空间：${currentSyncKey}`;
}

async function updateSyncKey(rawKey, triggerSync = false) {
    const nextKey = sanitizeSyncKey(rawKey);
    currentSyncKey = nextKey;
    try {
        localStorage.setItem(STORAGE_KEY_SYNC_KEY, nextKey);
    } catch (e) {}
    initSyncKeyUI();
    lastCloudSyncPayload = null;
    if (triggerSync) {
        await manualTriggerCloudSync();
    }
}

function buildProgressApiUrl(extraQuery = '') {
    const q = `syncKey=${encodeURIComponent(currentSyncKey)}${extraQuery ? '&' + extraQuery : ''}`;
    return `/api/progress?${q}`;
}

function updateSyncIndicator(status, text) {
    const btn = document.getElementById('btn-cloud-sync');
    const txt = document.getElementById('cloud-sync-text');
    if (!btn || !txt) return;
    btn.className = 'btn btn-sm btn-cloud-sync ' + status;
    txt.innerText = text;
}

function getSlimWrongsMap() {
    const slimWrongs = {};
    for (let k in globalWrongBank) {
        const s = slimWrongRecord(globalWrongBank[k], k);
        if (s) slimWrongs[s.id] = s;
    }
    return slimWrongs;
}

function triggerAutoCloudSync() {
    // 仅本地模式开启时严禁向 /api/progress 发送任何请求
    if (typeof isLocalOnlyMode === 'function' && isLocalOnlyMode()) {
        updateSyncIndicator('offline', '仅本地');
        return;
    }
    // 核心防覆盖锁：页面刚打开尚未从云端拉取完成前，绝不允许把新设备本地空数据推上云端覆盖！
    if (isAppBooting) return;
    if (cloudSyncTimer) clearTimeout(cloudSyncTimer);
    cloudSyncTimer = setTimeout(async () => {
        try {
            updateSyncIndicator('syncing', '同步中');
            const latestSnap = GKTStore.readUserDataSnapshot();
            const slimWrongs = getSlimWrongsMap();
            const fingerprint = JSON.stringify({ d: latestSnap, w: slimWrongs, k: currentSyncKey });
            if (fingerprint === lastCloudSyncPayload && isCloudKvBound) {
                updateSyncIndicator('synced', '已同步');
                return;
            }
            const resData = await GKTStore.pushCloudProgress({
                globalWrongBank: slimWrongs,
                lastPaperId: currentPaperId,
                lastMode: getSafePaperMode(currentMode, 'practice')
            }, currentSyncKey);
            if (resData && resData._localOnlyBlocked) {
                updateSyncIndicator('offline', '仅本地');
            } else if (resData && resData.success !== false && resData.kvBound !== false) {
                isCloudKvBound = true;
                lastCloudSyncPayload = fingerprint;
                updateSyncIndicator('synced', '已同步');
            } else if (resData && resData.kvBound === false) {
                isCloudKvBound = false;
                updateSyncIndicator('offline', '仅本地');
            } else {
                updateSyncIndicator('offline', '同步失败');
            }
        } catch (e) {
            updateSyncIndicator('offline', '仅本地');
        }
    }, 450);
}

async function manualTriggerCloudSync() {
    if (typeof isLocalOnlyMode === 'function' && isLocalOnlyMode()) {
        updateSyncIndicator('offline', '仅本地');
        alert('当前已开启「仅本地模式」，已拦截云端同步请求。如需同步请前往「个人中心」关闭仅本地模式。');
        return;
    }
    updateSyncIndicator('syncing', '同步中');
    try {
        // 先从云端拉取一次做全字段双向合并（保持当前题号不跳回第 1 题），再通过 GKTStore 推送最新全量快照
        await fetchCloudProgressOnBoot(true);
        const slimWrongs = getSlimWrongsMap();
        const resData = await GKTStore.pushCloudProgress({
            globalWrongBank: slimWrongs,
            lastPaperId: currentPaperId,
            lastMode: getSafePaperMode(currentMode, 'practice')
        }, currentSyncKey);
        if (resData && resData.success !== false && resData.kvBound !== false) {
            isCloudKvBound = true;
            lastCloudSyncPayload = JSON.stringify({ d: GKTStore.readUserDataSnapshot(), w: slimWrongs, k: currentSyncKey });
            updateSyncIndicator('synced', '已同步');
            let totalAnsCnt = 0;
            for (let p in userAnswers) totalAnsCnt += Object.keys(userAnswers[p] || {}).length;
            const totalWrongCnt = getActiveWrongsList().length;
            alert(`多设备云端进度双向同步成功！\n同步空间：${currentSyncKey}\n当前云端已保存：${totalAnsCnt} 道作答记录、${totalWrongCnt} 道错题。`);
        } else if (resData && resData.kvBound === false) {
            isCloudKvBound = false;
            updateSyncIndicator('offline', '仅本地');
            alert('当前 Cloudflare Worker 尚未绑定 KV 云数据库 (PROGRESS_KV)，数据仅保存在本机浏览器。');
        } else {
            updateSyncIndicator('offline', '同步失败');
            alert('云端同步暂时失败：' + ((resData && resData.error) || '网络异常') + '，数据已安全保存在本地。');
        }
    } catch (e) {
        updateSyncIndicator('offline', '仅本地');
        alert('当前为离线/本地模式或请求超时（' + (e.message || '网络异常') + '），数据已安全保存在本机浏览器。');
    }
}

async function fetchCloudProgressOnBoot(preservePosition = false) {
    if (typeof isLocalOnlyMode === 'function' && isLocalOnlyMode()) {
        updateSyncIndicator('offline', '仅本地');
        return;
    }
    try {
        const res = await fetch(buildProgressApiUrl('t=' + Date.now()), {
            method: 'GET',
            cache: 'no-store',
            headers: {
                'Cache-Control': 'no-cache',
                'X-Sync-Key': currentSyncKey
            }
        });
        if (!res.ok) {
            updateSyncIndicator('offline', '仅本地');
            return;
        }
        const result = await res.json().catch(() => null);
        if (!result || result.kvBound === false) {
            isCloudKvBound = false;
            updateSyncIndicator('offline', '仅本地');
            return;
        }
        isCloudKvBound = true;

        const hasRemotePayload = !!(result.userAnswers || result.globalWrongBank || result.questionNotes || result.paperResetAt
            || (Array.isArray(result.customTeachers) && result.customTeachers.length > 0)
            || (Array.isArray(result.practiceHistory) && result.practiceHistory.length > 0)
            || (result.paperOverrides && Object.keys(result.paperOverrides).length > 0)
            || (result.questionPatches && Object.keys(result.questionPatches).length > 0)
            || (Array.isArray(result.aiReviewReports) && result.aiReviewReports.length > 0));
        if (hasRemotePayload) {
            let merged = false;
            const remoteResetMap = result.paperResetAt || {};
            const remoteAnsTsMap = result.answerTimestamps || {};

            // 1. 优先合并试卷重置墓碑（resetAt）：若远端重置时间晚于本地，清理本地该试卷旧数据
            const allPids = new Set([
                ...Object.keys(paperResetAt),
                ...Object.keys(remoteResetMap),
                ...Object.keys(result.userAnswers || {}),
                ...Object.keys(userAnswers)
            ]);

            allPids.forEach(pid => {
                const localReset = Number(paperResetAt[pid]) || 0;
                const remoteReset = Number(remoteResetMap[pid]) || 0;
                const effectiveReset = Math.max(localReset, remoteReset);

                if (remoteReset > localReset) {
                    paperResetAt[pid] = remoteReset;
                    // 清理早于 remoteReset 的本地作答记录
                    if (userAnswers[pid]) {
                        for (let q in userAnswers[pid]) {
                            const lts = Number((answerTimestamps[pid] && answerTimestamps[pid][q]) || 0);
                            if (lts <= remoteReset) {
                                delete userAnswers[pid][q];
                                if (multiSubmitted[pid]) delete multiSubmitted[pid][q];
                                if (questionTimeSpent[pid]) delete questionTimeSpent[pid][q];
                                if (answerTimestamps[pid]) delete answerTimestamps[pid][q];
                            }
                        }
                    }
                    flaggedQuestions[pid] = {};
                    examSubmitted[pid] = false;
                    merged = true;
                }

                // 2. 合并单题作答（按 updatedAt 时间戳，忽略早于 effectiveReset 的旧作答）
                const rAnsObj = (result.userAnswers && result.userAnswers[pid]) || {};
                const rTsObj = remoteAnsTsMap[pid] || {};
                if (!userAnswers[pid]) userAnswers[pid] = {};
                if (!answerTimestamps[pid]) answerTimestamps[pid] = {};
                if (!multiSubmitted[pid]) multiSubmitted[pid] = {};

                for (let q in rAnsObj) {
                    const rVal = rAnsObj[q];
                    const rTs = Number(rTsObj[q]) || 0;
                    const lVal = userAnswers[pid][q];
                    const lTs = Number(answerTimestamps[pid][q]) || 0;

                    // 若该卷发生过更晚的重置，忽略早于重置时间的远端旧答案
                    if (effectiveReset > 0 && rTs > 0 && rTs <= effectiveReset) continue;
                    if (localReset > remoteReset && rTs === 0) continue;

                    const hasLocalVal = Array.isArray(lVal) && lVal.length > 0;
                    const hasRemoteVal = Array.isArray(rVal) && rVal.length > 0;

                    if (rTs > lTs) {
                        if (hasRemoteVal) {
                            userAnswers[pid][q] = rVal;
                        } else {
                            delete userAnswers[pid][q];
                        }
                        answerTimestamps[pid][q] = rTs;
                        if (result.multiSubmitted && result.multiSubmitted[pid] && result.multiSubmitted[pid][q] !== undefined) {
                            multiSubmitted[pid][q] = result.multiSubmitted[pid][q];
                        }
                        merged = true;
                    } else if (rTs === lTs && !hasLocalVal && hasRemoteVal) {
                        userAnswers[pid][q] = rVal;
                        merged = true;
                    }
                }
            });

            if (result.multiSubmitted) {
                for (let pid in result.multiSubmitted) {
                    if ((Number(paperResetAt[pid]) || 0) > (Number(remoteResetMap[pid]) || 0)) continue;
                    if (!multiSubmitted[pid]) multiSubmitted[pid] = {};
                    for (let q in result.multiSubmitted[pid]) {
                        if (result.multiSubmitted[pid][q] && !multiSubmitted[pid][q]) {
                            multiSubmitted[pid][q] = true;
                            merged = true;
                        }
                    }
                }
            }

            if (result.examSubmitted) {
                for (let pid in result.examSubmitted) {
                    if ((Number(paperResetAt[pid]) || 0) > (Number(remoteResetMap[pid]) || 0)) continue;
                    if (result.examSubmitted[pid] && !examSubmitted[pid]) {
                        examSubmitted[pid] = true;
                        merged = true;
                    }
                }
            }

            // 3. 合并轻量错题本（按 updatedAt 时间戳，正确同步 mastered / deletedAt 墓碑）
            if (result.globalWrongBank) {
                for (let k in result.globalWrongBank) {
                    const cw = slimWrongRecord(result.globalWrongBank[k], k);
                    if (!cw) continue;
                    const lw = globalWrongBank[cw.id];
                    if (!lw) {
                        globalWrongBank[cw.id] = cw;
                        merged = true;
                    } else {
                        const lUpd = Number(lw.updatedAt || lw.lastWrongTime || 0);
                        const cUpd = Number(cw.updatedAt || cw.lastWrongTime || 0);
                        if (cUpd > lUpd) {
                            globalWrongBank[cw.id] = cw;
                            merged = true;
                        }
                    }
                }
            }

            if (result.flaggedQuestions) {
                for (let pid in result.flaggedQuestions) {
                    if ((Number(paperResetAt[pid]) || 0) > (Number(remoteResetMap[pid]) || 0)) continue;
                    if (!flaggedQuestions[pid]) flaggedQuestions[pid] = {};
                    for (let q in result.flaggedQuestions[pid]) {
                        if (result.flaggedQuestions[pid][q] && !flaggedQuestions[pid][q]) {
                            flaggedQuestions[pid][q] = true;
                            merged = true;
                        }
                    }
                }
            }

            if (result.questionNotes) {
                for (let pid in result.questionNotes) {
                    if (!questionNotes[pid]) questionNotes[pid] = {};
                    for (let q in result.questionNotes[pid]) {
                        if (!questionNotes[pid][q] || (!questionNotes[pid][q].note && (!questionNotes[pid][q].tags || questionNotes[pid][q].tags.length === 0))) {
                            questionNotes[pid][q] = result.questionNotes[pid][q];
                            merged = true;
                        }
                    }
                }
            }

            if (Array.isArray(result.customTeachers) && result.customTeachers.length > 0) {
                const localMap = {};
                customTeachers.forEach(t => { if (t && t.id) localMap[t.id] = t; });
                result.customTeachers.forEach(rt => {
                    if (!rt || !rt.id) return;
                    const lt = localMap[rt.id];
                    if (!lt || (Number(rt.updatedAt) || 0) > (Number(lt.updatedAt) || 0)) {
                        localMap[rt.id] = rt;
                        merged = true;
                    }
                });
                customTeachers = Object.values(localMap);
            }

            if (Array.isArray(result.practiceHistory) && result.practiceHistory.length > 0) {
                const hMap = {};
                (practiceHistory || []).forEach(h => { if (h && h.key) hMap[h.key] = h; });
                result.practiceHistory.forEach(rh => {
                    if (!rh || !rh.key) return;
                    const lh = hMap[rh.key];
                    if (!lh || (Number(rh.updatedAt) || 0) > (Number(lh.updatedAt) || 0)) {
                        hMap[rh.key] = rh;
                        merged = true;
                    }
                });
                practiceHistory = GKTStore.trimPracticeHistoryPerCategory(Object.values(hMap), 10, allPapers);
            }

            if (result.paperOverrides && typeof result.paperOverrides === 'object') {
                for (let pid in result.paperOverrides) {
                    const rov = result.paperOverrides[pid];
                    const lov = paperOverrides[pid];
                    if (rov && (!lov || (Number(rov.updatedAt) || 0) > (Number(lov.updatedAt) || 0))) {
                        paperOverrides[pid] = rov;
                        if (allPapers[pid]) allPapers[pid] = applyPaperOverrideToObj(allPapers[pid], pid);
                        merged = true;
                    }
                }
            }

            if (result.questionPatches && typeof result.questionPatches === 'object') {
                for (let pk in result.questionPatches) {
                    const rp = result.questionPatches[pk];
                    const lp = questionPatches[pk];
                    if (rp && (!lp || (Number(rp.updatedAt) || 0) > (Number(lp.updatedAt) || 0))) {
                        questionPatches[pk] = rp;
                        merged = true;
                    }
                }
            }

            if (Array.isArray(result.aiReviewReports) && result.aiReviewReports.length > 0) {
                const rMap = {};
                (aiReviewReports || []).forEach(r => { if (r && r.id) rMap[r.id] = r; });
                result.aiReviewReports.forEach(rr => {
                    if (!rr || !rr.id) return;
                    const lr = rMap[rr.id];
                    if (!lr || (Number(rr.updatedAt) || 0) > (Number(lr.updatedAt) || 0)) {
                        rMap[rr.id] = rr;
                        merged = true;
                    }
                });
                aiReviewReports = Object.values(rMap).sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
            }

            if (result.questionTimeSpent) {
                for (let pid in result.questionTimeSpent) {
                    if ((Number(paperResetAt[pid]) || 0) > (Number(remoteResetMap[pid]) || 0)) continue;
                    if (!questionTimeSpent[pid]) questionTimeSpent[pid] = {};
                    for (let s in result.questionTimeSpent[pid]) {
                        if (!questionTimeSpent[pid][s]) {
                            questionTimeSpent[pid][s] = result.questionTimeSpent[pid][s];
                            merged = true;
                        }
                    }
                }
            }

            // 如果当前设备本地是空的，自动无缝切换到云端最后刷的那套试卷和模式
            const localHadData = !!localStorage.getItem(STORAGE_KEY_DATA);
            let switchedPaperFromCloud = false;
            if (!preservePosition && !localHadData && result.lastPaperId && allPapers[result.lastPaperId]) {
                currentPaperId = result.lastPaperId;
                if (result.lastMode) currentMode = getSafePaperMode(result.lastMode, 'practice');
                switchedPaperFromCloud = true;
                merged = true;
            }

            // 统一通过 GKTStore.mergeCloudProgress 合并 studyHub / dailyActivity / profile* / customTeachers 等全量字段，严禁丢失新字段
            const latestBeforeMerge = GKTStore.readUserDataSnapshot();
            const fullMergeRes = GKTStore.mergeCloudProgress(latestBeforeMerge, result);
            if (fullMergeRes.changed) merged = true;

            if (merged) {
                try {
                    const mergedFull = GKTStore.saveUserDataPatch({
                        ...fullMergeRes.data,
                        userAnswers,
                        answerTimestamps,
                        paperResetAt,
                        multiSubmitted,
                        examSubmitted,
                        examRemainingTime,
                        flaggedQuestions,
                        questionTimeSpent,
                        questionNotes,
                        customTeachers: GKTStore._mergeByIdList(fullMergeRes.data.customTeachers, customTeachers),
                        practiceHistory: GKTStore.trimPracticeHistoryPerCategory(practiceHistory || [], 10, allPapers),
                        paperOverrides,
                        questionPatches,
                        aiReviewReports,
                        lastPaperId: currentPaperId,
                        lastMode: getSafePaperMode(currentMode, 'practice')
                    });
                    customTeachers = mergedFull.customTeachers;
                    globalWrongBank = GKTStore.mergeWrongsIntoStorage(globalWrongBank);
                } catch (e) {
                    console.error('云同步落盘失败:', e);
                }

                initPaperSelector();
                updateWrongBadge();

                // 若当前停留在首页大厅，仅刷新首页大厅统计与历史，绝不在首页渲染题目 DOM
                if (typeof activeAppView !== 'undefined' && activeAppView === 'home') {
                    if (typeof renderHomeHubView === 'function') await renderHomeHubView();
                } else {
                    if (switchedPaperFromCloud) {
                        await ensurePaperLoaded(currentPaperId);
                    }
                    if (currentMode === 'wrong') {
                        await ensureWrongPapersLoaded();
                    }
                    const sel = document.getElementById('paper-selector');
                    if (sel) sel.value = currentPaperId;

                    if (preservePosition) {
                        const qs = getQuestions();
                        const keptIdx = Math.min(Math.max(1, currentQuestionIndex), Math.max(1, qs.length));
                        currentQuestionIndex = keptIdx;
                        renderQuestions();
                        renderSheet();
                        updateFocusCard(keptIdx, false);
                    } else {
                        await switchMode(currentMode);
                    }
                }
            }
            lastCloudSyncPayload = JSON.stringify(GKTStore.readUserDataSnapshot());
        }
        updateSyncIndicator('synced', '已同步');
    } catch (e) {
        updateSyncIndicator('offline', '仅本地');
    }
}

// 写入前统一通过 GKTStore.saveUserDataPatch 与 mergeWrongsIntoStorage 安全合并，防多标签页互盖；写入失败明确告警
let _lastQuotaAlertAt = 0;
function persistUserData() {
    try {
        const saved = GKTStore.saveUserDataPatch((latest) => {
            if (latest.paperOverrides && typeof latest.paperOverrides === 'object') {
                for (const pid in latest.paperOverrides) {
                    const lv = latest.paperOverrides[pid];
                    const mv = paperOverrides[pid];
                    if (lv && (!mv || (Number(lv.updatedAt) || 0) > (Number(mv.updatedAt) || 0))) {
                        paperOverrides[pid] = lv;
                    }
                }
            }
            if (latest.questionPatches && typeof latest.questionPatches === 'object') {
                for (const pk in latest.questionPatches) {
                    const lv = latest.questionPatches[pk];
                    const mv = questionPatches[pk];
                    if (lv && (!mv || (Number(lv.updatedAt) || 0) > (Number(mv.updatedAt) || 0))) {
                        questionPatches[pk] = lv;
                    }
                }
            }
            if (Array.isArray(latest.aiReviewReports) && latest.aiReviewReports.length > aiReviewReports.length) {
                aiReviewReports = latest.aiReviewReports;
            }
            return {
                userAnswers,
                answerTimestamps,
                paperResetAt,
                multiSubmitted,
                examSubmitted,
                examRemainingTime,
                flaggedQuestions,
                questionTimeSpent,
                questionNotes,
                customTeachers,
                practiceHistory: GKTStore.trimPracticeHistoryPerCategory(practiceHistory || [], 10, allPapers),
                paperOverrides,
                questionPatches,
                aiReviewReports,
                lastPaperId: currentPaperId,
                lastMode: getSafePaperMode(currentMode, 'practice')
            };
        });
        if (saved && Array.isArray(saved.customTeachers)) {
            customTeachers = saved.customTeachers;
        }
        globalWrongBank = GKTStore.mergeWrongsIntoStorage(globalWrongBank);
        updateWrongBadge();
        triggerAutoCloudSync();
    } catch (e) {
        console.error('保存本地存储失败:', e);
        const now = Date.now();
        if (now - _lastQuotaAlertAt > 15000) {
            _lastQuotaAlertAt = now;
            const isQuota = e && (e.name === 'QuotaExceededError' || e.code === 22);
            alert(isQuota
                ? '警告：浏览器本地存储空间（5MB）已满，当前进度未能写入！请前往「个人中心 → 同步与备份」导出全量备份，或在「题库管理」清理大体积自定义试卷。'
                : '警告：保存本地数据失败（' + (e.message || '未知错误') + '），请注意备份当前进度。');
        }
    }
}

window.addEventListener('gkt-custom-papers-updated', () => {
    const latestCustom = GKTStore.readCustomPapersSnapshot() || {};
    const catalogIds = new Set((appCatalog || []).map(c => c.id));
    // 同步清理已删除的自定义试卷
    for (const pid of Object.keys(customPapers)) {
        if (!latestCustom[pid] && !catalogIds.has(pid)) {
            delete allPapers[pid];
        }
    }
    customPapers = {};
    for (const pid in latestCustom) {
        if (latestCustom[pid] && latestCustom[pid].id && pid !== 'paper_card_draw') {
            customPapers[pid] = latestCustom[pid];
            allPapers[pid] = applyPaperOverrideToObj({ ...latestCustom[pid], _loaded: true, _isCustom: true }, pid);
        }
    }
    if (typeof activeAppView !== 'undefined' && activeAppView === 'home' && typeof renderHomeHubView === 'function') {
        renderHomeHubView();
    }
});

// 跨标签页同步：当 study.html / manage.html / profile.html / review.html 更新数据时，静默刷新内存共享资产与首页多维筛选
window.addEventListener('storage', (ev) => {
    if (!ev || !ev.key) return;
    if (ev.key === STORAGE_KEY_DATA) {
        const latest = GKTStore.readUserDataSnapshot();
        customTeachers = Array.isArray(latest.customTeachers) ? latest.customTeachers : customTeachers;
        paperOverrides = latest.paperOverrides || paperOverrides;
        questionPatches = latest.questionPatches || questionPatches;
        aiReviewReports = Array.isArray(latest.aiReviewReports) ? latest.aiReviewReports : aiReviewReports;
        for (const pid in allPapers) {
            if (allPapers[pid] && !allPapers[pid]._isVirtualFilter && pid !== 'paper_card_draw') {
                allPapers[pid] = applyPaperOverrideToObj(allPapers[pid], pid);
            }
        }
        if (typeof activeAppView !== 'undefined' && activeAppView === 'home' && typeof renderHomeHubView === 'function') {
            renderHomeHubView();
        }
        if (typeof aiTutorState !== 'undefined' && aiTutorState.open) {
            refreshAiTutorDrawerUI();
        }
    } else if (ev.key === STORAGE_KEY_WRONGS) {
        globalWrongBank = GKTStore.readWrongsSnapshot();
        updateWrongBadge();
    }
});

// 刷题模式双计时方式（累加计时 + 倒计时，默认均关闭，可单选或同时开启）
let practiceCountupEnabled = localStorage.getItem('practice_countup_enabled') === '1';
let practiceCountdownEnabled = localStorage.getItem('practice_countdown_enabled') === '1';
let practiceCountdownDuration = Math.max(10, parseInt(localStorage.getItem('practice_countdown_duration') || '50', 10) || 50);
let practiceCountdownRemaining = practiceCountdownDuration;
let liveQuestionTimer = null;
let practiceCountdownInterval = null;

function isSprintCardDrawPaper() {
    const curPaper = allPapers[currentPaperId];
    return !!(curPaper && curPaper.isCardDraw && curPaper.cardDrawMode === 'exam');
}

function isTimerAllowedMode() {
    if (currentMode === 'practice') return true;
    if (currentMode === 'exam' && !examSubmitted[currentPaperId]) return true;
    return false;
}

function shouldRunPracticeCountup() {
    if (typeof activeAppView !== 'undefined' && activeAppView !== 'practice') return false;
    if (isAnyModalOrDrawerOpen()) return false;
    if (!isTimerAllowedMode()) return false;
    if (!practiceCountupEnabled) return false;
    if (isSprintCardDrawPaper()) return false;
    return true;
}

function shouldRunPracticeCountdown() {
    if (typeof activeAppView !== 'undefined' && activeAppView !== 'practice') return false;
    if (isAnyModalOrDrawerOpen()) return false;
    if (!isTimerAllowedMode()) return false;
    if (!practiceCountdownEnabled) return false;
    if (isSprintCardDrawPaper()) return false;
    return true;
}

function toggleNavTimerPopover(e) {
    if (e) e.stopPropagation();
    const pop = document.getElementById('nav-timer-popover');
    if (!pop) return;
    if (typeof closeNavSettingsPopover === 'function') closeNavSettingsPopover();
    pop.classList.toggle('open');
    updatePracticeTimerUI();
}

function closeNavTimerPopover() {
    const pop = document.getElementById('nav-timer-popover');
    if (pop) pop.classList.remove('open');
}

if (typeof document !== 'undefined') {
    document.addEventListener('click', (e) => {
        const wrap = document.getElementById('nav-timer-wrap');
        if (wrap && !wrap.contains(e.target)) {
            closeNavTimerPopover();
        }
    });
}

function updatePracticeTimerUI() {
    const anyOn = practiceCountupEnabled || practiceCountdownEnabled;
    ['switch-practice-countup', 'switch-settings-countup'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('on', practiceCountupEnabled);
    });
    ['switch-practice-countdown', 'switch-settings-countdown'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('on', practiceCountdownEnabled);
    });

    document.querySelectorAll('.timer-dur-pill').forEach(btn => {
        btn.classList.toggle('active', Number(btn.dataset.sec) === practiceCountdownDuration);
    });

    const navWrap = document.getElementById('nav-timer-wrap');
    if (navWrap) {
        navWrap.style.display = (currentMode === 'practice' || currentMode === 'exam') ? 'inline-flex' : 'none';
    }

    const navBtn = document.getElementById('btn-nav-practice-timer');
    const navTxt = document.getElementById('nav-practice-timer-text');
    if (navBtn) {
        navBtn.classList.toggle('active', anyOn);
        navBtn.classList.remove('urgent');
    }
    if (navTxt) {
        if (!anyOn) {
            navTxt.innerText = '⏱️ 计时：关';
        } else if (practiceCountupEnabled && practiceCountdownEnabled) {
            navTxt.innerText = '⏱️ 累加 + 倒计时';
        } else if (practiceCountupEnabled) {
            navTxt.innerText = '⏱️ 累加计时';
        } else {
            navTxt.innerText = '⏳ 倒计时';
        }
    }

    const navExamEl = document.getElementById('nav-exam-timer');
    if (navExamEl) {
        navExamEl.style.display = (currentMode === 'exam') ? 'inline-flex' : 'none';
    }

    const mTimerBox = document.querySelector('.m-timer-box');
    if (mTimerBox) {
        const showMobileTimer = (currentMode === 'exam') || (currentMode === 'practice' && anyOn);
        mTimerBox.style.display = showMobileTimer ? 'flex' : 'none';
        mTimerBox.style.visibility = showMobileTimer ? 'visible' : 'hidden';
    }
}

function togglePracticeCountup() {
    practiceCountupEnabled = !practiceCountupEnabled;
    localStorage.setItem('practice_countup_enabled', practiceCountupEnabled ? '1' : '0');
    if (practiceCountupEnabled) {
        startLiveQuestionTimer();
    } else {
        stopLiveQuestionTimer();
    }
    updatePracticeTimerUI();
    if (typeof activeAppView === 'undefined' || activeAppView === 'practice') {
        renderQuestions();
    }
}

function togglePracticeCountdown() {
    practiceCountdownEnabled = !practiceCountdownEnabled;
    localStorage.setItem('practice_countdown_enabled', practiceCountdownEnabled ? '1' : '0');
    practiceCountdownRemaining = practiceCountdownDuration;
    updatePracticeTimerUI();
    if (typeof activeAppView === 'undefined' || activeAppView === 'practice') {
        renderQuestions();
        if (practiceCountdownEnabled) {
            startPracticeCountdown(true);
        } else {
            stopPracticeCountdown();
        }
    }
    updateMobileUI();
}

function setPracticeCountdownDuration(sec) {
    practiceCountdownDuration = Math.max(10, Number(sec) || 50);
    localStorage.setItem('practice_countdown_duration', String(practiceCountdownDuration));
    practiceCountdownRemaining = practiceCountdownDuration;
    updatePracticeTimerUI();
    if (typeof activeAppView === 'undefined' || activeAppView === 'practice') {
        renderQuestions();
        if (practiceCountdownEnabled) {
            startPracticeCountdown(true);
        }
    }
}

function updateQuestionCountdownBarUI(displayIdx, sec) {
    const textEl = document.getElementById(`q-countdown-text-${displayIdx}`);
    const fillEl = document.getElementById(`q-countdown-fill-${displayIdx}`);
    const toastEl = document.getElementById(`q-countdown-toast-${displayIdx}`);
    if (!textEl || !fillEl) return;

    const safeSec = Math.max(0, Number(sec) || 0);
    textEl.innerText = safeSec <= 0 ? '已超时' : `${safeSec}s`;
    const pct = Math.max(0, Math.min(100, (safeSec / practiceCountdownDuration) * 100));
    fillEl.style.width = `${pct}%`;

    const isUrgent = safeSec <= 5;
    textEl.classList.toggle('urgency', isUrgent);
    fillEl.classList.toggle('urgency', isUrgent);
    if (toastEl) {
        toastEl.style.display = isUrgent ? 'inline-block' : 'none';
        toastEl.innerText = safeSec <= 0 ? '⏰ 已到单题限时' : '⚠️ 即将超时，注意节奏';
    }
}

function startPracticeCountdown(resetSec = true) {
    stopPracticeCountdown();
    if (!shouldRunPracticeCountdown()) return;

    const questions = getQuestions();
    const curQ = questions && questions[currentQuestionIndex - 1];
    if (curQ && isQuestionAnswered(curQ, currentPaperId)) {
        updateQuestionCountdownBarUI(currentQuestionIndex, practiceCountdownRemaining);
        return;
    }

    if (resetSec) {
        practiceCountdownRemaining = practiceCountdownDuration;
    }
    updateQuestionCountdownBarUI(currentQuestionIndex, practiceCountdownRemaining);

    practiceCountdownInterval = setInterval(() => {
        if (!shouldRunPracticeCountdown()) {
            stopPracticeCountdown();
            return;
        }
        if (typeof document !== 'undefined' && (document.hidden || (document.hasFocus && !document.hasFocus()))) {
            return;
        }
        const qs = getQuestions();
        const q = qs && qs[currentQuestionIndex - 1];
        if (q && isQuestionAnswered(q, currentPaperId)) {
            stopPracticeCountdown();
            return;
        }
        if (practiceCountdownRemaining > 0) {
            practiceCountdownRemaining--;
            updateQuestionCountdownBarUI(currentQuestionIndex, practiceCountdownRemaining);
            if (practiceCountdownRemaining <= 5 && practiceCountdownRemaining > 0) {
                if (typeof playUrgencyBeep === 'function') playUrgencyBeep();
            }
            if (practiceCountdownRemaining === 0) {
                if (typeof playUrgencyBeep === 'function') playUrgencyBeep();
                stopPracticeCountdown();
            }
        }
    }, 1000);
}

function stopPracticeCountdown() {
    if (practiceCountdownInterval) {
        clearInterval(practiceCountdownInterval);
        practiceCountdownInterval = null;
    }
}

function startLiveQuestionTimer() {
    stopLiveQuestionTimer();
    if (!shouldRunPracticeCountup()) return;
    liveQuestionTimer = setInterval(tickCurrentQuestionTimer, 1000);
}

function stopLiveQuestionTimer() {
    if (liveQuestionTimer) {
        clearInterval(liveQuestionTimer);
        liveQuestionTimer = null;
    }
}

function isAnyModalOrDrawerOpen() {
    const ids = ['score-modal', 'paper-modal', 'teacher-modal', 'card-draw-modal', 'pdf-export-modal'];
    for (let id of ids) {
        const el = document.getElementById(id);
        if (el && el.style.display === 'flex') return true;
    }
    const drawer = document.getElementById('mobile-drawer');
    if (drawer && drawer.classList.contains('open')) return true;
    const lightbox = document.getElementById('image-lightbox-modal');
    if (lightbox && lightbox.classList.contains('active')) return true;
    return false;
}

// 全局只注册一次页面可见性与焦点监听，严格区分考试倒计时与刷题双计时
if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            stopLiveQuestionTimer();
            stopPracticeCountdown();
            stopTimer();
        } else {
            resumeTimersIfAllowed();
        }
    });
}
if (typeof window !== 'undefined') {
    window.addEventListener('blur', () => {
        stopLiveQuestionTimer();
        stopPracticeCountdown();
    });
    window.addEventListener('focus', () => {
        if (shouldRunPracticeCountup()) startLiveQuestionTimer();
        if (shouldRunPracticeCountdown()) startPracticeCountdown(false);
    });
}

function resumeTimersIfAllowed() {
    if ((typeof activeAppView !== 'undefined' && activeAppView !== 'practice') || isAnyModalOrDrawerOpen()) return;
    if (currentMode === 'exam') {
        if (!examSubmitted[currentPaperId]) {
            startTimer();
            if (shouldRunPracticeCountup()) startLiveQuestionTimer();
            if (shouldRunPracticeCountdown()) startPracticeCountdown(false);
        }
        return;
    }
    if (currentMode === 'practice') {
        stopTimer();
        if (shouldRunPracticeCountup()) startLiveQuestionTimer();
        if (shouldRunPracticeCountdown()) startPracticeCountdown(false);
        if (isSprintCardDrawPaper()) {
            const questions = getQuestions();
            const curQ = questions && questions[currentQuestionIndex - 1];
            if (curQ && !isQuestionAnswered(curQ, currentPaperId)) {
                startSprintCountdown(currentQuestionIndex);
            }
        }
        return;
    }
    stopTimer();
    stopLiveQuestionTimer();
    stopPracticeCountdown();
}

function getEffectiveTimeTarget(q) {
    if (!q) return { pid: currentPaperId, serial: 1 };
    const curPaper = allPapers[currentPaperId];
    if (currentMode === 'wrong' || (curPaper && curPaper.isCardDraw)) {
        return { pid: getOriginPaperId(q), serial: getOriginSerial(q) };
    }
    return { pid: currentPaperId, serial: q.serialNumber };
}

function isQuestionAnswered(q, paperId) {
    if (!q || !paperId) return false;
    const s = q.serialNumber;
    if (examSubmitted[paperId]) return true;

    const curAns = (userAnswers[paperId] && userAnswers[paperId][s]) || [];
    if (!q.is_multi) {
        return curAns.length > 0;
    } else {
        if (currentMode === 'practice' || currentMode === 'wrong') {
            return !!(multiSubmitted[paperId] && multiSubmitted[paperId][s]);
        } else {
            return curAns.length > 0;
        }
    }
}

function tickCurrentQuestionTimer() {
    // 离开页面、锁屏或切换后台时停止增加时间
    if (typeof document !== 'undefined' && (document.hidden || (document.hasFocus && !document.hasFocus()))) {
        return;
    }

    // 仅刷题模式且用户主动开启累加计时时才运行
    if (!shouldRunPracticeCountup()) {
        stopLiveQuestionTimer();
        return;
    }

    const questions = getQuestions();
    if (!questions || questions.length === 0) return;
    if (currentQuestionIndex < 1 || currentQuestionIndex > questions.length) return;
    const q = questions[currentQuestionIndex - 1];
    if (!q) return;

    // 核心修复：如果用户已经作答选完了，立刻停止计时！永久锁定该题作答实际耗时，不再继续跑秒
    if (isQuestionAnswered(q, currentPaperId)) {
        return;
    }

    // 抽卡模式下同步归属到原题耗时，同时保持当前抽卡视图可见
    const target = getEffectiveTimeTarget(q);
    if (!questionTimeSpent[target.pid]) {
        questionTimeSpent[target.pid] = {};
    }
    const cur = questionTimeSpent[target.pid][target.serial] || 0;

    // 超过 5 分钟 (300 秒) 以上停止计时，不再增加时间
    if (cur >= 300) {
        return;
    }

    const nextTime = cur + 1;
    questionTimeSpent[target.pid][target.serial] = nextTime;
    if (target.pid !== currentPaperId) {
        if (!questionTimeSpent[currentPaperId]) questionTimeSpent[currentPaperId] = {};
        questionTimeSpent[currentPaperId][q.serialNumber] = nextTime;
    }
    updateCircleDisplay(currentQuestionIndex, nextTime);
}

function updateCircleDisplay(displayIdx, t) {
    const mTimer = document.getElementById('m-header-timer');
    if (mTimer) {
        const mins = Math.floor(t / 60).toString().padStart(2, '0');
        const secs = (t % 60).toString().padStart(2, '0');
        mTimer.innerText = `${mins}:${secs}`;
    }
    const progressEl = document.getElementById(`circle-progress-${displayIdx}`);
    const textEl = document.getElementById(`circle-text-${displayIdx}`);
    if (!progressEl || !textEl) return;

    // 上限 300 秒 (5分钟)
    const displayTime = Math.min(300, t);
    const isOver = displayTime >= 60;
    const percent = isOver ? 100 : Math.min(100, Math.max(0, (displayTime / 60) * 100));
    progressEl.setAttribute('stroke-dasharray', `${percent.toFixed(1)}, 100`);

    if (isOver) {
        progressEl.classList.add('over-time');
        textEl.classList.add('over-time');
    } else {
        progressEl.classList.remove('over-time');
        textEl.classList.remove('over-time');
    }

    textEl.textContent = `${displayTime}s`;
    if (t >= 100) {
        textEl.setAttribute('font-size', '7.5');
    } else if (t >= 10) {
        textEl.setAttribute('font-size', '8.5');
    } else {
        textEl.setAttribute('font-size', '9.5');
    }
}

function resetCurrentQuestionTimer(event, displayIdx, serialNum) {
    if (event) {
        event.stopPropagation();
        event.preventDefault();
    }
    // 模考模式整卷倒计时不响应重置，避免误操作
    if (currentMode === 'exam') return;
    const qs = getQuestions();
    const q = (qs && qs[displayIdx - 1]) ? qs[displayIdx - 1] : getQuestionBySerialInCurrentView(serialNum);
    const realSerial = q ? q.serialNumber : serialNum;
    const timeTarget = q ? getEffectiveTimeTarget(q) : { pid: currentPaperId, serial: realSerial };

    if (!questionTimeSpent[timeTarget.pid]) questionTimeSpent[timeTarget.pid] = {};
    questionTimeSpent[timeTarget.pid][timeTarget.serial] = 0;
    if (!questionTimeSpent[currentPaperId]) questionTimeSpent[currentPaperId] = {};
    questionTimeSpent[currentPaperId][realSerial] = 0;
    updateCircleDisplay(displayIdx, 0);
    persistUserData();
}

function recordCurrentQuestionPace() {
    // 实时计时器已在内存中实时记录，无需额外重复调用
}

// 更新错题徽章数量（为 0 时自动隐藏红点，减少视觉噪音）
function updateWrongBadge() {
    const badge = document.getElementById('wrong-count-badge');
    if (!badge) return;
    const activeWrongs = getActiveWrongsList();
    badge.innerText = activeWrongs.length;
    badge.style.display = activeWrongs.length > 0 ? '' : 'none';
}

// 试卷选择器（兼容公安、政治、行测、申论与自定义试卷）
function initPaperSelector() {
    const sel = document.getElementById('paper-selector');
    if (!sel) return;
    sel.replaceChildren();

    const groups = {
        '公安': { label: '🛡️ 公安专业题库', icon: '🛡️ ', options: [] },
        '政治': { label: '🏛️ 政治理论题库', icon: '🏛️ ', options: [] },
        '行测': { label: '📐 行测专项题库', icon: '📐 ', options: [] },
        '申论': { label: '✍️ 申论真题库', icon: '✍️ ', options: [] },
        '抽卡': { label: '🎲 极速抽卡专项', icon: '🎲 ', options: [] },
        '其他': { label: '📁 自定义与其他题库', icon: '📄 ', options: [] }
    };

    for (let id in allPapers) {
        const p = allPapers[id];
        const cat = inferLegacyCategory(p);
        if (!groups[cat]) groups[cat] = { label: cat, icon: '', options: [] };
        groups[cat].options.push({ id: id, name: p.name });
    }

    for (let gKey in groups) {
        const grp = groups[gKey];
        if (grp.options.length > 0) {
            const optGroup = document.createElement('optgroup');
            optGroup.label = grp.label;
            grp.options.forEach(item => {
                const opt = document.createElement('option');
                opt.value = item.id;
                let cleanName = item.name.replace(/2027年度?|2027年?|必刷100题|全量题库与答案/g, '').trim();
                opt.innerText = grp.icon + (cleanName || item.name);
                if (item.id === currentPaperId) opt.selected = true;
                optGroup.appendChild(opt);
            });
            sel.appendChild(optGroup);
        }
    }
}

function changePaper(paperId) {
    switchPaper(paperId, true);
}

async function switchPaper(paperId, resetScroll = true) {
    recordCurrentQuestionPace();
    stopSprintCountdown();
    stopTimer();
    if (!allPapers[paperId]) paperId = Object.keys(allPapers)[0];
    if (!paperId) return;

    currentPaperId = paperId;
    currentQuestionIndex = 1;
    onlyWrongFilter = false;
    onlyFlagFilter = false;

    // 按需异步加载对应分片 JSON
    const paper = await ensurePaperLoaded(paperId);
    if (!paper) return;

    const totalLen = (paper.questions && paper.questions.length) || paper.total || 0;
    document.getElementById('page-main-title').innerText = paper.name;
    document.getElementById('meta-total').innerText = `总题数：${totalLen}题`;
    document.getElementById('meta-score').innerText = `满分：${totalLen}分`;
    const sel = document.getElementById('paper-selector');
    if (sel) sel.value = paperId;

    if (!userAnswers[paperId]) userAnswers[paperId] = {};
    if (!answerTimestamps[paperId]) answerTimestamps[paperId] = {};
    if (!multiSubmitted[paperId]) multiSubmitted[paperId] = {};
    if (!flaggedQuestions[paperId]) flaggedQuestions[paperId] = {};
    if (!questionTimeSpent[paperId]) questionTimeSpent[paperId] = {};
    if (examRemainingTime[paperId] === undefined) examRemainingTime[paperId] = getPaperExamDuration(paper);

    await switchMode(currentMode);
    if (resetScroll) window.scrollTo({ top: 0, behavior: 'smooth' });
    activeQuestionEnterTime = Date.now();
    persistUserData();
}

// 错题本分科与一级模块筛选状态（替代旧的仅粗分“政治/公安”）
let wrongDomainFilter = 'all'; // 'all' | 'xingce' | 'police' | 'shenlun'
let wrongModuleFilter = '';    // '' = 全部模块，或具体一级模块名

function getWrongItemMeta(w) {
    if (!w) return { domain: 'xingce', module: '综合' };
    const p = allPapers[w.paperId];
    const qObj = getQuestionByPointer(w.paperId, w.serialNumber, w.id);
    const domain = (qObj && qObj.domain) || (p && p.domain) || (isSecurityQuestion(w) ? 'police' : 'xingce');
    const mod = (qObj && qObj.module) || (p && p.module) || '综合';
    return { domain, module: mod };
}

function setWrongDomainFilter(dom) {
    wrongDomainFilter = dom;
    wrongModuleFilter = '';
    currentQuestionIndex = 1;
    renderQuestions();
    renderSheet();
    updateFocusCard(1, false);
}

function setWrongModuleFilter(mod) {
    wrongModuleFilter = (wrongModuleFilter === mod) ? '' : mod;
    currentQuestionIndex = 1;
    renderQuestions();
    renderSheet();
    updateFocusCard(1, false);
}

function isPoliticalQuestion(item) {
    if (!item) return false;
    const pid = item.paperId || '';
    const p = allPapers[pid];
    if (p && p.domain === 'police') return false;
    if (pid.includes('29') || pid.includes('30') || pid.includes('31') || pid.includes('32') || pid.includes('zj202')) return false;
    if (p && p.category && p.category.includes('公安')) return false;
    return true;
}

function isSecurityQuestion(item) {
    if (!item) return false;
    const pid = item.paperId || '';
    const p = allPapers[pid];
    if (p && p.domain === 'police') return true;
    if (pid.includes('29') || pid.includes('30') || pid.includes('31') || pid.includes('32') || pid.includes('zj202')) return true;
    if (p && p.category && p.category.includes('公安')) return true;
    return false;
}

function getQuestionBySerialInCurrentView(serialNumber) {
    const questions = getQuestions();
    return questions.find(item => item.serialNumber === serialNumber) || null;
}

function getEffectiveAnsForQuestion(q) {
    if (!q) return [];
    const s = q.serialNumber;
    if (currentMode === 'wrong') {
        const origPid = getOriginPaperId(q);
        const origS = getOriginSerial(q);
        return (userAnswers[origPid] && userAnswers[origPid][origS]) || [];
    }
    return (userAnswers[currentPaperId] && userAnswers[currentPaperId][s]) || [];
}

function getEffectiveTimeForQuestion(q) {
    if (!q) return 0;
    const target = getEffectiveTimeTarget(q);
    return (questionTimeSpent[target.pid] && questionTimeSpent[target.pid][target.serial]) || 0;
}

function getEffectiveFlagForQuestion(q) {
    if (!q) return false;
    const origPid = getOriginPaperId(q);
    const origS = getOriginSerial(q);
    return !!(flaggedQuestions[origPid] && flaggedQuestions[origPid][origS]);
}

function getEffectiveNoteForQuestion(q) {
    if (!q) return { tags: [], note: '' };
    const origPid = getOriginPaperId(q);
    const origS = getOriginSerial(q);
    return (questionNotes[origPid] && questionNotes[origPid][origS]) || { tags: [], note: '' };
}

function getOriginPaperId(q) {
    return (q && q.originPaperId) ? q.originPaperId : ((q && q.paperId) ? q.paperId : currentPaperId);
}

function getOriginSerial(q) {
    return (q && q.originSerialNumber) ? q.originSerialNumber : (q ? q.serialNumber : 1);
}

function getActiveWrongsList() {
    return Object.values(globalWrongBank).filter(w => w && !w.mastered && !w.deletedAt && w.paperId);
}

async function ensureWrongPapersLoaded() {
    const pids = getActiveWrongsList().map(w => w.paperId);
    if (pids.length > 0) {
        await ensurePapersLoaded(pids);
    }
}

function removeWrongQuestion(uniqueKey, event) {
    if (event) event.stopPropagation();
    if (globalWrongBank[uniqueKey]) {
        const now = Date.now();
        globalWrongBank[uniqueKey].mastered = true;
        globalWrongBank[uniqueKey].deletedAt = now;
        globalWrongBank[uniqueKey].updatedAt = now;
        persistUserData();
        const qs = getQuestions();
        if (currentQuestionIndex > qs.length) {
            currentQuestionIndex = Math.max(1, qs.length);
        }
        renderQuestions();
        renderSheet();
        updateFocusCard(currentQuestionIndex, false);
    }
}

function getQuestions() {
    if (currentMode === 'wrong') {
        const wrongs = getActiveWrongsList();
        const resolved = [];
        wrongs.forEach(w => {
            const qObj = getQuestionByPointer(w.paperId, w.serialNumber, w.id);
            if (!qObj) return;
            const meta = getWrongItemMeta(w);
            if (wrongDomainFilter !== 'all' && meta.domain !== wrongDomainFilter) return;
            if (wrongModuleFilter && meta.module !== wrongModuleFilter) return;
            resolved.push({
                ...qObj,
                domain: meta.domain,
                module: meta.module,
                originPaperId: w.paperId,
                originSerialNumber: w.serialNumber || qObj.serialNumber,
                wrongUniqueKey: w.id || `${w.paperId}_${w.serialNumber}`,
                serialNumber: resolved.length + 1
            });
        });
        return resolved;
    }
    return allPapers[currentPaperId]?.questions || [];
}

function closeTopmostOverlayOnEscape() {
    if (typeof qVideoModalState !== 'undefined' && qVideoModalState.open && typeof closeQuestionVideoModal === 'function') {
        closeQuestionVideoModal();
        return true;
    }
    if (typeof scratchpadState !== 'undefined' && scratchpadState.open && typeof toggleScratchpad === 'function') {
        toggleScratchpad(false);
        return true;
    }
    const lightbox = document.getElementById('image-lightbox-modal');
    if (lightbox && lightbox.classList.contains('active')) {
        closeImageLightbox();
        return true;
    }
    if (typeof aiTutorState !== 'undefined' && aiTutorState.open && typeof closeAiTutorDrawer === 'function') {
        closeAiTutorDrawer();
        return true;
    }
    const scoreModal = document.getElementById('score-modal');
    if (scoreModal && scoreModal.style.display === 'flex') {
        closeModalAndReview();
        return true;
    }
    const paperModal = document.getElementById('paper-modal');
    if (paperModal && paperModal.style.display === 'flex') {
        closePaperModal();
        return true;
    }
    const teacherModal = document.getElementById('teacher-modal');
    if (teacherModal && teacherModal.style.display === 'flex') {
        if (typeof closeTeacherModal === 'function') closeTeacherModal();
        return true;
    }
    const drawModal = document.getElementById('card-draw-modal');
    if (drawModal && drawModal.style.display === 'flex') {
        closeCardDrawModal();
        return true;
    }
    const pdfModal = document.getElementById('pdf-export-modal');
    if (pdfModal && pdfModal.style.display === 'flex') {
        closePdfExportModal();
        return true;
    }
    const drawer = document.getElementById('mobile-drawer');
    if (drawer && drawer.classList.contains('open')) {
        closeMobileDrawer();
        return true;
    }
    if (document.body.classList.contains('desktop-sheet-popover')) {
        toggleDesktopSheetPopover(false);
        return true;
    }
    const pop = document.getElementById('nav-settings-popover');
    if (pop && pop.classList.contains('open')) {
        closeNavSettingsPopover();
        return true;
    }
    return false;
}

// 键盘监听（支持 A B C D、空格/方向键切题、F 键标记存疑、M 键切换分屏、Esc 关闭灯箱/弹窗）
function setupKeyboardListeners() {
    window.addEventListener('keydown', (e) => {
        // 允许所有系统级快捷键（如 Ctrl+C 复制、Ctrl+A 全选、Ctrl+V 粘贴、Cmd+C 等）正常工作，绝不拦截！
        if (e.ctrlKey || e.metaKey || e.altKey) return;

        // Escape 键：优先关闭图片灯箱或当前打开的弹窗/抽屉
        if (e.key === 'Escape') {
            if (closeTopmostOverlayOnEscape()) {
                e.preventDefault();
            }
            return;
        }

        if (isAnyModalOrDrawerOpen()) return;
        if (typeof activeAppView !== 'undefined' && activeAppView !== 'practice') return;
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;

        const key = e.key.toUpperCase();
        const questions = getQuestions();
        const q = questions[currentQuestionIndex - 1];

        // 数量 25 秒建模快练独立模式快捷键
        if (currentMode === 'quant_drill' && typeof handleQuantDrillKeydown === 'function') {
            if (handleQuantDrillKeydown(e)) return;
        }

        // 极速录卡独立模式：双键位盲打（A/B/C/D + 1/2/3/4 + 小键盘 Numpad1-4 + Enter/Space + Backspace/方向键）
        if (currentMode === 'answer_sheet') {
            const numMap = { '1': 'A', '2': 'B', '3': 'C', '4': 'D', 'Numpad1': 'A', 'Numpad2': 'B', 'Numpad3': 'C', 'Numpad4': 'D' };
            const mappedOpt = ['A', 'B', 'C', 'D'].includes(key) ? key : (numMap[e.code] || numMap[e.key] || null);
            if (mappedOpt && q) {
                e.preventDefault();
                handleAnswerSheetKeyOption(currentQuestionIndex, mappedOpt);
                return;
            }
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                focusAnswerSheetRow(Math.min(questions.length, currentQuestionIndex + 1), true);
                return;
            }
            if (e.key === 'Backspace' || e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                e.preventDefault();
                focusAnswerSheetRow(Math.max(1, currentQuestionIndex - 1), true);
                return;
            }
            if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                e.preventDefault();
                focusAnswerSheetRow(Math.min(questions.length, currentQuestionIndex + 1), true);
                return;
            }
            return;
        }

        // F 键：切换当前题存疑标记
        if (key === 'F' && q) {
            e.preventDefault();
            toggleFlagQuestion(q.serialNumber);
            return;
        }
        // 空格键 / Enter键 处理（多选题优先触发确认作答）
        if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            if (q && q.is_multi && (currentMode === 'practice' || currentMode === 'wrong')) {
                const isEval = !!(multiSubmitted[currentPaperId] && multiSubmitted[currentPaperId][q.serialNumber]);
                if (!isEval) {
                    submitMultiQuestion(q.serialNumber);
                    return;
                }
            }
            nextQuestion();
            return;
        }

        // 左右方向键、上下方向键进行切题
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
            e.preventDefault();
            nextQuestion();
            return;
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
            e.preventDefault();
            prevQuestion();
            return;
        }

        // A / B / C / D 作答快捷键
        if (['A', 'B', 'C', 'D'].includes(key) && q) {
            e.preventDefault();
            if (currentMode === 'exam' || currentMode === 'practice' || currentMode === 'wrong') {
                handleOptionClick(q.serialNumber, key, q.is_multi);
            }
        }
    });
}

// 切换当前题存疑标记
// 单卡局部重绘：仅替换当前题卡 DOM，彻底消除 130 题整卷点选闪烁与材料区重绘（动态筛选视图或未命中节点时安全回退全量渲染）
function rerenderSingleQuestionCard(serialNumber) {
    if (currentMode === 'answer_sheet' || currentMode === 'quant_drill') {
        renderQuestions();
        return;
    }
    if (onlyFlagFilter || onlyWrongFilter) {
        renderQuestions();
        return;
    }
    const questions = getQuestions();
    if (!Array.isArray(questions) || questions.length === 0) {
        renderQuestions();
        return;
    }
    const qIdx = questions.findIndex(item => item.serialNumber === serialNumber);
    if (qIdx === -1) {
        renderQuestions();
        return;
    }
    const displayIdx = qIdx + 1;
    const oldEl = document.getElementById('q-' + displayIdx);
    if (!oldEl) {
        renderQuestions();
        return;
    }
    const q = questions[qIdx];
    const isSubmitted = !!examSubmitted[currentPaperId];
    const curPaperAns = userAnswers[currentPaperId] || {};
    const curFlags = flaggedQuestions[currentPaperId] || {};
    const curTimes = questionTimeSpent[currentPaperId] || {};
    const html = renderSingleQuestionCard(q, displayIdx, curPaperAns, isSubmitted, curFlags, curTimes);
    const tmp = document.createElement('div');
    tmp.innerHTML = html.trim();
    const newEl = tmp.firstElementChild;
    if (!newEl) {
        renderQuestions();
        return;
    }
    if (oldEl.classList.contains('active-focus')) {
        newEl.classList.add('active-focus');
    }
    oldEl.replaceWith(newEl);
    if (typeof GKTUI !== 'undefined' && GKTUI.renderMath) GKTUI.renderMath(newEl);
}

function toggleFlagQuestion(serialNumber) {
    const q = getQuestionBySerialInCurrentView(serialNumber);
    const pid = q ? getOriginPaperId(q) : currentPaperId;
    const s = q ? getOriginSerial(q) : serialNumber;
    if (!flaggedQuestions[pid]) flaggedQuestions[pid] = {};
    flaggedQuestions[pid][s] = !flaggedQuestions[pid][s];
    persistUserData();
    rerenderSingleQuestionCard(serialNumber);
    renderSheet();
    updateFocusCard(currentQuestionIndex, false);
}

// 题目聚焦

// 智能静默预加载当前题与后两题的板书/题干配图（读题时后台缓存，点选答案 0 延迟秒出）
const preloadedImageUrls = new Set();
function preloadSingleImage(url) {
    if (!url || preloadedImageUrls.has(url)) return;
    preloadedImageUrls.add(url);
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
}

function preloadNearbyQuestionImages(centerNum) {
    const questions = getQuestions();
    if (!questions || questions.length === 0) return;
    // 预加载当前题 (centerNum)、下一题 (centerNum+1)、下下题 (centerNum+2)
    [centerNum, centerNum + 1, centerNum + 2].forEach(num => {
        if (num >= 1 && num <= questions.length) {
            const q = questions[num - 1];
            if (!q) return;
            getQuestionStemImages(q).forEach(preloadSingleImage);
            getQuestionAnalysisImages(q).forEach(preloadSingleImage);
            const mat = getQuestionMaterial(q);
            if (mat && mat.images) mat.images.forEach(preloadSingleImage);
            (q.options || []).forEach(o => {
                if (typeof o.image === 'string') preloadSingleImage(o.image);
                else if (Array.isArray(o.image)) o.image.forEach(preloadSingleImage);
            });
        }
    });
}

function updateFocusCard(num, smoothScroll = true) {
    const questions = getQuestions();
    if (!questions || questions.length === 0) return;
    if (num < 1) num = 1;
    if (num > questions.length) num = questions.length;

    const isDifferentQuestion = (num !== currentQuestionIndex);
    const prevIndex = currentQuestionIndex;

    recordCurrentQuestionPace();
    currentQuestionIndex = num;
    activeQuestionEnterTime = Date.now();
    if (typeof syncPracticeUrlParams === 'function') syncPracticeUrlParams();

    // 桌面端并排开启「问名师」时，切题自动跟随切换到新题目
    if (isDifferentQuestion && typeof aiTutorState !== 'undefined' && aiTutorState.open && typeof openAiTutorDrawer === 'function') {
        const nextQ = questions[num - 1];
        if (nextQ && nextQ.serialNumber !== aiTutorState.serialNumber) {
            openAiTutorDrawer(nextQ.serialNumber);
        }
    }

    // 若目标题不在当前分页/移动端单题 DOM 中，自动跳页并重渲染该页/该题
    let targetQ = document.getElementById('q-' + num);
    if (!targetQ && (typeof activeAppView === 'undefined' || activeAppView === 'practice')) {
        renderQuestions();
        targetQ = document.getElementById('q-' + num);
    }

    document.querySelectorAll('.question-item').forEach(el => el.classList.remove('active-focus'));
    document.querySelectorAll('.scenario-split-wrapper').forEach(el => el.classList.remove('has-active-focus'));
    if (targetQ) {
        targetQ.classList.add('active-focus');
        const parentScenario = targetQ.closest('.scenario-split-wrapper');
        if (parentScenario) parentScenario.classList.add('has-active-focus');
        if (window.innerWidth <= 768) {
            if (isDifferentQuestion) {
                window.scrollTo({ top: 0, behavior: 'instant' });
                const isFwd = num > prevIndex;
                const animCls = isFwd ? 'fenbi-slide-right' : 'fenbi-slide-left';
                targetQ.classList.remove('fenbi-slide-right', 'fenbi-slide-left', 'fenbi-slide-anim');
                void targetQ.offsetWidth;
                targetQ.classList.add(animCls);
            }
            toggleMobileSidebar(false);
        } else if (smoothScroll && isDifferentQuestion) {
            targetQ.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }

    document.querySelectorAll('.sheet-btn').forEach(b => b.classList.remove('current-active'));
    const targetSheetBtn = document.querySelector(`.sheet-btn[data-idx="${num}"]`);
    if (targetSheetBtn) {
        targetSheetBtn.classList.add('current-active');
    }

    // 聚焦时仅按当前模式启动对应计时器（累加计时与倒计时可独立或同时运行，考试模式仅走整卷倒计时）
    if (typeof activeAppView === 'undefined' || activeAppView === 'practice') {
        if (shouldRunPracticeCountup()) {
            startLiveQuestionTimer();
        } else {
            stopLiveQuestionTimer();
        }
        if (shouldRunPracticeCountdown()) {
            startPracticeCountdown(isDifferentQuestion);
        } else {
            stopPracticeCountdown();
        }
        if (isSprintCardDrawPaper()) {
            const curQ = questions[num - 1];
            if (curQ && isQuestionAnswered(curQ, currentPaperId)) {
                stopSprintCountdown();
            } else {
                startSprintCountdown(num);
            }
        }
        if (typeof updateActiveHistoryProgress === 'function') {
            updateActiveHistoryProgress();
        }
    }
    updateMobileUI();
    preloadNearbyQuestionImages(num);
}

function nextQuestion() {
    const questions = getQuestions();
    if (currentQuestionIndex < questions.length) {
        updateFocusCard(currentQuestionIndex + 1, true);
    }
}

function prevQuestion() {
    if (currentQuestionIndex > 1) {
        updateFocusCard(currentQuestionIndex - 1, true);
    }
}

// 切换模式
function setAnsToggleBtnText(text) {
    const span = document.getElementById('btn-ans-toggle-text');
    const sw = document.getElementById('switch-show-ans');
    const item = document.getElementById('btn-toggle-ans');
    const isLocked = text.includes('锁定');
    if (span) span.innerText = isLocked ? '模考中答案已锁定' : '显示题目解析';
    if (item) {
        item.style.display = 'flex';
        item.classList.toggle('disabled', isLocked);
    }
    if (sw) {
        sw.classList.toggle('on', !isLocked && browseShowAnswers);
    }
}

function toggleNavSettingsPopover(event) {
    if (event) event.stopPropagation();
    const pop = document.getElementById('nav-settings-popover');
    const btn = document.getElementById('btn-nav-settings');
    if (!pop) return;
    const isOpen = pop.classList.toggle('open');
    if (btn) btn.classList.toggle('active', isOpen);
}

function closeNavSettingsPopover() {
    const pop = document.getElementById('nav-settings-popover');
    const btn = document.getElementById('btn-nav-settings');
    if (pop) pop.classList.remove('open');
    if (btn) btn.classList.remove('active');
}

if (typeof document !== 'undefined') {
    document.addEventListener('click', (e) => {
        const wrap = document.getElementById('nav-settings-wrap');
        if (wrap && !wrap.contains(e.target)) {
            closeNavSettingsPopover();
        }
    });
}

async function switchMode(mode) {
    recordCurrentQuestionPace();
    stopAllTimersAndCountdowns();
    currentMode = mode;
    // 若之前在知识点/申论素材视图，切换刷题模式时自动恢复刷题容器
    if (typeof hubState !== 'undefined' && hubState.subView === 'knowledge') {
        hubState.subView = 'questions';
        const kvPanel = document.getElementById('knowledge-view-panel');
        const paperHeader = document.getElementById('paper-header');
        const qList = document.getElementById('questions-list');
        const sidebar = document.querySelector('.sidebar');
        if (kvPanel) kvPanel.classList.remove('active');
        if (paperHeader) paperHeader.style.display = '';
        if (qList) qList.style.display = '';
        if (sidebar) sidebar.style.display = '';
        if (typeof renderDomainHubShellOnly === 'function') renderDomainHubShellOnly();
    }
    onlyWrongFilter = false;
    onlyFlagFilter = false;
    document.querySelectorAll('.mode-tab').forEach(b => b.classList.remove('active'));
    const activeTab = document.getElementById('tab-' + mode);
    if (activeTab) activeTab.classList.add('active');
    if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('quant-drill-active', mode === 'quant_drill');
    }

    const toggleBtn = document.getElementById('btn-toggle-ans');
    const timerEl = document.getElementById('exam-timer');
    const examControls = document.getElementById('exam-controls');
    const modeText = document.getElementById('meta-mode-text');

    if (mode === 'wrong') {
        await ensureWrongPapersLoaded();
    }

    if (mode === 'browse') {
        modeText.innerText = '背题';
        if (toggleBtn) toggleBtn.classList.toggle('disabled', false);
        setAnsToggleBtnText(browseShowAnswers ? '隐藏解析' : '显示解析');
        if (timerEl) timerEl.style.display = 'none';
        if (examControls) examControls.style.display = 'none';
        hideShortcutBar();
        stopTimer();
        stopLiveQuestionTimer();
    } else if (mode === 'exam') {
        modeText.innerText = '模考';
        if (timerEl) timerEl.style.display = 'inline-block';
        if (examControls) examControls.style.display = examSubmitted[currentPaperId] ? 'none' : 'block';
        showShortcutBarBriefly();
        stopLiveQuestionTimer();
        if (!examSubmitted[currentPaperId]) {
            if (toggleBtn) toggleBtn.classList.toggle('disabled', true);
            setAnsToggleBtnText('🔒 答案锁定');
            startTimer();
        } else {
            if (toggleBtn) toggleBtn.classList.toggle('disabled', false);
            setAnsToggleBtnText(browseShowAnswers ? '隐藏解析' : '显示解析');
            stopTimer();
        }
    } else if (mode === 'practice') {
        modeText.innerText = '刷题';
        if (toggleBtn) toggleBtn.classList.toggle('disabled', false);
        setAnsToggleBtnText(browseShowAnswers ? '隐藏解析' : '显示解析');
        if (timerEl) timerEl.style.display = 'none';
        if (examControls) examControls.style.display = 'none';
        showShortcutBarBriefly();
        stopTimer();
    } else if (mode === 'answer_sheet') {
        modeText.innerText = '极速录卡';
        if (toggleBtn) toggleBtn.classList.toggle('disabled', true);
        setAnsToggleBtnText('📝 录卡中');
        if (timerEl) timerEl.style.display = 'none';
        if (examControls) examControls.style.display = 'none';
        hideShortcutBar();
        stopTimer();
        stopLiveQuestionTimer();
        stopPracticeCountdown();
    } else if (mode === 'quant_drill') {
        modeText.innerText = '建模快练';
        if (toggleBtn) toggleBtn.classList.toggle('disabled', true);
        setAnsToggleBtnText('建模快练');
        if (timerEl) timerEl.style.display = 'none';
        if (examControls) examControls.style.display = 'none';
        hideShortcutBar();
        stopTimer();
        stopLiveQuestionTimer();
        stopPracticeCountdown();
    } else if (mode === 'wrong') {
        modeText.innerText = '错题查看';
        if (toggleBtn) toggleBtn.classList.toggle('disabled', false);
        setAnsToggleBtnText(browseShowAnswers ? '隐藏解析' : '显示解析');
        if (timerEl) timerEl.style.display = 'none';
        if (examControls) examControls.style.display = 'none';
        showShortcutBarBriefly();
        stopTimer();
        stopLiveQuestionTimer();
    }

    updatePracticeTimerUI();
    renderQuestions();
    renderSheet();
    updateFocusCard(1, false);
    if (typeof syncPracticeUrlParams === 'function') syncPracticeUrlParams();
    persistUserData();
}

// 快捷键提示条控制
let shortcutBarTimer = null;
function showShortcutBarBriefly() {
    // 默认不再自动弹出遮挡底部柱状图与选项的快捷键浮条；用户可随时点击设置中的快捷键开关手动唤起
    return;
}

function hideShortcutBar() {
    const bar = document.getElementById('bottom-shortcut-bar');
    if (bar) bar.classList.add('hidden');
    if (shortcutBarTimer) clearTimeout(shortcutBarTimer);
}

function dismissShortcutBar() {
    hideShortcutBar();
    localStorage.setItem('hide_shortcuts_bar', '1');
}

function toggleShortcutBar() {
    const bar = document.getElementById('bottom-shortcut-bar');
    if (!bar) return;
    if (bar.classList.contains('hidden')) {
        bar.classList.remove('hidden');
        if (shortcutBarTimer) clearTimeout(shortcutBarTimer);
        shortcutBarTimer = setTimeout(() => {
            bar.classList.add('hidden');
        }, 6000);
    } else {
        hideShortcutBar();
    }
}

// 考试模式整卷倒计时（与刷题单题计时完全隔离，立即刷新顶栏/侧边栏/移动端倒计时）
function renderExamCountdownDisplay(sec) {
    const safeSec = Math.max(0, Number(sec) || 0);
    const mins = Math.floor(safeSec / 60);
    const secs = safeSec % 60;
    const text = (mins < 10 ? '0' : '') + mins + ':' + (secs < 10 ? '0' : '') + secs;
    const sideEl = document.getElementById('exam-timer');
    if (sideEl) sideEl.innerText = text;
    const navEl = document.getElementById('nav-exam-timer');
    if (navEl) navEl.innerText = '⏱️ ' + text;
    const mEl = document.getElementById('m-header-timer');
    if (mEl && currentMode === 'exam') mEl.innerText = text;
}

function startTimer() {
    stopTimer();
    if (currentMode !== 'exam' || examSubmitted[currentPaperId]) return;
    const curPaper = allPapers[currentPaperId];
    let sec = examRemainingTime[currentPaperId] !== undefined
        ? examRemainingTime[currentPaperId]
        : getPaperExamDuration(curPaper);
    examRemainingTime[currentPaperId] = sec;
    renderExamCountdownDisplay(sec);

    examTimerInterval = setInterval(() => {
        if (currentMode !== 'exam' || examSubmitted[currentPaperId]) {
            stopTimer();
            return;
        }
        if (sec <= 0) {
            stopTimer();
            submitExam();
            return;
        }
        sec--;
        examRemainingTime[currentPaperId] = sec;
        renderExamCountdownDisplay(sec);
    }, 1000);
}

function stopTimer() {
    if (examTimerInterval) {
        clearInterval(examTimerInterval);
        examTimerInterval = null;
    }
}

function toggleBrowseAnswers() {
    if (currentMode === 'exam' && !examSubmitted[currentPaperId]) return;
    browseShowAnswers = !browseShowAnswers;
    setAnsToggleBtnText(browseShowAnswers ? '隐藏解析' : '显示解析');
    renderQuestions();
    renderSheet();
    updateFocusCard(currentQuestionIndex, false);
}

// 渲染题目列表
// 单题卡片渲染
function renderSingleQuestionCard(q, displayIdx, curPaperAns, isSubmitted, curFlags, curTimes) {
    const s = q.serialNumber;
    const mySelected = getEffectiveAnsForQuestion(q);
    const hasAnswered = mySelected.length > 0;
    const isRight = checkIsCorrect(q);

    let isEvaluated = false;
    if (currentMode === 'browse' || currentMode === 'wrong') {
        isEvaluated = browseShowAnswers;
    } else if (currentMode === 'exam') {
        isEvaluated = isSubmitted;
    } else if (currentMode === 'practice') {
        if (!q.is_multi) {
            isEvaluated = hasAnswered;
        } else {
            isEvaluated = !!(multiSubmitted[currentPaperId] && multiSubmitted[currentPaperId][s]);
        }
    }

    let statusClass = '';
    if (isEvaluated && hasOfficialAnswer(q)) {
        statusClass = isRight ? ' status-correct' : ' status-wrong';
    }
    if (displayIdx === currentQuestionIndex) statusClass += ' active-focus';

    const isFlagged = getEffectiveFlagForQuestion(q);
    const timeCostSec = getEffectiveTimeForQuestion(q);
    const isOverOneMin = timeCostSec >= 60;
    const circlePercent = isOverOneMin ? 100 : Math.min(100, Math.max(0, (timeCostSec / 60) * 100));
    const textSize = timeCostSec >= 100 ? '7.5' : (timeCostSec >= 10 ? '8.5' : '9.5');

    const curQNoteObj = getEffectiveNoteForQuestion(q);
    const hasNoteForQ = (curQNoteObj.tags && curQNoteObj.tags.length > 0) || (curQNoteObj.note && curQNoteObj.note.trim());
    const isSprintExam = !!(allPapers[currentPaperId] && allPapers[currentPaperId].isCardDraw && allPapers[currentPaperId].cardDrawMode === 'exam');

    let cardHtml = `<div class="question-item${statusClass}" id="q-${displayIdx}" onclick="if(currentQuestionIndex !== ${displayIdx}) updateFocusCard(${displayIdx}, false)">`;
    
    // 1. 50秒极速考场单题冲刺倒计时条 (抽卡考试模式：每题均挂载，仅当前聚焦题显示并随秒数缩短)
    if (isSprintExam && !isEvaluated) {
        const initSprintSec = (displayIdx === currentQuestionIndex) ? sprintRemainingSec : 50;
        const initSprintPct = Math.max(0, Math.min(100, (initSprintSec / 50) * 100));
        cardHtml += `
        <div class="sprint-countdown-bar sprint-per-card" id="sprint-bar-${displayIdx}">
            <div class="sprint-info-row">
                <span style="font-size:12.5px; font-weight:700; color:#1e293b; display:flex; align-items:center; gap:4px;">
                    ⚡ 50秒极速考场冲刺
                </span>
                <span class="sprint-urgency-toast" id="sprint-urgency-toast-${displayIdx}" style="display:none;">⚠️ 仅剩 5 秒，请尽快确认！</span>
                <span class="sprint-timer-val" id="sprint-timer-text-${displayIdx}">${initSprintSec}s</span>
            </div>
            <div class="sprint-progress-track">
                <div class="sprint-progress-fill" id="sprint-progress-fill-${displayIdx}" style="width: ${initSprintPct}%;"></div>
            </div>
        </div>`;
    } else if (!isSprintExam && isTimerAllowedMode() && practiceCountdownEnabled && !isEvaluated) {
        // 2. 刷题 / 模考模式下用户开启的单题倒计时长条（仅当前聚焦题显示，随剩余时间慢慢缩短）
        const initSec = (displayIdx === currentQuestionIndex) ? practiceCountdownRemaining : practiceCountdownDuration;
        const initPct = Math.max(0, Math.min(100, (initSec / practiceCountdownDuration) * 100));
        const initUrgent = initSec <= 5;
        cardHtml += `
        <div class="sprint-countdown-bar sprint-per-card" id="q-countdown-bar-${displayIdx}">
            <div class="sprint-info-row">
                <span style="font-size:12px; font-weight:700; color:#334155; display:flex; align-items:center; gap:4px;">
                    ⏳ 单题倒计时 (${practiceCountdownDuration}s)
                </span>
                <span class="sprint-urgency-toast" id="q-countdown-toast-${displayIdx}" style="display:${initUrgent ? 'inline-block' : 'none'};">${initSec <= 0 ? '⏰ 已到单题限时' : '⚠️ 即将超时，注意节奏'}</span>
                <span class="sprint-timer-val ${initUrgent ? 'urgency' : ''}" id="q-countdown-text-${displayIdx}">${initSec <= 0 ? '已超时' : `${initSec}s`}</span>
            </div>
            <div class="sprint-progress-track">
                <div class="sprint-progress-fill ${initUrgent ? 'urgency' : ''}" id="q-countdown-fill-${displayIdx}" style="width: ${initPct}%;"></div>
            </div>
        </div>`;
    }

    const showCardTimer = isTimerAllowedMode() && practiceCountupEnabled;
    const videoMeta = extractQuestionVideoMeta(q);
    const canShowVideoBtn = Boolean(videoMeta && !(currentMode === 'exam' && !examSubmitted));
    const videoBtnHtml = canShowVideoBtn
        ? `<button type="button" class="btn-q-video" onclick="event.stopPropagation(); openQuestionVideoModal(${s})" title="观看${escapeHtml(videoMeta.creatorName || '博主')}视频解析（直达 ${escapeHtml(videoMeta.timeLabel || '00:00')}）">
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>
                            <span>视频解析${videoMeta.timeLabel ? ' ' + escapeHtml(videoMeta.timeLabel) : ''}</span>
                        </button>`
        : '';
    const cardNumLabel = (isFullExamPaper(allPapers[currentPaperId]) && q.serialNumber) ? q.serialNumber : displayIdx;
    cardHtml += `  <div class="q-header-bar">
                     <span class="q-num-badge">${cardNumLabel}. ${q.type_label}</span>
                     <div class="q-tools">
                        ${showCardTimer ? `<div class="q-timer-wrapper">
                            <div class="q-circle-timer">
                                <svg class="timer-svg" width="30" height="30" viewBox="0 0 36 36">
                                    <path class="circle-bg"
                                        d="M18 2.0845
                                           a 15.9155 15.9155 0 0 1 0 31.831
                                           a 15.9155 15.9155 0 0 1 0 -31.831"
                                    />
                                    <path class="circle-progress ${isOverOneMin ? 'over-time' : ''}"
                                        id="circle-progress-${displayIdx}"
                                        stroke-dasharray="${circlePercent.toFixed(1)}, 100"
                                        d="M18 2.0845
                                           a 15.9155 15.9155 0 0 1 0 31.831
                                           a 15.9155 15.9155 0 0 1 0 -31.831"
                                    />
                                    <text x="18" y="18" text-anchor="middle" dominant-baseline="central" font-size="${textSize}" class="circle-text ${isOverOneMin ? 'over-time' : ''}" id="circle-text-${displayIdx}">${timeCostSec}s</text>
                                </svg>
                            </div>
                            <button type="button" class="btn-reset-timer" onclick="resetCurrentQuestionTimer(event, ${displayIdx}, ${s})">
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                                    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                                    <path d="M3 3v5h5"/>
                                </svg>
                            </button>
                        </div>` : ''}
                        ${videoBtnHtml}
                        <button type="button" class="btn-q-ai" onclick="event.stopPropagation(); openAiTutorDrawer(${s})" title="问名师 · 调用学习中心方法卡辅助讲题">问名师</button>
                        <button type="button" class="btn-q-copy" onclick="event.stopPropagation(); copyQuestionForAI(${s}, this)" title="复制题目给AI解析">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                        </button>
                        <button type="button" class="btn-q-note ${hasNoteForQ ? 'has-note' : ''}" onclick="event.stopPropagation(); toggleQuestionNotePanel(${s})" title="做题复盘与错因记录">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
                            ${hasNoteForQ ? '<span class="note-dot"></span>' : ''}
                        </button>
                        <button type="button" class="btn-flag ${isFlagged ? 'flagged' : ''}" onclick="event.stopPropagation(); toggleFlagQuestion(${s})" title="标记存疑 (快捷键 F)">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="${isFlagged ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>
                            
                        </button>
                     </div>
                   </div>
                   <div class="q-stem">${formatQuestionStem(q, isEvaluated)}</div>`;

    if (q.tableData && Array.isArray(q.tableData.headers) && Array.isArray(q.tableData.rows)) {
        const theadHtml = q.tableData.headers.map(h => `<th>${escapeHtml(String(h))}</th>`).join('');
        const tbodyHtml = q.tableData.rows.map(row =>
            `<tr>${row.map(cell => `<td>${escapeHtml(String(cell))}</td>`).join('')}</tr>`
        ).join('');
        cardHtml += `<div class="q-table-wrap"><table class="q-data-table"><thead><tr>${theadHtml}</tr></thead><tbody>${tbodyHtml}</tbody></table></div>`;
    }

    const stemPics = getQuestionStemImages(q);
    if (stemPics.length > 0) {
        stemPics.forEach((picSrc, idx) => {
            if (!isSafeImageUrl(picSrc)) return;
            const safeSrc = escapeHtml(picSrc);
            cardHtml += `<div class="stem-img-wrap" data-lightbox-src="${safeSrc}"><img src="${safeSrc}" class="q-pic zoomable-img" alt="题图${idx + 1}" loading="lazy" referrerpolicy="no-referrer"></div>`;
        });
    }

    // 错题查看来源与状态指示
    const origPid = getOriginPaperId(q);
    const origSerial = getOriginSerial(q);
    const uniqueKey = q.wrongUniqueKey || q.id || `${origPid}_${origSerial}`;
    const wrongRecord = globalWrongBank[uniqueKey];
    if (currentMode === 'wrong') {
        const origPaperName = (allPapers[origPid] && allPapers[origPid].name) ? allPapers[origPid].name.replace(/2027年度?|2027年?|必刷100题|全量题库与答案/g, '').trim() : '题库';
        const wCount = wrongRecord ? wrongRecord.wrongCount : 1;
        cardHtml += `<div class="eliminate-streak-bar" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                        <span>📌 来源：<strong>${origPaperName} (第${origSerial}题)</strong> · 历史做错 <strong>${wCount}</strong> 次</span>
                        <button type="button" class="btn btn-sm" style="padding:2px 10px; font-size:12px; color:#16a34a; border-color:#86efac; background:#f0fdf4;" onclick="removeWrongQuestion('${uniqueKey}', event)">✓ 已掌握 (移出错题)</button>
                     </div>`;
    }

    // 选项渲染（兼容新 Schema key/text/image 与旧 option/content）
    cardHtml += `<div class="options-group">`;
    const correctList = getCorrectList(q);

    (q.options || []).forEach(opt => {
        const optChar = opt.key || opt.option || '';
        const optContent = opt.text !== undefined ? opt.text : (opt.content || '');
        const optImgs = Array.isArray(opt.image) ? opt.image : (opt.image ? [opt.image] : []);
        const isSelected = mySelected.includes(optChar);

        let rowClass = 'option-row';
        let checkBadge = '';

        if (currentMode === 'browse' || currentMode === 'wrong') {
            if (browseShowAnswers && correctList.includes(optChar)) {
                rowClass += ' correct-ans-highlight';
            }
        } else if (currentMode === 'exam') {
            if (isSelected) rowClass += ' selected';
            if (isSubmitted) {
                if (correctList.includes(optChar)) {
                    rowClass += ' correct-ans-highlight';
                } else if (isSelected) {
                    rowClass += ' wrong-ans-highlight';
                }
            }
        } else if (currentMode === 'practice') {
            if (isSelected) rowClass += ' selected';
            if (isEvaluated) {
                if (correctList.includes(optChar)) {
                    rowClass += ' correct-ans-highlight';
                } else if (isSelected) {
                    rowClass += ' wrong-ans-highlight';
                }
            }
        }

        const inputType = q.is_multi ? 'checkbox' : 'radio';
        const disabled = (currentMode === 'browse' || currentMode === 'wrong' || (currentMode === 'exam' && isSubmitted)) ? 'disabled' : '';
        const optImgHtml = optImgs.length > 0
            ? `<div class="opt-img-wrap" style="margin-top:6px;">${optImgs.filter(isSafeImageUrl).map(src => {
                const safeSrc = escapeHtml(src);
                return `<img src="${safeSrc}" class="opt-inline-img zoomable-img" alt="选项${optChar}配图" loading="lazy" referrerpolicy="no-referrer" data-lightbox-src="${safeSrc}">`;
            }).join('')}</div>`
            : '';
        const renderedOptContent = renderMarkdownImagesInEscapedHtml(escapeHtml(optContent), {
            wrapClass: 'opt-img-wrap',
            imgClass: 'opt-inline-img zoomable-img',
            stopProp: true
        }).replace(/\n/g, '<br>');

        cardHtml += `<div class="${rowClass}" onclick="handleOptionClick(${s}, '${optChar}', ${q.is_multi})">
                        <input type="${inputType}" class="option-input" name="opt-${s}" value="${optChar}" 
                            ${isSelected ? 'checked' : ''} ${disabled}>
                        <span class="opt-badge">${optChar}</span>
                        <span class="opt-text" style="flex:1;">${renderedOptContent}${optImgHtml}</span>
                        ${checkBadge}
                     </div>`;
    });
    cardHtml += `</div>`;

    // 1:1 复刻粉笔结果反馈条：正确答案 / 你的答案 / 答题时间
    if (((currentMode === 'practice' || currentMode === 'wrong') && isEvaluated) || (currentMode === 'exam' && isSubmitted)) {
        const userAnsStr = mySelected.toSorted().join('') || '未作答';
        const corrAns = getQuestionAnswer(q);
        cardHtml += `
        <div class="fenbi-result-bar">
            <div class="fenbi-res-item">
                <span class="fenbi-res-label">正确答案：</span>
                <span class="fenbi-res-val corr">${corrAns}</span>
            </div>
            <div class="fenbi-res-item">
                <span class="fenbi-res-label">你的答案：</span>
                <span class="fenbi-res-val ${isRight ? 'corr' : 'wrong'}">${userAnsStr}</span>
            </div>
            ${practiceCountupEnabled && timeCostSec > 0 ? `<div class="fenbi-res-item">
                <span class="fenbi-res-label">答题时间：</span>
                <span class="fenbi-res-val time">${timeCostSec}s</span>
            </div>` : ''}
        </div>`;
    }

    // 多选题确认按钮（仅刷题模式未交题时展示，移除多余文字提示）
    if (q.is_multi && currentMode === 'practice' && !isEvaluated) {
        cardHtml += `<div class="multi-action-bar" style="justify-content:flex-end;">
                        <button class="btn btn-sm btn-primary" onclick="event.stopPropagation(); submitMultiQuestion(${s})">✓ 确认作答</button>
                     </div>`;
    }

    // 答案与深度解析专区（支持申论/单题多版本答案 Tabs + AI 模型强标识 + 向下兼容旧 analysis）
    if (isEvaluated) {
        const stdAns = getQuestionAnswer(q);
        const rawAnalysis = getQuestionAnalysis(q);
        const legacyTranscript = (q.video_transcript && String(q.video_transcript).trim()) ? String(q.video_transcript).trim() : '';
        const analysisPics = getQuestionAnalysisImages(q);
        const isShenlunOrMultiVer = (q.domain === 'shenlun') || (Array.isArray(q.answers) && q.answers.length > 0);
        const patchKey = getQuestionPatchKey(q, currentPaperId);

        let bodyHtml = '';

        if (isShenlunOrMultiVer) {
            const versions = getNormalizedAnswersList(q);
            const safeVerId = `av-${displayIdx}`;
            const tabsHtml = versions.map((v, idx) => {
                let badge = '🏢 官方/机构';
                let cls = '';
                if (v.sourceType === 'ai') {
                    badge = `🤖 ${v.modelName || 'AI 模型'}`;
                    cls = 'ai-tab';
                } else if (v.sourceType === 'user') {
                    badge = `👤 ${v.author || '个人版'}`;
                    cls = 'user-tab';
                } else if (v.author) {
                    badge = `🏢 ${v.author}`;
                }
                return `<button type="button" class="ans-ver-tab ${cls} ${idx === 0 ? 'active' : ''}" data-ver-group="${safeVerId}" data-ver-idx="${idx}" onclick="event.stopPropagation(); switchAnswerVersionTab('${safeVerId}', ${idx})">${escapeHtml(badge)}</button>`;
            }).join('');

            const panesHtml = versions.map((v, idx) => {
                const isHtml = /<(?:p|div|br|strong|span|ul|ol|li|table)\b/i.test(v.content || '');
                const contentHtml = isHtml
                    ? ((typeof GKTStore !== 'undefined' && GKTStore.sanitizeSafeHtml) ? GKTStore.sanitizeSafeHtml(v.content || '') : escapeHtml(v.content || ''))
                    : formatTranscriptHtml(v.content || '');
                const aiBanner = v.sourceType === 'ai'
                    ? `<div class="ans-ver-ai-banner">🤖 AI 模型生成：<strong>${escapeHtml(v.modelName || '未标注模型')}</strong>${v.createdAt ? ` · ${escapeHtml(v.createdAt)}` : ''}</div>`
                    : '';
                return `<div class="ans-ver-pane ${idx === 0 ? 'active' : ''}" id="${safeVerId}-pane-${idx}">
                    ${aiBanner}
                    <div class="explanation-text">${contentHtml || '<span class="text-muted">暂无内容</span>'}</div>
                </div>`;
            }).join('');

            bodyHtml += `
                <div class="ans-ver-tabs">
                    ${tabsHtml}
                    <button type="button" class="ans-ver-tab" style="margin-left:auto; border-style:dashed; color:#2563eb;" onclick="event.stopPropagation(); quickAddAnswerVersion('${escapeHtml(patchKey)}', ${displayIdx})">+ 补充答案版本</button>
                </div>
                ${panesHtml || '<div class="explanation-text text-muted">暂无文字解析</div>'}`;
        } else {
            if (legacyTranscript && !rawAnalysis.includes(legacyTranscript)) {
                bodyHtml += `
                    <div class="video-transcript-box">
                        <div class="video-transcript-header">
                            <span style="font-size:15px;">🎙️</span>
                            <span class="video-transcript-title">名师原声精讲 · 常识推导与命题拆解</span>
                            <span class="transcript-tag">去噪精讲·原汁原味</span>
                        </div>
                        <div class="video-transcript-content">${formatTranscriptHtml(legacyTranscript)}</div>
                    </div>`;
            }

            const statsRateRaw = q.correctRate || (rawAnalysis && (rawAnalysis.match(/全站正确率\s*([\d.]+%?)/) || [])[1]) || '';
            const statsErrRaw = q.errorProne || (rawAnalysis && (rawAnalysis.match(/易错项\s*([A-D])/i) || [])[1]) || '';
            const displayAnalysisText = (statsRateRaw || statsErrRaw)
                ? String(rawAnalysis || '').replace(/\n*【模考统计】[^\n]*$/m, '').trim()
                : rawAnalysis;

            if (displayAnalysisText) {
                const isHtmlAnalysis = /<(?:p|div|br|strong|span|ul|ol|li|table)\b/i.test(displayAnalysisText);
                if (isHtmlAnalysis) {
                    const safeAnalysisHtml = (typeof GKTStore !== 'undefined' && GKTStore.sanitizeSafeHtml)
                        ? GKTStore.sanitizeSafeHtml(displayAnalysisText)
                        : escapeHtml(displayAnalysisText);
                    bodyHtml += `<div class="explanation-text">${safeAnalysisHtml}</div>`;
                } else if (displayAnalysisText.includes('【解题思维') || displayAnalysisText.includes('【各选项剖析') || q.teacherId) {
                    bodyHtml += `
                        <div class="video-transcript-box">
                            <div class="video-transcript-header">
                                <span style="font-size:15px;">🎙️</span>
                                <span class="video-transcript-title">名师原声精讲与考点拆解</span>
                            </div>
                            <div class="video-transcript-content">${formatTranscriptHtml(displayAnalysisText)}</div>
                        </div>`;
                } else {
                    bodyHtml += `<div class="explanation-text">${formatTranscriptHtml(displayAnalysisText)}</div>`;
                }
            } else if (!legacyTranscript) {
                bodyHtml += '<div class="explanation-text text-muted">暂无文字解析</div>';
            }
        }

        if (analysisPics.length > 0) {
            const loadAttr = (displayIdx === currentQuestionIndex) ? 'eager' : 'lazy';
            analysisPics.forEach((picSrc, idx) => {
                if (!isSafeImageUrl(picSrc)) return;
                const safeSrc = escapeHtml(picSrc);
                bodyHtml += `<div class="analysis-img-wrap" data-lightbox-src="${safeSrc}">
                    <img src="${safeSrc}" class="q-pic" alt="解析讲义配图${idx + 1}" loading="${loadAttr}" decoding="async" referrerpolicy="no-referrer">
                </div>`;
            });
        }

        // 粉笔式全站统计条（全站正确率 · 易错项 · 难度 · 考点）
        const statRateStr = String(q.correctRate || (!isShenlunOrMultiVer && rawAnalysis && (rawAnalysis.match(/全站正确率\s*([\d.]+%?)/) || [])[1]) || '').trim();
        const statErrStr = String(q.errorProne || (!isShenlunOrMultiVer && rawAnalysis && (rawAnalysis.match(/易错项\s*([A-D])/i) || [])[1]) || '').trim().toUpperCase();
        const statDiffStr = String(q.difficulty || '').trim().toUpperCase();
        const statKeypoints = Array.isArray(q.keypoints) ? q.keypoints.filter(Boolean).slice(0, 3) : [];
        let analysisStatsStripHtml = '';
        if (statRateStr || statErrStr || statDiffStr || statKeypoints.length > 0) {
            const chips = [];
            if (statRateStr) {
                const rateNum = parseFloat(statRateStr.replace('%', ''));
                const rateFormatted = statRateStr.endsWith('%') ? statRateStr : `${statRateStr}%`;
                const rateCls = !isNaN(rateNum)
                    ? (rateNum < 45 ? 'stat-rate-hard' : (rateNum < 70 ? 'stat-rate-mid' : 'stat-rate-easy'))
                    : '';
                chips.push(`<span class="analysis-stat-item"><span class="analysis-stat-label">全站正确率</span><strong class="analysis-stat-val ${rateCls}">${escapeHtml(rateFormatted)}</strong></span>`);
            }
            if (statErrStr) {
                chips.push(`<span class="analysis-stat-item"><span class="analysis-stat-label">易错项</span><strong class="analysis-stat-val stat-err-val">${escapeHtml(statErrStr)}</strong></span>`);
            }
            if (statDiffStr) {
                const diffMap = { S: 'S · 极难', A: 'A · 较难', B: 'B · 中等', C: 'C · 简单' };
                const diffText = diffMap[statDiffStr] || statDiffStr;
                const diffCls = `stat-diff-${statDiffStr.toLowerCase()}`;
                chips.push(`<span class="analysis-stat-item"><span class="analysis-stat-label">难度</span><span class="analysis-diff-badge ${diffCls}">${escapeHtml(diffText)}</span></span>`);
            }
            if (statKeypoints.length > 0) {
                const kpHtml = statKeypoints.map(k => `<span class="analysis-kp-chip">${escapeHtml(k)}</span>`).join('');
                chips.push(`<span class="analysis-stat-item analysis-stat-kps"><span class="analysis-stat-label">考点</span>${kpHtml}</span>`);
            }
            analysisStatsStripHtml = `<div class="analysis-stats-strip">${chips.join('')}</div>`;
        }

        const analysisVideoBtnHtml = videoMeta
            ? `<button type="button" class="analysis-video-btn" onclick="event.stopPropagation(); openQuestionVideoModal(${s})" title="打开博主视频解析弹窗，精准定位至 ${escapeHtml(videoMeta.timeLabel || '00:00')}">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>
                    <span>${escapeHtml(videoMeta.creatorName || '博主')}视频精讲${videoMeta.timeLabel ? ' · ' + escapeHtml(videoMeta.timeLabel) : ''}</span>
               </button>`
            : '';

        cardHtml += `<div class="analysis-box">
                        <div class="analysis-header-fenbi">
                            <div class="analysis-title-group">
                                <span class="bulb-icon">💡</span>
                                <strong>${isShenlunOrMultiVer ? '多版本参考答案与解析' : '试题深度解析'}</strong>
                                ${analysisVideoBtnHtml}
                            </div>
                            ${stdAns ? `<div class="analysis-std-ans">
                                <span>标准答案</span>
                                <strong>${stdAns}</strong>
                            </div>` : ''}
                        </div>
                        ${analysisStatsStripHtml}
                        <div class="explanation-body">
                            ${bodyHtml}
                        </div>
                     </div>`;
    }

    // 做题复盘与错因记录区
    cardHtml += renderQuestionNotesSection(s, curQNoteObj);

    cardHtml += `</div>`;
    return cardHtml;
}

// 桌面端智能分页算法（25 题/页，材料题整组绝不拆页）
function buildDesktopPageRanges(filtered) {
    if (!filtered || filtered.length === 0) return [];
    const units = [];
    let idx = 0;
    while (idx < filtered.length) {
        const matKey = getQuestionMaterialGroupKey(filtered[idx].q);
        if (matKey) {
            const start = idx;
            while (idx < filtered.length && getQuestionMaterialGroupKey(filtered[idx].q) === matKey) {
                idx++;
            }
            units.push({ start, end: idx, count: idx - start });
        } else {
            units.push({ start: idx, end: idx + 1, count: 1 });
            idx++;
        }
    }

    const pages = [];
    let curStart = 0;
    let curCount = 0;
    units.forEach(u => {
        if (curCount > 0 && curCount + u.count > DESKTOP_PAGE_SIZE) {
            pages.push({ start: curStart, end: u.start });
            curStart = u.start;
            curCount = u.count;
        } else {
            curCount += u.count;
        }
    });
    if (curCount > 0) {
        pages.push({ start: curStart, end: filtered.length });
    }
    return pages;
}

function goToDesktopPage(pageNum) {
    if (!cachedPageRanges || cachedPageRanges.length === 0) return;
    const p = Math.min(Math.max(1, pageNum), cachedPageRanges.length);
    currentDesktopPage = p;
    const range = cachedPageRanges[p - 1];
    const questions = getQuestions();
    // 把聚焦题设为该页第一题
    const curFlags = flaggedQuestions[currentPaperId] || {};
    const filtered = [];
    questions.forEach((q, idx) => {
        const s = q.serialNumber;
        if (onlyWrongFilter && checkIsCorrect(q)) return;
        if (onlyFlagFilter && !curFlags[s]) return;
        filtered.push({ q, displayIdx: idx + 1 });
    });
    if (range && filtered[range.start]) {
        currentQuestionIndex = filtered[range.start].displayIdx;
    }
    renderQuestions();
    renderSheet();
    updateFocusCard(currentQuestionIndex, false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderPaginationBar(filtered, pageRanges, curPage) {
    const bar = document.getElementById('questions-pagination-bar');
    if (!bar) return;
    if (!pageRanges || pageRanges.length <= 1 || isPrintingFullPaper || window.innerWidth <= 768) {
        bar.replaceChildren();
        return;
    }
    const r = pageRanges[curPage - 1];
    const firstDisp = filtered[r.start] ? filtered[r.start].displayIdx : (r.start + 1);
    const lastDisp = filtered[r.end - 1] ? filtered[r.end - 1].displayIdx : r.end;

    const totalPages = pageRanges.length;
    let pageBtns = '';
    for (let p = 1; p <= totalPages; p++) {
        if (totalPages > 9 && Math.abs(p - curPage) > 2 && p !== 1 && p !== totalPages) {
            if (p === 2 || p === totalPages - 1) pageBtns += `<span style="color:#94a3b8; padding:0 4px;">...</span>`;
            continue;
        }
        pageBtns += `<button type="button" class="page-btn ${p === curPage ? 'active' : ''}" onclick="goToDesktopPage(${p})">${p}</button>`;
    }

    bar.innerHTML = `
    <div class="pagination-bar">
        <div class="pagination-info">
            当前显示：第 <strong>${firstDisp}–${lastDisp}</strong> 题 · 第 <strong>${curPage} / ${totalPages}</strong> 页（共 ${filtered.length} 题）
        </div>
        <div class="pagination-btns">
            <button type="button" class="page-btn" ${curPage <= 1 ? 'disabled' : ''} onclick="goToDesktopPage(${curPage - 1})">← 上一页</button>
            ${pageBtns}
            <button type="button" class="page-btn" ${curPage >= totalPages ? 'disabled' : ''} onclick="goToDesktopPage(${curPage + 1})">下一页 →</button>
        </div>
    </div>`;
}

// 主试题列表渲染（桌面端 25 题分页且材料题整组不拆页；移动端仅渲染当前聚焦题；首页绝不渲染 DOM）
function renderQuestions() {
    // 严格保护：首页大厅与知识视图严禁渲染任何题目 DOM
    if (typeof activeAppView !== 'undefined' && activeAppView !== 'practice' && !isPrintingFullPaper) {
        return;
    }

    const container = document.getElementById('questions-list');
    if (!container) return;
    const questions = getQuestions();
    const curPaperAns = userAnswers[currentPaperId] || {};
    const isSubmitted = !!examSubmitted[currentPaperId];
    const curFlags = flaggedQuestions[currentPaperId] || {};
    const curTimes = questionTimeSpent[currentPaperId] || {};

    // 数量 25 秒建模快练独立模式
    if (currentMode === 'quant_drill' && !isPrintingFullPaper && typeof renderQuantDrillView === 'function') {
        renderQuantDrillView(container, questions, false);
        return;
    }

    // 极速录卡独立模式：隐藏冗长题干与解析，按模块/题型渲染紧凑键盘录卡网格
    if (currentMode === 'answer_sheet' && !isPrintingFullPaper) {
        renderAnswerSheetEntryView(container, questions, curPaperAns);
        return;
    }

    // 错题查看顶部：按学科（全部/行测/公安/申论）+ 一级模块聚类筛选 + 一键打包错题喂给 AI
    let wrongHeaderHtml = '';
    if (currentMode === 'wrong') {
        const allWrongs = getActiveWrongsList();
        const domCounts = { all: allWrongs.length, xingce: 0, police: 0, shenlun: 0 };
        const modCounts = {};
        allWrongs.forEach(w => {
            const m = getWrongItemMeta(w);
            if (domCounts[m.domain] !== undefined) domCounts[m.domain]++;
            if (wrongDomainFilter === 'all' || m.domain === wrongDomainFilter) {
                modCounts[m.module] = (modCounts[m.module] || 0) + 1;
            }
        });

        const modEntries = Object.entries(modCounts).sort((a, b) => b[1] - a[1]);
        const modPillsHtml = modEntries.length > 0 ? `
            <div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; padding-top:8px; border-top:1px dashed #e2e8f0;">
                <button type="button" class="hub-pill ${wrongModuleFilter === '' ? 'active' : ''}" onclick="setWrongModuleFilter('')">全部模块</button>
                ${modEntries.map(([modName, cnt]) => `<button type="button" class="hub-pill ${wrongModuleFilter === modName ? 'active' : ''}" onclick="setWrongModuleFilter('${escapeHtml(modName)}')">${escapeHtml(modName)} <span class="pill-cnt">${cnt}</span></button>`).join('')}
            </div>` : '';

        wrongHeaderHtml = `
        <div class="wrong-filter-bar" style="flex-direction:column; align-items:stretch;">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                    <button class="wrong-filter-tab ${wrongDomainFilter === 'all' ? 'active' : ''}" onclick="setWrongDomainFilter('all')">全部 (${domCounts.all})</button>
                    <button class="wrong-filter-tab ${wrongDomainFilter === 'xingce' ? 'active' : ''}" onclick="setWrongDomainFilter('xingce')">📐 行测 (${domCounts.xingce})</button>
                    <button class="wrong-filter-tab ${wrongDomainFilter === 'police' ? 'active' : ''}" onclick="setWrongDomainFilter('police')">🛡️ 公安 (${domCounts.police})</button>
                    ${domCounts.shenlun > 0 ? `<button class="wrong-filter-tab ${wrongDomainFilter === 'shenlun' ? 'active' : ''}" onclick="setWrongDomainFilter('shenlun')">✍️ 申论 (${domCounts.shenlun})</button>` : ''}
                </div>
                <button type="button" class="btn btn-sm" style="background:#eff6ff; border-color:#93c5fd; color:#1d4ed8; font-weight:700;" onclick="exportAiWrongPack('wrong_center')">📋 一键打包错题喂给 AI</button>
            </div>
            ${modPillsHtml}
        </div>`;
    }

    if (questions.length === 0) {
        const pgBar = document.getElementById('questions-pagination-bar');
        if (pgBar) pgBar.replaceChildren();
        if (currentMode === 'wrong') {
            const domLabelMap = { xingce: '行测', police: '公安', shenlun: '申论', all: '全部' };
            const catName = wrongModuleFilter || domLabelMap[wrongDomainFilter] || '全部';
            container.innerHTML = wrongHeaderHtml + `<div style="text-align:center; padding:44px 20px; color:#64748b; font-size:14.5px; background:#fff; border-radius:12px; margin:16px 0;">
                <strong>当前暂无【${escapeHtml(catName)}】错题记录</strong>
            </div>`;
            return;
        }
        container.innerHTML = '<div style="text-align:center; padding:50px 20px; color:#64748b;">当前队列暂无题目</div>';
        return;
    }

    const filtered = [];
    questions.forEach((q, idx) => {
        const s = q.serialNumber;
        if (onlyWrongFilter && checkIsCorrect(q)) return;
        if (onlyFlagFilter && !curFlags[s]) return;
        filtered.push({ q, displayIdx: idx + 1 });
    });

    // 区分「整套试卷」与「自筛选/错题/收藏/抽卡队列」
    const curPaperObj = allPapers[currentPaperId];
    const isFullPaper = isFullExamPaper(curPaperObj);

    const sectionCounts = [];
    if (isFullPaper) {
        let cursor = 0;
        while (cursor < filtered.length) {
            const secKey = getQuestionSectionGroupName(filtered[cursor].q, curPaperObj, false);
            let count = 0;
            const startIdx = cursor;
            while (cursor < filtered.length && getQuestionSectionGroupName(filtered[cursor].q, curPaperObj, false) === secKey) {
                count++;
                cursor++;
            }
            sectionCounts.push({ startIdx, secKey, count });
        }
    }
    const sectionStartMap = {};
    const cnNums = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
    sectionCounts.forEach((sec, idx) => {
        sectionStartMap[sec.startIdx] = { ...sec, partNum: idx + 1, totalParts: sectionCounts.length };
    });

    // 计算本次实际渲染范围：移动端单题滑屏；桌面端与打印全量渲染（已移除桌面分页）
    let renderStart = 0;
    let renderEnd = filtered.length;
    const isMobileSingleRender = (!isPrintingFullPaper && window.innerWidth <= 768);
    cachedPageRanges = [];
    const pgBar = document.getElementById('questions-pagination-bar');
    if (pgBar) pgBar.replaceChildren();

    if (isMobileSingleRender && filtered.length > 0) {
        let focusPos = filtered.findIndex(it => it.displayIdx === currentQuestionIndex);
        if (focusPos < 0) focusPos = 0;
        renderStart = focusPos;
        renderEnd = focusPos + 1;
    }

    let html = '';
    let i = renderStart;

    while (i < renderEnd) {
        const item = filtered[i];
        const q = item.q;
        const displayIdx = item.displayIdx;

        // 动态分段标题（仅整套多模块试卷展示，单模块套卷不重复打印大横幅以释放首屏视野）
        if (!isMobileSingleRender && isFullPaper && sectionStartMap[i] && sectionStartMap[i].totalParts > 1) {
            const sec = sectionStartMap[i];
            const partPrefix = `第${cnNums[sec.partNum - 1] || sec.partNum}部分：`;
            const multiHint = sec.secKey.includes('多选') ? '，多选、少选、错选均不得分' : '';
            html += `<div class="section-header">${partPrefix}${sec.secKey}（共${sec.count}题${multiHint}）</div>`;
        }

        // 材料/情境分析题（桌面端固定粉笔左右分栏圆角卡片 + 中间拖拽分割条 + 右侧子题吸顶页签）
        const curMat = getQuestionMaterial(q);
        const curMatKey = getQuestionMaterialGroupKey(q);
        if (curMat && curMatKey) {
            const matImgs = curMat.images || [];
            const groupItems = [];

            if (isMobileSingleRender) {
                // 移动端仅渲染当前这一题 + 其所属材料（保持原有 36vh 上材料 + 下单题滑屏体验不变）
                groupItems.push(filtered[i]);
                i++;
            } else {
                while (i < renderEnd && getQuestionMaterialGroupKey(filtered[i].q) === curMatKey) {
                    groupItems.push(filtered[i]);
                    i++;
                }
            }

            const startNum = groupItems[0].displayIdx;
            const endNum = groupItems[groupItems.length - 1].displayIdx;
            const firstLabelNum = isFullPaper ? (groupItems[0].q.serialNumber || startNum) : startNum;
            const lastLabelNum = isFullPaper ? (groupItems[groupItems.length - 1].q.serialNumber || endNum) : endNum;
            const groupId = `scenario-group-${startNum}-${endNum}`;
            const matId = `mat-text-${startNum}`;
            const groupHasActive = groupItems.some(gi => gi.displayIdx === currentQuestionIndex);
            const activeSubIdx = groupHasActive ? currentQuestionIndex : groupItems[0].displayIdx;

            const matTablesHtml = renderMaterialTablesHtml(curMat.tables || []);
            const matImgsHtml = matImgs.length > 0 ? `
                <div class="material-imgs-gallery">
                    ${matImgs.map((imgSrc, idx) => `
                        <div class="material-img-wrap" data-lightbox-src="${escapeHtml(imgSrc)}">
                            <img src="${escapeHtml(imgSrc)}" class="zoomable-img" alt="材料配图${idx + 1}" loading="lazy" referrerpolicy="no-referrer">
                        </div>
                    `).join('')}
                </div>` : '';

            html += `<div class="scenario-split-wrapper layout-split${groupHasActive ? ' has-active-focus' : ''}" id="${groupId}">
                        <!-- 左侧材料栏 -->
                        <div class="scenario-material-col" id="material-col-${startNum}">
                            <div class="material-col-header">
                                <div class="material-title-badge">
                                    <span class="fb-material-pill">材料</span>
                                    <span class="material-range-pill">${firstLabelNum === lastLabelNum ? `第 ${firstLabelNum} 题` : `${firstLabelNum}–${lastLabelNum}题`}</span>
                                </div>
                                <div class="material-tools">
                                    <button type="button" class="btn-tool-pill" onclick="adjustMaterialZoom(-1)" title="缩小材料字号">A-</button>
                                    <button type="button" class="btn-tool-pill" onclick="adjustMaterialZoom(1)" title="放大材料字号">A+</button>
                                    <button type="button" class="btn-tool-pill" onclick="copyScenarioMaterialText('${matId}', this)" title="复制本段材料">📋 复制</button>
                                </div>
                            </div>
                            <div class="material-col-body" id="${matId}" style="font-size:${materialFontSize}px;">
                                ${curMat.text ? `<div class="material-text-content">${formatMaterialTextHtml(curMat.text, matImgs.length > 0 || Boolean(matTablesHtml))}</div>` : ''}
                                ${matTablesHtml}
                                ${matImgsHtml}
                            </div>
                        </div>

                        <!-- 中间可拖拽宽度分割条（桌面端分屏模式可见） -->
                        <div class="scenario-resizer" title="左右拖拽调节材料与题目栏宽度（30%~70%）" onpointerdown="startScenarioResize(event, this)">
                            <div class="scenario-resizer-grip"></div>
                        </div>

                        <!-- 右侧对应子题目栏 -->
                        <div class="scenario-questions-col" onscroll="syncScenarioSubNavOnScroll(this)">
                            ${!isMobileSingleRender ? `<div class="scenario-sub-nav">
                                <div class="sub-nav-pills">
                                    ${groupItems.map(gi => {
                                        const tabNum = isFullPaper ? (gi.q.serialNumber || gi.displayIdx) : gi.displayIdx;
                                        return `
                                        <a href="#q-${gi.displayIdx}" class="sub-nav-pill ${gi.displayIdx === activeSubIdx ? 'active' : ''}" 
                                           data-idx="${gi.displayIdx}" onclick="scrollScenarioToQuestion(${gi.displayIdx}, this, event)">
                                           ${tabNum}题
                                        </a>`;
                                    }).join('')}
                                </div>
                                <button type="button" class="btn-scenario-group-collapse" onclick="toggleScenarioGroupCollapse('${groupId}', this)" title="折叠或展开本组材料与题目" aria-label="折叠或展开本组">▾</button>
                            </div>` : ''}
                            <div class="scenario-questions-body">
                                ${groupItems.map(gi => renderSingleQuestionCard(gi.q, gi.displayIdx, curPaperAns, isSubmitted, curFlags, curTimes)).join('')}
                            </div>
                        </div>
                     </div>`;
        } else {
            html += renderSingleQuestionCard(q, displayIdx, curPaperAns, isSubmitted, curFlags, curTimes);
            i++;
        }
    }

    container.innerHTML = (currentMode === 'wrong' ? wrongHeaderHtml : '') + html;
    applyScenarioSplitRatio();
    if (typeof GKTUI !== 'undefined' && GKTUI.renderMath) GKTUI.renderMath(container);
}


// 判断当前是否为「整套试卷」（真题 / 模考 / 专题套卷），区别于自筛选/错题/收藏/抽卡
function isFullExamPaper(paper) {
    if (currentMode === 'wrong') return false;
    if (!paper) return false;
    if (paper.groupByModule) return true;
    if (paper.isCardDraw || paper._isVirtualFilter) return false;
    const pid = paper.id || currentPaperId;
    if (pid === 'paper_filtered_view' || pid === 'paper_flagged_view' || pid === 'paper_card_draw') return false;
    return true;
}

// 统一题型/模块分组名（供答题卡分组与题目分段标题共用）
function getQuestionSectionGroupName(qItem, paperObj, shortForSheet = false) {
    const dom = (paperObj && paperObj.domain) || (qItem && qItem.domain) || '';
    if (dom === 'xingce') {
        const mod = (qItem && qItem.module) ? String(qItem.module).trim() : '综合';
        if (shortForSheet && mod === '言语理解与表达') return '言语理解';
        return mod || '综合';
    }
    if (dom === 'police') {
        if (getQuestionMaterial(qItem)) return '情境分析题';
        const tl = String((qItem && qItem.type_label) || '').trim();
        if (qItem && (qItem.is_multi || tl.includes('多选'))) return '多项选择题';
        return '单项选择题';
    }
    if (dom === 'shenlun') {
        return (qItem && qItem.year) ? `${qItem.year}年 申论` : ((qItem && qItem.module) || '申论作答');
    }
    if (getQuestionMaterial(qItem)) return '情境/材料分析题';
    const tl = String((qItem && qItem.type_label) || '').trim();
    if (tl) return tl;
    return (qItem && qItem.is_multi) ? '多项选择题' : '单项选择题';
}

// 渲染答题卡（整套试卷按行测模块/公安题型动态分组并显示原卷题号；自筛选/错题/收藏/抽卡平铺 1..N + 来源提示）
function renderSheet() {
    const grid = document.getElementById('sheet-grid');
    if (!grid) return;
    const legendCorrect = document.getElementById('legend-correct');
    const legendWrong = document.getElementById('legend-wrong');
    const questions = getQuestions();
    const curPaperObj = allPapers[currentPaperId];
    const isFullPaper = isFullExamPaper(curPaperObj);
    const isSubmitted = !!examSubmitted[currentPaperId];

    const showGrading = (currentMode === 'exam' && isSubmitted) || currentMode === 'practice' || currentMode === 'wrong';
    if (legendCorrect) legendCorrect.style.display = 'none';
    if (legendWrong) legendWrong.style.display = showGrading ? 'inline-block' : 'none';

    function buildSheetBtnHtml(q, displayIdx) {
        const s = q.serialNumber;
        const myAns = getEffectiveAnsForQuestion(q);
        let cls = 'sheet-btn';

        if (displayIdx === currentQuestionIndex) cls += ' current-active';
        if (getEffectiveFlagForQuestion(q)) cls += ' flagged';
        const noteObj = getEffectiveNoteForQuestion(q);
        const hasNotes = !!((noteObj.tags && noteObj.tags.length > 0) || (noteObj.note && noteObj.note.trim()));
        if (hasNotes) cls += ' has-notes';

        if (myAns.length > 0) {
            cls += ' done';
        }
        let isItemEvaluated = false;
        if (currentMode === 'exam') isItemEvaluated = isSubmitted;
        else if (currentMode === 'practice' || currentMode === 'wrong') {
            isItemEvaluated = (!q.is_multi ? myAns.length > 0 : !!(multiSubmitted[currentPaperId] && multiSubmitted[currentPaperId][s]));
        }

        if (showGrading && isItemEvaluated && hasOfficialAnswer(q) && !checkIsCorrect(q)) {
            cls += ' wrong';
        }

        const labelNum = isFullPaper ? (q.serialNumber || displayIdx) : displayIdx;
        const origSn = q.originSerialNumber || q.serialNumber || displayIdx;
        const tipParts = [];
        if (!isFullPaper) {
            if (q.year) tipParts.push(`${q.year}年`);
            if (q.module) tipParts.push(q.module);
            tipParts.push(`第${origSn}题`);
        } else {
            if (q.module) tipParts.push(q.module);
            tipParts.push(`第${labelNum}题`);
        }
        const titleAttr = escapeHtml(tipParts.join(' · '));

        return `<a href="#q-${displayIdx}" class="${cls}" data-idx="${displayIdx}" title="${titleAttr}" onclick="handleSheetJump(${displayIdx})">
                    <span>${labelNum}</span>
                 </a>`;
    }

    if (isFullPaper && questions.length > 0) {
        // 按顺序动态归组（行测按一级模块，公安按单选/多选/情境，不写死题号）
        const groups = [];
        const groupMap = {};
        questions.forEach((q, idx) => {
            const gName = getQuestionSectionGroupName(q, curPaperObj, true);
            if (!groupMap[gName]) {
                groupMap[gName] = { name: gName, items: [] };
                groups.push(groupMap[gName]);
            }
            groupMap[gName].items.push({ q, displayIdx: idx + 1 });
        });

        grid.classList.add('sheet-grouped');
        grid.innerHTML = groups.map(g => `
            <div class="sheet-group-block">
                <div class="sheet-group-title">
                    <span>${escapeHtml(g.name)}</span>
                    <span class="sheet-group-cnt">${g.items.length}题</span>
                </div>
                <div class="sheet-group-grid">
                    ${g.items.map(it => buildSheetBtnHtml(it.q, it.displayIdx)).join('')}
                </div>
            </div>`).join('');
    } else {
        grid.classList.remove('sheet-grouped');
        grid.innerHTML = questions.map((q, idx) => buildSheetBtnHtml(q, idx + 1)).join('');
    }
}

function handleSheetJump(displayIdx) {
    updateFocusCard(displayIdx, true);
}

// 选项点击事件（集成错题消灭机制与 Pace 节奏监控）
function findDisplayIdxBySerial(serialNumber) {
    const questions = getQuestions();
    const idx = questions.findIndex(item => item.serialNumber === serialNumber);
    return idx >= 0 ? (idx + 1) : currentQuestionIndex;
}

function handleOptionClick(serialNumber, optChar, isMulti) {
    if (currentMode === 'browse' || currentMode === 'wrong') return;
    if (currentMode === 'exam' && examSubmitted[currentPaperId]) return;

    const questions = getQuestions();
    const qIdx = questions.findIndex(item => item.serialNumber === serialNumber);
    if (qIdx === -1) return;
    const q = questions[qIdx];

    // 始终使用当前列表中的真实位置 (1..N)，严禁直接把原题 serialNumber 赋给 currentQuestionIndex
    currentQuestionIndex = qIdx + 1;
    recordCurrentQuestionPace();

    if (!userAnswers[currentPaperId]) userAnswers[currentPaperId] = {};
    if (!answerTimestamps[currentPaperId]) answerTimestamps[currentPaperId] = {};
    if (!multiSubmitted[currentPaperId]) multiSubmitted[currentPaperId] = {};

    const curPaperAns = userAnswers[currentPaperId];
    if (!curPaperAns[serialNumber]) curPaperAns[serialNumber] = [];
    const now = Date.now();

    if (!isMulti) {
        const wasAlreadyAnswered = Array.isArray(curPaperAns[serialNumber]) && curPaperAns[serialNumber].length > 0;
        curPaperAns[serialNumber] = [optChar];
        answerTimestamps[currentPaperId][serialNumber] = now;

        // 抽卡模式下同步记录原题作答时间戳与最低耗时
        const timeTarget = getEffectiveTimeTarget(q);
        if (!questionTimeSpent[timeTarget.pid]) questionTimeSpent[timeTarget.pid] = {};
        if (!questionTimeSpent[timeTarget.pid][timeTarget.serial]) {
            questionTimeSpent[timeTarget.pid][timeTarget.serial] = 1;
            if (timeTarget.pid !== currentPaperId) {
                if (!questionTimeSpent[currentPaperId]) questionTimeSpent[currentPaperId] = {};
                questionTimeSpent[currentPaperId][serialNumber] = 1;
            }
            updateCircleDisplay(currentQuestionIndex, 1);
        }

        stopSprintCountdown();
        stopLiveQuestionTimer();
        const isRight = checkIsCorrect(q);
        // 模考模式统一在 submitExam() 判分入错题本，避免选选项+交卷双倍叠加 wrongCount
        if (currentMode !== 'exam') {
            updateWrongRecord(q, isRight);
        }

        persistUserData();
        if (!wasAlreadyAnswered && typeof GKTStore !== 'undefined' && GKTStore.recordDailyActivity) {
            GKTStore.recordDailyActivity({ answered: 1, correct: isRight ? 1 : 0 });
        }
        rerenderSingleQuestionCard(serialNumber);
        renderSheet();
        updateMobileUI();

        // 统一使用原题存疑标记（修复抽卡模式下存疑标记判断错位）
        const isFlagged = getEffectiveFlagForQuestion(q);
        if (currentMode === 'exam') {
            setTimeout(() => { nextQuestion(); }, 220);
        } else if (currentMode === 'practice' || (allPapers[currentPaperId] && allPapers[currentPaperId].isCardDraw)) {
            if (isRight) {
                if (autoJumpOnCorrect && !isFlagged) {
                    setTimeout(() => { nextQuestion(); }, 280);
                }
            }
        }
    } else {
        if (currentMode === 'practice' && multiSubmitted[currentPaperId] && multiSubmitted[currentPaperId][serialNumber]) {
            return;
        }

        const idx = curPaperAns[serialNumber].indexOf(optChar);
        if (idx >= 0) {
            curPaperAns[serialNumber].splice(idx, 1);
        } else {
            curPaperAns[serialNumber].push(optChar);
        }
        answerTimestamps[currentPaperId][serialNumber] = now;

        persistUserData();
        rerenderSingleQuestionCard(serialNumber);
        renderSheet();
        updateMobileUI();
    }
}

// 多选题提交
function submitMultiQuestion(serialNumber) {
    const questions = getQuestions();
    const qIdx = questions.findIndex(item => item.serialNumber === serialNumber);
    if (qIdx === -1) return;
    const q = questions[qIdx];
    currentQuestionIndex = qIdx + 1;

    if (!userAnswers[currentPaperId]) userAnswers[currentPaperId] = {};
    if (!answerTimestamps[currentPaperId]) answerTimestamps[currentPaperId] = {};
    if (!multiSubmitted[currentPaperId]) multiSubmitted[currentPaperId] = {};
    const curPaperAns = userAnswers[currentPaperId];
    const mySelected = curPaperAns[serialNumber] || [];

    if (mySelected.length === 0) {
        alert('多选题请至少选择一个选项后再确认！');
        return;
    }

    multiSubmitted[currentPaperId][serialNumber] = true;
    answerTimestamps[currentPaperId][serialNumber] = Date.now();
    stopSprintCountdown();
    stopLiveQuestionTimer();

    const timeTarget = getEffectiveTimeTarget(q);
    if (!questionTimeSpent[timeTarget.pid]) questionTimeSpent[timeTarget.pid] = {};
    if (!questionTimeSpent[timeTarget.pid][timeTarget.serial]) {
        questionTimeSpent[timeTarget.pid][timeTarget.serial] = 1;
        if (timeTarget.pid !== currentPaperId) {
            if (!questionTimeSpent[currentPaperId]) questionTimeSpent[currentPaperId] = {};
            questionTimeSpent[currentPaperId][serialNumber] = 1;
        }
        updateCircleDisplay(currentQuestionIndex, 1);
    }

    const isRight = checkIsCorrect(q);
    updateWrongRecord(q, isRight);
    persistUserData();
    if (typeof GKTStore !== 'undefined' && GKTStore.recordDailyActivity) {
        GKTStore.recordDailyActivity({ answered: 1, correct: isRight ? 1 : 0 });
    }
    rerenderSingleQuestionCard(serialNumber);
    renderSheet();
    updateMobileUI();

    const isFlagged = getEffectiveFlagForQuestion(q);
    if (isRight && autoJumpOnCorrect && !isFlagged) {
        setTimeout(() => { nextQuestion(); }, 350);
    }
}

// 重新作答单题
function retryQuestion(serialNumber) {
    const displayIdx = findDisplayIdxBySerial(serialNumber);
    currentQuestionIndex = displayIdx;
    if (multiSubmitted[currentPaperId]) {
        delete multiSubmitted[currentPaperId][serialNumber];
    }
    if (userAnswers[currentPaperId]) {
        delete userAnswers[currentPaperId][serialNumber];
    }
    if (!answerTimestamps[currentPaperId]) answerTimestamps[currentPaperId] = {};
    answerTimestamps[currentPaperId][serialNumber] = Date.now();
    persistUserData();
    renderQuestions();
    renderSheet();
    updateFocusCard(displayIdx, false);
}

// 错题记录更新（轻量指针模式：只存 id/paperId/serialNumber 等元数据，绝不拷贝 qObj）
function updateWrongRecord(q, isRight) {
    if (!hasOfficialAnswer(q)) return;
    const origPid = getOriginPaperId(q);
    const origSerial = getOriginSerial(q);
    const uniqueKey = q.wrongUniqueKey || q.id || `${origPid}_${origSerial}`;
    const now = Date.now();
    if (!isRight) {
        if (!globalWrongBank[uniqueKey]) {
            globalWrongBank[uniqueKey] = {
                id: uniqueKey,
                paperId: origPid,
                serialNumber: origSerial,
                wrongCount: 0,
                correctStreak: 0,
                mastered: false,
                lastWrongTime: now,
                updatedAt: now
            };
        }
        globalWrongBank[uniqueKey].wrongCount = (globalWrongBank[uniqueKey].wrongCount || 0) + 1;
        globalWrongBank[uniqueKey].correctStreak = 0;
        globalWrongBank[uniqueKey].mastered = false;
        globalWrongBank[uniqueKey].lastWrongTime = now;
        globalWrongBank[uniqueKey].updatedAt = now;
        delete globalWrongBank[uniqueKey].deletedAt;
    } else {
        if (globalWrongBank[uniqueKey]) {
            globalWrongBank[uniqueKey].correctStreak = (globalWrongBank[uniqueKey].correctStreak || 0) + 1;
            globalWrongBank[uniqueKey].updatedAt = now;
        }
    }
}

// 工具函数
function getCorrectList(q) {
    const ans = getQuestionAnswer(q);
    return ans.replace(/[^A-Za-z]/g, '').split('');
}

function hasOfficialAnswer(q) {
    return getCorrectList(q).length > 0;
}

function checkIsCorrect(q) {
    const mySelected = getEffectiveAnsForQuestion(q);
    const user = mySelected.toSorted().join('');
    const correct = getCorrectList(q).sort().join('');
    return user.length > 0 && user === correct;
}

// 交卷与做题诊断
function submitExam() {
    recordCurrentQuestionPace();
    const questions = getQuestions();
    if (!questions || questions.length === 0) return;

    const curPaperAns = userAnswers[currentPaperId] || {};
    const curFlags = flaggedQuestions[currentPaperId] || {};
    const curTimes = questionTimeSpent[currentPaperId] || {};
    const answeredCount = Object.keys(curPaperAns).filter(k => curPaperAns[k].length > 0).length;

    if (answeredCount < questions.length) {
        const confirmSubmit = confirm(`当前试卷共有 ${questions.length} 题，你还有 ${questions.length - answeredCount} 题未完成，确认交卷吗？`);
        if (!confirmSubmit) return;
    }

    examSubmitted[currentPaperId] = true;
    stopTimer();

    let correctCount = 0;
    let gradableCount = 0;
    let slowCount = 0;
    let flagTotal = 0;
    let flagCorrect = 0;

    questions.forEach(q => {
        const hasKey = hasOfficialAnswer(q);
        const isRight = hasKey && checkIsCorrect(q);
        if (hasKey) {
            gradableCount++;
            if (isRight) correctCount++;
            // 错题维护（仅对有标准答案的题目判错入库）
            updateWrongRecord(q, isRight);
        }

        // 存疑诊断
        if (curFlags[q.serialNumber]) {
            flagTotal++;
            if (isRight) flagCorrect++;
        }

        // 耗时监控
        if ((curTimes[q.serialNumber] || 0) >= 90) {
            slowCount++;
        }
    });

    const fullScore = gradableCount > 0 ? gradableCount : questions.length;
    const score = correctCount;
    const wrongCount = Math.max(0, fullScore - correctCount);
    const rate = fullScore > 0 ? Math.round((correctCount / fullScore) * 100) : 0;
    const examDuration = getPaperExamDuration(allPapers[currentPaperId]);
    const totalSecs = Math.max(0, examDuration - (examRemainingTime[currentPaperId] || 0));
    const avgSecs = Math.round(totalSecs / fullScore);

    document.getElementById('modal-score').innerText = score;
    const unitEl = document.getElementById('modal-score-unit');
    if (unitEl) unitEl.innerText = `分 (满分${fullScore})`;
    document.getElementById('modal-correct').innerText = correctCount;
    document.getElementById('modal-wrong').innerText = wrongCount;
    document.getElementById('modal-rate').innerText = rate + '%';

    document.getElementById('modal-pace-avg').innerText = `${totalSecs}秒 (平均 ${avgSecs}秒/题)`;
    document.getElementById('modal-pace-slow').innerText = `${slowCount} 题 (用时偏长需警惕)`;
    document.getElementById('modal-flag-stat').innerText = `${flagTotal} 题 (蒙对 ${flagCorrect} / 答错 ${flagTotal - flagCorrect})`;

    document.getElementById('score-modal').style.display = 'flex';
    const examCtrl = document.getElementById('exam-controls');
    if (examCtrl) examCtrl.style.display = 'none';
    const btnFilterWrongEl = document.getElementById('btn-filter-wrong');
    if (btnFilterWrongEl) btnFilterWrongEl.style.display = 'block';

    persistUserData();
    renderQuestions();
    renderSheet();
    updateFocusCard(currentQuestionIndex, false);
}

// 筛选控制
function toggleOnlyWrong() {
    onlyWrongFilter = !onlyWrongFilter;
    onlyFlagFilter = false;
    const btn = document.getElementById('btn-filter-wrong');
    if (btn) btn.innerText = onlyWrongFilter ? '👀 查看全部题目' : '❌ 只看错题';
    renderQuestions();
}

function toggleOnlyFlagged() {
    onlyFlagFilter = !onlyFlagFilter;
    onlyWrongFilter = false;
    const btn = document.getElementById('btn-filter-flag');
    if (btn) btn.innerText = onlyFlagFilter ? '👀 查看全部题目' : '🚩 只看标记存疑题';
    renderQuestions();
}

function closeModalAndReview() {
    document.getElementById('score-modal').style.display = 'none';
    onlyWrongFilter = false;
    onlyFlagFilter = false;
    renderQuestions();
}

function closeModalAndFilterWrong() {
    document.getElementById('score-modal').style.display = 'none';
    onlyWrongFilter = true;
    onlyFlagFilter = false;
    const btn = document.getElementById('btn-filter-wrong');
    if (btn) btn.innerText = '👀 查看全部题目';
    renderQuestions();
}

// 清空当前试卷作答（写入 paperResetAt 墓碑，确保云同步准确传播重置状态）
function resetExamAnswers() {
    if (!confirm('确定要清空当前试卷的所有作答记录并重新开始吗？')) return;
    const now = Date.now();
    userAnswers[currentPaperId] = {};
    answerTimestamps[currentPaperId] = {};
    multiSubmitted[currentPaperId] = {};
    flaggedQuestions[currentPaperId] = {};
    questionTimeSpent[currentPaperId] = {};
    examSubmitted[currentPaperId] = false;
    paperResetAt[currentPaperId] = now;
    examRemainingTime[currentPaperId] = getPaperExamDuration(allPapers[currentPaperId]);
    onlyWrongFilter = false;
    onlyFlagFilter = false;
    const btnFilterWrong = document.getElementById('btn-filter-wrong');
    if (btnFilterWrong) btnFilterWrong.style.display = 'none';
    if (currentMode === 'exam') startTimer();
    persistUserData();
    renderQuestions();
    renderSheet();
    updateFocusCard(1, true);
}

// 试卷管理 Modal

  
// 粉笔式情境材料分屏控制逻辑（桌面端固定左右分栏 + 可拖拽分割条 30%~70% 持久化）
let scenarioSplitRatio = localStorage.getItem('scenario_split_ratio') || '4:6';
let scenarioSplitPct = Math.min(70, Math.max(30, parseFloat(localStorage.getItem('scenario_split_pct') || '48') || 48));

function applyScenarioLayoutMode() {
    const hasScenario = !!document.querySelector('.scenario-split-wrapper');
    if (window.innerWidth > 768 && hasScenario) {
        document.body.classList.add('scenario-wide-split');
    } else {
        document.body.classList.remove('scenario-wide-split');
        document.body.classList.remove('desktop-sheet-popover');
    }
}

function toggleMaterialCollapse(matId, btn) {
    const el = document.getElementById(matId);
    if (!el) return;
    const isCollapsed = el.classList.toggle('collapsed');
    if (btn) btn.innerText = isCollapsed ? '展开' : '收起';
}
let materialFontSize = parseInt(localStorage.getItem('material_font_size') || '15', 10);

function setScenarioSplitRatio(ratio) {
    scenarioSplitRatio = ratio;
    localStorage.setItem('scenario_split_ratio', ratio);
    if (ratio === '5:5') scenarioSplitPct = 50;
    else if (ratio === '6:4') scenarioSplitPct = 58;
    else scenarioSplitPct = 46;
    localStorage.setItem('scenario_split_pct', String(scenarioSplitPct));
    applyScenarioSplitRatio();
}

function applyScenarioSplitRatio() {
    applyScenarioLayoutMode();
    const root = document.documentElement;
    if (!root || !root.style) return;
    const clamped = Math.min(70, Math.max(30, Number(scenarioSplitPct) || 48));
    root.style.setProperty('--scenario-split-pct', `${clamped}%`);
    root.style.setProperty('--scenario-split-left', `${clamped}%`);
    root.style.setProperty('--scenario-split-right', `${(100 - clamped).toFixed(2)}%`);
    document.querySelectorAll('.split-ratio-btn').forEach(b => {
        const r = b.getAttribute ? b.getAttribute('data-ratio') : (b.dataset ? b.dataset.ratio : null);
        if (b.classList && b.classList.toggle) b.classList.toggle('active', r === scenarioSplitRatio);
    });
}

// 拖拽调节左右栏宽度（限制 30%~70% 并持久化到 localStorage）
function startScenarioResize(e, resizerEl) {
    if (window.innerWidth <= 768) return;
    const wrapper = resizerEl && resizerEl.closest('.scenario-split-wrapper');
    if (!wrapper) return;
    e.preventDefault();
    const rect = wrapper.getBoundingClientRect();
    if (!rect.width) return;

    resizerEl.classList.add('dragging');
    document.body.classList.add('scenario-resizing');

    const onMove = (ev) => {
        const clientX = ev.clientX;
        const rawPct = ((clientX - rect.left) / rect.width) * 100;
        scenarioSplitPct = Math.round(Math.min(70, Math.max(30, rawPct)) * 10) / 10;
        const root = document.documentElement;
        if (root && root.style) {
            root.style.setProperty('--scenario-split-pct', `${scenarioSplitPct}%`);
            root.style.setProperty('--scenario-split-left', `${scenarioSplitPct}%`);
            root.style.setProperty('--scenario-split-right', `${(100 - scenarioSplitPct).toFixed(2)}%`);
        }
    };

    const onUp = () => {
        resizerEl.classList.remove('dragging');
        document.body.classList.remove('scenario-resizing');
        localStorage.setItem('scenario_split_pct', String(scenarioSplitPct));
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
}

// 右侧子题吸顶页签点击：仅在右侧题目栏容器内部平滑滚动定位到对应子题
function scrollScenarioToQuestion(displayIdx, tabEl, event) {
    if (event) event.preventDefault();
    const col = tabEl && tabEl.closest('.scenario-questions-col');
    const card = document.getElementById('q-' + displayIdx);

    if (col) {
        col.querySelectorAll('.sub-nav-pill').forEach(p => {
            p.classList.toggle('active', Number(p.dataset.idx) === Number(displayIdx));
        });
    }

    if (col && card && window.innerWidth > 768) {
        const nav = col.querySelector('.scenario-sub-nav');
        const navH = nav ? nav.offsetHeight : 0;
        const targetTop = card.offsetTop - navH - 8;
        col.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
        updateFocusCard(displayIdx, false);
    } else {
        updateFocusCard(displayIdx, true);
    }
}

// 右侧题目栏手动滚动时，自动同步顶部吸顶子题页签高亮
function syncScenarioSubNavOnScroll(colEl) {
    if (!colEl || window.innerWidth <= 768) return;
    const nav = colEl.querySelector('.scenario-sub-nav');
    const navH = nav ? nav.offsetHeight : 0;
    const scrollPos = colEl.scrollTop + navH + 24;
    const cards = colEl.querySelectorAll('.question-item[id^="q-"]');
    if (!cards.length) return;

    let activeIdx = Number(cards[0].id.replace('q-', ''));
    cards.forEach(c => {
        if (c.offsetTop <= scrollPos) {
            activeIdx = Number(c.id.replace('q-', ''));
        }
    });
    colEl.querySelectorAll('.sub-nav-pill').forEach(p => {
        p.classList.toggle('active', Number(p.dataset.idx) === activeIdx);
    });
}

// 整组材料+题目卡片折叠/展开
function toggleScenarioGroupCollapse(groupId, btn) {
    const wrapper = document.getElementById(groupId);
    if (!wrapper) return;
    const collapsed = wrapper.classList.toggle('group-collapsed');
    if (btn) {
        btn.innerText = collapsed ? '▸' : '▾';
        btn.title = collapsed ? '展开本组材料与题目' : '折叠本组材料与题目';
    }
}

// 一键复制本组材料纯文本
function copyScenarioMaterialText(matId, btn) {
    const el = document.getElementById(matId);
    if (!el) return;
    const text = (el.innerText || '').trim();
    if (!text) return;
    const done = () => {
        if (!btn) return;
        const old = btn.innerText;
        btn.innerText = '✓ 已复制';
        setTimeout(() => { btn.innerText = old; }, 1400);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(() => done());
    } else {
        done();
    }
}

// 桌面端分屏隐藏右侧答题卡时，呼出/收起右侧浮层答题卡
function toggleDesktopSheetPopover(forceState) {
    const next = (typeof forceState === 'boolean')
        ? forceState
        : !document.body.classList.contains('desktop-sheet-popover');
    document.body.classList.toggle('desktop-sheet-popover', next);
    if (next) renderSheet();
}

function scrollPracticeToTop() {
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

// 监听窗口滚动控制右下角「回到顶部」按钮显隐
window.addEventListener('scroll', () => {
    const btn = document.getElementById('btn-practice-back-top');
    if (!btn) return;
    const show = window.scrollY > 300;
    btn.classList.toggle('visible', show);
}, { passive: true });

function adjustMaterialZoom(delta) {
    materialFontSize = Math.min(22, Math.max(12, materialFontSize + delta));
    localStorage.setItem('material_font_size', materialFontSize);
    document.querySelectorAll('.material-col-body').forEach(b => {
        b.style.fontSize = materialFontSize + 'px';
    });
}

function copyMaterialById(elementId) {
    const el = document.getElementById(elementId);
    if (!el) return;
    navigator.clipboard.writeText(el.innerText).then(() => {
        alert('情境材料已成功复制到剪贴板！');
    }).catch(() => {
        alert('请手动选中文本复制');
    });
}


function openPaperManagerModal(initialTab = 'papers') {
    window.location.href = 'manage.html?tab=' + encodeURIComponent(initialTab || 'papers');
}
function closePaperModal() {}

// 导入试卷 JSON（支持「新建自定义试卷」或「追加题目到已有自定义试卷」，兼容挂载机构/名师与 examKind 优先级）
function handleFileUpload(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async function(e) {
        try {
            const imported = JSON.parse(e.target.result);
            let newPaperId = 'custom_paper_' + Date.now();
            let newPaperName = file.name.replace('.json', '');
            let questions = [];

            if (Array.isArray(imported)) {
                questions = imported;
            } else if (imported.questions && Array.isArray(imported.questions)) {
                questions = imported.questions;
                if (imported.name) newPaperName = imported.name;
            } else if (imported.data) {
                questions = imported.data;
            }

            if (questions.length === 0) {
                alert('导入失败：未在文件中找到有效的题目数组！');
                return;
            }

            // 模式 B：追加题目到已有自定义试卷（自动重排 serialNumber）
            if (typeof pmImportMode !== 'undefined' && pmImportMode === 'append') {
                const targetId = document.getElementById('import-append-target-select')?.value || '';
                const targetPaper = customPapers[targetId];
                if (!targetPaper) {
                    alert('请先选择有效的目标自定义试卷！');
                    return;
                }
                const existingQs = Array.isArray(targetPaper.questions) ? targetPaper.questions : [];
                const startSeq = existingQs.length;
                const appendedQs = questions.map((q, idx) => {
                    const nextSn = startSeq + idx + 1;
                    const nq = normalizeQuestionSchema(q, targetPaper, nextSn);
                    nq.serialNumber = nextSn;
                    nq.paperId = targetId;
                    nq.domain = targetPaper.domain;
                    if (targetPaper.module && targetPaper.module !== '综合' && !nq.module) nq.module = targetPaper.module;
                    nq.paperType = targetPaper.paperType;
                    nq.examKind = targetPaper.examKind || (typeof inferPaperExamKind === 'function' ? inferPaperExamKind(targetPaper) : '模拟');
                    nq.teacherId = targetPaper.teacherId || null;
                    nq.region = q.region || targetPaper.region || '全国';
                    nq.year = q.year || targetPaper.year || null;
                    nq.paperLevel = q.paperLevel || targetPaper.paperLevel || '';
                    return nq;
                });

                targetPaper.questions = [...existingQs, ...appendedQs].map((item, idx) => ({
                    ...item,
                    serialNumber: idx + 1
                }));
                targetPaper.total = targetPaper.questions.length;
                allPapers[targetId] = targetPaper;
                saveCustomPapersToStorage();
                persistUserData();

                if (typeof refreshPaperManagerTabCounts === 'function') refreshPaperManagerTabCounts();
                if (typeof syncAppendTargetSelect === 'function') syncAppendTargetSelect();
                if (typeof renderHomeHubView === 'function' && activeAppView === 'home') await renderHomeHubView();
                alert(`🎉 已成功追加 ${appendedQs.length} 道题至「${targetPaper.name}」（当前共 ${targetPaper.total} 题）！`);
                if (typeof switchPaperManagerTab === 'function') switchPaperManagerTab('papers');
                return;
            }

            // 模式 A：新建自定义试卷
            const selectedDomain = document.getElementById('import-domain-select')?.value || imported.domain || 'xingce';
            const selectedModule = document.getElementById('import-module-select')?.value || imported.module || '';
            const selectedTeacherId = document.getElementById('import-teacher-select')?.value || imported.teacherId || null;
            const selectedExamKind = document.getElementById('import-exam-kind-select')?.value || imported.examKind || (selectedTeacherId ? '专题' : '模拟');
            const selectedRegion = document.getElementById('import-region-select')?.value || imported.region || '全国';
            const rawYear = document.getElementById('import-year-input')?.value;
            const selectedYear = rawYear ? Number(rawYear) : (imported.year || new Date().getFullYear());
            const selectedPaperLevel = document.getElementById('import-paper-level-select')?.value ?? (imported.paperLevel || '');
            // 优先遵循 examKind，确保挂载了机构的模拟卷仍归入「模拟」栏
            const paperType = selectedExamKind === '真题' ? 'real' : (selectedExamKind === '模拟' ? 'mock' : (selectedTeacherId ? 'teacher' : (imported.paperType || 'teacher')));

            const meta = {
                id: newPaperId,
                name: newPaperName,
                domain: selectedDomain,
                module: selectedModule || '综合',
                paperType,
                examKind: selectedExamKind,
                teacherId: selectedTeacherId,
                region: selectedRegion,
                year: selectedYear,
                paperLevel: selectedPaperLevel
            };
            const normQuestions = questions.map((q, idx) => {
                const nq = normalizeQuestionSchema(q, meta, idx + 1);
                nq.domain = selectedDomain;
                if (selectedModule) nq.module = selectedModule;
                nq.paperType = paperType;
                nq.examKind = selectedExamKind;
                nq.teacherId = selectedTeacherId;
                nq.region = q.region || selectedRegion;
                nq.year = q.year || selectedYear;
                nq.paperLevel = q.paperLevel || selectedPaperLevel;
                return nq;
            });

            const customPaperObj = {
                id: newPaperId,
                name: newPaperName,
                domain: selectedDomain,
                module: meta.module,
                paperType,
                examKind: selectedExamKind,
                teacherId: selectedTeacherId,
                region: selectedRegion,
                year: selectedYear,
                paperLevel: selectedPaperLevel,
                category: inferLegacyCategory(meta),
                total: normQuestions.length,
                questions: normQuestions,
                _loaded: true,
                _isCustom: true
            };

            customPapers[newPaperId] = customPaperObj;
            allPapers[newPaperId] = customPaperObj;
            saveCustomPapersToStorage();

            // 若挂载到自定义名师，将其 paperId 写入 customTeachers 并触发云同步
            if (selectedTeacherId) {
                const ct = customTeachers.find(t => t.id === selectedTeacherId);
                if (ct) {
                    if (!Array.isArray(ct.paperIds)) ct.paperIds = [];
                    if (!ct.paperIds.includes(newPaperId)) ct.paperIds.push(newPaperId);
                    ct.updatedAt = Date.now();
                } else {
                    const builtinT = (appTeachers || []).find(t => t.id === selectedTeacherId);
                    if (builtinT) {
                        customTeachers.push({
                            ...builtinT,
                            paperIds: [...new Set([...(builtinT.paperIds || []), newPaperId])],
                            updatedAt: Date.now()
                        });
                    }
                }
                persistUserData();
            }

            closePaperModal();
            initPaperSelector();
            if (typeof enterPaperPractice === 'function') {
                await enterPaperPractice(newPaperId);
            } else {
                await switchPaper(newPaperId, true);
            }
            alert(`🎉 成功导入试卷《${newPaperName}》，共 ${normQuestions.length} 道题目！已自动接入该学科动态筛选与极速抽卡。`);
        } catch (err) {
            alert('文件解析失败，请确保上传合法的 JSON 格式试卷文件！\n错误信息：' + err.message);
        }
    };
    reader.readAsText(file);
}

function exportCurrentPaperJSON() {
    const paper = allPapers[currentPaperId];
    if (!paper) return;
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(paper, null, 2));
    const dlAnchor = document.createElement('a');
    dlAnchor.setAttribute("href", dataStr);
    dlAnchor.setAttribute("download", `${paper.name}.json`);
    dlAnchor.click();
}

async function exportWrongQuestionsJSON() {
    const activeWrongs = getActiveWrongsList();
    if (activeWrongs.length === 0) {
        alert('当前全局错题库暂无未消灭的错题，无需导出！');
        return;
    }
    await ensureWrongPapersLoaded();
    const resolvedQuestions = activeWrongs
        .map(w => getQuestionByPointer(w.paperId, w.serialNumber, w.id))
        .filter(Boolean);
    const exportData = {
        name: `全站全局错题集（待斩${resolvedQuestions.length}题）`,
        total: resolvedQuestions.length,
        questions: resolvedQuestions
    };
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(exportData, null, 2));
    const dlAnchor = document.createElement('a');
    dlAnchor.setAttribute("href", dataStr);
    dlAnchor.setAttribute("download", `公考通全局错题集_${Date.now()}.json`);
    dlAnchor.click();
}

// 题干多项子要点（①②③④等）结构化智能排版
function formatQuestionStem(qOrText, isEvaluated = false) {
    let rawText = '';
    let judgments = null;
    if (typeof qOrText === 'object' && qOrText !== null) {
        rawText = getQuestionStem(qOrText);
        judgments = getQuestionItemJudgments(qOrText);
    } else {
        rawText = qOrText || '';
    }
    if (!rawText) return '';

    // 先提取题干末尾/独立行的 Markdown 图片，避免与 ①②③ 分条解析冲突
    const extractedMdImgs = [];
    const textWithoutBlockImgs = rawText.replace(/(?:^|\n)\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*(?=\n|$)/g, (m, alt, url) => {
        extractedMdImgs.push({ alt, url });
        return '';
    }).trim();
    const trailingImgsHtml = extractedMdImgs.map(im =>
        renderMarkdownImagesInEscapedHtml(`![${escapeHtml(im.alt)}](${escapeHtml(im.url)})`, { wrapClass: 'stem-img-wrap', imgClass: 'q-pic zoomable-img' })
    ).join('');

    // 检测是否含有圆圈序号 ①-⑩ 或 带括号序号 (1)-(9) / （1）-（9）
    const itemMarkerRegex = /([①②③④⑤⑥⑦⑧⑨⑩]|\([1-9]\)|（[1-9]）)/g;
    const firstMatch = textWithoutBlockImgs.search(itemMarkerRegex);
    if (firstMatch !== -1) {
        const intro = textWithoutBlockImgs.substring(0, firstMatch).trim();
        const pointsPart = textWithoutBlockImgs.substring(firstMatch);

        const tokens = pointsPart.split(itemMarkerRegex);
        const items = [];
        for (let i = 1; i < tokens.length; i += 2) {
            const marker = tokens[i];
            const content = (tokens[i + 1] || '').trim().replace(/\s*\n\s*/g, ' ');
            if (marker && content) {
                items.push({ marker, content });
            }
        }

        let html = '';
        if (intro) {
            html += `<div class="stem-intro">${renderMarkdownImagesInEscapedHtml(escapeHtml(intro), { wrapClass: 'stem-img-wrap', imgClass: 'q-pic zoomable-img' }).replace(/\n/g, '<br>')}</div>`;
        }
        if (items.length > 0) {
            html += `<div class="stem-points-list">`;
            items.forEach(it => {
                let markHtml = '';
                if (isEvaluated && judgments && judgments[it.marker] !== undefined) {
                    if (judgments[it.marker] === true) {
                        markHtml = ' <strong class="judge-mark-correct" style="color:#16a34a; font-size:16px; margin-left:6px; vertical-align:middle;">✔</strong>';
                    } else if (judgments[it.marker] === false) {
                        markHtml = ' <strong class="judge-mark-wrong" style="color:#dc2626; font-size:16px; margin-left:6px; vertical-align:middle;">✖</strong>';
                    }
                }

                html += `<div class="stem-point-row">` +
                        `  <span class="stem-point-badge">${it.marker}</span>` +
                        `  <span class="stem-point-text">${renderMarkdownImagesInEscapedHtml(escapeHtml(it.content), { wrapClass: 'stem-img-wrap', imgClass: 'q-pic zoomable-img' })}${markHtml}</span>` +
                        `</div>`;
            });
            html += `</div>`;
        }
        return html + trailingImgsHtml;
    }

    return renderMarkdownImagesInEscapedHtml(escapeHtml(textWithoutBlockImgs), { wrapClass: 'stem-img-wrap', imgClass: 'q-pic zoomable-img' }).replace(/\n/g, '<br>') + trailingImgsHtml;
}

// escapeHtml 由 js/ui-common.js (window.escapeHtml) 统一提供

// 导出与打印 PDF 模块已拆出至 js/print-export.js

// 移动端专用逻辑与手势控制
function toggleMobileSidebar(forceState) {
    const sidebar = document.querySelector('.sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    if (!sidebar || !backdrop) return;

    const isOpen = forceState !== undefined ? forceState : !sidebar.classList.contains('mobile-open');
    if (isOpen) {
        sidebar.classList.add('mobile-open');
        backdrop.classList.add('active');
        document.body.style.overflow = 'hidden';
    } else {
        sidebar.classList.remove('mobile-open');
        backdrop.classList.remove('active');
        document.body.style.overflow = '';
    }
}

function toggleFlagCurrentQuestion() {
    const questions = getQuestions();
    if (!questions || questions.length === 0) return;
    const q = questions[currentQuestionIndex - 1];
    if (q) {
        toggleFlagQuestion(q.serialNumber);
    }
}

function buildQuestionTextForAI(q) {
    if (!q) return '';
    const pid = getOriginPaperId(q);
    const origSerial = getOriginSerial(q);
    const paperName = (allPapers[pid] && allPapers[pid].name) ? allPapers[pid].name : '';
    const typeLabel = q.type_label || (q.is_multi ? '多选题' : '单选题');
    const lines = [`【${paperName ? paperName + ' · ' : ''}第${origSerial}题 · ${typeLabel}】`];

    const mat = getQuestionMaterial(q);
    if (mat && mat.text) {
        lines.push(`\n【背景材料】\n${mat.text}`);
    }

    lines.push(`\n【题干】\n${getQuestionStem(q).trim()}`);

    if (q.tableData && Array.isArray(q.tableData.headers) && Array.isArray(q.tableData.rows)) {
        const headers = q.tableData.headers.map(h => String(h));
        const sep = headers.map(() => '---');
        const rows = q.tableData.rows.map(r => `| ${r.map(c => String(c)).join(' | ')} |`);
        lines.push(`\n| ${headers.join(' | ')} |\n| ${sep.join(' | ')} |\n${rows.join('\n')}`);
    }

    if (Array.isArray(q.options) && q.options.length > 0) {
        const optText = q.options.map(o => `${o.key || o.option}. ${o.text !== undefined ? o.text : (o.content || '')}`).join('\n');
        lines.push(`\n【选项】\n${optText}`);
    }

    if (getQuestionStemImages(q).length > 0 || (mat && mat.images && mat.images.length > 0)) {
        lines.push('\n（注：本题含配图，如需看图请配合截图发给 AI）');
    }

    const userAns = getEffectiveAnsForQuestion(q) || [];
    const isMultiSub = !!(multiSubmitted[currentPaperId] && multiSubmitted[currentPaperId][q.serialNumber]);
    const isRevealed = (currentMode === 'browse' || currentMode === 'wrong')
        || (currentMode === 'exam' && !!examSubmitted[currentPaperId])
        || (userAns.length > 0 && (!q.is_multi || isMultiSub));

    if (isRevealed) {
        const ans = getQuestionAnswer(q);
        if (ans) lines.push(`\n【参考答案】${ans}`);
        if (userAns.length > 0) lines.push(`【我的作答】${userAns.join('')}`);
        lines.push('\n请详细解析这道题，逐项分析每个选项的对错原因及核心考点。');
    } else {
        lines.push('\n请详细解析这道题，给出正确答案并逐项分析每个选项的对错原因及核心考点。');
    }

    return lines.join('\n');
}

function copyTextToClipboard(text) {
    if (window.GKTUI && GKTUI.copyText) {
        return GKTUI.copyText(text);
    }
    return Promise.resolve(false);
}

function flashCopyButtonSuccess(btn) {
    if (!btn) return;
    if (!btn.dataset.origHtml) {
        btn.dataset.origHtml = btn.innerHTML;
    }
    if (btn._copyTimer) {
        clearTimeout(btn._copyTimer);
    }
    btn.classList.add('copied');
    const sz = btn.id === 'm-btn-copy' ? 19 : 13;
    btn.innerHTML = `<svg width="${sz}" height="${sz}" viewBox="0 0 24 24" fill="none" stroke="#059669" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
    btn._copyTimer = setTimeout(() => {
        btn.classList.remove('copied');
        if (btn.dataset.origHtml) {
            btn.innerHTML = btn.dataset.origHtml;
        }
        btn._copyTimer = null;
    }, 1600);
}

function copyQuestionForAI(serialNumber, btn) {
    const q = getQuestionBySerialInCurrentView(serialNumber);
    if (!q) return;
    const text = buildQuestionTextForAI(q);
    copyTextToClipboard(text).then(() => {
        flashCopyButtonSuccess(btn);
    }).catch(err => {
        console.error('复制失败:', err);
    });
}

function copyCurrentQuestionForAI(btn) {
    const questions = getQuestions();
    if (!questions || questions.length === 0) return;
    const q = questions[currentQuestionIndex - 1];
    if (!q) return;
    const text = buildQuestionTextForAI(q);
    copyTextToClipboard(text).then(() => {
        flashCopyButtonSuccess(btn);
    }).catch(err => {
        console.error('复制失败:', err);
    });
}

// 触摸手势左右滑动切题已由 initTouchSwipe 接管

// 注册 PWA Service Worker (离线刷题支持)
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        const hadController = !!navigator.serviceWorker.controller;
        let swReloading = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (hadController && !swReloading) {
                swReloading = true;
                window.location.reload();
            }
        });
        navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
            .then(reg => { if (reg && reg.update) reg.update().catch(() => {}); })
            .catch(err => {
                console.log('ServiceWorker 注册:', err);
            });
    });
}


// ========================================================
// 1. 移动端左右滑动切题手势 (Touch Swipe Gestures)
// ========================================================
let touchStartX = 0;
let touchStartY = 0;
let touchStartTime = 0;

function initTouchSwipe() {
    const container = document.querySelector('.paper-container') || document.body;
    container.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) return;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        touchStartTime = Date.now();
    }, { passive: true });

    container.addEventListener('touchend', (e) => {
        if (e.changedTouches.length !== 1) return;
        const target = e.target;
        if (target && (
            target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'BUTTON' ||
            target.closest('.q-table-wrap') ||
            target.closest('.q-note-container') ||
            target.closest('.modal-overlay') ||
            target.closest('.lightbox-overlay') ||
            target.closest('.sidebar') ||
            target.closest('.mobile-drawer')
        )) {
            return;
        }

        const deltaX = e.changedTouches[0].clientX - touchStartX;
        const deltaY = e.changedTouches[0].clientY - touchStartY;
        const elapsed = Date.now() - touchStartTime;

        // 核心保护：水平位移必须 >= 45px，且水平滑动距离必须是垂直滚动的 1.6 倍以上！
        // 这样用户在题目内垂直向上向下滚动翻看选项时，绝对不会误触切题！
        if (Math.abs(deltaX) >= 45 && Math.abs(deltaX) > Math.abs(deltaY) * 1.6 && elapsed < 550) {
            if (deltaX < 0) {
                // 左滑 -> 下一题
                nextQuestion();
            } else {
                // 右滑 -> 上一题
                prevQuestion();
            }
        }
    }, { passive: true });
}

// ========================================================
// 2. 自动跳题开关控制
// ========================================================
function toggleAutoJump() {
    autoJumpOnCorrect = !autoJumpOnCorrect;
    localStorage.setItem('gongkaotong_autojump', autoJumpOnCorrect ? 'true' : 'false');
    updateAutoJumpBtn();
}

function updateAutoJumpBtn() {
    const sw = document.getElementById('switch-autojump');
    if (sw) {
        sw.classList.toggle('on', !!autoJumpOnCorrect);
    }
}

// ========================================================
// 3. 做题复盘记录与错因打标系统
// ========================================================
function toggleQuestionNotePanel(serialNumber) {
    openedNotePanels[serialNumber] = !openedNotePanels[serialNumber];
    const el = document.getElementById('note-container-' + serialNumber);
    if (el) {
        el.style.display = openedNotePanels[serialNumber] ? 'block' : 'none';
    }
}

function toggleNoteTag(serialNumber, tag) {
    const q = getQuestionBySerialInCurrentView(serialNumber);
    const pid = q ? getOriginPaperId(q) : currentPaperId;
    const s = q ? getOriginSerial(q) : serialNumber;
    if (!questionNotes[pid]) questionNotes[pid] = {};
    if (!questionNotes[pid][s]) questionNotes[pid][s] = { tags: [], note: '' };
    const cur = questionNotes[pid][s];
    if (!cur.tags) cur.tags = [];
    const idx = cur.tags.indexOf(tag);
    if (idx >= 0) {
        cur.tags.splice(idx, 1);
    } else {
        cur.tags.push(tag);
    }
    persistUserData();
    renderQuestions();
    renderSheet();
    updateFocusCard(currentQuestionIndex, false);
}

function saveNoteText(serialNumber, text) {
    const q = getQuestionBySerialInCurrentView(serialNumber);
    const pid = q ? getOriginPaperId(q) : currentPaperId;
    const s = q ? getOriginSerial(q) : serialNumber;
    if (!questionNotes[pid]) questionNotes[pid] = {};
    if (!questionNotes[pid][s]) questionNotes[pid][s] = { tags: [], note: '' };
    const prevNote = String(questionNotes[pid][s].note || '').trim();
    questionNotes[pid][s].note = text;
    questionNotes[pid][s].updatedAt = Date.now();
    persistUserData();
    if (!prevNote && String(text || '').trim() && typeof GKTStore !== 'undefined' && GKTStore.recordDailyActivity) {
        GKTStore.recordDailyActivity('notes', 1);
    }
    const statusEl = document.getElementById('note-status-' + serialNumber);
    if (statusEl) {
        statusEl.innerText = '✓ 已保存';
        setTimeout(() => { if (statusEl) statusEl.innerText = '已自动保存'; }, 1500);
    }
}

function renderQuestionNotesSection(serialNumber, noteObj) {
    const isOpen = !!openedNotePanels[serialNumber];
    const tags = noteObj.tags || [];
    const noteText = noteObj.note || '';
    const hasContent = tags.length > 0 || noteText.trim();

    const PRESET_TAGS = [
        '蒙对/存疑',
        '选项表述存疑',
        '审题粗心',
        '概念混淆',
        '时间/数据记错',
        '知识盲区',
        '好题二刷'
    ];

    let html = '';

    // 折叠状态下的精简复盘标签指示条
    if (!isOpen && hasContent) {
        html += `
        <div class="q-note-summary-chip" onclick="toggleQuestionNotePanel(${serialNumber})">
            <span class="chip-label">复盘：</span>
            ${tags.map(t => `<span class="chip-tag">${t}</span>`).join('')}
            ${noteText ? `<span class="chip-text">${escapeHtml(noteText)}</span>` : ''}
            <span class="chip-edit-hint">编辑</span>
        </div>`;
    }

    // 展开后的完整笔记与错因选择面板
    html += `
    <div class="q-note-container" id="note-container-${serialNumber}" style="display: ${isOpen ? 'block' : 'none'};">
        <div class="q-note-header">
            <span class="q-note-title">复盘记录</span>
            <span class="q-note-status" id="note-status-${serialNumber}">已自动保存</span>
        </div>
        <div class="q-note-tags-group">
            ${PRESET_TAGS.map(t => {
                const isActive = tags.includes(t);
                return `<button type="button" class="tag-pill ${isActive ? 'active' : ''}" onclick="toggleNoteTag(${serialNumber}, '${t}')">${t}</button>`;
            }).join('')}
        </div>
        <div class="q-note-text-wrap">
            <textarea class="q-note-textarea" id="note-text-${serialNumber}" placeholder="记录做题思路、错因细节或易混点..." oninput="saveNoteText(${serialNumber}, this.value)">${escapeHtml(noteText)}</textarea>
        </div>
    </div>`;

    return html;
}

// ========================================================
// 4. 极速抽卡组卷与 50 秒冲刺引擎
// ========================================================
const SMART_DRAW_XINGCE_MODS = ['政治理论', '常识判断', '言语理解与表达', '数量关系', '判断推理', '资料分析'];
const SMART_DRAW_POLICE_MODS = ['单项选择题', '多项选择题', '情境分析题'];

function ensureSmartDrawDefaults() {
    if (!cardDrawConfig.preset) cardDrawConfig.preset = 'mini30';
    if (!cardDrawConfig.region) cardDrawConfig.region = 'all';
    if (cardDrawConfig.preferUnanswered === undefined) cardDrawConfig.preferUnanswered = true;
    if (cardDrawConfig.mixWrong === undefined) cardDrawConfig.mixWrong = false;
    if (!cardDrawConfig.perMod) cardDrawConfig.perMod = 5;
    if (!Array.isArray(cardDrawConfig.selectedMods) || cardDrawConfig.selectedMods.length === 0) {
        cardDrawConfig.selectedMods = cardDrawConfig.cat === 'police'
            ? [...SMART_DRAW_POLICE_MODS]
            : ['言语理解与表达', '判断推理', '资料分析'];
    }
    if (!['practice', 'exam', 'sprint'].includes(cardDrawConfig.mode)) {
        cardDrawConfig.mode = 'practice';
    }
}

function openCardDrawModal() {
    stopAllTimersAndCountdowns();
    if (typeof hubState !== 'undefined' && (hubState.domain === 'police' || hubState.domain === 'xingce')) {
        if (cardDrawConfig.cat !== hubState.domain) {
            cardDrawConfig.cat = hubState.domain;
            cardDrawConfig.selectedMods = hubState.domain === 'police'
                ? [...SMART_DRAW_POLICE_MODS]
                : ['言语理解与表达', '判断推理', '资料分析'];
        }
    } else if (cardDrawConfig.cat !== 'police' && cardDrawConfig.cat !== 'xingce') {
        cardDrawConfig.cat = 'xingce';
    }
    ensureSmartDrawDefaults();
    updateCardDrawModalUI();
    document.getElementById('card-draw-modal').style.display = 'flex';
}

function closeCardDrawModal(event) {
    if (event && event.target !== event.currentTarget) return;
    document.getElementById('card-draw-modal').style.display = 'none';
    resumeTimersIfAllowed();
}

function setDrawCategory(cat) {
    cardDrawConfig.cat = cat;
    cardDrawConfig.region = 'all';
    cardDrawConfig.selectedMods = cat === 'police'
        ? [...SMART_DRAW_POLICE_MODS]
        : ['言语理解与表达', '判断推理', '资料分析'];
    updateCardDrawModalUI();
}

function setDrawPreset(preset) {
    cardDrawConfig.preset = preset;
    updateCardDrawModalUI();
}

function setDrawPerMod(n) {
    cardDrawConfig.perMod = n;
    updateCardDrawModalUI();
}

function toggleDrawCustomMod(modName) {
    ensureSmartDrawDefaults();
    const list = cardDrawConfig.selectedMods;
    const idx = list.indexOf(modName);
    if (idx >= 0) {
        if (list.length > 1) list.splice(idx, 1);
    } else {
        list.push(modName);
    }
    updateCardDrawModalUI();
}

function setDrawRegion(rg) {
    cardDrawConfig.region = rg;
    updateCardDrawModalUI();
}

function toggleDrawOption(key) {
    ensureSmartDrawDefaults();
    cardDrawConfig[key] = !cardDrawConfig[key];
    updateCardDrawModalUI();
}

function setDrawMode(mode) {
    cardDrawConfig.mode = mode;
    updateCardDrawModalUI();
}

function updateCardDrawModalUI() {
    ensureSmartDrawDefaults();
    const isPolice = cardDrawConfig.cat === 'police';

    const xingceCard = document.getElementById('draw-cat-xingce');
    const policeCard = document.getElementById('draw-cat-police');
    if (xingceCard) xingceCard.className = 'draw-cat-card' + (!isPolice ? ' active' : '');
    if (policeCard) policeCard.className = 'draw-cat-card' + (isPolice ? ' active' : '');

    const miniTitle = document.getElementById('draw-preset-mini-title');
    const halfTitle = document.getElementById('draw-preset-half-title');
    if (miniTitle) miniTitle.innerText = isPolice ? '25 题' : '30 题';
    if (halfTitle) halfTitle.innerText = isPolice ? '50 题' : '60 题';

    ['mini30', 'half60', 'custom'].forEach(p => {
        const el = document.getElementById('draw-preset-' + p);
        if (el) el.className = 'draw-cat-card' + (cardDrawConfig.preset === p ? ' active' : '');
    });

    const previewEl = document.getElementById('draw-ratio-preview');
    const customWrap = document.getElementById('draw-custom-mod-wrap');
    if (cardDrawConfig.preset === 'custom') {
        if (previewEl) previewEl.style.display = 'none';
        if (customWrap) customWrap.style.display = 'block';
        const mods = isPolice ? SMART_DRAW_POLICE_MODS : SMART_DRAW_XINGCE_MODS;
        const pillsEl = document.getElementById('draw-custom-mod-pills');
        if (pillsEl) {
            pillsEl.innerHTML = mods.map(m => {
                const active = cardDrawConfig.selectedMods.includes(m);
                return `<span class="draw-paper-pill ${active ? 'active' : ''}" onclick="toggleDrawCustomMod('${escapeHtml(m)}')">${active ? '✓ ' : ''}${escapeHtml(m)}</span>`;
            }).join('');
        }
        const b5 = document.getElementById('draw-permod-5');
        const b10 = document.getElementById('draw-permod-10');
        if (b5) b5.className = 'btn-count-pill' + (cardDrawConfig.perMod === 5 ? ' active' : '');
        if (b10) b10.className = 'btn-count-pill' + (cardDrawConfig.perMod === 10 ? ' active' : '');
    } else {
        if (customWrap) customWrap.style.display = 'none';
        if (previewEl) {
            previewEl.style.display = 'block';
            if (isPolice) {
                previewEl.innerText = cardDrawConfig.preset === 'mini30'
                    ? '单选 12 · 多选 8 · 情境 5'
                    : '单选 25 · 多选 15 · 情境 10';
            } else {
                previewEl.innerText = cardDrawConfig.preset === 'mini30'
                    ? '政治 3 · 常识 3 · 言语 7 · 数量 4 · 判断 8 · 资料 5'
                    : '政治 5 · 常识 5 · 言语 15 · 数量 8 · 判断 17 · 资料 10';
            }
        }
    }

    const rgWrap = document.getElementById('draw-region-wrap');
    if (rgWrap) {
        rgWrap.style.display = isPolice ? 'none' : 'block';
        const rgPills = document.getElementById('draw-region-pills');
        if (rgPills) {
            const rgs = [
                { k: 'all', t: '不限地区' },
                { k: '浙江', t: '仅浙江' },
                { k: '国考', t: '仅国考' },
                { k: '福建', t: '仅福建' }
            ];
            rgPills.innerHTML = rgs.map(r => `<span class="draw-paper-pill ${cardDrawConfig.region === r.k ? 'active' : ''}" onclick="setDrawRegion('${r.k}')">${r.t}</span>`).join('');
        }
    }

    const unEl = document.getElementById('draw-opt-unanswered');
    const mwEl = document.getElementById('draw-opt-mixwrong');
    if (unEl) {
        unEl.className = 'draw-paper-pill' + (cardDrawConfig.preferUnanswered ? ' active' : '');
        unEl.innerText = (cardDrawConfig.preferUnanswered ? '✓ ' : '') + '优先未做';
    }
    if (mwEl) {
        mwEl.className = 'draw-paper-pill' + (cardDrawConfig.mixWrong ? ' active' : '');
        mwEl.innerText = (cardDrawConfig.mixWrong ? '✓ ' : '') + '混入 20% 错题';
    }

    ['practice', 'exam', 'sprint'].forEach(m => {
        const el = document.getElementById('draw-mode-' + m);
        if (el) el.className = 'draw-mode-card' + (m === 'sprint' ? ' exam-mode' : '') + (cardDrawConfig.mode === m ? ' active' : '');
    });

    const startBtn = document.getElementById('btn-start-smart-draw');
    if (startBtn) {
        let est = 30;
        if (cardDrawConfig.preset === 'custom') {
            est = cardDrawConfig.selectedMods.length * cardDrawConfig.perMod;
        } else if (isPolice) {
            est = cardDrawConfig.preset === 'mini30' ? 25 : 50;
        } else {
            est = cardDrawConfig.preset === 'mini30' ? 30 : 60;
        }
        startBtn.innerText = `开始组卷（${est} 题）`;
    }
}

function shuffleArrayInPlace(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

function isQuestionAlreadyAnswered(q) {
    const pid = q.originPaperId || q.paperId;
    const sn = q.originSerialNumber || q.serialNumber;
    const pAns = pid && userAnswers[pid];
    return !!(pAns && Array.isArray(pAns[sn]) && pAns[sn].length > 0);
}

// 通用智能抽题核心：支持优先未做新题、混入错题、以及资料分析/情境题整篇材料不拆散
function smartSampleQuestions(candidates, targetCount, opts = {}) {
    if (!Array.isArray(candidates) || candidates.length === 0 || targetCount <= 0) return [];
    const preferUnanswered = opts.preferUnanswered !== false;
    const keepMaterialIntact = !!opts.keepMaterialIntact;
    const wrongIdSet = opts.wrongIdSet || null;
    const wrongRatio = opts.mixWrong ? 0.2 : 0;

    if (keepMaterialIntact) {
        const groupMap = new Map();
        const standalone = [];
        candidates.forEach(q => {
            if (q.matKey) {
                const gk = q.matKey;
                if (!groupMap.has(gk)) groupMap.set(gk, []);
                groupMap.get(gk).push(q);
                return;
            }
            const mat = getQuestionMaterial(q);
            if (mat && (mat.passageId || mat.text || (mat.images && mat.images.length > 0))) {
                const gk = `${q.originPaperId || q.paperId || ''}|${mat.passageId || String(mat.text || '').slice(0, 45) || (mat.images || []).join(',')}`;
                if (!groupMap.has(gk)) groupMap.set(gk, []);
                groupMap.get(gk).push(q);
            } else {
                standalone.push(q);
            }
        });
        const groups = Array.from(groupMap.values()).map(g => {
            g.sort((a, b) => (Number(a.originSerialNumber || a.serialNumber) || 0) - (Number(b.originSerialNumber || b.serialNumber) || 0));
            const unansweredCnt = g.filter(x => !isQuestionAlreadyAnswered(x)).length;
            const hasWrong = !!(wrongRatio > 0 && wrongIdSet && g.some(x => wrongIdSet.has(x.id || `${x.originPaperId}_${x.originSerialNumber}`)));
            return { items: g, unansweredCnt, hasWrong };
        });
        const wrongGroups = wrongRatio > 0 ? shuffleArrayInPlace(groups.filter(g => g.hasWrong)) : [];
        const restGroups = groups.filter(g => !wrongGroups.includes(g));
        const freshGroups = shuffleArrayInPlace(restGroups.filter(g => g.unansweredCnt > 0));
        const usedGroups = shuffleArrayInPlace(restGroups.filter(g => g.unansweredCnt === 0));
        const orderedGroups = [
            ...wrongGroups.slice(0, Math.max(1, Math.round((targetCount / 5) * wrongRatio))),
            ...(preferUnanswered ? [...freshGroups, ...usedGroups] : shuffleArrayInPlace([...restGroups]))
        ];

        const picked = [];
        for (const g of orderedGroups) {
            if (picked.length >= targetCount) break;
            if (picked.length === 0 || picked.length + g.items.length <= targetCount + 2) {
                picked.push(...g.items);
            }
        }
        if (picked.length < targetCount && standalone.length > 0) {
            picked.push(...smartSampleQuestions(standalone, targetCount - picked.length, { ...opts, keepMaterialIntact: false }));
        }
        return picked;
    }

    const picked = [];
    const pickedIds = new Set();
    const takeFrom = (arr, limit) => {
        for (const q of arr) {
            if (picked.length >= limit) break;
            const k = q.id || `${q.originPaperId}_${q.originSerialNumber}`;
            if (pickedIds.has(k)) continue;
            pickedIds.add(k);
            picked.push(q);
        }
    };

    if (wrongRatio > 0 && wrongIdSet && wrongIdSet.size > 0) {
        const wrongLimit = Math.max(1, Math.round(targetCount * wrongRatio));
        const wrongCands = shuffleArrayInPlace(candidates.filter(q => wrongIdSet.has(q.id || `${q.originPaperId}_${q.originSerialNumber}`)));
        takeFrom(wrongCands, Math.min(wrongLimit, targetCount));
    }

    if (preferUnanswered) {
        const fresh = shuffleArrayInPlace(candidates.filter(q => !isQuestionAlreadyAnswered(q)));
        const done = shuffleArrayInPlace(candidates.filter(q => isQuestionAlreadyAnswered(q)));
        takeFrom(fresh, targetCount);
        takeFrom(done, targetCount);
    } else {
        takeFrom(shuffleArrayInPlace([...candidates]), targetCount);
    }
    return picked;
}

async function startCardDraw() {
    ensureSmartDrawDefaults();
    const isPolice = cardDrawConfig.cat === 'police';
    const domainPool = (typeof loadDomainFilterIndex === 'function')
        ? await loadDomainFilterIndex(cardDrawConfig.cat)
        : ((typeof loadDomainQuestionPool === 'function') ? await loadDomainQuestionPool(cardDrawConfig.cat) : []);

    const scopedPool = domainPool.filter(q => {
        if (!isPolice && cardDrawConfig.region && cardDrawConfig.region !== 'all') {
            if (String(q.region || '') !== cardDrawConfig.region) return false;
        }
        return true;
    });

    if (scopedPool.length === 0) {
        alert('选定范围内暂无可用题目，请调整地区或学科设置。');
        return;
    }

    const activeWrongs = getActiveWrongsList();
    const wrongIdSet = new Set(activeWrongs.map(w => w.id || `${w.paperId}_${w.serialNumber}`));
    const sampleOpts = {
        preferUnanswered: cardDrawConfig.preferUnanswered,
        mixWrong: cardDrawConfig.mixWrong,
        wrongIdSet
    };

    const selected = [];
    if (isPolice) {
        const isScenarioQ = (q) => !!(q.hasMat || getQuestionMaterial(q));
        const singles = scopedPool.filter(q => !q.is_multi && !isScenarioQ(q));
        const multis = scopedPool.filter(q => q.is_multi && !isScenarioQ(q));
        const scenarios = scopedPool.filter(q => isScenarioQ(q));

        let plan = [];
        if (cardDrawConfig.preset === 'mini30') {
            plan = [['单项选择题', singles, 12, false], ['多项选择题', multis, 8, false], ['情境分析题', scenarios, 5, true]];
        } else if (cardDrawConfig.preset === 'half60') {
            plan = [['单项选择题', singles, 25, false], ['多项选择题', multis, 15, false], ['情境分析题', scenarios, 10, true]];
        } else {
            const per = cardDrawConfig.perMod || 5;
            if (cardDrawConfig.selectedMods.includes('单项选择题')) plan.push(['单项选择题', singles, per, false]);
            if (cardDrawConfig.selectedMods.includes('多项选择题')) plan.push(['多项选择题', multis, per, false]);
            if (cardDrawConfig.selectedMods.includes('情境分析题')) plan.push(['情境分析题', scenarios, per, true]);
        }
        plan.forEach(([, list, cnt, keepMat]) => {
            selected.push(...smartSampleQuestions(list, cnt, { ...sampleOpts, keepMaterialIntact: keepMat }));
        });
    } else {
        let modPlan = [];
        if (cardDrawConfig.preset === 'mini30') {
            modPlan = [
                ['政治理论', 3], ['常识判断', 3], ['言语理解与表达', 7],
                ['数量关系', 4], ['判断推理', 8], ['资料分析', 5]
            ];
        } else if (cardDrawConfig.preset === 'half60') {
            modPlan = [
                ['政治理论', 5], ['常识判断', 5], ['言语理解与表达', 15],
                ['数量关系', 8], ['判断推理', 17], ['资料分析', 10]
            ];
        } else {
            const per = cardDrawConfig.perMod || 5;
            SMART_DRAW_XINGCE_MODS.forEach(m => {
                if (cardDrawConfig.selectedMods.includes(m)) modPlan.push([m, per]);
            });
        }

        modPlan.forEach(([modName, cnt]) => {
            const modList = scopedPool.filter(q => q.module === modName);
            if (modName === '资料分析') {
                selected.push(...smartSampleQuestions(modList, cnt, { ...sampleOpts, keepMaterialIntact: true }));
            } else if (modName === '判断推理' && cnt >= 8) {
                const canon = (q) => (typeof resolveCanonicalSubModule === 'function')
                    ? resolveCanonicalSubModule('xingce', '判断推理', q.subModule)
                    : (q.subModule || '');
                const tutui = modList.filter(q => { const c = canon(q); return c === '平面图推' || c === '空间图推'; });
                const dingyi = modList.filter(q => canon(q) === '定义判断');
                const leibi = modList.filter(q => canon(q) === '类比推理');
                const luoji = modList.filter(q => canon(q) === '逻辑判断');
                const q1 = Math.floor(cnt / 4);
                const q2 = Math.floor(cnt / 4);
                const q3 = Math.floor(cnt / 4);
                const q4 = cnt - q1 - q2 - q3;
                const subPicked = [
                    ...smartSampleQuestions(tutui, q1, sampleOpts),
                    ...smartSampleQuestions(dingyi, q2, sampleOpts),
                    ...smartSampleQuestions(leibi, q3, sampleOpts),
                    ...smartSampleQuestions(luoji, q4, sampleOpts)
                ];
                if (subPicked.length < cnt) {
                    const hasSet = new Set(subPicked.map(x => x.id));
                    const rest = modList.filter(x => !hasSet.has(x.id));
                    subPicked.push(...smartSampleQuestions(rest, cnt - subPicked.length, sampleOpts));
                }
                selected.push(...subPicked);
            } else {
                selected.push(...smartSampleQuestions(modList, cnt, sampleOpts));
            }
        });
    }

    if (selected.length === 0) {
        alert('未抽取到符合条件的题目，请放宽地区或模块条件后再试。');
        return;
    }

    const hydratedSelected = (typeof hydrateQuestionsFromIndex === 'function')
        ? await hydrateQuestionsFromIndex(selected)
        : selected;

    const selectedQuestions = hydratedSelected.map((q, idx) => ({
        ...q,
        originPaperId: q.originPaperId || q.paperId || currentPaperId,
        originSerialNumber: q.originSerialNumber || q.serialNumber,
        serialNumber: idx + 1
    }));

    const catLabel = isPolice ? '公安' : '行测';
    const presetLabel = cardDrawConfig.preset === 'mini30' ? '微模考' : (cardDrawConfig.preset === 'half60' ? '半卷拉练' : '自选拼卷');
    const regionLabel = (!isPolice && cardDrawConfig.region !== 'all') ? `·${cardDrawConfig.region}` : '';
    const modeLabel = cardDrawConfig.mode === 'sprint' ? '50s冲刺' : (cardDrawConfig.mode === 'exam' ? '模考' : '刷题');
    const paperTitle = `智能组卷 · ${catLabel}${regionLabel}${presetLabel} (${selectedQuestions.length}题)`;

    const paperId = 'paper_card_draw';
    const targetMode = cardDrawConfig.mode === 'exam' ? 'exam' : 'practice';
    const drawPaperObj = {
        id: paperId,
        name: paperTitle,
        domain: isPolice ? 'police' : 'xingce',
        total: selectedQuestions.length,
        questions: selectedQuestions,
        category: '抽卡',
        isCardDraw: true,
        groupByModule: true,
        cardDrawMode: cardDrawConfig.mode === 'sprint' ? 'exam' : 'practice',
        _loaded: true
    };
    const drawHistEntry = {
        key: `smart_draw_${cardDrawConfig.cat}_${cardDrawConfig.preset}_${cardDrawConfig.region}_${modeLabel}`,
        title: paperTitle,
        domain: drawPaperObj.domain,
        mode: targetMode,
        sourceType: 'random',
        paperId: paperId,
        currentIndex: 1,
        total: selectedQuestions.length
    };

    closeCardDrawModal();
    if (typeof IS_PRACTICE_PAGE !== 'undefined' && !IS_PRACTICE_PAGE && typeof launchQueueInPracticePage === 'function') {
        if (launchQueueInPracticePage(drawPaperObj, targetMode, 1, drawHistEntry)) {
            return;
        }
    }

    allPapers[paperId] = drawPaperObj;
    userAnswers[paperId] = {};
    answerTimestamps[paperId] = {};
    multiSubmitted[paperId] = {};
    flaggedQuestions[paperId] = {};
    questionTimeSpent[paperId] = {};
    questionNotes[paperId] = {};
    examSubmitted[paperId] = false;

    initPaperSelector();
    if (typeof enterPracticeViewUI === 'function') enterPracticeViewUI();
    await switchPaper(paperId, true);
    await switchMode(targetMode);
    if (typeof recordPracticeHistory === 'function') {
        recordPracticeHistory(drawHistEntry);
    }
    if (typeof syncPracticeUrlParams === 'function') syncPracticeUrlParams();
    if (cardDrawConfig.mode === 'sprint') {
        startSprintCountdown();
    }
}

function playUrgencyBeep() {
    try {
        const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.type = 'sine';
        osc.frequency.setValueAtTime(659.25, audioCtx.currentTime); // 音高 E5
        gain.gain.setValueAtTime(0.06, audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.16);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.16);
    } catch (e) {}
}

function stopSprintCountdown() { stopAllTimersAndCountdowns(); }
// ========================================================
// 中央全局计时器治理引擎 (全面杜绝计时器后台泄漏与跨页面跑秒)
// ========================================================
function stopAllTimersAndCountdowns() {
    if (typeof stopQuantDrillTimer === 'function') stopQuantDrillTimer();
    // 1. 彻底清除 50 秒极速抽卡倒计时
    if (sprintTimerInterval) {
        clearInterval(sprintTimerInterval);
        sprintTimerInterval = null;
    }
    sprintRemainingSec = 50;
    document.querySelectorAll('[id^="sprint-timer-text-"]').forEach(el => {
        el.innerText = '50s';
        el.classList.remove('urgency');
    });
    document.querySelectorAll('[id^="sprint-progress-fill-"]').forEach(el => {
        el.style.width = '100%';
        el.classList.remove('urgency');
    });
    document.querySelectorAll('[id^="sprint-urgency-toast-"]').forEach(el => {
        el.style.display = 'none';
    });

    // 2. 彻底清除单题累加计时与单题倒计时
    stopLiveQuestionTimer();
    stopPracticeCountdown();

    // 3. 非模考模式下彻底停止 120 分钟大倒计时
    if (currentMode !== 'exam') {
        stopTimer();
    }
}


function startSprintCountdown(displayIdx) {
    if (sprintTimerInterval) {
        clearInterval(sprintTimerInterval);
        sprintTimerInterval = null;
    }
    const p = allPapers[currentPaperId];
    if (!p || !p.isCardDraw || p.cardDrawMode !== 'exam') return;

    const targetIdx = displayIdx || currentQuestionIndex;
    sprintRemainingSec = 50;
    updateSprintUI(sprintRemainingSec, targetIdx);

    sprintTimerInterval = setInterval(() => {
        sprintRemainingSec--;
        updateSprintUI(sprintRemainingSec, targetIdx);

        if (sprintRemainingSec <= 5 && sprintRemainingSec > 0) {
            playUrgencyBeep();
        }

        if (sprintRemainingSec <= 0) {
            clearInterval(sprintTimerInterval);
            sprintTimerInterval = null;
            // 50秒用尽，超时自动切至下一题
            const questions = getQuestions();
            if (currentQuestionIndex < questions.length) {
                nextQuestion();
            } else {
                submitExam();
            }
        }
    }, 1000);
}

function updateSprintUI(sec, displayIdx = currentQuestionIndex) {
    const textEl = document.getElementById(`sprint-timer-text-${displayIdx}`);
    const fillEl = document.getElementById(`sprint-progress-fill-${displayIdx}`);
    const toastEl = document.getElementById(`sprint-urgency-toast-${displayIdx}`);
    if (!textEl || !fillEl) return;

    textEl.innerText = sec + 's';
    const percent = Math.max(0, (sec / 50) * 100);
    fillEl.style.width = percent + '%';

    if (sec <= 5) {
        textEl.classList.add('urgency');
        fillEl.classList.add('urgency');
        if (toastEl) toastEl.style.display = 'inline-block';
    } else {
        textEl.classList.remove('urgency');
        fillEl.classList.remove('urgency');
        if (toastEl) toastEl.style.display = 'none';
    }
}


// ========================================================
// 粉笔式移动端架构与交互控制器
// ========================================================
// ========================================================
// 粉笔式移动端架构与交互控制器
// ========================================================
function updateMobileUI() {
    const questions = getQuestions();
    if (!questions || questions.length === 0) return;
    const total = questions.length;
    const cur = currentQuestionIndex;
    const q = questions[cur - 1];

    // 更新进度 1/100
    const mCurEl = document.getElementById('m-progress-cur');
    const mTotalEl = document.getElementById('m-progress-total');
    if (mCurEl) mCurEl.innerText = cur;
    if (mTotalEl) mTotalEl.innerText = total;

    // 更新试卷标题与模式（增加分类图标）
    const mPaperEl = document.getElementById('m-paper-title');
    const mModeEl = document.getElementById('m-mode-badge');
    const curPaper = allPapers[currentPaperId];
    if (mPaperEl && curPaper) {
        let cleanName = curPaper.name.replace(/2027年度?|2027年?|必刷100题|全量题库与答案/g, '').trim();
        mPaperEl.innerText = cleanName;
    }
    if (mModeEl) {
        const modeMap = {
            'browse': '· 背题',
            'exam': '· 模考',
            'practice': '· 刷题',
            'wrong': '· 错题'
        };
        mModeEl.innerText = modeMap[currentMode] || '· 刷题';
    }

    // 更新收藏/存疑高亮 (Star SVG)
    const starSvg = document.getElementById('m-star-svg');
    const isFlagged = getEffectiveFlagForQuestion(q);
    if (starSvg) {
        if (isFlagged) {
            starSvg.setAttribute('fill', '#f59e0b');
            starSvg.setAttribute('stroke', '#f59e0b');
        } else {
            starSvg.setAttribute('fill', 'none');
            starSvg.setAttribute('stroke', '#64748b');
        }
    }

    // 更新做题记录高亮 (Pencil/Note SVG)
    const noteSvg = document.getElementById('m-note-svg');
    const curNote = getEffectiveNoteForQuestion(q);
    const hasNote = !!(curNote && ((curNote.tags && curNote.tags.length > 0) || (curNote.note && curNote.note.trim())));
    if (noteSvg) {
        if (hasNote) {
            noteSvg.setAttribute('stroke', '#2563eb');
            noteSvg.setAttribute('stroke-width', '2.4');
        } else {
            noteSvg.setAttribute('stroke', '#64748b');
            noteSvg.setAttribute('stroke-width', '2');
        }
    }

    // 严格按模式控制移动端计时器显隐与内容（考试显示整卷倒计时；刷题按累加/倒计时开关显示）
    const anyPracticeTimer = practiceCountupEnabled || practiceCountdownEnabled;
    const timerBox = document.querySelector('.m-timer-box');
    const showMobileTimer = (currentMode === 'exam') || (currentMode === 'practice' && anyPracticeTimer);
    if (timerBox) {
        timerBox.style.display = showMobileTimer ? 'flex' : 'none';
        timerBox.style.visibility = showMobileTimer ? 'visible' : 'hidden';
    }

    const mTimer = document.getElementById('m-header-timer');
    if (mTimer) {
        if (currentMode === 'exam') {
            const rem = examRemainingTime[currentPaperId] !== undefined
                ? examRemainingTime[currentPaperId]
                : getPaperExamDuration(allPapers[currentPaperId]);
            const mins = Math.floor(Math.max(0, rem) / 60).toString().padStart(2, '0');
            const secs = (Math.max(0, rem) % 60).toString().padStart(2, '0');
            mTimer.innerText = `${mins}:${secs}`;
        } else if (currentMode === 'practice' && anyPracticeTimer) {
            if (practiceCountupEnabled && q) {
                const t = getEffectiveTimeForQuestion(q);
                const mins = Math.floor(t / 60).toString().padStart(2, '0');
                const secs = (t % 60).toString().padStart(2, '0');
                mTimer.innerText = practiceCountdownEnabled
                    ? `${mins}:${secs} · ⏳${practiceCountdownRemaining}s`
                    : `${mins}:${secs}`;
            } else {
                const mins = Math.floor(practiceCountdownRemaining / 60).toString().padStart(2, '0');
                const secs = (practiceCountdownRemaining % 60).toString().padStart(2, '0');
                mTimer.innerText = `${mins}:${secs}`;
            }
        }
    }
    updatePracticeTimerUI();
}

function toggleCurrentQuestionNote() {
    const questions = getQuestions();
    if (!questions || questions.length === 0) return;
    const q = questions[currentQuestionIndex - 1];
    if (q) {
        toggleQuestionNotePanel(q.serialNumber);
        const el = document.getElementById('note-container-' + q.serialNumber);
        if (el && el.style.display !== 'none') {
            setTimeout(() => {
                el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }, 60);
        }
    }
}

function openMobileDrawer() {
    stopAllTimersAndCountdowns();
    renderMobileDrawerContent();
    const drawer = document.getElementById('mobile-drawer');
    const backdrop = document.getElementById('mobile-drawer-backdrop');
    if (drawer && backdrop) {
        drawer.classList.add('open');
        backdrop.classList.add('active');
        document.body.style.overflow = 'hidden';
    }
}

function closeMobileDrawer() {
    const drawer = document.getElementById('mobile-drawer');
    const backdrop = document.getElementById('mobile-drawer-backdrop');
    if (drawer && backdrop) {
        drawer.classList.remove('open');
        backdrop.classList.remove('active');
        document.body.style.overflow = '';
    }
    resumeTimersIfAllowed();
}

function renderMobileDrawerContent() {
    if (typeof updateDomainNavActiveUI === 'function') updateDomainNavActiveUI();
    // 渲染当前学科的整套卷快捷列表（顶层已收口为三科导航）
    const listEl = document.getElementById('drawer-paper-list');
    if (listEl) {
        const activeDomain = (typeof hubState !== 'undefined' && hubState.domain) ? hubState.domain : 'police';
        let itemsHtml = '';
        for (let pid in allPapers) {
            const p = allPapers[pid];
            if (!p || p.hidden || p.isCardDraw || p.isModulePool || p._isVirtualFilter || pid === 'paper_filtered_view' || pid === 'paper_flagged_view') continue;
            if (p.domain !== activeDomain) continue;
            const isCur = pid === currentPaperId;
            let cleanName = (typeof inferPaperExamKind === 'function' && inferPaperExamKind(p) === '真题' && typeof formatRealPaperTitle === 'function')
                ? formatRealPaperTitle(p)
                : (p.name.replace(/2027年度?|2027年?|必刷100题|全量题库与答案/g, '').trim() || p.name);
            itemsHtml += `
            <div class="drawer-item ${isCur ? 'active' : ''}" onclick="switchPaperAndCloseDrawer('${pid}')">
                <span class="drawer-item-title">${escapeHtml(cleanName)}</span>
                ${isCur ? '<span class="drawer-check">✓</span>' : ''}
            </div>`;
        }
        listEl.innerHTML = itemsHtml ? `<div class="drawer-item-list">${itemsHtml}</div>` : '<div style="font-size:12px; color:#94a3b8; padding:6px 4px;">暂无整套卷</div>';
    }

    // 更新模式高亮
    ['browse', 'exam', 'practice', 'wrong'].forEach(m => {
        const el = document.getElementById('drawer-mode-' + m);
        if (el) {
            if (m === currentMode) el.classList.add('active');
            else el.classList.remove('active');
        }
    });

    // 更新跳题开关显示
    const autoJumpText = document.getElementById('drawer-autojump-text');
    if (autoJumpText) {
        autoJumpText.innerText = autoJumpOnCorrect ? '自动跳题：开启' : '自动跳题：关闭';
    }
}

function switchPaperAndCloseDrawer(paperId) {
    closeMobileDrawer();
    if (typeof enterPaperPractice === 'function') {
        enterPaperPractice(paperId);
    } else {
        switchPaper(paperId, true);
    }
}

function switchModeAndCloseDrawer(mode) {
    switchMode(mode);
    closeMobileDrawer();
}

function openCardDrawAndCloseDrawer() {
    closeMobileDrawer();
    openCardDrawModal();
}

function toggleAutoJumpFromDrawer() {
    toggleAutoJump();
    const autoJumpText = document.getElementById('drawer-autojump-text');
    if (autoJumpText) {
        autoJumpText.innerText = autoJumpOnCorrect ? '自动跳题：开启' : '自动跳题：关闭';
    }
}


function initDrawerSwipeClose() {
    const drawer = document.getElementById('mobile-drawer');
    if (!drawer) return;
    let dStartX = 0;
    drawer.addEventListener('touchstart', (e) => {
        if (e.touches.length === 1) dStartX = e.touches[0].clientX;
    }, { passive: true });
    drawer.addEventListener('touchend', (e) => {
        if (e.changedTouches.length === 1) {
            const diffX = e.changedTouches[0].clientX - dStartX;
            if (diffX < -45) {
                closeMobileDrawer();
            }
        }
    }, { passive: true });
}


// 极速录卡独立模式已拆出至 js/answer-sheet.js

// =========================================================================
// 阶段 3B：一键打包错题喂给 AI（严禁包含任何耗时）+ 申论多版本答案交互
// =========================================================================
function exportAiWrongPack(scope = 'current_paper') {
    let title = '错题诊断数据包';
    let questions = [];
    if (scope === 'wrong_center' || currentMode === 'wrong') {
        questions = getQuestions();
        title = `全站错题中心（${wrongDomainFilter === 'all' ? '全科' : (DOMAIN_META[wrongDomainFilter]?.shortName || wrongDomainFilter)}${wrongModuleFilter ? ' · ' + wrongModuleFilter : ''}）`;
    } else {
        const p = allPapers[currentPaperId];
        title = (p && p.name) || '当前试卷错题';
        questions = getQuestions();
    }

    let correctCount = 0;
    const modMap = {};
    const wrongItems = [];

    questions.forEach(q => {
        const isRight = (scope === 'wrong_center' || currentMode === 'wrong') ? false : checkIsCorrect(q);
        const mod = q.module || '综合';
        if (!modMap[mod]) modMap[mod] = { module: mod, total: 0, correct: 0, wrong: 0 };
        modMap[mod].total++;
        if (isRight) {
            correctCount++;
            modMap[mod].correct++;
        } else {
            modMap[mod].wrong++;
            const origPid = getOriginPaperId(q);
            const origSn = getOriginSerial(q);
            const myAns = getEffectiveAnsForQuestion(q).toSorted().join('');
            const noteObj = getEffectiveNoteForQuestion(q);
            const noteStr = [
                ...(noteObj.tags || []),
                (noteObj.note || '').trim()
            ].filter(Boolean).join('；');

            wrongItems.push({
                paperId: origPid,
                serialNumber: origSn,
                module: mod,
                stem: getQuestionStem(q),
                options: q.options || [],
                myAnswer: myAns || '未作答',
                correctAnswer: getQuestionAnswer(q),
                note: noteStr
            });
        }
    });

    if (wrongItems.length === 0) {
        alert('🎉 当前范围内没有错题需要打包！');
        return;
    }

    const packText = GKTStore.buildAiWrongPackText({
        title,
        totalCount: questions.length,
        correctCount,
        moduleStats: Object.values(modMap),
        wrongItems
    });

    const downloadFallback = () => {
        const blob = new Blob([packText], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `AI错题诊断包_${new Date().toISOString().slice(0, 10)}.md`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(packText).then(() => {
            if (confirm(`📋 已将 ${wrongItems.length} 道错题诊断包复制到剪贴板（不含任何耗时数据，含 [[paperId:题号]] 模板）！\n\n是否同时下载为 .md 文件备份？`)) {
                downloadFallback();
            }
        }).catch(() => {
            downloadFallback();
            alert(`📥 已下载 ${wrongItems.length} 道错题诊断包 (.md)！`);
        });
    } else {
        downloadFallback();
        alert(`📥 已下载 ${wrongItems.length} 道错题诊断包 (.md)！`);
    }
}

function switchAnswerVersionTab(groupId, idx) {
    document.querySelectorAll(`.ans-ver-tab[data-ver-group="${groupId}"]`).forEach(btn => {
        btn.classList.toggle('active', Number(btn.dataset.verIdx) === idx);
    });
    document.querySelectorAll(`[id^="${groupId}-pane-"]`).forEach(pane => {
        pane.classList.toggle('active', pane.id === `${groupId}-pane-${idx}`);
    });
}

function quickAddAnswerVersion(patchKey, displayIdx) {
    const questions = getQuestions();
    const q = questions[displayIdx - 1];
    if (!q) return;

    const srcChoice = (prompt('请选择答案来源类型：\n输入 ai（AI 模型生成） / official（官方机构） / user（个人版）', 'ai') || '').trim().toLowerCase();
    if (!srcChoice) return;
    const sourceType = ['ai', 'official', 'user'].includes(srcChoice) ? srcChoice : 'ai';

    let modelName = '';
    if (sourceType === 'ai') {
        modelName = (prompt('【必填】请输入 AI 模型名称（如：DeepSeek-R1 / Gemini 2.5 Pro / Claude 3.7）：', 'DeepSeek-R1') || '').trim();
        if (!modelName) {
            alert('AI 来源答案必须填写模型名称！');
            return;
        }
    }
    const content = (prompt('请粘贴该版本的答案/深度解析内容：', '') || '').trim();
    if (!content) return;

    const existingList = getNormalizedAnswersList(q);
    existingList.push({
        id: 'ans_' + Date.now(),
        sourceType,
        modelName,
        author: sourceType === 'user' ? '我的答案' : (sourceType === 'official' ? '官方/机构' : modelName),
        createdAt: new Date().toISOString().slice(0, 10),
        content
    });

    const key = patchKey || getQuestionPatchKey(q, currentPaperId);
    questionPatches[key] = {
        ...(questionPatches[key] || {}),
        answers: existingList,
        updatedAt: Date.now()
    };
    q.answers = existingList;
    persistUserData();
    renderQuestions();
    alert('✓ 新答案版本已保存至轻量补丁并同步！');
}


// 刷题页右侧「问名师 / AI 助教」抽屉已拆出至 js/ai-tutor.js

// =========================================================================
// 仿粉笔透明手写草稿纸（Canvas 高清适配 + PointerEvent 手写/触控 + 撤销/橡皮）
// =========================================================================
const scratchpadState = {
    open: false,
    inited: false,
    drawing: false,
    activePointerId: null,
    color: '#2563eb',
    size: 2.2,
    eraser: false,
    strokes: [],
    currentStroke: null
};

function redrawScratchpadCanvas() {
    const canvas = document.getElementById('scratchpad-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(dpr, dpr);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const allStrokes = scratchpadState.currentStroke
        ? [...scratchpadState.strokes, scratchpadState.currentStroke]
        : scratchpadState.strokes;

    for (const st of allStrokes) {
        if (!st || !st.points || st.points.length === 0) continue;
        ctx.save();
        ctx.globalCompositeOperation = st.eraser ? 'destination-out' : 'source-over';
        ctx.strokeStyle = st.eraser ? 'rgba(0,0,0,1)' : st.color;
        ctx.lineWidth = st.eraser ? 18 : st.size;
        ctx.beginPath();
        const pts = st.points;
        if (pts.length === 1) {
            ctx.arc(pts[0].x, pts[0].y, (ctx.lineWidth / 2), 0, Math.PI * 2);
            ctx.fillStyle = ctx.strokeStyle;
            ctx.fill();
        } else {
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let i = 1; i < pts.length - 1; i++) {
                const midX = (pts[i].x + pts[i + 1].x) / 2;
                const midY = (pts[i].y + pts[i + 1].y) / 2;
                ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
            }
            const last = pts[pts.length - 1];
            ctx.lineTo(last.x, last.y);
            ctx.stroke();
        }
        ctx.restore();
    }
    ctx.restore();
}

function resizeScratchpadCanvas() {
    const canvas = document.getElementById('scratchpad-canvas');
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    redrawScratchpadCanvas();
}

function initScratchpadEvents() {
    if (scratchpadState.inited) return;
    const canvas = document.getElementById('scratchpad-canvas');
    if (!canvas) return;
    scratchpadState.inited = true;

    canvas.addEventListener('pointerdown', (e) => {
        if (!scratchpadState.open || e.button === 2) return;
        if (scratchpadState.drawing && scratchpadState.activePointerId !== null && scratchpadState.activePointerId !== e.pointerId) return;
        scratchpadState.drawing = true;
        scratchpadState.activePointerId = e.pointerId;
        canvas.setPointerCapture?.(e.pointerId);
        scratchpadState.currentStroke = {
            color: scratchpadState.color,
            size: scratchpadState.size,
            eraser: scratchpadState.eraser,
            points: [{ x: e.clientX, y: e.clientY }]
        };
        redrawScratchpadCanvas();
    });

    canvas.addEventListener('pointermove', (e) => {
        if (!scratchpadState.drawing || !scratchpadState.currentStroke) return;
        if (scratchpadState.activePointerId !== null && e.pointerId !== scratchpadState.activePointerId) return;
        scratchpadState.currentStroke.points.push({ x: e.clientX, y: e.clientY });
        redrawScratchpadCanvas();
    });

    const finishStroke = (e) => {
        if (!scratchpadState.drawing) return;
        if (e && scratchpadState.activePointerId !== null && e.pointerId !== scratchpadState.activePointerId) return;
        scratchpadState.drawing = false;
        scratchpadState.activePointerId = null;
        if (scratchpadState.currentStroke && scratchpadState.currentStroke.points.length > 0) {
            scratchpadState.strokes.push(scratchpadState.currentStroke);
        }
        scratchpadState.currentStroke = null;
        redrawScratchpadCanvas();
    };

    canvas.addEventListener('pointerup', finishStroke);
    canvas.addEventListener('pointercancel', finishStroke);
    window.addEventListener('resize', () => {
        if (scratchpadState.open) resizeScratchpadCanvas();
    });
}

function toggleScratchpad(forceState) {
    const overlay = document.getElementById('scratchpad-overlay');
    if (!overlay) return;
    const next = typeof forceState === 'boolean' ? forceState : !scratchpadState.open;
    scratchpadState.open = next;
    overlay.classList.toggle('open', next);
    const btn = document.getElementById('btn-float-scratchpad');
    if (btn) btn.classList.toggle('active', next);
    const mBtn = document.getElementById('m-btn-scratchpad');
    if (mBtn) mBtn.classList.toggle('active', next);
    if (next) {
        initScratchpadEvents();
        resizeScratchpadCanvas();
    }
}

function setScratchpadColor(hex, btnEl) {
    scratchpadState.color = hex;
    scratchpadState.eraser = false;
    document.querySelectorAll('#scratchpad-toolbar .sp-color-dot').forEach(b => b.classList.remove('active'));
    if (btnEl) btnEl.classList.add('active');
    document.getElementById('sp-tool-eraser')?.classList.remove('active');
}

function setScratchpadSize(sz) {
    scratchpadState.size = sz;
    scratchpadState.eraser = false;
    document.getElementById('sp-size-thin')?.classList.toggle('active', sz < 3);
    document.getElementById('sp-size-thick')?.classList.toggle('active', sz >= 3);
    document.getElementById('sp-tool-eraser')?.classList.remove('active');
}

function toggleScratchpadEraser() {
    scratchpadState.eraser = !scratchpadState.eraser;
    document.getElementById('sp-tool-eraser')?.classList.toggle('active', scratchpadState.eraser);
}

function undoScratchpadStroke() {
    if (scratchpadState.strokes.length === 0) return;
    scratchpadState.strokes.pop();
    redrawScratchpadCanvas();
}

function clearScratchpadCanvas() {
    scratchpadState.strokes = [];
    scratchpadState.currentStroke = null;
    redrawScratchpadCanvas();
}

// =========================================================================
// 博主视频解析弹窗与广场联动（支持本地伴侣 1080P 秒跳倍速 + B站内嵌兜底）
// =========================================================================
const qVideoModalState = {
    open: false,
    serialNumber: null,
    meta: null,
    mode: 'auto', // 'companion' | 'iframe'
    playbackRate: Number(localStorage.getItem('gkt_qvm_rate')) || 1.25,
    spoilerRevealed: false,
    companionOnline: null, // null | true | false
    companionCheckedAt: 0
};

function _qvmParseTimeToSec(str) {
    const parts = String(str || '').trim().split(':').map(n => parseInt(n, 10));
    if (parts.some(Number.isNaN)) return 0;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
}

function _qvmFormatSec(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = n => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

function extractQuestionVideoMeta(q) {
    if (!q || typeof q !== 'object') return null;
    // 1. 显式结构化字段优先
    if (q.video && (q.video.url || q.video.bvid)) {
        const rawUrl = String(q.video.url || (q.video.bvid ? `https://www.bilibili.com/video/${q.video.bvid}` : '')).trim();
        const bvm = rawUrl.match(/(BV[0-9A-Za-z]{8,14})/i);
        const startSec = Number.isFinite(Number(q.video.startSec))
            ? Math.max(0, Math.floor(Number(q.video.startSec)))
            : _qvmParseTimeToSec(q.video.timeLabel || '');
        return {
            url: rawUrl,
            bvid: (q.video.bvid || (bvm ? bvm[1] : '')),
            platform: q.video.platform || (bvm ? 'bilibili' : 'web'),
            startSec,
            timeLabel: q.video.timeLabel || (startSec > 0 ? _qvmFormatSec(startSec) : ''),
            creatorName: String(q.video.creatorName || '拥抱昔日温度').trim()
        };
    }

    // 2. 自动从解析文本提取「视频原片 URL / BVID + 视频 MM:SS 时间戳 + 博主名」
    const text = String(q.analysis || '');
    if (!text) return null;
    const urlM = text.match(/视频原片[：:]\s*(https?:\/\/[^\s<>"'）)]+)/i);
    const bvM = (urlM ? urlM[1] : text).match(/(BV[0-9A-Za-z]{8,14})/i);
    if (!urlM && !bvM) return null;

    const url = urlM ? urlM[1].replace(/[。，；,.]+$/, '') : `https://www.bilibili.com/video/${bvM[1]}`;
    const bvid = bvM ? bvM[1] : '';
    const timeM = text.match(/(?:视频|原片|时间轴)\s*(\d{1,2}:\d{2}(?::\d{2})?)/);
    const timeLabel = timeM ? timeM[1] : '';
    const startSec = timeLabel ? _qvmParseTimeToSec(timeLabel) : 0;

    let creatorName = '';
    const cM1 = text.match(/💡\s*([^\s（(0-9]{2,12}?)(?:\s*\d+\s*分钟)?\s*(?:速刷思路|精讲|秒杀)/);
    if (cM1) creatorName = cM1[1].trim();
    if (!creatorName && typeof allPapers !== 'undefined' && q.paperId && allPapers[q.paperId]) {
        const pName = String(allPapers[q.paperId].name || '');
        const cM2 = pName.match(/[（(]([^）()]{2,14}?)精讲[）)]/);
        if (cM2) creatorName = cM2[1].trim();
    }
    if (!creatorName && bvid) creatorName = '博主精讲';

    return {
        url,
        bvid,
        platform: bvid ? 'bilibili' : 'web',
        startSec,
        timeLabel,
        creatorName
    };
}

function _qvmResolveCompanionUrl() {
    let raw = 'http://127.0.0.1:8787';
    try {
        const snap = (typeof GKTStore !== 'undefined' && GKTStore.readUserDataSnapshot)
            ? GKTStore.readUserDataSnapshot()
            : null;
        if (snap && snap.radar && snap.radar.companionUrl) {
            raw = String(snap.radar.companionUrl).trim();
        }
    } catch (e) {}
    const clean = (raw || 'http://127.0.0.1:8787').replace(/\/+$/, '');
    try {
        const host = window.location && window.location.hostname;
        const isLan = host && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
        if (isLan && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(clean)) {
            const pm = clean.match(/:(\d+)$/);
            return `http://${host}:${pm ? pm[1] : '8787'}`;
        }
    } catch (e) {}
    return clean;
}

function _qvmReadBiliCookie() {
    try {
        const raw = localStorage.getItem('gongkaotong_local_radar_cookies');
        if (!raw) return '';
        const obj = JSON.parse(raw);
        return String((obj && obj.bilibili) || '').trim();
    } catch (e) {
        return '';
    }
}

async function _qvmCheckCompanionOnline() {
    const now = Date.now();
    if (qVideoModalState.companionOnline !== null && (now - qVideoModalState.companionCheckedAt) < 45000) {
        return qVideoModalState.companionOnline;
    }
    const base = _qvmResolveCompanionUrl();
    try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 1100);
        const resp = await fetch(`${base}/api/health`, { signal: ctrl.signal });
        clearTimeout(timer);
        qVideoModalState.companionOnline = resp.ok;
    } catch (e) {
        qVideoModalState.companionOnline = false;
    }
    qVideoModalState.companionCheckedAt = Date.now();
    return qVideoModalState.companionOnline;
}

function _qvmFindQuestionBySerial(serialNumber) {
    if (typeof getQuestionBySerialInCurrentView === 'function') {
        const found = getQuestionBySerialInCurrentView(Number(serialNumber));
        if (found) return found;
    }
    const list = (typeof getQuestions === 'function') ? getQuestions() : [];
    return list.find(q => Number(q.serialNumber) === Number(serialNumber)) || null;
}

function _qvmIsQuestionAnswered(q) {
    if (!q) return false;
    if (currentMode === 'study' || currentMode === 'wrong' || examSubmitted) return true;
    const ans = (typeof getEffectiveAnsForQuestion === 'function') ? getEffectiveAnsForQuestion(q) : [];
    return Array.isArray(ans) ? ans.length > 0 : Boolean(ans);
}

function _qvmGetSiblingVideoQuestions(bvid) {
    const list = (typeof getQuestions === 'function') ? getQuestions() : [];
    const out = [];
    for (const q of list) {
        const m = extractQuestionVideoMeta(q);
        if (m && (!bvid || m.bvid === bvid)) {
            out.push({ q, meta: m });
        }
    }
    return out;
}

async function openQuestionVideoModal(serialNumber) {
    const q = _qvmFindQuestionBySerial(serialNumber);
    if (!q) return;
    const meta = extractQuestionVideoMeta(q);
    if (!meta) {
        if (typeof showToast === 'function') showToast('本题暂无关联视频解析', 'info');
        return;
    }

    const modal = document.getElementById('q-video-modal');
    if (!modal) return;

    const alreadyEvaluated = _qvmIsQuestionAnswered(q);
    const isSameVideo = qVideoModalState.open && qVideoModalState.meta && qVideoModalState.meta.bvid === meta.bvid;

    qVideoModalState.open = true;
    qVideoModalState.serialNumber = Number(serialNumber);
    qVideoModalState.meta = meta;
    qVideoModalState.spoilerRevealed = alreadyEvaluated;

    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');

    if (isSameVideo) {
        seekQuestionVideoTo(meta.startSec, Number(serialNumber));
        return;
    }

    // 立即渲染右侧框架，消除点击等待感，再根据伴侣探测结果加载左侧视频
    _renderQuestionVideoModal(false);
    const leftEl = document.getElementById('qvm-left');
    if (leftEl && !leftEl.innerHTML.trim()) {
        leftEl.innerHTML = `<div class="qvm-stage"><div class="qvm-empty-stage">正在连接高清视频解析流...</div></div>`;
    }

    const online = await _qvmCheckCompanionOnline();
    if (!qVideoModalState.open) return;
    qVideoModalState.mode = online ? 'companion' : 'iframe';
    _renderQuestionVideoModal(true);
}

function closeQuestionVideoModal() {
    const modal = document.getElementById('q-video-modal');
    if (modal) {
        modal.classList.remove('open');
        modal.setAttribute('aria-hidden', 'true');
    }
    const leftEl = document.getElementById('qvm-left');
    if (leftEl) {
        const v = leftEl.querySelector('video');
        if (v) {
            try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {}
        }
        leftEl.replaceChildren();
    }
    qVideoModalState.open = false;
}

function switchQuestionVideoSource(mode) {
    if (!qVideoModalState.open || !qVideoModalState.meta) return;
    qVideoModalState.mode = (mode === 'companion') ? 'companion' : 'iframe';
    _renderQuestionVideoModal(true);
}

function setQuestionVideoRate(rate) {
    const r = Number(rate) || 1.25;
    qVideoModalState.playbackRate = r;
    try { localStorage.setItem('gkt_qvm_rate', String(r)); } catch (e) {}
    const v = document.getElementById('qvm-video');
    if (v) v.playbackRate = r;
    document.querySelectorAll('#qvm-left .qvm-speed-pill').forEach(btn => {
        btn.classList.toggle('active', Number(btn.getAttribute('data-rate')) === r);
    });
}

function seekQuestionVideoTo(sec, targetSerial = null) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    if (targetSerial !== null && targetSerial !== undefined) {
        const q = _qvmFindQuestionBySerial(targetSerial);
        const m = q ? extractQuestionVideoMeta(q) : null;
        if (q && m) {
            qVideoModalState.serialNumber = Number(targetSerial);
            qVideoModalState.meta = m;
            qVideoModalState.spoilerRevealed = _qvmIsQuestionAnswered(q);
        }
    }
    const v = document.getElementById('qvm-video');
    if (v && qVideoModalState.mode === 'companion') {
        try {
            v.currentTime = s;
            v.play().catch(() => {});
        } catch (e) {}
        _renderQuestionVideoModal(false);
    } else {
        _renderQuestionVideoModal(true);
    }
}

function toggleQuestionVideoTextSpoiler() {
    qVideoModalState.spoilerRevealed = !qVideoModalState.spoilerRevealed;
    _renderQuestionVideoModal(false);
}

function _qvmHandleVideoError() {
    if (qVideoModalState.open && qVideoModalState.mode === 'companion' && qVideoModalState.meta && qVideoModalState.meta.bvid) {
        qVideoModalState.companionOnline = false;
        qVideoModalState.mode = 'iframe';
        _renderQuestionVideoModal(true);
    }
}

function _renderQuestionVideoModal(rerenderVideo = true) {
    const leftEl = document.getElementById('qvm-left');
    const rightEl = document.getElementById('qvm-right');
    if (!leftEl || !rightEl || !qVideoModalState.meta) return;

    const q = _qvmFindQuestionBySerial(qVideoModalState.serialNumber);
    const meta = qVideoModalState.meta;
    const startSec = Number(meta.startSec || 0);
    const timeLabel = meta.timeLabel || _qvmFormatSec(startSec);
    const curRate = qVideoModalState.playbackRate || 1.25;
    const extBiliUrl = meta.bvid
        ? `https://www.bilibili.com/video/${encodeURIComponent(meta.bvid)}${startSec > 0 ? `?t=${startSec}` : ''}`
        : meta.url;

    // 1. 左侧播放器区
    if (rerenderVideo || !leftEl.innerHTML.trim()) {
        let mediaHtml = '';
        let showSpeed = false;
        if (qVideoModalState.mode === 'companion' && meta.url) {
            const compBase = _qvmResolveCompanionUrl();
            const ck = _qvmReadBiliCookie();
            const ckParam = ck ? `&cookie=${encodeURIComponent(ck)}` : '';
            const streamUrl = `${compBase}/api/stream?platform=${encodeURIComponent(meta.platform || 'bilibili')}&url=${encodeURIComponent(meta.url)}${ckParam}`;
            const onLoaded = `this.playbackRate=${curRate};${startSec > 0 ? `if(${startSec}<(this.duration||99999)-2){this.currentTime=${startSec};}` : ''}`;
            mediaHtml = `<video id="qvm-video" class="qvm-video" controls autoplay playsinline src="${escapeHtml(streamUrl)}" onloadedmetadata="${onLoaded}" onerror="_qvmHandleVideoError()"></video>`;
            showSpeed = true;
        } else if (meta.bvid) {
            const iframeSrc = `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(meta.bvid)}&t=${startSec}&high_quality=1&danmaku=0&autoplay=1`;
            mediaHtml = `<iframe class="qvm-iframe" src="${escapeHtml(iframeSrc)}" allowfullscreen="true" scrolling="no" frameborder="0"></iframe>`;
        } else {
            mediaHtml = `<div class="qvm-empty-stage">
                <p>当前视频不支持页内嵌入，请前往原页观看</p>
                <a href="${escapeHtml(extBiliUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary" style="text-decoration:none;">前往原片观看 ↗</a>
            </div>`;
        }

        const speedBtns = showSpeed
            ? `<div class="qvm-speeds">${[1, 1.25, 1.5, 1.75, 2].map(r => `<button type="button" class="qvm-speed-pill ${curRate === r ? 'active' : ''}" data-rate="${r}" onclick="setQuestionVideoRate(${r})">${r}x</button>`).join('')}</div>`
            : `<span class="qvm-bar-hint">B站内嵌播放器 · 已定位 ${escapeHtml(timeLabel)}</span>`;

        const srcSwitchBtn = meta.bvid
            ? (qVideoModalState.mode === 'companion'
                ? `<button type="button" class="qvm-bar-btn" onclick="switchQuestionVideoSource('iframe')" title="切换为 B站官方内嵌播放器">切B站内嵌</button>`
                : `<button type="button" class="qvm-bar-btn" onclick="switchQuestionVideoSource('companion')" title="开启本机伴侣时可用 1080P 原画与自由倍速">切伴侣高清</button>`)
            : '';

        leftEl.innerHTML = `
            <div class="qvm-stage">${mediaHtml}</div>
            <div class="qvm-bar">
                <div class="qvm-bar-left">
                    ${speedBtns}
                    <button type="button" class="qvm-bar-btn is-jump" onclick="seekQuestionVideoTo(${startSec})" title="重新跳回本题讲解起点">↺ 回到 ${escapeHtml(timeLabel)}</button>
                </div>
                <div class="qvm-bar-right">
                    ${srcSwitchBtn}
                    <a href="${escapeHtml(extBiliUrl)}" target="_blank" rel="noopener noreferrer" class="qvm-bar-link">去B站原片 ↗</a>
                </div>
            </div>`;
    } else {
        // 仅更新「回到 MM:SS」按钮文案
        const jumpBtn = leftEl.querySelector('.qvm-bar-btn.is-jump');
        if (jumpBtn) {
            jumpBtn.setAttribute('onclick', `seekQuestionVideoTo(${startSec})`);
            jumpBtn.textContent = `↺ 回到 ${timeLabel}`;
        }
    }

    // 2. 右侧博主联动 + 本题速刷要点 + 同卷时间轴快切
    const paperTitle = (typeof allPapers !== 'undefined' && q && q.paperId && allPapers[q.paperId])
        ? allPapers[q.paperId].name
        : '视频精讲';
    const creatorName = meta.creatorName || '拥抱昔日温度';
    const creatorInitial = creatorName.slice(0, 1);
    const radarItemUrl = meta.bvid
        ? `radar.html?bvid=${encodeURIComponent(meta.bvid)}${startSec > 0 ? `&t=${startSec}` : ''}`
        : `radar.html?creatorName=${encodeURIComponent(creatorName)}`;
    const radarCreatorUrl = `radar.html?creatorName=${encodeURIComponent(creatorName)}`;

    const siblings = _qvmGetSiblingVideoQuestions(meta.bvid);
    const siblingPillsHtml = siblings.length > 1
        ? `<div class="qvm-siblings">
                <div class="qvm-sec-label">本套卷视频时间轴（点击秒跳）</div>
                <div class="qvm-sibling-grid">
                    ${siblings.map(item => {
                        const sn = Number(item.q.serialNumber);
                        const isCur = sn === Number(qVideoModalState.serialNumber);
                        return `<button type="button" class="qvm-q-pill ${isCur ? 'active' : ''}" onclick="seekQuestionVideoTo(${item.meta.startSec}, ${sn})" title="第 ${sn} 题 · ${escapeHtml(item.meta.timeLabel || '')}">
                            <strong>${sn}</strong><span>${escapeHtml(item.meta.timeLabel || '00:00')}</span>
                        </button>`;
                    }).join('')}
                </div>
           </div>`
        : '';

    let recapHtml = '';
    if (q) {
        const rawAna = String(q.analysis || '').replace(/\n?视频原片[：:]\s*\S+/g, '').trim();
        const stdAns = Array.isArray(q.answer) ? q.answer.join('') : String(q.answer || '');
        if (qVideoModalState.spoilerRevealed) {
            const bodyHtml = typeof formatTranscriptHtml === 'function' ? formatTranscriptHtml(rawAna) : escapeHtml(rawAna).replace(/\n/g, '<br>');
            recapHtml = `
                <div class="qvm-recap-head">
                    <span>第 ${q.serialNumber} 题 · 速刷文字对照</span>
                    ${stdAns ? `<span class="qvm-ans-pill">答案 ${escapeHtml(stdAns)}</span>` : ''}
                </div>
                <div class="qvm-recap-body" id="qvm-recap-body">${bodyHtml}</div>`;
        } else {
            recapHtml = `
                <div class="qvm-spoiler-guard">
                    <div>本题尚未作答，已先隐藏文字答案与解析，可直接看视频听切入思路。</div>
                    <button type="button" class="btn btn-sm" onclick="toggleQuestionVideoTextSpoiler()">展开文字速刷思路</button>
                </div>`;
        }
    }

    rightEl.innerHTML = `
        <div class="qvm-head">
            <div class="qvm-head-title-wrap">
                <span class="qvm-q-badge">第 ${q ? q.serialNumber : ''} 题</span>
                <h3 class="qvm-title" id="qvm-title">${escapeHtml(paperTitle)}</h3>
            </div>
            <button type="button" class="qvm-close" onclick="closeQuestionVideoModal()" title="关闭 (Esc)">✕</button>
        </div>
        <div class="qvm-creator-card">
            <div class="qvm-creator-info">
                <div class="qvm-avatar">${escapeHtml(creatorInitial)}</div>
                <div class="qvm-creator-meta">
                    <div class="qvm-creator-name">${escapeHtml(creatorName)}</div>
                    <div class="qvm-creator-sub">B站原声复盘 · 本题定位 ${escapeHtml(timeLabel)}</div>
                </div>
            </div>
            <div class="qvm-creator-actions">
                <a href="${escapeHtml(radarItemUrl)}" class="qvm-link-primary">去广场看完整期 + 逐字稿 →</a>
                <a href="${escapeHtml(radarCreatorUrl)}" class="qvm-link-ghost">博主主页</a>
            </div>
        </div>
        <div class="qvm-scroll-body">
            ${recapHtml}
            ${siblingPillsHtml}
        </div>`;

    // 渲染弹窗内 KaTeX 公式
    const recapBodyEl = document.getElementById('qvm-recap-body');
    if (recapBodyEl && typeof renderMathInElement === 'function') {
        try {
            renderMathInElement(recapBodyEl, {
                delimiters: [
                    { left: '$$', right: '$$', display: true },
                    { left: '$', right: '$', display: false },
                    { left: '\\(', right: '\\)', display: false },
                    { left: '\\[', right: '\\]', display: true }
                ],
                throwOnError: false
            });
        } catch (e) {}
    }
}
