"""
纯本地 0 Token 教材插图去黄漂白与锐化增清模块 (Pillow + NumPy)
原理：
  1. 自适应纸张底色估计：取高亮背景像素的 RGB 中位数，按通道除法归一化，将偏黄/发灰的扫描底色漂成纯白，同时保留彩色流程图与标注颜色。
  2. 轻微纸面噪点漂白 + 文字对比度压黑：消除扫描灰底，让发虚字迹变清晰。
  3. 小图 Lanczos 适度高清放大 + UnsharpMask 边缘锐化：让细线条、箭头和小字更锐利。
  4. 批量优化前自动备份原图到 assets_orig/，支持随时一键还原。
"""
import shutil
from pathlib import Path
from typing import Tuple

import numpy as np
from PIL import Image, ImageEnhance, ImageFilter

IMAGE_EXTS = {'.png', '.jpg', '.jpeg', '.webp', '.bmp'}


def enhance_pil_image(img: Image.Image, upscale_small: bool = True) -> Image.Image:
    """对单张教材扫描插图执行去黄漂白 + 压黑 + 锐化增清。"""
    orig_mode = img.mode
    rgb = img.convert('RGB')
    arr = np.asarray(rgb, dtype=np.float32)

    # 1. 检测是否存在浅色纸张背景（避免误伤纯深色照片/黑底截图）
    luma = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
    bright_ratio = float(np.mean(luma > 165.0))

    if bright_ratio >= 0.22:
        p88 = float(np.percentile(luma, 88))
        mask = luma >= max(p88, 165.0)
        if np.any(mask):
            bg = np.median(arr[mask], axis=0)  # [bg_r, bg_g, bg_b]
            if float(np.min(bg)) >= 165.0:
                bg_safe = np.clip(bg, 175.0, 255.0)
                # 按通道除法归一化：把偏黄纸底 (如 245, 236, 214) 精准漂成纯白 (255, 255, 255)
                arr = arr * (255.0 / bg_safe)
                arr = np.clip(arr, 0.0, 255.0)

                # 柔和清除极浅纸面灰斑（>236 平滑拉到 255，保留抗锯齿边缘）
                min_ch = np.min(arr, axis=2, keepdims=True)
                soft_white = np.clip((min_ch - 234.0) / 16.0, 0.0, 1.0)
                arr = arr * (1.0 - soft_white) + 255.0 * soft_white

                # 轻度压黑深色文字与线条（gamma ~ 1.15 作用于非白区域）
                norm = arr / 255.0
                dark_boost = np.power(norm, 1.14) * 255.0
                # 只在偏暗区域生效，保证白色背景不变暗
                ink_weight = np.clip((235.0 - min_ch) / 80.0, 0.0, 1.0)
                arr = arr * (1.0 - ink_weight * 0.65) + dark_boost * (ink_weight * 0.65)
                arr = np.clip(arr, 0.0, 255.0)

    out = Image.fromarray(arr.astype(np.uint8), mode='RGB')

    # 2. 对分辨率偏小的切图做适度 Lanczos 高清放大
    if upscale_small:
        w, h = out.size
        long_side = max(w, h)
        if 80 <= long_side < 950:
            scale = min(1.8, 1280.0 / float(long_side))
            if scale > 1.15:
                out = out.resize((int(round(w * scale)), int(round(h * scale))), Image.Resampling.LANCZOS)

    # 3. 轻度对比度 + UnsharpMask 锐化文字和线条边缘
    out = ImageEnhance.Contrast(out).enhance(1.06)
    out = out.filter(ImageFilter.UnsharpMask(radius=1.25, percent=130, threshold=3))

    if orig_mode == 'RGBA':
        alpha = img.split()[-1]
        if alpha.size != out.size:
            alpha = alpha.resize(out.size, Image.Resampling.LANCZOS)
        out = out.convert('RGBA')
        out.putalpha(alpha)
    return out


def enhance_image_file(img_path: Path, backup_path: Path = None) -> bool:
    """原地增强单张图片；若提供 backup_path 且尚无备份，则先备份原图。"""
    if not img_path.is_file() or img_path.suffix.lower() not in IMAGE_EXTS:
        return False
    if backup_path is not None and not backup_path.exists():
        backup_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(img_path, backup_path)

    src = backup_path if (backup_path is not None and backup_path.is_file()) else img_path
    with Image.open(src) as im:
        enhanced = enhance_pil_image(im, upscale_small=True)
        ext = img_path.suffix.lower()
        if ext in ('.jpg', '.jpeg'):
            enhanced.convert('RGB').save(img_path, format='JPEG', quality=92, optimize=True)
        elif ext == '.png':
            enhanced.save(img_path, format='PNG', compress_level=3)
        else:
            enhanced.save(img_path)
    return True


def enhance_job_assets(job_out_dir: Path) -> Tuple[int, int]:
    """批量优化任务目录下 assets/ 中的全部插图（自动备份原图到 assets_orig/）。"""
    assets_dir = job_out_dir / 'assets'
    backup_root = job_out_dir / 'assets_orig'
    if not assets_dir.is_dir():
        return 0, 0

    files = [p for p in assets_dir.rglob('*') if p.is_file() and p.suffix.lower() in IMAGE_EXTS]
    ok_cnt = 0
    for p in files:
        rel = p.relative_to(assets_dir)
        bkp = backup_root / rel
        try:
            if enhance_image_file(p, backup_path=bkp):
                ok_cnt += 1
        except Exception:
            pass
    return ok_cnt, len(files)


def revert_job_assets(job_out_dir: Path) -> int:
    """将 assets_orig/ 中的备份原图一键恢复到 assets/。"""
    assets_dir = job_out_dir / 'assets'
    backup_root = job_out_dir / 'assets_orig'
    if not backup_root.is_dir():
        return 0
    restored = 0
    for bkp in backup_root.rglob('*'):
        if not bkp.is_file():
            continue
        rel = bkp.relative_to(backup_root)
        dst = assets_dir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(bkp, dst)
        restored += 1
    return restored
