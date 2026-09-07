"""DataFrame 에서 열을 안전하게 꺼내는 helper.

## 왜 이 파일이 있나 — 실제로 터진 버그

    bid = pd.to_numeric(df.get("최소노출입찰가"), errors="coerce")
    if bid.isna().all():        # 💥 AttributeError

`df.get(name)` 은 열이 없으면 **`None`** 을 준다. 그리고 `pd.to_numeric(None)` 은
Series 가 아니라 **스칼라 `nan`**(`numpy.float64`)을 돌려준다. 스칼라에는
`.notna()` 도 `.isna()` 도 없다.

2026-08-22 에 `channel.route()` 가 이걸로 터졌다. `전체` 시트에는 `블로그문서수`
열이 없기 때문이다 — 괴리 지표는 추천표와 롱테일에만 붙는다(`pipeline.run`).

**합성 데이터로는 안 잡혔다.** 테스트에서는 모든 열을 만들어 넣었으니 이 경로를
한 번도 지나지 않았다. 실제 엑셀을 넣었을 때 처음 터졌다.

## 규칙

열이 없는 것은 **오류가 아니라 "값을 모른다"** 이다. 그러므로 예외를 던지지 않고
전부 NaN 인 Series 를 돌려준다. 그러면 `.notna()` 필터가 자연스럽게 전부 걸러내고,
호출부가 "이 열이 있을 수도 없을 수도 있다"를 매번 따로 처리하지 않아도 된다.
"""

from __future__ import annotations

import pandas as pd


def num(df: pd.DataFrame, name: str) -> pd.Series:
    """숫자 열. 없으면 길이가 같은 전부-NaN Series."""
    if df is None or name not in df.columns:
        n = 0 if df is None else len(df)
        idx = None if df is None else df.index
        return pd.Series([float("nan")] * n, index=idx, dtype="float64")
    return pd.to_numeric(df[name], errors="coerce")


def text(df: pd.DataFrame, name: str) -> pd.Series:
    """문자 열. 없으면 길이가 같은 빈 문자열 Series."""
    if df is None or name not in df.columns:
        n = 0 if df is None else len(df)
        idx = None if df is None else df.index
        return pd.Series([""] * n, index=idx, dtype="object")
    return df[name].astype(str)


def flag(df: pd.DataFrame, name: str, default: bool = False) -> pd.Series:
    """참/거짓 열. 없으면 `default` 로 채운 Series.

    `df.get(name, False)` 는 열이 없을 때 **스칼라 False** 를 주므로
    `df[mask & df.get(name, False)]` 같은 식이 조용히 전부 False 가 된다.
    """
    if df is None or name not in df.columns:
        n = 0 if df is None else len(df)
        idx = None if df is None else df.index
        return pd.Series([default] * n, index=idx, dtype="bool")
    return df[name].fillna(default).astype(bool)
