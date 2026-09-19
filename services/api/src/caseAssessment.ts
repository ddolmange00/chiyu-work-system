export type FactorDirection='favorable'|'neutral'|'unfavorable'|'unknown';
export type FactorSource='human'|'ai'|'missing';
export type CaseCriterion={
  criterionId:string;label:string;question:string;weight:number;directionKey:string;evidenceKeys:readonly string[];
  documented:boolean;evidence:string[];humanDirection:FactorDirection;
};
export type AiFactor={criterionId:string;direction:FactorDirection;finding:string;sourceKeys:string[];archiveIds:string[]};
export const CASE_ASSESSMENT_MODEL_VERSION='provisional-outcome-v2-stage-aware';

export function archiveSourceTypesForStage(stage:string):readonly string[]{
  if(stage==='심사·재심사')return['jaesim'];
  if(stage==='행정소송')return['판례'];
  return['jilbyung','판정례'];
}

const directionMap:Record<string,FactorDirection>={'유리':'favorable','중립':'neutral','불리':'unfavorable','미확인':'unknown',favorable:'favorable',neutral:'neutral',unfavorable:'unfavorable',unknown:'unknown'};
const valuePresent=(value:unknown)=>value!==null&&value!==undefined&&value!==''&&(!Array.isArray(value)||value.length>0);
const preview=(value:unknown)=>String(value).replace(/\s+/g,' ').trim().slice(0,240);

const shared=[
  {criterionId:'diagnosis',label:'상병 진단의 명확성',question:'상병명과 진단 근거가 객관자료로 확정됐는가?',weight:1.4,directionKey:'assessment.diagnosis_direction',evidenceKeys:['assessment.diagnosis_evidence','msk.diagnosis','other.diagnosis','cancer.case_name','pneu.precision_result','hearing.air_conduction','copd.first_ratio']},
  {criterionId:'work_exposure',label:'업무·노출의 강도와 기간',question:'직력, 반복·중량·자세, 분진·소음·유해인자 노출을 입증할 수 있는가?',weight:1.6,directionKey:'assessment.work_exposure_direction',evidenceKeys:['assessment.work_exposure_evidence','work_period','load_type','incident_outline','msk.occupation','msk.tenure','other.occupation','other.tenure']},
  {criterionId:'timeline',label:'발병·악화의 시간적 연결',question:'업무·노출과 증상 발생 또는 악화의 시간 순서가 일관되는가?',weight:1.2,directionKey:'assessment.timeline_direction',evidenceKeys:['assessment.timeline_evidence','cancer.diagnosed_date','hearing.first_exam_date','pneu.first_date','copd.first_date']},
  {criterionId:'medical',label:'객관적 의학·검사자료',question:'검사 수치, 영상, 의무기록 또는 전문의 소견이 주장을 뒷받침하는가?',weight:1.5,directionKey:'assessment.medical_direction',evidenceKeys:['assessment.medical_evidence','hearing.air_conduction','hearing.bone_conduction','hearing.speech','hearing.abr','pneu.precision_result','copd.first_ratio','copd.first_volume','copd.second_ratio','copd.second_volume']},
  {criterionId:'corroboration',label:'현장·동료·문서의 보강',question:'작업환경, 근무표, 동료 진술, CCTV 등 독립 자료가 있는가?',weight:1.2,directionKey:'assessment.corroboration_direction',evidenceKeys:['assessment.corroboration_evidence','investigation.kind','investigation.schedule']},
  {criterionId:'alternative_causes',label:'업무 외 원인과 반대사실',question:'기왕증·연령·생활요인 등 반대 원인을 검토하고 반박할 자료가 있는가?',weight:1.4,directionKey:'assessment.alternative_direction',evidenceKeys:['assessment.alternative_evidence','assessment.adverse_evidence','decision.reason']},
  {criterionId:'legal_fit',label:'질병별 인정기준 부합',question:'시행령·고시·판례가 요구하는 질병별 핵심 요건에 맞는가?',weight:1.5,directionKey:'assessment.legal_fit_direction',evidenceKeys:['assessment.legal_fit_evidence','body_part','msk.body_part','other.body_part','committee.required']}
] as const;

