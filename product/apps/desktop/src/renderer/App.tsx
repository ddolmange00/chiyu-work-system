import { OfficeMarketingPanel } from './OfficeMarketingPanel.js';
import { OfficeMarketingReport } from './OfficeMarketingReport.js';
import { OfficeNote } from './OfficeNote.js';
import { officeBridge } from './OfficeConnection.js';
const officeMode = Boolean(officeBridge);
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import {
  Activity, AlertTriangle, ArrowLeft, ArrowRight, BarChart3, BriefcaseBusiness, CalendarClock,
  Check, CheckCircle2, ChevronLeft, ChevronRight, Database, FilePenLine, FileSpreadsheet, House, Inbox, KeyRound,
  LayoutDashboard, LockKeyhole, MapPin, Megaphone, Menu, Newspaper, PanelLeftClose, PanelLeftOpen, Plus, RefreshCw, Search, Settings,
  ShieldCheck, Sparkles, Trash2, Upload, UsersRound, X, Eye, EyeOff } from 'lucide-react';
import { formatKoreanMobile } from '@chiyu/domain';
import { requestApi, ApiRequestError } from './api.js';
import { IntegratedArchive, type ArchiveDataset } from './IntegratedArchive.js';
import {
  IntegratedCaseDetail, IntegratedEngagement, TodayBriefing, TodayCalendar
} from './IntegratedPanels.js';
import { DOCUMENT_SOURCES, fillCaseDocuments, type CustomDocument, type DocumentOverride, type DocumentSettings, type DocumentSource } from './caseDocuments.js';
import { RecordDeleteDialog } from './RecordDeleteDialog.js';
import { AdsPage } from './adSetup.js';
import { TemplateCanvas } from './TemplateCanvas.js';
import { diseaseLabels, inquirySources, LOST_REASON_OPTIONS, statusLabels, toLocalInput } from './labels.js';
import { AnalysisAssumptionsEditor, BidCapsWidget, ChannelCostEditor, KeywordAnalysis, KeywordBudgetPlanner, KeywordFilters, KeywordMarketStats, LimitAdvice, ManagementAnalysis, MarketingLimitsEditor, PipelineStrip, PublicDataAnalysis, SalesAnalysis, useAdSpend } from './analysisPages.js';
import {
  ActionsWidget, adSpendFrom, AlertsWidget, BidSimulator, BriefingWidget, BudgetPlanner, ChannelLedger, ChannelPlanTable, DataStatusRow,
  engineSay, FreshnessBar, KeywordCharts, KeywordDetailDialog, KeywordEconomics, KinOpportunities, KpiStrip,
  MarketingArchiveFolder, MarketingFreshnessProvider, OtherChannelsWorkspace, PlaceWorkspace, RecommendationsWidget,
  trackedUrl, TrafficTrend, useFreshness, useSharedAnalysis, type Tracking
} from './marketingChannels.js';

type MarketingView = 'summary'|'analysis'|'keywords'|'ads'|'knowledge'|'place'|'etc'|'ai'|'report'|'public-data'|'settings';
type Page = 'today'|'consultations'|'consultation-detail'|'new-inquiry'|'engagement'|'cases'|'case-detail'|'deadlines'|'archive'|'marketing-overview'|'analytics-leads'|'analytics-revenue'|'imports'|'forms'|'security'|'system';
type Session = {actor:{id:string;displayName:string;role:'owner'|'staff'};device:{id:string;name:string;status:string;networkZone:string};vault:{status:string;aLayer:string;bLayer:string}};
type Inquiry = {inquiry_id:string;display_alias:string;display_name?:string;phone_last4:string;phone_display?:string;pii_masked?:boolean;consultation_note?:string;source:string;referrer_name?:string;source_detail?:string;disease_detail?:string;received_at?:string;consulted_at?:string;search_keyword?:string|null;campaign_code?:string|null;lost_reason?:string|null;first_response_at?:string|null;occupation_hint?:string;disease_hint?:string;status:string;next_contact_at?:string;created_at:string;owner?:string};
type CaseRow = {case_id:string;title:string;disease_id:string;stage:string;next_action?:string;due_at?:string;agreement_at:string;intake_at:string;customer_id:string;display_alias:string;display_name?:string;phone_last4:string;phone_display?:string;owner:string};

// 유입 경로 보기는 새 문의 폼과 수정 폼이 같아야 한다. 한 곳에서만 고친다.
// 유입 경로. 「온라인」과 「네이버 검색」, 「광고」와 「현수막」이 겹쳐 무엇을 고를지 애매했다.
// 사무소가 실제로 부르는 이름으로 맞추고(2026-09-08), 경로마다 더 물을 것을 따로 받는다 —
// 「홍보」로만 적어 두면 무슨 홍보였는지 나중에 알 수 없다.
const sourceDetailLabels:Record<string,string>={'지인소개':'소개해 주신 분','영업':'영업사원 이름','홍보':'어떤 홍보였는지','온라인':'어디서 보셨는지','플레이스':'어떤 검색어로 찾으셨는지','지하철':'어느 역·노선','기타':'어떻게 알고 오셨는지'};
const sourceDetailHints:Record<string,string>={'지인소개':'예: 김철수','영업':'예: 박영업','홍보':'예: 현수막·전단·버스 광고','온라인':'예: 네이버 검색·블로그·유튜브','플레이스':'예: 네이버 지도에서 보고 전화','지하철':'예: 2호선 신도림역','기타':'예: 병원에서 안내받음'};
/** 오늘 날짜를 date 입력칸이 받는 모양(2026-09-08)으로. 시간대를 건드리지 않는다. */
function todayInputValue():string{const now=new Date();return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`}
function dateInputValue(value?:string|null):string{if(!value)return todayInputValue();const date=new Date(value);if(Number.isNaN(date.valueOf()))return todayInputValue();return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`}

// 문의가 밟는 상태. 착수 전환(converted)은 사건이 실제로 생겼다는 뜻이라 손으로 고르지 않는다.
const inquiryStatusChoices=['new','consulted','engagement_review','not_engaged','closed'];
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
// 문의가 며칠 묵었는지. 날짜만 있으면 오래된 것이 눈에 띄지 않는다.
const elapsedLabel=(value?:string)=>{
  if(!value)return '';
  const days=Math.floor((Date.now()-new Date(value).getTime())/86_400_000);
  return days<=0?'오늘 접수':days===1?'어제 접수':`${days}일 지남`;
};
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

// 좌측 메뉴는 다섯 묶음, 화면 아홉. 시안 확정본(2026-09-02)을 그대로 따른다.
// 불복 대응은 독립 메뉴가 아니라 사건 상세 안에서 열리고, AI 는 전용 화면과 각 화면의 옆 패널 양쪽에 붙는다.
const navGroups=[
  {label:'업무',items:[['today','오늘 할 일',House],['consultations','문의·상담',Inbox],['cases','사건 운영',BriefcaseBusiness],['deadlines','기한·일정',CalendarClock]]},
  {label:'지식',items:[['archive','아카이브',Search]]},
  {label:'성장',items:[['marketing-overview','마케팅',Megaphone]]},
  {label:'경영',items:[['analytics-revenue','경영 분석',BarChart3]]},
  {label:'관리',items:[['system','설정',Settings]]}
] as const;

// Ctrl+1~9 가 가리키는 화면. 사이드바에 보이는 순서와 같아야 하므로 여기서 한 번만 정한다.
const shortcutPages=navGroups.flatMap(group=>group.items.map(item=>item[0])) as readonly Page[];

export function App(){
  const[page,setPage]=useState<Page>('today');const[selectedInquiry,setSelectedInquiry]=useState<Inquiry|null>(null);const[selectedCase,setSelectedCase]=useState<string|null>(null);const[navOpen,setNavOpen]=useState(false);
  const[navFolded,setNavFolded]=useState(()=>localStorage.getItem('chiyu.nav.folded')==='1');
  const[marketingView,setMarketingView]=useState<MarketingView>('summary');
  const session=useRemote<Session>('session');

  // ── Windows 단축키 ────────────────────────────────────────────
  // 사무용 Windows 프로그램의 관습을 그대로 따른다. 개발자용 vim 식(J/K)은 쓰지 않는다.
  //   Ctrl+1~9 화면 이동 · Ctrl+B 사이드바 · Ctrl+K 아카이브 검색 · Alt+← 뒤로 · F1 단축키 안내
  // 입력 중에는 가로채지 않는다. 글을 쓰다 화면이 바뀌면 사고가 된다.
  const[shortcutHelp,setShortcutHelp]=useState(false);
  useEffect(()=>{
    const onKey=(event:KeyboardEvent)=>{
      if(event.key==='F1'){event.preventDefault();setShortcutHelp(current=>!current);return}
      if(event.key==='Escape'&&shortcutHelp){setShortcutHelp(false);return}
      if(event.altKey&&event.key==='ArrowLeft'){event.preventDefault();setPage(current=>current==='consultation-detail'||current==='new-inquiry'||current==='engagement'?'consultations':current==='case-detail'?'cases':current);return}
      if(!event.ctrlKey||event.altKey||event.metaKey)return;
      if(event.key==='b'||event.key==='B'){event.preventDefault();setNavFolded(current=>{localStorage.setItem('chiyu.nav.folded',current?'0':'1');return!current});return}
      if(event.key==='k'||event.key==='K'){
        event.preventDefault();setPage('archive');
        window.setTimeout(()=>document.getElementById('archive-query-input')?.focus(),80);
        return;
      }
      if(event.key>='1'&&event.key<='9'){
        const target=shortcutPages[Number(event.key)-1];
        if(target){event.preventDefault();setPage(target)}
      }
    };
    window.addEventListener('keydown',onKey);
    return()=>window.removeEventListener('keydown',onKey);
  },[shortcutHelp]);

  if(session.loading)return <div className="boot"><div className="brand-seal" aria-hidden="true"/><strong>{officeMode?'사무소 서버에 연결 중':'개인금고를 여는 중'}</strong><span>{officeMode?'서버의 업무자료와 계정 권한을 확인합니다.':'이 컴퓨터의 암호화 업무자료를 확인합니다.'}</span></div>;
  if(session.error)return <LocalVaultGate error={session.error}/>;
  const role=session.data!.actor.role;
  const navigate=(next:Page)=>{if(next==='marketing-overview')setMarketingView('summary');setPage(next);setNavOpen(false);};
  const openConsultation=(item:Inquiry)=>{setSelectedInquiry(item);navigate('consultation-detail')};
  const openEngagement=(item:Inquiry)=>{setSelectedInquiry(item);navigate('engagement')};
  const openCase=(id:string)=>{setSelectedCase(id);navigate('case-detail')};
  const toggleNav=()=>setNavFolded(current=>{localStorage.setItem('chiyu.nav.folded',current?'0':'1');return!current});
  const shortcutSheet=shortcutHelp?<div className="shortcut-sheet" role="dialog" aria-modal="true" aria-label="단축키" onClick={()=>setShortcutHelp(false)}>
    <div className="shortcut-card" onClick={event=>event.stopPropagation()}>
      <header><h2>단축키</h2><button type="button" onClick={()=>setShortcutHelp(false)} aria-label="닫기"><X/></button></header>
      <dl>
        <div><dt>Ctrl + 1 ~ 9</dt><dd>왼쪽 메뉴 순서대로 화면 이동</dd></div>
        <div><dt>Ctrl + K</dt><dd>아카이브를 열고 검색창으로</dd></div>
        <div><dt>Ctrl + B</dt><dd>왼쪽 메뉴 접기·펴기</dd></div>
        <div><dt>Alt + ←</dt><dd>목록으로 돌아가기</dd></div>
        <div><dt>Tab / Shift + Tab</dt><dd>다음·이전 입력칸</dd></div>
        <div><dt>Esc</dt><dd>열린 것 닫기</dd></div>
        <div><dt>F1</dt><dd>이 목록 열기·닫기</dd></div>
      </dl>
      <p>글을 쓰는 중에는 Ctrl+1~9 가 동작하지 않습니다.</p>
    </div>
  </div>:null;
  return <div className={`app professional-desk${navFolded?' nav-folded':''}`}>
    <aside className={`sidebar ${navOpen?'open':''}`}><div className="brand"><div className="brand-seal" aria-hidden="true"/><div className="brand-logo" role="img" aria-label="노동법률사무소 치유"/><button className="mobile-close" aria-label="메뉴 닫기" onClick={()=>setNavOpen(false)}><X/></button></div><button type="button" className="nav-fold-btn" aria-label={navFolded?'카테고리 펼치기':'카테고리 접기'} aria-pressed={navFolded} onClick={toggleNav}>{navFolded?<PanelLeftOpen/>:<PanelLeftClose/>}</button>
      <nav aria-label="주요 메뉴">{navGroups.map(group=><div className="nav-group" key={group.label}><span>{group.label}</span>{group.items.map(([id,label,Icon])=>{const active=page===id;return <button key={id} className={active?'active':''} aria-current={active?'page':undefined} title={shortcutPages.indexOf(id as Page)<9?`${label} (Ctrl+${shortcutPages.indexOf(id as Page)+1})`:label} onClick={()=>navigate(id as Page)}><Icon/><b>{label}</b>{active&&<i aria-hidden="true"/>}</button>})}</div>)}</nav>
      <div className="vault-state"><span className="signal"/><div><strong>{officeMode?'사무소 서버에 저장':'이 컴퓨터에 저장'}</strong><small>{session.data!.device.name} · {officeMode?'HTTPS 암호화 연결':'외부 서버 없음'}</small></div></div>
    </aside>
    <main className={`workspace${page==='marketing-overview'?' workspace-marketing':''}`}>
      <header className="topbar">
        <button className="menu-button" aria-label="메뉴 열기" onClick={()=>setNavOpen(true)}><Menu/></button>
        <div className="connection"><Database/><b>암호화 정상</b></div>
        <div className="top-spacer"/>
        <div className="profile"><span>{session.data!.actor.displayName[0]}</span><div><b>{session.data!.actor.displayName}</b><small>{role==='owner'?(officeMode?'사무소 운영자':'개인 컴퓨터 운영자'):'직원'}</small></div></div>
      </header>
      <div className={`content${page==='marketing-overview'?` marketing-content marketing-content-${marketingView}`:''}`}>
        {page==='today'&&<Today onOpenCase={openCase} onNew={()=>navigate('new-inquiry')} onDeadlines={()=>navigate('deadlines')} onConsultations={()=>navigate('consultations')} actorId={session.data!.actor.id}/>}
        {page==='consultations'&&<Consultations onNew={()=>navigate('new-inquiry')} onOpen={openConsultation} onEngagement={openEngagement}/>} 
        {page==='consultation-detail'&&selectedInquiry&&<ConsultationDetail inquiry={selectedInquiry} role={role} onBack={()=>navigate('consultations')} onDeleted={()=>{setSelectedInquiry(null);navigate('consultations')}} onEngagement={openEngagement}/>} 
        {page==='new-inquiry'&&<NewInquiry onDone={()=>navigate('consultations')} onBack={()=>navigate('consultations')}/>} 
        {page==='engagement'&&selectedInquiry&&<IntegratedEngagement inquiry={selectedInquiry} role={role} onDone={()=>navigate('cases')} onBack={()=>navigate('consultation-detail')}/>} 
        {page==='cases'&&<Cases onOpen={openCase}/>} 
        {page==='case-detail'&&selectedCase&&<IntegratedCaseDetail id={selectedCase} role={role} onBack={()=>navigate('cases')} onDeleted={()=>{setSelectedCase(null);navigate('cases')}}/>} 
        {page==='deadlines'&&<Deadlines onOpenCase={openCase}/>} 
        {page==='archive'&&<IntegratedArchive role={role} onOpenCase={openCase}/>}
        {page==='analytics-revenue'&&<BusinessAnalytics/>}
        {page==='marketing-overview'&&<>{officeMode&&<OfficeMarketingPanel role={role}/>}<MarketingConsole view={marketingView} onViewChange={setMarketingView} actor={session.data!.actor.displayName}/></>}
        {page==='system'&&<LocalDataManagement role={role}/>} 
      </div>
      {<footer className="version-bar"><span>{officeMode?'치유 0.8.0-office-preview.2':'치유 0.7.10-local'}</span><span>{officeMode?'업무자료는 사무소 서버에 저장':'외부 업무 서버 없음'}</span><span>{officeMode?'사무소 공유판 검증본':'개인 컴퓨터용'}</span><b>{session.data!.vault.status==='connected'?(officeMode?'서버 연결 정상':'개인금고 정상'):'연결 확인 필요'}</b></footer>}
    </main>
    {/* navigate 가 마케팅으로 갈 때 보기를 console 로 되돌리므로 그 뒤에 ai 로 덮는다. */}
    {<AiDock onExpand={()=>{navigate('marketing-overview');setMarketingView('ai')}}/>}
    {shortcutSheet}
  </div>;
}

function LocalVaultGate({error}:{error:ApiRequestError}){
  const[busy,setBusy]=useState(false);const[message,setMessage]=useState('');
  const retry=async()=>{setBusy(true);setMessage('');try{if(window.chiyu)await window.chiyu.retryLocalVault();location.reload()}catch(reason){setMessage((reason as Error).message)}finally{setBusy(false)}};
  return <div className="connection-gate"><section><div className="gate-mark"><Database/></div><h1>개인금고를 열지 못했습니다</h1><p>{error.message}</p><ol><li>프로그램을 완전히 종료한 뒤 다시 실행합니다.</li><li>Windows 로그인 계정이 바뀌지 않았는지 확인합니다.</li><li>계속되면 위 오류 문구와 함께 설치 담당자에게 전달합니다.</li></ol>{message&&<p className="pair-result">{message}</p>}<Button variant="secondary" icon={<RefreshCw/>} disabled={busy} onClick={retry}>{busy?'다시 여는 중':'개인금고 다시 열기'}</Button></section></div>
}

function BusinessAnalytics(){
  // 영업(문의→착수)과 경영(착수 이후)을 탭으로 나눈다. 마케팅(노출→문의)은 마케팅 화면이 맡는다.
  const[tab,setTab]=useState<'sales'|'management'>(()=>{try{return localStorage.getItem('chiyu.analysis.tab')==='management'?'management':'sales'}catch{return 'sales'}});
  const choose=(value:'sales'|'management')=>{setTab(value);try{localStorage.setItem('chiyu.analysis.tab',value)}catch{/* 저장 못 해도 화면은 바뀐다 */}};
  const dash=useRemote<any>('dashboard');
  const stages:CaseStageRow[]=dash.data?.caseStages??[];
  const groups=groupCaseStages(stages);
  return <>
    <PageTitle title="경영 분석" description="문의가 착수로 이어지는 영업과, 착수 이후 돈과 사건이 도는 경영을 나눠 봅니다."
      actions={<div className="segmented analysis-tabs" role="tablist" aria-label="분석 영역">
        <button type="button" role="tab" aria-selected={tab==='sales'} className={tab==='sales'?'active':''} onClick={()=>choose('sales')}>영업</button>
        <button type="button" role="tab" aria-selected={tab==='management'} className={tab==='management'?'active':''} onClick={()=>choose('management')}>경영</button>
      </div>}/>
    {tab==='sales'?<SalesAnalysis/>:<ManagementAnalysis>
      <section className="surface analysis-table">
        <div className="section-head"><div><h2>사건 진행 단계</h2><p>공단 절차 기준입니다. 영업 퍼널과 섞지 않습니다.</p></div></div>
        {dash.error?<ErrorState error={dash.error} retry={dash.reload}/>:dash.loading?<Loading/>:groups.length?<div className="table-scroll"><table><thead><tr><th>단계</th><th>세부</th><th className="num">건수</th></tr></thead><tbody>
          {groups.map(group=><tr key={group.id}><td><strong>{group.label}</strong><small>{group.description}</small></td>
            <td>{group.stages.slice(0,CASE_GROUP_PREVIEW_SIZE).map(stage=>stage.label).join(' · ')||'—'}</td>
            <td className="num">{group.count}</td></tr>)}
        </tbody></table></div>:<Empty title="아직 집계할 사건이 없습니다" description="사건을 등록하면 단계별 분포가 여기에 쌓입니다."/>}
      </section>
    </ManagementAnalysis>}
  </>;
}

type TemplateSummary={diseaseId:string;title:string;sheet:string;fieldCount:number;customized:boolean;hiddenCount:number;addedCount:number};
type TemplateField={fieldKey:string;defaultLabel:string;label:string;type:string;group:string;sourceHeader:string|null;width:number;rows?:number;hidden:boolean;order:number;addedByOffice:boolean;protectedField:boolean};
type TemplateDetail={diseaseId:string;title:string;sheet:string;customized:boolean;groups:string[];fields:TemplateField[]};
type TemplateResponse={templates:TemplateSummary[];selected?:TemplateDetail};


