# -*- coding: utf-8 -*-
"""
公考通 · 本地抓取伴侣服务 (companion/server.py)
用途：为 radar.html 提供抖音 / B站 视频元信息抓取、主页追更与本地中文语音转文字（FunASR SenseVoice / faster-whisper）
仅监听本机 127.0.0.1:8787，不对外暴露，不保存任何用户云端凭据。
"""

import hashlib
import html as html_lib
import json
import mimetypes
import os
import re
import shutil
import site
import tempfile
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from typing import Optional, List, Dict, Any

# 国内环境默认走 hf-mirror 镜像下载语音模型，避免直连 HuggingFace 超时
os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")


def _register_nvidia_cuda_dll_dirs() -> List[str]:
    """Windows 下自动注册 pip 安装的 nvidia-*-cu12 / cudnn DLL 目录，供 sherpa-onnx GPU / ctranslate2 加载"""
    added: List[str] = []
    if os.name != "nt":
        return added
    roots: List[str] = []
    try:
        roots.extend(site.getsitepackages())
    except Exception:
        pass
    try:
        u = site.getusersitepackages()
        if u:
            roots.append(u)
    except Exception:
        pass
    seen = set()
    for root in roots:
        nv_root = os.path.join(root, "nvidia")
        if not os.path.isdir(nv_root):
            continue
        for sub in os.listdir(nv_root):
            for leaf in ("bin", "lib"):
                d = os.path.join(nv_root, sub, leaf)
                if os.path.isdir(d) and d not in seen:
                    seen.add(d)
                    try:
                        os.add_dll_directory(d)
                    except Exception:
                        pass
                    added.append(d)
    if added:
        cur_path = os.environ.get("PATH", "")
        missing = [d for d in added if d.lower() not in cur_path.lower()]
        if missing:
            os.environ["PATH"] = os.pathsep.join(missing) + os.pathsep + cur_path
    return added


_NVIDIA_DLL_DIRS = _register_nvidia_cuda_dll_dirs()

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

app = FastAPI(title="Gongkaotong Local Radar Companion", version="1.0.0")

# 允许本地预览与用户自己的 Cloudflare Workers 域名调用本机伴侣
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

_asr_engine_name = "none"
_sherpa_recognizer = None
_sherpa_provider = "cpu"
_funasr_model = None
_whisper_model = None
_SENSEVOICE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "models", "sensevoice")


def _sherpa_cuda_ready() -> bool:
    try:
        import sherpa_onnx
        ver = str(getattr(sherpa_onnx, "__version__", "") or "")
        if "cuda" in ver.lower():
            return True
        pkg_dir = os.path.dirname(os.path.abspath(sherpa_onnx.__file__))
        return os.path.exists(os.path.join(pkg_dir, "lib", "onnxruntime_providers_cuda.dll"))
    except Exception:
        return False


def _has_sherpa_sensevoice() -> bool:
    try:
        import sherpa_onnx  # noqa: F401
        has_model = (
            os.path.exists(os.path.join(_SENSEVOICE_DIR, "model.onnx"))
            or os.path.exists(os.path.join(_SENSEVOICE_DIR, "model.int8.onnx"))
        )
        return (
            has_model
            and os.path.exists(os.path.join(_SENSEVOICE_DIR, "tokens.txt"))
            and os.path.exists(os.path.join(_SENSEVOICE_DIR, "silero_vad.onnx"))
        )
    except Exception:
        return False


def _detect_asr_engine() -> str:
    global _asr_engine_name
    if _asr_engine_name != "none":
        return _asr_engine_name
    if _has_sherpa_sensevoice():
        has_gpu_model = os.path.exists(os.path.join(_SENSEVOICE_DIR, "model.onnx"))
        _asr_engine_name = "SenseVoiceSmall (ONNX GPU)" if (_sherpa_cuda_ready() and has_gpu_model) else "SenseVoiceSmall (ONNX CPU)"
        return _asr_engine_name
    try:
        import funasr  # noqa: F401
        _asr_engine_name = "FunASR (SenseVoiceSmall)"
        return _asr_engine_name
    except Exception:
        pass
    try:
        import faster_whisper  # noqa: F401
        _asr_engine_name = "faster-whisper"
        return _asr_engine_name
    except Exception:
        pass
    _asr_engine_name = "未安装 ASR（仅抓取标题与字幕/简介）"
    return _asr_engine_name


def _decode_audio_16k_mono(media_path: str):
    """兼容 PyAV 19+，将 mp4/m4a/webm 解码为 faster-whisper 所需的 16kHz 单声道 float32 numpy 数组"""
    import av
    import numpy as np

    chunks = []
    with av.open(media_path) as container:
        audio_stream = next((s for s in container.streams if s.type == "audio"), None)
        if audio_stream is None:
            return None
        resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
        for frame in container.decode(audio_stream):
            for out_frame in resampler.resample(frame):
                arr = out_frame.to_ndarray()
                chunks.append(arr.reshape(-1))
        for out_frame in resampler.resample(None):
            arr = out_frame.to_ndarray()
            chunks.append(arr.reshape(-1))
    if not chunks:
        return None
    return np.concatenate(chunks).astype(np.float32)


def _build_timed_paragraphs(seg_items: List[Dict[str, Any]]) -> List[List[Dict[str, Any]]]:
    """将语音片段合并为自然段落，同时保留每句的精确起始秒数 s，供前端点击跳转视频进度"""
    paras: List[List[Dict[str, Any]]] = []
    cur_para: List[Dict[str, Any]] = []
    cur_len = 0
    prev_end = 0.0

    for seg in seg_items:
        txt = str(seg.get("text") or "").strip()
        if not txt:
            continue
        start = round(float(seg.get("start") or 0.0), 1)
        end = round(float(seg.get("end") or start), 1)
        gap = (start - prev_end) if prev_end > 0 else 0.0
        prev_end = end

        if cur_para:
            prev_txt = cur_para[-1]["t"]
            if prev_txt and prev_txt[-1] not in "。！？，、；：,.!?;:":
                cur_para[-1]["t"] = prev_txt + ("。" if gap >= 1.2 else "，")

        cur_para.append({"s": start, "e": end, "t": txt})
        cur_len += len(txt)

        if (cur_len >= 150 and txt[-1] in "。！？!?") or cur_len >= 240 or (gap >= 2.2 and cur_len >= 80):
            if cur_para[-1]["t"][-1] not in "。！？!?":
                cur_para[-1]["t"] += "。"
            paras.append(cur_para)
            cur_para = []
            cur_len = 0

    if cur_para:
        if cur_para[-1]["t"][-1] not in "。！？!?":
            cur_para[-1]["t"] += "。"
        paras.append(cur_para)
    return paras


def _format_segments_to_paragraphs(seg_items: List[Dict[str, Any]]) -> str:
    """将零碎语音片段按停顿与句末标点智能合并为自然段落（每段约 150~220 字）"""
    timed = _build_timed_paragraphs(seg_items)
    return "\n\n".join("".join(s["t"] for s in p) for p in timed)


def _to_simplified_zh(text: str) -> str:
    if not text:
        return ""
    try:
        import zhconv
        return zhconv.convert(text, "zh-cn")
    except Exception:
        return text


def _iter_sensevoice_segments(audio_path: str):
    """使用 sherpa-onnx + Silero VAD + 阿里 SenseVoiceSmall (int8 ONNX, GPU CUDA 优先) 极速流式转写并输出精确秒级时间戳"""
    global _sherpa_recognizer, _sherpa_provider, _asr_engine_name
    import sherpa_onnx

    audio_input = _decode_audio_16k_mono(audio_path)
    if audio_input is None or len(audio_input) == 0:
        return
    sample_rate = 16000
    total_sec = len(audio_input) / float(sample_rate)

    if _sherpa_recognizer is None:
        gpu_model_path = os.path.join(_SENSEVOICE_DIR, "model.onnx")
        cpu_model_path = os.path.join(_SENSEVOICE_DIR, "model.int8.onnx")
        want_cuda = _sherpa_cuda_ready() and os.path.exists(gpu_model_path)
        if want_cuda:
            try:
                print("[ASR] 首次加载阿里 SenseVoiceSmall (ONNX GPU / CUDA FP32) 模型...")
                _sherpa_recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
                    model=gpu_model_path,
                    tokens=os.path.join(_SENSEVOICE_DIR, "tokens.txt"),
                    num_threads=2,
                    use_itn=True,
                    language="zh",
                    provider="cuda",
                    debug=False,
                )
                _sherpa_provider = "cuda"
                _asr_engine_name = "SenseVoiceSmall (ONNX GPU)"
            except Exception as e:
                print(f"[ASR] CUDA GPU 加载失败，自动回退 CPU: {e}")
                _sherpa_recognizer = None
        if _sherpa_recognizer is None:
            fallback_model = cpu_model_path if os.path.exists(cpu_model_path) else gpu_model_path
            print("[ASR] 首次加载阿里 SenseVoiceSmall (int8 ONNX CPU) 模型...")
            _sherpa_recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
                model=fallback_model,
                tokens=os.path.join(_SENSEVOICE_DIR, "tokens.txt"),
                num_threads=max(4, min(8, os.cpu_count() or 4)),
                use_itn=True,
                language="zh",
                provider="cpu",
                debug=False,
            )
            _sherpa_provider = "cpu"
            _asr_engine_name = "SenseVoiceSmall (ONNX CPU)"

    vad_config = sherpa_onnx.VadModelConfig()
    vad_config.silero_vad.model = os.path.join(_SENSEVOICE_DIR, "silero_vad.onnx")
    vad_config.silero_vad.min_silence_duration = 0.35
    vad_config.silero_vad.min_speech_duration = 0.25
    vad_config.silero_vad.max_speech_duration = 14.0
    vad_config.silero_vad.threshold = 0.45
    vad_config.sample_rate = sample_rate
    vad_config.num_threads = 2
    vad_config.provider = "cpu"

    vad = sherpa_onnx.VoiceActivityDetector(vad_config, buffer_size_in_seconds=60)
    window_size = vad_config.silero_vad.window_size or 512

    print(f"[ASR] SenseVoiceSmall ({_sherpa_provider.upper()}) 正在极速转写 {total_sec:.0f} 秒音频...")
    offset = 0
    n_samples = len(audio_input)

    def _drain_vad():
        while not vad.empty():
            seg = vad.front
            start_sec = float(seg.start) / sample_rate
            seg_samples = seg.samples
            end_sec = start_sec + (len(seg_samples) / float(sample_rate))
            vad.pop()
            stream = _sherpa_recognizer.create_stream()
            stream.accept_waveform(sample_rate, seg_samples)
            _sherpa_recognizer.decode_stream(stream)
            txt = re.sub(r"<\|[^|]+\|>", "", str(stream.result.text or "")).strip()
            txt = _to_simplified_zh(txt)
            if txt:
                yield {"text": txt, "start": round(start_sec, 1), "end": round(end_sec, 1), "total": round(total_sec, 1)}

    while offset < n_samples:
        chunk = audio_input[offset : offset + window_size]
        offset += window_size
        if len(chunk) < window_size:
            import numpy as np
            chunk = np.pad(chunk, (0, window_size - len(chunk)), mode="constant")
        vad.accept_waveform(chunk)
        for item in _drain_vad():
            yield item

    vad.flush()
    for item in _drain_vad():
        yield item


def _iter_asr_segments(audio_path: str):
    """统一流式 ASR 入口：优先 SenseVoiceSmall ONNX（最快最准），未安装则回退 faster-whisper"""
    if _has_sherpa_sensevoice():
        for seg in _iter_sensevoice_segments(audio_path):
            yield seg
        return
    for seg in _iter_whisper_segments(audio_path):
        yield seg


