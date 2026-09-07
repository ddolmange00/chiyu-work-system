"""파워링크 실제 집행 성과 회수 (노출·클릭·광고비).

키워드 발굴(`/keywordstool`)은 "전국에서 얼마나 검색되는가"를 보는 시장 데이터이고,
이 모듈은 "내 광고가 실제로 얼마나 노출·클릭됐고 얼마를 썼는가"를 가져온다.
지표 정의서의 ① 노출·도달 / ② 유입(클릭) 단계에 값을 공급하는 것이 목적이다.

중요 — 이 모듈이 돌려주는 값은 `.env` 의 CUSTOMER_ID 가 가리키는 **그 광고계정**의
실적이다. 계정이 사무소 것이 아니면 숫자는 나오지만 우리 사무소 성과가 아니다.
그래서 `diagnose()` 로 "등록 키워드가 산재 업종과 맞는지" 를 먼저 점검한다.
"""

from __future__ import annotations

import calendar
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Callable, Sequence

import pandas as pd

from .api import NaverAdsClient
from .seeds import Vocabulary

# 캠페인 유형 코드 -> 사람이 읽는 이름
CAMPAIGN_TYPE = {
    "WEB_SITE": "파워링크",
    "SHOPPING": "쇼핑검색",
    "POWER_CONTENTS": "파워컨텐츠",
    "BRAND_SEARCH": "브랜드검색",
    "PLACE": "플레이스",
}


@dataclass
class AdEntity:
    """광고계정 구조 한 줄 (키워드 단위)."""

    campaign_id: str
    campaign_name: str
    campaign_type: str
    campaign_status: str
    adgroup_id: str
    adgroup_name: str
    adgroup_status: str
    keyword_id: str
    keyword: str
    bid_amount: int


@dataclass
class PerformanceOutput:
    since: str
    until: str
    keywords: pd.DataFrame
    campaigns: pd.DataFrame
    dashboard: dict[str, Any]
    diagnosis: list[str] = field(default_factory=list)
    api_calls: int = 0


def month_range(month: str) -> tuple[str, str]:
    """'2026-07' -> ('2026-07-01', '2026-07-31'). 당월이면 어제까지로 잘라준다."""
    year, mon = (int(x) for x in month.split("-")[:2])
    last = calendar.monthrange(year, mon)[1]
    start = date(year, mon, 1)
    end = date(year, mon, last)
    today = date.today()
    if end >= today:
        # 오늘 데이터는 집계가 끝나지 않아 과소 집계된다 -> 어제까지만 본다.
        end = min(end, date.fromordinal(today.toordinal() - 1))
    if end < start:
        raise ValueError(f"{month} 은 아직 집계할 기간이 없습니다 (월 1일)")
    return start.isoformat(), end.isoformat()


def previous_month(today: date | None = None) -> str:
    """직전 달 'YYYY-MM'. 월간 리포트의 기본 대상 기간."""
    today = today or date.today()
    year, mon = today.year, today.month - 1
    if mon == 0:
        year, mon = year - 1, 12
    return f"{year:04d}-{mon:02d}"


def fetch_structure(
    client: NaverAdsClient,
    progress: Callable[[str], None] | None = None,
) -> list[AdEntity]:
    """캠페인 -> 광고그룹 -> 키워드를 모두 펼쳐 온다."""
    say = progress or (lambda msg: None)
    entities: list[AdEntity] = []

    campaigns = client.campaigns()
    say(f"  캠페인 {len(campaigns)}개")
    for camp in campaigns:
        camp_id = camp.get("nccCampaignId", "")
        camp_type = CAMPAIGN_TYPE.get(camp.get("campaignTp", ""), camp.get("campaignTp", ""))
        for group in client.adgroups(camp_id):
            group_id = group.get("nccAdgroupId", "")
            for kw in client.adgroup_keywords(group_id):
                entities.append(
                    AdEntity(
                        campaign_id=camp_id,
                        campaign_name=camp.get("name", ""),
                        campaign_type=camp_type,
                        campaign_status=camp.get("status", ""),
                        adgroup_id=group_id,
                        adgroup_name=group.get("name", ""),
                        adgroup_status=group.get("status", ""),
                        keyword_id=kw.get("nccKeywordId", ""),
                        keyword=kw.get("keyword", ""),
                        bid_amount=int(kw.get("bidAmt") or 0),
                    )
                )
    say(f"  등록 키워드 {len(entities)}개")
    return entities


def diagnose(
    entities: Sequence[AdEntity],
    vocab: Vocabulary | None = None,
) -> list[str]:
    """이 광고계정이 '산재 노무사 사무소 계정' 으로 보이는지 점검한다.

    계정을 잘못 연결하면 숫자는 정상적으로 나오는데 전혀 다른 업종의 실적이
    리포트에 실린다. 조용히 틀리는 것이 가장 위험하므로 명시적으로 경고한다.
    """
    notes: list[str] = []
    if not entities:
        notes.append("이 계정에 등록된 캠페인·키워드가 없습니다. 광고를 집행 중인 계정인지 확인하세요.")
        return notes

    vocab = vocab or Vocabulary.load()
    terms = {"산재", "산업재해", "노무사", "노무법인", "장해", "휴업급여", "유족", "근로복지공단"}
    terms.update(vocab.diseases)
    terms.update(vocab.jobs)

    def looks_related(keyword: str) -> bool:
        flat = "".join(keyword.split())
        return any("".join(t.split()) in flat for t in terms if t)

    related = [e for e in entities if looks_related(e.keyword)]
    ratio = len(related) / len(entities)
    if not related:
        samples = ", ".join(e.keyword for e in entities[:5])
        notes.append(
            f"등록 키워드 {len(entities)}개 중 산재 관련 키워드가 0개입니다 (예: {samples}). "
            "이 계정은 사무소 광고계정이 아닐 가능성이 높습니다 — .env 의 인증정보를 확인하세요."
        )
    elif ratio < 0.3:
        notes.append(
            f"등록 키워드 {len(entities)}개 중 산재 관련이 {len(related)}개"
            f"({ratio:.0%})뿐입니다. 계정이 맞는지 확인이 필요합니다."
        )

    active = [e for e in entities if e.campaign_status not in ("PAUSED", "DELETED")]
    if not active:
        notes.append(
            "모든 캠페인이 중지(PAUSED) 상태입니다. 중지 기간의 노출·클릭은 0으로 집계됩니다."
        )
    return notes


