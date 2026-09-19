"""#011 — 통합 대시보드 워크북 생성.

왜 통합하는가
    지금 파일이 둘로 나뉘어 있다.
      · 키워드 리포트   = 무엇을 할지 (도구가 자동 생성)
      · 지표정의서 대시보드 = 무엇이 먹혔는지 (사무소가 입력)
    두 흐름이 만나는 곳이 없어서, "어떤 키워드로 들어온 상담이 수임됐는가" 를
    보려면 사람이 두 파일을 번갈아 열어야 했다.

통합 원칙
    1. **읽는 순서대로 배치한다.** 결정(요약·추천)을 앞, 근거(키워드·방법론)를 뒤.
    2. **입력 시트와 자동 시트를 섞지 않는다.** 매달 도구가 자동 시트만 갈아끼우고
       입력 시트는 건드리지 않아야 사무소 기록이 보존된다.
    3. **조인 키는 코드값 시트 하나로 고정한다.** 상담분야·직종 문자열이
       data/diseases.txt · jobs.txt 와 같아야 리포트와 상담기록이 연결된다.

시트 성격 표기
    [자동] 매달 프로그램이 덮어씀 — 손으로 고치지 말 것
    [입력] 사무소가 채움 — 프로그램이 절대 건드리지 않음
    [참조] 거의 바뀌지 않음 (연 1회 또는 설계 변경 시)
"""

from __future__ import annotations
import sys as _sys, pathlib as _pathlib  # noqa: E402
# embeddable 파이썬은 ._pth 때문에 작업 폴더를 sys.path 에 넣지 않는다.
# 설치본에서 옆 모듈을 못 찾는 것을 막는다.
_here = str(_pathlib.Path(__file__).resolve().parent)
if _here not in _sys.path:
    _sys.path.insert(0, _here)


import sys
from datetime import date
from pathlib import Path

import openpyxl
import pandas as pd
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

from chiyu.paths import output_dir

ROOT = Path(__file__).resolve().parent
ARCHIVE = output_dir()
KEYWORD = max(ARCHIVE.glob("키워드발굴_*.xlsx"), default=ARCHIVE / "키워드발굴_미수집.xlsx")
DASH = ROOT / "치유_지표정의서_대시보드_v0.3.xlsx"
OUT = ARCHIVE / f"치유_통합대시보드_{date.today():%Y-%m}.xlsx"

INK = "1F3864"
HEAD_FILL = PatternFill("solid", fgColor=INK)
HEAD_FONT = Font(color="FFFFFF", bold=True, size=10)
TITLE = Font(bold=True, size=14, color=INK)
SECTION = Font(bold=True, size=11, color=INK)
NOTE = Font(size=9, color="808080")
BIG = Font(bold=True, size=26, color=INK)
THIN = Side(style="thin", color="D9D9D9")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)

AUTO = PatternFill("solid", fgColor="EAF1F8")   # 자동 갱신 시트 탭
INPUT_ = PatternFill("solid", fgColor="FFF2CC")  # 입력 시트 탭
REF = PatternFill("solid", fgColor="F2F2F2")     # 참조 시트 탭

# (표시이름, 원본파일, 원본시트, 성격)
PLAN = [
    ("1. 실행 추천",   DASH,    "이번 달 실행 추천", "입력"),
    ("2. 월간 성과",   DASH,    "월간 대시보드",     "입력"),
    ("3. 상담기록지",  DASH,    "상담기록지",        "입력"),
    ("4. 추천키워드",  KEYWORD, "추천키워드",        "자동"),
    ("5. 질병롱테일",  KEYWORD, "질병롱테일",        "자동"),
    ("6. 고객군별",    KEYWORD, "고객군별",          "자동"),
    ("7. 지역·간판",   KEYWORD, "지역·간판",         "자동"),
    ("8. 증상유입",    KEYWORD, "증상유입",          "자동"),
    ("9. 시장 기준선", DASH,    "시장 기준선",       "참조"),
    ("10. 지표 정의서", DASH,   "지표 정의서",       "참조"),
    ("11. 방법론",     KEYWORD, "방법론",            "자동"),
    ("12. 코드값",     DASH,    "코드값",            "참조"),
]

TAB_COLOR = {"자동": "BDD7EE", "입력": "FFE699", "참조": "D9D9D9"}