// 사건 양식 편집. 칸 이름·폭·순서를 사무소가 정하고, 필요한 칸을 새로 만든다.
// 기본 양식은 프로그램이 갖고 있고 여기서 바꾼 것만 얹히므로, 언제든 되돌릴 수 있다.
function FormTemplateEditor(){
  const[data,setData]=useState<TemplateResponse|null>(null);
  const[diseaseId,setDiseaseId]=useState('');
  const[fields,setFields]=useState<TemplateField[]>([]);
  const[busy,setBusy]=useState(false);
  const[message,setMessage]=useState<{tone:'success'|'danger';text:string}|null>(null);
  const[dirty,setDirty]=useState(false);
  const[adding,setAdding]=useState(false);

  const load=useCallback(async(target:string)=>{
    try{
      const next=await requestApi<TemplateResponse>('formTemplates',target?{diseaseId:target}:{});
      setData(next);
      if(next.selected){setFields(next.selected.fields);setDirty(false)}
    }catch(error){setMessage({tone:'danger',text:(error as ApiRequestError).message})}
  },[]);
  useEffect(()=>{void load(diseaseId)},[load,diseaseId]);

  const patch=(fieldKey:string,change:Partial<TemplateField>)=>{
    setFields(current=>current.map(field=>field.fieldKey===fieldKey?{...field,...change}:field));setDirty(true);
  };
  // 캔버스에서 칸을 끌어 놓은 자리로 옮긴다
  const moveTo=(fromKey:string,toKey:string)=>{
    setFields(current=>{
      const from=current.findIndex(field=>field.fieldKey===fromKey);const to=current.findIndex(field=>field.fieldKey===toKey);
      if(from<0||to<0||from===to)return current;
      const next=[...current];const[item]=next.splice(from,1);next.splice(to,0,item!);
      return next.map((field,order)=>({...field,order}));
    });
    setDirty(true);
  };
  // 편집을 닫는다. 저장 안 한 변경이 있으면 한 번 묻는다
  const close=()=>{
    if(dirty&&!window.confirm('저장하지 않은 변경이 있습니다. 닫을까요?'))return;
    setDiseaseId('');setFields([]);setDirty(false);setAdding(false);setMessage(null);
  };
  const addField=(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    const form=event.currentTarget;const fd=new FormData(form);
    const label=String(fd.get('label')??'').trim();
    if(!label)return;
    const key=`office.${Date.now().toString(36)}`;
    setFields(current=>[...current,{fieldKey:key,defaultLabel:label,label,type:String(fd.get('type')??'short_text'),group:String(fd.get('group')??'사무소 추가'),sourceHeader:null,width:1,hidden:false,order:current.length,addedByOffice:true,protectedField:false}]);
    setDirty(true);form.reset();setAdding(false);
  };
  const save=async()=>{
    setBusy(true);setMessage(null);
    try{
      const result=await requestApi<{fieldCount:number;addedCount:number}>('saveFormTemplate',{diseaseId,fields:fields.map((field,order)=>({fieldKey:field.fieldKey,label:field.label,width:field.width,...(field.rows?{rows:field.rows}:{}),hidden:field.hidden,order,type:field.type,group:field.group}))});
      await load(diseaseId);
      setMessage({tone:'success',text:`저장했습니다. 고친 칸 ${result.fieldCount}개 · 새로 만든 칸 ${result.addedCount}개`});
    }catch(error){setMessage({tone:'danger',text:(error as ApiRequestError).message})}
    finally{setBusy(false)}
  };
  const reset=async()=>{
    if(!window.confirm('이 재해의 양식을 기본값으로 되돌릴까요? 사무소가 만든 칸도 함께 사라집니다.'))return;
    setBusy(true);setMessage(null);
    try{await requestApi('resetFormTemplate',{diseaseId});await load(diseaseId);setMessage({tone:'success',text:'기본 양식으로 되돌렸습니다.'})}
    catch(error){setMessage({tone:'danger',text:(error as ApiRequestError).message})}
    finally{setBusy(false)}
  };

  if(!data)return <section className="surface access-panel"><div className="section-head"><div><h2>사건 양식</h2><p>재해마다 채우는 칸이 다릅니다.</p></div><Status value="확인 중"/></div><p className="access-empty">불러오는 중입니다…</p></section>;

  const visible=fields.filter(field=>!field.hidden).length;
  return <section className="surface access-panel" aria-labelledby="template-title">
    <div className="section-head"><div><h2 id="template-title">사건 양식</h2><p>재해마다 채우는 칸이 다릅니다. 고칠 양식을 고르십시오.</p></div><Status value={data.templates.some(item=>item.customized)?'수정됨':'active'}/></div>
    {message&&<Notice tone={message.tone} title={message.tone==='success'?'저장 결과':'저장하지 못했습니다'}>{message.text}</Notice>}

    {/* 같은 크기 카드 여섯 장 대신 목록 행 — 이름·시트·칸 수·고침 여부를 세로로 맞춰 견준다 */}
    <div className="picker-list">
      <div className="picker-head"><span>재해</span><span>시트</span><span className="num">칸</span><span>고침</span></div>
      {data.templates.map(item=>{
        const changed=[item.hiddenCount?`숨김 ${item.hiddenCount}`:'',item.addedCount?`추가 ${item.addedCount}`:''].filter(Boolean).join(' · ');
        return <button type="button" key={item.diseaseId} className={diseaseId===item.diseaseId?'active':''} aria-pressed={diseaseId===item.diseaseId} onClick={()=>setDiseaseId(item.diseaseId)}>
          <strong>{diseaseLabels[item.diseaseId]??item.title}</strong>
          <span>{item.sheet} 시트</span>
          <span className="num">{item.fieldCount}칸</span>
          <span className={item.customized?'status attention':'status'}>{item.customized?changed||'수정됨':'기본 그대로'}</span>
        </button>;
      })}
    </div>

    {data.selected&&<div className="access-block">
      <div className="access-block-head">
        <div><h3>{data.selected.title}의 칸</h3><p>보이는 칸 {visible} / 전체 {fields.length} · 사건 화면과 같은 배치입니다. 끝을 끌면 폭·높이, ⋮⋮ 를 끌면 순서가 바뀝니다.</p></div>
        <div className="template-actions">
          <Button variant="secondary" icon={<Plus/>} disabled={busy} onClick={()=>setAdding(current=>!current)}>{adding?'접기':'칸 추가'}</Button>
          {data.selected.customized&&<Button variant="secondary" disabled={busy} onClick={()=>void reset()}>기본값으로</Button>}
          <Button icon={<Check/>} disabled={busy||!dirty} onClick={()=>void save()}>{busy?'저장 중…':dirty?'저장':'변경 없음'}</Button>
          <Button variant="secondary" icon={<X/>} disabled={busy} onClick={close}>닫기</Button>
        </div>
      </div>

      {adding&&<form className="access-add-form" onSubmit={addField}>
        <label><span>칸 이름</span><input name="label" required maxLength={80} placeholder="예: 현장 방문일"/></label>
        <label><span>입력 방식</span><select name="type" defaultValue="short_text"><option value="short_text">한 줄 글</option><option value="long_text">여러 줄 글</option><option value="date">날짜</option><option value="integer">숫자</option><option value="money">금액</option><option value="boolean">예·아니오</option></select></label>
        <label><span>묶음</span><select name="group" defaultValue="사무소 추가">{[...new Set([...data.selected.groups,'사무소 추가'])].map(group=><option key={group} value={group}>{group}</option>)}</select></label>
        <Button type="submit">칸 만들기</Button>
      </form>}

      <TemplateCanvas fields={fields} onPatch={patch} onMove={moveTo}/>
      <p className="access-note">엑셀 열 이름이 있는 칸은 삽입·추출이 그 이름으로 연결됩니다. 사무소가 만든 칸은 칸 이름 그대로 엑셀에 나갑니다.</p>
    </div>}
  </section>;
}

type AccessUser={userId:string;displayName:string;role:string;memo?:string;status:string;createdAt:string;lastSeenAt?:string;deviceCount:number};
type AccessDevice={deviceId:string;deviceName:string;userName:string;status:string;networkZone:string;appVersion?:string;firstSeenAt:string;lastSeenAt:string;decidedAt?:string;decidedReason?:string;isThisComputer:boolean};
type AccessOverview={users:AccessUser[];devices:AccessDevice[];pendingCount:number;remoteAccess:{enabled:boolean;reason:string}};

const accessRoleLabels:Record<string,string>={owner:'운영자',staff:'직원'};
const accessDeviceStatus:Record<string,string>={allowed:'허용',pending:'승인 대기',blocked:'차단'};

// 이 프로그램을 누가 어느 컴퓨터에서 쓰는지. 운영자가 허용·차단·삭제한다.
function AccessControl(){
  const[data,setData]=useState<AccessOverview|null>(null);
  const[busy,setBusy]=useState(false);
  const[message,setMessage]=useState<{tone:'success'|'danger';text:string}|null>(null);
  const[adding,setAdding]=useState(false);
  const load=useCallback(async()=>{try{setData(await requestApi<AccessOverview>('accessOverview'))}catch(error){setMessage({tone:'danger',text:(error as Error).message})}},[]);
  useEffect(()=>{void load()},[load]);

  const act=async(run:()=>Promise<unknown>,done:string)=>{
    setBusy(true);setMessage(null);
    try{await run();await load();setMessage({tone:'success',text:done})}
    catch(error){setMessage({tone:'danger',text:(error as ApiRequestError).message})}
    finally{setBusy(false)}
  };
  const addUser=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    const form=event.currentTarget;const fd=new FormData(form);
    await act(()=>requestApi('saveUser',{displayName:fd.get('displayName'),role:fd.get('role'),memo:fd.get('memo')}),'사용자를 등록했습니다.');
    form.reset();setAdding(false);
  };

  if(!data)return <section className="surface access-panel"><div className="section-head"><div><h2>계정·기기</h2><p>이 프로그램을 누가 어느 컴퓨터에서 쓰는지입니다.</p></div><Status value="확인 중"/></div><p className="access-empty">불러오는 중입니다…</p></section>;

  return <section className="surface access-panel" aria-labelledby="access-title">
    <div className="section-head"><div><h2 id="access-title">계정·기기</h2><p>이 프로그램을 누가 어느 컴퓨터에서 쓰는지입니다.</p></div><Status value={data.pendingCount?'승인 대기':'active'}/></div>
    {message&&<Notice tone={message.tone} title={message.tone==='success'?'변경 완료':'변경하지 못했습니다'}>{message.text}</Notice>}

    <div className="access-block">
      <div className="access-block-head">
        <div><h3>이 프로그램을 쓰는 사람</h3><p>운영자가 직원을 등록하고 역할을 정합니다.</p></div>
        <Button variant="secondary" icon={<Plus/>} disabled={busy} onClick={()=>setAdding(current=>!current)}>{adding?'접기':'사용자 추가'}</Button>
      </div>
      {adding&&<form className="access-add-form" onSubmit={addUser}>
        <label><span>이름</span><input name="displayName" required maxLength={80} placeholder="예: 김노무"/></label>
        <label><span>역할</span><select name="role" defaultValue="staff"><option value="staff">직원 — 운영자와 같은 업무를 처리합니다</option></select></label>
        <label><span>메모</span><input name="memo" maxLength={300} placeholder="담당 업무 등"/></label>
        <Button type="submit" disabled={busy}>등록</Button>
      </form>}
      <table className="access-table"><thead><tr><th>이름</th><th>역할</th><th>등록</th><th>마지막 사용</th><th>컴퓨터</th><th><span className="sr-only">관리</span></th></tr></thead><tbody>
        {data.users.map(user=><tr key={user.userId}>
          <td><strong>{user.displayName}</strong>{user.memo&&<small>{user.memo}</small>}</td>
          <td><span className={`access-role access-role-${user.role}`}>{accessRoleLabels[user.role]??user.role}</span></td>
          <td>{formatShortDate(user.createdAt)}</td>
          <td>{user.lastSeenAt?formatShortDate(user.lastSeenAt):'아직 없음'}</td>
          <td>{user.deviceCount}대</td>
          <td>{user.role==='owner'
            ?<span className="access-locked">삭제 불가</span>
            :<button type="button" className="access-danger" disabled={busy} onClick={()=>void act(()=>requestApi('removeUser',{userId:user.userId}),`${user.displayName} 님을 삭제했습니다.`)}><Trash2/>삭제</button>}</td>
        </tr>)}
      </tbody></table>
    </div>

    <div className="access-block">
      <div className="access-block-head"><div><h3>연결된 프로그램</h3><p>사무소 밖에서 붙는 컴퓨터는 운영자가 허용해야 자료를 볼 수 있습니다.</p></div></div>
      {!data.remoteAccess.enabled&&<p className="access-note">{data.remoteAccess.reason}</p>}
      <table className="access-table"><thead><tr><th>컴퓨터</th><th>사용자</th><th>상태</th><th>마지막 접속</th><th>판</th><th><span className="sr-only">관리</span></th></tr></thead><tbody>
        {data.devices.map(device=><tr key={device.deviceId} className={device.status==='pending'?'access-pending':''}>
          <td><strong>{device.deviceName}</strong><small>{device.isThisComputer?'지금 쓰고 있는 컴퓨터':device.networkZone==='local-only'?'사무소 안':'사무소 밖'}</small></td>
          <td>{device.userName}</td>
          <td><span className={`access-device-status access-device-${device.status}`}>{accessDeviceStatus[device.status]??device.status}</span>{device.decidedReason&&<small>{device.decidedReason}</small>}</td>
          <td>{formatShortDate(device.lastSeenAt)}</td>
          <td>{device.appVersion??'미기록'}</td>
          <td className="access-device-actions">
            {device.isThisComputer?<span className="access-locked">차단 불가</span>:<>
              {device.status!=='allowed'&&<button type="button" disabled={busy} onClick={()=>void act(()=>requestApi('setDeviceStatus',{deviceId:device.deviceId,status:'allowed'}),`${device.deviceName}을(를) 허용했습니다.`)}><Check/>허용</button>}
              {device.status!=='blocked'&&<button type="button" disabled={busy} onClick={()=>void act(()=>requestApi('setDeviceStatus',{deviceId:device.deviceId,status:'blocked'}),`${device.deviceName}을(를) 차단했습니다.`)}><LockKeyhole/>차단</button>}
              <button type="button" className="access-danger" disabled={busy} onClick={()=>void act(()=>requestApi('removeDevice',{deviceId:device.deviceId}),`${device.deviceName}을(를) 목록에서 뺐습니다.`)}><Trash2/>삭제</button>
            </>}
          </td>
        </tr>)}
      </tbody></table>
    </div>
  </section>;
}

// 설정은 절이 여섯이라 한 두루마리로 두면 아무것도 못 찾는다. 다른 화면과 같은 `.tabs`
// 어휘로 절을 나누고, 고른 절만 그린다(그 절의 자료는 그때 읽는다).
type SettingsSection='vault'|'case-form'|'document'|'limits'|'access';
const settingsSections:ReadonlyArray<readonly[SettingsSection,string]>=[
  ['vault','저장·백업'],['case-form','사건 양식'],['document','서류 서식'],['limits','분석 기준값'],['access','계정·기기']
];

// 운영자와 직원이 다른 곳은 계정 관리(등록·승인)뿐이다. 「계정·기기」 절은 운영자에게만 보인다.
function LocalDataManagement({role}:{role:'owner'|'staff'}){
  const sections=settingsSections.filter(([id])=>id!=='access'||role==='owner');
  const[status,setStatus]=useState<LocalVaultStatus|null>(null);const[busy,setBusy]=useState(false);const[message,setMessage]=useState('');
  const[section,setSection]=useState<SettingsSection>(()=>{try{const saved=localStorage.getItem('chiyu.settings.section');return sections.some(([id])=>id===saved)?saved as SettingsSection:'vault'}catch{return 'vault'}});
  const choose=(next:SettingsSection)=>{setSection(next);try{localStorage.setItem('chiyu.settings.section',next)}catch{/* 저장 못 해도 화면은 바뀐다 */}};
  // 금고 상태 읽기가 실패하면 「확인 중」에 영원히 머물렀다. 실패는 그대로 보인다.
  const[loadError,setLoadError]=useState('');
  const load=async()=>{if(!window.chiyu)return;try{setStatus(await window.chiyu.localVaultStatus());setLoadError('')}catch(reason){setLoadError((reason as Error).message)}};
  useEffect(()=>{void load()},[]);
  const backup=async()=>{if(!window.chiyu)return;setBusy(true);setMessage('');try{const result=await window.chiyu.backupLocalVault();setMessage(`백업 파일: ${result.path}`);await load()}catch(reason){setMessage((reason as Error).message)}finally{setBusy(false)}};
  const backedUp=message.startsWith('백업 파일');
  return <>
    <PageTitle title="설정" description="자료 저장과 백업, 양식과 서식, 분석 기준값, 계정을 절마다 나눠 관리합니다."/>
    <div className="tabs settings-tabs" role="tablist" aria-label="설정 절">
      {sections.map(([id,label])=><button key={id} type="button" role="tab" aria-selected={section===id} className={section===id?'active':''} onClick={()=>choose(id)}>{label}</button>)}
    </div>

    {section==='vault'&&<>
      <section className="surface vault-ledger" aria-labelledby="vault-title">
        <div className="section-head"><div><h2 id="vault-title">저장과 백업</h2><p>{officeMode?'사무소 서버의 저장 상태와 마지막 백업 시각입니다.':'업무 자료가 이 컴퓨터 어디에 있고, 마지막 백업이 언제였는지입니다.'}</p></div>
          <Button icon={<Database/>} disabled={busy} onClick={()=>void backup()}>{busy?'백업 중':'지금 백업'}</Button></div>
        {message&&<Notice tone={backedUp?'success':'danger'} title={backedUp?'백업했습니다':'백업하지 못했습니다'}>{message}</Notice>}
        {loadError&&<Notice tone="danger" title="금고 상태를 읽지 못했습니다">{loadError} · 프로그램을 다시 켜도 같으면 백업 폴더부터 확인해 주세요.</Notice>}
        <div className="vault-rows">
          <article>
            <h3>{officeMode?'사무소 업무 원장':'개인 업무 원장'}<Status value={status?'active':'확인 중'}/></h3>
            <dl>
              <div><dt>저장 위치</dt><dd className="path">{status?.databasePath??'확인 중'}</dd></div>
              <div><dt>저장 방식</dt><dd>SQLite · 고객정보 AES-256-GCM 암호화</dd></div>
              <div><dt>업무 서버</dt><dd>{officeMode?'사무소 24시간 서버 · HTTPS':'사용하지 않음'}</dd></div>
            </dl>
          </article>
          <article>
            <h3>판례·판정 아카이브<Status value={status?'active':'확인 중'}/></h3>
            <dl>
              <div><dt>공공자료</dt><dd>{Number(status?.publicArchiveCount??0).toLocaleString('ko-KR')}건</dd></div>
              <div><dt>자체 아카이브</dt><dd>{Number(status?.officeArchiveCount??0).toLocaleString('ko-KR')}건</dd></div>
              <div><dt>저장 범위</dt><dd>{officeMode?'공공자료·자체자료 모두 서버에 보관':'공공자료는 읽기 전용 · 자체자료는 개인금고'}</dd></div>
            </dl>
          </article>
          <article>
            <h3>백업<Status value={status?.lastBackupAt?'completed':'대기'}/></h3>
            <dl>
              <div><dt>최근 백업</dt><dd>{status?.lastBackupAt?formatDate(status.lastBackupAt):'아직 백업하지 않음'}</dd></div>
              <div><dt>백업 폴더</dt><dd className="path">{officeMode?'서버 자료 폴더의 backups':'문서\\치유 업무자료\\백업'}</dd></div>
              <div><dt>검사</dt><dd>저장 직후 SQLite 무결성 검사</dd></div>
            </dl>
            <Button variant="secondary" onClick={()=>void window.chiyu?.openDataFolder('backup')}>백업 폴더 열기</Button>
          </article>
        </div>
      </section>
      <Notice tone="info" title="기존 설치 데이터는 보존합니다">{officeMode?'기존 개인용 치유의 DB와 열쇠는 건드리지 않습니다. 완전 자동 이관은 포함하지 않습니다. 서버 백업 복구 코드는 백업과 별도로 보관하세요.':'마케팅 데이터는 개인 사건금고와 분리된 문서\\치유\\아카이브 한 곳을 정본으로 사용합니다.'}</Notice>
    </>}

    {section==='case-form'&&<FormTemplateEditor/>}
    {section==='document'&&<DocumentFormEditor/>}
    {section==='limits'&&<><MarketingLimitsEditor/><AnalysisAssumptionsEditor/></>}
    {section==='access'&&(officeMode?<Notice tone="info" title="상단의 서버·직원 관리에서 관리하세요">운영자만 직원 계정 등록·승인, 추가 PC 연결, 분실·퇴사 기기 차단을 할 수 있습니다. 서버 PC의 Windows 로그인과 사무소 운영자 권한은 별개입니다.</Notice>:<AccessControl/>)}
  </>;
}

// 서류 서식 관리 — 사무소가 기본 서식의 문구를 고치고, 안 쓰는 칸을 숨기고,
// 목록에 없는 서식을 새로 만든다(2026-09-08 요청). 값이 아니라 「어떤 값을 넣을
// 자리인가」를 정하므로 사건마다 다시 고칠 일이 없다.
const EMPTY_DOCUMENT_INPUT={
  victim:{name:'',phone:'',rrn:'',address:''},
  agent:{name:'',phone:'',rrn:'',address:'',officeName:'',officePhone:'',officeFax:''},
  comwelBranch:''
};

