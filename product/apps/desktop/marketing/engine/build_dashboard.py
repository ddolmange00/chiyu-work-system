"""지표정의서 대시보드 v0.2 -> v0.3 고도화.

v0.3 에서 더하는 것 — 전부 이번에 새로 확보한 데이터에서 나왔다.

  ⓪ 시장·기회 단계 신설
     기존 대시보드는 '노출'부터 시작한다. 그런데 그 앞에 **"무엇을 노출시킬
     것인가"** 를 정하는 단계가 있고, 우리가 만든 도구는 전부 그 단계다.
     황금 구간·계절 지수·실제 승인 건수·인정률이 여기 들어간다.

  「이번 달 실행 추천」 시트
     설계 원칙 1(도구는 추천하고 판단은 노무사가 한다)의 구현체.
     도구가 근거와 함께 추천하고, 사무소가 채택/보류/기각을 고른다.
     그 선택 기록이 다음 달 추천의 입력이 된다(피드백 루프의 시작점).

  「시장 기준선」 시트
     근로복지공단 공공데이터에서 뽑은 고정 참조값. 상담기록지의 상담분야와
     대조하면 **"우리가 받는 상담이 실제 시장 분포와 얼마나 다른가"** 가 보인다.
     놓치고 있는 영역을 찾는 장치다.

  상담기록지 3열 추가
     유입 키워드(피드백 루프의 핵심) · 인입 시각(운영시간 가설 검증)
     · 재해자 거주 시도(전국 전략 검증)

주의
  · 월간 대시보드 수식이 상담기록지의 열 위치를 참조한다(B, E, H).
    그래서 새 열은 **뒤에만 붙인다**. 중간 삽입 금지.
  · 코드값을 늘리면 드롭다운 범위도 함께 늘려야 한다.
"""

from __future__ import annotations
import sys as _sys, pathlib as _pathlib  # noqa: E402
# embeddable 파이썬은 ._pth 때문에 작업 폴더를 sys.path 에 넣지 않는다.
# 설치본에서 옆 모듈을 못 찾는 것을 막는다.
_here = str(_pathlib.Path(__file__).resolve().parent)
if _here not in _sys.path:
    _sys.path.insert(0, _here)


import sys
from pathlib import Path

import openpyxl
import pandas as pd
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "치유_지표정의서_대시보드_v0.2.xlsx"
OUT = ROOT / "치유_지표정의서_대시보드_v0.3.xlsx"
GOV = ROOT / "data.go"

INK = "1F3864"
BLUE = Font(color="0070C0")          # 입력 칸
HEAD_FILL = PatternFill("solid", fgColor=INK)
HEAD_FONT = Font(color="FFFFFF", bold=True, size=10)
TITLE_FONT = Font(bold=True, size=13, color=INK)
SECTION_FONT = Font(bold=True, size=11, color=INK)
NOTE_FONT = Font(size=9, color="808080")
THIN = Side(style="thin", color="D9D9D9")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)

# 특수형태근로종사자 — jobs.txt 보강분과 동기화 (근거: 승인 151,753건)
NEW_JOBS = [
    "퀵서비스기사", "화물차주", "골프장캐디", "대리운전기사", "탁송기사",
    "보험설계사", "건설기계조종사", "방문판매원", "학습지교사", "방문점검원",
    "조리사", "주방장", "전기공", "임업", "축산",
]
NEW_FIELDS = ["아킬레스건파열", "테니스엘보", "만성폐쇄성폐질환(COPD)", "백혈병", "척추압박골절"]

SIDO = ["서울", "경기", "인천", "부산", "대구", "광주", "대전", "울산", "세종",
        "강원", "충북", "충남", "전북", "전남", "경북", "경남", "제주", "미확인"]
HOURS = ["09-12시", "12-15시", "15-18시", "18-21시", "21시 이후", "주말·공휴일", "미확인"]
DECISIONS = ["채택", "보류", "기각"]


