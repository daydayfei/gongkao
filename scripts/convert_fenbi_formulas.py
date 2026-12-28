#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
粉笔公式 PNG -> 本地 KaTeX ($LaTeX$) 全流程转换脚本

阶段：
  1. --download      扫描 data/xingce/{mocks,zhenti}/*.json，提取所有唯一粉笔公式 URL 并断点下载 PNG
  2. --sample 30     抽样 30 张不同尺寸公式（分数/根号/上下标/算式），白底+8px 留白预处理后用本地 Pix2Text MFR-1.5 识别，生成对比页
  3. --ocr           全量分批识别（支持断点续跑，每 200 条落盘 formula_map.json）
  4. --apply         将 formula_map.json 批量回写替换题库中的 ![公式](url) -> $LaTeX$（原子写入）

用法：
  python scripts/convert_fenbi_formulas.py --download
  python scripts/convert_fenbi_formulas.py --sample 30
  python scripts/convert_fenbi_formulas.py --ocr --batch-size 16
  python scripts/convert_fenbi_formulas.py --apply
"""

import argparse
import asyncio
import glob
import hashlib
import html
import json
import os
import re
import sys
import time
from io import BytesIO
from pathlib import Path
from typing import Dict, List, Tuple

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = REPO_ROOT / "scripts" / "fenbi_formula_cache"
PNG_DIR = CACHE_DIR / "raw_png"
MANIFEST_PATH = CACHE_DIR / "manifest.json"
MAP_PATH = CACHE_DIR / "formula_map.json"
SAMPLE_HTML_PATH = CACHE_DIR / "sample_check.html"

FORMULA_URL_RE = re.compile(
    r"https://fb\.fbstatic\.cn/api/planet/accessories/formulas\?[^\s\)\"\\]+"
)
MD_FORMULA_RE = re.compile(
    r"!\[[^\]]*\]\((https://fb\.fbstatic\.cn/api/planet/accessories/formulas\?[^\s\)\"\\]+)\)"
)


def url_hash(url: str) -> str:
    return hashlib.md5(url.encode("utf-8")).hexdigest()


def safe_write_json(path: Path, data, pretty: bool = False):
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


def scan_all_formula_urls() -> Tuple[List[str], Dict[str, int]]:
    counts: Dict[str, int] = {}
    patterns = [
        str(REPO_ROOT / "data" / "xingce" / "mocks" / "*.json"),
        str(REPO_ROOT / "data" / "xingce" / "zhenti" / "*.json"),
    ]
    for pat in patterns:
        for fp in glob.glob(pat):
            txt = Path(fp).read_text(encoding="utf-8")
            for u in FORMULA_URL_RE.findall(txt):
                counts[u] = counts.get(u, 0) + 1
    urls = sorted(counts.keys(), key=lambda u: (-counts[u], u))
    return urls, counts


async def download_all(concurrency: int = 16):
    import aiohttp

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    PNG_DIR.mkdir(parents=True, exist_ok=True)

    urls, counts = scan_all_formula_urls()
    manifest = {
        "totalUnique": len(urls),
        "totalOccurrences": sum(counts.values()),
        "items": [{"hash": url_hash(u), "url": u, "count": counts[u]} for u in urls],
    }
    safe_write_json(MANIFEST_PATH, manifest)
    print(f"[SCAN] 共发现 {len(urls)} 个唯一公式 URL（总出现 {sum(counts.values())} 次）")

    todo = [item for item in manifest["items"] if not (PNG_DIR / f"{item['hash']}.png").exists()]
    print(f"[DL] 已缓存 {len(urls) - len(todo)} 张，待下载 {len(todo)} 张（并发={concurrency}）...")
    if not todo:
        print("[DL] 全部 PNG 已就绪！")
        return

    sem = asyncio.Semaphore(concurrency)
    ok_cnt = 0
    fail_cnt = 0
    t0 = time.time()

    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Referer": "https://www.fenbi.com/",
    }
    timeout = aiohttp.ClientTimeout(total=20)
    connector = aiohttp.TCPConnector(limit=concurrency * 2, ssl=False)

    async def fetch_one(session: aiohttp.ClientSession, item: dict):
        nonlocal ok_cnt, fail_cnt
        out_fp = PNG_DIR / f"{item['hash']}.png"
        async with sem:
            for attempt in range(3):
                try:
                    async with session.get(item["url"], headers=headers) as resp:
                        if resp.status == 200:
                            data = await resp.read()
                            if len(data) > 20:
                                out_fp.write_bytes(data)
                                ok_cnt += 1
                                if (ok_cnt + fail_cnt) % 1000 == 0:
                                    el = time.time() - t0
                                    speed = (ok_cnt + fail_cnt) / max(el, 0.1)
                                    print(f"  [DL] {ok_cnt + fail_cnt}/{len(todo)} (ok={ok_cnt}, fail={fail_cnt}, {speed:.1f} img/s)")
                                return
                except Exception:
                    pass
                await asyncio.sleep(0.4 * (attempt + 1))
            fail_cnt += 1

    async with aiohttp.ClientSession(timeout=timeout, connector=connector) as session:
        tasks = [asyncio.create_task(fetch_one(session, it)) for it in todo]
        await asyncio.gather(*tasks)

    el = time.time() - t0
    print(f"[DL DONE] 完成！成功 {ok_cnt} 张，失败 {fail_cnt} 张，耗时 {el:.1f}s")


def preprocess_formula_png(png_path: Path, pad: int = 8) -> Image.Image:
    """将透明底公式 PNG 合成到纯白底并四周留白 8px，避免边缘笔画被裁切。"""
    img = Image.open(png_path)
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        bg.paste(rgba, (0, 0), rgba)
        rgb = bg.convert("RGB")
    else:
        rgb = img.convert("RGB")

    w, h = rgb.size
    canvas = Image.new("RGB", (w + pad * 2, h + pad * 2), (255, 255, 255))
    canvas.paste(rgb, (pad, pad))
    return canvas


# Top 60 高频粉笔公式人工精校表（按 manifest.json 出现频次 1-indexed 排序，含中文公式精确 \text{} 映射）
CURATED_TOP60_BY_RANK = {
    1: r"\rightarrow",
    2: r"=\frac{\text{部分}}{\text{整体}}",
    3: r"=\frac{\text{现期量}}{1+\text{增长率}}",
    4: r"\neg",
    5: r"=\frac{\text{现期量}-\text{基期量}}{\text{基期量}}",
    6: r"=\frac{\text{现期量}}{1+r}",
    7: r"\frac{1}{3}",
    8: r"\frac{1}{4}",
    9: r"90^\circ",
    10: r"=\frac{a-b}{1+b}",
    11: r"=\frac{\text{增长量}}{\text{现期量}-\text{增长量}}",
    12: r"=\frac{\text{现期量}}{1+r}\times r",
    13: r"\leftarrow",
    14: r"=\frac{\text{现期量}}{1+\text{增长率}}\times\text{增长率}",
    15: r"r_1",
    16: r"\rightarrow\neg",
    17: r"=\frac{A}{B}\times\frac{a-b}{1+a}",
    18: r"\approx",
    19: r"=\frac{A}{B}\times\frac{1+b}{1+a}",
    20: r"=\frac{A}{B}\times\frac{1+b}{1+a}",
    21: r"=\frac{\text{部分}}{\text{比重}}",
    22: r"\frac{2}{3}",
    23: r"\frac{1}{2}",
    24: r"\frac{A}{B}",
    25: r"=\frac{\text{总数}}{\text{个数}}",
    26: r"\frac{1}{5}",
    27: r"=\frac{A}{B}-1",
    28: r"=\frac{A}{B}\times\frac{a-b}{1+a}",
    29: r"=\frac{\text{现期量}}{1+\text{增长率}}\times\text{增长率}",
    30: r"\frac{1}{6}",
    31: r"\rightarrow",
    32: r"=\frac{\text{现期量}}{1+r}\times r",
    33: r"\alpha",
    34: r"r_2",
    35: r"=\frac{\text{现期量}-\text{基期量}}{\text{年份差}}",
    36: r"=\frac{\text{部分增长量}}{\text{整体增长量}}",
    37: r"45^\circ",
    38: r"\frac{2}{5}",
    39: r"\frac{1}{7}",
    40: r"a_1",
    41: r"a_2",
    42: r"=\frac{\text{现期量}}{\text{基期量}}-1",
    43: r"=\frac{\text{满足条件的情况数}}{\text{总情况数}}",
    44: r"\beta",
    45: r"=",
    46: r"=\frac{\text{部分增长量}}{\text{整体基期量}}",
    47: r"=\frac{\text{现期量}}{1+\text{增长率}}",
    48: r"\frac{3}{5}",
    49: r"\frac{3}{4}",
    50: r"r_1",
    51: r"180^\circ",
    52: r"=\frac{\text{部分}}{\text{整体}}",
    53: r"30^\circ",
    54: r"\frac{\text{现期量}}{\text{基期量}}",
    55: r"=\frac{\text{利润总额}}{\text{营业收入}}",
    56: r"\frac{4}{5}",
    57: r"\frac{1}{9}",
    58: r"a_3",
    59: r"0^\circ\text{C}",
    60: r"\triangle ABC",
}

# MFR-1.5 遇到中文汉字时会产生以下非公考幻觉符号，检测到即拦截走本地 PNG 兜底
GARBLED_LATEX_RE = re.compile(
    r"\\(?:mathbb|sharp|acute|grave|breve|jmath|imath|dagger|ddagger|Uparrow|Downarrow|"
    r"mathcal|mathfrak|mathscr|hbar|forall|exists|prod|coprod|amalg|vdash|dashv|models|"
    r"flat|natural|clubsuit|diamondsuit|heartsuit|spadesuit|otimes|oplus|odot|oslash|"
    r"uplus|sqcap|sqcup|setminus|bigsqcup|biguplus|bigwedge|bigvee|texttt|textrm|textnormal|"
    r"hspace|vspace|Vert|vec|hat|bar|check|ddot|dot|tilde|boxplus|boxed|lfloor|rfloor|lceil|rceil)"
    r"|#|\\!"
)


def is_clean_latex(s: str) -> bool:
    if not s or len(s) > 160:
        return False
    if GARBLED_LATEX_RE.search(s):
        return False
    # 括号配平校验
    if s.count("{") != s.count("}"):
        return False
    # 防止重复幻觉循环（同一 token 连续出现 5 次以上）
    if re.search(r"(\S{2,12})(?:\s*\1){4,}", s):
        return False
    # 必须包含至少一个字母、数字或标准数学符号
    if not re.search(r"[0-9A-Za-z+\-*/=<>\\]", s):
        return False
    return True