function DocumentFormEditor(){
  const[settings,setSettings]=useState<DocumentSettings>({overrides:{},custom:[]});
  const[busy,setBusy]=useState(false);const[message,setMessage]=useState('');
  useEffect(()=>{let alive=true;requestApi<{settings:DocumentSettings}>('documentSettings')
    .then(result=>{if(alive)setSettings({overrides:result.settings?.overrides??{},custom:result.settings?.custom??[]})})
    .catch(e=>setMessage(`저장된 서식을 읽지 못했습니다 — ${(e as Error).message}`));return()=>{alive=false}},[]);
  const base=useMemo(()=>fillCaseDocuments(EMPTY_DOCUMENT_INPUT),[]);
  const overrideFor=(id:string)=>settings.overrides?.[id]??{};
  const patch=(id:string,part:Partial<DocumentOverride>)=>setSettings(current=>({...current,overrides:{...current.overrides,[id]:{...current.overrides?.[id],...part}}}));
  const toggleHidden=(id:string,label:string)=>{
    const hidden=new Set(overrideFor(id).hiddenFields??[]);
    if(hidden.has(label))hidden.delete(label);else hidden.add(label);
    patch(id,{hiddenFields:[...hidden]});
  };
  const renameField=(id:string,label:string,value:string)=>{
    const labels={...(overrideFor(id).labels??{})};
    if(value.trim()&&value.trim()!==label)labels[label]=value.trim();else delete labels[label];
    patch(id,{labels});
  };
  const editCustom=(index:number,part:Partial<CustomDocument>)=>setSettings(current=>({...current,custom:(current.custom??[]).map((item,at)=>at===index?{...item,...part}:item)}));
  const addCustom=()=>setSettings(current=>({...current,custom:[...(current.custom??[]),{
    id:'office-'+Date.now().toString(36),title:'',formNumber:'',submitTo:'',
    sections:[{heading:'신청인',fields:[{label:'성명',source:'victimName' as DocumentSource}]}]
  }]}));
  const removeCustom=(index:number)=>setSettings(current=>({...current,custom:(current.custom??[]).filter((_item,at)=>at!==index)}));
  const editSections=(index:number,custom:CustomDocument,sectionIndex:number,part:Partial<CustomDocument['sections'][number]>)=>
    editCustom(index,{sections:custom.sections.map((item,at)=>at===sectionIndex?{...item,...part}:item)});
  const editField=(index:number,custom:CustomDocument,sectionIndex:number,fieldIndex:number,part:Partial<CustomDocument['sections'][number]['fields'][number]>)=>
    editSections(index,custom,sectionIndex,{fields:custom.sections[sectionIndex]!.fields.map((one,pos)=>pos===fieldIndex?{...one,...part}:one)});
  const save=async()=>{setBusy(true);setMessage('');try{
    await requestApi('saveDocumentSettings',{body:settings});
    setMessage('서식을 저장했습니다. 사건 상세의 서류 자동 작성에 바로 반영됩니다.');
  }catch(e){setMessage(`서식을 저장하지 못했습니다 — ${(e as Error).message}`)}finally{setBusy(false)}};

  const saved=message.startsWith('서식을 저장했');
  return <section className="surface doc-forms">
    <div className="section-head"><div><h2>서류 서식</h2><p>기본 서식의 문구를 고치고 안 쓰는 칸을 숨깁니다. 목록에 없는 서식은 새로 만듭니다.</p></div>
      <Button disabled={busy} onClick={()=>void save()} icon={<Check/>}>{busy?'저장 중':'서식 저장'}</Button></div>
    {message&&<Notice tone={saved?'success':'danger'} title={saved?'서식을 저장했습니다':'서식 설정을 처리하지 못했습니다'}>{message}</Notice>}

    {/* 2열로 흩어 놓으면 이름 길이가 달라 줄이 안 맞는다. 한 줄에 한 서식, 상태는 배지로 */}
    <div className="doc-list">
    {base.map(document=>{const override=overrideFor(document.id);const hidden=new Set(override.hiddenFields??[]);
      return <details key={document.id} className="compact-details doc-row">
        <summary><span>{override.title||document.title}</span><b className={hidden.size?'status attention':'status'}>{hidden.size?hidden.size+'칸 숨김':'기본 그대로'}</b></summary>
        <div className="field-grid compact-case-fields">
          <label><span>서식 이름</span><input value={override.title??''} placeholder={document.title} onChange={event=>patch(document.id,{title:event.target.value})}/></label>
          <label><span>근거 서식번호</span><input value={override.formNumber??''} placeholder={document.formNumber} onChange={event=>patch(document.id,{formNumber:event.target.value})}/></label>
          <label className="span-2"><span>제출처 문구</span><input value={override.submitTo??''} placeholder={document.submitTo} onChange={event=>patch(document.id,{submitTo:event.target.value})}/></label>
        </div>
        {/* 칸을 촘촘한 격자로. 눈 단추로 숨기고, 칸에 바로 새 이름을 적는다(체크박스 세로 목록을 대신한다) */}
        <div className="doc-field-board">
          {document.sections.map(section=><div key={section.heading} className="doc-field-section">
            <b>{section.heading}</b>
            <div className="doc-field-grid">{section.fields.map(field=>{const off=hidden.has(field.label);return <div key={field.label} className={`doc-field-chip${off?' off':''}`}>
              <button type="button" className="doc-field-eye" aria-pressed={!off} aria-label={off?`${field.label} 보이기`:`${field.label} 숨기기`} title={off?'숨김 — 눌러서 보이기':'보임 — 눌러서 숨기기'} onClick={()=>toggleHidden(document.id,field.label)}>{off?<EyeOff/>:<Eye/>}</button>
              <input value={override.labels?.[field.label]??''} placeholder={field.label} aria-label={`${field.label} 칸 이름`} onChange={event=>renameField(document.id,field.label,event.target.value)}/>
            </div>})}</div>
          </div>)}
        </div>
      </details>;
    })}
    </div>

    <div className="access-block-head"><div><h3>새로 만든 서식</h3><p>칸마다 어떤 값을 넣을지 고르면 사건마다 자동으로 채웁니다.</p></div>
      <Button variant="secondary" onClick={addCustom} icon={<Plus/>}>서식 추가</Button></div>
    {(settings.custom??[]).length===0
      ? <div className="empty"><FilePenLine/><strong>새로 만든 서식이 없습니다</strong><p>공단 목록에 없는 서식이 필요하면 「서식 추가」로 만들고, 칸마다 어떤 값을 넣을지 골라 두십시오.</p></div>
      : null}
    <div className="doc-list">
    {(settings.custom??[]).map((custom,index)=><details key={custom.id} className="compact-details doc-row" open>
      <summary><span>{custom.title||'이름 없는 서식'}</span><b className="status">{custom.sections.length}개 절</b></summary>
      <div className="field-grid compact-case-fields">
        <label><span>서식 이름 *</span><input value={custom.title} onChange={event=>editCustom(index,{title:event.target.value})} placeholder="예: 사업장 확인 요청서"/></label>
        <label><span>근거 서식번호</span><input value={custom.formNumber} onChange={event=>editCustom(index,{formNumber:event.target.value})} placeholder="예: 별지 제3호서식"/></label>
        <label className="span-2"><span>제출처 문구</span><input value={custom.submitTo} onChange={event=>editCustom(index,{submitTo:event.target.value})} placeholder="예: 근로복지공단 창원지사장 귀하"/></label>
      </div>
      {custom.sections.map((section,sectionIndex)=><div key={sectionIndex} className="document-section-editor">
        <label className="document-heading-field"><span>절 이름</span><input value={section.heading} onChange={event=>editSections(index,custom,sectionIndex,{heading:event.target.value})}/></label>
        {section.fields.map((field,fieldIndex)=><div key={fieldIndex} className="document-custom-field">
          <input value={field.label} placeholder="칸 이름" onChange={event=>editField(index,custom,sectionIndex,fieldIndex,{label:event.target.value})}/>
          <select value={field.source} onChange={event=>editField(index,custom,sectionIndex,fieldIndex,{source:event.target.value as DocumentSource})}>
            {Object.entries(DOCUMENT_SOURCES).map(([id,label])=><option key={id} value={id}>{label}</option>)}
          </select>
          {field.source==='text'&&<input value={field.text??''} placeholder="적을 문구" onChange={event=>editField(index,custom,sectionIndex,fieldIndex,{text:event.target.value})}/>}
          <button type="button" aria-label="칸 지우기" onClick={()=>editSections(index,custom,sectionIndex,{fields:section.fields.filter((_one,pos)=>pos!==fieldIndex)})}><X/></button>
        </div>)}
        <Button variant="secondary" onClick={()=>editSections(index,custom,sectionIndex,{fields:[...section.fields,{label:'',source:'text' as DocumentSource,text:''}]})} icon={<Plus/>}>칸 추가</Button>
      </div>)}
      <div className="form-footer">
        <Button variant="secondary" onClick={()=>editCustom(index,{sections:[...custom.sections,{heading:'',fields:[{label:'',source:'text' as DocumentSource,text:''}]}]})} icon={<Plus/>}>절 추가</Button>
        <Button variant="quiet" onClick={()=>removeCustom(index)} icon={<Trash2/>}>이 서식 지우기</Button>
      </div>
    </details>)}
    </div>
  </section>;
}

const localDayKey=(date:Date)=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;

function DdayStrip({summary,loading,onOpen}:{summary:any;loading:boolean;onOpen:()=>void}){
  if(loading)return <div className="dday-strip" aria-hidden="true"><i/><i/><i/></div>;
  if(!summary)return null;
  const chips=[
    {tone:summary.overdue?'danger':'calm',value:summary.overdue,label:'기한 경과',hint:summary.overdue?'즉시 확인 필요':'경과 없음'},
    {tone:summary.urgent?'warn':'calm',value:summary.urgent,label:'48시간 내',hint:summary.urgent?'오늘 우선 처리':'해당 없음'},
    {tone:'calm',value:summary.this_week,label:'7일 내',hint:'이번 주 계획'}
  ];
  return <div className="dday-strip" role="group" aria-label="기한 현황">
    {chips.map(chip=><button key={chip.label} type="button" className={`dday-chip ${chip.tone}`} onClick={onOpen}>
      <b key={String(chip.value)}>{chip.value}</b><span>{chip.label}<small>{chip.hint}</small></span><ChevronRight/>
    </button>)}
  </div>;
}

// 달력 위젯. 예전에는 달을 바꿀 수 없었고(setMonth 를 아무도 부르지 않았다) 어느 날을 눌러도
// 전체 달력으로 나가 버려, 위젯 안에서는 오늘 말고 아무 날도 볼 수 없었다.
// 이제 날짜를 고르면 그 날 일정이 아래에 뜨고, 키보드 화살표로 날짜 사이를 옮긴다.
function MiniCalendar({onOpenFull}:{onOpenFull:()=>void}){
  const startOfToday=()=>{const value=new Date();value.setHours(0,0,0,0);return value};
  const[selected,setSelected]=useState(startOfToday);
  const[month,setMonth]=useState(()=>{const now=new Date();return new Date(now.getFullYear(),now.getMonth(),1)});
  const[items,setItems]=useState<any[]>([]);
  const gridRef=useRef<HTMLDivElement>(null);
  // 화살표로 옮겼을 때만 초점을 따라 보낸다. 마우스로 고른 날에 초점을 뺏으면 스크롤이 튄다.
  const moveFocus=useRef(false);
  const gridStart=useMemo(()=>{const value=new Date(month);value.setDate(1-value.getDay());value.setHours(0,0,0,0);return value},[month]);
  // 달력은 그 달을 덮는 주만 그린다. 42칸 고정은 달마다 빈 줄 한두 개를 만든다.
  const weeks=useMemo(()=>Math.ceil((month.getDay()+new Date(month.getFullYear(),month.getMonth()+1,0).getDate())/7),[month]);
  const gridEnd=useMemo(()=>{const value=new Date(gridStart);value.setDate(value.getDate()+weeks*7);return value},[gridStart,weeks]);
  useEffect(()=>{let alive=true;requestApi<any>('calendar',{from:gridStart.toISOString(),to:gridEnd.toISOString()}).then(d=>{if(alive)setItems(d.items??[])}).catch(()=>{});return()=>{alive=false}},[gridStart.getTime(),gridEnd.getTime()]);
  const byDay=useMemo(()=>{const map=new Map<string,number>();for(const item of items){const key=localDayKey(new Date(item.starts_at));map.set(key,(map.get(key)??0)+1)}return map},[items]);
  const cells=useMemo(()=>Array.from({length:weeks*7},(_,index)=>{const value=new Date(gridStart);value.setDate(value.getDate()+index);return value}),[gridStart,weeks]);
  const todayKey=localDayKey(new Date());
  const selectedKey=localDayKey(selected);
  const pick=(day:Date,keepFocus=false)=>{
    const value=new Date(day);value.setHours(0,0,0,0);
    moveFocus.current=keepFocus;
    setSelected(value);
    if(value.getFullYear()!==month.getFullYear()||value.getMonth()!==month.getMonth())setMonth(new Date(value.getFullYear(),value.getMonth(),1));
  };
  const shiftDays=(days:number)=>{const next=new Date(selected);next.setDate(next.getDate()+days);pick(next,true)};
  // 달 이동은 날짜를 그 달의 마지막 날로 눌러 준다. 1/31 에서 한 달 뒤가 3/3 이 되면 안 된다.
  const shiftMonths=(months:number)=>{
    const anchor=new Date(selected.getFullYear(),selected.getMonth()+months,1);
    const lastDay=new Date(anchor.getFullYear(),anchor.getMonth()+1,0).getDate();
    anchor.setDate(Math.min(selected.getDate(),lastDay));
    pick(anchor,true);
  };
  useEffect(()=>{if(!moveFocus.current)return;moveFocus.current=false;gridRef.current?.querySelector<HTMLButtonElement>('.cell.selected')?.focus()},[selectedKey]);
  const onGridKey=(event:ReactKeyboardEvent<HTMLDivElement>)=>{
    const steps:Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7};
    const step=steps[event.key];
    if(step!==undefined){event.preventDefault();shiftDays(step);return}
    if(event.key==='Home'){event.preventDefault();shiftDays(-selected.getDay());return}
    if(event.key==='End'){event.preventDefault();shiftDays(6-selected.getDay());return}
    if(event.key==='PageUp'){event.preventDefault();shiftMonths(-1);return}
    if(event.key==='PageDown'){event.preventDefault();shiftMonths(1)}
  };
  const dayItems=items.filter(item=>localDayKey(new Date(item.starts_at))===selectedKey)
    .sort((a,b)=>new Date(a.starts_at).getTime()-new Date(b.starts_at).getTime());
  const dayLabel=selectedKey===todayKey?'오늘':`${selected.getMonth()+1}월 ${selected.getDate()}일`;
  return <section className="widget span7 widget-calendar" aria-labelledby="mini-cal-title">
    <header className="widget-head"><h2 id="mini-cal-title">일정</h2><button type="button" className="widget-link" onClick={onOpenFull}>달력 전체<ChevronRight/></button></header>
    <div className="mini-cal-body">
    <div className="mini-cal-month-block">
    <div className="mini-cal-month">
      <button type="button" className="mini-cal-step" onClick={()=>shiftMonths(-1)} aria-label="이전 달"><ChevronLeft/></button>
      <b>{month.getFullYear()}년 {month.getMonth()+1}월</b>
      <button type="button" className="mini-cal-step" onClick={()=>shiftMonths(1)} aria-label="다음 달"><ChevronRight/></button>
    </div>
    <div className="mini-cal-grid" ref={gridRef} onKeyDown={onGridKey}>
      {['일','월','화','수','목','금','토'].map(day=><span className="dow" key={day}>{day}</span>)}
      {cells.map(cell=>{const key=localDayKey(cell);const count=byDay.get(key)??0;const inMonth=cell.getMonth()===month.getMonth();const isSelected=key===selectedKey;
        return <button type="button" key={key} tabIndex={isSelected?0:-1} aria-pressed={isSelected}
          className={`cell${inMonth?'':' dim'}${key===todayKey?' today':''}${isSelected?' selected':''}`}
          onClick={()=>pick(cell)}
          aria-label={`${cell.getMonth()+1}월 ${cell.getDate()}일${count?` · 일정 ${count}건`:' · 일정 없음'}`}>{cell.getDate()}{count>0&&<i className="dot"/>}</button>})}
    </div>
    </div>
    <div className="today-agenda">
      <span className="agenda-label">{dayLabel} 일정 {dayItems.length}건</span>
      {dayItems.length?dayItems.slice(0,4).map(item=>{const time=new Date(item.starts_at);
        return <div className="agenda-row" key={item.event_id??item.starts_at}>{item.all_day?<time>종일</time>:<time>{String(time.getHours()).padStart(2,'0')}:{String(time.getMinutes()).padStart(2,'0')}</time>}<span>{item.title}</span></div>}):
        <div className="agenda-empty"><p>{dayLabel}에 등록된 일정이 없습니다.</p><button type="button" className="widget-link" onClick={onOpenFull}>달력에서 일정 만들기<ChevronRight/></button></div>}
      {dayItems.length>4&&<span className="widget-foot">외 {dayItems.length-4}건</span>}
    </div>
    </div>
  </section>;
}

function ReplyOverdue({items,onOpen}:{items:any[];onOpen:()=>void}){
  const todayStart=new Date();todayStart.setHours(0,0,0,0);
  const overdue=(items??[]).filter(item=>item.next_contact_at&&!['converted','not_engaged','closed'].includes(item.status)&&new Date(item.next_contact_at)<todayStart);
  return <section className="widget span5" aria-labelledby="reply-overdue-title">
    <header className="widget-head"><h2 id="reply-overdue-title">회신 지연</h2><button type="button" className="widget-link" onClick={onOpen}>문의·상담<ChevronRight/></button></header>
    {overdue.length?overdue.slice(0,4).map(item=>{
      const days=Math.max(1,Math.ceil((todayStart.getTime()-new Date(item.next_contact_at).getTime())/86400000));
      return <button type="button" className="reply-row" key={item.inquiry_id} onClick={onOpen}><div><strong>{visibleName(item)}</strong><p>{formatDate(item.next_contact_at)} 약속 · {days}일 경과</p></div><Status value={item.status}/></button>;
    }):<div className="agenda-empty"><p>밀린 회신이 없습니다.</p></div>}
  </section>;
}

function MemoPad({actorId}:{actorId:string}){
  return officeMode ? <OfficeNote/> : <LocalMemoPad actorId={actorId}/>;
}
function LocalMemoPad({actorId}:{actorId:string}){
  const storageKey=`chiyu.memo.${actorId}`;
  const[value,setValue]=useState('');
  const[saved,setSaved]=useState(true);
  useEffect(()=>{setValue(localStorage.getItem(storageKey)??'');setSaved(true)},[storageKey]);
  useEffect(()=>{
    if(saved)return;
    const timer=setTimeout(()=>{localStorage.setItem(storageKey,value);setSaved(true)},600);
    return()=>clearTimeout(timer);
  },[value,saved,storageKey]);
  return <section className="widget widget-memo span5" aria-labelledby="memo-pad-title">
    <header className="widget-head"><h2 id="memo-pad-title">메모</h2><span className="widget-meta" role="status" key={saved?'saved':'typing'}>{saved?'저장됨':'입력 중…'}</span></header>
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
  <PageTitle title="오늘 할 일" description="지금 눌러야 하는 것만 순서대로 모았습니다." actions={<Button icon={<Plus/>} onClick={onNew}>새 문의 받기</Button>}/>
  <TodayBriefing/>
  <DdayStrip summary={dead.data?.summary} loading={dead.loading} onOpen={onDeadlines}/>
  <div className="home-grid">
    <section className="widget span7" aria-labelledby="today-work-title"><header className="widget-head"><h2 id="today-work-title">지금 처리할 것</h2><span className="widget-meta">{dash.data.tasks.length}건 · 기한순</span></header>
      <div className="work-list">{dash.data.tasks.length?dash.data.tasks.map((item:any)=>{
        // 아직 사건이 되지 않은 문의와 진행 중인 사건이 한 목록에 섞인다. 무엇을 누르는지
        // 모르면 안 되므로 표식과 다음 행동 문구를 종류에 맞게 나눈다.
        const isInquiry=item.task_kind==='inquiry';
        // 회신 약속이 없는 문의를 「미정」으로만 두면 날짜 칸이 전부 같아져 아무 정보도 주지 않는다.
        // 그때는 접수한 날을 보여 준다 — 오래 묵은 문의가 눈에 띄어야 한다.
        const due=item.task_due_at??(isInquiry?item.created_at:null);
        const dueIsPromise=Boolean(item.task_due_at);
        const day=due?new Date(due):null;
        return <button key={isInquiry?item.inquiry_id:item.case_id} className={`work-row${isInquiry?' work-row-inquiry':''}`}
          onClick={()=>isInquiry?onConsultations():onOpenCase(item.case_id)}>
          <span className="date-block"><b>{day?day.getDate():'–'}</b><small>{day?(dueIsPromise?`${day.getMonth()+1}월`:'접수'):'미정'}</small></span>
          <div><strong>{isInquiry?'상담 회신':item.next_action||'다음 행동 확인'}</strong>
            <p>{visibleName(item)} · {isInquiry?`${item.occupation_hint||'직종 미상'} · ${diseaseLabels[item.disease_hint]??'유형 확인 전'}`:item.title}</p></div>
          <Status value={isInquiry?item.status:item.stage}/>
          <span className="owner">{isInquiry?'문의':item.owner}</span><ChevronRight/></button>;
      }):<Empty title="지금 처리할 것이 없습니다" description="새 문의도, 이번 주 기한도 없습니다." action={<Button variant="secondary" icon={<Plus/>} onClick={onNew}>새 문의 받기</Button>}/>}</div></section>
    <ReplyOverdue items={dead.data?.consultations} onOpen={onConsultations}/>
    <MiniCalendar onOpenFull={onDeadlines}/>
    <MemoPad actorId={actorId}/>
  </div>
  </>
}

function Consultations({onNew,onOpen,onEngagement}:{onNew:()=>void;onOpen:(item:Inquiry)=>void;onEngagement:(item:Inquiry)=>void}){
  const{data,error,loading}=useRemote<{items:Inquiry[]}>('inquiries');
  const[filter,setFilter]=useState('all');
  if(loading)return<Loading/>;if(error)return<ErrorState error={error} retry={()=>location.reload()}/>;
  const items=data!.items.filter(i=>filter==='all'||i.status===filter);
  return <><PageTitle title="문의·상담" description="상담 단계와 정식 착수 뒤 고객·사건을 명확히 분리합니다." actions={<Button icon={<Plus/>} onClick={onNew}>새 문의 받기</Button>}/><PipelineStrip/>
    <section className="surface"><div className="table-toolbar"><div className="segmented">{[['all','전체'],['new','새 문의'],['consulted','상담 완료'],['engagement_review','착수 검토'],['not_engaged','미착수']].map(([id,label])=>{const count=id==='all'?data!.items.length:data!.items.filter(i=>i.status===id).length;return <button key={id} className={filter===id?'active':''} onClick={()=>setFilter(id??'all')}>{label}<em>{count}</em></button>})}</div><span>{items.length}건 · 내부망 실명 표시</span></div>
    <div className="table-scroll"><table><thead><tr><th>문의자</th><th>문의 개요</th><th>유입</th><th>상담 단계</th><th>문의일</th><th>다음 일정·담당</th><th/></tr></thead><tbody>{items.map(item=><tr key={item.inquiry_id}><td><strong>{visibleName(item)}</strong><small>{visiblePhone(item)}</small></td><td>{item.disease_hint==='etc'&&item.disease_detail?item.disease_detail:diseaseLabels[item.disease_hint??'']??'유형 확인 전'}<small>{item.occupation_hint??'직종 미입력'}</small></td><td>{item.source}{(item.source_detail??item.referrer_name)&&<small>{item.source_detail??item.referrer_name}</small>}</td><td><Status value={item.status}/></td><td><strong>{formatShortDate(item.received_at??item.created_at)}</strong><small>{elapsedLabel(item.received_at??item.created_at)}</small></td><td>{formatDate(item.next_contact_at)}<small>{item.owner??'미배정'}</small></td><td>{item.status==='engagement_review'?<button className="engagement-cta" onClick={()=>onEngagement(item)}><span>고객·사건 만들기</span><ArrowRight/></button>:<button className="row-action" onClick={()=>onOpen(item)}>상담 열기 <ChevronRight/></button>}</td></tr>)}</tbody></table></div></section></>;
}

