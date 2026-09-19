import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { PaymentLedger } from './analysisPages.js';
import { createPortal } from 'react-dom';
import {
  AlertTriangle, ArrowRight, Bell, CalendarDays, CalendarOff, FileDown, FileText, Printer, Check, CheckCircle2, ChevronLeft, ChevronRight, Clock, Database,
  Copy, ExternalLink, FilePenLine, KeyRound, LockKeyhole, MapPin, Minus, Plus, RefreshCw, Search, Sparkles, Trash2, X
} from 'lucide-react';
import { archiveIssueChecklist, archiveIssueRules, caseProcessFor, caseStageIndex, formatKoreanMobile } from '@chiyu/domain';
import { requestApi } from './api.js';
import { VWorldMap, type BannerSpot } from './VWorldMap.js';
import { RecordDeleteDialog } from './RecordDeleteDialog.js';
import { documentAsText, documentSheetHtml, fillCaseDocuments, type AgentInput, type DocumentSettings, type FilledDocument } from './caseDocuments.js';
import { buildHwpx, bytesToBase64, filledDocumentsToBlocks } from './hwpx.js';

type Role='owner'|'staff'|'reviewer';
type Inquiry={inquiry_id:string;display_alias:string;display_name?:string;phone_last4:string;phone_display?:string;consultation_note?:string;source:string;occupation_hint?:string;disease_hint?:string;owner?:string;created_at:string;status:string};
type MarketingSection='overview'|'keywords'|'banners'|'news';
type FormField={fieldKey:string;label:string;type:string;group?:string;placeholder?:string;requiredAt:string;sensitivityTier:'A'|'B1'|'B2'|'C';llmAllowed:boolean;retentionPolicy:string;analysisAllowed?:boolean;legalTags?:string[];options?:string[];sourceHeader?:string};
export type ArchiveDataset='all'|'public'|'office';
type ArchiveFocus='disease'|'appeal'|'public'|'office';
type CountRow={count:number};
type ArchiveFactor={code:string;direction:'favorable'|'unfavorable'|'neutral';summary:string;sourceKeys:string[];confidence:'high'|'medium'|'low';evidence?:Array<{key:string;text:string}>};
type ArchiveItem={archive_id:string;source_layer:'public'|'office';source_type:string;source_id:string;case_id?:string;title:string;source_title?:string;summary:string;disease_id?:string;disease_name?:string;disease_name_ko?:string;disease_type?:string;disease_group?:string;claimant_name_status?:string;body_part?:string;outcome?:string;reason_codes:string[];reviewed:boolean;source_url?:string;case_no?:string;decided_on?:string;court?:string;benefit_type?:string;license?:string;collected_at?:string;occupation?:string;tenure_band?:string;watch?:string;why_win?:string;why_lose?:string;conditions?:unknown[];decision_order?:string;decision_reason?:string;legal_citations:string[];content_status:'metadata_only'|'source_extracted'|'review_pending'|'human_reviewed';card_type?:string;procedure_stage?:string;factors?:ArchiveFactor[];keywords?:string[];issues?:string[];ai_summary?:string;key_passages?:Array<{key:string;note?:string;text?:string}>};
type ArchiveResponse={items:ArchiveItem[];total:number;totalShown:number;limit:number;offset:number;dataset:ArchiveDataset;datasets:Record<ArchiveDataset,number>;facets:{summary:{total:number;reviewed:number;metadata_only:number;with_reason:number;with_legal:number;own_lessons:number;decision_ready:number};stages:({stage:string}&CountRow)[];diseases:({disease_id:string}&CountRow)[];outcomes:({outcome:string}&CountRow)[];bodyParts:({body_part:string}&CountRow)[];tenureBands:({tenure_band:string}&CountRow)[];sourceTypes:({source_type:string}&CountRow)[];cardTypes:({card_type:string}&CountRow)[]};statistics:{total:number;classified:number;favorable:number;unfavorable:number;other:number;with_reason:number;with_legal:number;favorable_rate:number|null;favorableReasons:({reason:string}&CountRow)[];unfavorableReasons:({reason:string}&CountRow)[];laws:({citation:string}&CountRow)[];keywords?:({keyword:string}&CountRow)[]}};
type ArchiveFilters={layer:string;stage:string;diseaseId:string;outcome:string;reviewed:string;bodyPart:string;tenureBand:string;sourceType:string;contentStatus:string;cardType:string};
type DataFolders={rootDir:string;importDir:string;exportDir:string;backupDir:string};
type NativeImportFile={filename:string;base64:string;size:number;path?:string};

// 근로복지공단 소속기관(지역본부·지사). 고르는 값이 사건마다 흔들리지 않게 보기를 고정한다.
const comwelBranches=['서울지역본부','서울강남지사','서울남부지사','서울북부지사','서울관악지사','서울동부지사','서울서부지사','의정부지사','고양지사','인천지역본부','인천북부지사','부천지사','안양지사','수원지사','성남지사','안산지사','평택지사','경기지역본부','강원지역본부','원주지사','강릉지사','태백지사','영월지사','대전지역본부','천안지사','청주지사','충주지사','보령지사','부산지역본부','부산북부지사','부산동부지사','창원지사','울산지사','진주지사','통영지사','양산지사','김해지사','대구지역본부','대구서부지사','구미지사','안동지사','포항지사','경주지사','영주지사','광주지역본부','전주지사','익산지사','군산지사','정읍지사','목포지사','여수지사','순천지사','제주지사'];
const diseaseLabels:Record<string,string>={msk:'근골격계',hl:'소음성 난청',cva:'뇌심혈관',pneu:'진폐',copd:'COPD',ca:'직업성 암',acc:'업무상 사고·기타',mh:'정신질환'};
const visibleName=(item:{display_name?:string;display_alias:string})=>item.display_name??item.display_alias;
const visiblePhone=(item:{phone_display?:string;phone_last4:string})=>item.phone_display??`010-****-${item.phone_last4}`;
const formatDate=(value?:string)=>value?new Intl.DateTimeFormat('ko-KR',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value)):'미정';
const formatShortDate=(value?:string)=>value?new Intl.DateTimeFormat('ko-KR',{year:'numeric',month:'short',day:'numeric'}).format(new Date(value)):'미정';
const localDateValue=(value:Date|string|number=new Date())=>{const date=new Date(value);return`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`};
type CaseFee={retainer?:number|undefined;vatOnRetainer?:'included'|'excluded'|undefined;contingency?:number|undefined;vatOnContingency?:'included'|'excluded'|undefined;note?:string|undefined};
const won=(value:number)=>`${value.toLocaleString('ko-KR')}원`;
const feeTotal=(amount?:number,vat?:'included'|'excluded')=>amount===undefined?undefined:vat==='excluded'?Math.round(amount*1.1):amount;
const feeLine=(label:string,amount?:number,vat?:'included'|'excluded')=>{
  if(amount===undefined)return '';
  const total=feeTotal(amount,vat)!;
  return vat==='excluded'?`${label} ${won(amount)} + 부가세 → ${won(total)}`:`${label} ${won(amount)} (부가세 포함)`;
};
const feeSummary=(fee?:CaseFee)=>[feeLine('착수금',fee?.retainer,fee?.vatOnRetainer),feeLine('성공보수',fee?.contingency,fee?.vatOnContingency)].filter(Boolean);
const formatRrn=(value:string)=>{const digits=value.replace(/\D/g,'').slice(0,13);return digits.length>6?`${digits.slice(0,6)}-${digits.slice(6)}`:digits};
const inferBodyPart=(text='')=>['양측 어깨','오른쪽 어깨','왼쪽 어깨','어깨','허리','목','손목','팔꿈치','무릎','발목','고관절','손가락','귀','폐','심장'].find(value=>text.includes(value))??'';
const inferWorkPeriod=(text='')=>text.match(/(?:약\s*)?\d+(?:\.\d+)?\s*(?:년|개월)/)?.[0]?.replace(/\s+/g,' ')??'';
const inferDisease=(text='')=>/난청|소음|청력/.test(text)?'hl':/진폐|분진/.test(text)?'pneu':/COPD|폐쇄성/.test(text)?'copd':/뇌출혈|뇌경색|심근|심혈관/.test(text)?'cva':/암|악성/.test(text)?'ca':/우울|불안|정신/.test(text)?'mh':/사고|골절|추락|절단/.test(text)?'acc':'msk';

function Button({children,onClick,type='button',kind='primary',disabled=false,icon}:{children:ReactNode;onClick?:()=>void;type?:'button'|'submit';kind?:'primary'|'secondary'|'quiet'|'danger';disabled?:boolean;icon?:ReactNode}){
  return <button type={type} onClick={onClick} disabled={disabled} className={`button ${kind}`}>{icon}{children}</button>;
}
function Notice({title,children,tone='info'}:{title:string;children:ReactNode;tone?:'info'|'warning'|'danger'|'success'}){
  return <div className={`notice ${tone}`}>{tone==='warning'||tone==='danger'?<AlertTriangle/>:<CheckCircle2/>}<div><strong>{title}</strong><p>{children}</p></div></div>;
}
function Busy({label='불러오는 중'}:{label?:string}){return <div className="integrated-busy"><RefreshCw className="spin"/><span>{label}</span></div>}
function openHttps(url?:string){if(!url)return;if(window.chiyu)void window.chiyu.openExternalHttps(url);else window.open(url,'_blank','noopener,noreferrer')}
async function saveExport(scope:'archive'|'cases',format:'csv'|'xlsx',q='',filters:Record<string,string>={}){
  const result=await requestApi<{filename:string;base64:string}>('exportData',{scope,format,q,...filters});
  if(window.chiyu){await window.chiyu.saveBase64(result);return}
  const anchor=document.createElement('a');anchor.href=`data:application/octet-stream;base64,${result.base64}`;anchor.download=result.filename;anchor.click();
}
const fileToBase64=(file:File)=>new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(reader.error);reader.onload=()=>resolve(String(reader.result).split(',')[1]??'');reader.readAsDataURL(file)});

