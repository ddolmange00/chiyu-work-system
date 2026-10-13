"""지식iN 검색 API(공식 검색 API — API HUB) 수집 시험 — **네트워크 없이** 돈다(가짜 클라이언트만 쓴다).

    python -I test_kin_search_api.py

total·상위 글 읽기, 이미 산 응답 재사용(추가 호출 0), 보관 시간, 하루 상한, 날짜순 상한,
키가 없을 때의 기록만 본다. 실제 API 응답은 이 시험이 보지 못한다.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from chiyu import kin3, kin_search_api  # noqa: E402
from chiyu.naverhub import HubError  # noqa: E402


def item(doc: int, answer: int = 1, title: str = "") -> dict:
    return {"title": title or f"<b>질문</b> {doc}",
            "link": f"https://kin.naver.com/qna/detail.naver?d1id=7&dirId=70&docId={doc}&answerNo={answer}",
            "description": f"설명 &amp; {doc}"}


class FakeHub:
    """`NaverHubClient.search` 와 같은 모양. 부른 것을 적어 둔다."""

    def __init__(self, total: int = 1234, fail: dict | None = None):
        self.total = total
        self.fail = fail or {}
        self.calls: list[tuple] = []

    def search(self, kind, query, display=1, start=1, sort="sim"):
        self.calls.append((kind, query, display, sort))
        if (query, sort) in self.fail:
            raise HubError(self.fail[(query, sort)], "거절")
        if sort == "date":
            return {"total": self.total, "items": [item(999, title="새 질문")]}
        # 같은 글이 답변마다 반복된다(답변 단위 결과).
        rows = [item(1, 1), item(1, 2), item(2, 1)] + [item(100 + i) for i in range(20)]
        return {"total": self.total, "items": rows[:display]}


class SearchApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.old_env = {k: os.environ.get(k) for k in ("OUTPUT_DIR", "CHIYU_KIN_SEARCH_DATE_LIMIT")}
        os.environ["OUTPUT_DIR"] = self.dir.name
        os.environ.pop("CHIYU_KIN_SEARCH_DATE_LIMIT", None)
        self.now = datetime(2026, 10, 13, 2, 0)

    def tearDown(self) -> None:
        for k, v in self.old_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.dir.cleanup()

    def collect(self, client, keywords, **kw):
        kw.setdefault("cache_hours", 24)
        kw.setdefault("per_day", 300)
        kw.setdefault("now", self.now)
        return kin_search_api.collect(client, keywords, **kw)

    def stored(self) -> dict:
        return json.loads(kin_search_api.store_path().read_text(encoding="utf-8"))

    def test_total_and_top_items_parsed(self) -> None:
        hub = FakeHub(total=4321)
        out = self.collect(hub, ["산재 불승인"], date_cap=0)
        self.assertEqual((out["호출"], out["재사용"]), (1, 0))
        self.assertEqual(hub.calls, [("kin", "산재 불승인", 10, "sim")])
        e = self.stored()["검색어별"]["산재 불승인"]
        self.assertEqual(e["total"], 4321)
        self.assertEqual([(i["rank"], i["docId"], i["답변수"]) for i in e["상위글"][:3]],
                         [(1, "1", 2), (2, "2", 1), (3, "100", 1)])
        top = e["상위글"][0]
        self.assertEqual(top["title"], "질문 1")                         # 태그 제거
        self.assertNotIn("answerNo", top["link"])
        self.assertEqual(top["description"], "설명 & 1")
        self.assertLessEqual(len(e["상위글"]), kin_search_api.TOP_N)
        self.assertIsNone(e["최신글"])                                   # 날짜순은 껐다
        self.assertEqual(e["수집일"], "2026-10-13")

    def test_reuses_recorded_kin3_response_without_calls(self) -> None:
        hub = kin_search_api.Recorder(FakeHub(total=77))
        kin3.few_answers(hub, "산재", display=50, max_answers=5)          # 3부류 ③이 부르는 것과 같은 호출
        before = len(hub.client.calls)
        out = self.collect(hub, ["산재"], date_cap=0)
        self.assertEqual((out["재사용"], out["호출"]), (1, 0))
        self.assertEqual(len(hub.client.calls), before)                  # 추가 호출 없음
        e = self.stored()["검색어별"]["산재"]
        self.assertEqual(e["total"], 77)
        self.assertEqual(len(e["상위글"]), 10)                           # display=50 응답에서 글 10개

    def test_date_sort_optional_and_capped(self) -> None:
        hub = FakeHub()
        self.collect(hub, ["가", "나", "다"], date_cap=2)
        dated = [c for c in hub.calls if c[3] == "date"]
        self.assertEqual(len(dated), 2)
        e = self.stored()["검색어별"]
        self.assertEqual(e["가"]["최신글"]["docId"], "999")
        self.assertNotIn("date", e["가"]["최신글"])                      # API 가 주지 않는 날짜를 지어내지 않는다
        self.assertIsNone(e["다"]["최신글"])
        os.environ["CHIYU_KIN_SEARCH_DATE_LIMIT"] = "0"
        self.assertEqual(kin_search_api.date_limit(), 0)

    def test_cache_within_hours(self) -> None:
        hub = FakeHub()
        self.collect(hub, ["가"], date_cap=1)
        n = len(hub.calls)
        out = self.collect(hub, ["가"], date_cap=1, now=self.now + timedelta(hours=5))
        self.assertEqual((out["보관"], out["호출"], len(hub.calls)), (1, 0, n))
        out = self.collect(hub, ["가"], date_cap=1, now=self.now + timedelta(hours=25))
        self.assertEqual(out["호출"], 2)                                 # 보관이 낡으면 다시 산다

    def test_daily_cap_respected_and_counted_per_day(self) -> None:
        hub = FakeHub()
        out = self.collect(hub, ["가", "나", "다", "라"], per_day=3, date_cap=0)
        self.assertEqual((out["호출"], out["상한초과"]), (3, 1))
        self.assertEqual(len(hub.calls), 3)
        self.assertEqual(self.stored()["조회"]["2026-10-13"], 3)
        # 같은 날 다시 돌아도 상한을 넘지 않는다(보관 안 된 「라」도 못 산다).
        out = self.collect(hub, ["라"], per_day=3, date_cap=0, now=self.now + timedelta(hours=1))
        self.assertEqual((out["호출"], out["상한초과"]), (0, 1))
        self.assertEqual(len(hub.calls), 3)
        # 다음 날은 새로 센다.
        out = self.collect(hub, ["라"], per_day=3, date_cap=0, now=self.now + timedelta(days=1))
        self.assertEqual(out["호출"], 1)

    def test_date_calls_share_daily_cap(self) -> None:
        hub = FakeHub()
        out = self.collect(hub, ["가", "나"], per_day=3, date_cap=5)
        self.assertEqual(out["호출"], 3)                                 # 가(sim·date) + 나(sim) — 나의 date 는 상한
        self.assertEqual(len(hub.calls), 3)

    def test_auth_error_stops_remaining(self) -> None:
        hub = FakeHub(fail={("가", "sim"): 401})
        out = self.collect(hub, ["가", "나"], date_cap=0)
        self.assertEqual((out["오류"], out["호출"]), (1, 1))
        self.assertIn("401", out["사유"])
        self.assertNotIn("가", self.stored()["검색어별"])               # 실패한 검색어에 숫자를 만들지 않는다

    def test_missing_key_path(self) -> None:
        kin_search_api.record_missing_key("NCP_APIGW_API_KEY_ID 없음")
        f = kin_search_api.facts(["가"])
        self.assertTrue(f["키없음"])
        self.assertFalse(f["available"])
        self.assertIn(kin_search_api.NO_KEY, f["사유"])
        self.assertEqual(f["검색어별"], [])
        # 키를 넣고 다시 모으면 표시가 풀린다.
        self.collect(FakeHub(), ["가"], date_cap=0)
        f = kin_search_api.facts(["가"])
        self.assertFalse(f["키없음"])
        self.assertEqual(f["검색어별"][0]["total"], 1234)

    def test_facts_when_never_collected(self) -> None:
        f = kin_search_api.facts()
        self.assertEqual((f["available"], f["키없음"]), (False, False))
        self.assertIn("모은 적이 없습니다", f["사유"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
