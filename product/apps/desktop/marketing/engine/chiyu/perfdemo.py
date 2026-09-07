"""성과 데모 — **가짜 숫자를 만들되, 비율은 실측에서 가져온다.**

## 왜 이 파일이 생겼나 (2026-08-28, 사무소 요청)

성과·광고 관리 탭을 기기 면으로 갈라 놨는데(#061), **정작 그 화면을 볼 수가
없다.** 사무소 계정 키가 아직 없고(T-03), 지금 있는 데모 성과는 광고그룹이
「산재 롱테일」 하나라 «가를 수 없음» 으로만 나온다.

그래서 **기기용 그룹으로 나뉜 데모**를 만든다. 목적은 하나다 —
«그룹을 PC·모바일로 나누면 화면이 이렇게 보인다» 를 미리 보는 것.

## 🔴 가짜를 만들 때 지키는 것

**숫자는 지어내도 «관계» 는 지어내지 않는다.** 화면이 거짓을 가르치면
사무소가 틀린 직관을 갖게 되고, 그건 나중에 실측이 와도 안 지워진다.
그래서 아래는 전부 **이 프로젝트가 실제로 잰 값**을 쓴다.

    기기별 진입가    `collect_device.py` 실측 (521개, 2026-08-27)
    기기별 검색량    발굴표의 PC검색량 / 모바일검색량
    기기별 클릭률    네이버 실측. 표본이 모자라면 실측 중앙값으로 대체
                    (모바일 0.96% · PC 0.15% — PC 가 1/8)
    그룹 배정        `adops.assign()` — 도구가 실제로 추천하는 그대로

지어낸 것은 **노출 점유율 하나**(`SHARE`)뿐이고, 그 값이 무엇을 뜻하는지
데모 사유에 적어 화면 맨 위 띠에 그대로 나온다.

## 하지 않는 것

- **실측과 섞지 않는다.** 데모는 `데모: True` 를 달고, 화면은 지울 수 없는
  띠를 붙인다(`perfview.demo_banner`). 실측 수집은 데모를 «지난 기간» 으로
  삼지 않는다(`collect_perf.py`).
- **난수를 쓰지 않는다.** 다시 만들 때마다 숫자가 흔들리면 «어제와 다른데
  왜지» 라는 질문이 생기고, 그 질문에 답할 근거가 없다. 흔들림은 검색어
  순번에서 만든다.
"""

from __future__ import annotations

import math
from datetime import date, timedelta

from . import adops, devsplit

# 🔴 유일하게 지어낸 값. «진입가로만 걸면 상위 노출이 아니므로 검색의
#    3분의 1쯤에만 광고가 보인다» 는 가정이다. 근거 없는 값이므로
#    데모 사유에 그대로 적어 화면에 낸다.
SHARE = 0.35
FLOOR_BID = 70          # 시스템 최저가 = «모른다» (#038)

# 실측 중앙값 (2026-08-27, 검색량 200회 이상에서 둘 다 잡힌 21개)
CTR_FALLBACK = {devsplit.MOBILE: 0.96, devsplit.PC: 0.15}

# 데모 광고그룹 이름. `devsplit.group_device()` 가 기기를 짚을 수 있어야 한다.
GROUP_NAME = {devsplit.MOBILE: "보호 파워 MO", devsplit.PC: "보호 파워 PC"}
CAMPAIGN = "산재 파워링크"

# 🔴 **평문으로 쓴다.** `perfview.demo_banner` 가 이 문장을 이스케이프한다 —
#    데이터 파일은 누구나 고칠 수 있으니 그쪽이 맞다. HTML 태그를 넣으면
#    화면에 `<b>` 가 글자 그대로 나온다 (실제로 한 번 그랬다).
REASON = (
    "실측이 아니라 미리보기용 가짜 실적입니다 — 사무소 계정 키가 아직 없어서(T-03) "
    "진짜 성과를 받을 수 없습니다. 다만 비율은 실측입니다: 기기별 진입가·검색량·"
    "클릭률은 네이버가 준 값 그대로이고, 그룹 배정도 「기기별 그룹 배정」 카드가 "
    "추천한 그대로입니다. 지어낸 값은 「검색의 35%에만 광고가 보인다」는 노출 가정 "
    "하나입니다. 일별로 나눌 때는 «주말이 낮다»와 «기간이 갈수록 조금씩 오른다»는 "
    "무늬를 줬습니다 — 이것도 가정입니다. 평균 노출순위도 지어냈습니다(진입가만큼 "
    "걸었다고 보고 요금표에서 순위를 이끌어냈습니다) — 「1페이지 요금표」의 «밀림» 판정을 "
    "미리 보시라고 넣은 값입니다. "
    # 🔴 이 한 줄이 없으면 두 화면이 서로 다른 말을 하는 것처럼 보인다.
    #    「기기별 그룹 배정」 카드는 «모바일 그룹 0개» 라고 하는데(기기 차이가
    #    뚜렷한 것만 세기 때문) 데모 성과에는 모바일 그룹이 30개 넘게 있다.
    #    데모가 어떤 선택을 했는지 적어야 «어느 쪽이 맞나» 라는 질문이 안 생긴다.
    "한 가지 더 — 「기기별 그룹 배정」 카드가 «둘 다»(기기 차이가 작아 어디에 "
    "넣어도 비슷한 것)로 분류한 검색어는 이 데모에서 모바일 그룹에 넣었습니다. "
    "검색의 80%가 모바일이라서입니다. 그래서 카드의 «모바일 그룹 0개»와 "
    "여기 모바일 그룹 개수가 달라 보입니다 — 둘 다 맞습니다."
)


