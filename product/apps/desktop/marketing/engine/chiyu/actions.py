"""실행 목록 — 광고 후보표를 '오늘 무엇을 할지'로 바꾼다.

왜 한 모듈인가
    진입갭 순위 · 저가 묶음 · 클릭률 상위 · 저경쟁 — 네 개의 기능처럼 보이지만
    실측해 보니 **전부 같은 97개 풀의 서로 다른 정렬**이었다. 따로 만들면 같은
    필터가 네 벌로 갈라진다. 렌즈로 묶는다.

    입력은 항상 `adscore.build()` 의 결과다. 그 함수가 노이즈 제외 · 표본 하한 ·
    클릭률 기준선을 이미 적용했으므로 여기서 다시 판정하지 않는다.

⚠️ 이 모듈이 지켜야 하는 실측 사실 (2026-08-21)
    ① 클릭률은 검색량 200회 미만에서 못 믿는다 → `adscore.CTR_MIN_VOLUME`
       이미 걸러져 '추정'으로 표시돼 있다. **'추정'을 근거로 순위를 매기지 않는다.**
    ② 노출광고수 `0` 은 '경쟁자 없음'이 아니라 **'신호 없음'**이다.
       실측 1,406/1,819 가 0 이다. 저경쟁 판정에서 **반드시 제외**한다 (#014 함정).
    ③ 최소노출입찰가 70원짜리는 '공짜 자리'가 아니라 **아무도 안 사는 자리**다.
       개별 검색량이 20~30회다. 낱개로 팔지 말고 **묶음으로 제시**한다.
"""

from __future__ import annotations

import pandas as pd

# 저가로 볼 상한. 실측상 최소가 25% 분위가 2,030원이라 500원이면 확실한 하위권이다.
CHEAP_BID = 500

# 진입갭이 이 배수 이상이면 "1등은 못 사도 노출은 산다"가 성립한다.
GAP_MEANINGFUL = 5.0

# 광고 노출수 신호가 유효한 범위. 0 은 신호 없음이라 제외한다 (위 ② 참고).
THIN_ADS = (1, 3)


def _measured(d: pd.DataFrame) -> pd.DataFrame:
    """클릭률이 실측인 것만. 추정치로 순위를 매기지 않기 위해 쓴다."""
    # 기기별로 나눈 뒤 한쪽이 비면 열이 하나도 없는 빈 DataFrame이 올 수 있다.
    # 또한 옛 리포트에는 이 표식 열 자체가 없다. 둘 다 "실측"으로 간주하면
    # 안 되므로 결과를 비운다.
    if d.empty or "클릭률추정" not in d.columns:
        return d.head(0)
    return d[d["클릭률추정"] != "추정"]



# 🔴 `top` 기본값을 없앤다 (2026-08-26).
#
#    화면에 「더 보기」를 붙이고 나서야 드러났다 — 9번(저경쟁)은 조건을 통과한
#    것이 **39개**인데 `top=20` 이 절반을 잘라 버리고 있었다. 그 20은 근거가
#    있는 숫자가 아니라 "표에 이 정도만 보이면 되겠지"였다.
#
#    **조건으로 거르는 것과 개수로 자르는 것은 다르다.**
#    조건(`GAP_MEANINGFUL`·`_measured`·`THIN_ADS`)은 뜻이 있으니 그대로 두고,
#    개수 자르기만 없앤다. 화면이 몇 개를 먼저 보여줄지는 화면이 정한다.


def entry_gap(d: pd.DataFrame, top: int | None = None) -> pd.DataFrame:
    """진입갭 순위표 — 1위 노출가 ÷ 최소 진입가.

    갭이 크다 = 이 자리는 비싸 보이지만 **들어가는 것 자체는 싸다**.
    """
    if d.empty:
        return d
    g = d[d["진입갭"] >= GAP_MEANINGFUL].copy()
    g["절감액"] = (g["예상CPC"] - g["진입가"]).astype(int)
    g["한줄"] = g.apply(
        lambda r: f"1등은 {int(r['예상CPC']):,}원인데 {int(r['진입가']):,}원이면 보입니다"
                  f" ({r['진입갭']:.0f}배 차이)", axis=1)
    g = g.sort_values("진입갭", ascending=False)
    return g.head(top) if top else g


def cheap_bundle(d: pd.DataFrame, max_bid: int = CHEAP_BID,
                 useful_volume: int = 100) -> dict:
    """저가 키워드 묶음 — 낱개로는 작지만 합치면 성립하는가?

    🔴 여기서 한 번 과장할 뻔했다 (2026-08-21). "15개를 월 900원에 켤 수 있고
    10.7명이 들어온다"고 낼 뻔했는데, 실제로는 **큰 것 4개가 그 10.7명을 거의 다
    만들고 있었다.** 최소가 70원짜리들은 월 검색이 20~30회라서
    30 x 1.2% = **월 0.36 클릭**이다. 켜도 아무 일도 일어나지 않는다.

    그래서 묶음을 둘로 갈라서 돌려준다.
      `works`  검색량 useful_volume 이상 — 실제로 유입이 생기는 것
      `token`  그 미만 — **월 1명도 안 들어온다.** 비용이 0에 가까우니 켜 두는 건
               자유지만 성과로 세지 않는다
    """
    if d.empty:
        return {"n": 0, "works": d, "token": d, "reach": 0, "cost": 0,
                "max_bid": max_bid, "floor": useful_volume}

    b = d[d["진입가"] <= max_bid].sort_values("총검색량", ascending=False).copy()
    works = b[b["총검색량"] >= useful_volume]
    token = b[b["총검색량"] < useful_volume]
    return {
        "n": len(b),
        "works": works,
        "token": token,
        "volume": int(works["총검색량"].sum()),
        "reach": round(float(works["기대유입"].sum()), 1),
        "cost": int(works["월최대비용"].sum()),
        "token_reach": round(float(token["기대유입"].sum()), 1),
        "max_bid": max_bid,
        "floor": useful_volume,
    }