function ConsultationDetail({inquiry,role,onBack,onDeleted,onEngagement}:{inquiry:Inquiry;role:Session['actor']['role'];onBack:()=>void;onDeleted:()=>void;onEngagement:(item:Inquiry)=>void}){
  const[current,setCurrent]=useState(inquiry);const[busy,setBusy]=useState(false);const[error,setError]=useState('');const[editing,setEditing]=useState(false);const[phone,setPhone]=useState(visiblePhone(inquiry));const[source,setSource]=useState(inquiry.source);const[disease,setDisease]=useState(inquiry.disease_hint??'');const[deleteOpen,setDeleteOpen]=useState(false);const[deleteBusy,setDeleteBusy]=useState(false);const[deleteError,setDeleteError]=useState('');
  const changeStatus=async(status:string)=>{setBusy(true);setError('');try{await requestApi('setInquiryStatus',{id:current.inquiry_id,body:{status}});const changed={...current,status};setCurrent(changed);return changed}catch(e){setError((e as Error).message);return null}finally{setBusy(false)}};
  const setLostReason=async(reason:string)=>{setBusy(true);setError('');try{await requestApi('updateInquiry',{id:current.inquiry_id,body:{lostReason:reason}});setCurrent({...current,lost_reason:reason||null})}catch(e){setError((e as Error).message)}finally{setBusy(false)}};
  const startEngagement=async()=>{const changed=current.status==='engagement_review'?current:await changeStatus('engagement_review');if(changed)onEngagement(changed)};
  const save=async(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();setBusy(true);setError('');const form=new FormData(event.currentTarget);const nextContact=String(form.get('nextContact')??'');const occupation=String(form.get('occupation')??'');const disease=String(form.get('disease')??'');const note=String(form.get('note')??'');const nextContactAt=nextContact?new Date(nextContact).toISOString():'';const sourceDetail=sourceDetailLabels[source]?String(form.get('sourceDetail')??''):'';const receivedAt=String(form.get('receivedAt')??'');const consultedAt=String(form.get('consultedAt')??'');const{occupation_hint:_oldOccupation,disease_hint:_oldDisease,consultation_note:_oldNote,next_contact_at:_oldNextContact,referrer_name:_oldReferrer,source_detail:_oldSourceDetail,received_at:_oldReceived,consulted_at:_oldConsulted,...base}=current;const changed:Inquiry={...base,display_name:String(form.get('name')),phone_display:phone,phone_last4:phone.replace(/\D/g,'').slice(-4),source,...(sourceDetail?{source_detail:sourceDetail}:{}),...(receivedAt?{received_at:new Date(`${receivedAt}T00:00:00`).toISOString()}:{}),...(consultedAt?{consulted_at:consultedAt}:{}),search_keyword:String(form.get('searchKeyword')??'')||null,campaign_code:String(form.get('campaignCode')??'')||null,lost_reason:String(form.get('lostReason')??'')||null,first_response_at:form.get('firstResponseAt')?new Date(String(form.get('firstResponseAt'))).toISOString():null,...(occupation?{occupation_hint:occupation}:{}),...(disease?{disease_hint:disease}:{}),...(note?{consultation_note:note}:{}),...(nextContactAt?{next_contact_at:nextContactAt}:{})};try{await requestApi('updateInquiry',{id:current.inquiry_id,body:{displayName:changed.display_name,phone,source,sourceDetail,receivedAt:receivedAt||undefined,consultedAt,searchKeyword:String(form.get('searchKeyword')??''),campaignCode:String(form.get('campaignCode')??''),lostReason:String(form.get('lostReason')??''),firstResponseAt:form.get('firstResponseAt')?new Date(String(form.get('firstResponseAt'))).toISOString():'',occupationHint:occupation,diseaseHint:disease||undefined,diseaseDetail:disease==='etc'?String(form.get('diseaseDetail')??''):undefined,consultationNote:note,nextContactAt:nextContactAt||null}});setCurrent(changed);setEditing(false)}catch(e){setError((e as Error).message)}finally{setBusy(false)}};
  const remove=async(reason:string)=>{setDeleteBusy(true);setDeleteError('');try{await requestApi('deleteInquiry',{id:current.inquiry_id,body:{reason}});onDeleted()}catch(e){setDeleteError((e as Error).message)}finally{setDeleteBusy(false)}};
  const editAction=()=>{setPhone(visiblePhone(current));setSource(current.source);setError('');setEditing(true)};
  return <><PageTitle back={onBack} title={`${visibleName(current)} 상담`} description={`${visiblePhone(current)} · ${current.source}${current.referrer_name?`(${current.referrer_name})`:''} 유입 · 담당 ${current.owner??'미배정'}`} actions={<div className="record-edit-actions"><Status value={current.status}/>{!current.pii_masked&&!editing&&<Button variant="secondary" icon={<FilePenLine/>} onClick={editAction}>수정</Button>}{<Button variant="danger" icon={<Trash2/>} onClick={()=>{setDeleteError('');setDeleteOpen(true)}}>삭제</Button>}</div>}/>
    <div className="consultation-layout">{editing?<form className="surface consultation-record record-edit-form" onSubmit={save}><div className="section-head"><div><h2>문의 기록 수정</h2><p>저장하면 문의 목록과 다음 상담 일정에 바로 반영됩니다.</p></div></div><div className="field-grid"><label><span>문의자 이름 *</span><input name="name" required defaultValue={visibleName(current)}/></label><label><span>연락처 *</span><input name="phone" required inputMode="numeric" maxLength={13} value={phone} onChange={event=>setPhone(formatKoreanMobile(event.target.value))}/></label><label><span>유입 경로 *</span><select name="source" value={source} onChange={event=>setSource(event.target.value)}>{[...new Set([...inquirySources,current.source])].map(item=><option key={item}>{item}</option>)}</select></label>{sourceDetailLabels[source]&&<label><span>{sourceDetailLabels[source]}</span><input name="sourceDetail" maxLength={200} defaultValue={current.source_detail??current.referrer_name??''} placeholder={sourceDetailHints[source]}/></label>}<label><span>접수 날짜</span><input name="receivedAt" type="date" defaultValue={dateInputValue(current.received_at??current.created_at)}/></label><label><span>상담 날짜</span><input name="consultedAt" type="date" defaultValue={current.consulted_at??''}/></label><label><span>유입 검색어</span><input name="searchKeyword" maxLength={200} defaultValue={current.search_keyword??''}/></label><label><span>캠페인 코드</span><input name="campaignCode" maxLength={80} defaultValue={current.campaign_code??''}/></label><label><span>첫 회신 시각</span><input name="firstResponseAt" type="datetime-local" defaultValue={toLocalInput(current.first_response_at)}/><small className="field-help">상태를 처음 바꾼 때가 자동으로 적힙니다. 실제로 연락한 때가 다르면 고치세요.</small></label><label><span>놓친 이유</span><select name="lostReason" defaultValue={current.lost_reason??''}><option value="">고르지 않음</option>{LOST_REASON_OPTIONS.map(reason=><option key={reason}>{reason}</option>)}</select></label><label><span>직종 힌트</span><input name="occupation" defaultValue={current.occupation_hint??''}/></label><label><span>문의 유형</span><select name="disease" value={disease} onChange={event=>setDisease(event.target.value)}><option value="">상담 후 확인</option>{Object.entries(diseaseLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>{disease==='etc'&&<label><span>어떤 재해인지</span><input name="diseaseDetail" maxLength={200} defaultValue={current.disease_detail??''} placeholder="예: 화학물질 중독"/></label>}<label><span>다음 연락</span><input name="nextContact" type="datetime-local" defaultValue={localDateTimeValue(current.next_contact_at)}/></label><label className="span-2"><span>상담 개요</span><textarea name="note" rows={5} defaultValue={current.consultation_note??''}/></label></div>{error&&<Notice tone="danger" title="수정하지 못했습니다">{error}</Notice>}<div className="form-footer"><Button variant="quiet" disabled={busy} onClick={()=>{setEditing(false);setError('')}}>취소</Button><Button type="submit" disabled={busy} icon={busy?<RefreshCw className="spin"/>:<Check/>}>{busy?'저장 중':'수정 내용 저장'}</Button></div></form>:<section className="surface consultation-record"><div className="section-head"><div><h2>상담 기록</h2><p>착수 전 문의 단계의 최소정보입니다.</p></div></div><dl><dt>문의 유형</dt><dd>{diseaseLabels[current.disease_hint??'']??'상담 후 확인'}</dd><dt>직종 힌트</dt><dd>{current.occupation_hint??'미입력'}</dd><dt>다음 연락</dt><dd>{formatDate(current.next_contact_at)}</dd><dt>문의 접수</dt><dd>{formatDate(current.received_at??current.created_at)}</dd><dt>상담 날짜</dt><dd>{current.consulted_at?formatShortDate(`${current.consulted_at}T00:00:00`):'미입력'}</dd><dt>유입 검색어</dt><dd>{current.search_keyword||'미입력'}{current.campaign_code?` · ${current.campaign_code}`:''}</dd><dt>첫 회신</dt><dd>{current.first_response_at?formatDate(current.first_response_at):'기록 없음'}</dd>{current.lost_reason&&<><dt>놓친 이유</dt><dd>{current.lost_reason}</dd></>}</dl><div className="consultation-note"><span>상담 개요</span><p>{current.consultation_note??'기록된 상담 개요가 없습니다.'}</p></div></section>}
    <aside className="surface consultation-actions"><h2>다음 단계</h2><p>착수하기로 했다면 바로 고객·사건 입력 화면으로 이동합니다.</p>{current.status==='converted'?<Notice tone="success" title="착수 전환 완료">고객과 사건이 생성되어 사건 운영 화면으로 이동했습니다.</Notice>:<><label className="status-change-field"><span>상담 상태</span><select aria-label="상담 상태" value={current.status} disabled={busy} onChange={event=>void changeStatus(event.target.value)}>{inquiryStatusChoices.map(value=><option key={value} value={value}>{statusLabels[value]??value}</option>)}</select><small className="field-help">앞뒤 순서에 관계없이 언제든 되돌릴 수 있습니다.</small></label>{['not_engaged','closed'].includes(current.status)&&<label className="status-change-field"><span>놓친 이유</span><select aria-label="놓친 이유" value={current.lost_reason??''} disabled={busy} onChange={event=>void setLostReason(event.target.value)}><option value="">고르지 않음</option>{LOST_REASON_OPTIONS.map(reason=><option key={reason}>{reason}</option>)}</select><small className="field-help">어디서 새는지 영업 분석이 셉니다.</small></label>}<Button disabled={busy} onClick={startEngagement} icon={<ArrowRight/>}>{current.status==='engagement_review'?'고객·사건 정보 입력':'착수하고 고객·사건 만들기'}</Button><Notice tone="info" title="바로 이어서 입력">처음 받은 이름·연락처·직종·상담 메모를 착수 폼의 맞는 칸에 미리 채웁니다.</Notice></>}{error&&!editing&&<Notice tone="danger" title="상태를 바꾸지 못했습니다">{error}</Notice>}</aside></div>
    <RecordDeleteDialog open={deleteOpen} recordLabel="문의 기록" busy={deleteBusy} error={deleteError} onClose={()=>{if(!deleteBusy)setDeleteOpen(false)}} onConfirm={remove}/></>;
}

function NewInquiry({onDone,onBack}:{onDone:()=>void;onBack:()=>void}){
  const[saving,setSaving]=useState(false);const[error,setError]=useState('');const[phone,setPhone]=useState('');const[source,setSource]=useState(inquirySources[0]!);const[disease,setDisease]=useState('');
  const submit=async(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();setSaving(true);setError('');const form=new FormData(e.currentTarget);try{await requestApi('createInquiry',{idempotencyKey:crypto.randomUUID(),body:{displayName:form.get('name'),phone,source,sourceDetail:form.get('sourceDetail')||undefined,receivedAt:form.get('receivedAt')||undefined,consultedAt:form.get('consultedAt')||undefined,searchKeyword:form.get('searchKeyword')||undefined,campaignCode:form.get('campaignCode')||undefined,occupationHint:form.get('occupation')||undefined,diseaseHint:disease||undefined,diseaseDetail:disease==='etc'?form.get('diseaseDetail')||undefined:undefined,consultationNote:form.get('note')||undefined}});onDone()}catch(err){setError((err as Error).message)}finally{setSaving(false)}};
  return <><PageTitle back={onBack} title="새 문의 받기" description="상담 연락에 필요한 정보만 받고, 아직 고객이나 사건을 만들지 않습니다."/><div className="form-layout"><form className="surface form-surface" onSubmit={submit}><div className="section-head"><div><h2>기본 접수</h2><p>전화 상담 중 30초 안에 기록할 수 있는 범위입니다.</p></div><span className="form-step">1 / 1</span></div><div className="field-grid"><label><span>문의자 이름 *</span><input name="name" required autoComplete="name" placeholder="예: 이도윤"/></label><label><span>연락처 *</span><input name="phone" required inputMode="numeric" autoComplete="tel" maxLength={13} value={phone} onChange={e=>setPhone(formatKoreanMobile(e.target.value))} placeholder="010-0000-0000"/><small className="field-help">숫자만 입력해도 010-0000-0000 형식으로 정리됩니다.</small></label><label><span>유입 경로 *</span><select name="source" value={source} onChange={e=>setSource(e.target.value)}>{inquirySources.map(item=><option key={item}>{item}</option>)}</select></label>{sourceDetailLabels[source]&&<label><span>{sourceDetailLabels[source]}</span><input name="sourceDetail" maxLength={200} placeholder={sourceDetailHints[source]}/><small className="field-help">경로만 남기면 나중에 무엇이었는지 알 수 없습니다. 이 칸도 암호화해 저장합니다.</small></label>}<label><span>접수 날짜 *</span><input name="receivedAt" type="date" required defaultValue={todayInputValue()}/><small className="field-help">오늘 날짜로 채워 둡니다. 어제 받은 문의면 눌러서 고치세요.</small></label><label><span>상담 날짜</span><input name="consultedAt" type="date"/><small className="field-help">상담을 실제로 한 날입니다. 아직 안 했으면 비워 둡니다.</small></label><label><span>유입 검색어</span><input name="searchKeyword" maxLength={200} placeholder="예: 회전근개파열 산재"/><small className="field-help">어떤 말로 찾아왔는지 알면 광고·글이 착수까지 이어졌는지 잴 수 있습니다. 모르면 비워 둡니다.</small></label><label><span>캠페인 코드</span><input name="campaignCode" maxLength={80} placeholder="예: BLOG-MSK-01"/><small className="field-help">어느 글·광고·전단에서 왔는지 사무소가 붙인 이름입니다.</small></label><label><span>직종 힌트</span><input name="occupation" placeholder="예: 용접공"/></label><label><span>문의 유형</span><select name="disease" value={disease} onChange={e=>setDisease(e.target.value)}><option value="">상담 후 확인</option>{Object.entries(diseaseLabels).map(([id,label])=><option value={id} key={id}>{label}</option>)}</select></label>{disease==='etc'&&<label><span>어떤 재해인지</span><input name="diseaseDetail" maxLength={200} placeholder="예: 화학물질 중독"/><small className="field-help">목록에 없는 재해를 적어 두면 상담 때 그대로 보입니다.</small></label>}<label className="span-2"><span>상담 개요</span><textarea name="note" rows={5} placeholder="정확한 판단이 아니라 첫 상담에 필요한 사실만 기록합니다."/></label></div>{error&&<Notice tone="danger" title="저장하지 못했습니다">{error}</Notice>}<div className="form-footer"><Button variant="quiet" onClick={onBack}>취소</Button><Button type="submit" disabled={saving} icon={saving?<RefreshCw className="spin"/>:<Check/>}>{saving?'저장 중':'문의·상담함에 저장'}</Button></div></form><aside className="privacy-panel"><LockKeyhole/><h3>이 단계에서 받지 않습니다</h3><ul><li>주민등록번호</li><li>상세 주소와 계좌</li><li>진단서·신분증 원문</li><li>구체적인 민감정보 서류</li></ul><p>착수가 확정되면 처리근거를 확인한 뒤 필요한 입력칸만 단계적으로 엽니다.</p></aside></div></>;
}

type WorkbookPreview={
  sheets:{sheet:string;diseaseId:string;rows:number}[];
  skippedSheets:{sheet:string;reason:string}[];
  columns:{sheet:string;matched:{column:string;field:string}[];unmatchedFileColumns:string[];unusedFormFields:string[];identityColumns:string[]}[];
  rows:{sheet:string;rowNumber:number;diseaseId:string;caseReference:string;caseTitle:string;displayName:string;phone:string;hasRrn:boolean;reasons:string[];needsReview:boolean}[];
  totalRows:number;needsReviewCount:number;
};

// 엑셀 삽입·추출. 넣기 전에 무엇이 들어가고 무엇이 안 맞는지 먼저 보여 준다.
// 맞추지 못한 열을 조용히 버리면 사용자는 빠진 사실을 영영 모른다.
function CaseWorkbook({onImported}:{onImported:()=>void}){
  const[open,setOpen]=useState<'none'|'export'|'import'>('none');
  const[diseases,setDiseases]=useState<{diseaseId:string;sheet:string}[]>([]);
  useEffect(()=>{requestApi<{diseases:{diseaseId:string;sheet:string}[]}>('caseWorkbookOptions').then(result=>setDiseases(result.diseases)).catch(()=>setDiseases([]))},[]);
  const[scope,setScope]=useState<'all'|'analysis'|string>('all');
  const[busy,setBusy]=useState(false);
  const[message,setMessage]=useState<{tone:'info'|'warning'|'danger'|'success';title:string;text:string}|null>(null);
  const[preview,setPreview]=useState<WorkbookPreview|null>(null);
  const[picked,setPicked]=useState<Set<string>>(new Set());
  // 고른 줄만 넣으려면 확정할 때도 같은 파일이 필요하다. 미리보기와 확정이 다른 파일을 보면 안 된다.
  const[fileBase64,setFileBase64]=useState('');

  const rowKey=(row:{sheet:string;rowNumber:number})=>`${row.sheet}|${row.rowNumber}`;

  const runExport=async()=>{
    setBusy(true);setMessage(null);
    try{
      const mode=scope==='all'||scope==='analysis'?scope:'disease';
      const result=await requestApi<{filename:string;base64:string;caseCount:number;notice:string;sheets:{sheet:string;rows:number}[]}>('exportCaseWorkbook',mode==='disease'?{mode,diseaseId:scope}:{mode});
      const saved=await window.chiyu!.saveBase64({filename:result.filename,base64:result.base64});
      setMessage(saved.saved
        ?{tone:'success',title:`사건 ${result.caseCount}건을 내보냈습니다.`,text:`${saved.path ?? result.filename} · ${result.notice}`}
        :{tone:'info',title:'저장을 취소했습니다.',text:'파일은 만들어지지 않았습니다.'});
    }catch(error){setMessage({tone:'danger',title:'내보내지 못했습니다.',text:(error as ApiRequestError).message});}
    finally{setBusy(false);}
  };

  const pickFile=async()=>{
    setBusy(true);setMessage(null);setPreview(null);
    try{
      const file=await window.chiyu!.selectFile();
      if(!file.selected||!file.base64){setBusy(false);return;}
      setFileBase64(file.base64);
      const result=await requestApi<WorkbookPreview>('previewCaseWorkbook',{base64:file.base64});
      setPreview(result);
      setPicked(new Set(result.rows.filter(row=>!row.needsReview).map(rowKey)));
    }catch(error){setMessage({tone:'danger',title:'파일을 읽지 못했습니다.',text:(error as ApiRequestError).message});}
    finally{setBusy(false);}
  };

  const runImport=async()=>{
    if(!preview)return;
    setBusy(true);setMessage(null);
    try{
      const result=await requestApi<{createdCount:number;skipped:{sheet:string;rowNumber:number;reason:string}[];notice:string|null}>('importCaseWorkbook',{base64:fileBase64,selected:[...picked],idempotencyKey:`workbook-${Date.now()}`});
      const skippedText=result.skipped.length?` 넣지 않은 줄 ${result.skipped.length}개 — ${result.skipped[0]!.reason}`:'';
      setMessage({tone:result.createdCount?'success':'warning',title:`사건 ${result.createdCount}건을 넣었습니다.`,text:`${result.notice??''}${skippedText}`.trim()||'사건 원장에서 확인해 주세요.'});
      setPreview(null);setPicked(new Set());setFileBase64('');onImported();
    }catch(error){setMessage({tone:'danger',title:'넣지 못했습니다.',text:(error as ApiRequestError).message});}
    finally{setBusy(false);}
  };

  const toggleRow=(key:string)=>setPicked(current=>{const next=new Set(current);if(next.has(key))next.delete(key);else next.add(key);return next});
  const unmatchedTotal=(preview?.columns??[]).reduce((sum,sheet)=>sum+sheet.unmatchedFileColumns.length,0);

  return <section className="surface case-workbook" aria-labelledby="case-workbook-title">
    <header className="case-workbook-head">
      <div><h2 id="case-workbook-title">엑셀 삽입·추출</h2><p>쓰시던 엑셀 양식 그대로 넣고 뺄 수 있습니다.</p></div>
      <div className="case-workbook-actions">
        <Button variant={open==='import'?'primary':'secondary'} icon={<Upload/>} onClick={()=>{setOpen(open==='import'?'none':'import');setMessage(null)}}>엑셀 삽입</Button>
        <Button variant={open==='export'?'primary':'secondary'} icon={<FileSpreadsheet/>} onClick={()=>{setOpen(open==='export'?'none':'export');setMessage(null)}}>엑셀 추출</Button>
      </div>
    </header>

    {message&&<Notice tone={message.tone} title={message.title}>{message.text}</Notice>}

    {open==='export'&&<div className="case-workbook-body">
      <label className="case-select"><span>내보낼 범위</span>
        <select value={scope} onChange={event=>setScope(event.target.value)}>
          <option value="all">전체 재해 — 한 파일에 시트별로</option>
          {diseases.map(row=><option value={row.diseaseId} key={row.diseaseId}>{diseaseLabels[row.diseaseId]??row.sheet} — {row.sheet} 시트 양식 그대로</option>)}
          <option value="analysis">분석용 — 이름·연락처·주민번호 제외</option>
        </select>
      </label>
      <p className="case-workbook-note">{scope==='analysis'
        ?'사람을 특정하는 칸이 하나라도 남아 있으면 파일을 만들지 않습니다.'
        :'주민번호는 봉투에 남고 파일에는 담기지 않습니다.'}</p>
      <Button icon={<FileSpreadsheet/>} disabled={busy} onClick={runExport}>{busy?'만드는 중…':'엑셀 파일 만들기'}</Button>
    </div>}

    {open==='import'&&<div className="case-workbook-body">
      <Button variant="secondary" icon={<Upload/>} disabled={busy} onClick={pickFile}>{busy?'읽는 중…':'엑셀 파일 고르기'}</Button>

      {preview&&<div className="workbook-preview">
        <div className="workbook-preview-summary">
          <div><span>읽은 줄</span><b>{preview.totalRows}</b></div>
          <div className={preview.needsReviewCount?'attention':''}><span>확인 필요</span><b>{preview.needsReviewCount}</b></div>
          <div className={unmatchedTotal?'attention':''}><span>못 맞춘 열</span><b>{unmatchedTotal}</b></div>
          <div><span>넣을 줄</span><b>{picked.size}</b></div>
        </div>

        <div className="workbook-sheets">{preview.sheets.map(sheet=>{
          const columns=preview.columns.find(entry=>entry.sheet===sheet.sheet);
          return <article key={sheet.sheet}>
            <header><strong>{sheet.sheet}</strong><span>{sheet.rows}줄 · 맞춘 칸 {columns?.matched.length??0}개</span></header>
            {columns?.unmatchedFileColumns.length
              ? <p className="workbook-unmatched">양식에 없는 열이라 넣지 않습니다 — {columns.unmatchedFileColumns.join(' · ')}</p>
              : <p className="workbook-matched">모든 열을 양식 칸에 맞췄습니다.</p>}
          </article>;
        })}</div>

        {preview.skippedSheets.length>0&&<p className="workbook-unmatched">읽지 못한 시트 — {preview.skippedSheets.map(sheet=>`${sheet.sheet}(${sheet.reason})`).join(' · ')}</p>}

        <div className="workbook-rows">
          <header><strong>넣을 줄 고르기</strong><span>확인이 필요한 줄은 처음에 빼 두었습니다.</span></header>
          <div className="workbook-row-scroll"><table><thead><tr><th><span className="sr-only">선택</span></th><th>시트·연번</th><th>고객</th><th>확인할 점</th></tr></thead><tbody>
            {preview.rows.map(row=>{const key=rowKey(row);return <tr key={key} className={row.needsReview?'needs-review':''}>
              <td><input type="checkbox" checked={picked.has(key)} onChange={()=>toggleRow(key)} aria-label={`${row.sheet} ${row.caseReference||row.rowNumber} 넣기`}/></td>
              <td><strong>{row.sheet}</strong><small>{row.caseReference||'연번 없음'}</small></td>
              <td><strong>{row.displayName}</strong><small>{row.phone}</small></td>
              <td>{row.reasons.length?row.reasons.join(' · '):'바로 넣을 수 있습니다.'}</td>
            </tr>})}
          </tbody></table></div>
        </div>

        <Button icon={<Check/>} disabled={busy||!picked.size} onClick={runImport}>{busy?'넣는 중…':`고른 ${picked.size}줄 넣기`}</Button>
      </div>}
    </div>}
  </section>;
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
    {/* 단계 선택은 원장 위의 한 줄이다. 카드 안에 카드를 넣어 테두리를 세 겹 두지 않는다. */}
    <div className="case-operations-layout"><section className="surface case-ledger" aria-labelledby="case-ledger-title"><header className="case-ledger-head"><div><h2 id="case-ledger-title">사건 원장</h2><p>기한 경과와 48시간 내 업무를 먼저 표시합니다.</p></div><span><b>{items.length}</b> / {total}건</span></header>
      <div className="segmented case-stage-tabs" role="group" aria-label="사건 단계">
        <button type="button" className={stageGroup==='all'?'active':''} aria-pressed={stageGroup==='all'} onClick={()=>chooseStageGroup('all')}>전체<em>{total}</em></button>
        {stageGroups.map(group=><button type="button" key={group.id} className={stageGroup===group.id?'active':''} aria-pressed={stageGroup===group.id} onClick={()=>chooseStageGroup(group.id)}>{group.label}<em>{group.count}</em></button>)}
      </div>
      <div className="case-list-toolbar"><div className="search-field case-search"><Search/><label className="sr-only" htmlFor="case-search-input">착수 사건 검색</label><input id="case-search-input" value={q} onChange={e=>setQ(e.target.value)} placeholder="고객, 연락처, 사건명, 다음 행동 검색"/></div><label className="case-select"><span>세부 단계</span><select value={stage} onChange={e=>setStage(e.target.value)}><option value="all">전체 단계</option>{stages.map(value=><option value={value} key={value}>{value}</option>)}</select></label><label className="case-select"><span>담당자</span><select value={owner} onChange={e=>setOwner(e.target.value)}><option value="all">전체 담당자</option>{owners.map(value=><option value={value} key={value}>{value}</option>)}</select></label>{hasFilters&&<button type="button" className="case-filter-reset" onClick={clearFilters}><X/>조건 초기화</button>}</div>
      <div className="case-table-scroll"><table className="case-ledger-table"><thead><tr><th>고객·사건</th><th>재해·진행</th><th>다음 행동·기한</th><th>담당</th><th>착수 정보</th><th><span className="sr-only">상세 열기</span></th></tr></thead>{groupedItems.map(group=>{const expanded=expandedGroups.includes(group.id);const visibleItems=expanded?group.items:group.items.slice(0,CASE_GROUP_PREVIEW_SIZE);const hiddenCount=group.items.length-visibleItems.length;return <tbody key={group.id}><tr className="case-table-group"><th colSpan={6}><div><div><span>{group.label}</span><small>{group.description}</small></div><div className="case-group-actions"><b>{group.items.length}건</b>{group.items.length>CASE_GROUP_PREVIEW_SIZE&&<button type="button" aria-expanded={expanded} onClick={()=>toggleGroup(group.id)}>{expanded?'접기':`${hiddenCount}건 더 보기`}</button>}</div></div></th></tr>{visibleItems.map(item=>{const deadline=caseDeadline(item.due_at);return <tr className="case-data-row" key={item.case_id} onClick={()=>onOpen(item.case_id)}><td className="case-cell-primary"><button type="button" onClick={event=>{event.stopPropagation();onOpen(item.case_id)}}><strong>{visibleName(item)}</strong><small>{visiblePhone(item)} · {item.title}</small></button></td><td className="case-cell-stage"><span className="case-cell-label">진행</span><strong>{canonicalStageLabel(item.stage)}</strong><small>{diseaseLabels[item.disease_id]??item.disease_id}</small></td><td className="case-cell-action"><span className="case-cell-label">다음 행동</span><strong>{item.next_action??'다음 행동 확인 필요'}</strong><small><span className={`case-due case-due-${deadline.tone}`}>{deadline.label}</span>{item.due_at?formatDate(item.due_at):'담당자가 기한을 지정해야 합니다.'}</small></td><td className="case-cell-owner"><span className="case-cell-label">담당</span><span className="case-owner-mark" aria-hidden="true">{item.owner[0]??'–'}</span><strong>{item.owner}</strong></td><td className="case-cell-dates"><span className="case-cell-label">착수 정보</span><strong>{formatShortDate(item.intake_at)}</strong><small>정식 착수 · 약정 {formatShortDate(item.agreement_at)}</small></td><td className="case-cell-open"><button type="button" aria-label={`${visibleName(item)} ${item.title} 상세 열기`} onClick={event=>{event.stopPropagation();onOpen(item.case_id)}}><ChevronRight/></button></td></tr>})}</tbody>})}</table>{!items.length&&<Empty title={hasFilters?'조건에 맞는 사건이 없습니다':'착수된 사건이 없습니다'} description={hasFilters?'단계·기한·검색 조건을 초기화한 뒤 다시 확인해 주세요.':'문의·상담에서 착수를 완료하면 사건이 이 원장에 자동으로 표시됩니다.'} action={hasFilters?<Button variant="secondary" onClick={clearFilters}>조건 초기화</Button>:undefined}/>}</div>
      <CaseWorkbook onImported={reload}/>
    </section><aside className="surface case-operations-rail" aria-label="사건 운영 요약"><header><h2>운영 요약</h2><p>누르면 원장이 그 조건으로 좁혀집니다.</p></header><section className="case-attention"><h3>우선 확인</h3><button type="button" className={attention==='overdue'?'active':''} aria-pressed={attention==='overdue'} onClick={()=>chooseAttention('overdue')}><span>기한 경과</span><b>{overdue}건</b><small>즉시 확인</small></button><button type="button" className={attention==='urgent'?'active':''} aria-pressed={attention==='urgent'} onClick={()=>chooseAttention('urgent')}><span>48시간 내</span><b>{urgent}건</b><small>오늘 우선</small></button><button type="button" className={attention==='missing-action'?'active':''} aria-pressed={attention==='missing-action'} onClick={()=>chooseAttention('missing-action')}><span>다음 행동 미지정</span><b>{missingAction}건</b><small>업무 지정</small></button></section><section><div className="case-rail-title"><h3>재해 유형</h3><span>{diseases.length}개 분류</span></div><div className="case-disease-ledger">{diseases.map(row=><button type="button" key={row.id} className={disease===row.id?'active':''} aria-pressed={disease===row.id} onClick={()=>setDisease(current=>current===row.id?'all':row.id)}><span>{diseaseLabels[row.id]??row.id}</span><i><em style={{width:`${total?Math.max(4,row.count/total*100):0}%`}}/></i><b>{row.count}건</b></button>)}</div></section><section><div className="case-rail-title"><h3>담당자 업무량</h3><span>우선업무 포함</span></div><div className="case-workload-list">{workload.map(row=><button type="button" key={row.name} className={owner===row.name?'active':''} aria-pressed={owner===row.name} onClick={()=>setOwner(current=>current===row.name?'all':row.name)}><span className="case-owner-mark" aria-hidden="true">{row.name[0]??'–'}</span><span><strong>{row.name}</strong><small>담당 {row.cases}건</small></span><b className={row.urgent?'has-urgent':''}>우선 {row.urgent}</b></button>)}</div></section></aside></div>
  </div>;
}

function Deadlines({onOpenCase}:{onOpenCase:(id:string)=>void}){
  const{data,error,loading,reload}=useRemote<any>('deadlines');
  if(loading)return<Loading/>;
  if(error)return<ErrorState error={error} retry={reload}/>;
  // 「우선순위로 확인한다」는 화면이다. 작업함이 달력 아래로 밀려 스크롤해야 보이면 안 된다.
  return <>
    <PageTitle title="기한·일정" description="사건 기한과 상담 회신 일정을 한 작업함에서 우선순위로 확인합니다." actions={<Button variant="secondary" icon={<RefreshCw/>} onClick={reload}>새로고침</Button>}/>
    <div className="metric-strip">
      <div className={data.summary.overdue?'urgent':''}><span>기한 경과</span><strong>{data.summary.overdue}</strong><small>{data.summary.overdue?'즉시 확인':'경과 없음'}</small></div>
      <div><span>48시간 이내</span><strong>{data.summary.urgent}</strong><small>오늘 우선 처리</small></div>
      <div><span>7일 이내</span><strong>{data.summary.this_week}</strong><small>이번 주 계획</small></div>
    </div>
    <div className="deadline-layout">
      <section className="surface"><div className="section-head"><div><h2>사건 기한 작업함</h2><p>기한 경과와 48시간 이내 업무를 먼저 표시합니다.</p></div><span className="section-count">{data.cases.length}건</span></div>
        {data.cases.length?<div className="work-list">{data.cases.map((item:any)=><button key={item.case_id} className="work-row" onClick={()=>onOpenCase(item.case_id)}><span className="date-block"><b>{new Date(item.due_at).getDate()}</b><small>{new Date(item.due_at).getMonth()+1}월</small></span><div><strong>{item.next_action??'다음 행동 확인'}</strong><p>{visibleName(item)} · {item.title}</p></div><Status value={item.urgency}/><span className="owner">{item.owner}</span><ChevronRight/></button>)}</div>:<Empty title="걸린 기한이 없습니다" description="사건에 다음 행동과 기한을 넣으면 여기에 급한 순서로 모입니다."/>}</section>
      <aside className="surface"><div className="section-head"><div><h2>상담 회신 일정</h2><p>착수 전 문의에 약속한 연락입니다.</p></div><span className="section-count">{data.consultations.length}건</span></div>
        {data.consultations.length?<div className="schedule-list">{data.consultations.map((item:any)=><div key={item.inquiry_id}><CalendarClock/><div><strong>{visibleName(item)}</strong><p>{formatDate(item.next_contact_at)} · {item.owner??'미배정'}</p></div><Status value={item.status}/></div>)}</div>:<Empty title="약속한 회신이 없습니다" description="문의·상담에서 다음 연락 날짜를 넣으면 여기에 표시됩니다."/>}</aside>
    </div>
    <TodayCalendar/>
  </>;
}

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

// 각 열쇠가 무엇에 쓰이는지 화면에서 바로 읽히게 둔다 — 같은 「네이버」라도 발급처와 용도가 다르다.
const marketingSettingsGroupNotes:Record<string,string>={
  '네이버 검색광고':'searchad.naver.com 에서 발급. 검색량·진입가·입찰가·키워드 등록·광고 성과에 씁니다.',
  '네이버 API HUB':'네이버 클라우드 콘솔에서 발급(검색광고와 별개). 블로그 문서 수(광고·블로그 괴리)·지식iN 내부검색·데이터랩 검색어 추이(계절)에 씁니다. 없으면 이 세 값이 비고 나머지는 그대로 돕니다.',
  '집행 안전 확인':'광고를 실제로 올릴 계정 ID 를 한 번 더 적어 다른 계정에 등록되는 사고를 막습니다.',
  '지식iN 검색(Exa)':'네이버 통합검색에 오르는 지식iN 글을 찾습니다. 키가 없으면 Exa 공용 통로(무료·본문 짧음)로 돌고, 키를 넣으면 본문까지 받아 답변 수·채택을 더 잘 읽습니다.',
  '지식iN 답변 초안(클라우드)':'「답변할 지식iN」 목록에서 「답변 초안」을 누르면 그 자리 팝업에서 무료 클라우드 모델이 초안을 씁니다(기본 Nemotron 3 Ultra — 팝업의 「모델」에서 다른 무료 모델이나 로그인한 Claude 로 바꿀 수 있고, 키도 거기서 바로 넣을 수 있습니다). 보내는 것은 공개 질문과 답변 양식뿐입니다. 무료는 키당 하루 50건이고, 법조 번호를 틀리게 적는 일이 잦아 올리기 전 원문 확인이 필요합니다.'
};
const marketingSettingsFields=[
  {name:'NAVER_API_KEY',label:'검색광고 액세스 라이선스',group:'네이버 검색광고',secret:true,placeholder:'저장할 새 값'},
  {name:'NAVER_SECRET_KEY',label:'검색광고 비밀키',group:'네이버 검색광고',secret:true,placeholder:'저장할 새 값'},
  {name:'NAVER_CUSTOMER_ID',label:'검색광고 CUSTOMER ID',group:'네이버 검색광고',secret:false,placeholder:'숫자 ID'},
  {name:'NCP_APIGW_API_KEY_ID',label:'API HUB Key ID',group:'네이버 API HUB',secret:true,placeholder:'저장할 새 값'},
  {name:'NCP_APIGW_API_KEY',label:'API HUB Key',group:'네이버 API HUB',secret:true,placeholder:'저장할 새 값'},
  {name:'CHIYU_AD_CUSTOMER_ID',label:'치유 광고계정 확인 ID',group:'집행 안전 확인',secret:false,placeholder:'실제 집행 계정 숫자 ID'},
  {name:'EXA_API_KEY',label:'Exa 검색 API 키 (선택)',group:'지식iN 검색(Exa)',secret:true,placeholder:'없어도 공용 통로로 동작'},
  {name:'OPENROUTER_API_KEY',label:'OpenRouter API 키 (선택)',group:'지식iN 답변 초안(클라우드)',secret:true,placeholder:'openrouter.ai 에서 발급 · 카드 등록 없음'}
] as const;

function connectionFailed(value:unknown):boolean{
  if(!value||typeof value!=='object')return false;
  if('ok' in value&&(value as {ok?:unknown}).ok===false)return true;
  return Object.values(value).some(connectionFailed);
}

// 엔진 주소에는 ?embedded=1 같은 질의가 붙어 있다. 뒤에 경로를 그대로 이어 붙이면
// http://…/?embedded=1/report 처럼 깨진 주소가 된다. 경로만 바꾼다.
function marketingReportUrl(base:string){
  try{const url=new URL(base);url.pathname='/report';return url.toString()}
  catch{return base}
}

const AI_AGENT_NAME='치유 마케팅 에이전트';

// 탭은 「무엇을 물어보는 화면인가」로 나눈다(docs/31 §1). 한 탭은 한 질문에 답한다.
const marketingPrimaryViews=[
  {id:'summary' as const,label:'요약',title:'마케팅 요약',description:'노출 → 문의, 그리고 매체별로 착수까지 얼마가 들었나. 들어온 문의를 얼마나 빨리 착수로 바꿨는지는 「경영 분석」의 영업 화면입니다.',icon:LayoutDashboard},
  {id:'analysis' as const,label:'분석',title:'마케팅 분석',description:'어느 매체에 돈을 더 넣어야 문의가 느나. 문의 뒤의 상담·응답 속도·착수 전환은 「경영 분석」의 영업 화면입니다.',icon:BarChart3},
  {id:'keywords' as const,label:'키워드',title:'키워드',description:'오늘 수집한 검색어를 목적별로 나눠 보고, 무엇을 살지 고릅니다.',icon:Search},
  {id:'ads' as const,label:'검색광고',title:'검색광고',description:'광고에 넣어 둔 검색어와 비용을 보고 켜고 끕니다.',icon:Megaphone},
  {id:'knowledge' as const,label:'지식iN',title:'지식iN',description:'어느 질문에 답해야 하는지 고르고 답변 작업으로 잇습니다.',icon:Newspaper},
  {id:'place' as const,label:'플레이스',title:'플레이스',description:'플레이스가 전화와 길찾기를 얼마나 만들고 있는지 봅니다.',icon:MapPin},
  {id:'etc' as const,label:'기타',title:'기타',description:'배분 계산에 넣지 않는 매체의 집행 결과를 직접 적고 매체 이름별로 합쳐 봅니다.',icon:UsersRound},
  {id:'ai' as const,label:'에이전트',title:AI_AGENT_NAME,description:'왜 그런지 묻고, 블로그·답변 초안을 맡깁니다.',icon:Sparkles}
];

const marketingUtilityViews=[
  {id:'report' as const,label:'분석 리포트',description:'엔진이 만든 리포트 한 장 — 요금표·지식iN·기기별 보기·성과 추세.',icon:Newspaper},
  {id:'public-data' as const,label:'공공 데이터',description:'공개 판정자료로 사무소 밖의 판정 분포를 봅니다.',icon:Database},
  {id:'settings' as const,label:'API 설정',description:'네이버 연결값과 랜딩 URL, 새벽 자동수집을 여기서 정합니다.',icon:KeyRound}
];

type MarketingKnowledgeCategory='overlap'|'internal'|'few'|'total';
type MarketingKnowledgeDraft={유형?:string;문단?:string[];근거?:string;준비물?:string[];맺음?:string;검토?:string};
type MarketingKnowledgeRow={
  제목?:string;title?:string;검색어?:string;답변수?:number;답변적음?:boolean;표시?:string[];
  링크?:string;수동수집?:boolean;답변초안?:MarketingKnowledgeDraft;
  // 통합검색 행의 출처(2026-10-13). `없음` 은 자동으로 받아 봤더니 첫 페이지에 지식iN 칸이 없었다는 뜻.
  수집방식?:string;없음?:boolean;수집일?:string;
};
type MarketingKnowledgePayload={
  summary?:Record<string,unknown>;
  overlap?:MarketingKnowledgeRow[];internal?:MarketingKnowledgeRow[];few?:MarketingKnowledgeRow[];total?:MarketingKnowledgeRow[];
  source?:{label?:string;warning?:string;updated_at?:string|null};collected_at?:string;
  // 통합검색 첫 페이지 자동 수집의 마지막 상태(2026-10-13). 한 번도 안 돌았으면 null.
  total_auto?:{날짜?:string;오늘?:boolean;켜짐?:boolean|null;saved?:number|null;blocked?:boolean|null;reason?:string|null}|null;
};

// 🔴 큐 넷은 **서로 다른 것을 잰다**(`chiyu/kin3.py` 머리말). 셋의 일치율이 전부
//    20%대라 하나를 다른 것의 대용으로 쓰면 안 된다 — 상위 5개 중 하나를 무작위로
//    찍는 것과 같은 수치다. 그래서 큐마다 «무엇을 쟀나 · 어떻게 모았나 · 무엇을
//    말하지 못하나»를 함께 적는다(2026-09-20 대표님 지시로 설명을 폈다).
const marketingKnowledgeQueues:Array<{id:MarketingKnowledgeCategory;label:string;description:string;source:string;criterion:string;next:string;measures:string;limit:string}>= [
  {id:'overlap',label:'교차 노출',
   description:'통합검색과 지식iN 내부검색 양쪽에 오른 질문입니다. 두 면에서 다 보이므로 답변 한 건의 값이 가장 큽니다.',
   measures:'두 검색면에 동시에 노출됨 — 노출 가능성이 가장 높은 묶음',
   limit:'두 큐가 모두 채워져 있어야 나옵니다. 「통합검색 상위 노출」이 비어 있으면 이 큐도 0건입니다.',
   source:'통합검색 + 내부검색',criterion:'두 검색면 동시 노출',next:'여기부터 답변합니다'},
  {id:'total',label:'통합검색 상위 노출',
   description:'네이버에 검색했을 때 검색 결과 화면의 지식iN 칸 맨 위에 뜨는 질문입니다. 우리가 정말 알고 싶은 그것입니다.',
   measures:'search.naver.com 화면의 지식iN 칸 1위',
   limit:'사무소 서버가 매일 밤 검색어 몇십 개만 자동으로 받고, 네이버가 막으면 그날은 멈춥니다(search.naver.com 의 robots.txt 는 수집을 허락하지 않습니다 — 2026-10-13 사무소 결정). 막힌 날·빠진 검색어는 「통합검색 결과 등록」의 북마클릿으로 채웁니다. 순위는 매일 바뀌므로 수집일과 수집방식(자동·북마클릿)을 함께 보십시오.',
   source:'서버 자동 수집 · 북마클릿(예비)',criterion:'통합검색 첫 페이지 지식iN 칸',next:'채워지면 교차 노출로 올라갑니다'},
  {id:'internal',label:'지식iN 내부검색',
   description:'kin.naver.com 안에서 검색했을 때 위에 뜨는 질문입니다. 지식iN 앱·사이트에서 찾아보는 사람에게 보이는 순서입니다.',
   measures:'지식iN 내부 검색 순위',
   limit:'통합검색 순위와는 20%만 겹칩니다(n=5 실측). 「네이버에 검색하면 이게 위에 뜬다」로 읽으면 안 됩니다 — 그건 위의 「통합검색 상위 노출」이 답합니다.',
   source:'네이버 API HUB',criterion:'질문 제목·본문 일치',next:'키워드별 질문 선별'},
  {id:'few',label:'무답변 기회',
   description:'답변이 0~1개뿐인 질문입니다. 노출과는 무관하고, 내 답변이 그 글 안에서 보일 가능성을 잽니다.',
   measures:'질문에 달린 답변 수',
   limit:'노출을 재지 않습니다. 답변이 적어도 아무도 그 질문을 안 보면 상담으로 이어지지 않습니다 — 위 두 큐와 곱해서 보십시오.',
   source:'지식iN 답변 수',criterion:'답변 0~1개',next:'답변 가치 검토'}
];

function marketingKnowledgeDraftText(draft?:MarketingKnowledgeDraft){
  if(!draft)return '';
  return [...(draft.문단??[]),draft.근거,draft.준비물?.length?`준비할 자료: ${draft.준비물.join(', ')}`:'',draft.맺음,draft.검토].filter(Boolean).join('\n\n');
}

function MarketingKnowledge(){
  const[data,setData]=useState<MarketingKnowledgePayload|null>(null);
  const[searchRows,setSearchRows]=useState<MarketingKnowledgeRow[]|null>(null);
  const[category,setCategory]=useState<MarketingKnowledgeCategory>('overlap');
  const[query,setQuery]=useState('');
  const[searchLabel,setSearchLabel]=useState('');
  const[loading,setLoading]=useState(true);
  const[searching,setSearching]=useState(false);
  const[error,setError]=useState('');
  const[message,setMessage]=useState('');
  const[manualOpen,setManualOpen]=useState(false);
  const[manualLines,setManualLines]=useState('');
  const[manualBusy,setManualBusy]=useState(false);
  const load=useCallback(async()=>{
    if(!window.chiyu?.marketingConsole){setError('Windows 앱에서만 마케팅 엔진에 닿습니다.');setLoading(false);return}
    setLoading(true);setError('');setSearchRows(null);setSearchLabel('');
    try{
      const result=await window.chiyu.marketingConsole('knowledge');
      if(!result.ok)throw new Error(result.error??'지식iN 자료를 불러오지 못했습니다.');
      setData(result.data as MarketingKnowledgePayload);
    }catch(reason){setError((reason as Error).message)}finally{setLoading(false)}
  },[]);
  useEffect(()=>{void load()},[load]);
  const activeQueue=marketingKnowledgeQueues.find(queue=>queue.id===category)??marketingKnowledgeQueues[0]!;
  const rows=searchRows??data?.[category]??[];
  const summary=data?.summary??{};
  const count=(key:MarketingKnowledgeCategory)=>data?.[key]?.length??0;
  const search=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();const text=query.trim();
    if(!text){setMessage('지식iN 검색어를 입력해 주세요.');return}
    if(!window.chiyu?.marketingConsole){setMessage('Windows 앱에서만 실시간 조회를 사용할 수 있습니다.');return}
    setSearching(true);setError('');setMessage('');
    try{
      const result=await window.chiyu.marketingConsole('knowledge-search',{q:text});
      if(!result.ok)throw new Error(result.error??'지식iN 실시간 조회에 실패했습니다.');
      setSearchRows((result.data?.rows??[]) as MarketingKnowledgeRow[]);setSearchLabel(`“${text}” 검색 결과`);
    }catch(reason){setError((reason as Error).message)}finally{setSearching(false)}
  };
  const selectQueue=(next:MarketingKnowledgeCategory)=>{setCategory(next);setSearchRows(null);setSearchLabel('');setMessage('')};
  const copyDraft=async(row:MarketingKnowledgeRow)=>{
    try{await navigator.clipboard.writeText(marketingKnowledgeDraftText(row.답변초안));setMessage('검토 전제 답변 초안을 복사했습니다.')}catch{setMessage('답변 초안을 복사하지 못했습니다.')}
  };
  const copyBookmarklet=async()=>{
    try{
      const result=await window.chiyu?.marketingConsole('knowledge-bookmarklet');
      const bookmarklet=result?.data?.bookmarklet;
      if(!result?.ok||!bookmarklet)throw new Error(result?.error??'수집 북마클릿을 읽지 못했습니다.');
      await navigator.clipboard.writeText(String(bookmarklet));setMessage('수집 북마클릿을 복사했습니다. 브라우저 북마크 주소에 붙여넣으세요.');
    }catch(reason){setMessage((reason as Error).message)}
  };
  const mergeManual=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();const lines=manualLines.trim();
    if(!lines){setMessage('등록할 수집 결과를 입력해 주세요.');return}
    if(!window.chiyu?.marketingMergeKnowledge){setMessage('Windows 앱에서만 통합검색 결과를 등록할 수 있습니다.');return}
    setManualBusy(true);setMessage('');
    try{
      const result=await window.chiyu.marketingMergeKnowledge(lines);
      if(!result.ok)throw new Error(result.error??'통합검색 결과를 등록하지 못했습니다.');
      setManualLines('');setManualOpen(false);setMessage(`${result.added??0}개 통합검색 결과를 등록했습니다.`);await load();
    }catch(reason){setMessage((reason as Error).message)}finally{setManualBusy(false)}
  };
  return <section className="marketing-knowledge-workspace">
    <header className="marketing-knowledge-head">
      <div><h2>지식iN 작업 큐</h2><p>검색어와 출처별 큐를 한 작업 영역에서 확인하고, 답변·콘텐츠로 이어 갑니다.</p></div>
      <div className="marketing-knowledge-head-actions"><Button variant="quiet" onClick={()=>setManualOpen(true)}>통합검색 결과 등록</Button><Button variant="quiet" onClick={()=>void load()} disabled={loading}><RefreshCw className={loading?'spin':''}/>자료 새로고침</Button></div>
    </header>
    <form className="marketing-knowledge-search" onSubmit={search}>
      <label htmlFor="marketing-knowledge-query">지식iN 질문 찾기</label>
      <input id="marketing-knowledge-query" value={query} onChange={event=>setQuery(event.target.value)} maxLength={100} placeholder="예: 허리디스크 산재 불승인" />
      <Button type="submit" disabled={searching}>{searching?'조회 중':'질문 조회'}</Button>
    </form>
    <div className="marketing-knowledge-summary" aria-label="지식iN 수집 요약">
      <span><b>{Number(summary.검색어??0).toLocaleString()}</b> 검색 키워드</span>
      <span><b>{Number(summary.겹침??count('overlap')).toLocaleString()}</b> 교차 노출</span>
      <span><b>{Number(summary.답변적은글??count('few')).toLocaleString()}</b> 무답변 기회</span>
      <span><b>{Number(summary.통합검색_비었음??count('total')).toLocaleString()}</b> 통합검색 확인 대기</span>
      {data?.total_auto&&<small>{data.total_auto.켜짐===false?'통합검색 자동 수집 꺼짐 — 북마클릿으로 모으십시오':`${data.total_auto.오늘?'오늘':data.total_auto.날짜??''} 자동 수집 ${data.total_auto.saved??0}개 · ${data.total_auto.blocked?`네이버가 막아 멈춤(${data.total_auto.reason??'사유 모름'}) — 북마클릿으로 보충`:'막힘 없음'}`}</small>}
      {data?.source?.updated_at&&<small>{data.source.updated_at.replace('T',' ')} 갱신</small>}
    </div>
    {error&&<Notice tone="danger" title="지식iN 자료를 불러오지 못했습니다">{error}</Notice>}
    {message&&<p className="marketing-knowledge-message" role="status">{message}</p>}
    <div className="marketing-knowledge-layout">
      <nav className="marketing-knowledge-categories" aria-label="지식iN 출처별 작업 큐">
        {marketingKnowledgeQueues.map(queue=><button key={queue.id} type="button" className={!searchLabel&&category===queue.id?'active':''} aria-pressed={!searchLabel&&category===queue.id} onClick={()=>selectQueue(queue.id)}>
          <span><b>{queue.label}</b><small>{queue.description}</small></span><strong>{count(queue.id).toLocaleString()}</strong>
        </button>)}
      </nav>
      <section className="marketing-knowledge-results" aria-live="polite">
        <header><div><span>{searchLabel||activeQueue.source}</span><h3>{searchLabel||activeQueue.label}</h3><p>{searchLabel?'실시간 조회 결과입니다.':activeQueue.description}</p></div><strong>{rows.length.toLocaleString()}건</strong></header>
        {/* 🔴 큐마다 «무엇을 쟀나»와 «무엇을 말하지 못하나»를 결과 위에 늘 둔다.
            넷이 서로 20%만 겹치므로(kin3 머리말) 이 줄이 없으면 하나를 다른 것의
            대용으로 읽게 된다 — 실제로 그렇게 읽혀 두 번 지적받은 자리다(#023). */}
        {!searchLabel&&<dl className="marketing-knowledge-about">
          <div><dt>무엇을 쟀나</dt><dd>{activeQueue.measures}</dd></div>
          <div><dt>어떻게 모으나</dt><dd>{activeQueue.source} · {activeQueue.criterion}</dd></div>
          <div><dt>말하지 못하는 것</dt><dd>{activeQueue.limit}</dd></div>
          <div><dt>다음 행동</dt><dd>{activeQueue.next}</dd></div>
        </dl>}
        {loading?<div className="marketing-knowledge-empty"><RefreshCw className="spin"/><strong>지식iN 자료를 불러오는 중입니다.</strong></div>:rows.length?<div className="marketing-knowledge-list">{rows.map((row,index)=>{
          const title=row.제목??row.title??'통합검색 결과 수동 확인 대기';const tags=[...(row.표시??(row.답변적음?['답변 적음']:row.없음?['지식iN 칸 없음']:row.수동수집?['수동 확인 대기']:[])),...(row.수집방식?[`${row.수집방식} 수집${row.수집일?` · ${row.수집일}`:''}`]:[])];const draft=row.답변초안;
          return <article className="marketing-knowledge-row" key={`${row.링크??title}-${index}`}><div className="marketing-knowledge-rank"><b>{index+1}</b>{row.답변수!==undefined&&<small>답변 {row.답변수}</small>}</div><div className="marketing-knowledge-main"><div className="marketing-knowledge-meta">{row.검색어&&<span>{row.검색어}</span>}{tags.map(tag=><em key={tag}>{tag}</em>)}</div><h4>{title}</h4>{draft&&<details><summary>답변 초안 · {draft.유형??'검토 필요'}</summary><div>{(draft.문단??[]).map(text=><p key={text}>{text}</p>)}{draft.근거&&<p>{draft.근거}</p>}{draft.검토&&<p>{draft.검토}</p>}</div></details>}<div className="marketing-knowledge-actions">{row.링크&&<Button variant="quiet" onClick={()=>openExternal(row.링크)}>{row.수동수집?'네이버 통합검색 확인':'지식iN 열기'}</Button>}{draft&&<Button variant="quiet" onClick={()=>void copyDraft(row)}>답변 초안 복사</Button>}</div></div></article>})}</div>:<div className="marketing-knowledge-empty"><strong>{searchLabel?`${searchLabel}가 없습니다.`:`${activeQueue.label} 질문이 없습니다.`}</strong><p>{searchLabel?'다른 검색어로 다시 조회해 보세요.':activeQueue.description}</p><small>수집 기준 · {activeQueue.criterion} · 다음 행동 · {activeQueue.next}</small></div>}
      </section>
    </div>
    {manualOpen&&<div className="marketing-knowledge-dialog-backdrop" role="presentation"><section className="marketing-knowledge-dialog" role="dialog" aria-modal="true" aria-labelledby="marketing-knowledge-dialog-title">
      <header><div><h3 id="marketing-knowledge-dialog-title">확인한 지식iN 결과 등록</h3><p>평소에는 사무소 서버가 매일 밤 통합검색 첫 페이지를 자동으로 받습니다(검색어 몇십 개, 네이버가 막으면 그날은 멈춤). 여기는 예비 수단입니다 — 막힌 날이나 빠진 검색어를 브라우저에서 확인해 같은 큐에 넣습니다. 줄마다 검색어·제목·링크를 탭으로 구분합니다.</p></div><button type="button" className="marketing-knowledge-dialog-close" aria-label="닫기" onClick={()=>setManualOpen(false)}>×</button></header>
      <div className="marketing-knowledge-dialog-actions"><Button variant="quiet" onClick={()=>void copyBookmarklet()}>수집 북마클릿 복사</Button><small>복사한 내용을 브라우저 북마크 주소에 붙여넣으면 됩니다.</small></div>
      <form onSubmit={mergeManual}><label htmlFor="marketing-knowledge-lines">검색어[탭]제목[탭]링크</label><textarea id="marketing-knowledge-lines" value={manualLines} onChange={event=>setManualLines(event.target.value)} rows={8} placeholder={'산재 불승인\t질문 제목\thttps://kin.naver.com/qna/detail.naver?docId=...'} /><footer><Button variant="quiet" onClick={()=>setManualOpen(false)}>취소</Button><Button type="submit" disabled={manualBusy}>{manualBusy?'등록 중':'결과 등록'}</Button></footer></form>
    </section></div>}
    {data?.source?.warning&&<p className="marketing-knowledge-source">자료 출처: {data.source.label??'지식iN 수집'} · {data.source.warning}</p>}
  </section>;
}