def clean_latex(raw: str) -> str:
    s = str(raw or "").strip()
    # 去掉外层多余的 $ 或 \[ \]
    if s.startswith("$$") and s.endswith("$$"):
        s = s[2:-2].strip()
    elif s.startswith("$") and s.endswith("$"):
        s = s[1:-1].strip()
    s = re.sub(r"\s+", " ", s).strip()
    return s


class DirectMfrOcr:
    """直接加载 breezedeus/pix2text-mfr-1.5 ONNX 模型，绕过 cnstd/rapidocr 布局依赖。"""

    def __init__(self, device: str = "auto", model_id: str = "breezedeus/pix2text-mfr-1.5"):
        import site
        import torch
        # 将 pip 安装的 nvidia/*/bin 加入 DLL 搜索路径和 PATH，使 cuDNN 9 子库可被找到
        for sp in site.getsitepackages():
            nv_root = Path(sp) / "nvidia"
            if nv_root.is_dir():
                for bin_dir in nv_root.glob("*/bin"):
                    if bin_dir.is_dir():
                        b = str(bin_dir)
                        os.environ["PATH"] = b + os.pathsep + os.environ.get("PATH", "")
                        if hasattr(os, "add_dll_directory"):
                            try:
                                os.add_dll_directory(b)
                            except Exception:
                                pass
        import onnxruntime as ort
        if hasattr(ort, "preload_dlls"):
            try:
                ort.preload_dlls()
            except Exception:
                pass
        from optimum.onnxruntime import ORTModelForVision2Seq
        from transformers import TrOCRProcessor

        provs = ort.get_available_providers()
        if device == "auto":
            provider = "CUDAExecutionProvider" if "CUDAExecutionProvider" in provs else "CPUExecutionProvider"
        elif device in ("cuda", "gpu"):
            provider = "CUDAExecutionProvider"
        else:
            provider = "CPUExecutionProvider"

        print(f"[OCR] 正在加载 {model_id} (ONNX provider={provider}) ...")
        self.processor = TrOCRProcessor.from_pretrained(model_id)
        kw = {"use_cache": False, "provider": provider}
        if provider == "CUDAExecutionProvider":
            kw["use_io_binding"] = False
        self.model = ORTModelForVision2Seq.from_pretrained(model_id, **kw)
        # 若本机 PyTorch 为 CPU 版，令 optimum 在 CPU 张量间中转，ONNX 算子仍完全在 CUDA GPU 上执行
        if not torch.cuda.is_available():
            cpu_dev = torch.device("cpu")
            self.model._device = cpu_dev
            for sub in ("encoder", "decoder", "decoder_with_past"):
                comp = getattr(self.model, sub, None)
                if comp is not None and hasattr(comp, "_device"):
                    comp._device = cpu_dev
        print("[OCR] MFR-1.5 模型加载完成！")

    def recognize(self, imgs, batch_size: int = 16):
        is_single = not isinstance(imgs, list)
        if is_single:
            imgs = [imgs]
        results = []
        for i in range(0, len(imgs), batch_size):
            part = imgs[i : i + batch_size]
            pv = self.processor(images=part, return_tensors="pt").pixel_values
            out_ids = self.model.generate(pv, max_new_tokens=96)
            texts = self.processor.batch_decode(out_ids, skip_special_tokens=True)
            for t in texts:
                results.append({"text": t})
        return results[0] if is_single else results


