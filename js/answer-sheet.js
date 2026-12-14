// 公考通 · 极速录卡独立模式模块 (js/answer-sheet.js)
// =========================================================================
// 阶段 2A：极速录卡独立模式（无耗时、双键位盲打、批量提交判分与成绩单）
// =========================================================================
function renderAnswerSheetEntryView(container, questions, curPaperAns) {
    document.body.classList.remove('scenario-wide-split');
    const curPaperObj = allPapers[currentPaperId];
    const isFull = isFullExamPaper(curPaperObj);
    if (!questions || questions.length === 0) {
        container.innerHTML = '<div style="text-align:center; padding:50px 20px; color:#64748b;">当前试卷暂无题目</div>';
        return;
    }

    const groups = [];
    const gMap = {};
    questions.forEach((q, idx) => {
        const gName = isFull ? getQuestionSectionGroupName(q, curPaperObj, false) : (q.module || '全部题目');
        if (!gMap[gName]) {
            gMap[gName] = { name: gName, items: [] };
            groups.push(gMap[gName]);
        }
        gMap[gName].items.push({ q, displayIdx: idx + 1 });
    });

    let filledCount = 0;
    questions.forEach(q => {
        if ((curPaperAns[q.serialNumber] || []).length > 0) filledCount++;
    });

    const groupsHtml = groups.map(g => {
        // 按每列 5 题分组（第 1 列 1-5，第 2 列 6-10，第 3 列 11-15 ...）
        const cols = [];
        for (let c = 0; c < g.items.length; c += 5) {
            cols.push(g.items.slice(c, c + 5));
        }
        return `
        <div class="sheet-entry-group">
            <div class="sheet-entry-group-title">
                <span>${escapeHtml(g.name)}</span>
                <span style="font-size:12px; color:#64748b; font-weight:600;">${g.items.length} 题</span>
            </div>
            <div class="sheet-entry-cols">
                ${cols.map(colItems => `
                    <div class="sheet-entry-col">
                        ${colItems.map(({ q, displayIdx }) => {
                            const s = q.serialNumber;
                            const labelNum = isFull ? (s || displayIdx) : displayIdx;
                            const sel = curPaperAns[s] || [];
                            const isAct = displayIdx === currentQuestionIndex;
                            return `
                            <div class="sheet-entry-row ${isAct ? 'active-entry' : ''} ${sel.length ? 'filled' : ''}" id="se-row-${displayIdx}" onclick="focusAnswerSheetRow(${displayIdx}, false)">
                                <div style="display:flex; align-items:center; gap:5px;">
                                    <span class="sheet-entry-num">${labelNum}.</span>
                                    ${q.is_multi ? '<span class="sheet-entry-type multi">多</span>' : ''}
                                </div>
                                <div class="sheet-entry-opts">
                                    ${['A', 'B', 'C', 'D'].map(opt => `
                                        <button type="button" class="sheet-entry-opt ${sel.includes(opt) ? 'selected' : ''}"
                                            onclick="event.stopPropagation(); handleAnswerSheetKeyOption(${displayIdx}, '${opt}')">${opt}</button>
                                    `).join('')}
                                </div>
                            </div>`;
                        }).join('')}
                    </div>
                `).join('')}
            </div>
        </div>`;
    }).join('');

    container.innerHTML = `
        <div class="sheet-entry-wrap">
            <div class="sheet-entry-banner">
                <div>
                    <strong>📝 极速录卡模式</strong> · 适配纸质打印做题后快速录入判分（不统计耗时）
                </div>
                <div style="font-size:12px; color:#475569;">
                    ⌨️ 快捷键：<strong>A/B/C/D</strong> 或 <strong>1/2/3/4</strong>（含小键盘）选答案 · 单选自动跳下一题 · 多选 <strong>Enter/Space</strong> 确认 · <strong>Backspace/方向键</strong> 移动焦点
                </div>
            </div>
            ${groupsHtml}
        </div>
        <div class="sheet-entry-footer" id="sheet-entry-bar">
            <div style="font-size:13.5px; color:#334155;">
                录入进度：<strong style="color:#2563eb;" id="se-filled-count">${filledCount}</strong> / <strong>${questions.length}</strong> 题
            </div>
            <button type="button" class="btn btn-primary" style="padding:8px 22px; font-weight:700;" onclick="submitAnswerSheetMode()">✓ 批量提交判分</button>
        </div>`;
}

