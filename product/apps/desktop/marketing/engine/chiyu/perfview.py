"""성과 화면 — «한 게 효과가 있었나» 에 답하는 자리.

## 이 화면이 다른 화면과 다른 점

지금까지 만든 화면은 전부 **"무엇을 할까"** 에 답한다. 이 화면은
**"한 게 효과가 있었나"** 에 답해야 한다. 그런데 답할 수가 없다.

네이버가 주는 지표는 여섯 개뿐이다.

    impCnt(노출) · clkCnt(클릭) · salesAmt(광고비) · ctr · cpc · avgRnk

**상담도 수임도 없다.** 마케팅 대시보드 문헌이 공통으로 지적하는 것이
"허영 지표(vanity metric)는 주목을 재고 사업 지표는 행동을 잰다"이고,
**노출수가 그 대표 사례**다. 즉 네이버가 주는 것 대부분이 허영 지표다.

## 그래서 히어로 자리에 «못 재는 것» 을 놓는다

화면의 가장 큰 자리(40-30-20-10 규칙의 40%)에 보통은 자랑할 숫자를 놓는다.
여기서는 **"상담을 셀 수 없습니다"** 를 놓는다.

지금 이 프로젝트에서 가장 중요한 정보는 "클릭이 21회"가 아니라
**"측정 수단이 없어서 다음 판단을 못 한다"** 는 사실이기 때문이다.
예산 사다리(`ladder.py`)가 게이트 A 에서 멈춰 있는 것과 같은 이야기다.

## 상태를 셋으로 나눈다 — 0 을 성과로 보여주지 않는다

    미등록   광고를 아직 안 켰다        → 무엇을 해야 채워지는지 안내
    대기     켰지만 데이터가 아직 없다   → 며칠 뒤 다시 (등록 후 하루는 걸린다)
    있음     실제 화면

**0원 쓴 것과 못 재는 것은 다르다.** 글쓰기 탭이 통째로 비어 있었는데 아무도
몰랐던 사고(#033)와 같은 실수를 반복하지 않기 위해 상태를 명시한다.

## ⚠️ 한계

* **전환을 못 잰다.** 이 화면의 히어로 메시지가 그것이다.
* **avgRnk(평균 노출순위)는 쓰지 않는다.** 광고 순위이지 검색 순위가 아닌데
  「몇 위」로 읽혀 오해를 부른다. 3번 섹션의 블로그 순위와 헷갈린다.
* **켠 검색어만** 나온다. 안 켠 것은 여기 없다.
* **한 달 단위**다. 일 단위는 표본이 작아 흔들린다.
"""

from __future__ import annotations

import html
from datetime import date

import pandas as pd


def E(x) -> str:
    return html.escape(str(x), quote=True)


def _won(v) -> str:
    if v is None or (isinstance(v, float) and v != v):
        return "—"
    return f"{int(round(v)):,}원"


def _num(v) -> str:
    if v is None or (isinstance(v, float) and v != v):
        return "—"
    return f"{int(v):,}"


# ── 검색어별 한 줄 판단 ──────────────────────────────────────────────────
#
# 🔴 기준을 **절대값**으로 박는다. 상대 순위(백분위·사분면)로 판단하면
#    데이터가 조금만 흔들려도 «유지» 가 «끄기» 로 뒤집힌다 — 글감을 사분면으로
#    고르다가 2개 → 1개가 된 일(#040)과 같은 함정이다.
#
# 숫자의 근거
#   노출 100회  광고가 «보이기는 했다» 고 말할 수 있는 최소선. 그 아래는 표본 부족.
#   클릭 1회    "사람이 눌렀다"의 최소. 0 과 1 사이가 가장 큰 차이다.
#   CTR 0.5%    산재 평균이 1.2% 다. 그 절반 아래면 문구나 자리가 안 맞는 것.
MIN_IMP = 100
LOW_CTR = 0.005


