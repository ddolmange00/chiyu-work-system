"""광고 계정 한눈에 보기 · 광고그룹 만들기 · 하루 예산 켜기 — 돈이 걸린 세 번째 모듈.

## 왜 이 파일이 생겼나 (2026-09-28, 대표님 지시)

> "그룹생성이랑 뭐랑 다 되게 하고 … 나같이 이런거 처음보는 사람도 ui 한번에
>  이해해서 등록하고 관리할 수 있게"

그때까지 이 도구는 **광고그룹을 만들지 않았다**(`adpush.pick_adgroup` 주석 — «실수했을
때 되돌릴 것이 늘어난다»). 그래서 그룹이 없거나 하루 예산이 꺼져 있으면 사무소가
네이버 광고관리자를 따로 열어야 했다. 실제로 연결 첫날 두 가지에 막혔다.

    ① 「소음성난청_산재」 그룹 — 하루 예산이 꺼져 있어(무제한) 등록 거부
    ② 새 그룹이 필요할 때 — 앱 안에서는 방법이 없음

## 🔴 무엇을 하고 무엇을 안 하나

    한다     광고그룹 만들기 — **하루 예산을 켠 채로만** 만든다. 소재(광고 문구)는
             사무소가 이미 검수 통과시킨 그룹의 것을 복사한다
    한다     캠페인 만들기 — 파워링크(웹사이트) 캠페인이 하나도 없을 때만.
             하루 예산을 켜고 **균등 소진(STANDARD)** 으로 만든다
    한다     광고그룹 하루 예산 켜기·바꾸기 — 설정의 「하루 최대」 이하로만
    안 한다  지우기 — 광고그룹·캠페인 삭제는 성과 이력까지 지운다. 광고관리자에서 한다
    안 한다  하루 예산 끄기(무제한) — 이 도구는 무제한 예산을 만들지 않는다
    안 한다  공유 예산 그룹의 예산 바꾸기 — 여러 그룹이 나눠 쓰는 돈이라 한 그룹에서 못 정한다

관문은 `adpush` 와 같은 것을 쓴다 — 계정 진단 통과 · `confirm=True` · 금액 상한을
**모듈이 다시** 검사(호출자가 준 값을 믿지 않는다) · 실행 뒤 **재조회로 확인**.

## 하루 예산은 세 겹이다

네이버에서 한 광고그룹이 하루에 쓸 수 있는 돈은 아래 중 **가장 작은 값**이다.

    광고그룹 하루 예산 (useDailyBudget + dailyBudget)
    광고그룹 공유 예산 (sharedBudgetId + sharedDailyBudget)
    캠페인 하루 예산   (캠페인 useDailyBudget + dailyBudget) — 그 캠페인의 그룹 전체가 나눠 쓴다

셋이 다 없으면 **무제한**이다. 전에는 광고그룹 칸 하나만 봐서, 캠페인에 예산을 걸어 둔
그룹도 «무제한»으로 막았다. 여기서는 셋을 다 보고, 셋 다 없을 때만 막는다.
"""

from __future__ import annotations

import os
import unicodedata
import uuid
from datetime import datetime
from typing import Any
from urllib.parse import urlparse

from .adpush import GuardFailed, _append_log, _ensure_env, limits_confirmed, month_ceiling, require_limits

ALLOWED_CAMPAIGN_TP = "WEB_SITE"
MONTH_DAYS = 30.4
# 네이버 파워링크 광고그룹 하나에 넣을 수 있는 키워드 수(광고관리자 안내 기준).
# 넘으면 네이버가 거절한다 — 그 전에 여기서 막고 새 그룹을 권한다.
GROUP_KEYWORD_LIMIT = 1_000
DEFAULT_DAILY_CEILING = 10_000
NAME_MAX = 30


def daily_ceiling() -> int:
    """광고그룹 하루 예산의 상한. 설정의 「하루 최대」(`CHIYU_MAX_DAILY_BUDGET`).

    🔴 요청 바디로는 못 올린다(CRIT-3 과 같은 규칙). 앱 설정 화면이 금고에 적고,
       엔진은 기동할 때 환경변수로 받는다.
    """
    _ensure_env()
    raw = os.getenv("CHIYU_MAX_DAILY_BUDGET", "").strip()
    try:
        value = int(raw) if raw else DEFAULT_DAILY_CEILING
    except ValueError:
        value = DEFAULT_DAILY_CEILING
    return value if value >= 70 else DEFAULT_DAILY_CEILING


def ad_period() -> dict[str, Any]:
    """사무소가 정한 광고 기간 — 일수 · 시작일 · 기간 총 한도(없으면 None). 금고가 환경변수로 넘긴다."""
    _ensure_env()
    try:
        days = max(int(os.getenv("CHIYU_AD_PERIOD_DAYS", "") or 14), 1)
    except ValueError:
        days = 14
    try:
        budget = int(os.getenv("CHIYU_AD_PERIOD_BUDGET", "") or 0) or None
    except ValueError:
        budget = None
    return {"days": days, "start": os.getenv("CHIYU_AD_PERIOD_START", "").strip() or None, "budget": budget}


