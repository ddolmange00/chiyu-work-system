export type OwlAuditCandidate={source?:unknown;source_id?:unknown;[key:string]:unknown};
export type OwlAuditVerdict='ok'|'fix'|'uncertain';
export type OwlAuditResult={source:string;source_id:string;verdict:OwlAuditVerdict;disease_name:string|null;disease_name_ko:string|null;occupation:string|null;tenure_text:string|null;tenure_months:number|null;issue:string;rule_hint:string;[key:string]:unknown};

const cleanText=(value:unknown,max:number)=>{if(typeof value!=='string')return null;const text=value.trim();return text&&text.length<=max?text:null};
export const auditKey=(value:OwlAuditCandidate)=>`${String(value.source??'').trim()}:${String(value.source_id??'').trim()}`;

export function extractOwlAuditArray(output:string):unknown[]{
  const value=output.replace(/\u001b\[[0-?]*[ -\/]*[@-~]/g,'');
  for(let start=0;start<value.length;start+=1){
    if(value[start]!=='[')continue;let depth=0;let inString=false;let escaped=false;
    for(let end=start;end<value.length;end+=1){
      const char=value[end]!;
      if(inString){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char==='"')inString=false;continue}
      if(char==='"'){inString=true;continue}if(char==='[')depth+=1;else if(char===']'){depth-=1;if(depth===0){try{const parsed=JSON.parse(value.slice(start,end+1));if(Array.isArray(parsed))return parsed}catch{/* 다음 배열 후보를 찾습니다. */}break}}
    }
  }
  throw new Error(`OPENCODE_AUDIT_JSON_MISSING:${value.slice(-2000)}`);
}

export function normalizeStoredOwlAuditResult(value:unknown):OwlAuditResult|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;const row=value as Record<string,unknown>;
  const source=cleanText(row.source,100);const sourceId=cleanText(typeof row.source_id==='number'&&Number.isFinite(row.source_id)?String(row.source_id):row.source_id,300);const verdict=row.verdict;
  const diseaseName=row.disease_name===null?null:cleanText(row.disease_name,500);const koreanDiseaseName=row.disease_name_ko===null?null:cleanText(row.disease_name_ko,500);
  const occupation=row.occupation===null?null:cleanText(row.occupation,160);const tenureText=row.tenure_text===null?null:cleanText(row.tenure_text,50);const tenureMonths=row.tenure_months;
  const issue=cleanText(row.issue,2000);const ruleHint=cleanText(row.rule_hint,2000);
  if(!source||!sourceId||!['ok','fix','uncertain'].includes(String(verdict))||diseaseName===null&&row.disease_name!==null||koreanDiseaseName===null&&row.disease_name_ko!==null||occupation===null&&row.occupation!==null||tenureText===null&&row.tenure_text!==null||!issue||!ruleHint)return null;
  if(tenureMonths!==null&&(!Number.isInteger(tenureMonths)||Number(tenureMonths)<=0||Number(tenureMonths)>960))return null;
  if((tenureText===null)!==(tenureMonths===null))return null;
  if(verdict==='ok'&&(issue!=='없음'||ruleHint!=='없음'))return null;
  if(verdict!=='ok'&&(issue==='없음'||ruleHint==='없음'))return null;
  return{...row,source,source_id:sourceId,verdict:verdict as OwlAuditVerdict,disease_name:diseaseName,disease_name_ko:koreanDiseaseName,occupation,tenure_text:tenureText,tenure_months:tenureMonths as number|null,issue,rule_hint:ruleHint};
}

export function validateOwlAuditBatch(value:unknown,batch:OwlAuditCandidate[]):OwlAuditResult[]{
  if(!Array.isArray(value)||value.length!==batch.length)throw new Error(`OPENCODE_AUDIT_RESULT_COUNT:${Array.isArray(value)?value.length:'invalid'}/${batch.length}`);
  const expected=new Map(batch.map(candidate=>[auditKey(candidate),candidate]));if(expected.size!==batch.length||[...expected.keys()].some(key=>/^:|:$/.test(key)))throw new Error('OPENCODE_AUDIT_INPUT_IDENTITY_INVALID');
  const actual=new Map<string,OwlAuditResult>();
  for(const item of value){const result=normalizeStoredOwlAuditResult(item);if(!result)throw new Error('OPENCODE_AUDIT_RESULT_SCHEMA_INVALID');const key=auditKey(result);if(!expected.has(key))throw new Error(`OPENCODE_AUDIT_RESULT_IDENTITY:${key}`);if(actual.has(key))throw new Error(`OPENCODE_AUDIT_RESULT_DUPLICATE:${key}`);actual.set(key,result)}
  return batch.map(candidate=>actual.get(auditKey(candidate))!);
}
