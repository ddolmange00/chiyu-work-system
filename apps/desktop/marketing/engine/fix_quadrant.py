"""이미 생성된 리포트의 사분면 판정만 다시 계산한다.

수집·CPC·블로그 문서수는 이미 파일에 들어 있으므로 23분짜리 재실행이 필요 없다.
divergence.attach() 의 판정 규칙만 바뀌었기 때문이다.

고친 것: 노출광고수 0 = 시장 신호 없음 -> 판정 제외.
(이전에는 동점 평균 순위 때문에 광고 0개짜리가 '광고 高'로 뒤집혀 있었다)
"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

import openpyxl
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from chiyu import divergence, report  # noqa: E402
from chiyu.paths import output_dir  # noqa: E402

ROOT = Path(__file__).resolve().parent
ARCHIVE = output_dir()
SRC = max(ARCHIVE.glob("키워드발굴_*.xlsx"), default=ARCHIVE / "키워드발굴_미수집.xlsx")

RECALC = ("추천키워드", "질병롱테일")
DROP = ["블로그문서수", "광고축기준", "광고백분위", "블로그백분위", "괴리도", "사분면"]


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if not SRC.exists():
        print(f"리포트가 없습니다: {SRC}")
        return 2

    backup = SRC.with_name(SRC.stem + "_사분면수정전.xlsx")
    if not backup.exists():
        shutil.copy2(SRC, backup)
        print(f"백업: {backup.name}")

    sheets = pd.read_excel(SRC, sheet_name=None)
    print(f"시트 {len(sheets)}개 로드")

    counts: dict[str, int | None] = {}
    for name in RECALC:
        d = sheets.get(name)
        if d is not None and "블로그문서수" in d.columns:
            counts.update(dict(zip(d["키워드"], d["블로그문서수"])))
    print(f"기존 블로그 문서수 {len(counts):,}개 재사용 (API 재호출 없음)")

    summary_rows = None
    for name in RECALC:
        d = sheets.get(name)
        if d is None or d.empty:
            continue
        before = d["사분면"].value_counts().to_dict() if "사분면" in d else {}
        base = d.drop(columns=[c for c in DROP if c in d.columns])
        fixed = divergence.attach(base, counts)
        sheets[name] = fixed
        after = fixed["사분면"].replace("", "(판정제외)").value_counts().to_dict()
        print(f"\n[{name}] {len(fixed):,}행")
        print(f"  이전: {before}")
        print(f"  이후: {after}")
        if name == "추천키워드":
            summary_rows = divergence.summary_rows(fixed)

    # 요약 시트의 괴리 블록을 갈아끼운다.
    if summary_rows and "요약" in sheets:
        s = sheets["요약"]
        mark = "── 광고-블로그 괴리 (주력 채널 경쟁도) ──"
        idx = s.index[s["항목"] == mark]
        if len(idx):
            s = s.iloc[: idx[0] - 1]
        sheets["요약"] = pd.concat(
            [s, pd.DataFrame(summary_rows, columns=["항목", "값"])], ignore_index=True
        )

    order = [n for n in report.SHEET_ORDER if n in sheets]
    order += [n for n in sheets if n not in order]
    with pd.ExcelWriter(SRC, engine="openpyxl") as w:
        for name in order:
            sheets[name].to_excel(w, sheet_name=name, index=False)
        book = w.book
        for name in book.sheetnames:
            report._style_sheet(book[name], grade_colors=(name in report.GRADED_SHEETS))
    print(f"\n저장: {SRC}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
