#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
将「拥抱昔日温度」全部历史 B 站精讲视频（2024–2027 国考粉笔模考资料分析 + 数量关系 + 国考真题）
全量关联到已抓取的官方粉笔模考题库与真题库中，更新 data/video_links_bank.json、
data/xingce/mocks/*.json 与 data/catalog.json。
"""

import json
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
CACHE_PATH = REPO_ROOT / "scripts" / "yongbao_all_videos_cache.json"
BANK_PATH = REPO_ROOT / "data" / "video_links_bank.json"
MOCKS_DIR = REPO_ROOT / "data" / "xingce" / "mocks"
CATALOG_PATH = REPO_ROOT / "data" / "catalog.json"

# 精确核对后的 2024-2027 国考粉笔模考「资料分析」全量映射 (year, season, bvid)
DA_MOCK_VIDEOS = [
    # 2027 国考模考 (14期)
    (2027, 33, "BV13QbA6TEYX"),
    (2027, 32, "BV1vv4X6VEWH"),
    (2027, 31, "BV18T8t6TEp9"),
    (2027, 30, "BV1bHbD6wEW7"),
    (2027, 28, "BV1aj3X6aEku"),
    (2027, 27, "BV1Eq3j6GE9d"),
    (2027, 25, "BV1KZNT6LEMd"),
    (2027, 24, "BV1bbTX6UELC"),
    (2027, 23, "BV17YTM6MEwN"),
    (2027, 22, "BV1K4jb6KE9R"),
    (2027, 20, "BV1oyET6cEyS"),
    (2027, 19, "BV1yiVd6AENX"),
    (2027, 18, "BV1zLGd6XEqx"),
    (2027, 17, "BV1EkLF6BEav"),
    # 2026 国考模考 (4期)
    (2026, 38, "BV1ii41zzEN1"),
    (2026, 31, "BV1t6ejzfEwJ"),
    (2026, 26, "BV13pgzzTEGP"),
    (2026, 24, "BV1YW3Bz6Etg"),
    # 2025 国考模考 (13期)
    (2025, 42, "BV1YgmzYxEhK"),
    (2025, 39, "BV1i9yVYJE8U"),
    (2025, 38, "BV1Z5mVYoEhy"),
    (2025, 34, "BV1sH4UeTEJN"),
    (2025, 31, "BV1vU411S7sB"),
    (2025, 30, "BV11i421679N"),
    (2025, 29, "BV1vb421J7kD"),
    (2025, 28, "BV1eT421674P"),
    (2025, 27, "BV1sT42167qq"),
    (2025, 25, "BV1BM4m127VC"),
    (2025, 24, "BV1g6421f7xE"),
    (2025, 22, "BV18n4y1X7ua"),
    (2025, 21, "BV1wH4y1w7Av"),
    # 2024 国考模考 (13期；排除省考上半年第5/6/7/8季)
    (2024, 39, "BV1Da4y1S7vQ"),
    (2024, 38, "BV1aQ4y1n7Rn"),
    (2024, 37, "BV1Gu4y1E7o7"),
    (2024, 36, "BV1LG411y7Pd"),
    (2024, 35, "BV1Sy4y1N7zV"),
    (2024, 34, "BV1Mu4y1473N"),
    (2024, 33, "BV1nH4y1Z7Ej"),
    (2024, 32, "BV1XH4y1S7ku"),
    (2024, 31, "BV1BF411U7f4"),
    (2024, 29, "BV1Dz4y1K7FK"),
    (2024, 28, "BV14m4y1u7DB"),
    (2024, 27, "BV1fX4y1x783"),
    (2024, 21, "BV13V411T72K"),
]

# 2024 国考粉笔模考「数量关系」全量映射 (8期)
QUANT_MOCK_VIDEOS = [
    (2024, 38, "BV1iC4y1J7s3"),
    (2024, 35, "BV1p84y127Au"),
    (2024, 34, "BV1Q94y1b7eE"),
    (2024, 32, "BV1VN411n7pi"),
    (2024, 29, "BV1wu4y1y7t2"),
    (2024, 28, "BV1nu411N7bc"),
    (2024, 27, "BV1Qu41177SY"),
    (2024, 21, "BV1Rm4y177eQ"),
]


def norm_fp(stem: str) -> str:
    s = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", str(stem or ""))
    s = re.sub(r"<[^>]+>", "", s)
    s = re.sub(r"&nbsp;", "", s, flags=re.I)
    s = re.sub(r"[\s\u3000\xa0，。、；：？！,.?!（）()【】\[\]“”\"'‘’—\-_]+", "", s)
    return s[:40]


def pick_mock_paper(year: int, season: int):
    for lvl in ("zhifa", "dishi", "fusheng"):
        pid = f"fb_gk_{year}_s{season:02d}_{lvl}"
        fp = MOCKS_DIR / f"{pid}.json"
        if fp.exists():
            return pid, fp
    return None, None


def main():
    old_bank = json.loads(BANK_PATH.read_text(encoding="utf-8")) if BANK_PATH.exists() else {}
    by_stem_fp = dict(old_bank.get("byStemFp") or {})

    # 1. 构建资料分析与数量关系两大合集，并把每个匹配模考卷的对应模块题干写入 by_stem_fp
    def build_items_and_inject(video_list, module_name):
        items = []
        matched_papers_meta = {}
        injected_qs = 0
        for year, season, bvid in video_list:
            primary_pid, primary_fp = pick_mock_paper(year, season)
            if not primary_pid:
                print(f"  [MISS] {year}年第{season}季 ({module_name}) 未在本地 mocks 目录找到")
                continue

            # 统计该卷对应模块题数
            pd = json.loads(primary_fp.read_text(encoding="utf-8"))
            mod_qs = [q for q in (pd.get("questions") or []) if q.get("module") == module_name]
            items.append({
                "year": year,
                "season": season,
                "label": f"{year}国考粉笔模考第{season}季 · {module_name}",
                "paperId": primary_pid,
                "module": module_name,
                "bvid": bvid,
                "count": len(mod_qs) or (20 if module_name == "资料分析" else 10),
            })

            # 向同季全部卷别 (zhifa / dishi / fusheng) 注入视频链接（保留已有精确时间戳）
            for lvl in ("zhifa", "dishi", "fusheng"):
                pid = f"fb_gk_{year}_s{season:02d}_{lvl}"
                fp = MOCKS_DIR / f"{pid}.json"
                if not fp.exists():
                    continue
                md = json.loads(fp.read_text(encoding="utf-8"))
                changed = False
                for q in (md.get("questions") or []):
                    if q.get("module") != module_name:
                        continue
                    k_full = norm_fp(q.get("stem") or "")
                    existing_vid = q.get("video") if isinstance(q.get("video"), dict) else None
                    # 如果已经有精确时间戳 (startSec > 0)，保持原精确时间戳不动
                    if existing_vid and existing_vid.get("bvid") and (existing_vid.get("startSec") or 0) > 0:
                        if k_full:
                            by_stem_fp[k_full] = existing_vid
                        continue
                    vid_obj = {
                        "bvid": bvid,
                        "url": f"https://www.bilibili.com/video/{bvid}",
                        "startSec": 0,
                        "timeLabel": "",
                        "creatorName": "拥抱昔日温度",
                    }
                    q["video"] = vid_obj
                    changed = True
                    injected_qs += 1
                    if k_full:
                        by_stem_fp.setdefault(k_full, vid_obj)
                if changed:
                    fp.write_text(json.dumps(md, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

                # 统计该卷所有视频元数据
                all_v_creators = sorted({q["video"]["creatorName"] for q in (md.get("questions") or []) if isinstance(q.get("video"), dict) and q["video"].get("creatorName")})
                all_v_mods = sorted({q["module"] for q in (md.get("questions") or []) if isinstance(q.get("video"), dict) and q.get("module")})
                all_v_cnt = sum(1 for q in (md.get("questions") or []) if isinstance(q.get("video"), dict))
                if all_v_cnt > 0:
                    matched_papers_meta[pid] = {
                        "hasVideo": True,
                        "videoCount": all_v_cnt,
                        "videoCreators": all_v_creators,
                        "videoModules": all_v_mods,
                    }
        return items, matched_papers_meta, injected_qs

    da_items, da_meta, da_inj = build_items_and_inject(DA_MOCK_VIDEOS, "资料分析")
    qt_items, qt_meta, qt_inj = build_items_and_inject(QUANT_MOCK_VIDEOS, "数量关系")

    all_meta = {**da_meta, **qt_meta}
    # 合并同 paperId 的元数据（例如 2024 第 38 季同时有资料分析和数量关系）
    for pid in set(da_meta.keys()) & set(qt_meta.keys()):
        all_meta[pid] = qt_meta[pid]  # qt_meta was computed after da_meta on the saved file

    collections = [
        {
            "id": "creator_yongbao_mock_da",
            "title": "拥抱昔日温度 · 国考粉笔模考资料分析精讲",
            "creatorName": "拥抱昔日温度",
            "platform": "bilibili",
            "module": "资料分析",
            "sourceKind": "模考",
            "yearRange": "2024-2027",
            "items": da_items,
        },
        {
            "id": "creator_yongbao_mock_quant",
            "title": "拥抱昔日温度 · 国考粉笔模考数量关系精讲",
            "creatorName": "拥抱昔日温度",
            "platform": "bilibili",
            "module": "数量关系",
            "sourceKind": "模考",
            "yearRange": "2024",
            "items": qt_items,
        },
    ]

    bank = {
        "version": 2,
        "collections": collections,
        "byStemFp": by_stem_fp,
    }
    BANK_PATH.write_text(json.dumps(bank, ensure_ascii=False, indent=2), encoding="utf-8")

    # 更新 catalog.json
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    upd_cat = 0
    for c in catalog:
        cid = str(c.get("id") or "")
        if cid in all_meta:
            c.update(all_meta[cid])
            upd_cat += 1
    CATALOG_PATH.write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"[OK] 资料分析合集：{len(da_items)} 期（新增注入 {da_inj} 题）")
    print(f"[OK] 数量关系合集：{len(qt_items)} 期（新增注入 {qt_inj} 题）")
    print(f"[OK] video_links_bank.json 已更新（{len(by_stem_fp)} 条题干映射），catalog.json 标注 {upd_cat} 份含视频模考卷")


if __name__ == "__main__":
    main()
