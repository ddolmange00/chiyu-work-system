"""광고 관리 — 성과를 보고 «무엇을 손볼지» 카드로 낸다.

## 왜 탭을 따로 뒀나

「광고」 탭은 **아직 켜지 않은 검색어를 고르는 곳**이고, 「성과」 탭은 **켠 뒤에
숫자를 보는 곳**이다. 그 둘 사이에 «그래서 오늘 무엇을 바꿀까»가 비어 있었다.
표를 눈으로 훑어서 «이 3개가 광고비의 절반을 쓴다»를 알아채기는 어렵다.

## 이 모듈의 규칙

**작동하지 않는 카드를 숨기지 않는다.** 데이터가 없으면 «대기»로 띄우고,
무엇이 있어야 켜지는지 적는다. 빈 화면보다 «무엇이 없어서 못 한다»가 낫다.
카드 상태는 셋뿐이다.

    작동   — 지금 데이터로 계산됐다
    대기   — 계산식은 있는데 재료가 없다 (무엇이 필요한지 적는다)
    미검증 — 재료를 받을 통로 자체가 확인 안 됐다 (짓지 않는다)

## 🔴 «미검증»을 왜 따로 두나

`stats` 의 `breakdown` 파라미터는 **모르는 값을 조용히 무시한다**(2026-08-27 실측).
`breakdown=엉터리값` 을 보내도 200 에 일별 7행이 그대로 왔다. 그걸 모르고
시간대별 기능을 지었다면 **그럴듯한 화면에 일별 숫자가 시간대 라벨을 달고**
올라갔을 것이다. 이 프로젝트가 `CPC_TOP_N` 에서 이미 한 번 당한 방식이다(#039).
그래서 통로가 확인되기 전에는 «미검증»으로 두고 계산하지 않는다.

## 한계

- 아래 어느 카드도 **«그래서 수임이 됐나»에 답하지 못한다.** 판정은 전부
  클릭 기준이고, 클릭이 상담이 되는 비율은 이 도구가 모른다(사다리 게이트 A).
- 성과 표본이 작으면 «급등»·«부진»이 대부분 잡음이다. 그래서 각 카드는
  최소 표본을 걸고, 미달이면 계산하지 않고 그렇게 말한다.
"""

from __future__ import annotations

import html
import json
import math
import re
from pathlib import Path

from .paths import output_dir

from . import adscore as _adscore

# ── 상태 ──
OK, WAIT, UNVERIFIED = "작동", "대기", "미검증"

# ── 최소 표본 (이 아래는 계산하지 않는다) ──
MIN_IMP = 100          # 노출이 이만큼은 있어야 클릭률을 말한다
MIN_CLICK = 5          # 클릭이 이만큼은 있어야 «비싸다»를 말한다
MIN_DAYS = 14          # 일별 추세를 말하려면
FLOOR_BID = 70         # 시스템 최저가 (#038) — 값이 아니라 «모름»

# 「그 기기에 판단할 만한 검색이 있는가」의 하한.
# 🔴 `adscore.CTR_MIN_VOLUME` 을 그대로 빌린다. 새 숫자를 정하면 두 곳이
#    어긋나고, 그 값은 이미 «이 아래로는 비율을 못 믿는다» 는 뜻이다.
MIN_DEVICE_VOL = _adscore.CTR_MIN_VOLUME

DEVICE_PATH = output_dir() / "기기별_진입가.json"


def E(x) -> str:
    return html.escape(str(x), quote=True)


def _won(v) -> str:
    try:
        return f"{int(round(float(v))):,}원"
    except (TypeError, ValueError):
        return "—"


def _num(v) -> str:
    try:
        return f"{int(round(float(v))):,}"
    except (TypeError, ValueError):
        return "—"


def _pct(v, digits: int = 1) -> str:
    try:
        return f"{float(v) * 100:.{digits}f}%"
    except (TypeError, ValueError):
        return "—"


def card(n: int, title: str, state: str, lead: str, *,
         rows: list | None = None, cols: list | None = None,
         need: str = "", note: str = "") -> dict:
    """카드 하나. `need` 는 «대기»일 때 무엇이 있어야 켜지는지."""
    return {"n": n, "title": title, "state": state, "lead": lead,
            "rows": rows or [], "cols": cols or [], "need": need, "note": note}


# ══════════════════════════════════════════════════════════════
#  A. 지금 데이터로 되는 것
# ══════════════════════════════════════════════════════════════

def _kw(perf: dict | None) -> list[dict]:
    return list((perf or {}).get("검색어") or [])


def _daily(perf: dict | None) -> list[dict]:
    return list((perf or {}).get("일별") or [])


def c01_money_eaters(perf) -> dict:
    """1. 돈 먹는 검색어 — 광고비의 절반을 쓰는 상위 몇 개."""
    rows = [r for r in _kw(perf) if (r.get("광고비") or 0) > 0]
    총 = sum(r["광고비"] for r in rows)
    if 총 <= 0:
        return card(1, "돈 먹는 검색어", WAIT,
                    "광고비 상위 몇 개가 전체의 절반을 쓰는지 봅니다.",
                    need="광고를 켜고 비용이 잡히면 계산됩니다.")
    rows.sort(key=lambda r: -r["광고비"])
    누적, 절반 = 0, []
    for r in rows:
        누적 += r["광고비"]
        절반.append(r)
        if 누적 >= 총 * 0.5:
            break
    out = []
    for r in 절반:
        클릭 = r.get("클릭수") or 0
        out.append([r["키워드"], _won(r["광고비"]), _pct(r["광고비"] / 총),
                    _num(클릭), _won(r["광고비"] / 클릭) if 클릭 else "클릭 0"])
    return card(1, "돈 먹는 검색어", OK,
                f"검색어 <b>{len(절반)}개</b>가 광고비 {_won(총)}의 "
                f"<b>절반</b>을 씁니다 (전체 {len(rows)}개 중).",
                rows=out,
                cols=["검색어", "광고비", "비중", "클릭", "클릭당"],
                note="여기가 비싸다는 뜻은 아닙니다. <b>돈이 어디로 가는지</b>를 "
                     "보여줄 뿐입니다. 클릭당 비용이 함께 낮으면 잘 쓰고 있는 것입니다.")


