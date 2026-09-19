"""운영 패널 — 12기능을 기존 대시보드 안에 그린다.

## 왜 별도 모듈인가

`build_html.py` 는 이미 1,600줄이다. 거기에 다시 500줄을 붙이면 **찾기가 더
어려워진다.** 이 모듈은 HTML **조각**만 만들고, `build_html.py` 는 그것을
템플릿에 끼워 넣기만 한다. 그래서 이 파일은 단독으로 테스트할 수 있다.

## 어디에 붙는가

    today 그룹  결정 카드 · 현황 한 줄        번호 없이 맨 위
    ads 그룹    15~18번 섹션                 광고 운영
    why 그룹    19번 섹션                    다음 단계 판단

## 이 화면이 지키는 규칙

`decisions.py` 의 규칙을 그대로 따른다 — **마케팅 용어를 쓰지 않고, 답할 수 있는
질문만 한다.** `decisions.lint()` 가 카드를 검사하고, 위반이 있으면 화면 하단에
그대로 표시한다. 규칙을 주석으로만 적어두면 지켜지지 않는다.

기존 대시보드의 말투를 따른다 — 존댓말, 숫자에는 항상 그 숫자가 어디까지
유효한지 붙인다(설계 원칙 2).
"""

from __future__ import annotations

import html

import pandas as pd

from . import (adpush, bidcurve, bidfloor, bridge, channel, daypart,
               decisions, hidden, ladder, scout, wallet)


def E(x) -> str:
    return html.escape(str(x if x is not None else ""))


def _num(v) -> str:
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return "—"
    try:
        return f"{float(v):,.0f}"
    except (TypeError, ValueError):
        return E(v)


# 더보기로 펼칠 최대 행 수. build_html 의 같은 이름 상수와 뜻이 같다.
MORE_CAP = 400


def _table(df: pd.DataFrame, cols: list[tuple[str, str, bool]], limit: int = 12,
           pick=None, pick_col: str = "키워드", extra=None) -> str:
    """cols = [(열이름, 표시이름, 숫자여부)]

    `extra` 에 함수를 주면 **첫 열 뒤에** 그 결과가 붙는다 (광고 문구 초안 등).
    `pick` 에 `adpick.Picker` 를 주면 맨 앞에 **광고 등록 체크칸**이 붙는다.
    광고탭의 표는 전부 "여기에 켜면 됩니다"라고 말하므로 **말한 자리에서 바로
    켤 수 있어야** 한다. `키워드` 열이 없는 표에는 붙이지 않는다.
    """
    cols = [(c, l, n) for c, l, n in cols if df is not None and c in df.columns]
    if df is None or df.empty or not cols:
        return '<p class="muted">보여드릴 것이 없습니다.</p>'
    ck = pick if (pick is not None and pick_col in df.columns) else None
    # f-string 안에 역슬래시를 못 쓰므로(파이썬 3.9~3.11) 클래스는 밖에서 만든다.
    head = (ck.header() if ck else "") + "".join(
        '<th%s>%s</th>' % (' class="n"' if n else "", E(l)) for _, l, n in cols)
    # 🔴 잘라서 "…외 N개" 로 끝내지 않는다 (2026-08-26).
    #    15번은 **398개 중 12개**만 보여주고 나머지는 그냥 버렸다. 계산은 다 해
    #    놓고서다. 나머지를 `tr.xtra[hidden]` 으로 함께 그리고 버튼으로 편다.
    #    상한(`MORE_CAP`)은 둔다 — 데이터가 몇 배가 돼도 화면이 죽지 않게.
    body = []
    보임 = df.head(limit)
    나머지 = df.iloc[limit:limit + MORE_CAP]
    for 숨김, part in ((False, 보임), (True, 나머지)):
        for _, r in part.iterrows():
            tds = [ck.cell(r[pick_col])] if ck else []
            for i, (c, _, n) in enumerate(cols):
                v = r[c]
                cell = (f'<td class="n">{_num(v)}</td>' if n
                        else f"<td>{E('' if pd.isna(v) else v)}</td>")
                # 첫 열(검색어) 뒤에 광고 문구 초안을 접어 넣는다.
                if i == 0 and extra is not None and not n:
                    붙임 = extra(r) or ""
                    if 붙임:
                        cell = cell[:-len("</td>")] + 붙임 + "</td>"
                tds.append(cell)
            tag = '<tr class="xtra" hidden>' if 숨김 else "<tr>"
            body.append(tag + "".join(tds) + "</tr>")

    남은 = len(나머지)
    잘림 = len(df) - limit - 남은
    if 남은:
        더 = (f' <span class="muted">(전체 {len(df):,}개 중 '
              f'{limit + MORE_CAP:,}개까지만 담았습니다)</span>' if 잘림 > 0 else "")
        more = (f'<p class="morep"><button type="button" class="btn morebtn" '
                f'data-n="{남은}" data-what="검색어">'
                f'검색어 <b>{남은:,}개</b> 더 보기 ▾</button>{더}</p>')
    else:
        more = ""
    return (f'<div class="tw"><table><thead><tr>{head}</tr></thead>'
            f'<tbody>{"".join(body)}</tbody></table></div>{more}')


