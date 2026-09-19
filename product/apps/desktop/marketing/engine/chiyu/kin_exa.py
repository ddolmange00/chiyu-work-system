"""지식iN 답변 기회 — Exa 검색으로 «어디에 답하면 읽히나»를 모은다.

## 왜 Exa 인가

`kin3.py` 는 두 갈래로 지식iN 을 본다 — kin.naver.com 내부 검색(HTML 파싱)과
네이버 검색 API(같은 글의 반복 횟수로 답변 수를 셈). 둘 다 **우리가 넣은
검색어**를 그대로 묻는 경로다. 그래서 사무소가 아직 생각하지 못한 질문은
영영 걸리지 않는다.

Exa 는 의미 기반 색인이라 `includeDomains:["kin.naver.com"]` 만 걸어 두면
**같은 뜻의 다른 질문**을 가져온다. 본문(`contents.text`)까지 함께 주므로
답변 수·채택 여부를 한 번의 호출로 훑을 수 있다.

## 🔴 이 모듈이 하지 않는 것

- **답변을 올리지 않는다.** 읽기 전용이다(계약 §8 — 지식iN 자동 게시 없음).
- **없는 값을 지어내지 않는다.** 답변 수·채택은 본문 정규식으로 읽는 것이라
  네이버가 문구를 바꾸면 못 읽는다. 그때는 `None` 이고, 점수에서는 **0점**이지
  «답변이 없다»가 아니다. 화면이 그 구분을 보도록 값과 사유를 함께 낸다.
- **새 분류 축을 만들지 않는다.** 「답변 적음」의 기준은 `adpush.kin_few_answer_max()`
  (사무소가 화면에서 정하는 값) 그대로 쓴다. 도메인어는 `adpush.CHIYU_SIGNS` 를
  쓴다 — 같은 말 목록을 두 벌 두면 언젠가 갈라진다.

## 호출 계약 — 두 통로

**① 키 통로**(`EXA_API_KEY` 가 있을 때).

    POST https://api.exa.ai/search
    x-api-key: $EXA_API_KEY
    {"query": …, "type": "auto", "numResults": 10,
     "includeDomains": ["kin.naver.com"],
     "contents": {"text": {"maxCharacters": 2000}}}

응답 `results[]` 의 `title` `url` `publishedDate` `text` 만 쓴다.

**② 공용 통로**(키가 없을 때). Exa 가 호스팅하는 MCP 는 **키 없이** 답한다
(2026-09-13 실측, 200).

    POST https://mcp.exa.ai/mcp
    Content-Type: application/json; charset=utf-8
    Accept: application/json, text/event-stream
    {"jsonrpc":"2.0","id":1,"method":"tools/call",
     "params":{"name":"web_search_exa",
               "arguments":{"query":"site:kin.naver.com …",
                            "numResults":10,"type":"keyword"}}}

🔴 이 통로의 실측 사실 세 가지 — 지어낸 것이 아니라 직접 불러 본 것이다.
  - 응답은 SSE(`event: message` / `data: {…}`)다. `data:` 줄의 JSON 에서
    `result.content[0].text` 를 꺼내면 `Title:/URL:/Published:/Highlights:`
    블록이 `---` 로 이어 붙어 있다.
  - `includeDomains` 인자는 **무시된다.** 그래서 도메인은 질의문의
    `site:kin.naver.com` + `type:"keyword"` 로 좁힌다.
  - 그래도 `kin.naver.com/tag/tagDetail.naver` 같은 **태그 목록 페이지**가
    섞인다. 답할 수 있는 글이 아니므로 `/qna/` 문서만 남기고 버린다
    (버린 수는 `exa.dropped`). `m.kin.naver.com` 도 같은 지식iN 이다.
  - 본문 대신 Highlights(발췌)만 온다. 답변 수·채택을 **못 읽을 수 있고**,
    그때는 `None` 이다 — 0 이 아니다.

`requests` 를 쓰지 않고 표준 라이브러리(`urllib.request`)로 부른다 —
설치본의 내장 파이썬에 의존성을 더 얹지 않기 위해서다(`kin3.py` 와 같은 방식).
"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import adpush
from .paths import output_dir

ENDPOINT = "https://api.exa.ai/search"
HOSTED_ENDPOINT = "https://mcp.exa.ai/mcp"
HOSTED_TOOL = "web_search_exa"
USER_AGENT = "chiyu-marketing-engine/1.0"
NUM_RESULTS = 10
MAX_CHARACTERS = 2000
TIMEOUT = 30
INCLUDE_DOMAINS = ["kin.naver.com"]

# 보관. 24시간 안에 받아 둔 것을 다시 사지 않는다(호출은 유료다).
STORE_NAME = "지식iN_기회.json"
CACHE_HOURS = 24

# 대상 검색어 수. 추천등급 S/A 상위에서 이만큼만 묻는다.
DEFAULT_KEYWORDS = 12
MAX_KEYWORDS = 60

# ── 기회 점수 가중치 ────────────────────────────────────────────────────
# 🔴 이 여섯이 전부다. 새 항을 넣으려면 여기서 늘리고 화면도 같이 고친다.
#    앞 다섯의 근거는 계약 문서 §3.2 — 답변 적음 · 48시간 · 미채택 · 본문 100자 ·
#    도메인어. 앞 다섯의 합은 1.0 이다.
#
# 🔴 `keyword` 는 여섯 번째 항이다 (2026-09-13, 계약 §15.3). **글만 보면 좋은
#    질문인데 우리가 노리는 검색어가 아닌** 글이 위로 올라오는 일을 막는다 —
#    답변 대기열은 검색어 기회점수(발굴표)를 0~1 로 정규화해 여기에 싣는다.
#    「지식iN 기회」 목록은 이 값을 싣지 않으므로 항상 0점이고, 앞 다섯 항의
#    순위는 달라지지 않는다. 그래서 점수 범위는 대기열에서만 0~1.2 다.
WEIGHTS = {
    "few": 0.35,        # 답변이 적다 = 내 답변이 그 글 안에서 보일 가능성이 높다
    "fresh": 0.25,      # 48시간 이내 = 질문자가 아직 보고 있다
    "unadopted": 0.15,  # 채택 전 = 채택될 자리가 남아 있다
    "length": 0.10,     # 본문이 있어야 무엇을 묻는지 알 수 있다
    "domain": 0.15,     # 산재 도메인어가 있어야 우리 일이다
    "keyword": 0.20,    # 그 글이 걸린 검색어가 우리가 노리는 것인가(대기열 전용)
}
FRESH_HOURS = 48
MIN_TEXT_LENGTH = 100

# 도메인어. 새 목록을 만들지 않고 계정 진단이 쓰는 말을 그대로 쓴다.
DOMAIN_TERMS = adpush.CHIYU_SIGNS


class ExaError(RuntimeError):
    """Exa 호출이 실패했다. 사유 문자열을 그대로 화면에 올린다."""


# ── 설정 ────────────────────────────────────────────────────────────────

def api_key() -> str:
    """`EXA_API_KEY`. 앱이 금고에서 꺼내 엔진 환경으로 넘긴다."""
    import os

    adpush._ensure_env()
    return os.getenv("EXA_API_KEY", "").strip()


def hosted_enabled() -> bool:
    """공용 통로를 쓸 것인가. `CHIYU_EXA_HOSTED=0` 이면 끈다(기본은 켬).

    끄는 자리를 남겨 두는 이유 — 사무소 망에서 외부 MCP 호출이 막히는 경우가
    있고, 그때 「왜 매번 연결 실패가 뜨나」를 설정 한 줄로 끝내기 위해서다.
    """
    import os

    adpush._ensure_env()
    return os.getenv("CHIYU_EXA_HOSTED", "").strip() not in {"0", "false", "False", "off"}


def mode() -> str:
    """지금 어느 통로로 묻는가 — `key`(내 키) · `hosted`(공용) · `off`(둘 다 없음)."""
    if api_key():
        return "key"
    return "hosted" if hosted_enabled() else "off"


def configured() -> bool:
    """물을 통로가 하나라도 있는가. 키가 없어도 공용 통로가 켜져 있으면 True."""
    return mode() != "off"


def keyword_limit() -> int:
    """한 번에 물을 검색어 수. `CHIYU_KIN_EXA_KEYWORDS` 로 조정한다."""
    return adpush._positive_env("CHIYU_KIN_EXA_KEYWORDS", DEFAULT_KEYWORDS, MAX_KEYWORDS)


def store_path() -> Path:
    """보관 파일. `OUTPUT_DIR` 이 테스트마다 바뀌므로 부를 때 다시 읽는다."""
    return output_dir() / STORE_NAME


# ── 본문 파싱 ───────────────────────────────────────────────────────────
# 🔴 남의 HTML/본문을 읽는 일이다. 못 읽으면 **None** 이고, 0 이 아니다.
#    `kin3.kin_top` 이 «목록은 있는데 한 건도 못 뽑았다»를 고장으로 구분한 것과
#    같은 이유다 — 조용한 0 은 "답변이 없다"로 읽힌다.

_ANSWER_PATTERNS = (
    re.compile(r"답변\s*수?\s*[:：]?\s*(\d+)\s*개?"),
    re.compile(r"(\d+)\s*개의?\s*답변"),
    re.compile(r"답변\s*(\d+)"),
)
_ADOPTED_PATTERNS = (
    re.compile(r"채택[된]?\s*답변"),
    re.compile(r"질문자\s*채택"),
    re.compile(r"채택답변"),
)
_NOT_ADOPTED_PATTERNS = (
    re.compile(r"아직\s*채택된?\s*답변이?\s*없"),
    re.compile(r"채택된?\s*답변이?\s*없"),
)


def parse_answers(text: str) -> int | None:
    """본문에서 답변 수. 여러 표현이 잡히면 **가장 작은 값**을 쓴다.

    지식iN 본문에는 「답변 3」 옆에 「조회 128」 같은 숫자가 함께 있고,
    추천 질문 목록의 답변 수까지 섞여 들어온다. 큰 값을 집으면 이 글이 아닌
    다른 글의 수를 읽게 되므로, 이 글의 머리에 가까운 작은 값을 택한다.
    """
    if not text:
        return None
    found: list[int] = []
    for pattern in _ANSWER_PATTERNS:
        for match in pattern.finditer(text):
            try:
                value = int(match.group(1))
            except (TypeError, ValueError):
                continue
            if 0 <= value <= 999:
                found.append(value)
    return min(found) if found else None


def parse_adopted(text: str) -> bool | None:
    """채택 여부. 「채택된 답변」이 있으면 True, 「없다」고 쓰여 있으면 False.

    둘 다 없으면 **None** 이다 — 채택되지 않았다는 뜻이 아니라 못 읽었다는 뜻이다.
    """
    if not text:
        return None
    for pattern in _NOT_ADOPTED_PATTERNS:
        if pattern.search(text):
            return False
    for pattern in _ADOPTED_PATTERNS:
        if pattern.search(text):
            return True
    return None


def age_hours(published: str | None, *, now: datetime | None = None) -> float | None:
    """`publishedDate`(ISO) 로부터 몇 시간 지났나. 못 읽으면 None."""
    if not published:
        return None
    raw = str(published).strip().replace("Z", "+00:00")
    try:
        then = datetime.fromisoformat(raw)
    except ValueError:
        return None
    if then.tzinfo is None:
        then = then.replace(tzinfo=timezone.utc)
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    return round((current - then).total_seconds() / 3600, 1)


def domain_terms(text: str) -> list[str]:
    """본문·제목에 들어 있는 산재 도메인어."""
    blob = text or ""
    return [term for term in DOMAIN_TERMS if term in blob]


# ── 기회 점수 ───────────────────────────────────────────────────────────

def _unit(value: Any) -> float:
    """0~1 로 자른 값. 못 읽으면 0 (지어내지 않는다)."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    if number != number:                      # NaN
        return 0.0
    return max(0.0, min(number, 1.0))


