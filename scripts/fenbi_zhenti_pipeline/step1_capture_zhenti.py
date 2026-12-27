#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Step 1 (真题): 粉笔近 10 年全国行测历年真题全量抓取与原始 JSON 落盘程序
========================================================================
功能：
  1. 复用已持久化的本机 Edge 登录目录（scripts/fenbi_mock_pipeline/.edge_profile），免重复扫码
  2. 打开粉笔行测套卷页 -> 自动读取顶部全部考区分类（国考 + 全国各省，自动排除「推荐 / 国考模拟题 / 省考模拟题」）
  3. 动态拦截每个考区的列表接口（自动获取 labelId，无需硬编码），按年份过滤（默认 >= 2016 年）
  4. 逐套点进试卷（未交卷自动拟人化随机停顿后点「交卷 -> 确认」进解析页；已交卷直达解析页），
     完整提取题干、选项、材料图文、答案、全站正确率、易错项、官方解析、粉笔原考点、来源，
     全量保存为：scripts/fenbi_zhenti_pipeline/raw_json/fenbi_zt_<paperId>.json
  5. 天然支持断点续抓、拟人化随机抖动间隔、周期性长休眠与验证码自动暂停。

常用命令示例：
  # 优先抓取 国考 + 浙江 + 福建 2016 年至今全部真题并每地区自动融合回填
  python scripts/fenbi_zhenti_pipeline/step1_capture_zhenti.py --regions 国考,浙江,福建 --min-year 2016 --auto-merge

  # 抓取全国全部考区 2016 年至今全部行测真题（全量保存 + 自动融合回填）
  python scripts/fenbi_zhenti_pipeline/step1_capture_zhenti.py --all-regions --min-year 2016 --auto-merge
