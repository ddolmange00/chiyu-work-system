"""광고-블로그 괴리 지표 — 주력 채널(블로그 자연검색)의 경쟁도를 잰다.

왜 필요한가
    검색광고 API 가 주는 '경쟁정도'는 **광고 입찰 경쟁**이다. 우리 주력은
    블로그 자연검색인데 그 경쟁도를 재는 지표가 없었다. 게다가 검색량이 있는
    키워드의 89%가 '높음'이라 변별력도 없다.

무엇을 재는가
    광고 축   = 예상 CPC        (시장이 이 키워드에 매긴 가격)
    블로그 축 = 블로그 문서수    (이미 누가 썼는가)

    두 축의 백분위 차이가 클수록 "돈은 되는데 글은 비어 있는" 구간이다.

한계 — 반드시 함께 읽어야 한다 (2026-08-15 실측)
    · 블로그 total 은 토큰 매칭이라 "이 키워드를 노린 글 수"가 아니다.
      완전일치(따옴표) 검색도 지원하지 않는다. **절대값으로 해석하면 안 된다.**
      백분위(상대 순위)로만 쓴다.
    · 검색량 미공개 + 광고 없음 구간(롱테일의 78%)에서는 광고 축이 죽어 있어
      이 지표가 작동하지 않는다. 그 구간은 다른 축으로 판별해야 한다.
    · 공백 유무는 값에 영향이 없다(실측 배율 x1.0). 띄어쓰기 복원 불필요.

    ▼ 2026-08-22 추가. 아래 셋은 앞의 셋보다 무겁다 — 이 지표로 **예산을 배분하려면**
      반드시 먼저 읽어야 한다.

    · **백분위는 넘겨받은 표 안에서 계산된다.** 같은 키워드라도 어느 시트에 담겨
      있느냐에 따라 다른 백분위가 나온다. `pipeline` 이 추천표와 롱테일표에 각각
      `attach()` 를 부르면 **같은 키워드가 한쪽에서는 황금, 다른 쪽에서는 함정**이
      된다(실측 재현됨). → `build_scale()` 로 척도를 한 번만 만들어 두 표에 함께
      넘겨야 한다. 척도를 안 넘기면 이 표 안에서만 유효한 값이 나오고,
      `척도범위` 열에 그 사실이 기록된다.

    · **CPC 축과 노출광고수 축은 서로 다른 자를 쓴다.** CPC 는 검색량 상위 N개만
      조회되므로 CPC 축 ≈ 머리, 노출광고수 축 ≈ 꼬리다. 두 백분위를 한 열에 섞어
      하나의 중앙값과 비교하면, 비교되는 것은 키워드가 아니라 **어느 축으로
      쟀는가**가 된다. → 두 축은 각자의 무리 안에서만 사분면을 나눈다.

    · **중앙값으로 자르면 황금 구간이 항상 약 25% 나온다.** 구성상 그렇게 된다.
      즉 이 지표는 **"여기엔 할 만한 게 없다"를 출력할 수 없다.** 사람이 읽고
      고르는 목록으로는 괜찮지만, 자동 예산 배분의 유일한 근거로는 부족하다.
      → `channel.py` 는 절대 기준(원 단위 CPC 하한 등)을 함께 요구한다.
"""

from __future__ import annotations

import logging
from typing import Callable

import pandas as pd

log = logging.getLogger(__name__)

# 사분면 라벨. 순서가 곧 우선순위다.
GOLD = "1_황금(광고高·블로그低)"
RED = "2_레드오션(둘다高)"
TRAP = "3_함정(둘다低)"
LOW = "4_저수익(광고低·블로그高)"

QUADRANT_NOTE = {
    GOLD: "돈은 되는데 글이 없다 — 콘텐츠 1순위",
    RED: "양쪽 다 포화 — 회피",
    TRAP: "아무도 안 하는 데는 이유가 있을 수 있음 — 별도 근거 필요",
    LOW: "글은 많은데 돈이 안 붙음",
}


# 조회 상한. 키워드 1개당 1회 호출이고 0.2초 간격이라 시간이 선형으로 는다.
# 실측 기준 추천 223 + 롱테일 1,087 = 1,310개(약 4분 30초)라 여유가 있지만,
# 어휘를 늘리면 수천 개로 불어날 수 있어 상한을 둔다.
# 상한에 걸리면 몇 개가 빠졌는지 반드시 알린다 (조용히 자르면 '전수 조사'로 읽힌다).
MAX_LOOKUPS = 2500


