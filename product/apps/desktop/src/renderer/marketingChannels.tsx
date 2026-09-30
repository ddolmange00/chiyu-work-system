// 마케팅 매체 화면 — 플레이스·당근/밴드·웹 유입·검색광고·키워드 상세(2026-09-13).
//
// 경계 — 이 파일은 계산하지 않는다. 금고(localVault)와 엔진(console_server)이 낸 값을 그대로 편다.
//   금고  placeWeekly · channelResults · budgetPacing · ga4Report · budgetPlan · marketingLimits
//   엔진  keywords · keyword-detail · kin-opportunities · ad-registry · ads/*
// 빈 화면은 「왜 없는지 + 무엇을 하면 채워지는지」를 함께 적는다. 0 과 모름을 섞지 않는다.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, X } from 'lucide-react';
import { requestApi } from './api.js';
import { useAnalysis } from './analysisPages.js';
import {
  buildUtmUrl, channelById, cleanTag, normalizeBase, tagProblems, UTM_CHANNELS, valuesFor,
  type UtmChannel, type UtmValues
} from './utmLink.js';
import {
  Area, Bars, ChartEmpty, ChartFrame, Curve, Curves, Line, Quadrant, Scatter, StackedBars,
  fmtCompact, fmtInterval, fmtNum, fmtPct, type Fit, type Interval
} from './charts.js';

// ── 작은 부품 ────────────────────────────────────────────────────

export function Btn({ children, onClick, type = 'button', kind = 'primary', disabled = false }: { children: ReactNode; onClick?: () => void; type?: 'button' | 'submit'; kind?: 'primary' | 'secondary' | 'quiet' | 'danger'; disabled?: boolean }) {
  return <button type={type} onClick={onClick} disabled={disabled} className={`button ${kind}`}>{children}</button>;
}
export function Note({ title, children, tone = 'info' }: { title: string; children: ReactNode; tone?: 'info' | 'warning' | 'danger' | 'success' }) {
  return <div className={`notice ${tone}`}>{tone === 'warning' || tone === 'danger' ? <AlertTriangle /> : <CheckCircle2 />}<div><strong>{title}</strong><p>{children}</p></div></div>;
}
/** 비어 있는 자리 — 무엇이 없는지가 아니라 왜 없는지와 무엇을 하면 채워지는지를 적는다. */
export function Blank({ title, why, todo }: { title: string; why: string; todo: string }) {
  return <div className="mkc-blank" role="status"><strong>{title}</strong><p>{why}</p><small>{todo}</small></div>;
}
export function Busy({ label }: { label: string }) {
  return <div className="mkc-busy"><RefreshCw className="spin" /><span>{label}</span></div>;
}
/** 실측이 아닌 값에는 늘 같은 표시를 붙인다. */
function DemoMark() {
  return <span className="mkc-demo">미리보기 값 · 실측이 아닙니다</span>;
}

const won = (value: number | null | undefined) => value === null || value === undefined || !Number.isFinite(value) ? '—' : `${Math.round(value).toLocaleString('ko-KR')}원`;
const num = (value: unknown): number | null => { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : null; };
/**
 * 엔진이 적어 보낸 사유 한 줄.
 *
 * 응답마다 자리가 다르다(`warning` 이 위에 있기도 하고 `source.warning` 안에 있기도 하다).
 * 얼버무린 문구로 바꾸지 않고 받은 문장을 그대로 낸다 — 무엇이 막혔는지는 엔진만 안다.
 */
function sourceWarning(payload: { source?: unknown; warning?: string | null } | null | undefined): string {
  if (!payload) return '';
  const direct = String(payload.warning ?? '').trim();
  if (direct) return direct;
  const source = payload.source;
  if (typeof source === 'string') return source.trim();
  return String((source as { warning?: string } | undefined)?.warning ?? '').trim();
}

/** 네이버 추정(계약 §13.3) — 입찰가 하나에 클릭·비용·노출 하나. */
type EstimatePayload = {
  keyword?: string; device?: string; available?: boolean;
  points?: Array<{ bid: number; clicks?: number | null; cost?: number | null; impressions?: number | null; estimated?: boolean }>;
  // 2026-09-28 — 실측(계정 성과)과 광고 기간 환산. 네이버 추정이 0 만 줄 때도 이것은 온다.
  actual?: { imp: number; clk: number; cost: number; cpc: number | null; avg_rank: number | null; bid: number | null; days: number;
    period: number; clicks_period: number; cost_period: number; imp_period: number; group?: string } | null;
  ctr?: number; ctr_from?: string; period?: number; sim_notes?: string[]; current_bid?: number | null;
  source?: unknown; warning?: string | null; error?: string;
};

/** 금고 `marketingTracking`(계약 §14.2) — 랜딩 URL 과 utm 값 한 벌. */
export type Tracking = {
  landingUrl?: string | null; source?: string | null; medium?: string | null; campaign?: string | null;
  termFromKeyword?: boolean; content?: string | null; preview?: string | null;
};

/**
 * 광고에 넣을 최종 주소.
 *
 * 금고의 `buildTrackedUrl(landingUrl, keyword)` 과 **같은 규칙**으로 잇는다(계약 §14.2) —
 * utm_source·medium·campaign·term(검색어)·content 순, 이미 물음표가 있으면 `&` 로 잇고
 * 값은 encodeURIComponent 한다. 랜딩 URL 이 없으면 빈 문자열이고, 화면은 그 사실을 적는다.
 */
export function trackedUrl(tracking: Tracking | null | undefined, keyword: string): string {
  const base = String(tracking?.landingUrl ?? '').trim();
  // 엔진은 http(s) 로 시작하지 않는 주소를 400 으로 거절한다 — 보내기 전에 여기서 거른다.
  if (!base || !/^https?:\/\//i.test(base)) return '';
  // 조립은 `utmLink` 한 곳에서만 한다(측정 링크 팝업과 같은 규칙·같은 함정 방어).
  const built = buildUtmUrl({
    base,
    source: String(tracking?.source ?? 'naver'),
    medium: String(tracking?.medium ?? 'cpc'),
    campaign: String(tracking?.campaign ?? 'powerlink'),
    content: String(tracking?.content ?? ''),
    term: tracking?.termFromKeyword !== false ? keyword.trim() : ''
  });
  return built.ok ? built.url : '';
}

const nowMonday = () => {
  const now = new Date();
  const day = (now.getDay() + 6) % 7; // 월요일 기준
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - day);
  return `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;
};

// ── 엔진 통로 ───────────────────────────────────────────────────

// 엔진이 아직 뜨지 않으면 응답이 영영 오지 않는다. 그때 돌아가는 표시만 남기면
// 화면은 「불러오는 중」인 척하며 멈춘다 — 기다릴 만큼 기다린 뒤 왜 비었는지 말한다.
// 첫 진입은 엔진 기동(파이썬 + 6MB 엑셀)을 기다린다. 45초는 실측으로 모자랐다(2026-09-13).
const ENGINE_WAIT_MS = 120_000;

export async function engineRead<T>(name: string, query?: Record<string, string | number>): Promise<T> {
  if (!window.chiyu?.marketingConsole) throw new Error('Windows 앱에서만 마케팅 엔진에 닿습니다.');
  let timer = 0;
  const waited = new Promise<never>((_resolve, reject) => {
    timer = window.setTimeout(() => reject(new Error(`마케팅 엔진이 ${ENGINE_WAIT_MS / 1000}초 안에 「${name}」에 답하지 않았습니다. 엔진이 아직 뜨는 중이거나 멈춰 있습니다.`)), ENGINE_WAIT_MS);
  });
  try {
    const result = await Promise.race([window.chiyu.marketingConsole(name, query), waited]);
    if (!result.ok) throw new Error(result.error ?? '마케팅 엔진에 닿지 못했습니다.');
    return result.data as T;
  } finally { window.clearTimeout(timer); }
}
export async function engineWrite<T>(name: string, body?: Record<string, unknown>): Promise<T> {
  if (!window.chiyu?.marketingConsoleWrite) throw new Error('Windows 앱에서만 광고 작업을 보낼 수 있습니다.');
  const result = await window.chiyu.marketingConsoleWrite(name, body);
  if (!result.ok) throw new Error(result.error ?? '마케팅 엔진이 요청을 받지 못했습니다.');
  return result.data as T;
}

/**
 * 엔진 `today` 한 줄에서 이번 달 네이버 광고비를 읽는다.
 *
 * 요약 화면은 `today` 를 이미 한 번 부른다 — 광고비를 얻자고 같은 조회를 또 걸지 않는다
 * (미리보기 값이면 실측이 아니므로 비용 계산에서 뺀다).
 */
export function adSpendFrom(today: unknown): { spend: number | null; demo: boolean } {
  const payload = (today ?? {}) as { line?: unknown; demo?: unknown; spend_demo?: unknown };
  const found = /이번 달 ([\d,]+)원/.exec(String(payload.line ?? ''))?.[1];
  return { spend: found ? Number(found.replace(/,/g, '')) : null, demo: payload.demo === true || payload.spend_demo === true };
}

/**
 * 엔진이 낸 오류 문구.
 *
 * 파이썬 엔진이 처음 뜨는 동안 부르면 IPC 층이 영어 한 줄(`The operation was aborted
 * due to timeout`)을 던진다. 그대로 두면 노무사님 화면에 사유 없는 영어가 남는다.
 * 무엇이 막혔는지 한국어로 적고, 원문은 뒤에 붙여 둔다.
 */
export function engineSay(message: string) {
  // 영어 원문(The operation was aborted due to timeout)은 붙이지 않는다 — 사무소 화면에 영어 오류 문장이 뜨는 것 자체가 결함이다.
  return /abort|timeout|시간 안에/i.test(message)
    ? '마케팅 엔진이 아직 답하지 못했습니다(수집 자료를 읽는 중일 수 있습니다). 잠시 뒤 스스로 다시 읽습니다.'
    : message;
}
/**
 * 사람이 읽는 사유 한 줄.
 *
 * IPC·네트워크 층은 사무소가 읽을 수 없는 영어 한 줄(`fetch failed`)을 던진다. 그대로 상태줄에
 * 올리면 무엇이 막혔는지도 다음에 무엇을 할지도 알 수 없다 — 한국어로 적고 원문은 괄호에 남긴다.
 */
export function readable(message: string, what = '자료'): string {
  const text = String(message ?? '').trim();
  if (!text) return `${what}를 읽지 못했습니다 · 잠시 뒤 다시 시도합니다.`;
  if (/abort|timeout|시간 안에/i.test(text)) return engineSay(text);
  if (/fetch failed|failed to fetch|ECONNREFUSED|ENOTFOUND|socket hang up|NetworkError/i.test(text)) {
    return `${what}를 받아 오지 못했습니다 — 마케팅 엔진에 닿지 않습니다. 「지금 최신화」로 다시 시도해 주십시오.`;
  }
  // 한글이 한 자도 없으면 그 문장은 사무소가 읽을 수 없다 — 사유를 앞에 적고 원문은 괄호에 둔다.
  return /[가-힣]/.test(text) ? text : `${what}를 읽지 못했습니다 (${text}).`;
}

const isSlow = (message: string) => /abort|timeout|시간 안에/i.test(message);
const ENGINE_RETRY_MS = 8_000;
const ENGINE_RETRIES = 3;

function useEngine<T>(name: string, query?: Record<string, string | number>, share = false) {
  const key = JSON.stringify(query ?? {});
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>({ data: null, error: '', loading: true });
  // 시간초과로 빈 화면이 남는 것을 막는다 — 엔진 기동 중이면 스스로 몇 번 더 두드린다.
  const [attempt, setAttempt] = useState(0);
  const tries = useRef(0);
  const load = useCallback(() => {
    setState((current) => ({ ...current, loading: true, error: '' }));
    // 나눠 쓰는 조회는 같은 질문을 한 번만 보낸다. 「다시 읽기」는 캐시를 건너뛴다.
    const body = JSON.parse(key) as Record<string, string | number>;
    const task = share ? sharedRead<T>('engine', name, body, tries.current > 0 || attempt > 0) : engineRead<T>(name, body);
    task
      .then((data) => { tries.current = 0; setState({ data, error: '', loading: false }); })
      .catch((error: unknown) => setState({ data: null, error: (error as Error).message, loading: false }));
  }, [name, key, share, attempt]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!state.error || !isSlow(state.error) || tries.current >= ENGINE_RETRIES) return;
    const timer = window.setTimeout(() => { tries.current += 1; setAttempt((value) => value + 1); }, ENGINE_RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [state.error]);
  return { ...state, error: state.error ? engineSay(state.error) : '', reload: useCallback(() => { tries.current = 0; setAttempt((value) => value + 1); }, []) };
}

// ── 나눠 쓰는 조회 ──────────────────────────────────────────────
//
// 같은 자료를 위젯 둘이 각자 부르면 엔진·금고에 같은 질문이 두 번 간다(마케팅 진입에서
// `marketingLimits` 셋·`ad-registry` 둘·`today` 둘이 그랬다 — 2026-09-13 실측).
// 한 번만 묻고 나눠 쓴다. 수집이 끝나면 `clearSharedReads()` 로 통째로 버린다 —
// 낡은 답을 계속 나눠 주면 새 자료를 받고도 옛 숫자가 남는다.

const SHARED_TTL_MS = 60_000;
const sharedReads = new Map<string, { at: number; promise: Promise<unknown> }>();

/** 나눠 쓰던 답을 모두 버린다. 새 수집이 끝났을 때만 부른다. */
export function clearSharedReads() { sharedReads.clear(); }

function sharedRead<T>(where: 'engine' | 'vault', name: string, payload: Record<string, unknown>, fresh = false): Promise<T> {
  const key = `${where}:${name}:${JSON.stringify(payload)}`;
  const hit = sharedReads.get(key);
  if (!fresh && hit && Date.now() - hit.at < SHARED_TTL_MS) return hit.promise as Promise<T>;
  const promise = where === 'engine'
    ? engineRead<T>(name, payload as Record<string, string | number>)
    : requestApi<T>(name, payload);
  // 실패한 답은 나눠 주지 않는다 — 한 번 실패했다고 1분 동안 같은 오류를 돌려주면 안 된다.
  promise.catch(() => { if (sharedReads.get(key)?.promise === promise) sharedReads.delete(key); });
  sharedReads.set(key, { at: Date.now(), promise });
  return promise;
}

/** 금고 조회 — `useAnalysis` 와 같은 모양이되 같은 질문을 나눠 쓴다. */
export function useSharedAnalysis<T>(operation: string, payload: Record<string, unknown> = {}) {
  const key = JSON.stringify(payload);
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>({ data: null, error: '', loading: true });
  const load = useCallback((fresh = false) => {
    setState((current) => ({ ...current, loading: true, error: '' }));
    sharedRead<T>('vault', operation, JSON.parse(key) as Record<string, unknown>, fresh)
      .then((data) => setState({ data, error: '', loading: false }))
      .catch((error: unknown) => setState({ data: null, error: (error as Error).message, loading: false }));
  }, [operation, key]);
  useEffect(() => { load(); }, [load]);
  return { ...state, reload: useCallback(() => load(true), [load]) };
}

// ── 검색 의도 ───────────────────────────────────────────────────
//
// 의도 이름은 엔진(analyze.INTENT_LABEL)이 정한다. 화면은 새 분류를 만들지 않고
// 「1_최우선(…)」의 앞자리만 색 번호로 쓴다.

const intentLabel = (value: unknown) => String(value ?? '').split(/[|,]/, 1)[0]?.trim() || '미분류';
const intentStage = (value: unknown) => {
  const found = /^(\d)/.exec(intentLabel(value));
  return found ? Number(found[1]) : 5;
};
const intentSort = (left: string, right: string) => intentStage(left) - intentStage(right) || left.localeCompare(right);

type KeywordRow = {
  키워드?: string; 총검색량?: number | null; 검색량비고?: string | null; 경쟁정도?: string | null;
  예상CPC?: number | null; 최소노출입찰가?: number | null; 검색의도?: string | null;
  기회점수?: number | null; 추천등급?: string | null; 채널?: string | null; 행동?: string | null;
};
const COMPETITION_RANK: Record<string, number> = { 낮음: 1, 중간: 2, 높음: 3 };

// ── 키워드 상세 대화상자 ─────────────────────────────────────────

type ScorePart = { name: string; value: number | string | null; weight: number | null; contribution: number | null; note?: string | null };
/** 계약 §3.1 보강(2026-09-20) — 「이 검색어가 왜 표에 있나」. 엔진이 판정을 편 것이고 화면은 옮기기만 한다. */
type Origin = {
  available: boolean; why?: string; relevant?: boolean; reason?: string;
  steps?: Array<{ name: string; value: string; note: string }>;
  collected?: { path: string; note: string };
  volume_gate?: { value: number | null; hidden: boolean; note: string };
};
/** 계약 §11.1 — 엔진이 내는 결론·추이·기기. 아직 없으면(undefined) 그 자리만 사유를 적는다. */
type Verdict = { where?: string | null; label?: string | null; reasons?: string[]; next?: string | null; basis?: string[] };
type Trend = { available?: boolean; unit?: string; points?: Array<{ period: string; ratio: number }>; peak?: { period: string; ratio: number } | null; source?: string; warning?: string | null };
type Devices = { pc?: number | null; mobile?: number | null; mobile_share?: number | null; hidden?: boolean };
type KeywordDetail = {
  keyword: string; found: boolean; live?: boolean; row?: Record<string, unknown> | null;
  suggestions?: Array<{ keyword: string; 총검색량?: number | null; 최소노출입찰가?: number | null }>;
  intent?: { label: string; stage: number; why: string[] } | null;
  origin?: Origin | null;
  score?: { total: number | null; grade: string | null; parts: ScorePart[]; recomputed_total?: number | null; note?: string | null } | null;
  axes?: Array<{ axis: string; value: number | null }>; customer_groups?: string[];
  channel?: { route: string | null; why: string | null } | null;
  divergence?: Record<string, unknown> | null;
  kin?: { count: number | null; few: number | null } | null;
  season?: { 계열?: string; 판정?: string; 성수기?: string | null; 최고배수?: number | null } | null;
  registered?: { in_ads: boolean; bid: number | null; group: string | null; since: string | null } | null;
  performance?: { imp: number | null; clk: number | null; cost: number | null; cpc: number | null; avg_rank: number | null } | null;
  report?: { quote?: { 진입가: number | null; 하루진입가: number | null; 막차가: number | null; '1위가': number | null; 진입모름?: boolean; 막차모름?: boolean; '1위모름'?: boolean; 하루모름?: boolean; 끝순위?: number } | null } | null;
  verdict?: Verdict | null; trend?: Trend | null; devices?: Devices | null;
  page1?: Page1 | null;
  demo?: boolean; source?: unknown; error?: string;
};
/** 1페이지에 뜨려면 얼마(2026-09-28). 판정 문장은 엔진(`console_data.page_one_verdict`)이 쓴다 — 실측 순위가 추정보다 먼저다. */
export type Page1Verdict = { state: string; say: string; target?: number | null; over_cap?: boolean; up?: number | null; actual_rank?: number | null; estimate?: number | null; doubt?: boolean };
type Page1 = {
  value?: Record<'모바일' | 'PC', { last: number | null; first: number | null; last_unknown?: boolean; first_unknown?: boolean }> | null;
  source?: string | null; error?: string | null; bid?: number | null; cap?: number | null;
  모바일?: Page1Verdict | null; PC?: Page1Verdict | null;
};
/** 판정 상태 → 표시 색. 1페이지 안(실측·추정) 초록 · 밖 주황 · 나머지 회색. */
export const page1Tone = (state?: string) => state === '실측 안' || state === '안' ? 'rec' : state === '밖' ? 'warn' : '';
export const page1Label: Record<string, string> = { '실측 안': '실측 1페이지', '안': '1페이지 추정 안', '밖': '1페이지 밖일 수 있음', '미등록': '광고에 없음', '모름': '값 모름', '실측': '실측만 있음' };
type AdGroup = { id?: string; nccAdgroupId?: string; name?: string };
type PlanRow = { 키워드?: string; 입찰가?: number | null; bidAmt?: number | null; 월최대비용?: number | null; 최종URL?: string | null };
type AdPlan = { plan?: { rows?: PlanRow[]; n?: number; month_cost?: number | null; 최종URL?: string | null; skipped?: Array<Record<string, unknown>> }; diag?: { 통과?: boolean; 사유?: string }; target?: { name?: string }; hint?: string; error?: string; result?: { 요약?: string } };
// 금고(localVault.marketingLimits)가 내는 기준값. 배분 실험이 쓰는 세 값도 같은 표에 있다.
type Limits = { monthlyBudget: number; maxBid: number; maxMonthCost: number; bidBasis: string; exploreShare?: number; moveRate?: number };

/** 사유가 「인증값이 없다」일 때만 설정 링크를 세운다(조회 상한·네이버 오류는 설정이 답이 아니다). */
const needsCredentials = (warning: string) => /인증|자격|키가 없|키를 넣|미설정|API 설정|credential/i.test(warning);

/**
 * 키워드 한 장 — 「왜 이 키워드가 나왔나」를 점수 구성으로 편다.
 *
 * 광고그룹 등록은 세 걸음이다: 그룹 고르기 → 미리보기(ads/plan) → 확인창 → 실행(ads/push).
 * 확인창을 누르기 전에는 돈이 나가지 않는다. 브라우저 기본 확인창(window.confirm)을 쓰지
 * 않는 이유는 비용·상한을 그 자리에서 보여 줘야 하기 때문이다.
 */
export function KeywordDetailDialog({ keyword, onClose, onOpenSettings, onSwitch }: { keyword: string; onClose: () => void; onOpenSettings?: () => void; onSwitch?: (keyword: string) => void }) {
  // 기기를 바꾸면 그 기기 기준 입찰가를 엔진에 다시 묻는다(계약 §11.1 — keyword-detail?q=&device=).
  const [device, setDevice] = useState<'모바일' | 'PC'>('모바일');
  // 표에 없는 말은 「지금 조회」로 받아 온다(계약 §13.4). 한 번 켜면 그 뒤로는 계속 받아 온 값을 본다.
  const [live, setLive] = useState(false);
  const { data, error, loading, reload } = useEngine<KeywordDetail>('keyword-detail', live ? { q: keyword, device, refresh: 1 } : { q: keyword, device });
  const lookNow = () => { if (live) reload(); else setLive(true); };
  const [limits, setLimits] = useState<Limits | null>(null);
  const [groups, setGroups] = useState<AdGroup[] | null>(null);
  const [groupId, setGroupId] = useState('');
  const [plan, setPlan] = useState<AdPlan | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [pushed, setPushed] = useState(false);
  const frame = useRef<HTMLDivElement | null>(null);
  // Esc 가 확인창만 닫을지 상자 전체를 닫을지 가르려면 최신 상태가 필요하다.
  const confirmingRef = useRef(false);
  useEffect(() => { confirmingRef.current = confirming; }, [confirming]);

  // 랜딩 URL·utm 은 설정에 한 벌만 있다(계약 §14.2). 없으면 그 사실을 적고 링크 없이 등록한다.
  const [tracking, setTracking] = useState<Tracking | null>(null);
  const [trackingWhy, setTrackingWhy] = useState('');
  useEffect(() => { void requestApi<Limits>('marketingLimits').then(setLimits).catch(() => undefined); }, []);
  useEffect(() => {
    void requestApi<Tracking>('marketingTracking')
      .then(setTracking)
      .catch((reason: unknown) => setTrackingWhy((reason as Error).message));
  }, []);
  const builtUrl = trackedUrl(tracking, keyword);
  useEffect(() => { frame.current?.focus(); }, []);
  // Esc 로 닫고, Tab 은 이 상자 안에서만 돈다.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); if (confirmingRef.current) setConfirming(false); else onClose(); return; }
      if (event.key !== 'Tab' || !frame.current) return;
      const focusable = [...frame.current.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((node) => !node.hasAttribute('disabled'));
      if (!focusable.length) return;
      const first = focusable[0]!; const last = focusable[focusable.length - 1]!;
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const openGroups = async () => {
    setBusy('groups'); setMessage('');
    try { const found = await engineWrite<{ groups?: AdGroup[]; rows?: AdGroup[] }>('ads/groups', {}); setGroups(found.groups ?? found.rows ?? []); }
    catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(''); }
  };
  const adBody = (confirm: boolean) => ({
    keywords: [keyword], device: '모바일', basis: limits?.bidBasis ?? '진입가',
    adgroup: groupId || null, max_bid: limits?.maxBid ?? 0, max_month_cost: limits?.maxMonthCost ?? 0,
    max_keywords: 1, confirm,
    // 최종 주소(utm)를 함께 보낸다(계약 §14.2). 랜딩 URL 이 없으면 아예 넣지 않는다 — 빈 주소를 보내지 않는다.
    ...(builtUrl ? { links: { pc: builtUrl, mobile: builtUrl } } : {})
  });
  const preview = async () => {
    setBusy('plan'); setMessage(''); setPlan(null);
    try { setPlan(await engineWrite<AdPlan>('ads/plan', adBody(false))); }
    catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(''); }
  };
  const push = async () => {
    setConfirming(false); setBusy('push');
    try { const result = await engineWrite<AdPlan>('ads/push', adBody(true)); setPlan(result); setPushed(true); setMessage(result.result?.요약 ?? '광고 등록 요청을 보냈습니다.'); }
    catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(''); }
  };

  // 엔진이 `plan` 응답에 적어 보낸 최종 주소가 먼저다 — 화면이 조립한 값은 아직 미리보기를 받기 전에만 쓴다.
  const planUrl = (plan?.plan?.rows ?? []).map((row) => row.최종URL).find((value) => Boolean(value)) ?? plan?.plan?.최종URL ?? '';
  const finalUrl = String(planUrl || builtUrl || '');
  const parts = (data?.score?.parts ?? []).filter((part) => part.contribution !== null);
  const quote = data?.report?.quote ?? null;
  const planRows = plan?.plan?.rows ?? [];
  const verdict = data?.verdict ?? null;
  const origin = data?.origin ?? null;
  const trend = data?.trend ?? null;
  const devices = data?.devices ?? null;
  const trendPoints = (trend?.points ?? []).filter((point) => Number.isFinite(point.ratio)).map((point) => ({ label: point.period.slice(2).replace('-', '.'), value: Number(point.ratio) }));
  const trendPeak = trend?.peak ? { label: trend.peak.period.slice(2).replace('-', '.'), value: Number(trend.peak.ratio) } : null;
  const deviceBars = [
    { label: '모바일', value: num(devices?.mobile) },
    { label: 'PC', value: num(devices?.pc) }
  ].filter((bar): bar is { label: string; value: number } => bar.value !== null);
  // 네 값을 나란히 낸다(2026-09-20). 「1위가」가 빠져 있어서 «지금 거는 값이 맨 위
  // 자리의 몇 분의 1인가»를 화면에서 알 수 없었다 — 이 배율이 저가 입찰 전략의 근거다.
  const bidBars = [
    { label: '진입가(월)', value: quote?.진입모름 ? null : num(quote?.진입가) },
    { label: '하루진입가', value: quote?.하루모름 ? null : num(quote?.하루진입가) },
    { label: `막차가${quote?.끝순위 ? `(${quote.끝순위}위)` : ''}`, value: quote?.막차모름 ? null : num(quote?.막차가) },
    { label: '1위가', value: quote?.['1위모름'] ? null : num(quote?.['1위가']) }
  ];
  const knownBids = bidBars.filter((bar): bar is { label: string; value: number } => bar.value !== null);
  const unknownBids = bidBars.filter((bar) => bar.value === null).map((bar) => bar.label);
  // 「하루진입가로 걸면 1위가의 몇 분의 1인가」. 둘 다 아는 값일 때만 낸다.
  const dayBid = quote?.하루모름 ? null : num(quote?.하루진입가);
  const topBid = quote?.['1위모름'] ? null : num(quote?.['1위가']);
  const topRatio = dayBid !== null && topBid !== null && dayBid > 0 && topBid > dayBid
    ? Math.round(topBid / dayBid) : null;
  return <div className="mkc-dialog-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="mkc-dialog" role="dialog" aria-modal="true" aria-labelledby="mkc-keyword-dialog-title" ref={frame} tabIndex={-1}>
      <header>
        <div><h3 id="mkc-keyword-dialog-title">{keyword}</h3>
          <p>{data?.intent?.label ?? '엔진이 가진 근거를 한 장으로 폅니다.'}</p></div>
        {verdict?.where && <span className="mkc-verdict-chip">{verdict.where}</span>}
        <button type="button" aria-label="닫기" className="mkc-dialog-close" onClick={onClose}><X /></button>
      </header>
      {loading && <Busy label="키워드 근거를 읽는 중" />}
      {error && <Note tone="danger" title="키워드 상세를 불러오지 못했습니다">{error}</Note>}
      {data?.error && <Note tone="danger" title="키워드 상세를 불러오지 못했습니다">{data.error}</Note>}
      {data && data.found === false && <div className="mkc-notfound" role="status">
        <strong>표에 없는 검색어입니다</strong>
        {/* 엔진이 적어 보낸 사유를 그대로 적는다 — 「수집 대상에 안 들어옴」 같은 얼버무림으로 바꾸지 않는다. */}
        <p>{sourceWarning(data) || data.error || '엔진이 사유를 적지 않았습니다.'}</p>
        {(data.suggestions ?? []).length > 0 && <details className="mkc-suggest">
          <summary>비슷한 검색어 — 이 검색어 대신이 아니라 참고용(네이버 키워드 도구의 연관어)</summary>
          <div className="mkc-suggest-list">{(data.suggestions ?? []).map((item) => <button key={item.keyword} type="button" className="mkc-chip" disabled={!onSwitch}
            onClick={() => onSwitch?.(item.keyword)}>{item.keyword}<small>{item.총검색량 !== null && item.총검색량 !== undefined ? ` ${fmtNum(num(item.총검색량))}회` : ''}{item.최소노출입찰가 !== null && item.최소노출입찰가 !== undefined ? ` · ${won(num(item.최소노출입찰가))}` : ''}</small></button>)}</div>
        </details>}
        <div className="mkc-notfound-actions">
          <Btn kind="secondary" disabled={loading} onClick={lookNow}>{loading ? '지금 받아 오는 중' : '지금 조회'}</Btn>
          {needsCredentials(sourceWarning(data) || data.error || '') && onOpenSettings
            && <button type="button" className="mk-w-link" onClick={onOpenSettings}>API 설정</button>}
        </div>
      </div>}
      {data?.found && data.live && <Note title="수집 표에 없어 지금 받은 값입니다">{String((data.source as { warning?: string } | undefined)?.warning ?? '수집 표에 없어 검색광고 API 로 지금 받았습니다. 다음 수집부터 표에 들어옵니다.')}</Note>}
      {data?.found && <>
        {data.page1 && (data.page1.모바일 || data.page1.PC || data.page1.error) && <section className="mkc-panel mkc-page1">
          <h4>1페이지에 뜨려면</h4>
          {(['모바일', 'PC'] as const).map((key) => {
            const verdict = data.page1?.[key];
            return verdict ? <p key={key} className="mkc-page1-line">
              <span className={`ads-badge ${page1Tone(verdict.state)}`}>{key} · {page1Label[verdict.state] ?? verdict.state}</span> {verdict.say}</p> : null;
          })}
          {!data.page1.모바일 && !data.page1.PC && <p className="mkc-say">1페이지 값을 받지 못했습니다{data.page1.error ? ` — ${data.page1.error}` : ''}.</p>}
          <p className="mkc-foot">모바일은 5위, PC는 10위까지가 1페이지입니다(네이버가 알려 준 크기). 추정은 «평균 그 순위»라 그 값으로도 밀리는 검색이 있습니다{data.page1.source ? ` · 값: ${data.page1.source}` : ''}.
            직접 검색해 확인하면 노출 수만 늘고, 사무소 IP 를 노출 제한해 두었다면 사무소 컴퓨터에서는 안 보입니다 — 네이버 광고관리자의 노출 진단·미리보기 도구로 확인하세요.</p>
        </section>}
        <section className="mkc-panel mkc-verdict">
          <h4>이 키워드는 어디에 좋은가</h4>
          {verdict?.label
            ? <>
              <strong className="mkc-verdict-label">{verdict.label}</strong>
              {(verdict.reasons ?? []).length > 0 && <ul className="mkc-reasons">{(verdict.reasons ?? []).map((reason) => <li key={reason}>{reason}</li>)}</ul>}
              {verdict.next && <p className="mkc-next">다음 행동 — {verdict.next}</p>}
              {(verdict.basis ?? []).length > 0 && <p className="mkc-foot">쓴 자료 · {(verdict.basis ?? []).join(' · ')}</p>}
            </>
            : <Blank title="아직 결론을 내지 못했습니다" why={data.channel?.why ?? '엔진이 이 검색어의 결론을 내지 않았습니다.'} todo="자료가 더 쌓이면 채워집니다. 아래 값들은 지금 가진 근거 그대로입니다." />}
        </section>

        {/* 「왜 이 검색어가 표에 있나」 — 판정 단계를 순서대로 편다(2026-09-20 지시).
            엔진 `_origin_detail` 이 `scoring.classify` 를 한 번 부르고 편 것이라,
            여기서 다시 판정하지 않는다. 화면이 판정하면 표와 설명이 갈라진다. */}
        {origin?.available && <section className="mkc-panel mkc-origin">
          <h4>왜 이 검색어가 표에 있나</h4>
          <p className="mkc-origin-verdict">
            <b>{origin.relevant ? '산재 관련으로 인정' : '산재 연관성 낮음'}</b>
            {origin.reason ? ` — ${origin.reason}` : ''}
          </p>
          <ol className="mkc-origin-steps">
            {(origin.steps ?? []).map((step) => (
              <li key={step.name}>
                <span className="mkc-origin-name">{step.name}</span>
                <span className="mkc-origin-value">{step.value}</span>
                <span className="mkc-origin-note">{step.note}</span>
              </li>
            ))}
          </ol>
          <dl className="mkc-dl">
            {origin.collected && <div><dt>어떻게 들어왔나</dt><dd>{origin.collected.path}<small>{origin.collected.note}</small></dd></div>}
            {origin.volume_gate && <div><dt>검색량</dt><dd>
              {origin.volume_gate.hidden ? '가려짐(월 10회 미만)' : origin.volume_gate.value === null ? '모름' : `월 ${fmtNum(origin.volume_gate.value)}회`}
              <small>{origin.volume_gate.note}</small></dd></div>}
          </dl>
        </section>}
        {origin && origin.available === false && <Note tone="danger" title="수집 근거를 만들지 못했습니다">{origin.why ?? '어휘 사전을 읽지 못했습니다.'}</Note>}

        <div className="mkc-figures">
          <figure className="mkc-figure">
            <figcaption>검색 추이 <span>최근 12개월 · 상대지수</span></figcaption>
            {trendPoints.length > 1
              ? <Line points={trendPoints} peak={trendPeak} yMax={100} xLabel="달" yLabel="상대지수" />
              : <Blank title="검색 추이를 그리지 못했습니다" why={trend?.warning ?? 'API HUB 인증값이 없어 데이터랩 추이를 받지 못했습니다.'} todo="「API 설정」에서 API HUB 를 연결하면 그려집니다." />}
            {trend?.source && trendPoints.length > 1 && <p className="mkc-foot">{trend.source}</p>}
          </figure>
          <figure className="mkc-figure">
            <figcaption>기기 비중 <span>월 검색량</span></figcaption>
            {devices?.hidden || !deviceBars.length
              ? <Blank title="가려짐" why="네이버가 이 검색어의 기기별 검색량을 가렸습니다." todo="가려진 값은 0 이 아니라 모름입니다 — 지어내지 않습니다." />
              : <><Bars items={deviceBars} />
                {devices?.mobile_share !== null && devices?.mobile_share !== undefined && <p className="mkc-foot">모바일 {fmtPct(devices.mobile_share)}</p>}</>}
          </figure>
          <figure className="mkc-figure">
            <figcaption>1페이지 요금표
              <span className="segmented" role="tablist" aria-label="기기">{(['모바일', 'PC'] as const).map((value) => (
                <button key={value} type="button" role="tab" aria-selected={device === value} className={device === value ? 'active' : ''} onClick={() => setDevice(value)}>{value}</button>
              ))}</span>
            </figcaption>
            {knownBids.length
              ? <div className="mkc-cap-bars"><Bars items={knownBids} format={won} {...(limits?.maxBid ? { cap: { value: limits.maxBid, label: `상한 ${won(limits.maxBid)}` } } : {})} /></div>
              : <Blank title="입찰 기준을 받지 못했습니다" why="네이버 추정 입찰가가 아직 없습니다." todo="「API 설정」에서 검색광고 계정을 연결하면 조회됩니다." />}
            {topRatio !== null && <p className="mkc-foot mkc-ratio">하루진입가로 걸면 1위가의 <b>{topRatio}분의 1</b>입니다{quote?.끝순위 ? ` · 1페이지는 ${quote.끝순위}자리` : ''}.</p>}
            {unknownBids.length > 0 && <p className="mkc-foot">{unknownBids.join(' · ')} — 네이버가 모름(70원은 「싸다」가 아니라 「값을 모른다」입니다)</p>}
          </figure>
        </div>

        <div className="mkc-dialog-grid">
          <section className="mkc-panel">
            <h4>왜 이 점수인가</h4>
            {parts.length
              ? <>
                <Bars items={parts.map((part) => ({ label: part.name, value: Number(part.contribution ?? 0), note: part.note ?? (part.weight !== null ? `가중치 ${fmtNum(part.weight, 2)}` : '') }))} format={(value) => fmtNum(value, 1)} />
                {/* 막대는 «얼마나 올렸나»만 보여 준다. 무엇이 그 값을 만들었는지(경쟁정도 「높음」·글자 수 12)는
                    표로 따로 낸다 — 대표님 지시 2026-09-20. 값·가중치·기준은 전부 엔진이 준 것이다. */}
                <table className="mkc-score-table">
                  <thead><tr><th>항</th><th>이 검색어의 값</th><th>가중치</th><th>기준</th></tr></thead>
                  <tbody>{parts.map((part) => (
                    <tr key={part.name}>
                      <th scope="row">{part.name}</th>
                      <td>{part.value === null || part.value === '' ? '—' : String(part.value)}</td>
                      <td>{part.weight === null ? <span className="muted">곱하지 않음</span> : `×${fmtNum(part.weight, 2)}`}</td>
                      <td className="mkc-score-note">{part.note ?? '—'}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </>
              : <Blank title="점수 구성을 받지 못했습니다" why="엔진이 이 검색어의 점수 항을 내지 않았습니다." todo="수집을 다시 돌리면 항이 채워집니다." />}
            <p className="mkc-foot">점수 = 검색량 × 경쟁 × 의도 × CPC × 롱테일 × 광고밀도 × 타겟적합도{data.score?.total !== null && data.score?.total !== undefined ? ` · 합계 ${fmtNum(data.score.total, 1)}${data.score?.grade ? ` · ${data.score.grade}` : ''}` : ''}.</p>
            <p className="mkc-foot">등급 S·A·B·C 는 <b>그날 수집분 안에서의 백분위</b>(상위 10 · 30 · 60%)입니다 — 절대 기준이 아니고, 수집 묶음이 바뀌면 같은 검색어의 등급도 바뀝니다.</p>
            {data.score?.note && <p className="mkc-foot">{data.score.note}</p>}
          </section>
          <section className="mkc-panel">
            <h4>무엇에 걸리는 말인가</h4>
            <dl className="mkc-dl">
              <div><dt>고객군</dt><dd>{(data.customer_groups ?? []).join(' · ') || '—'}</dd></div>
              <div><dt>축</dt><dd>{(data.axes ?? []).map((axis) => `${axis.axis} ${fmtNum(axis.value, 1)}`).join(' · ') || '—'}</dd></div>
              <div><dt>계절</dt><dd>{data.season ? `${data.season.판정 ?? '—'}${data.season.성수기 ? ` · 성수기 ${data.season.성수기}` : ''}` : '아직 재지 않았습니다'}</dd></div>
              <div><dt>지식iN</dt><dd>{data.kin ? `수집 ${fmtNum(data.kin.count)}건 · 답변 적은 글 ${fmtNum(data.kin.few)}건` : '수집물 없음'}</dd></div>
            </dl>
            {(data.intent?.why ?? []).length > 0 && <p className="mkc-foot">{(data.intent?.why ?? []).join(' · ')}</p>}
          </section>
          <section className="mkc-panel">
            <h4>지금 광고에 있나</h4>
            {data.registered?.in_ads
              ? <dl className="mkc-dl">
                <div><dt>광고그룹</dt><dd>{data.registered.group ?? '—'}</dd></div>
                <div><dt>입찰가</dt><dd>{won(data.registered.bid)}</dd></div>
                <div><dt>등록일</dt><dd>{data.registered.since ?? '—'}</dd></div>
              </dl>
              : <p className="mkc-say">이 검색어는 아직 광고에 없습니다.</p>}
            {data.performance
              ? <dl className="mkc-dl">
                <div><dt>보인 횟수</dt><dd>{fmtNum(data.performance.imp)}</dd></div>
                <div><dt>눌린 횟수</dt><dd>{fmtNum(data.performance.clk)}</dd></div>
                <div><dt>비용</dt><dd>{won(data.performance.cost)}</dd></div>
              </dl>
              : <p className="mkc-say">성과 기록이 없습니다. 여기까지가 광고가 답할 수 있는 범위입니다 — 상담으로 이어졌는지는 이 화면이 모릅니다.</p>}
            {data.demo && <DemoMark />}
          </section>
        </div>

        <section className="mkc-panel mkc-ad-register">
          <h4>광고그룹에 등록</h4>
          {!groups && <><p className="mkc-say">켜는 것은 사무소가 직접 누릅니다. 넣는 것만으로는 돈이 나가지 않습니다.</p>
            <Btn kind="secondary" disabled={busy === 'groups'} onClick={() => void openGroups()}>{busy === 'groups' ? '광고그룹을 읽는 중' : '광고그룹 불러오기'}</Btn></>}
          {groups && (groups.length
            ? <div className="mkc-ad-row">
              <label><span>광고그룹</span>
                <select value={groupId} onChange={(event) => { setGroupId(event.target.value); setPlan(null); }}>
                  <option value="">고르십시오</option>
                  {groups.map((group) => { const id = String(group.nccAdgroupId ?? group.id ?? ''); return <option key={id} value={id}>{group.name ?? id}</option>; })}
                </select>
              </label>
              <Btn kind="secondary" disabled={!groupId || busy === 'plan'} onClick={() => void preview()}>{busy === 'plan' ? '확인 중' : '등록 미리보기'}</Btn>
            </div>
            : <Blank title="광고그룹이 없습니다" why="검색광고 계정에서 읽은 광고그룹이 하나도 없습니다." todo="네이버 검색광고에서 광고그룹을 만든 뒤 다시 불러오십시오." />)}
          {plan && <div className="mkc-plan">
            <dl className="mkc-dl">
              <div><dt>계정 진단</dt><dd>{plan.diag?.통과 ? '통과' : plan.diag?.사유 ?? '미통과'}</dd></div>
              <div><dt>광고그룹</dt><dd>{plan.target?.name ?? '선택 필요'}</dd></div>
              <div><dt>월 최대 추정</dt><dd>{won(plan.plan?.month_cost ?? null)}</dd></div>
              <div><dt>기준값 상한</dt><dd>입찰가 {won(limits?.maxBid)} · 월 {won(limits?.maxMonthCost)}</dd></div>
              <div><dt>최종 주소</dt><dd className="mkc-url">{finalUrl || '랜딩 URL 이 없어 주소를 붙이지 않습니다'}</dd></div>
            </dl>
            {!finalUrl && <p className="mkc-say">{trackingWhy || '「API 설정」의 「랜딩 URL 과 utm」에 주소를 적으면 등록할 때 utm 이 붙은 주소가 함께 들어갑니다.'}</p>}
            {plan.hint && <p className="mkc-say">{plan.hint}</p>}
            {planRows.length
              ? <table className="mkc-table"><thead><tr><th>검색어</th><th className="num">입찰가</th><th className="num">월 최대</th></tr></thead>
                <tbody>{planRows.map((row, index) => <tr key={`${row.키워드 ?? index}`}><td>{row.키워드 ?? keyword}</td><td className="num">{won(row.입찰가 ?? row.bidAmt ?? null)}</td><td className="num">{won(row.월최대비용 ?? null)}</td></tr>)}</tbody></table>
              : <p className="mkc-say">등록하려면 필요한 것을 통과하지 못해 넣을 검색어가 없습니다.</p>}
            {(plan.plan?.skipped ?? []).length > 0 && <details><summary>제외 {fmtNum((plan.plan?.skipped ?? []).length)}개와 이유</summary>
              <ul className="mkc-reasons">{(plan.plan?.skipped ?? []).slice(0, 10).map((row, index) => <li key={index}>{String(row.키워드 ?? row.검색어 ?? '')} — {String(row.사유 ?? '')}</li>)}</ul></details>}
            {!pushed && planRows.length > 0 && plan.diag?.통과 && <Btn disabled={busy === 'push'} onClick={() => setConfirming(true)}>광고에 넣기</Btn>}
          </div>}
          {confirming && <div className="mkc-confirm" role="alertdialog" aria-label="광고 등록 확인">
            <strong>이 검색어를 광고에 넣을까요?</strong>
            <p>{keyword} · 입찰가 {won(planRows[0]?.입찰가 ?? planRows[0]?.bidAmt ?? null)} · 월 최대 {won(plan?.plan?.month_cost ?? null)}. 기준값 상한은 입찰가 {won(limits?.maxBid)} · 월 {won(limits?.maxMonthCost)}입니다. 확인을 누르면 네이버 계정에 실제로 등록됩니다.</p>
            <p className="mkc-url">최종 주소 — {finalUrl || '랜딩 URL 이 없어 주소 없이 등록합니다'}</p>
            <div><Btn kind="quiet" onClick={() => setConfirming(false)}>취소</Btn><Btn disabled={busy === 'push'} onClick={() => void push()}>확인하고 등록</Btn></div>
          </div>}
          {message && <Note title="광고 등록" tone={pushed ? 'success' : 'warning'}>{message}</Note>}
        </section>
      </>}
    </section>
  </div>;
}

// ── 요약 — 예산 페이스 ──────────────────────────────────────────

type Pacing = {
  month: string; budget: number; spent: number; byChannel: Array<{ channel: string; spent: number }>;
  daysElapsed: number; daysInMonth: number; idealToDate: number; projected: number | null;
  status: 'under' | 'on' | 'over'; demoExcluded: boolean; notes: string[];
};
const PACING_SAY: Record<Pacing['status'], string> = { under: '이상선보다 덜 썼습니다', on: '이상선과 비슷합니다', over: '이상선보다 더 썼습니다' };

/**
 * 이번 달 같은 일수 대비. 금고가 달력 기준으로 세어 보낸 값이라 화면이 다시 세지 않는다.
 * `delta` 는 지난달이 0이면 null 이다 — 그 자리에 0% 를 적지 않는다.
 */
type Kpi = { current: number; previous: number; delta: number | null };
type OverviewTrend = { buckets: Array<{ bucket: string; total: number; cells?: Record<string, number> }>; series: string[] };
type Overview = { trend: OverviewTrend; kpi: { inquiries: Kpi; appointments: Kpi; intakes: Kpi } };

// ── 자료 최신화 상태줄 ─────────────────────────────────────────
//
// 아카이브 폴더가 공유 저장소다(계약 §10.2). 자료가 낡았고 아무도 수집 중이 아니면
// 이 화면이 하루 한 번 자동 최신화를 건다. 다른 사람이 이미 돌렸으면 그 결과를 그대로 본다.

/** 탭마다 하루 한 번. 모듈 스코프에 탭별 날짜를 적어 두고 같은 날 같은 탭에서는 다시 걸지 않는다. */
const autoRefreshedOn = new Map<string, string>();
const dayKey = () => { const now = new Date(); return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`; };