def judge(row) -> tuple[str, str]:
    """(판정, 이유). **끄라고 단정하지 않는다** — 판단은 사무소가 한다(원칙 1)."""
    imp = int(row.get("노출수") or 0)
    clk = int(row.get("클릭수") or 0)
    cost = int(row.get("광고비") or 0)

    if imp == 0:
        return "노출 없음", "광고가 뜬 적이 없습니다. 입찰가가 낮거나 검색이 없었습니다"
    if imp < MIN_IMP:
        return "판단 이르다", f"노출이 {imp:,}회뿐이라 아직 판단할 표본이 아닙니다"
    if clk == 0:
        return "끄기 검토", f"{imp:,}회 보였는데 클릭이 0입니다. 문구나 자리가 안 맞습니다"
    ctr = clk / imp
    if ctr < LOW_CTR:
        return "지켜보기", f"노출 대비 클릭이 {ctr*100:.2f}%로 낮습니다 (평균 1.2%)"
    return "유지", f"{clk:,}회 클릭 · 클릭당 {_won(cost / clk)}"


JUDGE_CHIP = {"유지": "s", "지켜보기": "b", "끄기 검토": "r",
              "판단 이르다": "c", "노출 없음": "c"}


# ── 일 · 주 · 월 ────────────────────────────────────────────────────────
#
# 🔴 **가장 잘게 받아 두고 합쳐서 쓴다** (2026-08-26).
#    처음에는 «지난달 합계» 하나만 받았다. 그러면 "이번 주에 뭔가 달라졌나"에
#    답할 수 없다. 월 단위는 되돌아보기엔 맞지만 **지금 손볼지 판단하기엔 늦다.**
#    일별만 받아 두면 주·월은 더하기로 나오고, 반대는 영원히 안 된다.

UNITS = (("day", "일간", 14), ("week", "주간", 12), ("month", "월간", 6))


def _bucket(날짜: str, unit: str) -> str:
    y, m, d = (int(x) for x in 날짜.split("-"))
    if unit == "month":
        return f"{y:04d}-{m:02d}"
    if unit == "week":
        from datetime import date as _d
        iso = _d(y, m, d).isocalendar()
        return f"{iso[0]}-W{iso[1]:02d}"
    return 날짜


def _label(키: str, unit: str) -> str:
    if unit == "month":
        return f"{키[:4]}년 {int(키[5:7])}월"
    if unit == "week":
        return f"{키[:4]}년 {int(키[6:])}주"
    return f"{int(키[5:7])}/{int(키[8:10])}"


# 단위별로 «완결된 구간»이 며칠짜리인가. 이보다 짧으면 진행 중이다.
FULL_DAYS = {"day": 1, "week": 7, "month": 28}


def series(daily: list[dict], unit: str, limit: int | None = None) -> list[dict]:
    """일별 원자료 → 단위별 집계. 최근 것이 뒤로 온다.

    🔴 마지막 구간은 **아직 안 끝났을 수 있다** (2026-08-26).
       주 중간에 보면 그 주는 3일치뿐인데 표에는 완결된 주처럼 나오고,
       「전기 대비 -43%」 가 **나쁜 소식으로 읽힌다.** 실제로는 아직 4일이
       남아 있을 뿐이다. 각 구간에 `완결` 을 달아 화면이 구분하게 한다.
    """
    acc: dict[str, dict] = {}
    for r in daily or []:
        d = str(r.get("날짜") or "")[:10]
        if len(d) != 10:
            continue
        k = _bucket(d, unit)
        a = acc.setdefault(k, {"키": k, "이름": _label(k, unit),
                               "노출수": 0, "클릭수": 0, "광고비": 0, "일수": 0})
        for f in ("노출수", "클릭수", "광고비"):
            a[f] += int(r.get(f) or 0)
        a["일수"] += 1
    out = [acc[k] for k in sorted(acc)]
    필요 = FULL_DAYS.get(unit, 1)
    for a in out:
        a["CPC"] = (a["광고비"] / a["클릭수"]) if a["클릭수"] else None
        a["CTR"] = (a["클릭수"] / a["노출수"]) if a["노출수"] else None
        a["완결"] = a["일수"] >= 필요
    # 마지막 구간만 «진행 중» 일 수 있다. 앞쪽이 짧은 것은 수집 시작일 탓이라
    # 완결로 본다 — 그걸 «진행 중» 이라 하면 매번 첫 줄에 딱지가 붙는다.
    for a in out[:-1]:
        a["완결"] = True
    return out[-limit:] if limit else out