def c02_zero_impression(perf) -> dict:
    """2. 노출 0 — 끄는 게 아니라 입찰가를 올릴지 묻는다."""
    rows = _kw(perf)
    if not rows:
        return card(2, "노출이 0인 검색어", WAIT,
                    "등록했는데 한 번도 안 뜬 검색어를 찾습니다.",
                    need="광고 성과를 한 번이라도 수집하면 켜집니다.")
    zero = [r for r in rows if not (r.get("노출수") or 0)]
    일수 = ((perf or {}).get("기간") or {}).get("일수") or "?"
    if not zero:
        return card(2, "노출이 0인 검색어", OK,
                    f"등록한 {len(rows)}개 <b>전부 노출됐습니다.</b> 손볼 것이 없습니다.")
    return card(2, "노출이 0인 검색어", OK,
                f"<b>{len(zero)}개</b>가 {일수}일 동안 한 번도 안 떴습니다.",
                rows=[[r["키워드"], r.get("광고그룹") or "—"] for r in zero],
                cols=["검색어", "광고그룹"],
                note="<b>끄기 전에 입찰가부터 보십시오.</b> 노출 0은 «검색이 없다»일 수도 "
                     "있지만 «입찰가가 낮아 자리를 못 샀다»일 수도 있습니다. 둘은 "
                     "정반대의 조치를 부릅니다. 진입가가 오른 것이라면 올리는 게 맞고, "
                     "검색 자체가 없으면 끄는 게 맞습니다.")


def c03_zero_click(perf) -> dict:
    """3. 클릭 0 — 소재 탓인지 그 검색어 탓인지 가른다."""
    rows = [r for r in _kw(perf) if (r.get("노출수") or 0) >= MIN_IMP]
    if not rows:
        return card(3, "노출은 되는데 클릭이 0", WAIT,
                    "소재 문제인지 그 검색어 문제인지 가릅니다.",
                    need=f"한 검색어가 최소 {MIN_IMP:,}회는 노출돼야 판단합니다. "
                         "지금은 그만큼 노출된 검색어가 없습니다.")
    그룹클릭: dict[str, int] = {}
    for r in _kw(perf):
        g = r.get("광고그룹") or "—"
        그룹클릭[g] = 그룹클릭.get(g, 0) + (r.get("클릭수") or 0)
    zero = [r for r in rows if not (r.get("클릭수") or 0)]
    if not zero:
        return card(3, "노출은 되는데 클릭이 0", OK,
                    f"충분히 노출된 {len(rows)}개 <b>전부 클릭이 나왔습니다.</b>")
    out = []
    for r in zero:
        g = r.get("광고그룹") or "—"
        판정 = ("이 검색어만의 문제" if 그룹클릭.get(g, 0) > 0
                else "소재를 의심할 자리")
        out.append([r["키워드"], g, _num(r["노출수"]), 판정])
    소재 = sum(1 for x in out if x[3].startswith("소재"))
    return card(3, "노출은 되는데 클릭이 0", OK,
                f"<b>{len(zero)}개</b>가 {MIN_IMP:,}회 이상 떴는데 한 번도 안 눌렸습니다."
                + (f" 그중 <b>{소재}개</b>는 같은 그룹의 다른 검색어도 클릭이 0이라 "
                   "<b>문구를 의심할 자리</b>입니다." if 소재 else ""),
                rows=out, cols=["검색어", "광고그룹", "노출", "어디를 볼까"],
                note="같은 광고그룹의 <b>다른</b> 검색어에서 클릭이 나오고 있다면 문구는 "
                     "돌아가는 것이고, 그 검색어가 우리와 안 맞는 것입니다. 그룹 전체가 "
                     "0이면 문구 쪽을 봅니다.")


def c04_cpc_spike(perf, prev) -> dict:
    """4. CPC 급등 — 경쟁자가 들어온 신호. 직전 스냅샷이 있어야 한다."""
    if not prev or not (prev.get("검색어")):
        return card(4, "클릭당 비용 급등", WAIT,
                    "지난 기간보다 클릭당 비용이 30% 이상 오른 검색어를 잡습니다. "
                    "<b>경쟁자가 들어온 신호</b>입니다.",
                    need="비교할 <b>직전 기간</b>이 없습니다. 성과를 한 번 더 수집하면 "
                         "그때 직전 결과가 <code>output/성과_직전.json</code> 으로 "
                         "남고, 다음 수집부터 이 카드가 켜집니다.")
    이전 = {r["키워드"]: r for r in prev.get("검색어") or []}
    out = []
    for r in _kw(perf):
        c = r.get("클릭수") or 0
        p = 이전.get(r["키워드"])
        if not p or c < MIN_CLICK or (p.get("클릭수") or 0) < MIN_CLICK:
            continue
        now, was = r["광고비"] / c, p["광고비"] / p["클릭수"]
        if was <= 0:
            continue
        변화 = now / was - 1
        if 변화 >= 0.30:
            out.append([r["키워드"], _won(was), _won(now), f"+{변화 * 100:.0f}%"])
    out.sort(key=lambda x: -float(x[3].rstrip("%")))
    if not out:
        return card(4, "클릭당 비용 급등", OK,
                    "지난 기간보다 30% 이상 오른 검색어는 <b>없습니다.</b>")
    return card(4, "클릭당 비용 급등", OK,
                f"<b>{len(out)}개</b>의 클릭당 비용이 지난 기간보다 30% 이상 올랐습니다.",
                rows=out, cols=["검색어", "지난 기간", "이번 기간", "변화"],
                note=f"클릭 {MIN_CLICK}회 미만은 뺐습니다 — 표본이 작으면 한두 번의 "
                     "클릭으로 값이 크게 흔들립니다.")


