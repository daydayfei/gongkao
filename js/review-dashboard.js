// 公考通 · 学情诊断图表大屏引擎 (js/review-dashboard.js)
// 零外部依赖纯 SVG 可视化 + 全维度个人学情统计（一级模块、二级子模块、做题速度、难度对比、全站对比、14天趋势、耗时黑洞与提分建议）

const dashState = {
    domain: 'all',      // 'all' | 'xingce' | 'police' | 'shenlun'
    range: 'all',       // 'all' | '7d' | '30d'
    subModParent: 'all' // 'all' 或具体一级模块名
};

// 行测各一级模块考场建议单题秒数（用于判断做题速度是否偏慢）
const MODULE_TARGET_SEC = {
    '政治理论': 35,
    '常识判断': 30,
    '言语理解与表达': 50,
    '数量关系': 85,
    '判断推理': 52,
    '资料分析': 75
};

const XINGCE_CORE_MODULES = ['政治理论', '常识判断', '言语理解与表达', '数量关系', '判断推理', '资料分析'];

function setDashDomain(dom) {
    dashState.domain = dom || 'all';
    dashState.subModParent = 'all';
    if (typeof renderLiveStatsPanel === 'function') renderLiveStatsPanel();
}

function setDashRange(rng) {
    dashState.range = rng || 'all';
    if (typeof renderLiveStatsPanel === 'function') renderLiveStatsPanel();
}

function setDashSubModParent(mod) {
    dashState.subModParent = (dashState.subModParent === mod && mod !== 'all') ? 'all' : (mod || 'all');
    if (typeof renderLiveStatsPanel === 'function') renderLiveStatsPanel();
}

function _dashParseRateNum(rateStr) {
    const m = String(rateStr || '').match(/(\d+(?:\.\d+)?)/);
    return m ? parseFloat(m[1]) : null;
}

function _dashMasteryMeta(accPct, count) {
    if (count === 0) return { label: '未练', cls: 'lv-none', color: '#94a3b8' };
    if (accPct >= 80) return { label: '精通', cls: 'lv-master', color: '#16a34a' };
    if (accPct >= 65) return { label: '熟练', cls: 'lv-good', color: '#2563eb' };
    if (accPct >= 50) return { label: '进阶', cls: 'lv-mid', color: '#d97706' };
    return { label: '薄弱', cls: 'lv-weak', color: '#dc2626' };
}

function _dashFmtSec(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '--';
    if (sec < 60) return `${Math.round(sec)}s`;
    const m = Math.floor(sec / 60);
    const s = Math.round(sec % 60);
    return s > 0 ? `${m}分${s}秒` : `${m}分`;
}

