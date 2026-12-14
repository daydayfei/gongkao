#!/usr/bin/env python3
"""
Safely format unambiguous math expressions (fractions, square roots, pi, degrees,
exponents) into KaTeX LaTeX ($...$) across ALL Xingce JSON files (2017-2027),
strictly preserving URLs, markdown image paths, HTML tags, dates, units, and
existing $...$ LaTeX blocks.
"""
import argparse
import glob
import json
import os
import re

ROOT = r"e:\Projects\gongkao-main\gongkao"

# Protect existing LaTeX, markdown images, URLs, and HTML tags before replacing
PROTECT_RE = re.compile(
    r"(\$\$[\s\S]*?\$\$|\$[^$\n]+\$|!\[[^\]]*\]\([^)]+\)|https?://[^\s)\"'<>]+|<[^>]+>)"
)


def format_math_segment(seg, is_option=False):
    if not seg or not seg.strip():
        return seg

    # 1. Pure option shortcuts (e.g. "3/16", "50√3", "2√3/3", "25π", "10+5√2")
    s_strip = seg.strip()
    if is_option:
        # Pure fraction: e.g. "3/16" or "-1/2"
        m = re.fullmatch(r"(-?\d{1,4})/(\d{1,4})", s_strip)
        if m:
            return f"$\\frac{{{m.group(1)}}}{{{m.group(2)}}}$"
        # Pure root fraction: e.g. "√15/3", "2√3/3", "√5/2"
        m = re.fullmatch(r"(-?\d*)√(\d+)/(\d+)", s_strip)
        if m:
            coef = m.group(1)
            return f"$\\frac{{{coef}\\sqrt{{{m.group(2)}}}}}{{{m.group(3)}}}$"
        # Pure root: e.g. "50√3", "√2"
        m = re.fullmatch(r"(-?\d*)√(\d+)", s_strip)
        if m:
            return f"${m.group(1)}\\sqrt{{{m.group(2)}}}$"
        # Pure pi fraction: e.g. "25π/2"
        m = re.fullmatch(r"(-?\d*)π/(\d+)", s_strip)
        if m:
            return f"$\\frac{{{m.group(1)}\\pi}}{{{m.group(2)}}}$"
        # Pure pi: e.g. "50π", "π"
        m = re.fullmatch(r"(-?\d*(?:\.\d+)?)π", s_strip)
        if m:
            return f"${m.group(1)}\\pi$"

    out = seg

    # 2. Inline root fractions: e.g. 2√3/3, √15/3
    out = re.sub(
        r"(?<![\d/\\$a-zA-Z])(\d*)√(\d+)/(\d+)(?![\d/\\$a-zA-Z])",
        lambda m: f"$\\frac{{{m.group(1)}\\sqrt{{{m.group(2)}}}}}{{{m.group(3)}}}$",
        out,
    )

    # 3. Inline square roots: √(10²-5²) or 50√3 or √2 or √x
    out = re.sub(
        r"(\d*)√\(([^()\n]{1,40})\)",
        lambda m: f"${m.group(1)}\\sqrt{{{m.group(2).replace('²', '^2').replace('³', '^3').replace('×', '\\\\times ').replace('÷', '\\\\div ')}}}$",
        out,
    )
    out = re.sub(
        r"(?<![\d\\$])(\d*)√([0-9a-zA-Z]+)(?![\d\\$])",
        lambda m: f"${m.group(1)}\\sqrt{{{m.group(2)}}}$",
        out,
    )

    # 3.5 Parenthesized / algebraic fractions: e.g. (13+x)/2, (18x-120)/(17x-160), 6/(2+6), 4.5/(x+y), 90/(75×74)
    def _clean_expr(s):
        if s.startswith("(") and s.endswith(")"):
            s = s[1:-1]
        return s.replace("²", "^2").replace("³", "^3").replace("×", "\\times ").replace("÷", "\\div ").replace("·", "\\cdot ").replace("%", "\\%")

    alg_frac_re = re.compile(
        r"(?<![\d/\\$a-zA-Z\.])"
        r"(\([0-9a-zA-Z+\-×÷·*.\s%²³]{1,28}\)|\d{1,5}(?:\.\d+)?[a-zA-Z]?)"
        r"/"
        r"(\([0-9a-zA-Z+\-×÷·*.\s%²³]{1,28}\)|\d{1,5}(?:\.\d+)?[a-zA-Z]?)"
        r"(?![\d/\\$a-zA-Z\.月日年])"
    )
    def _repl_alg_frac(m):
        num, den = m.group(1), m.group(2)
        # Skip years like 2025/2026 or 2024/5, and skip zero denominator or 24/48 hour expressions if followed by 小时
        if num.isdigit() and 1900 <= int(num) <= 2099:
            return m.group(0)
        if den == "0":
            return m.group(0)
        # Skip single-letter/unit pairs like a/b unless at least one side has digit or parens
        if not (re.search(r"\d|\(", num) or re.search(r"\d|\(", den)):
            return m.group(0)
        return f"$\\frac{{{_clean_expr(num)}}}{{{_clean_expr(den)}}}$"

    out = alg_frac_re.sub(_repl_alg_frac, out)

    # 5. Inline pi terms: 50π, 2πr
    out = re.sub(
        r"(?<![\\$a-zA-Z])(\d+(?:\.\d+)?)π([a-zA-Z]?)(?![\\$a-zA-Z])",
        lambda m: f"${m.group(1)}\\pi{m.group(2)}$",
        out,
    )

    # 6. Inline degrees: 60°, 90°, 20°, 42.5°
    out = re.sub(
        r"(?<![\\$])(\d+(?:\.\d+)?)°(?![CFcf\\$])",
        lambda m: f"${m.group(1)}^\\circ$",
        out,
    )

    # 7. Inline temperatures: 36.5℃, -150℃
    out = re.sub(
        r"(?<![\\$])(-?\d+(?:\.\d+)?)℃",
        lambda m: f"${m.group(1)}^\\circ\\text{{C}}$",
        out,
    )

    # 8. Simple variable/digit squared/cubed: r², x², 10², a³
    out = re.sub(
        r"(?<![\\$a-zA-Z])([a-zA-Z]|\d{1,4})([²³])(?![\\$a-zA-Z])",
        lambda m: f"${m.group(1)}^{2 if m.group(2) == '²' else 3}$",
        out,
    )

    return out


