"""첨부된 치유 심볼을 앱·바탕화면·렌더러 공통 아이콘으로 만든다.

원본은 흰 배경으로 전달될 수 있으므로 둥근 사각형 바깥의 흰색을 투명하게
처리한다. 결과물은 기존 코드가 참조하는 파일명을 유지해 한 브랜드 자산을
여러 화면에서 다시 그리지 않도록 한다.
"""

from pathlib import Path
from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "apps" / "desktop" / "assets"
SOURCE = ASSETS / "brand-source-chiyu.png"


def find_dark_bounds(image: Image.Image) -> tuple[int, int, int, int]:
    rgb = image.convert("RGB")
    pixels = rgb.load()
    xs: list[int] = []
    ys: list[int] = []
    for y in range(rgb.height):
        for x in range(rgb.width):
            if min(pixels[x, y]) < 225:
                xs.append(x)
                ys.append(y)
    if not xs:
        raise RuntimeError("첨부 로고에서 심볼 영역을 찾지 못했습니다.")
    return min(xs), min(ys), max(xs) + 1, max(ys) + 1


def inside_rounded_square(x: float, y: float, side: float, radius: float) -> bool:
    if radius <= x <= side - radius or radius <= y <= side - radius:
        return True
    cx = radius if x < radius else side - radius
    cy = radius if y < radius else side - radius
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2


def build_mark() -> Image.Image:
    source = Image.open(SOURCE).convert("RGBA")
    left, top, right, bottom = find_dark_bounds(source)
    side = max(right - left, bottom - top)
    center_x = (left + right) / 2
    center_y = (top + bottom) / 2
    x0 = round(center_x - side / 2)
    y0 = round(center_y - side / 2)
    crop = source.crop((x0, y0, x0 + side, y0 + side))

    # 원본의 흰 바탕과 심볼 안쪽의 흰 선을 구분한다. 둥근 사각형 안쪽은
    # 모두 보존하고, 바깥 모서리의 흰색만 투명하게 만든다.
    pixels = crop.load()
    radius = side * 0.23
    edge_margin = 4
    for y in range(side):
        for x in range(side):
            r, g, b, _ = pixels[x, y]
            inner_side = side - edge_margin * 2
            inside = inside_rounded_square(
                x + 0.5 - edge_margin,
                y + 0.5 - edge_margin,
                inner_side,
                max(radius - edge_margin, 0),
            )
            if not inside:
                # 리사이즈 때 흰색 RGB가 가장자리에 번지지 않도록 투명 픽셀의
                # RGB도 심볼 배경색으로 맞춘다.
                pixels[x, y] = (22, 82, 70, 0)

    return crop.resize((256, 256), Image.Resampling.LANCZOS)


def main() -> None:
    if not SOURCE.exists():
        raise FileNotFoundError(f"원본 로고가 없습니다: {SOURCE}")
    mark = build_mark()
    png_paths = [
        ASSETS / "brand-seal-chiyu.png",
        ASSETS / "brand-mark-chiyu.png",
        ASSETS / "icon-chiyu.png",
        ASSETS / "icon.png",
    ]
    for target in png_paths:
        mark.save(target, format="PNG", optimize=True)

    ico_paths = [
        ASSETS / "brand-seal-chiyu.ico",
        ASSETS / "brand-mark-chiyu.ico",
        ASSETS / "icon-chiyu.ico",
        ASSETS / "icon.ico",
    ]
    for target in ico_paths:
        mark.save(target, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])

    print(f"치유 브랜드 마크 생성: {mark.size[0]}x{mark.size[1]}")
    for target in [*png_paths, *ico_paths]:
        print(f"  {target}")


if __name__ == "__main__":
    main()