def _iter_whisper_segments(audio_path: str):
    """生成器：逐段产出 faster-whisper 识别结果，支持实时流式推送给前端"""
    global _whisper_model
    from faster_whisper import WhisperModel

    audio_input = _decode_audio_16k_mono(audio_path)
    if audio_input is None:
        audio_input = audio_path
    total_sec = (len(audio_input) / 16000.0) if hasattr(audio_input, "__len__") and not isinstance(audio_input, str) else 0.0

    if _whisper_model is None:
        print("[ASR] 首次加载 faster-whisper small 模型...")
        _whisper_model = WhisperModel(
            "small",
            device="cpu",
            compute_type="int8",
            cpu_threads=max(4, os.cpu_count() or 4),
        )
    if total_sec > 0:
        print(f"[ASR] 正在流式转写 {total_sec:.0f} 秒音频...")
    segments, _ = _whisper_model.transcribe(
        audio_input,
        language="zh",
        beam_size=1,
        vad_filter=True,
        condition_on_previous_text=False,
        initial_prompt="以下是普通话公考讲解内容，请使用简体中文和规范标点。",
    )
    for seg in segments:
        txt = _to_simplified_zh(seg.text.strip())
        if txt:
            yield {"text": txt, "start": float(seg.start or 0.0), "end": float(seg.end or 0.0), "total": float(total_sec)}


def _transcribe_audio(audio_path: str) -> str:
    # 优先统一流式引擎（SenseVoiceSmall ONNX -> faster-whisper）
    try:
        segs = list(_iter_asr_segments(audio_path))
        text = _format_segments_to_paragraphs(segs)
        print(f"[ASR] 转写完成，共 {len(text)} 字。")
        return text
    except ImportError:
        return ""
    except Exception as e:
        print(f"[ASR] 转写失败: {e}")
        return ""


def _write_netscape_cookiefile(tmpdir: str, raw_cookie: str, platform: str) -> str:
    """将浏览器复制的 'k1=v1; k2=v2' 字符串转为 yt-dlp 可识别的 Netscape cookies.txt"""
    clean = (raw_cookie or "").strip()
    if clean.lower().startswith("cookie:"):
        clean = clean[7:].strip()
    if not clean:
        return ""
    domains = [".bilibili.com", "www.bilibili.com"] if platform == "bilibili" else [".douyin.com", "www.douyin.com", ".iesdouyin.com"]
    lines = ["# Netscape HTTP Cookie File"]
    expiry = str(int(time.time()) + 86400 * 30)
    for pair in clean.split(";"):
        if "=" not in pair:
            continue
        k, v = pair.split("=", 1)
        k, v = k.strip(), v.strip()
        if not k:
            continue
        for dom in domains:
            flag = "TRUE" if dom.startswith(".") else "FALSE"
            lines.append(f"{dom}\t{flag}\t/\tFALSE\t{expiry}\t{k}\t{v}")
    if len(lines) <= 1:
        return ""
    path = os.path.join(tmpdir, "cookies.txt")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    return path


def _build_ytdlp_opts(tmpdir: str, cookie: str = "", platform: str = "douyin", extract_flat: bool = False, limit: int = 10, browser_cookie: Optional[str] = None) -> Dict[str, Any]:
    opts: Dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "outtmpl": os.path.join(tmpdir, "%(id)s.%(ext)s"),
        "socket_timeout": 25,
        "retries": 2,
        "http_headers": {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        },
    }
    if cookie:
        cfile = _write_netscape_cookiefile(tmpdir, cookie, platform)
        if cfile:
            opts["cookiefile"] = cfile
    elif browser_cookie:
        opts["cookiesfrombrowser"] = (browser_cookie,)
    if extract_flat:
        opts["extract_flat"] = True
        opts["playlistend"] = max(1, min(limit, 30))
    else:
        opts["noplaylist"] = True
        opts["format"] = "bestaudio/best"
        opts["writesubtitles"] = bool(cookie)
        opts["writeautomaticsub"] = bool(cookie)
        opts["subtitleslangs"] = ["zh-CN", "zh-Hans", "zh", "ai-zh"]
    return opts


def _parse_subtitle_file(tmpdir: str) -> str:
    for fn in os.listdir(tmpdir):
        if fn.lower().endswith((".srt", ".vtt", ".ass")):
            path = os.path.join(tmpdir, fn)
            try:
                raw = open(path, "r", encoding="utf-8", errors="ignore").read()
                lines = []
                for line in raw.splitlines():
                    s = line.strip()
                    if not s or s.isdigit() or "-->" in s or s.startswith("WEBVTT") or s.startswith("NOTE"):
                        continue
                    s = re.sub(r"<[^>]+>", "", s).strip()
                    if s and (not lines or lines[-1] != s):
                        lines.append(s)
                if lines:
                    return "\n".join(lines)
            except Exception:
                pass
    return ""


class ExtractReq(BaseModel):
    url: str
    platform: Optional[str] = ""
    cookie: Optional[str] = ""


class FeedReq(BaseModel):
    homeUrl: str
    platform: Optional[str] = ""
    limit: int = 8
    cookie: Optional[str] = ""


@app.get("/api/health")
def health():
    has_ytdlp = False
    try:
        import yt_dlp  # noqa: F401
        has_ytdlp = True
    except Exception:
        pass
    return {
        "ok": True,
        "yt_dlp": has_ytdlp,
        "asr": _detect_asr_engine(),
        "ts": int(time.time() * 1000),
    }


_RADAR_DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
_RADAR_DB_PATH = os.path.join(_RADAR_DATA_DIR, "radar_db.json")
_RADAR_DB_LOCK = threading.Lock()


@app.get("/api/radar/storage")
def get_radar_storage():
    """读取本机硬盘上的无限容量雷达数据库 companion/data/radar_db.json"""
    with _RADAR_DB_LOCK:
        if not os.path.exists(_RADAR_DB_PATH):
            return {"ok": True, "exists": False, "data": None}
        try:
            with open(_RADAR_DB_PATH, "r", encoding="utf-8") as f:
                payload = json.load(f)
            return {"ok": True, "exists": True, "data": payload}
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"读取本地雷达库失败：{str(e)[:160]}")


@app.post("/api/radar/storage")
async def save_radar_storage(request: Request):
    """原子写入本机硬盘上的无限容量雷达数据库 companion/data/radar_db.json（自动保留 .bak 备份）"""
    try:
        payload = await request.json()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"无效 JSON：{str(e)[:120]}")
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="数据格式错误")

    os.makedirs(_RADAR_DATA_DIR, exist_ok=True)
    tmp_path = _RADAR_DB_PATH + ".tmp"
    bak_path = _RADAR_DB_PATH + ".bak"
    with _RADAR_DB_LOCK:
        try:
            with open(tmp_path, "w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False)
            if os.path.exists(_RADAR_DB_PATH):
                try:
                    shutil.copy2(_RADAR_DB_PATH, bak_path)
                except Exception:
                    pass
            os.replace(tmp_path, _RADAR_DB_PATH)
            size_bytes = os.path.getsize(_RADAR_DB_PATH)
            items_cnt = len(((payload.get("radar") or {}).get("items")) or [])
            return {"ok": True, "items": items_cnt, "bytes": size_bytes, "updatedAt": int(time.time() * 1000)}
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"写入本地雷达库失败：{str(e)[:160]}")


class LocalCourseScanReq(BaseModel):
    rootPath: str
    courseName: Optional[str] = ""
    subject: Optional[str] = "行测"


def _natural_sort_key(text: str):
    parts = re.split(r"(\d+)", str(text or ""))
    return [int(p) if p.isdigit() else p.lower() for p in parts]


def _scan_local_course_dir(root_path: str) -> Dict[str, Any]:
    """递归扫描本地网盘课程目录，返回自然排序的视频课时列表与配套 PDF/PPT 讲义"""
    clean_root = os.path.normpath((root_path or "").strip().strip('"').strip("'"))
    if not clean_root or not os.path.isdir(clean_root):
        raise HTTPException(status_code=400, detail=f"找不到本地目录：{clean_root}")

    video_exts = {".mp4", ".mkv", ".webm", ".mov", ".m4v", ".avi"}
    doc_exts = {".pdf", ".pptx", ".ppt", ".docx", ".doc"}

    lessons: List[Dict[str, Any]] = []
    handouts: List[Dict[str, Any]] = []

    for dirpath, dirnames, filenames in os.walk(clean_root):
        dirnames.sort(key=_natural_sort_key)
        filenames.sort(key=_natural_sort_key)
        rel_dir = os.path.relpath(dirpath, clean_root)
        rel_parts = [] if rel_dir == "." else [p for p in rel_dir.replace("\\", "/").split("/") if p]

        for fn in filenames:
            ext = os.path.splitext(fn)[1].lower()
            full_path = os.path.join(dirpath, fn)
            rel_path = os.path.relpath(full_path, clean_root).replace("\\", "/")
            try:
                size_bytes = os.path.getsize(full_path)
                mtime_ms = int(os.path.getmtime(full_path) * 1000)
            except Exception:
                size_bytes = 0
                mtime_ms = int(time.time() * 1000)

            stem = os.path.splitext(fn)[0]
            if ext in video_exts:
                section = rel_parts[0] if len(rel_parts) >= 1 else "全部课程"
                chapter = rel_parts[1] if len(rel_parts) >= 2 else (rel_parts[0] if len(rel_parts) == 1 else "主目录")
                lid = "lc_" + hashlib.md5(full_path.encode("utf-8")).hexdigest()[:12]
                lessons.append({
                    "id": lid,
                    "title": stem,
                    "localPath": full_path,
                    "relPath": rel_path,
                    "section": section,
                    "chapter": chapter,
                    "pathParts": rel_parts,
                    "sizeMB": round(size_bytes / (1024 * 1024), 1),
                    "publishedAt": mtime_ms,
                })
            elif ext in doc_exts:
                handouts.append({
                    "id": "doc_" + hashlib.md5(full_path.encode("utf-8")).hexdigest()[:10],
                    "name": fn,
                    "title": stem,
                    "ext": ext.lstrip("."),
                    "localPath": full_path,
                    "relPath": rel_path,
                    "sizeMB": round(size_bytes / (1024 * 1024), 1),
                })

    return {
        "rootPath": clean_root,
        "folderName": os.path.basename(clean_root),
        "lessons": lessons,
        "handouts": handouts,
        "totalLessons": len(lessons),
        "totalHandouts": len(handouts),
    }


@app.post("/api/local_course/scan")
def api_scan_local_course(req: LocalCourseScanReq):
    return _scan_local_course_dir(req.rootPath)


