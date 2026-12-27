"""
公考通 · PDF 智能识别工作台后端 (FastAPI + PaddleOCR-VL-1.8 云端 API + 本地 MinerU GPU)
功能:
  - 文档预览库：上传或秒加载本地 PDF，服务端高速渲染逐页缩略图与高清预览
  - 双引擎队列：支持百度 AI Studio PaddleOCR-VL-1.8 / PP-OCRv6 / PP-StructureV3 与本地 MinerU GPU
  - 可视化精准选页：仅切片所选页码上传云端或送入本地引擎，省额度、支持分块断点续传
  - 左右对照工作台：按页 1:1 映射识别结果、支持插图资源加载、在线微调 Markdown、导出 .md / .html
"""
import hashlib
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Dict, List, Optional

import pypdfium2 as pdfium
import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from image_enhance import enhance_job_assets, enhance_pil_image, revert_job_assets
from paddle_client import SUPPORTED_PADDLE_MODELS, run_paddle_ocr_chunk
from postprocess import (
    clean_and_merge_markdown,
    detect_repeated_page_headers,
    is_noise_line,
    polish_markdown_text,
    render_markdown_fragment,
    render_standalone_html,
    strip_headers_by_layout,
    strip_page_top_headers,
)

STUDIO_DIR = Path(__file__).resolve().parent
REPO_ROOT = STUDIO_DIR.parent.parent
MINERU_BIN_DIR = REPO_ROOT / 'companion' / 'models' / 'mineru_venv' / 'Scripts'
MINERU_EXE = MINERU_BIN_DIR / 'mineru.exe'

WORK_ROOT = STUDIO_DIR / 'workspace'
UPLOAD_DIR = WORK_ROOT / 'uploads'
OUTPUT_DIR = WORK_ROOT / 'outputs'
CACHE_DIR = WORK_ROOT / 'render_cache'
JOBS_FILE = WORK_ROOT / 'jobs.json'
DOCS_FILE = WORK_ROOT / 'docs.json'
CONFIG_FILE = WORK_ROOT / 'config.json'

UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
CACHE_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title='PDF 智能识别工作台 (PaddleOCR-VL-1.8 + MinerU)')
STATIC_DIR = STUDIO_DIR / 'static'
STATIC_DIR.mkdir(parents=True, exist_ok=True)
app.mount('/static', StaticFiles(directory=str(STATIC_DIR)), name='static')

jobs_lock = threading.Lock()
jobs_map: Dict[str, dict] = {}
docs_lock = threading.Lock()
docs_map: Dict[str, dict] = {}
config_lock = threading.Lock()
render_lock = threading.Lock()

job_queue: "queue.Queue[str]" = queue.Queue()
mineru_state = {'ready': False, 'message': '按需启动（本地 GPU）'}
active_proc_lock = threading.Lock()
active_proc: Optional[subprocess.Popen] = None

# 大 PDF 句柄 LRU 缓存（避免 200MB+ PDF 每次渲染单页都重复解析整个文件）
_pdf_handle_cache: Dict[str, Any] = {}
_pdf_handle_order: List[str] = []
_PDF_HANDLE_MAX = 3


def _get_cached_pdf_doc(pdf_path: str):
    """需在 render_lock 保护下调用：复用已打开的 PdfDocument 句柄。"""
    key = os.path.abspath(pdf_path)
    doc = _pdf_handle_cache.get(key)
    if doc is not None:
        if key in _pdf_handle_order:
            _pdf_handle_order.remove(key)
        _pdf_handle_order.append(key)
        return doc
    doc = pdfium.PdfDocument(key)
    _pdf_handle_cache[key] = doc
    _pdf_handle_order.append(key)
    while len(_pdf_handle_order) > _PDF_HANDLE_MAX:
        old_key = _pdf_handle_order.pop(0)
        old_doc = _pdf_handle_cache.pop(old_key, None)
        if old_doc is not None:
            try:
                old_doc.close()
            except Exception:
                pass
    return doc

DEFAULT_CONFIG: Dict[str, Any] = {
    'paddleToken': '',
    'defaultEngine': 'paddle',
    'paddleModel': 'PaddleOCR-VL-1.8',
    'paddleOptions': {
        # 图像预处理
        'useDocOrientationClassify': False,
        'useDocUnwarping': False,
        'useTextlineOrientation': False,
        # 版面分析与结构化
        'useLayoutDetection': True,
        'useChartRecognition': False,
        'useSealRecognition': False,
        'useOcrForImageBlock': False,
        'mergeTables': True,
        'relevelTitles': False,
        'restructurePages': False,
        'layoutNms': True,
        'layoutShapeMode': 'auto',
        'prettifyMarkdown': True,
        'markdownIgnoreLabels': ['number', 'header', 'header_image', 'footer', 'footer_image', 'aside_text'],
        # VLM 推理参数
        'promptLabel': 'ocr',
        'temperature': 0.0,
        'topP': 1.0,
        'repetitionPenalty': 1.0,
        'minPixels': 147384,
        'maxPixels': 2822400,
        # 本地后处理增强
        'keepFootnotes': True,
        'filterHeaderFooterImages': True,
        'enhanceImages': True,
    },
    'defaultChunkSize': 20,
}


# ---------------------------------------------------------------------------
# 配置管理（保存在 workspace/config.json，已加入 .gitignore 不会进 Git）
# ---------------------------------------------------------------------------

def _load_config() -> dict:
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    if CONFIG_FILE.exists():
        try:
            saved = json.loads(CONFIG_FILE.read_text(encoding='utf-8'))
            if isinstance(saved, dict):
                cfg.update({k: v for k, v in saved.items() if k != 'paddleOptions'})
                if isinstance(saved.get('paddleOptions'), dict):
                    cfg['paddleOptions'].update(saved['paddleOptions'])
        except Exception:
            pass
    if not cfg.get('paddleToken'):
        env_tok = os.environ.get('PADDLE_OCR_TOKEN') or os.environ.get('AISTUDIO_TOKEN') or ''
        if env_tok.strip():
            cfg['paddleToken'] = env_tok.strip()
    return cfg


def _save_config(cfg: dict):
    with config_lock:
        CONFIG_FILE.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding='utf-8')


def _mask_token(tok: str) -> str:
    t = (tok or '').strip()
    if not t:
        return ''
    if len(t) <= 8:
        return '*' * len(t)
    return t[:4] + '****' + t[-4:]


# ---------------------------------------------------------------------------
# 文档库管理（预览与选页）
# ---------------------------------------------------------------------------

def _save_docs():
    try:
        with docs_lock:
            data = list(docs_map.values())
        DOCS_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception:
        pass


def _make_doc_id(source_path: str) -> str:
    norm = os.path.abspath(source_path).lower()
    return hashlib.md5(norm.encode('utf-8')).hexdigest()[:12]


def _register_doc(name: str, source_path: str) -> dict:
    abs_path = os.path.abspath(source_path)
    if not os.path.isfile(abs_path):
        raise FileNotFoundError(f'找不到 PDF 文件：{abs_path}')
    doc_id = _make_doc_id(abs_path)
    size_mb = round(os.path.getsize(abs_path) / (1024 * 1024), 2)
    total_pages = _count_pdf_pages(abs_path)
    now_ms = int(time.time() * 1000)
    doc = {
        'id': doc_id,
        'name': name or os.path.basename(abs_path),
        'sourcePath': abs_path,
        'sizeMb': size_mb,
        'totalPages': total_pages,
        'updatedAt': now_ms,
    }
    with docs_lock:
        existing = docs_map.get(doc_id)
        if existing:
            doc['createdAt'] = existing.get('createdAt', now_ms)
        else:
            doc['createdAt'] = now_ms
        docs_map[doc_id] = doc
    _save_docs()
    return doc


def _load_docs():
    if DOCS_FILE.exists():
        try:
            arr = json.loads(DOCS_FILE.read_text(encoding='utf-8'))
            for d in arr:
                if d.get('sourcePath') and os.path.isfile(d['sourcePath']):
                    docs_map[d['id']] = d
        except Exception:
            pass
    # 把历史任务中的 PDF 也自动注册进文档库，方便直接点开对照预览
    changed = False
    for j in list(jobs_map.values()):
        sp = j.get('sourcePath') or ''
        if sp and os.path.isfile(sp):
            doc_id = j.get('docId') or _make_doc_id(sp)
            if not j.get('docId'):
                j['docId'] = doc_id
            if doc_id not in docs_map:
                try:
                    docs_map[doc_id] = {
                        'id': doc_id,
                        'name': j.get('name') or os.path.basename(sp),
                        'sourcePath': os.path.abspath(sp),
                        'sizeMb': j.get('sizeMb') or round(os.path.getsize(sp) / (1024 * 1024), 2),
                        'totalPages': j.get('totalPages') or _count_pdf_pages(sp),
                        'createdAt': j.get('createdAt') or int(time.time() * 1000),
                        'updatedAt': j.get('createdAt') or int(time.time() * 1000),
                    }
                    changed = True
                except Exception:
                    pass
    if changed:
        _save_docs()


# ---------------------------------------------------------------------------
# PDF 渲染缓存（缩略图 + 高清页图）
# ---------------------------------------------------------------------------

def _count_pdf_pages(pdf_path: str) -> int:
    with render_lock:
        doc = _get_cached_pdf_doc(pdf_path)
        return len(doc)


