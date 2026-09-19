import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import readline from 'node:readline';
import {lawOpenDataJsonToArchiveHtml,parseArchiveDecisionHtml} from '../packages/domain/src/archiveKnowledge.ts';

type Candidate={source?:string;source_id?:string;title?:string;disease_name?:string|null;occupation?:string|null;tenure_text?:string|null;tenure_months?:number|null;decided_on?:string|null;source_excerpt?:string};
type Selected={candidate:Candidate;rank:string};
type SourceCounts={
  selected:number;reparsed:number;cacheUnavailable:number;parseFailed:number;withWorkSignal:number;workSignalWithTenure:number;withTenureSignal:number;withOccupationSignal:number;
  withOccupation:number;withTenure:number;unresolvedTenureSignal:number;unresolvedOccupationSignal:number;
};

function argValue(name:string){const exact=`--${name}`;const inline=process.argv.find(value=>value.startsWith(`${exact}=`));if(inline)return inline.slice(exact.length+1);const index=process.argv.indexOf(exact);return index>=0?process.argv[index+1]:undefined}
const productRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const workDir=resolve(productRoot,argValue('work-dir')||join('.runtime','archive-prestructure-full'));
const cacheDir=resolve(productRoot,argValue('cache-dir')||join(workDir,'cache'));
const inputRoot=resolve(productRoot,argValue('input-root')||join(productRoot,'..','운영','data','precedents'));
const maxRecords=Math.max(1,Number(argValue('max-records')||1000));
const perSource=Math.max(0,Number(argValue('per-source')||0));
const sourceFilter=String(argValue('source')||'').trim();
const exampleLimit=Math.max(1,Number(argValue('example-limit')||200));
const includeAll=process.argv.includes('--include-all');
const candidateFile=resolve(productRoot,argValue('candidate-file')||join(workDir,'owl_audit_candidates.jsonl'));
const outputFile=resolve(productRoot,argValue('output')||join(workDir,'parser-comparison-current.json'));
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const safeSource=(value:string)=>value.replace(/[^a-z0-9_-]/gi,'_').slice(0,80);
const sourceCounts:Record<string,SourceCounts>={};
const sourceCount=(source:string)=>sourceCounts[source]??={selected:0,reparsed:0,cacheUnavailable:0,parseFailed:0,withWorkSignal:0,workSignalWithTenure:0,withTenureSignal:0,withOccupationSignal:0,withOccupation:0,withTenure:0,unresolvedTenureSignal:0,unresolvedOccupationSignal:0};
const counts={scanned:0,candidates:0,reparsed:0,cacheUnavailable:0,parseFailed:0,occupationRecovered:0,tenureRecovered:0,occupationLost:0,tenureLost:0,occupationChanged:0,tenureChanged:0,stillMissingOccupation:0,stillMissingTenure:0,withWorkSignal:0,workSignalWithTenure:0,withTenureSignal:0,withOccupationSignal:0,unresolvedTenureSignal:0,unresolvedOccupationSignal:0};
const examples:Array<Record<string,unknown>>=[];
const occupationRecoveryExamples:Array<Record<string,unknown>>=[];
const tenureRecoveryExamples:Array<Record<string,unknown>>=[];
const occupationChangeExamples:Array<Record<string,unknown>>=[];
const tenureChangeExamples:Array<Record<string,unknown>>=[];
const regressionExamples:Array<Record<string,unknown>>=[];
const unresolvedSignalExamples:Array<Record<string,unknown>>=[];
const allComparisons:Array<Record<string,unknown>>=[];
const unresolvedExampleCounts={tenure:0,occupation:0};
const unresolvedPatternCounts:Record<string,number>={};

