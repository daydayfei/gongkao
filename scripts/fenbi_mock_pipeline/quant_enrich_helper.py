#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
数量关系「花生十三方法论」考场速解批量导出 & 合并注入工具

用法：
  python scripts/fenbi_mock_pipeline/quant_enrich_helper.py --export --year 2027 --batch-size 45 --out-dir <dir>
  python scripts/fenbi_mock_pipeline/quant_enrich_helper.py --merge --in-dir <dir>
"""

import argparse
import glob
import json
import os
import re
import time
from pathlib import Path

PIPELINE_DIR = Path(__file__).resolve().parent
REPO_ROOT = PIPELINE_DIR.parent.parent
BANK_PATH = PIPELINE_DIR / "quant_tips_bank.json"
MOCKS_DIR = REPO_ROOT / "data" / "xingce" / "mocks"


def quant_stem_fp(stem: str) -> str:
    s = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", str(stem or ""))
    s = re.sub(r"[\s，。、；：？！,.?!（）()【】\[\]“”\"'‘’—\-_]+", "", s)
    return s[:48]


def safe_write_json(path: Path, data, pretty: bool = False):
    tmp = Path(str(path) + ".tmp")
    for attempt in range(5):
        try:
            with open(tmp, "w", encoding="utf-8") as f:
                if pretty:
                    json.dump(data, f, ensure_ascii=False, indent=2)
                else:
                    json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
            os.replace(tmp, path)
            return
        except OSError:
            if attempt == 4:
                raise
            time.sleep(0.15 * (attempt + 1))


def export_batches(out_dir: Path, year: str, batch_size: int):
    out_dir.mkdir(parents=True, exist_ok=True)
    bank = json.loads(BANK_PATH.read_text(encoding="utf-8")) if BANK_PATH.exists() else {}

    seen = {}
    for fp in sorted(glob.glob(str(MOCKS_DIR / "*.json"))):
        d = json.loads(Path(fp).read_text(encoding="utf-8"))
        if year and year != "all" and str(d.get("year") or "") != year:
            continue
        for q in d.get("questions", []):
            if q.get("module") != "数量关系":
                continue
            k = quant_stem_fp(q.get("stem") or "")
            if not k or k in bank or k in seen:
                continue
            seen[k] = {
                "fp": k,
                "subModule": q.get("subModule") or "",
                "stem": (q.get("stem") or "").strip(),
                "options": q.get("options") or [],
                "answer": q.get("answer") or "",
                "analysis": (q.get("analysis") or "")[:360],
            }

    items = list(seen.values())
    print(f"[EXPORT] year={year}, 待补充唯一数量题 {len(items)} 道")
    batch_files = []
    for i in range(0, len(items), batch_size):
        chunk = items[i : i + batch_size]
        idx = i // batch_size
        bf = out_dir / f"batch_{year}_{idx:02d}.json"
        safe_write_json(bf, chunk, pretty=True)
        batch_files.append(str(bf))
    print(f"[EXPORT] 已生成 {len(batch_files)} 个批次文件到 {out_dir}")
    for bf in batch_files:
        print("  ", bf)


def merge_and_inject(in_dir: Path):
    bank = json.loads(BANK_PATH.read_text(encoding="utf-8")) if BANK_PATH.exists() else {}
    before = len(bank)
    added = 0
    tips_true = 0

    for fp in sorted(glob.glob(str(in_dir / "*_out.json"))):
        try:
            data = json.loads(Path(fp).read_text(encoding="utf-8"))
        except Exception as e:
            print(f"[WARN] 读取失败 {fp}: {e}")
            continue
        if isinstance(data, list):
            for rec in data:
                k = str(rec.get("fp") or "").strip()
                if not k:
                    continue
                entry = {
                    "hasTip": bool(rec.get("hasTip")),
                    "method": str(rec.get("method") or "").strip(),
                    "fastSolution": str(rec.get("fastSolution") or "").strip(),
                    "examHint": str(rec.get("examHint") or "").strip(),
                }
                if k not in bank:
                    added += 1
                if entry["hasTip"] and entry["fastSolution"]:
                    tips_true += 1
                bank[k] = entry
        elif isinstance(data, dict):
            for k, rec in data.items():
                if not isinstance(rec, dict):
                    continue
                entry = {
                    "hasTip": bool(rec.get("hasTip")),
                    "method": str(rec.get("method") or "").strip(),
                    "fastSolution": str(rec.get("fastSolution") or "").strip(),
                    "examHint": str(rec.get("examHint") or "").strip(),
                }
                if k not in bank:
                    added += 1
                if entry["hasTip"] and entry["fastSolution"]:
                    tips_true += 1
                bank[k] = entry

    safe_write_json(BANK_PATH, bank, pretty=True)
    print(f"[MERGE] quant_tips_bank.json: {before} -> {len(bank)} 条（新增 {added} 条，本次含速解 {tips_true} 条）")

    # 同步就地注入到 data/xingce/mocks/*.json
    files_updated = 0
    qs_injected = 0
    for fp in sorted(glob.glob(str(MOCKS_DIR / "*.json"))):
        p = Path(fp)
        d = json.loads(p.read_text(encoding="utf-8"))
        changed = False
        for q in d.get("questions", []):
            if q.get("module") != "数量关系":
                continue
            k = quant_stem_fp(q.get("stem") or "")
            rec = bank.get(k)
            if not isinstance(rec, dict):
                continue
            has_tip = bool(rec.get("hasTip"))
            method = str(rec.get("method") or "").strip()
            fast_sol = str(rec.get("fastSolution") or "").strip()
            exam_hint = str(rec.get("examHint") or "").strip()
            analysis = str(q.get("analysis") or "")
            if has_tip and fast_sol:
                if not q.get("hasTip") or "【考场速解" not in analysis:
                    q["hasTip"] = True
                    q["tip"] = f"{method}：{fast_sol}" if method else fast_sol
                    prefix = f"【考场速解（{method}）】{fast_sol}" if method else f"【考场速解】{fast_sol}"
                    if "【考场速解" not in analysis:
                        q["analysis"] = prefix + ("\n\n" + analysis if analysis else "")
                    changed = True
                    qs_injected += 1
            elif exam_hint:
                if "【考场提示】" not in analysis and "【考场速解" not in analysis:
                    q["analysis"] = f"【考场提示】{exam_hint}" + ("\n\n" + analysis if analysis else "")
                    changed = True
                    qs_injected += 1
        if changed:
            safe_write_json(p, d, pretty=False)
            files_updated += 1

    print(f"[INJECT] 已就地更新 {files_updated} 套模考卷，新注入 {qs_injected} 道数量关系解析！")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--export", action="store_true")
    ap.add_argument("--merge", action="store_true")
    ap.add_argument("--year", type=str, default="2027")
    ap.add_argument("--batch-size", type=int, default=45)
    ap.add_argument("--out-dir", type=str, default="")
    ap.add_argument("--in-dir", type=str, default="")
    args = ap.parse_args()

    if args.export:
        export_batches(Path(args.out_dir), args.year, args.batch_size)
    if args.merge:
        merge_and_inject(Path(args.in_dir))


if __name__ == "__main__":
    main()