def read_csv(path: Path) -> pd.DataFrame:
    for enc in ("utf-8-sig", "cp949", "utf-8"):
        try:
            return pd.read_csv(path, encoding=enc, low_memory=False)
        except (UnicodeDecodeError, LookupError):
            continue
    raise OSError(path.name)


def style_header(ws, row: int, ncol: int) -> None:
    for c in range(1, ncol + 1):
        cell = ws.cell(row, c)
        cell.fill = HEAD_FILL
        cell.font = HEAD_FONT
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = BOX


def set_widths(ws, widths: dict[int, int]) -> None:
    for col, w in widths.items():
        ws.column_dimensions[get_column_letter(col)].width = w


# ─────────────────────────────────────────────────────────── 시장 기준선

def build_market_baseline(wb) -> None:
    """공공데이터에서 뽑은 고정 참조값. 연 1회만 갱신하면 된다."""
    ap = read_csv(GOV / "근로복지공단_산재보험 최초요양 승인 정보_20241231.csv")
    jd = read_csv(GOV / "근로복지공단_업무상질병판정위원회 질병별 판정현황_20251231.csv")

    frames = []
    for p in sorted(GOV.glob("근로복지공단_요양종결자*.csv")):
        d = read_csv(p).rename(columns={"요양총일수(특진제외)": "요양총일수"})
        frames.append(d)
    cl = pd.concat(frames, ignore_index=True)
    cl["요양총일수"] = pd.to_numeric(cl["요양총일수"], errors="coerce")

    ws = wb.create_sheet("시장 기준선", 3)
    ws["A1"] = "시장 기준선 — 근로복지공단 공공데이터 (연 1회 갱신)"
    ws["A1"].font = TITLE_FONT
    ws["A2"] = ("우리가 받는 상담 분포를 이 표와 대조하면 '놓치고 있는 영역'이 보입니다. "
                "출처: 최초요양 승인 151,753건 · 요양종결자 245,097건 · 업무상질병판정위 판정현황")
    ws["A2"].font = NOTE_FONT
    r = 4

    # 1) 질병군 인정률 — 불승인 모수
    ws.cell(r, 1, "① 질병군별 인정률 — 불승인 모수가 큰 곳이 심사청구 시장").font = SECTION_FONT
    r += 1
    heads = ["질병군", "판정(건)", "인정(건)", "인정률", "불승인(건)", "해석"]
    for i, h in enumerate(heads, 1):
        ws.cell(r, i, h)
    style_header(ws, r, len(heads))
    r += 1
    # 불승인 '건수' 순으로 정렬한다.
    # 인정률이 낮은 것과 불승인이 많은 것은 다르다 — 근골격계는 인정률 59.6%로
    # 높지만 모수가 25,524건이라 불승인 절대 건수가 10,305건으로 최대다.
    jd = jd.assign(불승인=jd["판정(건)"] - jd["인정(건)"]).sort_values(
        "불승인", ascending=False
    )
    top_reject = int(jd["불승인"].iloc[0])
    for _, x in jd.iterrows():
        rej = int(x["불승인"])
        rate = x["인정률(퍼센트)"]
        if rej >= top_reject * 0.5:
            note = f"불승인 건수 최다 — 심사청구 시장의 본체 ({rej:,}건)"
        elif rej >= 900 and rate < 45:
            note = "인정률이 낮다 — 건당 재심사 필요성 높음"
        elif x["판정(건)"] < 100:
            note = "모수가 작아 비율 해석 주의"
        else:
            note = ""
        for i, v in enumerate([x["구분"], int(x["판정(건)"]), int(x["인정(건)"]),
                               x["인정률(퍼센트)"] / 100, rej, note], 1):
            cell = ws.cell(r, i, v)
            cell.border = BOX
            if i == 4:
                cell.number_format = "0.0%"
            if i in (2, 3, 5):
                cell.number_format = "#,##0"
        r += 1

    # 2) 상병별 실제 승인 — 시장 규모
    r += 1
    ws.cell(r, 1, "② 상병별 실제 승인 건수 상위 25 — 시장 규모").font = SECTION_FONT
    r += 1
    for i, h in enumerate(["순위", "세부상병명", "승인(건)", "전체 대비"], 1):
        ws.cell(r, i, h)
    style_header(ws, r, 4)
    r += 1
    vc = ap["세부상병명"].value_counts().head(25)
    for rank, (name, n) in enumerate(vc.items(), 1):
        for i, v in enumerate([rank, name, int(n), n / len(ap)], 1):
            cell = ws.cell(r, i, v)
            cell.border = BOX
            if i == 3:
                cell.number_format = "#,##0"
            if i == 4:
                cell.number_format = "0.00%"
        r += 1

    # 3) 요양일수 = 사건 규모
    r += 1
    ws.cell(r, 1, "③ 요양일수 상위 상병 — 사건 규모(수임 가치) 대리지표").font = SECTION_FONT
    r += 1
    for i, h in enumerate(["주상병명", "건수", "요양일수 중앙값", "평균"], 1):
        ws.cell(r, i, h)
    style_header(ws, r, 4)
    r += 1
    g = cl.groupby("주상병명")["요양총일수"].agg(["count", "median", "mean"])
    g = g[g["count"] >= 100].sort_values("median", ascending=False).head(15)
    for name, x in g.iterrows():
        for i, v in enumerate([name, int(x["count"]), round(x["median"]), round(x["mean"])], 1):
            cell = ws.cell(r, i, v)
            cell.border = BOX
            if i >= 2:
                cell.number_format = "#,##0"
        r += 1

    # 4) 지역 분포 — 전국 전략의 근거
    r += 1
    ws.cell(r, 1, "④ 재해 발생 지역 분포 — '전국이 시장'의 공급측 근거").font = SECTION_FONT
    r += 1
    for i, h in enumerate(["시도", "승인(건)", "비중"], 1):
        ws.cell(r, i, h)
    style_header(ws, r, 3)
    r += 1
    sido = ap["사업장(현장) 소재지"].astype(str).str.split().str[0].value_counts().head(10)
    for name, n in sido.items():
        for i, v in enumerate([name, int(n), n / len(ap)], 1):
            cell = ws.cell(r, i, v)
            cell.border = BOX
            if i == 2:
                cell.number_format = "#,##0"
            if i == 3:
                cell.number_format = "0.0%"
        r += 1
    guro = int(ap["사업장(현장) 소재지"].astype(str).str.contains("구로").sum())
    ws.cell(r, 1, "구로구")
    ws.cell(r, 2, guro).number_format = "#,##0"
    ws.cell(r, 3, guro / len(ap)).number_format = "0.00%"
    ws.cell(r, 4, "← 사무소 소재지. 전체의 0.5%")
    r += 2

    ws.cell(r, 1, "⑤ 고객군 인구 구성").font = SECTION_FONT
    r += 1
    male = int((ap["성별"] == "남자").sum())
    for label, val in [("남성 비율", male / len(ap)),
                       ("여성 비율", 1 - male / len(ap))]:
        ws.cell(r, 1, label)
        ws.cell(r, 2, val).number_format = "0.0%"
        r += 1
    ws.cell(r, 1, "연령대 집중 구간")
    ws.cell(r, 2, "5·6 구간(중장년)이 전체의 53%")
    set_widths(ws, {1: 34, 2: 14, 3: 14, 4: 14, 5: 12, 6: 42})


