"""스모크 테스트 — 인증과 API 응답이 정상인지 3단계로 확인한다.

    python smoke_test.py

  1) 서명 알고리즘 자체 검증 (네트워크 불필요)
  2) 키워드도구(RelKwdStat) 호출 — 시드 1개
  3) 입찰가 추정(Estimate) 호출 — 키워드 1개

키 발급 직후 이 스크립트를 먼저 돌려보고, 전부 OK 가 뜨면 run.py 를 실행하세요.
"""

from __future__ import annotations
import sys as _sys, pathlib as _pathlib  # noqa: E402
# embeddable 파이썬은 ._pth 때문에 작업 폴더를 sys.path 에 넣지 않는다.
# 설치본에서 옆 모듈을 못 찾는 것을 막는다.
_here = str(_pathlib.Path(__file__).resolve().parent)
if _here not in _sys.path:
    _sys.path.insert(0, _here)


import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from chiyu.auth import make_signature  # noqa: E402
from chiyu.config import ConfigError, Settings  # noqa: E402

TEST_KEYWORD = "회전근개파열 산재"
# 수집 표에 있을 리 없는 검색어. 「없는 검색어」 경로가 **사유를 남기는지** 본다.
UNCOLLECTED_KEYWORD = "존재하지않는검색어확인용"


def say(message: str = "") -> None:
    print(message, flush=True)


def setup_console() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass


def check_freshness() -> bool:
    """자료 최신도 계약(§10.1). **네트워크 없이 돌고, 아무것도 실행하지 않는다.**

    빈 아카이브에서도 모든 칸이 있어야 하고, 한 번도 수집한 적 없는 작업은
    「모른다」가 아니라 `stale:true` 여야 한다 — 그래야 자동 최신화가 시작된다.
    """
    say("[0/3] 자료 최신도 계약 확인  (freshness)")
    import serve

    try:
        payload = serve.freshness()
    except Exception as exc:  # noqa: BLE001
        say(f"      실패 — freshness: {type(exc).__name__}: {exc}")
        return False

    top = ("now", "archive", "lock", "running", "tasks", "stale",
           # 「오늘 받았나」와 탭 ↔ 작업 표. 화면이 이 둘을 스스로 계산하면
           # 서버와 판정이 갈라진다(같은 자료가 여기선 최신, 저기선 낡음).
           "today", "tabs", "last_run", "auto", "credentials")
    missing = [key for key in top if key not in payload]
    if missing:
        say(f"      실패 — freshness: 빠진 칸 {', '.join(missing)}")
        return False

    row_keys = ("key", "name", "file", "collected_at", "age_hours", "stale",
                "threshold_hours", "today", "state", "log_tail")
    for row in payload["tasks"]:
        gap = [key for key in row_keys if key not in row]
        if gap:
            say(f"      실패 — freshness: {row.get('key')} 에 빠진 칸 {', '.join(gap)}")
            return False
        # 한 번도 수집하지 않았는데 임계가 있는 작업은 반드시 오래된 것이다.
        if row["threshold_hours"] is not None and row["collected_at"] is None and not row["stale"]:
            say(f"      실패 — freshness: {row['key']} 이 수집된 적 없는데 stale 이 아닙니다")
            return False

    # 매일 작업은 **달력 기준**이다 — 오늘 받지 않았는데 stale 이 아니면 안 된다.
    for row in payload["tasks"]:
        if row["threshold_hours"] is None or row["key"] == "keywords":
            continue                       # 전수 발굴만 주기가 길어 시간으로 센다
        if not row["today"] and not row["stale"]:
            say(f"      실패 — freshness: {row['key']} 이 오늘 수집이 아닌데 stale 이 아닙니다")
            return False

    # 탭 표가 가리키는 작업이 실제로 있어야 한다. 없는 키를 가리키면 화면은
    # 「이 자료만 다시」를 눌러도 아무것도 안 도는 버튼을 갖게 된다.
    import serve as _serve

    for tab, keys in (payload["tabs"] or {}).items():
        unknown = [k for k in keys if k not in _serve.TASKS]
        if unknown:
            say(f"      실패 — freshness: 탭 {tab} 가 없는 작업을 가리킵니다 {unknown}")
            return False
    if "keywords_daily" not in _serve.TASKS:
        say("      실패 — freshness: 매일 갱신 작업(keywords_daily)이 없습니다")
        return False

    # 부분 조회 — 준 작업만 세는가.
    one = _serve.freshness("kin3")
    if [row["key"] for row in one["tasks"]] != ["kin3"]:
        say("      실패 — freshness(tasks=…): 준 작업만 세지 않습니다")
        return False

    creds = payload["credentials"]
    if not all(isinstance(creds.get(key), bool) for key in ("searchAds", "apiHub")):
        say("      실패 — freshness: credentials 가 참·거짓이 아닙니다")
        return False
    auto = payload["auto"]
    if not all(key in auto for key in ("enabled", "daily", "keywords_days")):
        say("      실패 — freshness: auto 설정이 계약대로가 아닙니다")
        return False

    lock_row = payload["lock"]
    if lock_row is not None:
        # 🔴 잠금은 «파일이 있다»가 아니라 «정말 돌고 있다»를 말해야 한다.
        #    죽은 잠금을 살아 있다고 읽어 3시간을 막은 적이 있다(2026-09-13).
        gap = [key for key in ("alive", "reason") if key not in lock_row]
        if gap:
            say(f"      실패 — freshness: lock 에 빠진 칸 {', '.join(gap)}")
            return False
    lock = ("없음" if lock_row is None
            else f"{lock_row.get('owner')} (alive={lock_row.get('alive')})")
    say(f"      OK — freshness: 아카이브 {payload['archive']}")
    say(f"           오늘 수집 완료 {payload['today']} / 탭 {len(payload['tabs'])}개")
    say(f"           오래된 작업 {len(payload['stale'])}건 {payload['stale']} / 잠금 {lock} / "
        f"인증 검색광고 {creds['searchAds']} · API HUB {creds['apiHub']}")
    return True


