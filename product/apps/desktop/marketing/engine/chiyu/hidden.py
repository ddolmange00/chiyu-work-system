"""미공개 롱테일 — 남들이 엑셀에서 필터로 지우는 구간.

# 🔴🔴 2026-08-26 정정 — 이 모듈의 전제가 하나 틀렸다

이 파일은 원래 **"미공개 롱테일 독점"** 이었다. 근거는 "진입가가 70원이니
70원이면 노출된다" 였다. **그 해석이 틀렸다.**

    존재하지 않는 말로 시험했다.
        근로복지공단불승인        70원
        뿌슝빠슝산재불승인        70원   ← 지어낸 말
        산재불승인             9,720원   ← 경쟁이 있으면 진짜 값

    **70원은 네이버 파워링크의 시스템 최저가**다. 줄 정보가 없을 때 나오는
    바닥값이지 "이 값이면 노출된다"는 약속이 아니다.

무엇이 살아남고 무엇이 죽었나

    죽음 — "70원에 387개를 켠다"는 계산의 **효과** 부분.
           비용은 맞지만 노출은 근거가 없다.
    삼   — **손실 위험이 낮다**는 것. 클릭당 과금이라 노출이 없으면 지출도 없다.

    그래서 이 구간은 **«확실한 우위»가 아니라 «값싼 실험»** 이다.
    화면 문구도 그렇게 고쳤다 (`opspanel.hidden_html`).

    확답은 하나뿐이다 — **20개만 켜고 한 달 뒤 노출 수를 본다.**
    이 파일의 어떤 계산으로도 대신할 수 없다.


## 무엇이 문제였나

질병 롱테일 1,087개 중 **87~90%는 네이버가 검색량을 가린다**(월 10회 미만).
그리고 이 도구는 그 구간을 **세 번 연속으로 떨어뜨리고 있었다.**

    ① `analyze.select_cpc_targets()`
         `총검색량 >= min_monthly_volume`(기본 20)로 CPC 조회 대상을 고른다.
         그런데 PC·모바일이 둘 다 가려지면 `parse_count("< 10")` 이 각각 9 를
         돌려주므로 총검색량은 **18**이다. **18 < 20** — 2 포인트 차이로 탈락한다.
         → 최소노출입찰가가 조회되지 않는다.

    ② `adscore.build()`
         `검색량비고`가 비어있지 않은 행(=미공개)을 명시적으로 제외한다.
         이건 **옳은 결정이다** — 가성비("1만원에 몇 명")는 검색량 없이 계산할 수
         없다. 다만 그래서 미공개는 광고 후보표에 아예 등장하지 못한다.

    ③ `adpush.plan()`
         `진입가 <= 0` 이면 "진입가 없음"으로 건너뛴다.
         ①에서 조회되지 않았으므로 여기까지 와도 자동 탈락이다.

## 왜 줍는가

검색량이 가려졌다는 것은 **가치가 없다는 뜻이 아니라 값이 안 보인다는 뜻**이다.
그리고 값이 안 보이면 **대행사와 경쟁 법인은 그 줄을 지운다.** 관리 비용이
광고비보다 비싸기 때문이다. 즉 그 구간에는 **입찰 경쟁이 없다.**

자동화로 관리 비용을 0 에 가깝게 만들면 그 구간을 통째로 가져올 수 있다.
이것이 이 사무소 예산(월 10만원)에서 가능한 가장 큰 우위다.

## 그래서 판단 기준을 바꾼다

가성비 표(`adscore`)는 **검색량 × 클릭률**로 "몇 명 들어오나"를 잰다.
이 표는 그 질문을 하지 않는다. 대신 이렇게 묻는다.

    "이 키워드를 **얼마에 소유할 수 있는가**"

    정렬 기준 : 상병 관련도 × 검색의도 (검색량 **아님**)
    선별 기준 : 최소노출입찰가 ≤ 지갑 상한
    전략      : 상위 N개가 아니라 **전부 켜기**

## ⚠️ 한계 — 이 전략은 검증되지 않은 가정 두 개 위에 있다

**가정 1. 미공개 구간에도 실제 검색이 존재한다.**
    미공개는 "월 10회 미만"이지 "0회"가 아니다. 그러나 실제로 0 에 가까울 수도
    있다. 우리가 쓰는 총검색량 18 은 `parse_count` 가 만든 **합성값**이다
    (가려진 값 각각을 9 로 침). 진짜 값은 2 일 수도 18 일 수도 있다.

**가정 2. 이 구간의 클릭 1건은 일반 클릭보다 가치가 높다.**
    `요양보호사 허리디스크 산재 불승인` 같은 검색어는 의도가 극도로 구체적이라
    상담 전환율이 높을 것이라는 추정. **전환 측정이 없어(T-01) 확인 불가.**

**산술적으로 불리한 쪽도 적는다.**
    미공개 키워드 1개의 월 기대 클릭 = 18 × 1.2%(FALLBACK_CTR) ≈ **0.22회**.
    100개를 켜야 월 22 클릭이다. **소수를 켜는 것은 의미가 없고, 대량으로만
    성립한다.** 이것이 이 모듈이 `MAX_KEYWORDS`(20) 를 따르지 않는 이유다.

**폐기 조건을 미리 적어둔다.**
    3개월 가동 후 미공개 키워드군의 **실제 노출 합계가 0 에 수렴하면**
    가정 1 이 기각된 것이므로 이 전략 전체를 폐기한다.
    판정은 `performance.py` 의 실측으로 한다. 추측으로 연장하지 않는다.
"""

