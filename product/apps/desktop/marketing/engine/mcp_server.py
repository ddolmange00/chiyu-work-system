"""치유 마케팅 MCP 서버 — AI 가 사무소 키워드·성과 자료를 근거로 답하게 한다.

## 왜 MCP 인가

지금까지 AI 는 이 폴더의 엑셀을 "파일로" 읽어야 했다. 그러면 매번 시트 구조를
다시 파악하고, 숫자를 잘못 읽고, 등급의 뜻을 지어낸다. MCP 로 내면 **엔진이 이미
계산한 값**을 도구 호출로 받아 간다. 계산은 한 곳(`console_data`)에만 있다.

## 무엇을 내지 않는가

- 광고를 등록·수정·중지하는 도구는 **없다**. 돈이 나가는 경로를 모델에게 주지 않는다
  (`chiyu/adpush.py` 머리말 참고). 계획·조회까지가 이 서버의 전부다.
- 사건·고객 자료는 이 서버가 볼 수 없다. 읽는 것은 마케팅 산출물 폴더뿐이다.
- 네이버 API 키는 도구 입출력에 나타나지 않는다.

## 왜 SDK 를 쓰지 않았나

MCP 는 stdio 위의 JSON-RPC 2.0 이고, 서버가 구현할 것은 initialize·tools/list·
tools/call 세 가지다. 내장 파이썬 런타임에 의존성을 하나 더 얹는 것보다 표준
라이브러리로 끝내는 편이 설치본과 배포에 낫다.

규격: modelcontextprotocol.io/specification/2025-06-18 (lifecycle · server/tools)
"""

from __future__ import annotations

import json
import sys
from typing import Any, Callable

sys.path.insert(0, str(__import__("pathlib").Path(__file__).resolve().parent))

import console_data  # noqa: E402

PROTOCOL_VERSION = "2025-06-18"
SERVER_INFO = {"name": "chiyu-marketing", "title": "치유 마케팅 자료", "version": "1.0.0"}

INSTRUCTIONS = (
    "노동법률사무소 치유의 키워드 발굴·광고 성과 자료를 읽는 도구입니다. "
    "숫자를 말할 때는 반드시 이 도구로 받은 값을 쓰고, 없으면 없다고 답하십시오. "
    "검색량 9 나 18 은 '월 9회'가 아니라 네이버가 값을 가렸다는 뜻이고, "
    "'참고' 등급은 가치가 낮다는 뜻이 아니라 실측 근거가 없다는 뜻입니다. "
    "모든 응답에 자료를 언제 수집했는지가 함께 오니 오래된 자료면 그렇다고 말하십시오."
)


