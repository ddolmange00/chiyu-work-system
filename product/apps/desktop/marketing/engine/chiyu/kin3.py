"""지식iN 3부류 — 하나를 다른 것인 척하지 않는다.

## 왜 셋으로 나누는가

우리가 알고 싶은 것은 **통합검색 화면의 지식iN 칸 맨 위 글**이다.
그걸 대신할 지표를 세 번 찾았고, 세 번 다 실패했다.

    검색 API        ↔ 지식iN 내부검색   21%  (n=24, 2026-08-22)
    지식iN 내부검색  ↔ 통합검색          20%  (n=5,  2026-08-23 사무소)
    검색 API        ↔ 통합검색          20%  (n=5,  2026-08-23 사무소)

**셋 다 20%대다.** 상위 5개 중 하나를 무작위로 찍으면 20%이므로, 이 지표들은
서로를 대신하지 못한다. 그런데 지금까지의 설계는 **하나를 뽑아 "상위 노출"이라고
부르는 것**이었다. 그래서 사용자가 두 번 지적했다(#023) — *"여전히 검색했을 때
상위에 노출되는 글이 아니다."*

셋을 하나로 합치려는 시도를 그만둔다. **각자 다른 것을 재고 있으므로 각자 낸다.**
이름표에 무엇을 잰 것인지, 어떻게 얻었는지를 붙인다.

## 세 부류

    ① 통합검색 1위    우리가 원한 바로 그것. 1위 한 건이 아니라 **첫 페이지의 지식iN 글
                     전부**(최대 10개, 순위 포함)를 저장한다.
                     🔴 search.naver.com 의 robots.txt 는 `User-agent: * / Disallow: /` 다
                     — 자동 수집을 허락하지 않는다. 그래서 전에는 사람의 브라우저가 연 화면을
                     북마클릿이 읽는 방식만 썼다.
                     🔴 (2026-10-13 대표님 결정) 서버가 **매일 밤 자동으로** 첫 페이지를
                     받아 온다(`auto_total`). 이용약관 위반·차단 위험을 사무소가 알고
                     감수한 결정이다. 그래서 아래 안전장치를 지킨다.
                       · 검색어당 평범한 GET 한 번. 정직한 User-Agent(봇 이름을 밝힌다).
                       · 쿠키·로그인·프록시 돌리기·브라우저 위장·CAPTCHA 풀기 **없음**.
                       · 하루 상한(`CHIYU_KIN_TOTAL_LIMIT`, 기본 40개), 3~6초 무작위 간격.
                       · **처음 막히는 순간 그날 수집 전체를 멈춘다**(403·429·5xx·캡차).
                       · 끄는 스위치 `CHIYU_KIN_TOTAL_AUTO=0`.
                     북마클릿은 **예비 수단**으로 그대로 남는다 — 막힌 날이나 끈 날 쓴다.
                     같은 저장소에 `수집방식`('자동' | '북마클릿')을 붙여 구분한다.

    ② 지식iN 검색 1위  kin.naver.com 내부 검색 1위. robots.txt 허용 경로.
                     ①과 20%만 겹치므로 **①의 대용이 아니다.**
                     지식iN 안에서 검색하는 사람에게 보이는 것.

    ③ 답변 적은 글     같은 글이 답변 수만큼 반복되는 성질을 이용해 API 로 센다.
                     노출과 무관하다. **내 답변이 그 글 안에서 보일 가능성**이다.

## 셋의 관계 — 곱셈이지 대체재가 아니다

    답변이 상담을 만든다 = (질문이 노출된다) × (내 답변이 그 글에서 보인다)
                              ①·②가 재는 것         ③이 재는 것

한쪽이 0이면 결과가 0이다. 그래서 셋을 **겹쳐 보는 것**이 맞고, 하나로 줄이면
정보가 사라진다. 세 목록에 동시에 오르는 글이 있으면 그것이 1순위다.

## ⚠️ 한계

* ①은 수집한 시점의 값이다. 지식iN 순위는 매일 바뀐다. **날짜를 함께 적는다.**
* ②는 정확하지만 ①과 다른 것을 잰다. 대용으로 쓰지 않는다.
* ③은 조회한 창(`display`) 안에서의 답변 수라 **하한**이다. 실측상 상위 글은
  30건을 받든 100건을 받든 같은 값이 나왔지만(2026-08-22), 보장은 아니다.
* 셋 중 무엇도 **"답변을 달면 상담이 오는가"**에 답하지 않는다. 그건 T-01
  상담기록지의 '어디서 보고 연락 주셨나요'가 답한다.
"""

from __future__ import annotations

import collections
import gzip
import html as _html
import json
import os
import random
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Callable

from .adscore import AD_NOISE
from .paths import output_dir

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
      "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36")

# kin.naver.com 호출 간격. robots.txt 가 허용하지만 허용이 곧 무제한은 아니다.
KIN_DELAY = 1.2

# 사람이 모은 통합검색 1위를 쌓아 두는 곳.
STORE = output_dir() / "지식iN_통합검색_1위.json"

class ParseChanged(RuntimeError):
    """상대 HTML 이 바뀌어 못 읽는 상태.

    **"결과가 없음"과 구분하기 위해** 따로 둔다. 둘을 같이 처리하면
    네이버가 마크업을 바꿨을 때 화면이 조용히 비어 버린다 — 실제로 그랬다.
    """


