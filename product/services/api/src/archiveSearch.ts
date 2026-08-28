export type ArchiveSourceSiteId='comwel_disease'|'comwel_review'|'iaciac'|'law_prec'|'comwel_court'|'office';

export type ArchiveSourceSite={
  id:ArchiveSourceSiteId;
  label:string;
  host:string;
};

export const archiveSourceSites:readonly ArchiveSourceSite[]=[
  {id:'comwel_disease',label:'근로복지공단 질병판정서',host:'jilbyungcase.comwel.or.kr'},
  {id:'comwel_review',label:'근로복지공단 심사결정서',host:'simsacase.comwel.or.kr'},
  {id:'iaciac',label:'산재보험재심사위원회',host:'law.go.kr'},
  {id:'law_prec',label:'국가법령정보센터 판례',host:'law.go.kr'},
  {id:'comwel_court',label:'근로복지공단 산재판례',host:'sanjaecase.comwel.or.kr'},
  {id:'office',label:'자체 데이터 아카이브',host:'내부 자료'}
] as const;

const archiveSourceSiteMap=new Map<string,ArchiveSourceSite>(archiveSourceSites.map(site=>[site.id,site]));

export const archiveSourceSiteSql=`case
  when source_layer='office' then 'office'
  when source_type in ('jilbyung','comwel_jilbyung_web','판정례') then 'comwel_disease'
  when source_type in ('simsa','comwel_simsa_web') then 'comwel_review'
  when source_type in ('jaesim','law_iaciac') then 'iaciac'
  when source_type in ('law_prec','law_prec_comwel','판례') then 'law_prec'
  when source_type='comwel_court_web' then 'comwel_court'
  else 'law_prec'
end`;

export function archiveSourceSiteInfo(value:unknown):ArchiveSourceSite{
  const key=String(value??'');
  return archiveSourceSiteMap.get(key)??{id:key as ArchiveSourceSiteId,label:key||'기타 공공자료',host:'출처 미분류'};
}

export function parseArchiveMultiValue(value:unknown,maxItems=24):string[]{
  if(typeof value!=='string'||!value.trim())return[];
  return [...new Set(value.split(',').map(item=>item.trim()).filter(Boolean))].slice(0,maxItems);
}

export type ArchiveTenureQuery={minMonths:number;maxMonths:number;label:string;residualQuery:string};
export type ArchiveSearchEvidence={kind:'tenure'|'occupation'|'text';heading:string;quote:string;matchedValue?:string|undefined;matchedMonths?:number|undefined;matchedKind?:string|undefined};
const archiveDiseaseLabels:Record<string,string>={msk:'근골격계',hl:'소음성 난청',cva:'뇌심혈관',pneu:'진폐',copd:'COPD',ca:'직업성 암',acc:'업무상 사고·기타',mh:'정신질환'};
export const archiveDiseaseLabel=(value:unknown)=>archiveDiseaseLabels[String(value??'')]??String(value??'');
export const formatArchiveEvidenceForExport=(value:unknown)=>Array.isArray(value)?value.slice(0,24).map(item=>{if(!item||typeof item!=='object')return'';const evidence=item as Record<string,unknown>;const heading=String(evidence.heading??'원문').replace(/\s+/g,' ').trim();const quote=String(evidence.quote??'').replace(/\s+/g,' ').trim();return quote?`[${heading}] ${quote}`:''}).filter(Boolean).join('\n').slice(0,30_000):'';
export const formatArchiveTenureEvidenceForExport=(value:unknown)=>Array.isArray(value)?value.filter(item=>item&&typeof item==='object'&&(item as Record<string,unknown>).searchEligible!==false).slice(0,24).map(item=>{const candidate=item as Record<string,unknown>;const label=String(candidate.text??`${candidate.months??''}개월`).trim();const evidence=formatArchiveEvidenceForExport(candidate.evidence);return evidence?`${label}: ${evidence}`:''}).filter(Boolean).join('\n').slice(0,30_000):'';

