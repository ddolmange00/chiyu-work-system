"""월별 계절 캘린더 — 언제 무엇을 미리 써 둘 것인가.

왜 만드는가
    온열질환은 **5월에 발행**해야 7~8월 검색을 받는다. 7월에 쓰면 이미 늦다.
    그런데 지금까지 확인된 계절 키워드는 **온열질환 하나뿐**이었다.
    12개월 전체를 채워야 "이번 달에 무엇을 쓸지"가 나온다.

🔴 데이터랩 `ratio` 는 절대 검색량이 아니다 (함정 지도)
    조회 기간 내 최대값을 100 으로 둔 **상대 지수**다. 따라서
      · 같은 그룹 안에서 **월끼리 비교**하는 것 — 가능. 이 모듈이 하는 일이다
      · 다른 그룹과 크기 비교 — **불가**
      · 절대 검색량과 같은 표에 섞기 — **금지**
    그래서 결과에 검색량 숫자를 함께 싣지 않는다. 순위와 배수만 낸다.

리드타임을 왜 2개월로 잡나
    새 글이 검색에 자리 잡는 데 시간이 걸린다. 성수기 **직전**에 쓰면 이미 늦고,
    2개월 전에 써 두면 경쟁이 붙기 전에 자리를 잡는다. #005 에서 온열질환으로
    확인된 값이며, 다른 계열은 이 캘린더가 채워지면 재검증한다.
"""

from __future__ import annotations

LEAD_MONTHS = 2

# 계절성이 있을 것으로 **의심되는** 계열. 있다고 가정하지 않고 재서 확인한다.
# 데이터랩 제약: 그룹 최대 5개 / 그룹당 키워드 최대 20개 → 한 번에 5계열씩 나눠 부른다.
CANDIDATES: dict[str, list[str]] = {
    "온열질환": ["온열질환", "열사병", "열탈진", "일사병 산재"],
    "한랭질환": ["한랭질환", "동상 산재", "저체온증"],
    "뇌심혈관": ["뇌경색", "심근경색", "뇌출혈"],
    "추락사고": ["추락사고", "건설현장 사고", "낙상 사고"],
    "제설·빙판": ["빙판 낙상", "제설 작업"],
    "소음성난청": ["소음성난청", "난청 산재"],
    "근골격계": ["회전근개파열", "허리디스크 산재", "손목터널증후군"],
    "직장내괴롭힘": ["직장내괴롭힘", "직장 스트레스 산재"],
    "진폐·호흡기": ["진폐증", "석면 폐암"],
    "과로사": ["과로사", "과로 산재"],
}

MONTH_KO = ["1월", "2월", "3월", "4월", "5월", "6월",
            "7월", "8월", "9월", "10월", "11월", "12월"]

# 이 배수 미만이면 "계절성 없음"으로 판정한다. 최고월이 평균의 1.3배도 안 되면
# 곡선이라기보다 잡음이다.
SEASONAL_MIN = 1.3


def _monthly(rows: list[dict]) -> list[float]:
    """데이터랩 응답을 12개월 평균 곡선으로 접는다.

    여러 해를 조회하므로 같은 달끼리 평균 낸다. 한 해만 보면 그 해의 사건
    (폭염 특보·대형 사고 보도)이 곡선을 흔든다.
    """
    buckets: list[list[float]] = [[] for _ in range(12)]
    for r in rows or []:
        period = str(r.get("period", ""))
        try:
            m = int(period.split("-")[1])
        except (IndexError, ValueError):
            continue
        buckets[m - 1].append(float(r.get("ratio") or 0))
    return [round(sum(b) / len(b), 1) if b else 0.0 for b in buckets]


def analyse(name: str, rows: list[dict]) -> dict:
    """한 계열의 월별 곡선에서 성수기와 발행 시점을 뽑는다."""
    curve = _monthly(rows)
    if not any(curve):
        return {"계열": name, "판정": "데이터 없음", "곡선": curve}

    avg = sum(curve) / 12
    peak_i = max(range(12), key=lambda i: curve[i])
    low_i = min(range(12), key=lambda i: curve[i])
    ratio = round(curve[peak_i] / avg, 2) if avg else 0

    if ratio < SEASONAL_MIN:
        return {"계열": name, "판정": "계절성 없음", "곡선": curve,
                "최고배수": ratio,
                "메모": f"최고월이 평균의 {ratio}배뿐입니다. 아무 때나 써도 됩니다."}

    write_i = (peak_i - LEAD_MONTHS) % 12
    return {
        "계열": name,
        "판정": "계절성 있음",
        "곡선": curve,
        "성수기": MONTH_KO[peak_i],
        "성수기월": peak_i + 1,
        "비수기": MONTH_KO[low_i],
        "최고배수": ratio,
        "발행월": MONTH_KO[write_i],
        "발행월번호": write_i + 1,
        "한줄": f"{MONTH_KO[peak_i]}에 검색이 몰립니다(평균의 {ratio}배). "
                f"**{MONTH_KO[write_i]}에 미리 써 두세요.**",
    }


def collect(hub, start_date: str, end_date: str, say=print,
            candidates: dict[str, list[str]] | None = None) -> list[dict]:
    """계열별로 데이터랩을 조회해 캘린더 재료를 만든다.

    호출량: 계열 수만큼. 그룹을 묶어 한 번에 부를 수도 있지만 **계열마다
    따로 부른다** — 그룹을 묶으면 ratio 가 그룹 전체 최대값 기준으로 정규화돼
    작은 계열의 곡선이 뭉개진다.
    """
    out = []
    src = candidates or CANDIDATES
    for i, (name, kws) in enumerate(src.items(), 1):
        try:
            rows = hub.seasonality(kws, start_date, end_date, group_name=name)
        except Exception as exc:                       # noqa: BLE001
            say(f"  {name} 조회 실패: {type(exc).__name__}")
            out.append({"계열": name, "판정": "조회 실패", "곡선": [0] * 12})
            continue
        out.append(analyse(name, rows))
        if i % 3 == 0:
            say(f"  계절 조회 {i}/{len(src)}")
    return out


def calendar(results: list[dict]) -> dict[int, list[dict]]:
    """월 → 그 달에 써야 할 계열 목록.

    노무사가 보는 것은 "이번 달에 뭘 쓰지"다. 계열별 표가 아니라 **달력**이어야 한다.
    """
    months: dict[int, list[dict]] = {m: [] for m in range(1, 13)}
    for r in results:
        if r.get("판정") != "계절성 있음":
            continue
        months[r["발행월번호"]].append({
            "계열": r["계열"],
            "성수기": r["성수기"],
            "배수": r["최고배수"],
            "왜": f"{r['성수기']} 성수기(평균의 {r['최고배수']}배)를 2개월 앞서 준비",
        })
    for m in months:
        months[m].sort(key=lambda x: -x["배수"])
    return months


def this_month(results: list[dict], month: int) -> list[dict]:
    """이번 달에 써야 할 것만. 대시보드 상단용."""
    return calendar(results).get(month, [])
