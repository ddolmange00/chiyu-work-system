"""운영 대시보드 — 12기능을 한 화면에서 확인한다.

## 이 파일이 따로 있는 이유

`build_html.py` 는 **평가위원과 사무소를 위한 분석 보고서**다. 근거·통계·차트가
중심이고 1,500줄이 넘는다. 이 파일은 다른 것을 만든다 — **노무사가 매일 10초 보는
운영 화면**이다.

두 화면의 규칙이 정반대다.

    분석 보고서 : 근거를 최대한 보여준다. 숫자가 많을수록 좋다
    운영 화면   : 결정할 것만 보여준다. 숫자가 적을수록 좋다

한 파일에 섞으면 둘 다 나빠진다.

## 데이터 출처

`output/키워드발굴_*.xlsx` 가 있으면 그것을 쓰고, 없으면 **데모 데이터**로 만든다.
사무소 계정 키가 아직 없어(T-03) 실제 수집을 돌릴 수 없기 때문이다.
데모로 만든 화면에는 상단에 그 사실이 크게 붙는다 — 데모 숫자를 실측으로 읽으면
안 된다(설계 원칙 2).

## 화면 구성

    1. 오늘 결정할 것   최대 3장. 차트 없음, 마케팅 용어 없음
    2. 현황 한 줄       지금 몇 단계이고 올라가려면 무엇이 필요한가
    3. 자세히           기능별 근거표. 접혀 있다 — 평소엔 안 본다
"""

from __future__ import annotations
import sys as _sys, pathlib as _pathlib  # noqa: E402
# embeddable 파이썬은 ._pth 때문에 작업 폴더를 sys.path 에 넣지 않는다.
# 설치본에서 옆 모듈을 못 찾는 것을 막는다.
_here = str(_pathlib.Path(__file__).resolve().parent)
if _here not in _sys.path:
    _sys.path.insert(0, _here)


import argparse
import html
import sys
from datetime import date
from pathlib import Path

import pandas as pd

from chiyu import (adpush, adscore, analyze, bidcurve, bidfloor, bridge,
                   channel, daypart, decisions, divergence, hidden, ladder,
                   scout, wallet)
from chiyu.config import Settings
from chiyu.paths import output_dir
from chiyu.seeds import Vocabulary, generate_seeds

ARCHIVE = output_dir()
OUT = ARCHIVE / "치유_운영대시보드.html"


# ──────────────────────────────────────────────────────────── 데이터

def load_or_demo(settings: Settings, say) -> tuple[pd.DataFrame, bool]:
    """최신 수집 결과를 읽거나, 없으면 데모 데이터를 만든다."""
    files = sorted(ARCHIVE.glob("키워드발굴_*.xlsx")) if ARCHIVE.exists() else []
    if files:
        latest = files[-1]
        say(f"[데이터] {latest.name} 를 읽습니다.")
        try:
            # 현재 리포트 계약의 시트명은 `전체키워드`다. 구버전 파일도 읽을 수
            # 있도록 실제 시트 목록을 확인한 뒤 이름을 고른다.
            sheets = pd.ExcelFile(latest).sheet_names
            sheet = "전체키워드" if "전체키워드" in sheets else "전체"
            df = pd.read_excel(latest, sheet_name=sheet)
            return df, False
        except Exception as exc:  # noqa: BLE001
            say(f"  ! 읽기 실패({exc}). 데모 데이터로 대체합니다.")

    say("[데이터] 수집 결과가 없어 **데모 데이터**로 만듭니다.")
    from chiyu.mock import MockNaverAdsClient

    client = MockNaverAdsClient(settings)
    vocab = Vocabulary.load()
    plan = generate_seeds(vocab)
    # broad 는 발굴용, exact 는 확인용. 데모에서는 둘 다 조금씩 섞어
    # 공개·미공개 구간이 함께 나오게 한다.
    seeds = plan.broad[:40] + plan.exact[:40]
    rows = client.related_keywords(seeds)
    df = analyze.build_dataframe(rows, vocab)

    # 공개 구간은 정상 경로로, 미공개 구간은 hidden 경로로 진입가를 채운다.
    df = analyze.enrich_cpc(df, client, settings, progress=say)
    df = hidden.enrich(df, client, progress=say)
    return df, True