def c06_weekly(perf, series_fn=None) -> dict:
    """6. 주간 요약 한 장."""
    daily = _daily(perf)
    if len(daily) < 7:
        return card(6, "이번 주 한 장 요약", WAIT,
                    "«이번 주 클릭 46회 · 광고비 14만원 · 지난주 대비 +12%» 한 줄.",
                    need="일별 데이터가 7일 이상 쌓여야 합니다.")
    def _sum(rows):
        return (sum(r.get("노출수") or 0 for r in rows),
                sum(r.get("클릭수") or 0 for r in rows),
                sum(r.get("광고비") or 0 for r in rows))
    이번, 지난 = _sum(daily[-7:]), _sum(daily[-14:-7]) if len(daily) >= 14 else None
    노, 클, 비 = 이번
    def _delta(now, was, 좋은쪽: int = 1):
        if not was:
            return ""
        d = now / was - 1
        방향 = "▲" if d > 0 else "▼"
        좋음 = (d > 0) if 좋은쪽 > 0 else (d < 0)
        색 = "up" if 좋음 else "down"
        return f' <span class="d {색}">{방향}{abs(d) * 100:.0f}%</span>'
    if 지난:
        d노, d클, d비 = _delta(노, 지난[0]), _delta(클, 지난[1]), _delta(비, 지난[2], -1)
        cpc이번 = 비 / 클 if 클 else 0
        cpc지난 = 지난[2] / 지난[1] if 지난[1] else 0
        dcpc = _delta(cpc이번, cpc지난, -1)
    else:
        d노 = d클 = d비 = dcpc = ""
        cpc이번 = 비 / 클 if 클 else 0
    return card(6, "이번 주 한 장 요약", OK,
                f"최근 7일 — 노출 <b>{_num(노)}</b>{d노} · "
                f"클릭 <b>{_num(클)}</b>{d클} · "
                f"광고비 <b>{_won(비)}</b>{d비} · "
                f"클릭당 <b>{_won(cpc이번)}</b>{dcpc}",
                note="화살표는 <b>바로 앞 7일</b>과 견준 값입니다. 광고비와 클릭당 비용은 "
                     "<b>줄어야</b> 좋으므로 그 방향으로 색을 칠했습니다.")


def c07_burn_rate(perf, 월예산: int) -> dict:
    """7. 예산 소진 속도 — 네이버에 월 예산이 없으니(#017) 우리가 센다."""
    daily = _daily(perf)
    if not daily or not 월예산:
        return card(7, "예산 소진 속도", WAIT,
                    "월 중순인데 예산을 80% 썼으면 알립니다.",
                    need="네이버에는 <b>월</b> 예산 한도가 없습니다(일 예산만 있습니다). "
                         "그래서 이 계산은 우리가 합니다 — 일별 광고비가 쌓이면 켜집니다.")
    최근달 = max(r["날짜"][:7] for r in daily)
    이번달 = [r for r in daily if r["날짜"].startswith(최근달)]
    쓴돈 = sum(r.get("광고비") or 0 for r in 이번달)
    일수 = len(이번달)
    if not 일수:
        return card(7, "예산 소진 속도", WAIT, "월 예산 소진 속도를 봅니다.",
                    need="이번 달 데이터가 아직 없습니다.")
    하루 = 쓴돈 / 일수
    예상 = hour = 하루 * 30
    비율 = 쓴돈 / 월예산
    if 예상 > 월예산 * 1.1:
        판정, 색 = f"이 속도면 월 {_won(예상)} — 한도 {_won(월예산)}을 넘습니다", "warn"
    elif 예상 < 월예산 * 0.5:
        판정, 색 = f"이 속도면 월 {_won(예상)} — 한도의 절반도 안 씁니다", "plain"
    else:
        판정, 색 = f"이 속도면 월 {_won(예상)} — 한도 안입니다", "plain"
    return card(7, "예산 소진 속도", OK,
                f"{최근달} — {일수}일 동안 <b>{_won(쓴돈)}</b> "
                f"(월 한도 {_won(월예산)}의 <b>{_pct(비율, 0)}</b>). {판정}.",
                note="네이버는 <b>일 예산</b>만 받습니다. 월 한도는 이 도구가 세는 것이라 "
                     "<b>넘어도 네이버가 막아주지 않습니다.</b> 넘을 것 같으면 일 예산을 "
                     "직접 내리셔야 합니다.")


WEEKS_NEEDED = 3          # «3주 연속» 을 보려면 이만큼 쌓여야 한다


def load_weeks(path=None) -> list[dict]:
    """주별 스냅샷(`output/성과_주별.jsonl`). 오래된 것이 앞에 온다."""
    p = Path(path) if path else (output_dir() / "성과_주별.jsonl")
    out = []
    try:
        for ln in p.read_text(encoding="utf-8").splitlines():
            if ln.strip():
                try:
                    out.append(json.loads(ln))
                except ValueError:
                    continue
    except OSError:
        return []
    return sorted(out, key=lambda r: str(r.get("주") or ""))