def check_links() -> bool:
    """계약 §14.2 — 최종 URL(UTM)이 `AdKeyword.links` 로 실려 나가는가.

    **네트워크도, 인증값도 쓰지 않는다.** 여기서 보는 것은 두 가지다.
      ① 준 URL 이 `links.pc.final`·`links.mobile.final` 모양으로 계획에 실리는가
      ② `http(s)://` 가 아닌 값이 **계획 단계에서** 거절되는가
         (`serve.py` 가 이 예외를 400 으로 바꾼다 — 돈이 나가기 전이다)
    """
    say("[0/3] 최종 URL 계약 확인  (ads/plan·push 의 links)")
    import pandas as pd

    from chiyu import adpush

    adtbl = pd.DataFrame([{"키워드": "산재 노무사", "진입가": 120,
                           "총검색량": 1000, "월최대비용": 5000}])
    pc = "https://example.com/?utm_source=naver&utm_term=%EC%82%B0%EC%9E%AC"
    mo = "https://m.example.com/?utm_source=naver"

    p = adpush.plan(adtbl, links={"pc": pc, "mobile": mo})
    row = (p.get("rows") or [{}])[0]
    want = {"pc": {"final": pc}, "mobile": {"final": mo}}
    if row.get("links") != want:
        say(f"      실패 — 계획 줄의 links 가 계약과 다릅니다: {row.get('links')!r}")
        return False
    if p.get("최종URL") != {"pc": pc, "mobile": mo}:
        say(f"      실패 — 계획의 최종URL 이 다릅니다: {p.get('최종URL')!r}")
        return False

    # 안 주면 예전 그대로 — 줄에 links 가 붙지 않는다(광고그룹 URL 을 따른다).
    p0 = adpush.plan(adtbl)
    if "links" in (p0.get("rows") or [{}])[0] or p0.get("links") is not None:
        say("      실패 — links 를 안 줬는데 계획에 URL 이 붙었습니다")
        return False

    for bad in ("example.com/a", "javascript:alert(1)", "htp://example.com", "  "):
        try:
            adpush.plan(adtbl, links={"pc": bad})
        except ValueError:
            continue
        if bad.strip() == "":
            continue        # 빈 값은 «안 줌»과 같다
        say(f"      실패 — 스킴이 틀린 URL 을 통과시켰습니다: {bad!r}")
        return False
    say(f"      OK — links 계약: pc·mobile 이 final 로 실리고, http(s) 아닌 값 4종을 거절")
    return True


def check_channel_route() -> bool:
    """채널 배정 — 「진입가를 모른다」를 「판정 못 한다」로 끝내지 않는가.

    🔴 2026-09-20. 이 가지가 없어 예산 계획이 고른 206개 중 158개(77%)가
       상세에서 「판단 보류」로 떴다. 화면 둘이 같은 검색어를 다르게 말했다.
       네이버는 검색량이 가려진 말의 진입가를 주지 않는데 그 구간이 롱테일
       독점 구간이다 — 광고주가 붙어 있으면(자리 ≥ 1) 최저가로 켜 보는 자리다.
    """
    say("[0/3] 채널 배정 계약 확인  (진입가 미상 + 광고자리)")
    import pandas as pd

    from chiyu import channel

    rows = pd.DataFrame([
        {"키워드": "배관공산재", "최소노출입찰가": None, "블로그문서수": None,
         "노출광고수": 3, "검색의도": "2_실행(신청·보상)"},
        {"키워드": "아무도안사는말", "최소노출입찰가": None, "블로그문서수": None,
         "노출광고수": 0, "검색의도": "4_기타"},
        # 권역 밖 지역은 건너뛴다. 그런데 「손목터널증후군산재」에는 「군산」이
        # 이음매로 들어 있다 — 포함 여부로 막으면 멀쩡한 줄이 죽는다.
        {"키워드": "전주산재", "최소노출입찰가": 70, "블로그문서수": None,
         "노출광고수": 3, "검색의도": "4_기타"},
        {"키워드": "손목터널증후군산재", "최소노출입찰가": 2940, "블로그문서수": None,
         "노출광고수": 5, "검색의도": "4_기타"},
    ])
    routed = channel.route(rows, bid_cap=3_000)
    got = list(routed["채널"])
    if got[0] != channel.AD:
        say(f"      실패 — 진입가 미상인데 광고 자리 3개인 줄이 «{got[0]}» 로 갔습니다")
        return False
    if got[1] != channel.UNKNOWN:
        say(f"      실패 — 광고주도 없는 줄이 «{got[1]}» 로 갔습니다(판정불가여야 합니다)")
        return False
    why = str(routed["채널사유"].iloc[0])
    if "미상" not in why or "자리" not in why:
        say(f"      실패 — 사유에 «왜 광고인지»가 없습니다: {why}")
        return False
    if got[2] != channel.SKIP:
        say(f"      실패 — 권역 밖 「전주산재」가 «{got[2]}» 로 갔습니다(건너뜀이어야 합니다)")
        return False
    if got[3] != channel.AD:
        say(f"      실패 — 「손목터널증후군산재」가 «{got[3]}» 로 갔습니다 — "
            "「군산」 이음매를 지역으로 잘못 읽었습니다")
        return False
    say("      OK — 진입가 미상+자리 3개 → 광고 / 자리 0개 → 판정불가 / "
        "권역 밖 지역 → 건너뜀 / 이음매(증후군산재) 오탐 없음")
    return True


