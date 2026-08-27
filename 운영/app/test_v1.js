'use strict';
/* 전달본 v1 규칙 — 배포되는 운영/chiyu_v1.js 를 직접 부른다. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const V1 = require(path.join(ROOT, 'chiyu_v1.js'));
const FIXTURE = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', '가명_7탭.json'), 'utf8'));

let n = 0;
function uid(p) { n += 1; return p + '-' + String(n).padStart(3, '0'); }

function imported() {
  n = 0;
  return V1.importWorkbook(FIXTURE, { uid: uid, now: '2026-08-19T00:00:00.000Z' });
}

function runImport() {
  const r = imported();
  assert.equal(r.bodyCount, 4, '질병 탭 합 4');
  assert.equal(r.indexCount, 4, '전체 인덱스 4');
  assert.equal(r.bodyCount, r.indexCount, '전체 = 질병 탭 합');

  const g1 = r.cases.find(k => k.caseNo === 'G-01');
  assert.ok(g1, 'G-01');
  assert.equal(g1.bodyPart, '어깨', '어꺠 → 어깨');
  assert.equal(g1.progressLabel, '특진중', '특진중 보존');
  assert.notEqual(g1.progressLabel, '상담');
  assert.notEqual(g1.progressLabel, '수임');
  assert.equal(g1.status, '진행');
  assert.equal(g1.sourceChannel, '소개', '소개를 네이버 블로그로 덮지 않음');
  assert.notEqual(g1.sourceChannel, '네이버 블로그');

  const phoneA = '01033333003';
  const custA = r.customers.filter(c => String(c.phone).replace(/\D/g, '') === phoneA);
  assert.equal(custA.length, 1, '같은 연락처 난청+진폐 → 고객 1');
  const casesA = r.cases.filter(k => k.customerId === custA[0].id);
  assert.equal(casesA.length, 2, '사건 2');
  const sheets = casesA.map(k => k.diseaseSheet).sort();
  assert.deepEqual(sheets, ['난청', '진폐최초']);

  const withRrn = r.customers.filter(c => c.rrn);
  assert.ok(withRrn.length >= 3, '주민번호는 금고 레코드에 저장');
  withRrn.forEach(c => {
    const masked = V1.maskRrn(c.rrn);
    assert.match(masked, /^\d{6}-[0-9*]{1}\*{6}$/);
    assert.equal(masked.includes('1234567'), false);
    assert.notEqual(masked, c.rrn);
  });
  assert.equal(V1.maskRrn('900101-1234567'), '900101-1******');

  const layer = V1.analysisExport({
    customers: r.customers,
    cases: r.cases,
    events: r.events,
    payments: []
  }, { uid: uid, now: '2026-08-19T00:00:00.000Z' });
  const forbidden = V1.analysisForbiddenFields(layer);
  assert.deepEqual(forbidden, [], '분석층 키에 성명·연락처·주소·주민번호·경위 없음: ' + forbidden.join(','));
  const blob = JSON.stringify(layer);
  assert.equal(blob.includes('김가명'), false);
  assert.equal(blob.includes('900101-1234567'), false);
  assert.equal(blob.includes('010-1111-1001'), false);
  assert.equal(/성명|연락처|주민번호|주소|경위/.test(Object.keys(layer.customers[0] || {}).join()), false);

  const xlsxPath = path.join(ROOT, 'fixtures', '가명_7탭.xlsx');
  if (fs.existsSync(xlsxPath)) {
    const { parseXlsxBuffer } = require(path.join(ROOT, 'xlsx_sheets.js'));
    n = 0;
    const sheets = parseXlsxBuffer(fs.readFileSync(xlsxPath));
    const xr = V1.importWorkbook(sheets, { uid: uid, now: '2026-08-19T00:00:00.000Z' });
    assert.equal(xr.bodyCount, 4);
    const gx = xr.cases.find(k => k.caseNo === 'G-01');
    assert.equal(gx.bodyPart, '어깨');
    assert.equal(gx.progressLabel, '특진중');
    assert.notEqual(gx.situation, '특진중');
    assert.equal(gx.sourceChannel, '소개');
  }

  console.log('import-export OK', {
    indexCount: r.indexCount,
    bodyCount: r.bodyCount,
    customers: r.customers.length,
    cases: r.cases.length,
    mask: V1.maskRrn('900101-1234567'),
    analysisKeys: Object.keys(layer.customers[0] || {})
  });
}

function runPanel() {
  const r = imported();
  const unapp = r.cases.find(k => k.caseNo === 'G-02');
  assert.ok(unapp);
  const info = V1.appealInfo(unapp.decisionKnownAt, '2026-08-19');
  assert.ok(info);
  assert.equal(info.due, V1.addDays('2026-06-01', 90));
  assert.equal(info.due, '2026-08-30');
  assert.equal(info.d, V1.dday('2026-08-30', '2026-08-19'));

  const need = {
    diseaseGroup: '근골격계',
    diseaseSheet: '근골격계',
    decision: '불승인',
    conditions: []
  };
  assert.equal(V1.mskCodesRequired(need), true);
  assert.equal(V1.mskCodesComplete(need), false);
  need.conditions = V1.MSK_CODES.map(m => ({ code: m.code, result: 'fail' }));
  assert.equal(V1.mskCodesComplete(need), true);
  assert.equal(V1.MSK_CODES.length, 5);

  const target = { id: 'T', diseaseGroup: '근골격계', bodyPart: '어깨', occupationSnapshot: '요양보호' };
  const small = [
    { id: 'A', diseaseGroup: '근골격계', bodyPart: '어깨', occupationSnapshot: '요양보호', decision: '승인' },
    { id: 'B', diseaseGroup: '근골격계', bodyPart: '어깨', occupationSnapshot: '요양보호', decision: '불승인' }
  ];
  const simSmall = V1.similarCases(target, small.concat([target]));
  assert.equal(simSmall.n, 2);
  assert.equal(simSmall.showRate, false);
  const txt = V1.similarPanelText(simSmall);
  assert.equal(txt.includes('%'), false, '소표본은 비율 아님: ' + txt);
  assert.match(txt, /건/);

  const many = [];
  for (let i = 0; i < 12; i++) {
    many.push({ id: 'X' + i, diseaseGroup: '근골격계', bodyPart: '어깨', occupationSnapshot: '요양보호', decision: i < 8 ? '승인' : '불승인' });
  }
  const simBig = V1.similarCases(target, many);
  assert.equal(simBig.showRate, true);
  assert.match(V1.similarPanelText(simBig), /%/);

  const pipe = V1.processActiveIndex({ diseaseGroup: '근골격계', progressLabel: '특진중' });
  assert.ok(pipe.steps.includes('특진'));
  assert.ok(pipe.steps.includes('질판위'));

  const guide = V1.nextStepGuide({ diseaseGroup: '근골격계', progressLabel: '특진중' });
  assert.match(guide.doNow, /특진|진찰/);
  const unappGuide = V1.nextStepGuide({ diseaseGroup: '근골격계', progressLabel: '불승인', decision: '불승인', decisionKnownAt: '2026-06-01' });
  assert.match(unappGuide.doNow, /90일|심사청구/);

  const pubs = [
    { title: '요양불승인처분취소 어깨', result: '취소', disease_group: '근골격계' },
    { title: '요양불승인처분취소 어깨', result: '기각', disease_group: '근골격계' },
    { title: '난청 요양', result: '기각', disease_group: '소음성 난청' }
  ];
  const pst = V1.publicStats({ diseaseGroup: '근골격계', bodyPart: '어깨' }, pubs);
  assert.equal(pst.n, 2);
  assert.equal(pst.favorable, 1);
  assert.equal(pst.showRate, false);
  const ptxt = V1.publicPanelText(pst);
  assert.equal(ptxt.includes('이 손님'), false);
  assert.match(ptxt, /공개/);

  assert.equal(V1.publicFavorable({ result: '인정' }), true);
  assert.equal(V1.publicFavorable({ result: '불인정' }), false, '불인정은 인정에 먹히지 않음');
  assert.equal(V1.publicFavorable({ result: '일부인정' }), null, '일부인정은 인정 막대에 넣지 않음');

  console.log('panel-rules OK', { due: info.due, d: info.d, similarSmall: txt, mskN: V1.MSK_CODES.length, guide: guide.doNow, public: ptxt });
}

function runArchive() {
  const html = `
<table><tr><th>연번</th><th>신청질병 내용</th><th>심의결과</th><th>심의연도</th><th>자료</th></tr>
<tr>
<td>1</td>
<!--
<td class="text-left"><a href="javascript:goView('740020210001916')">대전-2021 판정 제 1916호</a></td>
<td class="text-left">뇌혈관질환</td>
-->
<td class="text-left"><a href="javascript:goViewNew('740020210001916')" class="vistied">뇌실내 뇌내출혈</a></td>
<td>불인정</td>
<td>2021</td>
<td><button type="button" onClick="goViewNew('740020210001916')">자료보기</button></td>
</tr>
<tr>
<td>2</td>
<!--
<td class="text-left"><a href="javascript:goView('740020210001902')">대전-2021 판정 제 1902호</a></td>
<td class="text-left">호흡기질환(천식 포함)</td>
-->
<td class="text-left"><a href="javascript:goViewNew('740020210001902')" class="vistied">음식물 알레르기</a></td>
<td>인정</td>
<td>2021</td>
<td><button type="button" onClick="goViewNew('740020210001902')">자료보기</button></td>
</tr>
</table>
<a href="?gubun=%ED%97%88%EB%A6%AC&pageIndex=619&pageUnit=100">last</a>`;
  const parsed = V1.parseJilbyungListHtml(html);
  assert.equal(parsed.length, 2, '자료보기 링크를 한 행으로 세지 않음');
  assert.equal(parsed[0].source_id, '740020210001916');
  assert.equal(parsed[0].title, '뇌실내 뇌내출혈');
  assert.equal(parsed[0].result, '불인정');
  assert.equal(parsed[0].year, '2021');
  assert.equal(parsed[0].case_no, '대전-2021 판정 제 1916호');
  assert.equal(parsed[1].result, '인정');
  assert.equal(V1.jilbyungLastPage(html), 619);

  const own = V1.ownToArchiveRows([
    { id: 'K1', caseNo: 'G-01', diseaseGroup: '근골격계', bodyPart: '어깨', occupationSnapshot: '요양보호', decision: '불승인' }
  ]);
  assert.equal(own[0].layer, 'own');
  assert.equal(JSON.stringify(own).includes('김가명'), false);

  const rows = own.concat([
    { layer: 'jilbyung', title: '우측 회전근개 파열', result: '인정', disease_group: '근골격계', body_part: '어깨', year: '2021' },
    { layer: 'jaesim', title: '요양불승인처분취소 어깨', result: '기각', disease_group: '근골격계', year: '2020' }
  ]);
  const hit = V1.searchArchive(rows, { q: '어깨 회전근', layer: 'jilbyung' });
  assert.equal(hit.total, 1);
  assert.equal(hit.items[0].result, '인정');
  const all = V1.searchArchive(rows, { q: '어깨' });
  assert.equal(all.total, 3);
  const none = V1.searchArchive(rows, { q: '존재하지않는상병XYZ' });
  assert.equal(none.total, 0);

  const simsaHtml = `
<table><tr><th>번호</th><th>사건명</th><th>심사결정</th><th>결정년도</th><th>자료</th></tr>
<tr>
<td>1</td>
<td class="text-center"><a href="javascript:goViewNew('20210010224')" class="vistied">재요양 불승인 처분 취소 청구</a></td>
<td>각하</td><td>2021</td>
<td><button onClick="goViewNew('20210010224')">자료보기</button></td>
</tr>
<tr>
<td>2</td>
<td class="text-center"><a href="javascript:goViewNew('20210009836')" class="vistied">최초요양 상병 일부 불승인 등 처분 취소 청구</a></td>
<td>기각</td><td>2021</td>
<td><button onClick="goViewNew('20210009836')">자료보기</button></td>
</tr>
</table>
<a href="?gubun=%EC%9A%94%EC%96%91&pageIndex=195&pageUnit=100">last</a>`;
  const simsa = V1.parseSimsaListHtml(simsaHtml);
  assert.equal(simsa.length, 2);
  assert.equal(simsa[0].source_id, '20210010224');
  assert.equal(simsa[0].result, '각하');
  assert.equal(V1.comwelLastPage(simsaHtml), 195);

  const courtHtml = `
<table><tr><th>번호</th><th>유형</th><th>사건번호</th><th>사건명</th><th>심급</th></tr>
<tr>
<td>1</td><td>업무상질병</td>
<td class="accident"><a href="javascript:goView('2023구단65115_서울행정법원')">서울행정법원 <span>[2023구단65115]</span></a></td>
<!-- <td>만성성폐질환</td> -->
<td>요양불승인처분취소</td>
<td>1심</td>
</tr>
</table>
<a href="?pageIndex=140&pageUnit=100">last</a>`;
  const court = V1.parseSanjaeCourtListHtml(courtHtml);
  assert.equal(court.length, 1);
  assert.equal(court[0].source_id, '2023구단65115_서울행정법원');
  assert.equal(court[0].case_no, '2023구단65115');
  assert.equal(court[0].title, '요양불승인처분취소');
  assert.equal(court[0].result, '');
  assert.equal(V1.publicFavorable({ layer: 'court', result: '취소', title: '요양불승인처분취소' }), null);
  assert.equal(V1.publicFavorable({ layer: 'simsa', result: '기각' }), false);
  assert.equal(V1.publicFavorable({ layer: 'simsa', result: '취소' }), true);

  const mixed = [
    { layer: 'jilbyung', result: '인정' }, { layer: 'jilbyung', result: '불인정' },
    { layer: 'jilbyung', result: '인정' }, { layer: 'jilbyung', result: '인정' },
    { layer: 'jilbyung', result: '인정' }, { layer: 'jilbyung', result: '불인정' },
    { layer: 'simsa', result: '기각' }, { layer: 'simsa', result: '취소' },
    { layer: 'simsa', result: '기각' }, { layer: 'simsa', result: '기각' },
    { layer: 'simsa', result: '기각' }, { layer: 'simsa', result: '각하' },
    { layer: 'court', result: '', title: '요양불승인처분취소' }
  ];
  const rates = V1.appealLayerRates(mixed);
  const jil = rates.find(x => x.id === 'jilbyung');
  assert.equal(jil.showRate, true);
  assert.equal(jil.favorable, 4);
  const sim = rates.find(x => x.id === 'simsa');
  assert.equal(sim.unfavorable, 5);
  const ct = rates.find(x => x.id === 'court');
  assert.equal(ct.showRate, false);
  const tips = V1.raiseOddsTips();
  assert.ok(tips.length >= 4);
  assert.equal(JSON.stringify(tips).includes('승인됩니다'), false);
  assert.equal(JSON.stringify(tips).includes('이 건은 이깁니다'), false);
  assert.match(ct.caption || '', /승패/);

  const denyTxt = '원처분기관은 흉요추부 추간판의 퇴행성 변화가 전반적으로 관찰되고 기존 병변으로 금번 재해와는 인과관계가 없다는 의학적 소견에 따라 요양불승인 처분을 하였으며 심사결정에서도 이를 기각하였다.';
  const codes = V1.extractReasonCodes(denyTxt);
  assert.ok(codes.indexOf('DEGEN') >= 0, '퇴행 코드');
  assert.ok(codes.indexOf('CAUSAL_NO') >= 0, '인과 코드');
  assert.equal(V1.reasonLine(denyTxt).includes('퇴행') || V1.reasonLine(denyTxt).includes('인과'), true);
  const okTxt = '참석위원 공통의 의견으로 신청 상병은 업무상 질병으로 인정된다. 신체부담이 인정된다.';
  assert.ok(V1.extractReasonCodes(okTxt).indexOf('CAUSAL_YES') >= 0);

  const verdictHtml = '<h1>주문</h1><h4>요양급여 신청한 상병 "뇌실내 뇌내출혈" 은 업무상 질병으로 인정되지 아니한다.</h4><h1>위원회 판단 및 결론</h1><h4>임상의 위원들은 뇌실내 뇌내출혈 관찰되며 기저질환 재발에 의한 합병증으로 판단된다 는 의학적 소견이다.</h4><h4>업무와 신청 상병간의 상당한 인과관계를 인정할 수 없다.</h4>';
  const ver = V1.parseJilbyungVerdictHtml(verdictHtml);
  assert.match(ver.order, /인정되지 아니한다/);
  assert.ok(ver.reason_codes.indexOf('CAUSAL_NO') >= 0);
  assert.ok(ver.reason_line.length > 10);

  const pubR = [
    { layer: 'jaesim', title: '요양불승인 어깨', result: '기각', reason_line: denyTxt, reason_codes: V1.extractReasonCodes(denyTxt), disease_group: '근골격계' },
    { layer: 'jaesim', title: '요양불승인 어깨', result: '기각', reason_line: denyTxt, reason_codes: V1.extractReasonCodes(denyTxt), disease_group: '근골격계' },
    { layer: 'jilbyung', title: '우측 회전근개 파열', result: '인정', reason_line: okTxt, reason_codes: V1.extractReasonCodes(okTxt), disease_group: '근골격계' }
  ];
  const ownR = [
    { id: 'A', diseaseGroup: '근골격계', bodyPart: '어깨', occupationSnapshot: '요양보호', decision: '불승인', conditions: [{ code: 'MSK_LOAD', result: 'fail' }] },
    { id: 'B', diseaseGroup: '근골격계', bodyPart: '어깨', occupationSnapshot: '요양보호', decision: '승인', conditions: [] }
  ];
  const brief = V1.caseReasonBrief({ diseaseGroup: '근골격계', bodyPart: '어깨', occupationSnapshot: '요양보호' }, ownR, pubR);
  assert.match(brief.text, /이유/);
  assert.equal(brief.text.includes('승인됩니다'), false);
  assert.match(brief.caption, /예측이 아닙니다/);
  const sum = V1.summarizeReasons(pubR);
  assert.ok(sum.denyN >= 2);
  assert.ok(sum.denyTop.some(function (x) { return x.code === 'DEGEN' || x.code === 'CAUSAL_NO'; }));

  const ownL = V1.lessonFromCase({
    caseNo: 'G-01', diseaseGroup: '근골격계', bodyPart: '어깨', occupationSnapshot: '요양보호',
    decision: '불승인', whyNote: '작업은 있었으나 퇴행이 주된 이유',
    conditions: [{ code: 'MSK_LOAD', result: 'fail' }, { code: 'MSK_DEGEN', result: 'fail' }]
  });
  const pubL = V1.lessonFromPublic({
    layer: 'jilbyung', source_id: '1', result: '불인정', disease_group: '근골격계', body_part: '어깨',
    reason_line: denyTxt, reason_codes: V1.extractReasonCodes(denyTxt, '불인정')
  });
  assert.equal(ownL.origin, 'own');
  assert.equal(ownL.side, 'lose');
  assert.equal(pubL.origin, 'jilbyung');
  assert.deepEqual(Object.keys(ownL).sort(), Object.keys(pubL).sort());
  assert.equal(JSON.stringify(ownL).includes('김가명'), false);
  assert.match(ownL.why_lose, /퇴행|신체부담/);
  const pack = V1.lessonPack({ diseaseGroup: '근골격계', bodyPart: '어깨' }, [ownL, pubL], 5);
  assert.ok(pack.items.length >= 1);
  assert.match(pack.note, /예측이 아닙니다/);
  assert.equal(pack.prompt.includes('이긴 이유') || pack.prompt.includes('진 이유'), true);

  console.log('archive-search OK', { parsed: parsed.length, last: 619, hit: hit.items[0].title, simsa: simsa.length, court: court[0].case_no, deny: sum.denyTop[0] && sum.denyTop[0].code, lesson: ownL.watch });
}

function runSlate() {
  const spots = [
    { id: 'A', name: '상업-구로1', usage: '상업용', lat: 37.485, lng: 126.896, faces: 5, price: 48610, dataAsOf: '2026-06-01', sigungu: '구로구', sido: '서울특별시' },
    { id: 'B', name: '행정-구로청', usage: '행정용', lat: 37.495, lng: 126.888, faces: 2, price: 0, dataAsOf: '2026-06-01', sigungu: '구로구', sido: '서울특별시' },
    { id: 'C', name: '상업-구로2', usage: '상업용', lat: 37.484, lng: 126.897, faces: 3, price: 40000, dataAsOf: '2026-06-01', sigungu: '구로구', sido: '서울특별시' },
    { id: 'D', name: '상업-구로3', usage: '상업용', lat: 37.483, lng: 126.899, faces: 2, price: 35000, dataAsOf: '2026-06-01', sigungu: '구로구', sido: '서울특별시' },
    { id: 'E', name: '공공용 광장', usage: '공공용', lat: 37.486, lng: 126.895, faces: 8, price: 0, dataAsOf: '2026-06-01', sigungu: '구로구', sido: '서울특별시' }
  ];
  const pool = V1.recommendPool(spots);
  assert.equal(pool.every(s => V1.isCommercialUsage(s.usage)), true);
  assert.equal(pool.some(s => /행정|공공/.test(s.usage) && !/상업/.test(s.usage)), false);
  assert.equal(pool.length, 3);

  const slate = V1.buildSlate({
    spots: spots,
    sigungu: '구로구',
    center: { lat: 37.485, lng: 126.896 },
    radiusKm: 3,
    region: '구로디지털단지역 1km'
  });
  assert.ok(slate.dataAsOf, '데이터기준일자');
  assert.equal(slate.dataAsOf, '2026-06-01');
  assert.ok(slate.items.length >= 2, '1순위+예비');
  assert.equal(slate.items[0].rank, '1순위');
  assert.equal(slate.items[1].rank, '예비A');
  if (slate.items[2]) assert.equal(slate.items[2].rank, '예비B');
  assert.equal(slate.items.every(it => V1.isCommercialUsage(it.usage)), true);
  assert.match(slate.items[0].roadview, /map\.kakao\.com\/link\/roadview/);

  const locked = Object.assign({}, slate, { status: '게시중' });
  const rebuilt = V1.buildSlate({
    spots: spots.slice().reverse(),
    sigungu: '구로구',
    center: { lat: 37.48, lng: 126.90 },
    region: '다른 계산'
  });
  const kept = V1.maybeRebuildSlate(locked, rebuilt);
  assert.equal(kept.status, '게시중');
  assert.equal(kept.items[0].name, slate.items[0].name, '게시중이면 순위 자동 교체 없음');

  const afterFail = V1.promoteOnFail(slate, '추첨 탈락');
  assert.equal(afterFail.status, '탈락→예비 승계');
  assert.notEqual(afterFail.items[0].name, slate.items[0].name);

  console.log('slate OK', {
    pool: pool.map(s => s.name),
    ranks: slate.items.map(i => i.rank + ':' + i.name),
    dataAsOf: slate.dataAsOf,
    lockedKept: kept.items[0].name
  });
}

const which = process.argv[2] || 'all';
try {
  if (which === 'import' || which === 'all') runImport();
  if (which === 'panel' || which === 'all') runPanel();
  if (which === 'slate' || which === 'all') runSlate();
  if (which === 'archive' || which === 'all') runArchive();
} catch (e) {
  console.error('FAIL', e);
  process.exit(1);
}