def c08_promote_demote(perf, prev, weeks=None) -> dict:
    """8. 졸업/강등 — **3주 연속**을 보려면 주별 이력이 필요하다.

    🔴 예전에는 이 카드가 «주 단위 스냅샷을 3회 쌓으면 켜집니다» 라고만 하고
       **아무도 안 쌓고 있었다.** 3주 뒤에도 같은 말을 했을 것이다.
       2026-08-31 부터 `collect_perf.py` 가 주마다 한 줄씩 쌓는다.
       그래서 이 카드는 이제 **몇 주 쌓였는지**를 말한다 — «대기» 에도
       진행이 보여야 사무소가 기다릴지 말지 정할 수 있다.
    """
    weeks = load_weeks() if weeks is None else weeks
    n = len(weeks)
    if n < WEEKS_NEEDED:
        남 = WEEKS_NEEDED - n
        쌓인 = " · ".join(str(w.get("주")) for w in weeks[-3:]) or "아직 없음"
        return card(8, "검색어 졸업 · 강등 제안", WAIT,
                    "꾸준히 성과가 나는 검색어는 입찰가를 올려 더 위로, 3주 연속 부진하면 "
                    "내립니다. <b>자동 실행이 아니라 제안</b>입니다.",
                    need=f"«3주 연속»을 보려면 주별 이력이 필요합니다. "
                         f"지금 <b>{n}주</b> 쌓였습니다({쌓인}) — "
                         f"<b>{남}주</b> 더 모이면 켜집니다. "
                         f"「데이터 갱신 → 광고 성과」를 <b>주 1회</b> 눌러 주시면 쌓입니다.")

    # 최근 3주에서 «연속» 을 본다. 한 주라도 빠지면 연속이 아니다.
    최근 = weeks[-WEEKS_NEEDED:]
    표: dict[str, list] = {}
    for w in 최근:
        for r in w.get("검색어") or []:
            표.setdefault(str(r.get("키워드")), []).append(r)
    졸업, 강등 = [], []
    for kw, rs in 표.items():
        if len(rs) < WEEKS_NEEDED:
            continue                      # 3주 내내 있던 것만 «연속» 이다
        클릭 = [int(r.get("클릭수") or 0) for r in rs]
        순위 = [float(r.get("평균순위") or 0) for r in rs if r.get("평균순위")]
        비용 = sum(int(r.get("광고비") or 0) for r in rs)
        if all(c > 0 for c in 클릭):
            졸업.append([kw, _num(sum(클릭)), _won(비용),
                         f"{sum(순위)/len(순위):.1f}위" if 순위 else "—",
                         "3주 연속 클릭이 있었습니다"])
        elif all(c == 0 for c in 클릭) and 비용 == 0:
            강등.append([kw, "0", _won(비용),
                         f"{sum(순위)/len(순위):.1f}위" if 순위 else "—",
                         "3주 연속 클릭이 없었습니다"])
    rows = [*졸업, *강등]
    if not rows:
        return card(8, "검색어 졸업 · 강등 제안", OK,
                    f"최근 <b>{WEEKS_NEEDED}주</b>를 봤는데 "
                    "<b>3주 내내 같은 방향인 검색어가 없습니다.</b> 손볼 것이 없습니다.")
    return card(8, "검색어 졸업 · 강등 제안", OK,
                f"3주 연속 클릭이 <b>있었던 것 {len(졸업)}개</b> · "
                f"<b>없었던 것 {len(강등)}개</b>입니다.",
                rows=rows,
                cols=["검색어", "3주 클릭", "3주 광고비", "평균순위", "무엇이 보였나"],
                note="🔴 <b>제안입니다.</b> 올릴지 내릴지는 노무사님이 정하십니다. "
                     "그리고 <b>중단은 제안하지 않습니다</b> — 전환이 희소한 구간에서 "
                     "자동 중단은 계정을 최소입찰가로 밀어넣습니다.")


# ══════════════════════════════════════════════════════════════
#  B. 소재
# ══════════════════════════════════════════════════════════════

def c10_inspect(ads) -> dict:
    """10. 검수 반려 — 모르면 광고가 통째로 안 나간다."""
    if not ads:
        return card(10, "소재 검수 반려 감시", WAIT,
                    "네이버가 문구를 <b>반려</b>하면 그 광고는 안 나갑니다. "
                    "지금은 반려돼도 알 길이 없습니다.",
                    need="등록된 소재가 없습니다. 소재를 올리면 매일 검수 상태를 확인합니다.")
    나쁨 = [a for a in ads if (a.get("검수상태") or "").upper() not in
            ("APPROVED", "UNDER_REVIEW", "")]
    대기 = [a for a in ads if (a.get("검수상태") or "").upper() == "UNDER_REVIEW"]
    if not 나쁨:
        return card(10, "소재 검수 반려 감시", OK,
                    f"소재 {len(ads)}개 <b>전부 통과</b>했습니다."
                    + (f" (검수 중 {len(대기)}개)" if 대기 else ""))
    return card(10, "소재 검수 반려 감시", OK,
                f"🔴 <b>{len(나쁨)}개가 반려됐습니다.</b> 반려된 소재는 노출되지 않습니다.",
                rows=[[a.get("광고그룹") or "—", a.get("제목") or "—",
                       a.get("검수상태") or "—", a.get("검수사유") or "—"] for a in 나쁨],
                cols=["광고그룹", "제목", "상태", "사유"],
                note="그룹에 통과한 소재가 하나도 없으면 <b>그 그룹의 광고가 통째로 "
                     "멈춥니다.</b> 검색어를 아무리 잘 골라도 소용없습니다.")


def c12_group_budget(perf) -> dict:
    """12. 그룹 간 예산 재배분 — 어느 지갑이 싸게 데려오나."""
    그룹: dict[str, list[int]] = {}
    for r in _kw(perf):
        g = r.get("광고그룹") or "—"
        acc = 그룹.setdefault(g, [0, 0, 0])
        acc[0] += r.get("노출수") or 0
        acc[1] += r.get("클릭수") or 0
        acc[2] += r.get("광고비") or 0
    쓸만 = {g: v for g, v in 그룹.items() if v[1] >= MIN_CLICK}
    if len(쓸만) < 2:
        return card(12, "광고그룹 간 예산 재배분", WAIT,
                    "그룹별 <b>클릭당 비용</b>을 견줘 «어느 지갑이 싸게 데려오는지» 봅니다.",
                    need=f"클릭 {MIN_CLICK}회 이상인 광고그룹이 <b>2개 이상</b>이어야 "
                         f"견줄 수 있습니다 (지금 {len(쓸만)}개).")
    rows = []
    for g, (노, 클, 비) in sorted(쓸만.items(), key=lambda x: x[1][2] / max(x[1][1], 1)):
        rows.append([g, _num(노), _num(클), _won(비), _won(비 / 클), _pct(클 / 노, 2) if 노 else "—"])
    싼, 비싼 = rows[0], rows[-1]
    배 = ""
    try:
        a = float(re.sub(r"[^\d]", "", 싼[4])); b = float(re.sub(r"[^\d]", "", 비싼[4]))
        if a > 0:
            배 = f" — <b>{b / a:.1f}배</b> 차이"
    except ValueError:
        pass
    return card(12, "광고그룹 간 예산 재배분", OK,
                f"<b>{싼[0]}</b>이 클릭 하나를 {싼[4]}에, "
                f"<b>{비싼[0]}</b>은 {비싼[4]}에 데려옵니다{배}.",
                rows=rows, cols=["광고그룹", "노출", "클릭", "광고비", "클릭당", "클릭률"],
                note="싼 쪽으로 예산을 옮기는 것이 <b>항상</b> 맞지는 않습니다. 싼 그룹이 "
                     "이미 노출을 다 먹고 있으면 돈을 더 넣어도 클릭이 안 늘어납니다 "
                     "(아래 「한계 지출점」 참고). 그리고 <b>클릭이 싸다≠상담이 싸다</b>입니다.")