from __future__ import annotations

from typing import Callable

import pandas as pd

from . import frames
from .adscore import AD_NOISE, FALLBACK_CTR, MIN_BID_FLOOR

# 가려진 검색량의 합성 상한. PC·모바일 각각 "< 10" → parse_count 가 9 를 준다.
# 실제 값은 이보다 작을 수 있다 — 비용 추정에서는 **큰 쪽**을 쓰는 것이 보수적이다.
MASKED_VOLUME_CEILING = 18

# 한 번에 조회할 최대 개수. exposure_minimum_bid 는 배치 호출이지만 호출 수가
# 곧 시간이고 API 부하다. 월 1회 실행이므로 넉넉히 잡되 무제한은 아니다.
DEFAULT_SCAN_LIMIT = 400

# 🔴 의도 가중치를 **쓰지 않는다.** 처음에는 {1:1.30, 2:1.10, 3:0.90, 0:0.70} 을
#    뒀다가 뺐다. 세 가지 이유가 전부 #026 의 교훈과 겹친다.
#
#    ① **한 번 지운 곱셈을 되살리는 것이다.** #026 이 `{1:1.40, 2:1.15, 3:0.85}` 를
#       "근거 없는 것"으로 판단해 제거했다. 모양만 완만해진 같은 값을 다른 모듈에
#       다시 넣으면, 지운 이유가 사라진 게 아니라 숨은 것이다.
#
#    ② **싼 것을 두 번 센다.** 근거로 삼았던 것은 "불승인 계열이 싸다"인데,
#       이 표는 이미 `진입가 <= cap` 으로 거르고 `진입가` 오름차순으로 정렬한다.
#       싸다는 사실은 그 두 곳에 이미 반영돼 있다. 가중치를 얹으면 삼중이다.
#
#    ③ **근거로 쓸 숫자가 저장소 안에서 서로 어긋난다.** 같은 양(의도단계별 클릭률)에
#       대해 `adscore.py` 는 1_최우선 1.59% / 4_기타 1.37% 로, `scoring.py` 는
#       1_최우선 0.38%(n=2) / 4_기타 0.84% 로 적고 있다. 둘 다 맞을 수 없다.
#       어느 쪽이 맞는지 정해지기 전에는 이 양을 점수에 넣지 않는다.
#
#    대신 의도는 **정렬 동점 시 순서**와 **화면 표시**에만 쓴다. 점수를 만들지 않으므로
#    "근거 없는 곱셈"이 되지 않고, 노무사가 목록에서 무엇이 최우선인지는 볼 수 있다.
INTENT_ORDER = {1: 0, 2: 1, 3: 2, 0: 3}   # 작을수록 앞. 가중치가 아니라 순서다.

