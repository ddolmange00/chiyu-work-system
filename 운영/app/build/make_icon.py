"""치유 운영 대시보드 앱 아이콘 생성."""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent
MASTER = 1024
PAD = 72
TILE = MASTER - PAD * 2
RADIUS = int(TILE * 0.22)

# 대시보드 CSS --accent / --accent-2
GREEN_TOP = (28, 100, 73, 255)       # #1c6449
GREEN_BOT = (16, 58, 44, 255)        # #103a2c
GREEN_RIM = (74, 156, 120, 90)       # 얇은 가장자리
INK = (255, 255, 255, 255)
INK_SOFT = (232, 241, 235, 230)


def lerp(a, b, t):
    return tuple(int(x + (y - x) * t) for x, y in zip(a, b))


def rounded_mask(size, radius, scale=4):
    s = size * scale
    r = radius * scale
    m = Image.new("L", (s, s), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, s - 1, s - 1), r, fill=255)
    return m.resize((size, size), Image.Resampling.LANCZOS)


def vertical_gradient(size, top, bot):
    img = Image.new("RGBA", (size, size))
    px = img.load()
    for y in range(size):
        c = lerp(top, bot, y / (size - 1))
        for x in range(size):
            px[x, y] = c
    return img


def draw_icon(size: int) -> Image.Image:
    """size는 최종 한 변. 내부는 항상 1024 마스터를 그린 뒤 축소."""
    scale = MASTER / 1024
    canvas = Image.new("RGBA", (MASTER, MASTER), (0, 0, 0, 0))

    tile = vertical_gradient(TILE, GREEN_TOP, GREEN_BOT)
    mask = rounded_mask(TILE, RADIUS)
    tile.putalpha(mask)

    # 위쪽 하이라이트 — 타일 안쪽에만
    highlight = Image.new("RGBA", (TILE, TILE), (0, 0, 0, 0))
    hg = ImageDraw.Draw(highlight)
    hg.rounded_rectangle(
        (8, 8, TILE - 9, TILE * 0.42),
        RADIUS - 8,
        fill=(255, 255, 255, 22),
    )
    highlight = highlight.filter(ImageFilter.GaussianBlur(18))
    tile = Image.alpha_composite(tile, highlight)

    # 가장자리 림
    rim = Image.new("RGBA", (TILE, TILE), (0, 0, 0, 0))
    rd = ImageDraw.Draw(rim)
    rd.rounded_rectangle((3, 3, TILE - 4, TILE - 4), RADIUS - 2, outline=GREEN_RIM, width=3)
    tile = Image.alpha_composite(tile, rim)

    # 차트 영역
    chart = Image.new("RGBA", (TILE, TILE), (0, 0, 0, 0))
    d = ImageDraw.Draw(chart)

    left, right = 156, TILE - 156
    bottom = TILE - 168
    top = 168
    heights = [0.32, 0.52, 0.74, 1.0]
    n = len(heights)
    gap = 28
    bar_w = int((right - left - gap * (n - 1)) / n)
    bar_r = 18

    xs = []
    ys = []
    for i, h in enumerate(heights):
        x0 = left + i * (bar_w + gap)
        x1 = x0 + bar_w
        y0 = int(bottom - (bottom - top) * h)
        d.rounded_rectangle((x0, y0, x1, bottom), bar_r, fill=INK)
        xs.append((x0 + x1) / 2)
        ys.append(y0 + 10)

    # 상승 추세선
    pts = list(zip(xs, ys))
    d.line(pts, fill=INK_SOFT, width=14, joint="curve")
    # 끝점 점
    r = 16
    cx, cy = pts[-1]
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(180, 230, 200, 255))
    d.ellipse((cx - 8, cy - 8, cx + 8, cy + 8), fill=INK)

    tile = Image.alpha_composite(tile, chart)
    canvas.paste(tile, (PAD, PAD), tile)

    if size != MASTER:
        canvas = canvas.resize((size, size), Image.Resampling.LANCZOS)
    return canvas


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    master = draw_icon(MASTER)
    master.save(OUT / "icon-1024.png")
    draw_icon(512).save(OUT / "icon-512.png")
    draw_icon(256).save(OUT / "icon.png")

    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    ico_images = [draw_icon(s) for s in ico_sizes]
    ico_images[-1].save(
        OUT / "icon.ico",
        format="ICO",
        sizes=[(s, s) for s in ico_sizes],
        append_images=ico_images[:-1],
    )
    print("wrote", OUT / "icon.png")
    print("wrote", OUT / "icon.ico")


if __name__ == "__main__":
    main()
