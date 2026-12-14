#!/usr/bin/env python3
"""
Parse the 6 uploaded 2027 Fenbi PDF exams (Guokao 副省/地市/执法 + Zhejiang A/B/C),
extract embedded images with SHA1 deduplication to images/xingce/zhenti_2027/,
build deduplicated year pools data/xingce/zhenti/gk_2027.json and zj_2027.json,
carry over existing answers/analyses/itemJudgments from data/xingce/guokao_2027.json,
and register the 2027 papers in data/catalog.json.
"""
import argparse
import hashlib
import io
import json
import os
import re
import pymupdf
from PIL import Image

ROOT = r"e:\Projects\gongkao-main\gongkao"
UPLOAD_DIR = r"C:\Users\abiao\.gemini\antigravity\brain\56cca938-33d6-41c3-9fa4-90e1bdff4b8e\.user_uploaded"
IMG_DIR = os.path.join(ROOT, "images", "xingce", "zhenti_2027")
IMG_WEB_PREFIX = "images/xingce/zhenti_2027"
CATALOG_PATH = os.path.join(ROOT, "data", "catalog.json")
LEGACY_GK27_PATH = os.path.join(ROOT, "data", "xingce", "guokao_2027.json")
ZHENTI_DIR = os.path.join(ROOT, "data", "xingce", "zhenti")

PDF_SPECS = [
    {
        "pool_key": "gk_2027",
        "region": "国考",
        "year": 2027,
        "paper_id": "gk_xc_2027_fusheng",
        "name": "2027年 国考 副省级",
        "paperLevel": "副省级",
        "pdf": "media_1797176845944_726994c5.pdf",
        "expected": 135,
        "excludeFromPool": True,
    },
    {
        "pool_key": "gk_2027",
        "region": "国考",
        "year": 2027,
        "paper_id": "gk_xc_2027_dishi",
        "name": "2027年 国考 地市级",
        "paperLevel": "地市级",
        "pdf": "media_1797176848505_a2c450ca.pdf",
        "expected": 130,
        "excludeFromPool": True,
    },
    {
        "pool_key": "gk_2027",
        "region": "国考",
        "year": 2027,
        "paper_id": "guokao_2027",  # Preserve legacy ID for existing user progress
        "name": "2027年 国考 行政执法卷",
        "paperLevel": "行政执法卷",
        "pdf": "media_1797176852425_c371c884.pdf",
        "expected": 130,
        "excludeFromPool": False,
    },
    {
        "pool_key": "zj_2027",
        "region": "浙江",
        "year": 2027,
        "paper_id": "zj_xc_2027_a",
        "name": "2027年 浙江 A类",
        "paperLevel": "A类",
        "pdf": "media_1797176949696_12f63aa2.pdf",
        "expected": 120,
        "excludeFromPool": True,
    },
    {
        "pool_key": "zj_2027",
        "region": "浙江",
        "year": 2027,
        "paper_id": "zj_xc_2027_b",
        "name": "2027年 浙江 B类",
        "paperLevel": "B类",
        "pdf": "media_1797176946454_ff058dc2.pdf",
        "expected": 115,
        "excludeFromPool": True,
    },
    {
        "pool_key": "zj_2027",
        "region": "浙江",
        "year": 2027,
        "paper_id": "zj_xc_2027_c",
        "name": "2027年 浙江 C类",
        "paperLevel": "C类",
        "pdf": "media_1797176952788_9ff9e4d7.pdf",
        "expected": 110,
        "excludeFromPool": True,
    },
]

SEC_RE = re.compile(
    r"^[一二三四五六七八][\.、\s]\s*(政治理论|常识判断|言语理解与表达|数量关系|判断推理|资料分析)"
)
Q_START_RE = re.compile(r"^(\d{1,3})\.\s*(.*)$")


def normalize_fp(text):
    t = re.sub(r"[\s\u3000，。、；：？！“”‘’（）()【】\[\]《》—\-·.,;:?!\"'…_]+", "", text or "")
    return t.lower()


def save_image_bytes(img_bytes, ext, dry_run=False):
    h = hashlib.sha1(img_bytes).hexdigest()[:12]
    ext_clean = (ext or "png").lower().lstrip(".")
    if ext_clean == "jpeg":
        ext_clean = "jpg"
    fname = f"{h}.{ext_clean}"
    if not dry_run:
        os.makedirs(IMG_DIR, exist_ok=True)
        out_path = os.path.join(IMG_DIR, fname)
        if not os.path.exists(out_path):
            with open(out_path, "wb") as f:
                f.write(img_bytes)
    return f"{IMG_WEB_PREFIX}/{fname}"


