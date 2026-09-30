"""검색광고 성과 한눈에 — 캠페인·광고그룹·광고 문구·검색어의 기간 성과와 일별 추세.

2026-09-29 대표님: "저거들도 대시보드에서 관리 편하게 하자 … 표랑 차트 같은 거 해서 한눈에 보이게 …
광고별, 그룹별 성과 같은 거 … 어떤 게 지금 성과가 좋은지 보이면 좋겠네". 네이버 광고관리자의
광고그룹 화면(일별 노출·클릭 차트 + 표)을 앱 안에서 계정 전체로 본다.

읽기만 한다. 네이버 `/stats` 두 가지를 쓴다.
  · `stats(ids, 기간)` — ID 여럿의 기간 합계(캠페인·그룹·소재·키워드 ID 를 섞어도 된다, 100개씩)
  · `stats_breakdown(id, 기간, "day")` — ID 하나의 일별(캠페인·그룹마다)
같은 길이의 **직전 기간** 합계도 받아 «지난 기간보다 늘었나»를 보인다.

⚠️ `stats` 는 실적이 없는 ID 를 응답에서 뺀다 — 없으면 0 으로 둔다(조회 실패와 구분하지 않는다).
⚠️ 기간은 **어제까지**다. 오늘 값은 네이버가 아직 집계 중이라 하루 중에 계속 바뀐다.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from .adaccount import ALLOWED_CAMPAIGN_TP, _parallel, made_here

PERIODS = (7, 14, 30, 90)


def _metrics(st: dict[str, Any] | None) -> dict[str, Any]:
    st = st or {}
    imp = int(st.get("impCnt") or 0)
    clk = int(st.get("clkCnt") or 0)
    cost = int(round(float(st.get("salesAmt") or 0)))
    rank = float(st.get("avgRnk") or 0) or None
    return {"imp": imp, "clk": clk, "cost": cost,
            "ctr": round(clk / imp * 100, 2) if imp else None,
            "cpc": int(round(cost / clk)) if clk else None,
            "rank": round(rank, 1) if rank else None}


def _sum(rows: list[dict[str, Any]]) -> dict[str, Any]:
    imp = sum(r["imp"] for r in rows)
    clk = sum(r["clk"] for r in rows)
    cost = sum(r["cost"] for r in rows)
    # 평균 순위는 노출 가중 — 노출이 많은 쪽 순위가 합계 순위를 정한다.
    ranked = [(r["rank"], r["imp"]) for r in rows if r.get("rank") and r["imp"]]
    weight = sum(w for _, w in ranked)
    return {"imp": imp, "clk": clk, "cost": cost,
            "ctr": round(clk / imp * 100, 2) if imp else None,
            "cpc": int(round(cost / clk)) if clk else None,
            "rank": round(sum(r * w for r, w in ranked) / weight, 1) if weight else None}


def _daily(rows: list[dict[str, Any]]) -> dict[str, dict[str, int]]:
    out: dict[str, dict[str, int]] = {}
    for r in rows or []:
        d = str(r.get("dateStart") or "")[:10]
        if not d:
            continue
        cell = out.setdefault(d, {"imp": 0, "clk": 0, "cost": 0})
        cell["imp"] += int(r.get("impCnt") or 0)
        cell["clk"] += int(r.get("clkCnt") or 0)
        cell["cost"] += int(round(float(r.get("salesAmt") or 0)))
    return out


def _series(days: list[str], by_day: dict[str, dict[str, int]]) -> list[dict[str, Any]]:
    """빈 날도 0 으로 채운 일별 줄 — 차트가 날짜를 건너뛰지 않게."""
    return [{"date": d, **by_day.get(d, {"imp": 0, "clk": 0, "cost": 0})} for d in days]


def dashboard(client, days: int = 7, *, today: date | None = None) -> dict[str, Any]:
    days = days if days in PERIODS else 7
    today = today or date.today()
    until = today - timedelta(days=1)
    since = until - timedelta(days=days - 1)
    p_until = since - timedelta(days=1)
    p_since = p_until - timedelta(days=days - 1)
    day_list = [(since + timedelta(days=i)).isoformat() for i in range(days)]

    ours = made_here(str(getattr(client.settings, "customer_id", "") or "") or None)
    cps = client.campaigns() or []
    groups_of = _parallel(lambda cp: client.adgroups(cp.get("nccCampaignId")) or [], cps)
    pairs = [(cp, ag) for cp, ags in zip(cps, groups_of) for ag in ags]
    site = [(cp, ag) for cp, ag in pairs if str(cp.get("campaignTp") or "") == ALLOWED_CAMPAIGN_TP]
    jobs = [("kw", ag.get("nccAdgroupId")) for _, ag in site] + [("ad", ag.get("nccAdgroupId")) for _, ag in pairs]
    got = dict(zip(jobs, _parallel(lambda job: (client.adgroup_keywords(job[1]) if job[0] == "kw"
                                                 else client.adgroup_ads(job[1])) or [], jobs)))

    # 🔴 종류별로 따로 묻는다 — 캠페인·그룹·소재·키워드 ID 를 한 요청에 섞었더니 기간 합계가 전부
    #    비어 왔다(2026-09-29 실계정, 일별은 정상). 키워드만 보내는 `collect_perf` 는 잘 됐다.
    kinds = [
        [cp.get("nccCampaignId") for cp in cps],
        [ag.get("nccAdgroupId") for _, ag in pairs],
        [a.get("nccAdId") for (kind, _), ads in got.items() if kind == "ad" for a in ads],
        [k.get("nccKeywordId") for (kind, _), kws in got.items() if kind == "kw" for k in kws],
    ]
    ranges = [(since.isoformat(), until.isoformat()), (p_since.isoformat(), p_until.isoformat())]
    jobs2 = [(r, [i for i in ids if i]) for r in range(2) for ids in kinds]
    parts = _parallel(lambda job: client.stats(job[1], *ranges[job[0]]) if job[1] else {}, jobs2)
    now_stats: dict[str, Any] = {}
    prev_stats: dict[str, Any] = {}
    for (r, _), part in zip(jobs2, parts):
        (now_stats if r == 0 else prev_stats).update(part or {})
    # 일별 — 캠페인마다 · 광고그룹마다(차트를 캠페인·그룹으로 좁혀 볼 수 있게).
    daily_ids = [cp.get("nccCampaignId") for cp in cps] + [ag.get("nccAdgroupId") for _, ag in pairs]
    daily_rows = _parallel(lambda eid: client.stats_breakdown(eid, since.isoformat(), until.isoformat(), "day"),
                           daily_ids)
    series = {eid: _series(day_list, _daily(rows)) for eid, rows in zip(daily_ids, daily_rows)}

    def row(eid: str) -> dict[str, Any]:
        cur = _metrics(now_stats.get(eid))
        prev = _metrics(prev_stats.get(eid))
        return {**cur, "prev": {"imp": prev["imp"], "clk": prev["clk"], "cost": prev["cost"]}}

    campaigns = [{"id": cp.get("nccCampaignId"), "name": cp.get("name"), "type": cp.get("campaignTp"),
                  "on": not bool(cp.get("userLock")), "ours": cp.get("nccCampaignId") in ours["campaigns"],
                  "groups": len(ags), **row(cp.get("nccCampaignId"))} for cp, ags in zip(cps, groups_of)]
    groups = [{"id": ag.get("nccAdgroupId"), "name": ag.get("name"), "campaign_id": cp.get("nccCampaignId"),
               "campaign": cp.get("name"), "type": cp.get("campaignTp"), "on": not bool(ag.get("userLock")),
               "ours": ag.get("nccAdgroupId") in ours["adgroups"],
               "keywords": len(got.get(("kw", ag.get("nccAdgroupId")), [])),
               **row(ag.get("nccAdgroupId"))} for cp, ag in pairs]
    by_group = {ag.get("nccAdgroupId"): (cp, ag) for cp, ag in pairs}
    ads = []
    keywords = []
    for (kind, gid), items in got.items():
        cp, ag = by_group[gid]
        base = {"group_id": gid, "group": ag.get("name"), "campaign_id": cp.get("nccCampaignId"),
                "campaign": cp.get("name")}
        for item in items:
            if kind == "ad":
                body = item.get("ad") or {}
                ads.append({"id": item.get("nccAdId"), **base, "type": item.get("type"),
                            "title": body.get("headline") or item.get("type") or "",
                            "description": body.get("description") or "",
                            "on": not bool(item.get("userLock")), "inspect": item.get("inspectStatus"),
                            **row(item.get("nccAdId"))})
            else:
                use_group = bool(item.get("useGroupBidAmt"))
                keywords.append({"id": item.get("nccKeywordId"), **base, "keyword": item.get("keyword"),
                                 "on": not bool(item.get("userLock")),
                                 "bid": int(ag.get("bidAmt") or 0) if use_group else int(item.get("bidAmt") or 0),
                                 **row(item.get("nccKeywordId"))})

    # 등록 목록 밖 — 그룹 합계에서 등록 검색어 합을 뺀 나머지. 2026-09-29 실계정에서 「소음성난청_산재」
    # 광고비의 86%가 여기였다(등록 검색어 12개 합 1,152원 / 그룹 8,170원). 확장검색(비슷한 검색어에 노출)과
    # 기간 중 지운 검색어가 여기에 든다 — 어느 검색어였는지는 `/stats` 로는 알 수 없다.
    for g in groups:
        if g["type"] != ALLOWED_CAMPAIGN_TP:
            continue
        mine = [k for k in keywords if k["group_id"] == g["id"]]
        rest = {key: g[key] - sum(k[key] for k in mine) for key in ("imp", "clk", "cost")}
        prev_rest = {key: g["prev"][key] - sum(k["prev"][key] for k in mine) for key in ("imp", "clk", "cost")}
        if rest["imp"] <= 0 and rest["cost"] <= 0 and prev_rest["imp"] <= 0:
            continue
        rest = {key: max(0, value) for key, value in rest.items()}
        keywords.append({"id": f"{g['id']}-outside", "group_id": g["id"], "group": g["name"],
                         "campaign_id": g["campaign_id"], "campaign": g["campaign"],
                         "keyword": "(등록 목록 밖 — 확장검색·지운 검색어)", "outside": True, "on": True, "bid": 0,
                         **rest, "ctr": round(rest["clk"] / rest["imp"] * 100, 2) if rest["imp"] else None,
                         "cpc": int(round(rest["cost"] / rest["clk"])) if rest["clk"] else None, "rank": None,
                         "prev": {key: max(0, value) for key, value in prev_rest.items()},
                         "share": round(rest["cost"] / g["cost"] * 100) if g["cost"] else None})

    account_daily = {d: {"imp": 0, "clk": 0, "cost": 0} for d in day_list}
    for cp in cps:
        for cell in series.get(cp.get("nccCampaignId"), []):
            acc = account_daily[cell["date"]]
            for key in ("imp", "clk", "cost"):
                acc[key] += cell[key]
    totals = _sum([{k: c[k] for k in ("imp", "clk", "cost", "rank")} for c in campaigns])
    # 합계 칸은 차트와 같은 일별 합으로 맞춘다 — 두 값이 어긋나 보이면 안 된다.
    day_imp = sum(v["imp"] for v in account_daily.values())
    day_clk = sum(v["clk"] for v in account_daily.values())
    day_cost = sum(v["cost"] for v in account_daily.values())
    totals.update({"imp": day_imp, "clk": day_clk, "cost": day_cost,
                   "ctr": round(day_clk / day_imp * 100, 2) if day_imp else None,
                   "cpc": int(round(day_cost / day_clk)) if day_clk else None})
    prev_totals = _sum([{"imp": c["prev"]["imp"], "clk": c["prev"]["clk"], "cost": c["prev"]["cost"], "rank": None}
                        for c in campaigns])
    return {
        "period": {"since": since.isoformat(), "until": until.isoformat(), "days": days},
        "prev_period": {"since": p_since.isoformat(), "until": p_until.isoformat()},
        "totals": totals, "prev_totals": prev_totals,
        "daily": [{"date": d, **account_daily[d]} for d in day_list],
        "series": series,
        "campaigns": campaigns, "groups": groups, "ads": ads, "keywords": keywords,
    }