# 부류 이름 — 화면·데이터 양쪽에서 같은 말을 쓴다.
TOTAL = "통합검색 1위"
KIN = "지식iN 검색 1위"
FEW = "답변 적은 글"

SOURCE = {
    TOTAL: "서버가 매일 밤 search.naver.com 첫 페이지를 자동 수집 (robots.txt 비허용 — "
           "2026-10-13 사무소 결정, 막히면 그날 중단) · 북마클릿은 예비",
    KIN: "kin.naver.com 내부 검색 (robots.txt 허용 경로)",
    FEW: "검색 API — 같은 글의 반복 횟수로 답변 수를 셈",
}

# 🔴 **여기 순위는 전부 PC 화면 기준이다** (2026-08-27 확인).
#
#    `kin_top()` 이 데스크톱 User-Agent 로 `kin.naver.com/search/list.naver` 를
#    부른다. 모바일 UA 로 같은 주소를 부르면 네이버가
#    `m.kin.naver.com/mobile/search/searchList.naver` 로 보내는데, **그 페이지의
#    결과 목록은 HTML 안에서 비어 있다** — `<ul class="article_lst" id="more_list">
#    </ul>` 만 있고 내용은 `naver.kin.mobile.SearchList.js` 가 나중에 채운다.
#    즉 **브라우저를 띄우지 않으면 모바일 순위는 볼 수 없다.**
#
#    다만 **같은 검색 결과다.** 「산재불승인」의 총 건수가 PC·모바일 모두
#    **16,130건**으로 정확히 같았다. 색인과 질의가 같고 화면 그리는 방식만
#    다르다는 뜻이다. 순서까지 같은지는 확인하지 못했다.
#
#    그래서 순위를 «1위» 라고 단정하지 않고 **«PC 기준»** 을 함께 낸다.
#    지식iN 이용은 모바일이 훨씬 많으므로, 이 구분을 빼면 화면이 실제보다
#    더 많이 아는 척하게 된다.
DEVICE_NOTE = ("PC 화면 기준입니다. 모바일 지식iN 은 결과를 자바스크립트로 "
               "채워서 브라우저 없이는 읽을 수 없습니다. 다만 총 건수가 "
               "PC·모바일 모두 같아(산재불승인 16,130건) 같은 검색 결과입니다 "
               "— 순서까지 같은지는 확인하지 못했습니다.")

LIMIT = {
    TOTAL: "수집한 날짜 기준입니다. 지식iN 순위는 매일 바뀝니다. " + DEVICE_NOTE,
    KIN: "통합검색과는 20%만 겹칩니다. 통합검색 1위의 대용이 아닙니다. " + DEVICE_NOTE,
    FEW: "노출과 무관합니다. 내 답변이 그 글 안에서 보일 가능성만 말합니다.",
}


# ────────────────────────────────────────────── 공통

def _strip(s: str) -> str:
    return _html.unescape(re.sub(r"<[^>]*>", "", s)).strip()


def _docid(link: str) -> str:
    m = re.search(r"docId=(\d+)", link or "")
    return m.group(1) if m else ""


def _clean(link: str) -> str:
    """답변 번호를 뗀 글 링크. 같은 글이 답변마다 다른 URL 로 오기 때문."""
    return re.sub(r"&answerNo=\d+", "", link or "")


def is_noise(keyword: str, intent: str = "") -> bool:
    """기관·서식을 찾는 검색어인지. 최우선(불승인·재심사)은 면제.

    `channel.route()` 와 같은 기준을 쓴다. 양식을 내려받으려는 사람에게
    답변을 달아도 상담으로 오지 않는다.
    """
    if str(intent).startswith("1_"):
        return False
    return any(n in str(keyword) for n in AD_NOISE)


# ────────────────────────────────────────────── ① 통합검색 1위

def _items_of(entry: dict | None) -> list[dict]:
    """검색어 하나의 저장값에서 글 목록을 꺼낸다.

    예전에는 검색어마다 «1위 한 건»만 `title/link/docId` 로 저장했다. 지금은 통합검색
    **첫 페이지의 지식iN 글 전부**를 `items`(순위순)로 저장한다. 예전 값은 1위 한 건짜리
    목록으로 읽는다 — 이미 모아 둔 자료를 버리지 않는다.
    """
    if not isinstance(entry, dict):
        return []
    items = entry.get("items")
    if isinstance(items, list):
        return [x for x in items if isinstance(x, dict) and x.get("link")]
    if entry.get("link"):
        return [{"rank": 1, "title": entry.get("title", ""), "link": entry["link"],
                 "docId": entry.get("docId") or _docid(entry["link"])}]
    return []