def collect_doc_counts(
    keywords: list[str],
    client,
    progress: Callable[[str], None] | None = None,
    limit: int = MAX_LOOKUPS,
) -> dict[str, int | None]:
    """키워드별 블로그 문서수를 수집한다. 실패는 None (0건과 구분)."""
    say = progress or (lambda m: None)
    unique = list(dict.fromkeys(str(k) for k in keywords if k))
    dropped = 0
    if len(unique) > limit:
        dropped = len(unique) - limit
        unique = unique[:limit]

    say(f"\n[블로그 문서수] {len(unique):,}개 조회 중... (예상 {len(unique)*0.21/60:.1f}분)")
    if dropped:
        say(f"  ! 상한 {limit:,}개를 넘어 {dropped:,}개는 조회하지 않았습니다.")
        say(f"    (전수가 필요하면 divergence.MAX_LOOKUPS 를 올리세요)")

    counts = client.doc_counts(unique, kind="blog", progress=say)
    ok = sum(1 for v in counts.values() if v is not None)
    say(f"  수집 완료 {ok:,}/{len(unique):,}")
    return counts


# 동점이 이 비율을 넘는 축에는 백분위를 쓰지 않는다.
#
# #014 의 교훈이 "동점이 과반인 축에는 백분위를 쓰지 말 것"이었는데, 그때는
# `depth > 0` 으로 0 만 걸러내는 절반만 구현됐다. 0 을 뺀 뒤에도 노출광고수는
# 0~10 정수에 중위 7 로 뭉쳐 있어, 남은 최빈값 덩어리가 하나의 백분위로 붕괴한다.
# 그 값이 중앙값이 되면 `a >= ad_med` 가 덩어리 전체를 '광고 高' 로 뒤집는다.
# 실측: depth==7 인 408행의 광고백분위가 전부 50.0 → 판정된 것의 67.5%가 '高'.
TIE_RATIO = 0.20

# 동점 판정을 적용할 최소 표본. 이것이 없으면 **정상 분포가 오탐된다.**
#
# 값이 3개뿐이면 전부 서로 달라도 각각이 33%를 차지한다. 비율만 보면 동점
# 과다로 걸리지만 실제로는 동점이 하나도 없다. 자체 검증에서 실제로 잡힌 오탐이다.
# 막으려는 것은 "최빈값 **덩어리**가 하나의 백분위로 붕괴하는 것"이므로,
# 덩어리라고 부를 수 있는 크기(2개 이상)와 비율이 의미를 갖는 표본 수를 함께 본다.
TIE_MIN_N = 10


class Scale:
    """백분위 척도. **한 번 만들어 여러 표에 같은 자를 쓴다.**

    `attach()` 가 표마다 따로 계산하면 같은 키워드가 표에 따라 다르게 분류된다.
    이 객체는 그 자를 밖으로 꺼내 공유 가능하게 만든 것이다.
    """

    def __init__(self, cpc: dict, depth: dict, blog: dict,
                 med: dict, tie: dict, n: dict, label: str):
        self.cpc, self.depth, self.blog = cpc, depth, blog
        self.med, self.tie, self.n = med, tie, n
        self.label = label

    def __repr__(self) -> str:
        묶음 = " · ".join(f"{k} {v:,}개" + ("(동점과다)" if self.tie.get(k) else "")
                          for k, v in self.n.items())
        return f"<Scale {self.label}: {묶음}>"


def _ranks(series: pd.Series, keys: pd.Series) -> tuple[dict, float, bool]:
    """백분위 사전 · 중앙값 · 동점과다 여부."""
    ok = series.notna()
    if not ok.any():
        return {}, float("nan"), False
    vals = series[ok]
    최빈수 = int(vals.value_counts().iloc[0]) if len(vals) else 0
    동점과다 = (len(vals) >= TIE_MIN_N          # 비율이 의미를 갖는 표본인가
                and 최빈수 >= 2                  # 실제로 동점인가
                and 최빈수 / len(vals) > TIE_RATIO)
    rank = vals.rank(pct=True) * 100
    return dict(zip(keys[ok], rank)), float(rank.median()), 동점과다


