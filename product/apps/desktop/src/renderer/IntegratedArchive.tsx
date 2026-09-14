import { useEffect,useMemo,useState,type FormEvent,type ReactNode, useRef } from 'react';
import { AlertTriangle,CheckCircle2,ChevronLeft,ChevronRight,Database,Download,ExternalLink,RefreshCw,Search,ShieldCheck,X, Check, ChevronDown } from 'lucide-react';
import { archiveIssueRules } from '@chiyu/domain';
import { requestApi } from './api.js';

type Role='owner'|'staff'|'reviewer';
export type ArchiveDataset='all'|'public'|'office';
type CountRow={count:number};
type ArchiveEvidence={section:string;heading:string;quote:string};
type ArchiveSearchEvidence={kind:'tenure'|'occupation'|'text';heading:string;quote:string;matchedValue?:string;matchedMonths?:number;matchedKind?:string};
type ArchiveDocumentSection={key:string;heading:string;text:string};
type ArchiveTenureCandidate={text:string;months:number;kind:string;confidence:'high'|'medium'|'low'|'none';evidence:ArchiveEvidence[];isPrimary?:boolean};
type ArchiveWorkProfile={occupationConfidence?:'high'|'medium'|'low'|'none';tenureConfidence?:'high'|'medium'|'low'|'none';tenureKind?:string;occupationEvidence?:ArchiveEvidence[];tenureEvidence?:ArchiveEvidence[];tenureCandidates?:ArchiveTenureCandidate[]};
export type ArchiveItem={archive_id:string;source_layer:'public'|'office';source_type:string;source_site?:string;source_id:string;case_id?:string;title:string;source_title?:string;summary:string;disease_id?:string;disease_name?:string;disease_name_ko?:string;disease_type?:string;disease_group?:string;claimant_name_status?:string;claimant_type?:string;body_part?:string;outcome?:string;reason_codes:string[];reviewed:boolean;source_url?:string;case_no?:string;decided_on?:string;court?:string;benefit_type?:string;license?:string;collected_at?:string;occupation?:string;tenure_band?:string;tenure_text?:string;tenure_months?:number;tenure_month_values?:number[];structure_version?:string;fetch_status?:string;source_http_status?:number;watch?:string;why_win?:string;why_lose?:string;decision_order?:string;decision_reason?:string;legal_citations:string[];content_status:'metadata_only'|'source_extracted'|'review_pending'|'human_reviewed';card_type?:string;procedure_stage?:string;document_sections?:ArchiveDocumentSection[];work_profile?:ArchiveWorkProfile;extraction_warnings?:string[];search_evidence?:ArchiveSearchEvidence[]};
type ArchiveFacets={summary:{total:number;reviewed:number;metadata_only:number;with_reason:number;with_legal:number;own_lessons:number;decision_ready:number};stages:({stage:string}&CountRow)[];diseases:({disease_id:string}&CountRow)[];outcomes:({outcome:string}&CountRow)[];bodyParts:({body_part:string}&CountRow)[];tenureBands:({tenure_band:string}&CountRow)[];benefitTypes:({benefit_type:string}&CountRow)[];sourceSites:({source_site:string;id:string;label:string;host:string}&CountRow)[];sourceTypes:({source_type:string}&CountRow)[];cardTypes:({card_type:string}&CountRow)[];claimantTypes:({claimant_type:string}&CountRow)[];reasonCodes:({reason_code:string}&CountRow)[];reasonIndexReady?:boolean};
type ArchiveResponse={items:ArchiveItem[];total:number;totalShown:number;limit:number;offset:number;dataset:ArchiveDataset;datasets:Record<ArchiveDataset,number>;search?:{textQuery:string;tenure:{minMonths:number;maxMonths:number;label:string}|null};facets:ArchiveFacets};
type ArchiveMultiFilter='sourceSite'|'stage'|'diseaseId'|'outcome'|'bodyPart'|'tenureBand'|'benefitType'|'contentStatus'|'cardType'|'claimantType'|'reasonCode';
type ArchiveFilters=Record<ArchiveMultiFilter,string[]>&{reviewed:string};