def check_console() -> bool:
    """화면이 부르는 읽기 엔드포인트가 계약대로 나오는가.

    산출물이 없으면 빈 목록이 정상이다 — 이 단계가 보는 것은 «값이 있는가»가
    아니라 «약속한 칸이 전부 있고, 없으면 사유가 적혀 있는가»다. 조용한 폴백
    (`x or {}`)으로 정상인 척하는 것을 여기서 잡는다.

    ⚠️ 대부분은 네트워크 없이 돌지만 둘은 예외다 — `keyword-detail`(수집 표에
       없는 검색어)과 `estimate` 는 **인증값이 있으면 검색광고 API 를 부른다.**
       둘 다 읽기 전용이고 광고를 바꾸지 않는다.
    """
    ok = check_freshness()
    say("")
    ok = check_channel_route() and ok
    say("")
    ok = check_links() and ok
    say("")
    say("[0/3] 콘솔 읽기 계약 확인  (keyword-detail · kin-opportunities · ad-registry · actions · estimate)")
    import console_data

    # 계약 §14.4 — 워크북이 **있으면** 「실측 데이터 없음」이 나가면 안 된다.
    # (수집이 도는 중이면 어제 워크북으로라도 표가 선다.)
    books = console_data._workbook_candidates()
    _df, frame_source = console_data._frame("all")
    if books and frame_source.get("label") == "실측 데이터 없음":
        say(f"      실패 — 워크북이 {len(books)}개 있는데 「실측 데이터 없음」이 나갑니다")
        ok = False
    if not frame_source.get("archive"):
        say("      실패 — _frame 의 source 에 archive(아카이브 절대경로)가 없습니다")
        ok = False
    say(f"      OK — 워크북 {len(books)}개 / 표: {frame_source.get('label')} "
        f"/ 파일 {frame_source.get('file')} / 폴더 {frame_source.get('archive')}")

    detail_keys = ("keyword", "found", "live", "calls", "suggestions", "intent",
                   # 계약 §11.1 — 「어디에 좋은가」·검색 추이·기기 비중.
                   "verdict", "trend", "devices",
                   "score", "axes", "customer_groups", "channel", "divergence",
                   "kin", "season", "registered", "performance", "report",
                   # 2026-09-20 — 「이 검색어가 왜 표에 있나」. 판정 단계를 편 것이라
                   # 없으면 화면이 근거 없이 검색어를 보여 주게 된다.
                   "origin",
                   "demo", "source")
    checks = (
        ("keyword-detail",
         lambda: console_data.keyword_detail({"q": TEST_KEYWORD}),
         detail_keys),
        # 수집 표에 없는 검색어. 인증값이 있으면 `live` 로 채워지고, 없으면
        # `found:false` 에 **사유**가 남아야 한다 — 둘 다 아니면 조용한 폴백이다.
        ("keyword-detail(미수집)",
         lambda: console_data.keyword_detail({"q": UNCOLLECTED_KEYWORD}),
         detail_keys),
        ("kin-opportunities",
         lambda: console_data.kin_opportunities({"limit": "5"}),
         ("source", "collected_at", "exa", "summary", "rows")),
        # 계약 §15.3 — 오늘 답할 질문. 파일이 없으면 **사유**가 있어야 한다.
        ("kin-queue",
         lambda: console_data.kin_queue({"limit": "5"}),
         ("source", "collected_at", "today", "summary", "rows")),
        ("ad-registry",
         lambda: console_data.ad_registry(),
         ("demo", "source", "rows", "totals", "groups")),
        # 계약 §12.1 — 오늘 할 작업. 산출물이 없어도 갈래 4개와 사유는 있어야 한다.
        ("recommendations",
         lambda: console_data.recommendations({"limit": "5"}),
         ("source", "generated_at", "groups")),
        ("alerts",
         lambda: console_data.alerts(),
         ("source", "generated_at", "items")),
        # 2026-09-20 — 「하루 X 원이면 어느 검색어를 켜나」. 지갑마다 소진율과
        # «예산을 넘겨 뺀 줄»이 사유와 함께 와야 한다.
        # 2026-09-20 — 목록은 산재 무관을 기본으로 숨기고, 몇 줄을 숨겼는지 말해야 한다.
        ("keywords(관련만)",
         lambda: console_data.keyword_payload({"view": "all", "limit": "10"}),
         ("rows", "total", "relevance", "excluded", "source")),
        ("budget-plan",
         lambda: console_data.budget_plan({"daily": "2000", "days": "14"}),
         ("daily", "days", "groups", "totals", "source", "notes")),
        # 계약 §13.1 — 실행 제안. 성과가 데모면 제안이 **비어 있어야** 정상이고,
        # 그 사유가 적혀 있어야 한다(가짜 제안 금지).
        ("actions",
         lambda: console_data.actions(),
         ("demo", "source", "generated_at", "window", "items", "summary")),
        # 계약 §13.3 — 입찰 시뮬레이터. 인증값이 없으면 `available:false` 와
        # **사유**가 와야 한다. 빈 곡선만 오면 조용한 폴백이다.
        ("estimate",
         lambda: console_data.estimate({"q": TEST_KEYWORD}),
         ("keyword", "device", "bids", "available", "points", "current_bid",
          "source", "warning")),
    )
    EXECUTE_ROUTES = {"ads/bid", "ads/pause", "ads/plan"}
    ACTION_KINDS = {"bid_down", "bid_up", "pause", "register",
                    "budget", "channel", "content"}
    for name, call, keys in checks:
        try:
            payload = call()
        except Exception as exc:  # noqa: BLE001 — 어느 칸에서 막혔는지 그대로 적는다
            say(f"      실패 — {name}: {type(exc).__name__}: {exc}")
            ok = False
            continue
        missing = [key for key in keys if key not in payload]
        source = payload.get("source") or {}
        if missing:
            say(f"      실패 — {name}: 빠진 칸 {', '.join(missing)}")
            ok = False
            continue
        if not source.get("label"):
            say(f"      실패 — {name}: source 에 label 이 없습니다")
            ok = False
            continue
        # 계약 §14.4 — 「어느 폴더의 어느 파일인가」. 둘 다 **칸이 늘 있어야**
        # 한다(값이 없을 수는 있다 — 실시간 조회는 파일이 없다).
        gap = [key for key in ("file", "archive") if key not in source]
        if gap:
            say(f"      실패 — {name}: source 에 빠진 칸 {', '.join(gap)}")
            ok = False
            continue
        if payload.get("found") is False and not source.get("warning"):
            say(f"      실패 — {name}: 찾지 못했는데 사유가 없습니다(조용한 폴백)")
            ok = False
            continue
        verdict = payload.get("verdict")
        if verdict is not None:
            gap = [key for key in ("where", "label", "reasons", "next", "basis")
                   if key not in verdict]
            if gap:
                say(f"      실패 — {name}: verdict 에 빠진 칸 {', '.join(gap)}")
                ok = False
                continue
            # 🔴 근거는 **숫자를 담아야** 한다. 「비쌉니다」만 있으면 사무소가
            #    얼마나 비싼지 모른 채 결정한다.
            if not any(any(ch.isdigit() for ch in line) for line in verdict["reasons"]):
                say(f"      실패 — {name}: verdict.reasons 에 숫자가 하나도 없습니다")
                ok = False
                continue
        trend = payload.get("trend")
        if trend is not None and not trend.get("available") and not trend.get("warning"):
            say(f"      실패 — {name}: 추이를 못 그렸는데 사유가 없습니다(조용한 폴백)")
            ok = False
            continue
        groups = payload.get("groups")
        if isinstance(groups, list) and name == "recommendations":
            keys = [str(group.get("key")) for group in groups]
            if keys != ["ads", "content", "kin", "tags"]:
                say(f"      실패 — {name}: 갈래가 계약과 다릅니다 {keys}")
                ok = False
                continue
            # 🔴 근거는 숫자를 담은 한 문장이어야 한다. 줄이 있는데 근거가 없으면
            #    사무소는 «왜 이것부터인가»를 모른 채 고른다.
            bad = [row.get("keyword") or row.get("title") or row.get("tag")
                   for group in groups for row in (group.get("rows") or [])
                   if group["key"] != "tags" and not str(row.get("reason") or "").strip()]
            if bad:
                say(f"      실패 — {name}: 근거 없는 줄 {len(bad)}건 — {bad[:3]}")
                ok = False
                continue
            # 🔴 한 문장만으로는 «왜 이 순위인가»를 못 말한다(2026-09-20). 광고·글
            #    갈래의 줄에는 근거 묶음(`reasons`)이 붙어야 하고, 각 칸은
            #    `{label, text}` 꼴이어야 한다 — 빈 칸을 만들 바에는 칸을 만들지 않는다.
            shapeless = [row.get("keyword")
                         for group in groups if group["key"] in ("ads", "content")
                         for row in (group.get("rows") or [])
                         if not isinstance(row.get("reasons"), list)
                         or any(not str((item or {}).get("label") or "").strip()
                                or not str((item or {}).get("text") or "").strip()
                                for item in (row.get("reasons") or []))]
            if shapeless:
                say(f"      실패 — {name}: 근거 묶음이 비거나 모양이 다른 줄 "
                    f"{len(shapeless)}건 — {shapeless[:3]}")
                ok = False
                continue
        if name == "actions":
            failed = False
            if payload["demo"] and payload["items"]:
                say(f"      실패 — {name}: 데모 성과인데 제안이 {len(payload['items'])}건 있습니다")
                ok = False
                continue
            if payload["demo"] and not source.get("warning"):
                say(f"      실패 — {name}: 데모인데 사유가 없습니다(조용한 폴백)")
                ok = False
                continue
            for item in payload["items"]:
                gap = [key for key in ("id", "kind", "title", "why", "effect",
                                       "priority", "basis") if key not in item]
                if gap:
                    say(f"      실패 — {name}: 항목에 빠진 칸 {gap} — {item.get('id')}")
                    failed = True
                    break
                if item["kind"] not in ACTION_KINDS:
                    say(f"      실패 — {name}: 모르는 종류 {item['kind']}")
                    failed = True
                    break
                # 🔴 근거는 **숫자를 담아야** 한다. 「비쌉니다」만 있으면 사무소가
                #    얼마나 비싼지 모른 채 광고를 바꾼다.
                if not any(any(ch.isdigit() for ch in line) for line in item["why"]):
                    say(f"      실패 — {name}: why 에 숫자가 없습니다 — {item['id']}")
                    failed = True
                    break
                route = (item.get("execute") or {}).get("route")
                if route is not None and route not in EXECUTE_ROUTES:
                    say(f"      실패 — {name}: 모르는 실행 경로 {route} — {item['id']}")
                    failed = True
                    break
                # 🔴 돈이 나가는 경로는 **확인 없이 실행되면 안 된다.** 화면이
                #    그대로 보내는 본문이므로 여기서 confirm 을 확인한다.
                if route in ("ads/bid", "ads/pause") and not (item["execute"].get("body") or {}).get("confirm"):
                    say(f"      실패 — {name}: {route} 인데 confirm 이 없습니다 — {item['id']}")
                    failed = True
                    break
            if failed:
                ok = False
                continue
            summary = payload["summary"]
            gap = [key for key in ("savings_low", "savings_high", "spend_room")
                   if key not in summary]
            if gap:
                say(f"      실패 — {name}: summary 에 빠진 칸 {gap}")
                ok = False
                continue
        if name == "estimate":
            if not payload["available"] and not payload.get("warning"):
                say(f"      실패 — {name}: 추정을 못 냈는데 사유가 없습니다(조용한 폴백)")
                ok = False
                continue
            bad = [point for point in payload["points"]
                   if not isinstance(point, dict) or "bid" not in point]
            if bad:
                say(f"      실패 — {name}: 곡선 점에 bid 가 없습니다 {bad[:2]}")
                ok = False
                continue
        items = payload.get("items")
        if isinstance(items, list) and name == "alerts":
            gap = [key for item in items for key in ("kind", "severity", "title", "detail", "at")
                   if key not in item]
            if gap:
                say(f"      실패 — {name}: 알림에 빠진 칸 {sorted(set(gap))}")
                ok = False
                continue
        rows = payload.get("rows")
        if rows is None and isinstance(groups, list):
            rows = [row for group in groups for row in (group.get("rows") or [])]
        if rows is None and isinstance(items, list):
            rows = items
        count = len(rows) if isinstance(rows, list) else "-"
        extra = ""
        if "live" in payload:
            extra = f" / live {payload.get('live')} 호출 {payload.get('calls')}"
        if verdict is not None:
            extra += f" / 결론 {verdict.get('where')}"
        say(f"      OK — {name}: {source.get('mode')} / {source.get('label')} / 줄 {count}{extra}")
        if source.get("warning"):
            say(f"           사유: {str(source['warning'])[:90]}")

    # 계약 §16.3·§16.4 — MCP 가 내는 도구 목록. 네트워크 없이 `tools/list` 를 직접 부른다.
    # 이름만 늘고 손잡이(HANDLERS)를 안 달면 모델이 부르는 순간에야 터진다.
    say("")
    say("[0/4] MCP 도구 목록 확인  (tools/list)")
    import mcp_server

    listed = mcp_server.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    names = {tool["name"] for tool in (listed or {}).get("tools", [])}
    새도구 = {"naver_search", "kin_question", "blog_doc_count", "search_trend", "office_memo"}
    빠진것 = sorted(새도구 - names)
    if 빠진것:
        say(f"      실패 — tools/list 에 없는 신규 도구 {빠진것}")
        ok = False
    손잡이없음 = sorted(names - set(mcp_server.HANDLERS))
    if 손잡이없음:
        say(f"      실패 — 목록에만 있고 부를 수 없는 도구 {손잡이없음}")
        ok = False
    설명없음 = sorted(tool["name"] for tool in (listed or {}).get("tools", [])
                      if not str(tool.get("description", "")).strip())
    if 설명없음:
        say(f"      실패 — 설명이 빈 도구 {설명없음}")
        ok = False
    if not 빠진것 and not 손잡이없음 and not 설명없음:
        say(f"      OK — 도구 {len(names)}개 / 신규 5개 전부 있음 / 손잡이 누락 없음")
    return ok