@app.get("/api/local_file")
def stream_local_file(path: str, request: Request):
    """零拷贝流式代理本机硬盘 MP4 视频与 PDF 讲义，完整支持 HTTP Range 秒拖进度"""
    clean_path = os.path.normpath((path or "").strip().strip('"').strip("'"))
    if not clean_path or not os.path.isfile(clean_path):
        raise HTTPException(status_code=404, detail="本地文件不存在")
    ext = os.path.splitext(clean_path)[1].lower()
    allowed = {".mp4", ".mkv", ".webm", ".mov", ".m4v", ".m4a", ".mp3", ".pdf", ".png", ".jpg", ".jpeg", ".webp"}
    if ext not in allowed:
        raise HTTPException(status_code=403, detail=f"不支持预览该文件类型：{ext}")

    file_size = os.path.getsize(clean_path)
    ctype = mimetypes.guess_type(clean_path)[0] or ("application/pdf" if ext == ".pdf" else "video/mp4")
    range_hdr = request.headers.get("range")

    start = 0
    end = file_size - 1
    status_code = 200
    headers = {"Accept-Ranges": "bytes"}

    if range_hdr and range_hdr.startswith("bytes="):
        rng = range_hdr[6:].split(",")[0].strip()
        parts = rng.split("-", 1)
        if parts[0]:
            start = max(0, int(parts[0]))
        if len(parts) > 1 and parts[1]:
            end = min(file_size - 1, int(parts[1]))
        if start > end or start >= file_size:
            raise HTTPException(status_code=416, detail="Range Not Satisfiable")
        status_code = 206
        headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"

    content_len = end - start + 1
    headers["Content-Length"] = str(content_len)
    if ext == ".pdf":
        headers["Content-Disposition"] = "inline"

    def _iter_file():
        with open(clean_path, "rb") as f:
            f.seek(start)
            remaining = content_len
            while remaining > 0:
                chunk = f.read(min(262144, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    return StreamingResponse(_iter_file(), status_code=status_code, media_type=ctype, headers=headers)


@app.post("/api/restart")
def restart_companion():
    """供网页端一键原地重启伴侣服务（加载最新代码，无需手动找 start.bat）"""
    import subprocess

    def _do_restart():
        time.sleep(0.35)
        comp_dir = os.path.dirname(os.path.abspath(__file__))
        start_bat = os.path.join(comp_dir, "start.bat")
        try:
            if os.name == "nt" and os.path.exists(start_bat):
                subprocess.Popen(
                    f'cmd.exe /c timeout /t 1 /nobreak >nul & start "" /D "{comp_dir}" "{start_bat}"',
                    shell=True,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
            else:
                import sys
                subprocess.Popen([sys.executable, os.path.abspath(__file__)], cwd=comp_dir)
        finally:
            os._exit(0)

    threading.Thread(target=_do_restart, daemon=True).start()
    return {"ok": True, "restarting": True}


MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"


def _resolve_douyin_video_id(url: str) -> str:
    m = re.search(r"/(?:video|note|article)/(\d{10,25})", url)
    if m:
        return m.group(1)
    m = re.search(r"modal_id=(\d{10,25})", url)
    if m:
        return m.group(1)
    # 短链（v.douyin.com）跟随重定向获取真实 video_id
    req = urllib.request.Request(url, headers={"User-Agent": MOBILE_UA})
    with urllib.request.urlopen(req, timeout=15) as resp:
        final_url = resp.geturl() or url
    m = re.search(r"/(?:video|note|article)/(\d{10,25})", final_url)
    if m:
        return m.group(1)
    m = re.search(r"modal_id=(\d{10,25})", final_url)
    return m.group(1) if m else ""


def _parse_douyin_article_aweme(aw: Dict[str, Any]) -> Dict[str, Any]:
    """从抖音 aweme_detail / aweme_list 的 article_info 中无损解析长图文专栏 Markdown 与元信息"""
    aid = str(aw.get("aweme_id") or "").strip()
    art = aw.get("article_info") or {}
    ac = {}
    try:
        ac = json.loads(art.get("article_content") or "{}")
    except Exception:
        ac = {}
    fd = {}
    try:
        fd = json.loads(art.get("fe_data") or "{}")
    except Exception:
        fd = {}
    markdown = str(ac.get("markdown") or ac.get("long_article_abstract") or "").strip()
    is_truncated = bool(art.get("has_more")) or markdown.endswith("...") or markdown.endswith("…")
    title = str(art.get("article_title") or aw.get("desc") or "").strip() or f"抖音专栏 {aid}"
    author_obj = aw.get("author") or {}
    stats = aw.get("statistics") or {}
    ct = int(aw.get("create_time") or 0)
    cover = ""
    vid = aw.get("video") or {}
    cu = ((vid.get("cover") or {}).get("url_list")) or ((vid.get("origin_cover") or {}).get("url_list")) or []
    if cu:
        cover = str(cu[0])
    else:
        pc = (fd.get("pre_cover") or {}).get("url_list") or []
        hp = (fd.get("head_poster_list") or {}).get("url_list") or []
        if pc:
            cover = str(pc[0])
        elif hp:
            cover = str(hp[0])
    return {
        "platform": "douyin",
        "contentType": "article",
        "url": f"https://www.douyin.com/article/{aid}" if aid else "",
        "title": title,
        "author": str(author_obj.get("nickname") or "").strip(),
        "cover": cover,
        "likes": int(stats.get("digg_count") or 0),
        "publishedAt": ct * 1000 if ct > 0 else int(time.time() * 1000),
        "transcript": markdown,
        "truncated": is_truncated,
        "description": str(ac.get("long_article_abstract") or title)[:300],
    }


def _fetch_douyin_article_via_playwright(url: str) -> Dict[str, Any]:
    """通过无头 Edge 拦截抖音 /article/ 专栏详情接口，3 秒无损获取完整 Markdown 原文（无需语音转写）"""
    if _PW_LOGIN_OPEN:
        raise RuntimeError("请先关闭弹出的登录窗口，再提取抖音专栏文章")
    aid = _resolve_douyin_video_id(url)
    if not aid:
        raise RuntimeError("未能解析出抖音专栏文章 ID")
    target_url = f"https://www.douyin.com/article/{aid}"
    from playwright.sync_api import sync_playwright

    os.makedirs(_PW_PROFILE_DIR, exist_ok=True)
    captured: Dict[str, Any] = {}
    with _PW_LOCK:
        with sync_playwright() as p:
            ctx = p.chromium.launch_persistent_context(
                user_data_dir=_PW_PROFILE_DIR,
                channel="msedge",
                headless=True,
                viewport={"width": 1366, "height": 900},
                locale="zh-CN",
                args=["--disable-blink-features=AutomationControlled"],
            )
            try:
                page = ctx.pages[0] if ctx.pages else ctx.new_page()
                page.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined});")

                def _on_resp(resp):
                    try:
                        if "/aweme/v1/web/aweme/detail/" in resp.url and resp.status == 200:
                            body = resp.json()
                            aw = (body or {}).get("aweme_detail")
                            if isinstance(aw, dict) and (aw.get("article_info") or aw.get("aweme_id")):
                                captured["aw"] = aw
                    except Exception:
                        pass

                page.on("response", _on_resp)
                page.goto(target_url, wait_until="domcontentloaded", timeout=22000)
                for _ in range(12):
                    if "aw" in captured:
                        break
                    page.wait_for_timeout(350)
            finally:
                try:
                    ctx.close()
                except Exception:
                    pass
    aw = captured.get("aw")
    if not aw:
        raise RuntimeError("未能拦截到抖音专栏文章详情，请重试或确认链接有效")
    res = _parse_douyin_article_aweme(aw)
    if not res["url"]:
        res["url"] = target_url
    return res


def _extract_douyin_via_share_page(url: str, tmpdir: str, with_transcript: bool = True) -> Optional[Dict[str, Any]]:
    """通过抖音公开移动端分享页解析元信息与媒体直链，无需 Cookie 与 a_bogus 签名"""
    video_id = _resolve_douyin_video_id(url)
    if not video_id:
        return None
    share_url = f"https://www.iesdouyin.com/share/video/{video_id}/"
    html = ""
    for attempt in range(2):
        try:
            req = urllib.request.Request(share_url, headers={"User-Agent": MOBILE_UA})
            with urllib.request.urlopen(req, timeout=15) as resp:
                html = resp.read().decode("utf-8", errors="ignore")
            if "window._ROUTER_DATA" in html:
                break
        except Exception:
            pass
        if attempt == 0:
            time.sleep(0.8)
    m = re.search(r"window\._ROUTER_DATA\s*=\s*(\{.*?\})</script>", html)
    if not m:
        return None
    data = json.loads(m.group(1))
    loader = data.get("loaderData") or {}
    page = loader.get("video_(id)/page") or loader.get("note_(id)/page")
    if not page:
        for k, v in loader.items():
            if isinstance(v, dict) and "videoInfoRes" in v:
                page = v
                break
    items = ((page or {}).get("videoInfoRes") or {}).get("item_list") or []
    if not items:
        return None
    item = items[0]
    title = (item.get("desc") or "").strip() or f"抖音视频 {video_id}"
    author_obj = item.get("author") or {}
    author = (author_obj.get("nickname") or "").strip()
    sec_uid = (author_obj.get("sec_uid") or "").strip()
    author_url = f"https://www.douyin.com/user/{sec_uid}" if sec_uid else ""
    pub_ts = int(item.get("create_time") or time.time()) * 1000
    cover_urls = ((item.get("video") or {}).get("cover") or {}).get("url_list") or []
    cover = str(cover_urls[0]) if cover_urls else ""
    likes = int(((item.get("statistics") or {}).get("digg_count")) or 0)

    # 下载视频/音频到本地临时文件供本地 ASR 转文字（仅当 with_transcript=True）
    media_urls = ((item.get("video") or {}).get("play_addr") or {}).get("url_list") or []
    transcript = ""
    if with_transcript and media_urls:
        play_url = str(media_urls[0]).replace("playwm", "play")
        media_path = os.path.join(tmpdir, f"{video_id}.mp4")
        try:
            mreq = urllib.request.Request(play_url, headers={"User-Agent": MOBILE_UA, "Referer": "https://www.douyin.com/"})
            with urllib.request.urlopen(mreq, timeout=45) as mresp, open(media_path, "wb") as out_f:
                while True:
                    chunk = mresp.read(65536)
                    if not chunk:
                        break
                    out_f.write(chunk)
            transcript = _transcribe_audio(media_path)
        except Exception as e:
            print(f"[Douyin] 媒体下载或转写异常: {e}")

    return {
        "platform": "douyin",
        "url": f"https://www.douyin.com/video/{video_id}",
        "title": title,
        "author": author,
        "authorUrl": author_url,
        "cover": cover,
        "likes": likes,
        "description": title,
        "transcript": transcript,
        "publishedAt": pub_ts,
    }


_STREAM_CACHE_LOCK = threading.Lock()
_STREAM_URL_CACHE: Dict[str, Dict[str, Any]] = {}


def _resolve_bilibili_stream_url(url: str, cookie: str = "") -> Dict[str, Any]:
    """解析 B站 720P/1080P 高清直链（免登录即 720P MP4，带 Cookie 可到 1080P；无 360P 模糊和跳转遮罩）"""
    bv_m = re.search(r"(BV[0-9A-Za-z]{8,14})", url or "", re.I)
    if not bv_m:
        raise HTTPException(status_code=400, detail="无法解析 B站 BV 号")
    bvid = bv_m.group(1)
    cache_key = f"bili:{bvid}:{hashlib.md5((cookie or '').encode()).hexdigest()[:8]}"
    now = time.time()
    with _STREAM_CACHE_LOCK:
        hit = _STREAM_URL_CACHE.get(cache_key)
        if hit and hit["exp"] > now:
            return hit

    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Referer": "https://www.bilibili.com/",
    }
    if (cookie or "").strip():
        headers["Cookie"] = cookie.strip()

    with urllib.request.urlopen(urllib.request.Request(f"https://api.bilibili.com/x/web-interface/view?bvid={bvid}", headers=headers), timeout=12) as r:
        vdata = json.loads(r.read().decode("utf-8", errors="ignore"))
    cid = ((vdata or {}).get("data") or {}).get("cid")
    if not cid:
        raise HTTPException(status_code=502, detail="未能获取 B站视频 cid")

    play_api = f"https://api.bilibili.com/x/player/playurl?bvid={bvid}&cid={cid}&qn=80&fnval=1&platform=html5&high_quality=1"
    with urllib.request.urlopen(urllib.request.Request(play_api, headers=headers), timeout=12) as r:
        pdata = json.loads(r.read().decode("utf-8", errors="ignore"))
    durl = (((pdata or {}).get("data") or {}).get("durl")) or []
    if not durl or not durl[0].get("url"):
        raise HTTPException(status_code=502, detail="未能获取 B站高清播放流")

    entry = {
        "play_url": str(durl[0]["url"]),
        "headers": headers,
        "exp": now + 600,
    }
    with _STREAM_CACHE_LOCK:
        _STREAM_URL_CACHE[cache_key] = entry
    return entry


