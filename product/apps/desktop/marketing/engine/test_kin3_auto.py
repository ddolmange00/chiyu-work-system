"""통합검색 첫 페이지 지식iN 자동 수집 시험 — **네트워크 없이** 돈다(가짜 opener 만 쓴다).

    python -I test_kin3_auto.py

파서(문서 순서·JSON 이스케이프·&amp;·같은 글·답변 번호·10개 상한), «지식iN 칸 없음»과 «막힘»의
구분, 첫 403·429·캡차에서 멈추기, 상한, 간격(가짜 sleep), 오늘 이미 모은 검색어 건너뛰기,
끄는 스위치, 덮어쓰기 규칙만 본다. 실제 네이버 화면은 이 시험이 보지 못한다.
"""
from __future__ import annotations

import gzip
import io
import json
import os
import sys
import tempfile
import unittest
import urllib.error
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from chiyu import kin3  # noqa: E402


def link(doc: int, extra: str = "", amp: str = "&") -> str:
    return f"https://kin.naver.com/qna/detail.naver?d1id=7{amp}dirId=70{amp}docId={doc}{extra}"


def result_page(body: str) -> str:
    """정상 통합검색 화면의 껍데기. 표지(`main_pack`)가 있다."""
    return f'<html><head><title>산재 : 네이버 통합검색</title></head><body><div id="main_pack">{body}</div></body></html>'


class FakeResponse:
    def __init__(self, body: str, *, status: int = 200, url: str = "", gz: bool = False):
        raw = body.encode("utf-8")
        self._raw = gzip.compress(raw) if gz else raw
        self.status = status
        self._url = url
        self.headers = {"Content-Encoding": "gzip"} if gz else {}

    def read(self) -> bytes:
        return self._raw

    def geturl(self) -> str:
        return self._url

    def __enter__(self):
        return self

    def __exit__(self, *exc) -> None:
        return None


