// 公考通 · 核心业务逻辑、状态引擎与云同步控制器 (app.js)
const STORAGE_KEY_PAPERS = 'gongkaotong_papers_v26';
const STORAGE_KEY_DATA = 'gongkaotong_user_data_v10';
const STORAGE_KEY_WRONGS = 'gongkaotong_global_wrongs_v10';

// 高清板书灯箱全屏放大函数
function openImageLightbox(src) {
    const modal = document.getElementById('image-lightbox-modal');
    const img = document.getElementById('lightbox-modal-img');
    if (!modal || !img) return;
    img.src = src;
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
}

function closeImageLightbox() {
    const modal = document.getElementById('image-lightbox-modal');
    if (!modal) return;
    modal.classList.remove('active');
    document.body.style.overflow = '';
}

if (typeof document !== 'undefined') {
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeImageLightbox();
    });
}

function formatTranscriptHtml(text) {
    if (!text) return '';
    return text.split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean)
        .map(l => {
            let s = escapeHtml(l);
            s = s.replace(/【(.*?)】/g, '<strong class="transcript-section-title">【$1】</strong>');
            return '<p>' + s + '</p>';
        })
        .join('');
}

// 运行时变量
let allPapers = {};
let currentPaperId = 'paper_29';
let currentMode = 'browse'; // 'browse' | 'exam' | 'practice' | 'wrong'
let browseShowAnswers = true;
let userAnswers = {}; // { paperId: { qIndex: ['A'] } }
  let multiSubmitted = {}; // { paperId: { qIndex: boolean } }
let examSubmitted = {}; // { paperId: boolean }
let examRemainingTime = {}; // { paperId: seconds }
let flaggedQuestions = {}; // { paperId: { qIndex: boolean } }
let questionTimeSpent = {}; // { paperId: { qIndex: seconds } }
let globalWrongBank = {}; // { uniqueKey: { qObj, wrongCount, correctStreak, mastered } }

let onlyWrongFilter = false;
let onlyFlagFilter = false;
let currentQuestionIndex = 1;
let examTimerInterval = null;
let activeQuestionEnterTime = Date.now();

// 自动跳题与复盘笔记全局状态
let autoJumpOnCorrect = true;
let questionNotes = {}; // { [paperId]: { [serialNumber]: { tags: [], note: "" } } }
let openedNotePanels = {}; // { [serialNumber]: boolean }

// 极速抽卡全局配置与倒计时
let cardDrawConfig = {
    cat: '政治',
    paper: 'all',
    count: 20,
    mode: 'exam'
};
let sprintRemainingSec = 50;
let sprintTimerInterval = null;


// 初始化
let isAppBooting = true;
window.addEventListener('DOMContentLoaded', async () => {
    isAppBooting = true;
    loadStorageData();
    initPaperSelector();
    updateWrongBadge();
    switchPaper(currentPaperId, false);
    setupKeyboardListeners();
    initTouchSwipe();
    initDrawerSwipeClose();
    updateAutoJumpBtn();
    startLiveQuestionTimer();
    await fetchCloudProgressOnBoot();
    isAppBooting = false;
});

// 读取 localStorage 数据
function loadStorageData() {
    try {
        // 试卷库
        const storedPapers = localStorage.getItem(STORAGE_KEY_PAPERS);
        if (storedPapers) {
            allPapers = JSON.parse(storedPapers);
            for (let k in DEFAULT_PAPERS) {
                if (!allPapers[k] || DEFAULT_PAPERS[k]) allPapers[k] = DEFAULT_PAPERS[k];
            }
        } else {
            allPapers = { ...DEFAULT_PAPERS };
        }

        // 用户作答与运行态
        const storedUserData = localStorage.getItem(STORAGE_KEY_DATA);
        if (storedUserData) {
            const parsed = JSON.parse(storedUserData);
            userAnswers = parsed.userAnswers || {};
            multiSubmitted = parsed.multiSubmitted || {};
            examSubmitted = parsed.examSubmitted || {};
            examRemainingTime = parsed.examRemainingTime || {};
            flaggedQuestions = parsed.flaggedQuestions || {};
            questionTimeSpent = parsed.questionTimeSpent || {};
            questionNotes = parsed.questionNotes || {};
            if (localStorage.getItem('gongkaotong_autojump') !== null) {
                autoJumpOnCorrect = localStorage.getItem('gongkaotong_autojump') === 'true';
            }
            if (parsed.lastPaperId && allPapers[parsed.lastPaperId]) {
                currentPaperId = parsed.lastPaperId;
            }
            if (parsed.lastMode) {
                currentMode = parsed.lastMode;
            }
        }

        // 全局错题池（自动清洗并归位历史抽卡临时ID错题）
        const storedWrongs = localStorage.getItem(STORAGE_KEY_WRONGS);
        if (storedWrongs) {
            const rawWrongs = JSON.parse(storedWrongs) || {};
            globalWrongBank = {};
            for (let k in rawWrongs) {
                const w = rawWrongs[k];
                if (!w || !w.qObj) continue;
                if (w.qObj.answerUrl) {
                    w.qObj.answerUrl = w.qObj.answerUrl
                        .replace('images_qs100/', 'images/qs100/')
                        .replace('images_sww100/', 'images/sww100/')
                        .replace('images/2027_gsk100_', 'images/gsk100/2027_gsk100_')
                        .replace('images/2027_gongan_mn1_', 'images/gongan_mn1/2027_gongan_mn1_');
                }
                if (w.qObj.pictureUrl) {
                    w.qObj.pictureUrl = w.qObj.pictureUrl
                        .replace('images/2027_gongan_mn1_', 'images/gongan_mn1/2027_gongan_mn1_')
                        .replace('images/2027_gsk100_', 'images/gsk100/2027_gsk100_');
                }
                if (w.paperId === 'paper_card_draw') {
                    const realPid = w.qObj.originPaperId;
                    const realSerial = w.qObj.originSerialNumber;
                    if (realPid && realSerial && realPid !== 'paper_card_draw') {
                        const realKey = `${realPid}_${realSerial}`;
                        if (!globalWrongBank[realKey]) {
                            globalWrongBank[realKey] = {
                                ...w,
                                id: realKey,
                                paperId: realPid,
                                serialNumber: realSerial,
                                qObj: { ...w.qObj, serialNumber: realSerial }
                            };
                        }
                    }
                    continue;
                }
                globalWrongBank[k] = w;
            }
        }
    } catch (e) {
        console.error('加载本地存储失败:', e);
        allPapers = { ...DEFAULT_PAPERS };
    }
}

// 保存用户数据到 localStorage

// ========================================================
// 云端自动静默同步与实时持久化引擎
// ========================================================
let cloudSyncTimer = null;
let lastCloudSyncPayload = null;
let isCloudKvBound = true;

function updateSyncIndicator(status, text) {
    const btn = document.getElementById('btn-cloud-sync');
    const txt = document.getElementById('cloud-sync-text');
    if (!btn || !txt) return;
    btn.className = 'btn btn-sm btn-cloud-sync ' + status;
    txt.innerText = text;
}

function buildSyncPayload() {
    return {
        userAnswers,
        multiSubmitted,
        examSubmitted,
        examRemainingTime,
        flaggedQuestions,
        questionTimeSpent,
        questionNotes,
        globalWrongBank,
        lastPaperId: currentPaperId,
        lastMode: currentMode,
        last_synced_at: new Date().toISOString()
    };
}