// 오늘의 브리핑은 「지금 무엇을 먼저 하나」를 답하는 자리다. 앱을 처음 연 순간의 값이
// 그대로 굳어 있으면 문의를 받아도, 기한이 지나도 어제 문장이 남는다(2026-09-03 발견 —
// 성공한 약속을 지우지 않아 앱을 켜 둔 내내 한 번만 계산됐다).
// 화면에 들어올 때마다 다시 계산한다. 로컬 금고 질의라 값이 싸다. 시간 기준으로 묵혀 두면
// 문의를 받은 직후에 열었을 때 여전히 옛 문장이 보인다.
// 마지막 값은 남겨 두어 다시 계산하는 동안 화면이 비지 않게 한다.
let briefingCache:any=null;
let briefingPromise:Promise<any>|null=null;
const loadBriefing=()=>{
  if(!briefingPromise){
    briefingPromise=requestApi('aiBriefing')
      .then(result=>{briefingCache=result;briefingPromise=null;return result})
      .catch(error=>{briefingPromise=null;throw error});
  }
  return briefingPromise;
};

export function TodayBriefing(){
  const[result,setResult]=useState<any>(briefingCache);
  const[busy,setBusy]=useState(false);const[error,setError]=useState('');
  const run=async()=>{setBusy(true);setError('');try{setResult(await loadBriefing())}catch(e){setError((e as Error).message)}finally{setBusy(false)}};
  useEffect(()=>{void run()},[]);
  const priorities:string[]=(result?.priorities??[]) as string[];
  return <section className="ai-briefing">
    <header className="ai-briefing-bar">
      <span className="ai-mark"><Sparkles/></span>
      <span className="ai-briefing-label">오늘의 브리핑</span>
      <span className="ai-briefing-status">{busy?'정리하는 중…':error?'생성 실패':priorities.length?`우선순위 ${priorities.length}가지`:''}</span>
    </header>
    {result?<>{priorities.length<=1
        ? <h2 className="ai-headline">{result.headline}</h2>
        : <ol className="ai-priorities">{priorities.map((item,index)=><li key={item}><i>{index+1}</i><span>{item}</span></li>)}</ol>}
    </>:!error&&<div className="ai-skeleton" aria-label="브리핑을 만드는 중"><i/><i/></div>}
    {error&&<div className="ai-briefing-error"><em>{error}</em><Button kind="secondary" disabled={busy} onClick={run} icon={<RefreshCw/>}>다시 시도</Button></div>}
  </section>;
}

const dayKey=(date:Date)=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
export function dDayLabel(value:string,now=new Date()){
  const target=new Date(value);const base=new Date(now.getFullYear(),now.getMonth(),now.getDate());const targetDay=new Date(target.getFullYear(),target.getMonth(),target.getDate());const difference=Math.round((targetDay.getTime()-base.getTime())/86400000);
  return difference===0?'D-DAY':difference>0?`D-${difference}`:`D+${Math.abs(difference)}`;
}
const localDateTimeValue=(value:Date|string)=>{const date=value instanceof Date?value:new Date(value);if(Number.isNaN(date.getTime()))return'';return`${dayKey(date)}T${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}`};

