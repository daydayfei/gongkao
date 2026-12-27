"""
百度 AI Studio PaddleOCR 异步解析 API 客户端
支持模型：PaddleOCR-VL-1.8 / PP-OCRv6 / PP-StructureV3
功能：
  - 按用户选定页码用 pypdf 无损切片生成子 PDF，节省解析额度
  - 提交异步任务并实时轮询进度（支持秒级响应取消）
  - 下载 JSONL 结果，按原 PDF 页码 1:1 还原逐页 Markdown 与插图资源
"""
import json
import os
import re
import time
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

import requests
from pypdf import PdfReader, PdfWriter

from image_enhance import enhance_image_file

PADDLE_JOB_URL = "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs"

SUPPORTED_PADDLE_MODELS = [
    "PaddleOCR-VL-1.8",
    "PP-OCRv6",
    "PP-StructureV3",
]


def slice_pdf_pages(src_pdf: str, page_numbers_1based: List[int], dst_pdf: str) -> str:
    """用 pypdf 将指定的 1-based 页码无损抽取为一个临时子 PDF。"""
    reader = PdfReader(src_pdf)
    total = len(reader.pages)
    writer = PdfWriter()
    added = 0
    for p in page_numbers_1based:
        if 1 <= p <= total:
            writer.add_page(reader.pages[p - 1])
            added += 1
    if added == 0:
        raise ValueError("切片页码为空，无法生成子 PDF")
    Path(dst_pdf).parent.mkdir(parents=True, exist_ok=True)
    with open(dst_pdf, "wb") as f:
        writer.write(f)
    return dst_pdf


def _safe_rel_path(rel_path: str) -> str:
    """防止目录穿越，规范化图片相对路径。"""
    norm = rel_path.replace("\\", "/").lstrip("/")
    parts = [p for p in norm.split("/") if p and p not in (".", "..")]
    return "/".join(parts) if parts else f"img_{int(time.time() * 1000)}.png"


def _strip_ignored_image_refs(md_text: str, ignored_keys: List[str]) -> str:
    """从 Markdown 中移除被过滤掉的页眉/页脚装饰图引用（包括 <div><img ...></div> 和 ![](...)）。"""
    if not ignored_keys:
        return md_text
    out = md_text
    for key in ignored_keys:
        esc_k = re.escape(key)
        # 移除包裹在 <div ...><img src="key" ...></div> 中的块
        out = re.sub(
            rf'<div[^>]*>\s*<img[^>]+src=["\']{esc_k}["\'][^>]*/?>\s*</div>\s*',
            '',
            out,
            flags=re.IGNORECASE,
        )
        # 移除裸 <img src="key" ...>
        out = re.sub(rf'<img[^>]+src=["\']{esc_k}["\'][^>]*/?>\s*', '', out, flags=re.IGNORECASE)
        # 移除 Markdown 图片语法 ![...](key)
        out = re.sub(rf'!\[[^\]]*\]\({esc_k}\)\s*', '', out)
    return out


def _is_header_footer_image_key(img_key: str) -> bool:
    low = (img_key or "").lower()
    return ("img_in_footer_image" in low) or ("img_in_header_image" in low)


def _bbox4(v) -> Optional[List[float]]:
    """将 bbox / 四点 polygon 统一为 [x0, y0, x1, y1]。"""
    if not v:
        return None
    try:
        flat = [float(x) for x in v]
    except (TypeError, ValueError):
        try:
            pts = [(float(p[0]), float(p[1])) for p in v]
        except (TypeError, ValueError, IndexError):
            return None
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        return [min(xs), min(ys), max(xs), max(ys)]
    if len(flat) == 4:
        return flat
    if len(flat) == 8:
        return [min(flat[0::2]), min(flat[1::2]), max(flat[0::2]), max(flat[1::2])]
    return None


