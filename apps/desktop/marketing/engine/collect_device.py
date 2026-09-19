"""기기별 진입가 수집 — PC 와 모바일은 **다른 경매**다.

## 왜 이걸 따로 모으나

지금까지 이 프로젝트가 낸 「진입가」는 **전부 모바일 기준**이었다.
`api.exposure_minimum_bid()` 의 기본값이 `MOBILE` 이고, 아무도 그걸 바꾸지
않았다. 산재 검색이 모바일 위주라는 통념이 있었으니 의심할 이유도 없었다.

**2026-08-27 에 12개를 재보니 통념이 틀렸다.**

    산재노무사수수료   모바일 4,490원 → PC     70원   (-98%)
    뇌졸중검사비용     모바일 5,760원 → PC  2,810원   (-51%)
    공황장애산재       모바일 2,520원 → PC  1,440원   (-43%)
    건설업산재보험     모바일 2,200원 → PC  4,810원   (+119%)

같은 검색어인데 기기에 따라 값이 **두 배, 스무 배**까지 갈린다.
`산재노무사수수료` 의 PC 70원은 **시스템 최저가**다(#038) — PC 쪽엔 아무도
입찰하지 않았다는 뜻이다.

그리고 발굴표에는 이미 `PC검색량` · `모바일검색량` 이 들어 있다.
**후보 89개 중 39개가 PC 비중 40% 이상이다.** 모바일 값 하나로 판단하면
그 39개의 실제 조건을 통째로 잘못 본다.

## 무엇을 저장하나

검색어별로 `모바일진입가` · `PC진입가` 둘 다. 나머지 판단(어느 기기에
가중치를 줄지)은 `adops.py` 가 한다 — 수집기는 재기만 한다.

## ⚠️ 한계

- 진입가는 **그 순간의 경매 상태**다. 하루만 지나도 달라진다.
- 70원은 «싸다»가 아니라 «네이버가 값을 모른다»일 수 있다(#038).
  그래서 이 파일은 70원을 **그대로 저장하고**, 해석은 화면에서 한다.
- 네이버는 기기별 입찰가를 따로 걸게 하지 않는다. 광고그룹의
  **PC/모바일 입찰 가중치**(%)로만 조절된다. 그래서 산출물은 «가중치 제안»이지
  «기기별 입찰가»가 아니다.
"""

from __future__ import annotations

import json
import sys
from datetime import date
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))  # embeddable 파이썬(._pth)은 스크립트 폴더를 경로에 안 넣는다 — 2026-09-13 실사고: 기기별 진입가 종료코드 1
from chiyu import adpush, adscore, hidden
from chiyu.api import NaverAdsAPIError, NaverAdsClient
from chiyu.config import Settings, latest_workbook
from chiyu.paths import output_dir

OUT = output_dir() / "기기별_진입가.json"
BATCH = 100          # 네이버 권장 상한
MAX_KEYWORDS = 900   # 광고 탭 고유 검색어 521개 + 여유   # 이보다 많으면 자른다 — 자른 사실을 파일에 남긴다


def say(msg: str) -> None:
    print(msg, flush=True)


def _targets(path: Path) -> list[str]:
    """광고 화면에 실제로 뜨는 검색어 **전부**. 안 보이는 것을 재봐야 쓸 데가 없다.

    🔴 **`except Exception: continue` 가 조용히 4/5 를 버렸다** (2026-08-27).
       `hidden.build(df)` 를 인자 없이 불러 `TypeError` 가 났는데 그것을
       삼켰다. 그래서 「전체키워드」가 **한 건도** 안 들어왔고, 화면에 521개가
       뜨는데 기기별 값은 **104개(20%)** 뿐이었다 — 에러 한 줄 없이.

       이 프로젝트가 반복해서 당한 모양이다(#026 kin3 의 «0건을 결과 없음으로
       기록»). 그래서 **시트별로 몇 개를 얻었는지 반드시 찍고**, 한 시트라도
       0개면 그 사실을 말한다. 조용한 실패보다 시끄러운 실패가 낫다.
    """
    seen: dict[str, None] = {}
    시트 = [
        ("추천키워드", lambda d: adscore.build(d)),
        ("질병롱테일", lambda d: adscore.build(d)),
        ("전체키워드", lambda d: hidden.build(d, adpush.bid_ceiling())),
    ]
    for sheet, build in 시트:
        try:
            df = build(pd.read_excel(path, sheet_name=sheet))
        except Exception as exc:                           # noqa: BLE001
            say(f"  ! [{sheet}] 읽기 실패 — {type(exc).__name__}: {exc}")
            continue
        n = 0
        if df is not None and not df.empty and "키워드" in df.columns:
            for k in df["키워드"].astype(str):
                k = k.strip()
                if k and k.lower() != "nan":
                    if k not in seen:
                        n += 1
                    seen.setdefault(k, None)
        say(f"    [{sheet}] 새 검색어 {n}개" + ("   ← 0개입니다. 확인하세요" if not n else ""))

    # 클릭률 하한에 걸려 빠진 것들도 화면에 나온다 (「근거 약함」 표).
    try:
        rec = pd.read_excel(path, sheet_name="추천키워드")
        lt = pd.read_excel(path, sheet_name="질병롱테일")
        weak = adscore.ctr_rejected(
            pd.concat([rec, lt], ignore_index=True).drop_duplicates(subset="키워드"))
        n = 0
        for k in weak["키워드"].astype(str):
            if k.strip() and k not in seen:
                seen[k.strip()] = None
                n += 1
        say(f"    [클릭률 탈락] 새 검색어 {n}개")
    except Exception as exc:                               # noqa: BLE001
        say(f"  ! [클릭률 탈락] 실패 — {type(exc).__name__}: {exc}")

    return list(seen)