def _render_pdf_page_to_jpg(doc_id: str, pdf_path: str, page_num: int, dpi: int = 120, is_thumb: bool = False) -> Path:
    doc_cache = CACHE_DIR / doc_id
    doc_cache.mkdir(parents=True, exist_ok=True)
    cache_name = f't_{page_num:04d}.jpg' if is_thumb else f'p_{page_num:04d}_d{dpi}.jpg'
    cache_path = doc_cache / cache_name
    if cache_path.exists() and cache_path.stat().st_size > 200:
        return cache_path

    scale = 0.24 if is_thumb else max(0.75, min(3.0, dpi / 72.0))
    quality = 68 if is_thumb else 82

    with render_lock:
        if cache_path.exists() and cache_path.stat().st_size > 200:
            return cache_path
        pdf_doc = _get_cached_pdf_doc(pdf_path)
        if page_num < 1 or page_num > len(pdf_doc):
            raise HTTPException(status_code=404, detail=f'页码越界：{page_num}（共 {len(pdf_doc)} 页）')
        page = pdf_doc[page_num - 1]
        try:
            bitmap = page.render(scale=scale)
            try:
                pil_img = bitmap.to_pil()
                if pil_img.mode != 'RGB':
                    pil_img = pil_img.convert('RGB')
                if is_thumb and pil_img.width > 160:
                    ratio = 160 / float(pil_img.width)
                    pil_img = pil_img.resize((160, max(1, int(pil_img.height * ratio))))
                tmp_path = cache_path.with_suffix('.tmp.jpg')
                pil_img.save(tmp_path, format='JPEG', quality=quality)
                tmp_path.replace(cache_path)
            finally:
                bitmap.close()
        finally:
            page.close()
    return cache_path


# ---------------------------------------------------------------------------
# MinerU 本地引擎控制
# ---------------------------------------------------------------------------

def _kill_active_proc():
    global active_proc
    with active_proc_lock:
        p = active_proc
        if p and p.poll() is None:
            try:
                p.terminate()
                p.wait(timeout=3)
            except Exception:
                try:
                    p.kill()
                except Exception:
                    pass
        active_proc = None


def _run_mineru_parse_chunk(cmd: list, timeout_sec: int, job_id: str) -> tuple:
    global active_proc
    p = subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding='utf-8',
        errors='ignore',
    )
    with active_proc_lock:
        active_proc = p

    deadline = time.time() + timeout_sec
    try:
        while p.poll() is None:
            with jobs_lock:
                j = jobs_map.get(job_id)
                cancelled = bool(j and j.get('cancelRequested'))
            if cancelled:
                _kill_active_proc()
                return -99, '', 'CANCELLED'
            if time.time() > deadline:
                _kill_active_proc()
                return -98, '', f'TIMEOUT({timeout_sec}s)'
            time.sleep(0.6)
        out, err = p.communicate(timeout=5)
        return p.returncode, (out or ''), (err or '')
    finally:
        with active_proc_lock:
            if active_proc is p:
                active_proc = None


def restart_mineru_server():
    mineru_state['ready'] = False
    mineru_state['message'] = '正在重启本地 MinerU GPU 服务...'
    _kill_active_proc()
    try:
        subprocess.run(
            [str(MINERU_EXE), 'server', 'stop'],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            timeout=20,
        )
    except Exception:
        pass
    time.sleep(2)
    ensure_mineru_server_ready()


def ensure_mineru_server_ready():
    if not MINERU_EXE.exists():
        raise RuntimeError(f'未找到 MinerU 可执行文件: {MINERU_EXE}')

    mineru_state['message'] = '正在检查/启动本地 MinerU GPU 服务...'
    st = subprocess.run(
        [str(MINERU_EXE), 'server', 'status'],
        capture_output=True, text=True, encoding='utf-8', errors='ignore', timeout=20,
    )
    out_txt = (st.stdout or '') + (st.stderr or '')
    if st.returncode != 0 or '未运行' in out_txt or '未在运行' in out_txt:
        subprocess.run(
            [str(MINERU_EXE), 'server', 'start'],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            timeout=30,
        )
        subprocess.run(
            [str(MINERU_EXE), 'config', 'set', 'parse_server.local.mode', 'managed'],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            timeout=20,
        )

    for i in range(45):
        mineru_state['message'] = f'正在加载本地 MinerU GPU 引擎... ({i * 2}s)'
        st2 = subprocess.run(
            [str(MINERU_EXE), 'server', 'status'],
            capture_output=True, text=True, encoding='utf-8', errors='ignore', timeout=20,
        )
        txt = (st2.stdout or '') + (st2.stderr or '')
        lines = txt.splitlines()
        local_ok = any(('本地' in ln) and ('│ 是' in ln) and ('启动中' not in ln) for ln in lines)
        if local_ok:
            mineru_state['ready'] = True
            mineru_state['message'] = '本地 MinerU GPU 引擎就绪'
            return
        time.sleep(2)

    mineru_state['ready'] = True
    mineru_state['message'] = '本地 MinerU 引擎运行中'


# ---------------------------------------------------------------------------
# 任务持久化与页码切分
# ---------------------------------------------------------------------------

def _save_jobs():
    try:
        with jobs_lock:
            data = list(jobs_map.values())
        JOBS_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception:
        pass


def _load_jobs():
    if not JOBS_FILE.exists():
        return
    try:
        arr = json.loads(JOBS_FILE.read_text(encoding='utf-8'))
        for j in arr:
            if not j.get('engine'):
                j['engine'] = 'mineru'
            if j.get('status') in ('queued', 'running'):
                j['status'] = 'paused'
                j['message'] = '上次程序退出时中断，点击「继续/重试」即可断点续跑'
            jobs_map[j['id']] = j
    except Exception:
        pass


def _parse_page_list(pages_spec: str, total_pages: int) -> List[int]:
    spec = (pages_spec or 'all').strip().lower()
    if not spec or spec == 'all':
        return list(range(1, total_pages + 1))
    pages: List[int] = []
    for part in re.split(r'[,，\s]+', spec):
        part = part.strip()
        if not part:
            continue
        if '-' in part:
            a_s, b_s = part.split('-', 1)
            a = max(1, int(a_s.strip()))
            b = min(total_pages, int(b_s.strip()))
            if a <= b:
                pages.extend(range(a, b + 1))
        else:
            p = int(part)
            if 1 <= p <= total_pages:
                pages.append(p)
    seen = set()
    out = []
    for p in pages:
        if p not in seen:
            seen.add(p)
            out.append(p)
    return out


def _chunk_pages(pages: List[int], chunk_size: int) -> list:
    chunks = []
    for i in range(0, len(pages), chunk_size):
        sub = pages[i:i + chunk_size]
        ranges = []
        s = e = sub[0]
        for x in sub[1:]:
            if x == e + 1:
                e = x
            else:
                ranges.append(f'{s}-{e}' if s != e else str(s))
                s = e = x
        ranges.append(f'{s}-{e}' if s != e else str(s))
        chunks.append((','.join(ranges), sub))
    return chunks


def _locator_to_rel_asset(locator: str) -> str:
    m_p = re.search(r'page:(\d+)', locator)
    m_b = re.search(r'block:(\d+)', locator)
    if m_p and m_b:
        return f'assets/mineru/p{int(m_p.group(1)):04d}_b{int(m_b.group(1)):03d}.png'
    safe = re.sub(r'[^a-zA-Z0-9_-]+', '_', locator).strip('_')
    return f'assets/mineru/{safe}.png'


def _export_mineru_locators(locators: List[str], job_out_dir: Path, on_progress=None) -> Dict[str, str]:
    """从本地 MinerU 文档库缓存批量导出图片定位符（纯离线 0 Token）。"""
    unique_locs = sorted(set(locators))
    if not unique_locs or not MINERU_EXE.exists():
        return {}

    ensure_mineru_server_ready()
    (job_out_dir / 'assets' / 'mineru').mkdir(parents=True, exist_ok=True)

    mapping: Dict[str, str] = {}
    todo: List[tuple] = []
    for loc in unique_locs:
        rel = _locator_to_rel_asset(loc)
        dst = job_out_dir / rel
        if dst.is_file() and dst.stat().st_size > 200:
            mapping[loc] = rel
        else:
            todo.append((loc, rel, dst))

    done_cnt = len(mapping)
    total_cnt = len(unique_locs)
    if on_progress:
        on_progress(done_cnt, total_cnt)

    def _export_one(item):
        loc, rel, dst = item
        try:
            r = subprocess.run(
                [str(MINERU_EXE), 'read', loc, '-f', 'image', '-o', str(dst)],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                encoding='utf-8',
                errors='ignore',
                timeout=40,
            )
            if r.returncode == 0 and dst.is_file() and dst.stat().st_size > 200:
                return loc, rel
        except Exception:
            pass
        return loc, ''

    if todo:
        with ThreadPoolExecutor(max_workers=4) as ex:
            futs = [ex.submit(_export_one, it) for it in todo]
            for fut in as_completed(futs):
                loc, rel = fut.result()
                if rel:
                    mapping[loc] = rel
                done_cnt += 1
                if on_progress and (done_cnt % 5 == 0 or done_cnt == total_cnt):
                    on_progress(done_cnt, total_cnt)

    return mapping


def _replace_locators_in_text(text: str, mapping: Dict[str, str]) -> str:
    if not mapping or not text:
        return text
    out = text
    for loc, rel in mapping.items():
        out = out.replace(loc, rel)
    return out


