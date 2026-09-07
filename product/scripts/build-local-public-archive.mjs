import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { archiveBodyPartFromDisease, archiveOutcomeDirection, archiveSearchableTenureMonths, archiveClaimantType, claimantOutcomeDirection, decisionOutcomeFromOrder, inferArchiveIssueCodes, parseArchiveDecisionHtml } from '../packages/domain/src/archiveKnowledge.ts';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const productRoot = path.resolve(scriptDir, '..');
const defaultSourceRoot = path.resolve(productRoot, '..', '운영', 'data', 'precedents');
const defaultOutput = path.resolve(productRoot, '.runtime', 'local', 'public-archive.sqlite3');
const defaultStructuredManifest = path.resolve(productRoot, '.runtime', 'structured-archive-ready.json');
const expectedPublicArchiveRecords = 149008;
const expectedStructureVersion = 'source-parse-v15';
const sourceFiles = [
  'court_scourt.jsonl',
  'court_web.jsonl',
  'court.jsonl',
  'jaesim.jsonl',
  'jaesim_body.jsonl',
  'jilbyung.jsonl',
  'jilbyung_reason.jsonl',
  'simsa.jsonl'
];

const sha = (value) => createHash('sha256').update(value).digest('hex');
const compactText = (value, max = 1800) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const longText = (value, max = 48000) => String(value ?? '')
  .replace(/\r\n?/g, '\n')
  .replace(/[ \t]+/g, ' ')
  .replace(/ *\n */g, '\n')
  .replace(/\n{3,}/g, '\n\n')
  .trim()
  .slice(0, max);
const list = (value, max = 24) => [...new Set((Array.isArray(value) ? value : String(value ?? '').split(/[\n,;]+/))
  .map((item) => compactText(item, 180)).filter(Boolean))].slice(0, max);

const reasonRules = [
  ['APPEAL_REJECTED', /상고.*기각|상고이유|상고심절차/],
  ['CAUSATION', /상당인과|인과관계|업무관련/],
  ['WORK_LOAD', /반복작업|중량물|신체부담|부자연스러운 자세|작업 자세/],
  ['ALTERNATIVE_CAUSE', /퇴행|기왕증|자연경과|업무 외 원인/],
  ['MEDICAL_EVIDENCE', /진단|MRI|의학|소견|영상/],
  ['EVIDENCE_GAP', /자료.{0,8}부족|증거.{0,8}부족|입증.{0,8}부족/],
  ['TIMELINE', /발병|악화|시간적|시점/],
  ['WORKER_STATUS', /근로자|근로관계/],
  ['NOISE_EXPOSURE', /소음|청력|난청/],
  ['OVERWORK', /과로|업무시간|휴일/]
];

function inferReasons(value) {
  return reasonRules.filter(([, pattern]) => pattern.test(value)).map(([code]) => code);
}

function inferLegalCitations(value) {
  return [...new Set([...String(value ?? '').matchAll(/(?:「([^」]{2,80})」|([가-힣A-Za-z· ]{2,60}법))\s*(제\d+조(?:의\d+)?(?:\s*제\d+항)?)/g)]
    .map((match) => `${match[1] ?? match[2]} ${match[3]}`.replace(/\s+/g, ' ').trim()))].slice(0, 24);
}

function inferTenure(...values) {
  const source = values.map((value) => String(value ?? '')).join(' ');
  for (const match of source.matchAll(/(?:약\s*)?(?<!\d)(\d{1,3}(?:\.\d+)?)(?!\d)\s*(년|개월)(?:\s*(?:이상|미만|동안|간))?/g)) {
    const amount = Number(match[1]);
    const unit = match[2];
    if (!Number.isFinite(amount) || amount <= 0 || amount > (unit === '년' ? 80 : 960)) continue;
    const months = Math.round(unit === '년' ? amount * 12 : amount);
    return {
      text: match[0].replace(/\s+/g, ' ').trim(),
      months,
      band: months < 12 ? '1년 미만' : months < 60 ? '1–4년' : months < 120 ? '5–9년' : months < 240 ? '10–19년' : '20년 이상'
    };
  }
  return { text: null, months: null, band: null };
}

const escapeHtml = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/\r\n?/g, '\n').replace(/\n/g, '<br/>');
const readablePlainText = (value) => String(value ?? '').replace(/(?<!\d)([1-9]\d?[.]\s*)(?=[가-힣])/g, '\n$1').replace(/(?<![가-힣])([가나다라마바사아자차카타파하][.]\s*)(?=[가-힣])/g, '\n$1');

export function structureDecisionWork({ decisionOrder, decisionReason, documentSections, outcome, decidedOn }) {
  const sections = Array.isArray(documentSections)
    ? documentSections.filter((section) => section && typeof section === 'object' && String(section.text ?? '').trim())
    : [];
  if (!decisionReason && !decisionOrder && !sections.length) return null;
  const html = sections.length
    ? `<div class="order">${sections.map((section) => `<h1>${escapeHtml(section.heading || section.key || '원문')}</h1><p>${escapeHtml(readablePlainText(section.text))}</p>`).join('')}</div>`
    : `<div class="order"><h1>주문</h1><p>${escapeHtml(readablePlainText(decisionOrder))}</p><h1>이유</h1><p>${escapeHtml(readablePlainText(decisionReason))}</p></div>`;
  return parseArchiveDecisionHtml(html, outcome || null, { decidedOn: decidedOn || null });
}

