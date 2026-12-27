#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
将 B 站博主「拥抱昔日温度」11 季资料分析精讲的视频时间戳无损抽离到 data/video_links_bank.json，
合并注入到已抓取的官方粉笔模考题库（data/xingce/mocks/fb_gk_2027_s*.json）中，
并清理掉重复的 OCR 题库 JSON 与本地视频截图目录（images/xingce/fenbi_2027_*）。
"""

import json
import re
import shutil
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
CATALOG_PATH = REPO_ROOT / "data" / "catalog.json"
VIDEO_BANK_PATH = REPO_ROOT / "data" / "video_links_bank.json"
MOCKS_DIR = REPO_ROOT / "data" / "xingce" / "mocks"

SEASONS = [33, 32, 31, 30, 28, 27, 25, 24, 23, 22, 20]


def norm_fp(stem: str) -> str:
    s = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", str(stem or ""))
    s = re.sub(r"<[^>]+>", "", s)
    s = re.sub(r"&nbsp;", "", s, flags=re.I)
    s = re.sub(r"[\s\u3000\xa0，。、；：？！,.?!（）()【】\[\]“”\"'‘’—\-_]+", "", s)
    return s[:40]


def parse_video_from_analysis(ana: str):
    text = str(ana or "")
    bvm = re.search(r"(BV[0-9A-Za-z]{8,14})", text)
    tm = re.search(r"视频\s*(\d{1,2}):(\d{2})", text)
    bvid = bvm.group(1) if bvm else ""
    tlabel = f"{tm.group(1)}:{tm.group(2)}" if tm else ""
    sec = int(tm.group(1)) * 60 + int(tm.group(2)) if tm else 0
    return {
        "bvid": bvid,
        "url": f"https://www.bilibili.com/video/{bvid}" if bvid else "",
        "startSec": sec,
        "timeLabel": tlabel,
        "creatorName": "拥抱昔日温度",
    }


def main():
    by_stem_fp = {}
    collection_items = []
    removed_json_files = []
    removed_img_dirs = []

    for s in SEASONS:
        fp = REPO_ROOT / "data" / "xingce" / f"fenbi_2027_mock{s}_da.json"
        if not fp.exists():
            continue
        d = json.loads(fp.read_text(encoding="utf-8"))
        qs = d.get("questions") or []
        season_bvid = ""
        for q in qs:
            vid = parse_video_from_analysis(q.get("analysis") or "")
            if vid["bvid"] and not season_bvid:
                season_bvid = vid["bvid"]
            k = norm_fp(q.get("stem") or "")
            if k and vid["bvid"]:
                by_stem_fp[k] = vid
            # 也保留前 18 字短指纹以防个别标点差异
            if len(k) >= 16 and vid["bvid"]:
                by_stem_fp.setdefault(k[:18], vid)

        # 优先指向 20/20 完整命中的行政执法卷
        target_paper_id = f"fb_gk_2027_s{s:02d}_zhifa"
        collection_items.append({
            "season": s,
            "label": f"2027国考粉笔模考第{s}季 · 资料分析",
            "paperId": target_paper_id,
            "module": "资料分析",
            "bvid": season_bvid,
            "count": len(qs),
        })

    # 1. 保存结构化视频映射库（未来可继续扩展其他博主如「近5年言语理解」「模考数量速解」）
    bank = {
        "version": 1,
        "collections": [
            {
                "id": "creator_yongbao_2027_mock_da",
                "title": "拥抱昔日温度 · 2027国考粉笔模考资料分析精讲",
                "creatorName": "拥抱昔日温度",
                "platform": "bilibili",
                "module": "资料分析",
                "sourceKind": "模考",
                "yearRange": "2027",
                "description": "复用官方粉笔模考高清题干与图表，直接挂载 B 站逐题时间戳视频解析（零本地图片冗余）",
                "items": collection_items,
            }
        ],
        "byStemFp": by_stem_fp,
    }
    VIDEO_BANK_PATH.write_text(json.dumps(bank, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[OK] 已生成 {VIDEO_BANK_PATH.name}：{len(collection_items)} 季合集，{len(by_stem_fp)} 条题干指纹映射")

    # 2. 将视频字段注入到所有命中的官方粉笔模考卷
    video_papers_meta = {}
    injected_q_total = 0
    for mp in sorted(MOCKS_DIR.glob("fb_gk_2027_s*.json")):
        md = json.loads(mp.read_text(encoding="utf-8"))
        changed = False
        creators = set()
        vmods = set()
        hit_cnt = 0
        for q in (md.get("questions") or []):
            k_full = norm_fp(q.get("stem") or "")
            vid = by_stem_fp.get(k_full) or by_stem_fp.get(k_full[:18])
            if vid:
                q["video"] = vid
                changed = True
                hit_cnt += 1
                injected_q_total += 1
                if vid.get("creatorName"):
                    creators.add(vid["creatorName"])
                if q.get("module"):
                    vmods.add(q["module"])
        if changed:
            mp.write_text(json.dumps(md, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            video_papers_meta[md["id"]] = {
                "hasVideo": True,
                "videoCount": hit_cnt,
                "videoCreators": sorted(creators),
                "videoModules": sorted(vmods),
            }
    print(f"[OK] 已向 {len(video_papers_meta)} 份官方粉笔模考卷注入 {injected_q_total} 条逐题视频精讲链接")

    # 3. 更新 catalog.json：移除 11 份重复的 fenbi_2027_mock*_da，并为命中的官方模考卷写入 hasVideo 元数据
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    old_len = len(catalog)
    new_catalog = []
    removed_ids = set()
    for c in catalog:
        cid = str(c.get("id") or "")
        if re.match(r"^fenbi_2027_mock\d+_da$", cid):
            removed_ids.add(cid)
            continue
        if cid in video_papers_meta:
            c.update(video_papers_meta[cid])
        new_catalog.append(c)
    CATALOG_PATH.write_text(json.dumps(new_catalog, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[OK] catalog.json 已去重移除 {len(removed_ids)} 份旧 OCR 模考（{old_len} -> {len(new_catalog)}），标注 {len(video_papers_meta)} 份含视频精讲模考")

    # 4. 清理 11 份重复 JSON 文件与 11 个本地截图文件夹
    for s in SEASONS:
        fp = REPO_ROOT / "data" / "xingce" / f"fenbi_2027_mock{s}_da.json"
        if fp.exists():
            fp.unlink()
            removed_json_files.append(fp.name)
        img_dir = REPO_ROOT / "images" / "xingce" / f"fenbi_2027_{s}"
        if img_dir.exists() and img_dir.is_dir():
            shutil.rmtree(img_dir)
            removed_img_dirs.append(img_dir.name)
    print(f"[OK] 已清理重复 JSON: {len(removed_json_files)} 个，清理本地截图目录: {len(removed_img_dirs)} 个")


if __name__ == "__main__":
    main()