def score(row: dict[str, Any], *, few_max: int | None = None) -> tuple[float, dict[str, float]]:
    """0~1 정규화 가중합. **읽지 못한 항은 0점**이고 그 사실은 값(None)이 말한다."""
    if few_max is None:
        few_max = adpush.kin_few_answer_max()
    answers = row.get("answers")
    hours = row.get("age_hours")
    adopted = row.get("adopted")
    length = row.get("length")
    parts = {
        "few": WEIGHTS["few"] if (answers is not None and answers <= few_max) else 0.0,
        "fresh": WEIGHTS["fresh"] if (hours is not None and hours <= FRESH_HOURS) else 0.0,
        "unadopted": WEIGHTS["unadopted"] if adopted is False else 0.0,
        "length": WEIGHTS["length"] if (length is not None and length >= MIN_TEXT_LENGTH) else 0.0,
        "domain": WEIGHTS["domain"] if row.get("terms") else 0.0,
        # 🔴 유일하게 **연속값**인 항. `keyword_score` 는 그 글이 걸린 검색어의
        #    기회점수를 후보 안에서 0~1 로 정규화한 값이고(대기열이 싣는다),
        #    없으면 0점이다 — 「검색어를 모른다」와 「안 좋은 검색어다」를
        #    점수로 구분하지 않는다(둘 다 이 항의 가점을 못 받는 것뿐이다).
        "keyword": WEIGHTS["keyword"] * _unit(row.get("keyword_score")),
    }
    parts = {key: round(value, 3) for key, value in parts.items()}
    return round(sum(parts.values()), 3), parts