function MarketingHeader({view,onViewChange}:{view:MarketingView;onViewChange:(view:MarketingView)=>void}){
  const current=marketingPrimaryViews.find(item=>item.id===view)??marketingUtilityViews.find(item=>item.id===view)??marketingPrimaryViews[0]!;
  // 제목 한 줄 + 탭 한 줄. 눈썹 라벨(MARKETING WORKSPACE)은 DESIGN.md 가 금지한다 — 제목이 곧 라벨이다.
  // 보조 도구(리포트·공공 데이터·API·아카이브)는 탭 줄 오른쪽에 조용히 둔다. 본문 전에 크롬이 세 줄이던 것을 두 줄로.
  return <header className="marketing-header">
    <div className="marketing-header-intro"><h1>{'title' in current?current.title:current.label}</h1><p>{'description' in current?current.description:'마케팅 운영에 필요한 보조 도구를 엽니다.'}</p></div>
    <div className="marketing-header-nav">
      <nav className="marketing-primary-nav" aria-label="마케팅 주요 화면">
        {marketingPrimaryViews.map(({id,label,icon:Icon})=><button key={id} type="button" className={view===id?'active':''} aria-current={view===id?'page':undefined} onClick={()=>onViewChange(id)}>{id==='ai'?<span className="ai-brand-mark ai-brand-mark-nav" aria-hidden="true"/>:<Icon/>}<span>{label}</span></button>)}
      </nav>
      <nav className="marketing-utility-nav" aria-label="마케팅 보조 도구">
        {marketingUtilityViews.map(({id,label,icon:Icon})=><button key={id} type="button" className={view===id?'active':''} aria-pressed={view===id} onClick={()=>onViewChange(id)}><Icon/>{label}</button>)}
        <button type="button" onClick={()=>void window.chiyu?.openMarketingArchive()}><Database/>아카이브</button>
      </nav>
    </div>
  </header>;
}

