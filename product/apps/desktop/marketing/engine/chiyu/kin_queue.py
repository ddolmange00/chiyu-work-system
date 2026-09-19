"""지식iN 답변 대기열 — 질문 본문을 읽고, 답한 것을 기억한다 (계약 §15.3).

## 왜 본문까지 읽나

검색 API(`kin3.kin_hits`)와 Exa 는 **제목과 발췌**만 준다. 그런데 노무사가
「이 질문에 답할까」를 정하는 근거는 본문이다 — 상병명이 적혀 있는지, 불승인
통지를 받은 상태인지, 회사가 어디까지 했는지가 본문에만 있다. 제목만 보고
줄을 세우면 「산재 궁금해요」가 위로 오고 정작 답할 값어치가 있는 글이 밀린다.

그래서 상위 후보의 `kin.naver.com` 질문 페이지를 **1.2초 간격**(`kin3.KIN_DELAY`)
으로 한 번씩 읽는다. robots.txt 가 허용하는 경로이고, 한 번 읽은 글은 파일의
`history` 에 본문을 남겨 **다시 읽지 않는다.**

## 못 읽으면 빈칸이 아니라 고장이다

남의 HTML 을 파싱하는 일이다. 네이버가 마크업을 바꾸면 `kin3.kin_top` 이
2026-08-26 에 겪은 일이 그대로 재현된다 — **에러 없이 0건**이 되고 화면은
「오늘 답할 질문 없음」을 조용히 띄운다. 그래서 질문의 뼈대(제목·본문)를 못
읽으면 `kin3.ParseChanged` 를 올린다.

## 읽는 자리 (2026-09-13 실측 — 실제 페이지 11건으로 맞춤)

    제목      <div class="endTitleSection"> 안의 글자 (앞의 «질문» 은 아이콘 대체글)
    작성일    <span class="blind">작성일</span>2026.08.28
    본문      <div class="questionDetail …"> 블록 (여는 div 수를 세어 닫는 자리를 찾는다)
    답변 수    <span class="_answerCount">2</span>
    채택      답변 블록 안의 <div class="additionalInfo "> 에 「채택」 배지가 있나

⚠️ 채택 배지는 **페이지 아래 숨은 안내 층에도 같은 글자로** 들어 있다
   (`질문자가 채택한 답변입니다.`). 그래서 페이지 전체에서 찾으면 **모든 글이
   채택된 것**이 된다 — 실측으로 걸린 함정이다. 답변 블록 안에서만 찾는다.
   답변이 여러 쪽으로 나뉘어 일부만 그려진 글(예: 답변 10개 중 5개)은 배지가
   안 보여도 **뒤쪽에 있을 수 있으므로** False 가 아니라 None(못 읽음)이다.
"""

from __future__ import annotations

import gzip
import html as _html
import json
import re
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Any

from . import kin3
from .paths import output_dir

# 대기열 파일 이름. 화면·MCP·앱이 같은 이름을 쓴다.
QUEUE_FILE = "지식iN_답변대기.json"


def queue_path() -> Path:
    """대기열 파일 경로. `OUTPUT_DIR` 이 실행마다 다르므로 부를 때 다시 읽는다."""
    return output_dir() / QUEUE_FILE


# ── 본문 파서 ───────────────────────────────────────────────────────────

_DIV = re.compile(r"<(/?)div\b", re.I)
_TITLE_START = '<div class="endTitleSection">'
_BODY_START = '<div class="questionDetail'
_ANSWER_BLOCK = re.compile(r'<div id="answer_\d+" class="answerArea')
# 답변 칸이 그려졌는가(답변 목록의 «틀»까지 포함). 이 글자가 아예 없으면 답변 0건이다.
_ANSWER_AREA = 'class="answerArea'
_ANSWER_COUNT = re.compile(r'<span class="_answerCount">\s*(\d+)\s*</span>')
_WRITTEN = re.compile(r'<span class="blind">작성일</span>\s*([0-9]{4}[.\-][0-9]{1,2}[.\-][0-9]{1,2})')
_ADOPT_INFO = re.compile(r'<div class="additionalInfo[^"]*">')
# 배지 그 자체. 설명 글(「질문자가 채택한 답변입니다.」)이 아니라 **제목 칸**을 본다 —
# 설명까지 세면 답변 본문에 「채택」이라고 쓴 글까지 채택으로 읽힐 여지가 생긴다.
_ADOPT_BADGE = re.compile(r'<strong class="title">\s*채택\s*</strong>')
_BLIND_QUESTION = re.compile(r'<span class="blind">\s*질문\s*</span>')


def _block(html: str, start: int) -> str | None:
    """`start` 의 `<div>` 가 닫히는 자리까지. 여는 수와 닫는 수를 세어 찾는다.

    🔴 `split("</div>")` 로 자르면 안 된다 — 질문 본문 안에 스마트에디터가
       만든 `<div>` 가 수십 개 들어 있어서 **첫 줄만 잘려 나온다.**
    """
    depth = 0
    for match in _DIV.finditer(html, start):
        depth += -1 if match.group(1) else 1
        if depth == 0:
            # 닫는 `</div` **앞**까지. 뒤까지 담으면 잘린 꼬리(`</div`)가 남아
            # 태그 지우기를 통과해 본문 끝에 글자로 붙는다(실측).
            return html[start:match.start()]
    return None


