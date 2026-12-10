#!/usr/bin/env python3
"""
Stage 1 Deterministic Fetch & Layout/Table-Preserving Parser for Pharmasoins.

Fetches HTTPS public clinical/government documents (or reads local files) and converts
PDF, HTML, or JSON payloads into clean UTF-8 Markdown in a scratch directory.
Tries `docling` first when installed, falling back to `pdfplumber` + `pymupdf` (`fitz`)
so dense clinical/billing tables become structured Markdown tables without ever
passing scanned/dense PDFs as low-token raster images.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import html as html_lib
import io
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

FORBIDDEN_BASE_DOMAINS = (
    "reclamacie.com",
    "appsq.org",
    "abcpq.ca",
    "vigilance.ca",
    "rxvigilance.com",
    "cps.pharmacists.ca",
    "e-therapeutics.ca",
    "uptodate.com",
    "mdbriefcase.com",
    "journaldesfemmes.fr",
    "passeportsante.net",
    "eatingwell.com",
    "hygieacademie.com",
    "soscuisine.com",
    "sacsleaf.ca",
    "aqpp.qc.ca",
    "inspq.qc.ca",
)

DEFAULT_UA = "PharmasoinsCleanRoomIngestor/1.0 (+https://pharmasoins.ca)"


def is_forbidden_url(raw_url: str) -> bool:
    try:
        parsed = urllib.parse.urlparse(raw_url)
    except Exception:
        return True
    if parsed.scheme != "https":
        return True
    host = (parsed.hostname or "").lower()
    if not host or "." not in host:
        return True
    return any(host == base or host.endswith("." + base) for base in FORBIDDEN_BASE_DOMAINS)


def clean_cell(val: object) -> str:
    text = str(val or "")
    text = re.sub(r"\s+", " ", text).strip()
    return text.replace("|", "\\|")


def table_to_markdown(rows: list[list[object]]) -> str:
    cleaned = [[clean_cell(cell) for cell in (row or [])] for row in rows if row]
    cleaned = [r for r in cleaned if any(c for c in r)]
    if not cleaned:
        return ""
    width = max(len(r) for r in cleaned)
    norm_rows = [r + [""] * (width - len(r)) for r in cleaned]
    header = "| " + " | ".join(norm_rows[0]) + " |"
    sep = "| " + " | ".join(["---"] * width) + " |"
    body = ["| " + " | ".join(r) + " |" for r in norm_rows[1:]]
    return "\n".join([header, sep, *body])


def parse_pdf_bytes(raw_bytes: bytes) -> tuple[str, dict]:
    # 1. Try Docling when installed
    try:
        from docling.document_converter import DocumentConverter  # type: ignore

        with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tf:
            tf.write(raw_bytes)
            tmp_path = tf.name
        try:
            res = DocumentConverter().convert(tmp_path)
            md = res.document.export_to_markdown()
            return md.strip(), {"backend": "docling", "pages": None, "tables": None}
        finally:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
    except ImportError:
        pass

    # 2. Deterministic pdfplumber (tables) + pymupdf fallback
    import pdfplumber  # type: ignore

    fitz_mod = None
    try:
        import pymupdf  # type: ignore

        fitz_mod = pymupdf
    except ImportError:
        try:
            import fitz  # type: ignore

            fitz_mod = fitz
        except ImportError:
            fitz_mod = None

    fitz_doc = fitz_mod.open(stream=raw_bytes, filetype="pdf") if fitz_mod else None
    sections: list[str] = []
    table_count = 0
    page_count = 0

    try:
        with pdfplumber.open(io.BytesIO(raw_bytes)) as pdf:
            page_count = len(pdf.pages)
            for idx, page in enumerate(pdf.pages, start=1):
                page_parts: list[str] = [f"## Page {idx}"]
                text = (page.extract_text(layout=False) or "").strip()
                if not text and fitz_doc is not None and idx - 1 < len(fitz_doc):
                    text = (fitz_doc[idx - 1].get_text("text") or "").strip()
                if text:
                    page_parts.append(text)
                try:
                    tables = page.extract_tables() or []
                except Exception:
                    tables = []
                for t_idx, tbl in enumerate(tables, start=1):
                    md_tbl = table_to_markdown(tbl)
                    if md_tbl:
                        table_count += 1
                        page_parts.append(f"### Table {idx}.{t_idx}\n\n{md_tbl}")
                if len(page_parts) > 1:
                    sections.append("\n\n".join(page_parts))
    finally:
        if fitz_doc is not None:
            fitz_doc.close()

    return "\n\n".join(sections).strip(), {
        "backend": "pdfplumber+pymupdf" if fitz_doc is not None else "pdfplumber",
        "pages": page_count,
        "tables": table_count,
    }


def html_to_markdown(raw_html: str) -> tuple[str, int]:
    from bs4 import BeautifulSoup, NavigableString, Tag  # type: ignore

    soup = BeautifulSoup(raw_html, "html.parser")
    for tag in soup(["script", "style", "nav", "header", "footer", "aside", "noscript", "svg"]):
        tag.decompose()

    root = soup.find("main") or soup.find("article") or soup.body or soup
    out_blocks: list[str] = []
    table_count = 0

    PIQ_BADGE_LABELS = {
        "G": "[G - Gratuite]",
        "R": "[R - Recommandée]",
        "A": "[A - Autorisée]",
    }
    for img in list(root.find_all("img")):
        src = str(img.get("src") or "")
        classes = [c.lower() for c in (img.get("class") or [])]
        m_badge = re.search(r"indication-([gra])\.svg", src, re.IGNORECASE)
        code = m_badge.group(1).upper() if m_badge else ""
        if not code and "img-indication" in classes:
            hint = f"{img.get('alt', '')} {img.get('title', '')}".strip().lower()
            if hint.startswith("gratuit"):
                code = "G"
            elif hint.startswith("recommand"):
                code = "R"
            elif hint.startswith("autoris"):
                code = "A"
        if code in PIQ_BADGE_LABELS:
            img.replace_with(NavigableString(PIQ_BADGE_LABELS[code]))

    def inline_text(node: Tag | NavigableString) -> str:
        text = html_lib.unescape(node.get_text(" ", strip=True) if isinstance(node, Tag) else str(node))
        return re.sub(r"\s+", " ", text).strip()

    def extract_tr_cells(tr: Tag) -> list[str]:
        cells = [inline_text(c) for c in tr.find_all(["th", "td"], recursive=False)]
        if not cells:
            cells = [inline_text(c) for c in tr.find_all(["th", "td"])]
        return cells

    def walk(node: Tag) -> None:
        nonlocal table_count
        if not isinstance(node, Tag):
            return
        name = (node.name or "").lower()
        if name in ("h1", "h2", "h3", "h4", "h5"):
            level = int(name[1])
            txt = inline_text(node)
            if txt:
                out_blocks.append(f"{'#' * min(level + 1, 6)} {txt}")
            return
        if name == "table":
            caption = node.find("caption", recursive=False)
            if caption:
                cap_txt = inline_text(caption)
                if cap_txt:
                    out_blocks.append(f"#### {cap_txt}")

            banner_notes: list[str] = []
            rows: list[list[object]] = []
            tfoot_notes: list[str] = []

            thead = node.find("thead", recursive=False)
            tbodies = node.find_all("tbody", recursive=False)
            tfoot = node.find("tfoot", recursive=False)

            if thead or tbodies or tfoot:
                if thead:
                    for tr in thead.find_all("tr", recursive=False):
                        raw_cells = tr.find_all(["th", "td"], recursive=False)
                        if len(raw_cells) == 1:
                            colspan = str(raw_cells[0].get("colspan") or "").strip()
                            if colspan.isdigit() and int(colspan) > 1:
                                b_txt = inline_text(raw_cells[0])
                                if b_txt:
                                    banner_notes.append(b_txt)
                                continue
                        cells = extract_tr_cells(tr)
                        if cells:
                            rows.append(cells)
                for tbody in tbodies:
                    for tr in tbody.find_all("tr", recursive=False):
                        cells = extract_tr_cells(tr)
                        if cells:
                            rows.append(cells)
                if tfoot:
                    for tr in tfoot.find_all("tr", recursive=False):
                        f_txt = inline_text(tr)
                        if f_txt:
                            tfoot_notes.append(f_txt)
            else:
                for tr in node.find_all("tr"):
                    cells = extract_tr_cells(tr)
                    if cells:
                        rows.append(cells)

            for b in banner_notes:
                out_blocks.append(b)
            md_tbl = table_to_markdown(rows)
            if md_tbl:
                table_count += 1
                out_blocks.append(md_tbl)
            if tfoot_notes:
                joined_notes = " ".join(tfoot_notes)
                if not re.match(r"^notes?\s*:", joined_notes, re.IGNORECASE):
                    joined_notes = f"Notes: {joined_notes}"
                out_blocks.append(joined_notes)
            return
        if name in ("ul", "ol"):
            lines: list[str] = []
            for idx, li in enumerate(node.find_all("li", recursive=False), start=1):
                txt = inline_text(li)
                if txt:
                    prefix = f"{idx}." if name == "ol" else "-"
                    lines.append(f"{prefix} {txt}")
            if lines:
                out_blocks.append("\n".join(lines))
            return
        if name in ("p", "blockquote", "pre", "dt", "dd"):
            txt = inline_text(node)
            if txt:
                out_blocks.append(f"> {txt}" if name == "blockquote" else txt)
            return
        for child in node.children:
            if isinstance(child, Tag):
                walk(child)

    walk(root)
    if not out_blocks:
        fallback = re.sub(r"\n{3,}", "\n\n", html_lib.unescape(root.get_text("\n", strip=True))).strip()
        return fallback, table_count

    deduped: list[str] = []
    for blk in out_blocks:
        if not deduped or deduped[-1] != blk:
            deduped.append(blk)
    return "\n\n".join(deduped).strip(), table_count


def parse_json_bytes(raw_bytes: bytes) -> tuple[str, dict]:
    text = raw_bytes.decode("utf-8", errors="replace")
    data = json.loads(text)
    parts: list[str] = []
    table_count = 0

    # Expand Global Affairs Canada cta-cap JSON health advisories cleanly to Markdown
    if isinstance(data, dict) and isinstance(data.get("data"), dict):
        gac = data["data"]
        meta_Bits = [f"- ISO / Code: {gac.get('country-iso') or gac.get('iso') or ''}"]
        if gac.get("country-eng") or gac.get("country-fra"):
            meta_Bits.append(f"- Country FR/EN: {gac.get('country-fra', '')} / {gac.get('country-eng', '')}")
        if gac.get("date-published") or gac.get("last-modified"):
            meta_Bits.append(f"- Published / Modified: {gac.get('date-published', '')} / {gac.get('last-modified', '')}")
        parts.append("## Metadata\n\n" + "\n".join(meta_Bits))
        for lang_key, label in (("fra", "French (Santé / Advisories)"), ("eng", "English (Health / Advisories)")):
            lang_obj = gac.get(lang_key)
            if isinstance(lang_obj, dict):
                for section_key in ("health", "advisories", "entry-exit"):
                    sec_val = lang_obj.get(section_key)
                    if isinstance(sec_val, str) and sec_val.strip():
                        md, tc = html_to_markdown(sec_val)
                        table_count += tc
                        if md:
                            parts.append(f"## {label} — {section_key}\n\n{md}")

    pretty = json.dumps(data, indent=2, ensure_ascii=False)
    if not parts:
        return f"```json\n{pretty}\n```", {"backend": "json", "pages": None, "tables": 0}
    return "\n\n".join(parts), {"backend": "json+html-markdown", "pages": None, "tables": table_count}


def detect_kind(raw_bytes: bytes, source_ref: str, content_type: str) -> str:
    ct = (content_type or "").lower()
    low = source_ref.lower().split("?", 1)[0]
    if raw_bytes.startswith(b"%PDF") or "application/pdf" in ct or low.endswith(".pdf"):
        return "pdf"
    if "application/json" in ct or low.endswith(".json"):
        return "json"
    head = raw_bytes[:64].lstrip()
    if head.startswith(b"{") or head.startswith(b"["):
        try:
            json.loads(raw_bytes.decode("utf-8"))
            return "json"
        except Exception:
            pass
    return "html"


def main() -> int:
    parser = argparse.ArgumentParser(description="Pharmasoins Stage 1 deterministic parser")
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--url", help="Public HTTPS source URL to fetch and parse")
    src.add_argument("--file", help="Local downloaded source file to parse")
    parser.add_argument("--out", required=True, help="Output Markdown path (in scratch dir)")
    parser.add_argument("--raw-out", help="Optional path to save raw downloaded bytes")
    parser.add_argument("--timeout", type=int, default=25, help="HTTP timeout in seconds")
    parser.add_argument("--user-agent", default=DEFAULT_UA, help="HTTP User-Agent header")
    args = parser.parse_args()

    content_type = ""
    source_ref = ""

    if args.url:
        if is_forbidden_url(args.url):
            print(json.dumps({"ok": False, "error": f"Forbidden or non-HTTPS URL refused: {args.url}"}))
            return 2
        req = urllib.request.Request(
            args.url,
            headers={
                "User-Agent": args.user_agent,
                "Accept": "application/pdf,text/html,application/json,*/*;q=0.8",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=args.timeout) as resp:
                final_url = resp.geturl()
                if is_forbidden_url(final_url):
                    print(json.dumps({"ok": False, "error": f"Redirect to forbidden host refused: {final_url}"}))
                    return 2
                content_type = resp.headers.get("Content-Type", "")
                raw_bytes = resp.read()
                source_ref = final_url
        except urllib.error.HTTPError as exc:
            print(json.dumps({"ok": False, "status": exc.code, "error": str(exc), "url": args.url}))
            return 1
        except Exception as exc:
            print(json.dumps({"ok": False, "error": str(exc), "url": args.url}))
            return 1
    else:
        src_path = Path(args.file)
        if not src_path.exists():
            print(json.dumps({"ok": False, "error": f"Input file not found: {args.file}"}))
            return 1
        raw_bytes = src_path.read_bytes()
        source_ref = str(src_path)

    if args.raw_out:
        raw_path = Path(args.raw_out)
        raw_path.parent.mkdir(parents=True, exist_ok=True)
        raw_path.write_bytes(raw_bytes)

    kind = detect_kind(raw_bytes, source_ref, content_type)
    if kind == "pdf":
        body_md, meta = parse_pdf_bytes(raw_bytes)
    elif kind == "json":
        body_md, meta = parse_json_bytes(raw_bytes)
    else:
        text = raw_bytes.decode("utf-8", errors="replace")
        body_md, table_count = html_to_markdown(text)
        meta = {"backend": "bs4-html", "pages": None, "tables": table_count}

    fetched_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    header = "\n".join([
        "<!-- Stage 1 Deterministic Parse -->",
        f"- Source: {source_ref}",
        f"- FetchedAt: {fetched_at}",
        f"- Backend: {meta['backend']}",
        f"- Chars: {len(body_md)}",
        "",
    ])
    full_md = (header + "\n" + body_md).replace("\r\n", "\n") + "\n"

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(full_md, encoding="utf-8", newline="\n")

    print(json.dumps({
        "ok": True,
        "kind": kind,
        "backend": meta["backend"],
        "source": source_ref,
        "outPath": str(out_path),
        "chars": len(body_md),
        "pages": meta["pages"],
        "tables": meta["tables"],
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
