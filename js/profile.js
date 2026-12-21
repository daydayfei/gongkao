// 公考通 · 独立个人中心控制器 (js/profile.js)
// 双栏博客/设置中心布局，与 index.html / manage.html / review.html 共享 js/store.js，严格隔离本地 API Key

const PROFILE_TABS = ['overview', 'assets', 'ai', 'sync', 'about'];
const DEFAULT_PROFILE_CARD = {
    nickname: '考公上岸人',
    bio: '2027 省考一战成硕',
    avatarType: 'preset',
    avatarPresetId: 'blue',
    avatarDataUrl: ''
};

const AVATAR_PRESETS = [
    { id: 'blue', label: '考', bg: 'linear-gradient(135deg, #1e3a8a, #2563eb)' },
    { id: 'teal', label: '岸', bg: 'linear-gradient(135deg, #0f766e, #14b8a6)' },
    { id: 'indigo', label: '公', bg: 'linear-gradient(135deg, #3730a3, #6366f1)' },
    { id: 'slate', label: '行', bg: 'linear-gradient(135deg, #1e293b, #475569)' },
    { id: 'amber', label: '申', bg: 'linear-gradient(135deg, #b45309, #f59e0b)' },
    { id: 'rose', label: '盾', bg: 'linear-gradient(135deg, #be123c, #f43f5e)' }
];

let pendingAvatarState = {
    avatarType: 'preset',
    avatarPresetId: 'blue',
    avatarDataUrl: ''
};

function showPfToast(msg, type = 'info') {
    if (window.GKTUI && GKTUI.showToast) {
        GKTUI.showToast(msg, type);
    }
}

// ========================================================
// 1. URL Hash 导航切换（#overview / #assets / #ai / #sync / #about）
// ========================================================
function resolveTabFromHash() {
    const raw = (window.location.hash || '').replace(/^#/, '').trim().toLowerCase();
    return PROFILE_TABS.includes(raw) ? raw : 'overview';
}

function switchProfileTab(tabName, updateHash = true) {
    const validTab = PROFILE_TABS.includes(tabName) ? tabName : 'overview';
    document.querySelectorAll('#pf-side-nav .pf-side-item').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === validTab);
    });
    PROFILE_TABS.forEach(t => {
        const panel = document.getElementById(`panel-${t}`);
        if (panel) panel.classList.toggle('active', t === validTab);
    });
    if (updateHash && window.location.hash !== `#${validTab}`) {
        try {
            history.replaceState(null, '', `#${validTab}`);
        } catch (e) {
            window.location.hash = validTab;
        }
    }
}

function focusGoalSettings() {
    switchProfileTab('overview');
    setTimeout(() => {
        const inp = document.getElementById('pf-goal-name');
        if (inp) {
            inp.scrollIntoView({ behavior: 'smooth', block: 'center' });
            inp.focus();
        }
    }, 60);
}

// ========================================================
// 2. 左侧个人名片（头像预设 / 本地压缩上传 / 昵称与签名）
// ========================================================
function getSavedProfileCard() {
    const data = GKTStore.readUserDataSnapshot();
    const raw = (data && data.profileCard && typeof data.profileCard === 'object') ? data.profileCard : {};
    return {
        nickname: String(raw.nickname || DEFAULT_PROFILE_CARD.nickname).trim() || DEFAULT_PROFILE_CARD.nickname,
        bio: String(raw.bio || DEFAULT_PROFILE_CARD.bio).trim() || DEFAULT_PROFILE_CARD.bio,
        avatarType: raw.avatarType === 'image' && raw.avatarDataUrl ? 'image' : 'preset',
        avatarPresetId: raw.avatarPresetId || 'blue',
        avatarDataUrl: raw.avatarDataUrl || ''
    };
}

function renderAvatarPreview(card) {
    const btn = document.getElementById('pf-avatar-btn');
    const visual = document.getElementById('pf-avatar-visual');
    if (!btn || !visual) return;
    if (card.avatarType === 'image' && card.avatarDataUrl) {
        btn.style.background = '#e2e8f0';
        visual.innerHTML = `<img src="${card.avatarDataUrl}" alt="头像">`;
    } else {
        const preset = AVATAR_PRESETS.find(p => p.id === card.avatarPresetId) || AVATAR_PRESETS[0];
        btn.style.background = preset.bg;
        visual.textContent = preset.label;
    }
}

function renderAvatarPresetButtons() {
    const box = document.getElementById('pf-avatar-presets');
    if (!box) return;
    box.innerHTML = AVATAR_PRESETS.map(p => {
        const selected = pendingAvatarState.avatarType === 'preset' && pendingAvatarState.avatarPresetId === p.id;
        return `<button type="button" class="pf-preset-btn ${selected ? 'selected' : ''}" style="background:${p.bg};" onclick="selectAvatarPreset('${p.id}')" title="预设头像：${p.label}">${p.label}</button>`;
    }).join('');
}

function renderProfileCard() {
    const card = getSavedProfileCard();
    const nickEl = document.getElementById('pf-card-nickname');
    const bioEl = document.getElementById('pf-card-bio');
    if (nickEl) nickEl.textContent = card.nickname;
    if (bioEl) bioEl.textContent = card.bio;
    renderAvatarPreview(card);
}

function toggleProfileCardEditor(forceOpen = null) {
    const drawer = document.getElementById('pf-edit-drawer');
    if (!drawer) return;
    const willOpen = forceOpen === null ? !drawer.classList.contains('open') : Boolean(forceOpen);
    drawer.classList.toggle('open', willOpen);
    if (willOpen) {
        const card = getSavedProfileCard();
        pendingAvatarState = {
            avatarType: card.avatarType,
            avatarPresetId: card.avatarPresetId,
            avatarDataUrl: card.avatarDataUrl
        };
        const nickIn = document.getElementById('pf-edit-nickname');
        const bioIn = document.getElementById('pf-edit-bio');
        if (nickIn) nickIn.value = card.nickname;
        if (bioIn) bioIn.value = card.bio;
        renderAvatarPresetButtons();
    } else {
        renderProfileCard();
    }
}

