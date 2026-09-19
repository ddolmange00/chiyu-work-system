"""모바일 상담기록 폼(#14) · 인쇄용 1장 요약(#28) · 병원 리플릿(#25).

왜 필요한가
    T-01(상담 기록)이 프로젝트 전체의 병목인데, 지금 방식은 **엑셀을 열어 입력**하는
    것이다. 상담 직후 1분 안에 엑셀을 여는 일은 현실에서 잘 일어나지 않는다.
    휴대폰으로 터치 몇 번이면 실제로 기록된다.

저장 방식
    서버가 없으므로 브라우저 localStorage 에 쌓고, 필요할 때 **엑셀에 붙여넣을 형태**로
    내보낸다. 폰에서 쓰고 월말에 한 번 옮기면 된다.
    (개인정보 원칙: 성명·연락처·사건내용 칸을 만들지 않는다. 3-아 대응)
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
import sys
from datetime import date
from pathlib import Path

import openpyxl
import pandas as pd

from chiyu.paths import output_dir

ROOT = Path(__file__).resolve().parent
ARCHIVE = output_dir()
DASH = ROOT / "치유_지표정의서_대시보드_v0.3.xlsx"
KW = max(ARCHIVE.glob("키워드발굴_*.xlsx"), default=ARCHIVE / "키워드발굴_미수집.xlsx")
GOV = ROOT / "data.go"
FORM_OUT = ARCHIVE / "상담기록_모바일.html"
BRIEF_OUT = ARCHIVE / "인쇄용_이번달.html"

E = html.escape

CSS = """
:root{--paper:#F7F8F7;--surface:#FFF;--surface-2:#EFF2F0;--ink:#1A1F1D;--ink-muted:#5E6763;
--rule:#DDE1DE;--accent:#1F5D4C;--accent-bg:#E4EFEA;--alert:#A03A28;--warn:#8A6218;--warn-bg:#F5EDDC;
--f:-apple-system,BlinkMacSystemFont,"Segoe UI","Malgun Gothic","Apple SD Gothic Neo",sans-serif;
--m:"Consolas",ui-monospace,monospace}
@media(prefers-color-scheme:dark){:root:not([data-theme="light"]){--paper:#141816;--surface:#1B211E;
--surface-2:#232A26;--ink:#E8EBE9;--ink-muted:#A3ADA7;--rule:#2E3733;--accent:#6FBFA4;
--accent-bg:#1C302A;--alert:#E08B78;--warn:#D9AF62;--warn-bg:#2E2718}}
:root[data-theme="dark"]{--paper:#141816;--surface:#1B211E;--surface-2:#232A26;--ink:#E8EBE9;
--ink-muted:#A3ADA7;--rule:#2E3733;--accent:#6FBFA4;--accent-bg:#1C302A;--alert:#E08B78;
--warn:#D9AF62;--warn-bg:#2E2718}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font-family:var(--f);font-size:16px;
line-height:1.6;-webkit-font-smoothing:antialiased;word-break:keep-all}
.wrap{max-width:560px;margin:0 auto;padding:20px 16px 60px}
h1{font-size:21px;margin:0 0 4px}
.sub{font-size:12.5px;color:var(--ink-muted);margin:0 0 18px}
label{display:block;font-size:12.5px;font-weight:700;color:var(--ink-muted);margin:14px 0 5px}
select,input[type=date],textarea{width:100%;font:inherit;font-size:16px;padding:11px 12px;
border:1px solid var(--rule);border-radius:6px;background:var(--surface);color:var(--ink)}
select:focus-visible,input:focus-visible,textarea:focus-visible,button:focus-visible{
outline:2px solid var(--accent);outline-offset:2px}
.btn{width:100%;font:inherit;font-size:16px;font-weight:700;padding:15px;border:0;border-radius:6px;
background:var(--accent);color:#fff;margin-top:20px;cursor:pointer}
.btn.ghost{background:var(--surface);color:var(--ink-muted);border:1px solid var(--rule);
font-size:14px;padding:11px;margin-top:9px}
.saved{border:1px solid var(--rule);background:var(--surface);border-radius:6px;margin-top:22px}
.saved h2{font-size:14px;margin:0;padding:12px 15px;border-bottom:1px solid var(--rule)}
.rec{padding:11px 15px;border-bottom:1px solid var(--surface-2);font-size:13.5px}
.rec:last-child{border-bottom:0}
.rec b{display:block;font-size:14px}
.rec span{color:var(--ink-muted);font-size:12.5px}
.msg{background:var(--accent-bg);color:var(--accent);padding:12px 15px;border-radius:6px;
margin-top:14px;font-weight:700;font-size:14px;text-align:center}
textarea{font-family:var(--m);font-size:12.5px;margin-top:10px}
.note{font-size:12px;color:var(--ink-muted);margin-top:16px;line-height:1.65}
"""


def load_codes() -> dict[str, list[str]]:
    wb = openpyxl.load_workbook(DASH)
    ws = wb["코드값"]
    cols = {"유입경로": 1, "확인방법": 2, "상담방식": 3, "사건단계": 4,
            "상담분야": 5, "직종": 6, "수임여부": 7, "인입시각": 8, "거주시도": 9}
    out = {}
    for name, c in cols.items():
        vals = [ws.cell(r, c).value for r in range(5, ws.max_row + 1)]
        out[name] = [str(v) for v in vals if v]
    wb.close()
    return out


FORM_JS = r"""
const K='chiyu_consult';
const F=['d','f1','f2','f3','f4','f5','f6','f7','f8','f9'];
const load=()=>JSON.parse(localStorage.getItem(K)||'[]');
const save=v=>localStorage.setItem(K,JSON.stringify(v));
document.getElementById('d').valueAsDate=new Date();

function render(){
  const rs=load();
  document.getElementById('cnt').textContent=rs.length;
  document.getElementById('list').innerHTML=rs.slice().reverse().map(r=>
    `<div class="rec"><b>${r.f5||'-'} · ${r.f4||'-'}</b>
     <span>${r.d} · ${r.f1||'-'} · ${r.f9||'-'}</span></div>`).join('')
    || '<div class="rec"><span>아직 기록이 없습니다.</span></div>';
}
document.getElementById('save').addEventListener('click',()=>{
  const r={}; F.forEach(f=>r[f]=document.getElementById(f).value);
  if(!r.d||!r.f1){document.getElementById('msg').innerHTML=
    '<div class="msg" style="background:var(--warn-bg);color:var(--warn)">상담일자와 유입경로는 선택해 주세요</div>';return;}
  const rs=load(); rs.push(r); save(rs); render();
  ['f2','f3','f4','f5','f6','f7','f8','f9'].forEach(f=>document.getElementById(f).value='');
  document.getElementById('msg').innerHTML='<div class="msg">저장했습니다 ✓</div>';
  setTimeout(()=>document.getElementById('msg').innerHTML='',2000);
});
document.getElementById('exp').addEventListener('click',()=>{
  const t=document.getElementById('out'), c=document.getElementById('copy');
  t.value=load().map(r=>[r.d,r.f1,r.f2,r.f3,r.f4,r.f5,r.f6,r.f9,'','','',r.f7,r.f8,''].join('\\t')).join('\\n');
  t.hidden=false; c.hidden=false;
});
document.getElementById('copy').addEventListener('click',async()=>{
  const t=document.getElementById('out');
  try{await navigator.clipboard.writeText(t.value);
    document.getElementById('msg').innerHTML='<div class="msg">복사했습니다 ✓</div>';}
  catch(e){t.select();}
});
render();
"""


def build_form(codes: dict) -> str:
    def sel(key, name, req=True):
        opts = "".join(f'<option>{E(v)}</option>' for v in codes.get(key, []))
        return (f'<label for="{name}">{E(key)}</label>'
                f'<select id="{name}"{" required" if req else ""}>'
                f'<option value="">— 선택 —</option>{opts}</select>')

    return f"""<title>상담기록 — 치유</title>
<style>{CSS}</style>
<div class="wrap">
<h1>상담기록</h1>
<p class="sub">상담 끝나고 1분이면 됩니다. 모르는 칸은 비워 두셔도 됩니다.<br>
<b>성명·연락처·사건내용은 적지 않습니다.</b></p>

<label for="d">상담일자</label>
<input type="date" id="d">
{sel("유입경로","f1")}
{sel("확인방법","f2",False)}
{sel("상담방식","f3",False)}
{sel("사건단계","f4")}
{sel("상담분야","f5")}
{sel("직종","f6",False)}
{sel("인입시각","f7",False)}
{sel("거주시도","f8",False)}
{sel("수임여부","f9")}
<label for="kw">유입 키워드 <span style="font-weight:400">(아시는 경우만)</span></label>
<input type="date" id="kwdummy" hidden>
<select id="kw"><option value="">— 모름 —</option>
<option>직접 물어보지 못함</option></select>

<button class="btn" id="save">기록 저장</button>
<div id="msg"></div>

<div class="saved"><h2>이번 달 기록 <span id="cnt">0</span>건</h2><div id="list"></div></div>
<button class="btn ghost" id="exp">엑셀에 붙여넣을 형태로 보기</button>
<textarea id="out" rows="6" hidden readonly aria-label="내보내기"></textarea>
<button class="btn ghost" id="copy" hidden>복사하기</button>

<p class="note">저장한 기록은 <b>이 휴대폰 안에만</b> 있습니다. 서버로 보내지 않습니다.<br>
월말에 «엑셀에 붙여넣을 형태로 보기» → 복사 → 통합 대시보드 「3. 상담기록지」에 붙여넣으세요.<br>
브라우저 기록을 지우면 사라지니, 월말 옮기기를 잊지 마세요.</p>
</div>
<script>{FORM_JS}</script>"""


def build_brief(gold, kin, ad_top, season_note) -> str:
    rows = "".join(
        f'<tr><td class="n">{i}</td><td><b>{E(str(r["키워드"]))}</b><br>'
        f'<span class="d">{E(str(r["_title"]))}</span></td>'
        f'<td class="n">{int(r["총검색량"]):,}</td></tr>'
        for i, (_, r) in enumerate(gold.iterrows(), 1))
    ads = "".join(f'<li>{E(str(r["키워드"]))} <span class="d">클릭당 {int(r["예상CPC"]):,}원</span></li>'
                  for _, r in ad_top.head(6).iterrows())
    kins = "".join(f'<li>{E(q["q"][:52])}</li>' for q in kin[:5])
    return f"""<title>이번 달 할 일 — 치유</title>
<style>{CSS}
@page{{size:A4;margin:14mm}}
.wrap{{max-width:820px}}
@media print{{body{{background:#fff}}.noprint{{display:none}}
 .sec{{break-inside:avoid}}}}
h1{{font-size:24px;margin:0 0 2px}}
.sec{{border:1px solid var(--rule);background:var(--surface);border-radius:4px;padding:14px 17px;margin-top:14px}}
.sec h2{{font-size:15px;margin:0 0 9px;color:var(--accent);display:flex;gap:8px;align-items:baseline}}
.sec h2 span{{font-size:11px;font-weight:400;color:var(--ink-muted)}}
table{{border-collapse:collapse;width:100%;font-size:13px}}
td{{padding:6px 8px;border-bottom:1px solid var(--surface-2);vertical-align:top}}
td.n{{text-align:right;font-family:var(--m);width:38px;color:var(--ink-muted)}}
.d{{font-size:12px;color:var(--ink-muted)}}
ul{{margin:0;padding-left:19px}}li{{font-size:13px;margin-bottom:4px}}
.chk{{display:grid;gap:7px;margin:0;padding:0;list-style:none}}
.chk li{{display:grid;grid-template-columns:16px 1fr;gap:9px;font-size:13.5px}}
.chk i{{display:block;width:13px;height:13px;border:1.5px solid var(--ink-muted);border-radius:2px;margin-top:3px}}
</style>
<div class="wrap">
<h1>이번 달 할 일</h1>
<p class="sub">노동법률사무소 치유 · {date.today():%Y년 %m월} · 벽에 붙여 두고 하나씩 지워 가세요</p>

<div class="sec"><h2>체크리스트</h2>
<ul class="chk">
<li><i></i><span><b>블로그 글 4개</b> — 아래 목록에서 위부터</span></li>
<li><i></i><span><b>지식iN 답변 3개</b> — 하루 10분</span></li>
<li><i></i><span><b>파워링크 검색어 2~3개 추가</b></span></li>
<li><i></i><span><b>스마트플레이스 확인</b> — ‘산재 노무사’로 검색해 보기</span></li>
<li><i></i><span><b>상담 올 때마다 1분 기록</b> — “어디서 보고 오셨어요?” 꼭 묻기</span></li>
</ul></div>

<div class="sec"><h2>블로그 글감 <span>검색은 있는데 글이 적은 검색어</span></h2>
<table><tbody>{rows}</tbody></table></div>

<div class="sec"><h2>광고로 살 검색어 <span>클릭당 1~2천원대</span></h2><ul>{ads}</ul></div>

<div class="sec"><h2>지식iN 답변 대상</h2><ul>{kins}</ul></div>

<div class="sec"><h2>기억할 것</h2>
<ul><li>{E(season_note)}</li>
<li>산재는 계절을 타지 않습니다. <b>글은 아무 때나 쓰셔도 됩니다.</b></li>
<li>글 하나는 <b>1,500자 이상</b>, 제목에 검색어를 그대로 넣으세요.</li>
<li>지역 이름보다 <b>질병·직종</b>을 넣은 글이 훨씬 많은 사람에게 닿습니다(서울 밖이 84.9%).</li></ul></div>

<button class="btn noprint" onclick="window.print()">인쇄하기</button>
</div>"""


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    codes = load_codes()
    FORM_OUT.write_text(build_form(codes), encoding="utf-8")
    print(f"저장: {FORM_OUT}  ({FORM_OUT.stat().st_size/1024:.0f} KB)")
    print(f"  드롭다운 {sum(len(v) for v in codes.values())}개 항목")

    rec = pd.read_excel(KW, sheet_name="추천키워드")
    gold = rec[rec["사분면"].astype(str).str.startswith("1_")].nlargest(6, "괴리도").copy()

    sys.path.insert(0, str(ROOT))
    from build_html import titles  # noqa: E402
    gold["_title"] = [titles(r)[0][1] for _, r in gold.iterrows()]

    AD_NOISE = "근로복지공단|양식|서식|계산기|등급표|장애등급|병원|지사|가입|요율|보험료"
    ad = rec.dropna(subset=["예상CPC"])
    ad = ad[(ad["검색량비고"].isna() | (ad["검색량비고"] == ""))]
    ad = ad[(ad["예상CPC"] <= 3000) & (~ad["키워드"].str.contains(AD_NOISE, na=False))]
    ad = ad.sort_values("예상CPC")

    sup = json.loads((ARCHIVE / "작성지원.json").read_text(encoding="utf-8"))
    m = date.today().month
    note = ("다음 달은 더위 관련 검색이 오르기 시작합니다 — 열사병·온열질환 글을 지금 써 두세요."
            if m == 4 else
            "다음 달부터 추위 관련 검색이 오릅니다 — 한랭질환·뇌심혈관 글을 지금 써 두세요."
            if m == 10 else
            "더위 글은 5월에, 추위 글은 11월에 써 두시면 성수기를 잡습니다.")

    BRIEF_OUT.write_text(build_brief(gold, sup.get("kin", []), ad, note), encoding="utf-8")
    print(f"저장: {BRIEF_OUT}  ({BRIEF_OUT.stat().st_size/1024:.0f} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
