#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Step 1 (公安专业科目): 抓取粉笔「公安招警」国考（8套）+ 省考多省联考（12套）真题

复用 scripts/fenbi_mock_pipeline/.edge_profile 已登录态与 step1_capture_mocks.py 的解析提取器。
输出：scripts/fenbi_police_pipeline/raw_json/fenbi_ga_<paperId>.json
"""

import argparse
import json
import random
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from playwright.sync_api import Page, sync_playwright

PIPELINE_DIR = Path(__file__).resolve().parent
REPO_ROOT = PIPELINE_DIR.parent.parent
MOCK_PIPELINE_DIR = REPO_ROOT / "scripts" / "fenbi_mock_pipeline"
PROFILE_DIR = MOCK_PIPELINE_DIR / ".edge_profile"
RAW_DIR = PIPELINE_DIR / "raw_json"

sys.path.insert(0, str(MOCK_PIPELINE_DIR))
import step1_capture_mocks as m1  # noqa: E402

# 粉笔公安招警（gazj）目标考区：国考 (3628) + 省考多省联考 (3723)
TARGET_LABELS = [
    ("国考", 3628),
    ("联考", 3723),
]


def fetch_gazj_papers(page: Page, label_id: int) -> List[Dict[str, Any]]:
    url = f"https://tiku.fenbi.com/api/gazj/papers/v2?labelId={label_id}&toPage=0&pageSize=30&app=web"
    res = page.evaluate(
        """async (u) => {
            const r = await fetch(u, { credentials: 'include' });
            return { status: r.status, data: await r.json() };
        }""",
        url,
    )
    if res.get("status") != 200:
        raise RuntimeError(f"GET {url} -> HTTP {res.get('status')}")
    data = res.get("data") or {}
    return data.get("list") or []


def create_gazj_exercise_via_api(page: Page, paper_id: str) -> str:
    res = page.evaluate(
        """async (pid) => {
            const url = 'https://tiku.fenbi.com/api/gazj/exercises?app=web&kav=131&av=143&hav=128&version=3.0.0.0';
            const r = await fetch(url, {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
                body: `type=1&paperId=${encodeURIComponent(pid)}&exerciseTimeMode=2`
            });
            const text = await r.text();
            return { status: r.status, text };
        }""",
        str(paper_id),
    )
    status = res.get("status")
    text = res.get("text") or ""
    if status == 403:
        raise RuntimeError(f"粉笔接口返回 HTTP 403（限频或风控）：{text[:180]}")
    if status != 200 or not text.strip():
        raise RuntimeError(f"POST /api/gazj/exercises HTTP {status}: {text[:180]}")
    data = json.loads(text)
    key = data.get("key") or data.get("id")
    if not key:
        raise RuntimeError(f"创建练习未返回 key: {text[:180]}")
    return str(key)


def save_raw_json(data: Dict[str, Any], region_name: str) -> Path:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    data["catalogRegion"] = region_name
    pid = str(data.get("paperId") or "unknown")
    fname = f"fenbi_ga_{pid}.json"
    out_path = RAW_DIR / fname
    tmp_path = RAW_DIR / (fname + ".tmp")
    tmp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_path.replace(out_path)
    return out_path


def capture_single_paper(page: Page, item: Dict[str, Any], region_name: str) -> Optional[Path]:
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
        sol_url = f"https://spa.fenbi.com/ti/exam/solution/{ex_key}?routecs=gazj"
        print(f"  -> 已交卷，直达解析页：{sol_url}")
        page.goto(sol_url, wait_until="domcontentloaded", timeout=30000)
    elif ex_key and ex_status == 0:
        ex_url = f"https://spa.fenbi.com/ti/exam/exercise/{ex_key}?routecs=gazj"
        print(f"  -> 未完成答题，打开答题页准备交卷：{ex_url}")
        page.goto(ex_url, wait_until="domcontentloaded", timeout=30000)
        m1.submit_exercise_and_wait_solution(page)
    else:
        print(f"  -> 0 翻页直达创建练习：{name} (paperId={pid})")
        new_key = create_gazj_exercise_via_api(page, pid)
        ex_url = f"https://spa.fenbi.com/ti/exam/exercise/{new_key}?routecs=gazj"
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

    out_path = save_raw_json(raw_data, region_name)
    print(f"  [OK] 已保存 {out_path.name}（{q_cnt} 题 / {rate_cnt} 正确率 / {m_cnt} 材料）")
    return out_path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--min-delay", type=float, default=4.0)
    ap.add_argument("--max-delay", type=float, default=9.5)
    ap.add_argument("--headed", action="store_true", help="显示浏览器窗口")
    args = ap.parse_args()

    RAW_DIR.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            user_data_dir=str(PROFILE_DIR),
            channel="msedge",
            headless=not args.headed,
            viewport={"width": 1366, "height": 900},
            args=["--disable-blink-features=AutomationControlled"],
        )
        page = ctx.pages[0] if ctx.pages else ctx.new_page()

        try:
            page.goto("https://www.fenbi.com/spa/tiku/guide/realTest/gazj/gazj", wait_until="domcontentloaded", timeout=30000)
            page.wait_for_timeout(1500)

            captured, skipped, failed, consec_fail = 0, 0, 0, 0
            for region_name, label_id in TARGET_LABELS:
                print(f"\n================ 公安招警 · {region_name} (labelId={label_id}) ================")
                # 确保在 fenbi.com 域下调用列表 API
                if "www.fenbi.com" not in page.url:
                    page.goto("https://www.fenbi.com/spa/tiku/guide/realTest/gazj/gazj", wait_until="domcontentloaded", timeout=30000)
                    page.wait_for_timeout(1000)
                items = fetch_gazj_papers(page, label_id)
                print(f"  共发现 {len(items)} 套试卷")

                for idx, it in enumerate(items, 1):
                    pid = str(it.get("id") or "")
                    name = str(it.get("name") or "").strip()
                    existing = RAW_DIR / f"fenbi_ga_{pid}.json"
                    if existing.exists() and not args.force:
                        print(f"  [{idx}/{len(items)}] 已存在跳过：{name} ({existing.name})")
                        skipped += 1
                        continue

                    print(f"\n  [{region_name} {idx}/{len(items)}] 开始处理：{name} (id={pid})")
                    try:
                        # 创建练习 API 需要同源 cookie
                        saved = capture_single_paper(page, it, region_name)
                        if saved:
                            captured += 1
                            consec_fail = 0
                        else:
                            failed += 1
                            consec_fail += 1
                    except Exception as e:
                        failed += 1
                        consec_fail += 1
                        print(f"    [ERROR] 抓取失败 ({name}): {e}")

                    if consec_fail >= 3:
                        print("\n[熔断停止] 连续 3 套失败，已自动保护性停止。")
                        break

                    delay = random.uniform(args.min_delay, args.max_delay)
                    print(f"    [等待] 随机停顿 {delay:.1f} 秒...")
                    time.sleep(delay)

                if consec_fail >= 3:
                    break

            print("\n============================================================")
            print(f"[公安 Step 1 完成] 新保存: {captured} 套 | 已存在跳过: {skipped} 套 | 失败: {failed} 套")
            print(f"原始 JSON 目录: {RAW_DIR}")
            print("============================================================")
        finally:
            ctx.close()


if __name__ == "__main__":
    main()