function selectAvatarPreset(presetId) {
    pendingAvatarState = {
        avatarType: 'preset',
        avatarPresetId: presetId,
        avatarDataUrl: ''
    };
    renderAvatarPresetButtons();
    renderAvatarPreview(pendingAvatarState);
}

function handleAvatarFileUpload(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
        alert('请选择图片文件（PNG / JPG / WebP）。');
        return;
    }
    const reader = new FileReader();
    reader.onload = async (e) => {
        const img = new Image();
        img.onload = () => {
            const maxSide = 160;
            const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
            const w = Math.max(1, Math.round(img.width * scale));
            const h = Math.max(1, Math.round(img.height * scale));
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, w, h);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
            pendingAvatarState = {
                avatarType: 'image',
                avatarPresetId: 'blue',
                avatarDataUrl: dataUrl
            };
            renderAvatarPresetButtons();
            renderAvatarPreview(pendingAvatarState);
            showPfToast('头像已压缩就绪，点击「保存资料」生效');
        };
        img.onerror = () => alert('图片读取失败，请更换图片重试。');
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
}

function saveProfileCard() {
    const nickname = (document.getElementById('pf-edit-nickname')?.value || '').trim() || DEFAULT_PROFILE_CARD.nickname;
    const bio = (document.getElementById('pf-edit-bio')?.value || '').trim() || DEFAULT_PROFILE_CARD.bio;
    const profileCard = {
        nickname,
        bio,
        avatarType: pendingAvatarState.avatarType === 'image' && pendingAvatarState.avatarDataUrl ? 'image' : 'preset',
        avatarPresetId: pendingAvatarState.avatarPresetId || 'blue',
        avatarDataUrl: pendingAvatarState.avatarType === 'image' ? pendingAvatarState.avatarDataUrl : '',
        updatedAt: Date.now()
    };
    GKTStore.mergeAndSaveUserData({ profileCard });
    GKTStore.pushCloudProgress({ profileCard }).catch(() => {});
    toggleProfileCardEditor(false);
    renderProfileCard();
    showPfToast('个人资料已保存');
}

// ========================================================
// 2.5 每日备考热力图（近 16 周 · 类 Claude 简洁活跃网格）
// ========================================================
function computeHeatmapLevel(score) {
    if (score <= 0) return 0;
    if (score < 10) return 1;
    if (score < 25) return 2;
    if (score < 50) return 3;
    return 4;
}

function buildHeatmapDetailText(dateKey, rec) {
    const ans = (rec && rec.answered) || 0;
    const corr = (rec && rec.correct) || 0;
    const notes = (rec && rec.notes) || 0;
    const lessons = (rec && rec.lessons) || 0;
    const accStr = ans > 0 ? `${Math.round((Math.min(corr, ans) / ans) * 100)}%` : '-';
    return `${dateKey} · 刷题 ${ans} 题（正确率 ${accStr}）· 听课 ${lessons} 讲 · 写笔记 ${notes} 条`;
}

function showHeatmapTooltip(el, text, ev) {
    const detailBar = document.getElementById('pf-hm-detail-bar');
    if (detailBar) detailBar.textContent = text;
    const tip = document.getElementById('pf-hm-tooltip');
    if (!tip || !el) return;
    tip.textContent = text;
    tip.classList.add('show');
    const rect = el.getBoundingClientRect();
    const tipW = tip.offsetWidth || 260;
    let left = rect.left + rect.width / 2 - tipW / 2;
    left = Math.max(10, Math.min(window.innerWidth - tipW - 10, left));
    let top = rect.top - 36;
    if (top < 10) top = rect.bottom + 8;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
}

function hideHeatmapTooltip() {
    const tip = document.getElementById('pf-hm-tooltip');
    if (tip) tip.classList.remove('show');
}

function renderDailyActivityHeatmap() {
    const gridWrap = document.getElementById('pf-hm-grid');
    if (!gridWrap) return;

    const activity = GKTStore.ensureDailyActivityInitialized() || {};
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayKey = GKTStore.formatLocalDateKey(today);

    // 1. 统计：连续打卡天数、近 30 天刷题、累计听课
    const isDayActive = (dKey) => {
        const r = activity[dKey];
        if (!r) return false;
        return (r.answered || 0) + (r.notes || 0) + (r.lessons || 0) > 0;
    };

    let streak = 0;
    const cursor = new Date(today);
    if (!isDayActive(todayKey)) {
        cursor.setDate(cursor.getDate() - 1);
    }
    while (true) {
        const k = GKTStore.formatLocalDateKey(cursor);
        if (isDayActive(k)) {
            streak++;
            cursor.setDate(cursor.getDate() - 1);
        } else {
            break;
        }
    }

    let recent30Answered = 0;
    for (let i = 0; i < 30; i++) {
        const d = new Date(today);
        d.setDate(d.getDate() - i);
        const r = activity[GKTStore.formatLocalDateKey(d)];
        if (r && r.answered) recent30Answered += r.answered;
    }

    let totalLessons = 0;
    Object.values(activity).forEach(r => {
        if (r && r.lessons) totalLessons += r.lessons;
    });

    const elStreak = document.getElementById('hm-streak');
    const el30d = document.getElementById('hm-30d');
    const elLessons = document.getElementById('hm-lessons');
    if (elStreak) elStreak.textContent = String(streak);
    if (el30d) el30d.textContent = String(recent30Answered);
    if (elLessons) elLessons.textContent = String(totalLessons);

    // 2. 构建近 26 周网格（周一为第 1 行，周日为第 7 行，铺满卡片且月份不截断不重叠）
    const WEEKS = 26;
    const dayOfWeekMon0 = (today.getDay() + 6) % 7; // Mon=0..Sun=6
    const endOfWeek = new Date(today);
    endOfWeek.setDate(today.getDate() + (6 - dayOfWeekMon0));
    const startDay = new Date(endOfWeek);
    startDay.setDate(endOfWeek.getDate() - (WEEKS * 7 - 1));

    const monthLabels = [];
    let lastMonth = -1;
    let lastLabelCol = -10;
    const cellsHtml = [];

    for (let w = 0; w < WEEKS; w++) {
        const weekStart = new Date(startDay);
        weekStart.setDate(startDay.getDate() + w * 7);
        const m = weekStart.getMonth() + 1;
        if (m !== lastMonth && (w - lastLabelCol) >= 3) {
            monthLabels.push(`<span>${m}月</span>`);
            lastMonth = m;
            lastLabelCol = w;
        } else {
            monthLabels.push('<span></span>');
            if (m !== lastMonth) lastMonth = m;
        }

        for (let d = 0; d < 7; d++) {
            const cellDate = new Date(startDay);
            cellDate.setDate(startDay.getDate() + w * 7 + d);
            const key = GKTStore.formatLocalDateKey(cellDate);
            const isFuture = cellDate.getTime() > today.getTime();
            if (isFuture) {
                cellsHtml.push(`<div class="pf-hm-cell future"></div>`);
                continue;
            }
            const rec = activity[key] || { answered: 0, correct: 0, notes: 0, lessons: 0 };
            const score = (rec.answered || 0) + (rec.notes || 0) * 3 + (rec.lessons || 0) * 10;
            const lv = computeHeatmapLevel(score);
            const detail = buildHeatmapDetailText(key, rec);
            cellsHtml.push(
                `<div class="pf-hm-cell lv-${lv}" data-date="${key}" data-detail="${escapeHtml(detail)}" ` +
                `onmouseenter="showHeatmapTooltip(this, this.dataset.detail, event)" ` +
                `onmouseleave="hideHeatmapTooltip()" ` +
                `onclick="handleHeatmapCellTap(this)"></div>`
            );
        }
    }

    gridWrap.innerHTML = `
        <div class="pf-hm-weekdays">
            <span>一</span><span></span><span>三</span><span></span><span>五</span><span></span><span>日</span>
        </div>
        <div>
            <div class="pf-hm-months">${monthLabels.join('')}</div>
            <div class="pf-hm-cells">${cellsHtml.join('')}</div>
        </div>
    `;
}