const diseaseLabels:Record<string,string>={msk:'근골격계',hl:'소음성 난청',cva:'뇌심혈관',pneu:'진폐',copd:'COPD',ca:'직업성 암',acc:'업무상 사고·기타',mh:'정신질환'};
const archiveSourceLabels:Record<string,string>={jilbyung:'질병판정위원회',comwel_jilbyung_web:'질병판정위 결정',simsa:'심사 결정',comwel_simsa_web:'공단 심사 결정',jaesim:'재심사 결정',law_iaciac:'재심사위 판정',law_prec:'법원 판례',law_prec_comwel:'법원 판례',comwel_court_web:'산재 판례','판정례':'판정례','판례':'법원 판례','자체 lesson':'자체 사례',office_knowledge_card:'사무소 판단 카드',office_case_record:'사건 결과 기록'};
const archiveSiteLabels:Record<string,string>={comwel_disease:'근로복지공단 질병판정서',comwel_review:'근로복지공단 심사결정서',iaciac:'산재보험재심사위원회',law_prec:'국가법령정보센터 판례',comwel_court:'근로복지공단 산재판례',office:'자체 데이터 아카이브'};
const archiveContentLabels:Record<string,string>={metadata_only:'목록 정보만 수집',source_extracted:'원문 판단 있음',review_pending:'사무소 검수 대기',human_reviewed:'사람 검수 완료'};
// 판단이 어느 단계에서 나왔는지. 저장된 값은 영문 코드라 그대로 두면 화면에 jilbyung 이 뜬다.
const archiveStageLabels:Record<string,string>={jilbyung:'질병판정위원회',simsa:'공단 심사청구',jaesim:'산재재심사청구',court:'행정소송'};
const stageLabel=(value?:string)=>value?archiveStageLabels[value]??value:'';
// 사건번호가 없는 자료는 내부 식별자(comwel_jilbyung_web:740020210001916)를 그대로 보여 주고 있었다.
// 출처는 이미 옆에 적히므로 번호만 남긴다.
const archiveReference=(item:ArchiveItem)=>item.case_no||String(item.source_id??'').split(':').pop()||item.archive_id;
// 사업주가 보험료·징수를 다투는 사건은 근로자 사건과 판단 구조가 다르다.
// 섞여 나오면 「우리 의뢰인과 같은 처지의 사례」를 찾는 검색이 오염된다.
const archiveClaimantLabels:Record<string,string>={worker:'근로자·유족이 청구',employer:'사업주가 청구',third_party:'제3자 구상금',unknown:'청구인 구분 불명'};
// 판단 쟁점 코드를 사람이 읽는 말로 바꾼다. 쟁점 이름은 도메인 규칙이 정본이고,
// 뒤에 붙는 _YES/_NO 는 그 쟁점의 결론이다. 방향이 없는 옛 코드는 「언급」으로 표시한다.
const archiveIssueLabels:Record<string,string>=Object.fromEntries(archiveIssueRules.map(rule=>[rule.code,rule.label]));
const archiveLegacyReasonLabels:Record<string,string>={
  MEDICAL_EVIDENCE:'의학·검사 자료',ALTERNATIVE_CAUSE:'업무 외 원인·경합',TIMELINE:'발병·악화 시점',
  NOISE_EXPOSURE:'소음 노출',EVIDENCE_GAP:'입증 자료 부족',APPEAL_REJECTED:'상고 이유 불충족',
  CAUSAL_YES:'업무관련성 — 인정',CAUSAL_NO:'업무관련성 — 불인정',DEGEN:'퇴행성 변화',DX_NO:'상병·진단 미충족',
  WORKER_NO:'근로자성 불인정',LOAD_YES:'신체부담 — 인정',LOAD_NO:'신체부담 — 부족',
  MSK_TENURE:'직력 충족',MSK_AWARE:'상병 인지',MSK_JOB:'대상 직종',MSK_LOAD:'신체부담 정도',MSK_DEGEN:'퇴행성 배제',
  NOISE_NO:'소음 노출 — 부족',TENURE_NO:'종사 기간 — 부족',OVERWORK_NO:'과로 — 미충족',WORKER_STATUS_NO:'근로자성 — 불인정'
};
export function archiveReasonLabel(code:string):string{
  const direct=archiveLegacyReasonLabels[code];
  const verdict=code.endsWith('_YES')?'인정':code.endsWith('_NO')?'불인정':null;
  if(verdict){
    const issue=archiveIssueLabels[code.slice(0,-(verdict==='인정'?4:3))];
    if(issue)return`${issue} — ${verdict}`;
  }
  if(direct)return direct;
  const issue=archiveIssueLabels[code];
  return issue?`${issue} — 언급`:code;
}
const createEmptyFilters=():ArchiveFilters=>({sourceSite:[],stage:[],diseaseId:[],outcome:[],bodyPart:[],tenureBand:[],benefitType:[],contentStatus:[],cardType:[],claimantType:[],reasonCode:[],reviewed:''});
const formatShortDate=(value?:string)=>value?new Intl.DateTimeFormat('ko-KR',{year:'numeric',month:'short',day:'numeric'}).format(new Date(value)):'미정';
const sourceLabel=(value:string)=>archiveSourceLabels[value]??value;
const confidenceLabel=(value?:string)=>value==='high'?'원문 명시':value==='medium'?'날짜로 계산':value==='low'?'당사자 주장':'근거 없음';
const extractionWarningLabel=(warning:string)=>warning==='official-source-has-no-decision-body'?'공식 출처에 판결·판정 본문이 없습니다.':warning==='official-decision-unavailable:withdrawn'?'소송이 취하되어 판결문이 작성되지 않은 기록입니다.':warning==='official-decision-unavailable:related-judgment-only'?'공식 출처가 본문 대신 연관판결 정보만 제공합니다.':warning==='official-decision-unavailable:empty-published-body'?'공식 출처의 판결문 영역이 비어 있습니다.':warning==='official-source-unavailable:cached-system-error'?'공식 출처가 시스템 오류 화면을 반환해 원문을 확인할 수 없습니다.':warning.startsWith('official-source-unavailable:http-')?`공식 출처 응답 오류(HTTP ${warning.slice('official-source-unavailable:http-'.length)})로 원문을 확인할 수 없습니다.`:warning.startsWith('suspicious-occupation-omitted:')?`오탐 가능성이 있는 직종 후보 “${warning.slice('suspicious-occupation-omitted:'.length)}”는 자동 반영하지 않았습니다.`:warning;
const itemSite=(item:ArchiveItem)=>item.source_site??(item.source_layer==='office'?'office':['jilbyung','comwel_jilbyung_web','판정례'].includes(item.source_type)?'comwel_disease':['simsa','comwel_simsa_web'].includes(item.source_type)?'comwel_review':['jaesim','law_iaciac'].includes(item.source_type)?'iaciac':item.source_type==='comwel_court_web'?'comwel_court':'law_prec');
const diseaseSourceTypes=new Set(['jilbyung','comwel_jilbyung_web','판정례']);
const diseaseTitleParts=(value?:string)=>String(value??'').split(/\s+\/\s+/).map(part=>part.trim()).filter(Boolean);
export const displayTitle=(item:ArchiveItem)=>{
  if(diseaseSourceTypes.has(item.source_type)){
    if(/ 외 \d+개 상병$/.test(item.title.trim()))return item.title;
    const raw=item.disease_name_ko||item.disease_name||item.title;
    const parts=diseaseTitleParts(raw);
    if(parts.length>1)return`${parts[0]} 외 ${parts.length-1}개 상병`;
  }
  return /^(?:jilbyung|simsa) 공개자료$/i.test(item.title.trim())?[item.body_part,diseaseLabels[item.disease_id??''],item.outcome].filter(Boolean).join(' · ')||item.title:item.title;
};
export const displaySummary=(item:ArchiveItem)=>{
  if(!diseaseSourceTypes.has(item.source_type))return item.summary;
  const raw=item.disease_name_ko||item.disease_name||item.title;
  const parts=diseaseTitleParts(raw);
  const summary=String(item.summary??'').replace(/\s+/g,' ').trim();
  const duplicatesDisease=parts.length>1&&[raw,item.title].some(value=>String(value??'').replace(/\s+/g,' ').trim()===summary);
  if(!duplicatesDisease)return item.summary;
  const category=item.disease_group||item.disease_type||item.body_part||diseaseLabels[item.disease_id??'']||'업무상 질병';
  return`${category} ${parts.length}개 신청 상병에 대한 판정자료입니다.${item.outcome?` 판단 결과는 ${item.outcome}입니다.`:''}`;
};
function openHttps(url?:string){if(!url)return;if(window.chiyu)void window.chiyu.openExternalHttps(url);else window.open(url,'_blank','noopener,noreferrer')}

