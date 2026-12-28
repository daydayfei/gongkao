import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CATALOG_PATH = os.path.join(ROOT, "data", "catalog.json")


def normalize_stem_key(q):
    stem = str(q.get("stem") or q.get("name") or "").strip()
    if not stem:
        return ""
    return re.sub(r"[\s，。、；：？！,.?!（）()【】\[\]“”\"'‘’\-—_]", "", stem)[:48]


class StrTable:
    def __init__(self, initial=None):
        self.list = list(initial) if initial else []
        self.map = {v: i for i, v in enumerate(self.list)}

    def intern(self, val):
        s = "" if val is None else str(val)
        if s not in self.map:
            self.map[s] = len(self.list)
            self.list.append(s)
        return self.map[s]


def build_indices():
    with open(CATALOG_PATH, "r", encoding="utf-8") as f:
        catalog = json.load(f)

    by_domain = {"xingce": [], "police": [], "shenlun": []}
    seen_ids = {"xingce": set(), "police": set(), "shenlun": set()}
    seen_stems = {"xingce": set(), "police": set(), "shenlun": set()}

    def push_unique(q, dom, pid, data_file, serial_num, fallback_meta):
        if dom not in by_domain or q.get("_deleted"):
            return

        qid = str(q.get("id") or f"{pid}_{serial_num}").strip()
        if qid in seen_ids[dom]:
            return
        fp = normalize_stem_key(q)
        if fp and len(fp) >= 14 and fp in seen_stems[dom]:
            return

        seen_ids[dom].add(qid)
        if fp and len(fp) >= 14:
            seen_stems[dom].add(fp)

        mat = q.get("material") if isinstance(q.get("material"), dict) else None
        has_mat = bool(
            (mat and (mat.get("passageId") or mat.get("text") or (mat.get("images") and len(mat["images"]) > 0)))
            or q.get("materialName")
            or q.get("materialImgUrl")
            or (q.get("materialImgUrls") and len(q["materialImgUrls"]) > 0)
        )
        mat_key = ""
        if has_mat:
            if mat:
                mat_id = mat.get("passageId") or str(mat.get("text") or "")[:24] or ",".join(mat.get("images") or [])[:24]
            else:
                mat_id = str(q.get("materialName") or "")[:24] or str(q.get("materialImgUrl") or "")[:24]
            mat_key = f"{pid}|{mat_id}"

        pt = q.get("paperType") or fallback_meta.get("paperType") or ("teacher" if fallback_meta.get("teacherId") else "real")
        by_domain[dom].append({
            "id": qid,
            "paperId": pid,
            "serialNumber": serial_num,
            "dataFile": data_file,
            "module": q.get("module") or fallback_meta.get("module") or "综合",
            "subModule": q.get("subModule") or "",
            "year": q.get("year") if q.get("year") is not None else fallback_meta.get("year"),
            "region": q.get("region") or fallback_meta.get("region") or "",
            "paperType": pt,
            "teacherId": q.get("teacherId") if q.get("teacherId") is not None else (fallback_meta.get("teacherId") or ""),
            "difficulty": q.get("difficulty") or "",
            "hasTip": bool(q.get("hasTip") or q.get("tip")),
            "is_multi": bool(q.get("is_multi")),
            "hasMat": has_mat,
            "matKey": mat_key,
            "tags": [str(t).strip() for t in (q.get("tags") or []) if str(t).strip()],
        })

    # 1. 非 excludeFromPool 且非 isYearPoolRef 的常规卷 + 申论全部历年真题单卷
    file_cache = {}
    for item in catalog:
        if item.get("isYearPoolRef"):
            continue
        if item.get("excludeFromPool") and item.get("domain") != "shenlun":
            continue
        dom = item.get("domain")
        df = item.get("dataFile")
        pid = item.get("id")
        if not dom or not df or dom not in by_domain:
            continue
        full = os.path.join(ROOT, df.replace("/", os.sep))
        if not os.path.exists(full):
            continue
        if df not in file_cache:
            with open(full, "r", encoding="utf-8") as f:
                file_cache[df] = json.load(f)
        raw = file_cache[df]
        if isinstance(raw, list):
            for idx, q in enumerate(raw):
                sn = q.get("serialNumber") if q.get("serialNumber") is not None else (idx + 1)
                push_unique(q, dom, pid, df, sn, item)
        elif isinstance(raw, dict):
            if isinstance(raw.get("questions"), list):
                for idx, q in enumerate(raw["questions"]):
                    sn = q.get("serialNumber") if q.get("serialNumber") is not None else (idx + 1)
                    push_unique(q, dom, pid, df, sn, item)
            elif isinstance(raw.get("papers"), list):
                # 如 shenlun/papers_zj.json（多套卷集合）
                for sub_p in raw["papers"]:
                    sub_meta = {**item, "year": sub_p.get("year") or item.get("year"), "region": sub_p.get("region") or item.get("region")}
                    for idx, q in enumerate(sub_p.get("questions") or []):
                        sn = q.get("serialNumber") if q.get("serialNumber") is not None else (idx + 1)
                        push_unique(q, dom, pid, df, sn, sub_meta)

    # 2. 年度去重池（isYearPoolRef）
    seen_pool_files = set()
    for item in catalog:
        if not item.get("isYearPoolRef") or not item.get("dataFile"):
            continue
        dom = item.get("domain")
        df = item["dataFile"]
        if dom not in by_domain or (dom, df) in seen_pool_files:
            continue
        seen_pool_files.add((dom, df))
        full = os.path.join(ROOT, df.replace("/", os.sep))
        if not os.path.exists(full):
            continue
        with open(full, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict) or not isinstance(data.get("questionsById"), dict):
            continue
        mats_by_id = data.get("materialsById") or {}
        q_ref_lookup = {}
        for def_pid, p_def in (data.get("paperDefs") or {}).items():
            for ref in (p_def.get("refs") or []):
                if ref and ref.get("id") and ref["id"] not in q_ref_lookup:
                    q_ref_lookup[ref["id"]] = {
                        "paperId": def_pid,
                        "serialNumber": ref.get("serialNumber", 1),
                        "materialId": ref.get("materialId"),
                        "module": ref.get("module"),
                    }
        for qid, base_q in data["questionsById"].items():
            if not isinstance(base_q, dict):
                continue
            ref_info = q_ref_lookup.get(qid)
            orig_pid = (ref_info and ref_info["paperId"]) or data.get("poolId") or "zhenti_pool"
            orig_sn = (ref_info and ref_info["serialNumber"]) or 1
            mat_id = (ref_info and ref_info["materialId"]) or base_q.get("materialId")
            q_copy = dict(base_q)
            if ref_info and ref_info.get("module"):
                q_copy["module"] = ref_info["module"]
            if mat_id and mat_id in mats_by_id:
                m_obj = dict(mats_by_id[mat_id])
                m_obj["passageId"] = mat_id
                q_copy["material"] = m_obj
            fallback_meta = {
                "module": q_copy.get("module") or "综合",
                "year": data.get("year"),
                "region": data.get("region") or "",
                "paperType": "real",
                "teacherId": "",
            }
            push_unique(q_copy, dom, orig_pid, df, orig_sn, fallback_meta)

    pt_map = {"real": 0, "mock": 1, "teacher": 2}
    for dom, items in by_domain.items():
        papers_t = StrTable()
        files_t = StrTable()
        mods_t = StrTable()
        subs_t = StrTable([""])
        regions_t = StrTable([""])
        teachers_t = StrTable([""])
        tags_t = StrTable()
        mats_t = StrTable([""])

        compact_rows = []
        for it in items:
            flags = (1 if it["hasTip"] else 0) | (2 if it["is_multi"] else 0) | (4 if it["hasMat"] else 0)
            tag_idxs = [tags_t.intern(t) for t in it["tags"]]
            compact_rows.append([
                it["id"],
                papers_t.intern(it["paperId"]),
                it["serialNumber"],
                files_t.intern(it["dataFile"]),
                mods_t.intern(it["module"]),
                subs_t.intern(it["subModule"]),
                it["year"] if it["year"] is not None else 0,
                regions_t.intern(it["region"]),
                pt_map.get(it["paperType"], 0),
                teachers_t.intern(it["teacherId"]),
                it["difficulty"],
                flags,
                mats_t.intern(it["matKey"]),
                tag_idxs,
            ])

        payload = {
            "v": 1,
            "domain": dom,
            "papers": papers_t.list,
            "files": files_t.list,
            "mods": mods_t.list,
            "subs": subs_t.list,
            "regions": regions_t.list,
            "teachers": teachers_t.list,
            "tags": tags_t.list,
            "mats": mats_t.list,
            "rows": compact_rows,
        }
        out_path = os.path.join(ROOT, "data", dom, "filter_index.json")
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        tmp_path = out_path + ".tmp"
        import time
        for attempt in range(5):
            try:
                with open(tmp_path, "w", encoding="utf-8") as f:
                    json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
                os.replace(tmp_path, out_path)
                break
            except OSError:
                if attempt == 4:
                    raise
                time.sleep(0.15 * (attempt + 1))
        sz_kb = os.path.getsize(out_path) / 1024.0
        print(f"[OK] data/{dom}/filter_index.json: {len(compact_rows)} items ({sz_kb:.1f} KB)")


if __name__ == "__main__":
    build_indices()
