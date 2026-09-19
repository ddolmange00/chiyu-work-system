"""성과 차트 — **숫자를 다시 세지 않고 «그림만» 그린다.**

## 왜 이 파일이 생겼나 (2026-08-30, 사무소 요청)

성과 탭은 표만 있었다. 표는 «얼마인가» 에 답하지만 **«어느 쪽으로 가고 있나»**
는 눈으로 읽기 어렵다. 이 프로젝트가 성과에 대해 늘 하는 말이 «절대값보다
방향» 이므로, 방향은 그림이 맞다.

## 🔴 지키는 것

**① 집계를 여기서 하지 않는다.** 받은 행을 그대로 그린다. 표와 차트가 각자
   세면 언젠가 다른 말을 한다 — 이 저장소가 네 번 데인 자리다(#040·#050·#059).
   추세 차트는 `perfview.series()` 가 만든 **바로 그 행**을 받는다.

**② 축을 두 개 쓰지 않는다.** 클릭수와 광고비는 단위가 다르므로 **차트를
   따로** 그린다. 한 그림에 축 두 개를 놓으면 두 선의 교차점이 아무 뜻도
   없는데 뜻이 있어 보인다.

**③ 색으로만 구분하지 않는다.** 모든 차트가 **한 가지 색**이다. 모바일/PC 는
   계열이 아니라 **가로축의 항목**으로 두어 글자로 구분된다. 그래서 색맹
   대비 문제도, 범례도 필요 없다.

**④ 표를 없애지 않는다.** 차트는 표 «위에» 붙는다. 숫자를 정확히 봐야 할
   때가 있고, 화면 낭독기는 표를 읽는다.

**⑤ 자바스크립트를 새로 만들지 않는다.** 값은 SVG `<title>` 로 띄운다 —
   브라우저가 알아서 해 준다. 일간/주간/월간 전환은 **이미 있는** 버튼이
   차트까지 함께 바꾼다(차트를 각 `tpane` 안에 넣었다).
"""

from __future__ import annotations

import html

# 화면과 같은 토큰을 쓴다. 여기서 색을 새로 정하지 않는다.
ACCENT, FAINT, RULE = "var(--accent)", "var(--ink-faint)", "var(--rule-soft)"


def E(x) -> str:
    return html.escape(str(x), quote=True)


def _won(v) -> str:
    v = float(v or 0)
    if v >= 10000:
        return f"{v/10000:.1f}만원"
    return f"{int(round(v)):,}원"


def _num(v) -> str:
    return f"{int(round(float(v or 0))):,}"


FMT = {"광고비": _won, "CPC": _won}


def _fmt(field, v) -> str:
    return FMT.get(field, _num)(v)


def _svg(w, h, body, label) -> str:
    return (f'<svg viewBox="0 0 {w} {h}" class="pchart" role="img" '
            f'aria-label="{E(label)}">{body}</svg>')


def line(rows: list[dict], field: str, title: str, w: int = 560, h: int = 150) -> str:
    """한 지표의 시간 흐름. **한 그림에 한 지표만** 넣는다(축 두 개 금지).

    `rows` 는 `perfview.series()` 의 결과 그대로다 — 여기서 다시 집계하지 않는다.
    마지막 구간이 «진행 중»(`완결=False`)이면 그 점만 비워 둔다. 안 그러면
    3일치가 7일치처럼 보여 «떨어졌다» 로 읽힌다.
    """
    pts = [r for r in (rows or []) if r.get(field) is not None]
    if len(pts) < 2:
        return ""
    vals = [float(r[field] or 0) for r in pts]
    top = max(vals) or 1
    pl, pr, pt, pb = 52, 12, 16, 26
    iw, ih = w - pl - pr, h - pt - pb
    X = lambda i: pl + (iw * i / (len(pts) - 1))
    Y = lambda v: pt + ih - (v / top) * ih

    p = []
    for g in range(3):                                  # 눈금 3줄이면 충분하다
        y = pt + ih * g / 2
        p.append(f'<line x1="{pl}" y1="{y:.0f}" x2="{w-pr}" y2="{y:.0f}" stroke="{RULE}"/>')
        p.append(f'<text x="{pl-6}" y="{y+4:.0f}" text-anchor="end" class="ptick">'
                 f'{_fmt(field, top*(2-g)/2)}</text>')
    d = " ".join(f"{'M' if i == 0 else 'L'}{X(i):.1f},{Y(v):.1f}"
                 for i, v in enumerate(vals))
    p.append(f'<path d="{d} L{X(len(vals)-1):.1f},{pt+ih} L{pl},{pt+ih} Z" '
             f'fill="{ACCENT}" opacity=".10"/>')
    p.append(f'<path d="{d}" fill="none" stroke="{ACCENT}" stroke-width="2" '
             f'stroke-linejoin="round" stroke-linecap="round"/>')
    for i, (r, v) in enumerate(zip(pts, vals)):
        진행 = not r.get("완결", True)
        p.append(
            f'<circle cx="{X(i):.1f}" cy="{Y(v):.1f}" r="4.5" '
            f'fill="{"var(--surface)" if 진행 else ACCENT}" stroke="{ACCENT}" '
            f'stroke-width="{2 if 진행 else 1}">'
            f'<title>{E(r.get("이름", ""))} · {E(_fmt(field, v))}'
            f'{" (아직 진행 중)" if 진행 else ""}</title></circle>')
    # 🔴 모든 점에 숫자를 달지 않는다 — 처음과 끝만. 나머지는 짚으면 나온다.
    p.append(f'<text x="{X(0):.0f}" y="{h-8}" class="paxis">{E(pts[0].get("이름",""))}</text>')
    p.append(f'<text x="{w-pr}" y="{h-8}" text-anchor="end" class="paxis">'
             f'{E(pts[-1].get("이름",""))}</text>')
    # 🔴 마지막 값 라벨이 **선 위에 겹쳤다** (2026-08-30 화면에서 확인).
    #    점이 위쪽에 있으면 위에 쓸 자리가 없다. 높으면 아래, 낮으면 위에 쓴다.
    _y = Y(vals[-1])
    _아래 = vals[-1] > top * 0.78
    p.append(f'<text x="{X(len(vals)-1):.0f}" y="{_y + (15 if _아래 else -10):.0f}" '
             f'text-anchor="end" class="plast">{E(_fmt(field, vals[-1]))}</text>')
    return (f'<figure class="pfig"><figcaption>{E(title)}</figcaption>'
            + _svg(w, h, "".join(p), f"{title} 추세") + "</figure>")


