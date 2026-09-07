"""광고 가성비 — "1만원 쓰면 몇 명이 들어오나".

왜 다시 만들었나
    처음에는 **예상CPC** 로 싸다/비싸다를 판단했다. 그런데 예상CPC 는 **1위 노출가**다.
    실제로 광고를 켜는 데 드는 돈은 **최소노출입찰가**이고, 둘의 차이가 극단적이다.

      우울증산재불승인 : 최소 70원 / 1위 5,900원   (84배)
      뇌졸중산재       : 최소 70원 / 1위 9,340원   (133배)
      추락사고산재     : 최소 70원 / 1위 8,950원   (128배)

    즉 **70원이면 노출이 시작되는 키워드**를 8,990원짜리로 보고 걸러내고 있었다.

전환 신호로 무엇을 쓰나
    네이버가 주는 **모바일 클릭률 실측치**를 쓴다. "검색 결과를 보고 실제로 누른다"는
    가장 직접적인 전환 신호다.

    🔴 다만 2026-08-21 에 **표본 하한을 걸었다.** 처음에는 일산산재노무사 20.69% 같은
    값을 상위로 뽑았는데, 그 키워드는 **월 검색이 20회**다. 20.69% 는 "20회 중 4회"라는
    뜻이고 통계적으로 아무 의미가 없다. 자세한 근거는 CTR_MIN_VOLUME 주석 참고.

⚠️ 검색의도 가중치는 근거가 약하다 — 정직하게 남긴다
    우리는 불승인 계열에 x1.40 을 주고 있는데, 실측 클릭률로는 뒷받침되지 않는다.
      1_최우선 1.59% / 2_실행 1.64% / 4_기타 1.37%  (거의 차이 없음)
    다만 **CPC 는 확실히 다르다** — 1_최우선 2,410원 vs 4_기타 5,430원.
    그래서 "불승인은 전환이 높다"가 아니라 **"불승인은 싸다"** 로만 주장한다.
    (표본이 7개뿐이라 단정하지 않는다. 상담기록이 쌓이면 재검증한다)
"""

from __future__ import annotations

import numpy as np
import pandas as pd

# 🔴 클릭률은 검색량이 작으면 못 믿는다 (2026-08-21 실측으로 확인)
#
#   값이 66.67%(2/3) · 33.34%(1/3) · 25%(1/4) · 16.67%(1/6) 처럼 **깨끗한 유리수**로
#   나온다. 클릭 실수가 한 자릿수라는 뜻이다. 검색량 구간별 중앙값:
#
#       ~19회(미공개) 11.81%  |  20~50회 3.08%  |  51~200회 1.60%
#       201~1000회     1.15%  |  1000회+  0.94%
#
#   작을수록 체계적으로 부풀려진다 — 12.6배. 신호가 아니라 소표본 잡음이다.
#   따라서 검색량이 이 하한 미만이면 클릭률을 **'없음'으로 취급**한다.
#   (하한 100회부터 중앙값이 1.2%대로 안정된다. 보수적으로 200회를 쓴다)
CTR_MIN_VOLUME = 200

# 클릭률이 없는 키워드에 쓸 기본값. 신뢰 구간(검색량 200회 이상 72개)의 중앙값이다.
# ⚠️ 이전 값 1.52 는 부풀려진 소표본까지 포함한 중앙값이라 기준선이 높았다.
FALLBACK_CTR = 1.2
BUDGET_UNIT = 10_000        # "1만원 쓰면 몇 명"
MIN_BID_FLOOR = 70          # 네이버 최소 입찰가

# 상담 의도가 없는 검색어. 광고를 켜도 전환되지 않는다.
#   공단·판정위원회 = 기관 찾기 / 양식·서식·신청서 = 다운로드 / 등급표 = 조회
AD_NOISE = ("근로복지공단", "산재보험공단", "판정위원회", "양식", "서식", "신청서",
            "계산기", "등급표", "장애등급", "병원", "지사", "가입", "요율",
            "보험료", "조사표", "홈페이지", "고객센터", "전화번호")


