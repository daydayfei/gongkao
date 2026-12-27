"""
阶段 2：字幕时间轴精准抓帧 + 左右分屏自动检测图表裁剪与纯白化。

核心提速点（相比盲抽帧）：
1. 解析 transcript_segs.json，自动定位 111-130 每道题及 4 篇材料的讲解起始秒数；
2. 仅在每道题开始前 4s ~ 后 6s 窗口内精准挑选“红笔最少、画面最稳”的干净帧，几乎消除漏抓滚动题；
3. 利用粉笔 iPad 固定左右分屏布局（左栏材料 x≈15..705，右栏题目 x≈725..1420），
   通过水平留白投影 + 边框检测，自动把左栏的统计表/柱状图/折线图裁剪并纯白化到 auto_crops/，
   并输出 manifest.json 供快速验收或一键重命名入库。

用法:
  python scripts/fenbi_pipeline/stage2_smart_frames.py --work-dir work_fenbi --seasons 21 19
"""
import argparse
import json
import os
import re
from concurrent.futures import ProcessPoolExecutor, as_completed
import cv2
import numpy as np

from whiten import count_red_pen_pixels, imwrite_unicode, save_whitened_png


CN_NUM_MAP = {
    '一': 1, '二': 2, '三': 3, '四': 4, '五': 5,
    '六': 6, '七': 7, '八': 8, '九': 9, '十': 10,
}


def detect_question_anchors(segs: list) -> dict:
    """
    从带时间戳的语音片段中定位 111..130 题及 1..4 篇材料的起始时间（秒）。
    返回: {'Q111': 12.4, ..., 'P1': 5.0, ...}
    """
    anchors = {}
    pat_q_exact = re.compile(r'(?:第\s*)?(11[1-9]|12[0-9]|130)\s*(?:题|道)?')
    pat_q_short = re.compile(r'(?:看|第|做)\s*(1[1-9]|2[0-9]|30)\s*题')
    pat_passage = re.compile(r'第([一二三四1234])篇')

    for sg in segs:
        txt = str(sg.get('text') or '')
        t = float(sg.get('start') or 0.0)

        for m in pat_passage.finditer(txt):
            k = m.group(1)
            p_num = CN_NUM_MAP.get(k, int(k) if k.isdigit() else 0)
            if 1 <= p_num <= 4:
                key = f'P{p_num}'
                anchors.setdefault(key, t)

        for m in pat_q_exact.finditer(txt):
            q_num = int(m.group(1))
            key = f'Q{q_num}'
            if key not in anchors:
                anchors[key] = t

        for m in pat_q_short.finditer(txt):
            q_num = 100 + int(m.group(1))
            if 111 <= q_num <= 130:
                key = f'Q{q_num}'
                if key not in anchors:
                    anchors[key] = t

    return anchors


def _frame_hash(bgr: np.ndarray) -> np.ndarray:
    small = cv2.resize(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY), (48, 36))
    return (small > np.mean(small)).astype(np.uint8)


def _is_distinct(h1: np.ndarray, h2: np.ndarray, thresh: float = 0.055) -> bool:
    return float(np.mean(h1 != h2)) > thresh


def auto_crop_left_charts(bgr: np.ndarray, out_dir: str, prefix: str) -> list:
    """
    自动检测粉笔 iPad 左栏（材料区）中的统计表 / 柱状图 / 折线图区块并裁剪漂白。
    原理：统计图表具有明显大于正文行距的连续非纯白垂直区块（高度 >= 165px），且包含大面积线条/表格框/灰柱。
    """
    h, w = bgr.shape[:2]
    # 粉笔 iPad 典型内容区：去掉顶部状态栏（~95px）与底部工具栏（~30px）
    y_top, y_bot = int(h * 0.095), int(h * 0.97)
    x_l, x_r = int(w * 0.01), int(w * 0.492)
    left_pane = bgr[y_top:y_bot, x_l:x_r]

    gray = cv2.cvtColor(left_pane, cv2.COLOR_BGR2GRAY)
    bg_val = float(np.percentile(gray, 92))
    ink = (gray < (bg_val - 18)).astype(np.uint8)

    # 逐行统计油墨密度，按空白横带切分垂直候选块
    row_sum = ink.sum(axis=1)
    is_content = row_sum > max(8, int(left_pane.shape[1] * 0.012))

    # 合并间隔 <= 24px 的相邻行（图表内标题、图例与坐标轴之间常有小留白）
    blocks = []
    in_blk = False
    start = 0
    gap = 0
    for y, flag in enumerate(is_content):
        if flag:
            if not in_blk:
                start = y
                in_blk = True
            gap = 0
        else:
            if in_blk:
                gap += 1
                if gap > 26:
                    blocks.append((start, y - gap))
                    in_blk = False
    if in_blk:
        blocks.append((start, len(is_content) - 1))

    saved = []
    idx = 0
    for b0, b1 in blocks:
        bh = b1 - b0
        if bh < 165:
            continue
        roi = left_pane[max(0, b0 - 10):min(left_pane.shape[0], b1 + 12), :]
        # 过滤纯文字段落：图表通常具备较长水平线（坐标轴/表格横线）或较大连通色块（柱子/饼图）
        roi_gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
        edges = cv2.Canny(roi_gray, 50, 150)
        lines = cv2.HoughLinesP(edges, 1, np.pi / 180, threshold=80, minLineLength=90, maxLineGap=10)
        line_cnt = 0 if lines is None else len(lines)
        if line_cnt < 3:
            continue

        # 水平紧致裁边
        roi_ink = (roi_gray < (bg_val - 16)).astype(np.uint8)
        col_has = np.where(roi_ink.sum(axis=0) > 2)[0]
        if len(col_has) < 100:
            continue
        cx0 = max(0, int(col_has[0]) - 10)
        cx1 = min(roi.shape[1], int(col_has[-1]) + 10)
        crop = roi[:, cx0:cx1]

        idx += 1
        out_path = os.path.join(out_dir, f'{prefix}_chart{idx}.png')
        info = save_whitened_png(crop, out_path)
        info['bbox_full'] = [x_l + cx0, y_top + max(0, b0 - 10), x_l + cx1, y_top + min(left_pane.shape[0], b1 + 12)]
        saved.append(info)
    return saved


