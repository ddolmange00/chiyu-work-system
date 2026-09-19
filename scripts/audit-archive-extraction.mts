import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {parseArchiveDecisionHtml} from '../packages/domain/src/archiveKnowledge.js';

type SourceRecord={source:string;source_id:string;title:string;url:string;result?:string};
type SourceConfig={site:'disease'|'review'|'court';path:string;share:number};

const args=Object.fromEntries(process.argv.slice(2).map(value=>{const [key,...rest]=value.replace(/^--/,'').split('=');return[key,rest.join('=')||'true']}));
const sampleSize=Math.max(1,Math.min(3000,Number(args.sample??1000)));
const concurrency=Math.max(1,Math.min(20,Number(args.concurrency??8)));
const output=resolve(String(args.output??'../deliverables/archive-extraction-audit-1000.json'));
const sources:SourceConfig[]=[
  {site:'disease',path:'../운영/data/precedents/jilbyung.jsonl',share:0.4},
  {site:'review',path:'../운영/data/precedents/simsa.jsonl',share:0.3},
  {site:'court',path:'../운영/data/precedents/court_web.jsonl',share:0.3}
];

const parseJsonl=async(path:string):Promise<SourceRecord[]>=>(await readFile(resolve(path),'utf8')).trim().split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
const sampleEvenly=(rows:SourceRecord[],count:number)=>Array.from({length:Math.min(count,rows.length)},(_,position)=>rows[Math.min(rows.length-1,Math.floor((position+0.5)*rows.length/count))]);
const allocations=sources.map((source,index)=>index===sources.length-1?sampleSize-sources.slice(0,index).reduce((sum,item)=>sum+Math.round(sampleSize*item.share),0):Math.round(sampleSize*source.share));
const jobs=(await Promise.all(sources.map(async(source,index)=>sampleEvenly(await parseJsonl(source.path),allocations[index]??0).map(record=>({site:source.site,record}))))).flat();

const workSignal=/(입사|퇴사|근로관계|근무력|직업력|담당업무|직종|종사기간|노출기간|재직기간|근속기간)/;
const explicitTenureSignal=/(?:(유해요인\s*노출기간|총\s*(?:근무|종사|직업)기간|근속기간|직력\s*기간|작업\s*종사기간|재직기간|근무기간)\s*[:：]?\s*|(?:직\s*업\s*력|동일\s*직종\s*근무력|전체\s*직력|총\s*직력|관련\s*직력)[^\n]{0,100}?(?:경력\s*)?)(?:약\s*)?(?:\d{1,2}\s*년(?:\s*\d{1,2}\s*개월)?|\d{1,3}\s*개월)/;
const dateRangeSignal=/(?:19|20)\d{2}\s*[.\-/년]\s*\d{1,2}\s*[.\-/월]\s*\d{1,2}[^\n]{0,15}(?:~|∼|～|부터)/;

type AuditRow={
  site:string;sourceId:string;title:string;url:string;status:'ok'|'failed';httpStatus?:number;error?:string;htmlChars?:number;
  documentType?:string;headings?:string[];sectionKeys?:string[];majorContentChars?:number;hasOrder?:boolean;hasReasoning?:boolean;
  hasWorkSignal?:boolean;hasExplicitTenureSignal?:boolean;hasDateRangeSignal?:boolean;occupation?:string|null;occupationConfidence?:string;
  tenureText?:string|null;tenureKind?:string;tenureConfidence?:string;tenureEvidence?:unknown[];employmentPeriods?:number;warnings?:string[];evidenceGrounded?:boolean;
  workSnippets?:string[];
};