# 🔴 **네이버가 「1페이지」의 크기를 직접 알려준다** (2026-08-30 실측).
#    `average_position_bid` 에 큰 순위를 넣으면 400 을 내는데, 그 오류 문구에
#    상한이 적혀 있다 — 추측이 아니라 API 가 말해 주는 값이다.
#
#        모바일  position(7) must be lower than 5   → 실제 허용 1~5
#        PC     position(15) must be lower than 10  → 실제 허용 1~10
#
#    (문구는 "lower than 5" 인데 5 는 통과한다. 경계는 **재서** 확인했다.)
#
#    그래서 «1페이지에 걸치는 마지막 자리» 는 모바일 5위 · PC 10위다.
#    이 값을 **막차가**라고 부른다 — 그 값이면 1페이지 맨 끝에 평균적으로 뜬다.
PAGE_LAST = {"MOBILE": 5, "PC": 10}


def _batched(client: NaverAdsClient, keywords: list[str], device: str,
             what: str) -> dict[str, int]:
    """`what` — "진입가"(한 달 기준) · "하루진입가" · "1위가" · "막차가".

    🔴 **「진입가」는 기간 집계값이다** (2026-08-30 실측). `exposure_minimum_bid`
       는 `period` 를 받는데, 이 도구는 계속 기본값 `MONTH` 만 써 왔다.
       `DAY` 로 바꿔 40개를 재보니 **40개 모두 MONTH ≥ DAY** 였고 배율 중앙값이
       모바일 1.41배 · PC 2.64배였다.

           산재보험 모바일   MONTH 6,840 · DAY 3,630 · 1위 7,930 · 5위 3,570

       즉 MONTH 값은 «그 한 달 중 가장 비쌌던 상황» 을 잡는 **안전값**에 가깝고,
       모바일에서는 대체로 **1~2위에 해당하는 금액**까지 올라간다.
       그런데 화면은 그것을 «광고가 보이기 시작하는 최저 금액» 이라고 적어 왔다 —
       **틀린 설명이었다.**

       숫자는 바꾸지 않는다(스코어링 전체가 이 값 위에 서 있다). 대신 **DAY 값을
       함께 받아 나란히 낸다** — 어디에 걸지는 사무소가 고른다(설계 원칙 1).

    ⚠️ `WEEK`·`YEAR` 는 값을 돌려주지 않는다(실측). 쓸 수 있는 것은 MONTH·DAY 둘뿐.
    """
    out: dict[str, int] = {}
    for i in range(0, len(keywords), BATCH):
        chunk = keywords[i:i + BATCH]
        try:
            if what == "진입가":
                out.update(client.exposure_minimum_bid(chunk, device=device) or {})
            elif what == "하루진입가":
                out.update(client.exposure_minimum_bid(
                    chunk, device=device, period="DAY") or {})
            else:
                pos = 1 if what == "1위가" else PAGE_LAST[device]
                out.update(client.average_position_bid(
                    chunk, device=device, position=pos) or {})
        except NaverAdsAPIError as exc:
            say(f"  ! {device} {what} {i}~{i+len(chunk)} 실패: {exc}")
        say(f"  {device} {what} {min(i+BATCH, len(keywords))}/{len(keywords)}")
    return out