function asDate(value) {
  const raw = compactText(value, 30);
  if (!raw) return null;
  const match = raw.replace(/\./g, '-').replace(/-+$/, '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!match) return null;
  const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1900 || year > 2100 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function diseaseId(record) {
  const value = compactText(`${record.disease_group ?? ''} ${record.disease_type ?? ''} ${record.disease_name ?? ''} ${record.title ?? ''}`, 500).toLowerCase();
  if (/난청|청력|hearing/.test(value)) return 'hl';
  if (/copd|만성폐쇄성/.test(value)) return 'copd';
  if (/진폐/.test(value)) return 'pneu';
  if (/암|cancer|종양/.test(value)) return 'ca';
  if (/근골|회전근개|척추|요추|경추|어깨|무릎|손목/.test(value)) return 'msk';
  if (/뇌|심혈관|심근|뇌경색/.test(value)) return 'cva';
  if (/정신|우울|적응장애|외상후/.test(value)) return 'mh';
  if (/사고|출퇴근/.test(value)) return 'acc';
  return null;
}

function sourceSite(source) {
  if (['jilbyung', 'comwel_jilbyung_web', '판정례'].includes(source)) return 'comwel_disease';
  if (['simsa', 'comwel_simsa_web'].includes(source)) return 'comwel_review';
  if (['jaesim', 'law_iaciac'].includes(source)) return 'iaciac';
  if (source === 'comwel_court_web') return 'comwel_court';
  return 'law_prec';
}

function publicSourceUrl(record, source, rawId) {
  if (source === 'law_prec' || source === 'law_prec_comwel') return `https://www.law.go.kr/LSW/precInfoP.do?precSeq=${encodeURIComponent(rawId)}`;
  if (source === 'law_iaciac') {
    const query = compactText(record.case_no || record['사건번호'] || rawId, 120);
    return `https://www.law.go.kr/LSW/decsnDocSc.do?menuId=11&subMenuId=713&tabMenuId=715&query=${encodeURIComponent(query)}`;
  }
  return compactText(record.url, 1000) || null;
}

const diseaseSourceTypes = new Set(['jilbyung', 'comwel_jilbyung_web', '판정례']);

export function conciseDiseaseTitle(value) {
  const raw = compactText(value, 2400);
  const parts = raw.split(/\s+\/\s+/).map((part) => part.trim()).filter(Boolean);
  if (parts.length <= 1) return compactText(raw, 500);
  return compactText(`${parts[0]} 외 ${parts.length - 1}개 상병`, 500);
}

function metadataSummary(record, source, rawTitle) {
  if (!diseaseSourceTypes.has(source)) return null;
  const parts = rawTitle.split(/\s+\/\s+/).map((part) => part.trim()).filter(Boolean);
  const category = compactText(record.disease_group || record.disease_type || record.body_part || '업무상 질병', 100);
  const subject = parts.length > 1 ? `${parts.length}개 신청 상병` : '신청 상병';
  // 본문이 없는 자료다. 주문을 읽을 수 없으므로 판단 결과를 말하지 않는다.
  // 사건명에서 뽑은 값을 「판단 결과」로 쓰면 목록 정보가 결정문처럼 읽힌다.
  return `${category} ${subject}에 대한 판정자료입니다. 목록 정보만 수집되어 판단 결과는 확인되지 않았습니다.`;
}

export function inferArchiveBodyPart(record) {
  const explicit = compactText(record.body_part, 120);
  // 상병명이 부위를 특정하면 그것이 1차 근거다. 수집 메타데이터는 비어 있거나 상병과 어긋나는 경우가 있다.
  const fromDisease = archiveBodyPartFromDisease(record.disease_name_ko || record.disease_name, explicit);
  if (fromDisease) return fromDisease;
  if (explicit) return explicit;
  const corpus = compactText([
    record.disease_name_ko, record.disease_name, record.source_title, record.title,
    record.disease_type, record.disease_group, record.body_part,
    longText(record.decision_order, 4000), longText(record.decision_reason, 12000),
    longText(record.major_content_text, 12000),
    ...(Array.isArray(record.document_sections) ? record.document_sections.slice(0, 12).map((section) => longText(section?.text, 2500)) : [])
  ].filter(Boolean).join(' '), 30000);
  const rules = [
    ['목', /경추|목\s*(?:디스크|부위|통증)|경부/],
    ['허리', /요추|허리|요부|요천추/],
    ['어깨', /견관절|회전근개|극상근|극하근|어깨/],
    ['팔꿈치', /주관절|팔꿈치|상과염/],
    ['손목', /수근관|손목|완관절/],
    ['손', /수지|손가락|방아쇠수지|손\s*부위/],
    ['엉덩이', /고관절|둔부|엉덩이/],
    ['무릎', /슬관절|반월상연골|무릎/],
    ['발목', /족관절|발목|아킬레스/],
    ['발', /족부|족지|발가락|발\s*부위/],
    ['귀', /난청|청력|이명|귀\s*부위/],
    ['폐·호흡기', /폐암|진폐|폐질환|호흡기|기관지|COPD|석면폐/i],
    ['뇌', /뇌경색|뇌출혈|뇌혈관|지주막하출혈/],
    ['심장', /심근경색|심장|관상동맥|심혈관/],
    ['정신', /우울|불안장애|적응장애|외상후스트레스|정신질환/]
  ];
  const matched = rules.filter(([, pattern]) => pattern.test(corpus)).map(([label]) => label);
  return matched.length ? matched.slice(0, 6).join('·') : null;
}

const favorableReasonPattern = /(?:업무상\s*(?:질병|재해)[^.!?\n]{0,160}?(?:인정(?:되|된|됨|한다|하였|할)|해당한|해당하)|상당인과관계[^.!?\n]{0,120}?(?:있|인정(?:되|된|됨))|업무관련성[^.!?\n]{0,100}?(?:높|인정(?:되|된|됨))|신체부담[^.!?\n]{0,120}?(?:높|상당)|(?:이\s*사건\s*)?처분[^.!?\n]{0,120}?(?:위법|부당|취소되어야|취소한다)|원심(?:판단|판결)[^.!?\n]{0,160}?위법|이유\s*있[^.!?\n]{0,80}?인용|요양[^.!?\n]{0,80}?승인)/;
// 「자연경과 이상으로 악화」는 업무기인성을 인정하는 문구다. 「자연경과적으로 악화」와 정반대인데
// 낱말만 보고 잡으면 유리한 문장이 불리 칸으로 간다(2026-09-02 검수). 뒤에 「이상」이 오지 않을 때만 센다.
const unfavorableReasonPattern = /(?:업무상\s*(?:질병|재해)[^.!?\n]{0,160}?(?:인정하기\s*어렵|볼\s*수\s*없|해당하지\s*않)|상당인과관계[^.!?\n]{0,120}?(?:없|인정하기\s*어렵)|업무관련성[^.!?\n]{0,100}?(?:낮|없)|(?:자료|증거|입증)[^.!?\n]{0,100}?(?:부족|없)|(?:이\s*사건\s*)?처분[^.!?\n]{0,100}?적법|자연경과(?![^.!?\n]{0,20}이상)|퇴행성|기왕증|불승인|부지급|기각|각하)/;
// 사건별 근거가 하나도 없는 정형문이다. 「자주 지는 칸」에 이런 문장이 뜨면 아무 정보도 주지 못한다.
const boilerplateReasonPattern = /상고심절차에\s*관한\s*특례법|제1심\s*판결의\s*이유|제1심판결의\s*이유|이유\s*기재와\s*같으므로[^.!?\n]{0,20}인용|그대로\s*인용한다|<img|&lt;img|flDownload/;

// 원문이 이미지 스캔뿐인 자료가 있다(재결 층). 태그를 벗기면 남는 글이 없으므로 사유 없음이 된다.
// 태그가 그대로 화면에 뜨는 것보다 「없음」이 정직하다. 사유·관찰 칸에 들어가기 전 공통으로 거른다.
function reasonTextOrNull(value, max = 1800) {
  const stripped = String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;[^&]*&gt;/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped || stripped.length < 12) return '';
  if (boilerplateReasonPattern.test(stripped)) return '';
  return compactText(stripped, max);
}
// 폴백으로 주울 문장은 최소한 쟁점을 말하고 있어야 한다. 사실관계·신원 나열이 근거로 둔갑하는 것을 막는다.
const issueSignalPattern = /상당인과관계|업무관련성|업무상\s*(?:질병|재해)|신체부담|과로|노출|입증|기왕증|퇴행|처분|승인|인정/;
const reasoningSignalPattern = /따라서|그러므로|종합하면|종합하여|판단되|사료되|인정되|확인되|볼\s*수\s*(?:있|없)|어렵다|타당하다/;

export function extractArchiveDecisionFactors(decisionReason, decisionOrder, outcome) {
  const source = longText(decisionReason || decisionOrder, 48000);
  if (!source) return { favorable: null, unfavorable: null };
  const sentences = source.split(/\n+|(?<=[.!?])\s+(?=[가-힣○①-⑳])/)
    .map((value) => compactText(value, 900)).filter((value) => value.length >= 12);
  const favorable = []; const unfavorable = []; const general = [];
  for (const sentence of sentences) {
    // 절차 정형문·원문 인용구·HTML 잔재는 근거가 아니다. 어느 칸에도 넣지 않는다.
    if (boilerplateReasonPattern.test(sentence)) continue;
    if (unfavorableReasonPattern.test(sentence)) unfavorable.push(sentence);
    else if (favorableReasonPattern.test(sentence)) favorable.push(sentence);
    else if (reasoningSignalPattern.test(sentence) && issueSignalPattern.test(sentence)) general.push(sentence);
  }
  const outcomeText = compactText(outcome || decisionOrder, 600);
  const direction = archiveOutcomeDirection(outcomeText);
  const mixed = /일부|부분/.test(outcomeText);
  if (!favorable.length && (direction === 'favorable' || mixed)) favorable.push(...general.slice(-3));
  if (!unfavorable.length && (direction === 'unfavorable' || mixed)) unfavorable.push(...general.slice(-3));
  const compact = (values) => compactText([...new Set(values)].slice(-3).join(' '), 1800) || null;
  return {
    favorable: direction === 'favorable' || mixed ? compact(favorable) : null,
    unfavorable: direction === 'unfavorable' || mixed ? compact(unfavorable) : null
  };
}

function structuredArchiveSummary(record, source, rawTitle, decisionOrder, decisionReason) {
  // finalize 가 구조화 값으로 만든 요약이 있으면 그것이 1차다.
  // 없을 때만 주문·이유 원문으로 물러선다.
  const structured = compactText(record.summary, 2400);
  if (structured) return structured;
  const explicit = record['판결요지'] || record.reason_line || record.why || record.issue || record['판시사항'];
  if (explicit) return compactText(explicit, 2400);
  if (decisionOrder) return compactText(decisionOrder, 2400);
  if (decisionReason) return compactText(decisionReason, 2400);
  if (!diseaseSourceTypes.has(source) && record.disease_name) return compactText(record.disease_name, 2400);
  return metadataSummary(record, source, rawTitle) || compactText(rawTitle, 2400);
}

export function normalizeArchive(record, filename) {
  const source = compactText(record.source || record.origin || path.basename(filename, '.jsonl'), 100);
  const rawId = compactText(record.source_id || record['판례정보일련번호'] || record.case_no || record['사건번호'] || sha(JSON.stringify(record)), 180);
  const stableSourceId = `${source}:${rawId}`;
  const rawTitle = compactText(record.title || record['사건명'] || record.case_no || record['사건번호'] || `${source} 공개자료`, 2400);
  const title = diseaseSourceTypes.has(source) ? conciseDiseaseTitle(rawTitle) : compactText(rawTitle, 500);
  const decisionOrder = longText(record.decision_order || record.order || record['주문'], 6000) || null;
  const decisionReason = longText(record.decision_reason || record.reason || record.why || record['판례내용'] || record['판결요지'], 48000) || null;
  const summary = structuredArchiveSummary(record, source, rawTitle, decisionOrder, decisionReason);
  const decidedOn = asDate(record.decided_on || record['선고일자']);
  const storedWorkProfile = record.work_profile && typeof record.work_profile === 'object' && !Array.isArray(record.work_profile) ? record.work_profile : null;
  const authoritativeStructure = record.structure_version === expectedStructureVersion;
  const parsedDecision = authoritativeStructure || storedWorkProfile?.tenureText || storedWorkProfile?.tenureMonths
    ? null
    // outcome 을 넘기지 않는다. 결과는 파서가 주문에서 직접 읽는다.
    : structureDecisionWork({ decisionOrder, decisionReason, documentSections: record.document_sections, outcome: null, decidedOn });
  const normalizedDecisionOrder = longText(parsedDecision?.orderText, 6000) || decisionOrder || null;
  const normalizedDecisionReason = longText(parsedDecision?.reasoningText, 48000) || decisionReason || null;
  const legalCitations = [...new Set([...list(record.legal_citations), ...list(record['참조조문']), ...(parsedDecision?.legalCitations ?? []), ...inferLegalCitations(`${normalizedDecisionOrder ?? ''} ${normalizedDecisionReason ?? ''}`)])].slice(0, 24);
  // 주제만 잡는 기존 코드에 더해, 쟁점별 결론까지 읽은 방향 코드를 함께 저장한다.
  // 화면의 「자주 지는 칸」은 방향 코드만 센다(주제 코드는 유·불리를 가리지 못한다).
  const issueCodes = inferArchiveIssueCodes(normalizedDecisionReason ?? '');
  const reasonCodes = [...new Set([...list(record.reason_codes), ...(parsedDecision?.reasonCodes ?? []), ...inferReasons(`${normalizedDecisionOrder ?? ''} ${normalizedDecisionReason ?? ''}`), ...issueCodes])].slice(0, 32);
  const workProfile = storedWorkProfile ?? parsedDecision?.workProfile ?? null;
  const tenure = inferTenure(record.tenure_text, record.tenure_years, workProfile?.tenureText);
  const numericTenure = Number(record.tenure_months ?? workProfile?.tenureMonths ?? tenure.months);
  const tenureMonths = Number.isInteger(numericTenure) && numericTenure >= 1 && numericTenure <= 960 ? numericTenure : null;
  const profileMonthValues = workProfile ? archiveSearchableTenureMonths(workProfile) : [];
  const tenureMonthValues = [...new Set((Array.isArray(record.tenure_month_values) && record.tenure_month_values.length ? record.tenure_month_values : profileMonthValues.length ? profileMonthValues : tenureMonths ? [tenureMonths] : []).map(Number).filter((value) => Number.isInteger(value) && value >= 1 && value <= 960))].sort((a, b) => a - b);
  const tenureText = compactText(record.tenure_text, 80) || compactText(workProfile?.tenureText, 80) || tenure.text;
  const tenureBand = compactText(record.tenure_band, 80) || compactText(workProfile?.tenureBand, 80) || tenure.band;
  const occupation = compactText(record.occupation ?? workProfile?.occupation, 160) || null;
  const bodyPart = inferArchiveBodyPart(record);
  // 유리·불리 사유를 가르는 기준도 주문에서 읽은 결과여야 한다.
  // 사건명에서 온 값을 쓰면 기각된 건에 「승인 사유」가 채워진다.
  const resolvedOutcome = decisionOutcomeFromOrder(normalizedDecisionOrder);
  const decisionFactors = extractArchiveDecisionFactors(normalizedDecisionReason, normalizedDecisionOrder, resolvedOutcome);
  const documentSections = parsedDecision?.sections ?? (Array.isArray(record.document_sections) ? record.document_sections : []);
  const majorDocumentSections = documentSections.filter((section) => section && typeof section === 'object'
    && !['order', 'reasoning', 'references', 'other'].includes(String(section.key ?? '')));
  // 큰 원문은 전용 열에 한 번만 저장합니다. payload에는 검색·표시에 필요한
  // 추가 구조만 남겨 설치 DB가 같은 본문을 중복 보관하지 않게 합니다.
  const sourcePayload = Object.fromEntries(Object.entries({
    layer: record.layer ?? null,
    year: record.year ?? null,
    category: record.category ?? null,
    instance: record.instance ?? null,
    data_from: record.data_from ?? null,
    case_type: record.case_type ?? null,
    issue: record.issue ?? record['판시사항'] ?? null,
    conditions: Array.isArray(record.conditions) ? record.conditions : null,
    source_title: record.source_title ?? rawTitle ?? null,
    // 수집 단계에서 사건명으로 채운 값. 결정이 아니라 청구 취지이므로 outcome 으로 쓰지 않는다.
    claimed_result: compactText(record.result || record.decision || record['판결유형'], 80) || null,
    occupation,
    tenure_text: tenureText,
    tenure_band: tenureBand,
    source_fields: Object.keys(record).sort()
  }).filter(([, value]) => value !== null && value !== undefined));
  return {
    archive_id: `public:${stableSourceId}`,
    source_layer: 'public',
    source_type: source,
    source_site: sourceSite(source),
    source_id: stableSourceId,
    title,
    summary,
    disease_id: diseaseId(record),
    disease_name: compactText(record.disease_name, 500) || null,
    disease_name_ko: compactText(record.disease_name_ko || (diseaseSourceTypes.has(source) ? rawTitle : null), 500) || null,
    disease_type: compactText(record.disease_type, 180) || null,
    disease_group: compactText(record.disease_group, 180) || null,
    claimant_name_status: compactText(record.claimant_name_status, 100) || null,
    body_part: bodyPart,
    // 결과는 주문에서만 읽는다. record.result 는 수집 단계에서 사건명으로 채운 값이라
    // 청구 취지(「○○처분취소」)를 결정으로 착각하게 만든다. 원래 값은 payload 의
    // claimed_result 로 보존해 화면이 「청구 취지」로 구분해 보여 줄 수 있게 한다.
    outcome: compactText(resolvedOutcome, 80) || null,
    reason_codes_json: JSON.stringify(reasonCodes),
    reviewed: 0,
    source_url: publicSourceUrl(record, source, rawId),
    case_no: compactText(record.case_no || record['사건번호'], 120) || null,
    decided_on: decidedOn,
    court: compactText(record.court || record.agency || record['법원명'], 160) || null,
    benefit_type: compactText(record.benefit_type, 120) || null,
    license: compactText(record.license, 80) || null,
    collected_at: asDate(record.fetched_at || record.updated_at),
    occupation,
    tenure_band: tenureBand,
    tenure_text: tenureText,
    tenure_months: tenureMonths,
    tenure_month_values_json: JSON.stringify(tenureMonthValues),
    watch: compactText(record.watch, 1200) || null,
    why_win: reasonTextOrNull(record.why_win) || decisionFactors.favorable,
    why_lose: reasonTextOrNull(record.why_lose) || decisionFactors.unfavorable,
    decision_order: normalizedDecisionOrder,
    decision_reason: normalizedDecisionReason,
    legal_citations_json: JSON.stringify(legalCitations),
    content_status: normalizedDecisionReason || normalizedDecisionOrder ? 'source_extracted' : 'metadata_only',
    card_type: compactText(record.card_type, 120) || null,
    // 청구인이 재해 근로자인지 사업주인지. 보험료·징수 사건이 상병별 승인률에 섞이면 통계가 오염된다.
    claimant_type: archiveClaimantType({ title: rawTitle, benefitType: record.benefit_type, sourceType: source, diseaseId: diseaseId(record) }),
    procedure_stage: compactText(record.procedure_stage || record.layer, 120) || null,
    document_sections_json: JSON.stringify(majorDocumentSections),
    work_profile_json: JSON.stringify(workProfile ?? {}),
    extraction_warnings_json: JSON.stringify([...new Set([...(Array.isArray(record.extraction_warnings) ? record.extraction_warnings.map(String) : []), ...(parsedDecision?.extractionWarnings ?? [])])]),
    structure_version: compactText(record.structure_version, 120) || (parsedDecision ? 'source-parse-v15' : null),
    fetch_status: compactText(record.fetch_status, 80) || null,
    source_http_status: Number.isInteger(Number(record.source_http_status)) ? Number(record.source_http_status) : null,
    payload_json: JSON.stringify(sourcePayload),
    // 값은 columns 순서가 아니라 이 객체의 속성 순서로 바인딩된다. 순서를 맞춰 끝에 둔다.
    has_reason: normalizedDecisionReason ? 1 : 0,
    has_legal: legalCitations.length ? 1 : 0
  };
}

// 판단 쟁점 색인을 채운다. 전체 재구축과, 이미 만들어 둔 아카이브에 색인만 얹는 경우가 같은 코드를 쓴다.
// 두 벌로 두면 한쪽만 고쳐지고 나머지가 옛 규칙으로 색인된다.
function buildReasonIndex(db) {
  db.exec('DROP INDEX IF EXISTS archive_reason_code_idx');
  db.exec('DROP INDEX IF EXISTS archive_reason_item_idx');
  db.exec('DROP INDEX IF EXISTS archive_reason_item_code_idx');
  db.exec('CREATE TABLE IF NOT EXISTS archive_reason (archive_id TEXT NOT NULL, code TEXT NOT NULL)');
  db.exec('DELETE FROM archive_reason');
  db.exec(`INSERT INTO archive_reason(archive_id, code)
    SELECT a.archive_id, code.value FROM archive_item a, json_each(a.reason_codes_json) code
    WHERE json_valid(a.reason_codes_json) AND code.value IS NOT NULL AND code.value<>''`);
  db.exec('CREATE INDEX archive_reason_code_idx ON archive_reason(code, archive_id)');
  // 조건에 맞는 archive_id 로 쟁점을 모을 때 code 까지 인덱스에서 읽는다.
  // archive_id 만 있으면 행마다 본문 표를 다시 읽어 149,008건 화면에서 수 초가 걸린다.
  db.exec('CREATE INDEX archive_reason_item_code_idx ON archive_reason(archive_id, code)');
  return Number(db.prepare('SELECT COUNT(*) AS count FROM archive_reason').get().count);
}

const schema = `
  PRAGMA journal_mode=DELETE;
  PRAGMA synchronous=OFF;
  CREATE TABLE archive_item (
    archive_id TEXT PRIMARY KEY, source_layer TEXT NOT NULL, source_type TEXT NOT NULL, source_site TEXT NOT NULL,
    source_id TEXT NOT NULL UNIQUE, title TEXT NOT NULL, summary TEXT NOT NULL, disease_id TEXT, disease_name TEXT,
    disease_name_ko TEXT, disease_type TEXT, disease_group TEXT, claimant_name_status TEXT, body_part TEXT, outcome TEXT,
    reason_codes_json TEXT NOT NULL DEFAULT '[]', reviewed INTEGER NOT NULL DEFAULT 0, source_url TEXT, case_no TEXT,
    decided_on TEXT, court TEXT, benefit_type TEXT, license TEXT, collected_at TEXT, occupation TEXT, tenure_band TEXT,
    tenure_text TEXT, tenure_months INTEGER, tenure_month_values_json TEXT NOT NULL DEFAULT '[]', watch TEXT, why_win TEXT,
    why_lose TEXT, decision_order TEXT, decision_reason TEXT, legal_citations_json TEXT NOT NULL DEFAULT '[]',
    content_status TEXT NOT NULL, card_type TEXT, procedure_stage TEXT, claimant_type TEXT, document_sections_json TEXT NOT NULL DEFAULT '[]',
    work_profile_json TEXT NOT NULL DEFAULT '{}', extraction_warnings_json TEXT NOT NULL DEFAULT '[]', structure_version TEXT,
    fetch_status TEXT, source_http_status INTEGER, payload_json TEXT NOT NULL,
    -- 화면 상단 집계가 판단 이유·법령 인용의 유무만 보므로, 본문을 읽지 않도록 표식을 저장한다.
    has_reason INTEGER NOT NULL DEFAULT 0, has_legal INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX archive_source_site_idx ON archive_item(source_site);
  CREATE INDEX archive_disease_idx ON archive_item(disease_id);
  CREATE INDEX archive_body_part_idx ON archive_item(body_part);
  CREATE INDEX archive_tenure_band_idx ON archive_item(tenure_band);
  CREATE INDEX archive_outcome_idx ON archive_item(outcome);
  CREATE INDEX archive_benefit_idx ON archive_item(benefit_type);
  CREATE INDEX archive_decided_idx ON archive_item(decided_on DESC);
  -- 아카이브 화면이 처음 여는 정렬. 인덱스가 없으면 149,008건을 매번 전량 정렬해 19초가 걸린다.
  CREATE INDEX archive_sort_idx ON archive_item((CASE WHEN decision_reason IS NULL OR decision_reason='' THEN 1 ELSE 0 END), COALESCE(decided_on,collected_at) DESC, title);
  -- 화면 좌측 분류 집계가 쓰는 열. 인덱스가 없으면 집계 하나에 10~15초가 걸린다.
  CREATE INDEX archive_stage_idx ON archive_item(procedure_stage);
  CREATE INDEX archive_content_status_idx ON archive_item(content_status);
  CREATE INDEX archive_source_type_idx ON archive_item(source_type);
  CREATE INDEX archive_card_type_idx ON archive_item(card_type);
  CREATE INDEX archive_summary_idx ON archive_item(reviewed, content_status, has_reason, has_legal, outcome);
  -- 근속 개월 검색용 색인 표. 자료 하나가 여러 근속 후보를 가질 수 있다.
  CREATE TABLE archive_tenure_month (archive_id TEXT NOT NULL, months INTEGER NOT NULL);
  CREATE INDEX archive_tenure_month_idx ON archive_tenure_month(months, archive_id);
  -- 판단 쟁점 색인 표. 이유 코드는 JSON 배열이라 그대로 집계하면 5초가 넘어 화면 필터로 못 쓴다.
  -- 펼쳐서 색인해 두면 같은 집계가 0.2초로 끝난다.
  CREATE TABLE archive_reason (archive_id TEXT NOT NULL, code TEXT NOT NULL);
  -- 목록 정렬과 좌측 분류 집계 전용 동반 표. rowid 를 본문 표와 맞춰 전문검색 조인을 그대로 쓴다.
  CREATE TABLE archive_facet (
    rowid_ref INTEGER PRIMARY KEY, archive_id TEXT NOT NULL, source_layer TEXT, source_type TEXT, source_site TEXT,
    title TEXT, disease_id TEXT, body_part TEXT, outcome TEXT, reviewed INTEGER, case_no TEXT,
    decided_on TEXT, collected_at TEXT, benefit_type TEXT, content_status TEXT, card_type TEXT,
    procedure_stage TEXT, claimant_type TEXT, tenure_band TEXT, tenure_months INTEGER, has_reason INTEGER, has_legal INTEGER
  );
`;

const columns = [
  'archive_id', 'source_layer', 'source_type', 'source_site', 'source_id', 'title', 'summary', 'disease_id', 'disease_name',
  'disease_name_ko', 'disease_type', 'disease_group', 'claimant_name_status', 'body_part', 'outcome', 'reason_codes_json',
  'reviewed', 'source_url', 'case_no', 'decided_on', 'court', 'benefit_type', 'license', 'collected_at', 'occupation',
  'tenure_band', 'tenure_text', 'tenure_months', 'tenure_month_values_json', 'watch', 'why_win', 'why_lose', 'decision_order',
  'decision_reason', 'legal_citations_json', 'content_status', 'card_type', 'claimant_type', 'procedure_stage', 'document_sections_json',
  'work_profile_json', 'extraction_warnings_json', 'structure_version', 'fetch_status', 'source_http_status', 'payload_json', 'has_reason', 'has_legal'
];

function nonEmptyMerge(column) {
  return `${column}=CASE WHEN excluded.${column} IS NOT NULL AND excluded.${column}<>'' AND excluded.${column}<>'[]' AND excluded.${column}<>'{}' THEN excluded.${column} ELSE archive_item.${column} END`;
}

export function structuredConflictAssignment(column) {
  // 구조화 산출물에는 원문에서만 제공되는 법원/기관 메타데이터가 없을 수 있습니다.
  // 구조화 핵심 필드는 권위값으로 교체하되, 원자료 전용 메타정보는 보존합니다.
  if (column === 'court') return nonEmptyMerge(column);
  if (column === 'payload_json') return `${column}=json_patch(archive_item.${column},excluded.${column})`;
  return `${column}=excluded.${column}`;
}

async function importJsonlFile(db, filename, insert, { hash = false } = {}) {
  if (!existsSync(filename)) return 0;
  const stream = createReadStream(filename, { encoding: 'utf8' });
  const contentHash = hash ? createHash('sha256') : null;
  if (contentHash) stream.on('data', (chunk) => contentHash.update(chunk));
  const input = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let count = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for await (const line of input) {
      if (!line.trim()) continue;
      const row = normalizeArchive(JSON.parse(line), filename);
      // 값을 순서로 넣으므로 레코드의 키 순서와 columns 배열이 어긋나면 엉뚱한 칸에 저장된다.
      // 개수까지 같으면 오류도 안 나고 조용히 오염되므로 첫 줄에서 순서를 대조한다.
      if (count === 0) {
        const keys = Object.keys(row);
        const mismatch = keys.length !== columns.length
          ? `개수 ${keys.length} ≠ ${columns.length}`
          : keys.map((key, index) => (key === columns[index] ? null : `${index}: ${key} ≠ ${columns[index]}`)).filter(Boolean)[0];
        if (mismatch) throw new Error(`ARCHIVE_COLUMN_ORDER_MISMATCH:${mismatch}`);
      }
      insert.run(...Object.values(row));
      count += 1;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const result = {
    count,
    bytes: statSync(filename).size,
    sha256: contentHash?.digest('hex') ?? null
  };
  process.stdout.write(`public archive ${path.basename(filename)}: ${count.toLocaleString('en-US')} lines\n`);
  return result;
}

async function importJsonl(db, sourceRoot, name, insert) {
  const result = await importJsonlFile(db, path.join(sourceRoot, name), insert);
  return typeof result === 'number' ? result : result.count;
}

export function loadStructuredArchiveManifest(manifestPath = defaultStructuredManifest, { required = true } = {}) {
  const resolvedManifest = path.resolve(manifestPath);
  if (!existsSync(resolvedManifest)) {
    if (!required) return null;
    throw new Error(`STRUCTURED_ARCHIVE_MANIFEST_MISSING:${resolvedManifest}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(resolvedManifest, 'utf8'));
  } catch (error) {
    throw new Error(`STRUCTURED_ARCHIVE_MANIFEST_INVALID:${resolvedManifest}:${error instanceof Error ? error.message : String(error)}`);
  }
  const inputValue = String(manifest.input_file ?? '').trim();
  const qualityReportValue = String(manifest.quality_report ?? '').trim();
  const auditSummaryValue = String(manifest.audit_summary ?? '').trim();
  const auditResultsValue = String(manifest.audit_results ?? '').trim();
  const input = inputValue ? path.resolve(inputValue) : '';
  const qualityReport = qualityReportValue ? path.resolve(qualityReportValue) : '';
  const auditSummary = auditSummaryValue ? path.resolve(auditSummaryValue) : '';
  const auditResults = auditResultsValue ? path.resolve(auditResultsValue) : '';
  const unauditedChannel = manifest.release_channel === 'v1-unaudited';
  const manifestRecords = Number(manifest.records);
  const expectedRecordsForChannel = unauditedChannel ? manifestRecords : expectedPublicArchiveRecords;
  const invalid = manifest.schema_version !== 2
    || manifest.status !== (unauditedChannel ? 'quality-verified-unaudited' : 'quality-and-ox-audited')
    || manifest.structure_version !== expectedStructureVersion
    || !Number.isInteger(manifestRecords) || manifestRecords < 1
    || manifestRecords !== expectedRecordsForChannel
    || Number(manifest.quality_violation_total) !== 0
    || manifest.record_count_matches !== true
    || (!unauditedChannel && (Number(manifest.audit_records) !== 1000
      || Number(manifest.audit_fix_records) !== 0
      || Number(manifest.audit_uncertain_records) !== 0
      || !String(manifest.audit_model ?? '').trim()
      || !/^[0-9a-f]{64}$/i.test(String(manifest.audit_results_sha256 ?? ''))
      || !auditSummaryValue || !auditResultsValue))
    || !/^[0-9a-f]{64}$/i.test(String(manifest.sha256 ?? ''))
    || !inputValue || !qualityReportValue;
  if (invalid) throw new Error(`STRUCTURED_ARCHIVE_MANIFEST_CONTRACT_INVALID:${resolvedManifest}`);
  if (!existsSync(input)) throw new Error(`STRUCTURED_ARCHIVE_INPUT_MISSING:${input}`);
  if (!existsSync(qualityReport)) throw new Error(`STRUCTURED_ARCHIVE_QUALITY_REPORT_MISSING:${qualityReport}`);
  if (!unauditedChannel && !existsSync(auditSummary)) throw new Error(`STRUCTURED_ARCHIVE_AUDIT_SUMMARY_MISSING:${auditSummary}`);
  if (!unauditedChannel && !existsSync(auditResults)) throw new Error(`STRUCTURED_ARCHIVE_AUDIT_RESULTS_MISSING:${auditResults}`);
  const inputStat = statSync(input);
  if (inputStat.size !== Number(manifest.bytes)) throw new Error(`STRUCTURED_ARCHIVE_SIZE_MISMATCH:${inputStat.size}/${manifest.bytes}`);
  let auditResultsText = '';
  if (!unauditedChannel) {
    const auditResultsStat = statSync(auditResults);
    if (auditResultsStat.size !== Number(manifest.audit_results_bytes)) throw new Error(`STRUCTURED_ARCHIVE_AUDIT_SIZE_MISMATCH:${auditResultsStat.size}/${manifest.audit_results_bytes}`);
    auditResultsText = readFileSync(auditResults, 'utf8');
    if (sha(auditResultsText) !== manifest.audit_results_sha256) throw new Error(`STRUCTURED_ARCHIVE_AUDIT_HASH_MISMATCH:${auditResults}`);
  }
  let quality;
  try {
    quality = JSON.parse(readFileSync(qualityReport, 'utf8'));
  } catch (error) {
    throw new Error(`STRUCTURED_ARCHIVE_QUALITY_REPORT_INVALID:${qualityReport}:${error instanceof Error ? error.message : String(error)}`);
  }
  if (path.resolve(String(quality.input_file ?? '')) !== input
    || quality.expected_version !== expectedStructureVersion
    || Number(quality.expected_records) !== expectedRecordsForChannel
    || Number(quality.coverage?.records) !== expectedRecordsForChannel
    || Number(quality.unique_keys) !== expectedRecordsForChannel
    || quality.record_count_matches !== true
    || Number(quality.violation_total) !== 0) {
    throw new Error(`STRUCTURED_ARCHIVE_QUALITY_CONTRACT_INVALID:${qualityReport}`);
  }
  let audit = null;
  if (unauditedChannel) audit = { status: 'skipped-unaudited-channel' };
  else try {
    audit = JSON.parse(readFileSync(auditSummary, 'utf8'));
  } catch (error) {
    throw new Error(`STRUCTURED_ARCHIVE_AUDIT_SUMMARY_INVALID:${auditSummary}:${error instanceof Error ? error.message : String(error)}`);
  }
  if (!unauditedChannel) {
    const auditRows = auditResultsText.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
    const auditKeys = new Set(auditRows.map((row) => `${String(row.source ?? '')}:${String(row.source_id ?? '')}`));
    if (audit.status !== 'complete'
      || audit.model !== manifest.audit_model
      || path.resolve(String(audit.result_file ?? '')) !== auditResults
      || Number(audit.valid_completed_records) !== Number(manifest.audit_records)
      || auditRows.length !== Number(manifest.audit_records)
      || auditKeys.size !== auditRows.length
      || auditRows.some((row) => row.model !== manifest.audit_model || row.verdict !== 'ok' || row.issue !== '없음' || row.rule_hint !== '없음')) {
      throw new Error(`STRUCTURED_ARCHIVE_AUDIT_CONTRACT_INVALID:${auditSummary}`);
    }
  }
  return { ...manifest, input_file: input, quality_report: qualityReport, audit_summary: auditSummary, audit_results: auditResults, manifest_file: resolvedManifest, quality, audit };
}

async function mergeLessons(db, sourceRoot) {
  const filename = path.join(sourceRoot, 'lessons.jsonl');
  if (!existsSync(filename)) return { total: 0, matched: 0 };
  const update = db.prepare(`UPDATE archive_item SET
    disease_id=COALESCE(disease_id, ?), body_part=COALESCE(body_part, NULLIF(?, '')), benefit_type=COALESCE(benefit_type, NULLIF(?, '')),
    occupation=COALESCE(occupation, NULLIF(?, '')), tenure_band=COALESCE(tenure_band, NULLIF(?, '')),
    tenure_text=COALESCE(tenure_text, NULLIF(?, '')), tenure_months=COALESCE(tenure_months, ?),
    tenure_month_values_json=CASE WHEN json_array_length(tenure_month_values_json)=0 THEN ? ELSE tenure_month_values_json END,
    reason_codes_json=?, watch=COALESCE(NULLIF(?, ''), watch),
    why_win=COALESCE(NULLIF(?, ''), why_win), why_lose=COALESCE(NULLIF(?, ''), why_lose)
    WHERE source_id=?`);
  const input = readline.createInterface({ input: createReadStream(filename, { encoding: 'utf8' }), crlfDelay: Infinity });
  let total = 0; let matched = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for await (const line of input) {
      if (!line.trim()) continue;
      const record = JSON.parse(line); total += 1;
      const source = record.origin === 'jaesim' ? 'law_iaciac' : record.origin === 'jilbyung' ? 'comwel_jilbyung_web' : null;
      if (!source) continue;
      const sourceId = `${source}:${compactText(record.source_id, 180)}`;
      const current = db.prepare('SELECT reason_codes_json,outcome FROM archive_item WHERE source_id=?').get(sourceId);
      if (!current) continue;
      const tenure = inferTenure(record.tenure_text, record.tenure_years);
      const reasonCodes = [...new Set([...JSON.parse(current.reason_codes_json || '[]'), ...list(record.reason_codes)])];
      // 학습셋의 이긴/진 이유는 구 시스템이 사건명 기반 결과로 만든 것이다. 방향을 확인하지 않고 덮어쓰면
      // 이긴 사건에 「진 이유」가 붙는다(2026-09-02 검수 19건, 전부 재결 층). 지금 결과와 맞는 쪽만 넣는다.
      const direction = claimantOutcomeDirection(current.outcome);
      const takeWin = direction === 'favorable' || direction === 'partial';
      const takeLose = direction === 'unfavorable' || direction === 'partial';
      update.run(diseaseId(record), compactText(record.body_part, 80), compactText(record.benefit_type, 120), compactText(record.occupation, 160), compactText(record.tenure_band, 80) || tenure.band || '', tenure.text || '', tenure.months, JSON.stringify(tenure.months ? [tenure.months] : []), JSON.stringify(reasonCodes), reasonTextOrNull(record.watch, 1200), takeWin ? reasonTextOrNull(record.why_win) : '', takeLose ? reasonTextOrNull(record.why_lose) : '', sourceId);
      matched += 1;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  process.stdout.write(`public archive lessons: ${matched.toLocaleString('en-US')}/${total.toLocaleString('en-US')} merged\n`);
  return { total, matched };
}

export async function buildLocalPublicArchive({
  sourceRoot = defaultSourceRoot,
  output = defaultOutput,
  structuredManifest = defaultStructuredManifest,
  requireStructured = true
} = {}) {
  const resolvedOutput = path.resolve(output);
  const temporary = `${resolvedOutput}.building`;
  const validatedStructure = loadStructuredArchiveManifest(structuredManifest, { required: requireStructured });
  await mkdir(path.dirname(resolvedOutput), { recursive: true });
  if (existsSync(temporary)) rmSync(temporary, { force: true });
  const db = new DatabaseSync(temporary);
  try {
    db.exec(schema);
    const placeholders = columns.map(() => '?').join(',');
    const mergeColumns = columns.filter((column) => !['archive_id', 'source_layer', 'source_type', 'source_site', 'source_id', 'reviewed'].includes(column));
    const insert = db.prepare(`INSERT INTO archive_item(${columns.join(',')}) VALUES(${placeholders})
      ON CONFLICT(source_id) DO UPDATE SET ${mergeColumns.map(nonEmptyMerge).join(',')}`);
    const authoritativeColumns = columns.filter((column) => !['archive_id', 'source_layer', 'source_id', 'reviewed'].includes(column));
    const insertStructured = db.prepare(`INSERT INTO archive_item(${columns.join(',')}) VALUES(${placeholders})
      ON CONFLICT(source_id) DO UPDATE SET ${authoritativeColumns.map(structuredConflictAssignment).join(',')}`);
    let lines = 0;
    for (const name of sourceFiles) lines += await importJsonl(db, path.resolve(sourceRoot), name, insert);
    let structured = null;
    if (validatedStructure) {
      structured = await importJsonlFile(db, validatedStructure.input_file, insertStructured, { hash: true });
      if (structured.count !== validatedStructure.records) throw new Error(`STRUCTURED_ARCHIVE_COUNT_MISMATCH:${structured.count}/${validatedStructure.records}`);
      if (structured.bytes !== validatedStructure.bytes) throw new Error(`STRUCTURED_ARCHIVE_SIZE_MISMATCH:${structured.bytes}/${validatedStructure.bytes}`);
      if (structured.sha256 !== validatedStructure.sha256) throw new Error(`STRUCTURED_ARCHIVE_HASH_MISMATCH:${structured.sha256}/${validatedStructure.sha256}`);
    }
    const lessons = await mergeLessons(db, path.resolve(sourceRoot));
    db.exec(`
      CREATE VIRTUAL TABLE archive_fts USING fts5(
        title, summary, decision_reason, decision_order, occupation, body_part, disease_name, case_no, tokenize='unicode61'
      );
      INSERT INTO archive_fts(rowid,title,summary,decision_reason,decision_order,occupation,body_part,disease_name,case_no)
      SELECT rowid,title,summary,COALESCE(decision_reason,''),COALESCE(decision_order,''),COALESCE(occupation,''),COALESCE(body_part,''),COALESCE(disease_name_ko,disease_name,''),COALESCE(case_no,'') FROM archive_item;
      PRAGMA optimize;
    `);
    db.exec(`INSERT INTO archive_tenure_month(archive_id, months)
      SELECT a.archive_id, CAST(value.value AS INTEGER)
      FROM archive_item a, json_each(a.tenure_month_values_json) value
      WHERE json_valid(a.tenure_month_values_json) AND CAST(value.value AS INTEGER) BETWEEN 1 AND 960`);
    buildReasonIndex(db);
    db.exec(`INSERT INTO archive_facet(rowid, archive_id, source_layer, source_type, source_site, title, disease_id, body_part, outcome, reviewed, case_no, decided_on, collected_at, benefit_type, content_status, card_type, procedure_stage, claimant_type, tenure_band, tenure_months, has_reason, has_legal)
      SELECT rowid, archive_id, source_layer, source_type, source_site, title, disease_id, body_part, outcome, reviewed, case_no, decided_on, collected_at, benefit_type, content_status, card_type, procedure_stage, claimant_type, tenure_band, tenure_months, has_reason, has_legal FROM archive_item`);
    db.exec(`
      CREATE INDEX archive_facet_sort_idx ON archive_facet(has_reason DESC, COALESCE(decided_on,collected_at) DESC, title);
      CREATE INDEX archive_facet_stage_idx ON archive_facet(procedure_stage);
      CREATE INDEX archive_facet_disease_idx ON archive_facet(disease_id);
      CREATE INDEX archive_facet_outcome_idx ON archive_facet(outcome);
      CREATE INDEX archive_facet_body_part_idx ON archive_facet(body_part);
      CREATE INDEX archive_facet_tenure_band_idx ON archive_facet(tenure_band);
      CREATE INDEX archive_facet_benefit_idx ON archive_facet(benefit_type);
      CREATE INDEX archive_facet_source_type_idx ON archive_facet(source_type);
      CREATE INDEX archive_facet_source_site_idx ON archive_facet(source_site);
      CREATE INDEX archive_facet_card_type_idx ON archive_facet(card_type);
      CREATE INDEX archive_facet_content_status_idx ON archive_facet(content_status);
      CREATE INDEX archive_facet_archive_id_idx ON archive_facet(archive_id);
    `);
    const total = Number(db.prepare('SELECT COUNT(*) AS count FROM archive_item').get().count);
    const structuredRows = Number(db.prepare('SELECT COUNT(*) AS count FROM archive_item WHERE structure_version=?').get(expectedStructureVersion).count);
    const quickCheck = db.prepare('PRAGMA quick_check').get().quick_check;
    if (quickCheck !== 'ok') throw new Error(`PUBLIC_ARCHIVE_QUICK_CHECK_FAILED:${quickCheck}`);
    const unauditedRelease = validatedStructure?.release_channel === 'v1-unaudited';
    // 부분 발행에서는 구조화된 행이 전량이 아니어도 되지만, 매니페스트가 약속한 건수는 반드시 다 들어와야 한다.
    if (validatedStructure && (unauditedRelease
      ? (structuredRows < validatedStructure.records || total < structuredRows)
      : (total !== validatedStructure.records || structuredRows !== validatedStructure.records))) {
      throw new Error(`PUBLIC_ARCHIVE_STRUCTURED_COVERAGE_INVALID:${structuredRows}/${total}/${validatedStructure.records}`);
    }
    if (!validatedStructure && total < 100000) throw new Error(`PUBLIC_ARCHIVE_COUNT_TOO_SMALL:${total}`);
    db.close();
    if (existsSync(resolvedOutput)) rmSync(resolvedOutput, { force: true });
    renameSync(temporary, resolvedOutput);
    return { output: resolvedOutput, lines, total, structuredRows, structured, lessons };
  } catch (error) {
    try { db.close(); } catch { /* already closed */ }
    if (existsSync(temporary)) rmSync(temporary, { force: true });
    throw error;
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly && process.argv.includes('--reason-index-only')) {
  // 이미 만들어 둔 아카이브에 판단 쟁점 색인만 얹는다. 4GB를 통째로 다시 만들 이유가 없다.
  const target = process.env.CHIIYU_PUBLIC_ARCHIVE_OUTPUT || defaultOutput;
  if (!existsSync(target)) throw new Error(`PUBLIC_ARCHIVE_NOT_FOUND:${target}`);
  const db = new DatabaseSync(target);
  try {
    const started = Date.now();
    const rows = buildReasonIndex(db);
    const check = db.prepare('PRAGMA quick_check').get().quick_check;
    if (check !== 'ok') throw new Error(`PUBLIC_ARCHIVE_QUICK_CHECK_FAILED:${check}`);
    process.stdout.write(`reason index complete: ${rows.toLocaleString('en-US')} rows in ${Math.round((Date.now() - started) / 1000)}s -> ${target}\n`);
  } finally { db.close(); }
} else if (invokedDirectly) {
  const result = await buildLocalPublicArchive({
    sourceRoot: process.env.CHIIYU_PUBLIC_ARCHIVE_SOURCE || defaultSourceRoot,
    output: process.env.CHIIYU_PUBLIC_ARCHIVE_OUTPUT || defaultOutput,
    structuredManifest: process.env.CHIIYU_STRUCTURED_ARCHIVE_MANIFEST || defaultStructuredManifest,
    requireStructured: true
  });
  process.stdout.write(`public archive complete: ${result.total.toLocaleString('en-US')} records -> ${result.output}\n`);
}