# ─────────────────────────────────────────────────── 이번 달 실행 추천

def build_recommendations(wb) -> None:
    """설계 원칙 1의 구현체 — 도구는 추천하고, 노무사가 고른다."""
    ws = wb.create_sheet("이번 달 실행 추천", 4)
    ws["A1"] = "이번 달 실행 추천 — 2026년 __월"
    ws["A1"].font = TITLE_FONT
    ws["A2"] = ("프로그램이 근거와 함께 추천합니다. 채택 여부는 사무소가 정합니다. "
                "여기 남긴 판단이 다음 달 추천에 반영됩니다.")
    ws["A2"].font = NOTE_FONT
    ws["A3"] = "※ '판단'·'사유' 열만 입력하세요. 나머지는 프로그램이 채웁니다."
    ws["A3"].font = NOTE_FONT

    heads = ["구분", "추천 항목", "근거 (수치)", "출처", "예상 소요",
             "판단", "사유 · 메모", "결과 확인일"]
    for i, h in enumerate(heads, 1):
        ws.cell(5, i, h)
    style_header(ws, 5, len(heads))

    # 프로그램이 매달 채우는 예시 행 (형식 안내용)
    samples = [
        ("블로그", "예시) 소음성난청 산재 신청 사례글", "황금구간 · CPC 6,420원 / 블로그 24,683건",
         "키워드 리포트", "2시간", "", "", ""),
        ("파워링크", "예시) 대형 등급 키워드 교체", "CPC 12,960원, 대형 법인 선점 영역",
         "키워드 리포트", "10분", "", "", ""),
        ("계절", "예시) 다음 달 피크 대비 콘텐츠", "데이터랩 곡선상 5월부터 상승",
         "검색어트렌드", "2시간", "", "", ""),
        ("플레이스", "예시) 대표키워드 정비", "'산재 노무사' 검색 시 노출 확인 필요",
         "수동 점검", "30분", "", "", ""),
    ]
    for r, row in enumerate(samples, 6):
        for i, v in enumerate(row, 1):
            cell = ws.cell(r, i, v)
            cell.border = BOX
            cell.alignment = Alignment(vertical="center", wrap_text=True)
            if i in (6, 7, 8):
                cell.font = BLUE

    dv = DataValidation(type="list", formula1=f'"{",".join(DECISIONS)}"', allow_blank=True)
    ws.add_data_validation(dv)
    dv.add("F6:F60")

    note_row = 62
    for line in [
        "· 이 시트는 프로그램이 매달 새로 채웁니다. 지난달 판단은 이력으로 남겨 두세요.",
        "· '기각'을 고르면 그 근거 유형의 추천 순위가 다음 달에 내려갑니다.",
        "· 추천은 검색 데이터·공공데이터에서 나온 것이라 현장 사정을 모릅니다. 판단이 우선입니다.",
    ]:
        ws.cell(note_row, 1, line).font = NOTE_FONT
        note_row += 1

    set_widths(ws, {1: 12, 2: 38, 3: 40, 4: 16, 5: 10, 6: 10, 7: 34, 8: 12})