# ────────────────────────────────────────────────── 결정 카드 (today)

def cards_html(deck: decisions.Deck, line: str) -> str:
    """오늘 결정할 것 + 현황 한 줄. 번호 없는 최상단 블록."""
    p = ['<section data-g="today">',
         '<div class="box key" style="border-left-color:var(--accent)">',
         '<span class="lbl">지금 어디까지 왔나</span>',
         f"<p>{E(line)}</p></div>"]

    if not deck.오늘:
        p.append('<div class="box"><p class="muted">오늘 결정하실 것은 없습니다. '
                 "아래 항목들은 툴이 알아서 하고 있습니다.</p></div></section>")
        return "".join(p)

    p.append(f'<h2>오늘 결정하실 것 {deck.n}가지</h2>')
    p.append('<p class="muted">차트도 전문 용어도 없습니다. 읽고 고르시면 됩니다. '
             "고르지 않으셔도 아무 일도 일어나지 않습니다.</p>")

    for i, c in enumerate(deck.오늘, 1):
        p.append('<div class="box key" style="border-left-color:var(--accent)">')
        p.append(f'<span class="lbl">결정 {i} / {deck.n}</span>')
        p.append(f"<p><b>{E(c['제목'])}</b></p>")
        if c.get("설명"):
            p.append(f"<p>{E(c['설명'])}</p>")
        if c.get("예시"):
            p.append('<p class="muted">예: '
                     + E(", ".join(map(str, c["예시"][:3]))) + "</p>")
        if c.get("옵션"):
            p.append('<p style="margin:10px 0 6px">')
            for j, o in enumerate(c["옵션"]):
                cls = "btn" if j == 0 else "btn btn-o"
                p.append(f'<button class="{cls} opsopt" '
                         f'style="margin-right:6px">{E(o["표시"])}</button>')
            p.append('</p><p class="muted opspick"></p>')
        if c.get("한계"):
            p.append(f'<p class="muted">※ {E(c["한계"])}</p>')
        p.append("</div>")

    if deck.미룸:
        p.append(f'<p class="muted">그 밖에 {len(deck.미룸)}건은 다음에 여쭙겠습니다. '
                 "한 번에 세 가지 넘게 여쭙지 않습니다.</p>")
    p.append("</section>")
    return "".join(p)


# ────────────────────────────────────────────────── ads 그룹

