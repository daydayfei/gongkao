#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Step 1: 粉笔国考模拟题自动抓取与原始 JSON 落盘程序
========================================================================
功能：
  1. 启动可视化 Microsoft Edge（持久化登录目录 .edge_profile，首次手动登录一次，后续永久免登）
  2. 打开粉笔题库行测套卷页 -> 切换到「国考模拟题」
  3. 按命令行条件（页码 / 数量 / 年份 / 卷别关键词）逐套点进试卷：
     - 未交卷试卷：自动点击右上角「交卷」并确认交卷，进入完整解析页
     - 已交卷试卷：直接进入完整解析页
     - 若触发任何验证码/滑块/风控弹窗：立即暂停等待人工在浏览器里处理，绝不尝试绕过
  4. 从解析页 DOM 完整提取标题、6大模块章节、材料正文与图表、全部题干/选项/公式图/配图、
     标准答案、正确率、易错项、官方解析、粉笔原考点、题目来源，原样保存为：
     scripts/fenbi_mock_pipeline/raw_json/fenbi_mock_<paperId>.json
  5. 天然支持断点续抓：已保存的 paperId 自动跳过（加 --force 可强制重抓）。

常用命令示例：
  # 默认抓第 1 页最新 15 套（2027 终极 + 第 40~43 季全三类）
  python scripts/fenbi_mock_pipeline/step1_capture_mocks.py

  # 抓第 1~3 页，只抓「行政执法」类
  python scripts/fenbi_mock_pipeline/step1_capture_mocks.py --pages 1-3 --level 行政执法

  # 抓 2027 年全部国考模拟题（自动翻页直到年份 < 2027）
  python scripts/fenbi_mock_pipeline/step1_capture_mocks.py --year 2027 --pages 1-20

  # 单独抓取当前已打开的某一条解析页 URL
  python scripts/fenbi_mock_pipeline/step1_capture_mocks.py --url "https://spa.fenbi.com/ti/exam/solution/1_1_43ji02l?routecs=xingce&examcatid=1000191"
