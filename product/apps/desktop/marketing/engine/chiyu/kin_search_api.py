"""지식iN 검색 API — 검색어마다 «지식iN 결과가 몇 건인가»와 상위 글을 공식 API 로 적는다.

대표님(2026-10-13): «네이버 검색 API 키 이용하면 검색했을 때 결과에서 지식인 몇 개
있는지 등등 할 수 있다.»

## 어떤 API 인가

`chiyu/naverhub.py` 의 **NAVER API HUB 검색**(`/search/v1/kin`)이다. openapi.naver.com 의
`/v1/search/kin.json` 과 같은 검색을 네이버 클라우드 키(`NCP_APIGW_API_KEY_ID` ·
`NCP_APIGW_API_KEY`)로 부른다. 새 키를 만들지 않는다 — 앱 설정의 「네이버 API HUB」 두 칸 그대로.

## 무엇을 적나 — `지식iN_검색API.json`

    {수집일, 갱신, 출처, 조회: {날짜: 호출 수}, 상한, 검색어별: {검색어: {
        total     지식iN 검색 결과 수(API 의 total)
        상위글    정확도순(sort=sim) 앞쪽 글 최대 10개 — rank·title·link·description·docId·답변수
        최신글    날짜순(sort=date) 맨 위 글 한 건(선택·상한 있음). **날짜는 없다**
        수집일 · saved_at
    }}}

🔴 지식iN 검색 API 는 **글의 작성일을 주지 않는다**(블로그 검색의 postdate 같은 칸이 없다).
   그래서 «최신글»은 날짜순 정렬의 맨 위 글을 적을 뿐, 날짜를 지어 넣지 않는다.

🔴 `total` 은 토큰 매칭 결과 수다(`naverhub` 머리말의 블로그 실측과 같은 성질). «이 검색어를
   노린 질문 수»가 아니고, 통합검색 화면의 지식iN 칸과도 다르다(`kin3` 머리말 — 20%대 일치).
   검색어끼리 견주는 상대값으로 읽는다.

## 호출을 아끼는 법

* **이미 산 응답을 다시 쓴다.** 새벽 `kin3` 수집의 ③「답변 적은 글」이 검색어마다 이미
  `sort=sim, display=50` 으로 부른다. `Recorder` 가 그 응답을 붙잡아 두면 total·상위글은
  **추가 호출 0회**다.
* 붙잡은 것이 없으면 `display=10` 으로 한 번 부른다. 보관 시간(`CHIYU_KEYWORD_CACHE_HOURS`,
  기본 24시간) 안에 받은 값이 있으면 부르지 않는다.
* 날짜순(`sort=date`)은 검색어당 1회 더 든다 — `CHIYU_KIN_SEARCH_DATE_LIMIT`(기본 50, 0 이면 끔)
  개까지만.
* 이 모듈이 **새로 부른 호출 수**를 날짜별로 세어, 사무소가 정한 「하루 조회 상한」
  (`CHIYU_KEYWORD_LOOKUPS_PER_DAY`, 기본 300) 값을 넘기지 않는다. 검색광고 API 의 카운터
  (`console_data._remember_lookup`)와는 **따로 센다** — 그 카운터는 검색광고 호출 한도를 지키려고
  둔 것이고 API HUB 는 다른 서비스다(데이터랩과 같은 규칙).
"""

from __future__ import annotations

import collections
import json
import os
from datetime import date, datetime
from pathlib import Path
from typing import Any, Callable

from .paths import output_dir

FILE_NAME = "지식iN_검색API.json"
NO_KEY = "API 키가 없어 수집하지 않았습니다"
SOURCE = "네이버 API HUB 지식iN 검색(공식 검색 API, /search/v1/kin)"
TOP_N = 10
DATE_LIMIT_DEFAULT = 50
# 날짜별 호출 수는 최근 이만큼만 둔다. 파일이 끝없이 자라지 않게 한다.
KEEP_DAYS = 14
# 검색어별 값은 이 날수가 지나면 내린다.
ENTRY_KEEP_DAYS = 30


def store_path() -> Path:
    return output_dir() / FILE_NAME


