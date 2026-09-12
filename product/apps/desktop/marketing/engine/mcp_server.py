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
