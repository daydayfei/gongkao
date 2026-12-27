"""
PDF OCR 工作台后处理模块：
1. 清洗常见扫描教材页眉、页码与分页注释
2. 自动合并跨页断开的 HTML <table>（含多级 rowspan 自动修正 & 跨页截断单元格续接）
3. 自动合并跨页断开的 Markdown 表格（空首列续行）
4. 生成可直接在浏览器阅读 / Ctrl+P 另存为高清矢量 PDF 的独立 HTML 文件
"""
import html
import re
from bs4 import BeautifulSoup
import markdown_it

MODULE_HEADER_EXACT = {
    '业务能力', '警务技能', '公安基础知识', '职业素养', '法律基础知识',
    '法律基础', '基础知识', '专业知识',
}

ODD_HEADER_LINES = {
    '公安院校人民警察',
    '录用考试公安专业',
    '科目考点精讲精练',
    '公安院校人民警察录用考试公安专业科目考点精讲精练',
}

HEADER_PATTERNS = [
    re.compile(r'^<!--\s*page\s+\d+(?:\s+of\s+\d+)?\s*-->$'),
    re.compile(r'^-\d{1,4}-$'),
    re.compile(r'^第\s*\d+\s*页(?:\s*共\s*\d+\s*页)?$'),
    re.compile(r'^#{1,3}\s*公安院校人民警察.*科目考点精讲精练\s*$'),
    re.compile(r'^<div[^>]*>\s*<img[^>]+img_in_(?:header|footer)_image[^>]*>\s*</div>$', re.IGNORECASE),
    re.compile(r'^<img[^>]+img_in_(?:header|footer)_image[^>]*>$', re.IGNORECASE),
    re.compile(r'^!\[[^\]]*\]\([^)]*img_in_(?:header|footer)_image[^)]*\)$', re.IGNORECASE),
]