def _restore_mineru_images_for_job(job_id: str):
    """后台任务：为已完成的本地 MinerU 任务一键补全全部插图。"""
    with jobs_lock:
        job = jobs_map.get(job_id)
        if not job:
            return
        job['restoringImages'] = True
        job['message'] = '正在扫描本地 MinerU 图片定位符...'
    _save_jobs()

    try:
        job_out_dir = Path(job.get('outputDir') or (OUTPUT_DIR / job_id))
        pages_dict = _ensure_job_pages_dict(job_id, job)

        all_locs = set()
        for entry in pages_dict.values():
            all_locs.update(re.findall(r'doc:[a-zA-Z0-9_:/-]+', entry.get('markdown') or ''))

        md_path = Path(job['outputMd']) if job.get('outputMd') and os.path.isfile(job['outputMd']) else None
        raw_candidates = list(job_out_dir.glob('*_raw.md')) if job_out_dir.is_dir() else []
        if md_path:
            all_locs.update(re.findall(r'doc:[a-zA-Z0-9_:/-]+', md_path.read_text(encoding='utf-8', errors='ignore')))

        if not all_locs:
            with jobs_lock:
                job['restoringImages'] = False
                job['message'] = '未发现待还原的 MinerU 图片占位符'
            _save_jobs()
            return

        def _on_prog(done_c: int, tot_c: int):
            with jobs_lock:
                job['message'] = f'正在从本地 MinerU 缓存导出插图：{done_c}/{tot_c} 张（0 Token）...'

        mapping = _export_mineru_locators(list(all_locs), job_out_dir, on_progress=_on_prog)

        # 替换 pages.json、_raw.md、.md 并重建 .html
        if mapping:
            for k, entry in pages_dict.items():
                md_s = entry.get('markdown') or ''
                new_md = _replace_locators_in_text(md_s, mapping)
                entry['markdown'] = new_md
                entry['images'] = sorted(set(re.findall(r'assets/mineru/[^\s)"\']+', new_md)))
            pages_json_path = Path(job.get('pagesJson') or (job_out_dir / 'pages.json'))
            pages_json_path.write_text(json.dumps(pages_dict, ensure_ascii=False), encoding='utf-8')

            for rp in raw_candidates:
                rp.write_text(_replace_locators_in_text(rp.read_text(encoding='utf-8', errors='ignore'), mapping), encoding='utf-8')

            if md_path:
                new_merged = _replace_locators_in_text(md_path.read_text(encoding='utf-8', errors='ignore'), mapping)
                md_path.write_text(new_merged, encoding='utf-8')
                stem = re.sub(r'[\\/:*?"<>|]+', '_', Path(job['name']).stem)
                html_path = Path(job.get('outputHtml') or (job_out_dir / f'{stem}.html'))
                html_path.write_text(render_standalone_html(new_merged, title=stem, asset_base_url=''), encoding='utf-8')

        with jobs_lock:
            job['restoringImages'] = False
            job['imagesRestored'] = len(mapping)
            job['message'] = f'已完成 [MinerU]（{job.get("targetPagesCount", 0)} 页，已本地还原 {len(mapping)} 张插图）'
        _save_jobs()
    except Exception as e:
        with jobs_lock:
            job['restoringImages'] = False
            job['message'] = f'插图还原失败：{e}'
        _save_jobs()


def _extract_pages_from_mineru_md(chunk_md_text: str, p_nums: List[int]) -> Dict[str, dict]:
    """尝试根据 MinerU 输出的 `<!-- page X of Y -->` 标记拆分为逐页内容。"""
    pattern = re.compile(r'<!--\s*page\s+(\d+)\s+of\s+\d+\s*-->', re.IGNORECASE)
    matches = list(pattern.finditer(chunk_md_text))
    result: Dict[str, dict] = {}
    if matches:
        for idx, m in enumerate(matches):
            start = m.end()
            end = matches[idx + 1].start() if idx + 1 < len(matches) else len(chunk_md_text)
            seg = chunk_md_text[start:end].strip()
            orig_page = p_nums[idx] if idx < len(p_nums) else int(m.group(1))
            result[str(orig_page)] = {'page': orig_page, 'markdown': seg, 'images': []}
    elif p_nums:
        # 如果未输出分页注释，则挂在首批起始页上，并附带说明
        first_p = p_nums[0]
        result[str(first_p)] = {'page': first_p, 'markdown': chunk_md_text.strip(), 'images': []}
    return result


# ---------------------------------------------------------------------------
# 双引擎后台执行（PaddleOCR-VL-1.8 云端 API & MinerU 本地 GPU）
# ---------------------------------------------------------------------------

def _finalize_job_outputs(job_id: str, job: dict, raw_parts: List[str], pages_dict: Dict[str, dict], target_pages: List[int]):
    job_out_dir = OUTPUT_DIR / job_id
    job_out_dir.mkdir(parents=True, exist_ok=True)

    with jobs_lock:
        job['message'] = '正在合并跨页表格与生成高清预览...'
    _save_jobs()

    combined_raw = '\n\n'.join(raw_parts)
    stem = re.sub(r'[\\/:*?"<>|]+', '_', Path(job['name']).stem)
    raw_md_path = job_out_dir / f'{stem}_raw.md'
    merged_md_path = job_out_dir / f'{stem}.md'
    html_path = job_out_dir / f'{stem}.html'
    pages_json_path = job_out_dir / 'pages.json'

    raw_md_path.write_text(combined_raw, encoding='utf-8')
    enable_clean = bool(job.get('mergeTables', True))
    if enable_clean and pages_dict:
        extra_hdrs = detect_repeated_page_headers(combined_raw.splitlines())
        for entry in pages_dict.values():
            raw_p = entry.get('markdown') or ''
            if entry.get('layout') or entry.get('bandLines'):
                raw_p, _ = strip_headers_by_layout(
                    raw_p, entry.get('layout'), entry.get('bandLines'), entry.get('pageSize'),
                )
            step1 = strip_page_top_headers(raw_p, extra_headers=extra_hdrs)
            entry['markdown'] = polish_markdown_text(step1).strip()
        # 用清理后的逐页内容重建合并稿，保证下载的 .md 同样去除了页眉
        ordered_keys = sorted(pages_dict.keys(), key=lambda x: int(x) if str(x).isdigit() else 999999)
        rebuilt_raw = '\n\n'.join(f"<!-- page {k} -->\n\n{pages_dict[k].get('markdown', '')}" for k in ordered_keys)
        final_md = clean_and_merge_markdown(rebuilt_raw, enable_merge=True)
    else:
        final_md = clean_and_merge_markdown(combined_raw, enable_merge=enable_clean)
    merged_md_path.write_text(final_md, encoding='utf-8')
    html_text = render_standalone_html(final_md, title=stem, asset_base_url='')
    html_path.write_text(html_text, encoding='utf-8')
    pages_json_path.write_text(json.dumps(pages_dict, ensure_ascii=False, indent=2), encoding='utf-8')

    with jobs_lock:
        job['status'] = 'done'
        job['progress'] = 100.0
        job['donePages'] = len(target_pages)
        job['finishedAt'] = int(time.time() * 1000)
        job['outputDir'] = str(job_out_dir)
        job['outputMd'] = str(merged_md_path)
        job['outputHtml'] = str(html_path)
        job['pagesJson'] = str(pages_json_path)
        job['chars'] = len(final_md)
        engine_label = job.get('paddleModel') if job.get('engine') == 'paddle' else 'MinerU'
        job['message'] = f'已完成 [{engine_label}]（{len(target_pages)} 页，共 {len(final_md):,} 字）'
    _save_jobs()


def _process_paddle_job(job_id: str, job: dict, pdf_path: str, target_pages: List[int]):
    cfg = _load_config()
    token = (cfg.get('paddleToken') or '').strip()
    if not token:
        raise RuntimeError('尚未配置百度 AI Studio 访问令牌（Token），请点击右上角「API 设置」填写后再试')

    model = job.get('paddleModel') or cfg.get('paddleModel') or 'PaddleOCR-VL-1.8'
    opt = job.get('paddleOptions') or cfg.get('paddleOptions') or {}
    chunk_size = max(1, min(100, int(job.get('chunkSize') or 20)))
    chunks = _chunk_pages(target_pages, chunk_size)

    job_out_dir = OUTPUT_DIR / job_id
    chunks_dir = job_out_dir / 'chunks'
    chunks_dir.mkdir(parents=True, exist_ok=True)

    done_pages = 0
    raw_parts: List[str] = []
    pages_dict: Dict[str, dict] = {}

    def _is_cancelled() -> bool:
        with jobs_lock:
            j = jobs_map.get(job_id)
            return bool(j and j.get('cancelRequested'))

    for c_idx, (p_spec, p_nums) in enumerate(chunks, 1):
        if _is_cancelled():
            with jobs_lock:
                job['status'] = 'cancelled'
                job['message'] = f'已取消（已缓存 {done_pages}/{len(target_pages)} 页）'
            _save_jobs()
            return

        cache_json = chunks_dir / f'paddle_{c_idx:04d}_{p_spec.replace(",", "_")}.json'
        if cache_json.exists() and cache_json.stat().st_size > 10:
            cached = json.loads(cache_json.read_text(encoding='utf-8'))
            page_items = cached.get('pages') or []
            chunk_md = cached.get('markdown') or ''
        else:
            temp_pdf = chunks_dir / f'_slice_{c_idx:04d}.pdf'

            def _on_prog(ext_p: int, tot_p: int, msg: str):
                cur_done = done_pages + min(ext_p, len(p_nums))
                pct = round(cur_done / max(1, len(target_pages)) * 100, 1)
                with jobs_lock:
                    job['donePages'] = cur_done
                    job['progress'] = min(99.0, pct)
                    job['message'] = f'第 {c_idx}/{len(chunks)} 批（页码 {p_spec}）：{msg}'
                _save_jobs()

            try:
                page_items, chunk_md = run_paddle_ocr_chunk(
                    pdf_path=pdf_path,
                    page_numbers_1based=p_nums,
                    token=token,
                    model=model,
                    optional_payload=opt,
                    job_out_dir=job_out_dir,
                    chunk_temp_pdf=temp_pdf,
                    on_progress=_on_prog,
                    is_cancelled=_is_cancelled,
                )
            except InterruptedError:
                with jobs_lock:
                    job['status'] = 'cancelled'
                    job['message'] = f'已立即取消（已缓存 {done_pages}/{len(target_pages)} 页）'
                _save_jobs()
                return

            cache_json.write_text(
                json.dumps({'pages': page_items, 'markdown': chunk_md}, ensure_ascii=False, indent=2),
                encoding='utf-8',
            )

        raw_parts.append(chunk_md)
        for item in page_items:
            pages_dict[str(item['page'])] = item

        done_pages += len(p_nums)
        with jobs_lock:
            job['donePages'] = done_pages
            job['targetPagesCount'] = len(target_pages)
            job['progress'] = round(done_pages / max(1, len(target_pages)) * 100, 1)
            job['message'] = f'已完成第 {c_idx}/{len(chunks)} 批（{done_pages}/{len(target_pages)} 页）'
        _save_jobs()

        # 实时写入 pages.json，支持识别过程中就能先看已完成的页面
        (job_out_dir / 'pages.json').write_text(json.dumps(pages_dict, ensure_ascii=False, indent=2), encoding='utf-8')
        with jobs_lock:
            job['pagesJson'] = str(job_out_dir / 'pages.json')

    _finalize_job_outputs(job_id, job, raw_parts, pages_dict, target_pages)