def _totals(frame: pd.DataFrame) -> dict[str, Any]:
    """대시보드 파워링크 행에 붙일 집계값. 분모가 0이면 None(=산출 불가)."""
    imp = int(frame["노출수"].sum())
    clk = int(frame["클릭수"].sum())
    cost = int(round(frame["광고비"].sum()))
    return {
        "노출수": imp,
        "클릭수": clk,
        "광고비": cost,
        "CTR": (clk / imp) if imp else None,
        "CPC": (cost / clk) if clk else None,
    }


def collect(
    client: NaverAdsClient,
    month: str | None = None,
    vocab: Vocabulary | None = None,
    progress: Callable[[str], None] | None = None,
) -> PerformanceOutput:
    """한 달치 파워링크 성과를 키워드·캠페인 단위로 회수한다."""
    say = progress or (lambda msg: None)
    month = month or previous_month()
    since, until = month_range(month)
    started_calls = client.call_count

    say(f"[광고 성과] {month} ({since} ~ {until}) 실적을 회수합니다.")
    entities = fetch_structure(client, progress=say)
    notes = diagnose(entities, vocab)
    for note in notes:
        say(f"  ! {note}")

    keyword_ids = [e.keyword_id for e in entities if e.keyword_id]
    campaign_ids = sorted({e.campaign_id for e in entities if e.campaign_id})

    kw_stats = client.stats(keyword_ids, since, until) if keyword_ids else {}
    camp_stats = client.stats(campaign_ids, since, until) if campaign_ids else {}
    say(f"  실적이 있는 키워드 {len(kw_stats)}개 / 캠페인 {len(camp_stats)}개")

    def row(entity: AdEntity) -> dict[str, Any]:
        stat = kw_stats.get(entity.keyword_id, {})
        imp = int(stat.get("impCnt", 0))
        clk = int(stat.get("clkCnt", 0))
        cost = int(round(float(stat.get("salesAmt", 0))))
        return {
            "키워드": entity.keyword,
            "광고유형": entity.campaign_type,
            "캠페인": entity.campaign_name,
            "광고그룹": entity.adgroup_name,
            # 🔴 «지금 몇 위인가» 를 버리고 있었다 (2026-08-30). `avgRnk` 는
            #    이미 `STATS_FIELDS` 로 받아 오는데 저장을 안 했다. 그것이
            #    없으면 「1페이지 밖으로 밀렸다」를 판정할 수 없다.
            "평균순위": round(float(stat.get("avgRnk") or 0), 1) or None,
            "입찰가": entity.bid_amount or None,
            "캠페인상태": entity.campaign_status,
            "노출수": imp,
            "클릭수": clk,
            "광고비": cost,
            "CTR": (clk / imp) if imp else None,
            "실제CPC": (cost / clk) if clk else None,
            "평균노출순위": float(stat.get("avgRnk", 0)) or None,
            "입찰가": entity.bid_amount,
            "집계기간": f"{since}~{until}",
        }

    keywords = pd.DataFrame([row(e) for e in entities])
    if not keywords.empty:
        keywords = keywords.sort_values(
            ["광고비", "클릭수", "노출수"], ascending=False
        ).reset_index(drop=True)

    camp_rows = []
    for camp_id in campaign_ids:
        sample = next(e for e in entities if e.campaign_id == camp_id)
        stat = camp_stats.get(camp_id, {})
        imp = int(stat.get("impCnt", 0))
        clk = int(stat.get("clkCnt", 0))
        cost = int(round(float(stat.get("salesAmt", 0))))
        camp_rows.append(
            {
                "캠페인": sample.campaign_name,
                "광고유형": sample.campaign_type,
                "상태": sample.campaign_status,
                "노출수": imp,
                "클릭수": clk,
                "광고비": cost,
                "CTR": (clk / imp) if imp else None,
                "실제CPC": (cost / clk) if clk else None,
            }
        )
    campaigns = pd.DataFrame(camp_rows)

    # 대시보드의 '파워링크' 행에 넣을 값은 파워링크 캠페인만 골라 집계한다.
    powerlink = keywords[keywords["광고유형"] == "파워링크"] if not keywords.empty else keywords
    dashboard = _totals(powerlink) if not powerlink.empty else _totals(keywords) if not keywords.empty else {
        "노출수": 0, "클릭수": 0, "광고비": 0, "CTR": None, "CPC": None
    }
    dashboard["집계기간"] = f"{since} ~ {until}"
    dashboard["대상"] = "파워링크 캠페인" if not powerlink.empty else "해당 캠페인 없음"

    return PerformanceOutput(
        since=since,
        until=until,
        keywords=keywords,
        campaigns=campaigns,
        dashboard=dashboard,
        diagnosis=notes,
        api_calls=client.call_count - started_calls,
    )