def _text(fragment: str) -> str:
    """태그를 걷어낸 글자. 줄바꿈은 문단 사이에만 남긴다."""
    body = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", fragment)
    body = re.sub(r"(?i)<br\s*/?>", "\n", body)
    body = re.sub(r"(?i)</(p|div|li|tr|h[1-6])>", "\n", body)
    body = re.sub(r"<[^>]*>", " ", body)
    body = _html.unescape(body).replace("​", "").replace("\xa0", " ")
    줄 = [" ".join(line.split()) for line in body.split("\n")]
    return "\n".join(line for line in 줄 if line).strip()


def _written_at(html: str) -> str | None:
    """작성일 `YYYY.MM.DD` → `YYYY-MM-DD`. 못 읽으면 None."""
    found = _WRITTEN.search(html)
    if not found:
        return None
    raw = found.group(1).replace(".", "-")
    try:
        return datetime.strptime(raw, "%Y-%m-%d").date().isoformat()
    except ValueError:
        return None


def parse_question(html: str) -> dict[str, Any]:
    """질문 페이지 HTML → `{title, body, answers, adopted, written_at}`.

    Raises:
        kin3.ParseChanged: 제목이나 본문 자리를 못 찾았을 때. **빈 결과와 구분한다** —
            조용히 빈칸을 돌려주면 화면이 「본문 없음」으로 읽고, 네이버가 마크업을
            바꾼 날 대기열 전체가 소리 없이 빈다.
    """
    시작 = html.find(_TITLE_START)
    if 시작 < 0:
        raise kin3.ParseChanged("질문 제목 자리(div.endTitleSection)를 찾지 못했습니다")
    제목블록 = _block(html, 시작)
    if 제목블록 is None:
        raise kin3.ParseChanged("질문 제목 블록이 닫히지 않았습니다")
    title = _text(_BLIND_QUESTION.sub(" ", 제목블록))

    본문시작 = html.find(_BODY_START)
    if 본문시작 < 0:
        raise kin3.ParseChanged("질문 본문 자리(div.questionDetail)를 찾지 못했습니다")
    본문블록 = _block(html, 본문시작)
    if 본문블록 is None:
        raise kin3.ParseChanged("질문 본문 블록이 닫히지 않았습니다")
    body = _text(본문블록)
    if not title and not body:
        raise kin3.ParseChanged("제목과 본문이 둘 다 비어 있습니다 — 구조가 바뀐 것 같습니다")

    count = _ANSWER_COUNT.search(html)
    answers = int(count.group(1)) if count else None

    # 답변 블록 안에서만 채택 배지를 찾는다(위 ⚠️ 참고).
    blocks: list[str] = []
    for match in _ANSWER_BLOCK.finditer(html):
        block = _block(html, match.start())
        if block:
            blocks.append(block)

    if answers is None and _ANSWER_AREA not in html:
        # 🔴 답변 칸이 **통째로 없다** = 아직 아무도 답하지 않은 질문이다
        #    (2026-09-13 실측: 답변이 있는 페이지 12건은 답변 목록 «틀»까지 포함해
        #    `class="answerArea` 가 늘 들어 있었고, 답변이 0인 1건만 그 글자가
        #    아예 없었다). 이 자리를 None 으로 두면 **가장 값어치 있는 질문**
        #    (답변 0건)이 「답변 적음」 가점을 못 받아 뒤로 밀린다.
        #    반대로 네이버가 `_answerCount` 이름만 바꾸면 답변 칸은 그대로 있으므로
        #    아래 None 으로 떨어진다 — 0 으로 잘못 읽지 않는다.
        answers = 0

    adopted: bool | None = None
    if any(_ADOPT_BADGE.search(_adopt_area(block)) for block in blocks):
        adopted = True
    elif answers is not None and answers <= len(blocks):
        # 그려진 답변이 전부인데 배지가 없다 = 채택된 답변이 없다.
        adopted = False
    # 답변이 더 있는데 일부만 그려졌으면(페이지 나눔) 못 읽은 것이라 None 으로 둔다.

    return {"title": title, "body": body, "answers": answers,
            "adopted": adopted, "written_at": _written_at(html)}


def _adopt_area(block: str) -> str:
    """답변 블록 안의 배지 영역만. 답변 본문에 「채택」이라는 **말**이 나와도
    채택으로 세지 않기 위해서다(노무사 답변에 흔한 단어다)."""
    out = []
    for match in _ADOPT_INFO.finditer(block):
        조각 = _block(block, match.start())
        if 조각:
            out.append(조각)
    return " ".join(out)


_MOBILE_DOC = re.compile(r"m\.kin\.naver\.com/qna/dirs/(\d+)/docs/(\d+)")


