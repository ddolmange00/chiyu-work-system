"""광고 등록 후보 선별 — **어느 검색어를 얼마에 거나를 정하는 곳은 여기 하나다.**

## 왜 이 파일이 생겼나 (2026-09-28, 대표님 지시)

> "키워드 선별로직은 명확하게 하자 제대로 잡고 정확한 기준에서 선별을 해야해.
>  어차피 한도 정해두면 되니까 몇개를 등록해도 상관없지."

그때까지 「무엇을 광고에 넣나」를 정하는 규칙이 **네 군데**에 따로 있었다.

    키워드 표의 추천등급     기회점수 백분위
    예산으로 고르기          네이버 예상 노출 창고 + 클릭 하한 10회
    필터 A~H                필터마다 다른 조건과 가중치
    실제 등록(adresolve)     `adscore.build` 의 「클릭률 평균 미만 제외」

마지막 것이 특히 나빴다. 화면에서 추천받은 검색어를 등록하려고 누르면 **화면에
보이지 않던 규칙**(클릭률 평균 미만)으로 빠졌다. 사무소는 왜 빠졌는지 알 수 없다.

그래서 **등록에 쓰는 규칙을 이 파일 하나로 모은다.** 화면의 「검색어 고르기」와
서버의 「일괄 등록」이 같은 함수를 부른다 — 화면에 보인 것과 등록되는 것이 같다.

## 규칙 — 관문 넷, 순위 넷, 입찰가 규칙 하나

관문은 **순서대로** 본다. 처음 걸린 관문이 그 검색어의 제외 사유다.

    ① 산재 관련        워크북의 「제외사유」가 비어 있다
                       (산재와 무관 · 산재 밖 노무 업무 · 제외어는 수집 단계에서 걸러졌다)
    ② 상담으로 이어진다  기관·서식을 찾는 말이 아니다 · 사무소 권역 밖 지역이 아니다 ·
                       「소송」이 든 말이 아니다(법원 소송 대리는 변호사 몫)
    ③ 찾는 사람이 있다   월 검색량이 공개됐다(10회 이상) — 또는 가려졌어도 광고주가 1곳 이상 있다
    ④ 아직 광고에 없다   계정에 이미 있는 검색어는 「이미 광고 중」으로 따로 둔다

관문을 넘은 말은 **누가 치는 말인가**로 순위를 매긴다. 순위는 줄 세우는 데와
«추천» 표시에만 쓰고, 빼는 데는 쓰지 않는다.

    1순위 맡길 사람의 말   불승인·재심사 계열, 또는 노무사·노무법인·선임·수임·수수료·
                         착수금·성공보수·(산재+상담)이 든 말            — 추천
    2순위 신청·보상하려는 말 검색의도 「실행(신청·보상)」                    — 추천
    3순위 질병·직종이 든 말  매칭 질병이나 매칭 직종이 있는 산재 말            — 추천
    4순위 범위가 넓은 말     위 셋에 들지 않는 말(산재보험·산업재해 …)
                         사업주·보험료 문의가 섞여 누가 찾는지 좁혀지지 않는다

🔴 **반자동이다 — 아무것도 미리 체크하지 않는다** (2026-09-28 대표님 지시).
   > "1~3순위 바로 넣는 게 아니라 사용자가 한번 보고 체크표시하고 일괄 넣게"
   `checked` 는 늘 거짓으로 낸다. 추천 여부는 `recommended` 로 따로 알려 주고,
   무엇을 넣을지는 사람이 한 줄씩(또는 순위째) 골라야 한다.

같은 순위 안에서는 **수요가 증명된 순**이다 — 검색량이 공개된 말 → 광고주가 많은
말 → 검색량이 큰 말(2026-09-21 「클릭 추정은 바닥이었다」 커밋과 같은 줄 세우기).

## 입찰가 — 추정값을 걸되 한도를 넘으면 한도로 건다

    추정 = 기기별 진입가 파일의 {기기}{입찰 기준}   (기준 기본값 「하루진입가」)
         → 없으면 워크북의 「최소노출입찰가」(한 달 기준이라 더 비싸게 나온다)
         → 그것도 없으면 모름
    한도 = min(설정의 「클릭 한 번 최대」, 하루 예산 × 0.5)
    입찰가 = 모름이면 70원 · 추정이 한도 이하면 추정값 · 넘으면 한도

🔴 **추정이 한도를 넘어도 빼지 않는다.** 전에는 뺐다. 그런데 이 도구의 추정은
   사무소 실측보다 크게 비쌌다(#070 — 중앙값 214배, 실제 클릭 단가 99원).
   추정이 비싸다는 이유로 빼면 **실제로는 싸게 뜰 말이 통째로 사라진다.**
   네이버는 입찰가 이하로만 과금하고, 광고그룹 하루 예산에서 멈춘다. 그래서
   한도까지만 걸어 두면 비싼 말은 «안 뜨거나 아래쪽에 뜰 뿐» 돈이 새지 않는다.

🔴 한도에 하루 예산 × 0.5 를 넣는 이유 — 클릭 한 번이 하루 예산의 절반을 넘으면
   그 검색어 하나가 하루를 끝낸다(`console_data.BID_CAP_RATIO` 와 같은 규칙).

## ⚠️ 한계

- 추정 입찰가는 잰 순간의 경매 상태다. 파일이 오래되면 값도 낡는다(`수집일` 을 함께 낸다).
- 순위는 검색 의도로 매긴다. 의도별 실제 전환은 이 사무소가 아직 재지 않았다 —
  그래서 순위로 **빼지는** 않는다. 4순위도 사무소가 체크하면 등록된다.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import pandas as pd

from .adscore import AD_NOISE, MIN_BID_FLOOR
from .channel import NOISE, OFFICE_AREA, OUT_OF_AREA, SKIP

# 사무소 동네 말 — 「구로노무사」는 산재라는 말이 없어 수집 단계에서 「산재 연관성 낮음」으로
# 빠지지만, 사무소 실측(#070)에서 70원으로 90일 13만 노출·실적 1위였고 지금 계정에서도
# 90일 34클릭이다. 권역으로 **시작하고** 노무·산재 말이 든 것만 받는다(`filters._office_local`
# 과 같은 규칙). 산재 밖 노무 업무(임금체불·괴롭힘…)나 제외어로 빠진 것은 그대로 뺀다 —
# 수집 단계 사유가 「산재 연관성 낮음」일 때만 받는다.
LOCAL_CONTEXT = ("노무사", "노무법인", "산재", "산업재해", "근로복지", "노동")
LOW_RELEVANCE = "산재 연관성 낮음"


def office_local(keyword: str) -> bool:
    k = str(keyword or "").replace(" ", "")
    return k.startswith(OFFICE_AREA) and any(w in k for w in LOCAL_CONTEXT)

BID_UNIT = 10                 # 네이버 입찰가는 10원 단위다
DAILY_BID_RATIO = 0.5         # 클릭 한 번이 하루 예산의 이 비율을 넘지 않게
MASKED_NOTE = "10회 미만"
HIRE_WORDS = ("노무사", "노무법인", "선임", "수임", "수수료", "착수금", "성공보수")
CASE_WORDS = ("산재", "산업재해")
LAWYER_ONLY = ("소송",)

GATES = [
    {"id": "relevant", "name": "산재 관련",
     "rule": "수집할 때 「산재와 무관」·「산재 밖 노무 업무(괴롭힘·임금체불·해고…)」·제외어로 걸러진 말은 뺍니다. "
             "다만 사무소 동네(구로·금천·영등포·관악·동작)로 시작하는 노무사·산재 말은 받습니다."},
    {"id": "consult", "name": "상담으로 이어진다",
     "rule": "공단·서식·계산기처럼 기관을 찾는 말, 사무소 권역(구로·금천·영등포·관악·동작) 밖 지역 말, "
             "「소송」이 든 말(법원 소송 대리는 변호사 몫)은 뺍니다."},
    {"id": "demand", "name": "찾는 사람이 있다",
     "rule": "월 검색량이 공개된 말(10회 이상)이거나, 검색량이 가려졌어도 광고주가 1곳 이상 붙은 말만 남깁니다. "
             "둘 다 아니면 찾는 사람이 있다는 근거가 없습니다."},
    {"id": "price", "name": "값을 안다",
     "rule": "네이버가 이 말의 입찰가를 알려 주지 않으면(70원만 줌) 후보에 올리지 않습니다. "
             "70원은 가격이 아니라 「모름」이라서 그 값으로 등록하지 않습니다. 이 계정 실측으로 확인된 값은 그대로 둡니다."},
    {"id": "fresh", "name": "아직 광고에 없다",
     "rule": "이 계정에 이미 등록된 검색어는 다시 넣지 않고 「이미 광고 중」으로 따로 보여 드립니다."},
]

TIERS = [
    # `default` 는 «추천»이다. 미리 체크하는 데는 쓰지 않는다(위 🔴 반자동).
    {"tier": 1, "name": "맡길 사람의 말", "default": True,
     "rule": "불승인·재심사 계열이거나 노무사·노무법인·선임·수수료·착수금·성공보수·(산재+상담)이 든 말, "
             "사무소 동네(구로·금천·영등포·관악·동작)로 시작하는 노무·산재 말"},
    {"tier": 2, "name": "신청·보상하려는 말", "default": True,
     "rule": "산재 신청·보상 절차를 밟으려는 말(검색의도 「실행」)"},
    {"tier": 3, "name": "질병·직종이 든 말", "default": True,
     "rule": "허리디스크·소음성난청·요양보호사처럼 질병이나 직종이 들어 있는 산재 말"},
    {"tier": 4, "name": "범위가 넓은 말", "default": False,
     "rule": "위 셋에 들지 않는 말(산재보험·산업재해 등). 사업주·보험료 문의가 섞여 추천하지 않습니다"},
]
TIER_BY_ID = {t["tier"]: t for t in TIERS}


@dataclass(frozen=True)
class BidRule:
    """입찰가 규칙에 들어가는 값. 화면이 그대로 옮겨 적는다."""
    device: str            # "모바일" · "PC"
    basis: str             # "진입가" · "하루진입가" · "막차가"
    max_bid: int           # 설정의 「클릭 한 번 최대」
    daily_budget: int      # 설정의 「하루 최대」

    @property
    def cap(self) -> int:
        cap = min(int(self.max_bid), int(self.daily_budget * DAILY_BID_RATIO))
        return max(_floor_unit(cap), MIN_BID_FLOOR)


def _floor_unit(value: float) -> int:
    return int(value // BID_UNIT * BID_UNIT)


def _squash(text: Any) -> str:
    return str(text or "").replace(" ", "").strip()


def _text(value: Any) -> str:
    if value is None or (isinstance(value, float) and value != value):
        return ""
    return str(value).strip()


def _num(value: Any) -> float | None:
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if out == out else None


def _hire(keyword: str) -> bool:
    k = _squash(keyword)
    return any(w in k for w in HIRE_WORDS) or ("상담" in k and any(c in k for c in CASE_WORDS))


def tier_of(row: dict[str, Any]) -> int:
    """누가 치는 말인가 — 1~4순위."""
    intent = _text(row.get("검색의도"))
    # 사무소 동네 말(「구로산재」·「구로노무사」)은 가까운 곳에서 도와줄 사람을 찾는 말이다 — 1순위.
    if intent.startswith("1_") or _hire(row.get("키워드")) or office_local(row.get("키워드")):
        return 1
    if intent.startswith("2_"):
        return 2
    if _text(row.get("매칭질병")) or _text(row.get("매칭직종")):
        return 3
    return 4


def gate_of(row: dict[str, Any]) -> tuple[str | None, str]:
    """처음 걸린 관문과 사유. 다 넘으면 `(None, "")`."""
    kw = _text(row.get("키워드"))
    reason = _text(row.get("제외사유"))
    if reason and not (reason.startswith(LOW_RELEVANCE) and office_local(kw)):
        return "relevant", f"수집 단계에서 걸러졌습니다 — {reason}"
    squashed = _squash(kw)
    channel = _text(row.get("채널"))
    intent = _text(row.get("검색의도"))
    if channel == NOISE or (not intent.startswith("1_") and any(n in kw for n in AD_NOISE)):
        return "consult", "공단·서식·계산기처럼 기관을 찾는 말입니다 — 광고를 눌러도 상담으로 오지 않습니다"
    if (channel == SKIP and "권역" in _text(row.get("채널사유"))) or squashed.startswith(OUT_OF_AREA):
        return "consult", "사무소 권역 밖 지역 말입니다 — 그 지역 사무소를 찾는 사람입니다"
    if any(w in kw for w in LAWYER_ONLY):
        return "consult", "「소송」이 든 말입니다 — 법원 소송 대리는 변호사 몫이라 노무사 상담으로 오지 않습니다"
    masked = MASKED_NOTE in _text(row.get("검색량비고"))
    volume = _num(row.get("총검색량"))
    ads = _num(row.get("노출광고수")) or 0
    public = not masked and volume is not None and volume >= 10
    if not public and ads < 1:
        return "demand", ("검색량이 가려져 있고 광고주도 없습니다 — 찾는 사람이 있다는 근거가 없습니다"
                          if masked else "검색량을 모르고 광고주도 없습니다 — 찾는 사람이 있다는 근거가 없습니다")
    return None, ""


def _device_table(device_file: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    rows = (device_file or {}).get("검색어") or []
    if isinstance(rows, dict):
        return {str(k).strip(): v for k, v in rows.items() if isinstance(v, dict)}
    return {str(r.get("키워드") or "").strip(): r for r in rows if isinstance(r, dict)}


# 70원으로는 안 뜰 가능성이 큰 말 — 광고주가 이만큼 붙어 있거나, 한 달 기준 진입가가 이보다 비싸면.
COMPETITIVE_ADS = 7
COMPETITIVE_MONTH_BID = 1_000


def _reference(row: dict[str, Any], dev: dict[str, Any] | None, device: str) -> dict[str, Any]:
    """네이버 추정 — **참고용**. 70원 이하는 «모름»으로 비운다."""
    def v(x: Any) -> int | None:
        x = _num(x)
        return int(x) if x and x > MIN_BID_FLOOR else None
    return {"day": v((dev or {}).get(f"{device}하루진입가")),
            "month": v((dev or {}).get(f"{device}진입가")) or v(row.get("최소노출입찰가")),
            "last": v((dev or {}).get(f"{device}막차가")), "first": v((dev or {}).get(f"{device}1위가"))}


def _reference_text(ref: dict[str, Any]) -> str:
    parts = [f"{label} {ref[key]:,}원" for key, label in (("day", "하루 기준"), ("month", "한 달 기준"),
                                                        ("last", "1페이지 끝"), ("first", "1위")) if ref.get(key)]
    return " · ".join(parts) if parts else "모두 70원(=모름)"


def bid_from_evidence(row: dict[str, Any], dev: dict[str, Any] | None, rule: BidRule,
                      evidence: dict[str, Any]) -> dict[str, Any]:
    """**이 계정 실측**으로 정한 추천 입찰가 — 시작가와 «안 뜨면 올릴 값», 그리고 그 근거 문장.

    네이버 추정은 참고로만 붙인다(`_reference`). 실측과 추정이 크게 어긋났기 때문이다
    (`console_data._bid_evidence` 머리말).
    """
    start, step, days, page = evidence["start"], evidence.get("step"), evidence.get("days", 90), evidence.get("page", 5)
    cap = rule.cap
    bid = min(int(start["bid"]), cap)
    nxt = min(int(step["bid"]), cap) if step else None
    ok = ", ".join(f"{k} {r:g}위" for k, r in start.get("ok") or [])
    bad = ", ".join(f"{k} {r:g}위" for k, r in start.get("bad") or [])
    cpc = (f", 실제 클릭당 {start['cpc_min']:,}~{start['cpc_max']:,}원" if start.get("cpc_min") is not None else "")
    why = (f"추천 {bid:,}원 — 이 계정에서 {start['bid']:,}원으로 건 검색어 {start['n']}개 중 {start['page1']}개가 "
           f"{days}일 평균 1페이지({page}위 이내)였습니다{cpc}(예: {ok}"
           + (f" / 밀린 예: {bad}" if bad else "") + ").")
    if step and nxt and nxt > bid:
        why += (f" 2주 뒤 노출이 0 이거나 평균 {page}위 밖이면 {nxt:,}원으로 올립니다 — {step['bid']:,}원으로 건 "
                f"{step['n']}개 중 {step['page1']}개가 1페이지였습니다.")
    ref = _reference(row, dev, rule.device)
    return {"bid": bid, "estimate": None, "source": "이 계정 실측", "capped": bid < int(start["bid"]),
            "next_bid": nxt if nxt and nxt > bid else None, "reference": ref,
            "reference_text": f"네이버 추정(참고) {_reference_text(ref)}", "why": why}


def bid_for(row: dict[str, Any], dev: dict[str, Any] | None, rule: BidRule) -> dict[str, Any]:
    """이 검색어에 걸 값과 그 값이 어디서 왔나.

    🔴 **70원 이하는 어느 기준이든 «네이버가 모른다»다** (2026-09-28, 대표님: "70원 이거 신뢰성
       있는 거야? 70원짜리 너무 많은데"). 실측: 기기별 진입가 514개 중 모바일 하루진입가가 70원인
       것이 484개(94%)였고, 그중 86개는 한 달 기준 진입가가 1,000원을 넘었다(「산재노무사수수료」
       하루 70원 · 한 달 8,270원 · 1위 9,400원). 전에는 막차가만 이렇게 보고 하루진입가 70원은
       «모바일 하루진입가 70원으로 겁니다»라고 추정값처럼 말했다 — 가격이 아닌 것을 가격처럼 보였다.

    값을 모르면 **최저가 70원 «시험 입찰»**로 건다. 한 달 기준 진입가(워크북)로 올려 걸지 않는 이유 —
    그 값은 이 계정 실측보다 크게 비쌌다(#070). 실제로 70원으로 걸린 롱테일(「회전근개파열산재」·
    「난청노무사」·「산재처리기준」)은 90일 평균 2~3위였고, 경쟁이 센 「산업재해」는 14.6위였다.
    ⚠️ 경쟁 신호(광고주 수·한 달 기준 진입가)로 «70원이면 안 뜬다»를 **미리 가를 수 없다.** 처음엔
       그렇게 경고를 붙였는데 실측과 어긋났다 — 「회전근개파열산재」(광고주 10곳·한 달 진입가 13,130원)와
       「구로노무사」(광고주 7곳)는 70원에 평균 2~3위였다. 그래서 신호는 «있다»고만 적고, 뜰지는
       2주 실측(노출 0 이면 올릴 후보)으로 가린다.
    """
    est, source = None, ""
    value = _num((dev or {}).get(f"{rule.device}{rule.basis}"))
    if value is not None and value > MIN_BID_FLOOR:
        est, source = int(value), f"{rule.device} {rule.basis}"
    if est is None and dev is None:
        # 기기별 진입가를 아예 안 받은 말만 워크북 값으로 대신한다(받았는데 70원이면 «모름»이다).
        value = _num(row.get("최소노출입찰가"))
        if value is not None and value > MIN_BID_FLOOR:
            est, source = int(value), "한 달 기준 진입가(워크북)"
    cap = rule.cap
    if est is None:
        ads = int(_num(row.get("노출광고수")) or 0)
        month = _num((dev or {}).get(f"{rule.device}진입가")) or _num(row.get("최소노출입찰가"))
        first = _num((dev or {}).get(f"{rule.device}1위가"))
        month = int(month) if month and month > MIN_BID_FLOOR else None
        first = int(first) if first and first > MIN_BID_FLOOR else None
        competitive = ads >= COMPETITIVE_ADS or bool(month and month > COMPETITIVE_MONTH_BID)
        hint = []
        if ads:
            hint.append(f"광고주 {ads}곳")
        if month:
            hint.append(f"한 달 기준 진입가 {month:,}원")
        if first:
            hint.append(f"1위 {first:,}원")
        why = (f"네이버가 값을 모릅니다(최저가 {MIN_BID_FLOOR}원만 줌) — 최저가로 시험합니다. 안 뜨면 돈이 나가지 않습니다"
               + (f". 경쟁 신호가 있습니다({' · '.join(hint)}) — 뜰지는 2주 실측으로 확인하고, 노출이 0 이면 올릴 후보입니다"
                  if competitive else (f" (참고: {' · '.join(hint)})" if hint else "")))
        return {"bid": MIN_BID_FLOOR, "estimate": None, "source": "모름", "capped": False,
                "test": True, "competitive": competitive,
                "reference": {"month": month, "first": first, "ads": ads}, "why": why}
    est = max(_floor_unit(est), MIN_BID_FLOOR)
    if est <= cap:
        return {"bid": est, "estimate": est, "source": source, "capped": False,
                "why": f"{source} {est:,}원으로 겁니다"}
    return {"bid": cap, "estimate": est, "source": source, "capped": True,
            "why": (f"{source}은 {est:,}원인데 한도 {cap:,}원까지만 겁니다 — 1페이지 아래쪽에 뜨거나 "
                    "안 뜰 수 있고, 안 뜨면 돈이 나가지 않습니다")}


def select(df: pd.DataFrame, device_file: dict[str, Any] | None, rule: BidRule, *,
           registered: set[str] | None = None, evidence: dict[str, Any] | None = None) -> dict[str, Any]:
    """워크북 한 장 → 등록 후보(순위·입찰가·사유)와 빠진 말(관문·사유).

    `df` 는 `console_data._frame("all")` 에 `_with_channel` 을 붙인 표다.
    네이버를 부르지 않는다 — 화면이 열릴 때마다 계정을 두드리지 않는다.
    """
    have = {_squash(k) for k in (registered or set())}
    dev = _device_table(device_file)
    rows: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []
    already: list[dict[str, Any]] = []
    counts = {g["id"]: 0 for g in GATES}
    seen: set[str] = set()
    if df is None or df.empty or "키워드" not in df:
        return _pack(rows, excluded, already, counts, rule, device_file, 0, evidence)

    for item in df.to_dict("records"):
        kw = _text(item.get("키워드"))
        key = _squash(kw)
        if not kw or key in seen:
            continue
        seen.add(key)
        gate, why = gate_of(item)
        if gate:
            counts[gate] += 1
            # 산재와 무관한 말은 수만 줄이라 목록에 싣지 않는다 — 개수만 센다.
            if gate != "relevant":
                excluded.append({"keyword": kw, "gate": gate, "why": why})
            continue
        tier = tier_of(item)
        masked = MASKED_NOTE in _text(item.get("검색량비고"))
        volume = _num(item.get("총검색량"))
        # 이 계정 실측이 충분하면 그것으로 값을 정한다. 모자라면 네이버 추정 규칙(`bid_for`)으로.
        bid = (bid_from_evidence(item, dev.get(kw), rule, evidence) if evidence and evidence.get("usable")
               else bid_for(item, dev.get(kw), rule))
        vol_text = "월 검색 10회 미만(네이버가 가림)" if masked else (f"월 검색 {int(volume):,}회" if volume is not None else "월 검색 모름")
        ads_n = int(_num(item.get("노출광고수")) or 0)
        out = {
            "keyword": kw, "tier": tier, "tier_name": TIER_BY_ID[tier]["name"],
            # 왜 후보인가 — 가격이 아니라 관문(산재 관련 · 상담 의도 · 찾는 사람 있음)을 넘은 근거.
            "why_in": (f"산재 관련 · 상담으로 이어지는 말 · {vol_text} · 광고주 {ads_n}곳"
                       f"{'(돈을 걸고 있는 곳이 있어 수요가 증명됨)' if ads_n else ''} · {TIER_BY_ID[tier]['name']}"),
            "recommended": bool(TIER_BY_ID[tier]["default"]),
            "checked": False,
            "volume": None if masked or volume is None else int(volume),
            "hidden": masked,
            "ads": int(_num(item.get("노출광고수")) or 0),
            "intent": _text(item.get("검색의도")) or None,
            "disease": _text(item.get("매칭질병")) or None,
            "job": _text(item.get("매칭직종")) or None,
            **bid,
        }
        if key in have:
            counts["fresh"] += 1
            already.append(out)
            continue
        # 🔴 값을 모르는 말(네이버가 70원만 줌)은 후보에 올리지 않는다 (2026-10-13, 대표님 지시).
        #    70원은 가격이 아니라 「모름」이다. 이 계정 실측으로 70원이 확인된 말은 `source` 가 달라서 남는다.
        if out["source"] == "모름":
            counts["price"] += 1
            excluded.append({"keyword": kw, "gate": "price",
                             "why": "네이버가 값을 모릅니다(70원은 가격이 아니라 「모름」) — 값이 생기면 다시 후보에 나옵니다"})
            continue
        rows.append(out)

    def order(r: dict[str, Any]) -> tuple:
        return (r["tier"], 0 if r["volume"] is not None else 1, -r["ads"],
                -(r["volume"] or 0), r["keyword"])

    rows.sort(key=order)
    already.sort(key=order)
    return _pack(rows, excluded, already, counts, rule, device_file, len(seen), evidence)


def _pack(rows, excluded, already, counts, rule: BidRule, device_file, total,
          evidence: dict[str, Any] | None = None) -> dict[str, Any]:
    tiers = []
    for t in TIERS:
        mine = [r for r in rows if r["tier"] == t["tier"]]
        tiers.append({**t, "count": len(mine)})
    capped = sum(1 for r in rows if r["capped"])
    unknown = sum(1 for r in rows if r["source"] == "모름")
    unknown_hard = sum(1 for r in rows if r["source"] == "모름" and r.get("competitive"))
    return {
        "rows": rows,
        "excluded": excluded,
        "already": already,
        "gates": [{**g, "dropped": counts[g["id"]]} for g in GATES],
        "tiers": tiers,
        "total": total,
        "bid_rule": {
            "device": rule.device, "basis": rule.basis,
            "max_bid": rule.max_bid, "daily_budget": rule.daily_budget, "cap": rule.cap,
            "floor": MIN_BID_FLOOR,
            "prices_collected": (device_file or {}).get("수집일"),
            "capped": capped, "unknown": unknown, "unknown_hard": unknown_hard,
            "mode": "실측" if evidence and evidence.get("usable") else "네이버 추정",
            "text": ((f"입찰가는 이 계정 실측으로 정합니다 — 1페이지 비율이 60% 이상이었던 가장 싼 값에서 "
                      f"시작하고, 2주 뒤 안 뜨면 90% 이상이었던 값으로 올립니다(위 표). 네이버 추정은 이 계정 실측과 크게 "
                      f"어긋나 참고로만 보여 드립니다. 어느 값이든 한도 {rule.cap:,}원(「클릭 한 번 최대」 {rule.max_bid:,}원과 "
                      f"하루 예산의 절반 {int(rule.daily_budget * DAILY_BID_RATIO):,}원 중 작은 값)을 넘지 않습니다.")
                     if evidence and evidence.get("usable") else
                     f"입찰가는 {rule.device} {rule.basis}(네이버 추정)를 겁니다. 그 값이 한도 "
                     f"{rule.cap:,}원을 넘으면 한도까지만 걸고, 값을 모르면(네이버가 {MIN_BID_FLOOR}원만 주는 경우 포함) "
                     f"후보에서 뺍니다 — {MIN_BID_FLOOR}원은 가격이 아니라 «모른다»는 표시입니다. "
                     f"한도는 「클릭 한 번 최대」 {rule.max_bid:,}원과 하루 예산의 절반 "
                     f"{int(rule.daily_budget * DAILY_BID_RATIO):,}원 중 작은 값입니다."),
        },
    }


def pick(result: dict[str, Any], keywords: list[str]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """고른 검색어 → (등록할 줄, 못 넣는 것 + 사유). **화면이 보낸 입찰가는 쓰지 않는다.**"""
    by_key = {_squash(r["keyword"]): r for r in result.get("rows") or []}
    done = {_squash(r["keyword"]) for r in result.get("already") or []}
    out_ex = {_squash(r["keyword"]): r for r in result.get("excluded") or []}
    chosen, skipped, seen = [], [], set()
    for kw in keywords:
        key = _squash(kw)
        if not key or key in seen:
            continue
        seen.add(key)
        if key in by_key:
            chosen.append(by_key[key])
        elif key in done:
            skipped.append({"keyword": kw, "why": "이미 이 계정에 광고로 들어 있습니다"})
        elif key in out_ex:
            skipped.append({"keyword": kw, "why": out_ex[key]["why"]})
        else:
            skipped.append({"keyword": kw, "why": "수집한 키워드 표에 없거나 산재 관련 판정에서 빠진 말입니다"})
    return chosen, skipped
