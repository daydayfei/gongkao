"""
阶段 1：批量下载 B站 1080P H.264 视频 + 音频，并调用本地 GPU SenseVoiceSmall 批量转写时间轴逐字稿。

用法:
  1) 指定若干季数与 BVID:
     python scripts/fenbi_pipeline/stage1_fetch_asr.py --targets 21:BV1xxx 19:BV1yyy --out-dir work_fenbi
  2) 从 companion/data/radar_db.json 自动发现「拥抱昔日温度」尚未入库的新季数（默认取最近 5 期）:
     python scripts/fenbi_pipeline/stage1_fetch_asr.py --auto-discover 5 --out-dir work_fenbi
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
DEFAULT_RADAR_DB = os.path.join(REPO_ROOT, 'companion', 'data', 'radar_db.json')
DEFAULT_CATALOG = os.path.join(REPO_ROOT, 'data', 'catalog.json')


def format_ts(sec: float) -> str:
    sec = max(0, int(round(sec)))
    m, s = divmod(sec, 60)
    return f'{m:02d}:{s:02d}'


def discover_missing_seasons(limit: int = 5, year: int = 2027) -> list:
    """从 radar_db.json 自动找出尚未在 catalog.json 注册的粉笔模考季数。"""
    if not os.path.exists(DEFAULT_RADAR_DB):
        raise FileNotFoundError(f'未找到广场数据库: {DEFAULT_RADAR_DB}')
    db = json.load(open(DEFAULT_RADAR_DB, encoding='utf-8'))
    cat = json.load(open(DEFAULT_CATALOG, encoding='utf-8')) if os.path.exists(DEFAULT_CATALOG) else []
    existing_ids = {p.get('id', '') for p in cat}

    short_yr = str(year)[-2:]
    pat_title = re.compile(rf'(?:20)?{short_yr}年?.*?粉笔.*?第\s*(\d+)\s*季', re.I)
    pat_bv = re.compile(r'(BV[0-9A-Za-z]{8,14})', re.I)

    found = []
    seen_seasons = set()
    for it in db.get('radar', {}).get('items', []):
        title = str(it.get('title') or '')
        url = str(it.get('url') or '')
        tm = pat_title.search(title)
        bm = pat_bv.search(url)
        if not tm or not bm:
            continue
        season = int(tm.group(1))
        pid = f'fenbi_{year}_mock{season}_da'
        if pid in existing_ids or season in seen_seasons:
            continue
        seen_seasons.add(season)
        found.append((season, bm.group(1), title))

    found.sort(key=lambda x: -x[0])
    return found[:limit]


def download_one(season: int, bvid: str, out_dir: str, cookies_browser: str = ''):
    s_dir = os.path.join(out_dir, f's{season}')
    os.makedirs(s_dir, exist_ok=True)
    video_path = os.path.join(s_dir, 'video_hd.mp4')
    audio_path = os.path.join(s_dir, 'audio.m4a')
    url = f'https://www.bilibili.com/video/{bvid}'

    base_cmd = ['yt-dlp', '--no-playlist', '--retries', '3']
    if cookies_browser:
        base_cmd += ['--cookies-from-browser', cookies_browser]

    # 优先下载 H.264 (avc1) 1080P/1440x1080，避免 AV1 长 GOP 随机寻帧花屏
    if not os.path.exists(video_path) or os.path.getsize(video_path) < 1024 * 500:
        cmd_v = base_cmd + [
            '-f', 'bestvideo[ext=mp4][vcodec^=avc1][height<=1080]/bestvideo[ext=mp4][height<=1080]/best[ext=mp4]',
            '-o', video_path,
            url,
        ]
        subprocess.run(cmd_v, check=True)

    if not os.path.exists(audio_path) or os.path.getsize(audio_path) < 1024 * 100:
        cmd_a = base_cmd + [
            '-f', 'bestaudio[ext=m4a]/bestaudio',
            '-o', audio_path,
            url,
        ]
        subprocess.run(cmd_a, check=True)

    # 写出元信息
    meta_path = os.path.join(s_dir, 'meta.json')
    with open(meta_path, 'w', encoding='utf-8') as f:
        json.dump({'season': season, 'bvid': bvid, 'url': url}, f, ensure_ascii=False, indent=2)
    return season, bvid, s_dir


def run_gpu_asr_batch(season_dirs: list):
    """复用项目 companion 中的 GPU SenseVoiceSmall 引擎依次高速转写（单实例加载模型，零重复冷启动）。"""
    sys.path.insert(0, os.path.join(REPO_ROOT, 'companion'))
    import asr_engine  # noqa: E402

    t0 = time.time()
    for season, bvid, s_dir in season_dirs:
        tr_txt_path = os.path.join(s_dir, 'transcript_timed.txt')
        tr_segs_path = os.path.join(s_dir, 'transcript_segs.json')
        if os.path.exists(tr_txt_path) and os.path.exists(tr_segs_path):
            print(f'[ASR] s{season} 已存在逐字稿，跳过')
            continue
        audio_path = os.path.join(s_dir, 'audio.m4a')
        print(f'[ASR] 正在 GPU 转写 s{season} ({bvid})...')
        t1 = time.time()
        res = asr_engine.transcribe_audio(audio_path)
        segs = res.get('segments') or []
        lines = [f'[{format_ts(sg["start"])}] {sg["text"]}' for sg in segs if sg.get('text')]
        with open(tr_txt_path, 'w', encoding='utf-8') as f:
            f.write('\n'.join(lines))
        with open(tr_segs_path, 'w', encoding='utf-8') as f:
            json.dump(segs, f, ensure_ascii=False, indent=2)
        print(f'[ASR] s{season} 完成 ({len(segs)} 句, {sum(len(x) for x in lines)} 字, {time.time() - t1:.1f}s)')
    print(f'[ASR] 全部完成，总耗时 {time.time() - t0:.1f}s')


def main():
    ap = argparse.ArgumentParser(description='阶段 1：批量下载 B 站视频并执行本地 GPU 转写')
    ap.add_argument('--targets', nargs='*', help='格式: 季数:BVID，例如 21:BV1xxx 19:BV1yyy')
    ap.add_argument('--auto-discover', type=int, default=0, help='从 radar_db.json 自动发现 N 期未入库新季数')
    ap.add_argument('--year', type=int, default=2027, help='目标年份（默认 2027）')
    ap.add_argument('--out-dir', required=True, help='输出工作目录')
    ap.add_argument('--workers', type=int, default=3, help='并行下载线程数（默认 3）')
    ap.add_argument('--cookies-browser', default='', help='可选：yt-dlp cookies 浏览器名（如 edge/chrome）')
    ap.add_argument('--skip-asr', action='store_true', help='仅下载，不跑 ASR')
    args = ap.parse_args()

    targets = []
    if args.targets:
        for t in args.targets:
            s_str, bvid = t.split(':', 1)
            targets.append((int(s_str), bvid.strip()))
    elif args.auto_discover > 0:
        discovered = discover_missing_seasons(args.auto_discover, args.year)
        print(f'自动发现 {len(discovered)} 期未入库模考：')
        for s, bv, title in discovered:
            print(f'  s{s}: {bv} | {title}')
            targets.append((s, bv))
    else:
        ap.error('请提供 --targets 或 --auto-discover')

    os.makedirs(args.out_dir, exist_ok=True)
    completed = []
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
        futs = {ex.submit(download_one, s, bv, args.out_dir, args.cookies_browser): (s, bv) for s, bv in targets}
        for fut in as_completed(futs):
            s, bv = futs[fut]
            try:
                res = fut.result()
                completed.append(res)
                print(f'[DL] s{s} ({bv}) 就绪')
            except Exception as e:
                print(f'[DL ERROR] s{s} ({bv}): {e}')

    completed.sort(key=lambda x: -x[0])
    if not args.skip_asr and completed:
        run_gpu_asr_batch(completed)


if __name__ == '__main__':
    main()