function handleHeatmapCellTap(el) {
    document.querySelectorAll('.pf-hm-cell.active').forEach(c => c.classList.remove('active'));
    el.classList.add('active');
    showHeatmapTooltip(el, el.dataset.detail || '');
}

// ========================================================
// 3. 备考目标倒计时、4 项核心指标、个人资产与刷题历史
// ========================================================
function computeCountdownDisplay(goal) {
    const box = document.getElementById('pf-goal-countdown');
    const sidePill = document.getElementById('pf-side-goal-pill');

    if (!goal || !goal.examDate) {
        if (box) box.innerHTML = `<span style="color:#64748b;">暂未设置考试日期，填写下方表单即可开启倒计时</span>`;
        if (sidePill) {
            sidePill.classList.add('unset');
            sidePill.textContent = goal && goal.examName ? `${goal.examName} · 设置日期` : '点击设置备考目标';
        }
        return;
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(goal.examDate + 'T00:00:00');
    const diffDays = Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    const title = goal.examName ? escapeHtml(goal.examName) : '目标考试';
    const rawShortTitle = (goal.examName || '目标考试').trim();
    const shortTitle = rawShortTitle.length > 14 ? rawShortTitle.slice(0, 14) + '…' : rawShortTitle;

    if (diffDays > 0) {
        if (box) box.innerHTML = `<span>距离 <strong>${title}</strong> 还剩</span><span class="pf-countdown-num">${diffDays}</span><span style="font-weight:700; color:#1e3a8a;">天</span>`;
        if (sidePill) {
            sidePill.classList.remove('unset');
            sidePill.textContent = `距 ${shortTitle} 剩 ${diffDays} 天`;
        }
    } else if (diffDays === 0) {
        if (box) box.innerHTML = `<span><strong>${title}</strong></span><span class="pf-countdown-num" style="color:#16a34a; font-size:18px;">就在今天，加油！</span>`;
        if (sidePill) {
            sidePill.classList.remove('unset');
            sidePill.textContent = `${shortTitle} · 就在今天`;
        }
    } else {
        if (box) box.innerHTML = `<span style="color:#64748b;">${title} 已过 ${Math.abs(diffDays)} 天</span>`;
        if (sidePill) {
            sidePill.classList.add('unset');
            sidePill.textContent = `${shortTitle} 已过 ${Math.abs(diffDays)} 天`;
        }
    }
}

function getTodayDateStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

let _examCalendarCache = null;

async function loadExamCalendarData() {
    if (_examCalendarCache) return _examCalendarCache;
    try {
        const res = await fetch('data/exam_calendar.json', { cache: 'no-cache' });
        if (res.ok) {
            const list = await res.json();
            if (Array.isArray(list)) {
                _examCalendarCache = list;
                return list;
            }
        }
    } catch (e) {}
    return [];
}

function resolveExamUpcomingDate(item) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const msPerDay = 1000 * 60 * 60 * 24;
    let target = new Date(item.date + 'T00:00:00');
    let dateStr = item.date;
    let nameStr = item.name;
    let status = item.status || 'estimated';
    // 若配置日期已过去，自动顺延到下一年并标注预计
    while (!isNaN(target.getTime()) && target.getTime() < today.getTime()) {
        const nextY = target.getFullYear() + 1;
        target.setFullYear(nextY);
        dateStr = `${nextY}-${String(target.getMonth() + 1).padStart(2, '0')}-${String(target.getDate()).padStart(2, '0')}`;
        nameStr = nameStr.replace(/20\d{2}/, String(nextY));
        status = 'estimated';
    }
    const diffDays = Math.ceil((target.getTime() - today.getTime()) / msPerDay);
    return { ...item, resolvedDate: dateStr, resolvedName: nameStr, resolvedStatus: status, diffDays };
}

