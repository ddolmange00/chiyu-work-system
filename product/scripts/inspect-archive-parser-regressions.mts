import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import readline from 'node:readline';
import {lawOpenDataJsonToArchiveHtml,parseArchiveDecisionHtml} from '../packages/domain/src/archiveKnowledge.ts';

type Regression={source?:string;source_id?:string;title?:string;kind?:string;pattern?:string;signal?:string|null;snippet?:string|null;old?:{occupation?:string|null;tenure?:string|null}};
type Metadata={source?:string;source_id?:string;decided_on?:string|null};

function argValue(name:string){
  const exact=`--${name}`;
  const inline=process.argv.find(value=>value.startsWith(`${exact}=`));
  if(inline)return inline.slice(exact.length+1);
  const index=process.argv.indexOf(exact);
  return index>=0?process.argv[index+1]:undefined;
}

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const workDir=resolve(root,argValue('work-dir')||join('.runtime','archive-prestructure-full'));
const inputRoot=resolve(root,argValue('input-root')||join(root,'..','운영','data','precedents'));
const reportFile=resolve(root,argValue('report')||join(workDir,'parser-quality-all-current-after29.json'));
const collectionName=argValue('collection')||'regressionExamples';
const requestedKind=String(argValue('kind')||'').trim();
const requestedIndexes=new Set(String(argValue('indexes')||'').split(',').map(value=>value.trim()).filter(Boolean).map(Number).filter(Number.isInteger));
const requestedKeys=new Set(String(argValue('keys')||'').split(',').map(value=>value.trim()).filter(Boolean));
const compact=process.argv.includes('--compact');
const summary=process.argv.includes('--summary');
const onlyStillMissingTenure=process.argv.includes('--only-still-missing-tenure');
const report=JSON.parse(await readFile(reportFile,'utf8')) as Record<string,Regression[]|undefined>;
const regressions=report[collectionName]??[];
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const safeSource=(value:string)=>value.replace(/[^a-z0-9_-]/gi,'_').slice(0,80);
const duration=/(?<!\d)(?:약\s*)?(?:\d{1,2}\s*년(?:\s*\d{1,2}\s*(?:개월|월))?|\d{1,3}\s*개월)(?!\d)(?!도)(?!\s*(?:생|대|전|후|마다))/gi;
const dateRange=/(?:19|20)\d{2}\s*[.\-/년]\s*\d{1,2}(?:\s*[.\-/월]\s*\d{1,2})?[^\n]{0,35}?(?:~|∼|～|부터)[^\n]{0,190}?(?:19|20)\d{2}|(?:19|20)\d{2}[^\n]{0,35}?(?:부터|이후)[^\n]{0,180}?(?:근무|재직|종사|입사|퇴사)/gi;
const role=/(?:원고|신청인|청구인|재해자|피재자|망인|고인)(?:은|는|이|가)?[^\n]{0,180}?(?:기사|기능공|작업자|종사자|책임자|관리자|감리원|운전원|조립원|정비원|수거원|판매원|경비원|요양보호사|사회복지사|보육교사|간호사|치료사|반장|용접공|도장공|목공|석공|미장공|철근공|환경미화원|활선배전공|채탄부|선산부|굴진부)\s*(?:으?로서|으?로)?\s*(?:근무|재직|종사|일하|업무)?/gi;

const selectedKeys=new Set(regressions.filter(item=>!requestedKind||item.kind===requestedKind).map(item=>`${String(item.source??'')}:${String(item.source_id??'')}`));
const metadataDates=new Map<string,string>();
for(const name of ['court_scourt.jsonl','court_web.jsonl','court.jsonl','jaesim.jsonl','jilbyung.jsonl','simsa.jsonl']){
  try{
    const input=readline.createInterface({input:createReadStream(join(inputRoot,name),{encoding:'utf8'}),crlfDelay:Infinity});
    for await(const line of input){
      if(!line.trim())continue;
      try{const row=JSON.parse(line) as Metadata;const key=`${String(row.source??'')}:${String(row.source_id??'')}`;const decidedOn=String(row.decided_on??'').trim();if(selectedKeys.has(key)&&decidedOn)metadataDates.set(key,decidedOn);}catch{/* 진단 대상이 아닌 손상 줄은 건너뜁니다. */}
    }
  }catch{/* 설치본에 원장이 없으면 결정일 없이 원문만 재파싱합니다. */}
}