export function TodayCalendar(){
  const[month,setMonth]=useState(()=>new Date(new Date().getFullYear(),new Date().getMonth(),1));const[data,setData]=useState<any>(null);const[busy,setBusy]=useState(false);const[error,setError]=useState('');const[editor,setEditor]=useState(false);const[selectedDay,setSelectedDay]=useState(dayKey(new Date()));const[place,setPlace]=useState({name:'',address:''});const[hits,setHits]=useState<PlaceHit[]>([]);const[placeBusy,setPlaceBusy]=useState(false);const[placeError,setPlaceError]=useState('');const[editing,setEditing]=useState<any>(null);const[repeatOn,setRepeatOn]=useState(false);const[repeatFreq,setRepeatFreq]=useState('weekly');const[range,setRange]=useState<{start:string;end:string}|null>(null);const dragFrom=useRef<string|null>(null);
  const gridStart=useMemo(()=>{const value=new Date(month);value.setDate(1-value.getDay());value.setHours(0,0,0,0);return value},[month]);
  // 그 달을 덮는 주만 그린다. 42칸 고정은 달마다 아무 날짜도 없는 빈 줄을 한두 개 남겼다.
  const weeks=useMemo(()=>Math.ceil((month.getDay()+new Date(month.getFullYear(),month.getMonth()+1,0).getDate())/7),[month]);
  const gridEnd=useMemo(()=>{const value=new Date(gridStart);value.setDate(value.getDate()+weeks*7);return value},[gridStart,weeks]);
  const load=async()=>{setBusy(true);setError('');try{setData(await requestApi('calendar',{from:gridStart.toISOString(),to:gridEnd.toISOString()}))}catch(e){setError((e as Error).message)}finally{setBusy(false)}};useEffect(()=>{void load()},[gridStart.getTime(),gridEnd.getTime()]);
  const cells=useMemo(()=>Array.from({length:weeks*7},(_,index)=>{const value=new Date(gridStart);value.setDate(value.getDate()+index);return value}),[gridStart,weeks]);const items:any[]=data?.items??[];const byDay=useMemo(()=>{const map=new Map<string,{item:any;position:'single'|'start'|'middle'|'end'}[]>();for(const item of items){const from=new Date(item.starts_at);const to=item.ends_at?new Date(item.ends_at):from;const firstKey=dayKey(from);const lastKey=dayKey(to);for(const day=new Date(from.getFullYear(),from.getMonth(),from.getDate());day<=to;day.setDate(day.getDate()+1)){const key=dayKey(day);const position=firstKey===lastKey?'single':key===firstKey?'start':key===lastKey?'end':'middle';map.set(key,[...(map.get(key)??[]),{item,position}])}}return map},[items]);
  const now=new Date();const upcoming=items.filter((item)=>new Date(item.starts_at)>=new Date(now.getFullYear(),now.getMonth(),now.getDate())&&new Date(item.starts_at)<new Date(now.getTime()+15*86400000)).slice(0,8);const selected=(byDay.get(selectedDay)??[]).map(entry=>entry.item);const visibleList=selected.length?selected:upcoming;const urgent=upcoming.filter((item)=>new Date(item.starts_at).getTime()<now.getTime()+3*86400000);
  // 반복 규칙을 폼에서 읽는다. 체크가 없으면 규칙도 없다(null 을 보내 규칙을 지운다).
  const readRepeat=(form:FormData)=>{
    if(form.get('repeatOn')!=='on')return null;
    const until=String(form.get('repeatUntil')??'');
    const freq=String(form.get('repeatFreq')??'weekly');
    const weekdays=form.getAll('repeatWeekday').map(value=>Number(value));
    if(freq==='weekly')return{freq,weekdays,until};
    if(freq==='monthlyDay')return{freq,monthDay:Number(form.get('repeatMonthDay')??1),until};
    if(freq==='monthlyWeekday')return{freq,weekdays,week:Number(form.get('repeatWeek')??1),until};
    return{freq:'yearly',month:Number(form.get('repeatMonth')??1),monthDay:Number(form.get('repeatMonthDay')??1),until};
  };
  const closeEditor=()=>{setEditor(false);setEditing(null);setRange(null);setRepeatOn(false);setRepeatFreq('weekly');setPlace({name:'',address:''});setHits([])};
  const create=async(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();const form=new FormData(event.currentTarget);const startsAt=new Date(String(form.get('startsAt')));const endsRaw=String(form.get('endsAt')??'');const endsAt=endsRaw?new Date(endsRaw):null;if(endsAt&&endsAt<startsAt){setError('일정이 끝나는 날이 시작하는 날보다 앞설 수 없습니다.');return}setBusy(true);setError('');try{
    const body={title:form.get('title'),memo:form.get('memo')||undefined,startsAt:startsAt.toISOString(),endsAt:endsAt?endsAt.toISOString():'',location:place.name||undefined,address:place.address||undefined,allDay:form.get('allDay')==='on',priority:form.get('priority'),caseId:form.get('caseId')||undefined,repeat:readRepeat(form)};
    if(editing)await requestApi('updateCalendarEvent',{id:editing.master_event_id??editing.event_id,body});
    else await requestApi('createCalendarEvent',{idempotencyKey:crypto.randomUUID(),body:{...body,endsAt:endsAt?endsAt.toISOString():undefined}});
    setSelectedDay(dayKey(startsAt));if(startsAt.getMonth()!==month.getMonth()||startsAt.getFullYear()!==month.getFullYear())setMonth(new Date(startsAt.getFullYear(),startsAt.getMonth(),1));closeEditor();await load()}catch(e){setError((e as Error).message)}finally{setBusy(false)}};
  // 반복 일정은 그 날 한 번만 빼는 일이 잦다. 회차와 전체를 나눠 묻는다.
  const openEdit=(item:any)=>{setEditing(item);setRepeatOn(Boolean(item.repeat));setRepeatFreq(item.repeat?.freq??'weekly');setPlace({name:item.location??'',address:item.address??''});setHits([]);setRange(null);setEditor(true)};
  const cancel=async(id:string,question='이 일정을 취소하시겠습니까? 기록은 감사 원장에 남습니다.')=>{if(!confirm(question))return;setBusy(true);try{await requestApi('cancelCalendarEvent',{id});if(editing&&(editing.master_event_id??editing.event_id)===id.split('@')[0])closeEditor();await load()}catch(e){setError((e as Error).message)}finally{setBusy(false)}};
  const findPlace=async()=>{const query=place.name.trim();if(query.length<2){setPlaceError('두 글자 이상 넣어 주세요.');return}setPlaceBusy(true);setPlaceError('');setHits([]);try{const byPlace=await window.chiyu?.searchPlace(query,'place');const found=byPlace?.items?.length?byPlace:await window.chiyu?.searchPlace(query,'address');setHits(found?.items??[]);if(!found?.items?.length)setPlaceError(found?.error??'찾은 주소가 없습니다. 다른 말로 찾아보세요.')}catch(e){setPlaceError((e as Error).message)}finally{setPlaceBusy(false)}};
  // Shift 를 누른 채 날짜를 훑으면 그 범위로 일정을 만든다. 창 밖에서 손을 떼도 끝난다.
  useEffect(()=>{const stop=()=>{if(dragFrom.current){dragFrom.current=null;setEditing(null);setRepeatOn(false);setEditor(true)}};window.addEventListener('mouseup',stop);return()=>window.removeEventListener('mouseup',stop)},[]);
  // Esc 를 누르면 잡던 범위를 버린다. 잘못 훑었을 때 되돌릴 길이 있어야 한다.
  useEffect(()=>{const onKey=(event:globalThis.KeyboardEvent)=>{if(event.key!=='Escape')return;if(!dragFrom.current&&!range)return;dragFrom.current=null;setRange(null);if(!editing)setEditor(false)};window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey)},[range,editing]);
  const rangeSpan=useMemo(()=>{if(!range)return null;const[start,end]=[range.start,range.end].sort();return{start:start!,end:end!}},[range]);
  const nextStart=useMemo(()=>{const value=new Date();value.setMinutes(0,0,0);value.setHours(value.getHours()+1);return localDateTimeValue(value)},[editor]);
  return <section className="calendar-workbench"><header className="calendar-alert"><div><Bell/><span><b>{urgent.length?`3일 안에 ${urgent.length}개 일정이 있습니다.`:'3일 안에 임박한 일정이 없습니다.'}</b><small>{urgent[0]?`${dDayLabel(urgent[0].starts_at)} · ${urgent[0].title}`:'달력에서 주요 일정을 추가하면 여기에 먼저 알립니다.'}</small></span></div><Button kind="secondary" onClick={()=>setEditor(value=>!value)} icon={editor?<Minus/>:<Plus/>}>{editor?'일정 닫기':'일정 추가'}</Button></header>
    {editor&&<form key={editing?.event_id??range?.start??'new'} className="surface calendar-editor" onSubmit={create}><label className="calendar-title-field"><span>일정 이름 *</span><input name="title" required minLength={2} defaultValue={editing?.title??''} placeholder="예: 장해진단서 발급 확인"/></label><label><span>시작 *</span><input name="startsAt" type="datetime-local" required defaultValue={editing?localDateTimeValue(new Date(editing.starts_at)):range?`${range.start}T09:00`:nextStart}/></label><label><span>끝나는 날</span><input name="endsAt" type="datetime-local" defaultValue={editing?.ends_at?localDateTimeValue(new Date(editing.ends_at)):range?`${range.end}T18:00`:''}/><small className="field-help">여러 날에 걸치면 끝나는 날을 넣습니다. 비우면 하루 일정입니다.</small></label><label className="calendar-place-field"><span>장소</span><div className="place-search"><input value={place.name} placeholder="예: 공단 관악지사" onChange={event=>setPlace({name:event.target.value,address:''})} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void findPlace()}}}/><Button kind="secondary" disabled={placeBusy} onClick={()=>void findPlace()} icon={placeBusy?<RefreshCw className="spin"/>:<Search/>}>{placeBusy?'찾는 중':'주소 찾기'}</Button></div>{place.address&&<small className="place-picked"><MapPin/>{place.address}</small>}{placeError&&<small className="place-error">{placeError}</small>}{hits.length>0&&<ul className="place-hits">{hits.map((hit,index)=><li key={`${hit.road}-${hit.parcel}-${index}`}><button type="button" onClick={()=>{setPlace({name:hit.title||place.name,address:hit.road||hit.parcel});setHits([])}}><b>{hit.title||hit.road}</b><span>{hit.road||hit.parcel}</span></button></li>)}</ul>}</label><label><span>중요도</span><select name="priority" defaultValue={editing?.priority??'normal'}><option value="normal">일반</option><option value="high">중요</option><option value="critical">최우선 알림</option></select></label><label><span>관련 사건</span><select name="caseId" defaultValue={editing?.case_id??''}><option value="">사건 연결 안 함</option>{data?.cases?.map((item:any)=><option key={item.case_id} value={item.case_id}>{item.title}</option>)}</select></label><label className="calendar-memo-field"><span>일정 메모</span><textarea name="memo" rows={2} maxLength={2000} defaultValue={editing?.memo??''} placeholder="준비물·연락할 곳·확인할 내용을 적으세요."/></label><label className="all-day-field"><input name="allDay" type="checkbox" defaultChecked={editing?Boolean(editing.all_day):Boolean(range)}/><span>종일 일정</span></label><label className="all-day-field repeat-toggle"><input name="repeatOn" type="checkbox" checked={repeatOn} onChange={event=>setRepeatOn(event.target.checked)}/><span>반복 일정</span></label>
      {repeatOn&&<div className="repeat-fields span-4">
        <label><span>반복 방식</span><select name="repeatFreq" value={repeatFreq} onChange={event=>setRepeatFreq(event.target.value)}>
          <option value="weekly">매주 무슨 요일</option><option value="monthlyDay">매월 며칠</option><option value="monthlyWeekday">매월 몇째 무슨 요일</option><option value="yearly">매년 몇월 며칠</option></select></label>
        {repeatFreq==='monthlyWeekday'&&<label><span>몇째 주</span><select name="repeatWeek" defaultValue={String(editing?.repeat?.week??1)}>{['첫째','둘째','셋째','넷째','마지막'].map((label,index)=><option key={label} value={index+1}>{label}</option>)}</select></label>}
        {(repeatFreq==='weekly'||repeatFreq==='monthlyWeekday')&&<div className="repeat-weekdays"><span>요일(여러 개 고를 수 있습니다)</span><div>{['일','월','화','수','목','금','토'].map((label,index)=>{const picked=editing?.repeat?.weekdays??(editing?.repeat?.weekday!==undefined?[editing.repeat.weekday]:[new Date().getDay()]);return <label key={label}><input type="checkbox" name="repeatWeekday" value={index} defaultChecked={picked.includes(index)}/><span>{label}</span></label>})}</div></div>}
        {repeatFreq==='yearly'&&<label><span>월</span><select name="repeatMonth" defaultValue={String(editing?.repeat?.month??new Date().getMonth()+1)}>{Array.from({length:12},(_,index)=><option key={index} value={index+1}>{index+1}월</option>)}</select></label>}
        {(repeatFreq==='monthlyDay'||repeatFreq==='yearly')&&<label><span>며칠</span><select name="repeatMonthDay" defaultValue={String(editing?.repeat?.monthDay??new Date().getDate())}>{Array.from({length:31},(_,index)=><option key={index} value={index+1}>{index+1}일</option>)}</select></label>}
        <label><span>반복 종료일 *</span><input name="repeatUntil" type="date" required defaultValue={editing?.repeat?.until??''}/><small className="field-help">끝을 정하지 않으면 잘못 만든 반복이 달력에 계속 남습니다.</small></label>
      </div>}
      <Button type="submit" disabled={busy} icon={<Check/>}>{busy?'암호화 저장 중':editing?'일정 고치기':'일정 저장'}</Button>{editing&&<Button kind="secondary" onClick={closeEditor}>고치기 그만두기</Button>}<small>일정 이름과 메모는 Vault A층 암호문으로 저장됩니다.</small></form>}
    {error&&<Notice tone="danger" title="달력 작업을 완료하지 못했습니다">{error}</Notice>}
    {(data?.warnings??[]).length>0&&<Notice tone="warning" title="반복 규칙을 읽지 못한 일정이 있습니다">{(data.warnings as string[]).join(' ')}</Notice>}
    <div className="calendar-layout"><section className="surface month-calendar"><header><div><button aria-label="이전 달" onClick={()=>setMonth(value=>new Date(value.getFullYear(),value.getMonth()-1,1))}><ChevronLeft/></button><h2>{month.getFullYear()}년 {month.getMonth()+1}월</h2><button aria-label="다음 달" onClick={()=>setMonth(value=>new Date(value.getFullYear(),value.getMonth()+1,1))}><ChevronRight/></button></div><button onClick={()=>{const today=new Date();setMonth(new Date(today.getFullYear(),today.getMonth(),1));setSelectedDay(dayKey(today))}}>오늘</button></header><div className="weekday-row">{['일','월','화','수','목','금','토'].map(day=><span key={day}>{day}</span>)}</div><div className="calendar-grid">{cells.map(date=>{const key=dayKey(date);const dayItems=byDay.get(key)??[];const today=key===dayKey(new Date());const inRange=Boolean(rangeSpan&&key>=rangeSpan.start&&key<=rangeSpan.end);return <button key={key} className={`${date.getMonth()!==month.getMonth()?'outside ':''}${today?'today ':''}${inRange?'in-range ':''}${selectedDay===key?'selected':''}`} onClick={()=>setSelectedDay(key)} onMouseDown={event=>{if(!event.shiftKey)return;event.preventDefault();dragFrom.current=key;setRange({start:key,end:key})}} onMouseEnter={()=>{if(dragFrom.current)setRange({start:dragFrom.current,end:key})}}><time>{date.getDate()}</time><div>{dayItems.slice(0,2).map(entry=><span key={entry.item.event_id} className={`${entry.item.priority} ${entry.item.source_type} bar-${entry.position}`}>{entry.position==='start'||entry.position==='single'?entry.item.title:' '}</span>)}{dayItems.length>2&&<small>+{dayItems.length-2}개 더</small>}</div></button>})}</div></section>
      <aside className="surface upcoming-agenda"><header><div><CalendarDays/><span><b>{selected.length?`${Number(selectedDay.slice(5,7))}월 ${Number(selectedDay.slice(8))}일 일정`:'다가오는 일정'}</b><small>{selected.length?`${selected.length}개 등록`:'앞으로 14일'}</small></span></div>{busy&&<RefreshCw className="spin"/>}</header><div>{visibleList.length?visibleList.map(item=><article key={item.event_id}><time className={item.priority}>{dDayLabel(item.starts_at)}</time><div><b>{item.title}</b><p><Clock/>{formatDate(item.starts_at)}{item.ends_at?` ~ ${formatShortDate(item.ends_at)}`:''} · {item.source_type==='case_deadline'?'사건 기한':item.source_type==='consultation'?'상담 일정':'직접 등록'}</p>{(item.location||item.address)&&<small className="agenda-place"><MapPin/>{item.location}{item.location&&item.address?' · ':''}{item.address}</small>}{item.memo&&<small>{item.memo}</small>}</div>{item.source_type==='manual'&&<div className="agenda-actions"><button aria-label={`${item.title} 일정 고치기`} onClick={()=>openEdit(item)}><FilePenLine/></button>{item.occurrence_date&&<button aria-label={`${item.title} 이 회차만 빼기`} onClick={()=>void cancel(item.event_id,'이 날 한 번만 빼시겠습니까? 나머지 반복은 그대로 남습니다.')}><CalendarOff/></button>}<button aria-label={`${item.title} 일정 취소`} onClick={()=>void cancel((item.master_event_id??item.event_id).split('@')[0],item.occurrence_date?'반복 일정을 통째로 취소하시겠습니까? 남은 회차가 모두 사라집니다.':'이 일정을 취소하시겠습니까? 기록은 감사 원장에 남습니다.')}><X/></button></div>}</article>):<p className="calendar-empty">선택한 날과 향후 14일에 일정이 없습니다.</p>}</div></aside></div></section>;
}

