"""
阶段 3：统一 Schema 校验 + 纯白图片亮度审计 + 幂等注册 catalog.json / filter_index.json / radar_db.json。

用法:
  1) 仅校验指定季数（不改索引）:
     python scripts/fenbi_pipeline/stage3_build_register.py --seasons 21 19 --verify-only
  2) 校验并一键入库 + 回填广场时间轴文稿:
     python scripts/fenbi_pipeline/stage3_build_register.py --seasons 21 19 --work-dir work_fenbi
"""
import argparse
import json
import os
import re
import time
import cv2
import numpy as np

from whiten import imread_unicode

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))


def validate_paper_json(season: int, year: int = 2027) -> tuple:
    pid = f'fenbi_{year}_mock{season}_da'
    rel = f'data/xingce/{pid}.json'
    abs_p = os.path.join(REPO_ROOT, rel)
    errors = []
    if not os.path.exists(abs_p):
        return None, [f'MISSING JSON: {rel}'], []

    obj = json.load(open(abs_p, encoding='utf-8'))
    if obj.get('id') != pid:
        errors.append(f'{pid}: id mismatch -> {obj.get("id")}')
    if obj.get('dataFile') != rel:
        errors.append(f'{pid}: dataFile mismatch -> {obj.get("dataFile")}')

    qs = obj.get('questions') or []
    if len(qs) != 20:
        errors.append(f'{pid}: expected 20 questions, got {len(qs)}')

    sns = [q.get('serialNumber') for q in qs]
    if sns != list(range(111, 131)):
        errors.append(f'{pid}: serialNumbers mismatch')

    seen_imgs = set()
    for q in qs:
        sn = q.get('serialNumber')
        if q.get('answer') not in ('A', 'B', 'C', 'D'):
            errors.append(f'{pid} Q{sn}: invalid answer {q.get("answer")}')
        opts = q.get('options') or []
        if len(opts) != 4:
            errors.append(f'{pid} Q{sn}: options len {len(opts)}')
        ana = str(q.get('analysis') or '')
        if '💡' not in ana or '📖' not in ana:
            errors.append(f'{pid} Q{sn}: missing dual-layer analysis markers (💡 / 📖)')
        # KaTeX $ 配对检查
        if ana.count('$') % 2 != 0:
            errors.append(f'{pid} Q{sn}: unbalanced KaTeX $ delimiter')
        mat = q.get('material') or {}
        if not mat.get('passageId'):
            errors.append(f'{pid} Q{sn}: missing material.passageId')

        for img_rel in (mat.get('images') or []) + (q.get('stemImages') or []) + (q.get('analysisImages') or []):
            seen_imgs.add(img_rel)
        for opt in opts:
            if opt.get('image'):
                seen_imgs.add(opt['image'])

    for img_rel in sorted(seen_imgs):
        img_abs = os.path.join(REPO_ROOT, img_rel.replace('/', os.sep))
        if not os.path.exists(img_abs):
            errors.append(f'{pid}: MISSING IMAGE {img_rel}')
            continue
        bgr = imread_unicode(img_abs)
        if bgr is None:
            errors.append(f'{pid}: CORRUPT IMAGE {img_rel}')
            continue
        p95 = float(np.percentile(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY), 95))
        if p95 < 245.0:
            errors.append(f'{pid}: DIM IMAGE {img_rel} (bg_p95={p95:.1f} < 245)')

    return obj, errors, sorted(seen_imgs)