"""

import argparse
import hashlib
import json
import math
import os
import random
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from playwright.sync_api import Page, TimeoutError as PWTimeoutError, sync_playwright

PIPELINE_DIR = Path(__file__).resolve().parent
RAW_DIR = PIPELINE_DIR / "raw_json"
PROFILE_DIR = PIPELINE_DIR / ".edge_profile"

CATALOG_URL = "https://www.fenbi.com/spa/tiku/guide/realTest/xingce/xingce"

# 在粉笔解析页（spa.fenbi.com/ti/exam/solution/...）内执行的完整 DOM 提取脚本
EXTRACT_SOLUTION_JS = r"""(metaHint) => {
  const normUrl = (raw) => {
    let s = String(raw || '').trim();
    if (!s) return '';
    if (s.startsWith('//')) s = 'https:' + s;
    return s;
  };

  const isFormulaImg = (imgEl, src) => {
    const outer = imgEl ? (imgEl.outerHTML || '') : '';
    return /planet\/accessories\/formulas|flag=["']tex["']|class=["'][^"']*formula/i.test(outer + ' ' + src);
  };

  const extractRichBlock = (rootEl) => {
    if (!rootEl) return { text: '', html: '', images: [] };
    const images = [];
    const seenImgs = new Set();

    const walk = (node) => {
      if (!node) return '';
      if (node.nodeType === 3) {
        return node.nodeValue || '';
      }
      if (node.nodeType !== 1) return '';
      const tag = node.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style') return '';
      if (tag === 'br') return '\n';
      if (tag === 'img') {
        const src = normUrl(node.getAttribute('src') || node.getAttribute('data-src') || node.src);
        if (!src) return '';
        const isFormula = isFormulaImg(node, src);
        if (!seenImgs.has(src)) {
          seenImgs.add(src);
          images.push({ src, isFormula });
        }
        return isFormula ? `![公式](${src})` : `\n![配图](${src})\n`;
      }
      if (tag === 'table') {
        const rows = Array.from(node.querySelectorAll('tr')).map(tr =>
          Array.from(tr.querySelectorAll('th, td')).map(td =>
            walk(td).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|')
          )
        ).filter(r => r.length > 0);
        if (!rows.length) return '';
        const maxCols = Math.max(...rows.map(r => r.length));
        const padRow = (r) => {
          const copy = r.slice();
          while (copy.length < maxCols) copy.push('');
          return '| ' + copy.join(' | ') + ' |';
        };
        const sep = '| ' + Array(maxCols).fill('---').join(' | ') + ' |';
        const lines = [padRow(rows[0]), sep, ...rows.slice(1).map(padRow)];
        return '\n' + lines.join('\n') + '\n';
      }
      let inner = '';
      for (const ch of Array.from(node.childNodes)) {
        inner += walk(ch);
      }
      if (tag === 'p' || tag === 'div' || tag === 'li' || tag === 'section' || tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
        return inner + '\n';
      }
      return inner;
    };

    const text = walk(rootEl)
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    return {
      text,
      html: rootEl.innerHTML || '',
      images
    };
  };

  const title = (document.querySelector('.header-title')?.innerText || document.title || '').trim();

  // 1. 收集章节模块
  const chapters = Array.from(document.querySelectorAll('.chapter-container')).map(ch => ({
    name: (ch.querySelector('.chapter-name')?.innerText || '').trim(),
    numText: (ch.querySelector('.chapter-num')?.innerText || '').trim(),
    desc: (ch.querySelector('.chapter-desc')?.innerText || '').trim()
  }));

  // 2. 按文档顺序遍历章节、材料容器与单题，确保每题精确绑定所属模块与所属材料
  const materials = [];
  const matElToIdx = new Map();
  const getOrAddMaterial = (matContentEl) => {
    if (!matContentEl) return null;
    if (matElToIdx.has(matContentEl)) return matElToIdx.get(matContentEl);
    const rich = extractRichBlock(matContentEl);
    if (!rich.text && rich.images.length === 0) return null;
    const idx = materials.length;
    materials.push({
      index: idx,
      text: rich.text,
      html: rich.html,
      images: rich.images
    });
    matElToIdx.set(matContentEl, idx);
    return idx;
  };

  const questions = [];
  let currentModule = '';
  const orderedNodes = document.querySelectorAll('.chapter-container, app-ti[data-question-key]');

  for (const el of Array.from(orderedNodes)) {
    if (el.classList.contains('chapter-container')) {
      const chName = (el.querySelector('.chapter-name')?.innerText || '').trim();
      if (chName) currentModule = chName;
      continue;
    }

    const qKey = el.getAttribute('data-question-key') || '';
    const serialRaw = (el.querySelector('.title-index')?.innerText || '').trim();
    const serialMatch = serialRaw.match(/\d+/);
    const serial = serialMatch ? parseInt(serialMatch[0], 10) : (questions.length + 1);
    const typeLabel = (el.querySelector('.title-type-name')?.innerText || '单选题').trim();

    // 查找是否处于左右分屏材料容器内
    let materialIndex = null;
    const resizable = el.closest('app-resizable, .resizable-container');
    if (resizable) {
      const matEl = resizable.querySelector('app-materials .material-content, .material-content');
      if (matEl) materialIndex = getOrAddMaterial(matEl);
    }

    // 题干
    const stemEl = el.querySelector('app-question-choice app-format-html, .question-title app-format-html, .question-content app-format-html');
    const stemRich = extractRichBlock(stemEl);

    // 选项（同时兼容单选题 app-choice-radio 与多选题 app-choice-checkbox）
    const optNodes = el.querySelectorAll('app-choice-radio ul.choice-radios li.choice-radio, ul.choice-radios li.choice-radio, app-choice-checkbox ul.choice-checkboxs li.choice-checkbox, ul.choice-checkboxs li.choice-checkbox');
    const options = Array.from(optNodes).map((li, oi) => {
      const keyEl = li.querySelector('.input-radio, .input-checkbox, .choice-label, .radio-label');
      let key = (keyEl?.innerText || '').trim().replace(/[^A-F]/gi, '').toUpperCase();
      if (!key) key = String.fromCharCode(65 + oi);
      const textEl = li.querySelector('p.input-text, .input-text, app-format-html');
      const optRich = extractRichBlock(textEl || li);
      return {
        key,
        text: optRich.text,
        html: optRich.html,
        images: optRich.images
      };
    });

    // 答案、正确率、易错项
    const correctAnswer = (el.querySelector('.overall-item-value.correct-answer')?.innerText || '')
      .trim().replace(/[^A-F]/gi, '').toUpperCase();
    const correctRate = (el.querySelector('.overall-item-value.correct-rate')?.innerText || '').trim();
    const errorProne = (el.querySelector('.overall-item-value.error-prone')?.innerText || '').trim();

    // 解析正文
    const analysisEl = el.querySelector('app-result-common section[id^="section-solution-"] .content app-format-html, section[id^="section-solution-"] .content');
    const analysisRich = extractRichBlock(analysisEl);

    // 考点与来源
    const keypoints = Array.from(el.querySelectorAll('app-result-common app-solution-keypoint .solution-keypoint-item-name, .solution-keypoint-item-name'))
      .map(n => (n.innerText || '').trim())
      .filter(Boolean);
    const source = (el.querySelector('app-result-common section[id^="section-source-"] .content, section[id^="section-source-"] .content')?.innerText || '').trim();

    questions.push({
      questionKey: qKey,
      serial,
      typeLabel,
      module: currentModule,
      materialIndex,
      stemText: stemRich.text,
      stemHtml: stemRich.html,
      stemImages: stemRich.images,
      options,
      correctAnswer,
      correctRate,
      errorProne,
      analysisText: analysisRich.text,
      analysisHtml: analysisRich.html,
      analysisImages: analysisRich.images,
      keypoints,
      source
    });
  }

  return {
    paperId: (metaHint && metaHint.paperId) ? String(metaHint.paperId) : '',
    combineKey: (metaHint && metaHint.combineKey) ? String(metaHint.combineKey) : '',
    title: title || (metaHint && metaHint.title) || '',
    difficulty: (metaHint && metaHint.difficulty) ? String(metaHint.difficulty) : '',
    url: location.href,
    capturedAt: new Date().toISOString(),
    chapters,
    materials,
    questions
  };
}"""


def parse_pages_arg(spec: str) -> List[int]:
    """解析页码参数，例如 '1' -> [1], '1-3' -> [1,2,3], '1,3,5' -> [1,3,5]"""
    pages: List[int] = []
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            pages.extend(range(int(a), int(b) + 1))
        else:
            pages.append(int(part))
    return sorted(set(p for p in pages if p >= 1))


def safe_filename(text: str) -> str:
    return re.sub(r'[\\/:*?"<>|\s]+', "_", text.strip())[:64]


def rand_wait(page: Page, lo_sec: float, hi_sec: float) -> float:
    """随机等待（毫秒级抖动），避免固定周期请求"""
    sec = random.uniform(lo_sec, hi_sec)
    page.wait_for_timeout(int(sec * 1000))
    return sec


def rand_sleep(lo_sec: float, hi_sec: float) -> float:
    sec = random.uniform(lo_sec, hi_sec)
    time.sleep(sec)
    return sec


def check_captcha_and_pause(page: Page) -> None:
    """如检测到滑块/验证码弹窗，暂停等待人工完成，绝不尝试自动绕过"""
    has_cap = page.evaluate("""() => {
      const txt = document.body ? document.body.innerText : '';
      return /请完成安全验证|滑动验证|点击完成验证|图形验证码|拖动下方滑块/.test(txt);
    }""")
    if has_cap:
        print("\n[!] 检测到粉笔安全验证/滑块，请在弹出的 Edge 窗口中手动完成验证后，回到终端按回车继续...")
        input()


def ensure_logged_in(page: Page) -> None:
    """确认粉笔账号已登录；若未登录则等待用户在可视化窗口中扫码登录"""
    page.goto(CATALOG_URL, wait_until="domcontentloaded", timeout=30000)
    page.wait_for_timeout(1800)

    def is_logged_in() -> bool:
        try:
            return bool(page.evaluate(r"""async () => {
              try {
                const r = await fetch('https://login.fenbi.com/api/users/info', { credentials: 'include' });
                if (r.ok) {
                  const j = await r.json();
                  return !!(j && (j.id || j.userId || j.nickname || j.phone));
                }
              } catch (e) {}
              const txt = document.body ? document.body.innerText : '';
              return !/立即登录|注册\/登录/.test(txt) && !!document.querySelector('.user-avatar, .avatar, app-user-info');
            }"""))
        except Exception:
            return False

    if is_logged_in():
        print("[OK] 检测到粉笔账号已登录，直接开始抓取。")
        return

    print("\n============================================================")
    print("请在弹出的 Edge 浏览器窗口中登录你的粉笔账号（扫码或密码均可）。")
    print("登录状态将持久化保存在 .edge_profile 目录，下次运行无需重新登录。")
    print("============================================================\n")
    for _ in range(150):  # 最多等 5 分钟
        time.sleep(2)
        if is_logged_in():
            print("[OK] 粉笔登录成功！继续执行...")
            return
    raise RuntimeError("等待粉笔登录超时，请重新运行脚本。")


def open_guokao_mock_tab(page: Page) -> None:
    """打开套卷列表页并切换到「国考模拟题」分类"""
    if "realTest/xingce/xingce" not in page.url:
        page.goto(CATALOG_URL, wait_until="domcontentloaded", timeout=30000)
    page.wait_for_selector("nav.shenlun-categories, .shenlun-categories", timeout=20000)
    check_captcha_and_pause(page)

    tab = page.locator("nav.shenlun-categories >> text=国考模拟题").first
    if tab.count() == 0:
        tab = page.get_by_text("国考模拟题", exact=True).first
    rand_wait(page, 0.5, 1.2)
    tab.click()
    page.wait_for_selector("app-paper-item .paper-item", timeout=20000)
    rand_wait(page, 1.0, 2.2)


def fetch_catalog_page_via_api(page: Page, page_num_1based: int) -> Tuple[List[Dict[str, Any]], int]:
    """在已登录的粉笔页面上下文中调用粉笔目录列表接口，获取该页完整元信息（id/combineKey/name/difficulty/exercise）"""
    to_page = page_num_1based - 1
    data = page.evaluate(
        """async (toPage) => {
          const url = `https://tiku.fenbi.com/api/xingce/papers/v2?labelId=2972&toPage=${toPage}&pageSize=15&examcatid=1000191&kav=100&av=100&hav=100&app=web`;
          const res = await fetch(url, { credentials: 'include' });
          if (!res.ok) return { error: res.status };
          return await res.json();
        }""",
        to_page,
    )
    if not isinstance(data, dict) or data.get("error"):
        return [], 0
    items = data.get("datas") or data.get("list") or []
    total_pages = int(data.get("totalPage") or 0)
    if total_pages <= 0:
        pinfo = data.get("pageInfo") if isinstance(data.get("pageInfo"), dict) else {}
        total_item = int(data.get("totalItem") or data.get("total") or pinfo.get("totalItem") or pinfo.get("total") or 0)
        page_size = int(data.get("pageSize") or pinfo.get("pageSize") or 15)
        total_pages = max(1, math.ceil(total_item / max(1, page_size))) if total_item > 0 else max(1, page_num_1based)
    return items, total_pages


def goto_catalog_page_number(page: Page, page_num_1based: int, expected_first_name: str = "") -> None:
    """在目录页（fb-pager .paging .item）可靠翻到指定页码（1-based），带随机间隔与首条校验"""
    if page_num_1based <= 1:
        return

    def has_expected_card() -> bool:
        if not expected_first_name:
            return False
        try:
            return page.locator("app-paper-item .paper-item").filter(has_text=expected_first_name).count() > 0
        except Exception:
            return False

    if has_expected_card():
        return

    page.wait_for_selector("fb-pager .paging .item", timeout=15000)

    for _attempt in range(page_num_1based + 6):
        if has_expected_card():
            return

        # 1. 目标页码按钮已可见 -> 直接点击
        exact_btn = page.locator("fb-pager .paging .item").filter(
            has_text=re.compile(rf"^\s*{page_num_1based}\s*$")
        ).first
        try:
            if exact_btn.count() > 0 and exact_btn.is_visible(timeout=600):
                rand_wait(page, 0.5, 1.3)
                exact_btn.click()
                rand_wait(page, 1.1, 2.2)
                if not expected_first_name or has_expected_card():
                    return
        except Exception:
            pass

        # 2. 若目标页码较靠后未直接显示，点当前可见的最大数字页（小于等于目标页）快速跳进，或点下一页箭头
        jumped = False
        try:
            items = page.locator("fb-pager .paging .item")
            cnt = items.count()
            best_idx = -1
            best_num = -1
            cur_num = 1
            for i in range(cnt):
                el = items.nth(i)
                txt = (el.inner_text() or "").strip()
                if txt.isdigit():
                    n = int(txt)
                    cls = el.get_attribute("class") or ""
                    if "active" in cls:
                        cur_num = n
                    if cur_num < n <= page_num_1based and n > best_num:
                        best_num = n
                        best_idx = i
            if best_idx >= 0:
                rand_wait(page, 0.5, 1.2)
                items.nth(best_idx).click()
                rand_wait(page, 1.0, 2.0)
                jumped = True
        except Exception:
            pass

        if not jumped:
            # 兜底点击下一页箭头（fb-pager .paging .item 最后一个或含 .houpage）
            nxt = page.locator("fb-pager .paging .item:has(.houpage), fb-pager .paging .item:last-child").first
            try:
                if nxt.count() > 0 and nxt.is_visible(timeout=600):
                    rand_wait(page, 0.6, 1.4)
                    nxt.click()
                    rand_wait(page, 1.1, 2.2)
                else:
                    break
            except Exception:
                break


def submit_exercise_and_wait_solution(page: Page) -> None:
    """在答题页（/ti/exam/exercise/）模拟自然停顿后点击交卷 -> 确认 -> 进入解析页"""
    check_captcha_and_pause(page)

    if "/ti/exam/exercise/" in page.url:
        # 等待「交卷」按钮出现（兼容 button / div / span / a）
        submit_btn = page.locator("button:has-text('交卷'), a:has-text('交卷'), .submit-btn, .exam-submit-btn").first
        if submit_btn.count() == 0:
            submit_btn = page.get_by_text("交卷", exact=True).first
        submit_btn.wait_for(state="visible", timeout=20000)
        rand_wait(page, 1.4, 3.4)
        submit_btn.click()
        rand_wait(page, 0.9, 2.2)

        # 确认弹窗（「你还有题目未做完，确认交卷吗？」-> 按钮文字为「确认」，兼容 div/span/button）
        clicked_confirm = False
        for text_exact in ("确认", "确认交卷", "确定交卷", "确定"):
            loc = page.get_by_text(text_exact, exact=True).last
            try:
                if loc.is_visible(timeout=1200):
                    loc.click()
                    clicked_confirm = True
                    break
            except Exception:
                pass
        if not clicked_confirm:
            for sel in (
                ".ant-modal button:has-text('确认')",
                ".ant-modal button:has-text('确定')",
                "button.confirm-btn",
                "button:has-text('确认')",
                "button:has-text('确定')",
            ):
                loc = page.locator(sel).last
                try:
                    if loc.is_visible(timeout=800):
                        loc.click()
                        break
                except Exception:
                    pass

        # 等待跳转离开答题页（通常先到 report 或直接到 solution）
        page.wait_for_function(
            "() => !location.href.includes('/ti/exam/exercise/')",
            timeout=30000,
        )
        rand_wait(page, 1.2, 2.6)
        check_captcha_and_pause(page)

    # 若落在报告页（/ti/exam/report/），点击「全部解析 / 查看解析」进入解析页
    if "/ti/exam/report/" in page.url:
        rand_wait(page, 0.8, 1.8)
        for text_exact in ("查看全部解析", "全部解析", "查看解析"):
            loc = page.get_by_text(text_exact, exact=True).first
            try:
                if loc.is_visible(timeout=2000):
                    loc.click()
                    break
            except Exception:
                pass
        else:
            for sel in (
                "button:has-text('全部解析')",
                "a:has-text('全部解析')",
                "button:has-text('查看解析')",
                "a:has-text('查看解析')",
            ):
                loc = page.locator(sel).first
                try:
                    if loc.is_visible(timeout=1500):
                        loc.click()
                        break
                except Exception:
                    pass
        page.wait_for_function(
            "() => location.href.includes('/ti/exam/solution/')",
            timeout=25000,
        )
        rand_wait(page, 1.2, 2.5)


def extract_current_solution_page(page: Page, meta_hint: Dict[str, Any]) -> Dict[str, Any]:
    """等待解析页全部题目与答案就绪并提取完整原始 JSON"""
    check_captcha_and_pause(page)
    page.wait_for_selector(".header-title", timeout=25000)
    page.wait_for_selector("app-ti[data-question-key]", timeout=25000)
    # 等待答案区渲染完成
    page.wait_for_selector(".overall-item-value.correct-answer", timeout=25000)
    rand_wait(page, 1.1, 2.4)

    # 模拟自然滚动浏览触发可能懒加载的节点
    page.evaluate("() => window.scrollTo(0, Math.floor(document.body.scrollHeight * 0.45))")
    rand_wait(page, 0.4, 1.0)
    page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
    rand_wait(page, 0.5, 1.1)
    page.evaluate("() => window.scrollTo(0, 0)")
    rand_wait(page, 0.3, 0.8)

    data = page.evaluate(EXTRACT_SOLUTION_JS, meta_hint)
    if not data.get("paperId"):
        m = re.search(r"/solution/([^/?#]+)", page.url)
        data["paperId"] = m.group(1) if m else hashlib.sha1(data.get("title", "").encode("utf-8")).hexdigest()[:10]
    return data


def save_raw_paper_json(data: Dict[str, Any]) -> Path:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    pid = str(data.get("paperId") or "unknown")
    fname = f"fenbi_mock_{pid}.json"
    out_path = RAW_DIR / fname
    tmp_path = RAW_DIR / (fname + ".tmp")
    tmp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_path.replace(out_path)
    return out_path


def create_exercise_via_api(page: Page, paper_id: str) -> str:
    """直接调用粉笔创建练习接口，0 翻页获取 exercise key；遇到 403 立刻抛出限频异常"""
    if "fenbi.com" not in (page.url or ""):
        page.goto(CATALOG_URL, wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(1200)
    res = page.evaluate(
        r"""async (pid) => {
          const url = 'https://tiku.fenbi.com/api/xingce/exercises?app=web&kav=131&av=143&hav=128&version=3.0.0.0';
          const r = await fetch(url, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
            body: `type=1&paperId=${encodeURIComponent(pid)}&exerciseTimeMode=2`
          });
          let data = null;
          let text = '';
          try { text = await r.text(); data = JSON.parse(text); } catch (e) {}
          return { status: r.status, key: (data && data.key) ? String(data.key) : '', snippet: text.slice(0, 160) };
        }""",
        str(paper_id),
    )
    status = int(res.get("status") or 0)
    if status == 403:
        raise RuntimeError(f"粉笔接口返回 HTTP 403（单日创建练习限频或风控）：{res.get('snippet')}")
    key = str(res.get("key") or "").strip()
    if status == 200 and key:
        return key
    raise RuntimeError(f"创建练习接口异常 (HTTP {status})：{res.get('snippet')}")


def capture_single_paper_from_catalog(
    page: Page,
    item: Dict[str, Any],
    page_num: int,
) -> Optional[Path]:
    pid = str(item.get("id") or "")
    name = str(item.get("name") or "").strip()
    ckey = str(item.get("combineKey") or "")
    diff = ""
    pmeta = item.get("paperMeta") or {}
    if isinstance(pmeta, dict) and pmeta.get("difficulty") is not None:
        diff = str(pmeta.get("difficulty"))
    meta_hint = {"paperId": pid, "combineKey": ckey, "title": name, "difficulty": diff}

    # 若目录接口已知历史交卷记录（finishCount > 0），可直接查看或通过直达接口创建练习
    ex = item.get("exercise") or {}
    ex_key = ex.get("key") if isinstance(ex, dict) else None
    ex_status = ex.get("status") if isinstance(ex, dict) else None

    if ex_key and ex_status == 1:
        sol_url = f"https://spa.fenbi.com/ti/exam/solution/{ex_key}?routecs=xingce&examcatid=1000191"
        print(f"  -> 已交卷，直达解析页：{sol_url}")
        page.goto(sol_url, wait_until="domcontentloaded", timeout=30000)
    elif ex_key and ex_status == 0:
        ex_url = f"https://spa.fenbi.com/ti/exam/exercise/{ex_key}?routecs=xingce&examcatid=1000191"
        print(f"  -> 未完成答题，打开答题页准备交卷：{ex_url}")
        page.goto(ex_url, wait_until="domcontentloaded", timeout=30000)
        submit_exercise_and_wait_solution(page)
    else:
        # 0 翻页直达：直接调用创建练习接口并跳转答题页交卷
        print(f"  -> 0 翻页直达创建练习：{name} (paperId={pid})")
        new_key = create_exercise_via_api(page, pid)
        ex_url = f"https://spa.fenbi.com/ti/exam/exercise/{new_key}?routecs=xingce&examcatid=1000191"
        page.goto(ex_url, wait_until="domcontentloaded", timeout=30000)
        rand_wait(page, 0.8, 1.8)
        submit_exercise_and_wait_solution(page)

    # 提取并落盘
    raw_data = extract_current_solution_page(page, meta_hint)
    q_cnt = len(raw_data.get("questions") or [])
    m_cnt = len(raw_data.get("materials") or [])
    ans_cnt = sum(1 for q in (raw_data.get("questions") or []) if q.get("correctAnswer"))
    if q_cnt == 0:
        print(f"  [WARN] 未提取到题目：{name} ({page.url})")
        return None

    out_path = save_raw_paper_json(raw_data)
    print(f"  [OK] 已保存 {out_path.name}（{q_cnt} 题 / {ans_cnt} 答案 / {m_cnt} 材料）")
    return out_path


def main():
    parser = argparse.ArgumentParser(description="Step 1: 粉笔国考模拟题自动抓取与原始 JSON 落盘")
    parser.add_argument("--pages", default="1", help="要抓取的目录页码（1-based），如 '1'、'1-3'、'2,4'（默认 1）")
    parser.add_argument("--limit", type=int, default=15, help="本次最多抓取套数（默认 15）")
    parser.add_argument("--year", type=int, default=0, help="按年份过滤标题，如 2027（0=不限）")
    parser.add_argument("--level", default="", help="按卷别关键词过滤标题，如 '行政执法'、'副省级'、'地市级'")
    parser.add_argument("--url", default="", help="直接抓取单个已交卷解析页 URL")
    parser.add_argument("--force", action="store_true", help="强制覆盖已存在的 raw_json 文件")
    parser.add_argument("--min-delay", type=float, default=4.5, help="每套试卷之间的最小随机间隔秒数（默认 4.5）")
    parser.add_argument("--max-delay", type=float, default=11.5, help="每套试卷之间的最大随机间隔秒数（默认 11.5）")
    parser.add_argument("--rest-every", type=int, default=10, help="每隔约 N 套触发一次长休眠（20~45秒随机，默认 10，0=关闭）")
    parser.add_argument("--auto-import", action="store_true", help="每抓完一页及全部结束时自动调用 step2_parse_import.py 入库")
    args = parser.parse_args()

    RAW_DIR.mkdir(parents=True, exist_ok=True)
    PROFILE_DIR.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            user_data_dir=str(PROFILE_DIR),
            channel="msedge",
            headless=False,
            viewport={"width": 1366, "height": 900},
            args=["--disable-blink-features=AutomationControlled"],
        )
        page = ctx.pages[0] if ctx.pages else ctx.new_page()

        try:
            ensure_logged_in(page)

            if args.url:
                print(f"[SINGLE] 直接抓取解析页：{args.url}")
                page.goto(args.url, wait_until="domcontentloaded", timeout=30000)
                submit_exercise_and_wait_solution(page)
                raw = extract_current_solution_page(page, {})
                out_path = save_raw_paper_json(raw)
                print(f"[DONE] 已保存：{out_path}（{len(raw.get('questions') or [])} 题）")
                return

            open_guokao_mock_tab(page)
            target_pages = parse_pages_arg(args.pages)
            captured = 0
            skipped = 0
            failed = 0
            consec_fail = 0
            aborted_by_limit = False
            next_rest_at = random.randint(max(4, args.rest_every - 2), args.rest_every + 2) if args.rest_every > 0 else 0

            for pg in target_pages:
                if captured >= args.limit or aborted_by_limit:
                    break
                items, total_pages = fetch_catalog_page_via_api(page, pg)
                print(f"\n=== 目录第 {pg}/{total_pages} 页：获取到 {len(items)} 套国考模拟题 ===")
                if not items:
                    print("[WARN] 该页未获取到列表数据，停止翻页。")
                    break

                page_new_cnt = 0
                for idx, it in enumerate(items, 1):
                    if captured >= args.limit or aborted_by_limit:
                        break
                    pid = str(it.get("id") or "")
                    name = str(it.get("name") or "").strip()

                    if args.year and f"{args.year}年" not in name and str(args.year) not in name:
                        continue
                    if args.level and args.level not in name:
                        continue

                    existing = RAW_DIR / f"fenbi_mock_{pid}.json"
                    if existing.exists() and not args.force:
                        print(f"[{idx}/{len(items)}] 已存在跳过：{name} ({existing.name})")
                        skipped += 1
                        continue

                    print(f"\n[{idx}/{len(items)}] 开始处理：{name} (id={pid})")
                    try:
                        saved = capture_single_paper_from_catalog(page, it, pg)
                        if saved:
                            captured += 1
                            page_new_cnt += 1
                            consec_fail = 0
                        else:
                            failed += 1
                            consec_fail += 1
                    except Exception as e:
                        failed += 1
                        consec_fail += 1
                        print(f"  [ERROR] 抓取失败 ({name}): {e}")

                    if consec_fail >= 3:
                        print("\n[熔断停止] 连续 3 套抓取失败（大概率触发粉笔单日创建练习 403 限频或冷却）。已自动停止，请次日或冷却后重新运行（自动断点续抓）。")
                        aborted_by_limit = True
                        break

                    # 拟人化随机间隔 + 周期性长休眠，避免固定节奏触发风控
                    if captured < args.limit:
                        if next_rest_at > 0 and captured >= next_rest_at:
                            rest_s = rand_sleep(20.0, 45.0)
                            print(f"  [休眠] 已连续抓取 {captured} 套，拟人化长休息 {rest_s:.1f} 秒...")
                            next_rest_at = captured + random.randint(max(4, args.rest_every - 2), args.rest_every + 2)
                        else:
                            wait_s = rand_sleep(max(1.5, args.min_delay), max(args.min_delay + 1.0, args.max_delay))
                            print(f"  [等待] 随机停顿 {wait_s:.1f} 秒后继续...")

                if args.auto_import and page_new_cnt > 0:
                    print(f"\n[自动入库] 第 {pg} 页新增 {page_new_cnt} 套，正在执行 Step 2 增量入库...")
                    subprocess.call([sys.executable, str(PIPELINE_DIR / "step2_parse_import.py")])

            print("\n============================================================")
            print(f"[Step 1 完成] 新保存: {captured} 套 | 已存在跳过: {skipped} 套 | 失败: {failed} 套")
            print(f"原始 JSON 目录: {RAW_DIR}")
            print("下一步请执行: python scripts/fenbi_mock_pipeline/step2_parse_import.py")
            print("============================================================")
        finally:
            ctx.close()


if __name__ == "__main__":
    main()
