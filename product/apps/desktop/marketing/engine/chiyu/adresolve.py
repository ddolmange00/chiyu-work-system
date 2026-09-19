"""고른 검색어를 등록 가능한 행으로 바꾼다 — **버려진 것은 이유를 붙여 돌려준다.**

## 왜 이 모듈이 생겼나

`serve.py` 는 원래 이 한 줄로 끝냈다.

    adtbl = adscore.build(pd.read_excel(kw, sheet_name="추천키워드"))
    adtbl = adtbl[adtbl["키워드"].isin(picked)]

체크박스가 5번 표에만 있을 때는 맞는 코드였다. 5번 표가 곧 `adscore.build`
의 출력이었기 때문이다. 그런데 광고탭 **전체**에 체크박스를 붙이자
(2026-08-23) 고른 58개 중 **24개가 서버에서 조용히 사라졌다.**

    ① `질병롱테일` 시트에만 있는 것        — 추천키워드 시트를 안 읽었다
    ② 미공개 검색량                      — `adscore.build` 가 설계상 뺀다
                                          (15번 섹션은 **전부** 이 부류다)
    ③ 기관·서식 검색어                    — `AD_NOISE` 로 빠진다

②는 특히 나쁘다. 15번 섹션의 존재 이유가 "아무도 입찰하지 않는 미공개 구간을
70원에 산다"인데, 그 섹션에서 체크한 것이 등록 단계에서 전부 증발한다.
`hidden.build()` 가 그 부류의 진입가·월최대비용을 이미 계산해 두는데
서버가 그 경로를 보지 않았다.

## 원칙 — 조용히 버리지 않는다

버리는 것 자체는 옳을 때가 많다(기관 검색어는 정말 빼야 한다). 문제는
**사무소가 이유를 모른다**는 것이다. 체크했는데 결과에 없으면 도구가 고장난
것처럼 보인다. 그래서 이 모듈은 항상 두 개를 함께 돌려준다.

    (등록 가능한 행,  버려진 것 + 각각의 이유)
"""

from __future__ import annotations

from pathlib import Path

from .paths import output_dir

import pandas as pd

from . import adscore, hidden
from .adscore import AD_NOISE


def _squash(s: str) -> str:
    return str(s).replace(" ", "").strip()


def _text(v) -> str:
    """`nan` 을 빈 문자열로. 🔴 `str(v) or ""` 로는 안 된다 —
    파이썬에서 `float('nan')` 은 **참**이라 "nan" 이라는 글자가 그대로 남는다.
    실제로 `검색량이 미공개(nan)` 라는 문장이 화면에 나왔다 (2026-08-23)."""
    if v is None or (isinstance(v, float) and v != v):
        return ""
    return str(v).strip()


def _is_noise(keyword: str, intent: str) -> bool:
    """기관·서식 검색어인가. 최우선(불승인·재심사)은 면제 — `channel.route` 와 같은 기준."""
    if str(intent).startswith("1_"):
        return False
    return any(n in str(keyword) for n in AD_NOISE)


# 🔴 파일이 그대로면 답도 그대로다 (2026-08-23).
#    엑셀은 4MB · `전체키워드` 33,551행이다. 읽고 `hidden.build()` 를 돌리는 데
#    **5.3초**가 걸리는데, 등록 흐름이 그걸 한 번 누를 때마다 다시 했다.
#    파일 경로·수정시각·상한이 같으면 재사용한다. 파일이 바뀌면 자동으로 무효가 된다.
_CACHE: dict = {}
_CACHE_MAX = 4


def _pool(workbook: Path, cap: int, budget: int):
    """등록 후보 풀 + 원본 시트. 같은 입력이면 다시 계산하지 않는다."""
    try:
        key = (str(workbook), workbook.stat().st_mtime_ns, cap, budget)
    except OSError:
        key = (str(workbook), 0, cap, budget)
    got = _CACHE.get(key)
    if got is not None:
        return got

    xl = pd.ExcelFile(workbook)
    sheets = {n: xl.parse(n) for n in xl.sheet_names
              if n in ("추천키워드", "질병롱테일", "전체키워드")}

    parts = []
    # ① 실측 검색량 경로 — 추천표와 롱테일 둘 다 본다.
    for name in ("추천키워드", "질병롱테일"):
        df = sheets.get(name)
        if df is None or df.empty:
            continue
        got_df = adscore.build(df)
        if got_df is not None and not got_df.empty:
            parts.append(got_df)
    # ② 미공개 검색량 경로 — 15번 섹션의 근거. `adscore.build` 는 여기를 못 본다.
    base = sheets.get("전체키워드")
    if base is not None and not base.empty:
        got_df = hidden.build(base, cap=cap, budget=budget)
        if got_df is not None and not got_df.empty:
            parts.append(got_df)

    need = ["키워드", "진입가", "총검색량", "월최대비용"]
    if parts:
        pool = pd.concat(parts, ignore_index=True, sort=False)
        pool = pool[[c for c in need if c in pool.columns]].copy()
        pool["_k"] = pool["키워드"].map(_squash)
        # 같은 검색어가 여러 경로에 있으면 **먼저 나온 것**을 쓴다.
        # 실측 검색량 경로가 미공개 경로보다 앞이라 더 정확한 값이 남는다.
        pool = pool.drop_duplicates(subset="_k", keep="first")
    else:
        pool = pd.DataFrame(columns=need + ["_k"])

    if len(_CACHE) >= _CACHE_MAX:
        _CACHE.clear()          # 오래된 것을 고르느니 통째로 비운다
    _CACHE[key] = (pool, sheets)
    return pool, sheets