def _int(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def effective_budget(campaign: dict[str, Any], group: dict[str, Any]) -> dict[str, Any]:
    """이 광고그룹이 하루에 쓸 수 있는 최대 금액과 그 근거. 없으면 `amount=None`(무제한)."""
    caps: list[tuple[str, int]] = []
    if group.get("useDailyBudget") and _int(group.get("dailyBudget")) > 0:
        caps.append(("광고그룹 하루 예산", _int(group.get("dailyBudget"))))
    if group.get("sharedBudgetId") and _int(group.get("sharedDailyBudget")) > 0:
        caps.append((f"공유 예산 「{group.get('sharedBudgetName') or group.get('sharedBudgetId')}」",
                     _int(group.get("sharedDailyBudget"))))
    if campaign.get("useDailyBudget") and _int(campaign.get("dailyBudget")) > 0:
        caps.append(("캠페인 하루 예산", _int(campaign.get("dailyBudget"))))
    if campaign.get("sharedBudgetId") and _int(campaign.get("sharedDailyBudget")) > 0:
        caps.append(("캠페인 공유 예산", _int(campaign.get("sharedDailyBudget"))))
    if not caps:
        return {"amount": None, "source": None, "parts": [],
                "text": "하루 예산이 켜져 있지 않습니다 — 네이버에서는 무제한이라는 뜻입니다"}
    source, amount = min(caps, key=lambda item: item[1])
    return {"amount": amount, "source": source,
            "parts": [{"source": s, "amount": a} for s, a in caps],
            "text": f"하루 최대 {amount:,}원 ({source})"}


def _blocked(campaign: dict[str, Any], group: dict[str, Any], budget: dict[str, Any]) -> str:
    """이 그룹에 등록하면 안 되는 이유. 없으면 빈 문자열."""
    if str(campaign.get("campaignTp") or "") != ALLOWED_CAMPAIGN_TP:
        return "파워링크(웹사이트) 캠페인이 아닙니다 — 이 도구는 파워링크에만 등록합니다"
    if budget["amount"] is None:
        return "하루 예산이 꺼져 있습니다(무제한) — 「하루 예산 켜기」를 누르면 설정의 하루 최대로 켭니다"
    ceiling = daily_ceiling()
    if budget["amount"] > ceiling:
        return (f"하루 예산 {budget['amount']:,}원이 설정의 하루 최대 {ceiling:,}원보다 큽니다 — "
                "「하루 예산 맞추기」를 누르거나 설정의 하루 최대를 올리세요")
    return ""


def site_of(channels: list[dict[str, Any]], channel_id: str | None) -> str | None:
    for ch in channels:
        if ch.get("nccBusinessChannelId") == channel_id:
            info = ch.get("businessInfo")
            site = info.get("site") if isinstance(info, dict) else None
            return str(ch.get("channelKey") or site or "") or None
    return None


SITE_NAME_MAX = 10


def channel_usable(ch: dict[str, Any]) -> bool:
    """광고그룹에 연결해도 되는 사이트 — 검수 통과 또는 검수 중."""
    return (str(ch.get("status") or "") in ("ELIGIBLE", "LIMITED_ELIGIBLE")
            or str(ch.get("statusReason") or "") == "BUSINESS_CHANNEL_UNDER_REVIEW")


def _parallel(fn, items: list, workers: int = 6) -> list:
    """읽기 전용 호출을 동시에 — 클라이언트가 호출 사이 0.6초를 쉬어서, 그룹마다 차례로 읽으면
    첫 화면이 10초를 넘었다(2026-09-28 대표님 «계정 읽는 데 한세월»). 순서는 입력 순서 그대로."""
    from concurrent.futures import ThreadPoolExecutor

    if len(items) <= 1:
        return [fn(item) for item in items]
    with ThreadPoolExecutor(max_workers=min(workers, len(items))) as pool:
        return list(pool.map(fn, items))


INSPECT_CHANNEL = {"UNDER_REVIEW": "검수 중", "PENDING": "검수 대기", "APPROVED": "통과", "REJECTED": "반려"}


def create_site_channel(client, *, site: Any, name: Any, site_name: Any = None, confirm: bool = False,
                        diag: dict | None = None) -> dict[str, Any]:
    """웹사이트(홈페이지) 비즈채널을 등록한다 — 광고를 누르면 블로그가 아니라 홈페이지로 가게.

    대표님 2026-09-28: "왜 블로그밖에 없냐 웹페이지로 가야지 … 웹페이지에서 GA4 를 통해서 어떤 키워드로
    검색 유입이 되었는지 알 수 있게". 네이버 공식 예제(searchad-apidoc `Channels.create`)와 같은 모양:
    `POST /ncc/channels {customerId, name, channelTp: "SITE", businessInfo: {site}}`.
    돈은 나가지 않는다. 네이버 검수를 통과해야 광고그룹에서 고를 수 있다.
    """
    _gate_less(confirm, diag)
    cname = _clean_name(name)
    # 네이버 실측(2026-09-28): `businessInfo.siteName` 없이 보내면 «사이트 이름을 1자 ~ 10자로 설정하세요» 400.
    # 채널 이름(name)과 다른 칸이다 — 광고에 보이는 사이트 이름. 실제 채널 응답에 `"siteName": "에이컷"` 처럼 온다.
    # 실측: 「노동법률사무소 치유」(띄어쓰기)는 «사이트 이름 형식에 맞지 않습니다» 400, 「노동법률사무소치유」는 통과.
    sname = "".join(str(site_name if site_name is not None else cname).split())
    if not 1 <= len(unicodedata.normalize("NFC", sname)) <= SITE_NAME_MAX:
        raise GuardFailed(f"광고에 보일 사이트 이름은 1~{SITE_NAME_MAX}자입니다(지금 {len(sname)}자). 예: 노동법률사무소 치유")
    url = str(site or "").strip()
    if "://" not in url:
        url = "https://" + url
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or "." not in (parsed.hostname or ""):
        raise GuardFailed("사이트 주소가 올바르지 않습니다 — 예: https://chiyusanjae.com")
    url = f"{parsed.scheme}://{parsed.hostname}" + (f":{parsed.port}" if parsed.port else "")
    host = host_of(url)
    if host.endswith("naver.com") or host.endswith("naver.me"):
        raise GuardFailed("네이버 블로그·카페는 웹사이트 채널로 등록하지 않습니다 — 홈페이지 주소를 넣어 주세요.")
    existing = client._request("GET", "/ncc/channels", params={"channelTp": "SITE"}) or []
    same = [c for c in existing if host_of(site_of(existing, c.get("nccBusinessChannelId"))) == host]
    if same:
        c = same[0]
        raise GuardFailed(f"이미 등록된 사이트입니다 — 「{c.get('name')}」({c.get('status')}). 새로 만들지 않았습니다.")
    op_id = str(uuid.uuid4())
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "종류": "비즈채널등록의도", "op_id": op_id,
                 "customer_id": diag.get("customer_id"), "이름": cname, "사이트이름": sname, "사이트": url})
    made = client._request("POST", "/ncc/channels", json_body={
        "customerId": int(diag.get("customer_id") or getattr(client.settings, "customer_id", 0)),
        "name": cname, "channelTp": "SITE", "businessInfo": {"site": url, "siteName": sname},
    }) or {}
    cid = made.get("nccBusinessChannelId")
    after = client._request("GET", "/ncc/channels", params={"channelTp": "SITE"}) or []
    row = next((c for c in after if c.get("nccBusinessChannelId") == cid), None) if cid else None
    verified = row is not None
    status = (row or made).get("status")
    inspect = (row or made).get("inspectStatus")
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "작업": "비즈채널등록", "op_id": op_id,
                 "customer_id": diag.get("customer_id"), "channel": cid, "이름": cname, "사이트": url,
                 "상태": status, "검수": inspect, "검증됨": verified})
    return {"실행": True, "검증됨": verified, "channel": cid, "name": cname, "site": url, "status": status,
            "inspect": INSPECT_CHANNEL.get(str(inspect or ""), inspect),
            "요약": (f"「{cname}」({url}) 사이트를 등록했습니다 — 지금 네이버 검수 중입니다. 통과하면 "
                     "「새 광고그룹 만들기」의 「광고를 누르면 가는 곳」에서 고를 수 있습니다." if verified else
                     "등록 요청은 보냈지만 다시 읽었을 때 목록에 없습니다. 네이버 광고관리자의 「비즈채널 관리」에서 확인하세요.")}


def host_of(url: str | None) -> str:
    """비교용 호스트. `www.`·`m.` 는 떼고 본다 — 같은 사이트의 PC·모바일 주소다."""
    if not url:
        return ""
    text = str(url).strip()
    if "://" not in text:
        text = "https://" + text
    host = (urlparse(text).hostname or "").lower()
    for prefix in ("www.", "m."):
        if host.startswith(prefix):
            host = host[len(prefix):]
    return host


def made_here(customer_id: str | None = None) -> dict[str, set[str]]:
    """이 앱이 만든 캠페인·광고그룹 ID — 등록 로그의 「캠페인생성」·「그룹생성」 줄에서 읽는다.

    대표님: "기존 노무사가 설정한 거 건들지 않고 우리 그룹 새롭게 만들어서 테스트". 캠페인 지우기는 여기 있는
    것만 허락한다. 로그를 잃으면 앱에서는 못 지우고 네이버 광고관리자에서 지운다(그쪽이 안전한 실패다).
    """
    import json

    from . import adpush as _adpush

    out: dict[str, set[str]] = {"campaigns": set(), "adgroups": set()}
    try:
        lines = _adpush.LOG.read_text(encoding="utf-8").splitlines()
    except OSError:
        return out
    for line in lines:
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        if customer_id and str(rec.get("customer_id") or "") not in ("", str(customer_id)):
            continue
        if rec.get("작업") == "캠페인생성" and rec.get("campaign"):
            out["campaigns"].add(str(rec["campaign"]))
        elif rec.get("작업") == "그룹생성" and rec.get("adgroup"):
            out["adgroups"].add(str(rec["adgroup"]))
    return out


