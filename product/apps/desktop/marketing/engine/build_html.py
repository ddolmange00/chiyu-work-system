"""#012 — HTML 대시보드 생성기 (v3).

읽는 사람이 누구인가
    마케팅을 전혀 모르는 1인 노무사다. 'CPC'·'괴리도'·'사분면'이 무슨 말인지 모른다.
    그래서 v3 는 **숫자를 보여주는 화면이 아니라 '이번 주에 뭘 할지' 알려주는 화면**이다.

v2 에서 고친 것
    · 통계 카드에 개수만 찍혀 있었다 -> **누르면 그 목록이 펼쳐진다**
    · 표에 수치만 있었다 -> **카드로 바꾸고 "왜 추천하는지"를 문장으로 쓴다**
    · 산점도에 점만 있었다 -> **마우스를 올리면 옆 패널에 상세가 뜬다**
    · 전문용어를 그대로 썼다 -> CPC는 "광고주가 클릭 한 번에 내는 돈"으로 풀어 쓴다
    · 제목 초안이 데이터에 있는데 안 썼다 -> **바로 복사해 쓸 수 있게 보여준다**

설계 원칙 1
    결정하지 않는다. 근거와 함께 추천만 하고 선택은 사무소가 한다.

차트는 전부 인라인 SVG + 바닐라 JS (외부 라이브러리 금지 — CSP).
"""

from __future__ import annotations
import sys as _sys, pathlib as _pathlib  # noqa: E402
# embeddable 파이썬은 ._pth 때문에 작업 폴더를 sys.path 에 넣지 않는다.
# 설치본에서 옆 모듈을 못 찾는 것을 막는다.
_here = str(_pathlib.Path(__file__).resolve().parent)
if _here not in _sys.path:
    _sys.path.insert(0, _here)


import html
import json
import math
import sys
from datetime import date
from pathlib import Path
from urllib.parse import quote

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from chiyu import (actions, adcopy, adops, adpick, adpush, adscore,  # noqa: E402
                   adpause, devsplit, devview, pagebid, perfchart,
                   axes,
                   content,
                   drafts, kin3, opspanel, perfview, season, segments,
                   vocabmine)
from chiyu.paths import output_dir  # noqa: E402

ROOT = Path(__file__).resolve().parent
ARCHIVE = output_dir()
def _latest_kw() -> Path:
    """가장 최근 키워드 파일. 🔴 파일명을 박아 두면 다음 달에 조용히 틀린다.

    9월에 run.py 를 돌리면 `키워드발굴_2026-09-xx.xlsx` 가 생기는데, 파일명이
    고정돼 있으면 대시보드는 계속 8월 것을 읽는다. **에러도 안 난다** —
    지난달 숫자가 새 리포트인 척 나온다.

    ⚠️ 그냥 `glob("키워드발굴_*.xlsx")` 로 정렬하면 안 된다.
       `키워드발굴_2026-08-15_사분면수정전.xlsx` 가 뒤에 와서 **사분면 버그를
       고치기 전 파일**을 집는다. 날짜만 있는 이름으로 좁힌다.
    """
    files = sorted(ARCHIVE.glob(
        "키워드발굴_[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].xlsx"))
    if not files:
        raise SystemExit("고정 아카이브에 키워드발굴_YYYY-MM-DD.xlsx 가 없습니다. "
                         "python run.py 를 먼저 실행하세요.")
    return files[-1]


KW = _latest_kw()
GOV = ROOT / "data.go"
OUT = ARCHIVE / "치유_대시보드.html"


INTENT_HELP = {
    "1_최우선(불승인·재심사)": ("이미 거절당한 사람", "산재 신청이 불승인된 뒤 검색하는 사람입니다. "
                                          "지금 당장 대리인이 필요한 상태라 상담으로 이어질 확률이 가장 높습니다."),
    "2_실행(신청·보상)": ("신청하려는 사람", "산재를 신청하려고 절차·서류를 알아보는 단계입니다."),
    "3_정보탐색": ("알아보는 사람", "아직 신청 결심 전입니다. 정보를 주면서 신뢰를 쌓는 글이 맞습니다."),
    "4_기타": ("증상·질병을 알아보는 사람", "자기 병이 산재가 되는지 확인하려는 단계로 보입니다."),
}

E = html.escape
A, R, F = "var(--accent)", "var(--alert)", "var(--ink-faint)"



# ── 지식iN 3부류 ─────────────────────────────────────────────────────
#
# 하나로 합치지 않는다. 세 지표가 서로 20%만 겹쳐서 **하나가 다른 하나의
# 대용이 되지 못한다**(`chiyu/kin3.py` 참조). 합치는 순간 거짓말이 된다.
#
# ①(통합검색 1위)은 search.naver.com 의 robots.txt 가 `User-agent: * / Disallow: /`
# 라 오래 **자동 수집하지 않는 부류**였다. 2026-10-13 대표님 결정으로 서버가 매일 밤
# 첫 페이지를 자동으로 받는다(작업 `kin_total`, 막히면 그날 중단 — `kin3.auto_total`).
# 그래도 막힌 날은 비어 있을 수 있으므로 **비었다는 사실을 화면에서 숨기지 않는다.**
# 숨기면 "다 모았다"로 읽힌다.

# 세 지표를 서로 대조해 본 결과. 이 숫자가 3부류로 나눈 근거 전체다.
KIN3_AGREE = [
    ("검색 API", "지식iN 내부검색", "21%", "n=24 · 2026-08-22"),
    ("지식iN 내부검색", "통합검색", "20%", "n=5 · 2026-08-23 사무소 대조"),
    ("검색 API", "통합검색", "20%", "n=5 · 2026-08-23 사무소 대조"),
]


def kin3_draft(title: str) -> str:
    """답변 초안 접기.

    🔴 2026-08-26. 전에는 유형별 **고정 문단**만 냈다. 그래서
       `허리디스크 휴업급여 얼마` 와 `손목 골절 휴업급여 얼마` 가 **글자 하나
       다르지 않은 답**을 받았다. 질문자는 그걸 바로 알아본다.
       이제 질문에서 부위·상태·직종·시점을 뽑아 도입과 곁문단이 달라진다.

    ⚠️ 지식iN 질문 목록에는 **제목만** 있고 본문이 없다. 그래서 뽑을 수 있는
       사실이 제목에 든 것뿐이다. 본문까지 있으면 더 정확해진다 (T-14).
    """
    d = drafts.kin_answer({"q": title, "desc": ""})
    본문 = list(d["문단"])
    if d.get("근거"):
        본문.append(d["근거"])
    full = (chr(10) * 2).join(본문 + [d["맺음"]])

    뽑은 = " · ".join(f"{k} {v}" for k, v in d["사실"].items()
                      if v and k != "회사언급")
    뽑은칩 = (f'<p class="muted" style="font-size:11px;margin:.2em 0">'
              f'질문에서 읽은 것 — {E(뽑은)}</p>' if 뽑은 else "")
    준비물 = ("".join(f"<li>{E(x)}</li>" for x in d.get("준비물", [])))

    return (f'<details style="margin-top:5px"><summary style="cursor:pointer;font-size:11.5px">'
            f'답변 초안 ({E(d["유형"])}'
            + (f'+{E(d["곁유형"])}' if d.get("곁유형") else "")
            + f' · {d["글자수"]}자)</summary>'
            + 뽑은칩
            + "".join(f'<p style="margin:.45em 0;font-size:12.5px">{E(x)}</p>'
                      for x in d["문단"])
            + (f'<p style="margin:.45em 0;font-size:12px;color:var(--ink-muted)">'
               f'{E(d["근거"])}</p>' if d.get("근거") else "")
            + f'<p style="margin:.45em 0;font-size:12.5px">{E(d["맺음"])}</p>'
              f'<button class="mini" data-copy="{E(full)}" aria-label="복사">전체 복사</button>'
            + (f'<div class="box plain" style="margin:.6em 0 0;padding:8px 11px">'
               f'<span class="lbl" style="font-size:9.5px">상담 때 가져오시면 좋은 것</span>'
               f'<ul style="margin:0;padding-left:16px;font-size:12px">{준비물}</ul></div>'
               if 준비물 else "")
            + f'<p class="muted" style="font-size:11px">⚠️ {E(d["검토"])}</p></details>')


def kin3_head(no: str, name: str, chip: str) -> str:
    """부류 머리. 번호를 비우면 제목 없이 «출처·한계» 줄만 낸다
    (섹션 제목이 이미 이름을 말하고 있을 때)."""
    제목 = (f'<h3 style="font-size:15px;margin:22px 0 4px;display:flex;'
            f'align-items:center;gap:8px;flex-wrap:wrap">'
            f'<span class="chip {chip}">{no}</span>{E(name)}</h3>' if no else "")
    return (제목
            + f'<p class="muted" style="margin:0 0 8px;font-size:12px">'
              f'<b>어떻게 얻었나</b> {E(kin3.SOURCE[name])} · '
              f'<b>한계</b> {E(kin3.LIMIT[name])}</p>')


def kin3_html(data: dict) -> str:
    """섹션 11 본문. 데이터가 없으면 없다고 말한다."""
    미수집 = not data
    if not data:
        # 비어 있어도 세 부류의 자리는 유지한다. 섹션 자체를 없애면 사용자는
        # 기능이 없는 것인지 아직 안 모은 것인지 구분할 수 없고, 왼쪽 기능
        # 목록에서도 통째로 사라진다.
        data = {"검색어": [], "요약": {}, "지식iN": [], "답변적은글": [], "겹침": []}

    picked = {p["검색어"]: p for p in data.get("검색어", [])}
    summ = data.get("요약", {})

    def 갈래(q: str) -> str:
        g = picked.get(q, {}).get("갈래", "")
        cls = "a" if g == "최우선" else "c"
        return f'<span class="chip {cls}" style="font-size:9.5px">{E(g)}</span>' if g else ""

    # ── 왜 셋인가 ──
    agree = "".join(
        f"<tr><td>{E(a)}</td><td>{E(b)}</td><td class=\"n\"><b>{E(pct)}</b></td>"
        f"<td class=\"muted\" style=\"font-size:11.5px\">{E(n)}</td></tr>"
        for a, b, pct, n in KIN3_AGREE)

    why = (
        '<div class="box warn"><span class="lbl">🔴 왜 하나로 안 합치는가</span>'
        '<p>“검색하면 맨 위에 뜨는 지식iN 글”을 자동으로 알아내려고 지표를 '
        '<b>세 번 바꿔 봤습니다.</b> 각 지표가 실제 화면과 얼마나 맞는지 쟀습니다.</p>'
        '<div class="tw" style="margin:10px 0"><table><thead><tr>'
        '<th>지표</th><th>비교 대상</th><th class="n">일치율</th><th>측정</th>'
        f'</tr></thead><tbody>{agree}</tbody></table></div>'
        '<p><b>셋 다 20%대입니다.</b> 상위 5개 중 하나를 눈 감고 찍어도 20%가 나옵니다. '
        '즉 이 지표들은 <b>서로를 대신하지 못합니다.</b></p>'
        '<p>그래서 <b>하나를 골라 “상위 노출”이라고 부르지 않습니다.</b> '
        '세 부류를 따로 내고, 각각 <b>무엇을 잰 것인지·어디까지 믿을 수 있는지</b>를 '
        '이름표에 붙였습니다.</p></div>')

    곱 = ('<div class="box key"><span class="lbl">셋은 대체재가 아니라 곱셈입니다</span>'
          '<p style="font-family:var(--m);font-size:12.5px;line-height:1.9">'
          '답변이 상담을 만든다 = (<b>질문이 노출된다</b>) × (<b>내 답변이 그 글에서 보인다</b>)<br>'
          '<span class="muted">　　　　　　　　　　　　　②가 재는 것　　　　　　③이 재는 것</span></p>'
          '<p>한쪽이 0이면 결과가 0입니다. 그래서 <b>겹쳐 보는 것</b>이 맞고, '
          '하나로 줄이면 정보가 사라집니다.</p></div>')

    # 🔴 ① 통합검색 1위는 화면에서 뺐다 (2026-08-26, 사무소 결정).
    #
    #    자동 수집이 불가한 부류라 20개가 계속 "아직 안 모았습니다"로 남아 있었고,
    #    사람이 월 1회 3분을 들여야 채워지는데 그 손이 나지 않았다.
    #    **비어 있는 칸을 계속 보여주느니 빼는 편이 낫다**는 판단이다.
    #
    #    ⚠️ 수집 경로(`chiyu/kin3.py` 의 `load_total`·`merge_total`·`total_rows`)와
    #       `output/지식iN_수집.html` 은 **그대로 둔다.** 나중에 사람이 모으기
    #       시작하면 이 함수에 `part1` 을 다시 넣는 것만으로 살아난다.
    #       ②와 ①이 20%만 겹친다는 측정 결과도 아래 '왜 하나로 안 합치는가'에
    #       그대로 남겨 뒀다 — 그것이 셋으로 나눈 근거이기 때문이다.

    # ── ② 지식iN 검색 1위 ──
    kin = data.get("지식iN", [])
    줄2 = [
        f'<tr><td><b>{E(r["검색어"])}</b> {갈래(r["검색어"])}</td>'
        + (f'<td><a href="{E(r["링크"])}" target="_blank" rel="noopener">'
           f'{E(r["제목"][:52])}</a>{kin3_draft(r["제목"])}</td>'
           if not r.get("비었음") else '<td class="muted">결과 없음</td>')
        + "</tr>"
        for r in kin]
    본문2, 더2 = more_rows(줄2, 12, "검색어")
    part2 = (kin3_head("", kin3.KIN, "a")
             + '<div class="tw"><table><thead><tr><th style="width:190px">검색어</th>'
               '<th>지식iN 안에서 검색했을 때 1위</th>'
               f'</tr></thead><tbody>{본문2}</tbody></table></div>{더2}')

    # ── ③ 답변 적은 글 ──
    few = sorted(data.get("답변적은글", []), key=lambda r: r.get("답변수", 99))
    줄3 = [
        f'<tr><td><a href="{E(r["링크"])}" target="_blank" rel="noopener">'
        f'<b>{E(r["제목"][:56])}</b></a>{kin3_draft(r["제목"])}</td>'
        f'<td>{E(r["검색어"])} {갈래(r["검색어"])}</td>'
        f'<td class="n">{r["답변수"]}개+</td></tr>'
        for r in few]
    본문3, 더3 = more_rows(줄3, 12, "질문")
    part3 = (kin3_head("", kin3.FEW, "b")
             + '<div class="tw"><table><thead><tr><th>질문</th>'
               '<th style="width:170px">어느 검색어에서</th>'
               '<th class="n">답변</th>'
               f'</tr></thead><tbody>{본문3}</tbody></table></div>{더3}'
               '<p class="muted">답변 수는 조회한 50건 안에서 센 값이라 <b>하한</b>입니다. '
               '그래서 <b>+</b>를 붙였습니다.</p>')

    # ── 겹침 ──
    over = data.get("겹침", [])
    if over:
        # 🔴 **여기에만 답변 초안이 빠져 있었다** (2026-08-30, 사무소 지적).
        #    ②「지식iN 검색 1위」와 ③「답변 적은 글」은 `kin3_draft()` 를 부르는데
        #    ④ 겹침만 빠뜨렸다. 하필 화면이 **「여기부터 답하세요」** 라고 적어 둔
        #    1순위 자리다 — 시키는 곳에 도구가 없었던 셈이다.
        #
        #    같은 조각을 여러 표에 붙일 때는 **표마다 붙였는지 세어 볼 것.**
        #    광고탭에서 체크칸이 5번 표에만 있던 것(`adpick` 머리말)과 같은 모양이다.
        줄4 = [
            f'<tr><td><a href="{E(r["링크"])}" target="_blank" rel="noopener">'
            f'<b>{E(str(r["제목"])[:56])}</b></a>{kin3_draft(str(r["제목"]))}</td>'
            f'<td>{E(str(r.get("검색어","")))}</td>'
            + "<td>" + " ".join(
                f'<span class="chip {"s" if t==kin3.TOTAL else "a" if t==kin3.KIN else "b"}" '
                f'style="font-size:9.5px">{E(t)}</span>' for t in r["표시"]) + "</td>"
            f'<td class="n">{r["답변수"] if r.get("답변수") is not None else "—"}</td></tr>'
            for r in over]
        본문4, 더4 = more_rows(줄4, 12, "글")
        part4 = (
            '<p class="muted" style="margin:0 0 8px;font-size:12px">'
            '<b>노출</b>과 <b>내 답변이 보일 가능성</b>이 동시에 성립하는 자리입니다.</p>'
            '<div class="tw"><table><thead><tr><th>질문</th><th style="width:150px">검색어</th>'
            '<th style="width:230px">어느 목록에 올랐나</th><th class="n">답변</th>'
            f'</tr></thead><tbody>{본문4}</tbody></table></div>{더4}'
            + (f'<p class="muted">세 목록에 <b>모두</b> 오른 글은 '
               f'<b>{summ.get("셋다", 0)}건</b>입니다.'
               + ('　①을 아직 안 모아서 <b>②∩③만 계산된 값</b>입니다.'
                  if summ.get("통합검색_모음", 0) == 0 else "")
               + "</p>"))
    else:
        part4 = ('<div class="box"><span class="lbl">겹치는 글</span>'
                 '<p><b>없습니다.</b> 억지로 채우지 않았습니다 — '
                 '세 부류가 서로 다른 것을 재고 있다는 증거이기도 합니다.</p>'
                 '<p class="muted">데이터가 모이면 각 질문 아래에 '
                 '<b>답변 초안</b>이 함께 표시됩니다.</p></div>')

    stamp = (f'<p class="muted" style="font-size:11.5px">수집 {E(data.get("수집일",""))} · '
             f'검색어 {summ.get("검색어",0)}개 '
             f'(규모 {sum(1 for p in picked.values() if p.get("갈래")=="규모")} · '
             f'최우선 {sum(1 for p in picked.values() if p.get("갈래")=="최우선")}) · '
             f'② {summ.get("지식iN_모음",0)}건 · ③ {summ.get("답변적은글",0)}건</p>')

    # 🔴 세 조각을 **각각 섹션으로** 낸다 (2026-08-26).
    #    전에는 하나의 <section> 안에 다 넣었다. 그러면 왼쪽 기능 목록이
    #    만들어지지 않아(섹션이 1개니까) 130행을 스크롤로 훑어야 했다.
    #    분류 안에서 기능을 고르는 구조를 지식iN 에도 똑같이 준다.
    미수집띠 = (('<div class="box warn"><span class="lbl">아직 수집하지 않았습니다</span>'
               '<p><code>python collect_kin3.py</code>를 실행하면 목록이 채워집니다.</p>'
               f'<p class="muted">{E(kin3.DEVICE_NOTE)}</p></div>') if 미수집 else "")
    머리 = (미수집띠 + '<p class="muted">지식iN 답변은 <b>광고비가 0원</b>입니다. '
            '클릭당 만원이 넘는 검색어에도 답을 달 수 있습니다. 문제는 '
            '<b>“어느 질문에 달아야 보이는가”</b>인데, 그 답이 하나가 아니어서 '
            '<b>두 갈래로 나눠 내고, 겹치는 것을 1순위로</b> 둡니다.</p>')
    def sec(순위, 제목, 속):
        return (f'<section data-g="kin" data-rank="{순위}">\n'
                f'  <h2>{제목}</h2>\n'
                f'{속}\n</section>\n')

    # 🔴 「왜 나눠서 보나」 섹션은 없앴다 (2026-08-26, 사무소 결정).
    #    설명만 있고 할 일이 없는 화면이라 매번 건너뛰게 된다.
    #    다만 **일치율 20% 근거(why)는 버리지 않는다** — 그게 셋으로 나눈 이유이고,
    #    없으면 «지식iN 검색 1위»가 «통합검색 1위»로 오해된다. ② 안으로 접어 넣는다.
    근거 = ('<details style="margin:0 0 10px"><summary style="cursor:pointer;font-size:12px">'
            '왜 한 목록으로 안 합치나 — 근거 보기</summary>' + why + 곱 + '</details>')
    # 🔴 「겹치는 글」이 1순위다 (2026-08-26).
    #    화면에 «여기부터 답하세요» 라고 써 놓고 **맨 아래 두고 있었다.**
    #    `chiyu/kin3.py` 도 "세 목록에 동시에 오르는 글이 있으면 그것이 1순위"
    #    라고 적어 두었다. 글과 배치가 서로 다른 말을 하고 있었다.
    #
    #    그다음은 ②(노출 근거가 있는 것) → ③(노출과 무관, 내 답이 보일 가능성).
    return (
        sec(10, "겹치는 글 — 여기부터 답하세요", part4 + stamp)
        + sec(20, kin3.KIN, 머리 + 근거 + part2)
        + sec(30, kin3.FEW, part3)
    )


# ── 더보기 ───────────────────────────────────────────────────────────
#
# 🔴 왜 (2026-08-26, 사무소 요청).
#    표마다 상위 10~14개만 보여주고 있었다. 그런데 실제 후보는 훨씬 많다 —
#    5번은 **91개 중 14개**, 15번은 **398개 중 12개**만 화면에 있었다.
#    나머지는 계산해 놓고 버리고 있었던 셈이다.
#
#    "상위 N개만"은 원래 **고르기 쉽게** 하려던 것이지 감추려던 것이 아니다.
#    그래서 처음 화면은 그대로 두고, **누르면 나머지가 펼쳐지게** 한다.
#
# ⚠️ 전부 다 그리는 것이 맞나. 15번은 398행이다.
#    실측 결과 전체를 그려도 HTML 이 267KB → 400KB 대라 브라우저가 감당한다.
#    다만 **상한은 둔다** — 데이터가 몇 배로 늘어도 화면이 죽지 않게.
MORE_CAP = 400


def more_rows(rows: list, show: int, what: str = "검색어") -> tuple[str, str]:
    """행 목록 → (tbody 안에 넣을 HTML, 표 아래 버튼 HTML).

    Args:
        rows: 행 HTML 문자열 목록. 이미 정렬돼 있어야 한다.
        show: 처음에 보일 개수.
        what: 버튼 문구에 쓸 말 ("검색어 77개 더 보기").
    """
    rows = list(rows)
    head, tail = rows[:show], rows[show:MORE_CAP]
    잘림 = len(rows) - show - len(tail)
    if not tail:
        return "".join(head), ""
    body = "".join(head) + "".join(
        r.replace("<tr>", '<tr class="xtra" hidden>', 1) for r in tail)
    잘림문 = (f' <span class="muted">(전체 {len(rows):,}개 중 {MORE_CAP:,}개까지만 '
              f'표에 담았습니다)</span>' if 잘림 > 0 else "")
    btn = (f'<p class="morep"><button type="button" class="btn morebtn" '
           f'data-n="{len(tail)}" data-what="{E(what)}">'
           f'{what} <b>{len(tail):,}개</b> 더 보기 ▾</button>{잘림문}</p>')
    return body, btn



# ── 파워링크 광고 소재 ────────────────────────────────────────────────
#
# 🔴 왜 여기까지 하나 (2026-08-26, 사무소 요청).
#    검색어를 골라 등록해도 사무소는 **"그래서 뭐라고 쓰지?"** 에서 다시 막힌다.
#    마케팅 지식이 없는 것은 검색어 고르기만이 아니라 문구 쓰기도 마찬가지다.
#    제목 15자·설명 45자 안에서 법에 안 걸리는 말을 찾는 것은 처음 하는 사람에게
#    쉬운 일이 아니다. 규격·금지어 검사는 `chiyu/adcopy.py` 가 한다.
# ══ 기기별 진입가 (#19) ═══════════════════════════════════════
#
# 🔴 **지금까지 이 도구가 낸 「진입가」는 전부 모바일 기준이었다.**
#    `api.exposure_minimum_bid()` 의 기본값이 MOBILE 이고 아무도 바꾸지 않았다.
#    2026-08-27 에 104개를 두 기기로 각각 재보니 **63개가 30% 이상 갈렸고**,
#    20개는 한쪽이 시스템 최저가(70원)였다 — 그 기기 경매가 비었다는 뜻이다.
#
#    배지는 **검색어가 나오는 모든 표**에 붙어야 한다. 광고 관리 탭에만 두면
#    정작 «이 검색어를 켤까» 판단하는 자리에서는 안 보인다. 그런데 그 표가
#    여섯 군데다. 다행히 여섯 곳 **전부** 키워드 바로 뒤에 `adcopy_html(r)` 을
#    부른다. 그래서 배지를 이 함수 앞에 붙이면 한 번의 수정으로 전부 걸린다.
DEV_BIDS: dict = {}
DEV_SHARES: dict = {}


# ══ 기기별 추천 순위 ═══════════════════════════════════════════
#
# 여기 있던 `DEV_RANK`·`rank_attrs` 는 **없앴다** (2026-08-27).
# 한 벌만 찍고 JS 가 그 기기 순위로 다시 세우는 방식이었는데, 재보니
# 기기별로 달라지는 것이 «순서» 만이 아니었다 — **표에 드는 검색어 자체가**
# 최대 100% 갈렸다(진입갭 모바일 3 / PC 25, 클릭률 상위 모바일 10 / PC 0).
# 순서만 갈라 놓으면 «PC 기준» 이라는 제목 아래 모바일 판단이 보인다.
#
# 이제 **표를 면마다 찍는다**(`ads_face`). 계산은 `chiyu/devview.py` 한 곳이고,
# JS 는 «어느 면을 보여줄지» 만 정한다 — 집계를 JS 에 두지 않는다는 규칙(#044)이
# 오히려 더 잘 지켜졌다.


def _unknown(row) -> bool:
    """이 줄이 «기기별을 몰라 뭉친 값으로 판단한 것» 인가 (`devview`)."""
    try:
        return str(row.get(devview.MARK) or "") == devview.UNKNOWN
    except AttributeError:
        return False


def _mark(html: str, row) -> str:
    """뭉친 값으로 판단한 줄에는 **그렇다고 적는다.**

    적지 않으면 «PC 기준» 이라는 제목 아래 뭉친 숫자가 PC 숫자인 척한다.
    """
    return html if not _unknown(row) else f'{html}<br><span class="dvs">기기별 미상</span>'


# ══ 표의 칸 — 지금 보는 면의 숫자 «하나만» 낸다 ═══════════════════
#
# 🔴 **두 기기를 나란히 내던 것을 그만뒀다** (2026-08-27, 사무소 지적).
#    탭을 모바일·PC 로 갈라 놓고도 칸 안에는 「모 3,570 / PC 1,740」 이
#    함께 있었다. 사무소의 말이 정확했다 — *"모바일 탭에서는 모바일 기준의
#    추천과 정보를 줘야 의미가 있다."* 면을 나눈 뒤에도 둘을 같이 보여주면
#    읽는 사람이 매번 «지금 보는 건 어느 쪽이지» 를 스스로 골라야 한다.
#
# 그럴 필요가 없어진 이유가 있다. `devsplit.apply()` 가 그 면의 표를 만들 때
# **`총검색량`·`최소노출입찰가`·`예상CPC` 를 그 기기 값으로 갈아끼웠고**,
# `adscore.build(device=)` 가 `클릭률` 도 그 기기 열만 보게 했다. 즉 **줄이
# 이미 그 기기의 숫자를 들고 있다.** 칸은 그것을 그대로 내면 된다.
#
# 다른 기기가 궁금할 때는 **탭을 바꾸면 된다** — 그러라고 면을 나눴다.
def ctr_cell(row, digits: int = 1, bold: bool = False) -> str:
    """클릭률 — 이 면의 값. `~` 는 네이버가 안 줘서 평균으로 가정한 것."""
    v = f'{row["클릭률"]:.{digits}f}%' + ("~" if row.get("클릭률추정") == "추정" else "")
    return _mark(f"<b>{v}</b>" if bold else v, row)


def vol_cell(row) -> str:
    """월 검색 — 이 면의 값."""
    return _mark(fmt(row["총검색량"]), row)


def dev_cell(row, bold: bool = False) -> str:
    """최저 진입가 — 이 면의 값."""
    v = fmt(row["진입가"]) + "원"
    return _mark(f"<b>{v}</b>" if bold else v, row)


def _text(v) -> str:
    if v is None:
        return ""
    sv = str(v)
    return "" if sv.lower() == "nan" else sv


def dev_badge(row, device: str | None = None) -> str:
    """**다른 면이 뚜렷하게 나을 때만** 그쪽을 가리킨다.

    🔴 예전에는 「PC가 2.1배 쌈」처럼 두 기기를 한 줄에 적었다. 면이 갈린
       지금 그건 «여기 있으면서 저기 얘기» 다. 대신 **지금 보는 면이 불리할
       때만** «저쪽 면이 낫습니다» 라고 가리킨다 — 그러면 탭을 바꾸면 된다.
       지금 면이 이미 유리하면 아무 말도 하지 않는다. 소음이다.
    """
    try:
        kw = str(row["키워드"])
    except (KeyError, TypeError, IndexError):
        return ""
    s = adops.device_split(DEV_BIDS, kw, DEV_SHARES.get(kw))
    if not s or s["등급"] in ("무관", "무시") or not s["짧게"]:
        return ""
    if device:
        if s["싼쪽"] == device:
            return ""                     # 지금 면이 이미 싼 쪽이다 — 말할 것이 없다
        txt = s["가리킴"]                # 문구는 adops 한 곳에서만 만든다 (#050)
        cls = "dv op" if s["등급"] == "기회" else "dv"
        tip = (f'모바일 진입가 {s["모바일진입가"]:,}원 · '
               f'PC 진입가 {s["PC진입가"]:,}원')
        return f'<span class="{cls}" title="{E(tip)}">{E(txt)}</span>'
    cls = "dv op" if s["등급"] == "기회" else "dv"
    txt = s["짧게"]
    def _v(x, 이름):
        return f' · {이름} 검색 월 {int(x):,}회' if x is not None else ""
    tip = (f'모바일 진입가 {s["모바일진입가"]:,}원 · PC 진입가 {s["PC진입가"]:,}원'
           + _v(s["모바일검색량"], "모바일") + _v(s["PC검색량"], "PC"))
    return f'<span class="{cls}" title="{E(tip)}">{E(txt)}</span>'


# ══ 광고 관리 카드 (#1~19) ════════════════════════════════════
#
# 「광고」 탭은 **아직 안 켠 검색어를 고르는 곳**이고 「성과」 탭은 **켠 뒤에
# 숫자를 보는 곳**인데, 그 사이 «그래서 오늘 무엇을 바꿀까»가 비어 있었다.
#
# 🔴 **작동하지 않는 카드를 숨기지 않는다.** 재료가 없으면 «대기»로 띄우고
#    무엇이 있어야 켜지는지 적는다. 숨기면 다음 사람이 «그 기능은 없구나» 로
#    읽고 다시 만든다. 빈 화면보다 «무엇이 없어서 못 한다» 가 낫다.
STATE_CLS = {adops.OK: "ok", adops.WAIT: "wait", adops.UNVERIFIED: "unv"}


