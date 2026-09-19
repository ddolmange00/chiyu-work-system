"""시간대·요일 배분 — 경쟁이 사라지는 시간에 산다. (#3 + #4 합본)

## 왜 하나로 합쳤나

시간축(`hh24`)과 요일축(`dayw`)은 **같은 파이프라인의 축만 다른 것**이다.
관측 → 가중치 → 적용이 동일하고, 나눠 두면 같은 코드가 두 벌 생긴다.

## 두 가지 가설

**가설 A — 경쟁사가 예산을 소진하면 광고가 내려간다.**
    대형 법인은 일예산이 마르면 노출에서 빠진다. 그 시간대에는 같은 입찰가로
    더 좋은 자리를 얻는다.

**가설 B — 다친 직장인은 근무 중에 검색하지 못한다.**
    밤과 주말에 검색한다. 그런데 대행사는 업무시간 기준으로 운영한다.

`기능개발_기록.md` Q-03 이 이미 B를 열린 질문으로 두고 있다
("야간·주말 검색 유실이 실제로 얼마나 되나 — `hh24`·`dayw` 로 측정 가능").

## 🔴 이 모듈은 **관측이 먼저**다. 가정으로 입찰을 움직이지 않는다

    콜드스타트 : 우리 광고가 이미 돌고 있어야 시간대별 데이터가 생긴다.
                 데이터가 없으면 아무 가중치도 내지 않는다.
    T-03 종속  : `hh24`·`dayw` 는 사무소 계정 키가 있어야 조회된다.
    최소 표본  : 구간당 노출이 `MIN_IMPRESSIONS` 미만이면 그 구간은 판정하지 않는다.

가설 A·B 는 **둘 다 상식적 추정이지 실측이 아니다.** `observe()` 가 실제 데이터를
가져오기 전까지는 `weights()` 가 전부 1.0 을 돌려준다. 그것이 이 모듈의 기본값이다.

## ⚠️ 밤 트래픽의 함정

밤에 검색이 몰려도 **전화는 다음 날 아침에 온다.** 사무소는 업무시간에만 전화를
받는다. 폼 전환 경로가 없으면 밤 트래픽의 상당수가 유실된다.
→ 이 모듈은 `bridge.py`(랜딩·폼)와 묶여야 의미가 산다. 폼이 없는 상태에서
   밤에 예산을 몰면 클릭만 사고 상담은 못 받는다. `warn()` 이 그 사실을 알린다.
"""

from __future__ import annotations

from datetime import date, timedelta

import pandas as pd

# 구간당 최소 노출. 이보다 적으면 비율이 잡음이다.
#
# `adscore.CTR_MIN_VOLUME` 과 같은 판단이다 — 분모가 한 자릿수면 비율은 신호가
# 아니라 소표본 잡음이다. 그 모듈이 실측으로 12.6배 부풀림을 확인했다.
MIN_IMPRESSIONS = 100

# 가중치 범위. 아무리 좋아 보여도 이 밖으로 나가지 않는다.
# 관측 표본이 작을 때 극단값이 나오는 것을 막는 제동이다.
WEIGHT_MIN, WEIGHT_MAX = 0.7, 1.4

HOUR_AXIS = "hh24"
DOW_AXIS = "dayw"
DOW_LABEL = {1: "일", 2: "월", 3: "화", 4: "수", 5: "목", 6: "금", 7: "토"}


def observe(client, entity_ids: list[str], since: str, until: str,
            axis: str = HOUR_AXIS) -> pd.DataFrame:
    """축별 실적을 모은다. **아무것도 바꾸지 않는다.**

    Returns:
        구간 · 노출수 · 클릭수 · 광고비 · CTR · 표본충분 열을 가진 DataFrame.
        조회 실패나 데이터 없음이면 빈 DataFrame — 예외를 던지지 않는다.
        관측 실패가 파이프라인을 세우면 안 된다.
    """
    빈표 = pd.DataFrame(columns=["구간", "노출수", "클릭수", "광고비", "CTR", "표본충분"])
    if not entity_ids:
        return 빈표

    묶음: dict = {}
    for eid in entity_ids:
        for row in client.stats_breakdown(eid, since, until, breakdown=axis) or []:
            키 = row.get(axis)
            if 키 is None:
                continue
            d = 묶음.setdefault(키, {"노출수": 0, "클릭수": 0, "광고비": 0.0})
            d["노출수"] += int(row.get("impCnt", 0) or 0)
            d["클릭수"] += int(row.get("clkCnt", 0) or 0)
            d["광고비"] += float(row.get("salesAmt", 0) or 0)

    if not 묶음:
        return 빈표

    rows = []
    for 키, d in sorted(묶음.items(), key=lambda x: str(x[0])):
        노출 = d["노출수"]
        rows.append({
            "구간": _label(키, axis),
            "_원본": 키,
            "노출수": 노출,
            "클릭수": d["클릭수"],
            "광고비": int(round(d["광고비"])),
            "CTR": round(d["클릭수"] / 노출 * 100, 2) if 노출 else 0.0,
            "표본충분": 노출 >= MIN_IMPRESSIONS,
        })
    return pd.DataFrame(rows)


