export type ArchiveOutcomeDirection='favorable'|'unfavorable'|'other'|'unknown';

export type ArchiveSourceLink={sourceType?:string|null;sourceId?:string|null;sourceUrl?:string|null;caseNo?:string|null};

function lawArchiveSequence(value?:string|null):string|null{
  const raw=String(value??'').trim();if(!raw)return null;
  try{const id=new URL(raw).searchParams.get('ID');if(id&&/^\d+$/.test(id))return id;}catch{/* source ID일 수 있으므로 계속 확인합니다. */}
  const tail=raw.split(':').at(-1)?.trim();return tail&&/^\d+$/.test(tail)?tail:null;
}

export function publicArchiveSourceUrl(input:ArchiveSourceLink):string|null{
  const sourceType=String(input.sourceType??'').trim();const sourceUrl=String(input.sourceUrl??'').trim();
  if(sourceType==='law_prec'||sourceType==='law_prec_comwel'){
    const sequence=lawArchiveSequence(sourceUrl)||lawArchiveSequence(input.sourceId);
    if(sequence)return`https://www.law.go.kr/LSW/precInfoP.do?precSeq=${sequence}`;
  }
  if(sourceType==='law_iaciac'&&(/\/DRF\/lawService\.do/i.test(sourceUrl)||!sourceUrl)){
    const query=String(input.caseNo??'').trim()||lawArchiveSequence(input.sourceId);
    if(query)return`https://www.law.go.kr/LSW/decsnDocSc.do?menuId=11&subMenuId=713&tabMenuId=715&query=${encodeURIComponent(query)}`;
  }
  return sourceUrl||null;
}

// 파기환송·종료는 어느 쪽도 아니다. 결론이 환송심으로 넘어갔거나 본안 판단이 없다.
// 예전에 「파기」를 유리로 세어 두어, 원심(청구인 승)을 깬 사건의 불승인 논리가
// 「이긴 이유」 칸에 들어가 있었다(2026-09-02 검수).
const favorablePatterns=[/승인/,/인정/,/인용/,/취소/,/변경/];
const unfavorablePatterns=[/불인정/,/불승인/,/부지급/,/기각/,/각하/];
const undeterminedPatterns=[/파기/,/종료/];

export function archiveOutcomeDirection(outcome?:string|null):ArchiveOutcomeDirection{
  const value=String(outcome??'').replace(/\s+/g,'').trim();
  if(!value)return'unknown';
  if(undeterminedPatterns.some(pattern=>pattern.test(value)))return'other';
  if(unfavorablePatterns.some(pattern=>pattern.test(value)))return'unfavorable';
  if(favorablePatterns.some(pattern=>pattern.test(value)))return'favorable';
  return'other';
}

// 주문 텍스트를 판정에 쓸 수 있게 다듬는다. 주문 뒤에 청구취지·이유가 붙어 오는 자료가 있는데,
// 청구취지는 청구인이 「요구한 것」이지 기관이 「결정한 것」이 아니므로 잘라낸다.
export function normalizeDecisionOrderText(value?:string|null):string{
  const text=String(value??'')
    .replace(/&ldquo;|&rdquo;|&quot;|&#39;|&apos;/g,'"').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&')
    .replace(/[`'']/g,'').replace(/\s+/g,' ')
    // 추출 과정에서 낱말 사이에 공백이 끼는 자료가 있다. 「처 분」이 대표적이며,
    // 그대로 두면 「불승인 처 분을 취소한다」의 취소를 통째로 놓친다(2026-09-02 검수 8건).
    .replace(/처\s+분/g,'처분').replace(/취\s+소/g,'취소').replace(/기\s+각/g,'기각').replace(/각\s+하/g,'각하')
    .trim();
  // 표지에 오식이 섞인 자료가 있다(청구취치·청구쥐지·청귀취지). 한 글자 어긋나도 잘라야 한다.
  const headed=text.search(/청\s*[구귀]\s*[취쥐]\s*[지치]|신\s*청\s*취\s*지|이\s*유\s*[:：]|청구원인|항\s*소\s*취\s*지/);
  if(headed>0)return text.slice(0,headed).trim();
  // 표지가 원문에서 소실되거나 깨진 자료가 있다. 결론(기각·각하 + 비용 부담)이 끝난 뒤
  // 「제1심판결을 취소한다」로 시작하는 정형 청구취지가 헤딩 없이 이어지면 그 앞에서 자른다.
  const headless=/(?:기각|각하)한다[^.]{0,60}?부담(?:으로)?\s*한다\s*\.\s*/.exec(text);
  if(headless){
    const rest=text.slice(headless.index+headless[0].length);
    if(/^(?:제1심\s*판결|원심\s*판결|피고가|피고는)/.test(rest))return text.slice(0,headless.index+headless[0].length).trim();
  }
  return text;
}

// 결과는 주문에서만 읽는다. 사건명의 「○○처분취소」는 청구 취지이지 결정이 아니므로 보지 않는다.
// 이 규칙이 없던 동안 149,008건 중 23,510건의 결과가 실제 주문과 반대로 저장돼 있었다(2026-09-02 실측).
export function decisionOutcomeFromOrder(orderText?:string|null):string|null{
  const order=normalizeDecisionOrderText(orderText);
  if(!order)return null;

  // 파기환송은 결론이 환송심으로 넘어간 것이라 유·불리를 말할 수 없다.
  // 다만 「파기자판」은 대법원이 스스로 결론을 냈으므로 그 결론을 읽어야 한다.
  if(/파기/.test(order)&&/환송/.test(order))return'파기환송';

  // 조사·수식어를 넓게 받는다. 이 셋을 좁게 잡아 두었던 동안
  // 「나머지 청구는 기각한다」·「…에 한하여 취소한다」·「처분 중 2018. 9. 19.자 …부분을 취소한다」가
  // 통째로 안 잡혀 400건 넘게 결과가 비거나 뒤집혔다(2026-09-02 검수).
  const P='(?:[을를]|은|는|에\\s*대하여는?|에\\s*대해서는?|에\\s*한(?:하여|해))';
  const M='(?:모두\\s*|전부\\s*|일부\\s*|이를\\s*|각\\s*){0,3}';
  const Q='["\']?';                       // 따옴표로 감싼 서술어(「"기각"한다」)
  const GAP='(?:[^.]|\\d\\s*\\.)';          // 날짜의 마침표(2018. 9. 19.)는 문장 끝이 아니다
  const re=(s:string)=>new RegExp(s).test(order);

  //   실체 취소(처분·부과·징수·거부·재결·불승인) = 청구 인용 → 청구인 유리
  //   절차 취소(제1심 판결·원심판결)             = 결론이 아니다. 다음 항을 봐야 한다
  // 취소 뒤에 서술 어미를 요구한다. 「취소할 수 없다」 같은 부정문을 인용으로 읽지 않기 위해서다.
  // 취소와 어미 사이에 단서 괄호가 끼는 자료가 있다(「취소(단, 기승인일 제외)한다」).
  // 괄호를 못 넘으면 일부 인용을 기각으로 읽는다(2026-09-02 검수 11건).
  const CANCEL=`취소\\s*(?:\\([^)]{0,80}\\)\\s*)?(?:한다|하고|하며|하여|하되|하나|되|됨|함)`;
  const proceduralCancel=re(`(?:제1심\\s*판결|원심\\s*판결|원판결|제1심판결|주문\\s*제\\d+항)${GAP}{0,20}?[을를]\\s*${M}${Q}${CANCEL}`);
  const substantiveCancel=re(`(?:처분|재결|결정|부과|징수|거부|부지급|불승인|불인정)${GAP}{0,90}?${P}\\s*${M}${Q}${CANCEL}`);
  const reject=re(`(?:청구|심사청구|재심사청구|항소|상고|신청|이의신청|소|부분)\\s*${P}?\\s*${M}${Q}기각`);
  const dismiss=re(`(?:청구|심사청구|재심사청구|항소|상고|소|신청|항소장|상고장|소장|부분)\\s*${P}?\\s*${M}${Q}각하`);
  const partial=re(`나머지|초과하는\\s*부분|${P}\\s*일부\\s*취소`);
  // 취소라는 낱말 없이 인용을 표현하는 두 어휘가 있다(2026-09-02 검수).
  //   무효확인 소송 — 「…처분은 무효임을 확인한다」
  //   당사자소송 급부명령 — 「피고는 원고에게 …원을 지급하라」
  // 「무효확인청구 부분을 각하한다」는 청구 취지를 가리키는 말이지 무효를 선언한 것이 아니다.
  // 조사 「임을」과 서술 어미를 함께 요구해 선언문만 잡는다(2026-09-02 검수 2건).
  const declaredVoid=re(`(?:처분|부과|징수|결정)${GAP}{0,80}?무효(?:임을|라는\\s*것을)\\s*확인(?:한다|함|하고|하며)`);
  const orderedPayment=re(`(?:지급하라|지급할\\s*의무가\\s*있(?:음을|다)|지급함이\\s*(?:상당|타당))`);
  const upheld=substantiveCancel||declaredVoid||orderedPayment;

  // 산재 소송에서 피고는 근로복지공단이다. 공단이 항소했다는 것은 1심에서 청구인이 이겼다는 뜻이고,
  // 그 항소가 기각되면 청구인 승소가 확정된다. 「항소를 기각」만 보고 청구인 패소로 읽으면 안 된다.
  // 이 구분이 없던 동안 1,776건의 승소 판례가 패소로 저장돼 있었다(2026-09-02 검수).
  const defendantAppealRejected=re(`(?:피고|피고들|피고\\s*보조참가인|피고보조참가인)(?:의|들의)?\\s*(?:항소|상고)\\s*${P}?\\s*${M}${Q}기각`);
  const plaintiffAppealRejected=re(`(?:원고|원고들|원고\\s*보조참가인|청구인)(?:의|들의)?\\s*(?:항소|상고|청구|심사청구|재심사청구)\\s*${P}?\\s*${M}${Q}(?:기각|각하)`);
  if(defendantAppealRejected&&!plaintiffAppealRejected)return upheld&&partial?'일부취소':'취소';
  if(defendantAppealRejected&&plaintiffAppealRejected)return'일부취소';

  // 화해권고·조정으로 처분이 실제 취소된 사건이 있다. 취하 문구가 함께 있다고 미결정으로 두면
  // 청구인이 이긴 사건이 결과 미상으로 숨는다(2026-09-02 검수 11건).
  if(!upheld&&/취하\s*(?:간주)?로\s*종료|소송종료|취하하였다|소를\s*취하하고|취하\s*간주/.test(order))return'종료';

  // 한 주문에서 일부는 취소하고 일부는 기각·각하하는 경우가 있다. 각하도 일부 인용의 짝이다.
  if(upheld&&(partial||reject||dismiss))return'일부취소';
  if(upheld)return'취소';
  if(reject)return'기각';
  if(dismiss)return'각하';

  // 질병판정위원회 어휘 — 인정·불인정이 주문 그 자체다.
  // 「불인정한다」의 뒷부분이 「인정한다」와 겹치므로 부정을 먼저 잡고, 긍정에는 앞에 '불'이 없다는 조건을 건다.
  // 명사(불승인처분)가 아니라 서술어(불승인한다)만 부정으로 세며, 「인정 된다」처럼 어미가 떨어진 표기를 허용한다.
  // 부정·긍정의 어미 목록을 대칭으로 유지한다. 한쪽만 좁으면 「불승인하고 … 인정된다」에서
  // 부정을 놓치고 긍정만 잡아 결과가 통째로 뒤집힌다(2026-09-02 검수에서 11건 확인).
  const ending='(?:한다|하다|된다|됨|함|하고|되고|되며|되나|하며|하나|되어|하여)';

  // 상병명을 정정한 뒤 인정하는 사건이 있다.
  //   「"A"는 인정되지 아니하고, "B"로 변경하여 인정된다」 = 병명만 바꿔 전부 인정한 것
  // 문면에 부정 표현이 있다고 일부인정으로 읽으면 완전 인정 사건이 반쪽으로 기록된다
  // (2026-09-02 검수, 이 문형 383건). 그 절을 지운 뒤 남은 문장으로 판정한다.
  const renamed=order.replace(
    /인정\s*되지\s*(?:아니하고|않고)|불인정\s*(?:하고|되고)/g,
    (match,offset:number)=>/(?:으로|로)\s*(?:상병명\s*)?변경\s*(?:하여\s*)?(?:인정|승인)/.test(order.slice(offset,offset+170))?' 변경인정 ':match
  );

  const notRecognized=new RegExp(
    `불인정\\s*한{1,2}다|불인정\\s*${ending}|불승인\\s*${ending}`
    // 어간과 어미 사이가 벌어진 표기(「인정 되지 않는다」)를 함께 받는다.
    +'|인정\\s*되지\\s*(?:아니|않)|인정\\s*하지\\s*(?:아니|않)|인정할\\s*수\\s*없'
    +'|(?:질병|재해)로\\s*되지\\s*(?:아니|않)'
    +'|업무상\\s*(?:질병|재해)에\\s*해당하지\\s*(?:아니|않)'
    +'|업무상\\s*(?:질병|재해)로\\s*볼\\s*수\\s*없'
  ).test(renamed);
  const recognized=new RegExp(`(?<!불)인정\\s*${ending}|(?<!불)승인\\s*${ending}|(?<!불)인정할\\s*수\\s*있`).test(renamed);
  if(notRecognized&&recognized)return'일부인정';
  if(notRecognized)return'불인정';
  if(recognized)return'인정';

  // 파기자판 — 환송 없이 결론을 낸 것인데 위 규칙이 결론을 못 읽었다. 파기 사실만 남긴다.
  if(/파기/.test(order))return'파기환송';
  if(proceduralCancel)return null; // 하급심만 깨고 결론은 읽을 수 없다
  return null;
}

// 청구인(재해 근로자) 기준 유·불리.
export function claimantOutcomeDirection(outcome?:string|null):'favorable'|'unfavorable'|'partial'|'undetermined'|'unknown'{
  const value=String(outcome??'').trim();
  if(!value)return'unknown';
  if(['인정','취소'].includes(value))return'favorable';
  if(['불인정','기각','각하'].includes(value))return'unfavorable';
  if(['일부인정','일부취소'].includes(value))return'partial';
  if(['파기환송','종료'].includes(value))return'undetermined';
  return'unknown';
}

// 기존 라벨(current)은 사건명에서 뽑힌 값이라 신뢰하지 않는다. 주문을 읽지 못하면 미상으로 남긴다.
export function classifyDecisionOutcome(orderText?:string|null,_current?:string|null):string|null{
  return decisionOutcomeFromOrder(orderText);
}

const namedHtmlEntities:Record<string,string>={
  nbsp:' ',amp:'&',quot:'"',lt:'<',gt:'>',apos:"'",ldquo:'“',rdquo:'”',lsquo:'‘',rsquo:'’',
  middot:'·',sim:'∼',times:'×',ndash:'–',mdash:'—',bull:'•',le:'≤',ge:'≥'
};

const decodeHtml=(value:string)=>value
  .replace(/&([a-z]+);/gi,(entity,name)=>namedHtmlEntities[String(name).toLowerCase()]??entity)
  .replace(/&#(\d+);/g,(_,code)=>String.fromCodePoint(Number(code)))
  .replace(/&#x([0-9a-f]+);/gi,(_,code)=>String.fromCodePoint(Number.parseInt(code,16)));

const stripHtmlComments=(value:string)=>value.replace(/<!--[\s\S]*?-->/g,' ');

export function htmlToArchiveText(value:string):string{
  return decodeHtml(stripHtmlComments(value))
    .replace(/<script\b[\s\S]*?<\/script>/gi,' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi,' ')
    .replace(/<br\s*\/?\s*>/gi,'\n')
    .replace(/<\/(?:p|div|h[1-6]|li|tr)>/gi,'\n')
    .replace(/<[^>]+>/g,' ')
    .replace(/[ \t\f\v]+/g,' ')
    .replace(/ *\n */g,'\n')
    .replace(/\n{3,}/g,'\n\n')
    .trim();
}

const escapeArchiveHtml=(value:unknown)=>String(value??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/\r\n?/g,'\n').replace(/\n/g,'<br/>');
const lawOpenDataDate=(value:unknown):string|null=>{
  const raw=String(value??'').trim();const compact=/^((?:19|20)\d{2})(\d{2})(\d{2})$/.exec(raw);
  if(compact){const year=Number(compact[1]);const month=Number(compact[2]);const day=Number(compact[3]);const date=new Date(Date.UTC(year,month-1,day));if(date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day)return`${year}. ${month}. ${day}.`;}
  const separated=/^((?:19|20)\d{2})\D+(\d{1,2})\D+(\d{1,2})/.exec(raw);if(!separated)return null;
  const year=Number(separated[1]);const month=Number(separated[2]);const day=Number(separated[3]);const date=new Date(Date.UTC(year,month-1,day));
  return date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day?`${year}. ${month}. ${day}.`:null;
};

export function lawOpenDataJsonToArchiveHtml(raw:string,kind:'prec'|'iaciac'):string{
  const parsed=JSON.parse(raw);const serviceRecord=kind==='prec'?parsed.PrecService:parsed.IaciacService;const normalizedRecord=!serviceRecord&&parsed&&typeof parsed==='object'&&!Array.isArray(parsed)&&String(parsed.source??'').startsWith('law_')?parsed:null;const record=serviceRecord??normalizedRecord;
  if(!record||typeof record!=='object')throw new Error('LAW_OPEN_DATA_BODY_MISSING');
  if(kind==='prec'){
    const body=String(record['판례내용']??record.decision_reason??record.reason??record.major_content_text??'').trim();if(!body)throw new Error('LAW_PRECEDENT_TEXT_MISSING');const decidedOn=lawOpenDataDate(record['선고일자']??record.decided_on);const order=String(record.order??record.decision_order??'').trim();
    return`${decidedOn?`<table><tr><th>선고일자</th><td>${decidedOn}</td></tr></table>`:''}<div class="order">${serviceRecord?body:`${order?`<h1>주문</h1><p>${escapeArchiveHtml(order)}</p>`:''}<h1>이유</h1><p>${escapeArchiveHtml(body)}</p>`}</div>`;
  }
  const decidedOn=lawOpenDataDate(record['의결일자']??record['결정일자']??record['재결일자']??record.decided_on);const order=record['주문']??record.order??record.decision_order;const reason=record['이유']??record.reason??record.decision_reason??record.major_content_text;
  if(!String(order??'').trim()&&!String(reason??'').trim())throw new Error('LAW_IACIAC_TEXT_MISSING');
  return`${decidedOn?`<table><tr><th>결정일자</th><td>${decidedOn}</td></tr></table>`:''}<div class="order"><h1>주문</h1><p>${escapeArchiveHtml(order)}</p><h1>이유</h1><p>${escapeArchiveHtml(reason)}</p></div>`;
}

const section=(html:string,heading:string,nextHeading?:string)=>{
  const start=new RegExp(`<h[1-6][^>]*>\\s*${heading}\\s*<\\/h[1-6]>`,'i').exec(html);
  if(!start)return'';
  const rest=html.slice(start.index+start[0].length);
  if(nextHeading){
    const end=new RegExp(`<h[1-6][^>]*>\\s*${nextHeading}\\s*<\\/h[1-6]>`,'i').exec(rest);
    return end?rest.slice(0,end.index):rest;
  }
  const dated=/<h[1-6][^>]*>\s*\d{4}\s*[.\-년]\s*\d{1,2}/i.exec(rest);
  return dated?rest.slice(0,dated.index):rest;
};

const decisionBody=(html:string)=>{
  const uncommented=stripHtmlComments(html);
  const start=/<div\b[^>]*class=["'][^"']*\border\b[^"']*["'][^>]*>/i.exec(uncommented);
  if(!start)return uncommented;
  const tag=/<\/?div\b[^>]*>/gi;tag.lastIndex=start.index+start[0].length;let depth=1;let match:RegExpExecArray|null;
  while((match=tag.exec(uncommented))){
    if(/^<\/div/i.test(match[0]))depth-=1;else depth+=1;
    if(depth===0)return uncommented.slice(start.index+start[0].length,match.index);
  }
  return uncommented.slice(start.index+start[0].length);
};

const headingSection=(html:string,heading:string)=>{
  const headingPattern=heading.trim().split(/\s+/).join('\\s*');
  const start=new RegExp(`<h([1-6])[^>]*>\\s*${headingPattern}\\s*<\\/h\\1>`,'i').exec(html);
  if(!start)return'';
  const rest=html.slice(start.index+start[0].length);
  const end=new RegExp(`<h${start[1]}\\b[^>]*>`,'i').exec(rest);
  return end?rest.slice(0,end.index):rest;
};

const durationPattern='(?<!\\d)(?:(?:약|만)\\s*)?(?:\\d{1,2}\\s*여?\\s*년(?:\\s*년)?(?!\\s*\\d{1,2}\\s*월(?:부터|이후|경|에))(?:\\s*반|\\s*\\d{1,2}\\s*(?:개월|월))?|\\d{1,3}\\s*개월)(?!\\d)(?!도)(?!\\s*(?:생|대|전|후|마다))';
const reportedDurationPattern='(?<!\\d)(?:약\\s*)?(?:\\d{1,2}\\s*여?\\s*년(?:\\s*년)?(?:\\s*반|\\s*\\d{1,2}\\s*(?:개월|월))?|\\d{1,3}\\s*개월)(?!\\d)(?!도)(?!\\s*(?:생|대|전|후|마다))';
const occupationEnding='(?:기능공|보조공|숙련공|작업자|근로자|종사자|종사원|책임자|관리자|관리원|감독직|감리원|운전원|상담원|분석원|조립원|제작원|정비원|수거원|판매원|경비원|미화원|보조원|요양보호사|사회복지사|생활복지사|보육교사|간호사|치위생사|전문의|의사|교사|치료사|기능사|미싱사|기사|사원|코디네이터|원장|조합장|선임연구원|연구원|현장소장|소장|부장|과장|팀장|반장|요원|생산직|사무직|관리직|홍보직|경비직|운전직|생사직|조리원|기술고원|전기공|배전공|배관공|도장공|용접공|연마공|사상공|미장공|철근공|타설공|조적공|배합공|조쇄공|목공|목수|석공|광부|광원|선탄원|선산부|선산원|후산원|채탄원|채탄부|굴진원|굴진부|신호수)';
const supplementalOccupationEnding='(?:관리원|관리인|강사|실장|단장|노무직|조리사)';

function normalizeArchiveDuration(value?:string|null):{text:string;months:number}|null{
  const halfMatch=/^\s*(?:(?:약|만)\s*)?(\d{1,2})\s*여?\s*년(?:\s*년)?\s*반/.exec(String(value??''));
  if(halfMatch){const years=Number(halfMatch[1]);if(years>0&&years<=80)return{text:`${years}년 6개월`,months:years*12+6};}
  const match=new RegExp(`^\\s*(?:(?:약|만)\\s*)?(?:(\\d{1,2})\\s*여?\\s*년(?:\\s*년)?(?:\\s*(\\d{1,2})\\s*(?:개)?월)?|(\\d{1,3})\\s*개월)`).exec(String(value??''));
  if(!match)return null;
  const years=Number(match[1]??0);const remainder=Number(match[2]??0);const monthsOnly=Number(match[3]??0);
  if(years>80||remainder>11||monthsOnly>960)return null;
  const months=years*12+remainder+monthsOnly;if(months<=0)return null;
  const text=years?`${years}년${remainder?` ${remainder}개월`:''}`:`${monthsOnly}개월`;
  return{text,months};
}

function normalizeArchiveDetailedDuration(value?:string|null):{text:string;months:number}|null{
  const dayOnly=/^\s*(?:약\s*)?([\d,]{1,6})\s*일\s*$/.exec(String(value??''));
  if(dayOnly){const days=Number(String(dayOnly[1]).replaceAll(',',''));if(days>0&&days<=30000)return{text:`${days}일`,months:Math.max(1,Math.round(days/30.4375))};}
  const duration=normalizeArchiveDuration(value);if(!duration)return null;
  const dayMatch=/(?:년\s*(?:\d{1,2}\s*(?:개월|월)\s*)?|개월\s*)(\d{1,3})\s*일/.exec(String(value??''));
  const days=Number(dayMatch?.[1]??0);if(!days||days>366)return duration;
  return{text:`${duration.text} ${days}일`,months:duration.months};
}

function archiveTenureBand(months:number):string{
  if(months<12)return'1년 미만';
  if(months<60)return'1–4년';
  if(months<120)return'5–9년';
  if(months<240)return'10–19년';
  return'20년 이상';
}

export type ArchiveSectionKey='order'|'claim'|'application'|'applicant_argument'|'medical'|'recognized_facts'|'law'|'reasoning'|'appendix'|'references'|'other';
export type ArchiveDocumentType='disease'|'review'|'court'|'unknown';
export type ArchiveDocumentSection={key:ArchiveSectionKey;heading:string;text:string};
export type ArchiveEvidence={section:ArchiveSectionKey|'document';heading:string;quote:string};
export type ArchiveConfidence='high'|'medium'|'low'|'none';
export type ArchiveTenureKind='exposure'|'total_employment'|'current_employment'|'prior_employment'|'assignment'|'stated'|'unknown';
export type ArchiveEmploymentPeriod={startDate:string;endDate:string|null;durationMonths:number|null;description:string|null;evidence:ArchiveEvidence};
export type ArchiveTenureCandidate={text:string;months:number;searchMonths?:number[];kind:ArchiveTenureKind;basis:'source_stated'|'date_calculated'|'aggregate_calculated'|'normalized_source_text';confidence:ArchiveConfidence;evidence:ArchiveEvidence[];isPrimary:boolean;searchEligible:boolean};
export type ArchiveDiseaseCandidate={name:string;language:'ko'|'en'|'mixed';confidence:ArchiveConfidence;kind:'application'|'diagnosis';evidence:ArchiveEvidence};
export type ArchiveDiseaseProfile={
  diseaseName:string|null;koreanDiseaseName:string|null;confidence:ArchiveConfidence;evidence:ArchiveEvidence[];candidates:ArchiveDiseaseCandidate[];
};
export type ArchiveWorkProfile={
  occupation:string|null;tenureText:string|null;tenureBand:string|null;tenureMonths:number|null;tenureKind:ArchiveTenureKind;
  tenureBasis:ArchiveTenureCandidate['basis']|null;occupationConfidence:ArchiveConfidence;tenureConfidence:ArchiveConfidence;occupationEvidence:ArchiveEvidence[];tenureEvidence:ArchiveEvidence[];
  employmentHistory:ArchiveEmploymentPeriod[];tenureCandidates?:ArchiveTenureCandidate[];warnings:string[];
};
export const archiveSearchableTenureMonths=(profile:Pick<ArchiveWorkProfile,'tenureCandidates'>):number[]=>[...new Set((profile.tenureCandidates??[]).filter(candidate=>candidate.searchEligible!==false).flatMap(candidate=>candidate.searchMonths?.length?candidate.searchMonths:[candidate.months]).filter(months=>Number.isInteger(months)&&months>0&&months<=960))].sort((a,b)=>a-b);

function archiveSectionKey(heading:string):ArchiveSectionKey{
  const key=heading.replace(/[\s·ㆍ:：0-9.)\-]/g,'');
  if(/^(?:주문|결론|조정권고안)$/.test(key))return'order';
  if(/^(청구취지|청구취지및항소취지|항소취지)/.test(key))return'claim';
  if(/^(신청내용|재해경위|처분(?:의)?경위)/.test(key))return'application';
  if(/^(신청인주장|청구인주장|원고주장|당사자주장)/.test(key))return'applicant_argument';
  if(/(진료기록|의학적소견|의학소견|감정결과|진단내용)/.test(key))return'medical';
  if(/(인정사실|인정사실관계|기초사실)/.test(key))return'recognized_facts';
  if(/(관계법령|관련법령|적용법령)/.test(key))return'law';
  if(/^(이유|결정이유|위원회판단및결론|판단및결론|판단)$/.test(key))return'reasoning';
  if(/^(별지|별표)/.test(key))return'appendix';
  if(/(참조조문|참조판례|각주내용)/.test(key))return'references';
  return'other';
}

export function extractArchiveDocumentSections(value:string):ArchiveDocumentSection[]{
  const body=decisionBody(stripHtmlComments(value));
  const headings=[...body.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
  if(!headings.length){
    const text=htmlToArchiveText(body);
    const labeled=[...text.matchAll(/[【[]\s*([^】\]\n]{1,80})\s*[】\]]/g)];
    const sections=labeled.flatMap((match,index)=>{
      const heading=String(match[1]??'').replace(/\s+/g,' ').trim();const key=archiveSectionKey(heading);
      if(key==='other')return[];
      const start=(match.index??0)+match[0].length;const end=labeled.slice(index+1).find(candidate=>archiveSectionKey(String(candidate[1]??''))!=='other')?.index??text.length;
      const sectionText=text.slice(start,end).trim().slice(0,48000);
      return heading||sectionText?[{key,heading:heading||'제목 없음',text:sectionText}]:[];
    });
    return sections.length?sections:text?[{key:'other',heading:'원문',text:text.slice(0,80000)}]:[];
  }
  const sections=headings.flatMap((match,index)=>{
    const heading=htmlToArchiveText(match[1]??'').replace(/\s+/g,' ').trim();
    const start=(match.index??0)+match[0].length;const end=headings[index+1]?.index??body.length;
    const text=htmlToArchiveText(body.slice(start,end)).trim().slice(0,48000);
    if(!heading&&!text)return[];
    return[{key:archiveSectionKey(heading),heading:heading||'제목 없음',text}];
  });
  if(!sections.some(section=>section.key==='reasoning')){
    const claimIndex=sections.findIndex(section=>section.key==='claim');const claim=sections[claimIndex];
    if(claim){
      const lines=claim.text.split('\n').map(line=>line.trim()).filter(Boolean);const trailing=lines.slice(1).join('\n');
      if(lines.length>1&&/(?:판결\s*이유|처분의\s*경위|인정\s*(?:사실|근거)|원고의\s*주장|청구인의\s*주장|따라서|^가[.])/.test(trailing)){
        sections[claimIndex]={...claim,text:lines[0]??''};sections.splice(claimIndex+1,0,{key:'reasoning',heading:'이유(원문 표제 누락)',text:trailing.slice(0,48000)});
      }
    }
  }
  return sections;
}

const dateFragment='(?:19|20)\\d{2}[ \\t]*(?:[.\\-/년])[ \\t]*\\d{1,2}[ \\t]*(?:[.,，\\-/월])[ \\t]*[.]?[ \\t]*\\d{1,2}[ \\t]*(?:일)?[.]?(?!\\d)';
const monthDateFragment='(?:19|20)\\d{2}[ \\t]*(?:[.\\-/]|년)[ \\t]*\\d{1,2}[ \\t]*(?:[.]|월)?';
const yearDateFragment='(?:19|20)\\d{2}[ \\t]*년?';
const spacedOcrDateFragment='(?:19|20)\\d{2}[ \\t]*[.년][ \\t]*\\d{1,2}[ \\t]+\\d{1,2}[ \\t]*(?:일)?[.]?(?!\\d)';

function normalizeArchiveDate(value:string):string|null{
  const match=/((?:19|20)\d{2})\s*(?:[.\-/년])\s*(\d{1,2})\s*(?:[.,，\-/월])\s*[.]?\s*(\d{1,2})/.exec(value);
  if(!match)return null;
  const year=Number(match[1]);const month=Number(match[2]);const day=Number(match[3]);
  const date=new Date(Date.UTC(year,month-1,day));
  if(date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return null;
  return`${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
}

function normalizeSpacedOcrArchiveDate(value:string):string|null{
  const match=/((?:19|20)\d{2})\s*[.년]\s*(\d{1,2})\s+(\d{1,2})\s*(?:일)?[.]?/.exec(value);if(!match)return null;
  return normalizeArchiveDate(`${match[1]}.${match[2]}.${match[3]}`);
}

function normalizeArchiveDateOrMonth(value:string):{date:string;approximateMonth:boolean;approximateYear:boolean}|null{
  const exact=normalizeArchiveDate(value);if(exact)return{date:exact,approximateMonth:false,approximateYear:false};
  const match=/((?:19|20)\d{2})\s*(?:[.\-/]|년)\s*(\d{1,2})\s*(?:[.]|월)?/.exec(value);
  if(match){const year=Number(match[1]);const month=Number(match[2]);if(month<1||month>12)return null;return{date:`${year}-${String(month).padStart(2,'0')}-01`,approximateMonth:true,approximateYear:false};}
  const yearMatch=/((?:19|20)\d{2})\s*년?/.exec(value);return yearMatch?{date:`${yearMatch[1]}-01-01`,approximateMonth:false,approximateYear:true}:null;
}

function monthsBetween(startDate:string,endDate:string):number|null{
  const start=new Date(`${startDate}T00:00:00Z`);const end=new Date(`${endDate}T00:00:00Z`);
  if(!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||end<start)return null;
  let months=(end.getUTCFullYear()-start.getUTCFullYear())*12+end.getUTCMonth()-start.getUTCMonth();
  if(end.getUTCDate()<start.getUTCDate())months-=1;
  return Math.max(0,months);
}

function formatArchiveMonths(months:number):string{
  const years=Math.floor(months/12);const remainder=months%12;
  if(years&&remainder)return`${years}년 ${remainder}개월`;
  if(years)return`${years}년`;
  return`${months}개월`;
}

function durationBetweenArchiveDates(startDate:string,endDate:string):{text:string;months:number}|null{
  const months=monthsBetween(startDate,endDate);if(months===null)return null;
  if(months>0)return{text:formatArchiveMonths(months),months};
  const start=new Date(`${startDate}T00:00:00Z`);const end=new Date(`${endDate}T00:00:00Z`);
  const days=Math.floor((end.getTime()-start.getTime())/86_400_000)+1;
  return days>0?{text:`${days}일`,months:1}:null;
}

function evidenceAt(section:Pick<ArchiveDocumentSection,'key'|'heading'|'text'>,index:number,length:number):ArchiveEvidence{
  const lineStart=Math.max(section.text.lastIndexOf('\n',index-1)+1,0);const contentEnd=index+Math.max(0,length-1);const lineEndCandidate=section.text.indexOf('\n',contentEnd);
  const lineEnd=lineEndCandidate<0?section.text.length:lineEndCandidate;
  const quoteStart=lineEnd-lineStart<=500?lineStart:Math.max(lineStart,index-180);
  const quoteEnd=lineEnd-lineStart<=500?lineEnd:Math.min(lineEnd,Math.max(index+length+220,quoteStart+500));
  const quote=section.text.slice(quoteStart,quoteEnd).replace(/\s+/g,' ').trim().slice(0,500);
  return{section:section.key,heading:section.heading,quote};
}

function archiveDiseaseLanguage(value:string):ArchiveDiseaseCandidate['language']{
  const hangul=(value.match(/[가-힣]/g)??[]).length;const latin=(value.match(/[A-Za-z]/g)??[]).length;
  if(hangul&&!latin)return'ko';if(latin&&!hangul)return'en';return'mixed';
}

export function archiveKoreanDiseaseName(value:string):string|null{
  // 공식 한국어 표기가 있는 감염병은 라틴 표기 그대로 두지 않는다.
  value=String(value??'').replace(/COVIDs*-?s*19/gi,'코로나19').replace(/SARS-?CoV-?2/gi,'코로나19');
  const normalized=String(value??'').replace(/(?:\s*[,，]\s*){2,}/g,', ').replace(/\s*[,，]\s*/g,', ').replace(/\s*\/\s*/g,' / ').replace(/\s+/g,' ').trim().slice(0,500);
  if(!/[가-힣]{2,}/.test(normalized))return null;
  if(!/[A-Za-z]/.test(normalized))return normalized;
  const protectedTokens:string[]=[];
  const protectOfficialAbbreviation=(token:string,offset:number,source:string)=>{
    const before=source.slice(0,offset);const openRound=before.lastIndexOf('(');const closeRound=before.lastIndexOf(')');const openSquare=before.lastIndexOf('[');const closeSquare=before.lastIndexOf(']');
    if(openRound>closeRound||openSquare>closeSquare)return token;
    const index=protectedTokens.push(token)-1;return `\uE000${index}\uE001`;
  };
  let koreanOnly=normalized.replace(/(?:[A-Z](?=형)|[A-Z][A-Z0-9-]{1,9}(?=\s+(?:감염|간염|염|암|종양|증|증후군|질환|병)))/g,protectOfficialAbbreviation);
  for(let pass=0;pass<4;pass+=1)koreanOnly=koreanOnly.replace(/\([^()]*[A-Za-z][^()]*\)/g,' ');
  koreanOnly=koreanOnly
    .replace(/\[[^\]]*[A-Za-z][^\]]*\]/g,' ')
    .replace(/[A-Za-z0-9&.+\-]*[A-Za-z][A-Za-z0-9&.'’+\-]*/g,' ')
    .replace(/[()[\]]/g,' ')
    .replace(/\s*[,，]\s*/g,' / ')
    .replace(/(?:\s*\/\s*){2,}/g,' / ')
    .replace(/^[\s/\-]+|[\s/\-]+$/g,'')
    .replace(/\s+/g,' ')
    .trim();
  koreanOnly=koreanOnly.replace(/\uE000(\d+)\uE001/g,(_,index:string)=>protectedTokens[Number(index)]??'');
  return/[가-힣]{2,}/.test(koreanOnly)?koreanOnly.slice(0,500):null;
}

function cleanArchiveDiseaseName(value:string):string|null{
  let name=value.replace(/&(?:ldquo|rdquo|quot);/gi,'"').replace(/^[\s○●□◇△▲※,，:：;·ㆍ\-–—]+|[\s○●□◇△▲※,，:：;·ㆍ\-–—]+$/g,'').replace(/\s+/g,' ').trim();
  name=name.replace(/^(?:원고|신청인|청구인)?에게\s*한\s*/,'');
  name=name.replace(/^(?:신청|청구|승인|요양급여\s*신청)\s*상병(?:명)?\s*(?:은|는)?\s*[:：]?\s*/,'').replace(/^["'‘’“”「」『』]+|["'‘’“”「」『』]+$/g,'').trim();
  name=name.replace(/\(\s*추가\s*상병\s*\)\s*/g,'').replace(/[\s'’”"]*\(\s*이하[^)\n]{0,160}\)\s*$/,'').replace(/\s*\(\s*이하\s*["'‘“]?(?:신청|이\s*사건|위)?\s*상병[\s\S]*$/,'').replace(/(?:\s*[,，]\s*){2,}/g,', ').replace(/\s+([,，])/g,'$1').trim();
  name=name.replace(/\s*(?:[,，]\s*)?(?:업무상질병판정위원회|업무상\s*질병\s*판정위원회)[\s\S]*$/,'').replace(/\s*(?:[,，]\s*)?피고는[^\n]{0,180}?(?:요양|불승인|처분)[\s\S]*$/,'').trim();
  name=name
    .replace(/\s*\d+\)\s*(?:환자\s*상태|진료\s*소견|검사\s*소견|주요\s*치료내용)[\s\S]*$/,'')
    .replace(/\s*[○●]\s*(?:종합\s*소견|검사\s*소견|진료\s*소견|주요\s*치료내용)[\s\S]*$/,'')
    .replace(/^경\s+(?=(?:확장성심근증|심근경색|뇌경색|뇌출혈|진폐|난청|백혈병|폐렴|간암|결핵))/,'')
    .replace(/([가-힣]{2,30}증)증(?=\s*(?:$|[,，/]))/g,'$1')
    .trim();
  const diagnosticBoundary=[...name.matchAll(/(?:에서|검사\s*결과|검사상|내원(?:하여|한\s*후|,)?|쓰러져|발생하여|후송되었고\s*,?\s*그\s*후|후송되어\s*(?:그\s*후)?)\s*/g)].at(-1);
  if(diagnosticBoundary)name=name.slice((diagnosticBoundary.index??0)+diagnosticBoundary[0].length).trim();
  name=name.replace(/^(?:신청인|청구인|원고|재해자)(?:은|는|이|가)?\s*/,'').replace(/^.*?(?:같은\s*날\s*)?\d{1,2}:\d{2}\s*경?\s*/,'').replace(/[.。]\s*[\s\S]*$/,'').replace(/\s+/g,' ').trim();
  name=name.replace(/\s*\(\s*이하(?:\s*["'‘“]?[^)\n]*)?$/,'').replace(/^["'‘’“”「」『』]+|["'‘’“”「」『』]+$/g,'').trim();
  if(/^(?:사인\s*[:：]?\s*)?미상$/.test(name))return'사인미상';
  const rawDiseaseParts=name.split(/\s*[,，]\s*/).map(part=>part.trim());const diseaseParts=rawDiseaseParts.filter(part=>part&&!/^(?:(?:이\s*사건|위|해당|신청|청구)\s*)?(?:불승인\s*)?(?:상병|처분)$/.test(part));
  if(diseaseParts.length>0){const distinct=new Map<string,string>();for(const part of diseaseParts){const key=part.toLocaleLowerCase('ko-KR').replace(/[\s·ㆍ\-–—]/g,'');if(!distinct.has(key))distinct.set(key,part);}if(distinct.size<rawDiseaseParts.length||diseaseParts.length<rawDiseaseParts.length)name=[...distinct.values()].join(', ');}
  if(name.endsWith(')')&&!name.includes('('))name=name.replace(/\)+$/,'').trim();
  if(name.length<2||name.length>320||/^(?:신청\s*상병|이\s*사건\s*상병|상기\s*상병|해당\s*상병|(?:업무상\s*)?질병(?:으로|에)?)$/.test(name))return null;
  if(/(?:요양급여신청서|산업재해보상보험법|산업재해보상보험\s*요양급여신청|인정\s*여부|의학적\s*소견|공통된\s*의견|신청인\s*주장|원고\s*주장|인지(?:되어|된다는)|확인되는\s*점|근무\s*이후|과로\s*사실|상당인과관계|인정하기\s*어렵|인정되지\s*않|자연경과에\s*의하여|업무상[^\n]{0,80}?과중부하|(?:는\s*)?이유로\s*(?:추가\s*상병)?불승인|질병이\s*발병하였다고\s*확인된\s*날|업무상\s*과로와\s*스트레스로\s*인하여\s*이\s*사건\s*상병|첨부된\s*MRI|신청\s*상병의\s*소견이\s*있는지|진료를\s*받으면서\s*상병명|대통령령이\s*정하는\s*직업병|확실\s*하게\s*보이지[^\n]{0,100}?배제\s*못함)/i.test(name))return null;
  name=name
    .replace(/^이\s*사건\s*(?:제\s*[○\d]+\s*)?(?:추가\s*)?상병\s*(?:중|가운데)\s*/,'')
    .replace(/^이\s*사건\s*상병\s*발병\s*전\s*/,'')
    .replace(/^에\s*대하여\s*한\s*/,'')
    .replace(/^(?:의|은|는|이|가|을|를|와|과|에|로|으로)\s+/,'')
    .trim();
  if(/(?:하였다|하였고|되었다|되었고|확인됨|확인된다|사료된다|판단된다|인지된다|어렵고|어렵다|한다|중임|없음에도|보기\s*어렵)$/.test(name))return null;
  if(/(?:검토한\s*바|검토\s*결과|의무기록\s*및|영상자료)/.test(name))return null;
  const hasDiseaseTerm=/(?:진폐|심장정지|심정지|증|병|염|증후군|경색|경색증|출혈|파열|협착|협착증|탈출증|탈장|골절|손상|장애|난청|이명|청력소실|뇌졸중|박리|마비|방아쇠|괴사|중독|천식|치매|백혈병|폐색|혈전|압박|염좌|좌상|절단|열상|화상|궤양|암|종양|신생물|림프종|흑색종|골수종|육종|폐렴|감염|질환|infarction|hemorrhage|syndrome|disease|stenosis|fracture|cancer|disc|pain|abortion|miscarriage|COVID|COPD)/i.test(name);
  return hasDiseaseTerm?name:null;
}

export function extractArchiveDiseaseProfile(sections:ArchiveDocumentSection[]):ArchiveDiseaseProfile{
  type Ranked=ArchiveDiseaseCandidate&{priority:number};const ranked:Ranked[]=[];const seen=new Set<string>();
  const documentText=sections.map(section=>section.text).join('\n');
  const changedApprovalDispute=/(?:최초요양\s*)?상병\s*변경\s*승인(?:\s*등)?\s*처분\s*취소/.test(documentText);
  const add=(section:ArchiveDocumentSection,match:RegExpMatchArray,value:string,kind:ArchiveDiseaseCandidate['kind'],confidence:ArchiveConfidence,priority:number)=>{
    const name=cleanArchiveDiseaseName(value);if(!name)return;const key=name.toLocaleLowerCase('ko-KR').replace(/[\s,，/]+/g,'');if(seen.has(key))return;seen.add(key);
    ranked.push({name,language:archiveDiseaseLanguage(name),confidence,kind,evidence:evidenceAt(section,match.index??0,match[0].length),priority});
  };
  const approvedDiseaseList=/(?:업무상\s*재해로\s*)?상병명\s*["'‘“「『]([^"'’”」』\n]{2,500})["'’”」』]\s*(?:을|를)?\s*(?:승인받|승인되)/gi;
  const additionalDiseaseApplication=/상병명\s*["'‘“「『]([^"'’”」』\n]{2,500})["'’”」』]\s*(?:을|를)?\s*추가로\s*진단받[^\n]{0,160}?추가\s*상병\s*(?:을|를)?\s*(?:승인\s*)?신청/gi;
  const quotedAppliedDiagnosis=/(?:병원|의원|의료기관)에서\s*["'‘“「『]([^"'’”」』\n]{2,500})["'’”」』](?:\s*\([^\n]{0,120}\))?\s*진단을?\s*받[^\n]{0,120}?요양을?\s*(?:신청|청구)/gi;
  const labeledDiagnosedDisease=/(?:상병명|신청\s*상병(?:명)?|추가\s*신청\s*상병(?:명)?)\s*[:：]?\s*["'‘“「『]([^"'’”」』\n]{2,500})["'’”」』](?:\s*\([^\n]{0,120}\))?\s*(?:을|를)?\s*진단(?:을)?\s*받/gi;
  const labeledDiseaseApplication=/(?:상병명|신청\s*상병(?:명)?|추가\s*신청\s*상병(?:명)?)\s*[:：]?\s*["'‘“「『]([^"'’”」』\n]{2,500})["'’”」』][^\n]{0,220}?(?:요양급여|업무상\s*질병|추가\s*상병)[^\n]{0,80}?(?:신청|청구)/gi;
  const labeledOnsetApplication=/(?:상병명|신청\s*상병(?:명)?)\s*[:：]?\s*["'‘“「『]([^"'’”」』\n]{2,500})["'’”」』]\s*(?:이|가|을|를)?\s*(?:발병|발생)(?:하였|하였다|했|한|하였다며|하였다면서|했다며|했다면서)?[^\n]{0,300}?(?:최초\s*요양급여|최초요양급여|요양급여)(?:를|을)?\s*(?:신청|청구)/gi;
  const orderedAppliedDisease=/요양급여\s*신청한\s*상병\s*["'‘“「『]([^"'’”」』\n]{2,320})["'’”」』][^\n]{0,260}?(?:업무상\s*질병|업무상질병)(?:으?로)?\s*(?:인정|불인정)/gi;
  const quotedDiagnosedApplication=/(?:병원|의원|의료기관)에서\s*["'‘“「『]([^"'’”」』\n]{2,500})["'’”」』](?:\s*\([^\n]{0,120}\))?\s*(?:을|를)?\s*진단(?:을)?\s*받[^\n]{0,180}?요양급여(?:를|을)?\s*(?:신청|청구)/gi;
  const quotedNamedDiseaseApplication=/["'‘“「『]([^"'’”」』\n]{2,500})["'’”」』]\s*(?:의\s*)?상병(?:을|를)?\s*진단(?:을)?\s*받[^\n]{0,240}?(?:요양급여|요양)(?:를|을)?\s*(?:신청|청구)/gi;
  const quotedNamedDiseaseDiagnosis=/["'‘“「『]([^"'’”」』\n]{2,500})["'’”」』]\s*(?:의\s*)?상병(?:을|를|으?로)?\s*진단(?:을)?\s*받/gi;
  const quotedDirectDiagnosis=/["'‘“「『]([^"'’”」』\n]{2,320})["'’”」』]\s*의\s*진단(?:을)?\s*받/gi;
  const quotedAliasedAdditionalDiseaseApplication=/["'‘“「『]([^"'’”」』\n]{2,500})["'’”」』]\s*\(\s*이하\s*["'‘’“”]?(?:이\s*사건|위)\s*추가\s*상병["'‘’“”]?\s*(?:이?라\s*한다|이라고\s*한다|이라\s*함)\s*\)\s*진단(?:을)?\s*받[^\n]{0,180}?추가\s*상병\s*(?:을|를)?\s*(?:신청|청구)/gi;
  const quotedApplication=/(?:(?:신청|청구|승인|요양급여\s*신청)\s*상병(?:명)?|(?:요양급여를?\s*)?(?:신청|청구)(?:한)?\s*상병(?:명)?)(?:\s*중)?\s*["'‘“「『]([^"'’”」』\n]{2,320})["'’”」』]/gi;
  const subjectDiseaseDisposition=/(?:원고|신청인|청구인|고인|망인)(?:의|이|가|은|는)?\s*상병\s*["'‘“「『]([^"'’”」』\n]{2,320})["'’”」』]\s*(?:은|는|이|가)?[^\n]{0,180}?(?:업무상\s*질병|업무상\s*재해)[^\n]{0,80}?(?:인정|불인정)/gi;
  const contestedDiseaseDefinition=/(?:불승인\s*상병\s*중\s*)?청구취지\s*기재\s*상병[^\n]{0,120}?즉\s*["'‘“「『]([^"'’”」』\n]{2,500})["'’”」』]\s*(?:을|를)?\s*["'‘“「『](?:이\s*사건|위)\s*상병["'’”」』]/gi;
  const changedApprovalDiseasePair=/신청\s*상병(?:의\s*경우)?\s*["'‘“「『]([^"'’”」』\n]{2,500})["'’”」』][^\n]{0,240}?불승인[^\n]{0,120}?(?:대신|하고)\s*["'‘“「『]([^"'’”」』\n]{2,320})["'’”」』][^\n]{0,100}?변경\s*승인/gi;
  const applicationOrderLine=/(?:(?:신청|청구|승인|요양급여\s*신청)\s*상병(?:명)?|(?:요양급여를?\s*)?(?:신청|청구)(?:한)?\s*상병(?:명)?)[^\n]{0,700}/gi;
  const genericLabeledDiagnosis=/(?:상병명|진단명)\s*[:：]\s*([^\n]{2,240})/gi;
  const labeledQuotedDisease=/(?:상병명|신청\s*상병(?:명)?|진단명)\s*[:：]?\s*["'‘“「『]([^"'’”」』\n]{2,320})["'’”」』]/gi;
  const quotedDiseaseSeriesDiagnosis=/((?:["'‘“「『][^"'’”」』\n]{2,180}["'’”」』]\s*(?:[,，]\s*)?){1,10})(?:\s*\([^\n)]{0,160}\))?\s*(?:을|를)?\s*진단(?:을)?\s*받/gi;
  const quotedDiseaseSeriesAliasedDiagnosis=/((?:["'‘“「『][^"'’”」』\n]{2,180}["'’”」』]\s*(?:[,，]\s*)?){1,10})\s*(?:을|를)?\s*진단\s*\(\s*이하[^)\n]{0,160}(?:상병|질병)[^)\n]*\)\s*받/gi;
  const aliasedDeathCause=/(?:부검\s*결과\s*)?사인(?:은|이|으로)?\s*["'‘“「『]([^"'’”」』\n]{2,320})["'’”」』]\s*(?:\([^\n)]{0,160}(?:상병|질병)[^\n)]*\))?\s*(?:으로|로)\s*(?:확인|판명)/gi;
  const quotedDeathCause=/(?:(?:직접|선행)\s*)?사인(?:은|이|을|:|：)?\s*["'‘“「『]([^"'’”」』\n]{2,320})["'’”」』]/gi;
  const statedDeathCauseDisposition=/(?:재해근로자|망인|고인)(?:의)?\s*사망원인\s*["'‘“「『]([^"'’”」』\n]{2,320})["'’”」』][^\n]{0,180}?(?:업무상\s*질병|업무상질병)[^\n]{0,80}?(?:인정|불인정)/gi;
  const unquotedDeathCause=/(?:(?:직접|선행)\s*)?사인(?:은|이|을)?\s*[:：]?\s*([가-힣A-Za-z0-9·ㆍ,，()/\-\s]{2,180}?(?:심장정지|심정지|증|(?<![상질발])병|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|난청|뇌졸중|박리|마비|중독|혈전색전증|암|종양|폐렴|감염증|질환))(?:\s*\(\s*추정\s*\))?\s*(?:으?로)?\s*(?:추정|확인|판명|기재|보았|이다|이었다)/gi;
  const unquotedDeathDiagnosis=/(?:(?:직접|선행)\s*)?사인(?:은|이|을)?\s*[:：]?\s*([가-힣A-Za-z0-9·ㆍ,，()/\-\s]{2,180}?(?:심장정지|심정지|증|(?<![상질발])병|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|난청|뇌졸중|박리|마비|중독|혈전색전증|암|종양|폐렴|감염증|질환)(?:\s*\([^()\n]{1,80}\))?)(?:으?로)?\s*진단(?:되었|되었으|됨|되었다)/gi;
  const causalMentalDiseaseSeries=/((?:불안|우울|공황|적응|외상\s*후\s*스트레스)[가-힣A-Za-z ]{0,30}?(?:장애|증)(?:\s*(?:,|및|와|과|나)\s*(?:불안|우울|공황|적응|외상\s*후\s*스트레스)[가-힣A-Za-z ]{0,30}?(?:장애|증)){1,5})\s*등\s*정신적\s*질병을\s*(?:겪|앓)/gi;
  const quotedInjuryDisease=/["'‘“「『]([^"'’”」』\n]{2,320})["'’”」』](?:의)?\s*상병(?:을|이)\s*(?:입고|입었|발병)/gi;
  const quotedAppliedDisease=/["'‘“「『]([^"'’”」』\n]{2,500})["'’”」』](?:\s*\([^\n)]{0,180}\))?[^\n]{0,220}?(?:요양급여|요양)(?:를|을)?\s*(?:신청|청구)/gi;
  const quotedAliasedInjury=/["'‘“「『]([^"'’”」』\n]{2,320})["'’”」』](?:\s*\([^\n)]{0,180}\))?\s*(?:의\s*)?(?:상해|상병)(?:를|을)?\s*(?:입고|입었|입은)/gi;
  const aliasedDiseaseSubset=/(?:이\s*사건|위)\s*상병\s*중\s*([가-힣A-Za-z0-9·ㆍ,，()/\-\s]{2,160}?(?:진폐|심장정지|심정지|증|(?<![상질발])병|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|난청|뇌졸중|박리|마비|중독|암|종양|폐렴|감염증|질환))(?=\s*(?:은|는|이|가|을|를|와|과|및|에|의|,|[.]))/gi;
  const quotedAliasedDiagnosis=/["'‘“「『]([^"'’”」』\n]{2,320})["'’”」』]\s*\(\s*이하\s*["'‘“]?(?:이\s*사건|위)\s*(?:상병|질병|난청)["'’”]?\s*(?:이?라\s*한다|이라고\s*한다|이라\s*함)\s*\)\s*(?:(?:을|를|의)\s*)?진단(?:을)?\s*(?:받|하였다|했다)/gi;
  const aliasedEtcDiagnosis=/([가-힣A-Za-z0-9·ㆍ,，()/\-\s]{2,180}?(?:증|(?<![상질발])병|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|난청|뇌졸중|박리|마비|암|종양|폐렴|감염증|질환))\s*등?\s*\(\s*이하\s*["'‘“]?(?:이\s*사건|위)\s*(?:상병|질병)["'’”]?\s*(?:이?라\s*한다|이라고\s*한다|이라\s*함)\s*\)\s*진단(?:을)?\s*(?:받|하였다|했다)/gi;
  const malformedQuotedAliasedDiagnosis=/["'‘“「『]([^"'’”」』\n]{2,500}?)(?=\s*[,，]?\s*\(\s*이하\s*["'‘’“”]?(?:이\s*사건|위)\s*상병)[^\n]{0,180}?\)\s*["'‘’“”]?\s*의?\s*진단(?:을)?\s*(?:받|하였다|했다)/gi;
  const malformedAliasedApplicationDiagnosis=/(?:병원|의원|의료기관)에서\s*["'‘“「『]([^\n]{2,500}?)(?=\s*\(\s*이하\s*["'‘“]?(?:이\s*사건|위)\s*(?:추가\s*신청\s*)?상병)[^\n]{0,180}?진단(?:을)?\s*받/gi;
  const causalUnquotedDisease=/(?:그로\s*(?:인해|인하여)|업무(?:를|을)?\s*수행하던\s*중)\s*([가-힣A-Za-z0-9·ㆍ,，()/\-\s]{2,240}?(?:증|(?<![상질발])병|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|난청|뇌졸중|박리|마비|암|종양|폐렴|감염증|질환))(?:이|가)\s*(?:발병|발생)(?:하여|하였|했|한)/gi;
  const unquotedDiseaseDisposition=/(?:원고|신청인|청구인)(?:는|은|이|가)?\s*([가-힣A-Za-z0-9○●□◇△▲·ㆍ,，()/\-~∼～\s]{2,500}?(?:증|(?<![상질발])병|병변|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|난청|뇌졸중|박리|마비|암|종양|신생물|림프종|흑색종|골수종|육종|폐렴|감염증|질환))\s*(?:에\s*대한\s*)?(?:요양\s*)?불승인\s*처분/gi;
  const adjudicationTargetDisease=/심판\s*대상은\s*([가-힣A-Za-z0-9○●□◇△▲·ㆍ,，()/\-~∼～\s]{2,500}?(?:증|(?<![상질발])병|병변|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|난청|뇌졸중|박리|마비|암|종양|신생물|림프종|흑색종|골수종|육종|폐렴|감염증|질환))\s*(?:에\s*대한\s*)?(?:요양\s*)?불승인\s*처분/gi;
  const aliasedIncidentDiseaseWithDescriptor=/([가-힣A-Za-z0-9○●□◇△▲·ㆍ,，/\-~∼～\s]{2,260}?(?:증|(?<![상질발])병|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|난청|뇌졸중|박리|암|종양|신생물|림프종|흑색종|골수종|육종|폐렴|감염증|질환)\s*\([^()\n]{1,100}\))["'’”]?[ \t]*\([ \t]*이하[ \t]*["'‘“]?(?:이[ \t]*사건|위)[ \t]*상병["'’”]?[ \t]*(?:이?라[ \t]*한다|이라고[ \t]*한다|이라[ \t]*함)[ \t]*\)[^\n]{0,60}?(?:진단(?:을)?[ \t]*받|(?:의[ \t]*)?진단|발병)/gi;
  const aliasedIncidentDiseaseDiagnosis=/([가-힣A-Za-z0-9○●□◇△▲·ㆍ,，()/\-~∼～\s]{2,320}?(?:증|(?<![상질발])병|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|난청|뇌졸중|박리|암|종양|신생물|림프종|흑색종|골수종|육종|폐렴|감염증|질환))["'’”]?[ \t]*\([ \t]*이하[ \t]*["'‘“]?(?:이[ \t]*사건|위)[ \t]*상병["'’”]?[ \t]*(?:이?라[ \t]*한다|이라[ \t]*함)[ \t]*\)[^\n]{0,60}?(?:(?:의[ \t]*)?진단(?:을)?[ \t]*(?:받)?|발병한[ \t]*것으로[ \t]*진단|(?:이|가)?[ \t]*발병(?:하였|했다|한|하))/gi;
  const aliasedIncidentDiseaseDeath=/([가-힣A-Za-z0-9○●□◇△▲·ㆍ,，()/\-~∼～\s]{2,160}?(?:증|(?<![상질발])병|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|난청|뇌졸중|박리|심장정지|암|종양|폐렴|감염증|질환))[ \t]*\([ \t]*이하[ \t]*["'‘“]?(?:이[ \t]*사건|위)[ \t]*상병["'’”]?[ \t]*(?:이?라[ \t]*한다|이라[ \t]*함)[ \t]*\)[ \t]*(?:으로|로)?[ \t]*사망/gi;
  const timedAliasedIncidentDiseaseDeath=/\d{1,2}:\d{2}\s*경?\s*([가-힣A-Za-z0-9·ㆍ,，()/\- ]{2,120}?(?:증|(?<![상질발])병|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|난청|뇌졸중|박리|심장정지|암|종양|폐렴|감염증|질환))\s*\(\s*이하\s*["'‘“]?(?:이\s*사건|위)\s*상병["'’”]?\s*(?:이?라\s*한다|이라\s*함)\s*\)\s*(?:으로|로)?\s*사망/gi;
  const pneumoconiosisBenefitDisease=/(?:진폐(?:증)?\s*(?:유족|장해)(?:연금|급여)|진폐보험급여(?:부지급)?(?:처분)?|진폐(?:정밀|건강)?진단\s*결과[^\n]{0,80}?진폐병형|진폐심사결과\s*진폐병형|사망과\s*진폐증과의\s*상당인과관계)/gi;
  const diseaseBeforeApprovedCare=/(?:당하여|사고로|재해로|검사\s*결과)\s*([가-힣A-Za-z0-9·ㆍ,，()/\-\s]{2,320}?(?:증|(?<![상질발])병|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|암|종양|신생물|림프종|흑색종|골수종|육종|폐렴|감염증|질환))\s*(?:등의?\s*)?상병(?:이|을)?\s*(?:발병|진단)[^\n]{0,180}?(?:위|해당)\s*상병[^\n]{0,100}?요양(?:을|를)?\s*승인/gi;
  const imagingConfirmedDisease=/(?:영상의학자료|영상자료|영상의학적\s*자료)\s*(?:확인|검토)?\s*결과\s*([가-힣A-Za-z0-9·ㆍ,，()/\-\s]{2,260}?(?:증|(?<![상질발])병|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|난청|청력소실|뇌졸중|박리|마비|암|종양|폐렴|감염증|질환))\s*(?:이|가)\s*확인/gi;
  const unknownCertifiedDeathCause=/사망진단서상\s*사인\s*[:：]?\s*미상/gi;
  for(const section of sections){
    for(const match of section.text.matchAll(additionalDiseaseApplication))add(section,match,match[1]??'','application','high',210);
    for(const match of section.text.matchAll(labeledOnsetApplication))add(section,match,match[1]??'','application','high',207);
    for(const match of section.text.matchAll(orderedAppliedDisease))add(section,match,match[1]??'','application','high',205);
    for(const match of section.text.matchAll(labeledDiagnosedDisease)){const local=section.text.slice(match.index??0,(match.index??0)+match[0].length+300);const priority=/추가\s*상병/.test(local)?209:/(?:최초\s*요양|최초요양|요양급여)[^\n]{0,100}?(?:신청|청구)/.test(local)?206:178;add(section,match,match[1]??'','application','high',priority);}
    for(const match of section.text.matchAll(labeledDiseaseApplication)){const local=match[0];add(section,match,match[1]??'','application','high',/추가\s*상병/.test(local)?203:179);}
    for(const match of section.text.matchAll(quotedDiagnosedApplication))add(section,match,match[1]??'','application','high',185);
    for(const match of section.text.matchAll(quotedNamedDiseaseApplication))add(section,match,match[1]??'','application','high',195);
    for(const match of section.text.matchAll(quotedNamedDiseaseDiagnosis))add(section,match,match[1]??'','diagnosis','high',184);
    for(const match of section.text.matchAll(quotedDirectDiagnosis))add(section,match,match[1]??'','diagnosis','high',184);
    for(const match of section.text.matchAll(quotedAliasedAdditionalDiseaseApplication))add(section,match,match[1]??'','application','high',208);
    for(const match of section.text.matchAll(quotedAppliedDiagnosis))add(section,match,match[1]??'','application','high',185);
    for(const match of section.text.matchAll(approvedDiseaseList))add(section,match,match[1]??'','application','high',190);
    if(section.key==='order')for(const match of section.text.matchAll(applicationOrderLine)){const names=[...match[0].matchAll(/["'‘“「『]([^"'’”」』\n]{2,320})["'’”」』]/g)].map(item=>item[1]?.trim()).filter((name):name is string=>typeof name==='string'&&name.length>0&&!/(?:법|시행령|시행규칙|고시)$/.test(name));if(names.length>0)add(section,match,names.join(', '),'application','high',200);}
    for(const match of section.text.matchAll(quotedApplication))add(section,match,match[1]??'','application','high',section.key==='order'?180:170);
    for(const match of section.text.matchAll(subjectDiseaseDisposition))add(section,match,match[1]??'','application','high',201);
    for(const match of section.text.matchAll(contestedDiseaseDefinition))add(section,match,match[1]??'','application','high',209);
    if(changedApprovalDispute)for(const match of section.text.matchAll(changedApprovalDiseasePair))add(section,match,`${match[1]??''}, ${match[2]??''}`,'application','high',211);
    for(const match of section.text.matchAll(genericLabeledDiagnosis)){const prefix=section.text.slice(Math.max(0,(match.index??0)-50),match.index??0);const disabilityCause=/장해의\s*원인이\s*되는\s*$/.test(prefix);add(section,match,match[1]??'',disabilityCause?'diagnosis':'application','high',disabilityCause?145:section.key==='order'?180:170);}
    for(const match of section.text.matchAll(labeledQuotedDisease))add(section,match,match[1]??'','application','high',section.key==='order'?202:189);
    for(const match of section.text.matchAll(aliasedIncidentDiseaseWithDescriptor))add(section,match,match[1]??'','diagnosis','high',182);
    for(const match of section.text.matchAll(aliasedIncidentDiseaseDiagnosis))add(section,match,match[1]??'','diagnosis','high',181);
    for(const match of section.text.matchAll(aliasedIncidentDiseaseDeath))add(section,match,match[1]??'','diagnosis','high',186);
    for(const match of section.text.matchAll(timedAliasedIncidentDiseaseDeath))add(section,match,match[1]??'','diagnosis','high',187);
    for(const match of section.text.matchAll(pneumoconiosisBenefitDisease))add(section,match,'진폐','application','high',188);
    for(const match of section.text.matchAll(quotedDiseaseSeriesAliasedDiagnosis))add(section,match,String(match[1]??'').replace(/["'‘’“”「」『』]/g,''),'diagnosis','high',191);
    for(const match of section.text.matchAll(quotedDiseaseSeriesDiagnosis))add(section,match,String(match[1]??'').replace(/["'‘’“”「」『』]/g,''),'diagnosis','high',183);
    for(const match of section.text.matchAll(aliasedDeathCause))add(section,match,match[1]??'','diagnosis','high',184);
    for(const match of section.text.matchAll(quotedDeathCause))add(section,match,match[1]??'','diagnosis','high',183);
    for(const match of section.text.matchAll(statedDeathCauseDisposition))add(section,match,match[1]??'','application','high',204);
    for(const match of section.text.matchAll(unquotedDeathCause))add(section,match,match[1]??'','diagnosis','high',182);
    for(const match of section.text.matchAll(unquotedDeathDiagnosis))add(section,match,match[1]??'','diagnosis','high',183);
    for(const match of section.text.matchAll(causalMentalDiseaseSeries))add(section,match,String(match[1]??'').replace(/\s*(?:나|및|와|과)\s*/g,', '),'diagnosis','high',181);
    for(const match of section.text.matchAll(quotedInjuryDisease))add(section,match,match[1]??'','diagnosis','high',184);
    for(const match of section.text.matchAll(quotedAppliedDisease))add(section,match,match[1]??'','application','high',186);
    for(const match of section.text.matchAll(quotedAliasedInjury))add(section,match,match[1]??'','diagnosis','high',185);
    for(const match of section.text.matchAll(aliasedDiseaseSubset))add(section,match,match[1]??'','diagnosis','high',183);
    for(const match of section.text.matchAll(quotedAliasedDiagnosis))add(section,match,match[1]??'','diagnosis','high',185);
    for(const match of section.text.matchAll(aliasedEtcDiagnosis)){const local=section.text.slice(match.index??0,(match.index??0)+match[0].length+240);add(section,match,match[1]??'',/(?:요양급여|요양)[^\n]{0,80}?(?:신청|청구)/.test(local)?'application':'diagnosis','high',/(?:요양급여|요양)[^\n]{0,80}?(?:신청|청구)/.test(local)?196:185);}
    for(const match of section.text.matchAll(malformedQuotedAliasedDiagnosis))add(section,match,match[1]??'','diagnosis','high',193);
    for(const match of section.text.matchAll(malformedAliasedApplicationDiagnosis))add(section,match,match[1]??'','application','high',207);
    for(const match of section.text.matchAll(causalUnquotedDisease))add(section,match,match[1]??'','diagnosis','high',177);
    for(const match of section.text.matchAll(unquotedDiseaseDisposition))add(section,match,match[1]??'','application','high',186);
    for(const match of section.text.matchAll(adjudicationTargetDisease))add(section,match,match[1]??'','application','high',198);
    for(const match of section.text.matchAll(diseaseBeforeApprovedCare))add(section,match,match[1]??'','diagnosis','high',176);
    for(const match of section.text.matchAll(imagingConfirmedDisease))add(section,match,match[1]??'','diagnosis','high',181);
    for(const match of section.text.matchAll(unknownCertifiedDeathCause))add(section,match,'사인미상','diagnosis','high',184);
    const diagnosis=/([가-힣A-Za-z0-9○●□◇△▲·ㆍ,，()/\-~∼～\s]{2,120}?(?:증|(?<![상질발])병|염|증후군|경색증?|출혈|파열|협착증?|탈출증|골절|손상|장애|암|종양|폐렴|감염증|질환))을?\s*(?:진단받|진단하|진단되|진단함)/gi;
    for(const match of section.text.matchAll(diagnosis)){const after=section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+40);if(/^\s*(?:지\s*않|은?\s*적(?:은|이)?\s*없)/.test(after))continue;add(section,match,match[1]??'','diagnosis',section.key==='medical'?'high':'medium',section.key==='application'?155:section.key==='medical'?150:130);}
  }
  const applicationEvidenceStrength=(candidate:Ranked)=>candidate.kind!=='application'?0:(/(?:신청|승인|불승인)\s*상병명|상병명\s*[:：]?\s*["'‘“「『]/.test(candidate.evidence.quote)?4:0)+(/(?:요양급여|요양)[^\n]{0,100}?(?:신청|청구)/.test(candidate.evidence.quote)?2:0)+(/(?:신청|승인|불승인)\s*상병/.test(candidate.evidence.quote)?1:0);
  ranked.sort((a,b)=>b.priority-a.priority||applicationEvidenceStrength(b)-applicationEvidenceStrength(a)||a.name.length-b.name.length);const nonFragmentRanked=ranked.filter(candidate=>!ranked.some(other=>{if(other===candidate||other.evidence.quote!==candidate.evidence.quote||other.name.length<=candidate.name.length||!other.name.endsWith(candidate.name))return false;const prefix=other.name.slice(0,-candidate.name.length);return /^[0-9]/.test(candidate.name)&&/[~∼～-]\s*$/.test(prefix);}));const diseaseCandidateKey=(name:string)=>name.toLocaleLowerCase('ko-KR').replace(/[\s·ㆍ,，/()\-–—~∼～]/g,'');const seenDiseaseCandidates=new Set();const candidates=nonFragmentRanked.map(({priority:_,...candidate})=>candidate).filter(candidate=>{const key=diseaseCandidateKey(candidate.name);if(seenDiseaseCandidates.has(key))return false;seenDiseaseCandidates.add(key);return true;});const primary=candidates[0]??null;
  const explicitKorean=candidates.find(candidate=>candidate.language==='ko')??null;
  const mixedKorean=candidates.map(candidate=>({candidate,name:archiveKoreanDiseaseName(candidate.name)})).find(item=>item.name)??null;
  const korean=explicitKorean??(mixedKorean?{...mixedKorean.candidate,name:mixedKorean.name!}:null);
  return{diseaseName:primary?.name??null,koreanDiseaseName:korean?.name??null,confidence:primary?.confidence??'none',evidence:primary?[primary.evidence]:[],candidates};
}

function rejectedDurationClaim(text:string,index:number,matched:string,durationText:string):boolean{
  const durationOffset=matched.indexOf(durationText);if(durationOffset<0)return false;
  const durationStart=index+durationOffset;
  const prefix=text.slice(Math.max(0,durationStart-220),durationStart);
  const before=text.slice(Math.max(0,index-220),index+durationOffset+durationText.length+120);
  const after=text.slice(index+durationOffset+durationText.length,index+durationOffset+durationText.length+700);
  const afterDurationClaim=`${matched.slice(durationOffset+durationText.length)}${after.slice(0,180)}`;
  const leadingEmploymentClaim=/(?:원고|신청인|청구인)(?:는|은|이|가)?[^\n]{0,100}?(?:근무|재직|종사|경력|기간)[^\n]{0,50}?주장/.test(before.slice(-220));
  const directRejection=/^[^\n]{0,120}?(?:이?라고\s*)?주장(?:하나|하지만|하였으나|했으나|한다)[^\n]{0,520}?(?:받아들이기\s*어렵|인정하기에?\s*(?:어렵|부족)|인정할[^\n]{0,120}?(?:자료|증거)[^\n]{0,50}?(?:없|부족)|확인되지\s*않|배척)/.test(after);
  const claimThenRejection=(/(?:주장|진술)/.test(afterDurationClaim)||leadingEmploymentClaim)&&/^[^\n]{0,620}?(?:받아들이기\s*어렵|인정하기에?\s*(?:어렵|부족)|확인되지\s*않|배척|(?:객관적인\s*)?(?:자료|증거)(?:가|는|도)?\s*(?:없|부족)|알\s*수\s*있는\s*(?:자료|증거)(?:가|는|도)?\s*없)/.test(after);
  const escapedDuration=durationText.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const workloadObservation=new RegExp(`(?:사망|발병|재해|사고|상병|질병)[^\\n]{0,50}(?:전후|전|이전|직전)[^\\n]{0,50}${escapedDuration}[^\\n]{0,80}(?:연장|초과)\\s*근무`).test(`${before.slice(-220)}${matched}${after.slice(0,120)}`);
  const elapsedSinceWork=/(?:노출|업무|작업|근무|재직|종사|퇴사|퇴직)\s*(?:중단|종료)?\s*(?:이후|후)\s*$/.test(prefix)&&/^\s*(?:이|가)?\s*(?:지나|경과)/.test(afterDurationClaim);
  return directRejection||claimThenRejection||workloadObservation||elapsedSinceWork;
}

function archiveEventDateInText(value:string,startDate:string):{date:string;index:number;length:number}|null{
  const eventTerm='(?:재해(?!자)|사고|상병|질병|증상|증세|통증|출혈|마비|이명|발병|진단|확진|양성|사망|자살|목숨을\\s*끊|쓰러|쓰려|다치|넘어|충돌|부상)';
  const eventAction='(?:발생|발병|진단|확진|양성|출혈|사망|자살|목숨을\\s*끊|쓰러|쓰려|다치|넘어|충돌|부상)';
  const healthRecordContext=/(?:일반|특수)?건강\s*검진|검진\s*결과|문진\s*내용|진료\s*기록|의무\s*기록|MRI|CT|영상\s*검사|촬영(?:한|일|일자)?/i;
  const legalRecordContext=/(?:법률\s*제?\s*\d+호|법령|시행령|고시\s*제?\s*\d+호)[^\n]{0,80}?(?:개정|시행|규정)|(?:개정|시행)되기\s*전|(?:대법원|고등법원|지방법원)[^\n]{0,120}?선고[^\n]{0,100}?판결/;
  const proceduralRecord=/(?:요양|휴업|장해|유족|추가\s*상병|추가상병)[^\n]{0,100}?(?:신청|청구|승인|불승인|부지급|처분|결정)|(?:심사|재심사)\s*청구|(?:승인|불승인|부지급)\s*(?:처분|결정)|(?:처분|결정)[^\n]{0,80}?(?:기각|인용)/;
  const proceduralDateTail=/^\s*(?:최초\s*)?(?:요양|휴업|장해|유족|추가\s*상병|추가상병)(?:급여)?[^\n]{0,45}?(?:신청|청구|승인|불승인|부지급|처분|결정)/;
  const directEventAction=/(?:재해|사고)(?:를|가)?\s*(?:당|발생)|(?:상병|질병|증상|증세|출혈)(?:이|가|을|를)?\s*(?:발병|발생|진단)|(?:증상|증세|통증|출혈|마비|이명)(?:이|가|을|를)?[^\n]{0,24}?(?:생기|생겨|나타|발현|호소|느끼|발생)|(?:진단받|확진|양성\s*판정|발병|사망|자살|목숨을\s*끊|쓰러|쓰려|다치|넘어|충돌|부상)/;
  const proceduralBeforeActualEvent=(context:string)=>{const procedureIndex=context.search(proceduralRecord);if(procedureIndex<0)return false;const actualEventIndex=context.search(directEventAction);return actualEventIndex<0||procedureIndex<actualEventIndex;};
  const postEventFollowupDateAt=(index:number)=>/(?:사망|자살|재해|사고|발병|진단)(?:하였|하였다|했|한)?\s*(?:후|이후)[^\n]{0,220}$/.test(value.slice(Math.max(0,index-260),index));
  const nonEventContext=/(?:산업\s*재해(?:보상보험)?|(?:과거\s*)?산재\s*(?:처리|요양|승인|이력)|사고\s*발생\s*시\s*지원|(?:사고|재해)(?:가|는|이)?\s*(?:발생|일어)(?:한|하였|했)?\s*것이\s*아니|(?:업무상\s*)?재해(?:에)?\s*해당하지\s*(?:않|아니)|(?:(?:망인|고인)(?:의)?\s*)?(?:사망|자살)(?:은|이|을|를)?\s*(?:업무상|산업\s*재해|업무와)|(?:다시\s*근무(?:를)?|근무를\s*다시)\s*시작|(?:상병|질병|재해|사고)\s*(?:최초\s*)?(?:발생|발병)?일\s*\d{1,3}\s*(?:일|개월|년)\s*전|(?:일반|특수)?건강\s*검진|검진\s*결과|문진\s*내용|진료\s*기록|의무\s*기록|MRI|CT|영상\s*검사|촬영(?:한|일|일자)?|사고\s*,\s*추출|치주(?:염|병)|치아상실|발치|(?:사고|재해)[^\n]{0,45}(?:처리|현황|건수|보상|접수|통계)|(?:19|20)\d{2}[^\n]{0,45}(?:출입증|신분증|등록|신고|계약)[^\n]{0,65}(?:발급|작성|체결|접수)|(?:19|20)\d{2}[^\n]{0,25}(?:이후|부터)[^\n]{0,70}(?:치료|진료|투약)|(?:휴무|휴가|결근)[^\n]{0,80}(?:발병|재해|사고|상병)|(?:(?:상병|질병|재해|사고)\s*(?:발생|발병)?|발병)\s*당시(?:까지)?|(?:상병|질병|재해|사고)\s*(?:의\s*)?(?:발생|발병)?일(?:까지|전|이전)|(?:상병|질병|재해|사고|발병)\s*(?:발생)?\s*(?:\d{1,3}\s*(?:일|주|개월|년)(?:간)?\s*)?(?:이내|전|이전|직전)|(?:업무|근무)\s*(?:시간|현황|내역))/i;
  const workloadStartDate=new RegExp(`^${dateFragment}\s*(?:경\s*)?(?:부터|[.~∼～-]+)\s*[^\n]{0,180}?(?:(?:상병|질병|재해|사고)(?:의\s*)?(?:발생|발병)?일|(?:진단|확진)일)(?:까지|전|이전)`,'i');
  const employmentStartDate=new RegExp(`^${dateFragment}\s*부터[^\n]{0,120}?(?:입사|채용|근무\s*시작|재취업)`,'i');
  const correctedEvent=[...value.matchAll(new RegExp(`(?:재해일|사고일|발병일)(?:을|은|이|가)?\\s*(${dateFragment})\\s*(?:로\\s*)?정정`,'gi'))].at(-1);const correctedDate=normalizeArchiveDate(correctedEvent?.[1]??'');if(correctedEvent&&correctedDate&&monthsBetween(startDate,correctedDate)!==null)return{date:correctedDate,index:correctedEvent.index??0,length:correctedEvent[0].length};
  const workBoundIncident=new RegExp(`(?:근무|업무|작업)(?:하던|수행하던|담당하던|중이던)\\s*중\\s*(${dateFragment})[^\\n]{0,420}?(?:사고|재해)(?:\\s*\\([^\\n)]{0,180}\\))?(?:를|가)?\\s*(?:당|발생)`,'i').exec(value);const workBoundIncidentDate=normalizeArchiveDate(workBoundIncident?.[1]??'');if(workBoundIncident&&workBoundIncidentDate&&monthsBetween(startDate,workBoundIncidentDate)!==null)return{date:workBoundIncidentDate,index:workBoundIncident.index,length:workBoundIncident[0].length};
  const sameDay=new RegExp(`(?:그날|같은\\s*날|(?:입사|채용)\\s*당일)[^\\n]{0,160}?${eventAction}`,'i').exec(value);
  const sameDayPrefix=sameDay?value.slice(0,sameDay.index):'';
  if(sameDay&&sameDay.index<=240&&!new RegExp(dateFragment,'i').test(sameDayPrefix)&&!new RegExp(spacedOcrDateFragment,'i').test(sameDayPrefix)&&!nonEventContext.test(sameDay[0]))return{date:startDate,index:sameDay.index,length:sameDay[0].length};
  const options:Array<{date:string;index:number;length:number;distance:number;strength:number;context:string}>=[];
  for(const match of value.matchAll(new RegExp(spacedOcrDateFragment,'gi'))){const date=normalizeSpacedOcrArchiveDate(match[0]);const index=match.index??0;const tail=value.slice(index+match[0].length,index+match[0].length+420);const eventMatch=directEventAction.exec(tail);if(!date||monthsBetween(startDate,date)===null||postEventFollowupDateAt(index)||!eventMatch||healthRecordContext.test(tail.slice(0,(eventMatch.index??0)+eventMatch[0].length))||proceduralRecord.test(tail.slice(0,(eventMatch.index??0)+eventMatch[0].length)))continue;const context=value.slice(index,index+match[0].length+(eventMatch.index??0)+eventMatch[0].length);options.push({date,index,length:context.length,distance:eventMatch.index??0,strength:0,context});}
  const datedWorkplacePsychologicalAssessment=new RegExp(`(${dateFragment})[^\\n]{0,120}?(?:사업장\\s*내\\s*)?심리치료실[^\\n]{0,100}?(?:인성|심리)\\s*검사\\s*실시`,'gi');
  for(const match of value.matchAll(datedWorkplacePsychologicalAssessment)){const date=normalizeArchiveDate(match[1]??'');if(date&&monthsBetween(startDate,date)!==null)options.push({date,index:match.index??0,length:match[0].length,distance:0,strength:-2,context:match[0]});}
  const datedSymptomOnset=new RegExp(`(${dateFragment})[^\\n]{0,160}?(?:증상|증세|통증|마비|이명|출혈)(?:이|가|을|를)?[^\\n]{0,30}?(?:느끼|느껴|호소|나타|발현|발생)`,'gi');
  for(const match of value.matchAll(datedSymptomOnset)){const date=normalizeArchiveDate(match[1]??'');if(!date||monthsBetween(startDate,date)===null||healthRecordContext.test(match[0])||proceduralRecord.test(match[0]))continue;options.push({date,index:match.index??0,length:match[0].length,distance:0,strength:-1,context:match[0]});}
  const datedNeurologicalOnset=new RegExp(`(${dateFragment})[^\\n]{0,240}?(?:힘이?\\s*빠지|말이\\s*어눌|말을?\\s*잘\\s*못하|입이\\s*돌아가|걸음이\\s*이상|움직임(?:의)?\\s*제한|의식(?:을)?\\s*잃)`,'gi');
  for(const match of value.matchAll(datedNeurologicalOnset)){const date=normalizeArchiveDate(match[1]??'');if(!date||monthsBetween(startDate,date)===null||healthRecordContext.test(match[0])||proceduralRecord.test(match[0]))continue;options.push({date,index:match.index??0,length:match[0].length,distance:0,strength:-1,context:match[0]});}
  let lineOffset=0;for(const line of value.split('\n')){const fatalIndex=line.search(/사망(?:하였|하였다|했|한|하자|하여|해)(?!\s*(?:원인|진단서))/);if(fatalIndex>=0){const dates=[...line.slice(0,fatalIndex).matchAll(new RegExp(dateFragment,'gi'))];const lastDate=dates.at(-1);const date=normalizeArchiveDate(lastDate?.[0]??'');if(lastDate&&date&&monthsBetween(startDate,date)!==null&&!healthRecordContext.test(line.slice(0,fatalIndex))){const index=lineOffset+(lastDate.index??0);options.push({date,index,length:fatalIndex-(lastDate.index??0)+8,distance:0,strength:-1,context:line.slice(lastDate.index??0,fatalIndex+8)});}}lineOffset+=line.length+1;}
  for(const dateMatch of value.matchAll(new RegExp(dateFragment,'gi'))){
    if(/(?:~|∼|～)\s*$/.test(value.slice(Math.max(0,(dateMatch.index??0)-24),dateMatch.index??0)))continue;
    const index=dateMatch.index??0;if(postEventFollowupDateAt(index))continue;const tail=value.slice(index+dateMatch[0].length,index+dateMatch[0].length+500);const eventMatch=new RegExp(eventTerm,'i').exec(tail);const date=normalizeArchiveDate(dateMatch[0]);const localBefore=value.slice(Math.max(0,index-1200),index);const medicalHistoryDate=/(?:진료|수진|치료)[\s\S]{0,1200}$/i.test(localBefore)&&!/^[^\n]{0,100}?(?:재해|사고(?:를|가)\s*(?:당|발생)|발병|사망|쓰러|쓰려|부상)/.test(tail);
    const dateForward=value.slice(index,index+dateMatch[0].length+220);const lineStart=value.lastIndexOf('\n',Math.max(0,index-1))+1;const lineEndCandidate=value.indexOf('\n',index+dateMatch[0].length);const dateLine=value.slice(lineStart,lineEndCandidate<0?Math.min(value.length,index+dateMatch[0].length+260):lineEndCandidate);if(proceduralDateTail.test(tail)||workloadStartDate.test(dateForward)||employmentStartDate.test(dateForward)||healthRecordContext.test(dateLine)||legalRecordContext.test(dateForward)||legalRecordContext.test(dateLine)||medicalHistoryDate||/^\s*[.]?\s*사고\s*,\s*추출/.test(tail))continue;
    if(eventMatch&&new RegExp(dateFragment,'i').test(tail.slice(0,eventMatch.index??0)))continue;
    if(eventMatch&&/(?:검사|검진|진료|치료|처방)/.test(tail.slice(0,eventMatch.index??0)))continue;
    if(!eventMatch||!date||monthsBetween(startDate,date)===null)continue;const context=value.slice(index,index+dateMatch[0].length+(eventMatch.index??0)+eventMatch[0].length);const trailing=value.slice(index+context.length,index+context.length+60).split(/\n|[.](?:\s|$)/,1)[0]??'';const classificationContext=`${context}${trailing}`;if(/^(?:상병|질병)$/.test(eventMatch[0])&&!directEventAction.test(classificationContext)&&!/(?:재해일|사고일|발병일)/.test(classificationContext))continue;const strength=/(?:발병|발생|진단|확진|양성\s*판정|사망(?:하|했|한|함|일)|자살(?:하|했|한|함|일)|목숨을\s*끊|쓰러|쓰려|다치|넘어|충돌|부상|재해일|사고일|발병일)|(?:증상|통증|마비|이명)[^\n]{0,24}(?:생기|생겨|나타|발현|호소|느끼)/.test(classificationContext)?0:/(?:재해|사고)/.test(context)?1:2;if(!nonEventContext.test(classificationContext)&&!proceduralBeforeActualEvent(`${dateForward}${classificationContext}`))options.push({date,index,length:context.length,distance:eventMatch.index??0,strength,context:classificationContext});
  }
  for(const eventMatch of value.matchAll(new RegExp(eventTerm,'gi'))){
    const index=eventMatch.index??0;const tail=value.slice(index+eventMatch[0].length,index+eventMatch[0].length+100);const dateMatch=new RegExp(dateFragment,'i').exec(tail);const date=normalizeArchiveDate(dateMatch?.[0]??'');
    if(!dateMatch||!date||monthsBetween(startDate,date)===null)continue;const dateIndex=index+eventMatch[0].length+(dateMatch.index??0);if(postEventFollowupDateAt(dateIndex))continue;const afterDate=value.slice(dateIndex+dateMatch[0].length,dateIndex+dateMatch[0].length+220);const dateForward=value.slice(dateIndex,dateIndex+dateMatch[0].length+220);const context=value.slice(index,dateIndex+dateMatch[0].length);const trailing=value.slice(index+context.length,index+context.length+60).split(/\n|[.](?:\s|$)/,1)[0]??'';const classificationContext=`${context}${trailing}`;const lineStart=value.lastIndexOf('\n',Math.max(0,index-1))+1;const lineEndCandidate=value.indexOf('\n',dateIndex+dateMatch[0].length);const candidateLine=value.slice(lineStart,lineEndCandidate<0?Math.min(value.length,dateIndex+dateMatch[0].length+180):lineEndCandidate);if(proceduralDateTail.test(afterDate)||workloadStartDate.test(dateForward)||healthRecordContext.test(candidateLine)||legalRecordContext.test(dateForward)||legalRecordContext.test(candidateLine)||/^(?:상병|질병)$/.test(eventMatch[0])&&!directEventAction.test(classificationContext)&&!/(?:재해일|사고일|발병일)/.test(classificationContext))continue;const strength=/(?:발병|발생|진단|확진|양성\s*판정|사망(?:하|했|한|함|일)|자살(?:하|했|한|함|일)|목숨을\s*끊|쓰러|다치|넘어|충돌|부상|재해일|사고일|발병일)/.test(context)?0:/(?:재해|사고)/.test(context)?1:2;if(!nonEventContext.test(classificationContext)&&!proceduralBeforeActualEvent(`${classificationContext}${dateForward}`))options.push({date,index,length:context.length,distance:dateMatch.index??0,strength,context:classificationContext});
  }
  options.sort((a,b)=>a.strength-b.strength||a.index-b.index||a.distance-b.distance);const distinct=options.find(option=>option.date!==startDate&&option.strength<=1);if(distinct)return distinct;
  return options.find(option=>option.strength<=1&&/^(?:재해일|사고일|발병일)/.test(option.context))??null;
}

function archiveMonthEventDateInText(value:string,startDate:string):{date:string;index:number;length:number}|null{
  const options:Array<{date:string;index:number;length:number}>=[];
  for(const match of value.matchAll(new RegExp(monthDateFragment,'gi'))){
    const index=match.index??0;const afterDate=value.slice(index+match[0].length,index+match[0].length+220);
    if(/^\s*\d{1,2}\s*(?:[.]|일)/.test(afterDate))continue;
    const event=/(?:증상|증세|통증|마비|이명|출혈)(?:이|가|을|를)?[^\n]{0,30}?(?:느끼|느껴|호소|나타|발현|발생)|(?:진단받|진단을\s*받|확진|양성\s*판정|발병|사망|자살|목숨을\s*끊|쓰러|쓰려|다치|넘어|충돌|부상)/.exec(afterDate);
    const normalized=normalizeArchiveDateOrMonth(match[0]);if(!event||!normalized||!normalized.approximateMonth||monthsBetween(startDate,normalized.date)===null)continue;
    const beforeEvent=afterDate.slice(0,event.index??0);if(/(?:검사|검진|진료|치료|처방|요양급여|휴업급여|장해급여|유족급여|추가상병)[^\n]{0,100}$/.test(beforeEvent))continue;
    options.push({date:normalized.date,index,length:match[0].length+(event.index??0)+event[0].length});
  }
  return options.sort((a,b)=>a.index-b.index)[0]??null;
}

function cleanOccupation(value:string):string|null{
  let occupation=value.replace(/^[\s,，·ㆍ○●□◇♤♧-]+/,'').replace(/\s+/g,' ').trim();
  occupation=occupation.replace(/^(?:약\s*)?(?:\d+\s*(?:년|개월|월|주|일)\s*)*(?:동안|간)\s+/,'').trim();
  occupation=occupation.replace(/\s*[(（]\s*(?:4대보험|국민연금|고용보험|산재보험)\s*[)）]\s*$/,'').replace(/\s*[\/·]\s*(?:4대보험|국민연금|고용보험|산재보험)\s*$/,'').trim();
  occupation=occupation.replace(/^.*(?:하면서|하며|하였으므로|하므로|때문에|불구하고|제외하고|비추어|관하여|대하여)\s*[,，]?\s*(?=[가-힣A-Za-z])/,'').trim();
  occupation=occupation.replace(/^(?:대부분의\s*)?(?:기간|이력|경력)(?:을|를|은|는)\s+(?=[가-힣A-Za-z])/,'').trim();
  occupation=occupation.replace(/^(?:주로|주된|단순히|계속|반복적으로|직접)\s+(?=[가-힣A-Za-z])/,'').trim();
  // 뒤에 올 명사가 잘려 접속어만 남은 값은 그 접속어를 떼어야 직무 이름이 된다
  // ('역장 업무 보좌 및 총괄 운영 등의' -> '...총괄 운영').
  occupation=occupation.replace(/\s*(?:등의|및|와|과)$/,'').replace(/\s+의$/,'').trim();
  const maskedEmployerPrefix=/^[^\/]*(?:㈜|\(주\)|주식회사|유한회사|[○●□■△▲◇◆☆★♤♡♧]{2,})[^\/]*\/\s*(.+)$/.exec(occupation);
  if(maskedEmployerPrefix)occupation=maskedEmployerPrefix[1]!.trim();
  if(/^중\s+/.test(occupation)||/(?:업무와의\s*관련성|업무관련성)[^.]{0,100}?(?:지병|자연발생|자연경과)[^.]{0,80}?(?:사료|판단)/.test(occupation)||/(?:진료|치료)(?:를|을)?\s*받(?:았|은|고|음|았다)/.test(occupation)||/근로자로서의\s*지위(?:는|가)?\s*(?:없|인정되지\s*않)/.test(occupation)||/선택[^.]{0,160}?(?:작업도구|비품)[^.]{0,100}?(?:구입|사용)[^.]{0,60}?근로자/.test(occupation))return null;
  occupation=occupation.replace(/^(?:\d+\s*)?년간\s*(?:인턴|수련|연수|교육|실습)(?:으?로\s*근무)?\s*[,，]?\s*(?:이후|후)\s*/,'').trim();
  if(/퀵\s*서비스\s*기사/.test(occupation))occupation='퀵서비스 기사';
  if(/^\([^()]{2,150}\)$/.test(occupation))occupation=occupation.slice(1,-1).trim();
  if(/훈련탄\s*가공작업/.test(occupation))occupation='훈련탄 가공';
  else if(/환경\s*미화원/.test(occupation))occupation='환경미화원';
  else if(/활선\s*배전공/.test(occupation))occupation='활선배전공';
  else if(/(?:훈련소|광업소|탄광)\s*(?:채탄부|선산부|굴진부)$/.test(occupation))occupation=occupation.replace(/^.*(채탄부|선산부|굴진부)$/,'$1');
  const leadingPerformedRole=new RegExp(`^([가-힣A-Za-z· ]{1,40}?${occupationEnding})\\s*으?로서\\s*(?:근무|재직|종사|일)(?:하면서|하며|해\\s*오|해오)`,'i').exec(occupation)?.[1];
  if(leadingPerformedRole)occupation=leadingPerformedRole.trim();
  occupation=occupation.replace(/^.*(?:부담|무리)(?:을|를)?\s*(?:주|가)(?:는|게\s*하는)\s*/,'').replace(/^(?:근무|재직)(?:하면서|할\s*때)\s*/,'');
  if(/(?:쉬지\s*못|과로|스트레스)/.test(occupation)){
    const terminalRole=occupation.split(/\s+/).at(-1)??'';
    if(/(?:작업반장|현장소장|반장|팀장|부장|과장|기사|기능공|작업자|근로자|관리자|책임자)$/.test(terminalRole))occupation=terminalRole;
  }
  if(/(?:원천징수\s*여부|사회보장제도|다른\s*법령)[\s\S]*근로자|업무수행이\s+[^.]{0,80}?근로자|(?:사건\s*사고\s*(?:당일\s*오후|당시)|일부\s*급여를\s*지급받는\s*등)\s*근로자/.test(occupation))return null;
  if(/인테리어\s*공사를\s*수주하지\s*못한\s*경우[^.]{0,50}?근로자/.test(occupation))occupation='인테리어 일용근로자';
  else if(/채탄원\s*,\s*승회원[^.]{0,30}?광산근로자/.test(occupation))occupation='채탄원·승회원(광산근로자)';
  else if(/감전[^.]{0,60}?전기공사의\s*일용근로자/.test(occupation))occupation='전기공사 일용근로자';
  else if(/발주자로[^.]{0,60}?현장의\s*관리자\s*겸\s*일용근로자/.test(occupation))occupation='현장 관리자 겸 일용근로자';
  else if(/파산\s*전\s*회사[^.]{0,100}?업무의\s*책임자/.test(occupation))occupation='체불임금·보증금 정산 업무 책임자';
  else if(/사건\s*사고\s*또는\s*장기간\s*버스\s*운전기사/.test(occupation))occupation='버스 운전기사';
  const embeddedDayRole=(/일용\s+([가-힣A-Za-z· ]{2,24}?(?:기능공|작업자|근로자|기사|공))으?로\s+\d{1,3}일간/.exec(occupation)?.[1]
    ??/([가-힣A-Za-z·]{2,24}?(?:기능공|작업자|근로자|기사|공))으?로\s+\d{1,3}일간/.exec(occupation)?.[1])?.trim();
  if(embeddedDayRole)occupation=embeddedDayRole;
  occupation=occupation
    .replace(/^.*종사하지는\s*않고\s+/,'')
    .replace(/^.*(?:직종\s*)?변환하여\s*수행한\s+/,'')
    .replace(/^.*(?:정신적\s*)?긴장과\s+/,'')
    .replace(/^야간에\s+/,'')
    .replace(/^(?:주야\s*)?(?:\d+\s*)?주일\s*맞교대(?:의)?\s*/,'')
    .replace(/^(?:각|원고\s*회사의|회사의)\s+/,'')
    .replace(/^(?:경우)\s+(?=[가-힣A-Za-z· ]{1,40}(?:기사|기능공|작업자|근로자|관리자|현장소장|소장|반장|팀장)$)/,'')
    .replace(/^(?:동일한|같은)\s+/,'')
    .replace(/^건강에\s*별다른\s*이상\s*없이\s+/,'')
    .replace(/^종전에는\s+/,'')
    .replace(/^위\s*사건의\s*직접\s*당사자가\s*아니었으므로\s+/,'')
    .replace(/^(?:이\s*)?사건\s+(?=(?:식당|현장|회사|사업장|업체))/, '')
    .replace(/^(?:\d{1,2}\s*)?(?:년간|개월간|넘게|년이\s*넘는\s*기간\s*동안|넘는\s*기간\s*동안)\s*/,'')
    .replace(/^(?:소속|을|를)\s+/,'')
    .replace(/^(?:는|은|가|이|에서|서)\s+/,'')
    .replace(/^.*(?:공장|사업장|회사|업체|지점)에(?:서)?\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*(?:대상으로\s*한|종사하는|채용된)\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*소속되어\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*(?:운행|작업|업무|일)하는\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*(?:업무|작업)(?:를|을)?\s*(?:담당|수행)하는\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*?[\d,]{1,8}\s*일\s*동안\s*/,'')
    .replace(/^일\s*동안\s*/,'')
    .replace(/^(?:세\s*남성으로|(?:약\s*)?년\s*이상)\s*/,'')
    .split(/[○●※]/,1)[0]!
    .replace(/[.]\s*(?:(?:[A-Z]|○)+[^\s]{0,20}(?:은|는|가|이)|(?:원고|신청인|청구인|재해자|망인)(?:은|는|가|이)?)[\s\S]*$/,'')
    .replace(/(?:○|●|※|(?:[가나다라마바사아자차카타파하]|\d+)[.)])[-\s]*(?:근무|근로|세부\s*업무|휴게|임금|입사|채용|휴무|작업장소|작업내용|과거\s*직력|재해|상병|청구인|사업주|소속부서|기간별|치료|건강)[\s\S]*$/,'')
    .replace(/[-–—]\s*(?:근무|근로|재해|상병|급여|임금|작업|소속|계약기간|청구인|사업주|현재)[\s\S]*$/,'')
    .replace(/^.*(?:라|라고)\s*한다[.)”'’]*\)?에\s*/,'')
    .replace(/^.*\s소속\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*(?:현장|사업장|회사|업체|지점|조선소|제조업)에서\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*(?:현장|사업장|회사|업체|공장|조선소)\s*내\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^[^,\n]{1,40}에서\s+(?=.{1,35}(?:업무|작업)$)/,'')
    .replace(/^.*현장에\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^(?:에|에서)\s*/,'')
    .replace(/^(?:퇴직\s*시까지\s*)?(?:약\s*)?\d{1,2}\s*년(?:\s*\d{1,2}\s*개월)?\s*(?:동안|간)\s*/,'')
    .replace(/(?:으?로)\s*(?:입사|근무|일해|재직|성실|주\s*\d|하루\s*\d)[\s\S]*$/,'')
    .replace(/으?로서의\s*(?:업무|작업)$/,'')
    .replace(/(?:에서|으?로|으?로서)$/,'')
    .replace(/^["'‘’“”]+|["'‘’“”]+$/g,'')
    .replace(/,\s*(?=\d{1,2}:|\d{4}|주\s*\d|경력|근무|노출|재해|상병)[\s\S]*$/,'')
    .replace(/((?:간호사|치료사|복지사|보육교사|기사|기능공|작업자|종사자|책임자|관리자|감리원|운전원|조립원|정비원|수거원|판매원|요양보호사|반장|요원|직|부|공))다[.]\s[\s\S]*$/,'$1')
    .replace(/[,.，;。(]+$/,'').replace(/^[:：의]\s*/,'').trim().slice(0,160);
  const performedWork=/(?:입사하여\s+)?(?:[^,\n]{0,50}?에서\s+)?([^,\n]{2,55}?(?:업무|작업))\s*(?:등)?(?:을|를)?\s*(?:수행|담당)한\s*근로자$/i.exec(occupation)?.[1];
  const doingWork=/([^,\n]{2,55}?(?:업무|작업))\s*(?:등)?(?:을|를)?\s*하는\s*근로자$/i.exec(occupation)?.[1];
  const assignedWork=/([^,\n]{2,55}?(?:업무|작업))\s*담당\s*근로자$/i.exec(occupation)?.[1];
  if(performedWork||doingWork||assignedWork)occupation=String(performedWork??doingWork??assignedWork).trim();
  occupation=occupation
    .replace(/^(?:각|원고\s*회사의|회사의)\s+/,'')
    .replace(/^(?:년이\s*넘는|넘는)\s*기간\s*동안\s*/,'')
    .replace(/^(?:불안정한\s*자세로\s*)?(?:어깨|허리|무릎|경추|요추|경추부|요추부|신체)(?:\s*부위)?에?\s*(?:부담|무리)(?:가|이)?\s*(?:되는|가는)\s+/,'')
    .replace(/^.*(?:원고|신청인|청구인|망인)(?:는|은|가|이)\s+/,'')
    .replace(/^.*입사하여\s+/,'')
    .replace(/^입사한\s*이래\s+/,'')
    .replace(/^.*취업한\s*(?:이후|후)\s+/,'')
    .replace(/^.*파견되어\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*(?:고용|채용)되어\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^(?:원고|신청인|청구인|재해자|피재자|망인)의\s+/,'')
    .replace(/^(?:부터|까지|현재까지)\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^(?:\d{4}\s*년\s*)?경?까지는?\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*(?:사고|재해|상병)\s*발생\s*시?까지는?\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*조건으로\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*(?:여건|상황)에\s*따라\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^위\s*소외\s*\d+의\s+/,'')
    .replace(/^.*(?:기업|공업사|음식점)에서\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^사업주인\s+[^\s]+에게\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^소외\s*\d+와\s*함께\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^상세주소생략에서\s+/,'')
    .replace(/^.*원고가\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*팀에\s*소속된\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*(?:교대근무를|업무를|작업을)\s*하는\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^.*사실상\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^게\s+/,'')
    .replace(/^해당\s*현장의\s+/,'현장 ')
    .replace(/^위\s*사건의\s*직접\s*당사자가\s*아니었으므로\s+/,'')
    .replace(/^식당의\s+주방책임자$/,'식당 주방책임자')
    .replace(/^(?:장기간|오랜\s*기간)\s+/,'')
    .replace(/^(?:등의|등)\s+/,'')
    .replace(/^(?:근)?로를\s*제공하며\s+/,'')
    .replace(/^승회원\s*등의\s*광산근로자$/,'승회원(광산근로자)')
    .replace(/^(?:개월|년|여년)\s*(?:이상|동안|간은|간)?\s*/,'')
    .replace(/^근로자로\s+(?=[가-힣A-Za-z])/,'')
    .replace(/^소속(?:으로|의)\s+/,'')
    .replace(/^(?:건설|공사)\s+건설의\s+/,'건설 ')
    .replace(/^(건설|공사)의\s+/,'$1 ')
    .replace(/^(?:건설)?공사의\s+(?=현장)/,'')
    .replace(/(라인|팀|부서|코너)에서\s+(?=[가-힣A-Za-z])/,'$1 ')
    .replace(/회사중간관리자/g,'중간관리자')
    .trim();
  if(/^현장반장\s*내지\s*책임자$/.test(occupation))occupation='현장반장·책임자';
  if(/^다시\s+방수시공작업자로\s+작업반장$/.test(occupation))occupation='방수시공 작업반장';
  if(/전\s*회사가\s*사용한\s*건물[^.]{0,100}?보증금\s*정산문제[^.]{0,80}?업무의\s*책임자/.test(occupation))occupation='체불임금·보증금 정산 업무 책임자';
  if(/전기공사[^.]{0,80}?일용직?\s*근로자/.test(occupation))occupation='전기공사 일용직 근로자';
  else if(/(?:형틀|거푸집)[^.]{0,30}?목공[^.]{0,30}?근로자/.test(occupation))occupation='형틀·목공 근로자';
  else if(/배관사?[^.]{0,30}?일용\s*근로자/.test(occupation))occupation='배관 일용근로자';
  else if(/일용\s*근로자로\s*형틀목공/.test(occupation))occupation='형틀목공 일용근로자';
  else if(/취부[·ㆍ\s및]*용접[^.]{0,20}?근로자/.test(occupation))occupation='취부·용접 근로자';
  else if(/공사를\s*위하여\s*근로계약을\s*체결한\s*일용근로자/.test(occupation))occupation='공사 일용근로자';
  occupation=occupation.replace(/부서의\s*근로자$/,'부서 근로자');
  if(/직원을\s*내보내야\s*하는\s*관리자$/.test(occupation))occupation='관리자';
  else if(/프로젝트\s*팀의\s*책임자$/.test(occupation))occupation='프로젝트 팀 책임자';
  else if(/보조감리원$/.test(occupation))occupation='보조감리원';
  else if(/형틀목공$/.test(occupation))occupation='형틀목공';
  else if(/기전기사$/.test(occupation))occupation='기전기사';
  else if(/(?:공용주차장\s*)?주차\s*관리요원$/.test(occupation))occupation='주차 관리요원';
  else if(/콜센터\s*상담원$/.test(occupation))occupation='콜센터 상담원';
  else if(/(?:특별한\s*전문직종은\s*)?없고\s*여러\s*작업의\s*보조작업자$/.test(occupation))occupation='건설작업 보조작업자';
  occupation=occupation.replace(/^(?:이\s*)?사건\s+(?:재해|사고|상병)\s*(?:당시|전까지)\s+/,'').replace(/^(?:이\s*)?사건\s+(?=(?:공사|공장|식당|현장|회사|사업장|업체))/,'').replace(/^기간\s*동안\s+/,'').replace(/^경우\s+(?=[가-힣A-Za-z· ]{1,50}(?:기사|기능공|작업자|근로자|관리자|현장소장|소장|반장|팀장)$)/,'').replace(/^(?:동일한|같은)\s+/,'').replace(/^(?:도\s+)?가장\s+(?:위험한|힘든)\s+/,'').replace(/^팀\s+팀장$/,'팀장').replace(/^.*광업소에서\s*(채탄|굴진)$/,'$1').replace(/^형(?:들|특)목공$/,'형틀목공').replace(/((?:조립|용접|도장|채탄|굴진|정비|배달|배송|청소|미화|가공|운전))\s*업무$/,'$1').replace(/^택시\s*운전$/,'택시운전기사').replace(/\s+/g,' ').trim();
  occupation=occupation.replace(/^입사\s*후\s+/,'');
  occupation=occupation.replace(/^근로자인\s+/,'');
  occupation=occupation.replace(/^(?:심의\s*회의|회의)에\s*참석하여\s+/, '');
  const activityWorker=/^(.{2,50}?(?:업무|작업))을\s*하던\s*근로자$/.exec(occupation)?.[1];if(activityWorker)occupation=activityWorker.trim();
  const workplaceRole=new RegExp(`^.*(?:회사|사업장|공장|광업소|탄광|공사현장|현장|복지관|센터|아파트|식당|병원|사무실|산업|건설|개발|교통|관광|부|팀|라인)(?:\\s*등(?:지)?)?에서\\s*([가-힣A-Za-z·, ]{0,40}?${occupationEnding})$`,'i').exec(occupation);
  if(workplaceRole)occupation=String(workplaceRole[1]).trim();
  const possessiveWorkplaceRole=new RegExp(`^.*(?:아파트|병원|회사|사업장|공장|센터|복지관)의\\s*([가-힣A-Za-z·, ]{0,40}?${occupationEnding})$`,'i').exec(occupation);if(possessiveWorkplaceRole)occupation=String(possessiveWorkplaceRole[1]).trim();
  const roleAsWork=new RegExp(`^(.+?${occupationEnding})\\s*업무$`,'i').exec(occupation)?.[1];if(roleAsWork)occupation=roleAsWork.trim();
  const nestedLabel=[...occupation.matchAll(/(?:직\s*종|직\s*책|담당\s*업무)\s*[:：]\s*/gi)].at(-1);
  if(nestedLabel)occupation=occupation.slice((nestedLabel.index??0)+nestedLabel[0].length).replace(/[.;。(]+$/,'').trim();
  if(/^(?:위와\s*같은|(?:연속적으로\s*)?일상적인\s*업무|책임\s*및\s*작업|(?:유해한|위험한)\s*작업|자세로\s*(?:장시간의\s*)?(?:업무|작업)|증인은\s|직장동료인\s|주로\s*소외\s*\d+의\s|kg의\s*자재)|(?:위|아래|다음)와\s*같은\s*(?:내용의\s*)?(?:업무|작업)|(?:허리|어깨|무릎|경추|요추|경추부|요추부|신체)(?:\s*부위)?에?\s*(?:부담|무리)(?:가|이)?\s*(?:되는|가는)\s*(?:업무|작업)|수행한\s*분으로\s*작업|\d+\s*kg의\s*자재|소외\s*회사가\s*관리자|근무한\s+[^\n]{1,80}?의\s*경우$/.test(occupation))return null;
  if(/^근무한$/.test(occupation))return null;
  if(occupation.length<2||/^(?:(?:및|또는)\s*[○●□◇△▲☆♤♡♧]+|(?:(?:이\s*사건|위|동종|동일|해당|일부|실제|주된)\s*)?(?:업무|작업|공사|근무|노무)|(?:어깨|허리|무릎|신체)\s*부담\s*작업|미상|해당없음|없음.*|이상.*|이하.*|미만.*|가량.*|사업주|일용직|상용직|정규직|계약직|기산한다|종사는\s*불가하고|기간\s*동안|원료|입원(?:하고|가료|치료(?:를)?)?|(?:입원|통원)\s*치료(?:를)?|(?:안정|통원)\s*가료|(?:소속(?:의)?\s*)?(?:잠시\s*)?(?:일용직?\s*)?근로자|상용\s*(?:직\s*)?근로자|정규\s*(?:직\s*)?근로자|계약직)$/i.test(occupation)||/^\d+\s*(?:년|개월|월|주|일|시간|분|초|회|차|명|번|째|kg|톤|미터|퍼센트|%)/.test(occupation)||/^\d{3,}/.test(occupation)||/^\d+\s*(?:은|는|이|가|을|를|의|와|과|에|에서)(?:\s|$)/.test(occupation)||/^\d+\s*(?:dB|db|㏈|데시벨|등급)/.test(occupation)||/^\d{1,4}\s*[.,]/.test(occupation)||/^[([{)\]}]/.test(occupation))return null;
  const gradeCore=occupation.replace(/[(（][^)）]*[)）]/g,'').replace(/(?:상용|정규직|비정규직|일용|계약직|기간제|무기계약직)/g,'').replace(/[\s·ㆍ,，/]+/g,'');
  if(/^\d{1,2}(?:급|호봉|직급)$/.test(gradeCore))return null;
  if(/^(?:수행한|담당한|종사한|해온|하는|한)\s*(?:업무|작업|일)$/.test(occupation))return null;
  if(/(?:하여\s*왔고|하였고|되었고|바와\s*같이|사정이\s*있어|거친\s*후|이외에|다르게|와\s*달리)/.test(occupation))return null;
  if(/^(?:경\s*)?[가-힣A-Za-z○· ]{2,40}에서\s*(?:일반\s*)?근로자$/.test(occupation)||/^(?:근로자로서\s*)?(?:직접|일반|해당)\s*작업$/.test(occupation))return null;
  if(/(?:근로기준법상|산재보험법상|직원으로\s*일하고|회사의\s*업무를\s*수행하는\s*과정|기본급을\s*받는|유일한\s*근로자|사업주.*근로자)/.test(occupation))return null;
  if(/근로자/.test(occupation)){
    const occupationalSignal=/(?:건설|공사|현장|생산|제조|조립|가공|배관|배달|배송|운전|조종|불도저|로더|중장비|전기|목공|형틀|철근|주방|조리|청소|미화|광산|탄광|채탄|굴진|하역|창고|자재|기술|영업|경비|화물|통신|설비|도색|페인트|정육|프로그래머|주물|알루미늄|식당|요양|간호|상담|택배|염색|주류|창호|판넬|기계|자동차|정비|관리|연구|사무|총무|회계|세무|교육|환경|용접|취부|미장|방수|석재|공업사|철강)/.test(occupation);
    if(!occupationalSignal||/^(?:고용된|소속된|입사한|근무하던|근무하는|근무한|동료|기업의|업체의|사업장의|주식회사의?|소외\s*회사의?|하수급업체의|하청업체의|순전히|여전히|실질적인|일부\s*급여|해\s+|서근로자|kg의|만\s*고용된|임금을\s*목적으로|이\s*사건\s*처분\s*당시)/.test(occupation))return null;
    if(/^[^\s]+의\s*근로자$/.test(occupation)&&!/(?:공장|광산|현장)의\s*근로자$/.test(occupation))return null;
  }
  if(occupation.endsWith(')')&&!occupation.includes('('))occupation=occupation.replace(/\)+$/,'').trim();
  if(/(?:미만이고|이상이고|이후|이전|등에서|공간\s*내|직력|경력|근무기간|노출기간|재직기간|사업자등록|킬로그램|중량물을\s*반복적으로\s*작업|(?:먼지|분진|소음)?\s*발생\s*환경에서\s*작업|(?:상당히\s*)?무거운[^\n]{0,35}작업|족장[^\n]{0,35}작업|비좁은[^\n]{0,45}작업|부자연스러운[^\n]{0,35}작업|인정되지|판단된다|판단됨|계속되는\s*경우|그\s*근로자|같은\s*사업|같은\s*직종|발병\s*전|작업환경|업무를\s*교대|업무를\s*수행하면서|근무한\s*사실|근로자로\s*하루|성실하게|참여한\s*근로자|\d{1,2}:\d{2}\s*경|\s일대$|^당시\s|퇴원한\s*후|퇴사하자|병원에서[^\n]{0,50}?(?:입원|통원|치료)|병원에서\s*퇴원|회사$|사업장$|파트$|부서$|팀$|원고|신청인|청구인|피재자|망인|재해|상병(?!리사)|소음측정|건강검진|평가결과|업무관련성|소견서|치료\s*요함|정규직|고정\s*주간|출퇴근(?![^\n]{0,12}(?:버스|차량|승합|셔틀|봉고|운전|운행|기사))|특례평균임금|법\s*시행|하는\s*업무)/.test(occupation))return null;
  occupation=occupation.replace(/^[\s,，·ㆍ:：;]+/,'').replace(/\s*\d+\)\s*$/,'').replace(/[.。]\s*[가나다라마바사아자차카타파하]\s*$/,'').trim();
  return occupation||null;
}

function cleanExplicitOccupation(value:string):string|null{
  let raw=String(value??'').replace(/\s+/g,' ').trim().replace(/^\(\s*(?:\d{2,4}|[○●□◇☆♡♧♤△]{2,}|명단\s*다수\s*생략|사업명\s*생략|이하\s*주소\s*생략|기타\s*개인정보\s*생략)\s*\)\s*/, '').replace(/^등\s+(?=[가-힣A-Za-z0-9])/, '').replace(/\s*\d+\)\s*$/,'');
  if(/선관원으로\s*입사하여[^.\n]{0,80}?권양기\s*운전원[^.\n]{0,80}?전기수리원[^.\n]{0,80}?채탄부[^.\n]{0,80}?기계수리원/.test(raw))return'선관원·권양기 운전원·전기수리원·채탄부·기계수리원';
  // Disease-decision tables often describe the performed work instead of a
  // conventional job title. Keep these as concise, searchable occupations;
  // the original labeled sentence is still retained as evidence.
  if(/일용\s*근로(?:자)?\s*[/·]\s*(?:조공|잡부)/.test(raw))return'일용근로자·조공';
  if(/사료\s*배합\s*관련/.test(raw))return'사료배합';
  if(/육류\s*도소매\s*\(\s*저장\s*,\s*보관\s*,\s*판매\s*\)/.test(raw))return'육류 도소매·저장·보관·판매';
  if(/공장\s*및\s*기숙사의\s*마련[^.]{0,100}?기숙사\s*관리[^.]{0,140}?전자제품\s*폐기물의\s*수집[^.]{0,120}?분리/.test(raw))return'공장·기숙사 관리·전자제품 폐기물 수집·분리';
  if(/냉장고\s*사업부\s*PM\s*(?:업무)?/i.test(raw))return'냉장고 사업부 PM';
  if(/크러셔(?:운주)?\s*운전원\s*및\s*수리|크러셔\s*(?:보조\s*)?운전[^.]{0,120}?수리/.test(raw))return'크러셔 운전·수리';
  raw=raw
    .replace(/^(?:(?:상용|정규직|비정규직|일용|계약직|기간제|무기계약직)\s*[·ㆍ/]\s*)+/,'')
    .replace(/\s*[(（]\s*(?:상용|정규직|비정규직|일용|계약직|기간제|무기계약직)(?:\s*[·ㆍ/,，]\s*(?:상용|정규직|비정규직|일용|계약직|기간제|무기계약직))*\s*[)）]\s*$/,'')
    .replace(/(?:\s*[·ㆍ/]\s*(?:상용|정규직|비정규직|일용|계약직|기간제|무기계약직))+$/,'')
    .replace(/\s*[,，]\s*(?:상용|정규직|비정규직|일용|계약직|기간제|무기계약직)$/,'')
    .replace(/^\(\s*([가-힣A-Za-z]+)\s*\)\s*([가-힣A-Za-z]+)$/,'$1 $2')
    .replace(/\s*-\s*경력증명서$/,'')
    .replace(/\s*[,，]\s*-\s*(?:노동보험|고용보험|산재보험)[\s\S]*$/,'')
    .replace(/^(?:(?:㈜|주식회사)\s*○+|○+\s*(?:\(주\)|주식회사)\s*○*)\s*/, '')
    .replace(/\s+[가나다라마바사아자차카타파하][.]\s*(?:업무|작업|근무|재직|직업력|신체부담)[\s\S]*$/,'')
    .trim();
  if(/^(?:및|와|과)\s+/.test(raw))return null;
  if(/^퀵\s*서비스\s*기사$/i.test(raw))return'퀵서비스 기사';
  if(/코크스\s*오븐[^.]{0,100}?장입[^.]{0,100}?코크스[^.]{0,80}?압출/.test(raw))return'코크스 오븐 석탄 장입·코크스 압출';
  if(/기술영업팀[^.]{0,40}?상무[^.]{0,80}?시운전[^.]{0,40}?A\s*\/\s*S[^.]{0,40}?교육/i.test(raw))return'기술영업팀 상무·시운전·A/S·교육';
  if(/상황실\s*업무\s*총괄/.test(raw))return'상황실 운영·업무 총괄';
  if(/(?:사업명\s*생략[^.]{0,30}?)?개발\s*및\s*생산/.test(raw))return'개발·생산';
  if(/온라인\s*판매팀[^.]{0,100}?물품\s*운반\s*및\s*포장/.test(raw))return'온라인 판매·물품 운반·포장';
  if(/현장\s*측량\s*및\s*감독\s*업무[^.]{0,30}?반장/.test(raw))return'현장 측량·감독 반장';
  if(/4면\s*\(\s*종합면\s*\)[^.]{0,100}?(?:간지|특집)[^.]{0,50}?(?:편집|폅집)/.test(raw))return'신문 지면·특집 편집';
  if(/약국\s*조제실\s*테크니션팀/.test(raw))return'약국 조제실 테크니션';
  if(/인쇄기계[^.]{0,100}?라벨지\s*제작[^.]{0,120}?발주처\s*관리/.test(raw))return'라벨지 제작·인쇄기계·발주처 관리';
  if(/공공지원업무[^.]{0,160}?빨래[^.]{0,120}?화장실\s*청소[^.]{0,120}?계단\s*청소/.test(raw))return'공공지원·세탁·화장실·계단 청소';
  if(/제본\s*의뢰[^.]{0,100}?재단기[^.]{0,100}?접지기[^.]{0,100}?중철기/.test(raw))return'인쇄물 재단·접지·중철 제본';
  if(/연구소장직[^.]{0,100}?디자인연구소\s*업무를?\s*총괄/.test(raw))return'디자인연구소장·업무 총괄';
  if(/무진동\s*인발기[^.]{0,160}?영업관리[^.]{0,80}?건설기계\s*장비관리/.test(raw))return'건설기계 영업·장비관리';
  if(/폐수[^.]{0,100}?약품처리[^.]{0,100}?폐슬러지\s*관리[^.]{0,100}?기계(?:를)?\s*관리\s*조정/.test(raw))return'폐수 약품처리·슬러지·기계관리';
  if(/철강영업팀/.test(raw))return'철강 영업';
  if(/빌딩\s*주차팀/.test(raw))return'빌딩 주차관리';
  if(/후가공팀\s*코팅파트/.test(raw))return'후가공 코팅';
  if(/건설\s*단순\s*노무/.test(raw))return'건설 단순노무';
  if(/공사부\s*차장[^.]{0,100}?금속구조물\s*제작[·ㆍ\s및]*설치[^.]{0,120}?기계\s*설비\s*설치[^.]{0,80}?총괄/.test(raw))return'금속구조물·기계설비 공사 총괄 차장';
  if(/접속팀[^.]{0,80}?광케이블\s*접속[^.]{0,80}?단자함\s*취합/.test(raw))return'광케이블 접속·단자함 취합';
  if(/^3D\s*프린팅\s*축소모형/i.test(raw))return'3D 프린팅 축소모형 제작';
  if(/^장애인\s*근로자\s*지원/.test(raw))return'장애인 근로지원';
  if(/인쇄\s*및\s*사진현상\s*관련\s*기계조작원/.test(raw))return'인쇄·사진현상 기계조작원(소부)';
  if(/폐섬유\s*집하장의\s*폐기물을?\s*집게크레인을?\s*이용하여\s*소각로에\s*투입/.test(raw))return'집게크레인 폐기물 소각로 투입·작업장 청소';
  if(/검침과\s*사무\s*업무를?\s*병행[\s\S]{0,100}?사무\s*업무만\s*전담[\s\S]{0,100}?사업소\s*운영\s*및\s*관리/.test(raw))return'전기 검침·사무·사업소 운영관리';
  if(/통신\s*선로\s*유지보수[\s\S]{0,100}?광케이블\s*접속[\s\S]{0,100}?통신선로\s*이전/.test(raw))return'통신선로 유지보수·광케이블 접속·이전';
  if(/체납자\s*실태조사[\s\S]{0,80}?코로나\s*19\s*대응지원/.test(raw))return'체납자 실태조사·코로나19 대응지원';
  if(/제품\s*렌탈\s*및\s*판매[\s\S]{0,120}?점검\s*및\s*필터\s*교체/.test(raw))return'제품 렌탈·판매·점검·필터 교체';
  if(/홍보물제작업체\s*사업주[\s\S]{0,120}?홍보물\s*제작\s*및\s*광고[\s\S]{0,160}?시설물\s*설치[\s\S]{0,100}?유지보수[\s\S]{0,100}?영업/.test(raw))return'홍보물 제작·광고·기획·시설물 설치·유지보수·영업';
  if(/농산물\s*하역/.test(raw))return'농산물 하역';
  if(/행정\s*및\s*경영지원\s*관리자[\s\S]{0,80}?지점장/.test(raw))return'행정·경영지원 관리자·지점장';
  if(/의류판매직으로[\s\S]{0,100}?고객을?\s*응대[\s\S]{0,100}?물품을?\s*판매/.test(raw))return'의류판매·고객응대';
  if(/컬쳐콘텐츠부서장으로[\s\S]{0,100}?행사\s*유치[\s\S]{0,100}?홍보물\s*제작[\s\S]{0,100}?행사\s*기획/.test(raw))return'컬쳐콘텐츠부 행사유치·홍보물·행사기획';
  if(/인터넷\s*,\s*TV\s*,\s*CCTV[\s\S]{0,100}?상품\s*영업[\s\S]{0,100}?고객\s*관리[\s\S]{0,80}?VOC\s*처리/i.test(raw))return'인터넷·TV·CCTV 영업·고객관리·VOC 처리';
  if(/사출물\s*생산[\s\S]{0,120}?금형관리[\s\S]{0,80}?수리\s*및\s*유지보수/.test(raw))return'사출물 생산·금형 관리·수리·유지보수';
  if(/^전기공\s*일용직\s*업무$/.test(raw))return'전기공 일용근로자';
  if(/영업기획팀\s*과장[\s\S]{0,100}?영업팀\s*과장/.test(raw))return'영업기획·영업팀 과장';
  if(/양식장[^.]{0,100}?해산물\s*출하[^.]{0,100}?채롱망/.test(raw))return'양식장 해산물 출하·채롱망 정리';
  if(/현장관리직[^.]{0,180}?자재\s*및\s*장비수급[^.]{0,180}?노무[·ㆍ,\s]*안전[·ㆍ,\s]*회계[·ㆍ,\s]*인사[·ㆍ,\s]*경리/.test(raw))return'공사현장 자재·인력·노무·안전·회계 관리';
  if(/25톤\s*카고\s*크레인\s*운전[^.]{0,80}?사료\s*납품/.test(raw))return'25톤 카고크레인 운전·사료 납품';
  if(/상품주문\s*결재[^.]{0,120}?배달보조[^.]{0,100}?상품검수[^.]{0,100}?매장관리/.test(raw))return'마트 점장·상품주문·배달·검수·매장관리';
  if(/나라장터\s*입찰[^.]{0,180}?하청회사\s*작업\s*검토[^.]{0,140}?납품관리[^.]{0,160}?봉제공장\s*작업\s*인력관리/.test(raw))return'입찰·납품·하청작업·봉제공장 인력관리';
  if(/매장\s*상품진열/.test(raw))return'매장 상품진열';
  if(/신규\s*공사현장[^.]{0,120}?계약[^.]{0,100}?판매\s*후\s*수금[^.]{0,140}?현장\s*관리/.test(raw))return'건설자재 영업·수금·현장관리';
  if(/제관업무[^.]{0,100}?현장공정관리[^.]{0,100}?협력사/.test(raw))return'제관·현장공정·협력사 관리';
  if(/하자리스트[^.]{0,120}?하자보수\s*처리[^.]{0,120}?완료여부를?\s*보고/.test(raw))return'아파트 하자보수·완료보고';
  if(/모든\s*공정[^.]{0,100}?센서\s*점검[^.]{0,100}?(?:청소|정비)[^.]{0,100}?(?:해체|설치)/.test(raw))return'산업설비 센서 점검·청소·정비·설치';
  if(/부원료\s*차량[^.]{0,100}?합금철\s*샘플링[^.]{0,100}?시험/.test(raw))return'합금철 샘플링·시험';
  if(/5\s*톤\s*집게차\s*운전/.test(raw))return'5톤 집게차 운전';
  if(/도매시장[^.]{0,100}?야채류\s*상하차[^.]{0,60}?운송/.test(raw))return'야채류 상하차·운송';
  if(/25\s*톤\s*트럭\s*정비/.test(raw))return'25톤 트럭 정비';
  if(/(?:사업명\s*생략[^.]{0,30}?)?완성검사/.test(raw))return'완성검사';
  if(/2개\s*부문\s*총괄[^.]{0,80}?1개\s*팀\s*팀장/.test(raw))return'부문 총괄·팀장';
  if(/현장\s*석공일/.test(raw))return'현장 석공';
  if(/관내\s*도로유지\s*보수공사/.test(raw))return'도로유지·보수공사';
  if(/상차\s*(?:&rarr;|→|->)\s*운전\s*(?:&rarr;|→|->)\s*[^\s]{0,20}하차/.test(raw))return'상차·운전·하차';
  if(/발전소[^.]{0,80}?보온재[^.]{0,80}?철판\s*보수\s*및\s*교체/.test(raw))return'발전소 보온재·철판 보수 및 교체';
  if(/종사자\s*\(\s*카메라\s*\)/.test(raw))return'카메라 종사자';
  if(/\(\s*스토브\s*\)\s*조리/.test(raw))return'스토브 조리';
  if(/김밥을?\s*절단/.test(raw))return'김밥 절단';
  if(/일반\s*및\s*등기\s*우편물[^.]{0,40}?배송/.test(raw))return'일반·등기 우편물 배송';
  if(/항공등화시설\s*유지[^.]{0,20}?관리/.test(raw))return'항공등화시설 유지관리';
  if(/자재창고\s*출입[^.]{0,100}?건물보안관리[^.]{0,180}?자재(?:입고|출고)[^.]{0,180}?자재수불부/.test(raw))return'자재창고 보안·입출고·수불 관리';
  if(/출하검사부서[^.]{0,80}?현미경[^.]{0,80}?제품을?\s*검사[^.]{0,80}?성적서/.test(raw))return'현미경 제품검사·성적서 입력';
  if(/파이프[^.]{0,60}?조인트[^.]{0,80}?자재를?\s*관리[^.]{0,80}?수출/.test(raw))return'파이프·조인트 자재관리·수출';
  if(/경비직으로\s*근무/.test(raw))return'경비직';
  if(/주방의\s*면장으로\s*업무/.test(raw))return'주방 면장';
  if(/안전시설물설치\s*작업/.test(raw))return'안전시설물 설치';
  if(/입출고[^.]{0,50}?ICQA/.test(raw))return'입출고·ICQA';
  if(/1조립\s*도어2직장\s*공정/.test(raw))return'도어 조립공정 작업';
  if(/기어박스공정[^.]{0,120}?수동라인\s*공정[^.]{0,120}?무음외관\s*공정[^.]{0,120}?시트파이프\s*공정/.test(raw))return'기어박스·수동라인·무음외관·시트파이프 공정 작업';
  if(/100\s*톤\s*크레인\s*기사/.test(raw))return'100톤 크레인 기사';
  if(/^직책?\s*[:：]?\s*이사\)?$|^이사\)?$/.test(raw))return'이사';
  if(/경비업무[^.]{0,120}?방문객\s*확인[^.]{0,80}?순찰업무/.test(raw))return'방문객 안내·경비·순찰';
  if(/현장\s*주간경비원[^.]{0,80}?경비대장[^.]{0,140}?근태관리[^.]{0,80}?인원관리/.test(raw))return'현장 주간경비·경비원 근태관리';
  if(/돼지고기\s*뒷다리[^.]{0,100}?정형[^.]{0,100}?컨베이어/.test(raw))return'돼지고기 정형·컨베이어 이송';
  if(/정육코너팀[^.]{0,80}?정육판매\s*및\s*진열/.test(raw))return'정육 판매·진열';
  if(/선어부터\s*초밥파트[^.]{0,100}?초밥생산[^.]{0,80}?진열[^.]{0,80}?설거지/.test(raw))return'초밥 생산·진열·설거지';
  if(/임상병리\s*업무[^.]{0,80}?간호조무사\s*업무/.test(raw))return'임상병리·간호조무 업무';
  if(/18층\s*높이\s*4개\s*라인\s*환경미화/.test(raw))return'고층건물 환경미화';
  if(/연어\s*손질[^.]{0,140}?(?:껍질\s*벗기|뼈를?\s*발라)/.test(raw))return'연어 손질';
  if(/단체급식\s*조리\s*종사자[^.]{0,140}?식재료\s*검수[^.]{0,160}?(?:배식차|설거지)/.test(raw))return'단체급식 조리·배식·설거지';
  if(/주방설비\s*납품\s*후\s*설치/.test(raw))return'주방설비 납품·설치';
  if(/^물류작업\s*수행/.test(raw))return'물류작업';
  if(/조정검사장비\s*셋업관리[^.]{0,100}?글로벌\s*라인셋업[^.]{0,180}?검사장비\s*개발/.test(raw))return'조정검사장비·라인 셋업 및 개발';
  if(/두부[^.]{0,100}?제조[^.]{0,100}?제조라인[^.]{0,80}?두부\s*틀을?\s*운반/.test(raw))return'두부 제조·틀 운반';
  if(/조관\s*롤\s*교환[^.]{0,100}?파이프\s*교정[^.]{0,100}?철판\s*용접/.test(raw))return'조관 롤 교환·파이프 교정·철판 용접';
  if(/0세반[^.]{0,100}?(?:생후\s*6\s*[~∼～-]\s*12개월|아이)/.test(raw))return'0세반 영아보육';
  if(/기계장비\s*설치\s*및\s*정비원/.test(raw))return'기계장비 설치·정비원';
  if(/현재작업[^.]{0,100}?계단오르내림[^.]{0,100}?현장점검[^.]{0,140}?과거작업[^.]{0,100}?배관가스점검/.test(raw))return'현장·배관가스 점검';
  if(/생산\s*결과물을?\s*검토[^.]{0,80}?분석[^.]{0,120}?메일로\s*보고[^.]{0,160}?행정업무/.test(raw))return'생산결과 분석·보고·행정업무';
  if(/아노다이징\s*Wet\s*Room[^.]{0,120}?제품\s*건[^.]{0,40}?습식\s*세정[^.]{0,100}?상[^.]{0,10}?하차/.test(raw))return'아노다이징 제품 세정·상하차';
  if(/아파트[^.]{0,80}?경비업무[^.]{0,160}?(?:주변청소|택배수령)[^.]{0,160}?(?:재활용품분리수거|주차통제|출입자\s*확인)/.test(raw))return'아파트 경비·청소·택배·분리수거·주차관리';
  if(/계장공\s*일용직으로\s*채용/.test(raw))return'계장공 일용직';
  if(/아파트\s*정문경비\s*업무/.test(raw))return'아파트 정문경비';
  if(/집진기[^.]{0,80}?송풍기[^.]{0,80}?철구조물[^.]{0,140}?제관용접/.test(raw))return'집진기·송풍기·철구조물 제관용접';
  if(/입사\s*이후[\s\S]{0,160}?금속\s*절단[\s\S]{0,80}?조립[\s\S]{0,80}?가공[\s\S]{0,160}?완제품\s*출하작업/.test(raw))return'금속 절단·조립·가공 및 완제품 출하';
  if(/건설[^.]{0,50}?건축[^.]{0,50}?토목[^.]{0,80}?소규모\s*주택[^.]{0,80}?인테리어/.test(raw))return'주택 인테리어';
  if(/중학교\s*급식실\s*조리사/.test(raw))return'중학교 급식실 조리사';
  if(/홀\s*서빙/.test(raw))return'홀서빙';
  if(/1압출\s*O\s*\/\s*P\s*\(\s*Operator\s*\)/i.test(raw))return'1압출 오퍼레이터';
  if(/경계석을?\s*설치/.test(raw))return'경계석 설치';
  if(/조립3부\s*하체2B반[^.\n]{0,40}?자동차\s*조립/.test(raw))return'자동차 조립(하체2B반)';
  if(/관리소\s*내\s*기전실[^.]{0,180}?공용부분의?\s*유지보수[^.]{0,180}?(?:수도|보일러|전기시설)[^.]{0,100}?점검\s*및\s*수리/.test(raw))return'아파트 시설 유지보수·점검';
  if(/R\s*&\s*D\s*정보화팀[^.\n]{0,80}?신기술추진[^.\n]{0,40}?차장/i.test(raw))return'R&D 정보화팀 신기술추진 차장';
  if(/44인승\s*차량[^.\n]{0,30}?운전/.test(raw))return'44인승 차량 운전';
  if(/인터넷기기[^.]{0,100}?설치[^.]{0,160}?전산관리[^.]{0,100}?자재관리[^.]{0,100}?사무관리/.test(raw))return'인터넷기기 설치·전산·자재·사무관리';
  if(/알루미늄\s*부품[^.]{0,100}?머시닝\s*센터에\s*넣고[^.]{0,80}?빼는\s*작업/.test(raw))return'머시닝센터 알루미늄 부품 투입·배출';
  if(/버스를?\s*운행\s*담당/.test(raw))return'버스 운전';
  if(/수로관\s*및\s*통신관\s*매설[^.]{0,160}?로드\s*및\s*확공기[^.]{0,120}?벤토라이트[^.]{0,100}?융착/.test(raw))return'지중관 매설·로드·확공·융착';
  if(/디젤\s*지게차로\s*판넬을?\s*운송/.test(raw))return'디젤 지게차 판넬 운송';
  if(/록크인너\s*서열[^.]{0,180}?록크아우트\s*서열[^.]{0,180}?판넬\s*서열/.test(raw))return'자동차 부품 서열 작업';
  if(/현장\s*직영반장[^.]{0,100}?업무분장\s*및\s*작업지시[^.]{0,100}?자재운반/.test(raw))return'현장 직영반장·자재운반';
  if(/스넥코너[^.]{0,100}?분식\s*조리[^.]{0,80}?판매[^.]{0,80}?청소/.test(raw))return'분식 조리·판매·청소';
  if(/경비업무\s*,\s*시설관리/.test(raw))return'경비·시설관리';
  if(/상품\s*진열[^.]{0,140}?10kg\s*이상\s*중량물\s*취급/.test(raw))return'상품 진열·중량물 취급';
  if(/조립3부\s*조립2B반[^.\n]{0,40}?자동차\s*조립/.test(raw))return'자동차 조립(조립2B반)';
  if(/알루미늄\s*샷시[^.]{0,80}?엮어서\s*고정/.test(raw))return'알루미늄 샷시 조립·고정';
  if(/황토침대제작\s*공정[^.]{0,100}?황토판재를?\s*가공/.test(raw))return'황토침대 판재 가공';
  if(/금형관리[^.]{0,80}?생산설비\s*및\s*장비\s*점검관리[^.]{0,100}?인원관리[^.]{0,100}?안전관리/.test(raw))return'금형·생산설비·인원·안전관리';
  if(/시신을?\s*매장[^.]{0,140}?묘소를?\s*파서[^.]{0,160}?잔디\s*입히기[^.]{0,100}?벌초/.test(raw))return'묘지 매장·개장·잔디·축대·벌초';
  if(/엔지니어링사업부\s*이사[^.]{0,160}?프로젝트를?\s*관리[^.]{0,180}?자동제어시스템\s*프로그램을?\s*설계\s*,?\s*개발/.test(raw))return'엔지니어링 프로젝트관리·자동제어 프로그램 설계개발';
  if(/물류창고[^\n]{0,160}?지게차\s*운행[^\n]{0,180}?냉동\s*수산물[^\n]{0,120}?냉동차에\s*상차/.test(raw))return'지게차 입출고·냉동수산물 적재·상차';
  if(/^FPC\s*제조파트$/i.test(raw))return'FPC 제조';
  if(/건물경비[^.]{0,100}?주차대행\s*및\s*관리/.test(raw))return'건물경비·주차대행관리';
  if(/경비업무[^.\n]{0,60}?5\s*,?\s*000세대/.test(raw))return'아파트 경비';
  if(/조립2부\s*의장2B반[^.\n]{0,40}?자동차부품조립/.test(raw))return'자동차 부품 조립(의장2B반)';
  if(/폐수처리장\s*계약수주\s*및\s*재계약[^.]{0,180}?수주전략\s*수립\s*및\s*기획/.test(raw))return'폐수처리 사업수주·재계약·전략기획';
  if(/고장\s*난\s*모터[^.]{0,100}?모터를?\s*분해하여\s*수리[^.]{0,100}?거래처로\s*보내/.test(raw))return'모터 분해·수리';
  if(/거래처\s*약국[^.]{0,100}?의약품\s*주문[^.]{0,100}?반품처리[^.]{0,100}?대금\s*수금[^.]{0,100}?프로모션/.test(raw))return'의약품 주문·반품·수금·프로모션';
  if(/14톤\s*장축\s*카고트럭\s*차량\s*운전/.test(raw))return'14톤 카고트럭 운전';
  if(/^작업환경\s*측정$/.test(raw))return'작업환경 측정';
  if(/홀\s*서비스\s*담당자[^.]{0,120}?고기\s*굽기\s*및\s*자르기[^.]{0,100}?설거지[^.]{0,100}?운반/.test(raw))return'홀서비스·고기굽기·설거지·운반';
  if(/차고지\s*관리소장/.test(raw))return'차고지 관리소장';
  if(/도보로\s*하천\s*환경미화[^.]{0,100}?(?:쓰레기\s*줍기|오염물질\s*제거)/.test(raw))return'하천 환경미화·조장';
  if(/생활폐기물\s*수집운반\s*상차원[^.]{0,180}?(?:종량제\s*봉투|재활용|대형폐기물|연탄재)[^.]{0,100}?수거/.test(raw))return'생활폐기물 수집·운반·상차';
  if(/OLED\s*TV\s*운반/i.test(raw))return'OLED TV 운반';
  if(/가구도색[^.]{0,120}?침대\s*조립\s*및\s*배달/.test(raw))return'가구도색·침대 조립·배달';
  if(/양돈\s*사육[^.]{0,140}?돼지를?\s*돌보고\s*사료를?\s*운반/.test(raw))return'양돈 사육·사료운반';
  if(/디퓨전[^.]{0,100}?습식에칭[^.]{0,100}?더미웨이퍼\s*식각/.test(raw))return'반도체 디퓨전·습식에칭·웨이퍼 식각';
  if(/영업부\s*소속[^\n]{0,120}?식자재납품[^\n]{0,180}?납품\s*장소\s*변경/.test(raw))return'식자재 영업·납품';
  if(/라인공정[^.]{0,120}?네트편조\s*생산/.test(raw))return'네트 편조 생산';
  if(/식음\s*,\s*숙박팀[^.]{0,100}?주방보조\s*및\s*청소/.test(raw))return'주방보조·청소';
  if(/냉동기기\s*견적[^.]{0,180}?쿨러납품[^.]{0,120}?냉동기\s*시운전[^.]{0,180}?A\s*\/\s*S[^.]{0,120}?승인도/i.test(raw))return'냉동기 견적·납품·시운전·A/S·도면작성';
  if(/베이커리\s*파트[^.]{0,100}?빵\s*포장[^.]{0,100}?매장\s*진열[^.]{0,100}?시식\s*행사/.test(raw))return'베이커리 포장·진열·시식행사';
  if(/출하팀\s*일용직근로자/.test(raw))return'출하팀 일용근로자';
  if(/57파이\s*A\s*\/\s*L봉\s*운반\s*및\s*절단/i.test(raw))return'57파이 알루미늄봉 운반·절단';
  if(/조립1부\s*의장12직장\s*조립업무/.test(raw))return'자동차 의장 조립(의장12직장)';
  if(/건강검진센터\s*임상병리사/.test(raw))return'건강검진센터 임상병리사';
  if(/출퇴근\s*운전기사/.test(raw))return'출퇴근 운전기사';
  if(/임상병리사\s*미생물\s*파트\s*전담/.test(raw))return'임상병리사(미생물검사)';
  if(/버섯재배\s*단순\s*일용근로자/.test(raw))return'버섯재배 일용근로자';
  if(/가로수\s*,?\s*맹아\s*나무전지\s*작업/.test(raw))return'가로수·맹아 나무전지';
  if(/패킹\s*자재\s*트레이[^.]{0,180}?설비\s*모니터링[^.]{0,180}?트레이\s*이적재/.test(raw))return'패킹 자재 준비·설비 투입·모니터링·이적재';
  if(/시멘트\s*포대[^.]{0,80}?혼합기\s*입구에\s*붓는\s*작업/.test(raw))return'시멘트 포대 운반·혼합기 투입';
  if(/주류[^.]{0,80}?(?:상하차[^.]{0,40}?배송|배송[^.]{0,40}?상하차)/.test(raw))return'주류 상하차·배송';
  if(/대학교\s*구내식당[^.]{0,80}?점장[^.]{0,100}?조리[^.]{0,50}?배식/.test(raw))return'구내식당 점장·조리·배식';
  if(/골프장[^.]{0,120}?잔디[^.]{0,100}?통풍기/.test(raw))return'골프장 잔디관리·통풍기 작업';
  if(/재활용품[^.]{0,80}?선별[^.]{0,80}?압축기[^.]{0,100}?지게차/.test(raw))return'재활용품 선별·압축·지게차 운전';
  if(/인쇄물\s*재단/.test(raw))return'인쇄물 재단';
  if(/장례음식[^.]{0,120}?(?:준비|조리)[^.]{0,120}?주방[^.]{0,80}?총괄/.test(raw))return'장례음식 조리·주방 총괄';
  if(/전기설비[^.]{0,80}?유지\s*보수/.test(raw))return'전기설비 유지보수';
  if(/소방설비[\s\S]{0,250}?하자보수/.test(raw))return'소방설비·하자보수';
  if(/주방[^.]{0,60}?설거지[^.]{0,80}?음식\s*나르기/.test(raw))return'주방 설거지·음식 운반';
  if(/만\s*1세반\s*담임교사[^.]{0,80}?영아보육/.test(raw))return'영아보육 담임교사';
  if(/(?:이차|2차)\s*전지[^.]{0,120}?리드탭[^.]{0,100}?마스킹/.test(raw))return'이차전지 리드탭 마스킹';
  if(/설비보전팀/.test(raw))return'설비보전';
  if(/자동프레스[^.]{0,120}?자동차\s*금속[^.]{0,100}?불량[^.]{0,80}?검사[^.]{0,80}?적재/.test(raw))return'자동차 금속부품 검사·적재';
  if(/출퇴근\s*통근차량[^.]{0,100}?운행/.test(raw))return'통근차량 운전';
  if(/5톤\s*트럭\s*운전[^.]{0,60}?이삿짐\s*적재/.test(raw))return'5톤 트럭 운전·이삿짐 적재';
  if(/신규\s*사업[^.]{0,100}?기획[^.]{0,120}?특허[^.]{0,100}?(?:등록|유지|관리)/.test(raw))return'신규사업 기획·특허 관리';
  if(/재생종이[^.]{0,100}?원료\s*하차[^.]{0,80}?원료\s*투입/.test(raw))return'재생종이 원료 하차·투입';
  if(/검표업무[^.]{0,120}?승차권[^.]{0,80}?(?:확인|회수)[^.]{0,80}?운전기사[^.]{0,50}?인계/.test(raw))return'검표·승차권 회수';
  if(/인삼밭[^.]{0,180}?(?:밭갈이|묘삼\s*심기|해가림|제초작업)/.test(raw))return'인삼밭 재배 작업';
  if(/모바일[^.]{0,120}?거래처\s*관리[^.]{0,100}?재고조사[^.]{0,100}?판매실적[^.]{0,100}?신규영업/.test(raw))return'모바일 거래처·재고·판매·영업 관리';
  if(/생산1부\s*포장1과[^.]{0,100}?액체병[^.]{0,50}?포장/.test(raw))return'액체병 포장';
  if(/자동차\s*조립\s*(?:업무|작업)/.test(raw))return'자동차 조립';
  if(/조립3부\s*(?:생산지원반|조립1B반)[^.\n]{0,60}?자동차\s*조립/.test(raw))return'자동차 조립';
  if(/자동차\s*전선\s*제조[^.]{0,120}?송출기[^.]{0,120}?압출기[^.]{0,180}?(?:완제품\s*생산|적재)/.test(raw))return'자동차 전선 제조·압출기 조작·완제품 적재';
  if(/(?:프런트\s*커버|플로어\s*언더커버)[^.]{0,160}?(?:샤시라인|엔진\s*1부)[^.]{0,140}?(?:공구교환|칩제거|자주검사)/.test(raw))return'자동차 샤시·엔진 가공 및 검사';
  if(/원료박스\s*입출고[^.]{0,160}?(?:원료해체|제품\s*포장)/.test(raw))return'원료박스 입출고·원료해체·제품 포장';
  if(/국가건강검진\s*접수[^.]{0,160}?(?:채혈|검사|결과입력)[^.]{0,100}?공단\s*청구/.test(raw))return'건강검진센터 임상병리사';
  if(/산수화[^.]{0,80}?민화전공[^.]{0,80}?채색화\s*실기/.test(raw))return'채색화 실기 객원교수';
  if(/(?:2압출\s*)?산세장?\s*산세작업/.test(raw))return'산세작업';
  if(/생산\s*1팀\s*관리직[^.]{0,180}?(?:생산\s*진행\s*사항\s*지시|생산\s*공정\s*개선)/.test(raw))return'생산관리직';
  if(/1톤\s*차량[^.]{0,100}?간판\s*배송/.test(raw))return'간판 배송기사';
  if(/외주절단\s*부품[^.]{0,120}?용접\s*및\s*제관/.test(raw))return'용접·제관';
  if(/스프링클러\s*담당자[^.]{0,180}?골프장[^.]{0,140}?(?:잔디\s*관리|살수\s*작업)/.test(raw))return'골프장 스프링클러·잔디관리';
  if(/지소장으로\s*업무총괄/.test(raw))return'지소장·사업장 업무총괄';
  if(/도난방지[\s\S]{0,100}?레카차로부터\s*사고차량\s*인수[\s\S]{0,100}?정비차량출고[\s\S]{0,80}?순찰/.test(raw))return'야간 경비·차량 인수·출고';
  if(/맨홀\s*제조(?:\s*관련)?\s*(?:및\s*)?용접(?:\s*보조)?\s*업무/.test(raw))return'맨홀 제조·용접 보조';
  if(/레이저\s*마킹\s*작업/.test(raw))return'석재용 절삭공구 레이저 마킹';
  if(/보도블[럭록][^.]{0,100}?오수관[^.]{0,100}?배관공사\s*보조/.test(raw))return'보도블록·오수관·배관공사 보조';
  if(/변압기[\s\S]{0,120}?전기설계/.test(raw))return'변압기 전기설계';
  if(/택시를?\s*운전/.test(raw))return'택시운전기사';
  if(/폐기물[\s\S]{0,120}?처리업체[\s\S]{0,100}?운송/.test(raw))return'폐기물 운송';
  if(/병원체\s*자원[\s\S]{0,160}?연구[·ㆍ\s및]*개발/.test(raw))return'병원체 자원 연구·개발';
  if(/대조립부\s*\/\s*취부/.test(raw))return'취부(대조립부)';
  if(/생산팀\s*PM7파트[^.\n]{0,80}?신문용지/.test(raw))return'신문용지 생산(PM7·리와인더·카렌더)';
  if(/진액\s*제조/.test(raw)&&/(?:천마|석류|양파|양배추)/.test(raw))return'진액 제조';
  if(/관리이사[^.\n]{0,100}?설계[^.\n]{0,100}?입찰분석[^.\n]{0,100}?원가계산[^.\n]{0,100}?현장소장/.test(raw))return'관리이사·설계·입찰·원가·현장소장';
  if(/변압기\s*시공팀/.test(raw))return'변압기 시공';
  if(/3급\s*조리사\s*\(찬모\)/.test(raw))return'조리사(찬모)';
  if(/용접\s*및\s*사상\s*업무/.test(raw))return'용접·사상';
  if(/엔진헤드\s*가공\s*업무/.test(raw))return'엔진헤드 가공';
  if(/쇄석기를\s*조종[^.]{0,100}건설폐기물[^.]{0,80}수리\s*보조/.test(raw))return'쇄석기 조종·폐기물 처리기계 수리 보조';
  if(/승강기\s*생산업체[^.]{0,100}인력배분[^.]{0,80}공정관리/.test(raw))return'승강기 설치공사 관리';
  if(/벌크사료\s*포장작업/.test(raw))return'벌크사료 포장';
  if(/콘크리트\s*수로관[^.]{0,60}미장\s*작업/.test(raw))return'콘크리트 수로관 미장';
  if(/선별\s*,\s*세탁\s*,\s*건조/.test(raw))return'세탁물 선별·세탁·건조';
  if(/냉동수산물\s*영업\s*및\s*판매[^.]{0,50}거래처\s*관리/.test(raw))return'냉동수산물 영업·판매·거래처 관리';
  if(/사무기술직\s*\(정규직\)/.test(raw))return'사무기술직';
  if(/^시설관리(?:\s*\[|$)/.test(raw))return'시설관리';
  if(/제과류\s*매장관리/.test(raw))return'제과류 매장관리';
  if(/대리석[^.]{0,120}?(?:밀바로|직접)\s*옮기/.test(raw))return'대리석 운반';
  if(/설계팀\s*부장대우/.test(raw))return'설계팀 부장대우';
  if(/차량\s*광원\s*모듈[^.]{0,120}?개발\s*신뢰성\s*평가\s*및\s*분석/.test(raw))return'차량 광원 모듈 개발 신뢰성 평가·분석';
  if(/(?:소외\s*회사에\s*)?총괄이사로\s*입사/.test(raw))return'총괄이사';
  if(/식판[^.]{0,120}?배식[^.]{0,80}?수거[^.]{0,50}?설거지/.test(raw))return'병원 급식 배식·식판 수거·설거지';
  if(/홀\s*써?빙/.test(raw)&&/(?:음식\s*주문|테이블\s*(?:청소|정리))/.test(raw))return'홀서빙·음식 주문·테이블 청소·정리';
  if(/관내\s*쓰레기\s*수거[\s\S]{0,80}?청소/.test(raw))return'쓰레기 수거·청소';
  if(/현장소장\s*일을?\s*담당/.test(raw))return'현장소장';
  if(/해외파견근로자[^,]{0,20},\s*공장장/.test(raw))return'공장장(해외파견)';
  if(/배송\s*관리업무[\s\S]{0,40}영업\s*관리업무/.test(raw))return'배송 관리·영업 관리 업무';
  if(/차량\s*검수[\s\S]{0,100}광택[\s\S]{0,80}세차[\s\S]{0,120}[딜달]리버리/.test(raw))return'차량 검수·광택·세차·딜리버리';
  if(/(?:출장\s*[)）]?\s*)?세차\s*업무/.test(raw))return'세차 업무';
  if(/전기정비/.test(raw)&&/(?:공무|동력|보전부)/.test(raw))return'전기정비';
  if(/음향\s*담당[\s\S]{0,80}조명\s*업무/.test(raw))return'음향·조명 업무';
  if(/승용차품질관리부[\s\S]{0,160}OK검사/.test(raw))return'자동차 외관 품질검사';
  if(/신선\(인발\)\s*기계[\s\S]{0,80}조작[^가-힣A-Za-z0-9]{0,4}운행/.test(raw))return'신선(인발) 기계 조작·운행';
  if(/파전\s*반죽[^.]{0,80}?파전\s*부치기/.test(raw))return'파전 반죽·조리';
  if(/돌봄\s*업무\s*근로자/.test(raw))return'돌봄 근로자';
  if(/(?:양돈\s*사육|5\s*,?\s*000두)[^.]{0,360}?돼지를?\s*돌보고[^.]{0,180}?사료를?\s*운반/.test(raw))return'양돈 사육·사료운반';
  if(/생산업무[^.]{0,100}?원료를?\s*담고[^.]{0,100}?대차에\s*들어\s*싣/.test(raw))return'생산·원료 포장·대차 운반';
  if(/압출\s*작업\s*및\s*후처리\s*작업/.test(raw))return'압출·후처리 작업';
  if(/영업관리\s*차장[^.]{0,160}?매출[^.]{0,100}?수금관리[^.]{0,100}?마감업무/.test(raw))return'영업관리 차장·매출·수금·마감';
  if(/부지점장[^.]{0,120}?제품\s*유통[·ㆍ\s및]*판매/.test(raw))return'매장 제품 유통·판매 부지점장';
  if(/직행버스\s*운행/.test(raw))return'직행버스 운전';
  if(/7호기\s*콤바인더\s*작업/.test(raw))return'콤바인더 작업';
  if(/관내\s*쓰레기\s*수거작업/.test(raw))return'쓰레기 수거';
  if(/근로자\s*파견\s*업무\s*관련\s*총괄이사/.test(raw))return'근로자 파견업무 총괄이사';
  if(/버클취부\s*밸트\s*작업/.test(raw))return'버클취부·벨트 작업';
  if(/아크릴[^.]{0,80}?MDF[^.]{0,80}?포맥스[^.]{0,100}?CNC기계로\s*가공/i.test(raw))return'CNC 아크릴·MDF·포맥스 가공';
  if(/생활용품\s*판매\s*사업장인\s*다이소[^.]{0,160}?상품\s*입고\s*및\s*진열/.test(raw))return'생활용품 입고·진열·매장정리';
  if(/음료\s*판촉[·ㆍ\s및]*진열/.test(raw))return'음료 판촉·진열';
  if(/자동차\s*부품을?\s*조립라인에\s*공급/.test(raw))return'자동차 부품 조립라인 공급';
  if(/프로(?:젝|렉)트\s*설계전반[^.]{0,100}?관리자/.test(raw))return'프로젝트 설계관리';
  if(/25톤\s*덤프트럭\s*운전[^.]{0,80}?골재\s*납품/.test(raw))return'25톤 덤프트럭 운전·골재 납품';
  if(/어린이집\s*교사[^.]{0,80}?아동[^.]{0,80}?돌봄/.test(raw))return'어린이집 교사·아동 돌봄';
  if(/단무지를?\s*절단기계에\s*투입[^.]{0,120}?김밥용\s*단무지/.test(raw))return'단무지 절단·용기 포장';
  if(/알루미늄\s*제품포장[^.]{0,120}?5톤\s*차량[^.]{0,120}?제품\s*납품/.test(raw))return'알루미늄 제품 포장·5톤차량 납품';
  if(/절곡\s*보조[^.]{0,180}?무거운\s*물건[^.]{0,80}?(?:끌거나|밀고|나르는)/.test(raw))return'절곡 보조·중량물 운반';
  if(/MCT기계[^.]{0,120}?지그[^.]{0,80}?교환[^.]{0,100}?소재\s*로딩[^.]{0,80}?공구\s*셋팅/i.test(raw))return'MCT 지그교환·소재 로딩·공구 세팅';
  if(/비닐제조업체[^.]{0,120}?물건을?\s*들고\s*운반/.test(raw))return'비닐제조·물품 운반';
  if(/연구소[^.]{0,100}?영업본부[^.]{0,100}?PM부서[^.]{0,120}?부서장을?\s*겸직/.test(raw))return'연구소·영업·PM 총괄';
  if(/건설용\s*유로폼[^.]{0,180}?관리\s*및\s*생산책임자/.test(raw))return'유로폼 재생산·공정관리';
  if(/납품운전\s*및\s*배달[^.]{0,120}?약품업체[^.]{0,100}?거래처\s*납품/.test(raw))return'의약품 납품운전·배달';
  if(/파견\s*사업장[^.]{0,100}?경비\s*및\s*쓰레기\s*분리/.test(raw))return'사업장 경비·쓰레기 분리';
  if(/자동용접기계\s*제조[^.]{0,100}?제관[^.]{0,60}?용접[^.]{0,60}?조립/.test(raw))return'자동용접기계 제조(제관·용접·조립)';
  if(/환경관리/.test(raw))return'환경관리';
  const sentence=raw.replace(/(?:\s+(?:직위|근무형태|근무시간|근로시간|휴게시간|업무내용)\s*[:：]|[.]\s+(?=[가-힣]))[\s\S]*$/,'').replace(/[,，]\s*(?:약\s*)?\d{1,2}\s*년(?:\s*\d{1,2}\s*(?:개월|월))?(?:\s*\([^)]{1,100}\))?\s*$/,'').replace(/(?:[가나다라마바아자차카타파하]\)|(?:^|\s)사\)|[-–—])\s*$/,'').replace(/^(?:원고|망인|신청인|청구인)의\s*주된\s*업무는\s*/,'').replace(/^주로\s*/,'');
  const variants=[sentence];
  const parenthesis=sentence.indexOf('(');if(parenthesis>1)variants.push(sentence.slice(0,parenthesis));
  const slash=sentence.indexOf('/');if(slash>1)variants.push(sentence.slice(0,slash));
  for(const variant of variants){const occupation=cleanOccupation(variant);if(occupation&&plausibleOccupation(occupation,true))return occupation;}
  if(/대형\s*크레인[\s\S]{0,100}?코일[\s\S]{0,80}?하차[\s\S]{0,40}?해포/.test(raw))return'대형 크레인 코일 하차·해포';
  return null;
}

function plausibleOccupation(value:string,explicit=false):boolean{
  if(value.length>60||/\d{2,}|\d{1,2}:\d{2}|[~∼]/.test(value)||/(?:부터|까지|경부터|하였|하였다|했으며|하였고|하였는데|되어|되었|있으며|없으며|따라|때문|것으로|라고\s*조사|라는\s*의학)/.test(value))return false;
  if(/(?:였고|이고|하여|하며|한다|되고|이며)$/.test(value))return false;
  if(/^(?:약\s*)?\d+\s*(?:년|개월|월|주|일)(?:\s*\d+\s*(?:개월|월|일))?(?:\s*(?:동안|간))?$/.test(value))return false;
  const residue=value.replace(/[○●□■△▲◇◆☆★♤♡♧]+/g,'').replace(/(?:주식회사|유한회사|㈜|\(주\))/g,'').replace(/(?:4대보험|국민연금|고용보험|산재보험)/g,'').replace(/[^가-힣A-Za-z]/g,'');
  if(residue.length<2)return false;
  if(explicit)return true;
  return/(?:기능공|작업자|근로자|종사자|책임자|관리자|감독직|감리원|운전원|상담원|조립원|정비원|수거원|판매원|경비원|보조원|요양보호사|사회복지사|생활복지사|보육교사|간호사|전문의|의사|교사|치료사|기능사|기사|조합장|선임연구원|연구원|현장소장|소장|부장|과장|팀장|공|직|반장|요원|광원|선산원|후산원|채탄원|굴진원|운전|업무|조리|판매|정비|조립|가공|용접|청소|미화|보육|간호|상담|배차|설계|회계|경리|도장|채탄|채굴|조쇄|목공|목수|석공|미장|철근)$/.test(value);
}

type DurationCandidate={duration:{text:string;months:number};searchMonths?:number[];kind:ArchiveTenureKind;confidence:ArchiveConfidence;priority:number;evidence:ArchiveEvidence;relatedEvidence?:ArchiveEvidence[];warning?:string|undefined;searchEligible?:boolean;primaryEligible?:boolean;representativeEligible?:boolean;componentMonths?:number[];authoritative?:boolean};
type OccupationCandidate={value:string;confidence:ArchiveConfidence;priority:number;evidence:ArchiveEvidence;tenureMonths?:number;careerKind?:ArchiveTenureKind};

export function extractArchiveWorkProfile(value:string,context:{sections?:ArchiveDocumentSection[];decidedOn?:string|null}={}):ArchiveWorkProfile{
  const sections=context.sections?.length?context.sections:extractArchiveDocumentSections(value);
  const searchable=sections.length?sections:[{key:'other' as const,heading:'원문',text:htmlToArchiveText(value)}];
  const documentText=searchable.map(section=>section.text).join('\n');
  const survivorClaimantDocument=/(?:원고|신청인|청구인)[^\n]{0,260}?(?:업무상\s*재해로\s*)?사망한\s*망\s*소외\s*\d+[^\n]{0,100}?의\s*배우자/.test(documentText);
  const nonWorkerAdministrationDocument=(/부당이득금\s*\(\s*진료비\s*\)|조리사\s*가산(?:료|\s*비용)/.test(documentText))||(/시간강사/.test(documentText)&&/(?:산업재해보상보험료|산재보험료)/.test(documentText));
  const occupations:OccupationCandidate[]=[];const durations:DurationCandidate[]=[];const employmentHistory:ArchiveEmploymentPeriod[]=[];const warnings:string[]=[];const authoritativeReviewedCareerMonths=new Set<number>();
  const personalSubject='(?:원고|신청인|청구인|재해근로자|재해자|피재자|변사자|망인|고인)(?!\\s*(?:회사|법인|사업장|업체))';
  const claimantArgumentAt=(section:ArchiveDocumentSection,index:number)=>{
    if(['claim','applicant_argument'].includes(section.key))return true;
    const windowStart=Math.max(0,index-1800);const before=section.text.slice(windowStart,index);
    const lastMarker=(pattern:RegExp)=>[...before.matchAll(pattern)].at(-1)?.index??-1;
    const claimMarker=lastMarker(/(?:^|\n)\s*(?:(?:[가나다라마바사아자차카타파하]|\d+)[.)]\s*)?(?:원고|신청인|청구인|당사자)의?\s*(?:주장|주장\s*요지)\s*(?=\n|$)/gm);
    if(claimMarker<0)return false;
    const adjudicationMarker=lastMarker(/(?:^|\n)\s*(?:(?:[가나다라마바사아자차카타파하]|\d+)[.)]\s*)?(?:관계\s*법령|인정\s*(?:사실|근거)|판단|법원의\s*판단|위원회\s*판단|의학적\s*소견|결론|처분의\s*경위)\s*(?=\n|$)/gm);
    return claimMarker>adjudicationMarker;
  };
  // 공개 원문은 사람뿐 아니라 사업장명도 ○○○로 비식별화한다. 따라서 ○○○ 자체가 아니라
  // 면담자·참고인 표지나 신청인과의 인적 관계가 함께 적힌 인용 주어만 제3자로 판정한다.
  const explicitThirdPartyEvidence=(text:string,index=text.length)=>{
    const lineStart=text.lastIndexOf('\n',Math.max(0,index-1))+1;const lineEndCandidate=text.indexOf('\n',index);const fullLine=text.slice(lineStart,lineEndCandidate<0?text.length:lineEndCandidate);const sameLine=fullLine.slice(0,Math.max(0,index-lineStart));
    const lastIndex=(pattern:RegExp)=>[...sameLine.matchAll(pattern)].at(-1)?.index??-1;
    const claimantIndex=lastIndex(new RegExp(`${personalSubject}(?:은|는|이|가)`,'g'));
    const labeledIndex=Math.max(lastIndex(/(?:면담자|참고인|목격자|가해자|피고소인)(?!의)[^\n]{0,80}?(?:은|는|이|가)/g),lastIndex(/동료\s*근로자(?!의)(?:\s*\([^\n)]{0,40}\))?(?:\s+(?:소외\s*\d+|[가-힣]{1,4}|[○●□◇☆♡♧♤△]{1,8}))?\s*(?:은|는|이|가)/g),lastIndex(/(?:소외\s*\d+|○{2,})의\s*(?:진술서|확인서|문답서)/g));
    const quotedIndex=/(?:원고|신청인|청구인)(?:과|와|보다|에게|을|를)|같은\s*(?:직급|부서)|동료/.test(sameLine)?lastIndex(/[‘“"'「]\s*○{2,}\s*[’”"'」]\s*(?:은|는|이|가)/g):-1;
    const selfIdentifiedIndex=new RegExp(`${personalSubject}(?:은|는|이|가|을|를|과|와|에게)`).test(fullLine.slice(Math.max(0,index-lineStart)))?lastIndex(/(?:^|[-·]\s*)본인\s*[○●□◇☆♡♧♤△]{2,}[^\n]{0,100}?(?:은|는|이|가)/g):-1;
    const businessOwnerIndex=lastIndex(/(?:사업주|대표자?|재무이사)(?:는|은|이|가)/g);
    return Math.max(labeledIndex,quotedIndex,selfIdentifiedIndex,businessOwnerIndex)>claimantIndex;
  };
  const thirdPartyOwnsAt=(text:string,index:number)=>{if(explicitThirdPartyEvidence(text,index))return true;const before=text.slice(Math.max(0,index-360),index);const claimant=[...before.matchAll(new RegExp(`${personalSubject}(?:은|는|이|가|의|에게)?`,'g'))].at(-1)?.index??-1;const thirdParty=[...before.matchAll(/(?:소외\s*\d+(?:은|는|이|가|의|에게)?|○{2,}(?:은|는|이|가|에게))/g)].at(-1)?.index??-1;if(thirdParty<0)return false;const claimantClause=claimant>=0&&thirdParty>claimant?before.slice(claimant,thirdParty):'';const pairedTenure=new RegExp(`(?:(?:${dateFragment}|${monthDateFragment})[^\\n]{0,45}?(?:부터|~|∼|～)[^\\n]{0,90}?(?:${dateFragment}|${monthDateFragment})|${durationPattern}[^\\n]{0,90}?(?:업무|작업|근무|재직|종사))`,'i').test(claimantClause);if(pairedTenure)return true;const comparison=text.slice(Math.max(0,index-1500),Math.min(text.length,index+500));return new RegExp(`${personalSubject}[^\\n]{0,1100}?(?:소외\\s*\\d+|○{2,}(?:은|는|이|가|에게))[^\\n]{0,1100}?(?:(?:각\\s*)?해당\\s*업무[^\\n]{0,120}?(?:기간|경력)|(?:근무|재직|종사|작업)?\\s*기간[^\\n]{0,80}?(?:차이|더\\s*길|짧))`,'i').test(comparison);};
  const organizationSubjectOwnsAt=(text:string,index:number)=>{const lineStart=text.lastIndexOf('\n',Math.max(0,index-1))+1;const prefix=text.slice(lineStart,index);const claimant=[...prefix.matchAll(new RegExp(`${personalSubject}(?:은|는|이|가|을|를|의|에게)?`,'g'))].at(-1)?.index??-1;const organization=[...prefix.matchAll(/(?:[○●□◇☆♡♧♤△]{2,}[가-힣A-Za-z0-9()·]*|[가-힣A-Za-z0-9()·]{2,}(?:주식회사|회사|법인|공단|공사|건설기계|정비업체))(?:은|는|이|가)/g)].at(-1)?.index??-1;return organization>claimant;};
  const flexibleDateFragment=`(?:${dateFragment}|${monthDateFragment})`;
  const labeledDeathEvents=searchable.flatMap(section=>[...section.text.matchAll(/(?:사망일시|사망일자|사망일)\s*[:：]?\s*((?:19|20)\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.,，\-/월]\s*[.]?\s*(\d{1,2})\s*일?[.]?/gi)].flatMap(match=>{const date=normalizeArchiveDate(`${match[1]}.${match[2]}.${match[3]}`);return date?[{section,event:{date,index:match.index??0,length:match[0].length},evidence:evidenceAt(section,match.index??0,match[0].length)}]:[]}));
  const narrativeDeathEvents=searchable.flatMap(section=>[...section.text.matchAll(new RegExp(dateFragment,'gi'))].flatMap(match=>{const index=match.index??0;const tail=section.text.slice(index+match[0].length,index+match[0].length+260);const death=/(?:사망(?:하였|하였다|했|한|하여|해)|자살(?:하였|하였다|했|한)|(?:스스로\s*)?목숨을\s*끊|익사체(?:로|가)?\s*발견)/.exec(tail);const beforeDeath=death?tail.slice(0,death.index):'';const eventContext=death?section.text.slice(Math.max(0,index-100),index+match[0].length+death.index):'';const staffingChangeDate=/(?:직원|인원|인력|근무조|교대제)[^\n]{0,140}?(?:감축|증원|변경|전환|개편)/.test(eventContext);if(!death||new RegExp(dateFragment,'i').test(beforeDeath)||staffingChangeDate)return[];const date=normalizeArchiveDate(match[0]);return date?[{section,event:{date,index,length:match[0].length+(death.index??0)+death[0].length},evidence:evidenceAt(section,index,match[0].length+(death.index??0)+death[0].length)}]:[];}));
  const officialDeathEvents=[...new Map([...labeledDeathEvents,...narrativeDeathEvents].map(item=>[`${item.section.key}:${item.event.date}`,item])).values()];
  const officialDeathAfter=(startDate:string)=>officialDeathEvents.filter(item=>monthsBetween(startDate,item.event.date)!==null).sort((a,b)=>a.event.date.localeCompare(b.event.date))[0]??null;
  const normalizedWorkRange=(startValue:string,endValue:string)=>{
    const start=normalizeArchiveDateOrMonth(startValue);const end=normalizeArchiveDateOrMonth(endValue);if(!start||!end)return null;
    const approximate=start.approximateMonth||end.approximateMonth;
    if(!approximate){let duration=durationBetweenArchiveDates(start.date,end.date);const startDate=new Date(`${start.date}T00:00:00Z`);const endDate=new Date(`${end.date}T00:00:00Z`);const calendarMonths=(endDate.getUTCFullYear()-startDate.getUTCFullYear())*12+endDate.getUTCMonth()-startDate.getUTCMonth();const endIsMonthEnd=endDate.getUTCDate()===new Date(Date.UTC(endDate.getUTCFullYear(),endDate.getUTCMonth()+1,0)).getUTCDate();if(duration&&calendarMonths>=0&&calendarMonths<12&&startDate.getUTCDate()===1&&endIsMonthEnd)duration={text:formatArchiveMonths(calendarMonths+1),months:calendarMonths+1};return duration&&duration.months<=960?{startDate:start.date,endDate:end.date,duration,approximate:false}:null;}
    const between=monthsBetween(start.date,end.date);if(between===null)return null;const months=between+(end.approximateMonth?1:0);if(months<=0||months>960)return null;
    return{startDate:start.date,endDate:end.date,duration:{text:formatArchiveMonths(months),months},approximate:true};
  };
  const enumeratedCareerKind=(text:string,index:number):Extract<ArchiveTenureKind,'current_employment'|'prior_employment'|'assignment'>|null=>{
    const windowStart=Math.max(0,index-1400);const before=text.slice(windowStart,index);
    const markers=[...before.matchAll(/(?:현\s*(?:소속\s*)?(?:직장|사업장)\s*이전\s*근무\s*기간|현\s*직장\s*이전\s*근무\s*기간|근무\s*경력\s*이전\s*직력|이전\s*(?:근무\s*경력|근무\s*이력|근무력|직력|직업력)|과거\s*(?:근무\s*경력|근무\s*이력|근무력|직력|직업력)|기타\s*(?:근무\s*경력|근무\s*이력|근무력|직력|직업력|경력)|입사\s*전\s*(?:근무\s*경력|근무\s*이력|근무력|직력|직업력)|동\s*사업장\s*내\s*근무\s*경력|(?:현|현재)\s*(?:직업력|근무력|직력)|(?:현|현재)\s*(?:소속\s*)?(?:직장|사업장)\s*(?:근무|재직|근속)(?:\s*(?:기간|경력|이력))?)/g)];
    const marker=markers.at(-1);if(!marker)return null;const tail=before.slice(marker.index??0);const afterMarker=tail.slice(marker[0].length);const targetLineStart=text.lastIndexOf('\n',Math.max(0,index-1))+1;const targetLineEnd=text.indexOf('\n',index);const targetLine=text.slice(targetLineStart,targetLineEnd<0?text.length:targetLineEnd);const markerOnTargetLine=windowStart+(marker.index??0)>=targetLineStart;if(!markerOnTargetLine&&!/^\s*(?:[-·ㆍ•]|(?:19|20)\d{2})/.test(targetLine))return null;if(tail.length>1200||/(?:^|\n)\s*(?:[가나다라마바사아자차카타파하]\.\s*[가-힣]|\d+\)\s*(?:직업력|작업내용|신체부담|개인적\s*요인|종합소견|평가결과|과거력|기타사항))/m.test(afterMarker))return null;
    if(/동\s*사업장\s*내/.test(marker[0]))return'assignment';
    if(/(?:이전|과거|기타|입사\s*전)/.test(marker[0]))return'prior_employment';
    return'current_employment';
  };
  const explicitDuration=new RegExp(`(유해요인\\s*노출기간|(?:부담작업의\\s*)?총\\s*(?:누적|근무|종사|직업|경력)기간|근무이력\\s*총|근속\\s*기간|(?:객관적으로\\s*확인된\\s*)?직력(?:\\s*상|\\s*기간)?|(?:작업\\s*)?종사기간|재직\\s*기간|근무\\s*기간)\\s*(?:은|는|이|가|도)?\\s*[:：(\\-–—]?\\s*(${durationPattern})\\s*\\)?`,'gi');
  const paired=new RegExp(`직\\s*업\\s*력\\s*[:：]\\s*([^,\\n]{2,120}?)\\s*,\\s*(?:유해요인\\s*)?노출기간\\s*[:：]?\\s*(${durationPattern})`,'gi');
  const careerPair=new RegExp(`직\\s*업\\s*력\\s*[:：]\\s*([^,\\n]{2,120}?)\\s*,\\s*(${durationPattern})`,'gi');
  const subjectPeriod=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,150}?(?:근무|재직|종사)(?:한|하였던|해\\s*온)?\\s*기간(?:은|이|:|：)?\\s*(${durationPattern})`,'gi');
  const scheduledWorkDuration=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,100}?사업장에서\\s*(${durationPattern})\\s*(?:동안|간)[^\\n]{0,500}?(?:정상|추가|연장|초과)\\s*근무[^\\n]{0,180}?근무를\\s*한\\s*사실`,'gi');
  const entryElapsedCareer=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,100}?입사한\\s*이후\\s*(${durationPattern})\\s*(?:동안|간)[^\\n]{0,120}?(?:근무|재직|종사|업무|작업)[^\\n]{0,40}?(?:하|해|했|한|함|수행|담당)`,'gi');
  const entryElapsedWork=new RegExp(`입사\\s*후\\s*(${durationPattern})\\s*(?:동안|간)?[^\\n]{0,240}?(?:업무|작업)(?:을|를)?[^\\n]{0,80}?(?:수행|근무|재직|종사)(?:하|해|했|한|함|하였다|하다가)`,'gi');
  const entryToDiseaseStatedDuration=new RegExp(`입사\\s*이후[^\\n]{0,80}?(?:상병|질병|증상)(?:이|가)?\\s*(?:발병|발생|진단)(?:하기)?\\s*까지(?:의)?\\s*기간(?:은|이|가)?\\s*(${durationPattern})\\s*(?:정도|가량)?`,'gi');
  const confirmedBurdenCareer=new RegExp(`(?:이러한\\s*)?신체부담\\s*(?:업무|작업)(?:에|을|를)?\\s*(?:약\\s*)?(${durationPattern})\\s*이상\\s*(?:종사|수행|근무)(?:해\\s*온|해온|하여\\s*온|하여온|한)`,'gi');
  const confirmedReviewedCareer=new RegExp(`업무내용을\\s*확인한\\s*결과[^\\n]{0,100}?${personalSubject}(?:은|는|이|가)?\\s*(?:약\\s*)?(${durationPattern})\\s*간[^\\n]{0,100}?(?:회사|사업장|공장|현장)(?:에서|에)\\s*근무(?:하였|하였다|했|한)`,'gi');
  const eventDatedEntry=new RegExp(`${personalSubject}(?:은|는|이|가)?[^\\n]{0,120}?재해일(?:자)?\\s*\\(\\s*(${dateFragment})\\s*\\)\\s*기준[^\\n]{0,180}?(${dateFragment})[^\\n]{0,100}?입사(?:하여|해)[^\\n]{0,140}?([^\\n]{2,100}?(?:업무|작업))\\s*(?:을|를)?\\s*수행(?:한\\s*것으로\\s*조사내용\\s*확인|하였고|하였다|함)`,'gi');
  const confirmedEntryExitTask=new RegExp(`(${dateFragment})[^\\n]{0,100}?입사(?:하여|해)[^\\n]{0,80}?근무종료일\\s*(${dateFragment})\\s*까지\\s*([^\\n]{2,120}?(?:업무|작업))\\s*(?:을|를)?\\s*수행한\\s*것으로\\s*확인`,'gi');
  const directEntryThroughDateTask=new RegExp(`(${dateFragment})[^\\n]{0,100}?입사(?:하여|해|하였(?:고|으며)?)[^\\n]{0,180}?(${dateFragment})\\s*까지\\s*([^\\n]{2,120}?(?:업무|작업|직무|조무))\\s*(?:을|를)?\\s*(?:담당|수행|근무)(?:하였|하였다|했|한|함)?`,'gi');
  const longCareerDayWorker=new RegExp(`${personalSubject}(?:는|은|이|가)?[^\\n]{0,120}?(${durationPattern})\\s*(?:동안|간)[^\\n]{0,100}?([가-힣A-Za-z· ]{1,60}?${occupationEnding})\\s*으?로\\s*일용\\s*근로(?:를|자로)?\\s*(?:하였|하였다|했|한|함)`,'gi');
  const confirmedPastCareerRange=new RegExp(`과거\\s*(${dateFragment})\\s*부터\\s*(${dateFragment})\\s*까지[^\\n]{0,140}?((?:[가-힣A-Za-z· ]{1,50}?${occupationEnding})|[가-힣A-Za-z· ]{2,70}?(?:업무|작업))\\s*(?:을|를)?\\s*수행한\\s*것으로\\s*확인`,'gi');
  const closedRangeStatedCareerDuration=new RegExp(`${dateFragment}\\s*부터\\s*${dateFragment}\\s*까지\\s*(?:약\\s*)?(${durationPattern})\\s*(이상|넘게|정도|가량)?[^\\n]{0,100}?(?:사업장|회사|업체|공장|현장|사무소|광업소)?(?:에|에서)?[^\\n]{0,100}?(?:업무|작업|근무|재직|종사)(?:를|을)?\\s*(?:담당|수행|근무|재직|종사|하였|하였다|했|한)`,'gi');
  const confirmedReemploymentStart=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,360}?(${dateFragment})\\s*부터\\s*([^\\n]{0,100}?)재취업(?:하여|해|한)?\\s*근무한\\s*것으로\\s*확인`,'gi');
  const currentWorkplaceStatedDuration=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,80}?상기\\s*(?:소속\\s*)?사업장에\\s*(${durationPattern})\\s*(?:동안|간)[^\\n]{0,80}?(?:근무|재직|종사)(?:하|해|했|한|함|하였다|하면서)`,'gi');
  const deathBoundCurrentStatedDuration=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,80}?사망\\s*시까지[^\\n]{0,45}?(?:근무|재직|종사)한?\\s*기간(?:은|는|이|가)?\\s*(?:약\\s*)?(${durationPattern})`,'gi');
  const currentCaseWorkplaceStatedDuration=new RegExp(`(?:이\\s*사건|해당|현)\\s*[^\\n]{0,60}?(?:사업장|회사|업체|공장|현장|사무소)에\\s*입사(?:하여|해|하였|하였다|했)[^\\n]{0,220}?(?:상병|질병|재해|사고|증상)[^\\n]{0,70}?(?:발병|발생|진단|재해|사고)(?:일|일자)?(?:인)?\\s*${dateFragment}[^\\n]{0,50}?까지\\s*(?:약\\s*)?(${durationPattern})\\s*(이상|넘게|정도|가량)?[^\\n]{0,100}?(?:업무|작업)(?:를|을)?\\s*(?:담당|수행|근무|재직|종사|하였|하였다|했|한)`,'gi');
  const currentWorkplaceLabeledDuration=new RegExp(`(?:현재|현)\\s*(?:직장|(?:소속\\s*)?사업장)\\s*(?:근무|재직|근속)기간\\s*[:：]?\\s*(${durationPattern})`,'gi');
  const currentWorkplaceConfirmedCareer=new RegExp(`(?:현재|현)\\s*사업장[^\\n]{0,120}?(?:약\\s*)?(${durationPattern})[^\\n]{0,50}?(?:직력|근무\\s*이력|근무\\s*경력)[^\\n]{0,50}?(?:확인|파악)(?:되|하|됨|함)`,'gi');
  const currentWorkplacePerformedDuration=new RegExp(`(?:현재|현)\\s*사업장[^\\n]{0,260}?(?:대략|약)?\\s*(${durationPattern})\\s*(?:정도|가량)?[^\\n]{0,100}?(?:업무|작업)(?:를|을)?\\s*(?:수행|담당|근무|재직|종사)(?:하|해|했|한|함|하였다)`,'gi');
  const eventBasisEmploymentDuration=new RegExp(`(?:근로|근무|재직|근속)기간\\s*[:：]\\s*(?:진단일|재해일|발병일)\\s*기준\\s*(${durationPattern})`,'gi');
  const eventBasisStatedDuration=new RegExp(`(?:진단일|재해일|발병일)\\s*기준\\s*(${durationPattern})\\s*(?:정도|가량)?\\s*(?:근무|재직|종사)`,'gi');
  const openRangeEventBasisDuration=new RegExp(`(?:근무기간|재직기간|근속기간)\\s*[:：]\\s*${dateFragment}\\s*(?:~|∼|～|부터)\\s*(?:재직\\s*중|현재)\\s*\\(\\s*(?:진단일|재해일|발병일)\\s*기준\\s*(${durationPattern})\\s*(?:근무|재직)?\\s*\\)`,'gi');
  const entryConfirmedElapsedDuration=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,220}?(?:사업장에\\s*)?입사하여\\s*(${durationPattern})\\s*(?:동안|간)[^\\n]{0,100}?근무한\\s*경력`,'gi');
  const employmentDurationExcludingAbsence=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,260}?(?:입사|채용)[^\\n]{0,220}?(?:진단일|재해일|발병일)까지\\s*(${durationPattern})\\s*\\([^\\n)]{0,100}?(?:군복무|휴직|휴업|요양)[^\\n)]{0,100}?제외[^\\n)]*\\)\\s*(?:동안|간)?[^\\n]{0,120}?(?:근무|재직|종사)`,'gi');
  const datedEmploymentDurationExcludingAbsence=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,320}?${dateFragment}\\s*부터\\s*(?:진단일|재해일|발병일)까지\\s*(${durationPattern})\\s*\\([^\\n)]{0,100}?(?:군복무|휴직|휴업|요양)[^\\n)]{0,100}?제외[^\\n)]*\\)\\s*(?:동안|간)?[^\\n]{0,120}?(?:근무|재직|종사)`,'gi');
  const confirmedObjectiveTotalCareer=new RegExp(`객관적으로\\s*(?:인정|확인)되는\\s*(?:총\\s*)?(?:직력|근무력|경력)(?:은|는|이|가)?\\s*(${durationPattern})[^\\n]{0,90}?(?:조사내용|자료|기록)?(?:이|가)?\\s*확인`,'gi');
  const documentedObjectiveTotalCareer=new RegExp(`(?:국민연금|고용보험|산재보험|4대\\s*보험|소득금액증명원|경력증명서)[^\\n]{0,220}?(${durationPattern})\\s*간(?:의)?\\s*[가-힣A-Za-z· ]{0,70}?(?:근무경력|근무력|직력|경력)(?:은|이|가)?\\s*(?:확인|인정)(?:되|됨|된|하)`,'gi');
  const confirmedRecordedTotalCareer=new RegExp(`(?:(?:노동|고용|산재)보험[^\\n]{0,100}?)?(?:분진|소음)?\\s*(?:직력|근무력|경력)(?:은|는|이|가)?\\s*총\\s*(${durationPattern})`,'gi');
  const confirmedCareerExcludingLeave=new RegExp(`(?:휴직|휴업|요양)\\s*기간을\\s*제외하면[^\\n]{0,180}?(${durationPattern})\\s*(?:동안|간)[^\\n]{0,100}?(?:업무|작업)(?:를|을)?\\s*(?:수행|담당|종사)(?:하였|하였다|했|한|함)`,'gi');
  const confirmedSchoolCareerWithBreakExclusion=new RegExp(`(${durationPattern})\\s*\\(\\s*방학(?:\\s*기간)?\\s*제외\\s*(?:하면|시(?:에)?)\\s*(${durationPattern})\\s*\\)[^\\n]{0,180}?(?:근무|업무|작업|이력)[^\\n]{0,100}?(?:확인|수행|종사|근무)`,'gi');
  const objectiveRoleCareerDuration=new RegExp(`객관적인\\s*자료에서[^\\n]{0,260}?(${durationPattern})\\s*간[^\\n]{0,100}?([가-힣A-Za-z○· ]{0,60}?${occupationEnding})\\s*으?로`,'gi');
  const confirmedCombinedActivityCareer=new RegExp(`(${durationPattern})\\s*간[^\\n]{0,60}?절단작업\\s*,\\s*사상작업\\s*,\\s*청소작업에\\s*종사한\\s*것으로\\s*확인`,'gi');
  const confirmedEntryStatedCareer=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?입사(?:하여|해)[^\\n]{0,80}?(${durationPattern})\\s*간[^\\n]{0,180}?(?:근무|재직|종사)(?:하였|하였다|했|한|함)`,'gi');
  const entryLongServiceDuration=new RegExp(`(?:${dateFragment})[^\\n]{0,80}?입사(?:하여|해)[^\\n]{0,60}?(${durationPattern})\\s*(?:동안|간)?[^\\n]{0,100}?장기\\s*근속\\s*(?:하였|하였다|했|한|함)`,'gi');
  const entryDurationPerformedActivities=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?입사(?:하여|해)[^\\n]{0,80}?(${durationPattern})\\s*(?:동안|간)\\s*([^\\n]{2,120}?)(?:\\s*등)?(?:을|를)?\\s*수행(?:하면서|하며|하였|하였다|했|한|함)`,'gi');
  const confirmedEntryTaskCareer=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?입사(?:하여|해)[^\\n]{0,80}?(${durationPattern})\\s*간\\s*([^\\n]{2,120}?(?:업무|작업)(?:\\s*\\([^\\n)]{1,100}\\))?)(?:을|를)?\\s*(?:수행|담당)(?:하다|하였|하였다|했|한|함)`,'gi');
  const confirmedPriorCareerDuration=new RegExp(`(?:입사\\s*전|입사이전)[^\\n]{0,220}?(${durationPattern})\\s*(?:정도|가량)?[^\\n]{0,120}?(?:(?:업무|작업)(?:를|을)?\\s*수행한\\s*것으로|(?:동종\\s*)?업무\\s*종사\\s*이력(?:이|은|는)?)\\s*확인`,'gi');
  const confirmedObjectiveRelatedCareer=new RegExp(`객관적인\\s*자료에서\\s*확인되는[^\\n]{0,100}?경력(?:은|이|가)?\\s*(${durationPattern})`,'gi');
  const confirmedContinuousAllocatedWorkCareer=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,220}?(?:회사|사업장|업체)(?:의|에|에서)?[^\\n]{0,120}?(?:근로자|직원)[^\\n]{0,160}?(${durationPattern})\\s*(?:동안|간)[^\\n]{0,60}?지속적으로[^\\n]{0,220}?(?:업무|작업|공사)(?:를|을|\\s*등을?)?[^\\n]{0,100}?(?:배정받아|수행|담당|근무|종사)`,'gi');
  const confirmedDutyCareerDuration=new RegExp(`(?:신청인|재해근로자|재해자|망인|고인)[^\\n]{0,160}?([가-힣A-Za-z·,/ ()]{2,80}?(?:업무|작업))(?:를|을|에)?\\s*(${durationPattern})\\s*(?:정도|가량)?\\s*(?:동안|간)?[^\\n]{0,100}?(?:근무|재직|종사|하였|하였다|했|한)`,'gi');
  const confirmedAssessedPeriodDuration=new RegExp(`(${durationPattern})\\s*(?:정도|가량)?(?:(?:이|가)\\s*조금\\s*넘는)?\\s*기간\\s*동안[^\\n]{0,120}?(?:업무|작업)(?:를|을)?\\s*(?:하였|하였다|했|한|수행)`,'gi');
  const confirmedAssessedSeveralMonths=/약\s*(\d{1,3})\s*개월이\s*조금\s*넘는\s*기간동안[^\n]{0,120}?(?:업무|작업)(?:를|을)?\s*(?:하였|하였다|했|한|수행)/gi;
  const currentWorkplaceOpenStart=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,160}?(?:현\\s*)?(?:소속)?사업장에는?\\s*(${dateFragment})\\s*부터(?:[^\\n]{0,80}?\\([^)]{0,80}\\))?\\s*근무(?:하였|하였다|해\\s*왔|하여\\s*왔|한\\s*것으로\\s*확인)`,'gi');
  const confirmedOpenEmploymentStart=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,280}?(${dateFragment}|${monthDateFragment}|${yearDateFragment})(?:\\s*\\([^\\n)]{0,100}\\))?\\s*(?:경\\s*)?부터\\s*([^\\n]{0,220}?)(?:근무(?:하고\\s*있|하였|하였다|했|하고|하면서|한|중)|(?:업무|작업)(?:\\s*등)?(?:를|을)?\\s*(?:수행|담당)(?:하였|하였다|했|하고|하는|한|함)|종사(?:하였|하였다|했|하고|한)|운영(?:하였|하였다|했|하고|한))`,'gi');
  const disjointCurrentEmploymentToDeath=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,220}?(${flexibleDateFragment})\\s*(?:경\\s*)?부터\\s*(${flexibleDateFragment})\\s*(?:경\\s*)?까지\\s*[,，]\\s*(${flexibleDateFragment})\\s*(?:경\\s*)?부터\\s*사망일까지\\s*([가-힣A-Za-z· ]{1,50}?${occupationEnding})\\s*으?로\\s*근무(?:하였|하였다|했|한)`,'gi');
  const recognizedEntryBeforeReassignment=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?(${dateFragment})[^\\n]{0,100}?(?:입사|채용)(?:하여|해|한\\s*후)?[^\\n]{0,180}?(${dateFragment})\\s*부터[^\\n]{0,180}?(?:근무|재직|종사)(?:하게\\s*되|하였|하였다|했|한)`,'gi');
  const openCareerTableRow=new RegExp(`(?:^|\\n)\\s*-\\s*(${dateFragment}|${monthDateFragment})\\s*(?:~|∼|～)\\s*:\\s*[^\\n]{0,90}?-\\s*([^\\n(]{2,60}?)(?=\\s*\\((?:건강보험|국민연금|소득금액|고용보험|산재보험))`,'gim');
  const labeledWorkStartDate=new RegExp(`(?:사고현장에서\\s*)?(?:작업|근무)\\s*시작일\\s*[:：]\\s*(${dateFragment})`,'gi');
  const labeledOpenRangeToEvent=new RegExp(`(?:근무기간|재직기간|근속기간|종사기간|현\\s*직업력)\\s*(?:[:：]\\s*|\\n\\s*[-–—]?\\s*)(${dateFragment}|${monthDateFragment}|${yearDateFragment})\\s*(?:~|∼|～|부터)\\s*(?:재해|사고|상병|질병)(?:\\s*발생|\\s*발병)?일\\s*(?:까지)?`,'gi');
  const labeledBulletOpenRangeToEvent=new RegExp(`(?:^|\\n)\\s*[-·]\\s*(${dateFragment}|${monthDateFragment}|${yearDateFragment})\\s*(?:~|∼|～|부터)\\s*(?:재해|사고|상병|질병)(?:\\s*발생|\\s*발병)?일\\s*(?:까지)?`,'gim');
  const labeledBulletExactRange=new RegExp(`(?:^|\\n)\\s*[-·]\\s*(${dateFragment})\\s*[-–—]\\s*(${dateFragment})(?:\\s*까지)?`,'gim');
  const twoDigitExactWorkRange=/(?<!\d)['’]?(\d{2})\s*[.]\s*(\d{1,2})\s*[.]\s*(\d{1,2})[.]?\s*(?:~|∼|～|부터)\s*['’]?(\d{2})\s*[.]\s*(\d{1,2})\s*[.]\s*(\d{1,2})[.]?\s*(?:까지)?[^\n]{0,100}?(?:근무|재직|종사)(?:하|해|했|한|함|하였다|하였)?/gi;
  const subjectTildeEmploymentRange=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?(${dateFragment})\\s*(?:~|∼|～)\\s*(${dateFragment})[^\\n]{0,160}?(?:소속\\s*사업장[^\\n]{0,40}?)?(?:입사하여[^\\n]{0,100}?)?(?:근무|재직|종사)(?:하였|하였다|했|한|함)`,'gi');
  const confirmedLongRoleCareer=new RegExp(`(?:여러\\s*회사(?:의)?\\s*)?(?:구내식당|사업장)[^\\n]{0,100}?([가-힣A-Za-z· ]{0,40}?${occupationEnding})\\s*으?로\\s*(${durationPattern})\\s*(?:이상|넘게)[^\\n]{0,60}?근무`,'gi');
  const explicitTotalWorkCareer=new RegExp(`(?:업무|작업)(?:를|을)?\\s*총\\s*(${durationPattern})\\s*(?:동안|간)?\\s*(?:수행|담당|근무|재직|종사)?`,'gi');
  const annualWorkDuration=new RegExp(`(?:(?:근무|재직|종사)(?:하|해|했|한|함|였|였으나)?[^\\n]{0,70}?(?:매년|연간)\\s*(${durationPattern})|(?:매년|연간)\\s*(${durationPattern})[^\\n]{0,70}?(?:근무|재직|종사))`,'gi');
  const claimantRoleDuration=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,280}?(${durationPattern})\\s*(?:동안|간)[^\\n]{0,100}?((?:생산직|사무직|관리직)|[가-힣A-Za-z·,/ ]{1,50}?${occupationEnding})\\s*으?로\\s*(?:근무|재직|종사)(?:하|해|했|한|함|하였|하였다|해\\s*오|해오)`,'gi');
  const claimantRoleBeforeQualifiedDuration=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,220}?((?:생산직|사무직|관리직|착암공)|[가-힣A-Za-z·,/ ]{1,50}?${occupationEnding})\\s*으?로\\s*(${durationPattern})\\s*(이상|넘게)\\s*(?:근무|재직|종사)(?:하|해|했|한|함|하였|하였다)`,'gi');
  const claimantWorkplaceDuration=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?(${durationPattern})\\s*(?:동안|간)[^\\n]{0,100}?(?:업체|회사|사업장|공장|현장)(?:들)?에서\\s*(?:근무|재직|종사)(?:하|해|했|한|함|하였|하였다|해\\s*오|해오)`,'gi');
  const claimantDurationTask=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,220}?(${durationPattern})\\s*(?:동안|간)[^\\n]{0,140}?(?:근무|재직|종사)(?:하면서|하며|하여|해)[^\\n]{0,80}?([가-힣A-Za-z·,/ ]{2,70}?(?:업무|작업))(?:\\s*등)?(?:을|를)?\\s*(?:수행|담당)(?:하였|하였다|했|한|함)`,'gi');
  const footnotedClaimantDurationTask=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,220}?((?:약\\s*)?\\d{1,2}\\s*년(?:\\s*\\d{1,2}\\s*(?:개월|월))?|(?:약\\s*)?\\d{1,3}\\s*개월)\\s*\\d{1,3}\\)\\s*(?:동안|간)\\s*([^\\n]{1,80}?(?:업무|작업))(?:에|를|을)?\\s*(?:근무|재직|종사|수행|담당)(?:하|해|했|한|함|하였|하였다|하면서)`,'gi');
  const experiencedRoleDuration=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?(${durationPattern})\\s*(?:동안|간)?\\s*(?:근무|재직|종사)(?:하였|하였다|해\\s*온|해온|한)\\s*([가-힣A-Za-z· ]{0,40}?${occupationEnding})\\s*으?로`,'gi');
  const claimantTaskBeforeDuration=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?(?:입사|채용)(?:하여|해|한\\s*후|된\\s*후)?\\s*([가-힣A-Za-z·,() ]{2,90}?(?:업무|작업))(?:을|를)\\s*${durationPattern}\\s*(?:동안|간)\\s*(?:수행|담당)(?:하였|하였다|했|한|함|하여\\s*왔|해\\s*왔|하여왔|해왔)`,'gi');
  const claimantWorkedDaysAfterEntry=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,220}?(?:입사|채용)(?:하여|해|한\\s*후|된\\s*후)?\\s*(\\d{1,3})\\s*일간\\s*([^\\n]{2,100}?(?:업무|작업))(?:을|를)?\\s*(?:수행|담당)(?:하였|하였다|했|한|함)`,'gi');
  const claimantExposureCareer=new RegExp(`(${durationPattern})\\s*(?:동안|간)[^\\n]{0,70}?(?:광업(?:의)?\\s*)?(?:분진|소음)[^\\n]{0,35}?(?:종사|노출)\\s*경력[^\\n]{0,70}?${personalSubject}(?:의|은|는|이|가|에게|의\\s*경우)`,'gi');
  const claimedCareerStatement=new RegExp(`${personalSubject}(?:는|은|이|가)?[^\\n]{0,120}?(?:진술|주장)(?:은|에\\s*따르면)?[^\\n]{0,120}?(${durationPattern})\\s*(?:동안|간)?\\s*([^\\n]{2,70}?)(?:경력|직력)(?:은|이|가)?\\s*(?:있|된|확인)`,'gi');
  const occupationLabel=/(?:(?:직\s*종(?:\s*및\s*(?:업무|담당업무|직\s*책)|\s*\([^)]*\))?|직\s*급|직\s*책|직\s*무|담당\s*업무(?:\s*\([^)]{1,40}\)|\s*내용)?|업무\s*내용|근무\s*내용|주된\s*업무|종사\s*업무|직\s*업\s*력)\s*[:：]\s*|\(\s*담당\s*업무\s*\)\s*)([^\n]{2,180}?)(?=(?:[가-하]\)\s*(?:청구인|신청인|재해|신체|근로|회식|전체|작업|기타|사업주|소속|주장)|(?:^|\s)[가-하]\)\s*업무|[○ㅇ]\s*(?:입사|재해|근로|작업|업무|증상|진단|근무\s*시간|휴게\s*시간|임금|계약\s*기간|근로\s*형태)|-\s*(?:현\s*사업장|입사|재해|근로|신체|과거|소속|근무시간|휴게시간|사고내용))|\n|$)/gi;
  const sequentialMiningRoles=/선관원으로\s*입사하여[^\n]{0,80}?권양기\s*운전원[^\n]{0,80}?전기수리원[^\n]{0,80}?채탄부를?\s*거쳐[^\n]{0,80}?기계수리원/gi;
  const confirmedWorkerStatusRole=new RegExp(`${personalSubject}(?:는|은|이|가)?[^\\n]{0,120}?((?:환경)?미화원)\\s*으?로[^\\n]{0,80}?근로자(?:임|이다)`,'gi');
  const employmentStatusOccupationLabel=/직\s*종(?:\s*[·ㆍ]\s*(?:종사상\s*지위|고용\s*형태)){1,2}\s*[:：]\s*([^·ㆍ,，\n]{1,80})(?:\s*[·ㆍ]\s*[^\n]{1,120})?/gi;
  const employmentTypeAndOccupationLabel=/고용\s*형태\s*및\s*직\s*종\s*[:：]\s*([^\n]{1,80}?)(?=\s*\d+\)\s*(?:근무\s*형태|근무\s*시간|임금)|\n|$)/gi;
  const entryDateAndOccupationLabel=new RegExp(String.raw`(?:입사|채용)\s*일자?\s*및\s*직\s*종\s*[:：]\s*${dateFragment}\s+(?:[○●□◇☆♡♧♤△]{2,}[가-힣A-Za-z0-9()]*\s+)?([가-힣A-Za-z· ]{0,40}?${occupationEnding})(?=\s*(?:[가-하]|\d+)\)|\n|$)`,'gi');
  const unpunctuatedOccupationLabel=/직\s*종\s+([가-힣A-Za-z· ]{1,50}(?:\([^)\n]{1,50}\))?)(?=\s*(?:으?로|[,，]|총\s*\d|근무|재직|종사))/gi;
  const entryProductionProcess=new RegExp(`(?:입사|채용)(?:하여|해|되어|된)[^\\n]{0,180}?([가-힣A-Za-z0-9·/ ]{1,40}부)\\s+([가-힣A-Za-z0-9·/() ]{1,50}공정)에서\\s+([^\\n]{2,100}?(?:작업|업무))(?:\\s*등)?\\s*\\(\\s*이하[^)\\n]{0,100}\\)`,'gi');
  const objectiveRoleTenure=new RegExp(`객관적(?:인)?\\s*자료로\\s*(?:입증|확인)된\\s*${personalSubject}의\\s*([가-힣A-Za-z· ]{1,50}?${occupationEnding})\\s*업무\\s*종사\\s*기간`,'gi');
  const subjectHiredRole=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,160}?${dateFragment}[^\\n]{0,130}?(?:에\\s*([가-힣A-Za-z· ]{1,45}?${occupationEnding})\\s*으?로\\s*(?:입사|채용)|(?:입사|채용)(?:하여|해|되어)\\s*([가-힣A-Za-z· ]{1,45}?${occupationEnding})\\s*으?로)`,'gi');
  const subjectRoleBeforeDatedEntry=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,160}?${dateFragment}[^\\n]{0,80}?([가-힣A-Za-z· ]{1,45}?${occupationEnding})\\s*으?로\\s*(?:입사|채용)`,'gi');
  const supplementalNarrativeRole=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,280}?([가-힣A-Za-z· ]{1,60}?${supplementalOccupationEnding})\\s*으?로\\s*(?:근무|재직|종사|입사|일하)`,'gi');
  const subjectRoleBeforeEntry=new RegExp(`${personalSubject}(?:는|은|가|이)?\\s*([가-힣A-Za-z· ]{1,50}?${occupationEnding})\\s*으?로\\s*[,，]?\\s*${dateFragment}[^\\n]{0,80}?(?:입사|채용)`,'gi');
  const subjectAffiliatedRole=new RegExp(`${personalSubject}(?:\\s*\\([^\\n)]{0,80}\\))?(?:는|은|가|이)?[^\\n]{0,220}?(?:회사|사업장|공장|광업소|탄광|기관|공단|지자체|○{2,})\\s*소속\\s*([가-힣A-Za-z· ]{1,50}?${occupationEnding})\\s*으?로\\s*(?:근무|재직|종사)`,'gi');
  const labeledPerformedTask=/(채탄\s*[\/]\s*발파\s*작업)(?:을|를)\s*수행하였(?:으며|고|다)/gi;
  const assignedCurrentTask=/(?:전직|전환|발령)(?:되어|된|을\s*받아)?[^\n]{0,140}?((?:공병\s*투입[^\n]{0,50}?폐기물\s*압축)(?:\s*업무|\s*작업)?)(?:을|를)\s*수행(?:하였|하였다|했|한)/gi;
  const namedWorkerEntryIncident=new RegExp(`(?:소외\\s*\\d+|고인|망인)(?:은|는|이|가)?[^\\n]{0,260}?(${dateFragment})\\s*(?:경\\s*)?[^\\n]{0,160}?(?:입사|채용)(?:하여|해)[^\\n]{0,120}?([가-힣A-Za-z·,/ ]{2,90}?(?:업무|작업))(?:에|를|을)\\s*(?:종사|수행|담당)(?:하였|하였다|했|한|하여\\s*오다|해\\s*오다|하여\\s*오던)[^\\n]{0,320}?(${dateFragment})[^\\n]{0,180}?(?:업무|작업)[^\\n]{0,120}?(?:하던|수행하던)\\s*중[^\\n]{0,800}?(?:이\\s*사건\\s*사고|사고|재해)`,'gi');
  const confirmedReviewedTask=new RegExp(`업무내용\\s*검토\\s*결과[^\\n]{0,180}?${durationPattern}\\s*(?:동안|간)[^\\n]{0,100}?([가-힣A-Za-z·,/ ]{2,70}?(?:업무|작업))(?:를|을)?\\s*(?:한|수행한|담당한)\\s*사실(?:이|을)?\\s*(?:확인|인정)`,'gi');
  const confirmedAssignedTask=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,240}?([가-힣A-Za-z·,/ ]{2,80}?(?:업무|작업))(?:를|을)\\s*담당한\\s*것으로\\s*(?:확인|조사)`,'gi');
  const confirmedSubjectTask=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,220}?(?:(?:입사|채용)(?:하여|해|되어|된\\s*후|한\\s*후)|전환되어)[^\\n]{0,220}?([가-힣A-Za-z·,/ ()]{2,90}?(?:업무|작업))(?:\\s*등)?(?:을|를)?\\s*(?:수행|담당)(?:하는\\s*(?:자|근로자)|한\\s*(?:자|근로자|것으로\\s*(?:확인|조사))|하였|하였다|했|함)`,'gi');
  const subjectEntryPerformedTask=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,260}?(?:입사|채용|고용)(?:하여|해|되어|된|한)?[^\\n]{0,180}?([가-힣A-Za-z0-9·,/ ()의및]{2,100}?(?:업무|작업))(?:\\s*등)?(?:을|를)?\\s*(?:(?:수행|담당)(?:하던|하고\\s*있는|하였|하였다|했|한|함)|하(?:다가|였|였다|고\\s*있는|던))`,'gi');
  const workplacePerformedTask=/(?:판매점|회사|사업장|공장|광업소|탄광|현장|아파트|병원|학원|아카데미)에서\s*([^\.\n]{2,100}?(?:업무|작업))(?:를|을)\s*(?:하였|하였다|했|한|함|수행|담당)/gi;
  const subjectTaskOccupation=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,260}?([가-힣A-Za-z0-9·,/ ()의및]{2,90}?(?:업무|작업))(?:에|을|를)\\s*(?:종사|수행|담당)(?:하|해|했|한|함|하며|하면서|하였다|하였)`,'gi');
  const sequentialPerformedTasks=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,200}?입사(?:하여|해)[^\\n]{0,160}?([가-힣A-Za-z0-9·,/ ()의및]{2,80}?업무)(?:를|을)\\s*수행하여\\s*오다가[^\\n]{0,180}?([가-힣A-Za-z0-9·,/ ()의및]{2,80}?업무)(?:를|을)\\s*수행`,'gi');
  const sequentialPerformedTasksDirect=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,200}?입사(?:하여|해)[^\\n]{0,160}?([가-힣A-Za-z0-9·,/ ()의및]{2,80}?업무)(?:를|을)\\s*수행하다가[^\\n]{0,180}?([가-힣A-Za-z0-9·,/ ()의및]{2,80}?업무)(?:를|을)\\s*수행`,'gi');
  const sequentialMiningRoleHistory=/선관원으로\s*입사하여[^.\n]{0,80}?권양기\s*운전원[^.\n]{0,80}?전기수리원[^.\n]{0,80}?채탄부[^.\n]{0,80}?기계수리원/gi;
  const datedBulletTask=/-\s*(?:19|20)\d{2}[^\n]{0,180}?[:：]\s*([가-힣A-Za-z0-9·,/ ()의및]{2,80}?업무)\s*담당/gi;
  const claimantStatedCareerRole=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,100}?(?:진술상|진술에\\s*따르면)[^\\n]{0,100}?(?:19|20)\\d{2}\\s*년?\\s*부터\\s*([가-힣A-Za-z· ]{1,40}?${occupationEnding})\\s*으?로\\s*(?:일(?:을|하기)?\\s*시작|근무를?\\s*시작)`,'gi');
  const investigatedDuty=new RegExp(`담당\\s*업무(?:는|가)\\s*[:：]?\\s*([가-힣A-Za-z·,/ ]{1,60}?${occupationEnding})\\s*으?로\\s*(?:조사|확인)(?:되|하)`,'gi');
  const narrativeRole=new RegExp(`(?:원고|신청인|청구인|재해자|피재자|망인|근로자|소외\\s*\\d+|○+)(?:는|은|가|이|을|를)?[^\\n.]{0,120}?(?:소속\\s+)?([가-힣A-Za-z· ]{1,40}?${occupationEnding})\\s*[’”"']?(?:으?로서|으?로\\s*(?:근무|재직|종사|고용|채용|입사|일하|업무)|\\s*업무(?:를)?\\s*(?:수행|담당))`,'gi');
  // 판결문은 날짜의 마침표 때문에 일반 문장 경계 패턴이 중간에서 끊긴다.
  // 날짜 뒤에 실제 과거 근무가 명시된 문장만 별도로 받아 가정·장래 가능성은 제외한다.
  const datedNarrativeRole=new RegExp(`(?:원고|신청인|청구인|재해자|피재자|망인|참가인|소외\\s*\\d+)(?:는|은|가|이|을|를)?[^\\n]{0,100}?(?:19|20)\\d{2}\\s*[.년][^\\n]{0,180}?([가-힣A-Za-z· ]{1,40}?${occupationEnding})\\s*으?로\\s*(?:근무|재직|종사|일하|업무)`,'gi');
  const compositeDayRole=/([가-힣]{2,12}공)\s*,\s*([가-힣]{2,12}공)\s*등의\s*일용직?\s*근로자로\s*근무/gi;
  const workFormRole=new RegExp(`근무형태\\s*[:：]\\s*([^\\n]{2,70}?${occupationEnding}(?:\\([^)]{1,30}\\))?)(?:으?로|[,.。]|$)`,'gi');
  const subjectLabeledRole=new RegExp(`(?:원고|신청인|청구인|재해자|피재자|망인|소외\\s*\\d+)(?:는|은|가|이|을|를)?[^\\n]{0,180}?직종(?:\\s*및\\s*업무)?(?:을|은)?\\s*[:：]?\\s*[‘“"']?([가-힣A-Za-z· ]{1,40}?${occupationEnding})[’”"']?(?:으?로|이었다|이다|[,.;]|\\s)`,'gi');
  const contextualNarrativeRole=new RegExp(`(?:원고|신청인|청구인|재해자|피재자|망인|근로자|소외\\s*\\d+|○+)(?:는|은|가|이|을|를)?[^\\n]{0,240}?(?:등에서|사업장들에서|현장에서|공장에서|회사에서|사업장에서|입사하여|입사해|입사한\\s*(?:뒤|후)|채용되어|고용되어|소속되어)[^\\n]{0,120}?([가-힣A-Za-z· ]{0,35}?${occupationEnding})\\s*[’”"']?(?:으?로서|으?로)\\s*(?:근무|재직|종사|일하|업무)`,'gi');
  const nestedWorkerRole=new RegExp(`(?:원고|신청인|청구인|재해자|피재자|망인|소외\\s*\\d+)(?:는|은|가|이)?[^\\n]{0,100}?(?:근로자|직원)\\s*으?로서\\s*([가-힣A-Za-z· ]{0,35}?${occupationEnding})\\s*으?로\\s*(?:근무|재직|종사)`,'gi');
  const datedBoundaryRole=new RegExp(`(?:19|20)\\d{2}\\s*(?:(?:년(?:\\s*\\d{1,2}\\s*월?)?)|(?:[.]\\s*\\d{1,2}(?:\\s*[.]\\s*\\d{1,2})?))?\\s*[.]?\\s*(?:경)?\\s*(?:부터|까지)\\s*([가-힣A-Za-z○· ]{1,70}?${occupationEnding})\\s*으?로\\s*(?:근무|재직|종사)`,'gi');
  const roleWorkPerformance=new RegExp(`([가-힣A-Za-z· ]{0,35}?${occupationEnding})\\s*으?로서\\s*업무\\s*(?:수행|담당)`,'gi');
  const performedBurdenTask=/(?:하면서|면서|하여|하고|해)\s*([가-힣A-Za-z· ]{1,30}?(?:업무|작업))(?:을|를)\s*하는\s*것으로[^\n]{0,100}?(?:부담|무리)/gi;
  const contractRehireRole=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,160}?([가-힣A-Za-z· ]{1,45}?${occupationEnding})\\s*(?:\\([^\\n)]{1,40}\\))?\\s*으?로\\s*재입사`,'gi');
  const currentMoldRepairTask=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?입사(?:하여|해)[^\\n]{0,100}?${durationPattern}\\s*(?:동안|간)[^\\n]{0,80}?금형\\s*수리[^\\n]{0,50}?연마[^\\n]{0,50}?선반\\s*작업`,'gi');
  const roleWorkedEach=new RegExp(`([가-힣A-Za-z· ]{0,45}?${occupationEnding})\\s*으?로\\s*각각\\s*(?:근무|재직|종사)`,'gi');
  const performedDutyPerson=/([가-힣A-Za-z· ]{2,60}?(?:업무|작업))(?:를|을)\s*수행하던\s*(?:사람|자|근로자)/gi;
  const subjectWorkedPersonRole=new RegExp(`${personalSubject}(?:는|은|가|이)?\\s*([가-힣A-Za-z· ]{1,70}?${occupationEnding})\\s*으?로\\s*(?:근무|재직|종사)하던\\s*(?:사람|자|근로자)`,'gi');
  const subjectMultiWorkedPersonRole=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,100}?((?:[가-힣A-Za-z· ]{1,35}?${occupationEnding})(?:\\s*[,，]\\s*[가-힣A-Za-z· ]{1,35}?${occupationEnding})*)\\s*등?으?로\\s*(?:근무|재직|종사)(?:한|하던)\\s*(?:사람|자|근로자)`,'gi');
  const subjectRoleBeforeDatedWork=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,120}?([가-힣A-Za-z· ]{1,50}?${occupationEnding})\\s*으?로\\s*(${dateFragment})\\s*부터\\s*(?:작업|근무|근로)(?:을|를)?\\s*(?:해\\s*오다가|하여\\s*오다가|하다가|하던\\s*중)`,'gi');
  const roleDurationWorked=new RegExp(`([가-힣A-Za-z· ]{0,55}?${occupationEnding})\\s*으?로\\s*(?:약\\s*)?(${durationPattern})\\s*(?:정도|가량)?\\s*(?:동안|간)\\s*(?:근무|재직|종사)`,'gi');
  const labeledTaskDescription=/(?:담당\s*업무|주된\s*업무)(?:는|가|은)?\s*[:：]?\s*([^\n]{2,100}?(?:업무|작업))(?:으?로|[,.。]|$)/gi;
  const instructorFacilityTask=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?사업장에서\\s*([^,，\\n.]{2,70}?강사)\\s*[,，]\\s*([^\\n.]{2,90}?시설\\s*관리)\\s*등의?\\s*업무(?:를|을)\\s*(?:담당|수행)(?:하였|하였다|했|한|함)`,'gi');
  const constructionSupervisionTask=new RegExp(`(?:${personalSubject}|원고\\s*\\d+)(?:는|은|가|이)?[^\\n]{0,180}?(?:건설|공사)\\s*현장(?:\\s*\\([^\\n)]{0,160}\\))?(?:에서|에)\\s*([^\\n.]{2,120}?책임\\s*감리)\\s*업무(?:를|을)\\s*(?:담당|수행)(?:하였|하였다|했|한|함)`,'gi');
  const labeledTaskList=/(?:담당\s*업무)(?:는|가|은)?\s*[:：]?\s*((?:[^,，\n]{1,60}?(?:업무|작업|검사))(?:\s*[,，]\s*[^,，\n]{1,60}?(?:업무|작업|검사)){1,8})(?:이었|였)(?:는데|다|음)/gi;
  const sequentialWorkTasks=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?입사(?:하여|해|한\\s*후)?\\s*([가-힣A-Za-z·,/ ()]{2,80}?업무)(?:에|를|을)\\s*종사하다가[^\\n]{0,140}?([가-힣A-Za-z·,/ ()]{2,80}?업무)(?:를|을)\\s*(?:시작|담당|수행)`,'gi');
  const sequentialWorkTasksLoose=/입사하여\s*([^\n]{2,80}?업무)에\s*종사하다가[^\n]{0,180}?([^\n]{2,80}?업무)(?:를|을)\s*시작/gi;
  const taxiPerformedActivity=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,220}?택시\\s*운전(?:\\s*업무)?(?:를|을)\\s*(?:수행|담당)(?:하였|하였다|했|한|함|하여\\s*왔|해\\s*왔|하여왔|해왔)`,'gi');
  const hiredDateOccupation=new RegExp(`(?:채용|입사)\\s*일자\\s*,\\s*직종\\s*[:：]\\s*${dateFragment}\\s*,\\s*([가-힣A-Za-z· ]{1,40}?${occupationEnding})(?=\\s|[-,.;]|$)`,'gi');
  const includedDeceasedRole=new RegExp(`(?:고인|망인)을\\s*포함한\\s*([가-힣A-Za-z· ]{1,30}?${occupationEnding})`,'gi');
  const claimantIncludedRole=new RegExp(`${personalSubject}(?:를|을)\\s*(?:포함한|비롯한)\\s*([가-힣A-Za-z· ]{1,50}?${occupationEnding})(?=\\s*\\d+\\s*명|\\s|[,，])`,'gi');
  const deceasedAliasEmploymentRole=new RegExp(`(?:故\\s*)?○{2,}[^\\n]{0,120}?(?:고인|망인)[^\\n]{0,220}?(?:일용직\\s+)?([가-힣A-Za-z· ]{1,35}?${occupationEnding})\\s*으?로\\s*(?:근로|근무|재직|종사)(?:하|해|했|한|함|하였|하였다)`,'gi');
  const combinedTechnicalRole=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?([가-힣]{2,20})\\s*및\\s*([가-힣]{2,20}기사)로서\\s*업무`,'gi');
  const temporalDirectRole=new RegExp(`(?:(?:19|20)\\d{2}\\s*년\\s*경?까지는?|현재까지|(?:이\\s*사건\\s*)?(?:(?:업무상\\s*)?재해|사고|상병)(?:\\s*(?:의\\s*)?발생)?\\s*(?:당시|시?까지는?|일까지는?))\\s*([가-힣A-Za-z·,/ ]{0,55}?${occupationEnding}(?:\\s*(?:겸|내지)\\s*[가-힣A-Za-z· ]{0,30}?${occupationEnding})?)\\s*(?:으?로서|으?로)\\s*(?:근무|재직|종사|일하|업무)`,'gi');
  const claimantWorksiteRole=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,260}?(?:공사|건설)\\s*현장의?\\s*([가-힣A-Za-z· ]{0,40}?${occupationEnding})\\s*으?로\\s*(?:근무|재직|종사|일하)`,'gi');
  const participantServiceRole=new RegExp(`참가인(?:은|는|이|가)?[^\\n]{0,600}?원고의\\s*([가-힣A-Za-z· ]{1,35}?${occupationEnding})\\s*으?로\\s*(?:근무|재직|종사|일하)`,'gi');
  const claimantTaxiRole=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,700}?((?:개인|법인)?\\s*택시기사)\\s*으?로\\s*일하`,'gi');
  const claimantPlateWorkRole=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?(제관)(?:\\s*\\([^)]{0,100}\\))?[^\\n]{0,50}?업무(?:를|을)?\\s*담당`,'gi');
  const constructionMultiTask=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,500}?보도블[럭록][^\\n]{0,180}?오수관[^\\n]{0,220}?배관공사\\s*보조`,'gi');
  const personalDirectRole=new RegExp(`${personalSubject}(?:는|은|가|이)?\\s*((?:[가-힣A-Za-z·]{1,24}\\s+){0,2}[가-힣A-Za-z·]{0,24}${occupationEnding})\\s*으?로\\s*(?:근무|재직|종사|일하)`,'gi');
  const roleBeforeEntry=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?([가-힣A-Za-z· ]{0,30}?(?:생산직|사무직|관리직|생사직|조리원))\\s*으?로\\s*(?:입사|채용)`,'gi');
  const directRoleSuffix=new RegExp(`([가-힣A-Za-z0-9·,/ ]{1,55}?${occupationEnding}(?:\\s*(?:겸|내지)\\s*[가-힣A-Za-z0-9· ]{1,30}?${occupationEnding})?)\\s*(?:으?로서|으?로)\\s*(?:근무|재직|종사|일하|업무)`,'gi');
  const subsequentMedicalRole=/이후\s*([가-힣A-Za-z0-9· ]{2,40}(?:\([^\n)]{1,40}\))?)\s*업무\s*수행/gi;
  const directPrincipalDuty=new RegExp(`${personalSubject}(?:는|은|이|가)?[^\\n]{0,120}?(?:현장|사업장|회사|공장)(?:에서|에)[^\\n]{0,80}?([가-힣A-Za-z0-9·,/ ()]{2,70}?업무)(?:\\s*등)?(?:을|를)?\\s*수행(?:하였|하였다|했|한|함)`,'gi');
  const deniedEmploymentRole=/(?:근로관계|고용계약|채용\s*또는\s*고용계약|근로자로서의\s*지위|근로자에\s*해당|근로를\s*제공)[^\n]{0,80}?(?:성립하지|이루어진\s*사실이\s*없|해당하지|아니라|아니고|보기\s*어렵|볼\s*수\s*없|인정하기\s*어렵)|근로를\s*제공하였다고\s*주장하나[^\n]{0,80}?(?:이유는?\s*없|납득하기\s*어렵)/;
  const rangePattern=new RegExp(`(${dateFragment})\\s*(?:경\\s*)?(?:~|∼|～|부터)\\s*(${dateFragment}|현재|재직\\s*중)\\s*(?:경\\s*)?(?:까지)?([^\\n]{0,180})`,'gi');
  const monthToExactEmploymentRange=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,220}?(${monthDateFragment})(?![ \\t]*[.]?[ \\t]*\\d)\\s*(?:~|∼|～|부터)\\s*(${dateFragment})\\s*까지\\s*([^\\n]{2,100}?(?:공정|업무|작업))(?:에서|에)\\s*(?:근무|재직|종사)(?:하|해|했|한|함|하였|하였다|하던)`,'gi');
  const directEntryToApproximateMonthEnd=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,120}?(${dateFragment})[^\\n]{0,100}?(?:입사|채용)(?:하여|해)[^\\n]{0,70}?그때부터\\s*(${monthDateFragment})\\s*경?\\s*까지[^\\n]{0,140}?([가-힣A-Za-z· ]{1,60}?${occupationEnding})\\s*으?로\\s*(?:근무|재직|종사)`,'gi');
  const labeledVictimEntryEvent=new RegExp(`피재자(?:는|은|이|가)?[^\\n]{0,320}?채용일(?:자)?(?:을|은|이|가)?\\s*[‘“"']?(${dateFragment})[’”"']?[^\\n]{0,360}?재해발생일시(?:를|은|이|가)?\\s*[‘“"']?(${dateFragment})[’”"']?`,'gi');
  const explicitVictimDurationTexts=new Set<string>();
  const rangeWithStatedDuration=new RegExp(`(${dateFragment})\\s*(?:경\\s*)?(?:~|∼|～|부터)\\s*(${dateFragment})\\s*(?:경\\s*)?(?:까지)?\\s*\\(?\\s*(?:근무\\s*기간\\s*[:：]\\s*)?(?:약\\s*)?(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?|[\\d,]{1,6}\\s*일)\\s*(?:동안|간)?\\s*\\)?\\s*([^,，\\n]{0,100})(?=,|，|$)`,'gi');
  const subjectDatedWorkToAccident=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?(${dateFragment})\\s*부터[^\\n]{0,180}?(?:작업|근무|근로)(?:을|를)?\\s*(?:해\\s*오다가|하여\\s*오다가|하다가|하던\\s*중)[^\\n]{0,100}?(${dateFragment})[^\\n]{0,100}?(?:업무상\\s*)?(?:재해|사고)(?:가|를)?\\s*(?:발생|당)`,'gi');
  const subjectEntryToAccident=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,120}?(${dateFragment})[^\\n]{0,180}?입사(?:하여|해)[^\\n]{0,80}?근무하던\\s*중[^\\n]{0,100}?(${dateFragment})[^\\n]{0,150}?(?:발생한\\s*)?(?:업무상\\s*)?재해`,'gi');
  const monthEntryToSymptomOnset=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,120}?(${monthDateFragment})(?![ \\t]*[.]?[ \\t]*\\d)[^\\n]{0,180}?(?:입사|채용)(?:하여|해)[^\\n]{0,120}?(?:근무|재직)하던\\s*중[^\\n]{0,100}?(${dateFragment})[^\\n]{0,180}?(?:증상|증세|통증|마비|구음장애|출혈)(?:이|가|을|를|\\s*등이)?[^\\n]{0,40}?(?:발견|발생|나타|발현)`,'gi');
  const hospitalCaregiverDatedEntry=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,120}?(${dateFragment})(?!\\s*[.]?\\s*(?:출생|생(?!산)))[^\\n]{0,100}?(?:병원|의료원)\\s*간병사로\\s*입사`,'gi');
  const numberedClaimantAssignmentRange=new RegExp(`원고\\s*(\\d+)(?:는|은|가|이)?[^\\n]{0,180}?(${dateFragment})\\s*경?[^\\n]{0,120}?파견되어[^\\n]{0,260}?([^\\n]{2,140}?책임\\s*감리\\s*업무)(?:를|을)\\s*(?:담당|수행)(?:하였|하였다|했|한|함)[\\s\\S]{0,500}?원고\\s*\\1(?:는|은|가|이)?[^\\n]{0,80}?(${dateFragment})[^\\n]{0,180}?(?:충격[^\\n]{0,60}?사고|사고(?:를|가)?\\s*(?:당|발생))`,'gi');
  const subjectStartDutyToDiagnosis=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,160}?(${dateFragment})\\s*부터[^\\n]{0,300}?(?:업무|작업)(?:를|을)?\\s*(?:수행|담당)(?:하던|하는)[^\\n]{0,160}?(${dateFragment})[^\\n]{0,220}?진단(?:을)?\\s*받`,'gi');
  const courtEntryStatement=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,100}?(${dateFragment})[^\\n]{0,260}?입사(?:하여|해|한)[^\\n]{0,420}?(?:근무|재직|종사)하던\\s*(?:사람|자|근로자)(?:이다)?[.]?`,'gi');
  const priorStatedExactRange=new RegExp(`(?:입사\\s*전\\s*근무력|과거\\s*(?:근무력|직력))[\\s\\S]{0,300}?(${dateFragment})\\s*(?:~|∼|～|부터)\\s*(${dateFragment})\\s*(?:까지)?\\s*([^\\n]{1,100}?(?:회사|사업장|업체|공장|현장)(?:에서|에)\\s*(?:근무|재직|종사))\\s*\\(\\s*진술\\s*\\)`,'gi');
  const confirmedImplicitSameMonthRange=new RegExp(`((?:19|20)\\d{2})\\s*년\\s*(\\d{1,2})\\s*월\\s*(\\d{1,2})\\s*일?부터\\s*(\\d{1,2})\\s*일?까지\\s*([^\\n]{1,90}?(?:업무|작업))(?:에|를|을)?\\s*(?:근무|재직|종사)(?:하|해|했|한|함|하였|하였다)[^\\n]{0,90}?(?:기록|이력|자료)[^\\n]{0,50}?(?:확인|인정)`,'gi');
  const confirmedMonthHistoryRange=new RegExp(`((?:19|20)\\d{2})\\s*(?:[.년])\\s*(\\d{1,2})\\s*(?:[.월])?\\s*(?:~|∼|～|부터)\\s*((?:19|20)\\d{2})\\s*(?:[.년])\\s*(\\d{1,2})\\s*(?:[.월])?\\s*(?:까지)?[^\\n]{0,80}?(?:고용보험|산재보험|근로내역|근무\\s*이력)[^\\n]{0,60}?(?:확인|인정)`,'gi');
  const confirmedAssignmentRange=new RegExp(`(${dateFragment})\\s*(?:~|∼|～|부터)\\s*(${dateFragment})\\s*(?:까지)?\\s*([^\\n]{1,80}?)(?:근무지\\s*배치|업무에\\s*배치|작업에\\s*배치)`,'gi');
  const relativeEventEndRange=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?(${dateFragment})\\s*부터\\s*(?:상병|질병|재해|사고)\\s*(?:발생|발병)?\\s*전\\s*날인\\s*(${dateFragment})\\s*까지[^\\n]{0,150}?([가-힣A-Za-z·,/ ()]{2,90}?(?:업무|작업|${occupationEnding}))(?:을|를|으로|로)?\\s*(?:수행|담당|근무|재직|종사)(?:하였|하였다|했|한|함)`,'gi');
  const resumedEmploymentRange=new RegExp(`(${dateFragment})\\s*부터\\s*다시\\s*근무(?:하기)?\\s*시작(?:하여|해)[^\\n]{0,100}?(${dateFragment})\\s*까지\\s*근무한\\s*이력\\s*(?:이\\s*)?(?:확인|인정)(?:되|됨|된다)?`,'gi');
  const statedCareerYearInterval=/(?:총\s*)?(?:[가-힣A-Za-z· ]{0,35}?(?:경력|직력)|입사한\s*지)[^\n]{0,35}?(?:약\s*)?(\d{1,2})\s*(?:~|∼|～|내지)\s*(\d{1,2})\s*년/gi;
  const claimantCareerList=/(?:직업력|근무경력)\s*[-–—:]?\s*(?:재해자|신청인|청구인)의?\s*주장\s*[:：][\s\S]{0,700}?(?=\n\s*(?:\d+[.)]|[가-힣][.)])\s*(?:과거|건강|병력|발병|업무|진료|의학|인정)|$)/gi;
  const elapsedAtWorkplace=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,100}?(?:회사|사업장|업체|공장|현장|○+|□+|△+)(?:에|에서)\\s*(?:근무|재직|종사)한\\s*지\\s*(${durationPattern})`,'gi');
  const claimantTaskYears=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?([가-힣A-Za-z· ]{2,55}?(?:업무|작업))(?:을|를)?\\s*으?로\\s*(${durationPattern})\\s*(?:이상|넘게|정도|가량)[^\\n]{0,60}?(?:하|해|했|한|함|하다|해오|하여오)`,'gi');
  const compactYearCareerRange=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,160}?((?:19|20)\\d{2})\\s*년?\\s*(?:~|∼|～)\\s*[\'’]?(\\d{2})\\s*년?[^\\n]{0,160}?(?:회사|사업장|업체|공장|현장|광업소|탄광|○+)(?:에서|에)[^\\n]{0,120}?(?:근무|재직|종사|업무|작업|정비|제작|설치|가공)[^\\n]{0,80}?(?:수행|담당|하였|하였다|했|한|함)`,'gi');
  const labeledRange=new RegExp(`(?:입사일자|근무\\s*기간|근무일자|재직\\s*기간|근속\\s*기간|작업기간|(?:현\\s*)?업무\\s*수행기간)\\s*(?:은|이)?\\s*[:：(·\\-–—\\s]*(${dateFragment})\\s*(?:~|∼|～|부터|-)\\s*(${dateFragment})(?:\\s*까지)?\\s*\\)?`,'gi');
  const approximateMonthCareerRange=/((?:19|20)\d{2})\s*[.]\s*(\d{1,2})\s*월?\s*초\s*[-~∼～]\s*((?:19|20)\d{2})\s*[.]\s*(\d{1,2})\s*월?\s*말\s*까지[^\n]{0,120}?(?:업무|작업)(?:를|을)?\s*(?:수행|담당|근무|재직|종사)/gi;
  const assignmentElapsedDuration=new RegExp(`(?:행정실|사무국|부서|부서장|직무|보직|현장|사업장)[^\\n]{0,45}?(?:발령|배치)\\s*(${durationPattern})\\s*만에`,'gi');
  const sameYearStatedWorkdays=/((?:19|20)\d{2})\s*[.]\s*(\d{1,2})\s*[.]\s*(\d{1,2})\s*[.]?\s*(?:~|∼|～)\s*(\d{1,2})\s*[.]\s*(\d{1,2})\s*[.]?일까지\s*(\d{1,3})\s*일간\s*근무/gi;
  const documentedCareerDuration=new RegExp(`(?:(?:산재)?직력정보\\s*\\(\\s*(${durationPattern})\\s*\\)|(?:분진)?종사경력\\s*[:：][\\s\\S]{0,220}?\\(\\s*(${durationPattern})\\s*\\)|(?:광업소\\s*)?근무경력[\\s\\S]{0,260}?\\(\\s*(${durationPattern})\\s*\\)[\\s\\S]{0,160}?(?:노동보험|경력증명서|4대보험|고용보험|직력정보))`,'gi');
  const statedWorkplaceRoleDuration=new RegExp(`(?:동|현|해당)\\s*사업장에서\\s*(?:약\\s*)?(${durationPattern})\\s*(?:동안|간)\\s*([^\\n]{2,100}?)(?:을|를)?\\s*(?:수행|담당|근무|재직|종사)(?:하였|하였다|했|한|함)`,'gi');
  const labeledTenureLine=new RegExp(`(?:근무기간|재직기간|근속기간)\\s*(?:은|는|이|가)?\\s*(?:[:：]|\\()[^\\n]{0,180}?(${durationPattern})\\s*(이상|미만)?`,'gi');
  const labeledSameYearDateRange=/(?:근무기간|재직기간|근속기간)\s*(?:은|는|이|가)?\s*[:：]?\s*((?:19|20)\d{2})\s*[./년-]\s*(\d{1,2})\s*[./월-]\s*(\d{1,2})\s*[.]?\s*(?:~|∼|～)\s*(\d{1,2})\s*[./월-]\s*(\d{1,2})\s*[.]?/gi;
  const entryToEvent=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,50}?(${dateFragment})(?!\\s*[.]?\\s*(?:출생|생(?!산)))[^\\n]{0,160}?(?:입사|채용)[^\\n]{0,180}?(?:근무하던|재직하던)\\s*중[^\\n]{0,100}?(${dateFragment})[^\\n]{0,300}?(?:재해|사고|증상|상병|진단|발병|쓰러)`,'gi');
  const subjectRangeToNamedEventDate=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,100}?(${dateFragment})\\s*(?:경)?\\s*부터[^\\n]{0,120}?(?:재해|사고|상병|질병)(?:이|가)?\\s*(?:발생|발병|진단)한\\s*(${dateFragment})\\s*까지[^\\n]{0,180}?(?:근무|재직|종사)(?:하|해|했|한|함|하였다|하였)`,'gi');
  const datedEmploymentToEvent=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,100}?(${dateFragment})\\s*(?:경)?\\s*부터[^\\n]{0,240}?(?:회사|사업장|공장|광업소|탄광|지사|본사|현장)(?:에서|에|의)?[^\\n]{0,260}?(?:근무|재직|종사)(?:하|해|했|한|함|하다가|하였다|하였)[\\s\\S]{0,1200}?(${dateFragment})(?:(?!${dateFragment})[^\\n]){0,100}?(?:사망(?:한|하였|했)|(?:재해|사고)(?:를|가)?\\s*(?:당|발생)|(?:상병|질병)(?:이|가)?\\s*(?:발병|진단)|발병|진단)`,'gi');
  const ownerOperationToEvent=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,100}?(${dateFragment})\\s*부터[^\\n]{0,180}?(?:회사|사업장|업체)[^\\n]{0,80}?(?:를|을)?\\s*운영[^\\n]{0,100}?사업주(?:로서)?[^\\n]{0,180}?(${dateFragment})[^\\n]{0,120}?(?:후송|쓰러|사망|(?:재해|사고)(?:를|가)?\\s*(?:당|발생)|(?:상병|질병)(?:이|가)?\\s*(?:발병|진단)|발병|진단)`,'gi');
  const entryToExit=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,80}?(${dateFragment})(?!\\s*[.]?\\s*(?:출생|생(?!산)))[^\\n]{0,120}?(?:입사|채용)[^\\n]{0,160}?(${dateFragment})\\s*(?:경)?까지[^\\n]{0,100}?(?:근무|재직|종사)(?:하였|하였다|했|한|함)?`,'gi');
  const subjectEntryToExitStatedDuration=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,120}?(${dateFragment})(?!\\s*[.]?\\s*(?:출생|생(?!산)))[^\\n]{0,180}?(?:입사|채용)(?:하여|해|되어|된|되었)?[^\\n]{0,180}?(${dateFragment})\\s*(?:경\\s*)?퇴사\\s*시\\s*까지\\s*(?:약\\s*)?(${durationPattern})\\s*(?:동안|간)?\\s*([^\\n]{2,120}?(?:업무|작업))(?:를|을)?\\s*(?:수행|담당)(?:하던|하였|하였다|했|한|함)`,'gi');
  const subjectEmploymentRangeWithDuty=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,100}?(${dateFragment})(?!\\s*[.]?\\s*(?:출생|생(?!산)))[^\\n]{0,100}?(?:입사|채용)(?:하여|해|되어|된|되었)?[^\\n]{0,100}?(${dateFragment})\\s*(?:경)?까지\\s*([^\\n]{2,100}?(?:업무|작업))\\s*(?:을|를)?\\s*(?:수행|담당)(?:한|하였|하였다|했|함)[^\\n]{0,50}?(?:확인|인정)`,'gi');
  const yearEmploymentRange=new RegExp(`(?:${personalSubject}|소외\\s*\\d+)(?:는|은|가|이)?[^\\n]{0,100}?((?:19|20)\\d{2})\\s*년?\\s*(?:경)?\\s*부터[^\\n]{0,180}?((?:19|20)\\d{2})\\s*년?\\s*(?:경)?\\s*까지[^\\n]{0,180}?([가-힣A-Za-z· ]{0,40}?${occupationEnding})(?:\\s*등)?\\s*으?로\\s*(?:근무|재직|종사)(?:하|해|했|한|함|하였다|하였)`,'gi');
  const subjectActivityRange=new RegExp(`(?:${personalSubject}|○{2,})(?:는|은|가|이)?[^\\n]{0,180}?(${flexibleDateFragment})\\s*(?:경|무렵|도)?\\s*부터\\s*(${flexibleDateFragment})\\s*(?:경|무렵)?\\s*까지[^\\n]{0,220}?(?:(?:근무|재직|종사)(?:하였|하였다|했|한|하다가|하다|하며|하면서|해\\s*온|해온)|(?:업무|작업|근로|노무|용접|채탄|굴진|전차|크레인|선로정비|상담|청소|가공|운전|굴착|분진)[^\\n]{0,60}?(?:수행|담당|하였|하였다|했|한|하며|하면서))`,'gi');
  const closedBetweenCareerClause=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,1600}?(?:근무|재직|종사)(?:하였|하였다|했|한|하다가|하다|하며|하면서|하였던|했던)`,'gi');
  const multiCareerClause=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,1500}?(?:각\\s*)?(?:업무|작업)?\\s*(?:수행|종사)(?:하였|하였다|했|한)(?:고|는데|으며|사실|[.。])`,'gi');
  const repeatedActivityCareer=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?${flexibleDateFragment}\\s*(?:경|도)?\\s*부터\\s*${flexibleDateFragment}\\s*(?:경)?\\s*까지[^\\n]{0,220}?(?:업무|작업|용접|채탄|굴진|운전|정비|청소|분진)[^\\n]{0,80}?(?:수행|담당|하였|하였다|했|한)[^\\n]{0,260}?${flexibleDateFragment}\\s*(?:경|도)?\\s*부터\\s*${flexibleDateFragment}\\s*(?:경)?\\s*까지[^\\n]{0,220}?(?:업무|작업|용접|채탄|굴진|운전|정비|청소|분진)[^\\n]{0,80}?(?:수행|담당|하였|하였다|했|한)`,'gi');
  const claimantComparativeCareer=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?${flexibleDateFragment}\\s*(?:경|도)?\\s*부터\\s*${flexibleDateFragment}\\s*(?:경)?\\s*까지[^\\n]{0,1000}?${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?${flexibleDateFragment}\\s*(?:경|도)?\\s*부터\\s*${flexibleDateFragment}\\s*(?:경)?\\s*까지[^\\n]{0,260}?(?:수행|담당|종사|근무)(?:하였|하였다|했|한)`,'gi');
  const reviewedCurrentWorkplaceCareer=new RegExp(`직업력\\s*검토\\s*결과[^\\n]{0,240}?(${durationPattern})\\s*간?\\s*(?:현재|현)\\s*사업장[^\\n]{0,160}?(?:직력|근무\\s*이력|근무\\s*경력)(?:이|은|는)?\\s*(?:확인|파악)(?:되|하|됨|함)`,'gi');
  const reviewedObjectiveCareer=new RegExp(`(?:직업력|근무력|경력)\\s*검토\\s*결과[^\\n]{0,300}?(${durationPattern})\\s*(?:이상|넘게)?\\s*(?:의|간)?[^\\n]{0,100}?(?:직력|근무\\s*기간|근무경력|경력)(?:은|는|이|가)?\\s*(?:객관적으로\\s*)?(?:확인|인정)(?:되|됨|된|하)`,'gi');
  const labeledCurrentWorkplaceBracketDuration=new RegExp(`재해\\s*사업장\\s*근무기간\\s*[:：][^\\n]{0,220}?\\[\\s*(${durationPattern})\\s*\\]`,'gi');
  const eventTotalCareerDuration=new RegExp(`(?:재해|발병|상병)(?:일|일자|발생일|발병일)?까지\\s*총\\s*(${durationPattern})\\s*(?:동안|간)`,'gi');
  const currentCaseEntryStatedDuration=new RegExp(`(?:이\\s*사건|해당|현|현재)\\s*[^,，\\n]{0,100}?(?:입사|채용)(?:하여|해|한)?[^,，\\n]{0,240}?(?:재해|사고|상병|질병)?\\s*(?:발생|발병|진단)?일(?:인|자)?[^,，\\n]{0,100}?까지\\s*(?:약\\s*)?(${durationPattern})\\s*(이상|넘게)?[^,，\\n]{0,140}?(?:업무|작업)[^,，\\n]{0,60}?(?:근무|재직|종사|수행|담당|하였|하였다|했|한)`,'gi');
  const plainTotalWorkDuration=new RegExp(`총\\s*(?:약\\s*)?(${durationPattern})\\s*(이상)\\s*(?:동안|간)?\\s*(?:근무|재직|종사|업무|작업)`,'gi');
  const reviewedTotalWorkDuration=new RegExp(`업무내용\\s*검토\\s*결과[^\\n]{0,180}?(${durationPattern})\\s*(?:동안|간)[^\\n]{0,180}?(?:회사|사업장|공장|현장|광업소|탄광)(?:에서|에)[^\\n]{0,160}?(?:근무|재직|종사|업무|작업)`,'gi');
  const priorSameWorkDuration=new RegExp(`입사(?:하기)?\\s*전(?:에도)?\\s*(${durationPattern})\\s*(?:동안|간)[^\\n]{0,80}?(?:같은|동일한|이러한)\\s*(?:업무|작업)(?:를|을)?\\s*(?:한\\s*적|수행|종사|근무)`,'gi');
  const confirmedSameWorkTotalDuration=new RegExp(`(?:치료|진단|발병)[^\\n]{0,100}?전에\\s*(${durationPattern})\\s*간\\s*(?:이러한|같은|동일한)\\s*(?:업무|작업)(?:를|을)?\\s*(?:하였|하였다|했|한|수행)`,'gi');
  const yearsAgoConfirmedCareer=/(?:과거\s*)?(?:약\s*)?(\d{1,2})\s*년\s*전부터[^\n]{0,240}?(?:목수|기사|기능공|작업자|종사자|관리사|감시원)로\s*근무하였던\s*것으로\s*확인/gi;
  const observedDetailedDutyPatterns:Array<[RegExp,string]>=[
    [/(?:피재자|재해자)[^\n]{0,180}?레미콘\s*운반도급\s*계약[^\n]{0,120}?특수형태근로종사자/i,'레미콘 운반 특수형태근로종사자(지입차주)'],
    [/타이어를?\s*제작하기\s*위해서[\s\S]{0,500}?스틸체파[\s\S]{0,500}?비드\s*장착[\s\S]{0,500}?나일론체파[\s\S]{0,700}?(?:드럼|카커스)\s*교체/i,'타이어 성형공정'],
    [/석공\s*근로자로서의\s*근무기간/i,'석공'],
    [/직업력\s*검토\s*결과[^\n]{0,120}?형틀\s*목공\s*종사자/i,'형틀목수'],
    [/서비스센터의?\s*수리\s*정확도[^\n]{0,100}?고객만족도\s*정리[·ㆍ\s]*분석[^\n]{0,100}?기술지원업무/i,'서비스센터 수리 정확도·고객만족도 정리·분석·기술지원업무'],
    [/(?:원고|망인)[^\n]{0,180}?본사\s*혁신기획실(?:로|에서)[\s\S]{0,500}?혁신기획실\s*차장(?:협의회|들은|들이)/i,'혁신기획실 차장'],
    [/스프레이\s*보조\s*및\s*스프레이\s*작업을\s*수행[^\n]{0,900}?파워툴크리닝\s*작업/i,'스프레이 보조 및 스프레이 작업'],
    [/장기간\s*건설현장\s*형틀목수로\s*업무[\s\S]{0,1000}?노동조합\s*조직차장으로\s*근무/i,'노동조합 조직차장·형틀목수'],
    [/창호\s*제품\s*부속\s*부착\s*및\s*포장\s*작업[\s\S]{0,1200}?시너로\s*닦고[\s\S]{0,700}?문짝을\s*달아[\s\S]{0,500}?(?:운반|적재)/i,'창호 부속부착·포장·운반·적재'],
    [/산불감시원으로\s*근무/i,'산불감시원'],
    [/어린이집\s*보육교사로서\s*업무/i,'어린이집 보육교사'],
    [/한식목수로\s*근무/i,'한식목수'],
    [/시스템\s*서포트\s*설치원[\s\S]{0,260}?내장\s*목수로\s*근로/i,'시스템서포트 설치·내장목수'],
    [/내장\s*목수로\s*(?:근무|근로)/i,'내장목수'],
    [/형틀\s*목수로\s*(?:근무|업무)/i,'형틀목수'],
    [/인테리어\s*목수\s*업무/i,'인테리어 목수'],
    [/피부관리사로\s*근무/i,'피부관리사'],
    [/요양관리사로\s*근무/i,'요양관리사'],
    [/포장공사에[^\n]{0,100}?입사하여\s*목수로\s*근무[\s\S]{0,900}?유로폼[\s\S]{0,500}?거푸집\s*조립/i,'건설현장 거푸집 목수'],
    [/일용직\s*목수로\s*근무[\s\S]{0,240}?(?:형틀\s*제거|거푸집\s*및\s*슬라브\s*설치)/i,'형틀목수'],
    [/(?:건설|공사)현장[^\n]{0,120}?목수로\s*근무/i,'건설현장 목수'],
    [/형틀해체공[^\n]{0,120}?해체\s*작업[\s\S]{0,500}?유로폼[\s\S]{0,300}?비계파이프[\s\S]{0,300}?자재[을를]?\s*정리정돈/i,'건설현장 해체자재 정리'],
    [/산불예방[^\n]{0,100}?진화\s*및\s*뒷불감시[\s\S]{0,220}?산불감시원으로\s*근무/i,'산불감시원'],
    [/재선충\s*고사목(?:의)?\s*방제작업을?\s*수행/i,'재선충 고사목 방제'],
    [/(?:건설|\(\s*사업명\s*생략\s*\))?\s*현장에서\s*철골공으로\s*근무/i,'철골공'],
    [/피부관리사\s*업무는\s*손을\s*많이\s*사용|초보\s*피부관리사로\s*일하/i,'피부관리사'],
    [/차량\s*배차관리\s*및\s*운전기사\s*출퇴근\s*확인[^\n]{0,80}?민원응대/i,'버스 배차·기사 출퇴근·민원응대'],
    [/더덕과\s*도라지\s*등의\s*농산물을\s*선별\s*,\s*포장\s*,\s*세척/i,'농산물 선별·포장·세척'],
    [/홀\s*청소\s*,\s*홀(?:써빙|서빙)\s*,\s*숯불장치\s*(?:셋팅|세팅)[^\n]{0,100}?쓰레기\s*분리수거/i,'한우음식점 홀청소·서빙·숯불세팅'],
    [/건설현장에서\s*형틀목수로\s*약\s*\d{1,2}\s*년/i,'형틀목수'],
    [/플라스틱\s*제품을\s*만드는\s*업체에서\s*장기간\s*근무|직업력\s*[:：]\s*약\s*\d{1,2}\s*년간\s*플라스틱\s*제조업체에서\s*근무/i,'플라스틱 제품 제조'],
    [/자동차\s*부품\s*제조\s*일[^\n]{0,80}?생산\s*반장으로\s*근무/i,'자동차 부품 제조 생산반장'],
    [/자동변속기\s*테스트\s*후?\s*장착[\s\S]{0,600}?리어(?:랙|액)슬[^\n]{0,100}?(?:T\/M|TM)\s*장착[\s\S]{0,600}?라디에이터\s*및\s*지그제작/i,'자동차 구동부품 조립·테스트·라디에이터·지그 제작'],
    [/빗자루를?\s*이용한\s*거리청소[\s\S]{0,300}?꽃\s*심기[\s\S]{0,180}?(?:풀베기|삭초작업)[\s\S]{0,180}?풀뽑기/i,'공공근로 거리청소·꽃길조성·제초'],
    [/(?:신청인|재해자)[^\n]{0,120}?소속으로\s*전화\s*상담\s*업무를?\s*수행(?:하였음이\s*확인|하였|하였다|했|한)/i,'전화상담원'],
    [/(?:현재\s*사업장[^\n]{0,80}?)?고객\s*상담\s*및\s*(?:자료|데이터)\s*정리/i,'고객상담·자료정리'],
    [/센터\s*센터장[\s\S]{0,300}?센터를?\s*총괄[\s\S]{0,300}?(?:클레임|고객만족도|기사현황|처리\s*오더)/i,'서비스·물류센터 센터장·운영총괄'],
    [/장애인들의?\s*이동지원차량\s*운행[\s\S]{0,500}?(?:차량\s*)?탑승(?:과|\s*및)\s*하차를?\s*도우/i,'장애인 이동지원차량 운전·승하차 지원'],
    [/신용평가\s*,\s*기업고객관리[\s\S]{0,180}?기업고객[^\n]{0,80}?신규\s*발굴[\s\S]{0,180}?지점\s*총괄관리/i,'기업금융·신용평가·고객관리·지점 총괄'],
    [/업무\s*\(\s*작업\s*\)\s*내용\s*[:：]\s*학교법인\s*행정실장\s*및\s*사무국장/i,'학교법인 행정실장·사무국장'],
    [/기계장비\s*설치\s*및\s*정비원으로\s*업무/i,'기계장비 설치·정비원'],
    [/산업용\s*히터[^\n]{0,80}?제조[\s\S]{0,1000}?파이프\s*절단[\s\S]{0,700}?열선(?:과|\s*및)\s*마그네슘(?:가루|분말)?\s*충진[\s\S]{0,800}?밴딩[\s\S]{0,500}?용접[\s\S]{0,900}?제품\s*조립/i,'산업용 히터 금속가공·용접·조립'],
    [/일용직(?:\s*근로자)?로[^\n]{0,100}?냉난방기\s*설치기사로\s*근무/i,'냉난방기 설치기사'],
    [/현장\s*입사하여\s*대리석\s*시공업무를\s*수행/i,'대리석 시공'],
    [/초등학교\s*(?:단체)?급식(?:실)?에서[^\n]{0,100}?(?:음식\s*)?조리원|초등학교\s*단체급식\s*조리업무/i,'초등학교 단체급식 조리'],
    [/사상\s*\/\s*그라인더\s*업무|조선소에서\s*사상공으로/i,'조선소 사상·그라인더'],
    [/약\s*22년\s*5개월간\s*절단작업\s*,\s*사상작업\s*,\s*청소작업/i,'조선소 철판 절단·사상·블록 청소·징크도장'],
    [/약\s*23년\s*동안\s*철근공|철근공으로서[^\n]{0,100}?철근\s*결속/i,'철근공'],
    [/포장\s*및\s*침지작업[\s\S]{0,500}?건설현장\s*일용직으로\s*잡부업무/i,'식품 포장·침지·건설현장 잡부'],
    [/기간제근로자로\s*방역(?:업무|\s*작업)을?\s*수행|방역소독기를\s*들고\s*다니며\s*작업/i,'방역'],
    [/공장\s*내\s*환경관련\s*업무와\s*포크레인\s*작업[^\n]{0,80}?회사(?:의)?\s*전반적인\s*관리/i,'공장 관리·환경·포크레인 작업'],
    [/페이로더\s*기사로\s*적재장에서\s*모래를\s*차량에\s*상차/i,'페이로더 운전·모래 상차'],
    [/골판지\s*및\s*종이용기제조업체에서\s*포장접착\s*및\s*벤딩[^\n]{0,80}?적재/i,'골판지 포장접착·밴딩·적재'],
    [/자동차\s*조립공장에서\s*범퍼\s*및\s*(?:해드|헤드)램프\s*장착/i,'자동차 범퍼·헤드램프 조립'],
    [/주유소에서\s*유류\s*배달\s*업무/i,'주유소 유류배달'],
    [/정유설비\s*플랜트배관\s*정비업무/i,'정유설비 플랜트배관 정비'],
    [/수산물[^\n]{0,40}?도소매업체에서[^\n]{0,100}?선별\s*,\s*포장\s*,\s*배송/i,'수산물 선별·포장·배송'],
    [/소속\s*사업장에서\s*용접업무를\s*수행한\s*자/i,'용접'],
    [/재활용품\s*선별정리\s*업무/i,'재활용품 선별·정리'],
    [/수송기기하이테크소재부품[^\n]{0,80}?연구교수로\s*일하면서[^\n]{0,160}?사업단\s*전체\s*실적\s*및\s*실무관리[^\n]{0,100}?대학생\s*지도/i,'연구교수·사업단 실적관리·학생지도'],
    [/자동차\s*조립중[^\n]{0,160}?(?:에어백|AIRBAG)\s*작업/i,'자동차 조립·에어백 장착'],
    [/케이블\s*포설\s*업무/i,'케이블 포설'],
    [/경비업무\s*외[^\n]{0,120}?택배물품\s*수령\s*및\s*관리[\s\S]{0,500}?주차관리[\s\S]{0,500}?재활용품\s*분리\s*및\s*정리/i,'아파트 경비·택배·주차·재활용품 관리'],
    [/1톤\s*트럭을\s*운전[^\n]{0,100}?폐기물\s*쓰레기를\s*수거[^\n]{0,100}?트럭\s*위로\s*쓰레기를\s*던져\s*올리/i,'1톤 트럭 운전·폐기물 수거·상차'],
    [/퇴사일까지\s*용접공으로\s*근무/i,'용접공'],
    [/배관\s*작업에\s*관련된\s*부수적인\s*작업[^\n]{0,100}?트레싱\s*작업/i,'배관 트레이싱 보조'],
    [/소속\s*사업장\s*입사하여\s*진료원장으로\s*근무/i,'진료원장'],
    [/과자\s*포장\s*및\s*접착작업[\s\S]{0,800}?소포장[\s\S]{0,800}?제품을[^\n]{0,40}?적치/i,'과자 포장·접착·재포장·적재'],
    [/V\/D\s*공정\s*작업[\s\S]{0,500}?원사를?\s*준비[\s\S]{0,500}?권취[\s\S]{0,700}?제품\s*(?:확인\s*)?검사작업/i,'신소재 V/D 공정·원사 세팅·제품 검사'],
    [/구내식당[^\n]{0,80}?조리원으로\s*30년\s*넘게\s*근무/i,'구내식당 조리원'],
    [/원재료인\s*파이프[\s\S]{0,700}?공파이프\s*절단[\s\S]{0,500}?열선(?:과|\s*및)\s*마그네슘(?:가루|분말)?\s*충진[\s\S]{0,1000}?그라인딩[\s\S]{0,600}?제품\s*조립/i,'산업용 히터 금속가공·용접·조립'],
    [/담당\s*업무\s*[:：][^\n]{0,120}?전기공사\s*,\s*도면\s*및\s*견적\s*,\s*현장관리/i,'전기공사·도면·견적·현장관리'],
    [/직종\s*또는\s*담당업무\s*[:：][^\n]{0,80}?TU공정[\s\S]{0,900}?타이어코드용\s*원사생산/i,'타이어코드 원사생산 TU공정'],
    [/담당\s*업무\s*[:：][^\n]{0,80}?치위생사로[^\n]{0,180}?(?:불소이온도포|스케일링|치과\s*진료)/i,'치위생사'],
    [/자동차\s*정비(?:업체|소)에서\s*도장작업/i,'자동차 정비소 도장'],
    [/입사하여\s*알루미늄\s*인발\s*업무\s*수행/i,'알루미늄 인발'],
    [/입사하여\s*기계수리\s*수행[\s\S]{0,1000}?기계점검\s*및\s*수리/i,'생산기계 점검·수리'],
    [/물류담당으로[^\n]{0,160}?박스\s*운반\s*및\s*정리[\s\S]{0,500}?물류운송\s*및[^\n]{0,80}?상품진열/i,'물류운송·상품진열'],
    [/간호조무사[\s\S]{0,500}?어르신\s*이동\s*업무[\s\S]{0,500}?배변\s*간호/i,'요양센터 간호조무사'],
    [/현장소장으로\s*현장\s*공정\s*업무\s*전반을\s*총괄/i,'건설현장 공정관리 현장소장'],
    [/공사현장에서\s*해체된\s*자재\s*정리정돈[^\n]{0,100}?거푸집\s*해체작업\s*보조/i,'거푸집 해체 보조'],
    [/아파트\s*신축공사\s*현장[\s\S]{0,300}?폼을\s*해체하거나\s*벽체의\s*콘크리트를\s*정리[\s\S]{0,180}?청소작업/i,'아파트 건설현장 해체·청소'],
    [/배관공\s*\(\s*잡부\s*\/\s*보조인력\s*\)[\s\S]{0,300}?공무\s*\(\s*용접공\s*\)/i,'배관공사 보통인부·보조'],
    [/평철\s*사다리\s*및\s*안전난간대\s*제작[\s\S]{0,500}?아크\s*용접기[\s\S]{0,900}?방화문(?:과|\s*및)\s*문틀/i,'철구조물 용접·방화문 제작·설치'],
    [/가로수\s*및\s*녹지대\s*전정\s*,\s*제초\s*,\s*사후관리작업/i,'가로수·녹지대 전정·제초·사후관리'],
    [/고철\s*수집\s*판매업체[\s\S]{0,250}?고철을\s*수집하는\s*업무[\s\S]{0,1800}?산소절단[\s\S]{0,250}?상차/i,'고철 수집·산소절단·상차'],
    [/기념관\s*내부\s*화장실\s*,\s*전시실\s*청소\s*,\s*외부\s*화단\s*정비/i,'기념관 청소·외부 화단정비'],
    [/주방업무\s*및\s*홀\s*지원[\s\S]{0,600}?식재료\s*준비[\s\S]{0,600}?설거지/i,'음식점 주방·홀 지원'],
    [/창호\s*\(\s*샷시\s*\)를\s*사업장에서\s*제작하여\s*현장에서\s*설치/i,'창호(샷시) 제작·설치'],
    [/담당업무\s*[:：][^\n]{0,120}?제품의\s*금속표면\s*처리\s*작업[\s\S]{0,220}?랙킹[\s\S]{0,160}?수세/i,'금속표면 처리·랙킹·세척'],
    [/1일\s*업무내용[\s\S]{0,300}?중식\s*전처리[\s\S]{0,300}?중식조리[\s\S]{0,300}?배식[\s\S]{0,300}?설거지/i,'급식 조리·배식·설거지'],
    [/건설용\s*석재\s*채굴\s*업무/i,'건설용 석재 채굴'],
    [/직업력\s*[:：]\s*식당\s*조리원/i,'식당 조리원'],
    [/소속의\s*시내버스\s*운전기사/i,'시내버스 운전기사'],
    [/조선업\s*곡직작업/i,'곡직'],
    [/가전제품\s*조립\s*업무/i,'가전제품 조립'],
    [/택시\s*운전(?:기사)?\s*업무를?\s*(?:수행|담당)/i,'택시운전기사'],
    [/품질관리\s*업무는\s*없고[\s\S]{0,900}?제품\s*이동\s*업무[\s\S]{0,900}?제품\s*납품\s*업무[\s\S]{0,500}?현장보조\s*업무/i,'제품 이동·납품·현장보조'],
    [/GT\s*거치[\s\S]{0,700}?변형GT\s*복원[\s\S]{0,900}?메인\s*컨베어\s*타이어\s*적재/i,'타이어 거치·복원·적재·컨베이어 조치'],
    [/(?:신청인|재해자)[^\n]{0,100}?벌목공으로\s*일하/i,'벌목공'],
    [/재해자\s*1명만\s*근무[^\n]{0,120}?경비원으로서\s*업무/i,'경비원'],
    [/엔진1부\s*조립1과[\s\S]{0,180}?오일클러[\s\S]{0,180}?엔진블럭/i,'상용엔진 조립·부품 이동'],
    [/맨홀\s*제조\s*및\s*용접\s*보조\s*업무\s*수행/i,'맨홀 제조·용접 보조'],
    [/레이저\s*마킹\s*작업[\s\S]{0,300}?석재용\s*날/i,'석재용 절삭공구 레이저 마킹'],
    [/운전실\s*조작[·ㆍ,\s]*전극연결[·ㆍ,\s]*조정[\s\S]{0,180}?보온재\s*투입[\s\S]{0,180}?합금철\s*투입/i,'설비 운전·전극연결·원료 투입'],
    [/판넬설치공으로\s*작업/i,'판넬설치공'],
    [/신청인은[^\n]{0,240}?미장공으로\s*근무하면서[^\n]{0,220}?업무상\s*질병/i,'미장공'],
    [/과거\s*미장업무를[^\n]{0,220}?다시\s*미장공으로\s*근무/i,'미장공'],
    [/담당\s*업무\s*[:：]\s*진액\s*제조[^\n]{0,160}?(?:천마|석류|양파|양배추)/i,'진액 제조'],
    [/직책\s*및\s*담당업무\s*[:：][^\n]{0,80}?생산팀\s*PM7파트[^\n]{0,80}?신문용지/i,'신문용지 생산(PM7·리와인더·카렌더)'],
    [/담당업무\s*[:：]\s*관리이사[^\n]{0,100}?설계[^\n]{0,100}?입찰분석[^\n]{0,100}?원가계산[^\n]{0,100}?현장소장/i,'관리이사·설계·입찰·원가·현장소장'],
    [/약\s*8개월간\s*마케터[^\n]{0,80}?약\s*6개월간\s*여행\s*매니저[^\n]{0,80}?약\s*3개월간\s*공간\s*매니저[^\n]{0,80}?약\s*4개월간\s*카페\s*매니저/i,'마케터·여행·공간·카페 매니저'],
    [/옥외\s*(?:페|폐)인트\s*방수공사\s*현장에서\s*일용직으로\s*근무/i,'옥외페인트 방수공사 현장 일용직'],
    [/담당업무\s*[:：]\s*○{2,}\s*시내버스\s*28번\s*노선[^\n]{0,30}?버스\s*운행/i,'시내버스 28번 노선 운전'],
    [/직종\s*[:：]\s*25\s*[tT톤]?\s*화물차\s*운전원/i,'25톤 화물차 운전원'],
    [/담당업무\s*[:：][^\n]{0,80}?밧?데리\s*제조공정[^\n]{0,120}?완성포장[^\n]{0,100}?스티커\s*자동\s*부착기\s*조작[^\n]{0,100}?제품\s*외관\s*검사/i,'배터리 완성포장·자동부착기 조작·외관검사'],
    [/담당업무\s*[:：]\s*제조공장의?\s*라인을\s*돌아다니면서\s*품질관리를\s*하는\s*업무[^\n]{0,40}?사무관련\s*업무/i,'제조공장 품질관리·사무'],
    [/담당업무\s*[:：]\s*3-2파트\s*성형업무/i,'성형업무(3-2파트)'],
    [/1996년부터[^\n]{0,100}?진단일까지[^\n]{0,100}?선박도장공으로서\s*업무/i,'선박도장공'],
    [/직위\s*[:：]\s*곡직\s*직장\s*\(팀장\)[\s\S]{0,800}?곡직팀\s*인원\s*및\s*작업관리[\s\S]{0,500}?검사관/i,'곡직팀 작업관리·선박검사 대응'],
    [/담당업무\s*[:：][\s\S]{0,180}?LPG\s*가스[\s\S]{0,400}?가스\s*설비\s*업무[\s\S]{0,1400}?(?:스케치|도면\s*설계)[\s\S]{0,800}?견적/i,'LPG 가스설비 설계·견적·공사관리'],
    [/1988년[^\n]{0,100}?입사이래\s*2009년\s*퇴사[^\n]{0,120}?비료포대를\s*생산[^\n]{0,100}?유기용제를\s*취급/i,'비료포대 생산·유기용제 취급'],
    [/주된업무\s*[:：][^\n]{0,160}?출어선\s*안전지도[^\n]{0,180}?동태파악\s*및\s*위치측정[^\n]{0,180}?구조통신업무/i,'어선 안전지도·상황관제·구조통신'],
    [/주된\s*업무\s*[:：]\s*면\s*삶기/i,'주방 면 삶기'],
    [/담당업무\s*[:：]\s*상차파트\s*현장관리업무[^\n]{0,240}?상차가\s*밀리는\s*직원들\s*지원/i,'상차 현장관리·상차 지원'],
    [/약\s*22년\s*동안\s*화약기사\s*작업/i,'화약기사'],
    [/신체부담\s*업무[\s\S]{0,600}?아파트\s*시설관리[\s\S]{0,1000}?전지작업/i,'아파트 시설관리·조경 전지'],
    [/생산된\s*제품을\s*포장하고\s*상[·ㆍ]?하차[\s\S]{0,900}?포장\s*기계[\s\S]{0,900}?지게차/i,'제품 포장·상하차·기계 모니터링·지게차 운전'],
    [/9년\s*7개월간\s*굴진[^\n]{0,100}?권양\s*\(갱내[^\n]{0,100}?작업/i,'굴진·권양공'],
    [/시내버스\s*운전\s*중[^\n]{0,120}?(?:가드레일|충돌|사고)/i,'시내버스 운전기사'],
    [/건물\s*외벽\s*청소\s*(?:업무|작업)/i,'건물 외벽청소'],
    [/진단일\s*기준\s*약\s*8년가량[^\n]{0,120}?드럼\s*포장[^\n]{0,100}?포장\s*업무/i,'제품·드럼 포장'],
    [/방수공사\s*바닥청소[·ㆍ,\s]*본드접착[·ㆍ,\s]*자재운반\s*업무/i,'방수공사 바닥청소·본드접착·자재운반'],
    [/채탄\s*[,，]\s*굴진\s*[,，]\s*운반\s*등의\s*업무를?\s*수행[^\n]{0,40}?확인/i,'채탄·굴진·운반'],
    [/채탄\s*[,，]\s*배관\s*[,，]\s*보갱\s*등의\s*업무를?\s*수행[^\n]{0,60}?확인/i,'채탄·배관·보갱'],
    [/채탄\s*(?:(?:및|[,，])\s*|\s+)굴진\s*등의\s*(?:업무|근무이력)(?:를|이)?[^\n]{0,30}?(?:수행|확인)[^\n]{0,40}/i,'채탄·굴진'],
    [/채탄\s*등의\s*업무를?\s*수행[^\n]{0,40}?확인/i,'채탄'],
    [/자동차\s*부품을?\s*조립하는\s*업무/i,'자동차 부품 조립'],
    [/담당업무\s*[:：][^\n]{0,40}?경비업무가\s*주\s*업무[^\n]{0,180}?분리수거장[^\n]{0,180}?주차단속/i,'경비·분리수거·청소·주차계도'],
    [/담당업무\s*[:：][^\n]{0,100}?5\s*kg\s*포장[^\n]{0,120}?14\s*kg[^\n]{0,80}?파레트에\s*적재/i,'제품 포장·파레트 적재'],
    [/담당업무\s*[:：]\s*특수형태근로자\s*[-–—]\s*보험설계사/i,'보험설계사'],
    [/(?:재해자|신청인|망인)[^\n]{0,100}?도로보수원으로\s*근무/i,'도로보수원'],
    [/중소형\s*사업부[^\n]{0,100}?재료충진실[\s\S]{0,800}?crucible[^\n]{0,180}?투입단/i,'재료 충진·크루서블 운반'],
    [/잠수\s*준비\s*작업[\s\S]{0,700}?제토\s*,?\s*탐사\s*,?\s*시굴\s*,?\s*발굴\s*작업/i,'수중문화재 잠수·탐사·발굴'],
    [/벨트부착작업[\s\S]{0,700}?트레드\s*부착작업[\s\S]{0,700}?숄더\s*조인트\s*부착작업/i,'타이어 벨트·트레드·숄더 부착'],
    [/캠샤프트라인\s*\(용해공정\)[\s\S]{0,900}?합금철\s*계량\s*및\s*장입[\s\S]{0,500}?출탕/i,'전기로 용해·합금철 투입·출탕'],
    [/장제\s*,\s*치료작업\s*,\s*끌기작업\s*\(운동\)\s*,\s*마분청소작업/i,'경주마 장제·치료·운동·마방청소'],
    [/마방청소[^\n]{0,100}?말놀이\s*운동\s*및\s*말\s*수영[^\n]{0,100}?편자교체작업/i,'경주마 마방청소·운동·수영·편자교체'],
    [/마방구사작업[^\n]{0,100}?말훈련[^\n]{0,100}?장제작업/i,'경주마 훈련·마방청소·장제'],
    [/(?:경주마|마필|말)[^\n]{0,100}?훈련\s*및\s*관리\s*업무/i,'경주마 훈련·관리'],
    [/말을?\s*끌고\s*다니면서\s*운동[\s\S]{0,600}?조마삭[\s\S]{0,600}?발주연습/i,'경주마 운동·조마삭·발주훈련'],
    [/기승훈련[\s\S]{0,600}?(?:사양|마방)관리/i,'경주마 기승훈련·마방관리'],
    [/마체상태확인[\s\S]{0,500}?조교관리[\s\S]{0,500}?사양관리/i,'경주마 조교·사양관리'],
    [/혁신교육지구\s*추진단[^\n]{0,600}?혁신교육지구\s*운영\s*전반\s*관리업무/i,'혁신교육센터 운영관리'],
    [/편의점\s*종원원으로\s*근무[\s\S]{0,500}?손님\s*응대\s*및\s*계산[\s\S]{0,300}?상품입고\s*및\s*정리/i,'편의점 판매·계산·상품관리'],
    [/제조파트\s*\(조립\s*,\s*생산\)[\s\S]{0,500}?철골\s*구조물의\s*부품을\s*조립[\s\S]{0,400}?케이블\s*트레이\s*제작/i,'철골부품 조립·프레스·케이블트레이 제작'],
    [/프로(?:젝|렉)트\s*설계전반에\s*대한\s*관리자로\s*업무/i,'프로젝트 설계관리'],
    [/약\s*5\s*,?\s*000두의\s*양돈\s*사육작업[\s\S]{0,500}?돼지를?\s*돌보고\s*사료를?\s*운반/i,'양돈 사육·사료운반'],
    [/담당업무\s*[:：][^\n]{0,200}?용해\s*부서[\s\S]{0,300}?인사총무팀\s*[-–—]?\s*청소\s*및\s*간식배급/i,'인사총무 청소·간식배급'],
    [/택시[\s\S]{0,1200}?하루\s*24시간\s*영업하여\s*일\s*146\s*,?\s*000원\s*입금/i,'택시운전기사'],
    [/담당\s*업무\s*[:：][^\n]{0,120}?경비업무[^\n]{0,80}?약\s*5\s*,?\s*000세대/i,'아파트 경비'],
    [/파전\s*반죽\s*및\s*파전\s*부치기/i,'파전 반죽·조리'],
    [/돌봄\s*업무\s*근로자/i,'돌봄 근로자'],
    [/담당\s*업무\s*[:：][^\n]{0,50}?선글라스\s*판매\s*및\s*고객\s*응대/i,'선글라스 판매·고객 응대'],
    [/담당\s*업무\s*[:：]\s*도형제\s*칠하는\s*업무/i,'도형제 도장'],
    [/담당\s*업무\s*[:：][^\n]{0,30}?2[.]?5톤\s*운전[^\n]{0,80}?재생재료\s*운반\s*및\s*수집/i,'2.5톤 차량 운전·재생재료 수집·운반'],
    [/담당\s*업무\s*[:：][^\n]{0,80}?방사선과\s*실장으로서[^\n]{0,160}?방사선/i,'방사선과 실장·방사선 검사'],
    [/담당\s*업무\s*[:：]\s*생산포장\s*관리\s*및\s*출퇴근차량\s*운행/i,'생산포장 관리·통근차량 운전'],
    [/담당\s*업무\s*[:：][^\n]{0,80}?Analog\s*Enabling\s*파트장[^\n]{0,180}?기술\s*이슈\s*지원/i,'반도체 아날로그 기술개발 총괄'],
    [/담당\s*업무\s*[:：]\s*밀링기계로\s*기계\s*부품\s*가공/i,'밀링 기계부품 가공'],
    [/담당\s*업무\s*[:：]\s*복합판넬\s*가공\s*조립/i,'복합판넬 가공·조립'],
    [/담당\s*업무\s*[:：]\s*코로나19\s*손실\s*보상업무/i,'코로나19 손실보상'],
    [/담당\s*업무\s*[:：][^\n]{0,80}?금융상무로\s*승진[^\n]{0,120}?금융업무부서\s*총괄\s*및\s*채권회수/i,'금융업무 총괄·채권회수'],
    [/담당\s*업무\s*[:：]\s*1\s*TON\s*DECK\s*조립/i,'데크 조립'],
    [/담당\s*업무\s*[:：][^\n]{0,80}?마트\s*내\s*공산파트[^\n]{0,160}?(?:주류|음료|라면)\s*정리/i,'마트 상품 진열·정리'],
    [/담당\s*업무\s*[:：][^\n]{0,100}?신생아\s*목욕시키기[^\n]{0,180}?기저귀\s*갈기/i,'산후도우미·신생아 돌봄'],
    [/담당\s*업무\s*[:：][^\n]{0,80}?중학교\s*씨름부\s*코치/i,'중학교 씨름부 코치'],
    [/담당\s*업무\s*[:：][^\n]{0,100}?지역\s*시장동향\s*분석[^\n]{0,240}?판매\s*촉진/i,'자동차 판매기획·시장분석'],
    [/직책\s*[:：][^\n]{0,80}?소파\s*배송팀의\s*선임팀장/i,'소파 배송팀장'],
    [/담당\s*업무\s*[:：][^\n]{0,100}?찰떡\s*반죽\s*작업/i,'찰떡 반죽'],
    [/담당\s*업무\s*[:：][^\n]{0,100}?파일\s*천공\s*및\s*항타\s*장비의\s*보조/i,'파일 천공·항타 장비 보조'],
    [/담당\s*업무\s*[:：][^\n]{0,80}?아파트내\s*경비\s*및\s*순찰[^\n]{0,220}?재활용품\s*정리/i,'아파트 경비·택배·재활용·주차관리'],
    [/담당\s*업무\s*[:：]\s*아파트\s*\d+동\s*청소/i,'아파트 청소'],
    [/담당\s*업무\s*[:：][^\n]{0,50}?점장으로\s*홀\s*근무[^\n]{0,100}?배달/i,'매장관리·배달'],
    [/직\s*종\s*[:：][^\n]{0,100}?\/\s*조리\s*및\s*판매/i,'조리·판매'],
    [/담당\s*업무\s*[:：][^\n]{0,80}?할석\s*및\s*미장\s*작업/i,'할석·미장'],
    [/직책\s*[:：][^\n]{0,100}?원자로\s*조종원[^\n]{0,100}?감사실장/i,'원자로 조종원·감사실장'],
    [/직책\s*[:：]\s*정규직\s*,\s*생산기획이사/i,'생산기획이사'],
    [/담당\s*업무\s*[:：][^\n]{0,80}?아연말을\s*호바에\s*붓는\s*작업[^\n]{0,260}?오함마로\s*탱크를\s*두드리는\s*작업/i,'아연말 투입·이송·설비 타격'],
    [/담당\s*업무\s*[:：][^\n]{0,100}?대안학교\s*중학교\s*1학년\s*담임교사[^\n]{0,180}?통학차량\s*운행/i,'대안학교 담임교사·통학차량 운전'],
    [/담당\s*업무\s*[:：][^\n]{0,60}?생산관리\s*담당[^\n]{0,180}?금형교환[^\n]{0,160}?품질검사/i,'생산관리·금형교환·품질검사'],
    [/담당\s*업무\s*[:：][^\n]{0,60}?1톤\s*화물트럭[^\n]{0,160}?대형생활폐기물을\s*운반하고\s*수거/i,'대형생활폐기물 수거·운반'],
    [/담당\s*업무\s*[:：][^\n]{0,100}?성형생산부에서\s*사출작업/i,'사출작업'],
    [/담당\s*업무\s*[:：][^\n]{0,100}?자재\s*운반\s*,\s*제작\s*보조\s*,\s*시공\s*보조/i,'자재운반·제작·시공 보조'],
    [/담당\s*업무\s*[:：][^\n]{0,100}?사출라인에서\s*기계조작을\s*통한\s*성형작업[^\n]{0,160}?고무재단/i,'사출성형·고무재단'],
    [/담당\s*업무\s*[:：][^\n]{0,80}?포트\s*보수작업[^\n]{0,120}?가우징[^\n]{0,100}?CO2\s*용접/i,'포트 보수·가우징·CO₂ 용접'],
    [/담당\s*업무\s*[:：][^\n]{0,120}?가스납품\s*등의\s*업무/i,'가스 납품'],
    [/담당\s*업무\s*[:：][^\n]{0,60}?전동지게차\s*운전업무[^\n]{0,120}?제품\s*상[·ㆍ]?하차/i,'전동지게차 운전·상하차'],
    [/담당\s*업무\s*[:：][^\n]{0,100}?택배차량\s*도착\s*물품\s*하차[^\n]{0,260}?수량\s*체크/i,'의류상품 하차·운반·검수'],
    [/담당\s*업무\s*[:：]\s*건설현장\s*재해예방\s*기술지도\s*업무/i,'건설현장 재해예방 기술지도'],
    [/담당\s*업무\s*[:：][^\n]{0,120}?기초생활수급가구[^\n]{0,100}?정부양곡을\s*배송/i,'정부양곡 배송'],
    [/담당\s*업무\s*[:：][^\n]{0,100}?플라스틱\s*원료\s*선별\s*작업[^\n]{0,120}?절단\s*및\s*분쇄/i,'플라스틱 원료 선별·절단·분쇄'],
    [/(?:신청인|재해자)[^\n]{0,160}?생활\s*Box[^\n]{0,160}?매장에\s*진열[^\n]{0,120}?요양보호사로\s*업무/i,'요양보호사·상품 운반·진열'],
    [/담당\s*업무\s*[:：][^\n]{0,100}?돼지를\s*걸어놓은\s*상태로\s*3등분[^\n]{0,180}?발골\s*,\s*분리\s*작업/i,'돼지 분할·발골'],
    [/담당\s*업무\s*[:：][^\n]{0,80}?1일\s*평균\s*\d+개소\s*내외\s*다중이용시설\s*방역점검/i,'다중이용시설 방역점검'],
    [/과거[^\n]{0,180}?전기공\s*일용직\s*업무를?\s*수행한\s*것으로\s*확인/i,'전기공 일용근로자'],
    [/(?:직업력|근무경력)[\s\S]{0,500}?[/／]\s*자동차\s*정비(?:\s*(?:업무|작업))?(?=\s|$)/i,'자동차 정비'],
    [/(?:원고|신청인|청구인|재해자|피재자)[^\n]{0,160}?자동차\s*정비원으로[^\n]{0,80}?근무(?:하면서|하였|하였다|했|한)/i,'자동차정비원'],
    [/선박\s*도장(?:\s*(?:업무|작업))?/i,'선박도장'],
    [/난방\s*보온공/i,'난방 보온공'],
    [/기계\s*설치\s*및\s*시운전(?:\s*(?:업무|작업))?/i,'기계 설치·시운전'],
    [/\(\s*산재요양기간\s*제외\s*\)\s*간[^\n]{0,50}?지게차\s*운전[^\n]{0,80}?크레인\s*운전[^\n]{0,100}?유지[·ㆍ\-]?보수[·ㆍ\-]?정비/i,'지게차·크레인 운전 및 유지·보수·정비'],
    [/\(\s*산재요양기간\s*제외\s*\)\s*간[^\n]{0,50}?압출기\s*조작원[^\n]{0,160}?불량원단\s*제거[^\n]{0,100}?지게차\s*운전/i,'압출기 조작·포장·불량원단 제거·지게차 운전'],
    [/\(\s*산재요양기간\s*제외\s*\)\s*간[^\n]{0,80}?의장\s*용접(?:\s*(?:업무|작업))?/i,'의장 용접'],
    [/\(\s*산재요양기간\s*제외\s*\)\s*간[^\n]{0,80}?트림\s*조립(?:\s*(?:업무|작업))?/i,'트림 조립'],
    [/도로변\s*잡초\s*제거[\s\S]{0,160}?쓰레기\s*(?:줍기|수거)[\s\S]{0,160}?환경\s*정비/i,'도로변 잡초제거·쓰레기 수거·환경정비'],
    [/해안변\s*환경\s*정비[\s\S]{0,220}?(?:쓰레기|부표|갈대)[\s\S]{0,220}?(?:수거|제거)/i,'해안변 환경정비·쓰레기·부표·갈대 수거'],
    [/(?:관내\s*)?실내\s*및\s*실외\s*방역\s*활동/i,'실내·실외 방역'],
    [/현\s*소속사업장[^.\n]{0,180}?보온\s*,\s*함석\s*제조\s*설치\s*작업/i,'보온·함석 제조·설치'],
    [/건설공사현장[^\n]{0,180}?철골공으로\s*H-?Beam\s*설치/i,'철골공·H빔 설치'],
    [/조리\s*\(\s*회\s*담당\s*주방장\s*\)\s*업무/i,'회 담당 주방장'],
    [/내화물\s*보수\s*업무\s*\(\s*직책\s*[:：]\s*현장반장\s*\)/i,'내화물 보수 현장반장'],
    [/캠샤프트라인\s*\(\s*용해공정\s*\)[\s\S]{0,1400}?합금철\s*계량[\s\S]{0,900}?출탕/i,'전기로 용해·합금철 투입·출탕'],
    [/경주로에서[^.\n]{0,100}?훈련[\s\S]{0,500}?(?:말|마필|경주마)/i,'경주마 훈련·관리'],
    [/골프장\s*및\s*경마장운영업[\s\S]{0,1800}?경주로에서[\s\S]{0,260}?훈련/i,'경주마 훈련·관리'],
    [/마방청소[\s\S]{0,360}?말먹이주기/i,'경주마 마방청소·먹이주기'],
    [/말\s*끌기\s*운동[\s\S]{0,800}?마분\s*수거/i,'경주마 운동·마방청소'],
    [/마필기승훈련[\s\S]{0,900}?마방청소/i,'경주마 기승훈련·마방관리'],
    [/조마삭\s*업무[\s\S]{0,900}?장안\s*업무/i,'경주마 조마삭·장안·기승조교'],
    [/기승조교[\s\S]{0,500}?마필상태확인/i,'경주마 기승조교·마방관리'],
    [/기승이동\s*업무[\s\S]{0,900}?조마삭\s*훈련[\s\S]{0,900}?장제\s*업무/i,'경주마 기승·조마삭·장제·마방관리'],
    [/유로폼운반[\s\S]{0,500}?형틀조립설치/i,'형틀목공'],
    [/마루운동\s*및\s*도마운동[\s\S]{0,500}?링[\s\S]{0,300}?평행봉[\s\S]{0,300}?철봉/i,'체조선수·기구훈련'],
    [/객실\s*정리정돈[\s\S]{0,220}?청소[\s\S]{0,220}?객실관리업무/i,'숙박시설 객실관리·청소'],
    [/어린이\s*하굣길[\s\S]{0,180}?순찰활동[\s\S]{0,120}?교통정리/i,'어린이 하굣길 순찰·교통안전'],
    [/운수부대서비스업[\s\S]{0,900}?여러\s*해운회사의\s*항해사와\s*선장[\s\S]{0,800}?도선업무/i,'도선사'],
    [/건물관리\s*,\s*청소[\s\S]{0,180}?35인승\s*셔틀버스/i,'건물관리·청소·셔틀버스 운전'],
    [/숙박\s*고객\s*접수업무[\s\S]{0,220}?온라인\s*예약\s*접수\s*및\s*관리/i,'숙박시설 고객접수·예약관리'],
    [/사료를?\s*운반하여\s*말먹이를?\s*주는\s*작업[\s\S]{0,500}?조마삭운동/i,'경주마 먹이주기·마방관리·조마삭'],
    [/환자\s*뺨\s*젖히기[\s\S]{0,500}?임시치아\s*제작/i,'치과 진료보조·임시치아 제작'],
    [/지역디자인[\s\S]{0,500}?공기관\s*대행사업의\s*보조업무/i,'지역디자인 사업보조'],
    [/5세반[\s\S]{0,140}?수업보조[\s\S]{0,140}?간식\s*배식[\s\S]{0,140}?통합보육/i,'유치원 수업·배식·통합보육 보조'],
    [/골프장\s*잔디\s*관리원[\s\S]{0,500}?필드관리업무/i,'골프장 잔디·필드관리'],
    [/콩나물국밥[\s\S]{0,80}?조리사\s*업무/i,'콩나물국밥 조리사'],
    [/정보통신학과\s*총괄[\s\S]{0,240}?교육훈련\s*및\s*운영계획/i,'정보통신학과 교육훈련 총괄'],
    [/보험설계사[\s\S]{0,120}?생산성[\s\S]{0,120}?보험가입자\s*유지율[\s\S]{0,260}?지점\s*지도/i,'보험 영업조직·지점 관리'],
    [/포트홀\s*보수[\s\S]{0,260}?도로측구\s*및\s*배수로[\s\S]{0,260}?경계석\s*보수/i,'도로 유지·보수'],
    [/마방\s*청소작업[\s\S]{0,180}?사료[·ㆍ,\s]*건초\s*배급[\s\S]{0,180}?장안작업/i,'경주마 마방청소·사료배급·장안'],
    [/흙을?\s*파내고\s*운반하는\s*작업[\s\S]{0,500}?유적지/i,'문화유적 발굴 보조'],
    [/산림\s*병해충의\s*예찰\s*,?\s*방제[\s\S]{0,80}?산림보호/i,'산림 병해충 예찰·방제'],
    [/도로\s*보수\s*및\s*유지[\s\S]{0,180}?고속도로\s*차단[\s\S]{0,120}?표지판\s*설치[\s\S]{0,120}?청소/i,'도로보수·안전시설 설치·청소'],
    [/형틀목공으로[\s\S]{0,180}?형틀의\s*설치\s*및\s*해체[\s\S]{0,100}?형틀\s*운반/i,'형틀목공'],
    [/협회\s*소속[\s\S]{0,180}?훈련\s*및\s*관리\s*업무[\s\S]{0,700}?경주로/i,'경주마 훈련·관리'],
    [/경주로\s*기승조교[\s\S]{0,600}?마분\s*수거/i,'경주마 기승조교·마방관리'],
    [/고삐잡고[\s\S]{0,260}?경주마\s*몸통[\s\S]{0,650}?마분\s*수거/i,'경주마 운동·손질·마방관리'],
    [/기승조교승격[\s\S]{0,1000}?기승작업[\s\S]{0,240}?사양관리[\s\S]{0,180}?치료작업[\s\S]{0,160}?장제작업/i,'경주마 기승조교·사양·치료·장제'],
    [/[○□◇☆♡♧♤]{2,}\s*의사로\s*입사[\s\S]{0,300}?수술실/i,'의사'],
    [/(?:원고|신청인|청구인|재해자|피재자)[^\n]{0,140}?[○□◇☆♡♧♤]{2,}\s*의사로\s*입사/i,'의사'],
    [/용접\s*및\s*자재수불관리\s*업무를?\s*수행/i,'용접·자재수불관리'],
    [/(?:음식\s*)?조리업무\s*약\s*\d+\s*년/i,'음식 조리'],
    [/도로\s*긴급보수요청[\s\S]{0,500}?보도블[럭록]\s*수리[\s\S]{0,180}?경계석\s*설치[\s\S]{0,180}?배수구\s*정비/i,'도로 긴급보수·경계석·배수구 정비'],
    [/말\s*관리\s*업무\s*수행[\s\S]{0,500}?마방/i,'경주마 관리'],
    [/생활쓰레기를?\s*수집하여\s*소각장에\s*입고[\s\S]{0,400}?1톤\s*트럭[\s\S]{0,300}?5톤\s*트럭/i,'생활쓰레기 수거·운반'],
    [/생활쓰레기를?\s*들어서\s*올려\s*상차[^.\n]{0,160}?(?:반복|수행)/i,'생활쓰레기 수거·상차'],
    [/생산\s*작업\s*총괄책임자인\s*반장으로\s*업무를?\s*수행/i,'생산 작업 총괄책임자·반장'],
    [/조립팀\s*트림E공정[\s\S]{0,300}?샤시A\s*공정[\s\S]{0,300}?TMD\s*공정[\s\S]{0,400}?도어공정/i,'자동차 조립(트림·샤시·도어)'],
    [/프레스로\s*성형한\s*알루미늄[^.\n]{0,80}?캔[^.\n]{0,120}?외관검사[^.\n]{0,120}?완제품박스/i,'알루미늄 캔 외관검사·완제품 운반'],
    [/용접공으로\s*근무[\s\S]{0,220}?의장용품\s*용접업무/i,'선박 의장품 용접공'],
    [/기업대출업무\s*담당[\s\S]{0,500}?고객설득[\s\S]{0,160}?심사/i,'기업대출 실무·고객상담·심사'],
    [/바닥\s*및\s*벽체\s*시멘트\s*작업[\s\S]{0,250}?건물\s*부분\s*도색[\s\S]{0,300}?전기\s*판넬[\s\S]{0,300}?배관\s*누수\s*보완/i,'아파트 시설·전기·배관·조경 보수'],
    [/900톤\s*골리아스\s*크레인\s*샤클\s*체결\s*\/?\s*해체\s*및\s*신호업무/i,'900톤 골리아스 크레인 샤클·신호 기감'],
    [/(?:협력업체[^\n]{0,80}?)?소속\s*일용직으로[^\n]{0,500}?배관공을\s*담당/i,'배관공'],
    [/4대\s*보험\s*이력상[^\n]{0,100}?부터[^\n]{0,80}?펌프카\s*정비\s*업무\s*수행/i,'펌프카 정비'],
    [/(?:원고|신청인|청구인)[^\n]{0,180}?(?:병원|의원)에\s*입사한\s*의사로서/i,'의사'],
    [/(?:원고|신청인|청구인)[^\n]{0,180}?입사하여\s*전무이사로\s*근무/i,'전무이사'],
    [/(?:원고|신청인|청구인)[^\n]{0,180}?입사하여\s*택시운전(?:\([^)]*\))?을\s*해\s*오/i,'택시운전기사'],
    [/(?:원고|신청인|청구인)[^\n]{0,260}?(?:취업|입사)하여[^\n]{0,600}?제품라벨을\s*부착[^\n]{0,300}?불량품을\s*선별[^\n]{0,300}?재포장[^\n]{0,240}?적재/i,'제품 라벨부착·불량선별·재포장·적재'],
    [/(?:망인|고인|재해근로자)[^\n]{0,160}?음식점에\s*주방\s*보조로\s*입사/i,'주방 보조'],
    [/(?:원고|신청인|청구인|재해근로자|망인|고인|소외\s*\d+)[^\n]{0,180}?사업장에서\s*보조사범으로\s*근무/i,'보조사범'],
    [/(?:망인|고인|재해근로자)[^\n]{0,240}?공장\s*및\s*기숙사의\s*마련[^\n]{0,120}?기숙사\s*관리[^\n]{0,180}?전자제품\s*폐기물의\s*수집[^\n]{0,140}?분리\s*작업/i,'공장·기숙사 관리·전자제품 폐기물 수집·분리'],
    [/(?:망인|고인|재해근로자)[^\n]{0,180}?냉장고\s*사업부\s*PM\s*업무/i,'냉장고 사업부 PM'],
    [/(?:신청인|청구인|재해근로자)[^\n]{0,220}?크러셔\s*보조\s*운전원[^\n]{0,180}?크러셔(?:운주)?\s*운전원\s*및\s*수리/i,'크러셔 운전·수리'],
    [/(?:신청인|청구인|재해근로자)[^\n]{0,300}?철골[^\n]{0,120}?나무(?:목재|\s*판넬)[^\n]{0,120}?(?:피스|고정)/i,'철골 목재 고정'],
    [/(?:원고|신청인|청구인|재해근로자)[^\n]{0,320}?입출항(?:할\s*때|시)[^\n]{0,180}?선박\s*로프[^\n]{0,140}?(?:안벽|부두)[^\n]{0,120}?(?:비트|계선주)[^\n]{0,100}?(?:걸어|고정)[\s\S]{0,700}?(?:(?:무거운|무겁[^\n]{0,30}?)\s*)?로프를?[^\n]{0,80}?(?:혼자서?\s*)?(?:당기|당겼)/i,'선박 입출항 로프 계류·당김'],
    [/(?:원고|신청인|청구인|재해근로자)[^\n]{0,180}?(?:병원|의료원)\s*간병사로\s*(?:입사|일하|근무)/i,'병원 간병사'],
    [/담당\s*업무\s*[:：]\s*절단된\s*골판지를?\s*쌓는\s*작업/i,'골판지 적재'],
    [/(?:원고|신청인|청구인|재해근로자)[^\n]{0,180}?입사하여\s*럭비선수로\s*활동/i,'럭비선수'],
    [/전기설비\s*견적[^\n]{0,180}?인사관리[^\n]{0,120}?회계\s*(?:및\s*)?자금관리[^\n]{0,100}?(?:모든\s*업무|업무\s*전반)[^\n]{0,50}?총괄/i,'전기설비 사업주·견적·인사·회계·자금관리 총괄'],
    [/담당\s*업무\s*[:：][^\n]{0,160}?전기설비(?:를|을)?[^\n]{0,100}?점검\s*및\s*유지보수[^\n]{0,100}?전기공사\s*업무/i,'전기설비 점검·유지보수·전기공사'],
    [/담당\s*업무(?:는|은|이|가|\s*[:：])[^\n]{0,100}?기술영업\s*및\s*A\/S[^\n]{0,180}?도서관[^\n]{0,160}?(?:유지보수\s*및\s*A\/S|관리프로그램)/i,'도서관 장비 기술영업·유지보수·A/S'],
    [/(?:원고|신청인|청구인|재해근로자)[^\n]{0,180}?입사하여[^\n]{0,140}?배관파이프\s*연결(?:과|\s*및)\s*볼팅작업[^\n]{0,100}?수행하다가[^\n]{0,80}?부터\s*지게차\s*운전(?:과|\s*및)\s*자재\s*검수작업[^\n]{0,120}?수행/i,'지게차 운전·자재 검수·자재관리']
  ];
  for(const section of searchable){
    for(const match of section.text.matchAll(labeledVictimEntryEvent)){const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);explicitVictimDurationTexts.add(duration.text);durations.push({duration,kind:'current_employment',confidence:'high',priority:190,evidence,searchEligible:true});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'신청서에 명시된 피재자의 채용일부터 재해발생일까지의 근무기간',evidence});}
    // 공식 판정문 표는 "담당업무" 셀 뒤에 기간·부서·업무가 여러 줄로 풀리는 경우가 있다.
    // 한 줄짜리 라벨 정규식만으로는 부서명까지만 읽으므로, 서로 다른 기간에 반복된 실제 검사 업무를 함께 보존한다.
    const vehicleQuality=/승용차품질관리부[\s\S]{0,260}?OK검사\s*\(외관검사\)[\s\S]{0,260}?완성차테스트\s*\(기능검사\)/i.exec(section.text);
    if(vehicleQuality)occupations.push({value:'자동차 외관·기능 품질검사',confidence:'high',priority:124,evidence:evidenceAt(section,vehicleQuality.index,vehicleQuality[0].length)});
    const miningPeriodRole=/기간\s*동안[^\n]{0,100}?광업소\s*(채탄부|선산부|굴진부)에서\s*근로/i.exec(section.text);if(miningPeriodRole)occupations.push({value:miningPeriodRole[1]!,confidence:'high',priority:128,evidence:evidenceAt(section,miningPeriodRole.index,miningPeriodRole[0].length)});
    for(const [pattern,value] of observedDetailedDutyPatterns){const match=pattern.exec(section.text);if(match)occupations.push({value,confidence:'high',priority:130,evidence:evidenceAt(section,match.index,match[0].length)});}
    for(const match of section.text.matchAll(performedBurdenTask)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:128,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(contractRehireRole)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:128,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(currentMoldRepairTask))occupations.push({value:'금형 수리·연마·선반 작업',confidence:'high',priority:136,evidence:evidenceAt(section,match.index??0,match[0].length)});
    const claimedMiningRole=/(?:\d{1,2}\s*년간\s*탄광에서\s*근무|\d{1,2}\s*년간\s*채탄\s*업무\s*수행|과거\s*채탄\s*업무를?\s*수행하였다는)/i.exec(section.text);if(claimedMiningRole)occupations.push({value:'채탄',confidence:'low',priority:76,evidence:evidenceAt(section,claimedMiningRole.index,claimedMiningRole[0].length)});
    for(const match of section.text.matchAll(constructionMultiTask))occupations.push({value:'보도블록·오수관·배관공사 보조',confidence:'high',priority:124,evidence:evidenceAt(section,match.index??0,match[0].length)});
    for(const match of section.text.matchAll(paired)){
      const occupation=cleanOccupation(match[1]??'');const duration=normalizeArchiveDuration(match[2]);const evidence=evidenceAt(section,match.index??0,match[0].length);
      if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:120,evidence});
      if(duration)durations.push({duration,kind:'exposure',confidence:'high',priority:130,evidence});
    }
    for(const match of section.text.matchAll(careerPair)){
      const occupation=cleanOccupation(match[1]??'');const duration=normalizeArchiveDuration(match[2]);const evidence=evidenceAt(section,match.index??0,match[0].length);
      if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:118,evidence});
      if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:122,evidence});
    }
    for(const match of section.text.matchAll(occupationLabel)){
      const occupation=cleanExplicitOccupation(match[1]??'');if(!occupation)continue;
      const label=match[0].slice(0,match[0].indexOf(':')>=0?match[0].indexOf(':'):match[0].indexOf('：'));
      occupations.push({value:occupation,confidence:'high',priority:/직\s*급/.test(label)?154:/직종|직업력/.test(label)?127:126,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    for(const match of section.text.matchAll(sequentialMiningRoles))occupations.push({value:'선관원·권양기 운전원·전기수리원·채탄부·기계수리원',confidence:'high',priority:142,evidence:evidenceAt(section,match.index??0,match[0].length)});
    for(const match of section.text.matchAll(subsequentMedicalRole)){const index=match.index??0;const before=section.text.slice(Math.max(0,index-260),index);if(!new RegExp(`${personalSubject}(?:는|은|이|가)?[^\\n]{0,240}$`).test(before)||['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:156,evidence:evidenceAt(section,index,match[0].length)});}
    for(const match of section.text.matchAll(directPrincipalDuty)){if(['medical','law','references'].includes(section.key)||thirdPartyOwnsAt(section.text,match.index??0))continue;const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:50,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(confirmedWorkerStatusRole)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:155,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(employmentStatusOccupationLabel)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:154,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const pattern of [employmentTypeAndOccupationLabel,entryDateAndOccupationLabel])for(const match of section.text.matchAll(pattern)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:154,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(objectiveRoleTenure)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:128,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(unpunctuatedOccupationLabel)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:146,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(entryProductionProcess)){const department=String(match[1]??'').trim();const process=String(match[2]??'').trim();const task=String(match[3]??'').replace(/황동\s*코일을\s*녹여\s*/,'').replace(/을\s*제조하는\s*작업$/,' 제조 작업').replace(/\s+/g,' ').trim();const occupation=cleanExplicitOccupation(`${department} ${process} ${task}`);if(occupation)occupations.push({value:occupation,confidence:'high',priority:153,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(subjectHiredRole)){const occupation=cleanExplicitOccupation(match[1]??match[2]??'');if(!occupation)continue;const claimOnly=['claim','application','applicant_argument'].includes(section.key);occupations.push({value:occupation,confidence:claimOnly?'low':'high',priority:claimOnly?73:124,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(subjectRoleBeforeDatedEntry)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:115,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const pattern of [subjectRoleBeforeEntry,subjectAffiliatedRole])for(const match of section.text.matchAll(pattern)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:pattern===subjectAffiliatedRole?145:136,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(labeledPerformedTask)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:132,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(assignedCurrentTask)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:139,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(namedWorkerEntryIncident)){const occupation=cleanExplicitOccupation(match[2]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:138,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const pattern of [confirmedReviewedTask,confirmedAssignedTask])for(const match of section.text.matchAll(pattern)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const rawTask=String(match[1]??'').replace(/^.*(?:확인되고|확인되며|하였으며|였으며|이며|하고)\s*/, '');const occupation=cleanExplicitOccupation(rawTask);if(occupation)occupations.push({value:occupation,confidence:'high',priority:124,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(supplementalNarrativeRole)){const rawRole=String(match[1]??'').replace(/^.*(?:회사|사업장|공장|광업소|탄광|현장|아파트|병원|학원|아카데미)(?:의|에서)\s*/, '').replace(/^.*(?:으?로)\s+/, '').trim();const occupation=cleanExplicitOccupation(rawRole);if(occupation)occupations.push({value:occupation,confidence:'high',priority:136,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const pattern of [subjectEntryPerformedTask,subjectTaskOccupation])for(const match of section.text.matchAll(pattern)){if(['medical','law','references'].includes(section.key)||thirdPartyOwnsAt(section.text,match.index??0))continue;const rawTask=String(match[1]??'').replace(/^.*에서\s*/, '').trim();const occupation=cleanExplicitOccupation(rawTask);if(!occupation)continue;const claimOnly=['claim','application','applicant_argument'].includes(section.key);occupations.push({value:occupation,confidence:claimOnly?'low':'high',priority:claimOnly?44:50,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(workplacePerformedTask)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key)||thirdPartyOwnsAt(section.text,match.index??0))continue;const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:49,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const pattern of [sequentialPerformedTasks,sequentialPerformedTasksDirect])for(const match of section.text.matchAll(pattern)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key)||thirdPartyOwnsAt(section.text,match.index??0))continue;const roles=[match[1],match[2]].map(value=>cleanExplicitOccupation(String(value??'').replace(/^.*에서\s*/, '').replace(/^.*(?:배치|발령)되어\s*/, '').replace(/\s*업무$/,''))).filter((value):value is string=>Boolean(value));if(roles.length)occupations.push({value:[...new Set(roles)].join('·'),confidence:'high',priority:142,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(sequentialMiningRoleHistory))occupations.push({value:'선관원·권양기 운전원·전기수리원·채탄부·기계수리원',confidence:'high',priority:144,evidence:evidenceAt(section,match.index??0,match[0].length)});
    for(const match of section.text.matchAll(datedBulletTask)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key)||thirdPartyOwnsAt(section.text,match.index??0))continue;const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:49,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(confirmedSubjectTask)){
      const taskContext=section.text.slice(match.index??0,(match.index??0)+match[0].length+220);if(['claim','application','applicant_argument','medical','law','references'].includes(section.key)||/(?:수행|담당)(?:하였|하였다|했|한|함)?다고\s*주장[^\n]{0,100}?(?:확인되지|인정하기\s*어렵|받아들이기\s*어렵)/.test(taskContext))continue;const taskText=String(match[1]??'').replace(/^.*(?:입사|채용|전환)(?:하여|해|되어|된\s*후|한\s*후)\s*/, '').replace(/^(?:정도|가량)\s+/, '').replace(/^.*(?:허리|어깨|무릎|경추|요추|신체)(?:\s*부위)?에?\s*(?:부담|무리)(?:가|이)?\s*(?:되는|가는)\s*/, '').replace(/\s*(?:업무|작업)$/, '').trim();if(/(?:아래|위|다음)와\s*같은\s*(?:내용의\s*)?$/.test(taskText))continue;const occupation=cleanExplicitOccupation(taskText)??taskText;if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:60,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    for(const match of section.text.matchAll(claimantStatedCareerRole)){const occupation=cleanOccupation(match[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'low',priority:55,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(investigatedDuty)){
      const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:120,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    for(const match of section.text.matchAll(hiredDateOccupation)){const occupation=cleanOccupation(match[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:122,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(includedDeceasedRole)){const occupation=cleanOccupation(match[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:121,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(claimantIncludedRole)){const occupation=cleanOccupation(match[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:132,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(deceasedAliasEmploymentRole)){const occupation=cleanOccupation(match[1]??'');if(occupation&&plausibleOccupation(occupation,true)){const claimOnly=['claim','application','applicant_argument'].includes(section.key);occupations.push({value:occupation,confidence:claimOnly?'low':'high',priority:claimOnly?72:121,evidence:evidenceAt(section,match.index??0,match[0].length)});}}
    for(const match of section.text.matchAll(combinedTechnicalRole)){const occupation=cleanOccupation(`${match[1]}·${match[2]}`);if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'medium',priority:120,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const pattern of [personalDirectRole,roleBeforeEntry])for(const match of section.text.matchAll(pattern)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:123,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const pattern of [temporalDirectRole,claimantWorksiteRole,participantServiceRole,claimantTaxiRole,claimantPlateWorkRole])for(const match of section.text.matchAll(pattern)){const occupation=cleanOccupation(match[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:123,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(directRoleSuffix)){
      const before=section.text.slice(Math.max(0,(match.index??0)-320),match.index??0);const personalMatches=[...before.matchAll(/(?:원고|신청인|청구인|재해자|피재자|망인|고인|참가인|망\s*소외\s*\d+)/g)];const lastPersonal=personalMatches.at(-1);if(!lastPersonal)continue;const thirdParties=[...before.matchAll(/소외\s*\d+|(?:배우자|남편|아내|아들|딸|자녀)/g)];const lastThird=thirdParties.at(-1);const personalIndex=lastPersonal.index??-1;const thirdIndex=lastThird?.index??-1;const subjectContinuation=before.slice(Math.max(0,personalIndex));const explicitDeceased=/망\s*소외\s*\d+/.test(before.slice(Math.max(0,personalIndex-20)));const explicitSpouseSubject=/(?:원고|신청인|청구인)의\s*(?:남편|아내|배우자)(?:인)?\s*소외\s*\d+[^\n]{0,100}$/.test(subjectContinuation);const claimantEmploymentContinuation=/(?:고용|채용)되어[^\n]{0,30}$/.test(subjectContinuation);if(thirdIndex>personalIndex&&!explicitDeceased&&!explicitSpouseSubject&&!claimantEmploymentContinuation)continue;const roleContext=`${subjectContinuation}${match[0]}${section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+100)}`;if(deniedEmploymentRole.test(roleContext)||/(?:카드|명의)[^\n]{0,80}(?:배우자|아들|딸)/.test(roleContext))continue;const occupation=cleanOccupation(match[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:122,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    for(const pattern of [subjectLabeledRole,nestedWorkerRole,datedBoundaryRole,contextualNarrativeRole,datedNarrativeRole,roleWorkPerformance,narrativeRole])for(const match of section.text.matchAll(pattern)){
      const roleContext=section.text.slice(match.index??0,(match.index??0)+match[0].length+180);const witnessRole=/(?:진술[서져]|증언|참고인|문답서)/.test(roleContext)&&!/^(?:원고|신청인|청구인|재해자|피재자|망인)/.test(match[0].trim());const familyRole=new RegExp(`(?:배우자|남편|아내|아들|딸|자녀|부친|모친|부모|형제|자매)[^\\n]{0,40}?${occupationEnding}|${occupationEnding}[^\\n]{0,40}?(?:배우자|남편|아내|아들|딸|자녀|부친|모친|부모|형제|자매)`,'i').test(roleContext);if(witnessRole||familyRole||/(?:근로기준법|산재보험법)/.test(roleContext)||deniedEmploymentRole.test(roleContext)||/근로를\s*제공하였다고\s*보(?:기|기는)\s*어렵/.test(roleContext))continue;
      const contextualDayWorker=/((?:건설|공사)\s*현장|조선소)에서\s*(일용직?\s*근로자)/.exec(match[0]);let occupation=cleanOccupation(match[1]??'')??(contextualDayWorker?`${contextualDayWorker[1]} ${contextualDayWorker[2]}`:null);
      if(!occupation&&pattern===roleWorkPerformance){const exactRole=new RegExp(`(${occupationEnding})$`,'i').exec(String(match[1]??'').trim());occupation=cleanOccupation(exactRole?.[1]??'');}
      if(!occupation||!plausibleOccupation(occupation,true))continue;
      occupations.push({value:occupation,confidence:'medium',priority:pattern===subjectLabeledRole?116:pattern===nestedWorkerRole?115:pattern===contextualNarrativeRole?114:pattern===datedBoundaryRole?111:pattern===datedNarrativeRole?96:pattern===roleWorkPerformance?94:92,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    for(const match of section.text.matchAll(taxiPerformedActivity)){const claimOnly=['claim','application','applicant_argument'].includes(section.key)||/(?:라고|다고)?\s*주장/.test(section.text.slice(match.index??0,(match.index??0)+match[0].length+100));occupations.push({value:'택시운전기사',confidence:claimOnly?'low':'medium',priority:claimOnly?64:94,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(compositeDayRole))occupations.push({value:`${match[1]}·${match[2]}`,confidence:'medium',priority:119,evidence:evidenceAt(section,match.index??0,match[0].length)});
    for(const match of section.text.matchAll(roleWorkedEach)){const occupation=cleanOccupation(match[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:124,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(performedDutyPerson)){const occupation=cleanExplicitOccupation(String(match[1]??'').replace(/\s*(?:업무|작업)$/,''));if(occupation)occupations.push({value:occupation,confidence:'high',priority:124,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(subjectWorkedPersonRole)){const occupation=cleanOccupation(match[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:129,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(subjectMultiWorkedPersonRole)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:130,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(subjectRoleBeforeDatedWork)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:130,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(roleDurationWorked)){const occupation=cleanOccupation(match[1]??'');const duration=normalizeArchiveDuration(match[2]);if(occupation&&duration&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:128,evidence:evidenceAt(section,match.index??0,match[0].length),tenureMonths:duration.months});}
    for(const match of section.text.matchAll(labeledTaskDescription)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:126,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(instructorFacilityTask)){const occupation=`${String(match[1]??'').trim()}·${String(match[2]??'').trim()}`;if(plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:134,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(constructionSupervisionTask)){const occupation=String(match[1]??'').replace(/\s+/g,' ').trim();if(plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:134,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(labeledTaskList)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:132,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(sequentialWorkTasks)){const occupation=[match[1],match[2]].map(value=>String(value??'').replace(/\s*업무\s*$/,'').trim()).filter(Boolean).join('·');if(plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:134,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(sequentialWorkTasksLoose)){const occupation=[match[1],match[2]].map(value=>String(value??'').replace(/^.*(?:부터|[,，])\s*/,'').replace(/\s*업무\s*$/,'').trim()).filter(Boolean).join('·');if(plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:134,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(workFormRole)){const occupation=cleanOccupation(match[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:102,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    for(const match of section.text.matchAll(explicitDuration)){
      const explicitContext=section.text.slice(Math.max(0,(match.index??0)-100),(match.index??0)+match[0].length+110);
      if(/(?:대부분|각각|여러)\s*(?:의\s*)?사업장[^\n]{0,60}근무\s*기간[^\n]{0,35}(?:넘지\s*않|미만|단기간)/.test(explicitContext))continue;
      const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;
      const label=String(match[1]).replace(/\s+/g,'');
      const kind:ArchiveTenureKind=/노출|작업종사/.test(label)?'exposure':/총|직력/.test(label)?'total_employment':/근속|재직|근무/.test(label)?'current_employment':'stated';
      durations.push({duration,kind,confidence:'high',priority:kind==='exposure'?125:kind==='total_employment'?120:105,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    const labeledRoleCareer=new RegExp(`(?:직업력|직력)\\s*[:：]\\s*([가-힣A-Za-z·,/ ]{1,70}?)\\s*[,，/]\\s*(?:약\\s*)?(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(labeledRoleCareer)){if(['claim','application','applicant_argument','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'total_employment',confidence:'high',priority:178,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[1]??'');if(occupation&&!/^약$/.test(occupation))occupations.push({value:occupation,confidence:'high',priority:137,evidence,tenureMonths:duration.months});}
    const labeledRoleTenure=new RegExp(`직종별\\s*근무기간\\s*[:：]\\s*([가-힣A-Za-z· ]{1,60}?)(?:\\s*\\([^)]{0,80}\\))?\\s*[,，]?\\s*(?:약\\s*)?(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(labeledRoleTenure)){if(['law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'total_employment',confidence:'high',priority:180,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:145,evidence,tenureMonths:duration.months});}
    const labeledCompactRoleCareer=new RegExp(`(?:직업력|직력)\\s*[:：]\\s*([가-힣A-Za-z· ]{0,50}?(?:${occupationEnding}|${supplementalOccupationEnding}|형(?:틀|특|들)목공))\\s+(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(labeledCompactRoleCareer)){if(['claim','application','applicant_argument','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'total_employment',confidence:'high',priority:178,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:137,evidence,tenureMonths:duration.months});}
    const exactRangeWithStatedCareer=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,100}?(${dateFragment})\\s*부터\\s*(${dateFragment})\\s*까지[^\\n]{0,140}?(${durationPattern})\\s*(?:동안|간)[^\\n]{0,100}?(?:근무|재직|종사)(?:하였|하였다|했|한)`,'gi');
    for(const match of section.text.matchAll(exactRangeWithStatedCareer)){if(['claim','application','applicant_argument','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[3]);if(!duration)continue;durations.push({duration,kind:'total_employment',confidence:'high',priority:176,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const assessedSpecificTaskDuration=new RegExp(`(?:해당|최근(?:에)?)\\s*(?:업무|작업)(?:를|을)?\\s*수행한\\s*기간(?:은|이|가)?\\s*(?:약\\s*)?(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(assessedSpecificTaskDuration)){if(['claim','application','applicant_argument','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'exposure',confidence:'high',priority:179,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(namedWorkerEntryIncident)){if(['claim','application','applicant_argument','law','references'].includes(section.key))continue;const entryIndex=match[0].search(/(?:입사|채용)/);const entryDate=[...match[0].slice(0,entryIndex).matchAll(new RegExp(dateFragment,'gi'))].at(-1)?.[0];const startDate=normalizeArchiveDate(entryDate??match[1]??'');const incidentDate=normalizeArchiveDate(match[3]??'');const officialDeath=startDate?officialDeathAfter(startDate):null;const endDate=officialDeath&&incidentDate&&officialDeath.event.date>incidentDate?officialDeath.event.date:incidentDate;const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const relatedEvidence=officialDeath&&officialDeath.event.date===endDate?[officialDeath.evidence]:undefined;durations.push({duration,kind:'current_employment',confidence:'high',priority:176,evidence,...(relatedEvidence?{relatedEvidence}:{}),searchEligible:true});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:officialDeath&&officialDeath.event.date===endDate?'기명 근로자의 입사일부터 사망일까지 계산한 근무기간':'기명 근로자의 입사일부터 업무상 사고일까지 계산한 근무기간',evidence});}
    const sameMonthStatedDayEmployment=new RegExp(`(${dateFragment})\\s*부터\\s*같은\\s*달\\s*\\d{1,2}\\s*[.]?\\s*까지\\s*(\\d{1,3})\\s*일간[^\\n]{0,160}?(?:근무|재직|종사)`,'gi');
    for(const match of section.text.matchAll(sameMonthStatedDayEmployment)){if(['claim','application','applicant_argument','law','references'].includes(section.key))continue;const days=Number(match[2]);if(days<=0||days>366)continue;durations.push({duration:{text:`${days}일`,months:Math.max(1,Math.round(days/30.4375))},kind:'assignment',confidence:'high',priority:130,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:false,primaryEligible:false,representativeEligible:false,warning:'원문에 직접 적힌 단기 현장 근무일수입니다.'});}
    const datedCurrentShortDayCareer=new RegExp(`${personalSubject}(?:는|은|이|가)?[^\\n]{0,260}?(${dateFragment})(?:\\s*부터)?[^\\n]{0,220}?(\\d{1,3})\\s*일간[^\\n]{0,180}?(?:근무|재직|종사|업무|작업)(?:하|을|를)`,'gi');
    for(const match of section.text.matchAll(datedCurrentShortDayCareer)){if(['claim','applicant_argument','medical','law','references'].includes(section.key)||[...match[0].matchAll(new RegExp(dateFragment,'gi'))].length>1||!/(?:부터|입사|채용|취업)/.test(match[0])||/(?:휴가|휴무|휴일|연속\s*근무|교대|주당|매주|일주일에|경력증명서)|\d{1,3}\s*(?:개월|월)\s*\d{1,3}\s*일간/.test(match[0]))continue;const days=Number(match[2]);const startDate=normalizeArchiveDate(match[1]??'');if(!startDate||days<=0||days>366)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration:{text:`${days}일`,months:Math.max(1,Math.round(days/30.4375))},kind:'current_employment',confidence:section.key==='application'?'medium':'high',priority:section.key==='application'?188:194,evidence,searchEligible:days>=30});employmentHistory.push({startDate,endDate:null,durationMonths:Math.max(1,Math.round(days/30.4375)),description:'원문에 직접 명시된 현 사업장 단기 근무일수',evidence});}
    for(const match of section.text.matchAll(scheduledWorkDuration)){
      if(['claim','application','applicant_argument','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;
      durations.push({duration,kind:'current_employment',confidence:'high',priority:147,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    const continuousWorkDuration=new RegExp(`${personalSubject}(?:는|은|이|가)?[^\\n]{0,180}?(${durationPattern})\\s*(?:동안|간)\\s*연속\\s*(?:근무|재직|종사)(?:를\\s*)?(?:하였|하였다|했|한|함|해)`,'gi');
    for(const match of section.text.matchAll(continuousWorkDuration)){
      if(['law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const claimOnly=['claim','application','applicant_argument'].includes(section.key);
      durations.push({duration,kind:'current_employment',confidence:claimOnly?'low':'high',priority:claimOnly?63:152,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});
    }
    const confirmedMinimumCareer=new RegExp(`((?:소음\\s*사업장\\s*)?(?:근무력|직업력|직력|근무기간|재직기간|종사기간))\\s*(?:은|는|이|가)?\\s*(${durationPattern})\\s*이상\\s*(?:되|인|임이)[^\\n]{0,45}?(?:사실|것)[^\\n]{0,35}?확인`,'gi');
    for(const match of section.text.matchAll(confirmedMinimumCareer)){
      const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;durations.push({duration:{text:`${duration.text} 이상`,months:duration.months},kind:/소음|직업력|직력/.test(match[1]??'')?'exposure':'current_employment',confidence:'high',priority:129,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    const confirmedQualifiedCareer=new RegExp(`((?:근무력|직업력|직력|근무기간|재직기간|종사기간))\\s*(?:은|는|이|가|상)?\\s*(${durationPattern})\\s*이상(?:으로|이고|이며)?[^\\n]{0,55}?(?:길|충분|확인|인정)`,'gi');
    for(const match of section.text.matchAll(confirmedQualifiedCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[2]);if(duration)durations.push({duration:{text:`${duration.text} 이상`,months:duration.months},kind:/직업력|직력/.test(match[1]??'')?'exposure':'total_employment',confidence:'high',priority:169,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const confirmedExposureNarrative=new RegExp(`(?:19|20)\\d{2}\\s*년(?:\\s*\\d{1,2}\\s*월)?부터\\s*(${durationPattern})\\s*간\\s*([^\\n]{1,100}?(?:업무|작업))(?:를|을)?\\s*수행[^\\n]{0,120}?(?:분진|소음|유해\\s*물질)[^\\n]{0,60}?노출`,'gi');
    for(const match of section.text.matchAll(confirmedExposureNarrative)){if(['claim','application','applicant_argument','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'exposure',confidence:'high',priority:171,evidence,searchEligible:true});}
    const confirmedSameWorkplaceCareer=new RegExp(`(${durationPattern})\\s*간\\s*동일\\s*작업장에서\\s*근무한\\s*이력(?:이|은)?\\s*(?:확인|인정)(?:되|된|됨)`,'gi');
    for(const match of section.text.matchAll(confirmedSameWorkplaceCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:172,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const confirmedMiningExposureCareer=new RegExp(`${personalSubject}(?:는|은|이|가)?\\s*(${durationPattern})\\s*간\\s*광업소에서\\s*([가-힣A-Za-z· ]{1,40}?(?:채탄부|굴진부|선산부|채탄원|굴진원|광부|광원))로\\s*근무(?:하였|하였다|했|한)[^\\n]{0,240}?(?:폐암|진폐|만성폐쇄성폐질환|COPD|난청|분진|라돈|유리규산|디젤)`,'gi');
    for(const match of section.text.matchAll(confirmedMiningExposureCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);const occupation=cleanExplicitOccupation(match[2]??'');if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'exposure',confidence:'high',priority:173,evidence,searchEligible:true});if(occupation)occupations.push({value:occupation,confidence:'high',priority:145,evidence,tenureMonths:duration.months});}
    const datedMiningExposureCareer=new RegExp(`${personalSubject}(?:는|은|이|가)?[^\\n]{0,80}?${dateFragment}\\s*(?:~|∼|～|부터)\\s*${dateFragment}\\s*(?:경\\s*)?까지[^\\n]{0,100}?광업소\\s+([가-힣A-Za-z·,/ ]{1,60}?(?:채탄부|고갱부|굴진부|선산부|채탄원|굴진원|광부|광원))(?:에서|로)[^\\n]{0,45}?(?:약\\s*)?(${durationPattern})\\s*(?:동안|간)[^\\n]{0,80}?근무(?:하였|하였다|했|한|함)`,'gi');
    for(const match of section.text.matchAll(datedMiningExposureCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'exposure',confidence:'high',priority:188,evidence,searchEligible:true,warning:'원문 날짜 범위와 함께 명시된 광업 유해요인 노출 경력입니다.'});const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:146,evidence,tenureMonths:duration.months});}
    const roleLabeledTenure=new RegExp(`(?:근무기간|재직기간|근속기간)\\s*(?:은|는|이|가)\\s*((?:생산직|사무직|관리직)|[가-힣A-Za-z· ]{1,40}?${occupationEnding})\\s*(${durationPattern})\\s*(?:정도|가량)?`,'gi');
    for(const match of section.text.matchAll(roleLabeledTenure)){if(['law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:153,evidence,searchEligible:true});const occupation=cleanOccupation(match[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:124,evidence});}
    const taskBeforeCareerDuration=new RegExp(`([가-힣A-Za-z0-9·,/ ()]{2,100}?(?:업무|작업))(?:를|을)?\\s*(?:등\\s*)?(${durationPattern})\\s*(?:이상|넘게|정도|가량)?\\s*(?:동안|간)?\\s*(?:계속\\s*)?(?:해\\s*온|해온|하여\\s*온|하여온|해\\s*오|해오|하여\\s*오|하여오|하였|하였다|했|한|하며|하면서|수행|담당|종사)`,'gi');
    const taskWhileCareerDuration=new RegExp(`([가-힣A-Za-z0-9·,/ ()]{2,100}?(?:업무|작업))(?:를|을)?\\s*(?:하|수행하|담당하)(?:면서|며)\\s*(${durationPattern})\\s*(?:이상|넘게|정도|가량)?\\s*(?:동안|간)?`,'gi');
    for(const pattern of [taskBeforeCareerDuration,taskWhileCareerDuration])for(const match of section.text.matchAll(pattern)){
      if(['law','references'].includes(section.key)||thirdPartyOwnsAt(section.text,match.index??0)||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[2]??'')))continue;
      const beforeTask=section.text.slice(Math.max(0,(match.index??0)-90),match.index??0);const local=section.text.slice(Math.max(0,(match.index??0)-100),(match.index??0)+match[0].length+120);if(/(?:발병|재해|사고|상병|질병)[^\n]{0,60}(?:전|이전|직전)\s*$/.test(beforeTask)||/(?:업무|근무|근로)\s*시간|주당\s*평균|치료|진료|요양/.test(match[0]))continue;
      const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const claimOnly=['claim','application','applicant_argument'].includes(section.key)||/(?:원고|신청인|청구인|재해자)의?\s*주장/.test(local);const evidence=evidenceAt(section,match.index??0,match[0].length);
      durations.push({duration,kind:'total_employment',confidence:claimOnly?'low':'high',priority:claimOnly?61:164,evidence,searchEligible:true});
      const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:claimOnly?'low':'high',priority:claimOnly?65:123,evidence});
    }
    const expertAssessedRoleCareer=new RegExp(`(?:전문가(?:\\s*평가)?|전문의|업무관련성\\s*평가)[^\\n]{0,260}?(${durationPattern})\\s*(?:동안|간)?\\s*([가-힣A-Za-z· ]{1,55}?(?:${occupationEnding}|용접원))\\s*(?:을|를)?\\s*(?:해\\s*온|해온|하여\\s*온|하여온|근무해\\s*온|근무해온|종사해\\s*온)\\s*근로자`,'gi');
    for(const match of section.text.matchAll(expertAssessedRoleCareer)){if(['law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'total_employment',confidence:'high',priority:165,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[2]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:125,evidence});}
    const currentRoleCareer=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,260}?([가-힣A-Za-z· ]{1,55}?${occupationEnding})\\s*으?로\\s*현재까지\\s*(${durationPattern})\\s*(?:동안|간)?\\s*(?:해\\s*왔|해왔|하여\\s*왔|하여왔|근무해\\s*왔|근무해왔)`,'gi');
    for(const match of section.text.matchAll(currentRoleCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'total_employment',confidence:'high',priority:165,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:125,evidence});}
    const claimantTaskCareerStatement=new RegExp(`([가-힣A-Za-z0-9·,/ ()]{2,80}?(?:업무|작업))(?:은|는|이|가)?\\s*(${durationPattern})\\s*(?:이상|넘게|정도|가량)?\\s*(?:되었|됐다|되었다|해\\s*왔다|해왔다)(?:는|다고)?\\s*(?:진술|주장)`,'gi');
    for(const match of section.text.matchAll(claimantTaskCareerStatement)){if(['medical','law','references'].includes(section.key)||thirdPartyOwnsAt(section.text,match.index??0))continue;const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'total_employment',confidence:'low',priority:59,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'당사자 진술에 기재된 직무 경력으로 객관적 자료와 구분해 보존했습니다.'});const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'low',priority:68,evidence});}
    const explicitCareerLabel=new RegExp(`((?:총\\s*)?[가-힣A-Za-z· ]{0,35}?(?:근무|직업|작업|업무|교사|보호사|용접|미장|도장|채탄)?\\s*경력)(?:은|는|이|가)?\\s*[:：]?\\s*(${durationPattern})\\s*(이상|넘게|정도|가량)?`,'gi');
    for(const match of section.text.matchAll(explicitCareerLabel)){
      if(['medical','law','references'].includes(section.key)||thirdPartyOwnsAt(section.text,match.index??0))continue;const careerBefore=section.text.slice(Math.max(0,(match.index??0)-100),match.index??0);const careerAfter=section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+100);const careerSpeaker=section.text.slice(Math.max(0,(match.index??0)-320),match.index??0);const local=`${careerBefore.slice(-80)}${match[0]}${careerAfter.slice(0,80)}`;
      const thirdPartyCareer=/(?:팀에는|부서에는|직원|차장|과장|대리|동료|근로자|작업자|숙련공)[^\n]{0,55}$/.test(careerBefore)&&/^\s*이상의?\s*(?:차장|과장|대리|주임|사원|직원|동료|근로자|작업자|숙련공)/.test(careerAfter);
      const thirdPartySelfReport=/(?:소외\s*\d+|[가-힣]{2,4})(?:은|는|이|가)[^\n]{0,150}?(?:(?:증인(?:으로)?\s*(?:나와|출석))|증언|진술)[^\n]{0,100}?(?:자신|본인)의?[^\n]{0,70}$/.test(careerSpeaker);
      const genericWorkplaceLimit=/(?:대부분|각각|여러)\s*(?:의\s*)?사업장[^\n]{0,60}근무\s*기간[^\n]{0,35}$/.test(careerBefore)&&/^\s*(?:이상|넘게)?[^\n]{0,25}(?:넘지\s*않|미만|단기간)/.test(careerAfter);
      const directThirdPartyContext=/(?:소외\s*\d+|[가-힣]{2,4})(?:은|는|이|가)[^\n]{0,180}?(?:증인|증언|진술)[^\n]{0,120}?(?:자신|본인)의?[^\n]{0,80}?(?:경력|직력)/.test(local);
      const pluralStaffCareer=/(?:팀에는|부서에는|직원|차장|과장|대리|동료|근로자|작업자|숙련공)[^\n]{0,90}?(?:근무\s*)?경력\s*\d{1,2}\s*년[^\n]{0,40}?(?:차장|과장|대리|주임|사원|직원|동료|근로자|작업자|숙련공)/.test(local);
      if(thirdPartyCareer||thirdPartySelfReport||directThirdPartyContext||pluralStaffCareer||genericWorkplaceLimit||/(?:흡연|금연|음주|치료|진료|요양|유병)\s*경력/.test(local))continue;
      const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const qualifier=String(match[3]??'');const normalized=/이상|넘게/.test(qualifier)?{text:`${duration.text} 이상`,months:duration.months}:duration;const claimOnly=['claim','application','applicant_argument'].includes(section.key);durations.push({duration:normalized,kind:'total_employment',confidence:claimOnly?'low':'high',priority:claimOnly?60:160,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});
    }
    const labeledActivityDuration=new RegExp(`(?:재해\\s*경위|직업력|업무력)\\s*[:：][^\\n]{0,320}?(${durationPattern})\\s*(?:이상|넘게|동안|간)\\s*[^\\n]{0,100}?(?:근무|재직|종사|작업)(?:하였|하였다|하여|하면서|하다|했|한|함)`,'gi');
    for(const match of section.text.matchAll(labeledActivityDuration)){if(['law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'total_employment',confidence:'high',priority:152,evidence,searchEligible:true});const roleMatch=/([가-힣A-Za-z· ]{2,35})\s*직종으로\s*입사/i.exec(match[0]);const occupation=cleanOccupation(roleMatch?.[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'medium',priority:104,evidence});}
    for(const match of section.text.matchAll(subjectPeriod)){
      const subjectContext=`${match[0]}${section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+100)}`;
      if(/(?:대부분|각각|여러)\s*(?:의\s*)?사업장[^\n]{0,60}근무\s*기간[^\n]{0,35}(?:넘지\s*않|미만|단기간)/.test(subjectContext))continue;
      const duration=normalizeArchiveDuration(match[1]);if(!duration||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;
      durations.push({duration,kind:'current_employment',confidence:'high',priority:112,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    for(const match of section.text.matchAll(entryElapsedCareer)){
      const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const claimBefore=section.text.slice(Math.max(0,(match.index??0)-260),match.index??0);const claimOnly=['claim','application','applicant_argument'].includes(section.key)||/(?:원고|신청인|청구인)의?\s*주장[^\n]{0,230}$/.test(claimBefore)||/(?:원고|신청인|청구인)의?\s*주장/.test(section.heading);const evidence=evidenceAt(section,match.index??0,match[0].length);
      durations.push({duration,kind:'current_employment',confidence:claimOnly?'low':'high',priority:claimOnly?64:128,evidence,searchEligible:true});
      const roleParts=/([가-힣A-Za-z·]{2,20}부)에서\s*([가-힣A-Za-z·]{2,20}작업)/.exec(match[0]);const occupation=cleanOccupation(roleParts?`${roleParts[1]} ${roleParts[2]}`:'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:claimOnly?'low':'high',priority:claimOnly?68:119,evidence});
    }
    for(const match of section.text.matchAll(entryElapsedWork)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;
      const durationOffset=match[0].indexOf(match[1]??'');const afterDuration=match[0].slice(durationOffset+String(match[1]??'').length);const partialPlacement=/^\s*(?:정도|가량)?\s*(?:은|에는)(?:\s|,|$)/.test(afterDuration);durations.push({duration,kind:'total_employment',confidence:'high',priority:partialPlacement?54:158,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true,...(partialPlacement?{primaryEligible:false,representativeEligible:false,warning:'입사 후 일부 장소·업무에 배치된 세부 기간으로 전체 근속 대표값과 구분합니다.'}:{})});
    }
    for(const match of section.text.matchAll(entryToDiseaseStatedDuration)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;
      durations.push({duration,kind:'current_employment',confidence:'high',priority:163,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});
    }
    const confirmedEntryToEventStatedDuration=new RegExp(`(?:입사|채용)(?:하여|해|한)?[^\\n]{0,120}?(?:재해|사고|발병|진단)일까지\\s*(${durationPattern})\\s*(?:동안|간)[^\\n]{0,180}?(?:(?:업무|작업)(?:를|을)?\\s*(?:수행|담당)(?:하였|하였다|했|한|함)|[가-힣A-Za-z· ]{2,50}?으?로\\s*(?:근무|재직|종사)(?:하였|하였다|했|한|함))`,'gi');
    for(const match of section.text.matchAll(confirmedEntryToEventStatedDuration)){if(['medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const claimOnly=['claim','application','applicant_argument'].includes(section.key);durations.push({duration,kind:'current_employment',confidence:claimOnly?'low':'high',priority:claimOnly?62:164,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(confirmedBurdenCareer)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;
      durations.push({duration:{text:`${duration.text} 이상`,months:duration.months},kind:'total_employment',confidence:'high',priority:162,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});
    }
    for(const match of section.text.matchAll(confirmedReviewedCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:165,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(eventDatedEntry)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const endDate=normalizeArchiveDate(match[1]??'');const startDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const occupation=cleanExplicitOccupation(match[3]??'');employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`재해일까지 확인된 현재 사업장 근무: ${occupation}`:'재해일까지 확인된 현재 사업장 근무',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:164,evidence,searchEligible:true});if(occupation)occupations.push({value:occupation,confidence:'high',priority:124,evidence});}
    for(const match of section.text.matchAll(confirmedEntryExitTask)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const occupation=cleanExplicitOccupation(match[3]??'');employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`근무종료일까지 확인된 현재 사업장 근무: ${occupation}`:'근무종료일까지 확인된 현재 사업장 근무',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:164,evidence,searchEligible:true});if(occupation)occupations.push({value:occupation,confidence:'high',priority:124,evidence});}
    for(const match of section.text.matchAll(directEntryThroughDateTask)){const inlineDispositionHistory=section.key==='claim'&&/처분의\s*경위/.test(section.text.slice(Math.max(0,(match.index??0)-300),match.index??0));if((['claim','applicant_argument','medical','law','references'].includes(section.key)&&!inlineDispositionHistory)||/근무종료일/.test(match[0]))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const occupation=cleanExplicitOccupation(match[3]??'');employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`입사일부터 명시된 근무 종료일까지의 현재 업무: ${occupation}`:'입사일부터 명시된 근무 종료일까지의 현재 업무',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:168,evidence,searchEligible:true});}
    for(const match of section.text.matchAll(longCareerDayWorker)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const occupation=cleanExplicitOccupation(match[2]??'');durations.push({duration,kind:'total_employment',confidence:'high',priority:179,evidence,searchEligible:true});if(occupation)occupations.push({value:occupation,confidence:'high',priority:139,evidence,tenureMonths:duration.months});}
    for(const match of section.text.matchAll(confirmedPastCareerRange)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const occupation=cleanExplicitOccupation(match[3]??'');employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`객관적으로 확인된 과거 전체 경력: ${occupation}`:'객관적으로 확인된 과거 전체 경력',evidence});durations.push({duration,kind:'total_employment',confidence:'high',priority:165,evidence,searchEligible:true});if(occupation)occupations.push({value:occupation,confidence:'high',priority:123,evidence});}
    for(const match of section.text.matchAll(confirmedReemploymentStart)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');if(!startDate)continue;const eventOptions=searchable.filter(candidate=>!['applicant_argument','medical','law','references'].includes(candidate.key)).flatMap(candidate=>{const event=archiveEventDateInText(candidate.text,startDate);return event?[{candidate,event}]:[]});const eventPriority=(key:ArchiveSectionKey)=>key==='application'?0:key==='recognized_facts'?1:key==='reasoning'?2:3;const selected=eventOptions.sort((a,b)=>eventPriority(a.candidate.key)-eventPriority(b.candidate.key)||a.event.date.localeCompare(b.event.date))[0];const officialDeath=officialDeathAfter(startDate);const endDate=selected?.event.date??officialDeath?.event.date??context.decidedOn??null;const duration=endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const relatedEvidence=selected?[evidenceAt(selected.candidate,selected.event.index,selected.event.length)]:officialDeath?[officialDeath.evidence]:undefined;employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'원문에서 확인된 재취업일부터 재해·발병일까지의 근무기간',evidence});durations.push({duration,kind:'current_employment',confidence:selected||officialDeath?'high':'medium',priority:139,evidence,...(relatedEvidence?{relatedEvidence}:{}),searchEligible:true,...(selected||officialDeath?{}:{warning:'재취업 종료일자가 없어 판정·결정일을 종료 기준으로 사용했습니다.'})});
    }
    for(const match of section.text.matchAll(currentWorkplaceOpenStart)){
      if(/재해일\s*기준/.test(match[0]))continue;
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');if(!startDate)continue;const eventOptions=searchable.filter(candidate=>!['applicant_argument','medical','law','references'].includes(candidate.key)).flatMap(candidate=>{const event=archiveEventDateInText(candidate.text,startDate);return event&&event.date!==startDate?[{candidate,event}]:[]});const eventPriority=(key:ArchiveSectionKey)=>key==='application'?0:key==='recognized_facts'?1:key==='reasoning'?2:3;const selected=eventOptions.sort((a,b)=>eventPriority(a.candidate.key)-eventPriority(b.candidate.key)||a.event.date.localeCompare(b.event.date))[0];const officialDeath=officialDeathAfter(startDate);const endDate=selected?.event.date??officialDeath?.event.date??context.decidedOn??null;const duration=endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!endDate||!duration||duration.months>960)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const relatedEvidence=selected?[evidenceAt(selected.candidate,selected.event.index,selected.event.length)]:officialDeath?[officialDeath.evidence]:undefined;employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'현 소속사업장 근무 시작일부터 재해·발병일까지의 근무기간',evidence});durations.push({duration,kind:'current_employment',confidence:selected||officialDeath?'high':'medium',priority:selected||officialDeath?166:80,evidence,...(relatedEvidence?{relatedEvidence}:{}),searchEligible:true,...(selected||officialDeath?{}:{warning:'현 소속사업장 종료일자가 없어 판정·결정일을 종료 기준으로 사용했습니다.'})});
    }
    const explicitActualWorkedDays=/(?:실\s*)?근무일수(?:는|가)?\s*(\d{1,4})\s*일(?:에\s*불과|\s*가량|\s*정도)?/gi;
    for(const match of section.text.matchAll(explicitActualWorkedDays)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const index=match.index??0;const workloadContext=section.text.slice(Math.max(0,index-180),Math.min(section.text.length,index+match[0].length+180));if(/(?:월별\s*(?:근무|출근|작업)\s*일수|월별\s*건수|작업\s*주기|하루\s*평균|1\s*달에\s*근무일수|1\s*주간|주간\s*\(|총\s*업무시간|환산|작업\s*수요)/.test(workloadContext))continue;const days=Number(match[1]);if(days<=0||days>20_000)continue;durations.push({duration:{text:`${days}일`,months:Math.max(1,Math.round(days/30.4375))},kind:'current_employment',confidence:'high',priority:164,evidence:evidenceAt(section,index,match[0].length),searchEligible:true});}
    const eventRelativeTaskDuration=new RegExp(`(?:업무|작업)(?:을|를)?\\s*(?:상병|질병|증상)?\\s*발병일(?:자)?까지\\s*(${durationPattern})\\s*(?:동안|간)?\\s*(?:수행|담당)(?:하였|하였다|했|한|함)`,'gi');
    for(const match of section.text.matchAll(eventRelativeTaskDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;durations.push({duration,kind:'current_employment',confidence:'high',priority:163,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const sameWorkStatedCareer=new RegExp(`(?:동일\\s*업무\\s*경력|같은\\s*업무\\s*경력|동종\\s*업무\\s*경력)(?:은|는|이|가)?\\s*(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(sameWorkStatedCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;durations.push({duration,kind:'total_employment',confidence:'high',priority:161,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const expertCareerYears=/근무경력(?:은|이)?\s*(?:또한\s*)?(?:약\s*)?(\d{1,2})\s*년여(?:로서|이고|임)/gi;
    for(const match of section.text.matchAll(expertCareerYears)){if(['claim','application','applicant_argument','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(`${match[1]}년`);if(!duration)continue;durations.push({duration,kind:'total_employment',confidence:'high',priority:160,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(currentWorkplaceStatedDuration)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;
      durations.push({duration,kind:'current_employment',confidence:'high',priority:160,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});
    }
    for(const match of section.text.matchAll(closedRangeStatedCareerDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const qualifier=String(match[2]??'').trim();durations.push({duration:{...duration,text:qualifier?`${duration.text} ${qualifier}`:duration.text},kind:'prior_employment',confidence:'high',priority:119,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'종료일이 명시된 과거 경력의 원문 근무기간입니다.'});}
    for(const match of section.text.matchAll(currentCaseWorkplaceStatedDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const qualifier=String(match[2]??'').trim();durations.push({duration:{...duration,text:qualifier?`${duration.text} ${qualifier}`:duration.text},kind:'current_employment',confidence:'high',priority:188,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true,warning:'원문이 이 사건 사업장 입사일부터 상병·재해 발생일까지의 근무기간으로 직접 명시한 값입니다.'});}
    for(const match of section.text.matchAll(deathBoundCurrentStatedDuration)){
      if(['medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;
      const entryOptions=searchable.flatMap(candidate=>[...candidate.text.matchAll(new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,140}?(?:이\\s*사건|해당|현|소속)?\\s*사업장에\\s*(${dateFragment})\\s*입사`,'gi'))].flatMap(entry=>{const startDate=normalizeArchiveDate(entry[1]??'');const death=startDate?officialDeathAfter(startDate):null;const calculated=startDate&&death?durationBetweenArchiveDates(startDate,death.event.date):null;return startDate&&death&&calculated&&Math.abs(calculated.months-duration.months)<=1?[{candidate,entry,startDate,death,calculated}]:[];})).sort((a,b)=>Math.abs(a.calculated.months-duration.months)-Math.abs(b.calculated.months-duration.months));
      const corroborated=entryOptions[0];if(!corroborated)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const entryEvidence=evidenceAt(corroborated.candidate,corroborated.entry.index??0,corroborated.entry[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:192,evidence,relatedEvidence:[entryEvidence,corroborated.death.evidence],searchEligible:true,searchMonths:[duration.months,corroborated.calculated.months],warning:'원문의 사망 시점 근무기간을 사업장 입사일과 사망일로 교차 확인했습니다.'});
      if(!employmentHistory.some(period=>period.startDate===corroborated.startDate&&period.endDate===corroborated.death.event.date))employmentHistory.push({startDate:corroborated.startDate,endDate:corroborated.death.event.date,durationMonths:corroborated.calculated.months,description:'사업장 입사일부터 사망일까지 교차 확인된 근무기간',evidence:entryEvidence});
    }
    for(const match of section.text.matchAll(currentWorkplaceLabeledDuration)){if(['law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:170,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(currentWorkplaceConfirmedCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:164,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const pattern of [currentWorkplacePerformedDuration,eventBasisEmploymentDuration,eventBasisStatedDuration,openRangeEventBasisDuration,entryConfirmedElapsedDuration,employmentDurationExcludingAbsence,datedEmploymentDurationExcludingAbsence])for(const match of section.text.matchAll(pattern)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:184,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(reviewedCurrentWorkplaceCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:165,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(reviewedObjectiveCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;authoritativeReviewedCareerMonths.add(duration.months);durations.push({duration,kind:'total_employment',confidence:'high',priority:194,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true,primaryEligible:true,representativeEligible:true,authoritative:true,warning:'직업력 검토에서 객관적으로 확인된 경력입니다.'});}
    for(const match of section.text.matchAll(labeledCurrentWorkplaceBracketDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:168,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(eventTotalCareerDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:168,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(plainTotalWorkDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration:{...duration,text:`${duration.text} 이상`},kind:'total_employment',confidence:'high',priority:176,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(reviewedTotalWorkDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:174,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(priorSameWorkDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'prior_employment',confidence:'high',priority:120,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'입사 전에 수행한 동일 업무의 과거 경력입니다.'});}
    for(const match of section.text.matchAll(confirmedSameWorkTotalDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:172,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(yearsAgoConfirmedCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const years=Number(match[1]);if(years>0&&years<=80)durations.push({duration:{text:`${years}년 이상`,months:years*12},kind:'total_employment',confidence:'high',priority:164,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const pattern of [confirmedObjectiveTotalCareer,confirmedRecordedTotalCareer,confirmedCareerExcludingLeave])for(const match of section.text.matchAll(pattern)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:pattern===confirmedRecordedTotalCareer&&/(?:분진|소음)/.test(match[0])?'exposure':'total_employment',confidence:'high',priority:166,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(documentedObjectiveTotalCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:182,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(confirmedSchoolCareerWithBreakExclusion)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const total=normalizeArchiveDuration(match[1]);const active=normalizeArchiveDuration(match[2]);if(!total||!active)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);
      durations.push({duration:total,kind:'total_employment',confidence:'high',priority:167,evidence,searchEligible:true});
      durations.push({duration:active,kind:'exposure',confidence:'high',priority:166,evidence,searchEligible:true,primaryEligible:false,warning:'원문에서 방학기간을 제외한 실제 업무기간으로 별도 병기한 값입니다.'});
    }
    for(const match of section.text.matchAll(objectiveRoleCareerDuration)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'total_employment',confidence:'high',priority:167,evidence,searchEligible:true});const rawOccupation=String(match[2]??'');const occupation=/사상공/.test(rawOccupation)?'조선소 사상·그라인더':cleanExplicitOccupation(rawOccupation);if(occupation)occupations.push({value:occupation,confidence:'high',priority:126,evidence});
    }
    for(const match of section.text.matchAll(confirmedCombinedActivityCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:167,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(confirmedEntryStatedCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:167,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(entryLongServiceDuration)){if(['medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;const before=section.text.slice(Math.max(0,(match.index??0)-320),match.index??0);const claimOnly=['claim','application','applicant_argument'].includes(section.key)||/(?:원고|신청인|청구인)(?:의)?\s*주장(?:의\s*취지는\s*아래와\s*같다|\s*취지|\s*요지)?[\s\S]{0,260}$/.test(before);durations.push({duration,kind:claimOnly?'stated':'current_employment',confidence:claimOnly?'low':'high',priority:claimOnly?63:166,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(entryDurationPerformedActivities)){if(['medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;const before=section.text.slice(Math.max(0,(match.index??0)-320),match.index??0);const claimOnly=['claim','application','applicant_argument'].includes(section.key)||/(?:원고|신청인|청구인)(?:의)?\s*주장(?:의\s*취지는\s*아래와\s*같다|\s*취지|\s*요지)?[\s\S]{0,260}$/.test(before);const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:claimOnly?'stated':'current_employment',confidence:claimOnly?'low':'high',priority:claimOnly?64:168,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[2]??'');if(occupation)occupations.push({value:occupation,confidence:claimOnly?'low':'high',priority:claimOnly?68:134,evidence});}
    for(const match of section.text.matchAll(confirmedEntryTaskCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:169,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[2]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:130,evidence});}
    for(const match of section.text.matchAll(confirmedPriorCareerDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'prior_employment',confidence:'high',priority:117,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'입사 이전의 과거 근무기간으로 전체 경력 합계와 구분했습니다.'});}
    for(const match of section.text.matchAll(confirmedObjectiveRelatedCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:168,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(confirmedContinuousAllocatedWorkCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:177,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(confirmedDutyCareerDuration)){const trailing=section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+320);if(['claim','application','applicant_argument','medical','law','references'].includes(section.key)||/(?:신체|근골격계)\s*부담\s*(?:업무|작업)/.test(match[1]??'')||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[2]??''))||/^(?:라고|다고)?\s*주장하나[^\n]{0,260}?(?:근거\s*자료|확인\s*가능)/.test(trailing))continue;const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:184,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:125,evidence});}
    for(const match of section.text.matchAll(confirmedAssessedPeriodDuration)){if(['claim','application','applicant_argument','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:164,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(confirmedAssessedSeveralMonths)){if(['claim','application','applicant_argument','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(`${match[1]}개월`);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:165,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(subjectTildeEmploymentRange)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;
      const matchIndex=match.index??0;const lineStart=section.text.lastIndexOf('\n',matchIndex-1)+1;const nextLineBreak=section.text.indexOf('\n',matchIndex+match[0].length);const lineEnd=nextLineBreak<0?section.text.length:nextLineBreak;const line=section.text.slice(lineStart,lineEnd);const multipleRanges=[...line.matchAll(new RegExp(`(?:${dateFragment})\\s*(?:~|∼|～)\\s*(?:${dateFragment})`,'gi'))].length>1;
      const evidence=evidenceAt(section,matchIndex,match[0].length);employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'원문에 명시된 소속 사업장 근무기간',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:165,evidence,searchEligible:true,...(multipleRanges?{primaryEligible:false}:{})});
    }
    for(const match of section.text.matchAll(directEntryToApproximateMonthEnd)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const start=normalizeArchiveDateOrMonth(match[1]??'');const end=normalizeArchiveDateOrMonth(match[2]??'');const duration=start&&end?durationBetweenArchiveDates(start.date,end.date):null;if(!start||!end||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const occupation=cleanExplicitOccupation(match[3]??'');durations.push({duration,kind:'current_employment',confidence:'high',priority:185,evidence,searchEligible:true,warning:'원문이 근무 종료월을 월 단위로 기재하여 해당 월 1일 기준으로 계산했습니다.'});employmentHistory.push({startDate:start.date,endDate:end.date,durationMonths:duration.months,description:occupation?`입사일부터 명시된 종료월까지의 근무기간: ${occupation}`:'입사일부터 명시된 종료월까지의 근무기간',evidence});if(occupation)occupations.push({value:occupation,confidence:'high',priority:140,evidence,tenureMonths:duration.months});}
    for(const match of section.text.matchAll(confirmedLongRoleCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration:{text:`${duration.text} 이상`,months:duration.months},kind:'total_employment',confidence:'high',priority:168,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:126,evidence});}
    for(const match of section.text.matchAll(explicitTotalWorkCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:164,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(annualWorkDuration)){
      if(['medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]??match[2]);if(!duration)continue;const claimOnly=['claim','application','applicant_argument'].includes(section.key);
      durations.push({duration,kind:'stated',confidence:claimOnly?'low':'medium',priority:claimOnly?60:110,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});
    }
    for(const match of section.text.matchAll(claimantRoleDuration)){
      const duration=normalizeArchiveDuration(match[1]);if(!duration||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const assertionContext=`${match[0]}${section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+120)}`;const claimOnly=['claim','application','applicant_argument'].includes(section.key)||/(?:원고|신청인|청구인)의?\s*주장/.test(section.heading)||/(?:라고|다고)?\s*주장(?:하나|하지만|하였다|한다)|(?:이력|경력)(?:은|이)?\s*확인되지\s*않/.test(assertionContext);
      durations.push({duration,kind:'stated',confidence:claimOnly?'low':'high',priority:claimOnly?67:150,evidence,searchEligible:true});
      const occupation=cleanOccupation(match[2]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:claimOnly?'low':'high',priority:claimOnly?69:123,evidence});
    }
    for(const match of section.text.matchAll(claimantRoleBeforeQualifiedDuration)){
      const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const assertionContext=`${match[0]}${section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+160)}`;const claimOnly=['claim','application','applicant_argument'].includes(section.key)||/주장/.test(assertionContext);const qualified={text:`${duration.text} ${match[3]}`,months:duration.months};durations.push({duration:qualified,kind:claimOnly?'stated':'total_employment',confidence:claimOnly?'low':'high',priority:claimOnly?68:151,evidence,searchEligible:true,...(claimOnly?{primaryEligible:false,representativeEligible:false,warning:'당사자가 주장한 직종 경력기간으로 확인된 대표 근속과 구분합니다.'}:{})});const directRole=/([가-힣A-Za-z·]{2,30}?)(?:으로|로)\s*(?:약\s*)?\d/.exec(match[0])?.[1];const role=String(directRole??match[1]??'').replace(/^.*(?:회사|사업장|업체|공장|광업소|탄광|현장)에서\s*/,'');const occupation=cleanExplicitOccupation(role);if(occupation)occupations.push({value:occupation,confidence:claimOnly?'low':'high',priority:claimOnly?70:123,evidence});
    }
    for(const match of section.text.matchAll(claimantWorkplaceDuration)){
      const duration=normalizeArchiveDuration(match[1]);if(!duration||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const claimOnly=['claim','application','applicant_argument'].includes(section.key);
      durations.push({duration,kind:'total_employment',confidence:claimOnly?'low':'high',priority:claimOnly?64:148,evidence,searchEligible:true});
    }
    for(const match of section.text.matchAll(claimantDurationTask)){
      const duration=normalizeArchiveDuration(match[1]);if(!duration||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const claimOnly=['claim','application','applicant_argument'].includes(section.key)||/(?:라고|다고)?\s*주장/.test(section.text.slice(match.index??0,(match.index??0)+match[0].length+100));const embeddedRole=new RegExp(`((?:생산직|사무직|관리직)|[가-힣A-Za-z· ]{1,40}?${occupationEnding})\\s*으?로[^\\n]{0,90}?(?:근무|재직|종사)`,'i').exec(match[0])?.[1];const occupation=cleanExplicitOccupation(embeddedRole??match[2]??'');
      durations.push({duration,kind:'total_employment',confidence:claimOnly?'low':'high',priority:claimOnly?65:151,evidence,searchEligible:true});if(occupation)occupations.push({value:occupation,confidence:claimOnly?'low':'high',priority:embeddedRole?(claimOnly?67:123):(claimOnly?62:90),evidence});
    }
    for(const match of section.text.matchAll(footnotedClaimantDurationTask)){
      const duration=normalizeArchiveDuration(match[1]);if(!duration||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const claimOnly=['claim','application','applicant_argument'].includes(section.key)||/(?:라고|다고)?\s*주장/.test(section.text.slice(match.index??0,(match.index??0)+match[0].length+120));durations.push({duration,kind:'total_employment',confidence:claimOnly?'low':'high',priority:claimOnly?65:151,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[2]??'');if(occupation)occupations.push({value:occupation,confidence:claimOnly?'low':'high',priority:claimOnly?62:112,evidence});
    }
    for(const match of section.text.matchAll(experiencedRoleDuration)){
      const duration=normalizeArchiveDuration(match[1]);if(!duration||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const claimOnly=['claim','application','applicant_argument'].includes(section.key);const roleContext=`${match[0]}${section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+100)}`;const rawOccupation=cleanExplicitOccupation(match[2]??'');const occupation=rawOccupation==='숙련공'&&/조적\s*작업/.test(roleContext)?'조적공':rawOccupation;
      durations.push({duration,kind:'total_employment',confidence:claimOnly?'low':'high',priority:claimOnly?64:149,evidence,searchEligible:true});if(occupation)occupations.push({value:occupation,confidence:claimOnly?'low':'high',priority:claimOnly?66:122,evidence});
    }
    for(const match of section.text.matchAll(claimantTaskBeforeDuration)){
      const occupation=cleanExplicitOccupation(match[1]??'');if(!occupation)continue;
      occupations.push({value:occupation,confidence:'high',priority:124,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    for(const match of section.text.matchAll(claimantWorkedDaysAfterEntry)){
      const days=Number(match[1]);if(days<=0||days>366)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);
      durations.push({duration:{text:`${days}일`,months:Math.max(1,Math.round(days/30.4375))},kind:'current_employment',confidence:'high',priority:156,evidence,searchEligible:true});
      const occupation=cleanExplicitOccupation(match[2]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:124,evidence});
    }
    for(const match of section.text.matchAll(claimantExposureCareer)){
      if(['law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const claimOnly=['claim','application','applicant_argument'].includes(section.key);
      durations.push({duration,kind:'exposure',confidence:claimOnly?'low':'high',priority:claimOnly?66:139,evidence,searchEligible:true});
    }
    for(const match of section.text.matchAll(claimedCareerStatement)){
      if(['law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;durations.push({duration,kind:'stated',confidence:'low',priority:54,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true,primaryEligible:false,warning:'당사자 측 진술에 기재된 전체 경력으로 객관적 자료와 구분해 보존했습니다.'});
    }
    for(const match of section.text.matchAll(labeledRange)){
      const labeledRangeBefore=section.text.slice(Math.max(0,(match.index??0)-140),match.index??0);
      const workloadLabeledRange=/(?:재해|사고|상병|질병)(?:일|\s*발생|\s*발병)?\s*(?:전|이전|직전)\s*\d{1,3}\s*주(?:간)?\s*이내[^\n]{0,40}$/.test(labeledRangeBefore);
      if(workloadLabeledRange)continue;
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');if(!startDate||!endDate)continue;const duration=durationBetweenArchiveDates(startDate,endDate);if(!duration)continue;
      const evidence=evidenceAt(section,match.index??0,match[0].length);const priorRange=/(?:재입사|복직)\s*이전\s*$/.test(labeledRangeBefore);const listedKind=enumeratedCareerKind(section.text,match.index??0);const kind:ArchiveTenureKind=listedKind??(priorRange?'prior_employment':'current_employment');const representative=kind==='current_employment';durations.push({duration,kind,confidence:'high',priority:representative?160:114,evidence,searchEligible:true,...(representative?{}:{primaryEligible:false,representativeEligible:false,warning:kind==='assignment'?'동일 사업장 안의 개별 업무 배치기간으로 전체 재직 대표값과 구분합니다.':'과거 경력표의 개별 근무기간으로 현재 근속 대표값과 구분합니다.'})});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:representative?'명시된 근무기간 날짜 범위':kind==='assignment'?'동일 사업장 경력표의 개별 업무기간':'과거 경력표의 개별 근무기간',evidence});
    }
    for(const match of section.text.matchAll(labeledBulletExactRange)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;
      const matchIndex=match.index??0;const before=section.text.slice(Math.max(0,matchIndex-900),matchIndex);const lastLabel=[...before.matchAll(/(?:근무기간|근무경력|재직기간|근속기간|종사기간|현\s*직업력)\s*(?=\n|$)/g)].at(-1);if(!lastLabel||before.length-(lastLabel.index??0)>700)continue;
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;
      const evidence=evidenceAt(section,matchIndex,match[0].length);const listedKind=enumeratedCareerKind(section.text,matchIndex);const kind:ArchiveTenureKind=listedKind??'current_employment';const representative=kind==='current_employment';employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:representative?'근무경력 표에 명시된 날짜 범위':kind==='assignment'?'동일 사업장 경력표의 개별 업무기간':'과거 경력표의 개별 근무기간',evidence});durations.push({duration,kind,confidence:'high',priority:representative?159:112,evidence,searchEligible:true,...(representative?{}:{primaryEligible:false,representativeEligible:false,warning:kind==='assignment'?'동일 사업장 안의 개별 업무 배치기간으로 전체 재직 대표값과 구분합니다.':'과거 경력표의 개별 근무기간으로 현재 근속 대표값과 구분합니다.'})});
    }
    for(const match of section.text.matchAll(openCareerTableRow)){
      if(!context.decidedOn||['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const matchIndex=match.index??0;const before=section.text.slice(Math.max(0,matchIndex-700),matchIndex);if(!/(?:기타경력|직업력|근무경력|근무이력)/.test(before))continue;
      const start=normalizeArchiveDateOrMonth(match[1]??'');const duration=start?durationBetweenArchiveDates(start.date,context.decidedOn):null;if(!start||!duration||duration.months>720)continue;const evidence=evidenceAt(section,matchIndex,match[0].length);const occupation=cleanExplicitOccupation(match[2]??'');employmentHistory.push({startDate:start.date,endDate:context.decidedOn,durationMonths:duration.months,description:occupation?`공적 가입자료가 병기된 현재 경력: ${occupation}`:'공적 가입자료가 병기된 현재 경력',evidence});durations.push({duration,kind:'current_employment',confidence:'medium',priority:106,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'원문 경력표의 종료일이 열려 있어 판정·결정일까지만 검색용 기간으로 계산했습니다.'});if(occupation)occupations.push({value:occupation,confidence:'high',priority:118,evidence});
    }
    for(const match of section.text.matchAll(labeledWorkStartDate)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');if(!startDate)continue;const eventOptions=searchable.filter(candidate=>!['applicant_argument','medical','law','references'].includes(candidate.key)).flatMap(candidate=>{const event=archiveEventDateInText(candidate.text,startDate);if(event)return[{candidate,event}];for(const item of candidate.text.matchAll(new RegExp(dateFragment,'gi'))){const date=normalizeArchiveDate(item[0]);const tail=candidate.text.slice((item.index??0)+item[0].length,(item.index??0)+item[0].length+260);if(date===startDate&&/(?:작업|업무|근무)[^\n]{0,120}?(?:쓰러|사망|재해|사고|부상|통증)/.test(tail))return[{candidate,event:{date,index:item.index??0,length:item[0].length+Math.min(260,tail.length)}}];}return[];});const eventPriority=(key:ArchiveSectionKey)=>key==='application'?0:key==='recognized_facts'?1:key==='reasoning'?2:3;const selected=eventOptions.sort((a,b)=>eventPriority(a.candidate.key)-eventPriority(b.candidate.key)||a.event.date.localeCompare(b.event.date))[0];if(!selected)continue;const duration=durationBetweenArchiveDates(startDate,selected.event.date);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const relatedEvidence=[evidenceAt(selected.candidate,selected.event.index,selected.event.length)];employmentHistory.push({startDate,endDate:selected.event.date,durationMonths:duration.months,description:'명시된 작업 시작일부터 재해·사망일까지의 현장 근무기간',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:165,evidence,relatedEvidence,searchEligible:true});
    }
    for(const match of section.text.matchAll(approximateMonthCareerRange)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;
      const range=normalizedWorkRange(`${match[1]}.${match[2]}`,`${match[3]}.${match[4]}`);if(!range)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);
      employmentHistory.push({startDate:range.startDate,endDate:range.endDate,durationMonths:range.duration.months,description:'월초·월말로 표시된 세부 업무기간',evidence});
      durations.push({duration:range.duration,kind:'current_employment',confidence:'medium',priority:94,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'원문의 월초·월말 세부 업무기간을 월 단위로 계산했으며 전체 근속 대표값과 구분합니다.'});
    }
    for(const match of section.text.matchAll(assignmentElapsedDuration)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;
      durations.push({duration,kind:'current_employment',confidence:'high',priority:96,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'원문에 표시된 부서·보직 배치기간이며 전체 근속 대표값과 구분합니다.'});
    }
    for(const match of section.text.matchAll(sameYearStatedWorkdays)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const year=Number(match[1]);const startDate=normalizeArchiveDate(`${year}.${match[2]}.${match[3]}`);const endDate=normalizeArchiveDate(`${year}.${match[4]}.${match[5]}`);const calendarDuration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;const workedDays=Number(match[6]);if(!startDate||!endDate||!calendarDuration||!Number.isInteger(workedDays)||workedDays<=0||workedDays>366)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const duration={text:`${workedDays}일`,months:Math.max(1,Math.round(workedDays/30.4375))};
      employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'원문 날짜 범위와 함께 명시된 실제 근무일수',evidence});
      durations.push({duration,kind:'current_employment',confidence:'high',priority:108,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'원문에 명시된 실제 근무일수이며 전체 재직기간 대표값과 구분합니다.'});
    }
    for(const match of section.text.matchAll(documentedCareerDuration)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]??match[2]??match[3]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const exposure=/(?:분진|광업소)/.test(match[0]);
      durations.push({duration,kind:exposure?'exposure':'total_employment',confidence:'high',priority:166,evidence,searchEligible:true});
      const roleMatch=[...match[0].matchAll(new RegExp(`([가-힣A-Za-z· ]{1,40}?${occupationEnding})\\s*\\(`,'gi'))].at(-1);const occupation=cleanOccupation(roleMatch?.[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:123,evidence});
    }
    for(const match of section.text.matchAll(statedWorkplaceRoleDuration)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const trailing=section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+220);if(/^\s*(?:다고)?\s*주장(?:하나|하지만|하였다)|^\s*(?:으나|지만)[^\n]{0,120}(?:근무|경력|이력)[^\n]{0,80}(?:확인되지|인정하기\s*어렵)/.test(trailing))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const rawRole=String(match[2]??'').replace(/([가-힣A-Za-z· ]{2,40}?부)에서\s*/,'$1 ');const occupation=cleanExplicitOccupation(rawRole);
      durations.push({duration,kind:'current_employment',confidence:'high',priority:168,evidence,searchEligible:true});if(occupation)occupations.push({value:occupation,confidence:'high',priority:125,evidence});
    }
    const datedHistoryWithWorkedDays=new RegExp(`(${dateFragment})\\s*(?:~|∼|～)\\s*(${dateFragment})[^\\n]{0,100}?([가-힣A-Za-z· ]{2,60}?(?:업무|작업|${occupationEnding}))\\s*\\(\\s*근무일수\\s*[:：]\\s*([\\d,]{1,6})\\s*일`,'gi');
    for(const match of section.text.matchAll(datedHistoryWithWorkedDays)){if(['medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;const days=Number(String(match[4]??'').replaceAll(',',''));if(!startDate||!endDate||!duration||!Number.isInteger(days)||days<=0||days>20_000)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const occupation=cleanExplicitOccupation(match[3]??'');employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`근무일수와 함께 확인된 이력: ${occupation}`:'근무일수와 함께 확인된 이력',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:149,evidence,searchEligible:true});durations.push({duration:{text:`${days.toLocaleString('ko-KR')}일`,months:Math.max(1,Math.round(days/30.4375))},kind:'total_employment',confidence:'high',priority:148,evidence,searchEligible:true,primaryEligible:false});if(occupation)occupations.push({value:occupation,confidence:'high',priority:121,evidence});}
    const verifiedCareerRow=new RegExp(`(${flexibleDateFragment})\\s*(?:~|∼|～)\\s*(${flexibleDateFragment})\\s*([^\\n]{0,220}?(?:사업주\\s*확인|고용보험|4대보험|경력증명|국민연금)[^\\n]{0,80})`,'gi');
    for(const match of section.text.matchAll(verifiedCareerRow)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key)||/(?:본인|재해자|신청인|청구인)\\s*진술/.test(match[3]??''))continue;const range=normalizedWorkRange(match[1]??'',match[2]??'');if(!range)continue;const statedDuration=[...String(match[3]??'').matchAll(new RegExp(durationPattern,'gi'))].map(item=>normalizeArchiveDuration(item[0])).find((item):item is {text:string;months:number}=>Boolean(item));const evidence=evidenceAt(section,match.index??0,match[0].length);const slashParts=String(match[3]??'').split('/').map(value=>value.trim()).filter(Boolean);const occupation=cleanOccupation(slashParts.find(value=>/(?:업무|작업|운전|목수|조리|설거지|현장노무)/.test(value))??'');employmentHistory.push({startDate:range.startDate,endDate:range.endDate,durationMonths:range.duration.months,description:occupation?`객관 자료로 확인된 근무이력: ${occupation}`:'객관 자료로 확인된 근무이력',evidence});durations.push({duration:statedDuration??range.duration,kind:'total_employment',confidence:range.approximate?'medium':'high',priority:120,evidence,searchEligible:true,...(statedDuration?{}:range.approximate?{warning:'원문 시작일 또는 종료일이 월 단위라 해당 월을 포함해 근무기간을 계산했습니다.'}:{})});if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:119,evidence});}
    const confirmedCareerDateRange=new RegExp(`(?:직력|경력|근무이력|직업력)[^\\n]{0,180}?(${dateFragment})\\s*(?:~|∼|～)\\s*(${dateFragment})\\s*([^\\n]{0,220}?(?:근무|재직|종사)(?:한|하였|하였다|했)[^\\n]{0,100}?(?:이력|사실)?[^\\n]{0,60}?(?:확인|인정)(?:되|됨|하))`,'gi');
    for(const match of section.text.matchAll(confirmedCareerDateRange)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const range=normalizedWorkRange(match[1]??'',match[2]??'');if(!range)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);employmentHistory.push({startDate:range.startDate,endDate:range.endDate,durationMonths:range.duration.months,description:'객관적으로 확인된 날짜 범위 근무이력',evidence});durations.push({duration:range.duration,kind:'total_employment',confidence:'high',priority:165,evidence,searchEligible:true});}
    const explicitSubjectWorkplaceRange=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,80}?(?:해당|현|소속)\\s*사업장에서\\s*(${dateFragment})\\s*부터\\s*(${dateFragment})\\s*까지\\s*근무(?:함|하였|하였다|했|한)(?:\\s*\\(([^)\\n]{2,60})\\))?`,'gi');
    for(const match of section.text.matchAll(explicitSubjectWorkplaceRange)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const occupation=cleanExplicitOccupation(match[3]??'');employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`현재 사업장 근무기간: ${occupation}`:'현재 사업장 근무기간',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:162,evidence,searchEligible:true});if(occupation)occupations.push({value:occupation,confidence:'high',priority:124,evidence});}
    const explicitSubjectRoleRange=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,120}?(${dateFragment})\\s*(?:~|∼|～)\\s*(${dateFragment})\\s*기간\\s*동안\\s*([가-힣A-Za-z· ]{2,70}?${occupationEnding})\\s*으?로\\s*근무(?:함|하였|하였다|했|한)`,'gi');
    for(const match of section.text.matchAll(explicitSubjectRoleRange)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const occupation=cleanOccupation(match[3]??'');employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`확인된 직종 근무기간: ${occupation}`:'확인된 직종 근무기간',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:162,evidence,searchEligible:true});if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:124,evidence});}
    const explicitRangeToEventDate=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,100}?(${dateFragment})\\s*부터[^\\n]{0,100}?(?:발병일|재해일|사고일)(?:자)?(?:인|인\\s*날인)?\\s*(${dateFragment})\\s*까지[^\\n]{0,180}?([^\\n]{2,100}?(?:업무|작업))(?:을|를)?\\s*(?:수행|담당)(?:함|하였|하였다|했|한)`,'gi');
    for(const match of section.text.matchAll(explicitRangeToEventDate)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const occupation=cleanExplicitOccupation(match[3]??'');employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`발병일까지 확인된 업무기간: ${occupation}`:'발병일까지 확인된 업무기간',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:165,evidence,searchEligible:true});if(occupation)occupations.push({value:occupation,confidence:'high',priority:124,evidence});}
    const fixedTermRoleRange=new RegExp(`\\(\\s*(${dateFragment})\\s*(?:~|∼|～)\\s*(${dateFragment})\\s*\\)\\s*근로자인\\s*([가-힣A-Za-z· ]{1,50}?${occupationEnding})\\s*으?로\\s*입사`,'gi');
    for(const match of section.text.matchAll(fixedTermRoleRange)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const occupation=cleanOccupation(match[3]??'');employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`기간제 근로기간: ${occupation}`:'기간제 근로기간',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:162,evidence,searchEligible:true});if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:124,evidence});}
    const confirmedIncidentReportWorkStart=new RegExp(`변사사실확인원[\\s\\S]{0,900}?변사자는\\s*(${dateFragment})\\s*부터\\s*([^\\n]{2,160}?)\\s*근무(?:하면서|하여\\s*왔|해\\s*왔|하여왔|해왔)[\\s\\S]{0,1600}?(${dateFragment})[^\\n]{0,500}?(?:사망한\\s*변사자를?\\s*발견|사망한채)`,'gi');
    for(const match of section.text.matchAll(confirmedIncidentReportWorkStart)){if(section.key!=='medical')continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[3]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const roleMatch=/([가-힣]{2,40}?(?:원|기사|공|교사))\s*으?로/.exec(match[2]??'');const occupation=cleanOccupation(roleMatch?.[1]??'');employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`변사사실확인원으로 확인된 근무기간: ${occupation}`:'변사사실확인원으로 확인된 근무기간',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:163,evidence,searchEligible:true});if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:124,evidence});}
    const confirmedDatedRoleStart=new RegExp(`(?:^|\\n)\\s*[-·○]\\s*(${dateFragment})\\s*부터\\s*([^\\n]{2,80}?)\\s*으?로\\s*근무한\\s*것을[^\\n]{0,220}?확인`,'gim');
    for(const match of section.text.matchAll(confirmedDatedRoleStart)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');if(!startDate)continue;const crossEvents=searchable.filter(candidate=>!['applicant_argument','medical','law','references'].includes(candidate.key)).flatMap(candidate=>[...candidate.text.matchAll(new RegExp(dateFragment,'gi'))].flatMap(item=>{const date=normalizeArchiveDate(item[0]);if(!date||monthsBetween(startDate,date)===null)return[];const afterStart=(item.index??0)+item[0].length;const after=candidate.text.slice(afterStart,afterStart+240);const eventIndex=after.search(/(?:재해|사고)(?:를|가)?\\s*(?:당|발생)|(?:통증|증상)(?:이|을)?[^\\n]{0,50}?발생|(?:상병|질병)(?:이|가)?\\s*(?:발병|진단)|(?:발병(?:하|했|일|일자)|쓰러(?:지|졌)|부상(?:하|했))/);if(eventIndex<0)return[];const between=after.slice(0,eventIndex);if(new RegExp(dateFragment,'i').test(between)||/(?:고용보험|산재보험)[^\\n]{0,80}?(?:신고|확인|취득)/.test(between))return[];return[{candidate,event:{date,index:item.index??0,length:item[0].length+eventIndex+20}}]}));const eventPriority=(key:ArchiveSectionKey)=>key==='application'?0:key==='recognized_facts'?1:key==='reasoning'?2:3;const selected=crossEvents.sort((a,b)=>eventPriority(a.candidate.key)-eventPriority(b.candidate.key)||a.event.date.localeCompare(b.event.date))[0];if(!selected)continue;const duration=durationBetweenArchiveDates(startDate,selected.event.date);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const relatedEvidence=[evidenceAt(selected.candidate,selected.event.index,selected.event.length)];const occupation=cleanOccupation(match[2]??'');employmentHistory.push({startDate,endDate:selected.event.date,durationMonths:duration.months,description:occupation?`객관 자료로 확인된 입사일부터 발병일까지: ${occupation}`:'객관 자료로 확인된 입사일부터 발병일까지',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:164,evidence,relatedEvidence,searchEligible:true});if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:124,evidence});}
    const confirmedBusinessStart=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,120}?사업주로서\\s*(${dateFragment})\\s*개업[^\\n]{0,220}?주\\s*\\d{1,2}일\\s*근무한\\s*것으로\\s*조사`,'gi');
    for(const match of section.text.matchAll(confirmedBusinessStart)){if(!context.decidedOn||['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');const duration=startDate?durationBetweenArchiveDates(startDate,context.decidedOn):null;if(!startDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);employmentHistory.push({startDate,endDate:context.decidedOn,durationMonths:duration.months,description:'사업 개업일부터 판정일까지 확인된 종사기간',evidence});durations.push({duration,kind:'current_employment',confidence:'medium',priority:150,evidence,searchEligible:true,warning:'원문 개업일을 시작일, 판정일을 종료 기준으로 계산했습니다.'});}
    const twoDigitCareerStart=new RegExp(`(?<!\\d)(\\d{2})\\s*년\\s*(\\d{1,2})\\s*월\\s*경부터[^\\n]{0,100}?(?:회사|사업장|㈜|\\(주\\))에\\s*근무해\\s*왔`,'gi');
    for(const match of section.text.matchAll(twoDigitCareerStart)){if(!context.decidedOn||['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const shortYear=Number(match[1]);const month=Number(match[2]);const fullYear=shortYear>=30?1900+shortYear:2000+shortYear;const startDate=`${fullYear}-${String(month).padStart(2,'0')}-01`;const duration=month>=1&&month<=12?durationBetweenArchiveDates(startDate,context.decidedOn):null;if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);employmentHistory.push({startDate,endDate:context.decidedOn,durationMonths:duration.months,description:'두 자리 연도 근무 시작일부터 판정일까지 확인된 종사기간',evidence});durations.push({duration,kind:'current_employment',confidence:'medium',priority:146,evidence,searchEligible:true,warning:'원문의 두 자리 시작연도를 보정하고 판정일을 종료 기준으로 계산했습니다.'});}
    const labeledEntryMonth=new RegExp(`(?:입사일|입사일자)\\s*[:：]\\s*(${monthDateFragment})(?![ \\t]*[.]?[ \\t]*\\d)(?:\\s*\\([^\\n)]{0,140}\\))?`,'gi');
    for(const match of section.text.matchAll(labeledEntryMonth)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const start=normalizeArchiveDateOrMonth(match[1]??'');if(!start)continue;const crossEvents=searchable.filter(candidate=>!['applicant_argument','medical','law','references'].includes(candidate.key)).flatMap(candidate=>[...candidate.text.matchAll(new RegExp(dateFragment,'gi'))].flatMap(item=>{const date=normalizeArchiveDate(item[0]);if(!date||monthsBetween(start.date,date)===null)return[];const afterStart=(item.index??0)+item[0].length;const after=candidate.text.slice(afterStart,afterStart+240);const eventIndex=after.search(/(?:재해|사고)(?:를|가)?\\s*(?:당|발생)|(?:통증|증상)(?:이|을)?[^\\n]{0,50}?발생|(?:상병|질병)(?:이|가)?\\s*(?:발병|진단)|(?:발병(?:하|했|일|일자)|쓰러(?:지|졌)|부상(?:하|했))/);if(eventIndex<0)return[];const between=after.slice(0,eventIndex);if(new RegExp(dateFragment,'i').test(between)||/(?:고용보험|산재보험)[^\\n]{0,80}?(?:신고|확인|취득)/.test(between))return[];return[{candidate,event:{date,index:item.index??0,length:item[0].length+eventIndex+20}}]}));const eventPriority=(key:ArchiveSectionKey)=>key==='application'?0:key==='recognized_facts'?1:key==='reasoning'?2:3;const selected=crossEvents.sort((a,b)=>eventPriority(a.candidate.key)-eventPriority(b.candidate.key)||a.event.date.localeCompare(b.event.date))[0];const endDate=selected?.event.date??context.decidedOn??null;const duration=endDate?durationBetweenArchiveDates(start.date,endDate):null;if(!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const relatedEvidence=selected?[evidenceAt(selected.candidate,selected.event.index,selected.event.length)]:undefined;employmentHistory.push({startDate:start.date,endDate,durationMonths:duration.months,description:selected?'입사 연월부터 재해·발병일까지 확인된 근무기간':'입사 연월부터 판정·결정일까지 확인된 근무기간',evidence});durations.push({duration,kind:'current_employment',confidence:selected?'high':'medium',priority:selected?159:74,evidence,...(relatedEvidence?{relatedEvidence}:{}),searchEligible:Boolean(selected),warning:selected?'원문 입사일이 연월 단위라 해당 월 1일로 환산했습니다.':'원문 입사일이 연월 단위이고 종료일자가 없어 판정·결정일을 종료 기준으로 사용했습니다.'});}
    for(const match of section.text.matchAll(labeledSameYearDateRange)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;
      const year=Number(match[1]);const startDate=normalizeArchiveDate(`${year}.${match[2]}.${match[3]}`);const endDate=normalizeArchiveDate(`${year}.${match[4]}.${match[5]}`);const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;
      if(!startDate||!endDate||!duration)continue;
      const start=new Date(`${startDate}T00:00:00Z`);const end=new Date(`${endDate}T00:00:00Z`);const anchor=new Date(start);anchor.setUTCMonth(anchor.getUTCMonth()+duration.months);const remainderDays=Math.max(0,Math.floor((end.getTime()-anchor.getTime())/86_400_000));const resolvedDuration=remainderDays>0?{text:`${duration.text} ${remainderDays}일`,months:duration.months}:duration;const roundedMonths=Math.max(1,Math.round((end.getTime()-start.getTime())/86_400_000/30.4375));const evidence=evidenceAt(section,match.index??0,match[0].length);
      employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'종료연도가 생략된 현 사업장 근무기간',evidence});durations.push({duration:resolvedDuration,kind:'current_employment',confidence:'high',priority:158,evidence,searchEligible:true,searchMonths:[...new Set([duration.months,roundedMonths])]});
    }
    for(const match of section.text.matchAll(labeledTenureLine)){
      if(['law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const qualifier=String(match[2]??'');const claimOnly=['claim','application','applicant_argument'].includes(section.key);const normalized=qualifier?{text:`${duration.text} ${qualifier}`,months:duration.months}:duration;
      durations.push({duration:normalized,kind:'current_employment',confidence:claimOnly?'low':'high',priority:claimOnly?66:157,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});
    }
    const spacedLabeledTenureLine=new RegExp(`(?:근무\\s*기간|재직\\s*기간|근속\\s*기간|입사\\s*\\(\\s*근무\\s*\\)\\s*일자)[^\\n]{0,210}?(${durationPattern})\\s*(이상|미만)?`,'gi');
    for(const match of section.text.matchAll(spacedLabeledTenureLine)){
      const labeledContext=section.text.slice(Math.max(0,(match.index??0)-100),(match.index??0)+match[0].length+100);if(['law','references'].includes(section.key)||/(?:대부분|각각|여러)\s*(?:의\s*)?사업장[^\n]{0,60}근무\s*기간[^\n]{0,35}(?:넘지\s*않|미만|단기간)/.test(labeledContext))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const qualifier=String(match[2]??'');const normalized=qualifier?{text:`${duration.text} ${qualifier}`,months:duration.months}:duration;const claimOnly=['claim','application','applicant_argument'].includes(section.key);durations.push({duration:normalized,kind:'current_employment',confidence:claimOnly?'low':'high',priority:claimOnly?66:154,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});
    }
    for(const match of section.text.matchAll(entryToEvent)){
      if([...match[0].matchAll(new RegExp(dateFragment,'g'))].length!==2)continue;
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');if(!startDate||!endDate)continue;const duration=durationBetweenArchiveDates(startDate,endDate);if(!duration)continue;
      const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:155,evidence,searchEligible:true});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'입사일부터 재해·발병일까지 확인된 근무기간',evidence});
      const role=new RegExp(`([가-힣A-Za-z· ]{0,40}?${occupationEnding})\\s*으?로\\s*(?:입사하여\\s*)?(?:근무하던|재직하던)`,'i').exec(match[0]);const occupation=cleanOccupation(role?.[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:113,evidence});
    }
    for(const match of section.text.matchAll(hospitalCaregiverDatedEntry)){
      const startDate=normalizeArchiveDate(match[1]??'');if(!startDate)continue;const eventOptions=searchable.flatMap(candidate=>[...candidate.text.matchAll(new RegExp(`(${spacedOcrDateFragment})[^\\n]{0,260}?(?:쓰러|마비|구음장애|증상|통증)[^\\n]{0,220}?(?:진단|발병)`,'gi'))].flatMap(eventMatch=>{const endDate=normalizeSpacedOcrArchiveDate(eventMatch[1]??'');return endDate&&monthsBetween(startDate,endDate)!==null?[{candidate,eventMatch,endDate}]:[]}));const selected=eventOptions.sort((a,b)=>a.endDate.localeCompare(b.endDate))[0];const duration=selected?durationBetweenArchiveDates(startDate,selected.endDate):null;if(!selected||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const relatedEvidence=evidenceAt(selected.candidate,selected.eventMatch.index??0,selected.eventMatch[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:178,evidence,relatedEvidence:[relatedEvidence],searchEligible:true,warning:'원문의 OCR 누락 날짜 구분자를 문맥에 따라 보정했습니다.'});employmentHistory.push({startDate,endDate:selected.endDate,durationMonths:duration.months,description:'병원 간병사 입사일부터 OCR 보정된 발병일까지의 근무기간',evidence});
    }
    for(const match of section.text.matchAll(subjectRangeToNamedEventDate)){
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;
      const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:156,evidence,searchEligible:true});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'근무 시작일부터 문장에 명시된 재해·발병일까지의 재직기간',evidence});
    }
    for(const match of section.text.matchAll(subjectEntryToAccident)){
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:171,evidence,searchEligible:true});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'입사일부터 문장에 처음 명시된 업무상 재해일까지의 근무기간',evidence});
    }
    for(const match of section.text.matchAll(monthEntryToSymptomOnset)){
      const start=normalizeArchiveDateOrMonth(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=start&&endDate?durationBetweenArchiveDates(start.date,endDate):null;if(!start||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:172,evidence,searchEligible:true,warning:'원문 입사일이 연월 단위라 해당 월 1일로 환산했습니다.'});employmentHistory.push({startDate:start.date,endDate,durationMonths:duration.months,description:'입사 연월부터 같은 문장의 증상 발생일까지 확인된 근무기간',evidence});
    }
    for(const match of section.text.matchAll(numberedClaimantAssignmentRange)){
      const startDate=normalizeArchiveDate(match[2]??'');const endDate=normalizeArchiveDate(match[4]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const elapsedDays=(new Date(`${endDate}T00:00:00Z`).getTime()-new Date(`${startDate}T00:00:00Z`).getTime())/86_400_000;const roundedMonths=Math.max(1,Math.round(elapsedDays/30.4375));const evidence=evidenceAt(section,match.index??0,Math.min(match[0].length,240));const endOffset=match[0].lastIndexOf(String(match[4]??''));const relatedEvidence=evidenceAt(section,(match.index??0)+Math.max(0,endOffset),String(match[4]??'').length+100);const rawOccupation=String(match[3]??'').replace(/^.*?(?:건설|공사)\s*현장(?:\s*\([^\n)]{0,160}\))?(?:에서|에)\s*/,'').replace(/\s*업무\s*$/,'').trim();const occupation=cleanExplicitOccupation(rawOccupation)??rawOccupation;durations.push({duration,...(roundedMonths!==duration.months?{searchMonths:[duration.months,roundedMonths]}:{}),kind:'assignment',confidence:'high',priority:172,evidence,relatedEvidence:[relatedEvidence],searchEligible:true});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`파견일부터 사고일까지 확인된 업무기간: ${occupation}`:'파견일부터 사고일까지 확인된 업무기간',evidence});if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:135,evidence,tenureMonths:duration.months});
    }
    for(const match of section.text.matchAll(subjectDatedWorkToAccident)){
      if([...match[0].matchAll(new RegExp(dateFragment,'g'))].length!==2)continue;
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;
      const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:162,evidence,searchEligible:true});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'작업 시작일부터 문장에 명시된 업무상 재해일까지의 근무기간',evidence});
    }
    for(const match of section.text.matchAll(subjectStartDutyToDiagnosis)){
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;
      const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:166,evidence,searchEligible:true});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'업무 시작일부터 같은 문장의 진단일까지 확인된 근무기간',evidence});
    }
    for(const match of section.text.matchAll(entryToExit)){
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');if(!startDate||!endDate)continue;const duration=durationBetweenArchiveDates(startDate,endDate);if(!duration)continue;
      const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:146,evidence});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'입사일부터 퇴직·근무종료일까지 확인된 근무기간',evidence});
    }
    for(const match of section.text.matchAll(subjectEntryToExitStatedDuration)){
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=normalizeArchiveDetailedDuration(match[3]??'');if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const occupation=cleanExplicitOccupation(match[4]??'');
      durations.push({duration,kind:'current_employment',confidence:'high',priority:168,evidence,searchEligible:true});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`원문에 명시된 입사·퇴사 근무기간: ${occupation}`:'원문에 명시된 입사·퇴사 근무기간',evidence});if(occupation)occupations.push({value:occupation,confidence:'high',priority:126,evidence,tenureMonths:duration.months});
    }
    for(const match of section.text.matchAll(yearEmploymentRange)){
      if(['medical','law','references'].includes(section.key))continue;const startYear=Number(match[1]);const endYear=Number(match[2]);if(!Number.isInteger(startYear)||!Number.isInteger(endYear)||endYear<=startYear||endYear-startYear>80)continue;const duration={text:formatArchiveMonths((endYear-startYear)*12),months:(endYear-startYear)*12};const evidence=evidenceAt(section,match.index??0,match[0].length);const startDate=`${startYear}-01-01`;const endDate=`${endYear}-01-01`;const occupation=cleanOccupation(match[3]??'');durations.push({duration,kind:'current_employment',confidence:'medium',priority:144,evidence,searchEligible:true});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`연도 단위로 확인된 근무기간: ${occupation}`:'연도 단위로 확인된 근무기간',evidence});if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'medium',priority:110,evidence});
    }
    for(const match of section.text.matchAll(subjectEmploymentRangeWithDuty)){
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const occupation=cleanExplicitOccupation(match[3]??'');
      durations.push({duration,kind:'current_employment',confidence:'high',priority:160,evidence,searchEligible:true});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:occupation?`확인된 현재 사업장 근무기간: ${occupation}`:'확인된 현재 사업장 근무기간',evidence});if(occupation)occupations.push({value:occupation,confidence:'high',priority:125,evidence});
    }
    const startedWorkToEvent=new RegExp(`(?:${personalSubject}|소외\\s*\\d+)(?:는|은|가|이)?[^\\n]{0,90}?(${dateFragment})\\s*부터[^\\n]{0,160}?(?:근무해\\s*오던|근무하던|재직하던|종사하던)\\s*중[^\\n]{0,80}?(${dateFragment})[^\\n]{0,320}?(?:재해|사고|증상|상병|진단|발병)`,'gi');
    for(const match of section.text.matchAll(startedWorkToEvent)){
      if([...match[0].matchAll(new RegExp(dateFragment,'g'))].length!==2)continue;
      if(/(?:질환|질병|상병|폐렴|통증|증상)?을?\s*(?:앓|투병)/.test(match[0].slice(0,match[0].search(/근무해\s*오던|근무하던|재직하던|종사하던/))))continue;
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');if(!startDate||!endDate)continue;const duration=durationBetweenArchiveDates(startDate,endDate);if(!duration)continue;
      const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:113,evidence});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'근무 시작일부터 재해·발병일까지 확인된 근무기간',evidence});
    }
    const labeledStatedRange=/(?:근무기간|재직기간|근속기간|작업기간)[^\n]{0,140}?\(\s*((?:약\s*)?\d{1,2}\s*년(?:\s*\d{1,2}\s*(?:개월|월))?|(?:약\s*)?\d{1,3}\s*개월)\s*(?:(?:동안|간)?\s*(?:근무|재직|종사))?\s*\)/gi;
    for(const match of section.text.matchAll(labeledStatedRange)){const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:164,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const currentStartStatedDuration=/(?:근무\s*시작|근무시작일|입사일)\s*[:：][^\n]{0,100}?\(\s*(?:진단일|재해일|발병일)\s*기준\s*((?:약\s*)?\d{1,2}\s*년(?:\s*\d{1,2}\s*(?:개월|월))?|(?:약\s*)?\d{1,3}\s*개월)/gi;
    for(const match of section.text.matchAll(currentStartStatedDuration)){const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:161,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const enumeratedCareerRangeKeys=new Set<string>();
    const directCareerLabel=new RegExp(`(근무력|업무력|노출기간|근무기간|업무기간)(?:은|는|이|가|도|상|\\s*또한)?\\s*[)\\]：:\-–—]?[^\\n]{0,90}?(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(directCareerLabel)){
      if(['law','references'].includes(section.key))continue;
      const matchIndex=match.index??0;const matchEnd=matchIndex+match[0].length;const after=section.text.slice(matchEnd,matchEnd+30);const lineStart=section.text.lastIndexOf('\n',matchIndex-1)+1;const lineEnd=section.text.indexOf('\n',matchEnd);const fullLine=section.text.slice(lineStart,lineEnd<0?section.text.length:lineEnd);const labelLine=section.text.slice(matchIndex,lineEnd<0?section.text.length:lineEnd);const detailedSuffix=/^\s*\d{1,3}\s*일/.exec(after)?.[0]??'';const duration=normalizeArchiveDetailedDuration(`${match[2]??''}${detailedSuffix}`);
      if(!duration||/^\s*(?:이상|(?:에\s*)?미달|(?:에\s*)?미만|을\s*넘지\s*않)/.test(after)||/합계/.test(match[0])&&/\d[\d,]*\s*일/.test(labelLine))continue;
      const rangeMatch=new RegExp(`(${flexibleDateFragment})\\s*(?:~|∼|～)\\s*(${flexibleDateFragment})`,'i').exec(fullLine);const range=rangeMatch?normalizedWorkRange(rangeMatch[1]??'',rangeMatch[2]??''):null;
      const label=String(match[1]??'');const evidence=evidenceAt(section,matchIndex,match[0].length+detailedSuffix.length);const knownCurrentRange=Boolean(range&&employmentHistory.some(period=>period.startDate===range.startDate&&period.endDate===range.endDate&&/(?:명시된|현재|소속)\s*(?:사업장\s*)?근무기간/.test(period.description??'')));const directKind:ArchiveTenureKind=/노출/.test(label)?'exposure':knownCurrentRange?'current_employment':range?'prior_employment':'total_employment';durations.push({duration,kind:directKind,confidence:'high',priority:knownCurrentRange||!range?160:118,evidence,searchEligible:true,...(range&&!knownCurrentRange?{primaryEligible:false,representativeEligible:false,warning:'직업력 표의 개별 근무기간으로 전체 경력 합계와 구분했습니다.'}:{})});
      if(range){const signature=`${range.startDate}:${range.endDate}`;const period={startDate:range.startDate,endDate:range.endDate,durationMonths:duration.months,description:'원문 표에 명시된 실제 근무기간',evidence};const existingIndex=employmentHistory.findIndex(item=>item.startDate===range.startDate&&item.endDate===range.endDate);if(existingIndex>=0)employmentHistory[existingIndex]=period;else employmentHistory.push(period);enumeratedCareerRangeKeys.add(signature);}
    }
    const certifiedDetailedCareer=new RegExp(`(${dateFragment})\\s*부터\\s*(${dateFragment})\\s*까지\\s*(?:약\\s*)?(\\d{1,3})\\s*월\\s*(\\d{1,3})\\s*일간[^\\n]{0,120}?(?:업무|작업)(?:를|을)?\\s*(?:수행|담당|근무|종사)`,'gi');
    for(const match of section.text.matchAll(certifiedDetailedCareer)){const matchIndex=match.index??0;const before=section.text.slice(Math.max(0,matchIndex-180),matchIndex);if(!/경력증명서/.test(before))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const months=Number(match[3]);const days=Number(match[4]);if(!startDate||!endDate||months<=0||months>960||days<=0||days>366)continue;const duration={text:`${months}개월 ${days}일`,months};const evidence=evidenceAt(section,matchIndex,match[0].length);durations.push({duration,kind:'prior_employment',confidence:'high',priority:118,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'경력증명서의 개별 과거 근무기간으로 전체 경력 합계와 구분했습니다.'});const existingIndex=employmentHistory.findIndex(item=>item.startDate===startDate&&item.endDate===endDate);const period={startDate,endDate,durationMonths:months,description:'경력증명서에 명시된 실제 근무기간',evidence};if(existingIndex>=0)employmentHistory[existingIndex]=period;else employmentHistory.push(period);}
    const eventBasisCurrentTenure=new RegExp(`근무기간(?:은|이|가)?[^\\n]{0,45}?(?:진단일|재해일|발병일)\\s*기준[^\\n]{0,30}?(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(eventBasisCurrentTenure)){if(['medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:162,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const confirmedCurrentOccupationDuration=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?(?:현|현재)\\s*직업에\\s*(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?)\\s*간?\\s*종사한\\s*것으로\\s*확인`,'gi');
    for(const match of section.text.matchAll(confirmedCurrentOccupationDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDetailedDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:172,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const confirmedCurrentWorkplaceDurations=[
      new RegExp(`(?:(?:소속|동|해당|상기)\\s*사업장|당사\\s*현장)[^\\n]{0,260}?(?:입사|채용)[^\\n]{0,180}?(?:진단일|재해일|발병일)(?:\\([^)]{0,40}\\))?\\s*(?:까지|기준)\\s*(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?)[^\\n]{0,220}?(?:근무|재직|종사|수행)[^\\n]{0,100}?(?:확인|하였|하였다|함|한)`,'gi'),
      new RegExp(`(?:(?:소속|동|해당|상기|당사)\\s*(?:사업장|현장))[^\\n]{0,180}?(?:근무력|근무기간|재직기간)(?:은|이|가)?\\s*[:：]?\\s*(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?)`,'gi'),
      new RegExp(`(?:${dateFragment})[^\\n]{0,80}?(?:입사|채용)[^\\n]{0,100}?(?:진단일|재해일|발병일)(?:\\([^)]{0,40}\\))?\\s*까지\\s*(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?)\\s*(?:정도|동안|간)?[^\\n]{0,80}?(?:근무|재직|종사)`,'gi'),
    ];
    for(const pattern of confirmedCurrentWorkplaceDurations)for(const match of section.text.matchAll(pattern)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDetailedDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:176,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    if(!['claim','application','applicant_argument','medical','law','references'].includes(section.key))for(const lineMatch of section.text.matchAll(/(?:^|\n)([^\n]*(?:소속|상기|해당|동)\s*사업장[^\n]*)/gim)){const line=String(lineMatch[1]??'');const items=[...line.matchAll(new RegExp(`([가-힣A-Za-z· ]{1,50}?(?:업무|작업|운전직))(?:를|을|으로)?\\s*(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?)`,'gi'))];if(items.length<2)continue;for(const item of items){const duration=normalizeArchiveDetailedDuration(item[2]);if(!duration)continue;const offset=(lineMatch.index??0)+Math.max(0,lineMatch[0].indexOf(line))+(item.index??0);durations.push({duration,kind:'assignment',confidence:'high',priority:122,evidence:evidenceAt(section,offset,item[0].length),searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'현 사업장 전체 재직 안에 열거된 개별 업무·배치기간입니다.'});}}
  const directlyDatedEntryIncident=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?(${dateFragment})(?:(?!${dateFragment})[^\\n]){0,80}?(?:입사|채용|취업)[^\\n]{0,420}?(${dateFragment})[^\\n]{0,160}?(?:쓰러|의식을\\s*잃|재해|사고|부상|통증[^\\n]{0,30}?(?:발생|느끼)|(?:마비|구음장애|증상)[^\\n]{0,40}?(?:발생|나타)|상병[^\\n]{0,30}?(?:발병|진단))`,'gi');
  const relativeSameDayEntryIncident=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?(${dateFragment})[^\\n]{0,100}?(?:입사|채용)(?:(?!${dateFragment})[^\\n]){0,180}?(?:같은\\s*날|당일)[^\\n]{0,300}?(?:쓰러|의식을\\s*잃|재해|사고|부상|통증|증상|마비|진단)`,'gi');
  const namedWorkerEntryToDeath=new RegExp(`(?:소외\\s*\\d+|망인|고인)(?:은|는|이|가)?[^\\n]{0,180}?(${dateFragment})[^\\n]{0,160}?(?:입사|채용)[^\\n]{0,260}?사망\\s*시까지[^\\n]{0,180}?(?:근무|재직|종사)`,'gi');
    const directlyDatedOpenDutyIncident=new RegExp(`${personalSubject}(?:는|은|가|이)[\\s\\S]{0,180}?(${dateFragment})\\s*부터[\\s\\S]{0,420}?(?:업무|작업)(?:를|을)?\\s*(?:담당|수행)(?:해|하여)\\s*온[\\s\\S]{0,120}?(${dateFragment})[\\s\\S]{0,120}?(?:쓰러|의식을\\s*잃|재해|사고|부상|통증[\\s\\S]{0,30}?(?:발생|느끼)|상병[\\s\\S]{0,30}?(?:발병|진단))`,'gi');
    for(const match of section.text.matchAll(directlyDatedEntryIncident)){if(['claim','applicant_argument','medical','law','references'].includes(section.key)||section.key==='application'&&/주장/.test(match[0])||/(?:근로자들에게\s*급여|근로자들을[^\n]{0,80}?채용|채용한\s*것으로\s*신고)/.test(match[0]))continue;const precedingCareer=section.text.slice(match.index??0,(match.index??0)+Math.max(0,match[0].indexOf(match[1]??'')));if(/\d{4}\s*년(?:경)?부터[^\n]{0,120}?(?:업무에\s*종사|직업을\s*시작)/.test(precedingCareer))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:178,evidence,searchEligible:true});if(!employmentHistory.some(period=>period.startDate===startDate&&period.endDate===endDate))employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'입사·채용·취업일부터 같은 원문 문장의 재해·발병일까지의 근무기간',evidence});}
    for(const match of section.text.matchAll(relativeSameDayEntryIncident)){if(['claim','applicant_argument','medical','law','references'].includes(section.key))continue;const date=normalizeArchiveDate(match[1]??'');if(!date)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration:{text:'1일',months:1},kind:'current_employment',confidence:'high',priority:191,evidence,searchEligible:false});employmentHistory.push({startDate:date,endDate:date,durationMonths:1,description:'입사·채용 당일 발생한 재해·증상까지의 근무',evidence});}
    for(const match of section.text.matchAll(namedWorkerEntryToDeath)){if(['claim','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');const death=startDate?officialDeathAfter(startDate):null;const duration=startDate&&death?durationBetweenArchiveDates(startDate,death.event.date):null;if(!startDate||!death||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:190,evidence,relatedEvidence:[death.evidence],searchEligible:true});employmentHistory.push({startDate,endDate:death.event.date,durationMonths:duration.months,description:'기명 근로자의 입사일부터 사망일까지 확인된 근무기간',evidence});}
    for(const match of section.text.matchAll(directlyDatedOpenDutyIncident)){
      const beforeMatch=section.text.slice(Math.max(0,(match.index??0)-220),match.index??0);const startOffset=Math.max(0,match[0].indexOf(match[1]??''));const ownershipPrefix=`${beforeMatch}${match[0].slice(0,startOffset)}`;const proceduralFactsInClaim=section.key==='claim'&&/처분의\s*경위[\s\S]{0,220}$/.test(ownershipPrefix);
      if(section.key==='claim'&&!proceduralFactsInClaim||['applicant_argument','medical','law','references'].includes(section.key)||section.key==='application'&&/주장/.test(match[0]))continue;
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;
      if(!startDate||!endDate||!duration)continue;
      const evidence:ArchiveEvidence={section:section.key,heading:section.heading,quote:match[0].replace(/\s+/g,' ').trim().slice(0,500)};
      durations.push({duration,kind:proceduralFactsInClaim?'stated':'current_employment',confidence:proceduralFactsInClaim?'low':'high',priority:proceduralFactsInClaim?72:178,evidence,searchEligible:true,...(proceduralFactsInClaim?{warning:'청구취지 아래 처분 경위에 기재된 업무 시작일과 사건일을 연결한 기간입니다.'}:{})});
      if(!employmentHistory.some(period=>period.startDate===startDate&&period.endDate===endDate))employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'업무 시작일부터 같은 원문 문장의 재해·발병일까지의 근무기간',evidence});
    }
    const confirmedConstructionCareer=new RegExp(`건설업\\s*보통인부\\s*(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?)\\s*간\\s*(?:근무|재직|종사|수행)`,'gi');
    for(const match of section.text.matchAll(confirmedConstructionCareer)){if(['claim','medical','law','references'].includes(section.key))continue;const local=section.text.slice(Math.max(0,(match.index??0)-220),(match.index??0)+match[0].length);if(['application','applicant_argument'].includes(section.key)&&!/객관적\s*(?:인)?\s*자료/.test(local))continue;const duration=normalizeArchiveDetailedDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:171,evidence:evidenceAt(section,Math.max(0,(match.index??0)-Math.min(180,match.index??0)),match[0].length+Math.min(180,match.index??0)),searchEligible:true});}
    const confirmedPriorOccupationSeries=/이전\s*직업의\s*경우\s*[,，:]\s*([^\n]{0,700}?)\s*의\s*기간\s*동안\s*종사한\s*것으로\s*확인/gi;
    for(const series of section.text.matchAll(confirmedPriorOccupationSeries)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const seriesText=String(series[1]??'');for(const item of seriesText.matchAll(new RegExp(`([가-힣A-Za-z·/ ]{1,40}?)에\\s*(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?)`,'gi'))){const duration=normalizeArchiveDetailedDuration(item[2]);if(!duration)continue;const evidence=evidenceAt(section,(series.index??0)+Math.max(0,series[0].indexOf(seriesText))+(item.index??0),item[0].length);durations.push({duration,kind:'prior_employment',confidence:'high',priority:121,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'원문이 이전 직업의 개별 종사기간으로 명시한 값입니다.'});}}
    const entryToEventParenthesized=new RegExp(`(?:입사\\s*일자|입사일자|입사일)[^\\n]{0,90}?\\((?:입사일부터\\s*)?(?:진단일|재해일|발병일)\\s*까지\\s*(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(entryToEventParenthesized)){if(['medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:164,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const labeledEntryToEventDuration=new RegExp(`근무기간[^\\n]{0,120}?현재[^\\n]{0,30}?\\(\\s*입사일부터\\s*(?:진단일|재해일|발병일)\\s*까지\\s*(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(labeledEntryToEventDuration)){if(['medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:166,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const lineLabeledWorkDuration=new RegExp(`(?:^|\\n)\\s*(?:담당\\s*)?(?:업무|작업)\\s*[:(]\\s*(${durationPattern})`,'gim');
    for(const match of section.text.matchAll(lineLabeledWorkDuration)){if(['medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:159,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const confirmedCareerPhrases=new RegExp(`(?:(?:근무이력|고용보험|경력증명원)[^\\n]{0,180}?(?:근무하였음이|근무한\\s*것으로)\\s*확인됨\\s*\\(|(?:근무한\\s*경력이|근로를\\s*시작한지|소속\\s*사업장에서|중량물\\s*취급\\s*업무는|(?:업무를\\s*)?작업을\\s*1일\\s*\\d{1,2}시간|업무를\\s*작업을)\\s*)(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(confirmedCareerPhrases)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key)||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:163,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const confirmedFourInsuranceDuration=new RegExp(`(${durationPattern})\\s*(?:동안|정도|가량)?[^\\n]{0,140}?4대보험(?:에)?\\s*(?:가입|취득)[^\\n]{0,220}?(?:재해조사서|객관적\\s*(?:자료|기록)|구체적으로)?[^\\n]{0,100}?(?:확인(?:되|됨|된다|된)|기재(?:되|됨))`,'gi');
    for(const match of section.text.matchAll(confirmedFourInsuranceDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:173,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true,warning:'원처분기관 조사자료에서 확인된 4대보험 가입기간입니다.'});}
    const objectivelyConfirmedTaskCareer=new RegExp(`([가-힣A-Za-z0-9·,/ ()]{2,90}?(?:업무|작업))\\s*(${durationPattern})[^\\n]{0,260}?(?:사실이|이력이|직력이)?\\s*객관적으로\\s*확인`,'gi');
    for(const match of section.text.matchAll(objectivelyConfirmedTaskCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[2]);const occupation=cleanExplicitOccupation(match[1]??'');if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'total_employment',confidence:'high',priority:174,evidence,searchEligible:true});if(occupation)occupations.push({value:occupation,confidence:'high',priority:134,evidence,tenureMonths:duration.months});}
    const confirmedRoleCareer=new RegExp(`(?:(?:고용보험|객관적\\s*자료|직업력)[^\\n]{0,180}?([가-힣A-Za-z· ]{2,40}?(?:원|공|기사|운전|조리|목공))으?로\\s*(?:약\\s*)?|(?:과거\\s*)?종사\\s*이력\\s*\\([^\\n]{0,50}?)(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(confirmedRoleCareer)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key)||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[2]??'')))continue;const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'total_employment',confidence:'high',priority:162,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:124,evidence});}
    const roleSpecificAssessedDuration=new RegExp(`([가-힣A-Za-z· ]{2,60}?(?:업무|작업))\\s*[:：]\\s*(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(roleSpecificAssessedDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key)||/(?:발병|재해|사고|상병)[^\\n]{0,50}?(?:전|이전|직전)/.test(match[0]))continue;const duration=normalizeArchiveDuration(match[2]);const occupation=cleanExplicitOccupation(match[1]??'');if(!duration||!occupation)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'total_employment',confidence:'high',priority:163,evidence,searchEligible:true});occupations.push({value:occupation,confidence:'high',priority:125,evidence});}
    const confirmedExposureDuration=new RegExp(`(${durationPattern})\\s*간의\\s*(?:업무|작업)\\s*노출`,'gi');
    for(const match of section.text.matchAll(confirmedExposureDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'exposure',confidence:'high',priority:162,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const reportedNoiseExposureDuration=new RegExp(`(${durationPattern})\\s*이상\\s*소음성?\\s*환경에서\\s*작업(?:을|를)?\\s*하였다고\\s*하`,'gi');
    for(const match of section.text.matchAll(reportedNoiseExposureDuration)){const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;durations.push({duration:{text:`${duration.text} 이상`,months:duration.months},kind:'exposure',confidence:'low',priority:58,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'진료기록에 인용된 당사자 진술의 소음 노출기간으로 객관적 직력과 구분해 보존했습니다.'});}
    const confirmedMedicalRecordCareer=new RegExp(`(?:진료기록|직력\\s*정보)[^\\n]{0,180}?([가-힣A-Za-z· ]{0,36}?(?:광산|탄광|업무|작업))\\s*근무\\s*(${durationPattern})[^\\n]{0,120}?(?:확인|기재)`,'gi');
    for(const match of section.text.matchAll(confirmedMedicalRecordCareer)){if(['claim','application','applicant_argument','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'total_employment',confidence:'high',priority:162,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:120,evidence});}
    const claimedRoleDuration=new RegExp(`(?:재해자|신청인|청구인)(?:의)?\\s*주장[^\\n]{0,300}?([가-힣A-Za-z· ]{2,50}?(?:업무|작업|운전|진열관리))\\s*(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(claimedRoleDuration)){const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'total_employment',confidence:'low',priority:58,evidence,searchEligible:true,primaryEligible:false,warning:'신청인 측 주장에 기재된 경력으로 객관적 자료와 구분해 보존했습니다.'});const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'low',priority:70,evidence});}
    const confirmedDescribedWorkDuration=new RegExp(`(?:(?:이러한|해당|위와\\s*같은)\\s*(?:허리부담)?\\s*(?:업무|작업)(?:를|을)?|(?:허리|어깨|무릎)?부담업무(?:를|을)?|작업\\s*\\([^)]{1,30}\\)(?:을|를)?|주방업무(?:는|은)|작업반장직(?:을|를))\\s*(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(confirmedDescribedWorkDuration)){if(['medical','law','references'].includes(section.key)||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:158,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const occupationSpecificTenure=/직종별\s*근무기간\s*[:：]\s*[^\n]{0,140}?((?:약\s*)?\d{1,2}\s*년(?:\s*\d{1,2}\s*(?:개월|월))?|(?:약\s*)?\d{1,3}\s*개월)/gi;
    for(const match of section.text.matchAll(occupationSpecificTenure)){if(['medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:166,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const diagnosisDateConfirmedCareer=/(?:진단일|판정일|재해일|발병일)\s*(?:\([^\n)]{0,50}\))?\s*기준[^\n]{0,220}?((?:약\s*)?\d{1,2}\s*년(?:\s*\d{1,2}\s*(?:개월|월))?|(?:약\s*)?\d{1,3}\s*개월)(?:\s*(?:정도|가량))?(?:을|를)?\s*([가-힣A-Za-z0-9·,/ ()]{1,90}?(?:업무|작업))(?:를|을)?\s*(?:수행|담당|근무|종사)(?:한|하였|하였다|했)[^\n]{0,80}?(?:확인|조사)(?:되|된|하|됨|함)/gi;
    for(const match of section.text.matchAll(diagnosisDateConfirmedCareer)){if(['medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const current=/(?:소속|현)\s*사업장[^\n]{0,120}?(?:입사|진단일까지)/.test(match[0])||/입사하여\s*진단일까지/.test(match[0]);const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:current?'current_employment':'total_employment',confidence:'high',priority:current?170:165,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(String(match[2]??'').replace(/\s*(?:업무|작업)\s*$/,''));if(occupation)occupations.push({value:occupation,confidence:'high',priority:131,evidence,tenureMonths:duration.months});}
    const objectivelyConfirmedCareer=/(?:근거\s*자료|객관적\s*(?:자료|기록))[^\n]{0,100}?(?:확인\s*가능한|확인되는)\s*(?:근무기간|근무력|직력)(?:은|이|가)?\s*((?:약\s*)?\d{1,2}\s*년(?:\s*\d{1,2}\s*(?:개월|월))?|(?:약\s*)?\d{1,3}\s*개월)/gi;
    for(const match of section.text.matchAll(objectivelyConfirmedCareer)){if(['medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'total_employment',confidence:'high',priority:165,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const entryElapsedToEvent=new RegExp(`(?:입사|채용)(?:한|된)?\\s*후\\s*(${durationPattern})\\s*만(?:에|이)?[^\\n]{0,100}?(?:상병|질병|증상|재해|사고)[^\\n]{0,50}?(?:발병|발생|진단)`,'gi');
    for(const match of section.text.matchAll(entryElapsedToEvent)){const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:114,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    const relativeEntryDays=new RegExp(`(?:상병|질병|재해|사고)\\s*(?:발생|발병)?\\s*(\\d{1,3})\\s*일\\s*전인\\s*(${dateFragment})[^\\n]{0,100}?(?:입사|채용)`,'gi');
    for(const match of section.text.matchAll(relativeEntryDays)){const beforeRelative=section.text.slice(Math.max(0,(match.index??0)-120),match.index??0);const lastPersonal=Math.max(beforeRelative.lastIndexOf('원고'),beforeRelative.lastIndexOf('신청인'),beforeRelative.lastIndexOf('청구인'),beforeRelative.lastIndexOf('재해자'),beforeRelative.lastIndexOf('피재자'),beforeRelative.lastIndexOf('망인'));const thirdParties=[...beforeRelative.matchAll(/소외\s*\d+/g)];const lastThirdParty=thirdParties.at(-1)?.index??-1;if(lastPersonal<0||lastThirdParty>lastPersonal)continue;const days=Number(match[1]);if(days>0&&days<=366)durations.push({duration:{text:`${days}일`,months:Math.max(1,Math.round(days/30.4375))},kind:'current_employment',confidence:'high',priority:149,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    const totalWorkedDays=/(?:입사일로부터|채용된\s*이후|입사한\s*이후)[^\n]{0,70}?총\s*(\d{1,3})\s*일(?:을|간)?\s*(?:작업|근무)/gi;
    for(const match of section.text.matchAll(totalWorkedDays)){const days=Number(match[1]);if(days>0&&days<=366)durations.push({duration:{text:`${days}일`,months:Math.max(1,Math.round(days/30.4375))},kind:'current_employment',confidence:'high',priority:148,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    const actualWorkedDays=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,500}?실제\\s*작업일수(?:는|가)?[^\\n]{0,100}?총\\s*(\\d{1,3})\\s*일`,'gi');
    for(const match of section.text.matchAll(actualWorkedDays)){const days=Number(match[1]);if(days>0&&days<=366)durations.push({duration:{text:`${days}일`,months:Math.max(1,Math.round(days/30.4375))},kind:'current_employment',confidence:'high',priority:155,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const confirmedPerformedDuration=/(?:실제로\s*)?(?:[^\n]{0,60}?\s)?(?:업무|작업|근무|노무)(?:를|을)?\s*(?:수행|제공|근무|종사)(?:한|하였던)?\s*기간(?:은|이|:|：)?\s*((?:약\s*)?(?:\d{1,2}\s*년(?:\s*\d{1,2}\s*(?:개월|월))?|\d{1,3}\s*개월))/gi;
    for(const match of section.text.matchAll(confirmedPerformedDuration)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:158,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const assessedWorkDuration=/(?:업무|직업력|근무력)(?:는|은|이|가)?\s*(?:약\s*)?(\d{1,2})\s*여?년(?!\s*(?:이상|미만))\s*(?:정도)?[^\n]{0,50}?(?:파악|확인)(?:되|하)/gi;
    for(const match of section.text.matchAll(assessedWorkDuration)){if(/(?:이상|미만)/.test(match[0]))continue;const years=Number(match[1]);if(years>0&&years<=80)durations.push({duration:{text:`${years}년`,months:years*12},kind:'total_employment',confidence:'high',priority:159,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const objectivelyWorkedDays=/(?:객관적\s*(?:자료|기록)(?:상)?[^\n]{0,80}?)?(?:확인되는\s*)?(?:업무|작업|근무)\s*이력[^\n]{0,220}?(?:사이에|기간\s*중)[^\n]{0,40}?총\s*([\d,]{2,6})\s*일/gi;
    for(const match of section.text.matchAll(objectivelyWorkedDays)){const days=Number(String(match[1]??'').replaceAll(',',''));if(days>0&&days<=20_000)durations.push({duration:{text:`${days.toLocaleString('ko-KR')}일`,months:Math.max(1,Math.round(days/30.4375))},kind:'total_employment',confidence:'high',priority:159,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const objectiveSourceTotalDays=/(?:객관적(?:인)?\s*(?:자료|기록)|고용보험|건설근로자\s*경력증명서)[^\n]{0,260}?총\s*([\d,]{2,6})\s*일(?:간)?/gi;
    for(const match of section.text.matchAll(objectiveSourceTotalDays)){if(['medical','law','references'].includes(section.key))continue;const days=Number(String(match[1]??'').replaceAll(',',''));if(days<=0||days>20_000)continue;const documentary=/(?:고용보험|경력증명서)/.test(match[0]);const claimOnly=['claim','application','applicant_argument'].includes(section.key)&&!documentary;durations.push({duration:{text:`${days.toLocaleString('ko-KR')}일`,months:Math.max(1,Math.round(days/30.4375))},kind:'total_employment',confidence:claimOnly?'low':'high',priority:claimOnly?64:164,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true,...(claimOnly?{primaryEligible:false,warning:'당사자 측이 객관적 자료로 제시한 총 근무일수로 판정기관 확인값과 구분해 보존했습니다.'}:{})});}
    const confirmedDailyInsuranceHistory=/(?:4대보험\s*취득이력상[^\n]{0,180}?)?고용보험\s*피보험자\s*일용근로\s*취득이력(?:은|이|:|：)?\s*([\d,]{2,6})(?:\s*일)?\s*(?:로\s*)?확인/gi;
    for(const match of section.text.matchAll(confirmedDailyInsuranceHistory)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const days=Number(String(match[1]??'').replaceAll(',',''));if(days>0&&days<=20_000)durations.push({duration:{text:`${days.toLocaleString('ko-KR')}일`,months:Math.max(1,Math.round(days/30.4375))},kind:'total_employment',confidence:'high',priority:166,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const confirmedInsuranceWorkedDays=/(?:고용보험|객관적\s*(?:자료|기록))[^\n]{0,180}?(?:약\s*)?(\d{2,5})\s*일\s*(?:정도)?[^\n]{0,120}?(?:업무|작업)(?:을|를)?\s*(?:수행|근무|종사)(?:한|하였|하였다|했)[^\n]{0,50}?확인/gi;
    for(const match of section.text.matchAll(confirmedInsuranceWorkedDays)){const dayOffset=match[0].indexOf(match[1]??'');const beforeDay=match[0].slice(Math.max(0,dayOffset-45),dayOffset);if(/\d{1,2}\s*년(?:\s*\d{1,2}\s*(?:개월|월))?\s*$|\d{1,3}\s*(?:개월|월)\s*$/.test(beforeDay))continue;const days=Number(match[1]);if(days>0&&days<=20_000)durations.push({duration:{text:`${days}일`,months:Math.max(1,Math.round(days/30.4375))},kind:'total_employment',confidence:'high',priority:160,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    const statedEntryToEventDuration=/(?:고용기간|입사일|채용일)[^\n]{0,120}?\[?\s*입사일부터\s*(?:재해|사고|상병|질병)?\s*(?:발생|발병)?일까지\s*(?:약\s*)?([^\]\n]{1,30}?(?:년|개월|월|일)(?:\s*\d{1,3}\s*(?:개월|월|일))?)/gi;
    for(const match of section.text.matchAll(statedEntryToEventDuration)){const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:161,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(ownerOperationToEvent)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:174,evidence,searchEligible:true,warning:'당사자의 회사 운영 시작일부터 원문 사건일까지 계산한 사업 운영기간입니다.'});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'사업 운영 시작일부터 재해·발병일까지의 운영기간',evidence});
    }
    for(const match of section.text.matchAll(datedEmploymentToEvent)){
      const firstDateOffset=match[0].indexOf(match[1]??'');const secondDateOffset=match[0].lastIndexOf(match[2]??'');const beforeFirstDate=match[0].slice(0,firstDateOffset);const between=match[0].slice(firstDateOffset+String(match[1]??'').length,secondDateOffset);const beforeSecondDate=match[0].slice(Math.max(0,secondDateOffset-1200),secondDateOffset);const afterSecondDate=match[0].slice(secondDateOffset);const afterSecondDateTail=afterSecondDate.slice(String(match[2]??'').length);const beginsAnotherPeriod=/부터/.test(afterSecondDate.slice(0,50));const medicalHistoryEnd=/(?:진료|수진|치료)[\s\S]{0,1200}$/i.test(beforeSecondDate)&&!/^[^\n]{0,100}?(?:재해|사고(?:를|가)\s*(?:당|발생)|발병|사망|쓰러|쓰려|부상)/.test(afterSecondDateTail);const proceduralIndex=afterSecondDateTail.slice(0,180).search(/(?:처분|심사청구|재심사청구|판결|항소|소송|기각|인용)/);const directEventIndex=afterSecondDateTail.slice(0,180).search(/(?:재해|사고)(?:를|가)?\s*(?:당|발생)|(?:상병|질병)(?:이|가)?\s*(?:발병|진단)|(?:발병|진단|사망|쓰러|쓰려)/);const proceduralEnd=proceduralIndex>=0&&(directEventIndex<0||proceduralIndex<directEventIndex);const explicitEndedWorkRange=new RegExp(`${dateFragment}\\s*(?:경)?\\s*까지[^\\n]{0,220}?(?:(?:근무|재직|종사|일)(?:하|해|했|한|함|하였다|하였)|(?:업무|작업)(?:을|를)?\\s*(?:수행|담당))`,'i').test(between);const falseEndDate=beginsAnotherPeriod||medicalHistoryEnd||proceduralEnd||explicitEndedWorkRange||/(?:일반|특수)?건강\s*검진|검진\s*결과|문진\s*내용|진료\s*기록|의무\s*기록|MRI|CT|영상\s*검사|촬영(?:한|일|일자)?|사고\s*,\s*추출|치주(?:염|병)|치아상실|발치/i.test(afterSecondDate)||/^[\s.,，]*(?:경\s*)?부터[^\n]{0,120}?(?:상병|질병|재해|사고)(?:의\s*)?(?:발생|발병)?일(?:까지|전|이전)/.test(afterSecondDateTail);if(/(?:퇴사|퇴직|근로관계\s*종료|고용관계\s*종료)/.test(between)||/(?:재해|사고|상병|질병|발병|증상)[^\n]{0,80}?(?:\d{1,2}\s*주\s*)?(?:전|이전|직전)(?:인)?\s*$/.test(beforeFirstDate)||falseEndDate||/(?:발병\s*전|재해\s*발생\s*이전|업무\s*시간|근무\s*시간|평균\s*근무시간)/.test(afterSecondDate))continue;
      const rangeEndpoint=/[~∼～]\s*$/.test(beforeSecondDate);const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(rangeEndpoint||!startDate||!endDate||!duration||(startDate===endDate&&!/(?:당일|같은\s*날)[^\n]{0,80}?(?:재해|사고)/.test(match[0])))continue;const contradictoryIntermediate=[...between.matchAll(new RegExp(dateFragment,'gi'))].map(item=>normalizeArchiveDate(item[0])).filter((date):date is string=>Boolean(date)).some(date=>monthsBetween(startDate,date)===null);if(contradictoryIntermediate)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const eventOffset=(match.index??0)+secondDateOffset;const eventEvidence=evidenceAt(section,eventOffset,String(match[2]??'').length+80);
      durations.push({duration,kind:'current_employment',confidence:'high',priority:151,evidence,relatedEvidence:[eventEvidence],searchEligible:true});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'근무 시작일부터 원문에 명시된 재해·발병·사망일까지의 재직기간',evidence});const explicitRole=/(사무직|생산직|관리직)/.exec(match[0])?.[1];if(explicitRole)occupations.push({value:explicitRole,confidence:'high',priority:116,evidence});
    }
    for(const match of section.text.matchAll(subjectActivityRange)){
      const relativeRangeOffset=Math.max(0,match[0].indexOf(String(match[1]??'')));const rangeOffset=(match.index??0)+relativeRangeOffset;const rangePrefix=match[0].slice(0,relativeRangeOffset);const lastPersonalOwner=[...rangePrefix.matchAll(new RegExp(personalSubject,'g'))].at(-1)?.index??-1;const lastOrganizationOwner=[...rangePrefix.matchAll(/○{2,}\s*(?:시|도|군|구|공단|공사|회사|법인|병원|학회|협회)(?:은|는|이|가)?/g)].at(-1)?.index??-1;if(['medical','law','references'].includes(section.key)||lastOrganizationOwner>lastPersonalOwner||thirdPartyOwnsAt(section.text,rangeOffset))continue;const range=normalizedWorkRange(match[1]??'',match[2]??'');if(!range)continue;
      const priorCareerRange=/(?:입사\s*이전|과거(?:\s*직력)?)/.test(rangePrefix.slice(-100));const matchEnd=(match.index??0)+match[0].length;const sameLineTail=section.text.slice(matchEnd,matchEnd+120).split('\n',1)[0]??'';const activityRangeContext=`${match[0]}${sameLineTail}`;
      const invalidWindow=/(?:조사대상|재해|사고|상병|질병|발병)[^\n]{0,140}(?:전|이전|직전)|(?:휴일|휴무|휴가|연휴|결근|회식|콜대기)|(?:단\s*)?하루도\s*쉬지\s*않고|근무하지\s*않|정상\s*근무|정상적으로\s*근무|부상\s*사실|(?:근무|재직|종사)하였다고[^\n]{0,50}(?:단정|인정|보기)(?:하기)?\s*어렵|근무한\s*날/.test(activityRangeContext);if(invalidWindow)continue;
      const tail=match[0].slice(match[0].lastIndexOf(match[2]??'')+String(match[2]??'').length);const medicalOnly=/(?:요양|치료|진료|입원|통원)/.test(match[0])&&!/(?:회사|사업장|공장|광업소|탄광|공사현장|현장|철도|채탄|굴진|용접|분진|선로정비|생산직|사무직)/.test(match[0]);if(medicalOnly)continue;
      const evidence=evidenceAt(section,match.index??0,match[0].length);const claimOnly=['claim','application','applicant_argument'].includes(section.key);const roleMatch=new RegExp(`([가-힣A-Za-z·, ]{1,60}?${occupationEnding})\\s*으?로\\s*(?:근무|재직|종사)`,'i').exec(tail);const taskMatch=/([가-힣A-Za-z0-9· ]{1,60}?(?:업무|작업|용접|채탄|굴진|전차|크레인\s*운전|선로정비|상담|청소|가공|굴착))[^\n]{0,30}?(?:수행|담당|하였|하였다|했|한|하며|하면서)/i.exec(tail);const occupation=cleanOccupation(roleMatch?.[1]??taskMatch?.[1]??'');const description=occupation?`명시된 업무 수행기간: ${occupation}`:'명시된 업무 수행기간';const transitionsToLaterAssignment=/^\s*[.]?\s*부터/.test(tail);const historicalComponent=priorCareerRange||transitionsToLaterAssignment;
      durations.push({duration:range.duration,kind:historicalComponent?'prior_employment':'current_employment',confidence:claimOnly?'low':range.approximate?'medium':'high',priority:claimOnly?65:historicalComponent?118:range.approximate?140:144,evidence,searchEligible:true,...(historicalComponent?{primaryEligible:false,representativeEligible:false,warning:transitionsToLaterAssignment?'같은 사업장 내 후속 업무로 전환되기 전의 배치기간입니다.':'과거 직력에 명시된 개별 근무기간으로 전체 경력 합계와 구분했습니다.'}:range.approximate?{warning:'원문 시작일 또는 종료일이 월 단위라 해당 월을 포함해 근무기간을 계산했습니다.'}:{})});employmentHistory.push({startDate:range.startDate,endDate:range.endDate,durationMonths:range.duration.months,description,evidence});enumeratedCareerRangeKeys.add(`${range.startDate}:${range.endDate}`);
      if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:claimOnly?'low':range.approximate?'medium':'high',priority:claimOnly?68:108,evidence,careerKind:historicalComponent?'prior_employment':'current_employment'});
    }
    for(const match of section.text.matchAll(closedBetweenCareerClause)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;
      const clause=match[0];const ranges=[...clause.matchAll(new RegExp(`(${dateFragment})\\s*부터\\s*(${dateFragment})\\s*사이에`,'gi'))];
      if(ranges.length<2||!/(?:회사|사업장|공장|광업소|탄광|공사\s*현장|현장)/.test(clause)||!/(?:근무|재직|종사)/.test(clause))continue;
      const periods=ranges.flatMap(item=>{const startDate=normalizeArchiveDate(item[1]??'');const endDate=normalizeArchiveDate(item[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)return[];const evidence=evidenceAt(section,(match.index??0)+(item.index??0),item[0].length+180);return[{startDate,endDate,duration,evidence}];});
      if(periods.length<2)continue;const componentMonths=periods.map(period=>period.duration.months);const totalMonths=componentMonths.reduce((sum,months)=>sum+months,0);if(totalMonths<=0)continue;
      for(const period of periods){durations.push({duration:period.duration,kind:'prior_employment',confidence:'high',priority:118,evidence:period.evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'종료일이 명시된 과거 개별 근무기간입니다.'});employmentHistory.push({startDate:period.startDate,endDate:period.endDate,durationMonths:period.duration.months,description:'종료일이 명시된 과거 근무기간',evidence:period.evidence});}
      const relatedEvidence=periods.map(period=>period.evidence);durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'total_employment',confidence:'high',priority:184,evidence:relatedEvidence[0]!,relatedEvidence,componentMonths,searchEligible:true,warning:'원문에 열거된 종료일 있는 복수 근무기간을 합산했습니다.'});
    }
    const multiCareerSignatures=new Set<string>();
    for(const pattern of [multiCareerClause,repeatedActivityCareer,claimantComparativeCareer])for(const match of section.text.matchAll(pattern)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const clause=match[0];const ranges=[...clause.matchAll(new RegExp(`(${flexibleDateFragment})\\s*(?:경|도)?\\s*부터\\s*(${flexibleDateFragment})\\s*(?:경)?\\s*까지`,'gi'))];if(ranges.length<2)continue;
      if(/(?:재해|사고|상병|질병|발병|증상)[^\n]{0,160}?(?:전|이전|직전)|(?:업무|근무|근로)\s*시간|평균\s*근무시간|초과\s*(?:근무|근로)|(?:휴일|휴무|휴가|연휴|결근|회식|콜대기)|연속으로\s*근무/.test(clause))continue;
      const periods:Array<{startDate:string;endDate:string;duration:{text:string;months:number};approximate:boolean;evidence:ArchiveEvidence;description:string}>=[];
      for(let index=0;index<ranges.length;index+=1){const item=ranges[index]!;const beforeRange=clause.slice(0,item.index??0);const lastClaimant=Math.max(beforeRange.lastIndexOf('원고'),beforeRange.lastIndexOf('신청인'),beforeRange.lastIndexOf('청구인'),beforeRange.lastIndexOf('재해자'),beforeRange.lastIndexOf('피재자'),beforeRange.lastIndexOf('망인'));const thirdParties=[...beforeRange.matchAll(/(?:소외\s*\d+|○{2,})(?:은|는|이|가)/g)];const lastThirdParty=thirdParties.at(-1)?.index??-1;if(lastClaimant>=0&&lastThirdParty>lastClaimant)continue;const range=normalizedWorkRange(item[1]??'',item[2]??'');if(!range)continue;const tailStart=(item.index??0)+item[0].length;const tailEnd=ranges[index+1]?.index??clause.length;const tail=clause.slice(tailStart,tailEnd);const explicitActivity=(/([가-힣A-Za-z0-9·, ]{1,70}?(?:업무|작업|용접|채탄|굴진|전차|크레인\s*운전|선로정비|상담|청소|가공|굴착))[^\n]{0,40}?(?:수행|담당|하였|하였다|했|한)/i.exec(tail)?.[1]??/([가-힣A-Za-z0-9·, ]{1,70}?(?:업무|작업|용접|채탄|굴진|전차|크레인\s*운전|선로정비|상담|청소|가공|굴착))\s*(?:을|를)?\s*[,，]?\s*$/i.exec(tail)?.[1])?.replace(/^.*(?:회사|사업장|공장|광업소|탄광)에서\s*/,'').trim();const activity=explicitActivity??((/(?:동안|간)[^\n]{0,30}?(?:수행|담당|종사|근무)(?:하였|하였다|했|한)/.test(tail))?'명시된 업무':null);if(!activity)continue;const evidence=evidenceAt(section,(match.index??0)+(item.index??0),item[0].length+Math.min(tail.length,120));periods.push({...range,evidence,description:`복수 근무이력: ${activity}`});}
      if(periods.length<2)continue;const signature=periods.map(period=>`${period.startDate}:${period.endDate}`).join('|');if(multiCareerSignatures.has(signature))continue;multiCareerSignatures.add(signature);
      const intervals=periods.map(period=>{const start=new Date(`${period.startDate}T00:00:00Z`).getTime();let end=new Date(`${period.endDate}T00:00:00Z`).getTime();if(period.approximate){const date=new Date(end);date.setUTCMonth(date.getUTCMonth()+1);end=date.getTime();}return{start,end}}).sort((a,b)=>a.start-b.start);const merged:Array<{start:number;end:number}>=[];for(const interval of intervals){const previous=merged.at(-1);if(previous&&interval.start<=previous.end)previous.end=Math.max(previous.end,interval.end);else merged.push({...interval});}const totalDays=merged.reduce((sum,interval)=>sum+Math.max(0,(interval.end-interval.start)/86_400_000),0);const totalMonths=Math.max(1,Math.floor(totalDays/30.4375));const relatedEvidence=periods.map(period=>period.evidence);const totalEvidence=evidenceAt(section,match.index??0,match[0].length);
      for(const period of periods){employmentHistory.push({startDate:period.startDate,endDate:period.endDate,durationMonths:period.duration.months,description:period.description,evidence:period.evidence});enumeratedCareerRangeKeys.add(`${period.startDate}:${period.endDate}`);durations.push({duration:period.duration,kind:'prior_employment',confidence:'high',priority:116,evidence:period.evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'과거 직업력의 개별 사업장 근무기간으로 전체 경력 합계와 구분했습니다.'});}
      durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'total_employment',confidence:periods.some(period=>period.approximate)?'medium':'high',priority:156,evidence:totalEvidence,relatedEvidence,searchEligible:true,warning:'원문에 열거된 복수 근무이력의 중복 기간을 제거해 총 경력을 계산했습니다.'});
    }
    const confirmedWorkHistoryLabel=/근로조건\s*및\s*수행업무/gi;
    for(const historyLabel of section.text.matchAll(confirmedWorkHistoryLabel)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const labelIndex=historyLabel.index??0;let block=section.text.slice(labelIndex,Math.min(section.text.length,labelIndex+8000));const boundary=/(?:^|\n)\s*(?:나\.|기타\s*확인사항|특진결과|의학적\s*소견|관계\s*법령)/im.exec(block.slice(80));if(boundary)block=block.slice(0,80+(boundary.index??0));
      const rows=[...block.matchAll(new RegExp(`(?:^|\\n)\\s*-\\s*(${dateFragment})\\s*(?:~|∼|～)\\s*(${dateFragment})\\s*([^\\n]{1,180})`,'gim'))];if(rows.length<2)continue;const periods:Array<{startDate:string;endDate:string;duration:{text:string;months:number};evidence:ArchiveEvidence;role:string|null}>=[];
      for(let index=0;index<rows.length;index+=1){const row=rows[index]!;const startDate=normalizeArchiveDate(row[1]??'');const endDate=normalizeArchiveDate(row[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const rowText=String(row[3]??'').trim();const roleSource=rowText.includes('-')?rowText.slice(rowText.lastIndexOf('-')+1):rowText.replace(/^○{2,}\s*(?:하청\s*\([^)]*\))?\s*/,'');const role=cleanOccupation(roleSource);const dateOffset=Math.max(0,row[0].indexOf(row[1]??''));const evidence=evidenceAt(section,labelIndex+(row.index??0)+dateOffset,String(row[0]).length-dateOffset);periods.push({startDate,endDate,duration,evidence,role});enumeratedCareerRangeKeys.add(`${startDate}:${endDate}`);employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:role?`공식 표 형식 수행업무: ${role}`:'공식 표 형식 수행업무',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:118,evidence,searchEligible:true});if(role&&plausibleOccupation(role,true))occupations.push({value:role,confidence:'high',priority:108+Math.min(index,12),evidence});}
      if(periods.length<2)continue;const intervals=periods.map(period=>({start:new Date(`${period.startDate}T00:00:00Z`).getTime(),end:new Date(`${period.endDate}T00:00:00Z`).getTime()})).sort((a,b)=>a.start-b.start);const merged:Array<{start:number;end:number}>=[];for(const interval of intervals){const previous=merged.at(-1);if(previous&&interval.start<=previous.end)previous.end=Math.max(previous.end,interval.end);else merged.push({...interval});}const totalDays=merged.reduce((sum,interval)=>sum+Math.max(0,(interval.end-interval.start)/86_400_000),0);const totalMonths=Math.floor(totalDays/30.4375);if(totalMonths>0){const relatedEvidence=periods.map(period=>period.evidence);durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'total_employment',confidence:'high',priority:159,evidence:relatedEvidence[0]!,relatedEvidence,searchEligible:true,warning:'원문의 공식 수행업무 표를 기간 중복 없이 합산했습니다.'});}
    }
    const insuredCareerTable=/업무경력\s*\(\s*고용보험\s*\)/gi;
    for(const tableLabel of section.text.matchAll(insuredCareerTable)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const labelIndex=tableLabel.index??0;let block=section.text.slice(labelIndex,Math.min(section.text.length,labelIndex+5000));const boundary=/(?:^|\n)\s*(?:[가나다라마바사아자차카타파하]\.|○)\s*(?:근로자성|근로시간|업무상\s*과로|기타\s*조사)/im.exec(block.slice(tableLabel[0].length));if(boundary)block=block.slice(0,tableLabel[0].length+(boundary.index??0));const rows=[...block.matchAll(new RegExp(`(?:^|\\n)\\s*-\\s*(${dateFragment})\\s*(?:~|∼|～)\\s*(${dateFragment})\\s*([^\\n]{0,220})`,'gim'))];if(rows.length<2)continue;const periods:Array<{startDate:string;endDate:string;duration:{text:string;months:number};evidence:ArchiveEvidence}>=[];for(const row of rows){const startDate=normalizeArchiveDate(row[1]??'');const endDate=normalizeArchiveDate(row[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,labelIndex+(row.index??0),row[0].length);periods.push({startDate,endDate,duration,evidence});enumeratedCareerRangeKeys.add(`${startDate}:${endDate}`);employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'고용보험 업무경력 표',evidence});durations.push({duration,kind:'prior_employment',confidence:'high',priority:116,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'고용보험 업무경력 표의 개별 근무기간으로 전체 경력 합계와 구분했습니다.'});}if(periods.length<2)continue;const intervals=periods.map(period=>({start:new Date(`${period.startDate}T00:00:00Z`).getTime(),end:new Date(`${period.endDate}T00:00:00Z`).getTime()})).sort((a,b)=>a.start-b.start);const merged:Array<{start:number;end:number}>=[];for(const interval of intervals){const previous=merged.at(-1);if(previous&&interval.start<=previous.end)previous.end=Math.max(previous.end,interval.end);else merged.push({...interval});}const totalDays=merged.reduce((sum,interval)=>sum+Math.max(0,(interval.end-interval.start)/86_400_000),0);const totalMonths=Math.floor(totalDays/30.4375);if(totalMonths>0){const relatedEvidence=periods.map(period=>period.evidence);durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'total_employment',confidence:'high',priority:160,evidence:relatedEvidence[0]!,relatedEvidence,searchEligible:true,warning:'원문의 고용보험 업무경력 표를 기간 중복 없이 합산했습니다.'});}}
    const insuredStatedDurationRows=new RegExp(`(?:^|\\n)\\s*-\\s*(${dateFragment})\\s*(?:~|∼|～)\\s*(${dateFragment})\\s*\\(\\s*(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?|[\\d,]{1,6}\\s*일)\\s*\\)\\s*([^\\n]{0,180})`,'gim');
    const insuredStatedPeriods:Array<{duration:{text:string;months:number};evidence:ArchiveEvidence}>=[];
    if(/업무경력\s*\(\s*고용보험\s*\)/i.test(section.text))for(const row of section.text.matchAll(insuredStatedDurationRows)){
      const duration=normalizeArchiveDetailedDuration(row[3]);if(!duration)continue;const evidence=evidenceAt(section,row.index??0,row[0].length);insuredStatedPeriods.push({duration,evidence});durations.push({duration,kind:'prior_employment',confidence:'high',priority:119,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'고용보험 업무경력 표에 원문으로 명시된 실제 근무기간입니다.'});
    }
    if(insuredStatedPeriods.length>=2){const totalMonths=insuredStatedPeriods.reduce((sum,period)=>sum+period.duration.months,0);const relatedEvidence=insuredStatedPeriods.map(period=>period.evidence);durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'total_employment',confidence:'high',priority:161,evidence:relatedEvidence[0]!,relatedEvidence,searchEligible:true,componentMonths:insuredStatedPeriods.map(period=>period.duration.months),warning:'원문의 고용보험 업무경력 표에 명시된 실제 근무기간을 합산했습니다.'});}
    const statedDurationCareerTable=/(?:^|\n)\s*(?:○\s*)?직업력\s*(?=\n|$)/gim;
    for(const tableLabel of section.text.matchAll(statedDurationCareerTable)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const labelIndex=tableLabel.index??0;let block=section.text.slice(labelIndex,Math.min(section.text.length,labelIndex+5000));const boundary=/(?:^|\n)\s*(?:○\s*)?(?:신체상태|생활습관|기타\s*조사|근로내용|업무내용|관계\s*법령)/im.exec(block.slice(80));if(boundary)block=block.slice(0,80+(boundary.index??0));const rows=[...block.matchAll(new RegExp(`(?:^|\\n)\\s*-\\s*(${dateFragment})\\s*(?:~|∼|～)\\s*(${dateFragment})\\s*([^\\n]{0,180}?)\\s+(${durationPattern})\\s*(?=\\n|$)`,'gim'))];if(rows.length<2)continue;const periods:Array<{startDate:string;endDate:string;duration:{text:string;months:number};evidence:ArchiveEvidence}>=[];for(const row of rows){const startDate=normalizeArchiveDate(row[1]??'');const endDate=normalizeArchiveDate(row[2]??'');const duration=normalizeArchiveDuration(row[4]);if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,labelIndex+(row.index??0),row[0].length);periods.push({startDate,endDate,duration,evidence});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'직업력 표에 명시된 실제 근무기간',evidence});durations.push({duration,kind:'prior_employment',confidence:'high',priority:116,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'직업력 표의 개별 근무기간으로 전체 경력 합계와 구분했습니다.'});const role=cleanExplicitOccupation(row[3]??'');if(role)occupations.push({value:role,confidence:'high',priority:118,evidence,careerKind:'prior_employment'});}const totalMonths=periods.reduce((sum,period)=>sum+period.duration.months,0);if(periods.length>=2&&totalMonths>0){const relatedEvidence=periods.map(period=>period.evidence);durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'total_employment',confidence:'high',priority:158,evidence:relatedEvidence[0]!,relatedEvidence,searchEligible:true,componentMonths:periods.map(period=>period.duration.months),warning:'원문 직업력 표 각 행에 명시된 근무기간을 합산했습니다.'});}}
    const confirmedSlashCareerRow=new RegExp(`(?:^|\\n)\\s*-\\s*(${flexibleDateFragment})\\s*(?:~|∼|～)\\s*(${flexibleDateFragment})\\s*([^\\n]{0,120}?\\/\\s*[^\\n]{2,100})`,'gim');
    if(section.key==='recognized_facts'){
      const rows=[...section.text.matchAll(confirmedSlashCareerRow)];const periods:Array<{startDate:string;endDate:string;duration:{text:string;months:number};evidence:ArchiveEvidence;occupation:string|null}>=[];
      for(const row of rows){const range=normalizedWorkRange(row[1]??'',row[2]??'');if(!range)continue;const tail=String(row[3]??'');const occupation=cleanExplicitOccupation(tail.slice(tail.lastIndexOf('/')+1));if(!occupation)continue;const evidence=evidenceAt(section,row.index??0,row[0].length);periods.push({startDate:range.startDate,endDate:range.endDate,duration:range.duration,evidence,occupation});employmentHistory.push({startDate:range.startDate,endDate:range.endDate,durationMonths:range.duration.months,description:`확인된 과거 업무이력: ${occupation}`,evidence});durations.push({duration:range.duration,kind:'prior_employment',confidence:'high',priority:119,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'표에 열거된 종료일이 있는 개별 과거 근무기간입니다.'});occupations.push({value:occupation,confidence:'high',priority:116,evidence,careerKind:'prior_employment'});}
      if(periods.length>=2){const intervals=periods.map(period=>({start:new Date(`${period.startDate}T00:00:00Z`).getTime(),end:new Date(`${period.endDate}T00:00:00Z`).getTime()})).sort((a,b)=>a.start-b.start);const merged:Array<{start:number;end:number}>=[];for(const interval of intervals){const previous=merged.at(-1);if(previous&&interval.start<=previous.end)previous.end=Math.max(previous.end,interval.end);else merged.push({...interval});}const totalMonths=Math.floor(merged.reduce((sum,interval)=>sum+Math.max(0,(interval.end-interval.start)/86_400_000),0)/30.4375);if(totalMonths>0){const relatedEvidence=periods.map(period=>period.evidence);durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'total_employment',confidence:'high',priority:158,evidence:relatedEvidence[0]!,relatedEvidence,searchEligible:false,primaryEligible:false,representativeEligible:false,componentMonths:periods.map(period=>period.duration.months),warning:'원문의 과거 업무이력에서 계산한 합계로, 원문 명시값과 구분해 검색에서는 제외했습니다.'});}}
    }
    const labeledHistory=/(?:근무내역|근무이력|근무경력|업무경력(?:\s*\(\s*고용보험\s*\))?|근무기간\s*등)(?:\s*및\s*업무내용)?|고용관계\s*및\s*직업력|과거\s*(?:및\s*현재\s*)?직업력|이전\s*직업력|(?:현|현재)\s*직력|(?:입사\s*전|이전)\s*근무력|근무경력\s*이전\s*직력|과거\s*직력|직력\s*(?:조사|및\s*수행업무)|작업\s*일정|(?:^|\n)\s*(?:○\s*)?직업력\s*(?=\n)/gim;
    for(const historyLabel of section.text.matchAll(labeledHistory)){
      const labelIndex=historyLabel.index??0;const labelContext=section.text.slice(Math.max(0,labelIndex-80),labelIndex+historyLabel[0].length);if(['claim','application','applicant_argument','medical','law','references'].includes(section.key)||/(?:상병|재해|사고|질병|발병|증상)[^\n]{0,35}?(?:전|이전|직전)\s*(?:의\s*)?$/.test(labelContext.slice(0,-historyLabel[0].length)))continue;const includesCurrentCareer=/(?:근무경력|업무경력|직력\s*조사|과거\s*및\s*현재\s*직업력|(?:현|현재)\s*직력|(?:^|\n)\s*(?:○\s*)?직업력)/.test(historyLabel[0]);let block=section.text.slice(labelIndex,Math.min(section.text.length,labelIndex+5000));const boundaryOffset=historyLabel[0].length;const boundary=/(?:(?:○|◯)\s*(?:개별[^\n]{0,40})?(?:근무형태|근무시간|신체조건|신체부담|작업내용|건강상태|의학적\s*소견)|(?:\d+\)\s*)?(?:특별진찰\s*소견|신체감정결과|진료기록|자문의\s*소견|직업환경의학과\s*검토의견|위험요인\s*분석|위원회\s*판단|신체부담\s*(?:업무|작업)|업무\s*내용)|관계\s*법령)/i.exec(block.slice(boundaryOffset));if(boundary)block=block.slice(0,boundaryOffset+(boundary.index??0));const explicitCurrentPeriod=/(?:현|현재)\s*(?:(?:소속\s*)?사업장\s*근무기간|직력)/.test(block);
      const historicalOnlyLabel=/(?:과거(?!\s*및\s*현재)|이전|입사\s*전|근무경력\s*이전)/.test(labelContext);const careerTableRows=/직업력/.test(historyLabel[0])&&!/(?:고용관계\s*및|과거\s*및\s*현재)/.test(historyLabel[0]);
      const ranges=[...block.matchAll(new RegExp(`(${flexibleDateFragment})\\s*(?:~|∼|～)\\s*(${flexibleDateFragment})`,'gi'))];if(ranges.length<1)continue;const periods:Array<{startDate:string;endDate:string;duration:{text:string;months:number};approximate:boolean;evidence:ArchiveEvidence;role:string|null}>=[];
      for(let index=0;index<ranges.length;index+=1){
        const item=ranges[index]!;const range=normalizedWorkRange(item[1]??'',item[2]??'');if(!range)continue;const {startDate,endDate,duration,approximate}=range;
        const signature=`${startDate}:${endDate}`;const alreadyEnumerated=enumeratedCareerRangeKeys.has(signature);const tailStart=(item.index??0)+item[0].length;const tailEnd=ranges[index+1]?.index??block.length;const tail=block.slice(tailStart,tailEnd);const rangeContext=block.slice(Math.max(0,(item.index??0)-140),Math.min(block.length,tailStart+180));const priorStatement=/(?:입사\s*전|이전)\s*근무력/.test(labelContext)&&/\(\s*진술\s*\)/.test(tail);if(priorStatement||/(?:특별진찰|신체감정|진료기록|순음청력검사|MRI|CT|검사\s*소견|감정결과)/i.test(rangeContext)||/(?:출장|휴일|휴무|휴가|연휴|결근|회식|콜대기|업무\s*시간|근무\s*시간|급격한\s*업무\s*환경)/.test(tail))continue;
        const statedDurationMatch=new RegExp(`^\\s*[.]?\\s*(?:\\(\\s*)?(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?)(?:\\s*\\))?`,'i').exec(tail)??new RegExp(`근무기간\\s*[:：]\\s*(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?)`,'i').exec(tail);const statedDuration=normalizeArchiveDetailedDuration(statedDurationMatch?.[1]);const resolvedDuration=statedDuration??duration;
        const rowTail=tail.split(/\r?\n/,1)[0]??tail;const slashRole=/^\s*\/\s*([^/\n]{2,80}?)\s*\//.exec(rowTail)?.[1];const separatedRole=/[;；]\s*([^;；\n]{2,100})/.exec(rowTail)?.[1];let roleText=(slashRole??separatedRole??rowTail.replace(/^.*[,：:]\s*/s,'')).replace(/^.*(?:㈜|\(주\)|주식회사)\s*\/\s*/,'').replace(/[\s\-–—]+$/,'').trim();if(/^(?:사무|사무업무)$/.test(roleText))roleText='사무직';if(/^(?:㈜|\(주\)|주식회사)?\s*[○□△◇☆♤♡♧]+(?:㈜)?$|(?:신체조건|건강상태|흡연|음주|몸무게|체중|하루\s*(?:반?갑|\d+개비))/.test(roleText))roleText='';const role=cleanOccupation(roleText);const existing=alreadyEnumerated?employmentHistory.find(period=>period.startDate===startDate&&period.endDate===endDate):null;const rowEnd=block.indexOf('\n',tailStart);const evidenceLength=(rowEnd<0?tailEnd:Math.min(rowEnd,tailEnd))-(item.index??0);const evidence=existing?.evidence??evidenceAt(section,labelIndex+(item.index??0),Math.max(item[0].length,evidenceLength));periods.push({startDate,endDate,duration:resolvedDuration,approximate,evidence,role});
        const rowLineStart=block.lastIndexOf('\n',Math.max(0,(item.index??0)-1))+1;const rowHead=block.slice(rowLineStart,item.index??0);const currentMarkerRow=/[(（]\s*현(?:재)?\s*[)）]/.test(rowHead);const previouslyLabeledCurrent=employmentHistory.some(period=>period.startDate===startDate&&period.endDate===endDate&&/(?:명시된|현재|소속)\s*(?:사업장\s*)?근무기간/.test(period.description??''));const isExplicitCurrentPeriod=(explicitCurrentPeriod&&index===0)||previouslyLabeledCurrent||currentMarkerRow;const historicalRow=!isExplicitCurrentPeriod&&(historicalOnlyLabel||careerTableRows);if(!alreadyEnumerated){enumeratedCareerRangeKeys.add(signature);employmentHistory.push({startDate,endDate,durationMonths:resolvedDuration.months,description:role?`표 형식 근무이력: ${role}`:'표 형식 근무이력',evidence});durations.push({duration:resolvedDuration,kind:historicalRow?'prior_employment':'current_employment',confidence:'high',priority:isExplicitCurrentPeriod?161:116,evidence,searchEligible:true,primaryEligible:isExplicitCurrentPeriod,...(historicalRow?{representativeEligible:false,warning:'과거 직력 표의 개별 근무기간으로 전체 경력 합계와 구분했습니다.'}:{}),...(careerTableRows&&!isExplicitCurrentPeriod?{representativeEligible:false}:{})});}else if(statedDuration&&!durations.some(candidate=>candidate.duration.months===resolvedDuration.months&&candidate.evidence.quote===evidence.quote)){durations.push({duration:resolvedDuration,kind:historicalRow?'prior_employment':'current_employment',confidence:'high',priority:isExplicitCurrentPeriod?162:120,evidence,searchEligible:true,...(historicalRow?{primaryEligible:false,representativeEligible:false,warning:'과거 직력 표에 원문으로 명시된 실제 근무기간입니다.'}:{})});}
        if(!isExplicitCurrentPeriod)for(const candidate of durations)if(candidate.duration.months===resolvedDuration.months&&candidate.evidence.quote===evidence.quote)candidate.primaryEligible=false;
        if(role&&plausibleOccupation(role,true))occupations.push({value:role,confidence:'high',priority:105+Math.min(index,12),evidence,careerKind:historicalRow?'prior_employment':'current_employment'});
      }
      if(periods.length<2)continue;const intervals=periods.map(period=>({start:new Date(`${period.startDate}T00:00:00Z`).getTime(),end:new Date(`${period.endDate}T00:00:00Z`).getTime()})).sort((a,b)=>a.start-b.start);const merged:Array<{start:number;end:number}>=[];for(const interval of intervals){const previous=merged.at(-1);if(previous&&interval.start<=previous.end)previous.end=Math.max(previous.end,interval.end);else merged.push({...interval});}const totalDays=merged.reduce((sum,interval)=>sum+Math.max(0,(interval.end-interval.start)/86_400_000),0);const allRowsStateDuration=periods.every(period=>[...period.evidence.quote.matchAll(new RegExp(durationPattern,'gi'))].some(match=>normalizeArchiveDuration(match[0])?.months===period.duration.months));const totalMonths=allRowsStateDuration?periods.reduce((sum,period)=>sum+period.duration.months,0):Math.floor(totalDays/30.4375);if(totalMonths>0){const relatedEvidence=periods.map(period=>period.evidence);durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'total_employment',confidence:periods.some(period=>period.approximate)&&!allRowsStateDuration?'medium':'high',priority:includesCurrentCareer?157:146,evidence:relatedEvidence[0]!,relatedEvidence,searchEligible:true,primaryEligible:includesCurrentCareer&&!explicitCurrentPeriod&&!historicalOnlyLabel,representativeEligible:!historicalOnlyLabel,componentMonths:periods.map(period=>period.duration.months),warning:historicalOnlyLabel?'이전 직력표의 기간 합계로, 대표 근무기간과 구분해 원문 근거 검색 후보로만 보존했습니다.':explicitCurrentPeriod?'원문 표에 현 직력과 과거 직력이 함께 있어 합계는 검색 후보로만 보존했습니다.':allRowsStateDuration?'원문 표 각 행에 명시된 근무기간을 합산했습니다.':'원문의 표 형식 복수 근무이력을 중복 기간 없이 합산했습니다.'});}
    }
    const enumeratedCareer=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,1200}?각\\s*(?:근무|재직|종사)(?:하였|한)\\s*사실`,'gi');
    for(const match of section.text.matchAll(enumeratedCareer)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;
      const clause=match[0];const ranges=[...clause.matchAll(new RegExp(`(${dateFragment})\\s*(?:~|∼|～|부터)\\s*(${dateFragment})`,'gi'))];if(ranges.length<2)continue;
      const periods:Array<{startDate:string;endDate:string;duration:{text:string;months:number};evidence:ArchiveEvidence;role:string|null}>=[];
      for(let index=0;index<ranges.length;index+=1){
        const range=ranges[index]!;const startDate=normalizeArchiveDate(range[1]??'');const endDate=normalizeArchiveDate(range[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;
        const tailStart=(range.index??0)+range[0].length;const tailEnd=ranges[index+1]?.index??clause.length;const tail=clause.slice(tailStart,tailEnd);const roleMatch=[...tail.matchAll(new RegExp(`([가-힣A-Za-z·]{1,30}${occupationEnding})\\s*으?로`,'gi'))].at(-1);const role=cleanOccupation(roleMatch?.[1]??'');
        const evidence=evidenceAt(section,(match.index??0)+(range.index??0),range[0].length+Math.min(tail.length,100));periods.push({startDate,endDate,duration,evidence,role});enumeratedCareerRangeKeys.add(`${startDate}:${endDate}`);
        employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:role?`열거된 근무이력: ${role}`:'열거된 근무이력',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:112,evidence,searchEligible:true});
        if(role&&plausibleOccupation(role,true))occupations.push({value:role,confidence:'high',priority:120+Math.min(20,Math.floor(duration.months/12)),evidence});
      }
      if(periods.length<2)continue;
      const intervals=periods.map(period=>({start:new Date(`${period.startDate}T00:00:00Z`).getTime(),end:new Date(`${period.endDate}T00:00:00Z`).getTime()})).sort((a,b)=>a.start-b.start);const merged:Array<{start:number;end:number}>=[];
      for(const interval of intervals){const previous=merged.at(-1);if(previous&&interval.start<=previous.end)previous.end=Math.max(previous.end,interval.end);else merged.push({...interval});}
      const totalDays=merged.reduce((sum,interval)=>sum+Math.max(0,(interval.end-interval.start)/86_400_000),0);const totalMonths=Math.floor(totalDays/30.4375);if(totalMonths<=0)continue;
      const relatedEvidence=periods.map(period=>period.evidence);durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'total_employment',confidence:'high',priority:145,evidence:evidenceAt(section,match.index??0,match[0].length),relatedEvidence,warning:'원문에 열거된 복수 근무이력의 중복 기간을 제거해 총 경력을 계산했습니다.'});
    }
    const subjectDateRange=new RegExp(`(?:${personalSubject}|소외\\s*\\d+)(?:는|은|가|이)?[^\\n]{0,100}?(${dateFragment})\\s*(?:경\\s*)?부터\\s*(${dateFragment})\\s*(?:경\\s*)?까지[^\\n]{0,130}?(?:근무하였|근무하였다|근무했|근무한|재직하였|재직하였다|재직했|재직한|종사하였|종사하였다|종사했|종사한)`,'gi');
    for(const match of section.text.matchAll(subjectDateRange)){
      // 과로 판단을 위한 "재해 전 N주" 관찰창도 당사자와 날짜 범위, 근무 표현을 모두 포함한다.
      // 실제 재직 시작·종료가 아니라 근무일·업무시간을 집계하는 조사창이면 고용기간으로 만들지 않는다.
      const workloadRange=/(?:재해|사고|상병|질병)(?:\s*발생|\s*발병)?\s*(?:전|이전|직전)\s*\d{1,3}\s*주(?:간)?/.test(match[0])&&/(?:근무한(?:\s*날)?|업무\s*시간|근무\s*시간|주당\s*평균)/.test(match[0]);
      const subjectRangeAfter=section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+120);const subjectRangeContext=`${match[0]}${subjectRangeAfter}`;
      const continuousWorkWindow=/(?:기간\s*중[^.\n]{0,80})?\d{1,3}\s*일\s*동안\s*(?:휴일\s*없이|(?:단\s*)?하루도\s*쉬지\s*않고)\s*근무|휴일\s*없이\s*근무|(?:단\s*)?하루도\s*쉬지\s*않고/.test(match[0]);
      const deniedRange=/(?:근무하였|근무한|재직하였|종사하였)다고[^.\n]{0,45}(?:단정|인정|보기)하기\s*어렵/.test(subjectRangeContext);
      const medicalWindow=/(?:요양|입원|치료|진료|의료기관|확인서)[^.\n]{0,90}(?:사실이\s*없|내역이\s*없|확인되지\s*않)/.test(match[0]);
      const nonWorkRange=/(?:근무|출근)하지\s*않|휴무|휴가|연휴|결근/.test(match[0]);
      if(workloadRange||continuousWorkWindow||deniedRange||medicalWindow||nonWorkRange)continue;
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');if(!startDate||!endDate)continue;const duration=durationBetweenArchiveDates(startDate,endDate);if(!duration)continue;
      const explicitShortEmployment=new RegExp(`(?:일용직|일용근로자|근로자|직원|${occupationEnding})[^\\n]{0,45}?(?:으?로)?\\s*(?:근무|재직|종사)`,'i').test(match[0])||/(?:입사|채용|고용)/.test(match[0]);
      const temporaryRange=/(?:정상|야간|심야|연장|초과|합동|마감|교대)\s*(?:근무|근로)|정상적으로\s*근무|부상\s*사실[^.\n]{0,60}정상적으로|(?:근무|업무)\s*(?:시간|내역|일수|일|율)|출장|휴일|연휴|휴가|결근|치료를?\s*(?:병행|받)|별다른\s*치료/.test(match[0])&&!explicitShortEmployment;
      if(temporaryRange||(duration.months<=1&&!explicitShortEmployment))continue;
      const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:114,evidence});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'당사자 문장에 명시된 근무기간',evidence});const afterRange=match[0].slice(match[0].lastIndexOf(match[2]??'')+String(match[2]??'').length).replace(/^\s*까지\s*/, '');const role=new RegExp(`([가-힣A-Za-z· ]{1,70}?${occupationEnding})\\s*으?로\\s*근무`,'i').exec(afterRange);const occupation=cleanOccupation(role?.[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:109,evidence});
    }
    for(const match of section.text.matchAll(priorStatedExactRange)){
      if(['medical','law','references'].includes(section.key))continue;const range=normalizedWorkRange(match[1]??'',match[2]??'');if(!range)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);employmentHistory.push({startDate:range.startDate,endDate:range.endDate,durationMonths:range.duration.months,description:'입사 전 근무력에 기재된 당사자 진술',evidence});durations.push({duration:range.duration,kind:'stated',confidence:'low',priority:57,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'입사 전 근무력에 기재된 당사자 진술로 객관적 이력 및 현재 사업장 대표 근속과 구분했습니다.'});
    }
    for(const match of section.text.matchAll(confirmedImplicitSameMonthRange)){
      if(['claim','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(`${match[1]}.${match[2]}.${match[3]}`);const endDate=normalizeArchiveDate(`${match[1]}.${match[2]}.${match[4]}`);const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'기록으로 확인된 동일 월 근무 이력',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:93,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'원문에서 확인된 별도 사업장 단기 근무이력으로 현재 사업장 대표 근속과 구분했습니다.'});const occupation=cleanExplicitOccupation(match[5]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:116,evidence});
    }
    for(const match of section.text.matchAll(confirmedMonthHistoryRange)){
      if(['claim','applicant_argument','medical','law','references'].includes(section.key))continue;const range=normalizedWorkRange(`${match[1]}.${match[2]}`,`${match[3]}.${match[4]}`);if(!range)continue;const statedDuration=[...match[0].matchAll(new RegExp(durationPattern,'gi'))].map(item=>normalizeArchiveDuration(item[0])).find((item):item is {text:string;months:number}=>Boolean(item));const evidence=evidenceAt(section,match.index??0,match[0].length);employmentHistory.push({startDate:range.startDate,endDate:range.endDate,durationMonths:range.duration.months,description:'보험·근로내역으로 확인된 월 단위 근무 이력',evidence});durations.push({duration:statedDuration??range.duration,kind:'total_employment',confidence:'high',priority:156,evidence,searchEligible:true,...(statedDuration?{}:{warning:'원문 연월 범위의 시작월과 종료월을 포함해 계산했습니다.'})});
    }
    for(const match of section.text.matchAll(confirmedAssignmentRange)){
      if(section.key!=='recognized_facts')continue;const range=normalizedWorkRange(match[1]??'',match[2]??'');if(!range)continue;const context=`${match[0]}${section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+220)}`;if(/(?:휴가|휴무|병가|연차|결근|요양|치료)/.test(context))continue;const evidence=evidenceAt(section,match.index??0,match[0].length);employmentHistory.push({startDate:range.startDate,endDate:range.endDate,durationMonths:range.duration.months,description:'인정사실에 명시된 개별 근무지·업무 배치기간',evidence});durations.push({duration:range.duration,kind:'current_employment',confidence:'high',priority:91,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'전체 재직기간이 아니라 원문에 명시된 개별 근무지·업무 배치기간입니다.'});
    }
    for(const match of section.text.matchAll(relativeEventEndRange)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'상병 발병 전날까지 명시된 근무기간',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:149,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[3]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:122,evidence});}
    for(const match of section.text.matchAll(resumedEmploymentRange)){if(['claim','application','applicant_argument','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'치료 후 재개하여 종료일까지 확인된 근무기간',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:153,evidence,searchEligible:true});}
    for(const match of section.text.matchAll(statedCareerYearInterval)){
      const intervalContext=section.text.slice(Math.max(0,(match.index??0)-120),(match.index??0)+match[0].length+80);if(['medical','law','references'].includes(section.key)||thirdPartyOwnsAt(section.text,match.index??0)||/(?:고인|신청인|청구인|재해자)(?:을|를)\s*제외한\s*(?:직원|근로자)|(?:직원|근로자)(?:은|는|들은|들은)?\s*모두\s*입사한\s*지/.test(intervalContext))continue;const minimum=Number(match[1]);const maximum=Number(match[2]);if(!Number.isInteger(minimum)||!Number.isInteger(maximum)||minimum<=0||maximum<minimum||maximum>80)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const searchMonths=Array.from({length:(maximum-minimum+1)*12},(_,index)=>minimum*12+index);durations.push({duration:{text:`${minimum}~${maximum}년`,months:minimum*12},searchMonths,kind:'stated',confidence:'low',priority:56,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'원문이 범위로 제시한 경력으로, 범위 안의 근속 검색에는 포함하되 대표 근속과 구분했습니다.'});if(/미장\s*경력/.test(match[0]))occupations.push({value:'미장공',confidence:'low',priority:66,evidence});
    }
    for(const block of section.text.matchAll(claimantCareerList)){
      for(const item of block[0].matchAll(new RegExp(`([가-힣A-Za-z·,/ ]{2,70}?(?:업무|작업|접수|관리|진열|배차))\\s*(${durationPattern})`,'gi'))){const duration=normalizeArchiveDuration(item[2]);if(!duration)continue;const absoluteIndex=(block.index??0)+(item.index??0);const evidence=evidenceAt(section,absoluteIndex,item[0].length);durations.push({duration,kind:'stated',confidence:'low',priority:55,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'당사자 주장에 열거된 과거 직업력으로 대표 근속과 구분해 보존했습니다.'});const occupation=cleanExplicitOccupation(item[1]??'');if(occupation)occupations.push({value:occupation,confidence:'low',priority:64,evidence});}
    }
    for(const match of section.text.matchAll(elapsedAtWorkplace)){if(['medical','law','references'].includes(section.key)||thirdPartyOwnsAt(section.text,match.index??0))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const claimOnly=['claim','application','applicant_argument'].includes(section.key);durations.push({duration,kind:'current_employment',confidence:claimOnly?'low':'high',priority:claimOnly?62:151,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true,...(claimOnly?{primaryEligible:false,representativeEligible:false}:{})});}
    for(const match of section.text.matchAll(claimantTaskYears)){if(['medical','law','references'].includes(section.key)||thirdPartyOwnsAt(section.text,match.index??0))continue;const duration=normalizeArchiveDuration(match[2]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const claimOnly=['claim','application','applicant_argument'].includes(section.key)||/(?:주장|진술)/.test(`${section.heading} ${evidence.quote}`);durations.push({duration:{text:`${duration.text} 이상`,months:duration.months},kind:'total_employment',confidence:claimOnly?'low':'medium',priority:claimOnly?57:110,evidence,searchEligible:true,...(claimOnly?{primaryEligible:false,representativeEligible:false}:{})});}
    for(const match of section.text.matchAll(compactYearCareerRange)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key)||thirdPartyOwnsAt(section.text,match.index??0))continue;const startYear=Number(match[1]);const shortEnd=Number(match[2]);const endYear=Math.floor(startYear/100)*100+shortEnd;const months=(endYear-startYear)*12;if(!Number.isInteger(months)||months<=0||months>960)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const startDate=`${startYear}-01-01`;const endDate=`${endYear}-01-01`;durations.push({duration:{text:`약 ${endYear-startYear}년`,months},kind:'total_employment',confidence:'medium',priority:88,evidence,searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'원문의 두 자리 종료 연도를 시작 연도와 같은 세기로 해석한 과거 경력입니다.'});employmentHistory.push({startDate,endDate,durationMonths:months,description:'두 자리 종료 연도로 기재된 과거 근무이력',evidence});}
    const sameYearSubjectRange=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,100}?((?:19|20)\\d{2})\\s*[.]\\s*(\\d{1,2})\\s*[.]\\s*(\\d{1,2})[.]?\\s*부터\\s*같은\\s*해\\s*(\\d{1,2})\\s*[.]\\s*(\\d{1,2})[.]?\\s*까지[^\\n]{0,130}?(?:근무하였|근무한|재직하였|종사하였)`,'gi');
    for(const match of section.text.matchAll(sameYearSubjectRange)){const startDate=normalizeArchiveDate(`${match[1]}.${match[2]}.${match[3]}`);const endDate=normalizeArchiveDate(`${match[1]}.${match[4]}.${match[5]}`);if(!startDate||!endDate)continue;const months=monthsBetween(startDate,endDate);if(months===null||months<=0)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration:{text:formatArchiveMonths(months),months},kind:'current_employment',confidence:'high',priority:114,evidence});employmentHistory.push({startDate,endDate,durationMonths:months,description:'당사자 문장에 명시된 동일 연도 근무기간',evidence});const role=new RegExp(`([가-힣A-Za-z· ]{1,70}?${occupationEnding})\\s*으?로\\s*근무`,'i').exec(match[0].slice(match[0].indexOf('까지')+2));const occupation=cleanOccupation(role?.[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:109,evidence});}
    const sameMonthSubjectRange=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,300}?((?:19|20)\\d{2})\\s*[.]\\s*(\\d{1,2})\\s*[.]\\s*(\\d{1,2})[.]?\\s*부터\\s*같은\\s*달\\s*(\\d{1,2})[.]?\\s*까지[^\\n]{0,180}?(?:고용보험|피보험자|일용근로자|근로계약|입사|채용)`,'gi');
    for(const match of section.text.matchAll(sameMonthSubjectRange)){
      const startDate=normalizeArchiveDate(`${match[1]}.${match[2]}.${match[3]}`);const endDate=normalizeArchiveDate(`${match[1]}.${match[2]}.${match[4]}`);const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);
      durations.push({duration,kind:'current_employment',confidence:'high',priority:149,evidence});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'당사자 문장에 명시된 동일 월 근무기간',evidence});if(/일용근로자/.test(match[0]))occupations.push({value:'일용근로자',confidence:'high',priority:108,evidence});
    }
    const actualWorkRange=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,220}?실제로\\s*일을\\s*시작한\\s*(${dateFragment})\\s*부터\\s*(${dateFragment})\\s*까지\\s*(\\d{1,3})\\s*일간`,'gi');
    for(const match of section.text.matchAll(actualWorkRange)){
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const statedDays=Number(match[3]);const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration||!Number.isInteger(statedDays)||statedDays<=0||statedDays>366)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);
      durations.push({duration:{text:`${statedDays}일`,months:duration.months},kind:'current_employment',confidence:'high',priority:147,evidence});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'실제 근무 시작·종료일과 원문 일수가 확인된 기간',evidence});
    }
    const monthSubjectRange=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,120}?((?:19|20)\\d{2})\\s*(?:[.년])\\s*(\\d{1,2})\\s*(?:[.월])?\\s*(?:경|무렵)?부터[^\\n]{0,140}?((?:19|20)\\d{2})\\s*(?:[.년])\\s*(\\d{1,2})\\s*(?:[.월])?\\s*(?:경|무렵)?까지[^\\n]{0,160}?(?:근무(?!\\s*(?:시간|형태|일수|내역|율|조건))|재직|종사)`,'gi');
    for(const match of section.text.matchAll(monthSubjectRange)){
      if(/(?:본격\s*(?:생산|유통)|공장(?:등록|설립)|사업(?:을|의)?\s*(?:개시|시작|운영)|임금을\s*지급한\s*(?:직원|근로자)|(?:직원|종업원)(?:은|의|을)?\s*\d+\s*명)/.test(match[0]))continue;
      if(/(?:치료|진료|요양)[^\n]{0,90}(?:휴가|휴식|정상적으로\s*근무)|(?:휴가|휴무|결근)[^\n]{0,90}(?:정상적으로\s*근무|근무하지)/.test(match[0]))continue;
      const startDate=`${match[1]}-${String(match[2]).padStart(2,'0')}-01`;const endDate=`${match[3]}-${String(match[4]).padStart(2,'0')}-01`;const between=monthsBetween(startDate,endDate);if(between===null)continue;const months=between+1;if(months<=0||months>960)continue;const statedDuration=[...match[0].matchAll(new RegExp(durationPattern,'gi'))].map(item=>normalizeArchiveDuration(item[0])).find((item):item is {text:string;months:number}=>Boolean(item));const duration=statedDuration??{text:formatArchiveMonths(months),months};const historicalCareer=/(?:여러|다수)\s*사업장|(?:과거\s*)?(?:직력|근무력|경력)/.test(match[0]);
      const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:historicalCareer?'total_employment':'current_employment',confidence:statedDuration?'high':'medium',priority:110,evidence,...(historicalCareer?{primaryEligible:false,representativeEligible:false}:{})});employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:historicalCareer?'월 단위로 명시된 과거 근무기간':'월 단위로 명시된 근무기간',evidence});
    }
    const assignmentMonthRange=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,120}?(${monthDateFragment})\\s*(?:부터|~|∼|～)\\s*(${monthDateFragment})\\s*까지[^\\n]{0,180}?(보강\\s*수리\\s*공사[^\\n]{0,100}?감독)`,'gi');
    for(const match of section.text.matchAll(assignmentMonthRange)){if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const range=normalizedWorkRange(match[1]??'',match[2]??'');if(!range)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration:range.duration,kind:'assignment',confidence:'high',priority:99,evidence,searchEligible:false,primaryEligible:false,representativeEligible:false,warning:'전체 재직 안의 특정 공사 감독기간으로 대표 근속과 구분했습니다.'});employmentHistory.push({startDate:range.startDate,endDate:range.endDate,durationMonths:range.duration.months,description:'특정 보강수리공사 감독기간',evidence});}
    const excludedRegularWorkMonthRange=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,140}?((?:19|20)\\d{2})\\s*년\\s*(\\d{1,2})\\s*월(?:\\s*(\\d{1,2})\\s*일)?부터\\s*(\\d{1,2})\\s*월까지[^\\n]{0,120}?(?:현장\\s*)?근무에서\\s*배제[^\\n]{0,160}?(?:OFF-JOB|새로운\\s*과제|업무)`,'gi');
    for(const match of section.text.matchAll(excludedRegularWorkMonthRange)){if(['medical','law','references'].includes(section.key))continue;const year=Number(match[1]);const startMonth=Number(match[2]);const startDay=Number(match[3]??1);const endMonth=Number(match[4]);if(!Number.isInteger(year)||startMonth<1||startMonth>12||endMonth<startMonth||endMonth>12||startDay<1||startDay>31)continue;const startDate=normalizeArchiveDate(`${year}.${startMonth}.${startDay}`);const endDate=new Date(Date.UTC(year,endMonth,0)).toISOString().slice(0,10);const months=endMonth-startMonth+1;if(!startDate||months<=0)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration:{text:formatArchiveMonths(months),months},kind:'assignment',confidence:'high',priority:99,evidence,searchEligible:false,primaryEligible:false,representativeEligible:false,warning:'정규 현장업무에서 배제되어 별도 과제를 수행한 기간으로 전체 근속과 구분했습니다.'});employmentHistory.push({startDate,endDate,durationMonths:months,description:'정규 현장업무 배제·별도 과제 수행기간',evidence});}
    const yearSubjectRange=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,120}?((?:19|20)\\d{2})\\s*년\\s*(?:경)?부터[^\\n]{0,160}?((?:19|20)\\d{2})(?:\\s*[.년]\\s*\\d{1,2}\\s*(?:[.월])?)?\\s*(?:경)?까지[^\\n]{0,180}?(?:근무(?!\\s*(?:시간|형태|일수|내역|율|조건))|재직|종사)`,'gi');
    for(const match of section.text.matchAll(yearSubjectRange)){
      if(/(?:본격\s*(?:생산|유통)|공장(?:등록|설립)|사업(?:을|의)?\s*(?:개시|시작|운영)|임금을\s*지급한\s*(?:직원|근로자)|(?:직원|종업원)(?:은|의|을)?\s*\d+\s*명)/.test(match[0]))continue;
      const years=Number(match[2])-Number(match[1]);const months=years*12;if(!Number.isInteger(months)||months<=0||months>960)continue;
      const multiWorksites=/(?:여러|다수)(?:의)?\s*(?:건설)?\s*(?:사업장|현장)/.test(match[0]);const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration:{text:`약 ${years}년`,months},kind:multiWorksites?'total_employment':'current_employment',confidence:'medium',priority:106,evidence});employmentHistory.push({startDate:`${match[1]}-01-01`,endDate:`${match[2]}-01-01`,durationMonths:months,description:multiWorksites?'연도 단위로 명시된 복수 현장 경력':'연도 단위로 명시된 근무기간',evidence});
    }
    const summarizedCareer=new RegExp(`(?:통산|총합|합계)[^\n]{0,50}?(${durationPattern})(?:\s*(?:정도|가량))?\s*(?:동안|간)?[^\n]{0,80}?(?:근무|종사|재직|직력)`,'gi');
    for(const match of section.text.matchAll(summarizedCareer)){
      const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;
      durations.push({duration,kind:'total_employment',confidence:'high',priority:136,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    const careerDuration=new RegExp(`(?:직\\s*업\\s*력|동일\\s*직종\\s*근무력|전체\\s*직력|총\\s*직력|관련\\s*직력)[^\\n]{0,100}?(?:경력\\s*)?(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(careerDuration)){
      const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const careerSpeaker=section.text.slice(Math.max(0,(match.index??0)-320),match.index??0);
      if(/(?:소외\s*\d+|[가-힣]{2,4})(?:은|는|이|가)[^\n]{0,150}?(?:(?:증인(?:으로)?\s*(?:나와|출석))|증언|진술)[^\n]{0,100}?(?:자신|본인)의?[^\n]{0,70}$/.test(careerSpeaker))continue;
      durations.push({duration,kind:'total_employment',confidence:'high',priority:118,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    const mixedCareer=/(?:신청인\s*)?(?:총\s*근무력\s*합계|전체\s*근무력)[^\n]{0,320}/gi;
    for(const match of section.text.matchAll(mixedCareer)){
      const monthParts=[...match[0].matchAll(new RegExp(durationPattern,'gi'))].filter(part=>!/[\'’]/.test(match[0][Math.max(0,(part.index??0)-1)]??'')&&(match[0][(part.index??0)+part[0].length]??'')!=='도').map(part=>normalizeArchiveDuration(part[0])).filter((part):part is {text:string;months:number}=>Boolean(part));
      const dayParts=[...match[0].matchAll(/([\d,]{1,8})\s*일/g)].map(part=>Number(String(part[1]).replaceAll(',',''))).filter(days=>Number.isFinite(days)&&days>0&&days<30000);
      const totalMonths=monthParts.reduce((sum,part)=>sum+part.months,0)+dayParts.reduce((sum,days)=>sum+Math.floor(days/30.4375),0);
      if(totalMonths>0)durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'total_employment',confidence:dayParts.length?'medium':'high',priority:121,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    let lineOffset=0;
    for(const line of section.text.split('\n')){
      const totalMatches=[...line.matchAll(new RegExp(`(?:총|합계)\\s*(${reportedDurationPattern})`,'gi'))].flatMap(match=>{const duration=normalizeArchiveDuration(match[1]);return duration?[{match,duration}]:[]});
      if(totalMatches.length&&/(?:직업력|근무력|근무|종사|재직|경력)/.test(line)){
        const totalMonths=totalMatches.reduce((sum,item)=>sum+item.duration.months,0);const first=totalMatches[0]!;
        durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'total_employment',confidence:/(?:객관|확인|입증)/.test(line)?'high':'medium',priority:142,evidence:evidenceAt(section,lineOffset+(first.match.index??0),first.match[0].length)});
      }
      const shortPartMatches=[...line.matchAll(/(?<!\d)(?:약\s*)?(\d{1,3})\s*(주|일)\s*(?:동안|간|가량)(?!\s*(?:치료|진료|입원|통원))/g)];const lineDateCount=[...line.matchAll(new RegExp(dateFragment,'g'))].length;
      const shortParts=shortPartMatches.filter(part=>{
        const index=part.index??0;const before=line.slice(Math.max(0,index-70),index);const after=line.slice(index+part[0].length,index+part[0].length+160);
        if(/\d{1,2}\s*년(?:\s*\d{1,2}\s*(?:개월|월))?\s*$|\d{1,3}\s*(?:개월|월)\s*$/.test(before))return false;
        if(/\d{1,3}\s*[~∼～-]\s*$/.test(before)||/(?:19|20)\d{2}\s*[.]\s*\d{1,2}\s*[.]\s*\d{1,2}\s*[.]?\s*[~∼～]\s*\d{1,2}\s*[.]\s*\d{1,2}\s*[.]?일까지\s*$/.test(before)||(shortPartMatches.length>1&&lineDateCount>=2)||/(?:법\s*제\d+조|시행령|규정하여|규정하고|해고를\s*제한)/.test(line)||/(?:연장근무|초과근무|근무형태|교대순서|교대근무|격일|오전근무|오후근무|주당\s*평균|총\s*근무\s*\d+\s*시간)/.test(line))return false;
        if(/(?:출근|근무|일)하지\s*(?:않|못)|내원한\s*적이\s*없|단순히\s*경과/.test(after))return false;
        if(/(?:매)?주\s*$/.test(before)||/(?:1주일|한\s*주|매주)\s*에[^\n]{0,30}(?:내지|[~∼～-])\s*$/.test(before)||/^\s*(?:은\s*)?(?:동안(?:은)?\s*)?(?:의\s*)?(?:(?:설|여름|명절)\s*)?(?:연휴|휴무|휴가|결근)|^\s*(?:은\s*)?(?:동안(?:은)?\s*)?(?:매일\s*출근|휴(?:무|일)\s*없이|(?:단\s*)?하루도\s*쉬지\s*않고)|^\s*(?:은\s*)?(?:동안(?:은)?\s*)?[^.\n]{0,30}?총\s*\d+(?:[.,]\d+)?\s*시간|^\s*(?:은\s*)?(?:동안(?:은)?\s*)?[^\n]{0,24}?(?:근무|출근|작업)하지\s*않/.test(after))return false;
        if(/(?:발병|재해|사고|상병|증상|질병)[^\n]{0,55}(?:전|이전|직전)\s*$/.test(before)||/^\s*(?:동안\s*)?(?:1주\s*)?(?:당|평균)?\s*(?:업무|근무)\s*시간/.test(after))return false;
        if(/^\s*(?:은\s*)?(?:동안(?:은)?\s*)?(?:연인원|근무일수)/.test(after))return false;
        if(/기간\s*중[^\n]{0,50}$/.test(before)&&/^\s*(?:은\s*)?(?:동안(?:은)?\s*)?혼자\s*근무/.test(after))return false;
        const calendarWorkCount=/(?:한\s*달|월|(?:19|20)\d{2}\s*[.]\s*\d{1,2}\s*[.]?)\s*(?:에|에는)?\s*$/.test(before)&&/^\s*(?:은\s*)?(?:동안(?:은)?\s*)?[^.\n]{0,45}(?:업무를?\s*수행|근무)(?:하|했|한|하여)[^.\n]{0,80}(?:운송료|임금|급여|수당|지급)/.test(after);
        if(calendarWorkCount||/(?:한\s*달|월)\s*$/.test(before)&&/^\s*(?:은\s*)?(?:동안(?:은)?\s*)?(?:근무|출근|업무\s*수행)/.test(after))return false;
        const directAfter=after.slice(0,80);
        return/(?:근무기간|근로기간|재직기간|종사기간|시용기간|견습기간|노선\s*숙지|운행\s*연습)\s*[^\n]{0,50}$/.test(before)||/(?:근무(?:하|했|하면서|하였다|한\s*사실)|재직하|종사하|업무에\s*종사|정상출근|출근하|일하였|일했다)/.test(directAfter)||/(?:멘토링\s*기간|노선[^\n]{0,50}숙지|운행[^\n]{0,50}연습)/.test(after);
      });
      const overworkWindow=/(?:발병|재해|사고|상병|증상|질병)[^\n]{0,120}(?:전|이전|직전)/.test(line)||/(?:\d{1,3}\s*주(?:일)?(?:\s*동안|간)?)[^\n]{0,80}(?:평균\s*)?(?:업무|근무|근로)\s*시간/.test(line)||(shortParts.length>1&&/(?:평균\s*)?(?:업무|근무|근로)\s*시간/.test(line));
      const temporaryShortWindow=/(?:휴가|휴무|연휴|결근|출장|연장\s*(?:근무|근로)|초과\s*(?:근무|근로)|야간\s*근무|정상\s*근무|사망\s*전)/.test(line);
      const explicitShortEmployment=/(?:일용직|일용근로자|입사|채용|고용|근로계약)[^\n]{0,100}?(?:근무|재직|종사)|(?:근무기간|재직기간|근속기간)/.test(line);
      const shortWorkContext=shortParts.length>0&&!overworkWindow&&!/(?:입원|통원|치료|진료|요양기간|휴업기간|투약|수술|의무기록)/.test(line)&&(!temporaryShortWindow||explicitShortEmployment);
      if(shortParts.length&&shortWorkContext){
        const totalDays=shortParts.reduce((sum,part)=>sum+Number(part[1])*(part[2]==='주'?7:1),0);const months=Math.max(1,Math.round(totalDays/30.4375));const allWeeks=shortParts.every(part=>part[2]==='주');const amount=allWeeks?totalDays/7:totalDays;
        durations.push({duration:{text:`${amount}${allWeeks?'주':'일'}`,months},kind:'current_employment',confidence:'medium',priority:shortParts.length>1?104:84,evidence:evidenceAt(section,lineOffset+(shortParts[0]!.index??0),line.length)});
      }
      lineOffset+=line.length+1;
    }
    for(const match of section.text.matchAll(rangeWithStatedDuration)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;
      const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const detailed=normalizeArchiveDetailedDuration(match[3]??'');
      if(!startDate||!endDate||!detailed)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const lineStart=section.text.lastIndexOf('\n',(match.index??0)-1)+1;const lineEnd=section.text.indexOf('\n',(match.index??0)+match[0].length);const line=section.text.slice(lineStart,lineEnd<0?section.text.length:lineEnd);const aggregateLine=/(?:총|통산|합계)\s*\d{1,2}\s*년/.test(line);
      const explicitlyCurrentRange=searchable.some(candidate=>[...candidate.text.matchAll(new RegExp(`(?:근무기간|재직기간|근속기간|작업기간|(?:현\\s*)?업무\\s*수행기간)\\s*[:：][^\\n]{0,80}?(${dateFragment})\\s*(?:경\\s*)?(?:~|∼|～|부터)\\s*(${dateFragment})`,'gi'))].some(item=>normalizeArchiveDate(item[1]??'')===startDate&&normalizeArchiveDate(item[2]??'')===endDate));
      const invalidShortWorkWindow=/(?:휴가|휴무|연휴|결근|출근\s*정지|징계|당직|교대|연속(?:으로)?\s*근무|(?:휴일\s*없이|하루도\s*쉬지\s*않)|정상\s*근무|근무\s*일수|업무\s*시간|근무\s*시간)/.test(line);const lineDateCount=[...line.matchAll(new RegExp(dateFragment,'gi'))].length;
      const confirmedCurrentNarrative=!invalidShortWorkWindow&&lineDateCount===2&&new RegExp(`${personalSubject}(?:는|은|이|가)?[^\\n]{0,180}?(?:${dateFragment})\\s*(?:경\\s*)?(?:~|∼|～|부터)[^\\n]{0,180}?(?:근무|재직|종사|일)(?:하|했|해|한|함|하였다|하였)`,'i').test(line);
      const actualWorkNarrative=!invalidShortWorkWindow&&/(?:실제로\s*일을\s*시작|실제\s*(?:작업|근무))/.test(line)&&/(?:급여|임금|근무|작업|일을\s*하)/.test(line);
      const compensationCalculationRange=/(?:평균\s*임금|임금\s*(?:총액|산정|계산)|(?:임금|급여)\s*[\d,]+\s*원|공사대금|필요경비|산정\s*내역|급여\s*총액)/.test(line)&&!/(?:근무기간|재직기간|근속기간|직력|직업력|근무이력|근무경력|종사기간)\s*[:：]/.test(line);
      const listedKind=enumeratedCareerKind(section.text,match.index??0);const kind:ArchiveTenureKind=compensationCalculationRange||aggregateLine?'assignment':listedKind??(explicitlyCurrentRange||confirmedCurrentNarrative||actualWorkNarrative?'current_employment':'prior_employment');const representative=kind==='current_employment';
      const warning=compensationCalculationRange?'평균임금·공사대금 계산에 사용된 기간으로 근속 및 근속 검색과 구분했습니다.':representative?undefined:aggregateLine?'전체 경력 안의 원문 세부 업무기간으로 대표 근속과 구분했습니다.':'원문에 명시된 개별 과거 근무기간으로 대표 근속과 구분했습니다.';
      enumeratedCareerRangeKeys.add(`${startDate}:${endDate}`);employmentHistory.push({startDate,endDate,durationMonths:detailed.months,description:compensationCalculationRange?'임금·공사대금 산정 구간(근속 아님)':aggregateLine?'전체 경력 안의 명시된 세부 업무기간':representative?'원문에 기간값이 명시된 현재 근무기간':'원문에 기간값이 명시된 개별 근무이력',evidence});durations.push({duration:detailed,kind,confidence:'high',priority:representative?164:compensationCalculationRange?70:118,evidence,searchEligible:!compensationCalculationRange,primaryEligible:representative,representativeEligible:representative,...(warning?{warning}:{})});
      if(!compensationCalculationRange){const occupation=cleanExplicitOccupation(match[4]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:116,evidence});}
    }
    for(const match of section.text.matchAll(currentCaseEntryStatedDuration)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;
      const normalized=normalizeArchiveDuration(match[1]);if(!normalized)continue;const qualifier=String(match[2]??'').trim();const duration={...normalized,text:qualifier&&!normalized.text.endsWith(qualifier)?`${normalized.text} ${qualifier}`:normalized.text};const evidence=evidenceAt(section,match.index??0,match[0].length);
      durations.push({duration,kind:'current_employment',confidence:'high',priority:188,evidence,searchEligible:true,warning:'원문이 이 사건 사업장 입사일부터 재해·발병일까지의 현재 근무기간을 직접 명시했습니다.'});
    }
    for(const match of section.text.matchAll(monthToExactEmploymentRange)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const range=normalizedWorkRange(match[1]??'',match[2]??'');if(!range||!range.approximate)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const multipleWorkplaces=/등에서/.test(match[0]);const kind:ArchiveTenureKind=multipleWorkplaces?'total_employment':'current_employment';durations.push({duration:range.duration,kind,confidence:'medium',priority:multipleWorkplaces?169:160,evidence,searchEligible:true,warning:'원문 시작일이 연월 단위라 해당 월 전체를 포함해 계산했습니다.'});employmentHistory.push({startDate:range.startDate,endDate:range.endDate,durationMonths:range.duration.months,description:multipleWorkplaces?'복수 사업장의 연월 시작일부터 명시 종료일까지 계산한 전체 경력':'연월 시작일부터 명시 종료일까지 계산한 현 근무기간',evidence});const occupation=cleanExplicitOccupation(match[3]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:122,evidence,tenureMonths:range.duration.months});
    }
    const parenthesizedStatedCareerRow=new RegExp(`(${dateFragment})\\s*(?:경\\s*)?(?:~|∼|～|부터)\\s*(${dateFragment})\\s*(?:경\\s*)?(?:까지)?\\s*\\(\\s*(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?|[\\d,]{1,6}\\s*일)\\s*\\)`,'gi');
    for(const match of section.text.matchAll(parenthesizedStatedCareerRow)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=normalizeArchiveDetailedDuration(match[3]);if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const lineStart=section.text.lastIndexOf('\n',(match.index??0)-1)+1;const lineEnd=section.text.indexOf('\n',(match.index??0)+match[0].length);const line=section.text.slice(lineStart,lineEnd<0?section.text.length:lineEnd);const compensationCalculationRange=/(?:평균\s*임금|임금\s*(?:총액|산정|계산)|(?:임금|급여)\s*[\d,]+\s*원|공사대금|필요경비|산정\s*내역|급여\s*총액)/.test(line)&&!/(?:근무기간|재직기간|근속기간|직력|직업력|근무이력|근무경력|종사기간)\s*[:：]/.test(line);const listedKind=enumeratedCareerKind(section.text,match.index??0);const explicitlyCurrent=!compensationCalculationRange&&(listedKind==='current_employment'||/(?:현|현재|소속)\s*(?:직장|사업장)|[(（]\s*현(?:재)?\s*[)）]|(?:근무기간|재직기간|근속기간|작업기간)\s*[:：]/.test(line));const markedCurrentRow=/[(（]\s*현(?:재)?\s*[)）]/.test(line);const kind:ArchiveTenureKind=compensationCalculationRange?'assignment':markedCurrentRow?'current_employment':listedKind??(explicitlyCurrent?'current_employment':'prior_employment');const representative=kind==='current_employment';durations.push({duration,kind,confidence:'high',priority:representative?165:compensationCalculationRange?70:120,evidence,searchEligible:!compensationCalculationRange,...(representative?{}:{primaryEligible:false,representativeEligible:false,warning:compensationCalculationRange?'평균임금·공사대금 계산에 사용된 기간으로 근속 및 근속 검색과 구분했습니다.':kind==='assignment'?'동일 사업장 안의 개별 업무 배치기간으로 전체 재직 대표값과 구분합니다.':'원문 괄호에 명시된 실제 과거 근무기간으로 달력상 경과기간과 구분했습니다.'})});const existing=employmentHistory.find(period=>period.startDate===startDate&&period.endDate===endDate);if(existing){existing.durationMonths=duration.months;existing.description=compensationCalculationRange?'임금·공사대금 산정 구간(근속 아님)':representative?'원문 괄호에 명시된 현재 근무기간':'원문 괄호에 명시된 실제 근무기간';}
    }
    for(const match of section.text.matchAll(rangePattern)){
      const startDate=normalizeArchiveDate(match[1]??'');const rawEnd=String(match[2]);const endDate=/현재|재직/.test(rawEnd)?context.decidedOn??null:normalizeArchiveDate(rawEnd);
      if(!startDate)continue;
      if(endDate&&enumeratedCareerRangeKeys.has(`${startDate}:${endDate}`))continue;
      const durationMonths=endDate?monthsBetween(startDate,endDate):null;const description=String(match[3]??'').replace(/^[\s,.:：·-]+/,'').replace(/\s+/g,' ').trim().slice(0,180)||null;
      const workDescription=String(description??'');
      const rangeBefore=section.text.slice(Math.max(0,(match.index??0)-100),match.index??0);const rangeContext=`${rangeBefore}${match[0]}`;
      const priorStatedRange=/(?:입사\s*전\s*근무력|과거\s*(?:근무력|직력))/.test(rangeBefore)&&/\(\s*진술\s*\)/.test(workDescription);if(priorStatedRange)continue;
      const workloadLabeledHistory=/(?:재해|사고|상병|질병)(?:일|\s*발생|\s*발병)?\s*(?:전|이전|직전)\s*\d{1,3}\s*주(?:간)?\s*이내\s*근무\s*기간\s*\(?\s*$/.test(rangeBefore);
      const thirdPartyRange=/(?:소외\s*\d+|○{2,})(?:은|는|이|가)\s*$/.test(rangeBefore)&&!/(?:원고|신청인|청구인|재해자|피재자|망인)(?:은|는|이|가)?\s*$/.test(rangeBefore);
      const thirdPartyDescription=/(?:근무|재직|종사)(?:하다가|하던|하였던)?\s*(?:퇴직|퇴사)?한?\s*(?:소외\s*\d+|○{2,})(?:은|는|이|가)/.test(workDescription)&&!/(?:원고|신청인|청구인|재해자|피재자|망인)(?:은|는|이|가)/.test(workDescription);
      if(thirdPartyRange||thirdPartyDescription||workloadLabeledHistory||(/(?:재해|사고|상병|질병)(?:\s*발생|\s*발병)?\s*(?:전|이전|직전)\s*\d{1,3}\s*주(?:간)?\s*\(?[^\n]{0,15}$/.test(rangeBefore)&&/(?:근무한(?:\s*날)?|업무\s*시간|근무\s*시간|주당\s*평균)/.test(rangeContext))||/휴일\s*없이\s*근무|(?:단\s*)?하루도\s*쉬지\s*않고/.test(rangeContext)||/(?:근무하였|근무한|재직하였|종사하였)다고[^.\n]{0,45}(?:단정|인정|보기)하기\s*어렵/.test(rangeContext))continue;
      if(['medical','law','references'].includes(section.key)||/근무이력\s*없음|진료|병원|의원|MRI|상병|질환|증후군|통원|입원|요양/.test(workDescription)||!/고용보험|산재보험|사업장|회사|㈜|근무|종사|직업|업무|생산|운전|작업|공사|현장|직원|근로/.test(`${rangeBefore} ${workDescription}`))continue;
      const evidence=evidenceAt(section,match.index??0,match[0].length);
      if(/현재|재직/.test(rawEnd)&&durationMonths!==null){
        const claimOnly=['claim','application','applicant_argument'].includes(section.key);const listedKind=enumeratedCareerKind(section.text,match.index??0);const kind:ArchiveTenureKind=listedKind??'current_employment';const representative=kind==='current_employment';
        employmentHistory.push({startDate,endDate,durationMonths,description,evidence});
        durations.push({duration:{text:formatArchiveMonths(durationMonths),months:durationMonths},kind,confidence:claimOnly?'low':'medium',priority:representative?(claimOnly?52:86):82,evidence,primaryEligible:representative,representativeEligible:representative,warning:representative?'원문이 현재 재직으로 표시되어 판정·결정일을 근무기간 종료 기준으로 사용했습니다.':kind==='assignment'?'동일 사업장 안의 개별 업무 배치기간으로 전체 재직 대표값과 구분합니다.':'과거 경력표의 개별 근무기간으로 현재 근속 대표값과 구분합니다.'});
      }else if(endDate){
        const fixedDuration=durationBetweenArchiveDates(startDate,endDate);if(!fixedDuration)continue;
        const directWorkplaceRange=/(?:에서|소속(?:되어|으로)?|고용되어)[^\n]{0,60}?(?:근무|재직|종사)(?:하|했|해|중|하였다|한|하였|했다|함|했던)/.test(workDescription);
        const directRoleRange=new RegExp(`(?:일용직|일용근로자|근로자|직원|${occupationEnding})[^\\n]{0,45}?(?:으?로)?\\s*(?:근무|재직|종사)(?:하|했|해|중|하였다|한|하였|했다|함|했던)`,'i').test(workDescription);
        const subjectBefore=/(?:원고|신청인|청구인|재해자|피재자|망인)(?:은|는|이|가)?[^\n]{0,100}$/.test(rangeBefore);
        const directSubjectRange=subjectBefore&&fixedDuration.months>=2&&/^\s*(?:동안|간|기간)?[^\n]{0,35}?(?:근무|재직|종사)(?:하|했|해|중|하였다|한|하였|했다|함|했던)/.test(workDescription);
        const directInsuranceRange=/(?:(?:고용|산재)보험|4대\s*보험)/.test(workDescription)&&/(?:㈜|회사|사업장|공장|현장|생산|조립|가공|운전|용접|취부|도장|청소|미화|간호|요양)/.test(workDescription);
        const directTaskRange=subjectBefore&&/(?:업무|작업)(?:를|을)?[^\n]{0,60}?(?:수행|담당)(?:하였|하였다|했던|한|함|했)[^\n]{0,45}?(?:확인|인정)/.test(workDescription);
        const officialAffiliationRange=section.key==='recognized_facts'&&/(?:현|현재|소속)\s*(?:소속\s*)?사업장/.test(`${rangeBefore} ${workDescription}`);
        const immediateTaskMatch=/^\s*([^\n,;；]{1,70}?(?:업무|작업|용접|채탄|굴진|운전|조립|가공|도장|청소|미화))\s*(?:를|을)?\s*(?:수행|담당)(?:하였|하였다|했던|한|함|했)/i.exec(workDescription);
        const postRangeTaskMatch=/^[^\n]{0,120}?([가-힣A-Za-z0-9·,/ ]{2,80}?(?:업무|작업|용접|채탄|굴진|운전|조립|가공|도장|청소|미화))\s*(?:를|을)?\s*(?:수행|담당)(?:하였|하였다|했던|한|함|했)/i.exec(workDescription);
        const confirmedAffiliatedTaskRange=Boolean(section.key==='recognized_facts'&&officialAffiliationRange&&immediateTaskMatch);
        const confirmedRecognizedTaskRange=Boolean(section.key==='recognized_facts'&&(subjectBefore||officialAffiliationRange)&&postRangeTaskMatch);
        const confirmedWorkplaceAfterRange=section.key==='recognized_facts'&&/^\s*[^\n]{0,90}?(?:회사|사업장|업체|공장|광업소|탄광|공사\s*현장|현장)(?:에서|에)\s*(?:나가\s*)?(?:근무|재직|종사)(?:하|했|해|중|하였다|한|하였|했다|함|했던)/.test(workDescription);
        const directEmploymentRange=directWorkplaceRange||directRoleRange||directSubjectRange||directInsuranceRange||directTaskRange||confirmedAffiliatedTaskRange||confirmedRecognizedTaskRange||confirmedWorkplaceAfterRange||officialAffiliationRange;
        const nonEmploymentWindow=/(?:출장|휴일|연휴|휴가|결근|치료를?\s*(?:병행|받)|별다른\s*치료)/.test(match[0]);
        const scheduleWindow=/(?:정상|야간|심야|연장|초과|합동|마감|교대)\s*(?:근무|근로)|정상적으로\s*근무|부상\s*사실[^.\n]{0,60}정상적으로|(?:근무|업무)\s*(?:시간|내역|일수|일|율)/.test(match[0]);
        const confirmedWorkStatement=directWorkplaceRange||directRoleRange||directSubjectRange||directInsuranceRange||directTaskRange||confirmedAffiliatedTaskRange||confirmedRecognizedTaskRange||confirmedWorkplaceAfterRange;
        const primaryAbsenceWindow=/^\s*(?:동안|간|기간)?\s*(?:병가|연차|휴가|휴무|결근|요양|치료)/.test(workDescription);
        const temporaryWorkWindow=primaryAbsenceWindow||(nonEmploymentWindow||scheduleWindow)&&!confirmedWorkStatement;
        const shortGenericRange=fixedDuration.months<=1&&!directRoleRange&&!officialAffiliationRange&&!confirmedRecognizedTaskRange&&!confirmedWorkplaceAfterRange&&!/(?:일용직|일용근로자|입사|채용|고용)/.test(workDescription);
        if(directEmploymentRange&&!temporaryWorkWindow&&!shortGenericRange){
          const claimOnly=['claim','application','applicant_argument'].includes(section.key);
          employmentHistory.push({startDate,endDate,durationMonths,description,evidence});
          const verifiedTaskRange=directTaskRange||confirmedAffiliatedTaskRange||confirmedRecognizedTaskRange||confirmedWorkplaceAfterRange;
          const listedKind=enumeratedCareerKind(section.text,match.index??0);const kind:ArchiveTenureKind=listedKind??'current_employment';const representative=kind==='current_employment';durations.push({duration:fixedDuration,kind,confidence:claimOnly?'low':verifiedTaskRange?'high':'medium',priority:representative?(claimOnly?54:verifiedTaskRange?161:108):112,evidence,...(verifiedTaskRange||officialAffiliationRange?{searchEligible:true}:{}),...(representative?{}:{primaryEligible:false,representativeEligible:false,warning:kind==='assignment'?'동일 사업장 안의 개별 업무 배치기간으로 전체 재직 대표값과 구분합니다.':'과거 경력표의 개별 근무기간으로 현재 근속 대표값과 구분합니다.'})});
          const occupation=cleanExplicitOccupation(immediateTaskMatch?.[1]??postRangeTaskMatch?.[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:123,evidence});
        }
      }
    }
  const firstDayEntryIncident=new RegExp(`(?:(?:입\\s*사|채\\s*용)\\s*(?:일자|일)|최초\\s*근무\\s*시작\\s*일자)\\s*[:：]?\\s*(${dateFragment})[^\\n]{0,100}?(?:근무\\s*)?첫날\\s*(?:재해|사고)`,'gi');
    for(const match of section.text.matchAll(firstDayEntryIncident)){const date=normalizeArchiveDate(match[1]??'');if(!date)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration:{text:'1일',months:1},kind:'current_employment',confidence:'high',priority:190,evidence,searchEligible:false});employmentHistory.push({startDate:date,endDate:date,durationMonths:1,description:'원문에 근무 첫날 재해로 명시된 당일 근무',evidence});}
  const entryPattern=new RegExp(`(?:(?:입\\s*사|채\\s*용)\\s*(?:일자|일)(?:\\s*및\\s*직종)?|최초\\s*근무\\s*시작\\s*일자)\\s*[:：]?\\s*(${dateFragment})`,'gi');
    for(const match of section.text.matchAll(entryPattern)){
      const startDate=normalizeArchiveDate(match[1]??'');if(!startDate)continue;
      const matchEnd=(match.index??0)+match[0].length;const lineEnd=section.text.indexOf('\n',matchEnd);const entryLineTail=section.text.slice(matchEnd,lineEnd<0?section.text.length:lineEnd);if(new RegExp(`^\\s*\\(\\s*${durationPattern}`,'i').test(entryLineTail))continue;
      const after=section.text.slice(match.index??0,(match.index??0)+700);const exit=new RegExp(`(?:(?:퇴사|퇴직|이직|근무종료)\\s*(?:일자|일)?\\s*[:：]?\\s*(${dateFragment})|(${dateFragment})\\s*(?:경\\s*)?(?:퇴사|퇴직)(?:한|하였|했|일)?)`,'i').exec(after);
      const eventPriority=(key:ArchiveSectionKey)=>key==='application'?0:key==='recognized_facts'?1:key==='reasoning'?2:3;const crossExits=searchable.filter(candidate=>!['claim','applicant_argument','medical','law','references'].includes(candidate.key)).flatMap(candidate=>[...candidate.text.matchAll(new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,650}?(${dateFragment})\\s*(?:경\\s*)?(?:퇴사|퇴직)(?:한|하였|했|일)?`,'gi'))].flatMap(item=>{const date=normalizeArchiveDate(item[1]??'');return date&&monthsBetween(startDate,date)!==null?[{candidate,date,index:item.index??0,length:item[0].length}]:[];})).sort((a,b)=>eventPriority(a.candidate.key)-eventPriority(b.candidate.key)||a.date.localeCompare(b.date));const selectedExit=crossExits[0];
      const eventOptions=searchable.filter(candidate=>!['applicant_argument','medical','law','references'].includes(candidate.key)).flatMap(candidate=>{const event=archiveEventDateInText(candidate.text,startDate);return event?[{candidate,event}]:[]});const selectedEvent=eventOptions.sort((a,b)=>eventPriority(a.candidate.key)-eventPriority(b.candidate.key)||a.event.date.localeCompare(b.event.date))[0];const officialDeath=officialDeathAfter(startDate);const boundedEvent=[...(selectedEvent?[{date:selectedEvent.event.date,evidence:evidenceAt(selectedEvent.candidate,selectedEvent.event.index,selectedEvent.event.length)}]:[]),...(officialDeath?[{date:officialDeath.event.date,evidence:officialDeath.evidence}]:[])].sort((a,b)=>a.date.localeCompare(b.date))[0]??null;const explicitExitDate=normalizeArchiveDate(exit?.[1]??exit?.[2]??'')??selectedExit?.date??null;const endDate=explicitExitDate??boundedEvent?.date??context.decidedOn;if(!endDate)continue;const duration=durationBetweenArchiveDates(startDate,endDate);if(!duration)continue;
      const evidence=evidenceAt(section,match.index??0,match[0].length);const exitEvidence=exit?evidenceAt(section,(match.index??0)+(exit.index??0),exit[0].length):selectedExit?evidenceAt(selectedExit.candidate,selectedExit.index,selectedExit.length):null;const relatedEvidence=exitEvidence??boundedEvent?.evidence??null;employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:explicitExitDate?'입사일부터 원문 퇴사·퇴직일까지 확인된 재직기간':boundedEvent?'입사일부터 원문 재해·발병·사망일까지 확인된 재직기간':'입사일자 기준 재직기간',evidence});
      const elapsedDays=Math.max(0,(new Date(`${endDate}T00:00:00Z`).getTime()-new Date(`${startDate}T00:00:00Z`).getTime())/86_400_000);const roundedMonths=Math.max(1,Math.round(elapsedDays/30.4375));durations.push({duration,...(roundedMonths!==duration.months?{searchMonths:[duration.months,roundedMonths]}:{}),kind:'current_employment',confidence:explicitExitDate||boundedEvent?'high':'medium',priority:explicitExitDate?162:boundedEvent?148:76,evidence,...(relatedEvidence?{relatedEvidence:[relatedEvidence]}:{}),...(explicitExitDate||boundedEvent?{}:{warning:'퇴사일자가 없어 판정·결정일을 현재 사업장 근무기간의 종료 기준으로 사용했습니다.'})});
    }
    const entrySentence=new RegExp(`(${dateFragment})(?!\\s*[.]?\\s*(?:출생|생(?!산)))[^\\n]{0,180}?(?:입사(?!\\s*(?:당시|전|이전))(?:하여|하였(?:고|으며|음)?|해|한|하였다|했| 후)?|채용(?:되어|된|되었))[^\\n]{0,180}`,'gi');
    for(const match of section.text.matchAll(entrySentence)){
      if(/(?:계약|하도급)[^\n]{0,180}?채용되어\s*있던\s*근로자들?|(?:근로자들?|직원들?)[^\n]{0,80}?채용한\s*것으로\s*(?:신고|기재)/.test(match[0]))continue;
      const entryIndex=match[0].search(/입사|채용/);const entryPrefix=entryIndex<0?'':match[0].slice(0,entryIndex);
      if(/(?:피고|공단)(?:에게|에)\s*(?:요양|휴업|장해|유족)?(?:급여)?\s*(?:신청|청구)?|(?:요양|휴업|장해|유족)(?:급여)?\s*(?:신청|청구)|피고를?\s*상대로|(?:취소|무효)를?\s*구하는\s*소/.test(entryPrefix)||/(?:퇴사|퇴직|근로관계\s*종료|고용관계\s*종료)/.test(match[0]))continue;
      if([...entryPrefix.matchAll(new RegExp(dateFragment,'g'))].length!==1)continue;
      const startDate=normalizeArchiveDate(match[1]??'');if(!startDate)continue;const afterEntryStart=(match.index??0)+Math.max(0,entryIndex);const immediateEvent=archiveEventDateInText(match[0],startDate)??archiveMonthEventDateInText(match[0],startDate);const localEvent=archiveEventDateInText(section.text.slice(afterEntryStart,afterEntryStart+3000),startDate);const crossEvents=searchable.filter(candidate=>!['applicant_argument','medical','law','references'].includes(candidate.key)).flatMap(candidate=>{const event=archiveEventDateInText(candidate.text,startDate);return event?[{candidate,event}]:[]});const eventPriority=(key:ArchiveSectionKey)=>key==='application'?0:key==='recognized_facts'?1:key==='reasoning'?2:3;const crossEvent=crossEvents.sort((a,b)=>eventPriority(a.candidate.key)-eventPriority(b.candidate.key)||a.event.date.localeCompare(b.event.date))[0];const officialDeath=officialDeathAfter(startDate);const event=immediateEvent??crossEvent?.event??localEvent??officialDeath?.event??null;const endDate=event?.date??context.decidedOn??null;if(!endDate)continue;
      const duration=durationBetweenArchiveDates(startDate,endDate);if(!duration)continue;const durationMonths=duration.months;
      const claimOnly=['claim','application','applicant_argument'].includes(section.key)||/(?:원고|신청인|청구인)의?\s*주장|주장\s*요지/.test(section.heading);const evidence=evidenceAt(section,match.index??0,match[0].length);
      const relatedEvidence=immediateEvent?evidenceAt(section,(match.index??0)+immediateEvent.index,immediateEvent.length):crossEvent?evidenceAt(crossEvent.candidate,crossEvent.event.index,crossEvent.event.length):localEvent?evidenceAt(section,afterEntryStart+localEvent.index,localEvent.length):officialDeath?.evidence??null;
      durations.push({duration,kind:'current_employment',confidence:claimOnly?'low':'medium',priority:claimOnly?42:event?127:72,evidence,...(relatedEvidence?{relatedEvidence:[relatedEvidence]}:{}),...(event?{}:{warning:'퇴사일자가 없어 판정·결정일을 현재 사업장 근무기간의 종료 기준으로 사용했습니다.'})});
      employmentHistory.push({startDate,endDate,durationMonths,description:event?'입사일부터 재해·발병일까지 확인된 근무기간':'현재 사업장 입사일 기준',evidence});
      const afterEntry=/(?:입사(?:하여|해|한 뒤| 후)?|채용(?:되어|된|되었))\s*([^,\n]{2,70}?)(?:으?로|로)\s*(?:근무|업무|일)/i.exec(match[0])?.[1];
      const beforeEntry=/([가-힣A-Za-z0-9().·/ -]{2,60}?)(?:으?로|로)\s*입사/i.exec(match[0])?.[1]?.replace(/^.*사업장에\s*/,'').trim();
      const occupation=cleanOccupation(afterEntry??beforeEntry??'');if(occupation&&plausibleOccupation(occupation))occupations.push({value:occupation,confidence:claimOnly?'low':'medium',priority:claimOnly?60:108,evidence});
    }
    for(const match of section.text.matchAll(courtEntryStatement)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const startDate=normalizeArchiveDate(match[1]??'');if(!startDate)continue;
      const entryIndex=match[0].search(/입사|채용/);const entryDateMatches=[...match[0].slice(0,entryIndex).matchAll(new RegExp(dateFragment,'gi'))];const actualEntryDateMatch=entryDateMatches.filter((dateMatch,dateIndex)=>{const from=(dateMatch.index??0)+dateMatch[0].length;const to=entryDateMatches[dateIndex+1]?.index??entryIndex;const following=match[0].slice(from,to);return!(/^\s*[.]?\s*(?:출생|생(?!산))/.test(following)||/(?:명칭|상호|회사명)[^\n]{0,60}?변경/.test(following));}).at(-1);const actualStartDate=normalizeArchiveDate(actualEntryDateMatch?.[0]??'')??startDate;
      const afterStart=(match.index??0)+match[0].length;const following=section.text.slice(afterStart,afterStart+1800);const diagnosisIndex=following.search(/진단(?:을)?\s*받/);if(diagnosisIndex<0)continue;const diagnosisContext=following.slice(0,diagnosisIndex+20);if(/(?:대법원|고등법원|지방법원)[^\n]{0,140}?선고[^\n]{0,100}?판결/.test(diagnosisContext))continue;const dates=[...diagnosisContext.matchAll(new RegExp(dateFragment,'gi'))];const endDate=normalizeArchiveDate(dates.at(-1)?.[0]??'');if(!endDate)continue;
      const correctedDuration=durationBetweenArchiveDates(actualStartDate,endDate);if(!correctedDuration||correctedDuration.months>960)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const relatedEvidence=evidenceAt(section,afterStart,Math.min(following.length,diagnosisIndex+20));durations.push({duration:correctedDuration,kind:'current_employment',confidence:'high',priority:167,evidence,relatedEvidence:[relatedEvidence],searchEligible:true});employmentHistory.push({startDate:actualStartDate,endDate,durationMonths:correctedDuration.months,description:'판결문 첫머리의 입사일부터 다음 문단 진단일까지 확인된 근무기간',evidence});
    }
    const monthEmployment=/(?<startYear>(?:19|20)\d{2})\s*년?\s*(?<startMonth>\d{1,2})\s*월?\s*입사[^\n]{0,320}?(?<endYear>(?:19|20)\d{2})\s*년?\s*(?<endMonth>\d{1,2})\s*월(?:에)?\s*퇴사/gi;
    for(const match of section.text.matchAll(monthEmployment)){
      const startDate=`${match.groups?.startYear}-${String(match.groups?.startMonth).padStart(2,'0')}-01`;const endDate=`${match.groups?.endYear}-${String(match.groups?.endMonth).padStart(2,'0')}-01`;
      const durationMonths=monthsBetween(startDate,endDate);if(durationMonths===null)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);
      durations.push({duration:{text:formatArchiveMonths(durationMonths),months:durationMonths},kind:'current_employment',confidence:'medium',priority:100,evidence});
      employmentHistory.push({startDate,endDate,durationMonths,description:'입사·퇴사 월 기준 근무기간',evidence});
    }
    const dayWorkerRole=/일용\s+([^,\n]{2,30}?)으?로\s+\d{1,3}일간\s+근무/gi;
    for(const match of section.text.matchAll(dayWorkerRole)){
      const occupation=cleanOccupation(match[1]??'');if(!occupation||!plausibleOccupation(occupation))continue;
      occupations.push({value:occupation,confidence:'medium',priority:94,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    const confirmedContinuingEmployment=new RegExp(`${personalSubject}(?:는|은|이|가)?[^\\n]{0,100}?(${dateFragment}|${monthDateFragment}|${yearDateFragment})\\s*(?:경\\s*)?부터\\s*([^\\n]{0,120}?(?:회사|사업장|공장|광업소|탄광|공사현장|현장|복지관|센터|아파트|식당|○{2,}|□{2,}|△{2,}|◇{2,}|♧{2,})(?:에서|에))\\s*근무(?:하여|해)\\s*왔(?:으며|고|다)[^\\n]{0,450}?(?:조사|확인)(?:되|하)`,'gi');
    for(const match of section.text.matchAll(confirmedContinuingEmployment)){
      if(!context.decidedOn||['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;const start=normalizeArchiveDateOrMonth(match[1]??'');const duration=start?durationBetweenArchiveDates(start.date,context.decidedOn):null;if(!start||!duration||duration.months>720)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);employmentHistory.push({startDate:start.date,endDate:context.decidedOn,durationMonths:duration.months,description:'계속 근무가 확인된 시작일부터 판정·결정일까지의 재직기간',evidence});durations.push({duration,kind:'current_employment',confidence:'medium',priority:82,evidence,warning:'원문에서 계속 근무가 확인되나 종료일자가 없어 판정·결정일을 종료 기준으로 사용했습니다.'});const roleContext=`${match[0]}${section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+300)}`;const role=/([가-힣A-Za-z·]{2,30}?)\s*으?로서/.exec(roleContext)?.[1];const occupation=cleanOccupation(role??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:120,evidence});
    }
    for(const pattern of [labeledOpenRangeToEvent,labeledBulletOpenRangeToEvent])for(const match of section.text.matchAll(pattern)){
      if(['claim','applicant_argument','medical','law','references'].includes(section.key))continue;const matchIndex=match.index??0;if(pattern===labeledBulletOpenRangeToEvent){const before=section.text.slice(Math.max(0,matchIndex-900),matchIndex);const lastLabel=[...before.matchAll(/(?:근무기간|재직기간|근속기간|종사기간)\s*(?=\n|$)/g)].at(-1);if(!lastLabel||before.length-(lastLabel.index??0)>700)continue;}const start=normalizeArchiveDateOrMonth(match[1]??'');if(!start)continue;const eventOptions=searchable.filter(candidate=>!['applicant_argument','medical','law','references'].includes(candidate.key)).flatMap(candidate=>{const event=archiveEventDateInText(candidate.text,start.date);return event?[{candidate,event}]:[]});const eventPriority=(key:ArchiveSectionKey)=>key==='application'?0:key==='recognized_facts'?1:key==='reasoning'?2:3;const selectedEvent=eventOptions.sort((a,b)=>eventPriority(a.candidate.key)-eventPriority(b.candidate.key)||a.event.date.localeCompare(b.event.date))[0];if(!selectedEvent)continue;const duration=durationBetweenArchiveDates(start.date,selectedEvent.event.date);if(!duration)continue;const evidence=evidenceAt(section,matchIndex,match[0].length);const relatedEvidence=[evidenceAt(selectedEvent.candidate,selectedEvent.event.index,selectedEvent.event.length)];employmentHistory.push({startDate:start.date,endDate:selectedEvent.event.date,durationMonths:duration.months,description:'라벨에 명시된 시작일부터 원문 재해·발병일까지의 재직기간',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:164,evidence,relatedEvidence,searchEligible:true,...(start.approximateMonth||start.approximateYear?{warning:'원문 시작일이 연월 또는 연도 단위라 해당 기간의 첫날로 환산했습니다.'}:{})});
    }
    for(const match of section.text.matchAll(twoDigitExactWorkRange)){
      if(['claim','applicant_argument','medical','law','references'].includes(section.key))continue;const expand=(value:string)=>{const year=Number(value);return year>=30?1900+year:2000+year};const startDate=normalizeArchiveDate(`${expand(match[1]??'')}.${match[2]}.${match[3]}`);const endDate=normalizeArchiveDate(`${expand(match[4]??'')}.${match[5]}.${match[6]}`);const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'두 자리 연도를 보정한 원문 근무기간',evidence});durations.push({duration,kind:'current_employment',confidence:'high',priority:155,evidence,searchEligible:true,warning:'원문의 두 자리 연도를 문서 시점에 맞춰 네 자리 연도로 보정했습니다.'});
    }
    for(const match of section.text.matchAll(recognizedEntryBeforeReassignment)){
      if(section.key!=='reasoning')continue;const prefix=section.text.slice(Math.max(0,(match.index??0)-700),match.index??0);if(!/(?:인정\s*사실|다음의\s*각\s*사실을\s*인정)/.test(prefix))continue;const startDate=normalizeArchiveDate(match[1]??'');if(!startDate)continue;
      const eventOptions=searchable.filter(candidate=>!['applicant_argument','medical','law','references'].includes(candidate.key)).flatMap(candidate=>{const event=archiveEventDateInText(candidate.text,startDate);return event?[{candidate,event}]:[]});const eventPriority=(key:ArchiveSectionKey)=>key==='application'?0:key==='recognized_facts'?1:key==='reasoning'?2:3;const selectedEvent=eventOptions.sort((a,b)=>eventPriority(a.candidate.key)-eventPriority(b.candidate.key)||a.event.date.localeCompare(b.event.date))[0];const directIncidentOptions=searchable.filter(candidate=>!['applicant_argument','medical','law','references'].includes(candidate.key)).flatMap(candidate=>[...candidate.text.matchAll(new RegExp(`(${dateFragment})[^\\n]{0,260}?(?:추락|전도|충돌|넘어)[^\\n]{0,100}?(?:사고(?:를)?\\s*(?:당|발생)|사고)`,'gi'))].flatMap(item=>{const date=normalizeArchiveDate(item[1]??'');return date&&monthsBetween(startDate,date)!==null?[{candidate,date,index:item.index??0,length:item[0].length}]:[]})).sort((a,b)=>a.date.localeCompare(b.date));const directIncident=directIncidentOptions[0];const following=section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+2800);const sameDayAccident=new RegExp(`(${dateFragment})[\\s\\S]{0,2200}?같\\s*은\\s*날[^\\n]{0,180}?(?:추락|충돌|재해|사고)`,'i').exec(following);const fallbackEventDate=normalizeArchiveDate(sameDayAccident?.[1]??'');const eventDate=directIncident?.date??fallbackEventDate??selectedEvent?.event.date;if(!eventDate)continue;const duration=durationBetweenArchiveDates(startDate,eventDate);if(!duration||duration.months>720)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const relatedEvidence=directIncident?evidenceAt(directIncident.candidate,directIncident.index,directIncident.length):sameDayAccident?evidenceAt(section,(match.index??0)+match[0].length+(sameDayAccident.index??0),sameDayAccident[0].length):selectedEvent?evidenceAt(selectedEvent.candidate,selectedEvent.event.index,selectedEvent.event.length):undefined;
      durations.push({duration,kind:'current_employment',confidence:'high',priority:186,evidence,...(relatedEvidence?{relatedEvidence:[relatedEvidence]}:{}),searchEligible:true,warning:'인정사실의 입사일부터 원문 사고일까지 계산한 전체 재직기간입니다.'});employmentHistory.push({startDate,endDate:eventDate,durationMonths:duration.months,description:'인정사실의 입사일부터 사고일까지 확인된 재직기간',evidence});
    }
    for(const match of section.text.matchAll(disjointCurrentEmploymentToDeath)){
      if(['claim','application','applicant_argument','medical','law','references'].includes(section.key))continue;
      const first=normalizedWorkRange(match[1]??'',match[2]??'');const secondStart=normalizeArchiveDateOrMonth(match[3]??'');const death=secondStart?officialDeathAfter(secondStart.date):null;const second=secondStart&&death?normalizedWorkRange(match[3]??'',death.event.date):null;
      if(!first||!secondStart||!death||!second||secondStart.date<=first.endDate)continue;
      const totalMonths=first.duration.months+second.duration.months;if(totalMonths<=0||totalMonths>960)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const relatedEvidence=[death.evidence];const componentMonths=[first.duration.months,second.duration.months];
      employmentHistory.push({startDate:first.startDate,endDate:first.endDate,durationMonths:first.duration.months,description:'동일 사업장의 첫 번째 단절 근무기간',evidence});employmentHistory.push({startDate:second.startDate,endDate:second.endDate,durationMonths:second.duration.months,description:'동일 사업장의 두 번째 단절 근무기간',evidence});
      durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'current_employment',confidence:'high',priority:193,evidence,relatedEvidence,componentMonths,searchEligible:true,primaryEligible:true,representativeEligible:true,warning:'동일 사업장의 서로 떨어진 근무구간만 합산하고 사이 공백은 제외했습니다.'});
      const occupation=cleanExplicitOccupation(match[4]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:137,evidence});
    }
    for(const match of section.text.matchAll(confirmedOpenEmploymentStart)){
      const startOffset=(match.index??0)+Math.max(0,match[0].indexOf(match[1]??''));if(thirdPartyOwnsAt(section.text,startOffset)||organizationSubjectOwnsAt(section.text,startOffset))continue;
      const directlyStatedDurationAfterStart=new RegExp(`${durationPattern}\\s*(?:이상|넘게|정도|가량)?\\s*(?:동안|간)?[^\\n]{0,180}?(?:근무|재직|종사|업무|작업)`,'i').test(match[0]);if(directlyStatedDurationAfterStart)continue;
      const nearby=section.text.slice(match.index??0,(match.index??0)+match[0].length+500);const recognizedFactsPrefix=section.text.slice(Math.max(0,(match.index??0)-700),match.index??0);const claimOnly=['claim','application','applicant_argument'].includes(section.key);const confirmedSection=section.key==='recognized_facts'||section.key==='reasoning'&&(/(?:확인|인정)(?:되|됨|된|하)/.test(nearby)||/(?:인정\s*사실|다음의\s*각\s*사실을\s*인정)/.test(recognizedFactsPrefix));if(!claimOnly&&!confirmedSection)continue;const start=normalizeArchiveDateOrMonth(match[1]??'');if(!start)continue;const namedEventEnd=/(?:재해|사고|상병|질병)(?:\s*(?:발생|발병))?일\s*(?:현재)?까지/.test(match[0]);const explicitEndOrTemporary=(!namedEventEnd&&/까지/.test(match[0]))||/(?:퇴사|퇴직|근무하지|출장|휴가|휴무|연휴|휴일|야근|업무부담)/.test(match[0]);const rejectedOrSupersededStart=/(?:주장(?:하나|하지만|하였으나|했으나)|객관적(?:인)?\s*(?:자료|기록)[^\n]{0,50}?(?:없|확인되지))/.test(nearby);if(explicitEndOrTemporary||rejectedOrSupersededStart)continue;const crossEvents=searchable.filter(candidate=>!['applicant_argument','medical','law','references'].includes(candidate.key)).flatMap(candidate=>{const event=archiveEventDateInText(candidate.text,start.date);return event?[{candidate,event}]:[]});const eventPriority=(key:ArchiveSectionKey)=>key==='application'?0:key==='recognized_facts'?1:key==='reasoning'?2:3;const selectedEvent=crossEvents.sort((a,b)=>eventPriority(a.candidate.key)-eventPriority(b.candidate.key)||a.event.date.localeCompare(b.event.date))[0];const eventDate=selectedEvent?.event.date??null;const explicitDurationAfterStart=new RegExp(`${durationPattern}\\s*(?:이상|넘게|정도|가량)?\\s*(?:동안|간)?[^\\n]{0,180}?(?:근무|재직|종사|업무|작업)`,'i').test(match[0]);if(!eventDate&&(explicitDurationAfterStart||/재해일\s*기준/.test(match[0])))continue;const decisionEnd=context.decidedOn&&monthsBetween(start.date,context.decidedOn)!==null?context.decidedOn:null;const endDate=eventDate??decisionEnd;if(!endDate)continue;const duration=durationBetweenArchiveDates(start.date,endDate);if(!duration||duration.months>720)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const relatedEvidence=selectedEvent?[evidenceAt(selectedEvent.candidate,selectedEvent.event.index,selectedEvent.event.length)]:undefined;employmentHistory.push({startDate:start.date,endDate,durationMonths:duration.months,description:eventDate?'원문 근무 시작일부터 재해·발병일까지의 재직기간':'원문 근무 시작일부터 판정·결정일까지의 재직기간',evidence});durations.push({duration,kind:'current_employment',confidence:claimOnly?'low':eventDate?'high':'medium',priority:claimOnly?58:eventDate?150:83,evidence,...(relatedEvidence?{relatedEvidence}:{}),searchEligible:true,warning:claimOnly?'당사자 신청 내용의 근무 시작일과 원문 사건일을 연결해 계산했습니다.':eventDate?(start.approximateMonth||start.approximateYear?'원문 시작일이 연월 또는 연도 단위라 해당 기간의 첫날로 환산했습니다.':undefined):'원문에 종료일자가 없어 판정·결정일을 근무기간 종료 기준으로 사용했습니다.'});const roleContext=`${match[0]}${section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+420)}`;const capturedTask=String(match[2]??'').replace(/^.*?(?:에서|에)\s*/, '').replace(/^.*?으?로(?!서)\s*/, '').replace(/으?로서(?:의)?\s*$/,'').trim();const namedRole=/([가-힣A-Za-z·]{2,30}(?:감시원|도우미|보호사|배관공|정비원|정비공|항운노조원)|가사\s*간병\s*방문도우미)\s*(?:으?로)?\s*(?:업무)?(?:를|을)?\s*(?:수행|담당|근무)/i.exec(roleContext)?.[1];const explicitRole=new RegExp(`([가-힣A-Za-z· ]{1,50}?${occupationEnding})\\s*(?:으?로|을|를)\\s*(?:근무|담당|수행)`,'i').exec(roleContext)?.[1];const explicitTask=/([가-힣A-Za-z· ]{2,70}?(?:업무|작업))(?:를|을)?\s*(?:수행|담당)/i.exec(roleContext)?.[1];const occupation=cleanExplicitOccupation(capturedTask)??cleanExplicitOccupation(namedRole??explicitRole??explicitTask??'');if(occupation)occupations.push({value:occupation,confidence:claimOnly?'low':'high',priority:122,evidence});
    }
    const claimedOngoingBullet=new RegExp(`(?:^|\\n)\\s*[-·]\\s*(${dateFragment}|${monthDateFragment}|${yearDateFragment})\\s*(?:경\\s*)?부터\\s*([^\\n]{2,160}?(?:에서|에\\s*소속))\\s*근무하면서[^\\n]{0,360}?(?:업무|작업)(?:를|을)?\\s*수행하고\\s*있`,'gim');
    for(const match of section.text.matchAll(claimedOngoingBullet)){if(!context.decidedOn||!['claim','application','applicant_argument'].includes(section.key))continue;const start=normalizeArchiveDateOrMonth(match[1]??'');const duration=start?durationBetweenArchiveDates(start.date,context.decidedOn):null;if(!start||!duration||duration.months>720)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);employmentHistory.push({startDate:start.date,endDate:context.decidedOn,durationMonths:duration.months,description:'당사자 측이 계속 근무 중이라고 밝힌 시작일부터 판정일까지의 기간',evidence});durations.push({duration,kind:'current_employment',confidence:'low',priority:58,evidence,searchEligible:true,warning:'당사자 측의 계속 근무 진술이며 종료일자가 없어 판정·결정일을 종료 기준으로 사용했습니다.'});}
    const narrativeStart=new RegExp(`(${dateFragment}|${monthDateFragment}|${yearDateFragment})\\s*(?:경\\s*)?(?:부터|에)\\s*([^\\n]{0,260}?)(?:입사하여|입사해|재취업(?:하여|해|한)?(?:\\s*근무)?|일하기\\s*시작하|근무(?:를|하기)?\\s*시작하|근무하게\\s*되|근무해\\s*왔|근무하여\\s*왔|근무해\\s*오|근무하여\\s*오|근무해오|근무하면서|근무하다가|근무하다|근무하였|근무하였다|근무했|근무했다|근무하고|근무한|근무\\s*중|근무(?!\\s*(?:시간|형태|일수|내역|율|조건))|지입(?:하|하게)|재직(?:하였|하였다|했|하고|한|\\s*중|해\\s*오|하여\\s*오)?|종사(?:하였|하였다|했|하고|한|\\s*중|해\\s*오|하여\\s*오)?(?!자)|(?:업무|작업)(?:를|을)?\\s*(?:수행|담당)(?:하던|하였|하였다|했|한|함|하여\\s*오|해\\s*오))`,'gi');
    for(const match of section.text.matchAll(narrativeStart)){
      if([...match[0].matchAll(new RegExp(dateFragment,'g'))].length>1)continue;
      const start=normalizeArchiveDateOrMonth(match[1]??'');if(!start)continue;
      const beforeStart=section.text.slice(Math.max(0,(match.index??0)-130),match.index??0);const workContext=String(match[2]??'');
      const sameLineBeforeStart=beforeStart.split('\n').at(-1)??'';const narrativeContext=`${sameLineBeforeStart}${workContext}`;
      const afterNarrativeStart=(match.index??0)+match[0].length;const afterNarrative=section.text.slice(afterNarrativeStart,afterNarrativeStart+3000);const afterNarrativeLine=afterNarrative.slice(0,240).split('\n',1)[0]??'';const narrativeWindow=`${narrativeContext}${afterNarrativeLine}`;const statedEndMatch=new RegExp(`(${dateFragment}|${monthDateFragment}|${yearDateFragment})\\s*까지`,'i').exec(afterNarrativeLine);const statedRange=statedEndMatch?normalizedWorkRange(match[1]??'',statedEndMatch[1]??''):null;
      const singularThirdPartyStart=/(?:원고|신청인|청구인|재해자|피재자|망인)[^\n]{0,110}?소외\s*\d+(?:은|는|이|가)[^\n]{0,70}$/.test(beforeStart);
      const pluralThirdPartyStart=/(?:근로자|직원|동료|작업자)[^\n]{0,100}?(?:소외\s*\d+\s*,\s*)+소외\s*\d+\s*등(?:은|는|이|가)?\s*$/.test(beforeStart);
      const pluralWorkersAfter=/^\s*(?:한\s*)?(?:소외\s*\d+\s*,\s*){2,}/.test(afterNarrative);const thirdPartyStart=singularThirdPartyStart||pluralThirdPartyStart||pluralWorkersAfter||explicitThirdPartyEvidence(section.text,match.index??0);
      const closureMatch=new RegExp(`폐업(?:한|일(?:은|이)?)?\\s*(${dateFragment})`,'i').exec(afterNarrativeLine);const closureDate=normalizeArchiveDate(closureMatch?.[1]??'');const contradictoryClosure=Boolean(closureDate&&monthsBetween(start.date,closureDate)===null);
      const nonEmploymentStart=/(?:법(?:률|령|상|\s*제\d)|시행령|보험관계|보험료율|사업종류|적용|사업자등록|사업을?\s*(?:영위|운영)|계약기간|(?:피고|공단)(?:에게|에)|요양(?!급여)|치료|진료|입원|통원|휴업|(?:질환|질병|상병|폐렴|통증|증상)?을?\s*(?:앓|투병))/.test(narrativeContext)||/(?:앓|투병)/.test(narrativeContext);
      const temporaryNarrativeStart=/(?:재해|사고|상병|질병|사망|발병)[^\n]{0,30}(?:전|직전|이전)|(?:상병|질병|재해|사고)(?:의\s*)?(?:발생|발병)?일까지[^\n]{0,120}?(?:\d+\s*시간|근무\s*시간|근로\s*시간|장시간|초과|연속|주말|휴일)|출장|야근|휴가|휴무|연휴|휴일\s*없이|(?:연장|초과|야간|휴일|정상|합동|마감|교대)\s*(?:근무|근로)|(?:현장\s*)?근무에서\s*배제|업무에서\s*배제|OFF-JOB|(?:작업|업무|근무)\s*(?:재개|복귀)|다시\s*(?:근무|일)|작업현황|업무량|업무부담|(?:근무|업무|근로)\s*(?:시간|일수|내역|율)/i.test(narrativeWindow);
      const employmentAssertion=section.text.slice(Math.max(0,(match.index??0)-180),(match.index??0)+match[0].length+700);const rejectedEmploymentStart=/(?:주장하나|주장하지만|주장하였으나|주장했으나)[\s\S]{0,650}?(?:받아들이기\s*어렵|인정하기\s*어렵|확인되지\s*않|알\s*수\s*있는\s*(?:자료|증거)(?:가|는|도)?\s*없|(?:자료|증거)(?:가|는|도)?\s*(?:없|부족))/.test(employmentAssertion);
      const claimantStart=new RegExp(`${personalSubject}(?:는|은|이|가)?[^\\n]{0,120}$`).test(beforeStart);const stableWorkplaceStart=claimantStart&&(/(?:회사|사업장|공장|광업소|탄광|공사현장|현장|복지관|센터|아파트|식당|○{2,}(?:\s*\([^)]*\))?)(?:에서|에|에\s*소속)/.test(workContext)||/[가-힣A-Za-z○□△◇· ]{2,60}(?:에서|에\s*소속)\s*$/.test(workContext)||/(?:공사)?현장\s*근무를?\s*시작/.test(match[0]));const stableRoleStart=claimantStart&&(new RegExp(`${occupationEnding}\\s*으?로`,'i').test(workContext)||/[가-힣]{2,30}(?:원|기사|공|직)\s*으?로/.test(workContext));
      const explicitEndBeforeWork=/(?:19|20)\d{2}[^\n]{0,50}?까지/.test(workContext)||/(?:퇴사|퇴직|근로관계\s*종료|고용관계\s*종료)/.test(workContext);const explicitEndAfterWork=/(?:19|20)\d{2}[^\n]{0,80}?(?:퇴사|퇴직|근로관계\s*종료|고용관계\s*종료)/.test(afterNarrativeLine);const explicitDurationAfterStart=new RegExp(`${durationPattern}\\s*(?:이상|넘게|정도|가량)?\\s*(?:동안|간)?[^\\n]{0,180}?(?:근무|재직|종사|업무|작업)`,'i').test(`${match[0]}${afterNarrativeLine}`);
      if(thirdPartyStart||contradictoryClosure||nonEmploymentStart||rejectedEmploymentStart||explicitEndBeforeWork||explicitEndAfterWork||(temporaryNarrativeStart&&!stableWorkplaceStart&&!stableRoleStart)||['medical','law','references'].includes(section.key))continue;
      const immediateEvent=archiveEventDateInText(afterNarrativeLine,start.date)??archiveMonthEventDateInText(afterNarrativeLine,start.date);const localEvent=archiveEventDateInText(afterNarrative,start.date);const crossEvents=searchable.filter(candidate=>!['applicant_argument','medical','law','references'].includes(candidate.key)).flatMap(candidate=>{const event=archiveEventDateInText(candidate.text,start.date);return event?[{candidate,event}]:[]});const eventPriority=(key:ArchiveSectionKey)=>key==='application'?0:key==='recognized_facts'?1:key==='reasoning'?2:3;const crossEvent=crossEvents.sort((a,b)=>eventPriority(a.candidate.key)-eventPriority(b.candidate.key)||a.event.date.localeCompare(b.event.date))[0];const officialDeath=officialDeathAfter(start.date);const eventOption=immediateEvent??crossEvent?.event??localEvent??officialDeath?.event??null;
      const eventDate=eventOption?.date??null;if(!statedRange&&explicitDurationAfterStart)continue;const endDate=statedRange?.endDate??eventDate??context.decidedOn;if(!endDate)continue;
      const duration=statedRange?.duration??durationBetweenArchiveDates(start.date,endDate);if(!duration||duration.months>720)continue;const durationMonths=duration.months;
      const evidence=evidenceAt(section,match.index??0,match[0].length);
      const eventEvidence=immediateEvent?evidenceAt(section,afterNarrativeStart+immediateEvent.index,immediateEvent.length):crossEvent?evidenceAt(crossEvent.candidate,crossEvent.event.index,crossEvent.event.length):localEvent?evidenceAt(section,afterNarrativeStart+localEvent.index,localEvent.length):officialDeath?.evidence??null;
      const approximateStartWarning=start.approximateYear?'원문 시작일이 연도 단위라 해당 연도 1월 1일로 환산했습니다.':start.approximateMonth?'원문 시작일이 연월 단위라 해당 월 1일로 환산했습니다.':null;
      const approximateStartPrefix=start.approximateYear?'원문 시작일이 연도 단위라 해당 연도 1월 1일로 환산했고, ':start.approximateMonth?'원문 시작일이 연월 단위라 해당 월 1일로 환산했고, ':'';
      const warning=statedRange?(statedRange.approximate?'원문 시작일 또는 종료일이 월 단위라 해당 월을 포함해 근무기간을 계산했습니다.':undefined):eventDate?(approximateStartWarning??undefined):`${approximateStartPrefix}종료일자가 없어 판정·결정일을 근무기간의 종료 기준으로 사용했습니다.`;
      const totalCareerStart=/(?:여러|다수)(?:의)?\s*(?:회사|사업장|업체|현장)/.test(workContext)||/(?:업무|작업|직종)[^\n]{0,80}$/.test(workContext)&&/^하기\s*시작/.test(afterNarrative);
      const claimOnly=['claim','application','applicant_argument'].includes(section.key);durations.push({duration,kind:totalCareerStart?'total_employment':'current_employment',confidence:claimOnly?'low':statedRange?'high':'medium',priority:claimOnly?48:totalCareerStart?128:statedRange?144:eventDate?106:68,evidence,...(eventEvidence&&!statedRange?{relatedEvidence:[eventEvidence]}:{}),...(warning?{warning}:{}),...(start.approximateYear?{searchEligible:false}:{})});
      employmentHistory.push({startDate:start.date,endDate,durationMonths,description:statedRange?'원문에 명시된 종료일까지의 재직기간':eventDate?'근무 시작일부터 재해·발병일까지 확인된 재직기간':'근무 시작일부터 판정·결정일까지 확인된 재직기간',evidence});
      const explicitNarrativeRole=new RegExp(`([가-힣A-Za-z· ]{1,50}?${occupationEnding})\\s*으?로서(?:의)?\\s*(?:업무|작업)`,'i').exec(match[0])?.[1];const occupation=cleanOccupation(explicitNarrativeRole??String(match[2]??'').replace(/(?:으)?로\s*$/,''));if(occupation&&plausibleOccupation(occupation,Boolean(explicitNarrativeRole)))occupations.push({value:occupation,confidence:'medium',priority:96,evidence});
    }
    const roleAfterDuration=new RegExp(`(?:${durationPattern})\\s*(?:정도|가량)?\\s*(?:동안|간)\\s*([가-힣A-Za-z·,/ ]{2,70}?${occupationEnding})\\s*으?로\\s*(?:근무|재직|종사)`,'gi');
    for(const match of section.text.matchAll(roleAfterDuration)){if(thirdPartyOwnsAt(section.text,match.index??0))continue;const occupation=cleanOccupation(match[1]??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:'high',priority:117,evidence:evidenceAt(section,match.index??0,match[0].length)});}
    const occupationalActivityDuration=new RegExp(`(${durationPattern})[ \\t]*(?:정도|가량)?[ \\t]*(?:동안|간)[ \\t]*([^\\n]{2,70}?(?:운전|조립|용접|도장|채탄|굴진|정비|배달|배송|청소|미화))\\s*(?:을|를)\\s*(?:수행|담당)(?:하|해|했|한|함|하였|하였다|한 것으로)?`,'gi');
    for(const match of section.text.matchAll(occupationalActivityDuration)){
      if(thirdPartyOwnsAt(section.text,match.index??0))continue;const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);
      durations.push({duration,kind:'stated',confidence:'medium',priority:106,evidence,searchEligible:true});
      const occupation=cleanOccupation(match[2]??'');if(occupation&&plausibleOccupation(occupation))occupations.push({value:occupation,confidence:'high',priority:88,evidence});
    }
    const statedCareerDuration=new RegExp(`(?:업무력|작업\\s*경력|근무\\s*경력|근무경력|근로관계|(?:근무|재직|종사)한\\s*(?:기간(?:만도)?|지)?|일한\\s*기간(?:만도)?|(?:근무|업무)(?:를|을)?\\s*수행한\\s*지|(?:책임직|직무|보직)\\s*수행\\s*기간)\\s*(?:은|는|이|가|도)?\\s*[:：]?\\s*(${durationPattern})`,'gi');
    for(const match of section.text.matchAll(statedCareerDuration)){
      const duration=normalizeArchiveDuration(match[1]);if(!duration||thirdPartyOwnsAt(section.text,match.index??0)||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;const aroundCareer=section.text.slice(Math.max(0,(match.index??0)-100),(match.index??0)+match[0].length+100);
      const careerBefore=section.text.slice(Math.max(0,(match.index??0)-90),match.index??0);const careerAfter=section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+90);const careerSpeaker=section.text.slice(Math.max(0,(match.index??0)-320),match.index??0);
      const thirdPartyCareer=/(?:팀에는|부서에는|직원|차장|과장|대리|동료|근로자|작업자|숙련공)[^\n]{0,55}$/.test(careerBefore)&&/^\s*이상의?\s*(?:차장|과장|대리|주임|사원|직원|동료|근로자|작업자|숙련공)/.test(careerAfter);
      const thirdPartySelfReport=/(?:소외\s*\d+|[가-힣]{2,4})(?:은|는|이|가)[^\n]{0,150}?(?:(?:증인(?:으로)?\s*(?:나와|출석))|증언|진술)[^\n]{0,100}?(?:자신|본인)의?[^\n]{0,70}$/.test(careerSpeaker);
      if(thirdPartyCareer||thirdPartySelfReport||/(?:가정|가사|기준|경우|미만인|이상인|인정하기\s*어렵|확인되지\s*않)/.test(aroundCareer))continue;
      const currentEmployment=/(?:근무|재직|종사)한\s*기간|근로관계/.test(match[0]);const claimOnly=['claim','application','applicant_argument'].includes(section.key);durations.push({duration,kind:currentEmployment?'current_employment':'total_employment',confidence:claimOnly?'low':'high',priority:claimOnly?58:currentEmployment?126:124,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    const unverifiedStatedCareer=new RegExp(`(?:근무|업무|작업)(?:를|을)?\\s*수행한\\s*지(?:는|가)?\\s*(${durationPattern})\\s*(?:정도|가량)?[^\\n]{0,180}?(?:정확히\\s*)?확인되지\\s*않`,'gi');
    for(const match of section.text.matchAll(unverifiedStatedCareer)){const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'stated',confidence:'low',priority:53,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true,primaryEligible:false,representativeEligible:false,warning:'객관적으로 확인되지 않은 당사자 측 경력 진술로 대표값과 구분해 보존했습니다.'});}
    const performedDuration=new RegExp(`(?:(?:탄광|작업장|사업장|회사|공장|부서|팀|광업소)에서[^\\n]{0,70}?(${durationPattern})\\s*(?:정도|가량)?\\s*(?:동안|간)?\\s*(?:근무|재직|종사|일)(?:하|해|했|한|함|하였|하였다|했다)|(?:업무|작업)(?:을|를)?\\s*(${durationPattern})\\s*(?:정도|가량)?\\s*(?:동안|간)?\\s*(?:수행|담당|근무|종사)(?:하|해|했|한|함|하였|하였다)?|(?:[가-힣A-Za-z· ]{0,40}?${occupationEnding})\\s*으?로\\s*(${durationPattern})\\s*(?:정도|가량)?\\s*(?:동안|간)?\\s*(?:근무|재직|종사)(?:하|해|했|한|함|하였|하였다)?)`,'gi');
    for(const match of section.text.matchAll(performedDuration)){
      const rawDuration=String(match[1]??match[2]??match[3]??'');const duration=normalizeArchiveDuration(rawDuration);if(!duration||thirdPartyOwnsAt(section.text,match.index??0)||rejectedDurationClaim(section.text,match.index??0,match[0],rawDuration))continue;const performedContext=section.text.slice(Math.max(0,(match.index??0)-120),(match.index??0)+match[0].length+100);
      if(['law','references'].includes(section.key)||/(?:발병|재해|사고)\s*(?:전|후|이전|직전)[^\n]{0,35}$|(?:고시|법령|인정\s*기준|판정\s*기준)[^\n]{0,100}$/.test(performedContext.slice(0,120)))continue;
      const claimOnly=['claim','application','applicant_argument'].includes(section.key);durations.push({duration,kind:'stated',confidence:claimOnly?'low':'medium',priority:claimOnly?56:109,evidence:evidenceAt(section,match.index??0,match[0].length)});
    }
    const narrativeDuration=new RegExp(`(${durationPattern})[ \\t]*(?:정도|가량)?[ \\t]*(?:동안|간)?[ \\t]*([^\\n]{0,160}?)(?:(?:종사|근무)(?:를\\s*)?(?:하|해|했|한|함|하였|하였다|해\\s*오|해오|한 것으로)?|일(?:을|를)?\\s*(?:하|해|했|한|함|하면서|하였다|했다)|(?:업무|작업)[^\\n]{0,50}?(?:수행|담당)(?:하|해|했|한|함|하였|하였다|해\\s*오|해오|한 것으로)?)`,'gi');
    for(const match of section.text.matchAll(narrativeDuration)){
      const duration=normalizeArchiveDuration(match[1]);if(!duration||thirdPartyOwnsAt(section.text,match.index??0)||rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;
      const contextStart=Math.max(0,(match.index??0)-45);const contextEnd=Math.min(section.text.length,(match.index??0)+match[0].length+60);const durationContext=section.text.slice(contextStart,contextEnd);
      const criteriaBefore=section.text.slice(Math.max(0,(match.index??0)-320),match.index??0);const criteriaAround=`${match[0]}${section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+220)}`;
      const regulatoryCriterion=/(?:고용노동부\s*고시|\[?별표|법령|시행령|판정\s*기준|인정\s*기준)/.test(criteriaBefore)&&/(?:이상|미만)[^\n]{0,45}(?:근무|종사|노출)[^\n]{0,200}(?:경우|기준|평가|규정|되거나)/.test(criteriaAround);
      const healthDuration=new RegExp(`${durationPattern}[^\\n]{0,35}?(?:흡연|금연|음주|투약|유병)`,'i').test(match[0]);
      const referenceBefore=section.text.slice(Math.max(0,(match.index??0)-360),match.index??0);
      const deniedClaim=/(?:주장\s*사실|주장)[^\n]{0,80}(?:인정하기에?\s*부족|받아들이기\s*어렵|배척)/.test(`${match[0]}${section.text.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+180)}`);
      const candidateLookbackBefore=section.text.slice(Math.max(0,(match.index??0)-110),match.index??0);
      const candidateLookbackAfter=section.text.slice((match.index??0)+String(match[1]??'').length,(match.index??0)+String(match[1]??'').length+120);
      const referenceThreshold=(/(?:역학\s*연구|코호트\s*연구|연구\s*결과|통계적으로|위험도가)/.test(referenceBefore)&&/(?:이상|미만)[^\n]{0,60}(?:교대\s*근무|근무|종사|노출)[^\n]{0,100}(?:위험|통계|연구|알려|경우)/.test(criteriaAround))||/^\s*(?:이상|미만)[^\n]{0,80}(?:교대\s*근무|근무|종사|노출)[^\n]{0,80}(?:영향을\s*주는\s*것으로\s*알려|위험도가\s*높)/.test(candidateLookbackAfter);
      const deniedThreshold=/^\s*(?:이상|미만)[^\n]{0,90}(?:근무한|종사한|노출된)\s*경력이?\s*(?:있다고|확인된다고)?\s*보기도?\s*어렵/.test(candidateLookbackAfter);
      const workloadLookbackCandidate=/(?:발병|재해|사고|상병|질병|신청)[^\n]{0,70}(?:전후|전|이전|직전)\s*$/.test(candidateLookbackBefore)&&/^\s*(?:간|동안|기간|내에|내의|동안의)[^\n]{0,65}(?:근무\s*내역|근무\s*상황|업무\s*시간|근무\s*시간|작업\s*시간|연장\s*근무|야간\s*근로|초과\s*근무|주당\s*평균|업무량|근무일|출근|휴무|토요일|일요일)/.test(candidateLookbackAfter);
      const medicalInterval=/(?:요양|치료|진료|통원|입원|검사)[^\n]{0,40}(?:간격|주기)?[^\n]{0,20}$/.test(candidateLookbackBefore)&&/^\s*(?:정도|가량)?\s*(?:간격|주기|동안|간)/.test(candidateLookbackAfter)||/^\s*(?:정도|가량)?\s*(?:간격|주기)[^\n]{0,45}(?:요양|치료|진료|통원|입원|검사)/.test(candidateLookbackAfter);
      if(healthDuration||medicalInterval||regulatoryCriterion||referenceThreshold||deniedClaim||deniedThreshold||workloadLookbackCandidate||/(?:다음\s*각\s*호|고용노동부령|시행령|법\s*제\d+조|규정하고|예외\s*사유|해당하지|계속되는\s*경우|그\s*근로자|같은\s*사업에서|(?:매월|매주|매년)[^\n]{0,35}(?:휴무|휴가|근무일|출근)|(?:사고일|재해일|발병일|재해\s*발생|발병)\s*(?:전|이전|직전)\s*\d{1,3}\s*개월|\d{1,3}\s*개월\s*이내\s*근무|총\s*근무일|근무한\s*사실이\s*없|건강보험\s*수진|진료\s*내역|(?:재해|사고|상병|질병)\s*(?:발생|발병)?\s*\d{1,3}\s*개월간[^\n]{0,35}(?:작업|근무|업무)\s*시간[^\n]{0,20}(?:비교|대비))/.test(durationContext))continue;
      const durationBefore=section.text.slice(Math.max(0,(match.index??0)-60),match.index??0);const durationAfter=section.text.slice((match.index??0)+String(match[1]??'').length,(match.index??0)+String(match[1]??'').length+45);
      const durationSpeaker=section.text.slice(Math.max(0,(match.index??0)-320),match.index??0);
      if(/(?:소외\s*\d+|[가-힣]{2,4})(?:은|는|이|가)[^\n]{0,150}?(?:(?:증인(?:으로)?\s*(?:나와|출석))|증언|진술)[^\n]{0,100}?(?:자신|본인)의?[^\n]{0,70}$/.test(durationSpeaker))continue;
      if(/(?:징역|금고|구류|집행유예|보호관찰|자격정지)\s*$/.test(durationBefore))continue;
      if(/^\s*(?:정도|가량)?\s*의?\s*차이가|^\s*(?:이상|미만)?[^\n]{0,30}(?:청구권|시효|행사하지|소멸)|^\s*(?:을|를)\s*제외하고/.test(durationAfter))continue;
      if(/(?:발병일|재해일|사고일|상병\s*발생일)\s*$/.test(durationBefore)&&/^\s*이내(?:의)?[^\n]{0,35}(?:주당\s*)?(?:평균\s*)?(?:업무|근무|근로)\s*시간/.test(durationAfter))continue;
      if(/^\s*(?:정도|가량)?\s*(?:간의\s*)?(?:휴식|요양|치료)이?\s*(?:필요|요구)/.test(durationAfter))continue;
      if(/^\s*(?:정도|가량)?\s*오랜\s*시간\s*(?:공사|작업|사업|프로젝트)(?:이|가|은|는)?\s*(?:진행|소요|계속)/.test(durationAfter))continue;
      if(/(?:대부분|각각|여러)\s*(?:의\s*)?사업장[^\n]{0,45}근무\s*기간[^\n]{0,20}$/.test(durationBefore)&&/^\s*(?:을|를)?\s*(?:넘지\s*않|미만|단기간)/.test(durationAfter))continue;
      if(/(?:팀에는|부서에는|직원|차장|과장|대리|동료|근로자|작업자|숙련공)[^\n]{0,55}(?:근무\s*)?경력\s*$/.test(durationBefore)&&/^\s*이상의?\s*(?:차장|과장|대리|주임|사원|직원|동료|근로자|작업자|숙련공)/.test(durationAfter))continue;
      if(/(?:퇴사|퇴직|진단|발병|사고|재해|증상|노출\s*(?:중단|종료)?)[^\n]{0,35}(?:로부터|후|이후)?\s*$/i.test(durationBefore)&&/^\s*(?:이상|정도|가량)?\s*(?:이|가)?\s*(?:지나|경과|이전|이후|전|후)/.test(durationAfter))continue;
      const claimOnly=['claim','application','applicant_argument'].includes(section.key)||/(?:원고|신청인|청구인)의?\s*주장|주장\s*요지/.test(section.heading);const evidence=evidenceAt(section,match.index??0,match[0].length);
      const directWorkContext=new RegExp(`${durationPattern}\\s*(?:이상)?\\s*(?:정도)?\\s*(?:동안|간)?\\s*(?:근무|종사|재직)(?:하였|하였다|했|한|함|해)`,'i').test(match[0])||new RegExp(`(?:근무기간|재직기간|직업력|총\\s*근무력)[^\\n]{0,40}${durationPattern}`,'i').test(durationContext);
      const sectionPriority=section.key==='reasoning'?28:section.key==='recognized_facts'?20:section.key==='other'?10:section.key==='medical'?4:0;
      const subRoleDuration=new RegExp(`(?:처음|초기|그중|그 중|일부|최근|현재에는|그 뒤|이후|장비|공정|부서|보직|직무)[^\\n]{0,45}${durationPattern}`,'i').test(durationContext);
      const partialPlacement=/입사\s*후\s*$/.test(durationBefore)&&/^\s*(?:정도|가량)?\s*(?:은|에는)(?:\s|,|$)/.test(durationAfter);
      const subjectDuration=/(?:원고|신청인|청구인|재해자|피재자|망인)(?:은|는|이|가)?\s*(?:약\s*)?$/.test(durationBefore);
      const aggregateSubjectDuration=subjectDuration&&/^\s*(?:동안|간)[^\n]{0,55}(?:(?:와|과)\s*[^\n]{0,25}|등)에서\s*(?:근무|종사)/.test(candidateLookbackAfter);
      const genericMedical=['medical','law','references'].includes(section.key)&&!directWorkContext;
      durations.push({duration,kind:'stated',confidence:claimOnly?'low':'medium',priority:claimOnly?45:genericMedical?40:partialPlacement?52:subRoleDuration?65:(directWorkContext?105:88)+sectionPriority+(aggregateSubjectDuration?1:0),evidence,searchEligible:genericMedical?false:true,...(partialPlacement?{primaryEligible:false,representativeEligible:false,warning:'입사 후 일부 장소·업무에 배치된 세부 기간으로 전체 근속 대표값과 구분합니다.'}:{})});
      const occupation=cleanOccupation(match[2]??'');if(occupation&&plausibleOccupation(occupation))occupations.push({value:occupation,confidence:claimOnly?'low':'medium',priority:claimOnly?40:70,evidence});
    }
    const confirmedMultipleActivityDurations=new RegExp(`${personalSubject}(?:는|은|이|가|의|에게)?[^\\n]{0,180}?(${durationPattern})\\s*간[^\\n]{0,130}?(?:업무|작업)[^\\n]{0,100}?(${durationPattern})\\s*간[^\\n]{0,130}?(?:업무|작업)[^\\n]{0,100}?(?:인정|확인)`,'gi');
    for(const match of section.text.matchAll(confirmedMultipleActivityDurations)){
      const combinedDurationContext=section.text.slice(match.index??0,(match.index??0)+match[0].length+45);if(/(?:인정|확인)되지|(?:업무|작업)[^\n]{0,35}(?:없|아니)/.test(combinedDurationContext))continue;
      if(/주장|진술/.test(match[0]))continue;const first=normalizeArchiveDuration(match[1]);const second=normalizeArchiveDuration(match[2]);if(!first||!second||first.months===second.months)continue;const firstOffset=match[0].indexOf(String(match[1]??''));const secondOffset=match[0].indexOf(String(match[2]??''),Math.max(0,firstOffset+String(match[1]??'').length));const firstPrefix=match[0].slice(0,Math.max(0,firstOffset));const betweenDurations=match[0].slice(Math.max(0,firstOffset+String(match[1]??'').length),Math.max(0,secondOffset));const nestedSubperiod=/(?:이|그)\s*중|그중/.test(betweenDurations);const firstAlreadyAggregate=first.months>=second.months&&(nestedSubperiod||new RegExp(`(?:총|전체|통산|합계|(?:${dateFragment}|${monthDateFragment})[^\\n]{0,50}?부터|(?:19|20)\\d{2}\\s*년?[^\\n]{0,80}?부터)`,'i').test(firstPrefix));if(firstAlreadyAggregate)continue;const totalMonths=first.months+second.months;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'total_employment',confidence:'high',priority:154,evidence,searchEligible:true,warning:'원문에서 객관적으로 인정·확인된 복수 업무기간을 합산했습니다.'});
    }
    const claimantActivityDuration=new RegExp(`(?:${personalSubject}|피감정인|감정대상자)(?:는|은|이|가|의|에게)?[^\\n]{0,260}?(${durationPattern})(?:\\s*(?:동안|간)(?:의)?|\\s*(?:이상|넘게|정도|가량)\\s+|이\\s*넘는\\s*오랜\\s*기간\\s*동안)\\s*([^\\n]{0,100}?(?:반복\\s*작업|[가-힣A-Za-z· ]{0,30}?(?:업무|작업)(?:\\s*등)?(?:를|을)?\\s*(?:(?:수행|담당)(?:해\\s*왔|해왔|하였|하였다|했|한|함)?|해\\s*왔|해왔|해\\s*온|해온|하였|하였다|하여|하면서|하신|하다|했|한)|(?:재직|근무|종사)(?:하였|하였다|하여|하면서|하다|했|한|함)|(?:컴퓨터|기계|장비|차량)[^\\n]{0,35}?(?:다뤘던|다루었던|조작했던|운전했던)|(?:분진|소음)[^\\n]{0,25}?작업(?:을|를)?\\s*(?:하였|하였다|하여|하면서|하신|하다|했|한)))`,'gi');
    for(const match of section.text.matchAll(claimantActivityDuration)){
      const durationOffset=match[0].indexOf(match[1]??'');const durationPrefix=match[0].slice(Math.max(0,durationOffset-16),durationOffset);if(/[~∼～-]\s*$/.test(durationPrefix)||/(?:확진|요양|치료|진료|검사)[^\n]{0,140}?(?:간격|주기)/.test(match[0]))continue;
      if(rejectedDurationClaim(section.text,match.index??0,match[0],String(match[1]??'')))continue;
      const extendedActivityContext=section.text.slice(match.index??0,(match.index??0)+match[0].length+500);if(/(?:주장\s*사실|주장)[^\n]{0,380}?(?:인정하기에?\s*부족|받아들이기\s*어렵|배척)|(?:근무|재직|종사|작업)[^\n]{0,150}?(?:경력|이력)[^\n]{0,120}?(?:보기|인정하기)(?:도|는)?\s*어렵/.test(extendedActivityContext))continue;
      const duration=normalizeArchiveDuration(match[1]);if(!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const claimBefore=section.text.slice(Math.max(0,(match.index??0)-260),match.index??0);const activityContext=section.text.slice(match.index??0,(match.index??0)+match[0].length+180);const deniedActivity=/(?:주장\s*사실|주장)[^\n]{0,100}?(?:인정하기에?\s*부족|받아들이기\s*어렵|배척)|(?:근무|재직|종사|작업)[^\n]{0,80}?(?:경력|이력)[^\n]{0,60}?(?:보기|인정하기)(?:도|는)?\s*어렵/.test(activityContext);const medicalRest=new RegExp(`(?:수술|치료|요양|진료|입원|퇴원)[^\\n]{0,80}${durationPattern}[^\\n]{0,50}(?:휴식|안정|치료|요양)`,'i').test(activityContext);const workloadWindow=new RegExp(`(?:발병|재해|사고|상병|질병)[^\\n]{0,40}(?:전후|전|이전|직전)\\s*${durationPattern}[^\\n]{0,80}(?:근무\\s*내역|업무\\s*시간|근무\\s*시간|초과\\s*근무|연장\\s*근무|토요일|일요일|휴무|출근)`,'i').test(activityContext);if(deniedActivity||medicalRest||workloadWindow)continue;const claimOnly=['claim','application','applicant_argument'].includes(section.key)||/(?:원고|신청인|청구인)의?\s*주장[^\n]{0,230}$/.test(claimBefore)||/(?:원고|신청인|청구인)의?\s*주장|주장\s*요지/.test(section.heading)||/(?:라고|다고)?\s*주장(?:하나|하지만|하였다|한다)|(?:이력|경력)(?:은|이)?\s*확인되지\s*않/.test(activityContext);
      const historicalSubperiod=/(?:입사|채용)\s*이전/.test(activityContext);const partialPlacement=new RegExp(`입사\\s*후\\s*${durationPattern}\\s*(?:정도|가량)?\\s*(?:은|에는)(?:\\s|,|$)`,'i').test(activityContext);durations.push({duration,kind:claimOnly?'stated':'total_employment',confidence:claimOnly?'low':'high',priority:claimOnly?62:partialPlacement?54:historicalSubperiod?112:150,evidence,searchEligible:true,...(partialPlacement?{primaryEligible:false,representativeEligible:false,warning:'입사 후 일부 장소·업무에 배치된 세부 기간으로 전체 근속 대표값과 구분합니다.'}:{})});
      const explicitRole=/(사무직|생산직|관리직)/.exec(activityContext)?.[1];const explicitTask=/([가-힣A-Za-z· ]{2,60}?(?:업무|작업))/.exec(match[2]??'')?.[1];const occupation=cleanExplicitOccupation(explicitRole??explicitTask??'');if(occupation&&plausibleOccupation(occupation,true))occupations.push({value:occupation,confidence:claimOnly?'low':'medium',priority:claimOnly?66:82,evidence});
    }
  }
  const crossSectionEventSections=searchable.filter(section=>['application','recognized_facts','reasoning'].includes(section.key));
  const fallbackCurrentPeriods=employmentHistory.filter(period=>period.endDate&&(period.description==='현재 사업장 입사일 기준'||period.description==='입사일자 기준 재직기간'));
  for(const period of fallbackCurrentPeriods){
    const options=crossSectionEventSections.flatMap((section,sectionIndex)=>{let event=archiveEventDateInText(section.text,period.startDate);if(!event){const direct=new RegExp(`(${dateFragment})[^\\n]{0,320}?(?:업무|작업)[^\\n]{0,260}?(?:다쳐|통증(?:이|을)?\\s*(?:발생|느끼)|발병|진단|쓰러|부상)`,'i').exec(section.text);const date=normalizeArchiveDate(direct?.[1]??'');if(direct&&date&&date!==period.startDate&&monthsBetween(period.startDate,date)!==null)event={date,index:direct.index,length:direct[0].length};}return event&&event.date!==period.startDate?[{section,sectionIndex,event}]:[]}).filter(option=>option.event.date<=String(period.endDate));const selected=options.sort((a,b)=>a.sectionIndex-b.sectionIndex||a.event.date.localeCompare(b.event.date))[0];if(!selected||selected.event.date===period.endDate)continue;const duration=durationBetweenArchiveDates(period.startDate,selected.event.date);if(!duration)continue;const eventEvidence=evidenceAt(selected.section,selected.event.index,selected.event.length);durations.push({duration,kind:'current_employment',confidence:'high',priority:153,evidence:period.evidence,relatedEvidence:[eventEvidence],searchEligible:true});employmentHistory.push({startDate:period.startDate,endDate:selected.event.date,durationMonths:duration.months,description:'입사일부터 다른 원문 구간의 재해·발병일까지 확인된 근무기간',evidence:period.evidence});
  }
  const confirmedCurrentStarts=[
    new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,280}?(?:(?:상기|해당|동|현|현재)\\s*)?(?:소속\\s*)?사업장(?:에서|에는|에)?[^\\n]{0,100}?(${dateFragment})(?:(?!${dateFragment})[^\\n]){0,70}?입사`,'gi'),
    new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,280}?(${dateFragment})(?:(?!${dateFragment})[^\\n]){0,100}?(?:(?:상기|해당|동|현|현재)\\s*)?(?:소속\\s*)?사업장(?:에서|에는|에)?(?:(?!${dateFragment})[^\\n]){0,70}?입사`,'gi'),
  ];
  for(const section of crossSectionEventSections){
    if(['claim','applicant_argument'].includes(section.key))continue;
    for(const confirmedCurrentStart of confirmedCurrentStarts)for(const match of section.text.matchAll(confirmedCurrentStart)){
      if(section.key==='application'&&!/(?:재해|사고|상병|질병)(?:일|일자)?\s*기준/.test(match[0]))continue;const startDate=normalizeArchiveDate(match[1]??'');if(!startDate)continue;
      const matchEnd=(match.index??0)+match[0].length;const local=section.text.slice(match.index??0,matchEnd+420);const afterEntry=section.text.slice(matchEnd,matchEnd+1800);const labeledEvent=new RegExp(`(?:재해일|사고일|발병일|진단일)(?:자)?\\s*\\(?\\s*(${dateFragment})`,'i').exec(afterEntry);const diagnosedEvent=new RegExp(`(${dateFragment})[^\\n]{0,160}?(?:의료기관|병원|의원)(?:에|으로)?[^\\n]{0,120}?(?:내원|진단)`,'i').exec(afterEntry);const directEventMatch=labeledEvent??diagnosedEvent;const directEventDate=normalizeArchiveDate(directEventMatch?.[1]??'');const directEvent=directEventMatch&&directEventDate&&directEventDate!==startDate&&monthsBetween(startDate,directEventDate)!==null?{date:directEventDate,index:directEventMatch.index,length:directEventMatch[0].length}:null;const localEvent=directEvent??archiveEventDateInText(afterEntry,startDate);const localEventContext=localEvent?afterEntry.slice(Math.max(0,localEvent.index-80),localEvent.index+localEvent.length+100):'';const validLocalEvent=localEvent&&!/(?:[~∼～-]\s*(?:진단|확진|재해|사고|발병)일까지|부터[^\n]{0,180}?(?:진단|확진|재해|사고|발병)일까지)/.test(localEventContext)?{candidate:section,sectionIndex:0,event:{...localEvent,index:matchEnd+localEvent.index}}:null;
      const preferredEventSections=searchable.filter(candidate=>['application','applicant_argument'].includes(candidate.key));const preferredOptions=preferredEventSections.flatMap((candidate,sectionIndex)=>{const event=archiveEventDateInText(candidate.text,startDate);return event&&event.date!==startDate?[{candidate,sectionIndex,event}]:[];});const fallbackOptions=crossSectionEventSections.flatMap((candidate,sectionIndex)=>{const event=archiveEventDateInText(candidate.text,startDate);return event&&event.date!==startDate?[{candidate,sectionIndex,event}]:[];});
      const selected=validLocalEvent??preferredOptions.sort((a,b)=>a.sectionIndex-b.sectionIndex||a.event.date.localeCompare(b.event.date))[0]??fallbackOptions.sort((a,b)=>a.sectionIndex-b.sectionIndex||a.event.date.localeCompare(b.event.date))[0]??null;
      const statedMatch=new RegExp(`입사(?:하여|해|한)?(?!\\s*(?:이전|전))(?:(?!입사\\s*(?:이전|전))[^\\n]){0,50}?(${durationPattern})\\s*(?:동안|간)?\\s*([가-힣A-Za-z0-9·,/ ()]{1,80}?(?:업무|작업))(?:를|을)?\\s*(?:수행|담당)`,'i').exec(local);const statedDuration=normalizeArchiveDuration(statedMatch?.[1]);const duration=statedDuration??(selected?durationBetweenArchiveDates(startDate,selected.event.date):null);if(!duration||duration.months>960)continue;
      const evidence=evidenceAt(section,match.index??0,Math.max(match[0].length,statedMatch?.[0].length??0));const relatedEvidence=selected?[evidenceAt(selected.candidate,selected.event.index,selected.event.length)]:[];
      const duplicate=durations.find(candidate=>candidate.kind==='current_employment'&&candidate.duration.months===duration.months&&candidate.evidence.quote===evidence.quote);if(duplicate){duplicate.priority=Math.max(duplicate.priority,174);duplicate.confidence='high';duplicate.searchEligible=true;duplicate.relatedEvidence=[...new Map([...(duplicate.relatedEvidence??[]),...relatedEvidence].map(item=>[`${item.heading}:${item.quote}`,item])).values()];}else durations.push({duration,kind:'current_employment',confidence:'high',priority:174,evidence,...(relatedEvidence.length?{relatedEvidence}:{}),searchEligible:true});
      if(selected&&!employmentHistory.some(period=>period.startDate===startDate&&period.endDate===selected.event.date))employmentHistory.push({startDate,endDate:selected.event.date,durationMonths:duration.months,description:'확인된 현 사업장 입사일부터 재해·발병일까지의 근무기간',evidence});
      const roleSource=String(statedMatch?.[2]??'').replace(new RegExp(`^(?:${durationPattern})\\s*(?:동안|간)?\\s*`,'i'),'');const roleMatch=/입사(?:하여|해|한)?(?!\s*(?:이전|전))(?:(?!입사\s*(?:이전|전))[^\n]){0,100}?([가-힣A-Za-z0-9·,/ ()]{2,80}?(?:업무|작업))(?:를|을)?\s*(?:수행|담당)/i.exec(local);const namedRole=new RegExp(`입사(?:하여|해|한)?(?!\\s*(?:이전|전))(?:(?!입사\\s*(?:이전|전))[^\\n]){0,120}?([가-힣A-Za-z0-9·,/ ()]{1,60}?${occupationEnding})\\s*으?로\\s*(?:근무|재직|종사)`,'i').exec(local);const occupation=cleanExplicitOccupation(roleSource||roleMatch?.[1]||namedRole?.[1]||'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:136,evidence,tenureMonths:duration.months});
    }
  }
  const directCurrentEntryEvent=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,280}?(?:(?:상기|해당|동|현|현재|소속)\\s*)+사업장(?:에서|에는|에)?[^\\n]{0,120}?(${dateFragment})[^\\n]{0,80}?입사[^\\n]{0,220}?(?:재해일|사고일|발병일|진단일)(?:자)?\\s*\\(?\\s*(${dateFragment})\\s*\\)?[^\\n]{0,180}?(?:까지|근무|재직|종사)`,'gi');
  const directCurrentEntryDuration=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,280}?(?:(?:상기|해당|동|현|현재|소속)\\s*)+사업장(?:에서|에는|에)?[^\\n]{0,120}?(${dateFragment})[^\\n]{0,80}?입사(?:하여|해|한)?(?!\\s*(?:이전|전))(?:(?!입사\\s*(?:이전|전))[^\\n]){0,60}?(${durationPattern})\\s*(?:동안|간)?\\s*([가-힣A-Za-z0-9·,/ ()]{1,80}?(?:업무|작업))(?:를|을)?\\s*(?:수행|담당)`,'gi');
  for(const section of crossSectionEventSections){
    if(['claim','application','applicant_argument'].includes(section.key))continue;
    for(const match of section.text.matchAll(directCurrentEntryEvent)){const startDate=normalizeArchiveDate(match[1]??'');const endDate=normalizeArchiveDate(match[2]??'');const duration=startDate&&endDate?durationBetweenArchiveDates(startDate,endDate):null;if(!startDate||!endDate||!duration||duration.months>960)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);const eventOffset=(match.index??0)+Math.max(0,match[0].lastIndexOf(match[2]??''));const relatedEvidence=[evidenceAt(section,eventOffset,String(match[2]??'').length)];durations.push({duration,kind:'current_employment',confidence:'high',priority:176,evidence,relatedEvidence,searchEligible:true});if(!employmentHistory.some(period=>period.startDate===startDate&&period.endDate===endDate))employmentHistory.push({startDate,endDate,durationMonths:duration.months,description:'현 사업장 입사일부터 명시된 사건일까지의 근무기간',evidence});}
    for(const match of section.text.matchAll(directCurrentEntryDuration)){const startDate=normalizeArchiveDate(match[1]??'');const duration=normalizeArchiveDuration(match[2]);if(!startDate||!duration)continue;const evidence=evidenceAt(section,match.index??0,match[0].length);durations.push({duration,kind:'current_employment',confidence:'high',priority:176,evidence,searchEligible:true});const occupation=cleanExplicitOccupation(match[3]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:136,evidence,tenureMonths:duration.months});}
  }
  const confirmedCurrentDurationAfterLabel=new RegExp(`(${durationPattern})[^\\n]{0,40}?(?:의\\s*)?(?:현재|현)\\s*(?:소속\\s*)?사업장(?:\\([^)]{0,100}\\))?[^\\n]{0,50}?(?:직력|근무\\s*이력|근무\\s*경력)(?:이|은|는)?\\s*(?:확인|파악)(?:되|하|됨|함)`,'gi');
  const confirmedEntryExitRole=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,260}?(?:(?:상기|해당|동|현|현재|소속)\\s*)+사업장(?:에서|에는|에)?[^\\n]{0,120}?${dateFragment}[^\\n]{0,80}?입사[^\\n]{0,180}?${dateFragment}[^\\n]{0,50}?(?:퇴사|퇴직)일까지[^\\n]{0,100}?([가-힣A-Za-z0-9·,/ ()]{2,80}?${occupationEnding})\\s*으?로`,'gi');
  for(const section of crossSectionEventSections){
    if(['claim','application','applicant_argument'].includes(section.key))continue;
    for(const match of section.text.matchAll(confirmedCurrentDurationAfterLabel)){const duration=normalizeArchiveDuration(match[1]);if(duration)durations.push({duration,kind:'current_employment',confidence:'high',priority:165,evidence:evidenceAt(section,match.index??0,match[0].length),searchEligible:true});}
    for(const match of section.text.matchAll(confirmedEntryExitRole)){const occupation=cleanExplicitOccupation(match[1]??'');if(occupation)occupations.push({value:occupation,confidence:'high',priority:137,evidence:evidenceAt(section,match.index??0,match[0].length)});}
  }
  const confirmedSequentialCurrentDuties=new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?${dateFragment}[^\\n]{0,80}?입사[^\\n]{0,180}?${dateFragment}\\s*(?:~|∼|～|부터)\\s*${dateFragment}[^\\n]{0,80}?([가-힣A-Za-z0-9·,/ ()]{2,80}?업무)(?:를|을)?[^\\n]{0,100}?${dateFragment}\\s*부터[^\\n]{0,80}?(?:진단|확진|재해|사고|발병)일까지[^\\n]{0,80}?([가-힣A-Za-z0-9·,/ ()]{2,80}?업무)(?:를|을)?\\s*(?:수행|담당)`,'gi');
  for(const section of crossSectionEventSections)for(const match of section.text.matchAll(confirmedSequentialCurrentDuties)){if(['claim','application','applicant_argument'].includes(section.key))continue;const first=cleanExplicitOccupation(match[1]??'');const second=cleanExplicitOccupation(match[2]??'');const occupation=[first,second].filter((value):value is string=>Boolean(value)).join('·');if(occupation)occupations.push({value:occupation,confidence:'high',priority:138,evidence:evidenceAt(section,match.index??0,match[0].length)});}
  if(explicitVictimDurationTexts.size)for(let index=durations.length-1;index>=0;index--){const candidate=durations[index]!;if(candidate.kind==='current_employment'&&!explicitVictimDurationTexts.has(candidate.duration.text))durations.splice(index,1);}
  if(survivorClaimantDocument){for(let index=occupations.length-1;index>=0;index--)if(/원고(?:는|은|이|가)?[^\n]{0,260}?(?:운영|소득\s*활동|매수|수령)/.test(occupations[index]!.evidence.quote)&&!/(?:망인|고인|망\s*소외)/.test(occupations[index]!.evidence.quote))occupations.splice(index,1);for(let index=durations.length-1;index>=0;index--)if(/원고(?:는|은|이|가)?[^\n]{0,260}?(?:운영|소득\s*활동|매수|수령)/.test(durations[index]!.evidence.quote)&&!/(?:망인|고인|망\s*소외)/.test(durations[index]!.evidence.quote))durations.splice(index,1);}
  if(nonWorkerAdministrationDocument){occupations.length=0;durations.length=0;employmentHistory.length=0;}
  for(let index=occupations.length-1;index>=0;index--){const candidate=occupations[index]!;const ownerIndex=candidate.evidence.quote.indexOf(candidate.value);const clearlyDifferentWorker=/(?:원고|신청인|청구인|피재자|재해자)\s*소속\s*직원이었던\s*소외\s*\d+|소외\s*\d+(?:는|은|이|가)[^\n]{0,220}?(?:피재자|재해자|원고\s*소속\s*근로자)[^\n]{0,160}?(?:관리|감독)/.test(candidate.evidence.quote);const numberedWitnessStatement=/소외\s*\d+(?:는|은|이|가)[^\n]{0,700}?(?:라고|고)\s*진술/.test(candidate.evidence.quote);const medicalVisitFragment=/(?:병원|의원|의료기관)/.test(candidate.value)&&/\(\s*\d{1,4}\s*일\s*\)/.test(candidate.evidence.quote)&&/["'‘“「『][^"'’”」』\n]{2,160}["'’”」』]/.test(candidate.evidence.quote)&&!/(?:입사|채용|근무|재직|종사|담당\s*업무|직종)/.test(candidate.evidence.quote);const proceduralLawsuitNarrative=/(?:피고를?\s*상대로|(?:취소|무효)를?\s*구하는\s*소)[^\n]{0,800}?(?:입사|근무|재직|종사)[^\n]{0,500}?주장|(?:입사|근무|재직|종사)[^\n]{0,500}?주장[^\n]{0,500}?(?:취소|무효)를?\s*구하는\s*소/.test(candidate.evidence.quote);if(medicalVisitFragment||proceduralLawsuitNarrative||ownerIndex>=0&&(explicitThirdPartyEvidence(candidate.evidence.quote,ownerIndex)||clearlyDifferentWorker||numberedWitnessStatement))occupations.splice(index,1);}
  for(let index=occupations.length-1;index>=0;index--){const candidate=occupations[index]!;const promotionRankOnly=/^(?:사원|대리|과장|차장|부장)$/.test(candidate.value)&&/(?:승진|강등)/.test(candidate.evidence.quote)&&!/(?:담당\s*업무|직종\s*[:：]|업무(?:를|을)?\s*(?:수행|담당))/.test(candidate.evidence.quote);if(promotionRankOnly)occupations.splice(index,1);}
  const occupationRank=(candidate:OccupationCandidate)=>candidate.priority-(/^(?:생산직|상용직|일용직|정규직|계약직|관리직)$/.test(candidate.value)?candidate.priority>=125?15:60:/^(?:사원|대리|과장|차장|부장)$/.test(candidate.value)?40:0);
  occupations.sort((a,b)=>occupationRank(b)-occupationRank(a));
  const addUnionDuration=(periods:ArchiveEmploymentPeriod[],priority:number,warning:string)=>{
    const intervals=periods.filter(period=>period.endDate).map(period=>({start:new Date(`${period.startDate}T00:00:00Z`).getTime(),end:new Date(`${period.endDate}T00:00:00Z`).getTime(),evidence:period.evidence})).sort((a,b)=>a.start-b.start);
    const merged:Array<{start:number;end:number}>=[];for(const interval of intervals){const last=merged.at(-1);if(last&&interval.start<=last.end)last.end=Math.max(last.end,interval.end);else merged.push({start:interval.start,end:interval.end});}
    const totalDays=merged.reduce((sum,interval)=>sum+Math.max(0,(interval.end-interval.start)/86_400_000),0);const totalMonths=Math.floor(totalDays/30.4375);
    if(totalMonths>0){const relatedEvidence=intervals.map(interval=>interval.evidence);durations.push({duration:{text:formatArchiveMonths(totalMonths),months:totalMonths},kind:'total_employment',confidence:'medium',priority,evidence:relatedEvidence[0]!,relatedEvidence,warning});return true;}
    return false;
  };
  const sameWorkPeriods=employmentHistory.filter(period=>/동일\s*업무|같은\s*업무|동종\s*업무|현\s*사업장과\s*같/.test(period.description??'')&&period.endDate);
  const currentPeriods=employmentHistory.filter(period=>period.description==='현재 사업장 입사일 기준'&&period.endDate);
  const usedExplicitSameWork=sameWorkPeriods.length>0&&currentPeriods.length>0&&addUnionDuration([...sameWorkPeriods,...currentPeriods],108,'원문에서 동일업무로 표시된 복수 근무이력을 중복 기간을 제거해 합산했습니다.');
  if(!usedExplicitSameWork){
    const roots=['운전','택배','배송','조리','용접','정비','조립','청소','미화','간호','요양','시설관리','유지보수','전기','도장','굴착','채탄','측량','재배','포장'];
    const primaryOccupation=occupations[0]?.value??'';let root=roots.find(value=>primaryOccupation.includes(value));
    if(!root)root=roots.find(value=>employmentHistory.filter(period=>String(period.description??'').includes(value)).length>=2);
    if(root){const related=employmentHistory.filter(period=>period.endDate&&String(period.description??'').includes(root!));if(related.length>=2)addUnionDuration(related,104,`원문 근무이력 중 '${root}' 관련 기간을 중복 없이 합산했습니다.`);}
  }
  const durationPrecision=(candidate:DurationCandidate)=>(/(?:약|정도|가량)/.test(candidate.evidence.quote)?-2:0)+(/(?:\d+\s*년\s*\d+\s*(?:개월|월)|\d+\s*(?:개월|일))/.test(candidate.duration.text)?1:0);
  const rejectedClaimMonths:number[]=[];
  for(const section of searchable){
    for(const rejection of section.text.matchAll(/주장(?:하였으나|했으나|하나|하지만)[^\n.!?]{0,520}?(?:받아들이기\s*어렵|인정하기에?\s*(?:어렵|부족)|인정할[^\n.!?]{0,120}?(?:자료|증거)[^\n.!?]{0,50}?(?:없|부족)|확인되지\s*않|배척)/g)){
      const claimIndex=rejection.index??0;const before=section.text.slice(Math.max(0,claimIndex-320),claimIndex);const clauseStart=Math.max(before.lastIndexOf('\n'),before.lastIndexOf('.'),before.lastIndexOf('('));const claimClause=before.slice(clauseStart+1);const stated=[...claimClause.matchAll(new RegExp(durationPattern,'gi'))].at(-1);const rejected=normalizeArchiveDuration(stated?.[0]);if(rejected)rejectedClaimMonths.push(rejected.months);
    }
    for(const match of section.text.matchAll(new RegExp(`(${durationPattern})[^\\n]{0,180}?(?:근무|재직|종사|작업)[^\\n]{0,80}?주장하나[^\\n]{0,260}?(?:고용보험|객관적\\s*(?:자료|기록)|근거\\s*자료)[^\\n]{0,180}?(?:확인|인정)`,'gi'))){const rejected=normalizeArchiveDuration(match[1]);if(rejected)rejectedClaimMonths.push(rejected.months);}
  }
  const candidateFromClaimantArgument=(candidate:DurationCandidate)=>{
    if(['claim','application','applicant_argument'].includes(candidate.evidence.section))return true;
    return searchable.some(section=>{
      if(section.key!==candidate.evidence.section||section.heading!==candidate.evidence.heading)return false;
      let offset=section.text.indexOf(candidate.evidence.quote);while(offset>=0){const durationOffset=candidate.evidence.quote.indexOf(candidate.duration.text);const candidateIndex=offset+(durationOffset>=0?durationOffset:0);if(claimantArgumentAt(section,candidateIndex))return true;offset=section.text.indexOf(candidate.evidence.quote,offset+1);}
      return false;
    });
  };
  const elapsedAfterWorkCandidate=(candidate:DurationCandidate)=>{
    const escapedDuration=candidate.duration.text.split(/\s+/).map(part=>part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s*');
    const afterWorkEnd=new RegExp(`(?:노출|업무|작업|근무|재직|종사|퇴사|퇴직)(?:일)?\\s*(?:중단|종료)?(?:한|된)?\\s*(?:이후|후|로부터)\\s*(?:약\\s*)?${escapedDuration}\\s*(?:(?:이상|가량|정도)\\s*)?(?:(?:의|이라는)?\\s*(?:장)?시간(?:이|가)?\\s*)?(?:(?:이|가)?\\s*(?:지나|경과)|(?:이|가)?\\s*넘은\\s*(?:시점|때|상태)|만에)`);
    const sinceWorkEnd=new RegExp(`(?:(?:퇴사|퇴직)(?:한|된)?|(?:노출|업무|작업|근무|재직|종사)(?:를|을|에서)?\\s*(?:중단|종료)(?:한|된)?|(?:업무|작업|근무|재직|종사)(?:를|을|에서)?\\s*(?:그만둔|떠난|벗어난))\\s*지\\s*(?:약\\s*)?${escapedDuration}\\s*(?:(?:이상|가량|정도)\\s*)?(?:지나|경과|되었|됐)`);
    return afterWorkEnd.test(candidate.evidence.quote)||sinceWorkEnd.test(candidate.evidence.quote);
  };
  const directlyRejectedDurationCandidate=(candidate:DurationCandidate)=>{const duration=candidate.duration.text;const quote=candidate.evidence.quote.replace(/\s+/g,' ').trim();const index=quote.indexOf(duration);if(index<0)return false;const after=quote.slice(index+duration.length,index+duration.length+700);return/^[^\n]{0,120}?(?:이?라고\s*)?주장(?:하나|하지만|하였으나|했으나|한다)[^\n]{0,520}?(?:받아들이기\s*어렵|인정하기\s*어렵|인정할[^\n]{0,120}?(?:자료|증거)[^\n]{0,50}?(?:없|부족)|확인되지\s*않)/.test(after);};
  const negatedWorkDurationCandidate=(candidate:DurationCandidate)=>{
    const duration=candidate.duration.text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');
    const quote=candidate.evidence.quote.replace(/\s+/g,' ').trim();
    const occurrences=[...quote.matchAll(new RegExp(`(?:약\\s*)?${duration}\\s*(?:이상|이하|미만|초과|가량|정도|넘게)?`,'g'))];
    return occurrences.some(match=>{
      const index=(match.index??0)+match[0].length;const before=quote.slice(Math.max(0,(match.index??0)-90),match.index??0);const after=quote.slice(index,index+240);
      const deniedWorkFact=/^(?:동안|간)?\s*(?:(?:근무|재직|종사)(?:한|하였던|했던|해온)?\s*(?:사실|이력|내역|경력|것)|(?:작업|업무)(?:를|을)?\s*수행(?:한|하였던|했던|해온)?\s*(?:사실|이력|내역|경력|것))\s*(?:은|는|이|가|을|를|으로|로)?\s*(?:(?:객관적으로\s*)?(?:확인|인정|입증)(?:되지\s*않|하기\s*어렵|할\s*수\s*없)|있다고\s*보기(?:도|는)?\s*어렵)/.test(after);
      const labeledWorkDurationBefore=/(?:근무|재직|종사|작업|업무|직력|경력)(?:\s*(?:기간|연수|경력))?\s*(?:은|는|이|가|으로|로)?\s*[:：]?\s*$/.test(before);const deniedImmediately=/^(?:인지(?:는)?|으?로)?\s*(?:(?:객관적으로\s*)?(?:확인|인정|입증)(?:되지\s*않|하기\s*어렵|할\s*수\s*없)|불분명)/.test(after);
      return deniedWorkFact||labeledWorkDurationBefore&&deniedImmediately;
    });
  };
  const preEventObservationWindow=(candidate:DurationCandidate)=>{const duration=candidate.duration.text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');return new RegExp(`(?:상병|질병|발병|재해|사고)\\s*(?:발생|발병)?\\s*(?:일\\s*)?전\\s*${duration}\\s*(?:을\\s*)?전후(?:하여)?[^\\n]{0,180}?(?:근로|근무|업무|작업)\\s*(?:환경|시간|형태|내용|부담|강도|변화)`).test(candidate.evidence.quote);};
  const compensationAdministrationCandidate=(candidate:DurationCandidate)=>{const combinedQuote=[candidate.evidence,...(candidate.relatedEvidence??[])].map(item=>item.quote.replace(/\s+/g,' ').trim()).filter(Boolean).join(' ');const datedEmploymentStart=new RegExp(`(?:입사일(?:자)?|채용일(?:자)?)\\s*[:：]?\\s*${dateFragment}|${dateFragment}\\s*(?:경|자로)?\\s*(?:[^,.\\n]{1,45}에\\s*)?(?:입사|채용)`,'i').test(combinedQuote);const explicitlyLabeledEmployment=/(?:근무기간|재직기간|근속기간|작업기간|직력|직업력|근무이력|근무경력|종사기간)\s*[:：]/.test(combinedQuote);const confirmedEmploymentRange=new RegExp(`${flexibleDateFragment}\\s*(?:경\\s*)?(?:~|∼|～|부터)\\s*${flexibleDateFragment}\\s*(?:경\\s*)?까지[^\\n]{0,100}?(?:근무|재직|종사)(?:한|하였|하였다|했)?\\s*(?:이력|경력|사실)?(?:은|이|가)?\\s*(?:확인|인정)`,'i').test(combinedQuote);return/(?:평균\s*임금|통상\s*임금\s*변동|최고\s*보상|최고\s*보장\s*기준|장해\s*급여액|기지급\s*급여액|급여액\s*정산|추가\s*(?:지급|징수)|보험급여\s*차액)/.test(combinedQuote)&&/(?:산정|계산|결정|적용|정산|징수)/.test(combinedQuote)&&!datedEmploymentStart&&!explicitlyLabeledEmployment&&!confirmedEmploymentRange;};
  const nonEmploymentDurationCandidate=(candidate:DurationCandidate)=>{
    const duration=candidate.duration.text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');
    const quote=candidate.evidence.quote.replace(/\s+/g,' ').trim();
    const sourceQuotes=[candidate.evidence,...(candidate.relatedEvidence??[])].map(item=>item.quote.replace(/\s+/g,' ').trim()).filter(Boolean);
    const leave=new RegExp(`(?:산전후|출산전후|육아)\\s*(?:휴가|휴직)(?:\\s*기간)?[^\\n]{0,60}?${duration}|${duration}[^\\n]{0,60}?(?:산전후|출산전후|육아)\\s*(?:휴가|휴직)(?:\\s*기간)?`).test(quote);
    const treatmentRange=[...quote.matchAll(new RegExp(`(${flexibleDateFragment})\\s*(?:경\\s*)?(?:부터|~|∼|～|-)\\s*(${flexibleDateFragment})\\s*(?:경\\s*)?(?:까지)?`,'gi'))].some(match=>{const range=normalizedWorkRange(match[1]??'',match[2]??'');if(!range||range.duration.months!==candidate.duration.months)return false;const local=quote.slice(Math.max(0,(match.index??0)-45),Math.min(quote.length,(match.index??0)+match[0].length+30));return/(?:입원|통원|치료(?!사)|진료(?!원장)|요양(?!병원|보호사|급여)|가료)/.test(local);});
    const treatmentDuration=new RegExp(`(?:(?:입원|통원)(?:\\s*치료)?(?:를|하여|하고)?|(?:치료|진료|요양|가료)\\s*(?:기간|일수)(?:은|는|이|가)?)\\s*[^\\n.]{0,15}?${duration}(?:\\s*(?:동안|간))?|${duration}(?:\\s*(?:정도|가량))?(?:의|\\s*(?:동안|간))?[^\\n.]{0,15}?(?:입원|통원|치료(?!사)|진료(?!원장)|요양(?!병원|보호사|급여)|가료)`,'i').test(quote)||treatmentRange;
    const smokingDuration=new RegExp(`(?:흡연|담배)(?:\\s*(?:기간|경력))?[^\\n]{0,20}?${duration}|${duration}(?:\\s*(?:정도|가량))?(?:\\s*(?:동안|간))?[^\\n]{0,20}?(?:흡연|담배)`,'i').test(quote);
    const postExposureElapsed=new RegExp(`(?:소음|분진|유해요인)?\\s*노출\\s*(?:중단|종료)\\s*기간[^\\n]{0,50}?${duration}`,'i').test(quote);
    const unemploymentBenefit=new RegExp(`(?:실업급여|구직급여)[^\\n]{0,80}?(?:지급)?\\s*일수[^\\n]{0,30}?${duration}`,'i').test(quote);
    const workloadLookback=/(?:사망|발병|재해|사고|상병)하기?\s*전\s*\([^)]{0,100}?부터\s*기산/.test(quote);
    const workloadRecordWindow=new RegExp(`(?:사망|발병|재해|사고|상병)(?:하기)?\\s*전[^\\n]{0,100}?${duration}\\s*(?:동안|간)?\\s*(?:의\\s*)?(?:근무\\s*(?:기록|내역)|업무\\s*(?:시간|내역)|작업환경)`,'i').test(quote);
    const legalQualification=new RegExp(`(?:임용|교수|강사|자격|자격기준)[^\\n]{0,180}?(?:연구|교육)\\s*경력[^\\n]{0,80}?${duration}|(?:연구|교육)\\s*경력[^\\n]{0,80}?${duration}[^\\n]{0,180}?(?:임용|교수|강사|자격|자격기준)`,'i').test(quote);
    const rangeIndex=quote.search(new RegExp(flexibleDateFragment,'i'));
    const businessOwner=rangeIndex>=0&&/(?:사업주|대표자?|재무이사)(?:는|은|이|가)/.test(quote)&&explicitThirdPartyEvidence(quote,rangeIndex);
    const numberedWitness=/(?:근무|재직|종사)한\s*소외\s*\d+(?:은|는|이|가)[^\n]{0,180}?(?:법정에\s*출석|진술|본인이\s*근무)/.test(quote);
    const numberedWitnessStatement=/소외\s*\d+(?:는|은|이|가)[^\n]{0,700}?(?:라고|고)\s*진술/.test(quote);
    const numberedSubject=/소외\s*(\d+)(?:는|은|이|가)/.exec(quote)?.[1];
    const clearlyDifferentNumberedWorker=Boolean(numberedSubject&&searchable.some(section=>new RegExp(`(?:원고|신청인|청구인|피재자|재해자)\\s*소속\\s*직원이었던\\s*소외\\s*${numberedSubject}|소외\\s*${numberedSubject}(?:는|은|이|가)[^\\n]{0,260}?(?:피재자|재해자|원고\\s*소속\\s*근로자)[^\\n]{0,180}?(?:관리|감독)`).test(section.text)));
    const projectExecution=/(?:공사|용역)(?:를|을)?[^\n]{0,100}?(?:도급|수급)받[^\n]{0,260}?(?:설치|이전|시공|작업)(?:을|를)?\s*(?:시행|진행|완료)/.test(quote);
    const expresslyRestedWithoutWork=/(?:자택|집)에서\s*(?:휴식|휴무)[^\n]{0,180}?(?:(?:근로를?\s*제공한\s*적이\s*없)|(?:근무|근로|업무|작업)(?:를|을)?\s*하지\s*않|아무런\s*일을\s*하지\s*아니)/.test(quote);
    const medicalOnlyAggregate=Boolean(candidate.componentMonths?.length)&&sourceQuotes.length>0&&sourceQuotes.every(item=>/(?:입원|통원|치료(?!사)|진료(?!원장)|요양(?!병원|보호사|급여)|가료)(?:를|을)?\s*(?:받|하)|(?:입원|통원|치료|진료)\s*기간/.test(item)&&!/(?:입사|채용|근무|재직|종사|업무|작업)(?:를|을)?\s*(?:수행|담당|하|했)/.test(item));
    return leave||treatmentDuration||smokingDuration||postExposureElapsed||unemploymentBenefit||workloadLookback||workloadRecordWindow||legalQualification||businessOwner||numberedWitness||numberedWitnessStatement||clearlyDifferentNumberedWorker||projectExecution||expresslyRestedWithoutWork||medicalOnlyAggregate;
  };
  const rejectedDurationCandidate=(candidate:DurationCandidate)=>candidate.authoritative?false:elapsedAfterWorkCandidate(candidate)||directlyRejectedDurationCandidate(candidate)||negatedWorkDurationCandidate(candidate)||preEventObservationWindow(candidate)||nonEmploymentDurationCandidate(candidate)||candidateFromClaimantArgument(candidate)&&rejectedClaimMonths.includes(candidate.duration.months)||/(?:주장|생각)/.test(candidate.evidence.quote)&&rejectedClaimMonths.some(months=>Math.abs(months-candidate.duration.months)<=12);
  const explicitlyClaimedCandidate=(candidate:DurationCandidate)=>!candidate.authoritative&&/(?:재해자|신청인|청구인)(?:의)?\s*주장\s*[:：]/.test(candidate.evidence.quote);
  const durationRangeSignature=(candidate:DurationCandidate)=>{const dates=[...candidate.evidence.quote.matchAll(new RegExp(flexibleDateFragment,'gi'))].slice(0,2).map(match=>normalizeArchiveDateOrMonth(match[0])?.date??null);return dates.length===2&&dates.every(Boolean)?`${dates[0]}:${dates[1]}`:null;};
  const durationCombinedRangeSignature=(candidate:DurationCandidate)=>{const source=[candidate.evidence,...(candidate.relatedEvidence??[])].map(item=>item.quote).join('\n');const dates=[...source.matchAll(new RegExp(flexibleDateFragment,'gi'))].slice(0,2).map(match=>normalizeArchiveDateOrMonth(match[0])?.date??null);return dates.length===2&&dates.every(Boolean)?`${dates[0]}:${dates[1]}`:null;};
  const explicitlyLabeledRangeDuration=(candidate:DurationCandidate)=>{const match=new RegExp(`근무\\s*기간\\s*[:：]\\s*(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?)`,'i').exec(candidate.evidence.quote);const duration=normalizeArchiveDetailedDuration(match?.[1]);return Boolean(duration&&duration.months===candidate.duration.months);};
  const explicitlyLabeledDateRangeCandidate=(candidate:DurationCandidate)=>new RegExp(`(?:근무\\s*기간|재직\\s*기간|근속\\s*기간)\\s*[:：]\\s*(?:${flexibleDateFragment})\\s*(?:~|∼|～|부터)\\s*(?:${flexibleDateFragment})`,'i').test(candidate.evidence.quote);
  const explicitlyParenthesizedRangeDuration=(candidate:DurationCandidate)=>{const match=new RegExp(`\\(\\s*(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?|[\\d,]{1,6}\\s*일)\\s*\\)`,'i').exec(candidate.evidence.quote);const duration=normalizeArchiveDetailedDuration(match?.[1]);return Boolean(duration&&duration.months===candidate.duration.months&&durationRangeSignature(candidate));};
  const publishableDurationCandidate = (candidate: DurationCandidate) => {
    const durationLiteral=candidate.duration.text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');
    const currentLabeledEvidence = /(?:(?:현재|현)\s*(?:직장|(?:소속\s*)?사업장)|(?:소속|상기|해당|동)\s*사업장|당사\s*현장|(?:상병|재해)\s*발생\s*현장|재해\s*사업장|입사일(?:자)?\s*[:：]|(?:^|[○●]\s*)(?:근무|재직|근속|작업)\s*기간\s*[:：]|(?:입사|채용)[^\n]{0,160}?(?:발병일|진단일|재해일)까지[^\n]{0,80}?(?:근무|재직|종사)|(?:입사|채용)[^\n,]{0,160}?\d{1,3}\s*여?\s*(?:년|개월)[^\n,]{0,100}?(?:근무|재직|종사|업무를?\s*수행)|(?:원고|신청인|청구인|재해자|망인|고인)[^\n]{0,180}?(?:업무|작업)(?:를|을)?\s*(?:약\s*)?\d{1,2}\s*년(?:\s*\d{1,2}\s*(?:개월|월))?\s*(?:동안|간)[^\n]{0,60}?수행|발병일까지\s*총)/.test(
      candidate.evidence.quote,
    );
    const claimantAssertion = /(?:주장(?:이다|이지만|하지만|하나|하였|했)|주장에\s*따르면)/.test(
      candidate.evidence.quote,
    );
    const matchingStoredCandidate = (kind: ArchiveTenureKind) =>
      durations.some(
        (other) =>
          other !== candidate &&
          other.duration.months === candidate.duration.months &&
          other.evidence.quote === candidate.evidence.quote &&
          other.kind === kind,
      );
    const matchingSemanticCandidate = (kind: ArchiveTenureKind) =>
      durations.some(
        (other) =>
          other !== candidate &&
          other.primaryEligible !== false &&
          other.representativeEligible !== false &&
          other.duration.months === candidate.duration.months &&
          other.evidence.quote === candidate.evidence.quote &&
          other.kind === kind,
      );
    const contradictoryTotal =
      candidate.kind === 'total_employment' &&
      ((currentLabeledEvidence && matchingSemanticCandidate('current_employment')) ||
        (claimantAssertion && matchingSemanticCandidate('stated')));
    const redundantStated =
      candidate.kind === 'stated' &&
      !claimantAssertion &&
      (matchingSemanticCandidate('total_employment') || matchingSemanticCandidate('current_employment') || matchingStoredCandidate('prior_employment'));
    const objectiveRolePeriod = /객관적(?:인)?\s*자료로\s*(?:입증|확인)된[^\n]{0,100}?업무\s*종사\s*기간/.test(
      candidate.evidence.quote,
    );
    const matchingObjectiveTotal =
      objectiveRolePeriod &&
      durations.some(
        (other) =>
          other !== candidate &&
          other.kind === 'total_employment' &&
          other.duration.months === candidate.duration.months &&
          /객관적(?:인)?\s*자료로\s*(?:입증|확인)된[^\n]{0,100}?업무\s*종사\s*기간/.test(other.evidence.quote),
      );
    const redundantCurrentTotal =
      candidate.kind === 'current_employment' &&
      !currentLabeledEvidence &&
      (matchingStoredCandidate('total_employment') || matchingObjectiveTotal);
    const shadowedByPriorCareer =
      candidate.kind === 'current_employment' &&
      !currentLabeledEvidence &&
      matchingStoredCandidate('prior_employment');
    const explicitSourceMonths = [...candidate.evidence.quote.matchAll(new RegExp(durationPattern, 'gi'))].flatMap((match) => {
      const duration = normalizeArchiveDuration(match[0]);
      if (!duration) return [];
      const index = match.index ?? 0;
      const before = candidate.evidence.quote.slice(Math.max(0, index - 40), index);
      const after = candidate.evidence.quote.slice(index + match[0].length, index + match[0].length + 80);
      const proceduralElapsed=/(?:(?:요양|산재)[^\n]{0,60}?(?:승인|처리)|(?:승인|처리|진단서\s*준비|직인\s*날인)[^\n]{0,40}?(?:지연|소요|에만)?)[^\n]{0,40}$/.test(before)&&/^[^\n]{0,40}?(?:걸|끌|소요|지연)/.test(after);
      const annualCadence=/^\s*에\s*(?:약\s*)?\d{1,3}\s*(?:차례|회)\s*(?:실시|진행|개최)/.test(after);
      const priorCareerDuration=/(?:입사|채용)(?:하기)?\s*(?:이전|전)|(?:현\s*사업장|이\s*사건|해당|위)\s*(?:업무\s*수행\s*)?이전(?:에도)?[^\n]{0,80}$/.test(before);
      if (/(?:처음|초기|전반|후반)\s*$/.test(before) || /^\s*(?:이상|넘게)/.test(after)||proceduralElapsed||annualCadence||priorCareerDuration&&duration.months!==candidate.duration.months) return [];
      return [duration.months];
    });
    const explicitSourceDays=[...candidate.evidence.quote.matchAll(/(?<!\d)(\d{1,3})\s*일간[^\n]{0,180}?(?:근무|재직|종사|업무|작업)/g)].map(match=>Number(match[1])).filter(days=>Number.isInteger(days)&&days>0&&days<=366);
    const sourceExplicitOverrideContext = /(?:(?:입사|채용)[^\n]{0,200}?(?:년|개월|월|일)|근무\s*기간[^\n]{0,140}?(?:년|개월|월|일)|(?:19|20)\d{2}\s*년부터[^\n]{0,220}?(?:년|개월|월|일)[^\n]{0,80}?(?:근무|재직|종사|수행)|(?:19|20)\d{2}[^\n]{0,80}?(?:~|∼|～|부터)[^\n]{0,80}?(?:19|20)\d{2}[^\n]{0,45}?\(\s*(?:근무\s*기간\s*[:：]\s*)?(?:약\s*)?\d{1,2}\s*(?:년|개월|월)|업체를\s*달리|(?:외\s*)?다수(?:의)?\s*(?:건설)?\s*현장|일용직)/.test(
      candidate.evidence.quote,
    );
    const directlyStatedExactEmploymentRange=new RegExp(`(?:${flexibleDateFragment})\\s*(?:경\\s*)?(?:부터|~|∼|～)\\s*(?:${flexibleDateFragment})\\s*(?:경\\s*)?까지[^\\n]{0,140}?(?:근무|재직|종사)(?:한\\s*것으로\\s*)?(?:확인|인정)?`,'i').test(candidate.evidence.quote);
    const contradictedCalculatedDuration =
      candidate.kind === 'current_employment' &&
      explicitSourceMonths.length > 0 &&
      !explicitSourceMonths.includes(candidate.duration.months) &&
      sourceExplicitOverrideContext &&
      !directlyStatedExactEmploymentRange;
    const contradictedCalculatedDayDuration=candidate.kind==='current_employment'&&/^\d{1,3}\s*일$/.test(candidate.duration.text)&&explicitSourceDays.length>0&&!explicitSourceDays.some(days=>candidate.duration.text===`${days}일`);
    const misclassifiedIntermittentCurrent =
      candidate.kind === 'current_employment' &&
      /(?:업체를\s*달리|다른\s*(?:몇\s*군데|여러)\s*(?:공장|회사|사업장)|(?:외\s*)?다수(?:의)?\s*(?:건설)?\s*현장|총\s*[\d,]+\s*일\s*근무)/.test(candidate.evidence.quote);
    const scheduleCadenceCandidate = new RegExp(
      `${durationLiteral}\\s*(?:(?:에|마다)[^\\n]{0,100}?(?:휴무|휴일|근무일수|교대|주기|업무[^\\n]{0,30}?(?:바뀌|교체|변경|순환))|(?:간격으로\\s*)?주기(?:로|마다))`,
    ).test(candidate.evidence.quote);
    const workloadDayCountCandidate=/^(?:\d{1,3})\s*일$/.test(candidate.duration.text)&&/(?:발병|재해|사고|상병)[^\n]{0,80}?(?:전|이전|직전)[^\n]{0,80}?(?:근무일수|출근일수)/.test(candidate.evidence.quote);
    const workloadLookbackCandidate=new RegExp(`(?:발병|재해|사고|상병)[^\\n]{0,80}?(?:(?:전|이전|직전)[^\\n]{0,80}?${durationLiteral}|${durationLiteral}[^\\n]{0,40}?(?:전|이전|직전|이내))[^\\n]{0,180}?(?:초과근무|시간외근무|업무시간|근무시간|근로시간)`).test(candidate.evidence.quote);
    const periodicCountCandidate=/(?:19|20)\d{2}\s*년\s*\d{1,2}\s*월경에\s*\d{1,3}\s*회[^\n]{0,180}?(?:당직|교대|야간)\s*근무/.test(candidate.evidence.quote);
    const expresslyAbsentDurationCandidate=new RegExp(`${durationLiteral}\\s*(?:이상|넘게)?\\s*(?:(?:근무|재직|종사)한\\s*사실이\\s*없|(?:근무|근로|재직|종사)(?:를|을)?\\s*하지\\s*않)`).test(candidate.evidence.quote);
    const payrollAttendanceCandidate=/\d+\s*일/.test(candidate.duration.text)&&/(?:노무비[^\n]{0,180}?)?출역\s*일수/.test(candidate.evidence.quote);
    const monthlyAttendanceDayCandidate=/^\d{1,3}\s*일$/.test(candidate.duration.text)&&/(?:19|20)\d{2}\s*[.년]\s*\d{1,2}\s*[.월]?(?:에는|에)\s*\d{1,3}\s*일(?:\s*동안)?\s*(?:근무|출근|출역)/.test(candidate.evidence.quote);
    const workloadSubperiodCandidate=/^\d{1,4}\s*일$/.test(candidate.duration.text)&&/(?:위\s*기간\s*중|발병\s*(?:전|이전|직전)|재해\s*(?:전|이전|직전))/.test(candidate.evidence.quote)&&/(?:총\s*\d+(?:[.]\d+)?\s*시간|업무\s*수행\s*내역|근무\s*내역)/.test(candidate.evidence.quote);
    const registeredBusinessOrTrainingRange=/(?:사업자등록|사업확인\s*기간|중복기간)/.test(candidate.evidence.quote)&&/(?:직업훈련|훈련수당|부당이득|부가가치세과세표준|과세기간)/.test(candidate.evidence.quote)&&!/(?:근로자|직원|입사|채용|고용되어)[^\n]{0,100}?(?:근무|재직|종사)/.test(candidate.evidence.quote);
    const medicalEvidence=(quote:string)=>/(?:요양\s*(?:승인\s*)?기간|건강보험\s*수진\s*내역|의무\s*기록|진료\s*기록|입원\s*기간|통원\s*기간|치료\s*기간)/.test(quote)||/\(\s*\d{1,4}\s*일\s*\)\s*:\s*[^\n]{1,180}?(?:증|염|골절|손상|찢김|상처|질환|병|마비)/.test(quote);
    const medicalRangeCandidate=[...candidate.evidence.quote.matchAll(new RegExp(`(${flexibleDateFragment})\\s*(?:경\\s*)?(?:부터|~|∼|～)\\s*(${flexibleDateFragment})`,'gi'))].some(match=>{const range=normalizedWorkRange(match[1]??'',match[2]??'');if(!range||range.duration.months!==candidate.duration.months)return false;const index=match.index??0;const before=candidate.evidence.quote.slice(Math.max(0,index-220),index);const after=candidate.evidence.quote.slice(index,index+match[0].length+180);const medicalBefore=medicalEvidence(before);const medicalAfter=/(?:병원|의원|의료기관)[^\n]{0,100}?(?:입원|통원|치료|진료)|(?:입원|통원|치료|진료)(?:을|를)?\s*받|(?:입원|통원)?\s*치료(?:가|를|을)?\s*(?:필요|예정)/.test(after)||medicalEvidence(after);const immediateEmploymentAfter=/^.{0,140}?(?:근무|재직|종사|업무를?\s*(?:수행|담당)|작업을?\s*(?:수행|담당))/.test(after);return(medicalBefore||medicalAfter)&&!immediateEmploymentAfter&&!/(?:근로|근무|재직|종사|직업력|직력)[^\n]{0,80}$/.test(before)&&!/(?:회사|사업장|광업소|탄광)[^\n]{0,80}?(?:근무|재직|종사)/.test(after);});
    const standaloneMedicalEvidence=(quote:string)=>medicalEvidence(quote)&&!/(?:근로|근무|재직|종사|직업력|직력|업무|작업|입사|채용)/.test(quote);
    const standaloneMedicalCandidate=standaloneMedicalEvidence(candidate.evidence.quote);
    const quoteText=candidate.evidence.quote.replace(/\s+/g,' ');
    const durationOccurrences:Array<{before:string;after:string}>=[];
    for(let searchIndex=quoteText.indexOf(candidate.duration.text);searchIndex>=0;searchIndex=quoteText.indexOf(candidate.duration.text,searchIndex+1))
      durationOccurrences.push({before:quoteText.slice(Math.max(0,searchIndex-40),searchIndex),after:quoteText.slice(searchIndex+candidate.duration.text.length,searchIndex+candidate.duration.text.length+60)});
    const beforeDuration=durationOccurrences[0]?.before??'';
    const afterDuration=durationOccurrences[0]?.after??'';
    const anyOccurrence=(test:(context:{before:string;after:string})=>boolean)=>durationOccurrences.some(test);
    const observationWindowCandidate=anyOccurrence(({before,after})=>/(?:발병|발증|재해|사고|사망|증상\s*발현)\s*전(?:\s*최종)?\s*$/.test(before)&&candidate.duration.months<=3&&!/^\s*(?:동안|간)?\s*(?:연속\s*)?(?:근무|재직|종사)(?:를|을)?\s*(?:하였|해|하여|한)/.test(after));
    const excludedLeaveCandidate=anyOccurrence(({after})=>/^\s*(?:을|를)\s*제외/.test(after));
    const durationLiteralForGate=candidate.duration.text.replace(/\s*(?:이상|이하|미만|초과|가량|정도|넘게)$/,'').replace(/[.*+?^${}()|[\]\\]/g,'\\    const statutoryThresholdCandidate=').replace(/\s+/g,'\\s*');
    const candidateQuotes=[candidate.evidence,...(candidate.relatedEvidence??[])].map(item=>item.quote.replace(/\s+/g,' '));
    const rejectedClaimCandidate=candidateQuotes.some(quote=>{
      const index=quote.indexOf(candidate.duration.text);
      if(index<0)return false;
      const after=quote.slice(index+candidate.duration.text.length,index+candidate.duration.text.length+700);
      const rejected=/^([^\n.!?]{0,120}?)(?:이?라고\s*)?주장(?:하나|하지만|하였으나|했으나|한다)[^\n.!?]{0,520}?(?:받아들이기\s*어렵|인정하기\s*어렵|인정할[^\n.!?]{0,120}?(?:자료|증거)[^\n.!?]{0,50}?(?:없|부족)|확인되지\s*않)/.exec(after)
        ??/^([^\n.!?]{0,120}?)(?:이?라고\s*)?하나[^\n.!?]{0,520}?(?:보기는?\s*어렵|인정하기\s*어렵|확인되지\s*않)/.exec(after);
      if(!rejected)return false;
      return !/(?:약\s*)?\d{1,3}\s*(?:년|개월|월|일)/.test(rejected[1]??'');
    });
    const elapsedAfterWorkCandidate=candidateQuotes.some(quote=>
      new RegExp(`(?:노출|업무|작업|근무|재직|종사|퇴사|퇴직)(?:일)?\\s*(?:중단|종료)?(?:한|된)?\\s*(?:이후|후|로부터)\\s*(?:약\\s*)?${durationLiteralForGate}\\s*(?:(?:이상|가량|정도)\\s*)?(?:(?:의|이라는)?\\s*(?:장)?시간(?:이|가)?\\s*)?(?:(?:이|가)?\\s*(?:지나|경과)|(?:이|가)?\\s*넘은\\s*(?:시점|때|상태)|만에)`).test(quote)
      ||new RegExp(`(?:(?:퇴사|퇴직)(?:한|된)?|(?:노출|업무|작업|근무|재직|종사)(?:를|을|에서)?\\s*(?:중단|종료)(?:한|된)?|(?:업무|작업|근무|재직|종사)(?:를|을|에서)?\\s*(?:그만둔|떠난|벗어난))\\s*지\\s*(?:약\\s*)?${durationLiteralForGate}\\s*(?:(?:이상|가량|정도)\\s*)?(?:지나|경과|되었|됐)`).test(quote));
    const negatedWorkDurationCandidate=candidateQuotes.some(quote=>{
      for(const match of quote.matchAll(new RegExp(`(?:약\\s*)?${durationLiteralForGate}\\s*(?:이상|이하|미만|초과|가량|정도|넘게)?`,'g'))){
        const index=(match.index??0)+match[0].length;
        const before=quote.slice(Math.max(0,(match.index??0)-90),match.index??0);
        const after=quote.slice(index,index+240);
        const deniedWorkFact=/^(?:동안|간)?\s*(?:(?:근무|재직|종사)(?:한|하였던|했던|해온)?\s*(?:사실|이력|내역|경력|것)|(?:작업|업무)(?:를|을)?\s*수행(?:한|하였던|했던|해온)?\s*(?:사실|이력|내역|경력|것))\s*(?:은|는|이|가|을|를|으로|로)?\s*(?:(?:객관적으로\s*)?(?:확인|인정|입증)(?:되지\s*않|하기\s*어렵|할\s*수\s*없)|있다고\s*보기(?:도|는)?\s*어렵)/.test(after);
        const labeledBefore=/(?:근무|재직|종사|작업|업무|직력|경력)(?:\s*(?:기간|연수|경력))?\s*(?:은|는|이|가|으로|로)?\s*[:：]?\s*$/.test(before);
        const deniedImmediately=/^(?:인지(?:는)?|으?로)?\s*(?:(?:객관적으로\s*)?(?:확인|인정|입증)(?:되지\s*않|하기\s*어렵|할\s*수\s*없)|불분명)/.test(after);
        if(deniedWorkFact||labeledBefore&&deniedImmediately)return true;
      }
      return false;
    });
    const statutoryThresholdCandidate=anyOccurrence(({before,after})=>/(?:인정\s*기준(?:인|은|상)?|시행령|별표\s*\d+)[^.]{0,40}$/.test(before)||/^\s*(?:이상|이하)?\s*(?:연속음으로\s*)?(?:종사|노출|근무)(?:한|하는|되어)?[^.]{0,20}?(?:것으로\s*볼\s*수\s*없|되어야|하여야)/.test(after));
    const contradictedClaimCandidate=anyOccurrence(({after})=>/^\s*(?:간|동안)?\s*(?:근무|재직|종사)[^.]{0,24}?(?:하였다는|했다는|한다는|하였다고)\s*진술(?:이나|이지만|이었으나|하나)/.test(after));
    const projectStatedDays=/공사\s*기간/.test(quoteText)?[...quoteText.matchAll(/총\s*(\d{1,4})\s*일/g)].map(match=>Number(match[1])).filter(days=>days>0):[];
    const projectPeriodCandidate=projectStatedDays.length>0&&candidate.duration.months*30>Math.max(...projectStatedDays)*2;
    const treatmentDurationCandidate=new RegExp(`${durationLiteral}\\s*(?:정도|가량)?\\s*(?:동안|간)?\\s*(?:(?:입원|통원)\\s*(?:및|과|와)?\\s*)?(?:입원|통원)?\\s*치료(?:를|을)?\\s*받`).test(candidate.evidence.quote);
    const medicalAggregateCandidate=candidate.kind==='total_employment'&&Boolean(candidate.componentMonths?.length)&&[candidate.evidence,...(candidate.relatedEvidence??[])].every(evidence=>standaloneMedicalEvidence(evidence.quote));
    const travelActivityCandidate=candidate.kind==='current_employment'&&/(?:출장\s*(?:내역|기간|근무)|기간\s*동안\s*\d{1,3}\s*회의?\s*출장)/.test(candidate.evidence.quote);
    const employmentGapCandidate=/(?:퇴사|퇴직)(?:일)?(?:부터|로부터)[^\n]{0,100}?(?:진단|발병)(?:일)?까지[^\n]{0,80}?공백기/.test(candidate.evidence.quote);
    const projectDeadlineCandidate=new RegExp(durationLiteral+'\\s*내\\s*(?:처리|완료|마무리|수행)').test(candidate.evidence.quote);
    const medicalProgressionCandidate=new RegExp('(?:MRI|CT|영상)[^\\n]{0,180}?'+durationLiteral+'[^\\n]{0,100}?(?:진행된|지속된)\\s*만성\\s*소견|(?:물리|입원|통원)?\\s*치료(?:가|를|을)?\\s*종결된[^\\n]{0,80}?부터\\s*'+durationLiteral+'(?:이|가)?\\s*지난').test(candidate.evidence.quote);
    const insuranceAdministrationCandidate=/(?:산재보험|산업재해보상보험)[^\n]{0,100}?(?:보험관계\s*성립시기|보험관계성립신고서|당연적용\s*시기)|보험관계성립신고서[^\n]{0,180}?사업기간/.test(candidate.evidence.quote)&&!/(?:근로자|직원)[^\n]{0,100}?(?:입사|채용)[^\n]{0,120}?(?:근무|재직|종사)/.test(candidate.evidence.quote);
    const payrollDepositRangeCandidate=/(?:급여|임금)\s*명목[^\n]{0,180}?(?:정기적으로\s*)?(?:입금|지급)|(?:정기적으로\s*)?(?:입금|지급)[^\n]{0,180}?(?:급여|임금)\s*명목/.test(candidate.evidence.quote)&&!/(?:근무기간|재직기간|근속기간)/.test(candidate.evidence.quote);
    const partialYear=/^(\d{1,3})\s*년$/.exec(candidate.duration.text);const partialYearCandidate=Boolean(partialYear&&new RegExp(String(partialYear[1])+'\\s*년\\s*\\d{1,2}\\s*(?:개월|월)').test(candidate.evidence.quote));
    const parenthesizedSourceMonths=[...candidate.evidence.quote.matchAll(/\(\s*([^()\n]{1,80}?(?:년|개월|월|일)[^()\n]{0,40})\s*\)/g)].flatMap(match=>{const values=[...String(match[1]??'').matchAll(new RegExp(durationPattern,'gi'))].flatMap(item=>{const duration=normalizeArchiveDuration(item[0]);return duration?[duration.months]:[]});return values;});const parenthesizedDurationContradiction=candidate.kind==='prior_employment'&&/^\s*-\s*(?:19|20)\d{2}/.test(candidate.evidence.quote)&&parenthesizedSourceMonths.length>0&&!parenthesizedSourceMonths.includes(candidate.duration.months);
    const combinedEvidence=[candidate.evidence,...(candidate.relatedEvidence??[])].map(evidence=>evidence.quote).join('\n');const proceduralDeathEndpoint=candidate.kind==='current_employment'&&/(?:소송|심사)\s*(?:계속|진행)\s*중[^\n]{0,100}?사망/.test(combinedEvidence)&&Boolean(durationCombinedRangeSignature(candidate)?.split(':',1)[0])&&durations.some(other=>other!==candidate&&other.kind==='current_employment'&&other.priority>candidate.priority&&durationCombinedRangeSignature(other)?.split(':',1)[0]===durationCombinedRangeSignature(candidate)?.split(':',1)[0]);
    const documentPreparationRangeCandidate=/(?:보고서|문서|자료)[^\n]{0,100}?(?:작성|제작)|(?:작성|제작)[^\n]{0,100}?(?:보고서|문서|자료)/.test(candidate.evidence.quote)&&!/(?:근무기간|재직기간|근속기간|입사|채용)/.test(candidate.evidence.quote);
    const decisionFallbackStart=Boolean(candidate.warning?.includes('판정·결정일'))?normalizeArchiveDateOrMonth(new RegExp(`(${flexibleDateFragment})[^\\n]{0,100}?(?:입사|채용)`,'i').exec(candidate.evidence.quote)?.[1]??new RegExp(`(?:입사|채용)\\s*(?:일자|일)?\\s*[:：]?\\s*(${flexibleDateFragment})`,'i').exec(candidate.evidence.quote)?.[1]??'')?.date:null;
    const supersededDecisionFallback =
      Boolean(candidate.warning?.includes('판정·결정일')) &&
      durations.some((other)=>other!==candidate&&other.kind==='current_employment'&&other.priority>candidate.priority&&(other.evidence.quote===candidate.evidence.quote||Boolean(decisionFallbackStart&&durationCombinedRangeSignature(other)?.startsWith(`${decisionFallbackStart}:`))));
    const rangeSignature = durationRangeSignature(candidate);
    const sourceQualifiedMinimumCandidate=['current_employment','prior_employment'].includes(candidate.kind)&&/(?:이상|넘게)$/.test(candidate.duration.text)&&new RegExp(`(?:^|\\D)${durationLiteral}(?:$|\\D)`).test(candidate.evidence.quote);
    const rangeMonthSignature=(value:DurationCandidate)=>{const dates=[...value.evidence.quote.matchAll(new RegExp(flexibleDateFragment,'gi'))].slice(0,2).map(match=>normalizeArchiveDateOrMonth(match[0])?.date.slice(0,7)??null);return dates.length===2&&dates.every(Boolean)?`${dates[0]}:${dates[1]}`:null;};
    const candidateStatesOwnDuration=explicitSourceMonths.includes(candidate.duration.months);
    const sourceStatedNearEquivalent=['current_employment','prior_employment'].includes(candidate.kind)&&!candidateStatesOwnDuration&&!sourceQualifiedMinimumCandidate&&durations.some(other=>{
      const sameHistoricalRow=candidate.kind==='prior_employment'&&other.kind==='prior_employment'&&(other.evidence.quote===candidate.evidence.quote||Boolean(rangeMonthSignature(candidate)&&rangeMonthSignature(candidate)===rangeMonthSignature(other)));
      if(other===candidate||other.confidence==='low'||Math.abs(other.duration.months-candidate.duration.months)>1||(!sameHistoricalRow&&(!['current_employment','total_employment','exposure'].includes(other.kind)||other.primaryEligible===false||other.representativeEligible===false)))return false;
      const otherSourceMonths=[...other.evidence.quote.matchAll(new RegExp(durationPattern,'gi'))].flatMap(match=>{const duration=normalizeArchiveDuration(match[0]);return duration?[duration.months]:[]});if(!otherSourceMonths.includes(other.duration.months))return false;
      const candidateRange=rangeMonthSignature(candidate);const candidateEndMonth=candidateRange?.split(':')[1]??null;const otherDateMonths=[...other.evidence.quote.matchAll(new RegExp(flexibleDateFragment,'gi'))].flatMap(match=>{const date=normalizeArchiveDateOrMonth(match[0])?.date;return date?[date.slice(0,7)]:[]});const sharedExplicitEndpoint=Boolean(candidateEndMonth&&explicitlyLabeledDateRangeCandidate(candidate)&&candidate.evidence.section===other.evidence.section&&otherDateMonths.includes(candidateEndMonth)&&/까지[^\n]{0,80}?(?:근무|재직|종사|업무|작업|직력|경력)/.test(other.evidence.quote));
      const firstWorkDate=(value:DurationCandidate)=>normalizeArchiveDateOrMonth(new RegExp(flexibleDateFragment,'i').exec(value.evidence.quote)?.[0]??'')?.date??null;const sharedWorkStart=Boolean(firstWorkDate(candidate)&&firstWorkDate(candidate)===firstWorkDate(other)&&candidate.evidence.section===other.evidence.section);const authoritativeSectionOverride=other.kind==='current_employment'&&['recognized_facts','reasoning'].includes(other.evidence.section)&&['claim','application','applicant_argument'].includes(candidate.evidence.section);
      return other.evidence.quote===candidate.evidence.quote||Boolean(candidateRange&&candidateRange===rangeMonthSignature(other))||sharedExplicitEndpoint||sharedWorkStart||authoritativeSectionOverride;
    });
    const supersededByNearbyStatedDuration =
      candidate.kind === 'current_employment' &&
      [...candidate.evidence.quote.matchAll(new RegExp(`(${flexibleDateFragment})\\s*(?:경\\s*)?(?:~|∼|～|부터)\\s*(${flexibleDateFragment})\\s*(?:경\\s*)?까지[^\\n]{0,45}?(${durationPattern})`, 'gi'))].some((match) => {
        const range=normalizedWorkRange(match[1]??'',match[2]??'');const stated=normalizeArchiveDuration(match[3]);
        return Boolean(range&&stated&&range.duration.months===candidate.duration.months&&stated.months!==candidate.duration.months);
      });
    const regulatoryThresholdCandidate =
      /(?:고용노동부\s*고시|법령|시행령|판정\s*기준|인정\s*기준|업무상\s*질병[^\n]{0,40}?기준)/.test(candidate.evidence.quote) &&
      new RegExp(`${durationLiteral}\\s*(?:이상|미만|이내)[^\\n]{0,120}?(?:경우|기준|규정|평가)`).test(candidate.evidence.quote);
    const genericCriterionWithoutSubject =
      !new RegExp(personalSubject).test(candidate.evidence.quote) &&
      new RegExp(`^\\s*[-·○]?[^\\n]{0,100}${durationLiteral}\\s*(?:이상|미만|이내)[^\\n]{0,180}?(?:인정되는\\s*경우|해당하는\\s*경우|기준|규정)$`).test(candidate.evidence.quote);
    const hypotheticalThresholdCandidate=new RegExp(`${durationLiteral}\\s*(?:이상|미만|이내)\\s*(?:근무|재직|종사|노출)(?:할|한|하는)\\s*경우[^\\n]{0,180}?(?:가능|위험|기준|규정|평가)`).test(candidate.evidence.quote);
    const supersededCalculatedRange =
      ['current_employment','prior_employment'].includes(candidate.kind) &&
      !sourceQualifiedMinimumCandidate &&
      !explicitSourceMonths.includes(candidate.duration.months) &&
      Boolean(rangeSignature) &&
      durations.some(
        (other) =>
          other !== candidate &&
          other.duration.months !== candidate.duration.months &&
          (explicitlyLabeledRangeDuration(other)||explicitlyLabeledDateRangeCandidate(other)||explicitlyParenthesizedRangeDuration(other)) &&
          durationRangeSignature(other) === rangeSignature &&
          !/(?:현재|현)\s*(?:직장|(?:소속\s*)?사업장)\s*(?:근무|재직|근속)기간/.test(other.evidence.quote),
      );
    const explicitExitRange=[...candidate.evidence.quote.matchAll(new RegExp(`(${flexibleDateFragment})[^\n]{0,80}?(?:입사|채용)[^\n]{0,140}?(?:퇴사|퇴직|근무종료)\s*(?:일자|일)?\s*[:：]?\s*(${flexibleDateFragment})`,'gi'))].at(-1)
      ??new RegExp(`(?:입사|채용)\s*(?:일자|일)?\s*[:：]?\s*(${flexibleDateFragment})[^\n]{0,100}?(?:퇴사|퇴직|근무종료)\s*(?:일자|일)?\s*[:：]?\s*(${flexibleDateFragment})`,'i').exec(candidate.evidence.quote);
    const explicitExitDuration=explicitExitRange?normalizedWorkRange(explicitExitRange[1]??'',explicitExitRange[2]??'')?.duration:null;
    const supersededByExplicitExit=candidate.kind==='current_employment'&&Boolean(explicitExitDuration&&explicitExitDuration.months!==candidate.duration.months);
    const startBeforeEntry=new RegExp(`(${flexibleDateFragment})(?:(?!${flexibleDateFragment})[^\\n]){0,180}?(?:입사|채용)`,'i').exec(candidate.evidence.quote)?.[1];const startAfterEntry=new RegExp(`(?:입사|채용)\\s*(?:일자|일)?\\s*[:：]?\\s*(${flexibleDateFragment})`,'i').exec(candidate.evidence.quote)?.[1];const openRangeStart=new RegExp(`(${flexibleDateFragment})\\s*부터\\s*(?:최근|현재|재직\\s*중)까지`,'i').exec(candidate.evidence.quote)?.[1];const inferredStart=normalizeArchiveDateOrMonth(startBeforeEntry??startAfterEntry??openRangeStart??'')?.date??null;
    const supersededByClosedSameStart=candidate.kind==='current_employment'&&Boolean(inferredStart&&durations.some(other=>{if(other===candidate||!['current_employment','assignment','prior_employment'].includes(other.kind)||(other.kind!=='prior_employment'&&other.priority<=candidate.priority)||other.duration.months===candidate.duration.months)return false;const signature=durationRangeSignature(other);const signatureParts=signature?.split(':')??[];const signatureDuration=signatureParts.length===2?durationBetweenArchiveDates(signatureParts[0]!,signatureParts[1]!):null;const allEvidence=[other.evidence,...(other.relatedEvidence??[])].map(item=>item.quote).join('\n');if(!signature||signatureDuration?.months!==other.duration.months||!/(?:현\s*직력|현재\s*직력|퇴사|퇴직|근무종료|근무기간|재직기간|근속기간|파견|업무상\s*재해|재해일|사고일|까지[^\n]{0,100}?(?:근무|재직|종사))/.test(allEvidence))return false;return signature.split(':',1)[0]===inferredStart;}));
    const supersededBySameDayEntryIncident=candidate.kind==='current_employment'&&candidate.duration.text!=='1일'&&Boolean(inferredStart&&durations.some(other=>{if(other===candidate||other.kind!=='current_employment'||other.priority<=candidate.priority||other.duration.text!=='1일')return false;const otherEntry=new RegExp(`(${flexibleDateFragment})(?:(?!${flexibleDateFragment})[^\\n]){0,180}?(?:입사|채용)`,'i').exec(other.evidence.quote)?.[1]??new RegExp(`(?:입사|채용)\\s*(?:일자|일)?\\s*[:：]?\\s*(${flexibleDateFragment})`,'i').exec(other.evidence.quote)?.[1];const otherStart=normalizeArchiveDateOrMonth(otherEntry??'')?.date;return otherStart===inferredStart&&/(?:같은\s*날|당일)[^\n]{0,240}?(?:쓰러|의식을\s*잃|재해|사고|부상|통증|증상|마비|진단)/.test(other.evidence.quote);}));
    const sourceStatedComponentMap=new Map<string,number>();for(const evidence of candidate.relatedEvidence??[])for(const match of evidence.quote.matchAll(new RegExp(`(${flexibleDateFragment})\\s*(?:~|∼|～|부터)\\s*(${flexibleDateFragment})[^\\n]{0,45}?(?:\\(\\s*)?(${durationPattern}(?:\\s*\\d{1,3}\\s*일)?|[\\d,]{1,6}\\s*일)(?:\\s*\\))?`,'gi'))){const duration=normalizeArchiveDetailedDuration(match[3]);if(duration)sourceStatedComponentMap.set(`${normalizeArchiveDateOrMonth(match[1]??'')?.date??match[1]}:${normalizeArchiveDateOrMonth(match[2]??'')?.date??match[2]}`,duration.months);}
    const sourceStatedComponentMonths=[...sourceStatedComponentMap.values()];const normalizedComponents=[...(candidate.componentMonths??[])].sort((a,b)=>a-b);const normalizedSourceComponents=[...sourceStatedComponentMonths].sort((a,b)=>a-b);const componentsDisagree=normalizedComponents.length>0&&(normalizedComponents.length!==normalizedSourceComponents.length||normalizedComponents.some((months,index)=>months!==normalizedSourceComponents[index]));
    const calendarAggregateContradictsStatedRows=candidate.kind==='total_employment'&&sourceStatedComponentMonths.length>=2&&(normalizedComponents.length>0?componentsDisagree:candidate.duration.months!==sourceStatedComponentMonths.reduce((sum,months)=>sum+months,0));
    const aggregateStarts=[candidate.evidence,...(candidate.relatedEvidence??[])].flatMap(evidence=>{const date=new RegExp(flexibleDateFragment,'i').exec(evidence.quote)?.[0];const normalized=normalizeArchiveDateOrMonth(date??'')?.date;return normalized?[normalized]:[]}).sort();const aggregateStart=aggregateStarts[0]??null;const supersededPartialCareerAggregate=candidate.kind==='total_employment'&&Boolean(candidate.componentMonths?.length||(candidate.relatedEvidence?.length??0)>=2)&&Boolean(aggregateStart)&&durations.some(other=>{if(other===candidate||other.duration.months<=candidate.duration.months||other.kind!=='current_employment')return false;const entryIndex=other.evidence.quote.search(/(?:입사|채용)/);if(entryIndex<0)return false;const entry=[...other.evidence.quote.slice(0,entryIndex).matchAll(new RegExp(flexibleDateFragment,'gi'))].at(-1)?.[0];return normalizeArchiveDateOrMonth(entry??'')?.date===aggregateStart;});
    const noActualWork=/(?:실질적으로|실제로)\s*업무를\s*수행하지는?\s*않/.test(candidate.evidence.quote);
    const sameDayEntryAccidentFallback=Boolean(candidate.warning?.includes('판정·결정일'))&&/(?:입사|채용)\s*당일[^\n]{0,100}?(?:재해|사고)|(?:입사|채용)일(?:자)?[^\n]{0,100}?\([^\n)]*(?:(?:입사|채용)\s*당일|(?:근무\s*)?첫날)[^\n)]*(?:재해|사고)/.test(candidate.evidence.quote);
    const unboundedHistoricalIncome=candidate.kind==='current_employment'&&/총\s*소득금액/.test(candidate.evidence.quote)&&!new RegExp(`(?:${flexibleDateFragment})\\s*(?:~|∼|～|부터)\\s*(?:${flexibleDateFragment})`).test(candidate.evidence.quote);
    const claimedYearStartOverridden=candidate.kind==='current_employment'&&/\d{4}\s*년부터[^\n]{0,220}?진술/.test(candidate.evidence.quote)&&explicitSourceMonths.length>0&&!explicitSourceMonths.includes(candidate.duration.months);
    const entryIncidentRange=new RegExp(`(${dateFragment})[^\\n]{0,80}?(?:입사|채용)[^\\n]{0,420}?(${dateFragment})[^\\n]{0,120}?(?:쓰러|의식을\\s*잃|재해|사고|부상|통증[^\\n]{0,30}?(?:발생|느끼)|상병[^\\n]{0,30}?(?:발병|진단))`,'i').exec(candidate.evidence.quote);const entryIncidentEntryIndex=entryIncidentRange?.[0].search(/(?:입사|채용)/)??-1;const entryIncidentStart=entryIncidentRange&&entryIncidentEntryIndex>=0?[...entryIncidentRange[0].slice(0,entryIncidentEntryIndex).matchAll(new RegExp(dateFragment,'gi'))].at(-1)?.[0]:null;const entryIncidentDuration=entryIncidentRange?normalizedWorkRange(entryIncidentStart??entryIncidentRange[1]??'',entryIncidentRange[2]??'')?.duration:null;const hasLaterDeathEndpoint=(candidate.relatedEvidence??[]).some(evidence=>/(?:사망|자살|목숨을\s*끊)/.test(evidence.quote));const mismatchedEntryIncident=candidate.kind==='current_employment'&&!candidateStatesOwnDuration&&!sourceQualifiedMinimumCandidate&&!hasLaterDeathEndpoint&&Boolean(entryIncidentDuration&&entryIncidentDuration.months!==candidate.duration.months);
    const closedBetweenMonths=[...candidate.evidence.quote.matchAll(new RegExp(`(${dateFragment})\\s*부터\\s*(${dateFragment})\\s*사이에`,'gi'))].flatMap(match=>{const duration=normalizedWorkRange(match[1]??'',match[2]??'')?.duration;return duration?[duration.months]:[]});const closedHistoryExtendedToDeath=candidate.kind==='current_employment'&&hasLaterDeathEndpoint&&closedBetweenMonths.length>=2&&candidate.duration.months>closedBetweenMonths.reduce((sum,months)=>sum+months,0)+12;
    return !observationWindowCandidate && !excludedLeaveCandidate && !contradictedClaimCandidate && !rejectedClaimCandidate && !elapsedAfterWorkCandidate && !negatedWorkDurationCandidate && !statutoryThresholdCandidate && !projectPeriodCandidate && !contradictoryTotal && !redundantStated && !redundantCurrentTotal && !shadowedByPriorCareer && !contradictedCalculatedDuration && !contradictedCalculatedDayDuration && !sourceStatedNearEquivalent && !misclassifiedIntermittentCurrent && !scheduleCadenceCandidate && !workloadDayCountCandidate && !workloadLookbackCandidate && !periodicCountCandidate && !expresslyAbsentDurationCandidate && !payrollAttendanceCandidate && !monthlyAttendanceDayCandidate && !workloadSubperiodCandidate && !registeredBusinessOrTrainingRange && !medicalRangeCandidate && !standaloneMedicalCandidate && !treatmentDurationCandidate && !medicalAggregateCandidate && !travelActivityCandidate && !employmentGapCandidate && !projectDeadlineCandidate && !medicalProgressionCandidate && !insuranceAdministrationCandidate && !payrollDepositRangeCandidate && !partialYearCandidate && !parenthesizedDurationContradiction && !proceduralDeathEndpoint && !documentPreparationRangeCandidate && !regulatoryThresholdCandidate && !genericCriterionWithoutSubject && !hypotheticalThresholdCandidate && !supersededDecisionFallback && !supersededCalculatedRange && !supersededByNearbyStatedDuration && !supersededByExplicitExit && !supersededByClosedSameStart && !supersededBySameDayEntryIncident && !calendarAggregateContradictsStatedRows && !supersededPartialCareerAggregate && !noActualWork && !sameDayEntryAccidentFallback && !unboundedHistoricalIncome && !claimedYearStartOverridden && !mismatchedEntryIncident && !closedHistoryExtendedToDeath;
  };
  const longestCurrentEmploymentMonths=Math.max(0,...durations.filter(candidate=>candidate.kind==='current_employment').map(candidate=>candidate.duration.months));
  const evidenceCareerKind=(candidate:DurationCandidate)=>{for(const section of searchable){if(section.key!==candidate.evidence.section)continue;let offset=section.text.indexOf(candidate.evidence.quote);while(offset>=0){const kind=enumeratedCareerKind(section.text,offset);if(kind)return kind;offset=section.text.indexOf(candidate.evidence.quote,offset+1);}}return null;};
  const confirmedWorkerCareerUpperBound=[...documentText.matchAll(new RegExp(`(?:원고|신청인|청구인|피재자|재해자)(?:의|는|은|이|가)?[^\\n]{0,120}?근로자로서의\\s*(?:근무|재직|종사|분진작업)\\s*기간(?:은|이|가)?\\s*(?:최대\\s*)?(${durationPattern})\\s*이하`,'gi'))].flatMap(match=>{const duration=normalizeArchiveDuration(match[1]);return duration?[duration.months]:[]}).sort((a,b)=>a-b)[0]??null;
  const claimedCareerMonths=new Set<number>();for(const section of searchable)for(const line of section.text.split('\n')){const durationMatches=[...line.matchAll(new RegExp(durationPattern,'gi'))];if(!durationMatches.length)continue;for(const claim of line.matchAll(/주장으로는|주장(?:에\s*따르면|함|하였|했|한다|이다|이라고)/g)){const claimIndex=claim.index??0;const selected=claim[0].startsWith('주장으로')?durationMatches.find(item=>(item.index??0)>claimIndex):durationMatches.filter(item=>(item.index??0)<claimIndex).at(-1);const duration=normalizeArchiveDuration(selected?.[0]);if(duration)claimedCareerMonths.add(duration.months);}}
  const reviewedCareerBaseline=authoritativeReviewedCareerMonths.size?Math.min(...authoritativeReviewedCareerMonths):null;
  for(const candidate of durations){
    const disjointAggregateParent=durations.find(other=>other!==candidate&&other.warning?.includes('서로 떨어진 근무구간')&&other.componentMonths?.includes(candidate.duration.months)&&other.evidence.quote===candidate.evidence.quote);if(disjointAggregateParent&&candidate.priority<disjointAggregateParent.priority){candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.searchEligible=false;candidate.warning='동일 사업장의 단절된 전체 근무기간을 구성하는 개별 구간입니다.';continue;}
    if(compensationAdministrationCandidate(candidate)){candidate.kind='assignment';candidate.priority=Math.min(candidate.priority,70);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.searchEligible=false;candidate.warning='평균임금·보험급여·최고보상 계산에 사용된 행정상 기간으로 근속과 구분했습니다.';continue;}
    const businessOperationPeriod=/(?:원고|신청인|청구인|피재자|재해자)[^\n]{0,240}?(?:공동\s*)?사업주(?:로서|로)?[^\n]{0,220}?(?:회사|사업장|업체|분진사업장|[○●□◇☆♡♧♤△]{2,})?(?:를|을)?\s*운영(?:하다가|하였|하였다|했|한|하고)[^\n]{0,220}?(?:폐업|기간|근로자의?\s*지위[^\n]{0,80}?(?:어렵|없|아니))/.test(candidate.evidence.quote);if(businessOperationPeriod){candidate.kind='assignment';candidate.priority=Math.min(candidate.priority,70);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.searchEligible=false;candidate.warning='당사자의 사업주 운영기간으로 근로자 근속 및 근속 검색과 구분했습니다.';continue;}
    const proceduralLawsuitPeriod=/(?:피고를?\s*상대로|(?:취소|무효)를?\s*구하는\s*소)[^\n]{0,800}?(?:입사|근무|재직|종사)[^\n]{0,500}?주장|(?:입사|근무|재직|종사)[^\n]{0,500}?주장[^\n]{0,500}?(?:취소|무효)를?\s*구하는\s*소/.test(candidate.evidence.quote);if(proceduralLawsuitPeriod){candidate.kind='assignment';candidate.priority=Math.min(candidate.priority,55);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.searchEligible=false;candidate.warning='이전 소송의 주장·절차를 설명한 기간으로 현재 사건의 근속과 구분했습니다.';continue;}
    const authoritativeWorkerCareerUpperBound=confirmedWorkerCareerUpperBound!==null&&candidate.duration.months===confirmedWorkerCareerUpperBound&&/(?:원고|신청인|청구인|피재자|재해자)(?:의|는|은|이|가)?[^\n]{0,120}?근로자로서의\s*(?:근무|재직|종사|분진작업)\s*기간(?:은|이|가)?\s*(?:최대\s*)?[^\n]{0,30}?이하/.test(candidate.evidence.quote);if(authoritativeWorkerCareerUpperBound){candidate.kind='total_employment';candidate.confidence='high';candidate.priority=Math.max(candidate.priority,190);candidate.primaryEligible=true;candidate.representativeEligible=true;candidate.searchEligible=true;candidate.authoritative=true;candidate.warning='판정문이 객관 자료를 반영해 확인한 근로자 경력의 최대값입니다.';continue;}
    const reviewedEvidence=[candidate.evidence,...(candidate.relatedEvidence??[])].map(item=>item.quote).join('\n');const exceedsReviewedCareer=reviewedCareerBaseline!==null&&candidate.duration.months>reviewedCareerBaseline;const unsupportedClaimBeyondReview=exceedsReviewedCareer&&claimedCareerMonths.has(candidate.duration.months);const intermittentSpanBeyondReview=exceedsReviewedCareer&&/(?:외\s*다수|일용근로(?:내역|취득이력)|건설일용)/.test(reviewedEvidence);if(unsupportedClaimBeyondReview||intermittentSpanBeyondReview){candidate.kind='stated';candidate.confidence=unsupportedClaimBeyondReview?'low':candidate.confidence;candidate.priority=Math.min(candidate.priority,unsupportedClaimBeyondReview?50:92);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.searchEligible=false;candidate.warning=unsupportedClaimBeyondReview?'직업력 검토의 객관적 확인값보다 큰 당사자 주장 경력으로 검색에서 제외했습니다.':'복수 일용 사업장의 달력상 범위로, 객관적으로 확인된 실제 경력보다 길어 검색에서 제외했습니다.';continue;}
    const unverifiedMarker=candidate.evidence.quote.search(/(?:소득금액증명상|객관적(?:인)?\s*(?:자료|기록)(?:상)?)\s*(?:확인되지는\s*않|확인되지\s*않|확인할\s*수\s*없)/);const confirmedTotalMarker=unverifiedMarker>=0?candidate.evidence.quote.slice(unverifiedMarker).search(/(?:위와\s*같이\s*확인되는|객관적(?:으로)?\s*확인되는|인정되는)[^\n]{0,180}?(?:전체|총|근무|직업|분진작업)[^\n]{0,80}?(?:기간|경력)/):-1;const candidateAfterUnverified=unverifiedMarker>=0?candidate.evidence.quote.indexOf(candidate.duration.text,unverifiedMarker):-1;const unverifiedCareerComponent=unverifiedMarker>=0&&candidateAfterUnverified>=unverifiedMarker&&(confirmedTotalMarker<0||candidateAfterUnverified<unverifiedMarker+confirmedTotalMarker);if(unverifiedCareerComponent){candidate.kind='stated';candidate.confidence='low';candidate.priority=Math.min(candidate.priority,55);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.searchEligible=false;candidate.warning='객관 자료로 확인되지 않은 개별 주장 경력으로 확인된 전체 경력과 구분했습니다.';continue;}
    if(confirmedWorkerCareerUpperBound!==null&&candidate.duration.months>confirmedWorkerCareerUpperBound&&!['assignment','prior_employment'].includes(candidate.kind)){candidate.kind='stated';candidate.confidence='low';candidate.priority=Math.min(candidate.priority,50);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.searchEligible=false;candidate.warning='판정문이 확인한 근로자 경력 상한을 넘는 주장·합산값으로 대표 근속과 구분했습니다.';continue;}
    const authoritativeLabeledCurrentRange=candidate.kind==='current_employment'&&candidate.evidence.section==='recognized_facts'&&explicitlyLabeledDateRangeCandidate(candidate)&&explicitlyParenthesizedRangeDuration(candidate)&&!/(?:입사|채용)(?:하기)?\s*(?:이전|전)|(?:과거|이전)\s*(?:직력|직업력|근무이력|근무경력)/.test(candidate.evidence.quote);
    if(authoritativeLabeledCurrentRange){candidate.priority=Math.max(candidate.priority,190);candidate.confidence='high';candidate.primaryEligible=true;candidate.representativeEligible=true;candidate.searchEligible=true;candidate.warning='원문이 현재 근무기간의 날짜 범위와 실제 기간을 함께 직접 명시했습니다.';continue;}
    if((candidate.warning?.includes('연월 또는 연도 단위')||candidate.warning?.includes('원문 시작일이 연도 단위'))&&/(?:19|20)\d{2}\s*년?\s*경?\s*(?:부터|~|∼|～)/.test(candidate.evidence.quote))candidate.searchEligible=false;
    const approximateYearIntermittentCareer=Boolean(candidate.warning?.includes('원문 시작일이 연도 단위'))&&/(?:19|20)\d{2}\s*년\s*경\s*부터/.test(candidate.evidence.quote)&&/(?:건설(?:공사)?\s*현장|공사\s*현장)[^\n]{0,160}?(?:일용\s*노무직|일용\s*근로자|일용직)|(?:일용\s*노무직|일용\s*근로자|일용직)[^\n]{0,160}?(?:건설(?:공사)?\s*현장|공사\s*현장)/.test([candidate.evidence,...(candidate.relatedEvidence??[])].map(item=>item.quote).join('\n'));
    if(approximateYearIntermittentCareer){candidate.kind='stated';candidate.confidence='low';candidate.priority=Math.min(candidate.priority,52);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.searchEligible=false;candidate.warning='연도 단위의 최초 일용근무 언급과 진단일 사이를 연속근속으로 볼 수 없어 참고값으로만 보존했습니다.';continue;}
    const confirmedSingleMiningExposure=(candidate.kind==='current_employment'||candidate.kind==='total_employment')&&candidate.confidence==='high'&&new RegExp(`(?:${flexibleDateFragment})\\s*(?:경\\s*)?(?:부터|~|∼|～)\\s*(?:${flexibleDateFragment})\\s*(?:경\\s*)?까지`,'i').test(candidate.evidence.quote)&&!/(?:비소음|소음유발부서를\s*떠난|(?:광업소|탄광)\s*등(?:에서|의))/.test(candidate.evidence.quote)&&/(?:광업소|탄광)[^\n]{0,100}?(?:채탄|굴진|고갱|선산)|(?:채탄|굴진|고갱|선산)[^\n]{0,100}?(?:광업소|탄광)/.test(candidate.evidence.quote)&&[...candidate.evidence.quote.matchAll(new RegExp(durationPattern,'gi'))].some(match=>normalizeArchiveDuration(match[0])?.months===candidate.duration.months);
    if(confirmedSingleMiningExposure){candidate.kind='exposure';candidate.priority=Math.max(candidate.priority,187);candidate.primaryEligible=true;candidate.representativeEligible=true;candidate.searchEligible=true;candidate.warning='원문이 광업소·탄광의 채탄·굴진 등 유해업무 종사기간으로 직접 명시했습니다.';}
    const sequentialReassignment=new RegExp(`(${dateFragment})[^\\n]{0,100}?(?:입사|채용)[^\\n]{0,220}?(${dateFragment})\\s*부터[^\\n]{0,220}?(?:업무|작업)(?:를|을)?[^\\n]{0,80}?(?:수행|담당|근무|재직|종사)[^\\n]{0,180}?(${dateFragment})[^\\n]{0,100}?(?:재해|사고|증상|증세|통증|상병|질병|발병|진단|쓰러)`,'i').exec(candidate.evidence.quote);const reassignmentStart=normalizeArchiveDate(sequentialReassignment?.[1]??'');const reassignmentEnd=normalizeArchiveDate(sequentialReassignment?.[2]??'');const reassignmentComponent=reassignmentStart&&reassignmentEnd?durationBetweenArchiveDates(reassignmentStart,reassignmentEnd):null;if(candidate.kind==='current_employment'&&reassignmentComponent?.months===candidate.duration.months){candidate.kind='assignment';candidate.priority=Math.min(candidate.priority,118);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='같은 사업장 안에서 후속 업무로 전환되기 전의 배치기간입니다.';continue;}
    const roleTransitionDuration=candidate.duration.text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');if(new RegExp(`${roleTransitionDuration}\\s*간\\s*[^\\n]{0,80}?(?:인턴|수련|연수|교육|실습)(?:으?로\\s*근무)?[^\\n]{0,140}?(?:이후|그\\s*후|다음|(?:19|20)\\d{2}\\s*년[^\\n]{0,40}?(?:부터|이후))`).test(candidate.evidence.quote)){candidate.kind='assignment';candidate.priority=Math.min(candidate.priority,99);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='후속 직무 이전의 수련·인턴 배치기간으로 전체 근속과 구분했습니다.';continue;}
    if(new RegExp(`${roleTransitionDuration}\\s*(?:정도|가량)?\\s*어선을?\\s*탔[^\\n]{0,180}?(?:(?:19|20)\\d{2}[^\\n]{0,80}?(?:입사|채용)|(?:현재|현)\\s*소속사업장)`).test(candidate.evidence.quote)){candidate.kind='prior_employment';candidate.priority=Math.min(candidate.priority,112);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='후속 현 사업장 이력보다 앞에 기재된 어선 승선 경력입니다.';continue;}
    const closedCandidateRange=new RegExp(`(${flexibleDateFragment})\\s*(?:경\\s*)?(?:부터|~|∼|～)\\s*(${flexibleDateFragment})\\s*(?:경\\s*)?까지`,'i').exec(candidate.evidence.quote);const closedCandidateEnd=normalizeArchiveDateOrMonth(closedCandidateRange?.[2]??'')?.date??null;const closedCandidateDuration=closedCandidateRange?normalizedWorkRange(closedCandidateRange[1]??'',closedCandidateRange[2]??'')?.duration:null;const laterConfirmedEntry=closedCandidateEnd?(searchable.some(section=>[...section.text.matchAll(new RegExp(`${personalSubject}(?:는|은|가|이)?[^\\n]{0,180}?(${flexibleDateFragment})[^\\n]{0,100}?(?:입사|채용)`,'gi'))].some(match=>{const date=normalizeArchiveDateOrMonth(match[1]??'')?.date;return Boolean(date&&date>closedCandidateEnd);}))||durations.some(other=>{if(other===candidate||other.kind!=='current_employment'||other.priority<=candidate.priority)return false;const entryBefore=new RegExp(`(${flexibleDateFragment})(?:(?!${flexibleDateFragment})[^\\n]){0,260}?(?:입사|채용)`,'i').exec(other.evidence.quote)?.[1];const entryAfter=new RegExp(`(?:입사|채용)\\s*(?:일자|일)?\\s*[:：]?\\s*(${flexibleDateFragment})`,'i').exec(other.evidence.quote)?.[1];const entry=normalizeArchiveDateOrMonth(entryBefore??entryAfter??'')?.date;return Boolean(entry&&entry>closedCandidateEnd);})):false;if(candidate.kind==='current_employment'&&closedCandidateRange&&closedCandidateDuration?.months===candidate.duration.months&&laterConfirmedEntry){candidate.kind='prior_employment';candidate.priority=Math.min(candidate.priority,118);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='후속 현 사업장 입사보다 앞에 종료된 과거 근무기간입니다.';continue;}
    if(candidate.kind==='current_employment'&&/(?:19|20)\d{2}[^\n]{0,40}?(?:부터|~|∼|～)[^\n]{0,80}?(?:19|20)\d{2}[^\n]{0,80}?등에서[^\n]{0,120}?(?:근무|재직|종사)/.test(candidate.evidence.quote)){candidate.kind='total_employment';candidate.priority=Math.max(candidate.priority,170);candidate.warning='원문이 복수 사업장에 걸친 전체 경력 구간으로 명시한 값입니다.';}
    const excludedWorkMarker=/(?:현장\s*)?근무에서\s*배제|업무에서\s*배제|OFF-JOB/i.test(candidate.evidence.quote);const excludedDurationLiteral=candidate.duration.text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');const durationBeforeExclusion=new RegExp(`(?:${excludedDurationLiteral})[^\\n]{0,100}?(?:(?:현장\\s*)?근무에서\\s*배제|업무에서\\s*배제|OFF-JOB)`,'i').test(candidate.evidence.quote);const exclusionBeforeDuration=new RegExp(`(?:(?:현장\\s*)?근무에서\\s*배제|업무에서\\s*배제|OFF-JOB)([^\\n]{0,100}?)(?:${excludedDurationLiteral})`,'i').exec(candidate.evidence.quote);const explicitlyLinkedExclusion=durationBeforeExclusion||Boolean(exclusionBeforeDuration&&!new RegExp(durationPattern,'i').test(exclusionBeforeDuration[1]??''));const shortDatedExclusion=excludedWorkMarker&&candidate.duration.months<=24&&/(?:19|20)\d{2}\s*[.년]\s*\d{1,2}/.test(candidate.evidence.quote);if(candidate.kind!=='assignment'&&(explicitlyLinkedExclusion||shortDatedExclusion)){candidate.kind='assignment';candidate.priority=Math.min(candidate.priority,80);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.searchEligible=false;candidate.warning='업무에서 배제되었거나 OFF-JOB으로 표시된 기간으로 전체 근속과 구분했습니다.';continue;}
    const eventBoundDurationLiteral=candidate.duration.text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');const eventBoundCurrentCareer=candidate.kind==='total_employment'&&candidate.confidence==='high'&&!/(?:주장|진술)/.test(candidate.evidence.quote)&&new RegExp(`(?:재해|사고|발병|진단)일까지(?:의)?\\s*(?:총\\s*)?(?:근무|재직|종사|업무\\s*수행)?\\s*기간(?:은|는|이|가)?\\s*(?:약\\s*)?${eventBoundDurationLiteral}`).test(candidate.evidence.quote);if(eventBoundCurrentCareer){candidate.kind='current_employment';candidate.priority=Math.max(candidate.priority,185);candidate.primaryEligible=true;candidate.representativeEligible=true;candidate.warning='원문이 재해·발병일까지의 현 근무기간으로 직접 확인한 값입니다.';}
    const sourceStatedAggregatePeer=durations.find(other=>other!==candidate&&other.kind==='total_employment'&&!other.componentMonths?.length&&other.confidence==='high'&&other.primaryEligible!==false&&other.representativeEligible!==false&&candidate.duration.months>=other.duration.months&&candidate.duration.months-other.duration.months<=12&&[...other.evidence.quote.matchAll(new RegExp(durationPattern,'gi'))].some(match=>normalizeArchiveDuration(match[0])?.months===other.duration.months));const sourceStatedAggregate=candidate.kind==='total_employment'&&(candidate.componentMonths?.length??0)>=3&&(candidate.relatedEvidence?.length??0)>=3&&Boolean(sourceStatedAggregatePeer);if(sourceStatedAggregate){candidate.priority=Math.max(candidate.priority,(sourceStatedAggregatePeer?.priority??0)+1);candidate.confidence='high';candidate.primaryEligible=true;candidate.representativeEligible=true;candidate.warning='원문 근무이력 표의 명시 기간을 합산한 전체 경력입니다.';}
    const performedDurationLiteral=candidate.duration.text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');const confirmedPerformedCareer=candidate.kind==='total_employment'&&candidate.confidence==='high'&&!/(?:주장|진술)/.test(candidate.evidence.quote)&&new RegExp(`(?:원고|신청인|청구인|재해자|망인|고인)[^\\n]{0,180}?(?:업무|작업)(?:를|을)?\\s*(?:약\\s*)?${performedDurationLiteral}\\s*(?:동안|간)[^\\n]{0,50}?수행하였(?:음|다)`).test(candidate.evidence.quote);if(confirmedPerformedCareer){const identifiedAsCurrent=searchable.some(section=>new RegExp(`(?:진단일|재해일|발병일)\\s*기준\\s*(?:약\\s*)?${performedDurationLiteral}|(?:현재|현|소속)\\s*사업장[^\\n]{0,220}?(?:약\\s*)?${performedDurationLiteral}`).test(section.text));if(identifiedAsCurrent)candidate.kind='current_employment';candidate.priority=Math.max(candidate.priority,185);candidate.primaryEligible=true;candidate.representativeEligible=true;candidate.warning=identifiedAsCurrent?'원문이 현 사업장의 업무 수행기간으로 직접 확인한 값입니다.':'원문이 직접 확인한 업무 수행기간입니다.';}
    const intermittentDisjointRange=/(?:19|20)\d{2}\s*년경부터[^\n]{0,120}?까지[^\n]{0,120}?(?:19|20)\d{2}\s*년경부터[^\n]{0,120}?까지/.test(candidate.evidence.quote);const exactEntryBoundCandidate=Boolean(candidate.relatedEvidence?.length&&new RegExp(`${dateFragment}[^\\n]{0,100}?(?:입사|채용)`,'i').test(candidate.evidence.quote));if((candidate.kind==='current_employment'||candidate.kind==='total_employment')&&intermittentDisjointRange&&!exactEntryBoundCandidate){candidate.kind='stated';candidate.confidence='low';candidate.priority=Math.min(candidate.priority,52);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.searchEligible=false;candidate.warning='서로 끊어진 복수 근무구간을 연속기간처럼 환산한 당사자 진술이라 참고값으로만 보존했습니다.';continue;}const sameEmployerReassignmentTenure=candidate.kind==='current_employment'&&exactEntryBoundCandidate&&/(?:전환\s*배치|전환배치)[^\n]{0,140}?(?:현재까지|재해|사고|상병|질병|발병|진단)/.test([candidate.evidence,...(candidate.relatedEvidence??[])].map(item=>item.quote).join('\n'));if(sameEmployerReassignmentTenure){candidate.priority=Math.max(candidate.priority,174);candidate.confidence='high';candidate.primaryEligible=true;candidate.representativeEligible=true;candidate.searchEligible=true;candidate.warning='같은 사업장 내 직무 전환을 포함해 입사일부터 재해·발병일까지 계산한 전체 재직기간입니다.';}
    const workplaceTaskDurations=[...candidate.evidence.quote.matchAll(new RegExp(durationPattern,'gi'))].flatMap(match=>{const duration=normalizeArchiveDuration(match[0]);return duration?[duration.months]:[]});const workplaceTaskSeries=/(?:(?:소속|상기|해당|동)\s*사업장|최근에?\s*수행한\s*업무)/.test(candidate.evidence.quote)&&workplaceTaskDurations.length>=2&&workplaceTaskDurations.includes(candidate.duration.months)&&(candidate.evidence.quote.match(/(?:업무|작업|운전직)/g)??[]).length>=2;const candidateTextPattern=candidate.duration.text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');const explicitWorkplaceAggregate=new RegExp(`(?:진단일\\s*기준|총)\\s*(?:약\\s*)?${candidateTextPattern}[^\\n]{0,45}?(?:근무한\\s*이력|근무|재직|직력)|(?:입사|채용)[^\\n,]{0,180}?${candidateTextPattern}[^\\n,]{0,100}?(?:근무|재직|종사|업무를?\\s*수행)|${candidateTextPattern}[^\\n,]{0,120}?(?:업무|작업)[^\\n,]{0,80}?수행한\\s*이력`,'i').test(candidate.evidence.quote);if(workplaceTaskSeries&&!explicitWorkplaceAggregate){candidate.kind='assignment';candidate.priority=Math.min(candidate.priority,120);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='현 사업장 전체 재직 안에 열거된 개별 업무·배치기간입니다.';continue;}
    if(candidate.kind==='stated'&&/객관적\s*(?:인)?\s*자료/.test(candidate.evidence.quote)&&new RegExp(`건설업\\s*보통인부\\s*${candidateTextPattern}\\s*간\\s*(?:근무|재직|종사|수행)`,'i').test(candidate.evidence.quote)){candidate.kind='total_employment';candidate.confidence='high';candidate.priority=Math.max(candidate.priority,171);candidate.primaryEligible=true;candidate.representativeEligible=true;candidate.warning='객관적 자료로 확인된 건설업 보통인부 전체 경력입니다.';continue;}
    if(candidate.kind==='total_employment'&&/이\s*사건\s*업무에\s*종사한\s*사실/.test(candidate.evidence.quote)){candidate.kind='current_employment';candidate.priority=Math.max(candidate.priority,180);candidate.primaryEligible=true;candidate.representativeEligible=true;candidate.warning='원문이 처분 대상 현 업무의 종사기간으로 확인한 값입니다.';continue;}
    if(candidate.kind==='current_employment'&&/(?:다른\s*회사임|실질적으로\s*업무를\s*수행하지는?\s*않|총\s*소득금액)/.test(candidate.evidence.quote)){candidate.kind='prior_employment';candidate.priority=Math.min(candidate.priority,112);candidate.primaryEligible=false;candidate.representativeEligible=false;if(/실질적으로\s*업무를\s*수행하지는?\s*않|총\s*소득금액/.test(candidate.evidence.quote))candidate.searchEligible=false;candidate.warning='현 사업장과 다른 과거 이력으로 대표 근속과 구분했습니다.';continue;}
    const candidateClaimLiteral=candidate.duration.text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');const candidateClaimExpression=new RegExp(`(?:총\\s*(?:건설현장\\s*)?(?:근무\\s*)?경력[^\\n]{0,45}?${candidateClaimLiteral}[^\\n]{0,20}?임을\\s*주장|실제\\s*근무[^\\n]{0,100}?${candidateClaimLiteral}[^\\n]{0,50}?주장)`).test(candidate.evidence.quote);if((candidate.kind==='current_employment'||candidate.kind==='total_employment')&&candidateClaimExpression){candidate.kind='stated';candidate.confidence='low';candidate.priority=Math.min(candidate.priority,70);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='원문에서 당사자 주장으로만 제시된 근무기간입니다.';continue;}
    const directClaimForCandidate=new RegExp(`(?:재해자|신청인|청구인)[^\\n]{0,260}?${candidateClaimLiteral}[^\\n]{0,260}?주장(?:이다|이지만|하지만|하나|하였|했|하며|하고|한다|[\\s.,，]|$)`).test(candidate.evidence.quote);if(candidate.kind==='stated'&&directClaimForCandidate){candidate.confidence='low';candidate.priority=Math.min(candidate.priority,55);candidate.warning='원문에서 당사자 주장으로 제시된 근무기간입니다.';continue;}
    const directlyAssertedWorkMatch=new RegExp(candidateClaimLiteral+'[^\\n]{0,100}?(?:근무|재직|종사|수행)[^\\n]{0,50}?다고\\s*주장').exec(candidate.evidence.quote);if((candidate.kind==='current_employment'||candidate.kind==='total_employment')&&directlyAssertedWorkMatch&&!/(?:확인|인정)/.test(directlyAssertedWorkMatch[0])){candidate.kind='stated';candidate.confidence='low';candidate.priority=Math.min(candidate.priority,55);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='원문에서 당사자 주장으로 제시된 근무기간입니다.';continue;}
    const explicitPriorMarkerIndex=candidate.evidence.quote.search(/(?:입사|채용)(?:하기)?\s*(?:이전|전)|(?:현\s*사업장|이\s*사건|해당|위)\s*(?:업무\s*수행\s*)?이전/);const candidateDurationIndex=candidate.evidence.quote.indexOf(candidate.duration.text);const matchingPriorRange=explicitPriorMarkerIndex>=0&&[...candidate.evidence.quote.matchAll(new RegExp('('+flexibleDateFragment+')\\s*(?:경\\s*)?(?:부터|~|∼|～)\\s*('+flexibleDateFragment+')','gi'))].some(match=>{if((match.index??0)<explicitPriorMarkerIndex)return false;const range=normalizedWorkRange(match[1]??'',match[2]??'');return range?.duration.months===candidate.duration.months;});const directPriorRangeEvidence=/^\s*○?\s*(?:신청인(?:의|은)?\s*)?(?:입사|채용)(?:하기)?\s*(?:이전|전)\s*(?:근무력|근무이력|직력)/.test(candidate.evidence.quote);const explicitCurrentWorkplacePriorDuration=candidate.kind==='total_employment'&&/(?:현\s*사업장|현\s*직장)\s*이전(?:에도)?[^\n]{0,100}$/.test(candidate.evidence.quote.slice(0,Math.max(0,candidateDurationIndex)));if((candidate.kind==='current_employment'||explicitCurrentWorkplacePriorDuration)&&explicitPriorMarkerIndex>=0&&(candidateDurationIndex>explicitPriorMarkerIndex||directPriorRangeEvidence||matchingPriorRange)){candidate.kind='prior_employment';candidate.priority=Math.min(candidate.priority,118);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='같은 문장 안에서 입사·처분 대상 업무 이전 경력으로 명시된 기간입니다.';continue;}
    if((candidate.kind==='current_employment'||candidate.kind==='total_employment')&&/(?:상기|위)\s*근무력\s*이외에[^\n]{0,200}?진술/.test(candidate.evidence.quote)){candidate.kind='stated';candidate.confidence='low';candidate.priority=Math.min(candidate.priority,70);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='주된 근무력 이외의 세부 직무를 당사자 진술로 제시한 기간입니다.';continue;}
    const explicitTotalInEvidence=[...candidate.evidence.quote.matchAll(new RegExp(`총\\s*(?:약\\s*)?(${durationPattern})`,'gi'))].flatMap(match=>{const index=match.index??0;const context=candidate.evidence.quote.slice(Math.max(0,index-80),Math.min(candidate.evidence.quote.length,index+match[0].length+50));if(/(?:주장|진술)/.test(context))return[];const duration=normalizeArchiveDuration(match[1]);return duration?[duration.months]:[];});if((candidate.kind==='current_employment'||candidate.kind==='total_employment')&&explicitTotalInEvidence.some(months=>months>candidate.duration.months)){candidate.kind='assignment';candidate.priority=Math.min(candidate.priority,116);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='같은 문장에 명시된 총경력 안의 개별 업무·사업장 기간입니다.';continue;}
    const multipleRoleDurations=[...candidate.evidence.quote.matchAll(new RegExp(durationPattern,'gi'))].length>=2&&new RegExp(`(?:${occupationEnding}|조리사|조리원)\\s*${candidateTextPattern}`).test(candidate.evidence.quote);if((candidate.kind==='current_employment'||candidate.kind==='total_employment')&&multipleRoleDurations){candidate.kind='assignment';candidate.priority=Math.min(candidate.priority,116);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='전체 경력 안에 열거된 직종·직무별 세부 기간입니다.';continue;}
    const durationBeforeLaterCareer=candidate.evidence.quote.indexOf(candidate.duration.text);const laterCareerMarker=durationBeforeLaterCareer>=0?candidate.evidence.quote.indexOf('이후',durationBeforeLaterCareer+candidate.duration.text.length):-1;const durationIsExplicitTotal=durationBeforeLaterCareer>=0&&/총\s*$/.test(candidate.evidence.quote.slice(Math.max(0,durationBeforeLaterCareer-30),durationBeforeLaterCareer));if((candidate.kind==='current_employment'||candidate.kind==='total_employment')&&!durationIsExplicitTotal&&durationBeforeLaterCareer>=0&&laterCareerMarker>durationBeforeLaterCareer&&new RegExp(`${durationPattern}[^\\n]{0,100}?(?:근무|재직|종사|업무|작업)`).test(candidate.evidence.quote.slice(laterCareerMarker))){candidate.kind='prior_employment';candidate.priority=Math.min(candidate.priority,118);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='후속 현 직력보다 앞에 기재된 과거 근무기간입니다.';continue;}
    const closedHistoricalComponent=candidate.kind==='current_employment'&&durationRangeSignature(candidate)!==null&&durations.some(other=>{if(other===candidate||other.kind!=='total_employment'||other.priority<178||other.duration.months<=candidate.duration.months)return false;const literal=other.duration.text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');return new RegExp(`(?:^|\\D)${literal}(?:$|\\D)`).test(other.evidence.quote);});if(closedHistoricalComponent){candidate.kind='prior_employment';candidate.priority=Math.min(candidate.priority,118);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='원문 전체 직업력에 포함된 종료일이 있는 개별 과거 근무기간입니다.';continue;}
    if(candidate.kind==='current_employment'&&/(?:공단|노동보험|고용보험)\s*(?:전산자료상\s*)?직력정보상/.test(candidate.evidence.quote)){candidate.kind='prior_employment';candidate.priority=Math.min(candidate.priority,118);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='공식 직력정보에 열거된 과거 개별 근무기간입니다.';continue;}
    if(candidate.kind==='current_employment'&&/(?:입사|채용)(?:하기)?\s*(?:이전|전)\s*고용보험\s*자료/.test(candidate.evidence.quote)){candidate.kind='prior_employment';candidate.priority=Math.min(candidate.priority,118);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='입사 이전 고용보험 자료에서 확인된 과거 근무기간입니다.';continue;}
    if(candidate.kind==='current_employment'&&/(?:업무대체자|대체\s*근무|동료[^\n]{0,80}?대신하여[^\n]{0,80}?업무)/.test(candidate.evidence.quote)){candidate.kind='assignment';candidate.priority=Math.min(candidate.priority,80);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.searchEligible=false;candidate.warning='일시적인 대체근무·업무강도 관찰기간입니다.';continue;}
    if(candidate.kind==='current_employment'&&/(?:근무한\s*바\s*있어[^\n]{0,100}?근무\s*적응|국외\s*근무\s*적응)/.test(candidate.evidence.quote)){candidate.kind='prior_employment';candidate.priority=Math.min(candidate.priority,112);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='현재 사건 이전의 적응 경험으로 언급된 과거 근무기간입니다.';continue;}
    const toolUseDuration=new RegExp(`(?:그라인더|공구|장비|기계|도구)[^\\n]{0,80}?(?:사용|운용|가동)[^\\n]{0,35}?${durationPattern}`,'i').test(candidate.evidence.quote);if(toolUseDuration){candidate.kind='assignment';candidate.priority=Math.min(candidate.priority,72);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.searchEligible=false;candidate.warning='공구·장비 사용기간으로 전체 근속 및 근속 검색과 구분했습니다.';continue;}
    const claimantPastCareerEvidence=/(?:과거|이전)\s*(?:직력|직업력|근무이력|경력)에\s*대해[^\n]{0,320}?(?:종사|근무|재직)했다고/.test(candidate.evidence.quote);
    if((candidate.kind==='current_employment'||candidate.kind==='total_employment')&&claimantPastCareerEvidence){candidate.kind='stated';candidate.confidence='low';candidate.priority=Math.min(candidate.priority,62);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='당사자가 진술한 과거 세부 직력으로 객관적 총경력 및 현재 사업장 근속과 구분했습니다.';continue;}
    const contextualCareerKind=evidenceCareerKind(candidate);if(candidate.kind==='current_employment'&&contextualCareerKind&&contextualCareerKind!=='current_employment'){candidate.kind=contextualCareerKind;candidate.priority=Math.min(candidate.priority,118);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning=contextualCareerKind==='assignment'?'동일 사업장 안의 개별 업무 배치기간으로 전체 재직 대표값과 구분합니다.':'원문 표에서 이전·과거 직력으로 표시한 개별 근무기간입니다.';continue;}
    const priorOccupationClause=/이전\s*직업의\s*경우\s*[,，:]([\s\S]{0,700}?)\s*의\s*기간\s*동안\s*종사한\s*것으로\s*확인/i.exec(candidate.evidence.quote)?.[1]??'';const candidateDurationLiteral=candidate.duration.text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');if(candidate.kind==='stated'&&priorOccupationClause&&new RegExp(`에\\s*${candidateDurationLiteral}(?:\\s|,|$)`).test(priorOccupationClause)){candidate.kind='prior_employment';candidate.confidence='high';candidate.priority=Math.min(candidate.priority,121);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='원문이 이전 직업의 개별 종사기간으로 명시한 값입니다.';continue;}
    const individuallyListedPriorEvidence=/각각\s*(?:근무|재직|종사)한\s*이력/.test(candidate.evidence.quote);
    if(candidate.kind==='current_employment'&&individuallyListedPriorEvidence){candidate.kind='prior_employment';candidate.priority=Math.min(candidate.priority,118);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='복수 사업장 또는 입사 이전의 개별 과거 근무기간으로 대표 근속과 구분했습니다.';continue;}
    const explicitlyPriorCareerEvidence=/(?:이전|과거)\s*(?:직력|직업력|근무이력|경력)\s*[:：]/.test(candidate.evidence.quote);
    if(candidate.kind==='current_employment'&&explicitlyPriorCareerEvidence){candidate.kind='prior_employment';candidate.priority=Math.min(candidate.priority,118);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='원문이 이전·과거 직력으로 표시한 개별 근무기간입니다.';continue;}
    const certifiedPriorEvidence=/경력증명서/.test(candidate.evidence.quote)&&new RegExp(`(?:${flexibleDateFragment})\\s*(?:경\\s*)?(?:부터|~|∼|～)\\s*(?:${flexibleDateFragment})\\s*(?:경\\s*)?까지`,'i').test(candidate.evidence.quote);
    if(candidate.kind==='current_employment'&&certifiedPriorEvidence){candidate.kind='prior_employment';candidate.priority=Math.min(candidate.priority,118);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='경력증명서의 개별 과거 근무기간으로 전체 경력 합계와 구분했습니다.';continue;}
    const assignmentEvidence=/(?:노동조합|노조\s*(?:활동|전임)|전환\s*배치|배치\s*전환|보강\s*수리\s*공사[^\n]{0,100}?감독|(?:개발\s*기간|사업\s*기간)[^\n]{0,120}?프로젝트|프로젝트[^\n]{0,120}?(?:개발\s*기간|사업\s*기간))/.test(candidate.evidence.quote);
    if(candidate.kind!=='current_employment'||!assignmentEvidence||exactEntryBoundCandidate||candidate.duration.months>=longestCurrentEmploymentMonths)continue;
    candidate.kind='assignment';candidate.priority=Math.min(candidate.priority,99);candidate.primaryEligible=false;candidate.representativeEligible=false;candidate.warning='노조활동·전환배치 등 전체 재직 안의 세부 활동기간으로 대표 근속과 구분했습니다.';
  }
  durations.sort((a,b)=>b.priority-a.priority||durationPrecision(b)-durationPrecision(a));
  const eligibleTenure=durations.find(candidate=>publishableDurationCandidate(candidate)&&candidate.primaryEligible!==false&&candidate.representativeEligible!==false&&!rejectedDurationCandidate(candidate)&&!explicitlyClaimedCandidate(candidate));const componentAggregate=eligibleTenure?durations.find(candidate=>publishableDurationCandidate(candidate)&&candidate.primaryEligible===false&&candidate.representativeEligible!==false&&candidate.priority>=eligibleTenure.priority&&candidate.componentMonths?.includes(eligibleTenure.duration.months)&&!rejectedDurationCandidate(candidate)&&!explicitlyClaimedCandidate(candidate)):null;const tenure=componentAggregate??eligibleTenure??durations.find(candidate=>publishableDurationCandidate(candidate)&&candidate.representativeEligible!==false&&!rejectedDurationCandidate(candidate)&&!explicitlyClaimedCandidate(candidate))??null;
  const sourceQualifiedDurationText=(candidate:DurationCandidate)=>{if(/(?:이상|넘게)$/.test(candidate.duration.text))return candidate.duration.text;const escaped=candidate.duration.text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');const evidence=[candidate.evidence,...(candidate.relatedEvidence??[])].map(item=>item.quote).join('\n');const qualifier=new RegExp(`(?:^|\\D)${escaped}\\s*(이상|넘게)(?:$|\\D)`).exec(evidence)?.[1];return qualifier?`${candidate.duration.text} ${qualifier}`:candidate.duration.text;};
  const numberedPartyKeys=(value:string)=>[...new Set([...value.matchAll(/(?:원고|신청인|청구인|재해자|피재자)\s*(?:제\s*)?(\d{1,2})(?=\s*(?:은|는|이|가|의|에게|을|를))/g)].map(match=>match[1]!))];
  const documentPartyKeys=new Set(searchable.flatMap(section=>numberedPartyKeys(section.text)));const tenurePartyKeys=tenure?numberedPartyKeys(tenure.evidence.quote):[];
  const samePartyOccupation=documentPartyKeys.size>1&&tenurePartyKeys.length===1?occupations.find(candidate=>{const keys=numberedPartyKeys(candidate.evidence.quote);return keys.length===1&&keys[0]===tenurePartyKeys[0]}):undefined;
  const occupationEvidenceIsPrior=(candidate:OccupationCandidate)=>candidate.careerKind==='prior_employment'||/(?:입사(?:하기)?\s*이전|이전\s*(?:근무|직력|직업력)|과거\s*(?:근무|직력|직업력)|(?:이\s*사건|해당|위)\s*업무\s*수행\s*이전)/.test(candidate.evidence.quote)||evidenceCareerKind({duration:{text:'',months:0},kind:'unknown',confidence:'none',priority:0,evidence:candidate.evidence})==='prior_employment';
  const leadingOccupation=occupations[0];const leadingOccupationIsPrior=Boolean(leadingOccupation&&occupationEvidenceIsPrior(leadingOccupation));
  const sameEvidenceOccupation=tenure&&leadingOccupationIsPrior?(occupations.find(candidate=>candidate.evidence.quote===tenure.evidence.quote&&!occupationEvidenceIsPrior(candidate))??occupations.find(candidate=>!occupationEvidenceIsPrior(candidate))):undefined;
  const tenureAlignedOccupation=tenure?occupations.find(candidate=>candidate.tenureMonths===tenure.duration.months&&candidate.priority>=(occupations[0]?.priority??0)):undefined;
  const occupation=documentPartyKeys.size>1?(tenurePartyKeys.length===1?samePartyOccupation??null:null):sameEvidenceOccupation??tenureAlignedOccupation??occupations[0]??null;
  if(tenure?.warning)warnings.push(tenure.warning);
  if(durations.length>1&&tenure&&durations.some(candidate=>candidate!==tenure&&Math.abs(candidate.duration.months-tenure.duration.months)>=12&&candidate.priority>=tenure.priority-20))warnings.push('원문에 서로 다른 근무·노출기간이 있어 우선순위가 가장 높은 근거를 대표값으로 사용했습니다.');
  const workSignals=searchable.some(section=>/(입사|퇴사|근로관계|근무력|직업력|담당업무|직종|종사기간|노출기간)/.test(section.text));
  if(workSignals&&!tenure)warnings.push('근무 관련 내용은 있으나 대표 근무기간을 확정할 직접 근거가 없습니다.');
  if(workSignals&&!occupation)warnings.push('근무 관련 내용은 있으나 직종을 확정할 직접 근거가 없습니다.');
  const tenureCandidateMap=new Map<string,ArchiveTenureCandidate>();
  for(const candidate of durations){
    if(elapsedAfterWorkCandidate(candidate))continue;
    const compensationAdministration=compensationAdministrationCandidate(candidate);
    if((preEventObservationWindow(candidate)||nonEmploymentDurationCandidate(candidate))&&!compensationAdministration)continue;
    if(!publishableDurationCandidate(candidate)&&!compensationAdministration)continue;
    const evidence=[...new Map([candidate.evidence,...(candidate.relatedEvidence??[])].map(item=>[`${item.heading}:${item.quote}`,item])).values()];
    const sourceRange=durationRangeSignature(candidate);const combinedSourceRange=durationCombinedRangeSignature(candidate);const firstSourceDate=normalizeArchiveDateOrMonth(new RegExp(flexibleDateFragment,'i').exec([candidate.evidence,...(candidate.relatedEvidence??[])].map(item=>item.quote).join('\n'))?.[0]??'')?.date??null;const sourceStart=(sourceRange??combinedSourceRange)?.split(':',1)[0]??firstSourceDate;const sourceIdentity=candidate.kind==='current_employment'&&sourceStart?`start:${sourceStart}`:sourceRange??combinedSourceRange??(candidate.kind==='total_employment'?'aggregate':`${candidate.evidence.heading}:${candidate.evidence.quote}`);
    const key=`${candidate.duration.months}:${candidate.kind}:${sourceIdentity}`;
    const isPrimary=candidate===tenure;
    const shortDayOnly=/^(\d{1,2})\s*일$/.exec(candidate.duration.text);const searchableByMonth=!(shortDayOnly&&Number(shortDayOnly[1])<30);
    const sameEvidenceSpecificKind=candidate!==tenure&&durations.some(other=>{if(other===candidate||other.duration.months!==candidate.duration.months||!['prior_employment','assignment'].includes(other.kind))return false;const sameRange=Boolean(durationRangeSignature(candidate)&&durationRangeSignature(candidate)===durationRangeSignature(other));const nestedEvidence=candidate.evidence.quote.includes(other.evidence.quote)||other.evidence.quote.includes(candidate.evidence.quote);return sameRange||nestedEvidence&&(candidate.duration.text===other.duration.text||candidate.evidence.quote.includes(other.duration.text));});if(candidate.kind==='current_employment'&&sameEvidenceSpecificKind)continue;
    const sameEvidencePrior=candidate!==tenure&&durations.some(other=>other!==candidate&&other.duration.months===candidate.duration.months&&other.evidence.quote===candidate.evidence.quote&&other.kind==='prior_employment');if(candidate.kind==='total_employment'&&!candidate.componentMonths?.length&&sameEvidencePrior)continue;
    const calculatedShortDaySuperseded=candidate!==tenure&&/^\d{1,3}\s*일$/.test(candidate.duration.text)&&!candidate.evidence.quote.includes(candidate.duration.text)&&durations.some(other=>other!==candidate&&/^\d{1,3}\s*일$/.test(other.duration.text)&&other.evidence.quote.includes(other.duration.text)&&other.duration.months===candidate.duration.months&&[...candidate.evidence.quote.matchAll(new RegExp(dateFragment,'gi'))].some(date=>other.evidence.quote.includes(date[0])));if(calculatedShortDaySuperseded)continue;
    const serializedDurationText=sourceQualifiedDurationText(candidate);const durationLiteral=serializedDurationText.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');const sourceStatesDuration=new RegExp(`(?:^|\\D)${durationLiteral}(?:$|\\D)`).test(candidate.evidence.quote);const approximateYearCalculation=candidate.warning?.includes('원문 시작일이 연도 단위')||candidate.warning?.includes('연월 또는 연도 단위')&&/(?:19|20)\d{2}\s*년?\s*경?\s*(?:부터|~|∼|～)/.test(candidate.evidence.quote);const basis:ArchiveTenureCandidate['basis']=sourceStatesDuration?'source_stated':candidate.componentMonths?.length?'aggregate_calculated':durationCombinedRangeSignature(candidate)||approximateYearCalculation?'date_calculated':'normalized_source_text';
    const normalizedSourceDuration=[...candidate.evidence.quote.matchAll(new RegExp(durationPattern,'gi'))].some(match=>normalizeArchiveDuration(match[0])?.months===candidate.duration.months);
    const compactYearRange=[...candidate.evidence.quote.matchAll(/((?:19|20)\d{2})\s*년?\s*[~∼～-]\s*(\d{2,4})\s*년/g)].some(match=>{const startYear=Number(match[1]);const rawEnd=Number(match[2]);const endYear=rawEnd<100?Math.floor(startYear/100)*100+rawEnd:rawEnd;return(endYear-startYear)*12===candidate.duration.months;});
    const reportedBasis:ArchiveTenureCandidate['basis']=basis==='normalized_source_text'&&normalizedSourceDuration?'source_stated':basis==='normalized_source_text'&&compactYearRange?'date_calculated':basis;
    const intermittentCalendarEvidence=evidence.some(item=>/총\s*(?:근무|근로|출역)\s*일수/.test(item.quote));const intermittentCalendarAggregate=Boolean(candidate.componentMonths?.length)&&intermittentCalendarEvidence;const intermittentCalendarSpan=reportedBasis==='date_calculated'&&intermittentCalendarEvidence;
    const next:ArchiveTenureCandidate={text:serializedDurationText,months:candidate.duration.months,...(candidate.searchMonths?.length?{searchMonths:candidate.searchMonths}:{}),kind:candidate.kind,basis:reportedBasis,confidence:candidate.confidence,evidence,isPrimary,searchEligible:searchableByMonth&&!rejectedDurationCandidate(candidate)&&!candidate.warning?.includes('판정·결정일')&&!intermittentCalendarAggregate&&!intermittentCalendarSpan&&(reportedBasis!=='normalized_source_text'||isPrimary)&&candidate.searchEligible!==false&&(candidate.searchEligible===true||candidate.priority>=90)};
    const existing=tenureCandidateMap.get(key);const preservesMoreSourcePrecision=/\d+\s*일/.test(next.text)&&!/\d+\s*일/.test(existing?.text??'');
    if(!existing)tenureCandidateMap.set(key,next);
    else{
      const preferNext=next.isPrimary&&!existing.isPrimary||preservesMoreSourcePrecision;const preferred=preferNext?next:existing;
      const mergedEvidence=[...new Map([...existing.evidence,...next.evidence].map(item=>[`${item.heading}:${item.quote}`,item])).values()];
      const mergedSearchMonths=[...new Set([...(existing.searchMonths??[]),...(next.searchMonths??[])])];
      tenureCandidateMap.set(key,{...preferred,evidence:mergedEvidence,isPrimary:existing.isPrimary||next.isPrimary,searchEligible:existing.searchEligible||next.searchEligible,...(mergedSearchMonths.length?{searchMonths:mergedSearchMonths}:{})});
    }
  }
  const serializedTenureCandidates=[...tenureCandidateMap.values()];
  const primaryTenureCandidate=serializedTenureCandidates.find(candidate=>candidate.isPrimary);
  const tenureCandidates=primaryTenureCandidate
    ?[primaryTenureCandidate,...serializedTenureCandidates.filter(candidate=>candidate!==primaryTenureCandidate).slice(0,63)]
    :serializedTenureCandidates.slice(0,64);
  const uniqueEmploymentHistory=[...new Map(employmentHistory.map(period=>[`${period.startDate}:${period.endDate??''}:${period.evidence.heading}:${period.evidence.quote}`,period])).values()];
  return{
    occupation:occupation?.value??null,tenureText:tenure?sourceQualifiedDurationText(tenure):null,tenureBand:tenure?archiveTenureBand(tenure.duration.months):null,
    tenureMonths:tenure?.duration.months??null,tenureKind:tenure?.kind??'unknown',tenureBasis:primaryTenureCandidate?.basis??null,occupationConfidence:occupation?.confidence??'none',tenureConfidence:tenure?.confidence??'none',
    occupationEvidence:occupation?[occupation.evidence]:[],tenureEvidence:tenure?[...new Map([tenure.evidence,...(tenure.relatedEvidence??[])].map(evidence=>[`${evidence.heading}:${evidence.quote}`,evidence])).values()]:[],employmentHistory:uniqueEmploymentHistory.slice(0,40),tenureCandidates,warnings:[...new Set(warnings)]
  };
}

function normalizedCitation(value:string):string{
  return htmlToArchiveText(value).replace(/[「」]/g,'').replace(/\s+/g,' ').trim();
}

export function extractLegalCitations(html:string,reasonText=''):string[]{
  const citations:string[]=[];
  const anchor=/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for(const match of html.matchAll(anchor)){
    let href='';try{href=decodeURIComponent(match[1]??'')}catch{href=match[1]??''}
    const label=normalizedCitation(match[2]??'');
    const lawPath=href.match(/\/법령\/([^/]+)\/(제\d+조(?:의\d+)?(?:\s*제\d+항)?)/);
    const citation=lawPath?`${String(lawPath[1]).replace(/\+/g,' ')} ${String(lawPath[2])}`:label;
    if(/(?:법|령|규칙|규정).*제\d+조|제\d+조/.test(citation))citations.push(citation);
  }
  for(const match of reasonText.matchAll(/(?:「([^」]{2,80})」|([가-힣A-Za-z· ]{2,60}법))\s*(제\d+조(?:의\d+)?(?:\s*제\d+항)?)/g)){
    citations.push(`${match[1]??match[2]} ${match[3]}`.replace(/\s+/g,' ').trim());
  }
  const explicitLaw=citations.map(value=>value.match(/^(.+?법)\s+제\d+조/)?.[1]?.trim()).find(value=>value&&!/^(?:위|같은) 법$/.test(value));
  const resolved=citations.filter(Boolean).map(value=>explicitLaw?value.replace(/^(?:위|같은) 법\s+(제\d+조)/,`${explicitLaw} $1`):value);
  return[...new Set(resolved)].slice(0,24);
}

export const archiveReasonRules=[
  {code:'APPEAL_REJECTED',pattern:/상고.*기각|상고이유|상고심절차/},
  {code:'CAUSATION',pattern:/상당인과|인과관계|업무관련/},
  {code:'WORK_LOAD',pattern:/반복작업|중량물|신체부담|부자연스러운 자세|작업 자세/},
  {code:'ALTERNATIVE_CAUSE',pattern:/퇴행|기왕증|자연경과|업무 외 원인/},
  {code:'MEDICAL_EVIDENCE',pattern:/진단|MRI|의학|소견|영상/},
  {code:'EVIDENCE_GAP',pattern:/자료.{0,8}부족|증거.{0,8}부족|입증.{0,8}부족/},
  {code:'TIMELINE',pattern:/발병|악화|시간적|시점/},
  {code:'WORKER_STATUS',pattern:/근로자|근로관계/},
  {code:'NOISE_EXPOSURE',pattern:/소음|청력|난청/},
  {code:'OVERWORK',pattern:/과로|업무시간|휴일/}
] as const;

export type ArchiveReasonCode=typeof archiveReasonRules[number]['code'];
export type ArchiveTextSegment={key:string;text:string};

// ── 방향 있는 이유 코드 ────────────────────────────────────────────────
// 위 archiveReasonRules 는 쟁점의 「주제」만 잡고 「결론」을 보지 않는다. 그래서
// 「인과관계가 인정된다」와 「인정되지 않는다」가 같은 코드로 묶여, 인정 계열과
// 불인정 계열에서 거의 같은 비율로 나온다(인과관계 72.7% 대 68.5%, 2026-09-02 실측).
// 그 상태로는 「이 조건에서 자주 지는 칸」이 아무 정보도 주지 못한다.
//
// 아래 규칙은 쟁점 단락마다 결론을 함께 읽어 `쟁점_YES` / `쟁점_NO` 로 낸다.
// 같은 실측에서 인과관계는 66.3% 대 3.9%(62.4%p)로 갈렸고, 질병별로도
// 난청은 소음, 뇌심혈관은 과로, 근골격계는 신체부담이 각각 1순위 탈락 사유로 나왔다.
export const archiveIssueRules=[
  {code:'CAUSATION',label:'업무와 상병 사이의 인과관계',pattern:/상당인과관계|인과관계|업무와의?\s*관련성|업무관련성|업무기인성/},
  {code:'WORK_LOAD',label:'신체부담 작업의 정도',pattern:/신체\s*부담|신체부담|부담작업|반복\s*동작|반복작업|중량물|무리한\s*힘|부자연스러운\s*자세|작업\s*자세|과중한\s*작업/},
  {code:'DEGENERATION',label:'퇴행성 변화·기왕증과의 구분',pattern:/퇴행성|퇴행적|기왕증|자연경과|노화|연령\s*증가|기존\s*질환/},
  {code:'OVERWORK',label:'과로·업무시간',pattern:/과로|업무시간|연장근로|야간\s*근무|교대\s*근무|휴일\s*근무|만성적인?\s*과중/},
  {code:'NOISE',label:'소음 노출',pattern:/소음\s*노출|소음작업|85\s*데시벨|85dB|청력\s*손실|난청/},
  {code:'EVIDENCE',label:'입증 자료',pattern:/입증|증명|소명|제출된?\s*자료|객관적\s*자료|근거\s*자료/},
  {code:'WORKER_STATUS',label:'근로자성',pattern:/근로자성|근로자에\s*해당|사용\s*종속|지휘·?감독/},
  {code:'TENURE',label:'종사 기간·노출 기간',pattern:/종사\s*기간|근무\s*기간|노출\s*기간|직력|근속\s*기간/},
  {code:'DIAGNOSIS',label:'상병 확인·의학 자료',pattern:/상병\s*(?:이|은|의)?\s*확인|상병명\s*확인|진단\s*(?:명|의)?\s*확인|영상\s*자료|의무기록/}
] as const;

// 쟁점이 불리하게 갈렸을 때 상담 첫 자리에서 확보해야 할 것.
// 「자주 지는 칸」을 보여 주는 데서 그치면 그래서 무엇을 하라는 말인지가 빠진다.
// 문장은 판단 규칙과 같은 곳에 둔다 — 쟁점이 늘면 확인할 것도 함께 늘어야 한다.
export const archiveIssueChecklist:Record<string,{ask:string;collect:string}>={
  CAUSATION:{ask:'같은 작업을 하는 동료도 같은 증상을 겪었는지, 쉬면 나아지는지 물어봅니다.',collect:'작업 내용과 증상 발생 시점을 잇는 진료기록·동료 진술'},
  WORK_LOAD:{ask:'하루 몇 회·몇 kg·어떤 자세로 하는 작업인지 숫자로 물어봅니다.',collect:'작업 동영상, 중량물 무게, 반복 횟수가 적힌 작업지시서·근무표'},
  DEGENERATION:{ask:'같은 부위를 전에 다치거나 치료받은 적이 있는지 물어봅니다.',collect:'과거 진료기록과 현재 영상자료를 함께 비교할 전문의 소견'},
  OVERWORK:{ask:'발병 전 12주 동안 주당 몇 시간 일했는지, 야간·교대가 있었는지 물어봅니다.',collect:'출퇴근 기록, 임금대장, 근무표'},
  NOISE:{ask:'어떤 기계 옆에서 몇 년, 하루 몇 시간 일했는지와 귀마개 착용 여부를 물어봅니다.',collect:'작업환경측정 결과, 특수건강진단 기록, 순음청력검사'},
  EVIDENCE:{ask:'회사에 남아 있는 기록이 무엇인지, 퇴직한 동료와 연락이 되는지 물어봅니다.',collect:'재직증명·경력증명, 동료 진술서, 사업장 사진'},
  WORKER_STATUS:{ask:'계약 형태와 실제로 누구의 지시를 받았는지 물어봅니다.',collect:'근로계약서, 급여 이체 내역, 지시 내용이 남은 메신저·문자'},
  TENURE:{ask:'해당 작업을 실제로 한 기간과 중간에 다른 일을 한 적이 있는지 물어봅니다.',collect:'고용보험 이력, 4대보험 가입내역, 경력증명서'},
  DIAGNOSIS:{ask:'언제 어느 병원에서 무슨 진단을 받았는지 물어봅니다.',collect:'초진기록지, 영상자료(MRI·X-ray) 원본, 진단서'}
};

export type ArchiveIssueCode=typeof archiveIssueRules[number]['code'];
export type ArchiveIssueVerdict='YES'|'NO';
export type ArchiveIssueFinding={code:ArchiveIssueCode;verdict:ArchiveIssueVerdict;label:string};

const issueNegative=/인정(?:되지|하기|할\s*수)?\s*(?:아니|않|어렵|없)|볼\s*수\s*없|보기\s*어렵|해당하지\s*(?:아니|않)|부족|미달|불충분|미흡|곤란|확인되지\s*(?:아니|않)|낮다고|낮은\s*것으로|없다고\s*판단|아니라고\s*판단/;
const issuePositive=/인정(?:된다|됨|하는|할\s*수\s*있|된다는)|확인된다|확인됨|충분|타당|상당하다|해당한다|있다고\s*판단|높다고|관련성이\s*높/;
// 「…인정된다는 소수 의견이 있으나 …어렵다」처럼 앞절을 뒤집는 접속이 잦다.
// 마지막 절의 결론이 그 단락의 결론이다.
const issueReversal=/(?:있으나|있지만|하나|이나|그러나|그렇지만|반면|다만|하지만)\s*,?\s*/g;

function issueVerdict(segment:string):ArchiveIssueVerdict|null{
  const clauses=segment.split(issueReversal).map(part=>String(part ?? '').trim()).filter(Boolean);
  for(let index=clauses.length-1;index>=0;index-=1){
    const clause=clauses[index] ?? '';
    if(issueNegative.test(clause))return'NO';
    if(issuePositive.test(clause))return'YES';
  }
  return null;
}

// 질병판정위원회 판단문은 쟁점마다 「○」로 단락을 나눈다. 그 표시가 없으면 문장 단위로 본다.
function issueSegments(reason:string):string[]{
  const text=String(reason??'').replace(/\s+/g,' ').trim();
  if(!text)return[];
  const bulleted=text.split(/(?=○|▷)/).map(part=>part.trim()).filter(part=>part.length>=20);
  if(bulleted.length>=2)return bulleted;
  return text.split(/(?<=[다요함음])[.]\s+/).map(part=>part.trim()).filter(part=>part.length>=20);
}

export function inferArchiveIssueFindings(reason:string):ArchiveIssueFinding[]{
  const found=new Map<ArchiveIssueCode,ArchiveIssueVerdict>();
  for(const segment of issueSegments(reason)){
    const verdict=issueVerdict(segment);
    if(!verdict)continue;
    for(const rule of archiveIssueRules){
      if(!rule.pattern.test(segment))continue;
      // 한 문서에서 같은 쟁점이 여러 번 다뤄지면 부정 판단을 우선한다.
      // 「부담은 인정되나 인과관계는 어렵다」에서 그 쟁점의 결론은 부정이다.
      if(found.get(rule.code)==='NO')continue;
      found.set(rule.code,verdict);
    }
  }
  return[...found.entries()].map(([code,verdict])=>({code,verdict,label:archiveIssueRules.find(rule=>rule.code===code)!.label}));
}

export function inferArchiveIssueCodes(reason:string):string[]{
  return inferArchiveIssueFindings(reason).map(finding=>`${finding.code}_${finding.verdict}`);
}

// 산재 사건이라고 청구인이 늘 재해 근로자인 것은 아니다. 보험료 부과·징수, 사업종류 변경,
// 부당이득 환수 사건에서는 **사업주**가 청구인이고, 그때는 「취소 = 청구인 유리」의 뜻이 달라진다.
// 이 사건들이 재해 사건과 같은 통계에 섞이면 상병별 승인률이 오염된다(2026-09-02 검수, 2,174건).
const employerCaseTitle=/보험료|체당금|사업종류|보험관계|개별실적요율|징수처분|징수결정|추징|부당이득|급여액\s*징수|보험가입|사업주/;
const workerCaseTitle=/요양|장해|유족|휴업|상병보상|간병|직업재활|장의비|재요양|추가상병|평균임금|보험금|보험급여|급여\s*(?:부지급|지급|일부)/;

export function archiveClaimantType(
  input:{title?:string|null;benefitType?:string|null;sourceType?:string|null;diseaseId?:string|null}
):'worker'|'employer'|'third_party'|'unknown'{
  const text=`${String(input.title??'')} ${String(input.benefitType??'')}`.replace(/\s+/g,' ');
  const source=String(input.sourceType??'');

  // 공단이 제3자에게 구상하는 사건이다. 청구인이 재해 근로자도 사업주도 아니다.
  if(/구상금|손해배상|부당이득금\s*반환/.test(text)&&/공단|구상/.test(text))return'third_party';

  // 질병판정위원회와 재심사 재결은 정의상 재해 근로자의 급여 신청 사건이다.
  // 이 층은 제목이 상병명이라 급여 어휘가 없어, 제목만 보면 분류가 되지 않는다.
  if(source==='comwel_jilbyung_web'||source==='law_iaciac')return'worker';

  // 「보험료 부과처분」처럼 사업주 사건 어휘가 먼저다. 급여 어휘와 함께 나오면 급여 쪽이 이긴다
  // (예: 「보험급여액 징수처분」은 사업주 대상 징수다).
  if(workerCaseTitle.test(text)&&!employerCaseTitle.test(text))return'worker';
  if(employerCaseTitle.test(text))return'employer';

  // 상병이 분류됐다는 것은 재해 사건이라는 뜻이다.
  if(String(input.diseaseId??''))return'worker';
  return'unknown';
}

export function inferArchiveReasonCodes(text:string):string[]{
  const value=text.replace(/\s+/g,' ');
  return archiveReasonRules.filter(rule=>rule.pattern.test(value)).map(rule=>rule.code);
}

export function segmentArchiveReasoning(text:string):ArchiveTextSegment[]{
  const normalized=text.replace(/\r\n?/g,'\n').replace(/[ \t]+/g,' ').replace(/ *\n */g,'\n').trim();
  if(!normalized)return[];
  const paragraphs=normalized.split(/\n{1,}/).flatMap(paragraph=>{
    const compact=paragraph.trim();
    if(compact.length<=700)return compact?[compact]:[];
    return compact.split(/(?<=[다요됨함음]|[.!?])\s+(?=[가-힣A-Za-z0-9(])/).filter(Boolean);
  });
  const segments:string[]=[];
  for(const paragraph of paragraphs){
    const value=paragraph.trim();if(!value)continue;
    if(value.length<=700){segments.push(value);continue;}
    for(let offset=0;offset<value.length;offset+=650)segments.push(value.slice(offset,offset+700));
  }
  return segments.slice(0,120).map((value,index)=>({key:`reason-${String(index+1).padStart(3,'0')}`,text:value}));
}

export type ParsedArchiveDecision={
  orderText:string;reasoningText:string;legalCitations:string[];reasonCodes:string[];outcome:string|null;decidedOn:string|null;
  occupation:string|null;tenureText:string|null;tenureBand:string|null;documentType:ArchiveDocumentType;
  sections:ArchiveDocumentSection[];majorContentText:string;diseaseProfile:ArchiveDiseaseProfile;workProfile:ArchiveWorkProfile;extractionWarnings:string[];
};

export function parseArchiveDecisionHtml(html:string,currentOutcome?:string|null,context:{decidedOn?:string|null}={}):ParsedArchiveDecision{
  const sanitized=stripHtmlComments(html);const body=decisionBody(sanitized);
  const sections=extractArchiveDocumentSections(body);const sectionText=(key:ArchiveSectionKey)=>sections.find(item=>item.key===key)?.text??'';
  const orderText=(sectionText('order')||htmlToArchiveText(headingSection(body,'주문')||section(body,'주문','이유'))).slice(0,6000);
  const reasoningText=(sectionText('reasoning')||htmlToArchiveText(headingSection(body,'위원회 판단 및 결론')||headingSection(body,'이유'))).replace(/\n\d{4}\s*[.]\s*\d{1,2}\s*[.]\s*\d{1,2}\s*[.]?[\s\S]{0,500}$/,'').trim().slice(0,48000);
  const legalCitations=extractLegalCitations(body,reasoningText);
  const outcome=classifyDecisionOutcome(orderText,currentOutcome);
  const fullText=htmlToArchiveText(sanitized);const labeledDate=new RegExp(`(?:판정일|결정일자|결정일|선고일자|선고일)\\s*(${dateFragment})`,'i').exec(fullText);
  const standaloneDates=[...sanitized.matchAll(/<h[1-6][^>]*>\s*((?:19|20)\d{2}\s*[.]\s*\d{1,2}\s*[.]\s*\d{1,2}\s*[.]?)\s*<\/h[1-6]>/gi)];
  const decidedOn=normalizeArchiveDate(labeledDate?.[1]??context.decidedOn??standaloneDates.at(-1)?.[1]??'');
  const headings=sections.map(item=>item.heading).join(' ');const pageHeading=htmlToArchiveText((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(sanitized)?.[1])??'');
  const documentType:ArchiveDocumentType=/업무상질병판정서|위원회 판단 및 결론/.test(`${pageHeading} ${headings}`)?'disease':/심사결정서/.test(pageHeading)?'review':/(법원|참조조문|참조판례)/.test(`${pageHeading} ${headings}`)?'court':'unknown';
  const majorSections=sections.filter(item=>!['references','other'].includes(item.key));
  const majorContentText=majorSections.map(item=>`[${item.heading}]\n${item.text}`).join('\n\n').trim().slice(0,120000);
  const diseaseProfile=extractArchiveDiseaseProfile(sections);const work=extractArchiveWorkProfile(body,{sections,decidedOn});
  return{orderText,reasoningText,legalCitations,reasonCodes:inferArchiveReasonCodes(majorContentText||`${orderText} ${reasoningText}`),outcome,decidedOn,
    occupation:work.occupation,tenureText:work.tenureText,tenureBand:work.tenureBand,documentType,sections,majorContentText,diseaseProfile,workProfile:work,extractionWarnings:work.warnings};
}

export type ArchiveSummaryInput={
  outcome?:string|null;result?:string|null;disease_name?:string|null;disease_name_ko?:string|null;
  body_part?:string|null;occupation?:string|null;tenure_text?:string|null;tenure_months?:number|null;
  decision_order?:string|null;decision_reason?:string|null;document_type?:string|null;title?:string|null;source_title?:string|null;
};

const summaryText=(value:unknown)=>String(value??'').replace(/\s+/g,' ').trim();

/**
 * 결정서에서 이미 추출해 둔 구조화 값만으로 요약을 조립한다. 생성형 문장을 쓰지 않으므로
 * 같은 자료는 언제 돌려도 같은 요약이 나오고, 모든 조각이 원문 근거로 되짚어진다.
 */
export function archiveStructuredSummary(record:ArchiveSummaryInput):string{
  const parts:string[]=[];
  const outcome=summaryText(record.outcome??record.result);
  if(outcome)parts.push(outcome.slice(0,40));
  const disease=summaryText(record.disease_name_ko)||summaryText(record.disease_name);
  if(disease)parts.push(`상병 ${disease.slice(0,160)}`);
  const bodyPart=summaryText(record.body_part);
  if(bodyPart)parts.push(`부위 ${bodyPart.slice(0,30)}`);
  const occupation=summaryText(record.occupation);
  if(occupation)parts.push(`직종 ${occupation.slice(0,80)}`);
  const tenure=summaryText(record.tenure_text);
  const months=Number.isInteger(record.tenure_months)&&Number(record.tenure_months)>0?Number(record.tenure_months):null;
  if(tenure)parts.push(months?`근속 ${tenure}(${months}개월)`:`근속 ${tenure}`);
  const reason=archiveDecisionKeySentence(record.decision_reason)??archiveDecisionKeySentence(record.decision_order);
  if(reason)parts.push(`요지 ${reason}`);
  if(parts.length>=2)return parts.join(' · ');
  const fallback=summaryText(record.title)||summaryText(record.source_title)||summaryText(record.decision_order).split(/(?<=[.。])s+/)[0]||'';
  return parts.length?[...parts,fallback].filter(Boolean).join(' · '):fallback.slice(0,220);
}

/**
 * 결론 문장을 고른다. 결정서는 앞부분에 원처분 사유를, 뒷부분에 판단·결론을 두므로
 * 뒤에서부터 찾고, 결론을 확정하는 표현이 있는 문장을 접속어만 있는 문장보다 우선한다.
 */
export function archiveDecisionKeySentence(value:unknown,limit=220):string|null{
  const text=summaryText(value);
  if(!text)return null;
  const sentences=text.split(/(?<=[.。])\s+/).map(sentence=>sentence.trim()).filter(sentence=>sentence.length>=12);
  const holding=/(?:이\s*사건\s*처분(?:은|이)\s*(?:위법|적법)|취소(?:되어야|한다|함이|를\s*구)|기각(?:한다|함이)|인용(?:한다|함이)|업무상\s*(?:재해|질병)(?:로|에)?\s*(?:인정|볼\s*수)|상당인과관계(?:가|를)?\s*(?:인정|부정|있다|없다)|인정(?:된다|하기\s*어렵다|할\s*수\s*없다))/;
  const connective=/(?:따라서|그러므로|살피건대|종합하(?:면|여\s*보면)|결론적으로)/;
  const trim=(sentence:string)=>{
    const cleaned=sentence.replace(/\s*[(（]\s*이하[^)）]{0,80}[)）]\s*/g,' ').replace(/\s+/g,' ').trim();
    return cleaned.length>limit?`${cleaned.slice(0,limit-1)}…`:cleaned;
  };
  for(let index=sentences.length-1;index>=0;index-=1)if(holding.test(sentences[index]!))return trim(sentences[index]!);
  for(let index=sentences.length-1;index>=0;index-=1)if(connective.test(sentences[index]!))return trim(sentences[index]!);
  return null;
}

/**
 * 상병명에서 신체 부위를 도출한다. 수집 단계 메타데이터에는 부위가 비어 있거나
 * 상병과 어긋나는 경우가 있어, 원문 상병명을 근거로 부위 검색을 세운다.
 * 라벨은 화면이 이미 쓰는 어휘에 한정한다.
 */
const archiveBodyPartPatterns:Array<[string,RegExp]>=[
  ['어깨',/견관절|견봉|회전근개|극상근|극하근|견갑하근|견쇄|어깨|삼각근|관절와순/],
  ['목',/경추|경부\s*(?:추간판|염좌|통증)|목뼈|목\s*디스크/],
  ['허리',/요추|요부|요천추|허리|천추|추간판\s*탈출(?:증)?\s*\(?\s*[4-5]/],
  ['무릎',/슬관절|슬개(?:골|건)|반월상|무릎|십자인대/],
  ['손목',/수근관|손목|손목터널|삼각섬유연골|요골\s*원위|수근골/],
  ['팔꿈치',/주관절|주두|상과염|팔꿈치/],
  ['손가락',/수지(?!근)|손가락|방아쇠\s*수지|무지\s*[가-힣]{0,4}건/],
  ['발목',/족관절|발목|아킬레스/],
  ['고관절',/고관절|대퇴골두|비구/],
  ['귀',/난청|이명|청력\s*손실|소음성\s*난청/],
  ['폐',/진폐|규폐|석면폐|폐암|천식|만성폐쇄성폐질환|COPD|폐질환|폐기종/i],
  ['심장',/심근경색|협심증|심장정지|심정지|심부전|관상동맥/]
];

/** 상병명이 가리키는 부위를 앞에 나온 순서대로 돌려준다. */
export function archiveBodyPartsFromDisease(diseaseName:unknown):string[]{
  const text=String(diseaseName??'').replace(/\s+/g,' ').trim();
  if(!text)return [];
  const found:Array<{label:string;index:number}>=[];
  for(const [label,pattern] of archiveBodyPartPatterns){
    const match=pattern.exec(text);
    if(match)found.push({label,index:match.index});
  }
  return found.sort((a,b)=>a.index-b.index).map(item=>item.label);
}

/**
 * 수집된 부위가 상병과 맞으면 그대로 두고, 비었거나 어긋나면 상병에서 도출한 값을 쓴다.
 * 상병으로 판정할 수 없으면 수집값을 건드리지 않는다.
 */
export function archiveBodyPartFromDisease(diseaseName:unknown,collected?:unknown):string|null{
  const current=String(collected??'').trim()||null;
  const derived=archiveBodyPartsFromDisease(diseaseName);
  if(!derived.length)return current;
  if(current&&derived.includes(current))return current;
  return derived[0]!;
}
