"""Generate the .pptx fixture used by scripts/render-ppt.ts.

    /tmp/pptxenv/bin/python scripts/make-sample-pptx.py test-fixtures/sample.pptx
"""
import sys
from pptx import Presentation
from pptx.util import Inches, Pt, Emu
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR

out = sys.argv[1] if len(sys.argv) > 1 else "test-fixtures/sample.pptx"
prs = Presentation()
prs.slide_width = Inches(13.333)
prs.slide_height = Inches(7.5)

blank = prs.slide_layouts[6]

# 1 — title slide, big centred text
s = prs.slides.add_slide(prs.slide_layouts[0])
s.shapes.title.text = "Rasterpress Sample Deck"
s.placeholders[1].text = "PPTX → PDF, entirely in the browser"

# 2 — bullets with mixed runs
s = prs.slides.add_slide(blank)
tb = s.shapes.add_textbox(Inches(0.8), Inches(0.6), Inches(11.5), Inches(5.6))
tf = tb.text_frame
tf.word_wrap = True
p = tf.paragraphs[0]
p.text = "Why it works"
p.font.size = Pt(36)
p.font.bold = True
p.font.color.rgb = RGBColor(0xFF, 0x4A, 0x1C)
for i, line in enumerate([
    "Files never leave the device",
    "Unlimited pages, no watermarks",
    "Print-grade 216 DPI output",
]):
    para = tf.add_paragraph()
    para.text = line
    para.level = 1
    para.font.size = Pt(22)
    para.space_after = Pt(10)
    run = para.add_run()
    run.text = f"  ({i + 1})"
    run.font.size = Pt(16)
    run.font.italic = True
    run.font.color.rgb = RGBColor(0x88, 0x88, 0x88)

# 3 — shapes
s = prs.slides.add_slide(blank)
from pptx.enum.shapes import MSO_SHAPE
for i, (shape, x, y, w, h, color) in enumerate([
    (MSO_SHAPE.ROUNDED_RECTANGLE, 0.8, 1.2, 3.2, 1.6, RGBColor(0x44, 0x72, 0xC4)),
    (MSO_SHAPE.OVAL, 4.6, 1.2, 2.4, 2.4, RGBColor(0xED, 0x7D, 0x31)),
    (MSO_SHAPE.ISOSCELES_TRIANGLE, 7.6, 1.2, 2.6, 2.2, RGBColor(0x70, 0xAD, 0x47)),
    (MSO_SHAPE.RIGHT_ARROW, 0.8, 3.8, 4.4, 1.2, RGBColor(0x7F, 0x7F, 0x7F)),
]):
    sp = s.shapes.add_shape(shape, Inches(x), Inches(y), Inches(w), Inches(h))
    sp.fill.solid()
    sp.fill.fore_color.rgb = color
    sp.line.color.rgb = RGBColor(0x1B, 0x18, 0x13)
    sp.line.width = Pt(1.5)
    sp.text_frame.text = shape.name.replace("_", " ").title()
    sp.text_frame.paragraphs[0].font.size = Pt(16)
    sp.text_frame.paragraphs[0].font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
    sp.text_frame.vertical_anchor = MSO_ANCHOR.MIDDLE
    sp.text_frame.paragraphs[0].alignment = PP_ALIGN.CENTER

# 4 — table
s = prs.slides.add_slide(blank)
rows, cols = 4, 3
tbl = s.shapes.add_table(rows, cols, Inches(1.2), Inches(1.6), Inches(10.5), Inches(3.2)).table
heads = ["Format", "Best for", "Size"]
body = [
    ["JPG", "Sharing & docs", "small"],
    ["PNG", "Lossless pages", "large"],
    ["WebP", "Web publishing", "smallest"],
]
for c, h in enumerate(heads):
    tbl.cell(0, c).text = h
    tbl.cell(0, c).text_frame.paragraphs[0].font.bold = True
    tbl.cell(0, c).text_frame.paragraphs[0].font.size = Pt(20)
for r, row in enumerate(body, start=1):
    for c, v in enumerate(row):
        tbl.cell(r, c).text = v
        tbl.cell(r, c).text_frame.paragraphs[0].font.size = Pt(16)

# 5 — picture + rotation + transparency
s = prs.slides.add_slide(blank)
import struct, zlib
def png(path, w, h, rgba):
    def chunk(t, d):
        c = t + d
        return struct.pack(">I", len(d)) + c + struct.pack(">I", zlib.crc32(c))
    raw = b"".join(b"\x00" + bytes(rgba) * w for _ in range(h))
    data = chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")
    open(path, "wb").write(b"\x89PNG\r\n\x1a\n" + data)
png("/tmp/tile.png", 220, 140, [0x1B, 0x18, 0x13, 255])
pic = s.shapes.add_picture("/tmp/tile.png", Inches(1.0), Inches(1.4), Inches(5), Inches(3.2))
pic.rotation = 8
tb = s.shapes.add_textbox(Inches(6.6), Inches(1.4), Inches(6), Inches(3))
tb.text_frame.text = "Rotated picture, a colour block behind it, and right-aligned copy."
tb.text_frame.paragraphs[0].alignment = PP_ALIGN.RIGHT
tb.text_frame.paragraphs[0].font.size = Pt(24)

bar = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(0), Inches(6.4), prs.slide_width, Inches(1.1))
bar.fill.solid()
bar.fill.fore_color.rgb = RGBColor(0xFF, 0x4A, 0x1C)
bar.line.fill.background()
bar.text_frame.text = "Footer band, centred white text"
bar.text_frame.paragraphs[0].font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
bar.text_frame.paragraphs[0].alignment = PP_ALIGN.CENTER

prs.save(out)
print("wrote", out, len(prs.slides.__iter__.__self__._sldIdLst), "slides")