// ── 마케팅 요약 ──────────────────────────────────────────────────────
// 매일 아침 5분. 이번 달 숫자 여섯 → 오늘 손댈 것 → 매체별 성과와 다음 달 배분 →
// 목적별 추천 → 자료 상태. 한 화면이 위에서 아래로 「지금 어떤가 → 무엇을 하나 →
// 어디에 돈을 넣나」로 읽힌다(계약 §14.3).
//
// 지어내지 않는 것: 웹사이트 방문·노출·클릭은 이 앱이 세지 못한다. 그 자리에
// 0 이나 그럴듯한 숫자를 넣지 않고 무엇을 연결하면 채워지는지 적는다.
// 추이·퍼널·리드 속도·응답 속도는 「경영 분석」의 영업 탭 몫이라 여기에 두지 않는다.

/**
 * 요약 — 매일 아침 여는 화면(계약 §14.3).
 *
 * 절은 전부 12열 격자의 위젯이다. 홀로 뜬 박스를 두지 않는다 — 위젯은 저마다
 * 제 사유를 들고 서기 때문에 엔진이 아직 답하지 않아도 격자가 깨지지 않는다.
 */
function MarketingHome({onViewChange}:{onViewChange:(view:MarketingView)=>void}){
  const[keyword,setKeyword]=useState('');
  const[engine,setEngine]=useState<{today?:any;error?:string}>({});
  // 광고비는 아래 `today` 응답에서 읽는다 — 같은 조회를 두 번 걸지 않는다(2026-09-13 실측: today 2회).
  const ad=useMemo(()=>adSpendFrom(engine.today),[engine.today]);
  const adReady=Boolean(engine.today||engine.error);
  const adSpend=adReady&&!ad.demo&&ad.spend?ad.spend:0;
  // 숫자가 어긋난다는 경고는 위젯이 아니라 격자 위에 한 줄로 세운다 — 원장 전체에 걸리는 말이다.
  const overview=useSharedAnalysis<any>('marketingOverview',{grain:'week'});
  /* 렉 — 위젯이 마운트 즉시 엔진·금고를 동시에 두드리면 엔진 기동(파이썬)과 겹쳐 20초
     시간초과가 줄줄이 난다(2026-09-13 실측: 진입 1.1초에 15건). 화면이 뜨는 데 필요한 것부터
     단계로 나눈다 — ①KPI(금고만) ②실행 제안·알림 ③배분표·추천·자료 상태. */
  const[stage,setStage]=useState(0);
  const[settled,setSettled]=useState(0);
  const ready1=Boolean(engine.today||engine.error);
  /* 「오늘」을 기다리지 않고 5초 만에 알림·추천을 붙여 봤으나 더 나빴다 — 엔진이 뜨는 동안
     조회 셋이 겹치면 20초 IPC 시한을 넘겨 셋 다 중단되고 8초 뒤 다시 돈다(실측 2026-09-13:
     진짜 내용 29.1초 → 35.9초). 한 단계씩 기다리는 편이 빠르다. */
  useEffect(()=>{
    if(stage>=2)return;
    // 「오늘」이 늦으면(엔진 계산·재진입) 4초 뒤에는 다음 단계를 붙인다 — 실측(2026-09-13): 요약 재진입 때
    // today 가 안 와서 KPI 6칸 아래가 통째로 비었다. 단계는 겹침을 줄이는 장치지 화면을 막는 문이 아니다.
    if(stage===0&&!ready1){const late=window.setTimeout(()=>setStage(1),4_000);return()=>window.clearTimeout(late)}
    // 2단계는 알림·추천이 답한 뒤에 붙인다. 엔진이 느려도 3초 뒤에는 붙여 화면이 멎지 않게 한다.
    if(stage===1&&settled<2){const late=window.setTimeout(()=>setSettled(2),3_000);return()=>window.clearTimeout(late)}
    const idle=(window as any).requestIdleCallback as undefined|((cb:()=>void,options?:{timeout:number})=>number);
    let handle=0;let timer=0;
    if(idle)handle=idle(()=>setStage(value=>value+1),{timeout:1_000});
    else timer=window.setTimeout(()=>setStage(value=>value+1),0);
    return()=>{if(handle&&(window as any).cancelIdleCallback)(window as any).cancelIdleCallback(handle);window.clearTimeout(timer)};
  },[stage,ready1,settled]);
  const onSettled=useCallback(()=>setSettled(value=>value+1),[]);

  // 엔진(파이썬)은 따로 붙인다. 엔진이 죽어도 금고에서 나오는 위젯은 그대로 떠야 한다.
  // 처음 뜨는 동안은 시간초과가 난다 — 사유를 한국어로 적고 몇 번 스스로 다시 두드린다.
  const[engineTry,setEngineTry]=useState(0);
  useEffect(()=>{let alive=true;
    if(!window.chiyu?.marketingConsole){setEngine({error:'Windows 앱에서만 엔진에 닿습니다.'});return}
    void window.chiyu.marketingConsole('today').then(today=>{if(!alive)return;
      setEngine(today.ok?{today:today.data}:{error:engineSay(today.error??'엔진에 닿지 못했습니다.')})});
    return()=>{alive=false}},[engineTry]);
  useEffect(()=>{
    if(!engine.error||engineTry>=3||!/abort|timeout|시간 안에/i.test(engine.error))return;
    const timer=window.setTimeout(()=>setEngineTry(value=>value+1),8_000);
    return()=>window.clearTimeout(timer);
  },[engine.error,engineTry]);

  const gone=overview.data?.integrity?.convertedButCaseGone??0;
  const open=(view:string)=>onViewChange(view as MarketingView);

  return <>
    {adReady&&ad.demo&&<Notice tone="warning" title="네이버 광고비는 미리보기 값입니다">엔진이 가진 광고 성과가 실측이 아니라 비용 계산에서 뺐습니다. 「API 설정」에서 사무소 광고 계정을 연결하면 실제 자료로 바뀝니다.</Notice>}
    {gone>0&&<Notice tone="warning" title="숫자가 어긋납니다">전환됐다고 표시됐는데 사건이 없는 문의가 {gone}건 있습니다. 착수 수는 사건 원장 기준으로 셉니다.</Notice>}

    <div className="mk-dash">
      {/* 0행 — 새벽에 만들어 둔 오늘 브리핑. 파일이 있을 때만 선다(계약 §15.5). */}
      <BriefingWidget/>

      {/* 1행 — 이번 달이 어떤가(금고만 읽어 바로 선다) */}
      <KpiStrip adSpend={adReady&&!ad.demo?ad.spend:null}/>

      {/* 2행 — 오늘 무엇을 손대나 · 무엇이 바뀌었나 */}
      {stage>=1&&<ActionsWidget onKeyword={setKeyword} onOpen={open} onSettled={onSettled}/>}
      {stage>=1&&<AlertsWidget onKeyword={setKeyword} onOpen={open} onSettled={onSettled}/>}

      {/* 3행 — 어떤 수단이 돈이 되나, 다음 달엔 어디에 넣나 */}
      {stage>=2&&<><ChannelPlanTable adSpend={adReady&&!ad.demo?ad.spend:null} onOpen={open}/>

      {/* 4행 — 오늘 고를 것 */}
      <RecommendationsWidget onKeyword={setKeyword} onSettled={onSettled}/>

      {/* 5행 — 이 숫자들이 언제 자료인가 */}
      <DataStatusRow/></>}
    </div>

    {keyword&&<KeywordDetailDialog key={keyword} keyword={keyword} onClose={()=>setKeyword('')} onOpenSettings={()=>onViewChange('settings')} onSwitch={setKeyword}/>}
  </>;
}