def c13_saturation(perf) -> dict:
    """13. 한계 지출점 — 돈을 더 썼을 때 클릭이 비례해 늘었나."""
    daily = [r for r in _daily(perf) if (r.get("광고비") or 0) > 0]
    if len(daily) < MIN_DAYS:
        return card(13, "돈을 더 써도 클릭이 늘까 (한계 지출점)", WAIT,
                    "광고비를 올린 날 클릭이 <b>비례해</b> 늘었는지 봅니다. "
                    "안 늘면 시장이 포화된 것입니다.",
                    need=f"광고비가 잡힌 날이 {MIN_DAYS}일 이상 있어야 합니다 "
                         f"(지금 {len(daily)}일).")
    daily = sorted(daily, key=lambda r: r["광고비"])
    half = len(daily) // 2
    적, 많 = daily[:half], daily[half:]
    def _avg(rows, k):
        return sum(r.get(k) or 0 for r in rows) / len(rows)
    비적, 클적 = _avg(적, "광고비"), _avg(적, "클릭수")
    비많, 클많 = _avg(많, "광고비"), _avg(많, "클릭수")
    if 비적 <= 0 or 클적 <= 0:
        return card(13, "돈을 더 써도 클릭이 늘까 (한계 지출점)", WAIT,
                    "광고비 대비 클릭 증가를 봅니다.",
                    need="적게 쓴 날의 클릭이 0이라 비율을 낼 수 없습니다.")
    돈배 = 비많 / 비적
    클배 = 클많 / 클적
    효율 = 클배 / 돈배
    if 효율 >= 0.9:
        판정 = "돈을 쓴 만큼 클릭이 늘었습니다 — <b>아직 여유가 있습니다.</b>"
    elif 효율 >= 0.6:
        판정 = "늘긴 늘지만 <b>덜</b> 늘었습니다 — 슬슬 한계에 가까워집니다."
    else:
        판정 = "돈을 더 써도 클릭이 <b>거의 안 늘었습니다</b> — 시장이 포화입니다."
    return card(13, "돈을 더 써도 클릭이 늘까 (한계 지출점)", OK,
                f"많이 쓴 날은 적게 쓴 날보다 광고비가 <b>{돈배:.1f}배</b>인데 "
                f"클릭은 <b>{클배:.1f}배</b>였습니다. {판정}",
                rows=[["적게 쓴 날 " + f"({len(적)}일)", _won(비적), f"{클적:.1f}회",
                       _won(비적 / 클적) if 클적 else "—"],
                      ["많이 쓴 날 " + f"({len(많)}일)", _won(비많), f"{클많:.1f}회",
                       _won(비많 / 클많) if 클많 else "—"]],
                cols=["구분", "하루 평균 광고비", "하루 평균 클릭", "클릭당"],
                note="🔴 이것은 <b>상관이지 인과가 아닙니다.</b> 많이 쓴 날이 마침 검색이 "
                     "많은 날이었을 수도 있습니다. 예산을 실제로 올려보고 다시 재는 것이 "
                     "확실합니다. 그전까지는 <b>참고</b>로만 보십시오.")


# ══════════════════════════════════════════════════════════════
#  D. 검색어 확장
# ══════════════════════════════════════════════════════════════

_STOP = ("산재", "보상금", "보험", "신청", "노무사", "급여", "등급", "장해", "불승인")


def _stem(kw: str) -> str:
    """검색어에서 «무엇에 대한 것인가»만 남긴다. `목디스크산재` → `목디스크`."""
    s = re.sub(r"\s+", "", str(kw))
    for w in sorted(_STOP, key=len, reverse=True):
        s = s.replace(w, "")
    return s


def c15_neighbours(perf, pool: list[str]) -> dict:
    """15. 성과 좋은 검색어의 이웃."""
    좋음 = [r for r in _kw(perf) if (r.get("클릭수") or 0) >= MIN_CLICK]
    if not 좋음:
        return card(15, "잘 되는 검색어의 이웃 찾기", WAIT,
                    "클릭이 잘 나온 검색어와 <b>같은 말뿌리</b>를 가진 미등록 검색어를 권합니다. "
                    "«허리디스크산재불승인»이 잘 되면 «목디스크산재불승인»을 권하는 식입니다.",
                    need=f"클릭 {MIN_CLICK}회 이상인 검색어가 아직 없습니다.")
    등록 = {r["키워드"] for r in _kw(perf)}
    rows = []
    for r in sorted(좋음, key=lambda x: -(x.get("클릭수") or 0)):
        뿌리 = _stem(r["키워드"])
        if len(뿌리) < 2:
            continue
        이웃 = [k for k in pool if k not in 등록 and 뿌리 in k][:6]
        if 이웃:
            rows.append([r["키워드"], _num(r["클릭수"]), 뿌리, " · ".join(이웃)])
    if not rows:
        return card(15, "잘 되는 검색어의 이웃 찾기", OK,
                    "잘 되는 검색어의 이웃 중 <b>아직 안 켠 것이 없습니다.</b>")
    return card(15, "잘 되는 검색어의 이웃 찾기", OK,
                f"클릭이 나온 <b>{len(rows)}개</b>에서 아직 안 켠 이웃을 찾았습니다.",
                rows=rows, cols=["잘 되는 검색어", "클릭", "말뿌리", "아직 안 켠 이웃"],
                note="«말뿌리가 같다»가 «성과도 같다»는 뜻은 아닙니다. 부위나 질병이 바뀌면 "
                     "검색하는 사람도 바뀝니다. <b>후보로만</b> 보시고, 광고 탭에서 진입가와 "
                     "검색량을 확인하고 켜십시오.")


# ══════════════════════════════════════════════════════════════
#  E. 기기별
# ══════════════════════════════════════════════════════════════