def ctr_top(d: pd.DataFrame, top: int | None = None) -> pd.DataFrame:
    """클릭률 상위 — **표본이 충분한 것만**.

    이 함수가 `_measured()` 를 쓰는 이유가 이 파일의 핵심이다. 표본 하한이 없으면
    상위가 전부 '월 18회 검색에 클릭 2회 = 11%' 같은 것으로 채워진다.
    """
    m = _measured(d)
    if m.empty:
        return m
    r = m.sort_values("클릭률", ascending=False)
    r = (r.head(top) if top else r).copy()
    r["한줄"] = r.apply(
        lambda x: f"월 {int(x['총검색량']):,}회 검색 중 {x['클릭률']:.1f}%가 광고를 누릅니다"
                  f" (평균 1.2%)", axis=1)
    return r


def thin_competition(d: pd.DataFrame, top: int | None = None) -> pd.DataFrame:
    """광고가 적게 붙은 자리 — 노출광고수 1~3개.

    ⚠️ 0개를 넣지 않는다. 실측 1,819개 중 1,406개가 0인데, 이건 '경쟁자 없음'이
    아니라 네이버가 값을 안 준 것이다. 0을 포함하면 #014 와 같은 사고가 난다
    (백분위가 뒤집혀 광고 하나 없는 804개가 '황금 구간'으로 분류됐다).
    """
    if d.empty or "노출광고수" not in d:
        return d.head(0)
    n = pd.to_numeric(d["노출광고수"], errors="coerce")
    lo, hi = THIN_ADS
    t = d[(n >= lo) & (n <= hi)].copy()
    t = t.sort_values("기대유입", ascending=False)
    return t.head(top) if top else t


def budget_split(d: pd.DataFrame, budget: int) -> dict:
    """월 광고비를 키워드별로 나눈다.

    🔴 첫 판은 틀렸다 (2026-08-21). 월최대비용에 **비례 배분**했더니 비싼 키워드에
    돈이 몰리고 클릭은 적게 나왔다 — 가족요양급여 73,000원에 3.1클릭 vs
    온열질환산재 1,200원에 10.0클릭. 예산 배분에서 비례는 효율을 역행시킨다.

    그래서 **클릭당 단가가 싼 것부터 상한까지 채우고 다음으로 넘어간다**(greedy).

    ⚠️ 돈이 남는 것이 정상이다. 검색량이 상한이라 **넣고 싶어도 못 넣는다.**
    남은 돈을 억지로 배분하지 않고 '더 넣을 곳 없음'으로 그대로 돌려준다.
    이 프로젝트에서 이 값 자체가 발견이다 — 광고에 쓸 수 있는 돈에는 천장이 있다.
    """
    if d.empty or budget <= 0:
        return {"rows": [], "spent": 0, "left": budget, "reach": 0,
                "budget": budget, "ceiling": 0}

    # 싼 순서. 같은 값이면 유입이 큰 쪽 먼저.
    order = d.sort_values(["진입가", "기대유입"], ascending=[True, False])

    rows, left = [], budget
    for _, r in order.iterrows():
        if left <= 0:
            break
        bid = max(int(r["진입가"]), 1)
        cap = int(r["월최대비용"]) or bid          # 상한이 0으로 반올림된 것 방어
        give = min(cap, left)
        if give < bid:                              # 클릭 한 번 값도 안 되면 건너뛴다
            continue
        clicks = round(give / bid, 1)
        rows.append({
            "키워드": r["키워드"],
            "배분액": give,
            "진입가": bid,
            "예상클릭": clicks,
            "근거": f"월 {int(r['총검색량']):,}회 검색 · 클릭당 {bid:,}원"
                    + ("" if r["클릭률추정"] == "추정" else f" · 실측 클릭률 {r['클릭률']:.1f}%"),
        })
        left -= give

    # 배분은 싼 순으로 결정하되, 보여줄 때는 금액 큰 순이어야 실행이 된다.
    rows.sort(key=lambda x: -x["배분액"])

    return {
        "rows": rows,
        "spent": budget - left,
        "left": left,
        "reach": round(sum(x["예상클릭"] for x in rows), 1),
        "budget": budget,
        "ceiling": int(d["월최대비용"].sum()),   # 이 시장이 소화할 수 있는 광고비 총액
    }