const results:AuditRow[]=new Array(jobs.length);let cursor=0;let completed=0;
async function worker(){
  while(true){
    const index=cursor++;if(index>=jobs.length)return;const job=jobs[index]!;
    try{
      const response=await fetch(job.record.url,{headers:{'User-Agent':'Mozilla/5.0 ChiyuArchiveAudit/0.4'},signal:AbortSignal.timeout(25000)});
      if(!response.ok)throw new Error(`HTTP ${response.status}`);
      const html=await response.text();const parsed=parseArchiveDecisionHtml(html,job.record.result);
      const evidenceGrounded=[...parsed.workProfile.occupationEvidence,...parsed.workProfile.tenureEvidence].every(evidence=>parsed.sections.some(section=>section.heading===evidence.heading&&section.text.replace(/\s+/g,' ').includes(evidence.quote)));
      const workSnippets=parsed.majorContentText.split('\n').map(line=>line.replace(/\s+/g,' ').trim()).filter(line=>workSignal.test(line)||dateRangeSignal.test(line)).slice(0,24);
      results[index]={site:job.site,sourceId:job.record.source_id,title:job.record.title,url:job.record.url,status:'ok',httpStatus:response.status,htmlChars:html.length,
        documentType:parsed.documentType,headings:parsed.sections.map(section=>section.heading),sectionKeys:parsed.sections.map(section=>section.key),majorContentChars:parsed.majorContentText.length,
        hasOrder:Boolean(parsed.orderText),hasReasoning:Boolean(parsed.reasoningText),hasWorkSignal:workSignal.test(parsed.majorContentText),hasExplicitTenureSignal:explicitTenureSignal.test(parsed.majorContentText),
        hasDateRangeSignal:dateRangeSignal.test(parsed.majorContentText),occupation:parsed.occupation,occupationConfidence:parsed.workProfile.occupationConfidence,tenureText:parsed.tenureText,
        tenureKind:parsed.workProfile.tenureKind,tenureConfidence:parsed.workProfile.tenureConfidence,tenureEvidence:parsed.workProfile.tenureEvidence,employmentPeriods:parsed.workProfile.employmentHistory.length,
        warnings:parsed.extractionWarnings,evidenceGrounded,workSnippets};
    }catch(error){results[index]={site:job.site,sourceId:job.record.source_id,title:job.record.title,url:job.record.url,status:'failed',error:error instanceof Error?error.message:String(error)};}
    completed+=1;if(completed%50===0||completed===jobs.length)process.stderr.write(`archive audit ${completed}/${jobs.length}\n`);
  }
}
await Promise.all(Array.from({length:concurrency},()=>worker()));

const summarize=(rows:AuditRow[])=>{
  const ok=rows.filter(row=>row.status==='ok');const count=(predicate:(row:AuditRow)=>boolean)=>ok.filter(predicate).length;
  const headings=Object.entries(ok.reduce<Record<string,number>>((acc,row)=>{const key=(row.headings??[]).join(' > ');acc[key]=(acc[key]??0)+1;return acc},{})).sort((a,b)=>b[1]-a[1]).slice(0,20).map(([pattern,total])=>({pattern,total}));
  return{requested:rows.length,fetched:ok.length,failed:rows.length-ok.length,withOrder:count(row=>Boolean(row.hasOrder)),withReasoning:count(row=>Boolean(row.hasReasoning)),
    withMajorContent:count(row=>Number(row.majorContentChars)>0),withWorkSignal:count(row=>Boolean(row.hasWorkSignal)),withExplicitTenureSignal:count(row=>Boolean(row.hasExplicitTenureSignal)),
    withDateRangeSignal:count(row=>Boolean(row.hasDateRangeSignal)),withOccupation:count(row=>Boolean(row.occupation)),withTenure:count(row=>Boolean(row.tenureText)),
    highConfidenceTenure:count(row=>row.tenureConfidence==='high'),mediumConfidenceTenure:count(row=>row.tenureConfidence==='medium'),lowConfidenceTenure:count(row=>row.tenureConfidence==='low'),
    explicitTenureMisses:count(row=>Boolean(row.hasExplicitTenureSignal)&&!row.tenureText),ungroundedEvidence:count(row=>row.evidenceGrounded===false),headingPatterns:headings};
};
const bySite=Object.fromEntries(sources.map(source=>[source.site,summarize(results.filter(row=>row.site===source.site))]));
const inspectionQueue=[
  ...results.filter(row=>row.status==='ok'&&(!row.hasOrder||!row.hasReasoning)),
  ...results.filter(row=>row.evidenceGrounded===false||(row.hasExplicitTenureSignal&&!row.tenureText)),
  ...results.filter(row=>row.status==='ok'&&row.hasWorkSignal&&!row.tenureText),
  ...results.filter(row=>row.status==='ok'&&Boolean(row.warnings?.length)),
  ...results.filter(row=>row.status==='failed')
].filter((row,index,all)=>all.findIndex(candidate=>candidate.site===row.site&&candidate.sourceId===row.sourceId)===index).slice(0,180);
const report={generatedAt:new Date().toISOString(),sampleMethod:'three-site stratified, evenly spaced across each complete local metadata catalog',sampleSize,concurrency,summary:summarize(results),bySite,inspectionQueue,failures:results.filter(row=>row.status==='failed')};
await mkdir(dirname(output),{recursive:true});await writeFile(output,`${JSON.stringify(report,null,2)}\n`,'utf8');
process.stdout.write(`${JSON.stringify({output,...report.summary,bySite},null,2)}\n`);
