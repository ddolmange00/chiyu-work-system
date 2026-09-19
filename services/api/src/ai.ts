import { createHash } from 'node:crypto';
import { config } from './config.js';

export type LocalAiResult<T>={provider:'ollama'|'rules';model:string;status:'completed'|'fallback';value:T;promptHash:string;diagnostic?:string};

export async function runLocalJson<T>(input:{purpose:string;system:string;context:unknown;schema:Record<string,unknown>;fallback:T;timeoutMs?:number;numPredict?:number;numCtx?:number}):Promise<LocalAiResult<T>>{
  const context=JSON.stringify(input.context);const promptHash=createHash('sha256').update(JSON.stringify({purpose:input.purpose,system:input.system,context:input.context,schema:input.schema,model:config.ollamaModel})).digest('hex');
  try{
    const response=await fetch(`${config.ollamaEndpoint}/api/chat`,{method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(input.timeoutMs??90_000),body:JSON.stringify({
      model:config.ollamaModel,stream:false,think:false,format:input.schema,keep_alive:'15m',options:{temperature:0.15,num_ctx:input.numCtx??4096,num_predict:input.numPredict??420},
      messages:[{role:'system',content:input.system},{role:'user',content:`다음 JSON 자료만 근거로 답하세요. 자료에 없는 사실은 만들지 마세요.\n${context}`}]
    })});
    if(!response.ok)throw new Error(`OLLAMA_HTTP_${response.status}`);const body=await response.json() as {message?:{content?:string}};
    const value=JSON.parse(body.message?.content??'') as T;return{provider:'ollama',model:config.ollamaModel,status:'completed',value,promptHash};
  }catch(error){const diagnostic=error instanceof Error?`${error.name}: ${error.message}`:String(error);return{provider:'rules',model:'deterministic-v1',status:'fallback',value:input.fallback,promptHash,diagnostic:diagnostic.slice(0,500)};}
}

export const aiSchemas={
  briefing:{type:'object',additionalProperties:false,required:['headline','priorities','caution'],properties:{headline:{type:'string'},priorities:{type:'array',maxItems:3,items:{type:'string'}},caution:{type:'string'}}},
  caseAssist:{type:'object',additionalProperties:false,required:['summary','missingFacts','nextSteps','factorFindings','archiveNotes','warning'],properties:{summary:{type:'string'},missingFacts:{type:'array',maxItems:5,items:{type:'string'}},nextSteps:{type:'array',maxItems:5,items:{type:'string'}},factorFindings:{type:'array',maxItems:7,items:{type:'object',additionalProperties:false,required:['criterionId','direction','finding','sourceKeys','archiveIds'],properties:{criterionId:{type:'string'},direction:{type:'string',enum:['favorable','neutral','unfavorable','unknown']},finding:{type:'string'},sourceKeys:{type:'array',maxItems:4,items:{type:'string'}},archiveIds:{type:'array',maxItems:3,items:{type:'string'}}}}},archiveNotes:{type:'array',maxItems:5,items:{type:'object',additionalProperties:false,required:['archiveId','note'],properties:{archiveId:{type:'string'},note:{type:'string'}}}},warning:{type:'string'}}},
  archiveExtraction:{type:'object',additionalProperties:false,required:['summary','keywords','issues','occupation','keyPassages','factors'],properties:{summary:{type:'string'},keywords:{type:'array',maxItems:16,items:{type:'string'}},issues:{type:'array',maxItems:6,items:{type:'string'}},occupation:{type:'string'},keyPassages:{type:'array',maxItems:5,items:{type:'object',additionalProperties:false,required:['sourceKey','note'],properties:{sourceKey:{type:'string'},note:{type:'string'}}}},factors:{type:'array',maxItems:12,items:{type:'object',additionalProperties:false,required:['code','direction','summary','sourceKeys','confidence'],properties:{code:{type:'string',enum:['APPEAL_REJECTED','CAUSATION','WORK_LOAD','ALTERNATIVE_CAUSE','MEDICAL_EVIDENCE','EVIDENCE_GAP','TIMELINE','WORKER_STATUS','NOISE_EXPOSURE','OVERWORK']},direction:{type:'string',enum:['favorable','unfavorable','neutral']},summary:{type:'string'},sourceKeys:{type:'array',minItems:1,maxItems:4,items:{type:'string'}},confidence:{type:'string',enum:['high','medium','low']}}}}}},
  newsIdeas:{type:'object',additionalProperties:false,required:['keywords','ideas','angle'],properties:{keywords:{type:'array',maxItems:8,items:{type:'string'}},ideas:{type:'array',maxItems:5,items:{type:'string'}},angle:{type:'string'}}},
  bannerReason:{type:'object',additionalProperties:false,required:['recommendedSpotId','reason','risks'],properties:{recommendedSpotId:{type:'string'},reason:{type:'string'},risks:{type:'array',maxItems:4,items:{type:'string'}}}}
} as const;

export const localAiPolicy='당신은 노동법률사무소의 내부 업무 보조자입니다. 이름·전화·주민번호를 요구하거나 복원하지 않습니다. 제공된 자료만으로 유리·불리·미확인 요소와 다음 행동을 정리하되 결과를 보장하거나 숫자 확률을 만들지 않습니다. 숫자 결과 가능성은 서버의 검증 가능한 계산기가 별도로 산정합니다. 모든 제안은 확인할 사실과 다음 행동으로 쓰고, 아카이브 인용 식별자를 보존합니다.';