def main() -> int:
    demo = "--demo" in sys.argv[1:]
    try:
        if demo:
            from chiyu.mock import MockNaverAdsClient
            client = MockNaverAdsClient(Settings.load())
            say("[데모 모드] 네이버 API를 호출하지 않고 기기별 값을 만듭니다.")
        else:
            client = NaverAdsClient(Settings.load())
    except Exception as exc:                               # noqa: BLE001
        say(f"[중단] {exc}")
        return 2

    path = latest_workbook()
    if path is None:
        say("[중단] 발굴표가 없습니다. 먼저 키워드 수집을 돌리세요.")
        return 2

    keywords = _targets(path)
    잘림 = max(0, len(keywords) - MAX_KEYWORDS)
    keywords = keywords[:MAX_KEYWORDS]
    say(f"[기기별 진입가] {path.name} · 검색어 {len(keywords)}개"
        + (f" (상한 초과 {잘림}개는 뺐습니다)" if 잘림 else ""))

    mo = _batched(client, keywords, "MOBILE", "진입가")
    pc = _batched(client, keywords, "PC", "진입가")
    mo1 = _batched(client, keywords, "MOBILE", "1위가")
    pc1 = _batched(client, keywords, "PC", "1위가")
    # 1페이지 마지막 자리 — 「여기까지만 내면 1페이지 끝에 걸친다」
    moL = _batched(client, keywords, "MOBILE", "막차가")
    pcL = _batched(client, keywords, "PC", "막차가")
    # 하루 기준 진입가 — 한 달 기준과 나란히 내기 위해
    moD = _batched(client, keywords, "MOBILE", "하루진입가")
    pcD = _batched(client, keywords, "PC", "하루진입가")

    # ── 광고그룹의 기기별 가중치 ──────────────────────────────────
    # 🔴 **기기별 입찰은 검색어가 아니라 광고그룹에 걸린다** (2026-08-27 실측).
    #    키워드의 `bidAmt` 는 **한 값**이고 기기 구분이 없다. 기기를 가르는
    #    수단은 광고그룹의 `pcNetworkBidWeight` / `mobileNetworkBidWeight`
    #    뿐인데, 그것은 **그룹 전체에 걸리는 배율**이다.
    #
    #    그래서 검색어마다 PC/모바일을 나눠 봐도 **그 단위로는 손댈 수가 없다.**
    #    실제로 손대려면 «PC 가 유리한 검색어들을 따로 그룹으로 떼고 그 그룹의
    #    가중치를 조정» 해야 한다. 화면이 그 판단을 하려면 지금 가중치를 알아야
    #    하므로 여기서 함께 받아 둔다.
    그룹 = []
    if demo:
        그룹 = [
            {"이름": "치유 롱테일 모바일 (데모)", "id": "demo-mo",
             "PC가중치": 20, "모바일가중치": 100, "기본입찰가": 120,
             "상태": "PAUSED"},
            {"이름": "치유 롱테일 PC (데모)", "id": "demo-pc",
             "PC가중치": 100, "모바일가중치": 20, "기본입찰가": 120,
             "상태": "PAUSED"},
        ]
    else:
        try:
            for camp in client.campaigns():
                if camp.get("campaignTp") != "WEB_SITE":
                    continue
                for g in client._request(
                        "GET", "/ncc/adgroups",
                        params={"nccCampaignId": camp["nccCampaignId"]}) or []:
                    그룹.append({
                        "이름": g.get("name"),
                        "id": g.get("nccAdgroupId"),
                        "PC가중치": g.get("pcNetworkBidWeight"),
                        "모바일가중치": g.get("mobileNetworkBidWeight"),
                        "기본입찰가": g.get("bidAmt"),
                        "상태": g.get("status"),
                    })
            say(f"  광고그룹 {len(그룹)}개의 기기별 가중치를 받았습니다")
        except NaverAdsAPIError as exc:
            say(f"  ! 광고그룹 조회 실패(가중치 없이 진행): {exc}")

    rows = []
    for k in keywords:
        m, p = mo.get(k), pc.get(k)
        if m is None and p is None:
            continue
        rows.append({"키워드": k, "모바일진입가": m, "PC진입가": p,
                     "모바일1위가": mo1.get(k), "PC1위가": pc1.get(k),
                     "모바일막차가": moL.get(k), "PC막차가": pcL.get(k),
                     "모바일하루진입가": moD.get(k), "PC하루진입가": pcD.get(k)})

    data = {
        "데모": demo,
        "수집일": date.today().isoformat(),
        "검색어수": len(rows),
        "잘린수": 잘림,
        "한계": [
            "🔴 「진입가」는 **한 달 기준(period=MONTH)** 값입니다. 실측 40개에서 "
            "**전부** 하루 기준(DAY)보다 컸고 배율 중앙값이 모바일 1.41배 · PC 2.64배 "
            "였습니다. 「광고가 보이기 시작하는 최저 금액」이 아니라 **한 달 중 가장 "
            "비쌌던 상황을 잡는 안전값**에 가깝습니다 — 모바일에서는 1~2위에 해당하는 "
            "금액까지 올라갑니다.",
            "진입가는 잰 순간의 경매 상태입니다. 하루 뒤면 달라질 수 있습니다.",
            "70원은 시스템 최저가입니다 — 「싸다」가 아니라 「네이버가 값을 모른다」일 수 있습니다.",
            "네이버는 **검색어별** 기기 입찰가를 걸지 못합니다. 키워드의 bidAmt 는 "
            "한 값이고, 기기를 가르는 수단은 광고그룹의 PC/모바일 입찰 가중치(%)뿐인데 "
            "그것은 그룹 전체에 걸립니다. 그래서 산출물은 「그룹을 어떻게 나눌까」입니다.",
            "🔴 「막차가」와 「진입가」는 **다른 것을 잰 값**입니다. 막차가는 "
            "«평균 노출순위 N위» 를 얻는 추정치이고, 진입가는 «노출이 시작되는» "
            "최소 추정치입니다. 실측 30개에서 **막차가가 진입가보다 싼 경우가 96%** "
            "였습니다 — 둘 중 어느 것이 맞다고 단정하지 않고 **나란히** 냅니다.",
            "막차가는 «평균» 순위입니다. 그 값으로 걸면 어떤 검색에서는 1페이지에 "
            "뜨고 어떤 때는 밀립니다. 「이 값이면 항상 1페이지」가 아닙니다.",
        ],
        "1페이지끝": {"모바일": PAGE_LAST["MOBILE"], "PC": PAGE_LAST["PC"]},
        "그룹": 그룹,
        "검색어": rows,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")

    say(f"  저장 {OUT} · {len(rows)}개")
    _요약(path, {r["키워드"]: r for r in rows})
    return 0


def _요약(path: Path, dev: dict[str, dict]) -> None:
    """수집 결과를 **화면과 같은 기준으로** 센다.

    🔴 **수집기가 자기만의 셈법을 갖고 있었다** (2026-08-27). 전에는 여기서
       나눗셈 한 줄로 «30% 이상 갈리는 검색어 N개» 를 찍었다. 그 숫자는

         ① 검색량을 보지 않았다 — PC 가 10회뿐인 검색어도 «갈림» 으로 셌다
         ② 화면(`adops.device_split`)과 **다른 기준**이었다

       그래서 «63개가 갈립니다» 라고 보고했는데 실제로 손댈 것은 **9개**였다.
       숫자 자체보다 **그것이 결론처럼 읽힌다**는 점이 문제였다.

       이제 화면과 **같은 함수**를 부른다. 두 곳이 각자 세면 반드시 어긋난다
       (#043 «갱신 목록이 화면과 어긋났다» 와 같은 병).
    """
    from chiyu import adops

    vols: dict[str, tuple] = {}
    try:
        full = pd.read_excel(path, sheet_name="전체키워드",
                             usecols=["키워드", "PC검색량", "모바일검색량"])
        for k, pc, mo in zip(full["키워드"].astype(str),
                             full["PC검색량"], full["모바일검색량"]):
            try:
                pc, mo = float(pc), float(mo)
            except (TypeError, ValueError):
                continue
            # PC == 모바일 은 «반반» 이 아니라 «네이버가 안 갈라 줬다» 이다
            vols.setdefault(k, (None, None) if (pc != pc or mo != mo or pc == mo)
                            else (pc, mo))
    except Exception as exc:                               # noqa: BLE001
        say(f"  ! 검색량을 못 읽어 등급을 세지 못했습니다 — {type(exc).__name__}: {exc}")
        return

    등급: dict[str, int] = {}
    for kw in dev:
        s = adops.device_split(dev, kw, vols.get(kw))
        if s:
            등급[s["등급"]] = 등급.get(s["등급"], 0) + 1

    손댈 = 등급.get("기회", 0) + 등급.get("갈림", 0)
    say("  ── 기기별 판정 (화면과 같은 기준) ──")
    for 이름, 설명 in (("무관", "기기 차이가 작다 — 어디 넣어도 비슷"),
                       ("무시", "값은 갈리는데 싼 쪽에 검색이 없다"),
                       ("미상", "기기별 검색량을 네이버가 안 갈라 줬다"),
                       ("갈림", "값이 갈리고 싼 쪽에 검색도 있다"),
                       ("기회", "한쪽 경매가 비었고 그쪽 검색도 있다")):
        say(f"     {이름} {등급.get(이름, 0):>4}개   {설명}")
    say(f"  → 실제로 그룹을 갈라 손댈 검색어는 {손댈}개입니다"
        f" (진입가가 30% 이상 갈리는 것은 더 많지만, 싼 쪽에 검색이 없으면"
        f" 갈라 봐야 소용이 없습니다).")


if __name__ == "__main__":
    sys.exit(main())
