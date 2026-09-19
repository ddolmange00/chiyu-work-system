"""기기 면(모바일 / PC) — «어느 검색어를 어느 순서로» 를 기기마다 따로 낸다.

## 왜 이 모듈이 생겼나 (2026-08-27)

#058 에서 광고 탭을 두 면으로 갈랐다. 그런데 그때 갈린 것은 **순서뿐**이었다.
어떤 검색어가 표에 드는가는 여전히 뭉친 값으로 정해지고 있었다. 재보니
그게 문제였다.

    표              뭉침   모바일   PC   겹침   한쪽에만
    추천 순위        104     92     95    87     13%
    저경쟁            41     35     36    35      2%
    클릭률 탈락        18     16      8     8     50%
    예산배분          29     21     30     9     78%
    진입갭             7      3     21     1     95%
    클릭률 상위        17     10      0     0    100%

**진입갭은 PC 에서 21개인데 화면에는 7개(뭉침)만 있었고, 클릭률 상위는
PC 면에서 0개가 맞는데 10개가 나오고 있었다.** 순서를 갈라 놓고 구성원을
안 갈랐으니, PC 면을 보는 사람은 «PC 기준» 이라는 제목 아래 **모바일 판단을
읽고 있었다.** 순서가 다른 것보다 이쪽이 나쁘다 — 없는 것을 있다고 한다.

## 🔴 «기기별을 모르는 것» 을 버리지 않는다

`devsplit.apply()` 는 기기별을 모르는 줄을 뺀다(네이버가 검색량을 안 갈라
줬거나 기기별 진입가를 못 받은 것). 그것을 그대로 두면 그 검색어는 **모바일
면에도 PC 면에도 안 나온다** — 면이 둘뿐이라 갈 곳이 없다.

그래서 이 모듈은 두 벌을 만들어 **이어 붙인다.**

    앞   기기별로 판단한 줄      `기기별` 칸이 비어 있다
    뒤   뭉친 값으로 판단한 줄   `기기별 == "미상"`

뒤쪽은 «그 기기 얘기» 가 아니다. **뭉친 값으로 본 것**이고, 화면이 그렇게
말해야 한다. 숨기지 않되 같은 것인 척도 하지 않는다.

## 여기서 가르지 못하는 것 — 먼저 밝힌다

    미공개 롱테일    PC·모바일 검색량이 **둘 다** 가려져 있다. 질병 롱테일
                    1,566개 중 기기별 값을 아는 것은 **44개(2.8%)** 다.
                    그래서 「검색량이 가려진 자리」는 두 면에 같은 내용이 나온다
    블로그·지식iN    문서 «개수» 는 기기 개념이 없고, 지식iN 모바일은
                    자바스크립트로 그려서 읽을 수 없다 (`kin3.DEVICE_NOTE`)
    성과 탭          네이버 `breakdown=pcMobile` 이 **아직 미검증**이다
                    (`api.stats_breakdown` 주석). 계정이 전부 중지라 0행이
                    «축이 안 됨» 인지 «데이터 없음» 인지 못 가른다. 검증
                    전에는 이 축에 기대는 기능을 만들지 않는다
    지갑·문구 초안    금액 배분과 소재 규격에는 기기 개념이 없다
"""

from __future__ import annotations

import pandas as pd

from . import actions, adscore, devsplit

# 화면의 예산배분 표가 쓰는 기준 예산. `build_html` 과 같은 값을 쓴다.
SPLIT_BUDGET = 300_000

MARK = "기기별"          # 열 이름. 빈 값 = 그 기기로 판단함 / "미상" = 뭉친 값
UNKNOWN = "미상"


def _mark(df: pd.DataFrame | None, flag: str) -> pd.DataFrame:
    if df is None or df.empty:
        return pd.DataFrame() if df is None else df
    d = df.copy()
    d[MARK] = flag
    return d


def _join(a: pd.DataFrame, b: pd.DataFrame) -> pd.DataFrame:
    """기기별로 판단한 줄이 **앞**, 뭉친 값으로 판단한 줄이 **뒤**."""
    parts = [x for x in (a, b) if x is not None and not x.empty]
    if not parts:
        return pd.DataFrame()
    return pd.concat(parts, ignore_index=True)


def split_pool(pool: pd.DataFrame, dev: dict, device: str
               ) -> tuple[pd.DataFrame, pd.DataFrame]:
    """(그 기기로 판단할 수 있는 줄, 기기별을 모르는 줄)."""
    f = devsplit.apply(pool, dev, device)
    아는 = set(f["키워드"].astype(str)) if not f.empty else set()
    미상 = pool[~pool["키워드"].astype(str).isin(아는)].copy()
    return f, 미상


