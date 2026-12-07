"""Thumbnail indexes of exact saved browser screenshots; originals stay intact."""
import json
import math
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

folder = Path(sys.argv[1]).resolve()
report = json.loads((folder / "report.json").read_text(encoding="utf-8"))
groups = {}
for row in report["results"]:
    key = f'{row.get("scope", "shell")}-{row.get("width", "unknown")}'
    entries = groups.setdefault(key, [])
    if row.get("screenshot"):
        entries.append((row.get("route", row.get("case", "capture")), Path(row["screenshot"])))
    for action in row.get("actions", []):
        if action.get("screenshot"):
            entries.append((row.get("route", "") + " / " + action["selector"], Path(action["screenshot"])))

font = ImageFont.truetype("C:/Windows/Fonts/arial.ttf", 12)
outputs = []
for key, entries in groups.items():
    mobile = "-390" in key
    cell_w, cell_h, columns = 280, 430 if mobile else 245, 4
    for page in range(math.ceil(len(entries) / 24)):
        batch = entries[page * 24:(page + 1) * 24]
        sheet = Image.new("RGB", (columns * cell_w, math.ceil(len(batch) / columns) * cell_h), "#e8ecf1")
        draw = ImageDraw.Draw(sheet)
        for index, (label, file) in enumerate(batch):
            image = Image.open(file).convert("RGB")
            image.thumbnail((cell_w - 12, cell_h - 40), Image.Resampling.LANCZOS)
            x, y = (index % columns) * cell_w, (index // columns) * cell_h
            draw.text((x + 6, y + 3), label[:43], fill="#0b1017", font=font)
            draw.text((x + 6, y + 18), file.name[:43], fill="#394959", font=font)
            sheet.paste(image, (x + (cell_w - image.width) // 2, y + 35))
        target = folder / f"index-{key}-{page + 1:02}.jpg"
        sheet.save(target, quality=90)
        outputs.append(str(target))
print(json.dumps({"contactSheets": outputs, "originalsUnchanged": True}))