def _num(v, default=None):
    try:
        f = float(v)
        return default if f != f else f
    except (TypeError, ValueError):
        return default


def rows(df, dev: dict, months: float = 3.0, limit: int = 40) -> list[dict]:
    """검색어별 데모 실적. 기기용 그룹으로 나뉘어 나온다.

    Args:
        df: 발굴표(추천키워드 등). `PC검색량`·`모바일검색량` 이 있어야 한다.
        dev: `collect_device.py` 산출물의 검색어별 값.
        months: 몇 달치로 볼 것인가 (90일 = 3.0).
    """
    if df is None or getattr(df, "empty", True):
        return []

    vols = {}
    for _, r in df.iterrows():
        kw = str(r.get("키워드") or "")
        if kw:
            vols[kw] = (_num(r.get("PC검색량")), _num(r.get("모바일검색량")))

    # 🔴 도구가 실제로 추천하는 배정을 그대로 쓴다. 데모가 화면과 다른 규칙으로
    #    나뉘면 «배정 카드는 PC 라는데 성과는 모바일에 있네» 가 된다.
    배정 = {r["키워드"]: r["그룹"] for r in adops.assign(dev, vols)}

    ctr_col = {devsplit.MOBILE: "모바일클릭률", devsplit.PC: "PC클릭률"}
    vol_col = {devsplit.MOBILE: "모바일검색량", devsplit.PC: "PC검색량"}

    out = []
    for i, (_, r) in enumerate(df.iterrows()):
        kw = str(r.get("키워드") or "")
        그룹 = 배정.get(kw)
        if not 그룹:
            continue
        # 🔴 「둘 다」(기기 차이가 작은 것)는 **모바일 그룹**에 둔다 — 검색의
        #    80%가 모바일이라서다. 실측 배정은 PC 그룹 9 · 둘 다 417 · 모바일
        #    그룹 0 이라, 이 선택이 없으면 데모의 모바일 면이 텅 빈다.
        #    **다만 그 사실을 `REASON` 에 적었다** — 「기기별 그룹 배정」 카드의
        #    «모바일 그룹 0개» 와 달라 보이기 때문이다.
        기기 = (devsplit.PC if 그룹.startswith(devsplit.PC)
                else devsplit.MOBILE if 그룹.startswith(devsplit.MOBILE)
                else devsplit.MOBILE)
        검색 = _num(r.get(vol_col[기기]))
        진입 = _num((dev.get(kw) or {}).get(f"{기기}진입가"))
        if not 검색 or not 진입 or 검색 <= 0:
            continue

        ctr = _num(r.get(ctr_col[기기]))
        if not ctr or ctr <= 0 or (검색 or 0) < 200:
            ctr = CTR_FALLBACK[기기]

        # 순번으로 만드는 흔들림 — 난수가 아니라 **되돌릴 수 있는** 변주다.
        흔들 = 0.75 + 0.5 * ((i * 37) % 11) / 10.0

        노출 = int(round(검색 * SHARE * months * 흔들))
        클릭 = int(round(노출 * ctr / 100.0))
        광고비 = int(round(클릭 * 진입))
        if 노출 <= 0:
            continue
        # 🔴 **순위를 입찰가와 따로 지어내면 화면이 자기모순이 된다**
        #    (2026-08-30에 실제로 그랬다). 처음엔 순번으로 순위를 흔들었는데,
        #    「6,840원 걸고 15위」인데 「막차가 3,570원」인 줄이 나왔다 —
        #    그 돈이면 이미 1페이지여야 한다. 보는 사람이 바로 알아본다.
        #
        #    그래서 순위를 **입찰가에서 이끌어낸다.** 요금표(진입가·막차가·
        #    1위가)가 실측이므로, 관계만 지키면 그림이 어긋나지 않는다.
        #      1위가 이상   → 1위 근처
        #      막차가 이상  → 1페이지 안 (끝~2위 사이)
        #      막차가 미만  → 1페이지 밖
        끝 = 5 if 기기 == devsplit.MOBILE else 10
        d = dev.get(kw) or {}
        막차 = _num(d.get(f"{기기}막차가"))
        일위 = _num(d.get(f"{기기}1위가"))
        # 데모의 «걸어 둔 값». 진입가를 기준으로 조금씩 위아래로 흔든다.
        걸어둔 = int(round(진입 * (0.6, 0.85, 1.0, 1.3, 1.7)[i % 5]))
        if 막차 and 막차 > FLOOR_BID and 걸어둔 >= 막차:
            if 일위 and 일위 > FLOOR_BID and 걸어둔 >= 일위:
                순위 = round(1.0 + (i % 3) * 0.3, 1)
            else:
                몫 = (걸어둔 - 막차) / max((일위 or 막차 * 2) - 막차, 1)
                순위 = round(max(1.5, 끝 - 몫 * (끝 - 1.5)), 1)
        else:
            # 막차가를 모르면(70원) 순위도 모르는 것이 정직하다 — 다만 데모는
            # «켜 놓고 밀린» 화면을 보여줘야 하므로 뒤쪽으로 둔다.
            순위 = round(끝 + 1 + (i * 7) % 9 * 0.7, 1)
        out.append({"키워드": kw, "캠페인": CAMPAIGN, "광고그룹": GROUP_NAME[기기],
                    "노출수": 노출, "클릭수": 클릭, "광고비": 광고비,
                    "평균순위": 순위, "입찰가": 걸어둔})

    out.sort(key=lambda r: -r["광고비"])
    if not limit or len(out) <= limit:
        return out

    # PC 클릭률이 모바일의 1/8이라 광고비만으로 상위 N개를 자르면 PC 줄이
    # 통째로 사라진다. 이 데모의 목적은 두 기기 면을 확인하는 것이므로, 실제
    # 검색 비중(모바일 약 80% · PC 약 20%)만큼 자리를 먼저 보장하고 나머지는
    # 광고비 순으로 채운다. 숫자를 바꾸지 않고 **표본 선택만** 바로잡는다.
    mo = [r for r in out if devsplit.group_device(r.get("광고그룹")) == devsplit.MOBILE]
    pc = [r for r in out if devsplit.group_device(r.get("광고그룹")) == devsplit.PC]
    def keep_zero_click(picked):
        """실제 규모를 보여 줄 0클릭 줄 하나를 표본에 남긴다."""
        if any(not r.get("클릭수") for r in picked):
            return picked
        zero = next((r for r in out if not r.get("클릭수")
                     and r["키워드"] not in {x["키워드"] for x in picked}), None)
        if zero is None or not picked:
            return picked
        counts = {}
        for row in picked:
            device = devsplit.group_device(row.get("광고그룹"))
            counts[device] = counts.get(device, 0) + 1
        replace = next((i for i in range(len(picked) - 1, -1, -1)
                        if counts.get(devsplit.group_device(picked[i].get("광고그룹")), 0) > 1),
                       len(picked) - 1)
        return [*picked[:replace], zero, *picked[replace + 1:]]

    if mo and pc:
        pc_n = max(1, round(limit * 0.2))
        picked = mo[:limit - pc_n] + pc[:pc_n]
        seen = {r["키워드"] for r in picked}
        picked.extend(r for r in out if r["키워드"] not in seen)
        return sorted(keep_zero_click(picked[:limit]), key=lambda r: -r["광고비"])
    return keep_zero_click(out[:limit])


