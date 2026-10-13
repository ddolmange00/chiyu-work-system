import { useEffect, useState } from 'react';
import { requestApi } from './api.js';

type Schedule={enabled:boolean;time:string;drafts:number;aiEnabled:boolean;tasks:string[]};
// 운영자와 직원은 같은 설정을 쓴다(2026-10-13). 계정 관리만 운영자 몫이라 role 로 나누지 않는다.
export function OfficeMarketingPanel(_props:{role?:string}){
  const [state,setState]=useState<any>(null),[form,setForm]=useState<Schedule|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[expanded,setExpanded]=useState(false);
  const load=async()=>{const data=await requestApi<any>('marketing.status');setState(data);setForm(current=>current??data.schedule);};
  useEffect(()=>{let live=true;const update=()=>{void requestApi<any>('marketing.status').then(value=>{if(live){setState(value);setForm(current=>current??value.schedule);}}).catch(e=>{if(live)setMessage(e.message);});};update();const timer=setInterval(update,10000);return()=>{live=false;clearInterval(timer);};},[]);
  const execute=async(name:string,body:Record<string,unknown>)=>{setBusy(true);setMessage('');try{const answer=await requestApi<any>('marketing.console-write',{name,body});if(!answer.ok)throw Error(answer.error);setMessage(name==='schedule'?'서버의 예약 수집 설정을 저장했습니다.':answer.data?.reason||'서버에 수집을 요청했습니다. 아래 자료별 갱신 상태에서 완료 여부를 확인하세요.');await load();}catch(e){setMessage((e as Error).message);}finally{setBusy(false);}};
  const readable=state?.state==='ready'?'마케팅 엔진 실행 중':state?.state==='starting'?'마케팅 엔진 준비 중':state?.state==='error'?'마케팅 엔진 확인 필요':'상태 확인 중';
  return <section className="office-marketing-status" aria-label="서버 마케팅 자동수집">
    <div className="office-marketing-line"><div><strong>24시간 서버 마케팅</strong><span>{readable}</span><small>자료 저장 · 예약 수집 · 결과 공유는 서버가 담당합니다. 대표·직원 PC를 켜 둘 필요 없습니다.</small></div><div><b>{state?.schedule?.enabled?`매일 ${state.schedule.time} · 한국시간`:'예약 수집 꺼짐'}</b>{<button type="button" onClick={()=>setExpanded(!expanded)}>서버 수집 설정</button>}</div></div>
    {state?.error&&<p role="alert">{state.error}</p>}
    {message&&<p role="status">{message}</p>}
    {expanded&&form&&<div className="office-marketing-config">
      <label><input type="checkbox" checked={form.enabled} onChange={e=>setForm({...form,enabled:e.target.checked})}/> 매일 예약 수집</label>
      <label>수집 시각<input aria-label="서버 수집 시각" type="time" value={form.time} onChange={e=>setForm({...form,time:e.target.value})}/></label>
      <label><input type="checkbox" checked={form.aiEnabled} onChange={e=>setForm({...form,aiEnabled:e.target.checked})}/> 서버 AI 초안 자동 생성</label>
      <label>하루 초안 상한<input aria-label="서버 초안 상한" type="number" min={0} max={30} value={form.drafts} onChange={e=>setForm({...form,drafts:Number(e.target.value)})}/></label>
      <button type="button" disabled={busy} onClick={()=>void execute('schedule',{...form})}>서버 설정 저장</button>
      <button type="button" disabled={busy} onClick={()=>void execute('auto-refresh',{force:true,tasks:form.tasks,by:'운영자 수동 요청'})}>지금 서버에서 수집</button>
      <p>검색광고·API HUB 등 사무소 API 키는 기존 <b>API 설정</b> 화면에서 입력하면 서버에 암호화 저장됩니다. 직원에게 키를 배포하지 않습니다.</p>
      <p>서버 자동 초안은 서버용 OpenRouter 키와 확인된 무료 텍스트 모델을 사용합니다. 수동 Claude 버튼은 해당 업무 PC에서 로그인한 실제 Claude 구독을 사용하며, 다른 모델로 몰래 바꾸지 않습니다. 초안은 게시 전 노무사 검토가 필요합니다.</p>
      <p>자동수집은 광고를 등록·삭제하거나 예산을 바꾸지 않습니다. 광고 변경은 운영자 확인창을 거친 요청만 서버가 처리합니다.</p>
    </div>}
  </section>;
}