def compare(items: list[tuple[str, float]], title: str, field: str,
            w: int = 260, h: int = 96) -> str:
    """항목 몇 개를 견주는 막대. **모바일/PC 는 계열이 아니라 축의 항목**이다.

    그래서 색이 하나여도 헷갈리지 않는다 — 이름이 막대 옆에 붙어 있다.
    """
    items = [(k, float(v or 0)) for k, v in items if v is not None]
    if not items:
        return ""
    top = max(v for _, v in items) or 1
    pl, pr, pt = 62, 58, 10
    bh, gap = 20, 10
    h = pt + len(items) * (bh + gap)
    p = []
    for i, (k, v) in enumerate(items):
        y = pt + i * (bh + gap)
        bw = max((w - pl - pr) * v / top, 2)
        p.append(f'<text x="{pl-8}" y="{y+bh*0.72:.0f}" text-anchor="end" class="ptick">{E(k)}</text>')
        p.append(f'<rect x="{pl}" y="{y}" width="{bw:.1f}" height="{bh}" rx="4" '
                 f'fill="{ACCENT}"><title>{E(k)} · {E(_fmt(field, v))}</title></rect>')
        p.append(f'<text x="{pl+bw+7:.0f}" y="{y+bh*0.72:.0f}" class="pval">{E(_fmt(field, v))}</text>')
    return (f'<figure class="pfig sm"><figcaption>{E(title)}</figcaption>'
            + _svg(w, h, "".join(p), title) + "</figure>")


def pareto(rows: list[dict], n: int = 10, w: int = 560) -> str:
    """광고비가 **어디로 가는가**. 상위 몇 개가 절반을 쓰는지 눈으로 보인다.

    같은 얘기를 「돈 먹는 검색어」 카드가 글로 한다. 그 카드가 세는 규칙이
    기준이고, 여기는 **그 결과를 그림으로 옮기기만** 한다.
    """
    d = sorted(((str(r.get("키워드") or ""), float(r.get("광고비") or 0))
                for r in (rows or [])), key=lambda x: -x[1])
    d = [x for x in d if x[1] > 0][:n]
    if len(d) < 2:
        return ""
    총 = sum(float(r.get("광고비") or 0) for r in rows if (r.get("광고비") or 0) > 0) or 1
    top = d[0][1]
    # 🔴 오른쪽 여백은 **라벨 길이에 맞춰** 잡는다. 96 으로 뒀더니
    #    「16.0만원 누적 26%」 의 끝이 잘렸다 — 값이 커질수록 더 잘린다.
    pl, pr, pt = 132, 138, 10
    bh, gap = 19, 8
    h = pt + len(d) * (bh + gap)
    누적, p = 0.0, []
    for i, (k, v) in enumerate(d):
        누적 += v
        y = pt + i * (bh + gap)
        bw = max((w - pl - pr) * v / top, 2)
        p.append(f'<text x="{pl-8}" y="{y+bh*0.72:.0f}" text-anchor="end" class="ptick">'
                 f'{E(k[:11])}</text>')
        p.append(f'<rect x="{pl}" y="{y}" width="{bw:.1f}" height="{bh}" rx="4" fill="{ACCENT}">'
                 f'<title>{E(k)} · {_won(v)} · 누적 {누적/총*100:.0f}%</title></rect>')
        p.append(f'<text x="{pl+bw+7:.0f}" y="{y+bh*0.72:.0f}" class="pval">'
                 f'{_won(v)} <tspan fill="{FAINT}">누적 {누적/총*100:.0f}%</tspan></text>')
    return ('<figure class="pfig"><figcaption>광고비가 어디로 가나 — 상위 '
            f'{len(d)}개</figcaption>' + _svg(w, h, "".join(p), "검색어별 광고비 상위")
            + '<p class="muted" style="font-size:11.5px;margin:.3em 0 0">'
              '막대 옆 «누적» 은 여기까지가 전체 광고비의 몇 %인지입니다.</p></figure>')