def daily(rows_: list[dict], days: int, until: date) -> list[dict]:
    """일별 추세. 합계는 검색어별과 **정확히 맞춘다** — 안 맞으면 화면이 두 말을 한다.

    🔴 **처음엔 마지막 날에 나머지를 몰아줬다** (2026-08-30 화면에서 발견).
       클릭 101회를 90일로 나누면 하루 1.12회다. 매일 반올림해 1을 주면
       11회가 남는데, 그걸 마지막 날에 얹으니 **89일은 1이고 하루만 12**가
       됐다. 주간 차트가 «평평하다가 마지막에 급등» 으로 보였다 —
       데이터가 아니라 **나눗셈이 만든 모양**이다.

       그래서 «최대잉여»(largest remainder)로 나눈다. 남은 몫을 소수부가 큰
       날부터 하나씩 준다. 합계는 그대로이고 **한 날에 뭉치지 않는다.**

    무늬 두 가지를 준다. 둘 다 가정이므로 데모 사유에 걸려 있다.
       요일   주말이 낮다
       추이   기간이 갈수록 조금씩 오른다(광고가 자리를 잡는 모양)
    """
    총 = {k: sum(r[k] for r in rows_) for k in ("노출수", "클릭수", "광고비")}
    if days <= 0:
        return []
    요일무늬 = [1.15, 1.12, 1.08, 1.05, 0.95, 0.70, 0.65]      # 월~일
    날짜 = [until - timedelta(days=days - 1 - i) for i in range(days)]
    # 0.75 → 1.25 로 서서히 오른다. 평평한 선은 «고장» 처럼 보인다.
    w = [요일무늬[d.weekday()] * (0.75 + 0.5 * i / max(days - 1, 1))
         for i, d in enumerate(날짜)]
    합 = sum(w) or 1.0

    def 나눔(v: int) -> list[int]:
        """합이 정확히 `v` 가 되게 나눈다 — 나머지를 한 날에 몰지 않는다."""
        몫 = [v * x / 합 for x in w]
        내림 = [int(m) for m in 몫]
        남 = v - sum(내림)
        순 = sorted(range(len(몫)), key=lambda i: -(몫[i] - 내림[i]))
        for i in 순[:max(남, 0)]:
            내림[i] += 1
        return 내림

    쪼갠 = {k: 나눔(v) for k, v in 총.items()}
    return [{"날짜": d.isoformat(), **{k: 쪼갠[k][i] for k in 총}}
            for i, d in enumerate(날짜)]