# ────────────────────────────────────────────────────── 기존 시트 확장

def extend_code_values(wb) -> None:
    ws = wb["코드값"]
    # 직종(F열) 끝에 특수형태근로종사자 등 추가. '기타'는 맨 뒤로 유지.
    col_f = [ws.cell(r, 6).value for r in range(1, ws.max_row + 1)]
    last = max(r for r in range(1, ws.max_row + 1) if ws.cell(r, 6).value)
    if ws.cell(last, 6).value == "기타":
        ws.cell(last, 6).value = None
        last -= 1
    r = last + 1
    for j in NEW_JOBS:
        if j not in col_f:
            ws.cell(r, 6, j)
            r += 1
    ws.cell(r, 6, "기타")
    job_end = r

    # 상담분야(E열) 보강
    col_e = [ws.cell(x, 5).value for x in range(1, ws.max_row + 1)]
    last_e = max(x for x in range(1, ws.max_row + 1) if ws.cell(x, 5).value)
    if ws.cell(last_e, 5).value == "기타 질병":
        ws.cell(last_e, 5).value = None
        last_e -= 1
    r = last_e + 1
    for f in NEW_FIELDS:
        if f not in col_e:
            ws.cell(r, 5, f)
            r += 1
    ws.cell(r, 5, "기타 질병")
    field_end = r

    # 신규 드롭다운 원본 — 인입 시각(H), 거주 시도(I)
    ws.cell(4, 8, "상담 인입 시각").font = Font(bold=True)
    for i, v in enumerate(HOURS, 5):
        ws.cell(i, 8, v)
    ws.cell(4, 9, "재해자 거주 시도").font = Font(bold=True)
    for i, v in enumerate(SIDO, 5):
        ws.cell(i, 9, v)
    set_widths(ws, {8: 16, 9: 16})
    return field_end, job_end