const duration='(?<!\\d)(?:약\\s*)?(?:\\d{1,2}\\s*년(?:\\s*\\d{1,2}\\s*(?:개월|월))?|\\d{1,3}\\s*개월)(?!\\d)(?!도)(?!\\s*(?:생|대|전|후|마다))';
const tenureSignals:Array<[string,RegExp]>=[
  ['labeled-tenure',new RegExp(`(?:근속기간|재직기간|근무기간|종사기간|노출기간|전체\\s*직력|총\\s*직력|관련\\s*직력|직업력|근무력)[^\\n]{0,100}?${duration}`,'i')],
  ['duration-before-work',new RegExp(`${duration}[^\\n]{0,100}?(?:근무|재직|종사|입사|업무|작업)(?:하|해|했|한|함|수행|담당)`,'i')],
  ['work-before-duration',new RegExp(`(?:근무|재직|종사|입사|업무|작업)(?:하|해|했|한|함|수행|담당)?[^\\n]{0,100}?${duration}`,'i')],
  ['employment-date-range',/(?:19|20)\d{2}\s*[.\-/년]\s*\d{1,2}(?:\s*[.\-/월]\s*\d{1,2})?[^\n]{0,30}?(?:~|∼|～|부터)[^\n]{0,180}?(?:근무|재직|종사|입사|퇴사|고용보험|사업장)/i]
];
const occupationSignals:Array<[string,RegExp]>=[
  ['labeled-occupation',/(?:직\s*종(?:\s*및\s*(?:업무|담당업무))?|직\s*책|담당\s*업무|주된\s*업무|종사\s*업무)\s*[:：][^\n]{2,120}/i],
  ['narrative-occupation',/(?:원고|신청인|청구인|재해자|피재자|망인|고인)(?:은|는|이|가)?[^\n]{0,220}?[가-힣A-Za-z· ]{2,45}?(?:기사|기능공|작업자|종사자|책임자|관리자|감리원|감시원|운전원|조립원|정비원|수거원|판매원|경비원|요양보호사|사회복지사|보육교사|간호사|치료사|관리사|반장|용접공|도장공|목공|목수|석공|미장공|철근공|철골공)\s*(?:으?로서|으?로)\s*(?:근무|재직|종사|일하|업무)/i]
];
const workSignal=/(?:입사|퇴사|근로관계|근무력|근무기간|직업력|직력|담당업무|직종|종사기간|노출기간|재직기간|근속기간)/i;