def card_html(c: dict) -> str:
    st = c["state"]
    body = ""
    if c["rows"]:
        n = len(c["cols"])
        # 가운데 열은 숫자라 오른쪽 정렬. 첫 열(검색어)과 끝 열(판정)은 글이다.
        def cls(i: int) -> str:
            return ' class="n"' if 0 < i < n - 1 else ""
        head = "".join("<th" + cls(i) + ">" + E(h) + "</th>"
                       for i, h in enumerate(c["cols"]))
        rows, more = more_rows([
            "<tr>" + "".join("<td" + cls(i) + ">" + E(v) + "</td>"
                             for i, v in enumerate(r)) + "</tr>"
            for r in c["rows"]], 12, "줄")
        body += (f'<div class="tw"><table><thead><tr>{head}</tr></thead>'
                 f'<tbody>{rows}</tbody></table></div>{more}')
    if c["need"]:
        body += (f'<div class="box {"warn" if st == adops.UNVERIFIED else "plain"}">'
                 f'<span class="lbl">{"왜 비워 뒀나" if st == adops.UNVERIFIED else "무엇이 있어야 켜지나"}'
                 f'</span><p style="margin-bottom:0">{c["need"]}</p></div>')
    if c["note"]:
        body += f'<p class="muted">{c["note"]}</p>'
    # 🔴 번호는 **화면에 내지 않는다.** 사무소가 7장을 빼고 2장을 성과 탭으로
    #    옮겨서 1·2·3·4·8·10… 처럼 구멍이 난다. 다시 매기면 기록과 테스트가
    #    가리키는 번호가 어긋나므로, 코드 안에서는 원래 번호를 그대로 두고
    #    화면에서만 뺐다 (섹션 번호를 뺐던 것과 같은 이유).
    return (f'<div class="opc {STATE_CLS.get(st, "")}">'
            f'<div class="opc-h"><h3>{E(c["title"])}</h3>'
            f'<span class="opc-s">{E(st)}</span></div>'
            f'<p class="opc-l">{c["lead"]}</p>{body}</div>')


def adcopy_html(row, device: str | None = None) -> str:
    """검색어 한 줄의 광고 문구 초안. 접힌 채로 나온다.

    ⚠️ 이 조각이 검색어 **532개**에 붙는다. 인라인 스타일·중복 속성이
       하나 늘 때마다 500배로 늘어난다. 스타일은 전부 CSS 클래스로 뺐고,
       문구는 `data-copy` 로 복제하지 않고 화면 글을 그대로 읽는다.
    """
    배지 = dev_badge(row, device)
    c = adcopy.build(row)
    if not c["제목"] and not c["설명"]:
        return 배지

    def 줄(x, cap, kind="설명"):
        경고 = (f'<br><span class="acw">⚠️ {E(" / ".join(x["지적"]))}</span>'
                if x["지적"] else "")
        넘침 = ' class="tl-k acw"' if x["글자"] > cap else ' class="tl-k"'
        고름 = ('' if x["지적"] else
                f'<input type="checkbox" class="cpk" data-kind="{kind}" '
                f'aria-label="이 문구를 소재로 등록">')
        return (f'<div class="tl">{고름}<span{넘침}>{x["글자"]}자</span>'
                f'<span class="tl-v">{E(x["문구"])}{경고}</span>'
                f'<button class="mini" data-cp aria-label="복사">복사</button></div>')

    return (
        배지 +
        f'<details class="acd"><summary>광고 문구 초안 '
        f'({len(c["제목"])}+{len(c["설명"])})</summary>'
        f'<p class="acl">제목 · {adcopy.MIN_TITLE}~{adcopy.MAX_TITLE}자 '
        f'<span class="muted">(체크하면 아래에서 소재로 등록됩니다)</span></p>'
        + "".join(줄(x, adcopy.MAX_TITLE, "제목") for x in c["제목"])
        + f'<p class="acl">설명 · {adcopy.MAX_DESC}자 이내</p>'
        + "".join(줄(x, adcopy.MAX_DESC, "설명") for x in c["설명"])
        + "".join(f'<p class="aco">⚠️ {E(w)}</p>' for w in c["경고"])
        + '</details>')



class Face:
    """한 기기 면이 화면에 넘길 것 전부. `ads_face()` 가 이것만 읽는다."""

    def __init__(self, view, pick, limit_copy, adcopy_cap):
        self.key = devsplit.KEY[view["기기"]]          # 'mo' / 'pc'
        self.기기 = view["기기"]
        self.pick, self.limit_copy, self.adcopy_cap = pick, limit_copy, adcopy_cap
        self.gap_tbl, self.ctr_tbl = view["gap"], view["ctr"]
        self.thin_tbl, self.weak = view["thin"], view["weak"]
        self.bundle = view["bundle"]
        self.works_n = len(self.bundle["works"])
        self.token_n = len(self.bundle["token"])

        def 줄(tbl, cells, top=10):
            return more_rows([f'<tr{unknown_attr(r)}>{pick.cell(r["키워드"])}{cells(r)}</tr>'
                              for _, r in tbl.iterrows()], top, "검색어")

        self.ad_rows, self.ad_more = 줄(view["adtbl"], lambda r:
            f'<td><b>{E(str(r["키워드"]))}</b><br><span class="muted">{why_ad(r)}</span>'
            f'{adcopy_html(r, self.기기)}</td>'
            f'<td class="n">{vol_cell(r)}</td><td class="n">{ctr_cell(r)}</td>'
            f'<td class="n">{dev_cell(r, True)}</td>'
            f'<td class="n">{r["기대유입"]:.0f}명</td>', 14)
        self.gap_rows, self.gap_more = 줄(self.gap_tbl, lambda r:
            f'<td><b>{E(str(r["키워드"]))}</b>{adcopy_html(r, self.기기)}</td>'
            f'<td class="n">{vol_cell(r)}</td><td class="n">{dev_cell(r, True)}</td>'
            f'<td class="n">{fmt(r["예상CPC"])}원</td>'
            f'<td class="n"><b>{r["진입갭"]:.0f}배</b></td>')
        self.ctr_rows, self.ctr_more = 줄(self.ctr_tbl, lambda r:
            f'<td><b>{E(str(r["키워드"]))}</b>{adcopy_html(r, self.기기)}</td>'
            f'<td class="n">{vol_cell(r)}</td><td class="n">{ctr_cell(r, 1, True)}</td>'
            f'<td class="n">{dev_cell(r)}</td>')
        self.thin_rows, self.thin_more = 줄(self.thin_tbl, lambda r:
            f'<td><b>{E(str(r["키워드"]))}</b>{adcopy_html(r, self.기기)}</td>'
            f'<td class="n">{vol_cell(r)}</td>'
            f'<td class="n">{int(r["노출광고수"])}개</td>'
            f'<td class="n">{dev_cell(r)}</td>')
        self.weak_rows, self.weak_more = 줄(self.weak, lambda r:
            f'<td><b>{E(str(r["키워드"]))}</b>{adcopy_html(r, self.기기)}</td>'
            f'<td class="n">{vol_cell(r)}</td><td class="n">{ctr_cell(r, 2, True)}</td>'
            f'<td class="n">{dev_cell(r)}</td>'
            f'<td class="n">{fmt(r["예상CPC"])}원</td>')
        # ── 1페이지 요금표 (2026-08-30, 사무소 요청) ──────────────────
        # 🔴 «얼마를 내면 어디에 뜨나». 네이버가 400 오류로 알려준 1페이지
        #    크기(모바일 5 · PC 10)의 **마지막 자리 값**이 「막차가」다.
        #    판정은 `chiyu/pagebid.py` 가 하고 여기서는 그리기만 한다.
        self.page = view.get("요금표") or []
        self.page_sum = pagebid.summary(self.page)
        self.끝순위 = pagebid.PAGE_LAST[self.기기]
        self.page_limits = "<br>".join("· " + x for x in pagebid.limits())
        _아는것 = self.page_sum["전체"] - self.page_sum["막차모름"]
        self.page_note = (
            f'{self.page_sum["전체"]}개 중 <b>막차가를 실제로 아는 것은 '
            f'{_아는것}개</b>입니다. 나머지 {self.page_sum["막차모름"]}개는 네이버가 '
            f'70원(=시스템 최저가)만 돌려줘 <b>모릅니다</b> — 「싸다」가 아닙니다.'
            + (f' 이미 켜 놓고 1페이지 밖으로 밀린 것이 '
               f'<b>{self.page_sum["밀림"]}개</b> 있습니다.'
               if self.page_sum["밀림"] else
               ' 지금은 <b>현재 순위를 알 수 없어</b> 「밀림」 판정이 없습니다 — '
               '광고를 켜고 성과가 쌓이면 «지금 N위 → 얼마 올리면 1페이지» 가 나옵니다.'))
        _상태칩 = {"밀림": ("b", "1페이지 밖"), "미노출": ("c", "아직 안 켬"),
                   "1페이지": ("a", "1페이지 안")}

        def _돈(v, 모름=False):
            if 모름:
                return '<span class="dvs">모름</span>'
            return fmt(v) + "원" if v is not None else "—"

        self.page_rows, self.page_more = more_rows([
            f'<tr>{pick.cell(r["키워드"], basis="막차가")}'
            f'<td><b>{E(r["키워드"])}</b> '
            f'<span class="chip {_상태칩[r["상태"]][0]}" style="font-size:9.5px">'
            f'{_상태칩[r["상태"]][1]}</span></td>'
            f'<td class="n">{fmt(r["총검색량"])}</td>'
            f'<td class="n">{_돈(r["진입가"], r["진입모름"])}</td>'
            f'<td class="n">{_돈(r.get("하루진입가"))}</td>'
            f'<td class="n"><b>{_돈(r["목표"], r["막차모름"])}</b></td>'
            f'<td class="n">{_돈(r["1위가"])}</td>'
            f'<td class="muted" style="font-size:11.5px">{E(r["말"])}'
            + (f'<br>지금 {fmt(r["현재입찰가"])}원 → <b>{fmt(r["차액"]):}원 올리면</b>'
               if r["차액"] and r["차액"] > 0 else "")
            + '</td></tr>'
            for r in self.page], 12, "검색어")

        self.bundle_rows, self.bundle_more = 줄(self.bundle["works"], lambda r:
            f'<td>{E(str(r["키워드"]))}{adcopy_html(r, self.기기)}</td>'
            f'<td class="n">{fmt(r["총검색량"])}</td>'
            f'<td class="n">{dev_cell(r)}</td>')

        # 🔴 **0개일 때 빈 표만 나오면 «고장» 으로 읽힌다** (2026-08-27).
        #    PC 면의 「실제로 눌리는 검색어」는 실제로 0개다 — PC 클릭률이
        #    모바일의 1/8 이라 평균을 넘는 것이 없다. 그건 **옳은 답**이지
        #    오류가 아니므로, 왜 비었는지를 그 자리에 적는다.
        self.gap_empty = empty_note(self.gap_tbl,
            "이 면에는 <b>1위 가격이 진입가보다 크게 비싼</b> 검색어가 없습니다.")
        self.ctr_empty = empty_note(self.ctr_tbl,
            f"<b>{self.기기} 경매에는 평균(1.2%)을 넘는 검색어가 없습니다.</b> "
            "고장이 아닙니다 — PC 클릭률은 모바일의 <b>1/8</b>(0.15% vs 0.96%)이라 "
            "PC 면에서는 이 표가 비는 것이 정상입니다. 다른 면에서는 나옵니다.")
        self.thin_empty = empty_note(self.thin_tbl,
            "이 면에는 <b>붙은 광고가 1~3개</b>인 검색어가 없습니다.")
        self.weak_empty = empty_note(self.weak,
            "이 면에는 클릭률 하한에 걸린 검색어가 없습니다.")
        self.bundle_empty = empty_note(self.bundle["works"],
            "이 면에는 <b>싸면서 실제로 사람이 들어오는</b> 검색어가 없습니다.")
        self.page_empty = empty_note(
            self.page,
            "이 면에는 순위별 입찰가를 받은 검색어가 없습니다 — "
            "「데이터 갱신 → 기기별 진입가」를 한 번 돌리시면 채워집니다.")


def empty_note(tbl, why: str) -> str:
    """표가 비었을 때 그 자리에 «왜 비었나» 를 적는다. 안 적으면 고장으로 읽힌다.

    ⚠️ DataFrame 도 list 도 받는다 — `.empty` 만 보면 list 에서 터진다
       (2026-08-30에 실제로 터졌다).
    """
    if tbl is None:
        return ('<div class="box warn"><span class="lbl">이 표는 비어 있습니다</span>'
                f'<p>{why}</p></div>')
    비었나 = tbl.empty if hasattr(tbl, "empty") else not len(tbl)
    if not 비었나:
        return ""
    return ('<div class="box warn"><span class="lbl">이 표는 비어 있습니다</span>'
            f'<p>{why}</p></div>')


def unknown_attr(row) -> str:
    """🔴 «이 줄은 그 기기로 판단한 것이 아니다» 를 줄에 새긴다.

    네이버가 기기별 검색량을 안 갈라 준 검색어는 **뭉친 값**으로 판단해
    뒤에 붙인다(`devview`). 숨기면 어느 면에도 안 나오고, 아무 표시 없이
    섞으면 «PC 기준» 이라고 말하면서 뭉친 값을 보여주게 된다.
    """
    return ' data-unk="1"' if str(row.get(devview.MARK) or "") == devview.UNKNOWN else ""


def ads_face(V) -> str:
    """광고 탭의 표 다섯 묶음을 **한 기기 면**만큼 찍는다.

    같은 틀을 모바일·PC 로 두 번 부른다. 틀이 하나라 두 면이 어긋날 수
    없다 — 예전처럼 화면에 직접 적어 두면 한쪽만 고치게 된다.
    """
    return f"""<section data-g="ads" data-dev="{V.key}" data-rank="10">
  <h2>광고로 사면 되는 곳 — 블로그와 역할이 다릅니다</h2>
  <div class="box key">
    <span class="lbl">먼저 알아두실 것</span>
    <p>2번의 글감은 <b>광고비가 비싼 곳</b>입니다(클릭당 평균 4,690원). 그래서 <b>글로</b> 공략합니다.<br>
    반대로 <b>광고비가 싼데 검색은 실제로 있는</b> 곳이 따로 있습니다. 여기는 <b>광고로</b> 사는 게 맞습니다.</p>
    <p><b>글은 몇 달 걸려 쌓이지만, 광고는 오늘 켜면 오늘 노출됩니다.</b> 둘은 경쟁이 아니라 역할이 다릅니다.</p>
  </div>
  <div class="box key">
    <span class="lbl">이 표를 어떻게 골랐나</span>
    <p><b>①</b> 네이버가 알려주는 <b>실제 클릭률</b>이 평균(1.2%) 이상인 것만 남겼습니다 — 단 <b>월 검색 200회 이상</b>에서만 클릭률을 믿습니다(적으면 부풀려집니다) —
    “검색은 많은데 아무도 광고를 안 누르는” 검색어를 걸러내기 위해서입니다.<br>
    <b>②</b> 값은 <b>1등 자리 가격이 아니라 「진입가」</b>입니다.
    일부는 <b>70원</b>부터 시작합니다.</p>
    <p class="muted">🔴 <b>「진입가」는 «최저 금액»이 아닙니다</b> — 한 달 기준 안전값입니다. 실측 40개에서 <b>전부</b> 하루 기준보다 컸고(모바일 1.41배 · PC 2.64배), 모바일에서는 대체로 <b>1~2위에 해당하는 금액</b>입니다.
    더 싼 기준이 궁금하시면 <b>「1페이지 요금표」</b>를 보세요 — 하루 기준과
    1페이지 막차가를 나란히 냈습니다.</p>
  </div>
  <p class="muted"><b>원하시는 검색어에 체크</b>하시면 아래에 광고관리자에 붙여넣을 목록이 만들어집니다.</p>
  <div class="box"><span class="lbl">체크칸은 이 표에만 있는 게 아닙니다</span>
    <p>광고탭의 <b>다른 표들에도</b>(진입갭 · 클릭률 · 광고 적은 자리 ·
    근거 약함 · 검색량이 가려진 자리) 같은 <b>✓</b> 칸이 있습니다.
    <b>어느 표에서 체크하셔도 이 목록에 함께 담깁니다.</b>
    같은 검색어는 <b>한 곳에서 누르면 다른 표에서도 같이 켜집니다.</b></p>
    <p class="muted">체크칸 자리에 <b>·</b> 만 있는 줄은 <b>진입가를 몰라 등록할 수 없는</b>
    검색어입니다. 얼마가 나갈지 모르는 것은 켜지 않습니다.</p></div>
  <div class="tw"><table>
    <thead><tr><th style="width:34px"><input type="checkbox" class="allck" aria-label="전체 선택"></th>
      <th>검색어 · 추천 이유</th><th class="n">월 검색<br><span class="dvh">{V.기기} 기준</span></th><th class="n">클릭률<br><span class="dvh">{V.기기} 기준</span></th>
      <th class="n">최저 진입가<br><span class="dvh">{V.기기} 기준</span></th><th class="n">1만원당</th></tr></thead>
    <tbody>{V.ad_rows}</tbody>
  </table></div>
  {V.ad_more}
  <p class="muted">클릭률 뒤 <b>~</b> 표시는 네이버가 값을 주지 않아 <b>평균으로 가정</b>한 것입니다.</p>
  <div class="box warn"><span class="lbl">「광고 문구 초안」을 쓰시기 전에</span>
    <p>검색어마다 <b>파워링크 제목·설명 초안</b>을 함께 냈습니다. 검색어 칸의
    <b>「광고 문구 초안」</b>을 누르면 펼쳐집니다. 글자 수는 자동으로 맞췄습니다
    (제목 {adcopy.MAX_TITLE}자 · 설명 {adcopy.MAX_DESC}자).</p>
    <p>{V.limit_copy}</p>
  </div>


  <div class="box warn">
    <span class="lbl">처음 하실 때 이 순서로</span>
    <p><b>① 2~3개만 먼저 켜 보세요.</b> 한 달에 5만 원 이내로 시작하시길 권합니다.<br>
    <b>② 하루 예산 상한을 꼭 거세요.</b> 광고관리자에서 캠페인 단위로 설정합니다.<br>
    <b>③ 한 달 뒤 상담기록지를 보세요.</b> 파워링크로 들어온 상담이 있으면 늘리고, 없으면 끄시면 됩니다.</p>
    <p class="muted">※ 표의 금액은 예상치입니다. 실제 집행가는 그날 경쟁 상황에 따라 달라집니다.</p>
  </div>
  <div class="box warn">
    <span class="lbl">왜 이 키워드들이 싼가</span>
    <p>대형 노무법인은 <b>‘산재 불승인’(클릭당 11,930원)</b>처럼 <b>큰 검색어에만</b> 입찰합니다.
    <b>질병명이 붙은 긴 검색어</b>에는 아무도 입찰하지 않아 값이 쌉니다.
    검색하는 사람은 적지만 <b>이미 다쳐서 구체적으로 알아보는 사람</b>이라 상담 확률은 오히려 높습니다.</p>
  </div>
</section>
<section data-g="ads" data-dev="{V.key}" data-rank="30">
  <h2>싸게 들어갈 수 있는 자리 — 진입갭</h2>
  <p class="muted" style="font-size:11.5px">이 표가 {len(V.gap_tbl)}개인 이유 — <b>1위 가격이 진입가의 몇 배 이상</b>인 것만 넣었습니다. 그 차이가 작으면 “싸게 들어간다”고 할 수 없기 때문입니다.</p>
  <p class="muted">1위에 뜨는 가격과 <b>「진입가」</b>는 다릅니다. 그 차이가 클수록
  적은 돈으로 들어갈 여지가 큽니다.
  <br>🔴 다만 진입가도 <b>«최저 금액»이 아니라 한 달 기준 안전값</b>입니다 —
  「1페이지 요금표」에서 하루 기준·막차가와 견줘 보세요.</p>
  <div class="tw"><table><thead><tr>{V.pick.header()}<th>검색어</th><th class="n">월 검색<br><span class="dvh">{V.기기} 기준</span></th><th class="n">진입가<br><span class="dvh">{V.기기} 기준</span></th><th class="n">1위 가격<br><span class="dvh">{V.기기} 기준</span></th><th class="n">차이</th></tr></thead>
  <tbody>{V.gap_rows}</tbody></table></div>
  {V.gap_more}
  {V.gap_empty}
  <div class="box warn"><span class="lbl">함께 보셔야 할 것</span>
    <p>진입가가 <b>70원</b>인 자리는 “공짜”가 아니라 <b>아무도 사지 않는 자리</b>입니다.
    대부분 월 검색이 20~30회뿐입니다. 싸다는 이유만으로 켜지 마시고 <b>검색량을 함께</b> 보세요.</p></div>

  <h3 style="margin-top:22px">그래도 켜 둘 만한 것 — 진입가 {V.bundle['max_bid']}원 이하</h3>
  <p class="muted">진입가가 싼 것이 {V.bundle['n']}개 있는데, 이 중 <b>실제로 사람이 들어오는 것은
  {V.works_n}개</b>뿐입니다. 나머지 {V.token_n}개는 <b>다 합쳐도 월 {V.bundle['token_reach']}명</b>이라
  성과로 세지 않습니다.</p>
  <div class="tw"><table><thead><tr>{V.pick.header()}<th>검색어</th><th class="n">월 검색<br><span class="dvh">{V.기기} 기준</span></th><th class="n">진입가<br><span class="dvh">{V.기기} 기준</span></th></tr></thead>
  <tbody>{V.bundle_rows}</tbody></table></div>
  {V.bundle_more}
  {V.bundle_empty}
  <p class="muted">이 {V.works_n}개를 전부 켜도 월 <b>{V.bundle['cost']:,}원</b>이고
  <b>{V.bundle['reach']}명</b>이 들어옵니다.</p>
</section>

<section data-g="ads" data-dev="{V.key}" data-rank="20">
  <h2>실제로 눌리는 검색어 — 클릭률</h2>
  <p class="muted" style="font-size:11.5px">이 표가 {len(V.ctr_tbl)}개인 이유 — 네이버가 <b>실제로 잰 클릭률</b>을 준 것만 넣었습니다. 검색량이 적으면 값을 안 주고, 저희가 평균으로 가정한 것은 순위를 매길 수 없습니다.</p>
  <p class="muted">네이버가 주는 <b>실측 클릭률</b>입니다. 전체 평균은 1.2%입니다.</p>
  <div class="tw"><table><thead><tr>{V.pick.header()}<th>검색어</th><th class="n">월 검색<br><span class="dvh">{V.기기} 기준</span></th><th class="n">클릭률<br><span class="dvh">{V.기기} 기준</span></th><th class="n">진입가<br><span class="dvh">{V.기기} 기준</span></th></tr></thead>
  <tbody>{V.ctr_rows}</tbody></table></div>
  {V.ctr_more}
  {V.ctr_empty}
  <div class="box warn"><span class="lbl">솔직히 말씀드리면</span>
    <p>이 표에는 <b>월 검색 200회 이상</b>인 것만 넣었습니다. 검색이 적으면 클릭률이
    “3번 보여주고 1번 눌림 = 33%”처럼 나와서 <b>의미가 없습니다.</b>
    실제로 그렇게 잘못 뽑은 적이 있어서 하한을 걸었습니다.</p></div>
</section>

<section data-g="ads" data-dev="{V.key}" data-rank="40">
  <h2>광고가 적게 붙은 자리</h2>
  <p class="muted" style="font-size:11.5px">이 표가 {len(V.thin_tbl)}개인 이유 — 경쟁 광고가 <b>1~3개</b>인 것만 넣었습니다. 0개는 “경쟁이 없다”가 아니라 <b>네이버가 값을 안 줬다</b>는 뜻이라 뺐습니다.</p>
  <div class="tw"><table><thead><tr>{V.pick.header()}<th>검색어</th><th class="n">월 검색<br><span class="dvh">{V.기기} 기준</span></th><th class="n">붙은 광고</th><th class="n">진입가<br><span class="dvh">{V.기기} 기준</span></th></tr></thead>
  <tbody>{V.thin_rows}</tbody></table></div>
  {V.thin_more}
  {V.thin_empty}
  <p class="muted">광고가 <b>0개</b>인 검색어는 뺐습니다. “경쟁자가 없다”가 아니라
  <b>“네이버가 값을 안 줬다”</b>는 뜻이기 때문입니다.</p>
</section>

<section data-g="ads" data-dev="{V.key}" data-rank="80">
  <h2>남들은 클릭률이 낮았던 자리 — 근거 약함</h2>
  <div class="box warn">
    <span class="lbl">⚠️ 여기 있는 것이 «좋다»는 뜻이 아닙니다</span>
    <p>이 {len(V.weak)}개는 <b>실측 클릭률이 평균(1.2%) 미만</b>이라 위 표들에서
    빠진 것들입니다. 보통은 빼는 것이 맞습니다.</p>
    <p><b>그런데 그 클릭률은 «남들이 이미 광고를 켜본 성적»입니다.</b>
    남이 문구를 못 써서 안 눌렸을 수도, 엉뚱한 검색어에 켜서 그럴 수도 있습니다.
    <b>“이 자리가 나쁘다”의 증거로는 완전하지 않습니다.</b></p>
    <p>실제로 이 필터는 한 번 <b>반대로 작동한 적</b>이 있습니다(2026-08-21).
    검색량을 안 보고 자르는 바람에 <b>오히려 큰 검색어가 잘려나갔습니다.</b>
    그래서 버리지 않고 따로 냅니다.</p>
  </div>
  <div class="box key">
    <span class="lbl">이 표를 눈여겨보셔야 하는 이유</span>
    <p><b>검색량이 가장 큰 것들이 여기 몰려 있습니다.</b>
    맨 위 <b>산재보험</b>은 월 <b>23,200회</b>로 이 프로젝트가 찾아낸 검색어 중
    가장 큽니다. 위 표들의 검색어는 대부분 월 수백 회입니다.</p>
    <p class="muted">클릭률이 낮다는 것은 <b>“광고를 켜도 잘 안 눌린다”</b>는 뜻입니다.
    큰 검색어일수록 훑어보는 사람이 많아 그럴 수 있습니다.
    <b>켜 보시려면 소액으로 짧게</b> 시험하시는 편이 안전합니다.</p>
  </div>
  <div class="tw"><table><thead><tr>{V.pick.header()}<th>검색어</th>
    <th class="n">월 검색<br><span class="dvh">{V.기기} 기준</span></th><th class="n">클릭률<br><span class="dvh">{V.기기} 기준</span></th>
    <th class="n">진입가<br><span class="dvh">{V.기기} 기준</span></th><th class="n">1위 가격<br><span class="dvh">{V.기기} 기준</span></th></tr></thead>
  <tbody>{V.weak_rows}</tbody></table></div>
  {V.weak_more}
  {V.weak_empty}
  <p class="muted">클릭률은 <b>소수점 둘째 자리</b>까지 냈습니다 — 여기서는
  0.4%와 1.1%의 차이가 판단을 가릅니다.</p>
</section>
<section data-g="ads" data-dev="{V.key}" data-rank="60">
  <h2>1페이지 요금표 — 얼마를 내면 어디에 뜨나</h2>
  <div class="box key">
    <span class="lbl">「1페이지」의 크기는 네이버가 알려준 값입니다</span>
    <p>순위별 입찰가를 물을 때 <b>범위를 넘으면 네이버가 «몇 위까지만 된다»고 답합니다.</b>
    그 답이 <b>모바일 5자리 · PC 10자리</b>였습니다 — 저희가 정한 숫자가 아닙니다.
    지금 보시는 <b>{V.기기}</b> 면의 1페이지는 <b>{V.끝순위}자리</b>이고,
    그 <b>맨 끝자리 값</b>을 「막차가」라고 부릅니다.</p>
  </div>
  <div class="box warn">
    <span class="lbl">🔴 「진입가」와 「막차가」는 다른 것을 잰 값입니다</span>
    <p>실측 30개에서 <b>막차가가 진입가보다 싼 경우가 96%</b>였습니다.
    진입가는 «노출이 시작되는» 최소 추정치이고, 막차가는 «평균 {V.끝순위}위» 를 얻는
    추정치입니다. <b>어느 쪽이 맞다고 단정하지 않고 나란히 냅니다.</b></p>
    <p>🔴 <b>그리고 진입가 자체가 «최저 금액»이 아닙니다.</b> 네이버는 이 값을
    <b>기간</b>으로 계산하는데(<code>period</code>), 이 도구는 가장 보수적인
    <b>한 달</b> 기준을 씁니다. 하루 기준으로 물으면 <b>실측 40개가 전부 더 쌌고</b>
    배율 중앙값이 <b>모바일 1.41배 · PC 2.64배</b>였습니다 — 그래서 하루 기준도
    나란히 냈습니다.</p>
    <p style="margin-bottom:0"><b>여기서 고르시면 그 값으로 등록됩니다.</b>
    이 표의 검색어를 체크하시면 위 「고른 검색어」의 <b>입찰 기준이 «막차가»로</b>
    맞춰집니다 (바꾸실 수 있습니다).</p>
    <p style="margin-bottom:0"><b>막차가는 «평균» 순위입니다.</b> 그 값으로 걸어도
    어떤 검색에서는 1페이지에 뜨고 어떤 때는 밀립니다 —
    <b>「이 값이면 항상 1페이지」가 아닙니다.</b></p>
  </div>
  <p class="muted">{V.page_note}</p>
  <div class="tw"><table><thead><tr>{V.pick.header()}<th>검색어</th>
    <th class="n">월 검색<br><span class="dvh">{V.기기} 기준</span></th>
    <th class="n">진입가<br><span class="dvh">한 달 기준</span></th>
    <th class="n">하루 기준<br><span class="dvh">대체로 더 쌈</span></th>
    <th class="n">막차가<br><span class="dvh">1페이지 끝</span></th>
    <th class="n">1위 가격</th><th style="width:230px">지금 상태</th></tr></thead>
  <tbody>{V.page_rows}</tbody></table></div>
  {V.page_more}
  {V.page_empty}
  <div class="box plain"><span class="lbl">이 표를 읽을 때</span>
    <p style="margin-bottom:0">{V.page_limits}</p></div>
</section>


"""

def fmt(v) -> str:
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return "—"
    return f"{int(round(v)):,}"


def read_csv(p: Path) -> pd.DataFrame:
    for enc in ("utf-8-sig", "cp949", "utf-8"):
        try:
            return pd.read_csv(p, encoding=enc, low_memory=False)
        except (UnicodeDecodeError, LookupError):
            continue
    raise OSError(p.name)


def title_draft(r) -> str:
    """블로그 제목 초안. 데이터에 있으면 쓰고, 없으면 규칙으로 만든다."""
    v = r.get("콘텐츠제안")
    if isinstance(v, str) and v.strip() and v != "nan":
        return v
    kw, dz, job = str(r["키워드"]), str(r.get("매칭질병") or ""), str(r.get("매칭직종") or "")
    if dz and dz != "nan":
        return f"[사례] 50대 ○○ 근로자 {dz} 산재 — 인정받은 쟁점과 준비서류"
    if job and job != "nan":
        return f"[사례] {job} 산재, 이렇게 인정받았습니다 — 준비서류와 쟁점"
    if "노무사" in kw or "수수료" in kw:
        return "산재 노무사 선임, 수수료는 어떻게 되나요 — 상담 전 알아둘 것"
    if "불승인" in kw or "재심사" in kw:
        return "[사례] 산재 불승인 통보받으셨나요 — 재심사로 뒤집은 과정"
    return f"{kw} — 무엇을 준비해야 하나"