def _label(key, axis: str) -> str:
    if axis == DOW_AXIS:
        try:
            return DOW_LABEL.get(int(key), str(key))
        except (TypeError, ValueError):
            return str(key)
    try:
        return f"{int(key):02d}시"
    except (TypeError, ValueError):
        return str(key)


def weights(frame: pd.DataFrame) -> dict[str, float]:
    """구간별 입찰 가중치. **표본이 부족한 구간은 1.0(중립)이다.**

    기준은 CTR 이 아니라 **클릭당 비용**이다. CTR 이 높아도 단가가 비싸면 좋은
    시간이 아니다. 우리가 사려는 것은 "같은 돈으로 더 많은 유입"이다.
    """
    if frame is None or frame.empty:
        return {}

    쓸것 = frame[frame["표본충분"] & (frame["클릭수"] > 0)]
    if 쓸것.empty:
        return {row["구간"]: 1.0 for _, row in frame.iterrows()}

    cpc = 쓸것["광고비"] / 쓸것["클릭수"]
    기준 = cpc.median()
    if not 기준 or pd.isna(기준) or 기준 <= 0:
        return {row["구간"]: 1.0 for _, row in frame.iterrows()}

    out = {}
    for _, row in frame.iterrows():
        구간 = row["구간"]
        if not row["표본충분"] or row["클릭수"] <= 0:
            out[구간] = 1.0
            continue
        내단가 = row["광고비"] / row["클릭수"]
        # 싸면 가중치를 올린다 (기준/내단가). 비싸면 내린다.
        w = 기준 / 내단가 if 내단가 > 0 else 1.0
        out[구간] = round(min(max(w, WEIGHT_MIN), WEIGHT_MAX), 2)
    return out


def month_range(days: int = 28) -> tuple[str, str]:
    """관측 기간. 오늘은 빼고 어제까지 — 당일 데이터는 아직 안 찬다."""
    어제 = date.today() - timedelta(days=1)
    시작 = 어제 - timedelta(days=days - 1)
    return 시작.isoformat(), 어제.isoformat()


def warn(frame: pd.DataFrame, has_form: bool = False) -> list[str]:
    """읽는 사람이 반드시 함께 봐야 하는 것."""
    out = []
    if frame is None or frame.empty:
        out.append("아직 관측 데이터가 없습니다. 광고가 2~4주 돌아야 시간대를 판단할 수 있습니다. "
                   "그전까지는 모든 시간대를 똑같이 취급합니다.")
        return out
    부족 = int((~frame["표본충분"]).sum())
    if 부족:
        out.append(f"{부족}개 구간은 노출이 {MIN_IMPRESSIONS}회 미만이라 판정하지 않았습니다. "
                   "분모가 작으면 비율은 신호가 아니라 잡음입니다.")
    밤 = frame[frame["구간"].str.match(r"^(1[89]|2[0-3]|0[0-8])시$", na=False)]
    if not 밤.empty and 밤["클릭수"].sum() > 0 and not has_form:
        out.append("🔴 밤 시간대에 클릭이 있는데 상담 폼이 없습니다. "
                   "전화는 다음 날 아침에 오거나 오지 않습니다 — 밤 예산을 늘리기 전에 "
                   "폼부터 두는 편이 낫습니다.")
    out.append("이 가중치는 '경쟁사가 예산 소진으로 내려간다'와 '직장인은 밤에 검색한다'는 "
               "두 추정에서 출발했습니다. 위 표는 그 추정이 이 계정에서 맞는지를 잰 것입니다.")
    return out


def as_line(frame: pd.DataFrame, w: dict[str, float]) -> str:
    """#52 월간 보고 한 줄."""
    if frame is None or frame.empty or not w:
        return "시간대 데이터가 아직 없습니다."
    좋음 = sorted((k for k, v in w.items() if v > 1.0), key=lambda k: -w[k])[:3]
    if not 좋음:
        return "시간대별로 뚜렷한 차이가 없어 예산을 고르게 두었습니다."
    return f"{', '.join(좋음)}에 경쟁이 약해 그 시간에 예산을 더 썼습니다."