const tenureCue=/(?:근속(?:기간)?|근무(?:기간)?|재직(?:기간)?|직력(?:기간)?|경력(?:기간)?|종사(?:기간)?|노출(?:기간)?)/g;
const durationMonths=(years:string|undefined,months:string|undefined)=>{
  const yearValue=Number(years??0);const monthValue=Number(months??0);
  if(!Number.isInteger(yearValue)||!Number.isInteger(monthValue)||yearValue<0||yearValue>80||monthValue<0||monthValue>11)return null;
  const total=yearValue*12+monthValue;return total>0&&total<=960?total:null;
};
const formatDuration=(months:number)=>{
  const years=Math.floor(months/12);const remainder=months%12;
  return `${years?`${years}년`:''}${years&&remainder?' ':''}${remainder?`${remainder}개월`:''}`;
};

export function parseArchiveTenureQuery(value:unknown):ArchiveTenureQuery|null{
  const query=String(value??'').replace(/\s+/g,' ').trim();if(!query)return null;
  const cue='(?:(?:근속(?:기간)?|근무(?:기간)?|재직(?:기간)?|직력(?:기간)?|경력(?:기간)?|종사(?:기간)?|노출(?:기간)?)\\s*)?';
  const range=new RegExp(`${cue}(?<!\\d)(\\d{1,2})\\s*년?(?:\\s*(\\d{1,2})\\s*개월)?\\s*(?:~|∼|～|\\-|부터)\\s*(\\d{1,2})\\s*년(?:\\s*(\\d{1,2})\\s*개월)?(?:\\s*까지)?(?!\\d)`,'i').exec(query);
  if(range){
    const first=durationMonths(range[1],range[2]);const second=durationMonths(range[3],range[4]);if(first===null||second===null)return null;
    const minMonths=Math.min(first,second);const maxMonths=Math.max(first,second);
    const residualQuery=query.replace(range[0],' ').replace(tenureCue,' ').replace(/\s+/g,' ').trim();
    return{minMonths,maxMonths,label:`${Math.floor(minMonths/12)}년${minMonths%12?` ${minMonths%12}개월`:''}–${Math.floor(maxMonths/12)}년${maxMonths%12?` ${maxMonths%12}개월`:''}`,residualQuery};
  }
  const single=new RegExp(`${cue}(약\\s*)?(?<!\\d)(?:(\\d{1,2})\\s*년(?:\\s*(\\d{1,2})\\s*개월)?|(\\d{1,3})\\s*개월)\\s*(이상|이하|미만|초과|정도|가량)?(?!\\d)`,'i').exec(query);
  if(!single)return null;
  const exact=single[4]?durationMonths(undefined,single[4]):durationMonths(single[2],single[3]);if(exact===null)return null;
  const qualifier=single[5]??(single[1]?'약':'');let minMonths=exact;let maxMonths=exact;
  if(qualifier==='이상'){maxMonths=960}
  else if(qualifier==='이하'){minMonths=1}
  else if(qualifier==='미만'){minMonths=1;maxMonths=Math.max(1,exact-1)}
  else if(qualifier==='초과'){minMonths=Math.min(960,exact+1);maxMonths=960}
  else if(qualifier==='정도'||qualifier==='가량'||qualifier==='약'){const margin=single[2]?12:2;minMonths=Math.max(1,exact-margin);maxMonths=Math.min(960,exact+margin)}
  else if(single[2]&&!single[3])maxMonths=Math.min(960,exact+11);
  const residualQuery=query.replace(single[0],' ').replace(tenureCue,' ').replace(/\s+/g,' ').trim();
  return{minMonths,maxMonths,label:qualifier?`${single[0].trim()}`:single[2]&&!single[3]?`${single[2]}년대`:formatDuration(exact),residualQuery};
}