function Button({children,onClick,type='button',kind='primary',disabled=false,icon}:{children:ReactNode;onClick?:()=>void;type?:'button'|'submit';kind?:'primary'|'secondary'|'quiet';disabled?:boolean;icon?:ReactNode}){
  return <button type={type} onClick={onClick} disabled={disabled} className={`button ${kind}`}>{icon}{children}</button>;
}
function Notice({children,tone='info'}:{children:ReactNode;tone?:'info'|'warning'|'danger'|'success'}){
  return <div className={`notice ${tone}`}>{tone==='warning'||tone==='danger'?<AlertTriangle/>:<CheckCircle2/>}<div><strong>아카이브 작업 결과</strong><p>{children}</p></div></div>;
}
// 불러오는 동안 빈 화면을 보여 주지 않는다. 결과 행이 설 자리를 먼저 그린다.
function ResultSkeleton(){return <div className="archive-result-skeleton" aria-hidden="true">{[0,1,2,3,4].map(row=><div key={row}><span/><span/><span/></div>)}</div>}

// 결과 글자로 색만 고른다. 행정소송 「취소」처럼 누가 이겼는지 글자만으로 모호한 것은 색을 붙이지 않는다
function outcomeTone(outcome?:string|null):'win'|'lose'|'neutral'{
  const text=outcome??'';
  if(/불인정|불승인|기각|각하|부지급/.test(text))return 'lose';
  if(/인정|승인|지급/.test(text))return 'win';
  return 'neutral';
}

// 조건 하나 = 드롭다운 한 칸(2026-09-11 대표님 요청 — 체크박스가 너무 많다).
// 누르면 목록이 펼쳐지고, 한 조건 안에서 여러 값을 ✓ 로 고른다. 바깥을 누르거나 Esc 로 닫힌다.
function ArchiveCheckGroup({title,options,selected,onToggle,empty='선택할 분류가 없습니다.'}:{title:string;options:Array<{value:string;label:string;count:number}>;selected:string[];onToggle:(value:string)=>void;empty?:string}){
  const[open,setOpen]=useState(false);const[query,setQuery]=useState('');const box=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(!open)return;
    const close=(event:MouseEvent)=>{if(box.current&&!box.current.contains(event.target as Node))setOpen(false)};
    const esc=(event:globalThis.KeyboardEvent)=>{if(event.key==='Escape')setOpen(false)};
    document.addEventListener('mousedown',close);document.addEventListener('keydown',esc);
    return()=>{document.removeEventListener('mousedown',close);document.removeEventListener('keydown',esc)}},[open]);
  const picked=options.filter(item=>selected.includes(item.value));
  const summary=picked.length===0?'전체':picked.length===1?picked[0]!.label:`${picked[0]!.label} 외 ${picked.length-1}`;
  const shown=query.trim()?options.filter(item=>item.label.includes(query.trim())):options;
  return <div className={`archive-drop${picked.length?' active':''}`} ref={box}>
    <button type="button" className="archive-drop-button" aria-haspopup="listbox" aria-expanded={open} disabled={!options.length} title={options.length?undefined:empty} onClick={()=>setOpen(value=>!value)}>
      <span>{title}</span><b>{options.length?summary:'없음'}</b><ChevronDown aria-hidden="true"/>
    </button>
    {open&&<div className="archive-drop-panel" role="listbox" aria-multiselectable="true" aria-label={title}>
      {options.length>10&&<input className="archive-drop-search" value={query} autoFocus placeholder={`${title} 찾기`} aria-label={`${title} 찾기`} onChange={event=>setQuery(event.target.value)}/>}
      {shown.length?shown.map(item=>{const on=selected.includes(item.value);return <button type="button" role="option" aria-selected={on} key={item.value} className={on?'on':''} onClick={()=>onToggle(item.value)}><i aria-hidden="true">{on&&<Check/>}</i><span>{item.label}</span><small>{Number(item.count).toLocaleString('ko-KR')}</small></button>})
        :<p>{options.length?'맞는 항목이 없습니다.':empty}</p>}
      {picked.length>0&&<button type="button" className="archive-drop-clear" onClick={()=>picked.forEach(item=>onToggle(item.value))}>이 조건 선택 지우기</button>}
    </div>}
  </div>;
}

