"""지식iN 1위 대조표 — 내부 검색 1위가 통합검색에서도 1위인가.

## 왜 이걸 재는가

우리가 알고 싶은 것은 **"이 검색어로 네이버에 검색했을 때 지식iN 칸 맨 위에
뜨는 글"** 이다. 그런데 그걸 프로그램으로 아는 방법이 없다.

    네이버 검색 API      → 측정 결과 **21%** 만 일치 (n=24). 쓸 수 없다
    search.naver.com    → robots.txt 가 `Disallow: /`. 건드리지 않는다
    kin.naver.com       → robots.txt 허용. 지식iN **내부 검색** 1위를 정확히 준다

남은 질문은 하나다 — **지식iN 내부 1위가 통합검색 지식iN 칸 1위와 같은가?**
이건 사람이 눈으로 보면 3초면 안다. 그래서 대조표를 만든다.

## 이 측정의 성격

**한 번만 한다.** `기능개발_기록.md` #023 이 "사람이 본 순위를 매번 기록하는 루프"를
철회한 이유는 *"행동이 안 바뀐다"* 였다. 이건 다르다 — 결과에 따라 **무엇을 만들지가
갈린다**:

    거의 같다  → kin.naver.com 만 쓰면 끝. 통합검색은 볼 이유가 없다
    많이 다르다 → 이 방향 자체를 접거나, 다른 근거를 찾아야 한다

즉 이건 지표가 아니라 **결정을 위한 1회 실험**이다. 답이 나오면 이 파일은 안 쓴다.

## 사용법

    python3 kin_compare.py            # 기본 5개
    python3 kin_compare.py --n 10     # 개수 지정
    python3 kin_compare.py --kw "회전근개파열 산재" "소음성난청 산재"
"""

from __future__ import annotations

import argparse
import gzip
import html as _html
import re
import sys
import time
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # embeddable 파이썬(._pth)은 스크립트 폴더를 경로에 안 넣는다 — 2026-09-13 실사고: 기기별 진입가 종료코드 1
from chiyu.paths import output_dir

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
      "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36")

# 호출 간격. kin.naver.com 은 robots.txt 가 허용하지만, 허용된다고 몰아치면
# 안 된다. 사람이 브라우저로 넘기는 속도보다 느리게 둔다.
DELAY = 1.2

ARCHIVE = output_dir()
OUT = ARCHIVE / "지식iN_1위_대조표.html"

# 기본 검색어 — 실제 수집 결과에서 고른다. 없으면 이 목록을 쓴다.
# 불승인 계열(최우선 공략군)과 일반 상병을 섞는다.
FALLBACK = ["회전근개파열 산재", "소음성난청 산재", "산재 불승인",
            "허리디스크 산재", "뇌경색 산재"]


def fetch(url: str) -> str:
    req = urllib.request.Request(url, headers={
        "User-Agent": UA, "Accept-Encoding": "gzip",
        "Accept-Language": "ko-KR,ko;q=0.9"})
    with urllib.request.urlopen(req, timeout=20) as r:
        raw = r.read()
        if r.headers.get("Content-Encoding") == "gzip":
            raw = gzip.decompress(raw)
    return raw.decode("utf-8", "replace")


def strip(s: str) -> str:
    return _html.unescape(re.sub(r"<[^>]*>", "", s)).strip()