def extend_consult_sheet(wb, field_end: int, job_end: int) -> None:
    """상담기록지에 3열 추가.

    월간 대시보드 수식이 B·E·H 열을 참조하므로 **뒤에만** 붙인다.
    기존 J(비고)는 맨 뒤로 옮긴다 — 수식 참조가 없어 안전하다.
    """
    ws = wb["상담기록지"]
    ws.cell(2, 10, "유입 키워드")
    ws.cell(2, 11, "상담 인입 시각")
    ws.cell(2, 12, "재해자 거주 시도")
    ws.cell(2, 13, "비고(비식별)")
    for c in range(10, 14):
        cell = ws.cell(2, c)
        cell.fill = HEAD_FILL
        cell.font = HEAD_FONT
        cell.alignment = Alignment(horizontal="center", wrap_text=True)

    ws.cell(3, 10, "소음성난청 산재신청")
    ws.cell(3, 11, "15-18시")
    ws.cell(3, 12, "경남")
    ws.cell(3, 13, "예시 행 — 실제 기록 시 삭제")

    hv = DataValidation(type="list", formula1="=코드값!$H$5:$H$11", allow_blank=True)
    sv = DataValidation(type="list", formula1=f"=코드값!$I$5:$I${4+len(SIDO)}", allow_blank=True)
    ws.add_data_validation(hv)
    ws.add_data_validation(sv)
    hv.add("K4:K402")
    sv.add("L4:L402")

    # 코드값이 늘었으므로 상담분야·직종 드롭다운 범위를 갱신한다.
    for d in ws.data_validations.dataValidation:
        if "F4" in str(d.sqref):
            d.formula1 = f"=코드값!$E$5:$E${field_end}"
        elif "G4" in str(d.sqref):
            d.formula1 = f"=코드값!$F$5:$F${job_end}"

    set_widths(ws, {10: 24, 11: 14, 12: 14, 13: 28})
    ws.cell(1, 1).value = (
        "상담기록지 — 상담 종료 직후 1분 내 기록 (드롭다운 선택). "
        "유입 키워드는 아는 경우만, 모르면 비워 두세요."
    )