def demo_doc_counts(df: pd.DataFrame) -> dict[str, int]:
    """블로그 문서수 데모값. 키워드 해시 기반이라 실행마다 같다."""
    import hashlib

    out = {}
    for kw in df["키워드"].astype(str):
        h = int(hashlib.md5(f"blog|{kw}".encode()).hexdigest()[:8], 16)
        out[kw] = h % 60_000
    return out


# ──────────────────────────────────────────────────────────── HTML

CSS = """
:root{--bg:#FBFAF7;--card:#FFF;--ink:#1B211E;--ink-soft:#4A554F;--ink-faint:#8A938E;
--rule:#E4E0D8;--accent:#2E7D5B;--accent-bg:#E8F3ED;--alert:#A03A28;--alert-bg:#F6E7E3;
--warn:#8A6218;--warn-bg:#F5EDDC}
:root:not([data-theme=light]) @media(prefers-color-scheme:dark){}
@media(prefers-color-scheme:dark){:root:not([data-theme=light]){
--bg:#141816;--card:#1B211E;--ink:#E8EAE8;--ink-soft:#A8B2AC;--ink-faint:#727C76;
--rule:#2A322D;--accent:#6FBFA4;--accent-bg:#1C302A;--alert:#E08B78;--alert-bg:#33211D;
--warn:#D9AF62;--warn-bg:#2E2718}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);
font:15px/1.65 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif}
.wrap{max-width:940px;margin:0 auto;padding:28px 20px 80px}
h1{font-size:22px;margin:0 0 4px}
.sub{color:var(--ink-faint);font-size:13px;margin-bottom:22px}
.demo{background:var(--warn-bg);color:var(--warn);border:1px solid var(--warn);
border-radius:4px;padding:12px 16px;margin-bottom:22px;font-size:13.5px;font-weight:700}
.line{background:var(--card);border:1px solid var(--rule);border-radius:6px;
padding:16px 18px;margin-bottom:22px;font-size:15px;line-height:1.7}
h2{font-size:15px;margin:30px 0 12px;color:var(--ink-soft);
text-transform:none;letter-spacing:0}
.card{background:var(--card);border:1px solid var(--rule);border-left:3px solid var(--accent);
border-radius:6px;padding:18px 20px;margin-bottom:14px}
.card.auto{border-left-color:var(--warn)}
.card h3{margin:0 0 8px;font-size:16.5px;line-height:1.45}
.card p{margin:0 0 12px;color:var(--ink-soft);font-size:14px}
.eg{font-size:12.5px;color:var(--ink-faint);margin:-6px 0 12px}
.opts{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}
.opt{font:inherit;font-size:13.5px;font-weight:700;padding:9px 18px;border:1px solid var(--accent);
border-radius:4px;background:transparent;color:var(--accent);cursor:pointer}
.opt:first-child{background:var(--accent);color:#fff}
.opt:hover{opacity:.85}
.opt.armed{background:var(--alert);border-color:var(--alert);color:#fff}
.lim{font-size:12.5px;color:var(--ink-faint);border-top:1px dashed var(--rule);
padding-top:10px;margin:0}
.none{color:var(--ink-faint);padding:20px;text-align:center;
border:1px dashed var(--rule);border-radius:6px}
details{background:var(--card);border:1px solid var(--rule);border-radius:6px;
margin-bottom:10px}
summary{padding:13px 18px;cursor:pointer;font-weight:700;font-size:14px}
summary::marker{color:var(--ink-faint)}
.body{padding:0 18px 16px;overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:13px}
th,td{padding:6px 10px;border-bottom:1px solid var(--rule);text-align:left;white-space:nowrap}
th{color:var(--ink-faint);font-weight:700;font-size:12px}
td.n{text-align:right;font-variant-numeric:tabular-nums}
.tag{display:inline-block;padding:1px 7px;border-radius:3px;font-size:11.5px;font-weight:700}
.t-ad{background:var(--accent-bg);color:var(--accent)}
.t-co{background:var(--warn-bg);color:var(--warn)}
.t-sk{background:var(--alert-bg);color:var(--alert)}
.t-un{background:var(--rule);color:var(--ink-faint)}
.note{font-size:12.5px;color:var(--ink-faint);margin:10px 0 0;line-height:1.6}
.warnbox{background:var(--alert-bg);color:var(--alert);border-radius:4px;
padding:10px 14px;font-size:13px;font-weight:700;margin:10px 0}
"""

