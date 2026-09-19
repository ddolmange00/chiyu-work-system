"""파워링크 광고 소재 등록 — 돈이 나가는 두 번째 모듈.

## 왜 별도 모듈인가

`adpush.py` 는 **키워드**를 등록한다. 그런데 네이버에서 키워드와 소재는
붙어 있는 것이 아니다.

    캠페인
     └ 광고그룹
        ├ 키워드      ← adpush.py      (/ncc/keywords)
        └ 광고 소재    ← 이 파일        (/ncc/ads)

**소재는 광고그룹에 붙는다.** 그룹 하나에 소재 몇 개를 두면 그 그룹의 모든
키워드가 그것을 돌려 쓴다. 즉 "검색어별 소재"라는 개념이 네이버에 없다.
그래서 화면에서 검색어마다 문구를 보여주더라도, 등록은 **그룹 단위**다.

## 규격은 실측으로 확정했다 (2026-08-26)

문서를 믿지 않고 API 에 길이를 바꿔 가며 넣어 거부 메시지를 읽었다.

    제목  1~15자     16자 → "too long (maximum allowed: 15)"
    설명 20~45자     19자 → "too short (required minimum: 20)"

**최소 길이가 있다는 것을 그전에는 몰랐다.** 상한만 검사하고 있었고,
문구가 우연히 20자를 넘겨서 문제가 안 드러났다.

## 안전장치 — `adpush.py` 와 같은 급으로 건다

소재는 키워드보다 위험이 하나 더 있다. **검수**다. 네이버가 내용을 보고
반려하면 그 그룹 광고가 안 나간다. 그래서 등록 후 상태를 다시 읽는다.

    ① 계정 확인      adpush.diagnose 를 그대로 쓴다 (같은 관문)
    ② 일시중지 등록   userLock=True — 사람이 켜기 전엔 안 나간다
    ③ 개수 상한      한 그룹에 한 번에 MAX_ADS 개까지
    ④ 규격 재검사     길이·금지어를 여기서 **다시** 본다
                     (`adcopy` 가 통과시켰어도 믿지 않는다 — CRIT-3 과 같은 이유)
    ⑤ 등록 후 재조회   "성공 응답"이 아니라 **조회 결과**로 확인
    ⑥ 로그           의도/결과를 따로 남긴다. 되돌릴 ID 를 포함한다

## ⚠️ 한계

* **연결 URL 은 광고그룹의 비즈채널에서 가져온다.** 사무소가 광고관리자에서
  미리 등록해 둔 사이트다. 이 도구가 URL 을 지어내지 않는다.
* 검수 통과 여부는 **여기서 알 수 없다.** 등록 직후 상태는 보통 «검토중»이고,
  결과는 몇 시간 뒤에 나온다. 그래서 `inspect_status()` 를 따로 둔다.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime
from pathlib import Path

from . import adcopy
from .adpush import GuardFailed, _append_log
from .paths import output_dir

# 한 그룹에 한 번에 등록할 소재 수. 네이버는 그룹당 여러 개를 허용하지만
# **한 번에 많이 넣으면 어떤 것이 반려됐는지 추적이 어렵다.**
MAX_ADS = 5

AD_TYPE = "TEXT_45"          # 파워링크 텍스트 소재
LOG = output_dir() / "광고소재_로그.jsonl"


def business_channel(client, adgroup_id: str) -> dict:
    """광고그룹이 물고 있는 비즈채널(연결 URL).

    🔴 URL 을 이 도구가 정하지 않는다. 사무소가 광고관리자에 등록해 둔 채널을
       그대로 쓴다. 엉뚱한 주소로 광고를 내보내는 사고를 원천 차단한다.
    """
    ag = client._request("GET", "/ncc/adgroups/" + adgroup_id) or {}
    pc = ag.get("pcChannelId")
    mo = ag.get("mobileChannelId") or pc
    if not pc:
        raise GuardFailed(
            "광고그룹에 연결된 비즈채널(사이트)이 없습니다. "
            "광고관리자에서 먼저 사이트를 등록해 주세요.")
    chans = client._request("GET", "/ncc/channels",
                            params={"channelTp": "SITE"}) or []
    by_id = {c.get("nccBusinessChannelId"): c for c in chans}
    ch = by_id.get(pc) or {}
    url = ch.get("channelKey") or (ch.get("businessInfo") or {}).get("site")
    if not url:
        raise GuardFailed(f"비즈채널 {pc} 의 사이트 주소를 읽지 못했습니다.")
    return {"pc": pc, "mobile": mo, "url": url, "name": ch.get("name", "")}


def validate(headline: str, description: str) -> list[str]:
    """규격·표현 재검사. **`adcopy` 가 통과시켰어도 여기서 다시 본다.**

    🔴 CRIT-3 과 같은 이유다 — 호출자가 만든 값을 그대로 믿으면 방어선이
       한 겹뿐이다. 화면을 거치지 않고 이 함수를 직접 부를 수도 있다.
    """
    bad = []
    h, d = str(headline or ""), str(description or "")
    if not (adcopy.MIN_TITLE <= adcopy._len(h) <= adcopy.MAX_TITLE):
        bad.append(f"제목이 {adcopy._len(h)}자입니다 "
                   f"({adcopy.MIN_TITLE}~{adcopy.MAX_TITLE}자여야 합니다)")
    if not (adcopy.MIN_DESC <= adcopy._len(d) <= adcopy.MAX_DESC):
        bad.append(f"설명이 {adcopy._len(d)}자입니다 "
                   f"({adcopy.MIN_DESC}~{adcopy.MAX_DESC}자여야 합니다)")
    for 곳, 글 in (("제목", h), ("설명", d)):
        for 지적 in adcopy.lint(글):
            bad.append(f"{곳} — {지적}")
    return bad


def plan(items: list[dict], client=None, adgroup_id: str = "") -> dict:
    """등록할 소재를 정리한다. **여기까지는 돈이 안 나간다.**

    Args:
        items: [{"제목": ..., "설명": ...}, ...]

    Returns:
        {"rows": [...], "skipped": [{"제목","사유"}], "n": int, "채널": {...}}
    """
    rows, skipped = [], []
    for it in (items or [])[:MAX_ADS * 4]:
        h = str(it.get("제목") or "").strip()
        d = str(it.get("설명") or "").strip()
        bad = validate(h, d)
        if bad:
            skipped.append({"제목": h or "(빈 제목)", "사유": " / ".join(bad)})
            continue
        if any(r["제목"] == h and r["설명"] == d for r in rows):
            skipped.append({"제목": h, "사유": "같은 소재가 이미 목록에 있습니다"})
            continue
        if len(rows) >= MAX_ADS:
            skipped.append({"제목": h, "사유": f"한 번에 {MAX_ADS}개까지만 등록합니다"})
            continue
        rows.append({"제목": h, "설명": d})

    채널 = {}
    if client is not None and adgroup_id:
        채널 = business_channel(client, adgroup_id)
    return {"rows": rows, "skipped": skipped, "n": len(rows), "채널": 채널,
            "요약": (f"{len(rows)}개 소재 등록 예정"
                     + (f" · {len(skipped)}개 건너뜀" if skipped else ""))}


def push(client, adgroup_id: str, plan_result: dict, *,
         confirm: bool = False, diag: dict | None = None) -> dict:
    """실제 등록. **일시중지 상태로 들어간다.**"""
    if not confirm:
        return {"실행": False, "사유": "confirm=True 가 아닙니다. 아무것도 등록하지 않았습니다."}
    if diag is None or not diag.get("통과"):
        raise GuardFailed("계정 진단을 통과하지 못했습니다. "
                          + (diag or {}).get("사유", "진단 결과가 없습니다."))

    rows = plan_result.get("rows") or []
    if not rows:
        return {"실행": False, "사유": "등록할 소재가 없습니다."}
    if len(rows) > MAX_ADS:
        raise GuardFailed(f"소재 {len(rows)}개는 상한 {MAX_ADS}개를 넘습니다.")

    # 🔴 호출자가 조립한 plan_result 를 믿지 않고 **여기서 다시 검사**한다.
    for r in rows:
        bad = validate(r.get("제목"), r.get("설명"))
        if bad:
            raise GuardFailed(f"규격에 맞지 않는 소재가 있습니다 — {r.get('제목')}: "
                              + " / ".join(bad))

    채널 = plan_result.get("채널") or business_channel(client, adgroup_id)
    url = 채널["url"]

    op_id = str(uuid.uuid4())
    _log({"시각": datetime.now().isoformat(timespec="seconds"), "종류": "의도",
          "op_id": op_id, "customer_id": diag.get("customer_id"),
          "adgroup": adgroup_id, "연결URL": url,
          "소재": [{"제목": r["제목"], "설명": r["설명"]} for r in rows]})

    만듦, 실패 = [], []
    for r in rows:
        body = {
            "nccAdgroupId": adgroup_id,
            "type": AD_TYPE,
            "ad": {
                "headline": r["제목"],
                "description": r["설명"],
                "pc": {"final": url},
                "mobile": {"final": url},
            },
            "userLock": True,        # ⭐ 일시중지로 등록
        }
        try:
            got = client._request("POST", "/ncc/ads", json_body=body) or {}
            만듦.append({"nccAdId": got.get("nccAdId"), "제목": r["제목"],
                        "설명": r["설명"], "상태": got.get("inspectStatus")})
        except Exception as exc:                        # noqa: BLE001
            실패.append({"제목": r["제목"], "사유": f"{type(exc).__name__}: {exc}"[:200]})

    # 🔴 "성공 응답"을 믿지 않는다. 조회해서 실제로 들어갔는지 본다 (#020).
    after = client._request("GET", "/ncc/ads",
                            params={"nccAdgroupId": adgroup_id}) or []
    있는_id = {a.get("nccAdId") for a in after}
    확인 = [x for x in 만듦 if x["nccAdId"] in 있는_id]

    결과 = {
        "실행": True,
        "등록수": len(확인),
        "요청": len(rows),
        "실패": 실패,
        "소재": 확인,
        "검증됨": len(확인) == len(만듦) == len(rows),
        "연결URL": url,
        "상태": ("전부 일시중지 상태입니다. 네이버 **검수**를 통과해야 노출됩니다 — "
                 "보통 몇 시간 걸리고, 결과는 광고관리자에서 확인하세요."),
    }
    _log({"시각": datetime.now().isoformat(timespec="seconds"), "종류": "결과",
          "op_id": op_id, "customer_id": diag.get("customer_id"),
          "adgroup": adgroup_id, **{k: 결과[k] for k in
                                    ("등록수", "요청", "소재", "검증됨")}})
    return 결과


def inspect_status(client, adgroup_id: str) -> list[dict]:
    """등록한 소재의 **검수 상태**. 길이를 통과해도 여기서 반려될 수 있다."""
    ads = client._request("GET", "/ncc/ads",
                          params={"nccAdgroupId": adgroup_id}) or []
    out = []
    for a in ads:
        ad = a.get("ad") or {}
        out.append({
            "nccAdId": a.get("nccAdId"),
            "제목": ad.get("headline", ""),
            "설명": ad.get("description", ""),
            "검수": a.get("inspectStatus", "(모름)"),
            "사유": a.get("inspectRequestMsg") or "",
            "일시중지": bool(a.get("userLock")),
        })
    return out


def remove(client, ad_ids: list[str], *, confirm: bool = False) -> dict:
    """되돌리기. 로그의 `nccAdId` 로 지운다."""
    if not confirm:
        return {"실행": False, "사유": "confirm=True 가 아닙니다."}
    지움, 실패 = [], []
    for i in ad_ids or []:
        try:
            client._request("DELETE", "/ncc/ads/" + str(i))
            지움.append(i)
        except Exception as exc:                        # noqa: BLE001
            실패.append({"id": i, "사유": str(exc)[:120]})
    _log({"시각": datetime.now().isoformat(timespec="seconds"), "작업": "삭제",
          "대상": ad_ids, "지움": len(지움), "실패": 실패})
    return {"실행": True, "지움": len(지움), "실패": 실패}


def _log(record: dict) -> None:
    LOG.parent.mkdir(parents=True, exist_ok=True)
    with LOG.open("a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")


def limits() -> list[str]:
    return [
        f"제목 {adcopy.MIN_TITLE}~{adcopy.MAX_TITLE}자 · 설명 "
        f"{adcopy.MIN_DESC}~{adcopy.MAX_DESC}자 — 네이버 API 에 직접 물어 확인한 값입니다.",
        "소재는 **광고그룹**에 붙습니다. 검색어별로 다른 소재를 달 수 없고, "
        "그룹의 모든 키워드가 같은 소재를 돌려 씁니다.",
        "등록되는 소재는 전부 **일시중지** 상태입니다. 그리고 네이버 **검수**를 "
        "통과해야 노출됩니다 — 길이를 통과해도 내용으로 반려될 수 있습니다.",
        "연결 URL 은 광고그룹에 연결된 **비즈채널**에서 가져옵니다. "
        "이 도구가 주소를 지어내지 않습니다.",
    ]