def load_devices(path: Path = DEVICE_PATH) -> dict[str, dict]:
    """`collect_device.py` 가 남긴 기기별 진입가."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {r["키워드"]: r for r in data.get("검색어") or [] if r.get("키워드")}


def device_split(dev: dict, kw: str, vols) -> dict | None:
    """검색어 하나의 기기별 판정. 광고 탭의 모든 표에서도 이걸 쓴다.

    Args:
        vols: `(PC검색량, 모바일검색량)`. 모르면 `None` 또는 `(None, None)`.

    ## 🔴 비중이 아니라 **절대량**을 본다

    처음엔 «PC 비중이 15% 넘으면 PC 검색이 있는 것» 으로 판정했다. 그랬더니
    「PC 70원 · 기회」가 **11개** 나왔는데, 그 11개의 PC 검색량이 전부
    **10~30회**였다. `PC 10 ÷ 모바일 30 = 33%` 라 비중 시험은 통과하지만
    10회는 아무것도 아니다. 11개를 다 켜도 **한 달 기대 클릭이 1.1회**였다.

    비중은 «어느 쪽이 큰가» 만 말하고 «충분한가» 는 말하지 않는다.
    그래서 `adscore.CTR_MIN_VOLUME`(200회) 을 그대로 빌려 쓴다 — 그 값은
    이미 «이 아래로는 비율을 못 믿는다» 는 뜻으로 정해진 것이라 기준이 같다.

    ## ⚠️ PC 는 싸지만 **덜 눌린다**

    검색량 200회 이상에서 둘 다 실측된 21개를 보면
    **PC 클릭률 중앙값 0.15%, 모바일 0.96%** — PC 가 1/8 이다. 21개 중 19개가
    2배 이상 갈렸다. PC 진입가가 싼 데에는 이유가 있다. 클릭당 과금이라
    안 눌리면 돈은 안 나가지만, **«싸다» 를 «좋다» 로 읽으면 안 된다.**
    """
    d = dev.get(kw)
    if not d:
        return None
    mo, pc = d.get("모바일진입가"), d.get("PC진입가")
    if not mo or not pc:
        return None

    def _v(x):
        try:
            v = float(x)
            return None if v != v else v
        except (TypeError, ValueError):
            return None

    pc검색, mo검색 = (_v(vols[0]), _v(vols[1])) if vols else (None, None)
    # 「그 기기에 판단할 만한 검색이 있는가」 — 모르면 None (없다가 아니다)
    def 쓸만(v):
        return None if v is None else v >= MIN_DEVICE_VOL
    pc쓸만, mo쓸만 = 쓸만(pc검색), 쓸만(mo검색)

    싼쪽 = "PC" if pc < mo else ("모바일" if mo < pc else "같음")
    차 = abs(pc - mo) / max(min(pc, mo), 1)
    조사 = "가" if 싼쪽 == "PC" else "이"        # PC「가」 · 모바일「이」
    크기 = (f"{max(pc, mo) / max(min(pc, mo), 1):.1f}배"
            if 차 >= 1.0 else f"{차 * 100:.0f}%")
    싼쪽쓸만 = pc쓸만 if 싼쪽 == "PC" else (mo쓸만 if 싼쪽 == "모바일" else None)
    싼쪽검색 = pc검색 if 싼쪽 == "PC" else mo검색

    바닥 = None
    if pc == FLOOR_BID and mo > FLOOR_BID:
        바닥 = "PC"
    elif mo == FLOOR_BID and pc > FLOOR_BID:
        바닥 = "모바일"

    if 바닥:
        바닥쓸만 = pc쓸만 if 바닥 == "PC" else mo쓸만
        바닥검색 = pc검색 if 바닥 == "PC" else mo검색
        if 바닥쓸만 is True:
            판정 = (f"{바닥} 경매가 비었는데 {바닥} 검색이 월 "
                    f"{int(바닥검색):,}회 있습니다 — 기회")
            등급 = "기회"
        elif 바닥쓸만 is False:
            판정 = (f"{바닥}이 70원이지만 {바닥} 검색이 월 {int(바닥검색):,}회뿐입니다 "
                    f"— 켤 값어치가 없습니다")
            등급 = "무시"
        else:
            판정 = f"{바닥} 경매가 비었는데, {바닥} 검색량을 몰라 못 가릅니다"
            등급 = "미상"
    elif 차 >= 0.3 and 싼쪽쓸만 is True:
        판정 = (f"{싼쪽}{조사} {크기} 싼데 {싼쪽} 검색도 월 "
                f"{int(싼쪽검색):,}회 있습니다")
        등급 = "갈림"
    elif 차 >= 0.3 and 싼쪽쓸만 is None:
        판정 = f"{싼쪽}{조사} {크기} 싸지만 {싼쪽} 검색량을 몰라 못 가릅니다"
        등급 = "미상"
    elif 차 >= 0.3:
        # 🔴 값만 싸고 그쪽에 검색이 없으면 **배지를 붙이지 않는다.**
        #    「PC 가 5.1배 쌈」 이 PC 검색 10회짜리에 붙어 있으면 소음이다.
        판정 = (f"{싼쪽}{조사} {크기} 싸지만 {싼쪽} 검색이 월 "
                f"{int(싼쪽검색):,}회뿐입니다")
        등급 = "무시"
    else:
        판정 = "기기 차이가 크지 않습니다"
        등급 = "무관"

    # 배지용 짧은 문구도 **여기서** 만든다. 화면 쪽에서 따로 조립하면 표와
    # 배지가 서로 다른 말을 한다 — 실제로 표는 「5.1배」인데 배지만 「413%」로
    # 나왔었다.
    if 등급 == "기회":
        짧게 = f"{바닥} 70원 · 기회"
    elif 등급 == "미상":
        짧게 = ""          # 모르는 것을 배지로 알릴 이유가 없다
    elif 등급 == "갈림":
        짧게 = f"{싼쪽}{조사} {크기} 쌈"
    else:
        짧게 = ""

    # 🔴 «다른 면으로 가 보라» 는 문구도 **여기서** 만든다 (2026-08-27).
    #    화면이 `차이` 로 직접 조립했더니 «0.5배 쌉니다» 가 나왔다 — `차이` 는
    #    상대차(|a-b|/작은쪽)이고 «몇 배» 는 `크기`(큰쪽/작은쪽)다. 값을 두
    #    곳에서 조립하면 서로 다른 말을 한다는 #050 을 그대로 다시 밟았다.
    가리킴 = f"→ {싼쪽} 면이 {크기} 쌉니다" if 짧게 else ""

    return {"모바일진입가": mo, "PC진입가": pc,
            "PC검색량": pc검색, "모바일검색량": mo검색,
            "싼쪽": 싼쪽, "차이": 차, "바닥": 바닥, "판정": 판정,
            "짧게": 짧게, "가리킴": 가리킴, "등급": 등급}


def load_groups(path: Path = DEVICE_PATH) -> list[dict]:
    """`collect_device.py` 가 함께 받아 둔 광고그룹의 기기별 가중치."""
    try:
        return list(json.loads(path.read_text(encoding="utf-8")).get("그룹") or [])
    except (OSError, ValueError):
        return []


def assign(dev: dict, vols: dict) -> list[dict]:
    """검색어별 **어느 그룹에 넣을까**. 기기별 운영의 실제 산출물이다.

    판정은 셋뿐이다.

        PC 그룹      PC 가 의미 있게 싸고, PC 에 판단할 만한 검색이 있다
        모바일 그룹   그 반대
        둘 다        기기 차이가 작다 — 어디에 넣어도 비슷하다

    🔴 «싼 쪽» 만 보고 정하지 않는다. 그쪽에 **월 {vol}회 이상 검색이 있어야**
       한다. 비중만 보면 PC 검색 10회짜리가 「PC 그룹」으로 간다.
    """.replace("{vol}", str(MIN_DEVICE_VOL))
    out = []
    for kw in dev:
        s = device_split(dev, kw, vols.get(kw))
        if not s:
            continue
        if s["등급"] in ("기회", "갈림"):
            그룹 = f'{s["싼쪽"]} 그룹'
        elif s["등급"] == "무관":
            그룹 = "둘 다"
        else:
            continue                 # 값만 갈리고 그쪽에 검색이 없거나, 모른다
        out.append({"키워드": kw, "그룹": 그룹, "사유": s["판정"],
                    "모바일진입가": s["모바일진입가"], "PC진입가": s["PC진입가"],
                    "모바일검색량": s["모바일검색량"], "PC검색량": s["PC검색량"]})
    out.sort(key=lambda r: (r["그룹"], r["키워드"]))
    return out


def c19_device(dev: dict, vols: dict, groups=None, pool=None) -> dict:
    """19. 기기별 그룹 배정 — **어느 검색어를 어느 그룹에 넣을까.**

    사무소가 광고그룹을 PC 용·모바일 용 둘로 나눠 운영하기로 했다
    (2026-08-27). 그때부터 «기기별로 갈린다» 는 관찰이 «어디에 넣을까» 라는
    **결정**이 된다. 이 카드는 그 결정만 낸다.
    """
    groups = groups or []
    pool = pool or {}
    if not dev:
        return card(19, "기기별 그룹 배정", WAIT,
                    "어느 검색어를 PC 그룹에, 어느 것을 모바일 그룹에 넣을지 냅니다.",
                    need="<code>collect_device.py</code> 를 한 번 돌리면 켜집니다.")

    배정 = assign(dev, vols)
    수 = {}
    for r in 배정:
        수[r["그룹"]] = 수.get(r["그룹"], 0) + 1

    rows = [[r["키워드"], r["그룹"],
             _won(r["모바일진입가"]), _won(r["PC진입가"]),
             _num(r["모바일검색량"]), _num(r["PC검색량"])]
            for r in 배정 if r["그룹"] != "둘 다"]

    # 그룹 설정이 실제로 기기별로 걸려 있는가
    안걸림 = [g for g in groups
              if g.get("PC가중치") is not None
              and g.get("PC가중치") == g.get("모바일가중치")]
    진단 = ""
    if groups and len(안걸림) == len(groups):
        이름 = " · ".join(str(g.get("이름")) for g in groups)
        진단 = (f' 🔴 다만 지금 광고그룹({이름})은 <b>PC·모바일 가중치가 둘 다 같아</b> '
                f'기기 구분이 실제로는 걸려 있지 않습니다 — 광고관리자에서 '
                f'가중치를 조정하셔야 나눈 의미가 생깁니다.')

    pc검색, pc클릭 = pool.get("PC검색비중"), pool.get("PC클릭비중")
    규모 = ""
    if pc검색 is not None and pc클릭 is not None:
        규모 = (f"발굴표 전체로 PC 는 <b>검색의 {pc검색 * 100:.0f}%</b>, "
                f"<b>클릭의 {pc클릭 * 100:.0f}%</b>입니다. ")

    return card(19, "기기별 그룹 배정", OK,
                규모 + f"기기별 값이 있는 <b>{len(dev)}개</b> 중 "
                f"<b>PC 그룹 {수.get('PC 그룹', 0)}개</b> · "
                f"<b>모바일 그룹 {수.get('모바일 그룹', 0)}개</b>로 갈렸고, "
                f"<b>손댈 검색어는 합계 {수.get('PC 그룹', 0) + 수.get('모바일 그룹', 0)}개</b>입니다. "
                f"{수.get('둘 다', 0)}개는 기기 차이가 작아 어디에 넣어도 비슷합니다."
                + 진단,
                rows=rows,
                cols=["검색어", "넣을 그룹", "모바일 진입가", "PC 진입가",
                      "모바일 검색", "PC 검색"],
                note=_dev_note(groups))


def _dev_note(groups) -> str:
    표 = ""
    if groups:
        줄 = "".join(
            f"<tr><td>{E(g.get('이름'))}</td>"
            f"<td class='n'>{E(g.get('PC가중치'))}%</td>"
            f"<td class='n'>{E(g.get('모바일가중치'))}%</td>"
            f"<td>{E(g.get('상태'))}</td></tr>" for g in groups)
        표 = ('<div class="tw"><table><thead><tr><th>지금 광고그룹</th>'
              '<th class="n">PC 가중치</th><th class="n">모바일 가중치</th>'
              f'<th>상태</th></tr></thead><tbody>{줄}</tbody></table></div>')
    return (
        "<b>손대는 단위는 검색어가 아니라 광고그룹입니다.</b> 키워드 입찰가는 "
        "<b>한 값</b>이고 기기 구분이 없습니다. 기기를 가르는 손잡이는 광고그룹의 "
        "<b>PC/모바일 입찰 가중치(%)</b> 하나뿐이고 그룹 <b>전체</b>에 걸립니다. "
        "그래서 위 표는 «어느 검색어를 어느 그룹에 등록할까»입니다 — "
        "광고 탭에서 검색어를 고르실 때 <b>기기</b>와 <b>광고그룹</b>을 함께 "
        "고르시면 그 기기의 진입가로 등록됩니다.<br>" + 표 +
        f"⚠️ <b>싼 것과 좋은 것은 다릅니다.</b> 검색량 {MIN_DEVICE_VOL}회 이상에서 둘 다 "
        "실측된 21개를 보면 <b>PC 클릭률 0.15%, 모바일 0.96%</b> — PC 가 <b>1/8</b> "
        "입니다. PC 가 싼 데에는 이유가 있습니다.<br>"
        "🔴 그리고 <b>PC 클릭이 모바일 클릭만큼 상담이 되는지 이 도구는 모릅니다.</b> "
        "기기별 예산 배분의 최종 근거는 상담기록지가 있어야 나옵니다 (범위에서 뺀 항목).")


def c20_excluded() -> dict:
    """20 은 사무소 결정으로 제외됐다 — 지웠다는 사실만 남긴다."""
    return card(20, "상담 전환율", WAIT,
                "이 항목은 <b>이번 범위에서 제외됐습니다.</b>",
                need="상담기록지(«이 상담은 어느 검색어로 들어왔나» 한 칸)가 있어야 하는데, "
                     "그건 도구가 아니라 <b>사무소의 기록 습관</b>입니다. 다만 알아두실 것: "
                     "<b>위 어느 카드도 «그래서 수임이 됐나»에 답하지 못합니다.</b> "
                     "클릭당 3,000원이 싼지 비싼지는 상담 1건이 얼마짜리인지를 알아야 "
                     "갈립니다.")


def perf_cards(perf=None, 월예산: int = 0) -> list[dict]:
    """「성과」 탭에 얹는 것 — **숫자를 읽는** 카드.

    6(주간 요약)·7(예산 소진 속도)은 «지금 무엇을 바꿀까»가 아니라
    «지금 어떤 상태인가»다. 그래서 광고 관리가 아니라 성과 쪽이 맞다
    (2026-08-27, 사무소 요청).
    """
    return [c06_weekly(perf), c07_burn_rate(perf, 월예산)]


# 🔴 «기기 면마다 답이 달라지는 카드» 와 «면을 가로지르는 카드» 를 가른다
#    (2026-08-28). 앞의 것은 성과 **키워드 한 줄 한 줄**에서 나오므로 그 줄이
#    어느 기기용 그룹에 있느냐에 따라 답이 갈린다. 뒤의 것은 성격이 다르다 —
#      10 소재 검수      계정 단위다. 기기와 무관하다
#      12 그룹 간 예산   **그룹끼리 견주는 것**이라 한쪽 면만 보면 뜻이 없다
#      19 기기별 그룹 배정 애초에 «두 면을 어떻게 나눌까» 를 답하는 카드다
#    면별로 찍을 카드에 이 셋이 섞이면 같은 카드가 두 벌 나오면서 서로
#    다른 말을 한다 (#059 에서 등록 패널이 두 벌 됐던 것과 같은 모양).
PER_DEVICE = frozenset({1, 2, 3, 4, 8, 13, 15})
CROSS_DEVICE = frozenset({10, 12, 19})


def build_all(perf=None, prev=None, ads=None, dev=None,
              shares=None, pool=None, groups=None, pool_stats=None,
              월예산: int = 0) -> list[dict]:
    """「광고 관리」 탭에 남은 카드 10장.

    🔴 **번호는 기획 목록의 번호 그대로다 — 다시 매기지 않는다.**
       사무소 결정으로 5·9·11·14·16·17·18 이 빠지고 6·7 은 성과 탭으로 옮겨져
       `1·2·3·4·8·10·12·13·15·19` 처럼 구멍이 난다. 보기엔 어색하지만 다시
       매기면 `기능개발_기록.md` 의 함정 항목과 `tests/adops_test.py` 가
       가리키는 번호가 **통째로 어긋난다.** 대신 **화면에서 번호를 뺐다** —
       카드는 제목으로 부른다.

       빠진 것의 이유는 `REMOVED` 에 남긴다. 지운 기능이 왜 없는지 모르면
       다음 사람이 같은 것을 또 만든다.
    """
    dev = dev or {}
    shares = shares or {}
    pool = pool or []
    return [
        c01_money_eaters(perf), c02_zero_impression(perf), c03_zero_click(perf),
        c04_cpc_spike(perf, prev), c08_promote_demote(perf, prev),
        c10_inspect(ads),
        c12_group_budget(perf), c13_saturation(perf),
        c15_neighbours(perf, pool), c19_device(dev, shares, groups, pool_stats),
    ]


# 「성과」 탭으로 옮긴 것 (2026-08-27).
MOVED_TO_PERF = (6, 7)

REMOVED = (
    (5, "입찰가와 실제 지불액의 차이"),
    (9, "소재 A/B 비교"),
    (11, "부진한 소재 교체 제안"),
    (14, "예산 사다리 — 다음 단계 판정"),
    (16, "검색어와 문구가 어긋난 곳"),
    (17, "우리끼리 겹쳐 값을 올리는 곳"),
    (18, "시간대 · 요일별 배분"),
)


def limits() -> list[str]:
    return [
        "이 탭의 어느 카드도 <b>「그래서 수임이 됐나」에 답하지 못합니다.</b> "
        "판정은 전부 클릭 기준입니다.",
        "「대기」는 고장이 아닙니다. 계산식은 있는데 재료가 아직 없다는 뜻이고, "
        "무엇이 있어야 켜지는지 카드마다 적어 뒀습니다.",
        "「미검증」은 <b>일부러 비워 둔 것</b>입니다. 데이터를 받을 통로가 실제로 "
        "되는지 확인되기 전에는 짓지 않습니다.",
        "표본이 작을 때의 「급등」·「부진」은 대부분 잡음입니다. 카드마다 최소 표본을 "
        "걸어 뒀고, 미달이면 계산하지 않고 그렇게 말합니다.",
    ]