@app.get("/api/stream")
def stream_video(url: str, request: Request, platform: str = "", cookie: str = ""):
    """代理转发抖音无水印 / B站 720P~1080P 高清视频流，支持 Range 秒拖进度，供前端 <video> 页内高清播放"""
    plat = (platform or "").strip().lower()
    if not plat:
        plat = "bilibili" if ("bilibili.com" in url or "b23.tv" in url or re.search(r"BV[0-9A-Za-z]{8,14}", url or "", re.I)) else "douyin"

    if plat == "bilibili":
        resolved = _resolve_bilibili_stream_url(url, cookie=cookie)
        play_url = resolved["play_url"]
        headers = dict(resolved["headers"])
    else:
        video_id = _resolve_douyin_video_id(url)
        if not video_id:
            raise HTTPException(status_code=400, detail="无法解析抖音视频 ID")
        cache_key = f"dy:{video_id}"
        now = time.time()
        play_url = ""
        with _STREAM_CACHE_LOCK:
            hit = _STREAM_URL_CACHE.get(cache_key)
            if hit and hit["exp"] > now:
                play_url = hit["play_url"]
        if not play_url:
            item = _fetch_douyin_router_item(video_id)
            media_urls = ((item.get("video") or {}).get("play_addr") or {}).get("url_list") or []
            if not media_urls:
                raise HTTPException(status_code=404, detail="未找到可播放视频流")
            play_url = str(media_urls[0]).replace("playwm", "play")
            with _STREAM_CACHE_LOCK:
                _STREAM_URL_CACHE[cache_key] = {"play_url": play_url, "exp": now + 480}
        headers = {"User-Agent": MOBILE_UA, "Referer": "https://www.douyin.com/"}

    range_hdr = request.headers.get("range")
    if range_hdr:
        headers["Range"] = range_hdr

    upstream = urllib.request.urlopen(urllib.request.Request(play_url, headers=headers), timeout=25)
    resp_headers = {"Accept-Ranges": "bytes"}
    for hk in ("Content-Length", "Content-Range"):
        hv = upstream.headers.get(hk)
        if hv:
            resp_headers[hk] = hv
    status_code = getattr(upstream, "status", 200) or 200

    def _iter_stream():
        try:
            while True:
                chunk = upstream.read(65536)
                if not chunk:
                    break
                yield chunk
        finally:
            try:
                upstream.close()
            except Exception:
                pass

    return StreamingResponse(
        _iter_stream(),
        status_code=status_code,
        media_type=upstream.headers.get("Content-Type") or "video/mp4",
        headers=resp_headers,
    )


def _qs_http_get(url: str, timeout: int = 15) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Referer": "https://www.qstheory.cn/",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", errors="ignore")


def _qs_date_from_url(url: str) -> int:
    m = re.search(r"/(\d{4})(\d{2})(\d{2})/", url or "")
    if not m:
        return int(time.time() * 1000)
    try:
        import datetime
        dt = datetime.datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)), 8, 0, 0)
        return int(dt.timestamp() * 1000)
    except Exception:
        return int(time.time() * 1000)


def _qs_clean_text(s: str) -> str:
    s = re.sub(r"<[^>]+>", "", s or "")
    s = html_lib.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def _fetch_qstheory_article(url: str) -> Dict[str, Any]:
    """0.2 秒无损抓取《求是》网单篇文章正文，零反爬零 ASR"""
    raw_html = _qs_http_get(url, timeout=15)
    body_html = re.sub(r"<(?:script|style|noscript)[^>]*>.*?</(?:script|style|noscript)>", "", raw_html, flags=re.S | re.I)

    t_m = re.search(r"<h1[^>]*>(.*?)</h1>", body_html, re.S | re.I)
    if not t_m:
        t_m = re.search(r"<title[^>]*>(.*?)</title>", body_html, re.S | re.I)
    title = _qs_clean_text(t_m.group(1)) if t_m else "求是文章"
    title = re.sub(r"\s*[-_—]\s*求是网.*$", "", title).strip() or "求是文章"

    zone = body_html
    for pat in (
        r'<div[^>]+class="[^"]*(?:highlight|text|content|article)[^"]*"[^>]*>(.*?)</div>\s*(?:<div[^>]+class="[^"]*(?:share|qr|foot|editor|relate)|</article)',
        r"<article[^>]*>(.*?)</article>",
    ):
        zm = re.search(pat, body_html, re.S | re.I)
        if zm and len(zm.group(1)) > 300:
            zone = zm.group(1)
            break

    skip_re = re.compile(r"^(?:责任编辑|来源：|作者：|扫描二维码|分享到|打印|字号|Copyright|京ICP|求是网版权|地址：|邮编：|违法和不良信息)")
    paras: List[str] = []
    seen_p = set()
    for pm in re.findall(r"<p[^>]*>(.*?)</p>", zone, re.S | re.I):
        txt = _qs_clean_text(pm)
        if not txt or len(txt) < 4:
            continue
        if skip_re.search(txt):
            continue
        if txt in seen_p and len(txt) < 30:
            continue
        seen_p.add(txt)
        if len(txt) <= 36 and re.match(r"^[一二三四五六七八九十]+[、.．]", txt):
            paras.append(f"## {txt}")
        else:
            paras.append(txt)

    full_text = "\n\n".join(paras).strip()
    pub_ts = _qs_date_from_url(url)
    return {
        "platform": "qstheory",
        "contentType": "article",
        "url": url,
        "title": title,
        "author": "《求是》杂志",
        "cover": "",
        "likes": 0,
        "publishedAt": pub_ts,
        "transcript": full_text,
        "description": (paras[0] if paras else title)[:260],
    }


def _fetch_qstheory_issue_articles(issue_url: str, issue_label: str) -> List[Dict[str, Any]]:
    """抓取《求是》某一期的完整目录文章列表"""
    hi = _qs_http_get(issue_url, timeout=15)
    hi = re.sub(r"<(?:script|style)[^>]*>.*?</(?:script|style)>", "", hi, flags=re.S | re.I)
    by_url: Dict[str, Dict[str, Any]] = {}
    order: List[str] = []
    for m in re.finditer(r'<a[^>]+href=["\']([^"\']+/c\.html)["\'][^>]*>(.*?)</a>', hi, re.S | re.I):
        href = urllib.parse.urljoin(issue_url, m.group(1))
        if href == issue_url:
            continue
        txt = _qs_clean_text(m.group(2))
        if not txt or len(txt) < 4:
            continue
        if re.search(r"20\d{2}年第\d+期|^《求是》20\d{2}|目录|往期|返回首页", txt):
            continue
        if href in by_url:
            prev_t = by_url[href]["title"]
            if txt not in prev_t:
                by_url[href]["title"] = (prev_t + " " + txt).strip() if prev_t.endswith(("│", "|", "：", ":")) else (txt if len(txt) > len(prev_t) else prev_t)
        else:
            by_url[href] = {
                "platform": "qstheory",
                "contentType": "article",
                "issue": issue_label,
                "title": txt,
                "url": href,
                "cover": "",
                "likes": 0,
                "durationSec": 0,
                "publishedAt": _qs_date_from_url(href),
                "transcript": "",
            }
            order.append(href)
    return [by_url[u] for u in order]


def _fetch_qstheory_creator_feed(home_url: str, limit: int = 20, min_year: int = 2026) -> List[Dict[str, Any]]:
    """从《求是》总目录自动抓取 >= 2026 年的最新期数文章（按期倒序，最新期排最前）"""
    target = (home_url or "https://www.qstheory.cn/qs/mulu.htm").strip()
    if "/c.html" in target and "mulu" not in target:
        return _fetch_qstheory_issue_articles(target, "《求是》当期")

    mulu_html = _qs_http_get(target, timeout=15)
    year_pages: List[tuple] = []
    for m in re.finditer(r'<a[^>]+href=["\']([^"\']+)["\'][^>]*>(.*?)</a>', mulu_html, re.S | re.I):
        txt = _qs_clean_text(m.group(2))
        ym = re.match(r"^(20\d{2})年?$", txt)
        if ym and int(ym.group(1)) >= min_year:
            year_pages.append((int(ym.group(1)), urllib.parse.urljoin(target, m.group(1))))
    year_pages.sort(key=lambda x: x[0], reverse=True)

    if limit >= 200:
        max_issues = 24
    elif limit >= 100:
        max_issues = 6
    elif limit >= 50:
        max_issues = 3
    else:
        max_issues = 1

    all_issues: List[tuple] = []
    for yr, yp_url in year_pages:
        try:
            yh = _qs_http_get(yp_url, timeout=15)
            yr_issues = []
            for m in re.finditer(r'<a[^>]+href=["\']([^"\']+/c\.html)["\'][^>]*>(.*?)</a>', yh, re.S | re.I):
                itxt = _qs_clean_text(m.group(2))
                im = re.search(r"第(\d+)期", itxt)
                if im:
                    ino = int(im.group(1))
                    yr_issues.append((yr, ino, f"{yr}年第{ino}期", urllib.parse.urljoin(yp_url, m.group(1))))
            yr_issues.sort(key=lambda x: x[1], reverse=True)
            all_issues.extend(yr_issues)
        except Exception as e:
            print(f"[Qstheory] 拉取 {yr} 年目录失败: {e}")

    seen_iss = set()
    picked = []
    for yr, ino, label, iurl in all_issues:
        if iurl in seen_iss:
            continue
        seen_iss.add(iurl)
        picked.append((label, iurl))
        if len(picked) >= max_issues:
            break

    items: List[Dict[str, Any]] = []
    for label, iurl in picked:
        try:
            arts = _fetch_qstheory_issue_articles(iurl, label)
            items.extend(arts)
        except Exception as e:
            print(f"[Qstheory] 拉取 {label} 失败: {e}")
    return items