def register_papers(validated_list: list, work_dir: str = '', year: int = 2027):
    # 1. data/catalog.json
    cat_path = os.path.join(REPO_ROOT, 'data', 'catalog.json')
    cat = json.load(open(cat_path, encoding='utf-8'))
    for season, obj, imgs in validated_list:
        pid = obj['id']
        rel = obj['dataFile']
        meta = {
            'id': pid,
            'name': obj['name'],
            'domain': 'xingce',
            'module': '资料分析',
            'paperType': 'mock',
            'examKind': '模拟',
            'teacherId': None,
            'region': '国考',
            'year': year,
            'paperLevel': obj.get('paperLevel') or f'第{season}季模考',
            'total': len(obj['questions']),
            'dataFile': rel,
        }
        idx = next((i for i, p in enumerate(cat) if p.get('id') == pid), -1)
        if idx >= 0:
            cat[idx] = meta
        else:
            cat.append(meta)
    with open(cat_path, 'w', encoding='utf-8') as f:
        json.dump(cat, f, ensure_ascii=False, indent=2)
    print(f'[CATALOG] 已更新 catalog.json (总计 {len(cat)} 套卷)')

    # 2. data/xingce/filter_index.json
    fi_path = os.path.join(REPO_ROOT, 'data', 'xingce', 'filter_index.json')
    fi = json.load(open(fi_path, encoding='utf-8'))

    def intern(arr, val):
        if val in arr:
            return arr.index(val)
        arr.append(val)
        return len(arr) - 1

    m_idx = intern(fi['mods'], '资料分析')
    reg_idx = intern(fi['regions'], '国考')
    t_idx = intern(fi['teachers'], '')

    added = 0
    for season, obj, imgs in validated_list:
        p_idx = intern(fi['papers'], obj['id'])
        f_idx = intern(fi['files'], obj['dataFile'])
        fi['rows'] = [r for r in fi['rows'] if r[1] != p_idx]
        for q in obj['questions']:
            sub_idx = intern(fi['subs'], q.get('subModule') or '综合分析')
            mat_idx = intern(fi['mats'], q['material']['passageId'])
            tag_idxs = [intern(fi['tags'], tg) for tg in (q.get('tags') or [])]
            fi['rows'].append([
                q['id'], p_idx, q['serialNumber'], f_idx, m_idx, sub_idx,
                year, reg_idx, 1, t_idx, '', 5, mat_idx, tag_idxs,
            ])
            added += 1

    with open(fi_path, 'w', encoding='utf-8') as f:
        json.dump(fi, f, ensure_ascii=False, separators=(',', ':'))
    print(f'[INDEX] 已更新 filter_index.json (+{added} 题, 总计 {len(fi["rows"])} 题)')

    # 3. companion/data/radar_db.json (可选回填 GPU 时间轴逐字稿)
    db_path = os.path.join(REPO_ROOT, 'companion', 'data', 'radar_db.json')
    if not work_dir or not os.path.exists(db_path):
        return

    db = json.load(open(db_path, encoding='utf-8'))
    now_ms = int(time.time() * 1000)
    backfilled = 0
    pat_bv = re.compile(r'(BV[0-9A-Za-z]{8,14})', re.I)

    for season, obj, imgs in validated_list:
        s_dir = os.path.join(work_dir, f's{season}')
        tr_path = os.path.join(s_dir, 'transcript_timed.txt')
        segs_path = os.path.join(s_dir, 'transcript_segs.json')
        if not (os.path.exists(tr_path) and os.path.exists(segs_path)):
            continue
        # 从任意题解析中提取 BVID
        bvid = ''
        for q in obj['questions']:
            m = pat_bv.search(str(q.get('analysis') or ''))
            if m:
                bvid = m.group(1)
                break
        if not bvid:
            continue

        tr_txt = open(tr_path, encoding='utf-8').read()
        segs = json.load(open(segs_path, encoding='utf-8'))
        timed_paras = []
        for i in range(0, len(segs), 4):
            chunk = segs[i:i + 4]
            timed_paras.append([
                {'s': round(float(sg['start']), 2), 'e': round(float(sg['end']), 2), 't': sg['text']}
                for sg in chunk
            ])

        tags = []
        for q in obj['questions']:
            for tg in (q.get('tags') or []):
                if tg not in tags:
                    tags.append(tg)
        top_tags = '、'.join(tags[:6])

        for it in db.get('radar', {}).get('items', []):
            if bvid in str(it.get('url') or ''):
                it['transcript'] = tr_txt
                it['timedParas'] = timed_paras
                it['hasFullTranscript'] = True
                it['summary'] = [
                    f'{year}年国考粉笔模考第{season}季资料分析20题完整速刷复盘，已全量抽取4篇材料、{len(imgs)}张高清纯白图表及20道标准题。',
                    f'高频速算技巧涉及：{top_tags}等。',
                    f'已入库至《{obj["name"]}》，刷题时可直接点开「视频解析」弹窗精准跳至本题秒数。',
                ]
                it['takeaways'] = f'第{season}季重点复盘：{top_tags}；结合每题视频时间戳反复练切入点。'
                it['updatedAt'] = now_ms
                backfilled += 1
                break

    if backfilled:
        db['updatedAt'] = now_ms
        db['radar']['updatedAt'] = now_ms
        with open(db_path, 'w', encoding='utf-8') as f:
            json.dump(db, f, ensure_ascii=False, indent=2)
        print(f'[RADAR] 已回填 {backfilled} 期 GPU 时间轴逐字稿至 radar_db.json')


def main():
    ap = argparse.ArgumentParser(description='阶段 3：统一 Schema 校验、图片亮度审计与批量入库')
    ap.add_argument('--seasons', nargs='+', type=int, required=True, help='季数列表，如 21 19 18')
    ap.add_argument('--year', type=int, default=2027, help='目标年份（默认 2027）')
    ap.add_argument('--work-dir', default='', help='阶段 1 工作目录（用于回填广场逐字稿）')
    ap.add_argument('--verify-only', action='store_true', help='仅校验不写入索引')
    args = ap.parse_args()

    validated = []
    all_errors = []
    for s in args.seasons:
        obj, errs, imgs = validate_paper_json(s, args.year)
        if errs:
            all_errors.extend(errs)
        else:
            validated.append((s, obj, imgs))
            print(f'[OK] s{s}: {obj["name"]} | 20 题 | {len(imgs)} 张纯白图表')

    if all_errors:
        print('\n校验发现以下问题（已中止入库）：')
        for e in all_errors:
            print('  -', e)
        raise SystemExit(1)

    if not args.verify_only:
        register_papers(validated, work_dir=args.work_dir, year=args.year)


if __name__ == '__main__':
    main()