def extract_image_bytes_clean(page, bbox, has_smask, fallback_bytes, ext):
    """For SMask-transparent PDF formulas, clip-render directly on white so distinct masks never collide."""
    if not has_smask:
        return fallback_bytes, ext
    x0, y0, x1, y1 = bbox
    rect = pymupdf.Rect(x0, y0, x1, y1)
    pix = page.get_pixmap(clip=rect, dpi=220, alpha=False)
    return pix.tobytes("png"), "png"


def extract_visual_stream(doc, dry_run=False):
    """Extract sorted text rows + real content images from pages 2..N."""
    items = []
    for pno in range(2, len(doc) + 1):
        page = doc[pno - 1]
        smask_xrefs = {im[0] for im in page.get_images(full=True) if im[1] and im[1] > 0}
        info_list = page.get_image_info(xrefs=True)
        d = page.get_text("dict")
        raw_lines = []
        page_imgs = []
        for b in d["blocks"]:
            if b["type"] == 0:
                for ln in b["lines"]:
                    y0 = ln["bbox"][1]
                    if y0 < 75 or y0 > 785:
                        continue
                    txt = "".join(sp["text"] for sp in ln["spans"])
                    if not txt.strip():
                        continue
                    raw_lines.append({
                        "page": pno,
                        "x0": ln["bbox"][0],
                        "y0": y0,
                        "x1": ln["bbox"][2],
                        "y1": ln["bbox"][3],
                        "text": txt,
                        "font": ln["spans"][0]["font"] if ln["spans"] else "",
                    })
            elif b["type"] == 1:
                x0, y0, x1, y1 = b["bbox"]
                w, h = b["width"], b["height"]
                if y0 < 75 or y1 > 790:
                    continue
                if (w >= 580 and h >= 650) or w <= 2 or h <= 2:
                    continue
                best_xref = 0
                for inf in info_list:
                    ib = inf["bbox"]
                    if abs(ib[0] - x0) < 2 and abs(ib[1] - y0) < 2 and abs(ib[2] - x1) < 2 and abs(ib[3] - y1) < 2:
                        best_xref = inf["xref"]
                        break
                has_smask = best_xref in smask_xrefs
                img_bytes, img_ext = extract_image_bytes_clean(
                    page, (x0, y0, x1, y1), has_smask, b["image"], b.get("ext", "png")
                )
                img_path = save_image_bytes(img_bytes, img_ext, dry_run=dry_run)
                page_imgs.append({
                    "type": "img",
                    "page": pno,
                    "x0": x0, "y0": y0, "x1": x1, "y1": y1,
                    "w": w, "h": h,
                    "src": img_path,
                })
        raw_lines.sort(key=lambda r: (round(r["y0"], 1), round(r["x0"], 1)))
        rows = []
        for r in raw_lines:
            if rows and abs(r["y0"] - rows[-1]["y0"]) <= 4.5:
                rows[-1]["parts"].append(r)
                rows[-1]["x1"] = max(rows[-1]["x1"], r["x1"])
                rows[-1]["y1"] = max(rows[-1]["y1"], r["y1"])
            else:
                rows.append({
                    "type": "row",
                    "page": pno,
                    "x0": r["x0"], "y0": r["y0"], "x1": r["x1"], "y1": r["y1"],
                    "parts": [r],
                })
        for row in rows:
            row["parts"].sort(key=lambda p: p["x0"])
            txt = ""
            prev_x1 = None
            for p in row["parts"]:
                if prev_x1 is not None and p["x0"] - prev_x1 > 8:
                    txt += "  "
                txt += p["text"]
                prev_x1 = p["x1"]
            row["text"] = txt.strip()
            row["x0"] = row["parts"][0]["x0"]
            row["font"] = row["parts"][0]["font"]

        # Align option-label images (e.g. A./B./C./D. with image slightly 3-5pt higher)
        # so the text label always precedes its paired image on the same visual row.
        for img in page_imgs:
            img["sort_y"] = img["y0"]
            for row in rows:
                if abs(img["y0"] - row["y0"]) <= 6.0 and row["x0"] < img["x0"]:
                    img["sort_y"] = row["y0"] + 0.05
                    img["paired_row_y"] = row["y0"]
                    break
        for row in rows:
            row["sort_y"] = row["y0"]

        page_items = rows + page_imgs
        page_items.sort(key=lambda it: (round(it["sort_y"], 2), 0 if it["type"] == "row" else 1, round(it["x0"], 1)))
        items.extend(page_items)
    return items


