#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Step 2 (真题): 粉笔真题原始 JSON 融合回填程序
========================================================================
核心融合策略（零破坏、两全其美）：
  1. 扫描 scripts/fenbi_zhenti_pipeline/raw_json/fenbi_zt_*.json 全部粉笔真题原始数据，
     建立「题干指纹 -> {correctRate, errorProne, difficulty, keypoints, subModule, source}」增强索引。
  2. 遍历全站现有真题库（data/xingce/zhenti/*.json 年度池 + data/xingce/ 7 份核心单卷）：
     - 100% 保留原有题目 ID、纯文本题干/Markdown 表格、已有数量关系 KaTeX 双解法与精编提示；
     - 精准回填粉笔独有的高价值字段：
       * correctRate（全站正确率，如 "68 %"）
       * errorProne（易错项，如 "C"）
       * difficulty（按全站正确率自动标定 S/A/B/C）
       * tags（前置并入粉笔官方细粒度 keypoints 考点标签）
       * subModule（借助粉笔官方 keypoints 反向校准二级子模块，严格对齐 taxonomy.json）
  3. 自动调用 scripts/build_filter_index.py 重建 data/xingce/filter_index.json，
     使首页「难度筛选（S/A/B/C）」与粉笔精准考点标签立即全站生效。

用法：
  python scripts/fenbi_zhenti_pipeline/step2_merge_zhenti.py
"""

import argparse
import glob
import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional

ZT_DIR = Path(__file__).resolve().parent
REPO_ROOT = ZT_DIR.parent.parent
DEFAULT_RAW_DIR = ZT_DIR / "raw_json"

sys.path.insert(0, str(REPO_ROOT / "scripts"))
import classify_taxonomy_tags as tax_clf  # noqa: E402


def norm_fp(stem: str) -> str:
    s = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", str(stem or ""))
    s = re.sub(r"<[^>]+>", "", s)
    s = re.sub(r"&nbsp;", "", s, flags=re.I)
    s = re.sub(r"[\s\u3000\xa0，。、；：？！,.?!（）()【】\[\]“”\"'‘’—\-_]+", "", s)
    return s[:40]


def map_rate_to_diff(rate_str: str) -> Optional[str]:
    m = re.search(r"(\d+(?:\.\d+)?)", str(rate_str or ""))
    if not m:
        return None
    val = float(m.group(1))
    if val < 45:
        return "S"
    if val < 65:
        return "A"
    if val < 80:
        return "B"
    return "C"


def infer_sub_from_keypoints(module: str, keypoints: List[str]) -> str:
    """用粉笔官方细粒度考点反向精准映射 taxonomy.json 二级子模块"""
    amap = tax_clf.ALIAS_MAP.get(module) or {}
    for kp in (keypoints or []):
        k = str(kp or "").strip()
        if not k:
            continue
        if k in amap:
            return amap[k]
        # 支持前缀或子串命中（如 "几何公式类-平面图形" -> "几何问题"）
        for alias, canon in amap.items():
            if len(alias) >= 2 and alias in k:
                return canon
    return ""


def build_fenbi_enrichment_index(raw_dir: Path) -> Dict[str, Dict[str, Any]]:
    idx: Dict[str, Dict[str, Any]] = {}
    raw_files = sorted(raw_dir.glob("*.json"))
    for fp in raw_files:
        try:
            d = json.loads(fp.read_text(encoding="utf-8"))
        except Exception:
            continue
        for q in (d.get("questions") or []):
            k = norm_fp(q.get("stemText") or "")
            if len(k) < 12:
                continue
            cr = str(q.get("correctRate") or "").strip()
            ep = str(q.get("errorProne") or "").strip()
            diff = map_rate_to_diff(cr)
            kps = [str(x).strip() for x in (q.get("keypoints") or []) if str(x).strip()]
            src = str(q.get("source") or "").strip()
            prev = idx.get(k)
            # 优先保留含正确率与更多考点的记录
            if not prev or (cr and not prev.get("correctRate")) or (len(kps) > len(prev.get("keypoints") or [])):
                idx[k] = {
                    "correctRate": cr or (prev.get("correctRate") if prev else ""),
                    "errorProne": ep or (prev.get("errorProne") if prev else ""),
                    "difficulty": diff or (prev.get("difficulty") if prev else None),
                    "keypoints": kps or (prev.get("keypoints") if prev else []),
                    "source": src or (prev.get("source") if prev else ""),
                }
    return idx


def enrich_question_inplace(q: Dict[str, Any], enrich_idx: Dict[str, Dict[str, Any]]) -> bool:
    k = norm_fp(q.get("stem") or q.get("content") or q.get("name") or "")
    rec = enrich_idx.get(k)
    if not rec:
        return False

    if rec.get("correctRate"):
        q["correctRate"] = rec["correctRate"]
    if rec.get("errorProne"):
        q["errorProne"] = rec["errorProne"]
    if rec.get("difficulty"):
        q["difficulty"] = rec["difficulty"]

    kps = rec.get("keypoints") or []
    if kps:
        q["keypoints"] = kps[:3]
        mod = q.get("module") or ""
        kp_sub = infer_sub_from_keypoints(mod, kps)
        if kp_sub:
            q["subModule"] = kp_sub
        existing_tags = tax_clf.clean_existing_tags(q.get("tags") or [])
        clean_kps = tax_clf.clean_existing_tags(kps)
        merged_tags = []
        for t in clean_kps + existing_tags:
            if t and t not in merged_tags:
                merged_tags.append(t)
        q["tags"] = merged_tags[:3]
    return True


def main():
    parser = argparse.ArgumentParser(description="Step 2 (真题): 将粉笔真题正确率/易错项/考点融合回填到现有真题库")
    parser.add_argument("--raw-dir", default=str(DEFAULT_RAW_DIR), help="Step 1 保存的粉笔真题 raw_json 目录")
    parser.add_argument("--no-index", action="store_true", help="跳过重建 filter_index.json")
    args = parser.parse_args()

    raw_dir = Path(args.raw_dir)
    if not raw_dir.exists():
        print(f"[ERROR] 原始真题目录不存在：{raw_dir}")
        sys.exit(1)

    enrich_idx = build_fenbi_enrichment_index(raw_dir)
    print(f"[INFO] 从 {raw_dir} 构建粉笔真题增强索引：{len(enrich_idx)} 道不重复真题")
    if not enrich_idx:
        print("[WARN] 暂无可回填的原始真题 JSON。")
        sys.exit(0)

    matched_total = 0
    scanned_total = 0
    updated_files = 0
    diff_counter = Counter()

    # 1. 回填 data/xingce/zhenti/*.json（全部年度池）
    curated_re = re.compile(r"^(?:gk|zj|fj)_(?:201[7-9]|202[0-7])\.json$")
    for fp_str in sorted(glob.glob(str(REPO_ROOT / "data" / "xingce" / "zhenti" / "*.json"))):
        fp = Path(fp_str)
        d = json.loads(fp.read_text(encoding="utf-8"))
        changed = False
        for q in (d.get("questionsById") or {}).values():
            scanned_total += 1
            if enrich_question_inplace(q, enrich_idx):
                matched_total += 1
                changed = True
                if q.get("difficulty"):
                    diff_counter[q["difficulty"]] += 1
        if changed:
            updated_files += 1
            if curated_re.match(fp.name):
                fp.write_text(json.dumps(d, ensure_ascii=False, indent=2), encoding="utf-8")
            else:
                fp.write_text(json.dumps(d, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    # 2. 回填 data/xingce/ 7 份核心单卷
    for fn in ("politics_zj.json", "changshi_zj.json", "verbal.json", "logic.json", "quant.json", "data_analysis.json", "guokao_2027.json"):
        fp = REPO_ROOT / "data" / "xingce" / fn
        if not fp.exists():
            continue
        d = json.loads(fp.read_text(encoding="utf-8"))
        changed = False
        for q in (d.get("questions") or []):
            scanned_total += 1
            if enrich_question_inplace(q, enrich_idx):
                matched_total += 1
                changed = True
                if q.get("difficulty"):
                    diff_counter[q["difficulty"]] += 1
        if changed:
            updated_files += 1
            fp.write_text(json.dumps(d, ensure_ascii=False, indent=2), encoding="utf-8")

    print("============================================================")
    print(f"[真题 Step 2 完成] 扫描 {scanned_total} 题，精准回填 {matched_total} 题，更新 {updated_files} 个文件")
    print(f"回填难度分布: {dict(diff_counter)}")
    print("============================================================")

    if not args.no_index:
        print("\n正在自动重建全站轻量筛选索引 (build_filter_index.py)...")
        rc = subprocess.call([sys.executable, str(REPO_ROOT / "scripts" / "build_filter_index.py")])
        if rc != 0:
            sys.exit(rc)


if __name__ == "__main__":
    main()