async function renderExamGoalBubbles(curGoal) {
    const wrap = document.getElementById('pf-goal-bubbles');
    if (!wrap) return;
    const rawList = await loadExamCalendarData();
    const resolved = rawList
        .map(resolveExamUpcomingDate)
        .sort((a, b) => a.diffDays - b.diffDays);

    const curName = (curGoal && curGoal.examName) || '';
    const curDate = (curGoal && curGoal.examDate) || '';
    let matchedPreset = false;

    const html = resolved.map(it => {
        const isActive = (curDate && curDate === it.resolvedDate && curName.includes(it.region)) || curName === it.resolvedName;
        if (isActive) matchedPreset = true;
        const statusMark = it.resolvedStatus === 'confirmed' ? '' : '预计 ';
        return `
            <button type="button" class="pf-goal-bubble ${isActive ? 'active' : ''}" onclick="selectExamGoalPreset('${escapeHtml(it.id)}')">
                <span class="pf-goal-bubble-circle ${escapeHtml(it.cls || 'rb-custom')}">${escapeHtml(it.abbr || '考')}</span>
                <span class="pf-goal-bubble-info">
                    <span class="pf-goal-bubble-name">${escapeHtml(it.region)}</span>
                    <span class="pf-goal-bubble-days">${statusMark}剩 ${it.diffDays} 天</span>
                </span>
            </button>`;
    }).join('');

    const customBtn = `
        <button type="button" class="pf-goal-bubble ${(!matchedPreset && (curName || curDate)) ? 'active' : ''}" onclick="focusCustomGoalInput()">
            <span class="pf-goal-bubble-circle rb-custom">+</span>
            <span class="pf-goal-bubble-info">
                <span class="pf-goal-bubble-name">自定义</span>
                <span class="pf-goal-bubble-days">自由填写</span>
            </span>
        </button>`;

    wrap.innerHTML = html + customBtn;
}

async function selectExamGoalPreset(examId) {
    const list = await loadExamCalendarData();
    const found = list.find(x => x.id === examId);
    if (!found) return;
    const it = resolveExamUpcomingDate(found);
    const nameIn = document.getElementById('pf-goal-name');
    const startIn = document.getElementById('pf-goal-start');
    const dateIn = document.getElementById('pf-goal-date');
    if (nameIn) nameIn.value = it.resolvedName;
    if (dateIn) dateIn.value = it.resolvedDate;
    if (startIn && !startIn.value) startIn.value = getTodayDateStr();
    saveProfileGoal();
}

function focusCustomGoalInput() {
    const nameIn = document.getElementById('pf-goal-name');
    if (nameIn) {
        nameIn.focus();
        nameIn.select();
    }
}

function saveProfileGoal() {
    const examName = (document.getElementById('pf-goal-name')?.value || '').trim();
    const startDateInput = (document.getElementById('pf-goal-start')?.value || '').trim();
    const examDate = (document.getElementById('pf-goal-date')?.value || '').trim();
    const prev = (GKTStore.readUserDataSnapshot().profileGoal) || {};
    const startDate = startDateInput || prev.startDate || getTodayDateStr();
    const profileGoal = { examName, startDate, examDate, updatedAt: Date.now() };
    const startIn = document.getElementById('pf-goal-start');
    if (startIn && !startIn.value) startIn.value = startDate;
    GKTStore.mergeAndSaveUserData({ profileGoal });
    GKTStore.pushCloudProgress({ profileGoal }).catch(() => {});
    computeCountdownDisplay(profileGoal);
    renderExamGoalBubbles(profileGoal);
    showPfToast('备考目标已保存');
}

function renderDashboardAndAssets() {
    const data = GKTStore.readUserDataSnapshot();
    const wrongs = GKTStore.readWrongsSnapshot();
    const kbMap = GKTStore.readJsonStorage(STORAGE_KEY_KB_MASTERED, {});

    // 1. 目标回填 + 渲染省市考试气泡选择器
    const goal = data.profileGoal || {};
    const nameIn = document.getElementById('pf-goal-name');
    const startIn = document.getElementById('pf-goal-start');
    const dateIn = document.getElementById('pf-goal-date');
    if (nameIn) nameIn.value = goal.examName || '';
    if (startIn) startIn.value = goal.startDate || (goal.updatedAt ? new Date(goal.updatedAt).toISOString().slice(0, 10) : '');
    if (dateIn) dateIn.value = goal.examDate || '';
    computeCountdownDisplay(goal);
    renderExamGoalBubbles(goal);

    // 2. 四项核心进度指标（严禁包含任何耗时统计）
    let answeredCnt = 0;
    const ua = data.userAnswers || {};
    for (const pid in ua) {
        if (pid === 'paper_card_draw' || pid === 'paper_filtered_view' || pid === 'paper_flagged_view') continue;
        for (const s in ua[pid]) {
            if (Array.isArray(ua[pid][s]) && ua[pid][s].length > 0) answeredCnt++;
        }
    }

    const activeWrongs = Object.values(wrongs || {}).filter(w => w && !w.mastered && !w.deletedAt && w.paperId).length;

    let notesCnt = 0;
    const qn = data.questionNotes || {};
    for (const pid in qn) {
        if (pid === 'paper_card_draw' || pid === 'paper_filtered_view' || pid === 'paper_flagged_view') continue;
        for (const s in qn[pid]) {
            const o = qn[pid][s];
            if (o && ((Array.isArray(o.tags) && o.tags.length > 0) || String(o.note || '').trim())) notesCnt++;
        }
    }

    let flagsCnt = 0;
    const fq = data.flaggedQuestions || {};
    for (const pid in fq) {
        if (pid === 'paper_card_draw' || pid === 'paper_filtered_view' || pid === 'paper_flagged_view') continue;
        for (const s in fq[pid]) {
            if (fq[pid][s]) flagsCnt++;
        }
    }

    const kbCnt = Object.values(kbMap || {}).filter(Boolean).length;
    const reportsCnt = Array.isArray(data.aiReviewReports) ? data.aiReviewReports.length : 0;

    document.getElementById('kpi-answered').innerText = String(answeredCnt);
    document.getElementById('kpi-wrongs').innerText = String(activeWrongs);
    document.getElementById('kpi-notes').innerText = String(notesCnt);
    document.getElementById('kpi-kb').innerText = String(kbCnt);

    document.getElementById('asset-wrongs').innerText = String(activeWrongs);
    document.getElementById('asset-flags').innerText = String(flagsCnt);
    document.getElementById('asset-notes').innerText = String(notesCnt);
    document.getElementById('asset-reports').innerText = String(reportsCnt);

    // 3. 分类型刷题历史（真题/模拟/专题/随机抽题各自 10 条）
    renderProfileHistoryList(data);
}

