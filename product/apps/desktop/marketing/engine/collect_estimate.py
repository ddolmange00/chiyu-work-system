"""입찰가별 예상 성과를 **미리 한 번에** 받아 창고에 쌓는다.

## 왜 창고인가

화면이 검색어를 하나 물을 때마다 네이버를 부르면, 한도를 바꿔 볼 때마다
수백 번을 다시 부른다. 느리고, 값이 그때그때 달라져 어제와 오늘을 대조할
수도 없다. 그래서 **받을 수 있는 것을 한 번에 다 받아 두고**, 한도·기간·
갈래 고르기는 전부 **창고 안에서 필터**로 한다. 화면은 API 를 부르지 않는다.

## 무엇을 받나

검색어 하나에 대해 **입찰가 10단 × 기기 2종**을 묻는다
(`POST /estimate/performance/keyword` 는 검색어 하나에 입찰가 여러 개를
한 번에 받는다 — 그래서 검색어당 호출은 2회다).

    키워드 → {MOBILE|PC → {입찰가 → {노출, 클릭, 비용}}}

이 값들은 **네이버가 준 추정**이다. 검색량 × 클릭률로 우리가 계산한 값이
아니다(그 계산은 확장검색을 못 세서 실측보다 37배 낮게 나온다 — #070).

## 이어받기

이미 받아 둔 검색어는 건너뛴다. 중간에 끊겨도 `SAVE_EVERY` 마다 저장하므로
다시 돌리면 남은 것부터 받는다. `--refresh` 는 값을 새로 받는다(경매 상태는
날마다 달라진다).

## ⚠️ 한계

- 응답에 기간 단위 표기가 없다. 이 도구는 **월 기준**으로 읽는다.
- 네이버 추정은 보수적이다. 「구로노무사」는 90일 13만 노출이 찍힌 검색어인데
  이 API 는 0 을 준다. 창고 값이 0 이라고 「안 뜬다」가 아니다.
- 경매 상태는 날마다 달라진다. `수집일` 을 보고 오래되면 다시 돌린다.
"""

from __future__ import annotations

import json
import sys
import time
from datetime import date
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))  # embeddable 파이썬 대비(collect_device.py 와 같은 이유)
from chiyu import adpush
from chiyu import channel as channel_mod
from chiyu.api import NaverAdsClient
from chiyu.config import Settings, latest_workbook
from chiyu.paths import output_dir

OUT = output_dir() / "예상노출_입찰사다리.json"
# 70원은 시스템 최저가, 5,000원은 `adpush.bid_ceiling()` 위쪽까지 한 칸 더 본다.
BIDS = (70, 140, 300, 500, 700, 1000, 1500, 2000, 3000, 5000)
DEVICES = ("MOBILE", "PC")
SAVE_EVERY = 40          # 끊겨도 여기까지는 남는다
MAX_KEYWORDS = 4000      # 이보다 많으면 검색량 큰 순으로 자르고, 자른 사실을 파일에 남긴다


def say(msg: str) -> None:
    print(msg, flush=True)


def _targets(path: Path) -> tuple[list[str], dict[str, int]]:
    """광고로 살 수 있는 검색어 **전부**, 검색량 큰 순.

    제외 판정을 여기서 새로 짜지 않는다 — 엔진이 이미 적어 둔 `제외사유`(산재
    연관성)와 `channel.ad_pool`(기관·서식을 찾는 말 · 권역 밖 지역)을 그대로
    읽는다. 두 곳이 각자 세면 화면과 창고가 다른 말을 한다.

    🔴 **진입가가 비싸다고 빼지 않는다.** 그렇게 걸렀더니 「산재보험」(월 24,300회)
       같은 큰 검색어가 통째로 빠지고 롱테일만 남았다 — 그것이 2주 클릭 1회짜리
       목록의 원인이었다. 자세한 사정은 `channel.ad_pool` 주석에 있다.
    """
    df = pd.read_excel(path, sheet_name="전체키워드")
    before = len(df)
    if "제외사유" in df:
        df = df[df["제외사유"].fillna("").astype(str).str.strip() == ""]
    관련 = len(df)
    if "채널" not in df:
        df = channel_mod.route(df, bid_cap=adpush.bid_ceiling())
    df = df[channel_mod.ad_pool(df)]
    df = df.assign(_v=pd.to_numeric(df.get("총검색량"), errors="coerce").fillna(0))
    df = df.sort_values("_v", ascending=False)
    vols: dict[str, int] = {}
    keywords: list[str] = []
    for kw, v in zip(df["키워드"].astype(str).str.strip(), df["_v"]):
        if not kw or kw.lower() == "nan" or kw in vols:
            continue
        keywords.append(kw)
        vols[kw] = int(v)
    say(f"    전체 {before}개 → 산재 관련 {관련}개 → 광고 대상 {len(keywords)}개")
    return keywords, vols


