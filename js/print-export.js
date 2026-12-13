// 公考通 · 离线打印排版与试卷导出模块 (js/print-export.js)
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
    try {
        const prefVer = (window.GKTStore ? window.GKTStore.readUserDataSnapshot() : {}).profilePrefs?.defaultPrintVersion;
        if (prefVer === 'v1' || prefVer === 'v2') currentExportTab = prefVer;
    } catch (e) {}
    switchExportVersionTab(currentExportTab);
    modal.style.display = 'flex';
}

function closePdfExportModal() {
    const modal = document.getElementById('pdf-export-modal');
    if (modal) modal.style.display = 'none';
    resumeTimersIfAllowed();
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
            tblHtml += `<td>${q ? getQuestionAnswer(q) : ''}</td>`;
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
            tblHtml += `<td>${q ? getQuestionAnswer(q) : ''}</td>`;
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

    // 打印前临时渲染全卷，打印结束后恢复分页防卡顿渲染
    isPrintingFullPaper = true;
    renderQuestions();
    generatePrintAnswerTable();

    setTimeout(() => {
        window.print();
        setTimeout(() => {
            document.body.classList.remove('print-version-1');
            isPrintingFullPaper = false;
            renderQuestions();
        }, 1000);
    }, 150);
}

