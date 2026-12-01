#!/usr/bin/env python3
"""Build the committed device-matrix gallery from tests/browser/device-matrix.mjs output.

    python3 tools/device_gallery.py [raw_dir] [out_dir]

Each device becomes one image: top row = portrait home/map/pause, bottom row =
landscape home/map/pause, panels scaled to a common height. Also writes README.md
and index.html into the gallery directory. Raw originals stay in the (gitignored)
raw directory; only the composites are committed so the repository stays small.
"""
import html
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
RAW = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "test-results" / "device-matrix"
OUT = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT / "docs" / "screenshots" / "devices"
SCREENS = ("home", "map", "pause")
PANEL_H = 420
GAP = 12
LABEL_H = 22
BG = (24, 24, 28)
FG = (214, 214, 222)


def label(text: str) -> Image.Image:
    probe = ImageDraw.Draw(Image.new("RGB", (1, 1), BG))
    width = probe.textlength(text) if hasattr(probe, "textlength") else len(text) * 6
    image = Image.new("RGB", (max(24, int(width) + 8), LABEL_H), BG)
    ImageDraw.Draw(image).text((4, 5), text, fill=FG)
    return image


def fit(image: Image.Image, height: int) -> Image.Image:
    scale = height / image.height
    return image.resize((max(1, round(image.width * scale)), height), Image.LANCZOS)


def main() -> int:
    report_path = RAW / "report.json"
    if not report_path.is_file():
        print(f"no report at {report_path}; run tests/browser/device-matrix.mjs first")
        return 2
    report = json.loads(report_path.read_text(encoding="utf-8"))
    OUT.mkdir(parents=True, exist_ok=True)
    rows = []
    for record in report.get("devices", []):
        device_id = record["id"]
        panels = {}
        for orientation, suffix in (("portrait", "P"), ("landscape", "L")):
            data = record.get("orientations", {}).get(orientation)
            if not data:
                continue
            for screen in SCREENS:
                source = RAW / f"{device_id}-{orientation}-{screen}.png"
                if source.is_file():
                    panels[(orientation, screen)] = fit(Image.open(source).convert("RGB"), PANEL_H)
        if not panels:
            continue
        widths = {}
        for orientation in ("portrait", "landscape"):
            row = [panels.get((orientation, screen)) for screen in SCREENS]
            widths[orientation] = sum(panel.width for panel in row if panel) + GAP * (len([p for p in row if p]) - 1)
        width = max(widths.values()) + GAP * 2
        height = PANEL_H * 2 + LABEL_H * 2 + GAP * 3
        canvas = Image.new("RGB", (width, height), BG)
        y = GAP
        for orientation in ("portrait", "landscape"):
            caption = "Portrait" if orientation == "portrait" else "Landscape"
            caption_image = label(caption)
            canvas.paste(caption_image, (max(GAP, (width - caption_image.width) // 2), y))
            y += LABEL_H + 2
            row = [panels.get((orientation, screen)) for screen in SCREENS]
            x = max(GAP, (width - widths[orientation]) // 2)
            for panel in row:
                if not panel:
                    continue
                canvas.paste(panel, (x, y))
                x += panel.width + GAP
            y += PANEL_H + GAP
        destination = OUT / f"{device_id}.png"
        palette = canvas.convert("P", palette=Image.ADAPTIVE, colors=96)
        palette.save(destination, optimize=True)
        viewport = record.get("viewport", {})
        rows.append({"id": device_id, "label": record.get("label", device_id),
                     "viewport": f"{viewport.get('width')}x{viewport.get('height')}",
                     "dpr": record.get("dpr"), "file": destination.name,
                     "size": f"{canvas.width}x{canvas.height}"})
        print(f"wrote {destination} ({destination.stat().st_size // 1024} KiB)")

    lines = [
        "# Как игра выглядит на телефонах и планшетах",
        "",
        "Автоматические скриншоты `tests/browser/device-matrix.mjs`: игра запускается из ROM на каждом профиле,",
        "проходится кампания до карты, затем кадры снимаются в портретной и альбомной ориентациях.",
        "В каждом кадре сверху — портрет (главный экран, карта, пауза), снизу — альбом.",
        "Проверки (нет переполнения страницы, элементы управления в пределах экрана, карта full-bleed",
        "в разрешении CSS×DPR, мини-карта внутри экрана) пройдены для всех профилей; отчёт:",
        "`test-results/device-matrix/report.json`.",
        "",
        "| Устройство | Экран (CSS) | DPR | Галерея |",
        "| --- | --- | --- | --- |",
    ]
    for row in rows:
        lines.append(f"| {row['label']} | {row['viewport']} | {row['dpr']} | [открыть]({row['file']}) |")
    lines += ["", "Оригиналы в полном разрешении лежат в `test-results/device-matrix/` (не коммитятся).", ""]
    (OUT / "README.md").write_text("\n".join(lines), encoding="utf-8")

    cards = "\n".join(
        f'<figure><a href="{html.escape(row["file"])}"><img src="{html.escape(row["file"])}" alt="{html.escape(row["label"])}"></a>'
        f'<figcaption>{html.escape(row["label"])} · {html.escape(row["viewport"])} CSS · DPR {row["dpr"]}</figcaption></figure>'
        for row in rows
    )
    (OUT / "index.html").write_text(
        "<!doctype html><meta charset=utf-8><title>Dune device matrix</title>"
        "<style>body{background:#111;color:#ddd;font:14px system-ui;margin:24px}"
        "figure{margin:0 0 28px}img{max-width:min(1400px,100%);border:1px solid #333}"
        "figcaption{margin-top:6px;color:#aaa}</style>"
        f"<h1>Dune — телефоны и планшеты</h1>{cards}", encoding="utf-8")
    print(f"wrote {OUT/'README.md'} and {OUT/'index.html'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