def _process_mineru_job(job_id: str, job: dict, pdf_path: str, target_pages: List[int]):
    with jobs_lock:
        job['message'] = '正在启动本地 MinerU GPU 引擎...'
    _save_jobs()
    ensure_mineru_server_ready()

    chunk_size = max(5, min(50, int(job.get('chunkSize') or 20)))
    chunks = _chunk_pages(target_pages, chunk_size)

    job_out_dir = OUTPUT_DIR / job_id
    chunks_dir = job_out_dir / 'chunks'
    chunks_dir.mkdir(parents=True, exist_ok=True)

    done_pages = 0
    raw_parts: List[str] = []
    pages_dict: Dict[str, dict] = {}
    tier = job.get('tier') or 'standard'

    for c_idx, (p_spec, p_nums) in enumerate(chunks, 1):
        with jobs_lock:
            if job.get('cancelRequested'):
                job['status'] = 'cancelled'
                job['message'] = f'已取消（已缓存 {done_pages}/{len(target_pages)} 页）'
                _save_jobs()
                return
            job['message'] = f'正在解析第 {c_idx}/{len(chunks)} 批（页码 {p_spec}）...'
        _save_jobs()

        chunk_md = chunks_dir / f'chunk_{c_idx:04d}_{p_spec.replace(",", "_")}.md'
        if not (chunk_md.exists() and chunk_md.stat().st_size > 20):
            cmd = [
                str(MINERU_EXE), 'parse', pdf_path,
                '-p', p_spec,
                '--tier', tier,
                '--wait', '900',
                '-o', str(chunk_md),
            ]
            chunk_timeout = max(360, len(p_nums) * 45 + 180)
            rc, out_s, err_s = -1, '', ''
            for attempt in range(4):
                rc, out_s, err_s = _run_mineru_parse_chunk(cmd, chunk_timeout, job_id)
                if rc == -99:
                    with jobs_lock:
                        job['status'] = 'cancelled'
                        job['message'] = f'已立即取消（已缓存 {done_pages}/{len(target_pages)} 页）'
                    _save_jobs()
                    return
                combined_out = out_s + '\n' + err_s
                if rc == 0 and chunk_md.exists() and chunk_md.stat().st_size > 20:
                    break
                if rc == -98 and attempt < 2:
                    with jobs_lock:
                        job['message'] = f'第 {c_idx}/{len(chunks)} 批超时（可能系统休眠或显存卡住），自动重启引擎重试...'
                    _save_jobs()
                    restart_mineru_server()
                    continue
                if 'not ready' in combined_out.lower() and attempt < 3:
                    with jobs_lock:
                        job['message'] = f'本地 GPU 模型预热中，等待重试第 {c_idx}/{len(chunks)} 批...'
                    time.sleep(8)
                    continue
                break
            if rc != 0 or not chunk_md.exists() or chunk_md.stat().st_size <= 20:
                err_tail = (out_s + '\n' + err_s).strip()[-300:]
                raise RuntimeError(f'第 {c_idx} 批（{p_spec}）解析失败：{err_tail}')

        md_txt = chunk_md.read_text(encoding='utf-8')
        raw_parts.append(md_txt)
        pages_dict.update(_extract_pages_from_mineru_md(md_txt, p_nums))

        done_pages += len(p_nums)
        with jobs_lock:
            job['donePages'] = done_pages
            job['targetPagesCount'] = len(target_pages)
            job['progress'] = round(done_pages / max(1, len(target_pages)) * 100, 1)
        _save_jobs()

    # 自动导出本次 MinerU 识别结果中的所有图片定位符（纯离线 0 Token）
    all_locs = []
    for part in raw_parts:
        all_locs.extend(re.findall(r'doc:[a-zA-Z0-9_:/-]+', part))
    if all_locs:
        def _on_img_prog(done_c: int, tot_c: int):
            with jobs_lock:
                job['message'] = f'正在从本地 MinerU 缓存导出插图：{done_c}/{tot_c} 张...'
        mapping = _export_mineru_locators(all_locs, job_out_dir, on_progress=_on_img_prog)
        if mapping:
            raw_parts = [_replace_locators_in_text(p, mapping) for p in raw_parts]
            for entry in pages_dict.values():
                entry['markdown'] = _replace_locators_in_text(entry.get('markdown') or '', mapping)
                entry['images'] = sorted(set(re.findall(r'assets/mineru/[^\s)"\']+', entry['markdown'])))
            if bool((job.get('paddleOptions') or {}).get('enhanceImages', True)):
                with jobs_lock:
                    job['message'] = '正在对插图执行去黄漂白与锐化增清（0 Token）...'
                enhance_job_assets(job_out_dir)
                with jobs_lock:
                    job['imagesEnhanced'] = True
                    job['assetVersion'] = int(time.time())

    _finalize_job_outputs(job_id, job, raw_parts, pages_dict, target_pages)


def _process_single_job(job_id: str):
    with jobs_lock:
        job = jobs_map.get(job_id)
        if not job or job.get('cancelRequested'):
            if job:
                job['status'] = 'cancelled'
                job['message'] = '已取消'
            return
        job['status'] = 'running'
        job['startedAt'] = int(time.time() * 1000)
        engine = job.get('engine') or 'mineru'
        job['message'] = (
            f"正在准备 {job.get('paddleModel') or 'PaddleOCR-VL-1.8'} 云端识别..."
            if engine == 'paddle'
            else '正在启动本地 MinerU GPU 引擎...'
        )
    _save_jobs()

    try:
        pdf_path = job['sourcePath']
        if not os.path.exists(pdf_path):
            raise FileNotFoundError(f'找不到 PDF 文件：{pdf_path}')

        total_pages = job['totalPages']
        target_pages = _parse_page_list(job['pagesSpec'], total_pages)
        if not target_pages:
            raise ValueError('页码范围为空，请检查页码设置')

        if engine == 'paddle':
            _process_paddle_job(job_id, job, pdf_path, target_pages)
        else:
            _process_mineru_job(job_id, job, pdf_path, target_pages)

    except Exception as e:
        with jobs_lock:
            job['status'] = 'error'
            job['message'] = str(e)
            job['finishedAt'] = int(time.time() * 1000)
        _save_jobs()


def _worker_loop():
    while True:
        job_id = job_queue.get()
        try:
            _process_single_job(job_id)
        finally:
            job_queue.task_done()


def _create_job(
    name: str,
    source_path: str,
    pages_spec: str,
    tier: str = 'standard',
    chunk_size: int = 20,
    merge_tables: bool = True,
    engine: str = 'paddle',
    paddle_model: str = 'PaddleOCR-VL-1.8',
    paddle_options: Optional[dict] = None,
) -> dict:
    doc = _register_doc(name, source_path)
    total_pages = doc['totalPages']
    target_pages = _parse_page_list(pages_spec, total_pages)
    if not target_pages:
        raise ValueError(f'无效的页码范围：{pages_spec}（文件共 {total_pages} 页）')

    engine = 'paddle' if engine == 'paddle' else 'mineru'
    jid = uuid.uuid4().hex[:10]
    engine_label = (paddle_model or 'PaddleOCR-VL-1.8') if engine == 'paddle' else f'MinerU({tier})'
    job = {
        'id': jid,
        'docId': doc['id'],
        'name': doc['name'],
        'sourcePath': doc['sourcePath'],
        'sizeMb': doc['sizeMb'],
        'totalPages': total_pages,
        'pagesSpec': pages_spec or 'all',
        'targetPagesCount': len(target_pages),
        'targetPages': target_pages,
        'donePages': 0,
        'progress': 0.0,
        'engine': engine,
        'paddleModel': paddle_model or 'PaddleOCR-VL-1.8',
        'paddleOptions': paddle_options or {},
        'tier': tier or 'standard',
        'chunkSize': chunk_size,
        'mergeTables': merge_tables,
        'status': 'queued',
        'message': f'排队中 [{engine_label}]（共 {len(target_pages)} 页）',
        'cancelRequested': False,
        'createdAt': int(time.time() * 1000),
        'startedAt': None,
        'finishedAt': None,
        'outputDir': '',
        'outputMd': '',
        'outputHtml': '',
        'pagesJson': '',
        'chars': 0,
    }
    with jobs_lock:
        jobs_map[jid] = job
    _save_jobs()
    job_queue.put(jid)
    return job


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------

class LocalPathReq(BaseModel):
    path: str
    pagesSpec: str = 'all'
    tier: str = 'standard'
    chunkSize: int = 20
    mergeTables: bool = True
    engine: str = 'paddle'
    paddleModel: str = 'PaddleOCR-VL-1.8'
    paddleOptions: Optional[dict] = None


class LocalDocReq(BaseModel):
    path: str


class StartJobReq(BaseModel):
    docId: str
    pagesSpec: str = 'all'
    engine: str = 'paddle'
    paddleModel: str = 'PaddleOCR-VL-1.8'
    paddleOptions: Optional[dict] = None
    tier: str = 'standard'
    chunkSize: int = 20
    mergeTables: bool = True


class ConfigUpdateReq(BaseModel):
    paddleToken: Optional[str] = None
    defaultEngine: Optional[str] = None
    paddleModel: Optional[str] = None
    paddleOptions: Optional[dict] = None
    defaultChunkSize: Optional[int] = None


class SaveMarkdownReq(BaseModel):
    markdown: str
    page: Optional[int] = None


class RenderPreviewReq(BaseModel):
    markdown: str
    jobId: Optional[str] = None


# ---------------------------------------------------------------------------
# FastAPI Routes
# ---------------------------------------------------------------------------

@app.get('/', response_class=HTMLResponse)
def index_page():
    return (STUDIO_DIR / 'index.html').read_text(encoding='utf-8')


@app.get('/api/status')
def api_status():
    cfg = _load_config()
    with jobs_lock:
        ordered_jobs = sorted(jobs_map.values(), key=lambda x: -int(x.get('createdAt') or 0))
    with docs_lock:
        ordered_docs = sorted(docs_map.values(), key=lambda x: -int(x.get('updatedAt') or 0))
    return {
        'mineru': mineru_state,
        'paddle': {
            'tokenSet': bool((cfg.get('paddleToken') or '').strip()),
            'tokenMasked': _mask_token(cfg.get('paddleToken') or ''),
            'defaultModel': cfg.get('paddleModel') or 'PaddleOCR-VL-1.8',
            'models': SUPPORTED_PADDLE_MODELS,
        },
        'jobs': ordered_jobs,
        'docs': ordered_docs,
    }