/**
 * 탭 ↔ 그 탭이 읽는 수집 작업. **엔진(`serve.TAB_TASKS`)이 정하고 화면은 받아 적는다** —
 * 목록이 두 군데 적히면 화면과 서버의 판정이 갈라진다. 첫 `freshness` 응답에 실려 온다.
 */
let tabTasks: Record<string, string[]> | null = null;

/**
 * 새벽 수집 시각(`대시보드설정.json` 의 `conf.time`). `freshness` 는 이 값을 싣지 않으므로
 * 서버가 수집하는 사무소에서 「다음 hh:mm」을 적으려면 설정을 한 번 따로 읽어야 한다.
 * `''` 는 「물어봤는데 없더라」다 — 그때는 「다음」을 아예 적지 않는다(시각을 지어내지 않는다).
 */
let scheduleTime: string | null = null;

const hhmm = (value?: string | null) => {
  if (!value) return null;
  const at = new Date(value);
  return Number.isNaN(at.valueOf()) ? null : `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};
const mdhm = (value?: string | null) => {
  if (!value) return null;
  const at = new Date(value);
  return Number.isNaN(at.valueOf()) ? null : `${at.getMonth() + 1}.${at.getDate()} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};

// 죽은 잠금(옛 엔진이 남긴 파일, `alive:false`)은 수집 중이 아니다 — 2026-09-13 실화면: 07:32 잠금이 몇 시간째 「수집 중」으로 떠 지식iN 수집을 막았다.
const liveLock = (data: MarketingFreshness | null) => Boolean(data?.lock && data.lock.alive !== false);
const isCollecting = (data: MarketingFreshness | null) => Boolean(data && ((data.running ?? []).length > 0 || liveLock(data)));

export type FreshnessLine = { tone: 'fresh' | 'stale' | 'running' | 'shared' | 'blocked'; text: string; settingsLink?: boolean };

/** 도는 작업 이름 — 상태줄과 「지금 최신화」 버튼이 같은 이름을 쓴다. */
const runningNames = (data: MarketingFreshness | null) => {
  if (!data) return [] as string[];
  const taskName = (key: string) => (data.tasks ?? []).find((task) => task.key === key)?.name ?? key;
  const keys = (data.running ?? []).length ? (data.running ?? []) : (data.lock?.tasks ?? []);
  return keys.map(taskName);
};

/**
 * 상태줄 한 줄. 계약 §10.2 의 네 문구를 그대로 만들고, 오늘 받은 자료면 그렇게 적는다.
 * 지어내지 않는다 — 시각이 없으면 「모름」이라 적고 없는 이름을 채우지 않는다.
 */
export function freshnessLine(data: MarketingFreshness): FreshnessLine {
  const taskName = (key: string) => (data.tasks ?? []).find((task) => task.key === key)?.name ?? key;
  const running = data.running ?? [];
  const newest = (data.tasks ?? []).map((task) => task.collected_at).filter((value): value is string => Boolean(value))
    .sort().slice(-1)[0];
  if (!running.length && data.lock && data.lock.alive === false) {
    const since = hhmm(data.lock.since);
    return { tone: 'blocked', text: `${data.lock.reason || '옛 엔진이 남긴 잠금이 있습니다'}${since ? `(${since}~)` : ''} — 실제 수집 중이 아닙니다. 「지금 최신화」를 누르면 넘겨받아 다시 수집합니다.` };
  }
  if (running.length || data.lock) {
    const names = runningNames(data);
    const who = data.lock?.owner ?? '이 컴퓨터';
    const since = hhmm(data.lock?.since);
    return { tone: 'running', text: `수집 중 — ${names.length ? names.join('·') : '자료 최신화'} (${who}${since ? `, ${since}~` : ''})` };
  }
  // 서버가 새벽에 수집하는 사무소(계약 §15.5). 이 컴퓨터는 읽기만 하므로 「최신화가 필요합니다」가
  // 아니라 서버가 언제 끝냈는지를 적는다. 오늘 기록이 없으면 숨기지 않고 관리자를 부른다.
  if (data.collector?.mode === 'server') {
    const host = data.collector.server_host?.trim() || data.last_run?.host?.trim() || '수집 서버';
    const done = hhmm(data.last_run?.finished_at) ?? hhmm(newest);
    // 다음 시각은 엔진이 실어 보낼 때만 적는다 — 설정값을 화면이 지어내지 않는다.
    const next = data.auto?.time?.trim();
    if (data.today === true && done) {
      return { tone: 'fresh', text: `서버 ${host} 가 ${done} 수집 완료${next ? ` · 다음 ${next}` : ''}` };
    }
    const lastDone = mdhm(data.last_run?.finished_at) ?? mdhm(newest);
    return { tone: 'blocked', text: `서버 수집이 오늘 없음 — 관리자 확인${lastDone ? ` (마지막 수집 ${lastDone})` : ''}` };
  }
  // 「오늘 받았나」는 엔진이 달력 기준으로 판정해 보낸 값이다. 화면이 다시 계산하지 않는다.
  if (data.today === true && newest) {
    return { tone: 'fresh', text: `오늘 받은 자료입니다(${hhmm(newest) ?? '시각 모름'})` };
  }
  if (data.credentials && data.credentials.searchAds === false) {
    return { tone: 'blocked', text: '검색광고 열쇠가 없어 자동 수집을 못 합니다.', settingsLink: true };
  }
  const finished = hhmm(data.last_run?.finished_at);
  // 마지막 수집에서 실패한 작업이 있으면 그것부터 말한다 — 「최신화했습니다」로 덮으면 실패가 숨는다.
  const failed = Object.entries(data.last_run?.results ?? {}).filter(([, state]) => state === 'failed').map(([key]) => key);
  if (failed.length && finished) {
    const key = failed[0]!;
    const tail = (data.last_run?.logs?.[key] ?? []).filter((line) => /오류|예외|중단|Error|Traceback/.test(line)).slice(-1)[0]
      ?? (data.last_run?.logs?.[key] ?? []).slice(-1)[0];
    return { tone: 'blocked', text: `${finished} 수집에서 ${failed.map(taskName).join('·')} 이(가) 실패했습니다${tail ? ` — ${tail.slice(0, 160)}` : ''}` };
  }
  if (data.last_run?.by && finished) {
    return { tone: 'shared', text: `${data.last_run.by} 님이 ${finished} 에 최신화했습니다 — 그대로 봅니다.` };
  }
  const basis = mdhm(newest);
  const stale = data.stale ?? [];
  if (stale.length) {
    return { tone: 'stale', text: `자료 기준 ${basis ?? '모름'} · 최신화가 필요한 자료 ${stale.length}종 (${stale.map(taskName).join('·')})` };
  }
  return { tone: 'fresh', text: `자료 기준 ${basis ?? '모름'} · 최신` };
}