JS = """
// 결정 카드는 여기서 아무것도 실행하지 않는다.
// 실제 집행은 serve.py 의 관문(계정 진단·한도·CSRF·두 번 누르기)을 지나야 한다.
// 이 화면은 '무엇을 묻는지'를 보여주는 곳이다.
document.querySelectorAll('.opt').forEach(b=>{
  b.onclick=()=>{
    const card=b.closest('.card');
    const msg=card.querySelector('.picked');
    if(msg) msg.textContent='선택: '+b.textContent+'  (데모 화면이라 실제로 실행되지 않습니다)';
  };
});
"""


def E(x) -> str:
    return html.escape(str(x if x is not None else ""))


def card_html(c: dict) -> str:
    if not c.get("가능"):
        return ""
    auto = " auto" if c.get("자동") else ""
    p = [f'<div class="card{auto}"><h3>{E(c["제목"])}</h3>']
    if c.get("설명"):
        p.append(f'<p>{E(c["설명"])}</p>')
    if c.get("예시"):
        p.append(f'<p class="eg">예: {E(", ".join(map(str, c["예시"][:3])))}</p>')
    if c.get("옵션"):
        p.append('<div class="opts">')
        for o in c["옵션"]:
            p.append(f'<button class="opt">{E(o["표시"])}</button>')
        p.append('</div><p class="eg picked"></p>')
    if c.get("한계"):
        p.append(f'<p class="lim">※ {E(c["한계"])}</p>')
    p.append("</div>")
    return "".join(p)


def table_html(df: pd.DataFrame, cols: list[str], limit: int = 15) -> str:
    if df is None or df.empty:
        return '<p class="note">보여줄 행이 없습니다.</p>'
    cols = [c for c in cols if c in df.columns]
    d = df[cols].head(limit)
    head = "".join(f"<th>{E(c)}</th>" for c in cols)
    rows = []
    for _, r in d.iterrows():
        tds = []
        for c in cols:
            v = r[c]
            num = isinstance(v, (int, float)) and not isinstance(v, bool)
            if c == "채널":
                k = {"광고": "t-ad", "콘텐츠": "t-co", "광고+콘텐츠": "t-ad",
                     "건너뜀": "t-sk"}.get(str(v), "t-un")
                tds.append(f'<td><span class="tag {k}">{E(v)}</span></td>')
            elif num and not pd.isna(v):
                tds.append(f'<td class="n">{v:,.0f}</td>' if float(v).is_integer()
                           else f'<td class="n">{v:,.1f}</td>')
            else:
                tds.append(f"<td>{E('' if pd.isna(v) else v)}</td>")
        rows.append("<tr>" + "".join(tds) + "</tr>")
    more = (f'<p class="note">…외 {len(df)-limit:,}행</p>' if len(df) > limit else "")
    return f"<table><tr>{head}</tr>{''.join(rows)}</table>{more}"


def section(title: str, body: str, open_: bool = False) -> str:
    o = " open" if open_ else ""
    return f'<details{o}><summary>{E(title)}</summary><div class="body">{body}</div></details>'


# ──────────────────────────────────────────────────────────── 조립