@app.post("/api/meta")
def extract_video_meta(req: ExtractReq):
    """轻量接口：仅获取视频封面图、真实发布时间、点赞数与标题（不下载音视频，不跑 ASR）"""
    url = (req.url or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="缺少视频链接")
    platform = req.platform or (
        "qstheory" if "qstheory.cn" in url else
        ("bilibili" if ("bilibili.com" in url or "b23.tv" in url or re.match(r"^BV[0-9A-Za-z]{8,14}$", url, re.I)) else "douyin")
    )
    if platform == "qstheory":
        try:
            return _fetch_qstheory_article(url)
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"未能解析求是文章：{str(e)[:160]}")
    if platform == "douyin":
        if "/article/" in url:
            try:
                return _fetch_douyin_article_via_playwright(url)
            except Exception as e:
                raise HTTPException(status_code=502, detail=f"未能解析抖音专栏：{str(e)[:160]}")
        with tempfile.TemporaryDirectory(prefix="gkt_meta_") as tmpdir:
            res = _extract_douyin_via_share_page(url, tmpdir, with_transcript=False)
            if res:
                return res
        raise HTTPException(status_code=502, detail="未能解析抖音视频元信息")

    # B站优先走官方轻量公开接口（0.15s/条，不走重型 yt-dlp，不触发并发限流）
    bv_m = re.search(r"(BV[0-9A-Za-z]{8,14})", url, re.I)
    if bv_m:
        bvid = bv_m.group(1)
        api_url = f"https://api.bilibili.com/x/web-interface/view?bvid={bvid}"
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Referer": "https://www.bilibili.com/",
        }
        if (req.cookie or "").strip():
            headers["Cookie"] = req.cookie.strip()
        try:
            mreq = urllib.request.Request(api_url, headers=headers)
            with urllib.request.urlopen(mreq, timeout=12) as mresp:
                j = json.loads(mresp.read().decode("utf-8", errors="ignore"))
            d = (j or {}).get("data") or {}
            if d and d.get("bvid"):
                pic = str(d.get("pic") or "").replace("http://", "https://")
                if pic.startswith("//"):
                    pic = "https:" + pic
                return {
                    "platform": "bilibili",
                    "url": f"https://www.bilibili.com/video/{d['bvid']}",
                    "title": d.get("title") or f"B站视频 {bvid}",
                    "cover": pic,
                    "likes": int(((d.get("stat") or {}).get("like")) or 0),
                    "durationSec": int(d.get("duration") or 0),
                    "publishedAt": int(d.get("pubdate") or 0) * 1000,
                }
        except Exception as e:
            print(f"[Bilibili Meta] 轻量接口异常，降级 yt-dlp: {e}")

    try:
        import yt_dlp
    except ImportError:
        raise HTTPException(status_code=500, detail="未安装 yt-dlp")
    with tempfile.TemporaryDirectory(prefix="gkt_meta_") as tmpdir:
        opts = _build_ytdlp_opts(tmpdir, cookie=req.cookie or "", platform=platform, extract_flat=True, limit=1)
        opts["extract_flat"] = False
        opts["noplaylist"] = True
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)
        if not info:
            raise HTTPException(status_code=502, detail="未能解析视频元信息")
        thumb = str(info.get("thumbnail") or "").replace("http://", "https://")
        return {
            "platform": platform,
            "url": info.get("webpage_url") or url,
            "title": info.get("title") or "未命名视频",
            "cover": thumb,
            "likes": int(info.get("like_count") or 0),
            "publishedAt": int(info.get("timestamp") or 0) * 1000,
        }


_PREFETCH_LOCK = threading.Lock()
_PREFETCH_MAP: Dict[str, Dict[str, Any]] = {}
_PREFETCH_POOL = ThreadPoolExecutor(max_workers=3, thread_name_prefix="gkt_prefetch")
_DOUYIN_SHARE_LOCK = threading.Lock()
_last_douyin_share_ts = 0.0
_BILI_DL_SEM = threading.Semaphore(2)


def _fetch_douyin_router_item(video_id: str) -> Dict[str, Any]:
    """串行节流请求 iesdouyin 分享页（避免多线程并发触发抖音限流），拿到真实直链后即释放锁供并发下载"""
    global _last_douyin_share_ts
    share_url = f"https://www.iesdouyin.com/share/video/{video_id}/"
    last_err = "未能解析抖音分享页数据（可能触发临时限流）"
    for attempt in range(3):
        with _DOUYIN_SHARE_LOCK:
            now = time.time()
            wait = 0.6 - (now - _last_douyin_share_ts)
            if wait > 0:
                time.sleep(wait)
            _last_douyin_share_ts = time.time()
            try:
                with urllib.request.urlopen(urllib.request.Request(share_url, headers={"User-Agent": MOBILE_UA}), timeout=18) as r:
                    html = r.read().decode("utf-8", errors="ignore")
            except Exception as e:
                html = ""
                last_err = f"抖音分享页请求异常: {str(e)[:80]}"
        if html and "window._ROUTER_DATA" in html:
            m = re.search(r"window\._ROUTER_DATA\s*=\s*(\{.*?\})</script>", html)
            if m:
                data = json.loads(m.group(1))
                loader = data.get("loaderData") or {}
                page = loader.get("video_(id)/page") or loader.get("note_(id)/page")
                if not page:
                    for _, v in loader.items():
                        if isinstance(v, dict) and "videoInfoRes" in v:
                            page = v
                            break
                items = ((page or {}).get("videoInfoRes") or {}).get("item_list") or []
                if items:
                    return items[0]
                last_err = "抖音分享页未返回视频详情（可能已删除或私密）"
        if attempt < 2:
            time.sleep(1.2 * (attempt + 1))
    raise RuntimeError(last_err)


def _prefetch_key(platform: str, url: str) -> str:
    norm_p = (platform or "douyin").strip().lower()
    norm_u = (url or "").strip()
    return hashlib.md5(f"{norm_p}:{norm_u}".encode("utf-8")).hexdigest()


def _cleanup_prefetch_entry(entry: Optional[Dict[str, Any]]) -> None:
    if not entry:
        return
    d = entry.get("dir")
    if d and os.path.isdir(d):
        try:
            shutil.rmtree(d, ignore_errors=True)
        except Exception:
            pass


def _purge_stale_prefetch(max_age_sec: int = 1200) -> None:
    now = time.time()
    stale_entries: List[Dict[str, Any]] = []
    with _PREFETCH_LOCK:
        for k in list(_PREFETCH_MAP.keys()):
            e = _PREFETCH_MAP[k]
            if e.get("status") != "downloading" and (now - float(e.get("created") or 0)) > max_age_sec:
                stale_entries.append(_PREFETCH_MAP.pop(k))
    for e in stale_entries:
        _cleanup_prefetch_entry(e)


def _download_media_to_dir(url: str, platform: str, cookie: str, tmpdir: str) -> Dict[str, Any]:
    """统一音视频下载函数（供预下载池与流式转写共用）：返回 meta / media_path / sub_txt"""
    meta: Dict[str, Any] = {
        "platform": platform,
        "url": url,
        "title": "未命名视频",
        "author": "",
        "cover": "",
        "likes": 0,
        "publishedAt": int(time.time() * 1000),
    }
    if platform == "douyin":
        video_id = _resolve_douyin_video_id(url)
        if not video_id:
            raise RuntimeError("未能解析出抖音视频 ID")
        item = _fetch_douyin_router_item(video_id)
        author_obj = item.get("author") or {}
        cover_urls = ((item.get("video") or {}).get("cover") or {}).get("url_list") or []
        meta = {
            "platform": "douyin",
            "url": f"https://www.douyin.com/video/{video_id}",
            "title": (item.get("desc") or "").strip() or f"抖音视频 {video_id}",
            "author": (author_obj.get("nickname") or "").strip(),
            "cover": str(cover_urls[0]) if cover_urls else "",
            "likes": int(((item.get("statistics") or {}).get("digg_count")) or 0),
            "publishedAt": int(item.get("create_time") or time.time()) * 1000,
        }
        media_urls = ((item.get("video") or {}).get("play_addr") or {}).get("url_list") or []
        if not media_urls:
            return {"meta": meta, "media_path": "", "sub_txt": ""}
        media_path = os.path.join(tmpdir, f"{video_id}.mp4")
        dl_ok = False
        last_dl_err = ""
        for u_idx in range(min(2, len(media_urls))):
            play_url = str(media_urls[u_idx]).replace("playwm", "play")
            for retry in range(2):
                try:
                    mreq = urllib.request.Request(play_url, headers={"User-Agent": MOBILE_UA, "Referer": "https://www.douyin.com/"})
                    with urllib.request.urlopen(mreq, timeout=60) as mresp, open(media_path, "wb") as out_f:
                        while True:
                            chunk = mresp.read(65536)
                            if not chunk:
                                break
                            out_f.write(chunk)
                    if os.path.exists(media_path) and os.path.getsize(media_path) > 1024:
                        dl_ok = True
                        break
                except Exception as e:
                    last_dl_err = str(e)[:120]
                    time.sleep(1.0)
            if dl_ok:
                break
        if not dl_ok:
            raise RuntimeError(f"抖音视频流下载失败: {last_dl_err or '文件为空'}")
        return {"meta": meta, "media_path": media_path, "sub_txt": ""}

    import yt_dlp
    opts = _build_ytdlp_opts(tmpdir, cookie=cookie or "", platform=platform, extract_flat=False)
    info = None
    last_bili_err = ""
    with _BILI_DL_SEM:
        for retry in range(2):
            try:
                with yt_dlp.YoutubeDL(opts) as ydl:
                    info = ydl.extract_info(url, download=True)
                if info:
                    break
            except Exception as e:
                last_bili_err = str(e)[:140]
                if retry == 0:
                    time.sleep(1.5)
    if not info:
        raise RuntimeError(f"未能解析 B站视频{': ' + last_bili_err if last_bili_err else ''}")
    meta = {
        "platform": "bilibili",
        "url": info.get("webpage_url") or url,
        "title": info.get("title") or "未命名视频",
        "author": info.get("uploader") or info.get("channel") or "",
        "cover": str(info.get("thumbnail") or "").replace("http://", "https://"),
        "likes": int(info.get("like_count") or 0),
        "publishedAt": int(info.get("timestamp") or time.time()) * 1000,
    }
    sub_txt = _parse_subtitle_file(tmpdir)
    media_path = ""
    if not sub_txt:
        for fn in os.listdir(tmpdir):
            if not fn.lower().endswith((".srt", ".vtt", ".ass", ".json", ".part")):
                media_path = os.path.join(tmpdir, fn)
                break
    return {"meta": meta, "media_path": media_path, "sub_txt": sub_txt}


def _run_prefetch_job(key: str, url: str, platform: str, cookie: str) -> None:
    tmpdir = tempfile.mkdtemp(prefix="gkt_pf_")
    try:
        res = _download_media_to_dir(url, platform, cookie, tmpdir)
        with _PREFETCH_LOCK:
            entry = _PREFETCH_MAP.get(key)
            if not entry:
                shutil.rmtree(tmpdir, ignore_errors=True)
                return
            entry["dir"] = tmpdir
            entry["meta"] = res["meta"]
            entry["media_path"] = res["media_path"]
            entry["sub_txt"] = res["sub_txt"]
            entry["status"] = "ready"
            entry["event"].set()
        print(f"[Prefetch] 预下载就绪: {res['meta'].get('title', '')[:28]}")
    except Exception as e:
        print(f"[Prefetch] 预下载失败 ({platform}): {str(e)[:120]}")
        shutil.rmtree(tmpdir, ignore_errors=True)
        with _PREFETCH_LOCK:
            entry = _PREFETCH_MAP.get(key)
            if entry:
                entry["status"] = "error"
                entry["error"] = str(e)[:200]
                entry["event"].set()


class PrefetchItem(BaseModel):
    url: str
    platform: Optional[str] = ""
    cookie: Optional[str] = ""


class PrefetchReq(BaseModel):
    items: List[PrefetchItem]