function triggerAutoCloudSync() {
    // 核心防覆盖锁：页面刚打开尚未从云端拉取完成前，绝不允许把新设备本地空数据推上云端覆盖！
    if (isAppBooting) return;
    if (cloudSyncTimer) clearTimeout(cloudSyncTimer);
    cloudSyncTimer = setTimeout(async () => {
        try {
            updateSyncIndicator('syncing', '同步中');
            const payload = buildSyncPayload();
            const jsonStr = JSON.stringify(payload);
            if (jsonStr === lastCloudSyncPayload && isCloudKvBound) {
                updateSyncIndicator('synced', '已同步');
                return;
            }
            const res = await fetch('/api/progress', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                cache: 'no-store',
                body: jsonStr
            });
            const resData = await res.json().catch(() => ({}));
            if (res.ok && resData.success && resData.kvBound !== false) {
                isCloudKvBound = true;
                lastCloudSyncPayload = jsonStr;
                updateSyncIndicator('synced', '已同步');
            } else if (resData.kvBound === false) {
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
    updateSyncIndicator('syncing', '同步中');
    try {
        // 先从云端拉取一次做双向合并，再推送最新全量数据，确保多设备互不覆盖
        await fetchCloudProgressOnBoot(true);
        const payload = buildSyncPayload();
        const jsonStr = JSON.stringify(payload);
        const res = await fetch('/api/progress', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            cache: 'no-store',
            body: jsonStr
        });
        const resData = await res.json().catch(() => ({}));
        if (res.ok && resData.success && resData.kvBound !== false) {
            isCloudKvBound = true;
            lastCloudSyncPayload = jsonStr;
            updateSyncIndicator('synced', '已同步');
            let totalAnsCnt = 0;
            for (let p in userAnswers) totalAnsCnt += Object.keys(userAnswers[p] || {}).length;
            const totalWrongCnt = getActiveWrongsList().length;
            alert(`🎉 多设备云端进度双向同步成功！\n当前云端已保存：${totalAnsCnt} 道作答记录、${totalWrongCnt} 道错题。`);
        } else if (resData.kvBound === false) {
            isCloudKvBound = false;
            updateSyncIndicator('offline', '仅本地');
            alert('⚠️ 当前 Cloudflare Worker 尚未绑定 KV 云数据库 (PROGRESS_KV)，数据仅保存在本机浏览器。\n请在 Cloudflare 控制台 -> gongkao -> Settings -> Bindings 中绑定变量名为 PROGRESS_KV 的 KV Namespace 即可开启全设备实时同步！');
        } else {
            updateSyncIndicator('offline', '同步失败');
            alert('⚠️ 云端同步暂时失败：' + (resData.error || '网络异常') + '，数据已安全保存在本地。');
        }
    } catch (e) {
        updateSyncIndicator('offline', '仅本地');
        alert('💡 当前为离线/本地模式，数据已安全保存在本机浏览器。');
    }
}

async function fetchCloudProgressOnBoot(silentSkipSave = false) {
    try {
        const res = await fetch('/api/progress?t=' + Date.now(), {
            method: 'GET',
            cache: 'no-store',
            headers: { 'Cache-Control': 'no-cache' }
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
        if (result.userAnswers || result.globalWrongBank || result.questionNotes) {
            let merged = false;
            if (result.userAnswers) {
                for (let pid in result.userAnswers) {
                    if (!userAnswers[pid]) userAnswers[pid] = {};
                    for (let q in result.userAnswers[pid]) {
                        if (!userAnswers[pid][q] || userAnswers[pid][q].length === 0) {
                            userAnswers[pid][q] = result.userAnswers[pid][q];
                            merged = true;
                        }
                    }
                }
            }
            if (result.multiSubmitted) {
                for (let pid in result.multiSubmitted) {
                    if (!multiSubmitted[pid]) multiSubmitted[pid] = {};
                    for (let q in result.multiSubmitted[pid]) {
                        if (!multiSubmitted[pid][q]) {
                            multiSubmitted[pid][q] = result.multiSubmitted[pid][q];
                            merged = true;
                        }
                    }
                }
            }
            if (result.examSubmitted) {
                for (let pid in result.examSubmitted) {
                    if (result.examSubmitted[pid] && !examSubmitted[pid]) {
                        examSubmitted[pid] = true;
                        merged = true;
                    }
                }
            }
            if (result.globalWrongBank) {
                for (let k in result.globalWrongBank) {
                    const cw = result.globalWrongBank[k];
                    if (!cw || !cw.qObj) continue;
                    if (!globalWrongBank[k]) {
                        globalWrongBank[k] = cw;
                        merged = true;
                    } else if ((cw.lastWrongTime || 0) > (globalWrongBank[k].lastWrongTime || 0)) {
                        globalWrongBank[k] = cw;
                        merged = true;
                    }
                }
            }
            if (result.flaggedQuestions) {
                for (let pid in result.flaggedQuestions) {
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
            if (result.questionTimeSpent) {
                for (let pid in result.questionTimeSpent) {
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
            if (!localHadData && result.lastPaperId && allPapers[result.lastPaperId]) {
                currentPaperId = result.lastPaperId;
                if (result.lastMode) currentMode = result.lastMode;
                merged = true;
            }
            if (merged) {
                // 只写本地 localStorage，不反向触发 POST 竞态
                try {
                    localStorage.setItem(STORAGE_KEY_DATA, JSON.stringify({
                        userAnswers, multiSubmitted, examSubmitted, examRemainingTime,
                        flaggedQuestions, questionTimeSpent, questionNotes,
                        lastPaperId: currentPaperId, lastMode: currentMode
                    }));
                    localStorage.setItem(STORAGE_KEY_WRONGS, JSON.stringify(globalWrongBank));
                } catch (e) {}
                initPaperSelector();
                updateWrongBadge();
                const sel = document.getElementById('paper-selector');
                if (sel) sel.value = currentPaperId;
                switchMode(currentMode);
            }
            lastCloudSyncPayload = JSON.stringify(buildSyncPayload());
        }
        updateSyncIndicator('synced', '已同步');
    } catch (e) {
        updateSyncIndicator('offline', '仅本地');
    }
}

function persistUserData() {
    try {
        const data = {
            userAnswers,
            multiSubmitted,
            examSubmitted,
            examRemainingTime,
            flaggedQuestions,
            questionTimeSpent,
            questionNotes,
            lastPaperId: currentPaperId,
            lastMode: currentMode
        };
        localStorage.setItem(STORAGE_KEY_DATA, JSON.stringify(data));
        localStorage.setItem(STORAGE_KEY_WRONGS, JSON.stringify(globalWrongBank));
        updateWrongBadge();
        triggerAutoCloudSync();
    } catch (e) {
        console.error('保存本地存储失败:', e);
    }
}

// 实时单题计时器
let liveQuestionTimer = null;

function startLiveQuestionTimer() {
    if (liveQuestionTimer) clearInterval(liveQuestionTimer);
    liveQuestionTimer = setInterval(tickCurrentQuestionTimer, 1000);
}

function stopLiveQuestionTimer() {
    if (liveQuestionTimer) {
        clearInterval(liveQuestionTimer);
        liveQuestionTimer = null;
    }
}

function isAnyModalOrDrawerOpen() {
    const ids = ['score-modal', 'paper-modal', 'card-draw-modal', 'pdf-export-modal'];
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

// 全局只注册一次页面可见性与焦点监听，严禁放在 stopLiveQuestionTimer 内重复注册
if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            stopLiveQuestionTimer();
        } else if (!isAnyModalOrDrawerOpen() && currentMode !== 'browse') {
            startLiveQuestionTimer();
        }
    });
}
if (typeof window !== 'undefined') {
    window.addEventListener('blur', () => {
        stopLiveQuestionTimer();
    });
    window.addEventListener('focus', () => {
        if (!isAnyModalOrDrawerOpen() && currentMode !== 'browse') {
            startLiveQuestionTimer();
        }
    });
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

    // 背题模式下无需计时（只用于刷题、模考、错题训练）
    if (currentMode === 'browse' || currentMode === 'wrong') {
        return;
    }

    const questions = getQuestions();
    if (!questions || questions.length === 0) return;
    if (currentQuestionIndex < 1 || currentQuestionIndex > questions.length) return;
    const q = questions[currentQuestionIndex - 1];
    if (!q) return;
    const s = q.serialNumber;

    // 核心修复：如果用户已经作答选完了，立刻停止计时！永久锁定该题作答实际耗时，不再继续跑秒
    if (isQuestionAnswered(q, currentPaperId)) {
        return;
    }

    if (!questionTimeSpent[currentPaperId]) {
        questionTimeSpent[currentPaperId] = {};
    }
    const cur = questionTimeSpent[currentPaperId][s] || 0;

    // 超过 5 分钟 (300 秒) 以上停止计时，不再增加时间
    if (cur >= 300) {
        return;
    }

    const nextTime = cur + 1;
    questionTimeSpent[currentPaperId][s] = nextTime;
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
    if (!questionTimeSpent[currentPaperId]) {
        questionTimeSpent[currentPaperId] = {};
    }
    questionTimeSpent[currentPaperId][serialNum] = 0;
    updateCircleDisplay(displayIdx, 0);

    // 如果此前已作答，点击重置计时同步清除作答，允许重新计时挑战
    if (userAnswers[currentPaperId] && userAnswers[currentPaperId][serialNum]) {
        delete userAnswers[currentPaperId][serialNum];
    }
    if (multiSubmitted[currentPaperId] && multiSubmitted[currentPaperId][serialNum]) {
        delete multiSubmitted[currentPaperId][serialNum];
    }
    persistUserData();
    renderQuestions();
    renderSheet();
}

function recordCurrentQuestionPace() {
    // 实时计时器已在内存中实时记录，无需额外重复调用
}

// 更新错题徽章数量
function updateWrongBadge() {
    const badge = document.getElementById('wrong-count-badge');
    if (!badge) return;
    const activeWrongs = Object.values(globalWrongBank).filter(item => !item.mastered);
    badge.innerText = activeWrongs.length;
}

// 试卷选择器
function initPaperSelector() {
    const sel = document.getElementById('paper-selector');
    if (!sel) return;
    sel.innerHTML = '';
    
    const groups = {
        '政治': { label: '🏛️ 政治理论题库', icon: '🏛️ ', options: [] },
        '公安': { label: '🛡️ 公安专业题库', icon: '🛡️ ', options: [] },
        '抽卡': { label: '🎲 极速抽卡专项', icon: '🎲 ', options: [] },
        '其他': { label: '📁 其他题库', icon: '📄 ', options: [] }
    };
    
    for (let id in allPapers) {
        const p = allPapers[id];
        let cat = p.category;
        if (p.isCardDraw) {
            cat = '抽卡';
        } else if (!cat) {
            if (id.includes('qs') || id.includes('sww') || id.includes('gsk') || p.name.includes('政治') || p.name.includes('求是') || p.name.includes('十五五')) {
                cat = '政治';
            } else if ((id.includes('29') || id.includes('30')) || p.name.includes('公安') || p.name.includes('警考')) {
                cat = '公安';
            } else {
                cat = '其他';
            }
        }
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

function switchPaper(paperId, resetScroll = true) {
    recordCurrentQuestionPace();
    stopSprintCountdown();
    stopTimer();
    if (!allPapers[paperId]) paperId = Object.keys(allPapers)[0];
    currentPaperId = paperId;
    currentQuestionIndex = 1;
    onlyWrongFilter = false;
    onlyFlagFilter = false;

    const paper = allPapers[paperId];
    document.getElementById('page-main-title').innerText = paper.name;
    document.getElementById('meta-total').innerText = `总题数：${paper.questions.length}题`;
    document.getElementById('meta-score').innerText = `满分：${paper.questions.length}分`;
    document.getElementById('paper-selector').value = paperId;

    if (!userAnswers[paperId]) userAnswers[paperId] = {};
    if (!multiSubmitted[paperId]) multiSubmitted[paperId] = {};
    if (!flaggedQuestions[paperId]) flaggedQuestions[paperId] = {};
    if (!questionTimeSpent[paperId]) questionTimeSpent[paperId] = {};
    if (examRemainingTime[paperId] === undefined) examRemainingTime[paperId] = 120 * 60;

    switchMode(currentMode);
    if (resetScroll) window.scrollTo({ top: 0, behavior: 'smooth' });
    activeQuestionEnterTime = Date.now();
    persistUserData();
}

// 获取当前上下文题目列表
let wrongCategoryFilter = 'all'; // 'all' | '政治' | '公安'

function isPoliticalQuestion(item) {
    if (!item) return false;
    const pid = item.paperId || (item.qObj && item.qObj.originPaperId) || '';
    if ((pid.includes('29') || pid.includes('30'))) return false;
    if (allPapers[pid] && allPapers[pid].category && allPapers[pid].category.includes('公安')) return false;
    return true;
}

function isSecurityQuestion(item) {
    if (!item) return false;
    const pid = item.paperId || (item.qObj && item.qObj.originPaperId) || '';
    if ((pid.includes('29') || pid.includes('30'))) return true;
    if (allPapers[pid] && allPapers[pid].category && allPapers[pid].category.includes('公安')) return true;
    return false;
}

function setWrongCategoryFilter(cat) {
    wrongCategoryFilter = cat;
    currentQuestionIndex = 1;
    renderQuestions();
    renderSheet();
    updateFocusCard(1, false);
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
    const s = q.serialNumber;
    if (currentMode === 'wrong') {
        const origPid = getOriginPaperId(q);
        const origS = getOriginSerial(q);
        return (questionTimeSpent[origPid] && questionTimeSpent[origPid][origS]) || 0;
    }
    return (questionTimeSpent[currentPaperId] && questionTimeSpent[currentPaperId][s]) || 0;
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
    return (q && q.originPaperId) ? q.originPaperId : currentPaperId;
}

function getOriginSerial(q) {
    return (q && q.originSerialNumber) ? q.originSerialNumber : (q ? q.serialNumber : 1);
}

function getActiveWrongsList() {
    return Object.values(globalWrongBank).filter(w => w && !w.mastered && w.qObj);
}

function removeWrongQuestion(uniqueKey, event) {
    if (event) event.stopPropagation();
    if (globalWrongBank[uniqueKey]) {
        globalWrongBank[uniqueKey].mastered = true;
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
        let wrongs = getActiveWrongsList();
        if (wrongCategoryFilter === '政治') {
            wrongs = wrongs.filter(w => isPoliticalQuestion(w));
        } else if (wrongCategoryFilter === '公安') {
            wrongs = wrongs.filter(w => isSecurityQuestion(w));
        }
        return wrongs.map((w, idx) => ({
            ...w.qObj,
            originPaperId: w.paperId || w.qObj.originPaperId || currentPaperId,
            originSerialNumber: w.serialNumber || w.qObj.originSerialNumber || w.qObj.serialNumber,
            wrongUniqueKey: w.id || `${w.paperId}_${w.serialNumber}`,
            serialNumber: idx + 1
        }));
    }
    return allPapers[currentPaperId]?.questions || [];
}

// 键盘监听（支持 A B C D、空格/方向键切题、F 键快速标记存疑）
function setupKeyboardListeners() {
    window.addEventListener('keydown', (e) => {
        // 允许所有系统级快捷键（如 Ctrl+C 复制、Ctrl+A 全选、Ctrl+V 粘贴、Cmd+C 等）正常工作，绝不拦截！
        if (e.ctrlKey || e.metaKey || e.altKey) return;

        if (document.getElementById('score-modal').style.display === 'flex') return;
        if (document.getElementById('paper-modal').style.display === 'flex') return;
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;

        const key = e.key.toUpperCase();
        const questions = getQuestions();
        const q = questions[currentQuestionIndex - 1];

        // F 键：切换当前题存疑标记
                if (key === 'F' && q) {
            e.preventDefault();
            toggleFlagQuestion(q.serialNumber);
            return;
        }
        if (key === 'M') {
            e.preventDefault();
            toggleCurrentScenarioDrawer();
            return;
        }
        if (e.key === 'Escape') {
            closeScenarioDrawer();
        }  // 空格键 / Enter键 处理（多选题优先触发确认作答）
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
function toggleFlagQuestion(serialNumber) {
    const q = getQuestionBySerialInCurrentView(serialNumber);
    const pid = q ? getOriginPaperId(q) : currentPaperId;
    const s = q ? getOriginSerial(q) : serialNumber;
    if (!flaggedQuestions[pid]) flaggedQuestions[pid] = {};
    flaggedQuestions[pid][s] = !flaggedQuestions[pid][s];
    persistUserData();
    renderQuestions();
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
            if (q.answerUrl) preloadSingleImage(q.answerUrl);
            if (q.pictureUrl) preloadSingleImage(q.pictureUrl);
            if (q.local_picture_path) preloadSingleImage(q.local_picture_path);
            if (q.materialImgUrl) preloadSingleImage(q.materialImgUrl);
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

    document.querySelectorAll('.question-item').forEach(el => el.classList.remove('active-focus'));
    document.querySelectorAll('.scenario-split-wrapper').forEach(el => el.classList.remove('has-active-focus'));
    const targetQ = document.getElementById('q-' + num);
    if (targetQ) {
        targetQ.classList.add('active-focus');
        const parentScenario = targetQ.closest('.scenario-split-wrapper');
        if (parentScenario) parentScenario.classList.add('has-active-focus');
        if (window.innerWidth <= 768) {
            // 只有当真正切换到另一道题时，才重置到顶部并播放左右滑入动画！同题点击绝不重置滚动！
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

    // 聚焦即启动实时单题计时
    startLiveQuestionTimer();
    const curQ = questions[num - 1];
    if (curQ && isQuestionAnswered(curQ, currentPaperId)) {
        stopSprintCountdown();
    } else {
        startSprintCountdown(num);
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

function switchMode(mode) {
    recordCurrentQuestionPace();
    stopAllTimersAndCountdowns();
    currentMode = mode;
    onlyWrongFilter = false;
    onlyFlagFilter = false;
    document.querySelectorAll('.mode-tab').forEach(b => b.classList.remove('active'));
    const activeTab = document.getElementById('tab-' + mode);
    if (activeTab) activeTab.classList.add('active');

    const toggleBtn = document.getElementById('btn-toggle-ans');
    const timerEl = document.getElementById('exam-timer');
    const examControls = document.getElementById('exam-controls');
    const modeText = document.getElementById('meta-mode-text');

    toggleBtn.style.display = 'inline-flex';

    if (mode === 'browse') {
        modeText.innerText = '背题';
        toggleBtn.disabled = false;
        toggleBtn.style.opacity = '1';
        setAnsToggleBtnText(browseShowAnswers ? '隐藏解析' : '显示解析');
        timerEl.style.display = 'none';
        examControls.style.display = 'none';
        hideShortcutBar();
        stopTimer();
    } else if (mode === 'exam') {
        modeText.innerText = '模考';
        timerEl.style.display = 'inline-block';
        examControls.style.display = 'block';
        showShortcutBarBriefly();
        if (!examSubmitted[currentPaperId]) {
            toggleBtn.disabled = true;
            toggleBtn.style.opacity = '0.6';
            setAnsToggleBtnText('🔒 答案锁定');
            startTimer();
        } else {
            toggleBtn.disabled = false;
            toggleBtn.style.opacity = '1';
            setAnsToggleBtnText(browseShowAnswers ? '隐藏解析' : '显示解析');
        }
    } else if (mode === 'practice') {
        modeText.innerText = '刷题';
        toggleBtn.disabled = false;
        toggleBtn.style.opacity = '1';
        setAnsToggleBtnText(browseShowAnswers ? '隐藏解析' : '显示解析');
        timerEl.style.display = 'none';
        examControls.style.display = 'block';
        showShortcutBarBriefly();
        stopTimer();
    } else if (mode === 'wrong') {
        modeText.innerText = '错题查看';
        toggleBtn.disabled = false;
        toggleBtn.style.opacity = '1';
        setAnsToggleBtnText(browseShowAnswers ? '隐藏解析' : '显示解析');
        timerEl.style.display = 'none';
        examControls.style.display = 'none';
        showShortcutBarBriefly();
        stopTimer();
    }

    renderQuestions();
    renderSheet();
    updateFocusCard(1, false);
    persistUserData();
}

// 快捷键提示条控制
let shortcutBarTimer = null;
function showShortcutBarBriefly() {
    const bar = document.getElementById('bottom-shortcut-bar');
    if (!bar) return;
    if (localStorage.getItem('hide_shortcuts_bar') === '1') return;

    bar.classList.remove('hidden');
    if (shortcutBarTimer) clearTimeout(shortcutBarTimer);
    shortcutBarTimer = setTimeout(() => {
        bar.classList.add('hidden');
    }, 5000);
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

// 计时器
function startTimer() {
    stopTimer();
    let sec = examRemainingTime[currentPaperId] || (120 * 60);
    examTimerInterval = setInterval(() => {
        if (sec <= 0) {
            submitExam();
            stopTimer();
            return;
        }
        sec--;
        examRemainingTime[currentPaperId] = sec;
        const mins = Math.floor(sec / 60);
        const secs = sec % 60;
        document.getElementById('exam-timer').innerText = 
            (mins < 10 ? '0' : '') + mins + ':' + (secs < 10 ? '0' : '') + secs;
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
    } else if (currentMode === 'wrong') {
        isEvaluated = browseShowAnswers; // 错题查看模式默认直接展示错题答案与解析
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
    if (isEvaluated) {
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

    let cardHtml = `<div class="question-item${statusClass}" id="q-${displayIdx}">`;
    
    // 50秒极速考场单题冲刺倒计时条 (仅抽卡考试模式显示)
    if (isSprintExam && displayIdx === currentQuestionIndex) {
        cardHtml += `
        <div class="sprint-countdown-bar" id="sprint-bar">
            <div class="sprint-info-row">
                <span style="font-size:12.5px; font-weight:700; color:#1e293b; display:flex; align-items:center; gap:4px;">
                    ⚡ 50秒极速考场冲刺
                </span>
                <span class="sprint-urgency-toast" id="sprint-urgency-toast" style="display:none;">⚠️ 仅剩 5 秒，请尽快确认！</span>
                <span class="sprint-timer-val" id="sprint-timer-text">${sprintRemainingSec}s</span>
            </div>
            <div class="sprint-progress-track">
                <div class="sprint-progress-fill" id="sprint-progress-fill" style="width: ${(sprintRemainingSec / 50) * 100}%;"></div>
            </div>
        </div>`;
    }

    cardHtml += `  <div class="q-header-bar">
                     <span class="q-num-badge">${displayIdx}. ${q.type_label}</span>
                     <div class="q-tools">
                        <div class="q-timer-wrapper">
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
                        </div>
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

    const stemPic = q.pictureUrl || q.local_picture_path;
    if (stemPic) {
        cardHtml += `<div class="stem-img-wrap" onclick="openImageLightbox('${stemPic}')"><img src="${stemPic}" class="q-pic zoomable-img" alt="题图"></div>`;
    }

    // 错题查看来源与状态指示
    const origPid = getOriginPaperId(q);
    const origSerial = getOriginSerial(q);
    const uniqueKey = q.wrongUniqueKey || `${origPid}_${origSerial}`;
    const wrongRecord = globalWrongBank[uniqueKey];
    if (currentMode === 'wrong') {
        const origPaperName = (allPapers[origPid] && allPapers[origPid].name) ? allPapers[origPid].name.replace(/2027年度?|2027年?|必刷100题|全量题库与答案/g, '').trim() : '题库';
        const wCount = wrongRecord ? wrongRecord.wrongCount : 1;
        cardHtml += `<div class="eliminate-streak-bar" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                        <span>📌 来源：<strong>${origPaperName} (第${origSerial}题)</strong> · 历史做错 <strong>${wCount}</strong> 次</span>
                        <button type="button" class="btn btn-sm" style="padding:2px 10px; font-size:12px; color:#16a34a; border-color:#86efac; background:#f0fdf4;" onclick="removeWrongQuestion('${uniqueKey}', event)">✓ 已掌握 (移出错题)</button>
                     </div>`;
    }

    // 选项渲染
    cardHtml += `<div class="options-group">`;
    const correctList = getCorrectList(q);

    (q.options || []).forEach(opt => {
        const optChar = opt.option;
        const optContent = opt.content;
        const isSelected = mySelected.includes(optChar);

        let rowClass = 'option-row';
        let checkBadge = '';

        if (currentMode === 'browse' || currentMode === 'wrong') {
            if (browseShowAnswers && correctList.includes(optChar)) {
                rowClass += ' correct-ans-highlight';
                checkBadge = '';
            }
        } else if (currentMode === 'exam') {
            if (isSelected) rowClass += ' selected';
            if (isSubmitted) {
                if (correctList.includes(optChar)) {
                    rowClass += ' correct-ans-highlight';
                    checkBadge = '';
                } else if (isSelected) {
                    rowClass += ' wrong-ans-highlight';
                    checkBadge = '';
                }
            }
        } else if (currentMode === 'practice' || currentMode === 'wrong') {
            if (isSelected) rowClass += ' selected';
            if (isEvaluated) {
                if (correctList.includes(optChar)) {
                    rowClass += ' correct-ans-highlight';
                    checkBadge = '';
                } else if (isSelected) {
                    rowClass += ' wrong-ans-highlight';
                    checkBadge = '';
                }
            }
        }

        const inputType = q.is_multi ? 'checkbox' : 'radio';
        const disabled = (currentMode === 'browse' || (currentMode === 'exam' && isSubmitted)) ? 'disabled' : '';

        cardHtml += `<div class="${rowClass}" onclick="handleOptionClick(${s}, '${optChar}', ${q.is_multi})">
                        <input type="${inputType}" class="option-input" name="opt-${s}" value="${optChar}" 
                            ${isSelected ? 'checked' : ''} ${disabled}>
                        <span class="opt-badge">${optChar}</span>
                        <span class="opt-text" style="flex:1;">${escapeHtml(optContent)}</span>
                        ${checkBadge}
                     </div>`;
    });
    cardHtml += `</div>`;

    // 1:1 复刻粉笔结果反馈条：正确答案 / 你的答案 / 答题时间
    if (((currentMode === 'practice' || currentMode === 'wrong') && isEvaluated) || (currentMode === 'exam' && isSubmitted)) {
        const userAnsStr = mySelected.sort().join('') || '未作答';
        const corrAns = q.correctOptions || q.official_answer || "";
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
            <div class="fenbi-res-item">
                <span class="fenbi-res-label">答题时间：</span>
                <span class="fenbi-res-val time">${timeCostSec}s</span>
            </div>
        </div>`;
    }

    // 多选题未确认提示
    if (q.is_multi && (currentMode === 'practice' || currentMode === 'wrong') && !isEvaluated) {
        const curSelectedStr = mySelected.sort().join('') || '未选择';
        cardHtml += `<div class="multi-action-bar">
                        <span>💡 [多选题] 可复选多个选项 (当前已选: <strong>${curSelectedStr}</strong>)。选好后点击确认：</span>
                        <button class="btn btn-sm btn-primary" onclick="event.stopPropagation(); submitMultiQuestion(${s})">✓ 确认作答并查看结果</button>
                     </div>`;
    } else if (q.is_multi && currentMode === 'exam' && !isSubmitted) {
        cardHtml += `<div class="multi-action-bar">
                        <span>💡 [多选题] 可复选多个选项。选好后可直接跳至下一题：</span>
                        <button class="btn btn-sm btn-primary" onclick="nextQuestion()">选好下一题 ➡</button>
                     </div>`;
    }

    // 答案与深度解析专区（轻量扁平化布局，消除多层套盒嵌套）
    if (isEvaluated) {
        const stdAns = q.correctOptions || q.official_answer || "";
        const rawExplanation = (q.answerExplanation || q.official_analysis || q.cleanExplanation || "").trim();
        const hasTranscript = !!(q.video_transcript && q.video_transcript.trim());
        // 判断文字解析是否仅是“详见名师板书考点批注图示”等简短占位模板
        const isBoilerplate = rawExplanation.includes('详见名师板书') || rawExplanation.includes('随堂板书') || (hasTranscript && rawExplanation.length < 80);

        let bodyHtml = '';

        if (hasTranscript) {
            bodyHtml += `
                <div class="video-transcript-box">
                    <div class="video-transcript-header">
                        <span style="font-size:15px;">🎙️</span>
                        <span class="video-transcript-title">名师原声精讲 · 常识推导与命题拆解</span>
                        <span class="transcript-tag">去噪精讲·原汁原味</span>
                    </div>
                    <div class="video-transcript-content">${formatTranscriptHtml(q.video_transcript)}</div>
                </div>`;
            // 仅在存在实质性官方额外文字解析时展示，消除多余冗余占位文本
            if (rawExplanation && !isBoilerplate) {
                bodyHtml += `<div class="explanation-text" style="margin-top:10px;">${rawExplanation}</div>`;
            }
        } else if (rawExplanation) {
            bodyHtml += `<div class="explanation-text">${rawExplanation}</div>`;
        } else {
            bodyHtml += '<div class="explanation-text text-muted">暂无文字解析</div>';
        }

        if (q.answerUrl) {
            const loadAttr = (displayIdx === currentQuestionIndex) ? 'eager' : 'lazy';
            bodyHtml += `<div class="analysis-img-wrap" onclick="openImageLightbox('${q.answerUrl}')">
                <img src="${q.answerUrl}" class="q-pic" alt="解析讲义配图" loading="${loadAttr}" decoding="async">
            </div>`;
        }

        cardHtml += `<div class="analysis-box">
                        <div class="analysis-header-fenbi">
                            <div class="analysis-title-group">
                                <span class="bulb-icon">💡</span>
                                <strong>试题深度解析</strong>
                            </div>
                            <div class="analysis-std-ans">
                                <span>标准答案</span>
                                <strong>${stdAns}</strong>
                            </div>
                        </div>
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

// 主试题列表渲染（全量支持粉笔经典左右分屏）
function renderQuestions() {
    const container = document.getElementById('questions-list');
    const questions = getQuestions();
    const curPaperAns = userAnswers[currentPaperId] || {};
    const isSubmitted = !!examSubmitted[currentPaperId];
    const curFlags = flaggedQuestions[currentPaperId] || {};
    const curTimes = questionTimeSpent[currentPaperId] || {};

    // 错题查看顶部：分类筛选切换条 (全部 / 政治 / 公安)
    let wrongHeaderHtml = '';
    if (currentMode === 'wrong') {
        const allWrongs = getActiveWrongsList();
        const polCount = allWrongs.filter(w => isPoliticalQuestion(w)).length;
        const secCount = allWrongs.filter(w => isSecurityQuestion(w)).length;
        const totalCount = allWrongs.length;

        wrongHeaderHtml = `
        <div class="wrong-filter-bar">
            <button class="wrong-filter-tab ${wrongCategoryFilter === 'all' ? 'active' : ''}" onclick="setWrongCategoryFilter('all')">
                全部错题 (${totalCount})
            </button>
            <button class="wrong-filter-tab ${wrongCategoryFilter === '政治' ? 'active' : ''}" onclick="setWrongCategoryFilter('政治')">
                🏛️ 政治错题 (${polCount})
            </button>
            <button class="wrong-filter-tab ${wrongCategoryFilter === '公安' ? 'active' : ''}" onclick="setWrongCategoryFilter('公安')">
                🛡️ 公安错题 (${secCount})
            </button>
        </div>`;
    }

    if (questions.length === 0) {
        if (currentMode === 'wrong') {
            const catName = wrongCategoryFilter === '政治' ? '政治理论' : (wrongCategoryFilter === '公安' ? '公安专业' : '全部');
            container.innerHTML = wrongHeaderHtml + `<div style="text-align:center; padding:50px 20px; color:#64748b; font-size:15px; background:#fff; border-radius:12px; margin:16px 0;">
                <div style="font-size:36px; margin-bottom:10px;">🎉</div>
                <strong>当前暂无【${catName}】错题记录！</strong>
                <p style="font-size:13px; color:#94a3b8; margin:6px 0 0 0;">请在刷题或模拟考试中作答，做错的题目会自动沉淀在此处供随时查看复习。</p>
            </div>`;
            return;
        }
    }

    const filtered = [];
    questions.forEach((q, idx) => {
        const s = q.serialNumber;
        if (onlyWrongFilter && checkIsCorrect(q)) return;
        if (onlyFlagFilter && !curFlags[s]) return;
        filtered.push({ q, displayIdx: idx + 1 });
    });

    let html = '';
    let i = 0;

    while (i < filtered.length) {
        const item = filtered[i];
        const q = item.q;
        const s = q.serialNumber;
        const displayIdx = item.displayIdx;

        // 大题模块标题（根据试卷题型动态判断，避免单选题专项卷错误出现多选/情境题分段）
        if (currentMode !== 'wrong') {
            const paper = allPapers[currentPaperId];
            const hasMultipleTypes = paper && paper.questions && paper.questions.some(item => item.is_multi || item.materialName);

            if (hasMultipleTypes) {
                // 综合题型试卷（如公安专业科目：单选50 + 多选20 + 情境30）
                if (s === 1) {
                    html += '<div class="section-header">第一部分：单项选择题（共50题，每题1分）</div>';
                } else if (s === 51) {
                    html += '<div class="section-header">第二部分：多项选择题（共20题，每题1分，多选、少选、错选均不得分）</div>';
                } else if (s === 71) {
                    const isSplit = scenarioLayoutMode === 'split';
                    html += `<div class="section-header" style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px;">
                                <span>第三部分：情境分析题（共30题）</span>
                                <button type="button" class="btn-scenario-layout-toggle ${isSplit ? 'active' : ''}" onclick="toggleScenarioLayoutMode()">
                                    ${isSplit ? '◫ 切回上下全宽' : '◫ 宽屏左右分屏'}
                                </button>
                             </div>`;
                }
            } else {
                // 纯单选题专项卷（如政治理论各卷：全卷均为单项选择题）
                if (i === 0) {
                    html += `<div class="section-header">单项选择题专项（全卷共${paper ? paper.questions.length : 100}题 · 每题1分）</div>`;
                }
            }
        }

        // 情境分析题：默认上下全宽大图布局 (layout-stack)，支持一键切换宽屏左右分屏 (layout-split)
        if (q.materialName) {
            const currentMaterial = q.materialName;
            const matImgs = [];
            if (Array.isArray(q.materialImgUrls)) {
                q.materialImgUrls.forEach(u => { if (u && !matImgs.includes(u)) matImgs.push(u); });
            }
            if (q.materialImgUrl && !matImgs.includes(q.materialImgUrl)) {
                matImgs.push(q.materialImgUrl);
            }
            const groupItems = [];

            // 收集属于同一材料的所有子题目
            while (i < filtered.length && filtered[i].q.materialName === currentMaterial) {
                groupItems.push(filtered[i]);
                i++;
            }

            const startNum = groupItems[0].displayIdx;
            const endNum = groupItems[groupItems.length - 1].displayIdx;
            const matId = `mat-text-${startNum}`;
            const isSplit = scenarioLayoutMode === 'split';
            const layoutCls = isSplit ? 'layout-split' : 'layout-stack';
            const groupHasActive = groupItems.some(gi => gi.displayIdx === currentQuestionIndex);

            const matImgsHtml = matImgs.length > 0 ? `
                <div class="material-imgs-gallery">
                    ${matImgs.map((imgSrc, idx) => `
                        <div class="material-img-wrap" onclick="openImageLightbox('${imgSrc}')">
                            <img src="${imgSrc}" class="zoomable-img" alt="情境配图${idx + 1}" loading="lazy">
                        </div>
                    `).join('')}
                </div>` : '';

            html += `<div class="scenario-split-wrapper ${layoutCls}${groupHasActive ? ' has-active-focus' : ''}" id="scenario-group-${startNum}-${endNum}">
                        <!-- 情境材料栏 -->
                        <div class="scenario-material-col" id="material-col-${startNum}">
                            <div class="material-col-header">
                                <div class="material-title-badge">
                                    <span>📑</span>
                                    <strong>情境材料</strong>
                                    <span class="material-range-pill">第 ${startNum}–${endNum} 题</span>
                                </div>
                                <div class="material-tools">
                                    <button type="button" class="btn-tool-pill" onclick="adjustMaterialZoom(1)" title="放大字号">A+</button>
                                    <button type="button" class="btn-tool-pill" onclick="adjustMaterialZoom(-1)" title="缩小字号">A-</button>
                                    <button type="button" class="btn-tool-pill" onclick="toggleMaterialCollapse('${matId}', this)" title="收起或展开材料">收起</button>
                                    <button type="button" class="btn-tool-pill btn-tool-split ${isSplit ? 'active' : ''}" onclick="toggleScenarioLayoutMode()" title="切换上下全宽 / 宽屏分屏">
                                        ${isSplit ? '◫ 上下全宽' : '◫ 宽屏分屏'}
                                    </button>
                                </div>
                            </div>
                            <div class="material-col-body" id="${matId}" style="font-size:${materialFontSize}px;">
                                <div class="material-text-content">${escapeHtml(currentMaterial)}</div>
                                ${matImgsHtml}
                            </div>
                        </div>

                        <!-- 对应子题目栏 -->
                        <div class="scenario-questions-col">
                            <div class="scenario-sub-nav">
                                <span class="sub-nav-label">本组题目：</span>
                                <div class="sub-nav-pills">
                                    ${groupItems.map(gi => `
                                        <a href="#q-${gi.displayIdx}" class="sub-nav-pill ${gi.displayIdx === currentQuestionIndex ? 'active' : ''}" 
                                           data-idx="${gi.displayIdx}" onclick="updateFocusCard(${gi.displayIdx}, true)">
                                           第${gi.displayIdx}题
                                        </a>
                                    `).join('')}
                                </div>
                            </div>
                            ${groupItems.map(gi => renderSingleQuestionCard(gi.q, gi.displayIdx, curPaperAns, isSubmitted, curFlags, curTimes)).join('')}
                        </div>
                     </div>`;
        } else {
            // 普通单题（Q1-Q70）
            html += renderSingleQuestionCard(q, displayIdx, curPaperAns, isSubmitted, curFlags, curTimes);
            i++;
        }
    }

    container.innerHTML = (currentMode === 'wrong' ? wrongHeaderHtml : '') + html;
    applyScenarioSplitRatio();
}


// 渲染答题卡
function renderSheet() {
    const grid = document.getElementById('sheet-grid');
    const legendCorrect = document.getElementById('legend-correct');
    const legendWrong = document.getElementById('legend-wrong');
    const questions = getQuestions();
    const curPaperAns = userAnswers[currentPaperId] || {};
    const curFlags = flaggedQuestions[currentPaperId] || {};
    const isSubmitted = !!examSubmitted[currentPaperId];

    const showGrading = (currentMode === 'exam' && isSubmitted) || currentMode === 'practice' || currentMode === 'wrong';
    legendCorrect.style.display = showGrading ? 'inline-block' : 'none';
    legendWrong.style.display = showGrading ? 'inline-block' : 'none';

    let html = '';
    questions.forEach((q, idx) => {
        const s = q.serialNumber;
        const displayIdx = idx + 1;
        const myAns = getEffectiveAnsForQuestion(q);
        let cls = 'sheet-btn';
        let subText = '';

        if (displayIdx === currentQuestionIndex) cls += ' current-active';
        if (getEffectiveFlagForQuestion(q)) cls += ' flagged';
        const noteObj = getEffectiveNoteForQuestion(q);
        const hasNotes = !!((noteObj.tags && noteObj.tags.length > 0) || (noteObj.note && noteObj.note.trim()));
        if (hasNotes) cls += ' has-notes';

        if (currentMode === 'browse' || currentMode === 'wrong') {
            if (browseShowAnswers) subText = q.correctOptions || q.official_answer || "";
        } else {
            if (myAns.length > 0) {
                cls += ' done';
                subText = myAns.sort().join('');
            }
            let isItemEvaluated = false;
        if (currentMode === 'browse') isItemEvaluated = browseShowAnswers;
        else if (currentMode === 'exam') isItemEvaluated = isSubmitted;
        else if (currentMode === 'practice' || currentMode === 'wrong') {
            isItemEvaluated = (!q.is_multi ? myAns.length > 0 : !!(multiSubmitted[currentPaperId] && multiSubmitted[currentPaperId][s]));
        }

        if (showGrading && isItemEvaluated) {
            if (checkIsCorrect(q)) {
                cls += ' correct';
            } else {
                cls += ' wrong';
            }
        }
        }

        html += `<a href="#q-${displayIdx}" class="${cls}" data-idx="${displayIdx}" onclick="updateFocusCard(${displayIdx}, true)">
                    <span>${displayIdx}</span>
                    <span class="sheet-sub-ans">${subText}</span>
                 </a>`;
    });
    grid.innerHTML = html;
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
    if (!multiSubmitted[currentPaperId]) multiSubmitted[currentPaperId] = {};

    const curPaperAns = userAnswers[currentPaperId];
    if (!curPaperAns[serialNumber]) curPaperAns[serialNumber] = [];

    if (!isMulti) {
        curPaperAns[serialNumber] = [optChar];

        if (!questionTimeSpent[currentPaperId]) questionTimeSpent[currentPaperId] = {};
        if (!questionTimeSpent[currentPaperId][serialNumber]) {
            questionTimeSpent[currentPaperId][serialNumber] = 1;
            updateCircleDisplay(currentQuestionIndex, 1);
        }

        stopSprintCountdown();
        stopLiveQuestionTimer();
        const isRight = checkIsCorrect(q);
        updateWrongRecord(q, isRight);

        persistUserData();
        renderQuestions();
        renderSheet();
        updateMobileUI();

        const isFlagged = !!(flaggedQuestions[currentPaperId] && flaggedQuestions[currentPaperId][serialNumber]);
        if (currentMode === 'exam') {
            setTimeout(() => { nextQuestion(); }, 220);
        } else if (currentMode === 'practice' || currentMode === 'wrong' || (allPapers[currentPaperId] && allPapers[currentPaperId].isCardDraw)) {
            if (isRight) {
                if (autoJumpOnCorrect && !isFlagged) {
                    setTimeout(() => { nextQuestion(); }, 280);
                }
            }
        }
    } else {
        if ((currentMode === 'practice' || currentMode === 'wrong') && multiSubmitted[currentPaperId] && multiSubmitted[currentPaperId][serialNumber]) {
            return;
        }

        const idx = curPaperAns[serialNumber].indexOf(optChar);
        if (idx >= 0) {
            curPaperAns[serialNumber].splice(idx, 1);
        } else {
            curPaperAns[serialNumber].push(optChar);
        }

        persistUserData();
        renderQuestions();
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
    if (!multiSubmitted[currentPaperId]) multiSubmitted[currentPaperId] = {};
    const curPaperAns = userAnswers[currentPaperId];
    const mySelected = curPaperAns[serialNumber] || [];

    if (mySelected.length === 0) {
        alert('多选题请至少选择一个选项后再确认！');
        return;
    }

    multiSubmitted[currentPaperId][serialNumber] = true;
    stopSprintCountdown();
    stopLiveQuestionTimer();
    if (!questionTimeSpent[currentPaperId]) questionTimeSpent[currentPaperId] = {};
    if (!questionTimeSpent[currentPaperId][serialNumber]) {
        questionTimeSpent[currentPaperId][serialNumber] = 1;
        updateCircleDisplay(currentQuestionIndex, 1);
    }

    const isRight = checkIsCorrect(q);
    updateWrongRecord(q, isRight);
    persistUserData();
    renderQuestions();
    renderSheet();
    updateMobileUI();

    const isFlagged = !!(flaggedQuestions[currentPaperId] && flaggedQuestions[currentPaperId][serialNumber]);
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
    persistUserData();
    renderQuestions();
    renderSheet();
    updateFocusCard(displayIdx, false);
}

// 错题记录更新（始终归属到原试卷 ID 与原题号，杜绝抽卡产生幽灵重复错题）
function updateWrongRecord(q, isRight) {
    const origPid = getOriginPaperId(q);
    const origSerial = getOriginSerial(q);
    const uniqueKey = q.wrongUniqueKey || `${origPid}_${origSerial}`;
    if (!isRight) {
        const cleanQObj = { ...q, serialNumber: origSerial, originPaperId: origPid, originSerialNumber: origSerial };
        delete cleanQObj.wrongUniqueKey;
        if (!globalWrongBank[uniqueKey]) {
            globalWrongBank[uniqueKey] = {
                id: uniqueKey,
                paperId: origPid,
                serialNumber: origSerial,
                qObj: cleanQObj,
                wrongCount: 0,
                correctStreak: 0,
                mastered: false,
                lastWrongTime: Date.now()
            };
        }
        globalWrongBank[uniqueKey].wrongCount++;
        globalWrongBank[uniqueKey].correctStreak = 0;
        globalWrongBank[uniqueKey].mastered = false;
        globalWrongBank[uniqueKey].lastWrongTime = Date.now();
    } else {
        if (globalWrongBank[uniqueKey]) {
            globalWrongBank[uniqueKey].correctStreak = (globalWrongBank[uniqueKey].correctStreak || 0) + 1;
        }
    }
}

// 工具函数
function getCorrectList(q) {
    const ans = q.correctOptions || q.official_answer || '';
    return ans.replace(/[^A-Za-z]/g, '').split('');
}

function checkIsCorrect(q) {
    const mySelected = getEffectiveAnsForQuestion(q);
    const user = mySelected.slice().sort().join('');
    const correct = getCorrectList(q).sort().join('');
    return user.length > 0 && user === correct;
}

// 交卷与做题诊断
function submitExam() {
    recordCurrentQuestionPace();
    const questions = getQuestions();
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
    let slowCount = 0;
    let flagTotal = 0;
    let flagCorrect = 0;

    questions.forEach(q => {
        const isRight = checkIsCorrect(q);
        if (isRight) correctCount++;
        // 错题维护
        updateWrongRecord(q, isRight);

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

    const score = correctCount;
    const wrongCount = questions.length - correctCount;
    const rate = Math.round((correctCount / questions.length) * 100);
    const totalSecs = (120 * 60) - (examRemainingTime[currentPaperId] || 0);
    const avgSecs = Math.round(totalSecs / questions.length);

    document.getElementById('modal-score').innerText = score;
    document.getElementById('modal-correct').innerText = correctCount;
    document.getElementById('modal-wrong').innerText = wrongCount;
    document.getElementById('modal-rate').innerText = rate + '%';

    document.getElementById('modal-pace-avg').innerText = `${totalSecs}秒 (平均 ${avgSecs}秒/题)`;
    document.getElementById('modal-pace-slow').innerText = `${slowCount} 题 (用时偏长需警惕)`;
    document.getElementById('modal-flag-stat').innerText = `${flagTotal} 题 (蒙对 ${flagCorrect} / 答错 ${flagTotal - flagCorrect})`;

    document.getElementById('score-modal').style.display = 'flex';
    document.getElementById('btn-filter-wrong').style.display = 'block';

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
    btn.innerText = onlyWrongFilter ? '👀 查看全部题目' : '❌ 只看错题';
    renderQuestions();
}

function toggleOnlyFlagged() {
    onlyFlagFilter = !onlyFlagFilter;
    onlyWrongFilter = false;
    const btn = document.getElementById('btn-filter-flag');
    btn.innerText = onlyFlagFilter ? '👀 查看全部题目' : '🚩 只看标记存疑题';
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
    document.getElementById('btn-filter-wrong').innerText = '👀 查看全部题目';
    renderQuestions();
}

// 清空当前试卷作答
function resetExamAnswers() {
    if (!confirm('确定要清空当前试卷的所有作答记录并重新开始吗？')) return;
    userAnswers[currentPaperId] = {};
    flaggedQuestions[currentPaperId] = {};
    questionTimeSpent[currentPaperId] = {};
    examSubmitted[currentPaperId] = false;
    examRemainingTime[currentPaperId] = 120 * 60;
    onlyWrongFilter = false;
    onlyFlagFilter = false;
    document.getElementById('btn-filter-wrong').style.display = 'none';
    if (currentMode === 'exam') startTimer();
    persistUserData();
    renderQuestions();
    renderSheet();
    updateFocusCard(1, true);
}

// 试卷管理 Modal

  
// 粉笔式情境材料分屏控制逻辑
let scenarioSplitRatio = localStorage.getItem('scenario_split_ratio') || '4:6';
let scenarioLayoutMode = localStorage.getItem('scenario_layout_mode') || 'stack'; // 'stack'(默认上下全宽) | 'split'(宽屏左右分屏)

function toggleScenarioLayoutMode() {
    scenarioLayoutMode = (scenarioLayoutMode === 'split') ? 'stack' : 'split';
    localStorage.setItem('scenario_layout_mode', scenarioLayoutMode);
    applyScenarioLayoutMode();
    renderQuestions();
    updateFocusCard(currentQuestionIndex, false);
}

function applyScenarioLayoutMode() {
    const hasScenario = !!document.querySelector('.scenario-split-wrapper');
    if (scenarioLayoutMode === 'split' && window.innerWidth > 768 && hasScenario) {
        document.body.classList.add('scenario-wide-split');
    } else {
        document.body.classList.remove('scenario-wide-split');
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
    applyScenarioSplitRatio();
}

function applyScenarioSplitRatio() {
    applyScenarioLayoutMode();
    const root = document.documentElement;
    if (!root || !root.style) return;
    if (scenarioSplitRatio === '5:5') {
        root.style.setProperty('--scenario-split-left', '50%');
        root.style.setProperty('--scenario-split-right', '50%');
    } else if (scenarioSplitRatio === '6:4') {
        root.style.setProperty('--scenario-split-left', '58%');
        root.style.setProperty('--scenario-split-right', '42%');
    } else {
        root.style.setProperty('--scenario-split-left', '46%');
        root.style.setProperty('--scenario-split-right', '54%');
    }
    document.querySelectorAll('.split-ratio-btn').forEach(b => {
        const r = b.getAttribute ? b.getAttribute('data-ratio') : (b.dataset ? b.dataset.ratio : null);
        if (b.classList && b.classList.toggle) b.classList.toggle('active', r === scenarioSplitRatio);
    });
}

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


  function openPaperManagerModal() {
    stopAllTimersAndCountdowns();
    document.getElementById('paper-modal').style.display = 'flex';
}
function closePaperModal() {
    document.getElementById('paper-modal').style.display = 'none';
}

// 导入试卷 JSON
function handleFileUpload(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const imported = JSON.parse(e.target.result);
            let newPaperId = 'paper_' + Date.now();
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

            questions.forEach((q, idx) => {
                if (!q.serialNumber) q.serialNumber = idx + 1;
                const ans = q.correctOptions || q.official_answer || '';
                q.is_multi = ans.length > 1 && ans !== 'None';
                if (!q.type_label) {
                    q.type_label = q.is_multi ? '多选题' : '单选题';
                }
            });

            allPapers[newPaperId] = {
                id: newPaperId,
                name: newPaperName,
                total: questions.length,
                questions: questions
            };

            localStorage.setItem(STORAGE_KEY_PAPERS, JSON.stringify(allPapers));
            initPaperSelector();
            switchPaper(newPaperId, true);
            closePaperModal();
            alert(`🎉 成功导入试卷《${newPaperName}》，共 ${questions.length} 道题目！`);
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

function exportWrongQuestionsJSON() {
    const activeWrongs = Object.values(globalWrongBank).filter(w => !w.mastered);
    if (activeWrongs.length === 0) {
        alert('当前全局错题库暂无未消灭的错题，无需导出！');
        return;
    }
    const exportData = {
        name: `公安科目全局错题集（待斩${activeWrongs.length}题）`,
        total: activeWrongs.length,
        questions: activeWrongs.map(w => w.qObj)
    };
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(exportData, null, 2));
    const dlAnchor = document.createElement('a');
    dlAnchor.setAttribute("href", dataStr);
    dlAnchor.setAttribute("download", `公安科目全局错题集_${Date.now()}.json`);
    dlAnchor.click();
}

// 题干多项子要点（①②③④等）结构化智能排版
function formatQuestionStem(qOrText, isEvaluated = false) {
    let rawText = '';
    let judgments = null;
    if (typeof qOrText === 'object' && qOrText !== null) {
        rawText = qOrText.name || qOrText.stem || '';
        judgments = qOrText.item_judgments || null;
    } else {
        rawText = qOrText || '';
    }
    if (!rawText) return '';

    // 检测是否含有圆圈序号 ①-⑩ 或 带括号序号 (1)-(9) / （1）-（9）
    const itemMarkerRegex = /([①②③④⑤⑥⑦⑧⑨⑩]|\([1-9]\)|（[1-9]）)/g;
    const firstMatch = rawText.search(itemMarkerRegex);
    if (firstMatch !== -1) {
        const intro = rawText.substring(0, firstMatch).trim();
        const pointsPart = rawText.substring(firstMatch);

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
            html += `<div class="stem-intro">${escapeHtml(intro).replace(/\n/g, '<br>')}</div>`;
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
                        `  <span class="stem-point-text">${escapeHtml(it.content)}${markHtml}</span>` +
                        `</div>`;
            });
            html += `</div>`;
        }
        return html;
    }

    return escapeHtml(rawText).replace(/\n/g, '<br>');
}

function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, "&amp;")
              .replace(/</g, "&lt;")
              .replace(/>/g, "&gt;")
              .replace(/"/g, "&quot;")
              .replace(/'/g, "&#039;");
}

// 导出与打印 PDF 控制（全面支持版本一自测卷与版本二精析卷）
let currentExportTab = 'v1';

function switchExportVersionTab(ver) {
    currentExportTab = ver;
    const btnV1 = document.getElementById('tab-btn-v1');
    const btnV2 = document.getElementById('tab-btn-v2');
    const paneV1 = document.getElementById('export-pane-v1');
    const paneV2 = document.getElementById('export-pane-v2');

    if (ver === 'v1') {
        btnV1.style.color = '#2563eb';
        btnV1.style.borderBottom = '2.5px solid #2563eb';
        btnV2.style.color = '#64748b';
        btnV2.style.borderBottom = '2.5px solid transparent';
        paneV1.style.display = 'block';
        paneV2.style.display = 'none';
    } else {
        btnV2.style.color = '#16a34a';
        btnV2.style.borderBottom = '2.5px solid #16a34a';
        btnV1.style.color = '#64748b';
        btnV1.style.borderBottom = '2.5px solid transparent';
        paneV1.style.display = 'none';
        paneV2.style.display = 'block';
    }
}

const PAPER_EXPORT_DOCS = {
    'paper_gsk100': {
        v1Pdf:  { href: 'papers/docs/政治/2027国省考历年精选100题(纯试卷自测版).pdf', name: '2027国省考历年精选100题(纯试卷自测版).pdf' },
        v1Docx: { href: 'papers/docs/政治/2027国省考历年精选100题(纯试卷自测版).docx', name: '2027国省考历年精选100题(纯试卷自测版).docx' },
        v2Pdf:  { href: 'papers/docs/政治/2027国省考历年精选100题答案与解析(含配图讲义版).pdf', name: '2027国省考历年精选100题答案与解析(含配图讲义版).pdf' },
        v2Docx: { href: 'papers/docs/政治/2027国省考历年精选100题答案与解析(含配图讲义版).docx', name: '2027国省考历年精选100题答案与解析(含配图讲义版).docx' }
    },
    'paper_29': {
        v1Pdf:  { href: 'papers/docs/公安/2027年度公安专业科目模拟卷（一）(纯试卷自测版).pdf', name: '2027年度公安专业科目模拟卷（一）(纯试卷自测版).pdf' },
        v1Docx: { href: 'papers/docs/公安/2027年度公安专业科目模拟卷（一）(纯试卷自测版).docx', name: '2027年度公安专业科目模拟卷（一）(纯试卷自测版).docx' },
        v2Pdf:  { href: 'papers/docs/公安/2027年度公安专业科目模拟卷（一）答案与解析(含配图完整版).pdf', name: '2027年度公安专业科目模拟卷（一）答案与解析(含配图完整版).pdf' },
        v2Docx: { href: 'papers/docs/公安/2027年度公安专业科目模拟卷（一）答案与解析(含配图完整版).docx', name: '2027年度公安专业科目模拟卷（一）答案与解析(含配图完整版).docx' }
    },
    'paper_30': {
        v1Pdf:  { href: 'papers/docs/公安/2027年警考通公安院校人民警察招录考试模拟卷（二）.pdf', name: '2027年警考通公安院校人民警察招录考试模拟卷（二）.pdf' },
        v1Docx: null,
        v2Pdf:  { href: 'papers/docs/公安/2027年警考通公安院校人民警察招录考试模拟卷（二）.pdf', name: '2027年警考通公安院校人民警察招录考试模拟卷（二）.pdf' },
        v2Docx: null
    },
    'paper_zj2026': {
        v1Pdf:  { href: 'papers/docs/公安/2026年浙江省考公安专业科目真题（回忆版）.pdf', name: '2026年浙江省考公安专业科目真题（回忆版）.pdf' },
        v1Docx: null,
        v2Pdf:  { href: 'papers/docs/公安/2026年浙江省考公安专业科目真题（回忆版）.pdf', name: '2026年浙江省考公安专业科目真题（回忆版）.pdf' },
        v2Docx: null
    },
    'paper_zj2025': {
        v1Pdf:  { href: 'papers/docs/公安/2025年浙江省考公安专业科目真题（回忆版）.pdf', name: '2025年浙江省考公安专业科目真题（回忆版）.pdf' },
        v1Docx: null,
        v2Pdf:  { href: 'papers/docs/公安/2025年浙江省考公安专业科目真题（回忆版）.pdf', name: '2025年浙江省考公安专业科目真题（回忆版）.pdf' },
        v2Docx: null
    }
};

function bindExportBtn(el, docObj) {
    if (!el) return;
    if (docObj && docObj.href) {
        el.href = docObj.href;
        el.download = docObj.name;
        el.style.display = 'inline-flex';
    } else {
        el.href = '#';
        el.style.display = 'none';
    }
}

function openPdfExportModal() {
    stopAllTimersAndCountdowns();
    const modal = document.getElementById('pdf-export-modal');
    if (!modal) return;

    const docs = PAPER_EXPORT_DOCS[currentPaperId] || {};
    bindExportBtn(document.getElementById('btn-v1-pdf'), docs.v1Pdf);
    bindExportBtn(document.getElementById('btn-v1-docx'), docs.v1Docx);
    bindExportBtn(document.getElementById('btn-v2-pdf'), docs.v2Pdf);
    bindExportBtn(document.getElementById('btn-v2-docx'), docs.v2Docx);

    generatePrintAnswerTable();
    switchExportVersionTab(currentExportTab);
    modal.style.display = 'flex';
}

function closePdfExportModal() {
    const modal = document.getElementById('pdf-export-modal');
    if (modal) modal.style.display = 'none';
}

function generatePrintAnswerTable() {
    const container = document.getElementById('print-ak-table-placeholder');
    if (!container) return;

    const questions = getQuestions();
    if (!questions || questions.length === 0) return;

    let tblHtml = '<table class="print-ak-table">';
    const total = questions.length;
    const cols = 10;
    const groups = Math.ceil(total / (cols * 2)); // 每大组放 20 题 (两排)

    for (let g = 0; g < groups; g++) {
        // 第一排：题号 1-10
        tblHtml += '<tr>';
        for (let c = 0; c < cols; c++) {
            const num = g * 20 + c + 1;
            tblHtml += `<th>${num <= total ? num : ''}</th>`;
        }
        tblHtml += '</tr><tr>';
        // 第一排对应答案
        for (let c = 0; c < cols; c++) {
            const num = g * 20 + c + 1;
            const q = questions[num - 1];
            tblHtml += `<td>${q ? (q.correctOptions || q.official_answer || '') : ''}</td>`;
        }
        tblHtml += '</tr>';

        // 第二排：题号 11-20
        tblHtml += '<tr>';
        for (let c = 0; c < cols; c++) {
            const num = g * 20 + cols + c + 1;
            tblHtml += `<th>${num <= total ? num : ''}</th>`;
        }
        tblHtml += '</tr><tr>';
        // 第二排对应答案
        for (let c = 0; c < cols; c++) {
            const num = g * 20 + cols + c + 1;
            const q = questions[num - 1];
            tblHtml += `<td>${q ? (q.correctOptions || q.official_answer || '') : ''}</td>`;
        }
        tblHtml += '</tr>';
    }
    tblHtml += '</table>';
    container.innerHTML = tblHtml;
}

function triggerBrowserPrintVersion(version) {
    closePdfExportModal();

    // 同步试卷大标题
    const paper = allPapers[currentPaperId];
    const printTitleEl = document.getElementById('print-doc-title');
    if (printTitleEl && paper) {
        printTitleEl.innerText = paper.name + (version === 'v1' ? '（考生自测模拟卷）' : '（试题与名师解析精讲版）');
    }

    if (version === 'v1') {
        document.body.classList.add('print-version-1');
    } else {
        document.body.classList.remove('print-version-1');
    }

    setTimeout(() => {
        window.print();
        setTimeout(() => {
            document.body.classList.remove('print-version-1');
        }, 1000);
    }, 150);
}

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

    if (q.materialName && String(q.materialName).trim()) {
        lines.push(`\n【背景材料】\n${String(q.materialName).trim()}`);
    }

    lines.push(`\n【题干】\n${String(q.name || '').trim()}`);

    if (q.tableData && Array.isArray(q.tableData.headers) && Array.isArray(q.tableData.rows)) {
        const headers = q.tableData.headers.map(h => String(h));
        const sep = headers.map(() => '---');
        const rows = q.tableData.rows.map(r => `| ${r.map(c => String(c)).join(' | ')} |`);
        lines.push(`\n| ${headers.join(' | ')} |\n| ${sep.join(' | ')} |\n${rows.join('\n')}`);
    }

    if (Array.isArray(q.options) && q.options.length > 0) {
        const optText = q.options.map(o => `${o.option}. ${o.content}`).join('\n');
        lines.push(`\n【选项】\n${optText}`);
    }

    if (q.pictureUrl || q.local_picture_path || q.materialImgUrl) {
        lines.push('\n（注：本题含配图，如需看图请配合截图发给 AI）');
    }

    const userAns = getEffectiveAnsForQuestion(q) || [];
    const isMultiSub = !!(multiSubmitted[currentPaperId] && multiSubmitted[currentPaperId][q.serialNumber]);
    const isRevealed = (currentMode === 'browse' || currentMode === 'wrong')
        || (currentMode === 'exam' && !!examSubmitted[currentPaperId])
        || (userAns.length > 0 && (!q.is_multi || isMultiSub));

    if (isRevealed) {
        const ans = q.official_answer || q.correctOptions || '';
        if (ans) lines.push(`\n【参考答案】${ans}`);
        if (userAns.length > 0) lines.push(`【我的作答】${userAns.join('')}`);
        lines.push('\n请详细解析这道题，逐项分析每个选项的对错原因及核心考点。');
    } else {
        lines.push('\n请详细解析这道题，给出正确答案并逐项分析每个选项的对错原因及核心考点。');
    }

    return lines.join('\n');
}

function copyTextToClipboard(text) {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text).catch(() => fallbackCopyText(text));
    }
    return fallbackCopyText(text);
}

function fallbackCopyText(text) {
    return new Promise((resolve, reject) => {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.top = '-9999px';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            if (ok) resolve();
            else reject(new Error('execCommand copy failed'));
        } catch (err) {
            reject(err);
        }
    });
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
    questionNotes[pid][s].note = text;
    persistUserData();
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
function openCardDrawModal() {
    stopAllTimersAndCountdowns();
    // 智能默认选中当前试卷所在大类
    const curPaper = allPapers[currentPaperId];
    if (curPaper) {
        let cat = curPaper.category;
        if (!cat) {
            if (currentPaperId.includes('qs') || currentPaperId.includes('sww') || currentPaperId.includes('gsk')) cat = '政治';
            else if ((currentPaperId.includes('29') || currentPaperId.includes('30'))) cat = '公安';
        }
        if (cat === '政治' || cat === '公安') {
            cardDrawConfig.cat = cat;
        }
    }
    updateCardDrawModalUI();
    document.getElementById('card-draw-modal').style.display = 'flex';
}

function closeCardDrawModal(event) {
    if (event && event.target !== event.currentTarget) return;
    document.getElementById('card-draw-modal').style.display = 'none';
}

function setDrawCategory(cat) {
    cardDrawConfig.cat = cat;
    cardDrawConfig.paper = 'all';
    updateCardDrawModalUI();
}

function setDrawPaper(pId) {
    cardDrawConfig.paper = pId;
    updateCardDrawModalUI();
}

function adjustDrawCount(delta) {
    let next = cardDrawConfig.count + delta;
    if (next < 5) next = 5;
    if (next > 50) next = 50;
    cardDrawConfig.count = next;
    updateCardDrawModalUI();
}

function setDrawCount(c) {
    cardDrawConfig.count = c;
    updateCardDrawModalUI();
}

function setDrawMode(mode) {
    cardDrawConfig.mode = mode;
    updateCardDrawModalUI();
}

function updateCardDrawModalUI() {
    // 大分类高亮 (政治 / 公安 / 错题)
    const polCard = document.getElementById('draw-cat-pol');
    const secCard = document.getElementById('draw-cat-sec');
    const wrongCard = document.getElementById('draw-cat-wrong');
    const wrongCountEl = document.getElementById('draw-cat-wrong-count');
    const allWrongs = getActiveWrongsList();
    if (wrongCountEl) wrongCountEl.innerText = allWrongs.length + '题';
    let polTotal = 0, secTotal = 0;
    for (let pid in allPapers) {
        const p = allPapers[pid];
        if (!p || p.isCardDraw) continue;
        const len = (p.questions || []).length;
        if ((pid.includes('29') || pid.includes('30')) || (p.category && p.category.includes('公安'))) secTotal += len;
        else polTotal += len;
    }
    const polCountEl = document.getElementById('draw-cat-pol-count');
    const secCountEl = document.getElementById('draw-cat-sec-count');
    if (polCountEl) polCountEl.innerText = polTotal + '题';
    if (secCountEl) secCountEl.innerText = secTotal + '题';

    if (polCard && secCard) {
        polCard.className = 'draw-cat-card' + (cardDrawConfig.cat === '政治' ? ' active' : '');
        secCard.className = 'draw-cat-card' + (cardDrawConfig.cat === '公安' ? ' active' : '');
        if (wrongCard) wrongCard.className = 'draw-cat-card' + (cardDrawConfig.cat === '错题' ? ' active' : '');
    }

    // 细化来源试卷标签
    const pillsContainer = document.getElementById('draw-paper-pills');
    if (pillsContainer) {
        let pillsHtml = '';
        if (cardDrawConfig.cat === '错题') {
            const polWCount = allWrongs.filter(w => isPoliticalQuestion(w)).length;
            const secWCount = allWrongs.filter(w => isSecurityQuestion(w)).length;
            pillsHtml += `<span class="draw-paper-pill ${cardDrawConfig.paper === 'all' ? 'active' : ''}" onclick="setDrawPaper('all')">全部错题 (${allWrongs.length})</span>`;
            pillsHtml += `<span class="draw-paper-pill ${cardDrawConfig.paper === 'pol' ? 'active' : ''}" onclick="setDrawPaper('pol')">🏛️ 政治错题 (${polWCount})</span>`;
            pillsHtml += `<span class="draw-paper-pill ${cardDrawConfig.paper === 'sec' ? 'active' : ''}" onclick="setDrawPaper('sec')">🛡️ 公安错题 (${secWCount})</span>`;
        } else {
            pillsHtml = `<span class="draw-paper-pill ${cardDrawConfig.paper === 'all' ? 'active' : ''}" onclick="setDrawPaper('all')">全库随机抽</span>`;
            for (let pid in allPapers) {
                const p = allPapers[pid];
                if (p.isCardDraw) continue;
                let cat = p.category;
                if (!cat) {
                    if (pid.includes('qs') || pid.includes('sww') || pid.includes('gsk')) cat = '政治';
                    else if ((pid.includes('29') || pid.includes('30'))) cat = '公安';
                }
                if (cat === cardDrawConfig.cat) {
                    const isActive = cardDrawConfig.paper === pid;
                    const shortName = p.name.replace(/2027年度?|2027年?|必刷100题|全量题库与答案/g, '').trim();
                    const pillIcon = cat === '政治' ? '🏛️ ' : '🛡️ ';
                    pillsHtml += `<span class="draw-paper-pill ${isActive ? 'active' : ''}" onclick="setDrawPaper('${pid}')">${pillIcon}${shortName}</span>`;
                }
            }
        }
        pillsContainer.innerHTML = pillsHtml;
    }

    // 题数更新
    const countVal = document.getElementById('draw-count-val');
    if (countVal) countVal.innerText = cardDrawConfig.count;
    document.querySelectorAll('.btn-count-pill').forEach(b => {
        const val = parseInt(b.innerText);
        b.className = 'btn-count-pill' + (val === cardDrawConfig.count ? ' active' : '');
    });

    // 模式更新
    const prCard = document.getElementById('draw-mode-practice');
    const exCard = document.getElementById('draw-mode-exam');
    if (prCard && exCard) {
        prCard.className = 'draw-mode-card' + (cardDrawConfig.mode === 'practice' ? ' active' : '');
        exCard.className = 'draw-mode-card exam-mode' + (cardDrawConfig.mode === 'exam' ? ' active' : '');
    }
}

function startCardDraw() {
    let pool = [];
    if (cardDrawConfig.cat === '错题') {
        const wrongs = getActiveWrongsList();
        wrongs.forEach(w => {
            const isPol = isPoliticalQuestion(w);
            const isSec = isSecurityQuestion(w);
            if (cardDrawConfig.paper === 'all') {
                pool.push({ ...w.qObj, originPaperId: w.paperId });
            } else if (cardDrawConfig.paper === 'pol' && isPol) {
                pool.push({ ...w.qObj, originPaperId: w.paperId });
            } else if (cardDrawConfig.paper === 'sec' && isSec) {
                pool.push({ ...w.qObj, originPaperId: w.paperId });
            }
        });
        if (pool.length === 0) {
            alert('当前错题库中暂无符合条件的错题！请先在刷题或模考中作答。');
            return;
        }
    } else {
        for (let pid in allPapers) {
            const p = allPapers[pid];
            if (p.isCardDraw) continue;
            let cat = p.category;
            if (!cat) {
                if (pid.includes('qs') || pid.includes('sww') || pid.includes('gsk')) cat = '政治';
                else if ((pid.includes('29') || pid.includes('30'))) cat = '公安';
            }
            if (cat === cardDrawConfig.cat) {
                if (cardDrawConfig.paper === 'all' || cardDrawConfig.paper === pid) {
                    (p.questions || []).forEach(q => {
                        pool.push({ ...q, originPaperId: pid });
                    });
                }
            }
        }
    }

    if (pool.length === 0) {
        alert('选定范围内未找到可用题目！');
        return;
    }

    // 随机乱序洗牌抽取指定题数
    for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
    }

    const drawCount = Math.min(cardDrawConfig.count, pool.length);
    const selectedQuestions = pool.slice(0, drawCount).map((q, idx) => ({
        ...q,
        originPaperId: q.originPaperId || currentPaperId,
        originSerialNumber: q.originSerialNumber || q.serialNumber,
        serialNumber: idx + 1
    }));

    const paperId = 'paper_card_draw';
    allPapers[paperId] = {
        id: paperId,
        name: `极速抽卡 · ${cardDrawConfig.cat === '错题' ? '错题专项' : (cardDrawConfig.cat === '政治' ? '政治理论' : '公安专业')} (${drawCount}题 · ${cardDrawConfig.mode === 'exam' ? '50s考试模式' : '练习模式'})`,
        total: drawCount,
        questions: selectedQuestions,
        category: cardDrawConfig.cat,
        isCardDraw: true,
        cardDrawMode: cardDrawConfig.mode
    };

    // 重置抽卡试卷的用户数据
    userAnswers[paperId] = {};
    multiSubmitted[paperId] = {};
    flaggedQuestions[paperId] = {};
    questionTimeSpent[paperId] = {};
    questionNotes[paperId] = {};

    try {
        localStorage.setItem(STORAGE_KEY_PAPERS, JSON.stringify(allPapers));
    } catch (e) {}
    closeCardDrawModal();
    initPaperSelector();
    switchPaper(paperId, true);
    switchMode('practice');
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
    // 1. 彻底清除 50 秒极速抽卡倒计时
    if (sprintTimerInterval) {
        clearInterval(sprintTimerInterval);
        sprintTimerInterval = null;
    }
    sprintRemainingSec = 50;
    const textEl = document.getElementById('sprint-timer-text');
    const fillEl = document.getElementById('sprint-progress-fill');
    const toastEl = document.getElementById('sprint-urgency-toast');
    if (textEl) {
        textEl.innerText = '50s';
        textEl.classList.remove('urgency');
    }
    if (fillEl) {
        fillEl.style.width = '100%';
        fillEl.classList.remove('urgency');
    }
    if (toastEl) toastEl.style.display = 'none';

    // 2. 彻底清除单题实时作答秒表
    if (liveQuestionTimer) {
        clearInterval(liveQuestionTimer);
        liveQuestionTimer = null;
    }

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

    sprintRemainingSec = 50;
    updateSprintUI(sprintRemainingSec);

    sprintTimerInterval = setInterval(() => {
        sprintRemainingSec--;
        updateSprintUI(sprintRemainingSec);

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

function updateSprintUI(sec) {
    const textEl = document.getElementById('sprint-timer-text');
    const fillEl = document.getElementById('sprint-progress-fill');
    const toastEl = document.getElementById('sprint-urgency-toast');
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
        let icon = '🏛️ ';
        if (curPaper.isCardDraw) icon = '🎲 ';
        else if ((currentPaperId.includes('29') || currentPaperId.includes('30')) || (curPaper.category && curPaper.category.includes('公安'))) icon = '🛡️ ';
        mPaperEl.innerText = icon + cleanName;
    }
    if (mModeEl) {
        const modeMap = {
            'browse': '-背题',
            'exam': '-模考',
            'practice': '-刷题',
            'wrong': '-错题'
        };
        mModeEl.innerText = modeMap[currentMode] || '-刷题';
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

    // 背题模式无需作答计时；做题模式同步单题秒表
    const timerBox = document.querySelector('.m-timer-box');
    if (timerBox) {
        if (currentMode === 'browse' || currentMode === 'wrong') {
            timerBox.style.visibility = 'hidden';
        } else {
            timerBox.style.visibility = 'visible';
        }
    }

    if (q) {
        const t = (questionTimeSpent[currentPaperId] && questionTimeSpent[currentPaperId][q.serialNumber]) || 0;
        const mTimer = document.getElementById('m-header-timer');
        if (mTimer) {
            const mins = Math.floor(t / 60).toString().padStart(2, '0');
            const secs = (t % 60).toString().padStart(2, '0');
            mTimer.innerText = `${mins}:${secs}`;
        }
    }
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
}

function renderMobileDrawerContent() {
    // 渲染试卷库列表（区分政治与公安，增加专属图标）
    const listEl = document.getElementById('drawer-paper-list');
    if (listEl) {
        let polItems = '';
        let secItems = '';
        let drawItems = '';

        for (let pid in allPapers) {
            const p = allPapers[pid];
            const isCur = pid === currentPaperId;
            let cleanName = p.name.replace(/2027年度?|2027年?|必刷100题|全量题库与答案/g, '').trim();
            if (!cleanName) cleanName = p.name;

            let iconPrefix = '🏛️';
            if (p.isCardDraw) {
                iconPrefix = '🎲';
            } else if ((pid.includes('29') || pid.includes('30')) || (p.category && p.category.includes('公安'))) {
                iconPrefix = '🛡️';
            }

            const itemHtml = `
            <div class="drawer-item ${isCur ? 'active' : ''}" onclick="switchPaperAndCloseDrawer('${pid}')">
                <span class="drawer-item-title"><span style="margin-right:6px;">${iconPrefix}</span>${cleanName}</span>
                ${isCur ? '<span class="drawer-check">✓</span>' : ''}
            </div>`;

            if (p.isCardDraw) {
                drawItems += itemHtml;
            } else if ((pid.includes('29') || pid.includes('30')) || (p.category && p.category.includes('公安'))) {
                secItems += itemHtml;
            } else {
                polItems += itemHtml;
            }
        }

        let outHtml = '';
        if (polItems) {
            outHtml += `<div class="drawer-cat-header"><span class="cat-header-icon">🏛️</span> 政治理论题库</div><div class="drawer-item-list">${polItems}</div>`;
        }
        if (secItems) {
            outHtml += `<div class="drawer-cat-header" style="margin-top:14px;"><span class="cat-header-icon">🛡️</span> 公安专业题库</div><div class="drawer-item-list">${secItems}</div>`;
        }
        if (drawItems) {
            outHtml += `<div class="drawer-cat-header" style="margin-top:14px;"><span class="cat-header-icon">🎲</span> 极速抽卡专项</div><div class="drawer-item-list">${drawItems}</div>`;
        }
        listEl.innerHTML = outHtml;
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
    switchPaper(paperId, true);
    closeMobileDrawer();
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