/**
 * 지금 열려 있는 탭의 자료 상태. 상태줄이 한 번 읽고, 그 탭의 위젯들이 함께 읽는다
 * (같은 `freshness` 를 위젯마다 다시 묻지 않는다 — 자료 상태 위젯·지식iN 큐가 이것을 쓴다).
 */
export type FreshnessState = {
  data: MarketingFreshness | null;
  /** 이 탭이 읽는 작업. `null` 은 아직 표를 못 받은 상태, `[]` 는 수집 대상이 아닌 탭. */
  tasks: string[] | null;
  collecting: boolean;
  reason: string;
  notice: string;
  busy: boolean;
  refreshNow: () => void;
};

const FreshnessContext = createContext<FreshnessState | null>(null);
export const useFreshness = () => useContext(FreshnessContext);

/**
 * 탭 하나의 자료 상태를 맡는다(계약 §10.2).
 *
 * 들어올 때 그 탭 작업만 묻고, 오늘 것이 아니면 **탭당 하루 한 번** 자동으로 최신화를 건다.
 * 이미 오늘 받았으면 아무것도 하지 않고, 다른 사람이 돌고 있으면 그 결과를 기다린다.
 * 수집 중일 때만 10초마다 다시 읽고, 탭을 떠나면 그 타이머는 함께 사라진다.
 */