def check_dataset() -> bool:
    """동봉 데이터셋 계약. **네트워크 없이** 빈 임시 아카이브에 심어 본다.

    ① 저장소 `dataset/` 에 읽히는 발굴표가 있다 ② 빈 아카이브에 심으면 워크북 규칙이 그것을
    최신 표로 집는다 ③ 심은 파일의 시각이 이름의 날짜다(오늘로 보이면 발굴 주기가 잘못 센다)
    ④ 화면 각주가 「동봉 데이터셋」이라 말한다 ⑤ 옛 설정(판 2·7일)이 30일로 이관된다.
    """
    say("[0/3] 동봉 데이터셋 계약 확인  (dataset)")
    import json
    import tempfile
    from datetime import datetime

    import console_data
    import serve

    sources = console_data.dataset_workbooks()
    if not sources:
        say(f"      실패 — dataset: 읽히는 발굴표가 없습니다: {console_data.DATASET_DIR}")
        return False

    saved_out, saved_conf, saved_daily = console_data.OUT, serve.CONF, console_data.DAILY_FILE
    with tempfile.TemporaryDirectory(prefix="chiyu-dataset-") as tmp:
        target = Path(tmp)
        console_data.OUT = target
        console_data.DAILY_FILE = target / "키워드_일일갱신.json"
        serve.CONF = target / "대시보드설정.json"
        try:
            serve.CONF.write_text(json.dumps({"auto": {"enabled": True, "daily": ["kin3"],
                                                        "keywords_days": 7, "v": 2}}),
                                  encoding="utf-8")
            seeded = serve.seed_workbook(target)
            if seeded is None or console_data._latest_workbook() != seeded:
                say("      실패 — dataset: 빈 아카이브에 심은 표를 워크북 규칙이 집지 않습니다")
                return False
            stamp = datetime.fromtimestamp(seeded.stat().st_mtime).strftime("%Y-%m-%d")
            if stamp != seeded.stem.split("_", 1)[1]:
                say(f"      실패 — dataset: 심은 파일 시각 {stamp} 이 이름의 날짜와 다릅니다")
                return False
            if serve.seed_workbook(target) is not None:
                say("      실패 — dataset: 표가 이미 있는데 또 심습니다")
                return False
            _df, source = console_data._frame("all")
            if not str(source.get("label", "")).startswith("동봉 데이터셋") or not source.get("dataset_date"):
                say(f"      실패 — dataset: 각주가 동봉본을 말하지 않습니다: {source.get('label')}")
                return False
            auto = serve.auto_conf()
            if auto.get("keywords_days") != serve.DEFAULT_AUTO["keywords_days"] or auto.get("v") != serve.AUTO_VERSION:
                say(f"      실패 — dataset: 옛 설정(7일·판 2)이 이관되지 않았습니다: {auto}")
                return False
        finally:
            console_data.OUT, serve.CONF, console_data.DAILY_FILE = saved_out, saved_conf, saved_daily
            console_data._read_sheet.cache_clear()
    say(f"      OK — dataset: {sources[-1].name} ({sources[-1].stat().st_size:,} 바이트) → "
        f"빈 아카이브에 심김 · 각주 「{source['label']}」 · 발굴 주기 {auto['keywords_days']}일")
    return True


