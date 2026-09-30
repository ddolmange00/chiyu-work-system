"""채널 배정 — 이 검색어를 광고로 살 것인가, 글로 먹을 것인가, 버릴 것인가.

## 왜

검색어마다 **광고를 사야 하는 곳**과 **블로그·지식iN이 광고보다 위에 뜨는 곳**이
다르다. 후자에 광고비를 쓰면 순손실이다. 예산이 작을수록 **안 사는 결정**이
사는 결정만큼 중요해진다.

## 🔴 왜 사분면만으로는 안 되는가

`divergence.py` 의 사분면은 각 축의 **중앙값**으로 자른다. 백분위를 자기 중앙값에서
자르면 결과는 구성상 약 50:50 이 되고, 황금 구간은 **데이터와 무관하게 항상 약
25% 나온다.** 즉 그 지표 하나로는 **"여기엔 살 만한 게 없다"를 출력할 수 없다.**

사람이 읽고 고르는 콘텐츠 목록으로는 괜찮다. 예산을 자동 배분하는 근거로는 부족하다.
그래서 이 모듈은 **절대 기준을 함께 요구한다.**

    진입가가 상한보다 비싸면        → 사분면이 무엇이든 광고 안 산다
    블로그 문서수가 하한보다 많으면  → 사분면이 무엇이든 글로 이기기 어렵다

절대 기준을 넣으면 "전부 건너뜀"이 나올 수 있다. 그것이 정상 출력이다.

## ⚠️ 한계

**블로그 축은 승인 게이트가 아니다.** `naverhub` 의 문서수는 토큰 매칭이라
"이 키워드를 노린 글 수"가 아니다. 완전일치 검색을 지원하지 않으므로, 토큰이
흔한 말이면 실제보다 많이 잡히고 드문 말이면 비어 보인다. 상대 순위로는 쓸 수
있지만 **지출을 막는 근거로는 약하다.** 그래서 이 모듈은 블로그 축을 **광고를
'권하지 않는' 쪽으로만** 쓰고, 광고를 **금지하는** 데는 쓰지 않는다.

설계 원칙 1 대로, 배정 결과는 추천이고 채택은 사무소가 정한다.
"""

from __future__ import annotations

import pandas as pd

from . import frames
from .adscore import AD_NOISE

# 채널 라벨
AD = "광고"
CONTENT = "콘텐츠"
BOTH = "광고+콘텐츠"
SKIP = "건너뜀"
UNKNOWN = "판정불가"
NOISE = "상담의도없음"

# 사무소 권역(`segments` 의 「사무소권역」 판정과 같은 다섯 구) 밖의 지역.
# **키워드 맨 앞에 올 때만** 지역 검색으로 읽는다 — 위 `앞지역` 주석 참조.
OFFICE_AREA = ("구로", "금천", "영등포", "관악", "동작")
OUT_OF_AREA = (
    "경기", "인천", "부산", "대구", "광주", "대전", "울산", "세종",
    "강원", "충북", "충남", "전북", "전남", "경북", "경남", "제주",
    "수원", "성남", "용인", "고양", "안양", "부천", "안산", "평택", "의정부",
    "남양주", "화성", "시흥", "파주", "김포", "광명", "군포", "하남", "오산",
    "이천", "양주", "구리", "전주", "청주", "천안", "창원", "김해", "포항",
    "구미", "진주", "목포", "순천", "여수", "원주", "춘천", "강릉", "제천",
    "충주", "아산", "서산", "익산", "군산", "경주", "안동", "통영", "거제",
    "양산", "속초", "일산", "분당", "판교",
)

NOTE = {
    AD: "싸게 노출된다 — 광고로 산다",
    CONTENT: "광고로 사기엔 비싸다 — 글로 먹는다",
    BOTH: "싸고 글도 비어 있다 — 둘 다",
    SKIP: "광고는 비싸고 글은 포화 — 지금은 손대지 않는다",
    UNKNOWN: "판단할 근거가 없다 (경쟁이 없다는 뜻이 아니다)",
    NOISE: "기관·서식을 찾는 검색어 — 광고를 켜도 상담으로 오지 않는다",
}