# ── Exa 호출 ────────────────────────────────────────────────────────────

def _post(request: urllib.request.Request, opener=None) -> str:
    """POST 하고 본문 문자열을 돌려준다. 실패는 **사유가 있는 예외**다.

    🔴 조용한 폴백을 두지 않는다 — 실패를 빈 목록으로 바꾸면 화면이 「기회가
       없다」로 읽는다. 여기서는 던지고, `collect` 가 사유를 warning 에 적는다.
    """
    call = opener or urllib.request.urlopen
    try:
        with call(request, timeout=TIMEOUT) as response:
            return response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:          # 상태코드를 그대로 올린다
        raise ExaError(f"Exa 응답 코드 {exc.code}") from exc
    except urllib.error.URLError as exc:
        raise ExaError(f"Exa 에 연결하지 못했습니다: {exc.reason}") from exc
    except (ValueError, UnicodeError, OSError) as exc:
        raise ExaError(f"Exa 응답을 읽지 못했습니다: {type(exc).__name__}") from exc


def hosted_query(keyword: str) -> str:
    """공용 통로에 넣는 질의문. `includeDomains` 가 무시되므로 여기서 좁힌다."""
    return f"site:kin.naver.com {str(keyword).strip()}"


def parse_sse(raw: str) -> dict[str, Any]:
    """SSE(`data:` 줄)에서 JSON-RPC 응답 하나를 꺼낸다.

    여러 `data:` 줄이 오면 **마지막으로 파싱된 것**을 쓴다(진행 알림이 앞에 올 수
    있다). 하나도 못 읽으면 예외다 — 빈 dict 를 돌려주면 「결과 0건」이 된다.
    """
    payload: dict[str, Any] | None = None
    for line in (raw or "").splitlines():
        line = line.strip()
        if not line.startswith("data:"):
            continue
        chunk = line[5:].strip()
        if not chunk or chunk == "[DONE]":
            continue
        try:
            parsed = json.loads(chunk)
        except ValueError:
            continue
        if isinstance(parsed, dict):
            payload = parsed
    if payload is None:
        raise ExaError("Exa 공용 통로 응답에서 data 줄을 읽지 못했습니다.")
    error = payload.get("error")
    if isinstance(error, dict):
        raise ExaError(f"Exa 공용 통로 오류: {error.get('message') or error}")
    return payload


