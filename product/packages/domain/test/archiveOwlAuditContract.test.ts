import {describe,expect,it} from 'vitest';
import {extractOwlAuditArray,normalizeStoredOwlAuditResult,validateOwlAuditBatch} from '../src/archiveOwlAuditContract.js';

const batch=[{source:'law_prec',source_id:'100'},{source:'comwel_court_web',source_id:'사건-2'}];
const valid=[
  {source:'law_prec',source_id:'100',verdict:'ok',disease_name:'요추 추간판 탈출증',disease_name_ko:'요추 추간판 탈출증',occupation:'배관공',tenure_text:'10년',tenure_months:120,issue:'없음',rule_hint:'없음'},
  {source:'comwel_court_web',source_id:'사건-2',verdict:'uncertain',disease_name:null,disease_name_ko:null,occupation:null,tenure_text:null,tenure_months:null,issue:'본문 없음',rule_hint:'원문 확보 필요'}
];

describe('Ox Alpha archive audit contract',()=>{
  it('extracts the model JSON array despite CLI noise, brackets and code fences',()=>{
    const output=`[INFO] 시작\n\u001b[32m검수 결과\u001b[0m\n\`\`\`json\n${JSON.stringify(valid)}\n\`\`\`\n완료`;
    expect(extractOwlAuditArray(output)).toEqual(valid);
  });

  it('reorders valid results to the input batch and rejects identity drift or duplicates',()=>{
    expect(validateOwlAuditBatch([...valid].reverse(),batch).map(item=>item.source_id)).toEqual(['100','사건-2']);
    expect(validateOwlAuditBatch([{...valid[0],source_id:100},valid[1]],batch)[0]?.source_id).toBe('100');
    expect(()=>validateOwlAuditBatch([{...valid[0],source_id:'other'},valid[1]],batch)).toThrow(/IDENTITY/);
    expect(()=>validateOwlAuditBatch([valid[0],valid[0]],batch)).toThrow(/DUPLICATE|COUNT/);
  });

  it('rejects malformed verdicts and inconsistent tenure pairs',()=>{
    expect(normalizeStoredOwlAuditResult({...valid[0],verdict:'approved'})).toBeNull();
    expect(normalizeStoredOwlAuditResult({...valid[0],disease_name_ko:undefined})).toBeNull();
    expect(normalizeStoredOwlAuditResult({...valid[0],tenure_text:null})).toBeNull();
    expect(normalizeStoredOwlAuditResult({...valid[0],tenure_months:1200})).toBeNull();
    expect(normalizeStoredOwlAuditResult({...valid[0],issue:'세부 후보의 kind가 잘못됨'})).toBeNull();
    expect(normalizeStoredOwlAuditResult({...valid[1],issue:'없음'})).toBeNull();
  });
});
