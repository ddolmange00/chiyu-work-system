"""광고 성과 수집 — 일·주·월 세 단위.

    python3 collect_perf.py           최근 90일
    python3 collect_perf.py 180       최근 180일
    python3 collect_perf.py --demo    미리보기용 가짜 실적 (API 안 씀)

## `--demo` 는 무엇인가

사무소 계정 키가 아직 없어서(T-03) 진짜 성과를 받을 수 없다. 그런데 성과·광고
관리 화면은 **기기용 광고그룹으로 갈려 있다**(#061). 그 화면이 어떻게 보이는지
미리 보려면 «그룹이 나뉜» 데이터가 있어야 한다.

**숫자는 가짜지만 비율은 실측이다** — 기기별 진입가·검색량·클릭률은 네이버가
준 값 그대로고, 그룹 배정도 「기기별 그룹 배정」 카드가 추천한 그대로다.
자세한 것은 `chiyu/perfdemo.py`. 결과에는 `데모: True` 가 붙고 화면 맨 위에
**지울 수 없는 띠**가 나온다.

## 왜 일별로 받나

처음에는 «지난달 합계» 하나만 받았다. 그러면 **"이번 주에 뭔가 달라졌나"** 에
답할 수 없다. 월 단위는 되돌아보기엔 맞지만 **지금 손볼지 판단하기엔 늦다.**

네이버가 `breakdown=day` 로 일별을 준다. 일별만 받아 두면 주·월은 **더하기만
하면 나온다** — 반대로 월별만 받으면 일·주는 영원히 못 만든다.
그래서 **가장 잘게 받아 두고 합쳐서 쓴다.**

## 호출 비용

일별 추세는 **캠페인 단위**로만 받는다(계정에 캠페인 5개 → 5회).
검색어별로 일별을 받으면 47회가 되는데, 검색어 하나의 하루 실적은 대부분 0이라
**표본이 안 되고 화면만 시끄러워진다.** 검색어별은 기간 합계로 충분하다.

결과는 `output/성과_추세.json`.

⚠️ 이 값은 `.env` 의 CUSTOMER_ID 가 가리키는 **그 계정**의 실적이다.
   사무소 계정이 아니면 숫자는 나오지만 우리 성과가 아니다.
"""

from __future__ import annotations

import json
import sys
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import pandas as pd  # noqa: E402

from chiyu import config, devsplit, perfdemo, performance  # noqa: E402
from chiyu.api import NaverAdsAPIError, NaverAdsClient  # noqa: E402
from chiyu.config import Settings  # noqa: E402
from chiyu.paths import output_dir  # noqa: E402
from chiyu.seeds import Vocabulary  # noqa: E402

ROOT = Path(__file__).resolve().parent
OUT = output_dir()