def strip_page_top_headers(page_md: str, extra_headers: set = None) -> str:
    """仅清理每页最顶部（前 4 行内）的奇偶页页眉及整页中的页眉/页脚装饰图，绝不误删正文里的“业务能力”等词。"""
    if not page_md:
        return page_md
    # 1. 移除任意位置的页眉/页脚装饰图标签（保留正文 img_in_image_box / img_in_chart_box）
    cleaned = re.sub(
        r'<div[^>]*>\s*<img[^>]+img_in_(?:header|footer)_image[^>]*/?>\s*</div>\s*',
        '',
        page_md,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(r'<img[^>]+img_in_(?:header|footer)_image[^>]*/?>\s*', '', cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r'!\[[^\]]*\]\([^)]*img_in_(?:header|footer)_image[^)]*\)\s*', '', cleaned, flags=re.IGNORECASE)

    lines = cleaned.splitlines()
    out = []
    non_empty_seen = 0
    for ln in lines:
        s = ln.strip()
        if not s:
            out.append(ln)
            continue
        non_empty_seen += 1
        # 仅在每页最顶部前 4 个非空行中匹配奇偶页页眉（且不带 # 标题符号）
        if non_empty_seen <= 4 and not s.startswith('#'):
            if s in MODULE_HEADER_EXACT or s in ODD_HEADER_LINES:
                continue
            if extra_headers and s in extra_headers:
                continue
        # 独立页码行（如 -091- 或 第 91 页）
        if is_noise_line(ln):
            continue
        out.append(ln)
    return '\n'.join(out).strip()


# 版面分析中天然属于页眉/页脚区域的块标签（无论位置如何都清除）
HEADER_BLOCK_LABELS = {'header', 'footer', 'header_image', 'footer_image', 'number', 'aside_text'}

_IMG_BOX_COORD_RE = re.compile(r'img_in_image_box_(\d+)_(\d+)_(\d+)_(\d+)', re.IGNORECASE)


def _norm_hdr_text(s: str) -> str:
    return re.sub(r'[\s*#　]+', '', s or '')


def strip_headers_by_layout(
    page_md: str,
    layout_blocks: list = None,
    band_lines: list = None,
    page_size: list = None,
    top_ratio: float = 0.07,
    bottom_ratio: float = 0.06,
) -> tuple:
    """利用云端 JSON 的版面 bbox 按页面比例精准去除页眉/页脚（0 Token）。
    - 标签为 header/footer/页码等的块：无条件清除其文本与装饰图
    - 几何位置落在页面顶部 top_ratio / 底部 bottom_ratio 区域内的短文本行：清除
    - 位于上述区域内的插图（文件名内嵌 bbox 坐标）：清除
    返回 (清理后的 markdown, 清除的行/图数量)。
    """
    if not page_md:
        return page_md, 0
    items = list(layout_blocks or []) + list(band_lines or [])
    if not items:
        return page_md, 0

    height = 0.0
    if page_size and len(page_size) == 2:
        try:
            height = float(page_size[1])
        except (TypeError, ValueError):
            height = 0.0
    if height <= 0:
        ys = [float(b['bbox'][3]) for b in items if b.get('bbox') and len(b['bbox']) == 4]
        height = max(ys) if ys else 0.0
    if height <= 0:
        return page_md, 0

    top_lim = max(0.0, min(0.2, top_ratio)) * height
    bot_lim = (1 - max(0.0, min(0.2, bottom_ratio))) * height

    target_texts = set()
    strip_img_boxes = []
    for b in items:
        bbox = b.get('bbox') or []
        if len(bbox) != 4:
            continue
        y0, y1 = float(bbox[1]), float(bbox[3])
        label = str(b.get('label') or '').lower()
        in_band = (y1 <= top_lim) or (y0 >= bot_lim) or (label in HEADER_BLOCK_LABELS)
        if not in_band:
            continue
        txt = (b.get('text') or '').strip()
        if txt and len(txt) <= 80:
            for t in txt.splitlines():
                nt = _norm_hdr_text(t)
                if nt and len(nt) <= 60:
                    target_texts.add(nt)
        strip_img_boxes.append((float(bbox[0]), y0, float(bbox[2]), y1))

    if not target_texts and not strip_img_boxes:
        return page_md, 0

    def _img_in_strip_zone(m) -> bool:
        x0, y0, x1, y1 = (float(m.group(i)) for i in range(1, 5))
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        return any(bx0 <= cx <= bx2 and by0 <= cy <= by2 for bx0, by0, bx2, by2 in strip_img_boxes)

    removed = 0
    out_lines = []
    for ln in page_md.splitlines():
        s = ln.strip()
        if not s:
            out_lines.append(ln)
            continue
        # 1. 清除位于页眉/页脚区域内的插图（含 <div><img></div> 包裹与 Markdown 图片语法）
        if strip_img_boxes and ('img_in_image_box_' in s) and _IMG_BOX_COORD_RE.search(s):
            new_s = _IMG_BOX_COORD_RE.sub(lambda m: '__STRIP_IMG__' if _img_in_strip_zone(m) else m.group(0), s)
            if '__STRIP_IMG__' in new_s:
                if re.fullmatch(r'(?:<div[^>]*>\s*)?(?:<img[^>]*>|!\[[^\]]*\]\([^)]*\))(?:\s*</div>)?', s):
                    removed += 1
                    continue
        # 2. 清除页眉/页脚文本行（归一化后精确匹配，避免误删正文长句）
        if target_texts and len(s) <= 90 and not s.startswith(('<table', '|', '```')):
            nt = _norm_hdr_text(s)
            if nt and nt in target_texts:
                removed += 1
                continue
        out_lines.append(ln)
    return '\n'.join(out_lines).strip(), removed


def is_noise_line(line: str, extra_headers: set = None) -> bool:
    s = line.strip()
    if not s:
        return False
    if extra_headers and s in extra_headers:
        return True
    return any(p.match(s) for p in HEADER_PATTERNS)


def detect_repeated_page_headers(raw_lines: list) -> set:
    """自动探测奇偶页重复出现的短页眉行（在多页首行重复出现 >= 3 次的短文本）。"""
    page_marker_re = re.compile(r'^<!--\s*page\s+\d+(?:\s+of\s+\d+)?\s*-->$', re.IGNORECASE)
    first_line_counts = {}
    expect_first = False
    for line in raw_lines:
        s = line.strip()
        if not s:
            continue
        if page_marker_re.match(s):
            expect_first = True
            continue
        if expect_first:
            expect_first = False
            # 仅考察较短的纯文本行（排除表格、图片、题号、长正文）
            if (
                len(s) <= 32
                and not s.startswith(('<', '|', '!', '```', '[', '（', '('))
                and not re.match(r'^\d+[.、]', s)
                and '。' not in s
            ):
                first_line_counts[s] = first_line_counts.get(s, 0) + 1
    return {txt for txt, cnt in first_line_counts.items() if cnt >= 3}


def _is_pseudo_header_cells(texts: list) -> bool:
    """判断一组单元格文本是伪表头（正文内容行或全空行）还是真正的简短表头。"""
    if not texts:
        return False
    # 全空表头（如 |  |  |）
    if all(not t.strip() for t in texts):
        return True
    for txt in texts:
        t = txt.strip()
        if len(t) >= 16:
            return True
        if any(p in t for p in ('。', '；', '！', '？', '，', ',')):
            return True
        if re.search(r'[①②③④⑤⑥⑦⑧⑨⑩]|(?:^|\s)(?:（[1-9]）|\([1-9]\)|[1-9]\.|[1-9]、|[A-D][.、．])', t):
            return True
    return False


def _is_pseudo_header_row(tr) -> bool:
    """判断表格第一行 <th> 是否实际上是正文内容行而非表头。"""
    cells = tr.find_all(['th', 'td'], recursive=False)
    if not cells:
        return False
    th_cells = [c for c in cells if c.name == 'th']
    if not th_cells:
        return False
    if any(c.find('br') is not None for c in th_cells):
        return True
    return _is_pseudo_header_cells([c.get_text(' ', strip=True) for c in th_cells])


def polish_md_pipe_table(tbl_lines: list) -> str:
    """精修 Markdown 管道表格：
    - 若首行为空表头（| | |）或正文伪表头（如 | 政策法律宣传 | 宣传党的路线... |），
      自动转为无表头 HTML <table>（全 <td> 左对齐不加粗），同时对单元格内序号补 <br> 换行。
    - 若为真实短表头，保留 <th> 并对数据单元格补 <br> 换行。
    """
    data_lines = [ln for ln in tbl_lines if not is_md_sep_line(ln)]
    if not data_lines:
        return '\n'.join(tbl_lines)

    rows = [split_md_cells(ln) for ln in data_lines]
    first_row = rows[0]
    all_empty_first = all(not c.strip() for c in first_row)
    is_pseudo = _is_pseudo_header_cells(first_row)

    # 若既不是伪表头，也没有需要补 <br> 的长单元格，保持原 Markdown 管道表格简洁性
    needs_br = any(_add_br_in_cell_html(c) != c for r in rows for c in r)
    if not is_pseudo and not needs_br:
        return '\n'.join(tbl_lines)

    body_rows = rows[1:] if all_empty_first else rows
    if not body_rows:
        return '\n'.join(tbl_lines)

    tr_htmls = []
    for r_idx, cells in enumerate(body_rows):
        tag = 'th' if (r_idx == 0 and not is_pseudo) else 'td'
        tds = []
        for c in cells:
            cell_html = _add_br_in_cell_html(html.escape(c))
            # 保留单元格内原本的 **加粗**
            cell_html = re.sub(r'\*\*([^*]+)\*\*', r'<strong>\1</strong>', cell_html)
            tds.append(f'<{tag}>{cell_html}</{tag}>')
        tr_htmls.append('<tr>' + ''.join(tds) + '</tr>')
    raw_tbl = '<table><tbody>' + ''.join(tr_htmls) + '</tbody></table>'
    return polish_html_table(raw_tbl)


def _add_br_in_cell_html(inner_html: str) -> str:
    """在表格单元格内部，对并列序号条目和选择题选项自动插入 <br> 换行，并为「序号+短小标题：」自动加粗。"""
    if not inner_html or len(inner_html) < 6:
        return inner_html
    s = inner_html
    # 1. 句末标点（。；！？：）后紧跟二级序号时自动换行
    s = re.sub(
        r'([。；！？：:])\s*(?=(?:[①②③④⑤⑥⑦⑧⑨⑩]|（[1-9]\d?）|\([1-9]\d?\)|(?<![0-9.])[1-9]\d?[.、]))',
        r'\1<br>',
        s,
    )
    # 2. 汉字/右括号后跟圆圈序号（如 "内容②下一条"）也换行
    s = re.sub(r'([\u4e00-\u9fff）\)])\s*(?=[②③④⑤⑥⑦⑧⑨⑩])', r'\1<br>', s)
    # 3. 单元格内同一行挤在一起的 A. B. C. D. 选项换行
    if re.search(r'(?:^|[\s>])A[.、．]', s) and re.search(r'[\s\u4e00-\u9fff）\)]B[.、．]', s):
        s = re.sub(r'\s*(?=[BCD][.、．])', '<br>', s)
    # 4. 为行首或 <br> 后的「数字序号 + 短小标题 + 冒号」（如 "1. 严格宣传审批制度："）自动加 <strong>
    s = re.sub(
        r'(^|<br\s*/?>)\s*([1-9]\d?[.、]\s*|（[1-9]\d?）\s*)([\u4e00-\u9fffA-Za-z0-9“”《》]{2,18})([：:])',
        r'\1\2<strong>\3</strong>\4',
        s,
    )
    # 清理可能重复的 <br>
    s = re.sub(r'(?:<br\s*/?>\s*){2,}', '<br>', s, flags=re.IGNORECASE)
    s = re.sub(r'^(?:<br\s*/?>\s*)+', '', s, flags=re.IGNORECASE)
    return s


def _format_table_as_tbl(table) -> str:
    """将 BeautifulSoup <table> 规范化为干净、易读的多行 <table class="tbl"> HTML。"""
    # 估算列数：超过 3 列的复杂矩阵表加 tbl-wide，避免首列被强制锁定 130px
    max_cols = 0
    for tr in table.find_all('tr'):
        c_cnt = sum(int(c.get('colspan', 1) or 1) for c in tr.find_all(['td', 'th'], recursive=False))
        if c_cnt > max_cols:
            max_cols = c_cnt

    existing_cls = table.get('class') or []
    if isinstance(existing_cls, str):
        existing_cls = existing_cls.split()
    new_cls = list(existing_cls)
    if 'tbl' not in new_cls:
        new_cls.append('tbl')
    if max_cols >= 4 and 'tbl-wide' not in new_cls:
        new_cls.append('tbl-wide')
    table['class'] = new_cls
    # 清除 PaddleOCR 自带的 border=1 和内联居中 style（保留用户手动调列宽写的 table-layout:fixed）
    if 'border' in table.attrs:
        del table['border']
    st = (table.get('style') or '').strip()
    if st and 'table-layout' not in st.lower():
        del table['style']

    for cell in table.find_all(['td', 'th']):
        cst = (cell.get('style') or '').strip()
        if cst and ('word-wrap' in cst.lower() or cst.lower().startswith('text-align: center')):
            del cell['style']

    # 生成清爽的多行 HTML 结构，方便在三栏编辑器里阅读和微调
    lines = []
    tbl_attrs = ''.join(
        f' {k}="{" ".join(v) if isinstance(v, list) else html.escape(str(v), quote=True)}"'
        for k, v in table.attrs.items()
    )
    lines.append(f'<table{tbl_attrs}>')
    cg = table.find('colgroup', recursive=False)
    if cg:
        lines.append('  ' + str(cg))
    for tr in table.find_all('tr'):
        lines.append('  <tr>')
        for cell in tr.find_all(['td', 'th'], recursive=False):
            c_attrs = ''.join(
                f' {k}="{" ".join(v) if isinstance(v, list) else html.escape(str(v), quote=True)}"'
                for k, v in cell.attrs.items()
            )
            inner = cell.decode_contents().strip()
            if '<br' in inner.lower() and len(inner) > 40:
                pretty_inner = re.sub(r'<br\s*/?>\s*', '<br>\n      ', inner, flags=re.IGNORECASE)
                lines.append(f'    <{cell.name}{c_attrs}>\n      {pretty_inner}\n    </{cell.name}>')
            else:
                lines.append(f'    <{cell.name}{c_attrs}>{inner}</{cell.name}>')
        lines.append('  </tr>')
    lines.append('</table>')
    return '\n'.join(lines)


def polish_html_table(table_html: str) -> str:
    """精修单个 HTML 表格：将伪表头 <th> 降级为普通 <td>，单元格内自动补 <br> 和小标题加粗，并规范为 <table class="tbl">。"""
    soup = BeautifulSoup(table_html, 'html.parser')
    table = soup.find('table')
    if not table:
        return table_html

    # 1. 检测并修复伪表头
    first_tr = table.find('tr')
    if first_tr and _is_pseudo_header_row(first_tr):
        for th in first_tr.find_all('th', recursive=False):
            th.name = 'td'
        thead = table.find('thead', recursive=False)
        if thead and first_tr.parent == thead:
            tbody = table.find('tbody', recursive=False)
            if tbody:
                for tr in reversed(thead.find_all('tr', recursive=False)):
                    tbody.insert(0, tr)
                thead.decompose()
            else:
                thead.name = 'tbody'

    # 2. 单元格内并列条目自动补 <br> + 小标题加粗
    for cell in table.find_all(['td', 'th']):
        if cell.find(['table', 'img']):
            continue
        inner = cell.decode_contents()
        new_inner = _add_br_in_cell_html(inner)
        if new_inner != inner:
            cell.clear()
            frag = BeautifulSoup(new_inner, 'html.parser')
            for child in list(frag.contents):
                cell.append(child)

    return _format_table_as_tbl(table)


def _split_mcq_options_line(line: str) -> str:
    """将挤在同一行的选择题选项（A. ... B. ... C. ... D. ...）拆分为逐行展示。"""
    s = line.strip()
    if not s or s.startswith(('<', '|', '#', '!', '```')):
        return line
    # 至少同时包含 A 与 B（或 C 与 D）选项前缀
    has_ab = bool(re.search(r'(?:^|\s)A[.、．]', s) and re.search(r'(?:\s|[\u4e00-\u9fff。；，）\)])B[.、．]', s))
    has_cd = bool(re.search(r'(?:^|\s)C[.、．]', s) and re.search(r'(?:\s|[\u4e00-\u9fff。；，）\)])D[.、．]', s))
    if not (has_ab or has_cd):
        return line
    # 在选项 B/C/D（以及紧跟在题干后的 A）前插入 Markdown 硬换行（两个空格 + \n）
    out = re.sub(r'(?<=\S)\s+(?=[A-D][.、．])', '  \n', s)
    # 兜底：若选项前没有空格（如 "正确B.错误"），在中文/标点后紧跟 B./C./D. 时也拆行
    out = re.sub(r'([\u4e00-\u9fff。；，）\)])(?=[BCD][.、．])', r'\1  \n', out)
    return out


def _strip_overbold_line(line: str) -> str:
    """自动脱去超过 45 字的整段误加粗（保留短词/短句重点加粗和标题）。"""
    s = line.strip()
    if not s or s.startswith(('#', '|', '<table', '```')):
        return line
    m = re.match(r'^\*\*([^*]+)\*\*$', s)
    if m and len(m.group(1).strip()) >= 45:
        return m.group(1).strip()
    m2 = re.match(r'^<strong>([^<]+)</strong>$', s, flags=re.IGNORECASE)
    if m2 and len(m2.group(1).strip()) >= 45:
        return m2.group(1).strip()
    return line


def polish_text_line(line: str) -> str:
    """单行正文精修：清理零散行首空格 + 去超长整段误加粗 + 选择题选项分行。"""
    if not line or line.startswith(('```', '    ', '\t')):
        return line
    s = line.lstrip(' \u3000')
    if not s:
        return ''
    if s.startswith(('<table', '<div', '<img', '|', '![')):
        return s
    s = _strip_overbold_line(s)
    s = _split_mcq_options_line(s)
    return s


def polish_markdown_text(md_text: str) -> str:
    """对单页或整篇 Markdown 执行一键排版精修（0 Token）：
    - 修复 HTML 表格与 Markdown 管道表格的伪表头（<th> -> <td>）及空表头
    - 表格单元格内序号条目自动 <br> 换行
    - 选择题 A/B/C/D 选项自动分行
    - 去除超长整段误加粗
    - 清理零散行首空格（交由 CSS 统一首行缩进）
    """
    if not md_text:
        return md_text

    # 先按 HTML <style> / <table> 块与普通文本切分，避免破坏多行样式与多行表格
    parts = re.split(
        r'(<style\b[^>]*>[\s\S]*?</style>|<table\b[^>]*>[\s\S]*?</table>)',
        md_text,
        flags=re.IGNORECASE,
    )
    out_parts = []
    for part in parts:
        if not part:
            continue
        low = part.lstrip().lower()
        if low.startswith('<style'):
            out_parts.append(part)
        elif low.startswith('<table'):
            out_parts.append(polish_html_table(part))
        else:
            lines = part.splitlines()
            new_lines = []
            i = 0
            while i < len(lines):
                if is_md_table_line(lines[i]):
                    tbl = [lines[i]]
                    i += 1
                    while i < len(lines) and is_md_table_line(lines[i]):
                        tbl.append(lines[i])
                        i += 1
                    new_lines.append(polish_md_pipe_table(tbl))
                else:
                    new_lines.append(polish_text_line(lines[i]))
                    i += 1
            out_parts.append('\n'.join(new_lines))
    return ''.join(out_parts)


def is_md_table_line(line: str) -> bool:
    s = line.strip()
    return s.startswith('|') and s.endswith('|') and s.count('|') >= 2


def is_md_sep_line(line: str) -> bool:
    s = line.strip()
    return bool(re.match(r'^\|[\s:\-\|]+\|$', s))


def split_md_cells(line: str) -> list:
    s = line.strip().strip('|')
    return [c.strip() for c in s.split('|')]


def merge_html_tables(t1_html: str, t2_html: str) -> str:
    """将相邻两页断开的 HTML <table> 拼接为一张完整表格，并自动修正外层 rowspan。"""
    s1 = BeautifulSoup(t1_html, 'html.parser')
    s2 = BeautifulSoup(t2_html, 'html.parser')
    t1 = s1.find('table')
    t2 = s2.find('table')
    if not t1 or not t2:
        return t1_html + '\n\n' + t2_html

    rows1 = t1.find_all('tr')
    rows2 = t2.find_all('tr')
    if not rows1 or not rows2:
        return t1_html + '\n\n' + t2_html

    first_cells2 = rows2[0].find_all(['td', 'th'])
    if not first_cells2 or first_cells2[0].get_text(strip=True) != '':
        return t1_html + '\n\n' + t2_html

    leading_empty_cols = 0
    for c in first_cells2:
        if c.get_text(strip=True) == '':
            leading_empty_cols += int(c.get('colspan', 1))
        else:
            break

    last_cells1 = rows1[-1].find_all(['td', 'th'])
    if not last_cells1:
        return t1_html + '\n\n' + t2_html
    last_cell1 = last_cells1[-1]
    non_empty_first2 = [c for c in first_cells2 if c.get_text(strip=True) != '']

    grid = []
    for r_idx, tr in enumerate(rows1):
        while len(grid) <= r_idx:
            grid.append([])
        col = 0
        for cell in tr.find_all(['td', 'th']):
            while col < len(grid[r_idx]) and grid[r_idx][col] is not None:
                col += 1
            rs = int(cell.get('rowspan', 1))
            cs = int(cell.get('colspan', 1))
            for dr in range(rs):
                while len(grid) <= r_idx + dr:
                    grid.append([])
                for dc in range(cs):
                    while len(grid[r_idx + dr]) <= col + dc:
                        grid[r_idx + dr].append(None)
                    grid[r_idx + dr][col + dc] = cell
            col += cs

    last_grid_row = grid[len(rows1) - 1]
    lead_spans = [int(c.get('rowspan', 1)) for c in first_cells2[:leading_empty_cols]]
    col0_extra_rows = lead_spans[0] if lead_spans else 1

    merged_first_into_last = False
    if len(non_empty_first2) == 1 and leading_empty_cols >= len(last_grid_row) - 1:
        extra_txt = non_empty_first2[0].get_text(strip=True)
        prev_txt = last_cell1.get_text(strip=True)
        last_cell1.string = prev_txt + extra_txt
        merged_first_into_last = True

    extra_rows_for_col0 = (col0_extra_rows - 1) if merged_first_into_last else col0_extra_rows
    if extra_rows_for_col0 > 0 and last_grid_row and last_grid_row[0] is not None:
        anchor_col0 = last_grid_row[0]
        anchor_col0['rowspan'] = str(int(anchor_col0.get('rowspan', 1)) + extra_rows_for_col0)

    if not merged_first_into_last:
        for col_i in range(1, min(leading_empty_cols, len(last_grid_row))):
            anchor = last_grid_row[col_i]
            if anchor is not None:
                anchor['rowspan'] = str(int(anchor.get('rowspan', 1)) + 1)
        for c in first_cells2[:leading_empty_cols]:
            c.decompose()
        t1.append(rows2[0])
        for tr in rows2[1:]:
            t1.append(tr)
    else:
        for tr in rows2[1:]:
            t1.append(tr)

    return str(t1)


def merge_md_tables(lines1: list, lines2: list) -> list:
    """将相邻两页断开的 Markdown 表格拼接（若后表首行首列为空，则续接到前表最后一行）。"""
    data1 = [l for l in lines1 if not is_md_sep_line(l)]
    data2 = [l for l in lines2 if not is_md_sep_line(l)]
    if not data1 or not data2:
        return lines1 + [''] + lines2

    c_first2 = split_md_cells(data2[0])
    if c_first2 and c_first2[0] == '':
        c_last1 = split_md_cells(data1[-1])
        merged = []
        for a, b in zip(c_last1, c_first2):
            merged.append((a + (' ' if a and b else '') + b).strip())
        out = list(lines1)
        for idx in range(len(out) - 1, -1, -1):
            if not is_md_sep_line(out[idx]):
                out[idx] = '| ' + ' | '.join(merged) + ' |'
                break
        for l in data2[1:]:
            out.append(l)
        return out
    return lines1 + [''] + lines2


def clean_and_merge_markdown(raw_md: str, enable_merge: bool = True, keep_page_anchors: bool = False) -> str:
    if not enable_merge and not keep_page_anchors:
        return raw_md

    page_marker_re = re.compile(r'^<!--\s*page\s+(\d+)(?:\s+of\s+\d+)?\s*-->$', re.IGNORECASE)
    raw_lines = raw_md.splitlines()
    extra_headers = detect_repeated_page_headers(raw_lines) if enable_merge else set()
    blocks = []
    i = 0
    while i < len(raw_lines):
        line = raw_lines[i]
        s = line.strip()
        if not s:
            i += 1
            continue
        pm = page_marker_re.match(s)
        if pm:
            if keep_page_anchors:
                p_num = int(pm.group(1))
                blocks.append(('page_anchor', f'<div class="page-anchor" data-page="{p_num}"><span>第 {p_num} 页</span></div>'))
            i += 1
            continue
        if enable_merge and is_noise_line(line, extra_headers=extra_headers):
            i += 1
            continue
        if s.startswith('<small><span class="docvortex-page-footnote"'):
            blocks.append(('footnote', s))
            i += 1
            continue
        # 完整收集单行或多行 <style>...</style> 块，绝不拆散或转义
        if re.match(r'^<style\b', s, flags=re.IGNORECASE):
            style_lines = [line]
            i += 1
            if not re.search(r'</style\s*>', s, flags=re.IGNORECASE):
                while i < len(raw_lines):
                    style_lines.append(raw_lines[i])
                    if re.search(r'</style\s*>', raw_lines[i], flags=re.IGNORECASE):
                        i += 1
                        break
                    i += 1
            blocks.append(('raw_html', '\n'.join(style_lines)))
            continue
        # 完整收集单行或多行 <table>...</table> 块（支持嵌套与多行 <td>），绝不拆散
        if re.match(r'^<table\b', s, flags=re.IGNORECASE):
            tbl_lines = [line]
            depth = len(re.findall(r'<table\b', s, flags=re.IGNORECASE)) - len(re.findall(r'</table\s*>', s, flags=re.IGNORECASE))
            i += 1
            while depth > 0 and i < len(raw_lines):
                ln = raw_lines[i]
                tbl_lines.append(ln)
                depth += len(re.findall(r'<table\b', ln, flags=re.IGNORECASE)) - len(re.findall(r'</table\s*>', ln, flags=re.IGNORECASE))
                i += 1
            blocks.append(('html_table', '\n'.join(tbl_lines)))
            continue
        if is_md_table_line(line):
            tbl = [line]
            i += 1
            while i < len(raw_lines) and is_md_table_line(raw_lines[i]):
                tbl.append(raw_lines[i])
                i += 1
            blocks.append(('md_table', tbl))
            continue
        blocks.append(('text', line))
        i += 1

    if not enable_merge:
        out_parts = ['\n'.join(v) if k == 'md_table' else v for k, v in blocks]
        return '\n\n'.join(out_parts) + '\n'

    merged = []
    idx = 0
    while idx < len(blocks):
        kind, val = blocks[idx]
        if kind in ('html_table', 'md_table'):
            trailing_meta = []
            while idx + 1 < len(blocks):
                j = idx + 1
                mid_meta = []
                while j < len(blocks) and blocks[j][0] in ('footnote', 'page_anchor'):
                    mid_meta.append(blocks[j])
                    j += 1
                if j < len(blocks) and blocks[j][0] == kind:
                    next_val = blocks[j][1]
                    if kind == 'html_table':
                        new_val = merge_html_tables(val, next_val)
                        if new_val != val + '\n\n' + next_val:
                            val = new_val
                            trailing_meta.extend(mid_meta)
                            idx = j
                            continue
                    else:
                        new_val = merge_md_tables(val, next_val)
                        if len(new_val) < len(val) + len(next_val):
                            val = new_val
                            trailing_meta.extend(mid_meta)
                            idx = j
                            continue
                break
            merged.append((kind, val))
            merged.extend(trailing_meta)
        else:
            merged.append((kind, val))
        idx += 1

    out_parts = []
    for kind, val in merged:
        if kind == 'md_table':
            out_parts.append(polish_md_pipe_table(val))
        elif kind == 'html_table':
            out_parts.append(polish_html_table(val))
        elif kind == 'text':
            out_parts.append(polish_text_line(val))
        else:
            out_parts.append(val)
    return '\n\n'.join(out_parts) + '\n'


def _rewrite_html_asset_urls(html_str: str, asset_base_url: str) -> str:
    """将相对 assets/... 路径替换为工作台可访问的静态资源前缀。"""
    if not asset_base_url:
        return html_str
    base = asset_base_url.rstrip('/')
    html_str = re.sub(r'src="assets/', f'src="{base}/assets/', html_str)
    html_str = re.sub(r"src='assets/", f"src='{base}/assets/", html_str)
    return html_str


def _protect_raw_html_blocks(md_text: str):
    """在交给 markdown-it 渲染前，完整保护块级 <style> 与 <table>（含多行 <td>/空行），
    防止 CommonMark HTML 块在空行处提前截断、转义标签或拆分卡片。
    """
    saved_blocks = []
    pattern = re.compile(
        r'(<style\b[^>]*>[\s\S]*?</style>|<table\b[^>]*>[\s\S]*?</table>)',
        flags=re.IGNORECASE,
    )

    def _repl(m):
        idx = len(saved_blocks)
        saved_blocks.append(m.group(1))
        return f'\n\n<!--__RAW_HTML_BLOCK_{idx}__-->\n\n'

    protected = pattern.sub(_repl, md_text or '')
    return protected, saved_blocks


def render_markdown_fragment(md_text: str, asset_base_url: str = '') -> str:
    """将 Markdown（含多行内嵌 HTML 表格、<style>、<sup>、<span class="hl"> 与图片）渲染为 HTML 片段。"""
    protected_md, saved_blocks = _protect_raw_html_blocks(md_text or '')
    md = markdown_it.MarkdownIt('gfm-like', {'html': True, 'linkify': False, 'breaks': False})
    body_html = md.render(protected_md)
    for idx, raw_block in enumerate(saved_blocks):
        token = f'<!--__RAW_HTML_BLOCK_{idx}__-->'
        body_html = body_html.replace(f'<p>{token}</p>', raw_block)
        body_html = body_html.replace(token, raw_block)
    return _rewrite_html_asset_urls(body_html, asset_base_url)


def render_standalone_html(md_text: str, title: str, asset_base_url: str = '') -> str:
    """将合并后的 Markdown 渲染为印刷级可搜索/可打印（Ctrl+P 另存矢量 PDF）的独立 HTML。"""
    body_html = render_markdown_fragment(md_text, asset_base_url=asset_base_url)
    safe_title = html.escape(title)
    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>{safe_title}</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js"
  onload="renderMathInElement(document.body, {{delimiters: [{{left: '$$', right: '$$', display: true}}, {{left: '$', right: '$', display: false}}, {{left: '\\\\(', right: '\\\\)', display: false}}, {{left: '\\\\[', right: '\\\\]', display: true}}], throwOnError: false}});"></script>
<style>
  :root {{ --border: #334155; --text: #111827; --muted: #64748b; }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    background: #f8fafc;
    color: var(--text);
    font-family: "SimSun", "NSimSun", "Songti SC", "STSong", "PingFang SC", "Microsoft YaHei", serif;
    line-height: 1.75;
    font-size: 15px;
  }}
  .toolbar {{
    position: sticky; top: 0; z-index: 10;
    background: rgba(255,255,255,0.94); backdrop-filter: blur(8px);
    border-bottom: 1px solid #e2e8f0;
    padding: 10px 24px;
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    font-family: "Microsoft YaHei", system-ui, sans-serif;
  }}
  .toolbar h1 {{ margin: 0; font-size: 15px; font-weight: 700; color: #0f172a; }}
  .toolbar-actions {{ display: flex; gap: 8px; }}
  .toolbar button {{
    border: 1px solid #cbd5e1; background: #fff; color: #1e293b;
    padding: 6px 12px; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer;
  }}
  .toolbar button.primary {{ background: #2563eb; border-color: #2563eb; color: #fff; }}
  .page {{
    max-width: 980px; margin: 24px auto 60px; padding: 36px 44px;
    background: #ffffff; border-radius: 14px;
    box-shadow: 0 4px 24px rgba(15, 23, 42, 0.06);
  }}
  h1, h2, h3 {{ font-family: "Microsoft YaHei", "SimHei", sans-serif; color: #0f172a; margin-top: 1.5em; }}
  img {{ max-width: 100%; height: auto; border-radius: 6px; margin: 10px 0; display: block; }}
  .hl {{ color: #1f6feb; font-weight: 700; }}
  sup {{ font-size: 0.75em; line-height: 0; vertical-align: super; color: #1f6feb; }}
  table, .tbl {{
    width: 100%; border-collapse: collapse; margin: 12px 0 18px;
    font-size: 14px; line-height: 1.6; background: #fff;
  }}
  th, td, .tbl td, .tbl th {{
    border: 1px solid #d0d7de; padding: 8px 12px; vertical-align: top; text-align: left;
  }}
  .tbl:not(.tbl-wide) td:first-child {{ width: 130px; font-weight: 700; }}
  th {{ background: #f8fafc; font-weight: 700; text-align: center; }}
  tr:hover {{ background: #f8fbff; }}
  small {{ display: block; margin: 6px 0; color: var(--muted); font-size: 12.5px; }}
  @media print {{
    * {{ -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
    body {{ background: #fff; }}
    .toolbar {{ display: none; }}
    .page {{ max-width: none; margin: 0; padding: 0; box-shadow: none; }}
    tr, .tbl tr {{ break-inside: avoid; page-break-inside: avoid; }}
  }}
</style>
</head>
<body>
  <div class="toolbar">
    <h1>{safe_title}</h1>
    <div class="toolbar-actions">
      <button class="primary" onclick="window.print()">打印 / 另存为高清可搜索 PDF</button>
    </div>
  </div>
  <main class="page">
    {body_html}
  </main>
</body>
</html>
"""