def load() -> dict:
    try:
        value = json.loads(store_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _save(data: dict) -> Path:
    path = store_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    return path


def date_limit() -> int:
    """날짜순 호출을 몇 검색어까지 할까. `CHIYU_KIN_SEARCH_DATE_LIMIT`. 0 이면 하지 않는다."""
    raw = os.getenv("CHIYU_KIN_SEARCH_DATE_LIMIT", "").strip()
    if not raw:
        return DATE_LIMIT_DEFAULT
    try:
        return max(0, min(int(raw), 1000))
    except ValueError:
        return DATE_LIMIT_DEFAULT


class Recorder:
    """다른 수집이 이미 부른 **지식iN 검색 응답**을 붙잡아 둔다. 같은 검색을 두 번 사지 않는다.

    `NaverHubClient` 자리에 그대로 끼운다 — `search` 만 가로채고 나머지는 원래 클라이언트로 보낸다.
    """

    def __init__(self, client: Any):
        self.client = client
        self.kin: dict[tuple[str, str], dict] = {}

    def search(self, kind: str, query: str, display: int = 1, start: int = 1,
               sort: str = "sim") -> dict[str, Any]:
        r = self.client.search(kind, query, display=display, start=start, sort=sort)
        if kind == "kin" and start == 1 and isinstance(r, dict):
            self.kin[(query, sort)] = r
        return r

    def __getattr__(self, name: str) -> Any:
        return getattr(self.client, name)


def top_items(payload: dict | None, n: int = TOP_N) -> list[dict]:
    """정확도순 응답을 **글 단위로** 접어 앞에서 n개. 답변 단위로 오므로 같은 글이 반복된다
    (`kin3.kin_hits` 와 같은 접기). `답변수` 는 조회 창 안의 반복 횟수라 하한이다."""
    from . import kin3

    counts: collections.Counter[str] = collections.Counter()
    order: list[str] = []
    meta: dict[str, dict] = {}
    for item in (payload or {}).get("items") or []:
        if not isinstance(item, dict):
            continue
        doc = kin3._docid(str(item.get("link") or ""))
        if not doc:
            continue
        counts[doc] += 1
        if doc not in meta:
            meta[doc] = {"title": kin3._strip(str(item.get("title") or "")),
                         "link": kin3._clean(str(item.get("link") or "")),
                         "description": kin3._strip(str(item.get("description") or ""))[:200],
                         "docId": doc}
            order.append(doc)
    return [{"rank": i, **meta[d], "답변수": counts[d]} for i, d in enumerate(order[:n], 1)]


def _total(payload: dict | None) -> int | None:
    try:
        return int((payload or {}).get("total"))
    except (TypeError, ValueError):
        return None


def _newest(payload: dict | None) -> dict | None:
    rows = top_items(payload, n=1)
    if not rows:
        return None
    row = rows[0]
    return {"title": row["title"], "link": row["link"], "docId": row["docId"]}


def _days_old(day: Any, now: datetime) -> int:
    try:
        return (now.date() - date.fromisoformat(str(day)[:10])).days
    except ValueError:
        return 10 ** 6


def _fresh(saved_at: str, hours: int, now: datetime) -> bool:
    try:
        then = datetime.fromisoformat(str(saved_at))
    except (TypeError, ValueError):
        return False
    return (now - then).total_seconds() < hours * 3600


def _limits() -> tuple[int, int]:
    from . import adpush

    return adpush.keyword_cache_hours(), adpush.keyword_lookups_per_day()


def collect(client: Any, keywords: list[str], *, recorded: dict | None = None,
            with_date: bool | None = None, date_cap: int | None = None,
            cache_hours: int | None = None, per_day: int | None = None,
            refresh: bool = False, now: datetime | None = None,
            progress: Callable[[str], None] | None = None) -> dict:
    """검색어마다 total·상위글(·최신글)을 받아 `지식iN_검색API.json` 에 쓴다.

    Args:
        client: `NaverHubClient`(또는 같은 `search` 를 가진 것). `Recorder` 면 붙잡은 응답을 먼저 쓴다.
        recorded: `{(검색어, 'sim'|'date'): 응답}`. 안 주면 `client.kin` 을 본다.
        with_date / date_cap: 날짜순 호출 여부·상한. 안 주면 `CHIYU_KIN_SEARCH_DATE_LIMIT`.
        cache_hours / per_day: 안 주면 사무소 설정(`adpush`).

    Returns: {검색어, 재사용, 보관, 호출, 상한초과, 오류, 사유}
    """
    from .naverhub import HubError

    say = progress or (lambda m: None)
    now = now or datetime.now()
    today = now.date().isoformat()
    if cache_hours is None or per_day is None:
        hours, cap = _limits()
        cache_hours = hours if cache_hours is None else cache_hours
        per_day = cap if per_day is None else per_day
    if date_cap is None:
        date_cap = date_limit()
    if with_date is False:
        date_cap = 0
    rec = recorded if recorded is not None else getattr(client, "kin", None) or {}

    data = load()
    entries: dict[str, dict] = data.get("검색어별") if isinstance(data.get("검색어별"), dict) else {}
    lookups: dict[str, int] = data.get("조회") if isinstance(data.get("조회"), dict) else {}
    used = int(lookups.get(today) or 0)
    out = {"검색어": 0, "재사용": 0, "보관": 0, "호출": 0, "상한초과": 0, "오류": 0, "사유": ""}
    dates_left = max(0, int(date_cap))
    stop = ""

    def call(query: str, display: int, sort: str) -> dict:
        nonlocal used
        used += 1
        out["호출"] += 1
        # Recorder 를 거치면 그쪽에도 남는다 — 상관없다. 원래 클라이언트로 부른다.
        target = getattr(client, "client", client)
        return target.search("kin", query, display=display, sort=sort)

    seen: set[str] = set()
    for raw in keywords:
        q = str(raw or "").strip()
        if not q or q in seen:
            continue
        seen.add(q)
        out["검색어"] += 1
        kept = entries.get(q) if isinstance(entries.get(q), dict) else None
        kept_fresh = bool(kept) and not refresh and _fresh(kept.get("saved_at", ""), cache_hours, now)
        entry: dict | None = None

        sim = rec.get((q, "sim"))
        if isinstance(sim, dict):
            entry = {"total": _total(sim), "상위글": top_items(sim)}
            out["재사용"] += 1
        elif kept_fresh:
            out["보관"] += 1
            continue
        elif stop:
            continue
        elif used >= per_day:
            out["상한초과"] += 1
            continue
        else:
            try:
                sim = call(q, TOP_N, "sim")
            except HubError as exc:
                out["오류"] += 1
                say(f"  {q}: 지식iN 검색 실패 — {exc}")
                if exc.status in (0, 401, 403):
                    stop = out["사유"] = f"API HUB 가 거절했습니다({exc.status}) — 남은 검색어는 부르지 않았습니다."
                continue
            entry = {"total": _total(sim), "상위글": top_items(sim)}

        # 날짜순 맨 위 글(선택). 보관 안의 값이 있으면 다시 사지 않는다.
        newest = None
        dated = rec.get((q, "date"))
        if isinstance(dated, dict):
            newest = _newest(dated)
        elif kept and kept.get("최신글") and _fresh(kept.get("saved_at", ""), cache_hours, now) and not refresh:
            newest = kept.get("최신글")
        elif dates_left > 0 and used < per_day and not stop:
            dates_left -= 1
            try:
                newest = _newest(call(q, 1, "date"))
            except HubError as exc:
                out["오류"] += 1
                say(f"  {q}: 날짜순 조회 실패 — {exc}")
        entry["최신글"] = newest
        entry["수집일"] = today
        entry["saved_at"] = now.isoformat(timespec="minutes")
        entries[q] = entry

    lookups[today] = used
    lookups = {k: v for k, v in sorted(lookups.items())[-KEEP_DAYS:]}
    # 한 달 넘게 다시 안 본 검색어는 내린다 — 고르기에서 빠진 말이 화면에 옛 숫자로 남지 않게.
    entries = {k: v for k, v in entries.items()
               if isinstance(v, dict) and _days_old(v.get("수집일"), now) <= ENTRY_KEEP_DAYS}
    _save({"수집일": today, "갱신": now.isoformat(timespec="minutes"), "출처": SOURCE,
           "조회": lookups, "상한": per_day, "보관시간": cache_hours,
           "키없음": False, "사유": out["사유"] or None, "검색어별": entries})
    say(f"  지식iN 검색 API — 검색어 {out['검색어']} · 재사용 {out['재사용']} · 보관 {out['보관']} · "
        f"새 호출 {out['호출']} · 상한 초과 {out['상한초과']} · 오류 {out['오류']}")
    return out


def record_missing_key(reason: str = "") -> Path:
    """키가 없어 못 모았다는 사실을 적는다. **숫자는 지어내지 않는다** — 예전에 받은 값은
    그 수집일과 함께 그대로 두고, 화면은 이 표시를 보고 «API 키가 없어 수집하지 않았습니다»를 띄운다."""
    data = load()
    data.update({"키없음": True, "사유": NO_KEY + (f" — {reason}" if reason else ""),
                 "확인일": date.today().isoformat(), "출처": SOURCE})
    data.setdefault("검색어별", {})
    return _save(data)


def facts(keywords: list[str] | None = None, top: int = 5) -> dict:
    """화면·MCP 용 요약. 파일을 읽기만 한다(네트워크 없음).

    Returns: {available, 키없음, 사유, 수집일, 출처, 검색어별: [{검색어, total, 상위글[:top], 최신글, 수집일}]}
    """
    data = load()
    entries = data.get("검색어별") if isinstance(data.get("검색어별"), dict) else {}
    names = list(keywords) if keywords is not None else list(entries)
    rows = []
    for q in names:
        e = entries.get(q)
        if not isinstance(e, dict):
            continue
        rows.append({"검색어": q, "total": e.get("total"),
                     "상위글": list(e.get("상위글") or [])[:top],
                     "최신글": e.get("최신글"), "수집일": e.get("수집일")})
    if not data:
        reason = "아직 지식iN 검색 API 로 모은 적이 없습니다 — 지식iN 3부류 수집이 돌면 채워집니다."
    elif data.get("키없음"):
        reason = str(data.get("사유") or NO_KEY)
    else:
        reason = data.get("사유")
    return {"available": bool(rows), "키없음": bool(data.get("키없음")), "사유": reason,
            "수집일": data.get("수집일"), "출처": data.get("출처") or SOURCE,
            "검색어별": rows}