def check_kin_queue() -> bool:
    """지식iN 답변 대기열 계약(§15.3·§15.6). **네트워크를 쓰지 않는다.**

    ① 스텁 HTML 로 본문 파서 — 제목·본문·답변 수·채택·작성일, 그리고 **숨은 안내
       층의 「채택」 글자에 속지 않는가**(속으면 모든 질문이 채택됨으로 나온다)
    ② 순위 — 점수 순, 검색어 기회점수가 가중으로 실리는가, 답한 글이 빠지는가
    ③ done/draft 기록 — 파일에 남고 화면 읽기가 그것을 반영하는가
    ④ `is_collector` 거절 — 수집 주체가 아닌 컴퓨터의 자동 최신화가 **사유와 함께**
       거절되는가(조용히 아무 일도 안 일어나면 화면은 영영 낡은 값을 본다)
    ⑤ `--daily` 합치기 — 전날 파일의 행이 남고 행마다 `갱신일` 이 붙는가
    """
    say("[0/3] 지식iN 답변 대기열 계약 확인  (kin_queue · schedule · --daily 합치기)")
    import tempfile
    from datetime import datetime

    import collect_kin_queue
    import console_data
    import run as run_cli
    import serve
    from chiyu import kin3, kin_exa
    from chiyu import kin_queue as queue

    ok = True

    # ── ① 파서 ──────────────────────────────────────────────────────────
    stub = Path(__file__).resolve().parent / "test" / "kin_question.html"
    if not stub.is_file():
        say(f"      실패 — kin_queue: 파서 스텁이 없습니다: {stub}")
        return False
    html = stub.read_text(encoding="utf-8")
    parsed = queue.parse_question(html)
    if not parsed["title"] or len(parsed["body"]) < 50:
        say(f"      실패 — kin_queue: 스텁에서 제목·본문을 못 읽었습니다: {parsed['title']!r}")
        ok = False
    if parsed["answers"] != 2 or parsed["adopted"] is not True or not parsed["written_at"]:
        say(f"      실패 — kin_queue: 답변 수·채택·작성일이 계약과 다릅니다: "
            f"{parsed['answers']}·{parsed['adopted']}·{parsed['written_at']}")
        ok = False
    # 🔴 배지를 지우면 **False** 여야 한다. 페이지 아래 숨은 안내 층에도 같은
    #    「채택」 글자가 있어서, 전체에서 찾으면 모든 질문이 채택된 것이 된다.
    없앤 = html.replace('<strong class="title">채택</strong>', "", 1)
    if queue.parse_question(없앤)["adopted"] is not False:
        say("      실패 — kin_queue: 배지가 없는데 채택으로 읽습니다(숨은 안내 층에 속았습니다)")
        ok = False
    # 🔴 답변 칸이 통째로 없는 질문 = **답변 0건**이다(가장 값어치 있는 줄이다).
    #    여기를 「못 읽음」으로 두면 그 질문이 「답변 적음」 가점을 못 받고 밀린다.
    답변없음 = html.replace('class="answerArea', 'class="지운칸').replace('_answerCount', '지운수')
    빈답변 = queue.parse_question(답변없음)
    if 빈답변["answers"] != 0 or 빈답변["adopted"] is not False:
        say(f"      실패 — kin_queue: 답변 0건 질문을 {빈답변['answers']}·{빈답변['adopted']} 로 읽습니다")
        ok = False
    try:
        queue.parse_question("<html><body><div>구조가 바뀐 페이지</div></body></html>")
    except kin3.ParseChanged:
        pass
    else:
        say("      실패 — kin_queue: 구조를 못 읽었는데 ParseChanged 를 올리지 않습니다")
        ok = False

    # ── ② 순위 ──────────────────────────────────────────────────────────
    few_max = 3
    rows = [
        {"docId": "1", "url": "https://kin.naver.com/qna/detail.naver?docId=1",
         "title": "산재 불승인 재심사", "keyword": "산재 불승인", "answers": 1,
         "adopted": False, "age_hours": 5, "body": "가" * 300, "terms": [], "sources": ["hub"]},
        {"docId": "2", "url": "https://kin.naver.com/qna/detail.naver?docId=2",
         "title": "같은 조건인데 검색어 점수만 낮다", "keyword": "낮은 검색어", "answers": 1,
         "adopted": False, "age_hours": 5, "body": "가" * 300, "terms": [], "sources": ["hub"]},
        {"docId": "3", "url": "https://kin.naver.com/qna/detail.naver?docId=3",
         "title": "이미 답한 글", "keyword": "산재 불승인", "answers": 1,
         "adopted": False, "age_hours": 5, "body": "가" * 300, "terms": [], "sources": ["hub"]},
    ]
    history = {"3": {"first_seen": "2026-09-01T00:00:00", "done_at": "2026-09-12T09:00:00",
                     "done_by": "노무사"}}
    ranked = collect_kin_queue.rank(rows, {"산재 불승인": 1.0, "낮은 검색어": 0.0},
                                    history, few_max)
    순서 = [row["docId"] for row in ranked]
    if 순서[0] != "1" and 순서[0] != "3":
        say(f"      실패 — kin_queue: 검색어 가중이 순위에 실리지 않습니다 {순서}")
        ok = False
    낮은 = next(row for row in ranked if row["docId"] == "2")
    높은 = next(row for row in ranked if row["docId"] == "1")
    if not (높은["score"] > 낮은["score"]):
        say(f"      실패 — kin_queue: 검색어 점수가 같은 조건의 글을 가르지 못합니다 "
            f"{높은['score']} vs {낮은['score']}")
        ok = False
    if 낮은["parts"].get("keyword") != 0.0 or 높은["parts"]["keyword"] != kin_exa.WEIGHTS["keyword"]:
        say(f"      실패 — kin_queue: parts.keyword 가 계약과 다릅니다 {높은['parts']}")
        ok = False
    남길것 = [row for row in ranked if not row.get("done")]
    if any(row["docId"] == "3" for row in 남길것):
        say("      실패 — kin_queue: 답변 완료로 표시한 글이 대기열에 남아 있습니다")
        ok = False

    # ── ③ done/draft 기록 + 화면 읽기 ──────────────────────────────────
    saved_out = console_data.OUT
    with tempfile.TemporaryDirectory(prefix="chiyu-kinqueue-") as tmp:
        target = Path(tmp)
        console_data.OUT = target
        파일 = target / queue.QUEUE_FILE
        try:
            queue.save({
                "수집일": datetime.now().isoformat(timespec="seconds"),
                "기준파일": "키워드발굴_2026-09-01.xlsx",
                "후보검색어수": 2, "질문수": 2, "본문읽음": 2, "읽기실패": 0,
                "warning": None,
                "rows": [dict(row, sources=None) for row in 남길것],
                "history": dict(history),
            }, 파일)
            queue.mark_draft("1", str(target / "초안.md"), path=파일)
            queue.mark_done("2", "노무사", path=파일)
            뒤 = queue.load(파일) or {}
            기억 = 뒤.get("history") or {}
            if not (기억.get("1") or {}).get("draft_path"):
                say("      실패 — kin_queue: 초안 경로가 기록되지 않았습니다")
                ok = False
            if not (기억.get("2") or {}).get("done_at"):
                say("      실패 — kin_queue: 답변 완료가 기록되지 않았습니다")
                ok = False
            payload = console_data.kin_queue({"limit": "30"})
            남은 = [row["docId"] for row in payload["rows"]]
            if "2" in 남은:
                say(f"      실패 — kin_queue: 완료 처리한 글이 화면 읽기에 남아 있습니다 {남은}")
                ok = False
            if payload["summary"]["drafted"] != 1 or payload["summary"]["done_today"] != 1:
                say(f"      실패 — kin_queue: 요약이 계약과 다릅니다 {payload['summary']}")
                ok = False
            if not payload["today"]:
                say("      실패 — kin_queue: 오늘 만든 파일인데 today 가 거짓입니다")
                ok = False
            # 파일이 없을 때는 **사유**가 있어야 한다(조용한 빈 목록 금지).
            파일.unlink()
            빈것 = console_data.kin_queue({"limit": "30"})
            if 빈것["rows"] or not (빈것["source"].get("warning") or ""):
                say("      실패 — kin_queue: 대기열이 없는데 사유가 없습니다(조용한 폴백)")
                ok = False
        finally:
            console_data.OUT = saved_out

    # ── ④ 수집 주체가 아닌 컴퓨터의 거절 ───────────────────────────────
    saved_conf = serve.CONF
    with tempfile.TemporaryDirectory(prefix="chiyu-collector-") as tmp:
        serve.CONF = Path(tmp) / "대시보드설정.json"
        try:
            conf = serve.save_conf({"collector": "server", "server_host": "사무실서버",
                                    "drafts": 99})
            if conf["drafts"] != serve.DRAFTS_MAX:
                say(f"      실패 — schedule: 초안 개수 상한이 걸리지 않았습니다 {conf['drafts']}")
                ok = False
            if serve.is_collector(conf):
                say("      실패 — schedule: 남의 서버가 수집인데 이 컴퓨터가 수집 주체입니다")
                ok = False
            거절 = serve.auto_refresh(by="스모크", force=False)
            if 거절["started"] or "읽기만" not in str(거절.get("reason") or ""):
                say(f"      실패 — schedule: 수집 주체가 아닌데 거절 사유가 없습니다 {거절}")
                ok = False
            알림 = serve.freshness("kin_queue").get("collector") or {}
            if [key for key in ("mode", "server_host", "is_collector", "host") if key not in 알림]:
                say(f"      실패 — freshness: collector 칸이 계약과 다릅니다 {알림}")
                ok = False
            # 오타가 들어오면 기본값(local)으로 되돌린다 — 아무도 수집하지 않는 상태를 막는다.
            되돌림 = serve.save_conf({"collector": "서버", "drafts": -1})
            if 되돌림["collector"] != "local" or 되돌림["drafts"] != serve.DRAFTS_MIN:
                say(f"      실패 — schedule: 설정 값 검증이 없습니다 {되돌림}")
                ok = False
            if not serve.is_collector(되돌림):
                say("      실패 — schedule: local 인데 수집 주체가 아닙니다")
                ok = False
        finally:
            serve.CONF = saved_conf

    # ── ⑤ `--daily` 합치기 ─────────────────────────────────────────────
    어제 = {"수집일": "2026-09-12T06:10:00", "기준파일": "키워드발굴_2026-09-01.xlsx",
            "행": {"어제만 잰 검색어": {"총검색량": 100},
                   "오늘도 재는 검색어": {"총검색량": 200}}}
    오늘값 = {"오늘도 재는 검색어": {"총검색량": 250}, "오늘 처음 잰 검색어": {"총검색량": 30}}
    합본, 유지 = run_cli.merge_daily(어제, 오늘값, "키워드발굴_2026-09-01.xlsx", "2026-09-13")
    if set(합본) != {"어제만 잰 검색어", "오늘도 재는 검색어", "오늘 처음 잰 검색어"}:
        say(f"      실패 — --daily: 전날 행이 사라졌습니다 {sorted(합본)}")
        ok = False
    if 유지 != 1:
        say(f"      실패 — --daily: 그대로 둔 행 수가 다릅니다 {유지}")
        ok = False
    if 합본["어제만 잰 검색어"]["갱신일"] != "2026-09-12":
        say(f"      실패 — --daily: 전날 행의 갱신일이 없습니다 {합본['어제만 잰 검색어']}")
        ok = False
    if (합본["오늘도 재는 검색어"]["갱신일"] != "2026-09-13"
            or 합본["오늘도 재는 검색어"]["총검색량"] != 250):
        say(f"      실패 — --daily: 오늘 잰 값이 덮이지 않았습니다 {합본['오늘도 재는 검색어']}")
        ok = False
    다른표, _유지 = run_cli.merge_daily(어제, 오늘값, "키워드발굴_2026-10-01.xlsx", "2026-09-13")
    if set(다른표) != set(오늘값):
        say(f"      실패 — --daily: 기준 워크북이 다른데 옛 값을 끌고 왔습니다 {sorted(다른표)}")
        ok = False
    # 주간 추가분 상한이 매일 층 위에 얹히는가(계약 §15.1).
    if run_cli.WEEKLY_EXTRA != 2000 or run_cli.WEEKLY_WEEKDAY != 6:
        say(f"      실패 — --daily: 주간 추가분 값이 계약과 다릅니다 {run_cli.WEEKLY_EXTRA}")
        ok = False

    if ok:
        say(f"      OK — kin_queue: 파서(제목·본문 {len(parsed['body'])}자·답변 "
            f"{parsed['answers']}·채택 {parsed['adopted']}·{parsed['written_at']}) · "
            f"순위 {순서} · done/draft 기록 · 수집 주체 거절 · --daily 합치기(유지 {유지})")
    return ok