def _load() -> dict:
    if not OUT.exists():
        return {}
    try:
        return json.loads(OUT.read_text(encoding="utf-8"))
    except Exception as exc:                               # noqa: BLE001
        say(f"  ! 기존 창고를 못 읽어 새로 만듭니다 — {type(exc).__name__}: {exc}")
        return {}


def _done(entry: dict | None) -> bool:
    """입찰가 10단 × 기기 2종이 다 차 있어야 「받았다」로 친다.

    전에 9단(5,000원 없음)으로 받아 둔 줄이 있다. 그것을 「받았다」로 치면
    새 단이 영영 안 채워진다.
    """
    if not entry:
        return False
    return all(str(b) in (entry.get(dev) or {}) for dev in DEVICES for b in BIDS)


def main() -> int:
    refresh = "--refresh" in sys.argv[1:]
    try:
        client = NaverAdsClient(Settings.load())
    except Exception as exc:                               # noqa: BLE001
        say(f"[중단] {exc}")
        return 2

    path = latest_workbook()
    if path is None:
        say("[중단] 발굴표가 없습니다. 먼저 키워드 수집을 돌리세요.")
        return 2

    say(f"[예상 성과 창고] {path.name}")
    keywords, vols = _targets(path)
    잘림 = max(0, len(keywords) - MAX_KEYWORDS)
    keywords = keywords[:MAX_KEYWORDS]

    store = _load()
    rows: dict[str, dict] = {} if refresh else dict(store.get("행") or {})
    검색량: dict[str, int] = dict(store.get("검색량") or {})
    검색량.update(vols)
    실패: list[list[str]] = []

    남은 = [k for k in keywords if not _done(rows.get(k))]
    delay = Settings.load().request_delay
    say(f"    받을 검색어 {len(남은)}개 (이미 있는 것 {len(keywords) - len(남은)}개)"
        + (f" · 상한 초과 {잘림}개는 뺐습니다" if 잘림 else ""))
    say(f"    호출 {len(남은) * len(DEVICES)}회 · 예상 "
        f"{len(남은) * len(DEVICES) * delay / 60:.0f}분")

    def save() -> None:
        OUT.parent.mkdir(parents=True, exist_ok=True)
        OUT.write_text(json.dumps({
            "수집일": date.today().isoformat(),
            "입찰가단": list(BIDS),
            "단위": "네이버 추정(월 기준으로 읽는다 — 응답에 단위 표기가 없다)",
            "대상수": len(rows),
            "실패": 실패[:50],
            "한계": [
                "네이버 추정은 보수적입니다. 「구로노무사」는 사무소 실측에서 90일 "
                "13만 노출이 찍혔는데 이 API 는 0 을 줍니다. 0 이라고 「안 뜬다」가 "
                "아니라 「네이버가 값을 주지 않는다」입니다.",
                "경매 상태는 날마다 달라집니다. 수집일이 오래되면 다시 받으십시오.",
            ],
            "검색량": 검색량,
            "행": rows,
        }, ensure_ascii=False, indent=1), encoding="utf-8")

    시작 = time.monotonic()
    for i, kw in enumerate(남은, 1):
        entry = rows.setdefault(kw, {})
        for dev in DEVICES:
            try:
                got = client.estimate_performance(kw, device=dev, bids=BIDS)
            except Exception as exc:                       # noqa: BLE001
                # 실패를 0 으로 채우지 않는다 — 0 은 「안 뜬다」로 읽힌다.
                실패.append([kw, dev, f"{type(exc).__name__}: {exc}"])
                continue
            for r in got:
                if r.get("bid") is None:
                    continue
                entry.setdefault(dev, {})[str(int(r["bid"]))] = {
                    "imp": r.get("impressions"), "clk": r.get("clicks"),
                    "cost": r.get("cost")}
        if i % SAVE_EVERY == 0:
            save()
            쓴시간 = time.monotonic() - 시작
            say(f"   {i}/{len(남은)} · 남은 시간 {쓴시간 / i * (len(남은) - i) / 60:.0f}분"
                + (f" · 실패 {len(실패)}건" if 실패 else ""))

    save()
    뜨는 = sum(1 for v in rows.values()
               if any((b or {}).get("imp") for dev in v.values() for b in dev.values()))
    say(f"  저장 {OUT} · 검색어 {len(rows)}개 (노출이 잡히는 것 {뜨는}개) · 실패 {len(실패)}건")
    return 0


if __name__ == "__main__":
    sys.exit(main())