def kin_results(query: str, n: int = 3) -> list[dict]:
    """지식iN 내부 검색 결과 상위 n개.

    썸네일 앵커(`_nclicks:qna.img`)가 같은 `<li>` 안에 먼저 나오므로,
    **텍스트가 있는 앵커**만 제목으로 인정한다. 그러지 않으면 1위 제목이
    빈 문자열로 나온다(실제로 그랬다).
    """
    url = ("https://kin.naver.com/search/list.naver?query="
           + urllib.parse.quote(query))
    h = fetch(url)
    if '<ul class="basic1">' not in h:
        return []
    ul = h.split('<ul class="basic1">', 1)[1].split("</ul>", 1)[0]

    out = []
    for li in ul.split("<li>")[1:]:
        link = re.search(
            r'href="(https://kin\.naver\.com/qna/detail\.naver\?[^"]+)"', li)
        if not link:
            continue
        title = ""
        for m in re.finditer(r'<a[^>]*>(.*?)</a>', li, re.S):
            t = strip(m.group(1))
            if t:
                title = t
                break
        doc = re.search(r"docId=(\d+)", link.group(1))
        out.append({
            "docId": doc.group(1) if doc else "",
            "title": title or "(제목 없음)",
            # 답변 번호를 뺀 깨끗한 링크 — 사람이 열어 보기 좋게
            "link": re.sub(r"&answerNo=\d+", "", link.group(1)),
        })
        if len(out) >= n:
            break
    return out