def _extract_page_layout(res: dict) -> Dict:
    """从单页 layoutParsingResult 提取版面块（label+bbox+文本）、页尺寸与上下边缘 OCR 行。
    兼容 PP-StructureV3 (parsing_res_list) 与 PaddleOCR-VL (layout_det_res + overall_ocr_res)。
    """
    pruned = res.get("prunedResult") or {}
    if isinstance(pruned, str):
        try:
            pruned = json.loads(pruned)
        except Exception:
            pruned = {}
    if not isinstance(pruned, dict):
        pruned = {}

    blocks: List[Dict] = []
    for b in pruned.get("parsing_res_list") or []:
        bbox = _bbox4(b.get("block_bbox") or b.get("bbox"))
        if not bbox:
            continue
        blocks.append({
            "label": str(b.get("block_label") or b.get("label") or ""),
            "bbox": bbox,
            "text": str(b.get("block_content") or "")[:300],
        })
    if not blocks:
        det = pruned.get("layout_det_res") or res.get("layout_det_res") or {}
        for b in (det.get("boxes") or []):
            bbox = _bbox4(b.get("coordinate") or b.get("bbox"))
            if not bbox:
                continue
            blocks.append({
                "label": str(b.get("label") or b.get("cls_name") or ""),
                "bbox": bbox,
                "text": "",
            })

    page_size = None
    for wk, hk in (("width", "height"), ("input_width", "input_height"), ("page_width", "page_height")):
        w = pruned.get(wk) or res.get(wk)
        h = pruned.get(hk) or res.get(hk)
        try:
            if w and h and float(w) > 0 and float(h) > 0:
                page_size = [float(w), float(h)]
                break
        except (TypeError, ValueError):
            pass

    # 上下边缘的 OCR 文本行（供按比例去页眉使用，只保留边缘带内的短行，控制体积）
    band_lines: List[Dict] = []
    ocr = pruned.get("overall_ocr_res") or {}
    rec_texts = ocr.get("rec_texts") or []
    rec_boxes = ocr.get("rec_boxes") or ocr.get("dt_polys") or []
    if rec_texts and rec_boxes:
        boxes4 = [_bbox4(b) for b in rec_boxes]
        heights = [b[3] for b in boxes4 if b] + [b["bbox"][3] for b in blocks]
        est_h = page_size[1] if page_size else (max(heights) if heights else 0)
        if est_h > 0:
            for txt, bb in zip(rec_texts, boxes4):
                if not bb:
                    continue
                t = str(txt).strip()
                if not t or len(t) > 60:
                    continue
                if bb[3] <= 0.25 * est_h or bb[1] >= 0.75 * est_h:
                    band_lines.append({"label": "ocr_line", "bbox": bb, "text": t})
                if len(band_lines) >= 80:
                    break

    extras: Dict = {}
    if blocks:
        extras["layout"] = blocks
    if page_size:
        extras["pageSize"] = page_size
    if band_lines:
        extras["bandLines"] = band_lines
    return extras
def _rewrite_md_image_paths(md_text: str, path_map: Dict[str, str]) -> str:
    """将 Markdown 中的原始图片路径替换为本地静态资源相对路径。"""
    if not path_map:
        return md_text
    out = md_text
    for orig, new_rel in path_map.items():
        if not orig or orig == new_rel:
            continue
        out = out.replace(f"]({orig})", f"]({new_rel})")
        out = out.replace(f'src="{orig}"', f'src="{new_rel}"')
        out = out.replace(f"src='{orig}'", f"src='{new_rel}'")
    return out


