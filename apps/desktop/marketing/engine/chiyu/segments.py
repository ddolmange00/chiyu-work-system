"""추가 산출 시트 — 지역·간판 / 고객군별 / 방법론.

세 시트 모두 "전체 추천표 하나로는 묻히는 것"을 따로 꺼내는 것이 목적이다.
"""

from __future__ import annotations

import pandas as pd

from .scoring import squash
from .seeds import Vocabulary

# 사무소 소재지 기준 서남권 + 전국 주요 권역
LOCAL_TOKENS = (
    "구로", "금천", "영등포", "관악", "동작", "양천", "강서",
    "서울", "경기", "인천", "부산", "대구", "광주", "대전", "울산",
    "세종", "강원", "충북", "충남", "전북", "전남", "경북", "경남", "제주",
)

# 사무소 간판 = 최종 전환 지점. 산재 어휘가 없어 스코어링에서 탈락한다.
SIGN_TOKENS = ("노무사", "노무법인", "법률사무소", "노무사사무소", "상담")

# 고객군 정의. 검색 키워드에 실제로 등장하는 말로만 구성한다.
#   근거: 근로복지공단 최초요양 승인 151,753건 (2026-08-15 실측)
CUSTOMER_GROUPS: dict[str, tuple[str, ...]] = {
    "건설·일용": (
        "건설", "일용", "철근", "목수", "형틀", "도장", "타워크레인",
        "비계", "배관", "설비", "전기공", "건설기계",
    ),
    "제조·조선": (
        "제조", "공장", "조선소", "용접", "프레스", "도금", "사출",
        "반도체", "자동차공장", "주물",
    ),
    "요양·간병·의료": (
        "요양보호사", "간병", "간호조무사", "간호사", "사회복지", "복지사",
    ),
    "음식·조리·급식": ("조리", "주방장", "급식", "식당", "음식"),
    "청소·경비·미화": ("청소", "미화", "경비", "환경미화"),
    "운수·배달·특수고용": (
        "배달", "택배", "퀵서비스", "화물", "대리운전", "탁송",
        "버스", "택시", "지게차", "캐디", "라이더",
    ),
    "유족·사망": ("유족", "사망", "유족연금", "장의비", "과로사"),
}

LONGTAIL_FLOOR = 10


def _has(text: str, tokens) -> bool:
    s = squash(text)
    return any(squash(t) in s for t in tokens)


def local_sign_table(full: pd.DataFrame) -> pd.DataFrame:
    """지역·간판 전용 시트.

    구로노무사(180) 서울노무사(500) 같은 키워드는 '산재 연관성 낮음'으로
    스코어링에서 전량 제외된다. 그러나 이것들이 **최종 전환 지점**이고
    현수막·지하철 광고 문구의 근거이기도 하다. 등급 경쟁에는 넣지 않고
    별도로 꺼내 둔다 (임금체불·부당해고 수요가 섞이기 때문).
    """
    if full.empty:
        return pd.DataFrame()

    kw = full["키워드"].astype(str)
    is_local = kw.map(lambda k: _has(k, LOCAL_TOKENS))
    is_sign = kw.map(lambda k: _has(k, SIGN_TOKENS))
    table = full[is_local | is_sign].copy()
    if table.empty:
        return table

    table["구분"] = [
        "지역+간판" if (l and s) else "간판" if s else "지역"
        for l, s in zip(is_local[table.index], is_sign[table.index])
    ]
    # 사무소 권역인지 표시 — 현수막·방문상담 대상 판별용
    table["사무소권역"] = kw[table.index].map(
        lambda k: "○" if _has(k, ("구로", "금천", "영등포", "관악", "동작")) else ""
    )
    cols = ["키워드", "구분", "사무소권역", "총검색량", "검색량비고", "경쟁정도",
            "노출광고수", "예상CPC", "추천등급", "제외사유"]
    cols = [c for c in cols if c in table.columns]
    return table[cols].sort_values("총검색량", ascending=False).reset_index(drop=True)