def pick_keywords(n: int) -> list[str]:
    """실제 수집 결과에서 검색어를 고른다. 없으면 기본 목록."""
    files = sorted(ARCHIVE.glob("키워드발굴_*.xlsx"))
    if not files:
        return FALLBACK[:n]
    try:
        import pandas as pd
        lt = pd.read_excel(files[-1], sheet_name="질병롱테일")
        # 검색량이 실측된 것만 — 미공개는 지식iN 결과 자체가 없을 수 있다
        real = lt[lt["검색량비고"].isna() | (lt["검색량비고"] == "")]
        if len(real) < n:
            real = lt
        # 최우선(불승인·재심사)을 절반 이상 섞는다
        top = real[real["검색의도"].astype(str).str.startswith("1_")]
        rest = real[~real["검색의도"].astype(str).str.startswith("1_")]
        half = max(1, n // 2)
        got = (list(top.nlargest(half, "총검색량")["키워드"])
               + list(rest.nlargest(n - half, "총검색량")["키워드"]))
        got = [str(k) for k in got][:n]
        return got or FALLBACK[:n]
    except Exception as exc:  # noqa: BLE001
        print(f"  (엑셀에서 검색어를 못 골라 기본 목록을 씁니다: {exc})")
        return FALLBACK[:n]


def build(keywords: list[str]) -> Path:
    rows = []
    for i, q in enumerate(keywords, 1):
        print(f"  [{i}/{len(keywords)}] {q}")
        try:
            res = kin_results(q, n=3)
        except Exception as exc:  # noqa: BLE001
            print(f"      실패: {type(exc).__name__} {exc}")
            res = []
        rows.append({"q": q, "res": res})
        if i < len(keywords):
            time.sleep(DELAY)

    def card(r: dict, idx: int) -> str:
        q = r["q"]
        search = ("https://search.naver.com/search.naver?query="
                  + urllib.parse.quote(q))
        if not r["res"]:
            body = '<p class="none">지식iN 결과를 가져오지 못했습니다.</p>'
        else:
            items = []
            for j, it in enumerate(r["res"], 1):
                cls = "first" if j == 1 else ""
                items.append(
                    f'<li class="{cls}"><span class="rk">{j}</span>'
                    f'<a href="{_html.escape(it["link"])}" target="_blank" '
                    f'rel="noopener">{_html.escape(it["title"])}</a>'
                    f'<span class="doc">docId {it["docId"]}</span></li>')
            body = f'<ol class="res">{"".join(items)}</ol>'
        return f"""
<section class="card">
  <h2><span class="n">{idx}</span>{_html.escape(q)}</h2>
  <div class="two">
    <div class="col">
      <h3>지식iN 내부 검색 1위 <span class="tag auto">프로그램이 가져온 것</span></h3>
      {body}
    </div>
    <div class="col">
      <h3>통합검색 지식iN 칸 <span class="tag hand">직접 확인해 주세요</span></h3>
      <p><a class="go" href="{_html.escape(search)}" target="_blank"
        rel="noopener">네이버에서 “{_html.escape(q)}” 검색 →</a></p>
      <p class="ask">지식iN 칸 <b>맨 위 글</b>이 왼쪽 <b>1번</b>과 같습니까?</p>
      <div class="pick">
        <label><input type="radio" name="v{idx}" value="same"> 같다</label>
        <label><input type="radio" name="v{idx}" value="in3"> 왼쪽 2·3번 중에 있다</label>
        <label><input type="radio" name="v{idx}" value="diff"> 셋 다 아니다</label>
        <label><input type="radio" name="v{idx}" value="nokin"> 지식iN 칸이 아예 없다</label>
      </div>
    </div>
  </div>
</section>"""

    cards = "".join(card(r, i) for i, r in enumerate(rows, 1))
    doc = f"""<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>지식iN 1위 대조표</title>
<style>
:root{{--bg:#FBFAF7;--card:#FFF;--ink:#1B211E;--soft:#4A554F;--faint:#8A938E;
--rule:#E4E0D8;--accent:#2E7D5B;--accent-bg:#E8F3ED;--warn:#8A6218;--warn-bg:#F5EDDC}}
@media(prefers-color-scheme:dark){{:root{{--bg:#141816;--card:#1B211E;--ink:#E8EAE8;
--soft:#A8B2AC;--faint:#727C76;--rule:#2A322D;--accent:#6FBFA4;--accent-bg:#1C302A;
--warn:#D9AF62;--warn-bg:#2E2718}}}}
*{{box-sizing:border-box}}
body{{margin:0;background:var(--bg);color:var(--ink);
font:15px/1.65 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo",sans-serif}}
.wrap{{max-width:1000px;margin:0 auto;padding:28px 20px 70px}}
h1{{font-size:21px;margin:0 0 6px}}
.lead{{color:var(--soft);font-size:14px;margin:0 0 8px}}
.why{{background:var(--warn-bg);color:var(--warn);border-radius:5px;
padding:12px 16px;font-size:13.5px;margin:16px 0 26px;line-height:1.7}}
.card{{background:var(--card);border:1px solid var(--rule);border-radius:7px;
padding:18px 20px;margin-bottom:16px}}
.card h2{{font-size:16px;margin:0 0 14px;display:flex;align-items:center;gap:9px}}
.card h2 .n{{background:var(--accent);color:#fff;width:22px;height:22px;
border-radius:50%;display:grid;place-items:center;font-size:12px;flex:none}}
.two{{display:grid;grid-template-columns:1fr 1fr;gap:22px}}
@media(max-width:760px){{.two{{grid-template-columns:1fr}}}}
h3{{font-size:12.5px;color:var(--faint);margin:0 0 9px;font-weight:700;
display:flex;align-items:center;gap:7px;flex-wrap:wrap}}
.tag{{font-size:11px;padding:1px 7px;border-radius:3px;font-weight:700}}
.tag.auto{{background:var(--accent-bg);color:var(--accent)}}
.tag.hand{{background:var(--warn-bg);color:var(--warn)}}
.res{{list-style:none;margin:0;padding:0}}
.res li{{display:grid;grid-template-columns:20px 1fr;gap:8px;
padding:7px 0;border-bottom:1px solid var(--rule);font-size:13.5px}}
.res li.first{{background:var(--accent-bg);margin:0 -8px;padding:8px;
border-radius:4px;border-bottom:0}}
.rk{{color:var(--faint);font-weight:700;font-size:12px}}
.res a{{color:var(--ink);text-decoration:none}}
.res a:hover{{text-decoration:underline}}
.doc{{grid-column:2;color:var(--faint);font-size:11px}}
.go{{display:inline-block;background:var(--accent);color:#fff;padding:9px 16px;
border-radius:4px;text-decoration:none;font-weight:700;font-size:13.5px}}
.ask{{font-size:13.5px;margin:14px 0 8px}}
.pick label{{display:block;padding:5px 0;font-size:13.5px;cursor:pointer}}
.none{{color:var(--faint);font-size:13.5px}}
#sum{{position:sticky;bottom:0;background:var(--card);border:1px solid var(--rule);
border-radius:7px;padding:14px 18px;margin-top:22px;font-size:14px}}
#sum b{{color:var(--accent)}}
</style></head><body><div class="wrap">
<h1>지식iN 1위 대조표</h1>
<p class="lead">{len(rows)}개 검색어 · 왼쪽은 프로그램이 가져온 것, 오른쪽은 직접 보셔야 하는 것</p>
<div class="why">
<b>무엇을 재는 건가요.</b> 프로그램은 지식iN <b>사이트 안의 검색</b> 1위는 정확히 가져옵니다.
그런데 노무사님이 실제로 보시는 것은 <b>네이버 통합검색의 지식iN 칸</b>이고,
그 순서는 프로그램으로 알 수 없습니다(네이버가 막아 뒀습니다).<br>
둘이 <b>같은지만</b> 확인하면 됩니다. 같으면 앞으로 이 확인은 필요 없습니다.<br>
<b>한 번만 하는 확인입니다.</b> 매달 하시는 일이 아닙니다.
</div>
{cards}
<div id="sum">아직 확인하지 않으셨습니다.</div>
</div>
<script>
const N={len(rows)};
function upd(){{
  const c={{same:0,in3:0,diff:0,nokin:0}};let done=0;
  for(let i=1;i<=N;i++){{
    const v=document.querySelector(`input[name="v${{i}}"]:checked`);
    if(v){{c[v.value]++;done++;}}
  }}
  const s=document.getElementById('sum');
  if(!done){{s.textContent='아직 확인하지 않으셨습니다.';return;}}
  let msg=`${{done}}/${{N}} 확인 — <b>같다 ${{c.same}}</b> · 2·3번 중 ${{c.in3}} · 다르다 ${{c.diff}}`;
  if(c.nokin) msg+=` · 지식iN 칸 없음 ${{c.nokin}}`;
  if(done===N){{
    const ok=c.same+c.in3;
    msg+='<br><br>';
    if(c.same>=Math.ceil(N*0.6))
      msg+='→ <b>1위가 대체로 맞습니다.</b> 지식iN 내부 검색만으로 충분합니다.';
    else if(ok>=Math.ceil(N*0.6))
      msg+='→ <b>1위는 자주 어긋나지만 상위 3개 안에는 있습니다.</b> 1위 하나가 아니라 <b>상위 3개를 후보로</b> 내는 편이 맞습니다.';
    else
      msg+='→ <b>많이 다릅니다.</b> 지식iN 내부 순위로는 통합검색을 대신할 수 없습니다. 이 방향은 접는 것이 낫습니다.';
  }}
  s.innerHTML=msg;
}}
document.querySelectorAll('input[type=radio]').forEach(r=>r.addEventListener('change',upd));
</script></body></html>"""
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(doc, encoding="utf-8")
    return OUT


def main() -> int:
    ap = argparse.ArgumentParser(description="지식iN 1위 대조표")
    ap.add_argument("--n", type=int, default=5, help="검색어 개수 (기본 5)")
    ap.add_argument("--kw", nargs="*", help="검색어 직접 지정")
    ap.add_argument("--no-open", action="store_true")
    a = ap.parse_args()

    kws = a.kw or pick_keywords(a.n)
    print(f"검색어 {len(kws)}개:")
    for k in kws:
        print(f"  · {k}")
    print("\n지식iN 내부 검색 조회 중...")
    path = build(kws)
    print(f"\n[완료] {path}")
    if not a.no_open:
        webbrowser.open(path.resolve().as_uri())
    return 0


if __name__ == "__main__":
    sys.exit(main())
