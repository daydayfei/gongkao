#!/usr/bin/env python3
"""
Extract official answers (正确答案：X) from the 2 uploaded 2027 Fenbi answer PDFs
(2027 浙江 A类 120题 & 2027 国考 副省级 135题), backfill them into
data/xingce/zhenti/zj_2027.json and data/xingce/zhenti/gk_2027.json,
and dump batches of answered-but-unexplained questions for analysis generation.
"""
import json
import os
import re
import pymupdf

ROOT = r"e:\Projects\gongkao-main\gongkao"
UPLOAD_DIR = r"C:\Users\abiao\.gemini\antigravity\brain\56cca938-33d6-41c3-9fa4-90e1bdff4b8e\.user_uploaded"
SCRATCH_DIR = r"C:\Users\abiao\.gemini\antigravity\brain\56cca938-33d6-41c3-9fa4-90e1bdff4b8e\scratch\analysis_batches"

TARGETS = [
    {
        "pdf": "media_1797178655194_d6aac23c.pdf",
        "pool_file": os.path.join(ROOT, "data", "xingce", "zhenti", "zj_2027.json"),
        "paper_id": "zj_xc_2027_a",
        "expected": 120,
    },
    {
        "pdf": "media_1797178660226_741620b0.pdf",
        "pool_file": os.path.join(ROOT, "data", "xingce", "zhenti", "gk_2027.json"),
        "paper_id": "gk_xc_2027_fusheng",
        "expected": 135,
    },
]

Q_START_RE = re.compile(r"^(\d{1,3})\.")
ANS_RE = re.compile(r"正确答案[：:]\s*([A-D]+)")


def extract_answers_ordered(pdf_path, expected):
    """Sort all text rows by (page, y0, x0) and pair each question N. with the next 正确答案：X."""
    doc = pymupdf.open(pdf_path)
    rows = []
    for pno in range(2, len(doc) + 1):
        page = doc[pno - 1]
        d = page.get_text("dict")
        raw = []
        for b in d["blocks"]:
            if b["type"] != 0:
                continue
            for ln in b["lines"]:
                y0 = ln["bbox"][1]
                if y0 < 75 or y0 > 785:
                    continue
                txt = "".join(sp["text"] for sp in ln["spans"]).strip()
                if txt:
                    raw.append((y0, ln["bbox"][0], txt))
        raw.sort(key=lambda r: (round(r[0], 1), round(r[1], 1)))
        merged = []
        for y0, x0, txt in raw:
            if merged and abs(y0 - merged[-1][0]) <= 4.5:
                merged[-1] = (merged[-1][0], min(merged[-1][1], x0), merged[-1][2] + " " + txt)
            else:
                merged.append((y0, x0, txt))
        for y0, x0, txt in merged:
            rows.append((pno, y0, x0, txt))
    doc.close()

    cur_q = None
    ans_map = {}
    for pno, y0, x0, txt in rows:
        qm = Q_START_RE.match(txt)
        if qm and x0 < 62:
            num = int(qm.group(1))
            if (cur_q is None and num == 1) or (cur_q is not None and num == cur_q + 1):
                cur_q = num
                continue
        am = ANS_RE.search(txt)
        if am and cur_q is not None and cur_q not in ans_map:
            ans_map[cur_q] = am.group(1).strip().upper()

    missing = [i for i in range(1, expected + 1) if i not in ans_map]
    print(f"PDF {os.path.basename(pdf_path)}: extracted {len(ans_map)}/{expected} answers, missing={missing}")
    if missing:
        raise RuntimeError(f"Missing answers in {pdf_path}: {missing}")
    return ans_map


def main():
    os.makedirs(SCRATCH_DIR, exist_ok=True)
    need_analysis = []

    for t in TARGETS:
        pdf_path = os.path.join(UPLOAD_DIR, t["pdf"])
        ans_map = extract_answers_ordered(pdf_path, t["expected"])

        with open(t["pool_file"], "r", encoding="utf-8") as f:
            pool = json.load(f)

        pdef = pool["paperDefs"][t["paper_id"]]
        qmap = pool["questionsById"]
        mmap = pool["materialsById"]

        updated = 0
        conflict = 0
        for ref in pdef["refs"]:
            sn = ref["serialNumber"]
            qid = ref["id"]
            ans = ans_map[sn]
            q = qmap[qid]
            if q.get("answer") and q["answer"] != ans:
                # Fenbi PDF option order is the source of truth for gk_2027.json
                q["answer"] = ans
                q["analysis"] = ""
                q.pop("itemJudgments", None)
                conflict += 1
            elif not q.get("answer"):
                q["answer"] = ans
                updated += 1

        with open(t["pool_file"], "w", encoding="utf-8") as f:
            json.dump(pool, f, ensure_ascii=False, indent=2)

        print(f"  Updated {os.path.basename(t['pool_file'])}: +{updated} newly answered unique Qs, conflicts={conflict}")
        for pid, pd in pool["paperDefs"].items():
            acnt = sum(1 for r in pd["refs"] if qmap[r["id"]].get("answer"))
            ncnt = sum(1 for r in pd["refs"] if qmap[r["id"]].get("analysis"))
            print(f"    {pid} ({pd['name']}): {acnt}/{len(pd['refs'])} 有答案, {ncnt}/{len(pd['refs'])} 有解析")

        # Collect all unique questions in this pool that have answer but no analysis
        for qid, q in qmap.items():
            if q.get("answer") and not str(q.get("analysis", "")).strip():
                mat_text = ""
                if q.get("materialId") and q["materialId"] in mmap:
                    mat_text = mmap[q["materialId"]].get("text", "")
                need_analysis.append({
                    "pool": os.path.basename(t["pool_file"]),
                    "id": qid,
                    "module": q.get("module", ""),
                    "stem": q.get("stem", ""),
                    "stemImages": q.get("stemImages", []),
                    "materialText": mat_text[:1200],
                    "options": q.get("options", []),
                    "answer": q.get("answer", ""),
                })

    print(f"\nTotal unique questions with official answer needing analysis: {len(need_analysis)}")
    # Split into 4 balanced batches for parallel generation
    batch_size = (len(need_analysis) + 3) // 4
    for i in range(4):
        chunk = need_analysis[i * batch_size : (i + 1) * batch_size]
        if not chunk:
            continue
        bpath = os.path.join(SCRATCH_DIR, f"batch_{i+1}_in.json")
        with open(bpath, "w", encoding="utf-8") as f:
            json.dump(chunk, f, ensure_ascii=False, indent=2)
        print(f"  Wrote {bpath} ({len(chunk)} Qs)")


if __name__ == "__main__":
    main()