export function MarketingFreshnessProvider({ tab, actor, onRefreshed, children }: {
  tab: string; actor: string; onRefreshed: () => void; children: ReactNode;
}) {
  const [data, setData] = useState<MarketingFreshness | null>(null);
  const [tasks, setTasks] = useState<string[] | null>(tabTasks ? tabTasks[tab] ?? [] : null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  // 「지금 최신화」를 누르면 이 값이 올라가고, 아래 효과가 다시 돌며 폴링을 이어받는다.
  const [pulse, setPulse] = useState(0);
  const wasRunning = useRef(false);

  const read = useCallback(async (keys: string[] | null): Promise<MarketingFreshness | null> => {
    if (!window.chiyu?.marketingConsole) { setReason('Windows 앱에서만 자료 최신화 상태를 읽습니다.'); return null; }
    const result = await window.chiyu.marketingConsole('freshness', keys && keys.length ? { tasks: keys.join(',') } : undefined);
    if (!result.ok) { setReason(readable(result.error ?? '', '자료 최신화 상태')); setData(null); return null; }
    const payload = (result.data ?? {}) as MarketingFreshness;
    if (payload.tabs) tabTasks = payload.tabs;
    // 서버가 수집하는 사무소에서만, 그리고 한 번만 설정을 더 읽어 「다음 hh:mm」을 채운다.
    if (payload.collector?.mode === 'server' && !payload.auto?.time) {
      if (scheduleTime === null) {
        const conf = await window.chiyu.marketingConsole('schedule').catch(() => ({ ok: false, data: null }));
        scheduleTime = conf.ok ? String((conf.data as MarketingSchedule | null)?.conf?.time ?? '').trim() : '';
      }
      if (scheduleTime) payload.auto = { ...(payload.auto ?? {}), time: scheduleTime };
    }
    setReason(''); setData(payload); return payload;
  }, []);

  // 탭을 바꾸면 지난 탭의 안내는 지운다. 「지금 최신화」가 낸 사유는 지우지 않는다 —
  // 그 버튼이 다시 돌린 조회에 안내가 딸려 와야 무엇이 건너뛰어졌는지 화면에 남는다.
  useEffect(() => { setNotice(''); wasRunning.current = false; }, [tab]);

  useEffect(() => {
    let alive = true; let timer = 0;
    const tick = async () => {
      // 첫 호출은 `tasks` 없이 — 엔진이 실어 보내는 탭↔작업 표를 받아야 이 탭 작업을 안다.
      const known = tabTasks ? tabTasks[tab] ?? [] : null;
      if (known && known.length === 0) { setTasks([]); setData(null); return; }
      let current = await read(known).catch((error: unknown) => { setReason(readable((error as Error).message, '자료 최신화 상태')); return null; });
      if (!alive) return;
      const mine = tabTasks ? tabTasks[tab] ?? [] : [];
      setTasks(tabTasks ? mine : null);
      if (known === null && tabTasks) {
        if (!mine.length) { setData(null); return; }
        // 방금 표를 받았다 — 전체가 아니라 이 탭 작업만 다시 묻는다.
        current = await read(mine).catch((error: unknown) => { setReason(readable((error as Error).message, '자료 최신화 상태')); return null; });
        if (!alive) return;
      }
      if (wasRunning.current && !isCollecting(current)) {
        wasRunning.current = false;
        // 새 자료가 들어왔다 — 나눠 쓰던 조회 결과를 버리고 열린 화면을 다시 세운다.
        clearSharedReads();
        onRefreshed();
      }
      // 수집 주체가 아닌 컴퓨터(서버가 수집)는 탭에 들어와도 수집을 걸지 않는다(계약 §15.5).
      // 엔진도 거절하지만 여기서 먼저 멈춰야 거절 사유가 상태줄을 덮지 않는다. 「지금 최신화」는 남는다.
      const mayCollect = current?.collector?.is_collector !== false;
      if (current && mayCollect && !isCollecting(current) && current.today === false && mine.length && autoRefreshedOn.get(tab) !== dayKey()) {
        autoRefreshedOn.set(tab, dayKey());
        const started: { ok: boolean; data?: unknown; error?: string } | undefined =
          await window.chiyu?.marketingConsoleWrite('auto-refresh', { by: actor, tasks: mine })
            .catch((error: unknown) => ({ ok: false, error: (error as Error).message }));
        if (!alive) return;
        if (started && !started.ok) setNotice(started.error ?? '자동 최신화를 시작하지 못했습니다.');
        else {
          const payload = started?.data as { started?: string[]; reason?: string } | undefined;
          setNotice(payload?.reason ?? '');
          current = await read(mine).catch(() => null);
          if (!alive) return;
        }
      }
      if (isCollecting(current)) { wasRunning.current = true; timer = window.setTimeout(() => void tick(), 10_000); }
    };
    void tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [read, tab, actor, onRefreshed, pulse]);

  /** 「지금 최신화」 — 오늘 받았어도 다시 받는다(`force`). 이 탭 작업만 건다. */
  const refreshNow = useCallback(async () => {
    const mine = tabTasks ? tabTasks[tab] ?? [] : [];
    if (!mine.length || !window.chiyu?.marketingConsoleWrite) return;
    setBusy(true); setNotice('');
    try {
      const started = await window.chiyu.marketingConsoleWrite('auto-refresh', { by: actor, tasks: mine, force: true });
      if (!started.ok) setNotice(started.error ?? '최신화를 시작하지 못했습니다.');
      else setNotice((started.data as { reason?: string } | undefined)?.reason ?? '');
    } catch (error) { setNotice(readable((error as Error).message, '최신화 요청')); }
    finally { setBusy(false); setPulse((value) => value + 1); }
  }, [tab, actor]);

  const value = useMemo<FreshnessState>(() => ({
    data, tasks, collecting: isCollecting(data), reason, notice, busy, refreshNow: () => void refreshNow()
  }), [data, tasks, reason, notice, busy, refreshNow]);
  return <FreshnessContext.Provider value={value}>{children}</FreshnessContext.Provider>;
}

/**
 * 헤더 아래 얇은 상태줄. 열린 탭의 자료가 언제 것인지 한 줄로 적고, 오른쪽에 「지금 최신화」를 둔다.
 * 수집 대상이 아닌 탭(플레이스·당근밴드·웹 유입)은 그 사실을 그대로 적는다 — 빈 줄을 남기지 않는다.
 */
export function FreshnessBar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const state = useFreshness();
  if (!state) return null;
  const { data, tasks, reason, notice, busy, collecting } = state;
  const vaultOnly = tasks !== null && tasks.length === 0;
  const line = !vaultOnly && data ? freshnessLine(data) : null;
  const names = runningNames(data).join('·');
  // 「지금 최신화」는 이 엔진에서 실제로 도는 작업이 있을 때만 잠근다. 잠금 파일만으로 잠그면
  // 옛 엔진이 남긴 죽은 잠금에 버튼이 몇 시간씩 사라진다(2026-09-13 실화면). 진짜 남이 수집 중이면 엔진이 사유로 거절한다.
  const running = (data?.running ?? []).length > 0;
  const working = busy || running;
  return <div className={`mkc-freshness${line ? ` ${line.tone}` : ''}`} role="status">
    {(line?.tone === 'running' || collecting) && <i className="mkc-freshness-dot" aria-hidden="true" />}
    <span>{vaultOnly ? '이 화면 자료는 이 컴퓨터 금고 것 — 수집 대상 아님'
      : reason || line?.text || '자료 기준을 확인하는 중입니다.'}</span>
    {line?.settingsLink && <button type="button" onClick={onOpenSettings}>API 설정</button>}
    {notice && <em>{notice}</em>}
    <button type="button" className="mkc-freshness-now" disabled={vaultOnly || working || !data}
      onClick={() => state.refreshNow()}>
      {working ? `수집 중${names ? ` — ${names}` : ''}` : '지금 최신화'}
    </button>
  </div>;
}

// ── API 설정 — 아카이브 폴더(공유) ────────────────────────────

/**
 * 아카이브 폴더가 공유 저장소다(계약 §10.2). 여러 명이 같은 폴더를 보면
 * 한 명이 최신화한 결과를 나머지가 다시 돌리지 않고 읽는다.
 * 금고(SQLite)에 든 자료는 따라가지 않는다 — 그 사실을 화면에 적는다.
 */
export function MarketingArchiveFolder() {
  const [current, setCurrent] = useState<MarketingArchivePath | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const load = useCallback(async () => {
    if (!window.chiyu?.marketingArchivePath) { setMessage('Windows 앱에서만 아카이브 폴더를 고를 수 있습니다.'); return; }
    try { setCurrent(await window.chiyu.marketingArchivePath()); }
    catch (error) { setMessage((error as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const act = async (run: () => Promise<MarketingArchivePath>) => {
    setBusy(true); setMessage('');
    try {
      const next = await run();
      setCurrent(next);
      if (next.error) setMessage(next.error);
      else if (next.changed) setMessage(`아카이브 폴더를 «${next.path}» 로 옮기고 엔진을 다시 세웠습니다.`);
      else setMessage('폴더를 고르지 않아 그대로 둡니다.');
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  };
  return <section className="mkc-section mkc-archive-folder">
    <div className="section-head"><div><h2>아카이브 폴더(공유)</h2>
      <p>여러 명이 같은 자료를 보려면 OneDrive 공유 폴더나 네트워크 드라이브를 고르십시오. 한 명이 최신화하면 모두가 그 결과를 봅니다.</p></div></div>
    <dl className="mkc-dl">
      <div><dt>지금 폴더</dt><dd>{current?.path ?? '읽는 중'}</dd></div>
      <div><dt>기본값 여부</dt><dd>{current ? (current.isDefault ? '기본 위치를 쓰고 있습니다' : '사무소가 고른 공유 폴더입니다') : '—'}</dd></div>
    </dl>
    <div className="mkc-toolbar">
      <Btn kind="secondary" disabled={busy} onClick={() => void act(() => window.chiyu!.chooseMarketingArchivePath())}>폴더 고르기</Btn>
      <Btn kind="quiet" disabled={busy || current?.isDefault === true} onClick={() => void act(() => window.chiyu!.resetMarketingArchivePath())}>기본값으로</Btn>
    </div>
    {message && <Note title="아카이브 폴더">{message}</Note>}
    <p className="mkc-foot">이 컴퓨터에만 저장되는 것: 플레이스 주간 기록 · 당근/밴드 결과 · GA4 캐시(서버판 이관 전까지). 이 셋은 폴더를 옮겨도 따라가지 않습니다.</p>
  </section>;
}

// ── 요약·지식iN — 기회 큐 ───────────────────────────────────────

type KinRow = {
  docId?: string; title: string; url: string; keyword?: string; category?: string; answers?: number | null; age_hours?: number | null;
  adopted?: boolean | null; length?: number | null; terms?: string[]; score?: number | null; snippet?: string; body?: string;
  /** 앱이 새벽에 만들어 둔 초안(계약 §15.4). 없으면 아직 만들지 않은 것이다. */
  draft?: { path?: string; at?: string } | null;
  done?: { at?: string; by?: string } | null;
};
type KinPayload = {
  source?: { label?: string; warning?: string; mode?: string } | string; collected_at?: string; today?: boolean;
  exa?: { configured?: boolean; calls?: number; cached?: number; collecting?: boolean; mode?: string };
  summary?: { total?: number; few?: number; fresh48h?: number; top?: number; drafted?: number; done_today?: number };
  rows?: KinRow[]; error?: string;
};

const ageText = (hours: number | null | undefined) => hours === null || hours === undefined ? '경과 모름' : hours < 48 ? `${Math.round(hours)}시간 전` : `${Math.round(hours / 24)}일 전`;

type CloudDraft = { busy: boolean; text: string; error: string; meta: string; copied: boolean };

/** 초안을 맡길 두 통로. 기본은 값이 들지 않는 OpenRouter 무료 모델, 보조가 로그인한 Claude 다(대표님 2026-09-18). */
type DraftEngine = 'openrouter' | 'claude';
type DraftChoice = { engine: DraftEngine; model: string };
const DRAFT_CHOICE_KEY = 'chiyu.kin.draft.model';

/**
 * 화면이 보여 줄 Claude 모델. 진짜 게이트는 메인(`claudeCliRuntime.resolveDraftModel`)이고
 * 여기 있는 것은 이름표뿐이다 — 목록에 없는 값이 오면 메인이 기본으로 되돌린다.
 */
const CLAUDE_DRAFT_MODELS = [
  { id: 'opus', name: 'Opus — 가장 꼼꼼합니다' },
  { id: 'sonnet', name: 'Sonnet — 더 빠릅니다' }
];

/** 고른 모델은 다음에 열 때도 그대로 쓴다. 저장이 막혀 있어도 이번 선택은 그대로 돈다. */
function readDraftChoice(): DraftChoice {
  try {
    const saved = JSON.parse(localStorage.getItem(DRAFT_CHOICE_KEY) ?? 'null') as Partial<DraftChoice> | null;
    return { engine: saved?.engine === 'claude' ? 'claude' : 'openrouter', model: typeof saved?.model === 'string' ? saved.model : '' };
  } catch { return { engine: 'openrouter', model: '' }; }
}
function writeDraftChoice(choice: DraftChoice): void {
  try { localStorage.setItem(DRAFT_CHOICE_KEY, JSON.stringify(choice)); } catch { /* 저장 못 해도 화면은 그대로 쓴다 */ }
}

/**
 * 목록에서 누른 한 건의 답변 초안 — 에이전트 탭으로 넘기지 않고 이 자리 팝업에서 만든다(대표님 2026-09-17).
 *
 * 모델 호출은 메인 프로세스가 한다(무료 모델 = `kinCloudDraft`, 로그인한 Claude = `claudeCliRuntime.ask`).
 * 무료 모델은 법조 번호를 그럴듯하게 틀리게 적는 일이 잦아(2026-09-16 대조 14건 중 10건) 경고를 접거나
 * 숨기지 않는다. 만든 초안은 저장하지 않는다 — 복사해서 쓴다.
 *
 * 연결·모델 고르기를 **이 팝업 안에서** 끝낸다(대표님 2026-09-18): 키가 없으면 여기서 받고, Claude 가
 * 로그인돼 있지 않으면 여기서 로그인 창을 연다. 설정 화면으로 보내지 않는다 — 초안을 만들려던 자리가 여기다.
 */
function KinDraftDialog({ row, onClose }: { row: KinRow; onClose: () => void }) {
  const frame = useRef<HTMLElement | null>(null);
  const [draft, setDraft] = useState<CloudDraft>({ busy: true, text: '', error: '', meta: '', copied: false });
  const [choice, setChoice] = useState<DraftChoice>(readDraftChoice);
  const [panel, setPanel] = useState(false);
  const [setup, setSetup] = useState<OpenRouterSetup | null>(null);
  const [claude, setClaude] = useState<ClaudeCliStatus | null>(null);
  const [keyInput, setKeyInput] = useState('');
  const [working, setWorking] = useState('');
  const [notice, setNotice] = useState('');

  const loadSetup = useCallback(async () => {
    if (!window.chiyu?.marketingOpenRouterSetup) return;
    setWorking('setup');
    try { setSetup(await window.chiyu.marketingOpenRouterSetup()); }
    catch (reason) { setNotice((reason as Error).message); }
    finally { setWorking(''); }
  }, []);
  const loadClaude = useCallback(async (settle = false) => {
    if (!window.chiyu?.claudeStatus) { setClaude({ installed: false, loggedIn: false }); return null; }
    try { const next = await window.chiyu.claudeStatus(settle); setClaude(next); return next; }
    catch (reason) {
      // 상태를 못 읽었으면 「읽는 중」으로 두지 않는다 — 못 읽었다는 사실과 사유를 그대로 낸다.
      setClaude({ installed: false, loggedIn: false, error: (reason as Error).message });
      setNotice((reason as Error).message);
      return null;
    }
  }, []);

  const make = useCallback(async (picked: DraftChoice) => {
    const bridge = window.chiyu;
    if (!bridge?.marketingKinCloudDraft || !bridge.marketingKinClaudeDraft) {
      setDraft({ busy: false, text: '', error: 'Windows 앱에서만 초안을 만듭니다.', meta: '', copied: false }); return;
    }
    setDraft({ busy: true, text: '', error: '', meta: '', copied: false });
    setNotice('');
    const body = row.body || row.snippet;
    const payload = {
      title: row.title, url: row.url, answers: row.answers ?? null,
      ...(row.keyword ? { keyword: row.keyword } : {}), ...(body ? { body } : {})
    };
    try {
      const result = picked.engine === 'claude'
        ? await bridge.marketingKinClaudeDraft(payload, picked.model || undefined)
        : await bridge.marketingKinCloudDraft(payload, picked.model || undefined);
      if (result.ok) { setDraft({ busy: false, text: result.text, error: '', meta: `${result.model} · ${result.seconds}초`, copied: false }); return; }
      setDraft({ busy: false, text: '', error: result.error, meta: '', copied: false });
      // 못 만들었으면 고치는 자리를 바로 연다 — 키·로그인이 막힌 것이면 여기서 풀 수 있다.
      setPanel(true);
    } catch (reason) {
      setDraft({ busy: false, text: '', error: (reason as Error).message, meta: '', copied: false });
      setPanel(true);
    }
  }, [row]);

  // 팝업이 열리면 지난번에 고른 모델로 한 장 만든다. 이 자동 실행은 한 번뿐이다.
  const started = useRef(false);
  useEffect(() => { if (started.current) return; started.current = true; void make(choice); }, [make, choice]);
  // 연결 상태는 팝업이 열릴 때 한 번 묻는다 — 「바꾸기」를 눌렀을 때 기다리지 않게, 그리고 위 한 줄이
  // 「기본 무료 모델」이 아니라 실제 모델 이름을 보이게. 실패해도 다시 두드리지 않는다(「다시 확인」이 있다).
  const asked = useRef({ setup: false, claude: false });
  useEffect(() => {
    if (!asked.current.setup) { asked.current.setup = true; void loadSetup(); }
    if (!asked.current.claude) { asked.current.claude = true; void loadClaude(); }
  }, [loadSetup, loadClaude]);
  // 설치·로그인 창은 밖에서 끝난다. 끝났는지 3초마다 보고, 5분이 지나면 그만 본다(에이전트 탭과 같은 규칙).
  const claudeBusy = claude?.busy ?? null;
  useEffect(() => {
    if (claudeBusy !== 'login' && claudeBusy !== 'install') return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => { void (async () => {
      if (Date.now() - startedAt > 300_000) { window.clearInterval(timer); await loadClaude(true); setNotice('시간이 지나 그만 확인합니다. 창에서 절차를 마치셨다면 「다시 확인」을 눌러 주십시오.'); return; }
      const next = await loadClaude();
      if (!next) return;
      if (claudeBusy === 'login' && next.loggedIn) { window.clearInterval(timer); await loadClaude(true); setNotice('로그인됐습니다. 이제 Claude 로 초안을 쓸 수 있습니다.'); }
      if (claudeBusy === 'install' && next.installed) { window.clearInterval(timer); await loadClaude(true); setNotice('설치를 확인했습니다. 이어서 「로그인」을 눌러 주십시오.'); }
    })(); }, 3_000);
    return () => window.clearInterval(timer);
  }, [claudeBusy, loadClaude]);
  useEffect(() => { frame.current?.focus(); }, []);
  // Esc 로 닫고, Tab 은 이 상자 안에서만 돈다(키워드 상세 상자와 같은 규칙).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); onClose(); return; }
      if (event.key !== 'Tab' || !frame.current) return;
      const focusable = [...frame.current.querySelectorAll<HTMLElement>('button, input, [href], [tabindex]:not([tabindex="-1"])')].filter((node) => !node.hasAttribute('disabled'));
      if (!focusable.length) return;
      const first = focusable[0]!; const last = focusable[focusable.length - 1]!;
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const copy = async () => {
    try { await navigator.clipboard.writeText(draft.text); setDraft((current) => ({ ...current, copied: true })); }
    catch (reason) { setDraft((current) => ({ ...current, error: `복사하지 못했습니다 — ${(reason as Error).message}` })); }
  };
  const pick = (next: DraftChoice) => { setChoice(next); writeDraftChoice(next); };
  const saveKey = async () => {
    const key = keyInput.trim();
    if (!key) { setNotice('OpenRouter API 키를 붙여 넣어 주십시오.'); return; }
    if (!window.chiyu?.marketingOpenRouterKeySave) { setNotice('Windows 앱에서만 키를 저장합니다.'); return; }
    setWorking('key'); setNotice('');
    try {
      const saved = await window.chiyu.marketingOpenRouterKeySave(key);
      if (!saved.ok) { setNotice(saved.error); return; }
      setSetup(saved.setup); setKeyInput('');
      setNotice(saved.setup.connected ? '키를 저장하고 연결을 확인했습니다.' : saved.setup.error ?? '키를 저장했지만 연결되지 않았습니다. 키를 다시 확인해 주십시오.');
    } catch (reason) { setNotice((reason as Error).message); }
    finally { setWorking(''); }
  };
  const startClaude = async (what: 'login' | 'install') => {
    const bridge = window.chiyu;
    if (!bridge?.claudeLogin || !bridge.claudeInstall) { setNotice('Windows 앱에서만 Claude Code 를 연결합니다.'); return; }
    setWorking(what); setNotice('');
    try {
      const next = what === 'login' ? await bridge.claudeLogin() : await bridge.claudeInstall();
      setClaude(next);
      setNotice(next.error ?? (what === 'login'
        ? '로그인 창을 열었습니다. 브라우저에서 Claude 계정으로 승인해 주십시오 — 끝나면 이 자리가 알아서 바뀝니다.'
        : '설치 창을 열었습니다. 창의 안내를 끝까지 따라가 주십시오.'));
    } catch (reason) { setNotice((reason as Error).message); }
    finally { setWorking(''); }
  };

  const openRouterModels = setup?.models ?? [];
  const currentName = choice.engine === 'claude'
    ? `로그인한 Claude · ${CLAUDE_DRAFT_MODELS.find((model) => model.id === choice.model)?.name.split(' — ')[0] ?? 'Opus'}`
    : `OpenRouter · ${openRouterModels.find((model) => model.id === (choice.model || setup?.defaultModel))?.name ?? (choice.model || '기본 무료 모델')}`;
  const claudeReady = Boolean(claude?.installed && claude.loggedIn);

  return <div className="mkc-dialog-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="mkc-dialog mkc-kin-draft" role="dialog" aria-modal="true" aria-labelledby="mkc-kin-draft-title" ref={frame} tabIndex={-1}>
      <header>
        <div><h3 id="mkc-kin-draft-title">답변 초안</h3><p>{row.title}</p></div>
        <button type="button" aria-label="닫기" className="mkc-dialog-close" onClick={onClose}><X /></button>
      </header>

      <div className="mkc-kin-draft-pick">
        <p><b>모델</b> <span>{currentName}</span>{choice.engine === 'claude' && <em> · 구독 사용량을 씁니다</em>}</p>
        <Btn kind="quiet" onClick={() => setPanel((open) => !open)}>{panel ? '접기' : '바꾸기'}</Btn>
      </div>

      {panel && <div className="mkc-kin-draft-panel">
        {notice && <Note title="모델 연결">{notice}</Note>}

        <fieldset>
          <legend><label><input type="radio" name="mkc-kin-engine" checked={choice.engine === 'openrouter'}
            onChange={() => pick({ engine: 'openrouter', model: setup?.defaultModel ?? '' })} /> OpenRouter 무료 모델 <em>기본</em></label></legend>
          {working === 'setup' ? <Busy label="연결을 확인하는 중" />
            : !setup?.configured ? <>
              <p className="mkc-foot">키를 넣으면 값이 들지 않는 무료 모델로 초안을 씁니다. 카드 등록 없이 openrouter.ai 에서 발급합니다.</p>
              <div className="mkc-kin-draft-key">
                <input type="password" value={keyInput} autoComplete="off" placeholder="OpenRouter API 키를 붙여 넣으십시오"
                  aria-label="OpenRouter API 키" onChange={(event) => setKeyInput(event.target.value)} />
                <Btn disabled={working === 'key'} onClick={() => void saveKey()}>{working === 'key' ? '저장하는 중' : '저장하고 연결'}</Btn>
                <Btn kind="quiet" onClick={() => void window.chiyu?.openExternalHttps('https://openrouter.ai/settings/keys')}>키 발급 페이지 열기</Btn>
              </div>
            </>
            : !setup.connected ? <>
              <Note tone="danger" title="키가 맞지 않습니다">{setup.error ?? '저장된 키로 연결하지 못했습니다.'}</Note>
              <div className="mkc-kin-draft-key">
                <input type="password" value={keyInput} autoComplete="off" placeholder="새 키를 붙여 넣으십시오"
                  aria-label="OpenRouter API 키 다시 넣기" onChange={(event) => setKeyInput(event.target.value)} />
                <Btn disabled={working === 'key'} onClick={() => void saveKey()}>{working === 'key' ? '저장하는 중' : '키 바꾸고 연결'}</Btn>
                <Btn kind="quiet" disabled={working === 'setup'} onClick={() => void loadSetup()}>다시 확인</Btn>
              </div>
            </>
            : <>
              <p className="mkc-foot">연결됐습니다 · 값이 들지 않는 모델 {openRouterModels.length}개{setup.error ? ` · ${setup.error}` : ''}</p>
              <div className="mkc-kin-draft-models" role="radiogroup" aria-label="OpenRouter 무료 모델">
                {openRouterModels.map((model) => <label key={model.id}>
                  <input type="radio" name="mkc-kin-model" checked={choice.engine === 'openrouter' && (choice.model || setup.defaultModel) === model.id}
                    onChange={() => pick({ engine: 'openrouter', model: model.id })} />
                  <span>{model.name}{model.id === setup.defaultModel ? ' · 기본' : ''}</span>
                </label>)}
              </div>
            </>}
        </fieldset>

        <fieldset>
          <legend><label><input type="radio" name="mkc-kin-engine" checked={choice.engine === 'claude'} disabled={!claudeReady}
            onChange={() => pick({ engine: 'claude', model: choice.engine === 'claude' && choice.model ? choice.model : 'opus' })} /> 로그인한 Claude <em>보조</em></label></legend>
          {!claude ? <Busy label="Claude Code 상태를 읽는 중" />
            : !claude.installed ? <>
              <p className="mkc-foot">이 컴퓨터에 Claude Code 가 없습니다. 설치한 뒤 사무소 계정으로 로그인하면 그 계정으로 초안을 씁니다.</p>
              <div className="mkc-toolbar">
                <Btn kind="secondary" disabled={working === 'install'} onClick={() => void startClaude('install')}>설치</Btn>
                <Btn kind="quiet" onClick={() => void loadClaude(true)}>다시 확인</Btn>
              </div>
            </>
            : !claude.loggedIn ? <>
              <p className="mkc-foot">설치돼 있습니다{claude.version ? ` · ${claude.version}` : ''}. 로그인하면 그 계정의 모델로 초안을 씁니다.</p>
              <div className="mkc-toolbar">
                <Btn kind="secondary" disabled={working === 'login'} onClick={() => void startClaude('login')}>로그인</Btn>
                <Btn kind="quiet" onClick={() => void loadClaude(true)}>다시 확인</Btn>
              </div>
            </>
            : <>
              <p className="mkc-foot">{claude.account ?? '로그인됨'}{claude.subscription ? ` · ${claude.subscription}` : ''} — 이 계정의 사용량을 씁니다.</p>
              <div className="mkc-kin-draft-models" role="radiogroup" aria-label="Claude 모델">
                {CLAUDE_DRAFT_MODELS.map((model) => <label key={model.id}>
                  <input type="radio" name="mkc-kin-model" checked={choice.engine === 'claude' && (choice.model || 'opus') === model.id}
                    onChange={() => pick({ engine: 'claude', model: model.id })} />
                  <span>{model.name}</span>
                </label>)}
              </div>
            </>}
        </fieldset>

        <div className="mkc-toolbar">
          <Btn disabled={draft.busy} onClick={() => { setPanel(false); void make(choice); }}>이 모델로 초안 만들기</Btn>
        </div>
      </div>}

      {draft.busy && <Busy label={choice.engine === 'claude'
        ? 'Claude 가 초안을 쓰는 중 — 1~3분 걸립니다'
        : '클라우드 모델이 초안을 쓰는 중 — 보통 30~60초 걸립니다'} />}
      {draft.error && <Note tone="danger" title="초안을 만들지 못했습니다">{draft.error}</Note>}
      {draft.text && <>
        {choice.engine === 'claude'
          ? <Note tone="warning" title="올리기 전에 법조 번호를 원문과 대조해 주십시오">AI 가 쓴 초안입니다. 국가법령정보센터에서 번호와 조문 제목을 확인한 뒤 올립니다.</Note>
          : <Note tone="warning" title="올리기 전에 법조 번호를 원문과 대조해 주십시오">무료 모델은 조문 번호를 그럴듯하게 틀리게 적는 일이 잦습니다. 국가법령정보센터에서 번호와 조문 제목을 확인한 뒤 올립니다.</Note>}
        <div className="mkc-kin-draft-text" aria-live="polite">{draft.text}</div>
        <p className="mkc-foot">{draft.meta} · 저장되지 않습니다 — 복사해서 쓰십시오.</p>
      </>}
      <div className="mkc-toolbar mkc-kin-draft-actions">
        <Btn disabled={!draft.text || draft.busy} onClick={() => void copy()}>{draft.copied ? '복사했습니다' : '초안 복사'}</Btn>
        <Btn kind="secondary" disabled={draft.busy} onClick={() => void make(choice)}>다시 만들기</Btn>
        <Btn kind="quiet" onClick={onClose}>닫기</Btn>
      </div>
    </section>
  </div>;
}

/**
 * 오늘 답할 지식iN 질문(계약 §15.3·§15.5).
 *
 * 엔진이 새벽에 세워 둔 `kin-queue` 를 그대로 편다 — 화면이 다시 고르거나 점수를 매기지 않는다.
 * 초안은 메인 프로세스가 새벽에 만들어 아카이브에 두고, 여기서는 복사·열기만 한다. 아직 초안이 없는 질문은
 * 「답변 초안」을 누르면 이 자리 팝업에서 클라우드 모델이 한 장 쓴다(`KinDraftDialog`).
 * 답변을 마치면 그 사실을 대기열에 적어 다음 날 같은 질문이 다시 올라오지 않게 한다.
 */
export function KinOpportunities({ limit = 20, actor }: { limit?: number; actor: string }) {
  const { data, error, loading, reload } = useEngine<KinPayload>('kin-queue', { limit });
  const freshness = useFreshness();
  const collecting = freshness?.collecting ?? false;
  // 수집 주체가 아닌 컴퓨터는 초안을 만들지 않는다 — 서버가 만든 것을 읽기만 한다(계약 §15.5).
  const mayDraft = freshness?.data?.collector?.is_collector !== false;
  const [drafts, setDrafts] = useState<MarketingDraftsStatus | null>(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  // 「답변 완료」를 누른 줄은 다음 조회 전까지 화면에서 내린다(대기열 파일에는 이미 적혔다).
  const [finished, setFinished] = useState<string[]>([]);
  const [drafting, setDrafting] = useState<KinRow | null>(null);
  const rows = (data?.rows ?? []).filter((row) => !row.done?.at && !finished.includes(String(row.docId ?? '')));

  const readDrafts = useCallback(async () => {
    if (!window.chiyu?.marketingDraftsStatus) return;
    try { setDrafts(await window.chiyu.marketingDraftsStatus()); }
    catch (reason) { setMessage((reason as Error).message); }
  }, []);
  useEffect(() => { void readDrafts(); }, [readDrafts, data]);

  const makeDrafts = async () => {
    if (!window.chiyu?.marketingDraftsRun) { setMessage('Windows 앱에서만 초안을 만듭니다.'); return; }
    setBusy('drafts'); setMessage('');
    try {
      const result = await window.chiyu.marketingDraftsRun();
      setDrafts(result);
      setMessage(result.error ?? `오늘 초안 ${result.generated}건을 만들어 두었습니다.`);
      reload();
    } catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(''); }
  };
  const copyDraft = async (docId: string) => {
    if (!window.chiyu?.marketingDraftRead) { setMessage('Windows 앱에서만 초안을 읽습니다.'); return; }
    setBusy(docId); setMessage('');
    try {
      const found = await window.chiyu.marketingDraftRead(docId);
      if (!found.ok || !found.text) { setMessage(found.error ?? '초안을 읽지 못했습니다.'); return; }
      await navigator.clipboard.writeText(found.text);
      setMessage('초안을 복사했습니다. 올리기 전에 내용을 검토해 주십시오.');
    } catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(''); }
  };
  const openDraft = async (docId: string) => {
    if (!window.chiyu?.marketingDraftOpen) { setMessage('Windows 앱에서만 초안을 엽니다.'); return; }
    const opened = await window.chiyu.marketingDraftOpen(docId)
      .catch((reason: unknown) => ({ opened: false, error: (reason as Error).message }));
    if (!opened.opened) setMessage(opened.error ?? '초안 파일을 열지 못했습니다.');
  };
  const markDone = async (docId: string) => {
    if (!window.chiyu?.marketingConsoleWrite) { setMessage('Windows 앱에서만 답변 완료를 적습니다.'); return; }
    setBusy(docId); setMessage('');
    try {
      const written = await window.chiyu.marketingConsoleWrite('kin-queue/done', { docId, by: actor });
      if (!written.ok) { setMessage(written.error ?? '답변 완료를 적지 못했습니다.'); return; }
      setFinished((current) => [...current, docId]);
    } catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(''); }
  };

  const head = `오늘 답할 질문 ${rows.length}${drafts ? ` · 초안 ${drafts.generated}/${drafts.limit}` : ''}`;
  return <section className="mkc-section">
    <div className="section-head"><div><h2>답변할 지식iN</h2>
      <p>{head} — 답변이 적고 새로 올라온 질문을 위로 올립니다. 점수는 줄 세우기용이며 절대 기준이 아닙니다.</p></div>
      <div className="mkc-toolbar">
        <Btn kind="quiet" disabled={!mayDraft || busy === 'drafts'} onClick={() => void makeDrafts()}>{busy === 'drafts' ? '초안 만드는 중' : '초안 지금 만들기'}</Btn>
        <Btn kind="quiet" disabled={loading} onClick={reload}>대기열 다시 읽기</Btn>
      </div></div>
    {!mayDraft && <Note title="이 컴퓨터는 초안을 만들지 않습니다">수집 주체가 서버로 지정돼 있어 초안은 서버가 새벽에 만듭니다. 여기서는 만들어진 초안을 복사·열기만 합니다.</Note>}
    {drafts?.error && <Note tone="warning" title="새벽 초안">{drafts.error}</Note>}
    {message && <Note title="지식iN 대기열">{message}</Note>}
    {data?.exa?.configured === false && <Note tone="warning" title="Exa 검색이 연결되지 않았습니다">저장된 지식iN 수집물만으로 대기열을 세웠습니다. 「API 설정」에 Exa 검색 API 키를 넣으면 통합 상위 노출 글까지 함께 찾습니다.</Note>}
    {collecting && !rows.length ? <Busy label="수집 중 — 끝나면 자동으로 채워집니다" />
      : loading && !data ? <Busy label="오늘 답할 질문을 세는 중" />
      : error ? <Blank title="답변 대기열을 읽지 못했습니다" why={error} todo="엔진이 켜져 있는지 확인한 뒤 다시 읽어 주십시오." />
        : rows.length ? <ol className="mkc-kin-list">{rows.map((row, index) => {
          const docId = String(row.docId ?? '');
          const drafted = Boolean(row.draft?.path);
          return <li key={row.url || docId || index}>
            <div className="mkc-kin-rank">{index + 1}</div>
            <div className="mkc-kin-main">
              <div className="mkc-kin-meta">{row.category && <em>{row.category}</em>}{row.keyword && <span>{row.keyword}</span>}
                <span>답변 {row.answers === null || row.answers === undefined ? '모름' : `${row.answers}개`}</span>
                <span>{ageText(row.age_hours)}</span>
                {row.adopted === true && <span>채택됨</span>}
                {drafted && <em className="mkc-kin-drafted">초안 있음</em>}</div>
              <h3>{row.title}</h3>
              {(row.snippet || row.body) && <p>{String(row.snippet || row.body).slice(0, 160)}</p>}
              <div className="mkc-kin-actions">
                {row.url && <Btn kind="quiet" onClick={() => void window.chiyu?.openExternalHttps(row.url)}>지식iN 열기</Btn>}
                {drafted && docId
                  ? <><Btn kind="quiet" disabled={busy === docId} onClick={() => void copyDraft(docId)}>초안 복사</Btn>
                    <Btn kind="quiet" onClick={() => void openDraft(docId)}>초안 열기</Btn></>
                  : <Btn kind="quiet" onClick={() => setDrafting(row)}>답변 초안</Btn>}
                {docId && <Btn kind="quiet" disabled={busy === docId} onClick={() => void markDone(docId)}>답변 완료</Btn>}
              </div>
            </div>
            <b className="mkc-kin-score">{fmtNum(num(row.score), 2)}</b>
          </li>;
        })}</ol>
          : <Blank title="지금 답할 질문이 없습니다" why={data?.error ?? (data?.today === false ? '오늘 수집한 대기열이 아직 없습니다.' : '기준(답변 적음·48시간·미채택)에 걸리는 질문이 없습니다.')} todo="새벽 수집이 끝나면 오늘 답할 질문이 다시 채워집니다." />}
    {data?.collected_at && <p className="mkc-foot">{typeof data.source === 'string' ? data.source : data.source?.label ?? '지식iN 답변 대기열'} · {String(data.collected_at).replace('T', ' ')} 기준{typeof data.source === 'object' && data.source?.warning ? ` · ${data.source.warning}` : ''}</p>}
    {drafting && <KinDraftDialog row={drafting} onClose={() => setDrafting(null)} />}
  </section>;
}

// ── 요약 — 매체 현황 넉 장 ──────────────────────────────────────

type AdRow = { keyword: string; group?: string | null; bid?: number | null; registered_at?: string | null; status?: string; imp?: number | null; clk?: number | null; cost?: number | null; cpc?: number | null; avg_rank?: number | null; intent?: string | null; url?: string | null };
type AdRegistry = {
  demo?: boolean; source?: unknown;
  rows?: AdRow[];
  totals?: { count?: number; on?: number; cost?: number | null; clk?: number | null; cpc?: number | null };
  groups?: Array<{ id: string; name: string; count: number }>;
};
type PlaceWeekly = {
  items: Array<Record<string, unknown>>; latest: Record<string, unknown> | null; missingWeeks: number;
  series: { weeks: string[]; views: number[]; calls: number[]; directions: number[]; saves: number[]; reviews: number[] };
  reviewCallFit: { n: number; slope: number; intercept: number; r2: number } | null;
  reference: { callsPer100Reviews: number; directionsPer100Reviews: number; source: string };
};
type ChannelResults = {
  items: Array<{ id: string; channel: string; period_start: string; period_end: string; spend: number; impressions: number; clicks: number; leads: number; note?: string | null; ctr: Interval; cpc: number | null; cpl: number | null }>;
  byChannel: Array<{ channel: string; spend: number; impressions: number; clicks: number; leads: number; ctr: Interval; cpl: number | null; minUnit: number; rule: string }>;
  rules: Record<string, { minDaily?: number; minCpm?: number; minBid?: number; maxBid?: number; dailyCap?: number; unit: string; note?: string }>;
};
type Ga4Report = {
  configured: boolean; fetchedAt?: string | null; cached?: boolean; days?: number;
  channels?: Array<{ source: string; medium: string; group: string; sessions: number; engaged: number; conversions: number; cvr: Interval }>;
  landing?: Array<{ page: string; sessions: number; conversions: number; cvr: Interval }>;
  terms?: Array<{ term: string; source: string; medium: string; sessions: number; engaged: number; conversions: number; cvr: Interval }>;
  daily?: Array<{ date: string; paid: number; organic: number; conversions: number }>;
  totals?: { sessions: number; engaged: number; conversions: number };
  thresholded?: boolean; error?: string | null;
};

// ── 키워드 탭 — 시장 구조 ────────────────────────────────────────

/** 사분면 하나. 「시장 구조 보기」를 펼쳤을 때만 마운트된다(그때 읽는다). */
export function KeywordCharts() {
  const { data, error, loading } = useEngine<{ rows?: KeywordRow[]; total?: number }>('keywords', { limit: 100, sort: 'score' });
  const rows = data?.rows ?? [];
  const points = useMemo(() => rows
    .map((row) => {
      const volume = num(row.총검색량); const rank = COMPETITION_RANK[String(row.경쟁정도 ?? '')];
      if (!volume || volume <= 0 || !rank) return null;
      return {
        x: Math.log10(volume), y: rank, label: String(row.키워드 ?? ''), tone: Math.min(intentStage(row.검색의도), 5) - 1,
        detail: `${row.키워드} · 검색량 ${fmtNum(volume)} · 경쟁 ${row.경쟁정도} · ${intentLabel(row.검색의도)}`
      };
    })
    .filter((point): point is { x: number; y: number; label: string; tone: number; detail: string } => point !== null), [rows]);
  const legend = useMemo(() => [...new Set(rows.map((row) => intentLabel(row.검색의도)))].sort(intentSort)
    .map((label) => ({ label, tone: Math.min(intentStage(label), 5) - 1 })), [rows]);
  // 제목은 늘 서 있고, 몸통만 「읽는 중·왜 없는지·그림」으로 바뀐다.
  const state = loading && !data ? <Busy label="키워드 표를 읽는 중" />
    : error ? <Blank title="키워드 표를 읽지 못했습니다" why={error} todo="엔진이 켜져 있는지 확인해 주십시오. 자료 자체는 자동으로 최신화합니다." /> : null;
  return <div className="analysis-grid">
    <ChartFrame title="검색량과 경쟁" definition="가로는 월 검색량(로그 눈금), 세로는 광고 경쟁 정도, 색은 검색 의도입니다. 점을 마우스로 짚으면 검색어가 뜹니다."
      n={points.length} footnote="검색량이 가려진 검색어와 경쟁 정도가 없는 검색어는 그리지 않습니다." className="span-2">
      {state ?? <Quadrant points={points} ySplit={2} xLabel="월 검색량(로그 눈금)" yLabel="경쟁 정도"
        xFormat={(value) => fmtNum(10 ** value)} yFormat={(value) => value <= 1.2 ? '낮음' : value >= 2.8 ? '높음' : '중간'}
        legend={legend} />}
    </ChartFrame>
  </div>;
}

// ── 검색광고 탭 ─────────────────────────────────────────────────

/**
 * 측정 링크 만들기 — 매체를 고르면 그 매체의 규칙대로 주소가 완성된다.
 *
 * 알고리즘 출처는 인수인계 꾸러미(`utmLink.ts` 머리 주석). 화면은 우리 규격으로 다시 그렸다.
 * 광고 등록에 쓰는 주소는 설정의 「랜딩 URL 과 utm」이 정본이고, 이 상자는 **광고 밖 매체**
 * (당근·밴드·파워컨텐츠·플레이스·QR)와 키워드별 확인용이다.
 */
export function UtmLinkDialog({ keywords, landingUrl, onClose }: { keywords: string[]; landingUrl: string; onClose: () => void }) {
  const frame = useRef<HTMLElement | null>(null);
  const [channelId, setChannelId] = useState(UTM_CHANNELS[0]!.id);
  const channel: UtmChannel = channelById(channelId);
  const [keyword, setKeyword] = useState(keywords[0] ?? '');
  const [values, setValues] = useState<UtmValues>(() => valuesFor(UTM_CHANNELS[0]!, landingUrl, keywords[0] ?? ''));
  const [copied, setCopied] = useState(false);

  const pickChannel = (id: string) => {
    const next = channelById(id);
    setChannelId(id);
    setValues((current) => valuesFor(next, current.base, keyword));
    setCopied(false);
  };
  const pickKeyword = (next: string) => {
    setKeyword(next);
    if (channel.termMode === 'keyword') setValues((current) => ({ ...current, term: next }));
    setCopied(false);
  };
  const set = (name: keyof UtmValues, value: string) => { setValues((current) => ({ ...current, [name]: value })); setCopied(false); };
  const tidy = (name: 'source' | 'medium' | 'campaign' | 'content') => set(name, cleanTag(values[name]));

  useEffect(() => { frame.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); onClose(); return; }
      if (event.key !== 'Tab' || !frame.current) return;
      const focusable = [...frame.current.querySelectorAll<HTMLElement>('button, input, select, [tabindex]:not([tabindex="-1"])')].filter((node) => !node.hasAttribute('disabled'));
      if (!focusable.length) return;
      const first = focusable[0]!; const last = focusable[focusable.length - 1]!;
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const built = buildUtmUrl(values);
  const copy = async () => {
    if (!built.ok) return;
    try { await navigator.clipboard.writeText(built.url); setCopied(true); } catch { setCopied(false); }
  };
  const field = (name: 'source' | 'medium' | 'campaign' | 'content', label: string) => {
    const problems = tagProblems(values[name]);
    return <label className="mkc-utm-field">
      <span>utm_{name}<small>{label}</small></span>
      <input value={values[name]} onChange={(event) => set(name, event.target.value)} onBlur={() => tidy(name)}
        list={name === 'content' && channel.contentOptions ? 'mkc-utm-content-options' : undefined} />
      {problems.length > 0 && <em className="mkc-utm-warn">{problems.join(' · ')} — 칸을 벗어나면 자동으로 바로잡습니다</em>}
    </label>;
  };

  return <div className="mkc-dialog-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="mkc-dialog mkc-utm" role="dialog" aria-modal="true" aria-labelledby="mkc-utm-title" ref={frame} tabIndex={-1}>
      <header>
        <div><h3 id="mkc-utm-title">측정 링크 만들기</h3>
          <p>매체를 고르면 그 매체의 규칙대로 주소가 완성됩니다. 만든 주소를 광고관리자에 붙여 넣으십시오.</p></div>
        <button type="button" aria-label="닫기" className="mkc-dialog-close" onClick={onClose}><X /></button>
      </header>

      <div className="mkc-utm-chips" role="group" aria-label="매체">
        {UTM_CHANNELS.map((item) => <button key={item.id} type="button"
          className={`mkc-chip${item.id === channelId ? ' on' : ''}`} aria-pressed={item.id === channelId}
          onClick={() => pickChannel(item.id)}>{item.name}</button>)}
      </div>

      <div className="mkc-utm-grid">
        <label className="mkc-utm-field mkc-utm-wide">
          <span>도착 주소<small>UTM 을 붙일 우리 홈페이지 주소</small></span>
          <input value={values.base} onChange={(event) => set('base', event.target.value)}
            onBlur={() => set('base', normalizeBase(values.base))} placeholder="https://chiyusanjae.com/" />
        </label>
        {field('source', '어디서 왔나')}
        {field('medium', '어떤 방식인가')}
        {field('campaign', '어느 집행인가')}
        {field('content', channel.contentOptions ? '광고그룹 — 기기별로 나눈 뒤에 값이 맞습니다' : '소재 — 어느 광고·글이었나')}
        {channel.contentOptions && <datalist id="mkc-utm-content-options">{channel.contentOptions.map((option) => <option key={option} value={option} />)}</datalist>}
        {channel.termMode === 'keyword' && <label className="mkc-utm-field mkc-utm-wide">
          <span>utm_term<small>검색어 — 등록된 검색어를 고르거나 직접 적습니다</small></span>
          <div className="mkc-utm-term">
            {keywords.length > 0 && <select value={keywords.includes(keyword) ? keyword : ''} onChange={(event) => pickKeyword(event.target.value)}>
              <option value="">직접 적기</option>
              {keywords.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>}
            <input value={values.term} onChange={(event) => set('term', event.target.value)} placeholder="어깨 회전근개 산재" />
          </div>
        </label>}
        {channel.termMode === 'macro' && <label className="mkc-utm-field mkc-utm-wide">
          <span>utm_term<small>{channel.termNote}</small></span>
          <input value={values.term} onChange={(event) => set('term', event.target.value)} />
        </label>}
      </div>
      {channel.termMode === 'none' && <Note title="이 매체는 검색어 칸을 쓰지 않습니다">{channel.termWhy}</Note>}

      <div className="mkc-utm-out">
        <span>완성 주소</span>
        <code className="mkc-url">{built.ok ? built.url : built.why}</code>
      </div>
      <Note tone={channel.danger ? 'warning' : 'info'} title={channel.where}>{channel.note}</Note>
      <p className="mkc-foot">넣은 위치 기본값 — {channel.place}. 광고 등록에 실려 나가는 주소는 「API 설정」의 랜딩 URL·utm 이 정본입니다.</p>
      <div className="mkc-toolbar mkc-utm-actions">
        <Btn disabled={!built.ok} onClick={() => void copy()}>{copied ? '복사했습니다' : '주소 복사'}</Btn>
        <Btn kind="quiet" onClick={onClose}>닫기</Btn>
      </div>
    </section>
  </div>;
}

export function AdsWorkspace() {
  const { data, error, loading, reload } = useEngine<AdRegistry>('ad-registry', undefined, true);
  const limits = useSharedAnalysis<Limits>('marketingLimits');
  // 등록할 때 검색어마다 붙는 최종 주소(계약 §14.2). 검색어 자리만 비워 둔 꼴로 보인다.
  const tracking = useSharedAnalysis<Tracking>('marketingTracking');
  const urlPattern = tracking.data?.landingUrl ? trackedUrl(tracking.data, 'KEYWORD').replace('KEYWORD', '{검색어}') : '';
  const [sort, setSort] = useState<'cost' | 'clk' | 'bid' | 'keyword'>('cost');
  const [status, setStatus] = useState<'all' | 'on' | 'paused'>('all');
  const [picked, setPicked] = useState<string[]>([]);
  const [pausePlan, setPausePlan] = useState<{ keywords: string[]; pause: boolean; preview: Record<string, unknown> } | null>(null);
  // 지우기(2026-09-28) — 되돌릴 수 없다. 미리보기로 계정에서 실제로 찾은 것만 확인창에 올린다.
  const [removePlan, setRemovePlan] = useState<{ keywords: string[]; found: Array<{ 키워드: string; 광고그룹?: string }>; missing: Array<{ 키워드: string }> } | null>(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  // 입찰가 조정 — 행에서 숫자를 고치고, 확인창을 누른 뒤에만 네이버로 나간다(계약 §13.2).
  const [editing, setEditing] = useState<string>('');
  const [draftBid, setDraftBid] = useState('');
  const [bidAsk, setBidAsk] = useState<{ keyword: string; bid: number; current: number | null } | null>(null);
  const [utmOpen, setUtmOpen] = useState(false);

  const rows = useMemo(() => {
    const all = (data?.rows ?? []).filter((row) => status === 'all' || (row.status ?? 'on') === status);
    const value = (row: AdRow) => sort === 'keyword' ? 0 : Number((sort === 'cost' ? row.cost : sort === 'clk' ? row.clk : row.bid) ?? 0);
    return [...all].sort((left, right) => sort === 'keyword' ? left.keyword.localeCompare(right.keyword) : value(right) - value(left));
  }, [data, sort, status]);

  const toggle = (keyword: string) => setPicked((current) => current.includes(keyword) ? current.filter((item) => item !== keyword) : [...current, keyword]);
  const planPause = async (pause: boolean) => {
    if (!picked.length) { setMessage('상태를 바꿀 광고 검색어를 먼저 고르십시오.'); return; }
    setBusy('pause-plan'); setMessage('');
    try { const preview = await engineWrite<Record<string, unknown>>('ads/pause/plan', { keywords: picked, pause }); setPausePlan({ keywords: picked, pause, preview }); }
    catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(''); }
  };
  const runPause = async () => {
    if (!pausePlan) return;
    setBusy('pause'); const { keywords, pause } = pausePlan; setPausePlan(null);
    try { const result = await engineWrite<{ error?: string }>('ads/pause', { keywords, pause, confirm: true }); setMessage(result.error ?? `${keywords.length}개 광고 상태 변경을 확인했습니다.`); setPicked([]); reload(); }
    catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(''); }
  };
  const planRemove = async () => {
    if (!picked.length) { setMessage('지울 광고 검색어를 먼저 고르십시오.'); return; }
    setBusy('remove-plan'); setMessage('');
    try {
      const preview = await engineWrite<{ 찾음?: Array<{ 키워드: string; 광고그룹?: string }>; 못찾음?: Array<{ 키워드: string }> }>('ads/remove/plan', { keywords: picked });
      setRemovePlan({ keywords: picked, found: preview.찾음 ?? [], missing: preview.못찾음 ?? [] });
    } catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(''); }
  };
  const runRemove = async () => {
    if (!removePlan) return;
    setBusy('remove'); const { keywords } = removePlan; setRemovePlan(null);
    try { const result = await engineWrite<{ 요약?: string }>('ads/remove', { keywords, confirm: true }); setMessage(result.요약 ?? `${keywords.length}개 지우기를 보냈습니다.`); setPicked([]); reload(); }
    catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(''); }
  };
  const startEdit = (row: AdRow) => { setEditing(row.keyword); setDraftBid(num(row.bid) === null ? '' : String(Math.round(Number(row.bid)))); setMessage(''); };
  const askBid = (row: AdRow) => {
    const next = Number(draftBid);
    if (!Number.isFinite(next) || next <= 0) { setMessage('입찰가는 0보다 큰 숫자여야 합니다.'); return; }
    setBidAsk({ keyword: row.keyword, bid: Math.round(next), current: num(row.bid) });
  };
  const runBid = async () => {
    if (!bidAsk) return;
    const { keyword, bid } = bidAsk; setBidAsk(null); setBusy('bid');
    try {
      const result = await engineWrite<{ error?: string; 요약?: string }>('ads/bid', { items: [{ keyword, bid }], confirm: true });
      // 엔진이 상한 초과·미등록을 거절하면 그 문장을 그대로 보인다.
      setMessage(result?.error ?? result?.요약 ?? `${keyword} 입찰가를 ${won(bid)} 로 보냈습니다.`);
      setEditing(''); reload();
    } catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(''); }
  };
  const totals = data?.totals;
  const overBid = (data?.rows ?? []).filter((row) => limits.data && Number(row.bid ?? 0) > limits.data.maxBid);
  return <div className="analysis marketing-analysis">
    {data?.demo && <Note tone="warning" title="연습용 자료입니다">아래 비용·성과는 실제 사무소 것이 아닙니다. 「API 설정」에서 검색광고 계정을 연결하면 실제 자료로 바뀝니다.</Note>}
    {message && <Note title="광고 작업">{message}</Note>}
    <dl className="analysis-metrics">
            <div><dt>등록 검색어</dt><dd>{fmtNum(totals?.count ?? 0)}개</dd><small>켜짐 {fmtNum(totals?.on ?? 0)}개</small></div>
            <div><dt>비용 합계</dt><dd>{data?.demo ? '—' : won(totals?.cost ?? null)}</dd><small>{data?.demo ? '연습용 자료라 비워 둡니다' : '엔진 성과 집계'}</small></div>
            <div><dt>눌린 횟수</dt><dd>{data?.demo ? '—' : fmtNum(totals?.clk ?? null)}</dd><small>여기까지가 광고가 답할 수 있는 범위입니다</small></div>
    </dl>
    <p className="mkc-foot">기준값 상한 {limits.data ? `입찰가 ${won(limits.data.maxBid)} · 월 ${won(limits.data.maxMonthCost)}` : '미설정'} · 켜고 끄기는 확인창을 누른 뒤에만 나갑니다 · 최종 주소 <span className="mkc-url">{urlPattern || (tracking.error ? `읽지 못했습니다 — ${tracking.error}` : '아직 없음 — 「API 설정」의 「랜딩 URL 과 utm」에 주소를 적으면 붙습니다')}</span>
      {' '}<button type="button" className="mk-w-link" onClick={() => setUtmOpen(true)}>측정 링크 만들기</button></p>
    {utmOpen && <UtmLinkDialog keywords={(data?.rows ?? []).map((row) => row.keyword).filter(Boolean)}
      landingUrl={tracking.data?.landingUrl ?? ''} onClose={() => setUtmOpen(false)} />}
          {overBid.length > 0 && <Note tone="warning" title={`입찰가가 상한을 넘은 검색어 ${overBid.length}개`}>{overBid.slice(0, 5).map((row) => row.keyword).join(', ')}{overBid.length > 5 ? ' 외' : ''} — 설정의 상한({won(limits.data?.maxBid)})보다 높습니다.</Note>}
          <section className="mkc-section">
            <div className="section-head"><div><h2>등록 원장</h2><p>고른 검색어를 한 번에 내리거나 다시 켤 수 있습니다.</p></div>
              <div className="mkc-toolbar">
                <select aria-label="상태" value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
                  <option value="all">상태 전체</option><option value="on">켜짐</option><option value="paused">내려둠</option>
                </select>
                <select aria-label="정렬 기준" value={sort} onChange={(event) => setSort(event.target.value as typeof sort)}>
                  <option value="cost">비용 많은 순</option><option value="clk">눌린 횟수 많은 순</option><option value="bid">입찰가 높은 순</option><option value="keyword">가나다순</option>
                </select>
                <Btn kind="secondary" disabled={busy === 'pause-plan' || !picked.length} onClick={() => void planPause(true)}>고른 광고 내리기</Btn>
                <Btn kind="quiet" disabled={busy === 'pause-plan' || !picked.length} onClick={() => void planPause(false)}>다시 켜기</Btn>
                <Btn kind="danger" disabled={busy === 'remove-plan' || !picked.length} onClick={() => void planRemove()}>고른 광고 지우기</Btn>
              </div></div>
            {error ? <Blank title="등록 원장을 읽지 못했습니다" why={error} todo="엔진이 켜져 있는지 확인한 뒤 다시 열어 주십시오." />
              : loading && !data ? <Busy label="등록 원장을 읽는 중" />
                : rows.length ? <div className="table-scroll"><table className="dense mkc-table">
              <thead><tr><th><span className="sr-only">고르기</span></th><th>검색어</th><th>광고그룹</th><th>의도</th><th className="num">입찰가</th><th className="num">평균 순위</th><th className="num">보인 횟수</th><th className="num">눌린 횟수</th><th className="num">비용</th><th className="num">클릭당 비용</th><th>최종 주소</th><th>상태</th><th><span className="sr-only">입찰가 조정</span></th></tr></thead>
              <tbody>{rows.map((row) => <tr key={row.keyword}>
                <td><input type="checkbox" aria-label={`${row.keyword} 고르기`} checked={picked.includes(row.keyword)} onChange={() => toggle(row.keyword)} /></td>
                <td><strong>{row.keyword}</strong></td><td>{row.group ?? '—'}</td><td>{intentLabel(row.intent)}</td>
                <td className="num">{won(row.bid ?? null)}</td>
                <td className="num">{data?.demo ? '—' : fmtNum(num(row.avg_rank), 1)}</td>
                <td className="num">{data?.demo ? '—' : fmtNum(num(row.imp))}</td>
                <td className="num">{data?.demo ? '—' : fmtNum(num(row.clk))}</td><td className="num">{data?.demo ? '—' : won(row.cost ?? null)}</td>
                <td className="num">{data?.demo ? '—' : won(num(row.cpc))}</td>
                {/* 옛 등록에는 주소가 없다(엔진이 null 로 준다) — 0 이 아니라 「주소 없이 등록됨」이다. */}
                <td className="mkc-url">{row.url ? row.url : <span className="unknown">주소 없이 등록됨</span>}</td>
                <td>{(row.status ?? 'on') === 'paused' ? '내려둠' : '켜짐'}</td>
                <td className="mkc-bid-cell">{editing === row.keyword
                  ? <span className="mkc-bid-edit">
                    <input type="number" min={0} step={10} inputMode="numeric" aria-label={`${row.keyword} 새 입찰가`} value={draftBid}
                      onChange={(event) => setDraftBid(event.target.value)}
                      onKeyDown={(event) => { if (event.key === 'Enter') askBid(row); if (event.key === 'Escape') setEditing(''); }} />
                    <Btn kind="secondary" disabled={busy === 'bid'} onClick={() => askBid(row)}>보내기</Btn>
                    <Btn kind="quiet" onClick={() => setEditing('')}>취소</Btn>
                  </span>
                  : <Btn kind="quiet" onClick={() => startEdit(row)}>입찰가 조정</Btn>}</td>
              </tr>)}</tbody></table></div>
                  : <Blank title="광고에 넣어 둔 검색어가 없습니다" why="등록 기록이 비어 있습니다." todo="「검색광고 → 새로 등록하기」에서 검색어를 골라 넣으면 여기에 쌓입니다." />}
          </section>
    {bidAsk && <div className="mkc-dialog-backdrop" role="presentation">
      <div className="mkc-confirm" role="alertdialog" aria-label="입찰가 조정 확인">
        <strong>{bidAsk.keyword} 입찰가를 바꿀까요?</strong>
        <p>현재 입찰가 {won(bidAsk.current)} → {won(bidAsk.bid)}. 기준값 상한은 {won(limits.data?.maxBid ?? null)} 입니다. 확인을 누르면 네이버 계정에 실제로 반영됩니다.</p>
        <div><Btn kind="quiet" onClick={() => setBidAsk(null)}>취소</Btn><Btn disabled={busy === 'bid'} onClick={() => void runBid()}>확인하고 조정</Btn></div>
      </div>
    </div>}
    {removePlan && <div className="mkc-dialog-backdrop" role="presentation">
      <div className="mkc-confirm" role="alertdialog" aria-label="광고 지우기 확인">
        <strong>검색어 {removePlan.found.length}개를 네이버 계정에서 지울까요?</strong>
        <p><b>되돌릴 수 없습니다.</b> 지운 검색어는 다시 넣어야 하고, 그 검색어의 광고관리자 성과 화면도 이어지지 않습니다. 잠깐 멈추려면 「고른 광고 내리기」를 쓰십시오.</p>
        <p>{removePlan.found.slice(0, 8).map((row) => `${row.키워드}${row.광고그룹 ? `(${row.광고그룹})` : ''}`).join(' · ')}{removePlan.found.length > 8 ? ' 외' : ''}
          {removePlan.missing.length > 0 ? ` — 계정에 없는 ${removePlan.missing.length}개는 건너뜁니다.` : ''}</p>
        <div><Btn kind="quiet" onClick={() => setRemovePlan(null)}>취소</Btn><Btn kind="danger" disabled={busy === 'remove' || !removePlan.found.length} onClick={() => void runRemove()}>확인하고 지우기</Btn></div>
      </div>
    </div>}
    {pausePlan && <div className="mkc-dialog-backdrop" role="presentation">
      <div className="mkc-confirm" role="alertdialog" aria-label="광고 상태 변경 확인">
        <strong>{pausePlan.pause ? '고른 광고를 내릴까요?' : '고른 광고를 다시 켤까요?'}</strong>
        <p>{pausePlan.keywords.length}개 검색어 · {pausePlan.pause ? '일시중지' : '재개'} 예정입니다. 계정 진단과 실제 검색어 번호를 실행 직전에 다시 확인합니다.</p>
        <div><Btn kind="quiet" onClick={() => setPausePlan(null)}>취소</Btn><Btn disabled={busy === 'pause'} onClick={() => void runPause()}>{pausePlan.pause ? '확인하고 내리기' : '확인하고 다시 켜기'}</Btn></div>
      </div>
    </div>}
  </div>;
}

// ── 플레이스 탭 ─────────────────────────────────────────────────

const PLACE_FIELDS: Array<{ name: string; label: string }> = [
  { name: 'views', label: '조회' }, { name: 'saves', label: '저장' }, { name: 'directions', label: '길찾기' },
  { name: 'calls', label: '전화' }, { name: 'new_reviews', label: '새 리뷰' }, { name: 'photo_reviews', label: '사진 리뷰' },
  { name: 'posts', label: '소식 글' }
];

export function PlaceWorkspace() {
  const { data, error, loading, reload } = useSharedAnalysis<PlaceWeekly>('placeWeekly');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body: Record<string, unknown> = { week_start: String(form.get('week_start') ?? ''), top_keywords: String(form.get('top_keywords') ?? ''), note: String(form.get('note') ?? '') };
    for (const field of PLACE_FIELDS) body[field.name] = Number(form.get(field.name) ?? 0);
    setBusy(true); setMessage('');
    try { await requestApi('savePlaceWeekly', { body }); setMessage('이번 주 기록을 저장했습니다.'); reload(); }
    catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(false); }
  };
  const remove = async (weekStart: string) => {
    setBusy(true);
    try { await requestApi('deletePlaceWeekly', { week_start: weekStart }); setMessage(`${weekStart} 주 기록을 지웠습니다.`); reload(); }
    catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(false); }
  };
  const series = data?.series;
  const scatter = (data?.items ?? []).map((row) => [Number(row.new_reviews ?? 0) + Number(row.photo_reviews ?? 0), Number(row.calls ?? 0)] as [number, number]).filter(([x]) => x > 0);
  const weeks = data?.items ?? [];
  const entry = <section className="mkc-section">
    <div className="section-head"><div><h2>주간 기록 넣기</h2><p>주 시작일은 월요일로 맞춥니다. 같은 주를 다시 넣으면 덮어씁니다.</p></div></div>
    <form className="mkc-form" onSubmit={save}>
      <label><span>주 시작(월요일)</span><input type="date" name="week_start" defaultValue={nowMonday()} required /></label>
      {PLACE_FIELDS.map((field) => <label key={field.name}><span>{field.label}</span><input type="number" name={field.name} min={0} defaultValue={0} /></label>)}
      <label className="wide"><span>많이 들어온 검색어</span><input type="text" name="top_keywords" maxLength={200} placeholder="쉼표로 구분" /></label>
      <label className="wide"><span>메모</span><input type="text" name="note" maxLength={200} /></label>
      <Btn type="submit" disabled={busy}>{busy ? '저장 중' : '이 주 기록 저장'}</Btn>
    </form>
  </section>;
  return <div className="analysis marketing-analysis">
    {message && <Note title="플레이스 기록">{message}</Note>}
    {data && data.missingWeeks > 0 && <Note tone="warning" title={`최근 8주 중 ${data.missingWeeks}주가 비어 있습니다`}>빈 주가 있으면 추이가 끊겨 리뷰와 전화의 관계를 재지 못합니다. 기억나는 주부터 채워 주십시오.</Note>}
    {error ? <Blank title="플레이스 기록을 읽지 못했습니다" why={error} todo="금고가 이 표를 아직 만들지 못했을 수 있습니다. 프로그램을 다시 켜 보십시오." />
      : loading && !data ? <Busy label="플레이스 기록을 읽는 중" />
        : !weeks.length ? <><Blank title="아직 넣은 주가 없습니다" why="스마트플레이스 통계를 한 주도 옮겨 적지 않았습니다." todo="아래 「주간 기록 넣기」에 한 주를 넣으면 추이와 리뷰·전화 관계를 그립니다." />{entry}</>
          : <>
          <div className="analysis-grid">
            <ChartFrame title="주별 조회" definition="스마트플레이스에서 옮겨 적은 주별 조회 수입니다. 선은 최근 4주 평균입니다." n={series?.weeks.length ?? 0}
              table={{ head: ['주', '조회', '전화', '길찾기', '저장'], rows: (series?.weeks ?? []).map((week, index) => [week, fmtNum(series?.views[index] ?? 0), fmtNum(series?.calls[index] ?? 0), fmtNum(series?.directions[index] ?? 0), fmtNum(series?.saves[index] ?? 0)]) }}>
              {series && series.weeks.length ? <Area series={series.views.map((value, index) => ({ x: index, y: value }))}
                baseline={series.views.map((_value, index) => ({ x: index, y: series.views.slice(Math.max(0, index - 3), index + 1).reduce((sum, value) => sum + value, 0) / Math.min(index + 1, 4) }))}
                xTicks={series.weeks.map((week, index) => ({ x: index, label: week.slice(5) })).filter((_tick, index) => index % Math.max(1, Math.ceil(series.weeks.length / 6)) === 0)}
                xLabel="주 시작일" yLabel="조회 수" yFormat={(value) => fmtNum(value)}
                legend={[{ label: '주별 조회', kind: 'area' }, { label: '4주 평균', kind: 'line' }]} />
                : <ChartEmpty title="아직 넣은 주가 없습니다" reason="위 폼으로 한 주를 넣으면 그려집니다." />}
            </ChartFrame>
            <ChartFrame title="전화와 길찾기" definition="주별 전화와 길찾기입니다. 두 값은 플레이스가 실제로 만든 행동입니다." n={series?.weeks.length ?? 0}>
              {series && series.weeks.length ? <StackedBars bars={series.weeks.map((week, index) => ({ label: week.slice(5), values: [series.calls[index] ?? 0, series.directions[index] ?? 0] }))} series={['전화', '길찾기']} />
                : <ChartEmpty title="아직 넣은 주가 없습니다" reason="위 폼으로 한 주를 넣으면 그려집니다." />}
            </ChartFrame>
            <ChartFrame title="리뷰와 전화" definition="가로는 그 주의 새 리뷰와 사진 리뷰 합, 세로는 전화 수입니다. 점이 적으면 기울기를 내지 않습니다."
              n={scatter.length} footnote={data?.reference ? `참조 — 리뷰 100건이 늘면 전화 +${data.reference.callsPer100Reviews}, 길찾기 +${data.reference.directionsPer100Reviews}(${data.reference.source}). 우리 사무소 값이 아니라 비교 기준입니다.` : ''}>
              {scatter.length ? <Scatter points={scatter} fit={(data?.reviewCallFit ?? null) as Fit} xLabel="그 주 리뷰 수" yLabel="전화 수" xFormat={(value) => fmtNum(value)} yFormat={(value) => fmtNum(value)} />
                : <ChartEmpty title="리뷰가 적힌 주가 없습니다" reason="리뷰 칸을 채운 주가 셋 이상이면 관계를 잽니다." />}
            </ChartFrame>
          </div>
          <section className="mkc-section">
            <div className="section-head"><div><h2>넣은 주</h2><p>최근 주가 위입니다.</p></div></div>
            <div className="table-scroll"><table className="dense mkc-table">
              <thead><tr><th>주</th>{PLACE_FIELDS.map((field) => <th key={field.name} className="num">{field.label}</th>)}<th>메모</th><th /></tr></thead>
              <tbody>{weeks.map((row) => <tr key={String(row.week_start)}>
                <td><strong>{String(row.week_start)}</strong></td>
                {PLACE_FIELDS.map((field) => <td key={field.name} className="num">{fmtNum(num(row[field.name]))}</td>)}
                <td>{String(row.note ?? '')}</td>
                <td><Btn kind="quiet" disabled={busy} onClick={() => void remove(String(row.week_start))}>지우기</Btn></td>
              </tr>)}</tbody></table></div>
          </section>
          {entry}
          <section className="mkc-section">
            <div className="section-head"><div><h2>플레이스광고 규칙</h2><p>네이버가 정한 최소·최대입니다. 우리 기준값과 다릅니다.</p></div></div>
            <dl className="analysis-metrics">
              <div><dt>클릭 한 번</dt><dd>50원 ~ 5,000원</dd><small>네이버 플레이스광고 입찰 범위</small></div>
              <div><dt>하루 상한</dt><dd>100,000원</dd><small>계정에서 직접 정합니다</small></div>
            </dl>
          </section>
        </>}
  </div>;
}

