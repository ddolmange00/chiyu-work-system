const field = (fieldKey, label, type='short_text', group='사건 진행', extra={}) => ({
  fieldKey, label, type, group, requiredAt:'never', sensitivityTier:'A', llmAllowed:false,
  retentionPolicy:'case_plus_3y', analysisAllowed:['code','integer','money','date','boolean'].includes(type),
  legalTags:['health_context'], ...extra
});

const protectedIdentity = [
  field('protected.rrn','주민등록번호','short_text','보호정보',{sourceHeader:'주민번호',sensitivityTier:'B1',analysisAllowed:false,legalTags:['unique_identifier','personal_data']}),
  field('protected.address','상세 주소','long_text','보호정보',{sourceHeader:'주소',sensitivityTier:'B1',analysisAllowed:false,legalTags:['personal_data']})
];

const common = [
  field('case.reference','기존 사건 연번','short_text','사건 기본',{sourceHeader:'연번',legalTags:[]}),
  field('case.sales_owner','영업 담당자','short_text','사건 기본',{sourceHeader:'영업 담당자',legalTags:['personal_data']}),
  field('case.channel','영업 경로','code','사건 기본',{sourceHeader:'영업 경로',options:['소개','영업','워킹','홍보','온라인','기타'],legalTags:[]}),
  field('case.contract_date','약정일자','date','사건 기본',{sourceHeader:'약정일자',legalTags:[]}),
  field('case.assignee','담당자','short_text','사건 기본',{sourceHeader:'담당자',legalTags:['personal_data']}),
  field('case.agency_proxy','소속·대리인','short_text','공단 진행',{sourceHeader:'소속/대리인',legalTags:[]}),
  field('case.filed_date','접수일자','date','공단 진행',{sourceHeader:'접수일자',legalTags:[]}),
  field('case.agency_stage','공단 진행상황','short_text','공단 진행',{sourceHeader:'진행상황',legalTags:[]}),
  field('case.branch','관할 지사','short_text','공단 진행',{sourceHeader:'지사',legalTags:[]}),
  field('case.agency_owner','공단 담당자','short_text','공단 진행',{sourceHeader:'공단 담당자',legalTags:['personal_data']}),
  field('case.agency_phone','공단 담당자 연락처','short_text','공단 진행',{sourceHeader:'공단 담당자 연락처',legalTags:['personal_data']}),
  field('case.memo','사건 비고','long_text','메모',{sourceHeader:'비고',analysisAllowed:false,legalTags:['sensitive_data']})
];

const assessment = [
  field('assessment.target_stage','검토 대상 단계','code','결과 가능성 검토',{options:['최초 신청','심사·재심사','행정소송'],analysisAllowed:true,llmAllowed:true,legalTags:[]}),
  field('assessment.diagnosis_direction','상병 진단 판단','code','결과 가능성 검토',{options:['유리','중립','불리','미확인'],analysisAllowed:true,llmAllowed:true}),
  field('assessment.diagnosis_evidence','상병 진단 근거','long_text','결과 가능성 검토',{placeholder:'상병명, 검사·영상, 전문의 소견을 개인정보 없이 기록',analysisAllowed:true,llmAllowed:true}),
  field('assessment.work_exposure_direction','업무·노출 판단','code','결과 가능성 검토',{options:['유리','중립','불리','미확인'],analysisAllowed:true,llmAllowed:true}),
  field('assessment.work_exposure_evidence','업무·노출 근거','long_text','결과 가능성 검토',{placeholder:'직력, 반복·중량·자세, 소음·분진·유해물질의 기간과 강도',analysisAllowed:true,llmAllowed:true}),
  field('assessment.timeline_direction','시간적 연관성 판단','code','결과 가능성 검토',{options:['유리','중립','불리','미확인'],analysisAllowed:true,llmAllowed:true}),
  field('assessment.timeline_evidence','발병·악화 시간선 근거','long_text','결과 가능성 검토',{analysisAllowed:true,llmAllowed:true}),
  field('assessment.medical_direction','의학·검사자료 판단','code','결과 가능성 검토',{options:['유리','중립','불리','미확인'],analysisAllowed:true,llmAllowed:true}),
  field('assessment.medical_evidence','의학·검사자료 근거','long_text','결과 가능성 검토',{analysisAllowed:true,llmAllowed:true}),
  field('assessment.corroboration_direction','보강자료 판단','code','결과 가능성 검토',{options:['유리','중립','불리','미확인'],analysisAllowed:true,llmAllowed:true}),
  field('assessment.corroboration_evidence','현장·동료·문서 보강자료','long_text','결과 가능성 검토',{placeholder:'근무표, 작업환경, 동료 진술, CCTV 등',analysisAllowed:true,llmAllowed:true}),
  field('assessment.alternative_direction','업무 외 원인 판단','code','결과 가능성 검토',{options:['유리','중립','불리','미확인'],analysisAllowed:true,llmAllowed:true}),
  field('assessment.alternative_evidence','기왕증·업무 외 원인 검토','long_text','결과 가능성 검토',{analysisAllowed:true,llmAllowed:true}),
  field('assessment.adverse_evidence','상대방이 지적할 불리한 사실','long_text','결과 가능성 검토',{analysisAllowed:true,llmAllowed:true}),
  field('assessment.legal_fit_direction','질병별 인정기준 판단','code','결과 가능성 검토',{options:['유리','중립','불리','미확인'],analysisAllowed:true,llmAllowed:true}),
  field('assessment.legal_fit_evidence','질병별 인정기준 부합 근거','long_text','결과 가능성 검토',{analysisAllowed:true,llmAllowed:true})
];

