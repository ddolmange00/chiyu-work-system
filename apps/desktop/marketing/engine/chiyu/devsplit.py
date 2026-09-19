"""기기별 보기 — 같은 검색어를 **PC 경매**와 **모바일 경매**로 따로 본다.

## 왜 이걸 만들었나

사무소가 광고그룹을 **PC 용 · 모바일 용 둘로 나눠 운영**하기로 했다
(2026-08-27). 그 전까지는 나눠 봐야 손댈 수단이 없었다 — 네이버는 검색어별
기기 입찰가를 주지 않고, 기기를 가르는 손잡이는 광고그룹의
`pcNetworkBidWeight` / `mobileNetworkBidWeight` 뿐이기 때문이다.

**그룹이 둘이 되면 그 손잡이가 둘이 된다.** 그때부터는 «이 검색어를 어느
그룹에 넣을까 · 그 그룹에 얼마를 걸까» 가 실제 결정이 되고, 기기별 숫자가
비로소 쓸모를 갖는다.

## 무엇이 갈리나 (2026-08-27 실측, 검색어 521개)

    진입가     97개가 30% 이상 갈림. 한쪽만 70원(그쪽 경매가 빔)인 것도 있다
    1위 가격   기기별로 따로 받는다
    검색량     PC 20% · 모바일 80% (발굴표 전체 기준)
    클릭률     PC 0.15% · 모바일 0.96% — **PC 가 1/8**

## 🔴 갈리지 않는 것 — 억지로 가르지 않는다

    붙은 광고 수   네이버가 기기별로 주지 않는다
    블로그 문서수   문서 «개수» 라 기기 개념이 없다
    지식iN 순위    모바일은 자바스크립트로 그려서 읽을 수 없다 (`kin3.DEVICE_NOTE`)

## ⚠️ 「모름」을 「반반」으로 읽지 않는다

발굴표는 기기별을 모르면 **총검색량을 정확히 반씩** 넣는다 — 33,434행 중
7,666행(23%)이 `PC검색량 == 모바일검색량` 이다(`산업재해` 2,880 →
1,440/1,440). 그것을 «PC 50%» 로 읽으면 판정이 **모른다는 사실 위에** 얹힌다.
그래서 그런 행은 기기별 보기에서 **뺀다** — 없는 척이 아니라, 어느 쪽인지
모르는 것을 어느 쪽이라고 말하지 않는 것이다.
"""

from __future__ import annotations

import json
from pathlib import Path

import pandas as pd

# 화면·코드에서 함께 쓰는 기기 이름. **여기 한 곳에서만 정한다.**
MOBILE, PC = "모바일", "PC"
DEVICES = (MOBILE, PC)
KEY = {MOBILE: "mo", PC: "pc"}          # HTML id·JS 에서 쓸 짧은 이름
GROUP_HINT = {MOBILE: "모바일 그룹", PC: "PC 그룹"}


