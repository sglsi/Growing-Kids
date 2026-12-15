#!/usr/bin/env python
"""PDF / DOCX 内容提取工具（#118 一次性脚本，产物随 deploy-pack 上传）

背景（思傅 2026-10-25 报障）：导入 PDF 后点「识别题目」→「未识别到题目」。
根因：recognizeDoc 把 PDF 二进制当文本喂 FetchClient，解出 10 万字符的
二进制乱码（中文占比 0%），本地结构化必然不达标；VLM 兜底又遇 coze 5001
返回空 items → 前端零结果报错。

本工具用 pypdfium2（OCR venv 已装，PDFium 绑定）做**正确的**内容提取：
  - PDF：逐页先取文字层（textpage，CID/ToUnicode 由 PDFium 正确处理）；
         文字层不足阈值的页（扫描页）渲染成 PNG（base64）交后端 OCR。
  - DOCX：zipfile 解 word/document.xml（+页眉页脚），剥 XML 取段落文本。

用法（与 main.py 的 <<<OCR_RESULT>>> 约定一致）：
    python pdf_tool.py --kind pdf  --file /path/to.pdf  [--min-text 20] [--scale 2.0]
    python pdf_tool.py --kind docx --file /path/to.docx
输出：stdout 打 `<<<OCR_RESULT>>>` + JSON；错误打 {"error": "..."}（无标记）。

D-261（2026-12-15）整页渲染批处理：
    python pdf_tool.py --kind pdf --file /path/to.pdf --render-all --render-dir /tmp/out \
        --image-format jpeg --image-quality 95 --scale 2.5
  `--render-all` 时**每页都渲染**（不取文字层、不按文字层判扫描页），
  `--render-dir` 给定则落 `page-0000.jpg|png` 并只回 image_path（避免多页 base64 撑爆 stdout/内存），
  不给则与旧口径一致内联 image_base64。默认行为（不带 --render-all）完全不变。
"""
import argparse
import base64
import io
import json
import os
import re
import sys
import zipfile

RESULT_MARKER = "<<<OCR_RESULT>>>"

# 扫描页渲染的默认倍率（D-091，思傅 2026-11-18 打印清晰度治本）：
#   - 2.0 ≈ 144dpi（旧值），3.0 ≈ 216dpi：切出来的题图像素更多、打印更清晰；
#   - ⚠️ 仅对「无文字层」PDF 扫描页生效（有文字层的 PDF 不渲染、截图上传题不经过这里）；
#   - 侧车限 1.6G，3.0 的图面积是 2.0 的 2.25 倍；内存吃紧时用环境变量回退：
#       GK_PDF_RENDER_SCALE=2.0
#   - 单页渲染仍有 MAX_RENDER_EDGE 钳制，A4@3.0=1836×2376 远小于 4200，安全。
DEFAULT_SCALE = float(os.environ.get('GK_PDF_RENDER_SCALE', '3.0'))
# 单页文字少于该字符数视为「无文字层」（扫描页），转渲染 + OCR
DEFAULT_MIN_TEXT = 20
# 单页渲染像素上限（宽或高超过则降倍率）：防超大页（如 A0 图纸）OOM
MAX_RENDER_EDGE = 4200


def _emit(obj):
    print(RESULT_MARKER + json.dumps(obj, ensure_ascii=False), flush=True)


def _emit_error(msg):
    print(json.dumps({"error": msg}), flush=True)


def _render_scale(page, want_scale):
    """按页面尺寸钳制渲染倍率，避免超大页撑爆内存。"""
    w, h = page.get_width(), page.get_height()
    edge = max(w, h) * want_scale
    if edge > MAX_RENDER_EDGE:
        return MAX_RENDER_EDGE / max(w, h)
    return want_scale


def _save_rendered(image, image_format, image_quality):
    """把 PIL 图编码成 PNG/JPEG 字节。JPEG 无 alpha，必须先转 RGB。"""
    buf = io.BytesIO()
    if image_format == "jpeg":
        image.convert("RGB").save(buf, format="JPEG", quality=int(image_quality))
    else:
        image.save(buf, format="PNG")
    return buf.getvalue()


