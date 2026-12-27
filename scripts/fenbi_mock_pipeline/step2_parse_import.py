#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Step 2: 粉笔国考模拟题原始 JSON 解析、标准分类打标与自动入库程序
========================================================================
功能：
  1. 批量读取 scripts/fenbi_mock_pipeline/raw_json/fenbi_mock_*.json
  2. 将原始 DOM 抓取数据清洗为公考通标准分片试卷格式（data/xingce/mocks/<paper_id>.json）：
     - 完整保留题干、选项（含内联图片/公式图）、材料正文与图表、标准答案、官方解析、粉笔原考点、来源
     - 规范化 6 大一级模块，并复用 scripts/classify_taxonomy_tags.py 严格对齐 data/taxonomy.json 二级子模块与标签
     - 将粉笔正确率（correctRate）自动映射为全站难度等级 S / A / B / C（<45% S, 45-64% A, 65-79% B, >=80% C）
     - 自动识别「①②③④ 正确/错误」分条判定（itemJudgments）
  3. 增量注册/更新到 data/catalog.json（绝不覆盖已有真题与精讲专题）
  4. 自动调用 scripts/build_filter_index.py 重建 data/xingce/filter_index.json

用法：
  python scripts/fenbi_mock_pipeline/step2_parse_import.py
  python scripts/fenbi_mock_pipeline/step2_parse_import.py --raw-dir "自定义目录"