def compute(settings: Settings | None = None, say=lambda *_a, **_k: None) -> dict:
    """계산만 한다. HTML 도 콘솔 API 도 이 결과를 쓴다.

    화면마다 따로 계산하면 같은 키워드의 등급이 화면마다 달라진다. 그래서 계산은
    여기 한 곳이고, 렌더는 각자 한다.
    """
    settings = settings or Settings.load()
    df, is_demo = load_or_demo(settings, say)
    say(f"  {len(df):,}행")

    # ── 각 기능 실행 ───────────────────────────────────────────
    counts = demo_doc_counts(df)
    scale = divergence.build_scale(df, counts, label="전체 합본")
    df = divergence.attach(df, counts, scale=scale)

    # #1 미공개 롱테일
    t_hidden_all = hidden.build(df, cap=99_999)
    # #45 상한 곡선 — 롱테일 지갑 예산 기준
    wal = wallet.split(adpush.month_ceiling(), longtail_share=0.9)
    curve = bidcurve.scan(t_hidden_all, budget=wal["longtail"])
    rec = bidcurve.recommend(curve, budget=wal["longtail"])
    cap = rec["상한"] or adpush.bid_ceiling()
    t_hidden = hidden.build(df, cap=cap, budget=wal["longtail"])

    # #5 채널 배정
    routed = channel.route(df, bid_cap=cap, blog_ceiling=30_000)
    ch = channel.summary(routed)

    # #8 생활어 브릿지
    mapping = bridge.load_map()
    seeds_b = bridge.build_seeds(mapping)
    ad_b = bridge.ad_candidates(seeds_b)
    suspects = bridge.suspect_entries(mapping)

    # #47 정찰
    scout_targets = scout.pick(seeds_b, n=5)
    scout_ok, scout_why = scout.ready(has_form_tracking=False, has_consult_log=False)

    # #3+#4 시간대 — 관측 데이터 없음
    empty_dp = daypart.observe(type("N", (), {"stats_breakdown": lambda *a, **k: []})(),
                               [], *daypart.month_range())

    # #42+#52 사다리
    st = ladder.evaluate(0, has_form_tracking=False, has_consult_log=False)
    이번달지출 = int(t_hidden["월최대비용"].sum()) if not t_hidden.empty else 0

    # #15 결정 카드
    cards = [
        ladder.as_card(st),
        bidcurve.as_card(curve, current_cap=adpush.bid_ceiling(), budget=wal["longtail"]),
        hidden.as_card(t_hidden, cap),
        bridge.as_card(mapping),
        scout.as_card(scout_targets),
    ]
    deck = decisions.build(cards)

    return {
        "df": df, "is_demo": is_demo, "deck": deck, "cap": cap, "wal": wal,
        # `t_hidden` 은 고른 상한으로 이미 잘린 표다. 상한을 바꿔 가며 훑으려면
        # (입찰 상한 실험 — 계약 §12.1 what-if) **자르기 전 표**가 있어야 한다.
        # 여기서 이미 만들어 놓고 버리던 것이라 다시 계산하지 않는다.
        "t_hidden_all": t_hidden_all,
        "t_hidden": t_hidden, "curve": curve, "rec": rec, "routed": routed, "ch": ch,
        "mapping": mapping, "ad_b": ad_b, "suspects": suspects, "empty_dp": empty_dp,
        "scout_targets": scout_targets, "scout_ok": scout_ok, "scout_why": scout_why,
        "st": st, "month_spend": 이번달지출,
    }