def why(r) -> str:
    """왜 이 키워드를 추천하는지 사람 말로. 숫자를 그대로 던지지 않는다."""
    vol, cpc = int(r["총검색량"]), r.get("예상CPC")
    blog = r.get("블로그문서수")
    masked = str(r.get("검색량비고") or "") not in ("", "nan")
    bits = []
    if masked:
        bits.append("네이버가 검색량을 공개하지 않을 만큼 좁은 검색어입니다. "
                    "대신 그만큼 경쟁이 적습니다.")
    else:
        bits.append(f"한 달에 <b>{vol:,}명</b>이 이 말로 검색합니다.")
    if pd.notna(cpc):
        # 🔴 여기서 "상담·수임으로 이어진다는 뜻"이라고 단정하고 있었다 (2026-08-21 정정).
        #    상담기록(T-01)도 실제 광고 실적(T-03)도 아직 없으므로 **근거가 없다.**
        #    CPC 가 말해 주는 것은 "광고주들이 이 자리에 돈을 쓴다"까지다.
        bits.append(f"광고주들이 클릭 한 번에 <b>{int(cpc):,}원</b>을 내고 있습니다 — "
                    f"<b>이 자리에 돈이 몰린다는 시장 신호</b>입니다. "
                    f"실제 상담으로 이어지는지는 상담기록이 쌓여야 확인됩니다.")
    if pd.notna(blog):
        bits.append(f"그런데 관련 블로그 글은 상대적으로 <b>적은 편</b>이라, "
                    f"지금 쓰면 검색 상위로 올라갈 여지가 있습니다.")
    return " ".join(bits)


def subject_of(kw: str, kind: str) -> str:
    """유형에 맞는 주어를 뽑는다. 키워드를 통째로 질병처럼 쓰지 않기 위해서다."""
    if kind == "지역":
        for t in drafts.REGION:
            if t in kw:
                return t
        return "이 지역"
    if kind == "수수료":
        return "산재 노무사 수수료"
    if kind == "제도":
        for t in drafts.SYSTEM:
            if t in kw:
                return t
        return "이 제도"
    return kw.replace("산재", "").strip() or "산재"


def titles_by_kind(r, kind: str, subj: str) -> list[tuple[str, str]]:
    """유형별 제목. 질병·직종이면 기존 `titles()` 를 그대로 쓴다."""
    if kind in ("질병", "질병?", "직종"):
        return titles(r)
    if kind == "지역":
        return [("사례형", f"[{subj} 산재] 실제로 인정받은 사례와 걸린 기간"),
                ("질문형", f"{subj}에서 산재 상담, 어디로 가야 할까요?"),
                ("절차형", f"{subj} 산재 신청 — 방문 없이 되는 것과 안 되는 것")]
    if kind == "수수료":
        return [("정리형", "산재 노무사 수수료, 얼마나 드나요 — 착수금과 성공보수"),
                ("질문형", "산재는 혼자 해도 될까요? 노무사를 쓰는 게 나은 경우"),
                ("절차형", "산재 상담부터 선임까지 — 비용이 생기는 시점")]
    if kind == "제도":
        return [("정리형", f"{subj} 총정리 — 누가 얼마를 받나"),
                ("질문형", f"{subj}, 얼마나 받을 수 있을까요?"),
                ("절차형", f"{subj} 신청 절차와 준비서류")]
    return titles(r)


def titles(r) -> list[tuple[str, str]]:
    """제목 초안 3개 — 사례형 / 질문형 / 절차형.

    하나만 주면 마음에 안 들 때 다시 백지가 된다. 유형을 나눠 고르게 한다.
    사무소 블로그 실제 제목이 대부분 질문형·정리형이라 그 어투에 맞췄다.
    """
    dz = str(r.get("매칭질병") or "").replace("nan", "")
    job = str(r.get("매칭직종") or "").replace("nan", "")
    subj = dz or job or str(r["키워드"]).replace("산재", "").strip() or "산재"
    kw = str(r["키워드"])
    if "불승인" in kw or "재심사" in kw:
        return [("사례형", f"[산재승인 성공사례] {subj} 불승인 뒤집고 재심사로 인정받은 과정"),
                ("질문형", f"{subj} 산재 불승인 통보받으셨나요? 재심사 가능성 이렇게 판단합니다"),
                ("절차형", f"{subj} 산재 불승인 후 90일, 심사청구 절차와 준비서류 총정리")]
    if "장해등급" in kw or "보상금" in kw or "휴업급여" in kw:
        return [("사례형", f"[산재승인 성공사례] {subj}, 장해등급 몇 급 받으셨나요"),
                ("질문형", f"{subj} 산재 보상금 얼마나 받을 수 있을까요? 현실 금액 기준"),
                ("절차형", f"{subj} 장해급여 청구 절차와 준비서류 총정리")]
    if job:
        return [("사례형", f"[산재승인 성공사례] {job} {dz or '업무상 질병'} 인정받은 과정"),
                ("질문형", f"{job}도 산재 될까요? 인정되는 경우와 어려운 경우"),
                ("절차형", f"{job} 산재 신청, 무엇부터 준비해야 하나 — 서류와 쟁점")]
    return [("사례형", f"[산재승인 성공사례] {subj} 업무상 질병으로 인정받은 과정"),
            ("질문형", f"{subj}도 산재가 될까요? 인정 기준 총정리"),
            ("절차형", f"{subj} 산재 신청 절차와 준비서류 — 쟁점은 여기입니다")]


def outline(r) -> list[str]:
    """글 목차. 제목만 주면 여전히 백지에서 시작한다.

    ⚠️ 질병만 보면 직종형에서 "이 질병이 산재가 되는 경우"가 된다.
    직종도 함께 보고, 조사는 받침에 맞춰 고른다.
    """
    kw = str(r["키워드"])
    # 🔴 사전에 없으면 "이 질병"이라는 **일반명사**로 떨어진다 (2026-08-26).
    #    본문은 `폐섬유증이 산재로 인정되려면…` 인데 소제목만
    #    `이 질병이 산재가 되는 경우` 여서 글이 붕 뜬다.
    #    사전 매칭이 없으면 검색어에서 주제를 벗겨 쓴다.
    subj = (str(r.get("매칭질병") or "").replace("nan", "")
            or str(r.get("매칭직종") or "").replace("nan", "")
            or drafts._strip_topic(kw)
            or "이 질병")
    if "불승인" in kw or "재심사" in kw:
        return ["① 어떤 상황이었나 — 재해 경위와 진단명",
                "② 왜 불승인됐나 — 공단이 든 이유",
                "③ 우리가 다시 준비한 자료 — 작업내용·유해요인 입증",
                "④ 인정된 쟁점 — 무엇이 결정적이었나",
                "⑤ 걸린 기간과 결과",
                "⑥ 비슷한 상황이시라면 — 무료 상담 안내"]
    return [f"① {subj}{drafts._josa(subj)} 산재가 되는 경우 — 인정 기준",
            "② 업무와의 관련성을 어떻게 입증하나",
            "③ 준비해야 할 서류 (진단서·재직증명·작업내용 확인서)",
            "④ 실제 인정 사례 — 어떤 점이 인정됐나",
            "⑤ 자주 나오는 불승인 사유와 대응",
            "⑥ 신청 전 확인하실 것 — 무료 상담 안내"]


def checklist(r) -> list[str]:
    """본문에 넣을 것. 마케팅 지식 없이도 검색 노출 최소 조건이 지켜지게."""
    kw = str(r["키워드"])
    spaced = kw
    for w in ("산재", "불승인", "재심사", "신청", "보상금", "장해등급", "휴업급여"):
        spaced = spaced.replace(w, f" {w}")
    spaced = " ".join(spaced.split())
    return [f"제목에 <b>{E(spaced)}</b> 를 그대로 넣기",
            f"첫 문단(3줄 이내)에 <b>{E(spaced)}</b> 한 번 더",
            "본문 소제목 2~3개에 나눠서 자연스럽게",
            "글 길이는 <b>1,500자 이상</b> — 짧으면 검색에 잘 안 잡힙니다",
            "맨 끝에 <b>무료 상담 안내 + 전화번호</b>",
            "사진 1장 이상 (사무실·서류 등 직접 찍은 것)"]


def stat_quote(r, approv: dict) -> str:
    """신뢰도를 올리는 통계 문장. 공공데이터에서 뽑아 그대로 붙여넣게."""
    dz = str(r.get("매칭질병") or "").replace("nan", "")
    for key, (n, label) in approv.items():
        if dz and key in dz:
            return (f"{label}은 산재 승인 통계에서 연 {n:,}건으로 집계됩니다"
                    f"(근로복지공단 최초요양 승인 자료).")
    if "불승인" in str(r["키워드"]) or "재심사" in str(r["키워드"]):
        return ("업무상질병 판정 중 근골격계는 10건 중 6건, 뇌·심혈관은 10건 중 3건만 "
                "인정됩니다(근로복지공단 업무상질병판정위원회).")
    return ""


def why_ad(r) -> str:
    """광고 추천 사유. 숫자를 그대로 던지지 않는다.

    🔴 미는 이유만 적으면 «왜 이것부터인가»의 절반만 말한 것이다(2026-09-20 지시).
       추천을 뒤집을 수 있는 사실을 **같은 자리에** 둔다 — 다른 줄에 두면 안 읽힌다.
       값은 전부 이 행에 이미 있는 것이고 새로 계산하지 않는다.
    """
    bits = []
    if r["클릭률추정"] != "추정" and r["클릭률"] >= 4:
        bits.append(f"이 검색어를 본 사람의 <b>{r['클릭률']:.0f}%</b>가 광고를 실제로 누릅니다(평균 1.5%)")
    if r["진입갭"] >= 5:
        bits.append(f"1등 자리는 {int(r['예상CPC']):,}원인데 <b>{int(r['진입가']):,}원</b>이면 노출 시작")
    if not bits:
        bits.append(f"클릭 한 번에 {int(r['진입가']):,}원")

    # 그래도 걸리는 것. 없으면 칸을 만들지 않는다 — 빈 「없음」은 근거가 아니다.
    against = []
    if str(r.get("검색량비고") or "") not in ("", "nan"):
        against.append("검색량이 가려져 수요 크기를 모릅니다")
    if str(r.get("경쟁정도") or "") == "높음":
        against.append("입찰 경쟁이 「높음」입니다")
    depth = r.get("노출광고수")
    if pd.notna(depth) and int(depth) >= 7:
        against.append(f"광고 자리 {int(depth)}개가 이미 찼습니다")
    if r["클릭률추정"] == "추정":
        against.append("클릭률이 실측이 아니라 추정값입니다")
    line = " · ".join(bits)
    if against:
        line += f'<br><span class="against">그래도 — {" · ".join(against)}</span>'
    return line


def who(r) -> str:
    label = INTENT_HELP.get(str(r.get("검색의도", "")), ("", ""))[0]
    dz, job = str(r.get("매칭질병") or ""), str(r.get("매칭직종") or "")
    parts = [p for p in (dz if dz != "nan" else "", job if job != "nan" else "") if p]
    tail = " · ".join(parts)
    return f"{label}{' · ' + tail if tail else ''}"


# ═══════════════════════════════════════════════════════════ 차트

def svg(w, h, body, label="", extra="") -> str:
    return (f'<svg viewBox="0 0 {w} {h}" class="chart" role="img" aria-label="{E(label)}" {extra}>'
            f"{body}</svg>")


# 🔴 여기 있던 `scatter()` 를 지웠다 (2026-08-30). **아무도 안 불렀다** —
#    사분면 산점도 섹션이 사무소 결정으로 빠졌는데(#034) 그리는 함수만 남아
#    있었다. 예전에 `#sc` 가 «없는 요소» 로 신고된 것도 같은 뿌리다.
#    `svg()` 헬퍼는 남긴다 — 성과 차트(`chiyu/perfchart.py`)가 같은 규약을 쓴다.


# ═══════════════════════════════════════════════════════════ 본문