async function saveArchiveExport(q:string,dataset:ArchiveDataset,filters:Record<string,string>){
  const result=await requestApi<{filename:string;base64:string}>('exportData',{scope:'archive',format:'csv',q,dataset,...filters});
  if(window.chiyu){await window.chiyu.saveBase64(result);return}
  const link=document.createElement('a');link.href=`data:application/octet-stream;base64,${result.base64}`;link.download=result.filename;link.click();
}

export function IntegratedArchive({role='owner',onOpenCase,initialQuery=''}:{role?:Role;onOpenCase?:(caseId:string)=>void;initialQuery?:string}){
  const[dataset,setDataset]=useState<ArchiveDataset>('all');
  // 다른 화면에서 질문을 들고 올 수 있다(AI 질문 → 아카이브). 그 말을 바로 검색으로 잇는다.
  const[q,setQ]=useState(initialQuery);const[submitted,setSubmitted]=useState(initialQuery);
  const[filters,setFilters]=useState<ArchiveFilters>(createEmptyFilters);
  const[data,setData]=useState<ArchiveResponse|null>(null);const[facets,setFacets]=useState<ArchiveFacets|null>(null);
  const[scopeCounts,setScopeCounts]=useState<Record<ArchiveDataset,number>>({all:0,public:0,office:0});
  const[selectedId,setSelectedId]=useState('');const[selectedSnapshot,setSelectedSnapshot]=useState<ArchiveItem|null>(null);
  const[loading,setLoading]=useState(true);const[error,setError]=useState('');const[actionBusy,setActionBusy]=useState(false);const[actionMessage,setActionMessage]=useState('');const[page,setPage]=useState(0);
  const requestFilters=useMemo(()=>({sourceSite:filters.sourceSite.join(','),stage:filters.stage.join(','),diseaseId:filters.diseaseId.join(','),outcome:filters.outcome.join(','),bodyPart:filters.bodyPart.join(','),tenureBand:filters.tenureBand.join(','),benefitType:filters.benefitType.join(','),contentStatus:filters.contentStatus.join(','),cardType:filters.cardType.join(','),claimantType:filters.claimantType.join(','),reasonCode:filters.reasonCode.join(','),reviewed:filters.reviewed}),[filters]);
  const requestFilterKey=JSON.stringify(requestFilters);

  useEffect(()=>{let active=true;setLoading(true);setError('');requestApi<ArchiveResponse>('archive',{dataset,mode:'results',q:submitted,...requestFilters,limit:40,offset:page*40}).then(next=>{if(!active)return;setData(next);setSelectedId(current=>{const listed=next.items.find(item=>item.archive_id===current);if(listed){setSelectedSnapshot(listed);return current}setSelectedSnapshot(next.items[0]??null);return next.items[0]?.archive_id??''})}).catch(reason=>{if(active)setError((reason as Error).message)}).finally(()=>{if(active)setLoading(false)});return()=>{active=false}},[dataset,submitted,requestFilterKey,page]);
  useEffect(()=>{let active=true;requestApi<ArchiveResponse>('archive',{dataset,mode:'compact',q:submitted,...requestFilters,limit:1}).then(next=>{if(active){setFacets(next.facets);setScopeCounts(next.datasets)}}).catch(()=>{});return()=>{active=false}},[dataset,submitted,requestFilterKey]);

  const selected=data?.items.find(item=>item.archive_id===selectedId)??(selectedSnapshot?.archive_id===selectedId?selectedSnapshot:undefined);
  const activeFilterCount=Object.values(filters).reduce<number>((total,value)=>total+(Array.isArray(value)?value.length:Number(Boolean(value))),0)+(submitted?1:0);
  const toggleFilter=(key:ArchiveMultiFilter,value:string)=>{setPage(0);setFilters(current=>({...current,[key]:current[key].includes(value)?current[key].filter(item=>item!==value):[...current[key],value]}))};
  const clearFilters=()=>{setQ('');setSubmitted('');setFilters(createEmptyFilters());setPage(0)};
  const changeDataset=(next:ArchiveDataset)=>{if(next===dataset)return;setDataset(next);setFilters(current=>({...current,sourceSite:[],cardType:[],reviewed:''}));setPage(0);setSelectedId('');setSelectedSnapshot(null)};
  const mergeItem=(patch:Partial<ArchiveItem>&{archive_id:string})=>{setData(current=>current?{...current,items:current.items.map(item=>item.archive_id===patch.archive_id?{...item,...patch}:item)}:current);setSelectedSnapshot(current=>current?.archive_id===patch.archive_id?{...current,...patch}:current)};
  const review=async()=>{if(!selected)return;setActionBusy(true);setActionMessage('');try{const result=await requestApi<{item:Partial<ArchiveItem>&{archive_id:string}}>('reviewArchiveItem',{id:selected.archive_id});mergeItem(result.item);setActionMessage('사람 검수 완료 상태로 전환했습니다.')}catch(reason){setActionMessage((reason as Error).message)}finally{setActionBusy(false)}};
  const structure=async()=>{if(!selected)return;setActionBusy(true);setActionMessage('');try{const result=await requestApi<{item:Partial<ArchiveItem>&{archive_id:string}}>('structureArchiveItem',{id:selected.archive_id});mergeItem(result.item);setActionMessage('공식 원문에서 주문·판단 이유와 근무정보를 가져왔습니다.')}catch(reason){setActionMessage((reason as Error).message)}finally{setActionBusy(false)}};
  const exportArchive=async()=>{setActionBusy(true);setActionMessage('');try{await saveArchiveExport(submitted,dataset,requestFilters);setActionMessage('현재 검색 조건의 자료를 CSV로 저장했습니다.')}catch(reason){setActionMessage((reason as Error).message)}finally{setActionBusy(false)}};
  const datasetOptions:Array<{id:ArchiveDataset;label:string}>=[{id:'all',label:'전체 데이터'},{id:'public',label:'공공데이터'},{id:'office',label:'자체 데이터 아카이브'}];
  const resultHeading=submitted?`“${submitted}” 검색 결과`:dataset==='all'?'전체 자료':dataset==='public'?'공공자료':'자체 데이터';
  // 쟁점 색인이 없는 저장소에서는 이 조건을 아예 내지 않는다.
  // 조건을 보여 주고 5초씩 기다리게 하는 것보다 없는 것이 정직하다.
  const reasonFilterReady=Boolean(facets?.reasonIndexReady??(facets?.reasonCodes?.length??0)>0);
  const sourceOptions=(facets?.sourceSites??[]).map(row=>({value:row.source_site,label:row.label||archiveSiteLabels[row.source_site]||row.source_site,count:row.count,host:row.host}));
  const canStructure=Boolean(selected&&selected.source_layer==='public'&&selected.structure_version!=='source-parse-v12'&&selected.source_url&&['comwel_disease','comwel_review','comwel_court'].includes(itemSite(selected))&&role==='owner');
  const canManageOffice=role==='owner'||role==='reviewer';
  const majorSections=(selected?.document_sections??[]).filter(section=>section.text&&!['order','reasoning','references','other'].includes(section.key));
  const otherTenureCandidates=(selected?.work_profile?.tenureCandidates??[]).filter(candidate=>!candidate.isPrimary&&candidate.text!==selected?.tenure_text).slice(0,6);

  const primaryDisease=selected?.disease_name_ko??selected?.disease_name??'';
  // 상병명과 분류가 같은 글자면 두 번 적지 않는다(진폐 / 진폐).
  const diseaseCategoryRaw=selected?diseaseLabels[selected.disease_id??'']??selected.disease_group??'':'';
  const diseaseCategory=diseaseCategoryRaw===primaryDisease?'':diseaseCategoryRaw;
  const tenureEvidence=selected?.work_profile?.tenureEvidence?.[0];
  const occupationEvidence=selected?.work_profile?.occupationEvidence?.[0];
  const noValue=<span className="archive-no-value">원문에 없음</span>;

  return <div className="archive-page archive-v3">
    <header className="archive-page-head"><div><h1>산재 판단자료 아카이브</h1><p>질병·부위·근속기간·승인 사유를 한 번에 검색하고 원문 판단까지 확인합니다.</p></div><div className="page-actions"><Button kind="secondary" disabled={actionBusy||!data?.total} onClick={()=>void exportArchive()} icon={<Download/>}>검색 결과 CSV</Button></div></header>
    <nav className="tabs archive-dataset-tabs" aria-label="자료 범위">{datasetOptions.map(option=><button key={option.id} className={dataset===option.id?'active':''} aria-current={dataset===option.id?'page':undefined} onClick={()=>changeDataset(option.id)}>{option.label}<b>{Number(scopeCounts[option.id]??0).toLocaleString('ko-KR')}</b></button>)}</nav>
    <div className="archive-searchbar">
      <form className="archive-query-v2" role="search" onSubmit={(event:FormEvent)=>{event.preventDefault();setSubmitted(q.trim());setPage(0)}}><Search aria-hidden="true"/><div><label htmlFor="archive-query-input">판단자료 통합검색</label><input id="archive-query-input" value={q} onChange={event=>setQ(event.target.value)} placeholder="예: 어깨 12년 용접공 신체부담 승인"/></div>{q&&<button type="button" className="archive-query-clear" aria-label="검색어 지우기" onClick={()=>{setQ('');setSubmitted('');setPage(0)}}><X/></button>}<Button type="submit">검색</Button></form>
      {data?.search?.tenure&&<div className="archive-query-interpretation" role="status"><CheckCircle2/><span><b>근속기간 {data.search.tenure.label}</b>로 원문 구조화 값을 검색합니다.</span>{data.search.textQuery&&<small>함께 찾는 원문: {data.search.textQuery}</small>}</div>}
      <section className="archive-conditions" aria-label="세부 검색 조건">
        <div className="archive-filter-groups">
          <ArchiveCheckGroup title="자료 출처" options={sourceOptions.map(option=>({value:option.value,label:option.label,count:option.count}))} selected={filters.sourceSite} onToggle={value=>toggleFilter('sourceSite',value)} empty="출처별 자료 수를 집계하고 있습니다."/>
          <ArchiveCheckGroup title="절차" options={(facets?.stages??[]).map(row=>({value:row.stage,label:stageLabel(row.stage),count:row.count}))} selected={filters.stage} onToggle={value=>toggleFilter('stage',value)}/>
          <ArchiveCheckGroup title="질병·산재 종류" options={(facets?.diseases??[]).filter(row=>row.disease_id!=='미분류').map(row=>({value:row.disease_id,label:diseaseLabels[row.disease_id]??row.disease_id,count:row.count}))} selected={filters.diseaseId} onToggle={value=>toggleFilter('diseaseId',value)}/>
          <ArchiveCheckGroup title="신체 부위" options={(facets?.bodyParts??[]).map(row=>({value:row.body_part,label:row.body_part,count:row.count}))} selected={filters.bodyPart} onToggle={value=>toggleFilter('bodyPart',value)}/>
          <ArchiveCheckGroup title="근속기간" options={(facets?.tenureBands??[]).map(row=>({value:row.tenure_band,label:row.tenure_band,count:row.count}))} selected={filters.tenureBand} onToggle={value=>toggleFilter('tenureBand',value)}/>
          <ArchiveCheckGroup title="판단 결과" options={(facets?.outcomes??[]).filter(row=>row.outcome!=='결과 미분류').map(row=>({value:row.outcome,label:row.outcome,count:row.count}))} selected={filters.outcome} onToggle={value=>toggleFilter('outcome',value)}/>
          <ArchiveCheckGroup title="급여 종류" options={(facets?.benefitTypes??[]).map(row=>({value:row.benefit_type,label:row.benefit_type,count:row.count}))} selected={filters.benefitType} onToggle={value=>toggleFilter('benefitType',value)}/>
          <ArchiveCheckGroup title="청구한 사람" options={(facets?.claimantTypes??[]).map(row=>({value:row.claimant_type,label:archiveClaimantLabels[row.claimant_type]??row.claimant_type,count:row.count}))} selected={filters.claimantType} onToggle={value=>toggleFilter('claimantType',value)} empty="청구인 구분이 기록된 자료가 없습니다."/>
          {reasonFilterReady&&<ArchiveCheckGroup title="판단 쟁점" options={(facets?.reasonCodes??[]).map(row=>({value:row.reason_code,label:archiveReasonLabel(row.reason_code),count:row.count}))} selected={filters.reasonCode} onToggle={value=>toggleFilter('reasonCode',value)} empty="쟁점이 기록된 자료가 없습니다."/>}
        </div>
        <details className="archive-status-filters"><summary>자료 상태 조건</summary><div>
          {dataset!=='office'&&<ArchiveCheckGroup title="원문 상태" options={[{value:'source_extracted',label:'원문 판단 있음',count:Number(facets?.summary.with_reason??0)},{value:'metadata_only',label:'목록 정보만 있음',count:Number(facets?.summary.metadata_only??0)},{value:'human_reviewed',label:'사람 검수 완료',count:Number(facets?.summary.reviewed??0)}]} selected={filters.contentStatus} onToggle={value=>toggleFilter('contentStatus',value)}/>}
          {dataset!=='public'&&<><ArchiveCheckGroup title="자체 카드 종류" options={(facets?.cardTypes??[]).map(row=>({value:row.card_type,label:row.card_type,count:row.count}))} selected={filters.cardType} onToggle={value=>toggleFilter('cardType',value)}/><fieldset className="archive-check-group"><legend>자체 데이터 검수</legend><div><label><input type="radio" name="archive-reviewed" checked={filters.reviewed===''} onChange={()=>{setPage(0);setFilters(current=>({...current,reviewed:''}))}}/><span>전체</span></label><label><input type="radio" name="archive-reviewed" checked={filters.reviewed==='true'} onChange={()=>{setPage(0);setFilters(current=>({...current,reviewed:'true'}))}}/><span>검수 완료</span></label><label><input type="radio" name="archive-reviewed" checked={filters.reviewed==='false'} onChange={()=>{setPage(0);setFilters(current=>({...current,reviewed:'false'}))}}/><span>검수 대기</span></label></div></fieldset></>}
        </div></details>
        {activeFilterCount>0&&<button type="button" className="archive-filter-reset" onClick={clearFilters}><X aria-hidden="true"/>조건 초기화<b>{activeFilterCount}</b></button>}
      </section>
    </div>
    {actionMessage&&<Notice tone={actionMessage.includes('했습니다')?'success':'warning'}>{actionMessage}</Notice>}
    {error?<Notice tone="danger">{error}</Notice>:<div className="archive-research-shell">
      <section className="archive-results-v2" aria-busy={loading}>
        <header><h2>{resultHeading}</h2><p aria-live="polite">{loading?'검색 중':Number(data?.total??0)?`${Number(data?.total??0).toLocaleString('ko-KR')}건 중 ${page*40+1}–${Math.min((page+1)*40,Number(data?.total??0))}`:'0건'}</p></header>
        {loading?<ResultSkeleton/>:data?.items.length?<div className="archive-result-list-v2">{data.items.map(item=>{const matchedTenure=item.search_evidence?.find(evidence=>evidence.kind==='tenure'&&evidence.matchedValue)?.matchedValue;const excerpt=item.decision_reason||item.why_win||item.why_lose||item.watch||displaySummary(item);const isSelected=selected?.archive_id===item.archive_id;return <div className={`archive-result-row${isSelected?' selected':''}`} key={item.archive_id}>
          <button className="archive-result-open" aria-pressed={isSelected} onClick={()=>{setSelectedId(item.archive_id);setSelectedSnapshot(item)}}>
            <p className="archive-result-meta"><b>{stageLabel(item.procedure_stage)||sourceLabel(item.source_type)}</b><span>{archiveSiteLabels[itemSite(item)]||sourceLabel(item.source_type)}</span><time>{formatShortDate(item.decided_on||item.collected_at)}</time></p>
            <h3>{displayTitle(item)}</h3>
            <p className="archive-result-excerpt"><b>{item.decision_reason?'원문 판단':'자료 요약'}</b>{excerpt}</p>
            <dl className="archive-result-facts"><div><dt>부위</dt><dd>{item.body_part??'미기록'}</dd></div><div><dt>근무기간</dt><dd>{item.tenure_text??item.tenure_band??'미기록'}{matchedTenure&&matchedTenure!==item.tenure_text&&<em className="archive-matched-tenure">검색 일치 {matchedTenure}</em>}</dd></div><div className="archive-result-outcome" data-tone={outcomeTone(item.outcome)}><dt>결과</dt><dd>{item.outcome??'미분류'}</dd></div></dl>
          </button>
          <footer className="archive-result-foot">{item.claimant_type&&item.claimant_type!=='worker'&&<span className="archive-claimant-mark">{archiveClaimantLabels[item.claimant_type]??item.claimant_type}</span>}{item.reason_codes?.slice(0,3).map(code=><span key={code}>{archiveReasonLabel(code)}</span>)}{item.source_url&&<button type="button" className="archive-result-source" onClick={()=>openHttps(item.source_url)}><ExternalLink/>원문 보기</button>}</footer>
        </div>})}</div>:<div className="archive-empty-v2"><Database/><h3>조건에 맞는 판단 자료가 없습니다</h3><p>검색어를 줄이거나 분류 조건을 해제해 다시 확인해 주세요.</p><Button kind="secondary" onClick={clearFilters}>전체 자료 보기</Button></div>}
        {!loading&&Number(data?.total??0)>40&&<footer className="archive-pagination"><Button kind="secondary" disabled={page===0} onClick={()=>setPage(current=>Math.max(0,current-1))} icon={<ChevronLeft/>}>이전 40건</Button><span>{page+1} / {Math.ceil(Number(data?.total??0)/40)}쪽</span><Button kind="secondary" disabled={(page+1)*40>=Number(data?.total??0)} onClick={()=>setPage(current=>current+1)} icon={<ChevronRight/>}>다음 40건</Button></footer>}
      </section>
      <aside className="archive-document" aria-label="선택한 판단 자료 상세">{selected?<>
        <header className="archive-document-head"><div><span className={`source-mark ${selected.source_layer}`}>{stageLabel(selected.procedure_stage)||sourceLabel(selected.source_type)}</span><span className={`content-mark ${selected.content_status}`}>{archiveContentLabels[selected.content_status]??selected.content_status}</span></div><h2>{displayTitle(selected)}</h2><p>{archiveSiteLabels[itemSite(selected)]??selected.court??sourceLabel(selected.source_type)} <i/> {archiveReference(selected)} {selected.decided_on&&<><i/> {formatShortDate(selected.decided_on)}</>}</p></header>
        <section className="archive-structured-summary"><h3>사건 요약</h3><p>{displaySummary(selected)||'구조화된 사건 요약이 없습니다.'}</p></section>
        <section className="archive-essential-facts" aria-label="핵심 확인">
          <header><h3>핵심 확인</h3>{canStructure&&<Button kind="secondary" disabled={actionBusy} onClick={()=>void structure()} icon={<RefreshCw/>}>{actionBusy?'원문 확인 중':'원문 전체 다시 읽기'}</Button>}</header>
          <dl>
            <div><dt>질병·상병</dt><dd>{primaryDisease?<>{primaryDisease}{diseaseCategory&&<small>{diseaseCategory}</small>}</>:noValue}</dd></div>
            <div><dt>신체 부위</dt><dd>{selected.body_part??<span className="archive-no-value">미기록</span>}</dd></div>
            <div><dt>근무기간</dt><dd>{selected.tenure_text??selected.tenure_band??noValue}{selected.work_profile?.tenureConfidence&&selected.work_profile.tenureConfidence!=='none'&&<small>{confidenceLabel(selected.work_profile.tenureConfidence)}</small>}</dd></div>
            <div><dt>직종</dt><dd>{selected.occupation??noValue}{selected.work_profile?.occupationConfidence&&selected.work_profile.occupationConfidence!=='none'&&<small>{confidenceLabel(selected.work_profile.occupationConfidence)}</small>}</dd></div>
            <div><dt>판단 결과</dt><dd><span className="archive-outcome-badge" data-tone={outcomeTone(selected.outcome)}>{selected.outcome??'미분류'}</span></dd></div>
          </dl>
          {selected.search_evidence?.length?<div className="archive-quote-group archive-search-evidence"><h4>검색어와 일치한 원문<span>{selected.search_evidence.length}곳</span></h4>{selected.search_evidence.map((evidence,index)=><blockquote key={`${evidence.kind}-${evidence.quote}-${index}`}><q>{evidence.quote}</q><cite>{evidence.kind==='tenure'?'근무기간':evidence.kind==='occupation'?'직종':'본문'} · {evidence.heading}</cite></blockquote>)}</div>:null}
          {(tenureEvidence||occupationEvidence)&&<div className="archive-quote-group archive-source-evidence"><h4>구조화 값의 원문 근거</h4>{tenureEvidence&&<blockquote><q>{tenureEvidence.quote}</q><cite>근무기간 · {tenureEvidence.heading}</cite></blockquote>}{occupationEvidence&&<blockquote><q>{occupationEvidence.quote}</q><cite>직종 · {occupationEvidence.heading}</cite></blockquote>}</div>}
          {selected.extraction_warnings?.map(warning=><p className="archive-extraction-warning" key={warning}><AlertTriangle/><span>{extractionWarningLabel(warning)}</span></p>)}
          {otherTenureCandidates.length>0&&<div className="archive-tenure-alternatives"><h4>원문에 함께 나온 다른 근무기간<span>대표값과 구분해 검색에도 포함합니다.</span></h4><ul>{otherTenureCandidates.map((candidate,index)=><li key={`${candidate.text}-${candidate.months}-${index}`}><strong>{candidate.text}</strong><small>{confidenceLabel(candidate.confidence)} · {candidate.months}개월</small><q>{candidate.evidence?.[0]?.quote??'원문 인용 위치를 확인하는 중입니다.'}</q></li>)}</ul></div>}
        </section>
        {majorSections.length>0&&<section className="archive-major-content"><header><h3>원문 주요 내용</h3><span>{majorSections.length}개 영역</span></header>{majorSections.map((section,index)=><details key={`${section.key}-${index}`} open={section.key==='recognized_facts'||section.key==='application'}><summary>{section.heading}</summary><p>{section.text}</p></details>)}</section>}
        <section className="archive-document-section archive-decision-reason"><header><h3>원문 판단</h3>{selected.decision_reason&&<span>공식 원문에서 추출</span>}</header>{selected.decision_reason?<p className="legal-copy">{selected.decision_reason}</p>:selected.why_win||selected.why_lose?null:<div className="archive-missing-reason"><AlertTriangle/><div><b>이 자료에는 아직 원문 판단이 없습니다.</b><p>공식 사이트에서 직접 확인하거나, 지원되는 근로복지공단 자료는 위의 원문 정보 읽기로 가져올 수 있습니다.</p></div></div>}{(selected.why_win||selected.why_lose)&&<div className="office-reason-columns"><div className="favorable"><span>승인·유리 사유</span><p>{selected.why_win||'원문에서 추출된 승인·유리 사유가 없습니다.'}</p></div><div className="unfavorable"><span>거절·불리 사유</span><p>{selected.why_lose||'원문에서 추출된 거절·불리 사유가 없습니다.'}</p></div></div>}</section>
        {selected.decision_order&&<section className="archive-order"><h3>주문·결론</h3><p>{selected.decision_order}</p></section>}
        {selected.watch&&<section className="archive-watch"><span>다음 사건에서 확인할 점</span><strong>{selected.watch}</strong></section>}
        <details className="archive-detail-more"><summary>법률·판단 코드·추가 정보</summary><div><section><h3>관련 법률·판단 기준</h3>{selected.legal_citations?.length?<ul className="archive-law-list">{selected.legal_citations.map(citation=><li key={citation}>{citation}</li>)}</ul>:<p className="archive-field-empty">구조화된 법률 조항이 없습니다.</p>}{selected.reason_codes?.length?<div className="archive-code-list-v2">{selected.reason_codes.map(code=><span key={code}><b>{archiveReasonLabel(code)}</b><small>{code}</small></span>)}</div>:null}</section><section><h3>사건 비교 기준</h3><dl className="archive-fact-table"><div><dt>신청 상병</dt><dd>{selected.disease_name_ko??selected.disease_name??'미기록'}</dd></div><div><dt>재해 유형</dt><dd>{diseaseLabels[selected.disease_id??'']??selected.disease_group??'미분류'}</dd></div><div><dt>절차 단계</dt><dd>{stageLabel(selected.procedure_stage)||'미기록'}</dd></div><div><dt>급여 유형</dt><dd>{selected.benefit_type??'미기록'}</dd></div><div><dt>성명 공개</dt><dd>{selected.claimant_name_status==='redacted_by_official_source'?'공식 공개 원문에서 비식별':'미기록'}</dd></div><div><dt>자료 출처</dt><dd>{archiveSiteLabels[itemSite(selected)]??sourceLabel(selected.source_type)}</dd></div></dl></section></div></details>
        <footer className="archive-document-footer"><div><ShieldCheck/><span><b>{selected.source_layer==='office'?'C층 비식별 사무소 지식':'원 출처를 보존한 공개 자료'}</b><small>{selected.license?`라이선스 ${selected.license} · `:''}{selected.collected_at?`${formatShortDate(selected.collected_at)} 수집`:'수집일 미기록'}</small></span></div><div>{selected.source_layer==='office'&&selected.case_id&&onOpenCase&&<Button kind="secondary" onClick={()=>onOpenCase(selected.case_id!)}>고객·사건 상세 열기</Button>}{selected.source_layer==='office'&&!selected.reviewed&&canManageOffice&&<Button kind="secondary" disabled={actionBusy} onClick={()=>void review()} icon={<CheckCircle2/>}>검수 완료</Button>}{selected.source_url&&<Button kind="secondary" onClick={()=>openHttps(selected.source_url)} icon={<ExternalLink/>}>공식 원문 전체 보기</Button>}</div></footer>
      </>:<div className="archive-detail-empty"><Search/><h2>자료를 선택해 주세요</h2><p>구조화 요약, 부위·근속기간·결과와 원문 판단이 여기에 표시됩니다.</p></div>}</aside>
    </div>}
  </div>;
}