// ── 당근·밴드 탭 ────────────────────────────────────────────────

const LOCAL_CHANNELS = ['당근', '밴드', '플레이스광고', '기타'];

export function LocalChannelsWorkspace() {
  const { data, error, loading, reload } = useSharedAnalysis<ChannelResults>('channelResults');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = {
      channel: String(form.get('channel') ?? '당근'), period_start: String(form.get('period_start') ?? ''), period_end: String(form.get('period_end') ?? ''),
      spend: Number(form.get('spend') ?? 0), impressions: Number(form.get('impressions') ?? 0), clicks: Number(form.get('clicks') ?? 0),
      leads: Number(form.get('leads') ?? 0), note: String(form.get('note') ?? '')
    };
    setBusy(true); setMessage('');
    try { await requestApi('saveChannelResult', { body }); setMessage('집행 결과를 저장했습니다.'); reload(); }
    catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    setBusy(true);
    try { await requestApi('deleteChannelResult', { id }); setMessage('기록을 지웠습니다.'); reload(); }
    catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(false); }
  };
  const rules = data?.rules ?? {};
  const runs = data?.items ?? [];
  const entry = <section className="mkc-section">
    <div className="section-head"><div><h2>집행 결과 넣기</h2><p>한 번의 집행을 한 줄로 적습니다.</p></div></div>
    <form className="mkc-form" onSubmit={save}>
      <label><span>매체</span><select name="channel" defaultValue="당근">{LOCAL_CHANNELS.map((channel) => <option key={channel} value={channel}>{channel}</option>)}</select></label>
      <label><span>시작</span><input type="date" name="period_start" required /></label>
      <label><span>끝</span><input type="date" name="period_end" required /></label>
      <label><span>지출</span><input type="number" name="spend" min={0} defaultValue={0} /></label>
      <label><span>보인 횟수</span><input type="number" name="impressions" min={0} defaultValue={0} /></label>
      <label><span>눌린 횟수</span><input type="number" name="clicks" min={0} defaultValue={0} /></label>
      <label><span>문의</span><input type="number" name="leads" min={0} defaultValue={0} /></label>
      <label className="wide"><span>메모</span><input type="text" name="note" maxLength={200} /></label>
      <Btn type="submit" disabled={busy}>{busy ? '저장 중' : '집행 결과 저장'}</Btn>
    </form>
  </section>;
  return <div className="analysis marketing-analysis">
    {message && <Note title="집행 기록">{message}</Note>}
    {error ? <Blank title="집행 기록을 읽지 못했습니다" why={error} todo="금고가 이 표를 아직 만들지 못했을 수 있습니다. 프로그램을 다시 켜 보십시오." />
      : loading && !data ? <Busy label="집행 기록을 읽는 중" />
        : !runs.length ? <><Blank title="아직 기록한 집행이 없습니다" why="두 매체는 결과를 내려받는 통로가 없어 사람이 적어야 합니다." todo="아래 「집행 결과 넣기」에 기간과 지출·문의 수를 넣으면 문의당 비용을 함께 봅니다." />{entry}</>
          : <>
          <section className="mkc-section">
            <div className="section-head"><div><h2>매체별 성과</h2><p>비율에는 95% 구간을 붙입니다. 표본이 적으면 구간이 넓습니다.</p></div></div>
            {(data?.byChannel ?? []).length ? <div className="table-scroll"><table className="dense mkc-table">
              <thead><tr><th>매체</th><th className="num">지출</th><th className="num">보인 횟수</th><th className="num">눌린 횟수</th><th className="num">문의</th><th>보인 것 중 눌린 비율(95% 구간)</th><th className="num">문의당 비용</th><th>최소 단위</th></tr></thead>
              <tbody>{(data?.byChannel ?? []).map((row) => <tr key={row.channel}>
                <td><strong>{row.channel}</strong></td><td className="num">{won(row.spend)}</td><td className="num">{fmtNum(row.impressions)}</td>
                <td className="num">{fmtNum(row.clicks)}</td><td className="num">{fmtNum(row.leads)}</td>
                <td>{fmtInterval(row.ctr)}</td><td className="num">{won(row.cpl)}</td><td>{row.rule}</td>
              </tr>)}</tbody></table></div>
              : null}
          </section>
          <section className="mkc-section">
            <div className="section-head"><div><h2>넣은 집행</h2><p>최근 것이 위입니다.</p></div></div>
            <div className="table-scroll"><table className="dense mkc-table">
              <thead><tr><th>매체</th><th>기간</th><th className="num">지출</th><th className="num">눌린 횟수</th><th className="num">문의</th><th className="num">문의당</th><th>메모</th><th /></tr></thead>
              <tbody>{runs.map((row) => <tr key={row.id}>
                <td><strong>{row.channel}</strong></td><td>{row.period_start} ~ {row.period_end}</td><td className="num">{won(row.spend)}</td>
                <td className="num">{fmtNum(row.clicks)}</td><td className="num">{fmtNum(row.leads)}</td><td className="num">{won(row.cpl)}</td>
                <td>{row.note ?? ''}</td><td><Btn kind="quiet" disabled={busy} onClick={() => void remove(row.id)}>지우기</Btn></td>
              </tr>)}</tbody></table></div>
          </section>
          {entry}
          <section className="mkc-section">
            <div className="section-head"><div><h2>매체 규칙</h2><p>매체가 정한 최소 단위입니다. 이 값보다 작게는 집행되지 않습니다.</p></div></div>
            <dl className="analysis-metrics">{Object.entries(rules).map(([channel, rule]) => <div key={channel}>
              <dt>{channel}</dt>
              <dd>{rule.minDaily ? `하루 ${won(rule.minDaily)}부터` : rule.minCpm ? `천 번 보임 ${won(rule.minCpm)}부터` : rule.minBid ? `클릭 한 번 ${won(rule.minBid)}~${won(rule.maxBid ?? null)}` : rule.unit}</dd>
              <small>{rule.note ?? rule.unit}</small>
            </div>)}</dl>
          </section>
        </>}
  </div>;
}

// ── 웹 유입(GA4) 탭 ─────────────────────────────────────────────