def build() -> str:
    rec = pd.read_excel(KW, sheet_name="추천키워드")
    lt = pd.read_excel(KW, sheet_name="질병롱테일")
    grp = pd.read_excel(KW, sheet_name="고객군별")
    full = pd.read_excel(KW, sheet_name="전체키워드")
    sign = pd.read_excel(KW, sheet_name="지역·간판")
    # 🔴 「증상 유입」은 **없을 수 있는 시트**다 (2026-09-20). 그 표는 검색량 500 이상의
    #    생활어만 담는데, 그런 말이 한 건도 안 잡힌 수집이 실제로 나왔다. 그때
    #    `read_excel` 이 ValueError 로 죽어 **대시보드 전체가 안 그려졌다** — 보조
    #    채널 하나가 비었다고 요약·광고·성과까지 같이 사라질 이유가 없다.
    #    빈 표로 이어 가고, 그 사실은 아래 섹션이 「없음」으로 적는다.
    try:
        symp = pd.read_excel(KW, sheet_name="증상유입")
    except ValueError:
        symp = pd.DataFrame(columns=full.columns)

    # ── 기기별 진입가 (#19) ────────────────────────────────────────
    # 🔴 **여기서 채워야 한다.** 배지는 `adcopy_html()` 안에서 붙는데, 그 함수는
    #    바로 아래 광고표들이 부른다. 처음엔 이 블록을 「성과」 근처에 뒀다가
    #    배지가 **하나도 안 나왔다** — 표를 다 만든 뒤에 값을 채웠기 때문이다.
    #    모듈 전역을 나중에 채우는 코드는 이렇게 조용히 빈다.
    adops_dev = adops.load_devices(ARCHIVE / "기기별_진입가.json")
    adops_shares: dict = {}
    adops_pool: list[str] = []
    for _df in (rec, lt, full):
        if _df is None or getattr(_df, "empty", True) or "키워드" not in _df.columns:
            continue
        # 🔴 **비중이 아니라 절대량을 넘긴다** (2026-08-27 정정).
        #    처음엔 `모바일비중` 하나만 넘겼다. 그랬더니 「PC 70원 · 기회」가
        #    11개 나왔는데 그 11개의 **PC 검색량이 전부 10~30회**였다.
        #    `PC 10 ÷ 모바일 30 = 33%` 라 비중 시험은 통과하지만 10회는
        #    아무것도 아니다 — 11개를 다 켜도 한 달 기대 클릭이 1.1회다.
        #
        #    그리고 `PC검색량 == 모바일검색량` 이면 그것은 «반반» 이 아니라
        #    «모름» 이다. 네이버가 기기별로 안 갈라 준 것을 발굴표가 총량의
        #    절반씩으로 채웠다 — 33,434행 중 7,666행(23%)이 그렇다.
        if not {"PC검색량", "모바일검색량"} <= set(_df.columns):
            adops_pool.extend(_df["키워드"].astype(str))
            continue
        _pc = pd.to_numeric(_df["PC검색량"], errors="coerce")
        _mo = pd.to_numeric(_df["모바일검색량"], errors="coerce")
        _모름 = (_pc == _mo)
        _pc = _pc.where(~_모름)
        _mo = _mo.where(~_모름)
        for _i, _k in enumerate(_df["키워드"].astype(str)):
            adops_pool.append(_k)
            if _k not in adops_shares:
                _a, _b = _pc.iloc[_i], _mo.iloc[_i]
                adops_shares[_k] = (None if _a != _a else float(_a),
                                    None if _b != _b else float(_b))
    globals()["DEV_BIDS"] = adops_dev
    globals()["DEV_SHARES"] = adops_shares

    # 공공데이터포털 승인 통계는 이 리포트에서 「상병별 승인 건수」 인용문 하나에만 쓴다.
    # 그 파일이 없다고 리포트 전체(3,600줄)가 죽으면 안 된다 — 없으면 그 인용만 비우고
    # 왜 비었는지 화면에 적는다.
    _ap_path = GOV / "근로복지공단_산재보험 최초요양 승인 정보_20241231.csv"
    if _ap_path.exists():
        ap = read_csv(_ap_path)
        ap["재해일자"] = pd.to_datetime(ap["재해일자"], errors="coerce")
        globals()["APPROVAL_SOURCE"] = ""
    else:
        ap = pd.DataFrame({"세부상병명": pd.Series(dtype="object"), "재해일자": pd.Series(dtype="datetime64[ns]")})
        globals()["APPROVAL_SOURCE"] = (
            f"상병별 승인 건수는 공공데이터포털 자료가 있어야 셀 수 있습니다. "
            f"「{_ap_path.name}」을 {GOV.name} 폴더에 넣으면 이 자리에 채워집니다."
        )

    # ── 광고로 살 곳 ────────────────────────────────────────────────
    # CPC 를 두 가지로 나눠 봐야 한다.
    #   신호로서 : 광고비가 붙는다 = 상담으로 이어진다 (황금 구간의 근거)
    #   비용으로서: 우리가 실제로 낼 돈 (황금 구간은 오히려 비싸다)
    # 검색량이 실측되고 CPC 가 싸면서 상담 의도가 있는 것이 '광고로 살 곳'이다.
    # 🔴 아래 adbuy 블록은 **화면에 나가지 않는 죽은 코드**다 (2026-08-21 확인).
    #    ad_top / ad_budget / ad_reach 를 어디서도 쓰지 않는다. 게다가 기준이
    #    `예상CPC <= 3000` 인데, 예상CPC 는 **1위 노출가**라 #017 이 폐기한 바로 그
    #    잘못된 기준이다. 실제 광고 판단은 adscore.build() 가 한다.
    #    지우지 않고 남겨 둔다 — 다시 배선하면 안 된다는 표시가 필요하다.
    AD_NOISE = "근로복지공단|양식|서식|계산기|등급표|장애등급|병원|지사|가입|요율|보험료"
    adbuy = rec.dropna(subset=["예상CPC"]).copy()
    adbuy = adbuy[(adbuy["검색량비고"].isna() | (adbuy["검색량비고"] == ""))]
    adbuy = adbuy[(adbuy["예상CPC"] <= 3000) & (~adbuy["키워드"].str.contains(AD_NOISE, na=False))]
    adbuy["월예산"] = (adbuy["총검색량"] * adbuy["예상CPC"] * 0.2).round(-3)
    adbuy = adbuy.sort_values("예상CPC")
    ad_top = adbuy.head(14)
    ad_budget = int(adbuy.head(14)["월예산"].sum())
    ad_reach = int(adbuy.head(14)["총검색량"].sum())

    # ── 이번 달 글감 ──────────────────────────────────────────────
    #
    # 🔴 사분면(`1_황금`)으로 고르던 것을 **절대 기준**으로 바꿨다 (2026-08-26).
    #
    #    사분면은 두 축을 **각자의 중앙값**으로 자른다. 그래서 개수가 데이터에
    #    따라 출렁인다 — 실제로 나흘 사이에 **2개 → 1개**가 됐다.
    #    (`폐섬유증산재` 의 예상CPC 가 8,950원 → 2,500원으로 빠지면서 탈락)
    #    0개가 나와도 이상하지 않은데, 그러면 그 달엔 이 기능이 아무 일도 못 한다.
    #
    #    `channel.py` 에 이미 같은 지적이 있다 — "백분위를 자기 중앙값에서 자르면
    #    결과는 구성상 50:50 이 되고, 황금 구간은 데이터와 무관하게 약 25% 나온다."
    #    사람이 읽고 고르는 목록으로는 괜찮지만 **"이번 달 할 일"의 근거로는 부실**하다.
    #
    # 기준값은 지어낸 것이 아니라 분포에서 뽑았다 (2026-08-26 실측, 무관 제외 128개)
    #    블로그 문서수  25% 10,163건 · 50% 26,913건   → 하한 10,000 = 하위 1/4
    #    예상 CPC      25%  2,605원 · 50%  4,260원   → 하한  3,000 = "광고비가 붙는다"
    #
    # 안정성 확인 — 같은 기준을 두 파일에 적용
    #    08-22  12개 · 08-26  13개 · 겹침 10개   (사분면 방식은 2 → 1)
    BLOG_EMPTY = 10_000     # 이보다 글이 적으면 "비어 있다"
    CPC_PAID = 3_000        # 이보다 비싸면 "광고비가 붙는다"

    # 선택 열이 없을 때 `DataFrame.get()` 은 None, `to_numeric(None)` 은
    # 스칼라 NaN을 돌려준다. 이후 인덱싱이 가능하도록 항상 같은 길이의
    # Series로 정규화한다.
    _blog = (pd.to_numeric(rec["블로그문서수"], errors="coerce")
             if "블로그문서수" in rec.columns else
             pd.Series(float("nan"), index=rec.index, dtype="float64"))
    _cpc = (pd.to_numeric(rec["예상CPC"], errors="coerce")
            if "예상CPC" in rec.columns else
            pd.Series(float("nan"), index=rec.index, dtype="float64"))
    쓸만 = ~rec["추천등급"].isin(["무관"])

    핵심 = rec[쓸만 & (_blog < BLOG_EMPTY) & (_cpc >= CPC_PAID)]
    핵심 = 핵심.assign(_b=_blog[핵심.index]).sort_values("_b").drop(columns="_b")

    # 2순위 — 광고비는 안 붙지만 **블로그가 비어 있는** 곳. 글은 공짜라 시도할 만하다.
    여지 = rec[쓸만 & _blog.notna() & (~rec["키워드"].isin(핵심["키워드"]))]
    여지 = 여지.assign(_b=_blog[여지.index]).nsmallest(30, "_b").drop(columns="_b")
    gold = pd.concat([핵심, 여지], ignore_index=True)
    골드_핵심수 = len(핵심)
    priority = rec[rec["검색의도"].astype(str).str.startswith("1_")]


    # ── 작성 지원 데이터 ──
    sup = {}
    sp = ARCHIVE / "작성지원.json"
    if sp.exists():
        sup = json.loads(sp.read_text(encoding="utf-8"))
    covered = sup.get("covered", {})
    # 🔴 여기 있던 «계산해 놓고 안 쓰는» 값 7개를 지웠다 (2026-08-30).
    #    화면에서 섹션을 뺄 때 «① HTML ② 그 섹션을 만드는 계산 ③ JS ④ 테스트»
    #    네 곳을 함께 보라고 #034 에 적어 놓고, **②를 빼먹은 자리들**이다.
    #    빌드는 통과하므로 아무도 못 알아챈다 — 지운 것:
    #      kin_list · my_posts · boost · perf_month · phrase_chips · panels · gsize
    #    (`drafts.phrase_mining`·`content.rank_boost` 같은 계산 자체는 남아 있고
    #     다른 곳에서 쓴다. 여기서 만들어 버리기만 하던 변수를 없앤 것이다.)

    # ── 기기 면(모바일 / PC) ────────────────────────────────────────
    # 🔴 **순서만 가르는 것으로는 모자랐다** (2026-08-27).
    #    #058 에서 순위는 기기별로 갈랐는데 «어떤 검색어가 표에 드는가» 는
    #    여전히 뭉친 값이었다. 재보니 진입갭은 PC 에서 25개인데 화면엔 7개만
    #    있었고, 클릭률 상위는 **PC 면에서 0개가 맞는데 10개**가 나오고 있었다.
    #    «PC 기준» 이라는 제목 아래 모바일 판단을 읽고 있던 것이다.
    #    이제 표 자체를 면마다 찍는다. 계산은 `chiyu/devview.py` 한 곳에 있다.
    _pool = pd.concat([rec, lt], ignore_index=True).drop_duplicates(subset="키워드")
    # 「1페이지 요금표」가 쓸 «지금 몇 위 · 얼마 걸었나». 성과에서 온다.
    # 없으면 «미노출» 로만 나온다 — 0 과 못 잼을 구분한다 (#042).
    # 🔴 **순위는 그 키워드가 든 그룹의 기기에서만 유효하다** (2026-08-30).
    #    처음엔 검색어 하나에 순위 하나를 두고 두 면에 똑같이 썼다. 그랬더니
    #    «모바일 그룹에서 7위» 인 값이 PC 면에도 붙어, PC 막차가와 견주며
    #    **말이 안 되는 조합**이 나왔다(막차가보다 많이 걸었는데 밀렸다고 함).
    #    #061 의 귀속 규칙 그대로 — 그룹 이름이 가리키는 기기 면에만 붙인다.
    _현재 = {d: {} for d in devsplit.DEVICES}
    try:
        for r in (json.loads((ARCHIVE / "성과_추세.json")
                             .read_text(encoding="utf-8")).get("검색어") or []):
            기기 = devsplit.group_device(r.get("광고그룹"))
            if 기기 and r.get("평균순위"):
                _현재[기기][str(r.get("키워드"))] = {"순위": r.get("평균순위"),
                                                    "입찰가": r.get("입찰가")}
    except (OSError, ValueError):
        pass
    VIEWS = {d: devview.build(_pool, adops_dev, d, 현재순위=_현재[d])
             for d in devsplit.DEVICES}
    _c = devview.counts(VIEWS)
    dev_rank_note = (
        f'모바일 <b>{_c["모바일"]}개</b> · PC <b>{_c["PC"]}개</b> · '
        f'겹치는 것 <b>{_c["겹침"]}개</b> · 한쪽에만 있는 것 <b>{_c["한쪽에만"]}개</b>')
    dev_cmp_rows = "".join(
        f'<tr><td>{E(r["표"])}</td><td class="n">{r["모바일"]}</td>'
        f'<td class="n">{r["PC"]}</td><td class="n">{r["겹침"]}</td>'
        f'<td class="n"><b>{r["다름%"]}%</b></td></tr>'
        for r in devview.compare(VIEWS))

    # 🔴 광고탭의 **모든** 검색어 표에서 바로 켤 수 있게 한다.
    #    같은 검색어는 어느 표에서 눌러도 같이 켜진다(아래 자바스크립트).
    #    배우는 순서가 곧 우선순위다 — 다듬어진 값(면별 추천표)을 먼저 넣어
    #    나중 프레임이 덮지 못하게 한다.
    # 🔴 **체크칸에 붙는 값도 면마다 달라야 한다** (2026-08-28, 서버로 확인).
    #    `Picker` 는 검색어 하나에 값 하나를 들고 **먼저 배운 것을 안 덮는다.**
    #    두 면을 한 `Picker` 에 넣었더니 PC 면 체크칸이 **모바일 진입가·검색량**을
    #    달고 있었다 — 「산재신청기간」 예상 월 광고비가 PC 면인데 536,000원
    #    (= 모바일 750회 × 3,570원)으로 떴다. PC 는 180회 × 1,740원이다.
    #    등록 자체는 서버가 기기로 다시 계산하므로 **돈이 잘못 나가지는 않지만**,
    #    사무소가 그 숫자를 보고 결정한다. 그래서 면마다 따로 만든다.
    PICKS = {}
    for _d in devsplit.DEVICES:
        PICKS[_d] = (adpick.Picker()
                     .learn(VIEWS[_d]["adtbl"]).learn(VIEWS[_d]["weak"])
                     .learn(rec).learn(lt).learn(full))
    # 면이 없는 자리(「검색량이 가려진 자리」·성과 표)는 뭉친 값으로 본다.
    pick = adpick.Picker().learn(rec).learn(lt).learn(full)

    # ── 콘텐츠 축 ───────────────────────────────────────────────────

    # ⑪ 지식iN 3부류. `collect_kin3.py` 가 모아둔 것을 읽는다.
    #    ①(통합검색 1위)은 자동 수집이 불가한 부류라 **비어 있는 채로 낸다.**
    k3p = ARCHIVE / "지식iN_3부류.json"
    kin3_data = {}
    if k3p.exists():
        try:
            kin3_data = json.loads(k3p.read_text(encoding="utf-8"))
        except ValueError:
            kin3_data = {}
    kin3_panel = kin3_html(kin3_data)

    # ── 성과 (「성과」 탭) ─────────────────────────────────────────────
    # `collect_perf.py` 가 만든 월별 파일 중 **최근 두 달**을 읽는다.
    # 이번 달과 전월 대비를 함께 내기 위해서다 — 성과는 절대값보다 방향이다.
    perf_path = ARCHIVE / "성과_추세.json"
    perf = None
    if perf_path.exists():
        try:
            perf = json.loads(perf_path.read_text(encoding="utf-8"))
        except ValueError:
            perf = None
    daily = (perf or {}).get("일별") or []
    perf_state = perfview.state(
        {"키워드": (perf or {}).get("검색어") or []} if perf else None)
    if perf:
        perf = dict(perf, 키워드=perf.get("검색어") or [],
                    합계=perfview.totals(daily))

    # ── 성과·광고관리도 기기 면을 따른다 (2026-08-28) ────────────────
    # 🔴 **여기서 쓰는 «기기» 는 광고 탭의 그것과 다르다.** 광고 탭은 «PC 경매
    #    에서 이 검색어가 얼마인가» 이고, 여기는 «이 키워드가 어느 기기용
    #    광고그룹에 들어 있는가» 다. 네이버가 주는 진짜 기기 축
    #    (`breakdown=pcMobile`)은 아직 검증하지 못했다(`api.stats_breakdown`).
    #    그래서 이름이 아니라 **귀속**이고, 화면이 그렇게 말해야 한다.
    perf_kws = (perf or {}).get("검색어") or []
    perf_split = devsplit.by_group(perf_kws)
    perf_split_state = devsplit.group_split_state(perf_kws)
    # 갈 수 있을 때만 면별로 낸다. 못 가르면 한 벌 + «왜 못 가르나» 를 낸다.
    perf_by_face = perf_split_state in ("가능", "일부")

    def _perf_of(dev):
        """그 면의 성과 묶음. 못 가르면 통째로 준다.

        ⚠️ `perfview`·`adops` 는 `키워드` 열을 읽는다(위에서 `검색어` 를 그리로
           복사해 둔다). 둘 다 갈아 주지 않으면 **한쪽은 면별, 한쪽은 전체**가
           돼서 화면의 두 숫자가 어긋난다.
        """
        if not perf or not perf_by_face:
            return perf
        rows = perf_split[dev] + (perf_split["구분없음"]
                                  if perf_split_state == "일부" else [])
        return dict(perf, 검색어=rows, 키워드=rows)

    # 면 전환 스위치. 광고 탭은 좌측 탭이 그 일을 하지만 성과·광고 관리는
    # 탭이 하나뿐이라 여기서 바꿔야 한다. **같은 조각을 두 탭이 함께 쓴다** —
    # 따로 적으면 한쪽만 고치게 된다.
    dev_switch = (
        '<div class="devsw" role="group" aria-label="어느 기기 그룹으로 볼지">'
        + "".join(f'<button type="button" data-dev="{devsplit.KEY[d]}">{d} 그룹</button>'
                  for d in devsplit.DEVICES) + '</div>') if perf_by_face else ''
    # 고르개는 위 플로팅 막대에만 둔다 — 여기 또 두면 둘이 어긋난다.
    perf_dev_note = perfview.device_note(perf_kws)
    # 🔴 기기 그룹 비교는 **계열이 아니라 축의 항목**으로 그린다. 모바일·PC 가
    #    막대 옆에 글자로 붙으므로 색 하나로 충분하고 범례도 필요 없다.
    #    지표마다 단위가 달라 **그림을 따로** 낸다(축 두 개 금지).
    if perf_by_face:
        def _합(dev, f):
            return sum(int((r or {}).get(f) or 0) for r in perf_split[dev])
        # 🔴 **한쪽이 0이면 막대를 그리지 않는다** (2026-08-31, 실데이터에서 발견).
        #    실계정은 「소음성난청_산재」처럼 기기를 안 가리키는 그룹이 많아
        #    PC 그룹이 **0개**다. 그런데 차트는 «PC 0» 막대를 그려서, 실제로는
        #    «PC 그룹이 없다» 인데 «PC 성과가 나쁘다» 로 읽혔다.
        #    0 과 «못 잼» 을 구분한다 (#042).
        _빈면 = [d for d in devsplit.DEVICES if not perf_split[d]]
        _cmp = []
        if _빈면:
            _cmp.append(
                '<p class="muted" style="font-size:12.5px">'
                + " · ".join(f"<b>{d} 그룹</b>에 든 검색어가 없습니다" for d in _빈면)
                + " — 견줄 것이 없어 비교 막대를 그리지 않았습니다. "
                "광고그룹 이름에 <b>«PC»·«모바일»(또는 MO)</b>이 들어가면 갈립니다.</p>")
        else:
            for f, 이름 in (("노출수", "노출"), ("클릭수", "클릭"), ("광고비", "광고비")):
                _cmp.append(perfchart.compare(
                    [(d, _합(d, f)) for d in devsplit.DEVICES], 이름, f))
        if not _빈면:
            _cpc = [(d, (_합(d, "광고비") / _합(d, "클릭수")) if _합(d, "클릭수") else None)
                    for d in devsplit.DEVICES]
            _cmp.append(perfchart.compare(_cpc, "클릭당 비용", "CPC"))
        perf_dev_note += (f'<div class="pgrid">{"".join(_cmp)}</div>'
                          '<p class="muted" style="font-size:11.5px">기간 전체 합계입니다. '
                          '<b>PC 가 싸다 ≠ PC 가 좋다</b> — 클릭당 비용만 보고 옮기지 마세요.</p>')
    perf_pareto = perfchart.pareto(perf_kws)
    # 🔴 **성과 표의 체크칸은 «등록»용이 아니다** (2026-08-30, 사무소 지적).
    #    여기 뜨는 검색어는 **이미 켜 놓은 것**이라 다시 등록할 이유가 없는데,
    #    광고탭과 같은 `adpick.Picker` 를 붙여 놓아 체크해도 «등록 목록»에만
    #    담겼다 — 시키는 시늉만 하고 있었다.
    #    성과 화면에서 하고 싶은 일은 하나다: **«이건 돈만 먹네, 내리자.»**
    def perf_ck(kw) -> str:
        k = _text(kw)
        return (f'<td class="ckc"><input type="checkbox" class="pfck" '
                f'data-k="{E(k)}" aria-label="{E(k)} 내릴 대상으로 선택"></td>')

    def perf_ck_head() -> str:
        return ('<th class="ckc" style="width:34px" '
                'title="체크하면 아래에서 내리거나 다시 켤 수 있습니다">✓</th>')

    class _PerfPick:
        """`perfview.table` 은 `pick.cell()` 을 부른다. 그 모양만 맞춘 껍데기다."""
        cell = staticmethod(perf_ck)
        header = staticmethod(perf_ck_head)

    perf_rows, perf_more = perfview.table(perf, more_rows=more_rows, pick=_PerfPick)
    # 면별 검색어 표. 못 가르면 빈 문자열이고 위 공통 표가 그대로 쓰인다.
    perf_faces = "".join(
        f'<section data-g="perf" data-dev="{devsplit.KEY[d]}" data-rank="30">'
        f'<h2>{d} 그룹 — 검색어별 성과</h2>'
        f'<p class="muted"><b>{d} 용 광고그룹</b>에 든 검색어만 봅니다. '
        f'판정은 <b>추천이지 지시가 아닙니다.</b></p>'
        f'<div class="tw"><table><thead><tr>{perf_ck_head()}<th>검색어</th>'
        f'<th class="n">노출</th><th class="n">클릭</th><th class="n">광고비</th>'
        f'<th style="width:210px">판정</th></tr></thead><tbody>'
        + perfview.table(_perf_of(d), more_rows=more_rows, pick=_PerfPick)[0]
        + '</tbody></table></div></section>'
        for d in devsplit.DEVICES) if perf_by_face else ""
    perf_warn = "".join(
        f'<p class="muted" style="color:var(--warn);margin:.2em 0">⚠️ {E(w)}</p>'
        for w in (perf or {}).get("경고", []))
    perf_all_label = "두 면 합계" if perf_by_face else "검색어별 성과"
    # 🔴 **총계와 추세는 기기별로 못 가른다.** 네이버가 주는 일별 실적에는
    #    광고그룹이 안 담기기 때문이다(`collect_perf.py` — 일별은 캠페인
    #    단위로만 받는다). 검색어별은 갈리는데 총계는 안 갈리므로, 제목이
    #    그 말을 안 하면 «모바일 면인데 왜 숫자가 크지» 가 된다.
    perf_total_tag = " · 두 면 합계" if perf_by_face else ""
    perf_total_note = (
        '<p class="muted">이 숫자와 아래 추세는 <b>모바일·PC를 합친 값</b>입니다 — '
        '네이버가 주는 <b>일별 실적에는 광고그룹이 담기지 않아</b> 기기별로 '
        '가를 수 없습니다. <b>검색어별 표는 면마다 갈려 있습니다.</b></p>'
        if perf_by_face else "")
    perf_limits = "<br>".join("· " + E(x) for x in perfview.limits())
    perf_demo = perfview.demo_banner(perf)
    # 🔴 **데모인데 «실제로 집행된 실적입니다» 라고 적혀 있었다** (2026-08-28).
    #    띠는 붙여 놓고 바로 윗줄이 반대말을 하고 있었다. 띠보다 본문을 믿는다.
    perf_source = ('이 숫자는 <b>실적이 아닙니다</b> — 화면을 미리 보려고 만든 '
                   '<b>가짜 값</b>입니다.' if (perf or {}).get("데모") else
                   '이 숫자는 <b>네이버 광고관리자에 실제로 집행된 실적</b>입니다.')
    perf_hero = perfview.hero(perf, perf_state)
    perf_kpis = perfview.kpis(perf) if perf_state == "있음" else ""
    perf_empty = perfview.empty_note(perf_state, perf)
    perf_trend = perfview.trend_all(daily)
    pick_header_perf = perf_ck_head() if perf_state == "있음" else ""
    perf_limits_pause = "<br>".join("· " + x for x in adpause.limits())
    _기간 = (perf or {}).get("기간") or {}
    perf_when = (perf or {}).get("수집일", "—")
    perf_days = _기간.get("일수", "—")

    # ── 광고 관리 (「광고 관리」 탭) ────────────────────────────────
    # 기기별 진입가는 `collect_device.py` 가 남긴다. 없으면 배지가 안 나올 뿐
    # 나머지는 그대로 돈다 — 한 파일이 없다고 화면이 통째로 죽으면 안 된다.
    _prev_path = ARCHIVE / "성과_직전.json"
    _prev = None
    if _prev_path.exists():
        try:
            _prev = json.loads(_prev_path.read_text(encoding="utf-8"))
        except ValueError:
            _prev = None

    # 발굴표 전체로 «PC 가 얼마나 되는가» 를 잰다. 이 숫자가 «화면을 두 벌로
    # 만들 값어치가 있나» 의 답이다 — 검색의 20%, 클릭의 11%.
    def _pool_stats(df):
        if df is None or getattr(df, "empty", True):
            return {}
        need = {"PC검색량", "모바일검색량", "PC클릭률", "모바일클릭률"}
        if not need <= set(df.columns):
            return {}
        p = pd.to_numeric(df["PC검색량"], errors="coerce")
        m = pd.to_numeric(df["모바일검색량"], errors="coerce")
        모름 = p == m                      # 반반이면 «모름» 이다 (#048)
        p, m = p.where(~모름), m.where(~모름)
        pk = (p * pd.to_numeric(df["PC클릭률"], errors="coerce") / 100).sum()
        mk = (m * pd.to_numeric(df["모바일클릭률"], errors="coerce") / 100).sum()
        검, 클 = p.sum() + m.sum(), pk + mk
        return {"PC검색비중": (p.sum() / 검) if 검 else None,
                "PC클릭비중": (pk / 클) if 클 else None,
                "표본": int((~모름).sum())}

    adops_cards = adops.build_all(
        perf=perf, prev=_prev, ads=(perf or {}).get("소재"),
        dev=adops_dev, shares=adops_shares, pool=adops_pool,
        groups=adops.load_groups(ARCHIVE / "기기별_진입가.json"),
        pool_stats=_pool_stats(full),
        월예산=adpush.month_ceiling())
    # 면을 가로지르는 카드(소재 검수·그룹 예산·기기별 배정)는 **한 벌만** 낸다.
    adops_html = "".join(card_html(c) for c in adops_cards
                         if not perf_by_face or c["n"] not in adops.PER_DEVICE)

    def _adops_face(dev):
        """그 면의 성과에서 나오는 카드만. 못 가르면 빈 문자열."""
        if not perf_by_face:
            return ""
        cards = adops.build_all(
            perf=_perf_of(dev), prev=_prev, ads=(perf or {}).get("소재"),
            dev=adops_dev, shares=adops_shares, pool=adops_pool,
            groups=adops.load_groups(ARCHIVE / "기기별_진입가.json"),
            pool_stats=_pool_stats(full), 월예산=adpush.month_ceiling())
        return "".join(card_html(c) for c in cards if c["n"] in adops.PER_DEVICE)

    adops_faces = ((
        # 🔴 여기 있던 「카드가 두 갈래입니다」 섹션을 지웠다 (2026-08-30,
        #    사무소 요청). 표도 카드도 없이 **설명만 있는 섹션**이라 왼쪽
        #    목록에서 한 자리를 차지하고도 누르면 글만 나왔다. 그 내용은
        #    면 고르개(`#faceBar`) 옆 한 줄로 옮겼다 — 고르는 자리에서 읽는 것이 맞다.
        "") + "".join(
        f'<section data-g="adops" data-dev="{devsplit.KEY[d]}" data-rank="20">'
        f'<h2>{d} 그룹에서 손볼 것</h2>'
        f'<p class="muted">이 카드들은 <b>{d} 용 광고그룹</b>에 든 검색어만 봅니다. '
        f'다른 기기 것은 반대쪽 면에 있습니다.</p>'
        f'<div class="opw">{_adops_face(d)}</div></section>'
        for d in devsplit.DEVICES)) if perf_by_face else ""
    # 6·7 은 «지금 무엇을 바꿀까» 가 아니라 «지금 어떤 상태인가» 라서
    # 성과 탭으로 옮겼다 (2026-08-27, 사무소 요청).
    perf_cards_html = "".join(
        card_html(c) for c in adops.perf_cards(perf, adpush.month_ceiling()))
    # 🔴 **기기별 진입가가 없거나 오래되면 두 면이 조용히 같아진다** (2026-08-28).
    #    `devsplit.apply()` 가 진입가 없는 줄을 빼므로, 파일이 없으면 두 면 모두
    #    «전부 기기별 미상» 이 된다 — 에러 하나 없이. 글쓰기 탭이 통째로 비어
    #    있었는데 아무도 몰랐던 사고(#033)와 같은 모양이다. 그래서 **어느 면을
    #    보고 있든 눈에 띄는 자리에** 적는다.
    _devfile = ARCHIVE / "기기별_진입가.json"
    _dev_rows = sum(1 for v in adops_dev.values()
                    if v.get("모바일진입가") and v.get("PC진입가"))
    if not _devfile.exists():
        dev_data_warn = (
            '<div class="box warn"><span class="lbl">🔴 기기별 진입가가 없습니다</span>'
            '<p style="margin-bottom:0">그래서 <b>모바일 면과 PC 면이 지금 같은 내용</b>입니다 '
            '— 모든 줄이 「기기별 미상」으로 나옵니다. '
            '<b>「데이터 갱신 → 기기별 진입가」</b>를 한 번 돌리시면 갈립니다(약 2분).</p></div>')
    elif _dev_rows < 20:
        dev_data_warn = (
            '<div class="box warn"><span class="lbl">🔴 기기별 진입가가 거의 비었습니다</span>'
            f'<p style="margin-bottom:0">두 기기 값을 다 받은 검색어가 <b>{_dev_rows}개</b>뿐이라 '
            '두 면이 거의 같습니다. <b>「데이터 갱신 → 기기별 진입가」</b>를 다시 돌려 보세요.</p></div>')
    else:
        dev_data_warn = ""

    adops_dev_when = "—"
    try:
        adops_dev_when = json.loads(
            (ARCHIVE / "기기별_진입가.json").read_text(encoding="utf-8")
        ).get("수집일", "—")
    except (OSError, ValueError):
        pass
    # 🔴 범례를 손으로 적지 않는다. 카드를 빼고 나면 «1장은 미검증» 같은
    #    문장만 남아 화면이 거짓말을 한다 (실제로 그럴 뻔했다).
    _n작동 = sum(1 for c in adops_cards if c["state"] == adops.OK)
    _n대기 = sum(1 for c in adops_cards if c["state"] == adops.WAIT)
    _n미검 = sum(1 for c in adops_cards if c["state"] == adops.UNVERIFIED)
    adops_count = (f'{len(adops_cards)}장 중 <b>{_n작동}장이 지금 계산됐고</b>, '
                   f'{_n대기}장은 재료를 기다립니다.'
                   + (f' {_n미검}장은 통로가 확인 안 돼 비워 뒀습니다.' if _n미검 else ""))
    adops_legend = (
        '<span class="opc-s ok-i">작동</span> 지금 데이터로 계산된 것 · '
        '<span class="opc-s wait-i">대기</span> 계산식은 있는데 <b>재료가 없는 것</b>'
        + (' · <span class="opc-s unv-i">미검증</span> 데이터를 받을 '
           '<b>통로 자체가 확인 안 된 것</b>' if _n미검 else ""))
    adops_removed = "".join(
        f'<li><b>{E(t)}</b></li>' for _n, t in adops.REMOVED)
    adops_limits = "<br>".join("· " + x for x in adops.limits())

    # 🔴 자동 갱신 체크박스는 **서버가 실제로 아는 작업**으로 만든다 (2026-08-26).
    #    손으로 적어 뒀더니 «계절» 이 남아서, 체크하면 서버가 "모르는 작업"
    #    으로 400 을 냈다. 화면과 서버가 각자 목록을 들면 반드시 어긋난다.
    try:
        import serve as _srv
        _tasks = list(_srv.TASKS.items())
    except Exception:                                   # noqa: BLE001
        _tasks = []
    sched_boxes = "".join(
        f'<label title="{E(v["why"])}"><input type="checkbox" class="scT" '
        f'value="{E(k)}"> {E(v["name"])}</label>' for k, v in _tasks)

    # 🔴 「오늘 이것만 하시면 됩니다」 카드는 없앴다 (2026-08-26, 사무소 지적).
    #
    #    두 가지가 문제였다.
    #    ① `<main>` 바로 아래에 있어 **어떤 섹션에도 속하지 않았다.** 그래서
    #       탭을 바꿔도 안 숨겨지고 **모든 탭에 계속 따라다녔다.**
    #    ② 「오늘」 탭을 지웠을 때 이 카드도 같이 지웠어야 했는데 남았다 —
    #       #034("섹션을 지울 때 네 곳을 함께 볼 것")를 적어 놓고도 또 놓쳤다.
    #       그 네 곳에 **"섹션 밖에 떠 있는 조각"** 이 빠져 있었다.
    #
    #    `content.today_one_thing()` 은 그대로 둔다. 되살릴 때 쓴다.

    # ── 화면에서 뺀 기능들의 계산 (2026-08-26 제거) ────────────────────
    #    12 전략 축 크기 · 13 부위별 글감 공백 · 14 계절 캘린더
    #    사무소와 상의해 화면을 7개 기능으로 줄이면서 세 섹션을 뺐다.
    #    계산 코드도 함께 지운다 — 쓰지 않는 계산이 남아 있으면 다음 사람이
    #    "왜 이걸 구하지?"에서 멈춘다. 되살릴 때는 git 이력에서 꺼낸다.
    #    ⚠️ 모듈(`chiyu/axes.py`·`season.py`·`vocabmine.py`)과 수집 스크립트는
    #       그대로 둔다. 데이터는 계속 만들 수 있고, 화면만 빠진 것이다.

    # ── 고객 표현 ───────────────────────────────────────────────────

    # ── 대형 키워드 블로그 빈틈 ──────────────────────────────────────
    bigtbl = segments.big_head_table(rec, sup.get("big_docs", {}))
    big_rows = "".join(
        f'<tr><td><b>{E(str(r["키워드"]))}</b></td>'
        f'<td class="n">{vol_cell(r)}</td>'
        f'<td class="n">{fmt(r["블로그문서수"])}</td>'
        f'<td><span class="chip {"s" if str(r["블로그판정"]).startswith("1") else "b" if str(r["블로그판정"]).startswith("2") else "r"}">'
        f'{E(str(r["블로그판정"])[2:])}</span></td>'
        f'<td class="n">{fmt(r["예상CPC"])}원</td></tr>'
        for _, r in bigtbl.iterrows()) if not bigtbl.empty else ""

    # ── 지식iN 상단 노출 (sort=sim) ──────────────────────────────────
    # ── 지난 글 순위 ────────────────────────────────────────────────
    # 네이버는 블로그 통계 API 를 제공하지 않아 조회수는 원리적으로 못 본다.
    # 대신 '검색 결과 몇 위인가'는 검색 API 로 알 수 있고, 조회수보다
    # 행동에 가깝다 — 안 보이면 그 글을 고치면 되기 때문이다.
    ranks = sorted(sup.get("ranks", []),
                   key=lambda x: (x.get("rank") is None, x.get("rank") or 9999))
    # 🔴 구간 기준은 `content` 한 곳에서만 온다 (2026-08-27). 전에는 화면과
    #    `collect_support.py` 가 «10위 / 100위» 를 각자 적어 뒀다. 한쪽만 고치면
    #    터미널과 화면이 다른 건수를 말하는데, **어느 쪽이 맞는지 알 수 없다.**
    _b = content.rank_bucket
    rank_top = [r for r in ranks if _b(r.get("rank")) == "top"]
    rank_mid = [r for r in ranks if _b(r.get("rank")) == "mid"]
    rank_low = [r for r in ranks if _b(r.get("rank")) == "lost"]

    def rank_row(r):
        n = r.get("rank")
        if _b(n) == "top":
            mark, cls, todo = f"{n}위", "s", "잘 되고 있습니다 — 같은 방식으로 더"
        elif _b(n) == "mid":
            mark, cls, todo = f"{n}위", "b", "제목·본문 보강하면 1페이지 가능"
        else:
            mark, cls, todo = (f"{n}위" if n else "500위 밖"), "r", "새 글보다 이 글을 고치는 게 빠릅니다"
        return (f'<tr><td><span class="chip {cls}">{mark}</span></td>'
                f'<td><a href="{E(r["link"])}" target="_blank" rel="noopener">{E(r["t"])}</a><br>'
                f'<span class="muted">검색어: {E(r["q"])}</span></td>'
                f'<td class="n">{int(r.get("total",0)):,}</td>'
                f'<td class="muted">{todo}</td></tr>')

    rank_rows = "".join(rank_row(r) for r in ranks)

    # 상병별 승인 건수 — 통계 인용문에 쓴다
    approv = {}
    for key, label, pat in [("난청", "소음성 난청", "난청"), ("중피종", "악성중피종", "중피종"),
                            ("진폐", "진폐증", "진폐"), ("회전근개", "회전근개 손상", "회전근개"),
                            ("추간판", "추간판탈출증(디스크)", "추간판"), ("뇌경색", "뇌경색", "뇌경색"),
                            ("뇌출혈", "뇌출혈", "뇌내출혈"), ("우울", "우울증", "우울")]:
        n = int(ap["세부상병명"].astype(str).str.contains(pat, na=False).sum())
        if n:
            approv[key] = (n, label)

    CHIP = {"S": "s", "A": "a", "B": "b"}

    cards = []
    for n, (_, r) in enumerate(gold.iterrows(), 1):
        kw = str(r["키워드"])
        intent = INTENT_HELP.get(str(r.get("검색의도", "")), ("", ""))
        done = covered.get(kw, False)
        badge = ('<span class="done">이미 쓰신 주제 — 새로 쓰기보다 기존 글 보강을 권합니다</span>'
                 if done else "")
        kind = drafts.classify(r)
        dz = str(r.get("매칭질병") or "").replace("nan", "")
        job = str(r.get("매칭직종") or "").replace("nan", "")
        # `질병?` 은 사전에 없지만 상병으로 추정한 것. 주제는 검색어에서 뽑는다.
        추정 = kind == "질병?"
        subj = dz or job or (drafts._strip_topic(kw) if 추정
                             else subject_of(kw, kind))
        tl = "".join(
            f'<div class="tl"><span class="tl-k">{E(k)}</span>'
            f'<span class="tl-v" data-copy="{E(v)}">{E(v)}</span>'
            f'<button class="mini" data-copy="{E(v)}" aria-label="복사">복사</button></div>'
            for k, v in titles_by_kind(r, kind, subj))
        # ⑬ 목차만 주면 여전히 백지에서 시작한다. 소제목마다 3~4문장을 함께 낸다.
        #
        # 🔴 유형을 먼저 가른다 (2026-08-21). 질병·직종이 매칭되지 않으면 **키워드
        #    자체를 질병처럼** 써서 "일산노무사가 산재로 인정되려면…" 같은 문장이
        #    나왔다. 글감 12개 중 4개가 이랬다. 법률 콘텐츠에서는 특히 위험하다.
        rows = drafts.body_draft_by_kind(kind, subj,
                                         outline(r) if kind in ("질병", "질병?", "직종")
                                         else drafts.OUTLINES.get(kind, []))
        ol = "".join(
            f'<li>{E(d["소제목"])}'
            f'<p class="quote" data-copy="{E(d["본문"])}" '
            f'style="margin:.4em 0 0;font-size:12.5px">{E(d["본문"])}</p>'
            f'<button class="mini" data-copy="{E(d["본문"])}" aria-label="복사">복사</button></li>'
            for d in rows)
        if 추정 and rows:
            # 추측이면 **추측이라고 말한다.** 사전에 없는 말이라 문단이 덜 맞을 수 있다.
            ol = ('<li class="muted" style="list-style:none;margin-left:-16px">'
                  f'⚠️ <b>{E(subj)}</b> 은(는) 질병 사전에 없는 말이라 '
                  '<b>상병명으로 추정</b>해 초안을 만들었습니다. '
                  '표현이 어색하면 고쳐 쓰세요.</li>') + ol
        if not rows:
            # 유형을 못 가른 경우. **틀린 초안보다 없는 초안이 낫다.**
            ol = ('<li class="muted">이 검색어는 질병·직종·지역·수수료·제도 어디에도 '
                  '맞지 않아 <b>본문 초안을 만들지 않았습니다.</b> 제목만 참고하세요.</li>')
        cl = "".join(f"<li>{x}</li>" for x in checklist(r))
        sq = stat_quote(r, approv)
        sq_html = (f'<div class="blk"><span class="blk-l">글에 넣으면 좋은 통계 (그대로 인용 가능)</span>'
                   f'<p class="quote" data-copy="{E(sq)}">{E(sq)}</p></div>' if sq else "")
        숨김 = ' hidden' if n > 골드_핵심수 else ''
        cards.append(f"""<details class="card{' is-done' if done else ''}{숨김 and ' xtra'}"{숨김}>
  <summary class="card-h"><span class="rank">{n}</span><h3>{E(kw)}</h3>
    <span class="chip {CHIP.get(str(r.get('추천등급','')),'c')}">{E(str(r.get('추천등급','')))}</span>{badge}
    <span class="card-open">초안 보기</span></summary>
  <div class="card-b">
    <div class="blk"><span class="blk-l">제목 초안 — 마음에 드는 걸 고르세요</span>{tl}</div>
    <div class="blk"><span class="blk-l">이런 순서로 쓰시면 됩니다 — 본문 초안 포함</span><ol class="ol">{ol}</ol><p class="muted" style="font-size:11px">문단은 <b>초안</b>입니다. 사무소 사례와 표현으로 고쳐 쓰시면 됩니다.</p></div>
    <div class="blk"><span class="blk-l">쓰실 때 꼭 지킬 것</span><ul class="ck">{cl}</ul></div>
    {sq_html}
    <div class="blk"><span class="blk-l">왜 이걸 추천하나</span><p>{why(r)}</p></div>
    <div class="blk"><span class="blk-l">누가 검색하나</span>
      <p><b>{E(who(r))}</b><br><span class="muted">{E(intent[1])}</span></p></div>
  </div>
</details>""")
    남은카드 = max(len(cards) - 골드_핵심수, 0)
    cards_html = "".join(cards) + (
        f'<p class="morep"><button type="button" class="btn morebtn" '
        f'data-n="{남은카드}" data-what="글감" data-sel=".card.xtra">'
        f'글감 <b>{남은카드}개</b> 더 보기 ▾</button></p>' if 남은카드 else "")

    def lst(d, n=40):
        return [{"k": str(r["키워드"]), "v": int(r["총검색량"]),
                 "g": str(r.get("추천등급", "")), "i": str(r.get("검색의도", ""))[2:] or "-"}
                for _, r in d.nlargest(n, "총검색량").iterrows()]

    pts = [{"k": str(r["키워드"]), "v": int(r["총검색량"]),
            "c": int(r["예상CPC"]) if pd.notna(r.get("예상CPC")) else None,
            "b": int(r["블로그문서수"]) if pd.notna(r.get("블로그문서수")) else None,
            "q": str(r.get("사분면", ""))[:1], "g": str(r.get("추천등급", ""))}
           for i, r in rec.iterrows()]
    pts_map = {str(i): p for (i, _), p in zip(rec.iterrows(), pts)}

    # ── 운영 패널 (12기능) ─────────────────────────────────────────────
    #
    # 조각 생성은 `chiyu/opspanel.py` 가 한다. 이 파일이 이미 1,600줄이라
    # 여기에 다시 500줄을 붙이면 찾기가 더 어려워진다.
    #
    # `has_form` / `has_consult_log` 는 **측정 체계가 갖춰졌는가**다.
    # 지금은 둘 다 없다 — 폼 전환 스크립트도, 상담기록지(T-01)도 시작 전이다.
    # 이 값이 False 인 동안 예산 사다리는 0단계에서 올라가지 않는다.
    # 값이 생기면 여기만 바꾸면 된다.
    # 채널 배정은 **블로그 문서수가 있는 표**로 한다. 괴리 지표는 추천표와
    # 롱테일에만 붙으므로(`pipeline.run`), 전체 3만 개로 배정하면 판단불가만
    # 잔뜩 나온다. 미공개 롱테일은 반대로 넓은 표에서 캐야 하므로 둘을 나눠 준다.
    routing = pd.concat([rec, lt], ignore_index=True).drop_duplicates(subset="키워드")
    ops = opspanel.build_all(full, routing=routing,
                             has_form=False, has_consult_log=False, pick=pick,
                             adcopy_fn=adcopy_html)
    ops_hidden = ops["hidden"]
    limit_copy = "<br>".join("· " + E(x) for x in adcopy.limits())
    from chiyu import adpush as _ap
    adcopy_cap = f"{_ap.bid_ceiling():,}"

    # 광고 탭의 표를 **면마다 한 벌씩** 찍는다. 틀은 `ads_face` 하나뿐이라
    # 두 면이 어긋날 수 없다.
    ads_faces = "".join(ads_face(Face(VIEWS[d], PICKS[d], limit_copy, adcopy_cap))
                        for d in devsplit.DEVICES)

    # 🔴 문서 머리를 반드시 붙인다 (2026-08-23).
    #
    #    전에는 `<title>` 로 바로 시작했다. 파일 자체는 UTF-8 인데
    #    **문서 안에 그 사실을 적어두지 않았으므로**, 브라우저가 인코딩을 추측한다.
    #    `serve.py` 는 `text/html; charset=utf-8` 헤더를 붙여서 멀쩡했지만,
    #      · 파일을 더블클릭해서 열면            → 한글이 전부 깨진다
    #      · 다른 서버(python -m http.server)로 열면 → 깨진다
    #    이 대시보드는 **"지금은 파일로 열려 있습니다"** 안내를 스스로 갖고 있다.
    #    즉 파일로 여는 것은 예외가 아니라 **의도된 경로**인데 그 경로가 깨져 있었다.
    #
    #    헤더에 의존하지 않고 문서가 스스로를 설명하게 한다.
    #    `lang="ko"` 는 스크린리더와 자동 번역이 언어를 오판하지 않게 한다.
    return f"""<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>치유 마케팅 대시보드</title>
<style>
:root{{--paper:#F7F8F7;--surface:#FFF;--surface-2:#EFF2F0;--ink:#1A1F1D;--ink-muted:#5E6763;
--ink-faint:#8B938E;--rule:#DDE1DE;--rule-soft:#E8EBE9;--accent:#1F5D4C;--accent-bg:#E4EFEA;
--alert:#A03A28;--alert-bg:#F6E7E3;--warn:#8A6218;--warn-bg:#F5EDDC;
--f:-apple-system,BlinkMacSystemFont,"Segoe UI","Malgun Gothic","Apple SD Gothic Neo","Noto Sans KR",sans-serif;
--m:"Consolas","D2Coding",ui-monospace,monospace}}
@media(prefers-color-scheme:dark){{:root:not([data-theme="light"]){{--paper:#141816;--surface:#1B211E;
--surface-2:#232A26;--ink:#E8EBE9;--ink-muted:#A3ADA7;--ink-faint:#77817B;--rule:#2E3733;
--rule-soft:#262E2A;--accent:#6FBFA4;--accent-bg:#1C302A;--alert:#E08B78;--alert-bg:#33211D;
--warn:#D9AF62;--warn-bg:#2E2718}}}}
:root[data-theme="dark"]{{--paper:#141816;--surface:#1B211E;--surface-2:#232A26;--ink:#E8EBE9;
--ink-muted:#A3ADA7;--ink-faint:#77817B;--rule:#2E3733;--rule-soft:#262E2A;--accent:#6FBFA4;
--accent-bg:#1C302A;--alert:#E08B78;--alert-bg:#33211D;--warn:#D9AF62;--warn-bg:#2E2718}}
*{{box-sizing:border-box}}
body{{margin:0;background:var(--paper);color:var(--ink);font-family:var(--f);font-size:15px;
line-height:1.72;word-break:keep-all;-webkit-font-smoothing:antialiased}}
.wrap{{max-width:1240px;margin:0 auto;padding:32px 20px 80px}}

/* ── 기능별 좌측 내비 ──────────────────────────────────────────────
   왜 탭인가. 섹션이 15개라 스크롤로 찾으면 매번 전부 훑어야 했다.
   노무사가 하루에 쓰는 시간은 10분 남짓이고, 그때 필요한 것은 보통 한 그룹뿐이다.
   그래서 **그 그룹만 보이게** 한다. 나머지는 숨긴다. */
/* 위 = 분류(글쓰기·지식iN·광고), 왼쪽 = 그 분류의 기능 목록 */
.topnav{{display:flex;gap:4px;margin:22px 0 0;padding-bottom:10px;
border-bottom:1px solid var(--rule);flex-wrap:wrap}}
.topnav .nav{{width:auto;padding:8px 15px;font-size:14.5px}}
.shell{{display:grid;grid-template-columns:212px minmax(0,1fr);gap:30px;margin-top:20px;
align-items:start}}
.shell.nosec{{grid-template-columns:minmax(0,1fr)}}
.snav{{display:block;width:100%;font:inherit;font-size:13px;line-height:1.45;
padding:7px 10px;border:0;border-left:2px solid transparent;border-radius:0 6px 6px 0;
background:transparent;color:var(--ink-muted);cursor:pointer;text-align:left;
transition:background .12s,color .12s,border-color .12s}}
.snav:hover{{background:var(--surface-2);color:var(--ink)}}
.snav[aria-current="true"]{{background:var(--accent-bg);color:var(--accent);
font-weight:700;border-left-color:var(--accent)}}
.snav-n{{font-family:var(--m);font-size:10px;color:var(--ink-faint);margin-right:5px}}
.snav-all{{font-weight:700;color:var(--ink);border-bottom:1px solid var(--rule-soft);
border-radius:0;margin-bottom:4px;padding-bottom:9px}}
.snav-c{{font-family:var(--m);font-size:10px;color:var(--ink-faint);margin-left:4px}}
.snav[aria-current="true"] .snav-n{{color:var(--accent)}}
.side-h{{font-size:10.5px;font-family:var(--m);letter-spacing:.1em;color:var(--ink-faint);
padding:0 10px 6px;text-transform:uppercase}}
.side{{position:sticky;top:20px;display:flex;flex-direction:column;gap:2px;
max-height:calc(100vh - 40px);overflow:auto;padding-right:4px}}
.nav{{display:flex;align-items:center;gap:9px;width:100%;font:inherit;font-size:14px;
padding:9px 11px;border:0;border-radius:9px;background:transparent;color:var(--ink-muted);
cursor:pointer;text-align:left;transition:background .12s,color .12s}}
.nav:hover{{background:var(--surface-2);color:var(--ink)}}
.nav[aria-current="true"]{{background:var(--accent-bg);color:var(--accent);font-weight:700}}
.nav:focus-visible{{outline:2px solid var(--accent);outline-offset:1px}}
.nav-i{{font-family:var(--m);font-size:12px;width:15px;text-align:center;flex:none;opacity:.75}}
.nav-n{{margin-left:auto;font-family:var(--m);font-size:10.5px;color:var(--ink-faint);
font-weight:400;letter-spacing:.02em}}
.nav[aria-current="true"] .nav-n{{color:var(--accent);opacity:.7}}
.nav-sp{{flex:1;min-height:14px}}
.nav-b{{border-top:1px solid var(--rule-soft);border-radius:0 0 9px 9px;margin-top:6px;padding-top:12px}}
/* 「전체 보기」 순서를 중요도에 맞추려고 flex 로 둔다 (order 로 재배치).
   DOM 을 옮기면 f-string 템플릿이 얽히므로 CSS 로 푼다. */
.main{{min-width:0;display:flex;flex-direction:column}}
.main>section:first-of-type{{margin-top:0}}
/* 좁은 화면에서는 가로 스크롤 탭으로 내려간다 */
@media(max-width:860px){{
  .shell{{grid-template-columns:1fr;gap:14px}}
  .topnav{{overflow-x:auto;flex-wrap:nowrap;position:sticky;top:0;z-index:21;
  background:var(--paper);margin-top:0;padding-top:8px}}
  .side{{position:sticky;top:47px;z-index:20;flex-direction:row;overflow-x:auto;
  background:var(--paper);border-bottom:1px solid var(--rule);padding:6px 0;max-height:none}}
  .snav{{white-space:nowrap;border-left:0;border-bottom:2px solid transparent;
  border-radius:6px 6px 0 0;padding:6px 10px}}
  .snav[aria-current="true"]{{border-left:0;border-bottom-color:var(--accent)}}
  .side-h{{display:none}}
  .nav{{white-space:nowrap;padding:7px 12px}}
}}
h1{{font-size:clamp(23px,4vw,31px);line-height:1.25;letter-spacing:-.02em;margin:0 0 8px;text-wrap:balance}}
h2{{font-size:19px;margin:0 0 6px;padding-bottom:9px;border-bottom:1px solid var(--rule);
display:flex;align-items:baseline;gap:9px;flex-wrap:wrap}}
h2 .num{{font-family:var(--m);font-size:13px;color:var(--accent)}}
h3{{font-size:16px;margin:0}}
p{{margin:0 0 12px;max-width:72ch}}
section{{margin-top:42px}}
.eyebrow{{font-family:var(--m);font-size:11px;letter-spacing:.13em;text-transform:uppercase;color:var(--accent);margin:0 0 11px}}
.meta{{font-family:var(--m);font-size:11.5px;color:var(--ink-faint);margin:0}}
.stats{{display:grid;grid-template-columns:repeat(auto-fit,minmax(146px,1fr));gap:1px;
background:var(--rule);border:1px solid var(--rule);margin:24px 0 0}}
.stat{{background:var(--surface);padding:13px 15px;border:0;text-align:left;font:inherit;
cursor:pointer;color:inherit;transition:background .12s}}
.stat:hover,.stat:focus-visible{{background:var(--accent-bg)}}
.stat .v{{font-family:var(--m);font-size:25px;font-weight:600;display:block;
font-variant-numeric:tabular-nums;line-height:1.1}}
.stat.hero .v{{color:var(--accent)}}
.stat .k{{font-size:11.5px;color:var(--ink-muted);margin-top:4px;display:block;line-height:1.4}}
.stat .more{{font-size:10.5px;color:var(--accent);margin-top:5px;display:block}}
dialog{{border:1px solid var(--rule);border-radius:4px;padding:0;max-width:min(680px,92vw);
width:100%;background:var(--surface);color:var(--ink)}}
dialog::backdrop{{background:rgba(0,0,0,.42)}}
.dlg-h{{padding:16px 20px;border-bottom:1px solid var(--rule);display:flex;
justify-content:space-between;align-items:flex-start;gap:12px}}
.dlg-h h3{{font-size:16px;margin:0 0 3px}}
.dlg-h p{{margin:0;font-size:12.5px;color:var(--ink-muted)}}
.dlg-b{{max-height:60vh;overflow:auto}}
.x{{background:none;border:0;font-size:22px;line-height:1;cursor:pointer;color:var(--ink-muted);padding:0 4px}}
.cards{{display:grid;gap:14px}}
.card{{border:1px solid var(--rule);background:var(--surface);border-left:3px solid var(--accent)}}
details.card>summary{{cursor:pointer;list-style:none;user-select:none}}
details.card>summary::-webkit-details-marker{{display:none}}
details.card>summary:hover{{background:var(--surface-2)}}
details.card>summary:focus-visible{{outline:2px solid var(--accent);outline-offset:-2px}}
.card-open{{margin-left:auto;font-family:var(--m);font-size:11.5px;color:var(--accent);white-space:nowrap}}
details.card[open]>summary .card-open::after{{content:" ▲"}}
details.card:not([open])>summary .card-open::after{{content:" ▼"}}
.card-h{{display:flex;align-items:center;gap:10px;padding:13px 17px;border-bottom:1px solid var(--rule-soft);flex-wrap:wrap}}
.rank{{font-family:var(--m);font-size:12px;font-weight:700;background:var(--accent);color:#fff;
width:22px;height:22px;border-radius:50%;display:grid;place-items:center;flex:none}}
.card-b{{padding:14px 17px;display:grid;gap:13px}}
.blk-l{{display:block;font-size:11px;font-weight:700;letter-spacing:.04em;color:var(--accent);margin-bottom:4px}}
.blk p{{margin:0;font-size:14px}}
.draft{{background:var(--accent-bg);padding:10px 13px;border-radius:3px;font-weight:600;font-size:14.5px!important}}
.tw{{overflow-x:auto;border:1px solid var(--rule);background:var(--surface);margin:0 0 16px}}
th.ckc,td.ckc{{width:34px;text-align:center;padding-left:8px;padding-right:6px}}
.morep{{margin:-10px 0 16px;text-align:center}}
/* 광고 문구 초안 — 검색어 500개 넘게 붙으므로 인라인 스타일을 쓰지 않는다.
   같은 style 속성이 블록마다 반복되면 그것만으로 수백 KB 가 된다. */
/* 기기별 진입가 배지 (#19) — 검색어 500개 넘게 붙으므로 클래스로만 칠한다.
   판단을 바꿀 때만 나온다(무관·무시는 안 붙는다). 안 그러면 소음이다. */
.dv{{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:2px;
font-size:10.5px;font-weight:700;background:var(--surface-2);color:var(--ink-muted);
vertical-align:middle;white-space:nowrap;cursor:help}}
.dv.op{{background:var(--accent-bg);color:var(--accent)}}
/* 진입가 칸의 기기별 두 줄. 521행에 붙으므로 인라인 스타일을 쓰지 않는다. */
.dvs{{font-size:11.5px;color:var(--ink-muted);white-space:nowrap}}
.dvs.win{{color:var(--ink);font-weight:700}}
.dvh{{font-size:10px;font-weight:400;color:var(--ink-faint)}}
/* 기기 면 표시. 고르개(.devbar/.dvb)는 좌측 탭이 대신하게 되면서 지웠다
   (2026-08-27) — 화면에서 뺀 것의 CSS 를 남겨 두면 다음 사람이 찾는다. */
#devMsg{{font-size:11.5px}}
#devFace{{color:var(--accent)}}
/* 광고 관리 카드 — 상태(작동·대기·미검증)를 왼쪽 띠로 구분한다.
   대기·미검증도 «숨기지 않고» 띄우기 때문에 한눈에 갈려야 한다. */
.opw{{display:grid;gap:14px;margin:0 0 16px}}
.rml{{margin:.4em 0 .8em;padding-left:1.2em;font-size:13px;color:var(--ink-muted)}}
.rml li{{margin:.2em 0}}
.opc{{border:1px solid var(--rule);border-left:3px solid var(--rule);
background:var(--surface);padding:14px 16px 8px}}
.opc.ok{{border-left-color:var(--accent)}}
.opc.wait{{border-left-color:var(--ink-faint)}}
.opc.unv{{border-left-color:var(--warn);background:var(--warn-bg)}}
.opc-h{{display:flex;align-items:center;gap:9px;margin-bottom:6px}}
.opc-h h3{{margin:0;font-size:15px;flex:1}}
.opc-s{{font-size:10.5px;font-weight:700;padding:2px 8px;border-radius:2px;
background:var(--surface-2);color:var(--ink-muted);white-space:nowrap}}
.opc.ok .opc-s,.ok-i{{background:var(--accent-bg);color:var(--accent)}}
.opc.unv .opc-s,.unv-i{{background:var(--warn-bg);color:var(--warn);
box-shadow:inset 0 0 0 1px var(--warn)}}
.wait-i{{background:var(--surface-2);color:var(--ink-muted)}}
.opc-l{{margin:0 0 10px;font-size:13.5px;line-height:1.6}}
.opc .tw{{margin-bottom:10px}}
.opc .box{{margin:0 0 10px}}
.opc .muted{{font-size:11.5px}}
.d.up{{color:var(--accent);font-weight:700}}
.d.down{{color:var(--alert);font-weight:700}}
.acd{{margin-top:6px}}
.acd>summary{{cursor:pointer;font-size:11.5px}}
.acl{{color:var(--ink-muted);font-size:11px;margin:.4em 0 .2em}}
.cpk{{margin-right:5px;vertical-align:middle}}
/* 성과 KPI — 40-30-20-10 규칙의 «30%» 자리. 셋만 둔다. */
.kpis{{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));
gap:1px;background:var(--rule);border:1px solid var(--rule);margin:0 0 10px}}
.kpi{{background:var(--surface);padding:15px 17px;display:flex;flex-direction:column;gap:3px}}
.kpi-k{{font-size:11.5px;color:var(--ink-muted);font-weight:600}}
.kpi-v{{font-size:23px;font-weight:700;letter-spacing:-.02em;
font-variant-numeric:tabular-nums;line-height:1.2}}
.kpi-d{{font-size:11px;color:var(--ink-faint)}}
.tabs-sm{{display:flex;gap:4px;margin:0 0 10px}}
.tbtn{{font-size:12.5px;padding:5px 14px;background:var(--surface);
color:var(--ink-muted)}}
.tbtn[aria-current="true"]{{background:var(--accent);color:#fff;
border-color:var(--accent);font-weight:700}}
.acw{{color:var(--alert);font-size:11px}}
.aco{{color:var(--warn);font-size:11px;margin:.2em 0}}
.morebtn{{font-size:12.5px;padding:5px 14px}}
tr.xtra[hidden]{{display:none}}
td.ckc .muted{{cursor:help}}
/* 고른 것을 알려 주는 떠 있는 막대. 표가 아래쪽 섹션에 있어도 보인다. */
/* 「고른 검색어」 상단 고정 독 (2026-08-28).
   `.main` 안의 첫 조각으로 두고 `order:-1` 로 늘 맨 위에 세운다 —
   `.main` 이 flex 라 섹션들은 `buildSecNav` 가 `order` 를 0부터 매긴다.
   본문이 길어져도 화면을 다 먹지 않게 높이를 잘라 두고 안에서 스크롤한다. */
/* 성과 차트. 색은 하나(--accent)뿐이라 색맹 대비를 따질 것이 없고, 항목은
   막대 옆 글자로 구분된다. 표는 차트 아래 그대로 남는다. */
.pgrid{{display:flex;flex-wrap:wrap;gap:14px 22px;margin:0 0 14px}}
/* 🔴 **폭 상한을 건다** (2026-08-30 화면에서 확인). `flex:1 1` 만 두면 줄이
   바뀌면서 혼자 남은 차트가 컨테이너 전체로 늘어난다 — 「클릭당 비용」이
   240px 자리에서 **958px 로 4배** 커져 글자가 제목만 해졌다. SVG 는
   `viewBox` 로 통째로 확대되므로 글자 크기도 같이 커진다. */
.pfig{{margin:0;flex:1 1 420px;min-width:280px;max-width:620px}}
.pfig.sm{{flex:1 1 190px;min-width:190px;max-width:300px}}
.pfig>figcaption{{font-size:12px;font-weight:700;margin:0 0 4px}}
.pchart{{width:100%;height:auto;display:block;overflow:visible}}
.ptick{{font-size:10.5px;fill:var(--ink-faint);font-family:var(--m)}}
.paxis{{font-size:10.5px;fill:var(--ink-faint)}}
.pval{{font-size:11px;fill:var(--ink-muted);font-family:var(--m)}}
.plast{{font-size:11.5px;font-weight:700;fill:var(--accent);font-family:var(--m)}}
#demoBar{{order:-3;margin:0 0 16px}}
/* 면 고르개 — 늘 떠 있어야 한다. 섹션 안에 두면 «이 기능만 보기» 에 숨는다. */
#faceBar{{order:-2;position:sticky;top:0;z-index:29;display:flex;gap:10px;
align-items:center;flex-wrap:wrap;margin:0 0 16px;padding:8px 13px;
background:var(--surface);border:1px solid var(--rule);
box-shadow:0 4px 12px rgba(0,0,0,.07)}}
#faceBar[hidden]{{display:none}}
.fb-l{{font-size:12.5px;font-weight:700}}
.fb-n{{font-size:11.5px;color:var(--ink-muted)}}
#faceBar .devsw{{margin:0}}
@media (max-width:900px){{#faceBar{{top:94px;z-index:19}}}}
@media print{{#faceBar{{display:none}}}}
#demoBar[hidden]{{display:none}}
#pauseDock{{order:-1;position:sticky;top:0;z-index:28;margin:0 0 16px;
background:var(--surface);border:1px solid var(--accent);
box-shadow:0 6px 18px rgba(0,0,0,.10)}}
#pauseDock[hidden]{{display:none}}
#pauseDock .pk-body{{padding:12px 14px}}
@media (max-width:900px){{#pauseDock{{top:94px;z-index:19}}}}
#pickDock{{order:-1;position:sticky;top:0;z-index:30;margin:0 0 18px;
background:var(--surface);border:1px solid var(--accent);
box-shadow:0 6px 18px rgba(0,0,0,.10)}}
#pickDock[hidden]{{display:none}}
.pd-h{{display:flex;align-items:center;gap:9px;padding:7px 13px;
background:var(--accent);color:#fff;font-size:12.5px}}
.pd-h b{{font-size:13px}}
.pd-h .muted{{color:rgba(255,255,255,.82);flex:1}}
.pd-h button{{font:inherit;font-size:11.5px;padding:3px 10px;cursor:pointer;
border:1px solid rgba(255,255,255,.75);background:transparent;color:#fff;border-radius:2px}}
.pd-h button:hover{{background:#fff;color:var(--accent)}}
/* 🔴 늘 떠 있는 자리라 **키가 작아야 한다.** 처음엔 512px 이 돼서 화면
   절반을 먹고 정작 표를 가렸다. 목록 칸을 줄이고 참고문은 접어 뒀다.
   지우지는 않는다 — 한계·상한 설명은 남겨야 한다(설계 원칙 2). */
#pdBody{{max-height:44vh;overflow:auto}}
#pickDock #pkText{{max-height:92px;min-height:56px}}
#pickDock .pk-body{{padding:11px 13px}}
#pickDock .pk-guide{{margin:0 0 7px;font-size:12.5px}}
.pk-note>summary{{cursor:pointer;font-size:11.5px;color:var(--ink-muted);
margin-top:9px;list-style:none}}
.pk-note>summary::-webkit-details-marker{{display:none}}
.pk-note>summary::before{{content:"▸ "}}
.pk-note[open]>summary::before{{content:"▾ "}}
/* 성과·광고 관리 탭에서 면을 바꾸는 작은 스위치. 광고 탭은 좌측 탭이 대신한다. */
.devsw{{display:flex;gap:7px;margin:12px 0 0}}
.devsw button{{font:inherit;font-size:12px;padding:5px 13px;cursor:pointer;
border:1px solid var(--rule);background:var(--surface);color:var(--ink-muted);border-radius:2px}}
.devsw button:hover{{border-color:var(--accent);color:var(--accent)}}
.devsw button[aria-current="true"]{{background:var(--accent);border-color:var(--accent);
color:#fff;font-weight:700}}
#pdBody .picker{{border:0;margin:0}}
#pickDock .pk-sum>div{{padding:9px 12px}}
#pickDock .pk-v{{font-size:18px}}
@media print{{#pickDock{{position:static;box-shadow:none}}}}
/* 좁은 화면에서는 위에 붙은 탭 두 줄(분류·기능) 아래로 내려 붙는다. */
@media (max-width:900px){{#pickDock{{top:94px;z-index:19}}}}
table{{border-collapse:collapse;width:100%;min-width:440px;font-size:13.5px;font-variant-numeric:tabular-nums}}
th,td{{text-align:left;padding:8px 14px;border-bottom:1px solid var(--rule-soft)}}
thead th{{background:var(--surface-2);font-size:11.5px;font-weight:700;color:var(--ink-muted);
position:sticky;top:0}}
tbody tr:hover{{background:var(--surface-2)}}
td.n,th.n{{text-align:right;font-family:var(--m);font-size:12.5px;white-space:nowrap}}
td.strong{{font-weight:700;color:var(--alert)}}
.chip{{display:inline-block;font-family:var(--m);font-size:10.5px;font-weight:700;padding:1px 6px;border-radius:2px}}
.chip.s{{background:var(--accent);color:#fff}}.chip.a{{background:var(--accent-bg);color:var(--accent)}}
.chip.b{{background:var(--warn-bg);color:var(--warn)}}.chip.c{{background:var(--surface-2);color:var(--ink-muted)}}
.chip.r{{background:var(--alert-bg);color:var(--alert)}}
.box{{border:1px solid var(--rule);border-left:3px solid var(--ink-faint);background:var(--surface);padding:15px 19px;margin:0 0 18px}}
.box>:last-child{{margin-bottom:0}}
.box .lbl{{display:block;font-family:var(--m);font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;margin-bottom:7px;font-weight:600}}
.box.key{{border-left-color:var(--accent);background:var(--accent-bg)}}.box.key .lbl{{color:var(--accent)}}
.box.warn{{border-left-color:var(--warn);background:var(--warn-bg)}}.box.warn .lbl{{color:var(--warn)}}
.chart{{width:100%;height:auto;display:block;background:var(--surface);border:1px solid var(--rule)}}
.chart .tick{{font-size:10px;fill:var(--ink-faint);font-family:var(--m)}}
.chart .lbl{{font-size:11.5px;fill:var(--ink);font-weight:600}}
.chart .axis{{font-size:10.5px;fill:var(--ink-muted)}}
.chart .zone{{font-size:11px;font-weight:700;opacity:.85}}
.chart .cellnum{{font-size:10px;font-family:var(--m)}}
.pt{{cursor:pointer;transition:r .1s}}
.pt:hover{{stroke:var(--ink);stroke-width:2}}
.sc-wrap{{display:grid;grid-template-columns:1fr 280px;gap:14px;align-items:start}}
.sc-info{{border:1px solid var(--rule);background:var(--surface);padding:15px 17px;min-height:200px}}
.sc-info .hint{{color:var(--ink-muted);font-size:13px}}
.sc-info dt{{font-size:11px;color:var(--ink-muted);margin-top:10px}}
.sc-info dd{{margin:1px 0 0;font-family:var(--m);font-size:14px;font-weight:600}}
.sc-info h4{{margin:0 0 2px;font-size:15.5px}}
.scroll{{overflow-x:auto}}
color:var(--ink-muted);border-radius:3px;cursor:pointer}}
.bars{{display:flex;flex-direction:column;gap:6px;margin:0 0 16px}}
.bar-row{{display:grid;grid-template-columns:148px 1fr 64px;align-items:center;gap:10px;font-size:13px}}
.bar-track{{background:var(--surface-2);height:15px;border-radius:2px;overflow:hidden}}
.bar-fill{{display:block;height:100%;background:var(--accent);opacity:.78}}
.bar-row.hi .bar-fill{{background:var(--alert);opacity:.85}}
.bar-row.hi .bar-lbl{{font-weight:700;color:var(--alert)}}
.bar-val{{font-family:var(--m);font-size:12px;text-align:right;color:var(--ink-muted)}}
.muted{{color:var(--ink-muted);font-size:12.5px}}
/* 추천을 뒤집을 수 있는 사실. 미는 이유와 같은 칸에 두되 눈으로 갈리게 한다. */
.against{{color:var(--warn);font-size:11.5px;display:inline-block;margin-top:2px}}
.card.is-done{{border-left-color:var(--ink-faint);opacity:.9}}
.done{{font-size:11px;background:var(--warn-bg);color:var(--warn);padding:2px 8px;border-radius:2px;font-weight:700}}
.tl{{display:grid;grid-template-columns:52px 1fr auto;gap:9px;align-items:center;padding:7px 0;
border-bottom:1px dashed var(--rule-soft)}}
.tl:last-child{{border-bottom:0}}
.tl-k{{font-size:11px;font-weight:700;color:var(--ink-muted);text-align:center;
background:var(--surface-2);padding:2px 0;border-radius:2px}}
.tl-v{{font-size:14px;font-weight:600;line-height:1.5}}
.mini{{font:inherit;font-size:11px;padding:3px 9px;border:1px solid var(--rule);border-radius:2px;
background:var(--surface);color:var(--ink-muted);cursor:pointer;white-space:nowrap}}
.mini:hover{{background:var(--accent);color:#fff;border-color:var(--accent)}}
.ol{{margin:0;padding-left:0;list-style:none;display:grid;gap:4px}}
.ol li{{font-size:13.5px;padding:5px 11px;background:var(--surface-2);border-radius:2px}}
.ck{{margin:0;padding-left:18px;display:grid;gap:3px}}
.ck li{{font-size:13.5px}}
.quote{{background:var(--surface-2);padding:10px 13px;border-radius:3px;font-size:13.5px!important;
border-left:2px solid var(--accent)}}
a{{color:var(--accent)}}
.picker{{border:1px solid var(--rule);background:var(--surface);margin:0 0 18px}}
.pk-sum{{display:grid;grid-template-columns:repeat(3,1fr);gap:1px;background:var(--rule)}}
.pk-sum>div{{background:var(--surface-2);padding:12px 15px;text-align:center}}
.pk-v{{display:block;font-family:var(--m);font-size:21px;font-weight:700;color:var(--accent);
font-variant-numeric:tabular-nums;line-height:1.15}}
.pk-k{{display:block;font-size:11px;color:var(--ink-muted);margin-top:3px}}
.pk-body{{padding:15px 17px;border-top:1px solid var(--rule)}}
.pk-guide{{margin:0 0 9px;font-size:13.5px}}
textarea{{width:100%;font-family:var(--m);font-size:13px;line-height:1.65;padding:11px 13px;
border:1px solid var(--rule);background:var(--surface-2);color:var(--ink);border-radius:3px;resize:vertical}}
.pk-btns{{display:flex;align-items:center;gap:12px;margin-top:10px;flex-wrap:wrap}}
.btn{{font:inherit;font-size:13.5px;font-weight:700;padding:9px 20px;border:0;border-radius:3px;
background:var(--accent);color:#fff;cursor:pointer}}
.btn:hover{{opacity:.9}}
/* 운영 패널(12기능) 결정 카드용. 첫 옵션만 채운 버튼, 나머지는 테두리형. */
.btn-o{{background:transparent;color:var(--accent);
box-shadow:inset 0 0 0 1px var(--accent)}}
.opspick{{min-height:1.2em}}
.btn-sel{{outline:2px solid var(--accent);outline-offset:2px}}
/* 🔴 한 번 눌러 '장전'된 상태. 돈이 나가는 버튼만 이 상태를 거친다.
   색을 경고색으로 바꿔, 다음 클릭이 되돌릴 수 없는 동작임을 눈으로 알린다. */
.btn.armed{{background:var(--alert);animation:armedPulse 1.2s ease-in-out infinite}}
@keyframes armedPulse{{50%{{opacity:.72}}}}
@media (prefers-reduced-motion:reduce){{.btn.armed{{animation:none}}}}
.btn:focus-visible,textarea:focus-visible,.adck:focus-visible{{outline:2px solid var(--accent);outline-offset:2px}}
.pk-msg{{font-size:12.5px;color:var(--accent);font-weight:700}}
input[type=checkbox]{{width:16px;height:16px;accent-color:var(--accent);cursor:pointer}}
.todo{{display:grid;gap:9px;margin:0 0 16px}}
.todo li{{list-style:none;display:grid;grid-template-columns:22px 1fr auto;gap:11px;align-items:start;
border:1px solid var(--rule);background:var(--surface);padding:11px 15px}}
.todo b{{display:block;font-size:14.5px}}
.todo .t{{font-family:var(--m);font-size:11.5px;color:var(--ink-muted);white-space:nowrap}}
.chk{{width:16px;height:16px;margin-top:3px}}
footer{{margin-top:58px;padding-top:18px;border-top:2px solid var(--ink);font-size:12px;color:var(--ink-muted);max-width:72ch}}
@media(max-width:760px){{.sc-wrap{{grid-template-columns:1fr}}}}
@media(max-width:620px){{.wrap{{padding:24px 14px 60px}}.bar-row{{grid-template-columns:100px 1fr 54px}}}}
@media(prefers-reduced-motion:reduce){{*{{transition:none!important}}}}
</style>
</head>
<body>

<div class="wrap">
<header>
  <p class="eyebrow">노동법률사무소 치유 · 월간 마케팅 대시보드</p>
  <h1>월간 마케팅 대시보드</h1>
  <p class="meta">{date.today():%Y-%m-%d} 생성 · 네이버 검색 데이터 {fmt(len(full))}건 + 근로복지공단 산재 승인 151,753건 분석</p>
  <!-- 상단 6개 「목록 보기」 버튼은 뺐다 (2026-08-26, 사무소 결정).
       숫자만 크게 보여주고 누르면 표가 뜨는 구조인데, 정작 **그 표로 무엇을
       하라는 말이 없어서** 매번 지나치게 된다. 대부분 내용도 아래 기능들과
       겹쳤다.
       ⚠️ 다만 완전히 사라지는 것이 둘 있다 — 「지역·간판」(현수막 문구 근거)과
          「증상 검색어」(진단 전 생활어). 둘 다 엑셀 시트에는 그대로 있다:
          output/키워드발굴_*.xlsx 의 «지역·간판» · «증상유입» 시트. -->
</header>

<nav class="topnav" aria-label="분류">
  <button class="nav" data-g="write"><span class="nav-i">✎</span>글쓰기</button>
  <button class="nav" data-g="kin"><span class="nav-i">?</span>지식iN</button>
  <!-- 🔴 광고는 탭이 **둘**이다 (2026-08-27). 같은 검색어라도 PC 경매와
       모바일 경매는 «몇 번째로 살 만한가» 가 다르다 — 양쪽에 다 있는 87개의
       순위 차이가 중앙값 12계단이다. 표는 **한 벌만** 찍고 JS 가 그 기기
       순위로 다시 세운다. 두 벌 찍으면 문구 초안(광고 섹션 1,013KB 중
       857KB)까지 복제돼 HTML 이 1MB 더 붙는다. -->
  <button class="nav" data-g="ads" data-dev="mo"><span class="nav-i">₩</span>광고 · 모바일</button>
  <button class="nav" data-g="ads" data-dev="pc"><span class="nav-i">₩</span>광고 · PC</button>
  <button class="nav" data-g="perf"><span class="nav-i">◎</span>성과</button>
  <button class="nav" data-g="adops"><span class="nav-i">⚙</span>광고 관리</button>
  <button class="nav" data-g="setup"><span class="nav-i">⟳</span>데이터 갱신</button>
</nav>

<section id="refresh" data-g="setup">
  <h2>데이터 갱신</h2>
  <p class="muted">이 화면의 숫자는 <b>아래 데이터를 마지막으로 뽑은 시점</b>의 것입니다.
  버튼을 누르면 지금 다시 뽑습니다.</p>
  {dev_data_warn}
  <div class="box"><span class="lbl">「기기별 진입가」가 두 면을 만듭니다</span>
    <p>광고 탭이 <b>「광고 · 모바일」·「광고 · PC」</b> 둘로 갈려 있는데,
    그 두 면을 갈라 주는 재료가 <b>「기기별 진입가」</b> 하나입니다.
    이것이 없거나 오래되면 <b>두 면이 같아집니다</b> — 에러는 안 납니다.</p>
    <p class="muted" style="margin-bottom:0">「검색어 발굴」을 새로 돌리셨다면
    <b>「기기별 진입가」도 함께</b> 돌리세요. 새 검색어에는 기기별 값이 아직 없습니다.</p>
  </div>
  <div class="box warn"><span class="lbl">누르시기 전에</span>
    <p><b>키워드 발굴은 20분 가까이 걸립니다.</b> 네이버 API를 수천 번 부르기 때문입니다.
    누르면 아래에 <b>진행 상황이 한 줄씩</b> 나오고 버튼이 <b>「도는 중」</b>으로 바뀝니다.
    창을 닫으셔도 서버가 계속 돌립니다.</p>
    <p class="muted">「대시보드 다시 그리기」는 API를 안 써서 <b>1분 이내</b>입니다.</p></div>
  <div class="tw"><table>
    <thead><tr><th>무엇</th><th style="width:150px">마지막 갱신</th>
      <th>왜 / 얼마나 걸리나</th><th style="width:110px"></th></tr></thead>
    <tbody id="rfBody"></tbody>
  </table></div>
  <div class="pk" style="margin-top:12px">
    <div class="pk-h"><b>자동 갱신</b>
      <span class="pk-msg" id="rfMsg" role="status"></span></div>
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:8px">
      <label><input type="checkbox" id="scOn"> 매일 자동으로</label>
      <input type="time" id="scTime" style="padding:5px 8px">
      <span class="muted">에</span>
      <!-- 🔴 손으로 적지 않는다 (2026-08-26). 여기에 «계절» 이 남아 있었다 —
           갱신 목록에서 뺀 작업인데 체크박스만 살아서, 체크하면 서버가
           "모르는 작업" 으로 400 을 냈다. 서버의 TASKS 로 생성한다. -->
{sched_boxes}
      <button class="btn" id="scSave">저장</button>
    </div>
    <p class="muted" style="margin:8px 0 0">서버를 켜 둔 동안에만 돕니다.
    <b>키워드 발굴은 API 호출이 많아</b> 매일 걸지 마시고 월 1회 손으로 돌리시길 권합니다.</p>
  </div>
  <pre id="rfLog" class="muted" style="display:none;white-space:pre-wrap;font-size:11.5px;
    background:var(--paper-2,#0000000d);padding:10px;border-radius:8px;margin-top:10px;
    max-height:220px;overflow:auto"></pre>
</section>

<div id="noServer" class="box warn" style="margin:0 0 18px">
  <span class="lbl">지금은 파일로 열려 있습니다</span>
  <p>갱신 버튼과 광고 등록을 쓰시려면 <b>서버로 여셔야</b> 합니다.
  터미널에서 <b>python serve.py</b> 를 실행하세요. 브라우저가 자동으로 열립니다.</p>
</div>

<div class="shell">
<!-- 🔴 왼쪽은 **그 분류 안의 기능 목록**이다 (2026-08-26).
     전에는 왼쪽이 분류였고, 분류를 고른 뒤 원하는 기능을 찾으려면 스크롤해야 했다.
     광고 탭은 섹션이 5개에 표가 500행이라 그 스크롤이 길다.
     목록은 자바스크립트가 **화면에 실제로 있는 h2 에서** 만든다 — 여기 손으로
     적어 두면 섹션을 지웠을 때 목록만 남아 죽은 링크가 된다(#034). -->
<nav class="side" id="secnav" aria-label="기능 목록"></nav>
<main class="main">

<!-- 🔴 «고른 검색어» 는 **광고 탭에서 늘 보인다** (2026-08-28, 사무소 요청).
     전에는 섹션 하나였다. 그래서 왼쪽에서 「진입갭」 같은 다른 기능을 고르면
     **체크는 되는데 무엇을 골랐는지 보이지 않았다** — 체크칸은 모든 표에
     있는데 결과는 한 섹션에만 있었으니 앞뒤가 안 맞았다.

     🔴 그런데 이 조각은 **어떤 `<section data-g>` 에도 속하지 않는다.**
        #043 이 정확히 그 사고였다 — 섹션 밖 조각은 `applySub()` 이 못 숨겨서
        **모든 탭에 따라다닌다.** 그래서 `showGroup()` 이 광고 탭일 때만
        켜도록 **직접** 여닫는다. 여기 고칠 때 그쪽도 함께 볼 것.

     닫힘/열림은 고른 개수가 정한다 — 0개면 요약 세 칸만, 고르면 본문이 열린다. -->
<!-- 🔴 데모 띠는 **섹션 안에 두면 숨겨진다** (2026-08-28). 왼쪽에서 다른
     기능을 고르면 그 섹션만 남으므로, 「지울 수 없는 띠」가 사라졌다.
     성과 탭에 있는 동안 늘 보이도록 섹션 밖으로 뺐다.
     🔴 섹션 밖 조각이므로 `showGroup()` 이 직접 여닫는다 (#043). -->
<div id="demoBar" hidden>{perf_demo}</div>

<!-- 🔴 **면 고르개를 섹션에서 꺼냈다** (2026-08-28, 사무소 지적).
     전에는 「어느 기기 그룹을 볼까」라는 섹션 하나였다. 그런데 왼쪽에서
     기능 하나를 고르면 **그 섹션만 남으므로 고르개가 통째로 사라졌다** —
     「PC 그룹에서 손볼 것」만 보이는데 모바일로 되돌릴 방법이 화면에 없었다.
     사무소가 «왜 PC 것밖에 없냐» 고 물은 게 바로 이 상태다.

     🔴 섹션 밖 조각이므로 `showGroup()` 이 직접 여닫는다 (#043).
        여는 조건은 **탭 이름을 박지 않는다** — «이 탭에 면별 섹션이 있는데
        좌측 탭이 면을 안 고르는 경우» 로 정한다. 광고 탭은 좌측 탭
        (「광고 · 모바일」/「광고 · PC」)이 이미 그 일을 하므로 안 뜬다.
        같은 일을 두 군데서 시키면 둘이 어긋난다 (#050). -->
<div id="faceBar" hidden>
  <span class="fb-l">어느 기기 그룹으로 볼까</span>
  {dev_switch}
  <span class="fb-n">이 탭의 표와 카드가 그 그룹에 든 검색어만 봅니다 ·
  「소재 검수」·「그룹 간 예산」·「기기별 그룹 배정」은 두 면 공통입니다</span>
</div>

<!-- 🔴 성과 탭의 «내리기» 패널. 광고탭의 「고른 검색어」 독과 같은 이유로
     **섹션 밖**에 둔다 — 표가 여럿(면별·합계)이고 왼쪽에서 기능 하나를
     고르면 섹션이 하나만 남기 때문이다. 어느 표에서 체크해도 여기에 모인다.
     🔴 섹션 밖이므로 `showGroup()` 이 직접 여닫는다 (#043). -->
<div id="pauseDock" hidden>
  <div class="pd-h"><b>고른 검색어</b>
    <span class="muted" id="pfN">0개</span>
    <span class="muted" style="flex:1" id="pfMsg" role="status"></span></div>
  <div class="pk-body">
    <div class="pk-btns">
      <button class="btn" id="pfDown">내리기 (일시중지)</button>
      <button class="btn btn-o" id="pfUp">다시 켜기</button>
      <span class="muted" style="font-size:11.5px">되돌릴 수 있습니다 —
      내려도 <b>지우지 않습니다.</b></span>
    </div>
    <div id="pfOut" class="box" style="display:none;margin-top:10px"></div>
    <p class="muted" style="font-size:11.5px;margin:9px 0 0">{perf_limits_pause}</p>
  </div>
</div>

<div id="pickDock" hidden>
  <div class="pd-h">
    <b>고른 검색어</b>
    <span class="muted" id="pdFace"></span>
    <button type="button" id="pdFold" aria-expanded="true">접기 ▴</button>
  </div>
  <div id="pdBody">
<div class="picker" id="picker">
    <div class="pk-sum">
      <div><span class="pk-v" id="pkN">0</span><span class="pk-k">고른 검색어</span></div>
      <div><span class="pk-v" id="pkV">0</span><span class="pk-k">한 달에 검색하는 사람</span></div>
      <div><span class="pk-v" id="pkB">0원</span><span class="pk-k">예상 월 광고비</span></div>
    </div>
    <div class="pk-body" id="pkBody" hidden>
      <p class="pk-guide"><b>이 목록을 복사해서</b> 네이버 검색광고 관리자 →
      광고그룹 선택 → <b>[새 키워드]</b> → 붙여넣기 하시면 됩니다.</p>
      <textarea id="pkText" rows="7" readonly aria-label="복사할 키워드 목록"></textarea>
      <div class="pk-btns">
        <button class="btn" id="pkCopy">목록 복사하기</button>
        <button class="btn btn-o" id="adPlan" style="display:none">바로 등록</button>
        <button class="btn" id="cpPlan" style="display:none">고른 문구로 소재 등록</button>
        <!-- 「입찰가 상한」 입력칸은 화면에서 뺐다 (2026-08-26, 사무소 결정).
             노무사님이 매번 정할 값이 아니고, `.env` 의 CHIYU_MAX_BID 가 이미
             천장을 정한다. 화면에서 고칠 수 있게 두면 "여기서 5,000 넣었는데
             왜 3,000으로 계산되지" 같은 혼선만 생긴다 (#030).
             값은 아래 숨은 칸이 서버 상한 그대로 들고 있는다. -->
        <input type="hidden" id="adCap" value="3000">
        <!-- 🔴 **무엇을 입찰가로 걸 것인가** (2026-08-30). 지금까지는 늘
             「진입가」였는데, 실측에서 그 값이 «한 달 중 가장 비쌌던 상황» 을
             잡는 안전값이고 모바일에서는 1~2위 수준까지 올라간다는 것이
             드러났다(#069). 세 값은 서로 다른 질문의 답이므로 **고르게** 한다. -->
        <label style="font-size:12px;display:flex;align-items:center;gap:4px">
          입찰 기준
          <select id="adBasis" aria-label="무엇을 입찰가로 걸지"
                  style="font:inherit;font-size:12px;padding:4px 6px">
            <option value="진입가">진입가 — 한 달 기준 안전값</option>
            <option value="하루진입가">하루 기준 — 대체로 더 쌈</option>
            <option value="막차가">1페이지 막차가 — 평균 N위</option>
          </select>
        </label>
        <label style="font-size:12px;display:flex;align-items:center;gap:4px">
          기기
          <select id="adDev" aria-label="어느 기기 경매로 등록할지"
                  style="font:inherit;font-size:12px;padding:4px 6px">
            <option value="모바일">모바일</option>
            <option value="PC">PC</option>
          </select>
        </label>
        <label style="font-size:12px;display:flex;align-items:center;gap:4px">
          광고그룹
          <select id="adGrp" aria-label="어느 광고그룹에 넣을지"
                  style="font:inherit;font-size:12px;padding:4px 6px;max-width:190px">
            <option value="">불러오는 중…</option>
          </select>
        </label>
        <label id="adAccWrap" style="display:none;font-size:12px;align-items:center;gap:4px">
          계정 번호 <input id="adAcc2" placeholder="치유 계정이 아닐 때만"
            style="width:120px;padding:4px 6px" aria-label="계정 번호">
        </label>
        <span class="pk-msg" id="pkMsg" role="status"></span>
        <span id="basisMsg" role="status"
              style="flex-basis:100%;font-size:11.5px;color:var(--accent)"></span>
        <span id="adGrpWarn" role="status"
              style="flex-basis:100%;font-size:11.5px;color:var(--warn)"></span>
      </div>
      <details class="pk-note"><summary>등록 상한·입찰가 안내</summary>
      <p class="muted" style="margin:8px 0 0">등록 시 <b>클릭당 {adcopy_cap}원</b>보다 비싼 검색어는 자동으로 빠집니다.
  기본 3,000원이며, 이 값이면 상위 20개를 전부 켜도 <b>월 3만원대</b>입니다.
  <b>이 도구의 절대 상한이기도 해서, 더 큰 값을 넣으셔도 적용되지 않습니다</b> —
  올리시려면 <code>.env</code> 에 <code>CHIYU_MAX_BID</code> 를 넣고 서버를 다시 시작하세요.
  (5,000원으로 올리면 통과 키워드가 54개→76개로 늘지만, 상위 20개를 전부 켰을 때
  월 예상비용이 <b>33만원</b>이라 월 상한 10만원에 먼저 걸립니다.)<br>
  🔴 <b>무엇을 입찰가로 걸지는 위 「입찰 기준」에서 고르십니다.</b>
      기본은 <b>진입가</b>(한 달 기준)이고, <b>하루 기준</b>과 <b>1페이지 막차가</b>를
      고르실 수 있습니다. <b>「진입가」는 «최저 금액»이 아닙니다</b> — 한 달 기준 안전값입니다. 실측 40개에서 <b>전부</b> 하루 기준보다 컸고(모바일 1.41배 · PC 2.64배), 모바일에서는 대체로 <b>1~2위에 해당하는 금액</b>입니다.</p>
      </details>
    </div>
  </div>

  <div id="adBox" class="box" style="display:none">
    <span class="lbl">등록 결과</span>
    <div id="adOut"></div>
  </div>
  </div>
</div>




<section data-g="write" data-rank="10">
  <h2>이번 달 쓸 글감 {골드_핵심수}개 <span class="muted" style="font-size:13px">(+{len(gold)-골드_핵심수}개 더)</span></h2>
  <p class="muted">1순위 {골드_핵심수}개는 <b>광고비가 붙는데(클릭당 {CPC_PAID:,}원 이상)
  블로그 글은 적은({BLOG_EMPTY:,}건 미만)</b> 곳입니다. 광고비가 붙는다는 건 그 검색어로 들어온
  사람이 <b>실제 상담까지 간다</b>는 뜻이고, 글이 적다는 건 <b>지금 쓰면 위로 올라갈 수 있다</b>는 뜻입니다.
  「더 보기」의 {len(gold)-골드_핵심수}개는 <b>광고비는 안 붙지만 블로그가 비어 있는</b> 곳입니다 —
  글은 공짜라 시도할 만합니다.</p>
  <div class="cards">{cards_html}</div>
</section>

<section data-g="write" data-rank="20">
  <h2>지난 글 성적표 — 지금 몇 위인가</h2>
  <p>쓰신 글이 <b>실제로 검색 결과 몇 번째에 나오는지</b> 확인했습니다.
  네이버는 조회수를 외부에 공개하지 않지만, 순위는 확인할 수 있고
  <b>순위가 조회수보다 먼저입니다</b> — 안 보이면 아무도 못 읽습니다.</p>
  <div class="box warn"><span class="lbl">이 숫자는 한 번 틀렸습니다</span>
    <p>처음에는 “19건 중 7건이 10위 이내”라고 냈는데, <b>최신순으로 잰 값</b>이었습니다.
    방금 쓴 글이 최신순에서 위에 있는 건 당연합니다 — 아무 의미가 없는 숫자였습니다.
    사람이 실제로 보는 <b>정확도순</b>으로 다시 재니 10위 이내는 <b>1건</b>이었습니다.
    아래 표는 다시 잰 값입니다.</p></div>
  <div class="stats" style="margin:0 0 16px">
    <div class="stat" style="cursor:default"><span class="v" style="color:var(--accent)">{len(rank_top)}</span><span class="k">1페이지 안에 있는 글<br>(10위 이내)</span></div>
    <div class="stat" style="cursor:default"><span class="v">{len(rank_mid)}</span><span class="k">조금만 보강하면<br>(11~100위)</span></div>
    <div class="stat" style="cursor:default"><span class="v" style="color:var(--alert)">{len(rank_low)}</span><span class="k">사실상 안 보임<br>(100위 밖)</span></div>
  </div>
  <div class="tw"><table>
    <thead><tr><th style="width:74px">순위</th><th>글</th><th class="n">경쟁 글</th><th>할 일</th></tr></thead>
    <tbody>{rank_rows}</tbody>
  </table></div>
  <div class="box key">
    <span class="lbl">이 표를 이렇게 쓰세요</span>
    <p><b>🔴 100위 밖 글</b>은 새 글을 쓰는 것보다 <b>그 글을 고치는 편이 빠릅니다.</b>
    제목에 검색어를 그대로 넣고, 본문을 1,500자 이상으로 늘리고, 소제목을 나누세요.</p>
    <p><b>✅ 10위 안에 든 글</b>은 무엇이 통했는지 보고 <b>같은 방식으로 더 쓰시면</b> 됩니다.
    지금 잘 되는 글들은 대부분 <b>“~할까요?” 질문형 제목</b>입니다.</p>
  </div>
</section>

<section data-g="write" data-rank="30">
  <h2>대표 검색어 — 광고는 포기, 글로는 노려볼 만한 것</h2>
  <p>검색량이 아주 큰 <b>대표 검색어</b>들입니다. 광고로는 대형 노무법인을 이길 수 없습니다
  (클릭당 7,000~14,000원). <b>그런데 글은 다릅니다.</b> 같은 대표 검색어라도
  <b>이미 쓰인 블로그 글 수가 크게 다릅니다.</b></p>
  <div class="tw"><table>
    <thead><tr><th>검색어</th><th class="n">월 검색</th><th class="n">이미 쓰인 글</th>
      <th>글로 노려볼까</th><th class="n">광고 1위가</th></tr></thead>
    <tbody>{big_rows}</tbody>
  </table></div>
  <div class="box key">
    <span class="lbl">읽는 법</span>
    <p><b>산재휴업급여</b>는 한 달에 9,450명이 찾는데 글이 8만 건입니다.
    <b>산업재해</b>는 3,050명이 찾는데 글이 <b>104만 건</b>입니다.
    검색은 3배 많은데 글은 13배 적으니, <b>산재휴업급여 쪽이 41배 유리</b>합니다.</p>
    <p>광고비는 둘 다 비싸서 못 삽니다. <b>글로 들어가는 건 공짜</b>이니 이쪽을 노리시면 됩니다.</p>
  </div>
</section>


<section data-g="ads" data-rank="5">
  <h2>지금 보시는 것 — <span id="devFace">모바일</span> 경매 기준</h2>
  <p class="muted">왼쪽의 <b>「광고 · 모바일」</b>과 <b>「광고 · PC」</b>는
  <b>같은 검색어를 다른 경매로 본 것</b>입니다. 아래 표들이 이 기준으로 줄을 섭니다.
  <span id="devMsg"></span></p>
  <div class="box key">
    <span class="lbl">왜 면을 나눴나 — 순서가 아니라 <b>목록이</b> 다릅니다</span>
    <p>처음에는 «순서만 다르겠지» 하고 표 하나를 다시 줄 세우는 것으로 만들었습니다.
    <b>재보니 아니었습니다.</b> 표에 <b>드는 검색어 자체</b>가 갈립니다.</p>
    <div class="tw"><table>
      <thead><tr><th>표</th><th class="n">모바일</th><th class="n">PC</th>
        <th class="n">겹침</th><th class="n">다름</th></tr></thead>
      <tbody>{dev_cmp_rows}</tbody></table></div>
    <p><b>「실제로 눌리는 검색어」는 PC 면에서 0개가 맞습니다</b> — PC 클릭률이
    모바일의 1/8이라 평균(1.2%)을 넘는 것이 없습니다. 그런데 예전 화면은
    «PC 기준»이라고 써 놓고 <b>모바일 것 10개를 보여주고 있었습니다.</b></p>
    <p class="muted" style="margin-bottom:0">{dev_rank_note}</p>
  </div>
  {dev_data_warn}
  <div class="box">
    <span class="lbl">이 면에서 못 하는 것 — 먼저 밝힙니다</span>
    <p><b>①</b> 네이버가 PC·모바일 검색량을 <b>갈라 주지 않은 검색어</b>는 순서를
    매길 수 없습니다. 그런 줄은 <b>「기기별 미상」</b>이라고 적어 표 맨 뒤로
    보냈습니다 — <b>없애지 않았습니다.</b> 표 아래 「더 보기」에 있습니다.</p>
    <p><b>②</b> <b>「검색량이 가려진 자리」는 기기별로 가르지 못합니다.</b>
    그 구간은 PC·모바일이 <b>둘 다</b> 가려져 있어서입니다. 두 면에 같은 내용이
    나옵니다.</p>
    <p class="muted" style="margin-bottom:0"><b>③ PC 가 싸다 ≠ PC 가 좋다.</b>
    PC 클릭률은 모바일의 <b>1/8</b>입니다(0.15% vs 0.96%). 클릭당 과금이라 안
    눌리면 돈은 안 나가지만, 들어올 사람 수도 그만큼 적습니다.</p>
  </div>
</section>

{ads_faces}




{ops_hidden}

<section data-g="perf" data-rank="10">
  <h2>광고 성과 — 최근 {perf_days}일{perf_total_tag}</h2>
  {perf_total_note}
  <p class="muted">마지막 갱신 <b>{perf_when}</b> · {perf_source}
  <span class="muted">(앞 탭들의 «검색량»은 시장 전체 데이터라 성격이 다릅니다)</span></p>
  {perf_warn}
{perf_hero}
{perf_kpis}
{perf_empty}
  <div class="opw">{perf_cards_html}</div>
</section>

<section data-g="perf" data-rank="20">
  <h2>추세 — 일간 · 주간 · 월간</h2>
  <p class="muted">성과는 절대값보다 <b>방향</b>이 중요합니다.
  클릭은 <b>늘면</b> 좋고, 클릭당 비용은 <b>줄면</b> 좋습니다.
  「전기 대비」는 <b>바로 앞 구간</b>과 견준 값입니다.</p>
{perf_trend}
</section>

<section data-g="perf" data-rank="5">
  <h2>이 탭을 기기별로 볼 수 있나</h2>
  {perf_dev_note}
</section>

{perf_faces}

<!-- 기기용 그룹으로 가를 수 있으면 위의 면별 표가 나오고, 이 표는 «전체»가 된다.
     🔴 그때도 **지우지 않는다** — 두 면 합계를 볼 자리가 없으면 사무소는
        두 화면을 머릿속에서 더해야 한다. -->
<section data-g="perf" data-rank="40">
  <h2>{perf_all_label} — 검색어별 성과</h2>
  <p class="muted">판정은 <b>추천이지 지시가 아닙니다.</b> 근거를 함께 적었으니
  보시고 정하시면 됩니다.</p>
  {perf_pareto}
  <div class="tw"><table><thead><tr>{pick_header_perf}<th>검색어</th>
    <th class="n">노출</th><th class="n">클릭</th><th class="n">광고비</th>
    <th style="width:210px">판정</th></tr></thead>
  <tbody>{perf_rows}</tbody></table></div>
  {perf_more}
  <div class="box plain"><span class="lbl">이 화면을 읽을 때</span>
    <p style="margin-bottom:0">{perf_limits}</p></div>
</section>

{kin3_panel}

<section data-g="adops" data-rank="10">
  <h2>광고 관리 — 그래서 오늘 무엇을 바꿀까</h2>
  <p class="muted">「광고」 탭은 <b>아직 안 켠 검색어를 고르는 곳</b>이고,
  「성과」 탭은 <b>켠 뒤에 숫자를 보는 곳</b>입니다.
  여기는 그 사이 — <b>지금 손볼 것</b>만 모았습니다.</p>
  <div class="box key">
    <span class="lbl">이 탭을 읽는 법</span>
    <p>{adops_count}</p>
    <p>{adops_legend}</p>
    <p><b>안 되는 카드를 숨기지 않았습니다.</b> 숨기면 «그 기능은 없구나»로 읽히고
    나중에 같은 것을 또 만들게 됩니다. 무엇이 있어야 켜지는지 카드마다 적었습니다.</p>
    <p class="muted" style="margin-bottom:0">🔴 <b>다만 알아두실 것</b> — 위 어느 카드도
    «그래서 수임이 됐나»에는 답하지 못합니다. 클릭당 3,000원이 싼지 비싼지는
    <b>상담 1건이 얼마짜리인지</b>를 알아야 갈리는데, 그건 도구가 아니라
    <b>상담기록</b>이 있어야 합니다.</p>
  </div>
  <div class="opw">{adops_html}</div>
  <div class="box plain"><span class="lbl">이 화면을 읽을 때</span>
    <p style="margin-bottom:0">{adops_limits}</p></div>
</section>

{adops_faces}








</main>
</div>

<footer>
  <p>이 대시보드는 <b>결정하지 않습니다.</b> 데이터로 추천만 하고, 실제로 무엇을 할지는 노무사님이 정하십니다.
  이 도구는 검색량과 승인 건수만 볼 뿐, 어떤 사건이 실제로 수임되고 수익이 되는지는 모릅니다.</p>
  <p style="color:var(--ink-faint);font-size:11px">데이터 — 네이버 검색광고 공식 API · NAVER API HUB ·
  근로복지공단 공공데이터(최초요양 승인 151,753건 · 요양종결자 245,097건 · 업무상질병판정위 판정현황).
  크롤링 없음. 검색량 9·18은 “월 18회”가 아니라 “모름”입니다.</p>
</footer>
</div>

<!-- 목록 팝업(dialog)은 상단 「목록 보기」 버튼과 함께 제거됐다 (2026-08-26).
     여는 곳이 없어진 마크업을 남겨두면 다음 사람이 "이건 언제 뜨지?"에서 멈춘다. -->

<!-- 🔴 이 막대는 **스크립트보다 앞에** 있어야 한다.
     인라인 스크립트는 자기 아래를 아직 파싱하지 않은 상태로 실행되므로,
     뒤에 두면 getElementById('pkBar') 가 null 을 돌려준다. 그러면 막대가
     아예 안 뜨는데 **예외는 나지 않아서** 알아채기 어렵다.
     실제로 그렇게 만들어서 한동안 죽어 있었다 (2026-08-23).
     (주석에 스크립트 여는 태그를 적으면 check_js 의 추출 정규식이
      거기서 잘린다 — 방금 그렇게 한 번 터뜨렸다.) -->
<!-- 하단 떠 있는 막대(#pkBar)는 **없앴다** (2026-08-28). 「고른 검색어」 독이
     광고 탭 상단에 늘 붙어 있으므로 같은 숫자를 말하는 자리가 둘이 됐다.
     한 값을 두 곳에서 조립하면 언젠가 서로 다른 말을 한다 (#040·#050·#059). -->
<script>
const PT={json.dumps(pts_map, ensure_ascii=False)};

// (삭제) 고객군 탭 — 8번 섹션과 함께 제거됐다. 여기 남아 있던 코드가
//        document.querySelector('.tab').dataset 로 **null 참조 예외**를 일으켜
//        그 아래 모든 스크립트(갱신 패널·광고 등록·복사 버튼)를 멈추게 했다.
//        문법은 멀쩡해서 node --check 로는 안 잡혔다 → check_dom() 추가.

// ── 제목·문구 복사 ──
// 🔴 `data-copy` 는 **본문을 한 번 더 복제한다** (2026-08-26).
//    광고 문구 초안을 검색어 532개에 붙이자 그 중복만으로 HTML 이 791KB 가 됐다.
//    문구가 화면에 이미 있는 경우엔 복제하지 말고 **앞 형제에서 읽는다**(`data-cp`).
document.querySelectorAll('[data-cp]').forEach(el=>el.addEventListener('click',async()=>{{
  const src=el.previousElementSibling;
  const t=src?src.textContent.trim():'';
  try{{ await navigator.clipboard.writeText(t);
    const o=el.textContent; el.textContent='복사됨 ✓';
    setTimeout(()=>el.textContent=o,1200);
  }}catch(e){{}}
}}));
document.querySelectorAll('[data-copy]').forEach(el=>el.addEventListener('click',async()=>{{
  const t=el.dataset.copy;
  try{{ await navigator.clipboard.writeText(t);
    const o=el.textContent; el.textContent='복사됨 ✓';
    setTimeout(()=>el.textContent=o,1200);
  }}catch(e){{}}
}}));

// ── 광고 선택 ──────────────────────────────────────────────
// 클릭률 20% 가정. 실제와 다를 수 있으므로 화면에도 '예상'이라고 쓴다.
const CTR=0.2;
// ── 기능별 탭 ────────────────────────────────────────────────────────
// 섹션 15개를 기능으로 묶고 **한 번에 한 그룹만** 보여준다.
// 스크롤 이동이 아니라 숨김이다 — "기능별로 나눠 보고 싶다"가 요구였다.
const NAVS=[...document.querySelectorAll('.nav')];
const SECS=[...document.querySelectorAll('section[data-g]')];
const SECNAV=document.getElementById('secnav');

// 🔴 왼쪽 목록은 **화면에 실제로 있는 섹션**에서 만든다 (2026-08-26).
//    여기 손으로 적어 두면 섹션을 지웠을 때 목록만 남아 죽은 링크가 된다 (#034).
//
// 🔴 그리고 누르면 **그 기능만 보인다** — 스크롤로 데려가지 않는다.
//    스크롤은 "찾아가는" 것이라 광고 탭처럼 표가 500행이면 여전히 헤맨다.
//    한 번에 하나만 보이면 헤맬 일이 없다. 위 분류 탭과 같은 방식이다.
let SUBS=[];        // 이 분류의 기능 목록 (id·이름·번호)
let CURSUB=null;    // null = 그 분류 전체 보기

function 짧게(t){{ const d=t.indexOf('—'); return d>6 ? t.slice(0,d).trim() : t; }}

function applySub(){{
  const g=CURGROUP;
  SECS.forEach(el=>{{
    // 🔴 `data-dev` 가 붙은 섹션은 **그 면의 것**이다 (2026-08-27).
    //    광고 표는 면마다 한 벌씩 찍혀 있으므로, 지금 면이 아닌 것은 감춘다.
    //    `data-dev` 가 없는 섹션(안내·「검색량이 가려진 자리」)은 두 면 공통이다.
    const 내탭 = el.dataset.g===g && (!el.dataset.dev || el.dataset.dev===DEVMODE);
    el.style.display = (내탭 && (!CURSUB || el.id===CURSUB)) ? '' : 'none';
  }});
  SECNAV.querySelectorAll('.snav').forEach(b=>
    b.setAttribute('aria-current', b.dataset.t===CURSUB ? 'true' : 'false'));
  const all=SECNAV.querySelector('.snav-all');
  if(all) all.setAttribute('aria-current', CURSUB ? 'false' : 'true');
  window.scrollTo({{top:0,behavior:'instant'}});
}}

function buildSecNav(g){{
  if(!SECNAV) return;
  // 🔴 중요도순으로 세운다 (2026-08-26). `data-rank` 가 작을수록 위.
  //    순서가 곧 "무엇부터 하시라"는 말이다. 지식iN 의 「겹치는 글」은
  //    화면에 «여기부터 답하세요» 라고 써 놓고 맨 아래 있었다 — 글과 배치가
  //    서로 다른 말을 하면 사무소는 배치를 믿는다.
  //    순위가 없는 섹션은 뒤로 보낸다(999).
  const rank=el=>+(el.dataset.rank||999);
  const mine=SECS.filter(el=>el.dataset.g===g
                    && (!el.dataset.dev || el.dataset.dev===DEVMODE))
                 .sort((a,b)=>rank(a)-rank(b));
  // 「전체 보기」 로 볼 때의 화면 순서도 같게 맞춘다. `.main` 이 flex 라
  // `order` 로 재배치된다 — DOM 을 옮기지 않아도 된다.
  mine.forEach((el,i)=>{{ el.style.order=i; }});
  SUBS=[];
  mine.forEach((el,i)=>{{
    // 🔴 id 에 **면**을 넣는다. 안 넣으면 모바일 면의 첫 섹션과 PC 면의 첫
    //    섹션이 둘 다 `sec-ads-0` 이 돼서 «이 기능만 보기» 가 엉뚱한 것을 잡는다.
    if(!el.id) el.id='sec-'+g+(el.dataset.dev?'-'+el.dataset.dev:'')+'-'+i;
    const h2=el.querySelector('h2'); if(!h2) return;
    // 번호는 화면에서 뺐다 (2026-08-26). 목록도 제목만 쓴다.
    // 🔴 **같은 이름이 두 번 나오면 어느 것을 누를지 알 수 없다** (2026-08-28).
    //    「검색어별 성과 — 모바일 그룹」과 「— 두 면 합계」가 `짧게()` 에 잘려
    //    둘 다 «검색어별 성과» 가 됐다. 제목을 고쳤지만 **또 생길 수 있으므로**
    //    목록이 스스로 막는다 — 겹치면 자른 자리를 되살린다.
    let 이름=짧게(h2.textContent.trim());
    if(SUBS.some(t=>t.name===이름)) 이름=h2.textContent.trim();
    SUBS.push({{id:el.id, name:이름}});
  }});
  if(SUBS.length<2){{
    SECNAV.innerHTML=''; SECNAV.hidden=true;
    document.querySelector('.shell').classList.add('nosec');
    CURSUB=null; applySub(); return;
  }}
  SECNAV.hidden=false;
  document.querySelector('.shell').classList.remove('nosec');
  let html='<div class="side-h">이 탭의 기능</div>'
         + `<button class="snav snav-all">전체 보기 <span class="snav-c">${{SUBS.length}}</span></button>`;
  SUBS.forEach(t=>{{
    html+=`<button class="snav" data-t="${{t.id}}">${{t.name}}</button>`;
  }});
  SECNAV.innerHTML=html;
  SECNAV.querySelectorAll('.snav').forEach(b=>b.addEventListener('click',()=>{{
    CURSUB = b.classList.contains('snav-all') ? null : b.dataset.t;
    try{{ localStorage.setItem('chiyu.sub.'+g, CURSUB||''); }}catch(e){{}}
    applySub();
  }}));
  // 마지막으로 보던 기능을 기억한다.
  let saved=null;
  try{{ saved=localStorage.getItem('chiyu.sub.'+g)||null; }}catch(e){{}}
  CURSUB = (saved && SUBS.some(t=>t.id===saved)) ? saved : null;
  applySub();
}}

let CURGROUP='write';
// 🔴 «지금 어느 기기 면인가». 선언이 **여기** 있는 데는 이유가 있다 (2026-08-27).
//    바로 아래 `showGroup(startTab, startDev)` 가 초기 실행에서 이 값을 쓴다.
//    선언을 devApply 옆(아래쪽)에 두면 그 시점엔 TDZ 라 ReferenceError 가 나고,
//    그러면 **이 아래 스크립트가 전부 멈춘다** — 갱신·등록·복사 버튼까지 (#022).
// 🔴 기본값이 빈 값이면 **광고 탭에 한 번도 안 들어간 채** 성과·광고관리를
//    열었을 때 그쪽 면별 섹션이 전부 숨어 화면이 빈다 (#033 «조용히 빈 화면»).
//    발굴표 전체로 모바일이 검색의 80% 라 모바일을 기본으로 둔다.
// 🔴 **어느 표에서 골랐느냐가 무엇을 걸지를 정한다** (2026-08-30).
//    「1페이지 요금표」의 체크칸에는 `data-basis="막차가"` 가 붙어 있다.
//    그 표에서 고른 것을 「진입가」로 걸면 **표가 말한 것과 다른 값**이 나간다.
//
//    다만 **조용히 바꾸지 않는다.** 고르개를 실제로 바꾸고, 바꿨다는 사실을
//    한 줄로 알린다. 사람이 다시 되돌릴 수 있다 — 돈이 나가는 자리에서
//    «알아서 해 줬다» 는 가장 나쁜 친절이다.
function basisSync(){{
  const sel=document.getElementById('adBasis'); if(!sel) return;
  const msg=document.getElementById('basisMsg');
  // 🔴 «어느 표에서 골랐나» 는 **누른 순간에 기록해 둔 것**만 믿는다.
  //    체크 상태를 보면 안 된다 — 같은 검색어의 다른 표 칸이 함께 켜지므로
  //    추천표에서 눌러도 요금표 기준으로 읽힌다 (2026-08-30에 그렇게 틀렸다).
  const 표기준=[...new Set(Object.values(
    (typeof PICK_BASIS==='object'&&PICK_BASIS)||{{}}).filter(Boolean))];
  if(표기준.length===1 && sel.value!==표기준[0] && !sel.dataset.touched){{
    sel.value=표기준[0];
    if(msg) msg.textContent='「1페이지 요금표」에서 고르셔서 입찰 기준을 '
      +'«'+표기준[0]+'»로 맞췄습니다. 위에서 바꾸실 수 있습니다.';
  }}else if(msg && !표기준.length){{ msg.textContent=''; }}
  if(msg && 표기준.length>1)
    msg.textContent='표마다 기준이 달라 섞였습니다 — 위에서 하나로 고르세요.';
}}
let DEVMODE='mo';
// devApply 가 쓰는 것들($ · moreSync · grpPaint → ADGROUPS)이 전부 선언된 뒤에
// 켠다. 스크립트 맨 끝에서 true 가 된다.
let DEVREADY=false;
function showGroup(g, dev){{
  CURGROUP=g;
  // 광고 탭은 «둘 다» 가 없다 — 항상 한 기기 면이다. 기본은 모바일(검색의 80%).
  if(g==='ads') DEVMODE = dev || DEVMODE || 'mo';
  NAVS.forEach(b=>b.setAttribute('aria-current',
    (b.dataset.g===g && (g!=='ads' || b.dataset.dev===DEVMODE)) ? 'true':'false'));
  buildSecNav(g);
  // 🔴 섹션 밖 조각은 `applySub()` 이 못 숨긴다 — **직접** 여닫아야 한다 (#043).
  const dock=document.getElementById('pickDock');
  if(dock) dock.hidden = (g!=='ads');
  // 데모 띠 — **성과와 광고 관리 둘 다**. 내용이 비면(=실측이면) 늘 숨긴다.
  //
  // 🔴 처음엔 성과 탭에만 붙였다. 그런데 광고 관리 카드도 **같은 성과
  //    데이터**로 만들어진다 — 「돈 먹는 검색어 488,100원」이 가짜인데
  //    화면에 그 표시가 없었다. 성과 탭 윗줄이 «실제로 집행된 실적입니다»
  //    라고 거짓말하던 것과 같은 종류다. **가짜가 흘러가는 화면 전부**에 붙인다.
  const demo=document.getElementById('demoBar');
  if(demo) demo.hidden = !((g==='perf'||g==='adops') && demo.textContent.trim());
  // 면 고르개 — **이 탭에 면별 섹션이 있는데 좌측 탭이 면을 안 고르는 경우**만.
  //   · 광고 탭 → 좌측 탭이 「광고 · 모바일」/「광고 · PC」로 이미 고른다 → 안 뜸
  //   · 성과·광고 관리 → 탭이 하나뿐이라 여기서 골라야 한다 → 뜸
  // 탭 이름을 박지 않는 이유: 탭이 늘거나 줄면 목록만 남아 죽는다 (#034).
  // 내리기 패널 — 성과 탭에서, **고른 것이 있을 때만** 뜬다. 늘 떠 있으면
  // 아무것도 안 골랐는데 «내리기» 버튼이 보여 누를 것처럼 읽힌다.
  const pdk=document.getElementById('pauseDock');
  if(pdk) pdk.hidden = !(g==='perf' && document.querySelectorAll('.pfck:checked').length);
  const fb=document.getElementById('faceBar');
  if(fb){{
    const 면섹션 = SECS.some(el=>el.dataset.g===g && el.dataset.dev);
    const 탭이고름 = NAVS.some(bt=>bt.dataset.g===g && bt.dataset.dev);
    fb.hidden = !(면섹션 && !탭이고름);
  }}
  if(g==='ads' && DEVREADY) devApply();
  try{{ localStorage.setItem('chiyu.tab', g==='ads' ? 'ads:'+DEVMODE : g); }}catch(e){{}}
}}
NAVS.forEach(b=>b.addEventListener('click',()=>showGroup(b.dataset.g, b.dataset.dev)));

// 마지막으로 보던 탭을 기억한다. 저장이 막힌 브라우저면 그냥 '글쓰기'로 연다.
// 광고는 **어느 면이었는지까지** 기억한다 — `ads:pc` 처럼 저장한다.
let startTab='write', startDev='';
try{{ const t=localStorage.getItem('chiyu.tab');
      if(t){{ const p=t.split(':');
              if(NAVS.some(b=>b.dataset.g===p[0])){{ startTab=p[0]; startDev=p[1]||''; }} }}
   }}catch(e){{}}
showGroup(startTab, startDev);

// ── 서버가 있을 때만 켜지는 기능 (갱신·광고 등록) ────────────────────
// 파일로 열면 fetch 가 실패한다. 그때는 패널을 숨기고 안내만 남긴다.
const SRV={{on:false}};
const $=(id)=>document.getElementById(id);
// 🔴 CRIT-2 (2026-08-22). POST 에는 CSRF 토큰을 붙인다.
//    serve.py 가 페이지를 내려줄 때 window.CSRF_TOKEN 을 심는다. 이 토큰이 없으면
//    서버가 403 으로 거부한다 — 127.0.0.1 바인딩은 네트워크만 막을 뿐,
//    노무사님이 방문한 아무 웹페이지나 이 주소로 POST 를 쏠 수 있기 때문이다.
//    파일로 직접 열면 토큰이 없고, 그때는 어차피 서버가 없어 fetch 가 실패한다.
async function api(path,body){{
  const opt=body?{{method:'POST',
    headers:{{'Content-Type':'application/json',
             'X-CSRF-Token':(window.CSRF_TOKEN||'')}},
    body:JSON.stringify(body)}}:undefined;
  const r=await fetch(path,opt);
  if(!r.ok){{
    const t=await r.text();
    if(r.status===403) throw new Error(
      '서버가 요청을 거부했습니다(403). 대시보드를 서버 주소로 다시 열어 주세요 '
      +'— 파일을 직접 열면 보안 토큰이 없습니다. '+t);
    throw new Error(t);
  }}
  return r.json();
}}
// 숨은 입찰가 칸에 **서버가 정한 상한**을 그대로 넣는다.
// 화면에서 고칠 수 있게 두지 않는 이유는 위 HTML 주석에 있다.
function capGuard(ceiling){{
  const inp=$('adCap');
  if(inp) inp.value=ceiling;
}}
function drawStatus(st){{
  const rows=Object.entries(st.tasks).map(([k,t])=>{{
    const d=t.data||{{}};
    const when=d.exists===false?'<span style="color:var(--alert)">없음</span>'
      :d.exists?`${{d.at}}<br><span class="muted">${{d.days}}일 전</span>`:'—';
    const job=st.jobs[k];
    const run=job&&job.state==='running';
    // 오래 걸리는 작업은 '눌러도 반응이 없다'고 느끼기 쉽다. 경과 시간을 계속 보여준다.
    const mm=run?Math.floor((job['초']||0)/60):0, ss=run?(job['초']||0)%60:0;
    const badge=!job?''
      :run?`<span class="chip c">도는 중 ${{mm}}:${{String(ss).padStart(2,'0')}}</span>`
      :job.state==='failed'?'<span class="chip r">실패</span>':'<span class="chip s">완료</span>';
    const btn=run
      ? `<button class="btn" disabled>도는 중…</button>`
      : `<button class="btn rfB" data-k="${{k}}">지금 갱신</button>`;
    return `<tr${{run?' style="background:var(--accent-bg)"':''}}>`+
      `<td><b>${{t.name}}</b> ${{badge}}</td><td>${{when}}</td>`+
      `<td class="muted">${{t.why}} · 약 ${{t.minutes}}분</td>`+
      `<td>${{btn}}</td></tr>`;
  }});
  $('rfBody').innerHTML=rows.join('');
  document.querySelectorAll('.rfB').forEach(b=>b.onclick=async()=>{{
    b.disabled=true; b.textContent='시작하는 중…';
    $('rfLog').style.display='block';
    $('rfLog').textContent='시작했습니다. 아래에 진행 상황이 나옵니다…';
    try{{ await api('/api/refresh',{{what:b.dataset.k}}); }}
    catch(e){{ $('rfLog').textContent='시작 실패: '+e.message; b.disabled=false; return; }}
    poll();
  }});
  const c=st.conf;
  $('scOn').checked=!!c.enabled; $('scTime').value=c.time;
  document.querySelectorAll('.scT').forEach(x=>x.checked=(c.tasks||[]).includes(x.value));
  const running=Object.entries(st.jobs).filter(([,j])=>j.state==='running');
  const logs=Object.entries(st.jobs).flatMap(([k,j])=>j.log.map(l=>`[${{k}}] ${{l}}`));
  if(logs.length){{ $('rfLog').style.display='block';
    $('rfLog').textContent=logs.join(String.fromCharCode(10)); }}
  return running.length>0;
}}
let timer=null;
async function poll(){{
  try{{
    const st=await api('/api/status');
    const busy=drawStatus(st);
    clearTimeout(timer);
    timer=setTimeout(poll, busy?1500:20000);
  }}catch(e){{ /* 서버 없음 */ }}
}}
(async()=>{{
  try{{
    const st=await api('/api/status');
    SRV.on=true;
    $('noServer').style.display='none';
    $('adPlan').style.display='';
    // 🔴 절대 상한을 **누르기 전에** 알려 준다 (2026-08-23).
    //    전에는 5,000원을 넣어도 서버가 조용히 3,000원으로 깎았고,
    //    화면에는 "상한(5,000원)을 넘었습니다" 옆에 "> 상한 3,000원"이
    //    나란히 떴다. 한 화면에서 두 숫자가 서로 다른 말을 했다.
    if(st.ad_max_bid) capGuard(st.ad_max_bid);
    if($('adAccWrap')) $('adAccWrap').style.display='inline-flex';
    if($('cpPlan')) $('cpPlan').style.display='';
    drawStatus(st); poll();
  }}catch(e){{ /* 파일로 연 경우 — 안내만 남긴다 */ }}
}})();
if($('scSave')) $('scSave').onclick=async()=>{{
  const tasks=[...document.querySelectorAll('.scT')].filter(x=>x.checked).map(x=>x.value);
  await api('/api/schedule',{{enabled:$('scOn').checked,time:$('scTime').value,tasks}});
  $('rfMsg').textContent='저장했습니다 ✓'; setTimeout(()=>$('rfMsg').textContent='',2500);
}};

// ── 광고 등록 ────────────────────────────────────────────────────────
function adRender(d,pushed){{
  const box=$('adBox'), out=$('adOut'); box.style.display='';
  if(d.error && !d.plan){{ out.innerHTML=`<p style="color:var(--alert)">${{d.error}}</p>`; return; }}
  const g=d.diag||{{}};
  let h=`<p class="muted">계정 <b>${{g.customer_id}}</b> — ${{g['통과']?'진단 통과':'<span style="color:var(--alert)">진단 거부</span>'}}<br>${{g['사유']||''}}</p>`;
  // 진단이 거부됐을 때의 명시 승인 경로.
  // 체크박스가 아니라 **계정 번호를 직접 치게** 한다 — 켜진 채로 남는 스위치를 만들지 않기 위해서다.
  if(!g['통과'] && g.customer_id){{
    // 입력칸을 여기서 또 만들지 않는다. **위 버튼 옆에 이미 있다.**
    // 두 군데 두면 어느 쪽에 넣었는지 사무소가 헷갈린다.
    h+=`<div class="box warn" style="margin:10px 0">
      <span class="lbl">⚠️ 치유 계정이 아닙니다</span>
      <p>이 키가 가리키는 계정은 <b>${{g.customer_id}}</b> 입니다.
      그래도 진행하시려면 위 <b>「계정 번호」</b> 칸에
      <b>${{g.customer_id}}</b> 를 그대로 넣고 <b>「바로 등록」</b>을 다시 누르세요.</p>
      <p>등록되는 키워드는 <b>전부 일시중지</b> 상태로 들어가고,
      로그에 <b>명시승인</b>으로 남습니다.
      <button class="mini" id="adAccFill">계정 번호 채우기</button></p>
      <p class="muted" style="font-size:11px">사무소 계정을 받으시면 <b>.env</b> 에
      <b>CHIYU_AD_CUSTOMER_ID</b> 를 넣는 것만으로 이 절차 없이 통과합니다.</p></div>`;
  }}
  const p=d.plan||{{}};
  if((p.rows||[]).length){{
    h+=`<div class="tw"><table><thead><tr><th>검색어</th><th class="n">입찰가</th><th class="n">월 최대</th></tr></thead><tbody>`+
      p.rows.map(r=>`<tr><td>${{r['키워드']}}</td><td class="n">${{r['입찰가'].toLocaleString()}}원</td><td class="n">${{r['월최대비용'].toLocaleString()}}원</td></tr>`).join('')+
      `</tbody></table></div><p><b>${{p['요약']}}</b></p>`;
  }} else {{
    h+='<p><b>등록할 것이 없습니다.</b></p>';
    if(d.hint) h+=`<p style="color:var(--warn)">${{d.hint}}</p>`;
  }}
  if((p.skipped||[]).length) h+=`<p class="muted">건너뜀 ${{p.skipped.length}}개 — ${{p.skipped.slice(0,3).map(x=>x['키워드']+'('+x['사유']+')').join(', ')}}</p>`;
  // 🔴 서버가 후보에서 아예 뺀 것. **조용히 사라지면 도구가 고장난 것처럼 보인다.**
  //    체크했는데 결과에 없는 이유를 여기서만 알 수 있다.
  const ex=d['제외']||[];
  if(ex.length) h+=`<details class="box" style="margin:12px 0 0"><summary style="cursor:pointer">
    <b>체크하셨지만 후보에서 뺀 것 ${{ex.length}}개</b> — 이유 보기</summary>
    <div class="tw" style="margin-top:8px"><table><thead><tr><th>검색어</th><th>왜 뺐나</th></tr></thead><tbody>`+
    ex.map(x=>`<tr><td><b>${{x['키워드']}}</b></td><td>${{x['사유']}}</td></tr>`).join('')+
    `</tbody></table></div></details>`;
  if(d.result&&d.result['실행']) h+=`<p style="color:var(--accent)"><b>✅ ${{d.result['등록수']}}개 등록 — ${{d.result['상태']}}</b></p>`;
  else if(d.error) h+=`<p style="color:var(--alert)">${{d.error}}</p>`;
  else if(!pushed && g['통과'] && (p.rows||[]).length)
    h+=`<p><button class="btn" id="adGo">이대로 등록 (일시중지 상태로 들어갑니다)</button></p>`;
  out.innerHTML=h;
  const go=$('adGo');
  // 🔴 CRIT-2 (2026-08-22). 서버가 `confirm` 을 필수로 요구한다.
  //    여기서 무조건 true 를 붙이면 그 관문이 사라진다 — CLI 가 `--confirm` 을
  //    요구하는 것과 같은 무게를 웹에도 둔다. **두 번 눌러야 나간다.**
  //    한 번 누르면 무엇이 등록되는지 버튼에 적히고, 그 상태에서 다시 눌러야 한다.
  //    (돈이 나가는 유일한 버튼이다. 실수로 한 번 누르는 것으로는 안 나간다)
  if(go){{
    let armed=false, t=null;
    const disarm=()=>{{armed=false; go.textContent='선택한 키워드 등록';
                       go.classList.remove('armed'); if(t) clearTimeout(t);}};
    go.onclick=async()=>{{
      const n=picked().length;
      if(!n){{ alert('등록할 키워드를 먼저 고르세요.'); return; }}
      if(!armed){{
        armed=true;
        go.textContent=`정말 ${{n}}개를 등록하려면 한 번 더 누르세요`;
        go.classList.add('armed');
        t=setTimeout(disarm,8000);   // 8초 지나면 원상복구
        return;
      }}
      disarm();
      // 🔴 돈이 나가는 버튼이다. 실패를 삼키면 **등록됐는지 안 됐는지 모른다.**
      //    `adCall` 이 실패를 반드시 화면에 남긴다.
      await adCall(go,'등록 중', async()=>{{
        adRender(await api('/api/ads/push',
          {{keywords:picked(),max_bid:+$('adCap').value||3000,
           device:$('adDev').value,basis:$('adBasis').value,adgroup:$('adGrp').value,
            allow_account:ADACC.v, confirm:true}}),true);
      }});
      disarm();
    }};
  }}
  const fill=$('adAccFill');
  if(fill) fill.onclick=()=>{{
    if($('adAcc2')){{ $('adAcc2').value=g.customer_id; $('adAcc2').focus(); }}
  }};
}}
// 🔴 같은 검색어가 여러 표에 나온다(5·7·8·9·10·15·19번). 중복을 지우지 않으면
//    같은 것을 두 번 등록하려 들고, 예상 광고비도 두 배로 뻥튀기된다.
function picked(){{
  return [...new Set([...document.querySelectorAll('.adck')]
    .filter(c=>c.checked).map(c=>c.dataset.k))];
}}
// 중복을 지운 뒤의 대표 체크박스들. 합계 계산은 반드시 이걸로 한다.
// 🔴 **같은 검색어의 체크칸이 면마다 하나씩 있다** (2026-08-28).
//    예전에는 «문서에서 먼저 나오는 것» 을 골랐는데 그게 늘 모바일 면이라,
//    PC 면에서 골라도 **모바일 진입가·검색량**으로 예상 비용이 계산됐다.
//    지금 보는 면의 칸을 우선한다. 면이 없는 표(가려진 자리)는 어느 면에서나 쓴다.
function pickedCk(){{
  const seen=new Map();
  document.querySelectorAll('.adck').forEach(c=>{{
    if(!c.checked) return;
    const sec=c.closest('section[data-dev]');
    const 이면 = !sec || sec.dataset.dev===DEVMODE;
    const 앞 = seen.get(c.dataset.k);
    if(!앞 || (이면 && !앞.이면)) seen.set(c.dataset.k, {{el:c, 이면}});
  }});
  return [...seen.values()].map(x=>x.el);
}}
// 명시 승인 값. 미리보기에서 통과시킨 계정을 등록 단계까지 이어 준다.
const ADACC={{v:null}};

// 🔴 눌러도 아무 일이 안 일어나는 것처럼 보이던 문제 (2026-08-23, 사용자 지적).
//
//    `/api/ads/plan` 은 네이버 계정을 실제로 조회한다 — 캠페인·광고그룹·
//    기존 키워드 전부. **실측 12.3초.** 그동안 화면에 아무 변화가 없었다.
//    게다가 `catch` 가 없어서, 실패하면 예외가 조용히 삼켜지고
//    **끝까지 아무것도 안 뜬다.** 버튼이 죽은 것과 구분되지 않는다.
//
//    돈이 나가는 화면에서 "눌렀는데 반응이 없다"는 최악이다. 사무소는
//    안 눌린 줄 알고 다시 누른다.
//
//    그래서 모든 호출을 이 함수로 감싼다 — 버튼을 잠그고, 무엇을 하는
//    중인지 적고, 실패하면 **반드시 화면에 남긴다.**
// ── 기기 기준 다시 줄 세우기 ────────────────────────────────────
//
// 🔴 **순위는 파이썬이 계산해 `data-mo`·`data-pc` 로 박아 뒀다.** 여기서는
//    그 값으로 **다시 세우기만** 한다 — 집계 로직을 JS 에 두면 같은 계산이
//    두 곳에 생기고 언젠가 어긋난다(#044).
//
//    표를 두 벌 찍지 않은 이유는 크기다. 광고 섹션 1,013 KB 중 857 KB 가
//    문구 초안이라 복제하면 1 MB 가 그냥 붙는다. 목록은 91% 같으니 한 벌이면 된다.
// 더보기 버튼의 개수·표시를 지금 상태에 맞춘다. 기기를 바꾸면 «몇 개 더»
// 가 달라지는데, 안 고치면 버튼이 옛 숫자를 말한다.
function moreSync(tbl){{
  const p=tbl.parentElement && tbl.parentElement.nextElementSibling;
  const b=p && p.querySelector && p.querySelector('.morebtn');
  if(!b) return;
  const n=tbl.querySelectorAll('tr.xtra').length;
  p.hidden = !n;
  if(n && !/접기/.test(b.innerHTML))
    b.innerHTML=`${{b.dataset.what||'검색어'}} <b>${{n}}개</b> 더 보기 ▾`;
}}
// 지금 면(모바일 / PC)이 정해졌을 때 화면에 알리는 일만 한다.
//
// 🔴 **여기서 표를 다시 세우지 않는다** (2026-08-27). 예전에는 한 벌만 찍고
//    JS 가 기기 순위로 재정렬했다. 그런데 기기별로 갈리는 것이 «순서» 만이
//    아니라 **표에 드는 검색어 자체**였다(진입갭 모바일 3 / PC 25, 클릭률
//    상위 모바일 10 / PC 0). 그래서 파이썬이 면마다 한 벌씩 찍고,
//    JS 는 `applySub()` 로 **어느 면을 보여줄지**만 정한다.
//    집계를 JS 에 두지 않는다는 규칙(#044)이 오히려 더 잘 지켜졌다.
function devApply(){{
  if(!DEVMODE) return;
  const nm = DEVMODE==='pc' ? 'PC' : '모바일';
  const face=$('devFace'); if(face) face.textContent=nm;
  const pdf=$('pdFace');
  if(pdf) pdf.textContent = `${{nm}} 경매 기준으로 등록됩니다`;
  const msg=$('devMsg');
  if(msg) msg.textContent = `— 아래 표는 전부 ${{nm}} 경매로 판단한 것입니다`;
  // 🔴 **등록도 지금 보는 면으로 나가야 한다.** PC 면에서 고른 검색어가
  //    모바일 진입가로 등록되면, 사무소는 «PC 가격으로 걸었다» 고 믿는데
  //    실제로는 다른 값이 나간다. 조용히 어긋나는 종류다.
  document.querySelectorAll('.devsw button').forEach(b=>
    b.setAttribute('aria-current', b.dataset.dev===DEVMODE ? 'true' : 'false'));
  // 면이 바뀌면 고른 것의 «예상 월 광고비» 도 그 면 값으로 다시 센다.
  if(typeof sync==='function') sync();
  const dv=$('adDev');
  if(dv){{
    dv.value=nm;
    // 🔴 **값이 바뀔 때만 다시 그리지 않는다** (2026-08-28). 값이 이미 같아도
    //    목록은 지난 면의 순서일 수 있다(광고그룹은 서버에서 늦게 온다).
    //    «바뀌었을 때만» 은 싸 보이지만, 안 바뀌었는데 틀린 경우를 놓친다.
    if(typeof grpPaint==='function') grpPaint();
  }}
}}

// ── 광고그룹 고르기 (기기별 운영) ──────────────────────────────
//
// 🔴 **그룹을 조용히 고르지 않는다** (2026-08-27). 사무소가 광고그룹을
//    PC 용·모바일 용 둘로 나눠 운영하기로 했다. 그룹이 하나였을 때는
//    서버가 알아서 잡아도 안전했지만, 둘이 된 뒤로는 «첫 번째» 가 곧
//    «PC 검색어를 모바일 그룹에 넣기» 이고 그것이 **성공으로 보인다.**
//
//    기기를 고르면 이름이 그럴듯한 그룹을 **제안**하되, 최종 선택은
//    사람이 한다 — 이름으로 짐작한 것을 확정으로 쓰면 안 된다.
let ADGROUPS=[];
const GRP_PAT = {{
  'PC':     /(^|[^A-Za-z])pc([^A-Za-z]|$)|피시|피씨/i,
  '모바일':  /(^|[^A-Za-z])(mo|mob|mobile)([^A-Za-z]|$)|모바일/i,
}};
function grpIs(g, dev){{ return GRP_PAT[dev].test(g.name||''); }}
function grpGuess(dev){{ return ADGROUPS.find(g=>!g.blocked && grpIs(g, dev)); }}

// 🔴 **지금 보는 면의 그룹을 맨 위로 올린다** (2026-08-28, 사무소 요청).
//    고르기만 해 두면 목록에서는 여전히 엉뚱한 것이 위에 있어, 사무소가
//    무심코 다시 바꾸기 쉽다. 「모바일 탭 → 모바일 그룹」 이 기본이 되게
//    **순서와 이름표를 함께** 바꾼다. 다만 **다른 그룹을 지우지는 않는다** —
//    이름으로 짐작한 것이라 틀릴 수 있고, 확정은 사람이 한다(설계 원칙 1).
function grpOrder(dev){{
  const 반대 = dev === 'PC' ? '모바일' : 'PC';
  const 점수 = g => (g.blocked ? 10 : 0)
                  + (grpIs(g, dev) ? 0 : grpIs(g, 반대) ? 2 : 1);
  return [...ADGROUPS].map((g,i)=>({{g,i}}))
    .sort((a,b)=> 점수(a.g)-점수(b.g) || a.i-b.i)
    .map(x=>x.g);
}}
function grpPaint(){{
  const sel=$('adGrp'); if(!sel) return;
  const dev=$('adDev') ? $('adDev').value : '모바일';
  const 추천=grpGuess(dev);
  sel.innerHTML='';
  if(!ADGROUPS.length){{
    sel.innerHTML='<option value="">(불러오지 못함 — 서버 확인)</option>'; return;
  }}
  grpOrder(dev).forEach(g=>{{
    const o=document.createElement('option');
    o.value=g.id;
    const 표 = grpIs(g, dev) ? `  (${{dev}} 면에 맞아 보임)` : '';
    o.textContent=(g.name||g.id)+(g.blocked?' — 등록 불가':'')+표;
    o.disabled=!!g.blocked;
    o.title=g.blocked||`일예산 ${{(g.daily_budget||0).toLocaleString()}}원 · `
      +`PC 가중치 ${{g.pc_weight}}% · 모바일 가중치 ${{g.mobile_weight}}% · ${{g.status||''}}`;
    sel.appendChild(o);
  }});
  if(추천) sel.value=추천.id;
  grpWarn();
}}
function grpWarn(){{
  const box=$('adGrpWarn'); if(!box) return;
  const dev=$('adDev')?$('adDev').value:'모바일';
  const g=ADGROUPS.find(x=>x.id===($('adGrp')||{{}}).value);
  if(!g){{ box.textContent=''; return; }}
  const msgs=[];
  const 추천=grpGuess(dev);
  if(추천 && g.id!==추천.id)
    msgs.push(`${{dev}} 를 고르셨는데 그룹은 「${{g.name}}」 입니다 — 맞는지 확인하세요.`);
  if(g.pc_weight===g.mobile_weight)
    msgs.push(`이 그룹은 PC·모바일 가중치가 둘 다 ${{g.pc_weight}}% 라 `
      +`기기 구분이 실제로는 걸려 있지 않습니다. 광고관리자에서 가중치를 조정하셔야 `
      +`나눈 의미가 생깁니다.`);
  box.textContent=msgs.join(' ');
}}
async function grpLoad(){{
  try{{
    const r=await fetch('/api/ads/groups');
    const d=await r.json();
    ADGROUPS=d.groups||[];
  }}catch(e){{ ADGROUPS=[]; }}
  grpPaint();
}}
if($('adDev')) $('adDev').onchange=grpPaint;
// 사람이 한 번이라도 직접 고르면 그 뒤로는 자동으로 안 바꾼다.
if($('adBasis')) $('adBasis').onchange=()=>{{
  $('adBasis').dataset.touched='1';
  const m=document.getElementById('basisMsg'); if(m) m.textContent='';
}};
if($('adGrp')) $('adGrp').onchange=grpWarn;
grpLoad();

async function adCall(btn, label, fn){{
  const msg=$('pkMsg'), old=btn?btn.textContent:'';
  let dots=0, tick=null;
  if(btn){{ btn.disabled=true; }}
  const paint=()=>{{
    dots=(dots+1)%4;
    const s=label+'.'.repeat(dots);
    if(btn) btn.textContent=s;
    if(msg) msg.textContent=s+' (계정을 조회합니다 — 10초쯤 걸립니다)';
  }};
  paint(); tick=setInterval(paint,500);
  try{{
    await fn();
    if(msg) msg.textContent='';
  }}catch(e){{
    // 결과 상자를 열어서 **반드시 보이게** 한다.
    const box=$('adBox'), out=$('adOut');
    if(box) box.style.display='';
    if(out) out.innerHTML='<p style="color:var(--alert)"><b>요청이 실패했습니다.</b><br>'
      +String(e&&e.message||e).replace(/</g,'&lt;')+'</p>';
    if(msg) msg.textContent='실패했습니다 — 아래 내용을 확인하세요';
    if(box) box.scrollIntoView({{behavior:'smooth',block:'center'}});
  }}finally{{
    clearInterval(tick);
    if(btn){{ btn.disabled=false; btn.textContent=old; }}
  }}
}}

// 🔴 미리보기 단계를 없앴다 (2026-08-23, 사무소 요청 "너무 오래걸린다").
//
//    전에는 세 번을 눌러야 했다 — 미리보기 → 계정 승인 → 등록. 각 단계가
//    서버를 한 번씩 부르는데 한 번이 12.5초였으니 **총 36초**다.
//    지금은 캐시로 12.5초 → 0.5초가 됐고(계정 진단·엑셀 둘 다),
//    단계도 하나로 합쳐 **한 번 누르면 끝난다.**
//
//    ⚠️ 등록되는 키워드는 여전히 **전부 일시중지(userLock)** 상태다.
//       광고관리자에서 직접 켜기 전까지 돈은 나가지 않는다. 그래서
//       한 번 누름으로 되돌릴 수 없는 지출이 생기지는 않는다.
//       되돌리려면 output/광고등록_로그.jsonl 의 키워드 ID 로 지운다.
// ── 광고 소재 등록 ────────────────────────────────────────────────
//
// 🔴 네이버에서 소재는 **광고그룹**에 붙는다. 검색어별로 못 단다.
//    그래서 화면이 검색어마다 문구를 보여주더라도, 고른 것들을 모아
//    **그룹 하나에** 올린다. 화면에도 그렇게 적었다.
//
//    제목과 설명은 **짝을 지어야** 소재 하나가 된다. 같은 검색어 블록 안에서
//    고른 제목 × 설명을 조합한다. 블록을 넘나들며 섞지 않는다 —
//    `허리디스크 불승인` 제목에 `온열질환` 설명이 붙으면 안 되기 때문이다.
function pickedCopy(){{
  const out=[];
  document.querySelectorAll('details.acd').forEach(box=>{{
    const t=[...box.querySelectorAll('.cpk[data-kind="제목"]')].filter(c=>c.checked);
    const d=[...box.querySelectorAll('.cpk[data-kind="설명"]')].filter(c=>c.checked);
    if(!t.length||!d.length) return;
    const txt=c=>{{ const v=c.parentElement.querySelector('.tl-v');
                    return v?v.textContent.trim():''; }};
    t.forEach(a=>d.forEach(b=>out.push({{제목:txt(a), 설명:txt(b)}})));
  }});
  return out;
}}

if($('cpPlan')) $('cpPlan').onclick=async()=>{{
  const items=pickedCopy();
  if(!items.length){{
    $('pkMsg').textContent='문구 초안에서 제목과 설명을 하나씩 체크해 주세요';
    return;
  }}
  const acc=($('adAcc2')&&$('adAcc2').value||'').trim();
  await adCall($('cpPlan'),'확인 중', async()=>{{
    cpRender(await api('/api/ads/copy/plan',
      {{items, allow_account:acc||null}}), false);
    $('adBox').scrollIntoView({{behavior:'smooth',block:'start'}});
  }});
}};

function cpRender(d, pushed){{
  const box=$('adBox'), out=$('adOut'); box.style.display='';
  if(d.error && !d.plan){{ out.innerHTML=`<p style="color:var(--alert)">${{d.error}}</p>`; return; }}
  const g=d.diag||{{}}, p=d.plan||{{}};
  let h=`<p class="muted">계정 <b>${{g.customer_id}}</b> — ${{g['통과']?'진단 통과':'<span style="color:var(--alert)">진단 거부</span>'}}<br>${{g['사유']||''}}</p>`;
  if(d.target) h+=`<p class="muted">대상 광고그룹 <b>${{d.target.name}}</b>`
    + (p['채널']&&p['채널'].url?` · 연결 주소 <b>${{p['채널'].url}}</b>`:'') + `</p>`;
  if((p.rows||[]).length){{
    h+=`<div class="tw"><table><thead><tr><th>제목</th><th>설명</th></tr></thead><tbody>`
      + p.rows.map(r=>`<tr><td><b>${{r['제목']}}</b></td><td>${{r['설명']}}</td></tr>`).join('')
      + `</tbody></table></div><p><b>${{p['요약']}}</b></p>`;
  }} else {{ h+='<p><b>등록할 소재가 없습니다.</b></p>'; }}
  if((p.skipped||[]).length)
    h+=`<details class="box" style="margin:10px 0"><summary style="cursor:pointer">
      <b>규격에 걸린 문구 ${{p.skipped.length}}개</b> — 이유 보기</summary>`
      + p.skipped.map(x=>`<p class="muted" style="margin:.3em 0">${{x['제목']}} — ${{x['사유']}}</p>`).join('')
      + `</details>`;
  if((d['기존']||[]).length)
    h+=`<p class="muted">이 그룹에 이미 있는 소재 ${{d['기존'].length}}개 — `
      + d['기존'].map(x=>`${{x['제목']}}(${{x['검수']}})`).join(', ') + `</p>`;
  if(d.result&&d.result['실행'])
    h+=`<p style="color:var(--accent)"><b>✅ ${{d.result['등록수']}}개 등록</b><br>${{d.result['상태']}}</p>`;
  else if(d.error) h+=`<p style="color:var(--alert)">${{d.error}}</p>`;
  else if(!pushed && g['통과'] && (p.rows||[]).length)
    h+=`<p><button class="btn" id="cpGo">이 소재로 등록 (일시중지 상태로 들어갑니다)</button></p>`;
  if((d['한계']||[]).length)
    h+=`<div class="box plain" style="margin-top:10px"><span class="lbl">알아두실 것</span>`
      + d['한계'].map(x=>`<p class="muted" style="margin:.3em 0">· ${{x}}</p>`).join('') + `</div>`;
  out.innerHTML=h;

  // 🔴 돈이 나가는 버튼이라 **두 번 눌러야** 나간다. 키워드 등록과 같은 무게.
  const go=$('cpGo');
  if(go){{
    let armed=false, t=null;
    const disarm=()=>{{armed=false; go.textContent='이 소재로 등록 (일시중지 상태로 들어갑니다)';
                       go.classList.remove('armed'); if(t) clearTimeout(t);}};
    go.onclick=async()=>{{
      const n=(d.plan.rows||[]).length;
      if(!armed){{ armed=true; go.textContent=`정말 ${{n}}개를 등록하려면 한 번 더 누르세요`;
                   go.classList.add('armed'); t=setTimeout(disarm,8000); return; }}
      disarm();
      const acc=($('adAcc2')&&$('adAcc2').value||'').trim();
      await adCall(go,'등록 중', async()=>{{
        cpRender(await api('/api/ads/copy/push',
          {{items: pickedCopy(), allow_account:acc||null, confirm:true}}), true);
      }});
    }};
  }}
}}

if($('adPlan')) $('adPlan').onclick=async()=>{{
  const ks=picked();
  if(!ks.length){{ $('pkMsg').textContent='검색어를 먼저 선택하세요'; return; }}
  const acc=($('adAcc2')&&$('adAcc2').value||'').trim();
  ADACC.v=acc||null;
  await adCall($('adPlan'),'등록 중', async()=>{{
    adRender(await api('/api/ads/push',
      {{keywords:ks,max_bid:+$('adCap').value||3000,
       device:$('adDev').value,basis:$('adBasis').value,adgroup:$('adGrp').value,
        allow_account:acc||null, confirm:true}}),true);
    $('adBox').scrollIntoView({{behavior:'smooth',block:'start'}});
  }});
}};

const cks=[...document.querySelectorAll('.adck')];
const pkBody=document.getElementById('pkBody');
function sync(){{
  const on=pickedCk();
  const v=on.reduce((s,c)=>s+ +c.dataset.v,0);
  const b=on.reduce((s,c)=>s+ +c.dataset.v*+c.dataset.b*CTR,0);
  const won=Math.round(b/1000)*1000<1000&&b>0
    ? '1,000원 미만' : (Math.round(b/1000)*1000).toLocaleString()+'원';
  document.getElementById('pkN').textContent=on.length;
  document.getElementById('pkV').textContent=v.toLocaleString()+'명';
  document.getElementById('pkB').textContent=won;
  pkBody.hidden=on.length===0;
  document.getElementById('pkText').value=on.map(c=>c.dataset.k).join('\\n');
  document.getElementById('pkMsg').textContent='';
  basisSync();
}}
// 🔴 같은 검색어가 여러 표에 있으므로 **하나를 누르면 전부 같이 켜진다.**
//    안 그러면 7번에서 켜고 5번에 가서 또 켜야 하고, 켠 줄 모르고 지나친다.
// 🔴 **«어느 표에서 눌렀나» 는 체크 상태로는 알 수 없다** (2026-08-30).
//    바로 아래 줄이 같은 검색어의 다른 칸을 함께 켜기 때문에, 나중에
//    «체크된 칸 중 data-basis 가 있는 것» 을 찾으면 추천표에서 눌러도
//    요금표 칸이 켜져 있어 «막차가» 로 읽힌다. 실제로 그렇게 틀렸다.
//    그래서 **누른 그 순간에** 기록한다.
const PICK_BASIS={{}};
cks.forEach(c=>c.addEventListener('change',()=>{{
  if(c.checked) PICK_BASIS[c.dataset.k]=c.dataset.basis||'';
  else delete PICK_BASIS[c.dataset.k];
  cks.forEach(o=>{{ if(o!==c&&o.dataset.k===c.dataset.k) o.checked=c.checked; }});
  sync();
}}));
// 전체 선택은 **자기 표 안에서만** 동작한다. 광고탭 전체를 한 번에 켜면
// 90개가 넘게 잡히는데, 그건 사무소가 의도한 동작일 수 없다.
// 🔴 면마다 표가 있으므로 «전체 선택» 도 면마다 하나씩이다. id 로 잡으면
//    첫 번째(모바일 면)만 동작하고 PC 면에서는 눌러도 아무 일이 없다.
document.querySelectorAll('.allck').forEach(allck=>{{
 allck.addEventListener('change',e=>{{
  const tb=allck.closest('table');
  const mine=[...tb.querySelectorAll('.adck')];
  mine.forEach(c=>{{
    c.checked=e.target.checked;
    cks.forEach(o=>{{ if(o.dataset.k===c.dataset.k) o.checked=c.checked; }});
  }});
  sync();
 }});
}});
// 독 접기 — 표를 넓게 보고 싶을 때. 접어도 요약 세 칸은 남는다.
const pdFold=document.getElementById('pdFold'), pdBody=document.getElementById('pdBody');
if(pdFold && pdBody) pdFold.addEventListener('click',()=>{{
  const 접힘 = pdBody.hasAttribute('hidden');
  if(접힘) pdBody.removeAttribute('hidden'); else pdBody.setAttribute('hidden','');
  pdFold.textContent = 접힘 ? '접기 ▴' : '펴기 ▾';
  pdFold.setAttribute('aria-expanded', 접힘 ? 'true' : 'false');
}});
document.getElementById('pkCopy').addEventListener('click',async()=>{{
  const t=document.getElementById('pkText'), m=document.getElementById('pkMsg');
  try{{ await navigator.clipboard.writeText(t.value); m.textContent='복사했습니다 ✓'; }}
  catch(e){{ t.select(); m.textContent='Ctrl+C 를 눌러 주세요'; }}
}});
sync();


// ── 더보기 ─────────────────────────────────────────────────────────
// 표마다 상위 N개만 보이고 나머지는 `tr.xtra[hidden]` 로 이미 그려져 있다.
// 누르면 펼치고, 다시 누르면 접는다. 접을 수 있어야 한다 — 398행을 펼친 뒤
// 되돌릴 방법이 없으면 화면을 다시 읽어야 한다.
document.querySelectorAll('.morebtn').forEach(b=>{{
  const box=b.closest('section');
  // 표(`tr.xtra`)가 기본이고, `data-sel` 이 있으면 그 선택자를 쓴다(글감 카드 등).
  const sel=b.dataset.sel;
  const tbl=b.parentElement.previousElementSibling;
  // 🔴 **목록을 불러올 때 한 번 잡아 두면 안 된다** (2026-08-27).
  //    기기 기준으로 다시 줄을 세우면 `.xtra` 가 누구인지 바뀐다. 옛 목록을
  //    들고 있으면 더보기가 **다른 기기 검색어**를 펼치고, 새로 밀려난 줄은
  //    영영 안 나온다. 누를 때마다 다시 찾는다.
  const 찾기 = () => sel ? [...box.querySelectorAll(sel)]
    : (tbl ? [...tbl.querySelectorAll('tr.xtra')] : []);
  if(!찾기().length){{ b.parentElement.hidden=true; return; }}
  const what=b.dataset.what||'검색어';
  let open=false;
  b.addEventListener('click',()=>{{
    open=!open;
    const rows=찾기();
    const n=rows.length;
    rows.forEach(r=>r.hidden=!open);
    b.innerHTML = open ? '접기 ▴'
      : `${{what}} <b>${{n}}개</b> 더 보기 ▾`;
    // 접을 때는 표 머리로 돌려보낸다. 안 그러면 화면이 붕 뜬 자리에 남는다.
    if(!open && tbl) tbl.scrollIntoView({{behavior:'smooth',block:'nearest'}});
  }});
}});

// ── 성과 추세 단위 전환 (일간/주간/월간) ─────────────────────────────
// 세 벌은 **파이썬이 미리 만들어 뒀다.** 여기서는 보이기만 바꾼다 —
// 집계 로직이 두 곳에 생기면 언젠가 어긋난다 (#043 과 같은 구조).
document.querySelectorAll('.tbtn').forEach(b=>b.addEventListener('click',()=>{{
  const u=b.dataset.u, box=b.closest('section');
  box.querySelectorAll('.tbtn').forEach(x=>
    x.setAttribute('aria-current', x.dataset.u===u ? 'true':'false'));
  box.querySelectorAll('.tpane').forEach(p=>{{ p.hidden = p.dataset.u!==u; }});
}}));

// ── 광고 면(모바일 / PC) 첫 적용 ────────────────────────────────────
// 🔴 **여기서 부른다.** devApply 는 `$`·`moreSync`·`grpPaint`(→`ADGROUPS`)를
//    쓰는데 그것들이 전부 이 위에서 `let`/`const` 로 선언돼 있다. 더 위에서
//    부르면 TDZ 로 터지고, 터지면 그 아래 스크립트가 전부 멈춘다.
// 성과·광고 관리 탭에서도 면을 바꿀 수 있다. 광고 탭은 좌측 탭이 그 일을 한다.
//
// 🔴 `buildSecNav` 를 **함께** 다시 부른다. 면이 바뀌면 그 탭에 보일 섹션
//    목록 자체가 달라지는데, `applySub()` 만 부르면 왼쪽 목록이 옛 면의
//    것으로 남는다 — 목록과 화면이 다른 말을 하게 된다 (#034).
function setFace(d){{
  if(!d || d===DEVMODE) return;
  // 🔴 **보던 자리에 머무르게 한다** (2026-08-28). 「PC 그룹에서 손볼 것」만
  //    보고 있다가 모바일로 바꾸면, 그 섹션이 사라지므로 `CURSUB` 가 무효가
  //    되고 화면이 「전체 보기」로 튄다. 사무소는 «내가 뭘 눌렀길래» 하게 된다.
  //    같은 자리의 반대편 면은 `data-rank` 가 같으므로 그것으로 찾아간다.
  const 옛 = CURSUB ? document.getElementById(CURSUB) : null;
  const 자리 = 옛 && 옛.dataset.dev ? 옛.dataset.rank : null;
  DEVMODE=d;
  buildSecNav(CURGROUP);
  if(자리){{
    const 새 = SECS.find(el=>el.dataset.g===CURGROUP
                          && el.dataset.dev===DEVMODE && el.dataset.rank===자리);
    if(새 && 새.id){{ CURSUB=새.id; applySub();
      try{{ localStorage.setItem('chiyu.sub.'+CURGROUP, CURSUB); }}catch(e){{}} }}
  }}
  devApply();
  try{{ localStorage.setItem('chiyu.face', d); }}catch(e){{}}
}}
document.querySelectorAll('.devsw button').forEach(b=>
  b.addEventListener('click',()=>setFace(b.dataset.dev)));

// ── 성과 탭: 고른 검색어 내리기 · 다시 켜기 ─────────────────────────
//
// 🔴 **화면은 검색어 «이름» 만 보낸다.** 키워드 ID 는 서버가 계정에서 다시
//    조회해 맞춘다(`chiyu/adpause.py`). 대시보드는 며칠 전 것일 수 있고,
//    그 사이 키워드가 지워졌거나 다른 그룹으로 옮겨졌을 수 있다 —
//    옛 ID 를 그대로 보내면 **엉뚱한 키워드를 내린다.**
function pfPicked(){{
  const seen=new Set();
  return [...document.querySelectorAll('.pfck:checked')]
    .filter(c=>{{ if(seen.has(c.dataset.k)) return false; seen.add(c.dataset.k); return true; }})
    .map(c=>c.dataset.k);
}}
function pfSync(){{
  const on=pfPicked(), dock=document.getElementById('pauseDock');
  const n=document.getElementById('pfN');
  if(n) n.textContent=on.length+'개';
  if(dock) dock.hidden = !(CURGROUP==='perf' && on.length);
}}
document.querySelectorAll('.pfck').forEach(c=>c.addEventListener('change',()=>{{
  // 같은 검색어가 면별 표와 합계 표에 둘 다 있다. 한 곳에서 누르면 같이 켜진다.
  document.querySelectorAll('.pfck').forEach(o=>{{
    if(o!==c && o.dataset.k===c.dataset.k) o.checked=c.checked; }});
  pfSync();
}}));
async function pfCall(pause){{
  const kws=pfPicked();
  const out=document.getElementById('pfOut'), msg=document.getElementById('pfMsg');
  if(!kws.length) return;
  out.style.display=''; out.innerHTML='<span class="muted">계정에서 확인하는 중…</span>';
  try{{
    // ① 먼저 미리보기 — 계정에 정말 있는지 본다. 없는 것은 이유와 함께 나온다.
    const pre=await api('/api/ads/pause/plan',{{keywords:kws,pause:pause}});
    const 찾음=(pre['찾음']||[]), 못=(pre['못찾음']||[]);
    let h='<b>'+(pause?'내릴':'켤')+' 검색어 '+찾음.length+'개</b>';
    if(못.length) h+='<p class="muted" style="font-size:11.5px">계정에서 못 찾은 '
      +못.length+'개 — '+못.map(x=>E2(x['키워드'])).join(', ')+'</p>';
    if(pre['데모']) h+='<p style="color:var(--warn);font-size:12px">⚠️ 지금 성과는 '
      +'<b>예시 데이터</b>라 실행할 수 없습니다. 실측을 받은 뒤에 눌러 주세요.</p>';
    out.innerHTML=h;
    if(!찾음.length || pre['데모']) return;
    // ② 사람이 한 번 더 확인한다. 돈이 나가는 쪽은 아니지만 계정을 바꾼다.
    const 확인=await new Promise(r=>{{
      const b=document.createElement('button');
      b.className='btn'; b.textContent=(pause?'정말 내립니다':'정말 켭니다')+' ('+찾음.length+'개)';
      b.onclick=()=>{{ b.disabled=true; r(true); }};
      out.appendChild(document.createElement('br')); out.appendChild(b);
    }});
    if(!확인) return;
    msg.textContent=(pause?'내리는':'켜는')+' 중…';
    const res=await api('/api/ads/pause',{{keywords:kws,pause:pause,confirm:true}});
    msg.textContent='';
    out.innerHTML='<b>'+E2(res['작업'])+' 완료</b> — 요청 '+res['요청']
      +'개 중 <b>'+res['확인']+'개 확인</b>'
      +(res['검증됨']?' (계정에서 다시 조회해 확인했습니다)'
                     :' <span style="color:var(--alert)">일부가 확인되지 않았습니다</span>')
      +'<p class="muted" style="font-size:11.5px">「데이터 갱신 → 광고 성과」를 다시 '
      +'돌리시면 화면에도 반영됩니다.</p>';
  }}catch(e){{
    msg.textContent='';
    out.innerHTML='<span style="color:var(--alert)">요청이 실패했습니다 — '
      +E2(e.message)+'</span>';
  }}
}}
function E2(x){{ const d=document.createElement('div'); d.textContent=x==null?'':x; return d.innerHTML; }}
if(document.getElementById('pfDown'))
  document.getElementById('pfDown').onclick=()=>pfCall(true);
if(document.getElementById('pfUp'))
  document.getElementById('pfUp').onclick=()=>pfCall(false);
pfSync();

DEVREADY=true;
devApply();
</script>
</body>
</html>"""


