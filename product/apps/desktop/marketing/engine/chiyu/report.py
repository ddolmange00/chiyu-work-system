"""엑셀 리포트 출력.

시트 구성
  1. 요약          — 실행 정보, 등급 분포, 최우선 공략 키워드 TOP
  2. 추천키워드     — 필터·정렬·등급이 매겨진 실행용 표
  3. 전체키워드     — 수집된 원본 전체(제외 사유 포함)
  4. 전월대비변동   — 이전 실행 스냅샷이 있을 때만
"""

from __future__ import annotations

from pathlib import Path

import pandas as pd
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

HEADER_FILL = PatternFill("solid", fgColor="1F3864")
HEADER_FONT = Font(color="FFFFFF", bold=True, size=10)

GRADE_FILL = {
    "S": PatternFill("solid", fgColor="C6E0B4"),
    "A": PatternFill("solid", fgColor="E2EFDA"),
    "B": PatternFill("solid", fgColor="FFF2CC"),
    "C": PatternFill("solid", fgColor="F2F2F2"),
    "대형": PatternFill("solid", fgColor="F8CBAD"),  # 대형 법인 독점 = 회피 대상
    "참고": PatternFill("solid", fgColor="EDEDED"),  # 검색량 미공개 = 근거 약함
    "증상유입": PatternFill("solid", fgColor="DDEBF7"),  # 진단 전 단계 = 상단 깔때기
}

COLUMN_WIDTH = {
    "키워드": 28,
    "검색량비고": 20,
    "콘텐츠제안": 52,
    "검색의도": 22,
    "매칭질병": 16,
    "매칭직종": 14,
    "검색표현": 16,
    "제외사유": 20,
    "경쟁정도": 10,
    "조회일": 12,
}

NUMBER_FORMAT = {
    "노출수": "#,##0",
    "클릭수": "#,##0",
    "광고비": "#,##0",
    "실제CPC": "#,##0",
    "입찰가": "#,##0",
    "CTR": "0.00%",
    "평균노출순위": "0.0",
    "총검색량": "#,##0",
    "PC검색량": "#,##0",
    "모바일검색량": "#,##0",
    "예상CPC": "#,##0",
    "최소노출입찰가": "#,##0",
    "노출광고수": "#,##0",
    "검색량증감": "#,##0",
    "CPC증감": "#,##0",
    "총검색량_현재": "#,##0",
    "총검색량_이전": "#,##0",
    "예상CPC_현재": "#,##0",
    "예상CPC_이전": "#,##0",
    "모바일비중": "0.0%",
    "검색량증감률": "0.0%",
    "PC클릭률": "0.00",
    "모바일클릭률": "0.00",
    "기회점수": "0.0",
}


def _volume_text(row) -> str:
    """요약 시트용 검색량 문구. 가려진 값을 실측치처럼 쓰지 않는다."""
    if row.get("검색량비고"):
        return "월 10회 미만"
    return f"월 {int(row['총검색량']):,}회"