def _demo(days: int, say) -> int:
    """미리보기용 가짜 실적. **API 를 부르지 않는다.**

    🔴 실측과 섞이지 않게 하는 장치가 셋이다.
       ① 결과에 `데모: True` — 화면이 지울 수 없는 띠를 붙인다
       ② `customer_id` 를 `(데모)` 로 둔다 — 어느 계정 것인지 묻는 질문을 막는다
       ③ 직전 파일도 데모로 남기고, **실측 수집이 그것을 지운다**(아래 `main`)
    """
    try:
        wb = config.latest_workbook()
        df = pd.concat(
            [pd.read_excel(wb, sheet_name="추천키워드"),
             pd.read_excel(wb, sheet_name="질병롱테일")],
            ignore_index=True).drop_duplicates(subset="키워드")
    except Exception as exc:                    # noqa: BLE001
        say(f"[중단] 발굴표를 못 읽었습니다: {exc}")
        say("       먼저 `python3 run.py` 로 검색어를 뽑으세요.")
        return 2

    devfile = OUT / "기기별_진입가.json"
    dev, _ = devsplit.load(devfile)
    if not dev:
        say("[중단] 기기별 진입가가 없습니다 — 데모도 이것 없이는 못 가릅니다.")
        say("       `python3 collect_device.py` 를 먼저 돌리세요.")
        return 2

    data = perfdemo.build(df, dev, days=days)
    if not data["검색어"]:
        say("[중단] 만들 수 있는 줄이 없습니다 (기기별 값이 있는 검색어가 없음).")
        return 2

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "성과_추세.json").write_text(
        json.dumps(data, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    (OUT / "성과_직전.json").write_text(
        json.dumps(perfdemo.previous(data), ensure_ascii=False, indent=1, default=str),
        encoding="utf-8")

    g = devsplit.by_group(data["검색어"])
    say("[성과 데모] API 를 부르지 않았습니다. 숫자는 가짜, 비율은 실측입니다.")
    say(f"  검색어 {len(data['검색어'])}개 — "
        f"모바일 그룹 {len(g['모바일'])} · PC 그룹 {len(g['PC'])}")
    총 = {k: sum(r[k] for r in data["검색어"]) for k in ("노출수", "클릭수", "광고비")}
    for k, v in 총.items():
        say(f"  {k:<8s} {v:,}")
    say(f"저장: {OUT / '성과_추세.json'} · {OUT / '성과_직전.json'} (둘 다 데모)")
    say("")
    say("⚠️ 실측을 받으시면 `python3 collect_perf.py` 가 이 데모 직전 파일을")
    say("   **지웁니다** — 가짜와 견주면 안 되기 때문입니다.")
    return 0


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    say = lambda m: print(m, flush=True)      # noqa: E731

    argv = [a for a in sys.argv[1:] if a != "--demo"]
    데모 = "--demo" in sys.argv
    days = int(argv[0]) if argv else 90
    if 데모:
        return _demo(days, say)
    until = date.today() - timedelta(days=1)   # 당일은 집계가 안 끝난다
    since = until - timedelta(days=days - 1)

    try:
        client = NaverAdsClient(Settings.load())
        vocab = Vocabulary.load()
    except Exception as exc:                    # noqa: BLE001
        say(f"[중단] {exc}")
        return 2

    say(f"[광고 성과] {since} ~ {until} ({days}일)")

    # ── 구조 ──
    try:
        entities = performance.fetch_structure(client, progress=say)
    except NaverAdsAPIError as exc:
        say(f"[중단] 네이버 API 오류: {exc}")
        return 2
    경고 = performance.diagnose(entities, vocab)
    for w in 경고:
        say(f"  ! {w}")

    # ── 일별 추세 (캠페인 단위) ──
    camp = {}
    for e in entities:
        camp.setdefault(e.campaign_id, e.campaign_name)
    일별: dict[str, dict] = {}
    for cid, cname in camp.items():
        rows = client.stats_breakdown(cid, since.isoformat(), until.isoformat(), "day")
        for r in rows:
            d = str(r.get("dateStart") or "")[:10]
            if not d:
                continue
            acc = 일별.setdefault(d, {"날짜": d, "노출수": 0, "클릭수": 0, "광고비": 0})
            acc["노출수"] += int(r.get("impCnt") or 0)
            acc["클릭수"] += int(r.get("clkCnt") or 0)
            acc["광고비"] += int(round(float(r.get("salesAmt") or 0)))
    say(f"  일별 {len(일별)}일치 · 캠페인 {len(camp)}개 조회")

    # ── 검색어별 기간 합계 ──
    kw_ids = [e.keyword_id for e in entities if e.keyword_id]
    kw_stats = client.stats(kw_ids, since.isoformat(), until.isoformat()) if kw_ids else {}
    검색어 = []
    for e in entities:
        st = kw_stats.get(e.keyword_id, {})
        검색어.append({
            "키워드": e.keyword,
            "캠페인": e.campaign_name,
            "광고그룹": e.adgroup_name,
            "노출수": int(st.get("impCnt") or 0),
            "클릭수": int(st.get("clkCnt") or 0),
            # 「1페이지 요금표」가 «지금 몇 위» 를 알아야 한다 (2026-08-30).
            "평균순위": round(float(st.get("avgRnk") or 0), 1) or None,
            "입찰가": e.bid_amount or None,
            "광고비": int(round(float(st.get("salesAmt") or 0))),
        })
    say(f"  검색어 {len(검색어)}개 · 실적이 잡힌 것 {len(kw_stats)}개")

    # ── 소재 검수 상태 ────────────────────────────────────────────
    # 🔴 반려된 소재는 노출되지 않고, 그룹에 통과한 소재가 없으면 **그 그룹이
    #    통째로 멈춘다.** 그런데 알 길이 없었다 — 화면의 「소재 검수 반려 감시」
    #    카드가 계속 «대기» 였던 이유다. 계정을 이미 훑는 김에 함께 받는다.
    소재 = []
    try:
        for e in {(x.adgroup_id, x.adgroup_name) for x in entities}:
            for a in client.adgroup_ads(e[0]) or []:
                ad = a.get("ad") or {}
                소재.append({
                    "광고그룹": e[1],
                    "제목": ad.get("headline") or ad.get("subject") or "",
                    "설명": ad.get("description") or "",
                    "검수상태": a.get("inspectStatus") or "",
                    "검수사유": a.get("inspectReason") or a.get("statusReason") or "",
                    "상태": a.get("status") or "",
                })
        say(f"  소재 {len(소재)}개 · 반려 "
            f"{sum(1 for x in 소재 if (x['검수상태'] or '').upper() not in ('APPROVED','UNDER_REVIEW',''))}개")
    except Exception as exc:                              # noqa: BLE001
        say(f"  ! 소재 조회 실패(계속 진행): {exc}")

    data = {
        "소재": 소재,
        "기간": {"since": since.isoformat(), "until": until.isoformat(), "일수": days},
        "수집일": date.today().isoformat(),
        "customer_id": str(getattr(client.settings, "customer_id", "")),
        "일별": [일별[k] for k in sorted(일별)],
        "검색어": 검색어,
        "경고": 경고,
    }
    path = OUT / "성과_추세.json"
    path.parent.mkdir(parents=True, exist_ok=True)

    # ── 덮어쓰기 전에 직전 것을 남긴다 ──────────────────────────────
    # 🔴 「클릭당 비용이 지난 기간보다 올랐나」(광고 관리 #4)는 **비교 대상이
    #    있어야** 답할 수 있는데, 지금까지는 매번 같은 파일을 덮어써서
    #    직전 값이 영영 사라졌다. 새 API 호출 없이 파일 하나만 옮기면 된다.
    #
    #    ⚠️ 데모 데이터는 남기지 않는다 — 가짜를 «지난 기간»으로 삼으면
    #       다음 실측이 그 가짜와 견줘진다.
    if path.exists():
        try:
            직전 = json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            직전 = None
        if 직전 and not 직전.get("데모"):
            (OUT / "성과_직전.json").write_text(
                json.dumps(직전, ensure_ascii=False, indent=1, default=str),
                encoding="utf-8")
            say(f"  직전 결과를 성과_직전.json 으로 남겼습니다 "
                f"({직전.get('수집일', '?')} 수집)")
        elif 직전:
            say("  직전 결과가 데모라 남기지 않았습니다 (가짜와 견주면 안 됩니다)")

    # 🔴 **남아 있는 데모 직전 파일을 지운다** (2026-08-28). 위 분기는 «데모를
    #    직전으로 삼지 않는다» 만 막는다. 그런데 `--demo` 가 만들어 둔
    #    `성과_직전.json` 이 그대로 있으면, 실측이 들어온 뒤에도 「클릭당 비용이
    #    올랐나」가 **가짜와 견준다.** 안 지우면 조용히 틀린 답이 나온다.
    _prev = OUT / "성과_직전.json"
    if _prev.exists():
        try:
            if json.loads(_prev.read_text(encoding="utf-8")).get("데모"):
                _prev.unlink()
                say("  데모 직전 파일을 지웠습니다 (실측을 가짜와 견주지 않습니다)")
        except ValueError:
            pass

    path.write_text(json.dumps(data, ensure_ascii=False, indent=1, default=str),
                    encoding="utf-8")

    # ── 주별 스냅샷 누적 ──────────────────────────────────────────
    # 🔴 **시간이 지나면 회복할 수 없는 것이다.** 「검색어 졸업·강등」은
    #    «3주 연속» 을 보는데, 우리는 기간 합계만 저장해 와서 그 카드가 영영
    #    켜지지 않았다. 지금부터 주마다 한 줄씩 쌓아 두면 3주 뒤 켜진다.
    #    안 쌓으면 3주 뒤에도 «3주 뒤에 켜집니다» 라고 말하게 된다.
    #
    #    ⚠️ 데모는 쌓지 않는다 — 가짜가 이력에 섞이면 되돌릴 수 없다.
    if not data.get("데모"):
        주 = date.today().isocalendar()
        키 = f"{주[0]}-W{주[1]:02d}"
        snap = OUT / "성과_주별.jsonl"
        기존 = set()
        if snap.exists():
            for ln in snap.read_text(encoding="utf-8").splitlines():
                try:
                    기존.add(json.loads(ln).get("주"))
                except ValueError:
                    pass
        if 키 in 기존:
            say(f"  주별 스냅샷 — {키} 는 이미 있습니다 (주 1회만 쌓습니다)")
        else:
            with snap.open("a", encoding="utf-8") as f:
                f.write(json.dumps({
                    "주": 키, "수집일": date.today().isoformat(),
                    "customer_id": data["customer_id"],
                    "검색어": [{k: r.get(k) for k in
                                ("키워드", "광고그룹", "노출수", "클릭수", "광고비",
                                 "평균순위", "입찰가")} for r in 검색어],
                }, ensure_ascii=False) + "\n")
            say(f"  주별 스냅샷 {키} 저장 (누적 {len(기존) + 1}주)")

    총 = {k: sum(d[k] for d in data["일별"]) for k in ("노출수", "클릭수", "광고비")}
    say("")
    say("=" * 56)
    for k, v in 총.items():
        say(f"  {k:<8s} {v:,}")
    say(f"저장: {path}")
    if not any(총.values()):
        say("")
        say("⚠️ 기간 전체의 노출·클릭·광고비가 0입니다. 「성과」 탭은")
        say("   «0» 대신 «무엇을 해야 채워지는지» 를 냅니다.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
