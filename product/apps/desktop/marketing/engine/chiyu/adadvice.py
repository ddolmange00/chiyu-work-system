"""검색어마다 «지워도 된다 / 올려라 / 내려도 된다 / 그대로 / 지켜보자» — 근거와 목표 입찰가를 함께.

## 왜 이 파일이 생겼나 (2026-09-28, 대표님 지시)

> "안 뜨는 검색어나 그런 거 입찰가 수정 추천을 … 어떤 키워드는 지워도 될 거 같다, 꼭 필요하면
>  입찰가 좀 올려라, 어떤 거는 입찰가가 과하다 내려도 될 거 같다. 그중에서도 이 키워드 1페이지
>  올릴 거면 입찰가 최소 이 정도는 해야 한다"

## 근거는 이 계정 실측이다

가격은 `console_data._bid_evidence`(입찰가마다 실제로 몇 위에 떴나)로 정한다. 네이버 순위별 입찰가
추정은 이 계정 실측과 크게 어긋났으므로(«산재보험» 1페이지 추정 3,560원 → 실제 70원에 3.4위)
**참고로만** 붙인다.

    올릴 값(1페이지 최소)  지금 입찰가보다 비싼 값 중 1페이지 비율이 STEP_RATE 이상인 가장 싼 값
    내릴 값               지금 입찰가보다 싼 값 중 1페이지 비율이 LOWER_RATE 이상인 가장 비싼 값(한 단계씩)

## 판정 순서 (처음 맞는 것 하나)

    꺼짐       꺼 둔 말 — 선별 기준 밖이면 «지워도 됨», 아니면 판정하지 않는다
    지켜보기   등록 WAIT_DAYS 일이 안 됐고 노출이 0 — 아직 실측이 없다
    지워도 됨  선별 기준 밖(산재 관련 약함 · 상담 의도 없음 등)
    올리세요   노출 0, 또는 평균 순위가 1페이지(모바일 5위) 밖 — 범위 넓은 말(4순위)이면
               «꼭 필요하면 올리고, 아니면 지워도 됨»
    지워도 됨  노출 DEAD_IMP 회 이상인데 클릭 0 — 보이는데 아무도 안 누르는 말
    내려도 됨  평균 LOWER_RANK 위 이내 + 더 싼 값에서도 1페이지가 났던 기록이 있음
    그대로     1페이지 안

⚠️ 문의가 붙은 말(문의 귀속)은 이 파일이 모른다 — 금고에 있다. 화면이 «지워도 됨»을 «남기세요»로
   바꿔 적는다(`adSetup.tsx` KeywordBoard). 검색어별 전환을 아직 재지 않았으므로 이 판정은
   «눈길을 줄 자리»이지 자동 조치가 아니다 — 적용은 사람이 확인창을 눌러야 나간다.
⚠️ 평균 순위에는 확장검색 노출이 섞여 있고, 성과 파일의 입찰가는 지금 걸린 값이다.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

PAGE_MOBILE = 5
WAIT_DAYS = 14
DEAD_IMP = 1_000
LOWER_RANK = 2.5
STEP_RATE = 0.9
LOWER_RATE = 0.6

LABEL = {"delete": "지워도 됨", "raise": "올리세요", "lower": "내려도 됨", "keep": "그대로",
         "wait": "지켜보기", "off": "꺼져 있음"}


def _age_days(registered_at: Any, now: datetime | None = None) -> int | None:
    text = str(registered_at or "").strip()
    if not text:
        return None
    try:
        when = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    now = now or datetime.now(when.tzinfo)
    return max((now - when).days, 0)


def _levels(evidence: dict[str, Any] | None) -> list[dict[str, Any]]:
    return list((evidence or {}).get("levels") or [])


def raise_target(bid: int, evidence: dict[str, Any] | None) -> dict[str, Any] | None:
    """1페이지로 올리려면 최소 얼마 — 지금보다 비싼 값 중 1페이지 비율이 STEP_RATE 이상인 가장 싼 값."""
    for lv in _levels(evidence):
        if lv["bid"] > bid and lv["n"] >= 3 and lv["rate"] >= STEP_RATE:
            return lv
    return None


def lower_target(bid: int, evidence: dict[str, Any] | None) -> dict[str, Any] | None:
    """한 단계 내릴 값 — 지금보다 싼 값 중 1페이지 비율이 LOWER_RATE 이상인 가장 비싼 값."""
    best = None
    for lv in _levels(evidence):
        if lv["bid"] < bid and lv["n"] >= 3 and lv["rate"] >= LOWER_RATE:
            best = lv
    return best


def _lv_text(lv: dict[str, Any], days: int) -> str:
    return f"이 계정에서 {lv['bid']:,}원으로 건 {lv['n']}개 중 {lv['page1']}개가 {days}일 평균 1페이지"


def advise(row: dict[str, Any], evidence: dict[str, Any] | None, cap: int | None,
           now: datetime | None = None) -> dict[str, Any]:
    """그룹 검색어 한 줄(`adaccount.keyword_view` + 성과 · 선별 판단 · 1페이지 값) → 권장 하나."""
    bid = int(row.get("bid") or 0)
    perf = row.get("perf") or {}
    imp, clk = int(perf.get("imp") or 0), int(perf.get("clk") or 0)
    cost = int(perf.get("cost") or 0)
    rank = perf.get("avg_rank")
    rank = float(rank) if isinstance(rank, (int, float)) else None
    days = int((evidence or {}).get("days") or 90)
    verdict = row.get("verdict") or {}
    # «수집 대기»(산재 관련 판정은 통과, 아직 수집 표에 없음)는 기준 밖이 아니다 — 성과로 판정한다.
    out_of = not verdict.get("in") and not verdict.get("pending")
    broad = verdict.get("tier") == 4
    age = _age_days(row.get("registered_at"), now)
    ref = ((row.get("page1") or {}).get("모바일") or {})
    ref_text = (f" · 네이버 추정 1페이지 끝 {int(ref['last']):,}원(참고 — 이 계정 실측보다 크게 비쌌습니다)"
                if ref.get("last") and not ref.get("last_unknown") else "")
    perf_text = (f"{days}일 노출 {imp:,} · 클릭 {clk:,} · 비용 {cost:,}원" + (f" · 평균 {rank:g}위" if rank else ""))

    def out(action: str, reason: str, target: int | None = None, minimum: int | None = None) -> dict[str, Any]:
        return {"action": action, "label": LABEL[action], "reason": reason,
                "target_bid": target, "min_page1_bid": minimum}

    if not row.get("on"):
        if out_of:
            return out("delete", f"꺼져 있고 선별 기준 밖입니다({verdict.get('gate') or ''}: {verdict.get('why') or ''}) — 지워도 됩니다.")
        return out("off", "꺼 둔 말입니다. 켜면 판정합니다.")
    if age is not None and age < WAIT_DAYS and imp == 0:
        return out("wait", f"등록 {age}일째라 아직 실측이 없습니다 — {WAIT_DAYS}일 실측을 본 뒤 판정합니다.")
    if out_of:
        return out("delete", f"선별 기준 밖입니다({verdict.get('gate') or '기준'}: {verdict.get('why') or ''}). "
                             f"{perf_text} — 상담으로 이어지기 어려운 말이라 지워도 됩니다. 문의가 붙은 적이 있으면 남기세요.")

    def raise_advice(why: str) -> dict[str, Any]:
        lv = raise_target(bid, evidence)
        if lv is None:
            return out("raise", f"{why} 이 계정 실측에는 지금보다 비싼 값으로 1페이지가 확실했던 기록이 없어 최소값을 "
                                f"말할 수 없습니다{ref_text}. 한 단계씩 올려 보고 2주 뒤 다시 봅니다.")
        minimum = int(lv["bid"])
        if cap is not None and minimum > cap:
            return out("raise", f"{why} 1페이지로 올리려면 최소 {minimum:,}원이 필요한데({_lv_text(lv, days)}) 한도 "
                                f"{cap:,}원으로는 못 올립니다 — 한도를 올리거나 지우세요{ref_text}.", None, minimum)
        tail = " 범위가 넓은 말이라 꼭 필요할 때만 올리고, 아니면 지워도 됩니다." if broad else ""
        return out("raise", f"{why} 1페이지로 올리려면 최소 {minimum:,}원 — {_lv_text(lv, days)}였습니다{ref_text}.{tail}",
                   minimum, minimum)

    if imp == 0:
        return raise_advice(f"{days}일 노출 0 — 지금 {bid:,}원으로는 뜨지 않습니다.")
    if rank is not None and rank > PAGE_MOBILE:
        return raise_advice(f"평균 {rank:g}위로 1페이지({PAGE_MOBILE}위까지) 밖입니다({perf_text}).")
    if imp >= DEAD_IMP and clk == 0:
        return out("delete", f"{perf_text} — 노출은 되는데 아무도 누르지 않는 말입니다. 지우거나 끄는 편이 낫습니다.")
    if rank is not None and rank <= LOWER_RANK:
        lv = lower_target(bid, evidence)
        if lv is not None:
            cpc = f" · 실제 클릭당 {round(cost / clk):,}원" if clk else ""
            return out("lower", f"평균 {rank:g}위로 1페이지 끝({PAGE_MOBILE}위)까지 여유가 큽니다{cpc}. "
                                f"비용을 줄이려면 {lv['bid']:,}원으로 내려 볼 만합니다 — {_lv_text(lv, days)}"
                                f"({int(lv['rate'] * 100)}%)였습니다. 순위는 조금 내려갈 수 있고, 표본이 작으니 2주 뒤 다시 봅니다.",
                       int(lv["bid"]))
    return out("keep", f"{perf_text} — 1페이지 안입니다. 그대로 둡니다.")