def pc_url(url: str) -> str:
    """읽을 주소. 모바일 주소는 **PC 주소로 바꿔서** 읽는다.

    🔴 왜 (2026-09-13 실측). Exa 공용 통로가 주는 주소는 대부분
       `m.kin.naver.com/qna/dirs/<dirId>/docs/<docId>` 다. 모바일 페이지는 목록도
       본문도 자바스크립트가 채우므로(`kin3` 머리말 참고) 그대로 읽으면 «구조가
       바뀌었다»가 되고, 세 번 이어지면 수집이 통째로 멈춘다. 같은 글의 PC 주소는
       `kin.naver.com/qna/detail.naver?dirId=…&docId=…` 이고 서버가 본문까지 그려 준다.

    ⚠️ `dirId` 없이 `docId` 만 주면 네이버가 **404** 를 준다(실측). 그래서 둘을
       함께 옮긴다. 모양이 다르면 준 주소를 그대로 쓴다.
    """
    raw = str(url or "").strip()
    found = _MOBILE_DOC.search(raw)
    if found:
        return ("https://kin.naver.com/qna/detail.naver"
                f"?dirId={found.group(1)}&docId={found.group(2)}")
    return raw


def fetch_question(url: str, timeout: int = 20, delay: float = kin3.KIN_DELAY,
                   opener=None) -> dict[str, Any]:
    """질문 페이지 한 건을 읽는다. 간격은 `kin3.KIN_DELAY`(1.2초)를 지킨다.

    `opener` 는 테스트가 가짜 응답을 넣는 자리다(`kin_exa.search` 와 같은 방식).
    """
    if not str(url or "").strip():
        raise ValueError("질문 주소가 비어 있습니다.")
    request = urllib.request.Request(pc_url(url), headers={
        "User-Agent": kin3.UA, "Accept-Encoding": "gzip",
        "Accept-Language": "ko-KR,ko;q=0.9"})
    open_url = opener or urllib.request.urlopen
    with open_url(request, timeout=timeout) as response:
        raw = response.read()
        if response.headers.get("Content-Encoding") == "gzip":
            raw = gzip.decompress(raw)
    if delay:
        time.sleep(delay)
    return parse_question(raw.decode("utf-8", "replace"))


# ── 파일 ────────────────────────────────────────────────────────────────

def load(path: Path | None = None) -> dict[str, Any] | None:
    """대기열 파일. 없거나 못 읽으면 None — 빈 dict 로 둔갑시키지 않는다."""
    target = path or queue_path()
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        return None
    return data if isinstance(data, dict) else None


def save(data: dict[str, Any], path: Path | None = None) -> Path:
    target = path or queue_path()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    return target


def _touch_history(doc_id: str, fields: dict[str, Any],
                   path: Path | None = None) -> dict[str, Any]:
    """`history[docId]` 에 값을 적는다. 같은 줄의 `rows` 표시도 함께 맞춘다.

    🔴 두 곳에 적는 이유 — `rows` 는 화면이 그리는 줄이고 `history` 는 다음 수집이
       읽는 기억이다. 하나만 적으면 「완료를 눌렀는데 새로고침하면 되살아난다」나
       「내일 수집이 어제 답한 글을 다시 올린다」가 된다.
    """
    target = path or queue_path()
    data = load(target)
    if data is None:
        raise FileNotFoundError(
            f"지식iN 답변 대기열 파일이 없습니다: {target.name} — "
            "「지식iN 답변 대기열」 수집을 한 번 돌린 뒤에 다시 시도하세요.")
    key = str(doc_id or "").strip()
    if not key:
        raise ValueError("docId 가 비어 있습니다.")
    history = data.get("history")
    if not isinstance(history, dict):
        history = {}
        data["history"] = history
    앞 = history.get(key)
    entry = dict(앞) if isinstance(앞, dict) else {}
    entry.update(fields)
    entry.setdefault("first_seen", datetime.now().isoformat(timespec="seconds"))
    history[key] = entry

    for row in (data.get("rows") or []):
        if not isinstance(row, dict) or str(row.get("docId") or "") != key:
            continue
        if "done_at" in fields:
            row["done"] = {"at": fields.get("done_at"), "by": fields.get("done_by")}
        if "draft_path" in fields:
            row["draft"] = {"path": fields.get("draft_path"), "at": fields.get("draft_at")}
    save(data, target)
    return entry


def mark_done(doc_id: str, by: str = "", path: Path | None = None) -> dict[str, Any]:
    """답변을 마쳤다고 기록한다. 다음 수집부터 이 글은 대기열에서 빠진다."""
    return _touch_history(doc_id, {
        "done_at": datetime.now().isoformat(timespec="seconds"),
        "done_by": str(by or "").strip() or "이름 없음",
    }, path=path)


def mark_draft(doc_id: str, draft_path: str, path: Path | None = None) -> dict[str, Any]:
    """새벽에 만든 초안의 경로를 기록한다(앱이 저장한 뒤 부른다)."""
    text = str(draft_path or "").strip()
    if not text:
        raise ValueError("초안 경로가 비어 있습니다.")
    return _touch_history(doc_id, {
        "draft_path": text,
        "draft_at": datetime.now().isoformat(timespec="seconds"),
    }, path=path)