def _index(sheets: dict, want: dict) -> dict:
    """제외 사유를 만들 때 볼 원본 행. **`want` 에 있는 것만** 담는다.

    🔴 전에는 시트 전체를 `iterrows()` 로 훑었다. `전체키워드` 가 33,551행이라
       한 번 부를 때마다 0.5초가 나갔다 — 고른 검색어가 3개여도 마찬가지였다.
       벡터 연산으로 먼저 걸러낸 뒤 그 몇 줄만 꺼낸다.
    """
    out: dict = {}
    for name in ("추천키워드", "질병롱테일", "전체키워드"):
        df = sheets.get(name)
        if df is None or df.empty or "키워드" not in df.columns:
            continue
        키 = df["키워드"].map(_squash)
        hit = df[키.isin(want) & ~키.isin(out)]
        for k, (_, r) in zip(키[hit.index], hit.iterrows()):
            if k not in out:
                out[k] = r
    return out


def resolve(workbook: Path | str, picked: list[str], *,
            cap: int = 3_000, budget: int = 90_000,
            device: str | None = None,
            devfile: Path | str | None = None,
            basis: str | None = None) -> tuple[pd.DataFrame, list[dict]]:
    """고른 검색어 → (등록 가능한 표, 버려진 것 + 이유).

    Args:
        workbook: 키워드발굴 엑셀 경로.
        cap: 미공개 롱테일을 캘 때 쓰는 진입가 상한. 여기서 걸러도
            `adpush.plan()` 이 요청받은 상한으로 다시 거른다.
        device: `"PC"` · `"모바일"` 을 주면 **그 기기의 진입가**로 값을 바꾼다.
            사무소가 광고그룹을 기기별로 둘 운영하기로 했으므로(2026-08-27),
            PC 그룹에 넣을 검색어는 PC 진입가로 걸어야 한다. 안 주면 예전대로
            모바일 값이다 — 지금까지의 「진입가」가 전부 모바일이었기 때문이다.
        devfile: `collect_device.py` 산출물 경로. `device` 를 줄 때만 쓴다.
        basis: **무엇을 입찰가로 걸 것인가.** `device` 와 함께 줄 때만 뜻이 있다.

            진입가      한 달 기준 최소노출입찰가 (지금까지의 기본값)
            하루진입가   하루 기준. 실측 40개에서 **전부** 한 달 기준보다 쌌다
                       (배율 중앙값 모바일 1.41배 · PC 2.64배)
            막차가      1페이지 마지막 자리(모바일 5위 · PC 10위)

            🔴 **셋은 서로 다른 질문의 답이다.** 진입가는 «한 달 중 어느 날이든
               노출되려면» 에 가까운 안전값이고(모바일에서는 1~2위 수준까지
               올라간다), 막차가는 «평균 N위» 추정치다. 막차가가 싸다고 «더 싸게
               1페이지» 로 읽으면 안 된다 — **평균**이라 밀리는 검색이 있다.
               어느 것을 걸지는 사무소가 고른다 (설계 원칙 1).

    basis 를 주지 않으면 **화면에서 고른 기준**을 쓴다(`CHIYU_BID_BASIS`).
    2026-09-12 부터 기본은 「하루진입가」다 — 한 달 기준값은 실측 40개 전수에서
    하루 기준보다 비쌌고(모바일 1.41배·PC 2.64배), 사무소 계정에서는 예측
    97,290원짜리가 실제 200원으로 평균 1.8위를 유지했다.

    🔴 **기기를 주고도 그 기기 값이 없으면 그 검색어는 뺀다.** 모바일 값을
       PC 자리에 그대로 두면 «PC 그룹에 PC 가격으로 걸었다» 고 믿으면서 실제로는
       모바일 가격을 거는 일이 생긴다. 조용히 틀리느니 빼고 이유를 말한다.

    Returns:
        (rows, dropped). `rows` 는 `adpush.plan()` 이 요구하는 열
        (`키워드`·`진입가`·`총검색량`·`월최대비용`)을 갖는다.
    """
    if basis is None:
        from . import adpush
        basis = adpush.bid_basis()

    want = {_squash(k): str(k) for k in picked if str(k).strip()}
    if not want:
        return pd.DataFrame(), []

    pool, sheets = _pool(Path(workbook), cap, budget)

    need = ["키워드", "진입가", "총검색량", "월최대비용"]
    rows = pd.DataFrame(columns=need)
    if pool is not None and not pool.empty:
        hit = pool[pool["_k"].isin(want)]
        rows = hit.drop(columns="_k").reset_index(drop=True)

    # ── 기기별 진입가로 갈아끼운다 ──────────────────────────────
    기기없음: list[str] = []
    if device and not rows.empty:
        from . import devsplit
        dev, _ = devsplit.load(Path(devfile) if devfile
                               else output_dir() / "기기별_진입가.json")
        if basis not in ("진입가", "하루진입가", "막차가"):
            raise ValueError(f"모르는 입찰 기준: {basis!r}")
        키 = f"{device}{basis}"
        새값, 남길 = [], []
        for i, kw in enumerate(rows["키워드"].astype(str)):
            v = (dev.get(kw) or {}).get(키)
            # 🔴 70원은 «싸다» 가 아니라 «네이버가 모른다» 다 (#038). 그 값으로
            #    등록하면 «막차가로 걸었다» 고 믿으면서 사실은 아무 근거도 없는
            #    최저가를 거는 것이 된다. 그런 줄은 **뺀다** — 이유는 아래에 붙는다.
            if basis == "막차가" and v and int(v) <= 70:
                v = None
            if v:
                새값.append(int(v)); 남길.append(i)
            else:
                기기없음.append(kw)
        rows = rows.iloc[남길].reset_index(drop=True)
        if not rows.empty:
            old = pd.to_numeric(rows["진입가"], errors="coerce")
            rows["진입가"] = 새값
            # 월최대비용은 진입가에 비례한다. 안 고치면 상한 검사가 옛 값으로 돈다.
            rows["월최대비용"] = (pd.to_numeric(rows["월최대비용"], errors="coerce")
                                  * (pd.Series(새값) / old.replace(0, pd.NA))
                                  ).round(-2).fillna(0).astype(int)
        rows["기기"] = device

    got_keys = {_squash(k) for k in rows["키워드"]} if not rows.empty else set()

    # ── 버려진 것에 이유를 붙인다 ──
    lookup = _index(sheets, want)

    없는기기 = {_squash(k) for k in 기기없음}
    dropped = []
    for k, original in want.items():
        if k in got_keys:
            continue
        r = lookup.get(k)
        if k in 없는기기:
            if basis == "막차가":
                why = (f"{device} 1페이지 막차가를 모릅니다 — 네이버가 70원"
                       f"(=시스템 최저가)만 돌려줬거나 값이 없습니다. "
                       f"그 값으로 걸면 «막차가로 걸었다»고 믿으면서 사실은 "
                       f"근거 없는 최저가를 거는 것이 됩니다.")
            else:
                why = (f"{device} {basis}를 조회한 적이 없습니다. "
                       f"기기별 진입가 수집(collect_device.py)을 먼저 돌리세요.")
        elif r is None:
            why = "이번 발굴 결과에 없는 검색어입니다. 먼저 진입가를 조회해야 합니다."
        elif _is_noise(original, r.get("검색의도", "")):
            why = ("기관·서식을 찾는 검색어입니다. 싸더라도 상담으로 이어지지 않아 "
                   "등록 대상에서 뺐습니다.")
        elif pd.isna(pd.to_numeric(pd.Series([r.get("최소노출입찰가")]),
                                   errors="coerce").iloc[0]):
            why = "진입가를 조회한 적이 없어 얼마가 나갈지 알 수 없습니다."
        elif _text(r.get("검색량비고")):
            # 미공개 검색량은 `hidden.build` 가 담당한다. 거기서도 안 나왔다면
            # 진입가가 상한을 넘었거나 관련도 판정에서 빠진 것이다.
            why = (f"검색량이 미공개({_text(r.get('검색량비고'))})이고 "
                   f"진입가도 상한 {cap:,}원 안에 들지 않습니다.")
        else:
            why = "클릭률이 평균 미만이라 광고 후보에서 빠졌습니다."
        dropped.append({"키워드": original, "사유": why})

    return rows, dropped
