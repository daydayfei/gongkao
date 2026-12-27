// =========================================================================
// 公考通 · 公共数据层、常量、增量补丁、分片加载与防覆盖云同步引擎 (js/store.js)
// 由 index.html / manage.html / review.html 共同引入，作为全站唯一底层数据源
// =========================================================================

const STORAGE_KEY_PAPERS = 'gongkaotong_papers_v26'; // 仅存用户自主导入的自定义试卷
const STORAGE_KEY_DATA = 'gongkaotong_user_data_v10';
const STORAGE_KEY_WRONGS = 'gongkaotong_global_wrongs_v10';
const STORAGE_KEY_SYNC_KEY = 'gongkaotong_sync_key';
const STORAGE_KEY_KB_MASTERED = 'gongkaotong_kb_mastered_v2';
const STORAGE_KEY_LOCAL_ONLY = 'gongkaotong_local_only_mode';
const STORAGE_KEY_LOCAL_AI_CONFIG = 'gongkaotong_local_ai_config'; // 严格本地隔离：绝不写入 userData、绝不上传 KV、绝不导出全量备份
const DEFAULT_SYNC_KEY = 'user_progress_v2_dev';
const USER_DATA_SCHEMA_VERSION = 2;

const DEFAULT_AI_PAPER_PROMPT = `请你作为公考题库结构化助手，将我发送的题目文本严格转换为以下标准 JSON 格式（只输出合法 JSON，不要附带额外解释）：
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

const DEFAULT_AI_WRONG_DIAG_PROMPT = `请你作为资深公考教研专家，结合以上错题明细输出一份结构化 Markdown 诊断报告：
1. **核心薄弱环节诊断**：按失分集中度列出 Top 3 薄弱模块及共性错因（如审题漏关键词、概念混淆、干扰项陷阱等）。
2. **逐题精准拆解与提分建议**：分析每道关键错题的命题陷阱与秒杀思路。
3. **【重要格式约束】**：正文中每次提及具体错题时，必须严格使用 \`[[paperId:题号]]\` 格式标记（例如 \`[[paper_zj2026:12]]\`），以便系统自动识别为可点击对照原题的链接。不要编造或提及做题耗时。`;

const DEFAULT_AI_LESSON_DIGEST_PROMPT = `请你作为资深公考教研助手，将我发送的网盘课程字幕/PPT/讲义文本深度消化，严格转换为以下标准 JSON 格式（只输出合法 JSON，不要附带额外解释）：
{
  "lessonTitle": "课程标题（如：第3讲：资料分析速算与截位直除）",
  "noteMarkdown": "## 核心知识框架\\n- 用清晰简洁的 Markdown 提炼本讲核心考点、易错点与课堂重点",
  "methodCards": [
    {
      "title": "独家方法/口诀名称（如：截位直除看选项首位）",
      "tags": ["资料分析", "速算"],
      "content": "提炼老师本讲的独家解题步骤、判别特征与考场秒杀口诀"
    }
  ],
  "questions": [
    {
      "serialNumber": 1,
      "domain": "xingce",
      "module": "资料分析",
      "subModule": "",
      "type_label": "单选题",
      "is_multi": false,
      "stem": "题干文本（若文本中无例题可返回空数组 []）",
      "options": [
        { "key": "A", "text": "选项A" },
        { "key": "B", "text": "选项B" },
        { "key": "C", "text": "选项C" },
        { "key": "D", "text": "选项D" }
      ],
      "answer": "A",
      "analysis": "结合老师课堂思路的精炼解析",
      "tip": "一句话考场秒杀技巧"
    }
  ]
}
注意：
1. 若材料中没有具体例题，"questions" 返回空数组 [] 即可，重点提炼高质量的 noteMarkdown 与 methodCards。
2. methodCards 尽量提炼 2~6 张原子化、可直接复用于刷题的老师独家口诀与解题套路。`;

const DEFAULT_CHAPTER_SKILL_PROMPT = `请你作为公考教研专家，深度提炼我提供的这一讲课程字幕/讲义，严格输出结构化 Markdown 格式的《单章教学 Skill》（直接输出 Markdown，不要包裹代码块）：

## 核心方法与思维框架
- 提炼本讲解决什么题型、核心破题视角与底层逻辑

## 具体解题步骤
1. 第一步：如何快速识别题型特征与关键词
2. 第二步：核心操作/速算/排除流程
3. 第三步：如何快速锁定唯一正确选项

## 高频口诀 / 公式
- 列出本讲所有可直接在考场套用的速记口诀、结论或公式

## 典型踩坑提醒
- 总结命题人常见干扰项设置手法、易混概念与避坑要点

## 讲课风格与标志性话术
- 提炼该老师讲这一类题时的常用切入句式、强调重点的方式与语气风格，便于后续模仿该老师口吻讲题`;

const DEFAULT_MASTER_SKILL_PROMPT = `请你作为资深公考教研架构师，综合以下多份单章教学 Skill，去重合并、提炼升级为一份可直接作为 AI System Prompt 使用的《名师方法论与风格总纲》（纯 Markdown，严格控制在 1500~2500 字，结构清晰，方便刷题实时挂载）：

## 一、名师核心教学定位与讲题风格
- 概括该老师的核心解题哲学、讲解节奏、标志性话术与强调习惯

## 二、分题型核心方法体系（去重整合）
- 按模块/题型归类呈现最高频的解题步骤、识别特征与优先级策略

## 三、考场高频口诀与秒杀公式速查表
- 浓缩提炼所有跨章节通用的黄金口诀、速算技巧与秒杀结论

## 四、高频命题陷阱与避坑红线
- 汇总该老师反复强调的易错坑、干扰项特征与排错铁律

## 五、给 AI 助教的讲题执行规则
- 明确要求：面对具体题目时，先按上述框架定位题型与特征，再用该老师的口诀与口吻一步步引导破题，严禁泛泛而谈。`;