let pfHistoryTab = '全部';
function setPfHistoryTab(tab) {
    pfHistoryTab = tab || '全部';
    renderProfileHistoryList(GKTStore.readUserDataSnapshot());
}

function renderProfileHistoryList(data) {
    const histBox = document.getElementById('pf-history-list');
    const allHist = Array.isArray(data && data.practiceHistory) ? data.practiceHistory : [];
    const modeMap = { browse: '背题', exam: '模考', practice: '刷题', wrong: '错题', answer_sheet: '极速录卡' };
    const tabs = ['全部', '真题', '模拟', '专题', '随机抽题'];
    const bucketOf = (h) => (typeof GKTStore !== 'undefined' && GKTStore.getHistoryBucket)
        ? GKTStore.getHistoryBucket(h, null)
        : '专题';

    const tabCounts = { '全部': allHist.length, '真题': 0, '模拟': 0, '专题': 0, '随机抽题': 0 };
    allHist.forEach(h => {
        const b = bucketOf(h);
        if (tabCounts[b] !== undefined) tabCounts[b]++;
    });

    const tabsEl = document.getElementById('pf-history-tabs');
    if (tabsEl) {
        tabsEl.innerHTML = tabs.map(t =>
            `<button type="button" class="home-history-tab ${pfHistoryTab === t ? 'active' : ''}" onclick="setPfHistoryTab('${t}')">${t}${tabCounts[t] > 0 ? ` <span class="tab-cnt">${tabCounts[t]}</span>` : ''}</button>`
        ).join('');
    }

    if (histBox) {
        const filtered = [];
        allHist.forEach((h, origIdx) => {
            if (pfHistoryTab === '全部' || bucketOf(h) === pfHistoryTab) {
                filtered.push({ h, origIdx });
            }
        });
        const list = filtered.slice(0, 10);
        if (list.length === 0) {
            histBox.innerHTML = `<div style="font-size:13px; color:#94a3b8; padding:18px; text-align:center; background:#f8fafc; border-radius:10px;">暂无「${escapeHtml(pfHistoryTab)}」刷题记录（每类各自独立保留 10 条）</div>`;
        } else {
            histBox.innerHTML = list.map(({ h, origIdx }) => {
                const cleanTitle = String(h.title || '刷题记录').replace(/^[\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE0F\s]+/gu, '').trim() || '刷题记录';
                const badge = (typeof GKTStore !== 'undefined' && GKTStore.getHistorySourceBadge)
                    ? GKTStore.getHistorySourceBadge(h, null)
                    : { label: '练习', bg: '#f1f5f9', color: '#475569' };
                return `
                <a href="practice.html?resume=${origIdx}" class="pf-history-row">
                    <span style="display:inline-flex; align-items:center; gap:7px; min-width:0; flex:1;">
                        <span style="font-size:11px; font-weight:700; padding:1px 6px; border-radius:5px; background:${badge.bg}; color:${badge.color}; flex-shrink:0;">${escapeHtml(badge.label)}</span>
                        <span style="font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(cleanTitle)}</span>
                    </span>
                    <span style="font-size:12px; color:#2563eb; font-weight:700; white-space:nowrap;">${modeMap[h.mode] || '刷题'} · 第 ${h.currentIndex || 1}/${h.total || '?'} 题</span>
                </a>`;
            }).join('');
        }
    }
}

// ========================================================
// 4. 云同步、仅本地模式、全量备份恢复与存储空间
// ========================================================
function renderSyncAndStorage() {
    const syncKeyIn = document.getElementById('pf-sync-key');
    if (syncKeyIn) syncKeyIn.value = getSyncKey();

    const localOnly = isLocalOnlyMode();
    const sw = document.getElementById('pf-switch-local-only');
    if (sw) sw.classList.toggle('on', localOnly);

    const badge = document.getElementById('pf-sync-badge');
    if (badge) badge.innerText = localOnly ? '仅本地模式（已关闭自动云同步）' : `云同步空间：${getSyncKey()}`;

    const sideDot = document.getElementById('pf-side-sync-dot');
    const sideText = document.getElementById('pf-side-sync-text');
    if (sideDot) sideDot.classList.toggle('local', localOnly);
    if (sideText) sideText.textContent = localOnly ? '仅本地' : '已同步';

    const box = document.getElementById('pf-storage-box');
    if (box) {
        let total = 0;
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                total += (k.length + (localStorage.getItem(k) || '').length) * 2;
            }
        } catch (e) {}
        const quota = 5 * 1024 * 1024;
        const pct = Math.min(100, (total / quota) * 100);
        const usedStr = total >= 1024 * 1024 ? `${(total / (1024 * 1024)).toFixed(2)} MB` : `${(total / 1024).toFixed(1)} KB`;
        const cls = pct >= 80 ? 'danger' : (pct >= 55 ? 'warn' : '');
        box.innerHTML = `
            <div style="display:flex; justify-content:space-between; font-size:12.5px; font-weight:700; color:#334155;">
                <span>本地存储占用（localStorage）</span>
                <span>${usedStr} / 5.0 MB (${pct.toFixed(1)}%)</span>
            </div>
            <div class="pm-storage-track"><div class="pm-storage-fill ${cls}" style="width:${pct.toFixed(1)}%;"></div></div>`;
    }
}

function saveProfileSyncKey() {
    const next = (document.getElementById('pf-sync-key')?.value || '').trim();
    if (!next) { alert('空间码不能为空'); return; }
    localStorage.setItem(STORAGE_KEY_SYNC_KEY, next);
    renderSyncAndStorage();
    showPfToast(`同步空间码已更新为：${next}`);
}

function toggleLocalOnlySetting() {
    const next = !isLocalOnlyMode();
    setLocalOnlyMode(next);
    renderSyncAndStorage();
    showPfToast(next ? '已开启仅本地模式（不再请求云端）' : '已关闭仅本地模式，恢复云同步');
}