type InsightCase={archive_id:string;title:string;outcome?:string;decided_on?:string;body_part?:string;tenure_text?:string;occupation?:string;procedure_stage?:string;source_url?:string;why_lose?:string;why_win?:string};
type InsightIssue={code:string;count:number;share:number};
type ConsultationInsight={
  state:'ready'|'need_disease';reason?:string;
  matched?:{diseaseId:string;bodyPart:string|null;tenureText:string|null;relaxed:string[]};
  total?:number;outcomes?:{outcome:string;count:number}[];
  losing?:InsightIssue[];winning?:InsightIssue[];cases?:InsightCase[];
};

const insightStageLabels:Record<string,string>={jilbyung:'질병판정위원회',simsa:'공단 심사청구',jaesim:'산재재심사청구',court:'행정소송'};
const insightIssueLabels:Record<string,string>=Object.fromEntries(archiveIssueRules.map(rule=>[rule.code,rule.label]));
const insightIssueLabel=(code:string)=>{
  const verdict=code.endsWith('_YES')?'인정':code.endsWith('_NO')?'불인정':null;
  const base=verdict?insightIssueLabels[code.slice(0,-(verdict==='인정'?4:3))]:insightIssueLabels[code];
  return base?`${base}${verdict?` — ${verdict}`:''}`:code;
};
const insightIssueKey=(code:string)=>code.replace(/_(?:YES|NO)$/,'');

// 상담 중 옆에서 보는 판. 결론을 말해 주는 자리가 아니라
// 「비슷한 조건에서 무엇이 자주 문제됐고 그래서 지금 무엇을 물어야 하는가」를 보여 주는 자리다.
function ConsultationSidePanel({diseaseId,bodyPart,tenureText}:{diseaseId:string;bodyPart:string;tenureText:string}){
  const[data,setData]=useState<ConsultationInsight|null>(null);
  const[loading,setLoading]=useState(false);
  const[error,setError]=useState('');
  useEffect(()=>{
    let active=true;setLoading(true);setError('');
    const timer=setTimeout(()=>{
      requestApi<ConsultationInsight>('consultationInsight',{diseaseId,bodyPart,tenureText})
        .then(next=>{if(active)setData(next)})
        .catch(reason=>{if(active)setError((reason as Error).message)})
        .finally(()=>{if(active)setLoading(false)});
    },400); // 타이핑하는 동안 매 글자마다 15만 건을 훑지 않는다
    return()=>{active=false;clearTimeout(timer)};
  },[diseaseId,bodyPart,tenureText]);

  if(error)return <section className="consult-side"><header><h3>비슷한 조건의 과거 판단</h3></header><p className="consult-empty">지금은 과거 판단을 읽지 못했습니다. 상담은 그대로 이어서 진행하세요.<em>{error}</em></p></section>;
  if(!data||loading)return <section className="consult-side"><header><h3>비슷한 조건의 과거 판단</h3></header><p className="consult-empty">{loading?'찾는 중입니다…':'재해 유형을 고르면 표시됩니다.'}</p></section>;
  if(data.state!=='ready')return <section className="consult-side"><header><h3>비슷한 조건의 과거 판단</h3></header><p className="consult-empty">{data.reason}</p></section>;

  const total=Number(data.total??0);
  const outcomes=data.outcomes??[];
  const classified=outcomes.reduce((sum,row)=>sum+Number(row.count),0);
  const favorable=outcomes.filter(row=>['인정','취소','일부인정','일부취소'].includes(row.outcome)).reduce((sum,row)=>sum+Number(row.count),0);
  const relaxed=data.matched?.relaxed??[];

  return <section className="consult-side">
    <header>
      <h3>비슷한 조건의 과거 판단</h3>
      <span>{total.toLocaleString('ko-KR')}건</span>
    </header>
    <p className="consult-scope">
      {[diseaseLabels[data.matched?.diseaseId??'']??data.matched?.diseaseId,data.matched?.bodyPart,data.matched?.tenureText].filter(Boolean).join(' · ')||'재해 유형'}
      {relaxed.length>0&&<em> · 표본이 적어 {relaxed.join('·')} 조건은 풀었습니다</em>}
    </p>

    {classified>0&&<div className="consult-outcome">
      <div className="consult-outcome-bar" role="img" aria-label={`분류된 ${classified.toLocaleString('ko-KR')}건 중 유리한 결과 ${favorable.toLocaleString('ko-KR')}건`}>
        <i style={{width:`${Math.round((favorable/classified)*100)}%`}}/>
      </div>
      <dl className="consult-figures">{outcomes.slice(0,4).map(row=><div key={row.outcome}><dt>{row.outcome}</dt><dd>{Number(row.count).toLocaleString('ko-KR')}건</dd></div>)}
        {outcomes.length>4&&<div><dt>그 밖</dt><dd>{outcomes.slice(4).reduce((sum,row)=>sum+Number(row.count),0).toLocaleString('ko-KR')}건</dd></div>}</dl>
      <small>분류된 {classified.toLocaleString('ko-KR')}건의 과거 분포입니다. 이 사건의 승인 확률이 아닙니다.</small>
    </div>}

    {(data.losing??[]).length>0&&<div className="consult-issues">
      <h4>이 조건에서 자주 지는 칸</h4>
      {(data.losing??[]).map(issue=>{
        const guide=archiveIssueChecklist[insightIssueKey(issue.code)];
        return <article key={issue.code}>
          <header><strong>{insightIssueLabel(issue.code)}</strong><b>{issue.count.toLocaleString('ko-KR')}건</b></header>
          {guide&&<><p className="consult-ask">물어볼 것 · {guide.ask}</p><p className="consult-collect">받아 둘 것 · {guide.collect}</p></>}
        </article>;
      })}
    </div>}

    {(data.winning??[]).length>0&&<div className="consult-winning">
      <h4>인정된 사건이 갖춘 것</h4>
      <dl className="consult-figures">{(data.winning??[]).map(issue=><div key={issue.code}><dt>{insightIssueLabel(issue.code)}</dt><dd>{issue.count.toLocaleString('ko-KR')}건</dd></div>)}</dl>
    </div>}

    {(data.cases??[]).length>0&&<div className="consult-cases">
      <h4>참고 사례</h4>
      {(data.cases??[]).map(item=><article key={item.archive_id}>
        <header><span>{insightStageLabels[item.procedure_stage??'']??item.procedure_stage??'판단'}</span><b>{item.outcome??'미분류'}</b></header>
        <strong>{item.title}</strong>
        <small>{[item.body_part,item.tenure_text,item.occupation].filter(Boolean).join(' · ')||'조건 미기록'}</small>
        {(item.why_lose||item.why_win)&&<p>{item.why_lose||item.why_win}</p>}
        {item.source_url&&<button type="button" onClick={()=>openHttps(item.source_url)}><ExternalLink/>원문</button>}
      </article>)}
    </div>}
  </section>;
}

