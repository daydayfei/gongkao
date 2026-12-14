#!/usr/bin/env python3
"""
Import 2017-2026 real exam papers (浙江 / 福建 / 国考, 行测 & 申论, excluding 选调生)
from local checkout of ProfessorZhi/gwy-zhenti into standardized JSON shards:
  - 行测: deduplicated per (region, year) pool files under data/xingce/zhenti/<region>_<year>.json
    containing { questionsById, materialsById, paperDefs }, so shared questions across
    副省级/地市级/行政执法 or A/B/C classes are stored ONCE with a single deterministic ID.
  - 申论: per-paper JSON files under data/shenlun/zhenti/<paper_id>.json.

Preserves all existing curated papers (e.g., 2022-2026 浙江行测 C卷, 浙江申论 C卷, 2027 国考行政执法).
Converts relative image paths (图片/...) to jsDelivr CDN URLs to avoid repo bloat.
"""

import hashlib
import json
import re
import sys
from collections import defaultdict
from pathlib import Path
from urllib.parse import quote

REPO_ROOT = Path(__file__).resolve().parent.parent
SRC_ROOT = Path(r"C:\Users\abiao\.gemini\antigravity\brain\56cca938-33d6-41c3-9fa4-90e1bdff4b8e\scratch\gwy-zhenti")
CDN_BASE = "https://cdn.jsdelivr.net/gh/ProfessorZhi/gwy-zhenti@main"

# Skip papers already curated with custom tips/SOPs/local PNGs
SKIP_REL_PATHS = {
    "省考/浙江/2026/行测-C类.md",
    "省考/浙江/2025/行测-C类.md",
    "省考/浙江/2024/行测-C类.md",
    "省考/浙江/2023/行测-C类.md",
    "省考/浙江/2022/行测-C类.md",
    "省考/浙江/2026/申论-C类.md",
    "省考/浙江/2025/申论-C类.md",
    "省考/浙江/2024/申论-C类.md",
    "省考/浙江/2023/申论-C类.md",
}

LEVEL_SLUG = {
    "A类": "a",
    "B类": "b",
    "C类": "c",
    "副省级": "fusheng",
    "地市级": "dishi",
    "行政执法": "zhifa",
    "统考": "tongkao",
    "通用卷": "tongyong",
    "省市卷": "shengshi",
    "县乡卷": "xianxiang",
    "县级卷": "xianji",
    "乡镇卷": "xiangzhen",
}

REGION_SLUG = {
    "浙江": "zj",
    "福建": "fj",
    "国考": "gk",
}