def _text(payload: Any) -> dict[str, Any]:
    return {"content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False, indent=2, default=str)}]}


def _error(message: str) -> dict[str, Any]:
    return {"content": [{"type": "text", "text": message}], "isError": True}


# ── 도구 ──────────────────────────────────────────────────────────────────
# console_data 가 화면에 주는 것과 **같은 값**을 낸다. 여기서 다시 계산하지 않는다.


def keyword_search(args: dict[str, Any]) -> dict[str, Any]:
    params = {
        "view": str(args.get("view", "all")),
        "q": str(args.get("q", "")),
        "grade": str(args.get("grade", "")),
        "competition": str(args.get("competition", "")),
        "sort": str(args.get("sort", "score")),
        "limit": str(min(50, max(1, int(args.get("limit", 20))))),
        "page": str(max(1, int(args.get("page", 1)))),
    }
    return _text(console_data.keyword_payload(params))


def keyword_summary(_args: dict[str, Any]) -> dict[str, Any]:
    return _text(console_data.summary_payload())


def performance_summary(_args: dict[str, Any]) -> dict[str, Any]:
    return _text(console_data.performance_payload())


def knowledge_notes(_args: dict[str, Any]) -> dict[str, Any]:
    return _text(console_data.knowledge_payload())


def output_files(_args: dict[str, Any]) -> dict[str, Any]:
    return _text(console_data.archive_payload())


def scoring_method(_args: dict[str, Any]) -> dict[str, Any]:
    return _text(console_data.algorithm_payload())


def today_decisions(_args: dict[str, Any]) -> dict[str, Any]:
    return _text(console_data.today_payload())


def channel_plan(args: dict[str, Any]) -> dict[str, Any]:
    return _text(console_data.channel_payload(min(50, max(1, int(args.get("limit", 20))))))


def content_queue(args: dict[str, Any]) -> dict[str, Any]:
    return _text(console_data.content_payload(min(50, max(1, int(args.get("limit", 20))))))


def ad_copy_draft(args: dict[str, Any]) -> dict[str, Any]:
    items = args.get("keywords")
    if not isinstance(items, list) or not items:
        return _error("keywords 에 대상 검색어를 하나 이상 넣어 주세요.")
    rows = [{"키워드": str(item)} if not isinstance(item, dict) else item for item in items]
    return _text(console_data.ad_copy_payload(rows))



def office_metrics(_args: dict[str, Any]) -> dict[str, Any]:
    """앱이 금고에서 만든 비식별 집계. 에이전트가 사무소 숫자를 지어내지 않게 한다."""
    from chiyu.paths import output_dir
    path = output_dir() / "사무소_지표.json"
    if not path.exists():
        return _error("사무소 지표 파일이 아직 없습니다. 앱에서 AI 에이전트를 한 번 열면 만들어집니다.")
    return _text(json.loads(path.read_text(encoding="utf-8")))


def keyword_stats(_args: dict[str, Any]) -> dict[str, Any]:
    return _text(console_data.stats_payload())


def keyword_detail(args: dict[str, Any]) -> dict[str, Any]:
    query = str(args.get("q", "")).strip()
    if not query:
        return _error("q 에 볼 검색어를 하나 넣어 주세요.")
    return _text(console_data.keyword_detail({"q": query}))


def kin_opportunities(args: dict[str, Any]) -> dict[str, Any]:
    return _text(console_data.kin_opportunities(
        {"limit": str(min(50, max(1, int(args.get("limit", 20)))))}))


def kin_queue(args: dict[str, Any]) -> dict[str, Any]:
    """오늘 답할 지식iN 질문(계약 §15.3). 새벽에 본문까지 읽어 둔 파일을 읽는다."""
    return _text(console_data.kin_queue(
        {"limit": str(min(50, max(1, int(args.get("limit", 30)))))}))


def ad_registry(_args: dict[str, Any]) -> dict[str, Any]:
    return _text(console_data.ad_registry())


def recommendations(args: dict[str, Any]) -> dict[str, Any]:
    return _text(console_data.recommendations(
        {"limit": str(min(50, max(1, int(args.get("limit", 8)))))}))


def alerts(_args: dict[str, Any]) -> dict[str, Any]:
    return _text(console_data.alerts())


def keyword_filters(args: dict[str, Any]) -> dict[str, Any]:
    """필터 A~H 로 나눈 키워드와 점수. 읽기만 한다."""
    keys = ("filter", "top", "minScore", "grade")
    return _text(console_data.keyword_filters(
        {k: str(args[k]) for k in keys if args.get(k) is not None}))


def budget_plan(args: dict[str, Any]) -> dict[str, Any]:
    """한도 안에서 켤 키워드 목록. 계산만 한다 — 등록은 사무소가 화면에서 누른다."""
    keys = ("limit", "daily", "days", "minClicks", "targetCustomers", "scenario",
            "rowCap", "costlyOver", "maxPerGroup")
    return _text(console_data.budget_plan(
        {k: str(args[k]) for k in keys if args.get(k) is not None}))


def actions(_args: dict[str, Any]) -> dict[str, Any]:
    """오늘 무엇을 실행할까(계약 §13.1). 읽기만 한다 — 여기서 광고를 바꾸지 않는다."""
    return _text(console_data.actions())


# ── 네이버 공개 자료 읽기(계약 §16.3) ───────────────────────────────────────
# 작업실 AI 에게는 웹 브라우저가 없다. 대신 이미 쓰고 있는 API HUB 클라이언트를
# 그대로 빌려 **읽기만** 내준다. 키가 없으면 예외로 죽지 않고 한국어 사유를 돌려준다.


def _hub_client():
    """API HUB 클라이언트. 인증값이 없으면 `(None, 사유)` 를 돌려준다."""
    from chiyu.naverhub import HubError, NaverHubClient

    try:
        return NaverHubClient.from_env(), ""
    except HubError as exc:
        return None, f"네이버 API HUB 인증값이 없어 조회하지 못했습니다 — {exc}"
    except Exception as exc:  # noqa: BLE001 — 사유를 그대로 올린다
        return None, f"네이버 API HUB 를 준비하지 못했습니다 — {type(exc).__name__}: {exc}"


def naver_search(args: dict[str, Any]) -> dict[str, Any]:
    from chiyu.naverhub import SEARCH_PATHS

    kind = str(args.get("kind", "blog")).strip() or "blog"
    if kind not in SEARCH_PATHS:
        return _error(f"지원하지 않는 검색 종류입니다: {kind} (쓸 수 있는 것: {', '.join(sorted(SEARCH_PATHS))})")
    query = str(args.get("query", "")).strip()
    if not query:
        return _error("query 에 찾을 말을 넣어 주세요.")
    display = min(30, max(1, int(args.get("display", 10))))
    sort = str(args.get("sort", "sim")).strip() or "sim"
    client, reason = _hub_client()
    if client is None:
        return _error(reason)
    try:
        data = client.search(kind, query, display=display, sort=sort)
    except Exception as exc:  # noqa: BLE001
        return _error(f"네이버 검색을 부르지 못했습니다 — {type(exc).__name__}: {exc}")
    return _text({"kind": kind, "query": query, "sort": sort,
                  "total": data.get("total"), "items": data.get("items") or []})


def kin_question(args: dict[str, Any]) -> dict[str, Any]:
    from chiyu import kin3, kin_queue

    url = str(args.get("url", "")).strip()
    if not url:
        return _error("url 에 지식iN 질문 주소를 넣어 주세요.")
    try:
        parsed = kin_queue.fetch_question(url)
    except kin3.ParseChanged as exc:
        return _error(f"질문 페이지 구조가 바뀌어 읽지 못했습니다 — {exc}")
    except Exception as exc:  # noqa: BLE001
        return _error(f"질문을 읽지 못했습니다 — {type(exc).__name__}: {exc}")
    return _text({"url": url, **parsed})


def blog_doc_count(args: dict[str, Any]) -> dict[str, Any]:
    keywords = args.get("keywords")
    if not isinstance(keywords, list) or not keywords:
        return _error("keywords 에 셀 검색어를 하나 이상 넣어 주세요.")
    queries = [str(item).strip() for item in keywords[:20] if str(item).strip()]
    if not queries:
        return _error("keywords 가 전부 빈 문자열입니다.")
    kind = str(args.get("kind", "blog")).strip() or "blog"
    client, reason = _hub_client()
    if client is None:
        return _error(reason)
    try:
        counts = client.doc_counts(queries, kind=kind)
    except Exception as exc:  # noqa: BLE001
        return _error(f"문서 수를 세지 못했습니다 — {type(exc).__name__}: {exc}")
    return _text({
        "kind": kind,
        "counts": counts,
        "주의": ("total 은 토큰 매칭 결과라 「이 검색어를 노린 글 수」가 아닙니다. "
                 "절대값으로 읽지 말고 검색어끼리의 상대 순위로만 쓰십시오. "
                 "null 은 0건이 아니라 조회 실패입니다."),
    })


def search_trend(args: dict[str, Any]) -> dict[str, Any]:
    from datetime import datetime

    keywords = args.get("keywords")
    if not isinstance(keywords, list) or not keywords:
        return _error("keywords 에 볼 검색어를 하나 이상 넣어 주세요(최대 5개).")
    groups = [{"groupName": str(item).strip(), "keywords": [str(item).strip()]}
              for item in keywords[:5] if str(item).strip()]
    if not groups:
        return _error("keywords 가 전부 빈 문자열입니다.")
    months = min(12, max(1, int(args.get("months", 12))))
    client, reason = _hub_client()
    if client is None:
        return _error(reason)
    end = datetime.now()
    # 달의 첫날로 맞춰야 데이터랩이 달을 온전히 준다(console_data 의 계절 조회와 같은 방식).
    year = end.year - (1 if end.month <= months - 1 else 0)
    month = end.month - (months - 1)
    while month <= 0:
        month += 12
    start = datetime(year, month, 1)
    try:
        data = client.search_trend(groups, start.strftime("%Y-%m-%d"),
                                   end.strftime("%Y-%m-%d"), time_unit="month")
    except Exception as exc:  # noqa: BLE001
        return _error(f"데이터랩을 부르지 못했습니다 — {type(exc).__name__}: {exc}")
    return _text({
        "start_date": data.get("startDate"), "end_date": data.get("endDate"),
        "time_unit": data.get("timeUnit"), "results": data.get("results") or [],
        "주의": ("ratio 는 절대 검색량이 아니라 조회 기간 안 최대값을 100 으로 둔 상대 지수입니다. "
                 "검색광고 API 의 절대 검색량과 같은 표에 섞지 마십시오."),
    })


def office_memo(_args: dict[str, Any]) -> dict[str, Any]:
    """사무소가 작업 폴더에 직접 적어 둔 메모. 앱이 덮어쓰지 않는 유일한 파일이다."""
    from chiyu.paths import output_dir
    path = output_dir() / "사무소_메모.md"
    if not path.exists():
        return _error("사무소 메모 파일이 아직 없습니다. 작업 폴더의 「사무소_메모.md」에 적으면 여기서 읽습니다.")
    return _text({"path": str(path), "text": path.read_text(encoding="utf-8")})


TOOLS: list[dict[str, Any]] = [
    {
        "name": "office_metrics",
        "title": "사무소 영업·경영 지표",
        "description": (
            "사무소 금고에서 만든 비식별 집계를 받습니다(이름·연락처·사건명 없음). 경로·검색어별 문의와 착수와 비용, "
            "코호트, 응답 속도, 놓친 이유, 약정 대 수납, 미수 경과, 공개 판례의 질병별 인정률(집계)이 들어 있습니다. "
            "비율은 표본 수 n 과 구간 low~high 를 함께 읽고, 개별 사건의 승인 가능성으로 말하지 마십시오."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "keyword_stats",
        "title": "키워드 통계",
        "description": (
            "수집한 검색어의 검색량 분포·질병군별 수요·회귀 결과를 받습니다. 검색량이 가려진 검색어는 0 이 아니라 모름이고, "
            "예상CPC 는 네이버 추정값이라 실제 입찰가와 자릿수가 다를 수 있습니다."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "keyword_search",
        "title": "키워드 찾기",
        "description": (
            "발굴한 산재 키워드를 조건으로 찾습니다. 검색량·경쟁정도·예상CPC·검색의도·"
            "기회점수·추천등급·콘텐츠제안이 함께 옵니다. 어떤 글을 쓸지, 어떤 검색어를 "
            "노릴지 정할 때 먼저 부르십시오."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "q": {"type": "string", "description": "검색어에 포함된 말. 질병·직종·표현으로 거릅니다"},
                "view": {"type": "string", "enum": ["all", "disease", "symptom"],
                          "description": "all=전체, disease=질병 롱테일(주력), symptom=증상 유입어"},
                "grade": {"type": "string", "description": "추천등급으로 거르기: S A B C 대형 참고"},
                "competition": {"type": "string", "description": "경쟁정도로 거르기: 낮음 중간 높음"},
                "sort": {"type": "string", "description": "정렬 기준. 기본은 기회점수(score)"},
                "limit": {"type": "integer", "description": "가져올 줄 수. 기본 20, 최대 50"},
                "page": {"type": "integer", "description": "쪽 번호. 기본 1"},
            },
        },
    },
    {
        "name": "keyword_summary",
        "title": "키워드 전체 요약",
        "description": "이번 수집이 몇 건이고 등급이 어떻게 나뉘는지, 검색량이 가려진 것이 몇 건인지 봅니다.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "performance_summary",
        "title": "광고 성과",
        "description": "파워링크 실제 집행 성과(노출·클릭·비용)를 봅니다. 광고계정 키가 없으면 미확인으로 옵니다.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "knowledge_notes",
        "title": "고객 표현·지식iN 자료",
        "description": "고객이 실제로 쓰는 말과 지식iN 에서 모은 질문을 봅니다. 글의 어투와 제목을 잡을 때 씁니다.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "output_files",
        "title": "산출물 목록",
        "description": "이 폴더에 쌓인 엑셀·리포트가 무엇이고 언제 만들어졌는지 봅니다.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "scoring_method",
        "title": "점수·등급의 뜻",
        "description": (
            "기회점수와 추천등급이 어떻게 계산되는지 설명을 가져옵니다. "
            "숫자의 뜻을 추측하지 말고 이 도구로 확인하십시오."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "today_decisions",
        "title": "오늘 결정할 것",
        "description": (
            "노무사가 오늘 정해야 할 것을 최대 3장으로 받습니다. 화면의 「오늘」 탭과 같은 값입니다. "
            "「왜 이걸 권하나」를 물으면 이 도구로 카드와 근거를 먼저 확인하십시오."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "channel_plan",
        "title": "채널 배정",
        "description": (
            "검색어마다 광고로 살지, 글로 먹을지, 건너뛸지 배정한 결과입니다. 판정 사유와 "
            "진입가 상한이 함께 옵니다. 광고비를 쓸지 말지 물을 때 부르십시오."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "description": "채널별로 가져올 줄 수. 기본 20"}},
        },
    },
    {
        "name": "content_queue",
        "title": "글로 먹을 검색어",
        "description": (
            "광고비를 쓰지 않고 글로 상단을 노릴 검색어입니다. 블로그·지식iN 소재를 고를 때 "
            "부르십시오."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "description": "가져올 줄 수. 기본 20"}},
        },
    },
    {
        "name": "keyword_detail",
        "title": "검색어 한 장 상세",
        "description": (
            "검색어 하나의 근거를 한 번에 받습니다 — 검색의도, 기회점수를 이루는 항과 그 기여도, "
            "전략 축, 고객군, 채널 배정, 괴리도·사분면, 계절, 지식iN, 광고 등록 상태와 실제 성과, "
            "진입가·하루진입가·막차가. 「왜 이 검색어인가」를 물으면 이 도구를 먼저 부르십시오. "
            "🔴 저장물에 없는 값은 네이버에 실시간으로 한 번 묻고, 사무소가 정한 하루 조회 상한을 씁니다."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {"q": {"type": "string", "description": "볼 검색어 하나"}},
            "required": ["q"],
        },
    },
    {
        "name": "kin_opportunities",
        "title": "지식iN 답변 기회",
        "description": (
            "답변을 달면 읽힐 가능성이 큰 지식iN 글을 점수순으로 받습니다. 점수는 답변 적음·48시간 이내·"
            "미채택·본문 길이·산재 도메인어의 가중합이고 항별 값이 함께 옵니다. 답변 수가 null 이면 "
            "'없다'가 아니라 '본문에서 읽지 못했다'입니다. Exa 키가 없으면 저장된 3부류만으로 옵니다. "
            "search_api 에는 검색어별 «지식iN 검색 결과 수(total)»와 상위 글이 공식 검색 API(API HUB) "
            "수집일과 함께 오고(키가 없으면 키없음·사유만 — 숫자를 지어내지 않습니다), total_auto 에는 "
            "통합검색 첫 페이지 자동 수집의 오늘 상태(받은 수·막힘 여부·사유)가 옵니다."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "description": "가져올 줄 수. 기본 20, 최대 50"}},
        },
    },
    {
        "name": "kin_queue",
        "title": "오늘 답할 지식iN 질문 — 답변 대기열",
        "description": (
            "새벽에 모아 둔 「오늘 답할 질문」을 점수순으로 받습니다. 질문 본문(body)과 답변 수·채택 여부·"
            "작성일·경과 시간이 함께 오고, 점수는 지식iN 기회 점수(답변 적음·48시간·미채택·본문 길이·"
            "도메인어)에 그 글이 걸린 검색어의 기회점수를 더한 것입니다. 답변 수나 채택이 null 이면 "
            "'없다'가 아니라 '읽지 못했다'입니다. 초안이 이미 있으면 draft 에 경로가 있고, 「답변 완료」로 "
            "표시한 질문은 목록에서 빠집니다. 🔴 읽기만 합니다 — 여기서 답변을 올리지 않습니다."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "description": "가져올 줄 수. 기본 30, 최대 50"}},
        },
    },
    {
        "name": "ad_registry",
        "title": "등록한 광고 키워드 원장",
        "description": (
            "지금 계정에 올라가 있는 검색어와 입찰가·광고그룹·등록 시각·켜짐/일시중지, 그리고 그 검색어의 "
            "노출·클릭·비용을 함께 받습니다. 성과가 실측이 아니면 비용 열은 비어 있습니다. 읽기만 하고 "
            "등록·중지는 하지 않습니다."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "recommendations",
        "title": "목적별 추천 — 오늘 어디에 손을 대나",
        "description": (
            "네 갈래로 줄을 세워 받습니다 — 검색광고에 넣을 검색어(진입가가 상한 안), "
            "블로그로 상위 노출 노릴 검색어(괴리도·블로그 문서 수 포함), 지식iN 에 답할 질문, "
            "블로그 태그·주제(같은 묶음에 걸린 검색어 수와 검색량 합). 각 줄에는 숫자를 담은 "
            "한 문장짜리 근거가 붙습니다. 🔴 새 점수를 매기지 않습니다 — 채널 배정과 지식iN "
            "기회 점수를 그대로 목적별로 나눈 것입니다."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "description": "갈래마다 가져올 줄 수. 기본 8, 최대 50"}},
        },
    },
    {
        "name": "alerts",
        "title": "무엇이 바뀌었나 — 알림",
        "description": (
            "진입가가 ±30% 이상 움직인 등록·상위등급 검색어, 48시간 이내 지식iN 새 글, "
            "답변 적은 글 수, 등록 입찰가의 상한 초과, 그리고 비교할 이전 수집이 없을 때의 "
            "수집 안내를 받습니다. 가격 변동은 최신 워크북과 그 이전 워크북을 비교한 값이고 "
            "어느 파일과 비교했는지 함께 옵니다."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "keyword_filters",
        "title": "필터로 뽑기 — 목적별 키워드 A~H 와 점수",
        "description": (
            "이미 모아 둔 키워드를 **목적이 다른 필터 여덟 개**로 나눠 받습니다. "
            "A 확실한 말(의뢰·불승인 — 치면 맡긴다) · B 숨은 말(검색량 미공개, 최저가 그물) · "
            "C 글 빈자리(검색은 되는데 블로그가 적다) · D 큰 말(클릭을 모은다) · E 광고 빈자리 · "
            "F 누르는 말(실측 클릭률) · G 직종×질병 · H 우리 동네(구로·금천·영등포·관악·동작). "
            "필터마다 담는 조건·점수식·근거가 함께 오고, 줄마다 0~100점과 S/A/B/C 등급, "
            "그 말이 걸린 다른 필터(`also`)가 붙습니다. `overlap` 은 여러 필터에 걸린 말입니다. "
            "🔴 점수는 **필터 안의 순위**입니다 — 필터끼리 점수를 견주지 마십시오. "
            "🔴 가중치는 측정값이 아니라 설계 선택이고, 사무소가 바꾸면 `키워드_선별기준.json` 에 "
            "저장됩니다. 🔴 네이버를 부르지 않습니다 — 워크북·블로그 문서수·예상 성과 창고만 읽습니다."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "filter": {"type": "string", "description": "A~H 중 하나. 주면 그 필터의 줄 전부, 안 주면 필터마다 상위 top 개"},
                "top": {"type": "integer", "description": "몇 개까지. 0 이면 전부. filter 를 안 주면 기본 10"},
                "minScore": {"type": "number", "description": "이 점수(0~100) 이상만"},
                "grade": {"type": "string", "description": "등급 — S·A·B·C, 쉼표로 여럿"},
            },
        },
    },
    {
        "name": "budget_plan",
        "title": "한도로 고르기 — 이 돈 안에서 무엇을 켜나",
        "description": (
            "한도(원)와 기간(일)을 주면 그 안에서 **클릭이 나는 검색어만** 골라 지갑 넷"
            "(값비싼 구간·불승인/재심사·직종·질병)으로 나눠 받습니다. 줄마다 클릭당 비용"
            "(그 검색어에서 클릭이 가장 싸게 나오는 입찰가) · 예상 클릭 · 예상 금액 · 예상 노출이 "
            "붙고, 지갑마다 «한도에 걸려 뺀 줄»이 사유와 함께 옵니다. "
            "🔴 노출은 **네이버가 준 추정**입니다 — `collect_estimate.py` 가 검색어별로 입찰가 "
            "10단 × 기기 2종을 미리 받아 둔 창고(`예상노출_입찰사다리.json`)에서 고릅니다. "
            "이 도구는 네이버를 부르지 않습니다. 창고가 비어 있으면 groups 가 비고 그 사유가 "
            "notes 에 옵니다 — 그때는 「입찰가별 예상 성과」 수집을 먼저 안내하십시오. "
            "🔴 검색량 × 클릭률로 세지 않습니다. 그 식은 확장검색을 못 세어 실측보다 37배 낮았고, "
            "그 값으로 자르면 2주 클릭 0.05회짜리가 목록을 채웠습니다. "
            "🔴 **검색어 개수를 늘리지 않습니다** — 같은 말이라도 입찰가를 한 칸 올리면 클릭이 "
            "몇 배로 붙습니다(실측: 「산재보험」 1,000원 2주 3.7클릭 → 2,000원 22.9클릭). 그래서 "
            "검색어당 minClicks(기본 10회/2주)를 먼저 넘기고, 남은 한도는 «1,000원당 클릭이 가장 "
            "많이 붙는 쪽»에 — 새 검색어를 켜든 입찰가를 올리든 같은 자로 재서 — 붙입니다. "
            "⚠️ 이 규칙은 총 클릭을 최대로 만들지 않습니다. 사다리 아래를 여러 개 사는 쪽이 총 "
            "클릭은 크지만, 2주 3.7클릭짜리로는 그 말이 문의를 만드는지 판정할 수 없습니다. "
            "🔴 「입찰 상한을 X 로 하면 몇 개가 켜지나」를 묻는 what-if 와 다릅니다. "
            "🔴 **클릭 → 문의 → 손님(착수)** 까지 함께 옵니다(`funnel`·`totals.funnel`). 두 전환 모두 "
            "**이 사무소가 잰 값이 아니라 업계 평균**입니다(미국 구글애즈 법률 업종 · 한국 일반 "
            "랜딩페이지). 칸마다 `basis`(업계평균·사무소실측·사무소입력)와 `source`(출처 문장)가 "
            "붙어 있으니 **손님 수를 말할 때 반드시 그 출처를 함께 말하십시오** — 사무소 실측인 것처럼 "
            "전하면 안 됩니다. `totals.scale` 에 보수·기준·낙관 세 줄이 늘 함께 오고, 보수와 낙관은 "
            "몇 배 차이가 납니다. 사무소 실측은 표본 30건부터 업계 평균을 대신합니다. "
            "🔴 한도·기간·검색어당 최소 클릭·목표 손님 수·전환율은 `키워드_선별기준.json` 에 "
            "저장돼 있고, 인자를 안 주면 그 기준으로 셉니다 — 키워드만 새로 수집해도 같은 자로 "
            "다시 줄이 섭니다. "
            "🔴 계산만 합니다. 등록은 사무소가 화면에서 누릅니다."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "limit": {"type": "integer", "description": "기간 전체 한도(원). 주면 daily 대신 이것을 씁니다"},
                "targetCustomers": {"type": "number", "description": "원하는 손님(착수) 수. 채우면 거기서 멈추고, 한도로 못 채우면 얼마가 더 드는지 냅니다"},
                "scenario": {"type": "string", "description": "전환을 어느 눈으로 볼까 — 보수·기준·낙관. 기본 기준"},
                "daily": {"type": "integer", "description": "하루 예산(원). limit 이 없을 때만 씁니다. 기본 2,000"},
                "days": {"type": "integer", "description": "기간(일). 기본 14"},
                "minClicks": {"type": "number", "description": "검색어당 최소 클릭(2주 기준). 기본 10 — 기간에 맞춰 환산합니다. 내리면 검색어가 늘고 검색어당 클릭이 줄어듭니다"},
                "rowCap": {"type": "number", "description": "한 줄이 한도에서 차지할 수 있는 최대 비율. 기본 1.0(제한 없음)"},
                "costlyOver": {"type": "integer", "description": "이 입찰가를 넘으면 「값비싼 구간」 지갑으로. 기본은 사실상 꺼져 있습니다(100,000원)"},
                "maxPerGroup": {"type": "integer", "description": "지갑당 등록 상한. 기본 20"},
            },
        },
    },
    {
        "name": "actions",
        "title": "실행 제안 — 오늘 무엇을 바꾸나",
        "description": (
            "실측 광고 성과를 읽어 만든 실행 제안을 받습니다. 항목마다 결론 한 줄(title), 숫자를 담은 "
            "근거(why), 효과 추정 범위(effect), 그리고 화면이 확인창 뒤에 보낼 요청(execute)이 붙습니다. "
            "종류는 입찰가 내리기·올리기, 광고 내리기, 등록, 예산, 매체 이동, 글감 일곱 가지입니다. "
            "🔴 성과가 실측이 아니면 demo:true 와 사유만 오고 제안은 비어 있습니다 — 그때는 제안을 "
            "지어내지 말고 성과 수집을 먼저 안내하십시오. 효과 범위는 가정이 섞인 추정이라 low~high 를 "
            "함께 읽어야 하고, 이 도구는 읽기만 하며 광고를 바꾸지 않습니다."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
    # 계약 §16.3 — 작업실 AI 가 네이버 공개 자료를 확인하는 읽기 도구 다섯.
    {
        "name": "naver_search",
        "title": "네이버 검색 — 블로그·지식iN·카페·뉴스·지역",
        "description": (
            "네이버 공개 검색 결과를 받습니다. 어떤 글이 이미 상단에 있는지, 사람들이 이 말을 어떻게 쓰는지 "
            "확인할 때 쓰십시오. 🔴 읽기만 합니다 — 글을 올리거나 고치지 않습니다. total 은 토큰 매칭 결과라 "
            "「이 검색어를 노린 글 수」가 아니므로 절대값으로 해석하지 마십시오. 인증값이 없으면 사유가 옵니다."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "kind": {"type": "string", "enum": ["blog", "kin", "cafearticle", "news", "local"],
                          "description": "검색 종류. blog=블로그, kin=지식iN, cafearticle=카페글, news=뉴스, local=지역"},
                "query": {"type": "string", "description": "찾을 말"},
                "display": {"type": "integer", "description": "가져올 줄 수. 기본 10, 최대 30"},
                "sort": {"type": "string", "description": "정렬. sim=정확도(기본), date=날짜"},
            },
            "required": ["query"],
        },
    },
    {
        "name": "kin_question",
        "title": "지식iN 질문 한 건 읽기",
        "description": (
            "지식iN 질문 주소 하나를 열어 제목·본문·답변 수·채택 여부·작성일을 받습니다. `kin_queue` 나 "
            "`kin_opportunities` 에 본문이 없을 때만 쓰십시오(한 건에 1.2초 간격을 지킵니다). 답변 수나 채택이 "
            "null 이면 「없다」가 아니라 「읽지 못했다」입니다. 🔴 읽기만 합니다 — 답변을 올리지 않습니다."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {"url": {"type": "string", "description": "지식iN 질문 주소"}},
            "required": ["url"],
        },
    },
    {
        "name": "blog_doc_count",
        "title": "검색어별 문서 수",
        "description": (
            "검색어마다 네이버에 쌓인 문서 수를 셉니다(기본 블로그). 글로 상단을 노릴 만한지 가늠할 때 쓰십시오. "
            "🔴 값은 토큰 매칭 결과라 절대값이 아니라 **검색어끼리의 상대 순위**로만 읽어야 하고, null 은 0건이 "
            "아니라 조회 실패입니다. 한 번에 20개까지."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "keywords": {"type": "array", "items": {"type": "string"},
                              "description": "셀 검색어 목록. 최대 20개"},
                "kind": {"type": "string", "enum": ["blog", "kin", "cafearticle", "news"],
                          "description": "무엇의 문서 수인지. 기본 blog"},
            },
            "required": ["keywords"],
        },
    },
    {
        "name": "search_trend",
        "title": "검색어 추이 — 데이터랩",
        "description": (
            "검색어의 월별 추이를 받습니다(최대 5개, 최대 12개월). 계절을 보거나 검색어끼리 흐름을 견줄 때 "
            "쓰십시오. 🔴 ratio 는 절대 검색량이 아니라 조회 기간 안 최대값을 100 으로 둔 **상대 지수**라 "
            "검색광고의 절대 검색량과 같은 표에 섞으면 안 됩니다. 인증값이 없으면 사유가 옵니다."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "keywords": {"type": "array", "items": {"type": "string"},
                              "description": "볼 검색어 목록. 최대 5개"},
                "months": {"type": "integer", "description": "몇 달치를 볼지. 기본 12, 최대 12"},
            },
            "required": ["keywords"],
        },
    },
    {
        "name": "office_memo",
        "title": "사무소 메모",
        "description": (
            "사무소가 작업 폴더의 「사무소_메모.md」에 직접 적어 둔 말을 읽습니다 — 지금 미는 질병군, 이번 달에 "
            "하지 말 것, 지난 조언 중 채택·기각한 것 같은 것입니다. 앱이 덮어쓰지 않는 유일한 파일이라 "
            "사무소의 최신 뜻이 여기 있습니다. 조언을 내기 전에 한 번 읽으십시오."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "ad_copy_draft",
        "title": "광고 문구 초안",
        "description": (
            "검색어를 주면 파워링크 제목·설명 초안을 만듭니다. 표시광고법과 공인노무사법 "
            "기준의 금지 표현 점검이 함께 돌아갑니다. 등록은 하지 않습니다."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {"keywords": {"type": "array", "items": {"type": "string"},
                                          "description": "문구를 만들 검색어 목록"}},
            "required": ["keywords"],
        },
    },
]

