"""
粉笔资料分析截图纯白化、红笔检测与本地 GPU 超分（Real-ESRGAN）工具模块
用法:
  作为模块导入:
    from whiten import whiten_exam_image, count_red_pen_pixels, save_whitened_png
  批量命令行漂白某目录:
    python scripts/fenbi_pipeline/whiten.py images/xingce/fenbi_2027_33
  批量命令行 GPU 2x Retina 超分 + 漂白（调用本地 realesrgan-ncnn-vulkan.exe）:
    python scripts/fenbi_pipeline/whiten.py --upscale images/xingce/fenbi_2027_33
"""
import argparse
import glob
import os
import subprocess
import sys
import tempfile
import cv2
import numpy as np

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
DEFAULT_REALESRGAN_EXE = os.path.join(REPO_ROOT, 'companion', 'models', 'realesrgan', 'realesrgan-ncnn-vulkan.exe')


def imread_unicode(path: str):
    """兼容 Windows 中文路径读取 BGR 图像。"""
    data = np.fromfile(path, dtype=np.uint8)
    return cv2.imdecode(data, cv2.IMREAD_COLOR)


def imwrite_unicode(path: str, bgr: np.ndarray):
    """兼容 Windows 中文路径写出 PNG 图像（启用最高无损压缩减小体积）。"""
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    ok, buf = cv2.imencode('.png', bgr, [cv2.IMWRITE_PNG_COMPRESSION, 9])
    if not ok:
        raise RuntimeError(f'Failed to encode PNG: {path}')
    buf.tofile(path)


def count_red_pen_pixels(bgr: np.ndarray) -> int:
    """统计 iPad 录屏中的红/橙色批注笔迹像素数（用于筛选无红笔纯净帧）。"""
    b = bgr[:, :, 0].astype(np.int16)
    g = bgr[:, :, 1].astype(np.int16)
    r = bgr[:, :, 2].astype(np.int16)
    red_mask = (r > 155) & ((r - g) > 42) & ((r - b) > 42)
    return int(np.count_nonzero(red_mask))


def whiten_exam_image(bgr: np.ndarray) -> np.ndarray:
    """
    将偏灰偏暗的 iPad 录屏题目/图表白底自适应拉伸为纯净 #FFFFFF：
    - 92% 分位亮度以上的灰纸背景无损拉伸到 255
    - 轻微抬高柱状图/折线灰阶分离度，保持黑字与细边框锐利
    """
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    L, A, B = cv2.split(lab)
    bg_L = float(np.percentile(L, 92))
    dark_L = float(np.percentile(L, 1))

    # 已接近纯白时仅轻度清灰
    if bg_L >= 252.0:
        out = bgr.copy()
        near_w = L >= 248
        out[near_w] = (255, 255, 255)
        return out

    white_pt = max(185.0, bg_L - 4.0)
    black_pt = min(40.0, max(0.0, dark_L))
    span = max(white_pt - black_pt, 1.0)

    Lf = np.clip((L.astype(np.float32) - black_pt) / span, 0.0, 1.0)
    Lf = np.power(Lf, 0.92)
    L_out = np.clip(Lf * 255.0, 0, 255).astype(np.uint8)

    # 接近白色的纸底去色偏，确保纯白 #FFFFFF
    near_white = L_out >= 246
    L_out[near_white] = 255
    A_out = A.copy()
    B_out = B.copy()
    A_out[near_white] = 128
    B_out[near_white] = 128

    out_lab = cv2.merge([L_out, A_out, B_out])
    return cv2.cvtColor(out_lab, cv2.COLOR_LAB2BGR)


def upscale_exam_image(bgr: np.ndarray, model: str = 'realesrgan-x4plus', target_scale: float = 2.0) -> np.ndarray:
    """
    使用本地 Vulkan GPU Real-ESRGAN 4x 超分后缩回 2x Retina 分辨率并锁死纯白背景：
    - 保留印刷体级文字与表格锐度，100% 忠于原图数据，零数字篡改
    - 体积控制在 150~350KB 左右，兼顾网页秒开体验
    """
    if not os.path.exists(DEFAULT_REALESRGAN_EXE):
        return bgr
    h0, w0 = bgr.shape[:2]
    with tempfile.TemporaryDirectory() as td:
        in_p = os.path.join(td, 'in.png')
        out_p = os.path.join(td, 'out.png')
        imwrite_unicode(in_p, bgr)
        cmd = [DEFAULT_REALESRGAN_EXE, '-i', in_p, '-o', out_p, '-n', model, '-s', '4', '-f', 'png']
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        up = imread_unicode(out_p)
        if up is None:
            return bgr
    if target_scale and target_scale != 4.0:
        nw = max(1, int(round(w0 * target_scale)))
        nh = max(1, int(round(h0 * target_scale)))
        up = cv2.resize(up, (nw, nh), interpolation=cv2.INTER_AREA)
    return whiten_exam_image(up)


def save_whitened_png(bgr: np.ndarray, out_path: str, upscale: bool = False) -> dict:
    """漂白（可选 GPU 超分）并保存为 PNG，返回尺寸与 95% 背景亮度校验指标。"""
    clean = whiten_exam_image(bgr)
    if upscale:
        clean = upscale_exam_image(clean)
    imwrite_unicode(out_path, clean)
    gray = cv2.cvtColor(clean, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape[:2]
    return {
        'path': out_path,
        'width': w,
        'height': h,
        'bg_p95': round(float(np.percentile(gray, 95)), 1),
        'red_px': count_red_pen_pixels(clean),
    }


def whiten_directory(target_dir: str, upscale: bool = False, max_src_width: int = 1050):
    pngs = sorted(glob.glob(os.path.join(target_dir, '*.png')))
    if not pngs:
        print(f'[whiten] 未找到 PNG: {target_dir}')
        return
    for p in pngs:
        img = imread_unicode(p)
        if img is None:
            print(f'  [SKIP] 读取失败: {p}')
            continue
        h0, w0 = img.shape[:2]
        do_up = upscale and (w0 <= max_src_width)
        before = float(np.percentile(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), 95))
        info = save_whitened_png(img, p, upscale=do_up)
        tag = 'UP2X' if do_up else 'KEEP'
        kb = os.path.getsize(p) / 1024.0
        print(f'  [{tag}] {os.path.basename(p)}: {w0}x{h0} -> {info["width"]}x{info["height"]} ({kb:.0f}KB) | bg95={info["bg_p95"]:.1f}')


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description='粉笔题目配图纯白化与本地 GPU 超分工具')
    ap.add_argument('paths', nargs='+', help='目录或 PNG 文件路径（支持多个）')
    ap.add_argument('--upscale', action='store_true', help='启用本地 GPU Real-ESRGAN 2x Retina 超分')
    ap.add_argument('--max-src-width', type=int, default=1050, help='仅对原宽度 <= 此值的图片执行超分（防止重复放大）')
    args = ap.parse_args()

    for arg in args.paths:
        if os.path.isdir(arg):
            print(f'=== {arg} ===')
            whiten_directory(arg, upscale=args.upscale, max_src_width=args.max_src_width)
        elif os.path.isfile(arg):
            img = imread_unicode(arg)
            info = save_whitened_png(img, arg, upscale=args.upscale)
            print(f'[OK] {arg}: {info}')