def hidden_html(t_hidden: pd.DataFrame, curve: pd.DataFrame,
                rec: dict, cap: int, wal: dict, pick=None, adcopy_fn=None) -> str:
    """15번 — 미공개 롱테일 독점 (#1) + 단가 상한 곡선 (#45)."""
    s = hidden.summary(t_hidden, cap)
    표 = _table(t_hidden, [("키워드", "검색어", False), ("진입가", "최저 진입가", True),
                           ("월최대비용", "월 최대", True), ("검색의도", "성격", False)],
                pick=pick, extra=adcopy_fn)
    # 곡선 표는 16번과 함께 화면에서 뺐다. 계산은 상한을 정하는 데 계속 쓰인다.
    _곡선_미사용 = _table(curve[curve["통과"] > 0] if not curve.empty else curve,
                  [("상한", "상한", True), ("통과", "켜지는 개수", True),
                   ("월최대비용", "월 최대", True), ("예산대비", "지갑 대비 %", True)], 20)
    return f"""
<section data-g="ads" data-rank="90">
  <h2>검색량이 가려진 자리 — 검증되지 않은 실험</h2>

  <div class="box warn">
    <span class="lbl">🔴 먼저 정정합니다 — 「70원」은 가격이 아닙니다</span>
    <p>이 표의 진입가는 대부분 <b>70원</b>입니다. 저희는 이것을
    <b>“70원이면 광고가 보이기 시작한다”</b>는 뜻으로 읽고 이 전략을 세웠습니다.
    <b>그 해석이 틀렸습니다.</b></p>
    <p>확인해 봤습니다. <b>존재하지도 않는 말</b>을 네이버에 물어봤더니
    똑같이 70원이 나왔습니다.</p>
    <div class="tw" style="margin:10px 0"><table>
      <thead><tr><th>물어본 말</th><th class="n">네이버 답</th><th>뜻</th></tr></thead>
      <tbody>
        <tr><td>근로복지공단불승인</td><td class="n">70원</td><td class="muted">이 표의 검색어</td></tr>
        <tr><td><b>뿌슝빠슝산재불승인</b></td><td class="n"><b>70원</b></td>
            <td class="muted"><b>지어낸 말</b> — 세상에 없는 검색어</td></tr>
        <tr><td>산재불승인</td><td class="n">9,720원</td><td class="muted">경쟁이 있으면 진짜 값이 나옵니다</td></tr>
      </tbody>
    </table></div>
    <p><b>70원은 네이버 파워링크의 시스템 최저가</b>입니다. 줄 정보가 없을 때
    나오는 바닥값이지, <b>“이 값이면 노출된다”는 약속이 아닙니다.</b></p>
  </div>

  <div class="box">
    <span class="lbl">그러면 이 {s['n']}개는 무엇인가</span>
    <div class="tw" style="margin:6px 0"><table>
      <thead><tr><th>상태</th><th class="n">개수</th><th>읽는 법</th></tr></thead>
      <tbody>
        <tr><td>진입가가 70원(=정보 없음)</td><td class="n">97%</td>
            <td class="muted">얼마에 켜질지 <b>모릅니다</b></td></tr>
        <tr><td>광고가 하나도 안 붙음</td><td class="n">92%</td>
            <td class="muted">아무도 발견 못 해서일 수도, <b>다들 계산해 보고 안 산 것</b>일 수도</td></tr>
        <tr><td>월 검색 10회 미만</td><td class="n">100%</td>
            <td class="muted">노출 기회 <b>자체가 거의 없습니다</b></td></tr>
      </tbody>
    </table></div>
    <p><b>네이버가 노출을 막는 것은 아닙니다.</b> 등록도 되고 노출도 됩니다.
    다만 <b>검색하는 사람이 한 달에 10명이 안 되니</b> 아무 일도 안 일어날 가능성이 큽니다.</p>
  </div>

  <div class="box key">
    <span class="lbl">그래도 남겨 둔 이유 — 손실이 거의 없습니다</span>
    <p>파워링크는 <b>클릭당 과금</b>입니다. 노출이 안 되면 <b>지출도 없습니다.</b>
    {s['n']}개를 전부 켜도 최악의 경우 월 <b>{s['월최대비용']:,}원</b>이고,
    현실적으로는 그보다 훨씬 적습니다.</p>
    <p><b>이건 «확실한 우위»가 아니라 «값싼 실험»입니다.</b>
    저희는 앞서 이 구간을 “사무소의 유일한 확실한 우위”라고 적었습니다.
    <b>그렇게 말할 근거가 없었습니다.</b> 문구를 고쳤습니다.</p>
    {f"<p>참고 — 그중 <b>{s['최우선']}개</b>는 이미 거절당한 분들이 찾는 말입니다.</p>" if s['최우선'] else ""}
  </div>

  <div class="box warn">
    <span class="lbl">확답은 하나뿐입니다 — 켜 보는 것</span>
    <p><b>20개만 등록하고 한 달 뒤 노출 수를 보면 끝납니다.</b>
    광고관리자의 «노출수» 열이 0이면 이 전략은 접고, 0이 아니면 근거가 생깁니다.
    지금 이 화면의 어떤 숫자로도 대신할 수 없습니다.</p>
    <p class="muted">필요한 것 — 사무소 광고계정 키(T-03). 지금은 다른 업종 계정이라
    등록 관문이 막고 있습니다.</p>
  </div>

  {표}
  <p class="muted">표의 «월 최대»는 <b>모든 검색이 클릭으로 이어진다면</b>을 가정한
  상한선입니다. 위에 적은 대로 <b>실제로는 0에 가까울 수 있습니다.</b></p>
  <p class="muted">🔴 <b>이 표만은 기기별(PC·모바일)로 가르지 못합니다.</b>
  다른 표들은 왼쪽 「광고 · 모바일」·「광고 · PC」에 따라 순서가 바뀌지만,
  이 구간은 <b>PC·모바일 검색량이 둘 다 가려져</b> 있어 가를 근거가 없습니다
  (2026-08-27 실측 — 질병 롱테일 1,566개 중 기기별 값을 아는 것은 <b>44개</b>).
  <b>두 면에 같은 내용이 나옵니다.</b></p>

  <!-- 16번 「클릭 한 번에 낼 최대 금액」은 화면에서 뺐다 (2026-08-26, 사무소 결정).
       상한은 이제 `.env` 의 CHIYU_MAX_BID 로 정하고, 5번 섹션의 입력칸에서
       확인할 수 있다. 화면에서 두 군데가 같은 값을 말하면 헷갈린다.
       곡선 계산(`bidcurve`) 자체는 15번의 상한을 정하는 데 계속 쓰인다. -->
</section>"""