def build(say=print) -> Path:
    data = compute(Settings.load(), say)
    df = data["df"]; is_demo = data["is_demo"]; deck = data["deck"]; cap = data["cap"]
    wal = data["wal"]; t_hidden = data["t_hidden"]; curve = data["curve"]; rec = data["rec"]
    routed = data["routed"]; ch = data["ch"]; mapping = data["mapping"]; ad_b = data["ad_b"]
    suspects = data["suspects"]; empty_dp = data["empty_dp"]
    scout_targets = data["scout_targets"]; scout_ok = data["scout_ok"]; scout_why = data["scout_why"]
    st = data["st"]; 이번달지출 = data["month_spend"]

    # ── 렌더 ───────────────────────────────────────────────────
    body = []
    if is_demo:
        body.append(
            '<div class="demo">⚠️ 데모 데이터입니다. 사무소 광고계정 키가 아직 '
            '없어(T-03) 실제 수집을 돌리지 못했습니다. '
            '<b>아래 숫자를 실측으로 읽지 마세요.</b> 화면 구조와 기능 동작만 보시면 됩니다.</div>')

    body.append(f'<div class="line">{E(ladder.as_line(st, 이번달지출, None))}</div>')

    body.append("<h2>오늘 결정할 것</h2>")
    if deck.오늘:
        body += [card_html(c) for c in deck.오늘]
        if deck.미룸:
            body.append(f'<p class="note">그 밖에 {len(deck.미룸)}건은 다음에 여쭙겠습니다.</p>')
    else:
        body.append('<div class="none">오늘 결정하실 것은 없습니다.</div>')

    body.append("<h2>자세히 — 근거</h2>")

    body.append(section(
        f"#1 미공개 롱테일 독점 · {len(t_hidden)}개 / 월 최대 "
        f"{int(t_hidden['월최대비용'].sum()) if not t_hidden.empty else 0:,}원",
        table_html(t_hidden, ["키워드", "진입가", "월최대비용", "검색의도", "근거"])
        + '<p class="note">검색량이 가려진 구간입니다. 대행사·경쟁사가 엑셀에서 '
          '지우는 줄이라 입찰 경쟁이 거의 없습니다. 다만 실제 노출이 0에 가까울 수도 '
          '있어, 3개월 뒤 실측으로 판정합니다.</p>", open_=False'.replace('", open_=False', ""),
        open_=True))

    body.append(section(
        f"#45 클릭 단가 상한 곡선 · 추천 {cap:,}원",
        table_html(curve, ["상한", "통과", "통과율", "월최대비용", "예산대비", "예산초과"], 20)
        + f'<p class="note">{E(rec["사유"])} 표의 금액은 상한선이지 예상치가 아닙니다 — '
          '실제로는 이보다 적게 씁니다.</p>'))

    body.append(section(
        f"#48 지갑 분리 · 롱테일 {wal['longtail']:,}원 / 생활어 {wal['common']:,}원",
        '<table><tr><th>지갑</th><th>월 상한</th><th>쓰임</th></tr>'
        f'<tr><td>롱테일</td><td class="n">{wal["longtail"]:,}</td>'
        '<td>진입가 70~수백원. 전부 켜는 것이 전략</td></tr>'
        f'<tr><td>생활어</td><td class="n">{wal["common"]:,}</td>'
        '<td>진입가 수천원. 선별 집중. 지금은 정찰용</td></tr></table>'
        '<p class="note">섞어 두면 생활어가 롱테일을 하루 만에 굶깁니다. '
        '클릭 한 번에 5,000원짜리와 120원짜리가 같은 예산을 두고 경쟁하기 때문입니다.</p>'))

    body.append(section(
        f"#5 채널 배정 · 광고 {ch['광고']+ch['광고+콘텐츠']} / 콘텐츠 {ch['콘텐츠']} / "
        f"건너뜀 {ch['건너뜀']} / 판정불가 {ch['판정불가']}",
        table_html(routed[routed["채널"] != channel.UNKNOWN],
                   ["키워드", "채널", "최소노출입찰가", "블로그문서수", "채널사유"])
        + '<p class="note">' + "<br>".join(E(x) for x in channel.limits()) + "</p>"))

    body.append(section(
        f"#8 생활어 브릿지 · 매핑 {len(mapping)}개 → 광고 후보 {len(ad_b)}개",
        table_html(ad_b, ["시드", "생활어", "상병", "결합"])
        + (f'<div class="warnbox">상병명이 아닌 것 같은 항목 {len(suspects)}건: '
           + ", ".join(f"{E(a)} → {E(b)}" for a, b, _ in suspects[:5]) + "</div>"
           if suspects else "")
        + '<p class="note">순수 생활어(예: 발바닥통증)는 광고 후보에서 뺐습니다. '
          '산재와 무관한 검색이 대부분이고 클릭당 수천 원이라, 정찰로 확인한 뒤에 켭니다.</p>'))

    body.append(section(
        "#2 진입가 유지 · 1위를 사지 않는다",
        '<table><tr><th>키워드</th><th>최소 진입가</th><th>1위 노출가</th><th>배율</th></tr>'
        '<tr><td>우울증산재불승인</td><td class="n">70</td><td class="n">5,900</td>'
        '<td class="n">84</td></tr>'
        '<tr><td>뇌졸중산재</td><td class="n">70</td><td class="n">9,340</td>'
        '<td class="n">133</td></tr>'
        '<tr><td>전주산재</td><td class="n">70</td><td class="n">12,380</td>'
        '<td class="n">177</td></tr></table>'
        '<p class="note">2026-08-21 실측. 1위 하나 살 돈으로 84~177개를 켤 수 있습니다. '
        f'매주 진입가를 다시 조회해 맞추되, 한 번에 총합의 '
        f'{int(bidfloor.MAX_RAISE_RATIO*100)}% 넘게는 올리지 않습니다 — 키워드마다 '
        '상한 이하여도 합계는 무한히 오를 수 있기 때문입니다.</p>'))

    body.append(section(
        "#3·#4 시간대·요일 배분 · 관측 대기",
        '<p class="note">' + "<br>".join(E(x) for x in daypart.warn(empty_dp)) + "</p>"))

    body.append(section(
        f"#47 생활어 소액 정찰 · 시작 가능? {'예' if scout_ok else '아니오'}",
        f'<div class="warnbox">{E(scout_why)}</div>' if not scout_ok else ""
        + table_html(scout_targets, ["시드", "생활어", "상병", "지출상한"])
        + '<p class="note">1만원 규모는 통계적으로 유의미한 표본이 아닙니다. '
          '방향만 봅니다. 판정 갈래는 시작 전에 정해 뒀습니다 — '
          '상담 1건 이상이면 유효, 클릭은 있는데 상담 0이면 랜딩 문제, '
          '클릭도 없으면 입찰가 문제.</p>'))

    body.append(section(
        f"#42·#52 예산 사다리 · 지금 {st['단계']}단계",
        '<table><tr><th>단계</th><th>월 예산</th><th>열리는 것</th></tr>'
        + "".join(f'<tr><td>{s[0]}단계{" ←지금" if s[0]==st["단계"] else ""}</td>'
                  f'<td class="n">{s[1]:,}</td><td>{E(s[2])}</td></tr>'
                  for s in ladder.STEPS)
        + "</table>"
        + f'<div class="warnbox">게이트 {st["게이트"].이름}: {E(st["게이트"].사유)}'
          + (f'<br>필요한 것: {E(st["게이트"].필요한것)}' if st["게이트"].필요한것 else "")
          + "</div>"
        + '<p class="note">0→1 게이트는 "성과가 좋은가"가 아니라 '
          '<b>"성과를 볼 수 있는가"</b>입니다. 전환을 못 세는 상태에서 예산을 10배로 '
          '올리면 좋아졌는지 나빠졌는지 알 수 없습니다. 그건 투자가 아니라 도박입니다.</p>'))

    if deck.경고:
        body.append('<h2>화면 규칙 점검</h2><div class="line">'
                    + "<br>".join(E(w) for w in deck.경고) + "</div>")

    doc = f"""<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>치유 운영 대시보드</title><style>{CSS}</style></head><body><div class="wrap">
<h1>노동법률사무소 치유 — 운영 대시보드</h1>
<div class="sub">{date.today()} · 결정할 것만 봅니다. 자세한 근거는 아래에 접어 뒀습니다.</div>
{"".join(body)}
</div><script>{JS}</script></body></html>"""

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(doc, encoding="utf-8")
    say(f"\n[완료] {OUT}  ({len(doc):,} bytes)")
    say(f"  결정 카드 {deck.n}장 · 미룸 {len(deck.미룸)}장")
    return OUT


def main() -> int:
    ap = argparse.ArgumentParser(description="운영 대시보드 생성")
    ap.add_argument("--open", action="store_true", help="생성 후 브라우저로 연다")
    args = ap.parse_args()
    path = build()
    if args.open:
        import webbrowser

        webbrowser.open(path.resolve().as_uri())
    return 0


if __name__ == "__main__":
    sys.exit(main())
