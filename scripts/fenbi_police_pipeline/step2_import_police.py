#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Step 2 (公安专业科目): 解析 scripts/fenbi_police_pipeline/raw_json/ 下全部粉笔公安真题
并导入 data/police/*.json + data/catalog.json + 重建 data/police/filter_index.json

特性：
  - 完整保留单选题、多选题（is_multi）、情景模拟题材料（material）
  - 完整保留粉笔全站正确率（correctRate）、易错项（errorProne）、S/A/B/C 难度、官方考点（keypoints/tags）
  - 自动归类到公安四大官方模块：职业素养 / 法律基础知识 / 公安基础知识 / 业务能力与警务技能
  - 复用 scripts/fenbi_formula_cache/formula_map.json 自动将已命中的粉笔公式链接转为本地 KaTeX
"""

import glob
import json
import os
import re
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

PIPELINE_DIR = Path(__file__).resolve().parent
REPO_ROOT = PIPELINE_DIR.parent.parent
RAW_DIR = PIPELINE_DIR / "raw_json"
OUT_DIR = REPO_ROOT / "data" / "police"
CATALOG_PATH = REPO_ROOT / "data" / "catalog.json"
FORMULA_MAP_PATH = REPO_ROOT / "scripts" / "fenbi_formula_cache" / "formula_map.json"

MD_FORMULA_RE = re.compile(
    r"!\[[^\]]*\]\((https://fb\.fbstatic\.cn/api/planet/accessories/formulas\?[^\s\)\"\\]+)\)"
)


def safe_write_json(path: Path, data: Any, pretty: bool = False):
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


def load_formula_map() -> Dict[str, str]:
    if not FORMULA_MAP_PATH.exists():
        return {}
    try:
        return json.loads(FORMULA_MAP_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}


def clean_text(s: str, fmap: Dict[str, str]) -> str:
    txt = str(s or "").strip()
    if fmap and "fb.fbstatic.cn/api/planet/accessories/formulas" in txt:
        txt = MD_FORMULA_RE.sub(lambda m: f"${fmap[m.group(1)]}$" if fmap.get(m.group(1)) else m.group(0), txt)
    return txt


def map_rate_to_diff(cr: str) -> Optional[str]:
    m = re.search(r"(\d+(?:\.\d+)?)", str(cr or ""))
    if not m:
        return None
    v = float(m.group(1))
    if v < 40:
        return "S"
    if v < 60:
        return "A"
    if v < 78:
        return "B"
    return "C"


# 将粉笔公安考点归类至系统四大标准公安模块
KPS_ZY = ("公安时政", "职业道德", "核心价值观", "纪律要求", "内务制度", "法治思想", "政治建警", "宗旨", "党史", "思想", "人民警察誓词", "廉洁", "作风", "训词")
KPS_LAW = ("刑法", "刑事诉讼", "治安管理", "行政处罚", "行政强制", "行政许可", "行政复议", "行政诉讼", "宪法", "民法", "国家赔偿", "具体罪名", "犯罪", "证据", "强制措施", "人民警察法", "反恐怖", "网络安全", "道路交通安全", "禁毒", "法律")
KPS_BASE = ("公安机关", "性质", "职能", "职权", "组织管理", "警务保障", "执法监督", "公安工作", "根本原则", "路线", "方针", "政策", "历史", "队伍建设", "警衔", "督察", "警务辅助")
KPS_SKILL = ("信息分析", "风险防范", "处警", "调查取证", "合理处置", "盘查", "巡逻", "群众工作", "应急", "接处警", "现场", "侦查", "情报", "研判", "警情", "矛盾纠纷", "社区", "舆情", "沟通", "协调")


def infer_police_module(raw_mod: str, keypoints: List[str], stem: str, has_material: bool) -> str:
    if has_material or "情景" in (raw_mod or ""):
        return "业务能力与警务技能"
    kp_str = " ".join(keypoints or [])
    for kw in KPS_ZY:
        if kw in kp_str:
            return "职业素养"
    for kw in KPS_LAW:
        if kw in kp_str:
            return "法律基础知识"
    for kw in KPS_BASE:
        if kw in kp_str:
            return "公安基础知识"
    for kw in KPS_SKILL:
        if kw in kp_str:
            return "业务能力与警务技能"
    # 兜底看题干关键词
    s = stem or ""
    if any(k in s for k in ("习近平", "党的二十", "党中央", "职业道德", "纪律", "人民警察核心价值观")):
        return "职业素养"
    if any(k in s for k in ("《刑法", "《治安管理处罚法", "《刑事诉讼法", "《行政处罚法", "《宪法", "《民法典", "罪", "拘留", "罚款")):
        return "法律基础知识"
    if any(k in s for k in ("派出所", "民警", "接警", "处警", "巡逻", "盘查", "案发现场")):
        return "业务能力与警务技能"
    return "公安基础知识"


def parse_paper_meta(raw: Dict[str, Any]) -> Dict[str, Any]:
    title = str(raw.get("title") or "").strip()
    pid = str(raw.get("paperId") or "").strip()
    cat_reg = str(raw.get("catalogRegion") or "").strip()
    m_yr = re.search(r"(20\d{2})", title)
    year = int(m_yr.group(1)) if m_yr else 2025

    if cat_reg == "国考" or "国家公务员" in title:
        region = "国考"
        prefix = "ga_gk"
        # 清洗为简洁统一的规范名
        clean_name = f"{year}年国考《公安专业科目》真题"
        if "2023年1月7日" in title:
            clean_name = "2023年国考《公安专业科目》真题"
    else:
        region = "公安联考"
        prefix = "ga_lk"
        m_md = re.search(r"20\d{2}年(\d{1,2}月\d{1,2}日)", title)
        if m_md and year == 2020:
            clean_name = f"{year}年{m_md.group(1)}多省联考《公安专业科目》真题"
        else:
            clean_name = f"{year}年多省联考《公安专业科目》真题"

    paper_id = f"{prefix}_{year}_{pid}"
    return {
        "id": paper_id,
        "name": clean_name,
        "rawTitle": title,
        "domain": "police",
        "module": "综合",
        "paperType": "real",
        "examKind": "真题",
        "teacherId": None,
        "region": region,
        "year": year,
        "paperLevel": "专业科目",
        "dataFile": f"data/police/{paper_id}.json",
    }


def convert_paper(raw: Dict[str, Any], fmap: Dict[str, str]) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    meta = parse_paper_meta(raw)
    pid = meta["id"]
    raw_mats = raw.get("materials") or []
    mat_by_idx = {}
    for m in raw_mats:
        if isinstance(m, dict) and m.get("index") is not None:
            mat_by_idx[int(m["index"])] = {
                "text": clean_text(m.get("text") or "", fmap),
                "images": m.get("images") or [],
            }

    questions = []
    for idx, rq in enumerate(raw.get("questions") or [], 1):
        serial = int(rq.get("serial") or idx)
        ans = re.sub(r"[^A-F]", "", str(rq.get("correctAnswer") or "").upper())
        raw_tlabel = str(rq.get("typeLabel") or "").strip()
        is_multi = ("多选" in raw_tlabel) or (len(ans) > 1)
        type_label = "多选题" if is_multi else "单选题"

        opts = []
        for oi, ro in enumerate(rq.get("options") or []):
            k = str(ro.get("key") or chr(65 + oi)).strip().upper()
            t = clean_text(ro.get("text") or "", fmap)
            opts.append({"key": k, "text": t})

        mat_idx = rq.get("materialIndex")
        mat_obj = mat_by_idx.get(int(mat_idx)) if mat_idx is not None else None

        cr_raw = re.sub(r"\s+", "", str(rq.get("correctRate") or ""))
        ep_raw = re.sub(r"[^A-F]", "", str(rq.get("errorProne") or "").upper())
        kps = [str(x).strip() for x in (rq.get("keypoints") or []) if str(x).strip() and str(x).strip() != "其他"]
        stem = clean_text(rq.get("stemText") or "", fmap)
        analysis = clean_text(rq.get("analysisText") or "", fmap)
        mod = infer_police_module(rq.get("module") or "", kps, stem, mat_obj is not None)

        q_obj: Dict[str, Any] = {
            "id": f"{pid}_{serial}",
            "serialNumber": serial,
            "paperId": pid,
            "domain": "police",
            "module": mod,
            "subModule": kps[0] if kps else "",
            "tags": kps[:3],
            "paperType": "real",
            "teacherId": None,
            "region": meta["region"],
            "year": meta["year"],
            "difficulty": map_rate_to_diff(cr_raw),
            "correctRate": cr_raw,
            "errorProne": ep_raw,
            "keypoints": kps[:3],
            "hasTip": False,
            "type_label": type_label,
            "is_multi": is_multi,
            "stem": stem,
            "stemImages": rq.get("stemImages") or [],
            "options": opts,
            "answer": ans,
            "analysis": analysis,
            "analysisImages": rq.get("analysisImages") or [],
        }
        if mat_obj:
            q_obj["material"] = mat_obj
        questions.append(q_obj)

    meta["total"] = len(questions)
    shard = {
        "id": meta["id"],
        "name": meta["name"],
        "domain": "police",
        "module": "综合",
        "paperType": "real",
        "teacherId": None,
        "region": meta["region"],
        "year": meta["year"],
        "total": len(questions),
        "dataFile": meta["dataFile"],
        "questions": questions,
    }
    entry = {
        "id": meta["id"],
        "name": meta["name"],
        "domain": "police",
        "module": "综合",
        "paperType": "real",
        "examKind": "真题",
        "teacherId": None,
        "region": meta["region"],
        "year": meta["year"],
        "paperLevel": "专业科目",
        "total": len(questions),
        "dataFile": meta["dataFile"],
    }
    return shard, entry


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    fmap = load_formula_map()
    raw_files = sorted(glob.glob(str(RAW_DIR / "fenbi_ga_*.json")))
    if not raw_files:
        print("[ERROR] 未找到任何原始公安 JSON 文件")
        sys.exit(1)

    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    cat_by_id = {c["id"]: i for i, c in enumerate(catalog)}

    mod_stats = Counter()
    total_qs = 0
    total_multi = 0
    total_empty_opts = 0
    new_entries = []

    for fp in raw_files:
        raw = json.loads(Path(fp).read_text(encoding="utf-8"))
        shard, entry = convert_paper(raw, fmap)
        out_fp = REPO_ROOT / shard["dataFile"]
        safe_write_json(out_fp, shard, pretty=False)

        for q in shard["questions"]:
            mod_stats[q["module"]] += 1
            total_qs += 1
            if q["is_multi"]:
                total_multi += 1
            if not q["options"]:
                total_empty_opts += 1

        if entry["id"] in cat_by_id:
            catalog[cat_by_id[entry["id"]]] = entry
        else:
            new_entries.append(entry)

    # 将新增的公安真题按 (国考优先 -> 联考, 年份降序) 插入到公安目录区顶部
    new_entries.sort(key=lambda e: (0 if e["region"] == "国考" else 1, -int(e["year"]), e["id"]))
    if new_entries:
        # 找到第一个 domain == 'police' 的位置插入
        insert_idx = next((i for i, c in enumerate(catalog) if c.get("domain") == "police"), len(catalog))
        catalog[insert_idx:insert_idx] = new_entries

    safe_write_json(CATALOG_PATH, catalog, pretty=True)
    print("============================================================")
    print(f"[公安 Step 2 完成] 导入 {len(raw_files)} 套真题，共 {total_qs} 题（其中多选 {total_multi} 题，空选项 {total_empty_opts} 题）")
    print(f"模块分布: {dict(mod_stats)}")
    print("============================================================")

    print("\n正在重建全站筛选索引 (build_filter_index.py)...")
    rc = subprocess.call([sys.executable, str(REPO_ROOT / "scripts" / "build_filter_index.py")])
    if rc != 0:
        sys.exit(rc)


if __name__ == "__main__":
    main()