def extract_pdf(path, min_text, scale, text_only=False, max_pages=0, start_page=0,
                render_all=False, render_dir="", image_format="png", image_quality=90):
    """抽 PDF。start_page 是 0 基起始页，供「加载后续页」只渲染增量页。

    text_only=True 时**只取文字层**，不渲染扫描页（image_base64 恒 None）：
    网盘资料库检索只需要正文做关键词匹配，渲染成 base64 图会把一本书撑到几百 MB，
    白白吃内存和 IPC 带宽。扫描页在 text_only 下直接记空文本，由上游按
    text_status=none 标记「无文字层」。

    render_all=True（D-261 批处理）：每页都渲染整页图（不取文字层、不判扫描页）。
    render_dir 非空时落盘到 `page-0000.<jpg|png>` 只回 image_path；图片格式/质量由
    image_format / image_quality 决定（jpeg 默认 quality=90）。
    """
    import pypdfium2 as pdfium

    # 空密码打开；加密 PDF 会抛异常，由调用方转成友好错误
    pdf = pdfium.PdfDocument(path)
    try:
        pages = []
        total = len(pdf)
        start = max(0, min(total, int(start_page)))
        limit = total - start if max_pages <= 0 else min(total - start, max_pages)
        if render_all and render_dir:
            os.makedirs(render_dir, exist_ok=True)
        for i in range(start, start + limit):
            page = pdf[i]
            try:
                entry = {
                    "index": i,
                    "text": "",
                    "image_base64": None,
                    "width": int(page.get_width()),
                    "height": int(page.get_height()),
                }
                if render_all:
                    bitmap = page.render(scale=_render_scale(page, scale))
                    image = bitmap.to_pil()
                    if render_dir:
                        ext = "jpg" if image_format == "jpeg" else "png"
                        fp = os.path.join(render_dir, f"page-{i:04d}.{ext}")
                        with open(fp, "wb") as f:
                            f.write(_save_rendered(image, image_format, image_quality))
                        entry["image_path"] = fp
                    else:
                        data = _save_rendered(image, image_format, image_quality)
                        entry["image_base64"] = base64.b64encode(data).decode()
                    entry["width"] = image.width
                    entry["height"] = image.height
                    pages.append(entry)
                    continue
                text = ""
                try:
                    tp = page.get_textpage()
                    text = tp.get_text_range() or ""
                    tp.close()
                except Exception as e:  # 文字层损坏不应阻断整本：降级为扫描页
                    print(f"[pdf_tool] 第 {i + 1} 页文字层读取失败，按扫描页处理: {e}", file=sys.stderr)
                    text = ""
                text = text.replace("\r\n", "\n").strip()
                entry["text"] = text
                if len(text) < min_text and not text_only:
                    # 无文字层 → 渲染整页交后端 OCR
                    bitmap = page.render(scale=_render_scale(page, scale))
                    image = bitmap.to_pil()
                    buf = io.BytesIO()
                    image.save(buf, format="PNG")
                    entry["image_base64"] = base64.b64encode(buf.getvalue()).decode()
                    entry["width"] = image.width
                    entry["height"] = image.height
                pages.append(entry)
            finally:
                page.close()
        return {"page_count": total, "extracted_pages": limit, "pages": pages}
    finally:
        pdf.close()


_XML_ESCAPES = [
    ("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'), ("&apos;", "'"), ("&amp;", "&"),
]


def extract_docx(path):
    """docx = zip；取 word/document.xml（+ 页眉页脚）剥标签成段落文本。"""
    if not zipfile.is_zipfile(path):
        raise ValueError("不是有效的 docx（zip）文件")
    with zipfile.ZipFile(path) as z:
        names = [
            n for n in z.namelist()
            if re.fullmatch(r"word/(document|header\d*|footer\d*)\.xml", n)
        ]
        if "word/document.xml" not in names:
            raise ValueError("docx 内缺少 word/document.xml")
        # document.xml 优先，页眉页脚附后
        names.sort(key=lambda n: (0 if n == "word/document.xml" else 1, n))
        chunks = []
        for name in names:
            xml = z.read(name).decode("utf-8", "ignore")
            # 段落/换行/制表符边界先行保留，再剥标签
            xml = re.sub(r"<w:p[ >]", "\n<w:p ", xml)
            xml = re.sub(r"<w:br\b[^>]*/?>", "\n", xml)
            xml = re.sub(r"<w:tab\b[^>]*/?>", "\t", xml)
            xml = re.sub(r"<w:cr\b[^>]*/?>", "\n", xml)
            text = re.sub(r"<[^>]+>", "", xml)
            for a, b in _XML_ESCAPES:
                text = text.replace(a, b)
            chunks.append(text)
    full = "\n".join(chunks)
    full = re.sub(r"[ \t\u3000]+", " ", full)
    full = re.sub(r"\n{3,}", "\n\n", full).strip()
    return {
        "page_count": 1,
        "pages": [{"index": 0, "text": full, "image_base64": None, "width": 0, "height": 0}],
    }


def main():
    ap = argparse.ArgumentParser(description="PDF/DOCX 内容提取（#118）")
    ap.add_argument("--kind", choices=["pdf", "docx"], required=True)
    ap.add_argument("--file", required=True, help="本地文件路径（由 Node 侧下载落盘）")
    ap.add_argument("--min-text", type=int, default=DEFAULT_MIN_TEXT,
                    help="单页文字少于此值视为扫描页（渲染交 OCR）")
    ap.add_argument("--scale", type=float, default=DEFAULT_SCALE, help="扫描页渲染倍率")
    ap.add_argument("--text-only", action="store_true",
                    help="只抽文字层，不渲染扫描页（网盘资料库检索用，省内存）")
    ap.add_argument("--max-pages", type=int, default=0,
                    help="最多处理前 N 页（0=全部）；整本书抽正文时用来兜住极端大文件")
    ap.add_argument("--start-page", type=int, default=0,
                    help="0 基起始页；答案裁剪只渲染增量页时用，避免重复渲染前 N 页")
    ap.add_argument("--render-all", action="store_true",
                    help="D-261：每页都渲染整页图（批处理用，不取文字层）")
    ap.add_argument("--render-dir", default="",
                    help="D-261：渲染图落盘目录（配合 --render-all；只回 image_path 不回 base64）")
    ap.add_argument("--image-format", choices=["png", "jpeg"], default="png",
                    help="D-261：--render-all 的图片格式（默认 png）")
    ap.add_argument("--image-quality", type=int, default=90,
                    help="D-261：jpeg 质量（1-100，默认 90）")
    args = ap.parse_args()

    if not os.path.isfile(args.file):
        _emit_error(f"文件不存在: {args.file}")
        sys.exit(2)
    try:
        if args.kind == "pdf":
            out = extract_pdf(args.file, args.min_text, args.scale, args.text_only, args.max_pages, args.start_page,
                              args.render_all, args.render_dir, args.image_format, args.image_quality)
        else:
            out = extract_docx(args.file)
        _emit(out)
    except Exception as e:
        _emit_error(f"{type(e).__name__}: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