def _ctr(df: pd.DataFrame, device: str | None = None) -> tuple[pd.Series, pd.Series]:
    """모바일 우선, 없으면 PC, 둘 다 없으면 중앙값. 추정 여부를 함께 돌려준다.

    Args:
        device: `"PC"` 또는 `"모바일"` 을 주면 **그 기기 열만** 쓴다.
            안 주면 예전대로 뭉갠다.

    ⚠️ 검색량이 CTR_MIN_VOLUME 미만이면 값이 있어도 버린다. 분모가 한 자릿수라
    비율이 무의미하다. 버린 것은 '추정'으로 표시되어 판정에서 중립이 된다.

    🔴 **기본값(뭉개기)은 기기별 분리가 아니다.** PC 클릭률은 모바일의 1/8
       이라(0.15% vs 0.96%, 2026-08-27 실측) 뭉개면 PC 값이 들어간 소수 행이
       실제보다 나쁘게 보인다. 클릭의 89%가 모바일이므로 기본값은 그대로 두되,
       기기별 화면은 `device` 를 넘겨 **그 기기 열만** 보게 한다.
    """
    mo = pd.to_numeric(df.get("모바일클릭률"), errors="coerce")
    pc = pd.to_numeric(df.get("PC클릭률"), errors="coerce")
    vol = pd.to_numeric(df.get("총검색량"), errors="coerce")

    if device == "PC":
        ctr = pc.where(pc > 0)
    elif device == "모바일":
        ctr = mo.where(mo > 0)
    else:
        ctr = mo.where(mo > 0, pc.where(pc > 0))
    ctr = ctr.where(vol >= CTR_MIN_VOLUME)      # 표본 부족 → 없는 값으로
    estimated = ctr.isna()
    return ctr.fillna(FALLBACK_CTR), estimated


def _prepare(df: pd.DataFrame, device: str | None = None) -> pd.DataFrame:
    """`build` 와 `ctr_rejected` 가 공유하는 앞단.

    🔴 두 함수가 같은 필터를 각자 적으면 언젠가 어긋난다. 어긋나면 화면의
       "통과 N개 + 탈락 M개"가 전체와 안 맞는데, **틀린 걸 알아채기 어렵다.**
    """
    if df.empty:
        return df
    d = df.copy()
    d["최소노출입찰가"] = pd.to_numeric(d.get("최소노출입찰가"), errors="coerce")
    d["예상CPC"] = pd.to_numeric(d.get("예상CPC"), errors="coerce")
    d["총검색량"] = pd.to_numeric(d["총검색량"], errors="coerce")

    real = d.get("검색량비고").isna() | (d.get("검색량비고") == "")
    noise = d["키워드"].astype(str).str.contains("|".join(AD_NOISE), na=False)
    d = d[real & ~noise & d["최소노출입찰가"].notna() & d["총검색량"].notna()].copy()
    if d.empty:
        return d
    ctr, est = _ctr(d, device)
    d["클릭률"] = ctr.round(2)
    d["클릭률추정"] = np.where(est, "추정", "")
    d["_통과"] = est | (ctr >= FALLBACK_CTR)
    return d


def ctr_rejected(df: pd.DataFrame, budget: int = BUDGET_UNIT,
                 device: str | None = None) -> pd.DataFrame:
    """클릭률 하한에 걸려 `build()` 에서 빠진 것들.

    ## 왜 따로 내나 (2026-08-26)

    `build()` 는 실측 클릭률이 평균(1.2%) 미만이면 뺀다. 그런데 그 클릭률은
    **남들이 이미 광고를 켜본 성적**이다. 남이 문구를 못 써서 안 눌렸을 수도,
    엉뚱한 검색어에 켜서 그럴 수도 있다. **"이 자리가 나쁘다"의 증거로는
    완전하지 않다.**

    실제로 이 필터는 한 번 역방향으로 작동한 적이 있다(2026-08-21) — 검색량을
    안 보고 잘라서 오히려 큰 키워드가 잘려나갔다.

    그래서 **버리지 않고 따로 낸다.** 다만 근거가 약하다는 것을 이름에 박는다.
    채택은 사무소가 한다(설계 원칙 1).

    ⚠️ 여기 있는 것이 "좋다"는 뜻이 **아니다.** "나쁘다고 단정할 근거가
       약하다"는 뜻이다. 둘은 다르다.
    """
    d = _prepare(df, device)
    if d.empty or "_통과" not in d.columns:
        return d
    out = d[~d["_통과"]].copy()
    if out.empty:
        return out
    bid = out["최소노출입찰가"].clip(lower=MIN_BID_FLOOR)
    out["진입가"] = bid.astype(int)
    out["진입갭"] = (out["예상CPC"] / bid).round(1)
    ceiling = out["총검색량"] * out["클릭률"] / 100
    out["기대유입"] = np.minimum(budget / bid, ceiling).round(1)
    out["월최대비용"] = (ceiling * bid).round(-2).astype(int)
    return out.drop(columns="_통과").sort_values("총검색량", ascending=False)


