import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import {
  Activity, AlertTriangle, ArrowLeft, ArrowRight, BarChart3, BriefcaseBusiness, CalendarClock,
  Check, CheckCircle2, ChevronRight, Database, FilePenLine, FileSpreadsheet, House, Inbox, KeyRound,
  LayoutDashboard, LockKeyhole, MapPin, Megaphone, Menu, Newspaper, PanelLeftClose, PanelLeftOpen, Plus, RefreshCw, Search, Settings,
  ShieldCheck, Trash2, Upload, UserRound, UsersRound, X
} from 'lucide-react';
import { formatKoreanMobile } from '@chiyu/domain';
import { requestApi, ApiRequestError } from './api.js';
import { IntegratedArchive, type ArchiveDataset } from './IntegratedArchive.js';
import {
  IntegratedCaseDetail, IntegratedEngagement, TodayBriefing, TodayCalendar
} from './IntegratedPanels.js';
import { RecordDeleteDialog } from './RecordDeleteDialog.js';

type MarketingSection = 'overview'|'keywords'|'banners'|'news';
type Page = 'today'|'consultations'|'consultation-detail'|'new-inquiry'|'engagement'|'cases'|'case-detail'|'deadlines'|'archive'|'marketing-overview'|'marketing-keywords'|'marketing-banners'|'marketing-news'|'analytics-leads'|'analytics-revenue'|'imports'|'forms'|'security'|'system';
type Session = {actor:{id:string;displayName:string;role:'owner'|'staff'|'reviewer'};device:{id:string;name:string;status:string;networkZone:string};vault:{status:string;aLayer:string;bLayer:string}};
type Inquiry = {inquiry_id:string;display_alias:string;display_name?:string;phone_last4:string;phone_display?:string;pii_masked?:boolean;consultation_note?:string;source:string;occupation_hint?:string;disease_hint?:string;status:string;next_contact_at?:string;created_at:string;owner?:string};
type CaseRow = {case_id:string;title:string;disease_id:string;stage:string;next_action?:string;due_at?:string;agreement_at:string;intake_at:string;customer_id:string;display_alias:string;display_name?:string;phone_last4:string;phone_display?:string;owner:string};

const statusLabels:Record<string,string>={new:'새 문의',scheduled:'상담 예정',consulted:'상담 완료',engagement_review:'착수 검토',converted:'착수 전환',not_engaged:'미착수',closed:'종료',posted:'게시 중',reserved:'예약',available:'공석',expired:'만료',review:'검토 대기',overdue:'기한 경과',urgent:'임박',planned:'예정',due:'미수',paid:'수납 완료',refunded:'환불',active:'정상',completed:'완료'};
const diseaseLabels:Record<string,string>={msk:'근골격계',hl:'소음성 난청',cva:'뇌심혈관',pneu:'진폐',copd:'COPD',ca:'직업성 암',acc:'업무상 사고·기타',mh:'정신질환'};
type CaseStageRow={stage:string;count:number|string};
type CaseStageGroupId='intake'|'review'|'decision'|'appeal'|'other';
const caseStageGroups:Array<{id:CaseStageGroupId;label:string;description:string}>=[
  {id:'intake',label:'접수·검토',description:'착수 확정부터 신청 접수까지'},
  {id:'review',label:'조사·심의',description:'특진·자문·판정 절차'},
  {id:'decision',label:'처분',description:'승인·불승인 등 기관 결정'},
  {id:'appeal',label:'불복·후속',description:'심사청구·소송과 후속 대응'},
  {id:'other',label:'분류 확인 필요',description:'가져온 단계의 업무 분류를 확인합니다.'}
];
const canonicalStageLabel=(value:string)=>{
  const trimmed=value.trim().replace(/\s+/g,' ');const key=trimmed.replace(/\s/g,'');
  const labels:Record<string,string>={약정완료:'약정 완료',초기검토:'초기 검토',접수대기:'접수 대기',접수완료:'접수 완료',특진예정:'특진 예정',특진중:'특진 중',자문의뢰:'자문 의뢰',질판위:'질병판정위원회',불복준비:'불복 준비','불승인(진행)':'불승인 후속 진행'};
  return labels[key]??trimmed;
};
const caseStageGroupId=(value:string):CaseStageGroupId=>{
  const key=value.replace(/\s/g,'');
  if(/불복|후속|심사청구|재심|행정소송|소송|항소|상고|파기/.test(key))return'appeal';
  if(/승인|불승인|반려|기각|취소|인정|부지급|지급|처분|종결/.test(key))return'decision';
  if(/특진|질판|판정|심의|조사|자문|감정/.test(key))return'review';
  if(/약정|착수|초기|검토|접수|신청|제출|청구|자료|서류|보완/.test(key))return'intake';
  return'other';
};
const groupCaseStages=(rows:CaseStageRow[])=>{
  const grouped=new Map<CaseStageGroupId,Map<string,number>>(caseStageGroups.map(group=>[group.id,new Map()]));
  for(const row of rows){const label=canonicalStageLabel(row.stage);const bucket=grouped.get(caseStageGroupId(label))!;bucket.set(label,(bucket.get(label)??0)+Number(row.count));}
  return caseStageGroups.map(group=>{const stages=[...grouped.get(group.id)!.entries()].map(([label,count])=>({label,count})).sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label,'ko'));return{...group,stages,count:stages.reduce((sum,row)=>sum+row.count,0)}}).filter(group=>group.id!=='other'||group.count>0);
};
const formatDate=(value?:string)=>value?new Intl.DateTimeFormat('ko-KR',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value)):'일정 없음';
const formatShortDate=(value?:string)=>value?new Intl.DateTimeFormat('ko-KR',{year:'numeric',month:'short',day:'numeric'}).format(new Date(value)):'미정';
const localDateTimeValue=(value?:string)=>{if(!value)return'';const date=new Date(value);if(Number.isNaN(date.getTime()))return'';const local=new Date(date.getTime()-date.getTimezoneOffset()*60_000);return local.toISOString().slice(0,16)};
type CaseAttention='all'|'overdue'|'urgent'|'missing-action';
const CASE_GROUP_PREVIEW_SIZE=6;
const caseDeadline=(value?:string)=>{
  if(!value)return{tone:'none' as const,label:'기한 미정',rank:3,time:Number.POSITIVE_INFINITY};
  const time=new Date(value).getTime();if(Number.isNaN(time))return{tone:'none' as const,label:'기한 확인',rank:3,time:Number.POSITIVE_INFINITY};
  const hours=(time-Date.now())/3_600_000;
  if(hours<0){const days=Math.max(1,Math.ceil(Math.abs(hours)/24));return{tone:'overdue' as const,label:`${days}일 경과`,rank:0,time}}
  if(hours<=48)return{tone:'urgent' as const,label:hours<=24?'오늘·내일':'48시간 내',rank:1,time};
  if(hours<=168)return{tone:'soon' as const,label:'7일 내',rank:2,time};
  return{tone:'planned' as const,label:'예정',rank:3,time};
};
const visibleName=(item:{display_name?:string;display_alias:string})=>item.display_name??item.display_alias;
const visiblePhone=(item:{phone_display?:string;phone_last4:string})=>item.phone_display??`010-****-${item.phone_last4}`;
const openExternal=(url?:string)=>{if(!url)return;if(window.chiyu)void window.chiyu.openExternalHttps(url);else window.open(url,'_blank','noopener,noreferrer')};

function useRemote<T>(operation:string,payload:Record<string,unknown>={},key=''){
  const [data,setData]=useState<T|null>(null);const[error,setError]=useState<ApiRequestError|null>(null);const[loading,setLoading]=useState(true);
  const reload=useCallback(()=>{setLoading(true);setError(null);requestApi<T>(operation,payload).then(setData).catch((e)=>setError(e instanceof ApiRequestError?e:new ApiRequestError(String(e)))).finally(()=>setLoading(false));},[operation,key]);
  useEffect(()=>reload(),[reload]);return{data,error,loading,reload};
}

function Button({children,variant='primary',icon,onClick,type='button',disabled=false}: {children:ReactNode;variant?:'primary'|'secondary'|'quiet'|'danger';icon?:ReactNode;onClick?:()=>void;type?:'button'|'submit';disabled?:boolean}){
  return <button className={`button ${variant}`} onClick={onClick} type={type} disabled={disabled}>{icon}{children}</button>;
}
function Status({value}:{value:string}){const tone=['engagement_review','불복 준비','urgent','due'].includes(value)?'attention':['active','converted','paid','completed'].includes(value)?'success':['revoked','external','overdue','failed'].includes(value)?'danger':'neutral';return <span className={`status ${tone}`}>{statusLabels[value]??value}</span>}
function PageTitle({title,description,actions,back}:{title:string;description:string;actions?:ReactNode;back?:()=>void}){return <header className="page-title"><div>{back&&<button className="back-button" onClick={back}><ArrowLeft/>뒤로</button>}<h1>{title}</h1><p>{description}</p></div>{actions&&<div className="page-actions">{actions}</div>}</header>}
function Notice({tone='info',title,children}:{tone?:'info'|'warning'|'danger'|'success';title:string;children:ReactNode}){return <div className={`notice ${tone}`}>{tone==='warning'||tone==='danger'?<AlertTriangle/>:<CheckCircle2/>}<div><strong>{title}</strong><p>{children}</p></div></div>}
function Loading(){return <div className="skeleton-stack" aria-label="불러오는 중"><i/><i/><i/><i/></div>}
function ErrorState({error,retry}:{error:ApiRequestError;retry:()=>void}){return <div className="state-page"><AlertTriangle/><h2>자료를 불러오지 못했습니다</h2><p>{error.message}</p><code>요청 ID {error.requestId}</code><Button variant="secondary" icon={<RefreshCw/>} onClick={retry}>다시 시도</Button></div>}
function Empty({title,description,action}:{title:string;description:string;action?:ReactNode}){return <div className="empty"><Database/><strong>{title}</strong><p>{description}</p>{action}</div>}

const navGroups=[
  {label:'업무',items:[['today','오늘 업무',House],['consultations','문의·상담',Inbox],['cases','사건 운영',BriefcaseBusiness],['deadlines','기한·일정',CalendarClock]]},
  {label:'판례·사무소 지식',items:[['archive','판례·판정 아카이브',Search]]},
  {label:'내 컴퓨터',owner:true,items:[['system','데이터 관리·백업',Settings]]}
] as const;