@app.post("/api/prefetch")
def prefetch_videos(req: PrefetchReq):
    """多线程并发预下载接口：GPU 正在转写当前视频时，提前在后台并发拉取后续 3~4 条音频到本地"""
    _purge_stale_prefetch()
    queued = 0
    statuses: Dict[str, str] = {}
    for it in (req.items or [])[:6]:
        url = (it.url or "").strip()
        if not url:
            continue
        platform = it.platform or ("bilibili" if ("bilibili.com" in url or "b23.tv" in url) else "douyin")
        key = _prefetch_key(platform, url)
        with _PREFETCH_LOCK:
            existing = _PREFETCH_MAP.get(key)
            if existing and existing.get("status") in ("downloading", "ready"):
                statuses[url] = existing["status"]
                continue
            entry = {
                "status": "downloading",
                "event": threading.Event(),
                "dir": "",
                "media_path": "",
                "meta": None,
                "sub_txt": "",
                "error": "",
                "created": time.time(),
            }
            _PREFETCH_MAP[key] = entry
        _PREFETCH_POOL.submit(_run_prefetch_job, key, url, platform, it.cookie or "")
        statuses[url] = "downloading"
        queued += 1
    return {"ok": True, "queued": queued, "statuses": statuses}


@app.post("/api/prefetch_clear")
def prefetch_clear():
    """取消批量队列时释放未消费的预下载缓存目录"""
    entries: List[Dict[str, Any]] = []
    with _PREFETCH_LOCK:
        for k in list(_PREFETCH_MAP.keys()):
            e = _PREFETCH_MAP.pop(k)
            if e.get("status") == "ready":
                entries.append(e)
    for e in entries:
        _cleanup_prefetch_entry(e)
    return {"ok": True, "cleared": len(entries)}


@app.post("/api/extract_stream")
def extract_video_stream(req: ExtractReq):
    """流式提取接口 (NDJSON)：优先秒命中预下载缓存，一边 GPU 转写一边实时推送每一句文本与进度给前端"""
    url = (req.url or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="缺少视频链接")
    platform = req.platform or (
        "qstheory" if "qstheory.cn" in url else
        ("bilibili" if ("bilibili.com" in url or "b23.tv" in url) else "douyin")
    )

    def _emit(obj: Dict[str, Any]) -> str:
        return json.dumps(obj, ensure_ascii=False) + "\n"

    def _gen():
        # 本地体系课 MP4：零下载等待，直接进 GTX 1660 GPU 极速流式转写！
        if platform == "local" or (url and os.path.isfile(url)):
            local_media = url.strip().strip('"').strip("'")
            if not os.path.isfile(local_media):
                yield _emit({"type": "error", "message": f"找不到本地视频文件：{local_media}"})
                return
            try:
                stem = os.path.splitext(os.path.basename(local_media))[0]
                meta = {
                    "platform": "local",
                    "url": local_media,
                    "title": stem,
                    "author": "",
                    "cover": "",
                    "likes": 0,
                    "publishedAt": int(os.path.getmtime(local_media) * 1000),
                }
                yield _emit({"type": "meta", **meta})
                yield _emit({"type": "status", "message": "本地视频零下载，直接进入 GPU 极速转写...", "pct": 12})
                collected: List[Dict[str, Any]] = []
                for seg in _iter_asr_segments(local_media):
                    collected.append(seg)
                    timed_paras = _build_timed_paragraphs(collected)
                    yield _emit({
                        "type": "seg",
                        "text": seg["text"],
                        "end": round(seg["end"], 1),
                        "total": round(seg["total"], 1),
                        "formatted": "\n\n".join("".join(x["t"] for x in p) for p in timed_paras),
                        "timedParas": timed_paras,
                    })
                final_timed = _build_timed_paragraphs(collected)
                final_text = "\n\n".join("".join(x["t"] for x in p) for p in final_timed)
                yield _emit({"type": "done", **meta, "transcript": final_text, "timedParas": final_timed})
            except Exception as e:
                yield _emit({"type": "error", "message": f"本地视频转写异常：{str(e)[:200]}"})
            return

        # 《求是》网文章：0.2 秒直接无损提取全文，无需下载音频与 GPU
        if platform == "qstheory":
            try:
                yield _emit({"type": "status", "message": "正在无损提取《求是》正文...", "pct": 40})
                art = _fetch_qstheory_article(url)
                yield _emit({"type": "meta", **{k: v for k, v in art.items() if k != "transcript"}})
                yield _emit({"type": "done", **art})
            except Exception as e:
                yield _emit({"type": "error", "message": f"提取求是正文异常：{str(e)[:200]}"})
            return

        # 抖音长图文专栏 (/article/) 无需下载视频与 ASR，直接 3 秒无损提取 Markdown 全文！
        if platform == "douyin" and "/article/" in url:
            try:
                yield _emit({"type": "status", "message": "检测到抖音长图文专栏，正在无损提取原文 Markdown...", "pct": 30})
                art = _fetch_douyin_article_via_playwright(url)
                yield _emit({"type": "meta", **{k: v for k, v in art.items() if k != "transcript"}})
                yield _emit({"type": "done", **art})
            except Exception as e:
                yield _emit({"type": "error", "message": f"专栏提取异常：{str(e)[:200]}"})
            return

        key = _prefetch_key(platform, url)
        prefetched_entry = None
        with _PREFETCH_LOCK:
            cand = _PREFETCH_MAP.get(key)
            if cand and cand.get("status") in ("downloading", "ready"):
                prefetched_entry = cand

        local_tmpdir = ""
        try:
            meta: Dict[str, Any] = {"platform": platform, "url": url, "title": "未命名视频", "author": "", "cover": "", "likes": 0, "publishedAt": int(time.time() * 1000)}
            media_path = ""
            sub_txt = ""

            if prefetched_entry is not None:
                if prefetched_entry.get("status") == "downloading":
                    yield _emit({"type": "status", "message": "后台预下载即将完成，正在衔接 GPU...", "pct": 10})
                    prefetched_entry["event"].wait(timeout=120)
                with _PREFETCH_LOCK:
                    prefetched_entry = _PREFETCH_MAP.pop(key, prefetched_entry)
                if prefetched_entry.get("status") == "ready":
                    meta = prefetched_entry.get("meta") or meta
                    media_path = prefetched_entry.get("media_path") or ""
                    sub_txt = prefetched_entry.get("sub_txt") or ""
                    yield _emit({"type": "meta", **meta})
                    yield _emit({"type": "status", "message": "命中预下载缓存，秒速进入 GPU 转写...", "pct": 16})
                else:
                    _cleanup_prefetch_entry(prefetched_entry)
                    prefetched_entry = None

            if prefetched_entry is None:
                local_tmpdir = tempfile.mkdtemp(prefix="gkt_stream_")
                yield _emit({"type": "status", "message": "正在下载视频音频流...", "pct": 8})
                dl = _download_media_to_dir(url, platform, req.cookie or "", local_tmpdir)
                meta = dl["meta"]
                media_path = dl["media_path"]
                sub_txt = dl["sub_txt"]
                yield _emit({"type": "meta", **meta})

            if sub_txt:
                yield _emit({"type": "done", **meta, "transcript": sub_txt})
                return
            if not media_path or not os.path.exists(media_path):
                yield _emit({"type": "done", **meta, "transcript": ""})
                return

            yield _emit({"type": "status", "message": "音频已就绪，正在解码并实时转写...", "pct": 18})
            collected: List[Dict[str, Any]] = []
            for seg in _iter_asr_segments(media_path):
                collected.append(seg)
                timed_paras = _build_timed_paragraphs(collected)
                yield _emit({
                    "type": "seg",
                    "text": seg["text"],
                    "end": round(seg["end"], 1),
                    "total": round(seg["total"], 1),
                    "formatted": "\n\n".join("".join(x["t"] for x in p) for p in timed_paras),
                    "timedParas": timed_paras,
                })
            final_timed = _build_timed_paragraphs(collected)
            final_text = "\n\n".join("".join(x["t"] for x in p) for p in final_timed)
            print(f"[ASR] 流式转写完成，共 {len(final_text)} 字。")
            yield _emit({"type": "done", **meta, "transcript": final_text, "timedParas": final_timed})
        except Exception as e:
            yield _emit({"type": "error", "message": f"转写异常：{str(e)[:200]}"})
        finally:
            if prefetched_entry is not None:
                _cleanup_prefetch_entry(prefetched_entry)
            if local_tmpdir and os.path.isdir(local_tmpdir):
                shutil.rmtree(local_tmpdir, ignore_errors=True)

    return StreamingResponse(
        _gen(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/extract")
def extract_video(req: ExtractReq):
    url = (req.url or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="缺少视频链接")

    platform = req.platform or (
        "qstheory" if "qstheory.cn" in url else
        ("bilibili" if ("bilibili.com" in url or "b23.tv" in url) else "douyin")
    )

    if platform == "qstheory":
        try:
            return _fetch_qstheory_article(url)
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"提取求是文章失败：{str(e)[:180]}")

    # 1. 抖音优先走专栏无损提取或免 Cookie 分享页解析 + 本地 ASR
    if platform == "douyin":
        if "/article/" in url:
            try:
                return _fetch_douyin_article_via_playwright(url)
            except Exception as e:
                raise HTTPException(status_code=502, detail=f"提取抖音专栏失败：{str(e)[:180]}")
        with tempfile.TemporaryDirectory(prefix="gkt_dy_") as tmpdir:
            try:
                dy_res = _extract_douyin_via_share_page(url, tmpdir)
                if dy_res:
                    return dy_res
            except Exception as e:
                print(f"[Douyin] 分享页解析失败，尝试降级 yt-dlp: {e}")

    try:
        import yt_dlp
    except ImportError:
        raise HTTPException(status_code=500, detail="未安装 yt-dlp，请运行 pip install -r requirements.txt")

    with tempfile.TemporaryDirectory(prefix="gkt_radar_") as tmpdir:
        info = None
        last_err = ""
        # 若用户填了 Cookie 直接用；未填时先直连，遇抖音 Cookie 限制自动尝试读取本机 Edge / Chrome Cookie
        attempts = [None] if (req.cookie or "").strip() else [None, "edge", "chrome"]
        for br in attempts:
            opts = _build_ytdlp_opts(tmpdir, cookie=req.cookie or "", platform=platform, extract_flat=False, browser_cookie=br)
            try:
                with yt_dlp.YoutubeDL(opts) as ydl:
                    info = ydl.extract_info(url, download=True)
                if info:
                    break
            except Exception as e:
                last_err = str(e)
                if "cookie" not in last_err.lower() and br is None:
                    break
        if not info:
            hint = "（请在雷达页左侧「本地抓取伴侣 → 配置」中粘贴一次抖音网页版 Cookie）" if "cookie" in last_err.lower() else ""
            raise HTTPException(status_code=502, detail=f"抓取视频失败：{last_err[:180]}{hint}")

        title = info.get("title") or info.get("fulltitle") or "未命名视频"
        author = info.get("uploader") or info.get("channel") or info.get("creator") or ""
        author_url = info.get("uploader_url") or info.get("channel_url") or ""
        desc = info.get("description") or ""
        webpage_url = info.get("webpage_url") or url
        pub_ts = int(info.get("timestamp") or time.time()) * 1000

        # 优先读现成中文字幕，没有再跑本地 ASR
        transcript = _parse_subtitle_file(tmpdir)
        if not transcript:
            media_file = None
            for fn in os.listdir(tmpdir):
                if not fn.lower().endswith((".srt", ".vtt", ".ass", ".json", ".part")):
                    media_file = os.path.join(tmpdir, fn)
                    break
            if media_file:
                transcript = _transcribe_audio(media_file)

        return {
            "platform": platform,
            "url": webpage_url,
            "title": title,
            "author": author,
            "authorUrl": author_url,
            "cover": str(info.get("thumbnail") or "").replace("http://", "https://"),
            "likes": int(info.get("like_count") or 0),
            "description": desc,
            "transcript": transcript,
            "publishedAt": pub_ts,
        }


def _resolve_douyin_sec_uid(url: str) -> str:
    raw = (url or "").strip()
    if not raw:
        return ""
    m = re.search(r"sec_uid=([A-Za-z0-9_-]{16,})", raw)
    if m:
        return m.group(1)
    m = re.search(r"/user/([A-Za-z0-9_-]{16,})", raw)
    if m:
        return m.group(1)
    if re.match(r"^MS4wLj[A-Za-z0-9_-]{16,}$", raw):
        return raw
    # 跟随短链（如 https://v.douyin.com/FiTNsfOGGeM/）
    req = urllib.request.Request(raw, headers={"User-Agent": MOBILE_UA})
    with urllib.request.urlopen(req, timeout=15) as resp:
        final_url = resp.geturl() or raw
    m = re.search(r"sec_uid=([A-Za-z0-9_-]{16,})", final_url)
    if m:
        return m.group(1)
    m = re.search(r"/user/([A-Za-z0-9_-]{16,})", final_url)
    return m.group(1) if m else ""


async def _fetch_douyin_creator_feed_via_f2(home_url: str, limit: int, cookie: str) -> List[Dict[str, Any]]:
    from f2.apps.douyin.handler import DouyinHandler

    sec_uid = _resolve_douyin_sec_uid(home_url)
    if not sec_uid:
        raise ValueError("未能从主页链接解析出抖音 sec_uid，请检查链接是否正确")

    clean_cookie = (cookie or "").strip()
    if clean_cookie.lower().startswith("cookie:"):
        clean_cookie = clean_cookie[7:].strip()

    kwargs = {
        "headers": {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Referer": "https://www.douyin.com/",
        },
        "cookie": clean_cookie,
        "proxies": {"http://": None, "https://": None},
    }
    handler = DouyinHandler(kwargs)
    items: List[Dict[str, Any]] = []
    seen = set()
    max_n = max(1, min(int(limit or 20), 300))

    async for page_filter in handler.fetch_user_post_videos(
        sec_user_id=sec_uid,
        page_counts=20,
        max_counts=max_n,
    ):
        raw = page_filter._to_raw() if hasattr(page_filter, "_to_raw") else {}
        aweme_list = (raw or {}).get("aweme_list") or []
        for aw in aweme_list:
            if not isinstance(aw, dict):
                continue
            aid = str(aw.get("aweme_id") or "").strip()
            if not aid or aid in seen:
                continue
            seen.add(aid)
            if aw.get("aweme_type") == 163 or aw.get("article_info"):
                art_parsed = _parse_douyin_article_aweme(aw)
                items.append({
                    "awemeId": aid,
                    "contentType": "article",
                    "title": art_parsed["title"],
                    "url": art_parsed["url"] or f"https://www.douyin.com/article/{aid}",
                    "cover": art_parsed["cover"],
                    "description": art_parsed["description"],
                    "transcript": "" if art_parsed.get("truncated") else art_parsed["transcript"],
                    "likes": art_parsed["likes"],
                    "durationSec": 0,
                    "publishedAt": art_parsed["publishedAt"],
                })
                continue
            desc = str(aw.get("desc") or "").strip()
            stats = aw.get("statistics") or {}
            likes = int(stats.get("digg_count") or 0)
            ct = int(aw.get("create_time") or 0)
            dur_ms = int((aw.get("video") or {}).get("duration") or 0)
            items.append({
                "awemeId": aid,
                "title": desc or f"抖音视频 {aid}",
                "url": f"https://www.douyin.com/video/{aid}",
                "description": desc,
                "likes": likes,
                "durationSec": round(dur_ms / 1000) if dur_ms > 0 else 0,
                "publishedAt": ct * 1000 if ct > 0 else int(time.time() * 1000),
            })
            if len(items) >= max_n:
                break
        if len(items) >= max_n:
            break
    return items


_PW_LOCK = threading.Lock()
_PW_LOGIN_OPEN = False
_PW_PROFILE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "browser_profile", "douyin")