# 🔴 `AD_NOISE` 를 그대로 쓰면 이 프로젝트의 **최우선 공략군을 스스로 지운다.**
#
#    `AD_NOISE` 에는 `근로복지공단` 이 들어 있다. 기관을 찾아가려는 검색(지사·홈페이지·
#    전화번호)을 빼려는 목록이고, 그 목적은 옳다. 그런데 `data/base.txt` 는
#    `근로복지공단 불승인` 을 **「최우선 공략군: 불승인 / 재심사」 시드로 직접 넣고 있다.**
#    같은 문자열이 한쪽에서는 씨앗이고 다른 쪽에서는 잡음이다.
#
#    불승인·재심사(의도단계 1)는 이미 상담 의도가 증명된 말이다. 그 단계에는
#    기관명이 섞여 있어도 빼지 않는다.
NOISE_EXEMPT_TIERS = (1,)


def is_hidden(df: pd.DataFrame) -> pd.Series:
    """검색량이 완전히 가려진 행인지.

    `검색량비고` 가 "10회 미만(네이버 미공개)" 인 것만 고른다. PC 만 가려진
    경우는 모바일 실측이 있으므로 기존 가성비 표가 이미 다룬다.
    """
    note = df.get("검색량비고")
    if note is None:
        return pd.Series(False, index=df.index)
    return note.astype(str).str.contains("10회 미만", na=False)


def select_targets(df: pd.DataFrame, limit: int = DEFAULT_SCAN_LIMIT) -> list[str]:
    """최소노출입찰가를 조회할 미공개 키워드를 고른다.

    **검색량으로 정렬하지 않는다.** 전부 18 이라 정렬 자체가 무의미하고,
    `기능개발_기록.md` #H06 이 기록하듯 그 구간에서는 등급이 "사실상 무작위"가 된다.
    대신 관련도(이미 판정된 `관련여부`)와 의도 단계로 고른다.
    """
    if df is None or df.empty:
        return []

    hidden = df[is_hidden(df) & _relevant(df)].copy()
    if hidden.empty:
        return []

    hidden = _drop_noise(hidden)
    if hidden.empty:
        return []

    hidden["_ord"] = _intent_order(hidden)
    hidden = hidden.sort_values(["_ord", "키워드"])
    return hidden["키워드"].head(limit).tolist()


def _tier(d: pd.DataFrame) -> pd.Series:
    """의도 단계. **엑셀에서 읽은 표에서도 동작해야 한다.**

    🔴 `의도단계` 는 분석 중에만 쓰는 내부 열이라 `report.COLUMN_ORDER` 에 없다.
       즉 엑셀을 다시 읽으면 그 열이 **사라진다.** 그런데 `검색의도`("1_최우선…")는
       저장되므로, 없을 때는 그 앞자리에서 되살린다.
    """
    if "의도단계" in d.columns:
        return frames.num(d, "의도단계").fillna(0).astype(int)
    라벨 = frames.text(d, "검색의도").str.extract(r"^(\d)", expand=False)
    return pd.to_numeric(라벨, errors="coerce").fillna(0).astype(int)


def _relevant(d: pd.DataFrame) -> pd.Series:
    """관련 있는 행인지. **엑셀에서 읽은 표에서도 동작해야 한다.**

    🔴 `관련여부` 도 내부 열이라 엑셀에 없다. 그런데 `df.get("관련여부", False)` 는
       열이 없을 때 **스칼라 `False`** 를 주므로, 필터가 조용히 전부 탈락시킨다.
       실제로 그랬다 — 실데이터에서 미공개 6,365행 중 진입가가 400개나 있었는데
       결과가 0행이었다(2026-08-22).

       엑셀에는 `제외사유` 가 저장된다. 비어 있으면 관련 있는 행이다.
       둘 다 없으면 **거르지 않는다** — 이미 걸러진 시트(질병롱테일 등)를
       받았을 때 두 번 거르지 않기 위해서다.
    """
    if "관련여부" in d.columns:
        return frames.flag(d, "관련여부", default=True)
    if "제외사유" in d.columns:
        return frames.text(d, "제외사유").str.strip().eq("") | d["제외사유"].isna()
    return pd.Series(True, index=d.index)