const archiveRecord = [
  field('archive.procedure_stage','판단이 나온 절차 단계','code','판단 아카이브 기록',{options:['최초 신청','질병판정','심사','재심사','행정소송','사건 운영'],requiredAt:'case_close',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true,legalTags:[],description:'공공 판례·판정례와 같은 절차 축으로 비교합니다.'}),
  field('archive.outcome','최종 처분·판단 결과','code','판단 아카이브 기록',{options:['인정','일부인정','변경인정','취소','일부취소','불인정','불승인','부지급','기각','각하','파기환송','기타'],requiredAt:'case_close',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true,legalTags:[],description:'결과를 저장하면 비식별 자체 아카이브 기록이 생성됩니다.'}),
  field('archive.decided_on','처분·선고일','date','판단 아카이브 기록',{sensitivityTier:'C',analysisAllowed:true,llmAllowed:true,legalTags:[]}),
  field('archive.case_title','비식별 사례 제목','short_text','판단 아카이브 기록',{placeholder:'예: 12년 반복 중량물 작업과 회전근개 파열 인정 사례',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true,legalTags:[],description:'고객 이름·연락처·사업장명은 적지 않습니다.'}),
  field('archive.body_part','비교 신체 부위','short_text','판단 아카이브 기록',{placeholder:'예: 양측 어깨',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true}),
  field('archive.occupation','비교 직종','short_text','판단 아카이브 기록',{placeholder:'예: 요양보호사',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true}),
  field('archive.tenure_band','직력 구간','code','판단 아카이브 기록',{options:['1년 미만','1–5년','5–10년','10–20년','20년 이상','미확인'],sensitivityTier:'C',analysisAllowed:true,llmAllowed:true,legalTags:[]}),
  field('archive.benefit_type','보험급여·청구 유형','short_text','판단 아카이브 기록',{placeholder:'예: 요양급여 최초 신청',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true,legalTags:[]}),
  field('archive.summary','비식별 사실·쟁점 요약','long_text','판단 아카이브 기록',{placeholder:'업무 내용, 노출 기간, 상병과 핵심 쟁점을 개인 식별정보 없이 요약',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true,description:'검색 결과의 사례 요약으로 사용합니다.'}),
  field('archive.decision_reason','처분기관·법원의 판단 이유','long_text','판단 아카이브 기록',{placeholder:'어떤 사실과 증거를 근거로 결론이 났는지 기록',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true,description:'결론 문구가 아니라 판단 논리를 기록합니다.'}),
  field('archive.favorable_factors','인정·유리 요인','long_text','판단 아카이브 기록',{placeholder:'인정요건을 충족한 사실과 증거를 항목별로 기록',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true}),
  field('archive.unfavorable_factors','불인정·불리 요인','long_text','판단 아카이브 기록',{placeholder:'반대사실, 누락 자료, 처분기관의 배척 논리를 기록',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true}),
  field('archive.evidence_strategy','입증 전략·확보 증거','long_text','판단 아카이브 기록',{placeholder:'작업영상, 공정표, 동료 진술, 의무기록 등 실제 효력이 있었던 자료',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true}),
  field('archive.medical_issue','의학 쟁점','long_text','판단 아카이브 기록',{placeholder:'진단 근거, 기왕증, 자연경과, 업무상 악화 판단',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true}),
  field('archive.reason_codes','판단 키워드·코드','long_text','판단 아카이브 기록',{placeholder:'예: WORK_LOAD, MEDICAL_EVIDENCE (쉼표 또는 줄바꿈 구분)',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true,legalTags:[]}),
  field('archive.legal_citations','관련 법률 조항','long_text','판단 아카이브 기록',{placeholder:'산업재해보상보험법 제37조\n산업재해보상보험법 시행령 제34조',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true,legalTags:[]}),
  field('archive.next_check','다음 착수에서 먼저 확인할 점','long_text','판단 아카이브 기록',{placeholder:'다음 유사 사건의 상담·착수 전에 확인할 질문과 자료',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true}),
  field('archive.source_reference','결정문·자료 참조 위치','short_text','판단 아카이브 기록',{placeholder:'예: 공단 결정서 4쪽, 사건철 문서명 (외부 공개 URL은 제외)',sensitivityTier:'C',analysisAllowed:true,llmAllowed:true,legalTags:[]})
];