function _dashDayKey(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ========================================================
// SVG 1: 一级模块能力雷达图（支持 3~8 维动态多边形）
// ========================================================
function buildModuleRadarSvg(modList) {
    const items = modList.slice(0, 8);
    if (items.length < 3) {
        return `<div class="dash-empty-chart">至少需要 3 个模块的作答数据即可生成能力雷达图</div>`;
    }
    const cx = 180, cy = 148, R = 96;
    const n = items.length;
    const angleOf = (i) => (-Math.PI / 2) + (i * 2 * Math.PI / n);
    const pt = (i, ratio) => {
        const a = angleOf(i);
        return [cx + R * ratio * Math.cos(a), cy + R * ratio * Math.sin(a)];
    };

    // 同心网格环 (25%, 50%, 75%, 100%)
    const rings = [0.25, 0.5, 0.75, 1.0].map(r => {
        const pts = items.map((_, i) => pt(i, r).map(v => v.toFixed(1)).join(',')).join(' ');
        const isTarget = r === 0.75;
        return `<polygon points="${pts}" fill="none" stroke="${isTarget ? '#93c5fd' : '#e2e8f0'}" stroke-width="${isTarget ? '1.3' : '1'}" ${isTarget ? 'stroke-dasharray="4 3"' : ''}/>`;
    }).join('');

    // 放射轴线
    const axes = items.map((_, i) => {
        const [x, y] = pt(i, 1.0);
        return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#e2e8f0" stroke-width="1"/>`;
    }).join('');

    // 全站均值多边形（若数据可用）
    const hasSite = items.some(m => m.siteAcc !== null);
    let sitePoly = '';
    if (hasSite) {
        const sPts = items.map((m, i) => pt(i, Math.max(0.06, ((m.siteAcc ?? 60) / 100))).map(v => v.toFixed(1)).join(',')).join(' ');
        sitePoly = `<polygon points="${sPts}" fill="rgba(148, 163, 184, 0.14)" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="3 3"/>`;
    }

    // 个人掌握度多边形
    const userPts = items.map((m, i) => pt(i, Math.max(0.06, (m.acc / 100))).map(v => v.toFixed(1)).join(',')).join(' ');
    const userPoly = `<polygon points="${userPts}" fill="rgba(37, 99, 235, 0.18)" stroke="#2563eb" stroke-width="2.2"/>`;

    // 顶点圆点 + 轴标签
    const dotsAndLabels = items.map((m, i) => {
        const [ux, uy] = pt(i, Math.max(0.06, (m.acc / 100)));
        const [lx, ly] = pt(i, 1.24);
        const shortName = m.module.replace('言语理解与表达', '言语理解');
        const anchor = Math.abs(lx - cx) < 12 ? 'middle' : (lx > cx ? 'start' : 'end');
        return `
            <circle cx="${ux.toFixed(1)}" cy="${uy.toFixed(1)}" r="4" fill="#2563eb" stroke="#ffffff" stroke-width="1.8">
                <title>${escapeHtml(m.module)}：正确率 ${m.acc.toFixed(1)}%（${m.correct}/${m.total}）</title>
            </circle>
            <text x="${lx.toFixed(1)}" y="${(ly - 2).toFixed(1)}" text-anchor="${anchor}" font-size="11.5" font-weight="600" fill="#1e293b">${escapeHtml(shortName)}</text>
            <text x="${lx.toFixed(1)}" y="${(ly + 12).toFixed(1)}" text-anchor="${anchor}" font-size="10.5" font-weight="700" fill="${_dashMasteryMeta(m.acc, m.total).color}">${m.total > 0 ? m.acc.toFixed(0) + '%' : '--'}</text>
        `;
    }).join('');

    return `
        <div class="dash-svg-wrap">
            <svg viewBox="0 0 360 296" width="100%" style="max-height:275px;" role="img" aria-label="一级模块能力雷达图">
                ${rings}
                ${axes}
                ${sitePoly}
                ${userPoly}
                ${dotsAndLabels}
            </svg>
            <div class="dash-legend-row">
                <span class="dash-legend-item"><i style="background:#2563eb;"></i>个人正确率</span>
                ${hasSite ? '<span class="dash-legend-item"><i style="background:#94a3b8;"></i>粉笔全站均值</span>' : ''}
                <span class="dash-legend-item"><i style="background:#93c5fd;"></i>75% 达标参考线</span>
            </div>
        </div>`;
}

// ========================================================
// SVG 2: 近 14 天刷题量（柱）+ 正确率（折线）双轴趋势图
// ========================================================
function buildTrend14dSvg(dailyMap) {
    const days = [];
    const now = new Date();
    for (let i = 13; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        const key = _dashDayKey(d.getTime());
        const rec = dailyMap[key] || { total: 0, correct: 0 };
        days.push({
            key,
            label: `${d.getMonth() + 1}/${d.getDate()}`,
            total: rec.total,
            acc: rec.total > 0 ? (rec.correct / rec.total) * 100 : null
        });
    }
    const maxCnt = Math.max(10, ...days.map(d => d.total));
    const hasAny = days.some(d => d.total > 0);
    if (!hasAny) {
        return `<div class="dash-empty-chart">近 14 天暂无带时间戳的作答记录，开始刷题后将自动绘制每日刷题量与正确率曲线</div>`;
    }

    const W = 520, H = 228, padL = 34, padR = 36, padT = 20, padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const step = plotW / days.length;

    // 水平参考线
    const gridLines = [0, 0.25, 0.5, 0.75, 1].map(r => {
        const y = padT + plotH * (1 - r);
        const pct = Math.round(r * 100);
        const cntVal = Math.round(maxCnt * r);
        return `
            <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#f1f5f9" stroke-width="1"/>
            <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="10" fill="#94a3b8">${cntVal}</text>
            <text x="${W - padR + 5}" y="${(y + 3).toFixed(1)}" text-anchor="start" font-size="10" fill="#94a3b8">${pct}%</text>
        `;
    }).join('');

    const bars = days.map((d, idx) => {
        const bh = (d.total / maxCnt) * plotH;
        const x = padL + idx * step + step * 0.22;
        const bw = step * 0.56;
        const y = padT + plotH - bh;
        const showLbl = idx % 2 === 1 || idx === days.length - 1;
        return `
            <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0, bh).toFixed(1)}" rx="3" fill="${d.total > 0 ? '#bfdbfe' : '#f1f5f9'}">
                <title>${d.key}：做题 ${d.total} 题${d.acc !== null ? `，正确率 ${d.acc.toFixed(1)}%` : ''}</title>
            </rect>
            ${d.total > 0 ? `<text x="${(x + bw / 2).toFixed(1)}" y="${Math.max(12, y - 4).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#3b82f6">${d.total}</text>` : ''}
            ${showLbl ? `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 12}" text-anchor="middle" font-size="10" fill="#64748b">${d.label}</text>` : ''}
        `;
    }).join('');

    // 折线（跳过无数据日）
    const linePts = [];
    const lineDots = [];
    days.forEach((d, idx) => {
        if (d.acc === null) return;
        const cx = padL + idx * step + step * 0.5;
        const cy = padT + plotH * (1 - d.acc / 100);
        linePts.push(`${cx.toFixed(1)},${cy.toFixed(1)}`);
        lineDots.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.5" fill="#16a34a" stroke="#ffffff" stroke-width="1.5"><title>${d.key} 正确率 ${d.acc.toFixed(1)}%</title></circle>`);
    });
    const poly = linePts.length >= 2
        ? `<polyline points="${linePts.join(' ')}" fill="none" stroke="#16a34a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
        : '';

    return `
        <div class="dash-svg-wrap">
            <svg viewBox="0 0 ${W} ${H}" width="100%" style="max-height:245px;" role="img" aria-label="近14天刷题趋势图">
                ${gridLines}
                ${bars}
                ${poly}
                ${lineDots.join('')}
            </svg>
            <div class="dash-legend-row">
                <span class="dash-legend-item"><i style="background:#bfdbfe;"></i>每日刷题量（左轴）</span>
                <span class="dash-legend-item"><i style="background:#16a34a;"></i>每日正确率（右轴）</span>
            </div>
        </div>`;
}

// ========================================================
// SVG 3: 做题速度分段分布直方图
// ========================================================
function buildSpeedBucketsHtml(buckets) {
    const total = buckets.reduce((a, b) => a + b.count, 0);
    if (total === 0) {
        return `<div class="dash-empty-chart">暂无单题计时数据（在刷题页开启计时作答后自动统计）</div>`;
    }
    const maxC = Math.max(1, ...buckets.map(b => b.count));
    return `
        <div class="dash-speed-bars">
            ${buckets.map(b => {
                const pct = Math.round((b.count / total) * 100);
                const wPct = Math.max(4, Math.round((b.count / maxC) * 100));
                const accStr = b.count > 0 ? `${Math.round((b.correct / b.count) * 100)}%` : '--';
                return `
                <div class="dash-speed-row">
                    <span class="dash-speed-lbl">${b.label}</span>
                    <div class="dash-speed-track">
                        <div class="dash-speed-fill" style="width:${wPct}%; background:${b.color};"></div>
                    </div>
                    <span class="dash-speed-meta"><strong>${b.count}题</strong> (${pct}%) · 正确率 ${accStr}</span>
                </div>`;
            }).join('')}
        </div>`;
}

// ========================================================
// 主入口：渲染学情诊断图表大屏
// ========================================================
async function renderLiveStatsDashboard() {
    const box = document.getElementById('live-stats-container');
    if (!box) return;

    const snap = GKTStore.readUserDataSnapshot();
    const timeSpentMap = (snap.questionTimeSpent && typeof snap.questionTimeSpent === 'object') ? snap.questionTimeSpent : {};
    const tsMap = (snap.answerTimestamps && typeof snap.answerTimestamps === 'object') ? snap.answerTimestamps : {};
    const flaggedMap = (snap.flaggedQuestions && typeof snap.flaggedQuestions === 'object') ? snap.flaggedQuestions : {};
    const notesMap = (snap.questionNotes && typeof snap.questionNotes === 'object') ? snap.questionNotes : {};

    const allWrongs = Object.values(globalWrongBank || {}).filter(w => w && !w.deletedAt && w.paperId);
    const activeWrongs = allWrongs.filter(w => !w.mastered);
    const masteredWrongs = allWrongs.filter(w => !!w.mastered);

    const answeredPids = Object.keys(userAnswerMap || {}).filter(pid => {
        if (pid === 'paper_card_draw' || pid === 'paper_filtered_view' || pid === 'paper_flagged_view') return false;
        return userAnswerMap[pid] && Object.keys(userAnswerMap[pid]).length > 0;
    });
    const allPids = [...new Set([...answeredPids, ...activeWrongs.map(w => w.paperId)])];
    await Promise.all(allPids.map(pid => ensureReviewPaperQuestions(pid)));

    const nowMs = Date.now();
    const cutoffMs = dashState.range === '7d'
        ? (nowMs - 7 * 86400000)
        : (dashState.range === '30d' ? (nowMs - 30 * 86400000) : 0);

    // 聚合容器
    let totalAnswered = 0, totalCorrect = 0;
    let totalTimedCnt = 0, totalTimedSec = 0;
    let siteRateSum = 0, siteRateCnt = 0;
    let wrongWithTrapCnt = 0, trapHitCnt = 0;
    let todayAnswered = 0;
    const todayKey = _dashDayKey(nowMs);

    const modMap = {};
    const subMap = {};
    const diffMap = {
        S: { label: 'S · 极难', total: 0, correct: 0, timeSum: 0, timeCnt: 0, color: '#dc2626' },
        A: { label: 'A · 较难', total: 0, correct: 0, timeSum: 0, timeCnt: 0, color: '#d97706' },
        B: { label: 'B · 中等', total: 0, correct: 0, timeSum: 0, timeCnt: 0, color: '#2563eb' },
        C: { label: 'C · 简单', total: 0, correct: 0, timeSum: 0, timeCnt: 0, color: '#16a34a' }
    };
    const dailyMap = {};
    const speedBuckets = [
        { label: '≤ 30秒', min: 1, max: 30, count: 0, correct: 0, color: '#16a34a' },
        { label: '31-60秒', min: 31, max: 60, count: 0, correct: 0, color: '#2563eb' },
        { label: '61-90秒', min: 61, max: 90, count: 0, correct: 0, color: '#0ea5e9' },
        { label: '91-120秒', min: 91, max: 120, count: 0, correct: 0, color: '#d97706' },
        { label: '> 120秒', min: 121, max: 99999, count: 0, correct: 0, color: '#dc2626' }
    ];
    const slowWrongList = [];
    const weakTagMap = {};

    answeredPids.forEach(pid => {
        const qs = resolvedPaperCache[pid] || [];
        const pMeta = getPaperMeta(pid);
        const ansObj = userAnswerMap[pid] || {};
        const tObj = timeSpentMap[pid] || {};
        const tsObj = tsMap[pid] || {};

        qs.forEach(q => {
            const s = q.serialNumber;
            const myArr = ansObj[s] || ansObj[String(s)] || [];
            if (!Array.isArray(myArr) || myArr.length === 0) return;

            const dom = q.domain || pMeta.domain || 'xingce';
            if (dashState.domain !== 'all' && dom !== dashState.domain) return;

            const qTs = Number(tsObj[s] || tsObj[String(s)] || 0);
            if (cutoffMs > 0 && qTs > 0 && qTs < cutoffMs) return;

            const myStr = [...myArr].sort().join('').toUpperCase();
            const rawCorr = q.answer || q.official_answer || q.correctOptions || '';
            const corrStr = (Array.isArray(rawCorr) ? rawCorr.join('') : String(rawCorr)).replace(/[^A-Z]/gi, '').split('').sort().join('').toUpperCase();
            if (!corrStr) return;

            const isRight = myStr === corrStr;
            totalAnswered++;
            if (isRight) totalCorrect++;

            // 日趋势统计
            if (qTs > 0) {
                const dk = _dashDayKey(qTs);
                if (!dailyMap[dk]) dailyMap[dk] = { total: 0, correct: 0 };
                dailyMap[dk].total++;
                if (isRight) dailyMap[dk].correct++;
                if (dk === todayKey) todayAnswered++;
            }

            // 单题耗时统计（过滤异常极大值 > 600s）
            const sec = Number(tObj[s] || tObj[String(s)] || 0);
            const validSec = (sec > 0 && sec <= 600) ? sec : 0;
            if (validSec > 0) {
                totalTimedCnt++;
                totalTimedSec += validSec;
                const b = speedBuckets.find(bk => validSec >= bk.min && validSec <= bk.max);
                if (b) {
                    b.count++;
                    if (isRight) b.correct++;
                }
                if (!isRight && validSec >= 60) {
                    slowWrongList.push({
                        paperId: pid,
                        serialNumber: s,
                        sec: validSec,
                        module: q.module || pMeta.module || '综合',
                        subModule: q.subModule || ''
                    });
                }
            }

            // 全站正确率对比 & 易错项踩坑率
            const siteR = _dashParseRateNum(q.correctRate);
            if (siteR !== null) {
                siteRateSum += siteR;
                siteRateCnt++;
            }
            const errProne = String(q.errorProne || '').trim().toUpperCase();
            if (!isRight && errProne) {
                wrongWithTrapCnt++;
                if (myStr === errProne) trapHitCnt++;
            }

            // 一级模块
            const mod = q.module || pMeta.module || '综合';
            if (!modMap[mod]) {
                modMap[mod] = {
                    domain: dom, module: mod, total: 0, correct: 0, wrong: 0,
                    timeSum: 0, timeCnt: 0, siteSum: 0, siteCnt: 0
                };
            }
            const mm = modMap[mod];
            mm.total++;
            if (isRight) mm.correct++; else mm.wrong++;
            if (validSec > 0) { mm.timeSum += validSec; mm.timeCnt++; }
            if (siteR !== null) { mm.siteSum += siteR; mm.siteCnt++; }

            // 二级子模块
            const sub = (q.subModule && q.subModule !== '其他') ? q.subModule : `${mod}·其他`;
            const skey = `${mod}__${sub}`;
            if (!subMap[skey]) {
                subMap[skey] = { module: mod, subModule: sub, total: 0, correct: 0, wrong: 0, timeSum: 0, timeCnt: 0 };
            }
            const sm = subMap[skey];
            sm.total++;
            if (isRight) sm.correct++; else sm.wrong++;
            if (validSec > 0) { sm.timeSum += validSec; sm.timeCnt++; }

            // 难度分布
            const diff = String(q.difficulty || '').trim().toUpperCase();
            if (diffMap[diff]) {
                diffMap[diff].total++;
                if (isRight) diffMap[diff].correct++;
                if (validSec > 0) { diffMap[diff].timeSum += validSec; diffMap[diff].timeCnt++; }
            }

            // 高频失分考点标签
            if (!isRight) {
                const kps = (Array.isArray(q.keypoints) && q.keypoints.length > 0) ? q.keypoints : (Array.isArray(q.tags) ? q.tags : []);
                kps.forEach(t => {
                    const tag = String(t || '').trim();
                    if (!tag || tag.length > 16 || /国考|省考|联考|20\d{2}/.test(tag)) return;
                    weakTagMap[tag] = (weakTagMap[tag] || 0) + 1;
                });
            }
        });
    });

    // 连续打卡天数
    let streakDays = 0;
    for (let i = 0; i < 60; i++) {
        const d = new Date(nowMs - i * 86400000);
        const k = _dashDayKey(d.getTime());
        if (dailyMap[k] && dailyMap[k].total > 0) streakDays++;
        else if (i > 0) break;
    }

    // 收藏与笔记统计 & 错因标签分布
    let flaggedCount = 0;
    Object.values(flaggedMap).forEach(obj => {
        if (obj && typeof obj === 'object') {
            flaggedCount += Object.values(obj).filter(Boolean).length;
        }
    });
    const noteEntries = Object.values(notesMap).filter(n => n && (n.content || (Array.isArray(n.tags) && n.tags.length > 0)));
    const noteReasonMap = {};
    noteEntries.forEach(n => {
        (n.tags || []).forEach(t => {
            const k = String(t || '').trim();
            if (k) noteReasonMap[k] = (noteReasonMap[k] || 0) + 1;
        });
    });

    // 组装一级模块数组
    const modList = Object.values(modMap).map(m => ({
        ...m,
        acc: m.total > 0 ? (m.correct / m.total) * 100 : 0,
        avgSec: m.timeCnt > 0 ? (m.timeSum / m.timeCnt) : 0,
        siteAcc: m.siteCnt > 0 ? (m.siteSum / m.siteCnt) : null
    }));
    // 行测视图下补齐六大核心模块顺序（便于雷达图完整呈现）
    const radarMods = (() => {
        if (dashState.domain === 'xingce' || (dashState.domain === 'all' && modList.some(m => XINGCE_CORE_MODULES.includes(m.module)))) {
            return XINGCE_CORE_MODULES.map(name => {
                const found = modList.find(m => m.module === name);
                return found || { domain: 'xingce', module: name, total: 0, correct: 0, wrong: 0, acc: 0, avgSec: 0, siteAcc: null };
            });
        }
        return modList.sort((a, b) => b.total - a.total);
    })();

    const sortedMods = [...modList].sort((a, b) => a.acc - b.acc || b.total - a.total);
    const allSubs = Object.values(subMap).map(s => ({
        ...s,
        acc: s.total > 0 ? (s.correct / s.total) * 100 : 0,
        avgSec: s.timeCnt > 0 ? (s.timeSum / s.timeCnt) : 0
    }));
    const shownSubs = allSubs
        .filter(s => dashState.subModParent === 'all' || s.module === dashState.subModParent)
        .sort((a, b) => a.acc - b.acc || b.wrong - a.wrong);

    const overallAcc = totalAnswered > 0 ? (totalCorrect / totalAnswered) * 100 : 0;
    const avgSiteAcc = siteRateCnt > 0 ? (siteRateSum / siteRateCnt) : null;
    const accDelta = (totalAnswered > 0 && avgSiteAcc !== null) ? (overallAcc - avgSiteAcc) : null;
    const avgSec = totalTimedCnt > 0 ? (totalTimedSec / totalTimedCnt) : 0;
    const wrongMasterPct = allWrongs.length > 0 ? Math.round((masteredWrongs.length / allWrongs.length) * 100) : 0;
    const trapPct = wrongWithTrapCnt > 0 ? Math.round((trapHitCnt / wrongWithTrapCnt) * 100) : null;

    // 自动生成 3 条针对性提分建议
    const adviceList = [];
    const weakSubs = allSubs.filter(s => s.total >= 2 && s.acc < 65).sort((a, b) => b.wrong - a.wrong || a.acc - b.acc).slice(0, 2);
    if (weakSubs.length > 0) {
        adviceList.push(`🎯 **优先补强二级短板**：${weakSubs.map(s => `「${s.subModule}」(${s.acc.toFixed(0)}%, 错${s.wrong}题)`).join('、')} 失分最集中，建议直接去首页专项抽练 15–20 题集中突破。`);
    }
    const easyLost = (diffMap.C.total - diffMap.C.correct) + (diffMap.B.total - diffMap.B.correct);
    if (easyLost >= 3) {
        adviceList.push(`⚠️ **稳住基础盘**：B/C 级中简单题累计丢分 **${easyLost} 题**（比攻克 S 级难题更容易提分），复盘时重点排查审题粗心与公式记混。`);
    }
    const slowMod = modList.filter(m => m.avgSec > 0 && MODULE_TARGET_SEC[m.module] && m.avgSec > MODULE_TARGET_SEC[m.module] * 1.15).sort((a, b) => b.avgSec - a.avgSec)[0];
    if (slowMod) {
        adviceList.push(`⏱️ **提速突破口**：「${slowMod.module}」当前均速 **${Math.round(slowMod.avgSec)}秒/题**（考场目标 ≤${MODULE_TARGET_SEC[slowMod.module]}秒），建议限时练速解与取舍策略。`);
    }
    if (trapPct !== null && trapPct >= 45) {
        adviceList.push(`🪤 **警惕命题陷阱**：错题中有 **${trapPct}%** 踩中粉笔全站第一易错项，建议做完每道错题后用一句笔记写下「为什么被干扰项骗了」。`);
    }
    if (adviceList.length === 0) {
        adviceList.push(totalAnswered > 0
            ? '✅ 当前各模块表现均衡，建议保持每日定时刷题并结合「错题本」滚动清零未掌握错题。'
            : '🚀 去首页刷一套真题或模考，大屏将自动点亮六维能力雷达、二级模块热力图与做题速度诊断。');
    }

    const topWeakTags = Object.entries(weakTagMap).sort((a, b) => b[1] - a[1]).slice(0, 12);
    const topReasons = Object.entries(noteReasonMap).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const topSlowWrongs = slowWrongList.sort((a, b) => b.sec - a.sec).slice(0, 8);
    const topWrongs = activeWrongs
        .filter(w => dashState.domain === 'all' || (getPaperMeta(w.paperId).domain || 'xingce') === dashState.domain)
        .toSorted((a, b) => (b.wrongCount || 1) - (a.wrongCount || 1))
        .slice(0, 30);

    const modParentOpts = ['all', ...modList.map(m => m.module)];

    box.innerHTML = `
        <!-- 顶部大屏筛选条 -->
        <div class="dash-filter-bar">
            <div class="dash-filter-group">
                <span class="dash-filter-lbl">学科视角</span>
                ${[['all', '全部学科'], ['xingce', '行测'], ['police', '公安'], ['shenlun', '申论']].map(([k, lbl]) => `
                    <button type="button" class="dash-pill ${dashState.domain === k ? 'active' : ''}" onclick="setDashDomain('${k}')">${lbl}</button>
                `).join('')}
            </div>
            <div class="dash-filter-group">
                <span class="dash-filter-lbl">统计周期</span>
                ${[['all', '全部时间'], ['30d', '近 30 天'], ['7d', '近 7 天']].map(([k, lbl]) => `
                    <button type="button" class="dash-pill ${dashState.range === k ? 'active' : ''}" onclick="setDashRange('${k}')">${lbl}</button>
                `).join('')}
            </div>
        </div>

        <!-- 6 格核心 KPI 大屏指标 -->
        <div class="dash-kpi-grid">
            <div class="dash-kpi-card">
                <div class="dash-kpi-label">累计作答</div>
                <div class="dash-kpi-val" style="color:#1e3a8a;">${totalAnswered.toLocaleString()}<small>题</small></div>
                <div class="dash-kpi-sub">今日 +${todayAnswered} 题 · 连续 ${streakDays} 天</div>
            </div>
            <div class="dash-kpi-card">
                <div class="dash-kpi-label">综合正确率</div>
                <div class="dash-kpi-val" style="color:${_dashMasteryMeta(overallAcc, totalAnswered).color};">${overallAcc.toFixed(1)}<small>%</small></div>
                <div class="dash-kpi-sub">${accDelta !== null ? `较粉笔全站均值 <strong style="color:${accDelta >= 0 ? '#16a34a' : '#dc2626'};">${accDelta >= 0 ? '+' : ''}${accDelta.toFixed(1)}%</strong>` : `答对 ${totalCorrect} / 答错 ${totalAnswered - totalCorrect}`}</div>
            </div>
            <div class="dash-kpi-card">
                <div class="dash-kpi-label">平均做题速度</div>
                <div class="dash-kpi-val" style="color:${avgSec > 70 ? '#d97706' : '#0f172a'};">${_dashFmtSec(avgSec)}</div>
                <div class="dash-kpi-sub">${totalTimedCnt > 0 ? `基于 ${totalTimedCnt} 道计时题 · 目标 ≤55s` : '暂未开启单题计时'}</div>
            </div>
            <div class="dash-kpi-card">
                <div class="dash-kpi-label">未掌握错题</div>
                <div class="dash-kpi-val" style="color:#dc2626;">${activeWrongs.length}<small>题</small></div>
                <div class="dash-kpi-sub">累计攻克 ${masteredWrongs.length} 题 · 攻克率 ${wrongMasterPct}%</div>
            </div>
            <div class="dash-kpi-card">
                <div class="dash-kpi-label">易错陷阱踩坑率</div>
                <div class="dash-kpi-val" style="color:${trapPct !== null && trapPct >= 50 ? '#dc2626' : '#2563eb'};">${trapPct !== null ? `${trapPct}<small>%</small>` : '--'}</div>
                <div class="dash-kpi-sub">${wrongWithTrapCnt > 0 ? `错题中 ${trapHitCnt}/${wrongWithTrapCnt} 踩中全站最易错项` : '做题含粉笔易错项后自动统计'}</div>
            </div>
            <div class="dash-kpi-card">
                <div class="dash-kpi-label">收藏与复盘笔记</div>
                <div class="dash-kpi-val" style="color:#0f172a;">${flaggedCount}<small> / ${noteEntries.length}</small></div>
                <div class="dash-kpi-sub">收藏 ${flaggedCount} 题 · 复盘笔记 ${noteEntries.length} 条</div>
            </div>
        </div>

        <!-- 第一排双图：六维能力雷达 + 近14天趋势 -->
        <div class="dash-grid-2">
            <div class="dash-panel">
                <div class="dash-panel-head">
                    <h3>一级模块能力雷达</h3>
                    <span class="dash-panel-sub">综合正确率 vs 全站均值</span>
                </div>
                ${buildModuleRadarSvg(radarMods)}
            </div>
            <div class="dash-panel">
                <div class="dash-panel-head">
                    <h3>近 14 天刷题节奏与正确率</h3>
                    <span class="dash-panel-sub">柱状为日做题量 · 折线为日正确率</span>
                </div>
                ${buildTrend14dSvg(dailyMap)}
            </div>
        </div>

        <!-- 第二排双图：一级模块掌握度/速度矩阵 + S/A/B/C 四级难度分析 -->
        <div class="dash-grid-2">
            <div class="dash-panel">
                <div class="dash-panel-head">
                    <h3>一级模块掌握度与速度诊断</h3>
                    <span class="dash-panel-sub">点击模块可联动筛选下方二级子模块</span>
                </div>
                ${sortedMods.length > 0 ? `
                <div class="dash-mod-list">
                    ${sortedMods.map(m => {
                        const meta = _dashMasteryMeta(m.acc, m.total);
                        const targetS = MODULE_TARGET_SEC[m.module] || 55;
                        const speedCls = m.avgSec > 0 ? (m.avgSec > targetS * 1.15 ? 'is-slow' : 'is-fast') : '';
                        const delta = m.siteAcc !== null ? (m.acc - m.siteAcc) : null;
                        const isSel = dashState.subModParent === m.module;
                        return `
                        <button type="button" class="dash-mod-row ${isSel ? 'is-selected' : ''}" onclick="setDashSubModParent('${escapeHtml(m.module)}')">
                            <div class="dash-mod-top">
                                <span class="dash-mod-name">${escapeHtml(m.module)}</span>
                                <span class="dash-lv-badge ${meta.cls}">${meta.label}</span>
                                <span class="dash-mod-stats">
                                    <strong>${m.acc.toFixed(1)}%</strong>
                                    <span class="dash-muted">(${m.correct}/${m.total})</span>
                                    ${delta !== null ? `<span class="dash-delta ${delta >= 0 ? 'pos' : 'neg'}">${delta >= 0 ? '+' : ''}${delta.toFixed(0)}%</span>` : ''}
                                    <span class="dash-speed-tag ${speedCls}">${_dashFmtSec(m.avgSec)}/题</span>
                                </span>
                            </div>
                            <div class="dash-bar-track">
                                <div class="dash-bar-fill" style="width:${Math.min(100, m.acc).toFixed(1)}%; background:${meta.color};"></div>
                            </div>
                        </button>`;
                    }).join('')}
                </div>` : '<div class="dash-empty-chart">暂无作答数据</div>'}
            </div>

            <div class="dash-panel">
                <div class="dash-panel-head">
                    <h3>S / A / B / C 难度分级表现</h3>
                    <span class="dash-panel-sub">排查「送分题丢分」与「难题耗时」</span>
                </div>
                <div class="dash-diff-grid">
                    ${['S', 'A', 'B', 'C'].map(k => {
                        const d = diffMap[k];
                        const acc = d.total > 0 ? (d.correct / d.total) * 100 : 0;
                        const aSec = d.timeCnt > 0 ? (d.timeSum / d.timeCnt) : 0;
                        return `
                        <div class="dash-diff-card">
                            <div class="dash-diff-top">
                                <span class="dash-diff-badge" style="color:${d.color}; border-color:${d.color}33; background:${d.color}12;">${d.label}</span>
                                <strong style="font-size:18px; color:${d.total > 0 ? d.color : '#94a3b8'};">${d.total > 0 ? acc.toFixed(0) + '%' : '--'}</strong>
                            </div>
                            <div class="dash-bar-track" style="margin:6px 0;">
                                <div class="dash-bar-fill" style="width:${d.total > 0 ? acc.toFixed(1) : 0}%; background:${d.color};"></div>
                            </div>
                            <div class="dash-diff-meta">
                                <span>已做 ${d.total} 题（对 ${d.correct}）</span>
                                <span>均速 ${_dashFmtSec(aSec)}</span>
                            </div>
                        </div>`;
                    }).join('')}
                </div>
            </div>
        </div>

        <!-- 第三排全宽：二级子模块掌握度热力矩阵 -->
        <div class="dash-panel" style="margin-bottom:16px;">
            <div class="dash-panel-head">
                <div>
                    <h3 style="display:inline-block; margin-right:10px;">二级子模块掌握度热力矩阵</h3>
                    <span class="dash-panel-sub">按薄弱程度排序 · 绿≥80% / 蓝65-79% / 黄50-64% / 红&lt;50%</span>
                </div>
                <div class="dash-sub-tabs">
                    ${modParentOpts.map(m => `
                        <button type="button" class="dash-pill ${dashState.subModParent === m ? 'active' : ''}" onclick="setDashSubModParent('${escapeHtml(m)}')">${m === 'all' ? '全部模块' : escapeHtml(m)}</button>
                    `).join('')}
                </div>
            </div>
            ${shownSubs.length > 0 ? `
            <div class="dash-heat-grid">
                ${shownSubs.map(s => {
                    const meta = _dashMasteryMeta(s.acc, s.total);
                    return `
                    <div class="dash-heat-cell ${meta.cls}" title="${escapeHtml(s.module)} · ${escapeHtml(s.subModule)}：正确率 ${s.acc.toFixed(1)}%（${s.correct}/${s.total}），均速 ${_dashFmtSec(s.avgSec)}">
                        <div class="dash-heat-head">
                            <span class="dash-heat-name">${escapeHtml(s.subModule)}</span>
                            <span class="dash-heat-acc">${s.acc.toFixed(0)}%</span>
                        </div>
                        <div class="dash-heat-foot">
                            <span>${escapeHtml(s.module.replace('言语理解与表达', '言语'))}</span>
                            <span>${s.correct}/${s.total} · ${_dashFmtSec(s.avgSec)}</span>
                        </div>
                    </div>`;
                }).join('')}
            </div>` : '<div class="dash-empty-chart">当前筛选下暂无二级子模块作答数据</div>'}
        </div>

        <!-- 第四排双卡：做题速度分布与耗时黑洞 + 薄弱考点与提分建议 -->
        <div class="dash-grid-2">
            <div class="dash-panel">
                <div class="dash-panel-head">
                    <h3>做题速度分布 & 耗时黑洞</h3>
                    <span class="dash-panel-sub">各耗时区间正确率与超时错题 Top 8</span>
                </div>
                ${buildSpeedBucketsHtml(speedBuckets)}
                ${topSlowWrongs.length > 0 ? `
                <div class="dash-subblock-title">耗时黑洞错题（≥60秒且答错，点击右侧对照原题）</div>
                <div class="dash-chip-pool">
                    ${topSlowWrongs.map(w => `
                        <button type="button" class="q-ref" data-paper="${escapeHtml(w.paperId)}" data-q="${Number(w.serialNumber) || 1}">
                            ${escapeHtml(getPaperShortLabel(w.paperId))} · 第${w.serialNumber}题 · ${_dashFmtSec(w.sec)}
                        </button>`).join('')}
                </div>` : ''}
            </div>

            <div class="dash-panel">
                <div class="dash-panel-head">
                    <h3>高频失分考点 & 智能提分建议</h3>
                    <span class="dash-panel-sub">基于错题考点与复盘笔记自动诊断</span>
                </div>
                <div class="dash-advice-list">
                    ${adviceList.map(a => `<div class="dash-advice-item">${a.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')}</div>`).join('')}
                </div>
                ${topWeakTags.length > 0 ? `
                <div class="dash-subblock-title">高频失分考点 Top ${topWeakTags.length}</div>
                <div class="dash-tag-cloud">
                    ${topWeakTags.map(([t, c]) => `<span class="dash-weak-tag">${escapeHtml(t)} <b>×${c}</b></span>`).join('')}
                </div>` : ''}
                ${topReasons.length > 0 ? `
                <div class="dash-subblock-title">复盘错因标签统计</div>
                <div class="dash-tag-cloud">
                    ${topReasons.map(([t, c]) => `<span class="dash-reason-tag">${escapeHtml(t)} <b>${c}</b></span>`).join('')}
                </div>` : ''}
            </div>
        </div>

        <!-- 第五排：高频未掌握错题池（保留点击在右侧分屏打开原题功能） -->
        <div class="dash-panel">
            <div class="dash-panel-head">
                <h3>高频未掌握错题快查（${topWrongs.length} 题）</h3>
                <span class="dash-panel-sub">点击任意题号徽章在右侧分屏展开原题与解析</span>
            </div>
            ${topWrongs.length > 0 ? `
            <div class="dash-chip-pool">
                ${topWrongs.map(w => `
                    <button type="button" class="q-ref" data-paper="${escapeHtml(w.paperId)}" data-q="${Number(w.serialNumber) || 1}">
                        ${escapeHtml(getPaperShortLabel(w.paperId))} · 第${w.serialNumber}题（错${w.wrongCount || 1}次）
                    </button>`).join('')}
            </div>` : '<div class="dash-empty-chart">🎉 当前筛选下暂无未掌握错题！</div>'}
        </div>
    `;
    if (typeof updateChipStates === 'function') updateChipStates();
}