function around(value:string,pattern:RegExp){const flags=pattern.flags.replaceAll('g','');const match=new RegExp(pattern.source,flags).exec(value);if(!match)return null;const index=match.index;return value.slice(Math.max(0,index-220),Math.min(value.length,index+match[0].length+500)).replace(/\s+/g,' ').trim()}
function signalText(value:string,pattern:RegExp){const flags=pattern.flags.replaceAll('g','');return new RegExp(pattern.source,flags).exec(value)?.[0]?.replace(/\s+/g,' ').trim()??null}
function exactSignalPattern(value:string){return new RegExp(value.trim().split(/\s+/).map(part=>part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s*'),'i')}
function firstSignal(value:string,patterns:Array<[string,RegExp]>,reject?:(value:string,index:number,match:string)=>boolean):[string,RegExp]|null{
  for(const [name,pattern] of patterns){const flags=[...new Set(`${pattern.flags.replaceAll('y','')}g`)].join('');for(const match of value.matchAll(new RegExp(pattern.source,flags))){if(!reject?.(value,match.index??0,match[0]))return[name,exactSignalPattern(match[0])]}}
  return null;
}
function falseTenureSignal(value:string,index:number,match:string){
  const before=value.slice(Math.max(0,index-180),index);const after=value.slice(index+match.length,index+match.length+320);const context=`${before}${match}${after}`;const extendedContext=`${value.slice(Math.max(0,index-240),index)}${match}${value.slice(index+match.length,index+match.length+1800)}`;
  if(/사업(?:을|를)?\s*(?:개시|변경|전환|영위|운영)/.test(context))return true;
  if(/소외\s*\d+(?:는|은|이|가)[^\n]{0,220}?(?:부터|~|∼|～)[^\n]{0,180}?근무한\s*사람/.test(context)&&/(?:피재자|재해자|원고|신청인|청구인)/.test(context))return true;
  if(/(?:사망|발병|재해|사고|상병)(?:하기)?\s*전[^\n]{0,140}?(?:근무\s*기록|근무\s*내역|업무\s*(?:시간|내역)|작업환경)[^\n]{0,100}?(?:확인되지|자료가\s*없)/.test(context)||/(?:사망|발병|재해|사고|상병)(?:하기)?\s*전[^\n]{0,100}?(?:작업환경의\s*변화)[^\n]{0,100}?(?:근무\s*기록|근무\s*내역)/.test(context))return true;
  if(/(?:오랜\s*기간\s*)?근무한\s*경력\s*\([^)]*\)[^\n]{0,180}?(?:주장|요구)/.test(extendedContext)&&/(?:경력연수|근무경력)[^\n]{0,300}?(?:객관적으로\s*확인(?:이)?\s*불가|확인할\s*수\s*없)/.test(extendedContext))return true;
  if(/근무기간을\s*\d{1,3}\s*개월\s*이내로\s*추정[^\n]{0,240}?(?:주장|부당)[^\n]{0,500}?(?:입사한\s*사실이\s*없|근무이력을\s*인정하지\s*않)/.test(extendedContext))return true;
  if(/(?:근로소득\s*원천징수영수증|급여\s*,?\s*상여\s*대장)[^\n]{0,260}?(?:19|20)\d{2}[^\n]{0,80}?(?:~|∼|～)[^\n]{0,160}?급여총액[^\n]{0,220}?(?:연장근무수당|자가차량보조금)/.test(extendedContext))return true;
  if(/(?:19|20)\d{2}[^\n]{0,50}?부터[^\n]{0,140}?현재까지[^\n]{0,100}?(?:연금|보험급여|일시금)[^\n]{0,80}?수령/.test(context))return true;
  return /(?:19|20)\d{2}[.\-/년]\d{1,2}[.\-/월]\d{1,2}[^\n]{0,20}?\d{1,2}:\d{2}\s*(?:~|∼|～)\s*\d{1,2}:\d{2}|(?:\d{1,2}월에\s*\d{1,2}회[^\n]{0,100}){2,}(?:당직|휴일근무)|(?:발병|재해|사고|상병|질병)[^\n]{0,55}(?:전후|전|이전|직전)[^\n]{0,100}?(?:업무|근무|근로|작업)(?:\s*(?:시간|일수|내역|량|부담))|(?:업무|근무|근로)\s*(?:시간|일수|내역|현황|량)|주당\s*평균|(?:단기간|만성적인)\s*과중한\s*부담|업무상\s*부담\s*여부|업무상\s*질병으로\s*인정|판정기준|시행령\s*별표|잠재기|고인을\s*제외한\s*직원|근무이력\s*없|업무종료시간|작업장\s*온도|휴가|휴무|병가|연차|결근|입원|퇴원|치료|요양|진료|회복|형의\s*집행|집행유예|징역|교대\s*(?:주기|근무)|근무형태|출퇴근\s*시간|(?:노출|업무|작업|근무|재직|종사|퇴사|퇴직)\s*(?:중단|종료)?\s*(?:이후|후)[^\n]{0,40}?(?:지나|경과)|작업장을\s*떠난\s*후\s*\d{1,2}\s*년|출장|야근|사업\s*(?:개시|변경|전환|영위|운영)|보험관계\s*(?:성립|신고)|실태조사[^\n]{0,100}?사업장|사업장[^\n]{0,100}?실태조사|정상적으로\s*근무하였다면|근무한\s*이력이\s*확인되지\s*않[^\n]{0,160}?(?:소멸시효|경과)|업무상\s*재해의\s*발생일부터\s*1년|(?:지방|중앙)노동위원회[^\n]{0,180}?기각결정|용역[^\n]{0,100}?계약기간|계약의\s*유효기간|공사기간[^\n]{0,160}?총공사금액[^\n]{0,100}?(?:고용보험|산업재해보상보험)|사망\s*전\s*3개월[^\n]{0,120}?평균임금|(?:상여금[^\n]{0,180}?평균임금|평균임금[^\n]{0,180}?상여금)|\d{1,2}:\d{2}\s*경부터\s*다른\s*사업장|법률\s*제?\d+호로\s*개정[^\n]{0,100}?부터\s*시행/.test(context);
}
function falseOccupationSignal(value:string,index:number,match:string){
  const payload=match.replace(/^[^:：]+[:：]\s*/,'').replace(/\s+/g,' ').trim();
  const context=value.slice(Math.max(0,index-180),Math.min(value.length,index+match.length+320));
  return /^(?:일용직|상용직|정규직|비정규직|계약직|기간제|무기계약직)(?:\s*\([^)]*\))?$/.test(payload)
    || /^\d{1,2}\s*급(?:\s*\([^)]*\))?(?:\s*\((?:상용|정규직|비정규직|계약직|기간제)[^)]*\))?$/.test(payload)
    || /^(?:\(\s*현\s*\)\s*)?[○●□◇☆♡♧♤△\s]+$/.test(payload)
    || /^\(\s*(?:사업명|업체명|공사명)\s*생략\s*\)$/.test(payload)
    || /^\(\s*(?:사업명|업체명|공사명)\s*생략\s*\)\s*(?:및|와|과)\s+/.test(payload)
    || /소외\s*2[^\n]{0,180}?소외\s*1[^\n]{0,120}?운전기사/.test(context)
    || /근로관계가\s*성립하였다고\s*하더라도[^\n]{0,260}?소외\s*1[^\n]{0,100}?운전기사/.test(context);
}
function literalAround(value:string,literal:string|null){if(!literal)return null;const pattern=literal.trim().split(/\s+/).map(part=>part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s*');return pattern?around(value,new RegExp(pattern,'i')):null}
function keepBest(bucket:Selected[],selected:Selected,limit:number){
  if(bucket.length<limit){bucket.push(selected);return}
  let worst=0;for(let index=1;index<bucket.length;index+=1)if(bucket[index]!.rank>bucket[worst]!.rank)worst=index;
  if(selected.rank<bucket[worst]!.rank)bucket[worst]=selected;
}

const selected:Candidate[]=[];
const selectedBySource=new Map<string,Selected[]>();
const input=readline.createInterface({input:createReadStream(candidateFile,{encoding:'utf8'}),crlfDelay:Infinity});
for await(const line of input){
  if(!line.trim())continue;counts.scanned+=1;let candidate:Candidate;try{candidate=JSON.parse(line)}catch{counts.parseFailed+=1;continue}
  const source=String(candidate.source??'unknown');
  if(sourceFilter&&source!==sourceFilter)continue;
  if(perSource>0){const bucket=selectedBySource.get(source)??[];keepBest(bucket,{candidate,rank:sha(`archive-parser-audit:${source}:${String(candidate.source_id??'')}`)},perSource);selectedBySource.set(source,bucket);continue}
  selected.push(candidate);if(selected.length>=maxRecords)break;
}
if(perSource>0)for(const bucket of selectedBySource.values())selected.push(...bucket.sort((a,b)=>a.rank.localeCompare(b.rank)).map(item=>item.candidate));
counts.candidates=selected.length;
const selectedKeys=new Set(selected.map(candidate=>`${String(candidate.source??'')}:${String(candidate.source_id??'')}`));
const metadataDates=new Map<string,string>();
for(const name of ['court_scourt.jsonl','court_web.jsonl','court.jsonl','jaesim.jsonl','jilbyung.jsonl','simsa.jsonl']){
  try{const metadata=readline.createInterface({input:createReadStream(join(inputRoot,name),{encoding:'utf8'}),crlfDelay:Infinity});for await(const line of metadata){if(!line.trim())continue;try{const row=JSON.parse(line) as Candidate;const key=`${String(row.source??'')}:${String(row.source_id??'')}`;const decidedOn=String(row.decided_on??'').trim();if(selectedKeys.has(key)&&decidedOn)metadataDates.set(key,decidedOn)}catch{/* 다른 원본 줄은 비교 대상이 아닙니다. */}}}catch{/* 설치본에 원장이 없으면 후보 자체 메타데이터만 사용합니다. */}
}

for(const candidate of selected){
  const source=String(candidate.source??'');const sourceId=String(candidate.source_id??'');const sourceSummary=sourceCount(source);sourceSummary.selected+=1;
  const cacheFile=join(cacheDir,safeSource(source),`${sha(`${source}:${sourceId}`)}.source`);let raw='';
  try{raw=await readFile(cacheFile,'utf8')}catch{counts.cacheUnavailable+=1;sourceSummary.cacheUnavailable+=1;continue}
  try{
    const html=source==='law_prec'||source==='law_prec_comwel'?lawOpenDataJsonToArchiveHtml(raw,'prec'):source==='law_iaciac'?lawOpenDataJsonToArchiveHtml(raw,'iaciac'):raw;
    const parsed=parseArchiveDecisionHtml(html,null,{decidedOn:metadataDates.get(`${source}:${sourceId}`)??candidate.decided_on??null});counts.reparsed+=1;sourceSummary.reparsed+=1;
    const oldOccupation=String(candidate.occupation??'').trim()||null;const oldTenure=String(candidate.tenure_text??'').trim()||null;const newOccupation=parsed.occupation;const newTenure=parsed.tenureText;
    const searchableTenureCandidates=parsed.workProfile.tenureCandidates.filter(item=>item.searchEligible);const hasSearchableTenure=Boolean(newTenure||searchableTenureCandidates.length);
    const sourceText=parsed.sections.filter(section=>!['law','references'].includes(section.key)).map(section=>section.text).join('\n');const tenureSignal=firstSignal(sourceText,tenureSignals,falseTenureSignal);const occupationSignal=firstSignal(sourceText,occupationSignals,falseOccupationSignal);
    const comparison={source,source_id:sourceId,title:candidate.title??'',old:{disease:candidate.disease_name??null,occupation:oldOccupation,tenure:oldTenure,months:candidate.tenure_months??null},next:{disease:parsed.diseaseProfile.diseaseName,occupation:newOccupation,tenure:newTenure,months:parsed.workProfile.tenureMonths,tenureCandidates:parsed.workProfile.tenureCandidates.slice(0,8),searchableTenureCandidates:searchableTenureCandidates.slice(0,8),warnings:parsed.extractionWarnings},evidence:{disease:parsed.diseaseProfile.evidence[0]?.quote??null,occupation:parsed.workProfile.occupationEvidence[0]?.quote??null,tenure:parsed.workProfile.tenureEvidence[0]?.quote??null},oldEvidence:{disease:literalAround(sourceText,candidate.disease_name??null),occupation:literalAround(sourceText,oldOccupation),tenure:literalAround(sourceText,oldTenure),tenureSignal:tenureSignal?around(sourceText,tenureSignal[1]):null,occupationSignal:occupationSignal?around(sourceText,occupationSignal[1]):null}};
    if(includeAll)allComparisons.push(comparison);
    if(!oldOccupation&&newOccupation){counts.occupationRecovered+=1;if(occupationRecoveryExamples.length<exampleLimit)occupationRecoveryExamples.push(comparison)}
    if(!oldTenure&&newTenure){counts.tenureRecovered+=1;if(tenureRecoveryExamples.length<exampleLimit)tenureRecoveryExamples.push(comparison)}
    if(oldOccupation&&!newOccupation){counts.occupationLost+=1;if(regressionExamples.length<exampleLimit)regressionExamples.push(comparison)}
    if(oldTenure&&!newTenure){counts.tenureLost+=1;if(regressionExamples.length<exampleLimit)regressionExamples.push(comparison)}
    if(oldOccupation&&newOccupation&&oldOccupation!==newOccupation){counts.occupationChanged+=1;if(occupationChangeExamples.length<exampleLimit)occupationChangeExamples.push(comparison)}
    if(oldTenure&&newTenure&&oldTenure!==newTenure){counts.tenureChanged+=1;if(tenureChangeExamples.length<exampleLimit)tenureChangeExamples.push(comparison)}
    if(!newOccupation)counts.stillMissingOccupation+=1;else sourceSummary.withOccupation+=1;
    if(!newTenure)counts.stillMissingTenure+=1;else sourceSummary.withTenure+=1;
    const hasWork=workSignal.test(sourceText);
    if(hasWork){counts.withWorkSignal+=1;sourceSummary.withWorkSignal+=1;if(hasSearchableTenure){counts.workSignalWithTenure+=1;sourceSummary.workSignalWithTenure+=1}}
    if(tenureSignal){counts.withTenureSignal+=1;sourceSummary.withTenureSignal+=1}
    if(occupationSignal){counts.withOccupationSignal+=1;sourceSummary.withOccupationSignal+=1}
    if(tenureSignal&&!hasSearchableTenure){counts.unresolvedTenureSignal+=1;sourceSummary.unresolvedTenureSignal+=1;unresolvedPatternCounts[`tenure:${tenureSignal[0]}`]=(unresolvedPatternCounts[`tenure:${tenureSignal[0]}`]??0)+1;if(unresolvedExampleCounts.tenure<exampleLimit){unresolvedSignalExamples.push({source,source_id:sourceId,title:candidate.title??'',kind:'tenure',pattern:tenureSignal[0],signal:signalText(sourceText,tenureSignal[1]),snippet:around(sourceText,tenureSignal[1]),warnings:parsed.extractionWarnings});unresolvedExampleCounts.tenure+=1}}
    if(occupationSignal&&!newOccupation){counts.unresolvedOccupationSignal+=1;sourceSummary.unresolvedOccupationSignal+=1;unresolvedPatternCounts[`occupation:${occupationSignal[0]}`]=(unresolvedPatternCounts[`occupation:${occupationSignal[0]}`]??0)+1;if(unresolvedExampleCounts.occupation<exampleLimit){unresolvedSignalExamples.push({source,source_id:sourceId,title:candidate.title??'',kind:'occupation',pattern:occupationSignal[0],signal:signalText(sourceText,occupationSignal[1]),snippet:around(sourceText,occupationSignal[1]),warnings:parsed.extractionWarnings});unresolvedExampleCounts.occupation+=1}}
    if(examples.length<30&&(oldOccupation!==newOccupation||oldTenure!==newTenure))examples.push(comparison);
  }catch{counts.parseFailed+=1;sourceSummary.parseFailed+=1}
}

const rates=Object.fromEntries(Object.entries(sourceCounts).map(([source,value])=>[source,{
  ...value,
  workSignalTenureCoverage:value.withWorkSignal?Number((value.workSignalWithTenure/value.withWorkSignal).toFixed(4)):null,
  tenureSignalExtractionCoverage:value.withTenureSignal?Number(((value.withTenureSignal-value.unresolvedTenureSignal)/value.withTenureSignal).toFixed(4)):null,
  occupationSignalExtractionCoverage:value.withOccupationSignal?Number(((value.withOccupationSignal-value.unresolvedOccupationSignal)/value.withOccupationSignal).toFixed(4)):null
}]));
const report={generated_at:new Date().toISOString(),work_dir:workDir,cache_dir:cacheDir,input_root:inputRoot,candidate_file:candidateFile,source_filter:sourceFilter||null,sample_mode:perSource>0?'deterministic-stratified-by-source':'head',max_records:maxRecords,per_source:perSource,example_limit:exampleLimit,counts,bySource:rates,unresolvedPatternCounts,occupationRecoveryExamples,tenureRecoveryExamples,occupationChangeExamples,tenureChangeExamples,regressionExamples,unresolvedSignalExamples,examples,...(includeAll?{allComparisons}:{})};
await writeFile(outputFile,`${JSON.stringify(report,null,2)}\n`,'utf8');process.stdout.write(`${JSON.stringify({output_file:outputFile,generated_at:report.generated_at,sample_mode:report.sample_mode,counts,bySource:rates,unresolvedPatternCounts},null,2)}\n`);