def build_summary(
    recommended: pd.DataFrame,
    full: pd.DataFrame,
    meta: dict,
    longtail: pd.DataFrame | None = None,
    extra_rows: list[tuple[str, str]] | None = None,
) -> pd.DataFrame:
    """요약 시트용 항목/값 표."""
    rows = [("조회일", meta.get("run_date", "")), ("", "")]
    rows += [
        ("── 수집 결과 ──", ""),
        ("수집 키워드 총계", f"{len(full):,}개"),
        ("추천 키워드(필터 통과)", f"{len(recommended):,}개"),
        ("질병 롱테일(전용 시트)", f"{len(longtail):,}개" if longtail is not None else "-"),
        ("조회한 시드 수", f"{meta.get('seeds_queried', 0):,}개"),
        ("API 호출 횟수", f"{meta.get('api_calls', 0):,}회"),
        ("소요 시간", meta.get("elapsed", "")),
        ("", ""),
        ("── 적용 필터 ──", ""),
        ("최소 월간 검색량", f"{meta.get('min_volume', 0):,}"),
        ("예상 CPC 상한", f"{meta.get('max_cpc', 0):,}원" if meta.get("max_cpc") else "없음"),
        ("확장 깊이", meta.get("max_depth", 0)),
        ("", ""),
        ("── 추천 등급 분포 ──", ""),
    ]

    if not recommended.empty:
        counts = recommended["추천등급"].value_counts()
        for grade in ("S", "A", "B", "C"):
            rows.append((f"{grade} 등급", f"{int(counts.get(grade, 0)):,}개"))
        rows.append(
            ("대형(회피 권장)", f"{int(counts.get('대형', 0)):,}개 — 대형 법인 독점 영역")
        )
        rows.append(
            (
                "참고(검색량 미공개)",
                f"{int(counts.get('참고', 0)):,}개 — 네이버가 10회 미만은 값을 안 줌",
            )
        )

        rows += [("", ""), ("── 검색의도별 분포 ──", "")]
        for label, count in recommended["검색의도"].value_counts().sort_index().items():
            rows.append((label, f"{int(count):,}개"))

        priority = recommended[recommended["검색의도"].str.startswith("1_")]
        rows += [("", ""), ("── 최우선 공략(불승인·재심사) TOP 10 ──", "")]
        if priority.empty:
            rows.append(("해당 키워드 없음", ""))
        else:
            for _, row in priority.head(10).iterrows():
                rows.append(
                    (row["키워드"], f"{_volume_text(row)} / 경쟁 {row['경쟁정도']}")
                )

        rows += [("", ""), ("── 기회점수 TOP 15 ──", "")]
        for _, row in recommended.head(15).iterrows():
            rows.append(
                (
                    row["키워드"],
                    f"{row['추천등급']}등급 / {_volume_text(row)} / 경쟁 {row['경쟁정도']}",
                )
            )

    if longtail is not None and not longtail.empty:
        rows += [("", ""), ("── 질병 롱테일 TOP 20 (블로그 1순위 소재) ──", "")]
        for _, row in longtail.head(20).iterrows():
            label = row["매칭질병"] or row["매칭직종"]
            rows.append(
                (row["키워드"], f"{label} / {_volume_text(row)} / {row['추천등급']}등급")
            )

    rows += list(extra_rows or [])
    return pd.DataFrame(rows, columns=["항목", "값"])


GRADED_SHEETS = ("추천키워드", "질병롱테일", "증상유입", "고객군별")

# 시트 순서 = 읽는 순서. 결정을 앞에, 근거를 뒤에 둔다.
SHEET_ORDER = (
    "요약", "추천키워드", "질병롱테일", "고객군별", "지역·간판",
    "증상유입", "전월대비변동", "전체키워드", "방법론",
)


def write_report(
    path: Path,
    recommended: pd.DataFrame,
    full: pd.DataFrame,
    summary: pd.DataFrame,
    changes: pd.DataFrame | None = None,
    longtail: pd.DataFrame | None = None,
    symptoms: pd.DataFrame | None = None,
    groups: pd.DataFrame | None = None,
    local_sign: pd.DataFrame | None = None,
    methodology: pd.DataFrame | None = None,
) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)

    def put(writer, df, name):
        if df is not None and not df.empty:
            df.to_excel(writer, sheet_name=name, index=False)

    with pd.ExcelWriter(path, engine="openpyxl") as writer:
        summary.to_excel(writer, sheet_name="요약", index=False)
        recommended.to_excel(writer, sheet_name="추천키워드", index=False)
        put(writer, longtail, "질병롱테일")
        put(writer, groups, "고객군별")
        put(writer, local_sign, "지역·간판")
        put(writer, symptoms, "증상유입")
        put(writer, changes, "전월대비변동")
        full.to_excel(writer, sheet_name="전체키워드", index=False)
        put(writer, methodology, "방법론")

        book = writer.book
        for name in book.sheetnames:
            _style_sheet(book[name], grade_colors=(name in GRADED_SHEETS))
        # 정의한 순서대로 시트를 재배치한다.
        order = [n for n in SHEET_ORDER if n in book.sheetnames]
        order += [n for n in book.sheetnames if n not in order]
        book._sheets = [book[n] for n in order]

    return path