@app.get('/api/config')
def api_get_config():
    cfg = _load_config()
    tok = (cfg.get('paddleToken') or '').strip()
    return {
        'paddleTokenSet': bool(tok),
        'paddleTokenMasked': _mask_token(tok),
        'defaultEngine': cfg.get('defaultEngine') or 'paddle',
        'paddleModel': cfg.get('paddleModel') or 'PaddleOCR-VL-1.8',
        'paddleOptions': cfg.get('paddleOptions') or DEFAULT_CONFIG['paddleOptions'],
        'defaultChunkSize': cfg.get('defaultChunkSize') or 20,
        'models': SUPPORTED_PADDLE_MODELS,
    }


@app.post('/api/config')
def api_update_config(req: ConfigUpdateReq):
    cfg = _load_config()
    if req.paddleToken is not None:
        tok = req.paddleToken.strip()
        # 允许用户传空字符串清空，或者传新 token 覆盖
        cfg['paddleToken'] = tok
    if req.defaultEngine in ('paddle', 'mineru'):
        cfg['defaultEngine'] = req.defaultEngine
    if req.paddleModel in SUPPORTED_PADDLE_MODELS:
        cfg['paddleModel'] = req.paddleModel
    if isinstance(req.paddleOptions, dict):
        opts = cfg.get('paddleOptions') or {}
        bool_keys = (
            'useDocOrientationClassify', 'useDocUnwarping', 'useTextlineOrientation',
            'useLayoutDetection', 'useChartRecognition', 'useSealRecognition',
            'useOcrForImageBlock', 'mergeTables', 'relevelTitles', 'restructurePages',
            'layoutNms', 'prettifyMarkdown',
            'keepFootnotes', 'filterHeaderFooterImages', 'enhanceImages',
        )
        for k in bool_keys:
            if k in req.paddleOptions:
                opts[k] = bool(req.paddleOptions[k])
        for sk in ('layoutShapeMode', 'promptLabel'):
            if sk in req.paddleOptions and req.paddleOptions[sk] is not None:
                opts[sk] = str(req.paddleOptions[sk]).strip()
        for fk in ('temperature', 'topP', 'repetitionPenalty'):
            if fk in req.paddleOptions and req.paddleOptions[fk] is not None and str(req.paddleOptions[fk]).strip() != '':
                try:
                    opts[fk] = float(req.paddleOptions[fk])
                except Exception:
                    pass
        for ik in ('minPixels', 'maxPixels'):
            if ik in req.paddleOptions and req.paddleOptions[ik] is not None and str(req.paddleOptions[ik]).strip() != '':
                try:
                    opts[ik] = int(req.paddleOptions[ik])
                except Exception:
                    pass
        if isinstance(req.paddleOptions.get('markdownIgnoreLabels'), list):
            opts['markdownIgnoreLabels'] = [str(x).strip() for x in req.paddleOptions['markdownIgnoreLabels'] if str(x).strip()]
            opts['keepFootnotes'] = ('footnote' not in opts['markdownIgnoreLabels'])
        cfg['paddleOptions'] = opts
    if req.defaultChunkSize is not None:
        cfg['defaultChunkSize'] = max(1, min(100, int(req.defaultChunkSize)))
    _save_config(cfg)
    return {'ok': True, 'paddleTokenSet': bool(cfg['paddleToken']), 'paddleTokenMasked': _mask_token(cfg['paddleToken'])}


# --- 文档库与预览渲染 API ---

@app.get('/api/docs')
def api_list_docs():
    with docs_lock:
        ordered = sorted(docs_map.values(), key=lambda x: -int(x.get('updatedAt') or 0))
    return {'docs': ordered}


@app.post('/api/docs/upload')
async def api_docs_upload(file: UploadFile = File(...)):
    fname = file.filename or 'document.pdf'
    if not fname.lower().endswith('.pdf'):
        raise HTTPException(status_code=400, detail='仅支持 PDF 文件')

    safe_name = f'{uuid.uuid4().hex[:8]}_{re.sub(r"[\\\\/:*?\"<>|]+", "_", fname)}'
    dst = UPLOAD_DIR / safe_name
    with open(dst, 'wb') as f:
        while True:
            chunk = await file.read(1024 * 1024 * 4)
            if not chunk:
                break
            f.write(chunk)
    try:
        doc = _register_doc(fname, str(dst))
        return {'ok': True, 'doc': doc}
    except Exception as e:
        dst.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=str(e))


@app.post('/api/docs/local')
def api_docs_local(req: LocalDocReq):
    raw_p = req.path.strip().strip('"').strip("'")
    if not raw_p or not os.path.isfile(raw_p):
        raise HTTPException(status_code=400, detail=f'找不到本地文件：{raw_p}')
    if not raw_p.lower().endswith('.pdf'):
        raise HTTPException(status_code=400, detail='仅支持 PDF 文件')
    try:
        doc = _register_doc(os.path.basename(raw_p), raw_p)
        return {'ok': True, 'doc': doc}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.delete('/api/docs/{doc_id}')
def api_delete_doc(doc_id: str):
    with docs_lock:
        docs_map.pop(doc_id, None)
    _save_docs()
    return {'ok': True}


@app.get('/api/docs/{doc_id}/page/{page_num}')
def api_doc_page_image(doc_id: str, page_num: int, dpi: int = Query(144, ge=72, le=240)):
    with docs_lock:
        doc = docs_map.get(doc_id)
    if not doc or not os.path.isfile(doc['sourcePath']):
        raise HTTPException(status_code=404, detail='文档不存在或本地文件已移动')
    jpg_path = _render_pdf_page_to_jpg(doc_id, doc['sourcePath'], page_num, dpi=dpi, is_thumb=False)
    return FileResponse(jpg_path, media_type='image/jpeg', headers={'Cache-Control': 'public, max-age=86400'})


@app.get('/api/docs/{doc_id}/thumb/{page_num}')
def api_doc_thumb_image(doc_id: str, page_num: int):
    with docs_lock:
        doc = docs_map.get(doc_id)
    if not doc or not os.path.isfile(doc['sourcePath']):
        raise HTTPException(status_code=404, detail='文档不存在或本地文件已移动')
    jpg_path = _render_pdf_page_to_jpg(doc_id, doc['sourcePath'], page_num, dpi=72, is_thumb=True)
    return FileResponse(jpg_path, media_type='image/jpeg', headers={'Cache-Control': 'public, max-age=86400'})


# --- 任务提交与管理 API ---

@app.post('/api/jobs/start')
def api_start_job(req: StartJobReq):
    with docs_lock:
        doc = docs_map.get(req.docId)
    if not doc or not os.path.isfile(doc['sourcePath']):
        raise HTTPException(status_code=404, detail='请先选择或上传有效的 PDF 文件')
    try:
        job = _create_job(
            name=doc['name'],
            source_path=doc['sourcePath'],
            pages_spec=req.pagesSpec,
            tier=req.tier,
            chunk_size=req.chunkSize,
            merge_tables=req.mergeTables,
            engine=req.engine,
            paddle_model=req.paddleModel,
            paddle_options=req.paddleOptions,
        )
        return {'ok': True, 'job': job}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post('/api/upload')
async def api_upload(
    file: UploadFile = File(...),
    pagesSpec: str = Form('all'),
    tier: str = Form('standard'),
    chunkSize: int = Form(20),
    mergeTables: bool = Form(True),
    engine: str = Form('paddle'),
    paddleModel: str = Form('PaddleOCR-VL-1.8'),
):
    fname = file.filename or 'document.pdf'
    if not fname.lower().endswith('.pdf'):
        raise HTTPException(status_code=400, detail='仅支持 PDF 文件')

    safe_name = f'{uuid.uuid4().hex[:8]}_{re.sub(r"[\\\\/:*?\"<>|]+", "_", fname)}'
    dst = UPLOAD_DIR / safe_name
    with open(dst, 'wb') as f:
        while True:
            chunk = await file.read(1024 * 1024 * 4)
            if not chunk:
                break
            f.write(chunk)

    try:
        job = _create_job(fname, str(dst), pagesSpec, tier, chunkSize, mergeTables, engine, paddleModel)
        return {'ok': True, 'job': job}
    except Exception as e:
        dst.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=str(e))


@app.post('/api/add_local')
def api_add_local(req: LocalPathReq):
    raw_p = req.path.strip().strip('"').strip("'")
    if not raw_p or not os.path.isfile(raw_p):
        raise HTTPException(status_code=400, detail=f'找不到本地文件：{raw_p}')
    if not raw_p.lower().endswith('.pdf'):
        raise HTTPException(status_code=400, detail='仅支持 PDF 文件')
    try:
        job = _create_job(
            os.path.basename(raw_p), raw_p, req.pagesSpec, req.tier, req.chunkSize,
            req.mergeTables, req.engine, req.paddleModel, req.paddleOptions,
        )
        return {'ok': True, 'job': job}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post('/api/jobs/import_markdown')
