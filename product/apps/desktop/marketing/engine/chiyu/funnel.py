"""클릭 → 문의 → 착수. **어디서 온 숫자인지 칸마다 적어 둔다.**

## 왜 이 파일이 있나

「예상 클릭 45회」까지는 네이버가 답해 준다. 그런데 사무소가 알고 싶은 것은
클릭이 아니라 **손님이 몇 명 오나**다. 그 사이에 두 칸이 있다.

    클릭 ──① 클릭당 문의──▶ 문의 ──② 문의당 착수──▶ 손님(착수)

두 칸 모두 **이 사무소가 아직 재지 않았다.** 금고의 `clickToInquiry` 는 비어
있고, 상담·수임 기록은 표본이 문의 5건이라 «전환율»이라고 부를 수 없다
(구간이 11.8%~76.9%로 벌어진다 — 그건 모른다는 뜻이다).

그래서 **업계 평균을 출처와 함께 깔아 두고 시작한다.** 값을 비워 두면 화면이
서지 않고, 몰래 채우면 지어낸 숫자가 된다. 세 번째 길이 이것이다 — 남의 숫자를
가져오되 **남의 숫자라고 적어 두고**, 사무소 실측이 쌓이면 그때 갈아 끼운다.

## 🔴 업계 평균은 한국 산재 노무사 숫자가 아니다

찾을 수 있는 공개 자료는 **미국 구글애즈 법률 업종**과 **한국 일반 랜딩페이지**
뿐이다. 산재 노무사에 대고 잰 값이 아니므로 **시작점일 뿐**이고, 2주 시험이
끝나면 사무소 실측으로 바꿔야 한다. 그래서 하나가 아니라 **세 가지(보수·기준·
낙관)** 를 나란히 낸다 — 점 하나를 믿게 만들지 않기 위해서다.

## 🔴 표본이 작은 실측은 쓰지 않는다

사무소 실측이 있어도 `MIN_SAMPLE` 건 미만이면 업계 평균을 그대로 쓴다. 문의
5건에서 나온 40%는 업계 평균보다 나은 정보가 아니다. 쌓이면 자동으로 실측이
이긴다 — 사람이 스위치를 누를 필요가 없다.

## ⚠️ 한계

- ①의 「문의」는 전화·상담폼 접수를 말한다. 네이버는 전환을 자동으로 세어 주지
  않으므로, 사무소가 **「어디 보고 연락 주셨나요」를 받아 적어야** 실측이 생긴다.
- 검색어마다 전환이 다를 것이라는 통념이 있지만 이 사무소에는 그 측정이 없다.
  그래서 모든 검색어에 같은 전환을 쓴다 — 검색의도별로 가중치를 주면 근거 없는
  순위가 만들어진다(`scoring.py` 가 의도 가중치를 1.0 으로 묶어 둔 것과 같은 판단).
- 착수 1명의 값(수임료)이 금고에 없어 「손님당 비용이 싸다·비싸다」는 판정은
  하지 않고 금액만 낸다.
"""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path
from typing import Any

CRITERIA_FILE = "키워드_선별기준.json"

# 실측이 업계 평균을 이기는 최소 표본. 비율 추정에서 30건 미만은 구간이 너무
# 넓어 «평균보다 나은 정보»가 되지 못한다(문의 5건에서 나온 40%의 구간은
# 11.8%~76.9%였다 — 그건 값이 아니라 모름이다).
MIN_SAMPLE = 30

# ── 업계 평균 ────────────────────────────────────────────────────────────
# 🔴 **출처를 반드시 함께 적는다.** 숫자만 남으면 다음 사람이 이것을 이 사무소의
#    실측으로 읽는다. 실제로 이 도구가 한 번 그 사고를 냈다(2026-09-21 — 대표님이
#    시험 삼아 넣어 둔 상담 기록 5건을 「금고 측정」이라고 문서에 박았다).
BENCHMARKS: dict[str, dict[str, tuple[float, str]]] = {
    "클릭당문의": {
        "보수": (0.023, "한국 랜딩페이지 일반 평균 2.3%(업종 무관, 아이보스·시그로 인용) — "
                        "광고 전용 랜딩이 아니라 블로그 글로 받을 때에 가깝습니다"),
        "기준": (0.051, "미국 구글애즈 법률 업종 전환율 5.09%(TheeDigital 2025 집계) · "
                        "한국 「잘 만든 랜딩페이지」 5.31% 와 거의 같은 자리입니다"),
        "낙관": (0.105, "미국 구글애즈 법률 업종 평균 10.53%(WordStream 2025 벤치마크) — "
                        "전화 추적까지 붙인 전용 랜딩 기준입니다"),
    },
    "문의당착수": {
        "보수": (0.14, "법률사무소 리드→수임 평균 14%(LEXGRO 2026 집계)"),
        "기준": (0.25, "「좋은」 구간 20~40%의 아래쪽(LEXGRO)"),
        "낙관": (0.40, "상위 사무소 40~50%의 아래쪽(LEXGRO)"),
    },
}
SCENARIOS = ("보수", "기준", "낙관")
DEFAULT_SCENARIO = "기준"