def overview(client) -> dict[str, Any]:
    """계정 전체 — 캠페인 · 광고그룹(하루 예산·키워드 수·소재 검수) · 비즈채널(사이트)."""
    channels = [c for c in (client._request("GET", "/ncc/channels",
                                            params={"channelTp": "SITE"}) or [])]
    out_campaigns, usable = [], []
    total_daily, unlimited = 0, 0
    ours = made_here(str(getattr(client.settings, "customer_id", "") or "") or None)
    cps = client.campaigns() or []
    groups_of = _parallel(lambda cp: client.adgroups(cp.get("nccCampaignId")) or [], cps)
    site_groups = [ag.get("nccAdgroupId") for cp, ags in zip(cps, groups_of)
                   if str(cp.get("campaignTp") or "") == ALLOWED_CAMPAIGN_TP for ag in ags]
    jobs = [("kw", gid) for gid in site_groups] + [("ad", gid) for gid in site_groups]
    got = dict(zip(jobs, _parallel(lambda job: (client.adgroup_keywords(job[1]) if job[0] == "kw"
                                                  else client.adgroup_ads(job[1])) or [], jobs)))
    for cp, ags in zip(cps, groups_of):
        tp = str(cp.get("campaignTp") or "")
        groups = []
        for ag in ags:
            budget = effective_budget(cp, ag)
            kws = got.get(("kw", ag.get("nccAdgroupId")), [])
            ads = got.get(("ad", ag.get("nccAdgroupId")), [])
            blocked = _blocked(cp, ag, budget)
            item = {
                "id": ag.get("nccAdgroupId"), "name": ag.get("name"),
                "campaign_id": cp.get("nccCampaignId"), "campaign": cp.get("name"),
                "status": ag.get("status"), "status_reason": ag.get("statusReason"),
                "on": not bool(ag.get("userLock")),
                "budget": budget,
                "own_budget": {"use": bool(ag.get("useDailyBudget")), "amount": _int(ag.get("dailyBudget"))},
                "shared_budget": bool(ag.get("sharedBudgetId")),
                "keywords": len(kws),
                "keywords_on": sum(1 for k in kws if not k.get("userLock")),
                "room": max(GROUP_KEYWORD_LIMIT - len(kws), 0),
                "ads": len(ads),
                "ads_ok": sum(1 for a in ads if str(a.get("inspectStatus") or "") in ("APPROVED", "ELIGIBLE")),
                "ads_on": sum(1 for a in ads if not a.get("userLock")),
                # 복사한 문구도 새 그룹에서는 네이버가 다시 검수한다 — 검수 중을 «문구 없음»으로 보이면 안 된다.
                "ads_review": sum(1 for a in ads if str(a.get("inspectStatus") or "") in ("UNDER_REVIEW", "PENDING", "")),
                "pc_channel": ag.get("pcChannelId"), "mobile_channel": ag.get("mobileChannelId"),
                "site": site_of(channels, ag.get("pcChannelId") or ag.get("mobileChannelId")),
                "blocked": blocked,
                "pc_weight": ag.get("pcNetworkBidWeight"), "mobile_weight": ag.get("mobileNetworkBidWeight"),
                "ours": ag.get("nccAdgroupId") in ours["adgroups"],
            }
            if tp == ALLOWED_CAMPAIGN_TP and item["on"]:
                if budget["amount"] is None:
                    unlimited += 1
                else:
                    total_daily += budget["amount"]
            if tp == ALLOWED_CAMPAIGN_TP and not blocked:
                usable.append(item)
            groups.append(item)
        out_campaigns.append({
            "id": cp.get("nccCampaignId"), "name": cp.get("name"), "type": tp,
            "usable": tp == ALLOWED_CAMPAIGN_TP,
            "why": "" if tp == ALLOWED_CAMPAIGN_TP else "파워링크(웹사이트)가 아니라 이 도구가 다루지 않습니다",
            "on": not bool(cp.get("userLock")), "status": cp.get("status"),
            "budget": ({"amount": _int(cp.get("dailyBudget")), "text": f"캠페인 하루 {_int(cp.get('dailyBudget')):,}원"}
                       if cp.get("useDailyBudget") and _int(cp.get("dailyBudget")) > 0 else
                       {"amount": None, "text": "캠페인 하루 예산 없음"}),
            "delivery": cp.get("deliveryMethod"),
            "ours": cp.get("nccCampaignId") in ours["campaigns"],
            "groups": groups,
        })
    return {
        "customer_id": str(getattr(client.settings, "customer_id", "") or ""),
        "campaigns": out_campaigns,
        "usable": [g["id"] for g in usable],
        "channels": [{"id": c.get("nccBusinessChannelId"), "name": c.get("name"),
                      "site": site_of(channels, c.get("nccBusinessChannelId")),
                      "status": c.get("status"),
                      "inspect": INSPECT_CHANNEL.get(str(c.get("inspectStatus") or ""), c.get("inspectStatus")),
                      "status_reason": c.get("statusReason")} for c in channels],
        "daily_ceiling": daily_ceiling(),
        "month_ceiling": month_ceiling(),
        "limits_confirmed": limits_confirmed(),
        "period": ad_period(),
        # 켜진 파워링크 그룹을 다 합친 하루 최대. 캠페인 예산이 여러 그룹을 묶으면
        # 실제는 이보다 작다 — «넘을 수 없는 선»으로만 읽는다.
        "spend_ceiling": {"daily": total_daily, "month": int(total_daily * MONTH_DAYS),
                          "unlimited_groups": unlimited},
        "group_keyword_limit": GROUP_KEYWORD_LIMIT,
    }


def group_state(client, adgroup_id: str) -> dict[str, Any]:
    """등록 직전에 그룹을 **다시** 읽는다. 화면이 몇 분 전에 본 값을 믿지 않는다."""
    ag = client._request("GET", f"/ncc/adgroups/{adgroup_id}") or {}
    if not ag.get("nccAdgroupId"):
        raise GuardFailed(f"광고그룹 {adgroup_id} 을 계정에서 찾지 못했습니다.")
    cp = client._request("GET", f"/ncc/campaigns/{ag.get('nccCampaignId')}") or {}
    budget = effective_budget(cp, ag)
    blocked = _blocked(cp, ag, budget)
    channels = client._request("GET", "/ncc/channels", params={"channelTp": "SITE"}) or []
    return {"group": ag, "campaign": cp, "budget": budget, "blocked": blocked,
            "site": site_of(channels, ag.get("pcChannelId") or ag.get("mobileChannelId"))}


def _check_daily(daily: Any) -> int:
    try:
        amount = int(daily)
    except (TypeError, ValueError) as exc:
        raise GuardFailed(f"하루 예산은 숫자여야 합니다: {daily!r}") from exc
    if amount < 70:
        raise GuardFailed("하루 예산은 70원 이상이어야 합니다(네이버 최소값).")
    if amount % 10:
        raise GuardFailed("하루 예산은 10원 단위로 적어 주세요.")
    ceiling = daily_ceiling()
    if amount > ceiling:
        raise GuardFailed(f"하루 예산 {amount:,}원이 설정의 하루 최대 {ceiling:,}원을 넘습니다. "
                          "설정에서 하루 최대를 먼저 올리세요.")
    period = ad_period()
    if period["budget"] and amount * period["days"] > period["budget"]:
        raise GuardFailed(f"하루 {amount:,}원을 {period['days']}일 내내 쓰면 {amount * period['days']:,}원으로 "
                          f"기간 총 한도 {period['budget']:,}원을 넘습니다.")
    month = month_ceiling()
    if amount * MONTH_DAYS > month:
        raise GuardFailed(f"하루 {amount:,}원을 한 달 내내 쓰면 약 {int(amount * MONTH_DAYS):,}원으로 "
                          f"설정의 한 달 최대 {month:,}원을 넘습니다.")
    return amount


def _gate_less(confirm: bool, diag: dict | None) -> None:
    """끄기·지우기처럼 돈을 **덜** 쓰는 쪽의 관문 — 확인과 계정 진단만. 한도 확정은 요구하지 않는다."""
    if not confirm:
        raise GuardFailed("confirm=True 가 아닙니다. 아무것도 바꾸지 않았습니다.")
    if diag is None or not diag.get("통과"):
        raise GuardFailed("계정 진단을 통과하지 못했습니다. " + (diag or {}).get("사유", "진단 결과가 없습니다."))


def _on_problem(cp: dict[str, Any], groups: list[dict[str, Any]]) -> str:
    """켜면 돈이 나가기 시작한다 — 그 안의 그룹이 모두 하루 최대 안에 묶여 있어야 켠다. 문제 없으면 빈 문자열."""
    ceiling = daily_ceiling()
    for ag in groups:
        budget = effective_budget(cp, ag)
        if budget["amount"] is None:
            return (f"「{ag.get('name')}」 그룹에 하루 예산이 없습니다(무제한) — 캠페인이나 그룹 하루 예산을 "
                    f"{ceiling:,}원 이하로 먼저 켜세요.")
        if budget["amount"] > ceiling:
            return (f"「{ag.get('name')}」 그룹이 하루 {budget['amount']:,}원까지 쓸 수 있어 설정의 하루 최대 "
                    f"{ceiling:,}원을 넘습니다 — 하루 예산을 먼저 낮추세요.")
    return ""


def _gate(confirm: bool, diag: dict | None) -> None:
    if not confirm:
        raise GuardFailed("confirm=True 가 아닙니다. 아무것도 바꾸지 않았습니다.")
    if diag is None or not diag.get("통과"):
        raise GuardFailed("계정 진단을 통과하지 못했습니다. " + (diag or {}).get("사유", "진단 결과가 없습니다."))
    require_limits()


def set_budget(client, adgroup_id: str, daily: Any, *, confirm: bool = False,
               diag: dict | None = None) -> dict[str, Any]:
    """광고그룹 하루 예산을 켜고 금액을 맞춘다. **끄는 방향(무제한)은 없다.**"""
    _gate(confirm, diag)
    amount = _check_daily(daily)
    state = group_state(client, adgroup_id)
    ag = state["group"]
    if ag.get("sharedBudgetId"):
        raise GuardFailed("이 그룹은 공유 예산을 씁니다 — 여러 그룹이 나눠 쓰는 돈이라 한 그룹에서 "
                          "바꿀 수 없습니다. 네이버 광고관리자의 「공유 예산」에서 바꿔 주세요.")
    before = {"use": bool(ag.get("useDailyBudget")), "amount": _int(ag.get("dailyBudget"))}
    op_id = str(uuid.uuid4())
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "종류": "그룹예산의도",
                 "op_id": op_id, "customer_id": diag.get("customer_id"), "adgroup": adgroup_id,
                 "이전": before, "목표": amount})
    client._request("PUT", f"/ncc/adgroups/{adgroup_id}", params={"fields": "budget"},
                    json_body={"nccAdgroupId": adgroup_id, "useDailyBudget": True,
                               "dailyBudget": amount})
    after = client._request("GET", f"/ncc/adgroups/{adgroup_id}") or {}
    verified = bool(after.get("useDailyBudget")) and _int(after.get("dailyBudget")) == amount
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "작업": "그룹예산",
                 "op_id": op_id, "customer_id": diag.get("customer_id"), "adgroup": adgroup_id,
                 "이전": before, "목표": amount, "검증됨": verified})
    return {"실행": True, "검증됨": verified, "adgroup": adgroup_id, "name": ag.get("name"),
            "이전": before, "하루예산": amount,
            "요약": (f"「{ag.get('name')}」 하루 예산을 {amount:,}원으로 켰습니다." if verified else
                     "요청은 보냈지만 다시 읽었을 때 값이 맞지 않습니다. 네이버 광고관리자에서 확인하세요.")}