def totals(daily: list[dict]) -> dict:
    """기간 전체 합계."""
    t = {k: sum(int(r.get(k) or 0) for r in (daily or []))
         for k in ("노출수", "클릭수", "광고비")}
    t["CPC"] = (t["광고비"] / t["클릭수"]) if t["클릭수"] else None
    t["CTR"] = (t["클릭수"] / t["노출수"]) if t["노출수"] else None
    return t


def trend_table(daily: list[dict], unit: str, name: str, limit: int) -> str:
    """단위별 추세 표. **직전 구간 대비 변화**를 함께 낸다."""
    rows = series(daily, unit, limit)
    if not rows:
        return ('<p class="muted">아직 데이터가 없습니다.</p>')
    줄 = []
    for i, a in enumerate(rows):
        앞 = rows[i - 1] if i else None
        def 변화(f):
            # 🔴 진행 중인 구간은 **비교하지 않는다.** 3일치를 7일치와 견주면
            #    언제나 마이너스가 나오고, 그것이 «나빠졌다»로 읽힌다.
            if not a.get("완결", True):
                return '<td class="n muted">비교 보류</td>'
            if not 앞 or not 앞.get(f):
                return '<td class="n muted">—</td>'
            차 = (a[f] - 앞[f]) / 앞[f] * 100
            색 = "var(--accent)" if 차 >= 0 else "var(--alert)"
            return f'<td class="n" style="color:{색}">{차:+.0f}%</td>'
        진행 = not a.get("완결", True)
        딱지 = ('<br><span class="muted" style="font-size:10.5px">'
                f'진행 중 · {a["일수"]}일치</span>' if 진행 else "")
        tr = '<tr style="opacity:.72">' if 진행 else "<tr>"
        줄.append(
            tr + f'<td>{E(a["이름"])}{딱지}</td>'
            f'<td class="n">{_num(a["노출수"])}</td>'
            f'<td class="n"><b>{_num(a["클릭수"])}</b></td>{변화("클릭수")}'
            f'<td class="n">{_won(a["광고비"])}</td>{변화("광고비")}'
            f'<td class="n">{_won(a["CPC"])}</td></tr>')
    return (f'<div class="tw"><table><thead><tr><th>{E(name)}</th>'
            f'<th class="n">노출</th><th class="n">클릭</th><th class="n">전기 대비</th>'
            f'<th class="n">광고비</th><th class="n">전기 대비</th>'
            f'<th class="n">클릭당</th></tr></thead>'
            f'<tbody>{"".join(줄)}</tbody></table></div>')


def trend_all(daily: list[dict]) -> str:
    """일·주·월 세 벌을 만들고 버튼으로 전환한다.

    세 벌을 **파이썬에서 미리 만든다.** 자바스크립트로 집계하면 같은 로직이
    두 곳에 생기고, 그러면 언젠가 어긋난다 — 화면과 서버가 각자 목록을 들어
    어긋났던 일(#043)과 같은 구조다.
    """
    if not daily:
        return ""
    현재 = ' aria-current="true"'
    버튼 = "".join(
        '<button type="button" class="btn tbtn" data-u="%s"%s>%s</button>'
        % (u, 현재 if u == "week" else "", n)
        for u, n, _ in UNITS)
    # 🔴 차트를 **각 `tpane` 안에** 넣는다 (2026-08-30). 그러면 이미 있는
    #    일간/주간/월간 버튼이 표와 차트를 **함께** 바꾼다 — 자바스크립트를
    #    새로 만들지 않는다. 밖에 두면 «표는 월간인데 차트는 주간» 이 된다.
    #
    #    클릭수와 광고비는 단위가 달라 **그림을 따로** 그린다. 한 그림에 축을
    #    둘 두면 두 선이 만나는 자리가 아무 뜻도 없는데 뜻이 있어 보인다.
    from . import perfchart
    def 한벌(u, name, lim):
        rows = series(daily, u, lim)
        차트 = (perfchart.line(rows, "클릭수", f"클릭 수 — {name}")
                + perfchart.line(rows, "광고비", f"광고비 — {name}"))
        return f'<div class="pgrid">{차트}</div>' + trend_table(daily, u, name, lim)

    표 = "".join(
        '<div class="tpane" data-u="%s"%s>%s</div>'
        % (u, "" if u == "week" else " hidden", 한벌(u, n, lim))
        for u, n, lim in UNITS)
    return (f'<div class="tabs-sm">{버튼}</div>{표}'
            f'<p class="muted" style="font-size:11.5px">'
            f'기본은 <b>주간</b>입니다 — 일간은 하루치 표본이 작아 들쭉날쭉하고, '
            f'월간은 손볼 시점을 놓칩니다.</p>')