# 저장된 기준이 없을 때 쓰는 값. 전환은 비워 둔다 — 비어 있으면 업계 평균이 선다.
DEFAULT_CRITERIA: dict[str, Any] = {
    "목표": {"한도": 100_000, "기간": 14, "검색어당최소클릭": 10, "손님": None},
    "전환": {"클릭당문의": None, "문의당착수": None, "시나리오": DEFAULT_SCENARIO},
    # 필터 A~H 의 덮어쓴 조건·가중치(`chiyu.filters.resolve`). 비어 있으면 기본값이 선다.
    "필터": {},
}


def _num(value: Any) -> float | None:
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if out == out else None       # NaN 은 값이 아니다


def load(out_dir: Path) -> dict[str, Any]:
    """저장된 선별 기준. 없으면 기본값(전환은 빈 채로 — 업계 평균이 선다)."""
    path = Path(out_dir) / CRITERIA_FILE
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 — 없거나 깨졌으면 기본값으로 선다
        return {**DEFAULT_CRITERIA, "저장일": None}
    merged = {**DEFAULT_CRITERIA, "저장일": saved.get("저장일")}
    for key in ("목표", "전환", "필터"):
        merged[key] = {**DEFAULT_CRITERIA[key], **(saved.get(key) or {})}
    return merged


def save(out_dir: Path, patch: dict[str, Any]) -> dict[str, Any]:
    """기준을 덮어쓴다. 준 칸만 바꾸고 나머지는 그대로 둔다."""
    current = load(out_dir)
    for key in ("목표", "전환", "필터"):
        if isinstance(patch.get(key), dict):
            current[key] = {**current[key], **patch[key]}
    current["저장일"] = date.today().isoformat()
    path = Path(out_dir) / CRITERIA_FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(current, ensure_ascii=False, indent=1), encoding="utf-8")
    return current


def _stage(name: str, scenario: str, saved: float | None,
           measured: dict[str, Any] | None) -> dict[str, Any]:
    """한 칸의 값을 정한다 — **사무소 입력 > 실측(표본 충분) > 업계 평균** 순.

    어느 길로 정해졌는지를 `basis` 에 남긴다. 화면·문서·MCP 가 전부 이 값을
    읽어 「이 숫자는 남의 것입니다」를 같은 문장으로 말한다.
    """
    rate, source = BENCHMARKS[name][scenario]
    out = {"rate": rate, "basis": "업계평균", "scenario": scenario,
           "source": f"업계 평균({scenario}) — {source}",
           "measured": False, "k": None, "n": None, "low": None, "high": None}

    n = (measured or {}).get("n")
    value = _num((measured or {}).get("rate"))
    try:
        n = int(n)
    except (TypeError, ValueError):
        n = 0
    if value is not None and n >= MIN_SAMPLE:
        return {"rate": value, "basis": "사무소실측", "scenario": None,
                "source": f"사무소 실측 — 표본 {n}건 중 {(measured or {}).get('k')}건",
                "measured": True, "k": (measured or {}).get("k"), "n": n,
                "low": _num((measured or {}).get("low")),
                "high": _num((measured or {}).get("high"))}
    if value is not None and n:
        out["note"] = (f"사무소 기록이 {n}건 있지만 {MIN_SAMPLE}건 미만이라 쓰지 않았습니다 — "
                       f"그 표본의 {value * 100:.0f}% 는 업계 평균보다 나은 정보가 아닙니다.")
    if saved is not None and 0 < saved <= 1:
        return {"rate": saved, "basis": "사무소입력", "scenario": None,
                "source": "사무소가 직접 넣은 값", "measured": False,
                "k": None, "n": None, "low": None, "high": None,
                "note": out.get("note")}
    return out