def _clean_name(name: Any) -> str:
    text = " ".join(str(name or "").split())
    if not text:
        raise GuardFailed("이름을 적어 주세요.")
    if len(text) > NAME_MAX:
        raise GuardFailed(f"이름은 {NAME_MAX}자까지입니다.")
    return text


def create_group(client, *, name: Any, daily: Any, campaign_id: str | None = None,
                 campaign_name: Any = None, copy_from: str | None = None,
                 channel_id: str | None = None, ads: list[dict[str, Any]] | None = None,
                 confirm: bool = False, diag: dict | None = None) -> dict[str, Any]:
    """광고그룹을 만든다. 캠페인이 없으면 캠페인도 만든다. **하루 예산을 켠 채로만.**

    소재(광고 문구)는 `copy_from` 그룹에서 검수를 통과한 것을 복사한다. 소재가 없는
    그룹은 키워드를 넣어도 광고가 안 나간다 — 만들고 나서 «왜 안 뜨지»가 되지 않게 한다.
    """
    _gate(confirm, diag)
    amount = _check_daily(daily)
    name = _clean_name(name)
    # 새 문구를 쓰면 **그룹을 만들기 전에** 검사한다 — 그룹만 만들어지고 문구에서 막히면 빈 그룹이 남는다.
    new_ads = [a for a in (ads or []) if str(a.get("title") or "").strip() or str(a.get("description") or "").strip()]
    bad = check_copy(new_ads)
    if bad:
        raise GuardFailed("문구 규칙에 걸립니다 — " + " · ".join(f"「{b['title']}」 {b['why']}" for b in bad))
    campaigns = client.campaigns() or []
    by_id = {c.get("nccCampaignId"): c for c in campaigns}

    source = None
    if copy_from:
        source = client._request("GET", f"/ncc/adgroups/{copy_from}") or {}
        if not source.get("nccAdgroupId"):
            raise GuardFailed(f"소재를 복사할 광고그룹 {copy_from} 을 찾지 못했습니다.")
        if str((by_id.get(source.get("nccCampaignId")) or {}).get("campaignTp") or "") != ALLOWED_CAMPAIGN_TP:
            raise GuardFailed("소재를 복사할 그룹이 파워링크(웹사이트) 그룹이 아닙니다.")

    # ── 사이트(비즈채널) ── 화면에서 고른 것 → 복사할 그룹이 쓰는 것 → 검수 통과한 사이트 하나.
    # 🔴 2026-09-28 대표님: "이게 웹사이트인가? 사이트 주소·UTM 연결이 그룹 생성할 때 보이면 좋겠다".
    #    광고를 누르면 가는 곳이 그룹마다 정해지므로(비즈채널), 만들 때 사람이 보고 고르게 한다.
    #    고른 ID 는 믿지 않고 계정의 사이트 목록에서 다시 찾는다(검수 통과한 것만).
    pc = (source or {}).get("pcChannelId")
    mo = (source or {}).get("mobileChannelId") or pc
    chosen_site = None
    if channel_id:
        sites = client._request("GET", "/ncc/channels", params={"channelTp": "SITE"}) or []
        hit = next((c for c in sites if c.get("nccBusinessChannelId") == channel_id), None)
        if not hit:
            raise GuardFailed(f"연결할 사이트 {channel_id} 를 이 계정의 사이트 목록에서 찾지 못했습니다.")
        # 검수 중인 사이트도 연결은 된다 — 그룹·문구·검색어를 미리 준비해 두고, 네이버 검수가 끝나면 광고가 나간다
        # (2026-09-28 대표님: 검수 중인 홈페이지를 고를 수 없었다). 반려·중지 등 그 밖의 상태는 막는다.
        if not channel_usable(hit):
            raise GuardFailed(f"사이트 「{hit.get('name')}」은 지금 쓸 수 없는 상태({hit.get('status')} · "
                              f"{hit.get('statusReason')})입니다 — 네이버 광고관리자의 「비즈채널 관리」에서 확인하세요.")
        pc = mo = channel_id
        chosen_site = site_of(sites, channel_id)
    if not pc:
        sites = [c for c in (client._request("GET", "/ncc/channels", params={"channelTp": "SITE"}) or [])
                 if str(c.get("status") or "") in ("ELIGIBLE", "LIMITED_ELIGIBLE")]
        if len(sites) != 1:
            raise GuardFailed("광고로 연결할 사이트를 정하지 못했습니다 — 소재를 복사할 광고그룹을 고르면 "
                              "그 그룹의 사이트를 그대로 씁니다." if sites else
                              "검수를 통과한 사이트(비즈채널)가 없습니다. 네이버 광고관리자에서 사이트를 먼저 등록하세요.")
        pc = mo = sites[0].get("nccBusinessChannelId")

    op_id = str(uuid.uuid4())
    record = {"시각": datetime.now().isoformat(timespec="seconds"), "종류": "그룹생성의도",
              "op_id": op_id, "customer_id": diag.get("customer_id"), "이름": name,
              "하루예산": amount, "캠페인": campaign_id, "복사원본": copy_from}
    _append_log(record)

    made_campaign = None
    if campaign_id:
        cp = by_id.get(campaign_id)
        if not cp:
            raise GuardFailed(f"캠페인 {campaign_id} 을 찾지 못했습니다.")
        if str(cp.get("campaignTp") or "") != ALLOWED_CAMPAIGN_TP:
            raise GuardFailed("파워링크(웹사이트) 캠페인에만 광고그룹을 만듭니다.")
    else:
        cname = _clean_name(campaign_name or f"{name} 캠페인")
        cp = client._request("POST", "/ncc/campaigns", json_body={
            "campaignTp": ALLOWED_CAMPAIGN_TP,
            "customerId": int(diag.get("customer_id") or getattr(client.settings, "customer_id", 0)),
            "name": cname,
            "useDailyBudget": True, "dailyBudget": amount,
            # 🔴 균등 소진. 빠른 소진(기본값)이면 아침 몇 번 클릭에 하루 예산이 끝난다.
            "deliveryMethod": "STANDARD",
        }) or {}
        if not cp.get("nccCampaignId"):
            raise GuardFailed("캠페인을 만들지 못했습니다 — 네이버가 ID 를 돌려주지 않았습니다.")
        campaign_id = cp["nccCampaignId"]
        made_campaign = {"id": campaign_id, "name": cname}

    body: dict[str, Any] = {
        "nccCampaignId": campaign_id, "name": name,
        # 🔴 네이버는 광고그룹 유형을 **반드시** 요구한다 — 빠지면 400 「광고그룹 유형이 없습니다」(code 3734).
        #    2026-09-28 실계정 확인에서 처음 드러났다(가짜 계정 시험은 이 규칙을 몰랐다). 파워링크는 WEB_SITE.
        "adgroupType": str((source or {}).get("adgroupType") or ALLOWED_CAMPAIGN_TP),
        "pcChannelId": pc, "mobileChannelId": mo,
        "useDailyBudget": True, "dailyBudget": amount,
        "bidAmt": 70,
    }
    # 복사할 그룹의 운영 방식(기기 가중치·확장검색·AI 확장)을 그대로 따른다. 사무소가 이미
    # 검증해 온 설정이다. 원본이 없으면 AI 확장(ADVoost)은 끈다 — 등록하지 않은 말로
    # 돈이 나가는 길이라 사람이 켜기로 정해야 한다.
    if source:
        for key in ("pcNetworkBidWeight", "mobileNetworkBidWeight", "useExpSearch", "aiAdsOptIn"):
            if source.get(key) is not None:
                body[key] = source[key]
    else:
        body["aiAdsOptIn"] = False
    group = client._request("POST", "/ncc/adgroups", json_body=body) or {}
    gid = group.get("nccAdgroupId")
    if not gid:
        raise GuardFailed("광고그룹을 만들지 못했습니다 — 네이버가 ID 를 돌려주지 않았습니다.")

    copied, failed = [], []
    if copy_from:
        for ad in client.adgroup_ads(copy_from) or []:
            if str(ad.get("type") or "") != "TEXT_45":
                continue
            if str(ad.get("inspectStatus") or "") not in ("APPROVED", "ELIGIBLE"):
                continue
            src = ad.get("ad") or {}
            copy = {k: src[k] for k in ("headline", "description", "pc", "mobile") if k in src}
            if not copy.get("headline"):
                continue
            try:
                got = client._request("POST", "/ncc/ads", json_body={
                    "nccAdgroupId": gid, "type": "TEXT_45", "ad": copy, "userLock": False}) or {}
                copied.append({"id": got.get("nccAdId"), "제목": copy.get("headline")})
            except Exception as exc:                      # noqa: BLE001 — 그룹은 이미 만들어졌다
                failed.append({"제목": copy.get("headline"), "사유": f"{type(exc).__name__}: {exc}"[:200]})

    if new_ads:
        site_url = chosen_site or site_of(client._request("GET", "/ncc/channels", params={"channelTp": "SITE"}) or [], pc)
        for item in new_ads:
            try:
                got = _post_ad(client, gid, item, site_url, True)
                copied.append({"id": got.get("nccAdId"), "제목": str(item["title"]).strip()})
            except Exception as exc:                      # noqa: BLE001 — 그룹은 이미 만들어졌다
                failed.append({"제목": item.get("title"), "사유": f"{type(exc).__name__}: {exc}"[:200]})

    after = client._request("GET", f"/ncc/adgroups/{gid}") or {}
    verified = (after.get("nccAdgroupId") == gid and bool(after.get("useDailyBudget"))
                and _int(after.get("dailyBudget")) == amount)
    result = {"실행": True, "검증됨": verified, "adgroup": gid, "name": name, "site": chosen_site,
              "channel": pc,
              "campaign": made_campaign or {"id": campaign_id, "name": (by_id.get(campaign_id) or {}).get("name")},
              "새캠페인": bool(made_campaign), "하루예산": amount,
              "소재복사": copied, "소재실패": failed,
              "요약": (f"「{name}」 광고그룹을 하루 {amount:,}원으로 만들었습니다"
                       + (f" · 문구 {len(copied)}개 {'등록' if new_ads else '복사'}(네이버 검수 뒤 노출)" if copied else
                          " · ⚠️ 소재가 없습니다 — 광고 문구를 등록해야 광고가 나갑니다"))}
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "작업": "그룹생성",
                 "op_id": op_id, "customer_id": diag.get("customer_id"),
                 **{k: result[k] for k in ("검증됨", "adgroup", "name", "campaign", "하루예산")},
                 "소재복사": len(copied)})
    return result