def route(df: pd.DataFrame, bid_cap: int, blog_ceiling: int = 30_000) -> pd.DataFrame:
    """검색어별 채널을 배정한다.

    Args:
        bid_cap: 진입가 절대 상한(원). 이보다 비싸면 광고 대상에서 뺀다.
            `bidcurve.recommend()` 가 정한 값을 그대로 넘기면 예산과 일관된다.
        blog_ceiling: 블로그 문서수 절대 상한. 이보다 많으면 글로 이기기 어렵다.
            기본 30,000 은 **측정된 값이 아니라 잠정치**다. 아래 한계 참조.

    Returns:
        `채널` · `채널사유` 열이 붙은 사본.
    """
    if df is None or df.empty:
        return df

    out = df.copy()
    bid = frames.num(out, "최소노출입찰가")
    if bid.isna().all():
        bid = frames.num(out, "진입가")
    blog = frames.num(out, "블로그문서수")

    # 🔴 상담 의도가 없는 검색어는 **광고 대상이 아니다.**
    #
    #    실데이터에서 `대전근로복지공단`(월 1,420회, 진입가 670원)이 "광고"로
    #    배정돼 표 1위에 올라왔다(2026-08-22). 싸고 검색량도 있으니 규칙상
    #    통과하지만, 그 사람은 **공단을 찾아가려는 것**이지 노무사를 찾는 게 아니다.
    #
    #    `adscore.AD_NOISE` 가 이미 그 목록을 갖고 있다 — 공단·판정위원회·양식·
    #    서식·계산기·등급표·병원·지사·홈페이지·전화번호 등. 그런데 이 모듈이
    #    그걸 쓰지 않고 있었다. 값이 싸다는 것만 보고 판단하면 이렇게 된다.
    #
    #    다만 `hidden.py` 와 같은 면제를 둔다 — `근로복지공단 불승인` 처럼
    #    불승인·재심사 계열은 이미 상담 의도가 증명된 말이라 빼지 않는다.
    noise = frames.text(out, "키워드").str.contains("|".join(AD_NOISE), na=False)
    최우선 = frames.text(out, "검색의도").str.startswith("1_")
    잡음 = noise & ~최우선

    # 🔴 사무소 권역 밖 지역 검색어는 광고로 사지 않는다 (2026-09-20 대표님 지시).
    #    「전주산재」를 치는 사람은 전주 사무소를 찾는다. 비대면 상담이 되더라도
    #    그 클릭이 이 사무소로 오지는 않는다.
    #
    #    🔴 지명 목록으로 **포함 여부**를 보면 안 된다 — 「손목터널증후군산재」에
    #       「군산」이, 「서울산재병원」에 「울산」이 이음매로 들어 있다(`scoring.py`
    #       FALSE_CORE_SEAMS 와 같은 함정). 실측에서 「군산」이 28건으로 1위였는데
    #       전부 손목터널증후군이었다. 그래서 **맨 앞에 올 때만** 지역으로 읽는다.
    앞지역 = frames.text(out, "키워드").str.replace(" ", "", regex=False).str.startswith(
        tuple(OUT_OF_AREA))

    쌈 = bid.notna() & (bid <= bid_cap)
    비쌈 = bid.notna() & (bid > bid_cap)
    글비었음 = blog.notna() & (blog <= blog_ceiling)
    글포화 = blog.notna() & (blog > blog_ceiling)
    # 🔴 광고 자리 수. 「진입가를 모른다」를 「판정 못 한다」로 끝내지 않기 위해 읽는다.
    #    네이버는 검색량이 가려진 말의 진입가를 주지 않는데, 그 구간이 바로
    #    롱테일 독점 구간이다(`hidden.py`) — 값이 안 보이면 대행사와 경쟁 법인은
    #    그 줄을 지우므로 입찰 경쟁이 없다. 광고주가 실제로 붙어 있다면(자리 ≥ 1)
    #    수요는 증명된 것이고, 최저가로 켜 보는 것이 이 사무소의 전략이다.
    자리 = frames.num(out, "노출광고수")

    채널, 사유 = [], []
    for i in range(len(out)):
        s, e, b, f = 쌈.iloc[i], 비쌈.iloc[i], 글비었음.iloc[i], 글포화.iloc[i]
        진입 = bid.iloc[i]
        문서 = blog.iloc[i]

        if 잡음.iloc[i]:
            채널.append(NOISE)
            사유.append("기관·서식을 찾는 검색어입니다. 싸더라도 상담으로 이어지지 않습니다")
        elif 앞지역.iloc[i]:
            채널.append(SKIP)
            사유.append("사무소 권역(구로·금천·영등포·관악·동작) 밖 지역 검색어입니다. "
                        "그 지역 사무소를 찾는 사람이라 클릭이 와도 상담으로 이어지기 어렵습니다")
        elif s and b:
            채널.append(BOTH)
            사유.append(f"진입가 {int(진입):,}원(≤{bid_cap:,}) · 블로그 {int(문서):,}건(≤{blog_ceiling:,})")
        elif s:
            채널.append(AD)
            사유.append(f"진입가 {int(진입):,}원이면 싸게 노출된다"
                        + (f" (블로그 {int(문서):,}건으로 포화)" if f else ""))
        elif e and b:
            채널.append(CONTENT)
            사유.append(f"진입가 {int(진입):,}원 > 상한 {bid_cap:,}원. "
                        f"다만 블로그 {int(문서):,}건이라 글로 들어갈 여지가 있다")
        elif e and f:
            채널.append(SKIP)
            사유.append(f"진입가 {int(진입):,}원도 비싸고 블로그도 {int(문서):,}건으로 포화")
        elif e:
            채널.append(SKIP)
            사유.append(f"진입가 {int(진입):,}원 > 상한 {bid_cap:,}원. 블로그 문서수 미상")
        elif b:
            채널.append(CONTENT)
            사유.append(f"진입가 미상. 블로그 {int(문서):,}건이라 글은 시도할 만하다")
        elif (자리.iloc[i] or 0) >= 1:
            # 🔴 2026-09-20. 여기가 전부 「판정불가」로 떨어지고 있었다 — 실측에서
            #    예산 계획이 고른 206개 중 **158개(77%)**가 그랬다. 그래서 화면 둘이
            #    같은 검색어를 다르게 말했다: 예산 계획은 「최저가로 켠다」며 담고
            #    상세는 「판단 보류」라고 했다.
            #
            #    진입가가 없다는 것은 값을 모른다는 뜻이지 가치가 없다는 뜻이 아니다.
            #    광고주가 붙어 있으면(자리 ≥ 1) 수요는 증명된 것이고, 최저가로 켜면
            #    클릭당 최대 70원이며 노출이 없으면 한 푼도 안 나간다.
            채널.append(AD)
            사유.append(f"진입가 미상 — 네이버가 값을 주지 않는 구간이다. "
                        f"광고 자리가 {int(자리.iloc[i])}개 있으니 수요는 있다. "
                        f"최저가로 켜 보는 자리다")
        else:
            채널.append(UNKNOWN)
            사유.append("진입가·블로그 문서수 둘 다 없고, 광고주도 붙어 있지 않다")

    out["채널"] = 채널
    out["채널사유"] = 사유
    return out