def build_performance_summary(output) -> pd.DataFrame:
    """성과 리포트의 '요약·진단' 시트.

    숫자를 그대로 믿게 만들지 않는 것이 목적이다. 계정 진단에서 경고가 나오면
    표 맨 위에 띄워서, 다른 업종 계정의 실적을 사무소 성과로 오해하지 않게 한다.
    """
    rows: list[tuple[str, str]] = [("항목", "값")]

    if output.diagnosis:
        rows.append(("── 확인 필요 ──", ""))
        for note in output.diagnosis:
            rows.append(("! 경고", note))

    dash = output.dashboard
    rows += [
        ("── 집계 대상 ──", ""),
        ("집계 기간", dash.get("집계기간", f"{output.since} ~ {output.until}")),
        ("집계 범위", str(dash.get("대상", ""))),
        ("── 파워링크 실적 (대시보드 입력값) ──", ""),
        ("노출수", f"{dash.get('노출수', 0):,}"),
        ("클릭수", f"{dash.get('클릭수', 0):,}"),
        ("광고비", f"{dash.get('광고비', 0):,}원"),
        (
            "CTR",
            f"{dash['CTR']:.2%}" if dash.get("CTR") is not None else "산출 불가 (노출 0)",
        ),
        (
            "CPC",
            f"{dash['CPC']:,.0f}원" if dash.get("CPC") is not None else "산출 불가 (클릭 0)",
        ),
        ("── 계정 구조 ──", ""),
        ("등록 키워드", f"{len(output.keywords):,}개"),
        ("캠페인(키워드 보유)", f"{len(output.campaigns):,}개"),
        ("API 호출", f"{output.api_calls:,}회"),
        ("── 사용 방법 ──", ""),
        (
            "대시보드 연결",
            "위 '파워링크 실적' 4개 값을 지표정의서 워크북의 '월간 대시보드' "
            "파워링크 행(노출·조회수/클릭수/광고비)에 입력하세요. CPC·CTR은 자동 계산됩니다.",
        ),
        (
            "한계",
            "노출·클릭·광고비는 이 계정에서 실제 집행된 광고의 실적입니다. "
            "광고를 중지한 기간은 0으로 집계되며, 0은 '성과 없음'이 아니라 '집행 없음'입니다.",
        ),
    ]
    return pd.DataFrame(rows[1:], columns=list(rows[0]))


def write_performance_report(path: Path, output) -> Path:
    """파워링크 성과 리포트 엑셀 (요약·진단 / 키워드성과 / 캠페인성과)."""
    path.parent.mkdir(parents=True, exist_ok=True)

    with pd.ExcelWriter(path, engine="openpyxl") as writer:
        build_performance_summary(output).to_excel(
            writer, sheet_name="요약·진단", index=False
        )
        if not output.keywords.empty:
            output.keywords.to_excel(writer, sheet_name="키워드성과", index=False)
        if not output.campaigns.empty:
            output.campaigns.to_excel(writer, sheet_name="캠페인성과", index=False)

        book = writer.book
        for name in book.sheetnames:
            _style_sheet(book[name])
        if "요약·진단" in book.sheetnames:
            sheet = book["요약·진단"]
            sheet.column_dimensions["A"].width = 34
            sheet.column_dimensions["B"].width = 76
            for cell in sheet["B"][1:]:
                cell.alignment = Alignment(vertical="top", wrap_text=True)
            for cell in sheet["A"][1:]:
                text = str(cell.value or "")
                if text.startswith("──"):
                    cell.font = Font(bold=True)
                elif text.startswith("!"):
                    cell.font = Font(bold=True, color="C00000")

    return path


def _style_sheet(sheet, grade_colors: bool = False) -> None:
    if sheet.max_row < 1:
        return

    headers = [cell.value for cell in sheet[1]]

    for cell in sheet[1]:
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = Alignment(horizontal="center", vertical="center")

    sheet.freeze_panes = "A2"
    if sheet.max_row > 1 and not sheet.title.startswith("요약"):
        sheet.auto_filter.ref = sheet.dimensions

    for idx, header in enumerate(headers, start=1):
        letter = get_column_letter(idx)
        sheet.column_dimensions[letter].width = COLUMN_WIDTH.get(str(header), 14)

        fmt = NUMBER_FORMAT.get(str(header))
        if fmt:
            for cell in sheet[letter][1:]:
                cell.number_format = fmt

    if sheet.title == "요약":
        sheet.column_dimensions["A"].width = 42
        sheet.column_dimensions["B"].width = 46
        for cell in sheet["A"][1:]:
            if isinstance(cell.value, str) and cell.value.startswith("──"):
                cell.font = Font(bold=True)

    if grade_colors and "추천등급" in headers:
        grade_idx = headers.index("추천등급") + 1
        keyword_idx = headers.index("키워드") + 1 if "키워드" in headers else None
        for row in range(2, sheet.max_row + 1):
            grade = sheet.cell(row=row, column=grade_idx).value
            fill = GRADE_FILL.get(str(grade))
            if not fill:
                continue
            sheet.cell(row=row, column=grade_idx).fill = fill
            if keyword_idx:
                sheet.cell(row=row, column=keyword_idx).fill = fill