export function IntegratedEngagement({inquiry,role,onDone,onBack}:{inquiry:Inquiry;role:Role;onDone:()=>void;onBack:()=>void}){
  const note=inquiry.consultation_note??'';const inferredDisease=inquiry.disease_hint??inferDisease(note);const[phone,setPhone]=useState(visiblePhone(inquiry).includes('*')?'':visiblePhone(inquiry));const[rrn,setRrn]=useState('');const[fee,setFee]=useState({retainer:'',vatOnRetainer:'excluded',contingency:'',vatOnContingency:'excluded',note:''});const[saving,setSaving]=useState(false);const[error,setError]=useState('');
  const readMoney=(value:string)=>{const amount=Number(value.replace(/[,\s]/g,''));return value.trim()&&Number.isFinite(amount)&&amount>=0?amount:undefined};
  const feePreview=feeSummary({retainer:readMoney(fee.retainer),vatOnRetainer:fee.vatOnRetainer as 'included'|'excluded',contingency:readMoney(fee.contingency),vatOnContingency:fee.vatOnContingency as 'included'|'excluded'});
  // 옆 판이 지금 입력한 조건을 따라가야 한다. 다 적고 저장한 뒤에 보여 주면 늦다.
  const[disease,setDisease]=useState(inferredDisease);const[bodyPartInput,setBodyPartInput]=useState(inferBodyPart(note));const[workPeriodInput,setWorkPeriodInput]=useState(inferWorkPeriod(note));
  const submit=async(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();const fd=new FormData(event.currentTarget);setSaving(true);setError('');try{
    const converted=await requestApi<{customerId:string;caseId:string}>('convertInquiry',{id:inquiry.inquiry_id,idempotencyKey:crypto.randomUUID(),body:{contractConfirmed:true,privacyNoticeConfirmed:true,sensitiveDataBasisConfirmed:true,legalName:fd.get('name'),phone,ageBand:fd.get('ageBand'),residenceRegion:fd.get('region')||undefined,occupation:fd.get('occupation')||undefined,workplace:fd.get('workplace')||undefined,caseTitle:fd.get('title'),diseaseId:fd.get('disease'),caseFacts:{bodyPart:fd.get('bodyPart')||undefined,workPeriod:fd.get('workPeriod')||undefined,incidentOutline:fd.get('outline')||undefined},fee:{retainer:fd.get('retainer')||undefined,vatOnRetainer:fd.get('vatOnRetainer')||undefined,contingency:fd.get('contingency')||undefined,vatOnContingency:fd.get('vatOnContingency')||undefined,note:fd.get('feeNote')||undefined}}});
    if(role==='owner'){
      const protectedValues={rrn:rrn.replace(/\D/g,''),address:String(fd.get('address')??''),bank:String(fd.get('bank')??''),accountNumber:String(fd.get('accountNumber')??'')};
      if(Object.values(protectedValues).some(Boolean)){if(!window.chiyu)throw new Error('보호정보 저장은 설치형 프로그램에서만 사용할 수 있습니다.');const envelope=await window.chiyu.sealSensitive(protectedValues);await requestApi('saveVaultRecord',{idempotencyKey:crypto.randomUUID(),body:{subjectType:'customer',subjectId:converted.customerId,schemaId:'customer.protected-identity',schemaVersion:1,envelope}});}
    }
    onDone();
  }catch(e){setError((e as Error).message)}finally{setSaving(false)}};
  return <><header className="page-title"><div><button className="back-button" onClick={onBack}>← 상담 기록</button><h1>착수 고객·사건 입력</h1><p>문의에서 받은 내용을 이어받아 정식 고객과 첫 사건을 바로 생성합니다.</p></div></header>
    <div className="engagement-shell compact"><aside className="engagement-context"><span>문의에서 자동 연결</span><h2>{visibleName(inquiry)}</h2><b>{visiblePhone(inquiry)}</b><div className="engagement-dates"><div><small>약정일자</small><strong>{formatShortDate(inquiry.created_at)}</strong></div><ArrowRight/><div><small>접수일자</small><strong>{formatShortDate(new Date().toISOString())}</strong></div></div><dl><dt>문의 유형</dt><dd>{diseaseLabels[inferredDisease]}</dd><dt>유입</dt><dd>{inquiry.source}</dd><dt>담당</dt><dd>{inquiry.owner??'미배정'}</dd></dl>{note&&<blockquote>{note}</blockquote>}<small className="prefill-note">상담 메모를 사건 개요·신체 부위·업무기간 후보에 반영했습니다. 저장 전 확인해 주세요.</small>
      <ConsultationSidePanel diseaseId={disease} bodyPart={bodyPartInput} tenureText={workPeriodInput}/></aside>
    <form className="surface engagement-editor dense" onSubmit={submit}><div className="engagement-editor-head"><div><span>정식 접수 정보</span><h2>고객과 첫 사건</h2><p>지금 필요한 항목을 한 화면에서 입력합니다. 추가정보는 접어 두었습니다.</p></div><div><b>약정 {localDateValue(inquiry.created_at)}</b><ArrowRight/><b>접수 {localDateValue()}</b></div></div>
      <section className="dense-form-section"><header><h3>고객 기본정보</h3><small>A층 암호화 원장</small></header><div className="field-grid engagement-fields"><label><span>법적 이름 *</span><input name="name" required defaultValue={visibleName(inquiry)}/></label><label><span>연락처 *</span><input name="phone" required inputMode="numeric" maxLength={13} value={phone} onChange={e=>setPhone(formatKoreanMobile(e.target.value))} placeholder="010-0000-0000"/><small>숫자만 입력하면 하이픈이 자동 적용됩니다.</small></label><label><span>연령대 *</span><select name="ageBand" required defaultValue="미확인"><option>미확인</option><option>20대 이하</option><option>30대</option><option>40대</option><option>50대</option><option>60대</option><option>70대 이상</option></select></label><label><span>현재 직종</span><input name="occupation" defaultValue={inquiry.occupation_hint??''} placeholder="예: 용접공"/></label></div><details className="compact-details"><summary><span>고객 추가정보</span><small>거주 지역·사업장</small></summary><div className="field-grid engagement-fields"><label><span>거주 지역(시·군·구)</span><input name="region" placeholder="예: 구로구"/></label><label><span>사업장명</span><input name="workplace"/></label></div></details></section>
      <section className="dense-form-section"><header><h3>첫 사건 정보</h3><small>상담 메모 자동 채움</small></header><div className="field-grid engagement-fields"><label><span>사건 유형 *</span><select name="disease" value={disease} onChange={e=>setDisease(e.target.value)}>{Object.entries(diseaseLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label><label className="span-2"><span>사건 이름 *</span><input name="title" required key={disease} defaultValue={`${visibleName(inquiry)} · ${diseaseLabels[disease]} 초기 검토`}/></label><label><span>불편·재해 부위</span><input name="bodyPart" value={bodyPartInput} onChange={e=>setBodyPartInput(e.target.value)} placeholder="예: 양측 어깨"/></label><label><span>해당 업무 기간</span><input name="workPeriod" value={workPeriodInput} onChange={e=>setWorkPeriodInput(e.target.value)} placeholder="예: 12년"/></label><label className="span-3"><span>초기 사고·노출 개요</span><textarea name="outline" rows={3} defaultValue={note} placeholder="처음 확인한 업무 사실을 기록합니다."/></label></div></section>
      <section className="dense-form-section"><header><h3>약정 정보</h3><small>부가세 별도·포함을 항목마다 고릅니다</small></header><div className="field-grid engagement-fields"><label><span>착수금</span><input name="retainer" inputMode="numeric" placeholder="예: 1,000,000" value={fee.retainer} onChange={event=>setFee(current=>({...current,retainer:event.target.value}))}/></label><label><span>착수금 부가세</span><select name="vatOnRetainer" value={fee.vatOnRetainer} onChange={event=>setFee(current=>({...current,vatOnRetainer:event.target.value}))}><option value="excluded">별도(10% 추가)</option><option value="included">포함</option></select></label><label><span>성공보수</span><input name="contingency" inputMode="numeric" placeholder="예: 3,000,000" value={fee.contingency} onChange={event=>setFee(current=>({...current,contingency:event.target.value}))}/></label><label><span>성공보수 부가세</span><select name="vatOnContingency" value={fee.vatOnContingency} onChange={event=>setFee(current=>({...current,vatOnContingency:event.target.value}))}><option value="excluded">별도(10% 추가)</option><option value="included">포함</option></select></label><label className="span-2"><span>약정 메모</span><input name="feeNote" value={fee.note} onChange={event=>setFee(current=>({...current,note:event.target.value}))} placeholder="예: 성공보수는 승인 보상금의 10%"/></label></div>{feePreview.length?<ul className="fee-hint">{feePreview.map(line=><li key={line}>{line}</li>)}</ul>:<p className="fee-hint muted">금액을 넣으면 부가세를 더한 합계를 여기서 확인합니다.</p>}</section>
      {role==='owner'?<details className="protected-box compact-details"><summary><LockKeyhole/><span><b>운영자 보호정보</b><small>주민번호·상세주소·계좌가 필요할 때만 입력</small></span><em>B1</em></summary><div className="field-grid engagement-fields"><label><span>주민등록번호</span><input value={rrn} onChange={e=>setRrn(formatRrn(e.target.value))} maxLength={14} inputMode="numeric" placeholder="000000-0000000"/></label><label><span>상세 주소</span><input name="address" placeholder="필요한 경우에만 입력"/></label><label><span>은행</span><input name="bank" placeholder="보험급여 수령용"/></label><label><span>계좌번호</span><input name="accountNumber" inputMode="numeric" placeholder="숫자와 하이픈"/></label></div></details>:<div className="locked-inline"><LockKeyhole/><div><b>운영자 보호정보는 잠겨 있습니다.</b><p>일반 사용자 계정에서는 주민번호·상세주소·계좌 입력에 운영자 비밀키가 필요합니다.</p></div></div>}
      {error&&<Notice tone="danger" title="저장하지 못했습니다">{error}</Notice>}<div className="form-footer sticky-submit"><Button kind="quiet" onClick={onBack}>나중에 계속</Button><Button type="submit" disabled={saving} icon={<ArrowRight/>}>{saving?'암호화 저장 중':'접수 완료·고객 사건 생성'}</Button></div></form></div></>;
}

function DynamicForm({caseId,form,submission,onSaved}:{caseId:string;form:any;submission:any;onSaved:()=>void}){
  const fields=(form.definition.fields as FormField[]).filter(field=>field.sensitivityTier!=='B1'&&field.sensitivityTier!=='B2');
  const groups=[...new Set(fields.map(field=>field.group??'기타'))];const initial=submission?.values??{};const[values,setValues]=useState<Record<string,unknown>>(initial);const[saving,setSaving]=useState(false);const[message,setMessage]=useState('');const[messageTone,setMessageTone]=useState<'success'|'warning'|'danger'>('success');const[openGroups,setOpenGroups]=useState<Set<string>>(()=>new Set(groups.slice(0,1)));
  const input=(field:FormField)=>{const value=values[field.fieldKey]??'';const update=(next:unknown)=>setValues(current=>({...current,[field.fieldKey]:next}));if(field.type==='long_text')return<textarea rows={Number((field as FormField&{rows?:number}).rows??3)} value={String(value)} onChange={e=>update(e.target.value)} placeholder={field.placeholder}/>;if(field.type==='boolean')return<label className="boolean-field"><input type="checkbox" checked={Boolean(value)} onChange={e=>update(e.target.checked)}/><span>해당함</span></label>;if(field.options?.length)return<select value={String(value)} onChange={e=>update(e.target.value)}><option value="">선택 안 함</option>{field.options.map(option=><option key={option}>{option}</option>)}</select>;return<input type={field.type==='date'?'date':field.type==='integer'||field.type==='money'?'number':'text'} value={String(value)} onChange={e=>update(field.type==='integer'||field.type==='money'?Number(e.target.value):e.target.value)} placeholder={field.placeholder}/>};
  const save=async()=>{setSaving(true);setMessage('');try{const result=await requestApi<{archiveProjection?:{status:string;message:string}}>('saveFormSubmission',{id:caseId,idempotencyKey:crypto.randomUUID(),body:{schemaId:form.schema_id,schemaVersion:form.version,values}});const projection=result.archiveProjection;setMessageTone(projection?.status==='blocked_pii'?'warning':'success');setMessage(projection?.message??'사건 양식의 새 버전을 원장에 저장했습니다.');onSaved()}catch(e){setMessageTone('danger');setMessage((e as Error).message)}finally{setSaving(false)}};
  return <section className="surface case-form compact"><div className="section-head"><div><h2>{form.title}</h2><p>{form.definition.sourceSheet} 기준 v{form.version} · 마지막 저장 {formatDate(submission?.created_at)}</p></div><Button disabled={saving} onClick={save} icon={<Check/>}>{saving?'저장 중':'진행정보 저장'}</Button></div>{message&&<Notice tone={messageTone} title={messageTone==='danger'?'저장 실패':messageTone==='warning'?'진행정보만 저장됨':'저장 완료'}>{message}</Notice>}<div className="form-groups compact">{groups.map(group=>{const groupFields=fields.filter(field=>(field.group??'기타')===group);const completed=groupFields.filter(field=>{const value=values[field.fieldKey];return value!==undefined&&value!==null&&value!==''}).length;const archiveGroup=group==='판단 아카이브 기록';return <details key={group} className={archiveGroup?'archive-linked-form-group':''} open={openGroups.has(group)} onToggle={event=>{const isOpen=event.currentTarget.open;setOpenGroups(current=>{const next=new Set(current);if(isOpen)next.add(group);else next.delete(group);return next})}}><summary><span>{group}{archiveGroup&&<em>자체 아카이브 연결</em>}</span><small>{completed} / {groupFields.length} 입력</small><ChevronRight/></summary><div className="field-grid compact-case-fields case-form-grid">{archiveGroup&&<div className="archive-form-guidance span-3"><Database/><div><b>별도 카드를 만들지 않습니다.</b><p>이 사건의 최종 결과와 비식별 판단 근거를 입력해 저장하면 자체 아카이브 검수 기록이 자동으로 생성·갱신됩니다.</p></div></div>}{groupFields.map(field=><label key={field.fieldKey} className={`field-w${Math.min(4,Math.max(1,Number((field as FormField&{width?:number}).width ?? (field.type==='long_text'?4:1))))}`}><span>{field.label}{field.requiredAt!=='never'?' *':''}</span>{input(field)}{field.sourceHeader&&<small>기존 엑셀 열: {field.sourceHeader}</small>}</label>)}</div></details>})}</div></section>;
}

function ProtectedCustomer({customerId,role}:{customerId:string;role:Role}){
  const[values,setValues]=useState({rrn:'',address:'',bank:'',accountNumber:''});const[busy,setBusy]=useState(false);const[message,setMessage]=useState('');const[loaded,setLoaded]=useState(false);
  const load=async()=>{if(role!=='owner')return;if(!window.chiyu){setMessage('설치형 프로그램에서만 보호정보를 열 수 있습니다.');return}setBusy(true);setMessage('');try{const result=await requestApi<any>('vaultRecord',{subjectType:'customer',subjectId:customerId});const item=result.items.find((record:any)=>record.schema_id==='customer.protected-identity');if(!item){setLoaded(true);setMessage('저장된 보호정보가 없습니다.');return}setValues(await window.chiyu.openSensitive(item.envelope) as typeof values);setLoaded(true);setMessage('이 노트북의 운영자 키로 자동 복호화했습니다.')}catch(e){setMessage((e as Error).message)}finally{setBusy(false)}};
  useEffect(()=>{setLoaded(false);setMessage('');setValues({rrn:'',address:'',bank:'',accountNumber:''});if(role==='owner')void load()},[customerId,role]);
  const save=async()=>{if(!window.chiyu)return;setBusy(true);setMessage('');try{const envelope=await window.chiyu.sealSensitive(values);await requestApi('saveVaultRecord',{idempotencyKey:crypto.randomUUID(),body:{subjectType:'customer',subjectId:customerId,schemaId:'customer.protected-identity',schemaVersion:1,envelope}});setMessage('보호정보 새 버전을 봉인해 서버에 저장했습니다.');setLoaded(true)}catch(e){setMessage((e as Error).message)}finally{setBusy(false)}};
  if(role!=='owner')return <section className="surface protected-customer locked"><div className="protected-lock-state"><LockKeyhole/><div><h2>운영자 보호정보</h2><p>일반 사용자 계정에서는 잠겨 있습니다. 주민번호·상세주소·계좌를 열려면 운영자 비밀키가 필요합니다.</p></div><span>B1 잠김</span></div></section>;
  return <section className="surface protected-customer"><div className="section-head"><div><h2>운영자 보호정보</h2><p>운영자 계정에서는 이 노트북의 비밀키로 자동으로 엽니다.</p></div>{busy?<span className="vault-auto-state"><RefreshCw className="spin"/>자동 복호화 중</span>:<span className="vault-auto-state"><KeyRound/>운영자 자동 열림</span>}</div>{loaded&&<div className="field-grid compact-case-fields"><label><span>주민등록번호</span><input value={formatRrn(values.rrn)} onChange={e=>setValues(v=>({...v,rrn:e.target.value.replace(/\D/g,'').slice(0,13)}))}/></label><label><span>상세 주소</span><input value={values.address} onChange={e=>setValues(v=>({...v,address:e.target.value}))}/></label><label><span>은행</span><input value={values.bank} onChange={e=>setValues(v=>({...v,bank:e.target.value}))}/></label><label><span>계좌번호</span><input value={values.accountNumber} onChange={e=>setValues(v=>({...v,accountNumber:e.target.value}))}/></label><div className="span-3 form-footer"><Button disabled={busy} onClick={save} icon={<LockKeyhole/>}>암호화 새 버전 저장</Button></div></div>}{message&&<p className="vault-message" role="status">{message}</p>}{!loaded&&message&&<Button kind="secondary" disabled={busy} onClick={load} icon={<RefreshCw/>}>다시 열기</Button>}</section>;
}

function CaseEditPanel({data,onCancel,onSaved}:{data:any;onCancel:()=>void;onSaved:()=>void|Promise<void>}){
  const[phone,setPhone]=useState(visiblePhone(data));const[diseaseId,setDiseaseId]=useState<string>(data.disease_id);const[stage,setStage]=useState<string>(data.stage);const[busy,setBusy]=useState(false);const[error,setError]=useState('');
  const submit=async(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();setBusy(true);setError('');const form=new FormData(event.currentTarget);const dueAt=String(form.get('dueAt')??'');try{await requestApi('updateCase',{id:data.case_id,body:{legalName:String(form.get('legalName')),phone,ageBand:String(form.get('ageBand')),residenceRegion:String(form.get('residenceRegion')??''),occupation:String(form.get('occupation')??''),workplace:String(form.get('workplace')??''),title:String(form.get('title')),diseaseId,stage,nextAction:String(form.get('nextAction')??''),dueAt:dueAt?new Date(dueAt).toISOString():null,caseFacts:{bodyPart:String(form.get('bodyPart')??''),workPeriod:String(form.get('workPeriod')??''),incidentOutline:String(form.get('incidentOutline')??''),comwelBranch:String(form.get('comwelBranch')??''),comwelOfficer:String(form.get('comwelOfficer')??'')},fee:{retainer:String(form.get('retainer')??''),vatOnRetainer:String(form.get('vatOnRetainer')??''),contingency:String(form.get('contingency')??''),vatOnContingency:String(form.get('vatOnContingency')??''),note:String(form.get('feeNote')??'')}}});await onSaved()}catch(e){setError((e as Error).message)}finally{setBusy(false)}};
  return <form className="surface record-edit-form case-record-editor" onSubmit={submit}><div className="section-head"><div><h2>고객·사건 기록 수정</h2><p>고객 기본정보와 사건 진행정보를 한 번에 수정합니다.</p></div><span className="ledger-label">A층 암호화</span></div><div className="field-grid"><label><span>고객 이름 *</span><input name="legalName" required defaultValue={visibleName(data)}/></label><label><span>연락처 *</span><input name="phone" required inputMode="numeric" maxLength={13} value={phone} onChange={event=>setPhone(formatKoreanMobile(event.target.value))}/></label><label><span>연령대 *</span><select name="ageBand" required defaultValue={data.age_band??'미확인'}><option>미확인</option><option>20대 이하</option><option>30대</option><option>40대</option><option>50대</option><option>60대</option><option>70대 이상</option></select></label><label><span>거주 지역</span><input name="residenceRegion" defaultValue={data.residence_region??''}/></label><label><span>직종</span><input name="occupation" defaultValue={data.occupation??''}/></label><label><span>사업장</span><input name="workplace" defaultValue={data.workplace??''}/></label><label className="span-2"><span>사건 이름 *</span><input name="title" required defaultValue={data.title}/></label><label><span>재해 유형 *</span><select name="diseaseId" value={diseaseId} onChange={event=>{const next=event.target.value;setDiseaseId(next);if(!caseProcessFor(next).stages.includes(stage))setStage(caseProcessFor(next).stages[0]!)}}>{Object.entries(diseaseLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label><label><span>진행 단계 *</span><select name="stage" required value={stage} onChange={event=>setStage(event.target.value)}>{[...new Set([...caseProcessFor(diseaseId).stages,data.stage])].map(item=><option key={item} value={item}>{item}</option>)}</select><small className="field-help">{caseProcessFor(diseaseId).label} 진행표</small></label><label className="span-2"><span>다음 행동</span><input name="nextAction" defaultValue={data.next_action??''}/></label><label><span>업무 기한</span><input name="dueAt" type="datetime-local" defaultValue={localDateTimeValue(data.due_at)}/></label><label><span>불편·재해 부위</span><input name="bodyPart" defaultValue={data.facts?.bodyPart??''}/></label><label><span>해당 업무 기간</span><input name="workPeriod" defaultValue={data.facts?.workPeriod??''}/></label><label><span>근로복지공단 관할</span><input name="comwelBranch" list="comwel-branch-list" defaultValue={data.facts?.comwelBranch??''} placeholder="예: 서울관악지사"/><datalist id="comwel-branch-list">{comwelBranches.map(item=><option key={item} value={item}/>)}</datalist></label><label><span>공단 담당자</span><input name="comwelOfficer" defaultValue={data.facts?.comwelOfficer??''} placeholder="예: 김주무관 02-0000-0000"/></label><label><span>착수금</span><input name="retainer" inputMode="numeric" defaultValue={data.fee?.retainer??''} placeholder="예: 1,000,000"/></label><label><span>착수금 부가세</span><select name="vatOnRetainer" defaultValue={data.fee?.vatOnRetainer??'excluded'}><option value="excluded">별도(10% 추가)</option><option value="included">포함</option></select></label><label><span>성공보수</span><input name="contingency" inputMode="numeric" defaultValue={data.fee?.contingency??''} placeholder="예: 3,000,000"/></label><label><span>성공보수 부가세</span><select name="vatOnContingency" defaultValue={data.fee?.vatOnContingency??'excluded'}><option value="excluded">별도(10% 추가)</option><option value="included">포함</option></select></label><label className="span-2"><span>약정 메모</span><input name="feeNote" defaultValue={data.fee?.note??''} placeholder="예: 성공보수는 승인 보상금의 10%"/></label><label className="span-3"><span>초기 사고·노출 개요</span><textarea name="incidentOutline" rows={4} defaultValue={data.facts?.incidentOutline??''}/></label></div>{Number(data.customer_case_count)>1&&<p className="record-edit-note">이름·연락처·직종 등 고객 정보는 연결된 {data.customer_case_count}개 사건에 함께 반영됩니다.</p>}{error&&<Notice tone="danger" title="수정하지 못했습니다">{error}</Notice>}<div className="form-footer"><Button kind="quiet" disabled={busy} onClick={onCancel}>취소</Button><Button type="submit" disabled={busy} icon={busy?<RefreshCw className="spin"/>:<Check/>}>{busy?'저장 중':'수정 내용 저장'}</Button></div></form>;
}



// 서식 자동 작성.

//

// 재해자 보호정보(주민번호·주소)와 대리인 정보는 둘 다 A층 봉인 자료다. 화면에 띄우는 순간

// 평문이 되므로 운영자 계정에서만 연다. 만드는 것은 파일이 아니라 「복사해 옮겨 적을 글」이다.

const EMPTY_AGENT:AgentInput={name:'',phone:'',rrn:'',address:'',officeName:'',officePhone:'',officeFax:''};



function CaseDocuments({data,role}:{data:any;role:Role}){

  const[agent,setAgent]=useState<AgentInput>(EMPTY_AGENT);

  const[victim,setVictim]=useState({rrn:'',address:''});

  const[loaded,setLoaded]=useState(false);const[busy,setBusy]=useState(false);const[message,setMessage]=useState('');

  const[agentOpen,setAgentOpen]=useState(false);const[copied,setCopied]=useState('');const[settings,setSettings]=useState<DocumentSettings>({});
  // 인쇄 전 미리보기(2026-09-11). Windows 인쇄 창은 미리보기를 못 보여 줘서, 앱 안에서 먼저 A4 로 보여 준다
  const[preview,setPreview]=useState<FilledDocument[]|null>(null);
  useEffect(()=>{if(!preview)return;const onKey=(event:globalThis.KeyboardEvent)=>{if(event.key==='Escape')setPreview(null)};window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey)},[preview]);

  const load=async()=>{

    if(role!=='owner'||!window.chiyu)return;

    setBusy(true);setMessage('');

    try{

      const customer=await requestApi<any>('vaultRecord',{subjectType:'customer',subjectId:data.customer_id});

      const identity=customer.items.find((row:any)=>row.schema_id==='customer.protected-identity');

      if(identity){const opened=await window.chiyu.openSensitive(identity.envelope) as {rrn?:string;address?:string};setVictim({rrn:opened.rrn??'',address:opened.address??''})}

      const office=await requestApi<any>('vaultRecord',{subjectType:'office',subjectId:'default'});

      const stored=office.items.find((row:any)=>row.schema_id==='office.agent-identity');

      if(stored)setAgent({...EMPTY_AGENT,...await window.chiyu.openSensitive(stored.envelope) as AgentInput});

      else setAgentOpen(true);

      setLoaded(true);

    }catch(e){setMessage((e as Error).message)}finally{setBusy(false)}

  };

  useEffect(()=>{setLoaded(false);setVictim({rrn:'',address:''});setMessage('');void load()},[data.case_id,role]);
  // 사무소가 설정에서 고친 서식 문구·숨긴 칸과 새로 만든 서식을 함께 읽는다.
  useEffect(()=>{let alive=true;requestApi<{settings:DocumentSettings}>('documentSettings').then(result=>{if(alive)setSettings(result.settings??{})}).catch(()=>{});return()=>{alive=false}},[]);

  const saveAgent=async()=>{

    if(!window.chiyu)return;setBusy(true);setMessage('');

    try{

      const envelope=await window.chiyu.sealSensitive(agent);

      await requestApi('saveVaultRecord',{idempotencyKey:crypto.randomUUID(),body:{subjectType:'office',subjectId:'default',schemaId:'office.agent-identity',schemaVersion:1,envelope}});

      setMessage('대리인 정보를 봉인해 저장했습니다. 다음 사건에서도 그대로 씁니다.');setAgentOpen(false);

    }catch(e){setMessage((e as Error).message)}finally{setBusy(false)}

  };

  const copy=async(document:FilledDocument)=>{

    try{await navigator.clipboard.writeText(documentAsText(document));setCopied(document.id);setTimeout(()=>setCopied(''),2000)}

    catch{setMessage('복사하지 못했습니다. 글을 직접 끌어서 복사해 주세요.')}

  };

  const sheetFor=(list:FilledDocument[])=>documentSheetHtml(list,{caseTitle:data.title});
  const savePdf=async(list:FilledDocument[],name:string)=>{if(!window.chiyu)return;setBusy(true);setMessage('');try{const result=await window.chiyu.saveDocumentPdf(sheetFor(list),name);setMessage(`PDF 로 저장했습니다 — ${result.path}`)}catch(e){setMessage((e as Error).message)}finally{setBusy(false)}};
  const printSheets=async(list:FilledDocument[])=>{if(!window.chiyu)return;setBusy(true);setMessage('');try{const result=await window.chiyu.printDocument(sheetFor(list));setMessage(result.printed?'인쇄를 보냈습니다. 복합기에서 확인해 주세요.':`인쇄하지 못했습니다 — ${result.reason??'알 수 없는 이유'}`)}catch(e){setMessage((e as Error).message)}finally{setBusy(false)}};
  const nameFor=(list:FilledDocument[])=>list.length===1?`${data.title} · ${list[0]!.title}`:`${data.title} · 관청 서식 ${list.length}종`;
  // 한글(HWPX) 파일. 인쇄 미리보기와 같은 순서·같은 값으로 짠다
  const saveHwp=async(list:FilledDocument[])=>{if(!window.chiyu)return;setBusy(true);setMessage('');try{const name=nameFor(list);const result=await window.chiyu.saveBase64({filename:`${name}.hwpx`,base64:bytesToBase64(buildHwpx(name,filledDocumentsToBlocks(list,data.title)))});setMessage(result.saved?`한글(HWP) 파일로 저장했습니다 — ${result.path}`:'저장을 취소했습니다.')}catch(e){setMessage((e as Error).message)}finally{setBusy(false)}};
  if(role!=='owner')return <section className="surface case-documents locked"><div className="protected-lock-state"><LockKeyhole/><div><h2>서류 자동 작성</h2><p>주민등록번호가 들어가는 서식이라 운영자 계정에서만 엽니다.</p></div><span>B1 잠김</span></div></section>;

  const documents=loaded?fillCaseDocuments({victim:{name:visibleName(data),phone:visiblePhone(data),rrn:victim.rrn,address:victim.address},agent,comwelBranch:String(data.facts?.comwelBranch??'')},settings):[];

  const agentField=(key:keyof AgentInput,label:string,placeholder:string)=><label key={key}><span>{label}</span><input value={agent[key]} onChange={event=>setAgent(current=>({...current,[key]:event.target.value}))} placeholder={placeholder}/></label>;

  return <section className="surface case-documents">

    <div className="section-head"><div><h2>서류 자동 작성</h2><p>사건에 입력된 내용으로 관청 서식을 채웁니다. 빈칸은 어디를 더 채워야 하는지 알려 줍니다.</p></div>

      <div className="document-actions"><Button kind="secondary" disabled={busy||!documents.length} onClick={()=>setPreview(documents)} icon={<Printer/>}>전부 인쇄</Button><Button kind="secondary" disabled={busy||!documents.length} onClick={()=>void savePdf(documents,`${data.title} · 관청 서식 ${documents.length}종`)} icon={<FileDown/>}>전부 PDF</Button><Button kind="secondary" disabled={busy||!documents.length} onClick={()=>void saveHwp(documents)} icon={<FileText/>}>전부 HWP</Button><Button kind="secondary" disabled={busy} onClick={()=>setAgentOpen(value=>!value)} icon={<KeyRound/>}>{agentOpen?'대리인 정보 닫기':'대리인 정보'}</Button></div></div>

    {agentOpen&&<div className="agent-identity"><p>사무소 고정값입니다. 한 번 저장하면 모든 사건에서 그대로 씁니다. 봉인해 저장합니다.</p>

      <div className="field-grid compact-case-fields">{[agentField('name','공인노무사 성명','예: 홍길동'),agentField('rrn','주민등록번호','000000-0000000'),agentField('phone','휴대전화','010-0000-0000'),agentField('address','사무소 주소','예: 서울 구로구 …'),agentField('officeName','사무소명','예: 노동법률사무소 ○○'),agentField('officePhone','사무소 전화','02-000-0000'),agentField('officeFax','팩스','0303-000-0000')]}</div>

      <div className="form-footer"><Button disabled={busy} onClick={()=>void saveAgent()} icon={<LockKeyhole/>}>대리인 정보 저장</Button></div></div>}

    {message&&<p className="vault-message" role="status">{message}</p>}
    {preview&&createPortal(<div className="print-preview" role="dialog" aria-modal="true" aria-label="서식 미리보기">
      <div className="print-preview-bar"><div><b>{preview.length===1?preview[0]!.title:`관청 서식 ${preview.length}종`}</b><small>인쇄하기 전에 칸과 값을 확인하세요. A4 흑백으로 나갑니다. Esc 로 닫습니다.</small></div>
        <div className="print-preview-actions"><Button disabled={busy} onClick={()=>void printSheets(preview)} icon={<Printer/>}>인쇄</Button><Button kind="secondary" disabled={busy} onClick={()=>void savePdf(preview,nameFor(preview))} icon={<FileDown/>}>PDF 저장</Button><Button kind="secondary" disabled={busy} onClick={()=>void saveHwp(preview)} icon={<FileText/>}>HWP 저장</Button><Button kind="secondary" onClick={()=>setPreview(null)} icon={<X/>}>닫기</Button></div></div>
      {message&&<p className="print-preview-message" role="status">{message}</p>}
      <iframe className="print-preview-sheet" title="서식 미리보기" sandbox="" srcDoc={sheetFor(preview)}/>
    </div>,document.body)}

    {busy&&!loaded?<Busy label="보호정보를 여는 중"/>:documents.map(document=><article key={document.id} className="filled-document">

      <header><div><h3>{document.title}</h3><small>{document.formNumber}</small></div>

        <div className="document-actions"><Button kind="secondary" disabled={busy} onClick={()=>setPreview([document])} icon={<Printer/>}>인쇄</Button><Button kind="secondary" disabled={busy} onClick={()=>void savePdf([document],`${data.title} · ${document.title}`)} icon={<FileDown/>}>PDF</Button><Button kind="secondary" disabled={busy} onClick={()=>void saveHwp([document])} icon={<FileText/>}>HWP</Button><Button kind={copied===document.id?'primary':'secondary'} onClick={()=>void copy(document)} icon={copied===document.id?<Check/>:<Copy/>}>{copied===document.id?'복사했습니다':'복사'}</Button></div></header>

      {document.missing.length>0&&<p className="document-missing"><AlertTriangle/>아직 비어 있는 칸: {document.missing.join(' · ')}</p>}

      {document.sections.map(section=><div className="document-section" key={section.heading}><b>{section.heading}</b><dl>{section.fields.map(item=><div key={item.label} className={item.missing?'missing':''}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl></div>)}

      <footer>{document.submitTo}</footer>

    </article>)}

  </section>;

}



export function IntegratedCaseDetail({id,onBack,onDeleted,role}:{id:string;onBack:()=>void;onDeleted:()=>void;role:Role}){
  const[data,setData]=useState<any>(null);const[error,setError]=useState('');const[editing,setEditing]=useState(false);const[deleteOpen,setDeleteOpen]=useState(false);const[deleteBusy,setDeleteBusy]=useState(false);const[deleteError,setDeleteError]=useState('');
  const load=async()=>{setError('');try{setData(await requestApi('caseDetail',{id}))}catch(e){setError((e as Error).message)}};
  useEffect(()=>{setData(null);setError('');void load()},[id]);
  if(!data&&!error)return<Busy label="고객 정보를 불러오는 중"/>;if(error&&!data)return<Notice tone="danger" title="사건을 불러오지 못했습니다">{error}</Notice>;
  // 키는 로컬 금고가 저장하는 이름 그대로다(localVault PrivateCase.facts). 서버판 snake_case와 섞지 않는다.
  const factLabels:Record<string,string>={bodyPart:'불편·재해 부위',workPeriod:'해당 업무 기간',incidentOutline:'초기 사고·노출 개요',comwelBranch:'근로복지공단 관할',comwelOfficer:'공단 담당자'};
  const remove=async(reason:string)=>{setDeleteBusy(true);setDeleteError('');try{await requestApi('deleteCase',{id,body:{reason}});onDeleted()}catch(e){setDeleteError((e as Error).message)}finally{setDeleteBusy(false)}};
  const process=caseProcessFor(String(data.disease_id));const stageAt=caseStageIndex(String(data.disease_id),String(data.stage??''));
  const facts=Object.entries(data.facts??{}).filter(([,value])=>value);return <><header className="page-title"><div><button className="back-button" onClick={onBack}>← 사건 목록</button><h1>{data.title}</h1><p>{visibleName(data)} · {visiblePhone(data)} · 담당 {data.owner}</p></div><div className="record-edit-actions"><span className="status success">{data.stage}</span>{!data.pii_masked&&!editing&&<Button kind="secondary" onClick={()=>setEditing(true)} icon={<FilePenLine/>}>수정</Button>}{role==='owner'&&<Button kind="danger" onClick={()=>{setDeleteError('');setDeleteOpen(true)}} icon={<Trash2/>}>삭제</Button>}</div></header>
    {editing&&<CaseEditPanel data={data} onCancel={()=>setEditing(false)} onSaved={async()=>{setEditing(false);await load()}}/>}
    <div className="case-command"><section className="surface identity-band"><div className="identity-person"><span>{visibleName(data)[0]}</span><div><b>{visibleName(data)}</b><p>{visiblePhone(data)}</p></div></div><dl><div><dt>재해 유형</dt><dd>{diseaseLabels[data.disease_id]??data.disease_id}</dd></div><div><dt>약정일자</dt><dd>{formatShortDate(data.agreement_at)}</dd></div><div><dt>접수일자</dt><dd>{formatShortDate(data.intake_at)}</dd></div><div><dt>직종</dt><dd>{data.occupation??'미입력'}</dd></div><div><dt>사업장</dt><dd>{data.workplace??'미입력'}</dd></div><div><dt>거주지역</dt><dd>{data.residence_region??'미입력'}</dd></div></dl></section>
      <section className="surface case-process-strip" aria-label="사건 진행 단계"><header><div><h2>{process.label} 진행</h2><p>{stageAt>=0?`${process.stages.length}단계 중 ${stageAt+1}번째`:'진행표에 없는 단계입니다. 수정에서 골라 주세요.'}</p></div><b>{data.stage}</b></header>{feeSummary(data.fee).length>0&&<ul className="case-fee-line">{feeSummary(data.fee).map(line=><li key={line}>{line}</li>)}{data.fee?.note&&<li className="fee-note">{data.fee.note}</li>}</ul>}<ol>{process.stages.map((name,index)=><li key={name} className={stageAt<0?'':index<stageAt?'done':index===stageAt?'current':''}><i/><span>{name}</span></li>)}</ol></section>
      <section className="surface next-action"><span>지금 확인할 한 가지</span><h2>{data.nextQuestion??'필수 사실 확인이 완료됐습니다.'}</h2><p>양식의 빈 사실을 기준으로 제시합니다.</p></section>
      <div className="case-record-column"><section className="surface"><div className="section-head"><div><h2>확인된 사건 사실</h2><p>문의에서 이어진 사실과 고객 정보를 한눈에 확인합니다.</p></div><span className="ledger-label">A층 암호화</span></div><div className="fact-grid compact">{facts.map(([key,value])=><div key={key}><span>{factLabels[key]??key}</span><strong>{String(value)}</strong></div>)}{!facts.length&&<p className="empty-line">기록된 사실이 없습니다.</p>}</div></section><ProtectedCustomer customerId={data.customer_id} role={role}/>{data.form?<DynamicForm caseId={id} form={data.form} submission={data.formSubmission} onSaved={load}/>:<Notice tone="warning" title="연결된 질병 양식이 없습니다">운영자가 업무 양식에서 이 재해 유형의 양식을 발행해야 합니다.</Notice>}<PaymentLedger caseId={id}/><CaseDocuments data={data} role={role}/><section className="surface timeline-panel"><div className="section-head"><div><h2>변경 불가 진행 기록</h2><p>사건 생성과 양식 저장 시각을 순서대로 남깁니다.</p></div></div><div className="timeline">{data.events.map((event:any)=><div key={event.event_id}><i/><div><strong>{event.kind==='case.created'?'사건 생성':event.kind==='case.imported'?'기존 엑셀에서 가져옴':event.kind}</strong><p>{formatDate(event.occurred_at)}</p></div></div>)}</div></section></div></div><RecordDeleteDialog open={deleteOpen} recordLabel="착수 사건" busy={deleteBusy} error={deleteError} onClose={()=>{if(!deleteBusy)setDeleteOpen(false)}} onConfirm={remove}/></>;
}