export function App(){
  const[page,setPage]=useState<Page>('today');const[selectedInquiry,setSelectedInquiry]=useState<Inquiry|null>(null);const[selectedCase,setSelectedCase]=useState<string|null>(null);const[navOpen,setNavOpen]=useState(false);
  const[navFolded,setNavFolded]=useState(()=>localStorage.getItem('chiyu.nav.folded')==='1');
  const session=useRemote<Session>('session');
  if(session.loading)return <div className="boot"><div className="brand-seal" aria-hidden="true"/><strong>개인금고를 여는 중</strong><span>이 컴퓨터의 암호화 업무자료를 확인합니다.</span></div>;
  if(session.error)return <LocalVaultGate error={session.error}/>;
  const role=session.data!.actor.role;
  const navigate=(next:Page)=>{setPage(next);setNavOpen(false);};
  const openConsultation=(item:Inquiry)=>{setSelectedInquiry(item);navigate('consultation-detail')};
  const openEngagement=(item:Inquiry)=>{setSelectedInquiry(item);navigate('engagement')};
  const openCase=(id:string)=>{setSelectedCase(id);navigate('case-detail')};
  const toggleNav=()=>setNavFolded(current=>{localStorage.setItem('chiyu.nav.folded',current?'0':'1');return!current});
  return <div className={`app professional-desk${navFolded?' nav-folded':''}`}>
    <aside className={`sidebar ${navOpen?'open':''}`}><div className="brand"><div className="brand-seal" aria-hidden="true"/><div className="brand-text"><strong>치유 업무 시스템</strong><span>산재 사건 운영 금고</span></div><button className="mobile-close" aria-label="메뉴 닫기" onClick={()=>setNavOpen(false)}><X/></button><button type="button" className="nav-fold-btn" aria-label={navFolded?'카테고리 펼치기':'카테고리 접기'} aria-pressed={navFolded} onClick={toggleNav}>{navFolded?<PanelLeftOpen/>:<PanelLeftClose/>}</button></div>
      <nav aria-label="주요 메뉴">{navGroups.map(group=>('owner' in group&&group.owner)&&role!=='owner'?null:<div className="nav-group" key={group.label}><span>{group.label}</span>{group.items.map(([id,label,Icon])=>{const active=page===id;return <button key={id} className={active?'active':''} aria-current={active?'page':undefined} title={label} onClick={()=>navigate(id as Page)}><Icon/><b>{label}</b>{active&&<i aria-hidden="true"/>}</button>})}</div>)}</nav>
      <div className="vault-state"><span className="signal"/><div><strong>이 컴퓨터에 저장</strong><small>{session.data!.device.name} · 외부 서버 없음</small></div></div>
    </aside>
    <main className="workspace"><header className="topbar"><button className="menu-button" aria-label="메뉴 열기" onClick={()=>setNavOpen(true)}><Menu/></button><div className="connection"><Database/><span>개인금고</span><b>암호화 정상</b></div><div className="top-spacer"/><div className="profile"><span>{session.data!.actor.displayName[0]}</span><div><b>{session.data!.actor.displayName}</b><small>{role==='owner'?'개인 컴퓨터 운영자':role==='staff'?'일반 사용자':'검수자'}</small></div></div></header>
      <div className="content">
        {page==='today'&&<Today onOpenCase={openCase} onNew={()=>navigate('new-inquiry')} onDeadlines={()=>navigate('deadlines')} onConsultations={()=>navigate('consultations')} actorId={session.data!.actor.id}/>}
        {page==='consultations'&&<Consultations onNew={()=>navigate('new-inquiry')} onOpen={openConsultation} onEngagement={openEngagement}/>} 
        {page==='consultation-detail'&&selectedInquiry&&<ConsultationDetail inquiry={selectedInquiry} role={role} onBack={()=>navigate('consultations')} onDeleted={()=>{setSelectedInquiry(null);navigate('consultations')}} onEngagement={openEngagement}/>} 
        {page==='new-inquiry'&&<NewInquiry onDone={()=>navigate('consultations')} onBack={()=>navigate('consultations')}/>} 
        {page==='engagement'&&selectedInquiry&&<IntegratedEngagement inquiry={selectedInquiry} role={role} onDone={()=>navigate('cases')} onBack={()=>navigate('consultation-detail')}/>} 
        {page==='cases'&&<Cases onOpen={openCase}/>} 
        {page==='case-detail'&&selectedCase&&<IntegratedCaseDetail id={selectedCase} role={role} onBack={()=>navigate('cases')} onDeleted={()=>{setSelectedCase(null);navigate('cases')}}/>} 
        {page==='deadlines'&&<Deadlines onOpenCase={openCase}/>} 
        {page==='archive'&&<IntegratedArchive role={role} onOpenCase={openCase}/>} 
        {page==='system'&&<LocalDataManagement/>} 
      </div>
      <footer className="version-bar"><span>치유 0.6.2-local</span><span>서버·포트 없음</span><span>개인 컴퓨터용</span><b>{session.data!.vault.status==='connected'?'개인금고 정상':'금고 확인 필요'}</b></footer>
    </main>
  </div>;
}

function LocalVaultGate({error}:{error:ApiRequestError}){
  const[busy,setBusy]=useState(false);const[message,setMessage]=useState('');
  const retry=async()=>{setBusy(true);setMessage('');try{if(window.chiyu)await window.chiyu.retryLocalVault();location.reload()}catch(reason){setMessage((reason as Error).message)}finally{setBusy(false)}};
  return <div className="connection-gate"><section><div className="gate-mark"><Database/></div><h1>개인금고를 열지 못했습니다</h1><p>{error.message}</p><ol><li>프로그램을 완전히 종료한 뒤 다시 실행합니다.</li><li>Windows 로그인 계정이 바뀌지 않았는지 확인합니다.</li><li>계속되면 위 오류 문구와 함께 설치 담당자에게 전달합니다.</li></ol>{message&&<p className="pair-result">{message}</p>}<Button variant="secondary" icon={<RefreshCw/>} disabled={busy} onClick={retry}>{busy?'다시 여는 중':'개인금고 다시 열기'}</Button></section></div>
}

function LocalDataManagement(){
  const[status,setStatus]=useState<LocalVaultStatus|null>(null);const[busy,setBusy]=useState(false);const[message,setMessage]=useState('');
  const load=async()=>{if(!window.chiyu)return;setStatus(await window.chiyu.localVaultStatus())};
  useEffect(()=>{void load()},[]);
  const backup=async()=>{if(!window.chiyu)return;setBusy(true);setMessage('');try{const result=await window.chiyu.backupLocalVault();setMessage(`백업을 저장했습니다: ${result.path}`);await load()}catch(reason){setMessage((reason as Error).message)}finally{setBusy(false)}};
  return <><PageTitle title="데이터 관리·백업" description="고객문의·사건·일정·자체 아카이브는 이 컴퓨터의 암호화 개인금고에만 저장됩니다." actions={<Button icon={<Database/>} disabled={busy} onClick={backup}>{busy?'백업 중':'지금 백업'}</Button>}/>{message&&<Notice tone={message.includes('저장했습니다')?'success':'danger'} title="백업 결과">{message}</Notice>}<div className="system-ledger local-ledger"><section className="surface"><header><Database/><div><h2>개인 업무 원장</h2><Status value={status?'active':'확인 중'}/></div></header><dl><dt>저장 위치</dt><dd>{status?.databasePath??'확인 중'}</dd><dt>저장 방식</dt><dd>SQLite · 고객정보 AES-256-GCM 암호화</dd><dt>서버·포트</dt><dd>사용하지 않음</dd></dl></section><section className="surface"><header><Search/><div><h2>판례·판정 아카이브</h2><Status value={status?'active':'확인 중'}/></div></header><dl><dt>공공자료</dt><dd>{Number(status?.publicArchiveCount??0).toLocaleString('ko-KR')}건</dd><dt>자체 아카이브</dt><dd>{Number(status?.officeArchiveCount??0).toLocaleString('ko-KR')}건</dd><dt>저장 범위</dt><dd>공공자료는 읽기 전용 · 자체자료는 개인금고</dd></dl></section><section className="surface"><header><ShieldCheck/><div><h2>백업</h2><Status value={status?.lastBackupAt?'completed':'대기'}/></div></header><dl><dt>최근 백업</dt><dd>{status?.lastBackupAt?formatDate(status.lastBackupAt):'아직 백업하지 않음'}</dd><dt>백업 폴더</dt><dd>문서\치유 업무자료\백업</dd><dt>검사</dt><dd>저장 직후 SQLite 무결성 검사</dd></dl><Button variant="secondary" onClick={()=>void window.chiyu?.openDataFolder('backup')}>백업 폴더 열기</Button></section></div><Notice tone="info" title="기존 설치 데이터는 보존합니다">이 버전은 새 개인금고를 사용하며, 이전 PostgreSQL 폴더를 자동 삭제하거나 덮어쓰지 않습니다.</Notice></>;
}

const localDayKey=(date:Date)=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;

function DdayStrip({summary,loading,onOpen}:{summary:any;loading:boolean;onOpen:()=>void}){
  if(loading)return <div className="dday-strip" aria-hidden="true"><i/><i/><i/></div>;
  if(!summary)return null;
  const chips=[
    {tone:'danger',value:summary.overdue,label:'기한 경과',hint:summary.overdue?'즉시 확인 필요':'경과 없음'},
    {tone:'warn',value:summary.urgent,label:'48시간 내',hint:'오늘 우선 처리'},
    {tone:'calm',value:summary.this_week,label:'7일 내',hint:'이번 주 계획'}
  ];
  return <div className="dday-strip" role="group" aria-label="기한 현황">
    {chips.map(chip=><button key={chip.label} type="button" className={`dday-chip ${chip.tone}`} onClick={onOpen}>
      <b>{chip.value}</b><span>{chip.label}<small>{chip.hint}</small></span><ChevronRight/>
    </button>)}
  </div>;
}

function MiniCalendar({onOpenFull}:{onOpenFull:()=>void}){
  const[month,setMonth]=useState(()=>new Date(new Date().getFullYear(),new Date().getMonth(),1));
  const[items,setItems]=useState<any[]>([]);
  const gridStart=useMemo(()=>{const value=new Date(month);value.setDate(1-value.getDay());value.setHours(0,0,0,0);return value},[month]);
  const gridEnd=useMemo(()=>{const value=new Date(gridStart);value.setDate(value.getDate()+42);return value},[gridStart]);
  useEffect(()=>{let alive=true;requestApi<any>('calendar',{from:gridStart.toISOString(),to:gridEnd.toISOString()}).then(d=>{if(alive)setItems(d.items??[])}).catch(()=>{});return()=>{alive=false}},[gridStart.getTime(),gridEnd.getTime()]);
  const byDay=useMemo(()=>{const map=new Map<string,number>();for(const item of items){const key=localDayKey(new Date(item.starts_at));map.set(key,(map.get(key)??0)+1)}return map},[items]);
  const cells=useMemo(()=>Array.from({length:42},(_,index)=>{const value=new Date(gridStart);value.setDate(value.getDate()+index);return value}),[gridStart]);
  const todayKey=localDayKey(new Date());
  const todayItems=items.filter(item=>localDayKey(new Date(item.starts_at))===todayKey).sort((a,b)=>new Date(a.starts_at).getTime()-new Date(b.starts_at).getTime());
  return <section className="widget span5" aria-labelledby="mini-cal-title">
    <header className="widget-head"><h2 id="mini-cal-title">일정</h2><button type="button" className="widget-link" onClick={onOpenFull}>달력 전체<ChevronRight/></button></header>
    <div className="mini-cal-grid">
      {['일','월','화','수','목','금','토'].map(day=><span className="dow" key={day}>{day}</span>)}
      {cells.map(cell=>{const key=localDayKey(cell);const count=byDay.get(key)??0;const inMonth=cell.getMonth()===month.getMonth();
        return <button type="button" key={key} className={`cell${inMonth?'':' dim'}${key===todayKey?' today':''}`} onClick={onOpenFull} aria-label={`${key}${count?` 일정 ${count}건`:''}`}>{cell.getDate()}{count>0&&<i className="dot"/>}</button>})}
    </div>
    <div className="today-agenda">
      <span className="agenda-label">오늘 일정 {todayItems.length}건</span>
      {todayItems.length?todayItems.slice(0,4).map(item=>{const time=new Date(item.starts_at);
        return <div className="agenda-row" key={item.event_id??item.starts_at}>{item.all_day?<time>종일</time>:<time>{String(time.getHours()).padStart(2,'0')}:{String(time.getMinutes()).padStart(2,'0')}</time>}<span>{item.title}</span></div>}):<span className="agenda-empty">오늘 등록된 일정이 없습니다.</span>}
    </div>
  </section>;
}