def check_js(html: str) -> bool:
    """만들어진 HTML 의 자바스크립트에 문법 오류가 없는지 본다.

    🔴 왜 필요한가. 템플릿이 f-string 이라 `\n` 같은 이스케이프가 한 겹 더 벗겨져
    **문자열 안에 진짜 줄바꿈**이 들어가는 사고가 세 번 났다. 그러면
    `SyntaxError` 로 **스크립트 전체가 죽는다** — 갱신 패널도 복사 버튼도 안 뜬다.
    화면은 멀쩡해 보이는데 아무것도 동작하지 않아서 **알아채기 어렵다.**

    node 가 없으면 조용히 건너뛴다. 검사는 있으면 좋은 것이지 필수 의존성이 아니다.
    """
    import re
    import shutil
    import subprocess
    import tempfile

    node = shutil.which("node")
    if not node:
        return True
    js = "".join(m.group(1) for m in re.finditer(r"<script>(.*?)</script>", html, re.S))
    if not js.strip():
        return True
    with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8",
                                     delete=False) as f:
        f.write(js)
        path = f.name
    try:
        pr = subprocess.run([node, "--check", path], capture_output=True,
                            text=True, encoding="utf-8", errors="replace", timeout=30)
        if pr.returncode != 0:
            print("  🔴 자바스크립트 문법 오류 — 대시보드의 버튼이 전부 동작하지 않습니다.")
            for line in (pr.stderr or "").splitlines()[:6]:
                print("     " + line)
            return False
        print(f"  자바스크립트 문법 확인 OK ({len(js):,}자)")
        return True
    finally:
        Path(path).unlink(missing_ok=True)