def chain(office: dict[str, Any] | None, criteria: dict[str, Any],
          scenario: str | None = None) -> dict[str, Any]:
    """지금 쓸 값으로 채운 전환 사슬. 칸마다 **값·근거·출처**가 붙는다.

    ⚠️ 금고의 `sales.stages.toConsult`(문의→상담)와 `toConvert`(상담→착수)는
       **곱하지 않는다.** 두 구간을 곱한 값은 실제 구간이 아니다. 금고가 직접
       잰 `overall`(문의→착수)만 실측 후보로 쓰고, 쪼갠 두 칸은 설명으로만 낸다.
    """
    전환 = criteria.get("전환") or {}
    scenario = scenario or str(전환.get("시나리오") or DEFAULT_SCENARIO)
    if scenario not in BENCHMARKS["클릭당문의"]:
        scenario = DEFAULT_SCENARIO

    자산 = ((office or {}).get("assumptions") or {})
    stages = (((office or {}).get("sales") or {}).get("stages") or {})
    click = _stage("클릭당문의", scenario,
                   _num(전환.get("클릭당문의")) or _num(자산.get("clickToInquiry")),
                   None)                     # 클릭→문의는 금고가 재 주지 않는다
    convert = _stage("문의당착수", scenario,
                     _num(전환.get("문의당착수")), stages.get("overall"))

    detail = []
    for key, label in (("toConsult", "문의 → 상담"), ("toConvert", "상담 → 착수")):
        item = stages.get(key) or {}
        value = _num(item.get("rate"))
        if value is not None:
            detail.append({"label": label, "rate": value,
                           "k": item.get("k"), "n": item.get("n"),
                           "low": _num(item.get("low")), "high": _num(item.get("high"))})
    return {"클릭당문의": click, "문의당착수": convert, "단계": detail,
            "scenario": scenario, "ready": True,
            "measured": click["measured"] and convert["measured"], "why": None}


def expect(clicks: float, cost: float, link: dict[str, Any]) -> dict[str, Any] | None:
    """클릭 N 회 → 문의·손님 몇, 손님 1명당 얼마."""
    click = _num((link.get("클릭당문의") or {}).get("rate"))
    convert = link.get("문의당착수") or {}
    rate = _num(convert.get("rate"))
    if click is None or rate is None or clicks <= 0:
        return None
    inquiries = clicks * click
    customers = inquiries * rate
    low, high = _num(convert.get("low")), _num(convert.get("high"))
    return {
        "inquiries": round(inquiries, 1),
        "customers": round(customers, 2),
        # 구간은 **잰 칸의 구간만** 쓴다. 업계 평균에는 이 사무소의 구간이 없다 —
        # 그 폭은 `scenarios()` 의 보수~낙관이 대신 보여 준다.
        "low": round(inquiries * low, 2) if low is not None else None,
        "high": round(inquiries * high, 2) if high is not None else None,
        "cac": int(round(cost / customers)) if customers > 0 else None,
    }


def scenarios(clicks: float, cost: float, office: dict[str, Any] | None,
              criteria: dict[str, Any]) -> list[dict[str, Any]]:
    """보수·기준·낙관 세 줄. **점 하나를 믿게 만들지 않기 위해** 늘 함께 낸다."""
    out = []
    for name in SCENARIOS:
        link = chain(office, criteria, scenario=name)
        got = expect(clicks, cost, link)
        if not got:
            continue
        out.append({
            "이름": name,
            "클릭당문의": link["클릭당문의"]["rate"],
            "문의당착수": link["문의당착수"]["rate"],
            "문의": got["inquiries"], "손님": got["customers"],
            "손님당비용": got["cac"],
        })
    return out


def limits(link: dict[str, Any] | None = None) -> list[str]:
    """이 사슬을 읽을 때 함께 봐야 하는 것."""
    out = [
        "🔴 전환율은 **이 사무소가 잰 값이 아니라 업계 평균**입니다. 찾을 수 있는 공개 "
        "자료가 미국 구글애즈 법률 업종과 한국 일반 랜딩페이지뿐이라, 산재 노무사에 대고 "
        "잰 값이 아닙니다. 시작점으로만 쓰고 2주 뒤 실측으로 바꾸십시오.",
        f"보수·기준·낙관 세 가지를 함께 봅니다. 점 하나만 보면 그 숫자를 믿게 되는데, "
        f"세 값의 차이가 {BENCHMARKS['클릭당문의']['낙관'][0] / BENCHMARKS['클릭당문의']['보수'][0]:.0f}배입니다.",
        f"사무소 실측은 표본 {MIN_SAMPLE}건부터 업계 평균을 대신합니다. 그 전에는 "
        "실측이 있어도 쓰지 않습니다 — 몇 건에서 나온 비율은 평균보다 나은 정보가 "
        "아닙니다.",
        "「문의」는 전화·상담폼 접수를 말합니다. 네이버는 전환을 자동으로 세어 주지 "
        "않으므로, 「어디 보고 연락 주셨나요」를 받아 적어야 실측이 생깁니다.",
        "검색어마다 전환이 다를 것이라는 통념이 있지만 이 사무소에는 그 측정이 "
        "없습니다. 그래서 모든 검색어에 같은 전환을 씁니다.",
        "착수 1명의 값(수임료)이 금고에 없어 「손님당 비용이 싸다·비싸다」는 판정은 "
        "하지 않고 금액만 냅니다.",
    ]
    for key in ("클릭당문의", "문의당착수"):
        note = ((link or {}).get(key) or {}).get("note")
        if note:
            out.append(note)
    return out