def wallet_html(wal: dict, floor_note: str) -> str:
    """17번 — 지갑 분리 (#48) + 진입가 유지 (#2)."""
    return f"""
<section data-g="ads">
  <h2>예산을 두 지갑으로 나눕니다</h2>
  <div class="box key">
    <span class="lbl">섞으면 한쪽이 굶습니다</span>
    <p>클릭 한 번에 <b>120원</b>짜리와 <b>5,000원</b>짜리가 같은 예산을 두고 경쟁하면
    결과는 정해져 있습니다. 비싼 쪽이 하루 만에 다 씁니다.</p>
    <p>그래서 지갑을 나누고, <b>롱테일 지갑을 먼저 채웁니다.</b></p>
  </div>
  <div class="tw"><table>
    <thead><tr><th>지갑</th><th class="n">월 상한</th><th>어떤 검색어</th><th>전략</th></tr></thead>
    <tbody>
      <tr><td><b>롱테일</b></td><td class="n">{wal['longtail']:,}</td>
        <td>검색량이 가려진 질병 검색어</td><td>진입가 70~수백원. <b>전부 켭니다</b></td></tr>
      <tr><td><b>생활어</b></td><td class="n">{wal['common']:,}</td>
        <td>‘어깨통증’ 같은 증상 검색어</td><td>진입가 수천원. <b>골라서</b>. 지금은 시험용</td></tr>
    </tbody>
  </table></div>
  <p class="muted">네이버에는 ‘월 예산’이라는 개념이 없습니다 — 하루 예산만 있습니다.
  그래서 지갑은 <b>광고그룹을 나누는 것</b>으로 만듭니다.
  두 지갑이 각각 상한을 지켜도 <b>합계</b>가 넘을 수 있으므로, 등록 직전에 합계를 다시 검사합니다.</p>

  <h2 style="margin-top:26px">1등 자리는 사지 않습니다</h2>
  <div class="box key">
    <span class="lbl">같은 검색어인데 84~177배 차이가 납니다</span>
    <div class="tw"><table>
      <thead><tr><th>검색어</th><th class="n">진입가<br><span class="dvh">한 달 기준</span></th>
        <th class="n">1등 자리</th><th class="n">몇 배</th></tr></thead>
      <tbody>
        <tr><td>우울증산재불승인</td><td class="n">70</td><td class="n">5,900</td><td class="n">84</td></tr>
        <tr><td>뇌졸중산재</td><td class="n">70</td><td class="n">9,340</td><td class="n">133</td></tr>
        <tr><td>전주산재</td><td class="n">70</td><td class="n">12,380</td><td class="n">177</td></tr>
      </tbody>
    </table></div>
    <p>1등 하나 살 돈으로 <b>84~177개</b>를 켤 수 있습니다.
    검색 결과가 몇 개 없는 롱테일에서는 아래쪽도 읽힙니다.</p>
  </div>
  <p class="muted">{E(floor_note)}
  진입가는 경쟁 상황에 따라 움직이므로 <b>매주 다시 조회해 맞춥니다.</b>
  낮추는 것은 언제나 안전하지만 올리는 것은 아니라서,
  한 번에 전체 입찰가 합계의 <b>{int(bidfloor.MAX_RAISE_RATIO*100)}%</b> 넘게는 올리지 않습니다.</p>
</section>"""


