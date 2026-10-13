"""수집 결과 -> 분석 테이블(DataFrame) 변환 · CPC 보강 · 필터/등급 산정."""

from __future__ import annotations

import logging
from datetime import date
from typing import Callable

import pandas as pd

from .config import Settings
# 검색은 하지만 **상담으로 이어지지 않는** 검색어.
#   기관 찾기 · 서식 다운로드 · 단순 조회. `adscore.AD_NOISE` 와 같은 목록을 쓴다.
#   여기에 있으면 추천 등급 경쟁에서 빠지고 '무관' 으로 표시된다.
#
# 🔴 2026-10-13 — «같은 목록»이라 적어 놓고 두 벌이 따로 자라 어긋나 있었다(AD_NOISE 에만 장애등급·병원·가입,
#    여기에만 지정병원). 광고 쪽에서는 빠지는 말이 추천등급에서는 S·A 로 뜨는 일이 생긴다. 한 목록을 가져다 쓴다.
from .adscore import AD_NOISE  # noqa: E402

NO_INTENT = AD_NOISE

from .scoring import (
    assign_grades,
    classify,
    compute_score,
    content_suggestion,
    is_large_head,
)
from .seeds import Vocabulary

log = logging.getLogger(__name__)

INTENT_LABEL = {
    1: "1_최우선(불승인·재심사)",
    2: "2_실행(신청·보상)",
    3: "3_정보탐색",
    0: "4_기타",
}

COLUMN_ORDER = [
    "키워드",
    "총검색량",
    "검색량비고",
    "PC검색량",
    "모바일검색량",
    "모바일비중",
    "경쟁정도",
    "노출광고수",
    "PC클릭률",
    "모바일클릭률",
    "예상CPC",
    "최소노출입찰가",
    "검색의도",
    "매칭질병",
    "매칭직종",
    "검색표현",
    "기회점수",
    "추천등급",
    "콘텐츠제안",
    "발견깊이",
    "조회일",
]


def build_dataframe(rows: list[dict], vocab: Vocabulary) -> pd.DataFrame:
    """수집 원본에 관련도 판정 결과를 붙여 DataFrame 으로 만든다."""
    if not rows:
        return pd.DataFrame(columns=COLUMN_ORDER + ["관련여부", "제외사유", "의도단계"])

    today = date.today().isoformat()
    records = []
    for row in rows:
        cls = classify(row["키워드"], vocab)
        total = row["총검색량"]
        records.append(
            {
                **row,
                "모바일비중": round(row["모바일검색량"] / total, 3) if total else 0.0,
                "관련여부": cls.relevant,
                "제외사유": "" if cls.relevant else cls.reason,
                "의도단계": cls.intent_tier,
                "검색의도": INTENT_LABEL.get(cls.intent_tier, INTENT_LABEL[0]),
                "매칭질병": cls.matched_disease,
                "매칭직종": cls.matched_job,
                "검색표현": cls.matched_symptom,
                "콘텐츠제안": content_suggestion(cls) if cls.relevant else "",
                "예상CPC": pd.NA,
                "최소노출입찰가": pd.NA,
                "조회일": today,
            }
        )
    return pd.DataFrame(records)


def select_cpc_targets(df: pd.DataFrame, settings: Settings) -> list[str]:
    """CPC 를 조회할 키워드(관련도 있고 검색량 기준을 넘는 상위 N개)를 고른다."""
    if settings.cpc_top_n <= 0 or df.empty:
        return []
    target = df[
        df["관련여부"] & (df["총검색량"] >= settings.min_monthly_volume)
    ].sort_values("총검색량", ascending=False)
    return target["키워드"].head(settings.cpc_top_n).tolist()