async def api_import_markdown(
    file: UploadFile = File(...),
    docId: str = Form(''),
    name: str = Form(''),
):
    """导入外部处理过的 .md / .json（pages.json）文件，作为一条已完成的导入记录进入工作台对照查看。
    - 带 <!-- page N --> 标记的 MD 或 pages.json：按页 1:1 对齐左侧 PDF
    - 无页码标记的 MD：整篇连续预览
    - 关联 docId 后自动复用该文档最近一次识别任务的插图资源（不复制文件）
    """
    fname = file.filename or 'imported.md'
    ext = os.path.splitext(fname)[1].lower()
    if ext not in ('.md', '.markdown', '.txt', '.json'):
        raise HTTPException(status_code=400, detail='仅支持导入 .md / .markdown / .txt / .json（pages.json）文件')
    content = (await file.read()).decode('utf-8-sig', errors='replace')
    if not content.strip():
        raise HTTPException(status_code=400, detail='导入文件内容为空')

    with docs_lock:
        doc = docs_map.get(docId) if docId else None
    if docId and not doc:
        raise HTTPException(status_code=404, detail='关联的 PDF 文档不存在，请先打开对应 PDF 再导入')

    pages_dict: Dict[str, dict] = {}
    if ext == '.json':
        try:
            obj = json.loads(content)
        except Exception:
            raise HTTPException(status_code=400, detail='JSON 解析失败，请确认文件完整')
        if isinstance(obj, dict):
            for k, v in obj.items():
                if str(k).isdigit() and isinstance(v, dict) and isinstance(v.get('markdown'), str):
                    entry = {'page': int(k), 'markdown': v['markdown'], 'images': v.get('images') or []}
                    for extra_k in ('layout', 'bandLines', 'pageSize'):
                        if v.get(extra_k):
                            entry[extra_k] = v[extra_k]
                    pages_dict[str(k)] = entry
        if not pages_dict:
            raise HTTPException(status_code=400, detail='无法识别的 JSON 结构（应为工作台导出的 pages.json：{"页码": {"markdown": ...}}）')
    else:
        marker_re = re.compile(r'<!--\s*page\s+(\d+)(?:\s+of\s+\d+)?\s*-->', re.IGNORECASE)
        matches = list(marker_re.finditer(content))
        for idx, m in enumerate(matches):
            p_num = int(m.group(1))
            start = m.end()
            end = matches[idx + 1].start() if idx + 1 < len(matches) else len(content)
            seg = content[start:end].strip()
            pages_dict[str(p_num)] = {'page': p_num, 'markdown': seg, 'images': []}

    jid = uuid.uuid4().hex[:10]
    job_out_dir = OUTPUT_DIR / jid
    job_out_dir.mkdir(parents=True, exist_ok=True)
    display_name = (name or '').strip() or fname
    stem = re.sub(r'[\\/:*?"<>|]+', '_', Path(display_name).stem)

    if pages_dict:
        ordered_keys = sorted(pages_dict.keys(), key=lambda x: int(x))
        final_md = '\n\n'.join((pages_dict[k].get('markdown') or '').strip() for k in ordered_keys if (pages_dict[k].get('markdown') or '').strip()) + '\n'
        # 保留带页码标记的原始导入稿，便于后续按页追溯
        (job_out_dir / f'{stem}_raw.md').write_text(
            '\n\n'.join(f"<!-- page {k} -->\n\n{pages_dict[k].get('markdown', '')}" for k in ordered_keys),
            encoding='utf-8',
        )
        pages_json_path = job_out_dir / 'pages.json'
        pages_json_path.write_text(json.dumps(pages_dict, ensure_ascii=False, indent=2), encoding='utf-8')
    else:
        final_md = content
        pages_json_path = None

    merged_md_path = job_out_dir / f'{stem}.md'
    merged_md_path.write_text(final_md, encoding='utf-8')
    html_path = job_out_dir / f'{stem}.html'
    html_path.write_text(render_standalone_html(final_md, title=stem, asset_base_url=''), encoding='utf-8')

    # 复用同文档最近一次识别任务的插图资源
    assets_from = ''
    if doc:
        with jobs_lock:
            cands = [
                j for j in jobs_map.values()
                if j.get('docId') == docId and j.get('status') == 'done'
                and j.get('engine') != 'import' and j.get('outputDir')
            ]
        if cands:
            assets_from = max(cands, key=lambda x: int(x.get('createdAt') or 0))['id']

    now_ms = int(time.time() * 1000)
    page_nums = sorted(int(k) for k in pages_dict.keys()) if pages_dict else []
    job = {
        'id': jid,
        'docId': docId or '',
        'name': display_name,
        'sourcePath': doc['sourcePath'] if doc else '',
        'sizeMb': doc['sizeMb'] if doc else 0,
        'totalPages': doc['totalPages'] if doc else (len(page_nums) or 1),
        'pagesSpec': 'import',
        'targetPagesCount': len(page_nums),
        'targetPages': page_nums,
        'donePages': len(page_nums),
        'progress': 100.0,
        'engine': 'import',
        'paddleModel': '',
        'paddleOptions': {},
        'tier': '',
        'chunkSize': 0,
        'mergeTables': False,
        'status': 'done',
        'message': f'外部导入完成（{len(page_nums)} 页按页对齐）' if page_nums else '外部导入完成（整篇连续预览，无页码标记）',
        'cancelRequested': False,
        'createdAt': now_ms,
        'startedAt': now_ms,
        'finishedAt': now_ms,
        'outputDir': str(job_out_dir),
        'outputMd': str(merged_md_path),
        'outputHtml': str(html_path),
        'pagesJson': str(pages_json_path) if pages_json_path else '',
        'chars': len(final_md),
        'assetsFrom': assets_from,
    }
    with jobs_lock:
        jobs_map[jid] = job
    _save_jobs()
    return {'ok': True, 'job': job}


@app.post('/api/jobs/{job_id}/cancel')
def api_cancel(job_id: str):
    is_running_mineru = False
    with jobs_lock:
        job = jobs_map.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail='任务不存在')
        job['cancelRequested'] = True
        if job['status'] == 'queued':
            job['status'] = 'cancelled'
            job['message'] = '已取消'
        elif job['status'] == 'running':
            if (job.get('engine') or 'mineru') == 'mineru':
                is_running_mineru = True
            job['message'] = '正在终止当前批次...'
    if is_running_mineru:
        _kill_active_proc()
    _save_jobs()
    return {'ok': True}


@app.post('/api/restart_mineru')
def api_restart_mineru():
    threading.Thread(target=restart_mineru_server, daemon=True).start()
    return {'ok': True}


@app.post('/api/jobs/{job_id}/retry')
def api_retry(job_id: str):
    with jobs_lock:
        job = jobs_map.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail='任务不存在')
        if job.get('engine') == 'import':
            raise HTTPException(status_code=400, detail='外部导入记录不支持重新识别，请对原 PDF 新建识别任务')
        if job['status'] in ('queued', 'running'):
            return {'ok': True}
        job['cancelRequested'] = False
        job['status'] = 'queued'
        job['message'] = '重新排队中（已完成分片将自动跳过续跑）'
    _save_jobs()
    job_queue.put(job_id)
    return {'ok': True}


@app.delete('/api/jobs/{job_id}')
def api_delete(job_id: str, purge: bool = Query(True)):
    out_dir = None
    with jobs_lock:
        job = jobs_map.get(job_id)
        if not job:
            return {'ok': True}
        if job['status'] == 'running':
            raise HTTPException(status_code=400, detail='请先取消正在运行的任务再删除')
        out_dir = job.get('outputDir') or str(OUTPUT_DIR / job_id)
        jobs_map.pop(job_id, None)
    _save_jobs()
    if purge and out_dir:
        try:
            target = Path(out_dir).resolve()
            if str(target).startswith(str(OUTPUT_DIR.resolve())) and target.is_dir():
                shutil.rmtree(target, ignore_errors=True)
        except Exception:
            pass
    return {'ok': True}


# --- 识别结果对照、插图资源与在线微调 API ---

def _ensure_job_pages_dict(job_id: str, job: dict) -> Dict[str, dict]:
    """加载或为历史 MinerU 任务按 `<!-- page N of M -->` 自动补建 pages.json。"""
    job_out_dir = Path(job.get('outputDir') or (OUTPUT_DIR / job_id))
    pages_json_path = Path(job.get('pagesJson') or (job_out_dir / 'pages.json'))
    if pages_json_path.is_file():
        try:
            return json.loads(pages_json_path.read_text(encoding='utf-8'))
        except Exception:
            pass

    # 尝试从 *_raw.md 自动拆页（兼容旧版 MinerU 485页任务）
    raw_candidates = list(job_out_dir.glob('*_raw.md')) if job_out_dir.is_dir() else []
    if not raw_candidates and job.get('outputMd') and os.path.isfile(job['outputMd']):
        raw_candidates = [Path(job['outputMd'])]
    if not raw_candidates:
        return {}

    raw_text = raw_candidates[0].read_text(encoding='utf-8', errors='ignore')
    pattern = re.compile(r'<!--\s*page\s+(\d+)(?:\s+of\s+\d+)?\s*-->', re.IGNORECASE)
    matches = list(pattern.finditer(raw_text))
    if not matches:
        return {}

    pages_dict: Dict[str, dict] = {}
    for idx, m in enumerate(matches):
        p_num = int(m.group(1))
        start = m.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(raw_text)
        seg = raw_text[start:end].strip()
        pages_dict[str(p_num)] = {'page': p_num, 'markdown': seg, 'images': []}

    try:
        pages_json_path.write_text(json.dumps(pages_dict, ensure_ascii=False), encoding='utf-8')
        with jobs_lock:
            job['pagesJson'] = str(pages_json_path)
        _save_jobs()
    except Exception:
        pass
    return pages_dict


@app.get('/api/jobs/{job_id}/result')
def api_job_result(job_id: str):
    """轻量返回任务摘要与已识别页码列表（不一次传输几百页正文，避免大书卡死）。"""
    with jobs_lock:
        job = jobs_map.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail='任务不存在')

    pages_dict = _ensure_job_pages_dict(job_id, job)
    page_numbers = sorted([int(k) for k in pages_dict.keys() if str(k).isdigit()])
    has_merged = bool(job.get('outputMd') and os.path.isfile(job['outputMd']))

    return {
        'job': job,
        'pageNumbers': page_numbers,
        'hasMerged': has_merged,
        'chars': job.get('chars') or 0,
    }


@app.get('/api/jobs/{job_id}/page/{page_num}')
def api_job_single_page(job_id: str, page_num: int):
    """按需返回单页 Markdown 与渲染 HTML（毫秒级响应）。"""
    with jobs_lock:
        job = jobs_map.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail='任务不存在')

    pages_dict = _ensure_job_pages_dict(job_id, job)
    entry = pages_dict.get(str(page_num))
    if not entry:
        return {'found': False, 'page': page_num, 'markdown': '', 'html': ''}

    md_str = entry.get('markdown') or ''
    asset_base = f'/api/jobs/{job_id}'
    return {
        'found': True,
        'page': page_num,
        'markdown': md_str,
        'html': render_markdown_fragment(md_str, asset_base_url=asset_base),
        'images': entry.get('images') or [],
    }