def load_ocr_model(device: str = "auto"):
    return DirectMfrOcr(device=device)


def run_sample(n: int = 30, device: str = "auto"):
    if not MANIFEST_PATH.exists():
        print("请先运行 --download")
        sys.exit(1)
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    # 挑出不同高频 & 不同尺寸的样本（短/中/高分数/宽公式）
    candidates = []
    for it in manifest["items"]:
        p = PNG_DIR / f"{it['hash']}.png"
        if p.exists():
            try:
                with Image.open(p) as im:
                    w, h = im.size
                candidates.append((it, p, w, h))
            except Exception:
                pass
        if len(candidates) >= 800:
            break

    # 按高度/宽度分桶抽样：高频 + 高图(分数/根号) + 宽图(长方程)
    candidates_by_h = sorted(candidates, key=lambda x: -x[3])
    candidates_by_w = sorted(candidates, key=lambda x: -x[2])
    picked = []
    seen = set()
    for pool in (candidates[: n // 3], candidates_by_h[: n // 3], candidates_by_w[: n]):
        for c in pool:
            if c[0]["hash"] not in seen:
                seen.add(c[0]["hash"])
                picked.append(c)
            if len(picked) >= n:
                break
        if len(picked) >= n:
            break

    model = load_ocr_model(device=device)
    imgs = [preprocess_formula_png(p) for _, p, _, _ in picked]

    t0 = time.time()
    outs = model.recognize(imgs, batch_size=min(16, len(imgs)))
    el = time.time() - t0
    print(f"[SAMPLE] 识别 {len(picked)} 张耗时 {el:.2f}s（{el / max(len(picked), 1) * 1000:.1f} ms/张）\n")

    rows_html = []
    for (it, p, w, h), out in zip(picked, outs):
        latex = clean_latex(out.get("text", "") if isinstance(out, dict) else str(out))
        print(f"  [{w}x{h} | x{it['count']}] -> ${latex}$")
        rows_html.append(
            f"<tr><td>{w}x{h}<br><small>x{it['count']}</small></td>"
            f"<td><img src='raw_png/{it['hash']}.png' style='background:#fff;padding:4px;border:1px solid #ddd'></td>"
            f"<td><code>{html.escape(latex)}</code></td>"
            f"<td class='katex-cell'>${html.escape(latex)}$</td></tr>"
        )

    doc = f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>粉笔公式 OCR 抽样对比</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js"
  onload="renderMathInElement(document.body,{{delimiters:[{{left:'$',right:'$',display:false}}]}});"></script>
<style>body{{font-family:system-ui,sans-serif;padding:20px;}}table{{border-collapse:collapse;width:100%;}}
th,td{{border:1px solid #e2e8f0;padding:8px 12px;text-align:left;vertical-align:middle;}}th{{background:#f8fafc;}}</style>
</head><body><h2>粉笔公式 PNG -> 本地 KaTeX 抽样对比（{len(picked)} 张，耗时 {el:.2f}s）</h2>
<table><thead><tr><th>尺寸/频次</th><th>原粉笔 PNG</th><th>识别 LaTeX</th><th>KaTeX 渲染</th></tr></thead>
<tbody>{''.join(rows_html)}</tbody></table></body></html>"""
    SAMPLE_HTML_PATH.write_text(doc, encoding="utf-8")
    print(f"\n[SAMPLE] 已生成可视化对比页：{SAMPLE_HTML_PATH}")


def run_ocr(batch_size: int = 16, device: str = "auto", save_every: int = 200):
    if not MANIFEST_PATH.exists():
        print("请先运行 --download")
        sys.exit(1)
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    fmap: Dict[str, str] = {}
    if MAP_PATH.exists():
        fmap = json.loads(MAP_PATH.read_text(encoding="utf-8"))
    # 自动注入人工精校的 Top 60 高频公式（覆盖 11,300+ 次出现，含中文公式精确 \text{} 映射）
    curated_seeded = 0
    for rank, lx in CURATED_TOP60_BY_RANK.items():
        if 1 <= rank <= len(manifest["items"]):
            u = manifest["items"][rank - 1]["url"]
            if fmap.get(u) != lx:
                fmap[u] = lx
                curated_seeded += 1
    if curated_seeded:
        safe_write_json(MAP_PATH, fmap)
    print(f"[OCR] 已有缓存映射 {len(fmap)} 条（含 Top 60 精校），总公式 {manifest['totalUnique']} 条")

    todo = []
    for it in manifest["items"]:
        if it["url"] in fmap:
            continue
        p = PNG_DIR / f"{it['hash']}.png"
        if p.exists():
            todo.append((it["url"], p))

    print(f"[OCR] 本次待识别 {len(todo)} 张...")
    if not todo:
        print("[OCR] 全部识别完成！")
        return

    # 按图片像素面积粗排序，使同 batch 内尺寸相近、减少 padding 浪费
    sized = []
    for u, p in todo:
        try:
            with Image.open(p) as im:
                w, h = im.size
            sized.append((w * h, u, p))
        except Exception:
            pass
    sized.sort(key=lambda x: x[0])

    model = load_ocr_model(device=device)
    t0 = time.time()
    done_since_save = 0
    processed = 0

    for i in range(0, len(sized), batch_size):
        chunk = sized[i : i + batch_size]
        imgs = [preprocess_formula_png(p) for _, _, p in chunk]
        try:
            outs = model.recognize(imgs, batch_size=len(imgs))
        except Exception as e:
            print(f"  [WARN] batch {i} 失败({e})，回退单张...")
            outs = []
            for im in imgs:
                try:
                    outs.append(model.recognize(im))
                except Exception:
                    outs.append({"text": ""})

        for (_, u, _), out in zip(chunk, outs):
            latex = clean_latex(out.get("text", "") if isinstance(out, dict) else str(out))
            fmap[u] = latex if is_clean_latex(latex) else ""
            processed += 1
            done_since_save += 1

        if done_since_save >= save_every:
            safe_write_json(MAP_PATH, fmap)
            done_since_save = 0
            el = time.time() - t0
            speed = processed / max(el, 0.1)
            eta = (len(sized) - processed) / max(speed, 0.01)
            print(
                f"  [OCR] {processed}/{len(sized)} (累计 {len(fmap)}/{manifest['totalUnique']}) "
                f"| {speed:.2f} img/s | ETA {eta/60:.1f} min"
            )

    safe_write_json(MAP_PATH, fmap)
    el = time.time() - t0
    print(f"[OCR DONE] 全部完成！新增 {processed} 条，总计 {len(fmap)} 条，耗时 {el/60:.1f} min")


def apply_to_bank():
    import shutil

    if not MAP_PATH.exists():
        print("请先运行 --ocr")
        sys.exit(1)
    fmap: Dict[str, str] = json.loads(MAP_PATH.read_text(encoding="utf-8"))
    valid_map = {u: lx for u, lx in fmap.items() if lx and len(lx) < 600}
    print(f"[APPLY] 加载纯净 KaTeX 映射 {len(valid_map)} / {len(fmap)} 条（其余含中文长尾公式自动本地化为 PNG）")

    local_img_dir = REPO_ROOT / "images" / "xingce" / "formulas"
    local_img_dir.mkdir(parents=True, exist_ok=True)
    copied_hashes = set()

    patterns = [
        str(REPO_ROOT / "data" / "xingce" / "mocks" / "*.json"),
        str(REPO_ROOT / "data" / "xingce" / "zhenti" / "*.json"),
    ]
    files_changed = 0
    katex_count = 0
    local_png_count = 0
    remain_count = 0

    def repl_fn(m: re.Match) -> str:
        nonlocal katex_count, local_png_count, remain_count
        url = m.group(1)
        lx = valid_map.get(url)
        if lx:
            katex_count += 1
            return f"${lx}$"
        # 兜底：复制本地缓存 PNG 到 images/xingce/formulas/<hash>.png，彻底去外链、零乱码
        h = url_hash(url)
        src_png = PNG_DIR / f"{h}.png"
        if src_png.exists():
            if h not in copied_hashes:
                dst_png = local_img_dir / f"{h}.png"
                if not dst_png.exists():
                    shutil.copy2(src_png, dst_png)
                copied_hashes.add(h)
            local_png_count += 1
            return f"![公式](images/xingce/formulas/{h}.png)"
        remain_count += 1
        return m.group(0)

    def replace_obj(obj):
        if isinstance(obj, str):
            if "fb.fbstatic.cn/api/planet/accessories/formulas" in obj:
                return MD_FORMULA_RE.sub(repl_fn, obj)
            return obj
        if isinstance(obj, list):
            return [replace_obj(x) for x in obj]
        if isinstance(obj, dict):
            return {k: replace_obj(v) for k, v in obj.items()}
        return obj

    for pat in patterns:
        for fp in sorted(glob.glob(pat)):
            p = Path(fp)
            txt = p.read_text(encoding="utf-8")
            if "fb.fbstatic.cn/api/planet/accessories/formulas" not in txt:
                continue
            before_k, before_p = katex_count, local_png_count
            data = json.loads(txt)
            new_data = replace_obj(data)
            if katex_count != before_k or local_png_count != before_p:
                safe_write_json(p, new_data, pretty=False)
                files_changed += 1

    print(
        f"[APPLY DONE] 更新 {files_changed} 个文件 | 转原生 KaTeX: {katex_count} 处 | "
        f"长尾中文图本地化: {local_png_count} 处（{len(copied_hashes)} 张独立 PNG）| 残留外链: {remain_count} 处"
    )


def main():
    ap = argparse.ArgumentParser(description="粉笔公式 PNG -> 本地 KaTeX 转换工具")
    ap.add_argument("--download", action="store_true", help="提取并下载全部唯一粉笔公式 PNG")
    ap.add_argument("--sample", type=int, default=0, help="抽样 N 张测试识别精度与速度")
    ap.add_argument("--ocr", action="store_true", help="全量识别全部公式 PNG（支持断点续跑）")
    ap.add_argument("--apply", action="store_true", help="将识别结果替换回题库 JSON")
    ap.add_argument("--concurrency", type=int, default=16, help="下载并发数")
    ap.add_argument("--batch-size", type=int, default=16, help="OCR 推理批大小")
    ap.add_argument("--device", type=str, default="auto", help="推理设备：auto / cuda / cpu")
    args = ap.parse_args()

    if args.download:
        asyncio.run(download_all(concurrency=args.concurrency))
    if args.sample > 0:
        run_sample(n=args.sample, device=args.device)
    if args.ocr:
        run_ocr(batch_size=args.batch_size, device=args.device)
    if args.apply:
        apply_to_bank()
    if not (args.download or args.sample > 0 or args.ocr or args.apply):
        ap.print_help()


if __name__ == "__main__":
    main()
