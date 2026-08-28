import {describe,expect,it} from 'vitest';
import {archiveBodyPartFromDisease,archiveBodyPartsFromDisease,archiveStructuredSummary,archiveDecisionKeySentence,archiveKoreanDiseaseName,archiveOutcomeDirection,archiveSearchableTenureMonths,lawOpenDataJsonToArchiveHtml,parseArchiveDecisionHtml,publicArchiveSourceUrl,segmentArchiveReasoning} from '../src/archiveKnowledge.js';

describe('archive decision knowledge extraction',()=>{
  it('keeps the court order, detailed reason, outcome and cited statutes together',()=>{
    const html=`<div class="order"><h1>주문</h1><h4>상고를 기각한다.</h4><h4>상고비용은 원고가 부담한다.</h4><h1>이유</h1><h4>이 사건 기록과 원심판결 및 상고이유서를 모두 살펴보았으나, 상고이유에 관한 주장은 <a href="http://law.go.kr/법령/상고심절차에 관한 특례법/제4조 제1항">「상고심절차에 관한 특례법」제4조 제1항</a> 각 호에 정한 사유를 포함하지 아니하거나 이유가 없다고 인정되므로, <a href="http://law.go.kr/법령/상고심절차에 관한 특례법/제5조">위 법 제5조</a>에 의하여 상고를 기각한다.</h4><h4>2024. 12. 12.</h4></div>`;
    const parsed=parseArchiveDecisionHtml(html);
    expect(parsed.orderText).toContain('상고를 기각한다');
    expect(parsed.reasoningText).toContain('상고이유에 관한 주장은');
    expect(parsed.reasoningText).not.toContain('2024. 12. 12');
    expect(parsed.outcome).toBe('기각');
    expect(parsed.decidedOn).toBe('2024-12-12');
    expect(parsed.reasonCodes).toContain('APPEAL_REJECTED');
    expect(parsed.legalCitations).toContain('상고심절차에 관한 특례법 제4조 제1항');
    expect(parsed.legalCitations).toContain('상고심절차에 관한 특례법 제5조');
    expect(parsed.legalCitations).not.toContain('위 법 제5조');
  });

  it('does not mistake an unfavorable outcome containing 취소 in the case title',()=>{
    expect(archiveOutcomeDirection('기각')).toBe('unfavorable');
    expect(archiveOutcomeDirection('불인정')).toBe('unfavorable');
    expect(archiveOutcomeDirection('취소')).toBe('favorable');
  });

  it('extracts occupation and exposure tenure from a disease decision body, not a commented template',()=>{
    const html=`<main><div class="order">
      <h1>주문</h1><p>신청 상병은 업무상 질병으로 인정되지 아니한다.</p>
      <h1>신청 내용</h1><p>신청인은 4년 동안 반복 작업을 하였다고 주장한다.</p>
      <h1>진료기록 및 의학적 소견</h1><p>2. 직업력 : 자동차 부품 조립원, 유해요인 노출기간 10년 11개월</p>
      <h1>위원회 판단 및 결론</h1><p>업무 내용과 의학적 소견을 종합하면 상당인과관계를 인정하기 어렵다.</p>
    </div><!-- <div class="order"><h1>이유</h1><p>화면 예시용 이유입니다.</p></div> --></main>`;
    const parsed=parseArchiveDecisionHtml(html);
    expect(parsed.orderText).toContain('업무상 질병으로 인정되지 아니한다');
    expect(parsed.reasoningText).toContain('상당인과관계를 인정하기 어렵다');
    expect(parsed.reasoningText).not.toContain('화면 예시용 이유');
    expect(parsed.occupation).toBe('자동차 부품 조립원');
    expect(parsed.tenureText).toBe('10년 11개월');
    expect(parsed.tenureBand).toBe('10–19년');
    expect(parsed.workProfile.tenureKind).toBe('exposure');
    expect(parsed.workProfile.tenureConfidence).toBe('high');
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('10년 11개월');
    expect(parsed.sections.map(section=>section.heading)).toEqual(['주문','신청 내용','진료기록 및 의학적 소견','위원회 판단 및 결론']);
    expect(parsed.majorContentText).toContain('[신청 내용]');
  });

  it('keeps the official disease name and separately extracts a Korean diagnosis with source evidence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order">
      <h1>주문</h1><p>신청 상병 “Cerebral infarction, Heriplegia, Dysarthria and anarthria”은 산업재해보상보험법상 업무상질병으로 인정한다.</p>
      <h1>신청 내용</h1><p>신청인은 병원 숙소에서 갑자기 쓰러져 ○○병원에서 우측 중대뇌동맥 경색증을 진단받고 최초요양급여신청서를 제출하였다.</p>
      <h1>위원회 판단 및 결론</h1><p>신청 상병과 업무 사이의 상당인과관계를 인정한다.</p>
    </div>`);
    expect(parsed.diseaseProfile.diseaseName).toBe('Cerebral infarction, Heriplegia, Dysarthria and anarthria');
    expect(parsed.diseaseProfile.koreanDiseaseName).toBe('우측 중대뇌동맥 경색증');
    expect(parsed.diseaseProfile.candidates.map(candidate=>candidate.kind)).toEqual(expect.arrayContaining(['application','diagnosis']));
    expect(parsed.diseaseProfile.evidence[0]?.quote).toContain('Cerebral infarction');
    expect(parsed.diseaseProfile.candidates.find(candidate=>candidate.name==='우측 중대뇌동맥 경색증')?.evidence.quote).toContain('진단받고');
  });

  it('does not invent a disease name from generic application language',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>신청 상병은 업무상 질병으로 인정되지 아니한다.</p><h1>위원회 판단 및 결론</h1><p>신청상병이 의학적으로 확인된다는 소견이나 업무 관련성은 낮다.</p></div>`);
    expect(parsed.diseaseProfile.diseaseName).toBeNull();
    expect(parsed.diseaseProfile.koreanDiseaseName).toBeNull();
    expect(parsed.diseaseProfile.candidates).toEqual([]);
  });

  it('keeps the complete approved disease list ahead of later disability-diagnosis labels',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>처분 내용</h1><p>청구인은 업무상 재해로 상병명‘장간막 손상, 비장 손상, 외상성 뇌손상(뇌출혈), (추가상병) 좌측 편마비, 수면장애’를 승인받아 요양하였다.</p><h1>의학적 소견</h1><p>장해의 원인이 되는 상병명 : 기질성 정신장해</p><p>장해의 원인이 되는 상병명 : 외상성 뇌내출혈</p></div>`);
    expect(parsed.diseaseProfile.diseaseName).toBe('장간막 손상, 비장 손상, 외상성 뇌손상(뇌출혈), 좌측 편마비, 수면장애');
    expect(parsed.diseaseProfile.candidates.find(candidate=>candidate.name==='외상성 뇌내출혈')).toMatchObject({kind:'diagnosis'});
    expect(parsed.diseaseProfile.evidence[0]?.quote).toContain('승인받아');
  });

  it('does not treat an expressly denied historical diagnosis as the application disease',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>신청 상병은 인정되지 않는다.</p><h1>인정 사실</h1><p>과거 신청 상병과 동일한 부위에 경추간판탈출증을 진단받은 적은 없다는 진술이 확인된다.</p></div>`);
    expect(parsed.diseaseProfile.diseaseName).toBeNull();
    expect(parsed.diseaseProfile.candidates).toEqual([]);
  });

  it('calculates current-employer tenure from recognized entry date and the official decision date',()=>{
    const html=`<table><tr><th>판정일</th><td>2021. 12. 29.</td></tr></table><div class="order">
      <h1>주문</h1><h4>신청 상병은 업무상 질병으로 인정되지 아니한다.</h4>
      <h1>인정 사실</h1><h4>가. 근로관계</h4><h4>○ 입사일자 : 2011. 1. 10.</h4><h4>○ 담당업무 : 생활폐기물 수거원</h4>
      <h1>위원회 판단 및 결론</h1><h4>업무 관련성을 인정하기 어렵다.</h4></div>`;
    const parsed=parseArchiveDecisionHtml(html);
    expect(parsed.decidedOn).toBe('2021-12-29');
    expect(parsed.occupation).toBe('생활폐기물 수거원');
    expect(parsed.tenureText).toBe('10년 11개월');
    expect(parsed.workProfile.tenureKind).toBe('current_employment');
    expect(parsed.workProfile.tenureConfidence).toBe('medium');
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('입사일자');
  });

  it('keeps claimant-stated tenure low confidence and does not mistake weekly hours for tenure',()=>{
    const html=`<div class="order"><h1>주문</h1><h4>청구를 기각한다.</h4>
      <h1>신청인 주장</h1><h4>신청인은 약 15년 동안 버스 운전 업무에 종사하였다고 주장한다.</h4>
      <h1>인정 사실</h1><h4>주 5일, 매주 약 48시간 근무하였다.</h4>
      <h1>위원회 판단 및 결론</h1><h4>신청인의 주장을 받아들이기 어렵다.</h4></div>`;
    const parsed=parseArchiveDecisionHtml(html);
    expect(parsed.tenureText).toBe('15년');
    expect(parsed.workProfile.tenureConfidence).toBe('low');
    expect(parsed.workProfile.tenureKind).toBe('stated');
    expect(parsed.workProfile.tenureEvidence[0]?.heading).toBe('신청인 주장');
  });

  it('does not publish a career duration that the source expressly rejects for lack of evidence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 30년 이상 배관공 업무에 종사하였다고 주장하지만 이를 인정할 객관적 자료가 없고, 산재보험가입 사업장에서 근무하였는지도 불분명하다.</p></div>`);
    expect((parsed.workProfile.tenureCandidates??[]).some(candidate=>candidate.months===360&&candidate.searchEligible)).toBe(false);
    expect(parsed.tenureText).toBeNull();
  });

  it('selects a publishable current-employment candidate and always marks the representative duration searchable',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2015.04.14. 사업장 화장실에서 갑자기 쓰러져 신청 상병을 진단받았다.</p><h1>인정 사실</h1><p>입사일 : 1982.11.1. ○○에서 근무를 시작하여 현재 ○○에 근무 중(30년 이상 근무)</p><h1>위원회 판단 및 결론</h1><p>신청인은 ○○에서 33년간 근무하였고 업무상 질병이라는 주장이다.</p></div>`,null,{decidedOn:'2015-04-14'});
    expect(parsed).toMatchObject({tenureText:'32년 5개월'});
    const primary=(parsed.workProfile.tenureCandidates??[]).filter(candidate=>candidate.isPrimary);
    expect(primary).toHaveLength(1);
    expect(primary[0]).toMatchObject({months:389,kind:'current_employment',searchEligible:true});
    expect(archiveSearchableTenureMonths(parsed.workProfile)).toContain(389);
  });

  it('returns unknown instead of guessing a work period from unrelated year values',()=>{
    const html=`<div class="order"><h1>주문</h1><h4>청구를 기각한다.</h4><h1>이유</h1><h4>2019년 건강검진 결과와 주 52시간 기준을 검토하였다.</h4></div>`;
    const parsed=parseArchiveDecisionHtml(html);
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureConfidence).toBe('none');
  });

  it('understands career, current-range and narrative variants found in the official archive',()=>{
    const career=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><h4>인정한다.</h4><h1>인정 사실</h1><h4>직업력: 환경미화원, 경력 3년 11개월</h4><h1>위원회 판단 및 결론</h1><h4>업무관련성이 높다.</h4></div>`);
    expect(career.occupation).toBe('환경미화원');
    expect(career.tenureText).toBe('3년 11개월');
    expect(career.workProfile.tenureKind).toBe('total_employment');

    const current=parseArchiveDecisionHtml(`<table><tr><th>판정일</th><td>2021. 12. 31.</td></tr></table><div class="order"><h1>주문</h1><h4>인정한다.</h4><h1>인정 사실</h1><h4>직종(담당업무) : 생산직(슬리터 공정 오퍼레이터)</h4><h4>2014. 5. 26. ~ 현재 / ㈜○○○○○ / 고용보험 자료</h4><h1>위원회 판단 및 결론</h1><h4>관련성이 높다.</h4></div>`);
    expect(current.occupation).toBe('생산직(슬리터 공정 오퍼레이터)');
    expect(current.tenureText).toBe('7년 7개월');
    expect(current.workProfile.tenureConfidence).toBe('medium');
  });

  it('does not add treatment date ranges to employment history',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><h4>기각한다.</h4><h1>진료기록 및 의학적 소견</h1><h4>2019.07.16.~2021.08.25. / ○○병원 / 회전근개증후군 / 8회</h4><h1>인정 사실</h1><h4>2015.10.01.~2021.08.24. / ㈜○○ / 자동차변속기 조립 / 고용보험</h4><h1>위원회 판단 및 결론</h1><h4>관련성이 낮다.</h4></div>`);
    expect(parsed.workProfile.employmentHistory).toHaveLength(1);
    expect(parsed.workProfile.employmentHistory[0]?.description).toContain('자동차변속기 조립');
  });

  it('recovers court reasoning when the source omits the reason heading',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><h4>원고의 항소를 기각한다.</h4><h1>청구취지 및 항소취지</h1><h4>제1심 판결을 취소한다.</h4><h4>이 법원의 판결 이유는 제1심 판결 이유와 같다.</h4><h4>따라서 원고의 항소를 기각한다.</h4></div>`);
    expect(parsed.sections.find(section=>section.key==='claim')?.text).toBe('제1심 판결을 취소한다.');
    expect(parsed.sections.find(section=>section.key==='reasoning')?.heading).toBe('이유(원문 표제 누락)');
    expect(parsed.reasoningText).toContain('이 법원의 판결 이유는');
  });

  it('reads bracket-labeled Law Open Data decisions as real sections',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order">【주문】원고의 청구를 기각한다.<br/>【청구취지】피고의 처분을 취소한다.<br/>【이유】원고는 생산직 근로자로 근무하였으나 업무관련성을 인정하기 어렵다.</div>`);
    expect(parsed.sections.map(section=>section.heading)).toEqual(['주문','청구취지','이유']);
    expect(parsed.orderText).toContain('청구를 기각한다');
    expect(parsed.reasoningText).toContain('생산직 근로자');
  });

  it('converts both Law Open Data JSON contracts through the shared parser input',()=>{
    const precedent=parseArchiveDecisionHtml(lawOpenDataJsonToArchiveHtml(JSON.stringify({PrecService:{선고일자:'20240131',판례내용:'【주문】원고의 청구를 기각한다.<br/>【이유】원고는 운전기사로 3년간 근무하였다.'}}),'prec'));
    const review=parseArchiveDecisionHtml(lawOpenDataJsonToArchiveHtml(JSON.stringify({IaciacService:{결정일자:'2023-12-20',주문:'청구를 기각한다.',이유:'직업력: 용접공, 5년'}}),'iaciac'));
    expect(precedent.orderText).toContain('기각');expect(precedent.tenureText).toBe('3년');
    expect(review.reasoningText).toContain('직업력');expect(review.occupation).toBe('용접공');
    expect(precedent.decidedOn).toBe('2024-01-31');expect(review.decidedOn).toBe('2023-12-20');
  });

  it('replays normalized local Law Open Data cache records through the same converter',()=>{
    const review=parseArchiveDecisionHtml(lawOpenDataJsonToArchiveHtml(JSON.stringify({source:'law_iaciac',source_id:'12717',decided_on:'2011.5.19',order:'청구인의 재심사청구를 기각한다.',reason:'청구인은 현장 작업반장으로 2010. 6. 26.부터 작업을 해오다가 2010. 7. 24. 업무상 재해가 발생하였다.'}),'iaciac'));
    const precedent=parseArchiveDecisionHtml(lawOpenDataJsonToArchiveHtml(JSON.stringify({source:'law_prec_comwel',source_id:'fixture',decided_on:'2024-01-31',order:'상고를 기각한다.',reason:'원고는 용접공으로 3년간 근무하였다.'}),'prec'));
    expect(review.decidedOn).toBe('2011-05-19');
    expect(review.reasoningText).toContain('2010. 6. 26.부터 작업을 해오다가');
    expect(precedent.decidedOn).toBe('2024-01-31');
    expect(precedent.orderText).toContain('상고를 기각한다');
    expect(precedent.reasoningText).toContain('용접공으로 3년간 근무하였다');
  });

  it('does not index a negated one-month threshold or monthly payroll attendance as tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 현장에서 작업하였으나 재해발생 현장에서 1개월 이상 근로를 하지 않은 상태에서 재해가 발생하였다.</p><p>2010년 6월 노무비 총액 503,000원(출역일수 5일, 노무비 단가 100,600원)이 지급되었다.</p><p>재해발생일을 기준으로 해당 사업장에서 1개월 이상 근무한 사실이 없어 적용 제외 대상에는 해당되지 않는다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates).toEqual([]);
  });

  it('does not turn treatment and health-insurance date ranges into employment candidates in minified decisions',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>사실관계 청구인은 1995. 4. 8.~2012. 12. 31. 검탄부로 근무하였다. 과거 산재 처리내역 (1) 승인상병명: 난청 (2) 요양승인기간: 2013. 3. 13.~2013. 5. 31. (3) 장해등급 결정. 의무기록상 건강보험 수진내역 - 2011. 11. 8.~2012. 1. 3. 이두근 힘줄염.</p></div>`);
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:212,searchEligible:true})]));
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===2||candidate.months===1)).toBe(false);
  });

  it('ignores the Law Open Data placeholder decision date',()=>{
    const parsed=parseArchiveDecisionHtml(lawOpenDataJsonToArchiveHtml(JSON.stringify({PrecService:{선고일자:'00010101',판례내용:'【주문】기각한다.<br/>【이유】이유 없다.'}}),'prec'));
    expect(parsed.decidedOn).toBeNull();
  });

  it('does not turn a narrative fragment after a duration into an occupation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>해당 근무력은 10년 미만이고 이후 목수 직력 등에서 밀폐된 공간 내 작업을 수행하였다.</p></div>`);
    expect(parsed.tenureText).toBe('10년');
    expect(parsed.occupation).toBeNull();
  });

  it('does not treat a statutory duration definition as claimant tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>3개월 이상 계속되는 경우 그 근로자 및 같은 사업에서 같은 직종에 종사하는 근로자를 말한다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
    expect(parsed.occupation).toBeNull();
  });

  it('keeps a long plain-text reason when an event date appears near the beginning',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>청구인은 2010. 7. 24. 재해를 당하였다. 이후 조사된 업무내용과 의학적 소견을 종합하면 상당인과관계를 인정하기 어렵다.</p></div>`);
    expect(parsed.reasoningText).toContain('상당인과관계를 인정하기 어렵다');
  });

  it('stops an explicit occupation at the next compact field label',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>직종 및 담당업무: 미장공○ 근로시간: 오전 8시부터 오후 5시</p><h1>위원회 판단 및 결론</h1><p>관련성이 낮다.</p></div>`);
    expect(parsed.occupation).toBe('미장공');
  });

  it('normalizes a narrative occupational role without keeping the following work schedule',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>인정 사실</h1><p>청구인은 약 11년간 원단입고 책임자로 주 6일 하루 9시간 이상을 근무하였다.</p><h1>위원회 판단 및 결론</h1><p>관련성이 높다.</p></div>`);
    expect(parsed.occupation).toBe('원단입고 책임자');
    expect(parsed.tenureText).toBe('11년');
  });

  it('extracts a factual task phrase performed after entry as the occupation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>신청인은 2017. 11. 20. 소속 사업장에 입사하여 위생도기 항공기 도장 업무를 수행하는 자로, 근무형태는 주 5일 근무라고 한다.</p><h1>위원회 판단 및 결론</h1><p>관련성이 낮다.</p></div>`);
    expect(parsed.occupation).toBe('위생도기 항공기 도장');
    expect(parsed.workProfile.occupationEvidence[0]?.quote).toContain('도장 업무를 수행하는 자');
  });

  it('extracts confirmed performed duties with omitted particles and intervening employment changes',()=>{
    const leader=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>고인은 2015. 5. 1. 소속 사업장에 일용직으로 입사하여 작업반 총괄 업무 등을 수행한 자로 확인된다.</p></div>`);
    const pipe=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>고인은 2018.01.08. 소속 사업장에 일용공으로 입사하여 배관 업무 수행하였다.</p></div>`);
    const inspection=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 일용직으로 입사하여 2017.01.02. 상용직으로 전환되어 품질 검사 업무를 수행한 자이다.</p></div>`);
    expect(leader.occupation).toBe('작업반 총괄');
    expect(pipe.occupation).toBe('배관');
    expect(inspection.occupation).toBe('품질 검사');
  });

  it('preserves a claimant-stated career role as low-confidence evidence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 진술상 1981년부터 배관공으로 일을 시작하였고 2000년 이후 고용보험 일용근로내역이 확인된다.</p></div>`);
    expect(parsed.occupation).toBe('배관공');
    expect(parsed.workProfile.occupationConfidence).toBe('low');
    expect(parsed.workProfile.occupationEvidence[0]?.quote).toContain('진술상');
  });

  it('extracts a task and tenure when the duration follows the locative particle',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>위원회 판단 및 결론</h1><p>검사상 상병이 인지됩니다. 조사상 신청인은 가공업무에 약 10년간 종사하였으며 장기간의 업무적 과로가 인지됩니다.</p></div>`);
    expect(parsed.occupation).toBe('가공');
    expect(parsed.tenureText).toBe('10년');
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('가공업무에 약 10년간 종사');
  });

  it('recovers a day worker role from a compact date-range sentence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>인정 사실</h1><p>2021. 5. 6.부터 같은 달 29일까지 일용 철근공으로 17일간 근무한 사실이 있다.</p><h1>위원회 판단 및 결론</h1><p>관련성이 높다.</p></div>`);
    expect(parsed.occupation).toBe('철근공');
  });

  it('cuts a role before an inline work schedule',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>20년 동안 용접공, 07:30~18:00 연장근무를 수행하였다.</p><h1>위원회 판단 및 결론</h1><p>관련성이 낮다.</p></div>`);
    expect(parsed.occupation).toBe('용접공');
  });

  it('keeps the first explicit occupation when later compact fields contain another duty label',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>직종: 자동차 정비원라) 근무형태: 정규직 고정 주간근무바) 담당업무: 하체 수리, 부품교환</p><h1>위원회 판단 및 결론</h1><p>관련성이 낮다.</p></div>`);
    expect(parsed.occupation).toBe('자동차 정비원');
  });

  it('keeps commas inside a parenthesized duty and stops at a hyphenated next field',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>인정 사실</h1><p>담당업무: 보험서비스(사고출동, 고장출동, 견인, 잠금해제 등)- 근로시간: 24시간 대기</p><h1>위원회 판단 및 결론</h1><p>관련성이 높다.</p></div>`);
    expect(parsed.occupation).toBe('보험서비스(사고출동, 고장출동, 견인, 잠금해제 등)');
  });

  it('strips official classification and redaction prefixes from labeled occupations',()=>{
    const coded=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직종 : (881)상·하수도 처리장치 조작원</p></div>`);
    const redacted=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직종 및 직책 : (○○○)행정 및 경영지원 관리자, ○○ 지점장(상무)</p></div>`);
    const model=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직종: 3D 프린팅 축소모형(피규어, 미니어쳐) 제작</p></div>`);
    const omitted=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무: (명단 다수 생략) 등 경기 동북부 지역 신규 매장 가입 홍보</p></div>`);
    expect(coded.occupation).toBe('상·하수도 처리장치 조작원');
    expect(redacted.occupation).toBe('행정·경영지원 관리자·지점장');
    expect(model.occupation).toBe('3D 프린팅 축소모형 제작');
    expect(omitted.occupation).toBe('경기 동북부 지역 신규 매장 가입 홍보');
  });

  it('separates employment status and masking from the actual labeled occupation',()=>{
    const cases=[
      ['직종 : 정규직·광부','광부'],
      ['직종 : 채탄후산부·상용·정규직','채탄후산부'],
      ['직종 : 상용·정규직·금융 및 보험관련 사무종사자','금융 및 보험관련 사무종사자'],
      ['직종 : (굴진)후산부','굴진 후산부'],
      ['직종 : 임상병리사(사업장 출장검진)','임상병리사(사업장 출장검진)'],
      ['직책: 철강영업팀','철강 영업'],
      ['직무 : 퀵서비스 기사','퀵서비스 기사']
    ] as const;
    for(const [label,expected] of cases)expect(parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${label}</p></div>`).occupation,label).toBe(expected);
    for(const label of ['직종: 일용직','직종: 7급(보) (상용/정규직)','직책: ○○○'])expect(parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${label}</p></div>`).occupation,label).toBeNull();
  });

  it('reads a hyphen-delimited date row beneath a work-career heading',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 근무경력<br/>- 2017.2.7.-2017.7.5.</p></div>`);
    expect(parsed.tenureText).toBe('4개월');
    expect(parsed.workProfile.employmentHistory).toEqual(expect.arrayContaining([expect.objectContaining({startDate:'2017-02-07',endDate:'2017-07-05'})]));
  });

  it('keeps a masked claimant career duration searchable and extracts the stated role',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인 ○○○(이하 ‘신청인’이라 한다)는 1994년도부터 퀵서비스 기사로 종사하여 2016.11월까지 23년간 일을 하였다.</p><h1>진료기록 및 의학적 소견</h1><p>10년 이상 퀵배송 업무를 수행하였음.</p></div>`);
    expect(parsed.occupation).toBe('퀵서비스 기사');
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:276,searchEligible:true})]));
  });

  it('reads a deceased worker occupation through a masked-name alias',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>故 ○○○(이하, '고인'이라고 합니다)는 제조공장에서 일용직 용접공으로 근로하였다.</p></div>`);
    expect(parsed.occupation).toBe('일용직 용접공');
  });

  it('prefers the stated total tenure over an initial placement subperiod',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2017.8.30. ○○○○○에 홍보직으로 채용되어 발병일까지 약 5개월간 근무함.</p><p>입사 후 2개월 가량은 서울내, 이후에는 다른 지역에서 전단지 부착 작업을 수행함.</p></div>`);
    expect(parsed).toMatchObject({occupation:'홍보직',tenureText:'5개월'});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:2,isPrimary:false,searchEligible:true})]));
  });

  it('reads roles stated immediately before or after hiring',()=>{
    const before=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2017.8.30. ○○○○○에 홍보직으로 채용되어 근무하였다.</p></div>`);
    const after=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2016.4.21. (주)○○○○○에 입사하여 원료 배합공으로 근무하였다.</p></div>`);
    expect(before.occupation).toBe('홍보직');expect(after.occupation).toBe('원료 배합공');
  });

  it('calculates a one-day tenure from an explicit work-start label and same-day incident',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>고인은 2020.8.14. 현장에서 미장작업 중 쓰러져 사망하였다.</p><h1>인정 사실</h1><p>사고현장에서 작업시작일 : 2020.8.14.</p><p>주된업무 : 미장</p></div>`);
    expect(parsed.tenureText).toBe('1일');expect(parsed.workProfile.employmentHistory[0]).toMatchObject({startDate:'2020-08-14',endDate:'2020-08-14'});
  });

  it('normalizes long labeled support and disposal duties',()=>{
    const support=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당 업무 : 장애인 근로자 지원</p></div>`);
    const disposal=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당 업무: 폐섬유 집하장의 폐기물을 집게크레인을 이용하여 소각로에 투입하는 업무 및 작업장 청소</p></div>`);
    expect(support.occupation).toBe('장애인 근로지원');
    expect(disposal.occupation).toBe('집게크레인 폐기물 소각로 투입·작업장 청소');
  });

  it('normalizes recurring long-form official duty labels without keeping prose',()=>{
    const cases=[
      ['담당 업무: 2019.5.1.~2020.2.28.까지 검침과 사무 업무를 병행하였으며, 2020.3.1.부터 사무 업무만 전담. 사업소 운영 및 관리 업무','전기 검침·사무·사업소 운영관리'],
      ['담당업무 : ○○○, □□□의 통신 선로 유지보수, 광케이블 접속업무 및 통신선로 이전','통신선로 유지보수·광케이블 접속·이전'],
      ['담당 업무: 체납자 실태조사, 코로나19 대응지원 등','체납자 실태조사·코로나19 대응지원'],
      ['담당업무 : 제품 렌탈 및 판매하는 업무와 해당 상품에 대한 점검 및 필터 교체 등의 관리 업무','제품 렌탈·판매·점검·필터 교체'],
      ['담당업무 : 홍보물제작업체 사업주로 각종 행사 홍보물 제작 및 광고, 기획 등 전반적인 시설물 설치, 유지보수 등, 발주처 관리 및 영업','홍보물 제작·광고·기획·시설물 설치·유지보수·영업'],
      ['담당업무 : 농산물 하역 * 동일부서 소속 근로자 : 218명','농산물 하역']
    ] as const;
    for(const [label,expected] of cases)expect(parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${label}</p></div>`).occupation).toBe(expected);
  });

  it('does not slice a calendar year into a tenure duration',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2007년 1월부터 환경미화 업무를 분담하였다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
  });

  it('does not use statutory or lookback periods as claimant tenure',()=>{
    const statutory=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>산재보험법 시행령은 근로관계가 3개월 이상 계속되는 경우를 예외로 규정하고 있다.</p></div>`);
    const lookback=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>사고일 이전 3개월간 총 근무일은 63일이었다.</p></div>`);
    expect(statutory.tenureText).toBeNull();
    expect(lookback.tenureText).toBeNull();
  });

  it('adds separately reported occupation totals in the same career statement',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>인정 사실</h1><p>직업력 조사 결과 사회복지사로 총 3년 3개월간, 보육교사로 총 8년 7개월간 근무한 사실이 확인된다.</p><h1>위원회 판단 및 결론</h1><p>관련성이 높다.</p></div>`);
    expect(parsed.tenureText).toBe('11년 10개월');
    expect(parsed.workProfile.tenureKind).toBe('total_employment');
  });

  it('reads the official shorthand month unit in a reported total',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>인정 사실</h1><p>경력확인서상 채탄 업무로 근무한 기간은 총 23년 10월간이다.</p><h1>위원회 판단 및 결론</h1><p>관련성이 높다.</p></div>`);
    expect(parsed.tenureText).toBe('23년 10개월');
  });

  it('does not treat an abbreviated calendar year and month as tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>현 공정 배치는 15년 7월부터 사고일까지 약 1년 9개월간 동일 업무를 수행하였다.</p><h1>위원회 판단 및 결론</h1><p>관련성이 낮다.</p></div>`);
    expect(parsed.tenureText).toBe('1년 9개월');
  });

  it('prefers whole current employment over an early sub-role duration',()=>{
    const parsed=parseArchiveDecisionHtml(`<table><tr><th>판정일</th><td>2017. 12. 31.</td></tr></table><div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>2008. 1. 1. 입사하여 처음 2년 정도는 보조수로 일하다가 이후 사수 업무를 수행하였다.</p><h1>위원회 판단 및 결론</h1><p>관련성이 낮다.</p></div>`);
    expect(parsed.tenureText).toBe('9년 11개월');
    expect(parsed.workProfile.tenureKind).toBe('current_employment');
  });

  it('keeps credible alternative tenure facts for source comparison',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>총 직력은 15년이다.</p><p>현 사업장 근무기간: 10년</p><h1>위원회 판단 및 결론</h1><p>관련성이 낮다.</p></div>`);
    expect(parsed.workProfile.tenureCandidates?.map(candidate=>candidate.months)).toEqual(expect.arrayContaining([180,120]));
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.isPrimary)).toHaveLength(1);
  });

  it('prefers an official stated work period over a decision-date estimate',()=>{
    const parsed=parseArchiveDecisionHtml(`<table><tr><th>결정일</th><td>2019. 1. 31.</td></tr></table><div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>청구인은 1985. 7. 24. 회사에 입사하여 약 32년 5개월간 제관작업을 수행하다 2017. 12. 31. 퇴직하였다.</p></div>`);
    expect(parsed.tenureText).toBe('32년 5개월');
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('32년 5개월간');
  });

  it('reads a 통산 career total instead of selecting the first sub-role',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>위원회 판단 및 결론</h1><p>스프레이 도장업무 6년, 파워 그라인딩 3년 10개월 등 통산 9년 10개월간 근무하였다.</p></div>`);
    expect(parsed.tenureText).toBe('9년 10개월');
    expect(parsed.workProfile.tenureKind).toBe('total_employment');
  });

  it('does not read birth year or a rotation interval as employment tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>인정 사실</h1><p>59년생 남자로 1984년부터 근무하였다. 전체 23공정에서 4개월마다 순환근무하였다.</p><h1>위원회 판단 및 결론</h1><p>신청인은 약 35년간 취부와 용접 업무를 수행하였다.</p></div>`);
    expect(parsed.tenureText).toBe('35년');
    expect(parsed.workProfile.tenureCandidates?.map(candidate=>candidate.months)).not.toEqual(expect.arrayContaining([708,4]));
  });

  it('does not pair an application date with a later quoted entry sentence',()=>{
    const parsed=parseArchiveDecisionHtml(`<table><tr><th>결정일</th><td>2017. 10. 31.</td></tr></table><div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>2017. 9. 30. 최초요양 신청하였으나, 판정문은 신청인이 교회에 2013. 1. 1. 입사한 관리 근로자로 약 4년 8개월 근무하였다고 확인하였다.</p></div>`);
    expect(parsed.tenureText).toBe('4년 8개월');
    expect(parsed.workProfile.tenureCandidates?.map(candidate=>candidate.months)).not.toContain(9);
  });

  it('marks only credible alternatives as numeric-search values',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>인정 사실</h1><p>현 사업장 근무기간: 10년</p><p>신청인은 15년 동안 용접 업무를 수행하였다.</p><h1>위원회 판단 및 결론</h1><p>관련성이 높다.</p></div>`);
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.searchEligible).map(candidate=>candidate.months)).toEqual(expect.arrayContaining([120,180]));
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.isPrimary)).toHaveLength(1);
  });

  it('does not prefer an equipment-use phase over the whole employment period',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>입사 후 퇴직일까지 약 35년간 각종 화물 하역 업무를 수행하였다.</p><h1>위원회 판단 및 결론</h1><p>과거에는 수작업으로 하역하였고 현재에는 장비를 사용(약 20년 정도)하여 작업을 수행하였다.</p></div>`);
    expect(parsed.tenureText).toBe('35년');
    expect(parsed.workProfile.tenureCandidates?.map(candidate=>candidate.months)).toContain(240);
  });

  it('does not expose elapsed time after retirement as a work-period candidate',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>약 22년간 채탄 업무를 수행하였다. 진단시점은 퇴사일로부터 9년 이상 경과되었고 이후 건설현장 업무를 수행하였다.</p></div>`);
    expect(parsed.tenureText).toBe('22년');
    expect(parsed.workProfile.tenureCandidates?.map(candidate=>candidate.months)).not.toContain(108);
  });

  it('rejects elapsed years phrased as a long time since work ended or retirement',()=>{
    const ended=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고가 채탄 업무에 종사한 객관적 근무력이 약 5년으로 파악되고, 광업소 근무 종료 후 30년이 넘은 시점에 상병을 진단받았다.</p></div>`);
    const retired=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 소음 사업장에서 약 1년 9개월 근무하였다. 퇴직 후 27년의 장시간이 경과한 점을 함께 고려하였다.</p></div>`);
    const sinceRetirement=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고가 퇴직한 지 15년이 지났고 그동안 치료를 받았다.</p></div>`);
    expect(ended.tenureText).toBe('5년');
    expect(ended.workProfile.tenureCandidates?.map(candidate=>candidate.months)).not.toContain(360);
    expect(retired.tenureText).toBe('1년 9개월');
    expect(retired.workProfile.tenureCandidates?.map(candidate=>candidate.months)).not.toContain(324);
    expect(sinceRetirement.workProfile.tenureCandidates?.map(candidate=>candidate.months)).not.toContain(180);
  });

  it('retains an actual job performed after retirement',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 퇴직 후 12년 동안 건설현장에서 배관공으로 근무하였다.</p></div>`);
    expect(parsed.tenureText).toBe('12년');
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:144,searchEligible:true})]));
  });

  it('distinguishes how long someone has worked from how long ago the work ended',()=>{
    const continuing=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 이 사건 회사에서 근무한 지 약 6년 정도 되었고 업무에 숙련되어 있었다.</p></div>`);
    const ended=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고가 작업을 종료한 지 약 6년이 지나 상병을 진단받았다.</p></div>`);
    expect(continuing.tenureText).toBe('6년');
    expect(continuing.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:72,searchEligible:true})]));
    expect(ended.tenureText).toBeNull();
    expect(ended.workProfile.tenureCandidates?.map(candidate=>candidate.months)).not.toContain(72);
  });

  it('combines mixed year-month and day-based career totals',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><h4>인정하지 아니한다.</h4><h1>인정 사실</h1><h4>신청인 총 근무력 합계: 모두 철골용접 직력 / 상용 약 1년 11개월 / 일용 2,643일</h4><h4>담당업무: 철골용접</h4><h1>위원회 판단 및 결론</h1><h4>업무관련성이 낮다.</h4></div>`);
    expect(parsed.occupation).toBe('철골용접');
    expect(parsed.tenureText).toBe('9년 1개월');
    expect(parsed.workProfile.tenureKind).toBe('total_employment');
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('2,643일');
  });

  it('reads a career row where occupation and tenure share one 직업력 field',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>직업력 : 공업기계 설치 및 정비원, 5년 9개월(2014년 8월 ~ 2020년 4월)</p><h1>위원회 판단 및 결론</h1><p>관련성이 낮다.</p></div>`);
    expect(parsed.occupation).toBe('공업기계 설치 및 정비원');
    expect(parsed.tenureText).toBe('5년 9개월');
    expect(parsed.workProfile.tenureKind).toBe('total_employment');
  });

  it('combines short work phases and reads a narrative trainee role',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고 소속 견습기사로서 본기사의 지시를 받으며 약 2주 동안 노선을 숙지하고, 이후 약 3주 동안 승객을 태우고 운행 연습을 하였다.</p><h1>이유</h1><p>시용 근로관계가 성립하였다.</p></div>`);
    expect(parsed.occupation).toBe('견습기사');
    expect(parsed.tenureText).toBe('5주');
    expect(parsed.workProfile.tenureMonths).toBe(1);
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('약 2주');
  });

  it('does not treat a few scheduled work-log dates as employment tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>직업력 : 공업기계 설치 및 정비원, 5년 9개월</p><p>회사는 2019년 3월 마지막 주 3일 간 45건의 작업을 지시하였고 날짜별 작업일지를 제출하였다.</p></div>`);
    expect(parsed.tenureText).toBe('5년 9개월');
    expect(parsed.workProfile.tenureCandidates?.map(candidate=>candidate.text)).not.toContain('3일');
  });

  it('does not treat overwork lookback windows as employment tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>직업력: 버스 운전기사, 5년</p><p>발병 전 1주간 업무시간은 44시간이고, 발병 전 4주 동안 1주 평균 근무시간은 51시간이며, 발병 전 12주간 평균 업무시간은 52시간이다.</p></div>`);
    expect(parsed.tenureText).toBe('5년');
    expect(parsed.workProfile.tenureCandidates?.map(candidate=>candidate.text)).not.toEqual(expect.arrayContaining(['1주','4주','12주']));
  });

  it('does not combine several unlabeled workload windows into tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고의 1주간 50시간 23분, 4주간 45시간 7분, 12주간 45시간 30분 정도라면 일반적인 근로 시간에서 크게 벗어나지 않는다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates).toEqual([]);
  });

  it('reads a subject-specific reverse phrasing for the work period',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 이 사건 사업장에서 근무한 기간이 1년 7개월로 짧더라도 이전 직력까지 고려해야 한다.</p></div>`);
    expect(parsed.tenureText).toBe('1년 7개월');
    expect(parsed.workProfile.tenureKind).toBe('current_employment');
  });

  it('reads parenthesized, postpositioned and 직력상 duration labels',()=>{
    const current=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>근속기간이 2개월 정도로 짧다.</p><p>재직기간(7개월)</p></div>`);
    const career=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 객관적으로 확인된 직력 상 약 9년 동안 자동차 부품 검사 업무를 수행하였다.</p></div>`);
    expect(current.workProfile.tenureCandidates?.map(candidate=>candidate.months)).toEqual(expect.arrayContaining([2,7]));
    expect(career.tenureText).toBe('9년');expect(career.workProfile.tenureKind).toBe('total_employment');
  });

  it('calculates an explicitly labeled employment date range',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>근무기간: 2016. 8. 1. ~ 2018. 12. 31. (퇴직일)</p></div>`);
    expect(parsed.tenureText).toBe('2년 4개월');
    expect(parsed.workProfile.employmentHistory[0]?.description).toBe('명시된 근무기간 날짜 범위');
  });

  it('excludes statutory days, overtime days and rotating schedule days',()=>{
    const statutory=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>근로기준법 제23조 제2항은 휴업한 기간과 그 후 30일 동안은 해고하지 못한다고 규정하고 있다.</p></div>`);
    const overtime=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>3월 초경 4일 동안 1시간 내지 2시간의 연장근무를 하였다.</p></div>`);
    const rotation=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>근무형태는 5일간 오전근무, 1일 휴무, 5일간 오후근무 순서이다.</p></div>`);
    expect(statutory.tenureText).toBeNull();expect(overtime.tenureText).toBeNull();expect(rotation.tenureText).toBeNull();
  });

  it('does not mistake punishment, holidays or weekly schedules for employment tenure',()=>{
    const punishment=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 도로교통법위반으로 운전면허 취소, 징역 1년, 집행유예 2년의 처벌을 받은 점과 업무 수행 경위를 함께 고려하여야 한다.</p></div>`);
    const holiday=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 2015. 2. 18.부터 2015. 2. 22.까지 5일간 설 연휴로 근무하지 않았고, 이후 나흘간 근무한 후 상병이 발생하였다.</p></div>`);
    const weeklySchedule=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>신청인 주장</h1><p>영양사인 원고는 통상 07:30부터 18:30까지 주 5일 동안 매일 10시간가량 근무해야 했고 식당 운영 업무를 수행하였다.</p></div>`);
    expect(punishment.tenureText).toBeNull();expect(holiday.tenureText).toBeNull();expect(weeklySchedule.tenureText).toBeNull();
  });

  it('does not use workload comparison windows as employment date ranges or durations',()=>{
    const monthWindow=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고의 업무시간이 평상시(재해발생 3개월간의 작업시간과 비교함)와 비교해 변화가 없고 발병 전 4일 휴무 이후 1일 근무 후 발병하였다.</p></div>`);
    const datedWindow=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고가 이 사건 재해 발생 전 12주간(2017. 6. 17.부터 2017. 9. 8.까지) 근무한 날은 아래 표와 같고, 나머지는 휴무하였으며 주당 평균 업무시간은 15시간 54분이다.</p></div>`);
    expect(monthWindow.tenureText).toBeNull();expect(datedWindow.tenureText).toBeNull();expect(datedWindow.workProfile.employmentHistory).toHaveLength(0);
  });

  it('does not use consecutive-work, leave or roster cycles as overall tenure',()=>{
    const noHoliday=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 조사대상 기간 중 2021. 6. 13.부터 2021. 7. 30.까지 48일 동안 휴일 없이 근무하였다.</p></div>`);
    const summerLeave=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>망인은 하루를 근무하고 2015. 8. 2.부터 같은 달 4.까지 3일간의 여름휴가를 보낸 다음 다시 근무하였다.</p></div>`);
    const roster=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>오랜 기간 동안 2주간은 격일로 24시간을 근무하고 그 뒤 1주간은 야간 교대근무를 하였다.</p></div>`);
    const hours=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 9일 동안은 매일 출근하여 합계 89시간을 근무하였다.</p></div>`);
    expect(noHoliday.tenureText).toBeNull();expect(summerLeave.tenureText).toBeNull();expect(roster.tenureText).toBeNull();expect(hours.tenureText).toBeNull();
  });

  it('does not expose monthly days off or post-accident absence as tenure',()=>{
    const monthlyDaysOff=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 매월 휴무일은 3일간이고 꽃 배달이 늦으면 밤 11시까지 근무하였다.</p></div>`);
    const absence=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 사고 이후 6일 동안 출근하지 못하였고 그 뒤 다시 근무하였다.</p></div>`);
    expect(monthlyDaysOff.tenureText).toBeNull();
    expect(absence.tenureText).toBeNull();
  });

  it('rejects third-party experience, denied claims and unrelated elapsed intervals',()=>{
    const coworkers=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>정비팀에는 근무경력 10년 이상의 차장이 3명 있었고 경력 1년 이하의 미숙련공도 채용하여 업무를 분담하였다.</p></div>`);
    const denied=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고가 약 40년간 조선 관련 업체에서 근무하였다는 원고 주장 사실을 인정하기에 부족한 증거를 배척한다.</p></div>`);
    const projectGap=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>두 공사가 행해진 시기는 4개월 정도의 차이가 있는바 별개 공사에 종사하는 근로자의 위험도 서로 다르다.</p></div>`);
    expect(coworkers.tenureText).toBeNull();expect(denied.tenureText).toBeNull();expect(projectGap.tenureText).toBeNull();
  });

  it('rejects excluded gaps and workload periods even when they use employment wording',()=>{
    const excludedGap=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2005년 입국한 이래 약 1년을 제외하고 대부분 공사 현장에서 일용근로자로 근무하였다.</p></div>`);
    const labeledWindow=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>직업력: 화물차 운전기사, 8년</p><p>재해일 이전 12주 이내 근무기간(2012. 10. 15. ~ 2013. 1. 6.)의 주당 평균 업무시간을 산정하였다.</p></div>`);
    const onsetWindow=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>직업력: 생산직 근로자, 7년</p><p>상병 발병일 3개월 이내의 주당 평균 업무시간은 49시간으로 확인되었다.</p></div>`);
    expect(excludedGap.tenureText).toBeNull();expect(labeledWindow.tenureText).toBe('8년');expect(onsetWindow.tenureText).toBe('7년');
    expect(labeledWindow.workProfile.employmentHistory).toHaveLength(0);
  });

  it('rejects no-rest, denied and medical-verification date windows',()=>{
    const noRest=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 2014. 1. 1.부터 2014. 2. 9.까지 단 하루도 쉬지 않고 근무하였다.</p></div>`);
    const denied=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2018. 2. 21.부터 2018. 5. 6.까지 매일 18:00까지 근무하였다고 단정하기 어렵다.</p></div>`);
    const medical=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>망인은 2021. 4. 1.부터 2021. 6. 30.까지 기간 중 4일 이상의 요양을 한 사실이 없고, 고인이 근무한 일괄사업장을 확인하였다.</p></div>`);
    expect(noRest.tenureText).toBeNull();expect(denied.tenureText).toBeNull();expect(medical.tenureText).toBeNull();
    expect(noRest.workProfile.employmentHistory).toHaveLength(0);expect(denied.workProfile.employmentHistory).toHaveLength(0);expect(medical.workProfile.employmentHistory).toHaveLength(0);
  });

  it('rejects weekly and monthly work counts, aggregate headcounts and observation subwindows',()=>{
    const weekly=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 통상 1주일에 5 내지 6일동안 현장에서 근무하였다.</p></div>`);
    const monthly=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고가 한달 20일간 근무하였다고 주장하나 객관적인 출근부는 없다.</p></div>`);
    const calendarMonth=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>○○○은 2022. 11.에 28일 동안 업무를 수행하여 운송료를 지급받았고, 2022. 12.에 24일 동안 업무를 수행하여 운송료를 지급받았다.</p></div>`);
    const headcount=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>사업장은 11일간 연인원 13명(근무일수: 원고 6일)을 투입하여 작업하였다.</p></div>`);
    const alone=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>조사 기간 중 원고는 8일 동안 혼자 근무하고 나머지 날에는 동료와 함께 일하였다.</p></div>`);
    expect(weekly.tenureText).toBeNull();expect(monthly.tenureText).toBeNull();expect(calendarMonth.tenureText).toBeNull();expect(headcount.tenureText).toBeNull();expect(alone.tenureText).toBeNull();
  });

  it('does not store a named coworker date range as the claimant employment history',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>2017. 5. 1.부터 2019. 1. 31.까지 이 사건 사업장의 중국 사무소에서 근무하다가 퇴직한 ○○○은 사실확인서를 제출하였다.</p></div>`);
    expect(parsed.workProfile.employmentHistory).toHaveLength(0);
  });

  it('prefers a claimant total work period over component work phases in the same reasoning section',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>판정기관은 비록 4년간 선탄작업하였고, 8년 7개월간 상차작업을 수행하여 노출수준이 낮다고 보았다.</p><p>원고는 약 10년 8개월 동안 선탄장과 저탄장에서 근무하면서 석탄분진에 노출되었다.</p></div>`);
    expect(parsed.tenureText).toBe('10년 8개월');
    expect(parsed.workProfile.tenureCandidates?.map(candidate=>candidate.months)).toEqual(expect.arrayContaining([48,128]));
  });

  it('rejects medical rest and project duration while retaining actual career evidence',()=>{
    const medicalRest=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 수술 후 1개월간의 휴식이 필요한 상태였으나 곧 업무에 복귀하여 근무하였다.</p></div>`);
    const project=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>직업력: 정화 작업자, 8년</p><p>정화작업이 완료되어야 하므로 2~3개월 정도 오랜 시간 작업이 진행되며 여러 업체가 현장에서 근무하였다.</p></div>`);
    expect(medicalRest.tenureText).toBeNull();expect(project.tenureText).toBe('8년');
  });

  it('rejects generic short workplace intervals while retaining the claimant total career',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 약 12년 동안 여러 건설현장에서 배관공으로 근무하였다.</p><p>원고가 근무한 대부분의 사업장 근무기간이 1년을 넘지 않고 단기간인 경우가 많았다.</p></div>`);
    expect(parsed.tenureText).toBe('12년');
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.searchEligible).map(candidate=>candidate.months)).not.toContain(12);
  });

  it('rejects legal and research thresholds while retaining a claimant work period',()=>{
    const legal=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>산업재해보상보험법 시행령 별표의 판정기준은 분진에 20년 이상 노출되거나 지하 공간에서 작업을 수행한 경우를 규정하고 있다.</p><p>원고의 실제 분진업무 근무기간은 10년 8개월이다.</p></div>`);
    const study=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>의학적 소견</h1><p>코호트 연구에서는 15년 이상 교대근무에 종사한 경우 위험도가 높아지는 것으로 알려져 있다.</p></div>`);
    const lookback=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 발병 전후 3개월간 초과 근무는 없었지만 20년 이상 교대근무를 수행하였다.</p></div>`);
    const weekendLookback=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 상병이 발병한 2014. 7. 16. 이전 3개월 동안 토요일에 11회 근무하였다.</p></div>`);
    const deniedThreshold=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고가 트레일러를 운전한 기간은 약 2년 정도에 불과하므로, 소음 작업장에서 3년 이상 종사한 경력이 있다고 보기도 어렵다.</p></div>`);
    expect(legal.tenureText).toBe('10년 8개월');expect(legal.workProfile.tenureCandidates?.filter(candidate=>candidate.searchEligible).map(candidate=>candidate.months)).not.toContain(240);
    expect(study.tenureText).toBeNull();expect(lookback.tenureText).toBe('20년 이상');expect(weekendLookback.tenureText).toBeNull();expect(deniedThreshold.tenureText).toBe('2년');
  });

  it('does not turn an expressly unconfirmed minimum career into representative tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1987. 8. 1.부터 1989. 5. 8.까지 탄광에서 근무한 약 1년 9개월의 기간은 소음에 노출되었다는 점에 관하여 당사자 사이에 다툼이 없다.</p><p>피고는 원고가 연속으로 85dB 이상의 소음사업장에서 3년 이상 근무한 사실이 확인되지 않고 업무와의 인과관계를 인정하기 어렵다는 이유로 장해급여를 지급하지 않았다.</p></div>`);
    expect(parsed.tenureText).toBe('1년 9개월');
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.searchEligible).map(candidate=>candidate.months)).not.toContain(36);
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:21,searchEligible:true})]));
  });

  it('keeps confirmed tenure when only medical causation or any longer career is denied',()=>{
    const causationDenied=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고가 7년 동안 업무를 수행한 것이 무릎 관절염의 발생을 촉진하였다고 보기 어렵다.</p></div>`);
    const longerCareerDenied=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>객관적 자료상 철근공으로 약 7년 10개월 근무한 사실만 확인될 뿐 그 이상으로 근무한 이력은 확인되지 않는다.</p></div>`);
    const labeledDenied=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고의 확인 가능한 근무기간은 3년 이상인지 확인되지 않았다.</p></div>`);
    expect(causationDenied.tenureText).toBe('7년');
    expect(longerCareerDenied.tenureText).toBe('7년 10개월');
    expect(longerCareerDenied.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:94,searchEligible:true})]));
    expect(labeledDenied.tenureText).toBeNull();
    expect(labeledDenied.workProfile.tenureCandidates?.filter(candidate=>candidate.searchEligible).map(candidate=>candidate.months)).not.toContain(36);
  });

  it('keeps an actual continuing employment period even when it is stated relative to onset',()=>{
    const workplace=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고가 이 사건 상병 발병 전 1년 이상 이미 같은 직장에서 계속 근무해 왔다.</p></div>`);
    const overwork=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>취소한다.</p><h1>이유</h1><p>원고는 이 사건 상병 발병 전 약 1년여가 넘도록 장기간 계속하여 주 60시간을 초과하여 근무하였다.</p></div>`);
    expect(workplace.tenureText).toBe('1년 이상');expect(overwork.tenureText).toBe('1년');
  });

  it('does not treat a ministry notice threshold as the claimant employment period',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>고용노동부고시 제2022-40호 별표1에서는 제조업 용접공과 같은 직종에 종사하는 자가 10년 이상 근무한 경우 업무관련성이 강하다고 평가한다.</p><p>그런데 원고가 이 사건 회사에 입사한 후 사고 발생 시까지의 근무기간은 약 3개월에 불과하다.</p></div>`);
    const exposure=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>산업재해보상보험법 시행령 관련 별표와 업무처리 지침에 의하면 분진 등에 20년 이상 노출되어 질환이 발생한 경우 장기간 노출로 인정한다.</p><p>원고의 실제 분진 직력은 9년 8개월이다.</p></div>`);
    expect(parsed.tenureText).toBe('3개월');
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.searchEligible).map(candidate=>candidate.months)).not.toContain(120);
    expect(exposure.tenureText).toBe('9년 8개월');
    expect(exposure.workProfile.tenureCandidates?.filter(candidate=>candidate.searchEligible).map(candidate=>candidate.months)).not.toContain(240);
  });

  it('does not take only the upper end of a ranged short period',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 14~15일 가량 노선을 숙지한 후 운행 연습을 하였다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
  });

  it('normalizes a workplace-prefixed role and ignores a negated role',()=>{
    const actual=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 2010. 3. 1.부터 주식회사 ○○ 공장에서 자동차정비원으로 근무하였다.</p></div>`);
    const negated=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>망인이 장인의 운전기사로서 근로를 제공하였다고 보기는 어렵다.</p></div>`);
    expect(actual.occupation).toBe('자동차정비원');
    expect(negated.occupation).toBeNull();
  });

  it('keeps only the role or directly stated duty from long narrative occupations',()=>{
    const taxi=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 회사에 입사하여 택시기사로 근무하였다.</p></div>`);
    const loader=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>사업주는 확인서를 통해 원고가 로더 운전원으로 근무하였다고 진술하였다.</p></div>`);
    const welding=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 회사에 입사하여 용접 및 사상업무를 담당한 근로자로서 일하였다.</p></div>`);
    const guard=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 격일로 24시간 교대근무를 하는 경비직 근로자로서 근무하였다.</p></div>`);
    expect(taxi.occupation).toBe('택시기사');expect(loader.occupation).toBe('로더 운전원');expect(welding.occupation).toBe('용접 및 사상업무');expect(guard.occupation).toBe('경비직 근로자');
  });

  it('prefers a long-performed specific task over a generic employment class',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1985. 2. 15. 공장에 생산직으로 입사하여 26년 1개월 동안 자동차부품 조립업무를 수행하여 왔다.</p></div>`);
    expect(parsed.occupation).toBe('자동차부품 조립');
  });

  it('removes negated work, conversion and stress clauses from the terminal role',()=>{
    const manager=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 직접 식모 작업에 종사하지는 않고 중간관리자로서 생산 관리를 하였다.</p></div>`);
    const signaler=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2013년도부터 직종 변환하여 수행한 신호수 업무를 계속하였다.</p></div>`);
    const production=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 위험한 기계를 다루는 데서 오는 정신적 긴장과 생산관리자로서 업무 부담을 받았다.</p></div>`);
    expect(manager.occupation).toBe('중간관리자');expect(signaler.occupation).toBe('신호수');expect(production.occupation).toBe('생산관리자');
  });

  it('does not replace the claimant occupation with a witness role',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 입사한 이래 목욕차량 운전기사로 근무하였다.</p><p>소외6의 진술서에 따르면 그는 이 사건 사업장에서 팀장으로 근무하였던 직원이다.</p></div>`);
    expect(parsed.occupation).toBe('목욕차량 운전기사');
  });

  it('ignores a generic worker label inside a denied employment relationship',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>확인서에는 원고 사이에 일용직 근로자로서 채용 또는 고용계약 절차가 이루어진 사실이 없다고 기재되어 있다.</p></div>`);
    expect(parsed.occupation).toBeNull();
  });

  it('ignores a claimed day-worker role when the judgment immediately rejects it',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 전기보수 및 설비 작업에 대하여만 일용직 근로자로서 근로를 제공하였다고 주장하나, 그렇게 볼 별다른 이유는 없어 보이고 상식적으로도 납득하기 어렵다.</p></div>`);
    expect(parsed.occupation).toBeNull();
  });

  it('keeps a generic day-worker label only when the workplace makes it occupationally specific',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 약 3년 10개월 동안 건설현장에서 일용직 근로자로 근무하며 건설자재 운반 및 정리 작업을 하였다.</p></div>`);
    expect(parsed.occupation).toBe('건설현장 일용직 근로자');
  });

  it('stops an explicit duty field before the following narrative sentence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>담당업무: 창고관리, 상하차 등. 원고는 창고관리 책임자로서 제품 입출고 업무를 수행하였다.</p></div>`);
    expect(parsed.occupation).toBe('창고관리, 상하차 등');
  });

  it('reads subject-specific narrative and labeled occupations',()=>{
    const hired=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 소외2을 운전기사로 고용하고 그에게 차량을 운행하도록 하였다.</p></div>`);
    const labeled=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>피재자는 채용일을 2014. 8. 1.로, 직종을 ‘주물연마공’으로 기재하였다.</p></div>`);
    const compact=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>직종 및 업무 : 내선 전기공</p></div>`);
    expect(hired.occupation).toBe('운전기사');
    expect(labeled.occupation).toBe('주물연마공');
    expect(compact.occupation).toBe('내선 전기공');
  });

  it('keeps the actual position from a combined workplace and position field',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>근무 장소 및 직책: 중국 산둥성(해외파견근로자), 공장장</p></div>`);
    expect(parsed.occupation).toBe('공장장(해외파견)');
  });

  it('reads a dated court sentence that states both the current role and employment period',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>취소한다.</p><h1>이유</h1><p>원고는 ○○○○○○ 소속 근로자로, 2009. 6. 26.부터 2022. 10. 22.까지 장애인등을 대상으로 한 콜택시 운전기사로 근무하였던 사람이다.</p></div>`);
    expect(parsed.occupation).toBe('콜택시 운전기사');
    expect(parsed.tenureText).toBe('13년 3개월');
    expect(parsed.workProfile.tenureKind).toBe('current_employment');
  });

  it('reads a dated narrative role even when date punctuation precedes the occupation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2007. 10.경부터 다수 사업장에서 건설근로자로 근무하였는데, 국세청 근로소득자료로 그 사실이 확인된다.</p><p>원고는 건물 건축 전 거푸집을 설치하는 업무를 담당하였다.</p></div>`);
    expect(parsed.occupation).toBe('건설근로자');
  });

  it('keeps a construction day-worker context and cleans narrative role prefixes',()=>{
    const dayWorker=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2014년 12월경 이후 만 3년에 가까운 기간 동안 건설 현장에서 일용근로자로서 근무한 것으로 확인된다.</p></div>`);
    const nurse=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>이유</h1><p>원고는 건강에 별다른 이상 없이 간호사 업무를 수행해 왔다.</p></div>`);
    const engineer=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 종전에는 토목기사로서 항만 공사를 담당하다가 현재 현장으로 옮겼다.</p></div>`);
    expect(dayWorker.occupation).toBe('건설 현장 일용근로자');
    expect(nurse.occupation).toBe('간호사');
    expect(engineer.occupation).toBe('토목기사');
  });

  it('rejects a legal worker-status definition as an occupation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원천징수 여부와 사회보장제도에 관한 다른 법령에 의하여 근로자로 인정받는지 여부도 고려하여야 한다.</p></div>`);
    const affiliation=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 주식회사의 기간제 근로자로 근무하였다.</p></div>`);
    expect(parsed.occupation).toBeNull();
    expect(affiliation.occupation).toBeNull();
  });

  it('keeps a worker expression only when it contains an occupational signal',()=>{
    const production=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>이유</h1><p>원고는 자동차 조립라인에서 생산직 근로자로 근무하였다.</p></div>`);
    const electrical=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>이유</h1><p>원고는 오랜 기간 감전 위험이 큰 전기공사의 일용근로자로 근무해 왔다.</p></div>`);
    expect(production.occupation).toBe('자동차 조립라인 생산직 근로자');
    expect(electrical.occupation).toBe('전기공사 일용직 근로자');
  });

  it('normalizes a role after legal narrative prefixes',()=>{
    const manager=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 위 사건의 직접 당사자가 아니었으므로 중간관리자로서 갈등 중재를 요청받았다.</p></div>`);
    const dayManager=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고가 해당 현장의 관리자 겸 일용근로자로 근무하던 중 재해가 발생하였다.</p></div>`);
    expect(manager.occupation).toBe('중간관리자');
    expect(dayManager.occupation).toBe('현장 관리자 겸 일용근로자');
  });

  it('reads a same-year shorthand range and an unspaced day-worker role',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2017. 8. 2.부터 같은 해 11. 24.까지 주식회사(이하 ‘이 사건 사업장’이라 한다.) 소속 건설현장 일용근로자로 근무하였던 사람이다.</p></div>`);
    expect(parsed.occupation).toBe('건설현장 일용근로자');
    expect(parsed.tenureText).toBe('3개월');
  });

  it('normalizes composite trades and a role embedded in a work-form field',()=>{
    const trades=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 각종 건설현장에서 활석공, 철근공 등의 일용직근로자로 근무하였다.</p></div>`);
    const workForm=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>근무형태: 건설현장 일용직 근로자(조공)로 고정주간근무</p></div>`);
    expect(trades.occupation).toBe('활석공·철근공');
    expect(workForm.occupation).toBe('건설현장 일용직 근로자(조공)');
  });

  it('prefers the officially stated duration attached to a labeled date range',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>근무기간: 1986. 2. 19. ~ 2018. 12. 2.(약 32년 10월)</p><p>원고는 노무관리업무에 22년간 종사하였다.</p></div>`);
    expect(parsed.tenureText).toBe('32년 10개월');
    expect(parsed.workProfile.tenureKind).toBe('current_employment');
  });

  it('prefers a spaced official work-period label over recomputed component rows',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>일부인정</p><h1>인정 사실</h1><p>가. 근로관계\n1) 소속 사업장\n○ 근무 기간: 2002. 10. 31.∼2020. 12. 31.(18년 10개월)\n○ 담당 업무: 보항후산원, 굴진후산원\n2) 소속 사업장 내 근무경력\n○ 2002. 2. 19.∼2002. 10. 31. 굴진후산원 8개월\n○ 2002. 11. 1.∼2020. 12. 31. 보항후산원 18년 2개월</p><h1>위원회 판단 및 결론</h1><p>약 18년 10개월간 신체부담작업을 수행하였다.</p></div>`);
    expect(parsed.tenureText).toBe('18년 10개월');
    expect(parsed.workProfile).toMatchObject({
      tenureMonths:226,
      tenureKind:'current_employment',
      tenureConfidence:'high',
    });
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.isPrimary)?.basis).toBe('source_stated');
  });

  it('reads multi-line department and duty rows from an official employment table',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>근로관계</p><p>근무기간: 1984. 8. 22. ~ 2018. 11. 6. (상병 진단일 기준)</p><p>담당업무: 근무기간\n근무부서 담당업무\n1984. 8. 22. ~ 1995. 12. 31. 승용차품질관리부, 품질관리1부 OK검사(외관검사)\n1996. 1. 1. ~ 2018. 11. 6. 품질관리1부 등 완성차테스트(기능검사)</p><h1>판단</h1><p>자문의는 근무기간이 30년 정도로 길다는 소견을 제시하였다.</p></div>`);
    expect(parsed.occupation).toBe('자동차 외관·기능 품질검사');
    expect(parsed.tenureText).toBe('34년 2개월');
    expect(parsed.workProfile.occupationEvidence[0]?.quote).toContain('OK검사');
  });

  it('does not expose smoking history or a medical generality as searchable tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 15년 동안 하루 한 갑씩 흡연하였다. 원고의 분진사업장 근무경력은 총 8년 5개월이다.</p><h1>의학적 소견</h1><p>일반적으로 20년 이상의 노출력이 필요하다.</p></div>`);
    const searchable=parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.searchEligible).map(candidate=>candidate.months);
    expect(parsed.tenureText).toBe('8년 5개월');
    expect(searchable).toContain(101);
    expect(searchable).not.toEqual(expect.arrayContaining([180,240]));
  });

  it('uses the injury date as the work-period boundary when the entry-to-injury sentence is explicit',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2017. 2. 13. 주식회사에 입사하여 경비원으로 근무하던 중 2018. 3. 24. 심한 어지럼증이 발생하여 뇌경색 진단을 받았다.</p><p>감정의는 과음(주 2회, 40년), 흡연(하루 15개비, 40년)을 위험요인으로 보았다.</p></div>`);
    expect(parsed.occupation).toBe('경비원');
    expect(parsed.tenureText).toBe('1년 1개월');
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.searchEligible).map(candidate=>candidate.months)).not.toContain(480);
  });

  it('never treats a birth date as the entry date in an entry-to-disease sentence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고의 남편 망 소외1(1933. 11. 6.생, 이하 '망인'이라 한다)은 1989. 3. 1. 회사에 경비원으로 입사하여 근무하던 중 1990. 7. 1. 뇌경색이 발병하였다.</p></div>`);
    expect(parsed.occupation).toBe('경비원');
    expect(parsed.tenureText).toBe('1년 4개월');
    expect(parsed.workProfile.employmentHistory[0]?.startDate).toBe('1989-03-01');
  });

  it('reads an explicit elapsed period from entry to disease onset',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>이유</h1><p>원고는 연구원에 입사한 후 약 11개월 만에 이 사건 상병이 발병하였다.</p><p>발병 직전 1개월간의 초과근무 내역도 함께 조사하였다.</p></div>`);
    expect(parsed.tenureText).toBe('11개월');
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.searchEligible).map(candidate=>candidate.months)).not.toContain(1);
  });

  it('does not discard a nearby true work period merely because the case discusses smoking or drinking',()=>{
    const cleaning=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>간접흡연 노출</p><p>원고는 이 사건 상병 발병일 기준 약 1년 8개월 간 이 사건 사업장에서 청소 업무를 수행하였다.</p></div>`);
    const factory=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고는 입사한 후 상병 발생일까지 약 11개월 동안 환봉의 밴딩 및 단조 작업 보조 업무를 수행하였다.</p><p>음주는 25년 동안 매주 1회였다.</p></div>`);
    expect(cleaning.tenureText).toBe('1년 8개월');
    expect(factory.tenureText).toBe('11개월');
  });

  it('cleans age and counted-day prefixes and rejects a post-discharge hypothetical role',()=>{
    const driver=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 63세 남성으로 레미콘트럭 운전기사로 근무하였다.</p></div>`);
    const painter=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 일용근로일수 합계 1,085일 동안도장공으로 근무하였다.</p></div>`);
    const discharge=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>소외인의 근무기간은 병원에서 퇴원한 후 운전기사로 근무할 수 있는 기간 동안만이다.</p></div>`);
    expect(driver.occupation).toBe('레미콘트럭 운전기사');
    expect(painter.occupation).toBe('도장공');
    expect(discharge.occupation).toBeNull();
  });

  it('reads separate entry and exit labels and a long explicit service duty',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>원고의 업무 내용</p><p>- 입사일 : 2009. 4. 26.</p><p>- 퇴사일 : 2009. 6. 10.</p><p>- 담당 업무 : 홀써빙, 음식주문과 음식치우고 테이블 청소 및 정리 업무, 갈비의 경우 잘라주는 일 등을 함, 홀써빙 업무만 하며 주방일은 하지 않음.</p></div>`);
    expect(parsed.occupation).toBe('홀서빙·음식 주문·테이블 청소·정리');
    expect(parsed.tenureText).toBe('1개월');
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('입사일');
  });

  it('keeps a short subject employment range with its exact day text and occupational role',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>소외1는 회사에 고용되어 2017. 11. 22.부터 2017. 12. 5.까지 이 사건 공사현장에서 형틀목공으로 근무한 사람이다.</p></div>`);
    expect(parsed.occupation).toBe('형틀목공');
    expect(parsed.tenureText).toBe('14일');
    expect(parsed.workProfile.tenureMonths).toBe(1);
  });

  it('reads workplace-prefixed roles and a year-level approximate work range',()=>{
    const dated=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2008. 7. 14. 입사하여 사상공 작업반장으로 근무하면서 사상작업을 관리하였다.</p></div>`);
    const range=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 1986년경부터 2008. 11.경까지 다수의 건설현장에서 할석공으로 근무하면서 분진작업을 수행하였다.</p></div>`);
    expect(dated.occupation).toBe('사상공 작업반장');
    expect(range.occupation).toBe('할석공');
    expect(range.tenureText).toBe('약 22년');
    expect(range.workProfile.tenureMonths).toBe(264);
  });

  it('reads roles placed directly after a dated boundary or before 업무수행',()=>{
    const started=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 공사현장에서 2007. 8. 29.부터 미장공으로 근무해 오던 중 사고를 당하였다.</p></div>`);
    const ended=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 이 사건 사업장에 2018. 2. 1.까지 자동차운전원으로 근무했던 근로자이다.</p></div>`);
    const performance=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고가 요양원에 취업한 이후 과로하였으므로 이 사건 상병은 요양보호사로서 업무수행과 사이에 관련성이 있다고 주장하였다.</p></div>`);
    const yearBoundary=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2005년경부터 경비원으로 근무하였고 이후 아파트에서 격일제로 일하였다.</p></div>`);
    expect(started.occupation).toBe('미장공');
    expect(ended.occupation).toBe('자동차운전원');
    expect(performance.occupation).toBe('요양보호사');
    expect(yearBoundary.occupation).toBe('경비원');
  });

  it('uses catalog decision metadata only when the source has no decision-date heading',()=>{
    const fallback=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2010. 1. 1. 회사에 입사하여 경비원으로 근무하였다.</p></div>`,null,{decidedOn:'2020-01-01'});
    const sourceDate=parseArchiveDecisionHtml(`<table><tr><th>결정일</th><td>2018. 1. 1.</td></tr></table><div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2010. 1. 1. 회사에 입사하여 경비원으로 근무하였다.</p></div>`,null,{decidedOn:'2020-01-01'});
    expect(fallback.decidedOn).toBe('2020-01-01');
    expect(fallback.tenureText).toBe('10년');
    expect(fallback.extractionWarnings).toContain('퇴사일자가 없어 판정·결정일을 현재 사업장 근무기간의 종료 기준으로 사용했습니다.');
    expect(sourceDate.decidedOn).toBe('2018-01-01');
    expect(sourceDate.tenureText).toBe('8년');
  });

  it('reads court date ranges even when each boundary is marked as approximate',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 1992. 6. 5.경부터 2012. 4. 30.경까지 ○○회사에서 근무하였다.</p></div>`);
    expect(parsed.tenureText).toBe('19년 10개월');
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('1992. 6. 5.경부터');
  });

  it('reads a fixed workplace range without requiring a nearby claimant label',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>근무이력은 다음과 같다.</p><p>1988. 11. 9. ~ 2012. 12. 31. 기간 동안 주식회사 ○○광업소에서 채탄선산원으로 근무하였다.</p></div>`);
    expect(parsed.occupation).toBe('채탄선산원');
    expect(parsed.tenureText).toBe('24년 1개월');
  });

  it('keeps a short fixed range only when the text establishes actual employment',()=>{
    const employment=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2018. 12. 22.부터 2018. 12. 24.까지 3일간 일용직으로 근무하였다.</p></div>`);
    const workload=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2016. 3. 10.부터 2016. 3. 16.까지 정상근무하였다.</p></div>`);
    expect(employment.tenureText).toBe('3일');
    expect(workload.tenureText).toBeNull();
  });

  it('uses decision metadata for open-ended 재직 and month-level 근무 시작 statements',()=>{
    const exact=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2007. 1. 3.부터 소외 회사에서 전기과장으로 재직하였다.</p></div>`,null,{decidedOn:'2010-01-03'});
    const month=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2007. 10.경부터 다수 사업장에서 건설근로자로 근무해 왔다.</p></div>`,null,{decidedOn:'2010-01-01'});
    expect(exact.tenureText).toBe('3년');
    expect(month.tenureText).toBe('2년 3개월');
    expect(month.extractionWarnings).toContain('원문 시작일이 연월 단위라 해당 월 1일로 환산했고, 종료일자가 없어 판정·결정일을 근무기간의 종료 기준으로 사용했습니다.');
  });

  it('does not turn a business operation start into personal tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2001. 1. 1.부터 가구제조 사업을 영위하면서 직원들의 근무를 관리하였다.</p></div>`,null,{decidedOn:'2010-01-01'});
    expect(parsed.tenureText).toBeNull();
  });

  it('does not mistake an anonymized company marker for a different person',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 ○○○○ 주식회사 소속 근로자로서 주식회사 ○○○○이 시공하는 공사현장에서 2021. 10. 26.부터 철골공으로근무하던 사람이다.</p></div>`,null,{decidedOn:'2022-01-01'});
    expect(parsed.occupation).toBe('철골공');
    expect(parsed.tenureText).toBe('2개월');
  });

  it('prefers a nearby injury date over an approximate catalog decision year',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 주식회사 소속 근로자로서 공사현장에서 2021. 10. 26.부터 철골공으로 근무하던 사람이다.</p><p>원고는 2021. 11. 17. 도로를 횡단하다 차량과 충돌하여 이 사건 사고를 당하였다.</p></div>`,null,{decidedOn:'2022-01-01'});
    expect(parsed.tenureText).toBe('23일');
    expect(parsed.workProfile.employmentHistory[0]?.endDate).toBe('2021-11-17');
    expect(parsed.workProfile.tenureEvidence.some(evidence=>evidence.quote.includes('2021. 11. 17.'))).toBe(true);
    expect(parsed.extractionWarnings).not.toContain('종료일자가 없어 판정·결정일을 근무기간의 종료 기준으로 사용했습니다.');
  });

  it('does not treat a short overwork or business-change window as total tenure',()=>{
    const trip=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 재해 직전 야근과 출장이 증가하였고, 2009. 5. 10.부터 같은 달 14.까지 해외 출장을 다녀와 귀국일에도 밤 10시까지 근무한 점이 확인된다.</p><p>2009. 5. 17. 이 사건 상병이 발병하였다.</p></div>`);
    const workload=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>2019. 7.경부터 원고의 업무부담이 종전보다 증가하여 휴일근무를 하였다.</p><p>2019. 8. 1. 이 사건 상병이 발병하였다.</p></div>`);
    expect(trip.tenureText).toBeNull();
    expect(workload.tenureText).toBeNull();
  });

  it('keeps the approximation explicit when only the employment start year is stated',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>망인은 1997년경부터 소외 회사에서 광부로 근무하였다.</p><p>망인은 2007. 2. 1. 작업 중 이 사건 사고를 당하였다.</p></div>`);
    expect(parsed.tenureText).toBe('10년 1개월');
    expect(parsed.extractionWarnings).toContain('원문 시작일이 연도 단위라 해당 연도 1월 1일로 환산했습니다.');
  });

  it('does not assign a separately named coworker start date to the claimant',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고의 직원 소외1은 2010. 1. 1.부터 회사에서 경비원으로 근무하였다.</p></div>`,null,{decidedOn:'2020-01-01'});
    expect(parsed.tenureText).toBeNull();
  });

  it('does not merge a plural employee list into one claimant employment history',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고가 제출한 사업주 확인서와 일용직 급여 지급명세서에 근로자 소외2, 소외3, 소외4, 소외1 등이 2017. 1. 16.부터 이 사건 사업장에서 근무하고 2017. 1. 25.부터 다른 공정에 투입된 것으로 기재되어 있다.</p></div>`,null,{decidedOn:'2017-12-31'});
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.employmentHistory).toHaveLength(0);
  });

  it('does not use a corporate claimant staffing range as personal tenure',()=>{
    const staffing=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고 회사가 2009. 1.경부터 2009. 4.경까지 임금을 지급한 직원은 소외1, 소외2 등 5명인데, 이 중 공장에서 근무한 자는 2명이다.</p></div>`);
    const production=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 공장등록 후 2008. 11.경부터 공장에서 제품을 본격 생산 유통하기 시작하였고 2009. 4.경까지 직원들이 공장에서 근무하였다.</p></div>`);
    expect(staffing.tenureText).toBeNull();expect(production.tenureText).toBeNull();
    expect(staffing.workProfile.employmentHistory).toHaveLength(0);expect(production.workProfile.employmentHistory).toHaveLength(0);
  });

  it('does not parse staffing reduction or resumed work as total tenure',()=>{
    const staffing=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>2008. 4.경부터 직원들 중 하자보수업무 종사자가 줄어들게 되어 발병 무렵에는 망인이 여러 업무를 도맡았고, 2008. 8. 11.경부터 업무량이 급증하였다.</p></div>`);
    const resumed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 부친상과 작업중지로 출근하지 않다가 작업 재개로 2014. 1. 7.부터 다시 근무하기 시작하였고, 2014. 1. 9. 근무 후 이 사건 상병이 발병하였다.</p></div>`);
    expect(staffing.tenureText).toBeNull();expect(resumed.tenureText).toBeNull();
  });

  it('selects a distinct event date when the work start date is repeated',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>이유</h1><p>원고는 2007. 12. 11.부터 공사현장에서 일용직으로 근무하면서 형틀목공 업무를 수행하였는데, 구체적으로 2007. 12. 11.부터 이 사건 재해일인 2008. 2. 3.까지 약 49일을 근무하였다.</p></div>`);
    expect(parsed.tenureText).toBe('1개월');
    expect(parsed.workProfile.employmentHistory[0]?.endDate).toBe('2008-02-03');
  });

  it('does not use a witness self-reported career as the claimant tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고가 소외1의 근로자인지에 관하여 보건대, 소외1는 증인으로 나와 자신의 패널 설치작업 경력이 22년에 이르고 팀을 운영해 온 지가 10년 정도 되었다고 진술하였다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
  });

  it('does not store a construction contract range as employment history',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>회사는 2014. 5. 23.부터 2014. 12. 31.까지 공사대금 10억원에 시공하기로 하는 하도급계약을 체결하였다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.employmentHistory).toHaveLength(0);
  });

  it('keeps a comma-separated equipment role after an explicit duration',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 1984. 4. 13.부터 1993. 1. 25.까지 약 8년 9개월간 불도저, 로더 장비 조종 근로자로 근무하는 동안 소음에 노출되었다.</p></div>`);
    expect(parsed.occupation).toBe('불도저, 로더 장비 조종 근로자');
    expect(parsed.tenureText).toBe('8년 9개월');
  });

  it('reads a confirmed minimum career while rejecting the earlier insufficient threshold',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>처분 당시에는 원고의 소음사업장 근무력이 3년에 미달한다고 보았다. 이후 피고가 원고의 소음사업장 근무력이 3년 이상 되는 사실을 확인하였다.</p></div>`);
    expect(parsed.tenureText).toBe('3년 이상');
    expect(parsed.workProfile.tenureConfidence).toBe('high');
  });

  it('does not use a vacation-to-return window or monthly overtime observation as tenure',()=>{
    const vacation=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>망인은 2010. 8. 1.부터 3일간 여름휴가를 다녀온 후부터 재해 발생일까지 37일간 휴무 없이 근무하였다.</p></div>`);
    const overtime=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고의 2009. 3.경부터 2010. 1.경까지 월별 시간외 근무시간은 32시간 내지 38시간이었다.</p></div>`);
    expect(vacation.tenureText).toBeNull();expect(overtime.tenureText).toBeNull();
  });

  it('does not pair an application date with the phrase 입사 당시',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2012. 4. 18. 피고에게 입사 당시 정상이었던 시력이 2009년 저하되었다고 주장하며 요양급여를 신청하였다.</p></div>`,null,{decidedOn:'2012-12-31'});
    expect(parsed.tenureText).toBeNull();
  });

  it('does not read recurring medical intervals as employment tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 확진 후에도 1~2개월 간격으로 요양과 검사를 계속하던 중 직장에 복귀하여 업무를 수행하였다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
  });

  it('does not use accident-processing statistics as the event date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>이유</h1><p>원고는 1996. 7. 15. 보험회사에 입사하여 자동차 사고로 인한 대물보상 업무를 담당하였고, 2010. 2. 4.부터 대물보상팀 과장으로 근무하였다.</p><p>월별 사고 처리 현황은 2010년 3월 144건, 4월 140건이었다.</p><p>원고는 2011. 2. 11. 회식 후 다음날 두통을 호소하면서 이 사건 상병으로 진단받았다.</p></div>`);
    expect(parsed.tenureText).toBe('14년 6개월');
    expect(parsed.workProfile.employmentHistory[0]?.startDate).toBe('1996-07-15');
    expect(parsed.workProfile.employmentHistory[0]?.endDate).toBe('2011-02-11');
  });

  it('uses the symptom-onset date instead of a later diagnosis date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2005. 12. 5. 회사에 입사하여 작업을 수행해 왔고, 2005. 12. 15. 작업 중 이명 증상이 생겨 진료를 받았다. 이후 2006. 2. 21. 돌발성 난청으로 진단받았다.</p></div>`);
    expect(parsed.tenureText).toBe('11일');expect(parsed.workProfile.employmentHistory[0]?.endDate).toBe('2005-12-15');
  });

  it('does not bind an application date before 입사 to the employment start',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2013. 3. 19. 피고에게 요양급여를 신청하면서, 이 사건 사업장에 입사하여 근무하던 중 2013. 2. 14. 사고를 당하였다고 주장하였다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
  });

  it('does not use an application date when a nearer accident date intervenes',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2008. 6. 18.부터 공사현장에서 도장공으로 근무하던 중, 2008. 7. 17. 피고에게, 2008. 6. 30. 작업 중 넘어지는 이 사건 재해를 당하였다고 신청하였다.</p></div>`);
    expect(parsed.tenureText).toBe('13일');expect(parsed.workProfile.employmentHistory[0]?.endDate).toBe('2008-06-30');
  });

  it('never treats a birth date as an entry date when the true entry is month-level',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>망 소외1(1966. 3. 21.생, 이하 망인)은 2005. 12.경부터 회사에 입사하여 관리직으로 근무하던 중 2013. 8, 26. 의식을 잃고 쓰러졌다.</p><p>원고는 2005. 12. 1. 입사하여 이 사건 상병 발병 당시까지 관리업무에 종사하였다.</p><p>망인은 2012. 9. 19. 이후 심방세동으로 치료를 받고 있었다.</p></div>`);
    expect(parsed.tenureText).toBe('7년 8개월');
    expect(parsed.workProfile.employmentHistory[0]?.startDate).toBe('2005-12-01');
  });

  it('does not assemble a false event date across line-broken work tables',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>이유</h1><p>원고는 1983년경부터 샷시 시공업무에 종사하기 시작하였다.</p><p>2009. 10.<br/>15<br/>원고의 근무일수 표</p><p>이 사건 상병 발생일인 2010. 1. 6. 작업 후 귀가하다가 팔다리 마비 증상이 발생하였다.</p></div>`);
    expect(parsed.tenureText).toBe('27년');
    expect(parsed.workProfile.employmentHistory[0]?.endDate).toBe('2010-01-06');
  });

  it('does not turn an employer payroll list into the claimant tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고가 작성한 사업주확인서에는 원고가 2017. 1. 16.부터 근무한 소외2, 소외3, 소외4, 소외5 등 근로자들에게 급여를 지급한 것으로 기재되어 있다.</p><p>2017. 3. 15. 이 사건 사고가 발생하였다.</p></div>`);
    const contracted=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2017. 1. 16. 납품계약을 체결하면서 소외1에게 채용되어 있던 근로자들을 원고가 채용한 것으로 신고하였으나 이를 정정하였다. 2017. 3. 15. 이 사건 사고가 발생하였다.</p></div>`);
    expect(parsed.tenureText).toBeNull();expect(contracted.tenureText).toBeNull();
  });

  it('does not calculate tenure from chronologically contradictory source dates',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>피재자는 2012. 2. 29.부터 이 사건 현장에서 근무하였는데, 파견업체가 폐업한 2011. 6. 24.경부터는 다른 업체 소속으로 일을 하였다. 2013. 6. 25. 급여를 지급받았고 이 사건 재해가 발생하였다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
  });

  it('keeps direct day-based tenure instead of a nearby leave or decision date',()=>{
    const relative=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 이 사건 상병 발생 7일 전인 2009. 1. 2. 회사에 입사하여 조립작업을 수행하였다.</p></div>`);
    const worked=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고가 2011. 4. 4. 채용된 이후 근무현황은 입사일로부터 총 9일을 작업하였고, 2011. 4. 6.은 휴무였으며 2011. 4. 13.이 발병일이다.</p></div>`);
    expect(relative.tenureText).toBe('7일');expect(worked.tenureText).toBe('9일');
  });

  it('quotes the actual match location in a very long source line',()=>{
    const prefix='법리와 사실관계를 검토한다. '.repeat(35);const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>${prefix}근속기간: 6년 3개월. 업무 내용을 확인한다.</p></div>`);
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('근속기간: 6년 3개월');
  });

  it('uses an explicit entry-to-exit range and never displays zero months',()=>{
    const fixed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2012. 6. 10. 회사에 입사하여 2014. 2. 10.까지 근무하였다.</p></div>`);
    const oneDay=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>인정한다.</p><h1>이유</h1><p>원고는 2009. 8. 23. 회사에 채용되어 그날 작업 중 쓰러졌다.</p></div>`);
    expect(fixed.tenureText).toBe('1년 8개월');expect(oneDay.tenureText).toBe('1일');
  });

  it('prefers a total occupational career start over a later company entry',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 1983년경부터 샷시 시공업무에 종사하기 시작하였고, 2008. 12. 13. 소외 회사에 입사하였다. 원고는 2009. 12. 13. 작업 중 이 사건 상병이 발병하였다.</p></div>`);
    expect(parsed.tenureText).toBe('26년 11개월');
    expect(parsed.workProfile.tenureKind).toBe('total_employment');
  });

  it('does not use post-injury normal-work or illness-onset windows as tenure',()=>{
    const reporting=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2020. 2. 27.부터 2020. 3. 17.까지 부상 사실을 보고하지 않은 채 정상적으로 근무하였다.</p></div>`);
    const illness=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 2010. 5. 8.부터 기관지폐렴을 앓으면서 매장 내에서 계속하여 근무하였고 2010. 5. 20. 두통을 느꼈다.</p></div>`);
    expect(reporting.tenureText).toBeNull();expect(illness.tenureText).toBeNull();
  });

  it('reads a directly applied occupational involvement period stated as a band',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>의학적 소견</h1><p>원고에게 종사기간 5년 미만, 중간 정도의 작업을 적용하면 직업 관여도는 25%로 판단된다.</p></div>`);
    const additive=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>판단</h1><p>원고가 수행한 업무는 부담이 크지 않고 근무기간도 6개월 정도에 불과하다.</p></div>`);
    expect(parsed.tenureText).toBe('5년');
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('종사기간 5년 미만');
    expect(additive.tenureText).toBe('6개월');
  });

  it('keeps an occupational driving period instead of a longer smoking history',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 택시운전기사로서 매주 6일간 하루 12시간씩 15년 동안 택시운전을 수행한 사실이 인정된다. 원고에게는 흡연력 1일 1갑 20년 이상이 있다.</p></div>`);
    expect(parsed.occupation).toBe('택시운전기사');
    expect(parsed.tenureText).toBe('15년');
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.searchEligible).map(candidate=>candidate.months)).not.toContain(240);
  });

  it('reads tenure stated after a work-history label or role sentence',()=>{
    const workHistory=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>인정 사실</h1><p>업무관련 자료상 원고의 업무력이 4개월로 확인된다.</p></div>`);
    const department=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고가 엔진조립3부에서 일한 기간만도 8년이고, 반복 조립작업을 수행하였다.</p></div>`);
    const miner=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>망인이 입사한 이래 굴진 선산원으로 근무한 기간이 16년이었다.</p></div>`);
    expect(workHistory.tenureText).toBe('4개월');
    expect(department.tenureText).toBe('8년');
    expect(miner.tenureText).toBe('16년');
  });

  it('reads a duration placed between a workplace or task and its performance verb',()=>{
    const coal=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>의학적 소견</h1><p>업무관련성 평가서에 따르면 원고가 탄광에서 약 21년간 근무한 사실이 확인된다.</p></div>`);
    const paint=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 도장 기계 운전 및 정비 등의 업무를 약 14년간 수행하였다.</p></div>`);
    const miner=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고가 굴진 보조원으로 2년 10개월간 근무한 경력이 확인된다.</p></div>`);
    expect(coal.tenureText).toBe('21년');
    expect(paint.tenureText).toBe('14년');
    expect(miner.tenureText).toBe('2년 10개월');
  });

  it('extracts a stated tenure when the sentence ends with 근무를 한 사실',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 이 사건 사업장에서 약 15년 6개월 동안 주 5일 08:00부터 18:30까지(간식 및 점심시간 11:00~11:10, 13:00~13:30, 16:00~16:10 포함) 정상 근무 및 1일 평균 1시간 30분 정도의 추가 근무를 한 사실이 인정된다.</p></div>`);
    expect(parsed.tenureText).toBe('15년 6개월');
    expect(parsed.workProfile.tenureMonths).toBe(186);
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('15년 6개월');
  });

  it('does not promote a duration from a work-ratio statement identified as false',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 최근 3년 7개월 동안의 업무비율을 관리업무 40%, 물품입출고 20%, 배송업무 40%로 허위로 기재하여 제출한 사실이 인정된다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates).toHaveLength(0);
  });

  it('keeps a claimant workplace start when the following text describes work hours',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 경비원으로 근무하였고, 2012. 2. 24.부터 ○○아파트에서 24시간 격일제 근무를 하는데, 근무시간은 06:30부터 다음날 06:30까지이다. 원고는 2013. 2. 24. 순찰업무 중 사고를 당하였다.</p></div>`);
    expect(parsed.tenureText).toBe('1년');
    expect(parsed.occupation).toBe('경비원');
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('2012. 2. 24.');
  });

  it('keeps an earlier claimant occupational start despite a later work-hours paragraph',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2005년경부터 경비원으로 근무하였고, 2012. 2. 24.부터 ○○아파트에서 24시간 격일제 근무를 하는데, 근무시간은 06:30부터 다음날 06:30까지이다. 원고는 2012. 5. 24. 순찰업무 중 사고를 당하였다.</p></div>`);
    expect(parsed.tenureText).toBe('7년 4개월');
    expect(parsed.workProfile.tenureKind).toBe('current_employment');
    expect(parsed.occupation).toBe('경비원');
  });

  it('reads claimant-specific occupational activity durations from expert findings',()=>{
    const washing=parseArchiveDecisionHtml(`<div class="order"><h1>의학적 소견</h1><p>감정대상자의 업무 중 차량 세차 작업 시 어깨가 굴곡되고 회전되는 자세가 많아 약 8년 동안의 반복 작업이 견관절에 만성적인 손상을 주었을 가능성이 있다.</p></div>`);
    const sewing=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고가 이 사건 사업장 근무 이전에 약 19년간 미싱업무를 해온 점을 고려하였다.</p></div>`);
    const office=parseArchiveDecisionHtml(`<div class="order"><h1>의학적 소견</h1><p>원고 원고2의 경우 약 10년 동안 컴퓨터를 주로 다뤘던 사무직에 해당한다.</p></div>`);
    expect(washing.tenureText).toBe('8년');
    expect(sewing.tenureText).toBe('19년');
    expect(office.tenureText).toBe('10년');
    expect(office.occupation).toBe('사무직');
  });

  it('keeps explicitly stated claimant career durations as low-confidence evidence in a claim section',()=>{
    const painting=parseArchiveDecisionHtml(`<div class="order"><h1>원고의 주장</h1><p>원고는 ○○자동차에 입사한 이후 약 11년 동안 줄곧 차량도장부에서 도장작업을 반복적으로 하였다.</p></div>`);
    const lathe=parseArchiveDecisionHtml(`<div class="order"><h1>원고의 주장</h1><p>원고는 소음이 발생하는 석재가공 작업장에서 약 15년 6개월 동안선반기계작업을 하였다.</p></div>`);
    expect(painting.tenureText).toBe('11년');
    expect(painting.workProfile.tenureConfidence).toBe('low');
    expect(painting.occupation).toBe('차량도장부 도장작업');
    expect(lathe.tenureText).toBe('15년 6개월');
    expect(lathe.workProfile.tenureConfidence).toBe('low');
    expect(lathe.occupation).toBe('선반기계작업');
  });

  it('reads exact short employment ranges written with 같은 달 or an explicit actual-work span',()=>{
    const sameMonth=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 건설현장의 일용근로자로서 2013. 3. 18.부터 같은 달 20.까지 기간 중 고용보험의 피보험자로 등록되어 근로하였다.</p></div>`);
    const actual=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>망인이 공사현장에서 실제로 일을 시작한 2013. 4. 22.부터 2013. 5. 14.까지 23일간의 급여가 계산되었다.</p></div>`);
    expect(sameMonth.tenureText).toBe('3일');
    expect(sameMonth.occupation).toBe('일용근로자');
    expect(actual.tenureText).toBe('23일');
    expect(actual.workProfile.employmentHistory[0]).toMatchObject({startDate:'2013-04-22',endDate:'2013-05-14'});
  });

  it('uses a role that explicitly includes the deceased, not a nearby substitute worker role',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>고인을 포함한 경비원 2명이 돌아가면서 24시간 교대제로 근무하였다. 관리기사의 담당업무는 공용전기 및 설비 조경관리였다.</p></div>`);
    expect(parsed.occupation).toBe('경비원');
  });

  it('normalizes a combined technical trade stated for the claimant',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1992년부터 여러 회사 소속의 보일러 및 배관기사로서 업무를 수행하였다.</p></div>`);
    expect(parsed.occupation).toBe('보일러·배관기사');
    expect(parsed.workProfile.occupationEvidence[0]?.quote).toContain('보일러 및 배관기사');
  });

  it('does not turn business statistics or a contract period into claimant tenure',()=>{
    const statistics=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>2006. 1. 1.부터 2015. 1. 26.까지 원고의 사업장에서 발생한 산업재해 내역은 다음과 같다.</p></div>`);
    const contract=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>하도급계약 기간은 2013. 4. 1.부터 2013. 7. 30.까지이다.</p></div>`);
    expect(statistics.tenureText).toBeNull();
    expect(contract.tenureText).toBeNull();
  });

  it('selects a dust-work duration rather than the following disease duration',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>망인이 23년이 넘는 오랜 기간 동안 분진작업을 하였고, 그로 인하여 1982. 7. 24.경부터 30년 넘게 진폐증을 앓던 중 사망에 이른 것이기는 하다.</p></div>`);
    expect(parsed.tenureText).toBe('23년');
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.searchEligible).map(candidate=>candidate.months)).not.toContain(360);
  });

  it('does not treat disease progression or post-accident bed rest as employment tenure',()=>{
    const disease=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>불현성 갑상선 기능항진증이 1~2개월 사이에 자연적인 경과에 의하여 현증으로 진행될 가능성은 매우 낮다.</p></div>`);
    const bedRest=parseArchiveDecisionHtml(`<div class="order"><h1>의학적 소견</h1><p>고인은 업무상 사고로 인한 사지마비 환자로 22년간 침상생활을 하였다.</p></div>`);
    expect(disease.tenureText).toBeNull();
    expect(bedRest.tenureText).toBeNull();
  });

  it('structures and totals multiple employment ranges enumerated in one factual sentence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고가 1977. 11. 12~1980. 2. 6. ○○광업소에서 채탄보조공으로, 1980. 9. 1.~1990. 10. 29. ○○사무소에서 굴진선산부로, 2005. 8. 24.~2007. 3. 28. ○○기업에서 굴진선산부로, 2007. 5. 7. ~2013. 2. 28. ○○산업에서 굴진선산부로 각 근무한 사실이 인정된다.</p></div>`);
    expect(parsed.tenureText).toBe('19년 9개월');
    expect(parsed.workProfile.tenureKind).toBe('total_employment');
    expect(parsed.occupation).toBe('굴진선산부');
    expect(parsed.workProfile.employmentHistory).toHaveLength(4);
    expect(parsed.workProfile.employmentHistory.map(period=>period.description)).toEqual([
      '열거된 근무이력: 채탄보조공','열거된 근무이력: 굴진선산부','열거된 근무이력: 굴진선산부','열거된 근무이력: 굴진선산부'
    ]);
    expect(parsed.workProfile.tenureEvidence).toHaveLength(1);
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('1977. 11. 12');
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('2013. 2. 28');
  });

  it('does not expose a general career threshold as the claimant tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>관계 법령</h1><p>근무한 기간이 5년 이상인 경우에만 인정기준을 충족한다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
  });

  it('reduces explanatory narrative prefixes to a stable occupational label',()=>{
    const manager=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 직원을 내보내야 하는 관리자로서 심적 부담감을 갖게 되었다.</p></div>`);
    const inspector=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 회사에서 시공 및 품질관리를 담당하는 보조감리원으로서 근무하였다.</p></div>`);
    const consultant=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>기각한다.</p><h1>이유</h1><p>원고는 사업장에서 이용자들의 전화 문의에 응대하는 콜센터 상담원으로 근무하였다.</p></div>`);
    expect(manager.occupation).toBe('관리자');
    expect(inspector.occupation).toBe('보조감리원');
    expect(consultant.occupation).toBe('콜센터 상담원');
  });

  it('gives each reasoning segment a stable citation key',()=>{
    const first=segmentArchiveReasoning('업무 부담이 상당하였다.\n의학적 소견도 이를 뒷받침하였다.');
    const second=segmentArchiveReasoning('업무 부담이 상당하였다.\n의학적 소견도 이를 뒷받침하였다.');
    expect(first).toEqual(second);
    expect(first.map(segment=>segment.key)).toEqual(['reason-001','reason-002']);
    expect(first.every(segment=>segment.text.length>0)).toBe(true);
  });

  it('prefers an explicitly stated employment duration attached to a labeled date range',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>근무기간 : 2017. 11. 22. ~ 2020. 10. 19. 퇴사(약 2년 11개월 근무)</p><p>신청인은 약 2년 11개월 동안 생산직으로 근무하면서 조립작업을 수행하였다.</p></div>`);
    expect(parsed.tenureText).toBe('2년 11개월');
    expect(parsed.occupation).toBe('생산직');
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('2년 11개월 근무');
  });

  it('reads duration-plus-role narrative variants without reducing compound work names',()=>{
    const facility=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고는 사고 전까지 약 6년간 동일한 시설관리업무를 수행해 왔다.</p></div>`);
    const electrical=parseArchiveDecisionHtml(`<div class="order"><h1>원고의 주장</h1><p>원고는 1990년부터 약 15년 동안 활선배전공으로 근무해오면서 전신주 설치작업을 하였다.</p></div>`);
    const ammunition=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고가 최근 2개월 동안 훈련탄 가공작업을 수행하였다.</p></div>`);
    expect(facility).toMatchObject({occupation:'시설관리업무',tenureText:'6년'});
    expect(electrical).toMatchObject({occupation:'활선배전공',tenureText:'15년'});
    expect(ammunition).toMatchObject({occupation:'훈련탄 가공',tenureText:'2개월'});
  });

  it('reads a completed-work duration prefixed with 만',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 호흡기 질병이 생기기 쉬운 작업환경에서 만 5년간 작업을 해왔고 야간근무 중 사망하였다.</p></div>`);
    expect(parsed.tenureText).toBe('5년');
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('만 5년간 작업');
  });

  it('reads a labeled tenure after a date description and continuous-work wording',()=>{
    const labeled=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>근무기간 : 2012. 2. 28.부터 이 사건 재해 발생일까지 약 8개월</p><p>직책 : 목공</p></div>`);
    const continuous=parseArchiveDecisionHtml(`<div class="order"><h1>의학적 소견</h1><p>원고는 이 사건 상병 발병 전 6개월간 연속 근무를 하였고 그 이전에는 근무 내역이 없다.</p></div>`);
    expect(labeled.tenureText).toBe('8개월');
    expect(continuous.tenureText).toBe('6개월');
  });

  it('structures and totals a labeled table-style employment history',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>근무내역 및 업무내용 ○ 근무내역 - 1979. 7. 1. ~ 1998. 10. 1. (약 19년 3개월) : ○○ 주식회사, 사무 - 2007. 4. 1. ~ 2008. 3. 31. (1년) : ○○ 주식회사, 사무 및 물류상하차 - 2015. 3. 19. ~ 2021. 7. 20. (약 6년 4개월) : 개별화물 운수업 사업자등록 ○ 개별화물 운수사업자로서의 근무형태 등 - 근무시간: 1일 약 12시간</p></div>`);
    expect(parsed.tenureText).toBe('26년 7개월');
    expect(parsed.workProfile.tenureKind).toBe('total_employment');
    expect(parsed.workProfile.employmentHistory).toHaveLength(3);
    expect(parsed.occupation).toBe('사무 및 물류상하차');
  });

  it('reads claimant work durations expressed with 이상, 넘게, 재직 and 작업하여',()=>{
    const cargo=parseArchiveDecisionHtml(`<div class="order"><h1>의학적 소견</h1><p>원고는 7년간 화물일을 하며 중량물을 반복적으로 작업하신 분이다.</p></div>`);
    const dust=parseArchiveDecisionHtml(`<div class="order"><h1>의학적 소견</h1><p>원고는 15년 이상 먼지 발생 환경에서 작업했다고 진술하였다.</p></div>`);
    const office=parseArchiveDecisionHtml(`<div class="order"><h1>원고의 주장</h1><p>원고는 장례 관련 업체에서 영업과장 및 사무장 등으로 16년간 재직하였다.</p></div>`);
    const shipyard=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 조선소에서 10년 넘게 작업하다 허리 부상이 누적되었다.</p></div>`);
    const posture=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고는 회사에 입사하여 사고 무렵까지 약 1년 8개월 가량 비좁은 공간에서 부자연스러운 자세로 작업하였다.</p></div>`);
    expect(cargo.tenureText).toBe('7년');expect(dust.tenureText).toBe('15년 이상');expect(office.tenureText).toBe('16년');expect(shipyard.tenureText).toBe('10년 넘게');expect(posture.tenureText).toBe('1년 8개월');
  });

  it('reads long careers attached to workplaces and experienced occupational roles',()=>{
    const shipyard=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고는 약 40년간 조선 관련 업체들에서 근무하면서 용접과 조립 작업을 수행하였다.</p></div>`);
    const seamstress=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 약 25년간 재봉업체에서 미싱사로 근무하면서 다양한 의복 미싱 작업을 수행하였다.</p></div>`);
    const mason=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고는 약 30년간 근무한 조적공으로 통상적인 조적작업을 수행하였다.</p></div>`);
    expect(shipyard.tenureText).toBe('40년');
    expect(seamstress).toMatchObject({occupation:'미싱사',tenureText:'25년'});
    expect(mason).toMatchObject({occupation:'조적공',tenureText:'30년'});
  });

  it('reads a role placed between a tenure label and duration without treating medical history as a work list',()=>{
    const role=parseArchiveDecisionHtml(`<div class="order"><h1>의학적 소견</h1><p>망인의 근무기간이 관리직 4년 정도로 비교적 짧았다는 의견이다.</p></div>`);
    const medical=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>동일한 직업력으로 어깨 상병이 승인되었다. 최근 건강보험 수진내역은 2017. 3. 8. ~ 2017. 4. 7., 2017. 4. 11. ~ 2017. 8. 7.이다.</p></div>`);
    expect(role).toMatchObject({occupation:'관리직',tenureText:'4년'});
    expect(medical.tenureText).toBeNull();
  });

  it('reads a duration and role from a labeled accident-history narrative',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>재해 경위: 2006년 조선소 내 케이블 포설 직종으로 입사하여 협력업체를 거쳐 조선소에서 10년 넘게 작업하다 허리 부상이 누적되었다.</p></div>`);
    expect(parsed.tenureText).toBe('10년 넘게');
    expect(parsed.occupation).toBe('케이블 포설');
  });

  it('keeps a coal-mine worker role and rejects descriptive or deictic task fragments',()=>{
    const miner=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>망인은 탄광에서 약 12년간 탄광근로자로 근무하면서 석탄 분진에 노출되었다.</p></div>`);
    const posture=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고는 약 1년 8개월 가량 상당히 무거운 족장을 비좁은 공간에서 부자연스러운 자세로 작업하였다.</p></div>`);
    expect(miner).toMatchObject({occupation:'탄광근로자',tenureText:'12년'});
    expect(posture.occupation).toBeNull();
  });

  it('reads direct claimant and deceased-worker role suffixes across dated prose',()=>{
    const seller=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2017. 3. 23. 주식회사 ○○개발 사무실에서 전화판매원으로 근무하였다.</p></div>`);
    const mason=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2008. 9. 1.부터 증축공사 현장에서 미장공으로 일하였다.</p></div>`);
    const driver=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고의 남편 망 소외1은 ○○산업에서 운전원으로 근무하였다.</p></div>`);
    const foreman=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고가 이 사건 사고 당시 현장소장 겸 반장으로 근무하였다.</p></div>`);
    const guard=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 주식회사 ○○ 소속으로 방학동 ○○아파트의 경비원으로 근무하였다.</p></div>`);
    const carpenter=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 소외1이 소외2에게 도급한 공사현장에서 2011. 10. 15.부터 소외2에게 고용되어 목공으로 일하였다.</p></div>`);
    const welder=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1979. 11. 19. 회사에 입사하여 열교환기생산2부 등에서용접공으로 근무하였다.</p></div>`);
    const crusher=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 아파트 신축현장에 파견되어 파쇄책임자로 근무하였다.</p></div>`);
    const spouse=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고의 남편인 소외1은 주식회사 ○○○○의 버스 운전기사로 근무하였다.</p></div>`);
    const forklift=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1987. 6. 25. 회사 건설장비 자재운영부에 입사하여 현재까지 지게차 운전기사로 근무하고 있다.</p></div>`);
    expect(seller.occupation).toBe('전화판매원');expect(mason.occupation).toBe('미장공');expect(driver.occupation).toBe('운전원');expect(foreman.occupation).toBe('현장소장 겸 반장');expect(guard.occupation).toBe('경비원');expect(carpenter.occupation).toBe('목공');expect(welder.occupation).toBe('용접공');expect(crusher.occupation).toBe('파쇄책임자');expect(spouse.occupation).toBe('버스 운전기사');expect(forklift.occupation).toBe('지게차 운전기사');
  });

  it('normalizes common labeled duty descriptions into stable occupations',()=>{
    const cook=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무: 3급 조리사(찬모)</p></div>`);
    const welding=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무: 2010. 11. 1. 사업장에 입사하여 용접 및 사상 업무를 함.</p></div>`);
    const elevator=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무: 승강기 생산업체로부터 설치공사를 발주 받아 공사의 인력배분, 자재조달, 공정관리 등을 총괄 관리하였다.</p></div>`);
    const bakery=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무: 2명의 동료와 함께 제과류 매장관리. 2층 창고에는 곤도라를 이용하여 물품을 운반함.</p></div>`);
    const hospitalMeal=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당 업무: 망인은 식당에서 음식을 식판에 담고 배식카트로 환자들에게 식판을 배식하고 이후 식판을 수거하여 설거지를 함.</p></div>`);
    expect(cook.occupation).toBe('조리사(찬모)');expect(welding.occupation).toBe('용접·사상');expect(elevator.occupation).toBe('승강기 설치공사 관리');expect(bakery.occupation).toBe('제과류 매장관리');expect(hospitalMeal.occupation).toBe('병원 급식 배식·식판 수거·설거지');
  });

  it('rejects deictic and burden descriptions that are not occupations',()=>{
    const deictic=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무: 위와 같은 업무를 반복하였다.</p></div>`);
    const burden=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고는 허리에 부담이 되는 업무를 장기간 수행하였다.</p></div>`);
    const burdenTask=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고는 약 8년 동안 무릎에 부담이 되는 알루미늄바 절단·가공·운반 등의 업무를 수행하였다.</p></div>`);
    const coworker=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고의 직장동료인 신경외과 전문의가 소견서를 작성하였다.</p></div>`);
    expect(deictic.occupation).toBeNull();expect(burden.occupation).toBeNull();expect(burdenTask.occupation).toBe('알루미늄바 절단·가공·운반 등의 업무');expect(coworker.occupation).toBeNull();
  });

  it('reads roles after temporal boundaries and long claimant clauses',()=>{
    const forklift=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고는 공장에 입사한 후 검사와 적재 업무를 하다가, 2012. 6.경부터 이 사건 사고일까지는 지게차 운전원으로 업무하였다.</p></div>`);
    const bus=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 여러 회사에 입사와 퇴사를 반복한 후 이 사건 상병의 발생시까지 전세버스 운전기사로 근무하였다.</p></div>`);
    const mason=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 이 사건 업무상 재해 발생 당시 미장공으로 근무하면서 일당을 받았다.</p></div>`);
    const supervisor=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 사업주의 사촌형으로서 현장작업반장 업무를 분장받았고, 생산부에서 현장 여건에 따라 현장반장 내지 책임자로 근무하였다.</p></div>`);
    const service=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>참가인은 근무지를 옮겨 그때부터 2017년 6월경까지 줄곧 이천시에서 원고의 서비스 기사로 종사했다.</p></div>`);
    const taxi=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고는 휴업급여 청구기간 동안 치료비가 부족하여 여러 사정을 감수하고 부득이 낮에는 개인택시기사로 일하였다.</p></div>`);
    const plateWork=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>망인은 철구조물을 용접하기에 앞서 제관(강철판을 자르고 구부려 관을 만드는 일)하는 업무를 담당하였다.</p></div>`);
    expect(forklift.occupation).toBe('지게차 운전원');expect(bus.occupation).toBe('전세버스 운전기사');expect(mason.occupation).toBe('미장공');expect(supervisor.occupation).toBe('현장반장·책임자');expect(service.occupation).toBe('서비스 기사');expect(taxi.occupation).toBe('개인택시기사');expect(plateWork.occupation).toBe('제관');
  });

  it('calculates tenure when an explicit event phrase separates the range dates',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>망인은 2008. 3. 1.부터 재해가 발생한 2021. 11. 23.까지 병원에서 신경외과 전문의로 근무하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'신경외과 전문의',tenureText:'13년 8개월'});
    expect(parsed.workProfile.tenureEvidence[0]?.quote).toContain('재해가 발생한 2021. 11. 23.까지');
  });

  it('does not promote overwork observation windows above the actual employment tenure',()=>{
    const entry=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2000. 5. 16. 회사에 입사하여 장비정비원으로 근무하던 중 2014. 3. 29. 현장 사무실에서 쓰러져 이 사건 상병을 진단받았다. 발병 전 1주일 동안의 근무내역을 보면 2014. 3. 24.부터 2014. 3. 28.까지 일정한 근무시간에 업무를 수행하였고, 2013. 11. 1.부터 2014. 3. 1.까지 평균근무시간이 증가하였다.</p></div>`);
    const repeatedStart=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1988. 4. 5.부터 회사 소속 근로자로 근무하던 중 2018. 10. 8. 쓰러져 이 사건 상병을 진단받았다. 원고는 1988. 4. 5. 회사에 입사하여 30년 6개월 동안 근무하면서 생산업무를 수행하였다.</p></div>`);
    const workloadOnly=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>이 사건 상병 전 근무내역 ○ 발병일로부터 2주 전인 2020. 1. 2.부터 2020. 1. 18.까지 17일간 연속으로 근무하였고, 6주 전인 2019. 11. 18.부터 2019. 12. 17.까지 30일간 연속으로 근무하였다.</p></div>`);
    expect(entry.tenureText).toBe('13년 10개월');expect(repeatedStart.tenureText).toBe('30년 6개월');expect(workloadOnly.tenureText).toBeNull();
  });

  it('does not use later health-check or workload dates as employment end dates',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1988. 4. 5. 이 사건 회사에 입사하여 30년 6개월 동안 근무하면서 생산업무를 수행하였다.</p><p>2015. 8. 17.자 일반건강검진에서 고혈압 진단을 받았다.</p><p>원고는 1988. 4. 5.부터 약 30년간 이 사건 회사에서 생산직으로 근무해왔다.</p><p>원고는 2012. 1. 2.경부터 이 사건 상병의 발병일까지 대체로 1일 10시간이 넘게 근무하였다.</p><p>구 산업재해보상보험법(2019. 1. 15. 법률 제16273호로 개정되기 전의 것)을 검토한다.</p><p>2018. 10. 8. 이 사건 상병이 발병하였다.</p></div>`);
    expect(parsed.tenureText).toBe('30년 6개월');
    expect((parsed.workProfile.tenureCandidates??[]).some(candidate=>candidate.months===328||candidate.months===284||candidate.months===369)).toBe(false);
    expect(parsed.workProfile.employmentHistory.some(item=>item.endDate==='2015-08-17'||item.endDate==='2012-01-02'||item.endDate==='2019-01-15')).toBe(false);
  });

  it('normalizes exact, month-level and OCR-variant employment ranges',()=>{
    const deceased=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>고인은 1962. 9. 1.부터 1972. 9. 30.까지 ○○훈련소 채탄부로 근무하였다.</p></div>`);
    const monthLevel=parseArchiveDecisionHtml(`<div class="order"><h1>처분의 경위</h1><p>원고는 생산직 근로자로 근무하다가 2004. 1. 무렵부터 2004. 12. 무렵까지 노동조합 전임자로서 상담업무에 종사하였다.</p></div>`);
    const ocrVariant=parseArchiveDecisionHtml(`<div class="order"><h1>처분의 경위</h1><p>원고는 광업소에서 1978. 4. 도부터 1982. 8. 16.까지 선산부로 근무하다 퇴사하였다.</p></div>`);
    expect(deceased).toMatchObject({occupation:'채탄부',tenureText:'10년'});
    expect(monthLevel).toMatchObject({occupation:'생산직 근로자',tenureText:'1년'});
    expect(ocrVariant).toMatchObject({occupation:'선산부',tenureText:'4년 4개월'});
  });

  it('unions multiple non-overlapping work ranges instead of selecting only the first one',()=>{
    const exact=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 1985. 9. 20.부터 1996. 1. 1.까지 회사에서 CO2 용접 및 크레인 운전 업무를 수행하였고, 1996. 1. 10.부터 2018. 12. 31.까지 회사에서 크레인 운전 업무를 수행하였다.</p></div>`);
    const monthly=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>망인은 광업소에서 1967. 3.경부터 1985. 1.경까지 채탄, 보갱, 전차 작업을, 1985. 8.경부터 1994. 8.경까지 전차 작업을 각 수행하였다.</p></div>`);
    expect(exact.tenureText).toBe('33년 3개월');
    expect(exact.workProfile.employmentHistory.length).toBeGreaterThanOrEqual(2);
    expect(monthly.tenureText).toBe('27년');
    expect(monthly.workProfile.employmentHistory.length).toBeGreaterThanOrEqual(2);
  });

  it('reads a stated exposure career and prefers actual worked days over calendar span',()=>{
    const exposure=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>약 26년 동안 광업의 분진 종사경력이 있는 망인의 경우 폐암 유발 물질에 상당 기간 노출되었다.</p></div>`);
    const worked=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>망인은 2019. 10. 24.부터 2019. 11. 6.까지 굴착기 기사로 근무하였다. 망인의 실제 작업일수는 위 14일 기간 중 총 11일이다.</p></div>`);
    expect(exposure.tenureText).toBe('26년');
    expect(worked).toMatchObject({occupation:'굴착기 기사',tenureText:'11일'});
  });

  it('carries employment through internal transfers to a separately stated death date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>망인은 2013. 2. 4.부터 이 사건 회사의 지사에서 근무하다가 2017. 1. 1.부터 본사로 옮겨 2017. 7. 1.부터 특수회수팀에서 근무하였다. 망인은 기획 및 지원 업무(사무직)를 수행하였다.</p><p>망인은 2018. 1. 26. 퇴근하였다가 2018. 1. 29. 사망한 채 발견되었다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'사무직',tenureText:'4년 11개월'});
    expect(parsed.workProfile.employmentHistory).toEqual(expect.arrayContaining([expect.objectContaining({startDate:'2013-02-04',endDate:'2018-01-29'})]));
  });

  it('keeps lifestyle, treatment and legal-threshold durations out of employment tenure',()=>{
    const smoking=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>망인은 약 20년 동안 하루 한 갑씩 흡연하였다.</p></div>`);
    const treatment=parseArchiveDecisionHtml(`<div class="order"><h1>의학적 소견</h1><p>원고는 약 5개월 동안 병원에서 통원치료를 받았다.</p></div>`);
    const threshold=parseArchiveDecisionHtml(`<div class="order"><h1>관계 법령</h1><p>85dB 이상의 연속음에 3년 이상 노출된 경우 인정기준을 충족한다.</p></div>`);
    expect(smoking.tenureText).toBeNull();
    expect(treatment.tenureText).toBeNull();
    expect(threshold.tenureText).toBeNull();
  });

  it('prefers a confirmed actual work duration over a longer asserted career',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>원고의 주장</h1><p>원고는 약 32년 6개월 동안 용접업무를 수행하였다고 주장한다.</p><h1>판단</h1><p>휴직기간을 제외하면 실제로 업무를 수행한 기간은 약 6년 9개월 정도이다.</p></div>`);
    expect(parsed.tenureText).toBe('6년 9개월');
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'32년 6개월',confidence:'low'}),expect.objectContaining({text:'6년 9개월',confidence:'high',isPrimary:true})]));
  });

  it('prefers an objectively confirmed workday total over an intermittent calendar window',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>고용보험 등 객관적 자료상 확인되는 업무 이력은 2005. 5. 1.부터 2017. 5. 31.까지 사이에 총 667일에 불과하다.</p></div>`);
    expect(parsed.tenureText).toBe('667일');
    expect(parsed.workProfile.tenureMonths).toBe(22);
  });

  it('prefers a confirmed aggregate career over listed subperiods',()=>{
    const leaveExcluded=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>과거직력은 1992. 9. 24.~1993. 8. 31.(11개월), 1993. 12. 9.~1994. 6. 2.(6개월), 1994. 10. 1.~1995. 5. 31.(8개월), 1995. 7. 1.~1997. 9. 28.(2년 3개월)으로 확인된다.</p><p>휴직기간을 제외하면 여러 정비업체를 비롯하여 약 11년 동안 자동차 도색업무를 수행하였다.</p></div>`);
    const objectiveTotal=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>1988년부터 1996년까지 약 7년간 근무하였고 2008년부터 2019년까지 약 9년 8개월간 일용직으로 근무하였다. 객관적으로 인정되는 총 직력은 약 18년이라는 조사내용이 확인된다.</p></div>`);
    expect(leaveExcluded.tenureText).toBe('11년');
    expect(objectiveTotal.tenureText).toBe('18년');
  });

  it('does not use deictic descriptions or a claimant family member as the occupation',()=>{
    const deictic=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 약 26년 1개월 동안 근무하면서 아래와 같은 내용의 업무를 담당하였다.</p></div>`);
    const family=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고 명의의 카드는 배우자 또는 ○○병원 간호사로 근무하는 큰아들이 사용하기도 하였다.</p></div>`);
    expect(deictic.occupation).toBeNull();
    expect(family.occupation).toBeNull();
  });

  it('reduces a company-affiliation prefix to the performed driving occupation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 2000. 10.경부터 여러 주식회사 등에 소속되어 택시운전 업무를 수행하여 왔다.</p></div>`);
    expect(parsed.occupation).toBe('택시운전기사');
  });

  it('reads labeled occupations before parenthesized duties or date ranges',()=>{
    const cases=[
      ['직종 : 건강검진센터 임상병리사(신체/심전도 측정, 구강검진 결과 입력, 검진관련 우편업무 등 수행)','건강검진센터 임상병리사'],
      ['담당업무 : 취부(제품의 소부재를 찾아 부착하는 업무)','취부'],
      ['담당업무: 변압기 시공팀','변압기 시공'],
      ['담당업무 : 품질관리 (2010. 10. 31. ~ 재해발생일까지 수행)','품질관리'],
      ['담당업무: 형틀목공 (일급 18만원)','형틀목공'],
    ] as const;
    for(const [source,expected] of cases){
      const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${source}</p></div>`);
      expect(parsed.occupation).toBe(expected);
    }
  });

  it('normalizes labeled duties that generic worker and commuting filters would otherwise discard',()=>{
    const cases=[
      ['담당업무: 출퇴근 운전기사','출퇴근 운전기사'],
      ['담당업무 : 임상병리사 미생물 파트 전담 (진단검사의학과 미생물검사실)','임상병리사(미생물검사)'],
      ['담당업무 : 버섯재배 단순 일용근로자','버섯재배 일용근로자'],
      ['담당 업무 : 패킹 자재 트레이 및 간지 준비와 설비 투입, 설비 모니터링, 패킹 물량 언패킹 설비로 이동 및 인계, Spot 성 트레이 이적재','패킹 자재 준비·설비 투입·모니터링·이적재'],
    ] as const;
    for(const [source,expected] of cases){
      const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${source}</p></div>`);
      expect(parsed.occupation).toBe(expected);
    }
  });

  it('normalizes long labeled duty descriptions observed across disease decisions',()=>{
    const cases=[
      ['담당업무: 주류 상하차 및 배송[작업경력 6년 7개월]','주류 상하차·배송'],
      ['담당업무 : 대학교 구내식당 점장으로 음식 조리 및 배식 업무가 주업무이다.','구내식당 점장·조리·배식'],
      ['담당업무 : 골프장의 잔디 관리 사업장으로 다른 직원들이 예초기로 잔디를 깎으면 본인이 통풍기로 불어서 날려 보내는 업무','골프장 잔디관리·통풍기 작업'],
      ['담당업무 : 재활용품을 선별하여 압축기로 압축하는 업무와 1일 1회 정도 지게차 운행','재활용품 선별·압축·지게차 운전'],
      ['담당 업무 : 2016. 10. 18. 입사 시 인쇄물 재단 보조, 2017. 1. 10.부터 인쇄물 재단','인쇄물 재단'],
      ['담당 업무 : 장례음식 및 직원 식사 준비 및 조리, 식자재 구매 및 재고 관리, 정리 및 청소 등 주방의 전반적인 업무를 총괄','장례음식 조리·주방 총괄'],
      ['담당업무 : 신청인은 공장 내를 순찰하며 전기설비를 유지 보수하였다.','전기설비 유지보수'],
      ['담당업무 : 소방설비 업무를 하다가 임대아파트의 하자보수 업무를 주로 수행함','소방설비·하자보수'],
      ['담당업무: 근무시간 내 주방 설거지 업무 70%, 음식 나르기 업무가 30%','주방 설거지·음식 운반'],
      ['담당업무 : 만 1세반 담임교사로 영아보육을 담당하고 있다.','영아보육 담임교사'],
      ['담당업무 : 이차전지 설비 제조업체 생산팀에서 2차 전지의 리드탭 부품에 테이프를 붙이는 마스킹 업무를 담당함.','이차전지 리드탭 마스킹'],
      ['담당업무: 설비보전팀','설비보전'],
      ['담당업무 : 1,200톤 자동프레스로 자동차 금속제 부품이 사출되면 생산품의 불량여부를 검사하여 용기에 적재','자동차 금속부품 검사·적재'],
      ['담당업무 : 출퇴근 통근차량의 운행업무를 수행한다.','통근차량 운전'],
      ['담당업무 : 5톤트럭 운전 및 이삿짐 적재','5톤 트럭 운전·이삿짐 적재'],
      ['담당 업무 : 신규 사업개발 부문에서 신규 사업의 기획 실행 과제 및 특허 등록, 유지, 관리 등을 담당','신규사업 기획·특허 관리'],
      ['담당 업무 : 재생종이 원료하차 및 원료투입 공정을 담당','재생종이 원료 하차·투입'],
      ['담당 업무 : 검표업무로 승차권 확인하고 회수하여 운전기사에게 인계하는 업무','검표·승차권 회수'],
      ['담당 업무 : 인삼밭 작업 공정으로 밭갈이, 묘삼 심기, 해가림 설치, 제초작업을 수행','인삼밭 재배 작업'],
      ['담당업무 : 모바일 판매처 거래처 관리, 모바일 단말기 재고조사, 판매실적 관리, 모바일 거래처 신규영업 업무','모바일 거래처·재고·판매·영업 관리'],
      ['담당업무 : 생산1부 포장1과 근무, 액체병을 포장하는 업무','액체병 포장'],
      ['담당업무 : 1998. 9. 1. 소방설비 업무를 하다가 2011. 4. 1.부터 임대아파트의 하자보수 업무를 주로 수행함','소방설비·하자보수'],
      ['담당업무 : 1995. 3. 2.부터 변압기 전기설계 업무를 수행','변압기 전기설계'],
      ['담당업무 : 회사 소속으로 택시를 운전함','택시운전기사'],
      ['담당업무 : 폐기물 처리업체에서 폐기물을 운송하는 업무','폐기물 운송'],
      ['담당업무 : 병원체 자원을 연구·개발하는 업무','병원체 자원 연구·개발'],
      ['직종 및 업무 : 2008. 1. 1. ~ 2021. 10. 1. (13년 9개월): 대조립부 / 취부','취부(대조립부)'],
    ] as const;
    for(const [source,expected] of cases){
      const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${source}</p></div>`);
      expect(parsed.occupation,source).toBe(expected);
    }
  });

  it('reads an occupational task stated before its confirmed duration',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2019. 5. 20. 소속사업장에 기간제근로자로 입사하여 가로수, 맹아 나무전지 작업을 약 4년 동안 수행하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'가로수·맹아 나무전지',tenureText:'4년'});
  });

  it('reads a long career and task after a workplace phrase even when source spacing is broken',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>처분의 경위</h1><p>원고는 1993. 12. 29.부터 약 29년 간 ○○○○○ ○○ 공장에서근무하면서 자동차 조립 업무 등을 담당하였던 사람이다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'자동차 조립',tenureText:'29년'});
  });

  it('does not use a later review-dismissal date as the employment endpoint',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1993. 12. 29.부터 약 29년 간 ○○ 공장에서근무하면서 자동차 조립 업무 등을 담당하였던 사람이다. 원고는 2023. 2. 23. 병원에서 이 사건 상병을 진단받았다. 원고는 심사청구를 하였으나, 피고는 2023. 9. 21. 이 사건 처분 사유와 동일한 이유로 상병에 대한 심사청구를 기각하였다.</p></div>`);
    expect(parsed.occupation).toBe('자동차 조립');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===356)).toBe(false);
  });

  it('does not use an initial-care denial disposition date as the employment endpoint',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 2008. 10. 1. ○○○○○에 입사하여 사료배합관련 업무와 판매장에서 육류 판매·배송·관리업무를 수행하였다.</p><p>원처분기관은 신청 상병이 감염성 질환으로서 업무와 직접적인 관련성이 없고 업무 이외의 원인에 의해 발병되었을 것으로 판단되어 2017. 7. 25. 최초요양 불승인 처분하였다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===105&&candidate.searchEligible)).toBe(false);
  });

  it('does not turn an approximate first year of intermittent day labor into continuous tenure through diagnosis',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>처분의 경위</h1><p>1995년경부터 건설공사현장에서 일용노무직으로 근무하던 원고는 2021. 9. 7. 병원에서 상세불명의 청력소실을 진단받았다.</p><h1>판단</h1><p>원고는 건설공사현장에서 조적공으로 근무하면서 소음에 지속적으로 노출되었다.</p></div>`);
    expect(parsed.occupation).toBe('조적공');
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===320&&candidate.searchEligible)).toBe(false);
  });

  it('keeps a completed internship as an assignment instead of representative tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>근로자는 2015년 3월에 병원에 입사하여 1년간 인턴으로 근무하였고, 2016년 3월부터 외과 전공의로 근무하던 중 주사침 자상을 입었다.</p><p>신청인은 2015. 3. 1. 소속 사업장에 입사하여 1년간 인턴, 이후 외과레지던트(의사) 업무를 수행하였다.</p></div>`);
    expect(parsed.occupation).toBe('외과레지던트(의사)');
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:12,kind:'assignment',isPrimary:false})]));
  });

  it('uses one day for an entry explicitly marked as a first-day disaster',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>입사일자 : 2021. 7. 23. (*근무 첫날 재해)</p><p>고용형태 : 일용근로</p><p>담당업무 : 형틀목공</p></div>`,null,{decidedOn:'2021-12-02'});
    expect(parsed).toMatchObject({occupation:'형틀목공',tenureText:'1일'});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.isPrimary)).toMatchObject({text:'1일',months:1,searchEligible:false});
  });

  it('aggregates closed employment ranges written with 사이에 instead of extending them to death',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 1966. 11. 22.부터 1972. 12. 15. 사이에 ○○광업소에서 광원으로, 1972. 12. 15.부터 1976. 6. 20. 사이에 ○○탄광에서 근무하는 등 분진작업에 종사하였던 자이다.</p><p>망인은 2018. 10. 31. 자택에서 사망하였다.</p></div>`);
    expect(parsed.tenureText).toBe('9년 6개월');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===623)).toBe(false);
  });

  it('extracts an imaging-confirmed disease series and an unknown certified cause of death',()=>{
    const imaging=parseArchiveDecisionHtml(`<div class="order"><h1>위원회 판단 및 결론</h1><p>영상의학자료 확인결과 전교통 뇌동맥류 파열에 의한 뇌실질뇌출혈 및 지주막하출혈이 확인된다.</p></div>`);
    const unknown=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>고인의 사망〔사망진단서상 사인: 미상〕은 업무상 질병에 따른 사망으로 인정되지 아니한다.</p></div>`);
    expect(imaging.diseaseProfile.diseaseName).toBe('전교통 뇌동맥류 파열에 의한 뇌실질뇌출혈 및 지주막하출혈');
    expect(unknown.diseaseProfile.diseaseName).toBe('사인미상');
  });

  it('does not treat elapsed time after physical therapy as tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>물리치료가 종결된 2019. 5. 31.부터 3개월이 지난 현 시점에도 우측 발목 관절이 굳어 있다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
  });

  it('does not turn insurance establishment or a reported business period into employee tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>이 사건 사업장의 산재보험 당연적용 시기는 종전 사업장의 보험관계 성립시기인 2009. 9. 10.이 되어야 한다는 주장이다.</p><p>보험관계성립신고서에는 사업의 형태가 기간이 정하여져 있는 사업(사업기간: 2013. 4. 15. ~ 2013. 8. 30.)으로 기재되어 있다.</p><p>소속 근로자는 2013. 4. 30. 작업 중 재해를 입었다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
  });

  it('keeps an earlier vessel stint as prior career when later workplace entries are stated',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 1년 정도 어선을 탔고, 2000. 4. 6. 회사에 입사하여 포장 업무를 하였으며, 현 소속사업장에는 2007. 1. 1.부터 근무하였다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:12,kind:'prior_employment',isPrimary:false})]));
  });

  it('does not use a payroll deposit interval as the employment period',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>재해근로자는 사업장 대표와 2014. 5월경 현지소장으로 구두 근로계약을 체결하였다. 2014. 11월부터 2015. 11월까지 급여명목의 금액이 정기적으로 입금되다가 이후에는 지상비에서 급여를 가져갔다.</p></div>`);
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===13&&candidate.searchEligible)).toBe(false);
  });

  it('prefers the same-day event and current entry over later procedural and historical dates',()=>{
    const sameDay=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2012. 8. 6. 일용직 근로자로 채용되었고, 같은 날 작업을 하던 중 당일 12:30경 마비증상으로 병원에 후송되어 뇌경색 진단을 받았다.</p><p>원고는 2012. 7. 23.경 다른 회사에 채용되어 근로를 제공한 이후 이 사건 상병 발병 전날인 2012. 8. 5.까지 약 1주일 동안 자택에서 휴식을 취하며 근로를 제공한 적이 없다.</p><p>원고는 2012. 8. 17. 요양급여를 신청하였다.</p><p>2012. 8. 24.자 심장초음파 검사에서 이상소견이 관찰되었다.</p></div>`);
    const historical=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 2007. 6. 28. 회사에 일용직 미장공으로 입사하여 2007. 6. 29.부터 사망시까지 근무하였다.</p><p>망인은 2007. 7. 1. 사망한 채 발견되었다.</p><p>망인은 2005. 6. 11.부터 2005. 6. 22.까지 다른 공사업체에서 근무한 바 있었다.</p></div>`);
    expect(sameDay.tenureText).toBe('1일');
    expect(sameDay.workProfile.tenureCandidates).toEqual([expect.objectContaining({text:'1일',kind:'current_employment',isPrimary:true})]);
    expect(historical.tenureText).toBe('4일');
    expect(historical.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:1,kind:'prior_employment',isPrimary:false})]));
    expect(historical.workProfile.tenureCandidates?.filter(candidate=>candidate.kind==='current_employment')).toEqual([expect.objectContaining({text:'4일',isPrimary:true})]);
    expect(historical.workProfile.tenureCandidates?.some(candidate=>candidate.evidence.some(evidence=>/자택에서\s*휴식|아무런\s*일을\s*하지/.test(evidence.quote)))).toBe(false);
  });

  it('uses a source-stated short current tenure instead of extending it through later treatment and death',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>청구인이 제출한 유족급여 및 장의비청구서의 재해근로자 사망원인 “Acute coronary syndrome”는 업무상질병으로 불인정한다.</p><h1>신청 내용</h1><p>재해근로자는 2018.04.18.부터 원청 현장에서 3일간 근무하였고, 2018.04.20. 철골에 나무목재를 피스로 고정시키는 작업을 하던 중 의식을 잃어 치료받다가 2018.05.10. 사망하였다.</p><h1>인정 사실</h1><p>재해근로자는 2018.04.18. 회사에 입사하여 원청 현장에서 3일간 철 구조물의 빈 공간에 나무 판넬을 고정하는 작업을 하였다.</p></div>`);
    expect(parsed.diseaseProfile.diseaseName).toBe('Acute coronary syndrome');
    expect(parsed).toMatchObject({occupation:'철골 목재 고정',tenureText:'3일',workProfile:{tenureMonths:1,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.text==='23일')).toBe(false);
  });

  it('separates a broad multi-company career from the exact current workplace tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2015. 4. 1. 주식회사 ○○의 근로자로 취업하여 제품포장 등 업무를 하던 중 2016. 11. 11. 출근하여 오후 업무 중 우측 편마비와 구음장애가 발생하였다.</p><p>원고는 2006년부터 여러 회사에 소속되어 근무하였고, 주식회사 ○○에 2015. 4. 1.부터 취업하여 제품라벨을 부착하고 제품박스를 뜯어 불량품을 선별한 후 재포장하고 스티커를 부착하여 보관장소에 적재하는 업무를 담당하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'제품 라벨부착·불량선별·재포장·적재',tenureText:'1년 7개월',workProfile:{tenureMonths:19,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.text==='9년 3개월')).toMatchObject({kind:'total_employment',isPrimary:false,searchEligible:false});
  });

  it('reads concise professional roles that are stated directly in employment narratives',()=>{
    const doctor=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 2013. 4. 1. △△의원에 입사한 의사로서 일반 환자 진료업무를 수행하였다.</p></div>`);
    const executive=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2007. 11. 12. 승강기 회사에 입사하여 전무이사로 근무하였다.</p></div>`);
    const taxi=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 2011. 9. 18. 입사하여 택시운전(외국인 상대)을 해 오던 중 2011. 10. 8. 두개내 출혈이 발생하였다.</p></div>`);
    const kitchen=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>망인은 2006. 10.경 이 사건 음식점에 주방 보조로 입사하였다.</p></div>`);
    expect(doctor.occupation).toBe('의사');expect(executive.occupation).toBe('전무이사');expect(taxi.occupation).toBe('택시운전기사');expect(kitchen.occupation).toBe('주방 보조');
  });

  it('uses confirmed worked days and investigated duties instead of later scan dates',()=>{
    const cement=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2018. 1. 3. 소속사업장에 일용직으로 입사하여 7일간 시멘트 포대를 옮겨 찢고 혼합기 입구에 붓는 작업을 수행하였다.</p><p>2018. 1. 11. 촬영한 MRI 소견상 재해일 이전의 손상으로 추정된다.</p></div>`);
    const concrete=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 52세 남성으로 사업장에는 2018. 7. 14.부터 콘크리트 타설공으로 근무하였고 근무형태는 일용이다.</p><p>담당업무는 콘크리트 타설공으로 조사되었다.</p><p>2018. 9. 19. 콘크리트 타설 작업 진행 후 잠시 쉬다가 쓰려진 상태로 발견되었다.</p></div>`);
    expect(cement).toMatchObject({occupation:'시멘트 포대 운반·혼합기 투입',tenureText:'7일'});
    expect(concrete).toMatchObject({occupation:'콘크리트 타설공',tenureText:'2개월'});
  });

  it('prefers a stated task-period duration and deduplicates repeated employment history',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2015. 7. 6. 제조업 생산직으로 입사하여 한약재 포장 작업에 종사하였다.</p><p>작업기간 : 2015년 7월 7일 ~ 2018년 3월 2일(2년 8개월)</p></div>`);
    expect(parsed).toMatchObject({occupation:'제조업 생산직',tenureText:'2년 8개월'});
    expect(parsed.workProfile.employmentHistory.filter(period=>period.startDate==='2015-07-07'&&period.endDate==='2018-03-02')).toHaveLength(1);
  });

  it('rejects disputed tenure and medical-table dates after a confirmed entry',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2015. 1. 29.부터 이 사건 회사에 상용직으로 입사하여 근무하여 왔다. 원고는 2013. 1월경부터 이 사건 회사에서 일용직으로 근무하였고 1년이 경과하였다고 주장하나, 그 시기부터 일용직으로 근무하였다는 점과 구체적인 업무를 알 수 있는 자료가 없다.</p><p>진료내역 16 2016. 10. 26. 사고, 추출 또는 국한성 치주병에 의한 치아상실 17 2016. 10. 26. 만성복합치주염</p></div>`,null,{decidedOn:null});
    expect(parsed.tenureText).toBeNull();
    expect((parsed.workProfile.tenureCandidates??[]).some(candidate=>candidate.months===12||candidate.months===20||candidate.months===45)).toBe(false);
  });

  it('keeps a decision-date fallback visible but excludes it from numeric tenure search',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2018. 1. 3. 회사에 입사하여 현재 근무하고 있다.</p></div>`,null,{decidedOn:'2020-01-03'});
    expect(parsed.tenureText).toBe('2년');
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.isPrimary)?.searchEligible).toBe(false);
  });

  it('sums confirmed role durations and excludes a larger rejected claim',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>피고는 객관적인 자료에 의하여 원고가 약 7년 3개월간 채탄 작업을, 약 8년 7개월간 토목 목수 작업을 하였다고 인정하였다. 원고는 토목 목수 작업에 종사한 기간이 약 17년이라고 주장하나, 원고가 위 8년 7개월을 초과하는 기간 동안 종사하였다고 인정할 별다른 객관적인 자료가 없으므로 위 주장은 받아들이기 어렵다.</p></div>`);
    expect(parsed.tenureText).toBe('15년 10개월');
    expect((parsed.workProfile.tenureCandidates??[]).some(candidate=>candidate.months===204)).toBe(false);
  });

  it('keeps insured history ranges despite a preceding work-hours line and prefers the incident employment',()=>{
    const insured=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 근무시간 : 1일 8시간, 주 5일</p><p>나. 입사 이전 근무이력<br/>○ 2019.6.11. ~ 2020.4.22. ㈜○○○○○/취부/4대보험(약10개월12일)</p></div>`);
    const incident=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 2008.7.30.∼2008.11.5. ㈜□□□□ / 경비업무 / 고용보험</p><p>원고는 2019.10.2. 현장에 채용되어 근무하다가 재해발생일인 2020.1.13. 재해를 당하였다.</p></div>`);
    expect(insured.tenureText).toBe('10개월');
    expect(incident.tenureText).toBe('3개월');
    expect(incident.workProfile.tenureEvidence[0]?.quote).toContain('2019.10.2.');
  });

  it('recovers concrete duties when a short occupation label is redacted or only names a department',()=>{
    const cases=[
      ['담당업무: ○○○○○. 작업공정은 GT 거치, 변형GT 복원, 메인 컨베어 타이어 적재 순이다.','타이어 거치·복원·적재·컨베이어 조치'],
      ['담당업무: 해당 사업장의 지소장으로 업무총괄, 개인정보보호 책임자, 마트점장 업무를 수행하였다.','지소장·사업장 업무총괄'],
      ['재해자는 2007년경부터 벌목공으로 일하고 있습니다.','벌목공'],
      ['재해자 1명만 근무하기 때문에 경비원으로서 업무와 수행방법을 확인하였다.','경비원'],
      ['담당업무: 상용엔진1부 내부1A파트. 신청인은 엔진1부 조립1과에서 오일클러와 엔진블럭 이동 업무를 수행하였다.','상용엔진 조립·부품 이동'],
      ['담당업무: 일반직원들의 근무시간외에 도난방지, 레카차로부터 사고차량 인수, 정비차량출고 및 수납, 순찰을 수행한다.','야간 경비·차량 인수·출고'],
      ['담당업무: 품질관리 업무는 없고 제품 이동 업무, 제품 납품 업무와 현장보조 업무를 수행한다.','제품 이동·납품·현장보조'],
      ['담당업무: 영업관리 차장으로 전체 매출, 수금관리, 마감업무와 거래처 응대를 수행한다.','영업관리 차장·매출·수금·마감'],
      ['담당업무: 생활용품 판매 사업장인 다이소에서 상품 입고 및 진열, 매장 정리와 청소를 수행한다.','생활용품 입고·진열·매장정리'],
      ['담당업무: ○○(주) 조립3부 하체2B반 내 자동차 조립작업(하체 조립 등)','자동차 조립(하체2B반)'],
      ['담당업무: 파견 사업장(○○○○○) 경비 및 쓰레기 분리','사업장 경비·쓰레기 분리'],
      ['근무기간 담당업무: 1991. 1. 1.～2018. 6. 19. 전기공사, 도면 및 견적, 현장관리 등 전반적인 업무를 수행함','전기공사·도면·견적·현장관리'],
      ['직종 또는 담당업무 : ○○○ 54-56호기 TU공정. 산자사생산팀 공정은 타이어코드용 원사생산의 전반적인 업무를 수행함.','타이어코드 원사생산 TU공정'],
      ['담당업무 : 재해자는 치위생사로 소속 사업장에 입사하여 불소이온도포, 스케일링, 치과 진료 어시스트 업무를 수행함','치위생사'],
      ['신청인은 약 11년간 자동차 정비소에서 도장작업을 수행한 분이다.','자동차 정비소 도장'],
      ['신청인은 입사하여 알루미늄 인발 업무 수행했으며 보빈을 교체하였다.','알루미늄 인발'],
      ['신청인은 입사하여 기계수리 수행했으며 기계점검 및 수리, 냉동기 냉매 보충을 담당하였다.','생산기계 점검·수리'],
      ['신청인은 물류담당으로 상병 진단일까지 박스 운반 및 정리업무를 수행하였다. 입사 이후 12년간 물류운송 및 8년간 상품진열업무를 하였다.','물류운송·상품진열'],
      ['신청인은 간호조무사로 근무하였다. 어르신 이동 업무와 배변 간호 업무를 수행하였다.','요양센터 간호조무사'],
      ['재해자는 현장소장으로 현장 공정 업무 전반을 총괄하였다.','건설현장 공정관리 현장소장'],
      ['망인은 공사현장에서 해체된 자재 정리정돈 등 거푸집 해체작업 보조업무를 수행하였다.','거푸집 해체 보조'],
      ['신청인은 아파트 신축공사 현장에서 폼을 해체하거나 벽체의 콘크리트를 정리하는 작업 및 청소작업을 수행하였다.','아파트 건설현장 해체·청소'],
      ['확인된 경력은 배관공(잡부/보조인력) 182일, 전기공사 보조 110일, 공무(용접공) 업무 3년이다.','배관공사 보통인부·보조'],
      ['평철 사다리 및 안전난간대 제작 업무 중 아크 용접기를 사용하였다. 과거 방화문과 문틀을 제작하고 설치하였다.','철구조물 용접·방화문 제작·설치'],
      ['신청인은 가로수 및 녹지대 전정, 제초, 사후관리작업을 수행하였다.','가로수·녹지대 전정·제초·사후관리'],
      ['고철 수집 판매업체에 입사하여 고철을 수집하는 업무를 하였다. 구조물 산소절단 후 고철 상차까지 수행하였다.','고철 수집·산소절단·상차'],
      ['기념관 내부 화장실, 전시실 청소, 외부 화단 정비 업무를 수행하였다.','기념관 청소·외부 화단정비'],
      ['업무내용은 주방업무 및 홀 지원이었다. 식재료 준비와 설거지를 주로 수행하였다.','음식점 주방·홀 지원'],
      ['담당업무는 창호(샷시)를 사업장에서 제작하여 현장에서 설치까지 하는 업무였다.','창호(샷시) 제작·설치'],
      ['산업용 히터 제조업에서 원재료인 파이프를 구매하여 공파이프 절단, 열선과 마그네슘가루 충진, 기계 압축, 밴딩, 용접, 그라인딩, 건조와 제품 조립 업무를 수행하였다.','산업용 히터 금속가공·용접·조립'],
      ['신청인은 2018.07.02. 일용직근로자로 냉난방기 설치기사로 근무하였고 여러 현장에서 설치작업을 하였다.','냉난방기 설치기사'],
      ['신청인은 공사현장 입사하여 대리석 시공업무를 수행한 것으로 확인된다.','대리석 시공'],
      ['신청인은 초등학교 급식실에서 음식 조리원으로 약 12년 10개월간 근무하였다.','초등학교 단체급식 조리'],
      ['객관적인 자료에서 약 12년 4개월간 조선소에서 사상공으로 근무하였다. 사상/그라인더 업무를 수행하였다.','조선소 사상·그라인더'],
      ['신청인은 약 22년 5개월간 절단작업, 사상작업, 청소작업에 종사한 것으로 확인된다. 블록의 절단 조각을 청소하고 징크도장을 하였다.','조선소 철판 절단·사상·블록 청소·징크도장'],
      ['직업력 검토에서 약 23년 동안 철근공을 하였고 철근 결속 작업을 수행하였다.','철근공'],
      ['신청인은 포장 및 침지작업 수행하다가 건설현장 일용직으로 잡부업무 수행하며 분진에 노출되었다.','식품 포장·침지·건설현장 잡부'],
      ['신청인은 기간제근로자로 방역업무를 수행하며 방역소독기를 들고 다니며 작업하였다.','방역'],
      ['고인은 공장 내 환경관련 업무와 포크레인 작업 등 회사의 전반적인 관리를 하였다.','공장 관리·환경·포크레인 작업'],
      ['재해근로자는 페이로더 기사로 적재장에서 모래를 차량에 상차하는 업무를 수행하였다.','페이로더 운전·모래 상차'],
      ['신청인은 골판지 및 종이용기제조업체에서 포장접착 및 벤딩, 2미터 높이로 적재하는 업무를 하였다.','골판지 포장접착·밴딩·적재'],
      ['신청인은 자동차 조립공장에서 범퍼 및 헤드램프 장착 등 라인공정에서 근무하였다.','자동차 범퍼·헤드램프 조립'],
      ['신청인은 수산물 도소매업체에서 어패류를 꺼내서 선별, 포장, 배송하는 업무를 하였다.','수산물 선별·포장·배송'],
      ['신청인은 소속 사업장에서 용접업무를 수행한 자이다.','용접'],
      ['신청인은 재활용품 선별정리 업무를 수행하였다.','재활용품 선별·정리'],
      ['경비업무 외 동 아파트에 배송되는 택배물품 수령 및 관리, 주차관리 업무와 재활용품 분리 및 정리 작업을 수행하였다.','아파트 경비·택배·주차·재활용품 관리'],
      ['담당업무 : 1톤 트럭을 운전하여 폐기물 쓰레기를 수거하고 트럭 위로 쓰레기를 던져 올리는 업무를 하였다.','1톤 트럭 운전·폐기물 수거·상차'],
      ['신청인은 배관 작업에 관련된 부수적인 작업으로 트레싱 작업을 수행하였다.','배관 트레이싱 보조'],
      ['신청인은 과자 포장 및 접착작업 후 소포장 제품을 창고에 적치하였다.','과자 포장·접착·재포장·적재'],
      ['신청인은 V/D 공정 작업을 수행하며 원사를 준비하여 크릴대에 권추하고 이형지 필름을 권취시킨 뒤 제품 확인 검사작업을 실시하였다.','신소재 V/D 공정·원사 세팅·제품 검사']
    ] as const;
    for(const [source,expected] of cases){const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${source}</p></div>`);expect(parsed.occupation,source).toBe(expected);}
  });

  it('prefers a confirmed school-meal career total while preserving the break-excluded exposure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 동 사업장에 2011.07.01. 입사하여 급식실에서 조리업무를 수행하였으며 입사이전 2006.04.03.부터 동일업무 수행하여 약 12년 10개월(방학 제외하면 약 9년) 초등학교 단체급식 조리업무를 수행한 이력이 확인된다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'초등학교 단체급식 조리',tenureText:'12년 10개월'});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===108)).toMatchObject({searchEligible:true,isPrimary:false});
  });

  it('prefers an objectively confirmed role duration over a union of calendar spans',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2018.03.17.~2018.06.23.까지 소나무 재선충작업을 하였고, 입사이전 객관적인 자료에서 2000.04~2017.07.까지 약 12년4월간 조선소에서 사상공으로, 1998.12.~2002.01.17.까지 약 1년8월은 건설회사에서 일용공으로 근무하였으며, 2018.10.02.~2018.10.08.동안은 운전 작업을 한 것으로 조사내용에서 확인된다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'조선소 사상·그라인더',tenureText:'12년 4개월'});
  });

  it('uses an explicitly confirmed combined activity career as the representative tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 과거직력으로 1989.03.20.~2008.02.28. 회사, 2012.12.04.~2015.01.16. 회사에서 근무하여 약 22년 5개월간 절단작업, 사상작업, 청소작업에 종사한 것으로 확인된다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'조선소 철판 절단·사상·블록 청소·징크도장',tenureText:'22년 5개월'});
  });

  it('extracts mixed month-date employment and a later confirmed reemployment period',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>재해근로자는 2018.12.07. 평상시와 동일하게 근무를 수행하고 휴식을 취하던 중에 왼쪽으로 힘이 빠지고 말이 어눌해지며 왼쪽 팔 다리 움직임의 제한이 왔다.</p><h1>인정 사실</h1><p>재해근로자는 2016.08.부터 2018.08.31.까지 페이로더 기사로 적재장에서 모래를 차량에 상차하는 업무 수행하다가 2018.10.22.부터 일용직으로 재취업하여 근무한 것으로 확인된다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'페이로더 운전·모래 상차',tenureText:'2년'});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===1&&candidate.searchEligible)).toBe(true);
    expect(parsed.workProfile.employmentHistory).toEqual(expect.arrayContaining([expect.objectContaining({startDate:'2016-08-01',endDate:'2018-08-31',durationMonths:24}),expect.objectContaining({startDate:'2018-10-22',endDate:'2018-12-07',durationMonths:1})]));
  });

  it('prefers a confirmed entry-stated current career over shorter task subperiods',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2010.05.24. 회사에 입사하여 8년 1개월간 자동차 조립공장에서 범퍼 및 헤드램프 장착 등 라인공정에서 근무하였고, 2012.09.16.부터 2014.02.28.까지 1년 5개월간 실내조립 작업을 수행하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'자동차 범퍼·헤드램프 조립',tenureText:'8년 1개월'});
  });

  it('prefers an objectively confirmed prior role career over a longer claimant statement',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 소속 사업장 입사 전 2009. 3. 4.부터 여러 사업장에서 약 7년 정도 용접업무를 수행한 것으로 확인되며, 신청인 진술은 약 20년 근무하였다고 한다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'용접',tenureText:'7년'});
  });

  it('uses an objectively confirmed related career after excluding unsupported periods',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 약 10년의 직력이 있다고 주장하나, 자영업 기간과 산재요양기간을 제외하고 객관적인 자료에서 확인되는 플랜트배관관련 경력은 약 6년이다.</p></div>`);
    expect(parsed.tenureText).toBe('6년');
  });

  it('connects a confirmed current-workplace start to the dated onset',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2018.04.10. 자동차 조립작업 중 어깨 통증이 발생하였다.</p><h1>인정 사실</h1><p>신청인은 현 사업장에는 1994.12.01.부터 근무하였으며 자동차 조립업무를 수행하였다.</p></div>`);
    expect(parsed.tenureText).toBe('23년 4개월');
    expect(parsed.workProfile.employmentHistory).toEqual(expect.arrayContaining([expect.objectContaining({startDate:'1994-12-01',endDate:'2018-04-10'})]));
  });

  it('reads an expert-assessed period with the Korean subject particle before 조금 넘는',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>진료기록 및 의학적 소견</h1><p>직업환경의학 전문의는 약 3개월이 조금 넘는 기간동안 케이블 포설 업무를 하였습니다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'케이블 포설',tenureText:'3개월'});
  });

  it('reads a tilde employment range followed by an appointment and role',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2013.12.02.~2014.09.22. 소속 사업장 입사하여 진료원장으로 근무하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'진료원장',tenureText:'9개월'});
  });

  it('prefers a committee-confirmed multi-employer long role career',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>위원회 판단 및 결론</h1><p>신청인은 여러 회사의 구내식당에서 조리원으로 30년 넘게 근무하였으며 반복적인 어깨부담 작업이 확인된다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'구내식당 조리원',tenureText:'30년 이상'});
  });

  it('prefers a confirmed employment range over a short business-trip workload window',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 상기 사업장에 2020. 4. 27. 채용되어 2020. 10. 7.까지 맨홀 제조 및 용접 보조 업무 수행한 것으로 확인된다.</p><p>근무내역 및 업무내용<br/>2020. 8. 30. ~ 2020. 9. 11. 현장 출장업무<br/>2020. 9. 13. ~ 2020. 9. 14. 현장 출장업무</p></div>`,null,{decidedOn:'2021-05-04'});
    expect(parsed).toMatchObject({occupation:'맨홀 제조·용접 보조',tenureText:'5개월'});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.text==='13일')).toBe(false);
  });

  it('uses objectively confirmed insured workdays and makes contradicted long-career claims non-searchable',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>재해자는 2007년경부터 벌목공으로 일하고 있습니다.</p><p>신청인은 고용보험 상 약 370일 정도 재선충 방제 작업을 수행한 것으로 확인된다.</p><h1>위원회 판단 및 결론</h1><p>신청인은 약 20년 6개월 간 근무하였다고 주장하나, 고용보험 등 근거 자료 상 약 370일 정도 작업을 수행한 것으로 확인된다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'벌목공',tenureText:'370일'});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===246)?.searchEligible).toBe(false);
  });

  it('connects an entry in recognized facts to an earlier application event instead of the decision date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2015. 7. 6. 빔설치 작업 도중 허리를 다쳐 상병을 진단받았다.</p><h1>인정 사실</h1><p>신청인은 2015. 6. 10. 공사현장에 입사하여 판넬설치공으로 작업하였다.</p></div>`,null,{decidedOn:'2017-09-18'});
    expect(parsed).toMatchObject({occupation:'판넬설치공',tenureText:'27일'});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.isPrimary)?.searchEligible).toBe(false);
  });

  it('prefers a stated entry-to-event duration and a current job over a prior subperiod',()=>{
    const stated=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>고용기간 : 2019.11.01. [입사일부터 발병일까지 약 1년 7개월]</p></div>`);
    const current=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2014. 11. 24. 회사에 입사하여 설비 운전 업무를 수행하였다. 2016. 10. 5. 설비 작업 중 통증이 발생하였다.</p><p>신청인은 입사 이전 2012. 9월부터 2014. 5월까지 1년 9개월간 건설현장에서 일용직으로 근무한 내역이 확인된다.</p></div>`);
    expect(stated.tenureText).toBe('1년 7개월');
    expect(current.tenureText).toBe('1년 10개월');
  });

  it('normalizes an expert-assessed approximate work tenure with the Korean 여년 form',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직업환경의학 전문의는 “상기인의 업무는 약 16여년 정도로 파악되며 반복업무가 수백회 반복됩니다.”라고 평가하였다.</p></div>`);
    expect(parsed.tenureText).toBe('16년');
  });

  it('keeps an explicitly ended employment range instead of a later-mentioned earlier diagnosis date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 2011. 1. 1.부터 2012. 1. 19.까지 ○○ 회사에서 생산직으로 근무하였다. 이후 확인된 진료기록에 따르면 2011. 7. 26. 고혈압 상병을 진단받았다.</p></div>`);
    expect(parsed.tenureText).toBe('1년');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===6)).toBe(false);
  });

  it('does not extend completed occupational careers to a much later disease diagnosis',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 1980. 5. 11.부터 1990. 1. 13.까지 ○○ 회사에서 채탄 업무에 종사하였고, 1991. 1. 9.부터 2004. 4. 30.까지 다른 회사에서 목수 업무에 종사하였다. 원고는 2020. 12. 1. 진폐증을 진단받았다.</p></div>`);
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===487)).toBe(false);
    expect(parsed.workProfile.employmentHistory.some(period=>period.endDate==='2020-12-01')).toBe(false);
  });

  it('uses an actual accident date instead of a later additional-condition approval date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 1988. 8. 6.경 ○○ 주식회사에 입사하여 그 무렵부터 운송차량 및 기계관련 조립 업무 등을 수행하였던 사람이다.</p><p>2021년 8월 13일 라인아웃 수정장 리프트에 머리를 부딪쳐서 뒤로 쓰러졌습니다.</p><p>피고는 2021. 10. 18. 흉터탈모증에 대하여 추가상병으로 승인하는 결정을 하였다.</p></div>`,null,{decidedOn:'2023-01-01'});
    expect(parsed.workProfile.employmentHistory.some(period=>period.endDate==='2021-08-13')).toBe(true);
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===398)).toBe(false);
  });

  it('does not use a dated job-change stress occurrence as the employment endpoint',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 1996. 9. 2. 회사에 입사하여 생산팀에서 근무하였다.</p><p>입사후 약 24년간 리와인더 업무를 수행하다가 재해발생3개월이내 직무변경에 따른 정신적 긴장이 큰 업무 - 2020. 2. 3. 카렌더 업무로 직무 변경되어 심리적 스트레스가 발생하였다.</p><p>2020. 4. 21. 자택에서 의식을 잃고 쓰러졌다.</p></div>`);
    expect(parsed.tenureText).toBe('24년');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===281)).toBe(false);
  });

  it('prefers the explicitly confirmed current-workplace total over an unrelated prior short job',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 과거 다른 회사에서 3개월간 사무 작업을 수행한 이력이 확인된다.</p><h1>위원회 판단 및 결론</h1><p>신청인은 상기 사업장에 1년 11개월간 근무하면서 마케터, 여행 매니저, 공간 매니저, 카페 매니저로 근무한 이력이 확인되는 점을 고려한다.</p></div>`);
    expect(parsed.tenureText).toBe('1년 11개월');
  });

  it('preserves a recurring annual employment duration as a searchable tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 2006년부터 산불진화대원으로 근무하였으나 매년 6개월 정도이고, 그 외 기간에는 다른 업무를 하지 않았다.</p></div>`);
    expect(parsed.tenureText).toBe('6개월');
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===6)?.searchEligible).toBe(true);
  });

  it('reads an approximate year-only employment range with its occupation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>소외2는 1973년경부터 1988년경까지 ○○광업소 등에서 채탄부 등으로 근무하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'채탄부',tenureText:'15년'});
  });

  it('reads a diagnosis-relative current tenure and keeps prior career-table ranges searchable',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>1. 근무시작: 2018.11.19. (진단일 기준 약 1년 2개월, 2020.01.09.까지 업무 후 결근)</p><p>7. 과거 직업력 : 회사명 / 근무기간 / 담당업무 / 작업내용<br/>가. ㈜○○ / 2004.08.27.~2010.03.31. / 제조업무 / 자동차 부품 제조<br/>나. ㈜□□ / 2010.10.25.~2010.12.19. / 배송업무 / 제품 배송</p></div>`);
    expect(parsed.tenureText).toBe('1년 2개월');
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===67)?.searchEligible).toBe(true);
    expect(parsed.workProfile.employmentHistory.find(period=>period.durationMonths===67)?.description).toBe('표 형식 근무이력: 제조업무');
  });

  it('does not merge comparison workers careers into the claimants total tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>생산라인 순회점검 업무의 경우 원고는 1991. 4.경부터 2007. 3.경까지 약 16년 동안 위 업무를 담당하였고, ○○○는 1979. 11.경부터 2019. 12.경까지 약 40년 1개월 동안 같은 업무를 담당하였으며, 품질관리 업무의 경우 원고는 2007. 4.경부터 2020. 12.경까지 약 13년 9개월 동안 위 업무를 담당하였고, ○○○는 2003. 9.경부터 2020. 12.경까지 약 17년 4개월 동안 같은 업무를 담당하였다.</p></div>`);
    expect(parsed.tenureText).toBe('29년 9개월');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===482)).toBe(false);
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===204||candidate.months===208)).toBe(false);
    expect(parsed.workProfile.employmentHistory.some(period=>period.startDate==='1979-11-01')).toBe(false);
  });

  it('does not add the same total career duration when it is restated as evidence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고는 총 34년간 광업소에서 근무하였고, 과거 채탄, 보갱 등을 포함한 34년간의 광업소 근무력을 고려하면 신청 상병과 업무 사이의 관련성이 인정된다.</p></div>`);
    expect(parsed.tenureText).toBe('34년');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===816)).toBe(false);
  });

  it('does not add a role subperiod to an already stated total career',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>원고는 1978. 10.부터 약 40년간 석탄광업소에서 채탄작업 4개월, 굴진작업 10년 1개월, 권양기운전원 2년 2개월, 기계수리원 7년 7개월, 공곡원 20년 5개월간 해당 업무를 수행하였음. 원고는 광업소에서 발병 전 20년 5개월간 공곡원으로 중량물 운반 작업을 장기간 수행함으로 인해 업무관련성이 인정됨.</p></div>`);
    expect(parsed.tenureText).toBe('40년');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===725)).toBe(false);
  });

  it('connects a labeled hire date to the case event and ignores a municipality inspection window',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>처분의 경위</h1><p>망인은 2014. 3. 13. 교대근무를 위하여 대기하던 중 갑자기 호흡곤란 증상을 느껴 병원으로 이송되었고 2014. 4. 23. 사망하였다.</p><h1>인정 사실</h1><p>입사일 : 2002. 8. 1.<br/>담당업무 : ○○ 시내버스 28번 노선 버스 운행</p><h1>이유</h1><p>망인은 시내버스 28번을 운행하는 운전자로 확인된다. 3월은 신학기 시작으로 이용객이 증가하였고 ○○시는 2014. 3. 3.부터 2014. 3. 10.까지 시내버스 시설 일제점검을 시행하여 평소보다 업무량이 증가하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'시내버스 28번 노선 운전',tenureText:'11년 7개월'});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.text==='8일')).toBe(false);
    expect(parsed.workProfile.employmentHistory.some(period=>period.startDate==='2014-03-03')).toBe(false);
  });

  it('does not treat medical examination date ranges after work history as employment',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1970. 2.경부터 1995. 9.경까지 사이에 여러 사업장에서 약 22년 동안 화약기사 작업 등을 수행하였다.</p><p>소음사업장 근무내역은 별지와 같다.</p><p>2) 1차 특별진찰 소견(○○병원, 2016. 5. 19. ~ 2016. 6. 28.) 순음청력검사</p><p>3) 2차 특별진찰 소견(○○병원, 2018. 3. 5. ~ 2018. 4. 23.) 순음청력검사</p><p>6) 신체감정결과(2022. 9. 22. ~ 2023. 2. 16.)</p></div>`);
    expect(parsed).toMatchObject({occupation:'화약기사',tenureText:'22년'});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===7)).toBe(false);
    expect(parsed.workProfile.employmentHistory.some(period=>period.startDate==='2016-05-19')).toBe(false);
  });

  it('reads officially confirmed task date ranges as employment with exact work evidence',()=>{
    const coal=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>가. 근로조건 및 수행업무</p><p>신청인은 상기 소속 사업장에서 1970.07.20.~1980.09.20.까지 채탄 및 굴진 등의 업무를 수행하였던 것으로 확인된다.</p></div>`);
    const transport=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 상기 소속 사업장에서 1970.02.01.~1994.04.25.까지 채탄, 굴진, 운반 등의 업무를 수행하였던 것으로 확인된다.</p></div>`);
    expect(coal).toMatchObject({occupation:'채탄·굴진',tenureText:'10년 2개월'});
    expect(coal.workProfile.tenureCandidates?.find(candidate=>candidate.months===122)?.searchEligible).toBe(true);
    expect(transport).toMatchObject({occupation:'채탄·굴진·운반',tenureText:'24년 2개월'});
  });

  it('reads an explicit entry-to-disease duration and confirmed burden-work career',()=>{
    const entry=parseArchiveDecisionHtml(`<div class="order"><h1>위원회 판단 및 결론</h1><p>입사 이후 상병이 발병하기까지의 기간이 1년 6개월 가량으로 짧고, 시설물 유지보수 작업을 수행하였다.</p></div>`);
    const burden=parseArchiveDecisionHtml(`<div class="order"><h1>위원회 판단 및 결론</h1><p>신청인은 자동차 부품을 조립하는 업무를 수행하였다. 이러한 신체부담작업에 약 14년 이상 종사해 온 점 등을 종합적으로 고려한다.</p></div>`);
    expect(entry.tenureText).toBe('1년 6개월');
    expect(burden).toMatchObject({occupation:'자동차 부품 조립',tenureText:'14년 이상'});
  });

  it('preserves each row of an official performed-duty table without losing its confirmed envelope',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>가. 근로조건 및 수행업무</p><p>신청인은 상기 소속 사업장에서 1986.02.19.~2008.07.31.까지 업무를 다음과 같이 수행하였던 것으로 확인된다.</p><p>- 1986.02.19.~1987.05.31. ○○-채탄부</p><p>- 1987.06.01.~1989.06.04. ○○-배관공</p><p>- 1989.06.05.~1992.11.30. ○○-채탄부</p><p>- 1992.12.01.~1994.03.31. ○○-기관차운전원</p><p>- 2008.05.10.~2008.07.31. ○○ 하청(○○○○)-권양기 운전 및 축전차 보조(탄운반)</p><p>나. 기타 확인사항</p></div>`);
    expect(parsed.tenureText).toBe('22년 5개월');
    expect(parsed.workProfile.employmentHistory.filter(period=>period.description?.startsWith('공식 표 형식 수행업무'))).toHaveLength(5);
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===269)?.searchEligible).toBe(true);
  });

  it('connects a start-only current job in recognized facts to the event in another section',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>재해자는 2018. 5. 3. 자택에서 사망한 채 발견되었다.</p><h1>인정 사실</h1><p>재해자는 만 50세 남성으로 1991. 9. 1.부터 ○○은행에서 근무하였고, 2018. 1. 1.부터 ○○지점에서 지점장 업무를 수행하였다.</p></div>`);
    expect(parsed.tenureText).toBe('26년 8개월');
    expect(parsed.workProfile.employmentHistory.some(period=>period.startDate==='1991-09-01'&&period.endDate==='2018-05-03')).toBe(true);
  });

  it('accepts spaced hire labels, OCR double dots and actual worked-day evidence',()=>{
    const longCareer=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2019. 10. 11. 작업 중 허리 통증이 발생하였다.</p><h1>인정 사실</h1><p>입 사 일 : 1995. 6. 1.</p><p>직 종 : 금형설비조작원</p></div>`);
    const typoDate=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>재해자는 2016. 8. 25. 운전석에서 의식이 없는 상태로 발견되어 사망하였다.</p><h1>인정 사실</h1><p>재해자는 2015. 6.. 8.에 ○○회사에 입사하여 레미콘 차량 운전업무를 수행하였다.</p></div>`);
    const actualDays=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>입 사 일 : 2019. 8. 29.</p><p>신청인은 고속도로 졸음쉼터 청소원으로 근무하였고 실제 근무일수는 17일에 불과하다.</p></div>`,null,{decidedOn:'2020-02-13'});
    expect(longCareer).toMatchObject({occupation:'금형설비조작원',tenureText:'24년 4개월'});
    expect(typoDate.tenureText).toBe('1년 2개월');
    expect(actualDays.tenureText).toBe('17일');
  });

  it('keeps exact current, same-work and expert-assessed career durations searchable',()=>{
    const current=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>현업무 수행기간 : 2006.10.23.~2017.09.01.</p><p>사. 직력<br/>- 2006.10.23.~ 현재 현 소속사업장 / 방문 요양보호사</p></div>`,null,{decidedOn:'2017-11-02'});
    const sameWork=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>입사 이전에 2008년부터 현재 수행하는 업무와 동일한 업무를 수행하였으며, 동일 업무 경력은 약 11년으로 조사되었다.</p></div>`);
    const expert=parseArchiveDecisionHtml(`<div class="order"><h1>위원회 판단 및 결론</h1><p>작업강도나 업무량이 과중하다 보기 어렵고 근무경력 또한 2년여로서 부하누적을 고려할 수준은 아닌 것으로 판단됩니다.</p></div>`);
    const toDisease=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 생산직으로 입사하여 제품 박스 운반 등의 작업을 발병일까지 약 1년간 수행하였다.</p></div>`);
    expect(current.tenureText).toBe('10년 10개월');
    expect(sameWork.tenureText).toBe('11년');
    expect(expert.tenureText).toBe('2년');
    expect(toDisease.tenureText).toBe('1년');
  });

  it('recovers remaining concrete duties from cumulative disease-decision wording',()=>{
    const cases=[
      ['신청인은 업무수행 중 무릎 통증으로 진단받았으며 미장공으로 근무하면서 신청 상병이 발생하였으므로 업무상 질병으로 인정되어야 한다고 주장한다.','미장공'],
      ['직책 및 담당업무: 대리[생산팀 PM7파트(신문용지, 27만5천톤)] 기존 리와인더 업무수행 후 카렌더 업무로 직무 변경','신문용지 생산(PM7·리와인더·카렌더)'],
      ['담당 업무: 진액 제조 등 업무를 담당하고 있으며, 주로 생산하는 제품은 천마진액이나 석류, 양파, 양배추진액 등이다.','진액 제조'],
      ['신청인은 과거 미장업무를 1985년부터 1998년까지 하였고, 다른 사업장에서 근무한 후 2001년 말부터 다시 미장공으로 근무했다고 진술하였다.','미장공'],
      ['담당업무 : 관리이사, 설계, 입찰분석, 원가계산, 현장소장까지 모든 업무를 수행','관리이사·설계·입찰·원가·현장소장'],
      ['신청인은 약 8개월간 마케터, 약 6개월간 여행 매니저, 약 3개월간 공간 매니저, 약 4개월간 카페 매니저로 근무한 이력이 확인된다.','마케터·여행·공간·카페 매니저'],
      ['신청인은 단순 노무직으로 채용되어 옥외폐인트 방수공사현장에서 일용직으로 근무한 것으로 확인된다.','옥외페인트 방수공사 현장 일용직'],
      ['담당업무 : ○○ 시내버스 28번 노선 생략 버스 운행','시내버스 28번 노선 운전'],
      ['직종 : 25t 화물차 운전원','25톤 화물차 운전원'],
      ['담당업무: 고인은 밧데리 제조공정 중 완성포장 공정 스티커 자동 부착기 조작 및 제품 외관 검사 등의 업무를 담당하였음.','배터리 완성포장·자동부착기 조작·외관검사'],
      ['담당업무: 제조공장의 라인을 돌아다니면서 품질관리를 하는 업무등의 사무관련 업무','제조공장 품질관리·사무'],
      ['담당업무 : 3-2파트 성형업무/작업기간 : 입사일(1989.09.07.-현재,29년)','성형업무(3-2파트)'],
      ['신청인은 1996년부터 신청상병의 진단일까지 장기간 선박도장공으로서 업무를 수행하였다.','선박도장공'],
      ['직위 : 곡직 직장(팀장) 담당업무 : 곡직 직장으로 곡직업무를 직접 수행하지는 않고, 곡직팀 인원 및 작업관리 등을 하였고, 선주가 파견한 검사관의 선박 검사업무시 검사관을 수행하였다.','곡직팀 작업관리·선박검사 대응'],
      ['담당업무 : 기존에 기름으로 되어있는 건물을 LPG 가스 건물로 교체하는 업무 또는 신규로 LPG 가스 취급 건물을 설계할 때 가스 설비 업무 수행, 스케치 업무와 도면 설계 및 견적 산출, 공사 관리·감독을 수행하였다.','LPG 가스설비 설계·견적·공사관리'],
      ['신청인은 1988년 (주)○○에 입사이래 2009년 퇴사할 때까지 비료포대를 생산하는 공장에서 근무하면서 유기용제를 취급한 사실이 확인된다.','비료포대 생산·유기용제 취급'],
      ['주된업무 : 어선종합상황정보로 출어선 안전지도를 목적으로 어선의 동태파악 및 위치측정, 월선, 피랍 등 사고 예방지도 및 조난, 구조통신업무를 수행한다.','어선 안전지도·상황관제·구조통신'],
      ['신청인은 소속사업장에서 주방업무(주된 업무 : 면 삶기)를 수행하였다.','주방 면 삶기'],
      ['담당업무 : 상차파트 현장관리업무로 컨베이어 벨트 사이를 뛰어 넘어가고 현장에서 상차가 밀리는 직원들 지원해주고 관리하는 업무를 수행함.','상차 현장관리·상차 지원'],
      ['원고는 약 22년 동안 화약기사 작업 등을 수행하면서 연속된 소음에 노출되었다.','화약기사'],
      ['신체부담 업무 내용 1) 아파트 시설관리 - 각종 시설 수리업무 2) 전지작업 - 향나무와 기타 나무 조경을 관리함.','아파트 시설관리·조경 전지'],
      ['신청인은 생산된 제품을 포장하고 상·하차하는 업무를 수행하였다. 포장 기계를 셋팅하고 모니터링하며 제품 적재 완료시 지게차를 이용하여 제품을 이동하였다.','제품 포장·상하차·기계 모니터링·지게차 운전'],
      ['신청인은 9년 7개월간 굴진(7년 7개월) 및 권양(갱내, 2년) 작업을 하였다고 판단된다.','굴진·권양공'],
      ['신청인은 시내버스 운전 중 갑작스러운 기침으로 인하여 가드레일과 충돌하였다.','시내버스 운전기사'],
      ['신청인은 1년 8개월의 건물외벽청소 업무를 수행하였다.','건물 외벽청소'],
      ['신청인은 소속 사업장에서 진단일 기준 약 8년가량 제품 및 드럼 포장, 자동화 포장 업무를 수행하였다.','제품·드럼 포장'],
      ['신청인은 방수공사 바닥청소, 본드접착, 자재운반 업무를 수행하였다.','방수공사 바닥청소·본드접착·자재운반'],
      ['담당업무 : 제품의 금속표면 처리 작업을 하며, 유산동 수조에서 랙킹 건짐 후 수세 작업을 수행한다.','금속표면 처리·랙킹·세척'],
      ['1일 업무내용 - 08:30 중식 전처리, 09:50 중식조리, 11:30 중식배식, 12:30 중식설거지','급식 조리·배식·설거지']
    ] as const;
    for(const [source,expected] of cases){const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${source}</p></div>`);expect(parsed.occupation,source).toBe(expected);}
  });

  it('normalizes detailed labeled duties that do not use a conventional occupation suffix',()=>{
    const cases=[
      ['담당업무 : 자동차 전선 제조 업무로 작업지침서를 표준으로 송출기에 선재 장착 후 압출기에 재료를 투입하여 완제품을 생산하고 적재한다.','자동차 전선 제조·압출기 조작·완제품 적재'],
      ['담당업무 : 프런트 커버, 플로어 언더커버 등 의장부 샤시라인 업무와 공구교환, 칩제거, 자주검사 등 엔진 1부 업무를 수행함.','자동차 샤시·엔진 가공 및 검사'],
      ['담당 업무 : 주업무는 원료박스 입출고 업무, 작업량에 따라 원료해체 및 제품 포장 지원업무도 담당','원료박스 입출고·원료해체·제품 포장'],
      ['담당업무: 국가건강검진 접수/예약상담/채혈/검사/결과입력, 공단 청구. 신청인은 임상병리사로 근무하였다.','건강검진센터 임상병리사'],
      ['담당업무: ○○원 산수화, 민화전공에서 채색화 실기 담당. 직위는 객원교수이다.','채색화 실기 객원교수'],
      ['담당업무: 2압출 산세장 산세작업','산세작업'],
      ['담당업무: 생산1팀 관리직으로 사무실 근무 및 작업 현장을 방문하여 생산 진행 사항 지시 감독 및 생산 공정 개선 업무 수행','생산관리직'],
      ['담당업무: 1톤 차량을 이용하여 간판 배송 업무','간판 배송기사'],
      ['담당업무: 외주절단 부품을 용접 및 제관하여 가공부서에 인수, 인계','용접·제관'],
      ['담당업무 : 스프링클러 담당자로 골프장 18홀의 잔디 관리를 위해 스프링클러 관에 호수를 연결하여 살수 작업을 함','골프장 스프링클러·잔디관리'],
      ['담당업무 : ○○(주)○○내 모든 공정의 센서 점검, 청소, 정비 및 해체, 설치 업무','산업설비 센서 점검·청소·정비·설치'],
      ['담당업무 : 사업장내에서 입고되는 부원료 차량에서 합금철 샘플링 진행후 시험을 진행 하는 업무','합금철 샘플링·시험'],
      ['담당 업무 : 5톤 집게차 운전','5톤 집게차 운전'],
      ['담당업무 : (이하 주소 생략) 도매시장 내 야채류 상하차, 운송','야채류 상하차·운송'],
      ['담당 업무 : 25톤 트럭 정비','25톤 트럭 정비'],
      ['담당업무 : 2개 부문 총괄, 1개 팀 팀장 겸임','부문 총괄·팀장'],
      ['담당 업무 : (사업명 생략) 현장 석공일','현장 석공'],
      ['담당 업무 : (이하 주소 생략) 관내 도로유지 보수공사 업무를 수행','도로유지·보수공사'],
      ['담당업무: (□□□)상차 &rarr; 운전 &rarr; (△△△)하차','상차·운전·하차'],
      ['담당업무 : (발전소) 보온재, 철판 보수 및 교체 작업','발전소 보온재·철판 보수 및 교체'],
      ['담당업무: 김밥을 절단하는 업무','김밥 절단'],
      ['담당업무: 일반 및 등기 우편물을 배송하는 업무','일반·등기 우편물 배송'],
      ['담당업무: ○○ 항공등화시설 유지, 관리','항공등화시설 유지관리'],
      ['담당업무: 출하검사부서에서 현미경으로 제품을 검사하고 성적서를 입력하는 업무를 수행','현미경 제품검사·성적서 입력'],
      ['담당업무: (이하 주소 생략) 내 경비직으로 근무함.','경비직'],
      ['담당업무 : ○○○○ 내 주방의 면장으로 업무수행','주방 면장'],
      ['담당업무 : ○○○○○(주) (사업명 생략)에 투입되어 안전시설물설치 작업 수행함','안전시설물 설치'],
      ['담당업무 : ○○○○○ 입출고, ICQA 및 기타 관리자의 지시 업무','입출고·ICQA'],
      ['담당업무 : 100톤 크레인 기사','100톤 크레인 기사'],
      ['담당업무 : (이하 주소 생략) 소재 (주)○○ 경비업무 (방문객 확인, 안내 및 순찰업무)','방문객 안내·경비·순찰'],
      ['담당업무: ○○ (사업명 생략) 현장 주간경비원 이자 경비대장으로서 현장 경비 업무 및 경비원들의 근태관리 등 인원관리','현장 주간경비·경비원 근태관리'],
      ['담당업무 : 임상병리 업무, 간호조무사 업무','임상병리·간호조무 업무'],
      ['담당업무 : 주방설비 납품 후 설치하는 업무 수행함.','주방설비 납품·설치'],
      ['담당업무 : 물류작업 수행하였음','물류작업'],
      ['담당업무 : ○○은 두부를 제조하여 포장 판매하는 회사로 신청인은 제조라인에서 두부 틀을 운반하는 업무를 수행하였음','두부 제조·틀 운반'],
      ['담당업무: 1호기 조관 롤 교환, 파이프 교정, 철판 용접 연결 등','조관 롤 교환·파이프 교정·철판 용접'],
      ['담당업무: ○○○은 아파트 내부의 어린이집으로 신청인은 0세반(생후 6~12개월) 담당으로 업무를 수행함. 0세반 아이는 총 6명임.','0세반 영아보육'],
      ['신청인은 현 사업장에 입사한 이후 기계장비 설치 및 정비원으로 업무를 수행하였다.','기계장비 설치·정비원'],
      ['담당업무 : [현재작업] 계단오르내림작업 - 현장점검작업, [과거작업] 배관가스점검 - 배관점검작업','현장·배관가스 점검'],
      ['담당업무 : 생산 결과물을 검토, 분석하여 분석한 마감 자료를 매월 메일로 보고 및 법인장 대리 위임받아 행정업무 함.','생산결과 분석·보고·행정업무'],
      ['담당업무 : 아노다이징 Wet Room 공정에서 제품 건, 습식 세정을 주업무로 하고 있으며 대차에 상, 하차 업무를 부수적으로 하고 있음.','아노다이징 제품 세정·상하차'],
      ['담당업무 : (아파트) 경비업무 및 주변청소, 택배수령알림, 재활용품분리수거, 주차통제, 출입자 확인 등의 부수적인 업무','아파트 경비·청소·택배·분리수거·주차관리'],
      ['담당업무: 공사 설비를 설치하고자 계장공 일용직으로 채용','계장공 일용직'],
      ['담당업무 : 아파트 정문경비 업무를 수행하였음.','아파트 정문경비'],
      ['담당업무 : 집진기, 송풍기, 철구조물 등을 제조하는 업체로 신청인은 일용직으로 제관용접을 수행하였음.','집진기·송풍기·철구조물 제관용접'],
      ['담당업무 : 입사 이후 2019. 6. 30.까지 금속 절단, 조립, 가공 등을 하였으나 2019. 7. 1.부터 물류동에서 완제품 출하작업을 담당함','금속 절단·조립·가공 및 완제품 출하'],
      ['담당업무 : 건설, 건축, 토목, 시공업체로 신청인은 주로 소규모 주택에 인테리어를 담당하여 업무를 수행하였음.','주택 인테리어'],
      ['담당업무 : 중학교 급식실 조리사로서 밥조, 국조, 주메뉴, 부메뉴 업무를 수행','중학교 급식실 조리사'],
      ['담당업무 : ○○○○○(주) ○○○○○/홀 서빙','홀서빙'],
      ['담당업무 : 1압출O/P(Operator)','1압출 오퍼레이터'],
      ['담당업무 : 경계석을 설치하는 업무를 수행','경계석 설치'],
      ['담당업무 : ○○(주)○○ 조립3부 하체2B반【자동차조립】','자동차 조립(하체2B반)'],
      ['주된 업무 : 관리소 내 기전실 직원으로 단지내 공용부분의 유지보수를 맡고 있으며, 입주 세대의 생활 불편사항(수도, 보일러, 전기시설 등)에 대하여 점검 및 수리업무 수행하였음.','아파트 시설 유지보수·점검'],
      ['직종 및 담당업무 : ○○○○○(주) / ○○ R&D 정보화팀 (신기술추진) 차장','R&D 정보화팀 신기술추진 차장'],
      ['담당업무 : ○○○(44인승 차량) 운전','44인승 차량 운전'],
      ['직종 및 담당업무 : ○○시 및 □□시 일대 인터넷기기 관련 설치 등의 업무이외에도 사무실에서 전산관리, 자재관리, 사무관리 등의 업무와 전반적인 관리 업무도 병행하였음.','인터넷기기 설치·전산·자재·사무관리'],
      ['담당업무 : 사업주는 프로그램 작업과 세팅, 고인은 직접 알루미늄 부품을 머시닝 센터에 넣고 작업 후에 빼는 작업을 주로 함','머시닝센터 알루미늄 부품 투입·배출'],
      ['직종 및 담당업무 : ㈜○○에서 ○○○ 버스를 운행담당','버스 운전'],
      ['담당업무 : 수로관 및 통신관 매설업체의 현장 작업자로 주요한 작업은 로드 및 확공기 연결 작업, 벤토라이트 투입 작업 및 융착 작업으로 구성됨.','지중관 매설·로드·확공·융착'],
      ['담당업무 : 프레스생산팀 물류과 소속으로 디젤 지게차로 판넬을 운송하는 업무 수행.','디젤 지게차 판넬 운송'],
      ['담당업무 : 록크인너 서열, 록크아우트 서열, 실럼버파이브 서열, 이앤드 판넬 서열 작업','자동차 부품 서열 작업'],
      ['담당업무 : 현장 직영반장으로 일용근로자들의 업무분장 및 작업지시, 그리고 자재운반 작업 수행.','현장 직영반장·자재운반'],
      ['담당업무 : 사옥 내 스넥코너에서 분식 조리, 판매, 청소 업무 등 수행.','분식 조리·판매·청소'],
      ['담당업무 : 경비업무, 시설관리 및 사용자가 지시하는 업무 일체 포함','경비·시설관리'],
      ['담당업무 : 상품 진열로 10kg 이상 중량물 취급함.','상품 진열·중량물 취급'],
      ['담당업무 : ○○(주)○○ 조립3부 조립2B반【자동차조립】','자동차 조립(조립2B반)'],
      ['담당업무 : 알루미늄 샷시 엮어서 고정하는 업무 수행','알루미늄 샷시 조립·고정'],
      ['담당업무 : 황토침대제작 공정에서 황토판재를 가공하는 업무','황토침대 판재 가공'],
      ['담당업무 : 금형관리, 생산설비 및 장비 점검관리, 현장 작업 인원관리, 작업환경 및 안전관리','금형·생산설비·인원·안전관리'],
      ['담당업무 : 산소를 관리하는 업무로 시신을 매장하고 묘소를 파서 개장, 잔디 입히기, 축대쌓기, 벌초 업무임.','묘지 매장·개장·잔디·축대·벌초'],
      ['직종 및 담당업무 : 엔지니어링사업부 이사로 팀원이 수행중인 프로젝트를 관리하고 자동제어시스템 프로그램을 설계, 개발함.','엔지니어링 프로젝트관리·자동제어 프로그램 설계개발'],
      ['담당업무 : 물류창고에서 지게차 운행 및 파레트에 냉동 수산물을 적재하고 냉동차에 상차','지게차 입출고·냉동수산물 적재·상차'],
      ['담당업무 : FPC제조파트','FPC 제조'],
      ['담당업무 : 건물경비, 12층 건물 내 전체 주차대행 및 관리','건물경비·주차대행관리'],
      ['담당업무 : ○○아파트 경비업무(약 5,000세대)','아파트 경비'],
      ['담당업무 : ○○(주)○○ 조립2부 의장2B반【자동차부품조립】','자동차 부품 조립(의장2B반)'],
      ['담당업무: 민간사업장 폐수처리장 계약수주 및 재계약업무 총괄, 수주전략 수립 및 기획','폐수처리 사업수주·재계약·전략기획'],
      ['담당업무 : 고장 난 모터를 받아 작업장에서 모터를 분해하여 수리한 뒤 다시 거래처로 보내는 일을 수행함.','모터 분해·수리'],
      ['담당업무 : 거래처 약국을 돌면서 의약품 주문, 의약품 반품처리 업무, 의약품 대금 수금업무, 제약회사 제품 프로모션 진행','의약품 주문·반품·수금·프로모션'],
      ['담당업무 : 14톤 장축 카고트럭 차량 운전','14톤 카고트럭 운전'],
      ['담당 업무 : 작업환경 측정','작업환경 측정'],
      ['담당업무 : 요식업체의 홀 서비스 담당자로 수행업무는 고기 굽기 및 자르기 작업, 설거지 작업 및 운반 작업','홀서비스·고기굽기·설거지·운반'],
      ['직책 : ○○ 차고지 관리소장','차고지 관리소장'],
      ['담당업무 : 구간을 도보로 하천 환경미화(쓰레기 줍기, 오염물질 제거)를 수행','하천 환경미화·조장'],
      ['담당업무: 생활폐기물 수집운반 상차원으로 종량제 봉투와 재활용, 대형폐기물, 연탄재를 수거하는 업무','생활폐기물 수집·운반·상차'],
      ['담당업무 : 2인 1조로 OLED TV 운반','OLED TV 운반'],
      ['담당업무 : 초기에는 가구도색이 주 업무, 이후 침대 조립 및 배달 담당함','가구도색·침대 조립·배달'],
      ['담당업무 : 약 5,000두의 양돈 사육작업을 하며 돼지를 돌보고 사료를 운반','양돈 사육·사료운반'],
      ['담당업무 : 반도체 3라인에서 디퓨전, 습식에칭, 더미웨이퍼 식각 업무를 담당','반도체 디퓨전·습식에칭·웨이퍼 식각'],
      ['직종 및 담당업무 : 영업부 소속으로 식자재납품, 18.1월부터는 다른 회사로 납품 장소 변경','식자재 영업·납품'],
      ['담당업무 : 라인공정을 통해 제작되는 네트편조 생산을 담당','네트 편조 생산'],
      ['담당 업무 : 식음, 숙박팀에 배속되어 주방보조 및 청소 등 정리정돈','주방보조·청소'],
      ['담당업무 : 냉동기기 견적, 쿨러납품, 냉동기 시운전, 냉매분배기 교체 등 A/S, 승인도 작성','냉동기 견적·납품·시운전·A/S·도면작성'],
      ['담당업무 : 베이커리 파트에서 빵 포장, 매장 진열 및 시식 행사 진행','베이커리 포장·진열·시식행사'],
      ['담당업무 : 출하팀 일용직근로자','출하팀 일용근로자'],
      ['담당업무 : 57파이 A/L봉 운반 및 절단','57파이 알루미늄봉 운반·절단'],
      ['담당업무 : 조립1부 의장12직장 조립업무','자동차 의장 조립(의장12직장)'],
      ['담당업무 : ○○○○○팀 ○○○○○파트. 중소형 사업부 재료충진실에서 crucible을 투입단에 장착하였다.','재료 충진·크루서블 운반'],
      ['직종 : ♤♤♤♤♤. 잠수 준비 작업 후 제토, 탐사, 시굴, 발굴 작업을 수행하였다.','수중문화재 잠수·탐사·발굴'],
      ['담당업무: ♧♧♧♧♧. 벨트부착작업, 트레드 부착작업, 숄더 조인트 부착작업을 수행하였다.','타이어 벨트·트레드·숄더 부착'],
      ['담당 업무 : ♧♧♧♧♧. 캠샤프트라인(용해공정)에서 합금철 계량 및 장입 후 출탕하였다.','전기로 용해·합금철 투입·출탕'],
      ['담당업무: ○○○○. 장제, 치료작업, 끌기작업(운동), 마분청소작업을 수행하였다.','경주마 장제·치료·운동·마방청소'],
      ['담당업무 : □□□□□. 말을 끌고 다니면서 운동을 하고 조마삭 작업과 발주연습을 수행하였다.','경주마 운동·조마삭·발주훈련'],
      ['담당업무 : ○○시 ○○○○○. 혁신교육지구 추진단 운영지원 및 혁신교육지구 운영 전반 관리업무를 수행하였다.','혁신교육센터 운영관리'],
      ['담당업무: 제조파트. 청구인 소속: 제조파트(조립, 생산). 철골 구조물의 부품을 조립하고 프레스 작업으로 케이블 트레이 제작.','철골부품 조립·프레스·케이블트레이 제작']
    ] as const;
    for(const [source,expected] of cases){const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${source}</p></div>`);expect(parsed.occupation,source).toBe(expected);}
  });

  it('preserves concrete duties around treatment-period exclusions and public environment work',()=>{
    const cases=[
      ['직업력: 2006.01.01.~2019.12.28. ○○○○○㈜/자동차 정비','자동차 정비'],
      ['신청인은 ㈜○○에서 자동차정비원으로 약 7년간 근무하면서 무거운 부품 교체 작업을 하였다.','자동차정비원'],
      ['신청인은 선박도장 업무를 수행하였다.','선박도장'],
      ['신청인은 난방 보온공으로 근무하였다.','난방 보온공'],
      ['담당 업무는 기계설치 및 시운전 작업이다.','기계 설치·시운전'],
      ['약 31년 4개월(산재요양기간 제외)간 지게차 운전, 크레인 운전 및 유지·보수·정비 업무를 수행하였다.','지게차·크레인 운전 및 유지·보수·정비'],
      ['약 28년 2개월(산재요양기간 제외)간 압출기 조작원으로서 압출기 조작, 포장, 불량원단 제거, 지게차 운전 업무를 수행하였다.','압출기 조작·포장·불량원단 제거·지게차 운전'],
      ['약 36년 2개월(산재요양기간 제외)간 의장 용접 업무를 수행한 이력이 확인된다.','의장 용접'],
      ['약 28년 4개월(산재요양기간 제외)간 트림 조립 업무를 수행하였다.','트림 조립'],
      ['도로변 잡초 제거와 쓰레기 줍기 등 환경 정비 업무를 수행하였다.','도로변 잡초제거·쓰레기 수거·환경정비'],
      ['해안변 환경 정비를 하며 쓰레기, 부표 및 갈대를 수거하였다.','해안변 환경정비·쓰레기·부표·갈대 수거'],
      ['관내 실내 및 실외 방역활동을 담당하였다.','실내·실외 방역']
    ] as const;
    for(const [source,expected] of cases){const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${source}</p></div>`);expect(parsed.occupation,source).toBe(expected);}
  });

  it('normalizes long labeled duties and masked-role records from their concrete work',()=>{
    const cases=[
      ['담당업무 : 재해자는 영업기획팀 과장으로 입사하였고 이후 영업팀 과장의 직책으로 근무함.','영업기획·영업팀 과장'],
      ['담당업무 : 양식장에서 해산물 출하작업 및 채롱망 등을 정리하는 업무','양식장 해산물 출하·채롱망 정리'],
      ['담당업무 : 25톤 카고 크레인 운전 및 사료 납품','25톤 카고크레인 운전·사료 납품'],
      ['담당업무 : 상품주문 결재, 배달보조, 상품검수, 매장관리, 본점회의 참석','마트 점장·상품주문·배달·검수·매장관리'],
      ['담당업무 : 2020.07.09.~2020.08.09.(1개월), 매장 상품진열','매장 상품진열'],
      ['담당업무 : 신규 공사현장을 방문하여 계약을 추진하고 판매 후 수금 업무, 아파트 대량 물량 타설시 현장 관리 업무를 수행함.','건설자재 영업·수금·현장관리'],
      ['담당업무 : 신청인은 입사이후 제관업무 및 현장공정관리와 협력사 관련 업무를 수행하였음.','제관·현장공정·협력사 관리'],
      ['담당업무 : 하자리스트를 전달받아 하자보수 처리 작업 후 담당 관리자에게 완료여부를 보고하는 업무','아파트 하자보수·완료보고'],
      ['현 소속사업장에서 약 3개월간 보온, 함석 제조 설치 작업을 수행하였다.','보온·함석 제조·설치'],
      ['건설공사현장에서 2018.10.02.부터 철골공으로 H-Beam 설치업무를 수행하였다.','철골공·H빔 설치'],
      ['약 6개월간 조리(회 담당 주방장) 업무를 수행하였다.','회 담당 주방장'],
      ['약 11년 10개월간 내화물 보수 업무(직책: 현장반장)를 수행하였다.','내화물 보수 현장반장']
    ] as const;
    for(const [source,expected] of cases){const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${source}</p></div>`);expect(parsed.occupation,source).toBe(expected);}
  });

  it('derives a searchable occupation when the official label is masked but duties are concrete',()=>{
    const cases=[
      ['담당업무: ○○○○. 골프장 및 경마장운영업 사업장에서 경주로에서 마필을 훈련한다.','경주마 훈련·관리'],
      ['담당업무: ○○○. 마방청소, 말먹이주기, 놀이운동을 수행한다.','경주마 마방청소·먹이주기'],
      ['담당업무: ○○○. 말 끌기 운동과 마분 수거 및 마방 평탄 작업을 수행한다.','경주마 운동·마방청소'],
      ['작업공정은 유로폼운반 후 형틀조립설치와 해체 순서이다.','형틀목공'],
      ['고인은 객실 정리정돈, 청소 등의 객실관리업무를 수행하였다.','숙박시설 객실관리·청소'],
      ['어린이 하굣길 범죄 예방을 위한 순찰활동 및 교통정리를 수행하였다.','어린이 하굣길 순찰·교통안전'],
      ['건물관리, 청소와 35인승 셔틀버스 운전 및 차량관리를 담당하였다.','건물관리·청소·셔틀버스 운전'],
      ['숙박 고객 접수업무와 온라인 예약 접수 및 관리 업무를 수행하였다.','숙박시설 고객접수·예약관리'],
      ['환자 뺨 젖히기 작업을 수행하고 임시치아 제작을 보조하였다.','치과 진료보조·임시치아 제작'],
      ['5세반 수업보조, 청소, 간식 배식 지원, 승하차 지원과 통합보육을 담당하였다.','유치원 수업·배식·통합보육 보조'],
      ['포트홀 보수, 도로측구 및 배수로 준설보수, 경계석 보수를 수행하였다.','도로 유지·보수'],
      ['고인은 형틀목공으로 형틀의 설치 및 해체 업무와 형틀 운반 업무를 담당하였다.','형틀목공']
      ,['경주로 기승조교, 고삐잡고 이동, 몸통 닦기와 마분수거 업무를 수행하였다.','경주마 기승조교·마방관리']
      ,['신청인은 2009년 ○○○○○ 의사로 입사하여 수술실에서 근무하였다.','의사']
      ,['신청인은 용접 및 자재수불관리 업무를 수행하다 퇴직하였다.','용접·자재수불관리']
      ,['현 소속사업장에 입사하여 조리업무 약 1년 2개월 동안 수행하였다.','음식 조리']
      ,['도로 긴급보수요청에 따라 보도블럭 수리, 경계석 설치, 배수구 정비를 하였다.','도로 긴급보수·경계석·배수구 정비']
      ,['음식점에서 나오는 생활쓰레기를 수집하여 소각장에 입고시키고 1톤 트럭에서 5톤 트럭으로 옮겼다.','생활쓰레기 수거·운반']
      ,['프레스로 성형한 알루미늄 사각형 캔을 육안으로 외관검사하고 완제품박스를 옮겼다.','알루미늄 캔 외관검사·완제품 운반']
      ,['신청인은 용접공으로 근무하다가 현재까지 의장용품 용접업무를 하였다.','선박 의장품 용접공']
      ,['기업대출업무 담당자로서 고객설득과 심사 실무를 수행하였다.','기업대출 실무·고객상담·심사']
      ,['바닥 및 벽체 시멘트 작업, 건물 부분 도색, 전기 판넬 부속품 교체, 배관 누수 보완을 수행하였다.','아파트 시설·전기·배관·조경 보수']
      ,['직종 및 직책 : 900톤 골리아스 크레인 샤클 체결/해체 및 신호업무, 기감.','900톤 골리아스 크레인 샤클·신호 기감']
      ,['○ ○○○○○센터 센터장 - 센터를 총괄하며 클레임 관리, 고객만족도 결과 관리, 일일 기사현황 관리, 처리 오더 관리를 수행함.','서비스·물류센터 센터장·운영총괄']
      ,['신청인은 장애인들의 이동지원차량 운행을 하면서 그들의 차량 탑승과 하차를 도우며 목적지까지 이동시키는 일을 해오고 있다.','장애인 이동지원차량 운전·승하차 지원']
      ,['고인은 ○○○으로서 신용평가, 기업고객관리, 기업고객 대출 신규 발굴, 지점 총괄관리 업무를 수행하였다.','기업금융·신용평가·고객관리·지점 총괄']
      ,['업무(작업)내용: 학교법인 행정실장 및 사무국장','학교법인 행정실장·사무국장']
      ,['상기인은 21년가량 자동차 부품 제조 일을 하신분으로 생산 반장으로 근무하셨습니다.','자동차 부품 제조 생산반장']
      ,['형틀해체공이 해체 작업 후 건축자재인 유로폼, 합판, 비계파이프 등 각종 자재를 정리정돈 하는 작업을 하였다.','건설현장 해체자재 정리']
      ,['산불예방·계도, 진화 및 뒷불감시, 산불관련 현장작업을 수행하는 산불감시원으로 근무하였다.','산불감시원']
      ,['기간제 근로자로 입사하여 재선충 고사목의 방제작업을 수행하였다.','재선충 고사목 방제']
      ,['신청인은 건설현장에서 철골공으로 근무하였다.','철골공']
      ,['피부관리사 업무는 손을 많이 사용하는 작업이며 처음 1개월은 초보 피부관리사로 일하였다.','피부관리사']
      ,['차량 배차관리 및 운전기사 출퇴근 확인, 민원응대 등 운영에 관한 제반 업무를 수행하였다.','버스 배차·기사 출퇴근·민원응대']
      ,['더덕과 도라지 등의 농산물을 선별, 포장, 세척하는 작업을 수행하였다.','농산물 선별·포장·세척']
      ,['홀 청소, 홀써빙, 숯불장치 셋팅, 쓰레기 분리수거, 음료 정리를 주된 업무로 수행하였다.','한우음식점 홀청소·서빙·숯불세팅']
      ,['신청인은 건설현장에서 형틀목수로 약 40년 가량 근무하였다.','형틀목수']
      ,['직업력 : 약 40년간 플라스틱 제조업체에서 근무하였다.','플라스틱 제품 제조']
      ,['신청인은 장기간 건설현장 형틀목수로 업무를 수행하다가 노동조합 조직차장으로 근무하였다.','노동조합 조직차장·형틀목수']
      ,['신청인은 창호 제품 부속 부착 및 포장 작업을 수행하였다. 창호를 시너로 닦고 문짝을 달아 공장 마당으로 운반·적재하였다.','창호 부속부착·포장·운반·적재']
      ,['신청인은 하루 1시간 간격으로 도보 순찰을 하는 산불감시원으로 근무하였다.','산불감시원']
      ,['고인은 어린이집 보육교사로서 업무 부담이 있었다.','어린이집 보육교사']
      ,['신청인은 한옥 신축보수작업현장의 한식목수로 근무하였다.','한식목수']
      ,['신청인은 시스템 서포트 설치원으로 근로했고 이후 내장 목수로 근로하였다.','시스템서포트 설치·내장목수']
      ,['신청인은 40년간 내장목수로 근무하였다.','내장목수']
      ,['신청인은 인테리어 목수 업무를 수행하며 장기간 목수로 근무하였다.','인테리어 목수']
      ,['신청인은 약 3개월간 피부관리사로 근무하면서 아디포 마사지를 수행하였다.','피부관리사']
      ,['신청인은 5년 10개월간 요양관리사로 근무하며 환자를 케어하였다.','요양관리사']
      ,['고인은 소속 사업장에 입사하여 건설현장에서 목수로 근무하였다.','건설현장 목수']
      ,['신청인은 포장공사에 질병발병당일 입사하여 목수로 근무하였고 유로폼을 운반하며 거푸집 조립작업을 수행하였다.','건설현장 거푸집 목수']
      ,['신청인은 일용직 목수로 근무하며 형틀 제거 작업과 거푸집 및 슬라브 설치를 수행하였다.','형틀목수']
      ,['라인작업이며 자동변속기 테스트후 장착작업함. 구동업무로 리어액슬, T/M 장착후 테스트작업함. 라디에이터 및 지그제작 작업.','자동차 구동부품 조립·테스트·라디에이터·지그 제작']
      ,['빗자루를 이용한 거리청소, 꽃 심기, 풀베기(삭초작업), 풀뽑기 등의 일을 함.','공공근로 거리청소·꽃길조성·제초']
      ,['신청인은 ○○○○○ 소속으로 전화상담 업무를 수행하였음이 확인된다.','전화상담원']
      ,['현재 사업장(㈜○○○○○, 고객상담 및 자료 정리) 직력이 확인된다.','고객상담·자료정리']
    ] as const;
    for(const [source,expected] of cases){const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${source}</p></div>`);expect(parsed.occupation,source).toBe(expected);}
  });

  it('keeps labeled current employment above unrelated short prior-history rows',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 근무이력<br/>- 2016. 12. 1. ~ 2017. 1. 31.(2개월) ○○○○○○<br/>- 2017. 4. 1. ~ 2017. 5. 22.(약 2개월) ○○○○, 조선소 청소 업무</p><p>○ 근로관계<br/>- 근무기간 : 2017. 11. 22. ~ 2020. 10. 19. 퇴사(약 2년 11개월 근무)<br/>- 담당업무 : 생산직</p><p>신청인은 약 2년 11개월 동안 생산직으로 근무하면서 조립작업, 와인딩 및 밴딩업무를 수행하였다.</p></div>`);
    const reviewedCurrent=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 현직력<br/>- 2013. 9. 2. ~ 2019. 3. 4. ○○○ 운행<br/>○ 이전직력<br/>- 2006. 4. 24. ~ 2009. 8. 11. 제약회사 인력관리</p><p>직업력 검토 결과, 2013년 9월부터 재해일까지 약 5년 6개월간 현재 사업장에서의 직력이 확인됨.</p></div>`);
    expect(parsed).toMatchObject({occupation:'생산직',tenureText:'2년 11개월'});
    expect(parsed.workProfile.employmentHistory.some(period=>period.startDate==='2016-12-01'&&period.endDate==='2017-01-31')).toBe(true);
    expect(parsed.workProfile.employmentHistory.some(period=>period.startDate==='2017-04-01'&&period.endDate==='2017-05-22')).toBe(true);
    expect(reviewedCurrent.tenureText).toBe('5년 6개월');
  });

  it('uses the stated current-workplace duration and rejects workload-estimation days',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>재해 사업장 근무기간 : 1988. 3. 23.∼2019. 9. 5.(상병확인일) [31년6개월]</p><p>사업장에서 제출한 월별건수와 작업주기인 3∼4일을 고려하면 1달에 근무일수 20일로 하루 평균을 잡기보다는 5일∼7일로 환산해야 한다.</p></div>`);
    expect(parsed.tenureText).toBe('31년 6개월');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.text==='20일')).toBe(false);
  });

  it('prefers an explicit total through the event date over the first employment phase',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2017. 2. 1.부터 1개월간 일용직 근로자로 근무하다가 2017. 3. 1. 상용직으로 전환되어 발병일까지 총 7개월간 홀 청소와 홀서빙 업무를 수행하였다.</p></div>`);
    expect(parsed.tenureText).toBe('7개월');
  });

  it('keeps a confirmed career stated as years ago searchable',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>위원회 판단 및 결론</h1><p>신청인은 과거 약 15년전부터 여러 건축건설 사업장에서 한식목수로 근무하였던 것으로 확인된다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'한식목수',tenureText:'15년 이상'});
  });

  it('does not use conditional accident-support work or a past compensation record as the event date',()=>{
    const support=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2020. 3. 10. 작업 중 어깨 통증이 발생하였다.</p><h1>인정 사실</h1><p>입 사 일 : 1995. 4. 24.</p><p>1997. 2. ~ 1999. 5. 샤시 조립라인 / 사고 발생 시 지원 조립 및 조립업무</p><p>상기 근로자는 자동차 생산 공장에서 1995년부터 약 25년간 근무해 왔다.</p></div>`);
    const priorClaim=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2021. 3. 14. 산세 작업 중 손목 통증이 발생하였다.</p><h1>인정 사실</h1><p>입사일자 : 2002. 10. 14.</p><p>3) 업무상 질병 관련 과거 산재처리 이력 ① 2015. 7. 16. 요양 승인</p><p>현재 사업장에서 약 18년 5개월의 직력이 확인됨.</p></div>`);
    expect(support.tenureText).toBe('24년 10개월');
    expect(support.workProfile.employmentHistory.some(period=>period.endDate==='1999-05-01')).toBe(false);
    expect(priorClaim.tenureText).toBe('18년 5개월');
    expect(priorClaim.workProfile.employmentHistory.some(period=>period.endDate==='2015-07-16')).toBe(false);
  });

  it('derives the body part from the disease name and corrects a contradicting collected value',()=>{
    expect(archiveBodyPartsFromDisease('양측 견관절 회전근개 파열')).toEqual(['어깨']);
    expect(archiveBodyPartsFromDisease('경추 제5-6 추간판 탈출증, 요추 제4-5 추간판 탈출증')).toEqual(['목','허리']);
    expect(archiveBodyPartsFromDisease('')).toEqual([]);
    // 수집값이 상병과 맞으면 그대로 둔다.
    expect(archiveBodyPartFromDisease('양측 견관절 회전근개 파열','어깨')).toBe('어깨');
    // 어긋나면 상병이 이긴다.
    expect(archiveBodyPartFromDisease('우측무릎활액막염','어깨')).toBe('무릎');
    // 비어 있으면 채운다.
    expect(archiveBodyPartFromDisease('양쪽 소음성난청',null)).toBe('귀');
    // 상병으로 판정할 수 없으면 수집값을 건드리지 않는다.
    expect(archiveBodyPartFromDisease('뇌경색','허리')).toBe('허리');
    expect(archiveBodyPartFromDisease('뇌경색',null)).toBeNull();
  });
  it('drops narrative clauses and generic work words from the occupation',()=>{
    const parse=(label:string)=>parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${label}</p></div>`).occupation;
    expect(parse('직종 : 주로 서무업무')).toBe('서무업무');
    expect(parse('직종 : 주로 작업')).toBeNull();
    expect(parse('직종 : 수행한 업무')).toBeNull();
    expect(parse('직종 : 이를 납품하는 것을 주된 업무로 하여 왔고, 전체 작업공정에 따른 총 매입금액 중 프레스작업')).toBeNull();
    expect(parse('직종 : 형틀목공')).toBe('형틀목공');
  });
  it('builds a deterministic summary from extracted fields and the holding sentence',()=>{
    const summary=archiveStructuredSummary({
      outcome:'인정',disease_name_ko:'만성폐쇄성폐질환',body_part:'폐',occupation:'천장텍스공',
      tenure_text:'19년 3개월',tenure_months:231,
      decision_reason:'원처분기관은 업무관련성이 낮다는 이유로 불승인하였다. 이상의 사실을 종합하여 판단해 보면, 신청 상병은 업무상 질병으로 인정된다.'
    });
    expect(summary).toBe('인정 · 상병 만성폐쇄성폐질환 · 부위 폐 · 직종 천장텍스공 · 근속 19년 3개월(231개월) · 요지 이상의 사실을 종합하여 판단해 보면, 신청 상병은 업무상 질병으로 인정된다.');
    expect(archiveStructuredSummary({outcome:'인정',disease_name_ko:'만성폐쇄성폐질환'})).toBe('인정 · 상병 만성폐쇄성폐질환');
    expect(archiveStructuredSummary({title:'유족급여부지급처분취소'})).toBe('유족급여부지급처분취소');
  });
  it('takes the closing holding rather than the original disposition sentence',()=>{
    const reason='피고는 이 사건 상병이 업무상 재해에 해당하지 않는다는 이유로 요양불승인처분을 하였다. 그러므로 이 사건 처분은 위법하여 취소되어야 한다.';
    expect(archiveDecisionKeySentence(reason)).toBe('그러므로 이 사건 처분은 위법하여 취소되어야 한다.');
    expect(archiveDecisionKeySentence('단순한 사실 서술만 있는 문장이다.')).toBeNull();
    expect(archiveDecisionKeySentence(null)).toBeNull();
  });
  it('keeps job names that start with a number and still drops bare pay grades',()=>{
    const numbered=[
      ['직종 : 1층 간호병동 수간호사','1층 간호병동 수간호사'],
      ['직종 : 1급 응급구조사','1급 응급구조사'],
      ['직종 : 2교대 정비원','2교대 정비원']
    ] as const;
    for(const [label,expected] of numbered)expect(parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${label}</p></div>`).occupation,label).toBe(expected);
    for(const label of ['직종 : 3개월 근무','직종 : 7급(보) (상용/정규직)','직종 : 9호봉'])expect(parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${label}</p></div>`).occupation,label).toBeNull();
  });
  it('keeps prior-career table roles on their own row and prefers the current work description',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>가. 근로관계</p><p>○ 입사일자 : 2016. 6. 1.</p><p>○ 근무내용 : 창고총괄, 자재입출고(지게차 운전) 및 자재관리</p><p>나. 입사 이전 근무이력</p><p>○ 2015. 8.14. ~ 2016. 3.22. ㈜□□□□□/프레스성형/4대보험</p><p>○ 2016. 4.26. ~ 2016. 5.22. ○○○○○(주)/프레스성형</p><p>다. 업무내용</p><p>○ (출고물량 상차작업) 지게차를 이용한 상차 작업</p></div>`,null,{decidedOn:'2021-07-07'});
    expect(parsed.occupation).toBe('창고총괄, 자재입출고(지게차 운전) 및 자재관리');
    expect(parsed.workProfile.employmentHistory.map(period=>period.description)).not.toContain('표 형식 근무이력: 프레스성형 다');
    expect(parsed.workProfile.employmentHistory.some(period=>period.description==='표 형식 근무이력: 프레스성형')).toBe(true);
  });
  it('keeps commute-shuttle driving jobs as occupations instead of dropping them for prior employers',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>가. 근로조건</p><p>○ 입 사 일 : 2019. 4. 1.</p><p>○ 직 종 : 출퇴근 전세버스 운전</p><p>나. 근무이력</p><p>○ 고용보험</p><p>- 2018. 4. 1. ~ 2019. 1. 10. ○○○○○ 협동조합중앙회</p><p>다. 업무내용</p><p>○ 담당업무 : 출퇴근 전세버스 운전</p></div>`);
    expect(parsed.occupation).toBe('출퇴근 전세버스 운전');
    const commute=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 직종 : 고정 주간 출퇴근</p></div>`);
    expect(commute.occupation).toBeNull();
  });
  it('keeps workload observation windows and prior career tables out of the primary tenure',()=>{
    const workload=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>고인은 2008. 10월부터 2020. 11월까지 생산관리직으로 근무하였다.</p><p>고인은 사망 전 3개월 동안 연장근무는 하지 않았다고 확인되었다.</p></div>`);
    const priorHistory=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>입사 이전 근무이력<br/>○ 2013. 7. 3. ~ 2015. 2. 1. 장비세척 및 유지보수<br/>○ 2011. 6. 1. ~ 2013. 5. 22. 장비세척 및 유지보수</p><p>직업환경의학과 전문의는 상기 사업장에서 작업에 종사한 기간이 1년 9개월 정도로 짧다고 평가하였다.</p></div>`);
    expect(workload.tenureText).toBe('12년 2개월');
    expect(priorHistory.tenureText).toBe('1년 9개월');
    expect(priorHistory.workProfile.tenureCandidates?.find(candidate=>candidate.months===42)?.searchEligible).toBe(true);
  });

  it('classifies rows under 근무경력 이전직력 as prior employment while keeping them searchable',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 담당업무 : 주방조리</p><p>○ 근무기간 : 2015. 6. 1. ~ 2018. 10. 31.</p><p>○ 근무경력 이전직력</p><p>- 2014.07 ~ 2015.05 (주)○○○○○</p><p>- 2011.05.25. ~ 2014.04.28. ○○○○○</p><p>- 2017.08.14. ~ 2018.06.12. ○○○○○</p><p>나. 작업내용 및 신체부담 업무</p><p>1) 직업력</p><p>현재 사업장 직력이 약 3년 5개월 확인됨.</p></div>`);
    expect(parsed.tenureText).toBe('3년 4개월');
    for(const months of [11,35,9])expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===months&&candidate.kind==='prior_employment'&&candidate.searchEligible)).toBe(true);
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===41&&candidate.kind==='prior_employment')).toBe(false);
  });

  it('extracts a confirmed current occupation period and every prior occupation period in one sentence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>고용보험 등 객관적인 근무자료를 조사한 결과, 신청인은 2017.03.27.부터 재해일 이전까지 현 직업에 2년 2개월 29일간 종사한 것으로 확인됨. 이전 직업의 경우, 영업에 5개월, 수리에 4년 4개월 12일, 실험에 3개월 27일, 생산에 4개월 29일, 상품진열에 2개월 20일의 기간 동안 종사한 것으로 확인됨</p></div>`);
    expect(parsed).toMatchObject({tenureText:'2년 2개월 29일',workProfile:{tenureKind:'current_employment'}});
    for(const months of [5,52,3,4,2])expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===months&&candidate.kind==='prior_employment'&&candidate.searchEligible)).toBe(true);
  });

  it('keeps a stated current-workplace total above its enumerated task periods',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 소속 사업장에 2000. 2. 1. 채용되어 운전직 약 3년 5개월, 비료포대 상차업무 약 7년 9개월, 농약박스 상차작업 약 8년 9개월 등 진단일 기준 약 19년 11개월 근무한 이력이 확인된다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'19년 11개월',workProfile:{tenureKind:'current_employment'}});
    for(const months of [41,93,105])expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===months&&candidate.kind==='assignment'&&!candidate.isPrimary)).toBe(true);
  });

  it('uses an explicitly stated short current-site tenure and a dated entry-to-incident range',()=>{
    const short=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>신청인이 당사 현장에서의 철근공 근무력이 1개월 25일로 매우 짧은 점을 고려한다.</p></div>`);
    const incident=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 동 사업장에 2016.04.01. 입사하여 콜센터 상담 업무를 수행하다 2017.02.07. 퇴근 중 의식을 잃고 쓰러져 상병을 진단받았다.</p></div>`,null,{decidedOn:'2019-03-11'});
    expect(short).toMatchObject({tenureText:'1개월 25일',workProfile:{tenureKind:'current_employment'}});
    expect(incident).toMatchObject({tenureText:'10개월',workProfile:{tenureKind:'current_employment'}});
    expect(incident.workProfile.tenureCandidates?.some(candidate=>candidate.months===35&&candidate.searchEligible)).toBe(false);
  });

  it('prefers an applied additional disease and rejects non-work or superseded inferred career spans',()=>{
    const disease=parseArchiveDecisionHtml(`<div class="order"><h1>사건개요</h1><p>청구인은 상병명 ‘경추간판탈출증C5/6’을 승인받아 요양하던 중 상병명 ‘우측 견관절 충격증후군’을 추가로 진단받고 추가상병을 신청하였다.</p></div>`);
    const career=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>2015년 1월부터 신청재해일 2021년 3월까지 총 5년 2개월간 근무한 이력이 객관적 자료에 의해 확인됨. 신청인은 2013년부터 해당 작업을 수행하였다고 진술함.</p><p>1999.07.25.~2000.12.31. 선반 업체를 운영하였는데 실질적으로 업무를 수행하지는 않음.</p></div>`,null,{decidedOn:'2021-07-01'});
    expect(disease.diseaseProfile.diseaseName).toBe('우측 견관절 충격증후군');
    expect(career.tenureText).toBe('5년 2개월');
    expect(career.workProfile.tenureCandidates?.some(candidate=>candidate.months===102||candidate.months===17)).toBe(false);
  });

  it('prefers an explicit total work career over one phase of that career',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>골프장 코스관리 업무를 총 21년 1개월 수행함. 입사 후 10년간은 잔디, 전지관리, 조경 및 수목관리 작업을 하였고 이후 9년 동안 스프링클러 살수 작업을 전담하였다.</p></div>`);
    expect(parsed.tenureText).toBe('21년 1개월');
  });

  it('does not add a later low-burden job to an occupation-specific confirmed career',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>위원회 판단 및 결론</h1><p>신청인의 4대 사회보험 취득 등 객관적으로 확인되는 직력은 보온공으로서 1984년부터 2014년까지 약 8년 9개월간 업무를 수행한 것으로 확인된다. 해당 작업내용 상 신체부담작업이 일부 확인되나, 최근 약 6년간 수행한 경비, 청소 업무에서는 지속적, 반복적 작업이 확인되지 않아 누적 신체부담은 높지 않은 것으로 판단된다.</p></div>`);
    expect(parsed.tenureText).toBe('8년 9개월');
  });

  it('uses a labeled occupation-specific total career instead of the last short job',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>근무이력(고용보험 일용근로내역서)<br/>- 2020. 6. 3.~ 6. 23./재해발생기준(근무일수 13일)/○○○/보온재, 철판보수 및 교체작업<br/>- 1998년~ 2020. 5./다수사업장/배관, 플랜트 배관업무</p><p>직종별 근무기간: 배관, 플랜트 배관작업 약 11년 1개월(일용근로 1,689일, 4대보험 2년 8개월 등)</p></div>`);
    expect(parsed.tenureText).toBe('11년 1개월');
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'13일'}),expect.objectContaining({text:'11년 1개월',isPrimary:true})]));
  });

  it('aggregates dated current-career tables and preserves their roles',()=>{
    const bus=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>근무경력<br/>- 2012.2.6. ~ 2020.7.14.: ○○○ 시내버스 운전<br/>- 2020.7.15. ~ 2020.8.31.: □□□ 좌석버스 운전</p></div>`);
    const mechanic=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>과거 및 현재 직업력<br/>- 2006.01.01.~2019.12.28. ○○○○○㈜/자동차 정비<br/>- 1996.05.01.~2003.03.31. ○○○○○㈜/자동차 정비</p></div>`);
    expect(bus).toMatchObject({occupation:'좌석버스 운전',tenureText:'8년 6개월'});
    expect(mechanic).toMatchObject({occupation:'자동차 정비',tenureText:'20년 10개월'});
  });

  it('sums the stated durations in a bare career table instead of trusting malformed date ranges',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직업력<br/>- 1994.01.01.~1994.03.31. ○○ 운전 2개월<br/>- 2010.03.02.~2020.04.30. □□ 택시운전 2개월<br/>- 2020.05.01.~2021.01.31. △△ 택배기사 9개월</p></div>`);
    expect(parsed.tenureText).toBe('1년 1개월');
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'1년 1개월',months:13,isPrimary:true,evidence:expect.arrayContaining([expect.objectContaining({quote:expect.stringContaining('2개월')}),expect.objectContaining({quote:expect.stringContaining('9개월')})])})]));
    expect(parsed.workProfile.employmentHistory).toEqual(expect.arrayContaining([expect.objectContaining({startDate:'2010-03-02',endDate:'2020-04-30',durationMonths:2})]));
  });

  it('normalizes a parenthesized field prefix before a car-washing duty',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무 : (출장) 세차 업무</p></div>`);
    expect(parsed.occupation).toBe('세차 업무');
  });

  it('reads exact work-date labels and factual open-ended work starts',()=>{
    const labeled=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>가. 근로내용<br/>1) 근무내용<br/>- 근무일자: 2018.9.1.~2021.2.28. (현재 해당 상병으로 퇴사)<br/>- 수행업무: 교내 치료지원업무</p></div>`);
    const openEnded=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2016.12.07. 업무 중 쓰러졌다.</p><h1>인정 사실</h1><p>고인은 2008.07.01.부터 초등학교 씨름부 지도교사로서의 업무를 수행하였고 학생 지도와 씨름장 관리를 담당하였다.</p></div>`);
    expect(labeled.tenureText).toBe('2년 5개월');
    expect(openEnded).toMatchObject({occupation:'초등학교 씨름부 지도교사',tenureText:'8년 5개월'});
  });

  it('merges overlapping ranges under official career-table headings',()=>{
    const insured=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>고인의 업무경력(고용보험)<br/>- 2012.01.02.~2015.04.30. ○○ 일용직 근무<br/>- 2012.04.01.~2013.01.31. □□ 일용직 근무<br/>- 2013.11.02.~2016.02.29. △△ 덤프트럭 운전</p></div>`);
    const maskedInsured=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>3) 고인의 업무경력(고용보험)<br/>- 2012.01.02.~2015.04.30. ○○○○○((기타 개인정보 생략))에서 일용직으로 근무<br/>- 2012.04.01.~2013.01.31. ○○○○○((기타 개인정보 생략))에서 일용직 근무<br/>- 2013.11.02.~2016.02.29. ○○○○((기타 개인정보 생략))에서 일용직 근무<br/>※ 위 3개 사업장에서 덤프트럭 운전을 한 것으로 확인됨<br/>나. 근로자성 조사기관 판단</p></div>`);
    const investigated=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직력 조사<br/>- 1995.07.01.~1996.08.01. 협회장으로 근무<br/>- 1996.08.02.~1997.12.14. 관리업무<br/>- 1997.12.15.~1998.08.04. 지회장으로 근무</p></div>`);
    expect(insured.tenureText).toBe('4년 1개월');
    expect(maskedInsured.tenureText).toBe('4년 1개월');
    expect(investigated.tenureText).toBe('3년 1개월');
  });

  it('recognizes 변사자 as the worker and stops a bare career table before health facts',()=>{
    const deceased=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>변사자는 2018.7.1.부터 학교 당직전담원으로 근무하면서 경비업무를 해왔다. 2021.6.3. 당직실에서 쓰러진 채 발견되었다.</p></div>`);
    const masked=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직업력<br/>- 2014.06.01.~2014.09.06. ㈜○○○○○<br/>- 2014.11.04.~2019.12.01. ㈜□□□□□<br/>○ 신체조건 등<br/>- 키 170cm, 몸무게 58kg<br/>- 흡연: 현재 흡연, 하루 반갑</p></div>`);
    expect(deceased.tenureText).toBe('2년 11개월');
    expect(masked).toMatchObject({occupation:null,tenureText:'5년 4개월'});
  });

  it('uses an objective incident report embedded in the medical section as employment evidence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>진료기록 및 의학적 소견</h1><p>라. 변사사실확인원(○○○○)<br/>- 변사자는 2018.7.1.부터 □□□ 당직전담원으로 기간제 직원으로 근무하면서 학교 문단속 등 경비업무를 해왔다. 2021.6.3. 07:50경 당직실에 들어가 사망한 변사자를 발견한 것임</p><h1>인정 사실</h1><p>계약기간 : 2021.01.01.~2021.12.31.</p></div>`);
    expect(parsed).toMatchObject({occupation:'당직전담원',tenureText:'2년 11개월'});
  });

  it('keeps a single certified previous-work range as source-backed career evidence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 산재보험관계 성립일자 : 2013.10.18.<br/>- 이전 근무력<br/>· 1999.07.25.~2010.03.02. : 크레인운전(재직증명서)<br/>○ 근무시간 등<br/>- 근무시간 : 고정주간근무</p></div>`);
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'10년 7개월',searchEligible:true})]));
  });

  it('does not turn elapsed time after exposure into tenure and retains a claimed mining role',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 13년간 탄광에서 근무하여 요양급여를 신청하였다.</p><h1>진료기록 및 의학적 소견</h1><p>60~70년대 탄광에서 13년간 채탄업무를 수행하였다고 진술하나 객관적으로 근무력이 확인되지 않고, 노출 중단 이후 40년이 지나 상병이 진단되었다.</p><h1>위원회 판단 및 결론</h1><p>과거 채탄업무를 수행하였다는 점에 대하여 객관적으로 근무력이 확인되지 않는다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'채탄',tenureText:'13년'});
    expect((parsed.workProfile.tenureCandidates??[]).some(candidate=>candidate.months===480)).toBe(false);
  });

  it('normalizes a slash-separated daily-worker and helper occupation label',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>근무형태 및 직종 : 일용근로자/조공</p></div>`);
    expect(parsed.occupation).toBe('일용근로자·조공');
  });

  it('reads confirmed ranges under a combined employment-and-career heading',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>고용관계 및 직업력<br/>- 1978.01.03.~1991.09.10. ㈜○○○○○에서 채탄주임<br/>- 1994.10.14.~1995.12.01. ○○ 등에서 보안감독계원으로 근무한 이력이 확인서로 객관적으로 확인됨</p></div>`);
    expect(parsed.workProfile.employmentHistory).toHaveLength(2);
    expect(parsed.tenureText).not.toBeNull();
  });

  it('accepts common continuing-work endings in a dated work-start sentence',()=>{
    const continued=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 1978.06.24.부터 ○○○○에서 근무하여 왔으며, 통상 근무시간은 주 40시간인 것으로 조사되었다. 신청인은 총지배인으로서 관리업무를 총괄 수행하였다.</p></div>`,null,{decidedOn:'2017-01-01'});
    const ongoing=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>2009. 11.부터 재해사업장에서 경비원으로 업무를 수행하던 신청인이 감염병을 확진받았다.</p></div>`,null,{decidedOn:'2021-04-22'});
    expect(continued.tenureText).toBe('38년 6개월');
    expect(continued.occupation).toBe('총지배인');
    expect(ongoing.tenureText).toBe('11년 5개월');
  });

  it('keeps a claimant-reported long career as a searchable non-primary candidate',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>근무기간 : 2018.05.04.~2018.05.09.<br/>신청인 진술은 1993년부터 약 24년간 철골공사 경력이 있고, 고용보험 일용근로 내역은 2003년부터 확인되는 것으로 조사되었다.</p></div>`);
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:288,kind:'stated',confidence:'low',isPrimary:false,searchEligible:true})]));
  });

  it('normalizes detailed labeled duties that do not end in a job-title suffix',()=>{
    const milling=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무 : 밀링기계로 기계 부품 가공하는 업무 수행</p></div>`);
    const care=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무 : 신생아 목욕시키기, 분유 먹이기, 트림시키기, 안고 재우기, 기저귀 갈기, 젖병 소독 작업 등</p></div>`);
    const finance=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무 : 승진 이전에는 차장으로 경제업무 부서에서 근무하다가 금융상무로 승진하면서 금융업무부서 총괄 및 채권회수 업무 수행</p></div>`);
    expect(milling.occupation).toBe('밀링 기계부품 가공');
    expect(care.occupation).toBe('산후도우미·신생아 돌봄');
    expect(finance.occupation).toBe('금융업무 총괄·채권회수');
  });

  it('normalizes multi-step labeled field and delivery duties',()=>{
    const field=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무 : 주 업무는 포트 보수작업으로 가우징으로 불순물을 불어내고 CO2 용접작업을 수행하였다.</p></div>`);
    const delivery=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무 : 1톤 화물트럭을 이용하여 대형생활폐기물을 운반하고 수거하는 작업을 수행하였다.</p></div>`);
    const food=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무 : 주로 150kg~200kg 무게의 돼지를 걸어놓은 상태로 3등분을 하고, 작업대로 올려 발골, 분리 작업을 수행함</p></div>`);
    expect(field.occupation).toBe('포트 보수·가우징·CO₂ 용접');
    expect(delivery.occupation).toBe('대형생활폐기물 수거·운반');
    expect(food.occupation).toBe('돼지 분할·발골');
  });

  it('keeps a tenure confirmed by a reviewed-work sentence despite a later causation denial',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>위원회 판단 및 결론</h1><p>신청인의 업무내용을 확인한 결과 신청인은 약 16년 7개월 간 상기 사업장에서 근무하였으며, 과거 작업내용은 확인되지 않아 업무 관련성은 낮다고 판단된다.</p></div>`);
    expect(parsed.tenureText).toBe('16년 7개월');
  });

  it('separates current event-dated employment from confirmed slash-form prior careers',()=>{
    const first=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 재해일(2021.09.03.) 기준 만 56세 여성으로, 2021.1.1. 주식회사 ○○에 입사하여 생산부에서 커팅 및 마그네틱 삽입 업무 수행한 것으로 조사내용 확인된다.<br/>- 2017.8.17.~2018.12.31. ㈜□□/ 스타일러 조립<br/>- 2019.1.1.~2020.12.31. ㈜○○/ 스타일러 조립</p></div>`);
    const second=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 재해일(2021.04.19.) 기준 만 32세 남성으로, 2019.2.25. 주식회사 ○○에 입사하여 영업 및 수입육 배송 업무 수행한 것으로 조사내용 확인된다.<br/>- 2015.12.8.~2016.3.31. ㈜○○/ 수입육 배송<br/>- 2018.4.11.~2018.6.23. ㈜○○/ 수입육 배송</p></div>`);
    expect(first.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:8,kind:'current_employment'}),expect.objectContaining({months:40,kind:'total_employment'})]));
    expect(second.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:25,kind:'current_employment'}),expect.objectContaining({months:6,kind:'total_employment'})]));
  });

  it('keeps exact entry dates out of month-only fallbacks and classifies explicit past-career rows',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2018. 1. 2. 18:30 드라이 작업 중 팔꿈치를 부딪혀 상병을 진단받았다.</p><h1>인정 사실</h1><p>입사일자 : 2017. 10. 27.<br/>담당업무 : 섬유가공 중 드라이작업<br/>과거 직업력<br/>- 1992. 3. 20.∼1993. 12. 28. ○○○○, 원단 입출고(건강보험)<br/>- 1996. 3. 13.∼1997. 5. 31. ○○○○, 원단 입출고(건강보험)</p></div>`,null,{decidedOn:'2018-03-30'});
    expect(parsed).toMatchObject({tenureText:'2개월'});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===5)).toBe(false);
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({months:21,kind:'prior_employment',isPrimary:false}),
      expect.objectContaining({months:14,kind:'prior_employment',isPrimary:false})
    ]));
  });

  it('prefers a labeled current tenure and does not extend rejected or explicitly stated careers to the decision date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 1995년 2월 28일부터 ○○에 입사하여 2016년 9월 주식회사 ○○○○○에서 퇴직할 때까지 20년 이상 석회석 선별 업무를 수행하였다고 주장하였다.</p><h1>인정 사실</h1><p>현 직장 근무기간: 약 2년 10개월 - 2013.05.23. ~ 2016.09.13.<br/>근무시간: 1일 평균 8시간, 1주 평균 6일<br/>과거 직력<br/>- 2016년 06월 13일 ~ 2016년 09월 13일<br/>- 2013년 05월 23일 ~ 2015년 12월 31일<br/>1999년 12월~2016년 09월까지 16년간 다수 사업장에서 근무한 기록이 건강보험 자료에서 확인됨<br/>신청인은 1995년 2월부터 20년 이상 근무했다고 주장하지만 1999년 12월 이전 근무이력에 대한 객관적인 자료는 없음</p><h1>위원회 판단 및 결론</h1><p>신청인은 1999년 12월부터 약 16년간 여러 사업장에서 석회석 선별 업무를 수행하였다.</p></div>`,null,{decidedOn:'2021-07-06'});
    expect(parsed).toMatchObject({tenureText:'2년 10개월'});
    expect(parsed.workProfile.tenureKind).toBe('current_employment');
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.isPrimary)).toMatchObject({months:34,kind:'current_employment'});
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>[3,31].includes(candidate.months)).every(candidate=>candidate.kind==='prior_employment')).toBe(true);
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>[1,259,316,317].includes(candidate.months))).toBe(false);
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===240)).toMatchObject({kind:'stated',isPrimary:false});
    const firstPastRow=parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===3&&candidate.kind==='prior_employment');
    expect(firstPastRow?.evidence[0]?.quote).toContain('2016년 06월 13일 ~ 2016년 09월 13일');
    expect(firstPastRow?.evidence[0]?.quote).not.toContain('2013년 05월 23일');
  });

  it('separates a stated current end date from a confirmed long past-career range',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2021. 1. 6. 주식회사○○에 입사하여 근무종료일 2021. 2. 15.까지 자재 운송 및 전기 내선 공사 보조 업무를 수행한 것으로 확인되며, 과거 2006. 1. 2.부터 2021. 1. 5.까지 다수 기업에서 전기공 일용직 업무를 수행한 것으로 확인된다.</p></div>`);
    expect(parsed.tenureText).toBe('15년');
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:1,kind:'current_employment'}),expect.objectContaining({months:180,kind:'prior_employment'})]));
    expect(parsed.occupation).toBe('전기공 일용근로자');
  });

  it('reads month-only current and prior career rows without inventing a day',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>근무이력 등<br/>- 현 소속사업장 근무기간<br/>·2010. 4. ~ 2019. 11.<br/>- 이전 근무이력<br/>·2009. 10. ~ 2010. 4. ○○, 조리사<br/>·2007. 12. ~ 2009. 9. ○○○, 사무직<br/>·2005. 9. ~ 2007. 10. □□, 조리사</p></div>`);
    expect(parsed.tenureText).toBe('9년 8개월');
    expect(parsed.workProfile.employmentHistory).toEqual(expect.arrayContaining([expect.objectContaining({startDate:'2010-04-01',endDate:'2019-11-01',durationMonths:116}),expect.objectContaining({startDate:'2005-09-01',endDate:'2007-10-01',durationMonths:26})]));
  });

  it('reads an unlabeled fact-row range when a concrete occupation follows it',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2011. 11. 25. ~ 2017. 4. 30. 기간 동안 하역 및 적재 종사원으로 근무하였으며, 제품 상하차를 담당하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'하역 및 적재 종사원',tenureText:'5년 5개월'});
  });

  it('structures dated rows under work-schedule and career-duty headings',()=>{
    const schedule=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>작업 일정<br/>- 2016. 8. 16. ~ 2016. 10. 14. 빈집 철거작업<br/>- 2017. 7. 1. ~ 2017. 7. 31. 폐기물 운반작업</p></div>`);
    const career=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직력 및 수행업무<br/>- 2017. 1. 4. ~ 2017. 11. 14. 현 소속 사업장에서 레일에 걸린 지육을 밀어 이동<br/>- 2014. 1. 1. ~ 2014. 8. 31. 육가공 작업</p></div>`);
    expect(schedule).toMatchObject({occupation:'폐기물 운반작업',tenureText:'2개월'});
    expect(schedule.workProfile.employmentHistory).toHaveLength(2);
    expect(career).toMatchObject({occupation:'육가공 작업',tenureText:'1년 6개월'});
    expect(career.workProfile.employmentHistory).toHaveLength(2);
  });

  it('keeps calendar tenure and actual worked days from a career-history row',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>입사 이전 근무력<br/>○ 2010. 12. 17. ~ 2018. 2. 3. / 도장업무 (근무일수:1,173일) / 페인트, 신나</p></div>`);
    expect(parsed.tenureText).toBe('7년 1개월');
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'1,173일',searchEligible:true})]));
  });

  it('reads fixed-term role ranges and confirmed daily-insurance history counts',()=>{
    const fixedTerm=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 ○○○○○에 기간제 (2017.1.1.~2017.12.31.) 근로자인 미화원으로 입사하여 공중화장실 청소를 담당하였다.</p></div>`);
    const insuredDays=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>망인의 입사전 이력은 4대보험 취득이력상 2009년 1월부터 2017. 6월까지 고용보험 피보험자 일용근로 취득이력은 2,482로 확인된다.</p></div>`);
    expect(fixedTerm).toMatchObject({occupation:'미화원',tenureText:'11개월'});
    expect(insuredDays.tenureText).toBe('2,482일');
  });

  it('uses explicit incident dates with day- and month-level official entry facts',()=>{
    const datedRange=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직력 및 업무내용 - 신청인은 2016.05.28.부터 발병일인 2017.12.01.까지 쌀 배송 업무를 수행함.</p></div>`);
    const monthEntry=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 사출업무를 담당하던 중 2016.09.15.경 어깨 통증이 발생하였다.</p><h1>인정 사실</h1><p>입사일 : 1995년 05월 (고용보험 고용신고일은 2000.06.01.)</p></div>`);
    const confirmedDayEntry=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><h4>신청인은 2019.3.9. 현장에서 두통과 어깨 통증이 발생하였다.</h4><h1>인정 사실</h1><h4>직업력</h4><h4>- 2018년 12월 13일부터 형틀목공 일용직으로 근무한 것을 팀장의 진술과 노무비지급대장으로 확인함</h4><h4>- 신청인은 발병 전 12주간 불규칙하게 근무함</h4></div>`);
    expect(datedRange.tenureText).toBe('1년 6개월');
    expect(monthEntry.tenureText).toBe('21년 4개월');
    expect(monthEntry.workProfile.tenureEvidence[1]?.quote).toContain('2016.09.15.');
    expect(confirmedDayEntry).toMatchObject({occupation:'형틀목공 일용직',tenureText:'2개월'});
  });

  it('reads bullet punctuation between a current-work label and its date range',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>재해 사업장 근무기간 ·2017.10.10.∼2019.09.20. (발병일) 옥외 가로등 배관 작업</p></div>`);
    expect(parsed.tenureText).toBe('1년 11개월');
  });

  it('does not discard a valid employment range because the following sentence describes work hours',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>고인은 해당 사업장에서 2018.12.19.부터 2019.3.29.까지 근무함(주방업무). 근무시간은 17:00부터 익일 05:00까지임.</p></div>`);
    expect(parsed.tenureText).toBe('3개월');
  });

  it('uses objectively sourced total workdays ahead of a claimed rounded career',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청자는 객관적 자료에 의해 모두 확인되지는 않으나 금융거래 내역을 참고하였을 때 2000년 이후 총 2,558일간 해당 업무를 수행한 것으로 추정됨(신청자가 주장 하는 직력 : 총 20년).</p></div>`);
    expect(parsed.tenureText).toBe('2,558일');
    expect(parsed.workProfile.tenureMonths).toBe(84);
  });

  it('structures occupation-specific assessments and confirmed medical-record careers',()=>{
    const assessed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직업환경의학과 업무관련성 평가<br/>타이어 선별 적재업무 : 3년 6개월<br/>약품평량업무 : 약 6개월</p></div>`);
    const confirmed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직업력 조사 결과 2017. 3. 23. 진료기록에서 ‘광산 근무 20년, 1980년도 퇴사’의 내용이 확인된다.</p></div>`);
    expect(assessed).toMatchObject({occupation:'타이어 선별 적재업무',tenureText:'3년 6개월'});
    expect(confirmed.tenureText).toBe('20년');
  });

  it('keeps claimant-only career rows searchable without making them the representative tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직업력 - 재해자의 주장 : 항공화물 접수 약 6년, 차량배차업무 약 3년, 야채코너 진열관리 약 2년</p></div>`);
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'6년',searchEligible:true,isPrimary:false})]));
  });

  it('derives open-ended factual careers only when a decision date is available',()=>{
    const business=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 사업주로서 2002. 5. 1. 개업하였고 산재보험에 가입하였으며, 주 6일 근무한 것으로 조사되었다.</p></div>`,null,{decidedOn:'2021-05-01'});
    const oldYear=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직업환경의학 전문의 평가 결과 87년 10월 경부터 ○○○○(주)에 근무해왔음.</p></div>`,null,{decidedOn:'2018-10-01'});
    expect(business.tenureText).toBe('19년');
    expect(oldYear.tenureText).toBe('31년');
  });

  it('derives recognized open-start employment from the incident evidence instead of year-only metadata',()=>{
    const role=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2017.11.10. 산림 작업 후 발열 증상이 발생하였다.</p><h1>인정 사실</h1><p>신청인은 재해일 기준 만 57세 남성으로 2017.10.24.부터 산불감시원 업무 수행하였으며, 근무형태는 주 5일 주간근무로 확인된다.</p></div>`,null,{decidedOn:'2018-01-01'});
    const parenthetical=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2018.01.28. 업무 중 소뇌경색 증상이 발생하였다.</p><h1>인정 사실</h1><p>신청인은 만 40세 남성으로 2012.04.05.(국민연금 취득일 2013.09.01.)부터 항운노조원으로 데크라이싱 결박 업무 등을 수행하는 자로 근무형태는 불규칙 교대근무이다.</p></div>`,null,{decidedOn:'2018-01-01'});
    const ongoing=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2016.11.01. 제초 작업 후 증상이 발생하였다.</p><h1>인정 사실</h1><p>신청인은 ○○센터에서 2016.03.02.부터 근무하고 있으며 주된 업무는 가사 간병 방문도우미이다.</p></div>`,null,{decidedOn:'2017-01-01'});
    expect(role).toMatchObject({occupation:'산불감시원',tenureText:'18일'});
    expect(parenthetical).toMatchObject({tenureText:'5년 9개월'});
    expect(ongoing.tenureText).toBe('7개월');
    expect(role.workProfile.tenureEvidence[1]?.quote).toContain('2017.11.10.');
  });

  it('connects named-event range labels, confirmed reasoning and two-digit dates to exact event evidence',()=>{
    const labeled=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2021.1.19. 코로나19 확진 판정을 받았다.</p><h1>인정 사실</h1><p>재직기간 : 2020. 12. 7. ~ 재해발생일<br/>담당업무 : 재가 방문요양 업무</p></div>`,null,{decidedOn:'2021-01-01'});
    const reasoning=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2021.3.1. 코로나19 확진 판정을 받았다.</p><h1>위원회 판단 및 결론</h1><p>신청인은 2012년 1월부터 재해발생일까지 소속사업장에서 보험설계사 업무를 수행한 것으로 확인된다.</p></div>`,null,{decidedOn:'2021-01-01'});
    const claimed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2020. 6월부터 요양보호사로 근무하면서 확진자와 접촉하여 2020. 6. 24. 코로나19 양성 판정을 받았다.</p></div>`,null,{decidedOn:'2020-01-01'});
    const overseas=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 '20.3.3.~'20.5.26. 미국 소재 건설현장에서 파견근무 후 입국하였다.</p></div>`);
    expect(labeled.tenureText).toBe('1개월');
    expect(reasoning).toMatchObject({occupation:'보험설계사',tenureText:'9년 2개월'});
    expect(claimed).toMatchObject({occupation:'요양보호사',tenureText:'24일',workProfile:{tenureConfidence:'low'}});
    expect(overseas.tenureText).toBe('2개월');
  });

  it('reads punctuation variants of explicit career labels',()=>{
    const cases=[
      ['근무력) 약 7년 2개월','7년 2개월'],
      ['업무력: 약 31년 3개월','31년 3개월'],
      ['노출기간 28년 1개월','28년 1개월'],
      ['근무기간 - 2개월','2개월'],
      ["근무기간) '19.09.22 ~ 현재 (입사일부터 진단일 까지 약 1년 3개월)",'1년 3개월'],
      ['근무기간 또한 4년으로 길지 않음','4년'],
      ['업무기간 : 4년 2개월','4년 2개월'],
      ['업무 : 3년 6개월','3년 6개월'],
      ['작업 (약 10개월)','10개월'],
      ['근무이력 : 고용보험 및 경력증명원상 2013년부터 신청일까지 병원 구내식당 조리원으로 근무하였음이 확인됨(약 7년 9개월)','7년 9개월'],
      ['사감으로 근로를 시작한지 1년 6개월 정도이다.','1년 6개월'],
      ['신청인은 해당 업무에 근무한 경력이 약 18년이다.','18년'],
      ['신청인은 소속 사업장에서 10년 근무하였다.','10년'],
      ['과거 직력상 물류 업무를 포함하여 중량물 취급 업무는 7년 4개월이다.','7년 4개월'],
      ['신청인은 해당 작업을 1일 8시간 1년 6개월 수행하였다.','1년 6개월'],
      ['신청인은 업무를 작업을 10년 수행하였다.','10년'],
      ['업무관련성 평가소견서상 고용보험 자료에 의하면 형틀목공원으로 약 14년 2개월 근무하였다.','14년 2개월'],
      ['과거 종사 이력(택시운전 약 5년)이 확인된다.','5년'],
      ["입사 일자: '15. 06. 15.(발병일까지 약 4년 10개월)",'4년 10개월'],
      ['신청인의 허리부담업무를 약 7년 9개월 수행한 것으로 확인된다.','7년 9개월']
    ] as const;
    for(const [source,expected] of cases){const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>${source}</p></div>`);expect(parsed.tenureText,source).toBe(expected);}
  });

  it('prefers an objectively confirmed career over a partial post-surgery period',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 조선업 곡직작업을 약 8년간 했다고 주장하나, 근거자료를 통해 확인 가능한 근무기간은 3년 3개월이다. 이외 건설현장에서 신호수 업무를 1년 10개월 동안 한 이력이 확인가능하다.</p><p>수술 후 근거자료로 확인되는 근무력은 약 1년 4개월간 곡직, 약 1년 4개월간 신호수 업무를 한 것으로 확인된다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'곡직',tenureText:'3년 3개월'});
  });

  it('reads objective workday totals and common factual work-start conjugations',()=>{
    const workedDays=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>건설근로자 경력증명서의 총 1,434일 중 건설 및 광업관련 단순 종사자로 819일, 건설 및 채굴기계 운전원으로 264일 근무한 것으로 확인된다.</p></div>`);
    const ongoing=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2000년 11월부터 ○○○○○ 자재과에서 근무하면서 농자재 상담과 배달 업무를 수행하고 있다.</p></div>`,null,{decidedOn:'2018-01-01'});
    const claimedOngoing=parseArchiveDecisionHtml(`<div class="order"><h1>신청인 주장</h1><p>신청인은 아래 사유로 업무상 질병임을 주장한다.<br/>- 2000년 11월부터 ○○○○○ 자재과에서 근무하면서 농자재 상담과 배달 업무를 수행하고 있다.</p></div>`,null,{decidedOn:'2018-01-01'});
    const started=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2020. 8. 1. 상품 운반 중 통증이 발생하였다.</p><h1>인정 사실</h1><p>요양급여 신청서 및 재해자 유선 확인 결과 2016. 3. 28.부터 아르바이트로 근무 시작하였다고 한다.</p></div>`);
    const vehicleOwner=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2019. 4. 30. 운전 중 이상증세가 발생하였다.</p><h1>신청인 주장</h1><p>신청인은 2019. 3. 26.부터 현 사업장에 지입하게 되었다.</p></div>`);
    expect(workedDays.tenureText).toBe('1,434일');
    expect(ongoing.tenureText).toBe('17년 2개월');
    expect(claimedOngoing).toMatchObject({tenureText:'17년 2개월',workProfile:{tenureConfidence:'low'}});
    expect(started.tenureText).toBe('4년 4개월');
    expect(vehicleOwner.tenureText).toBe('1개월');
  });

  it('reads a career duration stated as how long the work has been performed',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인이 사업주를 알고 업무를 수행한지는 15년가량 되었다고 하며, 고용보험 자료와 작업 내용을 함께 확인하였다.</p></div>`);
    expect(parsed.tenureText).toBe('15년');

    const unverified=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인이 사업주를 알고 업무를 수행한지는 15년가량 되었다고 하며 고용보험상 정확히 확인되지 않아 구두 확인만 가능하다.</p></div>`);
    expect(unverified.tenureText).toBeNull();
    expect(unverified.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'15년',confidence:'low',searchEligible:true,isPrimary:false})]));
  });

  it('reads an objectively confirmed career date range without requiring the claimant in the same sentence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>진폐 정밀검진 신청 당시 직력 정보상 1964. 1. 1. ∼ 1979. 12. 31. ○○○○에서 채굴 및 토목 관련 선산부로 근무한 이력이 확인됨.</p></div>`);
    expect(parsed.tenureText).toBe('15년 11개월');
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:191,confidence:'high',searchEligible:true})]));
  });

  it('reads a stated duration between entry and the incident date in recognized facts',()=>{
    const inspection=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>재해근로자는 선박 검사업체인 소속 사업장에 2018.03.29. 입사하여 재해일까지 약 1년 11개월간 방폭검사 코디네이터 업무를 수행하였음이 확인된다.</p></div>`);
    const therapist=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>재해근로자는 요양병원인 소속 사업장에 2009.06.01. 입사하여 재해일까지 약 9년 6개월간 물리치료사로 근무하였으며 주 5일 근무한 것으로 확인된다.</p></div>`);
    expect(inspection.tenureText).toBe('1년 11개월');
    expect(therapist).toMatchObject({occupation:'물리치료사',tenureText:'9년 6개월'});
  });

  it('does not treat a career-table endpoint followed by a diagnosis label as the event date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 상기 소속 사업장에 2006. 3. 1. 채용되어 진단일 기준 약 12년 정도(군 복무 기간 제외) 가전제품 조립업무 수행한 것으로 확인된다.</p><p>부서 이동 이력<br/>- 2006.03.~2007.01.30. 냉장고 제조/냉장고 side 프레임 체결</p></div>`);
    expect(parsed).toMatchObject({occupation:'가전제품 조립',tenureText:'12년'});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===10&&candidate.isPrimary)).toBe(false);
  });

  it('keeps a confirmed employment range when later schedule text mentions days off',()=>{
    const affiliated=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 소속 사업장에서 2014.11.12.~2015.03.20. 용접업무 수행하였으며, 근무형태는 주간고정근무로 일요일 격주로 휴무하고 연장근무도 하였다.</p></div>`);
    const prior=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>입사 전 근무력으로 2018. 10. 9. ∼ 2018. 10. 15. 타이어 제조업체에서 근무한 사실이 확인된다.</p></div>`);
    const shortTask=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 진단일 기준 만 63세 남성으로 2020.9.4.~2020.9.5.까지 ○○○○○(주)가 시공하는 주택재개발정비사업 현장에서 현장정리 및 청소작업을 수행하였으며 근무시간은 07:00~16:00으로 확인된다.</p></div>`);
    const leave=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 소속 사업장에서 2018.07.05.~2018.08.02.까지 병가 및 연차를 사용하여 근무 내용이 없었다.</p></div>`);
    expect(affiliated).toMatchObject({occupation:'용접',tenureText:'4개월'});
    expect(affiliated.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:4,confidence:'high',searchEligible:true})]));
    expect(prior.tenureText).toBeNull();
    expect(prior.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'7일',searchEligible:false,isPrimary:false})]));
    expect(shortTask).toMatchObject({occupation:'현장정리 및 청소작업',tenureText:'2일'});
    expect(shortTask.workProfile.tenureCandidates?.filter(candidate=>candidate.isPrimary)).toEqual([
      expect.objectContaining({text:'2일',months:1,kind:'current_employment',searchEligible:false}),
    ]);
    expect(leave.tenureText).toBeNull();
  });

  it('keeps the selected representative tenure candidate when duplicate prior evidence is suppressed',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 주식회사 ○○설비에서 2010.2.8.부터 2015.2.28.까지, ○○기업에서 2015.3.1.부터 2018.6.30.까지 약 8년 5개월 동안 광부들의 작업복 등 세탁, 장비 등 세척, 탈의실 등 청소업무를 수행해 온 사람이다.</p><p>원고는 약 8년 5개월 동안 위 업무를 수행하였다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'8년 5개월',workProfile:{tenureMonths:101}});
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.isPrimary)).toEqual([
      expect.objectContaining({months:101,kind:parsed.workProfile.tenureKind}),
    ]);
  });

  it('distinguishes confirmed history, prior statements and assignment periods from representative tenure',()=>{
    const insured=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2015년부터 대리석 시공 업무를 시작하였다는 진술이며, 고용보험 일용근로내역에서 2015.6 ~2017.6. 근무 이력 확인된다.</p></div>`);
    const prior=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><h4>나. 입사 전 근무력</h4><p>○ 2017. 10. 31.부터 개인사업을 하였음</p><p>○ 2018. 10. 9. ∼ 2018. 10. 15. 타이어 제조업체에서 근무 (진술)</p></div>`);
    const sameMonth=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 ㈜○○○○에서 2017년 10월 12일부터 20일까지 조경업무에 종사한 기록이 확인된다.</p></div>`);
    const assignment=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>5) 2017.5.1.~2017.5.31. 해상초소 근무지 배치로 주간에는 출입자 확인과 순찰 업무를 수행하였다.</p></div>`);
    expect(insured.tenureText).toBe('2년 1개월');
    expect(insured.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:25,confidence:'high',searchEligible:true})]));
    expect(prior.tenureText).toBeNull();
    expect(prior.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'7일',confidence:'low',searchEligible:false,isPrimary:false})]));
    expect(sameMonth.tenureText).toBeNull();
    expect(sameMonth).toMatchObject({occupation:'조경업무'});
    expect(sameMonth.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'9일',confidence:'high',searchEligible:false,isPrimary:false})]));
    expect(assignment.tenureText).toBeNull();
    expect(assignment.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:1,confidence:'high',searchEligible:true,isPrimary:false})]));
  });

  it('reads confirmed task careers without letting nearby review boilerplate suppress them',()=>{
    const reviewed=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>신청인의 진료기록과 근무시간 등을 검토한 결과, 신청상병은 인지되고 신청인은 의장설치 및 플랜트 압력용기 용접업무를 약 34년간 하였으며 장기간 반복 작업을 수행하였다.</p></div>`);
    const enumerated=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>신청인은 벨트 성형 및 연마작업 등 31년 정도 수행한 분으로 작업내용을 확인하였다.</p></div>`);
    const expert=parseArchiveDecisionHtml(`<div class="order"><h1>의학적 소견</h1><p>직업환경의학과 전문의는 업무관련성 평가에서 높음으로 평가하면서 11년 5개월간 용접원을 해 온 근로자로 확인하였다.</p></div>`);
    const current=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 각 가정에 방문하여 학습지 지도 및 상담 업무를 하는 학습지교사로 현재까지 약 16년간 해 왔으며 주 5일 근무하였다.</p></div>`);
    const confirmedOngoing=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>사업자등록증상 1992. 6. 4. 개업으로 확인되며, 해당 시기부터 공장 내에서 복층 유리제작, 운반, 컷팅 등의 업무를 약 28년간 해온 것으로 확인된다.</p></div>`);
    expect(reviewed).toMatchObject({occupation:'의장설치 및 플랜트 압력용기 용접',tenureText:'34년'});
    expect(enumerated.tenureText).toBe('31년');
    expect(expert).toMatchObject({occupation:'용접원',tenureText:'11년 5개월'});
    expect(current).toMatchObject({occupation:'학습지교사',tenureText:'16년'});
    expect(confirmedOngoing.tenureText).toBe('28년');
  });

  it('keeps claimant-stated task career searchable but non-representative',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 처음에는 목수로 창호작업을 하다가 판넬작업은 약 15년 정도 되었다는 진술이다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'15년',confidence:'low',searchEligible:true,isPrimary:false})]));
  });

  it('keeps a stated career interval searchable across every year without inventing a representative value',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>근무경력) 신청인은 총 미장경력이 30~40년 정도 된다고 진술하였다.</p></div>`);
    const colleagues=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>고인을 제외한 직원은 모두 입사한 지 채 1~2년이 지나지 않았다.</p></div>`);
    const candidate=parsed.workProfile.tenureCandidates?.find(item=>item.text==='30~40년');
    expect(parsed.tenureText).toBeNull();
    expect(candidate).toMatchObject({months:360,confidence:'low',searchEligible:true,isPrimary:false});
    expect(candidate?.searchMonths).toEqual(expect.arrayContaining([360,420,491]));
    expect(archiveSearchableTenureMonths(parsed.workProfile)).toEqual(expect.arrayContaining([360,420,491]));
    expect(parsed.occupation).toBe('미장공');
    expect(colleagues.workProfile.tenureCandidates).toEqual([]);
  });

  it('keeps separator-loss career lists, elapsed workplace tenure, claimant work years and compact year ranges searchable',()=>{
    const list=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직업력 - 재해자의 주장 : □□□□ 항공화물 접수 약6년 레미콘업체에서 차량배차업무 약3년 마트내에서 야채 진열관리 약2년</p></div>`);
    const elapsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>사업장 진술에 의하면 신청인이 □□에 근무한지 약 3개월에 불과하여 해당 기간을 기준으로 사상업무를 확인하였다.</p></div>`);
    const claimant=parseArchiveDecisionHtml(`<div class="order"><h1>신청인 주장</h1><p>신청인은 반복적으로 허리를 쓰고 직접 제품을 수작업으로 30년 넘게 하다보니 신청상병이 발병하였다고 주장한다.</p></div>`);
    const compact=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 1973년~86년 ○○에서 기계정비, 제작설치 업무를 수행하였고 이후 다른 사업장에서 근무하였다.</p></div>`);
    expect(list.tenureText).toBeNull();
    expect(list.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:72,searchEligible:true,isPrimary:false}),expect.objectContaining({months:36,searchEligible:true,isPrimary:false}),expect.objectContaining({months:24,searchEligible:true,isPrimary:false})]));
    expect(elapsed.tenureText).toBe('3개월');
    expect(claimant.tenureText).toBeNull();
    expect(claimant.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:360,searchEligible:true,isPrimary:false})]));
    expect(compact.tenureText).toBeNull();
    expect(compact.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:156,searchEligible:true,isPrimary:false})]));
  });

  it('reads a relative event endpoint and a confirmed post-treatment work range without extending closed ranges',()=>{
    const resumed=parseArchiveDecisionHtml(`<div class="order"><h1>진료기록 및 의학적 소견</h1><p>신청인은 2016.06.30.부터 다시 근무하기 시작하여 2017.03.06.까지 근무한 이력이 확인된다.</p><h1>인정 사실</h1><p>신청인은 만 62세 남성으로 2016.03.01.부터 상병 발병 전 날인 2016.06.11.까지 현장에서 형틀목공으로 형틀조립 작업 수행하였다.</p></div>`);
    const accident=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>망인은 사망일인 2016.10.15. 기준 69세 남성으로 1998.07.01.부터 사고일 현재까지 근무하였고 택시 운전기사업무를 담당하였다.</p></div>`);
    expect(resumed).toMatchObject({occupation:'형틀목공으로 형틀조립 작업',tenureText:'8개월'});
    expect(resumed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:3,searchEligible:true}),expect.objectContaining({months:8,searchEligible:true})]));
    expect(accident).toMatchObject({occupation:'택시운전기사',tenureText:'18년 3개월'});
  });

  it('structures remaining official career-table and subperiod tenure forms without promoting partial periods',()=>{
    const openCurrent=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2016.01.18. 상병을 진단받았다.</p><h1>인정 사실</h1><p>○ 근무기간<br/>- 2006~2012. 과거 사업장 근무<br/>- 2013.10.21.~2014.3.15. 중도퇴사<br/>※ 2014.03.17. 재입사 이전 근무기간(2006.12.01.-2013.10.11.)에는 2명 이상이 담당함.<br/>- 2014.3.17. ~ 재해발생일: 복직후 RFID 업무를 수행함</p></div>`);
    const currentCareer=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2018.11.30. 운전 중 상병이 발병하였다.</p><h1>인정 사실</h1><p>○ 현 직업력: 2017. 7. 16. ~ 재해일까지 버스운전<br/>○ 이전 직업력<br/>- 2016.5.24.~2017.5.24. 버스운전<br/>- 2015.4.12.~2016.4.12. 버스운전</p></div>`);
    const exactLabel=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>현 직장 근무기간: 2016.3.16.-2017.9.25.</p></div>`);
    const statedRole=parseArchiveDecisionHtml(`<div class="order"><h1>판단</h1><p>신청인은 동 사업장에서 약 6개월간 플라스틱 포장부에서 포장 업무를 수행하였다.</p></div>`);
    const documented=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 광업소 근무경력<br/>1972.3.20.-1982.10.10.(10년 6월) 후산부(노동보험, 경력증명서)<br/>산재직력정보(2년 8월)</p></div>`);
    const dust=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>분진종사경력: 1980.6.7.~2014.5.15.(33년 11월)</p></div>`);
    const partial=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>2017.10월초-2018.3월말까지 생산라인 TEST작업을 수행하였고, 행정실 발령 3개월만에 사무국으로 복귀하였다.<br/>2018. 9. 5. ~ 10. 16.일까지 18일간 근무하였다.</p></div>`);
    expect(openCurrent.tenureText).toBe('1년 10개월');
    expect(openCurrent.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:82,isPrimary:false,searchEligible:true})]));
    expect(currentCareer).toMatchObject({occupation:'버스운전',tenureText:'1년 4개월'});
    expect(currentCareer.workProfile.employmentHistory).toEqual(expect.arrayContaining([expect.objectContaining({startDate:'2016-05-24',endDate:'2017-05-24'}),expect.objectContaining({startDate:'2015-04-12',endDate:'2016-04-12'})]));
    expect(exactLabel.tenureText).toBe('1년 6개월');
    expect(statedRole).toMatchObject({occupation:'플라스틱 포장부 포장 업무',tenureText:'6개월'});
    expect(documented.tenureText).toBe('10년 6개월');
    expect(documented.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:32,searchEligible:true}),expect.objectContaining({months:126,searchEligible:true})]));
    expect(dust.tenureText).toBe('33년 11개월');
    expect(partial.tenureText).toBeNull();
    expect(partial.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:6,isPrimary:false,searchEligible:true}),expect.objectContaining({months:3,isPrimary:false,searchEligible:true}),expect.objectContaining({text:'18일',isPrimary:false,searchEligible:false})]));
  });

  it('keeps representative occupation and tenure on the same party in a multi-plaintiff decision',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>사건의 경위</h1><h4>가. 원고 1</h4><p>원고 1은 1979. 9. 28.부터 1984. 3. 31.까지 약 4년 6개월간 대한석탄공사 광업소에서 채탄보조공으로 근무하였고, 1992. 10. 16.부터 1992. 10. 18.까지 3일간 터널신설 공사현장에서 착암공으로 근무하다가 퇴직하였다.</p><h4>나. 원고 2</h4><p>원고 2는 1973. 6. 1.부터 1989. 11. 1.까지 약 16년 5개월간 광업소에서 굴진공으로 근무하였고, 1992. 8. 4.부터 1992. 8. 19.까지 16일간 터널신설 공사현장에서 착암공으로 근무하다가 퇴직하였다.</p></div>`);
    const mixedPatterns=parseArchiveDecisionHtml(`<div class="order"><h1>사건의 경위</h1><h4>가. 원고 1</h4><p>원고 1은 재해일(1984. 3. 31.) 기준 광업소에 1979. 9. 28. 입사하여 채탄보조공 업무를 수행하였다.</p><h4>나. 원고 2</h4><p>원고 2의 직종: 굴진공<br/>근무기간: 약 16년 5개월</p></div>`);
    expect(parsed).toMatchObject({occupation:'채탄보조공',tenureText:'4년 6개월'});
    expect(parsed.workProfile.occupationEvidence?.[0]?.quote).toContain('원고 1은');
    expect(parsed.workProfile.tenureEvidence?.[0]?.quote).toContain('원고 1은');
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({months:197,isPrimary:false,searchEligible:true})
    ]));
    expect(mixedPatterns).toMatchObject({occupation:'채탄보조공',tenureText:'4년 6개월'});
    expect(mixedPatterns.workProfile.occupationEvidence?.[0]?.quote).toContain('원고 1은');
    expect(mixedPatterns.workProfile.tenureEvidence?.[0]?.quote).toContain('원고 1은');
  });

  it('uses a stated entry-line tenure and keeps pre-entry history out of current employment',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2021. 6. 15. 작업 중 무릎 통증이 발생하였다.</p><h1>인정 사실</h1><h4>가. 근로관계</h4><p>○ 채용일자 : 2013. 7. 15.(7년 11개월, 과거 산재이력 약8개월 포함)</p><p>○ 직종 : 생산직(생산관리팀)</p><h4>나. 입사 이전 근무이력</h4><p>○ 2012. 6. 11. ~ 2012. 7. 11. ㈜○○○</p><p>신청인은 약 7년 11개월 정도 몰드 교체 업무를 수행하였다.</p></div>`,null,{decidedOn:'2021-08-25'});
    expect(parsed).toMatchObject({occupation:'생산직(생산관리팀)',tenureText:'7년 11개월'});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===97)).toBe(false);
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:1,kind:'prior_employment',isPrimary:false})]));
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===1&&candidate.kind==='current_employment')).toBe(false);
  });

  it('prefers explicit career-table durations, preserves day precision and avoids current-employment duplicates',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><h4>가. 근로관계 및 담당업무</h4><p>○ 근무기간 : 2019.12.01.~2021.03.31</p><h4>다. 기타 조사내용</h4><h4>1) 직업력</h4><p>○ 2019.12.01.~2021.03.31.(근무기간: 1년4개월), ○○, 사회복지사</p><p>○ 2019.08.19.~2019.11.30.(근무기간: 3개월 12일), ○○○○, 사회복지사</p><p>○ 2018.11.01.~2019.01.31.(근무기간: 3개월), □□□, 사회복지사</p><p>⇒ 직종별 근무기간: 사회복지사 3년 3월 / 보육교사 8년 7월</p></div>`);
    expect(parsed.tenureText).toBe('3년 3개월');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===15)).toBe(false);
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'1년 4개월',months:16,kind:'current_employment'}),expect.objectContaining({text:'3개월 12일',months:3,kind:'prior_employment'})]));
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===3&&candidate.kind==='current_employment')).toBe(false);
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===39&&candidate.kind==='current_employment')).toBe(false);
    expect(parsed.workProfile.employmentHistory).toEqual(expect.arrayContaining([expect.objectContaining({startDate:'2019-12-01',endDate:'2021-03-31',durationMonths:16})]));
  });

  it('preserves the primary marker when a same-month candidate has more source precision',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직종별 근무기간: 용접원 11년 4개월</p><p>총 근무기간: 11년 4개월 28일</p></div>`);
    expect(parsed).toMatchObject({tenureText:'11년 4개월',workProfile:{tenureMonths:136,tenureKind:'total_employment'}});
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.isPrimary)).toEqual([
      expect.objectContaining({text:'11년 4개월 28일',months:136,kind:'total_employment'}),
    ]);
  });

  it('extracts an objectively verified role and uses the source-stated month endpoint',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>신청 상병 ‘L4-5 디스크,파열’은 업무상 질병으로 인정되지 아니한다.</p><h1>인정 사실</h1><p>2) 직업력 : 객관적 자료로 입증된 신청인의 미화원 업무 종사 기간은 1년 11개월임.</p><h1>위원회 판단 및 결론</h1><p>신청인은 2019년 3월에 이 사건 사업장에 입사하여 2021년 1월까지 미화업무를 행하였으며 이전 직력도 확인하였다.</p></div>`,null,{decidedOn:'2021-05-21'});
    expect(parsed).toMatchObject({occupation:'미화원',tenureText:'1년 11개월',workProfile:{tenureKind:'current_employment'}});
    expect(parsed.diseaseProfile.diseaseName).toBe('L4-5 디스크,파열');
    expect(parsed.workProfile.employmentHistory).toEqual(expect.arrayContaining([expect.objectContaining({startDate:'2019-03-01',endDate:'2021-01-01',durationMonths:23})]));
    const current=parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.months===23&&candidate.kind==='current_employment')??[];
    expect(current).toHaveLength(1);
    expect(current[0]?.evidence[0]?.quote).toContain('2021년 1월까지');
  });

  it('does not promote a one-week workday count over the actual employment tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>고인은 2019. 11. 9. 재직 중 사망하였다.</p><h1>인정 사실</h1><p>- 입사일자 : 2018. 11. 1.</p><p>- 담당업무: 건설현장 안전감시(직책: 대원)</p><p>- 1주간(2019.11.01.~2019.11.07.) 근무일수 6일, 총 업무시간 54시간</p></div>`);
    expect(parsed).toMatchObject({occupation:'대원',tenureText:'1년'});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.text==='6일')).toBe(false);
  });

  it('does not extend a disaster-date current-work statement to the later decision date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 재해일 기준 만 36세 남성으로, 현 사업장에는 2008.01.01.부터 근무하였으며 주간근무로 확인된다.</p><p>신청인은 2008.01.01.부터 2014.02.04.까지 스프레이 보조 및 스프레이 작업을 수행하였고 2014.02.05.~2017.11.15. 기간은 파워툴크리닝 작업을 수행하였다.</p><h1>위원회 판단 및 결론</h1><p>스프레이 도장 보조 및 사수업무 6년, 도장 전처리 파워 그라인딩 3년 10개월 등 통산 9년 10개월간 근무하였다.</p></div>`,null,{decidedOn:'2018-02-13'});
    expect(parsed.occupation).toBe('스프레이 보조 및 스프레이 작업');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===121)).toBe(false);
  });

  it('rejects post-retirement elapsed time and preserves certified month-day tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>경력증명서에 의하면 신청인은 2013.8.21.부터 2013.10.11.까지 약 1월 21일간 채광팀에서 장공천공 업무를 수행하였다.</p><h1>위원회 판단 및 결론</h1><p>신청인이 광업소에서 11년 이상 어깨 부위의 부담 업무를 수행하였다.</p><p>팔꿈치 부위 상병은 퇴직후 3년이상 경과되어 진단되었다.</p></div>`);
    expect(parsed.tenureText).toBe('11년 이상');
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'1개월 21일',kind:'prior_employment',isPrimary:false})]));
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===36||candidate.kind==='current_employment')).toBe(false);
  });

  it('prioritizes the additional disease under review and its directly stated work career',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>청구취지</h1><p>청구인은 추가상병 불승인 처분의 취소를 구한다.</p><h1>이 유</h1><p>청구인은 상병명‘우측 원발성 무릎 관절증, 좌측 회전근개증후군, 우측 내측상과염, 우측 외측상과염’을 추가로 진단받고 원처분기관에 추가상병 승인 신청을 하였다.</p><p>청구인은 2002년 업무상 재해로 상병명‘요추간판탈출증(제4-5번간)’을 승인받았다.</p><p>청구인은 1985. 7. 24. ○○○○○(주)에 입사하여 약 32년 5개월간 제관작업(절단, 곡직, 사상, 조립)을 수행하다 2017. 12. 31. 퇴직하였다.</p><p>환자는 현장직으로 10년 넘게 근무하신 분이다.</p></div>`);
    expect(parsed).toMatchObject({
      occupation:'제관작업(절단, 곡직, 사상, 조립)',
      tenureText:'32년 5개월',
      diseaseProfile:{diseaseName:'우측 원발성 무릎 관절증, 좌측 회전근개증후군, 우측 내측상과염, 우측 외측상과염'},
    });
  });

  it('does not turn an intermittent multi-employer start year into current-workplace tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2021.04.07. 현장 업무 중 뇌경색이 발병하였다.</p><h1>인정 사실</h1><p>○ 입사일: 2020.07.07. (발병일까지 9개월)</p><p>○ 담당 업무: 현장관리 업무</p><p>○ 2018.06.12.~2019.02.13. ㈜○○ / 4대보험</p><h1>위원회 판단 및 결론</h1><p>신청인은 1998년부터 건설업체를 달리하여 근무한 사실이 확인되고, 상병발생현장에서는 2020년 7월 7일부터 상병발병일까지 약 9개월간 현장관리자로 근무한 사실이 확인된다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'현장관리 업무',tenureText:'9개월'});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===279)).toBe(false);
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.months===9&&candidate.kind==='current_employment')).toHaveLength(1);
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===8)).toMatchObject({kind:'total_employment',isPrimary:false});
  });

  it('uses source-stated tenure instead of a conflicting event-date calculation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2016.12.29. 작업 중 어깨 통증이 발생하였다.</p><h1>인정 사실</h1><p>신청인은 현 사업장에 2015.06.01. 입사하여 약 10개월간 근무하였다.</p><p>동업무 경력 : 약 6년 근무경력이 확인된다.</p><p>고용보험에서는 2008년 1년간, 그리고 2013년 10월부터 고용이 확인됨. 고용보험에서 확인되는 근무기간은 약 4년 미만이다.</p><h1>위원회 판단 및 결론</h1><p>신청인은 소속 사업장에 2015.06.01. 입사하여 약 10개월간 보일러 시공 업무를 수행하였으며, 입사 이전 동 업무 경력은 약 6년으로 확인된다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'보일러 시공 업무',tenureText:'10개월'});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>[18,38].includes(candidate.months))).toBe(false);
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===10&&candidate.kind==='total_employment')).toBe(false);
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'4년 미만',months:48})]));
  });

  it('reads a same-year abbreviated current range without promoting intermittent career spans',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 직종 : (910)건설 및 광업 단순 종사원</p><p>○ 근무기간 : 2021. 5. 1.~6. 28.</p><p>○ 1993년 08월 21일~1995년 09월 30일 : ○○(주), 택시운전(국민연금)</p><p>○ 1996년 01월 15일~2003년 02월 27일 : ○○(합자), 택시운전(국민연금)</p><p>○ 2005년 11월~2021년 6월 : ○○(주) 외 다수 건설현장, 형틀목공 일용</p><p>- 2005년 11월~2021년 4월까지 총 1,567일 근무</p><p>- 객관적인 자료에서 확인되는 건설일용직 근무기간 약 8년</p></div>`);
    expect(parsed).toMatchObject({occupation:'건설 및 광업 단순 종사원',tenureText:'8년'});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({text:'1개월 27일',months:1,searchMonths:[1,2],kind:'current_employment',isPrimary:false}),
      expect.objectContaining({months:25,kind:'total_employment'}),
      expect.objectContaining({months:85,kind:'total_employment'}),
    ]));
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>[25,85,186,188,192].includes(candidate.months)&&candidate.kind==='current_employment')).toBe(false);
    expect(parsed.workProfile.employmentHistory).toEqual(expect.arrayContaining([expect.objectContaining({startDate:'2021-05-01',endDate:'2021-06-28'})]));
  });

  it('keeps transfer-assignment periods searchable without replacing the overall court-case tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 피고보조참가인 소속 근로자로서, 2007. 2. 26.경 ○○병원에서 '심한 스트레스에 대한 반응 및 적응 장애, 수면 개시 및 유지 장애(불면증)'(이하, '이 사건 상병'이라 한다) 진단을 받은 후 피고에게 요양을 신청하였다.</p><p>원고는 1997. 10. 3. 피고보조참가인에 입사한 후 노동조합 활동을 하면서 겪은 부당전보 등으로 정신적 고통을 당하여 2007. 2. 26.경 이 사건 상병을 진단받기에 이르렀다.</p><p>원고는 1997. 10. 3. 피고보조참가인에 입사하여 공무부서, 생산부서에서 근무하던 중 2004. 10. 6.부터 노동조합 지회 부회장으로 근무하게 되었다.</p><p>원고는 2005. 1. 4.부터 생산부서에서 공무부로 전환 배치되어 근무하다가, 재요양을 위하여 2005. 6. 21.부터 2006. 2. 28.까지 휴직하였다.</p></div>`);
    expect(parsed.diseaseProfile.diseaseName).toBe('심한 스트레스에 대한 반응 및 적응 장애, 수면 개시 및 유지 장애(불면증)');
    expect(parsed).toMatchObject({tenureText:'9년 4개월',workProfile:{tenureMonths:112,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({months:13,kind:'assignment',isPrimary:false,searchEligible:true}),
    ]));
  });

  it('rejects a decision-date calculation when the source states a shorter event-date tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2018. 3. 17. 작업 중 어깨 통증이 발생하였다.</p><h1>인정 사실</h1><p>현 사업장에는 2013. 06. 01. 입사하여 재해발생일인 2018. 03. 17.까지 약 4년 9개월간 근무하였다.</p></div>`,null,{decidedOn:'2018-11-01'});
    expect(parsed).toMatchObject({tenureText:'4년 9개월',workProfile:{tenureMonths:57,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===65)).toBe(false);
  });

  it('normalizes slash-separated disease names and excludes monthly days-off cadence from tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>신청 상병 “요추간판탈출증 요추4/5, 요추간판탈출증 요추5/천추1번”은 업무상 질병으로 인정되지 아니한다.</p><h1>인정 사실</h1><p>근무형태는 1개월에 8~9일 휴무하는 교대근무이다.</p><h1>진료기록 및 의학적 소견</h1><p>현재 요양병원에서 약 5개월 근무한 것으로 확인된다.</p></div>`);
    expect(parsed.diseaseProfile.diseaseName).toBe('요추간판탈출증 요추4/5, 요추간판탈출증 요추5/천추1번');
    expect(parsed.tenureText).toBe('5개월');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.evidence.some(evidence=>evidence.quote.includes('1개월에 8~9일 휴무')))).toBe(false);
  });

  it('keeps a claimant-stated long-service period searchable when a plain-text subheading is embedded in reasoning',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이 유</h1><p>2. 청구인 주장 청구인의 주장 취지는 아래와 같다. 1980. 5. 1. 입사하여 39년간 사고 없이 장기근속 하였다. 사고 이후 귀의 이상 증상이 발생하였다.</p><p>3. 쟁점 및 사실관계 이 사건 추가상병의 업무관련성을 검토한다.</p></div>`,null,{decidedOn:'2019-01-01'});
    expect(parsed.tenureText).toBe('39년');
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({months:468,kind:'stated',confidence:'low',searchEligible:true}),
    ]));
  });

  it('extracts a confirmed long-service activity list stated after an entry event',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>5. 사실관계 심사결정서 등 관련 자료상 확인되는 사실관계는 다음과 같다.</p><p>가. 청구인은 이 사건 사업장 조선사업부에 입사하여 약 30년간 용접, 취부, 사상, 족장 설치, 철 의장 등을 수행하면서 어깨 부위의 신체 부담업무로 인해 승인 상병을 진단받았다.</p><p>나. 청구인은 이 사건 사업장에서 1987. 6. 2.부터 2017. 12. 31.까지 근무한 것으로 확인된다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'30년',occupation:'용접, 취부, 사상, 족장 설치, 철 의장'});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({months:360,kind:'current_employment',confidence:'high',searchEligible:true}),
      expect.objectContaining({months:366,kind:'current_employment',searchEligible:true}),
    ]));
  });

  it('reads the standard review-decision disease label and an occupation followed by 각각 근무',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>청구인의 심사청구를 기각한다.</p><h1>이 유</h1><p>청구인은 2018. 1. 5. 상병명 ‘진폐의증’을 진단받고 원처분기관에 진폐요양급여 등을 신청하였다.</p><p>청구인은 2011. 1. 1.~2011. 12. 31., 2013. 1. 1.~2013. 12. 31. 각 사업장에서 석공으로 각각 근무한 이력이 노동보험 전산자료에서 확인된다.</p><p>40년 넘게 석재가루에 노출되어 작업을 수행하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'석공',tenureText:'40년 넘게',diseaseProfile:{diseaseName:'진폐의증'}});
    expect(parsed.diseaseProfile.evidence[0]?.quote).toContain('상병명 ‘진폐의증’');
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.months===11).every(candidate=>candidate.kind!=='current_employment')).toBe(true);
  });

  it('reads a subject role before a long incident narrative and a recorded total exposure career',()=>{
    const role=parseArchiveDecisionHtml(`<div class="order"><h1>이 유</h1><p>청구인은 교회 건물관리 및 차량 운전직으로 근무하던 자로서 천정 전기 배선 작업을 위해 점검구를 통하여 올라갔다가 내려올 때 통증을 느꼈다는 재해경위로 상병명 ‘우측 견관절 회전근개 파열’을 진단받아 최초요양 신청을 하였다.</p></div>`);
    const exposure=parseArchiveDecisionHtml(`<div class="order"><h1>이 유</h1><p>노동보험 전산자료상 확인되는 분진 직력은 총 16년 8월이며, 그 세부내역은 다음과 같다.</p><p>고인은 약 20년간 석재업에 종사하였다고 주장하였다.</p></div>`);
    expect(role).toMatchObject({occupation:'교회 건물관리 및 차량 운전직',diseaseProfile:{diseaseName:'우측 견관절 회전근개 파열'}});
    expect(exposure).toMatchObject({tenureText:'16년 8개월',workProfile:{tenureMonths:200,tenureKind:'exposure'}});
  });

  it('prefers the diagnosis in the same employment paragraph over a later death date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>고인은 2016. 1. 4.부터 이 사건 사업장에서 생산부 공정 근로자로 근무하였다. 고인은 2020. 8. 7. 의료기관에서 ‘미만성 대B세포 림프종’(이하 ‘이 사건 상병’이라고 한다)을 진단받아 요양급여를 신청하였다.</p><p>고인은 심사청구 절차가 진행되던 중인 2021. 11. 3. 사망하였다.</p><p>고인의 근무기간: 2016. 1. 4. ~ 2020. 8. 7.</p></div>`);
    expect(parsed.diseaseProfile.diseaseName).toBe('미만성 대B세포 림프종');
    expect(parsed).toMatchObject({tenureText:'4년 7개월',workProfile:{tenureMonths:55}});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===69)).toBe(false);
  });

  it('removes a legal alias from a labeled disease and reads 업무를 수행하던 직무',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 이 사건 공사현장에서 현장관리감독업무를 수행하던 사람이다.</p><p>상병명: '제5-6 경추골절, 제6경추 후궁 골절'(이하 '이 사건 상병'이라 한다)</p></div>`);
    expect(parsed).toMatchObject({occupation:'현장관리감독',diseaseProfile:{diseaseName:'제5-6 경추골절, 제6경추 후궁 골절'}});
  });

  it('uses a stated duration beside a career range instead of the lower date-difference fragment',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>경력확인서에 의하면 1971년 10월 14일부터 1979년 2월 28일까지 약 7년 4월간 채탄보조부, 1979년 3월 1일부터 1980년 1월 31일까지 11개월간 채탄선산부, 1980년 2월 1일부터 1980년 9월 30일까지 8개월간 채탄보조부로 근무하여 총 8년 11월간 광원으로 근무하였다.</p></div>`);
    expect(parsed.tenureText).toBe('8년 11개월');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===10&&candidate.kind==='current_employment')).toBe(false);
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:11})]));
  });

  it('keeps complete parenthesized occupations and source-stated career-row durations',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>- 직종 : 버스기사(여행사)</p><p>- 입사일 : 2008.10.02./퇴직 2017.01.01.</p><p>- 2017.11.1.~2019.12.20.(2년1개월) ㈜○○○○, 생활폐기물 수거</p><p>- 2014.7.1.~2017.10.31.(3년4개월) ㈜□□□□, 생활폐기물 수거</p></div>`);
    expect(parsed).toMatchObject({occupation:'버스기사(여행사)',tenureText:'8년 2개월'});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({text:'2년 1개월',months:25,kind:'prior_employment',isPrimary:false}),
      expect.objectContaining({text:'3년 4개월',months:40,kind:'prior_employment',isPrimary:false}),
    ]));
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===104)).toBe(false);
  });

  it('reads Law Open Data disease series, approved injuries and multi-role careers',()=>{
    const stroke=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2005. 10. 1. 정보처리 사업을 영위하는 회사에 입사하여 사업관리, 품질관리 등의 업무를 담당하는 사업관리자로 근무하던 사람이다.</p><p>원고는 2015. 1. 26.부터 2016. 6. 15.까지를 개발 기간으로 하는 프로젝트에서 사업관리자 업무를 수행하여 오던 중, 2015. 11. 6. ‘허혈성 뇌졸중’, ‘비파열성 대뇌혈관 박리’(이하 통틀어 ‘이 사건 상병’이라 한다) 진단을 받았다.</p><p>대법원 2012. 4. 13. 선고 2011두30014 판결은 질병과 업무의 인과관계를 판시하였다.</p></div>`);
    const injury=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 건축공사 현장에서 근무하던 중 추락하는 사고를 당하여 우측 제2늑골 골절 등의 상병이 발병하였고, 피고로부터 위 상병에 대한 요양을 승인받았다.</p></div>`);
    const multi=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1985. 1.경부터 2018. 3. 31.까지 회사 및 협력업체에서 선탄원, 분석원 등으로 근무한 사람으로, 2019. 9. 20. ‘양측 견관절 견쇄관절증, 우측 견관절 회전근개 건증, 우측 주관절 외상과염’을 진단받아 피고에게 요양급여 신청을 하였다.</p></div>`);
    expect(stroke).toMatchObject({occupation:'사업관리자',tenureText:'10년 1개월',diseaseProfile:{diseaseName:'허혈성 뇌졸중, 비파열성 대뇌혈관 박리'}});
    expect(stroke.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:16,kind:'assignment',isPrimary:false})]));
    expect(injury.diseaseProfile.diseaseName).toBe('우측 제2늑골 골절');
    expect(multi).toMatchObject({occupation:'선탄원, 분석원',diseaseProfile:{diseaseName:'양측 견관절 견쇄관절증, 우측 견관절 회전근개 건증, 우측 주관절 외상과염'}});
  });

  it('uses the same-sentence application diagnosis and exact short work-to-accident range',()=>{
    const hearing=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1996. 4. 16.부터 회사 내 다수의 협력업체에 입사하여 포설 및 샤클체결 등 업무를 수행하던 사람으로, 2019. 2. 27. ‘양측 감각신경성 난청’(이하 ‘이 사건 상병’이라 한다) 진단을 받아 같은 해 장해급여를 청구하였다.</p><p>난청 발병이 처음 확인된 시점은 2017. 5. 27.이다.</p></div>`);
    const foreman=parseArchiveDecisionHtml(`<div class="order"><h1>사건개요</h1><p>청구인은 건설공사의 현장 작업반장으로 2010. 6. 26.부터 작업을 해오다가 2010. 7. 24. 업무상 재해가 발생하여 요양을 신청하였다.</p></div>`);
    expect(hearing).toMatchObject({occupation:'포설 및 샤클체결 등',tenureText:'22년 10개월',diseaseProfile:{diseaseName:'양측 감각신경성 난청'}});
    expect(foreman).toMatchObject({occupation:'현장 작업반장',tenureText:'29일'});
    expect(foreman.workProfile.tenureCandidates?.[0]).toMatchObject({months:1,searchEligible:false});
  });

  it('uses source-stated workdays in insured career rows instead of calendar elapsed months',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이 유</h1><p>업무경력(고용보험)</p><p>- 2013. 2. 3.~2015. 5. 20.(47일) ○○○○○ 등</p><p>- 2011. 10. 1.~2012. 1. 31.(4개월) ○○갈비</p></div>`);
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({text:'47일',months:2,kind:'prior_employment',searchEligible:true}),
      expect.objectContaining({text:'4개월',months:4,kind:'prior_employment',searchEligible:true}),
    ]));
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===27&&candidate.evidence.some(evidence=>evidence.quote.includes('47일')))).toBe(false);
  });

  it('reads a disease alias nested after a diagnostic descriptor',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 진료를 받은 결과 '제6-7경추간 추간판탈출증(골성디스크)(이하 '이 사건 상병'이라 한다)' 의 진단을 받았다.</p></div>`);
    expect(parsed.diseaseProfile.diseaseName).toBe('제6-7경추간 추간판탈출증(골성디스크)');
  });

  it('prefers a confirmed whole-workplace career over a shorter final-role period',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>34년간 동일 작업장에서 근무한 이력이 확인된다.</p><p>청구인은 안전관리 업무를 10년간 종사한 자이다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'34년',workProfile:{tenureMonths:408,tenureKind:'total_employment'}});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:120,isPrimary:false})]));
  });

  it('treats a confirmed mining career as exposure tenure and aligns its occupation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>위원회 판단 및 결론</h1><p>신청인은 11년 4개월간 광업소에서 채탄부로 근무하였고, 2018년 7월 원발성 폐암 진단을 받았다. 광업소 채탄 작업에서는 결정형 유리규산, 라돈, 디젤엔진 배출물질에 노출된다.</p><p>근무기간: 1993. 3. 11. ~ 2001. 11. 1.</p></div>`);
    expect(parsed).toMatchObject({occupation:'채탄부',tenureText:'11년 4개월',workProfile:{tenureMonths:136,tenureKind:'exposure'}});
  });

  it('reads every quoted application disease including 마비 and 방아쇠 손가락 labels',()=>{
    const paralysis=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>신청인이 요양급여 신청한 상병명 “안면마비”는 업무상 질병으로 인정되지 아니한다.</p></div>`);
    const triggerFinger=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>신청인이 요양급여 신청한 상병 "좌측 제3 방아쇠 손가락, 우측 제3 방아쇠 손가락"은 인정되고, "좌측 제4 방아쇠 손가락, 우측 제4 방아쇠 손가락"은 인정되지 아니한다.</p></div>`);
    expect(paralysis.diseaseProfile.diseaseName).toBe('안면마비');
    expect(triggerFinger.diseaseProfile.diseaseName).toBe('좌측 제3 방아쇠 손가락, 우측 제3 방아쇠 손가락, 좌측 제4 방아쇠 손가락, 우측 제4 방아쇠 손가락');
  });

  it('prefers confirmed current-workplace entry-to-event tenure over prior-table aggregates',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>- 2013.11.01.~2014.07.31. / △△△ / 컴퓨터작업 / 계약직업무용역계약서</p><p>- 2011.12.01.~2013.08.31. / ◇◇◇ / 컴퓨터작업 / 계약직업무용역계약서</p><h1>위원회 판단 및 결론</h1><p>신청인은 고용보험자료 상 현사업장에서 2014.09.29. 입사하여 재해일(2019.10.23.)까지 프로그래머로 근무하였다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'5년',workProfile:{tenureMonths:60,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:29,kind:'total_employment',isPrimary:false})]));
  });

  it('keeps claimant career estimates from replacing a confirmed six-month current tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 동 사업장에 2019.04.08. 입사하여 약6개월간 제관보조업무를 수행하였으며, 입사이전 동일 직력은 약2년 3개월, 조선소 파워공 약2년 6개월, 도장공으로 약1년 1개월간 업무를 수행한 이력이 확인되나, 신청인은 제관보조 약7~8년, 조선소 파워공 약10년, 자동차 도장공 약10년이라는 진술이다.</p><p>재해일: 2019.10.08.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'6개월',workProfile:{tenureMonths:6,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===168)?.isPrimary).not.toBe(true);
  });

  it('does not mistake an assignment start ending at diagnosis for the diagnosis date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2019.01.04. 얼굴 마비 증상을 느꼈고 2019.01.11. 안면마비 진단을 받았다.</p><h1>인정 사실</h1><p>신청인은 상기 소속 사업장에서 1997.04.28. 입사하여 1997.04.28.~2017.09.30.까지 자동차 도장업무를, 2017.10.30.부터 진단일까지 노동조합 전임자 업무를 수행하였다.</p><p>2018.10.16.~진단일까지 노동조합 실장으로 근무하였다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'21년 8개월',workProfile:{tenureMonths:260,tenureKind:'current_employment'}});
  });

  it('reads unquoted court diseases, performed duties and whole same-work careers without medical ranges',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>청구취지</h1><p>원고는 경추 제4-5, 5-6, 6-7번 간 추간판탈출증 요양불승인 처분에 관하여 취소를 요구하였다.</p><h1>이유</h1><p>원고의 업무가 재봉틀 앞에 앉아 고개를 숙인 자세에서 양손으로 재료를 잡고 힘을 주어 접거나 밀고 당기면서 재봉 작업을 하는 것으로 경추에 부담이 가는 업무이다.</p><p>원고는 2005. 8. 16. ○○산업에 입사하기 전에도 1년 2개월 동안 같은 업무를 한 적이 있어 2009. 8. 5. 처음 경추 부위에 대한 치료를 받기 전에 5년 2개월간 이러한 업무를 하였다.</p><p>원고가 2009. 8. 18.부터 2009. 8. 29.까지 12일간 ○○병원에서 입원 및 통원치료를 받았다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'재봉 작업',tenureText:'5년 2개월',diseaseProfile:{diseaseName:'경추 제4-5, 5-6, 6-7번 간 추간판탈출증'},workProfile:{tenureKind:'total_employment'}});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({months:14,kind:'prior_employment',isPrimary:false})]));
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.evidence.some(evidence=>evidence.quote.includes('입원 및 통원치료')))).toBe(false);
  });

  it('reads quoted injury and aliased death-cause diseases plus modern contract roles',()=>{
    const injury=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 환경미화원으로 입사하여 작업하다가 재해를 당하여 '우측 경·비골 개방성 골절 및 우측 하지 비골 신경마비'의 상병을 입고 요양을 하였다.</p></div>`);
    const death=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>부검 결과 사인은 '심혈관질환(고혈압성 및 관상동맥 경화성 허혈성 심질환, 심근경색)'(이하 '이 사건 상병'이라 한다)으로 확인되었다.</p><p>망인은 기술직 촉탁사원(계약직)으로 재입사하였다.</p></div>`);
    const inspector=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>망인은 방폭검사 코디네이터로서 전에는 현장 검사업무를 했으나 발병 직전에는 검사원을 배분하는 업무를 주로 하였다.</p></div>`);
    expect(injury.diseaseProfile.diseaseName).toBe('우측 경·비골 개방성 골절 및 우측 하지 비골 신경마비');
    expect(death).toMatchObject({occupation:'기술직 촉탁사원',diseaseProfile:{diseaseName:'심혈관질환(고혈압성 및 관상동맥 경화성 허혈성 심질환, 심근경색)'}});
    expect(inspector.occupation).toBe('방폭검사 코디네이터');
  });

  it('excludes process cadence and report-writing windows from tenure candidates',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>신청인은 입사 후 약 36년 4개월간 배관설치 및 기계조립 업무를 수행하였다.</p><p>약 6개월에 한 번씩 업무가 바뀌는 순환 공정이었다.</p><p>2013. 5. 23.부터 2013. 5. 29.까지 1주일 동안 감사대비 보고서를 작성하였다.</p></div>`);
    expect(parsed.tenureText).toBe('36년 4개월');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===6)).toBe(false);
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.evidence.some(evidence=>evidence.quote.includes('감사대비 보고서')))).toBe(false);
  });

  it('prefers objectively confirmed and reviewed total careers over claimant estimates and component periods',()=>{
    const construction=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청자는 1998년부터 건설현장 일용직 근로 경력을 포함하여 총 건설현장 근무 경력이 20년 이상임을 주장함.</p><p>조사된 내용상 신청인은 다수의 건설현장에서 재해발생일까지 약 16년 5개월 정도 형틀목공으로 업무를 수행하였다.</p></div>`);
    const mining=parseArchiveDecisionHtml(`<div class="order"><h1>위원회 판단 및 결론</h1><p>신청인의 업무내용 검토 결과, 신청인은 14년 4개월간 광업소에서 기관차 운전원, 굴진 후산부, 채탄보조원으로 근무하였다.</p><p>신청인은 경석처리 2년, 채탄 13년, 굴진 7년 등 총 23년 이상 근무하면서 굴진 및 채탄 작업을 하였다.</p></div>`);
    expect(construction).toMatchObject({occupation:'형틀목공',tenureText:'16년 5개월',workProfile:{tenureMonths:197}});
    expect(construction.workProfile.tenureCandidates?.find(candidate=>candidate.months===240)).toMatchObject({kind:'stated',isPrimary:false});
    expect(mining).toMatchObject({tenureText:'23년 이상',workProfile:{tenureMonths:276,tenureKind:'total_employment'}});
  });

  it('does not turn prior treatment rows or same-day entry accidents into employment tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>과거 재해 및 요양 이력</p><p>- 2009. 7. 16. ~ 2009. 8. 27. (43일) : 현존 무릎관절 연골의 찢김</p><p>- 요양기간 : 2013. 3. 19. ~ 2013. 10. 10.</p><p>입사일자 : 2019. 5. 20. (입사당일 기계톱 사고를 당하여 현재 산재로 요양중에 있음.)</p></div>`,null,{decidedOn:'2020-05-20'});
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates).toHaveLength(0);
  });

  it('aligns the representative occupation with its tenure evidence and reads an aliased diagnosis noun phrase',()=>{
    const work=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 소속 사업장에 입사하여 약 2년 9개월 정도 떡 제조 업무에 종사한 것으로 확인된다.</p><p>입사 이전에는 다른 사업장에서 약 1년 9개월간 홀서빙 업무에 종사하였다.</p></div>`);
    const disease=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 업무를 수행하다 병원으로 후송되어 "자발성 뇌내출혈, 우측기저핵"(이하 '이 사건 상병'이라 한다)의 진단을 받았다.</p><p>발병 전 1주일 동안의 근무일수는 5일이었다.</p><p>4일간은 동료의 업무대체자로 대신 업무를 처리하였다.</p></div>`);
    expect(work).toMatchObject({occupation:'떡 제조 업무',tenureText:'2년 9개월'});
    expect(disease.diseaseProfile.diseaseName).toBe('자발성 뇌내출혈, 우측기저핵');
    expect(disease.workProfile.tenureCandidates?.some(candidate=>candidate.text==='5일')).toBe(false);
    expect(disease.workProfile.tenureCandidates?.filter(candidate=>candidate.text==='4일').every(candidate=>candidate.kind!=='current_employment')).toBe(true);
  });

  it('prefers the current mold-repair task over a prior material-shipping role',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2016.10.17. 금형반 파트에 입사하여 약 2년 6개월 간 금형수리, 연마 및 선반 작업 등을 수행하였다.</p><p>입사 이전 근무이력: 2015.11.20.~2016.08.01. 자재관리 및 제품 출하 업무 담당</p></div>`);
    expect(parsed).toMatchObject({occupation:'금형 수리·연마·선반 작업',tenureText:'2년 6개월'});
  });

  it('separates workload lookbacks and decision-date fallbacks from searchable tenure',()=>{
    const workload=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1987. 12. 31. 공단에 입사하여 파트 과장으로 근무하였다.</p><p>이 사건 상병 발생일 약 1개월 이전의 원고의 초과근무는 정산 마감일 직전에 분포하였다.</p></div>`,null,{decidedOn:'2012-01-01'});
    const lawsuit=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 1997. 4. 2. 회사에 입사하여 시내버스 운전기사로 근무해 왔는데 2014. 12. 20. 운행 중 의식을 잃고 쓰러졌다.</p><p>소송계속 중이던 2015. 10. 31. 사망하였다.</p></div>`,null,{decidedOn:'2016-01-01'});
    expect(workload.workProfile.tenureCandidates?.find(candidate=>candidate.text==='1개월')?.searchEligible).not.toBe(true);
    expect(lawsuit).toMatchObject({tenureText:'17년 8개월'});
    expect(lawsuit.workProfile.tenureCandidates?.find(candidate=>candidate.text==='18년 6개월')?.searchEligible).not.toBe(true);
  });

  it('prefers precise source career labels and malformed application-disease aliases',()=>{
    const hearing=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1982. 4. 16.부터 1987. 11. 30.까지 광업소 생산부에서 5년 7개월 동안 근무하였다.</p><p>소음노출수준: 탄광 근무 경력 5년. 채탄/발파 작업을 수행하였으며 소음에 노출되었다.</p></div>`);
    const labeled=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>가) 직업력: 채탄, 18년</p><p>원고는 1977. 1. 28. ○○○○에 입사하여 1989. 6. 1.까지 약 12년 4개월간 선탄부로 근무하였고, 1989. 8. 1.부터 1990. 3. 1.까지 약 7개월간 검탄원으로 근무하였다.</p></div>`,null,{decidedOn:'2016-01-01'});
    const disease=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 병원에서 '양측 슬관절 내측 반월상 연골손상, 양측 슬관절 골관절염, 제3-4-5요추간 협착증(이하 '이 사건 추가신청상병'이라 한다)을 진단받고 추가상병승인신청을 하였다.</p></div>`);
    expect(hearing).toMatchObject({occupation:'채탄/발파 작업',tenureText:'5년 7개월'});
    expect(labeled).toMatchObject({occupation:'채탄',tenureText:'18년'});
    expect(labeled.workProfile.tenureCandidates?.some(candidate=>candidate.text==='39년')).toBe(false);
    expect(disease.diseaseProfile.diseaseName).toBe('양측 슬관절 내측 반월상 연골손상, 양측 슬관절 골관절염, 제3-4-5요추간 협착증');
  });

  it('marks calculated tenure provenance and removes payroll-span and prior/current duplicates',()=>{
    const incident=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>소외1은 1954. 9. 25. 태어난 사람으로 2013. 6. 3.경 하청 업체에 입사하여 주물 생산 업무에 종사하였다. 소외1은 2014. 3. 12. 작업장에서 주물 생산 업무를 하던 중 사고를 당하였다.</p></div>`);
    const payroll=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>입사전 근무력</p><p>2011년 8월 ~ 2012년 4월 (총 근무일수 24일) 타일공 (고용보험 일용근로내역)</p></div>`);
    const affiliated=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>청구인(70세)은 2019년 10월까지 12년 1개월간 ○○○○ 소속 목수로 근무하였음. 과거 직력 상 광업소 굴진부로 약 8년간 근무하였음.</p></div>`);
    expect(incident).toMatchObject({occupation:'주물 생산 업무',tenureText:'9개월'});
    expect(incident.workProfile.tenureCandidates?.find(candidate=>candidate.isPrimary)?.basis).toBe('date_calculated');
    expect(payroll.workProfile.tenureCandidates?.some(candidate=>candidate.text==='9개월'&&candidate.kind==='prior_employment'&&candidate.basis==='date_calculated'&&candidate.searchEligible===false)).toBe(true);
    expect(payroll.workProfile.tenureCandidates?.some(candidate=>candidate.kind==='current_employment')).toBe(false);
    expect(affiliated).toMatchObject({occupation:'목수',tenureText:'12년 1개월'});
  });

  it('uses a confirmed specific-task exposure over whole-workplace elapsed tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2016. 11. 1. 사업장에 입사하여 품질관리 및 공장관리 업무를 수행하다가 2020. 8. 1. 생산팀원으로 전직되어 공병 투입 및 폐기물 압축 작업을 수행하였다.</p><p>신청인의 직력을 확인한 결과 해당 업무를 수행한 기간이 3개월가량으로 길지 않음.</p></div>`,null,{decidedOn:'2020-11-13'});
    expect(parsed).toMatchObject({occupation:'공병 투입 및 폐기물 압축 작업',tenureText:'3개월',workProfile:{tenureKind:'exposure'}});
  });

  it('uses a timed aliased death disease and excludes travel and project windows from tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 2020. 10. 6. 23:43경 급성 심장정지(이하 '이 사건 상병'이라 한다)로 사망하였다.</p><p>망인은 1995. 10. 18. 이 사건 공사에 입사하여 팀장으로 근무하였다.</p><p>2020. 7. 14.부터 2020. 10. 5.까지 출장 내역이 확인된다. 사망 6주 전부터 좌표 변환사업을 3개월 내 처리하기 위해 업무를 수행하였다.</p></div>`,null,{decidedOn:'2021-07-22'});
    expect(parsed).toMatchObject({occupation:'팀장',tenureText:'24년 11개월',diseaseProfile:{diseaseName:'급성 심장정지'}});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.text==='2개월'||candidate.text==='3개월')).toBe(false);
  });

  it('uses a labeled death timestamp as the open employment endpoint and cleans nested disease aliases',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>사망진단서상 직접사인인 “급성 심근경색증”은 업무상 질병으로 인정되지 아니한다.</p><h1>신청 내용</h1><p>상병명 “급성 심근경색증(이하 ‘신청 상병’이라 한다)”에 대한 유족급여를 청구하였다.</p><h1>인정 사실</h1><p>고인은 상기 소속 사업장에 2008. 4. 14. 입사하여 생산직 사원으로 근무하였다.</p><h1>진료기록 및 의학적 소견</h1><p>사망일시 : 2020. 07.04. 16:11</p></div>`,null,{decidedOn:'2020-12-15'});
    expect(parsed).toMatchObject({occupation:'생산직 사원',tenureText:'12년 2개월',diseaseProfile:{diseaseName:'급성 심근경색증'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.isPrimary)).toMatchObject({months:146,searchEligible:true,basis:'date_calculated'});
  });

  it('reads pneumoconiosis and an unpunctuated occupation while rejecting medical progression as tenure',()=>{
    const pneumoconiosis=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 진폐유족연금 및 장의비 부지급 처분의 취소를 구한다.</p><p>고인은 업종 무연탄광업인 광업소에서 직종 광원(채탄)으로 총 11년 1개월간 근무한 이력이 있다.</p></div>`);
    const progression=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 공원에서 환경미화 업무를 약 1년 9개월간 수행하였다.</p><p>MRI 영상 소견상 적어도 1년 이상 진행된 만성 소견으로 보인다.</p></div>`);
    expect(pneumoconiosis).toMatchObject({occupation:'광원(채탄)',tenureText:'11년 1개월',diseaseProfile:{diseaseName:'진폐'}});
    expect(progression.workProfile.tenureCandidates?.some(candidate=>candidate.text==='1년 이상')).toBe(false);
  });

  it('extracts a concrete production process and preserves disjoint claimed career only as non-searchable evidence',()=>{
    const production=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2007. 4. 2. 회사에 입사하여 그 무렵부터 2020. 3.경까지 생산부 인발 공정에서 황동 코일을 녹여 황동봉을 제조하는 작업 등(이하 ‘이 사건 업무’라 한다)을 수행하였다.</p><p>원고는 2020. 3. 3. 병원에서 ‘좌측 견관절 회전근개 파열, 좌측 주관절 외측상과염’을 진단(이하 위 각 상병을 ‘이 사건 각 상병’이라 한다)받고 요양급여를 신청하였다.</p></div>`);
    const disjoint=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2019. 8. 12. 우측 어깨 힘줄의 손상을 진단받았다.</p><p>원고는 2007. 10.경부터 다수 사업장에서 건설근로자로 근무하였는데, 국세청 근로소득자료에 의하면 2007년경부터 2010년경까지, 2013년경부터 2019년경까지 사이에 목수로 근무하였다.</p></div>`,null,{decidedOn:'2020-01-01'});
    expect(production).toMatchObject({occupation:'생산부 인발 공정 황동봉 제조 작업',diseaseProfile:{diseaseName:'좌측 견관절 회전근개 파열, 좌측 주관절 외측상과염'}});
    expect(disjoint.tenureText).toBeNull();
    expect(disjoint.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({kind:'stated',searchEligible:false,isPrimary:false})]));
  });

  it('does not promote a monthly attendance count over a stated whole career',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 2005년경 농업자재 업체에 입사하여 배달사원으로 근무하였다.</p><p>[월별 근무일수] 2011년 6월 근무일수 24일, 7월 근무일수 21일</p><p>망인이 약 5년간 소외 업체에 근무하는 동안 농자재 배달업무를 담당하였다.</p><p>사체검안 의사는 사인을 심근경색으로 추정하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'배달사원',tenureText:'5년',diseaseProfile:{diseaseName:'심근경색'}});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.text==='24일'&&candidate.isPrimary)).toBe(false);
  });

  it('uses an explicit work end date instead of later treatment dates',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2007. 10. 11. ○○한의원에 입사하여 2010. 6. 30.까지 물리치료 및 간호 조무 업무를 담당하였다.</p><p>원고는 근무 중 신경뿌리병증을 진단받고 퇴사 후인 2011. 4. 29. 수술을 시행하였다.</p><p>원고는 ○○한의원에서 2년 8개월 동안 위 업무를 수행하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'물리치료 및 간호 조무',tenureText:'2년 8개월',workProfile:{tenureMonths:32,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===42)?.isPrimary).not.toBe(true);
  });

  it('ignores birth and company-renaming dates when locating an entry date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고들의 아들인 망 소외1(1988. 1. 22.생)은 2013. 4. 1. ○○ 주식회사(2013. 12. 20. '주식회사 □□'로 명칭이 변경되었다)에 입사하여 근무하던 자이다.</p><p>망인은 2014. 2. 28. 체육행사 중 사고를 당하였고 2014. 3. 22. 집에서 갑자기 쓰러져 사망하였다. 시체검안서상 망인의 사인은 폐동맥 혈전색전증(추정)이다.</p><p>망인은 과거 알레르기성 피부염 진단을 받은 적이 있다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'11개월',diseaseProfile:{diseaseName:'폐동맥 혈전색전증'}});
    expect(parsed.workProfile.employmentHistory.some(period=>period.startDate==='2013-04-01')).toBe(true);
    expect(parsed.workProfile.employmentHistory.some(period=>period.startDate==='1988-01-22'||period.startDate==='2013-12-20')).toBe(false);
  });

  it('uses a narrative suicide date as the endpoint of a continuing named-worker career',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>소외1은 2004. 6. 28. ○○회사에 입사하여 전기기술자로서의 업무를 담당하여 오다 2012. 11. 21. 절연유 채취 업무를 수행하던 중 유독물질에 오염되는 사고를 당하였다.</p><p>소외1은 2013. 1. 29. 차 안에서 스스로 목숨을 끊었다.</p><p>업무상 사고의 충격으로 불안장애나 외상 후 스트레스 장애 등 정신적 질병을 겪다가 사망한 것으로 판단한다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'전기기술자',tenureText:'8년 7개월',diseaseProfile:{diseaseName:'불안장애, 외상 후 스트레스 장애'}});
  });

  it('excludes workload subperiods and training-related business-registration spans',()=>{
    const workload=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2011. 11. 1. 회사에 입사하여 조성반장으로 근무하던 중 2013. 6. 11. 뇌경색증 진단을 받았다.</p><p>발병 전 1주 이내의 위 기간 중 2013. 6. 4.부터 2013. 6. 5.까지 2일간 총 17시간을 근무하였다.</p></div>`);
    const training=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 직업훈련수당을 지원받았으나 사업자등록 자료에 따른 사업확인 기간 2012. 5. 7.~2012. 6. 30. 및 부가가치세과세표준상 과세기간이 확인되어 부당이득 처분을 받았다.</p></div>`);
    expect(workload).toMatchObject({tenureText:'1년 7개월'});
    expect(workload.workProfile.tenureCandidates?.some(candidate=>candidate.text==='2일')).toBe(false);
    expect(training.tenureText).toBeNull();
    expect(training.workProfile.tenureCandidates).toHaveLength(0);
  });

  it('prefers a source-stated duration over a one-month-short calendar calculation for the same range',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>근무기간: 1985. 9. 5.~2000. 6. 29.(퇴직일)</p><p>청구인은 2000. 6.까지 약 14년 10개월간 보석 절단 및 세공 업무에 종사한 자로 확인된다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'14년 10개월',workProfile:{tenureMonths:178,tenureKind:'total_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===177)?.isPrimary).not.toBe(true);
  });

  it('reads a labeled entry-date range as the recognized current workplace tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2009년 3월 1일부터 급식실 조리원으로 근무하였다고 주장한다.</p><h1>인정 사실</h1><p>입사일자: 2014.9.1.~2020.6.5</p><p>조사내용상 신청인은 현 사업장에서 급식조리사로 업무를 수행한 이력이 확인된다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'5년 9개월',workProfile:{tenureMonths:69,tenureKind:'current_employment'}});
  });

  it('uses the source-stated rounded current tenure instead of truncating calendar months',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 상기 소속 사업장에 2017.03.12. 입사하여 최초 진단일 기준 약 8개월 정도 근무하였고, 소속사업장 공사현장에서 잠수사로 업무를 수행하였다.</p><p>신청인은 2017.03.12. 채용되어 2017.11.02. 잠수작업 중 양쪽 어깨에 통증이 발생하였다.</p><h1>이유</h1><p>신청인은 소속사업장 입사이전 고용보험 자료에 의하면 2011.01.01.부터 소속사업장을 달리하여 잠수사로 근무한 사실이 확인된다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'8개월',workProfile:{tenureMonths:8,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===7)?.isPrimary).not.toBe(true);
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months>60)).toMatchObject({kind:'prior_employment',isPrimary:false});
  });

  it('prefers a total career confirmed by public records over a medical estimate',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>진료기록 및 의학적 소견</h1><p>특진결과 20년 이상 탄광근무력이 추정되어 충분한 노출이 있는 것으로 사료된다.</p><h1>이유</h1><p>신청인은 본인진술, 국민연금 가입자 증명 및 소득금액증명원상 약 24년 6개월간의 광산근무경력이 확인되고 업무관련 상병으로 인정된다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'24년 6개월',workProfile:{tenureMonths:294,tenureKind:'total_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===240)?.isPrimary).not.toBe(true);
  });

  it('normalizes a duplicated year suffix in a source-stated duration',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 소규모 목재 건축 공사를 하는 소속사업장에 목공으로 입사하여 2년년 4개월간 건축 작업을 수행하였다.</p></div>`,null,{decidedOn:'2020-01-01'});
    expect(parsed).toMatchObject({occupation:'건축 작업',tenureText:'2년 4개월',workProfile:{tenureMonths:28,tenureKind:'current_employment'}});
  });

  it('prioritizes official current-workplace durations over open-ended recalculation',()=>{
    const open=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>근무기간: 2015. 12. 1.~재직 중(진단일 기준 5년 10개월 근무)</p><p>청구인은 음식점에서 홀 서빙 업무를 약 5년 10개월간 수행하였다.</p></div>`,null,{decidedOn:'2022-01-01'});
    const basis=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>입사: 2011. 7. 11.(근로기간: 진단일 기준 5년 4개월)</p></div>`,null,{decidedOn:'2018-01-01'});
    const reviewed=parseArchiveDecisionHtml(`<div class="order"><h1>위원회 판단 및 결론</h1><p>검토한 결과 신청인은 현 사업장에서 계산 및 상품진열 정리업무를 수행하는 자로 1일 평균 8시간, 1주 평균 5일 정도 대략 10년 6개월 정도 업무를 수행하였다.</p></div>`,null,{decidedOn:'2021-01-01'});
    const excluded=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 진단일 기준 만 55세로, 1983.11.1.부터 진단일까지 약 32년(군복무, 휴직기간 제외)간 사업장에서 근무하였다.</p><h1>진료기록 및 의학적 소견</h1><p>근무기간도 35년 정도로 길다는 전문의 소견이다.</p></div>`);
    expect(open).toMatchObject({tenureText:'5년 10개월',workProfile:{tenureMonths:70,tenureKind:'current_employment'}});
    expect(basis).toMatchObject({tenureText:'5년 4개월',workProfile:{tenureMonths:64,tenureKind:'current_employment'}});
    expect(reviewed).toMatchObject({tenureText:'10년 6개월',workProfile:{tenureMonths:126,tenureKind:'current_employment'}});
    expect(excluded).toMatchObject({tenureText:'32년',workProfile:{tenureMonths:384,tenureKind:'current_employment'}});
  });

  it('normalizes Korean approximate-year and half-year expressions',()=>{
    const approximate=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고가 이 사건 사업장에 입사하여 10여 년간 근무한 경력이 있다.</p></div>`);
    const half=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 폐기물 수거작업을 2년 반 동안 수행하였다.</p></div>`);
    expect(approximate).toMatchObject({tenureText:'10년',workProfile:{tenureMonths:120,tenureKind:'current_employment'}});
    expect(half).toMatchObject({tenureText:'2년 6개월',workProfile:{tenureMonths:30}});
  });

  it('keeps current and prior career-table rows separate and honors source-stated month totals',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 직종·종사상지위·고용형태 : 전기안전관리자·상용·정규직<br/>○ 현 직업력 (고용보험자료 외)<br/>- 2016.10.11.~2018.05.21. 약 1년7개월, 전기안전관리자로 채용, 공장 기계제작 및 설치업무, 고장 기계수리 업무 등<br/>○ 이전 직업력<br/>- 2013.07.~2016.07. 약 3년 (주)□□□□□, 전기안전(설비)관리<br/>- 2012.07.~2013.07. 약 1년 (주)○○○, 전기안전관리(기계 및 전기설비제작)<br/>- 2011.02.~2012.02. 약 1년 ○○○○○, 전기안전(설비)관리<br/>- 2007.09.~2010.09. 약 3년 △△△△, 관리과장(병원시설 관리) 나. 업무(작업)내용 및 신체부담업무</p><h1>위원회 판단 및 결론</h1><p>신청인의 근무기간 및 업무강도 등을 비추어 볼 때, 발병일까지의 근무기간이 1년 7개월로 짧지 않고 휴일근무 또한 병행해 왔다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'전기안전관리자',tenureText:'1년 7개월',workProfile:{tenureMonths:19,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({months:19,kind:'current_employment',basis:'source_stated',isPrimary:true}),
      expect.objectContaining({months:36,kind:'prior_employment',basis:'source_stated',searchEligible:true}),
      expect.objectContaining({months:12,kind:'prior_employment',basis:'source_stated',searchEligible:true}),
      expect.objectContaining({months:96,kind:'total_employment',basis:'aggregate_calculated',searchEligible:true})
    ]));
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>[13,37,59,98].includes(candidate.months)&&candidate.searchEligible)).toBe(false);
    expect(parsed.workProfile.occupationEvidence?.[0]?.quote).toContain('직종·종사상지위·고용형태');
    expect(parsed.occupation).not.toContain('업무(작업)내용');
  });

  it('reads common court and review occupation phrases without inventing a role',()=>{
    const guard=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2000. 7. 1. 회사에 입사하여 건물경비 및 주차관리원으로 근무하던 중 2005. 8. 3. 쓰러졌다.</p></div>`);
    const instructor=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>청구인은 컴퓨터아카데미에서 OA강사로 근무하던 자이다.</p></div>`);
    const carpenter=parseArchiveDecisionHtml(`<div class="order"><h1>진료기록 및 의학적 소견</h1><p>직업력 : 형특목공 약 24년</p><p>이후에도 형틀목공 작업을 수행하였다.</p></div>`);
    const manager=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 회사의 관리실장으로 입사하여 시설관리 업무를 총괄하였다.</p></div>`);
    expect(guard.occupation).toBe('건물경비 및 주차관리원');
    expect(instructor.occupation).toBe('OA강사');
    expect(carpenter).toMatchObject({occupation:'형틀목공',tenureText:'24년'});
    expect(manager.occupation).toBe('관리실장');
  });

  it('reads directly performed duties and sequential assignments as occupations',()=>{
    const maintenance=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1988. 10. 25. 회사에 입사하여 현재 엔진보전부에서 각종 설비의 유지보수업무를 담당하고 있는 근로자이다.</p></div>`);
    const sales=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 2005. 5. 23. 회사에 입사하여 영업 업무를 수행한 사람이다.</p></div>`);
    const assembly=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2001. 10. 8. 회사에 입사하여 자동차 조립 업무를 수행하던 중 허리에 통증이 발생하였다.</p></div>`);
    const sequential=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1994. 3. 29. 자동차 회사에 입사하여 의장3부에서 트림조립 업무를 수행하여 오다가 2008. 5. 26.부터 의장52부로 배치되어 화이날조립 업무를 수행하였다.</p></div>`);
    expect(maintenance.occupation).toContain('유지보수');
    expect(sales.occupation).toBe('영업 업무');
    expect(assembly.occupation).toBe('자동차 조립');
    expect(sequential.occupation).toBe('트림조립·화이날조립');
  });

  it('uses the dated on-duty accident instead of a later application date and demotes a repair-project window',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 회사에서 선단장으로 근무하던 중 2007. 6. 28. 선박에서 미끄러지는 사고(이하 '이 사건 사고'라고 한다)를 당하여 상병을 입었고, 2007. 10. 25. 요양승인신청을 하였다.</p><p>원고는 2006. 7.부터 2006. 10.까지 보강수리공사의 감독을 하였다.</p><p>원고는 1992. 10. 1.부터 회사에서 근무하게 되었고 선단장으로서 관리감독 업무를 수행하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'선단장',tenureText:'14년 8개월',workProfile:{tenureMonths:176,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===4)).toMatchObject({kind:'assignment',isPrimary:false});
  });

  it('keeps a medically reported noise career searchable without promoting it to confirmed tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>처분 내용</h1><p>청구인은 과거 광업소 및 건설현장 등 소음사업장에서 장기간 굴진작업에 종사하였다.</p><h1>진료기록 및 의학적 소견</h1><p>약 15년이상 소음성 환경에서 작업을 하였다고 하며 청력손실이 있는 것으로 판단됨.</p></div>`);
    expect(parsed.occupation).toBe('굴진작업');
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===180)).toMatchObject({kind:'exposure',confidence:'low',searchEligible:true,isPrimary:false});
  });

  it('preserves a month-only prior-career range in a compact inline career list',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 과거직력: 신청인 2011. 3. 14.~2012. 4. 30. 회사(자재 운반), 2012. 5. 7.~2012. 9. 30. 회사(건설자재 운반), 2012. 10월~2019. 2월까지 다수사업장에서 일용근로자로 단순노무직으로 근무한 것으로 확인된다.</p></div>`);
    expect(parsed.occupation).toBe('단순노무직');
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===77)).toMatchObject({kind:'prior_employment',searchEligible:true,isPrimary:false});
  });

  it('separates average-wage calculation windows from tenure and recovers the confirmed long career',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>소외 회사는 원고를 비롯한 시추인정 기능사 4명에게 현장별 시추공사를 배분하였다.</p><p>원고는 소외 회사로부터 2004. 4. 1.부터 2004. 6. 17.까지(78일) 한 위 광산에서 2호공 시추작업 등과 관련하여 공사대금 명목으로 15,578,190원을 지급받았다.</p><p>원고가 소외 회사의 근로자로 고용보험 등에 가입되어 약 20년간 지속적으로 소외 회사로부터 시추 공사 등을 배정받아 공사를 하고 금원을 지급받아 왔다.</p><p>평균임금을 산정하여야 할 사유가 발생한 날 이전 3개월간, 즉 2004. 3. 18.부터 2004. 6. 17.(92일)까지의 임금 총액을 계산한다.</p><p>① 2004. 3. 18.부터 2004. 3. 31.까지(14일)의 임금 1,032,388원</p></div>`);
    expect(parsed).toMatchObject({occupation:'시추인정 기능사',tenureText:'20년',workProfile:{tenureMonths:240,tenureKind:'current_employment'}});
    expect(parsed.occupation).not.toContain('한 위');
    for(const days of [78,92,14]){
      const months=Math.max(1,Math.round(days/30.4375));
      const candidate=parsed.workProfile.tenureCandidates?.find(item=>item.months===months&&item.evidence.some(evidence=>evidence.quote.includes(`${days}일`)));
      expect(candidate).toMatchObject({kind:'assignment',searchEligible:false,isPrimary:false});
    }
  });

  it('keeps an off-job exclusion window as a non-searchable assignment instead of tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2007년 7월 1일부터 9월까지 현장근무에서 배제하고 OFF-JOB으로 새로운 과제를 수행하게 되었다.</p><p>그 이후 원고는 회사 업무와 무관한 개인 사정으로 치료를 받았다.</p></div>`,null,{decidedOn:'2007-10-01'});
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===3)).toMatchObject({kind:'assignment',searchEligible:false,isPrimary:false});
  });

  it('derives a Korean display disease without retaining English location and staging text',()=>{
    expect(archiveKoreanDiseaseName("s disease(갑상선중독증)")).toBe('갑상선중독증');
    expect(archiveKoreanDiseaseName('허혈성 뇌졸중(우측-Rt MCA territory infarction) / 파열되지 않은 대뇌동맥의 박리, ICA[Intra carotid arter](우측-Rt ICA&MCA dissection)')).toBe('허혈성 뇌졸중 / 파열되지 않은 대뇌동맥의 박리');
    expect(archiveKoreanDiseaseName('기타 명시된 두통증후군(Thunderclap headache, 벼락 두통) / L5S1-radiculopathy(신경근병증) / Orthostatic hypotension(기립성 저혈압)')).toBe('기타 명시된 두통증후군 / 신경근병증 / 기립성 저혈압');
    expect(archiveKoreanDiseaseName('Intracranial hemorrhage(상세불명의 두개내 뇌출혈)')).toBe('상세불명의 두개내 뇌출혈');
  });

  it('does not add a total career and its nested exposure subperiod',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>위원회 판단 및 결론</h1><p>이상의 내용을 종합하여 판단해 보면, 신청인은 1971년부터 신청상병 발병일까지 약 47년간 배관 및 보일러 설비 업무를 하였고, 이 중 약 37년간은 석면이 함유된 보온재를 취급한 것으로 추정되므로 업무와 신청상병 사이에 상당인과관계가 인정된다는 것이 참석한 위원들의 공통된 의견이다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'47년',workProfile:{tenureMonths:564}});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===1008)).toBe(false);
  });

  it('does not combine an occupation from another numbered plaintiff with the representative tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고 원고1는 1984. 1. 23. 회사에 입사하여 1985. 7. 1.부터 2010. 2. 20. 퇴직할 때까지 약 25년 동안 '제조2부 제조2-2과 압출공정' 작업장에서 근무하여 왔다.</p><p>원고 원고2은 1980. 8. 7. 회사에 입사하여 1997. 10. 21.부터 2010. 2. 20. 퇴직할 때까지 약 13년 동안 이 사건 작업장에서 근무하여 왔다.</p></div>`);
    expect(parsed.tenureText).toBe('25년');
    expect(parsed.occupation).not.toBe('사건 작업');
    if(parsed.occupation)expect(parsed.workProfile.occupationEvidence[0]?.quote).toContain('원고 원고1');
  });

  it('demotes short training and exposure windows linked to work exclusion but retains the long career',()=>{
    const training=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>신청인은 근무기간이 짧고 수습3개월 동안은 평이한 업무를 수행하였고 조리업무에서 배제되었다.</p></div>`);
    const paint=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>신청인은 2020. 4월부터 기존 도료 대신 무용제 도료를 사용하였고 2020. 9월경 피부발진이 발생하여 현재는 업무에서 배제되었으며 2020. 12. 23. 요양급여를 신청하였다.</p></div>`);
    const longCareer=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>업무에서 배제된 최근 2년 사이에도 이와 같은 정도의 병변이 발생할 수 있으므로 업무관련성을 인정할 수 없다는 소수의 의견이 있으나, 신청인의 직업력 및 업무내용에서 약 33년 4개월간 조선소 내에서 샌딩 업무, 자재 관리 및 도료 운반 업무를 수행하면서 신체부담 작업을 장기간 반복하여 수행한 것으로 판단되므로 업무와의 상당인과관계가 인정된다.</p></div>`);
    expect(training.tenureText).toBeNull();
    expect(training.workProfile.tenureCandidates?.find(candidate=>candidate.months===3)).toMatchObject({kind:'assignment',searchEligible:false,isPrimary:false});
    expect(paint.workProfile.tenureCandidates?.filter(candidate=>candidate.months<=24&&candidate.evidence.some(evidence=>evidence.quote.includes('업무에서 배제'))).every(candidate=>candidate.kind==='assignment'&&!candidate.searchEligible)).toBe(true);
    expect(longCareer).toMatchObject({tenureText:'33년 4개월',workProfile:{tenureMonths:400}});
  });

  it('cleans an occupation extracted from an average-wage calculation paragraph',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 공사 현장에서 알폼작업 중에서도 가장 위험한 알폼해체작업을 담당하였고, 어느 작업 현장에서나 일당 30만원을 받았습니다. 청구인이 2020. 11. 18.(0.7일), 2020. 11. 20.(0.5일), 2020. 11. 21.(1일) 등 총 3.2일을 근무하고 금 917,030원을 지급받았습니다.</p></div>`);
    expect(parsed.occupation).toBe('알폼해체작업');
  });

  it('reads quoted court application diseases across care and injury phrasing',()=>{
    const care=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 사고를 당하여 '요배부 염좌, 제4-5요추간 추간판 탈출증'으로 피고에게 요양 신청을 하였다.</p></div>`);
    const injury=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 '우측견관절 상방관절순 파열'(이하 '신청상이'라 한다)의 상해를 입고 피고에게 요양급여 신청을 하였다.</p></div>`);
    const subset=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2005. 3. 22. 적응장애 진단을 받았고, 이 사건 상병 중 적응장애와 업무 사이의 인과관계를 판단한다.</p></div>`);
    const nestedAlias=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 병원에 내원하여 '제5요추-제1천추간 추간판탈출증(이하 '이 사건 상병'이라 한다)'의 진단을 받고 피고에게 요양신청을 하였다.</p></div>`);
    expect(care.diseaseProfile.diseaseName).toBe('요배부 염좌, 제4-5요추간 추간판 탈출증');
    expect(injury.diseaseProfile.diseaseName).toBe('우측견관절 상방관절순 파열');
    expect(subset.diseaseProfile.diseaseName).toBe('적응장애');
    expect(nestedAlias.diseaseProfile.diseaseName).toBe('제5요추-제1천추간 추간판탈출증');
  });

  it('deduplicates repeated disease-list entries and discards procedural aliases',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>신청 상병 "양측 손목 원발성 관절염, 양측 손목 삼각섬유 연골 복합체 파열, 양측 손목 삼각섬유 연골 복합체 파열, 이 사건 불승인 상병, 이 사건 처분"은 업무상 질병으로 인정되지 아니한다.</p></div>`);
    expect(parsed.diseaseProfile.diseaseName).toBe('양측 손목 원발성 관절염, 양측 손목 삼각섬유 연골 복합체 파열');
  });

  it('uses an explicit occupation-duration label ahead of a medical assessment phrase',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>1) 직종별 근무기간 : 간호사(고용보험), 6년 2개월</p><h1>위원회 판단 및 결론</h1><p>신청인의 주장에 의하면 약 4년 간 통합간호서비스업무 등 근골격계에 부담이 되는 간호사 업무를 수행하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'간호사',tenureText:'6년 2개월',workProfile:{tenureMonths:74,tenureKind:'total_employment'}});
  });

  it('preserves minimum-duration qualifiers from the source text',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>○ 원고의 주장에 의하더라도 원고는 용접 및 배관 업무 등의 업무를 20년 이상 하여온바, 이 사건 상병이 발병할 무렵에는 이미 자신의 업무에 매우 숙달되어 있을 것으로 보인다.</p></div>`);
    expect(parsed.tenureText).toBe('20년 이상');
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===240)?.text).toBe('20년 이상');
  });

  it('excludes a treatment duration even when the same sentence later mentions work',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1988.경 폐결핵으로 약 1년 6개월 정도 통원치료를 받았고 1999.경 계장으로 근무하던 중 폐결핵이 재발하였다.</p></div>`);
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===18)).toBe(false);
  });

  it('keeps a year-only open start out of representative tenure and exact search',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1995년경부터 회사에서 운전원으로 근무하고 있는 것으로 확인된다.</p><p>원고는 2007. 2. 15. 업무상 사고를 당하였다.</p></div>`,null,{decidedOn:'2007-07-02'});
    expect(parsed.tenureText).toBe('12년 1개월');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.basis==='date_calculated'&&candidate.searchEligible)).toBe(false);
    expect(parsed.workProfile.warnings.some(warning=>warning.includes('연도 단위'))).toBe(true);
  });

  it('classifies an exact range across multiple workplaces as total employment',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1983. 1. 1.부터 2020. 7. 1.까지 ○○광업소 등에서 기관차운전원, 채탄부 등 광산근로자로 근무하였다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'37년 6개월',workProfile:{tenureMonths:450,tenureKind:'total_employment'}});
  });

  it('stops a collapsed occupation label at the next list item',()=>{
    const office=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>채용일 : 2005. 6. 20.- 담당업무 : 사무직다) 청구인 주장 및 사업주 측 주장</p></div>`);
    const refuse=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>담당업무 : 산격 3ㆍ4동 폐기물 수집운반차량 운전 및 수거- 현 사업장 입사 전 17~18년간 덤프트럭을 운전하였다고 함.나) 신체부담 업무내용</p></div>`);
    const bus=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>담당업무 : 시내버스 운전ㅇ 입사일 이전 근무내용- 개인사업(렌트카)을 하였다.</p></div>`);
    expect(office.occupation).toBe('사무직');
    expect(refuse.occupation).toBe('산격 3ㆍ4동 폐기물 수집운반차량 운전 및 수거');
    expect(bus.occupation).toBe('시내버스 운전');
  });

  it('does not let unrelated durations around an entry label suppress calculated tenure',()=>{
    const psychological=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>채용일 : 2005. 6. 20.- 담당업무 : 사무직다) 청구인 주장- 청구인은 직인 날인에만 3개월을 끌었고, 요양승인을 받는 데 약 2년이 걸렸다고 진술하였다.</p><p>출장품의 결재 기준 타근로자 1~78일, 청구인 10일, 출장품의 배차운행 기준 타근로자 2~78일, 청구인 33일, 야근 타근로자 0~42시간, 청구인 7시간, 특근 타근로자 0.5시간~18시간, 청구인 4시간이었다.</p><p>치료경위- 2012. 5. 8. 사업장내 심리치료실 다면적 인성검사 실시- 2012. 9. 14. 요양을 신청하였다.</p></div>`,null,{decidedOn:'2013-07-26'});
    const accident=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>입사일 : 2016. 6. 16.나) 담당업무 : 도수치료사다) 전체 회식은 1년에 약 2차례 실시한다.</p><p>청구인은 2017. 3. 1. 계단에서 추락하는 재해를 당하여 병원으로 후송되었다.</p></div>`,null,{decidedOn:'2017-12-01'});
    expect(psychological).toMatchObject({occupation:'사무직',tenureText:'6년 10개월',workProfile:{tenureMonths:82,tenureKind:'current_employment'}});
    expect(accident).toMatchObject({occupation:'도수치료사',tenureText:'8개월',workProfile:{tenureMonths:8,tenureKind:'current_employment'}});
  });

  it('preserves footnoted and disputed source tenure as searchable evidence',()=>{
    const footnoted=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 조선소 협력업체에서 약 10년 7개월1)간 사상 업무에 종사하면서 소음에 노출되었다.</p></div>`);
    const disputed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 오래 전부터 암석채굴 사업장에서 착암공으로 20년 이상 근무하였음에도 재해발생 사업장의 근속연수만 반영되었다며 경력기간을 반영하라는 취지로 주장한다.</p></div>`);
    expect(footnoted).toMatchObject({occupation:'사상 업무',tenureText:'10년 7개월',workProfile:{tenureMonths:127,tenureKind:'total_employment'}});
    expect(disputed).toMatchObject({occupation:'착암공',tenureText:'20년 이상',workProfile:{tenureKind:'stated',tenureConfidence:'low'}});
    expect(disputed.workProfile.tenureCandidates?.find(candidate=>candidate.months===240)).toMatchObject({text:'20년 이상',kind:'stated',confidence:'low',searchEligible:true,isPrimary:true});
  });

  it('calculates a month-to-day range across multiple workplaces as total employment',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 (유)○○석재 등에서 1984년 12월 ~ 2017년 12월 12일까지 석재가공 공정에서 근무하던 중 상병을 진단받았다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'석재가공 공정',tenureText:'33년',workProfile:{tenureMonths:396,tenureKind:'total_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===396)).toMatchObject({basis:'date_calculated',searchEligible:true,isPrimary:true});
  });

  it('keeps an entry-to-event tenure when its evidence also mentions separate past ranges',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고가 1979. 3. 3. 회사에 입사하여 미화원으로 근무하면서 청소 업무를 담당하여 온 사실, 1981년경부터 1989년경까지는 공사자재를 나르고 1994년경부터 2000년경까지는 잡초제거 작업을 하기도 하였다.</p><p>원고는 2006. 8. 23. 업무로 인한 무릎 상병을 진단받았다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'미화원',tenureText:'27년 5개월',workProfile:{tenureMonths:329,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===329)).toMatchObject({basis:'date_calculated',searchEligible:true,isPrimary:true});
  });

  it('does not assign an interviewee occupation or tenure to the claimant',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이 유</h1><p>청구인은 2020. 7. 26. 아침 근무준비 중 동료근로자로부터 폭행을 당하여 상병을 진단받았다.</p><p>- 면담자 ☆☆☆ 수간호사는 2020년 5월부터 1층 간호병동 수간호사로 근무 중이며, 청구인이 다른 직원들과 마찰을 일으켜 왔다고 진술함.</p></div>`,null,{decidedOn:'2021-04-06'});
    expect(parsed.occupation).not.toBe('1층 간호병동 수간호사');
    expect(parsed.occupation).not.toBe('층 간호병동 수간호사');
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===2)).toBe(false);
  });

  it('does not assign a quoted coworker role to the claimant',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이 유</h1><p>신청인은 동료근로자와 같은 부서에서 근무하였다.</p><p>- ‘○○○’은 2018. 10. 29.~2019. 5. 31. 신청인과 함께 근무하였으며, 현재 사업장에 계속 근무 중이며, 출하팀 사원으로서 신청인과 같은 직급으로 근무평가에 영향을 줄 수 있는 지위에 있지 아니하다.</p></div>`);
    expect(parsed.occupation).not.toBe('출하팀 사원');
  });

  it('extracts a labeled rank and a directly stated subsequent medical role',()=>{
    const executive=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 소속사업장: 주식회사 ○○</p><p>○ 직급: 상무이사 (SE 팀의 팀장)</p><p>○ 업무내용: 프로젝트 지원업무</p></div>`);
    const doctor=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>○ 신청인은 2015. 3. 1. 소속 사업장에 입사하여 1년간 인턴, 이후 외과레지던트(의사) 업무 수행하였으며 장시간 근무하였다.</p></div>`);
    expect(executive.occupation).toBe('상무이사 (SE 팀의 팀장)');
    expect(doctor.occupation).toBe('외과레지던트(의사)');
    expect(doctor.tenureText).toBeNull();
    expect(doctor.workProfile.tenureCandidates?.find(candidate=>candidate.months===12)).toMatchObject({kind:'assignment',isPrimary:false});
  });

  it('promotes a parenthesized duration listed under the current-career heading',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>가. 근로관계</p><p>○ 현 직업력 : 고용보험 자료 외</p><p>- 2012. 9. 1. ~ 2018. 5. 5. (약 5년8개월) ☜ 근무종료일까지</p><p>○ 담당업무 : 식품 제조업무</p></div>`);
    expect(parsed).toMatchObject({tenureText:'5년 8개월',workProfile:{tenureMonths:68,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===68)).toMatchObject({basis:'source_stated',searchEligible:true,isPrimary:true});
  });

  it('rejects a pre-event observation window as employment tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고가 근로자의 지위에 있었던 것으로 보이지 아니한다. 근무기간이 비교적 짧아 이 사건 상병 발생 전 3개월을 전후하여 근로환경의 급격한 변화가 있었다고 볼 사정도 나타나 있지 아니하다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===3)).toBe(false);
  });

  it('keeps disease range notation intact and removes the fabricated suffix candidate',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2011. 4. 5.경 병원에서 '요추 4~5번간 추간판탈출증(이하 이 사건 상병이라 한다)'의 진단을 받고 피고에게 요양신청을 하였다.</p></div>`);
    expect(parsed.diseaseProfile.diseaseName).toBe('요추 4~5번간 추간판탈출증');
    expect(parsed.diseaseProfile.candidates.some(candidate=>candidate.name==='5번간 추간판탈출증')).toBe(false);
  });

  it('prefers the explicitly labeled application disease over a later causal fragment',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이 유</h1><p>가. 청구인은 상병명 ‘흉추 제5,6번 척추체 감염성 척추염, 완전하지마비’를 진단 받고 최초요양급여를 신청하였다.</p><p>자문의사는 치료 등에 의한 ‘감염’으로 질병이 시작되었을 것으로 판단하였다.</p></div>`);
    expect(parsed.diseaseProfile.diseaseName).toBe('흉추 제5,6번 척추체 감염성 척추염, 완전하지마비');
  });

  it('keeps mixed Korean disease abbreviations that are part of the official name',()=>{
    expect(archiveKoreanDiseaseName('만성 바이러스 C형 간염')).toBe('만성 바이러스 C형 간염');
    expect(archiveKoreanDiseaseName('HIV 감염')).toBe('HIV 감염');
    expect(archiveKoreanDiseaseName("Bell's palsy(Lt.) 벨마비")).toBe('벨마비');
  });

  it('deduplicates one source-stated employment range across tenure kinds',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이 유</h1><p>재해근로자는 광업소에서 1983. 1. 5. ~ 1991. 1. 5.까지 약 8년간 탄광부로 근무하였다.</p></div>`);
    const matching=parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.months===96)??[];
    expect(parsed).toMatchObject({occupation:'탄광부',tenureText:'8년',workProfile:{tenureMonths:96}});
    expect(matching).toHaveLength(1);
  });

  it('rejects witness, business-owner and numbered third-party work profiles',()=>{
    const witness=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 요양보호사로 근무하였다.</p><p>- 본인 ♡♡♡ 간호사는 병원 1층 간호병동 간호사로 근무 중이며, 청구인이 동료와 다투는 것을 말렸던 사람임.</p></div>`);
    const owner=parseArchiveDecisionHtml(`<div class="order"><h1>사실관계</h1><p>청구인은 사업주의 지시로 렌트카를 반납하였다.</p><p>재무이사 면담조사 결과 사업주는 2013. 9. 30.부터 조사일 현재까지 식용부에서 재직중이며, 연회 시 테이블 세팅, 서빙 업무를 담당하고 있다.</p></div>`,null,{decidedOn:'2014-06-10'});
    const witnessRange=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고 회사의 경리로 2005. 1.경부터 2006. 5.경까지 근무한 소외2은 법정에 출석하여 본인이 근무할 당시 운전기사 5명이 있었다고 진술하였다.</p></div>`);
    expect(witness.occupation).toBe('요양보호사');
    expect(witness.occupation).not.toContain('간호사');
    expect(owner.occupation).toBeNull();
    expect(owner.tenureText).toBeNull();
    expect(witnessRange.tenureText).toBeNull();
  });

  it('rejects leave, treatment and workload-observation durations as tenure',()=>{
    const leave=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1995. 3. 6. 입사하여 상담원으로 근무하여 왔다.</p><p>2006. 1. 6.부터 2007. 3. 11.까지의 근무기간 사이에 산전후 휴가 및 육아휴직기간 9개월이 있었다.</p><p>원고는 2007. 3. 30. 적응장애를 진단받았다.</p></div>`);
    const treatment=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고의 주치의는 2019. 10. 1.부터 2019. 11. 30.까지 통원치료가 필요하다는 소견을 제시하였다.</p><p>원고는 회사에서 주유소 청소 작업을 하였다.</p></div>`);
    const workload=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 2013. 4. 1. 입사하여 음식조리 및 판매업무를 수행하였고 2014. 4. 4. 뇌내출혈이 발병하였다.</p><p>○ 발병 1개월(4주간) 이내 근무상황 - 4주간 총 근로시간은 138시간이다.</p></div>`);
    expect(leave.tenureText).not.toBe('9개월');
    expect(leave.workProfile.tenureCandidates?.some(candidate=>candidate.months===9)).toBe(false);
    expect(treatment.tenureText).toBeNull();
    expect(workload).toMatchObject({tenureText:'1년',workProfile:{tenureMonths:12}});
    expect(workload.workProfile.tenureCandidates?.some(candidate=>candidate.text==='1개월')).toBe(false);
  });

  it('extracts a combined employment-type occupation label and a direct principal duty',()=>{
    const labeled=parseArchiveDecisionHtml(`<div class="order"><h1>사실관계</h1><p>1) 입사일 : 2016. 7. 4. 2) 고용형태 및 직종 : 배달원(일용직) 3) 근무형태 : 주간근무조 4) 근무시간 : 09:00~21:00</p></div>`);
    const datedLabel=parseArchiveDecisionHtml(`<div class="order"><h1>사실관계</h1><p>가) 적용관계 : 사업서비스업 나) 입사일자 및 직종 : 2019. 11. 1. ○○병원 요양보호사 다) 청구인은 근무 중 사고를 당하였다.</p></div>`);
    const duty=parseArchiveDecisionHtml(`<div class="order"><h1>처분의 경위</h1><p>원고는 공사 현장에서 시공관리 업무 등을 수행하였다.</p></div>`);
    expect(labeled.occupation).toBe('배달원(일용직)');
    expect(datedLabel.occupation).toBe('요양보호사');
    expect(duty.occupation).toBe('시공관리 업무');
  });

  it('calculates tenure from an open work start to a dated collapse event',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>처분의 경위</h1><p>원고는 2012. 1. 20.부터 이 사건 사업장에서 밥 짓기, 음식조리, 도시락포장, 배달 등의 업무를 담당해</p><p>온 자인바, 2012. 5. 30. 22:40경 자리에서 일어나다가 혈관경련성 심장마비로 쓰러졌다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'4개월',workProfile:{tenureMonths:4}});
  });

  it('rejects treatment, smoking and post-exposure elapsed periods as employment tenure',()=>{
    const outpatient=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고의 주치의는 2019. 10. 1.부터 2019. 11. 30.까지 통원치료가 필요하다는 소견을 제시하였다. 원고는 회사에서 같은 동작의 작업을 지속적으로 실시하였다.</p></div>`);
    const convalescence=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 수술 후 감염관리 및 안정적인 회복을 위하여 3개월가량의 안정가료 및 지속적인 치료를 요하는 상태로서 노동에 종사할 수 없다고 주장하였다.</p></div>`);
    const smoking=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 하루 1/3갑씩 25년 동안 흡연하였으며, 1983년 입사 후 의장설치 작업을 10년간 하다가 의장제작공장으로 보직 변경되어 작업하였다.</p></div>`);
    const elapsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 광업소에서 채탄부로 3년간 근무하였다. 소음노출 중단기간 약 19년을 고려할 때 업무와 난청의 인과관계를 인정하기 어렵다.</p></div>`);
    expect(outpatient.tenureText).toBeNull();
    expect(convalescence.tenureText).toBeNull();
    expect(convalescence.occupation).toBeNull();
    expect(smoking.tenureText).not.toBe('25년');
    expect(smoking.workProfile.tenureCandidates?.some(candidate=>candidate.months===300)).toBe(false);
    expect(elapsed.tenureText).toBe('3년');
    expect(elapsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===228)).toBe(false);
  });

  it('does not promote an embedded claimant work-duration assertion that the court expressly rejects',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>가. 원고의 주장</p><p>원고는 2009. 4. 말경부터 피스톤 압입작업을 5개월동안 하였다. 다른 근로자와 교대하지 않고 5개월 동안 고정적으로 담당하였다.</p><p>나. 관계법령</p><p>별지 기재와 같다.</p><p>다. 판단</p><p>원고는 혼자서만 5개월동안 다른 작업과 교대하지 않고 피스톤 압입작업만 도맡아 하였다는 취지로 주장하였으나, 이러한 주장을 인정할만한 증거가 없다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.months===5)).toEqual(expect.arrayContaining([expect.objectContaining({isPrimary:false,searchEligible:false})]));
  });

  it('prefers the entry-sentence disease event over an older unrelated accident elsewhere in the judgment',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2005. 10. 28. 회사에 다시 입사하여 2009. 4.경부터 엔진조립부에서 근무하던 중 2009. 10. 말경 목 디스크 진단을 받았고, 2012. 2.경 경추간판 탈출증 진단을 받고 2012. 3. 8. 수술을 받았다.</p><p>가. 원고의 주장</p><p>원고는 피스톤 압입작업을 5개월동안 고정적으로 담당하였다.</p><p>나. 판단</p><p>원고는 혼자서만 5개월동안 피스톤 압입작업을 도맡았다는 취지로 주장하였으나, 이러한 주장을 인정할만한 증거가 없다.</p><p>한편 원고는 2005. 11. 1. 별도의 도어장착 과정에서 허리 통증이 발생하여 요양한 이력이 있다.</p></div>`,null,{decidedOn:'2013-01-01'});
    expect(parsed).toMatchObject({tenureText:'6년 4개월',workProfile:{tenureMonths:76,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===5)?.searchEligible).not.toBe(true);
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.text==='5일')?.searchEligible).not.toBe(true);
  });

  it('rejects workload lookback dates and keeps the claimant service-to-event range',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 2010. 11. 1. 회사에 입사하여 경비원으로 근무하다가 2014. 12. 20. 사망하였다.</p><p>한편 망인이 사망하기 전(2014. 12. 18.부터 기산한다. 이하 같다) 1주 동안 총 50시간 34분을 근무하였고, 사망하기 전 4주 동안 주당 평균 58시간을 근무하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'경비원',tenureText:'4년 1개월',workProfile:{tenureMonths:49}});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.text==='2일'||candidate.text==='3일')).toBe(false);
  });

  it('uses an explicit entry-to-through-date duty instead of a decision-date fallback',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>청구취지</h1><p>피고가 한 처분을 취소한다. 1. 처분의 경위 가. 원고는 2011. 1. 3. 주식회사 ○○○에 입사하여 2011. 4. 11.까지 ○○공장에서 경비 업무를 수행하였다.</p></div>`,null,{decidedOn:'2014-09-30'});
    expect(parsed).toMatchObject({occupation:'경비 업무',tenureText:'3개월',workProfile:{tenureMonths:3,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===3)).toMatchObject({basis:'date_calculated',searchEligible:true,isPrimary:true});
  });

  it('does not assign a third-party project period or role to the claimant',()=>{
    const witness=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2015. 3. 1. 회사에 입사하여 조립원으로 근무하다가 2016. 7. 20. 업무상 사고를 당하였다.</p><p>소외5은 2016. 7. 12.부터 2016. 7. 23.까지 기계 조립작업에 참여하였다고 진술하였다.</p><p>○○○은 기계 이전·설치 공사를 공사대금 47,000,000원에 도급받았고, 2016. 7. 9.부터 2016. 7. 15.까지 기계 이전·설치작업을 시행하였다.</p></div>`);
    const thirdParty=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>피재자는 원고 소속 일용근로자였다. 원고 소속 직원이었던 소외3는 현장팀장으로 근무하면서 피재자를 비롯한 원고 소속 근로자들을 관리·감독하였고, 2013. 1.경부터 2013. 6.까지 현장에서 근무한 내역은 아래 표와 같다.</p></div>`);
    expect(witness).toMatchObject({occupation:'조립원',tenureText:'1년 4개월',workProfile:{tenureMonths:16}});
    expect(witness.workProfile.tenureCandidates?.some(candidate=>candidate.text==='11일')).toBe(false);
    expect(thirdParty.occupation).toBeNull();
    expect(thirdParty.tenureText).toBeNull();
  });

  it('removes disposition grammar from an otherwise explicit disease name',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>피고가 2010. 1. 1. 원고에게 한 뇌실내 뇌내출혈 요양불승인처분을 취소한다.</p></div>`);
    expect(parsed.diseaseProfile.diseaseName).toBe('뇌실내 뇌내출혈');
  });

  it('rejects adjudication prose and trims collapsed medical-table labels from disease names',()=>{
    const adjudication=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>피고는 ‘발병 이전 과중부하를 받은 사실을 인정하기 어렵고 기존 질환이 자연경과에 의하여 악화되어 이 사건 상병과 업무 사이에 상당인과관계를 인정하기 어렵다’는 심의결과에 따라 요양급여신청을 불승인하였다.</p><p>진단명: 뇌경색</p></div>`);
    const legalPhrase=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>피고는 “질병이 발병하였다고 확인된 날”을 기준으로 삼았다.</p><p>원고는 병원에서 ‘COPD(만성폐쇄성폐질환), 천식’의 상병을 진단받은 진단서를 제출하면서 요양급여를 청구하였다.</p></div>`);
    const collapsedLabel=parseArchiveDecisionHtml(`<div class="order"><h1>의학적 소견</h1><p>1) 상병명 : 양쪽 감각신경성 난청, 이명2) 환자 상태 및 진료 소견 : 양측 고도 난청 소견임.</p></div>`);
    const additional=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 종전 재해로 ‘우측 손목의 상세불명 부분의 염좌 및 긴장, 엉덩이의 타박상’을 상병명으로 승인받았다.</p><p>원고는 2019. 1. 15. ‘신경뿌리병증을 동반한 경추간판장애, 추간판장애로 인한 좌골신경통’(이하 ’이 사건 추가상병‘이라 한다) 진단을 받아 2020. 3. 3. 추가상병 신청을 하였다.</p><p>피고는 상당인과관계를 인정할 수 없다는 이유로 추가상병불승인결정을 하였다.</p></div>`);
    expect(adjudication.diseaseProfile.diseaseName).toBe('뇌경색');
    expect(legalPhrase.diseaseProfile.diseaseName).toBe('COPD(만성폐쇄성폐질환), 천식');
    expect(collapsedLabel.diseaseProfile.diseaseName).toBe('양쪽 감각신경성 난청, 이명');
    expect(additional.diseaseProfile.diseaseName).toBe('신경뿌리병증을 동반한 경추간판장애, 추간판장애로 인한 좌골신경통');
  });

  it('reads quoted disease diagnoses and an unquoted diagnosed cause of death',()=>{
    const quoted=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 심한 피로를 느끼다 2000. 9. 28. ‘간경병증, 간암’ 상병을 진단 받아 치료하였다.</p></div>`);
    const death=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인의 직접 사인은 뇌출혈(지주막하출혈)로 진단되었다.</p></div>`);
    const malformedAlias=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 작업 중 쓰러져 '뇌지주막하 출혈, 중대되동맥류파열(좌측),(이하 '이 사건 상병'이라 한다)의 진단을 받았다.</p></div>`);
    expect(quoted.diseaseProfile.diseaseName).toBe('간경병증, 간암');
    expect(death.diseaseProfile.diseaseName).toBe('뇌출혈(지주막하출혈)');
    expect(malformedAlias.diseaseProfile.diseaseName).toBe('뇌지주막하 출혈, 중대되동맥류파열(좌측)');
  });

  it('prioritizes the explicitly applied disease over advisory or changed-approval wording',()=>{
    const infection=parseArchiveDecisionHtml(`<div class="order"><h1>이 유</h1><p>청구인은 검사 결과 상병명 ‘흉추 제5,6번 척추체 감염성 척추염, 완전하지마비’를 진단 받고 2017. 3. 24. 최초요양급여를 신청하였다.</p><p>자문의사는 신청 상병의 기전상 외부 치료에 의한 ‘감염’으로 질병이 시작되었을 것으로 보았다.</p></div>`);
    const changed=parseArchiveDecisionHtml(`<div class="order"><h1>이 유</h1><p>청구인은 상병명 ‘제6-7 경추간 추간판 탈출증’을 진단받아 2021. 3. 9. 최초요양급여를 신청하였다.</p><p>원처분기관은 신청 상병을 불승인하고 ‘흉부 좌상, 좌 수부 타박상’ 상병명으로 변경승인하였다.</p></div>`);
    expect(infection.diseaseProfile.diseaseName).toBe('흉추 제5,6번 척추체 감염성 척추염, 완전하지마비');
    expect(changed.diseaseProfile.diseaseName).toBe('제6-7 경추간 추간판 탈출증');
  });

  it('keeps source English miscarriage names and removes an OCR-duplicated disease suffix',()=>{
    const miscarriage=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>신청인이 요양급여 신청한 상병 ‘Spontaneus abortion’은 업무상 질병으로 불인정한다.</p></div>`);
    const duplicated=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>신청인이 요양급여 신청한 상병 “소뇌출혈, 급성수두증증”은 업무상 질병으로 인정한다.</p></div>`);
    expect(miscarriage.diseaseProfile.diseaseName).toBe('Spontaneus abortion');
    expect(duplicated.diseaseProfile.diseaseName).toBe('소뇌출혈, 급성수두증');
  });

  it('uses explicit duty wording instead of an environmental phrase or a truncated parenthesis',()=>{
    const management=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 공사 현장에서 시공관리 업무 등을 수행하였다.</p><p>원고는 약 9개월 동안 유해한 작업환경에 노출되는 업무를 수행하였다고 주장한다.</p></div>`);
    const welding=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무: 자동용접기계 제조(제관, 용접, 조립)업무</p></div>`);
    const guard=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2014. 11. 12. 아파트 경비원으로 입사하여 근무하였다.</p></div>`);
    expect(management.occupation).toBe('시공관리 업무');
    expect(welding.occupation).toBe('자동용접기계 제조(제관·용접·조립)');
    expect(guard.occupation).toBe('아파트 경비원');
  });

  it('honors an explicit approximate end month and a labeled victim event date',()=>{
    const monthEnd=parseArchiveDecisionHtml(`<div class="order"><h1>인정사실</h1><p>원고는 2012. 10. 1. 입사하여 그때부터 2013. 4.경까지 이 사건 사업장의 주차부스 관리원으로 근무하였다.</p></div>`);
    const victim=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2014. 8. 1.부터 작업하다가 2014. 8. 13. 상해를 입었다.</p><p>피재자는 피고에게 채용일을 ‘2014. 8. 1.’로, 직종을 ‘주물연마공’으로, 재해발생일시를 ‘2014. 8. 30.’로 기재하여 요양급여를 신청하였다.</p></div>`);
    expect(monthEnd).toMatchObject({occupation:'주차부스 관리원',tenureText:'6개월',workProfile:{tenureMonths:6}});
    expect(victim).toMatchObject({occupation:'주물연마공',tenureText:'30일',workProfile:{tenureMonths:1}});
    expect((victim.workProfile.tenureCandidates??[]).some(candidate=>candidate.text==='13일')).toBe(false);
  });

  it('rejects administrative qualifications, workload windows, and survivor business activity as worker tenure',()=>{
    const academic=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>시간강사의 산업재해보상보험료 부과 여부를 판단한다. 전임강사는 연구경력 2년 및 교육경력 1년 이상을 요한다.</p></div>`);
    const workload=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>부검 결과 급성심장사로 확인되며 사망 전 작업환경의 변화나 1주일 및 3개월 간의 근무기록이 확인되지 않았다.</p></div>`);
    const survivor=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 업무상 재해로 사망한 망 소외1의 배우자이다.</p><p>원고는 2014. 7.경부터 심리상담소를 운영하였다.</p></div>`,null,{decidedOn:'2015-07-28'});
    expect(academic.tenureText).toBeNull();
    expect(workload.tenureText).toBeNull();
    expect(workload.workProfile.tenureCandidates).toEqual([]);
    expect(survivor).toMatchObject({occupation:null,tenureText:null});
  });

  it('does not use a return-to-work date as the disease event',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이 유</h1><p>입사일: 2019. 3. 1.</p><p>청구인은 산재로 요양 중 2020. 3. 4. 다시 근무를 시작하였고 2020. 4. 21. 작업 중 뇌경색이 발병하였다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'1년 1개월',workProfile:{tenureMonths:13}});
  });

  it('uses the disputed disease according to additional-disease and changed-approval document purpose',()=>{
    const additional=parseArchiveDecisionHtml(`<div class="order"><h1>청구취지</h1><p>추가상병 불승인 처분의 취소를 구한다.</p><h1>이유</h1><p>청구인은 상병명 ‘뇌경색’을 승인받아 요양 중 상병명 ‘기질성 기분장애’를 추가로 진단받고 추가상병을 신청하였다.</p><p>이후 상병명 ‘뇌경색’을 진단받고 최초요양급여 신청하였다.</p></div>`);
    const changed=parseArchiveDecisionHtml(`<div class="order"><h1>청구취지</h1><p>최초요양 상병 변경승인 등 처분 취소를 구한다.</p><h1>이유</h1><p>신청 상병의 경우 ‘우측 무릎의 전방십자인대 파열, 상세불명 측부 인대의 염좌 및 긴장’에 대하여 불승인 처분하는 대신 ‘우측 슬관절 타박상’으로 변경 승인하였다.</p></div>`);
    expect(additional.diseaseProfile.diseaseName).toBe('기질성 기분장애');
    expect(changed.diseaseProfile.diseaseName).toBe('우측 무릎의 전방십자인대 파열, 상세불명 측부 인대의 염좌 및 긴장, 우측 슬관절 타박상');
  });

  it('reads a disposition disease, a contested disease definition, and an aliased diagnosis with an object marker',()=>{
    const disposition=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>고인의 상병 “직장암”은 업무상 질병으로 불인정한다.</p></div>`);
    const contested=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>불승인 상병 중 청구취지 기재 상병, 즉 ‘척추협착 요추부 제1-2 요추간, 척추협착 요추부 제2-3 요추간’을 ‘이 사건 상병’이라 한다.</p></div>`);
    const hearingLoss=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 병원에서 ‘상세불명의 청력소실’(이하 ‘이 사건 난청’이라 한다)을 진단받고 장해급여를 청구하였다.</p></div>`);
    expect(disposition.diseaseProfile.diseaseName).toBe('직장암');
    expect(contested.diseaseProfile.diseaseName).toBe('척추협착 요추부 제1-2 요추간, 척추협착 요추부 제2-3 요추간');
    expect(hearingLoss.diseaseProfile.diseaseName).toBe('상세불명의 청력소실');
  });

  it('keeps current-work tenure separate from a prior same-work duration in the same sentence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>신청인은 2015. 11. 13.자로 음식점에 입사하여 조리업무를 수행하였으며, 고용정보 원부조회에 의하면 현 사업장 이전에도 약 3년 간 동일 업무를 수행하였다.</p><h1>신청 내용</h1><p>신청인은 2017. 7. 18. 오전에 자궁에 출혈이 발생하여 병원에서 진료하였고, 2017. 7. 19. 유산이 확인되었다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'조리',tenureText:'1년 8개월',workProfile:{tenureMonths:20}});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'3년',kind:'prior_employment',isPrimary:false})]));
  });

  it('treats first-to-last-day calendar ranges as inclusive months and rejects medical-visit fragments as occupations',()=>{
    const history=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>이전 직업력</p><p>○ 2002. 7. 1. ~ 2002. 9. 30. 주식회사 ○○에서 토목시공 업무를 수행하였다.</p></div>`);
    const medical=parseArchiveDecisionHtml(`<div class="order"><h1>건강보험 수진내역</h1><p>- 2015. 3. 18.~2016. 12. 10.(5일) ○○내과의원 ‘경추통, 척추의 여러 부위’</p></div>`);
    expect(history.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'3개월',months:3})]));
    expect(medical.occupation).toBeNull();
  });

  it('preserves sequential concrete duties instead of a generic first-role fragment',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 회사에 입사하여 사료배합관련 업무를 수행하다가 판매점을 개장한 이후로 육류 도소매(저장, 보관, 판매) 업무를 수행하였다.</p></div>`);
    expect(parsed.occupation).toBe('사료배합·육류 도소매·저장·보관·판매');
  });

  it('prefers the current labeled application disease over an older medical-history disease and reads vessel mooring duties',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>청구인은 2021. 3. 4. 20:10경 사고로 상병명‘우측 견관절 극상건 파열’이 발병하였다며 원처분기관에 최초요양급여를 신청하였다.</p><h1>인정 사실</h1><p>청구인은 이 건 사업장에서 3년간 근무하였다. 선박이 입출항할 때 선박 로프를 안벽의 비트에 걸어 고정하는 작업을 담당하였고, 사고 당일 무겁고 꼬인 로프를 혼자 당겼다.</p><h1>건강보험 수진내역</h1><p>2016. 7. 25.부터 2016. 8. 5.까지 상병명‘아래팔부위의 기타굴근 및 힘줄의 손상’이 확인된다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'선박 입출항 로프 계류·당김',tenureText:'3년',diseaseProfile:{diseaseName:'우측 견관절 극상건 파열'}});
    expect(parsed.diseaseProfile.evidence[0]?.quote).toContain('최초요양급여');
  });

  it('reads an applied disease directly from a disposition sentence',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>주문</h1><p>신청인 ○○○이 요양급여 신청한 상병 ‘이명’을 산업재해보상보험법상 업무상 질병으로 불인정한다.</p><h1>인정 사실</h1><p>담당업무 : 마을버스운전</p></div>`);
    expect(parsed).toMatchObject({occupation:'마을버스운전',diseaseProfile:{diseaseName:'이명'}});
  });

  it('recognizes pneumoconiosis from health-examination and insurance-benefit wording',()=>{
    const detailed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 진폐정밀진단 결과 진폐병형 4A, 합병증 tba로 요양승인판정을 받았다.</p></div>`);
    const benefit=parseArchiveDecisionHtml(`<div class="order"><h1>처분의 경위</h1><p>원고는 피고에게 진폐보험급여를 신청하여 진폐건강진단을 받았고 그 결과 진폐병형이 정상(0/0)이라는 이유로 진폐보험급여부지급처분을 받았다.</p></div>`);
    expect(detailed.diseaseProfile.diseaseName).toBe('진폐');
    expect(benefit.diseaseProfile.diseaseName).toBe('진폐');
  });

  it('extracts a quoted diagnosis with 의 진단 and calculates a hospital caregiver tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>병원 간병사로 일하던 원고는 2006. 3 1. 07:30경 야간 근무를 마치고 퇴근하여 같은 날 집에서 쓰러져 “뇌경색”의 진단을 받았다.</p><p>원고(1947. 8. 4.생)는 2005. 6. 27. 소외 병원 간병사로 입사하여 입원 병동에서 근무하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'병원 간병사',tenureText:'8개월',diseaseProfile:{diseaseName:'뇌경색'}});
  });

  it('uses a month-level entry for current tenure and does not mistake demotion ranks for an occupation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>처분의 경위</h1><p>원고는 2011. 3. ○○산업 직원으로 입사하여 근무하던 중 2016. 3. 18. 우측 안면마비와 구음장애가 발생하였고 2016. 5. 12. 뇌경색 등(이하 ‘이 사건 상병’이라 한다) 진단을 받고 요양급여를 신청하였다.</p><h1>판단</h1><p>원고는 과장으로 입사하여 차장으로 승진하였다가 사원으로 강등되었다.</p></div>`);
    expect(parsed).toMatchObject({occupation:null,tenureText:'5년',diseaseProfile:{diseaseName:'뇌경색'}});
  });

  it('normalizes the investigated duty of stacking cut corrugated cardboard',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>사업종류: 골판지 제조업</p><p>확인된 근무기간: 2013. 9. 18. ~ 2017. 4. 1.</p><p>담당업무: 절단된 골판지를 쌓는 작업</p><h1>의학적 소견</h1><p>상병명: 난청</p></div>`);
    expect(parsed).toMatchObject({occupation:'골판지 적재',diseaseProfile:{diseaseName:'난청'}});
  });

  it('reads a malformed nested-quote disease and the claimant business-operation period and duties',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2002. 11. 13.부터 주식회사 ○○전기를 운영하고 있는 사업주로서, 2012. 7. 11. 사업장에서 쓰러져 병원으로 후송되어 '상세불명의 심장정지, 상세불명의 급성심근경색증, 상세불명의 심부전(이하 '이 사건 상병이라 한다)'의 진단을 받았다.</p><h1>인정 사실</h1><p>원고는 전기설비 설계 견적 및 소프트웨어 개발 및 공급을 목적으로 회사를 설립하여 운영하는 사업주로, 전기설비 견적 업무, 업무분장에 대한 사항, 직원 10여명의 급여, 인사관리, 회계 및 자금관리 등 회사의 모든 업무를 총괄하여 담당하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'전기설비 사업주·견적·인사·회계·자금관리 총괄',tenureText:'9년 7개월',diseaseProfile:{diseaseName:'상세불명의 심장정지, 상세불명의 급성심근경색증, 상세불명의 심부전'}});
  });

  it('reads a quoted disease diagnosed as a condition and an athlete role',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1997. 3. 1. 회사에 입사하여 럭비선수로 활동하다가 2007. 10. 29. 경기 중 사고를 당하였다.</p><p>원고는 2007. 10. 31. 병원에서 '좌측 발목관절 염좌 및 긴장, 좌측 발목관절 불안정, 좌측 발목관절 부종'의 상병으로 진단받아 요양승인을 신청하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'럭비선수',tenureText:'10년 7개월',diseaseProfile:{diseaseName:'좌측 발목관절 염좌 및 긴장, 좌측 발목관절 불안정, 좌측 발목관절 부종'}});
  });

  it('links an entry-date-and-role label to the dated accident',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>사실관계</h1><p>가) 적용관계 : 사업서비스업 나) 입사일자 및 직종 : 2019. 11. 1. ○○병원 요양보호사</p><h1>신청 내용</h1><p>청구인은 2020. 7. 25. 근무 중 사고를 당하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'요양보호사',tenureText:'8개월',workProfile:{tenureMonths:8,tenureKind:'current_employment'}});
  });

  it('preserves a work duration confirmed by four-major-insurance investigation records',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>청구인은 1994. 6. 1. 생산직으로 입사하여 섬유기계 조작업무를 수행하였다.</p><p>지난 16년 동안 산재·고용보험 등 4대보험에 가입되어 있는 사실이 원처분기관 재해조사서 등에 구체적으로 확인된다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'생산직',tenureText:'16년',workProfile:{tenureMonths:192}});
  });

  it('prefers concrete electrical-maintenance duties over a generic rank',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>업무부서 : 전기안전관리대행팀</p><p>직급 : 부장</p><p>담당업무 : 일반건축물, 공장, 모텔 등의 전기설비를 법적 점검 횟수에 따라 점검 및 유지보수하고 전기공사 업무를 담당함.</p></div>`);
    expect(parsed.occupation).toBe('전기설비 점검·유지보수·전기공사');
  });

  it('prefers the investigated technical-sales role over incidental commute wording',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>사실관계</h1><p>청구인의 담당업무는 기술영업 및 A/S로서, 도서관 장비 및 소모품 관련 영업업무, 독서통장시스템 및 도서관 관리프로그램 유지보수 및 A/S를 포함한다.</p><p>주말에는 자택에서 현장으로 바로 출근하여 업무를 수행하였다.</p></div>`);
    expect(parsed.occupation).toBe('도서관 장비 기술영업·유지보수·A/S');
  });

  it('uses entry-to-event tenure and current duties across a same-employer reassignment',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1984. 12. 30. 회사에 입사하여 배관파이프 연결과 볼팅작업을 수행하다가, 1992. 6. 1.부터 지게차 운전과 자재 검수작업 등을 수행해온 근로자인바, 2007. 5. 10. 팔이 저리고 목 부위에 통증이 발생하였다.</p><h1>인정 사실</h1><p>원고는 1984. 12. 30. 회사에 입사하여 1992. 5. 30.까지 배관파이프 연결 및 볼팅작업을 수행하다가 1992. 6. 1. 자재운영부로 전환배치되어 현재까지 자재관리업무를 수행하고 있다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'지게차 운전·자재 검수·자재관리',tenureText:'22년 4개월',workProfile:{tenureMonths:268,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.months===89)).toMatchObject({isPrimary:false});
  });

  it('does not mistake same-day death wording for an entry-day event',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>사실관계</h1><p>재해근로자는 2000. 6. 1. 이 사건 사업장에 입사하여 채용 관련 프로그램 유지·관리 업무를 수행해오던 자로, 2016. 4. 25. 02:00경 집을 나간 후 미귀가자로 신고되어 같은 날 12:30경 저수지에서 사망한 채 발견되었다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'15년 10개월',workProfile:{tenureMonths:190,tenureKind:'current_employment'}});
  });

  it('does not link same-day death wording to a remote entry date when a later accident heading follows',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>사실관계</h1><p>재해근로자는 2000. 6. 1. 이 건 사업장에 입사하여 2008년부터 채용 관련 프로그램의 유지·관리 업무를 수행해오던 자로, 2016. 4. 25. 02:00경 집을 나간 후 미귀가자로 신고되어 같은 날 12:30경 저수지 부근에서 익사체로 발견되었다. 2) 경찰서 사건사고사실확인원에 따르면 구조대가 익사체를 발견하였다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'15년 10개월',workProfile:{tenureMonths:190,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.text==='1일')).toBe(false);
  });

  it('prefers the current case workplace duration over a prior same-role career',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>원고는 2008. 11. 20.부터 2011. 7. 31.까지 2년 이상 건축사사무소에서 건축설계 업무를 담당한 사실이 있고, 2012. 10.경 이 사건 건축사사무소에 입사하여 이 사건 상병 발병일인 2016. 3. 9.까지 3년 이상 건축설계 업무를 하였다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'3년 이상',workProfile:{tenureMonths:36,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'2년 이상',isPrimary:false})]));
    expect(parsed.workProfile.employmentHistory).not.toEqual(expect.arrayContaining([expect.objectContaining({startDate:'2008-11-20',endDate:'2016-03-09'})]));
  });

  it('prefers a source-stated mining exposure career over later non-noise work',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>처분내용</h1><p>청구인은 1966. 12. 7.~1997. 3. 31.까지 ○○광업소 채탄부 및 고갱부에서 약 31년 3개월간 근무하였다.</p><h1>사실관계</h1><p>소음유발부서를 떠난 후 2006년 2월~2015년 6월까지 비소음 사업장에서 일용근로자로 근무한 사실이 고용보험일용근로내역에서 확인된다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'31년 3개월',workProfile:{tenureMonths:375,tenureKind:'exposure'}});
  });

  it('links an earlier listed death date to a later listed workplace entry date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>사실관계</h1><p>재해근로자는 2018. 8. 22. 09:15경 자택 근처에서 쓰러져 의료기관으로 이송되었으나 도착 전 사망하였다.</p><p>재해근로자는 이 사건 사업장에 2018. 2. 26. 입사하여 클린센터 및 재활용선별장 야간 보안경비원으로 근무하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'클린센터 및 재활용선별장 야간 보안경비원',tenureText:'5개월',workProfile:{tenureMonths:5,tenureKind:'current_employment'}});
  });

  it('uses death-bound current tenure despite a later post-death shift-change date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>이 사건 사업장은 재해근로자 사망 후 이러한 상황을 반영하여 2018. 11. 1.부터 3인 3교대제 근무로 전환하였다. 재해근로자는 약 33년간 경찰로 근무하였고 재해근로자가 사망 시까지 근무한 기간은 약 6개월로 통상 업무 적응 기간에 해당한다. 5. 사실관계 1) 재해근로자는 2018. 8. 22. 09:15경 자택 근처 등산로에 쓰러져 의료기관으로 이송되었으나 도착 전 사망하였다. 2) 재해근로자는 이 사건 사업장에 2018. 2. 26. 입사하여 클린센터 및 재활용선별장 야간 보안경비원으로 근무하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'클린센터 및 재활용선별장 야간 보안경비원',tenureText:'6개월',workProfile:{tenureMonths:6,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.isPrimary)).toMatchObject({text:'6개월',searchMonths:[6,5]});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.text==='3개월')).toBe(false);
    expect(parsed.workProfile.employmentHistory).toEqual(expect.arrayContaining([expect.objectContaining({startDate:'2018-02-26',endDate:'2018-08-22',durationMonths:5})]));
  });

  it('ignores a later negated accident sentence when linking entry to the actual fatal event',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>청구취지 및 항소취지</h1><p>망인은 1999. 8. 1. 주식회사 ○○에 영업 사원으로 입사하여 근무하였다. 망인은 2008. 11. 3. 출근 중 옹벽을 들이받고 병원으로 옮겨졌으나 외상성 심장 파열로 사망하였다.</p><h1>이유</h1><p>소외인은 2008. 3. 1. 영업소장으로 발령받았으나, 사업주가 제공한 교통수단을 이용하던 중 사고가 발생한 것이 아니다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'영업 사원',tenureText:'9년 3개월',workProfile:{tenureMonths:111}});
  });

  it('does not use a staffing-change date as the endpoint of a later death tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>청구취지</h1><p>망인은 2004. 11. 22. 병원 원무팀에 입사하여 근무하였다. 망인은 2015. 1. 5. 평소보다 일찍 출근한 후 잠적하였고, 2015. 1. 10. 차량 안에서 사망한 채 발견되었다.</p><h1>이유</h1><p>망인의 사망은 업무상 재해에 해당하지 않는다. 관리과 직원이 2014. 1. 2.경 3명에서 2명으로 감축된 이후 적응장애가 악화되어 자살에 이르게 된 것이라는 취지의 보고서가 제출되었다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'10년 1개월',workProfile:{tenureMonths:121}});
  });

  it('does not aggregate medical-treatment date ranges into employment tenure or occupation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2006. 2. 15. ~ 2007. 3. 8. 본태성 고혈압으로 진료를 받았다.</p><p>원고는 2007. 6. 18. ~ 2010. 11. 11. 당뇨병으로 치료를 받았다.</p><p>업무와의 관련성보다는 지병의 악화에 의한 자연발생으로 사료됨.</p></div>`);
    expect(parsed).toMatchObject({occupation:null,tenureText:null,workProfile:{tenureMonths:null}});
    expect(parsed.workProfile.tenureCandidates).toHaveLength(0);
  });

  it('keeps compensation administration ranges non-searchable and out of representative tenure',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>2003. 1. 1.부터 2008. 6. 30.까지는 통상임금 변동률을 기준으로 평균임금 증감을 거쳐 장해급여액을 결정하고, 기지급급여액과의 차액에 대하여 추가지급결정 또는 추가징수결정을 한다.</p></div>`);
    expect(parsed.tenureText).toBeNull();
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.searchEligible)).toBe(false);
  });

  it('collapses equivalent current-tenure candidates that share a start date and month value',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2009. 6. 9.부터 공사현장에서 일용직 형틀목공으로 근무하던 중 2009. 8. 30. 출근 준비를 하다가 쓰러져 뇌내출혈을 진단받았다.</p><p>원고는 2009. 6. 9.부터 이 사건 공사현장에서 일용직 형틀목공으로 근무하다가 같은 달 중순부터 작업반장 업무를 수행하였다.</p><p>원고는 2009. 8. 26. 작업 중 감전사고를 당한 이후 증상을 호소하다가 이 사건 상병을 진단받았다.</p></div>`);
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.months===2&&candidate.kind==='current_employment')).toHaveLength(1);
  });

  it('prefers a direct development role over a leading argument fragment',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>신청 내용</h1><p>신청인은 2011. 5. 2. 회사에 입사하여 자동차부품 개발업무를 수행한 근로자로서, 2019. 5. 13. 업무 중 뇌경색 증상이 발생하였다.</p><h1>신청인 주장</h1><p>주된 업무 중 외주업체 선정 및 관리업무와 선정 및 발주에 따른 대금 결제업무로 스트레스를 받았다.</p></div>`);
    expect(parsed.occupation).toBe('자동차부품 개발업무');
  });

  it('removes hearing-attendance prose from a concrete care-worker role',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>위원회 판단 및 결론</h1><p>신청인은 심의회의에 참석하여 요양보호사 업무를 수행하면서 어르신들을 돌보는 과정에서 무리를 많이 하였다고 진술하였다.</p></div>`);
    expect(parsed.occupation).toBe('요양보호사');
  });

  it('recognizes concrete committee-chair, researcher and crusher roles',()=>{
    const chair=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직종 : 조합장</p></div>`);
    const researcher=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>담당업무 : 선임연구원</p></div>`);
    const crusher=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>직종 : 조쇄공</p></div>`);
    expect(chair.occupation).toBe('조합장');
    expect(researcher.occupation).toBe('선임연구원');
    expect(crusher.occupation).toBe('조쇄공');
  });

  it('reads an 업무내용 label and preserves a sequential mining-role history',()=>{
    const labeled=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>업무내용 : 운전 및 잡심부름(기능업무보조)</p></div>`);
    const mining=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 2002. 10. 7. 광업소에 선관원으로 입사하여 권양기 운전원, 전기수리원, 채탄부를 거쳐 기계수리원으로 2015. 7. 1. 퇴사할 때까지 약 13년간 광산업에 종사하였다.</p></div>`);
    expect(labeled.occupation).toBe('운전 및 잡심부름(기능업무보조)');
    expect(mining.occupation).toBe('선관원·권양기 운전원·전기수리원·채탄부·기계수리원');
  });

  it('binds business dates to the actual organization subject and keeps the claimant concrete role',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>피재자는 △△미콘(주)와 레미콘 운반도급 계약을 맺은 특수형태근로종사자로, 2014. 11. 16. 창고에서 추락하여 같은 달 20일 사망하였다.</p><p>△△미콘(주)는 생산직 8명과 피재자를 포함한 지입차주 형태의 수송담당 54명으로 이루어져 있다. △△건설기계는 2003년부터 별개의 사업으로 지입차주들을 대상으로 차량정비 사업을 하고 있고, 이○○은 2009. 9월부터 타이어 수리업을 운영하고 있다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'레미콘 운반 특수형태근로종사자(지입차주)',tenureText:null,workProfile:{tenureMonths:null}});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.months===142)).toBe(false);
  });

  it('keeps a closed claimant business-operation period out of worker tenure and occupation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>청구인은 1998. 9. 1.부터 2011. 8. 26.까지 □□□과 공동사업주로 △△△△를 운영하다가 폐업하였고, 각 1/2씩 투자하여 크레인 1대를 운영하였다.</p><p>청구인은 근로계약이 없고 사업주의 지휘감독을 받지 않으면서 본인 스스로 근무시간과 장소를 선택하고 정비에 필요한 작업도구·비품 등을 직접 구입하여 사용하는 자로 근로자로서의 지위는 없다.</p></div>`);
    expect(parsed).toMatchObject({occupation:null,tenureText:null,workProfile:{tenureMonths:null}});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'12년 11개월',kind:'assignment',isPrimary:false,searchEligible:false})]));
  });

  it('uses the confirmed worker career instead of a later business-owner operation range',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고가 사업주로서 분진사업장을 운영한 기간(1993. 6. 8.~2011. 8. 16.) 이전에 근로자로서 근무한 기간의 분진으로 진폐증이 발병하였다고 단정할 수 없다.</p><p>객관적 자료와 사실조회결과를 모두 반영하면 원고의 석공 근로자로서의 근무기간은 최대 18년 이하이다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'석공',tenureText:'18년',workProfile:{tenureMonths:216}});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'18년 2개월',kind:'assignment',isPrimary:false,searchEligible:false})]));
  });

  it('does not promote an unverified career component above the confirmed total career',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>소득금액증명상 확인되지는 않지만, 원고는 1976년부터 1982년까지 약 7년 동안 ○○○○에서 석공으로 근무하였다고 주장하였다. 위와 같이 확인되는 원고의 분진작업 기간은 18년이다. 객관적 자료와 사실조회결과를 모두 반영하면 원고의 석공 근로자로서의 근무기간은 최대 18년 이하이다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'석공',tenureText:'18년',workProfile:{tenureMonths:216}});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([expect.objectContaining({text:'7년',isPrimary:false,searchEligible:false})]));
  });

  it('does not turn a prior lawsuit filing date and allegation into current tenure or occupation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2016. 9. 13. 피고를 상대로, 원고가 ○○ 주식회사에 입사하여 ○○공장에서 근무하던 중 해머 작업을 수행하는 과정에서 상병을 입었다고 주장하면서 요양불승인처분의 취소를 구하는 소를 제기하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:null,tenureText:null,workProfile:{tenureMonths:null}});
    expect(parsed.workProfile.tenureCandidates?.some(candidate=>candidate.searchEligible)).toBe(false);
  });

  it('normalizes a detailed tire-forming process instead of keeping a referential fragment',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 2002. 5. 6. 회사에 입사하여 타이어 성형공정에서 근무하였다. 원고는 타이어를 제작하기 위해서 스틸체파 결합작업, 사이드재료 운반, 비드 장착작업, 나일론체파 교체작업, 림쿠션과 빈라이너 교체작업, 드럼 교체작업 및 카커스 교체작업의 공정 업무를 수행하였다. 2011. 10. 26. 작업 중 허리 통증이 발생하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'타이어 성형공정',tenureText:'9년 5개월',workProfile:{tenureMonths:113}});
  });

  it('prefers an objectively reviewed career over a longer unsupported claimant assertion',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>인정 사실</h1><p>- 이전직력 : 2008.05.01.~2018.12./(주)□□ 외 다수/형틀목수/고용보험일용근로내역</p><p>(※직종별 근무기간 : 형틀목수 2012.06.~2019.01.(1554일), 건설일용 2010.07.(1일), 재해자 주장으로는 1992~2019(약 27년)간 형틀목수 업무 수행하였다고 함.</p><p>- 근거자료는 없으나 1992년부터 형틀 목수 업무를 수행하여 실질적인 직업력은 27년 정도이며, 고용보험 일용근로내역 외의 현장에서도 계속적으로 근무하였다고 주장함.</p><p>1) 직업력 검토 결과 재해자는 건설업 형틀 목공 종사자로 2012.6월부터 재해일 2019.3월까지 약 7년의 형틀목수 직력이 확인되며, 재해자는 1992년부터 총 27년의 동일직력 근무기간을 주장함.</p><p>신청자는 적어도 7년 이상의 객관적 근무기간이 확인된다.</p><h1>위원회 판단 및 결론</h1><p>신청인은 1992년부터 약 27년 동안 형틀 목수 업무를 수행하였다고 신청하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'형틀목수',tenureText:'7년',workProfile:{tenureMonths:84,tenureKind:'total_employment'}});
    expect(parsed.workProfile.tenureCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({text:'7년',months:84,isPrimary:true,searchEligible:true}),
      expect.objectContaining({text:'27년',months:324,isPrimary:false,searchEligible:false}),
    ]));
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.months===128).every(candidate=>!candidate.searchEligible)).toBe(true);
  });

  it('sums disjoint periods at the same workplace without counting the employment gap',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>망인은 2023. 9. 14. 사망하였다.</p><p>망인은 'AA' 지사인 이 사건 사업장에서 2022. 11.경부터 2023. 3.경까지, 2023. 6.경부터 사망일까지 배달기사로 근무하였다.</p><p>망인은 2023. 9. 12. 배달을 위해 오토바이를 운전하던 중 사고를 당했고 비장파열로 인한 저혈량성 쇼크로 2023. 9. 14. 사망하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'배달기사',tenureText:'8개월',workProfile:{tenureMonths:8,tenureKind:'current_employment',tenureBasis:'aggregate_calculated'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.isPrimary)).toMatchObject({months:8,searchEligible:true});
    expect(parsed.workProfile.tenureCandidates?.filter(candidate=>candidate.months===5).every(candidate=>!candidate.searchEligible)).toBe(true);
    expect(parsed.workProfile.employmentHistory).toEqual(expect.arrayContaining([
      expect.objectContaining({startDate:'2022-11-01',endDate:'2023-03-01',durationMonths:5}),
      expect.objectContaining({startDate:'2023-06-01',endDate:'2023-09-14',durationMonths:3}),
    ]));
  });

  it('removes referential prefixes from a concrete technical-support occupation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>원고는 1995. 3. 6. 회사에 입사하여 일반 고객 상담원으로 근무하였다.</p><p>회사는 원고를 고객서비스지원그룹으로 발령했고, 원고는 위 기간 동안 서비스센터의 수리 정확도, 고객만족도 정리·분석 등 각종 기술지원업무를 수행하였다.</p><p>원고는 2005. 3. 18. 근무 중 쓰러져 적응장애 진단을 받았다.</p></div>`);
    expect(parsed.occupation).toBe('서비스센터 수리 정확도·고객만족도 정리·분석·기술지원업무');
  });

  it('reads compact labels without line breaks and preserves a one-day contract as one day',()=>{
    const raw=JSON.stringify({source:'law_iaciac',source_id:'7501',order:'기각',reason:'심사결정서 등 관련 자료상 확인되는 사실관계는 다음과 같다.1) 재해근로자는 2018. 7. 13. 안동 소재 건설 현장에서 동료근로자와 음주를 한 후 동료근로자의 차량을 타고 귀가하던 중 차량이 우측 경사면을 충돌한 뒤 중앙선을 넘어 반대편 하천으로 추락하여 전도되는 교통사고로 익사하여 사망하였다.2) 근로관계 등○ 입사일: 2018. 7. 13.○ 계약기간: 2018. 7. 13(당일)○ 임금: 160,000원○ 근로형태: 일용직○ 담당업무: 농로보수공사현장 콘크리트 타설 보조업무○ 근무시간: 08:00~17:00○ 휴게시간: 점심시간 12:00~13:003) 사고 당일 재해근로자의 행적을 확인하였다.'});
    const parsed=parseArchiveDecisionHtml(lawOpenDataJsonToArchiveHtml(raw,'iaciac'));
    expect(parsed).toMatchObject({occupation:'농로보수공사현장 콘크리트 타설 보조업무',tenureText:'1일',workProfile:{tenureMonths:1,tenureKind:'current_employment'}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.isPrimary)).toMatchObject({text:'1일',searchEligible:false});
  });

  it('keeps a confirmed employment range even when the case concerns average-wage calculation',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이 유</h1><p>청구인은 최종 분진사업장인 ‘○○탄좌(주)○○광업소’에서 1971. 8. 10. ~ 1978. 9. 30.까지 근무한 이력이 확인되며, 진폐 장해등급이 결정되어 평균임금 산정시 실제 임금 자료를 확인하였다.</p></div>`);
    expect(parsed).toMatchObject({tenureText:'7년 1개월',workProfile:{tenureMonths:85}});
    expect(parsed.workProfile.tenureCandidates?.find(candidate=>candidate.isPrimary)).toMatchObject({kind:'current_employment',searchEligible:true});
  });

  it('uses recognized-facts context to connect a narrative entry date to the accident date',()=>{
    const parsed=parseArchiveDecisionHtml(`<div class="order"><h1>이유</h1><p>소외1은 2007. 5. 3. 저녁 회식 후 귀가하다가 계단에서 추락하는 사고를 당한 후 요양승인을 신청하였다. 피고는 2007. 6. 15. 이를 불승인하였고, 소외1은 2008. 9. 11. 사망하였다.</p><p>다음의 각 사실을 인정할 수 있다.</p><p>원고는 1987. 11. 1. 소외 공단에 입사하여 2007. 2. 12.부터 본사 혁신기획실에서 근무하게 되었다.</p><p>원고가 혁신기획실로 전보된 후 2007. 5. 3. 혁신기획실장이 주도하여 혁신기획실 차장협의회 회식을 가졌다.</p><p>회식은 2007. 5. 30. 이루어졌으며 원고는 같은 날 23:50경 자택 앞 계단에서 추락하는 사고를 당하였다.</p></div>`);
    expect(parsed).toMatchObject({occupation:'혁신기획실 차장',tenureText:'19년 6개월',workProfile:{tenureMonths:234,tenureKind:'current_employment'}});
  });

  it('turns authenticated Law Open Data URLs into public reader links',()=>{
    expect(publicArchiveSourceUrl({sourceType:'law_prec_comwel',sourceId:'law_prec_comwel:369686',sourceUrl:'https://www.law.go.kr/DRF/lawService.do?target=prec&ID=369686&type=HTML'})).toBe('https://www.law.go.kr/LSW/precInfoP.do?precSeq=369686');
    expect(publicArchiveSourceUrl({sourceType:'law_iaciac',sourceId:'law_iaciac:12699',caseNo:'2010-2071호',sourceUrl:'https://www.law.go.kr/DRF/lawService.do?target=iaciac&ID=12699&type=HTML'})).toBe('https://www.law.go.kr/LSW/decsnDocSc.do?menuId=11&subMenuId=713&tabMenuId=715&query=2010-2071%ED%98%B8');
    expect(publicArchiveSourceUrl({sourceType:'comwel_court_web',sourceUrl:'https://sanjaecase.comwel.or.kr/service/dataView?id=2009'})).toBe('https://sanjaecase.comwel.or.kr/service/dataView?id=2009');
  });
});
