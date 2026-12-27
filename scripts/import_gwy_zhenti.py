#!/usr/bin/env python3
"""
Import 2016-2026 national & provincial real exam papers (all 36 regions, 行测 & 申论,
excluding 选调生 and 资料缺失 placeholders) from local checkout of ProfessorZhi/gwy-zhenti
into standardized JSON shards:
  - 行测: deduplicated per (region, year) pool files under data/xingce/zhenti/<region>_<year>.json
    containing { questionsById, materialsById, paperDefs }, so shared questions across
    A/B/C classes or 副省级/地市级/行政执法 are stored ONCE with a single deterministic ID.
  - 申论: per-paper JSON files under data/shenlun/zhenti/<paper_id>.json.

Strictly preserves ALL existing curated papers & pools:
  - 2027 国考/浙江真题 (gk_2027.json, zj_2027.json)
  - 2017-2026 国考/浙江/福建行测池（含手工精编的数量关系常规解+考场更优解与 KaTeX 公式）
  - 2022-2026 浙江行测 C卷、2023-2026 浙江申论 C卷精编
  - 2017-2026 国考/浙江/福建申论单卷
Converts relative image paths (图片/...) to jsDelivr CDN URLs to keep zero local image bloat.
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

REGION_NORMALIZE = {
    "公安招警和公检法": "公安联考",
}

REGION_SLUG = {
    "国考": "gk",
    "北京": "bj",
    "天津": "tj",
    "河北": "he",
    "山西": "sx",
    "内蒙古": "nm",
    "辽宁": "ln",
    "吉林": "jl",
    "黑龙江": "hlj",
    "上海": "sh",
    "江苏": "js",
    "浙江": "zj",
    "安徽": "ah",
    "福建": "fj",
    "江西": "jx",
    "山东": "sd",
    "河南": "ha",
    "湖北": "hb",
    "湖南": "hn",
    "广东": "gd",
    "广西": "gx",
    "海南": "hi",
    "重庆": "cq",
    "四川": "sc",
    "贵州": "gz",
    "云南": "yn",
    "西藏": "xz",
    "陕西": "sn",
    "甘肃": "gs",
    "青海": "qh",
    "宁夏": "nx",
    "新疆": "xj",
    "新疆兵团": "xjbt",
    "深圳": "sz",
    "广州": "gzshi",
    "公安联考": "galk",
}

LEVEL_SLUG = {
    "A类": "a",
    "B类": "b",
    "C类": "c",
    "A卷": "av",
    "B卷": "bv",
    "丙卷": "bing",
    "甲级": "jia",
    "乙级": "yi",
    "一卷": "v1",
    "二卷": "v2",
    "三卷": "v3",
    "副省级": "fusheng",
    "地市级": "dishi",
    "行政执法": "zhifa",
    "统考": "tongkao",
    "通用卷": "tongyong",
    "省市卷": "shengshi",
    "省市": "shengshi",
    "省级卷": "shengji",
    "省级": "shengji",
    "省直": "shengzhi",
    "市级卷": "shiji",
    "市区卷": "shiqu",
    "市县卷": "shixian",
    "省市县卷": "ssx",
    "省市州级": "ssz",
    "省州市卷": "szs",
    "州县卷": "zhouxian",
    "县乡卷": "xianxiang",
    "县级卷": "xianji",
    "县级以上": "xjys",
    "县镇": "xianzhen",
    "县级+乡镇": "xjxz",
    "县级、乡镇统一卷": "xjxzty",
    "乡镇卷": "xiangzhen",
    "定向乡镇": "dxxz",
    "区级": "quji",
    "区级卷": "quji",
    "区县卷": "quxian",
    "区级及以上": "qjjys",
    "街镇卷": "jiezhen",
    "旗县卷": "qixian",
    "盟市卷": "mengshi",
    "边境县": "bianjing",
    "上半年": "h1",
    "下半年": "h2",
    "上半年行政执法卷": "h1_zhifa",
    "下半年行政执法卷": "h2_zhifa",
    "上半年县乡卷": "h1_xx",
    "上半年乡镇卷": "h1_xz",
    "下半年乡镇卷": "h2_xz",
    "上半年省市卷": "h1_ss",
    "上半年省市县卷": "h1_ssx",
    "下半年省市县卷": "h2_ssx",
    "上半年B卷": "h1_b",
    "上半年C卷": "h1_c",
    "公安": "gongan",
    "公检法": "gjf",
    "法检": "fajian",
    "司法所": "sfs",
    "公安院校联考": "galk",
    "政法干警（专科类）": "zfgj_zk",
    "政法干警（本硕类）": "zfgj_bs",
    "单考区": "dkq",
    "双考区": "skq",
    "3月24日": "0324",
    "3月25日": "0325",
    "兵团": "bingtuan",
    "思维能力测验": "siwei",
    "行测1": "xc1",
    "行测2": "xc2",
    "急需紧缺岗位": "jxjq",
    "滨海新区": "binhai",
    "联考天津卷": "liankao",
}


def make_level_slug(level: str) -> str:
    lvl = (level or "").strip()
    if not lvl:
        return "std"
    if lvl in LEVEL_SLUG:
        return LEVEL_SLUG[lvl]
    ascii_only = re.sub(r"[^a-zA-Z0-9]+", "_", lvl).strip("_").lower()
    if ascii_only:
        return ascii_only
    return "lv_" + hashlib.sha1(lvl.encode("utf-8")).hexdigest()[:6]

MODULE_MAP = {
    "政治理论": "政治理论",
    "常识判断": "常识判断",
    "常识应用能力": "常识判断",
    "常识应用": "常识判断",
    "公共基础知识": "常识判断",
    "法律基础知识": "常识判断",
    "科学素养": "常识判断",
    "常识": "常识判断",
    "言语理解与表达": "言语理解与表达",
    "言语理解与表达能力": "言语理解与表达",
    "言语表达与理解": "言语理解与表达",
    "言语理解": "言语理解与表达",
    "数量关系": "数量关系",
    "数学运算": "数量关系",
    "数字推理": "数量关系",
    "判断推理": "判断推理",
    "判断推理能力": "判断推理",
    "逻辑推理": "判断推理",
    "科学推理": "判断推理",
    "图形推理": "判断推理",
    "定义判断": "判断推理",
    "类比推理": "判断推理",
    "逻辑判断": "判断推理",
    "资料分析": "资料分析",
    "数理能力": "__MATH_OR_DATA__",
    "数量关系与资料分析": "__MATH_OR_DATA__",
    "综合分析能力": "__SH_COMPREHENSIVE__",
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


def infer_shenlun_tags(stem: str, mod_name: str, existing_tags):
    tags = [t for t in (existing_tags or []) if t]
    if tags:
        return tags[:3]
    if mod_name == "大作文":
        return ["文章写作"]
    if re.search(r"对策|建议|措施|整改", stem):
        tags.append("提出对策")
    if re.search(r"倡议|发言稿|公开信|简报|汇报|提纲|讲解稿|推介|新闻稿|短评|宣传稿|导言|编者按|回信|通知|方案|调查问卷", stem):
        tags.append("贯彻执行")
    if re.search(r"理解|谈谈|启示|看法|评价|评论|认识|观点", stem):
        tags.append("综合分析")
    if re.search(r"概括|归纳|总结|梳理|变化|原因|问题|做法|特点|优势|经验|成效", stem):
        tags.append("归纳概括")
    if not tags:
        tags.append(mod_name or "申论综合")
    return tags[:3]


def normalize_region(raw_region: str, rel_path: str, exam_type: str) -> str:
    if exam_type == "国考" or rel_path.startswith("国考/"):
        return "国考"
    reg = (raw_region or "").strip()
    if not reg:
        parts = rel_path.split("/")
        reg = parts[1] if len(parts) > 2 else parts[0]
    return REGION_NORMALIZE.get(reg, reg)


def region_to_slug(region: str) -> str:
    if region in REGION_SLUG:
        return REGION_SLUG[region]
    return "r_" + hashlib.sha1(region.encode("utf-8")).hexdigest()[:5]


def resolve_effective_level(meta_level: str, md_filename: str, prefix: str) -> str:
    lvl = (meta_level or "").strip()
    fname_stem = md_filename[:-3] if md_filename.endswith(".md") else md_filename
    fname_lvl = fname_stem[len(prefix):].strip() if fname_stem.startswith(prefix) else ""
    if fname_lvl and (not lvl or (lvl == "统考" and fname_lvl != "统考")):
        return fname_lvl
    return lvl


def infer_xingce_module_fallback(stem: str, analysis: str, tags, has_mat: bool, mat_text: str, stem_imgs) -> str:
    t_str = " ".join(tags or [])
    if re.search(r"资料|比重|增长率|增长量|基期|现期|平均数", t_str):
        return "资料分析"
    if re.search(r"图形推理|定义判断|类比推理|逻辑判断|削弱|加强|翻译推理|科学推理", t_str):
        return "判断推理"
    if re.search(r"逻辑填空|中心理解|片段阅读|语句排序|语句填空|实词|成语", t_str):
        return "言语理解与表达"
    if re.search(r"数量关系|工程问题|行程问题|排列组合|概率|经济利润|几何|数字推理|方程", t_str):
        return "数量关系"
    if re.search(r"政治理论|新思想|习近平|二十大|马原", t_str):
        return "政治理论"
    if re.search(r"常识|法律|地理|科技|人文|历史|经济", t_str):
        return "常识判断"
    if has_mat and re.search(r"同比|环比|增长率|增长了|比重|亿元|万吨|%|表\s*\d|\|\s*---", mat_text + "\n" + stem):
        return "资料分析"
    if re.search(r"根据上述定义|属于上述定义|不符合上述定义|填入问号处|呈现一定的规律性|对于\s*[（(]\s*[）)]\s*相当于|削弱|支持|质疑|加强|前提|假设", stem):
        return "判断推理"
    if stem_imgs and re.search(r"图形|正方体|展开图|俯视图|左视图|主视图|截面|问号处|规律", stem):
        return "判断推理"
    if re.search(r"填入[画划]横线|意在说明|主要说明|主要强调|语序正确|重新排列|接下来最可能|最适合放在文中|最恰当的标题|不符合这段文字", stem):
        return "言语理解与表达"
    if re.search(r"多少(?:元|天|小时|分钟|米|千米|人|个|件|种|倍|岁|%)|概率|至少.*才能保证|数列|填入括号", stem):
        return "数量关系"
    if re.search(r"习近平总书记|党的二十大|二十届|中国式现代化|马克思主义", stem + "\n" + analysis):
        return "政治理论"
    return "常识判断"


def parse_xingce_md(md_path: Path, rel_path: str):
    raw = md_path.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(raw)
    mod_ranges = parse_overview_modules(body)

    exam_type = meta.get("考试", "")
    region = normalize_region(meta.get("地区", ""), rel_path, exam_type)
    year = int(meta.get("年份") or re.search(r"/(\d{4})/", rel_path).group(1))
    level = resolve_effective_level(meta.get("卷型", ""), md_path.name, "行测-")
    rel_dir = str(Path(rel_path).parent).replace("\\", "/")

    r_slug = region_to_slug(region)
    l_slug = make_level_slug(level)
    paper_id = f"{r_slug}_xc_{year}_{l_slug}"
    level_label = f" {level}" if level else ""
    paper_name = f"{year}年 {region}{level_label} 行测真题"

    m_start = re.search(r"^##\s+题目\s*$", body, re.M)
    q_section = body[m_start.end():] if m_start else body

    token_re = re.compile(r"^(##\s+材料\s+\d+[^\n]*|#{2,4}\s+第\s*(\d+)\s*题[^\n]*|##\s+[^\n]+)$", re.M)
    matches = list(token_re.finditer(q_section))

    current_material = None
    current_material_mod = None
    current_section_mod = None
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

        if m.group(2) is None:
            h_clean = header.lstrip("#").strip()
            for k, v in MODULE_MAP.items():
                if k in h_clean:
                    current_section_mod = v
                    break
            continue

        serial = int(m.group(2))
        mod_name = lookup_module(serial, mod_ranges)
        if mod_name == "综合" and current_section_mod:
            mod_name = current_section_mod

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
        has_mat = bool(current_material and (current_material["text"] or current_material["images"]))
        mat_txt = current_material["text"] if current_material else ""

        if mod_name == "__MATH_OR_DATA__":
            mod_name = "资料分析" if has_mat else "数量关系"
        elif mod_name == "__SH_COMPREHENSIVE__":
            if has_mat and re.search(r"同比|环比|增长率|比重|亿元|万吨|表\s*\d|\|\s*---", mat_txt + "\n" + stem_clean):
                mod_name = "资料分析"
            else:
                mod_name = "常识判断"
        elif mod_name == "综合":
            mod_name = infer_xingce_module_fallback(stem_clean, analysis, tags, has_mat, mat_txt, stem_imgs)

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
    region = normalize_region(meta.get("地区", ""), rel_path, exam_type)
    year = int(meta.get("年份") or re.search(r"/(\d{4})/", rel_path).group(1))
    level = resolve_effective_level(meta.get("卷型", ""), md_path.name, "申论-")
    rel_dir = str(Path(rel_path).parent).replace("\\", "/")

    r_slug = region_to_slug(region)
    l_slug = make_level_slug(level)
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
        tags = infer_shenlun_tags(stem_clean, mod_name, tags)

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

    # Strictly preserve curated 2017-2027 国考/浙江/福建 Xingce pools (containing KaTeX dual solutions)
    # and curated 2017-2026 国考/浙江/福建 Shenlun files!
    curated_xc_re = re.compile(r"^(?:gk|zj|fj)_(?:201[7-9]|202[0-7])\.json$")
    curated_sl_re = re.compile(r"^(?:gk|zj|fj)_sl_(?:201[7-9]|202[0-7])_.*\.json$")

    curated_xc_files = {f"data/xingce/zhenti/{p.name}" for p in xc_dir.glob("*.json") if curated_xc_re.match(p.name)}
    curated_sl_files = {f"data/shenlun/zhenti/{p.name}" for p in sl_dir.glob("*.json") if curated_sl_re.match(p.name)}

    # Only clean non-curated generated files so re-runs are idempotent without touching curated assets
    for old_f in list(xc_dir.glob("*.json")):
        if f"data/xingce/zhenti/{old_f.name}" not in curated_xc_files:
            old_f.unlink()
    for old_f in list(sl_dir.glob("*.json")):
        if f"data/shenlun/zhenti/{old_f.name}" not in curated_sl_files:
            old_f.unlink()

    catalog_path = REPO_ROOT / "data/catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    base_catalog = [
        c for c in catalog
        if (
            not str(c.get("dataFile", "")).startswith(("data/xingce/zhenti/", "data/shenlun/zhenti/"))
            or str(c.get("dataFile", "")) in curated_xc_files
            or str(c.get("dataFile", "")) in curated_sl_files
        )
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
        "preserved_curated": 0,
        "warnings": [],
    }

    md_files = sorted(p for p in SRC_ROOT.rglob("*.md") if p.name != "README.md")
    for md_path in md_files:
        rel_path = str(md_path.relative_to(SRC_ROOT)).replace("\\", "/")
        if not rel_path.startswith(("国考/", "省考/")):
            continue
        ym = re.search(r"/(\d{4})/", rel_path)
        if not ym:
            continue
        yr = int(ym.group(1))
        if yr < 2016 or yr > 2026:
            continue
        if rel_path in SKIP_REL_PATHS or "选调" in rel_path:
            stats["skipped"] += 1
            continue

        fname = md_path.name
        if fname.startswith("行测-"):
            parsed = parse_xingce_md(md_path, rel_path)
            if parsed["paperLevel"] == "选调生":
                stats["skipped"] += 1
                continue
            target_pool = f"data/xingce/zhenti/{parsed['r_slug']}_{parsed['year']}.json"
            if target_pool in curated_xc_files:
                stats["preserved_curated"] += 1
                continue
            if not parsed["questions"]:
                stats["warnings"].append(f"0 questions parsed: {rel_path}")
                continue
            xc_groups[(parsed["r_slug"], parsed["year"])].append(parsed)
        elif fname.startswith("申论-"):
            paper_obj, cat_entry = parse_shenlun_md(md_path, rel_path)
            if paper_obj["paperLevel"] == "选调生":
                stats["skipped"] += 1
                continue
            if paper_obj["dataFile"] in curated_sl_files or cat_entry["id"] in existing_ids:
                stats["preserved_curated"] += 1
                continue
            if paper_obj["total"] == 0:
                stats["warnings"].append(f"0 questions parsed: {rel_path}")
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

        if not paper_defs:
            continue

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
    print(f"Preserved curated papers/pools: {stats['preserved_curated']}")
    print(f"New Xingce pools:  {stats['xc_pools']} files covering {stats['xc_papers']} papers")
    print(f"New Xingce dedup:  {stats['xc_raw_qs']} raw -> {stats['xc_unique_qs']} unique questions (deduped {saved} shared qs, {saved/max(1,stats['xc_raw_qs'])*100:.1f}%)")
    print(f"New Xingce mats:   {stats['xc_unique_mats']} unique shared materials")
    print(f"New Shenlun:       {stats['sl_papers']} papers, {stats['sl_qs']} questions")
    print(f"Skipped:           {stats['skipped']} papers")
    print(f"Total catalog:     {len(final_catalog)} entries")
    if stats["warnings"]:
        print(f"Warnings ({len(stats['warnings'])}):", stats["warnings"][:20])


if __name__ == "__main__":
    main()