def channel_html(routed: pd.DataFrame, ch: dict, cap: int, pick=None) -> str:
    """19번 — 채널 배정 (#5)."""
    보임 = routed[routed["채널"] != channel.UNKNOWN] if "채널" in routed.columns else routed
    표 = _table(보임, [("키워드", "검색어", False), ("채널", "어떻게", False),
                       ("최소노출입찰가", "진입가", True),
                       ("블로그문서수", "블로그 글 수", True)], 14, pick=pick)
    return f"""
<section data-g="ads">
  <h2>살 곳 · 글로 먹을 곳 · 건너뛸 곳</h2>
  <div class="box key">
    <span class="lbl">광고를 <b>안 사는</b> 결정도 최적화입니다</span>
    <p>검색어마다 광고를 사야 하는 곳과, 블로그가 광고보다 위에 뜨는 곳이 다릅니다.
    뒤쪽에 광고비를 쓰면 그냥 손해입니다. 예산이 작을수록 더 그렇습니다.</p>
    <p>진입가가 <b>{cap:,}원</b>보다 비싸면 광고 대상에서 빼고,
    블로그 글이 이미 많으면 글로 이기기 어렵다고 봅니다.</p>
  </div>
  <div class="box">
    <p><b>광고로</b> {ch['광고'] + ch['광고+콘텐츠']}개 ·
       <b>글로</b> {ch['콘텐츠'] + ch['광고+콘텐츠']}개 ·
       <b>건너뜀</b> {ch['건너뜀']}개 ·
       <b>판단 불가</b> {ch['판정불가']}개</p>
    <p class="muted"><b>{ch.get('상담의도없음', 0)}개</b>는 기관·서식을 찾는 검색어라
    아예 뺐습니다(공단 지사·신청서 양식·등급표 등). 싸고 검색량이 있어도
    그 사람은 노무사를 찾는 것이 아닙니다.</p>
  </div>
  {표}
  <p class="muted">{"<br>".join(E(x) for x in channel.limits())}</p>
</section>"""


def bridge_html(ad_b: pd.DataFrame, mapping: dict, suspects: list, pick=None) -> str:
    """20번 — 생활어 브릿지 (#8)."""
    표 = _table(ad_b, [("시드", "검색어", False), ("생활어", "환자분이 쓰는 말", False),
                       ("상병", "정식 상병명", False)], 12,
                pick=pick, pick_col="시드")
    경고 = ""
    if suspects:
        목록 = ", ".join(f"<b>{E(a)}</b> → {E(b)}" for a, b, _ in suspects[:5])
        경고 = (f'<div class="box key" style="border-left-color:var(--alert)">'
                f'<span class="lbl">확인 부탁드립니다</span>'
                f"<p>아래 {len(suspects)}건은 상병명이 아니라 <b>급여·보상 이름</b>으로 "
                f"보입니다: {목록}</p>"
                "<p class='muted'>이대로 두면 ‘사망이면 산재? 유족급여 승인 사례’ 같은 "
                "이상한 글 제목이 만들어집니다.</p></div>")
    return f"""
<section data-g="ads">
  <h2>환자분이 실제로 쓰는 말로 들어오는 길</h2>
  <div class="box key">
    <span class="lbl">막힌 문과 열린 문</span>
    <p>질병명 검색어는 <b>91%가 검색량을 알 수 없습니다.</b>
    반대로 증상을 나타내는 생활어는 <b>95%가 검색량이 나옵니다</b> —
    ‘발바닥통증’은 월 <b>49,100회</b>, ‘어깨통증’은 <b>29,840회</b>입니다.</p>
    <p>재해 근로자는 <b>진단서를 받기 전에</b> 검색합니다.
    50대 목수는 ‘회전근개파열’이라고 치지 않고 <b>“어깨가 안 올라감”</b>이라고 칩니다.</p>
  </div>
  {경고}
  <div class="box key">
    <span class="lbl">다만 그냥 켜면 예산만 탑니다</span>
    <p>‘발바닥통증’을 검색하는 분 대부분은 산재와 무관합니다.
    그래서 <b>‘발바닥통증 산재’처럼 결합된 말만</b> 켭니다.
    순수한 증상어는 따로 시험해 본 뒤에 결정합니다.</p>
  </div>
  {표}
  <p class="muted">사전에 <b>{len(mapping)}개</b>가 들어 있고, 그중 광고 후보는
  <b>{len(ad_b)}개</b>입니다. 이 짝이 맞는지는 <b>노무사님만 판단하실 수 있습니다</b> —
  마케팅이 아니라 전문 지식이라 위 결정 카드로 여쭙습니다.</p>
</section>"""