type Ga4Config = { configured: boolean; propertyId: string; serviceAccountEmail: string | null; lastFetchedAt: string | null; error: string | null };

export function WebTrafficWorkspace() {
  const config = useAnalysis<Ga4Config>('ga4Config');
  const [days, setDays] = useState(28);
  const report = useAnalysis<Ga4Report>('ga4Report', { days });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const propertyId = String(data.get('propertyId') ?? '').trim();
    const serviceAccountJson = String(data.get('serviceAccountJson') ?? '').trim();
    if (!propertyId || !serviceAccountJson) { setMessage('속성 ID 와 서비스 계정 키를 모두 넣어 주십시오.'); return; }
    setBusy(true); setMessage('연결을 확인하고 있습니다.');
    try {
      await requestApi('saveGa4Config', { propertyId, serviceAccountJson });
      // 키 원문은 화면 상태에 남기지 않는다. 보낸 즉시 입력칸을 비운다.
      form.reset();
      setMessage('저장하고 연결을 확인했습니다.'); config.reload(); report.reload();
    } catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(false); }
  };
  const clear = async () => {
    setBusy(true);
    try { await requestApi('clearGa4Config', {}); setMessage('저장된 GA4 연결 정보를 지웠습니다.'); config.reload(); report.reload(); }
    catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(false); }
  };
  const found = report.data;
  const linked = config.data?.configured === true;
  const setup = <div className="mkc-setup">
    <div className="section-head"><div><h2>연결 설정</h2><p>서비스 계정 키는 이 컴퓨터에 암호화해 두고 화면에 다시 보여 주지 않습니다.</p></div>
      {linked && <Btn kind="danger" disabled={busy} onClick={() => void clear()}>연결 정보 지우기</Btn>}</div>
    <dl className="analysis-metrics">
      <div><dt>속성</dt><dd>{linked ? config.data?.propertyId : '미설정'}</dd><small>{config.data?.serviceAccountEmail ?? '서비스 계정 없음'}</small></div>
      <div><dt>최근 조회</dt><dd>{config.data?.lastFetchedAt ? String(config.data.lastFetchedAt).replace('T', ' ') : '없음'}</dd><small>{config.data?.error ?? '한 시간 동안은 받아 둔 값을 다시 씁니다'}</small></div>
    </dl>
    <form className="mkc-form" onSubmit={save}>
      <label><span>속성 ID</span><input name="propertyId" inputMode="numeric" maxLength={20} placeholder="예: 123456789" autoComplete="off" /></label>
      <label className="wide"><span>서비스 계정 키(JSON 붙여넣기)</span><textarea name="serviceAccountJson" rows={5} autoComplete="off" spellCheck={false} /></label>
      <Btn type="submit" disabled={busy}>{busy ? '확인 중' : '저장하고 연결 확인'}</Btn>
    </form>
    <p className="mkc-foot">네이버에서 온 방문은 utm 을 붙여야 구분됩니다. 광고 링크 끝에 <code>?utm_source=naver&amp;utm_medium=cpc&amp;utm_campaign=(캠페인)</code> 를 붙여 주십시오.</p>
  </div>;
  return <div className="analysis marketing-analysis">
    <div className="analysis-headline">
      <div className="segmented" role="tablist" aria-label="조회 기간">{[28, 90].map((value) => <button key={value} type="button" role="tab" aria-selected={days === value} className={days === value ? 'active' : ''} onClick={() => setDays(value)}>{value}일</button>)}</div>
    </div>
    {message && <Note title="GA4 연결">{message}</Note>}
    {!found ? (report.loading ? <Busy label="GA4 값을 읽는 중" /> : <><Blank title="웹 유입을 읽지 못했습니다" why={report.error || '아직 조회하지 않았습니다.'} todo="아래 「연결 설정」에 속성 ID 와 서비스 계정 키를 넣어 주십시오." /><section className="mkc-section">{setup}</section></>)
      : !found.configured ? <><Blank title="GA4 가 연결되지 않았습니다" why={found.error ?? '저장된 속성이 없습니다.'} todo="GA4 속성에 서비스 계정을 뷰어로 추가한 뒤 아래 「연결 설정」에 넣어 주십시오." /><section className="mkc-section">{setup}</section></>
        : <>
          {found.thresholded && <Note tone="warning" title="구글이 일부 값을 가렸습니다">방문자가 적은 구간은 구글이 값을 내주지 않습니다. 합계가 실제보다 작을 수 있습니다.</Note>}
          <div className="analysis-grid">
            <ChartFrame title="방문에서 전환까지" definition="방문 · 참여한 방문 · 전환의 세 단계입니다. 전환은 GA4 에서 주요 이벤트로 표시한 것입니다." n={found.totals?.sessions ?? 0}>
              <Bars items={[
                { label: '방문', value: found.totals?.sessions ?? 0 },
                { label: '참여한 방문', value: found.totals?.engaged ?? 0 },
                { label: '전환', value: found.totals?.conversions ?? 0 }
              ]} />
            </ChartFrame>
            <ChartFrame title="유료와 무료 유입" definition="날마다 온 방문을 유료(cpc·ppc·paid)와 그 밖으로 나눕니다." n={(found.daily ?? []).length}
              table={{ head: ['날짜', '유료', '무료', '전환'], rows: (found.daily ?? []).map((row) => [row.date, row.paid, row.organic, row.conversions]) }}>
              {(found.daily ?? []).length ? <StackedBars bars={(found.daily ?? []).map((row) => ({ label: row.date.slice(5), values: [row.paid, row.organic] }))} series={['유료', '무료']} />
                : <ChartEmpty title="일별 값이 없습니다" reason="이 기간에 기록된 방문이 없습니다." />}
            </ChartFrame>
          </div>
          <section className="mkc-section">
            <div className="section-head"><div><h2>경로별 방문</h2><p>전환율에는 95% 구간을 붙입니다.</p></div></div>
            {(found.channels ?? []).length ? <div className="table-scroll"><table className="dense mkc-table">
              <thead><tr><th>출처</th><th>매체</th><th>묶음</th><th className="num">방문</th><th className="num">참여</th><th className="num">전환</th><th>전환율(95% 구간)</th></tr></thead>
              <tbody>{(found.channels ?? []).map((row, index) => <tr key={`${row.source}-${row.medium}-${index}`}>
                <td><strong>{row.source}</strong></td><td>{row.medium}</td><td>{row.group}</td>
                <td className="num">{fmtNum(row.sessions)}</td><td className="num">{fmtNum(row.engaged)}</td><td className="num">{fmtNum(row.conversions)}</td><td>{fmtInterval(row.cvr)}</td>
              </tr>)}</tbody></table></div>
              : <Blank title="경로별 값이 없습니다" why="이 기간에 기록된 방문이 없습니다." todo="사이트에 GA4 태그가 붙어 있는지 확인해 주십시오." />}
          </section>
          <section className="mkc-section">
            <div className="section-head"><div><h2>광고 검색어별 방문</h2><p>광고 주소에 붙인 검색어(utm_term)로 GA4 가 센 방문입니다 — 어느 검색어로 와서 머물고 문의까지 했는지. 홈페이지로 가는 광고만 잡힙니다(네이버 블로그는 GA4 를 못 넣습니다).</p></div></div>
            {(found.terms ?? []).length ? <div className="table-scroll"><table className="dense mkc-table">
              <thead><tr><th>검색어</th><th>출처 / 매체</th><th className="num">방문</th><th className="num">참여</th><th className="num">전환</th><th>전환율(95% 구간)</th></tr></thead>
              <tbody>{(found.terms ?? []).map((row, index) => <tr key={`${row.term}-${row.source}-${row.medium}-${index}`}>
                <td><strong>{row.term}</strong></td><td>{row.source} / {row.medium}</td>
                <td className="num">{fmtNum(row.sessions)}</td><td className="num">{fmtNum(row.engaged)}</td><td className="num">{fmtNum(row.conversions)}</td><td>{fmtInterval(row.cvr)}</td>
              </tr>)}</tbody></table></div>
              : <Blank title={found.terms ? '검색어가 붙은 방문이 아직 없습니다' : '검색어별 값을 아직 받지 않았습니다'}
                why={found.terms ? '이 기간에 utm_term 이 붙은 방문이 없습니다. 광고가 블로그로 가고 있거나, 홈페이지 광고를 켠 지 얼마 안 됐을 수 있습니다.' : '받아 둔 값이 이 기능 이전 것입니다.'}
                todo={found.terms ? '검색광고 → 「홈페이지(웹사이트) 등록」 후 그 사이트로 가는 광고그룹에 검색어를 넣으면 여기 쌓입니다.' : '새로 받아 오면 나타납니다.'} />}
          </section>
          <section className="mkc-section">
            <div className="section-head"><div><h2>많이 들어온 페이지</h2><p>방문이 많은 열 곳입니다.</p></div></div>
            {(found.landing ?? []).length ? <div className="table-scroll"><table className="dense mkc-table">
              <thead><tr><th>페이지</th><th className="num">방문</th><th className="num">전환</th><th>전환율(95% 구간)</th></tr></thead>
              <tbody>{(found.landing ?? []).map((row) => <tr key={row.page}><td>{row.page}</td><td className="num">{fmtNum(row.sessions)}</td><td className="num">{fmtNum(row.conversions)}</td><td>{fmtInterval(row.cvr)}</td></tr>)}</tbody></table></div>
              : null}
          </section>
          {found.fetchedAt && <p className="mkc-foot">{String(found.fetchedAt).replace('T', ' ')} 기준{found.cached ? ' · 받아 둔 값' : ''} · {fmtPct((found.totals?.engaged ?? 0) / Math.max(1, found.totals?.sessions ?? 1))} 가 참여한 방문입니다.</p>}
          <details className="mkc-section mk-fold"><summary>연결 설정 — 속성 {config.data?.propertyId ?? '미확인'}</summary>{setup}</details>
        </>}
  </div>;
}

// ── 요약 위젯 격자 (계약 §12.3) ──────────────────────────────────
//
// 요약은 「노무사가 오늘 할 작업」이다. 분석(추이·퍼널·성과 원장)은 분석 탭으로 갔다.
// 여기 위젯은 계산하지 않는다 — 엔진 `alerts`·`recommendations` 와 금고가 낸 값을 편다.
// 엔진이 아직 답하지 않아도 격자가 깨지지 않게 몸통만 「왜 없는지」 두 줄로 바뀐다.

/** 위젯 껍데기 하나. 제목은 값이 없어도 늘 서 있다(절이 사라지면 기능이 없어진 줄 안다). */
function Widget({ span, title, note, action, children }: { span: 2 | 3 | 4 | 6 | 8 | 12; title: string; note?: string; action?: ReactNode; children: ReactNode }) {
  return <section className={`mk-w span-${span}`}>
    <header className="mk-w-head"><div><h3>{title}</h3>{note && <p>{note}</p>}</div>{action}</header>
    <div className="mk-w-body">{children}</div>
  </section>;
}

/** 빈 위젯 — 두 줄(왜 없는지 · 무엇을 하면 채워지는지). 높이는 CSS 가 고정한다. */
const plain = (text: string) => text.replace(/\*\*/g, '');

function WidgetBlank({ why, todo, action }: { why: string; todo: string; action?: ReactNode }) {
  return <div className="mk-w-blank"><p>{why}</p><p>{todo}</p>{action}</div>;
}

/**
 * 오늘 브리핑 한 장(계약 §15.5). 새벽에 만들어 둔 파일이 있을 때만 선다 —
 * 없으면 아무것도 그리지 않는다(빈 박스를 두지 않는다).
 */