def build(pool: pd.DataFrame, dev: dict, device: str,
          split_budget: int = SPLIT_BUDGET,
          현재순위: dict | None = None) -> dict:
    """한 기기 면이 쓸 표를 전부 만든다.

    렌즈 표(진입갭·저가묶음·클릭률·저경쟁)는 `actions` 가 **`adtbl` 을 다시
    정렬한 것**이므로, `adtbl` 을 기기별로 만들면 전부 따라온다.
    억지로 각각 기기 인자를 받게 고치지 않는다 — 손댈 곳이 하나면 된다.
    """
    if device not in devsplit.DEVICES:
        raise ValueError(f"모르는 기기: {device!r}")

    f, 미상 = split_pool(pool, dev, device)
    a_dev = adscore.build(f, device=device)
    a_unk = adscore.build(미상)                    # 뭉친 값으로 판단

    adtbl = _join(_mark(a_dev, ""), _mark(a_unk, UNKNOWN))

    def lens(fn):
        return _join(_mark(fn(a_dev), ""), _mark(fn(a_unk), UNKNOWN))

    # 저가묶음은 표가 아니라 **합계**를 함께 내므로 이어 붙인 표로 한 번에 센다.
    bundle = actions.cheap_bundle(adtbl)

    # 1페이지 요금표 — 얼마를 내면 어디에 뜨나 (`chiyu/pagebid.py`).
    # 🔴 여기서 판정하지 않는다. 표를 넘겨주고 그쪽이 정한다.
    from . import pagebid
    # 🔴 **개수로 자르지 않는다** (2026-08-30). 60으로 잘랐더니 «이미 1페이지»
    #    줄이 정렬 뒤쪽이라 통째로 사라져 화면에 0개로 보였다 — 조건이 아니라
    #    개수가 만든 0이다(#037). 화면 쪽 「더 보기」가 알아서 접는다.
    요금표 = pagebid.rows(pool, dev, device, 현재=현재순위, limit=400)

    return {
        "기기": device,
        "요금표": 요금표,
        "adtbl": adtbl,
        "gap": lens(actions.entry_gap),
        "ctr": lens(actions.ctr_top),
        "thin": lens(actions.thin_competition),
        "bundle": bundle,
        "weak": _join(_mark(adscore.ctr_rejected(f, device=device), ""),
                      _mark(adscore.ctr_rejected(미상), UNKNOWN)),
        "split": actions.budget_split(adtbl, split_budget),
        "기기별판단": 0 if a_dev.empty else len(a_dev),
        "미상": 0 if a_unk.empty else len(a_unk),
    }


def counts(views: dict[str, dict]) -> dict:
    """두 면을 견줄 때 화면에 낼 숫자. **여기 한 곳에서만 만든다.**

    같은 것을 두 곳에서 세면 서로 다른 말을 한다 (#040·#050·#058).
    """
    key = lambda v: set(v["adtbl"]["키워드"].astype(str)) if not v["adtbl"].empty else set()
    mo, pc = key(views[devsplit.MOBILE]), key(views[devsplit.PC])
    return {"모바일": len(mo), "PC": len(pc), "겹침": len(mo & pc),
            "한쪽에만": len(mo ^ pc)}


# 화면이 «왜 면을 나눴나» 를 설명할 때 쓰는 표. 숫자는 **여기서만** 만든다.
TABLES = (("추천 순위", "adtbl"), ("진입갭", "gap"), ("클릭률 상위", "ctr"),
          ("광고 적은 자리", "thin"), ("근거 약함", "weak"))


def compare(views: dict[str, dict]) -> list[dict]:
    """표마다 «모바일 몇 개 · PC 몇 개 · 겹침 몇 개».

    🔴 이 숫자가 이 기능의 존재 이유다. 순서만 다른 줄 알았는데 **표에 드는
       검색어 자체**가 갈렸다. 화면이 그것을 보여줘야 사무소가 «왜 면이
       둘인지» 를 납득한다.
    """
    def keys(v, k):
        t = v.get(k)
        return set(t["키워드"].astype(str)) if t is not None and not t.empty else set()

    mo, pc = views[devsplit.MOBILE], views[devsplit.PC]
    out = []
    for 이름, k in TABLES:
        a, b = keys(mo, k), keys(pc, k)
        합 = len(a | b)
        out.append({"표": 이름, "모바일": len(a), "PC": len(b), "겹침": len(a & b),
                    "한쪽에만": 합 - len(a & b),
                    "다름%": 0 if not 합 else round((합 - len(a & b)) * 100 / 합)})
    return out