@app.get('/api/jobs/{job_id}/full')
def api_job_full_result(
    job_id: str,
    around_page: int = Query(1, ge=1),
    window: int = Query(30, ge=10, le=100),
):
    """统一返回带页码锚点的连续文档视图（中栏编辑与右栏预览严格同页、同范围）：
    - <= 60 页的文档一次性返回全部页面；
    - > 60 页的超大文档按 30 页连续窗口返回（自动跟随左侧当前页切换，零卡顿且严格 1:1 同步）。
    """
    with jobs_lock:
        job = jobs_map.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail='任务不存在')

    pages_dict = _ensure_job_pages_dict(job_id, job)
    if pages_dict:
        all_pages = sorted([int(k) for k in pages_dict.keys() if str(k).isdigit()])
        if not all_pages:
            return {'found': False, 'markdown': '', 'html': '', 'windowPages': [], 'totalJobPages': 0}

        if len(all_pages) <= 60:
            win_pages = all_pages
        else:
            # 找到离 around_page 最近的页码索引，按固定块对齐（0-29, 30-59...）避免邻页翻动频繁重载
            idx = 0
            for i, p in enumerate(all_pages):
                if p <= around_page:
                    idx = i
                else:
                    break
            block_start = (idx // window) * window
            win_pages = all_pages[block_start:block_start + window]

        editor_md = '\n\n'.join(
            f"<!-- page {p} -->\n\n{(pages_dict[str(p)].get('markdown') or '').strip()}"
            for p in win_pages
        )
        # 严格幂等渲染：直接将 <!-- page N --> 转为页码锚点，不再对已保存的多行 <table>/<style> 做二次改写
        anchored_md = re.sub(
            r'<!--\s*page\s+(\d+)(?:\s+of\s+\d+)?\s*-->',
            r'<div class="page-anchor" data-page="\1"><span>第 \1 页</span></div>',
            editor_md,
            flags=re.IGNORECASE,
        )
        return {
            'found': True,
            'markdown': editor_md,
            'html': render_markdown_fragment(anchored_md, asset_base_url=f'/api/jobs/{job_id}'),
            'windowPages': win_pages,
            'windowStart': win_pages[0],
            'windowEnd': win_pages[-1],
            'totalJobPages': len(all_pages),
            'isWindowed': len(all_pages) > 60,
        }

    if not job.get('outputMd') or not os.path.isfile(job['outputMd']):
        return {'found': False, 'markdown': '', 'html': '', 'windowPages': [], 'totalJobPages': 0}

    md_text = Path(job['outputMd']).read_text(encoding='utf-8')
    return {
        'found': True,
        'markdown': md_text,
        'html': render_markdown_fragment(md_text, asset_base_url=f'/api/jobs/{job_id}'),
        'windowPages': [],
        'windowStart': 1,
        'windowEnd': job.get('totalPages') or 1,
        'totalJobPages': job.get('totalPages') or 1,
        'isWindowed': False,
    }


@app.post('/api/render_preview')
def api_render_preview(req: RenderPreviewReq):
    """三栏实时编辑时，将当前 Markdown 毫秒级渲染为 HTML 片段（保留 <!-- page N --> 页码锚点以维持同步）。"""
    asset_base = f'/api/jobs/{req.jobId}' if req.jobId else ''
    md_src = req.markdown or ''
    if re.search(r'<!--\s*page\s+\d+', md_src, re.IGNORECASE):
        md_src = re.sub(
            r'<!--\s*page\s+(\d+)(?:\s+of\s+\d+)?\s*-->',
            r'<div class="page-anchor" data-page="\1"><span>第 \1 页</span></div>',
            md_src,
            flags=re.IGNORECASE,
        )
    return {'html': render_markdown_fragment(md_src, asset_base_url=asset_base)}


@app.put('/api/jobs/{job_id}/markdown')
def api_save_markdown(job_id: str, req: SaveMarkdownReq):
    with jobs_lock:
        job = jobs_map.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail='任务不存在')

    job_out_dir = Path(job.get('outputDir') or (OUTPUT_DIR / job_id))
    job_out_dir.mkdir(parents=True, exist_ok=True)
    stem = re.sub(r'[\\/:*?"<>|]+', '_', Path(job['name']).stem)
    merged_md_path = Path(job.get('outputMd') or (job_out_dir / f'{stem}.md'))
    html_path = Path(job.get('outputHtml') or (job_out_dir / f'{stem}.html'))
    pages_json_path = Path(job.get('pagesJson') or (job_out_dir / 'pages.json'))

    marker_re = re.compile(r'<!--\s*page\s+(\d+)(?:\s+of\s+\d+)?\s*-->', re.IGNORECASE)
    marker_matches = list(marker_re.finditer(req.markdown or ''))

    if marker_matches:
        # 统一多页视图保存：按 <!-- page N --> 原样写回对应页，不做二次格式化，保证多行 <table>/<style> 与标签 100% 幂等
        pages_dict = _ensure_job_pages_dict(job_id, job)
        for idx, m in enumerate(marker_matches):
            p_num = int(m.group(1))
            start = m.end()
            end = marker_matches[idx + 1].start() if idx + 1 < len(marker_matches) else len(req.markdown)
            seg = req.markdown[start:end].strip()
            pk = str(p_num)
            entry = pages_dict.get(pk) or {'page': p_num, 'images': []}
            entry['markdown'] = seg
            pages_dict[pk] = entry
        pages_json_path.write_text(json.dumps(pages_dict, ensure_ascii=False), encoding='utf-8')
        ordered_keys = sorted(pages_dict.keys(), key=lambda x: int(x) if str(x).isdigit() else 999999)
        final_md = '\n\n'.join((pages_dict[k].get('markdown') or '').strip() for k in ordered_keys if (pages_dict[k].get('markdown') or '').strip()) + '\n'
        merged_md_path.write_text(final_md, encoding='utf-8')
    elif req.page is not None:
        pages_dict = _ensure_job_pages_dict(job_id, job)
        pk = str(req.page)
        entry = pages_dict.get(pk) or {'page': req.page, 'images': []}
        entry['markdown'] = req.markdown
        pages_dict[pk] = entry
        pages_json_path.write_text(json.dumps(pages_dict, ensure_ascii=False), encoding='utf-8')
        ordered_keys = sorted(pages_dict.keys(), key=lambda x: int(x) if str(x).isdigit() else 999999)
        final_md = '\n\n'.join((pages_dict[k].get('markdown') or '').strip() for k in ordered_keys if (pages_dict[k].get('markdown') or '').strip()) + '\n'
        merged_md_path.write_text(final_md, encoding='utf-8')
    else:
        final_md = req.markdown
        merged_md_path.write_text(final_md, encoding='utf-8')

    html_text = render_standalone_html(final_md, title=stem, asset_base_url='')
    html_path.write_text(html_text, encoding='utf-8')

    with jobs_lock:
        job['outputMd'] = str(merged_md_path)
        job['outputHtml'] = str(html_path)
        job['pagesJson'] = str(pages_json_path)
        job['chars'] = len(final_md)
    _save_jobs()
    return {'ok': True, 'chars': len(final_md)}


@app.get('/api/jobs/{job_id}/assets/{asset_path:path}')
def api_job_asset(job_id: str, asset_path: str):
    assets_root = (OUTPUT_DIR / job_id / 'assets').resolve()
    target = (assets_root / asset_path).resolve()
    if not str(target).startswith(str(assets_root)) or not target.is_file():
        # 导入记录：回落到来源识别任务的插图资源
        job = jobs_map.get(job_id)
        src_id = (job or {}).get('assetsFrom') or ''
        if src_id:
            src_root = (OUTPUT_DIR / src_id / 'assets').resolve()
            src_target = (src_root / asset_path).resolve()
            if str(src_target).startswith(str(src_root)) and src_target.is_file():
                return FileResponse(src_target, headers={'Cache-Control': 'no-cache, must-revalidate'})
        raise HTTPException(status_code=404, detail='资源文件不存在')
    return FileResponse(target, headers={'Cache-Control': 'no-cache, must-revalidate'})


class PolishJobReq(BaseModel):
    page: Optional[int] = None
    useLayout: bool = True
    topRatio: float = 0.07
    bottomRatio: float = 0.06


class CropPdfReq(BaseModel):
    docId: str
    page: int
    x0: float
    y0: float
    x1: float
    y1: float
    enhance: bool = True


@app.post('/api/jobs/{job_id}/crop_pdf')
def api_crop_pdf_region(job_id: str, req: CropPdfReq):
    """按归一化坐标 (0..1) 从原 PDF 高清 (216 DPI) 裁剪区域，自动去黄增清并保存到任务 assets/crops/（纯本地 0 Token）。"""
    with jobs_lock:
        job = jobs_map.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail='任务不存在')
    with docs_lock:
        doc = docs_map.get(req.docId)
    if not doc or not os.path.isfile(doc['sourcePath']):
        raise HTTPException(status_code=404, detail='PDF 源文件不存在')

    x0, x1 = sorted([max(0.0, min(1.0, float(req.x0))), max(0.0, min(1.0, float(req.x1)))])
    y0, y1 = sorted([max(0.0, min(1.0, float(req.y0))), max(0.0, min(1.0, float(req.y1)))])
    if (x1 - x0) < 0.01 or (y1 - y0) < 0.01:
        raise HTTPException(status_code=400, detail='框选区域太小，请重新拖拽框选')

    with render_lock:
        pdf_doc = _get_cached_pdf_doc(doc['sourcePath'])
        if req.page < 1 or req.page > len(pdf_doc):
            raise HTTPException(status_code=404, detail=f'页码越界：{req.page}')
        page_obj = pdf_doc[req.page - 1]
        try:
            bitmap = page_obj.render(scale=3.0)  # 216 DPI 高清裁剪
            try:
                pil_img = bitmap.to_pil().convert('RGB')
            finally:
                bitmap.close()
        finally:
            page_obj.close()

    w, h = pil_img.size
    box = (
        int(round(x0 * w)),
        int(round(y0 * h)),
        max(int(round(x0 * w)) + 2, int(round(x1 * w))),
        max(int(round(y0 * h)) + 2, int(round(y1 * h))),
    )
    cropped = pil_img.crop(box)

    job_out_dir = Path(job.get('outputDir') or (OUTPUT_DIR / job_id))
    rel_path = f'assets/crops/p{req.page:04d}_{int(time.time() * 1000)}.png'
    dst_path = job_out_dir / rel_path
    dst_path.parent.mkdir(parents=True, exist_ok=True)

    # 先保存未增强备份，再按需去黄增清
    if req.enhance:
        bkp_path = job_out_dir / 'assets_orig' / 'crops' / dst_path.name
        bkp_path.parent.mkdir(parents=True, exist_ok=True)
        cropped.save(bkp_path, format='PNG', compress_level=3)
        cropped = enhance_pil_image(cropped, upscale_small=True)

    cropped.save(dst_path, format='PNG', compress_level=3)
    snippet = f'<div style="text-align: center;"><img src="{rel_path}" alt="第{req.page}页插图" /></div>'
    return {'ok': True, 'relPath': rel_path, 'markdown': snippet, 'width': cropped.width, 'height': cropped.height}