def parse_pdf_exam(spec, dry_run=False):
    pdf_path = os.path.join(UPLOAD_DIR, spec["pdf"])
    doc = pymupdf.open(pdf_path)
    items = extract_visual_stream(doc, dry_run=dry_run)
    doc.close()

    current_module = "政治理论"
    questions = []
    cur_q = None
    cur_opt = None
    in_section_intro = False
    material_buf = {"text": [], "images": []}
    active_material = None
    material_start_q = None
    last_item = None

    def flush_material():
        nonlocal active_material
        txt = "\n".join(material_buf["text"]).strip()
        imgs = list(material_buf["images"])
        if txt or imgs:
            active_material = {"text": txt, "images": imgs}
        material_buf["text"] = []
        material_buf["images"] = []

    def is_option_row(text, x0):
        return x0 >= 60 and bool(re.match(r"^[ABCD]\.", text))

    def append_options_from_row(q, text):
        nonlocal cur_opt
        matches = list(re.finditer(r"(?:^|\s{2,})([ABCD])\.", text))
        if not matches:
            if cur_opt:
                q["opts"][cur_opt] = (q["opts"].get(cur_opt, "") + text).strip()
            return
        for idx, m in enumerate(matches):
            key = m.group(1)
            start = m.end()
            end = matches[idx + 1].start() if idx + 1 < len(matches) else len(text)
            q["opts"][key] = text[start:end].strip()
            cur_opt = key

    for it in items:
        # Ignore Fenbi QR code banner after the final question's D option
        if cur_q and cur_q["serialNumber"] == spec["expected"] and "D" in cur_q["opts"]:
            if it["type"] == "img":
                paired = "paired_row_y" in it and last_item and last_item["page"] == it["page"] and abs(it["paired_row_y"] - last_item["y0"]) <= 6
                if not paired:
                    continue
            elif it["type"] == "row" and ("扫一扫" in it["text"] or "对答案" in it["text"]):
                continue

        if it["type"] == "row":
            t = it["text"]
            sec_m = SEC_RE.match(t)
            if sec_m:
                current_module = sec_m.group(1)
                in_section_intro = True
                active_material = None
                material_buf["text"] = []
                material_buf["images"] = []
                cur_q = None
                cur_opt = None
                last_item = it
                continue

            if in_section_intro:
                if "Type3" in it.get("font", "") or (
                    it["x0"] >= 65 and not Q_START_RE.match(t) and it["x0"] < 85
                    and ("本部分" in t or "请根据" in t or "提供的信息" in t or "每道题" in t or "四种类型" in t or "根据题目要求" in t)
                ):
                    last_item = it
                    continue
                else:
                    in_section_intro = False

            qm = Q_START_RE.match(t)
            if qm and it["x0"] < 62:
                qnum = int(qm.group(1))
                if not questions or qnum == questions[-1]["serialNumber"] + 1:
                    if material_buf["text"] or material_buf["images"]:
                        flush_material()
                        material_start_q = qnum
                    q_mat = None
                    if active_material:
                        if current_module == "资料分析":
                            q_mat = active_material
                        elif current_module == "判断推理":
                            if material_start_q and qnum - material_start_q < 5:
                                q_mat = active_material
                            else:
                                active_material = None
                        elif current_module == "言语理解与表达":
                            span = 5 if spec["region"] == "国考" else 2
                            if material_start_q and qnum - material_start_q < span:
                                q_mat = active_material
                            else:
                                active_material = None
                        else:
                            if material_start_q and qnum - material_start_q < 2:
                                q_mat = active_material
                            else:
                                active_material = None
                    cur_q = {
                        "serialNumber": qnum,
                        "module": current_module,
                        "stem_lines": [qm.group(2).strip()] if qm.group(2).strip() else [],
                        "stemImages": [],
                        "opts": {},
                        "material": q_mat,
                    }
                    questions.append(cur_q)
                    cur_opt = None
                    last_item = it
                    continue

            if cur_q is not None:
                if "D" in cur_q["opts"]:
                    same_page = last_item is not None and last_item["page"] == it["page"]
                    dy = (it["y0"] - last_item["y1"]) if same_page else 999
                    is_mat = (
                        bool(material_buf["text"] or material_buf["images"])
                        or it["x0"] >= 85
                        or (same_page and dy >= 22)
                        or (not same_page and current_module in ("资料分析", "判断推理") and len(t) > 15)
                        or bool(re.match(r"^(材料|资料|表|图|注：|一、|二、|（一）)", t))
                    )
                    if is_mat:
                        material_buf["text"].append(t)
                        last_item = it
                        continue
                    else:
                        cur_q["opts"]["D"] = (cur_q["opts"]["D"] + t).strip()
                        last_item = it
                        continue

                if is_option_row(t, it["x0"]):
                    append_options_from_row(cur_q, t)
                    last_item = it
                    continue

                if cur_opt in ("A", "B", "C"):
                    cur_q["opts"][cur_opt] = (cur_q["opts"][cur_opt] + t).strip()
                    last_item = it
                    continue

                cur_q["stem_lines"].append(t)
                last_item = it
            else:
                material_buf["text"].append(t)
                last_item = it

        elif it["type"] == "img":
            is_paired = "paired_row_y" in it
            if cur_q is not None and cur_opt == "D" and is_paired and not material_buf["text"] and not material_buf["images"]:
                # Inline formula image or graphic option paired on same row as D.
                cur_q["opts"]["D"] = (cur_q["opts"]["D"] + f" ![选项D]({it['src']})").strip()
                last_item = it
                continue
            if cur_q is None or "D" in cur_q["opts"]:
                material_buf["images"].append(it["src"])
                last_item = it
            elif cur_opt in ("A", "B", "C"):
                cur_q["opts"][cur_opt] = (cur_q["opts"][cur_opt] + f" ![选项{cur_opt}]({it['src']})").strip()
                last_item = it
            else:
                cur_q["stemImages"].append(it["src"])
                last_item = it

    return questions