function ReplyOverdue({items,onOpen}:{items:any[];onOpen:()=>void}){
  const todayStart=new Date();todayStart.setHours(0,0,0,0);
  const overdue=(items??[]).filter(item=>item.next_contact_at&&!['converted','not_engaged','closed'].includes(item.status)&&new Date(item.next_contact_at)<todayStart);
  return <section className="widget span4" aria-labelledby="reply-overdue-title">
    <header className="widget-head"><h2 id="reply-overdue-title">회신 지연</h2><button type="button" className="widget-link" onClick={onOpen}>문의·상담<ChevronRight/></button></header>
    {overdue.length?overdue.slice(0,4).map(item=>{
      const days=Math.max(1,Math.ceil((todayStart.getTime()-new Date(item.next_contact_at).getTime())/86400000));
      return <button type="button" className="reply-row" key={item.inquiry_id}><div><strong>{visibleName(item)}</strong><p>{formatDate(item.next_contact_at)} 약속 · {days}일 경과</p></div><Status value={item.status}/></button>;
    }):<span className="agenda-empty">밀린 회신이 없습니다.</span>}
  </section>;
}

function NewsBrief({onOpen}:{onOpen:()=>void}){
  const{data,error}=useRemote<any>('marketing');
  const news:any[]=data?.news??[];
  return <section className="widget span4" aria-labelledby="news-brief-title">
    <header className="widget-head"><h2 id="news-brief-title">산재·노동 소식</h2><button type="button" className="widget-link" onClick={onOpen}>더보기<ChevronRight/></button></header>
    {error||!news.length?<span className="agenda-empty">표시할 뉴스가 없습니다.</span>
      :news.slice(0,3).map(item=><button type="button" className="news-row" key={item.news_id} onClick={()=>openExternal(item.source_url)}>
        <strong>{item.title}</strong><p>{item.source} · {formatShortDate(item.published_at)}</p>
      </button>)}
  </section>;
}

function MemoPad({actorId}:{actorId:string}){
  const storageKey=`chiyu.memo.${actorId}`;
  const[value,setValue]=useState('');
  const[saved,setSaved]=useState(true);
  useEffect(()=>{setValue(localStorage.getItem(storageKey)??'');setSaved(true)},[storageKey]);
  useEffect(()=>{
    if(saved)return;
    const timer=setTimeout(()=>{localStorage.setItem(storageKey,value);setSaved(true)},600);
    return()=>clearTimeout(timer);
  },[value,saved,storageKey]);
  return <section className="widget widget-memo span4" aria-labelledby="memo-pad-title">
    <header className="widget-head"><h2 id="memo-pad-title">메모</h2><span className="widget-meta">{saved?'저장됨':'입력 중…'}</span></header>
    <textarea value={value} onChange={event=>{setValue(event.target.value);setSaved(false)}} placeholder="가볍게 적어 두는 공간입니다." rows={6} aria-label="개인 메모"/>
    <small className="widget-foot">이 기기·이 계정에만 저장됩니다.</small>
  </section>;
}

function Today({onOpenCase,onNew,onDeadlines,onConsultations,actorId}:{onOpenCase:(id:string)=>void;onNew:()=>void;onDeadlines:()=>void;onConsultations:()=>void;actorId:string}){
  const dash=useRemote<any>('dashboard');
  const dead=useRemote<any>('deadlines');
  if(dash.loading)return <Loading/>;
  if(dash.error)return <ErrorState error={dash.error} retry={dash.reload}/>;
  return <>
  <PageTitle title="오늘 업무" description="기한·할 일·일정과 메모를 아침 순서로 한 화면에 정리했습니다." actions={<Button icon={<Plus/>} onClick={onNew}>새 문의 받기</Button>}/>
  <TodayBriefing/>
  <DdayStrip summary={dead.data?.summary} loading={dead.loading} onOpen={onDeadlines}/>
  <div className="home-grid">
    <section className="widget span7 surface-flat" aria-labelledby="today-work-title"><header className="widget-head"><h2 id="today-work-title">오늘 할 일</h2><span className="widget-meta">{dash.data.tasks.length}건 · 기한순</span></header>
      <div className="work-list">{dash.data.tasks.length?dash.data.tasks.map((item:any)=><button key={item.case_id} className="work-row" onClick={()=>onOpenCase(item.case_id)}><span className="date-block"><b>{item.due_at?new Date(item.due_at).getDate():'–'}</b><small>{item.due_at?`${new Date(item.due_at).getMonth()+1}월`:'미정'}</small></span><div><strong>{item.next_action||'다음 행동 확인'}</strong><p>{visibleName(item)} · {item.title}</p></div><Status value={item.stage}/><span className="owner">{item.owner}</span><ChevronRight/></button>):<Empty title="오늘 처리할 사건이 없습니다" description="새 문의를 확인하거나 다음 주 일정을 검토해 주세요."/>}</div></section>
    <MiniCalendar onOpenFull={onDeadlines}/>
    <ReplyOverdue items={dead.data?.consultations} onOpen={onConsultations}/>
    <MemoPad actorId={actorId}/>
  </div>
  </>
}

function Consultations({onNew,onOpen,onEngagement}:{onNew:()=>void;onOpen:(item:Inquiry)=>void;onEngagement:(item:Inquiry)=>void}){
  const{data,error,loading}=useRemote<{items:Inquiry[]}>('inquiries');
  const[filter,setFilter]=useState('all');
  if(loading)return<Loading/>;if(error)return<ErrorState error={error} retry={()=>location.reload()}/>;
  const items=data!.items.filter(i=>filter==='all'||i.status===filter);
  return <><PageTitle title="문의·상담" description="상담 단계와 정식 착수 뒤 고객·사건을 명확히 분리합니다." actions={<Button icon={<Plus/>} onClick={onNew}>새 문의 받기</Button>}/>
    <div className="workflow inquiry-to-knowledge"><div className="current"><span>1</span><b>문의 접수</b><small>최소정보</small></div><i/><div><span>2</span><b>상담 진행</b><small>사실 확인</small></div><i/><div><span>3</span><b>착수 검토</b><small>계약·처리근거</small></div><i/><div><span>4</span><b>고객·사건</b><small>정식 업무</small></div><i/><div><span>5</span><b>판단 자산</b><small>처분 후 비식별 검수</small></div></div>
    <section className="surface"><div className="table-toolbar"><div className="segmented">{[['all','전체'],['new','새 문의'],['scheduled','상담 예정'],['consulted','상담 완료'],['engagement_review','착수 검토'],['not_engaged','미착수']].map(([id,label])=><button key={id} className={filter===id?'active':''} onClick={()=>setFilter(id??'all')}>{label}</button>)}</div><span>{items.length}건 · 내부망 실명 표시</span></div>
    <div className="table-scroll"><table><thead><tr><th>문의자</th><th>문의 개요</th><th>유입</th><th>상담 단계</th><th>약정일자</th><th>다음 일정·담당</th><th/></tr></thead><tbody>{items.map(item=><tr key={item.inquiry_id}><td><strong>{visibleName(item)}</strong><small>{visiblePhone(item)}</small></td><td>{diseaseLabels[item.disease_hint??'']??'유형 확인 전'}<small>{item.occupation_hint??'직종 미입력'}</small></td><td>{item.source}</td><td><Status value={item.status}/></td><td><strong>{formatShortDate(item.created_at)}</strong><small>최초 문의일</small></td><td>{formatDate(item.next_contact_at)}<small>{item.owner??'미배정'}</small></td><td>{item.status==='engagement_review'?<button className="engagement-cta" onClick={()=>onEngagement(item)}><span>고객·사건 만들기</span><ArrowRight/></button>:<button className="row-action" onClick={()=>onOpen(item)}>상담 열기 <ChevronRight/></button>}</td></tr>)}</tbody></table></div></section></>;
}