def parse_hosted_blocks(text: str) -> list[dict[str, Any]]:
    """`Title:/URL:/Published:/Highlights:` 블록 묶음 → 키 통로와 같은 모양의 결과.

    `normalize` 가 두 통로를 구분하지 않도록 **여기서 모양을 맞춘다** —
    `title` `url` `publishedDate` `text`. `Published: N/A` 는 None 이다.
    """
    out: list[dict[str, Any]] = []
    for block in str(text or "").split("---"):
        lines = [line.rstrip() for line in block.strip().splitlines()]
        if not lines:
            continue
        title = url = published = None
        highlights: list[str] = []
        in_highlights = False
        for line in lines:
            if line.startswith("Title:"):
                title, in_highlights = line[6:].strip(), False
            elif line.startswith("URL:"):
                url, in_highlights = line[4:].strip(), False
            elif line.startswith("Published:"):
                published, in_highlights = line[10:].strip(), False
            elif line.startswith("Author:"):
                in_highlights = False
            elif line.startswith("Highlights:"):
                in_highlights = True
                tail = line[11:].strip()
                if tail:
                    highlights.append(tail)
            elif in_highlights and line.strip() not in {"", "..."}:
                highlights.append(line.strip())
        if not url:
            continue
        if published in {"N/A", "", None}:
            published = None
        out.append({
            "title": title or "",
            "url": url,
            "publishedDate": published,
            "text": "\n".join(highlights),
        })
    return out