@app.post("/api/douyin/login")
def open_douyin_login_browser():
    """弹出伴侣专属 Edge 窗口让用户扫码登录一次抖音，登录态永久保存在 companion/browser_profile/douyin"""
    global _PW_LOGIN_OPEN
    try:
        from playwright.sync_api import sync_playwright  # noqa: F401
    except ImportError:
        raise HTTPException(status_code=500, detail="未安装 playwright，请运行 pip install playwright")
    if _PW_LOGIN_OPEN:
        return {"ok": True, "message": "抖音登录窗口已在打开中，请在弹出的 Edge 窗口完成扫码登录后关闭窗口即可"}

    def _run_login():
        global _PW_LOGIN_OPEN
        _PW_LOGIN_OPEN = True
        os.makedirs(_PW_PROFILE_DIR, exist_ok=True)
        try:
            with _PW_LOCK:
                from playwright.sync_api import sync_playwright
                with sync_playwright() as p:
                    ctx = p.chromium.launch_persistent_context(
                        user_data_dir=_PW_PROFILE_DIR,
                        channel="msedge",
                        headless=False,
                        viewport={"width": 1200, "height": 820},
                        locale="zh-CN",
                        args=["--disable-blink-features=AutomationControlled"],
                    )
                    page = ctx.pages[0] if ctx.pages else ctx.new_page()
                    page.goto("https://www.douyin.com/", wait_until="domcontentloaded", timeout=30000)
                    print("[Douyin Login] 已打开 Edge 窗口，请扫码登录抖音；登录完成后直接关闭该窗口即可保存登录态。")
                    # 等待用户关闭窗口或最多等待 5 分钟
                    deadline = time.time() + 300
                    while time.time() < deadline:
                        try:
                            if len(ctx.pages) == 0:
                                break
                        except Exception:
                            break
                        time.sleep(0.8)
                    try:
                        ctx.close()
                    except Exception:
                        pass
                    print("[Douyin Login] 登录窗口已关闭，登录态已保存。")
        except Exception as e:
            print(f"[Douyin Login] 打开登录窗口异常: {e}")
        finally:
            _PW_LOGIN_OPEN = False

    threading.Thread(target=_run_login, daemon=True).start()
    return {"ok": True, "message": "已弹出 Edge 登录窗口，请扫码登录抖音后直接关闭窗口即可永久保存登录态"}


def _fetch_douyin_creator_feed_via_playwright(home_url: str, limit: int) -> List[Dict[str, Any]]:
    """使用系统自带 Edge (Playwright 无头模式 + 持久化登录态) 后台拦截抖音真实作品列表接口，彻底绕开 403 a_bogus 风控"""
    if _PW_LOGIN_OPEN:
        raise RuntimeError("检测到抖音登录窗口仍开着，请先关闭该 Edge 窗口保存登录态，再点「拉取目录」")
    from playwright.sync_api import sync_playwright

    sec_uid = _resolve_douyin_sec_uid(home_url)
    target_url = f"https://www.douyin.com/user/{sec_uid}" if sec_uid else home_url
    max_n = max(1, min(int(limit or 20), 200))
    os.makedirs(_PW_PROFILE_DIR, exist_ok=True)

    items: List[Dict[str, Any]] = []
    seen = set()

    def _ingest_aweme_list(aweme_list: List[Any]) -> None:
        for aw in aweme_list or []:
            if not isinstance(aw, dict):
                continue
            aid = str(aw.get("aweme_id") or "").strip()
            if not aid or aid in seen:
                continue
            seen.add(aid)
            if aw.get("aweme_type") == 163 or aw.get("article_info"):
                art_parsed = _parse_douyin_article_aweme(aw)
                items.append({
                    "awemeId": aid,
                    "contentType": "article",
                    "title": art_parsed["title"],
                    "url": art_parsed["url"] or f"https://www.douyin.com/article/{aid}",
                    "cover": art_parsed["cover"],
                    "description": art_parsed["description"],
                    "transcript": "" if art_parsed.get("truncated") else art_parsed["transcript"],
                    "likes": art_parsed["likes"],
                    "durationSec": 0,
                    "publishedAt": art_parsed["publishedAt"],
                })
                continue
            desc = str(aw.get("desc") or "").strip()
            stats = aw.get("statistics") or {}
            likes = int(stats.get("digg_count") or 0)
            ct = int(aw.get("create_time") or 0)
            vid = aw.get("video") or {}
            dur_ms = int(vid.get("duration") or 0)
            cover_urls = ((vid.get("cover") or {}).get("url_list")) or ((vid.get("origin_cover") or {}).get("url_list")) or []
            cover = str(cover_urls[0]) if cover_urls else ""
            items.append({
                "awemeId": aid,
                "title": desc or f"抖音视频 {aid}",
                "url": f"https://www.douyin.com/video/{aid}",
                "cover": cover,
                "description": desc,
                "likes": likes,
                "durationSec": round(dur_ms / 1000) if dur_ms > 0 else 0,
                "publishedAt": ct * 1000 if ct > 0 else int(time.time() * 1000),
            })

    with _PW_LOCK:
        with sync_playwright() as p:
            ctx = p.chromium.launch_persistent_context(
                user_data_dir=_PW_PROFILE_DIR,
                channel="msedge",
                headless=True,
                viewport={"width": 1366, "height": 900},
                locale="zh-CN",
                args=["--disable-blink-features=AutomationControlled"],
            )
            try:
                page = ctx.pages[0] if ctx.pages else ctx.new_page()
                page.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined});")

                def _on_resp(resp):
                    try:
                        if "/aweme/v1/web/aweme/post" in resp.url and resp.status == 200:
                            body = resp.json()
                            _ingest_aweme_list((body or {}).get("aweme_list") or [])
                    except Exception:
                        pass

                page.on("response", _on_resp)
                print(f"[Playwright] 后台静默拉取抖音主页: {target_url} (目标 {max_n} 条)")
                page.goto(target_url, wait_until="domcontentloaded", timeout=30000)
                page.wait_for_timeout(3200)

                # 尝试关闭可能挡住滚动的登录弹窗（若未登录时弹出）
                try:
                    page.keyboard.press("Escape")
                except Exception:
                    pass

                stagnant = 0
                for _ in range(14):
                    if len(items) >= max_n:
                        break
                    before = len(items)
                    try:
                        page.evaluate("window.scrollBy(0, document.body.scrollHeight)")
                    except Exception:
                        break
                    page.wait_for_timeout(1600)
                    if len(items) == before:
                        stagnant += 1
                        if stagnant >= 2:
                            break
                    else:
                        stagnant = 0

                print(f"[Playwright] 抖音主页拦截完成，共获取 {len(items)} 条作品。")
            finally:
                try:
                    ctx.close()
                except Exception:
                    pass

    return items[:max_n]


