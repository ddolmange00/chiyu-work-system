"""지식iN 3부류 수집 — ②·③을 여기서 모으고, ①은 바로 뒤 작업(`kin_total`)이 모은다.

    ① 통합검색 1위    search.naver.com 의 robots.txt 는 `User-agent: * / Disallow: /` 다.
                     🔴 2026-10-13 대표님 결정으로 서버가 매일 밤 **자동으로** 받는다 —
                     `collect_kin_total.py`(작업 `kin_total`, 이 작업 바로 뒤에 돈다).
                     검색어 40개까지·3~6초 간격·처음 막히면 그날 중단·`CHIYU_KIN_TOTAL_AUTO=0`
                     으로 끈다. 북마클릿(`output/지식iN_수집.html`)은 예비 수단으로 남는다.
                     여기서는 저장소에 쌓인 것을 행으로 읽기만 한다.
    ② 지식iN 검색 1위  kin.naver.com — robots.txt 허용 경로. 여기서 모은다.
    ③ 답변 적은 글     검색 API. 여기서 모은다. 같은 응답으로 검색어마다 «지식iN 검색 결과
                     몇 건»과 상위 글을 `지식iN_검색API.json` 에 적는다(`chiyu/kin_search_api.py`,
                     2026-10-13 — 추가 호출은 날짜순 맨 위 글 한 번뿐이고 상한이 있다).

셋을 하나로 합치지 않는 이유는 `chiyu/kin3.py` 맨 위에 있다. 요약하면
**셋이 서로 20%만 겹쳐서** 하나가 다른 하나의 대용이 되지 못한다.

결과는 `output/지식iN_3부류.json`. 대시보드가 읽는다.

## 검색어를 20개로 정하는 방식

두 갈래에서 뽑는다. **기회점수만 쓰면 최우선 계열이 하나도 안 들어온다.**

    규모 12개  기회점수 상위 (S·A·B, 기관·서식 검색어 제외)
    최우선 8개  불승인·재심사 계열 상위

실제로 2026-08-23 기준 기회점수 상위 20개는 **전부 신청·보상 계열**이었고
불승인은 하나도 없었다. 사무소의 핵심 공략군이 목록에서 사라지는 셈이라
자리를 따로 뒀다. 어느 쪽을 먼저 답할지는 사무소가 정한다(설계 원칙 1).
"""

from __future__ import annotations

import json
import re
import sys
from datetime import date
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from chiyu import kin3, kin_search_api  # noqa: E402
from chiyu.naverhub import HubError, NaverHubClient  # noqa: E402
from chiyu.paths import output_dir  # noqa: E402
from chiyu.scoring import classify  # noqa: E402
from chiyu.seeds import Vocabulary  # noqa: E402

ROOT = Path(__file__).resolve().parent
ARCHIVE = output_dir()
OUT = ARCHIVE / "지식iN_3부류.json"

# 🔴 2026-08-26. 12+8=20 이었다. 화면에 「더 보기」를 붙이면서 늘렸다 —
#    20개는 "표에 이 정도면 되겠지" 였지 근거가 있는 숫자가 아니었다.
#    kin.naver.com 은 1.2초 간격을 지키므로 50개면 약 1분 걸린다.
N_SCALE = 30   # 기회점수 상위
N_TIER1 = 20   # 불승인·재심사 계열


def latest_workbook() -> Path:
    """가장 최근 키워드발굴 파일. ⚠️ `키워드발굴_*` 글롭은 쓰지 말 것 —
    `_사분면수정전` 같은 파일이 뒤에 와서 옛것을 집는다 (#021)."""
    pat = re.compile(r"키워드발굴_(\d{4}-\d{2}-\d{2})\.xlsx$")
    got = [(pat.search(p.name).group(1), p)
           for p in ARCHIVE.glob("*.xlsx") if pat.search(p.name)]
    if not got:
        raise SystemExit("[중단] output/키워드발굴_YYYY-MM-DD.xlsx 가 없습니다")
    return max(got)[1]


def _num(value, default: float = 0.0) -> float:
    """빈칸·NaN 을 `default` 로 바꾼다.

    🔴 `value or 0` 으로는 못 막는다 — **NaN 은 참**이라 그대로 빠져나가고,
       `int(NaN)` 이 `ValueError: cannot convert float NaN to integer` 로 터진다.
       동봉 발굴표처럼 진입가가 비어 있는 표에서 실제로 터졌다(2026-09-13).
    """
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return default if number != number else number


