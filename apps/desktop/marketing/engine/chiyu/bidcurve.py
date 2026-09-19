"""CPC 상한 곡선 — "상한을 얼마로 잡으면 몇 개가 켜지고 얼마가 드나".

왜 만들었나
    `adpush.MAX_BID` 3,000원은 2026-08-21 에 **손으로 세 점을 재서** 정했다.

        | 상한 | 통과 | 상위 20개 월최대비용 |
        |---:|---:|---:|
        | 500원 | 15개(15%) | 900원 |
        | 3,000원 | 54개(56%) | 34,300원 |
        | 5,000원 | 76개(78%) | 334,700원 ← MAX_MONTH_COST 초과 |

    문제는 **3,000원과 5,000원 사이가 비어 있다는 것**이다. 3,000원에서는 월
    34,300원만 쓰고 예산 10만원 중 65,700원이 남는다. 5,000원으로 올리면 33만원이
    되어 3배 초과한다. 그 사이 어딘가에 **예산을 꽉 채우는 지점**이 있는데
    측정된 적이 없다.

    이 모듈은 그 구간을 촘촘히 훑는다. 새 API 호출이 없다 — 이미 수집한
    광고 후보표(`adscore.build()` 결과)를 상한만 바꿔가며 다시 세는 것뿐이다.

무엇을 세는가 — 두 가지를 구분한다
    **통과 수**   : 진입가가 상한 이하인 키워드 수 (등록 가능 후보)
    **월최대비용**: 그 키워드들을 **몇 개까지 켜느냐**에 따라 달라진다

    기존 표의 "월최대비용"은 *상위 20개*(MAX_KEYWORDS) 기준이었다. 그런데
    `hidden.py`(미공개 롱테일 독점)는 20개가 아니라 **전부 켜는 것**이 전략이라
    같은 상한이라도 비용이 완전히 다르다. 그래서 `limit` 을 인자로 받아
    **어느 기준의 곡선인지 항상 명시**한다.

⚠️ 한계 — 이 곡선은 상한선이지 예상치가 아니다
    `월최대비용`은 `adscore.build()` 에서 **검색량 × 클릭률 × 진입가**로 계산된다.
    즉 "그 키워드가 만들 수 있는 클릭을 **한 건도 빠짐없이 전부 받았을 때**"의
    비용이다. 실제 소진은 이보다 훨씬 적다 — 예산·노출순위·경쟁 때문에 그 상한까지
    가지 않는다.

    따라서 이 표를 보고 "이만큼 쓰겠구나"로 읽으면 **과대평가**다.
    "최악의 경우에도 이 이상은 안 나간다"로 읽어야 맞다.
"""

from __future__ import annotations

import pandas as pd

from . import adpush, frames

# 훑을 상한 구간. 기존 실측(500/3,000/5,000)의 빈 곳을 메우는 것이 목적이라
# 3,000~5,000 사이를 촘촘하게 둔다.
DEFAULT_STEPS = (500, 1_000, 1_500, 2_000, 2_500, 3_000,
                 3_500, 4_000, 4_500, 5_000, 7_000, 10_000)


def scan(adtbl: pd.DataFrame,
         steps: tuple[int, ...] = DEFAULT_STEPS,
         limit: int | None = None,
         budget: int | None = None) -> pd.DataFrame:
    """상한별로 (통과 수, 월최대비용, 예산 대비)를 계산한다.

    Args:
        adtbl: `adscore.build()` 결과. `진입가`·`월최대비용` 열이 필요하다.
        steps: 훑을 상한값들.
        limit: 몇 개까지 켠다고 가정할지. `None` 이면 **전부**.
               기존 실측 표와 비교하려면 `limit=adpush.MAX_KEYWORDS`(20)로 준다.
        budget: 비교 기준 예산. 생략하면 `adpush.month_ceiling()`.

    Returns:
        상한 오름차순 DataFrame. 아무것도 못 세면 빈 DataFrame.
    """
    # 🔴 기본값을 함수 안에서 푼다 (2026-08-23). 인자 자리에 `adpush.bid_ceiling()`
    #    을 쓰면 **import 시점의 값이 굳어서** `.env` 변경이 반영되지 않는다.
    if budget is None:
        budget = adpush.month_ceiling()

    if adtbl is None or adtbl.empty:
        return pd.DataFrame(columns=["상한", "통과", "통과율", "월최대비용",
                                     "예산대비", "예산초과"])

    bid = frames.num(adtbl, "진입가")
    cost = frames.num(adtbl, "월최대비용")
    ok = bid.notna() & (bid > 0)
    if not ok.any():
        return pd.DataFrame(columns=["상한", "통과", "통과율", "월최대비용",
                                     "예산대비", "예산초과"])

    bid, cost = bid[ok], cost[ok].fillna(0)
    total = len(bid)
    # 비용이 큰 것부터 켠다고 가정한다 — limit 이 걸렸을 때 **비용을 과소평가하지
    # 않기 위해서**다. 실제 등록 순서(가성비순)와는 다르지만, 상한선을 재는 것이
    # 목적이므로 보수적인 쪽을 택한다.
    order = cost.sort_values(ascending=False).index

    rows = []
    for cap in steps:
        passed = bid.index[bid <= cap]
        if limit is None:
            picked = passed
        else:
            # 통과한 것 중 비용 상위 limit 개
            picked = [i for i in order if i in set(passed)][:limit]
        month = int(cost.loc[picked].sum()) if len(picked) else 0
        rows.append({
            "상한": int(cap),
            "통과": len(passed),
            "통과율": round(len(passed) / total * 100, 1),
            "월최대비용": month,
            "예산대비": round(month / budget * 100, 1) if budget else 0.0,
            "예산초과": month > budget,
        })
    return pd.DataFrame(rows)