def build(df, dev: dict, days: int = 90, until: date | None = None) -> dict:
    """`성과_추세.json` 과 같은 모양의 데모 묶음."""
    until = until or (date.today() - timedelta(days=1))
    since = until - timedelta(days=days - 1)
    kw = rows(df, dev, months=days / 30.0)
    return {
        "데모": True,
        "데모사유": REASON,
        "기간": {"since": since.isoformat(), "until": until.isoformat(), "일수": days},
        "수집일": date.today().isoformat(),
        "customer_id": "(데모)",
        "일별": daily(kw, days, until),
        "검색어": kw,
        "경고": ["이 숫자는 실적이 아닙니다. 화면을 미리 보려고 만든 값입니다."],
    }


def previous(cur: dict) -> dict:
    """직전 기간 데모 — 「클릭당 비용이 올랐나」·「졸업·강등」을 보이게 한다.

    🔴 **처음엔 비율 하나로 나눴다가 거의 안 갈렸다.** 데모의 클릭 수가 한 자리
       수라(월 검색이 수백 회니 당연하다) `클릭 ÷ 1.18` 을 반올림하면 **같은
       값**이 나온다. 그래서 40개 중 35개가 직전과 똑같았고, 두 카드가 계속
       «해당 없음» 이었다 — 만든 뜻이 없어진다.

       작은 정수를 다룰 때는 **비율이 아니라 «최소 한 칸은 움직인다» 를**
       보장해야 한다.

    한쪽으로만 움직이면 카드가 늘 같은 말을 하므로 오른 것과 내린 것을 섞는다.
    """
    쪽 = cur.get("검색어") or []
    kw = []
    for i, r in enumerate(쪽):
        클릭배 = (0.55, 0.8, 1.3, 1.75)[i % 4]
        cpc배 = (0.65, 1.0, 1.4)[i % 3]          # 직전 CPC. 낮으면 지금이 «급등»
        본클릭 = int(r.get("클릭수") or 0)
        클릭 = int(round(본클릭 * 클릭배))
        if 본클릭 and 클릭 == 본클릭:            # 반올림에 먹히면 한 칸 민다
            # 🔴 클릭이 1인 줄은 «내리기» 로는 못 움직인다 — 1 에서 내리면 0인데
            #    `max(1, …)` 이 다시 1 로 올려놨다. 그래서 9줄이 계속 같았다.
            #    내릴 수 없으면 **올린다.** 방향보다 «움직였다» 가 중요하다.
            클릭 = 본클릭 + 1 if (클릭배 > 1 or 본클릭 <= 1) else 본클릭 - 1
        단가 = (r["광고비"] / 본클릭) if 본클릭 else 0
        kw.append({**r,
                   "노출수": max(int(round(r["노출수"] * (0.7 + 0.2 * (i % 4)))), 1),
                   "클릭수": max(클릭, 0),
                   "광고비": max(int(round(클릭 * 단가 * cpc배)), 0)})
    기간 = dict(cur.get("기간") or {})
    일수 = int(기간.get("일수") or 90)
    until = date.fromisoformat(기간["since"]) - timedelta(days=1)
    since = until - timedelta(days=일수 - 1)
    return {**cur, "기간": {"since": since.isoformat(), "until": until.isoformat(),
                            "일수": 일수},
            "검색어": kw, "일별": daily(kw, 일수, until)}
