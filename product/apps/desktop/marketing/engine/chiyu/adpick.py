"""광고탭 어디서든 검색어를 고를 수 있게 하는 체크박스.

## 왜

처음에는 **5번 섹션에만** 체크박스가 있었다. 그런데 광고탭에는 검색어 표가
열 개 가까이 있다 — 진입갭(7), 클릭률(8), 광고 적은 자리(9), 예산배분(10),
가려진 자리(15), 두 지갑(17), 채널배정(19), 생활어(20). 전부 "여기에 광고를
켜면 됩니다"라고 말해 놓고, **정작 켤 수 있는 건 5번 표뿐**이었다.

사무소는 7번에서 좋은 걸 보고 5번으로 돌아와 같은 검색어를 찾아야 했다.
5번은 상위 14개만 보여주므로 **거기 없으면 못 켠다.**

그래서 체크박스를 한 곳에서 만들고 어디서든 붙인다. `키워드` 열이 있는 표면
어디든 같은 모양의 칸이 생기고, 같은 검색어는 **어느 표에서 눌러도 같이 켜진다**
(자바스크립트가 `data-k` 로 묶는다).

## 고를 수 없는 것은 고를 수 없다고 표시한다

진입가(최소노출입찰가)를 모르는 검색어는 등록해도 얼마가 나갈지 알 수 없다.
`adpush.plan()` 이 어차피 걸러낸다. 그러면 사무소는 체크는 됐는데 결과에
안 나오는 이유를 알 수 없다. **체크박스를 아예 안 만들고 이유를 붙인다.**
"""

from __future__ import annotations

import html

import pandas as pd

from . import frames
from .adscore import MIN_BID_FLOOR


def E(x) -> str:
    return html.escape(str(x), quote=True)


class Picker:
    """검색어 → (진입가, 월검색량). 여러 프레임에서 모아 하나로 본다."""

    def __init__(self) -> None:
        self._m: dict[str, tuple[int, int]] = {}

    def learn(self, df: pd.DataFrame | None,
              bid_cols: tuple[str, ...] = ("진입가", "최소노출입찰가")) -> "Picker":
        """프레임에서 진입가를 배운다. **먼저 배운 값을 덮지 않는다** —
        앞선 프레임일수록 더 다듬어진 값(예: `hidden.enrich` 결과)이기 때문이다."""
        if df is None or getattr(df, "empty", True) or "키워드" not in df.columns:
            return self
        kw = frames.text(df, "키워드")
        bid = None
        for c in bid_cols:
            got = frames.num(df, c)
            bid = got if bid is None else bid.fillna(got)
        vol = frames.num(df, "총검색량")
        if vol.isna().all():
            vol = frames.num(df, "월간총검색수")
        for i in range(len(df)):
            k = str(kw.iloc[i]).strip()
            b = bid.iloc[i] if bid is not None else None
            # 🔴 70원 이하는 «싸다»가 아니라 네이버가 «모른다»고 준 최저가다(#038). 가격으로 배우면
            #    체크박스가 생기고, 등록 단계(`adselect`)에서 «값을 모름»으로 빠져 이유를 알 수 없게 된다.
            if not k or k in self._m or pd.isna(b) or b <= MIN_BID_FLOOR:
                continue
            v = vol.iloc[i]
            self._m[k] = (int(b), int(0 if pd.isna(v) else v))
        return self

    def __contains__(self, keyword: str) -> bool:
        return str(keyword).strip() in self._m

    def __len__(self) -> int:
        return len(self._m)

    def cell(self, keyword: str, basis: str | None = None) -> str:
        """`<td>` 하나. 진입가를 모르면 체크박스 대신 이유를 남긴다."""
        k = str(keyword).strip()
        got = self._m.get(k)
        if not got:
            return ('<td class="ckc"><span class="muted" title="진입가를 몰라 '
                    '광고 등록 대상이 아닙니다" aria-label="등록 불가">·</span></td>')
        b, v = got
        # 🔴 `basis` 는 «이 표에서 고른 것은 무엇을 입찰가로 걸어야 하나» 다
        #    (2026-08-30). 「1페이지 요금표」에서 고른 것을 진입가로 걸면
        #    표가 말한 것과 다른 값이 나간다. 화면이 이 표시를 보고 등록
        #    기준을 맞추고, **바꿨다는 사실을 사람에게 알린다**(조용히 안 바꾼다).
        표 = f' data-basis="{E(basis)}"' if basis else ""
        return (f'<td class="ckc"><input type="checkbox" class="adck" '
                f'data-k="{E(k)}" data-b="{b}" data-v="{v}"{표} '
                f'aria-label="{E(k)} 광고 등록 대상으로 선택"></td>')

    def header(self) -> str:
        return ('<th class="ckc" style="width:34px" '
                'title="체크하면 아래 등록 목록에 담깁니다">✓</th>')