/**
 * 분석 — 「어디에 돈을 넣어야 하나」에 답하는 자리(계약 §14.3).
 *
 * 반응 곡선과 배분 손잡이가 맨 위, 그 아래가 매체 성과 원장·유입 추이, 그다음이
 * 키워드 경제성·입찰 시뮬레이터, 마지막이 입찰 상한·채널 비용이다.
 * 문의→상담→착수 과정·응답 속도·코호트는 「경영 분석」의 영업 탭 몫이라 여기에 없다.
 */
function MarketingAnalysisView({onViewChange}:{onViewChange:(view:MarketingView)=>void}){
  const ad=useAdSpend();
  const adSpend=ad.ready&&!ad.demo&&ad.spend?ad.spend:0;
  const openSettings=()=>onViewChange('settings');
  return <>
    {ad.demo&&<Notice tone="warning" title="네이버 광고비·성과는 미리보기 값입니다">엔진이 가진 광고 성과는 실측이 아니라 비용 계산에서 뺐습니다. 「API 설정」에서 사무소 광고 계정을 연결하고 수집하면 실측으로 바뀝니다.</Notice>}
    <div className="mk-dash">
      <BudgetPlanner onOpenSettings={openSettings}/>
      <ChannelLedger adSpend={adSpend}/>
      <TrafficTrend/>
      <KeywordEconomics adSpend={adSpend}/>
      <BidSimulator/>
      <BidCapsWidget adSpend={adSpend} onOpenSettings={openSettings}/>
      <ChannelCostEditor/>
      {/* 기준값 권고는 대기 중인 것이 있을 때만 선다(없으면 아무것도 그리지 않는다). */}
      <LimitAdvice/>
    </div>
  </>;
}

/**
 * API 설정의 「랜딩 URL 과 UTM」 절(계약 §14.2).
 *
 * 광고에 검색어를 넣을 때 붙는 최종 주소를 여기 한 곳에서 정한다. 검색어는 `utm_term` 으로
 * 자동으로 붙으므로 사무소가 적을 것은 랜딩 URL 하나다. 주소가 `http(s)://` 로 시작하지
 * 않으면 엔진이 거절하므로 저장 전에 여기서 먼저 말한다.
 */
function MarketingTrackingSettings(){
  const[data,setData]=useState<Tracking|null>(null);
  const[draft,setDraft]=useState('');
  const[reason,setReason]=useState('');
  const[busy,setBusy]=useState(false);
  const[message,setMessage]=useState('');
  const load=useCallback(()=>{
    void requestApi<Tracking>('marketingTracking')
      .then(found=>{setData(found);setDraft(String(found?.landingUrl??''))})
      .catch((error:unknown)=>setReason((error as Error).message));
  },[]);
  useEffect(()=>{load()},[load]);
  const trimmed=draft.trim();
  const looksUrl=/^https?:\/\//i.test(trimmed);
  const preview=looksUrl?trackedUrl({...(data??{}),landingUrl:trimmed},'어깨 회전근개 산재'):'';
  const save=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();setBusy(true);setMessage('');
    try{
      const saved=await requestApi<Tracking>('saveMarketingTracking',{body:{...(data??{}),landingUrl:trimmed}});
      if(saved)setData(saved);
      setMessage('저장했습니다. 다음 광고 등록부터 이 주소가 붙습니다.');
    }catch(error){setMessage((error as Error).message)}
    finally{setBusy(false)}
  };
  return <section className="marketing-tracking">
    <div className="section-head"><div><h2>랜딩 URL 과 UTM</h2><p>광고에 검색어를 넣을 때 붙는 최종 주소입니다. 검색어는 utm_term 으로 자동으로 붙습니다.</p></div></div>
    {reason&&<Notice tone="warning" title="지금 저장된 값을 읽지 못했습니다">{reason}</Notice>}
    <form className="cost-form" onSubmit={save}>
      <label><span>랜딩 URL</span><input name="landingUrl" value={draft} placeholder="https://example.co.kr/산재" onChange={event=>{setDraft(event.target.value);setMessage('')}}/></label>
      <Button type="submit" disabled={busy||(Boolean(trimmed)&&!looksUrl)}>{busy?'저장 중':'저장'}</Button>
    </form>
    <dl className="marketing-tracking-values">
      <div><dt>utm_source</dt><dd>{data?.source??'naver'}</dd></div>
      <div><dt>utm_medium</dt><dd>{data?.medium??'cpc'}</dd></div>
      <div><dt>utm_campaign</dt><dd>{data?.campaign??'powerlink'}</dd></div>
      <div><dt>utm_term</dt><dd>{data?.termFromKeyword===false?'붙이지 않음':'등록하는 검색어'}</dd></div>
      <div><dt>utm_content</dt><dd>{data?.content?String(data.content):'비어 있음'}</dd></div>
    </dl>
    <p className="marketing-tracking-preview">미리보기 — {trimmed?(looksUrl?preview:'주소는 http:// 또는 https:// 로 시작해야 합니다. 그대로 저장하면 엔진이 등록을 거절합니다.'):'랜딩 URL 을 적으면 최종 주소를 보여 드립니다.'}</p>
    {message&&<p className="form-message" role="status">{message}</p>}
  </section>;
}

/**
 * API 설정의 「새벽 자동수집」 절(계약 §15.5).
 *
 * 수집을 어느 컴퓨터가 도맡을지와 새벽에 만들 초안 개수를 여기 한 곳에서 정한다.
 * 저장은 엔진 설정(`대시보드설정.json`)으로 가고, 초안 상한은 메인 프로세스가 같은 값을 읽는다 —
 * 화면과 엔진이 다른 값을 보지 않게 한 곳에만 적는다.
 */
type NightlyForm={enabled:boolean;time:string;collector:'local'|'server';server_host:string;drafts:number};

function MarketingNightlySettings(){
  const[host,setHost]=useState('');
  const[isCollector,setIsCollector]=useState<boolean|null>(null);
  const[form,setForm]=useState<NightlyForm|null>(null);
  const[reason,setReason]=useState('');
  const[busy,setBusy]=useState(false);
  const[message,setMessage]=useState('');
  const load=useCallback(async()=>{
    if(!window.chiyu?.marketingConsole){setReason('Windows 앱에서만 새벽 자동수집을 설정할 수 있습니다.');return}
    const result=await window.chiyu.marketingConsole('schedule');
    if(!result.ok){setReason(result.error??'새벽 자동수집 설정을 읽지 못했습니다.');return}
    const payload=(result.data??{}) as MarketingSchedule;const conf=payload.conf??{};
    setReason('');setHost(String(payload.host??''));setIsCollector(typeof payload.is_collector==='boolean'?payload.is_collector:null);
    setForm({enabled:conf.enabled!==false,time:String(conf.time??'07:00'),collector:conf.collector==='server'?'server':'local',
      server_host:String(conf.server_host??''),drafts:Number.isFinite(Number(conf.drafts))?Number(conf.drafts):10});
  },[]);
  useEffect(()=>{void load().catch((error:unknown)=>setReason((error as Error).message))},[load]);
  const change=(patch:Partial<NightlyForm>)=>{setForm(current=>current?{...current,...patch}:current);setMessage('')};
  const save=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    if(!form||!window.chiyu?.marketingConsoleWrite)return;
    if(form.collector==='server'&&!form.server_host.trim()){setMessage('수집 주체를 서버로 두려면 그 컴퓨터 이름을 적어 주십시오. 비워 두면 아무도 수집하지 않습니다.');return}
    setBusy(true);setMessage('');
    try{
      const written=await window.chiyu.marketingConsoleWrite('schedule',{enabled:form.enabled,time:form.time,
        collector:form.collector,server_host:form.server_host.trim(),drafts:form.drafts});
      if(!written.ok)throw new Error(written.error??'새벽 자동수집 설정을 저장하지 못했습니다.');
      await load();
      setMessage(form.collector==='server'?`저장했습니다. 이제 「${form.server_host.trim()}」 가 ${form.time} 에 수집합니다.`:`저장했습니다. 이 컴퓨터가 ${form.time} 에 수집합니다.`);
    }catch(error){setMessage((error as Error).message)}finally{setBusy(false)}
  };
  return <section className="marketing-nightly">
    <div className="section-head"><div><h2>새벽 자동수집</h2><p>정해진 시각에 수집·계산·지식iN 초안까지 미리 끝내 둡니다. 낮에 여는 화면은 그 결과를 읽기만 합니다.</p></div></div>
    {reason&&<Notice tone="warning" title="지금 저장된 값을 읽지 못했습니다">{reason}</Notice>}
    {/* 엔진이 답하기 전에도 빈칸을 두지 않는다 — 무엇을 기다리는지 적는다. */}
    {!form&&!reason&&<p className="form-message" role="status">엔진에서 저장된 값을 읽는 중입니다.</p>}
    {form&&<form onSubmit={save} className="marketing-settings-form">
      <fieldset><legend>새벽 자동수집</legend>
        <p className="marketing-settings-group-note">수집 주체는 한 대만 둡니다. 서버로 두면 나머지 컴퓨터는 수집을 걸지 않고 서버가 만든 자료를 그대로 봅니다{host?` (이 컴퓨터 이름: ${host}${isCollector===false?' · 지금은 읽기만 합니다':''})`:''}.</p>
        <div>
          <label><span>자동수집<small>{form.enabled?'켜짐':'꺼짐'}</small></span>
            <select name="enabled" value={form.enabled?'on':'off'} onChange={event=>change({enabled:event.target.value==='on'})}>
              <option value="on">켭니다</option><option value="off">끕니다</option>
            </select></label>
          <label><span>시각<small>매일</small></span>
            <input name="time" type="time" value={form.time} onChange={event=>change({time:event.target.value})}/></label>
          <label><span>수집 주체<small>{form.collector==='server'?'서버':'이 컴퓨터'}</small></span>
            <select name="collector" value={form.collector} onChange={event=>change({collector:event.target.value==='server'?'server':'local'})}>
              <option value="local">이 컴퓨터</option><option value="server">서버(다른 컴퓨터)</option>
            </select></label>
          <label><span>서버 컴퓨터 이름<small>{form.collector==='server'?'필요합니다':'쓰지 않습니다'}</small></span>
            <input name="server_host" value={form.server_host} disabled={form.collector!=='server'} placeholder={host||'예: CHIYU-SERVER'}
              onChange={event=>change({server_host:event.target.value})}/></label>
          <label><span>초안 개수<small>하루 최대 30</small></span>
            <input name="drafts" type="number" min={0} max={30} step={1} value={form.drafts}
              onChange={event=>change({drafts:Math.max(0,Math.min(30,Math.floor(Number(event.target.value)||0)))})}/></label>
        </div>
      </fieldset>
      <footer><span/><span/><span/><Button type="submit" disabled={busy}>{busy?'저장 중':'저장'}</Button></footer>
    </form>}
    <p className="marketing-nightly-note">초안은 대표님 Claude 구독으로 만듭니다. 하루 「초안 개수」를 넘겨 만들지 않고, 이미 만든 질문은 다시 만들지 않습니다.</p>
    {message&&<p className="form-message" role="status">{message}</p>}
  </section>;
}

/**
 * 키워드 탭 — 「무엇을 써야 하나」에 목적별로 답한다(계약 §11.2).
 *
 * 검색창 하나가 맨 위, 그 아래 요약 띠와 표 하나다. 표의 행을 누르면 그 검색어의 근거가
 * 대화상자로 열리고, 표에 없는 말은 대화상자가 지금 받아 온다.
 * 시장 구조(사분면·통계 넉 장)는 접어 두고, 펼쳤을 때만 읽는다.
 */
function MarketingKeywords({onOpenSettings}:{onOpenSettings:()=>void}){
  const[keyword,setKeyword]=useState('');
  const[market,setMarket]=useState(false);
  // 수집이 도는 동안에도 표는 있는 워크북으로 그대로 보인다(계약 §14.4). 상태줄이 이미 읽어 둔 값을 쓴다.
  const freshness=useFreshness();
  return <div className="analysis marketing-analysis marketing-keyword-analysis">
    <KeywordAnalysis onSelect={setKeyword} collecting={Boolean(freshness?.collecting)}/>
    {/* 목적이 다른 필터 A~H 로 나눠 뽑는다 — 한 점수로 섞지 않는다(대표님 지시 2026-09-21). */}
    <KeywordFilters onSelect={setKeyword}/>
    {/* 「좋은 것을 다 켜는 것」이 아니라 「예산이 감당하는 만큼 켜는 것」. 계산은 엔진이 한다. */}
    <KeywordBudgetPlanner onSelect={setKeyword}/>
    <details className="keyword-market" onToggle={event=>setMarket(event.currentTarget.open)}>
      <summary>시장 구조 보기</summary>
      {market&&<><KeywordCharts/><KeywordMarketStats/></>}
    </details>
    {keyword&&<KeywordDetailDialog key={keyword} keyword={keyword} onClose={()=>setKeyword('')} onOpenSettings={onOpenSettings} onSwitch={setKeyword}/>}
  </div>;
}

function MarketingConsole({view,onViewChange,actor}:{view:MarketingView;onViewChange:(view:MarketingView)=>void;actor:string}){
  const[runtime,setRuntime]=useState<MarketingRuntimeStatus|null>(null);
  const[aiSeed,setAiSeed]=useState('');
  const[settings,setSettings]=useState<MarketingSettingsStatus|null>(null);
  const[busy,setBusy]=useState(false);const[message,setMessage]=useState('');
  // 자동 최신화가 끝나면 이 값을 올려 열려 있는 뷰를 다시 마운트한다 — 새 자료로 다시 읽게 한다.
  const[reloadKey,setReloadKey]=useState(0);
  const onRefreshed=useCallback(()=>setReloadKey(current=>current+1),[]);
  const openSettings=useCallback(()=>onViewChange('settings'),[onViewChange]);
  const loadRuntime=useCallback(async()=>{
    if(!window.chiyu){setRuntime({state:'error',archivePath:'',error:'설치된 데스크톱 앱에서만 마케팅 엔진을 사용할 수 있습니다.'});return}
    try{setRuntime(await window.chiyu.marketingStatus())}catch(error){setRuntime({state:'error',archivePath:'',error:(error as Error).message})}
  },[]);
  const loadSettings=useCallback(async()=>{if(window.chiyu)try{setSettings(await window.chiyu.marketingSettingsStatus())}catch(error){setMessage((error as Error).message)}},[]);
  useEffect(()=>{void loadRuntime();void loadSettings()},[loadRuntime,loadSettings]);
  useEffect(()=>{
    const receive=(event:MessageEvent)=>{
      if(!runtime?.url)return;
      try{if(event.origin!==new URL(runtime.url).origin)return}catch{return}
      if(event.data?.type==='chiyu-marketing'&&event.data.action==='open-archive')void window.chiyu?.openMarketingArchive();
      if(event.data?.type==='chiyu-marketing'&&event.data.action==='open-settings')onViewChange('settings');
      if(event.data?.type==='chiyu-marketing'&&event.data.action==='open-ai'){
        // 결정 카드의 「왜 이걸 권하나요」가 질문을 함께 보낸다. 사용자가 다시 쓰지 않게 채워 둔다.
        if(typeof event.data.question==='string')setAiSeed(event.data.question);
        onViewChange('ai');
      }
    };
    window.addEventListener('message',receive);return()=>window.removeEventListener('message',receive);
  },[runtime?.url,onViewChange]);
  const saveSettings=async(event:FormEvent<HTMLFormElement>)=>{
    const form=event.currentTarget;
    event.preventDefault();if(!window.chiyu)return;setBusy(true);setMessage('인증 정보를 암호화해 저장하고 실제 연결을 확인하고 있습니다.');
    const patch=Object.fromEntries([...new FormData(form).entries()].map(([key,value])=>[key,String(value)]));
    try{const result=await window.chiyu.saveMarketingSettings(patch);if(!result.ok)throw new Error(result.error??'인증 정보를 저장하지 못했습니다.');if(result.status)setSettings(result.status);if(result.runtime)setRuntime(result.runtime);form.reset();setMessage(officeMode&&!result.connections?'서버에 인증값을 암호화 저장했습니다. 연결 다시 확인을 눌러 실제 계정 연결을 검사하세요.':connectionFailed(result.connections)?'저장은 완료됐지만 연결되지 않은 서비스가 있습니다. 키·권한·계정 ID를 확인해 주세요.':'저장과 실시간 연결 확인을 마쳤습니다. 다음 호출부터 자동으로 사용합니다.')}catch(error){setMessage((error as Error).message)}finally{setBusy(false)}
  };
  const testSettings=async()=>{if(!window.chiyu)return;setBusy(true);setMessage('네이버 API에 읽기 전용 연결을 확인하고 있습니다.');try{const result=await window.chiyu.testMarketingSettings();if(result.status)setSettings(result.status);setMessage(connectionFailed(result.connections)?'연결 오류가 있습니다. 저장된 값과 네이버 콘솔 권한을 확인해 주세요.':'실시간 연결 확인을 마쳤습니다.')}catch(error){setMessage((error as Error).message)}finally{setBusy(false)}};
  const clearSettings=async()=>{if(!window.chiyu||!window.confirm('저장된 마케팅 API 인증 정보를 모두 삭제할까요?'))return;setBusy(true);try{const result=await window.chiyu.clearMarketingSettings();if(!result.ok)throw new Error(result.error??'인증값을 삭제하지 못했습니다.');if(result.status)setSettings(result.status);if(result.runtime)setRuntime(result.runtime);setMessage('저장된 API 인증 정보를 모두 삭제했습니다.')}catch(error){setMessage((error as Error).message)}finally{setBusy(false)}};
  return <section className="marketing-console-page">
    <MarketingHeader view={view} onViewChange={onViewChange}/>
    {/* 상태줄은 «지금 열려 있는 탭»의 자료만 본다. 그 탭 위젯들도 같은 상태를 나눠 읽는다. */}
    <MarketingFreshnessProvider tab={view} actor={actor} onRefreshed={onRefreshed}>
    <FreshnessBar onOpenSettings={openSettings}/>
    <div key={reloadKey} className={`marketing-view-content marketing-view-${view}`}>
    {view==='summary'&&<MarketingHome onViewChange={onViewChange}/>}
    {view==='analysis'&&<MarketingAnalysisView onViewChange={onViewChange}/>}
    {view==='keywords'&&<MarketingKeywords onOpenSettings={openSettings}/>}
    {view==='ads'&&<AdsPage onOpenSettings={openSettings}/>}
    {view==='place'&&<PlaceWorkspace/>}
    {view==='etc'&&<OtherChannelsWorkspace/>}
    {view==='public-data'&&<PublicDataAnalysis/>}
    {view==='knowledge'&&<div>
      <KinOpportunities actor={actor}/>
      {/* 예전 네 큐는 수집 경로가 달라 계속 쓴다. 기회 큐를 가리지 않게 접어 둔다. */}
      <details className="mkc-legacy-queues"><summary>출처별 수집 큐 — 교차 노출·내부검색·무답변·통합검색</summary><MarketingKnowledge/></details>
    </div>}
    {view==='report'&&<div className="marketing-frame-shell">
      {/* 1페이지 요금표·지식iN·기기별 보기·성과 추세는 이 리포트에 있다.
          콘솔 화면만 띄우면 팀이 만들어 둔 기능 대부분이 화면에 닿지 않는다. */}
      {officeMode?<OfficeMarketingReport/>:runtime?.state==='ready'&&runtime.url?<iframe className="marketing-console-frame" src={marketingReportUrl(runtime.url)} title="치유 마케팅 분석 리포트"/>:<div className="marketing-frame-wait"><RefreshCw className={runtime?.state==='starting'||!runtime?'spin':''}/><strong>{runtime?.state==='error'?'마케팅 엔진을 열지 못했습니다':'마케팅 엔진을 준비하고 있습니다'}</strong><p>{runtime?.error??'리포트는 키워드 수집을 한 번 돌린 뒤에 채워집니다.'}</p>{runtime?.state==='error'&&<Button variant="secondary" onClick={()=>void loadRuntime()}>다시 연결</Button>}</div>}
    </div>}
    {view==='settings'&&<div className="marketing-settings-page">
      <header>
        <ul className="marketing-connection-row">
          <li className={settings?.searchAds==='configured'?'ready':''}><b>검색광고</b><span>{settings?.searchAds==='configured'?'연결값 저장됨':settings?.searchAds==='partial'?'일부만 저장됨':'미설정'}</span></li>
          <li className={settings?.apiHub==='configured'?'ready':''}><b>API HUB</b><span>{settings?.apiHub==='configured'?'연결값 저장됨':settings?.apiHub==='partial'?'일부만 저장됨':'미설정'}</span></li>
          <li className={settings?.encryptionAvailable?'ready':''}><b>Windows 암호화</b><span>{settings?.encryptionAvailable?'사용 가능':'사용 불가'}</span></li>
        </ul>
        <p>저장된 키 원문은 다시 표시하지 않으며, 분석 엔진 실행 중에만 전달합니다.</p>
      </header>
      {message&&<div className="marketing-settings-message" role="status">{message}</div>}
      <form onSubmit={saveSettings} className="marketing-settings-form">
        {['네이버 검색광고','네이버 API HUB','집행 안전 확인','지식iN 검색(Exa)','지식iN 답변 초안(클라우드)'].map(group=><fieldset key={group}><legend>{group}</legend>{marketingSettingsGroupNotes[group]&&<p className="marketing-settings-group-note">{marketingSettingsGroupNotes[group]}</p>}<div>{marketingSettingsFields.filter(field=>field.group===group).map(field=><label key={field.name}><span>{field.label}<small>{settings?.fields?.[field.name]?.configured?`저장됨${settings?.fields?.[field.name]?.hint?` · ${settings.fields[field.name]?.hint}`:''}`:'미설정'}</small></span><input name={field.name} type={field.secret?'password':'text'} inputMode={field.name.includes('CUSTOMER_ID')?'numeric':undefined} placeholder={field.placeholder} autoComplete="off"/></label>)}</div></fieldset>)}
        <footer><Button variant="danger" disabled={busy} onClick={clearSettings}>저장값 모두 삭제</Button><span/><Button variant="secondary" disabled={busy} onClick={testSettings}>연결 다시 확인</Button><Button type="submit" disabled={busy}>{busy?'확인 중':officeMode?'서버에 저장':'저장하고 연결 확인'}</Button></footer>
      </form>
      <MarketingTrackingSettings/>
      <MarketingNightlySettings/>
      <MarketingArchiveFolder/>
    </div>}
    {view==='ai'&&<AiConnect seed={aiSeed}/>}
    </div>
    </MarketingFreshnessProvider>
  </section>;
}