def load_total() -> dict:
    """사람이 모아둔 통합검색 첫 페이지 지식iN 글."""
    if not STORE.exists():
        return {}
    try:
        return json.loads(STORE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def save_total(data: dict) -> Path:
    STORE.parent.mkdir(parents=True, exist_ok=True)
    STORE.write_text(json.dumps(data, ensure_ascii=False, indent=1),
                     encoding="utf-8")
    return STORE


TOTAL_PAGE_MAX = 10   # 검색어 하나에서 받는 첫 페이지 글 수(통합검색 지식iN 칸은 보통 이보다 적다)

# 저장값의 `수집방식`. 예전 값(이 칸이 없는 것)은 전부 사람이 모은 것이라 북마클릿으로 읽는다.
AUTO = "자동"
BOOKMARKLET = "북마클릿"


def _method(entry: dict | None) -> str:
    if isinstance(entry, dict) and entry.get("수집방식") == AUTO:
        return AUTO
    return BOOKMARKLET


def merge_total(lines: str) -> tuple[dict, int, int]:
    """북마클릿이 복사한 줄을 합친다.

    한 줄은 `검색어\t제목\t링크` 또는 `검색어\t제목\t링크\t순위` 다(앞의 것은 예전 형식 — 순위는
    1 로 읽는다). **같은 검색어의 줄을 한꺼번에 묶어 그 검색어의 첫 페이지 목록으로 바꾼다** — 이번에
    붙여 넣은 것이 그 시점의 화면이므로, 예전 목록에 섞지 않는다.

    Returns: (합쳐진 전체, 추가된 글 수, 건너뛴 줄 수)
    """
    data = load_total()
    batch: dict[str, list[dict]] = {}
    added = skipped = 0
    for line in (lines or "").splitlines():
        parts = [p.strip() for p in line.split("\t")]
        if len(parts) < 3 or not parts[0] or not parts[2]:
            if line.strip():
                skipped += 1
            continue
        q, title, link = parts[0], parts[1], _clean(parts[2])
        if "kin.naver.com" not in link:
            skipped += 1
            continue
        rank = int(parts[3]) if len(parts) > 3 and parts[3].isdigit() else len(batch.get(q, [])) + 1
        docid = _docid(link)
        mine = batch.setdefault(q, [])
        if docid and any(x["docId"] == docid for x in mine):
            skipped += 1
            continue
        if len(mine) >= TOTAL_PAGE_MAX:
            skipped += 1
            continue
        mine.append({"rank": rank, "title": title, "link": link, "docId": docid})
        added += 1
    today = date.today().isoformat()
    for q, items in batch.items():
        items.sort(key=lambda x: x["rank"])
        top = items[0]
        # 예전 읽기 코드가 그대로 읽도록 1위 한 건은 평평한 칸에도 남긴다.
        data[q] = {"items": items, "title": top["title"], "link": top["link"],
                   "docId": top["docId"], "수집일": today, "수집방식": BOOKMARKLET}
    if added:
        save_total(data)
    return data, added, skipped


def total_rows(keywords: list[str]) -> list[dict]:
    """①부류 행. 첫 페이지의 지식iN 글마다 한 행이고, 아직 안 모은 검색어는 `비었음` 한 행으로 남긴다.

    비어 있다는 사실 자체가 정보다. 화면에서 빼 버리면 "다 모았다"로 읽힌다.

    🔴 `없음` 은 «받아 봤는데 첫 페이지에 지식iN 칸이 없었다»(자동 수집)이고, `비었음` 만 참이고
       `없음` 이 거짓이면 «아직 아무도 확인하지 않았다»다. 둘을 섞으면 확인 대기 수가 틀린다.
    """
    data = load_total()
    out = []
    for q in keywords:
        g = data.get(q)
        items = _items_of(g)
        if not items:
            seen = isinstance(g, dict) and bool(g.get("없음"))
            out.append({"검색어": q, "제목": "", "링크": "",
                        "수집일": (g or {}).get("수집일", "") if seen else "", "순위": None,
                        "docId": "", "비었음": True, "없음": seen,
                        "수집방식": _method(g) if seen else ""})
            continue
        for item in items:
            out.append({"검색어": q, "제목": item.get("title", ""), "링크": item["link"],
                        "수집일": (g or {}).get("수집일", ""), "순위": item.get("rank"),
                        "docId": item.get("docId") or _docid(item["link"]), "비었음": False,
                        "없음": False, "수집방식": _method(g)})
    return out


def search_url(keyword: str) -> str:
    """사람이 눌러서 확인할 통합검색 주소."""
    return ("https://search.naver.com/search.naver?query="
            + urllib.parse.quote(keyword))


# ────────────────────────────────────────────── ① 통합검색 자동 수집 (2026-10-13)
#
# 🔴 search.naver.com 의 robots.txt 는 `User-agent: * / Disallow: /` 다. 이 수집은 그것을
#    따르지 않는다 — **대표님이 2026-10-13 이용약관·차단 위험을 알고 정한 일**이다.
#    그래서 «막히지 않게 피하는 기술»은 하나도 쓰지 않는다. 막히면 막힌 대로 멈춘다.
#      · 쿠키·로그인 없음(기본 opener 는 쿠키를 들고 다니지 않는다)
#      · 프록시 돌리기·브라우저 위장·CAPTCHA 풀기 없음
#      · 정직한 User-Agent — 우리가 누구인지 밝힌다
#      · 하루 상한·무작위 간격, **첫 막힘에서 그날 전체 중단**

TOTAL_URL = "https://search.naver.com/search.naver?where=nexearch&query="

# 🔴 HTTP 헤더는 latin-1 만 실린다 — 한글을 넣으면 urllib 가 `UnicodeEncodeError` 로 죽는다.
#    그래서 «노무사사무소 내부 업무용» 을 영어로 적는다.
BOT_UA = "ChiyuOfficeBot/1.0 (+internal tool of a Korean labor-law office; low volume)"

# 하루(한 번 실행) 상한의 기본값과 천장. 앱 설정이 `CHIYU_KIN_TOTAL_LIMIT` 로 덮는다.
TOTAL_LIMIT_DEFAULT = 40
TOTAL_LIMIT_CEILING = 100

# 검색어 사이 간격(초). 무작위로 뽑는다 — 기계적으로 같은 박자로 두드리지 않는다.
TOTAL_DELAY = (3.0, 6.0)

# 사람이 북마클릿으로 모은 글을 자동 수집의 «빈 결과»가 지우지 못하는 기간.
KEEP_BOOKMARKLET_DAYS = 7

AUTO_STATUS_NAME = "지식iN_통합검색_자동상태.json"

# 막힌 화면을 알아보는 말. 주소(리다이렉트 뒤)와 본문 양쪽에서 본다.
_BLOCK_URL_MARKS = ("captcha", "nid.naver.com", "/sorry", "blocked", "abuse")
_BLOCK_HTML_MARKS = ("captcha", "자동입력 방지", "자동 입력 방지", "비정상적인 검색",
                     "비정상적인 접근", "일시적으로 제한", "보안 절차")
# 정상 검색 결과 화면이라는 표지. 지식iN 칸이 없는 결과 화면과 막힌 화면을 가르는 데 쓴다.
_RESULT_HTML_MARKS = ("main_pack", "api_subject_bx", "네이버 통합검색", "sc_new", "lnb_group")


class Blocked(RuntimeError):
    """네이버가 막았다(403·429·5xx·캡차·이상한 화면). **그날 수집 전체를 멈추는 신호**다."""


def auto_enabled() -> bool:
    """끄는 스위치. `CHIYU_KIN_TOTAL_AUTO=0`(또는 false·off·no)이면 꺼진다. 기본은 켜짐."""
    raw = os.getenv("CHIYU_KIN_TOTAL_AUTO", "").strip().lower()
    return raw not in {"0", "false", "off", "no"}


def total_limit() -> int:
    """한 번 실행에 받는 검색어 수. `CHIYU_KIN_TOTAL_LIMIT`. 못 읽으면 기본값 — 지어내지 않는다."""
    raw = os.getenv("CHIYU_KIN_TOTAL_LIMIT", "").strip()
    try:
        value = int(raw)
    except ValueError:
        return TOTAL_LIMIT_DEFAULT
    if value <= 0:
        return TOTAL_LIMIT_DEFAULT
    return min(value, TOTAL_LIMIT_CEILING)


def status_path() -> Path:
    """자동 수집 상태 파일. 저장소 **옆**에 둔다(시험이 STORE 를 바꾸면 같이 따라간다)."""
    return STORE.with_name(AUTO_STATUS_NAME)


def load_auto_status() -> dict:
    try:
        value = json.loads(status_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _save_auto_status(status: dict) -> None:
    path = status_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(status, ensure_ascii=False, indent=1), encoding="utf-8")
    except OSError:
        pass          # 상태는 보여 주기용이다. 못 써도 수집한 글은 저장소에 있다.


def fetch_total_page(keyword: str, opener=None, timeout: int = 20) -> str:
    """통합검색 첫 페이지 HTML 을 **평범한 GET 한 번**으로 받는다.

    Raises:
        Blocked: 403·429·5xx, 또는 캡차·차단 화면으로 돌려보내졌을 때.
        urllib.error.URLError 등: 네트워크 자체가 안 될 때(막힘과는 다른 사유).
    """
    url = TOTAL_URL + urllib.parse.quote(keyword)
    req = urllib.request.Request(url, headers={
        "User-Agent": BOT_UA, "Accept-Language": "ko", "Accept-Encoding": "gzip"})
    # 기본 opener 에는 쿠키 처리기가 없다 — 쿠키를 받지도 보내지도 않는다.
    op = opener or urllib.request.build_opener()
    try:
        r = op.open(req, timeout=timeout)
    except urllib.error.HTTPError as exc:
        code = int(getattr(exc, "code", 0) or 0)
        if code in (403, 429) or code >= 500:
            raise Blocked(f"HTTP {code}") from exc
        raise Blocked(f"HTTP {code} — 예상하지 못한 응답이라 멈춥니다") from exc
    with r:
        final = str(r.geturl() or "") if hasattr(r, "geturl") else ""
        code = int(getattr(r, "status", 0) or (r.getcode() if hasattr(r, "getcode") else 200) or 200)
        if code in (403, 429) or code >= 500:
            raise Blocked(f"HTTP {code}")
        low = final.lower()
        if final and ("search.naver.com" not in low or any(m in low for m in _BLOCK_URL_MARKS)):
            raise Blocked(f"다른 화면으로 돌려보내졌습니다({final[:80]})")
        raw = r.read()
        if (r.headers.get("Content-Encoding") or "").lower() == "gzip":
            raw = gzip.decompress(raw)
    return raw.decode("utf-8", "replace")


_ANCHOR = re.compile(
    r"<a\b[^>]*?href\s*=\s*([\"'])(?P<href>[^\"']*?kin\.naver\.com/qna/detail[^\"']*)\1[^>]*>(?P<text>.*?)</a\s*>",
    re.S | re.I)
_PLAIN = re.compile(r"https?://(?:m\.)?kin\.naver\.com/qna/detail[^\"'\s<>]*", re.I)
_ESCAPED = re.compile(r"https?:\\/\\/(?:m\.)?kin\.naver\.com\\/qna\\/detail[^\"'\s<>]*", re.I)


def _norm_kin_link(raw: str) -> str:
    """HTML·JSON 에서 꺼낸 글 주소를 한 모양으로. `&amp;`·`\\/`·`\\u0026` 을 풀고 답변 번호를 뗀다."""
    link = raw.replace("\\/", "/").replace("\\u0026", "&").replace("\\u003d", "=").replace("\\u003D", "=")
    link = _html.unescape(link)
    # 따옴표·꺾쇠가 풀려 나왔으면 거기서 주소가 끝난 것이다(`&quot;` 등). 끝에 남은 `\` 도 뗀다.
    link = re.split(r"[\"'<>\s]", link)[0].rstrip("\\")
    if link.startswith("//"):
        link = "https:" + link
    if link.startswith("http://"):
        link = "https://" + link[len("http://"):]
    return _clean(link)


def _anchor_title(text: str) -> str:
    t = re.sub(r"\s+", " ", _strip(text or "")).strip()
    return t[:120]


def parse_total_html(html: str) -> list[dict]:
    """통합검색 HTML 에서 지식iN 글을 **문서 순서대로** 뽑는다. 셀렉터를 쓰지 않는다.

    북마클릿과 같은 원칙이다(`build_kin_collect.BOOKMARKLET`) — 클래스 이름은 자주 바뀌므로
    `kin.naver.com/qna/detail` 링크만 문서 순서로 모은다. 같은 글(docId)은 한 번, 최대
    `TOTAL_PAGE_MAX` 개. 스크립트 안의 JSON(`https:\\/\\/kin.naver.com\\/qna\\/detail...`)에서도
    찾되, 그때는 제목을 모르므로 `''` 로 둔다(뒤에 같은 글의 앵커가 나오면 그 글자를 쓴다).
    """
    hits: list[tuple[int, str, str]] = []          # (위치, 링크, 제목)
    spans: list[tuple[int, int]] = []
    for m in _ANCHOR.finditer(html or ""):
        hits.append((m.start(), _norm_kin_link(m.group("href")), _anchor_title(m.group("text"))))
        spans.append((m.start(), m.end()))

    def inside(pos: int) -> bool:
        return any(a <= pos < b for a, b in spans)

    for pat in (_PLAIN, _ESCAPED):
        for m in pat.finditer(html or ""):
            if not inside(m.start()):
                hits.append((m.start(), _norm_kin_link(m.group(0)), ""))
    hits.sort(key=lambda h: h[0])

    out: list[dict] = []
    by_id: dict[str, dict] = {}
    for _, link, title in hits:
        doc = _docid(link)
        if not doc:
            continue
        if doc in by_id:
            if title and not by_id[doc]["title"]:
                by_id[doc]["title"] = title
            continue
        if len(out) >= TOTAL_PAGE_MAX:
            continue          # 상한 밖이라도 위 줄에서 앞 글의 빈 제목은 채운다
        item = {"rank": len(out) + 1, "title": title, "link": link, "docId": doc}
        by_id[doc] = item
        out.append(item)
    return out


def judge_total_page(html: str) -> dict:
    """받은 화면을 셋으로 가른다 — `ok`(글이 있음) · `empty`(결과 화면인데 지식iN 칸 없음) · `blocked`.

    🔴 «지식iN 칸이 없다»와 «막혔다»를 섞으면 안 된다. 막힌 화면을 «없음»으로 적으면
       저장소가 조용히 비고, «없음»을 막힘으로 적으면 하루 수집이 괜히 멈춘다.
       판정이 애매하면 **막힘** 쪽으로 둔다 — 멈추는 것이 두드리는 것보다 안전하다.
    """
    items = parse_total_html(html)
    if items:
        return {"state": "ok", "items": items, "reason": ""}
    low = (html or "").lower()
    if any(m.lower() in low for m in _BLOCK_HTML_MARKS):
        return {"state": "blocked", "items": [], "reason": "캡차·차단 안내 화면입니다"}
    if any(m.lower() in low for m in _RESULT_HTML_MARKS):
        return {"state": "empty", "items": [], "reason": ""}
    return {"state": "blocked", "items": [],
            "reason": "검색 결과 화면으로 보이지 않습니다(표지도 지식iN 링크도 없음)"}


def _recent(day: str, today: str, days: int) -> bool:
    try:
        then = date.fromisoformat(str(day)[:10])
        now = date.fromisoformat(today)
    except ValueError:
        return False
    return now - then <= timedelta(days=days)


def put_auto(data: dict, keyword: str, items: list[dict], today: str) -> str:
    """자동 수집 한 건을 저장값에 넣는다. 무엇을 했는지 돌려준다: saved · empty · kept.

    🔴 덮어쓰기 규칙
       · 글이 있는 자동 결과는 그 검색어의 값을 **바꾼다**(그 시점의 화면이다).
       · 빈 자동 결과는 **최근 7일 안에 사람이 북마클릿으로 모은 글을 지우지 않는다** —
         봇에게 다른 화면을 보여 줬을 수도 있다. 대신 오늘 확인했다는 표시만 남긴다.
       · 그 밖의 빈 결과는 `items: []`·`없음: true`·수집일로 적는다 — 그래야 다음 날까지
         같은 검색어를 계속 다시 두드리지 않는다.
    """
    if items:
        top = items[0]
        data[keyword] = {"items": items, "title": top["title"], "link": top["link"],
                         "docId": top["docId"], "수집일": today, "수집방식": AUTO}
        return "saved"
    old = data.get(keyword)
    if (_items_of(old) and _method(old) == BOOKMARKLET
            and _recent((old or {}).get("수집일", ""), today, KEEP_BOOKMARKLET_DAYS)):
        old["자동확인일"] = today
        return "kept"
    data[keyword] = {"items": [], "title": "", "link": "", "docId": "", "수집일": today,
                     "수집방식": AUTO, "없음": True}
    return "empty"


def auto_total(keywords: list[str], *, limit: int | None = None,
               delay: tuple[float, float] = TOTAL_DELAY, sleep: Callable[[float], None] = time.sleep,
               opener=None, progress: Callable[[str], None] | None = None) -> dict:
    """통합검색 첫 페이지의 지식iN 글을 **자동으로** 받아 `STORE` 에 합친다(2026-10-13 대표님 결정).

    - 오늘 이미 모은 검색어(자동이든 북마클릿이든)와 기관·서식 검색어(`is_noise`)는 건너뛴다.
    - 남은 것은 **가장 오래 전에 모은 것부터**(안 모은 것이 맨 앞) 상한까지 — 상한이 검색어
      수보다 작아도 날마다 돌아가며 전부 채운다.
    - 검색어 사이 `delay` 범위에서 무작위로 쉰다.
    - **처음 막히는 순간 그날 수집 전체를 멈춘다.** 오늘 이미 막힌 기록이 있으면 아예 부르지 않는다.
    - 상태는 `지식iN_통합검색_자동상태.json` 에 남긴다(화면이 읽는다).

    Returns: {fetched, saved, empty, kept, skipped, blocked, reason, stopped_at, ...}
    """
    say = progress or (lambda m: None)
    today = date.today().isoformat()
    result = {"fetched": 0, "saved": 0, "empty": 0, "kept": 0, "skipped": 0,
              "blocked": False, "reason": "", "stopped_at": None}
    status = {"날짜": today, "시작": datetime.now().isoformat(timespec="seconds"),
              "켜짐": auto_enabled(), "상한": None, "대상": 0,
              "방식": "search.naver.com 첫 페이지 직접 조회 — robots.txt 비허용, 2026-10-13 사무소 결정"}

    def finish() -> dict:
        status.update(result)
        status["끝"] = datetime.now().isoformat(timespec="seconds")
        _save_auto_status(status)
        return result

    if not status["켜짐"]:
        result["reason"] = "자동 수집이 꺼져 있습니다(CHIYU_KIN_TOTAL_AUTO=0). 북마클릿으로 모으십시오."
        say(f"  [건너뜀] {result['reason']}")
        return finish()

    prev = load_auto_status()
    if prev.get("날짜") == today and prev.get("blocked"):
        result.update(blocked=True, stopped_at=prev.get("stopped_at"),
                      reason=f"오늘 이미 막혔습니다({prev.get('reason') or '사유 모름'}) — 내일 다시 시도합니다.")
        say(f"  [건너뜀] {result['reason']}")
        return finish()

    cap = total_limit() if limit is None else max(0, int(limit))
    status["상한"] = cap
    data = load_total()
    todo: list[str] = []
    seen: set[str] = set()
    for raw in keywords:
        q = str(raw or "").strip()
        if not q or q in seen:
            continue
        seen.add(q)
        entry = data.get(q) if isinstance(data.get(q), dict) else {}
        if is_noise(q) or entry.get("수집일") == today or entry.get("자동확인일") == today:
            result["skipped"] += 1
            continue
        todo.append(q)
    # 가장 오래 전에 모은 것부터. 정렬은 안정적이라 같은 날짜끼리는 주어진 순서(우선순위)를 지킨다.
    todo.sort(key=lambda q: str((data.get(q) or {}).get("수집일") or ""))
    batch = todo[:cap]
    result["skipped"] += len(todo) - len(batch)
    status["대상"] = len(batch)

    for i, q in enumerate(batch):
        if i:
            sleep(random.uniform(*delay))
        say(f"  [{i + 1}/{len(batch)}] {q}")
        try:
            page = fetch_total_page(q, opener=opener)
        except Blocked as exc:
            result.update(blocked=True, reason=str(exc), stopped_at=q)
            say(f"      🔴 막혔습니다({exc}) — 오늘 수집을 여기서 멈춥니다.")
            break
        except Exception as exc:  # noqa: BLE001 — 네트워크가 안 되면 다음 검색어도 안 된다
            result.update(reason=f"네트워크 오류로 멈춥니다: {type(exc).__name__}", stopped_at=q)
            say(f"      실패: {type(exc).__name__} — 오늘 수집을 여기서 멈춥니다.")
            break
        result["fetched"] += 1
        verdict = judge_total_page(page)
        if verdict["state"] == "blocked":
            result.update(blocked=True, reason=verdict["reason"], stopped_at=q)
            say(f"      🔴 막혔습니다({verdict['reason']}) — 오늘 수집을 여기서 멈춥니다.")
            break
        # 북마클릿이 그사이 붙여 넣은 것을 덮지 않도록 매번 다시 읽고 바로 쓴다.
        data = load_total()
        did = put_auto(data, q, verdict["items"], today)
        save_total(data)
        result[did] += 1
        say(f"      {len(verdict['items'])}개" if did == "saved"
            else "      첫 페이지에 지식iN 칸 없음" + (" (최근 북마클릿 값을 유지)" if did == "kept" else ""))
    return finish()


# ────────────────────────────────────────────── ② 지식iN 검색 1위

def kin_top(keyword: str, n: int = 3, timeout: int = 20) -> list[dict]:
    """지식iN 내부 검색 상위 n개.

    🔴 썸네일 앵커가 같은 `<li>` 안에 먼저 나오므로 **텍스트가 있는 앵커**만
       제목으로 인정한다. 그러지 않으면 1위 제목이 빈 문자열이 된다(실제로 그랬다).
    """
    url = ("https://kin.naver.com/search/list.naver?query="
           + urllib.parse.quote(keyword))
    req = urllib.request.Request(url, headers={
        "User-Agent": UA, "Accept-Encoding": "gzip",
        "Accept-Language": "ko-KR,ko;q=0.9"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
        if r.headers.get("Content-Encoding") == "gzip":
            raw = gzip.decompress(raw)
    h = raw.decode("utf-8", "replace")
    if '<ul class="basic1">' not in h:
        raise ParseChanged("결과 목록(ul.basic1)을 찾지 못했습니다")
    ul = h.split('<ul class="basic1">', 1)[1].split("</ul>", 1)[0]

    # 🔴 `<li>` 로 자르면 안 된다 (2026-08-26).
    #    네이버가 `<li data-nlog-imp-params='{...}'>` 로 바꿨다. 정확히 `<li>` 만
    #    찾던 코드가 **0건**을 돌려줬고, 수집기는 그걸 "검색 결과 없음"으로 기록해
    #    39개 전부 «비었음» 이 됐다 — **에러 없이 조용히.**
    #
    #    남의 HTML 을 파싱하는 한 이 일은 또 생긴다. 그래서 아래에
    #    "결과 목록은 있는데 한 건도 못 뽑았다" 를 **고장으로 구분**한다.
    조각 = re.split(r"<li[\s>]", ul)[1:]

    out = []
    for li in 조각:
        m = re.search(r'href="(https://kin\.naver\.com/qna/detail\.naver\?[^"]+)"', li)
        if not m:
            continue
        title = ""
        for a in re.finditer(r"<a[^>]*>(.*?)</a>", li, re.S):
            t = _strip(a.group(1))
            if t:
                title = t
                break
        out.append({"docId": _docid(m.group(1)), "제목": title or "(제목 없음)",
                    "링크": _clean(m.group(1))})
        if len(out) >= n:
            break

    # 목록은 있는데 한 건도 못 뽑았다 = **우리 파싱이 깨진 것**이지 결과가 없는 게 아니다.
    if not out and "detail.naver" in ul:
        raise ParseChanged(
            "결과 목록에 글 링크가 있는데 한 건도 뽑지 못했습니다 — "
            "네이버가 HTML 구조를 바꿨을 수 있습니다")
    return out


def kin_rows(keywords: list[str], progress: Callable[[str], None] | None = None,
             delay: float = KIN_DELAY) -> list[dict]:
    import time
    say = progress or (lambda m: None)
    out = []
    for i, q in enumerate(keywords, 1):
        say(f"  [{i}/{len(keywords)}] {q}")
        try:
            top = kin_top(q, n=1)
        except ParseChanged as exc:
            # 🔴 이건 **고장**이다. 조용히 넘기면 화면이 통째로 빈다.
            say(f"      🔴 HTML 구조가 바뀐 것 같습니다: {exc}")
            raise
        except Exception as exc:  # noqa: BLE001
            say(f"      실패: {type(exc).__name__}")
            top = []
        out.append({"검색어": q,
                    "제목": top[0]["제목"] if top else "",
                    "링크": top[0]["링크"] if top else "",
                    "비었음": not top})
        if i < len(keywords):
            time.sleep(delay)
    return out


# ────────────────────────────────────────────── ③ 답변 적은 글

def kin_hits(client, keyword: str, display: int = 50) -> list[dict]:
    """검색 API 가 준 답변 단위 결과를 **글 단위로 접는다.** 답변 수는 거르지 않는다.

    🔴 답변 수를 API 로 세는 법 — `#023` 이 "불가"로 기록했던 것.
       검색 API 는 **답변 단위로** 결과를 준다. 같은 글이 `answerNo` 만 바꿔
       여러 번 나오므로, `docId` 반복 횟수가 곧 그 창 안에서의 답변 수다.

       실측(2026-08-22): `display=30` 과 `display=100` 에서 상위 글의 값이
       같았다. 다만 조회 창 안의 값이므로 **하한**이다.

    🔴 접는 일을 `few_answers` 밖으로 꺼냈다 (2026-09-13, 계약 §15.3).
       답변 대기열은 **답변 수와 무관하게 상위 글 전부**를 받아야 하는데,
       같은 접기 로직을 한 번 더 쓰면 두 곳이 갈라진다 — 한쪽만 고친 날
       화면 두 개가 같은 글에 다른 답변 수를 적게 된다.
    """
    r = client.search("kin", keyword, display=display, sort="sim")
    items = r.get("items") or []
    cnt = collections.Counter()
    meta = {}
    order = []
    for it in items:
        d = _docid(it.get("link", ""))
        if not d:
            continue
        cnt[d] += 1
        if d not in meta:
            meta[d] = {"제목": _strip(it.get("title", "")),
                       "링크": _clean(it.get("link", ""))}
            order.append(d)
    return [{"docId": d, "답변수": cnt[d], **meta[d]} for d in order]


def few_answers(client, keyword: str, display: int = 50,
                max_answers: int | None = None) -> list[dict]:
    """답변이 `max_answers` 이하인 글. 안 주면 **사무소가 정한 기준**을 쓴다.

    접기는 `kin_hits` 가 한다 — 여기서는 «적다»의 기준만 적용한다.
    """
    if max_answers is None:
        from . import adpush
        max_answers = adpush.kin_few_answer_max()
    return [row for row in kin_hits(client, keyword, display=display)
            if row["답변수"] <= max_answers]


def few_rows(client, keywords: list[str], per_keyword: int = 2,
             progress: Callable[[str], None] | None = None,
             max_answers: int | None = None) -> list[dict]:
    """🔴 `per_keyword` 는 «검색어당 담을 글 수» 이고 `max_answers` 는 «답변 몇 개
       이하를 적다고 볼 것인가» 다. 둘 다 2 였어서 헷갈리기 쉬웠다 — 다른 값이다."""
    say = progress or (lambda m: None)
    out = []
    for i, q in enumerate(keywords, 1):
        say(f"  [{i}/{len(keywords)}] {q}")
        try:
            got = few_answers(client, q, max_answers=max_answers)[:per_keyword]
        except Exception as exc:  # noqa: BLE001
            say(f"      실패: {type(exc).__name__}")
            got = []
        for g in got:
            out.append({"검색어": q, **g})
    return out


# ────────────────────────────────────────────── 겹침

def overlap(total: list[dict], kin: list[dict], few: list[dict]) -> list[dict]:
    """세 목록에 함께 오른 글. **1순위다.**

    ①·②가 재는 '노출'과 ③이 재는 '내 답변이 보일 가능성'이 동시에 성립하는
    자리이기 때문이다. 겹치는 것이 없으면 없다고 말한다 — 억지로 채우지 않는다.
    """
    t = {r["docId"]: r for r in total if not r["비었음"] and r.get("docId")}
    k = {_docid(r["링크"]): r for r in kin if r.get("링크")}
    f = {r["docId"]: r for r in few}

    out = []
    for d in set(t) | set(k):
        표 = []
        if d in t:
            표.append(TOTAL)
        if d in k:
            표.append(KIN)
        if d in f:
            표.append(FEW)
        if len(표) < 2:
            continue
        src = t.get(d) or k.get(d) or f.get(d)
        out.append({
            "docId": d,
            "검색어": src.get("검색어", ""),
            "제목": src.get("제목") or src.get("title", ""),
            "링크": src.get("링크") or src.get("link", ""),
            "표시": 표,
            "답변수": f.get(d, {}).get("답변수"),
        })
    # 셋 다 걸린 것 먼저, 그다음 답변 적은 순
    out.sort(key=lambda r: (-len(r["표시"]), r.get("답변수") or 99))
    return out


def summary(total: list[dict], kin: list[dict], few: list[dict],
            over: list[dict]) -> dict:
    모은_검색어 = {r["검색어"] for r in total if not r["비었음"]}
    전체_검색어 = {r["검색어"] for r in total}
    # 받아 봤더니 지식iN 칸이 없던 검색어. «확인 대기»에서 뺀다 — 이미 확인했다.
    없음_검색어 = {r["검색어"] for r in total if r.get("없음")}
    모음 = len(모은_검색어)
    return {
        "검색어": len(전체_검색어),
        "통합검색_모음": 모음,
        "통합검색_글수": sum(1 for r in total if not r["비었음"]),
        "통합검색_비었음": len(전체_검색어) - 모음 - len(없음_검색어 - 모은_검색어),
        "통합검색_없음": len(없음_검색어 - 모은_검색어),
        "통합검색_자동": len({r["검색어"] for r in total
                            if not r["비었음"] and r.get("수집방식") == AUTO}),
        "지식iN_모음": sum(1 for r in kin if not r["비었음"]),
        "답변적은글": len(few),
        "겹침": len(over),
        "셋다": sum(1 for r in over if len(r["표시"]) == 3),
    }
