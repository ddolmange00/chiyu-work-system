import { useEffect, useState } from 'react';
import { requestApi } from './api.js';

/** Private to the authenticated actor; centrally encrypted and backed up. */
export function OfficeNote(){
  const [value,setValue]=useState('');
  const [version,setVersion]=useState<number|null>(null);
  const [dirty,setDirty]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('서버 메모를 읽는 중…');
  useEffect(()=>{let active=true;void requestApi<{text:string;version:number}>('office.noteGet').then(note=>{if(active){setValue(note.text);setVersion(note.version);setMessage('서버에 저장됨');}}).catch(error=>{if(active)setMessage(error.message);});return()=>{active=false;};},[]);
  const save=async()=>{if(version===null)return;setBusy(true);try{const note=await requestApi<{version:number}>('office.noteSave',{text:value,version});setVersion(note.version);setDirty(false);setMessage('서버에 저장됨');}catch(error){setMessage((error as Error).message);}finally{setBusy(false);}};
  return <section className="widget widget-memo span5" aria-labelledby="office-memo-title"><header className="widget-head"><h2 id="office-memo-title">내 메모</h2><button type="button" className="widget-link" disabled={busy||!dirty||version===null} onClick={()=>void save()}>{busy?'저장 중…':'서버에 저장'}</button></header><textarea value={value} disabled={version===null||busy} onChange={event=>{setValue(event.target.value);setDirty(true);setMessage('아직 저장하지 않았습니다.');}} maxLength={20000} rows={6} aria-label="개인 메모" placeholder="내 계정에서만 볼 수 있는 서버 메모입니다."/><small className="widget-foot" role="status">{message} · 이 PC에는 별도 저장하지 않습니다.</small></section>;
}
