#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
阶段一：数据解耦、图片静态化与标准化题库底座迁移脚本
只读解析 zj.html 与 js/papers-data.js，依据 data/taxonomy.json 生成：
- images/xingce/{quant,verbal,logic,data,guokao}/*.png  (共 191 张静态图片)
- data/xingce/{quant,verbal,logic,data_analysis,guokao_2027,shizheng_33}.json
- data/knowledge/{changshi_points,police_points}.json
- data/shenlun/{papers_zj,topics_sop}.json
- data/police/paper_*.json (6 套公安卷)
- data/teachers/xiaohei/paper_*.json (5 套小黑政治理论卷)
- data/teachers.json
- data/catalog.json
并输出完整校验报告。
"""

import base64
import html as html_lib
import io
import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from bs4 import BeautifulSoup, Tag
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
IMAGES_XINGCE_DIR = ROOT / "images" / "xingce"
TAXONOMY_PATH = DATA_DIR / "taxonomy.json"
ZJ_HTML_PATH = ROOT / "zj.html"
PAPERS_JS_PATH = ROOT / "js" / "papers-data.js"

# 难度反转映射：原 C→S 最难、B→A、A→B、S→C 送分
DIFF_REVERSE_MAP = {
    "C": "S",
    "B": "A",
    "A": "B",
    "S": "C",
}


def load_taxonomy() -> Dict[str, Any]:
    with open(TAXONOMY_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def build_taxonomy_lookup(taxonomy: Dict[str, Any]):
    """基于 taxonomy.json 构建合法集合和 aliases 查找表。"""
    valid_domains = set()
    valid_modules: Dict[str, set] = {}
    valid_submodules: Dict[Tuple[str, str], set] = {}
    module_aliases: Dict[str, Dict[str, str]] = {}
    submodule_aliases: Dict[Tuple[str, str], Dict[str, str]] = {}

    for d in taxonomy["domains"]:
        did = d["id"]
        valid_domains.add(did)
        valid_modules[did] = set()
        module_aliases[did] = {}
        for m in d["modules"]:
            mname = m["name"]
            valid_modules[did].add(mname)
            module_aliases[did][mname] = mname
            for al in m.get("aliases", []):
                module_aliases[did][al] = mname
            valid_submodules[(did, mname)] = set()
            submodule_aliases[(did, mname)] = {}
            for sm in m.get("subModules", []):
                smname = sm["name"]
                valid_submodules[(did, mname)].add(smname)
                submodule_aliases[(did, mname)][smname] = smname
                for al in sm.get("aliases", []):
                    submodule_aliases[(did, mname)][al] = smname

    return {
        "valid_domains": valid_domains,
        "valid_modules": valid_modules,
        "valid_submodules": valid_submodules,
        "module_aliases": module_aliases,
        "submodule_aliases": submodule_aliases,
    }


def save_base64_as_png(data_uri: str, rel_path: str) -> str:
    """将 data:image/... 解码并保存为标准 PNG 文件，返回 POSIX 相对路径。"""
    m = re.match(r"^data:image/[^;]+;base64,(.+)$", data_uri.strip(), re.S)
    if not m:
        raise ValueError(f"Invalid data URI for {rel_path}")
    raw = base64.b64decode(m.group(1))
    out_path = ROOT / rel_path
    out_path.parent.mkdir(parents=True, exist_ok=True)
    # 使用 Pillow 统一保存为规范 PNG
    with Image.open(io.BytesIO(raw)) as img:
        img.save(out_path, format="PNG")
    return rel_path.replace("\\", "/")


def clean_html_to_text(raw_html: str) -> str:
    """将 HTML 清理为干净、保留段落结构的纯文本（清除 Word MsoNormal 等冗余样式）。"""
    if not raw_html:
        return ""
    # 如果本身不含 HTML 标签，直接清理空白与实体
    if "<" not in raw_html and "&" not in raw_html:
        return re.sub(r"\n{3,}", "\n\n", raw_html.replace("\r\n", "\n").strip())

    # 移除 <o:p> 等 Word 专有标签及注释
    cleaned = re.sub(r"<!--.*?-->", "", raw_html, flags=re.S)
    cleaned = re.sub(r"</?o:p[^>]*>", "", cleaned, flags=re.I)

    soup = BeautifulSoup(cleaned, "lxml")
    # 移除已提取的 img 标签（避免残留）
    for img in soup.find_all("img"):
        img.decompose()
    # 替换 <br> 为换行
    for br in soup.find_all("br"):
        br.replace_with("\n")
    # 替换 .blank-line 为下划线填空符号
    for bl in soup.find_all(class_="blank-line"):
        bl.replace_with(" ______ ")

    # 在块级元素后补换行以保持段落可读性
    block_tags = {"p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote"}
    for tag in soup.find_all(block_tags):
        tag.append("\n")

    text = soup.get_text()
    text = html_lib.unescape(text)
    text = text.replace("\xa0", " ").replace("\r\n", "\n").replace("\r", "\n")
    # 逐行清理首尾多余空格
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.split("\n")]
    # 合并连续空行
    out_lines: List[str] = []
    prev_empty = False
    for ln in lines:
        if not ln:
            if not prev_empty and out_lines:
                out_lines.append("")
            prev_empty = True
        else:
            out_lines.append(ln)
            prev_empty = False
    return "\n".join(out_lines).strip()


def extract_element_text_and_images(
    elem: Optional[Tag],
    panel_img_subdir: str,
    prefix: str,
    img_counter: List[int],
) -> Tuple[str, List[str]]:
    """
    从一个 HTML 元素中提取所有 Base64 图片（解码为实体 PNG）并清理返回纯文本与图片相对路径列表。
    """
    if elem is None:
        return "", []
    # 深拷贝一份以避免破坏原树
    frag = BeautifulSoup(str(elem), "lxml")
    images: List[str] = []
    local_idx = 0
    for img in frag.find_all("img"):
        src = img.get("src", "")
        if src.startswith("data:image/"):
            local_idx += 1
            safe_prefix = re.sub(r"[^A-Za-z0-9_-]", "_", prefix)
            rel_path = f"images/xingce/{panel_img_subdir}/{safe_prefix}_{local_idx}.png"
            saved = save_base64_as_png(src, rel_path)
            images.append(saved)
            img_counter[0] += 1
        elif src:
            images.append(src)
        img.decompose()

    text = clean_html_to_text(str(frag))
    return text, images


def parse_serial_from_title(title: str, fallback_idx: int) -> int:
    m = re.search(r"第\s*(\d+)\s*题", title)
    if m:
        return int(m.group(1))
    return fallback_idx


def parse_year_from_attrs_or_title(card: Tag, title: str, default_year: Optional[int] = None) -> Optional[int]:
    dy = card.get("data-year")
    if dy and str(dy).isdigit():
        return int(dy)
    m = re.search(r"(20\d{2})", title)
    if m:
        return int(m.group(1))
    return default_year


def parse_options_from_card(
    card: Tag,
    panel_img_subdir: str,
    qid: str,
    img_counter: List[int],
) -> List[Dict[str, Any]]:
    opts: List[Dict[str, Any]] = []
    opt_box = card.find(class_="q-options")
    if not opt_box:
        return opts
    for btn in opt_box.find_all("button", class_="opt-btn"):
        key = (btn.get("data-opt") or "").strip()
        if not key:
            k_el = btn.find(class_="opt-key")
            key = k_el.get_text(strip=True) if k_el else ""
        t_el = btn.find(class_="opt-text")
        text, imgs = extract_element_text_and_images(
            t_el, panel_img_subdir, f"{qid}_opt_{key}", img_counter
        )
        opt_obj: Dict[str, Any] = {"key": key, "text": text}
        if imgs:
            opt_obj["image"] = imgs[0] if len(imgs) == 1 else imgs
        opts.append(opt_obj)
    return opts


def parse_tags(card: Tag, extra_tags: Optional[List[str]] = None) -> List[str]:
    tags: List[str] = []
    for t_el in card.find_all(class_="q-tag"):
        raw = t_el.get_text(strip=True)
        for part in re.split(r"[、,，/]+", raw):
            p = part.strip()
            if p and p not in tags:
                tags.append(p)
    if extra_tags:
        for t in extra_tags:
            if t and t not in tags:
                tags.append(t)
    return tags


def map_xingce_sub_module(
    module_name: str,
    pill_text: str,
    tags: List[str],
    tax_lookup: Dict[str, Any],
    stem_text: str = "",
) -> Tuple[str, List[str]]:
    """
    结合 taxonomy.json 的 aliases 映射 subModule，无法归入规范 subModule 的保留到 tags 并返回 ""。
    """
    sub_aliases = tax_lookup["submodule_aliases"].get(("xingce", module_name), {})
    valid_subs = tax_lookup["valid_submodules"].get(("xingce", module_name), set())
    extra_tags: List[str] = []

    # 1. 直接查 pill 别名
    if pill_text in sub_aliases:
        sub = sub_aliases[pill_text]
        # 若 pill 本身携带细分信息（如 排列组合 / 概率问题 / 论证加强与削弱 / 翻译、组合与日常逻辑），保留到 tags
        if pill_text != sub and pill_text not in (
            "平面图形推理", "空间图形推理", "经济利润问题", "逻辑填空",
            "中心理解与标题", "牛吃草问题（必背补漏）", "数字推理（2022–2025）",
            "言语 · 逻辑填空", "判断 · 定义判断", "判断 · 类比推理", "判断 · 逻辑判断"
        ):
            extra_tags.append(pill_text)
        return sub, extra_tags

    # 2. 言语理解与表达的特殊处理（subModule 仅设 词语填空 / 语句排序 / 中心理解，其余留空）
    if module_name == "言语理解与表达":
        all_hints = " ".join([pill_text] + tags)
        if "排序" in all_hints or "将以上" in stem_text and "重新排列" in stem_text:
            if pill_text and pill_text not in ("语句排序",):
                extra_tags.append(pill_text)
            return "语句排序", extra_tags
        if "中心理解" in all_hints or "主旨" in all_hints or "标题" in all_hints or "意图" in all_hints:
            return "中心理解", extra_tags
        if "填空" in all_hints:
            return "词语填空", extra_tags
        if pill_text and pill_text not in ("言语 · 片段阅读与语句表达",):
            extra_tags.append(pill_text)
        return "", extra_tags

    # 3. 判断推理的图形推理细分（针对国考 "判断 · 图形推理"）
    if module_name == "判断推理" and "图形推理" in pill_text:
        if any(k in stem_text for k in ("折纸盒", "正方体", "六面体", "立体", "截面", "三视图", "左视图", "俯视图", "拼合而成")):
            return "空间图推", extra_tags
        return "平面图推", extra_tags

    # 4. 尝试从 tags 里匹配
    for t in tags:
        if t in sub_aliases:
            return sub_aliases[t], extra_tags

    if pill_text and pill_text not in valid_subs and pill_text != module_name:
        extra_tags.append(pill_text)
    return "", extra_tags


def extract_zj_xingce_panels(
    soup: BeautifulSoup,
    tax_lookup: Dict[str, Any],
    img_counter: List[int],
) -> Dict[str, Dict[str, Any]]:
    """
    提取 zj.html 的 6 个行测题库面板：
    - #panel-quant -> data/xingce/quant.json
    - #panel-verbal -> data/xingce/verbal.json
    - #panel-logic -> data/xingce/logic.json
    - #panel-data -> data/xingce/data_analysis.json
    - #panel-guokao -> data/xingce/guokao_2027.json
    - #panel-shizheng -> data/xingce/shizheng_33.json
    """
    results: Dict[str, Dict[str, Any]] = {}

    # 1. quant / verbal / logic 三个结构完全一致的面板
    simple_panels = [
        ("panel-quant", "quant", "zj_quant", "浙江行测 · 数量关系真题精选", "数量关系", "浙江", "real"),
        ("panel-verbal", "verbal", "zj_verbal", "浙江行测 · 言语理解与表达真题精选", "言语理解与表达", "浙江", "real"),
        ("panel-logic", "logic", "zj_logic", "浙江行测 · 判断推理真题精选", "判断推理", "浙江", "real"),
    ]

    for panel_id, file_stem, paper_id, paper_name, mod_name, region, paper_type in simple_panels:
        panel = soup.find(id=panel_id)
        cards = panel.find_all("article", attrs={"data-qid": True})
        questions: List[Dict[str, Any]] = []
        for idx, card in enumerate(cards, 1):
            qid = card["data-qid"].strip()
            title_el = card.find(class_="q-title")
            title_text = title_el.get_text(strip=True) if title_el else ""
            pill_el = card.find(class_="q-chap-pill")
            pill_text = pill_el.get_text(strip=True) if pill_el else ""

            stem_text, stem_imgs = extract_element_text_and_images(
                card.find(class_="q-stem"), file_stem, f"{qid}_stem", img_counter
            )
            options = parse_options_from_card(card, file_stem, qid, img_counter)
            analysis_text, analysis_imgs = extract_element_text_and_images(
                card.find(class_="q-analysis"), file_stem, f"{qid}_ans", img_counter
            )

            raw_tags = parse_tags(card)
            sub_mod, extra_tags = map_xingce_sub_module(mod_name, pill_text, raw_tags, tax_lookup, stem_text)
            for et in extra_tags:
                if et not in raw_tags:
                    raw_tags.append(et)

            raw_diff = (card.get("data-diff") or "").strip().upper()
            difficulty = DIFF_REVERSE_MAP.get(raw_diff) if raw_diff in DIFF_REVERSE_MAP else None
            has_tip = card.get("data-hastip") == "1" or bool(card.find(class_="exam-tip-box"))
            year = parse_year_from_attrs_or_title(card, title_text)
            serial = parse_serial_from_title(title_text, idx)
            answer = (card.get("data-answer") or "").strip().upper()

            q_obj: Dict[str, Any] = {
                "id": qid,
                "serialNumber": serial,
                "paperId": paper_id,
                "domain": "xingce",
                "module": mod_name,
                "subModule": sub_mod,
                "tags": raw_tags,
                "paperType": paper_type,
                "teacherId": None,
                "region": region,
                "year": year,
                "difficulty": difficulty,
                "hasTip": has_tip,
                "type_label": "单选题",
                "is_multi": False,
                "stem": stem_text,
                "stemImages": stem_imgs,
                "options": options,
                "answer": answer,
                "analysis": analysis_text,
                "analysisImages": analysis_imgs,
            }
            questions.append(q_obj)

        results[file_stem] = {
            "id": paper_id,
            "name": paper_name,
            "domain": "xingce",
            "module": mod_name,
            "paperType": paper_type,
            "teacherId": None,
            "region": region,
            "year": 2026,
            "total": len(questions),
            "dataFile": f"data/xingce/{file_stem}.json",
            "questions": questions,
        }

    # 2. #panel-data (保留一拖五材料关联到 material)
    p_data = soup.find(id="panel-data")
    data_questions: List[Dict[str, Any]] = []
    passages = p_data.find_all("section", class_="da-passage")
    q_idx = 0
    for passage in passages:
        passage_id = passage.get("id", "")
        mat_card = passage.find(class_="da-material-card")
        mat_stem = mat_card.find(class_="q-stem") if mat_card else None
        mat_text, mat_imgs = extract_element_text_and_images(
            mat_stem, "data", f"{passage_id}_mat", img_counter
        )
        material_obj: Optional[Dict[str, Any]] = None
        if mat_text or mat_imgs:
            material_obj = {
                "passageId": passage_id,
                "text": mat_text,
                "images": mat_imgs,
            }

        for card in passage.find_all("article", attrs={"data-qid": True}):
            q_idx += 1
            qid = card["data-qid"].strip()
            title_el = card.find(class_="q-title")
            title_text = title_el.get_text(strip=True) if title_el else ""
            pill_el = card.find(class_="q-chap-pill")
            pill_text = pill_el.get_text(strip=True) if pill_el else (card.get("data-topic") or "")

            stem_text, stem_imgs = extract_element_text_and_images(
                card.find(class_="q-stem"), "data", f"{qid}_stem", img_counter
            )
            options = parse_options_from_card(card, "data", qid, img_counter)
            analysis_text, analysis_imgs = extract_element_text_and_images(
                card.find(class_="q-analysis"), "data", f"{qid}_ans", img_counter
            )
            raw_tags = parse_tags(card)
            sub_mod, extra_tags = map_xingce_sub_module("资料分析", pill_text, raw_tags, tax_lookup, stem_text)
            for et in extra_tags:
                if et not in raw_tags:
                    raw_tags.append(et)

            raw_diff = (card.get("data-diff") or "").strip().upper()
            difficulty = DIFF_REVERSE_MAP.get(raw_diff) if raw_diff in DIFF_REVERSE_MAP else None
            has_tip = card.get("data-hastip") == "1" or bool(card.find(class_="exam-tip-box"))
            year = parse_year_from_attrs_or_title(card, title_text)
            serial = parse_serial_from_title(title_text, q_idx)
            answer = (card.get("data-answer") or "").strip().upper()

            q_obj = {
                "id": qid,
                "serialNumber": serial,
                "paperId": "zj_data_analysis",
                "domain": "xingce",
                "module": "资料分析",
                "subModule": sub_mod,
                "tags": raw_tags,
                "paperType": "real",
                "teacherId": None,
                "region": "浙江",
                "year": year,
                "difficulty": difficulty,
                "hasTip": has_tip,
                "type_label": "单选题",
                "is_multi": False,
                "stem": stem_text,
                "stemImages": stem_imgs,
                "options": options,
                "answer": answer,
                "analysis": analysis_text,
                "analysisImages": analysis_imgs,
            }
            if material_obj:
                q_obj["material"] = material_obj
            data_questions.append(q_obj)

    results["data_analysis"] = {
        "id": "zj_data_analysis",
        "name": "浙江行测 · 资料分析真题精选",
        "domain": "xingce",
        "module": "资料分析",
        "paperType": "real",
        "teacherId": None,
        "region": "浙江",
        "year": 2026,
        "total": len(data_questions),
        "dataFile": "data/xingce/data_analysis.json",
        "questions": data_questions,
    }

    # 3. #panel-guokao (2027 国考行政执法 110 题)
    p_gk = soup.find(id="panel-guokao")
    gk_cards = p_gk.find_all("article", attrs={"data-qid": True})
    gk_questions: List[Dict[str, Any]] = []
    mod_aliases = tax_lookup["module_aliases"]["xingce"]

    for idx, card in enumerate(gk_cards, 1):
        qid = card["data-qid"].strip()
        title_el = card.find(class_="q-title")
        title_text = title_el.get_text(strip=True) if title_el else ""
        pill_el = card.find(class_="q-chap-pill")
        pill_text = pill_el.get_text(strip=True) if pill_el else (card.get("data-module") or "")

        mod_name = mod_aliases.get(pill_text) or mod_aliases.get(card.get("data-module") or "", "常识判断")
        stem_text, stem_imgs = extract_element_text_and_images(
            card.find(class_="q-stem"), "guokao", f"{qid}_stem", img_counter
        )
        options = parse_options_from_card(card, "guokao", qid, img_counter)
        analysis_text, analysis_imgs = extract_element_text_and_images(
            card.find(class_="q-analysis"), "guokao", f"{qid}_ans", img_counter
        )
        raw_tags = parse_tags(card, ["2027国考行政执法"])
        sub_mod, extra_tags = map_xingce_sub_module(mod_name, pill_text, raw_tags, tax_lookup, stem_text)
        for et in extra_tags:
            if et not in raw_tags:
                raw_tags.append(et)

        raw_diff = (card.get("data-diff") or "").strip().upper()
        difficulty = DIFF_REVERSE_MAP.get(raw_diff) if raw_diff in DIFF_REVERSE_MAP else None
        has_tip = card.get("data-hastip") == "1" or bool(card.find(class_="exam-tip-box"))
        year = parse_year_from_attrs_or_title(card, title_text, 2027)
        serial = parse_serial_from_title(title_text, idx)
        answer = (card.get("data-answer") or "").strip().upper()

        gk_questions.append({
            "id": qid,
            "serialNumber": serial,
            "paperId": "guokao_2027",
            "domain": "xingce",
            "module": mod_name,
            "subModule": sub_mod,
            "tags": raw_tags,
            "paperType": "real",
            "teacherId": None,
            "region": "国考",
            "year": year,
            "difficulty": difficulty,
            "hasTip": has_tip,
            "type_label": "单选题",
            "is_multi": False,
            "stem": stem_text,
            "stemImages": stem_imgs,
            "options": options,
            "answer": answer,
            "analysis": analysis_text,
            "analysisImages": analysis_imgs,
        })

    results["guokao_2027"] = {
        "id": "guokao_2027",
        "name": "2027 国考行政执法行测真题（110题）",
        "domain": "xingce",
        "module": "综合",
        "paperType": "real",
        "teacherId": None,
        "region": "国考",
        "year": 2027,
        "total": len(gk_questions),
        "dataFile": "data/xingce/guokao_2027.json",
        "questions": gk_questions,
    }

    # 4. #panel-shizheng (33 道时政押题选择题)
    p_sz = soup.find(id="panel-shizheng")
    sz_cards = p_sz.find_all("article", attrs={"data-szid": True})
    sz_questions: List[Dict[str, Any]] = []

    for idx, card in enumerate(sz_cards, 1):
        szid = card["data-szid"].strip()
        title_el = card.find(class_="q-title")
        title_text = title_el.get_text(strip=True) if title_el else ""
        topic_id = card.get("data-topic") or ""
        parent_topic = card.find_parent("section", class_="sz-topic")
        topic_title = ""
        if parent_topic:
            h2 = parent_topic.find("h2")
            if h2:
                topic_title = h2.get_text(strip=True)

        stem_text, stem_imgs = extract_element_text_and_images(
            card.find(class_="q-stem"), "shizheng", f"{szid}_stem", img_counter
        )
        options = parse_options_from_card(card, "shizheng", szid, img_counter)
        analysis_text, analysis_imgs = extract_element_text_and_images(
            card.find(class_="q-analysis"), "shizheng", f"{szid}_ans", img_counter
        )
        raw_tags = parse_tags(card, [topic_title] if topic_title else None)
        serial = parse_serial_from_title(title_text, idx)
        answer = (card.get("data-answer") or "").strip().upper()
        has_tip = bool(card.find(class_="exam-tip-box"))

        sz_questions.append({
            "id": szid,
            "serialNumber": serial,
            "paperId": "shizheng_33",
            "domain": "xingce",
            "module": "政治理论",
            "subModule": "",
            "tags": raw_tags,
            "paperType": "mock",
            "teacherId": None,
            "region": "全国",
            "year": 2027,
            "difficulty": None,
            "hasTip": has_tip,
            "type_label": "单选题",
            "is_multi": False,
            "stem": stem_text,
            "stemImages": stem_imgs,
            "options": options,
            "answer": answer,
            "analysis": analysis_text,
            "analysisImages": analysis_imgs,
        })

    results["shizheng_33"] = {
        "id": "shizheng_33",
        "name": "2026–2027 时政核心专题配套押题（33题）",
        "domain": "xingce",
        "module": "政治理论",
        "paperType": "mock",
        "teacherId": None,
        "region": "全国",
        "year": 2027,
        "total": len(sz_questions),
        "dataFile": "data/xingce/shizheng_33.json",
        "questions": sz_questions,
    }

    return results


def extract_knowledge_points(soup: BeautifulSoup) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """
    提取：
    - data/knowledge/changshi_points.json: #panel-politics (39 条常识卡) + #panel-shizheng (11 个专题导学卡)
    - data/knowledge/police_points.json: 预留空骨架
    """
    # 1. #panel-politics (39 条常识卡)
    p_pol = soup.find(id="panel-politics")
    avoid_box = p_pol.find("section", class_="avoid-box")
    avoid_notice = clean_html_to_text(str(avoid_box)) if avoid_box else ""

    changshi_cards: List[Dict[str, Any]] = []
    for mod_sec in p_pol.find_all("section", class_="kb-module"):
        mod_id = mod_sec.get("id", "")
        h2 = mod_sec.find("h2")
        mod_title = h2.get_text(strip=True) if h2 else mod_id
        for card in mod_sec.find_all("article", class_="kb-card"):
            kbid = card.get("data-kbid") or card.get("id", "")
            priority = card.get("data-priority", "")
            badge_el = card.find(class_="prio-badge")
            badge_text = badge_el.get_text(strip=True) if badge_el else ""
            title_el = card.find(class_="kb-title")
            title = title_el.get_text(strip=True) if title_el else ""
            core_el = card.find(class_="kb-core")
            core_text = clean_html_to_text(str(core_el)) if core_el else ""

            subblocks: List[Dict[str, str]] = []
            for sb in card.find_all(class_="kb-subblock"):
                tag_el = sb.find(class_="kb-subtag")
                tag_label = tag_el.get_text(strip=True) if tag_el else ""
                sb_clone = BeautifulSoup(str(sb), "lxml")
                for st in sb_clone.find_all(class_="kb-subtag"):
                    st.decompose()
                subblocks.append({
                    "label": tag_label,
                    "content": clean_html_to_text(str(sb_clone)),
                })

            changshi_cards.append({
                "id": kbid,
                "domain": "xingce",
                "module": "政治理论" if mod_id == "kb-mod-1" else "常识判断",
                "topicId": mod_id,
                "topicTitle": mod_title,
                "priority": priority,
                "badge": badge_text,
                "title": title,
                "core": core_text,
                "sections": subblocks,
            })

    # 2. #panel-shizheng (11 个专题导学卡)
    p_sz = soup.find(id="panel-shizheng")
    shizheng_guides: List[Dict[str, Any]] = []
    for topic_sec in p_sz.find_all("section", class_="sz-topic"):
        topic_id = topic_sec.get("id", "")
        h2 = topic_sec.find("h2")
        topic_title = h2.get_text(strip=True) if h2 else topic_id
        guide = topic_sec.find("article", class_="sz-guide-card")
        if not guide:
            continue
        guide_id = guide.get("data-guideid") or guide.get("id", topic_id)
        badge_el = guide.find(class_="prio-badge")
        badge_text = badge_el.get_text(strip=True) if badge_el else ""
        title_el = guide.find(class_="kb-title")
        title = title_el.get_text(strip=True) if title_el else topic_title
        core_el = guide.find(class_="kb-core")
        core_text = clean_html_to_text(str(core_el)) if core_el else ""

        subblocks = []
        for sb in guide.find_all(class_="kb-subblock"):
            tag_el = sb.find(class_="kb-subtag")
            tag_label = tag_el.get_text(strip=True) if tag_el else ""
            sb_clone = BeautifulSoup(str(sb), "lxml")
            for st in sb_clone.find_all(class_="kb-subtag"):
                st.decompose()
            subblocks.append({
                "label": tag_label,
                "content": clean_html_to_text(str(sb_clone)),
            })

        related_qids = [
            c["data-szid"].strip()
            for c in topic_sec.find_all("article", attrs={"data-szid": True})
        ]

        shizheng_guides.append({
            "id": f"guide_{guide_id}",
            "domain": "xingce",
            "module": "政治理论",
            "topicId": topic_id,
            "topicTitle": topic_title,
            "badge": badge_text,
            "title": title,
            "core": core_text,
            "sections": subblocks,
            "relatedQuestionIds": related_qids,
        })

    changshi_data = {
        "id": "changshi_points",
        "name": "政治理论与常识判断核心考点知识库",
        "domain": "xingce",
        "avoidNotice": avoid_notice,
        "totalChangshiCards": len(changshi_cards),
        "totalShizhengGuides": len(shizheng_guides),
        "changshiCards": changshi_cards,
        "shizhengGuides": shizheng_guides,
    }

    police_skeleton = {
        "id": "police_points",
        "name": "公安专业科目核心考点知识库",
        "domain": "police",
        "modules": [
            "职业素养",
            "公安基础知识",
            "法律基础知识",
            "业务能力与警务技能",
        ],
        "total": 0,
        "points": [],
    }

    return changshi_data, police_skeleton


def map_shenlun_module(pill_text: str, title_text: str, serial: int) -> str:
    combined = f"{pill_text} {title_text}"
    if any(k in combined for k in ("大作文", "议论文", "文章写作", "申发论述", "作文")):
        return "大作文"
    if any(k in combined for k in ("短评", "评论", "词句理解", "综合分析", "应用文")):
        return "短评与理解"
    if any(k in combined for k in ("归纳概括", "概括", "单一题")):
        return "小题概括"
    if serial == 1:
        return "小题概括"
    if serial == 2:
        return "短评与理解"
    return "大作文"


def extract_shenlun_data(soup: BeautifulSoup) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """
    提取 #panel-shenlun：
    - data/shenlun/papers_zj.json (5 套真题：2026/2025/2024/2023/2021)
    - data/shenlun/topics_sop.json (SOP、12 条案例、14 条金句)
    """
    p_sl = soup.find(id="panel-shenlun")

    # 1. 5 套真题
    paper_years = ["2026", "2025", "2024", "2023", "2021"]
    papers_list: List[Dict[str, Any]] = []
    for yr in paper_years:
        sec = p_sl.find("section", id=f"sl-{yr}")
        if not sec:
            continue
        h2 = sec.find("h2")
        paper_title = h2.get_text(strip=True) if h2 else f"{yr}年浙江省考《申论》（C卷）"

        # 提取给定材料
        mat_details = sec.find("details", class_="sl-mat-details")
        materials_text = ""
        if mat_details:
            mat_body = mat_details.find(class_="sl-mat-body") or mat_details
            materials_text = clean_html_to_text(str(mat_body))

        # 提取各道题
        sl_questions: List[Dict[str, Any]] = []
        q_articles = [
            a for a in sec.find_all("article", class_="sl-card")
            if a.get("id", "").startswith("q-sl-")
        ]
        for idx, qa in enumerate(q_articles, 1):
            qid = qa.get("id", f"q-sl-{yr}-{idx}")
            title_el = qa.find(class_="q-title")
            q_title = title_el.get_text(strip=True) if title_el else ""
            pill_el = qa.find(class_="q-chap-pill")
            pill_text = pill_el.get_text(strip=True) if pill_el else ""
            tags = parse_tags(qa, [pill_text] if pill_text else None)
            stem_el = qa.find(class_="q-stem")
            stem_text = clean_html_to_text(str(stem_el)) if stem_el else ""
            ans_el = qa.find(class_="q-analysis")
            ans_text = clean_html_to_text(str(ans_el)) if ans_el else ""
            mod_name = map_shenlun_module(pill_text, q_title, idx)

            sl_questions.append({
                "id": qid,
                "serialNumber": idx,
                "paperId": f"shenlun_zj_{yr}",
                "domain": "shenlun",
                "module": mod_name,
                "subModule": "",
                "tags": tags,
                "paperType": "real",
                "teacherId": None,
                "region": "浙江",
                "year": int(yr),
                "difficulty": None,
                "hasTip": bool(qa.find(class_="exam-tip-box")),
                "type_label": mod_name,
                "is_multi": False,
                "stem": stem_text,
                "stemImages": [],
                "options": [],
                "answer": "",
                "analysis": ans_text,
                "analysisImages": [],
            })

        papers_list.append({
            "id": f"shenlun_zj_{yr}",
            "name": paper_title,
            "domain": "shenlun",
            "region": "浙江",
            "year": int(yr),
            "paperType": "real",
            "material": materials_text,
            "total": len(sl_questions),
            "questions": sl_questions,
        })

    papers_zj_data = {
        "id": "shenlun_papers_zj",
        "name": "浙江省考申论（C卷·行政执法类）历年真题集",
        "domain": "shenlun",
        "region": "浙江",
        "totalPapers": len(papers_list),
        "totalQuestions": sum(p["total"] for p in papers_list),
        "papers": papers_list,
    }

    # 2. SOP、12 条案例、14 条金句
    sop_section_ids = [
        ("sl-patterns", "命题规律"),
        ("sl-forecast", "热点预测"),
        ("sl-q1-sop", "小题概括"),
        ("sl-short-review", "短评与理解"),
        ("sl-essay-sop", "大作文"),
        ("sl-frameworks", "速成框架"),
    ]
    sop_guides: List[Dict[str, Any]] = []
    for sid, category in sop_section_ids:
        sec = p_sl.find("section", id=sid)
        if not sec:
            continue
        h2 = sec.find("h2")
        title = h2.get_text(strip=True) if h2 else sid
        cards_content = [
            clean_html_to_text(str(art))
            for art in sec.find_all("article", class_="sl-card")
        ]
        sop_guides.append({
            "id": sid,
            "category": category,
            "title": title,
            "blocks": cards_content,
        })

    cases_sec = p_sl.find("section", id="sl-cases")
    cases_list: List[Dict[str, Any]] = []
    if cases_sec:
        for idx, card in enumerate(cases_sec.find_all("article", class_="sl-case-card"), 1):
            cid = card.get("data-slcheck") or card.get("id") or f"case-{idx:02d}"
            cat = card.get("data-slcat", "")
            title_el = card.find(class_="kb-title")
            body_el = card.find(class_="sl-case-body")
            usage_el = card.find(class_="sl-case-usage")
            cases_list.append({
                "id": cid,
                "category": cat,
                "title": title_el.get_text(strip=True) if title_el else "",
                "body": clean_html_to_text(str(body_el)) if body_el else "",
                "usage": clean_html_to_text(str(usage_el)) if usage_el else "",
            })

    quotes_sec = p_sl.find("section", id="sl-quotes")
    quotes_list: List[Dict[str, Any]] = []
    if quotes_sec:
        for idx, card in enumerate(quotes_sec.find_all("article", class_="sl-quote-card"), 1):
            cat = card.get("data-slcat", "")
            src_el = card.find(class_="sl-quote-src")
            txt_el = card.find(class_="sl-quote-text")
            use_el = card.find(class_="sl-quote-use")
            quotes_list.append({
                "id": f"quote-{idx:02d}",
                "category": cat,
                "source": src_el.get_text(strip=True) if src_el else "",
                "text": txt_el.get_text(strip=True) if txt_el else "",
                "usage": clean_html_to_text(str(use_el)) if use_el else "",
            })

    topics_sop_data = {
        "id": "shenlun_topics_sop",
        "name": "浙江申论（C卷）答题 SOP、高分案例与金句库",
        "domain": "shenlun",
        "totalSops": len(sop_guides),
        "totalCases": len(cases_list),
        "totalQuotes": len(quotes_list),
        "sops": sop_guides,
        "cases": cases_list,
        "quotes": quotes_list,
    }

    return papers_zj_data, topics_sop_data


def classify_police_module(paper_id: str, q: Dict[str, Any], analysis_text: str) -> str:
    """
    将公安题目精准归类到 4 大标准一级 module：
    - 职业素养
    - 公安基础知识
    - 法律基础知识
    - 业务能力与警务技能
    """
    # 1. 时政专题 70 题 -> 职业素养
    if paper_id == "paper_31":
        return "职业素养"

    # 2. 情境题（带 materialName 或 type_label 含情境） -> 业务能力与警务技能
    type_label = q.get("type_label", "")
    if q.get("materialName") or "情境" in type_label:
        return "业务能力与警务技能"

    # 提取“本题考查...”片段优先判定
    stem = q.get("stem") or q.get("name") or ""
    km = re.search(r"本题考查([^。；\n]{2,40})", analysis_text)
    focus = km.group(1) if km else ""
    combined = f"{focus} {stem[:120]}"

    # 3. 职业素养（时政、党史、职业道德、核心价值观、纪律/内务/宣誓/礼仪/法治理念）
    if any(k in focus for k in (
        "时政", "职业道德", "核心价值", "职业素养", "政治素质", "纪律", "内务",
        "习近平", "全会", "党史", "党纪", "总体国家安全观", "宣誓", "社会主义法治理念",
        "从优待警", "警务礼仪", "宗旨意识", "廉洁", "忠诚", "政治建设", "重要讲话",
        "重大倡议", "规划纲要", "政府工作报告", "中央政法", "全国公安"
    )):
        return "职业素养"

    # 4. 法律基础知识（法学理论及各部门法）
    if any(k in combined for k in (
        "法学", "法的作用", "法的效力", "法律关系", "法律责任", "宪法", "刑法",
        "刑事诉讼", "犯罪", "正当防卫", "紧急避险", "共同犯罪", "量刑", "追诉",
        "治安管理处罚法", "行政处罚", "行政许可", "行政强制", "行政复议", "行政诉讼",
        "国家赔偿", "民法典", "道路交通安全法", "反电信网络诈骗", "政务处分法",
        "立法法", "保密法", "保守国家秘密", "网络安全法", "数据安全法", "反恐怖主义法",
        "禁毒法", "枪支管理", "集会游行", "出境入境", "涉案财物", "强制措施",
        "刑事拘留", "取保候审", "监视居住", "逮捕", "讯问", "询问", "搜查", "扣押",
        "听证", "执法办案程序", "办理行政案件", "办理刑事案件", "法律条文", "法规定"
    )):
        return "法律基础知识"

    # 5. 业务能力与警务技能（警务实务、群众工作、接处警、现场处置、巡逻、研判、图表、实战）
    if any(k in combined for k in (
        "群众工作", "接处警", "现场处置", "盘查", "巡逻", "社区警务", "应急处突",
        "警情", "舆情", "信息研判", "情报", "侦查", "勘查", "交通管理", "交通事故",
        "警械", "武器使用", "徒手防卫", "实战", "演练", "调解", "化解矛盾",
        "业务能力", "警务技能", "数据统计", "图表", "研判", "防控", "排查", "劝阻",
        "反诈宣传", "缉枪治爆"
    )) or q.get("tableData") or q.get("pictureUrl") or q.get("local_picture_path"):
        return "业务能力与警务技能"

    # 6. 公安基础知识（性质、宗旨、职能、历史沿革、队伍建设、督察、警衔、监督、政策方针）
    if any(k in combined for k in (
        "公安机关", "公安工作", "公安队伍", "人民警察", "历史沿革", "警衔",
        "督察", "执法监督", "录用", "辞退", "退休", "警务运行", "公安改革",
        "综合治理", "根本原则", "根本路线", "基本方针", "基本政策", "公安专业工作",
        "警察法"
    )):
        return "公安基础知识"

    # 兜底：若题干含《...法》或法条，归法律基础知识，否则归公安基础知识
    if re.search(r"《[^》]+法》", stem + analysis_text):
        return "法律基础知识"
    return "公安基础知识"


def merge_analysis(q: Dict[str, Any]) -> str:
    """
    统一合并 answerExplanation / official_analysis / video_transcript：
    - 清理 Word MsoNormal 冗余样式
    - 若存在名师逐字稿则直接合并入 analysis，不保留重复的 cleanExplanation 和单独 video_transcript
    """
    raw_exp = q.get("answerExplanation") or ""
    raw_off = q.get("official_analysis") or ""
    raw_trans = (q.get("video_transcript") or "").strip()

    exp_text = clean_html_to_text(raw_exp)
    off_text = clean_html_to_text(raw_off)

    # 选择较完整的基础解析
    base = exp_text if len(exp_text) >= len(off_text) else off_text

    if raw_trans:
        # 如果 base 仅是占位符提示（如“详见名师板书...”或“【参考答案】C”），直接用逐字稿
        if (
            not base
            or "详见名师板书" in base
            or re.fullmatch(r"【参考答案】\s*[A-Z]+", base.strip())
        ):
            return raw_trans
        if raw_trans in base:
            return base
        return f"{base}\n\n{raw_trans}"

    return base


def extract_papers_data_js() -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    拆分 js/papers-data.js 的 11 套试卷：
    - 6 套公安卷 -> data/police/<paperId>.json
    - 5 套小黑政治理论卷 -> data/teachers/xiaohei/<paperId>.json
    """
    with open(PAPERS_JS_PATH, "r", encoding="utf-8") as f:
        text = f.read()

    m = re.search(r"DEFAULT_PAPERS\s*=\s*", text)
    if not m:
        raise RuntimeError("Could not find DEFAULT_PAPERS in js/papers-data.js")
    papers_dict, _ = json.JSONDecoder().raw_decode(text[m.end():].strip())

    # 公安卷元数据配置
    police_meta = {
        "paper_29": {"paperType": "mock", "region": "全国", "year": 2027},
        "paper_30": {"paperType": "mock", "region": "全国", "year": 2027},
        "paper_32": {"paperType": "mock", "region": "全国", "year": 2027},
        "paper_31": {"paperType": "mock", "region": "全国", "year": 2027},
        "paper_zj2026": {"paperType": "real", "region": "浙江", "year": 2026},
        "paper_zj2025": {"paperType": "real", "region": "浙江", "year": 2025},
    }

    xiaohei_ids = {
        "paper_gsk100",
        "paper_qs100",
        "paper_sww100",
        "paper_xsx100",
        "paper_swwzx100",
    }

    police_papers: List[Dict[str, Any]] = []
    xiaohei_papers: List[Dict[str, Any]] = []

    for pid, paper in papers_dict.items():
        is_xiaohei = pid in xiaohei_ids
        p_name = paper.get("name", pid)
        raw_qs = paper.get("questions", [])
        norm_qs: List[Dict[str, Any]] = []

        for idx, q in enumerate(raw_qs, 1):
            serial = int(q.get("serialNumber") or idx)
            # 确定性 ID：${paperId}_${serialNumber}
            qid = f"{pid}_{serial}"

            # 题干图片去重合并
            stem_imgs: List[str] = []
            for img_field in ("local_picture_path", "pictureUrl"):
                val = (q.get(img_field) or "").strip()
                if val and val not in stem_imgs:
                    stem_imgs.append(val)

            # 解析图片
            ans_imgs: List[str] = []
            ans_url = (q.get("answerUrl") or "").strip()
            if ans_url:
                ans_imgs.append(ans_url)

            # 材料（情境题）
            mat_text = clean_html_to_text(q.get("materialName") or "")
            mat_imgs: List[str] = []
            if q.get("materialImgUrl"):
                v = str(q["materialImgUrl"]).strip()
                if v and v not in mat_imgs:
                    mat_imgs.append(v)
            if isinstance(q.get("materialImgUrls"), list):
                for v in q["materialImgUrls"]:
                    vs = str(v).strip()
                    if vs and vs not in mat_imgs:
                        mat_imgs.append(vs)

            # 选项标准化
            opts: List[Dict[str, Any]] = []
            for o in q.get("options", []):
                opts.append({
                    "key": str(o.get("option") or o.get("key") or "").strip(),
                    "text": clean_html_to_text(str(o.get("content") or o.get("text") or "")),
                })

            # 答案与解析
            answer = (q.get("correctOptions") or q.get("official_answer") or "").strip().upper()
            analysis = merge_analysis(q)

            # 题干（优先使用不含前缀的 stem，若无则用 name）
            raw_stem = q.get("stem") or q.get("name") or ""
            stem_text = clean_html_to_text(raw_stem)

            type_label = q.get("type_label") or ("多选题" if q.get("is_multi") else "单选题")
            is_multi = bool(q.get("is_multi")) or (len(answer) > 1)

            if is_xiaohei:
                domain = "xingce"
                module = "政治理论"
                paper_type = "teacher"
                teacher_id = "teacher_xiaohei"
                region = "全国"
                year = 2027
                tags: List[str] = []
                src = (q.get("source") or "").strip()
                if src:
                    tags.append(src)
                    ym = re.search(r"(20\d{2})", src)
                    if ym:
                        year = int(ym.group(1))
                if q.get("group"):
                    tags.append(f"第{q['group']}组")
                has_tip = bool(q.get("video_transcript"))
            else:
                meta = police_meta[pid]
                domain = "police"
                module = classify_police_module(pid, q, analysis)
                paper_type = meta["paperType"]
                teacher_id = None
                region = meta["region"]
                year = meta["year"]
                tags = []
                km = re.search(r"本题考查([^。，；\n]{2,20})", analysis)
                if km:
                    tags.append(km.group(1).strip())
                has_tip = False

            q_obj: Dict[str, Any] = {
                "id": qid,
                "serialNumber": serial,
                "paperId": pid,
                "domain": domain,
                "module": module,
                "subModule": "",
                "tags": tags,
                "paperType": paper_type,
                "teacherId": teacher_id,
                "region": region,
                "year": year,
                "difficulty": None,
                "hasTip": has_tip,
                "type_label": type_label,
                "is_multi": is_multi,
                "stem": stem_text,
                "stemImages": stem_imgs,
                "options": opts,
                "answer": answer,
                "analysis": analysis,
                "analysisImages": ans_imgs,
            }

            if q.get("tableData"):
                q_obj["tableData"] = q["tableData"]

            if mat_text or mat_imgs:
                q_obj["material"] = {
                    "text": mat_text,
                    "images": mat_imgs,
                }

            ij = q.get("item_judgments")
            if isinstance(ij, dict) and len(ij) > 0:
                q_obj["itemJudgments"] = ij

            norm_qs.append(q_obj)

        if is_xiaohei:
            xiaohei_papers.append({
                "id": pid,
                "name": p_name,
                "domain": "xingce",
                "module": "政治理论",
                "paperType": "teacher",
                "teacherId": "teacher_xiaohei",
                "region": "全国",
                "year": 2027,
                "total": len(norm_qs),
                "dataFile": f"data/teachers/xiaohei/{pid}.json",
                "questions": norm_qs,
            })
        else:
            meta = police_meta[pid]
            police_papers.append({
                "id": pid,
                "name": p_name,
                "domain": "police",
                "module": "职业素养" if pid == "paper_31" else "综合",
                "paperType": meta["paperType"],
                "teacherId": None,
                "region": meta["region"],
                "year": meta["year"],
                "total": len(norm_qs),
                "dataFile": f"data/police/{pid}.json",
                "questions": norm_qs,
            })

    return police_papers, xiaohei_papers


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def run_validation(
    all_json_paths: List[Path],
    tax_lookup: Dict[str, Any],
    extracted_img_count: int,
) -> Dict[str, Any]:
    """
    执行全面校验并输出报告：
    1. 检查所有 JSON 语法合法
    2. 统计各 JSON 题量
    3. 检查全站题目 ID 全局唯一且无重复
    4. 检查零残留 Base64 (data:image/)、零残留 cleanAnalysis / cleanExplanation / video_transcript / MsoNormal
    5. 检查所有题目的 domain / module / subModule 符合 taxonomy.json
    6. 统计解包图片总数并验证图片文件存在
    """
    seen_ids: Dict[str, str] = {}
    dup_ids: List[Tuple[str, str, str]] = []
    base64_hits: List[str] = []
    forbidden_key_hits: List[str] = []
    msonormal_hits: List[str] = []
    taxonomy_errors: List[str] = []
    missing_images: List[str] = []
    file_stats: List[Tuple[str, int]] = []
    police_mod_dist: Dict[str, int] = {}
    diff_dist: Dict[str, int] = {}

    forbidden_keys = {"cleanAnalysis", "cleanExplanation", "video_transcript"}

    def check_obj_keys(obj: Any, rel_file: str):
        if isinstance(obj, dict):
            for k, v in obj.items():
                if k in forbidden_keys:
                    forbidden_key_hits.append(f"{rel_file}: key '{k}'")
                check_obj_keys(v, rel_file)
        elif isinstance(obj, list):
            for item in obj:
                check_obj_keys(item, rel_file)

    for jp in all_json_paths:
        rel_file = jp.relative_to(ROOT).as_posix()
        raw_text = jp.read_text(encoding="utf-8")
        # 1. JSON 语法校验
        obj = json.loads(raw_text)

        # 2. 文本级检查：Base64 与 MsoNormal
        if "data:image/" in raw_text:
            base64_hits.append(rel_file)
        if "MsoNormal" in raw_text:
            msonormal_hits.append(rel_file)

        # 3. 禁用字段检查
        check_obj_keys(obj, rel_file)

        # 4. 收集题目
        qs: List[Dict[str, Any]] = []
        if isinstance(obj, dict) and isinstance(obj.get("questions"), list):
            qs = obj["questions"]
            file_stats.append((rel_file, len(qs)))
        elif isinstance(obj, dict) and isinstance(obj.get("papers"), list):
            for p in obj["papers"]:
                qs.extend(p.get("questions", []))
            file_stats.append((rel_file, len(qs)))
        elif isinstance(obj, dict) and "changshiCards" in obj:
            file_stats.append((rel_file, len(obj["changshiCards"]) + len(obj.get("shizhengGuides", []))))
        elif isinstance(obj, dict) and "sops" in obj:
            file_stats.append((rel_file, len(obj["sops"]) + len(obj.get("cases", [])) + len(obj.get("quotes", []))))
        elif isinstance(obj, dict) and "points" in obj:
            file_stats.append((rel_file, len(obj["points"])))
        elif isinstance(obj, list):
            file_stats.append((rel_file, len(obj)))

        for q in qs:
            qid = q.get("id", "")
            if qid in seen_ids:
                dup_ids.append((qid, seen_ids[qid], rel_file))
            else:
                seen_ids[qid] = rel_file

            # 校验 taxonomy
            dom = q.get("domain")
            mod = q.get("module")
            sub = q.get("subModule", "")
            if dom not in tax_lookup["valid_domains"]:
                taxonomy_errors.append(f"{rel_file} {qid}: invalid domain {dom!r}")
            elif mod not in tax_lookup["valid_modules"][dom]:
                taxonomy_errors.append(f"{rel_file} {qid}: invalid module {mod!r} for {dom!r}")
            elif sub and sub not in tax_lookup["valid_submodules"][(dom, mod)]:
                taxonomy_errors.append(f"{rel_file} {qid}: invalid subModule {sub!r} for {dom}/{mod}")

            if dom == "police":
                police_mod_dist[mod] = police_mod_dist.get(mod, 0) + 1
            if q.get("difficulty"):
                diff_dist[q["difficulty"]] = diff_dist.get(q["difficulty"], 0) + 1

            # 检查引用的 images/xingce 图片是否存在
            img_refs: List[str] = []
            img_refs.extend(q.get("stemImages", []))
            img_refs.extend(q.get("analysisImages", []))
            if isinstance(q.get("material"), dict):
                img_refs.extend(q["material"].get("images", []))
            for o in q.get("options", []):
                oimg = o.get("image")
                if isinstance(oimg, str):
                    img_refs.append(oimg)
                elif isinstance(oimg, list):
                    img_refs.extend(oimg)

            for iref in img_refs:
                if iref.startswith("images/xingce/") and not (ROOT / iref).exists():
                    missing_images.append(f"{rel_file} {qid}: {iref}")

    # 统计磁盘上 images/xingce 下的 PNG 分布
    img_dir_counts: Dict[str, int] = {}
    disk_img_total = 0
    if IMAGES_XINGCE_DIR.exists():
        for sub in sorted(IMAGES_XINGCE_DIR.iterdir()):
            if sub.is_dir():
                cnt = len(list(sub.glob("*.png")))
                img_dir_counts[sub.name] = cnt
                disk_img_total += cnt

    report = {
        "file_stats": file_stats,
        "total_unique_question_ids": len(seen_ids),
        "duplicate_ids": dup_ids,
        "extracted_img_count": extracted_img_count,
        "disk_img_total": disk_img_total,
        "img_dir_counts": img_dir_counts,
        "missing_images": missing_images,
        "base64_hits": base64_hits,
        "forbidden_key_hits": forbidden_key_hits,
        "msonormal_hits": msonormal_hits,
        "taxonomy_errors": taxonomy_errors,
        "police_module_distribution": police_mod_dist,
        "xingce_difficulty_distribution": diff_dist,
    }
    return report


def main():
    print("Loading taxonomy.json ...")
    taxonomy = load_taxonomy()
    tax_lookup = build_taxonomy_lookup(taxonomy)

    print("Parsing zj.html ...")
    with open(ZJ_HTML_PATH, "r", encoding="utf-8") as f:
        soup = BeautifulSoup(f.read(), "lxml")

    img_counter = [0]
    all_written_jsons: List[Path] = [TAXONOMY_PATH]

    # 1. 提取 zj.html 6 个行测题库 + 191 张 Base64 图片
    print("Extracting xingce panels and Base64 images from zj.html ...")
    xingce_papers = extract_zj_xingce_panels(soup, tax_lookup, img_counter)
    for stem, paper_obj in xingce_papers.items():
        out_p = DATA_DIR / "xingce" / f"{stem}.json"
        write_json(out_p, paper_obj)
        all_written_jsons.append(out_p)

    # 2. 提取知识点与申论
    print("Extracting knowledge points and shenlun data from zj.html ...")
    changshi_data, police_skeleton = extract_knowledge_points(soup)
    p_cs = DATA_DIR / "knowledge" / "changshi_points.json"
    p_pp = DATA_DIR / "knowledge" / "police_points.json"
    write_json(p_cs, changshi_data)
    write_json(p_pp, police_skeleton)
    all_written_jsons.extend([p_cs, p_pp])

    papers_zj, topics_sop = extract_shenlun_data(soup)
    p_sl_papers = DATA_DIR / "shenlun" / "papers_zj.json"
    p_sl_sop = DATA_DIR / "shenlun" / "topics_sop.json"
    write_json(p_sl_papers, papers_zj)
    write_json(p_sl_sop, topics_sop)
    all_written_jsons.extend([p_sl_papers, p_sl_sop])

    # 3. 拆分 js/papers-data.js
    print("Splitting js/papers-data.js ...")
    police_papers, xiaohei_papers = extract_papers_data_js()
    for p in police_papers:
        out_p = DATA_DIR / "police" / f"{p['id']}.json"
        write_json(out_p, p)
        all_written_jsons.append(out_p)
    for p in xiaohei_papers:
        out_p = DATA_DIR / "teachers" / "xiaohei" / f"{p['id']}.json"
        write_json(out_p, p)
        all_written_jsons.append(out_p)

    # 4. 生成 data/teachers.json
    print("Generating data/teachers.json ...")
    teachers_data = [
        {
            "id": "teacher_xiaohei",
            "name": "政治 · 小黑",
            "domain": "xingce",
            "module": "政治理论",
            "desc": "小黑老师政治理论精讲题库，涵盖国省考历年精选、《求是》重要文章、“十五五”规划纲要与专项规划、新思想马原 5 套共 500 题，附名师逐字稿与板书讲义。",
            "paperIds": [p["id"] for p in xiaohei_papers],
        }
    ]
    p_teachers = DATA_DIR / "teachers.json"
    write_json(p_teachers, teachers_data)
    all_written_jsons.append(p_teachers)

    # 5. 生成 data/catalog.json
    print("Generating data/catalog.json ...")
    catalog_entries: List[Dict[str, Any]] = []

    def add_catalog(p: Dict[str, Any]):
        catalog_entries.append({
            "id": p["id"],
            "name": p["name"],
            "domain": p["domain"],
            "module": p["module"],
            "paperType": p["paperType"],
            "teacherId": p["teacherId"],
            "region": p["region"],
            "year": p["year"],
            "total": p["total"],
            "dataFile": p["dataFile"],
        })

    for p in police_papers:
        add_catalog(p)
    for stem in ("quant", "verbal", "logic", "data_analysis", "guokao_2027", "shizheng_33"):
        add_catalog(xingce_papers[stem])
    for p in xiaohei_papers:
        add_catalog(p)

    # 申论真题集也纳入总目录，便于统一索引
    catalog_entries.append({
        "id": papers_zj["id"],
        "name": papers_zj["name"],
        "domain": "shenlun",
        "module": "综合",
        "paperType": "real",
        "teacherId": None,
        "region": "浙江",
        "year": 2026,
        "total": papers_zj["totalQuestions"],
        "dataFile": "data/shenlun/papers_zj.json",
    })

    p_catalog = DATA_DIR / "catalog.json"
    write_json(p_catalog, catalog_entries)
    all_written_jsons.append(p_catalog)

    # 6. 运行校验并打印报告
    print("\nRunning validation checks ...")
    report = run_validation(all_written_jsons, tax_lookup, img_counter[0])

    print("\n" + "=" * 68)
    print("【阶段一数据迁移校验报告】")
    print("=" * 68)
    print("\n1. 各 JSON 文件题量/条目统计：")
    for rel, cnt in report["file_stats"]:
        print(f"   - {rel:<42} : {cnt}")

    print(f"\n2. 静态化图片解包统计：")
    print(f"   - 提取 Base64 图片数 : {report['extracted_img_count']}")
    print(f"   - 磁盘 PNG 文件总数  : {report['disk_img_total']}")
    print(f"   - 分目录分布         : {report['img_dir_counts']}")

    print(f"\n3. 公安 4 大模块分布：{report['police_module_distribution']}")
    print(f"4. 行测难度反转后分布：{report['xingce_difficulty_distribution']}")

    print("\n5. 严格质量门禁检查：")
    print(f"   - 题目唯一 ID 总数          : {report['total_unique_question_ids']}")
    print(f"   - 重复 ID 数量              : {len(report['duplicate_ids'])}")
    print(f"   - 缺失图片引用数量          : {len(report['missing_images'])}")
    print(f"   - 残留 Base64 字符串文件数  : {len(report['base64_hits'])}")
    print(f"   - 残留冗余字段命中数        : {len(report['forbidden_key_hits'])}")
    print(f"   - 残留 Word MsoNormal 文件数: {len(report['msonormal_hits'])}")
    print(f"   - Taxonomy 分类越界数       : {len(report['taxonomy_errors'])}")

    has_error = any([
        report["duplicate_ids"],
        report["missing_images"],
        report["base64_hits"],
        report["forbidden_key_hits"],
        report["msonormal_hits"],
        report["taxonomy_errors"],
    ])
    if has_error:
        print("\n[FAIL] 发现以下异常：")
        for k in ("duplicate_ids", "missing_images", "base64_hits", "forbidden_key_hits", "msonormal_hits", "taxonomy_errors"):
            if report[k]:
                print(f"  {k}: {report[k][:10]}")
        raise SystemExit(1)
    else:
        print("\n[PASS] 所有校验项全部通过！")


if __name__ == "__main__":
    main()