# ── 상태 판정 ───────────────────────────────────────────────────────────

def state(data: dict | None) -> str:
    """미등록 / 대기 / 있음."""
    if not data:
        return "미등록"
    rows = data.get("키워드") or []
    if not rows:
        return "미등록"
    if not any(int(r.get("노출수") or 0) or int(r.get("광고비") or 0) for r in rows):
        return "대기"
    return "있음"


# ── 화면 ────────────────────────────────────────────────────────────────

def demo_banner(data: dict | None) -> str:
    """예시 데이터면 **화면 맨 위에 크게** 밝힌다.

    🔴 성과 화면은 «진짜 실적» 으로 읽히는 자리다. 예시 숫자가 섞이면
       사무소가 그걸 근거로 예산을 정할 수 있다. 그래서 데이터 파일에
       `데모: true` 가 있으면 **지울 수 없는 띠**를 맨 위에 붙인다.

       파일을 만든 쪽이 아니라 **읽는 쪽에서** 검사한다 — 만든 쪽만 믿으면
       파일을 손으로 복사했을 때 표시가 사라진다.
    """
    if not (data or {}).get("데모"):
        return ""
    사유 = str((data or {}).get("데모사유") or "화면 확인용으로 만든 가짜 숫자입니다.")
    return (
        '<div class="box warn" style="border-left-width:6px;background:#fff4e8">'
        '<span class="lbl">⚠️ 예시 데이터입니다 — 실제 실적이 아닙니다</span>'
        f'<p style="margin-bottom:0"><b>{E(사유)}</b><br>'
        '이 숫자로 예산이나 검색어를 판단하지 마세요. '
        '진짜 실적을 보시려면 <b>「데이터 갱신」 탭 → 「광고 성과」</b>를 누르세요.</p></div>')


def hero(data: dict | None, 상태: str) -> str:
    """가장 큰 자리 — **상담을 셀 수 없다는 사실**.

    보통 이 자리는 자랑할 숫자를 놓는다. 여기서는 반대로 쓴다.
    """
    총 = (data or {}).get("합계") or {}
    쓴돈, 클릭 = 총.get("광고비"), 총.get("클릭수")
    맥락 = ""
    if 상태 == "있음":
        맥락 = (f"<p>이번 달 광고비 <b>{_won(쓴돈)}</b>을 썼고 클릭이 "
                f"<b>{_num(클릭)}회</b> 있었습니다. "
                f"<b>그중 몇 명이 상담으로 이어졌는지는 모릅니다.</b></p>")
    return f"""
  <div class="box warn" style="padding:22px 24px">
    <span class="lbl">이번 달 광고로 들어온 상담</span>
    <p class="big" style="font-size:26px;margin:.1em 0 .4em">아직 셀 수 없습니다</p>
    {맥락}
    <p><b>필요한 것 — 상담기록지에 칸 하나입니다.</b></p>
    <div class="box" style="background:var(--surface);margin:.6em 0">
      <p style="margin:0"><b>「어떻게 알고 연락 주셨나요?」</b><br>
      <span class="muted">□ 네이버 검색 &nbsp; □ 블로그 &nbsp; □ 지인 소개 &nbsp; □ 기타</span></p>
    </div>
    <p style="margin-bottom:0">전화는 자동으로 측정되지 않습니다. 이 한 칸이
    <b>전화 채널의 유일한 수단</b>이고, 이것만 생기면 아래 숫자들이 의미를 갖습니다.
    <span class="muted">(예산을 언제 올릴지도 여기서 결정됩니다)</span></p>
  </div>"""