_KIN_HOSTS = {"kin.naver.com", "m.kin.naver.com"}


def is_kin_document(url: str) -> bool:
    """답할 수 있는 지식iN **문서**인가.

    태그 목록 페이지(`/tag/tagDetail.naver`)는 `listType=noanswer` 가 붙어 있어도
    개별 질문이 아니다 — 열어도 답할 자리가 없다. 그래서 `/qna/` 만 남긴다.
    """
    raw = str(url or "").strip()
    if not raw:
        return False
    try:
        parsed = urllib.parse.urlsplit(raw)
    except ValueError:
        return False
    host = (parsed.netloc or "").split("@")[-1].split(":")[0].lower()
    return host in _KIN_HOSTS and "/qna/" in (parsed.path or "")


_DOC_ID_PATTERNS = (
    re.compile(r"[?&]docId=(\d+)"),          # kin.naver.com/qna/detail.naver?…docId=…
    re.compile(r"/docs/(\d+)"),              # m.kin.naver.com/qna/dirs/…/docs/…
)


def doc_key(url: str) -> str:
    """같은 글이면 같은 열쇠. 없으면 URL 그대로.

    🔴 왜 필요한가 (2026-09-13 실측). 공용 통로는 같은 글을 **질의문마다 다른
       쿼리스트링**으로 준다 — `…/docs/484373192?d1id=6` 과 `…/docs/484373192`
       가 따로 온다. URL 을 그대로 열쇠로 쓰면 화면에 같은 질문이 세 번 뜬다.
       `kin3` 저장물은 `docId=` 꼴이라 서로 안 맞물리는 문제도 여기서 같이 푼다.
    """
    raw = str(url or "").strip()
    for pattern in _DOC_ID_PATTERNS:
        match = pattern.search(raw)
        if match:
            return f"kin:{match.group(1)}"
    return raw