def check_dom(html: str) -> bool:
    """JS 가 참조하는 요소가 **실제로 화면에 있는지** 본다.

    🔴 왜 문법 검사만으로는 부족한가 (2026-08-21).
        섹션을 지운 뒤 `document.querySelector('.tab').dataset` 가 남아 있었다.
        `.tab` 이 사라졌으니 `null.dataset` 으로 **실행 중에** 터진다.
        문법은 멀쩡해서 `node --check` 는 통과한다. 그런데 이 예외 하나로
        **그 아래 모든 스크립트가 멈춘다** — 갱신 패널·광고 등록·복사 버튼 전부.
        화면은 정상으로 보이므로 사람이 눌러보기 전에는 모른다.

    동적으로 만들어지는 요소는 예외로 둔다(`DYNAMIC`).
    """
    import re

    # JS 가 런타임에 만들어 넣는 것들. 빌드 시점 HTML 에 없는 게 정상이다.
    DYNAMIC = {".rfB", "#adGo", "#rfBody", "#adOut"}

    # 🔴 **재료가 있을 때만 그려지는 것** (2026-08-28). `DYNAMIC` 과 다르다 —
    #    저건 «JS 가 나중에 만든다» 이고 이건 «데이터가 되면 파이썬이 그린다» 다.
    #    둘을 한 통에 넣으면 «영영 안 그려지는 것» 을 못 잡는다.
    #
    #    쓸 수 있는 조건이 하나 있다: **`querySelectorAll` 로만 쓸 것.**
    #    없으면 빈 목록이라 `forEach` 가 조용히 넘어간다. `querySelector` 는
    #    `null` 을 주고 그 아래가 전부 멈추므로 여기 넣으면 안 된다.
    CONDITIONAL = {
        # 성과·광고관리 탭의 기기 면 전환. 성과 데이터를 기기용 광고그룹으로
        # 가를 수 있을 때만 그린다 (`perfview.device_note`). 지금 계정은
        # 그룹 이름이 기기를 안 가리켜 «불가» 라 안 그려진다.
        ".devsw button",
        # 성과 데이터가 있을 때만 그려지는 조각들. 모두 querySelectorAll 로만
        # 사용하고, 비어 있으면 이벤트 등록과 체크 개수 계산이 자연스럽게 0이 된다.
        ".pfck", ".pfck:checked", ".tbtn", ".tpane",
    }

    js = "".join(m.group(1) for m in re.finditer(r"<script>(.*?)</script>", html, re.S))
    # ⚠️ 주석을 먼저 걷어낸다. 안 그러면 "이런 코드가 사고를 냈다"고 적어 둔
    #    주석 속 선택자까지 잡아서 오탐이 난다 (실제로 한 번 걸렸다).
    js = re.sub(r"/\*.*?\*/", "", js, flags=re.S)
    js = re.sub(r"(?m)^\s*//.*$", "", js)

    classes = set()
    for m in re.finditer(r'class="([^"]*)"', html):
        classes.update(m.group(1).split())

    missing = []
    for i in sorted(set(re.findall(r"getElementById\('([^']+)'\)", js))):
        if f"#{i}" not in DYNAMIC and f'id="{i}"' not in html:
            missing.append(f"#{i}")
    for sel in sorted(set(re.findall(r"querySelector(?:All)?\('([^']+)'\)", js))):
        if sel in DYNAMIC:
            continue
        if sel in CONDITIONAL:
            # 조건부는 **전수 조회로만** 써야 한다. 하나 집기로 쓰면 null 이 난다.
            if re.search(r"querySelector\('" + re.escape(sel) + r"'\)", js):
                missing.append(f"{sel} (조건부인데 querySelector 로 씀 — "
                               f"없을 때 null 이 됩니다)")
            continue
        # ⚠️ 선택자는 `.box.key[data-one]` 처럼 **복합**일 수 있다.
        #    통째로 비교하면 멀쩡한 것을 없다고 한다 (실제로 두 번 걸렸다).
        #    조각으로 쪼개서 **각 조각이 다 있는지** 본다.
        #
        # 🔴 `:not(...)` 은 **없어야 정상인 것**을 가리킨다 (2026-08-27).
        #    한때 `tr.xtra:not([data-devhide])` 가 있었는데 `data-devhide` 는 JS 가
        #    런타임에 붙이는 표시라 빌드 시점 HTML 에 있을 리가 없었다. 그걸
        #    «없는 요소» 로 신고하면 검사기가 **멀쩡한 코드를 막는다.**
        #    (그 선택자 자체는 지웠지만 규칙은 남긴다 — 또 쓰게 된다.) 걷어내고 본다.
        sel = re.sub(r":not\([^)]*\)", "", sel)
        # 🔴 `:checked`·`:hover` 같은 **상태**는 요소가 아니다 (2026-08-30).
        #    `.pfck:checked` 를 «없는 조각» 으로 신고했다 — `.pfck` 는 화면에
        #    있고 «체크됨» 은 사람이 누른 뒤에 생긴다. `:not()` 때와 같은 종류다.
        #    검사기의 오탐은 검사기를 끄게 만든다.
        sel = re.sub(r":[a-z-]+(\([^)]*\))?", "", sel)
        parts = re.findall(r'[.#\[][^.#\[]+', sel) or [sel]
        gone = []
        for part in parts:
            if part.startswith("."):
                # class="mini adck" 처럼 여러 클래스가 붙으므로 목록으로 비교한다.
                ok = part[1:] in classes
            elif part.startswith("#"):
                ok = f'id="{part[1:]}"' in html
            elif part.startswith("["):
                ok = part.strip("[]").split("=")[0].strip('"') in html
            else:
                ok = f"<{part}" in html
            if not ok:
                gone.append(part)
        if gone:
            missing.append(f"{sel} (없는 조각: {', '.join(gone)})")

    # 🔴 **순서**도 본다 (2026-08-23).
    #
    #    위 검사는 "HTML 어딘가에 있는가"만 본다. 그런데 인라인 <script> 는
    #    자기 **아래를 아직 파싱하지 않은 상태로** 실행된다. 스크립트 뒤에 둔
    #    요소는 존재하지만 `getElementById` 가 **null 을 돌려준다.**
    #
    #    실제로 `#pkBar`(고른 검색어 개수를 띄우는 막대)를 </script> 뒤에
    #    두는 바람에 막대가 아예 안 떴다. **예외도 안 나서** 위 검사도,
    #    문법 검사도 전부 통과했다 — 사람이 눌러 보고서야 알았다.
    #
    #    동적으로 만들어지는 것(`DYNAMIC`)은 원래 나중에 생기므로 뺀다.
    script_at = html.rfind("<script>")
    before = html[:script_at] if script_at > 0 else html
    late = []
    for i in sorted(set(re.findall(r"getElementById\('([^']+)'\)", js))):
        if f"#{i}" in DYNAMIC:
            continue
        if f'id="{i}"' in html and f'id="{i}"' not in before:
            late.append(f"#{i}")
    if late:
        print(f"  🔴 스크립트보다 **뒤**에 있어 null 이 됩니다: {', '.join(late)}")
        print("     → 해당 요소를 <script> 앞으로 옮기세요.")
        missing.extend(late)

    if missing:
        print(f"  🔴 화면에 없는 요소를 JS 가 참조합니다: {', '.join(missing)}")
        print("     querySelector 가 null 을 돌려주면 그 아래 스크립트가 전부 멈춥니다.")
        return False
    print("  DOM 참조 확인 OK")
    return True


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    from datetime import datetime
    age = (datetime.now() - datetime.fromtimestamp(KW.stat().st_mtime)).days
    print(f"입력: {KW.name}  ({age}일 전 생성)")
    if age > 35:
        print("  ⚠️ 키워드 데이터가 한 달을 넘었습니다. python run.py 로 새로 뽑으세요.")
    # 화면이 실제로 읽는 파일만 확인한다. 안 쓰는 파일을 여기 두면
    # "없음" 경고가 뜨는데 정작 화면은 멀쩡해서 사람이 혼란스러워진다.
    for extra in ("작성지원.json",):
        f = ARCHIVE / extra
        if not f.exists():
            print(f"  ⚠️ {extra} 없음 — 관련 섹션이 비어서 나옵니다")
        else:
            d = (datetime.now() - datetime.fromtimestamp(f.stat().st_mtime)).days
            print(f"입력: {extra}  ({d}일 전 생성)")

    html = build()
    OUT.write_text(html, encoding="utf-8")
    print(f"저장: {OUT}  ({OUT.stat().st_size/1024:.0f} KB)")
    ok = check_js(html)
    ok = check_dom(html) and ok
    if not ok:
        print("  ⚠️ 위 문제를 고치기 전에는 대시보드 버튼이 동작하지 않습니다.")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