def kpis(data: dict | None) -> str:
    """잴 수 있는 것 셋. **노출수는 여기 안 넣는다** — 허영 지표라서."""
    t = (data or {}).get("합계") or {}
    항목 = [("광고비", _won(t.get("광고비")), "실제로 나간 돈"),
            ("클릭수", _num(t.get("클릭수")) + "회", "사람이 실제로 누른 횟수"),
            ("클릭당 비용", _won(t.get("CPC")), "이 값이 오르면 자리가 비싸진 것")]
    셀 = "".join(
        f'<div class="kpi"><span class="kpi-k">{E(k)}</span>'
        f'<span class="kpi-v">{E(v)}</span>'
        f'<span class="kpi-d">{E(d)}</span></div>' for k, v, d in 항목)
    노출 = _num(t.get("노출수"))
    return (f'<div class="kpis">{셀}</div>'
            f'<p class="muted" style="font-size:11.5px">참고 — 노출수 {노출}회. '
            f'<b>노출은 «봤다»가 아니라 «화면에 떴다»입니다.</b> '
            f'광고가 몇 번 떴는지는 성과가 아니라서 작게 둡니다.</p>')


def table(data: dict | None, more_rows=None, pick=None) -> tuple[str, str]:
    """검색어별 성과 + **한 줄 판단**. (표HTML, 더보기버튼)"""
    rows = (data or {}).get("키워드") or []
    if not rows:
        return "", ""
    df = pd.DataFrame(rows).sort_values("광고비", ascending=False)
    줄 = []
    for _, r in df.iterrows():
        판정, 이유 = judge(r)
        칩 = JUDGE_CHIP.get(판정, "c")
        체크 = pick.cell(r["키워드"]) if pick is not None else ""
        줄.append(
            f'<tr>{체크}<td><b>{E(r["키워드"])}</b></td>'
            f'<td class="n">{_num(r.get("노출수"))}</td>'
            f'<td class="n"><b>{_num(r.get("클릭수"))}</b></td>'
            f'<td class="n">{_won(r.get("광고비"))}</td>'
            f'<td><span class="chip {칩}">{E(판정)}</span><br>'
            f'<span class="muted" style="font-size:11px">{E(이유)}</span></td></tr>')
    if more_rows is None:
        return "".join(줄), ""
    return more_rows(줄, 12, "검색어")


def compare(data: dict | None, prev: dict | None) -> str:
    """전월 대비. **역대 입상작이 전부 «전월 대비»** 라 이 자리는 비워두지 않는다."""
    if not prev:
        return ('<div class="box plain"><span class="lbl">전월 대비</span>'
                '<p style="margin-bottom:0">비교할 <b>지난달 데이터가 없습니다.</b> '
                '다음 달부터 여기에 변화가 나옵니다 — 성과는 절대값보다 '
                '<b>방향</b>이 중요합니다.</p></div>')
    a, b = (data or {}).get("합계") or {}, prev.get("합계") or {}
    줄 = []
    for k, fmt in (("광고비", _won), ("클릭수", lambda v: _num(v) + "회"),
                   ("CPC", _won)):
        이번, 지난 = a.get(k), b.get(k)
        if 이번 is None or 지난 in (None, 0):
            줄.append(f"<tr><td>{E(k)}</td><td class='n'>{fmt(이번)}</td>"
                      f"<td class='n'>{fmt(지난)}</td><td class='n'>—</td></tr>")
            continue
        차 = (이번 - 지난) / 지난 * 100
        색 = "var(--accent)" if (k != "CPC") == (차 >= 0) else "var(--alert)"
        줄.append(f"<tr><td>{E(k)}</td><td class='n'>{fmt(이번)}</td>"
                  f"<td class='n'>{fmt(지난)}</td>"
                  f"<td class='n' style='color:{색}'>{차:+.0f}%</td></tr>")
    return ('<div class="tw"><table><thead><tr><th>지표</th><th class="n">이번 달</th>'
            '<th class="n">지난달</th><th class="n">변화</th></tr></thead>'
            f'<tbody>{"".join(줄)}</tbody></table></div>')