async function manualPushToCloud() {
    if (isLocalOnlyMode() && !confirm('当前处于「仅本地模式」，是否仍要执行本次手动上传至云端？')) return;
    try {
        await GKTStore.pushCloudProgress({}, null, { force: true });
        showPfToast('已成功上传至云端 KV');
    } catch (e) {
        alert('上传失败：当前环境未连接 Cloudflare KV 接口（' + e.message + '）。');
    }
}

async function manualPullFromCloud() {
    if (!confirm('确定从云端拉取最新数据并覆盖本地作答与错题记录吗？建议先导出一次全量备份。')) return;
    try {
        const res = await GKTStore.fetchCloudProgress(null, { force: true });
        if (!res || res.kvBound === false) {
            alert('云端暂无数据或尚未绑定 KV。');
            return;
        }
        const payload = res.data || res;
        if (payload.globalWrongBank) {
            localStorage.setItem(STORAGE_KEY_WRONGS, JSON.stringify(payload.globalWrongBank));
        }
        const cleanData = { ...payload };
        delete cleanData.globalWrongBank;
        delete cleanData.localAiConfig;
        delete cleanData.apiKey;
        GKTStore.mergeAndSaveUserData(cleanData);
        initProfilePage();
        showPfToast('已从云端拉取并覆盖本地数据');
    } catch (e) {
        alert('拉取失败：' + e.message);
    }
}

