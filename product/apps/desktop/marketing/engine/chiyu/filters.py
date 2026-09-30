"""키워드 필터 A~H — 이 프로젝트가 이미 조사해 둔 것을 **목적별 선별 규칙**으로.

## 왜 여럿인가

「좋은 키워드」는 하나가 아니다. 맡길 사람이 치는 말, 검색량은 가려졌지만
최저가로 1페이지에 뜨는 말, 검색은 되는데 글이 비어 있는 말 — 각각 **쓰는 곳이
다르다**(광고냐 글이냐, 대량이냐 소수냐). 하나의 점수로 줄 세우면 그 차이가
지워진다. 그래서 목적마다 필터를 나누고, 필터 안에서만 점수를 매긴다.

## 점수는 어떻게 매기나

필터마다 **2~4개의 항목**을 가중합한다. 항목은 전부 워크북·창고에 **실제로 있는
열**이고, 값은 **그 필터 안의 백분위**(0~1)로 바꿔 더한다 — 검색량 10,000과
문서수 300처럼 단위가 다른 것을 섞으려면 순위밖에 없다. 결과는 0~100점이고,
등급은 `scoring.GRADE_QUANTILES`(상위 10% S · 30% A · 60% B · 나머지 C)를 쓴다.

⚠️ 그래서 **필터끼리 점수를 비교하면 안 된다.** A 의 90점과 C 의 90점은 각자
무리 안에서 앞쪽이라는 뜻일 뿐이다.

## 🔴 가중치에 대하여

가중치는 **측정값이 아니라 설계 선택**이다. 필터의 목적을 가장 직접 말하는
항목에 큰 몫을 줬다. 사무소가 바꾸면 `키워드_선별기준.json` 의 `필터` 칸에
저장되고, 그때부터 그 값으로 줄이 선다. 기본값을 바꾼 사실은 화면에 그대로
보인다.

## 🔴 쓰지 않는 것

- **검색의도 가중치** — `scoring.py`·`hidden.py` 가 근거 없음으로 지운 곱셈이다.
  의도는 필터 A 의 **조건**(무엇을 담나)에는 쓰지만 점수에는 쓰지 않는다.
- **진입가의 절대값** — 사무소 실측(#070)에서 중앙값 214배 비쌌다. 필터 안의
  **순서**(어느 쪽이 더 경쟁이 센가)로만 쓴다.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable

import pandas as pd

from .channel import OFFICE_AREA
from .scoring import GRADE_QUANTILES

MASKED_NOTE = "10회 미만"          # 검색량비고에 이 말이 있으면 네이버가 가린 줄
HIRE_WORDS = ("노무사", "노무법인", "선임", "수임", "수수료", "착수금", "성공보수")
CASE_WORDS = ("산재", "산업재해")
# 🔴 노무사가 대리할 수 없는 절차. 공인노무사의 직무는 행정기관에 대한 신청·청구
#    (이의신청·심사청구 포함) 대리까지이고, **법원 소송 대리는 변호사 몫**이다.
#    「산재소송」을 친 사람은 변호사를 찾는다 — 노무사 착수로 이어지지 않는다.
LAWYER_ONLY = ("소송",)


# ── 항목(점수 재료) ─────────────────────────────────────────────────────────
# 전부 «큰 쪽이 좋다» 로 맞춘 0~1 값을 돌려준다. 백분위는 필터 안에서 다시 매긴다.
def _pct(series: pd.Series, *, missing: float = 0.0) -> pd.Series:
    ranked = pd.to_numeric(series, errors="coerce").rank(pct=True, method="average")
    return ranked.fillna(missing)


COMPONENTS: dict[str, dict[str, Any]] = {
    "검색량": {
        "label": "월 검색량",
        "how": "네이버 검색광고 키워드도구의 월 검색량. 가려진 줄은 맨 아래로 친다",
        "fn": lambda d: _pct(d["vol"], missing=0.0),
    },
    "광고주": {
        "label": "광고주 수",
        "how": "지금 이 검색어에 붙은 광고 수(0~10). 남이 돈을 건다 = 수요가 증명됐다",
        "fn": lambda d: _pct(d["ads"], missing=0.0),
    },
    "광고적음": {
        "label": "광고가 적음",
        "how": "광고 수가 적을수록 1. 경쟁이 비어 있다는 뜻이다",
        "fn": lambda d: 1 - pd.to_numeric(d["ads"], errors="coerce").fillna(10).clip(0, 10) / 10,
    },
    "경쟁약함": {
        "label": "경쟁이 약함",
        "how": "진입가가 낮을수록 1. 🔴 절대값은 실측과 214배 어긋났으므로(#070) 필터 안의 순서로만 쓴다. 모르면 0.5",
        "fn": lambda d: 1 - _pct(d["entry"], missing=0.5),
    },
    "구체성": {
        "label": "구체성",
        "how": "질병과 직종이 둘 다 들어 있으면 1, 하나면 0.5. 「요양보호사 허리디스크」처럼 좁을수록 사정이 분명하다",
        "fn": lambda d: (d["disease"].astype(bool).astype(float)
                         + d["job"].astype(bool).astype(float)) / 2,
    },
    "창고노출": {
        "label": "추정 노출",
        "how": "창고(네이버 예상 성과)에서 클릭당 상한 안의 최대 노출. 네이버 추정은 보수적이다",
        "fn": lambda d: _pct(d["wh_imp"], missing=0.0),
    },
    "창고클릭": {
        "label": "추정 2주 클릭",
        "how": "창고 노출 × 클릭률. 확장검색을 못 세므로 실제는 이보다 많을 수 있다",
        "fn": lambda d: _pct(d["wh_clicks"], missing=0.0),
    },
    "글적음": {
        "label": "블로그 글이 적음",
        "how": "블로그 문서수가 적을수록 1. 토큰 매칭 값이라 순서로만 쓴다(divergence.py)",
        "fn": lambda d: 1 - _pct(d["blog"], missing=1.0),
    },
    "수요대비글": {
        "label": "검색 대비 글",
        "how": "월 검색량 ÷ (블로그 문서수+1). 찾는 사람에 비해 글이 모자란 정도",
        "fn": lambda d: _pct(pd.to_numeric(d["vol"], errors="coerce")
                             / (pd.to_numeric(d["blog"], errors="coerce") + 1), missing=0.0),
    },
    "클릭률": {
        "label": "실측 클릭률",
        "how": "네이버가 준 모바일 클릭률. 월 검색 200회 미만은 쓰지 않는다(adscore — 20회 중 4회는 20%가 아니다)",
        "fn": lambda d: _pct(d["ctr"], missing=0.0),
    },
}


@dataclass
class Filter:
    id: str
    name: str
    what: str                                  # 한 줄 — 무엇을 담나
    channel: str                               # 광고 · 글 · 광고+글
    basis: list[str]                           # 근거 — 조사·실측·지시
    weights: dict[str, float]                  # 항목 → 가중치
    params: dict[str, float] = field(default_factory=dict)
    cond: Callable[[pd.DataFrame, dict[str, float]], pd.Series] | None = None
    cond_text: Callable[[dict[str, float]], str] | None = None
    caution: str | None = None
    source: str = "all"                        # all · local(지역·간판 시트)


def _hire(d: pd.DataFrame) -> pd.Series:
    k = d["kw"].str.replace(" ", "", regex=False)
    hire = k.apply(lambda s: any(w in s for w in HIRE_WORDS))
    counsel = k.str.contains("상담") & k.apply(lambda s: any(c in s for c in CASE_WORDS))
    return hire | counsel


def _lawyer(d: pd.DataFrame) -> pd.Series:
    return d["kw"].apply(lambda s: any(w in s for w in LAWYER_ONLY))


# 동네 말이 **노무사를 찾는 말**인지. 지역·간판 시트에는 「관악구정형외과」
# 「영등포보청기」처럼 산재 시드에서 뻗어 나간 병원·기기 간판어가 섞여 있다.
LOCAL_CONTEXT = ("노무사", "노무법인", "산재", "산업재해", "근로복지", "노동")


def _office_local(d: pd.DataFrame) -> pd.Series:
    """사무소 권역으로 **시작하는** 노무·산재 말.

    🔴 지명은 **맨 앞에 올 때만** 지역으로 읽는다(`channel.py` 와 같은 규칙).
       시트의 권역 표시(○)는 포함 여부로 매겨져 「무리한**동작**노무사」가
       동작구로 잡혀 있었다 — 「손목터널증후**군산**재」가 군산으로 잡히던 것과
       같은 이음매 함정이다.
    """
    k = d["kw"].str.replace(" ", "", regex=False)
    starts = k.str.startswith(OFFICE_AREA)
    context = k.apply(lambda s: any(w in s for w in LOCAL_CONTEXT))
    return d["area"] & starts & context


def _blog_gap(d: pd.DataFrame, p: dict[str, float]) -> pd.Series:
    """검색량 조건을 넘은 말 **안에서** 문서수가 적은 쪽.

    🔴 전체에서 문서수 순위를 매기면 문서가 적은 쪽은 거의 전부 검색량이 가려진
       말이다 — 그 뒤에 검색량 조건을 걸면 남는 것이 없다(실측 3개). 「찾는 사람은
       있는데 글이 적은」 말을 고르려면 **찾는 사람이 있는 말끼리** 비교해야 한다
       (`divergence.py` 의 교훈 — 백분위는 넘겨받은 무리 안에서 계산된다).
    """
    demand = (pd.to_numeric(d["vol"], errors="coerce").fillna(0)
              >= p.get("최소검색량", 50)) & d["blog"].notna()
    out = pd.Series(False, index=d.index)
    if demand.any():
        rank = pd.to_numeric(d.loc[demand, "blog"], errors="coerce").rank(pct=True)
        out.loc[demand] = rank <= p.get("문서수상위컷", 0.5)
    return out


FILTERS: list[Filter] = [
    Filter(
        "A", "확실한 말", "이 말을 치고 연락한 사람은 사건을 맡긴다", "광고",
        ["대표님 지시(2026-09-21) — 「검색량 적어도 착수율 90% 넘을 말을 노려라」",
         "법률 의뢰형 검색어는 클릭의 12~18%가 문의, 정보형은 2~4% (Legal Brand Marketing)",
         "scoring.py 전략 전제 — 「불승인·재심사 계열이 최우선 공략군」",
         "공인노무사 직무 범위 — 소송 대리는 변호사 몫이라 「소송」이 든 말은 뺀다"],
        # 검색량을 넣은 이유 — 넷만으로는 구체성 0·광고주 7·진입가 모름·노출 0 인 줄이
        # 한 점수에 몰려 A 등급 칸이 통째로 비었다(S25 A0, 2026-09-21). 같은 확실한
        # 말이면 더 자주 검색되는 쪽이 문의 기회도 많다.
        {"구체성": 0.30, "검색량": 0.20, "광고주": 0.20, "경쟁약함": 0.15, "창고노출": 0.15},
        cond=lambda d, p: (d["intent"].str.startswith("1_") | _hire(d)) & ~_lawyer(d),
        cond_text=lambda p: "검색의도 「최우선(불승인·재심사)」 또는 노무사·노무법인·선임·수수료·"
                            "착수금·성공보수·(산재+상담)이 든 말 · 「소송」이 든 말 제외",
        caution="하나하나는 검색량이 적습니다. 한 개씩 보지 말고 **묶음**으로 보십시오 — "
                "클릭당 과금이라 안 눌리면 돈이 안 나갑니다.",
    ),
    Filter(
        "B", "숨은 말", "네이버가 검색량을 가려 남들이 엑셀에서 지우는 말", "광고",
        ["hidden.py — 검색량이 가려지면 대행사·경쟁 법인이 필터로 지운다",
         "사무소 실측 #070 — 16개 중 13개가 70~200원 입찰로 1페이지, 90일 광고비 10,129원"],
        {"구체성": 0.40, "광고주": 0.30, "경쟁약함": 0.30},
        # 광고주가 1개라도 붙어 있어야 수요가 증명된 것이다(`channel.route` 의
        # 「진입가 미상 + 자리 ≥ 1 → 광고」 와 같은 규칙). 0개까지 담았더니 1,577개가
        # 담기고 맨 위가 전부 광고주 0개였다(2026-09-21).
        params={"최소광고주": 1},
        cond=lambda d, p: d["masked"] & (pd.to_numeric(d["ads"], errors="coerce").fillna(0)
                                         >= p.get("최소광고주", 1)),
        cond_text=lambda p: f"검색량이 「10회 미만(미공개)」 · 광고주 {int(p.get('최소광고주', 1))}개 이상",
        caution="한 개당 월 0.2클릭 수준입니다(hidden.py). **몇 개만 켜면 의미가 없고, "
                "최저가로 많이 켜야 성립합니다.** 3개월 뒤 노출 합계가 0 에 가까우면 이 "
                "갈래는 접습니다.",
    ),
    Filter(
        "C", "글 빈자리", "검색은 되는데 블로그 글이 적은 말", "글",
        ["대표님 조건(2026-09-21) — 「검색량도 높고 등록 게시글 적고」",
         "divergence.py — 광고 축(돈)과 블로그 축(글)의 괴리. 문서수는 토큰 매칭이라 순서로만"],
        {"검색량": 0.40, "글적음": 0.30, "수요대비글": 0.30},
        params={"최소검색량": 50, "문서수상위컷": 0.5},
        cond=lambda d, p: _blog_gap(d, p),
        cond_text=lambda p: f"월 검색 {int(p.get('최소검색량', 50))}회 이상인 말 가운데 블로그 "
                            f"문서수가 적은 쪽 {int(p.get('문서수상위컷', 0.5) * 100)}%",
        caution="블로그 문서수는 「이 말을 노린 글 수」가 아니라 토큰이 겹치는 글 수입니다. "
                "순서로만 읽으십시오.",
    ),
    Filter(
        "D", "큰 말", "검색량이 커서 클릭을 모을 수 있는 말", "광고",
        ["budget_plan 「한 칸씩 올려 사기」 — 검색어당 2주 10클릭을 먼저 넘긴다",
         "예상 성과 창고 — 네이버에 입찰가 10단으로 직접 물은 노출"],
        {"검색량": 0.40, "창고클릭": 0.40, "경쟁약함": 0.20},
        params={"최소검색량": 1000},
        cond=lambda d, p: pd.to_numeric(d["vol"], errors="coerce").fillna(0)
                          >= p.get("최소검색량", 1000),
        cond_text=lambda p: f"월 검색 {int(p.get('최소검색량', 1000)):,}회 이상",
        caution="클릭은 많이 나지만 방법·절차를 알아보는 사람이 섞여 있습니다. 착수는 A 보다 "
                "훨씬 낮게 보십시오.",
    ),
    Filter(
        "E", "광고 빈자리", "찾는 사람은 있는데 광고주가 적은 말", "광고",
        ["adpick.py 「광고 적은 자리」 표 — 광고탭에서 이미 쓰던 기준",
         "channel.route — 광고주가 1개라도 있으면 수요는 증명된 것"],
        {"검색량": 0.60, "광고적음": 0.40},
        params={"최소검색량": 30, "광고주하한": 1, "광고주상한": 3},
        cond=lambda d, p: ((pd.to_numeric(d["vol"], errors="coerce").fillna(0)
                            >= p.get("최소검색량", 30))
                           & pd.to_numeric(d["ads"], errors="coerce").fillna(-1)
                           .between(p.get("광고주하한", 1), p.get("광고주상한", 3))),
        cond_text=lambda p: f"월 검색 {int(p.get('최소검색량', 30))}회 이상 · 광고주 "
                            f"{int(p.get('광고주하한', 1))}~{int(p.get('광고주상한', 3))}개",
    ),
    Filter(
        "F", "누르는 말", "검색 결과에서 실제로 광고를 누르는 비율이 높은 말", "광고",
        ["adscore.py — 네이버가 주는 모바일 클릭률 실측이 가장 직접적인 전환 신호",
         "표본 하한 월 200회 — 월 20회짜리의 20.69%는 「20회 중 4회」라 의미가 없다"],
        {"클릭률": 0.60, "검색량": 0.40},
        params={"최소검색량": 200},
        cond=lambda d, p: ((pd.to_numeric(d["vol"], errors="coerce").fillna(0)
                            >= p.get("최소검색량", 200)) & d["ctr"].notna()),
        cond_text=lambda p: f"월 검색 {int(p.get('최소검색량', 200))}회 이상 · 모바일 클릭률 있음",
    ),
    Filter(
        "G", "직종×질병", "누가 어디가 아픈지 다 들어 있는 말", "광고+글",
        ["scoring.py 전략 전제 — 「질병명×산재 롱테일 30~50개 분산이 핵심」",
         "segments.py 「고객군별」 시트 — 직종으로 사정을 좁힌다"],
        # 글적음을 넣은 이유 — 이 무리는 대부분 검색량이 가려지고 광고주도 없어
        # 셋만으로는 61개가 한 점수에 몰렸다. 글로도 쓰는 갈래라 글 쪽 신호가 맞다.
        {"광고주": 0.30, "경쟁약함": 0.25, "검색량": 0.25, "글적음": 0.20},
        cond=lambda d, p: d["disease"].astype(bool) & d["job"].astype(bool),
        cond_text=lambda p: "매칭 질병과 매칭 직종이 둘 다 있는 말",
    ),
    Filter(
        "H", "우리 동네", "사무소 권역(구로·금천·영등포·관악·동작)을 넣어 찾는 말", "광고",
        ["사무소 실측 #070 — 「구로노무사」 70원 입찰로 90일 13만 노출·평균 2.8위(실적 1위)",
         "channel.OFFICE_AREA — 권역 밖 지역어는 광고로 사지 않는다"],
        {"검색량": 0.50, "광고주": 0.50},
        cond=lambda d, p: _office_local(d),
        cond_text=lambda p: "구로·금천·영등포·관악·동작으로 **시작하고** 노무사·산재·노동이 든 말",
        caution="「구로노무사」는 산재라는 말이 없어 관련 판정에서 빠져 있었습니다 — "
                "이 필터는 지역·간판 시트에서 따로 읽습니다. 병원·보청기 같은 간판어와 "
                "「무리한동작」처럼 지명이 중간에 낀 말은 뺐습니다.",
        source="local",
    ),
]
BY_ID = {f.id: f for f in FILTERS}


# ── 표 만들기 ───────────────────────────────────────────────────────────────
def _text(df: pd.DataFrame, name: str) -> pd.Series:
    if name not in df:
        return pd.Series("", index=df.index)
    return df[name].fillna("").astype(str).str.strip().replace("nan", "")


def _num(df: pd.DataFrame, name: str) -> pd.Series:
    if name not in df:
        return pd.Series(float("nan"), index=df.index)
    return pd.to_numeric(df[name], errors="coerce")


def _ladder(entry: dict[str, Any]) -> dict[int, float]:
    out: dict[int, float] = {}
    for device in ("MOBILE", "PC"):
        for bid, cell in (entry.get(device) or {}).items():
            imp = (cell or {}).get("imp")
            if imp is None:
                continue
            try:
                out[int(bid)] = out.get(int(bid), 0.0) + float(imp)
            except (TypeError, ValueError):
                continue
    return out


def frame(pool: pd.DataFrame, local: pd.DataFrame, blog: dict[str, int | None],
          ladders: dict[str, Any], bid_cap: int, days: int = 14,
          ctr_default: float = 1.2,
          ctr_map: dict[str, float] | None = None,
          month_days: float = 30.4) -> pd.DataFrame:
    """필터가 읽는 한 장짜리 표. 워크북 · 블로그 문서수 · 창고를 **키워드로 붙인다.**

    `pool` 은 광고 대상(관련 · 기관/서식 아님 · 권역 밖 아님), `local` 은 지역·간판
    시트에서 사무소 권역인 줄이다. 둘을 합치되 같은 말이면 `pool` 쪽을 쓴다.
    """
    def _base(d: pd.DataFrame, area: bool) -> pd.DataFrame:
        vol = _num(d, "총검색량")
        note = _text(d, "검색량비고")
        masked = note.str.contains(MASKED_NOTE, regex=False)
        return pd.DataFrame({
            "kw": _text(d, "키워드"),
            # 가려진 줄의 총검색량 18 은 `parse_count` 가 만든 합성값이다(hidden.py).
            # 점수에 검색량으로 넣지 않는다 — 없는 수요를 만든다.
            "vol": vol.where(~masked),
            "masked": masked,
            "vol_note": note,
            "ads": _num(d, "노출광고수"),
            "entry": _num(d, "최소노출입찰가"),
            "cpc": _num(d, "예상CPC"),
            "ctr": _num(d, "모바일클릭률").where(vol.fillna(0) >= 200),
            "intent": _text(d, "검색의도"),
            "disease": _text(d, "매칭질병"),
            "job": _text(d, "매칭직종"),
            "grade": _text(d, "추천등급"),
            "area": area,
            # 광고 대상 표에서 온 줄인가. 동네 필터(H)만 지역·간판 시트 줄을 보고,
            # 나머지 필터는 광고 대상 표의 줄만 본다 — 「구로노무사」가 A~G 에
            # 섞이면 관련 판정을 건너뛴 셈이 된다.
            "in_pool": not area,
        })

    rows = [_base(pool, False)]
    if local is not None and not local.empty:
        in_area = _text(local, "사무소권역") == "○"
        rows.append(_base(local[in_area], True))
    out = pd.concat(rows, ignore_index=True)
    out = out[out["kw"] != ""]
    # 같은 말이 두 시트에 있으면 광고 대상 쪽 값을 쓰고, 동네 표시만 살린다.
    area = out.groupby("kw")["area"].any()
    in_pool = out.groupby("kw")["in_pool"].any()
    out = out.drop_duplicates("kw", keep="first").set_index("kw")
    out["area"], out["in_pool"] = area, in_pool
    out = out.reset_index()

    out["blog"] = out["kw"].map(lambda k: blog.get(k))
    out["blog"] = pd.to_numeric(out["blog"], errors="coerce")

    # 🔴 클릭은 `console_data._ctr_by_keyword` 와 **같은 표**로 센다. 「한도로
    #    고르기」와 이 화면이 같은 검색어에 다른 클릭 수를 말하면 안 된다.
    wh_imp, wh_clicks, wh_bid = [], [], []
    for kw in out["kw"]:
        ladder = _ladder(ladders.get(kw) or {})
        usable = {b: v for b, v in ladder.items() if b <= bid_cap and v >= 1}
        rate = (ctr_map or {}).get(kw, ctr_default) / 100
        if usable:
            top = max(usable)
            wh_imp.append(usable[top])
            # 한 달 길이는 부르는 쪽(`console_data.LADDER_MONTH_DAYS`)이 준다 —
            # 두 화면이 같은 자로 펴야 같은 클릭이 나온다.
            wh_clicks.append(round(usable[top] * days / month_days * rate, 1))
            wh_bid.append(min(usable))
        else:
            wh_imp.append(0.0 if ladder else float("nan"))
            wh_clicks.append(0.0 if ladder else float("nan"))
            wh_bid.append(float("nan"))
    out["wh_imp"], out["wh_clicks"], out["wh_bid"] = wh_imp, wh_clicks, wh_bid
    return out


def _grades(score: pd.Series) -> pd.Series:
    """필터 안의 순위로 S/A/B/C. `scoring.assign_grades` 와 같은 경계를 쓴다."""
    if score.empty:
        return pd.Series(dtype=str)
    # 동점 덩어리를 맨 아래(min)로 두면 A 칸이 통째로 비었다(S25 A0 — 2026-09-21).
    # 덩어리의 **가운데 순위**를 준다.
    pct = score.rank(pct=True, method="average")
    s_cut, a_cut, b_cut = GRADE_QUANTILES
    return pct.map(lambda p: "S" if p > s_cut else "A" if p > a_cut
                   else "B" if p > b_cut else "C")


def resolve(overrides: dict[str, Any] | None) -> list[Filter]:
    """저장된 기준(`키워드_선별기준.json` 의 `필터`)을 덮어 쓴 필터들."""
    out = []
    for base in FILTERS:
        saved = (overrides or {}).get(base.id) or {}
        weights = {**base.weights, **{k: float(v) for k, v in (saved.get("가중치") or {}).items()
                                      if k in COMPONENTS}}
        params = {**base.params, **{k: float(v) for k, v in (saved.get("조건") or {}).items()
                                    if k in base.params}}
        out.append(Filter(**{**base.__dict__, "weights": weights, "params": params}))
    return out


def run(table: pd.DataFrame, overrides: dict[str, Any] | None = None) -> dict[str, Any]:
    """필터마다 담긴 줄 전부와 점수·등급. 필터 사이의 교집합도 센다."""
    filters = resolve(overrides)
    member: dict[str, list[str]] = {}
    results: dict[str, pd.DataFrame] = {}
    for f in filters:
        base = table if f.source == "local" else table[table["in_pool"]]
        mask = f.cond(base, f.params) if f.cond else pd.Series(True, index=base.index)
        hit = base[mask.fillna(False)].copy()
        total = sum(f.weights.values()) or 1.0
        parts = {}
        for name, weight in f.weights.items():
            parts[name] = COMPONENTS[name]["fn"](hit).clip(0, 1) if not hit.empty else pd.Series(dtype=float)
        score = sum(parts[name] * weight for name, weight in f.weights.items()) / total
        hit["score"] = (score * 100).round(1) if not hit.empty else score
        for name in f.weights:
            hit[f"항목:{name}"] = parts[name].round(3)
        hit["grade"] = _grades(hit["score"])
        hit = hit.sort_values("score", ascending=False)
        hit["rank"] = range(1, len(hit) + 1)
        results[f.id] = hit
        for kw in hit["kw"]:
            member.setdefault(kw, []).append(f.id)
    return {"filters": filters, "results": results, "member": member}
