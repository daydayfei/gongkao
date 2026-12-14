// =========================================================================
// 刷题页右侧「问名师 / AI 助教」非侵入式抽屉
// 自动读取 study.html 中该老师的独家方法卡，支持防剧透模式、本地 API 多轮对话与零成本外部协同
// =========================================================================
const aiTutorState = {
    open: false,
    serialNumber: null,
    questionObj: null,
    teacherId: '',
    antiSpoiler: true,
    selectedQuickPrompt: '给我破题切入点',
    manualCardExpanded: false,
    messages: [],
    sending: false,
    abortController: null
};

const AI_TUTOR_PREF_KEY = 'gongkaotong_preferred_teachers_by_module';

function getAiTutorModuleKey(q, curPaper) {
    const domainId = (q && q.domain) || (curPaper && curPaper.domain) || (typeof hubState !== 'undefined' ? hubState.domain : 'xingce');
    const mod = (q && q.module) || (curPaper && curPaper.module) || '综合';
    return `${domainId}:${mod}`;
}

function loadPreferredTeachersByModule() {
    let map = {};
    try {
        const raw = localStorage.getItem(AI_TUTOR_PREF_KEY);
        if (raw) map = JSON.parse(raw) || {};
    } catch (e) {}
    if (typeof GKTStore !== 'undefined') {
        const snap = GKTStore.readUserDataSnapshot();
        const cloudMap = snap && snap.profilePrefs && snap.profilePrefs.preferredTeachersByModule;
        if (cloudMap && typeof cloudMap === 'object') {
            map = { ...cloudMap, ...map };
        }
    }
    return map;
}

function savePreferredTeacherForModule(modKey, teacherId) {
    if (!modKey) return;
    const map = loadPreferredTeachersByModule();
    if (teacherId) map[modKey] = teacherId;
    else delete map[modKey];
    try {
        localStorage.setItem(AI_TUTOR_PREF_KEY, JSON.stringify(map));
    } catch (e) {}
    if (typeof GKTStore !== 'undefined' && GKTStore.saveUserDataPatch) {
        GKTStore.saveUserDataPatch((ud) => {
            const prefs = ud.profilePrefs || {};
            return {
                profilePrefs: {
                    ...prefs,
                    preferredTeachersByModule: { ...(prefs.preferredTeachersByModule || {}), [modKey]: teacherId || '' }
                }
            };
        });
    }
}

function getTeacherSkillScore(teacherId) {
    if (!teacherId || typeof GKTStore === 'undefined') return 0;
    const ms = GKTStore.getTeacherMasterSkill ? GKTStore.getTeacherMasterSkill(teacherId) : null;
    if (ms && ms.content) return 3;
    const cards = GKTStore.getTeacherMethodCards ? GKTStore.getTeacherMethodCards(teacherId) : [];
    if (cards && cards.length > 0) return 2;
    return 0;
}

function resolvePreferredTeacherId(q, curPaper, teachers) {
    if (!Array.isArray(teachers) || teachers.length === 0) return '';
    const modKey = getAiTutorModuleKey(q, curPaper);
    const savedMap = loadPreferredTeachersByModule();

    // 1. 用户曾为当前模块选定过的首选老师
    if (savedMap[modKey] && teachers.some(t => t.id === savedMap[modKey])) {
        return savedMap[modKey];
    }

    // 2. 当前题目或试卷直接关联的老师（如专题卷）
    const explicitTid = (q && q.teacherId) || (curPaper && curPaper.teacherId) || '';
    if (explicitTid && teachers.some(t => t.id === explicitTid)) {
        return explicitTid;
    }

    // 3. 按当前题目一级模块自动匹配（优先有总 Skill / 方法卡 / 自定义老师）
    const qMod = (q && q.module) || (curPaper && curPaper.module) || '';
    const pickBest = (list) => {
        if (!list.length) return '';
        const sorted = list.slice().sort((a, b) => {
            const sa = getTeacherSkillScore(a.id) + (a._isBuiltin ? 0 : 1);
            const sb = getTeacherSkillScore(b.id) + (b._isBuiltin ? 0 : 1);
            return sb - sa;
        });
        return sorted[0].id;
    };

    if (qMod) {
        const exact = teachers.filter(t => t.module && t.module === qMod);
        if (exact.length > 0) return pickBest(exact);
        const fuzzy = teachers.filter(t => t.module && (qMod.includes(t.module) || t.module.includes(qMod)));
        if (fuzzy.length > 0) return pickBest(fuzzy);
    }

    // 4. 政治类常识题若无常识老师，自动回落匹配政治理论老师
    if (qMod === '常识判断') {
        const stem = typeof getQuestionStem === 'function' ? getQuestionStem(q) : String((q && q.stem) || '');
        if (/习近平|党中央|全会|新时代|马克思主义|中国特色社会主义|党建|二十大/.test(stem)) {
            const polTeachers = teachers.filter(t => t.module && t.module.includes('政治'));
            if (polTeachers.length > 0) return pickBest(polTeachers);
        }
    }

    return '';
}