def customer_group_table(df: pd.DataFrame, floor: int = LONGTAIL_FLOOR) -> pd.DataFrame:
    """고객군별 시트.

    추천표의 월 20회 하한은 직종 키워드를 대부분 걷어낸다. 그러나 요양보호사를
    타깃하는 콘텐츠에는 월 10회도 충분하다 — 모집단 자체가 작기 때문이다.
    그래서 하한을 낮춰 별도로 뽑는다.
    """
    if df.empty:
        return pd.DataFrame()

    # 관련여부 열은 finalize 이전 프레임에만 있다. 최종표에서는 제외사유가
    # 비어 있는 것이 곧 '관련 있음'이므로 둘 중 있는 쪽을 쓴다.
    if "관련여부" in df.columns:
        relevant = df["관련여부"].astype(bool)
    elif "제외사유" in df.columns:
        relevant = df["제외사유"].isna() | (df["제외사유"] == "")
    else:
        relevant = pd.Series(True, index=df.index)

    base = df[relevant & (df["총검색량"] >= floor)].copy()
    if base.empty:
        return base

    kw = base["키워드"].astype(str)
    rows = []
    for group, tokens in CUSTOMER_GROUPS.items():
        hit = kw.map(lambda k, t=tokens: _has(k, t))
        part = base[hit].copy()
        if part.empty:
            continue
        part["고객군"] = group
        rows.append(part)

    if not rows:
        return pd.DataFrame()

    table = pd.concat(rows, ignore_index=True)
    cols = ["고객군", "키워드", "총검색량", "검색량비고", "검색의도", "매칭질병",
            "매칭직종", "경쟁정도", "노출광고수", "예상CPC", "기회점수",
            "추천등급", "콘텐츠제안"]
    cols = [c for c in cols if c in table.columns]
    sort_key = "기회점수" if "기회점수" in table.columns else "총검색량"
    return table[cols].sort_values(
        ["고객군", sort_key], ascending=[True, False]
    ).reset_index(drop=True)


def big_head_table(df: pd.DataFrame, doc_counts: dict[str, int | None]) -> pd.DataFrame:
    """대형 키워드 중 '블로그로는 노려볼 만한' 것.

    지금까지 `대형` 등급(월 5,000회 이상 등)은 **회피 대상**으로만 분류하고
    블로그 문서수조차 재지 않았다. 그런데 대형이라고 다 같지 않다.

      산재휴업급여 : 검색 9,450 / 블로그   79,674 = 0.119
      산업재해     : 검색 3,050 / 블로그1,038,117 = 0.003   (41배 차이)

    광고로는 못 이기지만(CPC 7,000~14,000원) **블로그로는 들어갈 자리**가 있다.
    수요÷글 비율로 줄을 세워 별도로 낸다.

    ⚠️ 사업주용 서식 키워드는 뺀다. `산업재해조사표`가 비율 1위(0.153)로 나오지만
       이건 사업주가 찾는 서식이라 우리 고객이 아니다.
    """
    if df.empty or "추천등급" not in df.columns:
        return pd.DataFrame()

    big = df[df["추천등급"] == "대형"].copy()
    if big.empty:
        return big

    noise = ("조사표", "양식", "서식", "요율", "보험료", "가입", "신고")
    big = big[~big["키워드"].astype(str).str.contains("|".join(noise), na=False)]
    if big.empty:
        return big

    big["블로그문서수"] = big["키워드"].map(doc_counts)
    big = big[big["블로그문서수"].notna()].copy()
    if big.empty:
        return big

    big["수요대비글"] = (big["총검색량"] / big["블로그문서수"]).round(4)
    big["블로그판정"] = pd.cut(
        big["수요대비글"], bins=[-1, 0.01, 0.05, 1e9],
        labels=["3_포화(글이 너무 많다)", "2_보통", "1_노려볼 만함"],
    ).astype(str)

    cols = ["키워드", "총검색량", "블로그문서수", "수요대비글", "블로그판정",
            "예상CPC", "최소노출입찰가", "경쟁정도", "노출광고수", "검색의도"]
    cols = [c for c in cols if c in big.columns]
    return big[cols].sort_values("수요대비글", ascending=False).reset_index(drop=True)


def customer_group_summary(table: pd.DataFrame) -> pd.DataFrame:
    """고객군별 규모 요약 (요약 시트용)."""
    if table.empty:
        return pd.DataFrame()
    g = table.groupby("고객군").agg(
        키워드수=("키워드", "count"),
        검색량합=("총검색량", "sum"),
        실측건수=("검색량비고", lambda s: int((s.isna() | (s == "")).sum())),
    )
    return g.sort_values("키워드수", ascending=False).reset_index()


