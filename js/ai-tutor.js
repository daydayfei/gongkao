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
    messages: [],
    sending: false,
    abortController: null
};

function renderAiTutorMarkdown(md) {
    let html = escapeHtml(String(md || ''));
    html = html.replace(/`([^`]+)`/g, '<code style="background:#e2e8f0; padding:1px 5px; border-radius:4px; font-size:12px;">$1</code>');
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/^\s*[-*]\s+(.+)$/gm, '<div style="padding-left:12px; text-indent:-10px;">• $1</div>');
    html = html.replace(/^\s*(\d+)\.\s+(.+)$/gm, '<div style="padding-left:14px; text-indent:-14px;"><strong>$1.</strong> $2</div>');
    html = html.replace(/\n/g, '<br>');
    return html;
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

    // 填充老师下拉框，优先自动选中当前试卷或题目关联的 teacherId
    const teachers = getAiTutorTeacherListForCurrentDomain();
    const sel = document.getElementById('ai-tutor-teacher-select');
    const preferredTid = q.teacherId || curPaper.teacherId || '';
    if (sel) {
        sel.innerHTML = `<option value="">默认公考教练</option>` +
            teachers.map(t => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)}${t.module ? `（${escapeHtml(t.module)}）` : ''}</option>`).join('');
        if (preferredTid && teachers.some(t => t.id === preferredTid)) {
            aiTutorState.teacherId = preferredTid;
        } else if (aiTutorState.teacherId && teachers.some(t => t.id === aiTutorState.teacherId)) {
            // 保留上次选中的同科老师
        } else {
            aiTutorState.teacherId = '';
        }
        sel.value = aiTutorState.teacherId;
    }

    const qTag = document.getElementById('ai-tutor-q-tag');
    if (qTag) {
        qTag.textContent = `第 ${q.serialNumber} 题 · ${q.module || curPaper.module || '综合'}`;
    }

    const backfillEl = document.getElementById('ai-tutor-backfill-input');
    if (backfillEl) backfillEl.value = '';

    refreshAiTutorDrawerUI();

    document.getElementById('ai-tutor-backdrop')?.classList.add('open');
    document.getElementById('ai-tutor-drawer')?.classList.add('open');
}

function closeAiTutorDrawer() {
    aiTutorState.open = false;
    document.getElementById('ai-tutor-backdrop')?.classList.remove('open');
    document.getElementById('ai-tutor-drawer')?.classList.remove('open');
}

function onAiTutorTeacherChange() {
    const sel = document.getElementById('ai-tutor-teacher-select');
    aiTutorState.teacherId = sel ? sel.value : '';
    aiTutorState.messages = [];
    refreshAiTutorDrawerUI();
}

function toggleAiTutorAntiSpoiler() {
    aiTutorState.antiSpoiler = !aiTutorState.antiSpoiler;
    refreshAiTutorDrawerUI();
}

function refreshAiTutorDrawerUI() {
    const badge = document.getElementById('ai-tutor-method-badge');
    const sw = document.getElementById('ai-tutor-spoiler-switch');
    const chatSec = document.getElementById('ai-tutor-chat-section');
    const inputBar = document.getElementById('ai-tutor-input-bar');
    const hasApi = typeof GKTStore !== 'undefined' && GKTStore.hasLocalAiConfig();

    if (sw) sw.classList.toggle('on', Boolean(aiTutorState.antiSpoiler));

    if (badge) {
        if (aiTutorState.teacherId && typeof GKTStore !== 'undefined') {
            const masterSkill = GKTStore.getTeacherMasterSkill ? GKTStore.getTeacherMasterSkill(aiTutorState.teacherId) : null;
            if (masterSkill && masterSkill.content) {
                badge.textContent = masterSkill.chapterCount > 0
                    ? `已挂载总 Skill（基于 ${masterSkill.chapterCount} 讲提炼）`
                    : `已挂载该老师总 Skill（约 ${masterSkill.content.length} 字）`;
            } else {
                const cards = GKTStore.getTeacherMethodCards(aiTutorState.teacherId);
                badge.textContent = cards.length > 0
                    ? `未生成总 Skill（已兜底挂载 ${cards.length} 条方法卡 · 可去学习中心汇总）`
                    : '未生成总 Skill（可前往学习中心用字幕/讲义提炼）';
            }
        } else {
            badge.textContent = '默认公考教练';
        }
    }

    document.querySelectorAll('#ai-tutor-quick-pills .ai-quick-pill').forEach(btn => {
        btn.classList.toggle('active', btn.textContent.includes(aiTutorState.selectedQuickPrompt.slice(0, 4)));
    });

    if (chatSec) chatSec.style.display = hasApi ? 'flex' : 'none';
    if (inputBar) inputBar.style.display = hasApi ? 'flex' : 'none';

    renderAiTutorMessages();
}

function renderAiTutorMessages() {
    const box = document.getElementById('ai-tutor-messages');
    if (!box) return;
    if (aiTutorState.messages.length === 0) {
        box.innerHTML = `<div style="font-size:12.5px; color:#64748b; padding:10px 12px; background:#f8fafc; border-radius:10px; border:1px dashed #cbd5e1;">点击上方快捷提问胶囊，或在底部输入你的疑问，AI 将结合所选老师的独家方法卡为你拆解本题。</div>`;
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
                    <button type="button" class="btn btn-sm" style="font-size:11.5px; padding:3px 9px; color:#1d4ed8; border-color:#bfdbfe; background:#eff6ff;" onclick="saveAiReplyAsTip(${idx})">存为本题速解技巧</button>
                    <button type="button" class="btn btn-sm" style="font-size:11.5px; padding:3px 9px;" onclick="saveAiReplyAsNote(${idx})">存进复盘笔记</button>
                </div>
            </div>`;
    }).join('');
    if (aiTutorState.sending) {
        box.innerHTML += `<div class="ai-msg-bubble assistant" style="color:#64748b;">正在结合方法卡思考中...</div>`;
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
        const hint = document.getElementById('ai-tutor-manual-hint');
        if (hint) {
            const old = hint.textContent;
            hint.textContent = '✓ 已复制完整提问包！去外部 AI 粘贴后，可将干货回填到下方输入框。';
            setTimeout(() => { hint.textContent = old; }, 2600);
        }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(fullText).then(done).catch(() => {
            const ta = document.createElement('textarea');
            ta.value = fullText;
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); done(); } catch (e) {}
            document.body.removeChild(ta);
        });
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
            maxTokens: 1600,
            timeoutMs: 60000,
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

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && aiTutorState.open) {
        closeAiTutorDrawer();
    }
});