@app.post('/api/jobs/{job_id}/polish')
def api_polish_job(job_id: str, req: PolishJobReq = PolishJobReq()):
    """一键排版精修（0 Token）：去奇偶页重复页眉、伪表头转普通行、表格内序号换行、选择题选项分行、脱超长误加粗。"""
    with jobs_lock:
        job = jobs_map.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail='任务不存在')

    job_out_dir = Path(job.get('outputDir') or (OUTPUT_DIR / job_id))
    pages_dict = _ensure_job_pages_dict(job_id, job)
    stem = re.sub(r'[\\/:*?"<>|]+', '_', Path(job['name']).stem)
    merged_md_path = Path(job.get('outputMd') or (job_out_dir / f'{stem}.md'))
    html_path = Path(job.get('outputHtml') or (job_out_dir / f'{stem}.html'))
    pages_json_path = Path(job.get('pagesJson') or (job_out_dir / 'pages.json'))

    # 统计整本重复页眉
    all_raw_lines = []
    if pages_dict:
        ordered_keys = sorted(pages_dict.keys(), key=lambda x: int(x) if str(x).isdigit() else 999999)
        for k in ordered_keys:
            all_raw_lines.append(f'<!-- page {k} -->')
            all_raw_lines.extend((pages_dict[k].get('markdown') or '').splitlines())
    extra_hdrs = detect_repeated_page_headers(all_raw_lines) if len(pages_dict) >= 3 else set()

    def _clean_one(entry: dict) -> int:
        raw_p = entry.get('markdown') or ''
        layout_removed = 0
        if req.useLayout and (entry.get('layout') or entry.get('bandLines')):
            raw_p, layout_removed = strip_headers_by_layout(
                raw_p, entry.get('layout'), entry.get('bandLines'), entry.get('pageSize'),
                top_ratio=req.topRatio, bottom_ratio=req.bottomRatio,
            )
        step1 = strip_page_top_headers(raw_p, extra_headers=extra_hdrs)
        entry['markdown'] = polish_markdown_text(step1).strip()
        return layout_removed

    polished_pages = 0
    layout_removed_total = 0
    if req.page is not None:
        pk = str(req.page)
        if pk in pages_dict:
            layout_removed_total += _clean_one(pages_dict[pk])
            polished_pages = 1
    else:
        for pk, entry in pages_dict.items():
            layout_removed_total += _clean_one(entry)
            polished_pages += 1

    if pages_dict:
        pages_json_path.write_text(json.dumps(pages_dict, ensure_ascii=False), encoding='utf-8')
        ordered_keys = sorted(pages_dict.keys(), key=lambda x: int(x) if str(x).isdigit() else 999999)
        rebuilt_raw = '\n\n'.join(f"<!-- page {k} -->\n\n{pages_dict[k].get('markdown', '')}" for k in ordered_keys)
        final_md = clean_and_merge_markdown(rebuilt_raw, enable_merge=bool(job.get('mergeTables', True)))
    elif merged_md_path.is_file():
        final_md = polish_markdown_text(merged_md_path.read_text(encoding='utf-8'))
    else:
        raise HTTPException(status_code=400, detail='该任务暂无可精修的识别结果')

    merged_md_path.write_text(final_md, encoding='utf-8')
    html_path.write_text(render_standalone_html(final_md, title=stem, asset_base_url=''), encoding='utf-8')

    with jobs_lock:
        job['outputMd'] = str(merged_md_path)
        job['outputHtml'] = str(html_path)
        job['pagesJson'] = str(pages_json_path)
        job['chars'] = len(final_md)
        job['polishVersion'] = int(time.time() * 1000)
    _save_jobs()
    return {
        'ok': True,
        'polishedPages': polished_pages,
        'removedHeaders': sorted(extra_hdrs),
        'layoutRemoved': layout_removed_total,
        'chars': len(final_md),
    }


@app.post('/api/jobs/{job_id}/enhance_images')
def api_enhance_job_images(job_id: str):
    with jobs_lock:
        job = jobs_map.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail='任务不存在')
    job_out_dir = Path(job.get('outputDir') or (OUTPUT_DIR / job_id))
    ok_cnt, total_cnt = enhance_job_assets(job_out_dir)
    if total_cnt == 0:
        raise HTTPException(status_code=400, detail='该任务目录下暂无可优化的插图文件')
    ver = int(time.time() * 1000)
    with jobs_lock:
        job['imagesEnhanced'] = True
        job['assetVersion'] = ver
    _save_jobs()
    return {'ok': True, 'enhanced': ok_cnt, 'total': total_cnt, 'assetVersion': ver}


@app.post('/api/jobs/{job_id}/revert_images')
def api_revert_job_images(job_id: str):
    with jobs_lock:
        job = jobs_map.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail='任务不存在')
    job_out_dir = Path(job.get('outputDir') or (OUTPUT_DIR / job_id))
    restored = revert_job_assets(job_out_dir)
    if restored == 0:
        raise HTTPException(status_code=400, detail='未找到原图备份（assets_orig）')
    ver = int(time.time() * 1000)
    with jobs_lock:
        job['imagesEnhanced'] = False
        job['assetVersion'] = ver
    _save_jobs()
    return {'ok': True, 'restored': restored, 'assetVersion': ver}


@app.get('/api/jobs/{job_id}/preview', response_class=HTMLResponse)
def api_preview(job_id: str):
    job = jobs_map.get(job_id)
    if not job or not job.get('outputMd') or not os.path.isfile(job['outputMd']):
        raise HTTPException(status_code=404, detail='预览文件尚未生成')
    md_text = Path(job['outputMd']).read_text(encoding='utf-8')
    stem = re.sub(r'[\\/:*?"<>|]+', '_', Path(job['name']).stem)
    return render_standalone_html(md_text, title=stem, asset_base_url=f'/api/jobs/{job_id}')


@app.get('/api/jobs/{job_id}/download/{fmt}')
def api_download(job_id: str, fmt: str):
    job = jobs_map.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail='任务不存在')
    if fmt == 'md' and job.get('outputMd') and os.path.exists(job['outputMd']):
        return FileResponse(job['outputMd'], filename=os.path.basename(job['outputMd']), media_type='text/markdown; charset=utf-8')
    if fmt == 'html' and job.get('outputHtml') and os.path.exists(job['outputHtml']):
        return FileResponse(job['outputHtml'], filename=os.path.basename(job['outputHtml']), media_type='text/html; charset=utf-8')
    job_out_dir = Path(job.get('outputDir') or (OUTPUT_DIR / job_id))
    stem = re.sub(r'[\\/:*?"<>|]+', '_', Path(job['name']).stem)
    if fmt == 'json':
        pj = Path(job.get('pagesJson') or (job_out_dir / 'pages.json'))
        if pj.is_file():
            return FileResponse(pj, filename=f'{stem}_pages.json', media_type='application/json; charset=utf-8')
    if fmt == 'rawmd':
        # 带 <!-- page N --> 页码标记的原始识别稿，外部脚本处理后可按页导回工作台
        raw_candidates = sorted(job_out_dir.glob('*_raw.md')) if job_out_dir.is_dir() else []
        if raw_candidates:
            return FileResponse(raw_candidates[0], filename=raw_candidates[0].name, media_type='text/markdown; charset=utf-8')
    if fmt == 'jsonl':
        # 云端返回的原始 JSONL（含版面 bbox/标签），按需合并各批次
        raw_files = sorted((job_out_dir / 'chunks').glob('*_raw.jsonl')) if (job_out_dir / 'chunks').is_dir() else []
        if raw_files:
            combined = job_out_dir / f'{stem}_raw.jsonl'
            if not combined.exists() or combined.stat().st_mtime < max(f.stat().st_mtime for f in raw_files):
                combined.write_text('\n'.join(f.read_text(encoding='utf-8', errors='ignore').strip() for f in raw_files) + '\n', encoding='utf-8')
            return FileResponse(combined, filename=combined.name, media_type='application/x-ndjson; charset=utf-8')
    raise HTTPException(status_code=404, detail='输出文件不存在')


@app.post('/api/jobs/{job_id}/export_mineru_images')
def api_export_mineru_images(job_id: str):
    with jobs_lock:
        job = jobs_map.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail='任务不存在')
        if job.get('restoringImages'):
            return {'ok': True, 'message': '正在还原插图中...'}
    threading.Thread(target=_restore_mineru_images_for_job, args=(job_id,), daemon=True).start()
    return {'ok': True}


@app.post('/api/jobs/{job_id}/open_folder')
def api_open_folder(job_id: str):
    job = jobs_map.get(job_id)
    if not job or not job.get('outputDir') or not os.path.isdir(job['outputDir']):
        raise HTTPException(status_code=404, detail='输出目录不存在')
    if sys.platform == 'win32':
        os.startfile(job['outputDir'])
    return {'ok': True}


_load_jobs()
_load_docs()
worker_thread = threading.Thread(target=_worker_loop, daemon=True)
worker_thread.start()

if __name__ == '__main__':
    print('PDF 智能识别工作台已启动：http://127.0.0.1:8790')
    uvicorn.run(app, host='127.0.0.1', port=8790, log_level='warning')