"""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

PIPELINE_DIR = Path(__file__).resolve().parent
REPO_ROOT = PIPELINE_DIR.parent.parent
DEFAULT_RAW_DIR = PIPELINE_DIR / "raw_json"
QUANT_TIPS_BANK_PATH = PIPELINE_DIR / "quant_tips_bank.json"
VIDEO_LINKS_BANK_PATH = REPO_ROOT / "data" / "video_links_bank.json"
OUT_MOCKS_DIR = REPO_ROOT / "data" / "xingce" / "mocks"
CATALOG_PATH = REPO_ROOT / "data" / "catalog.json"


def quant_stem_fp(stem: str) -> str:
    s = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", str(stem or ""))
    s = re.sub(r"[\s，。、；：？！,.?!（）()【】\[\]“”\"'‘’—\-_]+", "", s)
    return s[:48]


def video_stem_fp(stem: str) -> str:
    s = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", str(stem or ""))
    s = re.sub(r"<[^>]+>", "", s)
    s = re.sub(r"&nbsp;", "", s, flags=re.I)
    s = re.sub(r"[\s\u3000\xa0，。、；：？！,.?!（）()【】\[\]“”\"'‘’—\-_]+", "", s)
    return s[:40]


def load_video_links_bank() -> Dict[str, Dict[str, Any]]:
    if not VIDEO_LINKS_BANK_PATH.exists():
        return {}
    try:
        data = json.loads(VIDEO_LINKS_BANK_PATH.read_text(encoding="utf-8"))
        by_fp = data.get("byStemFp") if isinstance(data, dict) else {}
        return by_fp if isinstance(by_fp, dict) else {}
    except Exception:
        return {}


def load_quant_tips_bank() -> Dict[str, Dict[str, Any]]:
    if not QUANT_TIPS_BANK_PATH.exists():
        return {}
    try:
        data = json.loads(QUANT_TIPS_BANK_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}

# 复用主仓库标准分类打标引擎
sys.path.insert(0, str(REPO_ROOT / "scripts"))
import classify_taxonomy_tags as tax_clf  # noqa: E402

MODULE_CANON = {
    "政治理论": "政治理论",
    "常识判断": "常识判断",
    "言语理解与表达": "言语理解与表达",
    "言语理解": "言语理解与表达",
    "数量关系": "数量关系",
    "数学运算": "数量关系",
    "数字推理": "数量关系",
    "判断推理": "判断推理",
    "图形推理": "判断推理",
    "定义判断": "判断推理",
    "类比推理": "判断推理",
    "逻辑判断": "判断推理",
    "资料分析": "资料分析",
}

CN_NUM_MAP = {
    "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4,
    "五": 5, "六": 6, "七": 7, "八": 8, "九": 9,
}

MD_IMG_RE = re.compile(r"!\[([^\]]*)\]\(([^)\s]+)\)")


def cn_to_int(s: str) -> Optional[int]:
    s = (s or "").strip()
    if not s:
        return None
    if s.isdigit():
        return int(s)
    total = 0
    if "百" in s:
        p, s = s.split("百", 1)
        total += (CN_NUM_MAP.get(p, 1) if p else 1) * 100
    if "十" in s:
        p, s = s.split("十", 1)
        total += (CN_NUM_MAP.get(p, 1) if p else 1) * 10
    if s:
        total += CN_NUM_MAP.get(s, 0)
    return total if total > 0 else None


def normalize_module(raw_mod: str, stem: str, analysis: str, keypoints: List[str], has_mat: bool) -> str:
    m = (raw_mod or "").strip()
    for k, v in MODULE_CANON.items():
        if k in m:
            return v
    kp_str = " ".join(keypoints or [])
    if re.search(r"资料|比重|增长率|增长量|基期|现期|平均数", kp_str):
        return "资料分析"
    if re.search(r"图形推理|定义判断|类比推理|逻辑判断|削弱|加强", kp_str):
        return "判断推理"
    if re.search(r"逻辑填空|中心理解|片段阅读|语句排序|实词|成语", kp_str):
        return "言语理解与表达"
    if re.search(r"工程|行程|排列组合|概率|经济利润|几何|数列", kp_str):
        return "数量关系"
    if re.search(r"新思想|马原|唯物|党史|二十大", kp_str):
        return "政治理论"
    if has_mat and re.search(r"同比|环比|增长率|比重|亿元|万吨|%", stem + "\n" + analysis):
        return "资料分析"
    return "常识判断"


def map_correct_rate_to_difficulty(rate_str: str) -> Optional[str]:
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


def parse_paper_meta(raw: Dict[str, Any]) -> Dict[str, Any]:
    title = str(raw.get("title") or "").strip()
    raw_pid = str(raw.get("paperId") or "").strip()

    # 年份
    ym = re.search(r"(20\d{2})", title)
    year = int(ym.group(1)) if ym else 2027

    # 地区
    region = "国考"
    if "国考" not in title:
        for reg in ("浙江", "福建", "江苏", "广东", "山东", "北京", "上海", "四川", "联考"):
            if reg in title:
                region = reg
                break

    # 季数 / 终极
    season_slug = ""
    season_label = ""
    if "终极" in title:
        season_slug = "zhongji"
        season_label = "终极模考"
    else:
        sm = re.search(r"第([零一二三四五六七八九十百\d]+)季", title)
        if sm:
            snum = cn_to_int(sm.group(1))
            if snum:
                season_slug = f"s{snum:02d}"
                season_label = f"第{snum}季"

    # 卷别
    level_slug = "std"
    level_label = ""
    if "行政执法" in title:
        level_slug, level_label = "zhifa", "行政执法"
    elif "副省" in title:
        level_slug, level_label = "fusheng", "副省级"
    elif "地市" in title:
        level_slug, level_label = "dishi", "地市级"
    elif re.search(r"[（(]([^）)]+)[）)]", title):
        lv = re.search(r"[（(]([^）)]+)[）)]", title).group(1).strip()
        level_label = lv
        level_slug = hashlib.sha1(lv.encode("utf-8")).hexdigest()[:6]

    if season_slug:
        paper_id = f"fb_gk_{year}_{season_slug}_{level_slug}"
    elif raw_pid and re.match(r"^[a-zA-Z0-9_-]+$", raw_pid):
        paper_id = f"fb_gk_{year}_{raw_pid}"
    else:
        paper_id = f"fb_gk_{year}_{hashlib.sha1(title.encode('utf-8')).hexdigest()[:8]}"

    paper_level = " · ".join(x for x in (season_label, level_label) if x)
    return {
        "id": paper_id,
        "name": title or paper_id,
        "year": year,
        "region": region,
        "paperLevel": paper_level,
        "fenbiPaperId": raw_pid,
        "fenbiDifficulty": str(raw.get("difficulty") or "").strip(),
    }


def split_text_and_block_images(text: str, img_objs: List[Dict[str, Any]], keep_all_inline: bool = False) -> Tuple[str, List[str]]:
    """
    将普通大配图/图表分离到 images 数组，行内公式图 ![公式](url) 保留在文本中就地显示。
    选项内（keep_all_inline=True）保留全部图片在文本中或由调用方单独挂载。
    """
    formula_urls = {str(x.get("src") or "").strip() for x in (img_objs or []) if isinstance(x, dict) and x.get("isFormula")}
    block_imgs: List[str] = []

    def repl(m):
        alt = (m.group(1) or "").strip()
        url = (m.group(2) or "").strip()
        if url.startswith("//"):
            url = "https:" + url
        is_formula = (alt == "公式") or (url in formula_urls) or ("planet/accessories/formulas" in url)
        if is_formula or keep_all_inline:
            tag_alt = "公式" if is_formula else (alt or "配图")
            return f"![{tag_alt}]({url})"
        if url not in block_imgs:
            block_imgs.append(url)
        return ""

    cleaned = MD_IMG_RE.sub(repl, text or "")
    # 若 img_objs 中存在文本未引用的非公式图，一并补进 block_imgs
    for obj in (img_objs or []):
        if not isinstance(obj, dict):
            continue
        url = str(obj.get("src") or "").strip()
        if url.startswith("//"):
            url = "https:" + url
        if not url or obj.get("isFormula") or "planet/accessories/formulas" in url:
            continue
        if not keep_all_inline and url not in block_imgs:
            block_imgs.append(url)

    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return cleaned, block_imgs


def parse_item_judgments(stem: str, analysis: str) -> Optional[Dict[str, bool]]:
    circled = re.findall(r"[①②③④⑤⑥]", stem or "")
    if len(set(circled)) < 2 or not analysis:
        return None
    judgments: Dict[str, bool] = {}
    for sym in dict.fromkeys(circled):
        m = re.search(rf"{sym}\s*(?:项|表述|说法)?\s*(正确|错误|当选|不选|符合|不符合)", analysis)
        if m:
            judgments[sym] = m.group(1) in ("正确", "当选", "符合")
    return judgments if len(judgments) >= 2 else None


def convert_raw_paper(
    raw: Dict[str, Any],
    quant_tips_bank: Optional[Dict[str, Dict[str, Any]]] = None,
    video_links_bank: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    meta = parse_paper_meta(raw)
    pid = meta["id"]

    # 1. 预处理材料
    mat_map: Dict[int, Dict[str, Any]] = {}
    for m in (raw.get("materials") or []):
        idx = m.get("index")
        if idx is None:
            continue
        m_text, m_imgs = split_text_and_block_images(m.get("text") or "", m.get("images") or [], keep_all_inline=False)
        if m_text or m_imgs:
            mat_map[int(idx)] = {
                "passageId": f"{pid}_m{int(idx) + 1:02d}",
                "text": m_text,
                "images": m_imgs,
            }

    # 2. 转换每一道题
    questions: List[Dict[str, Any]] = []
    for qi, rq in enumerate(raw.get("questions") or [], 1):
        serial = int(rq.get("serial") or qi)
        mat_idx = rq.get("materialIndex")
        mat_obj = mat_map.get(int(mat_idx)) if mat_idx is not None else None

        stem_clean, stem_imgs = split_text_and_block_images(
            rq.get("stemText") or "", rq.get("stemImages") or [], keep_all_inline=False
        )
        ana_clean, ana_imgs = split_text_and_block_images(
            rq.get("analysisText") or "", rq.get("analysisImages") or [], keep_all_inline=False
        )

        # 附带正确率/易错项/来源到解析尾部（若解析里还没写）
        extra_bits = []
        cr = str(rq.get("correctRate") or "").strip()
        ep = str(rq.get("errorProne") or "").strip()
        src_txt = str(rq.get("source") or "").strip()
        if cr:
            extra_bits.append(f"全站正确率 {cr}")
        if ep:
            extra_bits.append(f"易错项 {ep}")
        if src_txt:
            extra_bits.append(f"来源：{src_txt}")
        if extra_bits and ana_clean:
            ana_clean = ana_clean + "\n\n【模考统计】" + " · ".join(extra_bits)

        options: List[Dict[str, Any]] = []
        for oi, ro in enumerate(rq.get("options") or []):
            okey = str(ro.get("key") or chr(65 + oi)).strip().upper()
            otext, _ = split_text_and_block_images(
                ro.get("text") or "", ro.get("images") or [], keep_all_inline=True
            )
            options.append({"key": okey, "text": otext})

        answer = str(rq.get("correctAnswer") or "").strip().upper()
        is_multi = len(answer) > 1 or ("多选" in str(rq.get("typeLabel") or ""))
        type_label = "多选题" if is_multi else "单选题"
        keypoints = [str(k).strip() for k in (rq.get("keypoints") or []) if str(k).strip()]

        mod_name = normalize_module(rq.get("module") or "", stem_clean, ana_clean, keypoints, bool(mat_obj))
        difficulty = map_correct_rate_to_difficulty(cr)

        q_obj: Dict[str, Any] = {
            "id": f"{pid}_q{serial:03d}",
            "serialNumber": serial,
            "paperId": pid,
            "domain": "xingce",
            "module": mod_name,
            "subModule": "",
            "tags": keypoints[:3],
            "paperType": "mock",
            "teacherId": None,
            "region": meta["region"],
            "year": meta["year"],
            "difficulty": difficulty,
            "correctRate": cr or None,
            "errorProne": ep or None,
            "hasTip": False,
            "type_label": type_label,
            "is_multi": is_multi,
            "stem": stem_clean,
            "stemImages": stem_imgs,
            "options": options,
            "answer": answer,
            "analysis": ana_clean,
            "analysisImages": ana_imgs,
        }
        if mat_obj:
            q_obj["material"] = dict(mat_obj)
        ij = parse_item_judgments(stem_clean, ana_clean)
        if ij:
            q_obj["itemJudgments"] = ij

        # 调用全站标准分类打标引擎（严格对齐 taxonomy.json 的 subModule 与干净标签）
        tax_clf.process_question(q_obj)

        # 若为数量关系且命中花生十三考场方法库，注入【考场速解】/【考场提示】与 hasTip
        if q_obj["module"] == "数量关系" and quant_tips_bank:
            qfp = quant_stem_fp(q_obj.get("stem") or "")
            tip_rec = quant_tips_bank.get(qfp)
            if isinstance(tip_rec, dict):
                has_tip = bool(tip_rec.get("hasTip"))
                method_name = str(tip_rec.get("method") or "").strip()
                fast_sol = str(tip_rec.get("fastSolution") or "").strip()
                exam_hint = str(tip_rec.get("examHint") or "").strip()
                if has_tip and fast_sol:
                    q_obj["hasTip"] = True
                    q_obj["tip"] = f"{method_name}：{fast_sol}" if method_name else fast_sol
                    prefix_block = f"【考场速解（{method_name}）】{fast_sol}" if method_name else f"【考场速解】{fast_sol}"
                    if "【考场速解" not in q_obj["analysis"]:
                        q_obj["analysis"] = prefix_block + ("\n\n【粉笔原解析】\n" + q_obj["analysis"] if q_obj["analysis"] else "")
                elif exam_hint:
                    if "【考场提示】" not in q_obj["analysis"]:
                        q_obj["analysis"] = f"【考场提示】{exam_hint}" + ("\n\n【粉笔原解析】\n" + q_obj["analysis"] if q_obj["analysis"] else "")

        if video_links_bank:
            vfp = video_stem_fp(q_obj.get("stem") or "")
            vrec = video_links_bank.get(vfp) or (video_links_bank.get(vfp[:18]) if len(vfp) >= 16 else None)
            if isinstance(vrec, dict) and vrec.get("bvid"):
                q_obj["video"] = vrec

        questions.append(q_obj)

    vid_creators = sorted({q["video"]["creatorName"] for q in questions if isinstance(q.get("video"), dict) and q["video"].get("creatorName")})
    vid_mods = sorted({q["module"] for q in questions if isinstance(q.get("video"), dict) and q.get("module")})
    vid_cnt = sum(1 for q in questions if isinstance(q.get("video"), dict))

    data_file = f"data/xingce/mocks/{pid}.json"
    paper_shard = {
        "id": pid,
        "name": meta["name"],
        "domain": "xingce",
        "module": "综合",
        "paperType": "mock",
        "examKind": "模拟",
        "teacherId": None,
        "region": meta["region"],
        "year": meta["year"],
        "paperLevel": meta["paperLevel"],
        "total": len(questions),
        "sourceUrl": raw.get("url") or "",
        "fenbiPaperId": meta["fenbiPaperId"],
        "fenbiDifficulty": meta["fenbiDifficulty"],
        "dataFile": data_file,
        "questions": questions,
    }
    catalog_entry = {
        "id": pid,
        "name": meta["name"],
        "domain": "xingce",
        "module": "综合",
        "paperType": "mock",
        "examKind": "模拟",
        "teacherId": None,
        "region": meta["region"],
        "year": meta["year"],
        "paperLevel": meta["paperLevel"],
        "total": len(questions),
        "dataFile": data_file,
    }
    if vid_cnt > 0:
        catalog_entry["hasVideo"] = True
        catalog_entry["videoCount"] = vid_cnt
        catalog_entry["videoCreators"] = vid_creators
        catalog_entry["videoModules"] = vid_mods
    return paper_shard, catalog_entry


def main():
    parser = argparse.ArgumentParser(description="Step 2: 解析粉笔原始 JSON 并导入公考通题库")
    parser.add_argument("--raw-dir", default=str(DEFAULT_RAW_DIR), help="Step 1 保存原始 JSON 的目录")
    parser.add_argument("--no-index", action="store_true", help="跳过重建 filter_index.json")
    args = parser.parse_args()

    raw_dir = Path(args.raw_dir)
    if not raw_dir.exists():
        print(f"[ERROR] 原始 JSON 目录不存在：{raw_dir}")
        sys.exit(1)

    raw_files = sorted(raw_dir.glob("*.json"))
    if not raw_files:
        print(f"[WARN] 目录中未找到任何 .json 文件：{raw_dir}")
        print("请先运行 Step 1: python scripts/fenbi_mock_pipeline/step1_capture_mocks.py")
        sys.exit(0)

    OUT_MOCKS_DIR.mkdir(parents=True, exist_ok=True)
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    cat_by_id = {c["id"]: i for i, c in enumerate(catalog)}
    quant_tips_bank = load_quant_tips_bank()
    if quant_tips_bank:
        print(f"[INFO] 已加载数量关系考场方法库：{len(quant_tips_bank)} 条")
    video_links_bank = load_video_links_bank()
    if video_links_bank:
        print(f"[INFO] 已加载博主视频精讲映射库：{len(video_links_bank)} 条")

    mod_stats = Counter()
    diff_stats = Counter()
    imported_papers = 0
    imported_qs = 0

    for fp in raw_files:
        try:
            raw = json.loads(fp.read_text(encoding="utf-8"))
        except Exception as e:
            print(f"[SKIP] JSON 解析失败 {fp.name}: {e}")
            continue
        if not isinstance(raw, dict) or not raw.get("questions"):
            print(f"[SKIP] 无题目数据：{fp.name}")
            continue

        shard, entry = convert_raw_paper(raw, quant_tips_bank=quant_tips_bank, video_links_bank=video_links_bank)
        out_path = REPO_ROOT / shard["dataFile"]
        out_path.write_text(json.dumps(shard, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

        if entry["id"] in cat_by_id:
            catalog[cat_by_id[entry["id"]]] = entry
            action = "更新"
        else:
            cat_by_id[entry["id"]] = len(catalog)
            catalog.append(entry)
            action = "新增"

        imported_papers += 1
        imported_qs += shard["total"]
        for q in shard["questions"]:
            mod_stats[(q["module"], q.get("subModule") or "")] += 1
            diff_stats[q.get("difficulty") or "未标"] += 1

        print(f"  [{action}] {entry['id']} | {entry['name']} ({entry['total']} 题 -> {shard['dataFile']})")

    CATALOG_PATH.write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n============================================================")
    print(f"[Step 2 完成] 共处理 {imported_papers} 套模拟卷，累计 {imported_qs} 题")
    print(f"难度分布: {dict(diff_stats)}")
    by_mod: Dict[str, List[Tuple[str, int]]] = {}
    for (m, s), c in sorted(mod_stats.items()):
        by_mod.setdefault(m, []).append((s or "其他", c))
    for m, pairs in by_mod.items():
        print(f"  【{m}】({sum(c for _, c in pairs)} 题): " + " | ".join(f"{s}:{c}" for s, c in pairs))
    print(f"catalog.json 现有总条目: {len(catalog)}")

    if not args.no_index:
        print("\n正在自动重建全站轻量筛选索引 (build_filter_index.py)...")
        rc = subprocess.call([sys.executable, str(REPO_ROOT / "scripts" / "build_filter_index.py")])
        if rc != 0:
            print(f"[ERROR] build_filter_index.py 退出码 {rc}")
            sys.exit(rc)


if __name__ == "__main__":
    main()