def empty_note(상태: str, data: dict | None) -> str:
    """데이터가 없을 때. **0 을 성과로 보여주지 않는다.**"""
    if 상태 == "미등록":
        return """
  <div class="box key">
    <span class="lbl">아직 광고를 켜지 않으셨습니다</span>
    <p>등록된 검색어가 하나도 없어서 <b>보여드릴 성과가 없습니다.</b>
    0원을 쓴 것이지 성과가 나쁜 것이 아닙니다.</p>
    <p style="margin-bottom:0"><b>여기가 채워지려면</b> — 「광고」 탭에서 검색어를
    고르고 등록한 뒤, 네이버 광고관리자에서 <b>직접 켜셔야</b> 합니다.
    등록만 하면 «일시중지» 상태라 노출되지 않습니다.</p>
  </div>"""
    if 상태 == "대기":
        n = len((data or {}).get("키워드") or [])
        return f"""
  <div class="box key">
    <span class="lbl">켜신 지 얼마 안 됐습니다</span>
    <p>검색어 <b>{n}개</b>가 등록돼 있는데 아직 노출·클릭이 잡히지 않았습니다.</p>
    <p style="margin-bottom:0"><b>확인하실 것 두 가지</b> —
    ① 광고관리자에서 <b>«일시중지»를 풀었는지</b>
    ② 네이버 <b>검수</b>를 통과했는지.
    둘 다 됐다면 <b>하루 이틀 뒤</b>에 숫자가 잡히기 시작합니다.</p>
  </div>"""
    return ""


def limits() -> list[str]:
    return [
        "이 화면은 «광고가 얼마나 노출·클릭됐나»까지만 답합니다. "
        "«그래서 상담이 왔나»는 상담기록지가 있어야 답할 수 있습니다.",
        "노출수는 «봤다»가 아니라 «화면에 떴다»입니다. 성과 지표로 쓰지 마세요.",
        "평균 노출순위(avgRnk)는 일부러 뺐습니다 — 광고 순위이지 검색 순위가 아닌데 "
        "「몇 위」로 읽혀 블로그 순위와 헷갈립니다.",
        "켠 검색어만 나옵니다. 등록하지 않은 검색어는 여기 없습니다.",
        "판정(유지·지켜보기·끄기 검토)은 추천이지 지시가 아닙니다. 채택은 사무소가 합니다.",
    ]