def enrich_cpc(
    df: pd.DataFrame,
    client,
    settings: Settings,
    progress: Callable[[str], None] | None = None,
) -> pd.DataFrame:
    """입찰가 추정 API 로 예상 CPC / 최소노출 입찰가를 채운다."""
    say = progress or (lambda msg: None)
    targets = select_cpc_targets(df, settings)
    if not targets:
        say("  CPC 조회 대상이 없어 건너뜁니다.")
        return df

    say(f"\n[입찰가 추정] 상위 {len(targets):,}개 키워드 조회 중...")
    avg_bids = client.average_position_bid(targets, device="MOBILE", position=1)
    min_bids = client.exposure_minimum_bid(targets, device="MOBILE")
    say(
        f"  예상CPC {len(avg_bids):,}개 / 최소노출입찰가 {len(min_bids):,}개 수집"
    )

    df["예상CPC"] = df["키워드"].map(avg_bids).astype("Int64")
    df["최소노출입찰가"] = df["키워드"].map(min_bids).astype("Int64")
    return df


# 질병 롱테일은 검색량이 원래 작다(실측: 90%가 네이버 미공개 = 월 10회 미만).
# 전체 추천표보다 낮은 하한을 따로 적용해 전멸을 막는다.
LONGTAIL_MIN_VOLUME = 10


# 표에 앉히는 순서. **기회점수만으로 줄을 세우면 안 된다.**
#
# 🔴 왜 (2026-08-23, 사용자 지적). `대전근로복지공단` 이 기회점수 49.5 로
#    `추천키워드` 시트 **1행**에 앉아 있었다. 라벨은 `무관` 이다.
#    시트 이름이 '추천키워드'인데 맨 위가 "추천하지 않음"인 셈이라,
#    **표가 스스로와 모순된다.**
#
#    등급 경쟁에서 빼는 것(`무관`)만으로는 부족했다. 빼기는 뺐는데
#    **줄 세우기는 여전히 점수로 하고 있었다.** 사무소는 표를 위에서부터
#    읽지 등급 열을 먼저 보지 않는다.
#
#    점수 자체는 지우지 않는다. 검색량·경쟁도는 실제로 잰 값이고,
#    "이 기관명이 월 1,420회 검색된다"는 사실은 사실이다. 다만 그것이
#    **추천의 근거는 아니다.** 그래서 값은 남기고 자리를 내린다.
GRADE_ORDER = {"S": 0, "A": 1, "B": 2, "C": 3, "대형": 4, "참고": 5, "무관": 6}


def _grade_table(df: pd.DataFrame) -> pd.DataFrame:
    """기회점수 순으로 정렬하고 S/A/B/C 등급을 매긴다.

    등급 경쟁에서 두 부류를 빼낸다.
      - '대형' : 대형 법인 독점 키워드. 백분위를 위로 왜곡시킨다.
      - '참고' : PC·모바일 양쪽 다 검색량이 가려진(10회 미만) 키워드.
                실측 결과 이런 키워드가 전체의 90%를 넘고 점수가 거의 동일해서,
                여기에 백분위 등급을 매기면 A/B/C 가 사실상 무작위가 된다.
    """
    table = df.sort_values("기회점수", ascending=False).reset_index(drop=True)
    if table.empty:
        table["추천등급"] = []
        return table

    unknown = table.get("검색량미상")
    if unknown is None:
        unknown = pd.Series(False, index=table.index)

    # 🔴 상담 의도가 없는 검색어를 등급에서 뺀다 (2026-08-21).
    #
    #    가중치 두 개를 중립화하자 `산업재해조사표`(사업주가 내는 서식) ·
    #    `대전근로복지공단`(기관 찾기) · `요양급여신청서`(다운로드) 가 상위로 올라왔다.
    #    **그동안 근거 없는 가중치가 우연히 이것들을 눌러주고 있었다.**
    #    노이즈는 우연이 아니라 **명시적으로** 걸러야 한다.
    #
    #    ⚠️ 행을 지우지는 않는다. 전체키워드 시트에는 남겨서 분석은 가능하게 두고,
    #       **추천 등급 경쟁에서만** 뺀다 (`무관` 등급).
    noise = table["키워드"].astype(str).str.contains("|".join(NO_INTENT), na=False)
    # 불승인·재심사(의도 1단계)는 기관명이 섞여도 상담 의도가 증명된 말이다 — 광고 선별·채널 배정과 같은 면제.
    if "검색의도" in table.columns:
        noise &= ~table["검색의도"].astype(str).str.startswith("1_")

    labels: list[str | None] = []
    for volume, comp, is_unknown, is_noise in zip(
        table["총검색량"], table["경쟁정도"], unknown, noise
    ):
        if is_noise:
            labels.append("무관")
        elif is_large_head(volume, comp):
            labels.append("대형")
        elif bool(is_unknown):
            labels.append("참고")
        else:
            labels.append(None)

    graded = iter(
        assign_grades(
            [s for s, label in zip(table["기회점수"], labels) if label is None]
        )
    )
    table["추천등급"] = [
        label if label else next(graded, "C") for label in labels
    ]

    # 등급을 매긴 **뒤에** 다시 줄을 세운다. 등급이 1순위, 점수는 그 안에서만.
    # 이렇게 해야 '추천키워드' 시트의 맨 위가 실제로 추천하는 것이 된다.
    table = (table
             .assign(_g=table["추천등급"].map(GRADE_ORDER).fillna(len(GRADE_ORDER)))
             .sort_values(["_g", "기회점수"], ascending=[True, False])
             .drop(columns="_g")
             .reset_index(drop=True))
    return table