def _intent_order(d: pd.DataFrame) -> pd.Series:
    return _tier(d).map(INTENT_ORDER).fillna(INTENT_ORDER[0])


def _drop_noise(d: pd.DataFrame) -> pd.DataFrame:
    """상담 의도가 없는 검색어를 뺀다. 단 **최우선 공략군은 면제**한다.

    `NOISE_EXEMPT_TIERS` 주석 참조 — `근로복지공단 불승인` 은 시드이면서 동시에
    `AD_NOISE` 에 걸리는 말이라, 면제 없이는 이 도구가 자기 씨앗을 지운다.
    """
    tier = _tier(d)
    noise = d["키워드"].astype(str).str.contains("|".join(AD_NOISE), na=False)
    면제 = tier.isin(NOISE_EXEMPT_TIERS)
    return d[~noise | 면제]


def enrich(df: pd.DataFrame, client, limit: int = DEFAULT_SCAN_LIMIT,
           progress: Callable[[str], None] | None = None) -> pd.DataFrame:
    """미공개 키워드의 `최소노출입찰가` 를 채운다.

    `analyze.enrich_cpc()` 는 검색량 하한 때문에 이들을 건너뛴다. 이 함수는
    **그 하한을 적용하지 않고** 진입가만 따로 받아온다.

    예상CPC(1위 노출가)는 조회하지 않는다. 이 전략은 1위를 사지 않으므로
    쓸 데가 없고, 호출만 두 배가 된다.
    """
    say = progress or (lambda msg: None)
    targets = select_targets(df, limit=limit)
    if not targets:
        say("  미공개 롱테일 대상이 없습니다.")
        return df

    say(f"\n[미공개 롱테일] {len(targets):,}개의 진입가 조회 중...")
    bids = client.exposure_minimum_bid(targets, device="MOBILE")
    say(f"  진입가 {len(bids):,}개 수집 (조회 대상의 {len(bids)/len(targets)*100:.0f}%)")

    out = df.copy()
    got = out["키워드"].map(bids)
    # 기존 값을 덮지 않는다 — 이미 채워진 행은 정상 경로로 조회된 것이다.
    현재 = frames.num(out, "최소노출입찰가")
    out["최소노출입찰가"] = 현재.fillna(got).astype("Int64")
    return out


def build(df: pd.DataFrame, cap: int, budget: int | None = None) -> pd.DataFrame:
    """독점 후보표. 진입가가 상한 이하인 미공개 키워드 **전부**.

    Args:
        cap: 진입가 상한(원). 롱테일 지갑 상한으로 받는다.
        budget: 지갑 예산. 주면 누적 비용이 예산을 넘는 지점에서 자른다.

    Returns:
        `adpush.plan()` 이 먹을 수 있는 열을 갖춘 DataFrame
        (키워드 · 진입가 · 총검색량 · 월최대비용).
    """
    빈표 = pd.DataFrame(columns=["키워드", "진입가", "총검색량", "월최대비용",
                                 "검색의도", "매칭질병", "근거"])
    if df is None or df.empty:
        return 빈표

    d = df[is_hidden(df) & _relevant(df)].copy()
    if d.empty:
        return 빈표

    d = _drop_noise(d)
    if d.empty:
        return 빈표
    bid = frames.num(d, "최소노출입찰가")
    d = d[bid.notna()].copy()
    if d.empty:
        return 빈표

    d["진입가"] = pd.to_numeric(d["최소노출입찰가"]).clip(lower=MIN_BID_FLOOR).astype(int)
    d = d[d["진입가"] <= cap].copy()
    if d.empty:
        return 빈표

    # 월최대비용 — 가려진 검색량의 **상한**(18)을 쓴다. 실제는 이보다 작다.
    # 클릭률은 FALLBACK_CTR 고정. 이 구간의 실측 클릭률(중앙값 11.81%)은
    # 분모가 한 자릿수라 신호가 아니라 잡음이다 (`adscore.CTR_MIN_VOLUME` 주석 참조).
    천장 = MASKED_VOLUME_CEILING * FALLBACK_CTR / 100
    d["총검색량"] = MASKED_VOLUME_CEILING
    d["월최대비용"] = (천장 * d["진입가"]).round().astype(int)

    # 🔴 정렬은 **진입가 오름차순이 1순위**다. 의도는 동점일 때의 순서일 뿐이다.
    #    독점 전략에서 중요한 것은 "얼마에 소유하는가"이고, 그것이 곧 몇 개를 켤 수
    #    있는가를 정한다. 의도를 1순위로 두면 비싼 최우선 키워드가 싼 것 여럿을
    #    밀어내므로, 같은 예산으로 켜는 개수가 줄어든다.
    d["_ord"] = _intent_order(d)
    d = d.sort_values(["진입가", "_ord"]).reset_index(drop=True)

    if budget is not None:
        누적 = d["월최대비용"].cumsum()
        d = d[누적 <= budget].copy()
        if d.empty:
            return 빈표

    d["근거"] = d.apply(_why, axis=1)
    keep = ["키워드", "진입가", "총검색량", "월최대비용", "검색의도",
            "매칭질병", "근거"]
    return d[[c for c in keep if c in d.columns]]