MODULE_MAP = {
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

IMG_MD_RE = re.compile(r"!\[[^\]]*\]\(([^)]+)\)")


def unescape_md(text: str) -> str:
    if not text:
        return ""
    text = re.sub(r"\\([~*_`\[\]()#+\-.!>])", r"\1", text)
    return text.strip()


def norm_fp(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def to_cdn_url(rel_dir: str, img_ref: str) -> str:
    img_ref = img_ref.strip().strip('"').strip("'")
    if img_ref.startswith(("http://", "https://", "data:")):
        return img_ref
    img_ref = re.sub(r"^\./+", "", img_ref)
    full_rel = f"{rel_dir}/{img_ref}".replace("\\", "/")
    encoded = "/".join(quote(seg, safe=":@-._~") for seg in full_rel.split("/"))
    return f"{CDN_BASE}/{encoded}"


def extract_images_and_clean(text: str, rel_dir: str, keep_inline_in_options: bool = False):
    imgs = []

    def repl(m):
        url = to_cdn_url(rel_dir, m.group(1))
        if url not in imgs:
            imgs.append(url)
        if keep_inline_in_options:
            return f"![]({url})"
        return ""

    cleaned = IMG_MD_RE.sub(repl, text)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return unescape_md(cleaned), imgs


def parse_frontmatter(md: str):
    meta = {}
    m = re.match(r"^---\s*\n([\s\S]*?)\n---\s*\n", md)
    if not m:
        return meta, md
    for line in m.group(1).splitlines():
        kv = re.match(r"^([^:]+):\s*(.*)$", line.strip())
        if kv:
            k = kv.group(1).strip()
            v = kv.group(2).strip().strip('"').strip("'")
            meta[k] = v
    return meta, md[m.end():]


def parse_overview_modules(body: str):
    ranges = []
    for m in re.finditer(r"^\|\s*([^|\n]+?)\s*\|\s*\d+\s*\|\s*(\d+)\s*[–\-~—]\s*(\d+)\s*\|", body, re.M):
        raw_mod = m.group(1).strip().strip("*")
        if raw_mod in ("题型模块", "合计"):
            continue
        canon = MODULE_MAP.get(raw_mod)
        if not canon:
            for k, v in MODULE_MAP.items():
                if k in raw_mod:
                    canon = v
                    break
        if canon:
            ranges.append((int(m.group(2)), int(m.group(3)), canon))
    return ranges


def lookup_module(serial: int, mod_ranges):
    for s, e, name in mod_ranges:
        if s <= serial <= e:
            return name
    return "综合"


def infer_shenlun_module(stem: str, idx: int, total: int) -> str:
    if any(k in stem for k in ("议论", "大作文", "写一篇文章", "写一篇议论文", "自拟题目", "1000", "1200", "800～1000", "800-1000")):
        return "大作文"
    if any(k in stem for k in ("短评", "理解", "谈谈", "启示", "倡议", "发言稿", "公开信", "简报", "汇报", "提纲", "讲解稿", "推介", "新闻稿", "评论", "观点")):
        return "短评与理解"
    if idx == total and total >= 3:
        return "大作文"
    return "小题概括"


def parse_item_judgments(stem: str, analysis: str):
    circled = re.findall(r"[①②③④⑤⑥]", stem)
    if len(set(circled)) < 2:
        return None
    judgments = {}
    for sym in dict.fromkeys(circled):
        m = re.search(rf"{sym}\s*(?:项|表述|说法)?\s*(正确|错误|当选|不选|符合|不符合)", analysis)
        if m:
            word = m.group(1)
            judgments[sym] = word in ("正确", "当选", "符合")
    return judgments if len(judgments) >= 2 else None


def parse_details_block(details_html: str, rel_dir: str, is_shenlun: bool):
    inner = re.sub(r"^<details>\s*<summary>[\s\S]*?</summary>", "", details_html.strip(), flags=re.I)
    inner = re.sub(r"</details>\s*$", "", inner, flags=re.I).strip()

    tags = []
    m_tag = re.search(r"\*\*考点\*\*[：:]\s*([^\n]+)", inner)
    if m_tag:
        raw_tags = re.split(r"[、,，/]+", m_tag.group(1).strip())
        tags = [t.strip() for t in raw_tags if t.strip()]
        inner = inner[:m_tag.start()] + inner[m_tag.end():]
    inner = re.sub(r"\*\*来源\*\*[：:][^\n]*", "", inner).strip()

    ans_text = ""
    ana_text = inner
    m_ans = re.search(r"\*\*参考答案[^\n]*\*\*\s*\n([\s\S]*?)(?=\n\*\*解析\*\*|\Z)", inner)
    if m_ans:
        ans_text = m_ans.group(1).strip()
        m_ana = re.search(r"\*\*解析\*\*\s*\n([\s\S]*)", inner)
        ana_text = m_ana.group(1).strip() if m_ana else ""

    if is_shenlun:
        ans_clean, ans_imgs = extract_images_and_clean(ans_text, rel_dir)
        ana_clean, ana_imgs = extract_images_and_clean(ana_text, rel_dir)
        combined = ""
        if ans_clean:
            combined += f"【参考答案】\n{ans_clean}"
        if ana_clean:
            combined += ("\n\n【解析】\n" if combined else "") + ana_clean
        all_imgs = list(dict.fromkeys(ans_imgs + ana_imgs))
        return "", combined, all_imgs, tags
    else:
        ans_letters = "".join(re.findall(r"[A-F]", ans_text.upper()))
        if len(ans_text.strip()) <= 10 and ans_letters:
            answer = "".join(dict.fromkeys(ans_letters))
        else:
            m_first = re.match(r"^\s*([A-F]{1,6})\b", ans_text.upper())
            answer = m_first.group(1) if m_first else ""
        ana_clean, ana_imgs = extract_images_and_clean(ana_text, rel_dir)
        return answer, ana_clean, ana_imgs, tags


def img_hash_key(urls):
    """Extract content-hash filename from Fenbi asset URLs so identical images across papers share the same fingerprint."""
    out = []
    for u in urls or []:
        fname = u.rsplit("/", 1)[-1]
        out.append(fname)
    return "|".join(out)


def question_fingerprint(q_obj):
    opt_fp = "|".join(
        f"{o.get('key')}:{norm_fp(re.sub(r'!\[[^\]]*\]\([^)]+/([^)/]+)\)', r'[IMG:\1]', o.get('text', '')))}"
        for o in (q_obj.get("options") or [])
    )
    parts = [
        norm_fp(q_obj.get("stem", "")),
        img_hash_key(q_obj.get("stemImages")),
        opt_fp,
        q_obj.get("answer", ""),
    ]
    return hashlib.sha1("\x1f".join(parts).encode("utf-8")).hexdigest()


def material_fingerprint(mat_obj):
    parts = [
        norm_fp(mat_obj.get("text", "")),
        img_hash_key(mat_obj.get("images")),
    ]
    return hashlib.sha1("\x1f".join(parts).encode("utf-8")).hexdigest()


def parse_xingce_md(md_path: Path, rel_path: str):
    raw = md_path.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(raw)
    mod_ranges = parse_overview_modules(body)

    exam_type = meta.get("考试", "")
    region = "国考" if exam_type == "国考" or rel_path.startswith("国考/") else meta.get("地区", "")
    year = int(meta.get("年份") or re.search(r"/(\d{4})/", rel_path).group(1))
    level = meta.get("卷型", "").strip()
    rel_dir = str(Path(rel_path).parent).replace("\\", "/")

    r_slug = REGION_SLUG.get(region, "other")
    l_slug = LEVEL_SLUG.get(level, re.sub(r"\W+", "", level).lower() or "std")
    paper_id = f"{r_slug}_xc_{year}_{l_slug}"
    level_label = f" {level}" if level else ""
    paper_name = f"{year}年 {region}{level_label} 行测真题"

    m_start = re.search(r"^##\s+题目\s*$", body, re.M)
    q_section = body[m_start.end():] if m_start else body

    token_re = re.compile(r"^(##\s+材料\s+\d+[^\n]*|###\s+第\s*(\d+)\s*题[^\n]*)$", re.M)
    matches = list(token_re.finditer(q_section))

    current_material = None
    current_material_mod = None
    questions = []

    for idx, m in enumerate(matches):
        header = m.group(1).strip()
        start = m.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(q_section)
        chunk = q_section[start:end].strip()

        if header.startswith("## 材料"):
            mat_text, mat_imgs = extract_images_and_clean(chunk, rel_dir)
            current_material = {"text": mat_text, "images": mat_imgs}
            current_material_mod = None
            continue

        serial = int(m.group(2))
        mod_name = lookup_module(serial, mod_ranges)

        if current_material is not None:
            if current_material_mod is None:
                current_material_mod = mod_name
            elif mod_name != current_material_mod:
                current_material = None
                current_material_mod = None

        m_det = re.search(r"<details>[\s\S]*?</details>", chunk, re.I)
        details_str = m_det.group(0) if m_det else ""
        q_body = (chunk[:m_det.start()] if m_det else chunk).strip()

        answer, analysis, analysis_imgs, tags = parse_details_block(details_str, rel_dir, is_shenlun=False)

        opt_re = re.compile(r"^([A-F])\.\s*", re.M)
        opt_matches = list(opt_re.finditer(q_body))

        options = []
        if opt_matches:
            stem_raw = q_body[:opt_matches[0].start()].strip()
            for oi, om in enumerate(opt_matches):
                okey = om.group(1)
                ostart = om.end()
                oend = opt_matches[oi + 1].start() if oi + 1 < len(opt_matches) else len(q_body)
                otext_raw = q_body[ostart:oend].strip()
                otext_clean, _ = extract_images_and_clean(otext_raw, rel_dir, keep_inline_in_options=True)
                options.append({"key": okey, "text": otext_clean})
        else:
            stem_raw = q_body

        stem_clean, stem_imgs = extract_images_and_clean(stem_raw, rel_dir)
        is_multi = len(answer) > 1
        type_label = "多选题" if is_multi else "单选题"

        q_obj = {
            "serialNumber": serial,
            "domain": "xingce",
            "module": mod_name,
            "subModule": "",
            "tags": tags,
            "paperType": "real",
            "teacherId": None,
            "region": region,
            "year": year,
            "difficulty": None,
            "hasTip": False,
            "type_label": type_label,
            "is_multi": is_multi,
            "stem": stem_clean,
            "stemImages": stem_imgs,
            "options": options,
            "answer": answer,
            "analysis": analysis,
            "analysisImages": analysis_imgs,
        }
        if current_material and (current_material["text"] or current_material["images"]):
            q_obj["_material"] = {
                "text": current_material["text"],
                "images": list(current_material["images"]),
            }
        ij = parse_item_judgments(stem_clean, analysis)
        if ij:
            q_obj["itemJudgments"] = ij

        questions.append(q_obj)

    return {
        "id": paper_id,
        "name": paper_name,
        "region": region,
        "r_slug": r_slug,
        "year": year,
        "paperLevel": level,
        "questions": questions,
    }


def parse_shenlun_md(md_path: Path, rel_path: str):
    raw = md_path.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(raw)

    exam_type = meta.get("考试", "")
    region = "国考" if exam_type == "国考" or rel_path.startswith("国考/") else meta.get("地区", "")
    year = int(meta.get("年份") or re.search(r"/(\d{4})/", rel_path).group(1))
    level = meta.get("卷型", "").strip()
    rel_dir = str(Path(rel_path).parent).replace("\\", "/")

    r_slug = REGION_SLUG.get(region, "other")
    l_slug = LEVEL_SLUG.get(level, re.sub(r"\W+", "", level).lower() or "std")
    paper_id = f"{r_slug}_sl_{year}_{l_slug}"

    level_label = f" {level}" if level else ""
    paper_name = f"{year}年 {region}{level_label} 申论真题"

    m_mat = re.search(r"^##\s+给定材料\s*$", body, re.M)
    m_q = re.search(r"^##\s+题目\s*$", body, re.M)

    mat_text = ""
    mat_imgs = []
    if m_mat:
        mat_end = m_q.start() if (m_q and m_q.start() > m_mat.end()) else len(body)
        mat_raw = body[m_mat.end():mat_end].strip()
        mat_raw = re.sub(r"^###\s+", "", mat_raw, flags=re.M)
        mat_text, mat_imgs = extract_images_and_clean(mat_raw, rel_dir)

    q_section = body[m_q.end():] if m_q else body
    q_re = re.compile(r"^###\s+第\s*(\d+)\s*题[^\n]*$", re.M)
    q_matches = list(q_re.finditer(q_section))

    questions = []
    total_q = len(q_matches)
    for idx, m in enumerate(q_matches):
        serial = int(m.group(1))
        start = m.end()
        end = q_matches[idx + 1].start() if idx + 1 < total_q else len(q_section)
        chunk = q_section[start:end].strip()

        m_det = re.search(r"<details>[\s\S]*?</details>", chunk, re.I)
        details_str = m_det.group(0) if m_det else ""
        stem_raw = (chunk[:m_det.start()] if m_det else chunk).strip()

        _, analysis, analysis_imgs, tags = parse_details_block(details_str, rel_dir, is_shenlun=True)
        stem_clean, stem_imgs = extract_images_and_clean(stem_raw, rel_dir)
        stem_clean = re.sub(r"\*\*([^*]+)\*\*", r"\1", stem_clean)

        mod_name = infer_shenlun_module(stem_clean, idx + 1, total_q)

        q_obj = {
            "id": f"{paper_id}_{serial}",
            "serialNumber": serial,
            "paperId": paper_id,
            "domain": "shenlun",
            "module": mod_name,
            "subModule": "",
            "tags": tags,
            "paperType": "real",
            "teacherId": None,
            "region": region,
            "year": year,
            "difficulty": None,
            "hasTip": False,
            "type_label": mod_name,
            "is_multi": False,
            "stem": stem_clean,
            "stemImages": stem_imgs,
            "options": [],
            "answer": "",
            "analysis": analysis,
            "analysisImages": analysis_imgs,
            "answers": [
                {
                    "id": f"ans_{paper_id}_{serial}_official",
                    "sourceType": "official",
                    "modelName": "",
                    "author": "粉笔参考答案",
                    "createdAt": "",
                    "content": analysis,
                }
            ] if analysis else [],
        }
        if mat_text or mat_imgs:
            q_obj["material"] = {"text": mat_text, "images": list(mat_imgs)}

        questions.append(q_obj)

    data_file = f"data/shenlun/zhenti/{paper_id}.json"
    paper_obj = {
        "id": paper_id,
        "name": paper_name,
        "domain": "shenlun",
        "module": "综合",
        "paperType": "real",
        "examKind": "真题",
        "teacherId": None,
        "region": region,
        "year": year,
        "paperLevel": level,
        "total": len(questions),
        "dataFile": data_file,
        "questions": questions,
    }
    catalog_entry = {
        "id": paper_id,
        "name": paper_name,
        "domain": "shenlun",
        "module": "综合",
        "paperType": "real",
        "examKind": "真题",
        "excludeFromPool": True,
        "teacherId": None,
        "region": region,
        "year": year,
        "paperLevel": level,
        "total": len(questions),
        "dataFile": data_file,
    }
    return paper_obj, catalog_entry


def main():
    if not SRC_ROOT.exists():
        print(f"ERROR: source directory not found: {SRC_ROOT}", file=sys.stderr)
        sys.exit(1)

    xc_dir = REPO_ROOT / "data/xingce/zhenti"
    sl_dir = REPO_ROOT / "data/shenlun/zhenti"
    xc_dir.mkdir(parents=True, exist_ok=True)
    sl_dir.mkdir(parents=True, exist_ok=True)

    # Clean old zhenti JSONs before regenerating
    for old_f in list(xc_dir.glob("*.json")) + list(sl_dir.glob("*.json")):
        old_f.unlink()

    catalog_path = REPO_ROOT / "data/catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    base_catalog = [
        c for c in catalog
        if not str(c.get("dataFile", "")).startswith(("data/xingce/zhenti/", "data/shenlun/zhenti/"))
    ]
    existing_ids = {c["id"] for c in base_catalog}

    xc_groups = defaultdict(list)  # (r_slug, year) -> list of parsed paper dicts
    new_entries = []
    stats = {
        "xc_papers": 0,
        "xc_raw_qs": 0,
        "xc_unique_qs": 0,
        "xc_pools": 0,
        "xc_unique_mats": 0,
        "sl_papers": 0,
        "sl_qs": 0,
        "skipped": 0,
        "warnings": [],
    }

    md_files = sorted(p for p in SRC_ROOT.rglob("*.md") if p.name != "README.md")
    for md_path in md_files:
        rel_path = str(md_path.relative_to(SRC_ROOT)).replace("\\", "/")
        if not any(rel_path.startswith(p) for p in ("国考/", "省考/浙江/", "省考/福建/")):
            continue
        ym = re.search(r"/(\d{4})/", rel_path)
        if not ym or int(ym.group(1)) < 2017:
            continue
        if rel_path in SKIP_REL_PATHS or "选调生" in md_path.name:
            stats["skipped"] += 1
            continue

        fname = md_path.name
        if fname.startswith("行测-"):
            parsed = parse_xingce_md(md_path, rel_path)
            if not parsed["questions"]:
                stats["warnings"].append(f"0 questions parsed: {rel_path}")
                continue
            xc_groups[(parsed["r_slug"], parsed["year"])].append(parsed)
        elif fname.startswith("申论-"):
            paper_obj, cat_entry = parse_shenlun_md(md_path, rel_path)
            if paper_obj["total"] == 0:
                stats["warnings"].append(f"0 questions parsed: {rel_path}")
                continue
            if cat_entry["id"] in existing_ids:
                stats["warnings"].append(f"Duplicate id skipped: {cat_entry['id']}")
                continue
            existing_ids.add(cat_entry["id"])
            out_path = REPO_ROOT / paper_obj["dataFile"]
            out_path.write_text(json.dumps(paper_obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            new_entries.append(cat_entry)
            stats["sl_papers"] += 1
            stats["sl_qs"] += paper_obj["total"]

    # Build deduplicated per-(region, year) Xingce pools
    for (r_slug, year), papers in sorted(xc_groups.items(), key=lambda kv: (kv[0][0], -kv[0][1])):
        # Deterministic ordering of papers within the same year
        papers.sort(key=lambda p: p["id"])
        pool_id = f"{r_slug}_xc_{year}_pool"
        pool_file = f"data/xingce/zhenti/{r_slug}_{year}.json"

        q_fp_to_id = {}
        questions_by_id = {}
        m_fp_to_id = {}
        materials_by_id = {}
        paper_defs = {}

        for p in papers:
            pid = p["id"]
            if pid in existing_ids:
                stats["warnings"].append(f"Duplicate id skipped: {pid}")
                continue
            existing_ids.add(pid)
            refs = []
            for q in p["questions"]:
                stats["xc_raw_qs"] += 1
                mat = q.pop("_material", None)
                mat_id = None
                if mat:
                    mfp = material_fingerprint(mat)
                    if mfp not in m_fp_to_id:
                        mid = f"{r_slug}_{year}_m{len(m_fp_to_id) + 1:02d}"
                        m_fp_to_id[mfp] = mid
                        materials_by_id[mid] = mat
                    mat_id = m_fp_to_id[mfp]

                qfp = question_fingerprint(q)
                if qfp not in q_fp_to_id:
                    qid = f"{r_slug}_{year}_q{len(q_fp_to_id) + 1:03d}"
                    q_fp_to_id[qfp] = qid
                    stored_q = dict(q)
                    stored_q["id"] = qid
                    stored_q.pop("serialNumber", None)
                    questions_by_id[qid] = stored_q
                else:
                    # Merge richer tags/analysis if needed
                    qid = q_fp_to_id[qfp]
                    ex = questions_by_id[qid]
                    if len(q.get("analysis", "")) > len(ex.get("analysis", "")):
                        ex["analysis"] = q["analysis"]
                        ex["analysisImages"] = q["analysisImages"]
                    if q.get("tags"):
                        merged_tags = list(dict.fromkeys((ex.get("tags") or []) + q["tags"]))
                        ex["tags"] = merged_tags

                ref = {
                    "id": qid,
                    "serialNumber": q["serialNumber"],
                    "module": q["module"],
                }
                if mat_id:
                    ref["materialId"] = mat_id
                refs.append(ref)

            paper_defs[pid] = {
                "id": pid,
                "name": p["name"],
                "paperLevel": p["paperLevel"],
                "total": len(refs),
                "refs": refs,
            }
            new_entries.append({
                "id": pid,
                "name": p["name"],
                "domain": "xingce",
                "module": "综合",
                "paperType": "real",
                "examKind": "真题",
                "excludeFromPool": True,
                "isYearPoolRef": True,
                "teacherId": None,
                "region": p["region"],
                "year": year,
                "paperLevel": p["paperLevel"],
                "total": len(refs),
                "dataFile": pool_file,
            })
            stats["xc_papers"] += 1

        pool_obj = {
            "poolId": pool_id,
            "region": papers[0]["region"],
            "year": year,
            "domain": "xingce",
            "uniqueQuestions": len(questions_by_id),
            "uniqueMaterials": len(materials_by_id),
            "materialsById": materials_by_id,
            "questionsById": questions_by_id,
            "paperDefs": paper_defs,
        }
        (REPO_ROOT / pool_file).write_text(
            json.dumps(pool_obj, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        stats["xc_pools"] += 1
        stats["xc_unique_qs"] += len(questions_by_id)
        stats["xc_unique_mats"] += len(materials_by_id)

    new_entries.sort(key=lambda c: (0 if c["domain"] == "xingce" else 1, -(c["year"] or 0), c["region"], c["paperLevel"]))
    final_catalog = base_catalog + new_entries
    catalog_path.write_text(json.dumps(final_catalog, ensure_ascii=False, indent=2), encoding="utf-8")

    saved = stats["xc_raw_qs"] - stats["xc_unique_qs"]
    print(f"Xingce pools:  {stats['xc_pools']} files covering {stats['xc_papers']} papers")
    print(f"Xingce dedup:  {stats['xc_raw_qs']} raw -> {stats['xc_unique_qs']} unique questions (deduped {saved} shared qs, {saved/max(1,stats['xc_raw_qs'])*100:.1f}%)")
    print(f"Xingce mats:   {stats['xc_unique_mats']} unique shared materials")
    print(f"Shenlun:       {stats['sl_papers']} papers, {stats['sl_qs']} questions")
    print(f"Skipped:       {stats['skipped']} papers")
    print(f"Total catalog: {len(final_catalog)} entries")
    if stats["warnings"]:
        print("Warnings:", stats["warnings"])


if __name__ == "__main__":
    main()