"""

import argparse
import json
import math
import random
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import Page, sync_playwright

ZT_DIR = Path(__file__).resolve().parent
REPO_ROOT = ZT_DIR.parent.parent
MOCK_PIPELINE_DIR = REPO_ROOT / "scripts" / "fenbi_mock_pipeline"
RAW_DIR = ZT_DIR / "raw_json"
PROFILE_DIR = MOCK_PIPELINE_DIR / ".edge_profile"

# 复用模拟题管线的核心浏览器函数与 DOM 提取器
sys.path.insert(0, str(MOCK_PIPELINE_DIR))
import step1_capture_mocks as m1  # noqa: E402

SKIP_CATEGORIES = {"推荐", "国考模拟题", "省考模拟题", "模拟题", "模考"}


def list_real_exam_categories(page: Page) -> List[str]:
    """读取顶部 nav.shenlun-categories 中全部历年真题考区名称（优先排 国考 -> 浙江 -> 福建 -> 其余省份）"""
    if "realTest/xingce/xingce" not in page.url:
        page.goto(m1.CATALOG_URL, wait_until="domcontentloaded", timeout=30000)
    page.wait_for_selector("nav.shenlun-categories, .shenlun-categories", timeout=20000)
    m1.check_captcha_and_pause(page)
    m1.rand_wait(page, 0.8, 1.5)

    raw_names: List[str] = page.evaluate("""() => {
      const nav = document.querySelector('nav.shenlun-categories, .shenlun-categories');
      if (!nav) return [];
      return Array.from(nav.querySelectorAll('a, li, span, div, button'))
        .filter(el => el.children.length === 0)
        .map(el => (el.innerText || '').trim())
        .filter(t => t && t.length <= 10);
    }""")
    uniq = []
    for n in raw_names:
        if n in SKIP_CATEGORIES or n in uniq:
            continue
        uniq.append(n)

    priority = {"国考": 1, "浙江": 2, "福建": 3}
    uniq.sort(key=lambda x: (priority.get(x, 99), x))
    return uniq


def open_region_tab_and_get_label_id(page: Page, region_name: str) -> Tuple[Optional[str], List[Dict[str, Any]], int]:
    """点击指定考区 Tab，同步拦截 tiku.fenbi.com/api/xingce/papers/v2 获取其 labelId 与第 1 页数据"""
    if "realTest/xingce/xingce" not in page.url:
        page.goto(m1.CATALOG_URL, wait_until="domcontentloaded", timeout=30000)
    page.wait_for_selector("nav.shenlun-categories, .shenlun-categories", timeout=20000)
    m1.check_captcha_and_pause(page)

    tab = page.locator("nav.shenlun-categories, .shenlun-categories").get_by_text(region_name, exact=True).first
    if tab.count() == 0:
        print(f"  [WARN] 未找到考区标签：{region_name}")
        return None, [], 0

    captured_resp: Dict[str, Any] = {}

    def on_resp(resp):
        if "tiku.fenbi.com/api/xingce/papers/v2" in resp.url and resp.status == 200:
            try:
                qs = parse_qs(urlparse(resp.url).query)
                lbl = (qs.get("labelId") or [None])[0]
                body = resp.json()
                captured_resp["labelId"] = lbl
                captured_resp["body"] = body
            except Exception:
                pass

    page.on("response", on_resp)
    try:
        m1.rand_wait(page, 0.5, 1.2)
        tab.click()
        page.wait_for_selector("app-paper-item .paper-item", timeout=20000)
        m1.rand_wait(page, 1.0, 2.0)
    finally:
        page.remove_listener("response", on_resp)

    lbl_id = captured_resp.get("labelId")
    body = captured_resp.get("body") or {}
    items = body.get("datas") or body.get("list") or []
    total_pages = int(body.get("totalPage") or 0)
    if total_pages <= 0:
        pinfo = body.get("pageInfo") if isinstance(body.get("pageInfo"), dict) else {}
        total_item = int(body.get("totalItem") or body.get("total") or pinfo.get("totalItem") or pinfo.get("total") or len(items))
        page_size = int(body.get("pageSize") or pinfo.get("pageSize") or 15)
        total_pages = max(1, math.ceil(total_item / max(1, page_size)))
    return lbl_id, items, total_pages


def fetch_region_page_via_api(page: Page, label_id: str, page_num_1based: int) -> Tuple[List[Dict[str, Any]], int]:
    to_page = page_num_1based - 1
    data = page.evaluate(
        """async ({ labelId, toPage }) => {
          const url = `https://tiku.fenbi.com/api/xingce/papers/v2?labelId=${encodeURIComponent(labelId)}&toPage=${toPage}&pageSize=15&examcatid=1000191&kav=100&av=100&hav=100&app=web`;
          const res = await fetch(url, { credentials: 'include' });
          if (!res.ok) return { error: res.status };
          return await res.json();
        }""",
        {"labelId": label_id, "toPage": to_page},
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


def extract_year_from_title(name: str) -> Optional[int]:
    m = re.search(r"(20\d{2})", name or "")
    return int(m.group(1)) if m else None


def save_raw_zhenti_json(data: Dict[str, Any], region_name: str) -> Path:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    data["catalogRegion"] = region_name
    pid = str(data.get("paperId") or "unknown")
    fname = f"fenbi_zt_{pid}.json"
    out_path = RAW_DIR / fname
    tmp_path = RAW_DIR / (fname + ".tmp")
    tmp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_path.replace(out_path)
    return out_path


def capture_single_zhenti(page: Page, item: Dict[str, Any], region_name: str, page_num: int) -> Optional[Path]:
    pid = str(item.get("id") or "")
    name = str(item.get("name") or "").strip()
    ckey = str(item.get("combineKey") or "")
    diff = ""
    pmeta = item.get("paperMeta") or {}
    if isinstance(pmeta, dict) and pmeta.get("difficulty") is not None:
        diff = str(pmeta.get("difficulty"))
    meta_hint = {"paperId": pid, "combineKey": ckey, "title": name, "difficulty": diff}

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
        m1.submit_exercise_and_wait_solution(page)
    else:
        print(f"  -> 0 翻页直达创建练习：{name} (paperId={pid})")
        new_key = m1.create_exercise_via_api(page, pid)
        ex_url = f"https://spa.fenbi.com/ti/exam/exercise/{new_key}?routecs=xingce&examcatid=1000191"
        page.goto(ex_url, wait_until="domcontentloaded", timeout=30000)
        m1.rand_wait(page, 0.8, 1.8)
        m1.submit_exercise_and_wait_solution(page)

    raw_data = m1.extract_current_solution_page(page, meta_hint)
    q_cnt = len(raw_data.get("questions") or [])
    m_cnt = len(raw_data.get("materials") or [])
    rate_cnt = sum(1 for q in (raw_data.get("questions") or []) if q.get("correctRate"))
    if q_cnt == 0:
        print(f"  [WARN] 未提取到题目：{name} ({page.url})")
        return None

    out_path = save_raw_zhenti_json(raw_data, region_name)
    print(f"  [OK] 已保存 {out_path.name}（{q_cnt} 题 / {rate_cnt} 正确率 / {m_cnt} 材料）")
    return out_path


def main():
    parser = argparse.ArgumentParser(description="Step 1 (真题): 粉笔近 10 年全国行测真题全量抓取")
    parser.add_argument("--regions", default="国考,浙江,福建", help="逗号分隔的考区列表（默认 国考,浙江,福建）")
    parser.add_argument("--all-regions", action="store_true", help="抓取粉笔目录中全部真题考区（国考 + 全国各省）")
    parser.add_argument("--min-year", type=int, default=2016, help="最早年份（默认 2016）")
    parser.add_argument("--include-xuandiao", action="store_true", help="是否包含选调生真题（默认排除）")
    parser.add_argument("--limit", type=int, default=2000, help="本次最多抓取套数（默认 2000）")
    parser.add_argument("--force", action="store_true", help="强制覆盖已存在的 raw_json")
    parser.add_argument("--min-delay", type=float, default=4.5, help="每套之间最小随机间隔秒数")
    parser.add_argument("--max-delay", type=float, default=11.5, help="每套之间最大随机间隔秒数")
    parser.add_argument("--rest-every", type=int, default=10, help="每隔约 N 套长休眠 20~45s")
    parser.add_argument("--auto-merge", action="store_true", help="每个考区抓完后自动运行 step2_merge_zhenti.py 融合回填")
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
            m1.ensure_logged_in(page)
            all_cats = list_real_exam_categories(page)
            if args.all_regions:
                target_regions = all_cats
            else:
                req_list = [r.strip() for r in args.regions.split(",") if r.strip()]
                target_regions = [r for r in req_list if r in all_cats] or req_list

            print(f"[PLAN] 计划抓取考区 ({len(target_regions)} 个，年份 >= {args.min_year}): {', '.join(target_regions)}")

            captured = 0
            skipped = 0
            failed = 0
            consec_fail = 0
            aborted_by_limit = False
            next_rest_at = random.randint(max(4, args.rest_every - 2), args.rest_every + 2) if args.rest_every > 0 else 0

            for reg in target_regions:
                if captured >= args.limit or aborted_by_limit:
                    break
                print(f"\n================ 考区：{reg} ================")
                label_id, first_items, total_pages = open_region_tab_and_get_label_id(page, reg)
                if not label_id and not first_items:
                    print(f"[WARN] 考区 {reg} 未获取到列表数据，跳过。")
                    continue

                reg_new_cnt = 0
                for pg in range(1, max(1, total_pages) + 1):
                    if captured >= args.limit or aborted_by_limit:
                        break
                    items = first_items if pg == 1 else fetch_region_page_via_api(page, label_id, pg)[0]
                    if not items:
                        break
                    print(f"  -- {reg} 第 {pg}/{total_pages} 页：{len(items)} 套 --")

                    all_older_than_min = True
                    for idx, it in enumerate(items, 1):
                        if captured >= args.limit or aborted_by_limit:
                            break
                        pid = str(it.get("id") or "")
                        name = str(it.get("name") or "").strip()
                        yr = extract_year_from_title(name)
                        if yr is not None and yr >= args.min_year:
                            all_older_than_min = False
                        elif yr is None:
                            all_older_than_min = False

                        if yr is not None and yr < args.min_year:
                            continue
                        if not args.include_xuandiao and "选调" in name:
                            continue

                        existing = RAW_DIR / f"fenbi_zt_{pid}.json"
                        if existing.exists() and not args.force:
                            print(f"  [{idx}/{len(items)}] 已存在跳过：{name} ({existing.name})")
                            skipped += 1
                            continue

                        print(f"\n  [{reg} P{pg} {idx}/{len(items)}] 开始处理：{name} (id={pid})")
                        try:
                            saved = capture_single_zhenti(page, it, reg, pg)
                            if saved:
                                captured += 1
                                reg_new_cnt += 1
                                consec_fail = 0
                            else:
                                failed += 1
                                consec_fail += 1
                        except Exception as e:
                            failed += 1
                            consec_fail += 1
                            print(f"    [ERROR] 抓取失败 ({name}): {e}")

                        if consec_fail >= 3:
                            print("\n[熔断停止] 连续 3 套抓取失败（大概率触发粉笔单日创建练习 403 限频或冷却）。已自动停止，请次日或冷却后重新运行（自动断点续抓）。")
                            aborted_by_limit = True
                            break

                        if captured < args.limit:
                            if next_rest_at > 0 and captured >= next_rest_at:
                                rest_s = m1.rand_sleep(20.0, 45.0)
                                print(f"    [休眠] 已连续抓取 {captured} 套，拟人化长休息 {rest_s:.1f} 秒...")
                                next_rest_at = captured + random.randint(max(4, args.rest_every - 2), args.rest_every + 2)
                            else:
                                wait_s = m1.rand_sleep(max(1.5, args.min_delay), max(args.min_delay + 1.0, args.max_delay))
                                print(f"    [等待] 随机停顿 {wait_s:.1f} 秒后继续...")

                    if all_older_than_min:
                        print(f"  [STOP] {reg} 第 {pg} 页已全部早于 {args.min_year} 年，提前结束本考区翻页。")
                        break

                if args.auto_merge and reg_new_cnt > 0:
                    print(f"\n[自动融合] 考区「{reg}」新增 {reg_new_cnt} 套，正在执行 Step 2 融合回填...")
                    subprocess.call([sys.executable, str(ZT_DIR / "step2_merge_zhenti.py")])

            print("\n============================================================")
            print(f"[真题 Step 1 完成] 新保存: {captured} 套 | 已存在跳过: {skipped} 套 | 失败: {failed} 套")
            print(f"原始 JSON 目录: {RAW_DIR}")
            print("下一步请执行: python scripts/fenbi_zhenti_pipeline/step2_merge_zhenti.py")
            print("============================================================")
        finally:
            ctx.close()


if __name__ == "__main__":
    main()
