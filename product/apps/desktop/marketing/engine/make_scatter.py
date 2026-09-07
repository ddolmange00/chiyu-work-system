"""광고-블로그 괴리 사분면 산점도 (보고서·요약본용).

읽는 법
    x축 = 블로그 문서수(로그).  오른쪽일수록 이미 쓴 글이 많다.
    y축 = 예상 CPC.             위쪽일수록 광고비가 몰린다 = 시장이 검증한 가치.
    좌상단 = 돈은 되는데 글은 비어 있는 구간 = 우리 자리.

주의
    블로그 문서수는 토큰 매칭 기반이라 "이 키워드를 노린 글 수"가 아니다.
    절대값이 아니라 상대 위치로만 읽어야 한다. 축 라벨에 명시한다.
"""

from __future__ import annotations

import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.font_manager as fm
import matplotlib.pyplot as plt
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from chiyu.scoring import classify  # noqa: E402
from chiyu.seeds import Vocabulary  # noqa: E402
from chiyu.paths import output_dir  # noqa: E402

ROOT = Path(__file__).resolve().parent
ARCHIVE = output_dir()
SRC = ARCHIVE / "괴리검증_추천223.xlsx"
OUT = ARCHIVE / "괴리사분면.png"

INK = "#1A1F1D"
MUTED = "#5E6763"
GOLD = "#1F5D4C"
RED = "#A03A28"
GREY = "#B8C0BB"


def pick_font() -> str:
    for name in ("Malgun Gothic", "NanumGothic", "AppleGothic", "Noto Sans KR"):
        try:
            fm.findfont(fm.FontProperties(family=name), fallback_to_default=False)
            return name
        except Exception:
            continue
    return "DejaVu Sans"


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    font = pick_font()
    plt.rcParams["font.family"] = font
    plt.rcParams["axes.unicode_minus"] = False

    vocab = Vocabulary.load()
    d = pd.read_excel(SRC, sheet_name="괴리분석")
    d["유효"] = [classify(str(k), vocab).relevant for k in d["키워드"]]
    d = d[d["유효"]].copy()

    cpc_med = d["예상CPC"].median()
    blog_med = d["블로그문서수"].median()
    d["황금"] = (d["예상CPC"] >= cpc_med) & (d["블로그문서수"] < blog_med)
    d["레드"] = (d["예상CPC"] >= cpc_med) & (d["블로그문서수"] >= blog_med)

    fig, ax = plt.subplots(figsize=(11.5, 7.6), dpi=170)
    fig.patch.set_facecolor("white")
    ax.set_facecolor("white")

    # 황금 사분면(좌상단)만 음영. 좌하단은 '함정'이므로 같이 칠하면 오해를 부른다.
    ymax = d["예상CPC"].max() * 1.08
    ax.add_patch(plt.Rectangle(
        (d["블로그문서수"].min() * 0.5, cpc_med),
        blog_med - d["블로그문서수"].min() * 0.5, ymax - cpc_med,
        color=GOLD, alpha=0.055, zorder=0, lw=0))
    ax.axhline(cpc_med, color=MUTED, lw=0.9, ls="--", zorder=1)
    ax.axvline(blog_med, color=MUTED, lw=0.9, ls="--", zorder=1)

    size = (d["총검색량"].clip(upper=1500) ** 0.5) * 3.2 + 14

    others = d[~d["황금"] & ~d["레드"]]
    ax.scatter(others["블로그문서수"], others["예상CPC"],
               s=size[others.index], c=GREY, alpha=0.55,
               edgecolors="white", linewidths=0.6, zorder=2)
    red = d[d["레드"]]
    ax.scatter(red["블로그문서수"], red["예상CPC"],
               s=size[red.index], c=RED, alpha=0.42,
               edgecolors="white", linewidths=0.6, zorder=3)
    gold = d[d["황금"]]
    ax.scatter(gold["블로그문서수"], gold["예상CPC"],
               s=size[gold.index], c=GOLD, alpha=0.9,
               edgecolors="white", linewidths=0.9, zorder=4)

    # 황금 구간 라벨. 겹침을 막으려고 y 순으로 정렬한 뒤 최소 간격을 강제하고,
    # 지시선으로 원래 점과 이어 준다.
    labeled = gold.nlargest(11, "괴리도").sort_values("예상CPC", ascending=False)
    gap = (ymax - cpc_med) * 0.062
    prev_y = None
    for _, r in labeled.iterrows():
        ly = r["예상CPC"]
        if prev_y is not None and prev_y - ly < gap:
            ly = prev_y - gap
        prev_y = ly
        ax.annotate(
            str(r["키워드"]),
            xy=(r["블로그문서수"], r["예상CPC"]),
            xytext=(r["블로그문서수"] * 1.18, ly),
            fontsize=8.4, color=INK, zorder=6,
            va="center", ha="left",
            arrowprops=dict(arrowstyle="-", color=GOLD, lw=0.7,
                            alpha=0.55, shrinkA=0, shrinkB=3),
        )

    ax.set_xscale("log")
    ax.set_ylim(-400, ymax)
    ax.set_xlabel("블로그 문서수 (로그) — 오른쪽일수록 이미 쓴 글이 많다   ※상대 비교용",
                  fontsize=10, color=MUTED, labelpad=9)
    ax.set_ylabel("예상 CPC (원) — 위쪽일수록 광고비가 몰린다", fontsize=10,
                  color=MUTED, labelpad=9)
    ax.set_title("광고비는 몰리는데 블로그 글은 비어 있는 구간",
                 fontsize=15.5, color=INK, pad=15, loc="left", fontweight="bold")

    ax.text(0.012, 0.965,
            f"■ 황금 {len(gold)}개 — 돈은 되는데 글이 없다",
            transform=ax.transAxes, fontsize=9.6, color=GOLD, fontweight="bold")
    ax.text(0.012, 0.925,
            f"■ 레드오션 {len(red)}개 — 양쪽 다 포화, 회피",
            transform=ax.transAxes, fontsize=9.6, color=RED)
    ax.text(0.99, 0.02,
            f"기준선: CPC 중앙값 {cpc_med:,.0f}원 · 블로그 중앙값 {blog_med:,.0f}건\n"
            f"점 크기 = 월간 검색량 · 대상 {len(d)}개 (오탐 정제 후) · 2026-08-15 실측",
            transform=ax.transAxes, fontsize=8, color=MUTED,
            ha="right", va="bottom", linespacing=1.6)

    for s in ("top", "right"):
        ax.spines[s].set_visible(False)
    for s in ("left", "bottom"):
        ax.spines[s].set_color(GREY)
    ax.tick_params(colors=MUTED, labelsize=9)
    ax.grid(True, alpha=0.13, lw=0.7)

    fig.tight_layout()
    fig.savefig(OUT, bbox_inches="tight", facecolor="white")
    print(f"저장: {OUT}")
    print(f"  대상 {len(d)}개 · 황금 {len(gold)} · 레드오션 {len(red)}")
    print(f"  폰트: {font}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
