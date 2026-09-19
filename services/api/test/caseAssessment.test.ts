import {describe,expect,it} from 'vitest';
import {archiveSourceTypesForStage,buildCaseCriteria,calculateOutcomeAssessment,type AiFactor} from '../src/caseAssessment.js';

describe('case outcome assessment',()=>{
  it('does not mix first-instance, review, and litigation source populations',()=>{
    expect(archiveSourceTypesForStage('최초 신청')).toEqual(['jilbyung','판정례']);
    expect(archiveSourceTypesForStage('심사·재심사')).toEqual(['jaesim']);
    expect(archiveSourceTypesForStage('행정소송')).toEqual(['판례']);
  });
  it('starts from comparable observed outcomes and widens the range when evidence is missing',()=>{
    const criteria=buildCaseCriteria({},{});const result=calculateOutcomeAssessment({positive:40,total:100,scope:'근골격계 검수 사례',criteria});
    expect(result.observedRate).toBe(40);expect(result.evidenceCoverage).toBe(0);expect(result.lower).toBeLessThan(result.estimate);expect(result.upper).toBeGreaterThan(result.estimate);expect(result.calibration).toBe('uncalibrated');
  });
  it('uses human directions before AI and limits AI influence',()=>{
    const criteria=buildCaseCriteria({body_part:'어깨'},{'assessment.diagnosis_evidence':'MRI와 전문의 진단','assessment.diagnosis_direction':'유리','assessment.work_exposure_evidence':'10년 반복작업'});
    const ai:AiFactor[]=criteria.map((criterion)=>({criterionId:criterion.criterionId,direction:'unfavorable',finding:'검토',sourceKeys:[],archiveIds:[]}));
    const result=calculateOutcomeAssessment({positive:50,total:100,scope:'검수 사례',criteria,aiFactors:ai});
    expect(result.factors.find((factor)=>factor.criterionId==='diagnosis')?.direction).toBe('favorable');expect(result.factors.find((factor)=>factor.criterionId==='diagnosis')?.source).toBe('human');expect(result.estimate).toBeGreaterThanOrEqual(32);expect(result.estimate).toBeLessThanOrEqual(68);
  });
});