def process_one_season(season: int, work_dir: str) -> dict:
    s_dir = os.path.join(work_dir, f's{season}')
    video_path = os.path.join(s_dir, 'video_hd.mp4')
    segs_path = os.path.join(s_dir, 'transcript_segs.json')
    frames_dir = os.path.join(s_dir, 'smart_frames')
    crops_dir = os.path.join(s_dir, 'auto_crops')
    os.makedirs(frames_dir, exist_ok=True)
    os.makedirs(crops_dir, exist_ok=True)

    segs = json.load(open(segs_path, encoding='utf-8')) if os.path.exists(segs_path) else []
    anchors = detect_question_anchors(segs)

    cap = cv2.VideoCapture(video_path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    duration = total_frames / fps if fps > 0 else 0.0

    # 构建需要采样的目标秒数集合：
    # 1) 每个字幕锚点前后 [-3, -1, +1, +3] 秒（确保拿到未动笔干净帧）
    # 2) 每 12 秒一次兜底扫描（覆盖无语音停顿或快速翻页）
    target_secs = set()
    for t in anchors.values():
        for dt in (-3.0, -1.0, 1.0, 3.0):
            ts = max(1.0, min(duration - 1.0, t + dt))
            target_secs.add(round(ts, 1))
    s_cur = 2.0
    while s_cur < duration - 1.0:
        target_secs.add(round(s_cur, 1))
        s_cur += 12.0

    sorted_targets = sorted(target_secs)
    sampled = []  # (sec, red_px, hash, bgr)

    # 顺序前向 grab()，绝不随机 seek，杜绝花屏
    cur_f = 0
    for ts in sorted_targets:
        tgt_f = int(ts * fps)
        while cur_f < tgt_f:
            if not cap.grab():
                break
            cur_f += 1
        ok, frame = cap.retrieve()
        if not ok or frame is None:
            continue
        red_px = count_red_pen_pixels(frame)
        # 优先只留低红笔帧（< 1800px，即几乎无涂写）
        if red_px > 2500:
            continue
        fh = _frame_hash(frame)
        # 若与上一保留帧画面几乎一致，只留红笔更少的那一张
        if sampled and not _is_distinct(sampled[-1][2], fh):
            if red_px < sampled[-1][1]:
                sampled[-1] = (ts, red_px, fh, frame)
        else:
            sampled.append((ts, red_px, fh, frame))
    cap.release()

    saved_frames = []
    auto_crops = []
    seen_left_hashes = []

    for i, (ts, red_px, fh, frame) in enumerate(sampled, 1):
        fname = f's{season}_sf{i:02d}_t{int(ts):04d}_r{red_px}.png'
        fpath = os.path.join(frames_dir, fname)
        imwrite_unicode(fpath, frame)
        saved_frames.append({'file': fname, 'sec': ts, 'red_px': red_px})

        # 对左半屏去重后自动切图表
        h, w = frame.shape[:2]
        lh = _frame_hash(frame[int(h * 0.1):int(h * 0.95), 0:int(w * 0.49)])
        if all(_is_distinct(lh, prev, thresh=0.065) for prev in seen_left_hashes):
            seen_left_hashes.append(lh)
            crops = auto_crop_left_charts(frame, crops_dir, f's{season}_p{len(seen_left_hashes)}')
            auto_crops.extend(crops)

    manifest = {
        'season': season,
        'duration_sec': round(duration, 1),
        'anchors': anchors,
        'frames_count': len(saved_frames),
        'frames': saved_frames,
        'auto_crops_count': len(auto_crops),
        'auto_crops': auto_crops,
    }
    with open(os.path.join(s_dir, 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    return manifest


def main():
    ap = argparse.ArgumentParser(description='阶段 2：字幕时间轴精准抓帧 + 自动图表裁剪纯白化')
    ap.add_argument('--work-dir', required=True, help='阶段 1 输出的工作目录')
    ap.add_argument('--seasons', nargs='+', type=int, required=True, help='季数列表，如 21 19 18')
    ap.add_argument('--workers', type=int, default=4, help='多进程核数（默认 4）')
    args = ap.parse_args()

    with ProcessPoolExecutor(max_workers=max(1, args.workers)) as ex:
        futs = {ex.submit(process_one_season, s, args.work_dir): s for s in args.seasons}
        for fut in as_completed(futs):
            s = futs[fut]
            try:
                m = fut.result()
                print(f'[FRAMES] s{s}: 锚点={len(m["anchors"])} | 精选无红笔帧={m["frames_count"]} | 自动纯白图表={m["auto_crops_count"]}')
            except Exception as e:
                print(f'[FRAMES ERROR] s{s}: {e}')


if __name__ == '__main__':
    main()
