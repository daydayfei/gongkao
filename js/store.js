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

// =========================================================================
// 公共 Store 对象：跨页面安全读写、防覆盖合并、分片加载器、云同步与 AI 打包
// =========================================================================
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
        return Boolean(cfg.baseUrl && cfg.apiKey && cfg.modelName);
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
            baseUrl: String(cfg.baseUrl || ''),
            apiKey: String(cfg.apiKey || ''),
            modelName: String(cfg.modelName || '')
        };
    },

    saveLocalAiConfig({ baseUrl = '', apiKey = '', modelName = '' } = {}) {
        try {
            localStorage.setItem(STORAGE_KEY_LOCAL_AI_CONFIG, JSON.stringify({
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
            practiceHistory: Array.isArray(src.practiceHistory) ? src.practiceHistory.slice(0, 5) : [],
            paperOverrides: (src.paperOverrides && typeof src.paperOverrides === 'object') ? src.paperOverrides : {},
            questionPatches: (src.questionPatches && typeof src.questionPatches === 'object') ? src.questionPatches : {},
            aiReviewReports: Array.isArray(src.aiReviewReports) ? src.aiReviewReports : [],
            dailyActivity: (src.dailyActivity && typeof src.dailyActivity === 'object') ? src.dailyActivity : {},
            profileCard: (src.profileCard && typeof src.profileCard === 'object') ? src.profileCard : {},
            profileGoal: (src.profileGoal && typeof src.profileGoal === 'object') ? src.profileGoal : {},
            profilePrefs: (src.profilePrefs && typeof src.profilePrefs === 'object') ? src.profilePrefs : {},
            studyHub: {
                ...rawStudy,
                coursesByTeacher: (rawStudy.coursesByTeacher && typeof rawStudy.coursesByTeacher === 'object') ? rawStudy.coursesByTeacher : {},
                methodCardsByTeacher: (rawStudy.methodCardsByTeacher && typeof rawStudy.methodCardsByTeacher === 'object') ? rawStudy.methodCardsByTeacher : {},
                masterSkillByTeacher: (rawStudy.masterSkillByTeacher && typeof rawStudy.masterSkillByTeacher === 'object') ? rawStudy.masterSkillByTeacher : {}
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
                if (key === 'customTeachers' && Array.isArray(patch.customTeachers)) {
                    merged.customTeachers = this._mergeByIdList(latest.customTeachers, patch.customTeachers);
                } else {
                    merged[key] = patch[key];
                }
            }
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
                if (remote.profilePrefs[pk] !== undefined && remote.profilePrefs[pk] !== '' && (nextPrefs[pk] === undefined || nextPrefs[pk] === '')) {
                    nextPrefs[pk] = remote.profilePrefs[pk];
                    changed = true;
                }
            }
            out.profilePrefs = nextPrefs;
        }

        // 4. customTeachers / aiReviewReports 按 id 去重合并
        const mergedTeachers = this._mergeByIdList(local.customTeachers, remote.customTeachers);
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

        // 5. practiceHistory 按 key 合并保留最新 5 条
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
        out.practiceHistory = Object.values(hMap).sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)).slice(0, 5);

        // 6. paperOverrides & questionPatches 按 updatedAt 合并
        ['paperOverrides', 'questionPatches'].forEach(field => {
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
                    const res = await fetch(meta.dataFile, { cache: 'no-cache' });
                    if (!res.ok) return [];
                    const data = await res.json();
                    let list = [];
                    if (Array.isArray(data.questions)) {
                        list = data.questions;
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
