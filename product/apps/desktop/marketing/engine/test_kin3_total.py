"""통합검색 첫 페이지 지식iN 글 저장·읽기 시험 — 네트워크 없이 돈다.

    python -I test_kin3_total.py

북마클릿이 복사한 줄(검색어·제목·링크·순위)을 합치고, 행으로 풀고, 세 부류 겹침을 보는 규칙만 본다.
"""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from chiyu import kin3  # noqa: E402


def link(doc: int, extra: str = "") -> str:
    return f"https://kin.naver.com/qna/detail.naver?d1id=7&dirId=70&docId={doc}{extra}"


class TotalPageTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.old = kin3.STORE
        kin3.STORE = Path(self.dir.name) / "지식iN_통합검색_1위.json"

    def tearDown(self) -> None:
        kin3.STORE = self.old
        self.dir.cleanup()

    def test_page_items_replace_earlier_capture(self) -> None:
        kin3.merge_total("\n".join([
            f"산재\t첫 글\t{link(1)}\t1", f"산재\t둘째 글\t{link(2, '&answerNo=4')}\t2", f"산재\t셋째\t{link(3)}\t3"]))
        data, added, skipped = kin3.merge_total(f"산재\t새 첫 글\t{link(9)}\t1\n산재\t새 둘째\t{link(8)}\t2")
        self.assertEqual((added, skipped), (2, 0))
        rows = kin3.total_rows(["산재"])
        # 이번에 붙여 넣은 화면이 그 검색어의 현재 첫 페이지다 — 예전 목록과 섞지 않는다.
        self.assertEqual([(r["순위"], r["docId"]) for r in rows], [(1, "9"), (2, "8")])
        self.assertEqual(data["산재"]["docId"], "9")   # 예전 읽기 코드를 위한 평평한 칸

    def test_dedupe_cap_and_bad_lines(self) -> None:
        lines = [f"검색\t글{i}\t{link(100 + i)}\t{i + 1}" for i in range(14)]
        lines += [f"검색\t글0 다른 답변\t{link(100, '&answerNo=7')}\t99",        # 같은 글
                  "검색\t제목만",                                                # 열 부족
                  f"검색\t다른 사이트\thttps://example.com/x\t1"]                 # 지식iN 링크가 아님
        _, added, skipped = kin3.merge_total("\n".join(lines))
        self.assertEqual(added, kin3.TOTAL_PAGE_MAX)
        self.assertEqual(skipped, 4 + 3)   # 상한 밖 4 + 같은 글·열 부족·다른 사이트
        self.assertEqual(len(kin3.total_rows(["검색"])), kin3.TOTAL_PAGE_MAX)

    def test_legacy_single_entry_reads_as_first_page(self) -> None:
        kin3.STORE.write_text(json.dumps({"예전": {"title": "옛 1위", "link": link(5), "docId": "5", "수집일": "2026-08-20"}},
                                         ensure_ascii=False), encoding="utf-8")
        rows = kin3.total_rows(["예전", "없음"])
        self.assertEqual([(r["검색어"], r["순위"], r["비었음"]) for r in rows], [("예전", 1, False), ("없음", None, True)])

    def test_summary_counts_keywords_and_posts_separately(self) -> None:
        kin3.merge_total(f"가\t글1\t{link(1)}\t1\n가\t글2\t{link(2)}\t2\n나\t글3\t{link(3)}\t1")
        total = kin3.total_rows(["가", "나", "다"])
        kin = [{"링크": link(2), "검색어": "가", "제목": "글2", "비었음": False}]
        few = [{"docId": "2", "답변수": 1, "검색어": "가", "제목": "글2", "링크": link(2)}]
        over = kin3.overlap(total, kin, few)
        # 첫 페이지의 둘째 글도 겹침 후보가 된다(전에는 1위 한 건만 봤다).
        self.assertEqual([(r["docId"], len(r["표시"])) for r in over], [("2", 3)])
        s = kin3.summary(total, kin, few, over)
        self.assertEqual((s["검색어"], s["통합검색_모음"], s["통합검색_글수"], s["통합검색_비었음"]), (3, 2, 3, 1))


if __name__ == "__main__":
    unittest.main(verbosity=2)