def _why(r: pd.Series) -> str:
    """노무사님께 보여줄 사유. 검색량을 자랑하지 않는다 — 없으니까."""
    bits = [f"진입가 {int(r['진입가']):,}원."]
    의도 = str(r.get("검색의도") or "")
    if 의도.startswith("1_"):
        bits.append("이미 거절당한 사람이 찾는 말입니다.")
    elif 의도.startswith("2_"):
        bits.append("신청·보상을 알아보는 단계의 말입니다.")
    bits.append("검색량이 가려진 구간이라 경쟁 광고가 거의 없습니다.")
    return " ".join(bits)


def summary(table: pd.DataFrame, cap: int) -> dict:
    """켤지 말지 판단에 필요한 것만.

    빈 표일 때도 **같은 키를 돌려준다.** 호출자가 `s["기대클릭"]` 처럼 바로
    꺼내 쓰므로, 분기마다 키 집합이 다르면 빈 표에서만 KeyError 가 난다.
    """
    비었다 = table is None or table.empty
    n = 0 if 비었다 else len(table)
    return {
        "n": n,
        "월최대비용": 0 if 비었다 else int(table["월최대비용"].sum()),
        "진입가중앙": 0 if 비었다 else int(table["진입가"].median()),
        "최우선": 0 if 비었다 else int(
            table.get("검색의도", pd.Series(dtype=str))
                 .astype(str).str.startswith("1_").sum()),
        "기대클릭": round(n * MASKED_VOLUME_CEILING * FALLBACK_CTR / 100, 1),
        "상한": cap,
    }


def as_card(table: pd.DataFrame, cap: int) -> dict:
    """#15 결정 카드용 — "N개 켤까요"."""
    s = summary(table, cap)
    if not s["n"]:
        return {"종류": "미공개롱테일", "가능": False,
                "제목": "켤 수 있는 미공개 키워드가 없습니다",
                "사유": (f"진입가가 상한 {cap:,}원 이하인 미공개 키워드를 찾지 못했습니다. "
                         "상한을 올리거나 수집을 다시 돌려보세요.")}

    예시 = table["키워드"].head(3).tolist()
    return {
        "종류": "미공개롱테일",
        "가능": True,
        "제목": f"검색량이 가려진 키워드 {s['n']}개를 켤까요?",
        "설명": (f"월 최대 {s['월최대비용']:,}원 · 진입가 중앙값 {s['진입가중앙']:,}원 · "
                 f"경쟁 광고가 거의 없는 구간입니다."
                 + (f" 그중 {s['최우선']}개는 불승인·재심사 계열입니다." if s["최우선"] else "")),
        "예시": 예시,
        "옵션": [{"값": "켠다", "표시": f"{s['n']}개 전부 켠다"},
                 {"값": "안켠다", "표시": "이번엔 안 켠다"},
                 {"값": "목록", "표시": "목록 보기"}],
        "한계": (f"이 구간은 검색량이 확인되지 않습니다. 월 기대 클릭은 전부 합쳐 "
                 f"약 {s['기대클릭']}회로 **추정**이며, 실제로는 0 에 가까울 수도 있습니다. "
                 "3개월 뒤 실제 노출로 판정합니다."),
    }