const claims = Array.from({length:10},(_,index)=>field(`benefit.claim_${index+1}`,`${index+1}차 신청`,'date','보험급여',{sourceHeader:`${index+1}차 신청`,legalTags:[]}));

const forms = [
  {
    schemaId:'case.hearing',title:'난청 사건 관리',diseaseId:'hl',sourceSheet:'난청',fields:[...protectedIdentity,...common,...assessment,...archiveRecord,
      field('hearing.first_hospital','초진병원','short_text','검사·특진',{sourceHeader:'초진병원'}),
      field('hearing.first_exam_date','1차 초진','date','검사·특진',{sourceHeader:'1차 초진'}),
      field('hearing.special_hospital','특진병원','short_text','검사·특진',{sourceHeader:'특진병원'}),
      field('hearing.exam_request','진찰요구서','date','검사·특진',{sourceHeader:'진찰요구서'}),
      field('hearing.research_agency','전문조사기관','short_text','조사',{sourceHeader:'전문조사기관'}),
      field('hearing.research_request','전문조사·진찰요구서','date','조사',{sourceHeader:'전문조사 / 진찰요구서'}),
      ...Array.from({length:5},(_,i)=>field(`hearing.special_exam_${i+1}`,`${i+1}차 특진`,'date','검사·특진',{sourceHeader:`${i+1}차 특진`})),
      field('hearing.air_conduction','기도 수치','short_text','청력 수치',{sourceHeader:'기도'}),
      field('hearing.bone_conduction','골도 수치','short_text','청력 수치',{sourceHeader:'골도'}),
      field('hearing.speech','어음 수치','short_text','청력 수치',{sourceHeader:'어음'}),
      field('hearing.abr','ABR','short_text','청력 수치',{sourceHeader:'ABR'}),
      field('hearing.impedance','임피던스','short_text','청력 수치',{sourceHeader:'임피던스'}),
      field('hearing.exam_notes','검사 특이사항','long_text','청력 수치',{sourceHeader:'특이사항'}),
      field('hearing.investigation_date','조사 일정','date','조사',{sourceHeader:'조사 일정'}),
      field('hearing.reexam_hospital','재특진병원','short_text','재특진',{sourceHeader:'재특진병원'}),
      ...Array.from({length:4},(_,i)=>field(`hearing.reexam_${i+1}`,`${i+1}차 재특진`,'date','재특진',{sourceHeader:`${i+1}차 재특진`})),
      field('decision.outcome','처분결과','code','처분',{sourceHeader:'처분결과'}),
      field('decision.date','처분일자','date','처분',{sourceHeader:'처분일자',legalTags:[]})]
  },
  {
    schemaId:'case.musculoskeletal',title:'근골격계 사건 관리',diseaseId:'msk',sourceSheet:'근골격계',fields:[...protectedIdentity,...common,...assessment,...archiveRecord,
      field('investigation.kind','전문조사·지사조사','short_text','조사',{sourceHeader:'전문조사/지사조사'}),
      field('investigation.request_date','조사·진찰요구서','date','조사',{sourceHeader:'전문조사 / 진찰요구서'}),
      field('investigation.schedule','조사 일정','date','조사',{sourceHeader:'전문조사 / 일정'}),
      field('msk.body_part','부위','code','상병·직력',{sourceHeader:'부위'}),
      field('msk.diagnosis','상병명','short_text','상병·직력',{sourceHeader:'상병명'}),
      field('msk.occupation','직종','short_text','상병·직력',{sourceHeader:'직종'}),
      field('msk.tenure','직력','short_text','상병·직력',{sourceHeader:'직력'}),
      field('committee.required','질판위','boolean','질병판정위원회',{sourceHeader:'질판위'}),
      field('committee.filed_date','질판위 접수','date','질병판정위원회',{sourceHeader:'질판위 접수'}),
      field('committee.hearing_date','질판위 심의','date','질병판정위원회',{sourceHeader:'질판위 심의'}),
      field('decision.reason','접수지연·불승인사유','long_text','처분',{sourceHeader:'접수지연사유/불승인사유 (비고)',analysisAllowed:false}),
      field('decision.outcome','처분결과','code','처분',{sourceHeader:'처분결과'}),
      field('decision.date','요양 승인·불승인 일자','date','처분',{sourceHeader:'요양 승인/불승인 일자',legalTags:[]}),
      field('decision.disability_date','장해승인일자','date','처분',{sourceHeader:'장해승인일자',legalTags:[]}),
      field('care.provider','의료기관명','short_text','요양·급여',{sourceHeader:'의료기관명'}),
      field('care.branch','요양관할지사','short_text','요양·급여',{sourceHeader:'요양관할지사',legalTags:[]}),
      field('care.start_date','요양시작일','date','요양·급여',{sourceHeader:'요양시작일',legalTags:[]}),
      field('care.end_date','요양종결일','date','요양·급여',{sourceHeader:'요양종결일',legalTags:[]}),
      field('benefit.claim_cycle','청구주기','short_text','보험급여',{sourceHeader:'청구주기',legalTags:[]}),...claims]
  },
  {
    schemaId:'case.pneumoconiosis',title:'진폐최초 사건 관리',diseaseId:'pneu',sourceSheet:'진폐최초',fields:[...protectedIdentity,...common,...assessment,...archiveRecord,
      field('pneu.first_hospital','초진병원','short_text','초진·정밀',{sourceHeader:'초진병원'}),
      field('pneu.first_date','초진일자','date','초진·정밀',{sourceHeader:'초진일자'}),
      field('pneu.precision_schedule','정밀일정','date','초진·정밀',{sourceHeader:'정밀일정'}),
      field('pneu.precision_result','정밀결과','long_text','초진·정밀',{sourceHeader:'정밀결과'}),
      field('pneu.precision_hospital','정밀병원','short_text','초진·정밀',{sourceHeader:'정밀병원'}),
      field('pneu.grade','급수','code','판정·위로금',{sourceHeader:'급수'}),
      field('pneu.supplement','위로금 여부','boolean','판정·위로금',{sourceHeader:'위로금 여부'}),
      field('pneu.former_worker_first','이직자 1차','date','재검',{sourceHeader:'이직자 1차'}),
      field('pneu.precision_second_start','진폐정밀 2차 시작일','date','재검',{sourceHeader:'진폐정밀2차 일정(시작일)'}),
      field('pneu.precision_second_end','진폐정밀 2차 종료일','date','재검',{sourceHeader:'진폐정밀2차 일정(종료일)'}),
      field('pneu.retry_date','재진행 가능일자','date','재검',{sourceHeader:'재진행 가능일자',legalTags:[]})]
  },
  {
    schemaId:'case.copd',title:'COPD 사건 관리',diseaseId:'copd',sourceSheet:'COPD',fields:[...protectedIdentity,...common,...assessment,...archiveRecord,
      field('copd.first_hospital','초진병원','short_text','검사·특진',{sourceHeader:'초진병원'}),
      field('copd.first_date','초진일자','date','검사·특진',{sourceHeader:'초진일자'}),
      field('copd.special_hospital','특진병원','short_text','검사·특진',{sourceHeader:'특진병원'}),
      field('copd.special_1','1차 특진','date','검사·특진',{sourceHeader:'1차특진'}),
      field('copd.special_2','2차 특진','date','검사·특진',{sourceHeader:'2차특진'}),
      field('copd.first_ratio','1차 율','short_text','폐기능 수치',{sourceHeader:'1차 율'}),
      field('copd.first_volume','1차 량','short_text','폐기능 수치',{sourceHeader:'1차 량'}),
      field('copd.second_ratio','2차 율','short_text','폐기능 수치',{sourceHeader:'2차 율'}),
      field('copd.second_volume','2차 량','short_text','폐기능 수치',{sourceHeader:'2차 량'}),
      field('copd.grade','급수','code','판정',{sourceHeader:'급수'}),
      field('copd.research_request_date','직환연 의뢰일','date','판정',{sourceHeader:'직환연의뢰일'}),
      field('committee.hearing_date','질판위 심의일','date','판정',{sourceHeader:'질판위 심의일'}),
      field('decision.date','처분일','date','처분',{sourceHeader:'처분일',legalTags:[]}),
      field('copd.retry_date','재진행 가능일자','date','처분',{sourceHeader:'재진행 가능일자',legalTags:[]})]
  },
  {
    // 직업성 암은 노출 물질·노출 기간·잠복기 세 가지로 인정 여부가 갈린다(시행령 별표3 제6호).
    // 공통 블록(조사·질판위·처분·요양)은 근골격계와 같은 열 이름을 쓴다 —
    // 노무사님이 쓰던 열 이름 습관 그대로 직업성 암 시트를 만들어도 그대로 읽히게 한다.
    schemaId:'case.occupational_cancer',title:'직업성 암 사건 관리',diseaseId:'ca',sourceSheet:'직업성 암',fields:[...protectedIdentity,...common,...assessment,...archiveRecord,
      field('cancer.case_name','사건명','short_text','상병·노출',{sourceHeader:'사건명'}),
      field('cancer.diagnosis','상병명','short_text','상병·노출',{sourceHeader:'상병명'}),
      field('cancer.primary_site','원발 부위','short_text','상병·노출',{sourceHeader:'원발부위'}),
      field('cancer.histology','조직학적 진단','short_text','상병·노출',{sourceHeader:'조직학적 진단'}),
      field('cancer.diagnosed_date','최초진단일','date','상병·노출',{sourceHeader:'최초진단일'}),
      field('cancer.occupation','직종','short_text','상병·노출',{sourceHeader:'직종'}),
      field('cancer.last_workplace','최종사업장','short_text','상병·노출',{sourceHeader:'최종사업장'}),
      // 인정기준이 물질별로 갈리므로 물질을 고르게 두되, 목록에 없는 물질은 「기타」로 받고 노출 내용에 적는다.
      field('cancer.agent','노출 물질','code','노출 이력',{sourceHeader:'노출물질',analysisAllowed:true,
        options:['석면','벤젠','6가크롬','니켈','비소','카드뮴','결정형 유리규산','포름알데히드','벤지딘·방향족아민','콜타르피치·다환방향족탄화수소','목재분진','라돈','전리방사선','염화비닐','산화에틸렌','야간교대작업','기타']}),
      field('cancer.exposure_period','노출 기간','short_text','노출 이력',{sourceHeader:'노출기간'}),
      field('cancer.exposure_detail','노출 작업·강도','long_text','노출 이력',{sourceHeader:'노출작업',placeholder:'작업 내용, 보호구 착용, 농도·누적노출량 자료가 있으면 함께'}),
      // 물질마다 최소 잠복기 요건이 있어 이 값이 인정 여부를 직접 가른다.
      field('cancer.latency','잠복기','short_text','노출 이력',{sourceHeader:'잠복기',placeholder:'최초 노출부터 진단까지의 기간'}),
      field('cancer.non_work_factor','흡연·업무 외 요인','long_text','노출 이력',{sourceHeader:'업무외요인',analysisAllowed:false}),
      field('investigation.kind','전문조사·지사조사','short_text','조사',{sourceHeader:'전문조사/지사조사'}),
      field('investigation.request_date','조사·진찰요구서','date','조사',{sourceHeader:'전문조사 / 진찰요구서'}),
      field('investigation.schedule','조사 일정','date','조사',{sourceHeader:'전문조사 / 일정'}),
      // 직업성 암은 산업안전보건연구원 역학조사가 판단의 중심 자료가 된다.
      field('cancer.epidemiology_request','역학조사 의뢰일','date','조사',{sourceHeader:'역학조사 의뢰일'}),
      field('cancer.epidemiology_result','역학조사 결과','long_text','조사',{sourceHeader:'역학조사 결과'}),
      field('committee.required','질판위','boolean','질병판정위원회',{sourceHeader:'질판위'}),
      field('committee.filed_date','질판위 접수','date','질병판정위원회',{sourceHeader:'질판위 접수'}),
      field('committee.hearing_date','질판위 심의','date','질병판정위원회',{sourceHeader:'질판위 심의'}),
      field('decision.reason','접수지연·불승인사유','long_text','처분',{sourceHeader:'접수지연사유/불승인사유 (비고)',analysisAllowed:false}),
      field('decision.outcome','처분결과','code','처분',{sourceHeader:'처분결과'}),
      field('decision.date','요양 승인·불승인 일자','date','처분',{sourceHeader:'요양 승인/불승인 일자',legalTags:[]}),
      field('decision.disability_date','장해승인일자','date','처분',{sourceHeader:'장해승인일자',legalTags:[]}),
      field('care.provider','의료기관명','short_text','요양·급여',{sourceHeader:'의료기관명'}),
      field('care.branch','요양관할지사','short_text','요양·급여',{sourceHeader:'요양관할지사',legalTags:[]}),
      field('care.start_date','요양시작일','date','요양·급여',{sourceHeader:'요양시작일',legalTags:[]}),
      field('care.end_date','요양종결일','date','요양·급여',{sourceHeader:'요양종결일',legalTags:[]}),
      field('benefit.claim_cycle','청구주기','short_text','보험급여',{sourceHeader:'청구주기',legalTags:[]}),...claims]
  },
  {
    schemaId:'case.other',title:'기타 재해 사건 관리',diseaseId:'acc',sourceSheet:'기타',fields:[...protectedIdentity,...common,...assessment,...archiveRecord,
      field('other.case_kind','사건종류','code','사건 기본',{sourceHeader:'사건종류'}),
      field('protected.cms_enabled','CMS 여부','boolean','보호정보',{sourceHeader:'CMS여부',sensitivityTier:'B1',analysisAllowed:false,legalTags:['financial_data']}),
      field('protected.bank','은행','short_text','보호정보',{sourceHeader:'은행',sensitivityTier:'B1',analysisAllowed:false,legalTags:['financial_data']}),
      field('protected.account_number','계좌번호','short_text','보호정보',{sourceHeader:'계좌번호',sensitivityTier:'B1',analysisAllowed:false,legalTags:['financial_data']}),
      field('other.body_part','부위','short_text','상병·직력',{sourceHeader:'부위'}),
      field('other.diagnosis','상병명','short_text','상병·직력',{sourceHeader:'상병명'}),
      field('other.occupation','직종','short_text','상병·직력',{sourceHeader:'직종'}),
      field('other.tenure','직력','short_text','상병·직력',{sourceHeader:'직력'}),
      field('investigation.kind','전문조사·지사조사','short_text','조사',{sourceHeader:'전문조사/지사조사'}),
      field('investigation.request_date','조사·진찰요구서','date','조사',{sourceHeader:'전문조사 / 진찰요구서'}),
      field('investigation.schedule','조사 일정','date','조사',{sourceHeader:'전문조사 / 일정'}),
      field('committee.required','질판위','boolean','질병판정위원회',{sourceHeader:'질판위'}),
      field('committee.filed_date','질판위 접수','date','질병판정위원회',{sourceHeader:'질판위 접수'}),
      field('committee.hearing_date','질판위 심의','date','질병판정위원회',{sourceHeader:'질판위 심의'}),
      field('decision.reason','접수지연·불승인사유','long_text','처분',{sourceHeader:'접수지연사유/불승인사유 (비고)',analysisAllowed:false}),
      field('decision.outcome','처분결과','code','처분',{sourceHeader:'처분결과'}),
      field('decision.date','요양 승인·불승인 일자','date','처분',{sourceHeader:'요양 승인/불승인 일자',legalTags:[]}),
      field('decision.disability_date','장해승인일자','date','처분',{sourceHeader:'장해승인일자',legalTags:[]}),
      field('care.provider','의료기관명','short_text','요양·급여',{sourceHeader:'의료기관명'}),
      field('care.branch','요양관할지사','short_text','요양·급여',{sourceHeader:'요양관할지사',legalTags:[]}),
      field('care.start_date','요양시작일','date','요양·급여',{sourceHeader:'요양시작일',legalTags:[]}),
      field('care.end_date','요양종결일','date','요양·급여',{sourceHeader:'요양종결일',legalTags:[]}),
      field('benefit.claim_cycle','청구주기','short_text','보험급여',{sourceHeader:'청구주기',legalTags:[]}),...claims]
  }
];

function buildDefaultForms() {
  return forms.map((form)=>({...form,version:3,status:'published',templateKind:'disease_case'}));
}

module.exports = { buildDefaultForms };
