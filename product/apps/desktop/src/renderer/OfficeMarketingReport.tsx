import { useEffect, useState } from 'react';
import { requestApi } from './api.js';
export function OfficeMarketingReport(){
  const [html,setHtml]=useState(''),[error,setError]=useState('');
  const load=async()=>{setError('');try{const result=await requestApi<{ok:boolean;html?:string;error?:string}>('marketing.report');if(!result.ok)throw new Error(result.error);setHtml(result.html??'');}catch(e){setError((e as Error).message);}};
  useEffect(()=>{void load();},[]);
  // The server-generated report is a read-only snapshot; no engine secrets/URLs reach the iframe.
  const csp=`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">`;
  return html?<iframe sandbox="" srcDoc={csp+html} className="marketing-console-frame" title="서버 마케팅 분석 리포트"/>:<div className="marketing-frame-wait"><strong>서버 분석 리포트</strong><p>{error||'서버에서 리포트를 읽고 있습니다.'}</p><button type="button" onClick={()=>void load()}>리포트 다시 읽기</button></div>;
}