const AI_PROVIDER_PRESETS = [
    { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', note: '填完 API Key 后点击「获取可用模型」即可选择 deepseek-chat / deepseek-reasoner 等' },
    { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', note: '官方 OpenAI 接口，填完 Key 后点击「获取可用模型」拉取账号可用列表' },
    { id: 'gemini', name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', note: 'Gemini OpenAI 兼容端点，填完 Key 后点击「获取可用模型」拉取' },
    { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', note: '国内直连聚合平台，免代理，填完 Key 后拉取可用模型' },
    { id: 'dashscope', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', note: '阿里云百炼 OpenAI 兼容端点，填完 Key 后拉取可用模型' },
    { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', note: '智谱开放平台，填完 Key 后拉取可用模型' },
    { id: 'moonshot', name: 'Kimi / Moonshot', baseUrl: 'https://api.moonshot.cn/v1', note: '长文本字幕/讲义处理友好，填完 Key 后拉取可用模型' }
];

function isLocalOnlyMode() {
    try {
        return localStorage.getItem(STORAGE_KEY_LOCAL_ONLY) === '1';
    } catch (e) {
        return false;
    }
}

function setLocalOnlyMode(enabled) {
    try {
        localStorage.setItem(STORAGE_KEY_LOCAL_ONLY, enabled ? '1' : '0');
    } catch (e) {}
}

const DOMAIN_META = {
    xingce: { id: 'xingce', icon: '', name: '行政职业能力测验', shortName: '行测', knowledgeLabel: '政治/常识背诵卡 (50条)' },
    police: { id: 'police', icon: '', name: '公安专业科目', shortName: '公安', knowledgeLabel: '公安知识点库' },
    shenlun: { id: 'shenlun', icon: '', name: '申论（浙江C卷）', shortName: '申论', knowledgeLabel: 'SOP · 案例(12) · 金句(14)' }
};

function getSyncKey() {
    try {
        const saved = (localStorage.getItem(STORAGE_KEY_SYNC_KEY) || '').trim();
        return saved || DEFAULT_SYNC_KEY;
    } catch (e) {
        return DEFAULT_SYNC_KEY;
    }
}

function getOrgIcon(t) {
    return (t && t.kind === 'org') ? '🏢' : '👨‍🏫';
}

function inferPaperExamKind(p) {
    if (!p) return '模拟';
    // 优先尊重试卷自身 examKind，确保挂载了机构的模拟卷仍保留在首页「模拟」栏
    if (p.examKind === '真题' || p.examKind === '模拟' || p.examKind === '专题') return p.examKind;
    if (p.teacherId || p.paperType === 'teacher') return '专题';
    if (p.paperType === 'real') return '真题';
    return '模拟';
}

function getQuestionPatchKey(q, paperId = '') {
    if (!q) return '';
    if (q.id) return String(q.id);
    const pid = q.originPaperId || q.paperId || paperId || 'unknown';
    const sn = q.originSerialNumber || q.serialNumber || 0;
    return `${pid}_${sn}`;
}

// 合并单题轻量增量补丁（仅覆写被修改的字段，支持软删除标记 deleted / _deleted）
function applyQuestionPatch(q, patches, paperId = '') {
    if (!q || !patches || typeof patches !== 'object') return q;
    const keyById = q.id ? String(q.id) : '';
    const keyByComposite = `${q.originPaperId || q.paperId || paperId || ''}_${q.originSerialNumber || q.serialNumber || ''}`;
    const patch = (keyById && patches[keyById]) || patches[keyByComposite] || null;
    if (!patch || typeof patch !== 'object') return q;

    const merged = { ...q };
    const allowedFields = [
        'stem', 'options', 'answer', 'analysis', 'tip', 'answers',
        'module', 'subModule', 'year', 'difficulty', 'is_multi', 'type_label',
        'tags', 'hasTip', 'deleted', '_deleted'
    ];
    allowedFields.forEach(f => {
        if (patch[f] !== undefined) merged[f] = patch[f];
    });
    if (patch.deleted === true || patch._deleted === true) {
        merged._deleted = true;
        merged.deleted = true;
    }
    merged._hasPatch = true;
    return merged;
}

// 统一获取单题的多版本答案数组（向下兼容仅有 analysis 字符串的旧题）
function getNormalizedAnswersList(q) {
    if (!q) return [];
    if (Array.isArray(q.answers) && q.answers.length > 0) {
        return q.answers.map((a, idx) => ({
            id: a.id || `ans_${idx + 1}`,
            sourceType: a.sourceType || 'official',
            modelName: a.modelName || '',
            author: a.author || '',
            createdAt: a.createdAt || '',
            content: a.content || ''
        }));
    }
    const rawAna = (q.analysis || q.explanation || q.official_analysis || '').trim();
    if (!rawAna) return [];
    return [{
        id: 'ans_official_default',
        sourceType: 'official',
        modelName: '',
        author: '官方/机构参考',
        createdAt: '',
        content: rawAna
    }];
}

function getTaxonomyModulesFrom(taxonomy, domainId) {
    if (!taxonomy || !Array.isArray(taxonomy.domains)) return [];
    const d = taxonomy.domains.find(x => x.id === domainId);
    return (d && Array.isArray(d.modules)) ? d.modules : [];
}

function getMergedTeachersFrom(builtinTeachers, customTeachersList, papersSource, domainId = null, moduleName = '') {
    const map = {};
    (builtinTeachers || []).forEach(t => {
        if (!t || !t.id) return;
        map[t.id] = { ...t, paperIds: Array.isArray(t.paperIds) ? [...t.paperIds] : [], _isBuiltin: true };
    });
    (customTeachersList || []).forEach(t => {
        if (!t || !t.id) return;
        if (map[t.id]) {
            const mergedPids = [...new Set([...(map[t.id].paperIds || []), ...(t.paperIds || [])])];
            map[t.id] = { ...map[t.id], ...t, paperIds: mergedPids };
        } else {
            map[t.id] = { ...t, paperIds: Array.isArray(t.paperIds) ? [...t.paperIds] : [], _isCustom: true };
        }
    });
    const papersList = Array.isArray(papersSource) ? papersSource : Object.values(papersSource || {});
    papersList.forEach(p => {
        if (p && p.teacherId && map[p.teacherId] && !map[p.teacherId].paperIds.includes(p.id)) {
            map[p.teacherId].paperIds.push(p.id);
        }
    });
    return Object.values(map).filter(t => {
        if (domainId && t.domain !== domainId) return false;
        if (moduleName && t.module && t.module !== moduleName) return false;
        return true;
    });
}

// 汉字数字转阿拉伯数字（如：第八季 -> 第8季，第四十二季 -> 第42季）
function cnNumToArabic(cnStr) {
    const map = { '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
    const s = String(cnStr || '').trim();
    if (!s) return s;
    if (/^\d+$/.test(s)) return String(parseInt(s, 10));
    if (s === '十') return '10';
    if (s.includes('十')) {
        const [a, b] = s.split('十');
        const tens = a ? (map[a] || 1) : 1;
        const ones = b ? (map[b] || 0) : 0;
        return String(tens * 10 + ones);
    }
    let out = '';
    for (const ch of s) {
        if (map[ch] !== undefined) out += map[ch];
    }
    return out || s;
}

function normalizeArabicSeasons(text) {
    return String(text || '').replace(/第([零一二两三四五六七八九十]+)季/g, (_, cn) => `第${cnNumToArabic(cn)}季`);
}

function extractPaperSeasonNum(name) {
    const s = normalizeArabicSeasons(name || '');
    if (/终极/.test(s)) return 999;
    const m = s.match(/第(\d+)季/);
    return m ? parseInt(m[1], 10) : 0;
}

// 统一精简试卷标题 + 抽出卷别小标签（副省/地市/执法/A类/B类/C类/县级/乡镇等）
function formatSmartPaperDisplay(paper) {
    const rawName = normalizeArabicSeasons((paper && paper.name) || '');
    let levelBadge = null;
    const lvlPatterns = [
        [/[（(]?\s*副省级?(?:卷|类)?\s*[）)]?/, '副省', 'lvl-fusheng'],
        [/[（(]?\s*地市级?(?:卷|类)?\s*[）)]?/, '地市', 'lvl-dishi'],
        [/[（(]?\s*行政执法(?:类|卷)?\s*[）)]?/, '执法', 'lvl-zhifa'],
        [/[（(]?\s*([ABC])\s*(?:[类卷]|(?=\s*$))\s*[）)]?/i, null, null],
        [/[（(]?\s*省市(?:卷|类)?\s*[）)]?/, '省市', 'lvl-fusheng'],
        [/[（(]?\s*县乡(?:卷|类)?\s*[）)]?/, '县乡', 'lvl-xian'],
        [/[（(]?\s*县级(?:及以上)?(?:卷|类)?\s*[）)]?/, '县级', 'lvl-xian'],
        [/[（(]?\s*乡镇(?:卷|类)?\s*[）)]?/, '乡镇', 'lvl-xiang'],
        [/[（(]?\s*区级(?:及以上)?(?:卷|类)?\s*[）)]?/, '区级', 'lvl-dishi'],
        [/[（(]?\s*统考(?:卷|类)?\s*[）)]?/, '统考', 'lvl-tongkao'],
        [/[（(]?\s*联考(?:卷|类)?\s*[）)]?/, '统考', 'lvl-tongkao'],
        [/[（(]?\s*通用(?:卷|类)?\s*[）)]?/, '通用', 'lvl-dishi']
    ];

    let title = rawName
        .replace(/[（(]?\s*网友回忆版\s*[）)]?/g, '')
        .replace(/全量题库与答案/g, '')
        .replace(/公务员录用考试《行测》[试]?题/g, '真题')
        .replace(/行测模考大赛/g, '模考')
        .replace(/粉笔模考/g, '模考');

    for (const [re, text, cls] of lvlPatterns) {
        const m = title.match(re);
        if (m) {
            if (text) {
                levelBadge = { text, cls };
            } else {
                const letter = (m[1] || '').toUpperCase();
                levelBadge = {
                    text: `${letter}类`,
                    cls: letter === 'A' ? 'lvl-a' : (letter === 'B' ? 'lvl-b' : 'lvl-c')
                };
            }
            title = title.replace(re, ' ');
            break;
        }
    }

    // 整理多余空白、年份“年”与空括号，确保「第XX季」核心信息绝不被截断
    title = title
        .replace(/[（(]\s*[）)]/g, '')
        .replace(/(20\d{2})年\s*/g, '$1 ')
        .replace(/国考第(\d+)季模考/g, '国考 第$1季')
        .replace(/国考模考\s*第(\d+)季/g, '国考 第$1季')
        .replace(/国考终极模考/g, '国考 终极模考')
        .replace(/\s+/g, ' ')
        .trim();

    return {
        title: title || rawName,
        levelBadge,
        seasonNum: extractPaperSeasonNum(rawName)
    };
}

// =========================================================================
// 公共 Store 对象：跨页面安全读写、防覆盖合并、分片加载器、云同步与 AI 打包
// =========================================================================
function getHistorySourceBadge(h, papersMap) {
    const st = String((h && h.sourceType) || '').trim();
    const pid = String((h && h.paperId) || '').trim();
    const key = String((h && h.key) || '').trim();
    const title = String((h && h.title) || '');
    const mode = String((h && h.mode) || '');

    let label = '';
    if (st === 'wrong' || mode === 'wrong' || key === 'wrong_center') {
        label = '错题';
    } else if (st === 'flagged' || pid === 'paper_flagged_view') {
        label = '收藏';
    } else if (st === 'random' || pid === 'paper_card_draw' || key.startsWith('card_draw_') || title.includes('极速抽卡') || title.includes('随机抽题')) {
        label = '随机抽题';
    } else if (st === 'filter' || pid === 'paper_filtered_view' || key.startsWith('filter_') || (h && h.filterState)) {
        label = '随机抽题';
    } else if (st === '真题' || st === '模拟' || st === '专题') {
        label = st;
    } else {
        const p = papersMap && pid ? papersMap[pid] : null;
        if (p) {
            label = inferPaperExamKind(p);
        } else if (/真题|[ABC][类卷]|副省级|地市级|行政执法|省市卷|县乡卷/.test(title)) {
            label = '真题';
        } else if (/模拟|模考|押题/.test(title)) {
            label = '模拟';
        } else {
            label = '专题';
        }
    }

    const styles = {
        '真题': { bg: '#dbeafe', color: '#1d4ed8' },
        '模拟': { bg: '#e0e7ff', color: '#4338ca' },
        '专题': { bg: '#dcfce7', color: '#15803d' },
        '随机抽题': { bg: '#f3e8ff', color: '#7e22ce' },
        '错题': { bg: '#fee2e2', color: '#b91c1c' },
        '收藏': { bg: '#fef3c7', color: '#b45309' }
    };
    const stObj = styles[label] || { bg: '#f1f5f9', color: '#475569' };
    return { label, bg: stObj.bg, color: stObj.color };
}

function getHistoryBucket(h, papersMap) {
    const lbl = getHistorySourceBadge(h, papersMap).label;
    if (lbl === '真题' || lbl === '模拟' || lbl === '专题' || lbl === '随机抽题') return lbl;
    return '其他';
}

function trimPracticeHistoryPerCategory(list, perCatLimit = 10, papersMap = null) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const sorted = list
        .filter(h => h && h.key)
        .toSorted((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    const counts = {};
    const out = [];
    for (const h of sorted) {
        if (seen.has(h.key)) continue;
        seen.add(h.key);
        const bucket = getHistoryBucket(h, papersMap);
        counts[bucket] = (counts[bucket] || 0) + 1;
        if (counts[bucket] <= perCatLimit) {
            out.push(h);
        }
    }
    return out;
}

function autoClassifyQuestion(q) {
    if (!q || typeof q !== 'object') return q;
    const domain = q.domain || 'xingce';
    if (domain !== 'xingce') return q;

    const mod = String(q.module || '').trim();
    const stem = String(q.stem || q.name || '');
    const analysis = String(q.analysis || q.answerExplanation || '');
    const txt = stem + '\n' + analysis;
    const opts = Array.isArray(q.options) ? q.options : [];
    const stemImgs = Array.isArray(q.stemImages) ? q.stemImages : [];
    const hasMat = !!(q.material || q.materialId);

    const noisyTagRe = /^(?:20\d{2}\s*(?:国考|浙江|福建|省考|联考|行政执法|副省|地市).*|(?:浙江|国考|福建)行测.*)$/;
    const cleanTags = (Array.isArray(q.tags) ? q.tags : [])
        .map(t => String(t || '').trim())
        .filter(t => t && !noisyTagRe.test(t));

    let curSub = String(q.subModule || '').trim();
    const inferredTags = [];

    if (mod === '政治理论') {
        curSub = '';
        if (/马克思|唯物|辩证|矛盾|量变|质变|实践|真理|生产力|生产关系|经济基础|上层建筑|哲学/.test(txt)) inferredTags.push('马原哲学');
        if (/二十大|二十届|全会|习近平|新思想|中国式现代化|高质量发展|新质生产力|两个确立/.test(txt)) inferredTags.push('新思想');
        if (/从严治党|党建|党性|党内法规|民主集中制|政绩观|基层党组织|群众路线/.test(txt)) inferredTags.push('党史党建');
        if (/法治|依法治国|以德治国|平安中国|基层治理|国家安全|应急管理|多党合作|政协/.test(txt)) inferredTags.push('法治与治理');
        if (/财政|货币|经济|产业|十五五|就业|科技强国|基础研究|绿色|双碳|美丽中国|对外开放/.test(txt)) inferredTags.push('经济与科技政策');
        if (inferredTags.length === 0) inferredTags.push('政治理论');
    } else if (mod === '常识判断') {
        if (!curSub) {
            if (/《[^》]*(?:法|法典|条例|规定|办法|诉讼)》|宪法|民法典|刑法|行政处罚|行政许可|行政复议|行政诉讼|著作权|专利|商标|劳动合同|犯罪|违法/.test(txt)) {
                curSub = '法律常识'; inferredTags.push('法律常识');
            } else if (/GDP|CPI|PPI|通货膨胀|货币政策|财政政策|利率|汇率|关税|顺差|逆差|贸易|股票|债券|社保|医保|公积金|养老保险|民营经济/.test(txt)) {
                curSub = '经济与管理'; inferredTags.push('经济常识');
            } else if (/赤道|经度|纬度|节气|气候|季风|洋流|高原|盆地|平原|山脉|河流|湖泊|地震|火山|板块|土壤|植被|太阳|月球|行星|恒星|潮汐/.test(txt)) {
                curSub = '地理国情与天文'; inferredTags.push('地理国情');
            } else if (/朝代|先秦|秦|汉|唐|宋|元|明|清|民国|近代|古籍|诗经|唐诗|宋词|典故|成语|书法|绘画|乐器|戏曲|非遗|建筑|园林|石窟|文物|孔子|老子|庄子|孙中山|红军|抗战/.test(txt)) {
                curSub = '人文历史'; inferredTags.push('历史人文');
            } else {
                curSub = '科技与生活'; inferredTags.push('科技与生活');
            }
        }
    } else if (mod === '言语理解与表达') {
        if (hasMat) inferredTags.push('篇章阅读');
        const avgOptLen = opts.reduce((acc, o) => acc + String(o.text || o.content || '').trim().length, 0) / Math.max(1, opts.length);
        if (/重新排列|语序正确|排序正确/.test(stem)) {
            if (!curSub) curSub = '语句排序';
            inferredTags.push('语句排序');
        } else if (/(?:依次)?填入[画划]横线部分|填入文中[画划]横线/.test(stem)) {
            if (avgOptLen <= 11 && !opts.some(o => /[，。]/.test(String(o.text || '')))) {
                if (!curSub) curSub = '词语填空';
                inferredTags.push('实词成语辨析');
            } else {
                inferredTags.push('语句填空');
            }
        } else if (/接下来最(?:可能|不可能)|下文最可能/.test(stem)) {
            inferredTags.push('接语选择');
        } else if (/意在说明|主要说明|主要介绍|主要强调|核心思想|主旨|概括|标题|中心意思|主要解释/.test(stem)) {
            if (!curSub) curSub = '中心理解';
            inferredTags.push(/标题/.test(stem) ? '标题填入' : '中心理解');
        } else if (/相符|不相符|说法正确|说法错误|不符合这段文字|可以推出|没有提及|未提及|文中提到|印证/.test(stem)) {
            inferredTags.push('细节理解');
        } else if (!curSub) {
            curSub = '中心理解';
            inferredTags.push('片段阅读');
        }
    } else if (mod === '判断推理') {
        if (!curSub) {
            if (/根据上述定义|属于上述定义|符合上述定义|不符合上述定义/.test(stem)) {
                curSub = '定义判断'; inferredTags.push('定义判断');
            } else if (stemImgs.length > 0 || /填入问号处|呈现一定的规律性|六个图形分为两类|外表面展开图|多面体|三视图|截面|拼合而成|纸盒/.test(stem)) {
                if (/正方体|纸盒|展开图|多面体|立体|三视图|左视图|主视图|俯视图|截面|魔方|拼合/.test(txt)) {
                    curSub = '空间图推'; inferredTags.push('空间重构');
                } else {
                    curSub = '平面图推'; inferredTags.push('平面图推');
                }
            } else if ((/对于\s*[（(]\s*[）)]\s*相当于|[:：].*[:：]/.test(stem) && stem.length <= 65) || (stem.length <= 35 && /[:：]/.test(stem))) {
                curSub = '类比推理'; inferredTags.push('类比推理');
            } else {
                curSub = '逻辑判断';
                if (/削弱|质疑|反驳/.test(stem)) inferredTags.push('论证削弱');
                else if (/支持|加强/.test(stem)) inferredTags.push('论证加强');
                else if (/前提|假设/.test(stem)) inferredTags.push('前提假设');
                else if (/如果.*那么|只有.*才|除非.*否则|不能推出/.test(txt)) inferredTags.push('翻译推理');
                else inferredTags.push('逻辑判断');
            }
        }
    } else if (mod === '数量关系') {
        if (!curSub) {
            if (/填入括号|缺失的数字|数列/.test(stem)) { curSub = '数字推理'; inferredTags.push('数字推理'); }
            else if (/牛吃草|抽水机|检票口/.test(txt)) { curSub = '牛吃草问题'; inferredTags.push('牛吃草'); }
            else if (/工程队|施工|完工|合作.*天|单独完成|效率|工作量/.test(stem)) { curSub = '工程问题'; inferredTags.push('工程问题'); }
            else if (/速度|匀速|加速|追上|相遇|相向|同向|出发|往返|航行|钟表|时针|分针/.test(stem)) { curSub = '行程问题'; inferredTags.push('行程问题'); }
            else if (/定价|售价|成本|利润|打.*折|降价|涨价|促销|折扣|盈利|亏损|补贴|报酬/.test(stem)) { curSub = '经济利润'; inferredTags.push('经济利润'); }
            else if (/概率|多少种.*(?:可能|方法|方案|选法|排法)|随机抽取|随机选择|选派|排列/.test(stem)) { curSub = '排列组合与概率'; inferredTags.push(/概率/.test(stem) ? '概率问题' : '排列组合'); }
            else if (/三角形|正方形|长方形|矩形|圆形|圆柱|圆锥|球体|正方体|长方体|梯形|菱形|面积|体积|周长|边长|半径|直径|对角线/.test(stem)) { curSub = '几何问题'; inferredTags.push('几何问题'); }
            else if (/至少.*(?:才能保证|需要|多少)|至多|最大(?:值|利润|面积)|最小(?:值|可能)|最多.*多少|最少.*多少/.test(stem)) { curSub = '最值与构造'; inferredTags.push('最值问题'); }
            else if (/浓度|溶液|年龄|岁|星期|周[一二三四五六日]|容斥|三集合|两集合|周期/.test(stem)) { curSub = '周期日期与其他'; inferredTags.push('周期日期与其他'); }
            else { curSub = '和差倍比与方程'; inferredTags.push('和差倍比'); }
        }
    } else if (mod === '资料分析') {
        if (!curSub) {
            if (/能够从上述资料中推出|不能从上述资料中推出|下列说法正确|下列说法错误|无法从上述资料中推出/.test(stem)) { curSub = '综合分析'; inferredTags.push('综合判断'); }
            else if (/占.*比重|比重.*(?:上升|下降|变化)|饼图|占比/.test(stem)) { curSub = '比重问题'; inferredTags.push('比重问题'); }
            else if (/平均每|场均|月均|日均|均价|人均|多少倍/.test(stem)) { curSub = '平均数与倍数'; inferredTags.push(/倍/.test(stem) ? '倍数计算' : '平均数'); }
            else if (/同比增[长加]了?多少|环比增量|同比增量|增量最大|增量最小|增加了\s*[（(]|减少了\s*[（(]/.test(stem)) { curSub = '增长量'; inferredTags.push('一般增长量'); }
            else if (/增速最快|增速最慢|增长率|同比增速|环比增速|增速比|增幅/.test(stem)) { curSub = '增长率'; inferredTags.push('一般增长率'); }
            else if (/从小到大|从大到小|最高的是|最低的是|最大的是|最小的是|差值最小|有几个|变化趋势|柱状图|折线图|之和|总和/.test(stem)) { curSub = '简单计算'; inferredTags.push('简单计算与比较'); }
            else { curSub = '现期与基期'; inferredTags.push('现期与基期'); }
        }
    }

    const mergedTags = [...cleanTags];
    inferredTags.forEach(t => { if (t && !mergedTags.includes(t)) mergedTags.push(t); });
    q.subModule = curSub;
    q.tags = mergedTags.slice(0, 3);
    return q;
}

window.GKTStore = {
    STORAGE_KEY_PAPERS,
    STORAGE_KEY_DATA,
    STORAGE_KEY_WRONGS,
    STORAGE_KEY_SYNC_KEY,
    STORAGE_KEY_KB_MASTERED,
    STORAGE_KEY_LOCAL_ONLY,
    STORAGE_KEY_LOCAL_AI_CONFIG,
    DEFAULT_SYNC_KEY,
    DEFAULT_AI_PAPER_PROMPT,
    DEFAULT_AI_WRONG_DIAG_PROMPT,
    DEFAULT_AI_LESSON_DIGEST_PROMPT,
    DEFAULT_CHAPTER_SKILL_PROMPT,
    DEFAULT_MASTER_SKILL_PROMPT,
    AI_PROVIDER_PRESETS,
    DOMAIN_META,

    getSyncKey,
    isLocalOnlyMode,
    setLocalOnlyMode,
    getOrgIcon,
    inferPaperExamKind,
    autoClassifyQuestion,
    getHistorySourceBadge,
    getHistoryBucket,
    trimPracticeHistoryPerCategory,
    getQuestionPatchKey,
    applyQuestionPatch,
    getNormalizedAnswersList,
    getTaxonomyModulesFrom,
    getMergedTeachersFrom,

    getAiPaperPrompt() {
        const snap = this.readUserDataSnapshot();
        const custom = snap.profilePrefs && snap.profilePrefs.aiPaperPrompt;
        return (custom && String(custom).trim()) ? String(custom).trim() : DEFAULT_AI_PAPER_PROMPT;
    },

    getAiWrongDiagPrompt() {
        const snap = this.readUserDataSnapshot();
        const custom = snap.profilePrefs && snap.profilePrefs.aiWrongDiagPrompt;
        return (custom && String(custom).trim()) ? String(custom).trim() : DEFAULT_AI_WRONG_DIAG_PROMPT;
    },

    getAiLessonDigestPrompt() {
        const snap = this.readUserDataSnapshot();
        const custom = snap.profilePrefs && snap.profilePrefs.aiLessonDigestPrompt;
        return (custom && String(custom).trim()) ? String(custom).trim() : DEFAULT_AI_LESSON_DIGEST_PROMPT;
    },

    getChapterSkillPrompt() {
        const snap = this.readUserDataSnapshot();
        const custom = snap.profilePrefs && snap.profilePrefs.chapterSkillPrompt;
        return (custom && String(custom).trim()) ? String(custom).trim() : DEFAULT_CHAPTER_SKILL_PROMPT;
    },

    getMasterSkillPrompt() {
        const snap = this.readUserDataSnapshot();
        const custom = snap.profilePrefs && snap.profilePrefs.masterSkillPrompt;
        return (custom && String(custom).trim()) ? String(custom).trim() : DEFAULT_MASTER_SKILL_PROMPT;
    },

    // =========================================================================
    // 每日活跃记录（驱动个人中心 16 周热力图）+ 历史 answerTimestamps 自动回填
    // =========================================================================
    formatLocalDateKey(input = new Date()) {
        const d = (input instanceof Date) ? input : new Date(input);
        if (isNaN(d.getTime())) return '';
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    },

    ensureDailyActivityInitialized() {
        const snap = this.readUserDataSnapshot();
        const existing = snap.dailyActivity;
        if (existing && typeof existing === 'object' && Object.keys(existing).length > 0) {
            return existing;
        }
        // 首次初始化：扫描历史 answerTimestamps 与 questionNotes 回填热力图
        const backfilled = {};
        const touch = (dateKey) => {
            if (!dateKey) return null;
            if (!backfilled[dateKey]) backfilled[dateKey] = { answered: 0, correct: 0, notes: 0, lessons: 0 };
            return backfilled[dateKey];
        };

        const tsMap = snap.answerTimestamps || {};
        const uaMap = snap.userAnswers || {};
        const wrongs = this.readWrongsSnapshot();
        const wrongLookup = new Set();
        Object.values(wrongs || {}).forEach(w => {
            if (w && w.paperId && w.serialNumber !== undefined) {
                wrongLookup.add(`${w.paperId}_${w.serialNumber}`);
            }
        });

        for (const pid in tsMap) {
            if (pid === 'paper_card_draw' || pid === 'paper_filtered_view' || pid === 'paper_flagged_view') continue;
            const pTs = tsMap[pid] || {};
            for (const s in pTs) {
                const rawTs = pTs[s];
                if (!rawTs) continue;
                const dKey = this.formatLocalDateKey(rawTs);
                const bucket = touch(dKey);
                if (!bucket) continue;
                const ans = uaMap[pid] && uaMap[pid][s];
                if (Array.isArray(ans) && ans.length > 0) {
                    bucket.answered += 1;
                    if (!wrongLookup.has(`${pid}_${s}`)) {
                        bucket.correct += 1;
                    }
                } else {
                    bucket.answered += 1;
                }
            }
        }

        const qnMap = snap.questionNotes || {};
        for (const pid in qnMap) {
            const pNotes = qnMap[pid] || {};
            for (const s in pNotes) {
                const obj = pNotes[s];
                if (!obj) continue;
                const hasContent = (Array.isArray(obj.tags) && obj.tags.length > 0) || String(obj.note || '').trim();
                if (!hasContent) continue;
                const dKey = this.formatLocalDateKey(obj.updatedAt || (tsMap[pid] && tsMap[pid][s]) || Date.now());
                const bucket = touch(dKey);
                if (bucket) bucket.notes += 1;
            }
        }

        if (Object.keys(backfilled).length > 0) {
            this.mergeAndSaveUserData({ dailyActivity: backfilled });
        }
        return backfilled;
    },

    recordDailyActivity(typeOrDeltas, delta = 1, dateOverride = null) {
        try {
            const dailyActivity = { ...(this.ensureDailyActivityInitialized() || {}) };
            const dateKey = dateOverride ? this.formatLocalDateKey(dateOverride) : this.formatLocalDateKey(new Date());
            if (!dateKey) return dailyActivity;
            const cur = {
                answered: 0,
                correct: 0,
                notes: 0,
                lessons: 0,
                ...(dailyActivity[dateKey] || {})
            };

            if (typeOrDeltas && typeof typeOrDeltas === 'object') {
                ['answered', 'correct', 'notes', 'lessons'].forEach(k => {
                    if (typeof typeOrDeltas[k] === 'number' && !isNaN(typeOrDeltas[k])) {
                        cur[k] = Math.max(0, (cur[k] || 0) + typeOrDeltas[k]);
                    }
                });
            } else if (['answered', 'correct', 'notes', 'lessons'].includes(typeOrDeltas)) {
                cur[typeOrDeltas] = Math.max(0, (cur[typeOrDeltas] || 0) + (Number(delta) || 0));
            }
            dailyActivity[dateKey] = cur;
            this.mergeAndSaveUserData({ dailyActivity });
            return dailyActivity;
        } catch (e) {
            console.warn('recordDailyActivity failed:', e);
            return {};
        }
    },

    // =========================================================================
    // 学习中心（studyHub）：名师网盘课表 + 课堂笔记 + 独家方法卡 + 两级总 Skill
    // =========================================================================
    readStudyHub() {
        const snap = this.readUserDataSnapshot();
        const raw = (snap.studyHub && typeof snap.studyHub === 'object') ? snap.studyHub : {};
        return {
            coursesByTeacher: (raw.coursesByTeacher && typeof raw.coursesByTeacher === 'object') ? raw.coursesByTeacher : {},
            methodCardsByTeacher: (raw.methodCardsByTeacher && typeof raw.methodCardsByTeacher === 'object') ? raw.methodCardsByTeacher : {},
            masterSkillByTeacher: (raw.masterSkillByTeacher && typeof raw.masterSkillByTeacher === 'object') ? raw.masterSkillByTeacher : {}
        };
    },

    saveStudyHub(studyHub, syncToCloud = true) {
        const normalized = {
            coursesByTeacher: (studyHub && studyHub.coursesByTeacher) || {},
            methodCardsByTeacher: (studyHub && studyHub.methodCardsByTeacher) || {},
            masterSkillByTeacher: (studyHub && studyHub.masterSkillByTeacher) || {}
        };
        this.mergeAndSaveUserData({ studyHub: normalized });
        if (syncToCloud) {
            this.pushCloudProgress({ studyHub: normalized }).catch(() => {});
        }
        return normalized;
    },

    getTeacherMethodCards(teacherId) {
        if (!teacherId) return [];
        const hub = this.readStudyHub();
        const list = hub.methodCardsByTeacher[teacherId];
        return Array.isArray(list) ? list : [];
    },

    getTeacherMasterSkill(teacherId) {
        if (!teacherId) return null;
        const hub = this.readStudyHub();
        const entry = hub.masterSkillByTeacher[teacherId];
        if (!entry || !String(entry.content || '').trim()) return null;
        return {
            content: String(entry.content || '').trim(),
            updatedAt: Number(entry.updatedAt) || 0,
            chapterCount: Number(entry.chapterCount) || 0
        };
    },

    saveTeacherMasterSkill(teacherId, content, chapterCount = 0, syncToCloud = true) {
        if (!teacherId) return null;
        const hub = this.readStudyHub();
        const clean = String(content || '').trim();
        if (clean) {
            hub.masterSkillByTeacher[teacherId] = {
                content: clean,
                updatedAt: Date.now(),
                chapterCount: Number(chapterCount) || 0
            };
        } else {
            delete hub.masterSkillByTeacher[teacherId];
        }
        this.saveStudyHub(hub, syncToCloud);
        return hub.masterSkillByTeacher[teacherId] || null;
    },

    // 通用 AI JSON 容错清洗与解析器（优先复用 GKTUI.extractJsonFromAiText）
    cleanAndParseAiJson(rawText) {
        if (typeof window !== 'undefined' && window.GKTUI && typeof window.GKTUI.extractJsonFromAiText === 'function') {
            return window.GKTUI.extractJsonFromAiText(rawText);
        }
        let txt = String(rawText || '').trim();
        if (!txt) throw new Error('输入内容为空');
        txt = txt.replace(/^```(?:json|JSON)?\s*/i, '').replace(/\s*```$/i, '').trim();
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
        txt = txt.replace(/,\s*([}\]])/g, '$1');
        return JSON.parse(txt);
    },

    // 本地 BYO-API 直连调用（OpenAI 兼容格式；仅从本地隔离存储读取 Key，绝不上传）
    hasLocalAiConfig() {
        const cfg = this.readLocalAiConfig();
        return Boolean(cfg.enabled && cfg.baseUrl && cfg.apiKey && cfg.modelName);
    },

    // 带超时与外部 AbortSignal 的统一 fetch 包装器
    async fetchWithTimeout(url, options = {}, timeoutMs = 15000, externalSignal = null) {
        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            try { controller.abort(); } catch (e) {}
        }, Math.max(1000, Number(timeoutMs) || 15000));

        const onExternalAbort = () => {
            try { controller.abort(); } catch (e) {}
        };
        if (externalSignal) {
            if (externalSignal.aborted) {
                clearTimeout(timer);
                const err = new Error('已手动停止请求');
                err.name = 'AbortError';
                throw err;
            }
            externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }

        try {
            return await fetch(url, { ...options, signal: controller.signal });
        } catch (err) {
            if (err && err.name === 'AbortError') {
                const wrapped = new Error(timedOut ? `请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络或接口响应` : '已手动停止生成');
                wrapped.name = timedOut ? 'TimeoutError' : 'AbortError';
                throw wrapped;
            }
            throw err;
        } finally {
            clearTimeout(timer);
            if (externalSignal) {
                try { externalSignal.removeEventListener('abort', onExternalAbort); } catch (e) {}
            }
        }
    },

    async fetchLocalAiModels({ baseUrl = '', apiKey = '', signal = null, timeoutMs = 15000 } = {}) {
        const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
        const cleanKey = String(apiKey || '').trim();
        if (!cleanBase || !cleanKey) {
            throw new Error('请先填写 Base URL 和 API Key');
        }
        const endpoint = /\/models$/i.test(cleanBase) ? cleanBase : `${cleanBase}/models`;
        const res = await this.fetchWithTimeout(endpoint, {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${cleanKey}`
            }
        }, timeoutMs, signal);
        if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            throw new Error(`拉取模型列表失败 (HTTP ${res.status})${errTxt ? '：' + errTxt.slice(0, 120) : ''}`);
        }
        const json = await res.json();
        const rawList = Array.isArray(json && json.data)
            ? json.data
            : (Array.isArray(json && json.models) ? json.models : []);
        const ids = rawList
            .map(item => {
                if (typeof item === 'string') return item;
                const rawId = item && (item.id || item.name || '');
                return String(rawId).replace(/^models\//i, '').trim();
            })
            .filter(Boolean);
        return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
    },

    async callLocalAiChat(messages = [], { temperature = 0.4, maxTokens = 4096, signal = null, timeoutMs = 60000 } = {}) {
        const cfg = this.readLocalAiConfig();
        if (!cfg.enabled) {
            throw new Error('本地 AI 开关当前已关闭（可在「个人中心 → 偏好与 AI」随时重新开启）');
        }
        if (!cfg.baseUrl || !cfg.apiKey || !cfg.modelName) {
            throw new Error('尚未配置本地 API（请前往「个人中心 → 偏好与 AI」填写 Base URL / API Key / Model Name）');
        }
        let endpoint = cfg.baseUrl.replace(/\/+$/, '');
        if (!/\/chat\/completions$/i.test(endpoint)) {
            endpoint += '/chat/completions';
        }
        const res = await this.fetchWithTimeout(endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${cfg.apiKey}`
            },
            body: JSON.stringify({
                model: cfg.modelName,
                messages,
                temperature,
                max_tokens: maxTokens
            })
        }, timeoutMs, signal);
        if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            throw new Error(`API 请求失败 (HTTP ${res.status})${errTxt ? '：' + errTxt.slice(0, 160) : ''}`);
        }
        const data = await res.json();
        const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        if (!content) throw new Error('API 返回内容为空，请检查模型名称与接口兼容性');
        return String(content);
    },

    // 纯原生 DOM 白名单 HTML 净化器（彻底封堵外部题目解析 / 题干中的 XSS 与非法协议）
    sanitizeSafeHtml(rawHtml) {
        if (!rawHtml) return '';
        const str = String(rawHtml);
        if (typeof DOMParser === 'undefined') {
            return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }
        const ALLOWED_TAGS = new Set([
            'p', 'div', 'br', 'strong', 'em', 'b', 'i', 'u', 'span', 'sub', 'sup',
            'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img',
            'blockquote', 'code', 'pre'
        ]);
        const FORBIDDEN_TAGS = new Set([
            'script', 'iframe', 'object', 'embed', 'style', 'link', 'form', 'input',
            'button', 'textarea', 'select', 'meta', 'base', 'svg', 'math', 'template'
        ]);
        const ALLOWED_ATTRS = {
            img: new Set(['src', 'alt', 'class', 'loading', 'referrerpolicy', 'data-lightbox-src']),
            td: new Set(['colspan', 'rowspan']),
            th: new Set(['colspan', 'rowspan']),
            table: new Set(['class']),
            span: new Set(['class']),
            div: new Set(['class']),
            p: new Set(['class'])
        };
        const SAFE_IMG_SRC_RE = /^(?:https?:\/\/|\/|images\/|\.\/|data:image\/(?:png|jpeg|jpg|gif|webp);base64,)/i;

        try {
            const doc = new DOMParser().parseFromString(str, 'text/html');
            const cleanNode = (node) => {
                if (node.nodeType === 3) return document.createTextNode(node.nodeValue || '');
                if (node.nodeType !== 1) return null;
                const tag = node.tagName.toLowerCase();
                if (FORBIDDEN_TAGS.has(tag)) return null;
                if (!ALLOWED_TAGS.has(tag)) {
                    const frag = document.createDocumentFragment();
                    Array.from(node.childNodes).forEach(ch => {
                        const c = cleanNode(ch);
                        if (c) frag.appendChild(c);
                    });
                    return frag;
                }
                const el = document.createElement(tag);
                const allowSet = ALLOWED_ATTRS[tag];
                if (allowSet) {
                    Array.from(node.attributes || []).forEach(attr => {
                        const name = attr.name.toLowerCase();
                        const val = String(attr.value || '').trim();
                        if (name.startsWith('on') || /^(?:javascript|vbscript):/i.test(val)) return;
                        if (!allowSet.has(name)) return;
                        if (tag === 'img' && (name === 'src' || name === 'data-lightbox-src')) {
                            if (!SAFE_IMG_SRC_RE.test(val)) return;
                        }
                        el.setAttribute(name, val);
                    });
                }
                if (tag === 'img') {
                    const srcVal = el.getAttribute('src') || '';
                    if (!SAFE_IMG_SRC_RE.test(srcVal)) return null;
                    el.setAttribute('referrerpolicy', 'no-referrer');
                    el.setAttribute('loading', 'lazy');
                    el.setAttribute('data-lightbox-src', srcVal);
                    if (!el.getAttribute('class')) el.setAttribute('class', 'q-pic zoomable-img');
                }
                Array.from(node.childNodes).forEach(ch => {
                    const c = cleanNode(ch);
                    if (c) el.appendChild(c);
                });
                return el;
            };
            const out = document.createElement('div');
            Array.from(doc.body.childNodes).forEach(ch => {
                const c = cleanNode(ch);
                if (c) out.appendChild(c);
            });
            return out.innerHTML;
        } catch (e) {
            return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }
    },

    // 严格隔离的本地 BYO-API 配置（仅读写 localStorage 专属 key，绝不入 userData 或 KV）
    readLocalAiConfig() {
        const cfg = this.readJsonStorage(STORAGE_KEY_LOCAL_AI_CONFIG, {});
        return {
            enabled: cfg.enabled !== false,
            baseUrl: String(cfg.baseUrl || ''),
            apiKey: String(cfg.apiKey || ''),
            modelName: String(cfg.modelName || '')
        };
    },

    saveLocalAiConfig({ enabled = true, baseUrl = '', apiKey = '', modelName = '' } = {}) {
        try {
            localStorage.setItem(STORAGE_KEY_LOCAL_AI_CONFIG, JSON.stringify({
                enabled: Boolean(enabled),
                baseUrl: String(baseUrl || '').trim(),
                apiKey: String(apiKey || '').trim(),
                modelName: String(modelName || '').trim()
            }));
        } catch (e) {}
    },

    readJsonStorage(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            if (!raw) return fallback;
            const parsed = JSON.parse(raw);
            return (parsed !== null && parsed !== undefined) ? parsed : fallback;
        } catch (e) {
            return fallback;
        }
    },

    // Schema v2 静默迁移：非破坏性补齐缺失字段，绝不覆盖已有数据，并剥离非法 Key
    migrateUserDataIfNeeded(raw) {
        const src = (raw && typeof raw === 'object') ? { ...raw } : {};
        const rawStudy = (src.studyHub && typeof src.studyHub === 'object') ? src.studyHub : {};
        const rawRadar = (src.radar && typeof src.radar === 'object') ? src.radar : {};
        const migrated = {
            ...src,
            schemaVersion: USER_DATA_SCHEMA_VERSION,
            userAnswers: (src.userAnswers && typeof src.userAnswers === 'object') ? src.userAnswers : {},
            answerTimestamps: (src.answerTimestamps && typeof src.answerTimestamps === 'object') ? src.answerTimestamps : {},
            paperResetAt: (src.paperResetAt && typeof src.paperResetAt === 'object') ? src.paperResetAt : {},
            multiSubmitted: (src.multiSubmitted && typeof src.multiSubmitted === 'object') ? src.multiSubmitted : {},
            examSubmitted: (src.examSubmitted && typeof src.examSubmitted === 'object') ? src.examSubmitted : {},
            examRemainingTime: (src.examRemainingTime && typeof src.examRemainingTime === 'object') ? src.examRemainingTime : {},
            flaggedQuestions: (src.flaggedQuestions && typeof src.flaggedQuestions === 'object') ? src.flaggedQuestions : {},
            questionTimeSpent: (src.questionTimeSpent && typeof src.questionTimeSpent === 'object') ? src.questionTimeSpent : {},
            questionNotes: (src.questionNotes && typeof src.questionNotes === 'object') ? src.questionNotes : {},
            customTeachers: Array.isArray(src.customTeachers) ? src.customTeachers : [],
            practiceHistory: Array.isArray(src.practiceHistory) ? trimPracticeHistoryPerCategory(src.practiceHistory, 10) : [],
            paperOverrides: (src.paperOverrides && typeof src.paperOverrides === 'object') ? src.paperOverrides : {},
            questionPatches: (src.questionPatches && typeof src.questionPatches === 'object') ? src.questionPatches : {},
            aiReviewReports: Array.isArray(src.aiReviewReports) ? src.aiReviewReports : [],
            studyPlans: Array.isArray(src.studyPlans) ? src.studyPlans : [],
            deletedPlanIds: (src.deletedPlanIds && typeof src.deletedPlanIds === 'object') ? src.deletedPlanIds : {},
            quantDrill: (src.quantDrill && typeof src.quantDrill === 'object') ? src.quantDrill : {},
            dailyActivity: (src.dailyActivity && typeof src.dailyActivity === 'object') ? src.dailyActivity : {},
            profileCard: (src.profileCard && typeof src.profileCard === 'object') ? src.profileCard : {},
            profileGoal: (src.profileGoal && typeof src.profileGoal === 'object') ? src.profileGoal : {},
            profilePrefs: (src.profilePrefs && typeof src.profilePrefs === 'object') ? src.profilePrefs : {},
            studyHub: {
                ...rawStudy,
                coursesByTeacher: (rawStudy.coursesByTeacher && typeof rawStudy.coursesByTeacher === 'object') ? rawStudy.coursesByTeacher : {},
                methodCardsByTeacher: (rawStudy.methodCardsByTeacher && typeof rawStudy.methodCardsByTeacher === 'object') ? rawStudy.methodCardsByTeacher : {},
                masterSkillByTeacher: (rawStudy.masterSkillByTeacher && typeof rawStudy.masterSkillByTeacher === 'object') ? rawStudy.masterSkillByTeacher : {}
            },
            radar: {
                ...rawRadar,
                creators: Array.isArray(rawRadar.creators) ? rawRadar.creators : [],
                items: Array.isArray(rawRadar.items) ? rawRadar.items : [],
                deletedCreatorIds: (rawRadar.deletedCreatorIds && typeof rawRadar.deletedCreatorIds === 'object') ? rawRadar.deletedCreatorIds : {},
                deletedItemIds: (rawRadar.deletedItemIds && typeof rawRadar.deletedItemIds === 'object') ? rawRadar.deletedItemIds : {},
                companionUrl: String(rawRadar.companionUrl || 'http://127.0.0.1:8787')
            }
        };
        delete migrated.localAiConfig;
        delete migrated.apiKey;
        return migrated;
    },

    readUserDataSnapshot() {
        const d = this.readJsonStorage(STORAGE_KEY_DATA, {});
        return this.migrateUserDataIfNeeded(d);
    },

    // =========================================================================
    // 自定义试卷 IndexedDB 存储层（gongkaotong_papers_db / customPapers）
    // 维护内存镜像缓存保证同步读取零破坏；首次启动静默无损迁移 localStorage 旧数据
    // =========================================================================
    _PAPERS_IDB_NAME: 'gongkaotong_papers_db',
    _PAPERS_IDB_STORE: 'customPapers',
    _customPapersCache: null,
    _customPapersInitPromise: null,
    _papersChannel: null,
    _idbUnavailable: false,

    _openPapersIdb() {
        return new Promise((resolve, reject) => {
            if (typeof indexedDB === 'undefined') {
                reject(new Error('IndexedDB 不可用'));
                return;
            }
            const req = indexedDB.open(this._PAPERS_IDB_NAME, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(this._PAPERS_IDB_STORE)) {
                    db.createObjectStore(this._PAPERS_IDB_STORE, { keyPath: 'id' });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error || new Error('打开 customPapers IndexedDB 失败'));
        });
    },

    async _readAllPapersFromIdb() {
        const db = await this._openPapersIdb();
        try {
            const list = await new Promise((resolve, reject) => {
                const tx = db.transaction(this._PAPERS_IDB_STORE, 'readonly');
                const req = tx.objectStore(this._PAPERS_IDB_STORE).getAll();
                req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
                req.onerror = () => reject(req.error);
            });
            const map = {};
            list.forEach(p => { if (p && p.id) map[p.id] = p; });
            return map;
        } finally {
            db.close();
        }
    },

    async _writeAllPapersToIdb(papersMap) {
        const db = await this._openPapersIdb();
        try {
            await new Promise((resolve, reject) => {
                const tx = db.transaction(this._PAPERS_IDB_STORE, 'readwrite');
                const store = tx.objectStore(this._PAPERS_IDB_STORE);
                store.clear();
                for (const pid in (papersMap || {})) {
                    const p = papersMap[pid];
                    if (p && typeof p === 'object') {
                        store.put({ ...p, id: p.id || pid });
                    }
                }
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error || new Error('写入 IndexedDB 失败'));
            });
        } finally {
            db.close();
        }
    },

    _ensurePapersBroadcastChannel() {
        if (this._papersChannel || typeof BroadcastChannel === 'undefined') return;
        try {
            this._papersChannel = new BroadcastChannel('gongkaotong_papers_sync');
            this._papersChannel.onmessage = async (ev) => {
                if (ev && ev.data && ev.data.type === 'updated') {
                    try {
                        this._customPapersCache = await this._readAllPapersFromIdb();
                        window.dispatchEvent(new CustomEvent('gkt-custom-papers-updated'));
                    } catch (e) {}
                }
            };
        } catch (e) {}
    },

    _readLegacyLocalStoragePapers() {
        const raw = this.readJsonStorage(STORAGE_KEY_PAPERS, null);
        if (!raw || typeof raw !== 'object' || raw.migratedToIdb === true) return {};
        const out = {};
        for (const k in raw) {
            const v = raw[k];
            if (v && typeof v === 'object' && (v.id || Array.isArray(v.questions))) {
                out[v.id || k] = { ...v, id: v.id || k };
            }
        }
        return out;
    },

    // 幂等启动预热 + 静默无损迁移（先写盘并校验 IndexedDB 成功，再释放 localStorage 空间）
    async initCustomPapersStorage() {
        if (this._customPapersInitPromise) return this._customPapersInitPromise;
        this._customPapersInitPromise = (async () => {
            this._ensurePapersBroadcastChannel();
            const legacyMap = this._readLegacyLocalStoragePapers();
            const hasLegacy = Object.keys(legacyMap).length > 0;
            try {
                const idbMap = await this._readAllPapersFromIdb();
                if (hasLegacy) {
                    const merged = { ...legacyMap, ...idbMap };
                    await this._writeAllPapersToIdb(merged);
                    // 校验写入成功后再清理 localStorage 中的大体积旧数据
                    const verified = await this._readAllPapersFromIdb();
                    if (Object.keys(verified).length >= Object.keys(legacyMap).length) {
                        this._customPapersCache = verified;
                        try {
                            localStorage.setItem(STORAGE_KEY_PAPERS, JSON.stringify({
                                migratedToIdb: true,
                                count: Object.keys(verified).length,
                                migratedAt: Date.now()
                            }));
                        } catch (e) {}
                    } else {
                        this._customPapersCache = merged;
                    }
                } else {
                    this._customPapersCache = idbMap;
                }
                return this._customPapersCache;
            } catch (e) {
                console.warn('IndexedDB 不可用，自定义试卷降级使用 localStorage:', e);
                this._idbUnavailable = true;
                this._customPapersCache = legacyMap;
                return this._customPapersCache;
            }
        })();
        return this._customPapersInitPromise;
    },

    readCustomPapersSnapshot() {
        if (this._customPapersCache !== null) {
            return this._customPapersCache;
        }
        return this._readLegacyLocalStoragePapers();
    },

    async saveCustomPapersAsync(customPapersObj) {
        const cleanMap = {};
        for (const pid in (customPapersObj || {})) {
            const p = customPapersObj[pid];
            if (p && typeof p === 'object') {
                cleanMap[p.id || pid] = { ...p, id: p.id || pid };
            }
        }
        this._customPapersCache = cleanMap;
        if (!this._idbUnavailable) {
            try {
                await this._writeAllPapersToIdb(cleanMap);
                try {
                    localStorage.setItem(STORAGE_KEY_PAPERS, JSON.stringify({
                        migratedToIdb: true,
                        count: Object.keys(cleanMap).length,
                        migratedAt: Date.now()
                    }));
                } catch (e) {}
                this._ensurePapersBroadcastChannel();
                if (this._papersChannel) {
                    try { this._papersChannel.postMessage({ type: 'updated', ts: Date.now() }); } catch (e) {}
                }
                return cleanMap;
            } catch (e) {
                console.error('GKTStore.saveCustomPapersAsync 写入 IndexedDB 失败:', e);
                throw e;
            }
        }
        try {
            localStorage.setItem(STORAGE_KEY_PAPERS, JSON.stringify(cleanMap));
        } catch (e) {
            console.error('GKTStore.saveCustomPapers 降级写入失败:', e);
            throw e;
        }
        return cleanMap;
    },

    saveCustomPapers(customPapersObj) {
        this.saveCustomPapersAsync(customPapersObj).catch(err => {
            console.error('GKTStore.saveCustomPapers 异步落盘失败:', err);
        });
    },

    readWrongsSnapshot() {
        const w = this.readJsonStorage(STORAGE_KEY_WRONGS, {});
        return (w && typeof w === 'object') ? w : {};
    },

    _mergeByIdList(baseArr, incomingArr) {
        const map = {};
        (Array.isArray(baseArr) ? baseArr : []).forEach(it => {
            if (it && it.id) map[it.id] = it;
        });
        (Array.isArray(incomingArr) ? incomingArr : []).forEach(it => {
            if (!it || !it.id) return;
            const prev = map[it.id];
            if (!prev || (Number(it.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
                map[it.id] = prev ? { ...prev, ...it } : it;
            }
        });
        return Object.values(map);
    },

    // 统一安全合并写盘出口（支持传入对象或 updater(latest) 函数，防止多标签页互盖）
    saveUserDataPatch(partialOrUpdater) {
        const latest = this.readUserDataSnapshot();
        const patch = (typeof partialOrUpdater === 'function')
            ? (partialOrUpdater(latest) || {})
            : (partialOrUpdater || {});
        const merged = { ...latest };
        if (patch && typeof patch === 'object') {
            for (const key in patch) {
                if (patch[key] === undefined) continue;
                if (key === 'deletedTeacherIds' && patch.deletedTeacherIds && typeof patch.deletedTeacherIds === 'object') {
                    merged.deletedTeacherIds = { ...(latest.deletedTeacherIds || {}), ...patch.deletedTeacherIds };
                } else if (key === 'customTeachers' && Array.isArray(patch.customTeachers)) {
                    merged.customTeachers = this._mergeByIdList(latest.customTeachers, patch.customTeachers);
                } else {
                    merged[key] = patch[key];
                }
            }
        }
        // 应用机构/名师删除墓碑，防止被删除的档案在合并时复活
        if (merged.deletedTeacherIds && Array.isArray(merged.customTeachers)) {
            merged.customTeachers = merged.customTeachers.filter(t => {
                if (!t || !t.id) return false;
                const delAt = Number(merged.deletedTeacherIds[t.id]) || 0;
                return !(delAt > 0 && delAt >= (Number(t.updatedAt) || 0));
            });
        }
        const safe = this.migrateUserDataIfNeeded(merged);
        try {
            localStorage.setItem(STORAGE_KEY_DATA, JSON.stringify(safe));
        } catch (e) {
            console.error('GKTStore.saveUserDataPatch 写入失败:', e);
            throw e;
        }
        return safe;
    },

    // 向下兼容旧调用名
    mergeAndSaveUserData(partialUpdate) {
        return this.saveUserDataPatch(partialUpdate);
    },

    // 多标签页安全合并写入错题池（按 key 比较 updatedAt，保留墓碑）
    mergeWrongsIntoStorage(localWrongs) {
        const latest = this.readWrongsSnapshot();
        const merged = { ...latest };
        if (localWrongs && typeof localWrongs === 'object') {
            for (const k in localWrongs) {
                const lv = localWrongs[k];
                const rv = merged[k];
                if (!lv) continue;
                const lt = Number(lv.updatedAt || lv.deletedAt || lv.lastWrongTime) || 0;
                const rt = Number(rv && (rv.updatedAt || rv.deletedAt || rv.lastWrongTime)) || 0;
                if (!rv || lt >= rt) {
                    merged[k] = lv;
                }
            }
        }
        try {
            localStorage.setItem(STORAGE_KEY_WRONGS, JSON.stringify(merged));
        } catch (e) {
            console.error('GKTStore.mergeWrongsIntoStorage 写入失败:', e);
            throw e;
        }
        return merged;
    },

    // 全字段云同步双向合并器（完整覆盖 studyHub / dailyActivity / profile* / customTeachers / 刷题进度）
    mergeCloudProgress(localRaw, remoteRaw) {
        const local = this.migrateUserDataIfNeeded(localRaw || {});
        const remote = this.migrateUserDataIfNeeded(remoteRaw || {});
        const out = { ...local };
        let changed = false;

        // 1. studyHub 深度合并（masterSkillByTeacher / coursesByTeacher / methodCardsByTeacher / handoutsByTeacher）
        const nextStudy = {
            ...local.studyHub,
            coursesByTeacher: { ...(local.studyHub.coursesByTeacher || {}) },
            methodCardsByTeacher: { ...(local.studyHub.methodCardsByTeacher || {}) },
            masterSkillByTeacher: { ...(local.studyHub.masterSkillByTeacher || {}) }
        };
        const rMaster = (remote.studyHub && remote.studyHub.masterSkillByTeacher) || {};
        for (const tid in rMaster) {
            const rv = rMaster[tid];
            const lv = nextStudy.masterSkillByTeacher[tid];
            if (rv && String(rv.content || '').trim() && (!lv || (Number(rv.updatedAt) || 0) > (Number(lv.updatedAt) || 0))) {
                nextStudy.masterSkillByTeacher[tid] = rv;
                changed = true;
            }
        }
        ['coursesByTeacher', 'methodCardsByTeacher', 'handoutsByTeacher'].forEach(bucket => {
            const rMap = (remote.studyHub && remote.studyHub[bucket]) || {};
            if (!nextStudy[bucket] && Object.keys(rMap).length > 0) nextStudy[bucket] = {};
            for (const tid in rMap) {
                const mergedList = this._mergeByIdList(nextStudy[bucket][tid], rMap[tid]);
                if (JSON.stringify(mergedList) !== JSON.stringify(nextStudy[bucket][tid] || [])) {
                    nextStudy[bucket][tid] = mergedList;
                    changed = true;
                }
            }
        });
        out.studyHub = nextStudy;

        // 2. dailyActivity 按日期键取各项较大值（防止多端热力图互相抹平）
        const nextAct = { ...(local.dailyActivity || {}) };
        for (const dKey in (remote.dailyActivity || {})) {
            const rv = remote.dailyActivity[dKey];
            if (!rv || typeof rv !== 'object') continue;
            const lv = nextAct[dKey] || { answered: 0, correct: 0, notes: 0, lessons: 0 };
            const mergedDay = {
                answered: Math.max(Number(lv.answered) || 0, Number(rv.answered) || 0),
                correct: Math.max(Number(lv.correct) || 0, Number(rv.correct) || 0),
                notes: Math.max(Number(lv.notes) || 0, Number(rv.notes) || 0),
                lessons: Math.max(Number(lv.lessons) || 0, Number(rv.lessons) || 0)
            };
            if (mergedDay.answered !== lv.answered || mergedDay.correct !== lv.correct || mergedDay.notes !== lv.notes || mergedDay.lessons !== lv.lessons) {
                nextAct[dKey] = mergedDay;
                changed = true;
            }
        }
        out.dailyActivity = nextAct;

        // 3. profileCard / profileGoal / profilePrefs
        ['profileCard', 'profileGoal'].forEach(field => {
            const rv = remote[field];
            const lv = local[field];
            if (rv && Object.keys(rv).length > 0) {
                if (!lv || Object.keys(lv).length === 0 || (Number(rv.updatedAt) || 0) > (Number(lv.updatedAt) || 0)) {
                    out[field] = { ...(lv || {}), ...rv };
                    changed = true;
                }
            }
        });
        if (remote.profilePrefs && Object.keys(remote.profilePrefs).length > 0) {
            const nextPrefs = { ...(local.profilePrefs || {}) };
            for (const pk in remote.profilePrefs) {
                const rv = remote.profilePrefs[pk];
                if (pk === 'preferredTeachersByModule' && rv && typeof rv === 'object') {
                    const localMap = (nextPrefs.preferredTeachersByModule && typeof nextPrefs.preferredTeachersByModule === 'object')
                        ? { ...nextPrefs.preferredTeachersByModule } : {};
                    for (const mk in rv) {
                        if (rv[mk] && !localMap[mk]) {
                            localMap[mk] = rv[mk];
                            changed = true;
                        }
                    }
                    nextPrefs.preferredTeachersByModule = localMap;
                } else if (rv !== undefined && rv !== '' && (nextPrefs[pk] === undefined || nextPrefs[pk] === '')) {
                    nextPrefs[pk] = rv;
                    changed = true;
                }
            }
            out.profilePrefs = nextPrefs;
        }

        // 4. customTeachers / aiReviewReports 按 id 去重合并（支持 deletedTeacherIds 墓碑防复活）
        const nextDeletedTeachers = { ...(local.deletedTeacherIds || {}) };
        for (const tid in (remote.deletedTeacherIds || {})) {
            const rts = Number(remote.deletedTeacherIds[tid]) || 0;
            if (rts > (Number(nextDeletedTeachers[tid]) || 0)) {
                nextDeletedTeachers[tid] = rts;
                changed = true;
            }
        }
        out.deletedTeacherIds = nextDeletedTeachers;
        const mergedTeachers = this._mergeByIdList(local.customTeachers, remote.customTeachers).filter(t => {
            if (!t || !t.id) return false;
            const delAt = Number(nextDeletedTeachers[t.id]) || 0;
            return !(delAt > 0 && delAt >= (Number(t.updatedAt) || 0));
        });
        if (mergedTeachers.length !== (local.customTeachers || []).length) {
            out.customTeachers = mergedTeachers;
            changed = true;
        } else {
            out.customTeachers = mergedTeachers;
        }
        const mergedReports = this._mergeByIdList(local.aiReviewReports, remote.aiReviewReports)
            .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
        if (mergedReports.length !== (local.aiReviewReports || []).length) changed = true;
        out.aiReviewReports = mergedReports;

        // 4b. studyPlans 按 id 合并（带 deletedPlanIds 墓碑防删除复活）
        const nextDelPlans = { ...(local.deletedPlanIds || {}) };
        for (const pid in (remote.deletedPlanIds || {})) {
            const rts = Number(remote.deletedPlanIds[pid]) || 0;
            if (rts > (Number(nextDelPlans[pid]) || 0)) {
                nextDelPlans[pid] = rts;
                changed = true;
            }
        }
        out.deletedPlanIds = nextDelPlans;
        const mergedPlans = this._mergeByIdList(local.studyPlans, remote.studyPlans).filter(p => {
            if (!p || !p.id) return false;
            const delAt = Number(nextDelPlans[p.id]) || 0;
            return !(delAt > 0 && delAt >= (Number(p.updatedAt) || 0));
        }).sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));
        if (mergedPlans.length !== (local.studyPlans || []).length) changed = true;
        out.studyPlans = mergedPlans;

        // 4c. radar 博主雷达（creators / items 双向按 id 合并 + 墓碑防复活）
        const lRadar = local.radar || {};
        const rRadar = remote.radar || {};
        const nextDelCreators = { ...(lRadar.deletedCreatorIds || {}) };
        for (const cid in (rRadar.deletedCreatorIds || {})) {
            const rts = Number(rRadar.deletedCreatorIds[cid]) || 0;
            if (rts > (Number(nextDelCreators[cid]) || 0)) {
                nextDelCreators[cid] = rts;
                changed = true;
            }
        }
        const nextDelItems = { ...(lRadar.deletedItemIds || {}) };
        for (const iid in (rRadar.deletedItemIds || {})) {
            const rts = Number(rRadar.deletedItemIds[iid]) || 0;
            if (rts > (Number(nextDelItems[iid]) || 0)) {
                nextDelItems[iid] = rts;
                changed = true;
            }
        }
        const mergedCreators = this._mergeByIdList(lRadar.creators, rRadar.creators).filter(c => {
            if (!c || !c.id) return false;
            const delAt = Number(nextDelCreators[c.id]) || 0;
            return !(delAt > 0 && delAt >= (Number(c.updatedAt) || 0));
        });
        const mergedItems = this._mergeByIdList(lRadar.items, rRadar.items).filter(it => {
            if (!it || !it.id) return false;
            const delAt = Number(nextDelItems[it.id]) || 0;
            return !(delAt > 0 && delAt >= (Number(it.updatedAt) || 0));
        }).sort((a, b) => (Number(b.publishedAt || b.createdAt || 0) - Number(a.publishedAt || a.createdAt || 0)));
        if (mergedCreators.length !== (lRadar.creators || []).length || mergedItems.length !== (lRadar.items || []).length) {
            changed = true;
        }
        out.radar = {
            creators: mergedCreators,
            items: mergedItems,
            deletedCreatorIds: nextDelCreators,
            deletedItemIds: nextDelItems,
            companionUrl: lRadar.companionUrl || rRadar.companionUrl || 'http://127.0.0.1:8787'
        };

        // 5. practiceHistory 按 key 合并，每类（真题/模拟/专题/随机抽题/其他）各自保留最新 10 条
        const hMap = {};
        (local.practiceHistory || []).forEach(h => { if (h && h.key) hMap[h.key] = h; });
        (remote.practiceHistory || []).forEach(rh => {
            if (!rh || !rh.key) return;
            const lh = hMap[rh.key];
            if (!lh || (Number(rh.updatedAt) || 0) > (Number(lh.updatedAt) || 0)) {
                hMap[rh.key] = rh;
                changed = true;
            }
        });
        out.practiceHistory = trimPracticeHistoryPerCategory(Object.values(hMap), 10);

        // 6. paperOverrides & questionPatches & quantDrill 按 updatedAt 合并
        ['paperOverrides', 'questionPatches', 'quantDrill'].forEach(field => {
            const nextMap = { ...(local[field] || {}) };
            for (const k in (remote[field] || {})) {
                const rv = remote[field][k];
                const lv = nextMap[k];
                if (rv && (!lv || (Number(rv.updatedAt) || 0) > (Number(lv.updatedAt) || 0))) {
                    nextMap[k] = rv;
                    changed = true;
                }
            }
            out[field] = nextMap;
        });

        // 7. 试卷重置墓碑、作答记录、笔记、收藏、计时
        const nextReset = { ...(local.paperResetAt || {}) };
        for (const pid in (remote.paperResetAt || {})) {
            if ((Number(remote.paperResetAt[pid]) || 0) > (Number(nextReset[pid]) || 0)) {
                nextReset[pid] = remote.paperResetAt[pid];
                changed = true;
            }
        }
        out.paperResetAt = nextReset;

        const nextAns = { ...(local.userAnswers || {}) };
        const nextTs = { ...(local.answerTimestamps || {}) };
        for (const pid in (remote.userAnswers || {})) {
            const localReset = Number(nextReset[pid]) || 0;
            const remoteReset = Number((remote.paperResetAt || {})[pid]) || 0;
            if (localReset > remoteReset) continue;
            if (!nextAns[pid]) nextAns[pid] = {};
            if (!nextTs[pid]) nextTs[pid] = {};
            for (const s in remote.userAnswers[pid]) {
                const rTime = Number(((remote.answerTimestamps || {})[pid] || {})[s]) || 0;
                const lTime = Number(nextTs[pid][s]) || 0;
                if (rTime > lTime || (!nextAns[pid][s] && rTime >= localReset)) {
                    nextAns[pid][s] = remote.userAnswers[pid][s];
                    if (rTime) nextTs[pid][s] = rTime;
                    changed = true;
                }
            }
        }
        out.userAnswers = nextAns;
        out.answerTimestamps = nextTs;

        ['multiSubmitted', 'examSubmitted', 'flaggedQuestions', 'questionNotes', 'questionTimeSpent'].forEach(field => {
            const nextMap = { ...(local[field] || {}) };
            for (const pid in (remote[field] || {})) {
                if ((Number(nextReset[pid]) || 0) > (Number((remote.paperResetAt || {})[pid]) || 0)) continue;
                if (!nextMap[pid]) nextMap[pid] = {};
                for (const s in remote[field][pid]) {
                    if (nextMap[pid][s] === undefined) {
                        nextMap[pid][s] = remote[field][pid][s];
                        changed = true;
                    }
                }
            }
            out[field] = nextMap;
        });

        return { data: this.migrateUserDataIfNeeded(out), changed };
    },

    // 统一携带本地 syncKey 读取云端进度（支持 force=true 在个人中心手动强制拉取；默认遵循仅本地模式拦截，15s 超时）
    async fetchCloudProgress(overrideKey = null, { force = false, signal = null, timeoutMs = 15000 } = {}) {
        if (!force && isLocalOnlyMode()) {
            return { _localOnlyBlocked: true };
        }
        const syncKey = (overrideKey || getSyncKey()).trim() || DEFAULT_SYNC_KEY;
        const url = `/api/progress?syncKey=${encodeURIComponent(syncKey)}&t=${Date.now()}`;
        const res = await this.fetchWithTimeout(url, {
            cache: 'no-store',
            headers: { 'X-Sync-Key': syncKey }
        }, timeoutMs, signal);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
    },

    // 统一防覆盖云端上传：仅本地模式开启时自动拦截；绝不包含 STORAGE_KEY_LOCAL_AI_CONFIG；15s 超时
    async pushCloudProgress(partialPayload = {}, overrideKey = null, { force = false, signal = null, timeoutMs = 15000 } = {}) {
        if (!force && isLocalOnlyMode()) {
            return { _localOnlyBlocked: true };
        }
        const syncKey = (overrideKey || getSyncKey()).trim() || DEFAULT_SYNC_KEY;
        const latestData = this.readUserDataSnapshot();
        const latestWrongs = this.readWrongsSnapshot();
        const payload = {
            ...latestData,
            globalWrongBank: latestWrongs,
            ...partialPayload,
            schemaVersion: USER_DATA_SCHEMA_VERSION,
            syncKey,
            syncTimestamp: Date.now(),
            last_synced_at: new Date().toISOString()
        };
        // 双重保险：确保绝不意外上传本地 AI API Key
        delete payload.localAiConfig;
        delete payload.apiKey;
        const res = await this.fetchWithTimeout(`/api/progress?syncKey=${encodeURIComponent(syncKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Sync-Key': syncKey },
            body: JSON.stringify(payload)
        }, timeoutMs, signal);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json().catch(() => ({ ok: true }));
    },

    // 公共元数据加载（catalog + taxonomy + teachers）
    async loadCoreMetadataFiles() {
        const [catRes, taxRes, teaRes] = await Promise.all([
            fetch('data/catalog.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : []).catch(() => []),
            fetch('data/taxonomy.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).catch(() => null),
            fetch('data/teachers.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : []).catch(() => [])
        ]);
        return {
            catalog: Array.isArray(catRes) ? catRes : [],
            taxonomy: taxRes,
            teachers: Array.isArray(teaRes) ? teaRes : []
        };
    },

    // 按需分片加载器（供 manage.js / review.html 直接复用，自动合并 paperOverrides 与 questionPatches）
    _shardCache: {},
    async loadPaperQuestions(paperId, { catalog = [], customPapers = {}, paperOverrides = {}, questionPatches = {}, includeDeleted = false } = {}) {
        if (!paperId) return [];
        let rawQs = null;

        // 兼容历史已存在的 paperOverrides[pid].questions
        if (paperOverrides[paperId] && Array.isArray(paperOverrides[paperId].questions)) {
            rawQs = paperOverrides[paperId].questions;
        } else if (customPapers[paperId] && Array.isArray(customPapers[paperId].questions)) {
            rawQs = customPapers[paperId].questions;
        } else if (this._shardCache[paperId]) {
            rawQs = this._shardCache[paperId];
        } else {
            const meta = (catalog || []).find(c => c.id === paperId);
            if (!meta) return [];
            if (Array.isArray(meta.sourcePapers) && meta.sourcePapers.length > 0) {
                const merged = [];
                for (const spid of meta.sourcePapers) {
                    const sqs = await this.loadPaperQuestions(spid, { catalog, customPapers, paperOverrides, questionPatches: {}, includeDeleted: true });
                    sqs.forEach(q => {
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
                }
                merged.sort((a, b) => (Number(a.serialNumber) || 0) - (Number(b.serialNumber) || 0));
                this._shardCache[paperId] = merged;
                rawQs = merged;
            } else if (meta.dataFile) {
                try {
                    if (!this._rawFileCache) this._rawFileCache = {};
                    let data = this._rawFileCache[meta.dataFile];
                    if (!data) {
                        const res = await fetch(meta.dataFile, { cache: 'no-cache' });
                        if (!res.ok) return [];
                        data = await res.json();
                        this._rawFileCache[meta.dataFile] = data;
                    }
                    let list = [];
                    if (Array.isArray(data.questions)) {
                        list = data.questions;
                    } else if (data.questionsById && data.paperDefs && data.paperDefs[paperId]) {
                        const pDef = data.paperDefs[paperId];
                        const matsById = data.materialsById || {};
                        list = (pDef.refs || []).map(ref => {
                            const baseQ = data.questionsById[ref.id];
                            if (!baseQ) return null;
                            const hydrated = {
                                ...baseQ,
                                id: ref.id,
                                serialNumber: ref.serialNumber,
                                paperId,
                                module: ref.module || baseQ.module
                            };
                            if (ref.materialId && matsById[ref.materialId]) {
                                hydrated.material = matsById[ref.materialId];
                            }
                            return hydrated;
                        }).filter(Boolean);
                    } else if (Array.isArray(data.papers)) {
                        let seq = 0;
                        data.papers.forEach(sp => {
                            (sp.questions || []).forEach(sq => {
                                seq++;
                                list.push({
                                    ...sq,
                                    serialNumber: seq,
                                    paperId,
                                    material: sp.material ? { passageId: sp.id, text: sp.material, images: [] } : undefined
                                });
                            });
                        });
                    }
                    this._shardCache[paperId] = list;
                    rawQs = list;
                } catch (e) {
                    console.error('GKTStore.loadPaperQuestions 失败:', paperId, e);
                    return [];
                }
            }
        }

        if (!Array.isArray(rawQs)) return [];
        const patched = rawQs.map(q => applyQuestionPatch(q, questionPatches, paperId));
        return includeDeleted ? patched : patched.filter(q => !q._deleted && !q.deleted);
    },

    // 统一构建「一键打包错题喂给 AI」纯文本（严禁包含任何做题耗时，附带 [[paperId:题号]] 诊断模板）
    buildAiWrongPackText({ title = '错题诊断数据包', totalCount = 0, correctCount = 0, moduleStats = [], wrongItems = [] } = {}) {
        const rate = totalCount > 0 ? ((correctCount / totalCount) * 100).toFixed(1) : '0.0';
        const lines = [];
        lines.push(`# ${title}`);
        lines.push('');
        lines.push('## 一、基础学情概览');
        lines.push(`- 范围/试卷：${title}`);
        lines.push(`- 题目总数：${totalCount} 题 ｜ 答对：${correctCount} 题 ｜ 错题数：${wrongItems.length} 题 ｜ 总正确率：${rate}%`);
        if (moduleStats.length > 0) {
            lines.push('');
            lines.push('| 一级模块 | 总题数 | 答对 | 错题 | 正确率 |');
            lines.push('| --- | ---: | ---: | ---: | ---: |');
            moduleStats.forEach(ms => {
                const mr = ms.total > 0 ? ((ms.correct / ms.total) * 100).toFixed(1) + '%' : '-';
                lines.push(`| ${ms.module} | ${ms.total} | ${ms.correct} | ${ms.wrong} | ${mr} |`);
            });
        }

        lines.push('');
        lines.push(`## 二、错题明细（共 ${wrongItems.length} 题）`);
        wrongItems.forEach((it, idx) => {
            const refTag = `[[${it.paperId}:${it.serialNumber}]]`;
            lines.push('');
            lines.push(`### ${idx + 1}. ${refTag}（${it.module || '综合'} · 第${it.serialNumber}题）`);
            if (it.stem) lines.push(`- **题干**：${String(it.stem).replace(/\s+/g, ' ').trim()}`);
            if (Array.isArray(it.options) && it.options.length > 0) {
                const optStr = it.options.map(o => `${o.key || o.option || o.label}. ${o.text ?? o.content ?? ''}`).join(' ｜ ');
                lines.push(`- **选项**：${optStr}`);
            }
            lines.push(`- **我的错选**：${it.myAnswer || '未作答'} ｜ **正确答案**：${it.correctAnswer || '-'}`);
            if (it.note && String(it.note).trim()) {
                lines.push(`- **我的复盘笔记**：${String(it.note).trim()}`);
            }
        });

        lines.push('');
        lines.push('---');
        lines.push('## 三、请按以下固定格式输出诊断报告（可直接贴回 review.html 渲染）');
        lines.push(this.getAiWrongDiagPrompt());
        return lines.join('\n');
    }
};
