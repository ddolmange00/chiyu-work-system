"""전략 축 크기 재기 — "어디에 시간을 쓸 것인가"를 실측으로 잰다.

왜 필요한가
    접근전략의 우선순위(불승인 최우선 / 질병 롱테일 / 직종별)는 지금까지 **가정**이었다.
    각 축이 실제로 **얼마나 큰 시장인지** 재본 적이 없다.

원리 — 데이터랩의 정규화를 역이용한다
    데이터랩 `ratio` 는 **조회 단위로 최대값을 100 으로** 맞춘다. 그래서
      · 따로따로 조회하면 → 각각 100 이 되어 **비교가 불가능**하다
      · **한 요청에 같이 넣으면** → 함께 정규화되어 **상대 크기가 나온다**
    이 성질을 쓰려면 **기준 그룹을 고정**해야 한다. 매번 `REFERENCE` 를 같이 넣고
    그것으로 나눠서, 조회할 때마다 값이 흔들리지 않게 한다.

🔴 이 값으로 할 수 없는 것
    · **절대 검색량으로 환산 불가.** 상대 지수다
    · 데이터랩은 **네이버 통합검색** 기준이라 검색광고 키워드도구의 검색량과
      모집단이 다르다. 같은 표에 섞지 말 것
    · 검색이 적다 ≠ 가치가 없다. **전환율은 이 데이터가 답하지 않는다**(T-01)
    · 🔴 **축과 축을 직접 비교하지 말 것.** 축마다 키워드의 구체성이 다르다.
      실측(2025년)에서 직종 축이 전부 0.001~0.029 로 나왔는데, 이는
      `배달기사산재` 처럼 **좁은 말**이라 당연한 것이지 "직종 전략이 무의미하다"가 아니다.
      반면 질병 계열은 `회전근개파열` 처럼 **질병명 단독**이라 넓게 잡힌다.
      **같은 축 안에서의 순위**는 믿을 수 있다 — 그게 이 도구의 용도다.

⚠️ 그룹은 요청당 최대 5개다. 기준 1개를 늘 넣으므로 **축은 요청당 4개**씩 나눈다.
"""

from __future__ import annotations

# 모든 조회에 함께 넣는 기준. 이걸 1.00 으로 두고 나머지를 그 배수로 읽는다.
# 바꾸면 과거 측정값과 비교할 수 없으므로 **함부로 바꾸지 않는다.**
REFERENCE = {"groupName": "기준_산재", "keywords": ["산재", "산업재해"]}

AXES: dict[str, list[dict]] = {
    "전략 축": [
        {"groupName": "불승인·재심사", "keywords": ["산재불승인", "산재재심사", "산재심사청구"]},
        {"groupName": "보상·급여", "keywords": ["휴업급여", "장해급여", "산재보상"]},
        {"groupName": "절차·신청", "keywords": ["산재신청", "산재처리", "요양급여신청"]},
        {"groupName": "지역+간판", "keywords": ["산재노무사", "산재전문노무사"]},
    ],
    "질병 계열": [
        {"groupName": "근골격계", "keywords": ["회전근개파열", "허리디스크산재", "손목터널증후군"]},
        {"groupName": "뇌심혈관", "keywords": ["뇌경색산재", "심근경색산재", "과로사"]},
        {"groupName": "난청", "keywords": ["소음성난청", "난청산재"]},
        {"groupName": "정신질환", "keywords": ["우울증산재", "직장내괴롭힘산재"]},
    ],
    "직종": [
        {"groupName": "건설·일용", "keywords": ["건설현장산재", "일용직산재", "형틀목수산재"]},
        {"groupName": "운수·배달", "keywords": ["배달기사산재", "택배기사산재", "화물기사산재"]},
        {"groupName": "요양·간병", "keywords": ["요양보호사산재", "간병인산재"]},
        {"groupName": "제조·조선", "keywords": ["공장산재", "용접산재", "조선소산재"]},
    ],
}


def _mean_ratio(rows: list[dict]) -> float:
    vals = [float(r.get("ratio") or 0) for r in rows or []]
    return sum(vals) / len(vals) if vals else 0.0


def measure(hub, start_date: str, end_date: str, say=print,
            axes: dict[str, list[dict]] | None = None) -> dict:
    """축별 상대 크기. 기준(`REFERENCE`)을 1.00 으로 둔 배수로 돌려준다."""
    out: dict[str, list[dict]] = {}
    src = axes or AXES
    for name, groups in src.items():
        try:
            data = hub.search_trend([REFERENCE, *groups], start_date, end_date,
                                    time_unit="month")
        except Exception as exc:                        # noqa: BLE001
            say(f"  {name} 조회 실패: {type(exc).__name__}")
            out[name] = []
            continue

        means = {r.get("title"): _mean_ratio(r.get("data", []))
                 for r in data.get("results") or []}
        base = means.get(REFERENCE["groupName"]) or 0
        if not base:
            say(f"  {name}: 기준 그룹이 0 이라 비교할 수 없습니다")
            out[name] = []
            continue

        rows = [{"이름": k, "상대크기": round(v / base, 3)}
                for k, v in means.items() if k != REFERENCE["groupName"]]
        rows.sort(key=lambda x: -x["상대크기"])
        out[name] = rows
        say(f"  {name}: " + " · ".join(f"{r['이름']} {r['상대크기']:.2f}" for r in rows))

    return {
        "기준": REFERENCE["groupName"],
        "기간": f"{start_date} ~ {end_date}",
        "축": out,
        "한계": ("데이터랩 상대 지수다. 절대 검색량으로 환산할 수 없고, "
                 "검색광고 키워드도구의 검색량과 모집단이 다르다. "
                 "그리고 검색이 적다고 가치가 없는 것은 아니다 — "
                 "전환율은 이 데이터가 답하지 않는다."),
    }


def headline(result: dict) -> str:
    """축마다 1위와 꼴찌를 한 줄로. **축을 넘어서 비교하지 않는다.**

    전체 최대·최소를 뽑으면 `근골격계 3.36 vs 운수·배달 0.001` 같은 말이 되는데,
    그건 키워드 구체성 차이지 시장 크기 차이가 아니다.
    """
    bits = []
    for name, rows in (result.get("축") or {}).items():
        if not rows:
            continue
        top, bottom = rows[0], rows[-1]
        bits.append(f"<b>{name}</b>은 <b>{top['이름']}</b>({top['상대크기']:.2f})가 가장 크고 "
                    f"{bottom['이름']}({bottom['상대크기']:.3f})가 가장 작습니다")
    return " · ".join(bits)