def next_html(st: dict, scout_targets: pd.DataFrame, scout_ok: bool,
              scout_why: str, dp_warn: list[str]) -> str:
    """21번 — 예산 사다리 (#42/#52) + 정찰 (#47) + 시간대 (#3/#4)."""
    단계표 = "".join(
        f'<tr><td>{s[0]}단계{" ← 지금" if s[0]==st["단계"] else ""}</td>'
        f'<td class="n">{s[1]:,}</td><td>{E(s[2])}</td></tr>' for s in ladder.STEPS)
    g = st["게이트"]
    정찰표 = _table(scout_targets, [("시드", "시험할 검색어", False),
                                    ("상병", "이어지는 상병", False),
                                    ("지출상한", "상한", True)], 8)
    return f"""
<section data-g="why">
  <h2>예산을 언제 올릴 것인가</h2>
  <div class="box key">
    <span class="lbl">한 번에 올리지 않고 단계로 갑니다</span>
    <div class="tw"><table>
      <thead><tr><th>단계</th><th class="n">월 예산</th><th>무엇이 열리나</th></tr></thead>
      <tbody>{단계표}</tbody>
    </table></div>
    <p><b>내려가는 것은 여쭙지 않습니다.</b> 올릴 때만 여쭙고,
    성과가 떨어지면 자동으로 이전 단계로 되돌립니다.
    올라가기만 하는 사다리는 사다리가 아니라 절벽입니다.</p>
  </div>
  <div class="box key" style="border-left-color:var(--alert)">
    <span class="lbl">지금 막혀 있는 것 — 관문 {E(g.이름)}</span>
    <p>{E(g.사유)}</p>
    {f"<p><b>필요한 것:</b> {E(g.필요한것)}</p>" if g.필요한것 else ""}
    <p class="muted">이 관문은 <b>“성과가 좋은가”가 아니라 “성과를 볼 수 있는가”</b>입니다.
    상담이 몇 건 들어왔는지 셀 수 없는 상태에서 예산을 10배로 올리면,
    좋아졌는지 나빠졌는지 알 수 없습니다. 그건 투자가 아닙니다.</p>
  </div>

  <h2 style="margin-top:26px">생활어를 1만원으로 시험해 보기</h2>
  {'<div class="box key" style="border-left-color:var(--alert)">'
   f'<span class="lbl">아직 시작할 수 없습니다</span><p>{E(scout_why)}</p></div>'
   if not scout_ok else ''}
  {정찰표}
  <div class="box">
    <span class="lbl">결과를 어떻게 읽을지 미리 정해 뒀습니다</span>
    <p><b>상담 1건 이상</b> → 생활어 경로가 통합니다. 예산 올릴 근거.<br>
    <b>클릭은 있는데 상담 0</b> → 들어오긴 했는데 안 남았습니다. 랜딩을 고쳐 한 번만 더.<br>
    <b>클릭도 없음</b> → 노출 자체가 안 됐습니다. 진입가 문제.</p>
    <p class="muted">1만원이면 클릭 2~5회입니다. <b>통계적으로 의미 있는 표본이 아닙니다.</b>
    방향만 봅니다. 그래서 ‘판정’이 아니라 ‘시험’입니다.</p>
  </div>

  <h2 style="margin-top:26px">언제 광고를 켜 둘 것인가</h2>
  <div class="box">
    <p class="muted">{"<br>".join(E(x) for x in dp_warn)}</p>
  </div>
</section>"""


# ────────────────────────────────────────────────── 조립

