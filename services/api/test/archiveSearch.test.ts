import { describe,expect,it } from 'vitest';
import { archiveDiseaseLabel,archiveSourceSiteInfo,archiveSourceSiteSql,findArchiveSearchEvidence,formatArchiveEvidenceForExport,formatArchiveTenureEvidenceForExport,parseArchiveMultiValue,parseArchiveTenureQuery } from '../src/archiveSearch.js';

describe('archive search helpers',()=>{
  it('parses comma-separated filters without blanks or duplicates',()=>{
    expect(parseArchiveMultiValue(' 어깨, 허리,어깨,, ')).toEqual(['어깨','허리']);
    expect(parseArchiveMultiValue(undefined)).toEqual([]);
  });

  it('limits the number of accepted filter values',()=>{
    expect(parseArchiveMultiValue('a,b,c',2)).toEqual(['a','b']);
  });

  it('exposes the five official source-site groups and office archive',()=>{
    expect(archiveSourceSiteInfo('comwel_disease')).toMatchObject({label:'근로복지공단 질병판정서',host:'jilbyungcase.comwel.or.kr'});
    expect(archiveSourceSiteInfo('comwel_review').host).toBe('simsacase.comwel.or.kr');
    expect(archiveSourceSiteInfo('iaciac').host).toBe('law.go.kr');
    expect(archiveSourceSiteInfo('comwel_court').host).toBe('sanjaecase.comwel.or.kr');
    expect(archiveSourceSiteSql).toContain("source_type='comwel_court_web'");
  });
});

describe('archive tenure query',()=>{
  it('turns a bare year into the matching completed-year range',()=>{
    expect(parseArchiveTenureQuery('근속 10년')).toEqual({minMonths:120,maxMonths:131,label:'10년대',residualQuery:''});
  });

  it('keeps the non-tenure words for full-text search',()=>{
    expect(parseArchiveTenureQuery('어깨 12년 용접공')).toEqual({minMonths:144,maxMonths:155,label:'12년대',residualQuery:'어깨 용접공'});
  });

  it('understands exact months, inequalities, ranges and tenure synonyms',()=>{
    expect(parseArchiveTenureQuery('근무기간 10년 11개월')).toMatchObject({minMonths:131,maxMonths:131,label:'10년 11개월'});
    expect(parseArchiveTenureQuery('재직 10년 이상')).toMatchObject({minMonths:120,maxMonths:960});
    expect(parseArchiveTenureQuery('직력 10년 미만')).toMatchObject({minMonths:1,maxMonths:119});
    expect(parseArchiveTenureQuery('노출기간 10~15년')).toMatchObject({minMonths:120,maxMonths:180});
  });

  it('does not mistake a calendar year for tenure',()=>{
    expect(parseArchiveTenureQuery('2021년 질병판정')).toBeNull();
  });
});

describe('archive source evidence matching',()=>{
  const row={
    decision_reason:'원고는 자동차 부품 조립 업무가 어깨에 부담을 주었다고 주장하였다.',
    document_sections:[{heading:'인정 사실',text:'원고는 자동차 부품 조립원으로 여러 사업장에서 근무하였다.'}],
    work_profile:{
      occupationEvidence:[{heading:'인정 사실',quote:'원고는 자동차 부품 조립원으로 근무하였다.'}],
      tenureEvidence:[{heading:'인정 사실',quote:'현 사업장에서 10년 11개월 근무하였다.'}],
      tenureCandidates:[
        {months:24,searchEligible:true,evidence:[{heading:'직업력',quote:'과거 도장공으로 2년간 근무하였다.'}]},
        {months:131,searchEligible:true,evidence:[{heading:'인정 사실',quote:'현 사업장에서 10년 11개월 근무하였다.'}]},
        {months:360,searchMonths:Array.from({length:132},(_,index)=>360+index),searchEligible:true,evidence:[{heading:'근무경력',quote:'총 미장경력이 30~40년이다.'}]},
        {months:60,searchEligible:false,evidence:[{heading:'치료 경과',quote:'치료기간은 5년이다.'}]}
      ]
    }
  };

  it('returns the evidence for the matching alternative tenure candidate',()=>{
    const tenure=parseArchiveTenureQuery('근속 2년');expect(tenure).not.toBeNull();
    expect(findArchiveSearchEvidence(row,'',tenure)).toEqual([{kind:'tenure',heading:'직업력',quote:'과거 도장공으로 2년간 근무하였다.',matchedMonths:24}]);
  });

  it('returns range evidence when the requested year falls inside a stated career interval',()=>{
    const tenure=parseArchiveTenureQuery('근속 35년');expect(tenure).not.toBeNull();
    expect(findArchiveSearchEvidence(row,'',tenure)).toEqual([{kind:'tenure',heading:'근무경력',quote:'총 미장경력이 30~40년이다.',matchedMonths:360}]);
  });

  it('returns occupation and source-section evidence for text search',()=>{
    const evidence=findArchiveSearchEvidence(row,'자동차 부품 조립원',null);
    expect(evidence[0]).toEqual({kind:'occupation',heading:'인정 사실',quote:'원고는 자동차 부품 조립원으로 근무하였다.'});
    expect(evidence.some(item=>item.kind==='text'&&item.quote.includes('자동차 부품 조립원'))).toBe(true);
  });

  it('never presents a non-searchable duration as search evidence',()=>{
    const tenure=parseArchiveTenureQuery('근속 5년');expect(tenure).not.toBeNull();
    expect(findArchiveSearchEvidence(row,'',tenure)).toEqual([]);
  });

  it('exports Korean disease labels and every searchable source quote',()=>{
    expect(archiveDiseaseLabel('msk')).toBe('근골격계');expect(archiveDiseaseLabel('custom')).toBe('custom');
    expect(formatArchiveEvidenceForExport([{heading:'인정 사실',quote:'  자동차   부품 조립원  '}])).toBe('[인정 사실] 자동차 부품 조립원');
    expect(formatArchiveTenureEvidenceForExport((row.work_profile as {tenureCandidates:unknown[]}).tenureCandidates)).toBe('24개월: [직업력] 과거 도장공으로 2년간 근무하였다.\n131개월: [인정 사실] 현 사업장에서 10년 11개월 근무하였다.\n360개월: [근무경력] 총 미장경력이 30~40년이다.');
  });
});