def delete_group(client, adgroup_id: str, *, typed_name: Any, confirm: bool = False,
                 diag: dict | None = None) -> dict[str, Any]:
    """광고그룹을 지운다. **되돌릴 수 없다** — 그래서 관문을 셋 더 건다 (2026-09-28 대표님 지시 «지우는 기능도»).

        ① 그룹 이름을 사람이 **그대로 다시 적어야** 한다 — 버튼 한 번으로는 안 지운다
        ② 켜진 검색어가 하나라도 있으면 거부한다 — 지금 광고가 나가는 그룹을 실수로 지우지 않게.
           지우려면 「등록한 광고 관리」에서 먼저 끄고 온다
        ③ 파워링크(웹사이트) 그룹만 — 이 도구가 다루는 것만 지운다

    한도 확정(`require_limits`)은 요구하지 않는다. 지우기는 돈을 **덜 쓰는** 쪽이다.
    """
    if not confirm:
        raise GuardFailed("confirm=True 가 아닙니다. 아무것도 지우지 않았습니다.")
    if diag is None or not diag.get("통과"):
        raise GuardFailed("계정 진단을 통과하지 못했습니다. " + (diag or {}).get("사유", "진단 결과가 없습니다."))
    state = group_state(client, adgroup_id)
    ag, cp = state["group"], state["campaign"]
    if str(cp.get("campaignTp") or "") != ALLOWED_CAMPAIGN_TP and not ag.get("userLock"):
        raise GuardFailed("켜진 광고그룹입니다 — 파워링크가 아닌 그룹은 먼저 「끄기」를 한 뒤에 지웁니다.")
    name = str(ag.get("name") or "")
    if " ".join(str(typed_name or "").split()) != " ".join(name.split()):
        raise GuardFailed(f"확인용으로 적은 이름이 그룹 이름 「{name}」과 다릅니다. 아무것도 지우지 않았습니다.")
    kws = (client.adgroup_keywords(adgroup_id) or []) if str(cp.get("campaignTp") or "") == ALLOWED_CAMPAIGN_TP else []
    on = [str(k.get("keyword") or "") for k in kws if not k.get("userLock")]
    if on:
        raise GuardFailed(f"켜진 검색어 {len(on)}개가 있는 그룹입니다({', '.join(on[:5])}{' 외' if len(on) > 5 else ''}). "
                          "「등록한 광고 관리」에서 먼저 끈 뒤에 지우세요.")
    op_id = str(uuid.uuid4())
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "종류": "그룹삭제의도",
                 "op_id": op_id, "customer_id": diag.get("customer_id"), "adgroup": adgroup_id,
                 "이름": name, "캠페인": cp.get("name"), "키워드수": len(kws)})
    client._request("DELETE", f"/ncc/adgroups/{adgroup_id}")
    # 응답이 아니라 **목록 재조회**로 확인한다 — 그 캠페인에 이 ID 가 아직 있나.
    남음 = any(g.get("nccAdgroupId") == adgroup_id for g in (client.adgroups(cp.get("nccCampaignId")) or []))
    verified = not 남음
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "작업": "그룹삭제",
                 "op_id": op_id, "customer_id": diag.get("customer_id"), "adgroup": adgroup_id,
                 "이름": name, "검증됨": verified,
                 # 그 그룹에 있던 키워드는 그룹과 함께 사라진다. 원장(`_ad_log_index`)이 지우도록 ID 를 남긴다.
                 "대상": [str(k.get("nccKeywordId")) for k in kws if k.get("nccKeywordId")]})
    return {"실행": True, "검증됨": verified, "adgroup": adgroup_id, "name": name, "키워드수": len(kws),
            "요약": (f"「{name}」 광고그룹을 지웠습니다" + (f" — 안에 있던 꺼진 검색어 {len(kws)}개도 함께 사라졌습니다" if kws else "")
                     if verified else "지우기 요청은 보냈지만 다시 읽었을 때 그룹이 남아 있습니다. 네이버 광고관리자에서 확인하세요.")}


# ── 그룹 안의 검색어 — 목록 · 끄기/켜기 · 입찰가 · 지우기(등록 해제) ─────────────
# 2026-09-28 대표님 지시: "그룹 안에 키워드 몇 개 들고 있다 개수만 뜨고 무슨 키워드인지
# 알 수가 없다 … 내릴 수, 지울 수도 있고 … 각각 키워드에 대한 정보가 보여야"
#
# 🔴 **이름이 아니라 ID 로, 그룹 안에서만** 다룬다. 원장의 끄기(`adpause`)는 이름으로
#    계정 전체를 찾는다 — 같은 검색어가 두 그룹에 있으면 둘 다 꺼진다. 여기서는 화면이
#    보낸 ID 가 **그 그룹에 지금 있는지** 다시 읽어 확인하고, 없는 ID 는 버리고 알린다.

KEYWORD_ACTIONS = ("pause", "resume", "bid", "delete")
UPDATE_CHUNK = 200            # PUT /ncc/keywords 는 한 번에 200개까지(API 문서)
DELETE_CHUNK = 100

STATUS_REASON = {
    # 「노출 중」이라고 쓰면 «지금 1페이지에 떠 있다»로 읽힌다(2026-09-28 대표님이 그렇게 읽고
    # 검색해 보니 안 떴다). 네이버의 ELIGIBLE 은 «내보낼 수 있는 상태»일 뿐 순위와 무관하다.
    "ELIGIBLE": "노출 가능 — 입찰 경쟁에서 이기면 뜹니다",
    "KEYWORD_PAUSED": "꺼 둠",
    "KEYWORD_UNDER_REVIEW": "네이버 검수 중",
    "KEYWORD_DISAPPROVED": "검수 반려",
    "KEYWORD_DENIED": "검수 반려",
    "GROUP_PAUSED": "광고그룹이 꺼져 있음",
    "CAMPAIGN_PAUSED": "캠페인이 꺼져 있음",
    "GROUP_LIMITED_BY_BUDGET": "오늘 그룹 하루 예산을 다 씀",
    "CAMPAIGN_LIMITED_BY_BUDGET": "오늘 캠페인 하루 예산을 다 씀",
    "GROUP_LIMITED_BY_SHARED_BUDGET": "오늘 공유 예산을 다 씀",
    "LACK_OF_ACCOUNT_BALANCE": "비즈머니 잔액 부족",
    "BUSINESS_CHANNEL_UNDER_REVIEW": "사이트 검수 중",
    "AD_NOT_ENOUGH_ASSETS": "광고 문구 부족",
}
INSPECT = {"APPROVED": "통과", "ELIGIBLE": "통과", "UNDER_REVIEW": "검수 중",
           "PENDING": "검수 대기", "DENIED": "반려"}