def load_legacy_gk27():
    if not os.path.exists(LEGACY_GK27_PATH):
        return {}, {}
    with open(LEGACY_GK27_PATH, "r", encoding="utf-8") as f:
        data = json.load(f)
    by_sn = {}
    by_fp = {}
    for q in data.get("questions", []):
        by_sn[q["serialNumber"]] = q
        # Require non-image question AND exact stem + options fingerprint to avoid false matches
        if not q.get("stemImages"):
            opt_fp = "|".join(normalize_fp(o.get("text", "")) for o in q.get("options", []))
            fp = f"{normalize_fp(q.get('stem', ''))[:60]}||{opt_fp}"
            if len(normalize_fp(q.get("stem", ""))) >= 12:
                by_fp[fp] = q
    return by_sn, by_fp


def build_pools_and_write(dry_run=False):
    legacy_by_sn, legacy_by_fp = load_legacy_gk27()

    pools = {}  # pool_key -> {region, year, specs, parsed_by_pid}
    for spec in PDF_SPECS:
        qs = parse_pdf_exam(spec, dry_run=dry_run)
        bad_opts = [q["serialNumber"] for q in qs if len(q["opts"]) != 4]
        mats = {}
        for q in qs:
            if q["material"]:
                key = (q["material"]["text"][:32], len(q["material"]["images"]))
                mats.setdefault(key, []).append(q["serialNumber"])
        print(f"=== {spec['paper_id']} ({spec['name']}) | Qs={len(qs)}/{spec['expected']} | bad_opts={bad_opts} ===")
        for (mt, imcnt), qnums in mats.items():
            print(f"  MAT Q{min(qnums)}..Q{max(qnums)} ({len(qnums)}题) imgs={imcnt} | {mt!r}")
        if bad_opts:
            raise RuntimeError(f"Bad options in {spec['paper_id']}: {bad_opts}")
        if len(qs) != spec["expected"]:
            raise RuntimeError(f"Expected {spec['expected']} in {spec['paper_id']}, got {len(qs)}")

        pk = spec["pool_key"]
        if pk not in pools:
            pools[pk] = {"region": spec["region"], "year": spec["year"], "items": []}
        pools[pk]["items"].append((spec, qs))

    catalog_updates = []
    gk27_logic_material = None

    for pk, pinfo in pools.items():
        region = pinfo["region"]
        year = pinfo["year"]
        materials_by_id = {}
        mat_fp_to_id = {}
        questions_by_id = {}
        q_fp_to_id = {}
        paper_defs = {}

        # Process guokao_2027 first inside gk_2027 so legacy IDs (gk27-001..gk27-110) take precedence!
        ordered_items = sorted(pinfo["items"], key=lambda pair: 0 if pair[0]["paper_id"] == "guokao_2027" else 1)

        raw_total = 0
        matched_legacy_count = 0

        for spec, qs in ordered_items:
            pid = spec["paper_id"]
            refs = []
            for q in qs:
                raw_total += 1
                stem = "\n".join(q["stem_lines"]).strip()
                options = [{"key": k, "text": q["opts"][k]} for k in ("A", "B", "C", "D")]

                # Handle material deduplication
                mat_id = None
                if q["material"]:
                    mfp = normalize_fp(q["material"]["text"]) + "|" + "|".join(q["material"]["images"])
                    if mfp not in mat_fp_to_id:
                        mid = f"mat_{pk}_{len(materials_by_id) + 1:03d}"
                        mat_fp_to_id[mfp] = mid
                        materials_by_id[mid] = {
                            "text": q["material"]["text"],
                            "images": q["material"]["images"],
                        }
                    mat_id = mat_fp_to_id[mfp]
                    if pid == "guokao_2027" and q["serialNumber"] == 106:
                        gk27_logic_material = materials_by_id[mat_id]

                # Match legacy guokao_2027.json for answers/analyses
                legacy_q = None
                if pk == "gk_2027":
                    if pid == "guokao_2027" and q["serialNumber"] in legacy_by_sn:
                        legacy_q = legacy_by_sn[q["serialNumber"]]
                    elif not q["stemImages"]:
                        opt_fp_tmp = "|".join(normalize_fp(o["text"]) for o in options)
                        lfp = f"{normalize_fp(stem)[:60]}||{opt_fp_tmp}"
                        if lfp in legacy_by_fp:
                            legacy_q = legacy_by_fp[lfp]

                # Question fingerprint for intra-year dedup (include stem + images + options)
                opt_fp = "|".join(normalize_fp(o["text"]) for o in options)
                img_fp = "|".join(q["stemImages"])
                # Avoid collapsing two Fenbi "题目正在全力以赴征集" placeholder questions together unless same paper
                if "全力以赴征集" in stem:
                    qfp = f"placeholder|{pid}|{q['serialNumber']}"
                else:
                    qfp = f"{q['module']}|{normalize_fp(stem)}|{img_fp}|{opt_fp}"

                if qfp in q_fp_to_id:
                    qid = q_fp_to_id[qfp]
                    # If legacy_q wasn't attached yet, attach now
                    if legacy_q and not questions_by_id[qid].get("answer"):
                        questions_by_id[qid]["answer"] = legacy_q.get("answer", "")
                        questions_by_id[qid]["analysis"] = legacy_q.get("analysis", "")
                        questions_by_id[qid]["analysisImages"] = legacy_q.get("analysisImages", [])
                        if legacy_q.get("itemJudgments"):
                            questions_by_id[qid]["itemJudgments"] = legacy_q["itemJudgments"]
                else:
                    if legacy_q and legacy_q.get("id") and legacy_q["id"] not in questions_by_id:
                        qid = legacy_q["id"]
                    else:
                        qid = f"{pk}_u{len(questions_by_id) + 1:04d}"
                    q_fp_to_id[qfp] = qid

                    q_obj = {
                        "id": qid,
                        "domain": "xingce",
                        "module": q["module"],
                        "subModule": (legacy_q.get("subModule") if legacy_q else "") or "",
                        "tags": (legacy_q.get("tags") if legacy_q else [f"{year}{region}"]) or [f"{year}{region}"],
                        "paperType": "real",
                        "teacherId": None,
                        "region": region,
                        "year": year,
                        "difficulty": legacy_q.get("difficulty") if legacy_q else None,
                        "hasTip": bool(legacy_q.get("hasTip")) if legacy_q else False,
                        "type_label": "单选题",
                        "is_multi": False,
                        "stem": stem,
                        "stemImages": q["stemImages"],
                        "options": options,
                        "answer": (legacy_q.get("answer") if legacy_q else "") or "",
                        "analysis": (legacy_q.get("analysis") if legacy_q else "") or "",
                        "analysisImages": (legacy_q.get("analysisImages") if legacy_q else []) or [],
                    }
                    if legacy_q and legacy_q.get("itemJudgments"):
                        q_obj["itemJudgments"] = legacy_q["itemJudgments"]
                    if mat_id:
                        q_obj["materialId"] = mat_id
                    if legacy_q and q_obj["answer"]:
                        matched_legacy_count += 1
                    questions_by_id[qid] = q_obj

                ref = {"id": qid, "serialNumber": q["serialNumber"], "module": q["module"]}
                if mat_id:
                    ref["materialId"] = mat_id
                refs.append(ref)

            paper_defs[pid] = {
                "id": pid,
                "name": spec["name"],
                "paperLevel": spec["paperLevel"],
                "total": len(refs),
                "refs": refs,
            }

            catalog_updates.append({
                "id": pid,
                "name": spec["name"],
                "domain": "xingce",
                "module": "综合",
                "paperType": "real",
                "examKind": "真题",
                "teacherId": None,
                "region": region,
                "year": year,
                "paperLevel": spec["paperLevel"],
                "total": len(refs),
                "dataFile": f"data/xingce/zhenti/{pk}.json",
                "isYearPoolRef": True,
                "excludeFromPool": spec["excludeFromPool"],
            })

        pool_doc = {
            "poolId": f"pool_{pk}",
            "region": region,
            "year": year,
            "domain": "xingce",
            "uniqueQuestions": len(questions_by_id),
            "uniqueMaterials": len(materials_by_id),
            "materialsById": materials_by_id,
            "questionsById": questions_by_id,
            "paperDefs": paper_defs,
        }
        dedup_pct = (1 - len(questions_by_id) / raw_total) * 100 if raw_total else 0
        print(
            f"\n[POOL {pk}] raw={raw_total} -> unique={len(questions_by_id)} (-{dedup_pct:.1f}%), "
            f"materials={len(materials_by_id)}, legacy_answered={matched_legacy_count}"
        )

        if not dry_run:
            os.makedirs(ZHENTI_DIR, exist_ok=True)
            out_path = os.path.join(ZHENTI_DIR, f"{pk}.json")
            with open(out_path, "w", encoding="utf-8") as f:
                json.dump(pool_doc, f, ensure_ascii=False, indent=2)
            print(f"  Wrote {out_path} ({os.path.getsize(out_path)/1024:.1f} KB)")

    if not dry_run:
        # Also patch legacy data/xingce/guokao_2027.json Q106-Q110 material if found
        if gk27_logic_material and os.path.exists(LEGACY_GK27_PATH):
            with open(LEGACY_GK27_PATH, "r", encoding="utf-8") as f:
                lg = json.load(f)
            patched = 0
            for q in lg.get("questions", []):
                if 106 <= q.get("serialNumber", 0) <= 110 and not q.get("material"):
                    q["material"] = gk27_logic_material
                    patched += 1
            if patched:
                with open(LEGACY_GK27_PATH, "w", encoding="utf-8") as f:
                    json.dump(lg, f, ensure_ascii=False, indent=2)
                print(f"  Patched {patched} logic questions in legacy guokao_2027.json")

        # Update data/catalog.json cleanly
        with open(CATALOG_PATH, "r", encoding="utf-8") as f:
            catalog = json.load(f)
        update_map = {c["id"]: c for c in catalog_updates}
        new_catalog = []
        seen = set()
        for item in catalog:
            iid = item.get("id")
            if iid in update_map:
                new_catalog.append(update_map[iid])
                seen.add(iid)
            else:
                new_catalog.append(item)
        # Insert any brand-new 2027 entries right after guokao_2027 (or append)
        insert_idx = next((i + 1 for i, c in enumerate(new_catalog) if c.get("id") == "guokao_2027"), len(new_catalog))
        extras = [c for c in catalog_updates if c["id"] not in seen]
        new_catalog[insert_idx:insert_idx] = extras
        with open(CATALOG_PATH, "w", encoding="utf-8") as f:
            json.dump(new_catalog, f, ensure_ascii=False, indent=2)
        print(f"  Updated {CATALOG_PATH} (total entries: {len(new_catalog)})")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    build_pools_and_write(dry_run=args.dry_run)


if __name__ == "__main__":
    main()