def build_all(df: pd.DataFrame, *, routing: pd.DataFrame | None = None,
              has_form: bool = False, has_consult_log: bool = False,
              pick=None, adcopy_fn=None) -> dict:
    """모든 조각을 만든다.

    Args:
        df: 미공개 롱테일을 캘 표. 넓을수록 좋다(`전체키워드`).
        pick: `adpick.Picker`. 주면 검색어 표에 **광고 등록 체크칸**이 붙는다.
            없으면 예전처럼 표만 나온다(체크칸 없이도 화면은 정상이다).
        routing: 채널 배정에 쓸 표. **블로그 문서수가 있는 표여야 한다.**

            🔴 이걸 나눠 받는 이유. 괴리 지표는 `pipeline.run` 에서 추천표와
               롱테일에만 붙는다(전체 3만 개는 과하고 얻는 것도 없다).
               그래서 `전체키워드` 에는 `블로그문서수` 열이 아예 없고, 그 표로
               채널을 배정하면 **판단불가가 32,908개** 나온다(2026-08-22 실측).
               틀린 답은 아니지만 화면이 쓸모없어진다.

            생략하면 `df` 를 쓴다.

    Returns:
        {"today": ..., "ads": ..., "why": ..., "경고": [...], "카드수": n}
    """
    wal = wallet.split(adpush.month_ceiling(), longtail_share=0.9)

    t_all = hidden.build(df, cap=99_999)
    curve = bidcurve.scan(t_all, budget=wal["longtail"])
    rec = bidcurve.recommend(curve, budget=wal["longtail"])
    cap = rec["상한"] or adpush.bid_ceiling()
    t_hidden = hidden.build(df, cap=cap, budget=wal["longtail"])

    # 블로그 문서수가 있는 표로 배정한다. 없으면 df 로 떨어지되,
    # 그때는 대부분이 "판단불가"가 되는 것이 정상이다.
    routed = channel.route(routing if routing is not None else df,
                           bid_cap=cap, blog_ceiling=30_000)
    ch = channel.summary(routed)

    mapping = bridge.load_map()
    seeds_b = bridge.build_seeds(mapping)
    ad_b = bridge.ad_candidates(seeds_b)
    suspects = bridge.suspect_entries(mapping)

    scout_targets = scout.pick(seeds_b, n=5)
    scout_ok, scout_why = scout.ready(has_form, has_consult_log)

    empty_dp = daypart.observe(
        type("N", (), {"stats_breakdown": lambda *a, **k: []})(), [],
        *daypart.month_range())
    dp_warn = daypart.warn(empty_dp, has_form=has_form)

    st = ladder.evaluate(0, has_form_tracking=has_form,
                         has_consult_log=has_consult_log)
    이번달 = int(t_hidden["월최대비용"].sum()) if not t_hidden.empty else 0

    deck = decisions.build([
        ladder.as_card(st),
        bidcurve.as_card(curve, current_cap=adpush.bid_ceiling(), budget=wal["longtail"]),
        hidden.as_card(t_hidden, cap),
        bridge.as_card(mapping),
        scout.as_card(scout_targets),
    ])

    # 🔴 2026-08-26. 사무소와 상의해 화면을 7개 기능으로 줄였다.
    #    남는 것은 **15번(미공개 롱테일)** 하나다. 나머지 조각은 만들지 않는다.
    #
    #    ⚠️ 함수 자체는 지우지 않았다. `wallet_html`·`channel_html`·`bridge_html`·
    #       `cards_html`·`next_html` 은 계산 로직이 검증돼 있고, 되살릴 때
    #       다시 짜는 비용이 크다. **화면에서 뺀 것이지 코드를 버린 것이 아니다.**
    #       되살리려면 아래 주석 처리된 줄을 다시 넣으면 된다.
    return {
        "hidden": hidden_html(t_hidden, curve, rec, cap, wal, pick=pick,
                              adcopy_fn=adcopy_fn),
        "경고": deck.경고,
        "카드수": deck.n,
        "롱테일수": len(t_hidden),
        # ── 화면에서 뺀 조각들 (2026-08-26) ──
        # "today": cards_html(deck, ladder.as_line(st, 이번달, 0)),
        # "wallet":  wallet_html(wal, bidfloor.as_line({})),
        # "channel": channel_html(routed, ch, cap, pick=pick),
        # "bridge":  bridge_html(ad_b, mapping, suspects, pick=pick),
        # "why": next_html(st, scout_targets, scout_ok, scout_why, dp_warn),
    }