def keyword_view(k: dict[str, Any], group: dict[str, Any]) -> dict[str, Any]:
    """네이버 키워드 한 줄 → 화면이 읽을 한 줄. 상태는 사람이 읽는 말로 푼다."""
    links = k.get("links") if isinstance(k.get("links"), dict) else {}
    final = {key: (links.get(key) or {}).get("final") for key in ("pc", "mobile")
             if isinstance(links.get(key), dict) and (links.get(key) or {}).get("final")}
    use_group = bool(k.get("useGroupBidAmt"))
    reason = str(k.get("statusReason") or "")
    locked = bool(k.get("userLock"))
    say = "꺼 둠" if locked else STATUS_REASON.get(reason, reason or str(k.get("status") or "모름"))
    return {
        "id": str(k.get("nccKeywordId") or ""), "keyword": str(k.get("keyword") or ""),
        "on": not locked, "status": k.get("status"), "status_reason": reason or None, "say": say,
        "inspect": INSPECT.get(str(k.get("inspectStatus") or ""), k.get("inspectStatus")),
        "bid": _int(group.get("bidAmt")) if use_group else _int(k.get("bidAmt")),
        "group_bid": use_group,
        "url": final.get("mobile") or final.get("pc"), "urls": final or None,
        "registered_at": k.get("regTm"), "edited_at": k.get("editTm"),
    }


def keyword_action(client, adgroup_id: str, ids: list[str], action: str, *, bid: Any = None,
                   confirm: bool = False, diag: dict | None = None) -> dict[str, Any]:
    """그룹 안 검색어 여럿을 한꺼번에 끄기·켜기·입찰가 바꾸기·지우기.

    끄기·지우기는 돈을 **덜 쓰는** 쪽이라 한도 확정 없이도 된다. 켜기·입찰가는 돈이 나가는
    쪽이라 한도 확정(`require_limits`) · 그룹 하루 예산이 있을 것 · 입찰 한도를 요구한다.
    """
    from .adpush import bid_ceiling
    from .adselect import BidRule

    if action not in KEYWORD_ACTIONS:
        raise GuardFailed(f"모르는 작업입니다: {action!r}")
    if not confirm:
        raise GuardFailed("confirm=True 가 아닙니다. 아무것도 바꾸지 않았습니다.")
    if diag is None or not diag.get("통과"):
        raise GuardFailed("계정 진단을 통과하지 못했습니다. " + (diag or {}).get("사유", "진단 결과가 없습니다."))
    state = group_state(client, adgroup_id)
    if str(state["campaign"].get("campaignTp") or "") != ALLOWED_CAMPAIGN_TP:
        raise GuardFailed("파워링크(웹사이트) 캠페인의 광고그룹만 다룹니다.")
    amount = None
    if action in ("resume", "bid"):
        require_limits()
        if state["blocked"]:
            raise GuardFailed(f"광고그룹 「{state['group'].get('name')}」 — {state['blocked']}")
    if action == "bid":
        try:
            amount = int(bid)
        except (TypeError, ValueError):
            raise GuardFailed(f"입찰가는 숫자여야 합니다: {bid!r}") from None
        cap = BidRule("모바일", "하루진입가", bid_ceiling(), int(state["budget"]["amount"])).cap
        if not (70 <= amount <= cap) or amount % 10:
            raise GuardFailed(f"입찰가 {amount:,}원은 허용 범위(70원~{cap:,}원, 10원 단위)를 벗어납니다. "
                              "한도는 「클릭 한 번 최대」와 그룹 하루 예산의 절반 중 작은 값입니다.")

    live = {str(k.get("nccKeywordId")): k for k in client.adgroup_keywords(adgroup_id) or []}
    want = [str(i) for i in dict.fromkeys(str(x) for x in (ids or []) if str(x).strip())]
    targets = [live[i] for i in want if i in live]
    missing = [i for i in want if i not in live]
    if not targets:
        raise GuardFailed("이 광고그룹에서 고른 검색어를 찾지 못했습니다 — 이미 지워졌거나 다른 그룹일 수 있습니다. 다시 읽어 주세요.")
    names = {str(k.get("nccKeywordId")): str(k.get("keyword") or "") for k in targets}
    op_id = str(uuid.uuid4())
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "종류": "그룹키워드의도", "op_id": op_id,
                 "customer_id": diag.get("customer_id"), "adgroup": adgroup_id, "작업종류": action,
                 "키워드": list(names.values()), **({"입찰가": amount} if amount is not None else {})})

    ids_now = list(names)
    if action == "delete":
        for i in range(0, len(ids_now), DELETE_CHUNK):
            client._request("DELETE", "/ncc/keywords", params={"ids": ",".join(ids_now[i:i + DELETE_CHUNK])})
    else:
        if action == "bid":
            body = [{"nccKeywordId": i, "nccAdgroupId": adgroup_id, "bidAmt": amount, "useGroupBidAmt": False}
                    for i in ids_now]
            fields = "bidAmt"
        else:
            body = [{"nccKeywordId": i, "nccAdgroupId": adgroup_id, "userLock": action == "pause"} for i in ids_now]
            fields = "userLock"
        for i in range(0, len(body), UPDATE_CHUNK):
            client.update_keywords(body[i:i + UPDATE_CHUNK], fields=fields)

    # 응답이 아니라 **다시 읽어서** 확인한다 (#020).
    after = {str(k.get("nccKeywordId")): k for k in client.adgroup_keywords(adgroup_id) or []}

    def ok(i: str) -> bool:
        k = after.get(i)
        if action == "delete":
            return k is None
        if k is None:
            return False
        if action == "bid":
            return _int(k.get("bidAmt")) == amount and not k.get("useGroupBidAmt")
        return bool(k.get("userLock")) is (action == "pause")

    done = [i for i in ids_now if ok(i)]
    not_done = [names[i] for i in ids_now if i not in done]
    # 원장(`console_data._ad_log_index`)이 읽는 모양으로 남긴다 — 끄기·켜기는 이름, 지우기는 ID.
    record: dict[str, Any] = {"시각": datetime.now().isoformat(timespec="seconds"), "op_id": op_id,
                              "customer_id": diag.get("customer_id"), "adgroup": adgroup_id,
                              "요청": len(ids_now), "확인": len(done), "검증됨": len(done) == len(ids_now)}
    if action == "delete":
        record.update({"작업": "삭제", "대상": done})
    elif action == "bid":
        record.update({"작업": "입찰가조정", "경로": "그룹화면", "목표": amount, "키워드": [names[i] for i in done]})
    else:
        record.update({"작업": "일시중지" if action == "pause" else "재개", "키워드": [names[i] for i in ids_now]})
    if not_done:
        record["안된것"] = not_done
    _append_log(record)
    label = {"pause": "껐습니다", "resume": "켰습니다", "bid": f"입찰가를 {amount or 0:,}원으로 바꿨습니다",
             "delete": "지웠습니다(등록 해제)"}[action]
    return {"실행": True, "작업": action, "요청": len(ids_now), "확인": len(done), "검증됨": not not_done,
            "안된것": not_done, "못찾음": missing,
            "요약": (f"검색어 {len(done)}개를 {label}." if not not_done else
                     f"{len(ids_now)}개 중 {len(done)}개만 확인됩니다 — 확인 안 된 것: {', '.join(not_done[:5])}")
                    + (" 켠 검색어는 네이버 검수가 끝나야 노출됩니다." if action == "resume" else "")}


# ── 캠페인 — 만들기 · 하루 예산 · 지우기 (2026-09-28) ─────────────────────────
# 대표님: "기존 노무사가 설정한 거 건들지 않고 우리 그룹 새롭게 만들어서 테스트 해 보려 하는데".
# 사무소 캠페인과 섞이지 않게 **우리 캠페인**을 따로 두고, 그 캠페인 하루 예산이 안의 그룹 전체를 묶는다.

def create_campaign(client, *, name: Any, daily: Any, confirm: bool = False,
                    diag: dict | None = None) -> dict[str, Any]:
    """파워링크 캠페인을 만든다 — 하루 예산을 켠 채, **균등 소진**으로. 광고그룹은 따로 만든다."""
    _gate(confirm, diag)
    amount = _check_daily(daily)
    cname = _clean_name(name)
    if any(str(c.get("name") or "").strip() == cname for c in client.campaigns() or []):
        raise GuardFailed(f"같은 이름의 캠페인 「{cname}」이 이미 있습니다. 다른 이름을 쓰세요.")
    op_id = str(uuid.uuid4())
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "종류": "캠페인생성의도", "op_id": op_id,
                 "customer_id": diag.get("customer_id"), "이름": cname, "하루예산": amount})
    cp = client._request("POST", "/ncc/campaigns", json_body={
        "campaignTp": ALLOWED_CAMPAIGN_TP,
        "customerId": int(diag.get("customer_id") or getattr(client.settings, "customer_id", 0)),
        "name": cname, "useDailyBudget": True, "dailyBudget": amount,
        # 🔴 균등 소진 — 빠른 소진(네이버 기본)이면 아침 몇 번 클릭에 하루 예산이 끝난다.
        "deliveryMethod": "STANDARD",
    }) or {}
    cid = cp.get("nccCampaignId")
    if not cid:
        raise GuardFailed("캠페인을 만들지 못했습니다 — 네이버가 ID 를 돌려주지 않았습니다.")
    after = client._request("GET", f"/ncc/campaigns/{cid}") or {}
    verified = (after.get("nccCampaignId") == cid and bool(after.get("useDailyBudget"))
                and _int(after.get("dailyBudget")) == amount)
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "작업": "캠페인생성", "op_id": op_id,
                 "customer_id": diag.get("customer_id"), "campaign": cid, "이름": cname, "하루예산": amount,
                 "검증됨": verified})
    return {"실행": True, "검증됨": verified, "campaign": cid, "name": cname, "하루예산": amount,
            "delivery": after.get("deliveryMethod"),
            "요약": (f"「{cname}」 캠페인을 하루 {amount:,}원 · 균등 소진으로 만들었습니다. 이제 이 캠페인에 광고그룹을 만드세요."
                     if verified else "요청은 보냈지만 다시 읽었을 때 값이 맞지 않습니다. 네이버 광고관리자에서 확인하세요.")}