def run_paddle_ocr_chunk(
    pdf_path: str,
    page_numbers_1based: List[int],
    token: str,
    model: str,
    optional_payload: Optional[dict],
    job_out_dir: Path,
    chunk_temp_pdf: Path,
    on_progress: Optional[Callable[[int, int, str], None]] = None,
    is_cancelled: Optional[Callable[[], bool]] = None,
    poll_interval: float = 3.0,
    timeout_sec: int = 1200,
) -> Tuple[List[Dict], str]:
    """
    对单个页码分片调用百度 PaddleOCR 异步 API。
    返回: (page_items, combined_chunk_md)
      page_items: [{"page": orig_page_num, "markdown": str, "images": [rel_path, ...]}]
    """
    token = (token or "").strip()
    if not token or token == "undefined":
        raise RuntimeError("尚未配置百度 AI Studio 访问令牌（Token），请点击右上角「API 设置」填写")

    model = (model or "PaddleOCR-VL-1.8").strip()
    raw_opt = optional_payload if isinstance(optional_payload, dict) else {}
    keep_footnotes = bool(raw_opt.get("keepFootnotes", True))
    filter_hf_images = bool(raw_opt.get("filterHeaderFooterImages", True))
    enhance_images = bool(raw_opt.get("enhanceImages", True))

    if isinstance(raw_opt.get("markdownIgnoreLabels"), list):
        ignore_labels = [str(x).strip() for x in raw_opt["markdownIgnoreLabels"] if str(x).strip()]
    else:
        ignore_labels = ["number", "header", "header_image", "footer", "footer_image", "aside_text"]
        if not keep_footnotes:
            ignore_labels.append("footnote")

    opt = {
        # 1. 图像预处理
        "useDocOrientationClassify": bool(raw_opt.get("useDocOrientationClassify", False)),
        "useDocUnwarping": bool(raw_opt.get("useDocUnwarping", False)),
        "useTextlineOrientation": bool(raw_opt.get("useTextlineOrientation", False)),
        # 2. 版面分析与结构化
        "useLayoutDetection": bool(raw_opt.get("useLayoutDetection", True)),
        "useChartRecognition": bool(raw_opt.get("useChartRecognition", False)),
        "useSealRecognition": bool(raw_opt.get("useSealRecognition", False)),
        "useOcrForImageBlock": bool(raw_opt.get("useOcrForImageBlock", False)),
        "mergeTables": bool(raw_opt.get("mergeTables", True)),
        "relevelTitles": bool(raw_opt.get("relevelTitles", False)),
        "restructurePages": bool(raw_opt.get("restructurePages", False)),
        "layoutNms": bool(raw_opt.get("layoutNms", True)),
        "prettifyMarkdown": bool(raw_opt.get("prettifyMarkdown", True)),
        "markdownIgnoreLabels": ignore_labels,
    }
    if raw_opt.get("layoutShapeMode"):
        opt["layoutShapeMode"] = str(raw_opt["layoutShapeMode"]).strip()
    # 3. VLM 推理参数（仅在显式提供有效数值时附加）
    if raw_opt.get("promptLabel"):
        opt["promptLabel"] = str(raw_opt["promptLabel"]).strip()
    for fk in ("temperature", "topP", "repetitionPenalty"):
        if raw_opt.get(fk) is not None and str(raw_opt.get(fk)).strip() != "":
            try:
                opt[fk] = float(raw_opt[fk])
            except Exception:
                pass
    for ik in ("minPixels", "maxPixels"):
        if raw_opt.get(ik) is not None and str(raw_opt.get(ik)).strip() != "":
            try:
                opt[ik] = int(raw_opt[ik])
            except Exception:
                pass

    if is_cancelled and is_cancelled():
        raise InterruptedError("CANCELLED")

    # 1. 切片生成仅包含本批次目标页的子 PDF
    if on_progress:
        on_progress(0, len(page_numbers_1based), f"正在切片 {len(page_numbers_1based)} 页并上传至 {model}...")
    slice_pdf_pages(pdf_path, page_numbers_1based, str(chunk_temp_pdf))

    headers = {
        "Authorization": f"bearer {token}",
    }
    data = {
        "model": model,
        "optionalPayload": json.dumps(opt, ensure_ascii=False),
    }

    # 2. 提交异步任务
    try:
        with open(chunk_temp_pdf, "rb") as f:
            files = {"file": (chunk_temp_pdf.name, f, "application/pdf")}
            resp = requests.post(PADDLE_JOB_URL, headers=headers, data=data, files=files, timeout=180)
    except requests.RequestException as e:
        raise RuntimeError(f"提交 PaddleOCR 任务网络异常：{e}")

    if resp.status_code != 200:
        detail = (resp.text or "")[:400]
        if resp.status_code in (401, 403):
            raise RuntimeError(f"百度 AI Studio 鉴权失败 ({resp.status_code})，请检查访问令牌是否正确或已过期：{detail}")
        raise RuntimeError(f"提交 PaddleOCR 任务失败 (HTTP {resp.status_code})：{detail}")

    body = resp.json()
    job_id = (body.get("data") or {}).get("jobId")
    if not job_id:
        raise RuntimeError(f"提交任务未返回 jobId：{json.dumps(body, ensure_ascii=False)[:300]}")

    if on_progress:
        on_progress(0, len(page_numbers_1based), f"云端任务已提交 ({job_id[:8]}...)，排队解析中...")

    # 3. 轮询解析状态
    deadline = time.time() + timeout_sec
    jsonl_url = ""
    while True:
        if is_cancelled and is_cancelled():
            raise InterruptedError("CANCELLED")
        if time.time() > deadline:
            raise RuntimeError(f"PaddleOCR 云端任务超时（>{timeout_sec}s，jobId={job_id}）")

        try:
            poll_resp = requests.get(f"{PADDLE_JOB_URL}/{job_id}", headers=headers, timeout=30)
        except requests.RequestException as e:
            if on_progress:
                on_progress(0, len(page_numbers_1based), f"轮询网络波动，重试中... ({e})")
            time.sleep(poll_interval)
            continue

        if poll_resp.status_code != 200:
            raise RuntimeError(f"查询 PaddleOCR 任务状态失败 (HTTP {poll_resp.status_code})：{poll_resp.text[:300]}")

        pdata = (poll_resp.json() or {}).get("data") or {}
        state = pdata.get("state")
        prog = pdata.get("extractProgress") or {}
        total_p = int(prog.get("totalPages") or len(page_numbers_1based))
        done_p = int(prog.get("extractedPages") or 0)

        if state == "pending":
            if on_progress:
                on_progress(0, total_p, f"{model} 云端排队中...")
        elif state == "running":
            if on_progress:
                on_progress(done_p, total_p, f"{model} 云端识别中：{done_p}/{total_p} 页")
        elif state == "done":
            jsonl_url = (pdata.get("resultUrl") or {}).get("jsonUrl") or ""
            if on_progress:
                on_progress(total_p, total_p, f"{model} 云端识别完成，正在拉取 Markdown 与插图...")
            break
        elif state == "failed":
            err_msg = pdata.get("errorMsg") or "未知错误"
            raise RuntimeError(f"PaddleOCR 云端解析失败：{err_msg}")
        else:
            if on_progress:
                on_progress(done_p, total_p, f"{model} 状态：{state or 'processing'}...")

        # 分段 sleep 以便秒级响应取消
        slept = 0.0
        while slept < poll_interval:
            if is_cancelled and is_cancelled():
                raise InterruptedError("CANCELLED")
            step = min(0.5, poll_interval - slept)
            time.sleep(step)
            slept += step

    if not jsonl_url:
        raise RuntimeError("云端任务已完成但未返回 resultUrl.jsonUrl")

    # 4. 下载并解析 JSONL，提取逐页 Markdown 和图片
    jsonl_resp = requests.get(jsonl_url, timeout=180)
    jsonl_resp.raise_for_status()
    jsonl_resp.encoding = "utf-8"

    # 保存云端返回的原始 JSONL（含版面 bbox / 标签 / OCR 行），供按比例去页眉与二次分析
    try:
        raw_name = chunk_temp_pdf.stem.replace("_slice", "paddle_raw") + ".jsonl"
        (chunk_temp_pdf.parent / raw_name).write_text(jsonl_resp.text, encoding="utf-8")
    except Exception:
        pass

    assets_root = job_out_dir / "assets"
    assets_root.mkdir(parents=True, exist_ok=True)

    page_items: List[Dict] = []
    md_parts: List[str] = []
    local_page_idx = 0

    for raw_line in jsonl_resp.text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if is_cancelled and is_cancelled():
            raise InterruptedError("CANCELLED")

        obj = json.loads(line)
        result = obj.get("result") or {}
        layout_results = result.get("layoutParsingResults") or []
        for res in layout_results:
            orig_page = (
                page_numbers_1based[local_page_idx]
                if local_page_idx < len(page_numbers_1based)
                else (page_numbers_1based[-1] + (local_page_idx - len(page_numbers_1based) + 1))
            )
            local_page_idx += 1

            md_obj = res.get("markdown") or {}
            md_text = md_obj.get("text") or ""
            md_images = md_obj.get("images") or {}

            path_map: Dict[str, str] = {}
            saved_imgs: List[str] = []
            ignored_img_keys: List[str] = []
            for img_key, img_url in md_images.items():
                if not img_url:
                    continue
                if filter_hf_images and _is_header_footer_image_key(img_key):
                    ignored_img_keys.append(img_key)
                    continue
                safe_sub = _safe_rel_path(img_key)
                rel_asset = f"assets/p{orig_page:04d}/{safe_sub}"
                dst_img = job_out_dir / rel_asset
                dst_img.parent.mkdir(parents=True, exist_ok=True)
                try:
                    img_r = requests.get(img_url, timeout=60)
                    if img_r.status_code == 200:
                        dst_img.write_bytes(img_r.content)
                        if enhance_images:
                            try:
                                bkp = job_out_dir / "assets_orig" / f"p{orig_page:04d}" / safe_sub
                                enhance_image_file(dst_img, backup_path=bkp)
                            except Exception:
                                pass
                        path_map[img_key] = rel_asset
                        saved_imgs.append(rel_asset)
                except Exception:
                    pass

            if ignored_img_keys:
                md_text = _strip_ignored_image_refs(md_text, ignored_img_keys)
            md_text = _rewrite_md_image_paths(md_text, path_map).strip()
            item = {
                "page": orig_page,
                "markdown": md_text,
                "images": saved_imgs,
            }
            try:
                item.update(_extract_page_layout(res))
            except Exception:
                pass
            page_items.append(item)
            md_parts.append(f"<!-- page {orig_page} -->\n\n{md_text}")

    # 清理临时切片 PDF
    try:
        if chunk_temp_pdf.exists():
            chunk_temp_pdf.unlink()
    except Exception:
        pass

    return page_items, "\n\n".join(md_parts)