export function buildCaseCriteria(facts:Record<string,unknown>,formValues:Record<string,unknown>):CaseCriterion[]{
  const values={...facts,...formValues};
  return shared.map((definition)=>{
    const evidence=definition.evidenceKeys.filter((key)=>valuePresent(values[key])).map((key)=>`${key}: ${preview(values[key])}`);
    return{...definition,evidence,documented:evidence.length>0,humanDirection:directionMap[String(values[definition.directionKey]??'미확인')]??'unknown'};
  });
}

function wilson(successes:number,total:number,z=1.645):[number,number]{
  if(total<=0)return[0,1];const p=successes/total;const z2=z*z;const denominator=1+z2/total;
  const center=(p+z2/(2*total))/denominator;const margin=z*Math.sqrt((p*(1-p)+z2/(4*total))/total)/denominator;
  return[Math.max(0,center-margin),Math.min(1,center+margin)];
}

export function calculateOutcomeAssessment(input:{positive:number;total:number;scope:string;criteria:CaseCriterion[];aiFactors?:AiFactor[];scopePenalty?:number}){
  const allowed=new Map(input.criteria.map((criterion)=>[criterion.criterionId,criterion]));
  const aiById=new Map((input.aiFactors??[]).filter((factor)=>allowed.has(factor.criterionId)).map((factor)=>[factor.criterionId,factor]));
  const factors=input.criteria.map((criterion)=>{
    const ai=aiById.get(criterion.criterionId);const human=criterion.humanDirection!=='unknown';
    const direction=human?criterion.humanDirection:criterion.documented&&ai?ai.direction:'unknown';
    const source:FactorSource=human?'human':criterion.documented&&ai?'ai':'missing';
    return{criterionId:criterion.criterionId,label:criterion.label,question:criterion.question,weight:criterion.weight,direction,source,documented:criterion.documented,evidence:criterion.evidence,finding:ai?.finding??(criterion.documented?'관련 자료가 기록되어 있습니다.':'판단할 자료가 아직 없습니다.'),archiveIds:ai?.archiveIds??[]};
  });
  const smoothedRate=(input.positive+2)/(input.total+4);const totalWeight=factors.reduce((sum,factor)=>sum+factor.weight,0);
  const signed=factors.reduce((sum,factor)=>sum+(factor.direction==='favorable'?1:factor.direction==='unfavorable'?-1:0)*factor.weight*(factor.source==='ai'?0.6:1),0);
  const adjustment=Math.max(-0.18,Math.min(0.18,(signed/totalWeight)*0.18));const estimate=Math.max(0.03,Math.min(0.97,smoothedRate+adjustment));
  const documentedWeight=factors.filter((factor)=>factor.documented).reduce((sum,factor)=>sum+factor.weight,0);const coverage=documentedWeight/totalWeight;
  const [baseLow,baseHigh]=wilson(input.positive,input.total);const baseHalf=Math.max((baseHigh-baseLow)/2,0.12);const half=Math.min(0.42,baseHalf+(1-coverage)*0.12+(input.scopePenalty??0));
  const lower=Math.max(0.01,estimate-half);const upper=Math.min(0.99,estimate+half);
  return{
    estimate:Math.round(estimate*100),lower:Math.round(lower*100),upper:Math.round(upper*100),
    observedRate:Math.round((input.total?input.positive/input.total:0)*100),sampleSize:input.total,positiveCount:input.positive,scope:input.scope,
    evidenceCoverage:Math.round(coverage*100),factors,
    calibration:'uncalibrated' as const,modelVersion:CASE_ASSESSMENT_MODEL_VERSION,
    warning:'이 수치는 공개·자체 아카이브의 선택 편향이 있는 관측 결과율과 기록된 증거 방향을 결합한 검토용 추정입니다. 실제 승인·재심·소송 결과를 보장하지 않습니다.'
  };
}