DELIVERY = {"STANDARD": "균등(하루에 나눠 씀)", "ACCELERATED": "빠른 소진(몰아 씀)"}


def set_campaign_budget(client, campaign_id: str, daily: Any, *, delivery: str | None = None,
                        confirm: bool = False, diag: dict | None = None) -> dict[str, Any]:
    """캠페인 하루 예산을 켜고 금액을 맞춘다(모든 캠페인 유형). 끄는 방향(무제한)은 없다.

    `delivery` 를 주면 소진 방식(STANDARD 균등 · ACCELERATED 빠른)도 같이 바꾼다. 네이버가 받았는지는
    다시 읽어 **값으로** 확인한다 — 안 바뀌었으면 그대로 말한다.
    """
    _gate(confirm, diag)
    amount = _check_daily(daily)
    if delivery is not None and delivery not in DELIVERY:
        raise GuardFailed(f"소진 방식은 {', '.join(DELIVERY)} 중 하나입니다.")
    cp = client._request("GET", f"/ncc/campaigns/{campaign_id}") or {}
    if not cp.get("nccCampaignId"):
        raise GuardFailed(f"캠페인 {campaign_id} 을 찾지 못했습니다.")
    if cp.get("sharedBudgetId"):
        raise GuardFailed("공유 예산을 쓰는 캠페인입니다 — 네이버 광고관리자의 「공유 예산」에서 바꿔 주세요.")
    before = {"use": bool(cp.get("useDailyBudget")), "amount": _int(cp.get("dailyBudget")),
              "delivery": cp.get("deliveryMethod")}
    body = {"nccCampaignId": campaign_id, "useDailyBudget": True, "dailyBudget": amount,
            "deliveryMethod": delivery or cp.get("deliveryMethod") or "STANDARD"}
    client._request("PUT", f"/ncc/campaigns/{campaign_id}", params={"fields": "budget"}, json_body=body)
    after = client._request("GET", f"/ncc/campaigns/{campaign_id}") or {}
    budget_ok = bool(after.get("useDailyBudget")) and _int(after.get("dailyBudget")) == amount
    delivery_ok = delivery is None or after.get("deliveryMethod") == delivery
    verified = budget_ok and delivery_ok
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "작업": "캠페인예산",
                 "customer_id": diag.get("customer_id"), "campaign": campaign_id, "이전": before,
                 "목표": amount, "소진방식": delivery, "검증됨": verified})
    how = f" · {DELIVERY[delivery]}" if delivery else ""
    return {"실행": True, "검증됨": verified, "campaign": campaign_id, "name": cp.get("name"), "하루예산": amount,
            "delivery": after.get("deliveryMethod"),
            "요약": (f"「{cp.get('name')}」 캠페인 하루 예산을 {amount:,}원{how}으로 맞췄습니다." if verified else
                     f"하루 예산은 {'맞았' if budget_ok else '맞지 않았'}습니다"
                     + ("" if delivery_ok else f" · 소진 방식은 네이버가 바꾸지 않았습니다(지금 "
                        f"{DELIVERY.get(str(after.get('deliveryMethod')), after.get('deliveryMethod'))})")
                     + " — 네이버 광고관리자에서 확인하세요.")}


def set_campaign_on(client, campaign_id: str, on: bool, *, confirm: bool = False,
                    diag: dict | None = None) -> dict[str, Any]:
    """캠페인 켜기·끄기(`fields=userLock` 하나만). 끄기는 돈을 덜 쓰는 쪽 — 한도 확정 없이 된다.
    켜기는 한도 확정 + 안의 그룹이 모두 하루 최대 안에 묶여 있어야 한다."""
    (_gate if on else _gate_less)(confirm, diag)
    cp = client._request("GET", f"/ncc/campaigns/{campaign_id}") or {}
    if not cp.get("nccCampaignId"):
        raise GuardFailed(f"캠페인 {campaign_id} 을 찾지 못했습니다.")
    if on:
        problem = _on_problem(cp, client.adgroups(campaign_id) or [])
        if problem:
            raise GuardFailed("켜지 않았습니다 — " + problem)
    client._request("PUT", f"/ncc/campaigns/{campaign_id}", params={"fields": "userLock"},
                    json_body={"nccCampaignId": campaign_id, "userLock": not on})
    after = client._request("GET", f"/ncc/campaigns/{campaign_id}") or {}
    verified = bool(after.get("userLock")) is (not on)
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "작업": "캠페인켜기" if on else "캠페인끄기",
                 "customer_id": diag.get("customer_id"), "campaign": campaign_id, "이름": cp.get("name"),
                 "검증됨": verified})
    return {"실행": True, "검증됨": verified, "campaign": campaign_id, "name": cp.get("name"), "on": on,
            "요약": (f"「{cp.get('name')}」 캠페인을 {'켰' if on else '껐'}습니다." if verified else
                     "요청은 보냈지만 다시 읽었을 때 상태가 바뀌지 않았습니다. 네이버 광고관리자에서 확인하세요.")}


def set_group_on(client, adgroup_id: str, on: bool, *, confirm: bool = False,
                 diag: dict | None = None) -> dict[str, Any]:
    """광고그룹 켜기·끄기(`fields=userLock` 하나만). 켜기 관문은 캠페인과 같다."""
    (_gate if on else _gate_less)(confirm, diag)
    state = group_state(client, adgroup_id)
    ag, cp = state["group"], state["campaign"]
    if on:
        problem = _on_problem(cp, [ag])
        if problem:
            raise GuardFailed("켜지 않았습니다 — " + problem)
    client._request("PUT", f"/ncc/adgroups/{adgroup_id}", params={"fields": "userLock"},
                    json_body={"nccAdgroupId": adgroup_id, "userLock": not on})
    after = client._request("GET", f"/ncc/adgroups/{adgroup_id}") or {}
    verified = bool(after.get("userLock")) is (not on)
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "작업": "그룹켜기" if on else "그룹끄기",
                 "customer_id": diag.get("customer_id"), "adgroup": adgroup_id, "이름": ag.get("name"),
                 "검증됨": verified})
    return {"실행": True, "검증됨": verified, "adgroup": adgroup_id, "name": ag.get("name"), "on": on,
            "요약": (f"「{ag.get('name')}」 광고그룹을 {'켰' if on else '껐'}습니다." if verified else
                     "요청은 보냈지만 다시 읽었을 때 상태가 바뀌지 않았습니다. 네이버 광고관리자에서 확인하세요.")}