class FakeOpener:
    """차례로 응답을 내놓는다. 항목이 int 면 그 코드의 HTTPError 를 던진다."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.requests = []

    def open(self, req, timeout=None):
        self.requests.append(req)
        answer = self.answers.pop(0) if self.answers else result_page("")
        if isinstance(answer, int):
            raise urllib.error.HTTPError(req.full_url, answer, "err", {}, io.BytesIO(b""))
        if isinstance(answer, FakeResponse):
            return answer
        return FakeResponse(answer, url=req.full_url)


class Base(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.old = kin3.STORE
        kin3.STORE = Path(self.dir.name) / "지식iN_통합검색_1위.json"
        self.env = {k: os.environ.get(k) for k in ("CHIYU_KIN_TOTAL_AUTO", "CHIYU_KIN_TOTAL_LIMIT")}
        for k in self.env:
            os.environ.pop(k, None)
        self.today = date.today().isoformat()
        self.sleeps: list[float] = []

    def tearDown(self) -> None:
        kin3.STORE = self.old
        for k, v in self.env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.dir.cleanup()

    def run_auto(self, keywords, opener, **kw):
        return kin3.auto_total(keywords, opener=opener, sleep=self.sleeps.append, **kw)


class ParserTest(Base):
    def test_document_order_amp_answerno_and_escaped_json(self) -> None:
        html = result_page(
            f'<script>var d={{"u":"https:\\/\\/kin.naver.com\\/qna\\/detail.naver?d1id=7\\u0026docId=301"}}</script>'
            f'<a href="{link(101, "&amp;answerNo=3", amp="&amp;")}"><span>산재  <b>불승인</b>\n 질문</span></a>'
            f'<a href="{link(102)}"><img src="x"></a>'          # 썸네일(글자 없음)
            f'<a href="{link(102, "&answerNo=9")}">둘째 &amp; 글</a>'
            f'<a href="{link(101)}">같은 글 다시</a>')
        items = kin3.parse_total_html(html)
        self.assertEqual([(i["rank"], i["docId"]) for i in items], [(1, "301"), (2, "101"), (3, "102")])
        self.assertEqual(items[0]["title"], "")                       # 이스케이프된 주소만 있으면 제목은 비운다
        self.assertEqual(items[0]["link"], "https://kin.naver.com/qna/detail.naver?d1id=7&docId=301")
        self.assertEqual(items[1]["title"], "산재 불승인 질문")         # 태그 제거·공백 접기
        self.assertNotIn("answerNo", items[1]["link"])
        self.assertNotIn("&amp;", items[1]["link"])
        self.assertEqual(items[2]["title"], "둘째 & 글")               # 썸네일 뒤 글자 있는 앵커가 제목을 채운다

    def test_cap_at_ten_and_long_title(self) -> None:
        body = "".join(f'<a href="{link(500 + i)}">{"가" * 200 if i == 0 else f"글{i}"}</a>' for i in range(14))
        items = kin3.parse_total_html(result_page(body))
        self.assertEqual(len(items), kin3.TOTAL_PAGE_MAX)
        self.assertEqual(items[-1]["docId"], "509")
        self.assertEqual(len(items[0]["title"]), 120)

    def test_other_links_ignored(self) -> None:
        html = result_page('<a href="https://kin.naver.com/search/list.naver?query=x">더보기</a>'
                           '<a href="https://blog.naver.com/a/1">블로그</a>')
        self.assertEqual(kin3.parse_total_html(html), [])

    def test_empty_vs_blocked(self) -> None:
        self.assertEqual(kin3.judge_total_page(result_page("<p>블로그만</p>"))["state"], "empty")
        self.assertEqual(kin3.judge_total_page(result_page(f'<a href="{link(1)}">글</a>'))["state"], "ok")
        self.assertEqual(kin3.judge_total_page("<html><body>자동입력 방지 문자를 입력해 주세요</body></html>")["state"],
                         "blocked")
        self.assertEqual(kin3.judge_total_page("<html><body>hello</body></html>")["state"], "blocked")
        self.assertEqual(kin3.judge_total_page("")["state"], "blocked")


class FetchTest(Base):
    def test_honest_headers_no_cookie_and_gzip(self) -> None:
        opener = FakeOpener(FakeResponse(result_page(f'<a href="{link(7)}">글</a>'), gz=True))
        html = kin3.fetch_total_page("산재 불승인", opener=opener)
        self.assertIn("docId=7", html)
        req = opener.requests[0]
        self.assertTrue(req.full_url.startswith("https://search.naver.com/search.naver?where=nexearch&query="))
        self.assertIn("%EC%82%B0%EC%9E%AC", req.full_url)              # 「산재」 URL 인코딩
        headers = {k.lower(): v for k, v in req.header_items()}
        self.assertIn("ChiyuOfficeBot", headers["user-agent"])
        headers["user-agent"].encode("latin-1")                         # 헤더에 실릴 수 있어야 한다
        self.assertEqual(headers["accept-language"], "ko")
        self.assertNotIn("cookie", headers)

    def test_http_errors_and_captcha_redirect_are_blocked(self) -> None:
        for code in (403, 429, 500, 503):
            with self.assertRaises(kin3.Blocked):
                kin3.fetch_total_page("x", opener=FakeOpener(code))
        captcha = FakeResponse("<html></html>", url="https://search.naver.com/captcha?x=1")
        with self.assertRaises(kin3.Blocked):
            kin3.fetch_total_page("x", opener=FakeOpener(captcha))
        moved = FakeResponse("<html></html>", url="https://nid.naver.com/login")
        with self.assertRaises(kin3.Blocked):
            kin3.fetch_total_page("x", opener=FakeOpener(moved))


class AutoTest(Base):
    def test_saves_items_and_empty_with_method(self) -> None:
        opener = FakeOpener(result_page(f'<a href="{link(1)}">하나</a><a href="{link(2)}">둘</a>'),
                            result_page("<p>지식iN 없음</p>"))
        r = self.run_auto(["가", "나"], opener)
        self.assertEqual((r["fetched"], r["saved"], r["empty"], r["blocked"]), (2, 1, 1, False))
        data = kin3.load_total()
        self.assertEqual(data["가"]["수집방식"], kin3.AUTO)
        self.assertEqual([i["docId"] for i in data["가"]["items"]], ["1", "2"])
        self.assertEqual((data["나"]["items"], data["나"]["없음"], data["나"]["수집일"]), ([], True, self.today))
        rows = kin3.total_rows(["가", "나", "다"])
        self.assertEqual([(r["검색어"], r["수집방식"], r["없음"], r["비었음"]) for r in rows],
                         [("가", "자동", False, False), ("가", "자동", False, False),
                          ("나", "자동", True, True), ("다", "", False, True)])
        s = kin3.summary(rows, [], [], [])
        # «지식iN 칸 없음»은 확인을 마친 것이라 확인 대기에서 빠진다.
        self.assertEqual((s["통합검색_모음"], s["통합검색_비었음"], s["통합검색_없음"], s["통합검색_자동"]), (1, 1, 1, 1))
        status = json.loads(kin3.status_path().read_text(encoding="utf-8"))
        self.assertEqual((status["날짜"], status["saved"], status["empty"], status["blocked"]), (self.today, 1, 1, False))

    def test_stop_on_first_403_and_not_again_today(self) -> None:
        opener = FakeOpener(result_page(f'<a href="{link(1)}">하나</a>'), 403, result_page(f'<a href="{link(3)}">셋</a>'))
        r = self.run_auto(["가", "나", "다"], opener)
        self.assertEqual((r["fetched"], r["saved"], r["blocked"], r["stopped_at"]), (1, 1, True, "나"))
        self.assertEqual(len(opener.requests), 2)                      # 「다」는 부르지 않았다
        self.assertIn("403", r["reason"])
        again = FakeOpener(result_page(f'<a href="{link(3)}">셋</a>'))
        r2 = self.run_auto(["다"], again)
        self.assertTrue(r2["blocked"])
        self.assertEqual(again.requests, [])                           # 오늘 이미 막혔다 — 다시 두드리지 않는다

    def test_stop_on_429_and_captcha_page(self) -> None:
        opener = FakeOpener(429, result_page(""))
        r = self.run_auto(["가", "나"], opener)
        self.assertEqual((r["fetched"], r["blocked"], r["stopped_at"], len(opener.requests)), (0, True, "가", 1))
        kin3.status_path().unlink()
        captcha = FakeOpener("<html><body>보안 절차 — 자동입력 방지</body></html>", result_page(""))
        r = self.run_auto(["다", "라"], captcha)
        self.assertEqual((r["fetched"], r["blocked"], r["stopped_at"], len(captcha.requests)), (1, True, "다", 1))
        self.assertNotIn("다", kin3.load_total())                       # 막힌 화면을 «없음»으로 적지 않는다

    def test_limit_delay_and_oldest_first(self) -> None:
        old = (date.today() - timedelta(days=3)).isoformat()
        older = (date.today() - timedelta(days=9)).isoformat()
        kin3.save_total({"가": {"items": [{"rank": 1, "title": "t", "link": link(9), "docId": "9"}], "수집일": old,
                                "수집방식": "자동"},
                         "나": {"items": [], "없음": True, "수집일": older, "수집방식": "자동"}})
        opener = FakeOpener(*[result_page("") for _ in range(5)])
        r = self.run_auto(["가", "나", "다", "라", "마"], opener, limit=4, delay=(3.0, 6.0))
        self.assertEqual((r["fetched"], r["skipped"]), (4, 1))
        asked = [req.full_url.rsplit("=", 1)[1] for req in opener.requests]
        import urllib.parse
        # 안 모은 것(다·라·마)이 먼저, 그다음 가장 오래 전에 모은 것(나). 「가」는 상한 밖.
        self.assertEqual([urllib.parse.unquote(a) for a in asked], ["다", "라", "마", "나"])
        self.assertEqual(len(self.sleeps), 3)                          # 첫 검색어 앞에서는 쉬지 않는다
        self.assertTrue(all(3.0 <= s <= 6.0 for s in self.sleeps))

    def test_env_limit(self) -> None:
        os.environ["CHIYU_KIN_TOTAL_LIMIT"] = "2"
        self.assertEqual(kin3.total_limit(), 2)
        os.environ["CHIYU_KIN_TOTAL_LIMIT"] = "abc"
        self.assertEqual(kin3.total_limit(), kin3.TOTAL_LIMIT_DEFAULT)
        os.environ["CHIYU_KIN_TOTAL_LIMIT"] = "100000"
        self.assertEqual(kin3.total_limit(), kin3.TOTAL_LIMIT_CEILING)
        os.environ["CHIYU_KIN_TOTAL_LIMIT"] = "1"
        opener = FakeOpener(result_page(""), result_page(""))
        r = self.run_auto(["가", "나"], opener)
        self.assertEqual((r["fetched"], r["skipped"]), (1, 1))

    def test_skip_today_and_noise(self) -> None:
        kin3.merge_total(f"가\t사람이 모은 글\t{link(5)}\t1")           # 오늘 북마클릿으로 모음
        opener = FakeOpener(result_page(""))
        r = self.run_auto(["가", "근로복지공단 전화번호", "나"], opener)
        self.assertEqual((r["fetched"], r["skipped"]), (1, 2))
        self.assertEqual(kin3.load_total()["가"]["수집방식"], kin3.BOOKMARKLET)
        # 같은 날 다시 돌면 「나」도 오늘 모은 것이라 건너뛴다.
        again = FakeOpener()
        self.assertEqual(self.run_auto(["가", "나"], again)["skipped"], 2)
        self.assertEqual(again.requests, [])

    def test_kill_switch(self) -> None:
        os.environ["CHIYU_KIN_TOTAL_AUTO"] = "0"
        opener = FakeOpener(result_page(f'<a href="{link(1)}">하나</a>'))
        r = self.run_auto(["가"], opener)
        self.assertEqual((r["fetched"], r["blocked"]), (0, False))
        self.assertIn("꺼져", r["reason"])
        self.assertEqual(opener.requests, [])
        self.assertFalse(json.loads(kin3.status_path().read_text(encoding="utf-8"))["켜짐"])


class OverwriteTest(Base):
    def bookmarklet(self, keyword: str, days_ago: int, doc: int) -> None:
        kin3.merge_total(f"{keyword}\t사람 글\t{link(doc)}\t1")
        data = kin3.load_total()
        data[keyword]["수집일"] = (date.today() - timedelta(days=days_ago)).isoformat()
        kin3.save_total(data)

    def test_empty_auto_keeps_recent_bookmarklet(self) -> None:
        self.bookmarklet("가", 3, 11)
        r = self.run_auto(["가"], FakeOpener(result_page("")))
        self.assertEqual((r["kept"], r["empty"]), (1, 0))
        entry = kin3.load_total()["가"]
        self.assertEqual((entry["docId"], entry["수집방식"], entry["자동확인일"]), ("11", "북마클릿", self.today))
        # 오늘 확인했으므로 같은 날 다시 두드리지 않는다.
        again = FakeOpener()
        self.run_auto(["가"], again)
        self.assertEqual(again.requests, [])

    def test_empty_auto_replaces_old_bookmarklet(self) -> None:
        self.bookmarklet("가", 10, 11)
        r = self.run_auto(["가"], FakeOpener(result_page("")))
        self.assertEqual(r["empty"], 1)
        entry = kin3.load_total()["가"]
        self.assertEqual((entry["items"], entry["없음"], entry["수집방식"]), ([], True, "자동"))

    def test_auto_items_replace_bookmarklet(self) -> None:
        self.bookmarklet("가", 1, 11)
        r = self.run_auto(["가"], FakeOpener(result_page(f'<a href="{link(22)}">새 글</a>')))
        self.assertEqual(r["saved"], 1)
        entry = kin3.load_total()["가"]
        self.assertEqual((entry["docId"], entry["수집방식"], entry["수집일"]), ("22", "자동", self.today))

    def test_bookmarklet_still_works_and_is_marked(self) -> None:
        data, added, _ = kin3.merge_total(f"가\t글\t{link(1)}\t1\n가\t글2\t{link(2)}\t2")
        self.assertEqual((added, data["가"]["수집방식"]), (2, "북마클릿"))
        self.assertEqual({r["수집방식"] for r in kin3.total_rows(["가"])}, {"북마클릿"})


if __name__ == "__main__":
    unittest.main(verbosity=2)