def build_scale(df: pd.DataFrame, counts: dict[str, int | None],
                label: str = "전체") -> Scale:
    """백분위 척도를 만든다. **모든 후보를 담은 하나의 표**로 부를 것.

    추천표와 롱테일표를 각각 넘기면 안 된다 — 그러면 자가 두 개가 된다.
    `pandas.concat([추천, 롱테일]).drop_duplicates("키워드")` 처럼 합쳐서 넘긴다.
    """
    if df is None or df.empty:
        return Scale({}, {}, {}, {}, {}, {}, label)

    kw = df["키워드"].astype(str)
    blog = pd.to_numeric(df["키워드"].map(counts), errors="coerce")
    cpc = pd.to_numeric(df.get("예상CPC"), errors="coerce")
    depth = pd.to_numeric(df.get("노출광고수"), errors="coerce")
    depth = depth.where(depth > 0)      # 0 = 신호 없음. #014

    c_r, c_m, c_t = _ranks(cpc, kw)
    d_r, d_m, d_t = _ranks(depth, kw)
    b_r, b_m, b_t = _ranks(blog, kw)
    return Scale(c_r, d_r, b_r,
                 {"cpc": c_m, "depth": d_m, "blog": b_m},
                 {"cpc": c_t, "depth": d_t, "blog": b_t},
                 {"cpc": len(c_r), "depth": len(d_r), "blog": len(b_r)},
                 label)


def attach(df: pd.DataFrame, counts: dict[str, int | None],
           scale: Scale | None = None) -> pd.DataFrame:
    """블로그 문서수 열을 붙이고 백분위·괴리도·사분면을 계산한다.

    Args:
        scale: `build_scale()` 로 만든 공유 척도. **주는 것이 맞다.**
            생략하면 이 표 안에서만 유효한 자를 임시로 만들고, 그 사실을
            `척도범위` 열에 남긴다. 여러 표를 만들 때 생략하면 같은 키워드가
            표마다 다르게 분류된다.

    광고 축은 CPC 를 우선 쓰고, 없으면 노출광고수로 대체한다.
    CPC 는 상위 N개만 조회하는 설계라 롱테일에서는 대부분 비어 있기 때문이다.
    **두 축은 서로 비교되지 않는다** — 각자의 무리 안에서만 사분면을 나눈다.
    """
    if df.empty:
        return df

    공유 = scale is not None
    sc = scale or build_scale(df, counts, label="이 표 안에서만")

    out = df.copy()
    out["블로그문서수"] = out["키워드"].map(counts)
    out["척도범위"] = sc.label if 공유 else "🔴 이 표 안에서만 (다른 표와 비교 불가)"

    blog = pd.to_numeric(out["블로그문서수"], errors="coerce")
    cpc = pd.to_numeric(out.get("예상CPC"), errors="coerce")
    depth = pd.to_numeric(out.get("노출광고수"), errors="coerce")

    # 광고 축: CPC 가 있으면 CPC, 없으면 노출광고수.
    #
    # ⚠️ 노출광고수가 0이면 판정하지 않는다.
    #    0 은 "광고가 하나도 안 붙었다" = **시장 신호가 없다**는 뜻이지
    #    "광고 경쟁이 낮다"가 아니다. 그런데 rank(pct=True) 는 동점을 평균
    #    순위로 처리하기 때문에, 0 이 85%를 차지하면 그 평균 백분위가 중앙값
    #    근처에 놓이고 `>=` 비교에서 전부 '광고 高'로 뒤집힌다.
    #    실측(2026-08-15): 이 처리를 안 했더니 광고 0개짜리 804개가
    #    '황금 구간(광고비가 몰리는 곳)'으로 분류됐다. 정반대 결론이다.
    kw = out["키워드"].astype(str)
    use_cpc = cpc.notna() & kw.isin(sc.cpc)
    use_depth = ~use_cpc & depth.notna() & (depth > 0) & kw.isin(sc.depth)

    # 🔴 동점이 과다한 축은 **순위를 매기지 않는다.** #014 의 교훈을 끝까지 적용한다.
    #    0 을 빼는 것만으로는 부족했다 — 남은 최빈값 덩어리가 그대로 한쪽으로 뒤집힌다.
    if sc.tie.get("cpc"):
        use_cpc = pd.Series(False, index=out.index)
    if sc.tie.get("depth"):
        use_depth = pd.Series(False, index=out.index)

    out["광고축기준"] = ""
    out.loc[use_cpc, "광고축기준"] = "CPC"
    out.loc[use_depth, "광고축기준"] = "노출광고수"
    out.loc[~use_cpc & ~use_depth, "광고축기준"] = "판정불가(광고신호 없음)"
    if sc.tie.get("depth"):
        out.loc[~use_cpc & depth.notna() & (depth > 0), "광고축기준"] = \
            "판정불가(노출광고수 동점 과다)"
    out.loc[blog.isna(), "광고축기준"] = "판정불가(문서수 없음)"

    ad_rank = pd.Series(pd.NA, index=out.index, dtype="Float64")
    ad_rank.loc[use_cpc] = kw[use_cpc].map(sc.cpc)
    ad_rank.loc[use_depth] = kw[use_depth].map(sc.depth)

    blog_rank = pd.Series(pd.NA, index=out.index, dtype="Float64")
    if not sc.tie.get("blog"):
        있음 = blog.notna() & kw.isin(sc.blog)
        blog_rank.loc[있음] = kw[있음].map(sc.blog)

    out["광고백분위"] = ad_rank.round(1)
    out["블로그백분위"] = blog_rank.round(1)

    # 🔴 괴리도는 **같은 축으로 잰 것끼리만** 뺀다.
    #    CPC 백분위(머리 무리)에서 블로그 백분위(전체 무리)를 빼면, 나오는 값은
    #    키워드의 성질이 아니라 "어느 무리에 속했는가"다. 축별로 열을 나눈다.
    out["괴리도_CPC"] = (ad_rank.where(use_cpc) - blog_rank).round(1)
    out["괴리도_노출광고수"] = (ad_rank.where(use_depth) - blog_rank).round(1)
    # 기존 소비자 호환용. 축이 다른 값이 한 열에 섞이므로 **정렬·비교 금지**.
    out["괴리도"] = (ad_rank - blog_rank).round(1)

    # 🔴 사분면도 **축별 무리 안에서** 나눈다. 중앙값을 공유하면 축이 섞인다.
    quad = []
    for i, (a, b) in enumerate(zip(ad_rank, blog_rank)):
        if pd.isna(a) or pd.isna(b):
            quad.append("")
            continue
        축 = "cpc" if use_cpc.iloc[i] else "depth"
        ad_med, blog_med = sc.med.get(축), sc.med.get("blog")
        if ad_med is None or blog_med is None or pd.isna(ad_med) or pd.isna(blog_med):
            quad.append("")
            continue
        hi_ad, lo_blog = a >= ad_med, b < blog_med
        quad.append(GOLD if (hi_ad and lo_blog) else
                    RED if hi_ad else
                    TRAP if lo_blog else LOW)
    out["사분면"] = quad
    return out