def load(path: Path) -> tuple[dict[str, dict], list[dict]]:
    """`collect_device.py` 산출물 → (검색어별 값, 광고그룹 목록)."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}, []
    rows = {r["키워드"]: r for r in data.get("검색어") or [] if r.get("키워드")}
    return rows, list(data.get("그룹") or [])


def known(df: pd.DataFrame) -> pd.Series:
    """기기별 검색량을 **실제로 아는** 행. `PC == 모바일` 은 「모름」이다."""
    if not {"PC검색량", "모바일검색량"} <= set(df.columns):
        return pd.Series(False, index=df.index)
    pc = pd.to_numeric(df["PC검색량"], errors="coerce")
    mo = pd.to_numeric(df["모바일검색량"], errors="coerce")
    return pc.notna() & mo.notna() & (pc != mo)


def apply(df: pd.DataFrame, dev: dict[str, dict], device: str) -> pd.DataFrame:
    """기기 하나의 눈으로 본 표. 아래 열을 **그 기기 값으로 갈아끼운다.**

        총검색량        ← PC검색량 / 모바일검색량
        최소노출입찰가   ← 기기별 진입가      (`collect_device.py`)
        예상CPC        ← 기기별 1위 가격     (〃)

    `adscore.build()` · `hidden.build()` 는 이 세 열로 판단하므로, 갈아끼우면
    나머지 계산은 **손대지 않고** 기기별 결과가 나온다. 클릭률만 예외라
    `adscore` 쪽에 `device` 인자를 따로 뒀다 — 그쪽은 두 열을 뭉개기 때문이다.

    기기별 값이 없는 행은 **뺀다.** 모바일 값을 PC 자리에 남겨 두면 화면이
    «PC 기준» 이라고 말하면서 모바일 숫자를 보여주게 된다.
    """
    if df is None or df.empty or "키워드" not in df.columns:
        return df
    if device not in DEVICES:
        raise ValueError(f"모르는 기기: {device!r} (가능한 값 {DEVICES})")

    d = df[known(df)].copy()
    if d.empty:
        return d

    kw = d["키워드"].astype(str)
    진입 = kw.map(lambda k: (dev.get(k) or {}).get(f"{device}진입가"))
    일위 = kw.map(lambda k: (dev.get(k) or {}).get(f"{device}1위가"))

    d["총검색량"] = pd.to_numeric(d[f"{device}검색량"], errors="coerce")
    d["최소노출입찰가"] = pd.to_numeric(진입, errors="coerce")
    d["예상CPC"] = pd.to_numeric(일위, errors="coerce")
    d["기기"] = device

    # 진입가를 못 받은 행은 «싸다/비싸다» 를 말할 수 없다.
    return d[d["최소노출입찰가"].notna()].copy()


def coverage(df: pd.DataFrame, dev: dict[str, dict]) -> dict:
    """«기기별로 볼 수 있는 것이 전체의 몇 %인가». 화면에 정직하게 낸다."""
    n = 0 if df is None or df.empty else len(df)
    if not n:
        return {"전체": 0, "기기별가능": 0, "검색량모름": 0, "진입가없음": 0}
    k = known(df)
    가능 = 0
    if "키워드" in df.columns:
        가능 = int(sum(
            1 for i, kw in zip(df.index, df["키워드"].astype(str))
            if k.get(i, False) and (dev.get(kw) or {}).get(f"{MOBILE}진입가")))
    return {"전체": n, "기기별가능": 가능,
            "검색량모름": int((~k).sum()), "진입가없음": int(k.sum()) - 가능}


def limits() -> list[str]:
    return [
        "기기별 보기는 <b>PC 검색량과 모바일 검색량을 네이버가 갈라 준 검색어</b>만 "
        "나옵니다. 안 갈라 준 것은 발굴표가 총량을 반씩 넣어 두는데, 그것을 "
        "「반반」으로 읽으면 모른다는 사실 위에 판단이 얹힙니다.",
        "<b>붙은 광고 수</b>는 기기별로 나오지 않습니다. 네이버가 그렇게 주지 않습니다.",
        "<b>PC 가 싸다 ≠ PC 가 좋다.</b> PC 클릭률은 모바일의 1/8입니다"
        "(0.15% vs 0.96%). 클릭당 과금이라 안 눌려도 돈은 안 나가지만, "
        "들어올 사람 수는 그만큼 적습니다.",
        "<b>PC 손님이 모바일 손님만큼 상담이 되는지 이 도구는 모릅니다.</b> "
        "기기별 예산 배분의 최종 근거는 상담기록지가 있어야 나옵니다.",
    ]


# ══ 광고그룹 → 어느 기기용인가 ═══════════════════════════════════
#
# 🔴 **이것은 «기기별 성과» 가 아니라 «기기용 그룹의 성과» 다.** 둘은 다르다.
#    네이버가 주는 진짜 기기 축(`breakdown=pcMobile`)은 **아직 검증하지 못했다**
#    (`api.stats_breakdown` 주석 — 계정이 전부 중지라 0행이 «축이 안 됨» 인지
#    «데이터 없음» 인지 못 가른다). 그래서 대신 **키워드가 어느 광고그룹에
#    들어 있는가**로 귀속한다.
#
#    한계가 하나 있고 반드시 함께 밝혀야 한다 — 「PC 그룹」이라도
#    `pcNetworkBidWeight` 와 `mobileNetworkBidWeight` 가 둘 다 100% 면 그 그룹은
#    **모바일에도 그대로 노출된다.** 이름이 기기를 정하는 게 아니라 가중치가
#    정한다. 그러니 이 귀속은 «사무소가 그렇게 쓰기로 한 그룹» 이라는 뜻이지
#    «그 기기에서 나온 실적» 이라는 뜻이 아니다.
#
# ⚠️ 규칙을 여기 한 곳에 둔다. 화면(자바스크립트)의 광고그룹 고르개도 같은
#    규칙을 써야 하는데, 정규식을 양쪽에 각각 적으면 언젠가 어긋난다
#    (#040·#050·#059 와 같은 병). `build_html` 이 이 문자열을 그대로 JS 에 심는다.
GROUP_PAT = {
    PC: r"(^|[^A-Za-z])pc([^A-Za-z]|$)|피시|피씨",
    MOBILE: r"(^|[^A-Za-z])(mo|mob|mobile)([^A-Za-z]|$)|모바일",
}


def group_device(name) -> str | None:
    """광고그룹 이름이 «어느 기기용» 인지. 짐작할 수 없으면 `None`."""
    import re as _re
    t = "" if name is None else str(name)
    for dev in DEVICES:                      # 모바일 먼저 — 순서를 고정한다
        if _re.search(GROUP_PAT[dev], t, _re.I):
            return dev
    return None


def by_group(rows, key: str = "광고그룹") -> dict:
    """성과 행들을 «어느 기기용 그룹인가» 로 나눈다.

    Returns:
        `{"모바일": [...], "PC": [...], "구분없음": [...]}`

    🔴 «구분없음» 을 버리지 않는다. 기기용 그룹을 아직 안 나눈 계정에서는
       **전부** 여기로 온다. 그때 화면이 빈 표를 내면 «성과가 없다» 로 읽히는데
       사실은 «가를 수 없다» 다 — 0 과 못 잼을 구분한다 (#042).
    """
    out = {MOBILE: [], PC: [], "구분없음": []}
    for r in rows or []:
        d = group_device((r or {}).get(key))
        out[d or "구분없음"].append(r)
    return out


def group_split_state(rows, key: str = "광고그룹") -> str:
    """`가능` / `일부` / `불가` — 화면이 무엇을 말해야 하는지 정한다."""
    if not rows:
        return "없음"
    g = by_group(rows, key)
    갈린 = len(g[MOBILE]) + len(g[PC])
    if 갈린 == 0:
        return "불가"
    return "가능" if not g["구분없음"] else "일부"