def summary(routed: pd.DataFrame) -> dict:
    """배정 결과 요약. **전부 건너뜀도 정상 출력이다.**"""
    if routed is None or routed.empty or "채널" not in routed.columns:
        return {k: 0 for k in (AD, CONTENT, BOTH, SKIP, UNKNOWN, NOISE)} | {"n": 0}
    vc = routed["채널"].value_counts().to_dict()
    return {k: int(vc.get(k, 0)) for k in
            (AD, CONTENT, BOTH, SKIP, UNKNOWN, NOISE)} | {"n": len(routed)}


def ad_targets(routed: pd.DataFrame) -> pd.DataFrame:
    """광고로 살 것만. `adpush.plan()` 에 넘길 대상."""
    if routed is None or routed.empty or "채널" not in routed.columns:
        return routed
    return routed[routed["채널"].isin([AD, BOTH])].copy()


def ad_pool(routed: pd.DataFrame) -> pd.Series:
    """**예상 성과를 재 볼 가치가 있는 줄**(참/거짓). 두 가지만 뺀다 —
    「기관·서식을 찾는 말」과 「사무소 권역 밖 지역」.

    🔴 **진입가가 비싸서 붙은 `건너뜀`·`콘텐츠`는 빼지 않는다** (2026-09-21).
       그 판정은 전부 **진입가** 위에 서 있는데, 이 도구의 진입가 추정은 사무소
       실측보다 214배 비쌌다(#070). 「산재보험」은 진입가가 6,840원이라 건너뜀인데
       네이버 **예상 성과** API 로는 1,000원이면 뜬다.

       실제로 그 때문에 예산 계획에 롱테일만 남았고, 2주 예상 클릭이 1회짜리로
       채워졌다(대표님 지적 2026-09-21). 진입가로 미리 지우면 **클릭이 나는 큰
       검색어가 통째로 사라진다.** 얼마면 뜨는지는 지워 놓고 물을 수 없다.

    `ad_targets` 와 다른 것이다 — 그쪽은 「지금 광고로 살 것」이고, 이쪽은
    「값을 물어볼 것」이다.
    """
    if routed is None or routed.empty or "채널" not in routed.columns:
        return pd.Series(True, index=(routed.index if routed is not None else None))
    채널 = frames.text(routed, "채널")
    권역밖 = (채널 == SKIP) & frames.text(routed, "채널사유").str.contains("권역", na=False)
    return (채널 != NOISE) & ~권역밖


def content_targets(routed: pd.DataFrame) -> pd.DataFrame:
    """글로 먹을 것만. 광고비가 들지 않는 쪽."""
    if routed is None or routed.empty or "채널" not in routed.columns:
        return routed
    return routed[routed["채널"].isin([CONTENT, BOTH])].copy()


def limits() -> list[str]:
    """이 배정을 읽을 때 함께 봐야 하는 것 (설계 원칙 2)."""
    return [
        "블로그 문서수는 토큰 매칭이라 '이 키워드를 노린 글 수'가 아닙니다. "
        "흔한 말이 섞이면 실제보다 많이 잡힙니다. 그래서 글을 '권하지 않는' 근거로만 쓰고, "
        "광고를 막는 근거로는 쓰지 않았습니다.",
        f"블로그 상한 기본값은 측정된 값이 아니라 잠정치입니다. "
        f"사무소 글이 실제로 몇 건짜리 검색어에서 상위에 들었는지가 쌓이면 그 값으로 바꿔야 합니다.",
        "진입가 상한은 예산에서 역산한 값입니다. 예산이 바뀌면 배정도 바뀝니다.",
        "'건너뜀'이 많이 나오는 것은 고장이 아닙니다. 지금 살 만한 것이 없다는 뜻입니다.",
    ]