function ConsultationDetail({inquiry,role,onBack,onDeleted,onEngagement}:{inquiry:Inquiry;role:Session['actor']['role'];onBack:()=>void;onDeleted:()=>void;onEngagement:(item:Inquiry)=>void}){
  const[current,setCurrent]=useState(inquiry);const[busy,setBusy]=useState(false);const[error,setError]=useState('');const[editing,setEditing]=useState(false);const[phone,setPhone]=useState(visiblePhone(inquiry));const[deleteOpen,setDeleteOpen]=useState(false);const[deleteBusy,setDeleteBusy]=useState(false);const[deleteError,setDeleteError]=useState('');
  const changeStatus=async(status:string)=>{setBusy(true);setError('');try{await requestApi('setInquiryStatus',{id:current.inquiry_id,body:{status}});const changed={...current,status};setCurrent(changed);return changed}catch(e){setError((e as Error).message);return null}finally{setBusy(false)}};
  const startEngagement=async()=>{const changed=current.status==='engagement_review'?current:await changeStatus('engagement_review');if(changed)onEngagement(changed)};
  const save=async(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();setBusy(true);setError('');const form=new FormData(event.currentTarget);const nextContact=String(form.get('nextContact')??'');const occupation=String(form.get('occupation')??'');const disease=String(form.get('disease')??'');const note=String(form.get('note')??'');const nextContactAt=nextContact?new Date(nextContact).toISOString():'';const{occupation_hint:_oldOccupation,disease_hint:_oldDisease,consultation_note:_oldNote,next_contact_at:_oldNextContact,...base}=current;const changed:Inquiry={...base,display_name:String(form.get('name')),phone_display:phone,phone_last4:phone.replace(/\D/g,'').slice(-4),source:String(form.get('source')),...(occupation?{occupation_hint:occupation}:{}),...(disease?{disease_hint:disease}:{}),...(note?{consultation_note:note}:{}),...(nextContactAt?{next_contact_at:nextContactAt}:{})};try{await requestApi('updateInquiry',{id:current.inquiry_id,body:{displayName:changed.display_name,phone,source:changed.source,occupationHint:occupation,diseaseHint:disease||undefined,consultationNote:note,nextContactAt:nextContactAt||null}});setCurrent(changed);setEditing(false)}catch(e){setError((e as Error).message)}finally{setBusy(false)}};
  const remove=async(reason:string)=>{setDeleteBusy(true);setDeleteError('');try{await requestApi('deleteInquiry',{id:current.inquiry_id,body:{reason}});onDeleted()}catch(e){setDeleteError((e as Error).message)}finally{setDeleteBusy(false)}};
  const editAction=()=>{setPhone(visiblePhone(current));setError('');setEditing(true)};
  return <><PageTitle back={onBack} title={`${visibleName(current)} 상담`} description={`${visiblePhone(current)} · ${current.source} 유입 · 담당 ${current.owner??'미배정'}`} actions={<div className="record-edit-actions"><Status value={current.status}/>{!current.pii_masked&&!editing&&<Button variant="secondary" icon={<FilePenLine/>} onClick={editAction}>수정</Button>}{role==='owner'&&<Button variant="danger" icon={<Trash2/>} onClick={()=>{setDeleteError('');setDeleteOpen(true)}}>삭제</Button>}</div>}/>
    <div className="consultation-layout">{editing?<form className="surface consultation-record record-edit-form" onSubmit={save}><div className="section-head"><div><h2>문의 기록 수정</h2><p>저장하면 문의 목록과 다음 상담 일정에 바로 반영됩니다.</p></div></div><div className="field-grid"><label><span>문의자 이름 *</span><input name="name" required defaultValue={visibleName(current)}/></label><label><span>연락처 *</span><input name="phone" required inputMode="numeric" maxLength={13} value={phone} onChange={event=>setPhone(formatKoreanMobile(event.target.value))}/></label><label><span>유입 경로 *</span><select name="source" defaultValue={current.source}><option>온라인</option><option>네이버 검색</option><option>소개</option><option>광고</option><option>현수막</option><option>기타</option></select></label><label><span>직종 힌트</span><input name="occupation" defaultValue={current.occupation_hint??''}/></label><label><span>문의 유형</span><select name="disease" defaultValue={current.disease_hint??''}><option value="">상담 후 확인</option>{Object.entries(diseaseLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label><label><span>다음 연락</span><input name="nextContact" type="datetime-local" defaultValue={localDateTimeValue(current.next_contact_at)}/></label><label className="span-2"><span>상담 개요</span><textarea name="note" rows={5} defaultValue={current.consultation_note??''}/></label></div>{error&&<Notice tone="danger" title="수정하지 못했습니다">{error}</Notice>}<div className="form-footer"><Button variant="quiet" disabled={busy} onClick={()=>{setEditing(false);setError('')}}>취소</Button><Button type="submit" disabled={busy} icon={busy?<RefreshCw className="spin"/>:<Check/>}>{busy?'저장 중':'수정 내용 저장'}</Button></div></form>:<section className="surface consultation-record"><div className="section-head"><div><h2>상담 기록</h2><p>착수 전 문의 단계의 최소정보입니다.</p></div></div><dl><dt>문의 유형</dt><dd>{diseaseLabels[current.disease_hint??'']??'상담 후 확인'}</dd><dt>직종 힌트</dt><dd>{current.occupation_hint??'미입력'}</dd><dt>다음 연락</dt><dd>{formatDate(current.next_contact_at)}</dd><dt>약정일자</dt><dd>{formatDate(current.created_at)}</dd></dl><div className="consultation-note"><span>상담 개요</span><p>{current.consultation_note??'기록된 상담 개요가 없습니다.'}</p></div></section>}
    <aside className="surface consultation-actions"><h2>다음 단계</h2><p>착수하기로 했다면 바로 고객·사건 입력 화면으로 이동합니다.</p>{current.status==='converted'?<Notice tone="success" title="착수 전환 완료">고객과 사건이 생성되어 사건 운영 화면으로 이동했습니다.</Notice>:<>{current.status==='new'||current.status==='scheduled'?<Button variant="secondary" disabled={busy} onClick={()=>changeStatus('consulted')} icon={<Check/>}>상담 완료로 표시</Button>:null}{current.status==='not_engaged'&&<Button variant="secondary" disabled={busy} onClick={()=>changeStatus('consulted')} icon={<RefreshCw/>}>상담 다시 열기</Button>}<Button disabled={busy||current.status==='not_engaged'} onClick={startEngagement} icon={<ArrowRight/>}>{current.status==='engagement_review'?'고객·사건 정보 입력':'착수하고 고객·사건 만들기'}</Button>{current.status!=='not_engaged'&&<Button variant="quiet" disabled={busy} onClick={()=>changeStatus('not_engaged')}>미착수로 종료</Button>}<Notice tone="info" title="바로 이어서 입력">처음 받은 이름·연락처·직종·상담 메모를 착수 폼의 맞는 칸에 미리 채웁니다.</Notice></>}{error&&!editing&&<Notice tone="danger" title="상태를 바꾸지 못했습니다">{error}</Notice>}</aside></div>
    <RecordDeleteDialog open={deleteOpen} recordLabel="문의 기록" busy={deleteBusy} error={deleteError} onClose={()=>{if(!deleteBusy)setDeleteOpen(false)}} onConfirm={remove}/></>;
}

function NewInquiry({onDone,onBack}:{onDone:()=>void;onBack:()=>void}){
  const[saving,setSaving]=useState(false);const[error,setError]=useState('');const[phone,setPhone]=useState('');
  const submit=async(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();setSaving(true);setError('');const form=new FormData(e.currentTarget);try{await requestApi('createInquiry',{idempotencyKey:crypto.randomUUID(),body:{displayName:form.get('name'),phone,source:form.get('source'),occupationHint:form.get('occupation')||undefined,diseaseHint:form.get('disease')||undefined,consultationNote:form.get('note')||undefined}});onDone()}catch(err){setError((err as Error).message)}finally{setSaving(false)}};
  return <><PageTitle back={onBack} title="새 문의 받기" description="상담 연락에 필요한 정보만 받고, 아직 고객이나 사건을 만들지 않습니다."/><div className="form-layout"><form className="surface form-surface" onSubmit={submit}><div className="section-head"><div><h2>기본 접수</h2><p>전화 상담 중 30초 안에 기록할 수 있는 범위입니다.</p></div><span className="form-step">1 / 1</span></div><div className="field-grid"><label><span>문의자 이름 *</span><input name="name" required autoComplete="name" placeholder="예: 이도윤"/></label><label><span>연락처 *</span><input name="phone" required inputMode="numeric" autoComplete="tel" maxLength={13} value={phone} onChange={e=>setPhone(formatKoreanMobile(e.target.value))} placeholder="010-0000-0000"/><small className="field-help">숫자만 입력해도 010-0000-0000 형식으로 정리됩니다.</small></label><label><span>유입 경로 *</span><select name="source" defaultValue="온라인"><option>온라인</option><option>네이버 검색</option><option>소개</option><option>광고</option><option>현수막</option><option>기타</option></select></label><label><span>직종 힌트</span><input name="occupation" placeholder="예: 용접공"/></label><label><span>문의 유형</span><select name="disease" defaultValue=""><option value="">상담 후 확인</option>{Object.entries(diseaseLabels).map(([id,label])=><option value={id} key={id}>{label}</option>)}</select></label><label className="span-2"><span>상담 개요</span><textarea name="note" rows={5} placeholder="정확한 판단이 아니라 첫 상담에 필요한 사실만 기록합니다."/></label></div>{error&&<Notice tone="danger" title="저장하지 못했습니다">{error}</Notice>}<div className="form-footer"><Button variant="quiet" onClick={onBack}>취소</Button><Button type="submit" disabled={saving} icon={saving?<RefreshCw className="spin"/>:<Check/>}>{saving?'저장 중':'문의·상담함에 저장'}</Button></div></form><aside className="privacy-panel"><LockKeyhole/><h3>이 단계에서 받지 않습니다</h3><ul><li>주민등록번호</li><li>상세 주소와 계좌</li><li>진단서·신분증 원문</li><li>구체적인 민감정보 서류</li></ul><p>착수가 확정되면 처리근거를 확인한 뒤 필요한 입력칸만 단계적으로 엽니다.</p></aside></div></>;
}

function Cases({onOpen}:{onOpen:(id:string)=>void}){
  const{data,error,loading,reload}=useRemote<{items:CaseRow[]}>('cases');
  const[q,setQ]=useState('');const[stageGroup,setStageGroup]=useState<'all'|CaseStageGroupId>('all');const[stage,setStage]=useState('all');const[disease,setDisease]=useState('all');const[owner,setOwner]=useState('all');const[attention,setAttention]=useState<CaseAttention>('all');const[expandedGroups,setExpandedGroups]=useState<CaseStageGroupId[]>([]);
  if(loading)return<Loading/>;if(error)return<ErrorState error={error} retry={reload}/>;
  const allItems=data!.items;const stageRows=[...new Map(allItems.map(item=>[canonicalStageLabel(item.stage),0])).keys()].map(label=>({stage:label,count:allItems.filter(item=>canonicalStageLabel(item.stage)===label).length}));
  const stageGroups=groupCaseStages(stageRows);const total=allItems.length;const stages=stageRows.map(row=>row.stage).filter(label=>stageGroup==='all'||caseStageGroupId(label)===stageGroup).sort((a,b)=>a.localeCompare(b,'ko'));const owners=[...new Set(allItems.map(item=>item.owner))].sort((a,b)=>a.localeCompare(b,'ko'));
  const normalizedQuery=q.trim().toLowerCase();
  const items=allItems.filter(item=>{
    const deadline=caseDeadline(item.due_at);const stageLabel=canonicalStageLabel(item.stage);
    const attentionMatch=attention==='all'||(attention==='missing-action'?!item.next_action:deadline.tone===attention);
    const queryText=`${visibleName(item)} ${visiblePhone(item)} ${item.title} ${diseaseLabels[item.disease_id]??item.disease_id} ${stageLabel} ${item.owner} ${item.next_action??''}`.toLowerCase();
    return(stageGroup==='all'||caseStageGroupId(stageLabel)===stageGroup)&&(stage==='all'||stageLabel===stage)&&(disease==='all'||item.disease_id===disease)&&(owner==='all'||item.owner===owner)&&attentionMatch&&queryText.includes(normalizedQuery);
  }).sort((a,b)=>{const aDue=caseDeadline(a.due_at);const bDue=caseDeadline(b.due_at);return aDue.rank-bDue.rank||aDue.time-bDue.time||new Date(b.intake_at).getTime()-new Date(a.intake_at).getTime()});
  const groupedItems=caseStageGroups.map(group=>({...group,items:items.filter(item=>caseStageGroupId(canonicalStageLabel(item.stage))===group.id)})).filter(group=>group.items.length>0);
  const overdue=allItems.filter(item=>caseDeadline(item.due_at).tone==='overdue').length;const urgent=allItems.filter(item=>caseDeadline(item.due_at).tone==='urgent').length;const missingAction=allItems.filter(item=>!item.next_action).length;
  const diseases=[...new Set(allItems.map(item=>item.disease_id))].map(id=>({id,count:allItems.filter(item=>item.disease_id===id).length})).sort((a,b)=>b.count-a.count||a.id.localeCompare(b.id));
  const workload=owners.map(name=>{const assigned=allItems.filter(item=>item.owner===name);return{name,cases:assigned.length,urgent:assigned.filter(item=>['overdue','urgent'].includes(caseDeadline(item.due_at).tone)).length}}).sort((a,b)=>b.urgent-a.urgent||b.cases-a.cases||a.name.localeCompare(b.name,'ko'));
  const hasFilters=Boolean(q.trim())||stageGroup!=='all'||stage!=='all'||disease!=='all'||owner!=='all'||attention!=='all';
  const clearFilters=()=>{setQ('');setStageGroup('all');setStage('all');setDisease('all');setOwner('all');setAttention('all')};
  const chooseStageGroup=(value:'all'|CaseStageGroupId)=>{setStageGroup(value);if(stage!=='all'&&value!=='all'&&caseStageGroupId(stage)!==value)setStage('all')};
  const chooseAttention=(value:CaseAttention)=>setAttention(current=>current===value?'all':value);
  const toggleGroup=(value:CaseStageGroupId)=>setExpandedGroups(current=>current.includes(value)?current.filter(id=>id!==value):[...current,value]);
  return <div className="case-operations-page"><PageTitle title="착수 사건·진행 현황" description="착수한 사건을 업무 단계로 묶고, 기한 위험과 다음 행동을 같은 화면에서 관리합니다."/>
    <section className="surface case-flow-overview" aria-labelledby="case-flow-title"><header><div><h2 id="case-flow-title">현재 업무 흐름</h2><p>단계를 선택하면 아래 사건 원장이 같은 기준으로 좁혀집니다.</p></div><div className="case-flow-total"><span>진행 사건</span><strong>{total}건</strong></div></header><div className="case-flow-strip" aria-label="사건 단계 그룹">
      <button type="button" className={stageGroup==='all'?'active':''} aria-pressed={stageGroup==='all'} onClick={()=>chooseStageGroup('all')}><span>전체</span><strong>{total}건</strong><small>모든 착수 사건</small><progress max={Math.max(total,1)} value={total}/></button>
      {stageGroups.map((group,index)=><button type="button" key={group.id} className={`case-flow-${group.id} ${stageGroup===group.id?'active':''}`} aria-pressed={stageGroup===group.id} onClick={()=>chooseStageGroup(group.id)}><span>{String(index+1).padStart(2,'0')} · {group.label}</span><strong>{group.count}건</strong><small>{group.description}</small><progress max={Math.max(total,1)} value={group.count}/></button>)}
    </div></section>
    <div className="case-operations-layout"><section className="surface case-ledger" aria-labelledby="case-ledger-title"><header className="case-ledger-head"><div><h2 id="case-ledger-title">사건 원장</h2><p>기한 경과와 48시간 내 업무를 먼저 표시합니다.</p></div><span><b>{items.length}</b> / {total}건</span></header>
      <div className="case-list-toolbar"><div className="search-field case-search"><Search/><label className="sr-only" htmlFor="case-search-input">착수 사건 검색</label><input id="case-search-input" value={q} onChange={e=>setQ(e.target.value)} placeholder="고객, 연락처, 사건명, 다음 행동 검색"/></div><label className="case-select"><span>세부 단계</span><select value={stage} onChange={e=>setStage(e.target.value)}><option value="all">전체 단계</option>{stages.map(value=><option value={value} key={value}>{value}</option>)}</select></label><label className="case-select"><span>담당자</span><select value={owner} onChange={e=>setOwner(e.target.value)}><option value="all">전체 담당자</option>{owners.map(value=><option value={value} key={value}>{value}</option>)}</select></label>{hasFilters&&<button type="button" className="case-filter-reset" onClick={clearFilters}><X/>조건 초기화</button>}</div>
      <div className="case-table-scroll"><table className="case-ledger-table"><thead><tr><th>고객·사건</th><th>재해·진행</th><th>다음 행동·기한</th><th>담당</th><th>착수 정보</th><th><span className="sr-only">상세 열기</span></th></tr></thead>{groupedItems.map(group=>{const expanded=expandedGroups.includes(group.id);const visibleItems=expanded?group.items:group.items.slice(0,CASE_GROUP_PREVIEW_SIZE);const hiddenCount=group.items.length-visibleItems.length;return <tbody key={group.id}><tr className="case-table-group"><th colSpan={6}><div><div><span>{group.label}</span><small>{group.description}</small></div><div className="case-group-actions"><b>{group.items.length}건</b>{group.items.length>CASE_GROUP_PREVIEW_SIZE&&<button type="button" aria-expanded={expanded} onClick={()=>toggleGroup(group.id)}>{expanded?'접기':`${hiddenCount}건 더 보기`}</button>}</div></div></th></tr>{visibleItems.map(item=>{const deadline=caseDeadline(item.due_at);return <tr className="case-data-row" key={item.case_id} onClick={()=>onOpen(item.case_id)}><td className="case-cell-primary"><button type="button" onClick={event=>{event.stopPropagation();onOpen(item.case_id)}}><strong>{visibleName(item)}</strong><small>{visiblePhone(item)} · {item.title}</small></button></td><td className="case-cell-stage"><span className="case-cell-label">진행</span><strong>{canonicalStageLabel(item.stage)}</strong><small>{diseaseLabels[item.disease_id]??item.disease_id}</small></td><td className="case-cell-action"><span className="case-cell-label">다음 행동</span><strong>{item.next_action??'다음 행동 확인 필요'}</strong><small><span className={`case-due case-due-${deadline.tone}`}>{deadline.label}</span>{item.due_at?formatDate(item.due_at):'담당자가 기한을 지정해야 합니다.'}</small></td><td className="case-cell-owner"><span className="case-cell-label">담당</span><span className="case-owner-mark" aria-hidden="true">{item.owner[0]??'–'}</span><strong>{item.owner}</strong></td><td className="case-cell-dates"><span className="case-cell-label">착수 정보</span><strong>{formatShortDate(item.intake_at)}</strong><small>정식 착수 · 약정 {formatShortDate(item.agreement_at)}</small></td><td className="case-cell-open"><button type="button" aria-label={`${visibleName(item)} ${item.title} 상세 열기`} onClick={event=>{event.stopPropagation();onOpen(item.case_id)}}><ChevronRight/></button></td></tr>})}</tbody>})}</table>{!items.length&&<Empty title={hasFilters?'조건에 맞는 사건이 없습니다':'착수된 사건이 없습니다'} description={hasFilters?'단계·기한·검색 조건을 초기화한 뒤 다시 확인해 주세요.':'문의·상담에서 착수를 완료하면 사건이 이 원장에 자동으로 표시됩니다.'} action={hasFilters?<Button variant="secondary" onClick={clearFilters}>조건 초기화</Button>:undefined}/>}</div>
    </section><aside className="surface case-operations-rail" aria-label="사건 운영 요약"><header><h2>운영 요약</h2><p>수치를 누르면 사건 원장이 바로 좁혀집니다.</p></header><section className="case-attention"><h3>우선 확인</h3><button type="button" className={attention==='overdue'?'active':''} aria-pressed={attention==='overdue'} onClick={()=>chooseAttention('overdue')}><span>기한 경과</span><b>{overdue}건</b><small>즉시 확인</small></button><button type="button" className={attention==='urgent'?'active':''} aria-pressed={attention==='urgent'} onClick={()=>chooseAttention('urgent')}><span>48시간 내</span><b>{urgent}건</b><small>오늘 우선</small></button><button type="button" className={attention==='missing-action'?'active':''} aria-pressed={attention==='missing-action'} onClick={()=>chooseAttention('missing-action')}><span>다음 행동 미지정</span><b>{missingAction}건</b><small>업무 지정</small></button></section><section><div className="case-rail-title"><h3>재해 유형</h3><span>{diseases.length}개 분류</span></div><div className="case-disease-ledger">{diseases.map(row=><button type="button" key={row.id} className={disease===row.id?'active':''} aria-pressed={disease===row.id} onClick={()=>setDisease(current=>current===row.id?'all':row.id)}><span>{diseaseLabels[row.id]??row.id}</span><i><em style={{width:`${total?Math.max(4,row.count/total*100):0}%`}}/></i><b>{row.count}건</b></button>)}</div></section><section><div className="case-rail-title"><h3>담당자 업무량</h3><span>우선업무 포함</span></div><div className="case-workload-list">{workload.map(row=><button type="button" key={row.name} className={owner===row.name?'active':''} aria-pressed={owner===row.name} onClick={()=>setOwner(current=>current===row.name?'all':row.name)}><span className="case-owner-mark" aria-hidden="true">{row.name[0]??'–'}</span><span><strong>{row.name}</strong><small>담당 {row.cases}건</small></span><b className={row.urgent?'has-urgent':''}>우선 {row.urgent}</b></button>)}</div></section></aside></div>
  </div>;
}

function Deadlines({onOpenCase}:{onOpenCase:(id:string)=>void}){const{data,error,loading,reload}=useRemote<any>('deadlines');if(loading)return<Loading/>;if(error)return<ErrorState error={error} retry={reload}/>;return <><PageTitle title="기한·일정" description="사건 기한과 상담 회신 일정을 한 작업함에서 우선순위로 확인합니다." actions={<Button variant="secondary" icon={<RefreshCw/>} onClick={reload}>새로고침</Button>}/><TodayCalendar/><div className="metric-strip"><div className="urgent"><span>기한 경과</span><strong>{data.summary.overdue}</strong><small>즉시 확인</small></div><div><span>48시간 이내</span><strong>{data.summary.urgent}</strong><small>오늘 우선 처리</small></div><div><span>7일 이내</span><strong>{data.summary.this_week}</strong><small>이번 주 계획</small></div><div><span>상담 회신</span><strong>{data.consultations.length}</strong><small>착수 전 문의 일정</small></div></div><div className="deadline-layout"><section className="surface"><div className="section-head"><div><h2>사건 기한 작업함</h2><p>기한 경과와 48시간 이내 업무를 먼저 표시합니다.</p></div></div><div className="work-list">{data.cases.map((item:any)=><button key={item.case_id} className="work-row" onClick={()=>onOpenCase(item.case_id)}><span className="date-block"><b>{new Date(item.due_at).getDate()}</b><small>{new Date(item.due_at).getMonth()+1}월</small></span><div><strong>{item.next_action??'다음 행동 확인'}</strong><p>{visibleName(item)} · {item.title}</p></div><Status value={item.urgency}/><span className="owner">{item.owner}</span><ChevronRight/></button>)}</div></section><aside className="surface"><div className="section-head"><div><h2>상담 회신 일정</h2><p>고객 전환 전 문의 일정입니다.</p></div></div><div className="schedule-list">{data.consultations.map((item:any)=><div key={item.inquiry_id}><CalendarClock/><div><strong>{visibleName(item)}</strong><p>{formatDate(item.next_contact_at)} · {item.owner??'미배정'}</p></div><Status value={item.status}/></div>)}</div></aside></div></>}

function ArchivePage(){const[q,setQ]=useState('');const[submitted,setSubmitted]=useState('');const{data,error,loading,reload}=useRemote<any>('archive',{q:submitted},submitted);return <><PageTitle title="통합 아카이브 검색" description="공공 판례·판정례와 검수된 자체 사례를 출처를 잃지 않고 검색합니다."/><form className="archive-search" onSubmit={e=>{e.preventDefault();setSubmitted(q)}}><Search/><input value={q} onChange={e=>setQ(e.target.value)} placeholder="질환, 신체 부위, 판단 이유 검색"/><Button type="submit">검색</Button></form>{loading?<Loading/>:error?<ErrorState error={error} retry={reload}/>:<div className="archive-layout"><section><div className="result-count">검색 결과 <b>{data.items.length}</b>건</div>{data.items.map((item:any)=><article className="archive-result" key={item.archive_id}><div><Status value={item.source_layer==='public'?'공공 자료':'자체 검수'}/><span>{item.source_type} · {item.source_id}</span></div><h2>{item.title}</h2><p>{item.summary}</p><footer>{item.reason_codes.map((code:string)=><span key={code}>{code}</span>)}<b>{item.outcome??'결과 없음'}</b></footer></article>)}</section><aside className="surface archive-guide"><h2>검색 원칙</h2><dl><dt>공공 자료</dt><dd>원 출처 ID와 링크를 유지합니다.</dd><dt>자체 자료</dt><dd>비식별과 사람 검수를 통과한 것만 검색합니다.</dd><dt>LLM 공급</dt><dd>reviewed C층 투영만 별도 사용합니다.</dd></dl></aside></div>}</>}

function LegacyArchiveAnalytics(){const{data,error,loading,reload}=useRemote<any>('archiveAnalytics');if(loading)return<Loading/>;if(error)return<ErrorState error={error} retry={reload}/>;const max=Math.max(...data.diseases.map((x:any)=>x.count),1);const percent=(value:number)=>data.summary.total?Math.round(value/data.summary.total*100):0;const least=data.diseases.at(-1);return <><PageTitle title="아카이브 축적 현황" description="사무소의 사건 경험이 얼마나 검수 가능한 판단 자료로 남았는지 품질과 빈틈을 함께 봅니다."/><section className="archive-healthline"><div><span>전체 판단 자료</span><b>{data.summary.total}건</b><small>공공 + 자체</small></div><div><span>자체 판단 카드</span><b>{data.summary.own_lessons}건</b><small>사무소 고유 자산</small></div><div><span>검수 대기</span><b>{data.summary.review_pending}건</b><small>사람 확인 필요</small></div><div><span>판단 준비 완료</span><b>{data.summary.decision_ready}건</b><small>검수·결과·이유 코드 충족</small></div></section><div className="archive-analysis-layout"><section className="surface archive-quality"><div className="section-head"><div><h2>검색 자산의 품질</h2><p>자료량보다 실제 착수 판단에 쓸 수 있는지를 먼저 봅니다.</p></div></div><div><article><header><span>사람 검수</span><b>{data.summary.reviewed} / {data.summary.total}</b></header><i><em style={{width:`${percent(data.summary.reviewed)}%`}}/></i><p>원문과 추출 요점을 사람이 확인한 자료</p></article><article><header><span>처분 결과 기록</span><b>{data.summary.with_outcome} / {data.summary.total}</b></header><i><em style={{width:`${percent(data.summary.with_outcome)}%`}}/></i><p>인정·불인정·기각 등 결과가 분류된 자료</p></article><article><header><span>판단 이유 코드</span><b>{data.summary.with_reasons} / {data.summary.total}</b></header><i><em style={{width:`${percent(data.summary.with_reasons)}%`}}/></i><p>다음 상담 질문으로 재사용할 이유 코드 보유</p></article></div></section><aside className="surface archive-next-build"><div className="section-head"><div><h2>다음 축적 우선순위</h2><p>현재 원장의 빈틈에서 정합니다.</p></div></div><ol><li><b>검수 대기 {data.summary.review_pending}건</b><span>원문과 요약을 확인해 검색 공급 여부를 확정합니다.</span></li><li><b>{least?`${diseaseLabels[least.disease_id]??least.disease_id} 표본 ${least.count}건`:'재해 유형 미분류'}</b><span>표본이 적은 재해 유형은 새 처분 때 이유 코드를 우선 남깁니다.</span></li><li><b>자체 판단 카드 {data.summary.own_lessons}건</b><span>실명 대신 요건·근거·착수 확인점이 남았는지 점검합니다.</span></li></ol></aside><section className="surface archive-distribution"><div className="section-head"><div><h2>재해 유형별 자료량</h2><p>많은 분야와 비어 있는 분야를 같은 눈금으로 비교합니다.</p></div></div><div className="rank-bars">{data.diseases.map((row:any)=><div key={row.disease_id}><span>{diseaseLabels[row.disease_id]??row.disease_id}</span><i><em style={{width:`${row.count/max*100}%`}}/></i><b>{row.count}건</b></div>)}</div></section><section className="surface"><div className="section-head"><div><h2>출처와 처분 결과</h2><p>공공 자료와 자체 검수 자료는 집계에서도 분리합니다.</p></div></div><div className="split-ledger"><div><h3>출처</h3>{data.layers.map((row:any)=><p key={row.source_layer}><Status value={row.source_layer==='public'?'공공 자료':'자체 검수'}/><b>{row.count}건</b></p>)}</div><div><h3>결과</h3>{data.outcomes.slice(0,8).map((row:any)=><p key={row.outcome}><span>{row.outcome}</span><b>{row.count}건</b></p>)}</div></div></section><section className="surface archive-reasons"><div className="section-head"><div><h2>자주 쓰는 판단 쟁점</h2><p>결론 숫자가 아니라 통과·탈락 이유를 축적합니다.</p></div></div><div className="reason-cloud">{data.reasons.map((row:any)=><span key={row.reason}>{row.reason}<b>{row.count}</b></span>)}</div></section></div><Notice tone="warning" title="분석값의 용도">과거 결과의 비율은 개별 사건의 승인 확률이 아닙니다. 자료 누락과 검토 방향을 찾는 보조 정보로만 사용합니다.</Notice></>}

function ArchiveAnalytics(){
  const[dataset,setDataset]=useState<ArchiveDataset>('all');
  const{data,error,loading,reload}=useRemote<any>('archiveAnalytics',{dataset},dataset);
  if(loading)return<Loading/>;if(error)return<ErrorState error={error} retry={reload}/>;
  const total=Number(data.summary.total??0);const percent=(value:number)=>total?Math.round(Number(value)/total*100):0;
  const maxOutcome=Math.max(...data.outcomes.map((row:any)=>Number(row.count)),1);
  const reasonName=(value:string)=>({APPEAL_REJECTED:'상고 이유 불충족',CAUSATION:'상당인과관계',WORK_LOAD:'업무 부담',ALTERNATIVE_CAUSE:'경합·다른 원인',MEDICAL_EVIDENCE:'의학적 근거',EVIDENCE_GAP:'입증 부족',TIMELINE:'발병·악화 시점',CAUSAL_YES:'업무관련성 인정',CAUSAL_NO:'업무관련성 부족',LOAD_YES:'신체부담 인정',LOAD_NO:'신체부담 부족'}[value]??value);
  const sourceName=(value:string)=>({comwel_court_web:'법원 판례',law_prec_comwel:'산재보험 판례',comwel_jilbyung_web:'질병판정위 결정',comwel_simsa_web:'심사 결정',office_knowledge_card:'사무소 판단 카드','자체 lesson':'기존 자체 사례'}[value]??value);
  return <div className="archive-report-page">
    <PageTitle title="아카이브 통계" description="전체·공공·자체 자료를 섞지 않고, 결과 분포와 원문 이유의 축적 품질을 각각 확인합니다."/>
    <nav className="archive-scope-nav report" aria-label="통계 자료 구분">{(['all','public','office'] as const).map(value=><button key={value} className={dataset===value?'active':''} aria-current={dataset===value?'page':undefined} onClick={()=>setDataset(value)}><span>{value==='all'?'전체 통계':value==='public'?'공공데이터 통계':'자체 아카이브 통계'}</span><b>{value===dataset?Number(data.summary.total).toLocaleString('ko-KR'):'보기'}</b></button>)}</nav>
    <section className="archive-report">
      <header className="archive-report-mast"><div><span>{dataset==='all'?'ALL ARCHIVE':dataset==='public'?'PUBLIC DATA':'OFFICE KNOWLEDGE'}</span><h2>{total.toLocaleString('ko-KR')}건의 판단 자료</h2><p>{dataset==='public'?'공공 출처별 본문 확보 수준과 처분 결과 분류를 봅니다.':dataset==='office'?'사무소 사건 경험이 검수 가능한 판단 카드로 남았는지 봅니다.':'공공 자료와 사무소 지식의 규모는 합산하되 품질은 출처별로 분리합니다.'}</p></div><div><span>과거 유리 결과 구성</span><b>{data.summary.favorable_rate==null?'미산출':`${Number(data.summary.favorable_rate).toFixed(1)}%`}</b><small>분류 표본 {Number(data.summary.classified??0).toLocaleString('ko-KR')}건 · 승인 예측값 아님</small></div></header>

      <div className="archive-report-grid">
        <section className="archive-quality-ledger"><header><span>DATA QUALITY</span><h3>검색 자산 완성도</h3></header>{[
          ['원문 판단 이유',data.summary.with_reason_text,'판결·판정 이유 전문이 구조화된 자료'],
          ['관련 법률 조항',data.summary.with_legal,'법령과 조문이 연결된 자료'],
          ['처분 결과 분류',data.summary.with_outcome,'인정·불인정·기각 등 결과가 있는 자료'],
          ['판단 코드',data.summary.with_reasons,'다음 검색에 재사용할 근거 코드가 있는 자료'],
          ['사람 검수',data.summary.reviewed,'원문과 요약을 사람이 확인한 자료']
        ].map(([label,value,description])=><article key={String(label)}><div><b>{String(label)}</b><span>{Number(value).toLocaleString('ko-KR')} / {total.toLocaleString('ko-KR')}</span></div><i><em style={{width:`${percent(Number(value))}%`}}/></i><p>{String(description)}</p></article>)}</section>

        <section className="archive-outcome-report"><header><span>DECISION OUTCOMES</span><h3>처분 결과 구성</h3></header><div>{data.outcomes.map((row:any)=><div key={row.outcome}><span>{row.outcome}</span><i><em style={{width:`${Number(row.count)/maxOutcome*100}%`}}/></i><b>{Number(row.count).toLocaleString('ko-KR')}</b></div>)}</div></section>

        <section className="archive-source-report"><header><span>SOURCE COVERAGE</span><h3>출처별 원문 이유 보유</h3></header><table><thead><tr><th>출처</th><th>자료</th><th>이유 전문</th><th>보유율</th></tr></thead><tbody>{data.sources.map((row:any)=><tr key={row.source_type}><td>{sourceName(row.source_type)}</td><td>{Number(row.count).toLocaleString('ko-KR')}</td><td>{Number(row.with_reason).toLocaleString('ko-KR')}</td><td>{row.count?Math.round(Number(row.with_reason)/Number(row.count)*100):0}%</td></tr>)}</tbody></table></section>

        <section className="archive-reason-report"><header><span>WHY IT DECIDED</span><h3>유리·불리 판단 근거</h3></header><div><article><h4>유리 결과</h4>{data.favorableReasons.length?<ol>{data.favorableReasons.map((row:any)=><li key={row.reason}><span>{reasonName(row.reason)}</span><b>{row.count}</b></li>)}</ol>:<p>구조화된 근거가 없습니다.</p>}</article><article><h4>불리 결과</h4>{data.unfavorableReasons.length?<ol>{data.unfavorableReasons.map((row:any)=><li key={row.reason}><span>{reasonName(row.reason)}</span><b>{row.count}</b></li>)}</ol>:<p>구조화된 근거가 없습니다.</p>}</article></div></section>

        <section className="archive-law-report"><header><span>LEGAL BASIS</span><h3>자주 연결된 법률 조항</h3></header>{data.laws.length?<ol>{data.laws.map((row:any)=><li key={row.citation}><span>{row.citation}</span><b>{row.count}</b></li>)}</ol>:<p>원문에서 구조화된 법률 조항이 아직 없습니다.</p>}</section>

        <section className="archive-disease-report"><header><span>CASE MIX</span><h3>재해 유형별 자료</h3></header><div>{data.diseases.map((row:any)=><p key={row.disease_id}><span>{diseaseLabels[row.disease_id]??row.disease_id}</span><b>{Number(row.count).toLocaleString('ko-KR')}</b></p>)}</div></section>
      </div>

      {(dataset==='office'||dataset==='all')&&<section className="archive-pipeline-report"><header><div><span>OFFICE PIPELINE</span><h3>사건에서 판단 카드로 넘어가지 않은 기록</h3></div><p>자체 아카이브는 사건 수가 아니라 판단 카드 연결 여부로 관리합니다.</p></header><table><thead><tr><th>사건</th><th>재해 유형</th><th>진행 단계</th><th>판단 카드</th><th>검수</th></tr></thead><tbody>{data.pipeline.map((row:any)=><tr key={row.case_id}><td>{row.title}</td><td>{diseaseLabels[row.disease_id]??row.disease_id}</td><td>{row.stage}</td><td>{row.card_count}건</td><td>{row.reviewed?'완료':'미연결·대기'}</td></tr>)}</tbody></table></section>}
    </section>
    <Notice tone="warning" title="통계의 해석 범위">과거 처분 결과의 비율은 개별 사건의 승인 확률이 아닙니다. 표본 구성과 원문 누락을 함께 확인하고 상담 질문·입증 계획을 세우는 보조 자료로 사용합니다.</Notice>
  </div>;
}

function Marketing({section,onSection}:{section:MarketingSection;onSection:(section:MarketingSection)=>void}){
  const{data,error,loading,reload}=useRemote<any>('marketing');
  const tab=section;
  const[watchOpen,setWatchOpen]=useState(false);const[message,setMessage]=useState('');const[refreshing,setRefreshing]=useState(false);const[newsLimit,setNewsLimit]=useState(12);
  if(loading)return<Loading/>;if(error)return<ErrorState error={error} retry={reload}/>;
  const saveCandidate=async(n:any,kind:'content_idea'|'keyword')=>{const label=kind==='content_idea'?n.title:(n.keywords[0]??n.title);await requestApi('createMarketingCandidate',{idempotencyKey:crypto.randomUUID(),body:{kind,newsId:n.news_id,label}});setMessage(kind==='content_idea'?'콘텐츠 글감 검토함에 저장했습니다.':'광고 키워드 후보 검토함에 저장했습니다.');reload()};
  const addWatch=async(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();const f=new FormData(e.currentTarget);await requestApi('createMarketingWatch',{idempotencyKey:crypto.randomUUID(),body:{source:f.get('source'),keyword:f.get('keyword')}});setWatchOpen(false);setMessage('뉴스 수집 조건을 등록했습니다.');reload()};
  const openMap=(url?:string)=>{if(!url)return;if(window.chiyu)void window.chiyu.openExternalHttps(url);else window.open(url,'_blank','noopener,noreferrer')};
  const refreshNews=async()=>{setRefreshing(true);setMessage('');try{const result=await requestApi<any>('refreshNews');setMessage(`뉴스 ${result.fetched_count}건을 확인해 새 기사 ${result.inserted_count}건을 저장했습니다.`);reload()}catch(err){setMessage(`수집 실패: ${(err as Error).message}`)}finally{setRefreshing(false)}};
  const titles={overview:['마케팅 현황','광고비·문의·지역광고·뉴스에서 지금 확인할 일을 모았습니다.'],keywords:['마케팅 키워드 분석','팀 분석 모듈과 네이버 광고비, 문의·착수 데이터를 같은 키워드로 연결합니다.'],banners:['현수막·지역광고','게시 위치·기간·비용과 실제 문의 연결을 한 원장에서 관리합니다.'],news:['산재 뉴스·글감','등록한 뉴스사·기관과 키워드로 기사를 수집해 글감과 광고 후보로 보냅니다.']} as const;
  return <><PageTitle title={titles[tab][0]} description={titles[tab][1]} actions={tab==='news'&&data.canManage?<Button icon={<RefreshCw className={refreshing?'spin':''}/>} onClick={refreshNews} disabled={refreshing}>{refreshing?'뉴스 수집 중':'뉴스 지금 수집'}</Button>:undefined}/>
    <div className="tabs marketing-tabs"><button className={tab==='overview'?'active':''} onClick={()=>onSection('overview')}><LayoutDashboard/>마케팅 현황</button><button className={tab==='keywords'?'active':''} onClick={()=>onSection('keywords')}><BarChart3/>마케팅 키워드 분석</button><button className={tab==='banners'?'active':''} onClick={()=>onSection('banners')}><MapPin/>현수막·지역광고</button><button className={tab==='news'?'active':''} onClick={()=>onSection('news')}><Newspaper/>산재 뉴스·글감</button></div>
    {message&&<Notice tone={message.startsWith('수집 실패')?'danger':'success'} title={message.startsWith('수집 실패')?'처리하지 못했습니다':'처리 완료'}>{message}</Notice>}
    {tab==='overview'&&<><div className="metric-strip marketing-metrics"><div><span>이번 집계 광고비</span><strong>{data.summary.ad_cost.toLocaleString()}원</strong><small>키워드 원장 기준</small></div><div><span>광고 연결 문의</span><strong>{data.summary.inquiries}</strong><small>유입 ID가 확인된 건</small></div><div><span>정식 착수</span><strong>{data.summary.engagements}</strong><small>상담과 착수를 구분</small></div><div><span>검토 대기 후보</span><strong>{data.summary.review_candidates}</strong><small>자동 광고 등록 안 함</small></div></div>
      <div className="marketing-overview"><section className="surface"><div className="section-head"><div><h2>지금 할 마케팅 업무</h2><p>성과와 일정에서 사람의 확인이 필요한 항목입니다.</p></div></div><div className="marketing-actions"><button onClick={()=>onSection('banners')}><MapPin/><div><strong>게시 중·예약 현수막 {data.summary.active_banners}곳 확인</strong><p>게시 기간, 소재 버전과 연결 문의를 함께 봅니다.</p></div><ChevronRight/></button><button onClick={()=>onSection('keywords')}><BarChart3/><div><strong>키워드별 문의당 비용 점검</strong><p>노출보다 문의와 착수 연결을 우선합니다.</p></div><ChevronRight/></button><button onClick={()=>onSection('news')}><Newspaper/><div><strong>새 뉴스에서 글감 선별</strong><p>{data.watches.length}개 수집 조건 · 사람 검토 후 사용</p></div><ChevronRight/></button></div></section>
        <aside className="surface candidate-rail"><div className="section-head"><div><h2>후보 검토함</h2><p>뉴스에서 보낸 글감과 키워드입니다.</p></div></div>{data.candidates.length?data.candidates.map((c:any)=><div className="candidate-row" key={c.candidate_id}><span>{c.kind==='content_idea'?'글감':'키워드'}</span><div><strong>{c.label}</strong><p>{c.source} · {c.title}</p></div><Status value={c.status}/></div>):<Empty title="검토 후보가 없습니다" description="산재 뉴스에서 글감 또는 키워드 후보를 저장해 보세요."/>}</aside></div></>}
    {tab==='keywords'&&<section className="surface"><div className="section-head"><div><h2>네이버 검색광고 연결</h2><p>검색량만이 아니라 문의와 착수까지 같은 키워드 ID로 봅니다.</p></div><span className="module-slot">팀 키워드 모듈 연결 예정</span></div><div className="table-scroll"><table><thead><tr><th>키워드</th><th>그룹</th><th>노출</th><th>클릭</th><th>비용</th><th>문의</th><th>착수</th><th>문의당 비용</th><th>상태</th></tr></thead><tbody>{data.keywords.map((k:any)=><tr key={k.keyword_id}><td><strong>{k.keyword}</strong></td><td>{k.group_name}</td><td>{k.impressions.toLocaleString()}</td><td>{k.clicks}</td><td>{k.cost.toLocaleString()}원</td><td>{k.inquiries}</td><td>{k.engagements}</td><td>{k.inquiries?`${Math.round(k.cost/k.inquiries).toLocaleString()}원`:'–'}</td><td><Status value={k.status}/></td></tr>)}</tbody></table></div></section>}
    {tab==='banners'&&<section className="surface"><div className="section-head"><div><h2>현수막 자리 원장</h2><p>1순위와 예비 자리를 구분하고 게시 중인 자리는 잠금 상태로 봅니다.</p></div></div><div className="banner-list">{data.banners.map((b:any)=><article key={b.banner_id}><div className="banner-rank"><b>{b.priority}</b><span>순위</span></div><div><span className="district">{b.district}</span><strong>{b.location_name}</strong><p>{b.starts_on?`${formatShortDate(b.starts_on)} — ${formatShortDate(b.ends_on)}`:'게시 기간 미정'} · 소재 {b.creative_version??'미배정'}</p></div><dl><dt>월 비용</dt><dd>{b.monthly_cost.toLocaleString()}원</dd><dt>연결 문의</dt><dd>{b.inquiries}건</dd></dl><Status value={b.status}/><Button variant="quiet" onClick={()=>openMap(b.map_url)}>지도 확인</Button></article>)}</div></section>}
    {tab==='news'&&<>{data.latestRun&&<Notice tone={data.latestRun.status==='completed'?'success':'warning'} title="최근 실제 수집 결과">{formatDate(data.latestRun.finished_at)} · 조건 {data.latestRun.watch_count}개 · 확인 {data.latestRun.fetched_count}건 · 새 저장 {data.latestRun.inserted_count}건{data.latestRun.errors.length?` · 실패 ${data.latestRun.errors.length}개`:''}</Notice>}<section className="surface news-watch"><div className="section-head"><div><h2>뉴스 수집 조건</h2><p>원하는 공식기관·뉴스사와 키워드 조합으로 Google 뉴스 RSS를 서버에서 검색합니다.</p></div>{data.canManage&&<Button variant="secondary" icon={<Plus/>} onClick={()=>setWatchOpen(v=>!v)}>수집 조건 등록</Button>}</div>{watchOpen&&<form onSubmit={addWatch}><label><span>뉴스사·기관</span><input name="source" required placeholder="예: 고용노동부"/></label><label><span>검색 키워드</span><input name="keyword" required placeholder="예: 산재보험"/></label><Button type="submit">등록</Button></form>}<div className="watch-chips">{data.watches.map((w:any)=><span key={w.watch_id}><b>{w.source}</b>{w.keyword}<small>{w.last_checked_at?`${formatDate(w.last_checked_at)} 확인`:(w.enabled?'수집 대기':'중지')}</small></span>)}</div></section><div className="news-grid">{data.news.slice(0,newsLimit).map((n:any)=><article className="news-card" key={n.news_id}><header><b>{n.source}</b><time>{formatDate(n.published_at)}</time></header><h2>{n.title}</h2><p>{n.summary}</p><div className="tag-row">{n.keywords.map((k:string)=><span key={k}>{k}</span>)}</div><footer>{n.source_url&&<Button variant="quiet" onClick={()=>openMap(n.source_url)}>원문 보기</Button>}<Button variant="secondary" onClick={()=>saveCandidate(n,'content_idea')}>글감 저장</Button><Button variant="quiet" onClick={()=>saveCandidate(n,'keyword')}>키워드 후보</Button></footer></article>)}</div>{data.news.length>newsLimit&&<div className="load-more"><Button variant="secondary" onClick={()=>setNewsLimit(limit=>limit+12)}>기사 12건 더 보기</Button><span>{newsLimit} / {data.news.length}건 표시</span></div>}</>}
  </>;
}

function LeadsAnalytics(){const{data,error,loading,reload}=useRemote<any>('analytics');if(loading)return<Loading/>;if(error)return<ErrorState error={error} retry={reload}/>;const max=Math.max(...data.sources.map((x:any)=>x.inquiries),1);return <><PageTitle title="문의·고객 유입" description="어떤 경로의 문의가 상담과 정식 착수로 이어졌는지 구분합니다."/><div className="funnel-strip"><div><span>전체 문의</span><b>{data.funnel.inquiries}</b></div><ArrowRight/><div><span>상담·검토</span><b>{data.funnel.consulted}</b></div><ArrowRight/><div><span>정식 착수</span><b>{data.funnel.converted}</b></div></div><div className="analytics-layout"><section className="surface"><div className="section-head"><div><h2>유입 경로별 문의와 착수</h2><p>문의가 많아도 착수로 이어지지 않는 경로를 구분합니다.</p></div></div><div className="horizontal-chart">{data.sources.map((row:any)=><div key={row.source}><span>{row.source}</span><div><i style={{width:`${row.inquiries/max*100}%`}}/><em style={{width:`${row.converted/max*100}%`}}/></div><b>{row.inquiries} / {row.converted}</b></div>)}</div><div className="chart-key"><span><i/>문의</span><span><i className="engaged"/>착수</span></div></section><section className="surface"><div className="section-head"><div><h2>사건 진행 분포</h2><p>현재 권한에서 보이는 사건 기준입니다.</p></div></div><div className="stage-list">{data.stages.map((s:any)=><div key={s.stage}><Status value={s.stage}/><b>{s.count}건</b></div>)}</div></section></div></>}

function RevenueAnalytics(){const{data,error,loading,reload}=useRemote<any>('revenueAnalytics');if(loading)return<Loading/>;if(error)return<ErrorState error={error} retry={reload}/>;const max=Math.max(...data.monthly.flatMap((x:any)=>[x.billed,x.received]),1);return <><PageTitle title="매출·수납" description="사건별 청구와 실제 수납, 미수·연체를 분리해 확인합니다."/><div className="metric-strip"><div><span>청구액</span><strong>{data.summary.billed.toLocaleString()}원</strong><small>청구 기록 합계</small></div><div><span>수납액</span><strong>{data.summary.received.toLocaleString()}원</strong><small>입금 확인 기준</small></div><div><span>미수액</span><strong>{data.summary.outstanding.toLocaleString()}원</strong><small>미수·연체 합계</small></div><div className="urgent"><span>연체액</span><strong>{data.summary.overdue.toLocaleString()}원</strong><small>즉시 확인</small></div></div><div className="revenue-layout"><section className="surface"><div className="section-head"><div><h2>월별 청구와 수납</h2><p>청구와 현금 유입을 같은 값으로 보지 않습니다.</p></div></div><div className="revenue-chart">{data.monthly.map((row:any)=><div key={row.period}><span>{row.period}</span><div><i style={{height:`${Math.max(4,row.billed/max*100)}%`}}/><em style={{height:`${Math.max(4,row.received/max*100)}%`}}/></div><small>청구 {row.billed.toLocaleString()} · 수납 {row.received.toLocaleString()}</small></div>)}</div><div className="chart-key"><span><i/>청구</span><span><i className="engaged"/>수납</span></div></section><section className="surface"><div className="section-head"><div><h2>최근 수납 원장</h2><p>사건과 고객 실명에 연결된 거래입니다.</p></div></div><div className="payment-list">{data.items.map((item:any)=><div key={item.payment_id}><div><strong>{visibleName(item)} · {item.title}</strong><p>{item.memo??item.kind} · {item.method??'수납 전'}</p></div><b>{item.amount.toLocaleString()}원</b><Status value={item.status}/></div>)}</div></section></div></>}

function Imports(){const{data,error,loading,reload}=useRemote<any>('imports');const[file,setFile]=useState<File|null>(null);const[busy,setBusy]=useState(false);const[message,setMessage]=useState('');const stage=async()=>{if(!file)return;setBusy(true);setMessage('');try{const content=await file.text();await requestApi('stageImport',{body:{filename:file.name,content}});setMessage('검증함에 적재했습니다. 오류행은 버리지 않고 남겼습니다.');reload()}catch(e){setMessage((e as Error).message)}finally{setBusy(false)}};return <><PageTitle title="자료 가져오기" description="CSV 행을 먼저 검증함에 적재한 뒤 오류·중복 후보를 확인하고 확정합니다."/><div className="import-layout"><section className="surface upload-panel"><Upload/><h2>CSV 파일 선택</h2><p>열 이름: 표시이름, 연락처, 유입경로, 직종, 문의유형. Excel은 다음 파서 단계에서 연결합니다.</p><label className="file-picker"><input type="file" accept=".csv,text/csv" onChange={e=>setFile(e.target.files?.[0]??null)}/><FileSpreadsheet/><span>{file?'다른 파일 선택':'파일 찾아보기'}</span></label>{file&&<div className="selected-file"><FileSpreadsheet/><span><b>{file.name}</b><small>{Math.ceil(file.size/1024)} KB</small></span></div>}<Button disabled={!file||busy} onClick={stage}>{busy?'검증 중':'검증함에 적재'}</Button>{message&&<p className="inline-message">{message}</p>}</section><section className="surface"><div className="section-head"><div><h2>가져오기 이력</h2><p>확정되지 않은 행도 상태와 원인을 보존합니다.</p></div></div>{loading?<Loading/>:error?<ErrorState error={error} retry={reload}/>:data.items.length?<div className="batch-list">{data.items.map((b:any)=><div key={b.batch_id}><FileSpreadsheet/><div><strong>{b.filename}</strong><p>{formatDate(b.created_at)} · 전체 {b.total_rows}행</p></div><Status value={b.status}/><span>준비 {b.ready_rows} · 오류 {b.invalid_rows}</span>{b.status==='staged'&&<Button variant="secondary" onClick={async()=>{await requestApi('commitImport',{id:b.batch_id,idempotencyKey:crypto.randomUUID()});reload()}}>준비행 확정</Button>}</div>)}</div>:<Empty title="가져오기 이력이 없습니다" description="가명 CSV로 검증 흐름을 먼저 시험해 보세요."/>}</section></div></>}

function Forms(){
  const{data,error,loading,reload}=useRemote<any>('forms');
  const[draft,setDraft]=useState<{schemaId:string;version:number;title:string;fieldLabel:string;fields:any[]}|null>(null);
  if(loading)return<Loading/>;if(error)return<ErrorState error={error} retry={reload}/>;
  const create=async(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();const f=new FormData(e.currentTarget);const fields=draft?.fields?.length?draft.fields.map((field,index)=>index===0?{...field,label:f.get('fieldLabel')}:field):[{fieldKey:'custom.memo',label:f.get('fieldLabel'),type:'long_text',requiredAt:'never',sensitivityTier:'A',llmAllowed:false,retentionPolicy:'case_plus_3y'}];await requestApi('createForm',{body:{schemaId:f.get('schemaId'),version:Number(f.get('version')),title:f.get('title'),status:'draft',fields}});setDraft(null);reload()};
  const newDraft=()=>setDraft({schemaId:'office.custom',version:1,title:'',fieldLabel:'',fields:[]});
  return <><PageTitle title="업무 양식" description="사무소별 입력 양식을 버전으로 관리하며 발행본은 수정하지 않습니다." actions={<Button icon={<Plus/>} onClick={newDraft}>새 양식 초안</Button>}/>{draft&&<form key={`${draft.schemaId}-${draft.version}`} className="surface inline-editor" onSubmit={create}><div className="section-head"><div><h2>{draft.fields.length?'새 버전 복제':'양식 초안'}</h2><p>정책 검사를 통과한 뒤 별도 발행합니다.</p></div><button className="icon-button" type="button" onClick={()=>setDraft(null)}><X/></button></div><div className="field-grid"><label><span>양식 ID</span><input name="schemaId" required defaultValue={draft.schemaId}/></label><label><span>버전</span><input name="version" required type="number" min="1" defaultValue={draft.version}/></label><label><span>양식 이름</span><input name="title" required defaultValue={draft.title} placeholder="예: 추가 상담 기록"/></label><label><span>첫 필드 이름</span><input name="fieldLabel" required defaultValue={draft.fieldLabel} placeholder="예: 추가 메모"/></label></div><div className="form-footer"><Button variant="quiet" onClick={()=>setDraft(null)}>취소</Button><Button type="submit">초안 저장</Button></div></form>}<div className="form-cards">{data.items.map((f:any)=><article className="surface" key={`${f.schema_id}-${f.version}`}><header><FilePenLine/><Status value={f.status}/></header><h2>{f.title}</h2><p>{f.schema_id} · v{f.version}</p><div>{f.definition.fields.map((field:any)=><span key={field.fieldKey}>{field.label}<small>{field.sensitivityTier}</small></span>)}</div><footer><Button variant="secondary" onClick={()=>setDraft({schemaId:f.schema_id,version:f.version+1,title:f.title,fieldLabel:f.definition.fields[0]?.label??'추가 메모',fields:f.definition.fields})}>복제하여 새 버전</Button></footer></article>)}</div></>;
}

function SecurityCenter({session}:{session:Session}){const{data,error,loading,reload}=useRemote<any>('securityCenter');if(loading)return<Loading/>;if(error)return<ErrorState error={error} retry={reload}/>;return <><PageTitle title="계정·기기 안전센터" description="사용 계정, 최근 접속 IP와 네트워크 구역을 확인하되 GPS 이동 경로는 만들지 않습니다."/><div className="security-summary"><div><ShieldCheck/><span><b>{data.devices.filter((d:any)=>d.status==='active').length}</b> 정상 기기</span></div><div><KeyRound/><span><b>{data.alerts.pending_devices}</b> 승인 대기</span></div><div><MapPin/><span><b>0</b> GPS 수집</span></div><div><Activity/><span><b>{data.alerts.external_devices}</b> 외부망 확인</span></div></div><div className="security-layout"><section className="surface"><div className="section-head"><div><h2>등록 기기와 접속 위치</h2><p>최근 접속 IP 한 건과 office·vpn·external 구역만 보존합니다.</p></div></div><div className="device-list">{data.devices.map((d:any)=><div key={d.device_id}><div className={`device-icon ${d.status}`}><KeyRound/></div><div><strong>{d.name}</strong><p>{d.actor_name??'사용자 미지정'} · IP {d.last_ip??'미확인'} · {formatDate(d.last_seen_at)}</p></div><Status value={d.network_zone}/><Status value={d.status}/>{d.status==='pending'?<Button variant="secondary" onClick={async()=>{await requestApi('approveDevice',{id:d.device_id,body:{actorId:data.actors.find((a:any)=>a.role==='staff')?.actor_id??session.actor.id}});reload()}}>승인</Button>:d.device_id!==session.device.id&&d.status!=='revoked'?<Button variant="danger" onClick={async()=>{await requestApi('revokeDevice',{id:d.device_id});reload()}}>폐기</Button>:<span className="current-device">{d.device_id===session.device.id?'현재 기기':'–'}</span>}</div>)}</div></section><aside className="surface"><div className="section-head"><div><h2>최근 운영자 조치</h2><p>사유와 시각을 변경 불가 로그로 남깁니다.</p></div></div><div className="audit-list">{data.audit.map((a:any)=><div key={a.audit_id}><span/><div><strong>{a.action}</strong><p>{a.object_type} · {a.reason??'사유 없음'}</p></div><time>{formatDate(a.at)}</time></div>)}</div><Notice tone="info" title="위치정보 최소화">IP는 최근 값만 보존합니다. 도시 추정·GPS·이동 경로는 수집하지 않으며 위치 표시는 사무실·VPN·외부망 구역입니다.</Notice></aside></div></>}