def finalize(
    df: pd.DataFrame, settings: Settings
) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """점수·등급을 계산하고 (추천표, 전체표, 질병롱테일표) 를 돌려준다."""
    if df.empty:
        empty = pd.DataFrame(columns=COLUMN_ORDER)
        return empty, empty, empty

    df = df.copy()
    df["기회점수"] = [
        compute_score(
            row["키워드"],
            row["총검색량"],
            row["경쟁정도"],
            row["의도단계"],
            None if pd.isna(row["예상CPC"]) else int(row["예상CPC"]),
            row.get("노출광고수", 0),
            row["매칭질병"],
            row["매칭직종"],
        )
        for _, row in df.iterrows()
    ]

    keep = df["관련여부"] & (df["총검색량"] >= settings.min_monthly_volume)
    if settings.max_cpc > 0:
        keep &= df["예상CPC"].isna() | (df["예상CPC"] <= settings.max_cpc)

    recommended = _grade_table(df[keep])

    # '질병명 x 산재' 롱테일 전용표.
    # 전체 추천표는 검색량이 큰 제도·절차 키워드가 상위를 차지하기 쉬워서
    # 정작 전략의 핵심인 질병 롱테일이 묻힌다. 그래서 따로 뽑는다.
    floor = min(LONGTAIL_MIN_VOLUME, settings.min_monthly_volume)
    longtail = _grade_table(
        df[
            df["관련여부"]
            & ((df["매칭질병"] != "") | (df["매칭직종"] != ""))
            & (df["총검색량"] >= floor)
        ]
    )

    full = df.sort_values("총검색량", ascending=False).reset_index(drop=True)
    grade_map = dict(zip(recommended["키워드"], recommended["추천등급"]))
    full["추천등급"] = full["키워드"].map(grade_map).fillna("-")

    return _order(recommended), _order(full), _order(longtail)


def symptom_table(df: pd.DataFrame, min_volume: int = 500) -> pd.DataFrame:
    """증상(생활어) 유입 키워드 표.

    산재 의도가 없는 대신 검색량이 크다. 진단 전 단계의 잠재 고객을
    상단 깔때기에서 잡기 위한 별도 채널이므로 추천표와 섞지 않는다.
    전환은 약하니 주력이 아니라 보조로 쓴다.
    """
    if df.empty or "검색표현" not in df.columns:
        return pd.DataFrame(columns=COLUMN_ORDER)

    table = df[(df["검색표현"] != "") & (df["총검색량"] >= min_volume)]
    table = table.sort_values("총검색량", ascending=False).reset_index(drop=True)
    if not table.empty:
        table["추천등급"] = "증상유입"
    return _order(table)


def _order(df: pd.DataFrame) -> pd.DataFrame:
    cols = [c for c in COLUMN_ORDER if c in df.columns]
    extra = [c for c in ("제외사유",) if c in df.columns]
    return df[cols + extra]