function renderAiTutorMarkdown(md) {
    const raw = String(md || '').replace(/\r\n/g, '\n');
    const lines = raw.split('\n');
    const blocks = [];
    let i = 0;

    const fmtInline = (s) => {
        let h = escapeHtml(s);
        h = h.replace(/`([^`]+)`/g, '<code class="ai-md-code">$1</code>');
        h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        h = h.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');
        return h;
    };

    const isPipeRow = (ln) => /^\s*\|.*\|\s*$/.test(ln);
    const isSepRow = (ln) => /^\s*\|[\s:\-\|]+\|\s*$/.test(ln) && /-/.test(ln);
    const splitPipe = (ln) => ln.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());

    while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();

        // 空行跳过
        if (!trimmed) {
            i++;
            continue;
        }

        // 代码块 ```
        if (/^```/.test(trimmed)) {
            const codeLines = [];
            i++;
            while (i < lines.length && !/^```/.test(lines[i].trim())) {
                codeLines.push(lines[i]);
                i++;
            }
            if (i < lines.length) i++;
            blocks.push(`<pre class="ai-md-pre"><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
            continue;
        }

        // 分割线 --- / *** / ___
        if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
            blocks.push('<hr class="ai-md-hr">');
            i++;
            continue;
        }

        // 标题 # ~ ####
        const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
        if (hMatch) {
            const lvl = hMatch[1].length;
            blocks.push(`<div class="ai-md-h ai-md-h${lvl}">${fmtInline(hMatch[2])}</div>`);
            i++;
            continue;
        }

        // 引用块 >
        if (/^>\s?/.test(trimmed)) {
            const qLines = [];
            while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
                qLines.push(fmtInline(lines[i].trim().replace(/^>\s?/, '')));
                i++;
            }
            blocks.push(`<blockquote class="ai-md-quote">${qLines.join('<br>')}</blockquote>`);
            continue;
        }

        // 表格
        if (isPipeRow(line) && i + 1 < lines.length && isSepRow(lines[i + 1])) {
            const headers = splitPipe(line);
            i += 2;
            const bodyRows = [];
            while (i < lines.length && isPipeRow(lines[i])) {
                bodyRows.push(splitPipe(lines[i]));
                i++;
            }
            const th = headers.map(c => `<th>${fmtInline(c)}</th>`).join('');
            const tb = bodyRows.map(r => `<tr>${r.map(c => `<td>${fmtInline(c)}</td>`).join('')}</tr>`).join('');
            blocks.push(`<div class="ai-md-table-wrap"><table class="ai-md-table"><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table></div>`);
            continue;
        }

        // 无序列表 - / * / •
        if (/^\s*[-*•]\s+/.test(line)) {
            const items = [];
            while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
                items.push(`<li>${fmtInline(lines[i].replace(/^\s*[-*•]\s+/, ''))}</li>`);
                i++;
            }
            blocks.push(`<ul class="ai-md-ul">${items.join('')}</ul>`);
            continue;
        }

        // 有序列表 1.
        if (/^\s*\d+\.\s+/.test(line)) {
            const items = [];
            while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
                items.push(`<li>${fmtInline(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
                i++;
            }
            blocks.push(`<ol class="ai-md-ol">${items.join('')}</ol>`);
            continue;
        }

        // 普通段落（连续普通行合并）
        const pLines = [];
        while (
            i < lines.length &&
            lines[i].trim() &&
            !/^(#{1,4}\s|```|>\s?|(-{3,}|\*{3,}|_{3,})$)/.test(lines[i].trim()) &&
            !/^\s*([-*•]|\d+\.)\s+/.test(lines[i]) &&
            !(isPipeRow(lines[i]) && i + 1 < lines.length && isSepRow(lines[i + 1]))
        ) {
            pLines.push(fmtInline(lines[i]));
            i++;
        }
        if (pLines.length > 0) {
            blocks.push(`<p class="ai-md-p">${pLines.join('<br>')}</p>`);
        }
    }

    return blocks.join('');
}

function getAiTutorTeacherListForCurrentDomain() {
    const curPaper = allPapers[currentPaperId] || {};
    const domainId = (aiTutorState.questionObj && aiTutorState.questionObj.domain) || curPaper.domain || (typeof hubState !== 'undefined' ? hubState.domain : 'xingce');
    if (typeof getMergedTeachers === 'function') {
        return getMergedTeachers(domainId, '');
    }
    if (typeof GKTStore !== 'undefined') {
        const snap = GKTStore.readUserDataSnapshot();
        return GKTStore.getMergedTeachersFrom(appTeachers || [], snap.customTeachers || [], allPapers, domainId, '');
    }
    return [];
}

function openAiTutorDrawerForCurrent() {
    const qs = getQuestions();
    if (!qs || qs.length === 0) return;
    const q = qs[Math.max(0, currentQuestionIndex - 1)];
    if (q) openAiTutorDrawer(q.serialNumber);
}

function openAiTutorDrawer(serialNumber) {
    const q = getQuestionBySerialInCurrentView(serialNumber);
    if (!q) return;

    // 切题或重开前先中止旧请求，防异步响应串台
    if (aiTutorState.abortController) {
        try { aiTutorState.abortController.abort(); } catch (e) {}
        aiTutorState.abortController = null;
    }

    const curPaper = allPapers[currentPaperId] || {};
    const myAns = (userAnswers[currentPaperId] && userAnswers[currentPaperId][serialNumber]) || [];
    const isAnswered = myAns.length > 0 && (!q.is_multi || (multiSubmitted[currentPaperId] && multiSubmitted[currentPaperId][serialNumber]));

    aiTutorState.open = true;
    aiTutorState.serialNumber = serialNumber;
    aiTutorState.questionObj = q;
    aiTutorState.messages = [];
    aiTutorState.sending = false;
    // 未作答默认开启防剧透，已作答或背题/错题模式默认关闭
    aiTutorState.antiSpoiler = (currentMode === 'practice' || currentMode === 'exam') && !isAnswered;

    // 按当前题目模块排序并自动匹配首选老师
    const qMod = q.module || curPaper.module || '';
    const teachers = getAiTutorTeacherListForCurrentDomain().slice().sort((a, b) => {
        const aMatch = (qMod && a.module && (a.module === qMod || qMod.includes(a.module))) ? 1 : 0;
        const bMatch = (qMod && b.module && (b.module === qMod || qMod.includes(b.module))) ? 1 : 0;
        if (aMatch !== bMatch) return bMatch - aMatch;
        return getTeacherSkillScore(b.id) - getTeacherSkillScore(a.id);
    });
    const sel = document.getElementById('ai-tutor-teacher-select');
    aiTutorState.teacherId = resolvePreferredTeacherId(q, curPaper, teachers);
    aiTutorState.manualCardExpanded = false;

    if (sel) {
        sel.innerHTML = `<option value="">默认公考教练</option>` +
            teachers.map(t => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)}${t.module ? ` · ${escapeHtml(t.module)}` : ''}</option>`).join('');
        sel.value = aiTutorState.teacherId;
    }

    const qTag = document.getElementById('ai-tutor-q-tag');
    if (qTag) {
        qTag.textContent = `第 ${q.serialNumber} 题 · ${qMod || '综合'}`;
    }

    const backfillEl = document.getElementById('ai-tutor-backfill-input');
    if (backfillEl) backfillEl.value = '';

    refreshAiTutorDrawerUI();

    document.body.classList.add('ai-tutor-open');
    document.getElementById('ai-tutor-backdrop')?.classList.add('open');
    document.getElementById('ai-tutor-drawer')?.classList.add('open');
}

function closeAiTutorDrawer() {
    if (aiTutorState.abortController) {
        try { aiTutorState.abortController.abort(); } catch (e) {}
        aiTutorState.abortController = null;
    }
    aiTutorState.sending = false;
    aiTutorState.open = false;
    document.body.classList.remove('ai-tutor-open');
    document.getElementById('ai-tutor-backdrop')?.classList.remove('open');
    document.getElementById('ai-tutor-drawer')?.classList.remove('open');
}

function onAiTutorTeacherChange() {
    const sel = document.getElementById('ai-tutor-teacher-select');
    aiTutorState.teacherId = sel ? sel.value : '';
    const curPaper = allPapers[currentPaperId] || {};
    const modKey = getAiTutorModuleKey(aiTutorState.questionObj, curPaper);
    savePreferredTeacherForModule(modKey, aiTutorState.teacherId);
    aiTutorState.messages = [];
    refreshAiTutorDrawerUI();
}

function toggleAiTutorAntiSpoiler() {
    aiTutorState.antiSpoiler = !aiTutorState.antiSpoiler;
    refreshAiTutorDrawerUI();
}

function toggleAiTutorManualCard() {
    aiTutorState.manualCardExpanded = !aiTutorState.manualCardExpanded;
    refreshAiTutorDrawerUI();
}

function refreshAiTutorDrawerUI() {
    const badge = document.getElementById('ai-tutor-method-badge');
    const sw = document.getElementById('ai-tutor-spoiler-switch');
    const chatSec = document.getElementById('ai-tutor-chat-section');
    const manualCard = document.getElementById('ai-tutor-manual-card');
    const manualToggle = document.getElementById('btn-ai-manual-toggle');
    const inputBar = document.getElementById('ai-tutor-input-bar');
    const hasApi = typeof GKTStore !== 'undefined' && GKTStore.hasLocalAiConfig();

    if (sw) sw.classList.toggle('on', Boolean(aiTutorState.antiSpoiler));

    if (badge) {
        let skillText = '';
        if (aiTutorState.teacherId && typeof GKTStore !== 'undefined') {
            const masterSkill = GKTStore.getTeacherMasterSkill ? GKTStore.getTeacherMasterSkill(aiTutorState.teacherId) : null;
            if (masterSkill && masterSkill.content) {
                skillText = masterSkill.chapterCount > 0
                    ? `已挂载总 Skill（${masterSkill.chapterCount} 讲）`
                    : `已挂载总 Skill`;
            } else {
                const cards = GKTStore.getTeacherMethodCards(aiTutorState.teacherId);
                if (cards.length > 0) skillText = `已挂载 ${cards.length} 条方法卡`;
            }
        }
        badge.textContent = skillText;
        badge.style.display = skillText ? 'block' : 'none';
    }

    document.querySelectorAll('#ai-tutor-quick-pills .ai-quick-pill').forEach(btn => {
        btn.classList.toggle('active', btn.textContent.includes(aiTutorState.selectedQuickPrompt.slice(0, 2)));
    });

    if (chatSec) chatSec.style.display = hasApi ? 'flex' : 'none';
    if (inputBar) inputBar.style.display = hasApi ? 'flex' : 'none';
    if (manualToggle) {
        manualToggle.style.display = hasApi ? 'inline-flex' : 'none';
        manualToggle.classList.toggle('active', aiTutorState.manualCardExpanded);
    }
    if (manualCard) {
        manualCard.style.display = (!hasApi || aiTutorState.manualCardExpanded) ? 'block' : 'none';
    }

    renderAiTutorMessages();
}

function renderAiTutorMessages() {
    const box = document.getElementById('ai-tutor-messages');
    if (!box) return;
    if (aiTutorState.messages.length === 0) {
        box.innerHTML = `<div style="font-size:12.5px; color:#94a3b8; text-align:center; padding:32px 12px;">点下方快捷提问，或直接输入问题</div>`;
        return;
    }
    box.innerHTML = aiTutorState.messages.map((m, idx) => {
        if (m.role === 'user') {
            return `<div class="ai-msg-bubble user">${escapeHtml(m.content)}</div>`;
        }
        return `
            <div class="ai-msg-bubble assistant">
                <div>${renderAiTutorMarkdown(m.content)}</div>
                <div class="ai-msg-actions">
                    <button type="button" class="btn btn-sm" style="font-size:11.5px; padding:3px 9px; color:#1d4ed8; border-color:#bfdbfe; background:#eff6ff;" onclick="saveAiReplyAsTip(${idx})">存为速解</button>
                    <button type="button" class="btn btn-sm" style="font-size:11.5px; padding:3px 9px;" onclick="saveAiReplyAsNote(${idx})">存进笔记</button>
                </div>
            </div>`;
    }).join('');
    if (aiTutorState.sending) {
        box.innerHTML += `<div class="ai-msg-bubble assistant" style="color:#64748b;">思考中...</div>`;
    }
    if (typeof GKTUI !== 'undefined' && typeof GKTUI.renderMath === 'function') {
        GKTUI.renderMath(box);
    }
    const body = document.getElementById('ai-tutor-body');
    if (body) body.scrollTop = body.scrollHeight;
}

function buildAiTutorSystemPrompt() {
    const q = aiTutorState.questionObj;
    const teachers = getAiTutorTeacherListForCurrentDomain();
    const teacher = teachers.find(t => t.id === aiTutorState.teacherId);
    const masterSkill = (aiTutorState.teacherId && typeof GKTStore !== 'undefined' && GKTStore.getTeacherMasterSkill)
        ? GKTStore.getTeacherMasterSkill(aiTutorState.teacherId)
        : null;
    const methodCards = (aiTutorState.teacherId && typeof GKTStore !== 'undefined')
        ? GKTStore.getTeacherMethodCards(aiTutorState.teacherId)
        : [];

    const lines = [];
    if (teacher) {
        lines.push(`请你扮演公考名师「${teacher.name}」（主攻：${teacher.module || '综合'}），严格遵循以下该老师在学习中心提炼的方法论与讲题风格为学生讲题：`);
    } else {
        lines.push('请你扮演资深公考实战教练，思路凝练、直击命题陷阱，为学生拆解当前题目：');
    }

    if (masterSkill && masterSkill.content) {
        lines.push('\n【必须严格遵循的名师方法论与风格总纲（Master Skill）】：');
        lines.push(masterSkill.content);
    } else if (methodCards.length > 0) {
        lines.push('\n【必须优先应用的独家方法与口诀】：');
        methodCards.forEach((mc, i) => {
            lines.push(`${i + 1}. 【${mc.title}】${mc.content}`);
        });
    }

    if (aiTutorState.antiSpoiler) {
        lines.push('\n【防剧透严格约束】：学生尚未作答本题！严禁直接说出或暗示最终正确选项字母（A/B/C/D），请只给出破题切入点、题干关键词定位、排除思路或速算引导。');
    } else {
        lines.push('\n【讲解要求】：可以结合标准答案与学生的作答情况，直接剖析错因、干扰项命题陷阱，并给出考场速解步骤。');
    }

    if (q) {
        const myAns = (userAnswers[currentPaperId] && userAnswers[currentPaperId][q.serialNumber]) || [];
        const matText = q.material && q.material.text ? String(q.material.text).slice(0, 1600) : '';
        lines.push('\n【当前题目上下文】：');
        lines.push(`- 题号与模块：第 ${q.serialNumber} 题（${q.module || '综合'}${q.subModule ? ' / ' + q.subModule : ''}）`);
        if (matText) lines.push(`- 关联材料：${matText}`);
        lines.push(`- 题干：${getQuestionStem(q)}`);
        if (Array.isArray(q.options) && q.options.length > 0) {
            lines.push('- 选项：' + q.options.map(o => `${o.key || o.option}. ${o.text ?? o.content ?? ''}`).join(' ｜ '));
        }
        lines.push(`- 学生作答状态：${myAns.length > 0 ? '已选 ' + myAns.join('') : '尚未作答'}`);
        if (!aiTutorState.antiSpoiler) {
            const corr = getQuestionAnswer(q);
            if (corr) lines.push(`- 参考答案：${corr}`);
        }
    }
    return lines.join('\n');
}

function selectAiTutorQuickPrompt(promptText) {
    aiTutorState.selectedQuickPrompt = promptText;
    refreshAiTutorDrawerUI();
    if (typeof GKTStore !== 'undefined' && GKTStore.hasLocalAiConfig()) {
        sendAiTutorMessage(promptText);
    }
}

function copyAiTutorFullPackage() {
    const sys = buildAiTutorSystemPrompt();
    const qPrompt = aiTutorState.selectedQuickPrompt || '给我破题切入点';
    const fullText = `${sys}\n\n【我的问题】：${qPrompt}`;
    const done = () => {
        const btn = document.getElementById('btn-ai-copy-pkg');
        if (btn) {
            const old = btn.textContent;
            btn.textContent = '✓ 已复制';
            setTimeout(() => { btn.textContent = old; }, 2000);
        } else if (window.GKTUI) {
            GKTUI.showToast('已复制提问包', 'success');
        }
    };
    const fallbackCopy = () => {
        const ta = document.createElement('textarea');
        ta.value = fullText;
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); done(); } catch (e) {}
        document.body.removeChild(ta);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(fullText).then(done).catch(fallbackCopy);
    } else {
        fallbackCopy();
    }
}

function stopAiTutorGeneration() {
    if (aiTutorState.abortController) {
        try { aiTutorState.abortController.abort(); } catch (e) {}
    }
}

function syncAiTutorSendButtons() {
    const sendBtn = document.getElementById('btn-ai-tutor-send');
    const stopBtn = document.getElementById('btn-ai-tutor-stop');
    if (sendBtn) {
        sendBtn.disabled = Boolean(aiTutorState.sending);
        sendBtn.style.display = aiTutorState.sending ? 'none' : 'inline-flex';
    }
    if (stopBtn) {
        stopBtn.style.display = aiTutorState.sending ? 'inline-flex' : 'none';
    }
}

async function sendAiTutorMessage(overrideText = null) {
    if (aiTutorState.sending) return;
    const inp = document.getElementById('ai-tutor-input');
    const text = String(overrideText !== null ? overrideText : (inp ? inp.value : '')).trim();
    if (!text) return;
    if (inp && overrideText === null) inp.value = '';

    aiTutorState.messages.push({ role: 'user', content: text });
    aiTutorState.sending = true;
    aiTutorState.abortController = new AbortController();
    syncAiTutorSendButtons();
    renderAiTutorMessages();

    try {
        const apiMessages = [
            { role: 'system', content: buildAiTutorSystemPrompt() },
            ...aiTutorState.messages.map(m => ({ role: m.role, content: m.content }))
        ];
        const reply = await GKTStore.callLocalAiChat(apiMessages, {
            temperature: 0.4,
            maxTokens: 4096,
            timeoutMs: 90000,
            signal: aiTutorState.abortController.signal
        });
        aiTutorState.messages.push({ role: 'assistant', content: reply });
    } catch (e) {
        const isStopped = e && (e.name === 'AbortError' || e.name === 'TimeoutError');
        aiTutorState.messages.push({
            role: 'assistant',
            content: isStopped
                ? `${e.message}。你可以重新提问，或使用下方「复制完整提问包」进行零成本外部 AI 协同。`
                : `调用本机 API 失败：${e.message}\n\n你可以直接使用下方「复制完整提问包」进行零成本外部 AI 协同。`
        });
    } finally {
        aiTutorState.sending = false;
        aiTutorState.abortController = null;
        syncAiTutorSendButtons();
        renderAiTutorMessages();
    }
}

function saveTextToCurrentQuestionTip(rawText) {
    const q = aiTutorState.questionObj;
    const text = String(rawText || '').trim();
    if (!q || !text) { alert('内容为空，无法保存'); return; }
    const patchKey = getQuestionPatchKey(q, currentPaperId);
    questionPatches[patchKey] = {
        ...(questionPatches[patchKey] || {}),
        tip: text,
        hasTip: true,
        updatedAt: Date.now()
    };
    q.tip = text;
    q.hasTip = true;
    persistUserData();
    rerenderSingleQuestionCard(q.serialNumber);
    if (window.GKTUI) GKTUI.showToast('已存为本题速解技巧（tip），题卡已实时更新', 'success');
}

function saveTextToCurrentQuestionNote(rawText) {
    const q = aiTutorState.questionObj;
    const text = String(rawText || '').trim();
    if (!q || !text) { alert('内容为空，无法保存'); return; }
    const pid = getOriginPaperId(q);
    const s = getOriginSerial(q);
    if (!questionNotes[pid]) questionNotes[pid] = {};
    if (!questionNotes[pid][s]) questionNotes[pid][s] = { tags: [], note: '' };
    const existing = String(questionNotes[pid][s].note || '').trim();
    questionNotes[pid][s].note = existing ? `${existing}\n\n[AI助教]\n${text}` : `[AI助教]\n${text}`;
    questionNotes[pid][s].updatedAt = Date.now();
    persistUserData();
    if (typeof GKTStore !== 'undefined' && GKTStore.recordDailyActivity) {
        GKTStore.recordDailyActivity('notes', 1);
    }
    openedNotePanels[q.serialNumber] = true;
    rerenderSingleQuestionCard(q.serialNumber);
    if (window.GKTUI) GKTUI.showToast('已追加存进本题复盘笔记，并计入今日热力图', 'success');
}

function saveAiReplyAsTip(msgIdx) {
    const m = aiTutorState.messages[msgIdx];
    if (m && m.content) saveTextToCurrentQuestionTip(m.content);
}

function saveAiReplyAsNote(msgIdx) {
    const m = aiTutorState.messages[msgIdx];
    if (m && m.content) saveTextToCurrentQuestionNote(m.content);
}

function saveBackfillAsTip() {
    const txt = document.getElementById('ai-tutor-backfill-input')?.value || '';
    saveTextToCurrentQuestionTip(txt);
}

function saveBackfillAsNote() {
    const txt = document.getElementById('ai-tutor-backfill-input')?.value || '';
    saveTextToCurrentQuestionNote(txt);
}

// Escape 关闭统一由 js/app.js 的 setupKeyboardListeners 按层级（草稿 → 问名师 → 弹窗）处理

// 桌面端「问名师」侧栏宽度拖拽调节（左侧题目区实时自适应剩余宽度）
(function initAiTutorResizer() {
    const STORAGE_KEY_W = 'gongkaotong_ai_drawer_width';
    const DEFAULT_W = 420;
    const MIN_W = 320;

    function clampWidth(w) {
        const maxW = Math.max(MIN_W, Math.min(760, Math.floor(window.innerWidth * 0.62)));
        return Math.max(MIN_W, Math.min(maxW, Math.round(w)));
    }

    function applyWidth(w, save) {
        const cw = clampWidth(w);
        document.documentElement.style.setProperty('--ai-drawer-width', cw + 'px');
        if (save) {
            try { localStorage.setItem(STORAGE_KEY_W, String(cw)); } catch (e) {}
        }
    }

    try {
        const saved = Number(localStorage.getItem(STORAGE_KEY_W));
        if (saved && saved >= MIN_W) applyWidth(saved, false);
    } catch (e) {}

    function bind() {
        const handle = document.getElementById('ai-tutor-resizer');
        if (!handle || handle.dataset.bound) return;
        handle.dataset.bound = '1';

        let dragging = false;
        handle.addEventListener('pointerdown', (e) => {
            if (window.innerWidth <= 1024) return;
            dragging = true;
            document.body.classList.add('ai-tutor-resizing');
            handle.setPointerCapture?.(e.pointerId);
            e.preventDefault();
        });

        window.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            applyWidth(window.innerWidth - e.clientX, false);
        });

        const stopDrag = () => {
            if (!dragging) return;
            dragging = false;
            document.body.classList.remove('ai-tutor-resizing');
            const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--ai-drawer-width'), 10) || DEFAULT_W;
            applyWidth(cur, true);
        };
        window.addEventListener('pointerup', stopDrag);
        window.addEventListener('pointercancel', stopDrag);

        handle.addEventListener('dblclick', () => {
            applyWidth(DEFAULT_W, true);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    } else {
        bind();
    }
})();