def check_signature() -> bool:
    """공식 규칙(timestamp.METHOD.path 를 HMAC-SHA256 후 base64)대로 나오는지 확인."""
    say("[1/3] 서명 알고리즘 검증")
    # 고정 입력에 대한 기대값 (openssl 로 교차 검증:
    #   printf '%s' "1546310000000.GET./keywordstool" \
    #     | openssl dgst -sha256 -hmac "secret" -binary | openssl base64 )
    expected = "8i/CdjtL+YjrSWqp4KkMFeSYRI6YcFYxUS5AHq0BWKA="
    actual = make_signature("1546310000000", "GET", "/keywordstool", "secret")
    ok = actual == expected
    say(f"      {'OK' if ok else '실패'} — 서명값 {actual}")
    if not ok:
        say(f"      기대값: {expected}")
    return ok


def check_related_keywords(client) -> bool:
    say(f"\n[2/3] 키워드도구 호출  (시드: '{TEST_KEYWORD}')")
    rows = client.related_keywords([TEST_KEYWORD])
    if not rows:
        say("      응답은 성공했지만 연관 키워드가 0건입니다. 시드를 바꿔 확인해보세요.")
        return False

    say(f"      OK — 연관 키워드 {len(rows):,}개 수신. 상위 5개:")
    header = f"      {'키워드':<22}{'PC':>8}{'모바일':>9}{'경쟁':>7}"
    say(header)
    for row in sorted(rows, key=lambda r: r["총검색량"], reverse=True)[:5]:
        say(
            f"      {row['키워드'][:20]:<22}{row['PC검색량']:>8,}"
            f"{row['모바일검색량']:>9,}{row['경쟁정도']:>7}"
        )
    return True