def recommend(curve: pd.DataFrame, budget: int | None = None,
              safety: float = 0.9) -> dict:
    """예산을 넘지 않으면서 가장 많이 켜지는 상한을 고른다.

    `safety` 는 상한선 계산의 과대평가를 감안한 여유가 아니라, **반대로** 계산이
    과소평가일 가능성에 대비한 여유다. 월최대비용은 상한선이므로 보통은 넉넉하지만,
    키워드가 추가되면 곡선이 위로 움직인다. 기본 0.9 는 그 이동분이다.

    Returns:
        {"상한": int, "통과": int, "월최대비용": int, "사유": str}
        후보가 없으면 상한 None.
    """
    # 🔴 기본값을 함수 안에서 푼다 (2026-08-23). 인자 자리에 `adpush.bid_ceiling()`
    #    을 쓰면 **import 시점의 값이 굳어서** `.env` 변경이 반영되지 않는다.
    if budget is None:
        budget = adpush.month_ceiling()

    if curve is None or curve.empty:
        return {"상한": None, "통과": 0, "월최대비용": 0,
                "사유": "광고 후보가 없어 곡선을 그릴 수 없습니다."}

    ceiling = budget * safety
    fits = curve[curve["월최대비용"] <= ceiling]
    if fits.empty:
        lowest = curve.iloc[0]
        return {
            "상한": int(lowest["상한"]),
            "통과": int(lowest["통과"]),
            "월최대비용": int(lowest["월최대비용"]),
            "사유": (f"가장 낮은 상한 {int(lowest['상한']):,}원조차 예산의 "
                     f"{lowest['예산대비']}% 입니다. 예산을 올리거나 켤 개수를 줄여야 합니다."),
        }

    best = fits.sort_values(["통과", "상한"], ascending=[False, True]).iloc[0]
    return {
        "상한": int(best["상한"]),
        "통과": int(best["통과"]),
        "월최대비용": int(best["월최대비용"]),
        "사유": (f"예산 {budget:,}원의 {best['예산대비']}% 로 "
                 f"{int(best['통과'])}개를 켤 수 있습니다."),
    }


def as_card(curve: pd.DataFrame, current_cap: int | None = None,
            budget: int | None = None) -> dict:
    """#15 결정 카드용 — 표에서 줄 하나 고르기.

    마케팅 용어를 쓰지 않는다. "CPC", "입찰가" 대신 "클릭 한 번 최대 금액".
    """
    # 🔴 기본값을 함수 안에서 푼다 (2026-08-23). 인자 자리에 `adpush.bid_ceiling()`
    #    을 쓰면 **import 시점의 값이 굳어서** `.env` 변경이 반영되지 않는다.
    if current_cap is None:
        current_cap = adpush.bid_ceiling()
    if budget is None:
        budget = adpush.month_ceiling()

    rec = recommend(curve, budget=budget)
    if curve is None or curve.empty or rec["상한"] is None:
        return {"종류": "cpc상한", "가능": False,
                "제목": "광고 단가 상한을 정할 수 없습니다",
                "사유": rec["사유"]}

    # 현재값 · 추천값 · 예산초과 시작점만 보여준다. 12줄을 다 보여주면 못 고른다.
    keep = {current_cap, rec["상한"]}
    over = curve[curve["예산초과"]]
    if not over.empty:
        keep.add(int(over.iloc[0]["상한"]))
    shown = curve[curve["상한"].isin(keep)].sort_values("상한")

    옵션 = []
    for _, r in shown.iterrows():
        표시 = f"{int(r['상한']):,}원 → {int(r['통과'])}개 · 월 최대 {int(r['월최대비용']):,}원"
        꼬리 = []
        if int(r["상한"]) == current_cap:
            꼬리.append("현재")
        if int(r["상한"]) == rec["상한"]:
            꼬리.append("추천")
        if r["예산초과"]:
            꼬리.append("⚠️ 예산 초과")
        # `표시` 는 리포트(opspanel)가 한 줄로 쓰는 완성 문장이라 그대로 둔다.
        # 콘솔은 꼬리를 글자가 아니라 뱃지로 그리므로 본문과 꼬리를 따로 받는다 —
        # 안 그러면 「⚠️ 예산 초과」를 글자로 한 번, 테두리로 또 한 번 말한다.
        옵션.append({"값": int(r["상한"]),
                     "표시": 표시 + (f"  ({' · '.join(꼬리)})" if 꼬리 else ""),
                     "본문": 표시,
                     "꼬리": [t.replace("⚠️ ", "") for t in 꼬리],
                     "예산초과": bool(r["예산초과"])})

    return {
        "종류": "cpc상한",
        "가능": True,
        "제목": "클릭 한 번에 낼 최대 금액을 정해주세요",
        "설명": (f"지금은 {current_cap:,}원입니다. 올리면 켤 수 있는 키워드가 늘고, "
                 f"월 비용도 늘어납니다."),
        "옵션": 옵션,
        "추천": rec["상한"],
        # 「표의」가 아니라 「위」다. 콘솔 카드에는 표가 없고 버튼만 있다.
        "한계": ("위 금액은 '최악의 경우에도 이 이상은 안 나간다'는 상한선입니다. "
                 "실제로는 이보다 적게 씁니다."),
    }