def format_math_in_text(text, is_option=False):
    if not text or not isinstance(text, str):
        return text
    parts = PROTECT_RE.split(text)
    changed = False
    for i in range(0, len(parts), 2):
        orig = parts[i]
        conv = format_math_segment(orig, is_option=(is_option and len(parts) == 1))
        if conv != orig:
            parts[i] = conv
            changed = True
    return "".join(parts) if changed else text


def process_file(fpath, dry_run=False):
    with open(fpath, "r", encoding="utf-8") as f:
        d = json.load(f)

    qs = d.get("questions", []) if isinstance(d.get("questions"), list) else list(d.get("questionsById", {}).values())
    mod_count = 0
    samples = []

    for q in qs:
        q_changed = False

        new_stem = format_math_in_text(q.get("stem", ""), is_option=False)
        if new_stem != q.get("stem", ""):
            if len(samples) < 3:
                samples.append(("stem", q.get("id"), q.get("stem", "")[:60], new_stem[:75]))
            q["stem"] = new_stem
            q_changed = True

        for o in (q.get("options") or []):
            ot = o.get("text", "")
            new_ot = format_math_in_text(ot, is_option=True)
            if new_ot != ot:
                if len(samples) < 3:
                    samples.append(("opt", q.get("id"), ot[:50], new_ot[:65]))
                o["text"] = new_ot
                q_changed = True

        an = q.get("analysis", "")
        new_an = format_math_in_text(an, is_option=False)
        if new_an != an:
            q["analysis"] = new_an
            q_changed = True

        if q_changed:
            mod_count += 1

    if mod_count and not dry_run:
        with open(fpath, "w", encoding="utf-8") as f:
            json.dump(d, f, ensure_ascii=False, indent=2)
    return mod_count, samples


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    files = sorted(glob.glob(os.path.join(ROOT, "data/**/*.json"), recursive=True))
    total_files = 0
    total_qs = 0
    for fp in files:
        # Skip non-question metadata/knowledge files
        base = os.path.basename(fp)
        if base in ("catalog.json", "taxonomy.json", "teachers.json") or "knowledge" in fp:
            continue
        cnt, samples = process_file(fp, dry_run=args.dry_run)
        if cnt:
            total_files += 1
            total_qs += cnt
            if args.dry_run and samples:
                print(f"[{os.path.relpath(fp, ROOT)}] {cnt} Qs")
                for kind, qid, old, new in samples[:2]:
                    print(f"  ({kind}) {qid}: {old!r}  -->  {new!r}")

    mode_str = "DRY-RUN" if args.dry_run else "APPLIED"
    print(f"\n[{mode_str}] Formatted math expressions to KaTeX LaTeX in {total_qs} questions across {total_files} files.")


if __name__ == "__main__":
    main()