function snippets(text:string,pattern:RegExp,limit=8){
  const result:string[]=[];
  for(const match of text.matchAll(pattern)){
    const index=match.index??0;
    const value=text.slice(Math.max(0,index-120),Math.min(text.length,index+match[0].length+240)).replace(/\s+/g,' ').trim();
    if(!result.includes(value))result.push(value);
    if(result.length>=limit)break;
  }
  return result;
}

for(let index=0;index<regressions.length;index+=1){
  const item=regressions[index]!;
  const source=String(item.source??'');
  const sourceId=String(item.source_id??'');
  const key=`${source}:${sourceId}`;
  if(requestedKind&&item.kind!==requestedKind)continue;
  if((requestedIndexes.size||requestedKeys.size)&&!requestedIndexes.has(index)&&!requestedKeys.has(key))continue;
  const cacheFile=join(workDir,'cache',safeSource(source),`${sha(key)}.source`);
  const raw=await readFile(cacheFile,'utf8');
  const html=source==='law_prec'||source==='law_prec_comwel'?lawOpenDataJsonToArchiveHtml(raw,'prec'):source==='law_iaciac'?lawOpenDataJsonToArchiveHtml(raw,'iaciac'):raw;
  const parsed=parseArchiveDecisionHtml(html,null,{decidedOn:metadataDates.get(key)??null});
  const searchableTenureCandidates=parsed.workProfile.tenureCandidates.filter(candidate=>candidate.searchEligible);
  const hasSearchableTenure=Boolean(parsed.tenureText||searchableTenureCandidates.length);
  if(onlyStillMissingTenure&&hasSearchableTenure)continue;
  if(summary){process.stdout.write(`${JSON.stringify({index,key,title:item.title??'',kind:item.kind??null,pattern:item.pattern??null,signal:item.signal??null,decidedOn:metadataDates.get(key)??null,oldOccupation:item.old?.occupation??null,nextOccupation:parsed.occupation,oldTenure:item.old?.tenure??null,nextTenure:parsed.tenureText,searchableTenureCandidates:searchableTenureCandidates.slice(0,8),warnings:parsed.extractionWarnings})}\n`);continue;}
  const result={index,key,title:item.title??'',kind:item.kind??null,pattern:item.pattern??null,signal:item.signal??null,originalSnippet:item.snippet??null,old:item.old??{},next:{decidedOn:metadataDates.get(key)??null,occupation:parsed.occupation,tenure:parsed.tenureText,tenureCandidates:parsed.workProfile.tenureCandidates.slice(0,8),employmentHistory:parsed.workProfile.employmentHistory.slice(0,8),warnings:parsed.extractionWarnings,sections:parsed.sections.map(section=>({key:section.key,heading:section.heading})),historySnippets:parsed.sections.flatMap(section=>{const marker=section.text.search(/근무내역|근무이력|과거\s*직업력|입사\s*전\s*근무력|근무경력\s*이전\s*직력|입사\s*\(근무\)\s*일자|재직\s*기간/);return marker<0?[]:[section.text.slice(marker,marker+2200)]})}};
  process.stdout.write(`${JSON.stringify(compact?result:{...result,durationSnippets:snippets(parsed.majorContentText,duration),dateRangeSnippets:snippets(parsed.majorContentText,dateRange,6),roleSnippets:snippets(parsed.majorContentText,role,6)},null,2)}\n`);
}