def summary_rows(df: pd.DataFrame) -> list[tuple[str, str]]:
    """요약 시트에 넣을 사분면 분포 + 황금 구간 상위."""
    if df.empty or "사분면" not in df.columns:
        return []
    judged = df[df["사분면"] != ""]
    if judged.empty:
        return []

    skipped = len(df) - len(judged)
    rows: list[tuple[str, str]] = [
        ("", ""),
        ("── 광고-블로그 괴리 (주력 채널 경쟁도) ──", ""),
        ("판정 대상", f"{len(judged):,}개 / 전체 {len(df):,}개"),
    ]
    if skipped:
        rows.append(
            ("판정 제외", f"{skipped:,}개 — 광고가 하나도 안 붙어 시장 신호가 없는 키워드입니다. "
                          "'경쟁이 없다'가 아니라 '판단할 근거가 없다'는 뜻입니다.")
        )
    for label in (GOLD, RED, TRAP, LOW):
        n = int((judged["사분면"] == label).sum())
        rows.append((label, f"{n:,}개 — {QUADRANT_NOTE[label]}"))

    gold = judged[judged["사분면"] == GOLD].nlargest(10, "괴리도")
    if not gold.empty:
        rows += [("", ""), ("── 황금 구간 TOP 10 (콘텐츠 1순위) ──", "")]
        for _, r in gold.iterrows():
            blog = r["블로그문서수"]
            cpc = r.get("예상CPC")
            price = f"CPC {int(cpc):,}원" if pd.notna(cpc) else f"광고 {int(r.get('노출광고수', 0))}개"
            rows.append((r["키워드"], f"{price} / 블로그 {int(blog):,}건"))

    rows += [
        ("", ""),
        ("[해석 주의]", "블로그 문서수는 토큰 매칭 결과라 절대값이 아니라 상대 순위로만 읽습니다."),
        ("", "광고·검색량 신호가 모두 없는 키워드는 판정에서 제외했습니다."),
    ]
    return rows