def search_hosted(query: str, *, num_results: int = NUM_RESULTS,
                  opener=None) -> list[dict[str, Any]]:
    """공용 통로(키 없음)로 검색어 하나를 묻는다. 걸러내기는 `collect` 가 한다."""
    body = json.dumps({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": HOSTED_TOOL,
            "arguments": {
                "query": hosted_query(query),
                "numResults": int(num_results),
                # 🔴 `keyword` 여야 `site:` 가 먹는다(실측). `auto`·`neural` 은
                #    같은 질의에도 엉뚱한 문서를 준다.
                "type": "keyword",
            },
        },
    }, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(HOSTED_ENDPOINT, data=body, method="POST", headers={
        "Content-Type": "application/json; charset=utf-8",
        "Accept": "application/json, text/event-stream",
        # 🔴 이 한 줄이 없으면 **403** 이다(2026-09-13 실측). 공용 통로 앞의
        #    Cloudflare 가 `Python-urllib/3.x` 를 막는다(Error 1010). curl 로는
        #    되는데 앱에서만 안 되는 차이가 여기였다 — 이름을 밝히면 통과한다.
        "User-Agent": USER_AGENT,
    })
    payload = parse_sse(_post(request, opener))
    content = ((payload.get("result") or {}).get("content") or [])
    text = ""
    for part in content:
        if isinstance(part, dict) and part.get("type") == "text":
            text += str(part.get("text") or "")
    if not text.strip():
        raise ExaError("Exa 공용 통로가 빈 본문을 돌려줬습니다.")
    return parse_hosted_blocks(text)