def methodology_table(meta: dict, vocab: Vocabulary, df: pd.DataFrame,
                      recommended: pd.DataFrame, longtail: pd.DataFrame) -> pd.DataFrame:
    """방법론 시트 — 이 숫자들이 어떻게 나왔는지 전부 밝힌다.

    평가기준 4장이 "자료 확보에 한계가 있는 경우 해당 한계와 분석범위를
    명확하게 제시"를 평가 내용으로 두고, 2-사는 소명·증빙 요청을 규정한다.
    재현에 필요한 모든 값을 리포트 안에 남기는 것이 목적이다.
    """
    total = len(df)
    masked = int((df["검색량비고"].notna() & (df["검색량비고"] != "")).sum()) if total else 0
    lt_masked = 0
    if longtail is not None and not longtail.empty and "검색량비고" in longtail:
        lt_masked = int((longtail["검색량비고"].notna() & (longtail["검색량비고"] != "")).sum())

    rows: list[tuple[str, str]] = [
        ("── 실행 정보 ──", ""),
        ("조회일", str(meta.get("run_date", ""))),
        ("소요 시간", str(meta.get("elapsed", ""))),
        ("API 호출 수", f"{meta.get('api_calls', 0):,}회"),
        ("조회한 시드 수", f"{meta.get('seeds_queried', 0):,}개"),
        ("", ""),
        ("── 어휘 사전 (data/ 폴더) ──", ""),
        ("질병·상병명", f"{len(vocab.diseases):,}개"),
        ("직종·업종", f"{len(vocab.jobs):,}개"),
        ("생활어 사전", f"{len(vocab.symptoms):,}개"),
        ("조합 패턴", f"{len(vocab.patterns):,}개"),
        ("단독 키워드", f"{len(vocab.base):,}개"),
        ("제외어", f"{len(vocab.stopwords):,}개"),
        ("", ""),
        ("── 필터 값 ──", ""),
        ("최소 월간 검색량", f"{meta.get('min_volume', 0):,}회"),
        ("질병롱테일 하한", f"{LONGTAIL_FLOOR:,}회 (모집단이 작아 별도 적용)"),
        ("예상 CPC 상한", f"{meta.get('max_cpc', 0):,}원 (0 = 제한 없음)"),
        ("확장 깊이", str(meta.get("max_depth", 0))),
        ("", ""),
        ("── 수집 규모 ──", ""),
        ("수집 고유 키워드", f"{total:,}개"),
        ("필터 통과 추천", f"{len(recommended):,}개"),
        ("질병 롱테일", f"{len(longtail) if longtail is not None else 0:,}개"),
        ("", ""),
        ("── 자료의 한계 (반드시 함께 읽을 것) ──", ""),
        ("검색량 미공개 비율", f"{masked/total*100:.1f}% ({masked:,}/{total:,})" if total else "-"),
        ("  질병 롱테일 중", f"{lt_masked/len(longtail)*100:.1f}%" if longtail is not None and len(longtail) else "-"),
        ("검색량 9 · 18 의 뜻",
         "'월 18회'가 아니라 '모름'입니다. 네이버는 10회 미만을 공개하지 않습니다."),
        ("'참고' 등급의 뜻",
         "검색량이 작다가 아니라 '얼마인지 모른다'는 뜻. 등급 경쟁에서 제외했습니다."),
        ("'대형' 등급의 뜻",
         "월 5,000회 이상 또는 3,000회 이상+경쟁높음. 대형 법인 선점 영역이라 회피 대상."),
        ("경쟁정도의 뜻",
         "검색광고 입찰 경쟁이지 블로그 자연검색 경쟁이 아닙니다."),
        ("블로그 문서수의 뜻",
         "토큰 매칭 결과라 '이 키워드를 노린 글 수'가 아닙니다. 상대 순위로만 읽으세요."),
        ("", ""),
        ("── 재현 방법 ──", ""),
        ("명령어", "python run.py"),
        ("원자료 보관", "output/cache/checkpoint_조회일.json (수집 원본 전체)"),
        ("비교용 스냅샷", "output/history/snapshot_조회일.csv"),
        ("데이터 출처", "네이버 검색광고 공식 API (크롤링 없음)"),
        ("보조 데이터", "NAVER API HUB 검색·검색어트렌드 / 근로복지공단 공공데이터"),
    ]
    return pd.DataFrame(rows, columns=["항목", "값"])