type ChatLine={kind:'user'|'ai'|'note'|'err';text:string};

const QUICK_ASKS=[
  {label:'이번 달 글감 3개',prompt:'이 폴더의 키워드 자료를 읽고 이번 달 블로그 글감 3개를 제안해 주세요. 각각 어떤 검색어를 노리는지, 왜 그 순서인지, 근거가 된 파일이 무엇인지 함께 적어 주세요.'},
  {label:'블로그 초안 쓰기',prompt:'우선순위가 가장 높은 글감 하나를 골라 블로그 초안을 써 주세요. 사례형 제목, 도입, 본문 소제목, 상담 안내 순으로 구성하고 승인 보장이나 성공률 같은 과장 표현은 넣지 마세요.'},
  {label:'광고 문구 점검',prompt:'이 폴더에서 지금 쓰고 있는 광고 문구를 찾아 표시광고법 제3조와 공인노무사법 기준으로 문제 소지가 있는 표현을 짚어 주세요. 고칠 문구도 함께 제안해 주세요.'},
  {label:'초안 파일로 만들기',prompt:'우선순위가 높은 글감 세 개를 골라 각각 블로그 초안을 쓰고, 작업 폴더에 「초안_(검색어).md」 파일로 저장해 주세요. 다 만든 뒤 무엇을 어디에 만들었는지 목록으로 알려 주세요.'},
  {label:'블로그 글 쓰기(파워블로그 형식)',prompt:'블로그 글 초안을 하나 써 주십시오. 먼저 keyword_detail 또는 keyword_summary 로 이번에 쓸 키워드를 고르고, 왜 그 키워드인지(의도·점수 구성·경쟁) 한 줄로 밝혀 주십시오. 그다음 마케팅_플레이북.md §12 의 글 구조를 그대로 따릅니다 — 질문형 제목 → 첫 3문장 안의 답 → 근거 블록(고시·법조·판례 번호) → 비식별 사례 1건 → 절차 체크리스트 → 다음 행동 하나 → 면책·출처. §12 의 8규칙(1차 출처 인용·템플릿 문장 금지·키워드 밀도 목표 없음)과 §13 「쓰지 않는 표현」을 지키고, 글자 수·이미지 수 권장치는 제시하지 마십시오. 완성한 초안은 작업 폴더에 파일로 남기고 파일명을 알려 주십시오.'},
  {label:'이번 주 지식iN 답변 3개 초안',prompt:'kin_opportunities 로 이번 주 답할 질문을 고르고 3개를 골라 답변 초안을 써 주십시오. 고른 이유를 점수 구성(답변 적음·48시간 이내·미채택·본문 길이·도메인어)으로 각각 한 줄씩 밝혀 주십시오. Exa 가 설정되지 않아 자료가 얇으면 그렇다고 먼저 말하고 있는 것만으로 세우십시오. 답변 본문은 §11 지식iN 항목대로 정보만 쓰고 사무소 소개는 서명란에만 둡니다. 세 답변에 같은 문장을 재사용하지 마십시오(반복 게시 금지). 마지막에, 이 세 질문과 같은 키워드로 이번 주에 발행할 블로그 글 제목 하나를 제안해 주십시오.'},
  {label:'매체 배분 검토',prompt:'지금 매체 배분이 맞는지 검토해 주십시오. 사무소_지표.json 의 limits·pacing·channelResults·place 와 ad_registry 를 읽고, 매체별로 지출·리드·문의당 비용·착수당 비용을 표로 세우되 비율에는 n 과 95% 구간을 붙이십시오. 표본이 얇은 매체는 순위를 매기지 말고 「판단 보류 — 약 몇 건 더 필요」로 두십시오. 배분 대상은 온라인(파워링크)과 플레이스뿐이며 channelResults 에서 modeled 가 아닌 줄(「기타」 탭 기록)은 참고용이라 배분에 넣지 마십시오. 플레이북 §11 의 매체별 최소 단위(플레이스광고 CPC 50~5,000원)와 §14 의 60:40(철칙 아닌 범위 50~70)을 근거로 다음 달 배분안을 하나만 제시하고, §9 의 여덟 칸(대상값·지금값·권고값·근거자료·계산·확신도·반대근거·재검토)을 모두 채우십시오. 한 칸이라도 못 채우면 권고하지 말고 무엇을 더 재야 하는지 말해 주십시오.'}
];

/**
 * AI — 노무사님 Claude 계정으로 연결해 마케팅 조언을 받는 자리.
 *
 * 로그인은 버튼 하나다. 실제 로그인은 Claude Code 가 자기 창에서 자기 플로우로 하고,
 * 이 화면은 상태만 읽는다. 계정 비밀번호와 토큰은 이 프로그램을 지나가지 않는다.
 *
 * 작업 폴더는 마케팅 산출물 폴더로 고정한다. 사건 금고가 아니라 여기 자료만 본다.
 */
function AiConnect({variant='page',onExpand,onBusyChange,seed}:{variant?:'page'|'dock';onExpand?:()=>void;onBusyChange?:(busy:boolean)=>void;seed?:string}){
  const[status,setStatus]=useState<ClaudeCliStatus|null>(null);
  const[workspace,setWorkspace]=useState('');
  const[lines,setLines]=useState<ChatLine[]>([]);
  const[input,setInput]=useState('');
  const[sessionId,setSessionId]=useState('');
  const[thinking,setThinking]=useState(false);
  const[busy,setBusy]=useState(false);
  // 칩 여덟 개가 입력창을 밀어내던 것을 넷으로 줄이고 나머지는 「+n」로 연다(docs/18 §2).
  const[allAsks,setAllAsks]=useState(false);
  const logRef=useRef<HTMLDivElement|null>(null);
  const say=useCallback((kind:ChatLine['kind'],text:string)=>setLines(prev=>[...prev.slice(-120),{kind,text}]),[]);
  const load=useCallback(async(settle=false)=>{
    if(!window.chiyu)return null;
    try{const next=await window.chiyu.claudeStatus(settle);setStatus(next);return next}
    catch(error){say('err',(error as Error).message);return null}
  },[say]);
  useEffect(()=>{
    void load();
    if(window.chiyu)void window.chiyu.claudeWorkspace().then(result=>setWorkspace(result.path)).catch(()=>undefined);
  },[load]);
  useEffect(()=>{logRef.current?.scrollTo({top:logRef.current.scrollHeight})},[lines,thinking]);
  useEffect(()=>{onBusyChange?.(thinking)},[thinking,onBusyChange]);
  useEffect(()=>{if(seed)setInput(seed)},[seed]);
  const mode=status?.busy??null;
  useEffect(()=>{
    if(mode!=='login'&&mode!=='install')return;
    const startedAt=Date.now();
    const timer=window.setInterval(()=>{
      void(async()=>{
        if(Date.now()-startedAt>300_000){window.clearInterval(timer);await load(true);say('err','시간이 초과됐습니다. 창에서 절차를 마치셨다면 「상태 새로고침」을 눌러 주세요.');return}
        const next=await load();
        if(!next)return;
        if(mode==='login'&&next.loggedIn){window.clearInterval(timer);await load(true);say('note','로그인되었습니다. 이제 아래에 물어보시면 됩니다.')}
        if(mode==='install'&&next.installed){window.clearInterval(timer);await load(true);say('note',`설치가 확인됐습니다${next.version?` — ${next.version}`:''}. 이제 「내 계정으로 로그인」을 눌러 주세요.`)}
      })();
    },3_000);
    return()=>window.clearInterval(timer);
  },[mode,load,say]);
  const act=async(run:()=>Promise<void>)=>{if(!window.chiyu){say('err','설치된 데스크톱 앱에서만 사용할 수 있습니다.');return}setBusy(true);try{await run()}catch(error){say('err',(error as Error).message)}finally{setBusy(false)}};
  const install=()=>act(async()=>{
    const next=await window.chiyu!.claudeInstall();setStatus(next);
    say(next.error?'err':'note',next.error??'설치 창을 열었습니다. 창의 안내를 끝까지 따라가 주세요.');
  });
  const login=()=>act(async()=>{
    const next=await window.chiyu!.claudeLogin();setStatus(next);
    say(next.error?'err':'note',next.error??'로그인 창을 열었습니다. 브라우저에서 노무사님 Claude 계정으로 승인해 주세요.');
  });
  const logout=()=>act(async()=>{const next=await window.chiyu!.claudeLogout();setStatus(next);setSessionId('');say('note','로그아웃했습니다.')});
  const terminal=()=>act(async()=>{
    const result=await window.chiyu!.claudeTerminal();
    say(result.ok?'note':'err',result.ok?`작업실 터미널을 열었습니다 — ${result.path}`:result.error??'터미널을 열지 못했습니다.');
  });
  const ask=async(question:string)=>{
    const text=question.trim();if(!text||thinking)return;
    if(!window.chiyu){say('err','설치된 데스크톱 앱에서만 사용할 수 있습니다.');return}
    if(!status?.loggedIn){say('err','먼저 「내 계정으로 로그인」을 눌러 주세요.');return}
    say('user',text);setInput('');setThinking(true);
    try{
      const result=await window.chiyu.claudeAsk(text,sessionId||undefined);
      if(result.blocked?.length){say('err',`보내지 않았습니다. ${result.blocked.join(', ')}이(가) 들어 있습니다. 고객 정보를 빼고 다시 물어봐 주세요.`)}
      else if(!result.ok)say('err',result.error??'답을 받지 못했습니다.');
      else{
        say('ai',result.text??'');
        if(result.sessionId)setSessionId(result.sessionId);
      }
    }catch(error){say('err',(error as Error).message)}
    finally{setThinking(false)}
  };
  const connected=status?.loggedIn===true;
  const installed=status?.installed===true;
  // 좁은 자리(오른쪽 아래 대화창)에서는 설정 단추를 걷어내고 대화만 남긴다.
  // 긴 초안은 좁은 칸에서 읽히지 않으므로 「넓게 보기」로 마케팅 화면에 넘긴다(docs/18 §2).
  const dock=variant==='dock';
  const asks=dock||allAsks?QUICK_ASKS:QUICK_ASKS.slice(0,4);
  return <div className={dock?'ai-connect ai-connect-dock':'ai-connect'}>
    <header>
      {dock
        ? <div className="ai-connect-heading">
            <div className="ai-connect-title-row">
              <span className="ai-brand-mark" aria-hidden="true"/>
              <div><h2>{AI_AGENT_NAME}</h2></div>
            </div>
          </div>
        : <div className="ai-connect-actions">
            {!installed&&<Button disabled={busy||mode==='install'} onClick={install}>{mode==='install'?'설치 진행 중':'Claude Code 설치'}</Button>}
            {installed&&!connected&&<Button disabled={busy||mode==='login'} onClick={login}>{mode==='login'?'승인 대기 중':'내 계정으로 로그인'}</Button>}
            <Button variant="secondary" disabled={busy} onClick={()=>void window.chiyu?.openClaudeWorkspace()}>작업 폴더 열기</Button>
            {connected&&<Button variant="secondary" disabled={busy||!sessionId} onClick={()=>{setSessionId('');say('note','새 대화를 시작합니다.')}}>새 대화</Button>}
          </div>}
      <p className={connected?'ai-connect-badge ready':'ai-connect-badge'}>
        <i aria-hidden="true"/><b>{connected?'연결됨':installed?'로그인 전':'설치 필요'}</b>
        {!dock&&<span>{status?(status.version??(installed?'버전 확인 중':'Claude Code 없음')):'상태를 읽는 중'}</span>}
      </p>
    </header>
    {dock&&<div className="ai-connect-actions">
      {!installed&&<Button disabled={busy||mode==='install'} onClick={install}>{mode==='install'?'설치 진행 중':'Claude Code 설치'}</Button>}
      {installed&&!connected&&<Button disabled={busy||mode==='login'} onClick={login}>{mode==='login'?'승인 대기 중':'내 계정으로 로그인'}</Button>}
      <span className="ai-connect-spacer"/>
      {connected&&<Button variant="secondary" disabled={busy||!sessionId} onClick={()=>{setSessionId('');say('note','새 대화를 시작합니다.')}}>새 대화</Button>}
      {onExpand&&<Button variant="secondary" onClick={onExpand}>넓게 보기</Button>}
    </div>}
    <div className="ai-connect-log" ref={logRef} role="log" aria-live="polite">
      {lines.length===0&&<div className="ai-connect-empty">
        <span className="ai-brand-mark" aria-hidden="true"/>
        <strong>{connected?'무엇을 도와드릴까요?':'치유 마케팅 에이전트를 준비합니다'}</strong>
        <p>{connected?'마케팅 자료를 읽고 답하거나, 초안을 파일로 만들어 드립니다.':installed?'「내 계정으로 로그인」을 누르면 브라우저가 열립니다.':'「Claude Code 설치」를 먼저 눌러 주세요. 한 번만 하면 됩니다.'}</p>
      </div>}
      {lines.map((line,index)=><p key={index} className={`ai-line ai-line-${line.kind}`}>{line.kind==='user'?<b>{line.text}</b>:line.text}</p>)}
      {thinking&&<p className="ai-line ai-line-note"><RefreshCw className="spin"/>생각하는 중입니다. 길면 1~2분 걸립니다.</p>}
      {mode&&<p className="ai-line ai-line-note"><RefreshCw className="spin"/>{mode==='login'?'로그인 창에서 승인을 기다리는 중입니다.':'설치 창에서 진행을 기다리는 중입니다.'}</p>}
    </div>
    {connected&&<div className="ai-connect-quick">
      {asks.map(item=><button key={item.label} type="button" disabled={thinking} onClick={()=>void ask(item.prompt)}>{item.label}</button>)}
      {!dock&&QUICK_ASKS.length>4&&<button type="button" className="ai-connect-quick-more" aria-expanded={allAsks} onClick={()=>setAllAsks(value=>!value)}>{allAsks?'접기':`+${QUICK_ASKS.length-4}`}</button>}
    </div>}
    <form className="ai-connect-input" onSubmit={event=>{event.preventDefault();void ask(input)}}>
      <input value={input} onChange={event=>setInput(event.target.value)} placeholder={connected?'무엇이든 물어보십시오':'로그인 후 사용할 수 있습니다'} autoComplete="off" disabled={!connected||thinking} aria-label="AI 에게 물어보기"/>
      <Button type="submit" disabled={!connected||thinking}>{thinking?'답하는 중':'보내기'}</Button>
    </form>
    <footer className="ai-connect-help">
      {dock
        ? <span>마케팅만 돕습니다. 고객 실명·연락처·주민등록번호는 보내기 전에 걸러집니다.</span>
        : <details className="ai-connect-about">
            <summary>무엇을 보고 무엇을 지키나 · 계정 관리</summary>
            <p>마케팅만 돕습니다. 개별 고객의 사건은 다루지 않으며, 실명·연락처·주민등록번호·계좌번호는 보내기 전에 걸러집니다. 만드는 파일은 작업 폴더 안에만 남고 사건 금고는 열지 않습니다.</p>
            <p>노무사님 Claude 계정으로 연결합니다. 계정 비밀번호와 로그인 토큰은 이 프로그램을 지나가지 않고 Claude Code 가 직접 보관합니다. Claude Code 는 Pro·Max·Team·Enterprise 또는 Console 계정이 필요하며, 구독 계정으로 쓰시면 질문마다 따로 나가는 요금은 없습니다.</p>
            {workspace&&<p className="ai-connect-path"><b>작업 폴더</b> {workspace}</p>}
            <div className="ai-connect-more">
              {connected&&<Button variant="secondary" disabled={busy} onClick={terminal}>작업실 터미널 열기</Button>}
              <Button variant="secondary" disabled={busy} onClick={()=>{void load(true);say('note','상태를 다시 읽었습니다.')}}>상태 새로고침</Button>
              {connected&&<Button variant="danger" disabled={busy} onClick={logout}>로그아웃</Button>}
            </div>
          </details>}
    </footer>
  </div>;
}

/**
 * 오른쪽 아래 AI 의 얼굴. 눈동자가 마우스를 따라간다.
 *
 * 이미지가 아니라 SVG 인 이유는 두 가지다. 눈동자가 움직여야 하니 정지 그림으로는 안 되고,
 * 벡터라 어느 화면 배율에서도 흐려지지 않는다.
 *
 * 눈동자는 state 가 아니라 DOM 을 직접 만진다. 마우스가 움직일 때마다 React 를 다시 그리면
 * 앱 전체가 흔들린다. 움직임을 줄이도록 설정한 사용자에게는 따라가지 않는다.
 */
/**
 * 오른쪽 아래 AI. 닫혀 있을 때는 작은 막대이고, 누르면 그 자리에서 위로 펼쳐진다.
 *
 * 어느 화면에서 일하다가도 부를 수 있게 화면 위에 띄운다. 짧은 질문은 여기서,
 * 긴 초안은 「넓게 보기」로 마케팅 화면에서 본다(docs/18 §2).
 *
 * 사건 화면에서도 열리므로 경위·실명을 붙여 넣을 기회가 는다. 거르는 장치는 메인
 * 프로세스에 있어 화면을 우회해도 걸린다.
 */
function AiDock({onExpand}:{onExpand:()=>void}){
  const[open,setOpen]=useState(false);
  const[everOpened,setEverOpened]=useState(false);
  const[thinking,setThinking]=useState(false);
  const[ready,setReady]=useState<boolean|null>(null);
  useEffect(()=>{
    if(!window.chiyu)return;
    void window.chiyu.claudeStatus().then(status=>setReady(status.loggedIn)).catch(()=>setReady(false));
  },[open]);
  useEffect(()=>{
    if(!open)return;
    const close=(event:KeyboardEvent)=>{if(event.key==='Escape')setOpen(false)};
    window.addEventListener('keydown',close);
    return()=>window.removeEventListener('keydown',close);
  },[open]);
  return <div className={open?'ai-dock open':'ai-dock'}>
    {everOpened&&<div className="ai-dock-panel" role="dialog" aria-label={AI_AGENT_NAME} hidden={!open}>
      <button type="button" className="ai-dock-close" onClick={()=>setOpen(false)} aria-label="닫기"><X/></button>
      <AiConnect variant="dock" onExpand={()=>{setOpen(false);onExpand()}} onBusyChange={setThinking}/>
    </div>}
    <button type="button" className="ai-dock-launcher"
      onClick={()=>{setEverOpened(true);setOpen(value=>!value)}}
      aria-expanded={open} aria-label={open?`${AI_AGENT_NAME} 닫기`:`${AI_AGENT_NAME}에게 물어보기`}>
      {thinking?<RefreshCw className="ai-dock-spin"/>:<span className="ai-brand-mark ai-brand-mark-dock" aria-hidden="true"/>}
      <span>{thinking?'답을 쓰는 중…':AI_AGENT_NAME}</span>
      {!thinking&&<i className={ready?'ai-dock-dot ready':'ai-dock-dot'} aria-hidden="true"/>}
      <ChevronRight className="ai-dock-caret"/>
    </button>
  </div>;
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