const evidenceText=(value:unknown,max:number)=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,max):'';
const normalizedSearchTerms=(value:unknown)=>[...new Set(String(value??'').toLocaleLowerCase('ko-KR').split(/[^\p{L}\p{N}]+/u).map(term=>term.trim()).filter(term=>term.length>=2))];
const includesTerms=(value:string,terms:string[])=>{const normalized=value.toLocaleLowerCase('ko-KR');return terms.every(term=>normalized.includes(term))};
const evidenceArray=(value:unknown):Array<{heading?:unknown;quote?:unknown}>=>Array.isArray(value)?value.filter(item=>item&&typeof item==='object') as Array<{heading?:unknown;quote?:unknown}>:[];
const sectionArray=(value:unknown):Array<{heading?:unknown;text?:unknown}>=>Array.isArray(value)?value.filter(item=>item&&typeof item==='object') as Array<{heading?:unknown;text?:unknown}>:[];
const excerptAround=(value:string,terms:string[],radius=150)=>{const normalized=value.toLocaleLowerCase('ko-KR');const indexes=terms.map(term=>normalized.indexOf(term)).filter(index=>index>=0);const center=indexes.length?Math.min(...indexes):0;const start=Math.max(0,center-radius);const end=Math.min(value.length,center+radius*2);return`${start?'…':''}${value.slice(start,end).trim()}${end<value.length?'…':''}`};

export function findArchiveSearchEvidence(row:Record<string,unknown>,textQuery:string,tenureQuery:ArchiveTenureQuery|null,maxItems=3):ArchiveSearchEvidence[]{
  const profile=row.work_profile&&typeof row.work_profile==='object'&&!Array.isArray(row.work_profile)?row.work_profile as Record<string,unknown>:{};const found:ArchiveSearchEvidence[]=[];const seen=new Set<string>();
  const add=(kind:ArchiveSearchEvidence['kind'],value:{heading?:unknown;quote?:unknown},matched?:{value?:unknown;months?:unknown;kind?:unknown})=>{const quote=evidenceText(value.quote,1200);if(!quote||seen.has(quote)||found.length>=maxItems)return;seen.add(quote);found.push({kind,heading:evidenceText(value.heading,120)||'원문',quote,...(matched?Object.fromEntries(Object.entries({matchedValue:evidenceText(matched.value,60)||undefined,matchedMonths:Number.isInteger(Number(matched.months))?Number(matched.months):undefined,matchedKind:evidenceText(matched.kind,40)||undefined}).filter(([,item])=>item!==undefined)):{})})};
  if(tenureQuery&&Array.isArray(profile.tenureCandidates))for(const candidate of profile.tenureCandidates){if(!candidate||typeof candidate!=='object')continue;const value=candidate as Record<string,unknown>;const searchMonths=Array.isArray(value.searchMonths)?value.searchMonths.map(Number).filter(Number.isInteger):[Number(value.months)];if(!searchMonths.some(months=>months>=tenureQuery.minMonths&&months<=tenureQuery.maxMonths)||value.searchEligible===false)continue;for(const evidence of evidenceArray(value.evidence))add('tenure',evidence,{value:value.text,months:value.months,kind:value.kind})}
  const terms=normalizedSearchTerms(textQuery);if(terms.length){
    for(const evidence of evidenceArray(profile.occupationEvidence))if(includesTerms(`${evidenceText(evidence.heading,120)} ${evidenceText(evidence.quote,1200)}`,terms))add('occupation',evidence);
    for(const evidence of evidenceArray(profile.tenureEvidence))if(includesTerms(`${evidenceText(evidence.heading,120)} ${evidenceText(evidence.quote,1200)}`,terms))add('tenure',evidence);
    for(const section of sectionArray(row.document_sections)){const text=evidenceText(section.text,48_000);if(text&&includesTerms(text,terms))add('text',{heading:section.heading,quote:excerptAround(text,terms)})}
    for(const field of ['decision_reason','decision_order'] as const){const text=evidenceText(row[field],48_000);if(text&&includesTerms(text,terms))add('text',{heading:field==='decision_reason'?'판단 이유':'주문·결론',quote:excerptAround(text,terms)})}
  }
  return found;
}
