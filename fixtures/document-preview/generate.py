"""Synthetic local preview samples; run with python-docx, openpyxl, python-pptx, reportlab, pypdf."""
from pathlib import Path
from docx import Document
from openpyxl import Workbook
from pptx import Presentation
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
import os
from pypdf import PdfReader, PdfWriter
from PIL import Image, ImageDraw

root = Path(__file__).parent
text = '中文资料预览：方案与验收'
doc = Document()
doc.add_heading(text, 0)
doc.add_paragraph('第一段：只读预览，不执行链接和脚本。')
table = doc.add_table(rows=2, cols=2)
table.cell(0, 0).text = '项目'
table.cell(0, 1).text = '结果'
table.cell(1, 0).text = '中文'
table.cell(1, 1).text = '通过'
doc.save(root / 'sample.docx')

book = Workbook()
sheet = book.active
sheet.title = '销售汇总'
sheet.append(['合并标题', None, '备注'])
sheet.merge_cells('A1:B1')
sheet.append(['项目', '数量', '公式无缓存'])
sheet.append(['中文商品', 12, '=SUM(B3:B3)'])
sheet.append(['<script>alert(1)</script>', 3, None])
book.create_sheet('第二张表').append(['第二工作表', '独立内容'])
book.save(root / 'sample.xlsx')

slides = Presentation()
for title, body in [(text, '第一张幻灯片'), ('第二页', '第二张幻灯片中文正文')]:
    slide = slides.slides.add_slide(slides.slide_layouts[1])
    slide.shapes.title.text = title
    slide.placeholders[1].text = body
slides.save(root / 'sample.pptx')

pdfmetrics.registerFont(TTFont('FixtureChinese', os.environ['PREVIEW_FIXTURE_FONT']))
pdf = canvas.Canvas(str(root / 'sample.pdf'), invariant=1)
for page in range(1, 3):
    pdf.setFont('FixtureChinese', 16)
    pdf.drawString(50, 760, text)
    pdf.drawString(50, 720, f'第 {page} 页：中文文本内容')
    pdf.showPage()
pdf.save()
writer = PdfWriter()
writer.append(PdfReader(root / 'sample.pdf'))
writer.encrypt('fixture-password')
writer.write(root / 'encrypted.pdf')
image = Image.new('RGB', (300, 100), 'white')
ImageDraw.Draw(image).text((15, 30), 'Scanned page - image only', fill='black')
pdf = canvas.Canvas(str(root / 'scanned.pdf'), invariant=1)
pdf.drawInlineImage(image, 50, 600, 300, 100)
pdf.save()