HANDLERS: dict[str, Callable[[dict[str, Any]], dict[str, Any]]] = {
    "actions": actions,
    "keyword_search": keyword_search,
    "keyword_summary": keyword_summary,
    "performance_summary": performance_summary,
    "knowledge_notes": knowledge_notes,
    "output_files": output_files,
    "scoring_method": scoring_method,
    "today_decisions": today_decisions,
    "channel_plan": channel_plan,
    "content_queue": content_queue,
    "ad_copy_draft": ad_copy_draft,
    "office_metrics": office_metrics,
    "keyword_stats": keyword_stats,
    "keyword_detail": keyword_detail,
    "kin_opportunities": kin_opportunities,
    "kin_queue": kin_queue,
    "ad_registry": ad_registry,
    "recommendations": recommendations,
    "alerts": alerts,
    "keyword_filters": keyword_filters,
    "budget_plan": budget_plan,
    # 계약 §16.3 — 네이버 공개 자료 읽기 다섯.
    "naver_search": naver_search,
    "kin_question": kin_question,
    "blog_doc_count": blog_doc_count,
    "search_trend": search_trend,
    "office_memo": office_memo,
}


# ── JSON-RPC ──────────────────────────────────────────────────────────────


def handle(message: dict[str, Any]) -> dict[str, Any] | None:
    method = message.get("method", "")
    request_id = message.get("id")

    # 알림에는 응답하지 않는다.
    if request_id is None:
        return None

    if method == "initialize":
        return {
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {"tools": {}},
            "serverInfo": SERVER_INFO,
            "instructions": INSTRUCTIONS,
        }
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": TOOLS}
    if method == "tools/call":
        params = message.get("params") or {}
        name = params.get("name", "")
        handler = HANDLERS.get(name)
        if handler is None:
            raise LookupError(f"없는 도구입니다: {name}")
        arguments = params.get("arguments") or {}
        try:
            return handler(arguments)
        except Exception as error:  # 도구 실패는 프로토콜 오류가 아니라 결과로 돌려준다
            return _error(f"자료를 읽지 못했습니다: {error}")
    raise LookupError(f"지원하지 않는 요청입니다: {method}")


def main() -> None:
    stdin = sys.stdin
    stdout = sys.stdout
    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            continue
        request_id = message.get("id")
        try:
            result = handle(message)
        except LookupError as error:
            response = {"jsonrpc": "2.0", "id": request_id, "error": {"code": -32601, "message": str(error)}}
        except Exception as error:  # noqa: BLE001 - 서버가 죽으면 대화 전체가 끊긴다
            response = {"jsonrpc": "2.0", "id": request_id, "error": {"code": -32603, "message": str(error)}}
        else:
            if result is None:
                continue
            response = {"jsonrpc": "2.0", "id": request_id, "result": result}
        stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
        stdout.flush()


if __name__ == "__main__":
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    main()
