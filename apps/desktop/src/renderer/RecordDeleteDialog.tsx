import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';

const reasons = ['잘못 입력한 기록', '중복으로 입력한 기록', '테스트용 기록', '착수 취소 후 기록 정리'] as const;

export function RecordDeleteDialog({open,recordLabel,busy,error,onClose,onConfirm}:{
  open:boolean;recordLabel:string;busy:boolean;error?:string;onClose:()=>void;onConfirm:(reason:string)=>void|Promise<void>;
}){
  const dialog=useRef<HTMLDialogElement>(null);const[reason,setReason]=useState<string>(reasons[0]);
  useEffect(()=>{const element=dialog.current;if(!element)return;if(open&&!element.open){setReason(reasons[0]);element.showModal()}else if(!open&&element.open)element.close()},[open]);
  return <dialog ref={dialog} className="record-delete-dialog" aria-labelledby="record-delete-title" onCancel={event=>{if(busy)event.preventDefault();else onClose()}} onClick={event=>{if(event.target===event.currentTarget&&!busy)onClose()}}>
    <header><span><AlertTriangle/></span><div><h2 id="record-delete-title">{recordLabel}을 삭제하시겠습니까?</h2><p>업무 목록·기한·통계에서 제외됩니다. 감사 및 변경 불가 진행 이력은 안전하게 보존됩니다.</p></div><button type="button" className="icon-button" aria-label="삭제 확인 창 닫기" disabled={busy} onClick={onClose}><X/></button></header>
    <div className="record-delete-body"><label><span>삭제 사유</span><select value={reason} onChange={event=>setReason(event.target.value)} disabled={busy}>{reasons.map(value=><option key={value}>{value}</option>)}</select></label><small>고객 이름·연락처 같은 개인정보는 삭제 사유에 입력하지 않습니다.</small>{error&&<p role="alert">{error}</p>}</div>
    <footer><button type="button" className="button secondary" disabled={busy} autoFocus onClick={onClose}>취소</button><button type="button" className="button danger" disabled={busy} onClick={()=>void onConfirm(reason)}><Trash2/>{busy?'삭제 처리 중':'삭제'}</button></footer>
  </dialog>;
}