def search(query: str, *, key: str | None = None, num_results: int = NUM_RESULTS,
           opener=None) -> list[dict[str, Any]]:
    """검색어 하나를 묻는다 — 키가 있으면 키 통로, 없으면 공용 통로.

    `opener` 는 테스트가 가짜 응답을 넣는 자리다(기본은 `urllib.request.urlopen`).
    """
    token = key if key is not None else api_key()
    if not token:
        if not hosted_enabled():
            raise ExaError("EXA_API_KEY 가 없고 공용 통로도 꺼져 있습니다"
                           "(CHIYU_EXA_HOSTED=0).")
        return search_hosted(query, num_results=num_results, opener=opener)
    body = json.dumps({
        "query": query,
        "type": "auto",
        "numResults": int(num_results),
        "includeDomains": list(INCLUDE_DOMAINS),
        "contents": {"text": {"maxCharacters": MAX_CHARACTERS}},
    }, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(ENDPOINT, data=body, method="POST", headers={
        "x-api-key": token,
        "Content-Type": "application/json",
        "Accept": "application/json",
    })
    raw = _post(request, opener)
    try:
        payload = json.loads(raw)
    except ValueError as exc:
        raise ExaError(f"Exa 응답을 읽지 못했습니다: {type(exc).__name__}") from exc
    results = payload.get("results") if isinstance(payload, dict) else None
    return [row for row in (results or []) if isinstance(row, dict)]


# 지식iN 페이지가 본문 대신 돌려주는 안내 문구. 실측(2026-09-13)에서 제목 자리에 들어왔다.
BOILERPLATE_TITLES = ("권장 브라우저 업데이트", "네이버 :: 로그인")
TITLE_SUFFIX = " : 네이버 지식iN"


def is_boilerplate(row: dict[str, Any]) -> bool:
    """제목이 지식iN 안내 문구면 질문이 아니다 — 답할 자리가 없다."""
    title = str(row.get("title") or "")
    return any(title.startswith(mark) for mark in BOILERPLATE_TITLES)


def normalize(result: dict[str, Any], keyword: str, *,
              now: datetime | None = None) -> dict[str, Any]:
    """Exa 결과 한 줄 → 화면 계약의 한 줄. 점수는 여기서 매기지 않는다."""
    text = str(result.get("text") or "")
    title = str(result.get("title") or "").strip()
    if title.endswith(TITLE_SUFFIX):
        title = title[: -len(TITLE_SUFFIX)].strip()
    snippet = " ".join(text.split())[:200]
    return {
        "title": title or "(제목 없음)",
        "url": str(result.get("url") or ""),
        "keyword": keyword,
        "published_at": result.get("publishedDate"),
        "answers": parse_answers(text),
        "age_hours": age_hours(result.get("publishedDate"), now=now),
        "adopted": parse_adopted(text),
        "length": len(text) or None,
        "terms": domain_terms(f"{title} {text}"),
        "snippet": snippet,
    }


# ── 보관 ────────────────────────────────────────────────────────────────

def load_store() -> dict[str, Any] | None:
    path = store_path()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        return None
    return data if isinstance(data, dict) else None


def save_store(data: dict[str, Any]) -> None:
    path = store_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    except OSError:
        pass          # 보관은 편의다. 못 써도 목록은 나와야 한다.


def is_fresh(collected_at: str | None, hours: int = CACHE_HOURS) -> bool:
    if not collected_at:
        return False
    try:
        then = datetime.fromisoformat(str(collected_at))
    except (TypeError, ValueError):
        return False
    return (datetime.now() - then).total_seconds() < hours * 3600


def collect(keywords: list[str], *, refresh: bool = False, opener=None,
            now: datetime | None = None) -> dict[str, Any]:
    """대상 검색어를 묻고 보관한다.

    Returns:
        `{collected_at, calls, cached, mode, dropped, rows, warning}` —
        `warning` 은 실패 사유다. 실패해도 예외를 올리지 않는다.
        화면은 «왜 비었는가»를 받아야 한다.
    """
    stored = load_store()
    if not refresh and stored and is_fresh(stored.get("collected_at")):
        return {
            "collected_at": stored.get("collected_at"),
            "calls": 0,
            "cached": True,
            "mode": stored.get("mode") or mode(),
            "dropped": int(stored.get("dropped") or 0),
            "rows": [row for row in (stored.get("rows") or []) if isinstance(row, dict)],
            "warning": stored.get("warning"),
            "keywords": stored.get("keywords") or [],
        }

    current = mode()
    if current == "off":
        return {"collected_at": None, "calls": 0, "cached": False, "rows": [],
                "mode": current, "dropped": 0,
                "keywords": list(keywords),
                "warning": "EXA_API_KEY 가 없고 공용 통로도 꺼져 있습니다"
                           "(CHIYU_EXA_HOSTED=0). 둘 중 하나를 켜면 지식iN "
                           "상위 노출·답변 적은 글을 함께 모읍니다."}

    rows: list[dict[str, Any]] = []
    calls = 0
    dropped = 0
    failures: list[str] = []
    seen: set[str] = set()
    for keyword in keywords:
        try:
            results = search(keyword, opener=opener)
        except ExaError as exc:
            failures.append(f"{keyword}: {exc}")
            continue
        calls += 1
        for result in results:
            # 🔴 태그 목록 페이지는 답할 자리가 없다. 버리고 **버린 수를 센다** —
            #    조용히 지우면 「왜 10건 물었는데 3건인가」를 설명할 수 없다.
            if not is_kin_document(result.get("url")):
                dropped += 1
                continue
            key = doc_key(result.get("url"))
            if key in seen:          # 같은 글이 검색어마다 다시 온다. 한 번만 앉힌다.
                continue
            seen.add(key)
            row = normalize(result, keyword, now=now)
            if is_boilerplate(row):
                continue
            rows.append(row)

    notes: list[str] = []
    if current == "hosted":
        notes.append("공용 통로(키 없음)로 모았습니다 — 본문이 발췌뿐이라 "
                     "답변 수·채택은 못 읽을 수 있습니다(그때는 빈칸입니다).")
    if dropped:
        notes.append(f"지식iN 문서가 아닌 태그 목록 페이지 {dropped}건을 뺐습니다.")
    if failures:
        note = "일부 검색어를 묻지 못했습니다 — " + " · ".join(failures[:3])
        if len(failures) > 3:
            note += f" 외 {len(failures) - 3}건"
        notes.append(note)
    warning = " / ".join(notes) if notes else None
    data = {
        "collected_at": datetime.now().isoformat(timespec="seconds"),
        "calls": calls,
        "cached": False,
        "mode": current,
        "dropped": dropped,
        "keywords": list(keywords),
        "rows": rows,
        "warning": warning,
        "endpoint": HOSTED_ENDPOINT if current == "hosted" else ENDPOINT,
        "weights": dict(WEIGHTS),
    }
    if rows or not failures:
        save_store(data)
    return data
