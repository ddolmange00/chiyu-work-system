"""지식iN 1위 수집 도구 — 사람이 검색하고, 브라우저가 읽는다. **(2026-10-13 부터 예비 수단)**

## 🔴 2026-10-13 — 주 경로가 바뀌었다

대표님 결정으로 **서버가 매일 밤 통합검색 첫 페이지를 자동으로 받는다**(작업 `kin_total`,
`collect_kin_total.py` → `chiyu/kin3.auto_total`). search.naver.com 의 robots.txt 는 여전히
`User-agent: * / Disallow: /` 이고, 이용약관 위반·차단 위험을 사무소가 알고 감수했다.
안전장치: 정직한 User-Agent·쿠키 없음·검색어 40개 상한(`CHIYU_KIN_TOTAL_LIMIT`)·3~6초 간격·
**처음 막히면 그날 전체 중단**·끄는 스위치 `CHIYU_KIN_TOTAL_AUTO=0`. 프록시 돌리기·위장·
캡차 풀기는 하지 않는다.

이 북마클릿은 **예비 수단**으로 그대로 둔다 — 네이버가 막은 날, 자동 수집을 끈 날, 또는
상한 밖의 검색어를 지금 확인하고 싶을 때 쓴다. 같은 저장소에 `수집방식: 북마클릿` 으로 들어가고,
최근 7일 안의 북마클릿 값은 자동 수집의 «빈 결과»가 지우지 못한다.

아래는 자동 수집 이전에 이 방식을 택한 이유다(기록으로 남긴다).

## 왜 이 방식인가

우리가 알고 싶은 것은 **통합검색 화면의 지식iN 칸 맨 위 글**이다.
가능한 경로를 전부 재봤고, 전부 막혔다.

    네이버 검색 API          21% 일치 (n=24, 2026-08-22 실측)
    kin.naver.com 내부검색   20% 일치 (n=5,  2026-08-23 사무소 확인)
    search.naver.com 조회    robots.txt 가 `User-agent: * / Disallow: /`
    공식 API·유료상품·제휴    조사 결과 **존재하지 않음** (2026-08-23)

두 대리 지표가 모두 20%대다. **무작위로 찍는 것과 다르지 않다.**
그래서 대리 지표를 쓰지 않는다.

## 남은 방법 하나

**사람이 검색하고, 그 화면을 읽는다.**

페이지를 가져오는 것은 노무사의 브라우저다. 우리 프로그램이 아니다.
북마클릿은 **이미 화면에 떠 있는 것을 복사**할 뿐이고, 손으로 링크를 긁는 것과
같은 일을 빠르게 해줄 뿐이다. 크롤러가 아니므로 robots.txt 와 충돌하지 않고,
차단당할 일도 없다.

    검색 → 북마클릿 클릭 → 클립보드 복사 → 다음 검색
    검색어 20개에 2~3분

## 이 방식이 성립하는 조건

**추천 키워드가 한정적이어야 한다.** 매일 20개면 사람이 할 수 있다.
3만 개면 못 한다. 이 프로젝트는 롱테일 독점이 월 400개 규모이고, 그중 실제로
지식iN 답변을 달 대상은 훨씬 적으므로 성립한다.

수집한 링크는 고정 아카이브의 `지식iN_통합검색_1위.json` 계약으로 합치며,
대시보드가 그 파일을 읽는다.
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
import json
import sys
import urllib.parse
import webbrowser
from datetime import date
import pandas as pd

from chiyu import kin3
from chiyu.paths import output_dir

ARCHIVE = output_dir()
OUT = ARCHIVE / "지식iN_수집.html"
STORE = kin3.STORE

# 북마클릿 본체.
#
# 🔴 셀렉터를 쓰지 않는다. 네이버 통합검색의 마크업은 자주 바뀌고, 클래스 이름에
#    기대면 어느 날 조용히 빈 값을 준다. 대신 **문서 순서대로 지식iN 글 링크를 모은다**
#    (같은 글은 한 번, 최대 10개). 화면에서 위에 있는 것이 문서에서도 위에 있다는 것만
#    가정한다. 2026-10-13 — 첫 번째 한 건이 아니라 첫 페이지의 지식iN 글 전부를 가져온다.
#
#    광고·더보기 링크가 섞일 수 있으므로 `qna/detail` 만 인정한다.
BOOKMARKLET = r"""javascript:(function(){
var q=new URLSearchParams(location.search).get('query')||'';
var all=[].slice.call(document.querySelectorAll('a[href*="kin.naver.com/qna/detail"]'));
if(!all.length){alert('이 화면에서 지식iN 글을 찾지 못했습니다.\n\n· 지식iN 칸이 안 보이면 "지식iN 칸이 없음"으로 기록해 주세요.\n· 검색 결과가 다 뜬 뒤에 눌러 주세요.');return;}
var seen={},rows=[];
for(var i=0;i<all.length&&rows.length<10;i++){
  var a=all[i],u=a.href.split('&answerNo=')[0],m=u.match(/docId=(\d+)/),id=m?m[1]:u;
  if(seen[id])continue;
  var t=(a.innerText||a.textContent||'').trim().replace(/\s+/g,' ').slice(0,120);
  if(!t)continue;
  seen[id]=1;rows.push([q,t,u,rows.length+1].join('\t'));
}
if(!rows.length){alert('글 제목을 읽지 못했습니다. 검색 결과가 다 뜬 뒤에 다시 눌러 주세요.');return;}
var text=rows.join('\n');
function done(){var n=document.createElement('div');n.textContent='지식iN '+rows.length+'개 복사됨 · 1위: '+rows[0].split('\t')[1].slice(0,30)+'…';n.style.cssText='position:fixed;left:50%;top:24px;transform:translateX(-50%);z-index:2147483647;background:#2E7D5B;color:#fff;padding:12px 20px;border-radius:6px;font:14px/1.4 -apple-system,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.25)';document.body.appendChild(n);setTimeout(function(){n.remove()},2400);}
if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(done,function(){window.prompt('아래를 복사해 주세요',text)})}
else{window.prompt('아래를 복사해 주세요',text)}
})();"""


def load_store() -> dict:
    if STORE.exists():
        try:
            return json.loads(STORE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
    return {}


def pick_keywords(n: int) -> list[str]:
    """오늘 답변을 달 만한 검색어. 실제 수집 결과에서 고른다.

    지식iN 답변은 **광고비가 0원**이므로, 광고로 사기엔 비싼 곳을 고르는 것이 맞다.
    `channel.py` 의 배정에서 '콘텐츠' 로 간 것이 곧 그 목록이다.
    """
    files = sorted(ARCHIVE.glob("키워드발굴_*.xlsx"))
    if not files:
        return []
    try:
        lt = pd.read_excel(files[-1], sheet_name="질병롱테일")
        rec = pd.read_excel(files[-1], sheet_name="추천키워드")
        d = pd.concat([rec, lt], ignore_index=True).drop_duplicates(subset="키워드")
    except Exception as exc:  # noqa: BLE001
        print(f"  엑셀을 읽지 못했습니다: {exc}")
        return []

    # 검색량이 실측된 것만. 미공개 구간은 지식iN 질문 자체가 없을 수 있다.
    비고 = d.get("검색량비고")
    if 비고 is not None:
        d = d[비고.isna() | (비고.astype(str).str.strip() == "")]

    # 🔴 상담 의도가 없는 검색어는 뺀다 — `channel.route()` 와 같은 기준.
    #
    #    첫 실행에서 `산업재해조사표`·`산재요양신청서`가 목록에 들어왔다.
    #    **양식을 내려받으려는 사람**이고, 지식iN 답변을 달아도 상담으로 오지 않는다.
    #    광고에서 빼는 이유와 정확히 같으므로 같은 목록을 쓴다.
    #
    #    불승인·재심사(의도단계 1)는 면제한다. `근로복지공단 불승인` 처럼
    #    기관명이 섞여 있어도 이미 상담 의도가 증명된 말이다.
    from chiyu.adscore import AD_NOISE
    잡음 = d["키워드"].astype(str).str.contains("|".join(AD_NOISE), na=False)
    최우선 = d.get("검색의도", pd.Series("", index=d.index)).astype(str).str.startswith("1_")
    빠짐 = d[잡음 & ~최우선]
    d = d[~잡음 | 최우선]
    if not 빠짐.empty:
        print(f"  ({len(빠짐)}개는 기관·서식 검색어라 뺐습니다: "
              f"{', '.join(빠짐['키워드'].astype(str).head(4))}…)")

    # 이미 수집한 것은 뺀다
    store = load_store()
    d = d[~d["키워드"].astype(str).isin(store.keys())]
    if d.empty:
        return []

    # 최우선(불승인·재심사)을 절반, 나머지는 검색량 순
    의도 = d.get("검색의도", pd.Series("", index=d.index)).astype(str)
    top = d[의도.str.startswith("1_")]
    rest = d[~의도.str.startswith("1_")]
    half = max(1, n // 2)
    got = (list(top.nlargest(half, "총검색량")["키워드"])
           + list(rest.nlargest(n - half, "총검색량")["키워드"]))
    return [str(k) for k in got][:n]


def build(keywords: list[str]) -> Path:
    store = load_store()
    rows = []
    for i, q in enumerate(keywords, 1):
        s = urllib.parse.quote(q)
        rows.append(f"""
