"""블로그 문서수를 **필터가 보는 검색어 전부**에 채운다.

## 왜 따로 도나

발굴(`run.py` → `pipeline`)은 블로그 문서수를 **기회점수 상위 300개만** 센다
(`DOC_COUNT_LIMIT` — API HUB 0.2초 × 2,500개 = 8분을 아끼려고). 그런데 필터 C
「검색은 되는데 글이 적은 말」은 문서수가 없으면 판정 자체를 못 한다 — 실측
(2026-09-21) 광고 대상 1,792개 중 문서수가 붙은 것은 300개였다.

발굴을 다시 돌리면 20분이 넘는다. 그래서 문서수만 **따로, 이어받기로** 센다.
결과는 `블로그문서수.json` 에 쌓이고 `chiyu.filters` 가 워크북 값과 합쳐 읽는다.

## ⚠️ 한계 (`divergence.py` 와 같다)

- 블로그 total 은 **토큰 매칭**이라 「이 검색어를 노린 글 수」가 아니다.
  절대값으로 읽지 말고 **같은 무리 안의 순위**로만 쓴다.
- 실패는 `None` 으로 남긴다 — 0건과 구분한다.
"""

from __future__ import annotations

import json
import sys
from datetime import date
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))  # embeddable 파이썬 대비(collect_device.py 와 같은 이유)
from chiyu import adpush
from chiyu import channel as channel_mod
from chiyu.config import latest_workbook
from chiyu.naverhub import NaverHubClient
from chiyu.paths import output_dir

OUT = output_dir() / "블로그문서수.json"
SAVE_EVERY = 100


def say(msg: str) -> None:
    print(msg, flush=True)


def _targets(path: Path) -> list[str]:
    """필터가 보는 검색어 — 광고 대상 전부 + 사무소 권역 지역어."""
    df = pd.read_excel(path, sheet_name="전체키워드")
    if "제외사유" in df:
        df = df[df["제외사유"].fillna("").astype(str).str.strip() == ""]
    if "채널" not in df:
        df = channel_mod.route(df, bid_cap=adpush.bid_ceiling())
    keywords = [str(k).strip() for k in df[channel_mod.ad_pool(df)]["키워드"]]
    # 「구로노무사」처럼 산재 말이 없어 관련 판정에서 빠진 **동네 말**도 센다.
    # 필터 H 가 지역·간판 시트에서 읽는다(#070 — 사무소 실적 1위 검색어다).
    try:
        local = pd.read_excel(path, sheet_name="지역·간판")
        local = local[local["사무소권역"].fillna("").astype(str).str.strip() == "○"]
        keywords += [str(k).strip() for k in local["키워드"]]
    except ValueError:
        say("  ! 지역·간판 시트가 없어 동네 말은 세지 않습니다")
    return list(dict.fromkeys(k for k in keywords if k and k.lower() != "nan"))


def main() -> int:
    try:
        client = NaverHubClient.from_env()
    except Exception as exc:                               # noqa: BLE001
        say(f"[중단] {exc}")
        return 2
    path = latest_workbook()
    if path is None:
        say("[중단] 발굴표가 없습니다. 먼저 키워드 수집을 돌리세요.")
        return 2

    try:
        store = json.loads(OUT.read_text(encoding="utf-8"))
    except Exception:                                      # noqa: BLE001 — 없으면 새로 만든다
        store = {}
    counts: dict[str, int | None] = dict(store.get("문서수") or {})

    targets = _targets(path)
    남은 = [k for k in targets if counts.get(k) is None]
    say(f"[블로그 문서수] {path.name} · 대상 {len(targets)}개 · 받을 것 {len(남은)}개 "
        f"· 예상 {len(남은) * 0.21 / 60:.0f}분")

    def save() -> None:
        OUT.write_text(json.dumps({
            "수집일": date.today().isoformat(),
            "한계": "블로그 total 은 토큰 매칭이라 「이 검색어를 노린 글 수」가 아닙니다. "
                    "같은 무리 안의 순위로만 읽으십시오.",
            "문서수": counts,
        }, ensure_ascii=False, indent=1), encoding="utf-8")

    for i, kw in enumerate(남은, 1):
        try:
            counts[kw] = client.doc_count(kw, kind="blog")
        except Exception as exc:                           # noqa: BLE001 — 실패는 None, 0 과 구분
            counts[kw] = None
            say(f"  ! {kw}: {type(exc).__name__}: {exc}")
        if i % SAVE_EVERY == 0:
            save()
            say(f"   {i}/{len(남은)}")
    save()
    ok = sum(1 for k in targets if counts.get(k) is not None)
    say(f"  저장 {OUT} · 문서수 있음 {ok}/{len(targets)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