def check_estimate(client) -> bool:
    say(f"\n[3/3] 입찰가 추정 호출  (키워드: '{TEST_KEYWORD}')")
    keyword = "".join(TEST_KEYWORD.split())
    bids = client.average_position_bid([keyword], device="MOBILE", position=1)
    minimum = client.exposure_minimum_bid([keyword], device="MOBILE")

    if not bids and not minimum:
        say("      실패 — 입찰가 응답이 비어 있습니다.")
        say("      (검색광고 계정에 캠페인이 없거나 권한이 없을 수 있습니다.")
        say("       이 단계가 실패해도 CPC 없이 키워드 수집은 가능합니다: python run.py --cpc-top 0)")
        return False

    say(f"      OK — 평균1위 입찰가 {bids.get(keyword, '-')}원 / 최소노출 {minimum.get(keyword, '-')}원")
    return True


def main() -> int:
    setup_console()
    say("=" * 62)
    say("  네이버 검색광고 API 스모크 테스트")
    say("=" * 62)

    console_ok = check_console()
    say("")
    dataset_ok = check_dataset()
    console_ok = console_ok and dataset_ok
    say("")
    queue_ok = check_kin_queue()
    console_ok = console_ok and queue_ok
    say("")
    signature_ok = check_signature()

    try:
        settings = Settings.load()
        settings.require_credentials()
    except ConfigError as exc:
        say(f"\n[설정 오류]\n{exc}")
        say("콘솔 읽기 계약은 " + ("OK" if console_ok else "FAIL") + " 입니다(네트워크 없이 확인).")
        return 2 if console_ok else 1

    from chiyu.api import NaverAdsAPIError, NaverAdsClient

    client = NaverAdsClient(settings)
    say(f"\n대상 서버: {settings.base_url}  /  CUSTOMER_ID: {settings.customer_id}")

    try:
        keywords_ok = check_related_keywords(client)
    except NaverAdsAPIError as exc:
        say(f"      실패 — {exc}")
        if exc.status in (401, 403):
            say("      → 액세스라이선스/비밀키/CUSTOMER_ID 를 다시 확인하세요.")
            say("      → 서버 시간과 PC 시계가 5분 이상 차이나도 401 이 납니다.")
        return 1

    estimate_ok = check_estimate(client)

    say("\n" + "=" * 62)
    say(f"콘솔계약 {'OK' if console_ok else 'FAIL'} / "
        f"서명 {'OK' if signature_ok else 'FAIL'} / "
        f"키워드도구 {'OK' if keywords_ok else 'FAIL'} / "
        f"입찰가추정 {'OK' if estimate_ok else 'FAIL'}")
    if keywords_ok:
        say("\n키워드 수집 준비 완료입니다. 이제 'python run.py' 를 실행하세요.")
    return 0 if (console_ok and signature_ok and keywords_ok) else 1


if __name__ == "__main__":
    raise SystemExit(main())