def device_note(rows, groups=None) -> str:
    """「이 탭을 기기별로 볼 수 있나」 — **답이 «아니오» 여도 그 이유를 낸다.**

    🔴 이 화면이 답하는 것은 «성과가 얼마인가» 가 아니라 **«그 숫자를 기기별로
       가를 근거가 있는가»** 다. 근거가 없는데 빈 표를 내면 «성과가 없다» 로
       읽힌다 — 0 과 못 잼을 구분한다 (#042).

    ⚠️ 여기서 말하는 «기기» 는 광고 탭의 그것과 다르다. 광고 탭은 «PC 경매에서
       이 검색어가 얼마인가» 이고, 여기는 «이 키워드가 어느 기기용 광고그룹에
       들어 있는가» 다.

    🔴 **네이버의 진짜 기기 축은 «안 된다» 로 확정됐다 (2026-08-31).**
       그동안은 «계정이 전부 중지라 0행의 뜻을 못 가린다» 며 유보했는데,
       사무소 계정을 붙이고 **광고가 실제로 도는 상태**에서 다시 쟀다.

           30일 노출 66,409건 · breakdown=pcMobile → **1행**
           그 행에 기기 차원이 **없다** (캠페인·광고그룹 둘 다 같음)
           hh24 · dayw → 0행 · region → 1행(역시 차원 없음)
           day → 30행 (정상)

       즉 이 엔드포인트의 `breakdown` 은 `day` 말고는 축을 만들지 않는다.
       **남은 길은 별도의 리포트 API(`/stat-reports`) 뿐인데 아직 안 봤다.**
       그때까지 이 «그룹 귀속» 우회는 계속 필요하다.
    """
    from . import devsplit

    상태 = devsplit.group_split_state(rows)
    g = devsplit.by_group(rows)
    이름 = sorted({str((r or {}).get("광고그룹") or "?") for r in (rows or [])})

    다름 = (
        '<div class="box warn"><span class="lbl">⚠️ 「기기별 성과」가 아닙니다</span>'
        '<p>여기서 가르는 기준은 <b>키워드가 어느 광고그룹에 들어 있는가</b>입니다. '
        '네이버가 주는 <b>진짜 기기 축</b>은 <b>안 됩니다</b> — 2026-08-31 에 '
        '광고가 실제로 돌고 있는 상태에서 확인했습니다. 30일 노출 <b>66,409건</b>이 '
        '있는데도 <code>breakdown=pcMobile</code> 이 <b>1줄</b>만 돌려주고, 그 줄에 '
        '기기 구분이 <b>아예 없습니다</b>(캠페인·광고그룹 둘 다 같았습니다). '
        '그래서 이 우회가 필요합니다.</p>'
        '<p style="margin-bottom:0">그리고 <b>「PC 그룹」이라도 PC 전용은 아닙니다.</b> '
        '기기를 정하는 것은 이름이 아니라 광고그룹의 <b>입찰 가중치</b>입니다. '
        '둘 다 100%면 PC 그룹도 모바일에 그대로 노출됩니다.</p></div>')

    if 상태 == "없음":
        return ('<div class="box"><span class="lbl">아직 가를 것이 없습니다</span>'
                '<p style="margin-bottom:0">성과 데이터가 없습니다. 광고를 켜고 한 달 뒤 '
                '「데이터 갱신 → 광고 성과」를 돌리시면 채워집니다.</p></div>')

    if 상태 == "불가":
        return (
            '<div class="box warn"><span class="lbl">지금은 기기별로 가를 수 없습니다</span>'
            f'<p>성과에 잡힌 광고그룹이 <b>{", ".join(이름[:4]) or "—"}</b> 뿐이라 '
            '이름만으로는 <b>어느 기기용인지 알 수 없습니다.</b> 그래서 이 탭은 '
            '<b>두 면에 같은 내용</b>이 나옵니다.</p>'
            '<p style="margin-bottom:0"><b>이렇게 하시면 갈립니다</b> — 광고관리자에서 '
            '광고그룹을 <b>이름에 «PC» · «모바일»(또는 MO)이 들어가게</b> 나누시고, '
            '그 그룹으로 광고를 돌리신 뒤 성과를 다시 받으시면 됩니다. '
            '검색어를 어느 그룹에 넣을지는 <b>「광고 관리 → 기기별 그룹 배정」</b>에 '
            '이미 나와 있습니다.</p></div>' + 다름)

    n = {k: len(v) for k, v in g.items()}
    남은 = (f' · 어느 쪽인지 모르는 것 <b>{n["구분없음"]}개</b>는 <b>두 면 모두</b>에 '
            f'넣었습니다 — 빼면 어디에도 안 나옵니다' if n["구분없음"] else "")
    return (
        '<div class="box key"><span class="lbl">기기용 그룹으로 갈랐습니다</span>'
        f'<p style="margin-bottom:0">모바일 그룹 <b>{n[devsplit.MOBILE]}개</b> · '
        f'PC 그룹 <b>{n[devsplit.PC]}개</b>{남은}.</p></div>' + 다름)