function focusAnswerSheetRow(displayIdx, smoothScroll = false) {
    const questions = getQuestions();
    if (!questions || !questions.length) return;
    currentQuestionIndex = Math.min(Math.max(1, displayIdx), questions.length);
    document.querySelectorAll('.sheet-entry-row').forEach(r => r.classList.remove('active-entry'));
    const row = document.getElementById('se-row-' + currentQuestionIndex);
    if (row) {
        row.classList.add('active-entry');
        if (smoothScroll) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    document.querySelectorAll('.sheet-btn').forEach(b => b.classList.remove('current-active'));
    const sb = document.querySelector(`.sheet-btn[data-idx="${currentQuestionIndex}"]`);
    if (sb) sb.classList.add('current-active');
}

function handleAnswerSheetKeyOption(displayIdx, optChar) {
    const questions = getQuestions();
    const q = questions[displayIdx - 1];
    if (!q) return;
    currentQuestionIndex = displayIdx;
    const s = q.serialNumber;
    if (!userAnswers[currentPaperId]) userAnswers[currentPaperId] = {};
    if (!answerTimestamps[currentPaperId]) answerTimestamps[currentPaperId] = {};

    const cur = Array.isArray(userAnswers[currentPaperId][s]) ? [...userAnswers[currentPaperId][s]] : [];
    if (q.is_multi) {
        const idx = cur.indexOf(optChar);
        if (idx >= 0) cur.splice(idx, 1);
        else cur.push(optChar);
        cur.sort();
        userAnswers[currentPaperId][s] = cur;
    } else {
        userAnswers[currentPaperId][s] = [optChar];
    }
    answerTimestamps[currentPaperId][s] = Date.now();

    // 轻量局部更新当前行按钮与进度条（零整页闪烁）
    const row = document.getElementById('se-row-' + displayIdx);
    if (row) {
        const updated = userAnswers[currentPaperId][s] || [];
        row.classList.toggle('filled', updated.length > 0);
        row.querySelectorAll('.sheet-entry-opt').forEach(btn => {
            btn.classList.toggle('selected', updated.includes(btn.innerText.trim()));
        });
    }
    const filledEl = document.getElementById('se-filled-count');
    if (filledEl) {
        let cnt = 0;
        questions.forEach(item => { if ((userAnswers[currentPaperId][item.serialNumber] || []).length > 0) cnt++; });
        filledEl.innerText = String(cnt);
    }
    renderSheet();
    persistUserData();

    // 单选题自动跳至下一题
    if (!q.is_multi && displayIdx < questions.length) {
        focusAnswerSheetRow(displayIdx + 1, true);
    }
}

function submitAnswerSheetMode() {
    const questions = getQuestions();
    if (!questions || !questions.length) return;
    const curAns = userAnswers[currentPaperId] || {};
    const alreadySubmitted = !!examSubmitted[currentPaperId];
    let correctCount = 0;
    let wrongCount = 0;
    const modStatsMap = {};

    questions.forEach(q => {
        const s = q.serialNumber;
        if (q.is_multi) {
            if (!multiSubmitted[currentPaperId]) multiSubmitted[currentPaperId] = {};
            multiSubmitted[currentPaperId][s] = true;
        }
        const hasKey = (typeof hasOfficialAnswer === 'function') ? hasOfficialAnswer(q) : true;
        const isRight = hasKey && checkIsCorrect(q);
        const hasAns = (curAns[s] || []).length > 0;
        if (hasKey) {
            if (isRight) correctCount++;
            else wrongCount++;

            // 防重复提交叠加错题计数
            if (!alreadySubmitted && (hasAns || !isRight)) {
                updateWrongRecord(q, isRight);
            }
        }

        const m = q.module || '综合';
        if (!modStatsMap[m]) modStatsMap[m] = { module: m, total: 0, correct: 0, wrong: 0 };
        if (hasKey) {
            modStatsMap[m].total++;
            if (isRight) modStatsMap[m].correct++;
            else modStatsMap[m].wrong++;
        }
    });

    examSubmitted[currentPaperId] = true;
    persistUserData();
    const answeredInSheet = questions.filter(q => (curAns[q.serialNumber] || []).length > 0).length;
    if (!alreadySubmitted && answeredInSheet > 0 && typeof GKTStore !== 'undefined' && GKTStore.recordDailyActivity) {
        GKTStore.recordDailyActivity({ answered: answeredInSheet, correct: correctCount });
    }
    renderSheet();

    const total = questions.length;
    const rate = total > 0 ? ((correctCount / total) * 100).toFixed(1) : '0.0';
    document.getElementById('ss-modal-score').innerText = String(correctCount);
    document.getElementById('ss-modal-full').innerText = `总分 (满分${total})`;
    document.getElementById('ss-modal-correct').innerText = String(correctCount);
    document.getElementById('ss-modal-wrong').innerText = String(wrongCount);
    document.getElementById('ss-modal-rate').innerText = `${rate}%`;

    const modTableEl = document.getElementById('ss-modal-module-table');
    if (modTableEl) {
        const rows = Object.values(modStatsMap);
        modTableEl.innerHTML = `
            <table class="ss-mod-table">
                <thead><tr><th>一级模块</th><th>题数</th><th>答对</th><th>错题</th><th>正确率</th></tr></thead>
                <tbody>
                    ${rows.map(r => {
                        const mr = r.total > 0 ? ((r.correct / r.total) * 100).toFixed(1) + '%' : '-';
                        return `<tr><td>${escapeHtml(r.module)}</td><td>${r.total}</td><td style="color:#16a34a; font-weight:700;">${r.correct}</td><td style="color:#dc2626; font-weight:700;">${r.wrong}</td><td><strong>${mr}</strong></td></tr>`;
                    }).join('')}
                </tbody>
            </table>`;
    }

    const modal = document.getElementById('sheet-score-modal');
    if (modal) modal.style.display = 'flex';
}

function closeSheetScoreModal() {
    const modal = document.getElementById('sheet-score-modal');
    if (modal) modal.style.display = 'none';
}

async function reviewWrongAfterSheetScore() {
    closeSheetScoreModal();
    onlyWrongFilter = true;
    onlyFlagFilter = false;
    browseShowAnswers = true;
    await switchMode('browse');
}