// 一键导出全量个人数据（严格排除 STORAGE_KEY_LOCAL_AI_CONFIG）
function exportFullBackupJSON() {
    const userData = GKTStore.readUserDataSnapshot();
    delete userData.localAiConfig;
    delete userData.apiKey;

    const backup = {
        schemaVersion: 'gongkaotong_full_backup_v2',
        exportedAt: new Date().toISOString(),
        syncKey: getSyncKey(),
        userData,
        globalWrongBank: GKTStore.readWrongsSnapshot(),
        customPapers: GKTStore.readCustomPapersSnapshot(),
        kbMastered: GKTStore.readJsonStorage(STORAGE_KEY_KB_MASTERED, {})
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gongkaotong_full_backup_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showPfToast('已导出全量个人备份 JSON（已自动剔除本地 API Key）');
}

function handleImportFullBackup(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (e) => {
        try {
            const parsed = JSON.parse(e.target.result);
            if (!parsed || (!parsed.userData && !parsed.globalWrongBank && !parsed.customPapers)) {
                alert('备份文件格式无效：未找到 userData / globalWrongBank / customPapers 字段。');
                return;
            }
            if (!confirm(`确定恢复备份文件「${file.name}」吗？这将覆盖当前浏览器的作答、错题、笔记与自定义试卷。`)) return;

            if (parsed.userData && typeof parsed.userData === 'object') {
                const safeData = { ...parsed.userData };
                delete safeData.localAiConfig;
                delete safeData.apiKey;
                // 若备份包含大体积雷达文稿，自动分流写入 IndexedDB，防止触发 localStorage 5MB 上限
                if (safeData.radar && Array.isArray(safeData.radar.items) && safeData.radar.items.length > 0 && typeof indexedDB !== 'undefined') {
                    const fullRadar = { ...safeData.radar, updatedAt: Date.now() };
                    await new Promise((resolve) => {
                        try {
                            const req = indexedDB.open('gongkaotong_radar_idb', 1);
                            req.onupgradeneeded = () => {
                                if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
                            };
                            req.onsuccess = () => {
                                const tx = req.result.transaction('kv', 'readwrite');
                                tx.objectStore('kv').put(fullRadar, 'radar_main');
                                tx.oncomplete = () => resolve(true);
                                tx.onerror = () => resolve(false);
                            };
                            req.onerror = () => resolve(false);
                        } catch (err) { resolve(false); }
                    });
                    safeData.radar = {
                        creators: Array.isArray(fullRadar.creators) ? fullRadar.creators : [],
                        items: [],
                        deletedCreatorIds: fullRadar.deletedCreatorIds || {},
                        deletedItemIds: fullRadar.deletedItemIds || {},
                        companionUrl: fullRadar.companionUrl || 'http://127.0.0.1:8787',
                        updatedAt: fullRadar.updatedAt,
                        storedInIdb: true
                    };
                }
                localStorage.setItem(STORAGE_KEY_DATA, JSON.stringify(safeData));
            }
            if (parsed.globalWrongBank && typeof parsed.globalWrongBank === 'object') {
                localStorage.setItem(STORAGE_KEY_WRONGS, JSON.stringify(parsed.globalWrongBank));
            }
            if (parsed.customPapers && typeof parsed.customPapers === 'object') {
                await GKTStore.saveCustomPapersAsync(parsed.customPapers);
            }
            if (parsed.kbMastered && typeof parsed.kbMastered === 'object') {
                localStorage.setItem(STORAGE_KEY_KB_MASTERED, JSON.stringify(parsed.kbMastered));
            }
            await initProfilePage();
            showPfToast('全量备份恢复成功');
        } catch (err) {
            alert('备份解析失败：' + err.message);
        }
    };
    reader.readAsText(file);
}

function dangerClearAnswersOnly() {
    const word = prompt('此操作将清空全部试卷作答进度、热力图与错题记录（保留自定义题库、机构与复盘笔记）。\n请输入大写 CLEAR 确认：');
    if (word !== 'CLEAR') return;
    const prev = GKTStore.readUserDataSnapshot();
    const nowTs = Date.now();
    const nextResetAt = { ...(prev.paperResetAt || {}) };
    Object.keys(prev.userAnswers || {}).forEach(pid => { nextResetAt[pid] = nowTs; });
    const prevWrongs = GKTStore.readWrongsSnapshot();
    const tombWrongs = {};
    Object.keys(prevWrongs).forEach(k => {
        tombWrongs[k] = { ...(prevWrongs[k] || {}), deletedAt: nowTs, updatedAt: nowTs };
    });
    GKTStore.mergeAndSaveUserData({
        userAnswers: {},
        answerTimestamps: {},
        multiSubmitted: {},
        examSubmitted: {},
        examRemainingTime: {},
        questionTimeSpent: {},
        paperResetAt: nextResetAt,
        dailyActivity: {},
        practiceHistory: []
    });
    localStorage.setItem(STORAGE_KEY_WRONGS, JSON.stringify(tombWrongs));
    GKTStore.pushCloudProgress().catch(() => {});
    initProfilePage();
    showPfToast('已清空全部作答进度（题库与笔记已保留）');
}

async function dangerClearAllLocalCache() {
    const word = prompt('危险操作：将清空当前浏览器中的所有本地数据（含自定义试卷、作答、笔记与本地配置）。\n请输入大写 RESET 确认：');
    if (word !== 'RESET') return;
    localStorage.clear();
    try { await GKTStore.saveCustomPapersAsync({}); } catch (e) {}
    await initProfilePage();
    showPfToast('已清空全部本地缓存');
}

// ========================================================
// 5. 刷题偏好、自定义 AI 模板与本机隔离 BYO-API 配置
// ========================================================
function renderPrefsAndAiConfig() {
    const data = GKTStore.readUserDataSnapshot();
    const prefs = data.profilePrefs || {};
    document.getElementById('pref-domain').value = prefs.defaultDomain || 'xingce';
    document.getElementById('pref-region').value = prefs.defaultRegion || '全部';
    document.getElementById('pref-print').value = prefs.defaultPrintVersion || 'v1';

    document.getElementById('pref-ai-paper-prompt').value = GKTStore.getAiPaperPrompt();
    document.getElementById('pref-ai-diag-prompt').value = GKTStore.getAiWrongDiagPrompt();
    const lessonIn = document.getElementById('pref-ai-lesson-prompt');
    if (lessonIn) lessonIn.value = GKTStore.getAiLessonDigestPrompt();
    const chapIn = document.getElementById('pref-ai-chapter-skill-prompt');
    if (chapIn) chapIn.value = GKTStore.getChapterSkillPrompt();
    const masterIn = document.getElementById('pref-ai-master-skill-prompt');
    if (masterIn) masterIn.value = GKTStore.getMasterSkillPrompt();

    const aiCfg = GKTStore.readLocalAiConfig();
    const enChk = document.getElementById('ai-cfg-enabled');
    if (enChk) enChk.checked = aiCfg.enabled !== false;
    _syncLocalAiEnabledUi(aiCfg.enabled !== false);
    document.getElementById('ai-cfg-url').value = aiCfg.baseUrl;
    document.getElementById('ai-cfg-key').value = aiCfg.apiKey;
    document.getElementById('ai-cfg-model').value = aiCfg.modelName;

    renderAiProviderPresets(aiCfg.baseUrl);
}

function renderAiProviderPresets(currentBaseUrl = '') {
    const box = document.getElementById('pf-ai-provider-presets');
    const noteEl = document.getElementById('pf-ai-provider-note');
    if (!box || typeof AI_PROVIDER_PRESETS === 'undefined') return;
    const normUrl = String(currentBaseUrl || '').trim().replace(/\/+$/, '');
    let matchedNote = '点击上方服务商可一键填入 Base URL；填好你自己的 API Key 后，点击下方「获取可用模型」即可动态拉取模型列表选择。';
    box.innerHTML = AI_PROVIDER_PRESETS.map(p => {
        const isActive = normUrl && normUrl === p.baseUrl.replace(/\/+$/, '');
        if (isActive) matchedNote = `${p.name}：${p.note}`;
        return `<button type="button" class="btn btn-sm ${isActive ? 'btn-primary' : ''}" style="padding:4px 11px; font-size:12.5px;" onclick="applyAiProviderPreset('${p.id}')">${escapeHtml(p.name)}</button>`;
    }).join('');
    if (noteEl) noteEl.textContent = matchedNote;
}

function applyAiProviderPreset(presetId) {
    if (typeof AI_PROVIDER_PRESETS === 'undefined') return;
    const p = AI_PROVIDER_PRESETS.find(x => x.id === presetId);
    if (!p) return;
    const urlIn = document.getElementById('ai-cfg-url');
    const keyIn = document.getElementById('ai-cfg-key');
    const sel = document.getElementById('ai-cfg-model-select');
    const statusEl = document.getElementById('ai-models-status');
    if (urlIn) urlIn.value = p.baseUrl;
    if (sel) { sel.style.display = 'none'; sel.replaceChildren(); }
    if (statusEl) statusEl.textContent = `已切换至 ${p.name}，填写 API Key 后点击「获取可用模型」拉取可选模型。`;
    renderAiProviderPresets(p.baseUrl);
    if (keyIn && !keyIn.value.trim()) keyIn.focus();
    showPfToast(`已填入 ${p.name} 接口地址，请填 API Key 后获取可用模型`);
}

async function fetchAvailableAiModels() {
    const baseUrl = (document.getElementById('ai-cfg-url')?.value || '').trim();
    const apiKey = (document.getElementById('ai-cfg-key')?.value || '').trim();
    const btn = document.getElementById('btn-fetch-ai-models');
    const sel = document.getElementById('ai-cfg-model-select');
    const datalist = document.getElementById('ai-model-datalist');
    const modelIn = document.getElementById('ai-cfg-model');
    const statusEl = document.getElementById('ai-models-status');

    if (!baseUrl || !apiKey) {
        alert('请先填写 Base URL 和你自己的 API Key，再点击「获取可用模型」。');
        return;
    }

    const oldText = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '获取中...'; }
    if (statusEl) statusEl.textContent = '正在请求 /models 拉取当前账号可用模型...';

    try {
        const models = await GKTStore.fetchLocalAiModels({ baseUrl, apiKey });
        if (!models || models.length === 0) {
            if (statusEl) statusEl.textContent = '接口未返回模型列表，你可以直接在上方输入框手动填写模型名。';
            if (sel) sel.style.display = 'none';
            return;
        }
        const curVal = (modelIn?.value || '').trim();
        if (datalist) {
            datalist.innerHTML = models.map(m => `<option value="${escapeHtml(m)}"></option>`).join('');
        }
        if (sel) {
            sel.innerHTML = `<option value="">-- 请从以下 ${models.length} 个可用模型中选择 --</option>` +
                models.map(m => `<option value="${escapeHtml(m)}" ${m === curVal ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('');
            sel.style.display = 'block';
        }
        if (statusEl) {
            statusEl.style.color = '#166534';
            statusEl.textContent = `已拉取 ${models.length} 个可用模型，请在下方下拉框选择（或在输入框搜索/手动填写）。`;
        }
        showPfToast(`成功获取 ${models.length} 个可用模型`);
    } catch (e) {
        if (statusEl) {
            statusEl.style.color = '#b45309';
            statusEl.textContent = `拉取失败（${e.message}）。可能是该服务商未开放浏览器跨域 /models 接口或 Key 无效，你仍可直接手动输入模型名。`;
        }
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = oldText; }
    }
}

function onSelectFetchedAiModel(val) {
    if (!val) return;
    const modelIn = document.getElementById('ai-cfg-model');
    if (modelIn) modelIn.value = val;
    showPfToast(`已选择模型：${val}`);
}

function saveBasicPrefs() {
    const data = GKTStore.readUserDataSnapshot();
    const nextPrefs = {
        ...(data.profilePrefs || {}),
        defaultDomain: document.getElementById('pref-domain').value || 'xingce',
        defaultRegion: document.getElementById('pref-region').value || '全部',
        defaultPrintVersion: document.getElementById('pref-print').value || 'v1'
    };
    GKTStore.mergeAndSaveUserData({ profilePrefs: nextPrefs });
    GKTStore.pushCloudProgress({ profilePrefs: nextPrefs }).catch(() => {});
    showPfToast('基础刷题偏好已保存');
}

function saveCustomPrompts() {
    const data = GKTStore.readUserDataSnapshot();
    const nextPrefs = {
        ...(data.profilePrefs || {}),
        aiPaperPrompt: (document.getElementById('pref-ai-paper-prompt').value || '').trim(),
        aiWrongDiagPrompt: (document.getElementById('pref-ai-diag-prompt').value || '').trim(),
        aiLessonDigestPrompt: (document.getElementById('pref-ai-lesson-prompt')?.value || '').trim(),
        chapterSkillPrompt: (document.getElementById('pref-ai-chapter-skill-prompt')?.value || '').trim(),
        masterSkillPrompt: (document.getElementById('pref-ai-master-skill-prompt')?.value || '').trim()
    };
    GKTStore.mergeAndSaveUserData({ profilePrefs: nextPrefs });
    GKTStore.pushCloudProgress({ profilePrefs: nextPrefs }).catch(() => {});
    showPfToast('自定义 AI 模板已保存，题库管理、错题打包与学习中心已同步生效');
}

function resetPromptTemplate(which) {
    if (which === 'paper') {
        document.getElementById('pref-ai-paper-prompt').value = DEFAULT_AI_PAPER_PROMPT;
    } else if (which === 'lesson') {
        const el = document.getElementById('pref-ai-lesson-prompt');
        if (el) el.value = DEFAULT_AI_LESSON_DIGEST_PROMPT;
    } else if (which === 'chapterSkill') {
        const el = document.getElementById('pref-ai-chapter-skill-prompt');
        if (el) el.value = DEFAULT_CHAPTER_SKILL_PROMPT;
    } else if (which === 'masterSkill') {
        const el = document.getElementById('pref-ai-master-skill-prompt');
        if (el) el.value = DEFAULT_MASTER_SKILL_PROMPT;
    } else {
        document.getElementById('pref-ai-diag-prompt').value = DEFAULT_AI_WRONG_DIAG_PROMPT;
    }
    saveCustomPrompts();
}

function toggleApiKeyVisibility() {
    const inp = document.getElementById('ai-cfg-key');
    const btn = document.getElementById('btn-toggle-key-vis');
    if (!inp) return;
    const isPwd = inp.type === 'password';
    inp.type = isPwd ? 'text' : 'password';
    if (btn) btn.innerText = isPwd ? '隐藏' : '显示';
}

function _syncLocalAiEnabledUi(enabled) {
    const lbl = document.getElementById('ai-cfg-enabled-label');
    if (lbl) {
        lbl.textContent = enabled ? '已启用 AI' : '已暂停（保留配置不调用）';
        lbl.style.color = enabled ? '#1d4ed8' : '#64748b';
    }
}

function toggleLocalAiEnabled(checked) {
    const enabled = Boolean(checked);
    _syncLocalAiEnabledUi(enabled);
    GKTStore.saveLocalAiConfig({
        enabled,
        baseUrl: document.getElementById('ai-cfg-url')?.value || '',
        apiKey: document.getElementById('ai-cfg-key')?.value || '',
        modelName: document.getElementById('ai-cfg-model')?.value || ''
    });
    showPfToast(enabled ? '已开启本地 AI 调用' : '已暂停本地 AI（已保留填好的配置，不会再调用）');
}

function saveLocalApiConfig() {
    const enChk = document.getElementById('ai-cfg-enabled');
    const enabled = enChk ? Boolean(enChk.checked) : true;
    GKTStore.saveLocalAiConfig({
        enabled,
        baseUrl: document.getElementById('ai-cfg-url').value,
        apiKey: document.getElementById('ai-cfg-key').value,
        modelName: document.getElementById('ai-cfg-model').value
    });
    _syncLocalAiEnabledUi(enabled);
    showPfToast('已保存到本机专属隔离存储（绝不上传云端）');
}

async function initProfilePage() {
    await GKTStore.initCustomPapersStorage();
    renderProfileCard();
    renderDailyActivityHeatmap();
    renderDashboardAndAssets();
    renderSyncAndStorage();
    renderPrefsAndAiConfig();
    switchProfileTab(resolveTabFromHash(), false);
}

window.addEventListener('hashchange', () => {
    switchProfileTab(resolveTabFromHash(), false);
});

document.addEventListener('DOMContentLoaded', initProfilePage);