def _fetch_bilibili_creator_feed_via_playwright(home_url: str, limit: int) -> List[Dict[str, Any]]:
    """使用系统自带 Edge 后台拦截 B站 UP主空间 /x/space/wbi/arc/search 接口，比 yt-dlp 快 5 倍且不卡 Wbi 签名"""
    if _PW_LOGIN_OPEN:
        raise RuntimeError("检测到登录窗口仍开着，请先关闭该 Edge 窗口后再拉取目录")
    from playwright.sync_api import sync_playwright

    target_url = home_url.strip()
    if re.match(r"^https?://space\.bilibili\.com/\d+/?$", target_url):
        target_url = target_url.rstrip("/") + "/upload/video"
    max_n = max(1, min(int(limit or 20), 120))
    os.makedirs(_PW_PROFILE_DIR, exist_ok=True)

    items: List[Dict[str, Any]] = []
    seen = set()

    def _ingest_vlist(vlist: List[Any]) -> None:
        for v in vlist or []:
            if not isinstance(v, dict):
                continue
            bvid = str(v.get("bvid") or "").strip()
            if not bvid or bvid in seen:
                continue
            seen.add(bvid)
            pic = str(v.get("pic") or "").replace("http://", "https://")
            if pic.startswith("//"):
                pic = "https:" + pic
            created = int(v.get("created") or 0)
            items.append({
                "title": str(v.get("title") or "").strip() or f"B站视频 {bvid}",
                "url": f"https://www.bilibili.com/video/{bvid}",
                "cover": pic,
                "description": str(v.get("description") or "").strip(),
                "likes": 0,
                "durationSec": 0,
                "publishedAt": created * 1000 if created > 0 else int(time.time() * 1000),
            })

    with _PW_LOCK:
        with sync_playwright() as p:
            ctx = p.chromium.launch_persistent_context(
                user_data_dir=_PW_PROFILE_DIR,
                channel="msedge",
                headless=True,
                viewport={"width": 1366, "height": 900},
                locale="zh-CN",
                args=["--disable-blink-features=AutomationControlled"],
            )
            try:
                page = ctx.pages[0] if ctx.pages else ctx.new_page()
                page.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined});")

                def _on_resp(resp):
                    try:
                        if "/x/space/wbi/arc/search" in resp.url and resp.status == 200:
                            body = resp.json()
                            vlist = ((((body or {}).get("data") or {}).get("list") or {}).get("vlist")) or []
                            _ingest_vlist(vlist)
                    except Exception:
                        pass

                page.on("response", _on_resp)
                print(f"[Playwright] 后台静默拉取 B站 UP主投稿: {target_url} (目标 {max_n} 条)")
                page.goto(target_url, wait_until="domcontentloaded", timeout=25000)
                page.wait_for_timeout(3000)
                print(f"[Playwright] B站 UP主拦截完成，共获取 {len(items)} 条投稿。")
            finally:
                try:
                    ctx.close()
                except Exception:
                    pass
    return items[:max_n]


class ProfileReq(BaseModel):
    homeUrl: str
    platform: Optional[str] = ""


def _fetch_creator_profile(platform: str, home_url: str) -> Dict[str, str]:
    """轻量零 Cookie 获取博主真实头像、官方简介与昵称（支持 B站 / 抖音 / 求是网）"""
    url = (home_url or "").strip()
    if not url:
        return {"name": "", "avatar": "", "bio": ""}
    plat = (platform or "").strip().lower()
    if not plat:
        if "qstheory.cn" in url:
            plat = "qstheory"
        elif "bilibili.com" in url or "b23.tv" in url:
            plat = "bilibili"
        else:
            plat = "douyin"

    try:
        if plat == "qstheory":
            bio = "中共中央委员会机关刊《求是》杂志主办的理论宣传研究平台，突出权威性、理论性与指导性。"
            try:
                req = urllib.request.Request(
                    "https://www.qstheory.cn/",
                    headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
                )
                with urllib.request.urlopen(req, timeout=10) as resp:
                    raw = resp.read().decode("utf-8", errors="ignore")
                m = re.search(r'<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']+)["\']', raw, re.I)
                if m and m.group(1).strip():
                    bio = html_lib.unescape(m.group(1).strip())
            except Exception:
                pass
            return {"name": "《求是》杂志", "avatar": "images/avatars/qstheory.png", "bio": bio}

        if plat == "bilibili":
            target = url
            if "b23.tv" in target:
                try:
                    req_r = urllib.request.Request(target, headers={"User-Agent": "Mozilla/5.0"})
                    with urllib.request.urlopen(req_r, timeout=10) as r:
                        target = r.geturl()
                except Exception:
                    pass
            m_mid = re.search(r"space\.bilibili\.com/(\d+)", target)
            if not m_mid:
                return {"name": "", "avatar": "", "bio": ""}
            mid = m_mid.group(1)
            api_url = f"https://api.bilibili.com/x/web-interface/card?mid={mid}"
            req = urllib.request.Request(api_url, headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                "Referer": f"https://space.bilibili.com/{mid}"
            })
            with urllib.request.urlopen(req, timeout=12) as resp:
                j = json.loads(resp.read().decode("utf-8", errors="ignore"))
            card = (j.get("data") or {}).get("card") or {}
            face = str(card.get("face") or "").strip()
            if face.startswith("http://"):
                face = "https://" + face[7:]
            return {
                "name": str(card.get("name") or "").strip(),
                "avatar": face,
                "bio": str(card.get("sign") or "").strip(),
            }

        if plat == "douyin":
            mobile_ua = (
                "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
                "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
            )
            final_url = url
            if "v.douyin.com" in url or "/user/" not in url:
                try:
                    req_r = urllib.request.Request(url, headers={"User-Agent": mobile_ua})
                    with urllib.request.urlopen(req_r, timeout=12) as r:
                        final_url = r.geturl()
                except Exception:
                    pass
            sec_uid = ""
            m_q = re.search(r"sec_uid=([^&#]+)", final_url)
            if m_q:
                sec_uid = urllib.parse.unquote(m_q.group(1))
            else:
                m_p = re.search(r"/user/([^/?#]+)", final_url)
                if m_p:
                    sec_uid = m_p.group(1)
            if not sec_uid:
                return {"name": "", "avatar": "", "bio": ""}
            api_url = f"https://www.iesdouyin.com/web/api/v2/user/info/?sec_uid={urllib.parse.quote(sec_uid)}"
            req = urllib.request.Request(api_url, headers={"User-Agent": mobile_ua})
            with urllib.request.urlopen(req, timeout=12) as resp:
                j = json.loads(resp.read().decode("utf-8", errors="ignore"))
            uinfo = j.get("user_info") or {}
            avatar = ""
            for k in ("avatar_larger", "avatar_medium", "avatar_thumb"):
                urls = (uinfo.get(k) or {}).get("url_list") or []
                if urls:
                    avatar = str(urls[0]).strip()
                    break
            if avatar and "/100x100/" in avatar:
                avatar = avatar.replace("/100x100/", "/720x720/")
            return {
                "name": str(uinfo.get("nickname") or "").strip(),
                "avatar": avatar,
                "bio": str(uinfo.get("signature") or "").strip(),
            }
    except Exception as e:
        print(f"[Profile] 获取博主档案失败 ({plat}): {e}")
    return {"name": "", "avatar": "", "bio": ""}


@app.post("/api/creator/profile")
async def creator_profile(req: ProfileReq):
    import asyncio
    home_url = (req.homeUrl or "").strip()
    if not home_url:
        raise HTTPException(status_code=400, detail="缺少博主主页链接")
    prof = await asyncio.to_thread(_fetch_creator_profile, req.platform or "", home_url)
    return prof


@app.post("/api/creator/feed")
async def creator_feed(req: FeedReq):
    import asyncio
    home_url = (req.homeUrl or "").strip()
    if not home_url:
        raise HTTPException(status_code=400, detail="缺少博主主页链接")

    platform = req.platform or (
        "qstheory" if "qstheory.cn" in home_url else
        ("bilibili" if ("bilibili.com" in home_url or "b23.tv" in home_url) else "douyin")
    )
    profile_task = asyncio.create_task(asyncio.to_thread(_fetch_creator_profile, platform, home_url))

    async def _get_prof():
        try:
            return await asyncio.wait_for(profile_task, timeout=12)
        except Exception:
            return {"name": "", "avatar": "", "bio": ""}

    if platform == "qstheory":
        try:
            qs_items = await asyncio.to_thread(_fetch_qstheory_creator_feed, home_url, req.limit, 2026)
            return {"items": qs_items, "engine": "qstheory-http", "profile": await _get_prof()}
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"拉取《求是》目录失败：{str(e)[:200]}")

    # 抖音博主主页优先使用 Playwright 复用本机 Edge 后台静默拦截真实作品列表（零 403 风控）
    if platform == "douyin":
        try:
            dy_items = await asyncio.to_thread(_fetch_douyin_creator_feed_via_playwright, home_url, req.limit)
            if dy_items:
                return {"items": dy_items, "engine": "playwright-edge", "profile": await _get_prof()}
            raise HTTPException(
                status_code=502,
                detail="抖音触发登录校验，未能获取作品列表。请先点左侧栏「登录抖音」扫码授权一次（之后永久记住，再点拉取目录即可）"
            )
        except HTTPException:
            raise
        except ImportError:
            pass
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"后台 Edge 拉取抖音主页失败：{str(e)[:200]}")

        try:
            dy_items = await _fetch_douyin_creator_feed_via_f2(home_url, req.limit, req.cookie or "")
            return {"items": dy_items, "engine": "f2", "profile": await _get_prof()}
        except ImportError:
            raise HTTPException(status_code=500, detail="未安装 playwright 或 f2，请运行 pip install playwright")
        except Exception as e:
            err_msg = str(e)
            hint = "（建议点左侧栏「登录抖音」使用后台 Edge 自动拉取）"
            raise HTTPException(status_code=502, detail=f"拉取抖音主页失败：{err_msg[:180]}{hint}")

    # B站 UP 主空间优先走 Playwright 拦截官方 Wbi 接口（秒出真实标题与封面，不卡 yt-dlp）
    if platform == "bilibili":
        try:
            bili_items = await asyncio.to_thread(_fetch_bilibili_creator_feed_via_playwright, home_url, req.limit)
            if bili_items:
                return {"items": bili_items, "engine": "playwright-edge", "profile": await _get_prof()}
        except Exception as e:
            print(f"[Playwright] B站空间拦截失败，降级 yt-dlp: {e}")

    try:
        import yt_dlp
    except ImportError:
        raise HTTPException(status_code=500, detail="未安装 yt-dlp，请运行 pip install -r requirements.txt")

    # B站空间链接若未带 /video，自动补齐以兼容 yt-dlp 拉取投稿列表
    if platform == "bilibili" and re.match(r"^https?://space\.bilibili\.com/\d+/?$", home_url):
        home_url = home_url.rstrip("/") + "/video"

    with tempfile.TemporaryDirectory(prefix="gkt_feed_") as tmpdir:
        opts = _build_ytdlp_opts(tmpdir, cookie=req.cookie or "", platform=platform, extract_flat=True, limit=req.limit)
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(home_url, download=False)
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"拉取主页动态失败：{str(e)[:220]}")

        entries = (info or {}).get("entries") or []
        items: List[Dict[str, Any]] = []
        now_ms = int(time.time() * 1000)
        for idx, ent in enumerate(entries[: max(1, min(req.limit, 100))]):
            if not ent:
                continue
            item_url = ent.get("webpage_url") or ent.get("url") or ""
            if not item_url:
                continue
            ts = int(ent.get("timestamp") or 0) * 1000 if ent.get("timestamp") else (now_ms - idx * 60000)
            items.append({
                "title": ent.get("title") or "新发布视频",
                "url": item_url,
                "description": ent.get("description") or "",
                "likes": int(ent.get("like_count") or 0),
                "durationSec": int(ent.get("duration") or 0),
                "publishedAt": ts,
            })
        return {"items": items, "engine": "yt-dlp", "profile": await _get_prof()}


if __name__ == "__main__":
    import uvicorn
    print("公考通本地抓取伴侣已启动：http://0.0.0.0:8787（本机与局域网设备均可访问）")
    print("检测到的本地 ASR 引擎：", _detect_asr_engine())
    uvicorn.run(app, host="0.0.0.0", port=8787, log_level="warning")