def rename_refs(text: str, mapping: dict[str, str]) -> str:
    """수식·검증식 안의 시트 이름을 새 이름으로 바꾼다.

    ⚠️ 시트 이름을 바꾸면 `COUNTIFS(상담기록지!$B:$B, ...)` 같은 교차 참조가
    조용히 깨진다(#REF 가 아니라 '그런 시트 없음'이 되어 값이 0으로 나온다).
    이름에 공백·점이 들어가면 엑셀은 작은따옴표를 요구하므로 함께 감싼다.
    긴 이름부터 치환해야 '코드값'이 '12. 코드값' 안에서 재치환되지 않는다.
    """
    if not isinstance(text, str):
        return text
    for old in sorted(mapping, key=len, reverse=True):
        new = mapping[old]
        quoted = f"'{new}'" if any(ch in new for ch in " .") else new
        text = text.replace(f"'{old}'!", f"{quoted}!").replace(f"{old}!", f"{quoted}!")
    return text


def copy_sheet(src_ws, dst_ws, mapping: dict[str, str]) -> None:
    """값·수식·서식·드롭다운을 옮기고 시트 참조를 새 이름으로 고친다."""
    for row in src_ws.iter_rows():
        for cell in row:
            if cell.value is None:
                continue
            value = cell.value
            if isinstance(value, str) and value.startswith("="):
                value = rename_refs(value, mapping)
            new = dst_ws.cell(cell.row, cell.column, value)
            if cell.has_style:
                new.font = cell.font.copy()
                new.fill = cell.fill.copy()
                new.border = cell.border.copy()
                new.alignment = cell.alignment.copy()
                new.number_format = cell.number_format

    # 드롭다운(데이터 검증)은 복사되지 않으므로 직접 옮긴다.
    for dv in src_ws.data_validations.dataValidation:
        moved = DataValidation(
            type=dv.type, formula1=rename_refs(dv.formula1, mapping),
            allow_blank=dv.allowBlank, showDropDown=dv.showDropDown,
        )
        dst_ws.add_data_validation(moved)
        for rng in dv.sqref.ranges:
            moved.add(str(rng))

    for key, dim in src_ws.column_dimensions.items():
        dst_ws.column_dimensions[key].width = dim.width
    dst_ws.freeze_panes = src_ws.freeze_panes