def delete_campaign(client, campaign_id: str, *, typed_name: Any, confirm: bool = False,
                    diag: dict | None = None) -> dict[str, Any]:
    """캠페인을 지운다. **되돌릴 수 없다** — 이름 재입력 · 켜진 검색어가 하나라도 있으면 거부.

    사무소가 만든 캠페인도 지운다(대표님 2026-09-28 «대표가 해둔 거도 앱에서 지울 수 있게»). 파워링크가
    아닌 캠페인(파워컨텐츠·플레이스)은 켜짐을 검색어로 볼 수 없으니 **먼저 꺼야** 지운다.
    """
    if not confirm:
        raise GuardFailed("confirm=True 가 아닙니다. 아무것도 지우지 않았습니다.")
    if diag is None or not diag.get("통과"):
        raise GuardFailed("계정 진단을 통과하지 못했습니다. " + (diag or {}).get("사유", "진단 결과가 없습니다."))
    cp = client._request("GET", f"/ncc/campaigns/{campaign_id}") or {}
    if not cp.get("nccCampaignId"):
        raise GuardFailed(f"캠페인 {campaign_id} 을 찾지 못했습니다.")
    powerlink = str(cp.get("campaignTp") or "") == ALLOWED_CAMPAIGN_TP
    if not powerlink and not cp.get("userLock"):
        raise GuardFailed("켜진 캠페인입니다 — 파워링크가 아닌 캠페인은 먼저 「끄기」를 한 뒤에 지웁니다.")
    name = str(cp.get("name") or "")
    if " ".join(str(typed_name or "").split()) != " ".join(name.split()):
        raise GuardFailed(f"확인용으로 적은 이름이 캠페인 이름 「{name}」과 다릅니다. 아무것도 지우지 않았습니다.")
    groups = client.adgroups(campaign_id) or []
    on = [f"{g.get('name')}:{k.get('keyword')}" for g in groups
          for k in ((client.adgroup_keywords(g.get("nccAdgroupId")) or []) if powerlink else [])
          if not k.get("userLock")]
    if on:
        raise GuardFailed(f"켜진 검색어 {len(on)}개가 있는 캠페인입니다({', '.join(on[:5])}{' 외' if len(on) > 5 else ''}). "
                          "먼저 끈 뒤에 지우세요.")
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "종류": "캠페인삭제의도",
                 "customer_id": diag.get("customer_id"), "campaign": campaign_id, "이름": name, "그룹수": len(groups),
                 "유형": cp.get("campaignTp"),
                 "앱에서만듦": campaign_id in made_here(diag.get("customer_id"))["campaigns"]})
    client._request("DELETE", f"/ncc/campaigns/{campaign_id}")
    remain = any(c.get("nccCampaignId") == campaign_id for c in client.campaigns() or [])
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "작업": "캠페인삭제",
                 "customer_id": diag.get("customer_id"), "campaign": campaign_id, "이름": name, "검증됨": not remain})
    tail = f" — 안의 광고그룹 {len(groups)}개도 함께 사라졌습니다" if groups else ""
    return {"실행": True, "검증됨": not remain, "campaign": campaign_id, "name": name,
            "요약": (f"「{name}」 캠페인을 지웠습니다{tail}" if not remain else
                     "지우기 요청은 보냈지만 다시 읽었을 때 캠페인이 남아 있습니다. 광고관리자에서 확인하세요.")}


# ── 광고 문구(소재) — 그룹별 목록 · 새로 쓰기 · 켜기/끄기 · 지우기 ───────────────
AD_ACTIONS = ("pause", "resume", "delete")


def ad_view(ad: dict[str, Any]) -> dict[str, Any]:
    body = ad.get("ad") or {}
    return {"id": ad.get("nccAdId"), "type": ad.get("type"), "title": body.get("headline", ""),
            "description": body.get("description", ""), "on": not bool(ad.get("userLock")),
            "inspect": INSPECT.get(str(ad.get("inspectStatus") or ""), ad.get("inspectStatus")),
            "status": ad.get("status"), "status_reason": ad.get("statusReason"),
            "url": ((body.get("mobile") or {}).get("final") or (body.get("pc") or {}).get("final"))}


def check_copy(items: list[dict[str, Any]]) -> list[dict[str, str]]:
    """새 문구 검사 — 글자 수와 금지 표현. **보내기 전에** 전부 본다. 걸린 것이 있으면 목록을 돌려준다."""
    from .adcreative import validate

    bad = []
    for item in items or []:
        title, desc = str(item.get("title") or "").strip(), str(item.get("description") or "").strip()
        problems = validate(title, desc)
        if problems:
            bad.append({"title": title or "(빈 제목)", "why": " / ".join(problems)})
    return bad


def _post_ad(client, adgroup_id: str, item: dict[str, Any], url: str, start_now: bool) -> dict[str, Any]:
    return client._request("POST", "/ncc/ads", json_body={
        "nccAdgroupId": adgroup_id, "type": "TEXT_45",
        "ad": {"headline": str(item["title"]).strip(), "description": str(item["description"]).strip(),
               "pc": {"final": url}, "mobile": {"final": url}},
        # 문구는 켜 두는 것이 기본이다 — 돈은 검색어가 켜져야 나간다. 끄고 넣으려면 start_now=False.
        "userLock": not start_now}) or {}


def add_ads(client, adgroup_id: str, items: list[dict[str, Any]], *, start_now: bool = True,
            confirm: bool = False, diag: dict | None = None) -> dict[str, Any]:
    """그룹에 새 문구를 쓴다. 연결 주소는 그 그룹의 사이트(비즈채널)다 — 이 도구가 주소를 지어내지 않는다."""
    from .adcreative import MAX_ADS

    _gate(confirm, diag)
    items = [i for i in (items or []) if str(i.get("title") or "").strip() or str(i.get("description") or "").strip()]
    if not items:
        raise GuardFailed("쓸 문구가 없습니다.")
    if len(items) > MAX_ADS:
        raise GuardFailed(f"한 번에 {MAX_ADS}개까지만 씁니다.")
    bad = check_copy(items)
    if bad:
        raise GuardFailed("문구 규칙에 걸립니다 — " + " · ".join(f"「{b['title']}」 {b['why']}" for b in bad))
    state = group_state(client, adgroup_id)
    if str(state["campaign"].get("campaignTp") or "") != ALLOWED_CAMPAIGN_TP:
        raise GuardFailed("파워링크(웹사이트) 캠페인의 광고그룹만 다룹니다.")
    url = state.get("site")
    if not url:
        raise GuardFailed("이 그룹에 연결된 사이트(비즈채널) 주소를 읽지 못했습니다.")
    made, failed = [], []
    for item in items:
        try:
            made.append(_post_ad(client, adgroup_id, item, url, start_now).get("nccAdId"))
        except Exception as exc:                          # noqa: BLE001 — 앞 문구는 이미 들어갔다
            failed.append({"title": item.get("title"), "why": f"{type(exc).__name__}: {exc}"[:300]})
    after = {a.get("nccAdId") for a in client.adgroup_ads(adgroup_id) or []}
    ok = [i for i in made if i in after]
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "작업": "문구등록",
                 "customer_id": diag.get("customer_id"), "adgroup": adgroup_id, "요청": len(items),
                 "확인": len(ok), "실패": failed or None})
    tail = f" · 실패 {len(failed)}개" if failed else ""
    return {"실행": True, "요청": len(items), "확인": len(ok), "검증됨": len(ok) == len(items) and not failed,
            "실패": failed,
            "요약": f"문구 {len(ok)}개를 「{state['group'].get('name')}」에 넣었습니다 — 네이버 검수가 끝나야 노출됩니다{tail}"}


def ad_action(client, adgroup_id: str, ids: list[str], action: str, *, confirm: bool = False,
              diag: dict | None = None) -> dict[str, Any]:
    """그룹 안 문구 끄기·켜기·지우기. ID 는 **그 그룹에 지금 있는지** 다시 읽어 확인한다."""
    if action not in AD_ACTIONS:
        raise GuardFailed(f"모르는 작업입니다: {action!r}")
    if not confirm:
        raise GuardFailed("confirm=True 가 아닙니다. 아무것도 바꾸지 않았습니다.")
    if diag is None or not diag.get("통과"):
        raise GuardFailed("계정 진단을 통과하지 못했습니다. " + (diag or {}).get("사유", "진단 결과가 없습니다."))
    if action == "resume":
        require_limits()
    state = group_state(client, adgroup_id)
    if str(state["campaign"].get("campaignTp") or "") != ALLOWED_CAMPAIGN_TP:
        raise GuardFailed("파워링크(웹사이트) 캠페인의 광고그룹만 다룹니다.")
    live = {str(a.get("nccAdId")): a for a in client.adgroup_ads(adgroup_id) or []}
    targets = [i for i in dict.fromkeys(str(x) for x in ids or []) if i in live]
    if not targets:
        raise GuardFailed("이 광고그룹에서 고른 문구를 찾지 못했습니다 — 다시 읽어 주세요.")
    for ad_id in targets:
        if action == "delete":
            client._request("DELETE", f"/ncc/ads/{ad_id}")
        else:
            client._request("PUT", f"/ncc/ads/{ad_id}", params={"fields": "userLock"},
                            json_body={"nccAdId": ad_id, "nccAdgroupId": adgroup_id, "userLock": action == "pause"})
    after = {str(a.get("nccAdId")): a for a in client.adgroup_ads(adgroup_id) or []}
    done = [i for i in targets if (i not in after if action == "delete"
                                   else bool(after.get(i, {}).get("userLock")) is (action == "pause"))]
    _append_log({"시각": datetime.now().isoformat(timespec="seconds"), "작업": f"문구{action}",
                 "customer_id": diag.get("customer_id"), "adgroup": adgroup_id, "대상문구": targets,
                 "확인": len(done)})
    word = {"pause": "껐습니다", "resume": "켰습니다", "delete": "지웠습니다"}[action]
    return {"실행": True, "요청": len(targets), "확인": len(done), "검증됨": len(done) == len(targets),
            "요약": (f"문구 {len(done)}개를 {word}." if len(done) == len(targets) else
                     f"{len(targets)}개 중 {len(done)}개만 확인됩니다 — 광고관리자에서 확인하세요.")}
