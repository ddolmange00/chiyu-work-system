"""광고 키워드 등록 (#015 2단계) — 별도 스크립트인 이유가 있다.

`run.py` 안에 넣지 않았다. 매달 도는 파이프라인에 **돈이 나가는 경로**가 섞여 있으면
언젠가 실수로 실행된다. 이것만 따로 손으로 부른다.

    python push_ads.py                # 진단 + 계획만 (기본값, 돈 안 나감)
    python push_ads.py --adgroup grp-xxx --confirm    # 실제 등록

`--confirm` 이 있어도 계정 진단을 통과하지 못하면 거부한다.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))

from chiyu import adpush, adscore  # noqa: E402
from chiyu.api import NaverAdsClient  # noqa: E402
from chiyu.config import Settings  # noqa: E402

KW = Path(__file__).resolve().parent / "output" / "키워드발굴_2026-08-15.xlsx"


def say(msg: str = "") -> None:
    print(msg, flush=True)


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="광고 키워드 등록 (기본은 미리보기)")
    ap.add_argument("--adgroup", help="등록할 광고그룹 ID. 없으면 조건에 맞는 것을 찾는다")
    ap.add_argument("--confirm", action="store_true",
                    help="실제로 등록한다. 없으면 계획만 보여준다")
    ap.add_argument("--max-keywords", type=int, default=adpush.MAX_KEYWORDS)
    # ⚠️ 상수가 아니라 `.env` 를 반영한 상한을 기본값으로 쓴다.
    #    상수를 쓰면 `.env` 로 올린 값이 CLI 에서만 무시된다.
    ap.add_argument("--max-bid", type=int, default=adpush.bid_ceiling())
    ap.add_argument("--max-month-cost", type=int,
                    default=adpush.month_ceiling())
    ap.add_argument("--allow-account", metavar="CUSTOMER_ID",
                    help="치유 계정이 아닌 곳에 등록할 때. 실제 CUSTOMER_ID 를 그대로 적어야 "
                         "통과한다 (테스트용)")
    ap.add_argument("--remove", metavar="KEYWORD_ID", nargs="+",
                    help="등록한 키워드를 지운다 (--confirm 필요)")
    args = ap.parse_args()

    client = NaverAdsClient(Settings.load())

    # ── 1) 계정 진단 ────────────────────────────────────────────────
    say("=" * 62)
    say("1. 계정 진단 — 이 키가 누구의 계정인가")
    say("=" * 62)
    diag = adpush.diagnose(client, allow_account=args.allow_account)
    say(f"  CUSTOMER_ID   {diag['customer_id']}")
    say(f"  캠페인        {diag['캠페인수']}개 — {', '.join(diag['캠페인'][:4])}")
    say(f"  기존 키워드   {diag['기존키워드수']}개 — {', '.join(diag['기존키워드샘플'][:6])}")
    say(f"  판정          {'통과' if diag['통과'] else '거부'}")
    say(f"  사유          {diag['사유']}")
    if diag.get("명시승인") and diag["통과"]:
        say()
        say("  " + "!" * 56)
        say("  ⚠️  치유 계정이 아닌 곳에 등록합니다. 명시적 승인으로 진행 중입니다.")
        say("      등록되는 키워드는 전부 일시중지 상태이며, 끝나면")
        say("      --remove 로 지우십시오. 로그에 '명시승인'으로 남습니다.")
        say("  " + "!" * 56)

    # 🔴 CRIT-5(a) (2026-08-22). 이전에는 `--remove` 가 아래 계정 진단 통과 여부
    # 검사보다 **먼저** 실행됐다. `adpush.remove()` 자체는 그때 `confirm` 만
    # 확인했으므로, 이 키가 헤더에 적힌 '치유 계정이 아닌 남의 계정(키워드 46개)'을
    # 가리키는 상태에서도 `--remove <id> --confirm` 이 그대로 나갈 수 있었다.
    # 진단 통과 검사를 `--remove` 처리보다 **위로** 옮긴다. (모듈 쪽 방어는
    # `adpush.remove()` 가 `diag` 를 요구하도록 별도로 걸었다 — 호출자가 이 순서를
    # 또 실수해도 막힌다.)
    if not diag["통과"]:
        say()
        say("🔴 등록을 진행하지 않습니다.")
        say("   금액을 제한해도 해결되지 않는 문제입니다 — 계정 자체가 다릅니다.")
        say("   해결 방법:")
        say("     ① 사무소 광고계정의 API 키를 발급받아 .env 의 NAVER_AD_* 를 교체")
        say("     ② .env 에 CHIYU_AD_CUSTOMER_ID=<사무소 CUSTOMER_ID> 추가")
        say("   그 뒤 이 스크립트를 다시 실행하면 진단을 통과합니다.")

        if args.remove:
            say()
            say("🔴 계정 진단을 통과하지 못해 삭제도 거부합니다.")
            return 1

        say()
        say("   아래는 '키가 맞았다면 무엇을 등록했을지'입니다. 실행되지 않습니다.")

    if args.remove:
        say()
        try:
            target = adpush.pick_adgroup(client, args.adgroup)
        except adpush.GuardFailed as exc:
            say(f"  🔴 대상 광고그룹을 찾지 못해 삭제를 거부합니다 — {exc}")
            return 1
        res = adpush.remove(client, target["id"], args.remove,
                            confirm=args.confirm, diag=diag)
        say(f"  삭제 {res}")
        return 0 if res.get("실행") else 1

    # ── 2) 등록 계획 (돈 안 나감) ───────────────────────────────────
    say()
    say("=" * 62)
    say("2. 등록 계획 — 미리보기")
    say("=" * 62)
    adtbl = adscore.build(pd.read_excel(KW, sheet_name="추천키워드"))

    existing: list[str] = []
    target = None
    if diag["통과"]:
        target = adpush.pick_adgroup(client, args.adgroup)
        existing = [str(k.get("keyword")) for k in
                    client.adgroup_keywords(target["id"]) or []]
        say(f"  대상 광고그룹  {target['name']} ({target['id']})")
        say(f"  일예산        {target['daily_budget']:,}원")

    p = adpush.plan(adtbl, existing,
                    max_keywords=args.max_keywords, max_bid=args.max_bid,
                    max_month_cost=args.max_month_cost)
    say(f"  한도          키워드 {args.max_keywords}개 · 입찰가 {args.max_bid:,}원 · "
        f"월 {args.max_month_cost:,}원")
    say()
    say(f"  {'검색어':<20}{'입찰가':>9}{'월검색':>9}{'월최대':>10}")
    for x in p["rows"]:
        say(f"  {x['키워드'][:19]:<20}{x['입찰가']:>8,}원{x['월검색']:>9,}{x['월최대비용']:>9,}원")
    say()
    say(f"  → {p['요약']}")
    if p["skipped"]:
        say(f"  건너뜀 {len(p['skipped'])}개 — "
            + ", ".join(f"{s['키워드']}({s['사유']})" for s in p["skipped"][:4]))

    # ── 3) 실제 등록 ────────────────────────────────────────────────
    say()
    say("=" * 62)
    say("3. 등록")
    say("=" * 62)
    if not args.confirm:
        say("  --confirm 이 없어 등록하지 않았습니다. 위 계획을 확인하신 뒤 붙이세요.")
        return 0
    try:
        res = adpush.push(client, target["id"] if target else "", p,
                          confirm=True, diag=diag)
    except adpush.GuardFailed as exc:
        say(f"  🔴 거부됨 — {exc}")
        return 1
    if not res["실행"]:
        say(f"  등록하지 않음 — {res['사유']}")
        return 0
    say(f"  ✅ {res['등록수']}개 등록 — {res['상태']}")
    say(f"  로그 {res['로그']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