def build_cover(wb, kw_sheets: dict[str, pd.DataFrame]) -> None:
    """0. 이번 달 — 첫 화면. 여기만 봐도 이번 달에 뭘 할지 알 수 있어야 한다."""
    ws = wb.create_sheet("0. 이번 달", 0)
    ws.sheet_properties.tabColor = "1F5D4C"

    rec = kw_sheets.get("추천키워드", pd.DataFrame())
    lt = kw_sheets.get("질병롱테일", pd.DataFrame())
    grp = kw_sheets.get("고객군별", pd.DataFrame())

    def quad(d, code="1_"):
        if d.empty or "사분면" not in d:
            return d.head(0)
        return d[d["사분면"].astype(str).str.startswith(code)]

    gold_rec, gold_lt = quad(rec), quad(lt)

    ws["A1"] = f"노동법률사무소 치유 — 통합 대시보드"
    ws["A1"].font = TITLE
    ws["A2"] = f"{date.today():%Y년 %m월} · 키워드 데이터 2026-08-15 실행"
    ws["A2"].font = NOTE

    # ── 북극성 ─────────────────────────────────────────────
    ws["A4"] = "이번 달 상담"
    ws["A4"].font = SECTION
    ws["A5"] = "='2. 월간 성과'!B1"
    ws["A5"].font = BIG
    ws["B5"] = "건"
    ws["C4"] = "전월 대비"
    ws["C4"].font = SECTION
    ws["C5"] = "='2. 월간 성과'!G1"
    ws["C5"].font = Font(bold=True, size=20, color="C00000")
    ws["E4"] = "수임"
    ws["E4"].font = SECTION
    ws["E5"] = "='2. 월간 성과'!L15"
    ws["E5"].font = BIG
    ws["F5"] = "건"
    ws["A6"] = "※ '2. 월간 성과' 시트에 지난달 상담 건수를 넣으면 증감률이 계산됩니다."
    ws["A6"].font = NOTE

    r = 8
    ws.cell(r, 1, "── 이번 달 콘텐츠 1순위 (광고비는 몰리는데 블로그 글이 비어 있는 구간) ──").font = SECTION
    r += 1
    for i, h in enumerate(["키워드", "월 검색량", "예상 CPC", "블로그 문서수", "등급", "고객군 힌트"], 1):
        ws.cell(r, i, h)
    for c in range(1, 7):
        cell = ws.cell(r, c)
        cell.fill = HEAD_FILL
        cell.font = HEAD_FONT
        cell.alignment = Alignment(horizontal="center")
    r += 1
    for _, x in gold_rec.nlargest(10, "괴리도").iterrows():
        hint = x.get("매칭질병") or x.get("매칭직종") or ""
        vals = [x["키워드"], int(x["총검색량"]),
                int(x["예상CPC"]) if pd.notna(x.get("예상CPC")) else None,
                int(x["블로그문서수"]) if pd.notna(x.get("블로그문서수")) else None,
                x.get("추천등급", ""), hint]
        for i, v in enumerate(vals, 1):
            cell = ws.cell(r, i, v)
            cell.border = BOX
            if i in (2, 3, 4):
                cell.number_format = "#,##0"
        r += 1

    if not gold_lt.empty:
        r += 1
        ws.cell(r, 1, "── 롱테일 황금 구간 (검색량 미공개지만 광고는 붙은 구간) ──").font = SECTION
        r += 1
        for i, h in enumerate(["키워드", "노출광고수", "블로그 문서수", "등급"], 1):
            cell = ws.cell(r, i, h)
            cell.fill = HEAD_FILL
            cell.font = HEAD_FONT
        r += 1
        for _, x in gold_lt.nlargest(10, "괴리도").iterrows():
            for i, v in enumerate([x["키워드"], int(x.get("노출광고수", 0)),
                                   int(x["블로그문서수"]), x.get("추천등급", "")], 1):
                cell = ws.cell(r, i, v)
                cell.border = BOX
                if i in (2, 3):
                    cell.number_format = "#,##0"
            r += 1

    if not grp.empty:
        r += 1
        ws.cell(r, 1, "── 고객군별 규모 ──").font = SECTION
        r += 1
        for i, h in enumerate(["고객군", "키워드 수", "검색량 합", "대표 키워드"], 1):
            cell = ws.cell(r, i, h)
            cell.fill = HEAD_FILL
            cell.font = HEAD_FONT
        r += 1
        g = grp.groupby("고객군").agg(n=("키워드", "count"), v=("총검색량", "sum"))
        for name, x in g.sort_values("n", ascending=False).iterrows():
            top = grp[grp["고객군"] == name].nlargest(1, "총검색량")["키워드"]
            for i, v in enumerate([name, int(x["n"]), int(x["v"]),
                                   top.iloc[0] if len(top) else ""], 1):
                cell = ws.cell(r, i, v)
                cell.border = BOX
                if i in (2, 3):
                    cell.number_format = "#,##0"
            r += 1

    r += 1
    ws.cell(r, 1, "── 이 워크북 읽는 법 ──").font = SECTION
    r += 1
    for line in [
        "탭 색으로 성격을 구분했습니다.  파랑=[자동] 프로그램이 매달 덮어씀  /  노랑=[입력] 사무소가 채움  /  회색=[참조]",
        "매달 순서:  ① python run.py 실행 → 자동 시트 갱신   ② '1. 실행 추천'에서 채택/보류/기각 선택",
        "            ③ '2. 월간 성과'에 노출·클릭·광고비 입력   ④ 상담이 생길 때마다 '3. 상담기록지'에 1분 기록",
        "숫자 해석 주의:  검색량 9·18은 '월 18회'가 아니라 '모름'입니다. 블로그 문서수는 상대 순위로만 읽습니다.",
        "판정 제외된 키워드는 '경쟁이 없다'가 아니라 '판단할 근거가 없다'는 뜻입니다.",
    ]:
        ws.cell(r, 1, line).font = NOTE
        r += 1

    for col, w in {1: 30, 2: 12, 3: 12, 4: 14, 5: 10, 6: 18}.items():
        ws.column_dimensions[get_column_letter(col)].width = w


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    for p in (KEYWORD, DASH):
        if not p.exists():
            print(f"원본이 없습니다: {p}")
            return 2

    src_books = {KEYWORD: openpyxl.load_workbook(KEYWORD),
                 DASH: openpyxl.load_workbook(DASH)}
    kw_sheets = pd.read_excel(KEYWORD, sheet_name=None)
    # 원본 시트명 -> 통합본 시트명. 수식·드롭다운의 참조를 이걸로 고친다.
    mapping = {sheet: name for name, _, sheet, _ in PLAN}

    wb = openpyxl.Workbook()
    wb.remove(wb.active)

    for name, src, sheet, kind in PLAN:
        book = src_books[src]
        if sheet not in book.sheetnames:
            print(f"  건너뜀 (없음): {sheet}")
            continue
        dst = wb.create_sheet(name)
        copy_sheet(book[sheet], dst, mapping)
        dst.sheet_properties.tabColor = TAB_COLOR[kind]
        print(f"  [{kind}] {sheet:<12} -> {name}  ({dst.max_row:,}행)")

    build_cover(wb, kw_sheets)
    wb.save(OUT)
    print(f"\n저장: {OUT}")
    print(f"  시트 {len(wb.worksheets)}개")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