def pick(rec: pd.DataFrame, n_scale: int = N_SCALE,
         n_tier1: int = N_TIER1) -> list[dict]:
    """답변할 검색어. 어느 갈래에서 왔는지를 함께 남긴다.

    🔴 수만 인자로 뺐다 (2026-09-13, 계약 §15.3). 답변 대기열은 후보를 300개까지
       넓히는데, 그러려고 **새 판정을 만들면** 두 화면이 다른 검색어를 고른다 —
       같은 두 갈래(기회점수 상위 · 최우선 1단계)를 그대로 쓰고 수만 늘린다.

    🔴 시트의 `검색의도` 열을 믿지 않고 **지금 코드로 다시 판정한다.**
       엑셀은 만들어진 시점의 판정을 굳혀서 갖고 있다. 이음매 버그(#027)를
       고친 뒤에도 옛 파일은 `산재요양신청서` 를 `1_최우선` 으로 들고 있었고,
       그 라벨이 `is_noise` 의 최우선 면제를 타서 **서식 검색어가 최우선
       갈래로 들어왔다.** 판정 로직을 고쳤으면 판정도 다시 해야 한다.
    """
    vocab = Vocabulary.load()
    tier = rec["키워드"].astype(str).map(
        lambda k: classify(k, vocab).intent_tier)

    ok = rec[rec["추천등급"].isin(["S", "A", "B"])].copy()
    ok = ok[~ok.apply(
        lambda r: kin3.is_noise(r["키워드"],
                                f"{tier[r.name]}_"), axis=1)]

    scale = ok.sort_values("기회점수", ascending=False).head(n_scale)

    t1 = rec[tier == 1].copy()
    t1 = t1[~t1["키워드"].isin(scale["키워드"])]
    t1 = t1[~t1.apply(
        lambda r: kin3.is_noise(r["키워드"], "1_"), axis=1)]
    t1 = t1.sort_values("기회점수", ascending=False).head(n_tier1)

    out, seen = [], set()
    for df, why in ((scale, "규모"), (t1, "최우선")):
        for _, r in df.iterrows():
            k = str(r["키워드"])
            if k in seen:
                continue
            seen.add(k)
            out.append({
                "검색어": k,
                "갈래": why,
                "기회점수": _num(r.get("기회점수")),
                "총검색량": int(_num(r.get("총검색량"))),
                "최소노출입찰가": int(_num(r.get("최소노출입찰가"))),
                "검색의도": str(r.get("검색의도") or ""),
                "재판정단계": int(tier[r.name]),
            })
    return out


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    say = lambda m: print(m, flush=True)  # noqa: E731

    wb = latest_workbook()
    say(f"입력: {wb.name}")
    rec = pd.read_excel(wb, sheet_name="추천키워드")

    picked = pick(rec)
    keywords = [p["검색어"] for p in picked]
    say(f"검색어 {len(keywords)}개 "
        f"(규모 {sum(1 for p in picked if p['갈래']=='규모')} · "
        f"최우선 {sum(1 for p in picked if p['갈래']=='최우선')})")

    say("")
    say(f"② {kin3.KIN} — kin.naver.com")
    kin_rows = kin3.kin_rows(keywords, progress=say)

    say("")
    say(f"③ {kin3.FEW} — 검색 API")
    try:
        hub = NaverHubClient.from_env()
    except HubError as exc:
        say(f"  [건너뜀] {exc}")
        few_rows = []
        # 숫자를 지어내지 않는다 — 못 모았다는 사실만 적는다.
        kin_search_api.record_missing_key(str(exc))
    else:
        # 같은 응답으로 «지식iN 검색 결과 몇 건»·상위 글을 적는다 — 붙잡아 두면 추가 호출이 없다.
        hub = kin_search_api.Recorder(hub)
        few_rows = kin3.few_rows(hub, keywords, progress=say)
        say("")
        say("지식iN 검색 API — 검색 결과 수·상위 글")
        try:
            kin_search_api.collect(hub, keywords, progress=say)
        except Exception as exc:  # noqa: BLE001 — 덤으로 적는 자료라 3부류 저장을 막지 않는다
            say(f"  [실패] {type(exc).__name__}: {exc}")

    total_rows = kin3.total_rows(keywords)
    over = kin3.overlap(total_rows, kin_rows, few_rows)
    summ = kin3.summary(total_rows, kin_rows, few_rows, over)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        "수집일": date.today().isoformat(),
        "입력파일": wb.name,
        "검색어": picked,
        "통합검색": total_rows,
        "지식iN": kin_rows,
        "답변적은글": few_rows,
        "겹침": over,
        "요약": summ,
    }, ensure_ascii=False, indent=1), encoding="utf-8")

    say("")
    say("=" * 58)
    for k, v in summ.items():
        say(f"  {k:<14s} {v}")
    say(f"저장: {OUT}")
    if summ["통합검색_비었음"]:
        say("")
        say(f"⚠️ ① {kin3.TOTAL} 이 {summ['통합검색_비었음']}개 비어 있습니다.")
        say("   바로 뒤 작업(kin_total)이 자동으로 받습니다. 막힌 날은 output/지식iN_수집.html(북마클릿)로 모으세요.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