export function BriefingWidget() {
  const [text, setText] = useState('');
  const [date, setDate] = useState('');
  useEffect(() => {
    let alive = true;
    if (!window.chiyu?.marketingBriefingRead) return;
    void window.chiyu.marketingBriefingRead()
      .then((found) => { if (!alive || !found.ok || !found.text) return; setText(found.text); setDate(found.date); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);
  // 파일 머리(제목·만든 시각)는 빼고 본문 여섯 줄만 편다 — 위젯 안에는 내용만 둔다.
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const start = lines.lastIndexOf('---') + 1;
  const body = lines.slice(start > 0 ? start : 0).filter(Boolean).slice(0, 6);
  if (!body.length) return null;
  return <Widget span={12} title="오늘 브리핑" note={`${date} 새벽에 오늘 추천·알림·실행 제안을 읽고 만든 요약입니다.`}>
    <ul className="mk-w-notes">{body.map((line, index) => <li key={index}>{plain(line.replace(/^[-*\d.\s]+/, ''))}</li>)}</ul>
  </Widget>;
}

/**
 * 마지막 요청만 반영하는 조회.
 *
 * 슬라이더가 움직일 때마다 부르면 `what-if`·`budgetPlan` 이 무거워 응답 순서가 뒤집힌다
 * (느린 앞 요청이 빠른 뒤 요청을 덮어쓴다). 차례 번호를 붙여 마지막 것만 화면에 올린다.
 */
function useLiveRead<T>(where: 'engine' | 'vault', name: string, payload: Record<string, unknown>, delayMs = 0, skip = false) {
  const key = JSON.stringify(payload);
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>({ data: null, error: '', loading: true });
  const seq = useRef(0);
  useEffect(() => {
    // 아직 무엇을 물을지 정해지지 않았으면(고른 검색어 없음) 묻지 않는다 — 빈 질문은 엔진 오류로 돌아온다.
    if (skip) { seq.current += 1; setState({ data: null, error: '', loading: false }); return; }
    const mine = seq.current + 1;
    seq.current = mine;
    setState((current) => ({ ...current, loading: true }));
    const body = JSON.parse(key) as Record<string, string | number>;
    const timer = window.setTimeout(() => {
      const task = where === 'engine' ? engineRead<T>(name, body) : requestApi<T>(name, body);
      task.then((data) => { if (seq.current === mine) setState({ data, error: '', loading: false }); })
        // 엔진이 아직 뜨는 중이면 IPC 층이 영어 한 줄을 던진다 — `useEngine` 과 같은 문구로 바꿔 내보낸다.
        .catch((error: unknown) => { if (seq.current === mine) setState({ data: null, error: engineSay((error as Error).message), loading: false }); });
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [where, name, key, delayMs, skip]);
  return state;
}

/**
 * 슬라이더를 잡고 끄는 동안의 조회 — 한 프레임에 한 번만 묻는다.
 *
 * 금고의 배분 계산은 1ms 급이라 기다릴 이유가 없다. 그렇다고 `onChange` 마다 부르면
 * 한 번 끄는 동안 수십 번이 겹쳐 응답 순서가 뒤집힌다 — 차례 번호로 마지막 것만 올리고,
 * 요청 자체는 `requestAnimationFrame` 으로 프레임마다 하나로 묶는다.
 */
function useRafRead<T>(where: 'engine' | 'vault', name: string, payload: Record<string, unknown>, skip = false) {
  const key = JSON.stringify(payload);
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>({ data: null, error: '', loading: true });
  const seq = useRef(0);
  useEffect(() => {
    if (skip) { seq.current += 1; setState({ data: null, error: '', loading: false }); return; }
    const mine = seq.current + 1;
    seq.current = mine;
    setState((current) => ({ ...current, loading: true }));
    const body = JSON.parse(key) as Record<string, unknown>;
    const frame = window.requestAnimationFrame(() => {
      const task = where === 'engine' ? engineRead<T>(name, body as Record<string, string | number>) : requestApi<T>(name, body);
      task.then((data) => { if (seq.current === mine) setState({ data, error: '', loading: false }); })
        .catch((error: unknown) => { if (seq.current === mine) setState({ data: null, error: engineSay((error as Error).message), loading: false }); });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [where, name, key, skip]);
  return state;
}

/** 「이 위젯이 답을 받았다」를 한 번만 알린다. 요약이 다음 단계를 붙이는 신호로 쓴다. */
function useSettled(done: boolean, onSettled?: () => void) {
  const told = useRef(false);
  useEffect(() => {
    if (!done || told.current || !onSettled) return;
    told.current = true; onSettled();
  }, [done, onSettled]);
}

// ── 알림 ────────────────────────────────────────────────────────

type AlertItem = {
  kind: 'price_up' | 'price_down' | 'kin_new' | 'kin_pending' | 'collection' | 'cap';
  severity: 'info' | 'warn'; title: string; detail?: string; keyword?: string; url?: string; delta?: number | null; at?: string;
};
type AlertsPayload = { source?: { label?: string; warning?: string }; generated_at?: string; items?: AlertItem[] };

/**
 * 무엇이 바뀌었나 — 진입가 변동·지식iN 새 글·답변 대기·상한 초과·수집 상태.
 *
 * 아이콘을 쓰지 않는다. 굵은 제목 한 줄, 상세 한 줄, 시각. 경고는 왼쪽 굵은 선으로만 구분한다.
 */
export function AlertsWidget({ onKeyword, onOpen, onSettled }: { onKeyword: (keyword: string) => void; onOpen: (view: string) => void; onSettled?: () => void }) {
  const { data, error, loading } = useEngine<AlertsPayload>('alerts');
  const items = data?.items ?? [];
  // 답이 왔든 못 왔든 한 번만 알린다 — 요약이 그 뒤에 나머지 위젯을 붙인다.
  useSettled(Boolean(data) || Boolean(error), onSettled);
  // 지식iN 알림은 글을 여는 것이 할 일이라 주소를 먼저 본다. 나머지는 검색어 팝업이 근거를 편다.
  const act = (item: AlertItem) => {
    if (item.kind.startsWith('kin') && item.url) { void window.chiyu?.openExternalHttps(item.url); return; }
    if (item.keyword) { onKeyword(item.keyword); return; }
    if (item.url) { void window.chiyu?.openExternalHttps(item.url); return; }
    if (item.kind === 'collection') onOpen('ads');
  };
  return <Widget span={4} title="알림" note="지난 수집과 견줘 달라진 것입니다. 누르면 근거로 갑니다.">
    {loading && !data ? <Busy label="알림을 세는 중" />
      : error ? <WidgetBlank why={error} todo="엔진이 뜨면 자동으로 다시 읽습니다. 상태는 화면 위 상태줄에 적힙니다." />
        : items.length ? <ul className="mk-alerts">{items.map((item, index) => <li key={`${item.kind}-${index}`} className={item.severity === 'warn' ? 'warn' : ''}>
          <button type="button" onClick={() => act(item)}>
            <strong>{item.title}</strong>
            {item.detail && <span>{item.detail}</span>}
            <em>{mdhm(item.at) ?? ''}</em>
          </button>
        </li>)}</ul>
          : <WidgetBlank why={data?.source?.warning ?? '지난 수집 뒤로 달라진 것이 없습니다.'} todo="수집이 한 번 더 돌면 진입가 변동과 새 질문을 견줘 알립니다." />}
  </Widget>;
}

// ── 실행 제안 ────────────────────────────────────────────────────
//
// 성과를 읽고 「오늘 무엇을 손대나」를 낸다(계약 §13.1·§13.5). 화면은 규칙을 지어내지 않는다 —
// 엔진이 낸 결론·근거·효과를 그대로 펴고, 실행은 확인창을 누른 뒤에만 보낸다.
// 성과가 미리보기 값이면 제안을 지어내지 않고 사유 두 줄만 적는다.

type ActionEffect = { label?: string; low?: number | null; high?: number | null; unit?: string };
type ActionKind = 'bid_down' | 'bid_up' | 'pause' | 'register' | 'budget' | 'channel' | 'content';
type ActionItem = {
  id?: string; kind: ActionKind; title?: string; why?: string[]; effect?: ActionEffect | null;
  keyword?: string;
  current?: { bid?: number | null; avg_rank?: number | null; clk?: number | null; cost?: number | null; cpc?: number | null } | null;
  proposal?: { bid?: number | null; action?: string } | null;
  execute?: { route?: string; body?: Record<string, unknown> } | null;
  priority?: number; basis?: string[];
};
type ActionsPayload = {
  demo?: boolean; source?: { label?: string; warning?: string }; generated_at?: string;
  window?: { from?: string; to?: string }; items?: ActionItem[];
  summary?: { savings_low?: number | null; savings_high?: number | null; spend_room?: number | null };
};

const ACTION_KIND_LABEL: Record<ActionKind, string> = {
  bid_down: '입찰 인하', bid_up: '입찰 인상', pause: '중지', register: '등록',
  budget: '예산', channel: '경로', content: '콘텐츠'
};
/** 돈이 걸리지 않는 제안은 그 근거가 서 있는 탭으로 데려간다. */
const ACTION_TAB: Partial<Record<ActionKind, string>> = { channel: 'analysis', budget: 'analysis', content: 'keywords' };
const ACTION_BUTTON: Record<ActionKind, string> = {
  bid_down: '실행', bid_up: '실행', pause: '실행', register: '검색어 열기',
  budget: '보러 가기', channel: '보러 가기', content: '보러 가기'
};

/** 효과 범위 한 줄 — 엔진이 준 이름·범위·단위를 그대로 붙인다. */
function effectText(effect?: ActionEffect | null): string {
  if (!effect) return '';
  const low = num(effect.low); const high = num(effect.high); const unit = effect.unit ?? '';
  const name = (effect.label ?? '').trim();
  if (low === null && high === null) return name;
  const range = low !== null && high !== null && low !== high ? `${fmtNum(low)}~${fmtNum(high)}` : fmtNum(low ?? high);
  return `${name} ${range}${unit}`.trim();
}

/** 쓰기 한 번 — 엔진이 `execute` 를 주면 그 본문을 그대로 보낸다(화면이 다시 지어내지 않는다). */
function actionWrite(item: ActionItem): { route: string; body: Record<string, unknown> } {
  const fallback: Record<string, unknown> = item.kind === 'pause'
    ? { keywords: [item.keyword], pause: true }
    : { items: [{ keyword: item.keyword, bid: item.proposal?.bid }] };
  return {
    route: item.execute?.route ?? (item.kind === 'pause' ? 'ads/pause' : 'ads/bid'),
    body: { ...(item.execute?.body ?? fallback), confirm: true }
  };
}

export function ActionsWidget({ onKeyword, onOpen, onSettled }: { onKeyword: (keyword: string) => void; onOpen: (view: string) => void; onSettled?: () => void }) {
  const { data, error, loading, reload } = useEngine<ActionsPayload>('actions');
  const [more, setMore] = useState(false);
  const [ask, setAsk] = useState<ActionItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useSettled(Boolean(data) || Boolean(error), onSettled);
  const items = data?.items ?? [];
  const shown = more ? items : items.slice(0, 4);
  const summary = data?.summary;

  const act = (item: ActionItem) => {
    if (item.kind === 'register') { if (item.keyword) onKeyword(item.keyword); else onOpen('keywords'); return; }
    const tab = ACTION_TAB[item.kind];
    if (tab) { onOpen(tab); return; }
    setAsk(item);
  };
  const run = async () => {
    if (!ask) return;
    const item = ask; setAsk(null); setBusy(true); setMessage('');
    const { route, body } = actionWrite(item);
    try {
      const result = await engineWrite<{ error?: string; 요약?: string; result?: { 요약?: string } }>(route, body);
      // 엔진이 사유를 내면 그 문장을 그대로 보인다 — 바꾸어 적으면 무엇이 막혔는지 잃는다.
      setMessage(result?.error ?? result?.result?.요약 ?? result?.요약 ?? `${ACTION_KIND_LABEL[item.kind]} 요청을 보냈습니다.`);
      reload();
    } catch (reason) { setMessage((reason as Error).message); }
    finally { setBusy(false); }
  };

  return <Widget span={8} title="실행 제안" note="최근 성과를 읽고 오늘 손대는 것입니다. 실행은 확인창을 누른 뒤에만 나갑니다.">
    {loading && !data ? <Busy label="성과를 읽는 중" />
      : error ? <WidgetBlank why={error} todo="엔진이 뜨면 자동으로 다시 읽습니다. 상태는 화면 위 상태줄에 적힙니다." />
        : data?.demo ? <WidgetBlank why={data.source?.warning ?? '검색광고 성과가 미리보기 값이라 제안을 지어내지 않았습니다.'}
          todo="「API 설정」에서 검색광고 계정을 연결하고 수집이 한 번 돌면 그 성과로 제안을 세웁니다." />
          : items.length ? <>
            {message && <p className="mk-act-message" role="status">{message}</p>}
            <ul className="mk-actions">{shown.map((item, index) => {
              const why = (item.why ?? []).slice(0, 4);
              const effect = effectText(item.effect);
              return <li key={item.id ?? `${item.kind}-${index}`}>
                <div className="mk-act-head">
                  <span className="mk-act-kind">{ACTION_KIND_LABEL[item.kind] ?? item.kind}</span>
                  <strong>{item.title ?? item.keyword ?? ''}</strong>
                </div>
                {why.length > 0 && <ul className="mk-act-why">{why.map((line, at) => <li key={`${at}-${line}`}>{plain(line)}</li>)}</ul>}
                {effect && <p className="mk-act-effect">{effect}</p>}
                {(item.basis ?? []).length > 0 && <p className="mk-act-basis">쓴 자료 · {(item.basis ?? []).join(' · ')}</p>}
                <Btn kind={item.kind === 'bid_down' || item.kind === 'bid_up' || item.kind === 'pause' ? 'secondary' : 'quiet'}
                  disabled={busy} onClick={() => act(item)}>{ACTION_BUTTON[item.kind] ?? '보러 가기'}</Btn>
              </li>;
            })}</ul>
            {items.length > shown.length && <button type="button" className="mk-w-link" onClick={() => setMore(true)}>{items.length - shown.length}개 더</button>}
            {more && items.length > 4 && <button type="button" className="mk-w-link" onClick={() => setMore(false)}>접기</button>}
            {summary && (num(summary.savings_low) !== null || num(summary.spend_room) !== null) && <p className="mk-w-note">
              절감 합계 {won(num(summary.savings_low))}~{won(num(summary.savings_high))} · 쓸 수 있는 여유 {won(num(summary.spend_room))}
            </p>}
          </>
            : <WidgetBlank why={data?.source?.warning ?? '최근 성과에서 손대야 할 것을 찾지 못했습니다.'} todo="수집과 성과가 한 번 더 돌면 다시 세웁니다. 바꿀 것이 없으면 제안도 내지 않습니다." />}
    {ask && <div className="mkc-dialog-backdrop" role="presentation">
      <div className="mkc-confirm" role="alertdialog" aria-label="실행 제안 확인">
        <strong>{ask.title ?? ACTION_KIND_LABEL[ask.kind]}</strong>
        <p>
          {ask.keyword ? `${ask.keyword} · ` : ''}
          {ask.kind === 'pause'
            ? `최근 30일 비용 ${won(num(ask.current?.cost))} · 눌린 횟수 ${fmtNum(num(ask.current?.clk))} — 이 검색어 광고를 내립니다.`
            : `현재 입찰가 ${won(num(ask.current?.bid))} → 제안 입찰가 ${won(num(ask.proposal?.bid))}`}
        </p>
        {(ask.why ?? []).length > 0 && <ul className="mkc-reasons">{(ask.why ?? []).map((line, at) => <li key={`${at}-${line}`}>{plain(line)}</li>)}</ul>}
        <div><Btn kind="quiet" onClick={() => setAsk(null)}>취소</Btn><Btn disabled={busy} onClick={() => void run()}>확인하고 실행</Btn></div>
      </div>
    </div>}
  </Widget>;
}

// ── 목적별 추천 ──────────────────────────────────────────────────

type RecoRow = {
  keyword?: string; volume?: number | null; hidden?: boolean; intent?: string | null; bid?: number | null; score?: number | null;
  blog_docs?: number | null; gap?: number | null; reason?: string;
  title?: string; url?: string; answers?: number | null; age_hours?: number | null;
  tag?: string; keywords?: number | null; source?: string;
};
type RecoGroup = { key: 'ads' | 'content' | 'kin' | 'tags'; label: string; why?: string; rows?: RecoRow[] };
type RecoPayload = { source?: { label?: string; warning?: string }; generated_at?: string; groups?: RecoGroup[] };

/** 갈래마다 왜 0건인지 — 엔진이 `source.warning` 에 이어 붙인 사유에서 그 갈래 것만 고른다. */
const RECO_REASON_MARK: Record<RecoGroup['key'], string> = { ads: '검색광고 추천', content: '블로그 추천', kin: '지식iN', tags: '태그 추천' };
const recoReason = (warning: string | undefined, key: RecoGroup['key']) =>
  (warning ?? '').split(' / ').find((note) => note.startsWith(RECO_REASON_MARK[key])) ?? '';

/** 행 오른쪽 숫자 하나. 갈래마다 「고르는 근거가 되는 값」 하나만 세운다. */
function recoValue(key: RecoGroup['key'], row: RecoRow) {
  if (key === 'ads') return row.bid === null || row.bid === undefined ? '—' : won(row.bid);
  if (key === 'content') return row.blog_docs === null || row.blog_docs === undefined ? '—' : `문서 ${fmtNum(row.blog_docs)}`;
  if (key === 'kin') return row.answers === null || row.answers === undefined ? '—' : `답변 ${row.answers}`;
  return fmtNum(row.volume);
}

export function RecommendationsWidget({ onKeyword, onSettled }: { onKeyword: (keyword: string) => void; onSettled?: () => void }) {
  const { data, error, loading } = useEngine<RecoPayload>('recommendations', { limit: 5 });
  const groups = data?.groups ?? [];
  useSettled(Boolean(data) || Boolean(error), onSettled);
  const warning = data?.source?.warning;
  return <Widget span={12} title="목적별 추천" note="오늘 어디에 손을 대나. 검색어 행을 누르면 그 근거가 열립니다.">
    {loading && !data ? <Busy label="추천을 세우는 중" />
      : error ? <WidgetBlank why={error} todo="엔진이 뜨면 자동으로 다시 읽습니다. 상태는 화면 위 상태줄에 적힙니다." />
        : <div className="mk-reco">{groups.map((group) => {
          const rows = (group.rows ?? []).slice(0, 5);
          return <div key={group.key} className="mk-reco-col">
            <h4>{group.label}</h4>
            {group.why && <p className="mk-reco-why">{group.why}</p>}
            {rows.length ? <ul>{rows.map((row, index) => {
              const name = row.keyword ?? row.title ?? row.tag ?? '';
              const body = <><span className="mk-reco-name">{name}</span><b>{recoValue(group.key, row)}</b>{row.reason && <em>{row.reason}</em>}</>;
              const url = row.url;
              if (group.key === 'kin' && url) return <li key={`${name}-${index}`}><button type="button" onClick={() => void window.chiyu?.openExternalHttps(url)}>{body}</button></li>;
              const keyword = row.keyword;
              if (keyword) return <li key={`${name}-${index}`}><button type="button" onClick={() => onKeyword(keyword)}>{body}</button></li>;
              return <li key={`${name}-${index}`}><div className="mk-reco-static">{body}</div></li>;
            })}</ul>
              : <WidgetBlank why={recoReason(warning, group.key) || '이 갈래에 올릴 것이 아직 없습니다.'} todo="수집이 한 번 더 돌면 다시 세웁니다." />}
          </div>;
        })}</div>}
  </Widget>;
}

// ── 요약 — KPI 띠 여섯 칸 (계약 §14.3) ──────────────────────────
//
// 이번 달 지출·문의·문의당 비용·착수·착수당 비용·기대 매출. 「지난달 같은 일수」 비교는
// 금고가 달력 기준으로 세어 보낸 값(`marketingOverview.kpi`)을 그대로 쓴다 — 화면이 다시 세지 않는다.
// 비용 칸 둘은 이번 달 지출을 이번 달 건수로 나눈 값이라 계산식을 부제에 그대로 적는다.

type AssumptionsPeek = { avgRetainer: number | null; avgContingency: number | null };

/** 지난달 같은 일수 대비 한 줄. 지난달이 0이면 증감률이 없다 — 0% 로 적지 않는다. */
const sinceLast = (kpi: Kpi | undefined, unit: string) => {
  if (!kpi) return '지난달 값을 읽지 못했습니다';
  if (kpi.delta === null) return `지난달 같은 일수 ${fmtNum(kpi.previous)}${unit} — 견줄 비율이 없습니다`;
  return `지난달 같은 일수 ${fmtNum(kpi.previous)}${unit} · ${kpi.delta > 0 ? '+' : ''}${fmtNum(kpi.delta, 1)}%`;
};

/** 오늘 먼저 보는 숫자 셋. 같은 크기 여섯 장 격자는 무엇이 중요한지 말해 주지 않는다. */
function KpiHero({ label, value, note }: { label: string; value: ReactNode; note: string }) {
  return <div className="mk-kpi-hero-cell">
    <span>{label}</span><strong>{value}</strong><small>{note}</small>
  </div>;
}
/** 위 숫자를 나눈 파생값 셋. 같은 크기로 세우지 않고 아래 한 줄에 눕힌다. */
function KpiMore({ label, value, note }: { label: string; value: ReactNode; note: string }) {
  return <div className="mk-kpi-more-cell"><dt>{label}</dt><dd>{value}<small>{note}</small></dd></div>;
}

const unknown = <em className="unknown">모름</em>;

export function KpiStrip({ adSpend }: { adSpend: number | null }) {
  const pacing = useSharedAnalysis<Pacing>('budgetPacing', { adSpend });
  const overview = useSharedAnalysis<Overview>('marketingOverview', { grain: 'week' });
  const assumptions = useSharedAnalysis<AssumptionsPeek>('analysisAssumptions');
  const spent = pacing.data ? pacing.data.spent : null;
  const inquiries = overview.data?.kpi?.inquiries;
  const intakes = overview.data?.kpi?.intakes;
  const retainer = assumptions.data?.avgRetainer ?? null;
  const perInquiry = spent !== null && inquiries && inquiries.current > 0 ? spent / inquiries.current : null;
  const perIntake = spent !== null && intakes && intakes.current > 0 ? spent / intakes.current : null;
  const revenue = retainer !== null && intakes ? intakes.current * retainer : null;
  const ideal = pacing.data?.idealToDate ?? null;
  const pace = pacing.data && ideal !== null && ideal > 0 ? Math.round((pacing.data.spent - ideal) / ideal * 100) : null;
  const spendNote = pacing.error ? pacing.error
    : !pacing.data ? '이번 달 집행액을 읽는 중입니다'
      : ideal === null || ideal <= 0 ? '월 예산이 없어 이상선을 세우지 못했습니다 — 설정의 「마케팅 기준값」'
        : `이상선 ${won(ideal)} 대비 ${pace !== null && pace > 0 ? '+' : pace !== null ? '−' : ''}${Math.abs(pace ?? 0)}% · ${PACING_SAY[pacing.data.status]}`;
  return <section className="mk-w span-12" aria-label="이번 달 숫자">
    <div className="mk-kpi-hero">
      <KpiHero label="이번 달 지출" value={spent === null ? unknown : won(spent)} note={spendNote} />
      <KpiHero label="문의" value={inquiries ? `${fmtNum(inquiries.current)}건` : unknown} note={sinceLast(inquiries, '건')} />
      <KpiHero label="착수" value={intakes ? `${fmtNum(intakes.current)}건` : unknown} note={sinceLast(intakes, '건')} />
    </div>
    <dl className="mk-kpi-more">
      <KpiMore label="문의당 비용" value={perInquiry === null ? unknown : won(perInquiry)}
        note={perInquiry === null ? '지출이나 문의가 0이라 셀 수 없습니다' : `지출 ${won(spent)} ÷ 문의 ${fmtNum(inquiries?.current)}건`} />
      <KpiMore label="착수당 비용" value={perIntake === null ? unknown : won(perIntake)}
        note={perIntake === null ? '지출이나 착수가 0이라 셀 수 없습니다' : `지출 ${won(spent)} ÷ 착수 ${fmtNum(intakes?.current)}건`} />
      <KpiMore label="기대 매출" value={revenue === null ? <em className="unknown">가정 필요</em> : won(revenue)}
        note={revenue === null ? '설정의 「분석 가정」에 평균 착수금을 넣으면 셉니다' : `착수 ${fmtNum(intakes?.current)}건 × 착수금 ${won(retainer)}(가정)`} />
    </dl>
  </section>;
}

// ── 요약 — 매체별 성과와 다음 달 배분 (계약 §14.3) ──────────────
//
// 「어떤 수단이 돈이 되는가」에 한 표로 답한다. 다음 달 몫과 한계 ROI 는 금고의 반응 모델
// (`simulateAllocation`)이 낸 값을 그대로 편다 — 화면은 순위를 다시 매기지 않는다.
// 왼쪽 절반(이번 달 지출·문의·착수)은 원장 실측이고 오른쪽 절반은 모델 추정이라 열 이름에 그렇게 적는다.

type Range = { low?: number | null; mid?: number | null; high?: number | null } | number | null | undefined;
/** 범위로 오든 숫자 하나로 오든 가운데 값 하나. 없으면 null — 0 으로 바꾸지 않는다. */
const midOf = (value: Range): number | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return num(value.mid) ?? num(value.low) ?? null;
};
const rangeText = (value: Range, unit: string, digits = 1): string => {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') return `${fmtNum(value, digits)}${unit}`;
  const low = num(value.low); const high = num(value.high); const centre = num(value.mid);
  if (centre === null && low === null) return '—';
  if (low !== null && high !== null && low !== high) return `${fmtNum(centre ?? low, digits)}${unit} (${fmtNum(low, digits)}~${fmtNum(high, digits)})`;
  return `${fmtNum(centre ?? low, digits)}${unit}`;
};

/** 금고 `simulateAllocation` 의 한 줄(analytics.ts `ResponseAllocationRow`). */
type OptimalRow = {
  channel: string; spend: number; locked?: boolean;
  inquiries?: Range; intakes?: Range; revenue?: Range;
  marginal?: { inquiriesPer10k?: number | null; revenuePer10k?: number | null } | null;
  delta?: { vsLast?: number | null; vsCurrent?: number | null } | null;
  /** 금고가 적어 보낸 배분 근거 한 줄. 화면이 고쳐 쓰지 않는다. */
  why?: string;
};
type Totals = { spend?: number | null; inquiries?: number | null; intakes?: number | null; revenue?: number | null; roi?: number | null };
/** 반응 계수를 잡은 매체 한 줄(analytics.ts `ResponseFit`). */
type ChannelFit = {
  channel: string; note?: string; a?: number | null; b?: number; bFitted?: boolean; n?: number; shrunk?: boolean;
  intakeRate?: number; fee?: number | null; lastSpend?: number; currentSpend?: number; minUnit?: number;
};
type Simulation = {
  budget?: number; optimal?: OptimalRow[]; custom?: OptimalRow[] | null;
  totals?: Totals; customTotals?: Totals | null;
  curves?: Array<{ channel: string; grid?: Array<{ spend: number; inquiries: number | null; revenue?: number | null }> }>;
  /** 지출 기록이 하나도 없어 곡선을 못 만들었다. 화면은 배분 대신 그 사실을 말한다. */
  coldStart?: boolean;
  notes?: string[];
  fitted?: ChannelFit[]; excluded?: Array<{ channel: string; why?: string }>;
  limits?: { monthlyBudget?: number; exploreShare?: number; moveRate?: number };
};
type Sources = { sources?: Array<{ name: string; n: number; converted: number; cost: number | null; cpl: number | null; cpsc: number | null }> };

/** 금고가 답을 못 냈을 때 쓰는 기본 사유. 금고가 사유를 주면 그 문장이 먼저다. */
const modelPending = '금고가 매체 반응 모델을 아직 내지 못했습니다.';
/**
 * 곡선을 못 만든 이유는 금고가 `notes` 에 적어 보낸다 — 화면이 지어내지 않는다.
 * 한 줄만 골라 쓰지 않는다: 「이번 달은 아직 안 끝났다」와 「지출 기록이 없다」가 함께 와야 사무소가 무엇을 해야 할지 안다.
 */
const modelNotes = (sim: Simulation | null): string => (sim?.notes ?? []).map((note) => plain(note).trim()).filter(Boolean).join(' ');

export function ChannelPlanTable({ adSpend, onOpen }: { adSpend: number | null; onOpen: (view: string) => void }) {
  // 예산은 금고가 기준값에서 읽는다(payload 에 budget 을 넣지 않으면 저장된 월 예산을 쓴다).
  const sim = useSharedAnalysis<Simulation>('simulateAllocation', {});
  const ledger = useSharedAnalysis<Sources>('marketingAnalytics', { days: 90, adSpend: adSpend ?? 0 });

  const ledgerOf = useMemo(() => new Map((ledger.data?.sources ?? []).map((row) => [row.name, row] as const)), [ledger.data]);
  // 이번 달 지출은 반응 모델이 이미 매체별로 세어 두었다(`currentSpend`) — 같은 숫자를 두 곳에서 세지 않는다.
  const fitOf = useMemo(() => new Map((sim.data?.fitted ?? []).map((row) => [row.channel, row] as const)), [sim.data]);
  const optimal = sim.data?.optimal ?? [];
  const budget = sim.data?.limits?.monthlyBudget ?? sim.data?.budget ?? null;
  // 모델 밖 매체도 지우지 않는다 — 돈이 나갔거나 문의가 들어온 경로는 표에 남기고 왜 밖인지 적는다.
  const outside = [...new Set([...fitOf.keys(), ...ledgerOf.keys()])].filter((name) => !optimal.some((row) => row.channel === name));

  const cell = (name: string) => {
    const row = ledgerOf.get(name);
    return { spent: num(fitOf.get(name)?.currentSpend), n: row?.n ?? null, converted: row?.converted ?? null, cpl: row?.cpl ?? null };
  };
  return <Widget span={12} title="매체별 성과와 다음 달 배분"
    note="왼쪽은 원장 실측, 오른쪽은 모델 추정입니다."
    action={<button type="button" className="mk-w-link" onClick={() => onOpen('analysis')}>분석에서 실험</button>}>
    {sim.loading && !sim.data ? <Busy label="다음 달 배분을 세는 중" />
      : sim.error || !optimal.length ? <WidgetBlank why={sim.error || modelNotes(sim.data) || modelPending}
        todo="매체별로 쓴 돈을 달마다 적으면 그 기록으로 곡선을 세웁니다."
        action={<button type="button" className="mk-w-link" onClick={() => onOpen('analysis')}>채널 비용 적기</button>} />
          : <>
            <div className="mk-plan-scroll"><table className="mk-plan-table">
              <thead><tr>
                <th>매체</th><th className="num">이번 달 지출</th><th className="num">문의(90일)</th><th className="num">문의당 비용</th><th className="num">착수(90일)</th>
                <th className="num">한계 ROI<small>1만원당 문의</small></th><th className="num">다음 달 배분</th><th className="num">지난달 대비</th><th>근거</th>
              </tr></thead>
              <tbody>
                {optimal.map((row) => {
                  const seen = cell(row.channel);
                  const move = num(row.delta?.vsLast);
                  return <tr key={row.channel}>
                    <td><strong>{row.channel}</strong></td>
                    <td className="num">{seen.spent === null ? '—' : won(seen.spent)}</td>
                    <td className="num">{seen.n === null ? '—' : fmtNum(seen.n)}</td>
                    <td className="num">{seen.cpl === null ? '—' : won(seen.cpl)}</td>
                    <td className="num">{seen.converted === null ? '—' : fmtNum(seen.converted)}</td>
                    <td className="num">{num(row.marginal?.inquiriesPer10k) === null ? '—' : `+${fmtNum(row.marginal?.inquiriesPer10k, 2)}건`}</td>
                    <td className="num"><b>{won(row.spend)}</b></td>
                    <td className="num">{move === null ? '—' : move === 0 ? '그대로' : `${move > 0 ? '+' : '−'}${won(Math.abs(move))}`}</td>
                    <td className="mk-plan-why">{(row.why ?? '').trim() || (fitOf.get(row.channel)?.note ?? '').trim() || '—'}</td>
                  </tr>;
                })}
                {outside.map((name) => {
                  const seen = cell(name);
                  return <tr key={name} className="outside">
                    <td><strong>{name}</strong></td>
                    <td className="num">{seen.spent === null ? '—' : won(seen.spent)}</td>
                    <td className="num">{seen.n === null ? '—' : fmtNum(seen.n)}</td>
                    <td className="num">{seen.cpl === null ? '—' : won(seen.cpl)}</td>
                    <td className="num">{seen.converted === null ? '—' : fmtNum(seen.converted)}</td>
                    <td className="num">—</td><td className="num">—</td><td className="num">—</td>
                    <td className="mk-plan-why">{(sim.data?.excluded ?? []).find((item) => item.channel === name)?.why ?? '배분 모델에 들어 있지 않은 경로입니다.'}</td>
                  </tr>;
                })}
              </tbody>
            </table></div>
            <p className="mk-w-note">다음 달 배분 합계 {won(optimal.reduce((sum, row) => sum + (num(row.spend) ?? 0), 0))} · 한 달 예산 {won(budget)}
              {sim.data?.totals ? ` · 기대 문의 ${rangeText(sim.data.totals.inquiries, '건')} · 기대 착수 ${rangeText(sim.data.totals.intakes, '건')}` : ''}</p>
            <details className="mk-fold"><summary>이 표를 읽는 법</summary>
              <p>문의·문의당 비용·착수는 최근 90일 원장 실측이고, 한계 ROI 와 다음 달 배분은 모델 추정입니다. 한계 ROI 가 큰 매체가 「1만원을 더 넣을 곳」입니다.</p>
              {(sim.data?.notes ?? []).length > 0 && <ul className="mk-w-notes">{(sim.data?.notes ?? []).map((note, index) => <li key={`${index}-${note}`}>{plain(note)}</li>)}</ul>}
            </details>
          </>}
  </Widget>;
}

// ── 자료 상태 ────────────────────────────────────────────────────

/** 작업별 마지막 수집 시각 한 줄. 낡은 것은 표시로 남긴다(숨기지 않는다). */
export function DataStatusRow() {
  // 상태줄(`MarketingFreshnessProvider`)이 이미 이 탭의 자료 상태를 읽어 두었다. 다시 묻지 않는다.
  const shared = useFreshness();
  const [own, setOwn] = useState<MarketingFreshness | null>(null);
  const [reason, setReason] = useState('');
  const hasShared = Boolean(shared);
  useEffect(() => {
    if (hasShared) return;                                   // 상태줄 밖에서 쓰일 때만 스스로 읽는다
    let alive = true;
    if (!window.chiyu?.marketingConsole) { setReason('Windows 앱에서만 자료 상태를 읽습니다.'); return; }
    void window.chiyu.marketingConsole('freshness')
      .then((result) => { if (!alive) return; if (result.ok) setOwn(result.data as MarketingFreshness); else setReason(result.error ?? '자료 상태를 읽지 못했습니다.'); })
      .catch((error: unknown) => { if (alive) setReason((error as Error).message); });
    return () => { alive = false; };
  }, [hasShared]);
  const data = shared?.data ?? own;
  const tasks = (data?.tasks ?? []).slice(0, 5);
  return <Widget span={12} title="자료 상태" note="이 화면의 숫자가 언제 자료로 만들어졌는지입니다.">
    {tasks.length ? <ul className="mk-data-status">{tasks.map((task) => { const failed = data?.last_run?.results?.[task.key] === 'failed'; const tail = (data?.last_run?.logs?.[task.key] ?? []).slice(-1)[0]; return <li key={task.key} className={failed ? 'failed' : task.stale ? 'stale' : ''}>
      <span>{task.name ?? task.key}</span><b>{failed ? '실패' : mdhm(task.collected_at) ?? '수집 기록 없음'}</b>{failed && tail && <small>{tail.slice(0, 120)}</small>}
    </li>; })}</ul>
      : <WidgetBlank why={shared?.reason || reason || '엔진이 아직 수집 목록을 내지 않았습니다.'} todo="자료는 하루 한 번 자동으로 최신화합니다 — 지금 상태는 화면 위 상태줄에 적힙니다." />}
  </Widget>;
}

// ── 분석 탭 — 실험 위젯 (계약 §14.3) ────────────────────────────
//
// 「입력을 바꾸면 무엇이 달라지나」를 묻는 자리다. 여기서 집행되지 않고 저장되지도 않는다.

/**
 * 슬라이더 한 줄 + 설명 두 줄.
 *
 * 설명은 툴팁이 아니라 늘 보이는 글이다 — 마우스를 올려야 보이는 설명은 설명이 아니다.
 * `means` 는 「이 값이 무엇인가」, `up`·`down` 은 「움직이면 무엇이 달라지는가」다.
 * `saved` 는 설정에 저장돼 있는 값 — 지금 만지는 값이 기준에서 얼마나 떨어졌는지 알려 준다.
 */
function Slider({ id, label, min, max, step, value, onChange, text, means, up, down, saved, extra, compact = false }: {
  id: string; label: string; min: number; max: number; step: number; value: number; onChange: (value: number) => void; text: string;
  means?: string; up?: string; down?: string; saved?: string | null; extra?: ReactNode;
  /** 같은 설명이 여섯 번 반복되지 않게 — 매체별 슬라이더는 설명을 한 번만 위에 두고 줄을 붙인다(2026-09-13 대표님 지적: 오른쪽 열이 너무 길다). */
  compact?: boolean;
}) {
  return <div className={`mk-slider${compact ? ' compact' : ''}`}>
    <label className="mk-slider-row" htmlFor={id}>
      <span>{label}{saved ? <i>저장 {saved}</i> : null}</span>
      <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={(event) => onChange(Number(event.target.value))} />
      <b>{text}</b>
      {extra && <span className="mk-slider-extra">{extra}</span>}
    </label>
    {means && <p className="mk-slider-help">{means}</p>}
    {(up || down) && <details className="mk-fold"><summary>이 값을 움직이면</summary><p>올리면 {up} · 내리면 {down}</p></details>}
  </div>;
}

/**
 * ① 입찰 시뮬레이터 — 「이 검색어 입찰가를 얼마로 둘까」.
 *
 * 곡선은 네이버 추정(`estimate`)이 낸 값 그대로다. 화면은 점 사이를 지어내지 않는다 —
 * 슬라이더가 고른 입찰가도 후보 목록에 넣어 그 값의 추정을 직접 받는다.
 * 조정은 확인창을 누른 뒤에만 나가고, 등록되지 않은 검색어는 엔진이 거절한다.
 */
const SIM_BIDS = [100, 300, 500, 1000, 2000, 3000];

export function BidSimulator() {
  const registry = useEngine<AdRegistry>('ad-registry', undefined, true);
  // 계정에 실제로 걸린 검색어(광고관리자에서 직접 넣은 것 포함) — 성과 수집에서 온다.
  const perf = useEngine<{ keywords?: Array<{ 키워드?: string; 입찰가?: number | null; 광고비?: number | null }> }>('performance', undefined, true);
  const reco = useEngine<RecoPayload>('recommendations', { limit: 8 });
  const limits = useSharedAnalysis<Limits>('marketingLimits');
  const [keyword, setKeyword] = useState('');
  const [typed, setTyped] = useState('');
  const [device, setDevice] = useState<'모바일' | 'PC'>('모바일');
  const [bid, setBid] = useState(1_000);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const registered = useMemo(() => {
    const out = new Map<string, { keyword: string; bid?: number | null; cost?: number | null }>();
    for (const row of registry.data?.rows ?? []) if (row.keyword) out.set(row.keyword, { keyword: row.keyword, bid: num(row.bid), cost: num(row.cost) });
    for (const row of perf.data?.keywords ?? []) {
      const name = String(row.키워드 ?? '').trim();
      if (name && !out.has(name)) out.set(name, { keyword: name, bid: num(row.입찰가), cost: num(row.광고비) });
    }
    return [...out.values()];
  }, [registry.data, perf.data]);
  const suggested = useMemo(() => {
    const ads = (reco.data?.groups ?? []).find((group) => group.key === 'ads')?.rows ?? [];
    const known = new Set(registered.map((row) => row.keyword));
    return ads.map((row) => row.keyword).filter((name): name is string => Boolean(name) && !known.has(name!));
  }, [reco.data, registered]);
  const current = useMemo(() => registered.find((row) => row.keyword === keyword) ?? null, [registered, keyword]);
  // 처음 열면 비용이 가장 큰 등록 검색어를 세운다 — 손댈 값이 가장 큰 자리다.
  useEffect(() => {
    if (keyword || !registered.length) return;
    const first = [...registered].sort((left, right) => Number(right.cost ?? 0) - Number(left.cost ?? 0))[0];
    if (first) { setKeyword(first.keyword); if (num(first.bid)) setBid(Math.round(Number(first.bid))); }
  }, [registered, keyword]);

  const capBid = Math.max(3_000, Math.round((limits.data?.maxBid ?? 0) / 100) * 100);
  const bids = useMemo(() => [...new Set([...SIM_BIDS, ...(num(current?.bid) ? [Math.round(Number(current?.bid))] : []), bid])]
    .filter((value) => value > 0).sort((left, right) => left - right).join(','), [current, bid]);
  const estimate = useLiveRead<EstimatePayload>('engine', 'estimate', { q: keyword, device, bids }, 400, !keyword);
  const points = useMemo(() => (estimate.data?.points ?? [])
    .map((point) => ({ bid: Number(point.bid), clicks: num(point.clicks), cost: num(point.cost) }))
    .filter((point) => Number.isFinite(point.bid)), [estimate.data]);
  const picked = points.find((point) => Math.round(point.bid) === bid) ?? null;
  const pickedCpc = picked && picked.cost !== null && picked.clicks !== null && picked.clicks > 0 ? picked.cost / picked.clicks : null;
  const reason = sourceWarning(estimate.data);
  const unavailable = estimate.data?.available === false;
  const actual = estimate.data?.actual ?? null;
  const period = estimate.data?.period ?? 14;
  // 실측 — 지금 입찰가에서 실제로 난 값. 네이버 추정이 0 만 줘도 이것은 믿을 수 있는 한 점이다.
  const actualBox = actual ? <div className="mk-sim-actual">
    <strong>실측 — 지금 입찰가 {won(actual.bid)}{actual.group ? ` · ${actual.group}` : ''}</strong>
    <dl className="mk-facts">
      <div><dt>{actual.days}일 노출</dt><dd>{fmtNum(actual.imp)}</dd></div>
      <div><dt>{actual.days}일 클릭</dt><dd>{fmtNum(actual.clk)}</dd></div>
      <div><dt>{actual.days}일 비용</dt><dd>{won(actual.cost)}</dd></div>
      <div><dt>클릭당 비용</dt><dd>{won(actual.cpc)}</dd></div>
      <div><dt>평균 순위</dt><dd>{actual.avg_rank ? `${actual.avg_rank}위` : '—'}</dd></div>
    </dl>
    <p className="mk-w-note">{period}일로 환산하면 클릭 약 <b>{fmtNum(actual.clicks_period, 1)}회</b> · 비용 약 <b>{won(actual.cost_period)}</b>(노출 {fmtNum(actual.imp_period)}회). 노출에는 확장검색(비슷한 검색어)이 섞여 있습니다.</p>
  </div> : null;
  const simNotes = estimate.data?.sim_notes ?? [];

  const apply = async () => {
    setAsk(false); setBusy(true); setMessage('');
    try {
      const result = await engineWrite<{ error?: string; 요약?: string }>('ads/bid', { items: [{ keyword, bid }], confirm: true });
      setMessage(result?.error ?? result?.요약 ?? `${keyword} 입찰가를 ${won(bid)} 로 보냈습니다.`);
      registry.reload();
    } catch (failure) { setMessage((failure as Error).message); }
    finally { setBusy(false); }
  };

  return <Widget span={4} title="입찰 시뮬레이터" note="이 검색어 입찰가를 얼마로 둘까. 네이버 추정으로 입찰가별 클릭과 비용을 봅니다.">
    <div className="mk-sim-pick">
      <label htmlFor="mk-sim-keyword"><span>검색어</span>
        <select id="mk-sim-keyword" value={registered.some((row) => row.keyword === keyword) || suggested.includes(keyword) ? keyword : ''}
          onChange={(event) => { setKeyword(event.target.value); setMessage(''); const row = registered.find((item) => item.keyword === event.target.value); if (num(row?.bid)) setBid(Math.round(Number(row?.bid))); }}>
          <option value="">고르십시오</option>
          {registered.length > 0 && <optgroup label="광고에 넣어 둔 검색어">{registered.map((row) => <option key={row.keyword} value={row.keyword}>{row.keyword}</option>)}</optgroup>}
          {suggested.length > 0 && <optgroup label="넣을 만한 검색어">{suggested.map((name) => <option key={name} value={name}>{name}</option>)}</optgroup>}
        </select>
      </label>
      <label htmlFor="mk-sim-typed"><span>직접 입력</span>
        <span className="mk-sim-typed">
          <input id="mk-sim-typed" value={typed} placeholder="검색어 입력 후 Enter" onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && typed.trim()) { setKeyword(typed.trim()); setMessage(''); } }} />
          <Btn kind="secondary" disabled={!typed.trim()} onClick={() => { setKeyword(typed.trim()); setMessage(''); }}>보기</Btn>
        </span>
      </label>
      <span className="segmented" role="tablist" aria-label="기기">{(['모바일', 'PC'] as const).map((value) => (
        <button key={value} type="button" role="tab" aria-selected={device === value} className={device === value ? 'active' : ''} onClick={() => setDevice(value)}>{value}</button>
      ))}</span>
    </div>
    <Slider id="mk-sim-bid" label="후보 입찰가" min={100} max={capBid} step={100} value={bid} onChange={(value) => { setBid(value); setMessage(''); }} text={won(bid)}
      saved={num(current?.bid) ? won(Number(current?.bid)) : null}
      means="이 검색어 클릭 한 번에 낼 금액. 곡선의 이 자리가 예상 클릭과 비용입니다."
      up="순위가 올라 클릭이 늘고 하루 비용도 늘어납니다"
      down="클릭이 줄고 비용도 줄어듭니다" />
    {!keyword ? <WidgetBlank why="아직 검색어를 고르지 않았습니다." todo="위에서 검색어를 고르거나 직접 입력한 뒤 Enter 를 누르십시오." />
      : !estimate.data && !estimate.error ? <Busy label="입찰가별 추정을 받는 중" />
        : estimate.error ? <WidgetBlank why={estimate.error} todo="엔진이 뜨면 슬라이더를 다시 움직여 주십시오." />
          : unavailable || points.length < 2 ? <>
            {actualBox}
            {simNotes.length > 0 ? simNotes.map((note) => <p key={note} className="mk-w-note">{note}</p>)
              : <WidgetBlank why={reason || '네이버 추정을 받지 못했습니다.'} todo="「API 설정」에서 검색광고 계정을 연결하면 입찰가별 추정을 받습니다." />}
          </>
            : <>
              {actualBox}
              <Curve points={points.filter((point) => point.clicks !== null).map((point) => ({ x: point.bid, y: Number(point.clicks) }))}
                xLabel="입찰가(원)" yLabel="예상 클릭" xFormat={fmtCompact} yFormat={(value) => fmtNum(value)} height={150}
                rules={num(current?.bid) ? [{ x: Number(current?.bid), label: won(Number(current?.bid)) }] : []}
                mark={picked && picked.clicks !== null ? { x: picked.bid, y: picked.clicks } : null} />
              <Curve points={points.filter((point) => point.cost !== null).map((point) => ({ x: point.bid, y: Number(point.cost) }))}
                xLabel="입찰가(원)" yLabel="예상 비용" xFormat={fmtCompact} yFormat={fmtCompact} height={150}
                rules={num(current?.bid) ? [{ x: Number(current?.bid), label: won(Number(current?.bid)) }] : []}
                mark={picked && picked.cost !== null ? { x: picked.bid, y: picked.cost } : null} />
              <dl className="mk-facts">
                <div><dt>{period}일 예상 클릭</dt><dd>{picked ? fmtNum(picked.clicks, 1) : '—'}</dd></div>
                <div><dt>{period}일 예상 비용</dt><dd>{picked ? won(picked.cost) : '—'}</dd></div>
                <div><dt>클릭당 비용</dt><dd>{won(pickedCpc)}</dd></div>
              </dl>
              {simNotes.map((note) => <p key={note} className="mk-w-note">{note}</p>)}
              {reason && <p className="mk-w-note">{reason}</p>}
              {message && <p className="mk-act-message" role="status">{message}</p>}
              {current
                ? <Btn kind="secondary" disabled={busy || !picked} onClick={() => setAsk(true)}>이 값으로 조정</Btn>
                : <p className="mk-w-note">이 검색어는 광고에 없어 조정할 수 없습니다 — 「키워드」 탭에서 광고그룹에 넣은 뒤 조정합니다.</p>}
            </>}
    {ask && <div className="mkc-dialog-backdrop" role="presentation">
      <div className="mkc-confirm" role="alertdialog" aria-label="입찰가 조정 확인">
        <strong>{keyword} 입찰가를 바꿀까요?</strong>
        <p>현재 입찰가 {won(num(current?.bid))} → {won(bid)} · {device} 기준 예상 클릭 {picked ? fmtNum(picked.clicks) : '—'} · 예상 비용 {picked ? won(picked.cost) : '—'}. 확인을 누르면 네이버 계정에 실제로 반영됩니다.</p>
        <div><Btn kind="quiet" onClick={() => setAsk(false)}>취소</Btn><Btn disabled={busy} onClick={() => void apply()}>확인하고 조정</Btn></div>
      </div>
    </div>}
  </Widget>;
}

// ── 분석 — 어디에 돈을 넣어야 하나 (계약 §14.3) ─────────────────
//
// 왼쪽은 매체마다 「이만큼 쓰면 이만큼 온다」 곡선, 오른쪽은 그 위에서 돈을 옮겨 보는 손잡이다.
// 계산은 전부 금고의 반응 모델(`simulateAllocation`)이 한다 — 화면은 값을 옮겨 적을 뿐이고,
// 여기서 집행되지도 저장되지도 않는다.

const CHANNEL_STEP = 10_000;

export function BudgetPlanner({ onOpenSettings }: { onOpenSettings: () => void }) {
  const limits = useSharedAnalysis<Limits>('marketingLimits');
  const [budget, setBudget] = useState<number | null>(null);
  const [spends, setSpends] = useState<Record<string, number>>({});
  const [locked, setLocked] = useState<string[]>([]);
  // 손을 대기 전에는 배분을 보내지 않는다 — 금고가 낸 최적 배분을 그대로 본다.
  const [touched, setTouched] = useState(false);
  useEffect(() => { if (budget === null && limits.data) setBudget(Math.max(0, Math.round(limits.data.monthlyBudget))); }, [limits.data, budget]);

  const payload = useMemo(() => ({
    budget: budget ?? 0,
    ...(touched ? { spends } : {}),
    ...(locked.length ? { lock: locked } : {})
  }), [budget, spends, locked, touched]);
  const sim = useRafRead<Simulation>('vault', 'simulateAllocation', payload, budget === null);
  const optimal = useMemo(() => sim.data?.optimal ?? [], [sim.data]);
  // 사용자가 손댄 배분이 있으면 그 결과를 보인다 — 합계도 그 배분의 것(`customTotals`)이어야 한다.
  const shown = sim.data?.custom ?? optimal;
  const totals = sim.data?.custom ? sim.data.customTotals : sim.data?.totals;
  const curves = sim.data?.curves ?? [];

  const spendOf = useCallback((channel: string) => {
    const mine = spends[channel];
    if (mine !== undefined) return mine;
    return optimal.find((row) => row.channel === channel)?.spend ?? 0;
  }, [spends, optimal]);
  const move = (channel: string, value: number) => {
    setSpends((current) => ({
      ...Object.fromEntries(optimal.map((row) => [row.channel, current[row.channel] ?? row.spend])),
      [channel]: value
    }));
    setTouched(true);
  };
  const toggleLock = (channel: string) => setLocked((current) => current.includes(channel) ? current.filter((name) => name !== channel) : [...current, channel]);
  const fitBest = () => { setSpends({}); setTouched(false); };
  const sum = optimal.reduce((total, row) => total + (spends[row.channel] ?? row.spend), 0);

  const series = curves.map((curve) => {
    const here = shown.find((row) => row.channel === curve.channel) ?? null;
    const best = optimal.find((row) => row.channel === curve.channel) ?? null;
    const bestY = midOf(best?.inquiries);
    return {
      label: curve.channel,
      points: (curve.grid ?? []).filter((point) => point.inquiries !== null).map((point) => ({ x: Number(point.spend), y: Number(point.inquiries) })),
      at: here ? {
        x: Number(here.spend), y: midOf(here.inquiries) ?? 0,
        low: typeof here.inquiries === 'object' && here.inquiries ? num(here.inquiries.low) : null,
        high: typeof here.inquiries === 'object' && here.inquiries ? num(here.inquiries.high) : null
      } : null,
      best: best && bestY !== null ? { x: Number(best.spend), y: bestY } : null
    };
  });

  const why = sim.error || (budget === null ? limits.error || '설정의 월 예산을 읽지 못했습니다.' : modelNotes(sim.data) || modelPending);
  const todo = budget === null
    ? '설정 화면의 「마케팅 기준값」에 한 달 예산을 적으면 곡선을 그립니다.'
    : '「채널 비용」에 매체별로 쓴 돈을 달마다 적으면 그 기록으로 곡선을 세웁니다. 그때까지 아래 「매체 성과 원장」의 실측으로 판단하십시오.';

  return <>
    <Widget span={8} title="어디에 돈을 넣어야 하나"
      note="매체마다 월 지출(가로)에 대한 기대 문의(세로)입니다.">
      {sim.loading && !sim.data ? <Busy label="반응 곡선을 세는 중" />
        : !series.length ? <WidgetBlank why={why} todo={todo} />
          : <>
            <div className="mk-curve-box"><Curves series={series} xLabel="월 지출(원)" yLabel="기대 문의(건)" xFormat={fmtCompact} yFormat={(value) => fmtNum(value, 1)} height={220} /></div>
            <p className="mk-w-note">채운 점 = 지금 배분 · 속 빈 점 = 최적 배분 · 세로선 = 95% 구간</p>
            {/* 곡선의 근거 — 어느 매체가 실측이고 어느 매체가 가정값인지 그림 아래에서 바로 읽힌다. */}
            <table className="mk-plan-table mk-fit-table">
              <thead><tr><th>매체</th><th className="num">기록(달)</th><th className="num">지난달 지출</th><th className="num">체감 b</th><th className="num">착수율</th><th>주의</th></tr></thead>
              <tbody>{(sim.data?.fitted ?? []).map((fit) => <tr key={fit.channel}>
                <td><strong>{fit.channel}</strong></td>
                <td className="num">{fit.n ?? 0}</td>
                <td className="num">{won(fit.lastSpend)}</td>
                <td className="num">{fmtNum(fit.b ?? null, 2)}{fit.bFitted ? '' : ' (가정)'}</td>
                <td className="num">{fmtPct(fit.intakeRate ?? null)}</td>
                <td className="mk-fit-note">{fit.a === null ? '지출 기록 없음 — 사전값' : fit.shrunk ? '기록 적음 — 평균 쪽으로 당김' : '실측'}{fit.note ? ` · ${plain(fit.note)}` : ''}</td>
              </tr>)}</tbody>
            </table>
          </>}
    </Widget>

    <Widget span={4} title="이 예산이면 얼마가 오나" note="몫을 옮기면 바로 다시 셉니다. 저장되지 않습니다."
      action={touched ? <span className="mk-w-badge">실험 중 — 저장되지 않습니다</span> : undefined}>
      {budget === null ? <WidgetBlank why={limits.error || '설정의 월 예산을 읽는 중입니다.'} todo="설정 화면의 「마케팅 기준값」에 한 달 예산을 적으면 실험할 수 있습니다." />
        : <>
          <Slider id="mk-plan-budget" label="총 예산" min={100_000} max={Math.max(5_000_000, budget * 2)} step={100_000}
            value={budget} onChange={(value) => setBudget(value)} text={won(budget)}
            saved={limits.data ? won(limits.data.monthlyBudget) : null}
            means="이번 달 매체에 쓸 돈 전체입니다. 배분 합계는 늘 이 값과 같습니다."
            up="모든 매체 몫이 늘고 최소 단위에 걸려 빠졌던 매체가 들어올 수 있습니다"
            down="몫이 줄고 최소 단위에 못 미치는 매체가 빠집니다" />
          <details className="mk-fold mk-slider-group-help"><summary>매체별 한 달 몫</summary>
            <p>「저장 …」은 지금 최적 배분입니다. 올리면 그 매체 기대 문의가 늘지만 체감해서 덜 늘고, 내리면 그 돈이 다른 매체로 갑니다. 「잠그기」는 그 매체 몫을 고정합니다.</p></details>
          {optimal.map((row) => <Slider key={row.channel} compact id={`mk-plan-${row.channel}`} label={row.channel}
            min={0} max={Math.max(budget, Math.round(row.spend))} step={CHANNEL_STEP}
            value={Math.round(spendOf(row.channel))} onChange={(value) => move(row.channel, value)} text={won(spendOf(row.channel))}
            saved={won(row.spend)}
            extra={<button type="button" className={`mk-lock${locked.includes(row.channel) ? ' on' : ''}`} aria-pressed={locked.includes(row.channel)}
              onClick={() => toggleLock(row.channel)}>{locked.includes(row.channel) ? '잠금' : '잠그기'}</button>} />)}
          <div className="mk-plan-actions">
            <Btn kind="secondary" onClick={fitBest}>최적으로 맞추기</Btn>
            <button type="button" className="mk-w-link" onClick={onOpenSettings}>이 배분을 기준값으로</button>
          </div>
          {sim.loading && !sim.data ? <Busy label="배분을 다시 세는 중" />
            : !shown.length ? <WidgetBlank why={why} todo="같은 사유를 위 「어디에 돈을 넣어야 하나」에 적어 두었습니다." />
              : <>
                <dl className="mk-facts">
                  <div><dt>기대 문의</dt><dd>{rangeText(totals?.inquiries, '건')}</dd></div>
                  <div><dt>기대 착수</dt><dd>{rangeText(totals?.intakes, '건')}</dd></div>
                  <div><dt>기대 매출</dt><dd>{num(totals?.revenue) === null ? <em className="unknown">가정 필요</em> : won(totals?.revenue)}</dd></div>
                  <div><dt>ROI</dt><dd>{num(totals?.roi) === null ? <em className="unknown">모름</em> : `${fmtNum(totals?.roi, 2)}배`}</dd></div>
                </dl>
                <p className="mk-w-note">배분 합계 {won(sum)} · 총 예산 {won(budget)}{locked.length ? ` · 잠근 매체 ${locked.join('·')}` : ''}</p>
                <details className="mk-fold"><summary>이 값을 읽는 법</summary>
                  <p>기대 매출에 성공보수는 곱하지 않습니다 — 착수금만 셉니다. 「이 배분을 기준값으로」는 설정 화면으로 갈 뿐, 여기서 저장하지 않습니다.</p>
                  {(sim.data?.notes ?? []).length > 0 && <ul className="mk-w-notes">{(sim.data?.notes ?? []).map((note, index) => <li key={`${index}-${note}`}>{plain(note)}</li>)}</ul>}
                </details>
              </>}
        </>}
    </Widget>
  </>;
}

// ── 분석 — 매체 성과 원장·유입 추이 (계약 §14.3) ────────────────

type LedgerRow = { name: string; n: number; consulted: number; converted: number; cost: number | null; cpl: number | null; cpsc: number | null; rate: Interval; shrunk: number | null };
type LedgerData = { sources: LedgerRow[]; totals: { inquiries: number; converted: number; cost: number | null; cpl: number | null; cpsc: number | null } };

/** 경로별로 얼마가 들어 문의가 몇 건 왔고 착수까지 얼마가 들었나. 비율에는 95% 구간을 붙인다. */
export function ChannelLedger({ adSpend }: { adSpend: number }) {
  const [days, setDays] = useState(90);
  const { data, error, loading } = useSharedAnalysis<LedgerData>('marketingAnalytics', { days, adSpend });
  const rows = data?.sources ?? [];
  return <Widget span={8} title="매체 성과 원장" note="문의당 비용만으로 고르지 않습니다 — 착수까지 얼마가 들었는지 함께 봅니다."
    action={<span className="segmented" role="tablist" aria-label="기간">{[[90, '90일'], [365, '1년'], [0, '전체']].map(([value, label]) => (
      <button key={String(value)} type="button" role="tab" aria-selected={days === value} className={days === value ? 'active' : ''} onClick={() => setDays(Number(value))}>{label}</button>
    ))}</span>}>
    {loading && !data ? <Busy label="경로별 성과를 세는 중" />
      : error ? <WidgetBlank why={error} todo="금고가 문의 원장을 읽으면 채워집니다." />
        : rows.length ? <>
          <div className="mk-plan-scroll"><table className="mk-plan-table">
            <thead><tr><th>경로</th><th className="num">문의</th><th className="num">상담</th><th className="num">착수</th><th className="num">비용</th><th className="num">문의당</th><th className="num">착수당</th><th>착수율(95% 구간)</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.name}>
              <td><strong>{row.name}</strong></td>
              <td className="num">{fmtNum(row.n)}</td><td className="num">{fmtNum(row.consulted)}</td><td className="num">{fmtNum(row.converted)}</td>
              <td className="num">{won(row.cost)}</td><td className="num">{won(row.cpl)}</td><td className="num">{won(row.cpsc)}</td>
              <td>{fmtInterval(row.rate)}</td>
            </tr>)}</tbody>
          </table></div>
          <p className="mk-w-note">문의 {fmtNum(data?.totals.inquiries)}건 · 착수 {fmtNum(data?.totals.converted)}건 · 비용 {won(data?.totals.cost ?? null)} · 문의당 {won(data?.totals.cpl ?? null)} · 착수당 {won(data?.totals.cpsc ?? null)}</p>
        </>
          : <WidgetBlank why="이 기간에 접수된 문의가 없습니다." todo="문의를 등록하면 경로별로 나뉘어 쌓입니다." />}
  </Widget>;
}

/** 경로별 문의가 주·달마다 몇 건이었나. 계열 이름은 금고가 센 그대로 쓴다. */
export function TrafficTrend() {
  const [grain, setGrain] = useState<'week' | 'month'>('week');
  const { data, error, loading } = useSharedAnalysis<Overview>('marketingOverview', { grain });
  const buckets = data?.trend?.buckets ?? [];
  const series = data?.trend?.series ?? [];
  const label = (bucket: string) => grain === 'month' ? bucket.replace('-', '.') : bucket.slice(5).replace('-', '.');
  return <Widget span={4} title="유입 추이" note="접수일 기준입니다. 사무소가 쓰는 경로 이름 그대로 셉니다."
    action={<span className="segmented" role="tablist" aria-label="구간">{(['week', 'month'] as const).map((value) => (
      <button key={value} type="button" role="tab" aria-selected={grain === value} className={grain === value ? 'active' : ''} onClick={() => setGrain(value)}>{value === 'week' ? '주' : '월'}</button>
    ))}</span>}>
    {loading && !data ? <Busy label="유입을 세는 중" />
      : error ? <WidgetBlank why={error} todo="금고가 문의 원장을 읽으면 채워집니다." />
        : buckets.length ? <StackedBars height={180} series={series}
          bars={buckets.map((bucket) => ({ label: label(bucket.bucket), values: series.map((name) => Number(bucket.cells?.[name] ?? 0)) }))} />
          : <WidgetBlank why="이 기간에 접수된 문의가 없습니다." todo="문의를 등록하면 경로별로 나뉘어 쌓입니다." />}
  </Widget>;
}

// ── 분석 — 키워드 경제성 (계약 §14.3) ───────────────────────────

type KeywordGroup = { rows?: Array<{ name: string; n: number; converted: number }> };

/** 검색광고 검색어마다 돈이 얼마 들어 몇 번 눌렸고 문의가 붙었나. 귀속은 문의에 적힌 유입 검색어 기준이다. */
export function KeywordEconomics({ adSpend }: { adSpend: number }) {
  const registry = useEngine<AdRegistry>('ad-registry', undefined, true);
  // 계정에 실제로 걸린 검색어 전부(광고관리자에서 직접 넣은 것 포함) — 원장은 이 앱으로 넣은 것만 안다(2026-09-28).
  const perf = useEngine<{ keywords?: Array<{ 키워드?: string; 입찰가?: number | null; 광고비?: number | null; 클릭수?: number | null; 평균순위?: number | null }>; source?: { mode?: string } }>('performance', undefined, true);
  // 같은 화면의 「매체 성과 원장」과 같은 질문이라 같은 답을 나눠 쓴다(질문이 다르면 금고를 두 번 두드린다).
  const ledger = useSharedAnalysis<{ keywords?: KeywordGroup['rows'] }>('marketingAnalytics', { days: 90, adSpend });
  const demo = Boolean(registry.data?.demo) && !(perf.data?.keywords ?? []).length;
  const attribution = useMemo(() => new Map((ledger.data?.keywords ?? []).map((row) => [row.name, row] as const)), [ledger.data]);
  const rows = useMemo(() => {
    const out = new Map<string, { keyword: string; bid?: number | null; cost?: number | null; clk?: number | null; cpc?: number | null; avg_rank?: number | null }>();
    for (const row of perf.data?.keywords ?? []) {
      const name = String(row.키워드 ?? '').trim();
      if (!name) continue;
      const prev = out.get(name);
      const cost = Number(row.광고비 ?? 0) + Number(prev?.cost ?? 0), clk = Number(row.클릭수 ?? 0) + Number(prev?.clk ?? 0);
      out.set(name, { keyword: name, bid: num(row.입찰가) ?? prev?.bid ?? null, cost, clk, cpc: clk ? cost / clk : null, avg_rank: num(row.평균순위) ?? prev?.avg_rank ?? null });
    }
    for (const row of registry.data?.rows ?? []) if (row.keyword && !out.has(row.keyword)) out.set(row.keyword, row);
    return [...out.values()].sort((left, right) => Number(right.cost ?? 0) - Number(left.cost ?? 0));
  }, [registry.data, perf.data]);
  return <Widget span={8} title="키워드 경제성" note="광고에 넣어 둔 검색어마다 든 돈과 그 돈이 만든 것입니다.">
    {registry.loading && !registry.data ? <Busy label="등록 원장을 읽는 중" />
      : registry.error ? <WidgetBlank why={registry.error} todo="엔진이 뜨면 자동으로 다시 읽습니다. 상태는 화면 위 상태줄에 적힙니다." />
        : rows.length ? <>
          <div className="mk-plan-scroll"><table className="mk-plan-table">
            <thead><tr><th>검색어</th><th className="num">입찰가</th><th className="num">비용</th><th className="num">눌린 횟수</th><th className="num">클릭당 비용</th><th className="num">평균 순위</th><th className="num">문의 귀속</th></tr></thead>
            <tbody>{rows.map((row) => {
              const hit = attribution.get(row.keyword);
              return <tr key={row.keyword}>
                <td><strong>{row.keyword}</strong></td>
                <td className="num">{won(row.bid ?? null)}</td>
                <td className="num">{demo ? '—' : won(row.cost ?? null)}</td>
                <td className="num">{demo ? '—' : fmtNum(num(row.clk))}</td>
                <td className="num">{demo ? '—' : won(num(row.cpc))}</td>
                <td className="num">{demo ? '—' : fmtNum(num(row.avg_rank), 1)}</td>
                <td className="num">{hit ? `${fmtNum(hit.n)}건 · 착수 ${fmtNum(hit.converted)}` : '—'}</td>
              </tr>;
            })}</tbody>
          </table></div>
          {demo && <p className="mk-w-note">비용·성과는 미리보기 값이라 비웠습니다. 「API 설정」에서 검색광고 계정을 연결하면 실측으로 바뀝니다.</p>}
          <p className="mk-w-note">문의 귀속이 「—」인 검색어는 0건이 아니라 문의에 유입 검색어가 적히지 않았다는 뜻입니다.</p>
        </>
          : <WidgetBlank why="광고에 넣어 둔 검색어가 없습니다." todo="「검색광고 → 새로 등록하기」에서 검색어를 골라 넣으면 여기에 쌓입니다." />}
  </Widget>;
}