def build(df: pd.DataFrame, budget: int = BUDGET_UNIT,
          device: str | None = None) -> pd.DataFrame:
    """광고 후보표. 검색량이 실측된 것만 대상으로 한다.

    검색량이 미공개면 '몇 명이 들어오는지' 자체를 계산할 수 없다.
    """
    d = _prepare(df, device)
    if d.empty:
        return d

    # 실측 클릭률이 기준선 미만이면 뺀다. 단 **표본이 충분한 것만** 판정 대상이다.
    #
    # 🔴 2026-08-21 정정. 이 필터는 원래 검색량을 보지 않아서 **역방향으로 작동**했다.
    #    소표본일수록 CTR 이 부풀려지므로, 잘려나간 쪽이 오히려 검색량이 큰 키워드였다.
    #        탈락군 검색량 중앙값 110  vs  통과군 50
    #        탈락 상위 = 산재보험 23,300 · 공상처리 5,360 · 산재신청방법 4,130
    #    특히 산재휴업급여신청(2,090)은 segments.big_head_table() 이 "41배 유리"로
    #    찾아낸 바로 그 계열인데 광고 쪽에서 잘라내고 있었다.
    #    이제 _ctr() 이 표본 미달을 '추정'으로 돌리므로 그것들은 중립으로 통과한다.
    d = d[d["_통과"]].drop(columns="_통과").copy()
    if d.empty:
        return d
    ctr, est = _ctr(d, device)

    bid = d["최소노출입찰가"].clip(lower=MIN_BID_FLOOR)
    d["진입가"] = bid.astype(int)

    # 1위 노출가가 최소가의 몇 배인가. 클수록 '싸게 들어갈 여지'가 크다.
    d["진입갭"] = (d["예상CPC"] / bid).round(1)

    # 그 예산으로 살 수 있는 클릭 수와, 이 키워드가 만들 수 있는 클릭 수의 최솟값.
    # 검색량이 작으면 돈이 있어도 그 이상은 못 데려온다.
    afford = budget / bid
    ceiling = d["총검색량"] * d["클릭률"] / 100
    d["기대유입"] = np.minimum(afford, ceiling).round(1)

    # 전량을 다 받는다고 가정했을 때의 월 비용 (예산 설계용)
    d["월최대비용"] = (ceiling * bid).round(-2).astype(int)

    d["가성비순위"] = d["기대유입"].rank(ascending=False, method="min").astype(int)
    return d.sort_values("기대유입", ascending=False)


def why(r: pd.Series, budget: int = BUDGET_UNIT) -> str:
    """노무사님께 보여줄 추천 사유. 숫자를 그대로 던지지 않는다."""
    bits = [f"한 달에 <b>{int(r['총검색량']):,}명</b>이 검색합니다."]
    if r["클릭률추정"] != "추정":
        lvl = ("매우 높은 편" if r["클릭률"] >= 3.5 else
               "높은 편" if r["클릭률"] >= 2.0 else "보통")
        bits.append(f"이 검색어를 본 사람의 <b>{r['클릭률']:.1f}%</b>가 광고를 실제로 누릅니다"
                    f"({lvl} — 전체 평균 1.2%). "
                    f"월 {int(r['총검색량']):,}회 검색을 근거로 한 값입니다.")
    if r["진입갭"] >= 5:
        bits.append(f"1등 자리는 {int(r['예상CPC']):,}원이지만 "
                    f"<b>{int(r['진입가']):,}원</b>만 내도 광고가 보이기 시작합니다.")
    else:
        bits.append(f"클릭 한 번에 <b>{int(r['진입가']):,}원</b>이면 노출됩니다.")
    bits.append(f"<b>{budget//10000}만원</b>이면 약 <b>{r['기대유입']:.0f}명</b>을 데려올 수 있습니다.")
    return " ".join(bits)


def summary(d: pd.DataFrame, top: int = 12, budget: int = BUDGET_UNIT) -> dict:
    if d.empty:
        return {"n": 0, "reach": 0, "cost": 0, "budget": budget}
    t = d.head(top)
    return {
        "n": len(t),
        "reach": int(t["기대유입"].sum()),
        "cost": int(budget * len(t)),
        "cheap": int((d["진입가"] <= 500).sum()),
        "budget": budget,
    }