def extend_metric_definitions(wb) -> None:
    """지표 정의서에 '⓪ 시장·기회' 단계를 추가한다.

    기존 정의서는 '노출'부터 시작한다. 그런데 그 앞에 "무엇을 노출시킬 것인가"를
    정하는 단계가 있고, 우리 도구는 전부 그 단계다. 대시보드에 그 축이 없었다.
    """
    ws = wb["지표 정의서"]
    r = ws.max_row + 2
    ws.cell(r, 1, "⓪ 시장·기회 (v0.3 신설) — 무엇을 공략할지 정하는 단계").font = SECTION_FONT
    r += 1
    rows = [
        ("⓪ 시장·기회", "황금 구간 키워드 수",
         "광고비는 몰리는데 블로그 글은 비어 있는 키워드 개수",
         "키워드 리포트(괴리 지표)", "자동(프로그램)", "청년팀 → 이관", "월 1회",
         "블로그 문서수는 토큰 매칭이라 절대값이 아님. 상대 순위로만 해석"),
        ("⓪ 시장·기회", "주력 키워드 블로그 경쟁도",
         "블로그 문서수 백분위 (낮을수록 진입 쉬움)",
         "NAVER API HUB 검색", "자동(프로그램)", "청년팀 → 이관", "월 1회",
         "검색광고의 '경쟁정도'는 광고 입찰 경쟁이라 이것과 다름"),
        ("⓪ 시장·기회", "계절 지수",
         "해당 키워드군의 월별 검색 추세 (기간 최대=100)",
         "데이터랩 검색어트렌드", "자동(프로그램)", "청년팀 → 이관", "월 1회",
         "상대 지수라 절대 검색량과 섞으면 안 됨. 콘텐츠는 피크 1개월 전 발행"),
        ("⓪ 시장·기회", "상병별 실제 승인 건수",
         "해당 상병으로 산재 승인된 연간 건수",
         "근로복지공단 공공데이터", "수동(연 1회 CSV)", "청년팀 → 이관", "연 1회",
         "검색량이 미공개인 키워드의 수요를 판별하는 독립 축"),
        ("⓪ 시장·기회", "질병군 인정률",
         "인정 건수 ÷ 판정 건수 — 낮을수록 불승인 모수가 큼",
         "업무상질병판정위 판정현황", "수동(연 1회 CSV)", "청년팀 → 이관", "연 1회",
         "뇌심혈관 29.7% / 근골격계 59.6%. 심사청구 시장 규모의 근거"),
        ("⓪ 시장·기회", "상담 분포 vs 시장 분포 괴리",
         "우리 상담의 상병 구성과 실제 승인 구성의 차이",
         "상담기록지 × 시장 기준선", "수식", "-", "월 1회",
         "차이가 큰 영역 = 놓치고 있는 시장. 표본이 쌓여야 의미"),
        ("③ 상담", "인입 시각 분포 (v0.3)",
         "상담 전화가 들어온 시간대별 건수",
         "상담기록지 시트", "자동 집계(수식)", "사무소(기록)", "월 1회",
         "운영시간(평일 09~18) 밖 유입이 얼마나 되는지 검증. 광고계정 확보 시 hh24 로 교차검증"),
        ("③ 상담", "재해자 거주 지역 분포 (v0.3)",
         "상담자의 거주 시도별 건수",
         "상담기록지 시트", "자동 집계(수식)", "사무소(기록)", "월 1회",
         "'전국이 시장' 전략의 검증. 실제 재해 발생은 서울 외 84.9%"),
        ("④ 수임", "유입 키워드별 수임 (v0.3)",
         "어떤 검색어로 들어온 상담이 수임됐는가",
         "상담기록지 시트", "자동 집계(수식)", "사무소(기록)", "월 1회",
         "피드백 루프의 입력. 다음 달 키워드 점수 보정에 쓰임"),
    ]
    for row in rows:
        for i, v in enumerate(row, 1):
            cell = ws.cell(r, i, v)
            cell.border = BOX
            cell.alignment = Alignment(vertical="top", wrap_text=True)
        r += 1


def _shift_formula_rows(ws, offset: int) -> None:
    """시트 안 수식의 행 참조를 offset 만큼 민다.

    ⚠️ openpyxl 의 insert_rows() 는 셀을 밀기만 하고 **수식 안의 참조는
    갱신하지 않는다.** 그대로 두면 합계가 엉뚱한 행을 가리켜 값이 조용히 틀린다.

    이 시트의 타 시트 참조는 전부 열 전체(`상담기록지!$B:$B`)라 행 번호가 없다.
    그래서 '열문자+숫자' 패턴의 숫자만 밀면 안전하다.
    """
    import re

    pattern = re.compile(r"(\$?[A-Z]{1,2}\$?)(\d+)")

    def bump(m):
        return f"{m.group(1)}{int(m.group(2)) + offset}"

    for row in ws.iter_rows():
        for cell in row:
            if isinstance(cell.value, str) and cell.value.startswith("="):
                cell.value = pattern.sub(bump, cell.value)


def add_north_star(wb) -> None:
    """월간 대시보드 최상단에 단일 지표 한 줄.

    역대 입상작의 성과 표현이 전부 '전월 대비 증감률' 한 줄이었다.
    14열 표를 그대로 두되, 가장 중요한 값을 맨 위에 올린다.
    """
    ws = wb["월간 대시보드"]
    ws.insert_rows(1, 3)
    _shift_formula_rows(ws, 3)
    ws["A1"] = "이번 달 상담"
    ws["A1"].font = Font(bold=True, size=12, color=INK)
    ws["B1"] = "=IF(H15=0,\"-\",H15)"          # 합계 행(원래 12행 -> 15행)
    ws["B1"].font = Font(bold=True, size=18, color=INK)
    ws["C1"] = "건"
    ws["D1"] = "전월 대비"
    ws["D1"].font = Font(bold=True, size=12, color=INK)
    ws["E1"] = ""                                # 지난달 값을 넣으면 자동 계산
    ws["E1"].font = BLUE
    ws["F1"] = "← 지난달 상담 건수를 넣으면 증감률이 계산됩니다"
    ws["F1"].font = NOTE_FONT
    ws["G1"] = "=IF(OR(E1=\"\",E1=0),\"-\",(B1-E1)/E1)"
    ws["G1"].font = Font(bold=True, size=14, color="C00000")
    ws["G1"].number_format = "+0.0%;-0.0%"
    ws["A2"] = ("수임 =IF 아래 표 참조  ·  이 한 줄이 월간 성과의 대표값입니다. "
                "세부는 아래 채널별 표에서 봅니다.")
    ws["A2"].font = NOTE_FONT