<tr data-q="{html.escape(q)}">
  <td class="n">{i}</td>
  <td class="kw">{html.escape(q)}</td>
  <td><a class="go" href="https://search.naver.com/search.naver?query={s}"
      target="_blank" rel="noopener">검색 →</a></td>
  <td class="got"></td>
</tr>""")

    이미 = len(store)
    doc = f"""<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>지식iN 1위 수집</title>
<style>
:root{{--bg:#FBFAF7;--card:#FFF;--ink:#1B211E;--soft:#4A554F;--faint:#8A938E;
--rule:#E4E0D8;--accent:#2E7D5B;--accent-bg:#E8F3ED;--warn:#8A6218;--warn-bg:#F5EDDC}}
@media(prefers-color-scheme:dark){{:root{{--bg:#141816;--card:#1B211E;--ink:#E8EAE8;
--soft:#A8B2AC;--faint:#727C76;--rule:#2A322D;--accent:#6FBFA4;--accent-bg:#1C302A;
--warn:#D9AF62;--warn-bg:#2E2718}}}}
*{{box-sizing:border-box}}
body{{margin:0;background:var(--bg);color:var(--ink);
font:15px/1.65 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo",sans-serif}}
.wrap{{max-width:940px;margin:0 auto;padding:26px 20px 80px}}
h1{{font-size:21px;margin:0 0 4px}}
.lead{{color:var(--soft);font-size:13.5px;margin:0 0 20px}}
.box{{background:var(--card);border:1px solid var(--rule);border-radius:7px;
padding:16px 20px;margin-bottom:16px}}
.box h2{{font-size:14px;margin:0 0 10px;color:var(--accent)}}
.bm{{display:inline-block;background:var(--accent);color:#fff;padding:9px 18px;
border-radius:5px;text-decoration:none;font-weight:700;font-size:14px;cursor:grab}}
.steps{{margin:12px 0 0;padding-left:20px;font-size:13.5px;color:var(--soft);line-height:1.9}}
table{{border-collapse:collapse;width:100%;font-size:14px;background:var(--card);
border:1px solid var(--rule);border-radius:7px;overflow:hidden}}
th,td{{padding:9px 12px;border-bottom:1px solid var(--rule);text-align:left}}
th{{color:var(--faint);font-size:12px;font-weight:700;background:var(--bg)}}
td.n{{color:var(--faint);width:34px;font-size:12px}}
td.kw{{font-weight:600}}
tr.done{{background:var(--accent-bg)}}
tr.done td.kw{{color:var(--accent)}}
.go{{color:var(--accent);text-decoration:none;font-weight:700;font-size:13px;
white-space:nowrap}}
.got{{font-size:12px;color:var(--faint);max-width:300px;overflow:hidden;
text-overflow:ellipsis;white-space:nowrap}}
#paste{{width:100%;min-height:110px;font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;
padding:11px;border:1px solid var(--rule);border-radius:5px;background:var(--bg);
color:var(--ink);resize:vertical}}
.btn{{font:inherit;font-size:13.5px;font-weight:700;padding:9px 18px;border:0;
border-radius:5px;background:var(--accent);color:#fff;cursor:pointer}}
.btn.o{{background:transparent;color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}}
.why{{background:var(--warn-bg);color:var(--warn);border-radius:5px;padding:12px 16px;
font-size:13px;line-height:1.75;margin-bottom:18px}}
#stat{{position:sticky;bottom:0;background:var(--card);border:1px solid var(--rule);
border-radius:7px;padding:13px 18px;margin-top:18px;font-size:14px}}
</style></head><body><div class="wrap">
<h1>지식iN 1위 수집</h1>
<p class="lead">{date.today()} · 검색어 {len(keywords)}개
{f"· 이미 모아둔 것 {이미}개" if 이미 else ""}</p>

<div class="why">
<b>예비 수단입니다.</b> 평소에는 사무소 서버가 <b>매일 밤 자동으로</b> 통합검색 첫 페이지의
지식iN 글을 받습니다(검색어 40개까지, 네이버가 막으면 그날은 멈춥니다). 이 화면은 막힌 날,
자동 수집을 끈 날, 또는 지금 바로 확인하고 싶은 검색어가 있을 때 씁니다.<br>
검색 API(21%)나 지식iN 내부검색(20%)은 통합검색 순서를 대신하지 못하므로 <b>화면을 직접 보는 방법</b>을
남겨 둡니다. 아래 버튼이 손으로 복사하는 수고만 없애 드립니다.
</div>

<div class="box">
  <h2>준비 — 한 번만 하시면 됩니다</h2>
  <p style="font-size:13.5px;margin:0 0 10px">
  아래 초록 버튼을 <b>브라우저 북마크바로 끌어다 놓으세요.</b>
  (북마크바가 안 보이면 ⌘⇧B)</p>
  <a class="bm" href='{html.escape(BOOKMARKLET)}'>📌 지식iN 첫 페이지 복사</a>
  <ol class="steps">
    <li>아래 표에서 <b>검색 →</b> 을 누릅니다 (새 탭에서 네이버 검색)</li>
    <li>결과가 다 뜨면 북마크바의 <b>지식iN 첫 페이지 복사</b>를 누릅니다</li>
    <li>탭을 닫고 다음 검색어로 — 하나에 약 8초입니다</li>
    <li>다 하시면 맨 아래 칸에 <b>붙여넣기</b>(⌘V) 하시고 저장</li>
  </ol>
</div>

<table>
  <thead><tr><th></th><th>검색어</th><th>검색</th><th>모은 것</th></tr></thead>
  <tbody id="tb">{"".join(rows)}</tbody>
</table>

<div class="box" style="margin-top:16px">
  <h2>모은 것 붙여넣기</h2>
  <p style="font-size:13px;color:var(--soft);margin:0 0 9px">
  북마클릿이 복사한 줄을 여기에 붙여넣으세요. 여러 줄을 한 번에 붙여넣어도 됩니다.</p>
  <textarea id="paste" placeholder="검색어[탭]제목[탭]링크[탭]순위"></textarea>
  <p style="margin:11px 0 0">
    <button class="btn" id="save">저장</button>
    <button class="btn o" id="dl">파일로 내려받기</button>
  </p>
</div>

<div id="stat">아직 모은 것이 없습니다.</div>
</div>
<script>
const KW = {json.dumps(keywords, ensure_ascii=False)};
const KEY = 'kin_collect_{date.today()}';
let got = {{}};
try {{ got = JSON.parse(localStorage.getItem(KEY) || '{{}}'); }} catch (e) {{ got = {{}}; }}

function render() {{
  document.querySelectorAll('#tb tr').forEach(tr => {{
    const q = tr.dataset.q, g = got[q];
    tr.classList.toggle('done', !!g);
    tr.querySelector('.got').textContent = g ? ((g.items ? g.items.length + '개 · ' : '') + (g.title || g.link)) : '';
  }});
  const n = Object.keys(got).length;
  const s = document.getElementById('stat');
  s.textContent = n
    ? `${{n}} / ${{KW.length}} 모았습니다.` + (n >= KW.length ? '  다 하셨습니다 — 저장을 눌러 주세요.' : '')
    : '아직 모은 것이 없습니다.';
}}

document.getElementById('save').onclick = () => {{
  const txt = document.getElementById('paste').value;
  let added = 0, skipped = 0;
  const batch = {{}};
  txt.split('\n').forEach(line => {{
    const p = line.split('\t');
    if (p.length < 3) {{ if (line.trim()) skipped++; return; }}
    const [q, title, link] = p.map(x => x.trim());
    if (!q || !link) {{ skipped++; return; }}
    (batch[q] = batch[q] || []).push({{ title, link }});
    added++;
  }});
  Object.keys(batch).forEach(q => {{ got[q] = {{ title: batch[q][0].title, link: batch[q][0].link, items: batch[q] }}; }});
  try {{ localStorage.setItem(KEY, JSON.stringify(got)); }} catch (e) {{}}
  document.getElementById('paste').value = '';
  render();
  if (skipped) alert(added + '개 저장. ' + skipped + '줄은 형식이 맞지 않아 건너뛰었습니다.');
}};

document.getElementById('dl').onclick = () => {{
  const blob = new Blob([JSON.stringify(got, null, 1)], {{type: 'application/json'}});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '지식iN_통합검색_1위.json';
  a.click();
}};

render();
</script></body></html>"""
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(doc, encoding="utf-8")
    return OUT


def main() -> int:
    ap = argparse.ArgumentParser(description="지식iN 1위 수집 도구")
    ap.add_argument("--n", type=int, default=20, help="검색어 개수 (기본 20)")
    ap.add_argument("--kw", nargs="*", help="검색어 직접 지정")
    ap.add_argument("--no-open", action="store_true")
    a = ap.parse_args()

    kws = a.kw or pick_keywords(a.n)
    if not kws:
        print("검색어를 고르지 못했습니다. run.py 를 먼저 실행하거나 --kw 로 지정하세요.")
        return 1

    print(f"오늘 모을 검색어 {len(kws)}개:")
    for k in kws:
        print(f"  · {k}")
    path = build(kws)
    print(f"\n[완료] {path}")
    print("  북마클릿을 북마크바에 끌어다 놓고, 표의 '검색 →' 부터 시작하세요.")
    if not a.no_open:
        webbrowser.open(path.resolve().as_uri())
    return 0


if __name__ == "__main__":
    sys.exit(main())