def update_overview(wb) -> None:
    ws = wb["개요·범례"]
    r = ws.max_row + 2
    ws.cell(r, 2, "변경이력 v0.2 → v0.3").font = SECTION_FONT
    r += 1
    changes = [
        ("① ⓪ 시장·기회 단계 신설",
         "기존 정의서는 '노출'부터 시작했다. 그 앞의 '무엇을 노출시킬 것인가' 축을 추가. "
         "황금 구간·계절 지수·실제 승인 건수·인정률 6개 지표"),
        ("② 「시장 기준선」 시트 신설",
         "근로복지공단 공공데이터(승인 151,753건·요양종결 245,097건) 참조값. "
         "우리 상담 분포와 대조해 놓치는 영역을 찾는다. 연 1회 갱신"),
        ("③ 「이번 달 실행 추천」 시트 신설",
         "프로그램이 근거와 함께 추천하고 사무소가 채택/보류/기각을 고른다. "
         "판단 주체는 노무사이며, 그 기록이 다음 달 추천에 반영된다"),
        ("④ 상담기록지 3열 추가",
         "유입 키워드(피드백 루프의 입력) · 인입 시각(운영시간 가설 검증) "
         "· 재해자 거주 시도(전국 전략 검증)"),
        ("⑤ 코드값 확장",
         "직종에 특수형태근로종사자 11종 등 15개 추가(승인 데이터에서 9.1% 차지). "
         "상담분야 5개 추가. 드롭다운 범위도 함께 갱신"),
        ("⑥ 월간 대시보드 최상단 단일 지표",
         "역대 입상작의 성과 표현이 전부 '전월 대비' 한 줄이었다. "
         "14열 표는 그대로 두고 대표값을 맨 위에 배치"),
        ("⑦ 데이터 소스 4곳 → 7곳",
         "기존 4곳 + NAVER API HUB 검색(블로그 문서수) + 데이터랩 검색어트렌드 "
         "+ 근로복지공단 공공데이터"),
    ]
    for title, body in changes:
        ws.cell(r, 2, title)
        ws.cell(r, 3, body).alignment = Alignment(wrap_text=True, vertical="top")
        r += 1


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if not SRC.exists():
        print(f"원본이 없습니다: {SRC}")
        return 2

    wb = openpyxl.load_workbook(SRC)
    print(f"v0.2 로드 — 시트 {len(wb.worksheets)}개")

    field_end, job_end = extend_code_values(wb)
    print(f"  코드값 확장: 상담분야 ~{field_end}행 / 직종 ~{job_end}행")

    extend_consult_sheet(wb, field_end, job_end)
    print("  상담기록지 3열 추가 (유입키워드·인입시각·거주시도)")

    extend_metric_definitions(wb)
    print("  지표 정의서 +9지표 (⓪ 시장·기회 6 + 상담 2 + 수임 1)")

    add_north_star(wb)
    print("  월간 대시보드 최상단 단일 지표")

    build_market_baseline(wb)
    print("  「시장 기준선」 시트 생성")

    build_recommendations(wb)
    print("  「이번 달 실행 추천」 시트 생성")

    update_overview(wb)
    wb.save(OUT)
    print(f"\n저장: {OUT}")
    print(f"  시트 {len(wb.worksheets)}개: {[w.title for w in wb.worksheets]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
