// 「검색광고」 탭 — 처음 보는 사람도 한 화면에서 등록하고 관리한다(2026-09-28 대표님 지시).
//
//   등록하기  ① 계정 확인 → ② 한도 → ③ 광고그룹 → ④ 검색어 고르기 → ⑤ 확인하고 넣기
//   관리하기  광고그룹 한눈에(하루 예산·키워드·문구) + 등록 원장(끄기·켜기·입찰가)
//
// 경계 — 이 파일은 고르지도 계산하지도 않는다. 후보·입찰가는 엔진 `adselect`(ad-picks)가,
// 금액 관문은 엔진 `push_bulk`·`adaccount` 가 정한다. 화면은 받은 값을 펴고, 누른 사실을 보낸다.
// 돈이 걸린 버튼(넣기·그룹 만들기·하루 예산)은 전부 확인창을 한 번 더 거친다.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, CircleDot, RefreshCw } from 'lucide-react';
import { requestApi } from './api.js';
import { AdDashboard } from './adDashboard.js';
import { Blank, Btn, Busy, engineRead, engineWrite, Note, page1Label, page1Tone, readable, trackedUrl, UtmLinkDialog, type Page1Verdict, type Tracking } from './marketingChannels.js';

// ── 모양 ────────────────────────────────────────────────────────────
type Budget = { amount: number | null; source: string | null; text: string };
type Group = {
  ours?: boolean; ads_review?: number;
  id: string; name: string; campaign_id: string; campaign: string; status?: string; status_reason?: string; on: boolean;
  budget: Budget; own_budget: { use: boolean; amount: number }; shared_budget: boolean;
  keywords: number; keywords_on: number; room: number; ads: number; ads_ok: number; ads_on: number;
  site: string | null; blocked: string; pc_channel?: string | null; mobile_channel?: string | null;
};
type SiteChannel = { id: string; name: string; site: string | null; status: string; inspect?: string | null; status_reason?: string | null };
type Campaign = { id: string; name: string; type: string; usable: boolean; why: string; on: boolean; budget: { amount: number | null; text: string }; delivery?: string | null; ours?: boolean; groups: Group[] };
type Diag = { customer_id?: string; expected?: string | null; 통과?: boolean; 사유?: string; 캠페인?: string[] };
type Account = {
  connected: boolean; error?: string; diag?: Diag; customer_id?: string; campaigns?: Campaign[]; usable?: string[];
  daily_ceiling?: number; month_ceiling?: number; group_keyword_limit?: number; channels?: SiteChannel[];
  spend_ceiling?: { daily: number; month: number; unlimited_groups: number };
};
type Pick = {
  keyword: string; tier: number; tier_name: string; checked: boolean; recommended: boolean; volume: number | null; hidden: boolean; ads: number;
  intent: string | null; disease: string | null; job: string | null;
  bid: number; estimate: number | null; source: string; capped: boolean; why: string;
  test?: boolean; competitive?: boolean;
  next_bid?: number | null; reference_text?: string; why_in?: string;
};
type EvidenceLevel = { bid: number; n: number; page1: number; rate: number; cpc_min: number | null; cpc_max: number | null; ok: Array<[string, number]>; bad: Array<[string, number]> };
type Evidence = { usable: boolean; levels: EvidenceLevel[]; start?: EvidenceLevel | null; step?: EvidenceLevel | null; days?: number; page?: number; collected?: string | null; why?: string | null };
type Picks = {
  rows: Pick[]; already: Pick[]; excluded: Array<{ keyword: string; gate: string; why: string }>;
  gates: Array<{ id: string; name: string; rule: string; dropped: number }>;
  tiers: Array<{ tier: number; name: string; default: boolean; rule: string; count: number }>;
  total: number; notes?: string[]; evidence?: Evidence;
  bid_rule: { device: string; basis: string; max_bid: number; daily_budget: number; cap: number; floor: number; prices_collected?: string | null; capped: number; unknown: number; unknown_hard?: number; text: string; mode?: string };
};
type Limits = {
  maxDailyBudget: number; maxBid: number; maxMonthCost: number; bidBasis: string; monthlyBudget: number; adLimitsConfirmedAt: string | null;
  adPeriodDays: number; adPeriodStart: string | null; adPeriodBudget: number | null;
};
type LimitValues = { days: number; start: string; total: number; daily: number; bid: number };
const today = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`; };
const addDays = (start: string, days: number) => {
  const date = new Date(`${start}T00:00:00`); if (Number.isNaN(date.getTime())) return '';
  date.setDate(date.getDate() + days - 1);
  return `${date.getMonth() + 1}월 ${date.getDate()}일`;
};
/** 「9월 28일~10월 11일(14일) 총 50,000원」 — 기간 한도를 사람이 읽는 한 줄로. */
const periodText = (limits: Limits | null) => {
  if (!limits?.adPeriodBudget) return null;
  const start = limits.adPeriodStart ?? '';
  const from = start ? `${Number(start.slice(5, 7))}월 ${Number(start.slice(8, 10))}일~${addDays(start, limits.adPeriodDays)}` : '';
  return `${from}${from ? ' ' : ''}(${limits.adPeriodDays}일) 총 ${won(limits.adPeriodBudget)}`;
};
type PlanRow = Pick & { url: string | null; url_ok: boolean };
type BulkPlan = {
  diag?: Diag; group?: { id: string; name: string; budget: Budget; blocked: string; site: string | null };
  rows?: PlanRow[]; skipped?: Array<{ keyword: string; why: string }>; n?: number;
  bids?: { min: number | null; max: number | null }; start_now?: boolean;
  result?: { 요약?: string; 확인수?: number; 검증됨?: boolean; 건너뜀?: Array<{ keyword: string; why: string }>; 실패?: unknown[] };
};
type Ask = { title: string; lines: ReactNode[]; confirm: string; run: () => Promise<void> };

const MONTH_DAYS = 30.4;
/** 비교용 호스트 — `www.`·`m.` 는 뗀다(엔진 `adaccount.host_of` 와 같은 규칙). */
const hostOf = (url: string | null | undefined) => {
  try { return new URL(/^https?:\/\//i.test(String(url ?? '')) ? String(url) : `https://${url}`).hostname.toLowerCase().replace(/^(www|m)\./, ''); }
  catch { return ''; }
};
/**
 * 광고를 누르면 가는 곳이 무엇인가. 네이버는 블로그도 「웹사이트」 비즈채널로 등록받지만,
 * 블로그에는 GA4 같은 분석 스크립트를 넣을 수 없어 UTM 으로 무엇을 보느냐가 달라진다.
 */
const siteKind = (url: string | null | undefined) => {
  const host = hostOf(url);
  if (!host) return '주소 모름';
  if (host === 'blog.naver.com') return '네이버 블로그';
  if (host.endsWith('smartstore.naver.com')) return '네이버 스마트스토어';
  if (host === 'cafe.naver.com') return '네이버 카페';
  if (host.endsWith('modoo.at') || host.endsWith('naver.me')) return '네이버 간편 홈페이지';
  return '웹사이트(홈페이지)';
};
const won = (value: number | null | undefined) => value === null || value === undefined || !Number.isFinite(value) ? '—' : `${Math.round(value).toLocaleString('ko-KR')}원`;
const count = (value: number | null | undefined) => value === null || value === undefined ? '—' : value.toLocaleString('ko-KR');

// ── 작은 부품 ───────────────────────────────────────────────────────
function Step({ no, title, state, summary, children }: { no: number; title: string; state: 'done' | 'todo' | 'blocked' | 'wait'; summary?: ReactNode; children: ReactNode }) {
  const mark = state === 'done' ? <CheckCircle2 aria-hidden /> : state === 'blocked' ? <AlertTriangle aria-hidden /> : <CircleDot aria-hidden />;
  const label = state === 'done' ? '완료' : state === 'blocked' ? '막힘' : state === 'wait' ? '앞 단계 먼저' : '할 일';
  return <section className={`ads-step ads-step-${state}`} aria-labelledby={`ads-step-${no}`}>
    <header>
      <span className="ads-step-no" aria-hidden>{no}</span>
      <div><h3 id={`ads-step-${no}`}>{title}</h3>{summary && <p>{summary}</p>}</div>
      <span className="ads-step-state">{mark}{label}</span>
    </header>
    {state !== 'wait' && <div className="ads-step-body">{children}</div>}
  </section>;
}

/** 진행 중 표시 — 화면 위에 붙어 있어 스크롤해도 보인다. */
const BUSY_TEXT: Record<string, string> = {
  account: '광고계정을 저장하는 중', limits: '한도를 저장하는 중', budget: '하루 예산을 바꾸는 중 — 네이버에 보내고 다시 읽어 확인합니다',
  channel: '홈페이지를 네이버에 등록하는 중', campaign: '캠페인을 만드는 중 — 네이버에 보내고 다시 읽어 확인합니다',
  create: '광고그룹을 만드는 중 — 그룹·문구를 네이버에 보내고 다시 읽어 확인합니다(10초 안팎)',
  plan: '넣기 전 확인 중 — 그룹·검색어·주소를 네이버 계정과 대조합니다', push: '검색어를 넣는 중 — 넣은 뒤 다시 읽어 확인합니다'
};
function Activity({ text }: { text: string }) {
  if (!text) return null;
  return <div className="ads-activity" role="status" aria-live="polite"><RefreshCw className="spin" aria-hidden /><span>{text}</span><i aria-hidden /></div>;
}

function Confirm({ ask, busy, onCancel }: { ask: Ask; busy: boolean; onCancel: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); onCancel(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy, onCancel]);
  return <div className="mkc-dialog-backdrop" role="presentation">
    <div className="mkc-confirm ads-confirm" role="alertdialog" aria-modal="true" aria-label={ask.title}>
      <strong>{ask.title}</strong>
      <ul>{ask.lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
      <div><Btn kind="quiet" disabled={busy} onClick={onCancel}>취소</Btn><Btn disabled={busy} onClick={() => void ask.run()}>{busy ? '보내는 중' : ask.confirm}</Btn></div>
    </div>
  </div>;
}

// ── 페이지 ──────────────────────────────────────────────────────────
export function AdsPage({ onOpenSettings }: { onOpenSettings?: () => void }) {
  // 첫 화면은 「성과 한눈에」 — 지금 무엇이 잘 되는지부터 본다(2026-09-29 대표님).
  const [mode, setMode] = useState<'dash' | 'register' | 'manage'>('dash');
  const [ledgerKey, setLedgerKey] = useState(0);
  return <div className="ads-page">
    <div className="ads-mode" role="tablist" aria-label="검색광고">
      <button type="button" role="tab" aria-selected={mode === 'dash'} className={mode === 'dash' ? 'on' : ''} onClick={() => setMode('dash')}>
        <b>성과 한눈에</b><small>캠페인·그룹·문구·검색어 성과 · 일별 추이 · 잘 되는 것</small></button>
      <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'on' : ''} onClick={() => setMode('register')}>
        <b>새로 등록하기</b><small>계정 확인부터 검색어 넣기까지 다섯 걸음</small></button>
      <button type="button" role="tab" aria-selected={mode === 'manage'} className={mode === 'manage' ? 'on' : ''} onClick={() => setMode('manage')}>
        <b>등록한 광고 관리</b><small>그룹별 검색어 성과 · 끄기·켜기·입찰가·지우기</small></button>
    </div>
    {mode === 'dash' ? <AdDashboard /> : mode === 'register'
      ? <AdSetup onOpenSettings={onOpenSettings} onRegistered={() => setLedgerKey((value) => value + 1)} onManage={() => setMode('manage')} />
      : <div key={ledgerKey}><AccountBoard /></div>}
  </div>;
}

// 마지막으로 읽은 광고 계정. 화면을 나갔다 들어와도 이 값으로 바로 그리고 뒤에서 새로 읽는다 —
// 전에는 들어올 때마다 빈 상태(= 「계정 확인」)로 시작해 매번 확인을 요구하는 것처럼 보였다(2026-09-28 대표님).
// 광고 계정 — 화면 전체가 **하나의 값**을 같이 쓴다(2026-09-28 대표님 «왜 자꾸 계정을 다시 읽냐»).
//   · 10분 안에 읽은 값이 있으면 들어올 때 **아예 다시 묻지 않는다**(탭을 바꾸거나 나갔다 와도).
//   · 다시 읽는 건 「다시 읽기」를 누르거나 앱에서 무언가 바꾼 뒤뿐 — 그때만 진행 막대를 띄운다.
//   · 마지막 값은 앱을 다시 켜도 남는다(localStorage). 읽기 실패로 앞선 값을 지우지 않는다.
const ACCOUNT_KEY = 'chiyu.ads.lastAccount';
const ACCOUNT_FRESH_MS = 10 * 60_000;
type AccountState = { data: Account | null; error: string; loading: boolean; visible: boolean; at: number };
let accountState: AccountState = (() => {
  try {
    const raw = window.localStorage.getItem(ACCOUNT_KEY);
    const saved = raw ? JSON.parse(raw) as { data?: Account; at?: number } | Account : null;
    // 옛 모양(계정만 저장)도 읽는다 — 그때는 시각을 모르니 오래된 값으로 본다.
    if (saved && 'data' in saved && saved.data) return { data: saved.data, error: '', loading: false, visible: false, at: Number(saved.at) || 0 };
    if (saved && 'connected' in saved) return { data: saved as Account, error: '', loading: false, visible: false, at: 0 };
  } catch { /* 없으면 처음부터 읽는다 */ }
  return { data: null, error: '', loading: false, visible: false, at: 0 };
})();
const accountListeners = new Set<() => void>();
let accountInflight = false;
const setAccountState = (patch: Partial<AccountState>) => {
  accountState = { ...accountState, ...patch };
  accountListeners.forEach((listener) => listener());
};
/** `fresh` = 사람이 눌렀거나 쓰기 뒤 — 엔진 캐시도 건너뛰고, 진행 막대를 띄운다. */
function loadAccount(fresh = false) {
  if (accountInflight && !fresh) return;
  accountInflight = true;
  setAccountState({ loading: true, visible: fresh || !accountState.data, error: '' });
  engineRead<Account>('ad-account', fresh ? { fresh: 1 } : undefined)
    .then((data) => {
      const at = Date.now();
      if (data?.connected) {
        try { window.localStorage.setItem(ACCOUNT_KEY, JSON.stringify({ data, at })); } catch { /* 저장 못 해도 화면은 그대로 */ }
      }
      setAccountState({ data, error: '', loading: false, visible: false, at });
    })
    .catch((error: unknown) => setAccountState({ error: readable((error as Error).message, '광고 계정'), loading: false, visible: false }))
    .finally(() => { accountInflight = false; });
}

/** 그룹별 검색어 표 — 10분 기억. 앱에서 검색어를 바꾸면 그 표를 곧바로 다시 읽는다. */
const keywordCache = new Map<string, { at: number; payload: GroupKeywordsPayload }>();
const isFreshKeywords = (id: string) => { const got = keywordCache.get(id); return Boolean(got && Date.now() - got.at < ACCOUNT_FRESH_MS); };

function useAccount() {
  const [, rerender] = useState(0);
  useEffect(() => {
    const listener = () => rerender((n) => n + 1);
    accountListeners.add(listener);
    if (!accountState.data || Date.now() - accountState.at > ACCOUNT_FRESH_MS) loadAccount(false);
    return () => { accountListeners.delete(listener); };
  }, []);
  return { ...accountState, reload: loadAccount };
}

function useLimits() {
  const [limits, setLimits] = useState<Limits | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    requestApi<Limits>('marketingLimits').then((data) => { setLimits(data); setError(''); })
      .catch((reason: unknown) => setError((reason as Error).message));
  }, []);
  useEffect(() => { load(); }, [load]);
  return { limits, error, reload: load };
}

// ── 등록하기 ────────────────────────────────────────────────────────
function AdSetup({ onOpenSettings, onRegistered, onManage }: { onOpenSettings?: (() => void) | undefined; onRegistered: () => void; onManage: () => void }) {
  const account = useAccount();
  const { limits, error: limitsError, reload: reloadLimits } = useLimits();
  const [tracking, setTracking] = useState<Tracking | null>(null);
  const [trackingError, setTrackingError] = useState('');
  useEffect(() => {
    requestApi<Tracking>('marketingTracking').then(setTracking).catch((reason: unknown) => setTrackingError((reason as Error).message));
  }, []);

  const [groupId, setGroupId] = useState('');
  const [device, setDevice] = useState<'모바일' | 'PC'>('모바일');
  const [picks, setPicks] = useState<Picks | null>(null);
  const [picksError, setPicksError] = useState('');
  const [picksLoading, setPicksLoading] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [startNow, setStartNow] = useState(false);
  const [plan, setPlan] = useState<BulkPlan | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState<{ tone: 'info' | 'warning' | 'danger' | 'success'; title: string; text: string } | null>(null);

  const campaigns = useMemo(() => account.data?.campaigns ?? [], [account.data]);
  const siteGroups = useMemo(() => campaigns.filter((campaign) => campaign.usable).flatMap((campaign) => campaign.groups), [campaigns]);
  const group = siteGroups.find((item) => item.id === groupId) ?? null;
  const confirmed = Boolean(account.data?.diag?.통과);
  const autoConfirmed = useRef(false);
  useEffect(() => {
    const diag = account.data?.diag;
    const id = diag?.customer_id ?? account.data?.customer_id ?? '';
    if (autoConfirmed.current || !account.data?.connected || !diag || diag.통과 || diag.expected || !id) return;
    if (!window.chiyu?.saveMarketingSettings) return;
    autoConfirmed.current = true;
    void window.chiyu.saveMarketingSettings({ CHIYU_AD_CUSTOMER_ID: id }).then((saved) => {
      if (!saved.ok) { autoConfirmed.current = false; return; }
      setMessage({ tone: 'success', title: '광고계정을 기억했습니다', text: `API 설정의 키가 가리키는 ${id} 계정을 사무소 계정으로 저장했습니다. 다시 묻지 않습니다 — 나중에 다른 계정 키로 바뀌면 그때만 막습니다.` });
      window.setTimeout(() => account.reload(true), 15_000);
    });
  }, [account]);
  // 한도는 사무소가 이 화면에서 직접 넣고 저장해야 확정된다. 확정 전에는 ③~⑤를 열지 않는다(엔진도 막는다).
  const limitsSet = Boolean(limits?.adLimitsConfirmedAt);
  const ready = confirmed && limitsSet && Boolean(group) && !group?.blocked;

  // 고른 그룹이 막혀 있거나 사라지면 선택을 푼다 — 막힌 그룹에 넣는 버튼이 살아 있으면 안 된다.
  // 방금 만든 그룹은 계정을 새로 읽기 전 목록에 없다 — 읽는 동안에는 풀지 않는다(전에는 만들자마자 선택이 풀렸다).
  useEffect(() => { if (groupId && account.data && !account.loading && !siteGroups.some((item) => item.id === groupId)) setGroupId(''); }, [account.data, account.loading, groupId, siteGroups]);

  // 입찰 한도는 넣을 그룹의 하루 예산에 달렸다(하루 예산의 절반). 그룹이 바뀌면 후보를 다시 받는다.
  const daily = group?.budget.amount ?? limits?.maxDailyBudget ?? 0;
  const loadPicks = useCallback(() => {
    setPicksLoading(true); setPicksError('');
    engineRead<Picks>('ad-picks', { device, ...(daily ? { daily } : {}) })
      .then((data) => {
        setPicks(data);
        // 반자동 — 엔진은 아무것도 미리 체크하지 않는다. 다시 받아도 사람이 고른 것은 남기고, 후보에서 빠진 말만 뺀다.
        const alive = new Set(data.rows.map((row) => row.keyword));
        setChecked((current) => new Set([...current].filter((keyword) => alive.has(keyword))));
        setPlan(null);
      })
      .catch((error: unknown) => setPicksError(readable((error as Error).message, '검색어 후보')))
      .finally(() => setPicksLoading(false));
  }, [device, daily]);
  useEffect(() => { if (limits) loadPicks(); }, [limits, loadPicks]);

  const run = async (label: string, work: () => Promise<void>) => {
    setBusy(label); setMessage(null);
    try { await work(); }
    catch (error) { setMessage({ tone: 'danger', title: '멈췄습니다', text: readable((error as Error).message, '요청') }); }
    finally { setBusy(''); setAsk(null); }
  };

  // ① 계정 확인 — 치유 광고계정 확인 ID 에 지금 연결된 계정 번호를 넣는다(엔진이 다시 뜬다).
  const confirmAccount = (id: string) => setAsk({
    title: `${id} 계정을 사무소 광고계정으로 확인할까요?`,
    lines: [<>이 계정의 캠페인 — {(account.data?.diag?.캠페인 ?? []).join(' · ') || '없음'}</>,
      '확인하면 이 계정에만 등록할 수 있습니다. 다른 계정 키로 바뀌면 앱이 등록을 막습니다.',
      '확인 뒤 마케팅 엔진이 잠깐 다시 뜹니다(10~30초).'],
    confirm: '네, 사무소 계정입니다',
    run: () => run('account', async () => {
      if (!window.chiyu?.saveMarketingSettings) throw new Error('Windows 앱에서만 저장할 수 있습니다.');
      const saved = await window.chiyu.saveMarketingSettings({ CHIYU_AD_CUSTOMER_ID: id });
      if (!saved.ok) throw new Error(saved.error ?? '저장하지 못했습니다.');
      setMessage({ tone: 'success', title: '계정을 확인했습니다', text: `${id} 계정에만 등록합니다.` });
      account.reload(true);
    })
  });

  // ② 한도
  const saveLimits = ({ days, start, total, daily, bid }: LimitValues) => {
    // 기간 한도를 한 달 기준(월 최대비용)으로도 옮겨 적는다 — 엔진의 한 달 검사와 같은 비율(총 한도 × 30.4 ÷ 기간).
    const month = Math.ceil(total * MONTH_DAYS / days / 10) * 10;
    // 금고 규칙상 「월 마케팅 예산」은 월 최대비용보다 클 수 없다. 더 크면 함께 낮추고, 그 사실을 알린다.
    const lowered = limits && limits.monthlyBudget > month ? limits.monthlyBudget : null;
    const body = { maxDailyBudget: daily, maxBid: bid, maxMonthCost: month, adPeriodDays: days, adPeriodStart: start, adPeriodBudget: total,
      ...(lowered !== null ? { monthlyBudget: month } : {}), confirmAdLimits: true, reason: `검색광고 등록 화면에서 사무소가 정함 — ${days}일 총 ${total}원` };
    if (![daily, bid, total, days].every((amount) => Number.isFinite(amount) && amount > 0)) {
      setMessage({ tone: 'warning', title: '한도를 모두 넣어 주세요', text: '기간·기간 총 한도·하루 최대·클릭 한 번 최대를 숫자로 넣어야 저장됩니다.' });
      return;
    }
    void run('limits', async () => {
      await requestApi('saveMarketingLimits', { body });
      reloadLimits();
      setMessage({ tone: 'success', title: '한도를 저장했습니다', text: '마케팅 엔진이 새 한도로 다시 떴습니다. 아래 입찰가도 새 한도로 다시 계산합니다.'
        + (lowered !== null ? ` 「월 마케팅 예산」(${won(lowered)})이 한 달 최대보다 커서 ${won(month)}으로 함께 맞췄습니다 — 「설정 → 마케팅 기준값」에서 볼 수 있습니다.` : '') });
      account.reload(true);
    });
  };

  // ③ 광고그룹 — 하루 예산 켜기·맞추기, 새로 만들기
  const askBudget = (target: Group, amount: number) => setAsk({
    title: `「${target.name}」 하루 예산을 ${won(amount)}으로 할까요?`,
    lines: [`지금: ${target.budget.text}`, `바꾼 뒤: 하루 최대 ${won(amount)} — 한 달 내내 다 써도 약 ${won(amount * MONTH_DAYS)}`,
      '네이버는 하루 예산을 다 쓰면 그날 이 그룹 광고를 멈춥니다.'],
    confirm: '하루 예산 저장',
    run: () => run('budget', async () => {
      const result = await engineWrite<{ 요약?: string; 검증됨?: boolean }>('ads/group/budget', { adgroup: target.id, daily: amount, confirm: true });
      setMessage({ tone: result.검증됨 ? 'success' : 'warning', title: '하루 예산', text: result.요약 ?? '보냈습니다.' });
      account.reload(true);
    })
  });
  const createChannel = (site: string, name: string, siteName: string) => setAsk({
    title: `「${site}」를 광고 사이트로 등록할까요?`,
    lines: ['네이버 광고계정에 웹사이트 비즈채널로 등록하고 검수를 요청합니다. 돈은 나가지 않습니다.',
      '검수를 통과하면 「새 광고그룹 만들기」 → 「광고를 누르면 가는 곳」에서 고를 수 있습니다. 기존 블로그 채널·그룹은 그대로입니다.',
      '검색어별 UTM 이 이 사이트로 붙게 「API 설정 → 랜딩 URL」도 이 사이트 주소로 맞춰 두세요.'],
    confirm: '등록',
    run: () => run('channel', async () => {
      const result = await engineWrite<{ 요약?: string; 검증됨?: boolean }>('ads/channel/create', { site, name, site_name: siteName, confirm: true });
      setMessage({ tone: result.검증됨 ? 'success' : 'warning', title: '홈페이지', text: result.요약 ?? '등록을 보냈습니다.' });
      account.reload(true);
    })
  });
  const createCampaign = (name: string, amount: number) => setAsk({
    title: `「${name}」 캠페인을 만들까요?`,
    lines: [`하루 최대 ${won(amount)} · 균등 소진(하루 동안 나눠 씀) — 이 캠페인 안의 그룹들이 이 돈을 나눠 씁니다`,
      '기존 노무사 캠페인·그룹은 건드리지 않습니다. 만든 뒤 「새 광고그룹 만들기」에서 이 캠페인을 고르세요.',
      '캠페인만으로는 돈이 나가지 않습니다(그룹·문구·검색어가 있어야 광고가 나갑니다).'],
    confirm: '캠페인 만들기',
    run: () => run('campaign', async () => {
      const result = await engineWrite<{ 요약?: string; 검증됨?: boolean }>('ads/campaign/create', { name, daily: amount, confirm: true });
      setMessage({ tone: result.검증됨 ? 'success' : 'warning', title: '캠페인', text: result.요약 ?? '만들었습니다.' });
      account.reload(true);
    })
  });
  const createGroup = ({ name, campaign, amount, copyFrom, channel, ads }: NewGroupValues) => {
    const source = siteGroups.find((item) => item.id === copyFrom);
    const site = (account.data?.channels ?? []).find((item) => item.id === channel);
    setAsk({
      title: `「${name}」 광고그룹을 만들까요?`,
      lines: [campaign ? `캠페인: ${campaigns.find((item) => item.id === campaign)?.name ?? campaign}` : `새 파워링크 캠페인 「${name} 캠페인」도 함께 만듭니다(하루 ${won(amount)} · 균등 소진)`,
        `하루 최대 ${won(amount)} — 한 달 내내 다 써도 약 ${won(amount * MONTH_DAYS)}`,
        site ? `광고를 누르면 가는 곳: ${site.site ?? site.name} (${siteKind(site.site)})` : '광고를 누르면 가는 곳: 문구를 가져오는 그룹과 같은 사이트',
        urlPattern ? `검색어별 주소(UTM): ${urlPattern}` : '검색어별 주소(UTM): 랜딩 URL 이 없어 사이트 주소로만 연결됩니다',
        ads.length ? `광고 문구: 새로 씁니다 — 「${ads[0]?.title}」 / ${ads[0]?.description}(네이버 검수 뒤 노출)`
          : source ? `광고 문구: 「${source.name}」에서 검수 통과한 문구 ${source.ads_ok}개를 복사합니다(네이버가 다시 검수합니다)` : '⚠️ 광고 문구가 없습니다 — 「등록한 광고 관리」에서 문구를 써야 광고가 나갑니다',
        '만든 그룹에는 아직 검색어가 없어 돈이 나가지 않습니다.'],
      confirm: '광고그룹 만들기',
      run: () => run('create', async () => {
        const result = await engineWrite<{ 요약?: string; adgroup?: string; 검증됨?: boolean }>('ads/group/create', {
          name, daily: amount, campaign: campaign || null, copy_from: ads.length ? null : copyFrom || null, channel: channel || null, ads, confirm: true });
        setMessage({ tone: result.검증됨 ? 'success' : 'warning', title: '광고그룹', text: result.요약 ?? '만들었습니다.' });
        if (result.adgroup) setGroupId(result.adgroup);
        account.reload(true);
      })
    });
  };

  // ④ 검색어 고르기
  const keywordOf = (row: Pick) => row.keyword;
  const toggle = (keyword: string) => { setPlan(null); setChecked((current) => { const next = new Set(current); if (next.has(keyword)) next.delete(keyword); else next.add(keyword); return next; }); };
  const setTier = (tier: number, on: boolean) => {
    setPlan(null);
    setChecked((current) => { const next = new Set(current); for (const row of picks?.rows ?? []) if (row.tier === tier) { if (on) next.add(row.keyword); else next.delete(row.keyword); } return next; });
  };
  const shown = useMemo(() => {
    const needle = filter.replace(/\s/g, '');
    return (picks?.rows ?? []).filter((row) => !needle || row.keyword.replace(/\s/g, '').includes(needle));
  }, [picks, filter]);
  const chosen = useMemo(() => (picks?.rows ?? []).filter((row) => checked.has(row.keyword)), [picks, checked]);
  const urlOf = useCallback((keyword: string) => trackedUrl(tracking, keyword), [tracking]);
  const urlPattern = tracking?.landingUrl ? trackedUrl(tracking, 'KEYWORD').replace('KEYWORD', '{검색어}') : '';

  // ⑤ 확인하고 넣기
  const body = (confirm: boolean) => ({
    adgroup: groupId, device, start_now: startNow, confirm,
    keywords: chosen.map(keywordOf),
    links: Object.fromEntries(chosen.map((row) => [row.keyword, urlOf(row.keyword)]).filter(([, url]) => Boolean(url)))
  });
  const preview = () => run('plan', async () => { setPlan(await engineWrite<BulkPlan>('ads/bulk/plan', body(false))); });
  const badUrls = (plan?.rows ?? []).filter((row) => !row.url_ok);
  const askPush = () => {
    if (!plan || !group) return;
    const 하루 = plan.group?.budget.amount ?? group.budget.amount;
    setAsk({
      title: `검색어 ${count(plan.n ?? 0)}개를 「${plan.group?.name ?? group.name}」에 넣을까요?`,
      lines: [`입찰가 ${won(plan.bids?.min)} ~ ${won(plan.bids?.max)} — 클릭 한 번에 이 값보다 많이 내지 않습니다`,
        `이 그룹 하루 최대 ${won(하루)} — 네이버가 여기서 멈춥니다. 한 달 내내 다 써도 약 ${won((하루 ?? 0) * MONTH_DAYS)}`,
        startNow ? '넣자마자 켭니다 — 네이버 검수가 끝나는 대로 광고가 나갑니다' : '꺼진 채로 넣습니다 — 「등록한 광고 관리」에서 켜야 광고가 나갑니다',
        urlPattern ? `주소: ${urlPattern}` : '주소: 광고그룹 사이트 주소(검색어별 추적 없이)'],
      confirm: `${count(plan.n ?? 0)}개 넣기`,
      run: () => run('push', async () => {
        const result = await engineWrite<BulkPlan>('ads/bulk/push', body(true));
        setPlan(result);
        setMessage({ tone: result.result?.검증됨 ? 'success' : 'warning', title: '광고에 넣었습니다', text: result.result?.요약 ?? '보냈습니다.' });
        onRegistered();
        account.reload(true);
        loadPicks();
      })
    });
  };

  // ── 단계 상태 ──
  const s1: 'done' | 'todo' | 'blocked' = !account.data ? (account.error ? 'blocked' : 'todo') : !account.data.connected ? 'blocked' : confirmed ? 'done' : 'todo';
  const s2 = limitsSet ? 'done' as const : limitsError ? 'blocked' as const : 'todo' as const;
  const s3 = !confirmed || !limitsSet ? 'wait' as const : group && !group.blocked ? 'done' as const : 'todo' as const;
  // 🔴 2026-09-28 — 목록은 늘 편다. 앞 단계가 안 끝났다고 ④를 가리면 「일괄 등록이 안 된다」로 보인다
  //    (대표님이 그렇게 겪었다). 대신 ⑤에 «넣으려면 남은 것»을 적는다.
  const s4 = chosen.length ? 'done' as const : 'todo' as const;
  const missing = [
    !confirmed && '① 계정 확인',
    !limitsSet && '② 한도 정하기',
    !group && '③ 넣을 광고그룹 고르기',
    group?.blocked && `③ 고른 그룹이 막혀 있음 — ${group.blocked}`,
    !chosen.length && '④ 넣을 검색어 체크'
  ].filter((item): item is string => Boolean(item));
  const s5 = missing.length ? 'todo' as const : plan?.result ? 'done' as const : 'todo' as const;
  const diag = account.data?.diag;
  const accountId = diag?.customer_id ?? account.data?.customer_id ?? '';

  const activity = busy ? BUSY_TEXT[busy] ?? '네이버에 보내는 중'
    : account.visible ? (account.data ? '네이버에서 광고 계정을 새로 확인하는 중 — 아래는 조금 전 값입니다' : '네이버에서 광고 계정을 읽는 중')
      : picksLoading ? '검색어 후보를 고르는 중' : '';
  return <div className="ads-setup">
    <Activity text={activity} />
    {message && <Note tone={message.tone} title={message.title}>{message.text}</Note>}

    <Step no={1} title="계정 확인 — 이 광고계정이 사무소 것이 맞나요?" state={s1}
      summary={confirmed ? <>사무소 광고계정 <b>{accountId}</b> 확인됨 · 이 계정에만 등록합니다</> : '돈이 나갈 계정을 한 번 확인해 두면, 다른 계정 키로 바뀌었을 때 앱이 등록을 막습니다.'}>
      {account.loading && !account.data && <Busy label="네이버 광고 계정을 읽는 중" />}
      {account.error && <Blank title="광고 계정을 읽지 못했습니다" why={account.error} todo="마케팅 엔진이 뜨는 중이면 잠시 뒤 「다시 읽기」를 누르세요." />}
      {account.data && !account.data.connected && <div className="ads-row">
        <Note tone="danger" title="네이버 검색광고에 연결되지 않았습니다">{account.data.error ?? '키를 확인해 주세요.'}</Note>
        {onOpenSettings && <Btn kind="secondary" onClick={onOpenSettings}>API 설정 열기</Btn>}
      </div>}
      {account.data?.connected && diag && !confirmed && <div className="ads-account">
        <dl className="mkc-dl">
          <div><dt>연결된 계정</dt><dd><b>{accountId}</b></dd></div>
          <div><dt>이 계정의 캠페인</dt><dd>{(diag.캠페인 ?? []).join(' · ') || '없음'}</dd></div>
          {diag.expected && <div><dt>전에 확인한 계정</dt><dd>{diag.expected} — 지금 키와 다릅니다</dd></div>}
        </dl>
        <p className="mkc-say">캠페인 이름이 사무소 것이 맞으면 아래 버튼을 누르세요. 모르는 이름이면 누르지 말고 키를 다시 확인하세요.</p>
        <Btn disabled={busy === 'account' || !accountId} onClick={() => confirmAccount(accountId)}>네, 이 계정이 사무소 광고계정입니다</Btn>
      </div>}
      <div className="ads-row ads-row-end"><Btn kind="quiet" disabled={account.visible} onClick={() => account.reload(true)}><RefreshCw className={account.visible ? 'spin' : ''} />다시 읽기</Btn></div>
    </Step>

    <Step no={2} title="한도 — 얼마까지 쓸까요?" state={s2}
      summary={!limits ? '한도를 읽는 중입니다.' : limitsSet
        ? <>{periodText(limits) ? <><b>{periodText(limits)}</b> · </> : null}하루 최대 <b>{won(limits.maxDailyBudget)}</b> · 클릭 한 번 최대 <b>{won(limits.maxBid)}</b></>
        : '아직 정하지 않았습니다 — 기간·총 한도·하루 최대·클릭 한 번 최대를 직접 넣고 저장하기 전에는 아무것도 넣거나 만들지 않습니다.'}>
      <div className="ads-explain">
        <strong>돈은 이렇게 막힙니다</strong>
        <ol>
          <li><b>하루 최대</b> — 광고그룹 하루 예산입니다. 네이버는 이 돈을 다 쓰면 그날 광고를 멈춥니다. 앱은 이보다 큰 하루 예산의 그룹에는 넣지 않습니다.</li>
          <li><b>클릭 한 번 최대</b> — 입찰가 상한입니다. 네이버는 입찰가보다 많이 받지 않습니다. 비싼 검색어도 빼지 않고 이 값까지만 겁니다(하루 최대의 절반도 넘지 않게).</li>
          <li><b>기간 총 한도</b> — 광고를 돌릴 기간(예: 2주 = 14일)과 그 기간에 쓸 돈입니다. 하루 최대로 기간 내내 다 써도 이 안이어야 합니다.</li>
        </ol>
        <p>그래서 <b>검색어를 몇 개 넣든</b> 하루에 나가는 돈은 하루 최대를 넘지 않습니다. 검색어는 <b>눌려야</b> 돈이 나갑니다.</p>
      </div>
      {limitsError && <Note tone="danger" title="한도를 읽지 못했습니다">{limitsError}</Note>}
      {limits && <LimitsForm key={limits.adLimitsConfirmedAt ?? 'unset'} limits={limits} busy={busy === 'limits'} onSubmit={saveLimits} />}
    </Step>

    <Step no={3} title="광고그룹 — 어디에 넣을까요?" state={s3}
      summary={group ? <>「{group.name}」 · {group.budget.text} · 검색어 {count(group.keywords)}개</> : '검색어는 광고그룹에 들어갑니다. 하루 예산이 켜진 파워링크 그룹만 고를 수 있습니다.'}>
      <div className="ads-groups" role="radiogroup" aria-label="광고그룹">
        {siteGroups.map((item) => <GroupCard key={item.id} group={item} picked={item.id === groupId} limits={limits}
          busy={busy === 'budget'} onPick={() => { setGroupId(item.id); setPlan(null); }} onBudget={(amount) => askBudget(item, amount)} />)}
        {!siteGroups.length && account.data?.connected && <Blank title="파워링크 광고그룹이 없습니다" why="이 계정에 파워링크(웹사이트) 광고그룹이 하나도 없습니다." todo="아래 「새 광고그룹 만들기」로 바로 만들 수 있습니다." />}
      </div>
      {campaigns.some((campaign) => !campaign.usable) && <p className="mkc-foot">이 도구가 다루지 않는 캠페인 — {campaigns.filter((campaign) => !campaign.usable).map((campaign) => `${campaign.name}(${campaign.type})`).join(' · ')}. 파워링크만 다룹니다.</p>}
      <details className="ads-new-group">
        <summary>＋ 홈페이지(웹사이트) 등록 — 광고를 누르면 블로그 말고 홈페이지로</summary>
        {account.data && <SiteChannelForm channels={account.data.channels ?? []} landing={String(tracking?.landingUrl ?? '')} confirmed={confirmed} busy={busy === 'channel'} onSubmit={createChannel} />}
      </details>
      <details className="ads-new-group">
        <summary>＋ 새 캠페인 만들기(우리 캠페인)</summary>
        {account.data && <NewCampaignForm limits={limits} confirmed={confirmed} busy={busy === 'campaign'} onSubmit={createCampaign} />}
      </details>
      <details className="ads-new-group">
        <summary>＋ 새 광고그룹 만들기</summary>
        {account.data && <NewGroupForm campaigns={campaigns} groups={siteGroups} channels={account.data.channels ?? []} limits={limits}
          tracking={tracking} urlPattern={urlPattern} confirmed={confirmed} busy={busy === 'create'} onOpenSettings={onOpenSettings} onSubmit={createGroup} />}
      </details>
    </Step>

    <Step no={4} title="검색어 고르기 — 무엇을 넣을까요?" state={s4}
      summary={picks ? <>후보 <b>{count(picks.rows.length)}</b>개 중 <b>{count(chosen.length)}</b>개 선택 · 입찰 한도 {won(picks.bid_rule.cap)}</> : '수집한 검색어를 같은 기준으로 골라 둡니다.'}>
      <PickRules picks={picks} />
      <div className="mkc-toolbar ads-pick-tools">
        <span className="segmented" role="tablist" aria-label="입찰가 기준 기기">{(['모바일', 'PC'] as const).map((value) =>
          <button key={value} type="button" role="tab" aria-selected={device === value} className={device === value ? 'active' : ''} onClick={() => setDevice(value)}>{value} 기준</button>)}</span>
        <input type="search" aria-label="검색어 찾기" placeholder="검색어 찾기" value={filter} onChange={(event) => setFilter(event.target.value)} />
        <span className="ads-url-pattern">주소 {urlPattern
          ? <code className="mkc-url">{urlPattern}</code>
          : <em>{trackingError || '랜딩 URL 이 없어 검색어별 추적(utm) 없이 들어갑니다'}{onOpenSettings && <> · <button type="button" className="mk-w-link" onClick={onOpenSettings}>API 설정 → 랜딩 URL 과 UTM</button></>}</em>}</span>
      </div>
      {picksLoading && !picks && <Busy label="검색어 후보를 고르는 중" />}
      {picksError && <Blank title="검색어 후보를 받지 못했습니다" why={picksError} todo="키워드 수집이 한 번 돌아야 후보가 생깁니다." />}
      {(picks?.notes ?? []).map((note) => <p key={note} className="mkc-foot">{note}</p>)}
      {picks && <div className="ads-pick-bulk">
        <p><b>직접 보고 체크하세요.</b> 처음에는 아무것도 체크돼 있지 않습니다. 「추천」은 1~3순위에 붙인 표시일 뿐이고, 체크한 것만 ⑤에서 한꺼번에 넣습니다.</p>
        <div className="ads-row">
          <Btn kind="secondary" onClick={() => { setPlan(null); setChecked(new Set((picks.rows).filter((row) => row.recommended).map((row) => row.keyword))); }}>
            추천(1~3순위) {count(picks.rows.filter((row) => row.recommended).length)}개 전부 체크</Btn>
          <Btn kind="quiet" disabled={!checked.size} onClick={() => { setPlan(null); setChecked(new Set()); }}>모두 해제</Btn>
          <span className="ads-picked">지금 <b>{count(chosen.length)}</b>개 체크</span>
        </div>
      </div>}
      {picks && picks.tiers.map((tier) => {
        const rows = shown.filter((row) => row.tier === tier.tier);
        if (!rows.length) return null;
        const on = rows.filter((row) => checked.has(row.keyword)).length;
        return <section key={tier.tier} className="ads-tier">
          <header>
            <label className="ads-tier-all"><input type="checkbox" checked={on === rows.length} ref={(node) => { if (node) node.indeterminate = on > 0 && on < rows.length; }}
              onChange={(event) => setTier(tier.tier, event.target.checked)} />
              <b>{tier.tier}순위 · {tier.name}</b></label>
            {tier.default ? <span className="ads-badge rec">추천</span> : <span className="ads-badge">추천 안 함</span>}
            <span>{count(on)} / {count(rows.length)}개 체크</span>
            <small>{tier.rule}</small>
          </header>
          <div className="table-scroll"><table className="dense mkc-table ads-pick-table">
            <thead><tr><th><span className="sr-only">고르기</span></th><th>검색어 · 왜 후보인가</th><th className="num">월 검색</th><th className="num">광고주</th><th className="num">추천 입찰가</th><th>가격 근거</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.keyword} className={checked.has(row.keyword) ? 'on' : ''}>
              <td><input type="checkbox" aria-label={`${row.keyword} 고르기`} checked={checked.has(row.keyword)} onChange={() => toggle(row.keyword)} /></td>
              <td><strong>{row.keyword}</strong>{(row.disease || row.job) && <small className="ads-tags">{[row.disease, row.job].filter(Boolean).join(' · ')}</small>}
                {row.why_in && <small className="ads-why-in">{row.why_in}</small>}</td>
              <td className="num">{row.hidden ? <span className="unknown">10회 미만</span> : count(row.volume)}</td>
              <td className="num">{count(row.ads)}</td>
              <td className="num"><b>{won(row.bid)}</b>{row.next_bid ? <small className="ads-tags">안 뜨면 {won(row.next_bid)}</small> : null}</td>
              <td className="ads-bid-why">{row.source === '이 계정 실측'
                ? <><span className="ads-badge rec">이 계정 실측 근거</span>{row.capped && <span className="ads-badge warn">한도까지</span>}
                  <small>위 「가격 근거」 표의 {won(row.bid)} 줄{row.next_bid ? ` · 2주 뒤 안 뜨면 ${won(row.next_bid)}` : ''}</small>
                  {row.reference_text && <small className="ads-ref">{row.reference_text}</small>}</>
                : <>{row.capped ? <span className="ads-badge warn">한도까지</span> : row.source === '모름'
                  ? <>{<span className="ads-badge">값 모름 · 최저가 시험</span>}{row.competitive && <span className="ads-badge warn">경쟁 신호 있음</span>}</> : null}<small>{row.why}</small></>}</td>
            </tr>)}</tbody>
          </table></div>
        </section>;
      })}
      {picks && <PickLeftovers picks={picks} />}
    </Step>

    <Step no={5} title="확인하고 넣기" state={s5}
      summary={group && chosen.length ? <>「{group.name}」에 {count(chosen.length)}개 · 이 그룹 하루 최대 {won(group.budget.amount)}</> : '앞 단계를 마치면 여기서 넣습니다.'}>
      {group && <dl className="mkc-dl ads-summary">
        <div><dt>넣을 곳</dt><dd>「{group.name}」 ({group.campaign}) · 지금 검색어 {count(group.keywords)}개 · 더 넣을 수 있는 수 {count(group.room)}개</dd></div>
        <div><dt>넣을 검색어</dt><dd>{count(chosen.length)}개 — {(picks?.tiers ?? []).map((tier) => `${tier.tier}순위 ${chosen.filter((row) => row.tier === tier.tier).length}`).join(' · ')}</dd></div>
        <div><dt>하루에 나갈 수 있는 돈</dt><dd><b>최대 {won(group.budget.amount)}</b> ({group.budget.source}) — 한 달 내내 다 써도 약 {won((group.budget.amount ?? 0) * MONTH_DAYS)}</dd></div>
        <div><dt>광고 문구</dt><dd>{copyText(group)}</dd></div>
        <div><dt>주소</dt><dd>{urlPattern ? <code className="mkc-url">{urlPattern}</code> : '광고그룹 사이트 주소(검색어별 추적 없이)'}</dd></div>
      </dl>}
      {missing.length > 0 && <div className="ads-missing"><strong>넣으려면 남은 것</strong><ul>{missing.map((item) => <li key={item}>{item}</li>)}</ul></div>}
      <label className="ads-start-now"><input type="checkbox" checked={startNow} onChange={(event) => { setStartNow(event.target.checked); setPlan(null); }} />
        <span><b>넣자마자 켜기</b><small>끄면(기본) 꺼진 채로 넣고, 「등록한 광고 관리」에서 골라 켭니다.</small></span></label>
      <div className="ads-row">
        <Btn kind="secondary" disabled={!ready || !chosen.length || busy === 'plan'} onClick={() => void preview()}>{busy === 'plan' ? '확인하는 중' : '넣기 전 확인'}</Btn>
        {plan && !plan.result && <Btn disabled={!plan.n || badUrls.length > 0 || busy === 'push' || !plan.diag?.통과 || Boolean(plan.group?.blocked)} onClick={askPush}>{count(plan.n ?? 0)}개 넣기</Btn>}
        {plan?.result && <Btn kind="secondary" onClick={onManage}>등록한 광고 관리로</Btn>}
      </div>
      {plan && !plan.result && <div className="ads-plan">
        <p>서버가 같은 기준으로 다시 확인했습니다 — 넣을 수 있는 것 <b>{count(plan.n ?? 0)}</b>개 · 입찰가 {won(plan.bids?.min)} ~ {won(plan.bids?.max)}</p>
        {plan.group?.blocked && <Note tone="danger" title="이 그룹에는 넣을 수 없습니다">{plan.group.blocked}</Note>}
        {plan.diag && !plan.diag.통과 && <Note tone="danger" title="계정 확인이 필요합니다">{plan.diag.사유 ?? ''}</Note>}
        {badUrls.length > 0 && <Note tone="danger" title={`주소가 광고그룹 사이트(${plan.group?.site ?? '?'})와 다릅니다`}>네이버는 등록한 사이트 안의 주소만 받습니다. 「API 설정 → 랜딩 URL」을 그 사이트 주소로 맞춰 주세요. 예: {badUrls[0]?.url}</Note>}
        {(plan.skipped ?? []).length > 0 && <details><summary>넣지 않는 {count(plan.skipped?.length ?? 0)}개와 이유</summary>
          <ul className="mkc-reasons">{(plan.skipped ?? []).slice(0, 50).map((row) => <li key={row.keyword}>{row.keyword} — {row.why}</li>)}</ul></details>}
      </div>}
      {plan?.result && <Note tone={plan.result.검증됨 ? 'success' : 'warning'} title="결과">{plan.result.요약 ?? ''}</Note>}
    </Step>

    {ask && <Confirm ask={ask} busy={Boolean(busy)} onCancel={() => setAsk(null)} />}
  </div>;
}

type NewGroupValues = { name: string; campaign: string; amount: number; copyFrom: string; channel: string; ads: Array<{ title: string; description: string }> };

/**
 * 새 광고그룹 — 이름·캠페인·하루 예산·광고 문구·**광고를 누르면 가는 곳**·검색어별 UTM 주소를 한 번에 보고 만든다.
 *
 * 🔴 선택칸은 제어형이다(2026-09-28). 비제어(`defaultValue`)로 두었더니 계정 정보가 늦게 들어오면
 *    「광고 문구 가져올 그룹」이 「가져오지 않음」으로 굳었다 — 대표님 화면에서 그렇게 보였다.
 *    목록이 바뀌면 비어 있는 칸만 첫 후보로 채운다(사람이 고른 값은 건드리지 않는다).
 */
function NewGroupForm({ campaigns, groups, channels, limits, tracking, urlPattern, confirmed, busy, onOpenSettings, onSubmit }: {
  campaigns: Campaign[]; groups: Group[]; channels: SiteChannel[]; limits: Limits | null; tracking: Tracking | null; urlPattern: string;
  confirmed: boolean; busy: boolean; onOpenSettings?: (() => void) | undefined; onSubmit: (values: NewGroupValues) => void;
}) {
  const usable = campaigns.filter((campaign) => campaign.usable);
  const withAds = groups.filter((item) => item.ads_ok > 0);
  const okSites = channels.filter(channelPickable);
  const landingSite = okSites.find((item) => tracking?.landingUrl && hostOf(item.site ?? '') === hostOf(tracking.landingUrl));
  const [name, setName] = useState('치유_앱등록');
  const [campaign, setCampaign] = useState(usable[0]?.id ?? '');
  const [daily, setDaily] = useState(String(limits?.maxDailyBudget ?? ''));
  // 사람이 손대지 않은 하루 예산은 한도를 따라간다 — 한도를 7,140원으로 바꿨는데 옛 기본값 10,000원이
  // 남아 있던 일이 있었다(2026-09-28 대표님 화면). 엔진이 거부할 값을 칸에 남겨 두지 않는다.
  const [dailyTouched, setDailyTouched] = useState(false);
  useEffect(() => { if (!dailyTouched && limits?.maxDailyBudget) setDaily(String(limits.maxDailyBudget)); }, [dailyTouched, limits?.maxDailyBudget]);
  const [copyFrom, setCopyFrom] = useState(withAds[0]?.id ?? '');
  const [channel, setChannel] = useState(landingSite?.id ?? withAds[0]?.pc_channel ?? okSites[0]?.id ?? '');
  // 광고 문구 — 기존 그룹 문구를 복사하거나 새로 쓴다(제목 1~15자 · 설명 20~45자, 엔진이 금지 표현까지 다시 본다).
  const [copyMode, setCopyMode] = useState<'copy' | 'new'>(withAds.length ? 'copy' : 'new');
  const [adTitle, setAdTitle] = useState('');
  const [adDesc, setAdDesc] = useState('');
  useEffect(() => { if (!campaign && usable[0]) setCampaign(usable[0].id); }, [campaign, usable]);
  useEffect(() => { if (!copyFrom && withAds[0]) setCopyFrom(withAds[0].id); }, [copyFrom, withAds]);
  useEffect(() => { if (!channel && (landingSite || withAds[0]?.pc_channel || okSites[0])) setChannel(landingSite?.id ?? withAds[0]?.pc_channel ?? okSites[0]?.id ?? ''); }, [channel, withAds, okSites, landingSite]);

  const pickCopy = (id: string) => {
    setCopyFrom(id);
    const source = groups.find((item) => item.id === id);
    if (source?.pc_channel && !landingSite) setChannel(source.pc_channel);
  };
  const site = channels.find((item) => item.id === channel) ?? null;
  const landing = String(tracking?.landingUrl ?? '').trim();
  const mismatch = Boolean(landing && site?.site && hostOf(landing) !== hostOf(site.site));
  const kind = siteKind(site?.site);
  const amount = Number(daily.replace(/[,\s원]/g, ''));
  const maxDaily = limits?.maxDailyBudget ?? null;
  const periodTotal = limits?.adPeriodBudget ?? null;
  const periodDays = limits?.adPeriodDays ?? 14;
  const campaignBudget = usable.find((item) => item.id === campaign)?.budget.amount ?? null;
  const dailyProblem = !amount ? '하루 예산을 숫자로 넣어 주세요'
    : amount < 70 || amount % 10 ? '70원 이상, 10원 단위로 넣어 주세요(네이버 규칙)'
      : maxDaily !== null && amount > maxDaily ? `② 한도의 하루 최대 ${won(maxDaily)}보다 큽니다 — 앱이 만들지 않습니다`
        : periodTotal && amount * periodDays > periodTotal ? `${periodDays}일 내내 쓰면 ${won(amount * periodDays)}으로 기간 총 한도 ${won(periodTotal)}를 넘습니다`
          : '';
  const copyProblem = copyMode === 'new' ? copyIssues(adTitle, adDesc) : '';
  return <form onSubmit={(event) => { event.preventDefault(); if (!dailyProblem && !copyProblem) onSubmit({ name: name.trim(), campaign, amount, copyFrom, channel,
    ads: copyMode === 'new' ? [{ title: adTitle.trim(), description: adDesc.trim() }] : [] }); }}>
    <p className="ads-structure">네이버 검색광고는 세 층입니다 — <b>캠페인</b>(돈 묶음) ▸ <b>광고그룹</b>(광고 문구 · 누르면 가는 곳 · 하루 예산) ▸ <b>검색어</b>(입찰가). 여기서는 가운데 층, 광고그룹을 만듭니다.</p>
    <label><span>이름</span><input required maxLength={30} value={name} onChange={(event) => setName(event.target.value)} /><small>사무소가 알아보기 위한 이름입니다. 검색하는 사람에게는 보이지 않습니다</small></label>
    <label><span>캠페인</span><select value={campaign} onChange={(event) => setCampaign(event.target.value)}>
      {usable.map((item) => <option key={item.id} value={item.id}>{item.name}{item.budget.amount ? ` — 캠페인 하루 ${won(item.budget.amount)}` : ''}</option>)}
      <option value="">새 파워링크 캠페인 만들기</option>
    </select><small>광고그룹 여러 개를 묶는 상자입니다. 캠페인에도 하루 예산이 있으면 그 안의 그룹들이 그 돈을 <b>나눠 씁니다</b>
      {campaignBudget ? ` — 이 캠페인은 하루 ${won(campaignBudget)}이 걸려 있어, 그룹 예산이 더 커도 캠페인 전체가 그 선에서 멈춥니다` : ''}</small></label>
    <label><span>하루 예산</span><input inputMode="numeric" value={daily} onChange={(event) => { setDaily(event.target.value); setDailyTouched(true); }} />
      {dailyProblem ? <small className="ads-warn">{dailyProblem}</small> : <small>원 · 이 그룹이 하루에 쓸 수 있는 최대. 하루 최대 {won(maxDaily)}{periodTotal ? ` · ${periodDays}일 총 ${won(periodTotal)}` : ''} 이하</small>}</label>
    <fieldset className="ads-copy-mode ads-wide"><legend>광고 문구 — 검색 결과에 보이는 제목·설명</legend>
      <label><input type="radio" checked={copyMode === 'copy'} disabled={!withAds.length} onChange={() => setCopyMode('copy')} /> 기존 그룹 문구 복사</label>
      <label><input type="radio" checked={copyMode === 'new'} onChange={() => setCopyMode('new')} /> 새로 쓰기</label>
      {copyMode === 'copy'
        ? <label><span>가져올 그룹</span><select value={copyFrom} onChange={(event) => pickCopy(event.target.value)}>
          {withAds.map((item) => <option key={item.id} value={item.id}>{item.name} — 검수 통과 문구 {item.ads_ok}개</option>)}
        </select><small>네이버 검수를 통과한 기존 그룹의 문구를 그대로 복사합니다(새 그룹에서 다시 검수됩니다). 기존 그룹은 바뀌지 않습니다</small></label>
        : <CopyFields title={adTitle} description={adDesc} onTitle={setAdTitle} onDescription={setAdDesc} problem={copyProblem} />}
      <small>문구는 그룹마다 있어야 광고가 나갑니다. 문구는 켜진 채로 들어가고, 돈은 검색어를 켜야 나갑니다.</small>
    </fieldset>
    <label className="ads-wide"><span>광고를 누르면 가는 곳(비즈채널)</span><select value={channel} onChange={(event) => setChannel(event.target.value)}>
      {channels.map((item) => <option key={item.id} value={item.id} disabled={!channelPickable(item)}>{item.site ?? item.name} — {siteKind(item.site)} · {item.name}{channelOk(item) ? '' : ` (${channelState(item)})`}</option>)}
    </select><small>검수 중인 사이트도 고를 수 있습니다 — 그룹·문구·검색어를 미리 준비해 두면 네이버 검수가 끝나는 대로 광고가 나갑니다. 홈페이지가 목록에 없으면 위 「＋ 홈페이지(웹사이트) 등록」에서 등록하세요.</small></label>
    {site && !channelOk(site) && <p className="ads-warn-soft ads-wide">「{site.site}」는 아직 네이버 검수 중입니다. 지금 그룹을 만들어도 검수가 끝나기 전에는 광고가 나가지 않습니다(돈도 안 나갑니다).</p>}
    <div className="ads-site-box">
      <strong>이 그룹의 광고를 누르면</strong>
      <p><b>{site?.site ?? '사이트를 고르세요'}</b> — {kind}</p>
      {kind === '네이버 블로그' && <p className="ads-warn-soft">네이버에는 「웹사이트」 채널로 등록돼 있지만 실제로는 <b>네이버 블로그</b>입니다. 블로그에는 GA4 같은 분석 도구를 넣을 수 없어서,
        UTM 을 붙여도 «어느 검색어로 와서 무엇을 했나»를 GA4 로 볼 수 없습니다. 검색어별 클릭·비용은 네이버 광고 성과로, 문의는 받을 때 「어떤 검색어로 보셨어요」로 봅니다.
        홈페이지로 보내려면 위 「＋ 홈페이지(웹사이트) 등록」으로 등록하고, 검수를 통과하면 여기서 고르세요.</p>}
      <p>검색어마다 붙는 주소(UTM): {urlPattern ? <code className="mkc-url">{urlPattern}</code>
        : <em>랜딩 URL 이 없어 검색어별 주소 없이 사이트 주소로만 연결됩니다{onOpenSettings && <> · <button type="button" className="mk-w-link" onClick={onOpenSettings}>API 설정 → 랜딩 URL 과 UTM</button></>}</em>}</p>
      {mismatch && <p className="ads-warn">랜딩 URL({landing})이 이 사이트({site?.site})와 다른 주소입니다. 네이버는 등록한 사이트 안의 주소만 받습니다 — 이대로 검색어를 넣으면 앱이 막습니다. 「API 설정 → 랜딩 URL」을 이 사이트 주소로 맞춰 주세요.</p>}
    </div>
    <p className="mkc-say">기기 가중치·확장검색 설정은 문구를 가져오는 그룹과 같게 만듭니다. 검색어가 없는 그룹은 돈이 나가지 않습니다.</p>
    <Btn type="submit" kind="secondary" disabled={!confirmed || busy || !name.trim() || Boolean(dailyProblem) || Boolean(copyProblem) || !channel}>{busy ? '만드는 중' : '만들기'}</Btn>
    {!confirmed && <small className="ads-hint">① 계정 확인을 먼저 해 주세요.</small>}
  </form>;
}

/**
 * 한도 — 기간(일) · 시작일 · 기간 총 한도 · 하루 최대 · 클릭 한 번 최대. 확정 전에는 **비어 있다**
 * (코드 기본값을 채워 두면 사무소가 읽지도 않고 저장할 수 있다). 기간은 기본 14일(2주 시험).
 * 「총 한도로 계산」은 기간 총 한도 ÷ 기간을 10원 단위로 내린 값을 하루 최대에 넣는다.
 */
function LimitsForm({ limits, busy, onSubmit }: { limits: Limits; busy: boolean; onSubmit: (values: LimitValues) => void }) {
  const set = Boolean(limits.adLimitsConfirmedAt);
  const [days, setDays] = useState(String(limits.adPeriodDays || 14));
  const [start, setStart] = useState(limits.adPeriodStart ?? today());
  const [total, setTotal] = useState(set && limits.adPeriodBudget ? String(limits.adPeriodBudget) : '');
  const [daily, setDaily] = useState(set ? String(limits.maxDailyBudget) : '');
  const [bid, setBid] = useState(set ? String(limits.maxBid) : '');
  const n = (text: string) => { const value = Number(text.replace(/[,\s원일]/g, '')); return text.trim() && Number.isFinite(value) ? value : null; };
  const k = n(days), t = n(total), d = n(daily), b = n(bid);
  const spent = d !== null && k !== null ? d * k : null;
  return <form className="ads-limits ads-limits-period" onSubmit={(event) => { event.preventDefault(); if (k && t && d && b) onSubmit({ days: k, start, total: t, daily: d, bid: b }); }}>
    <label><span>광고 기간</span><input inputMode="numeric" value={days} onChange={(event) => setDays(event.target.value)} /><small>일 · 2주는 14</small></label>
    <label><span>시작일</span><input type="date" value={start} onChange={(event) => setStart(event.target.value)} /><small>{k ? `${addDays(start, k)}까지` : ''}</small></label>
    <label><span>기간 총 한도</span><input inputMode="numeric" placeholder="예: 50000" value={total} onChange={(event) => setTotal(event.target.value)} /><small>원 · 이 기간에 쓸 가장 큰 돈</small></label>
    <label><span>하루 최대</span><input inputMode="numeric" placeholder="예: 3570" value={daily} onChange={(event) => setDaily(event.target.value)} />
      <small>원 · 10원 단위 {t !== null && k && <button type="button" className="mk-w-link" onClick={() => setDaily(String(Math.max(70, Math.floor(t / k / 10) * 10)))}>총 한도로 계산</button>}</small></label>
    <label><span>클릭 한 번 최대</span><input inputMode="numeric" placeholder="예: 1000" value={bid} onChange={(event) => setBid(event.target.value)} /><small>원 · 하루 최대의 절반을 넘으면 절반까지만</small></label>
    <Btn type="submit" kind={set ? 'secondary' : 'primary'} disabled={busy || !k || t === null || d === null || b === null}>{busy ? '저장하는 중' : set ? '한도 바꾸기' : '이 한도로 정하기'}</Btn>
    {spent !== null && t !== null && <p className={`ads-limits-say${spent > t ? ' over' : ''}`}>
      하루 {won(d)}을 {k}일 내내 다 쓰면 <b>{won(spent)}</b> — {spent > t ? `기간 총 한도 ${won(t)}을 넘습니다. 하루 최대를 낮추거나 「총 한도로 계산」을 누르세요.` : `기간 총 한도 ${won(t)} 안입니다.`}
      {b !== null && d !== null && b > d / 2 ? ` 클릭 한 번 최대는 실제로 ${won(Math.floor(d / 2 / 10) * 10)}까지만 겁니다(하루 최대의 절반).` : ''}
    </p>}
  </form>;
}

function GroupCard({ group, picked, limits, busy, onPick, onBudget }: { group: Group; picked: boolean; limits: Limits | null; busy: boolean; onPick: () => void; onBudget: (amount: number) => void }) {
  const [amount, setAmount] = useState(String(Math.min(limits?.maxDailyBudget ?? 10_000, group.own_budget.amount > 0 ? group.own_budget.amount : limits?.maxDailyBudget ?? 10_000)));
  const fixable = Boolean(group.blocked) && !group.shared_budget && !group.blocked.includes('파워링크');
  return <div className={`ads-group${picked ? ' on' : ''}${group.blocked ? ' blocked' : ''}`}>
    <label className="ads-group-pick">
      <input type="radio" name="ads-group" checked={picked} disabled={Boolean(group.blocked)} onChange={onPick} />
      <span><b>{group.name}</b><small>{group.campaign}{group.on ? '' : ' · 꺼져 있음'}</small></span>
    </label>
    <dl>
      <div><dt>하루 예산</dt><dd>{group.budget.amount === null ? <span className="ads-warn">없음(무제한)</span> : won(group.budget.amount)}{group.budget.source && group.budget.amount !== null ? <small> {group.budget.source}</small> : null}</dd></div>
      <div><dt>검색어</dt><dd>{count(group.keywords)}개<small> 켜짐 {count(group.keywords_on)}</small></dd></div>
      <div><dt>광고 문구</dt><dd>{group.ads_ok ? `${group.ads_ok}개 검수 통과` : <span className="ads-warn">검수 통과 0개</span>}</dd></div>
      <div><dt>누르면 가는 곳</dt><dd className="ads-site-cell">{group.site ?? '모름'}<small> {siteKind(group.site)}</small></dd></div>
    </dl>
    {group.blocked && <p className="ads-group-why">{group.blocked}</p>}
    {fixable && <div className="ads-row">
      <input aria-label={`${group.name} 하루 예산`} inputMode="numeric" value={amount} onChange={(event) => setAmount(event.target.value)} />
      <Btn kind="secondary" disabled={busy} onClick={() => onBudget(Number(amount.replace(/[,\s원]/g, '')))}>{group.budget.amount === null ? '하루 예산 켜기' : '하루 예산 맞추기'}</Btn>
    </div>}
  </div>;
}

/** 「이렇게 골랐습니다」 — 관문·순위·입찰가 규칙을 한 상자에. 엔진이 낸 문장을 그대로 옮긴다. */
function PickRules({ picks }: { picks: Picks | null }) {
  if (!picks) return null;
  return <details className="ads-explain ads-rules" open>
    <summary><strong>이렇게 골랐습니다</strong> — 수집한 검색어 {count(picks.total)}개 → 후보 {count(picks.rows.length)}개</summary>
    <ol className="ads-gates">{picks.gates.map((gate, index) => <li key={gate.id}>
      <b>{['①', '②', '③', '④'][index]} {gate.name}</b><span>{gate.rule}</span><em>{gate.dropped ? `${count(gate.dropped)}개 뺌` : '뺀 것 없음'}</em></li>)}</ol>
    <p><b>순위</b> — 남은 말을 누가 치는 말인가로 네 줄로 나눕니다. 1~3순위에는 「추천」을 붙이고, 4순위(범위가 넓은 말)에는 붙이지 않습니다. 순위로 빼지는 않고, 미리 체크하지도 않습니다 — 넣을 것은 직접 고릅니다.</p>
    <p><b>후보에 오른 근거는 가격이 아닙니다.</b> 위 관문 ①~③(산재 관련 · 상담으로 이어지는 말 · 찾는 사람이 있음 — 월 검색량이나 돈을 건 광고주)을 넘었다는 것이 근거이고, 줄마다 적혀 있습니다. 가격은 따로 아래 근거로 정합니다.</p>
    {picks.evidence?.usable && <div className="ads-evidence">
      <strong>가격 근거 — 이 계정 {picks.evidence.days}일 실측: 입찰가마다 실제로 몇 위에 떴나</strong>
      <table className="dense mkc-table"><thead><tr><th className="num">입찰가</th><th className="num">걸린 검색어</th><th className="num">평균 1페이지({picks.evidence.page}위 이내)</th><th className="num">실제 클릭당</th><th>예</th></tr></thead>
        <tbody>{picks.evidence.levels.map((level) => <tr key={level.bid} className={level.bid === picks.evidence?.start?.bid || level.bid === picks.evidence?.step?.bid ? 'on' : ''}>
          <td className="num"><b>{won(level.bid)}</b>{level.bid === picks.evidence?.start?.bid ? ' · 추천 시작가' : level.bid === picks.evidence?.step?.bid ? ' · 안 뜨면 올릴 값' : ''}</td>
          <td className="num">{level.n}개</td><td className="num">{level.page1}개 ({Math.round(level.rate * 100)}%)</td>
          <td className="num">{level.cpc_min !== null ? `${won(level.cpc_min)}~${won(level.cpc_max)}` : '—'}</td>
          <td><small>{level.ok.map(([name, rank]) => `${name} ${rank}위`).join(', ')}{level.bad.length ? ` / 밀린 예: ${level.bad.map(([name, rank]) => `${name} ${rank}위`).join(', ')}` : ''}</small></td>
        </tr>)}</tbody></table>
      <small>시작가는 1페이지 비율이 60% 이상(표본 5개 이상)인 가장 싼 값, 올릴 값은 90% 이상(표본 3개 이상)인 가장 싼 값입니다. 네이버 입찰가 추정은 이 계정 실측과 크게 어긋나(예: 「산재보험」 추정 1페이지 3,560원 → 실제 70원에 평균 3.4위) 참고로만 보여 드립니다.
        ⚠️ 입찰가는 지금 걸린 값이라 {picks.evidence.days}일 동안 바뀌었을 수 있고, 평균 순위에는 확장검색 노출이 섞여 있습니다. 표본이 작습니다 — 2주 실측이 쌓이면 다시 계산됩니다.</small>
    </div>}
    {picks.evidence && !picks.evidence.usable && <p className="ads-warn-soft">{picks.evidence.why}</p>}
    <p><b>입찰가</b> — {picks.bid_rule.text}{picks.bid_rule.mode === '실측' ? '' : <>{picks.bid_rule.prices_collected ? ` (네이버 추정 ${picks.bid_rule.prices_collected} 수집)` : ''} · 한도까지만 거는 말 {count(picks.bid_rule.capped)}개 · 값을 몰라 최저가로 시험하는 말 {count(picks.bid_rule.unknown)}개(그중 경쟁 신호가 있는 말 {count(picks.bid_rule.unknown_hard ?? 0)}개)</>}</p>
    {picks.bid_rule.mode !== '실측' && <p><b>70원은 가격이 아닙니다.</b> 네이버가 값을 모를 때도 70원(시스템 최저가)을 줍니다. 경쟁이 적은 말은 70원으로도 1페이지에 뜨지만(이 계정 실측: 「회전근개파열산재」·「난청노무사」 90일 평균 2위대),
      밀리는 말도 있습니다(「산업재해」 70원 → 평균 14.6위). 광고주 수나 네이버 추정으로는 어느 쪽일지 미리 가를 수 없습니다 — 「회전근개파열산재」는 광고주 10곳에 한 달 진입가 13,130원인데도 70원에 평균 2.2위였습니다.
      그래서 넣고 2주 실측을 본 뒤, 노출이 0 인 말만 올리는 편이 돈을 아낍니다(평균 순위에는 확장검색 노출도 섞여 있습니다).</p>}
  </details>;
}

function PickLeftovers({ picks }: { picks: Picks }) {
  const byGate = picks.gates.filter((gate) => gate.id !== 'relevant' && gate.id !== 'fresh');
  return <div className="ads-leftovers">
    {picks.already.length > 0 && <details><summary>이미 광고 중인 {count(picks.already.length)}개</summary>
      <p className="mkc-say">{picks.already.map((row) => row.keyword).join(' · ')}</p></details>}
    {byGate.map((gate) => {
      const rows = picks.excluded.filter((row) => row.gate === gate.id);
      if (!rows.length) return null;
      return <details key={gate.id}><summary>「{gate.name}」에서 빠진 {count(rows.length)}개</summary>
        <ul className="mkc-reasons">{rows.slice(0, 200).map((row) => <li key={row.keyword}>{row.keyword} — {row.why}</li>)}</ul>
        {rows.length > 200 && <p className="mkc-foot">앞 200개만 보여 드립니다.</p>}</details>;
    })}
  </div>;
}

// ── 관리하기 — 광고그룹 + 검색어 성과(한 화면) ─────────────────────────
//
// 🔴 2026-09-28 대표님: "광고그룹 한눈에랑 등록원장이랑 다르게 둘 필요가 없지 않아? 그룹 안에 이미
//    등록된 키워드들의 성과를 보는 거고 … 광고 키워드 성과 분석이 제대로 안 되는 것 같다".
//    맞다. 원장은 **이 앱으로 넣은 것만** 알았고(광고관리자에서 넣은 16개가 빠졌다), 그룹 화면은
//    그룹 하나씩만 폈다. 이제 계정의 모든 그룹 검색어를 한 표에 모아 성과로 정렬·걸러 본다.
function AccountBoard() {
  const account = useAccount();
  const [tracking, setTracking] = useState<Tracking | null>(null);
  useEffect(() => { requestApi<Tracking>('marketingTracking').then(setTracking).catch(() => undefined); }, []);
  // 그룹 지우기 — 되돌릴 수 없다. 이름을 그대로 다시 적어야 버튼이 살아난다(엔진도 같은 검사를 한다).
  const [target, setTarget] = useState<Group | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null);
  // 아래 검색어 성과 표를 어느 그룹으로 좁힐까. null 이면 전체.
  const [focus, setFocus] = useState<string | null>(null);
  // 광고 문구를 펼친 그룹.
  const [copyFor, setCopyFor] = useState<string | null>(null);
  const [utmOpen, setUtmOpen] = useState(false);
  const [perf, setPerf] = useState<Array<{ 키워드?: string; 광고그룹?: string; 노출수?: number; 클릭수?: number; 광고비?: number }>>([]);
  useEffect(() => {
    engineRead<{ keywords?: typeof perf }>('performance').then((data) => setPerf(data.keywords ?? [])).catch(() => setPerf([]));
  }, []);
  const removeGroup = async () => {
    if (!target) return;
    setBusy(true);
    try {
      const result = await engineWrite<{ 요약?: string; 검증됨?: boolean }>('ads/group/delete', { adgroup: target.id, name: typed, confirm: true });
      setNote({ tone: result.검증됨 ? 'success' : 'warning', text: result.요약 ?? '지우기를 보냈습니다.' });
      setTarget(null); setTyped(''); account.reload(true);
    } catch (reason) { setNote({ tone: 'danger', text: readable((reason as Error).message, '광고그룹 지우기') }); }
    finally { setBusy(false); }
  };
  // 표는 사무소가 만든 그룹까지 전부(켜기·끄기·예산·지우기). 검색어·문구 관리는 파워링크 그룹만.
  const allGroups = useMemo(() => (account.data?.campaigns ?? []).flatMap((campaign) => campaign.groups.map((group) => ({ ...group, usable: campaign.usable, type: campaign.type }))), [account.data]);
  const groups = useMemo(() => allGroups.filter((group) => group.usable), [allGroups]);
  const write = useAdWrite(() => account.reload(true));
  const [groupBudgets, setGroupBudgets] = useState<Record<string, string>>({});
  const byGroup = useMemo(() => {
    const out = new Map<string, { imp: number; clk: number; cost: number }>();
    for (const row of perf) {
      const key = String(row.광고그룹 ?? '');
      const cur = out.get(key) ?? { imp: 0, clk: 0, cost: 0 };
      out.set(key, { imp: cur.imp + Number(row.노출수 ?? 0), clk: cur.clk + Number(row.클릭수 ?? 0), cost: cur.cost + Number(row.광고비 ?? 0) });
    }
    return out;
  }, [perf]);
  const spend = account.data?.spend_ceiling;
  const shown = focus ? groups.filter((group) => group.id === focus) : groups;
  const boardActivity = write.busy ? '네이버에 보내는 중 — 보낸 뒤 다시 읽어 확인합니다' : busy ? '광고그룹을 지우는 중'
    : account.visible ? (account.data ? '네이버에서 광고 계정을 새로 확인하는 중 — 아래는 조금 전 값입니다' : '네이버에서 광고 계정을 읽는 중') : '';
  return <section className="mkc-section ads-board">
    <Activity text={boardActivity} />
    <div className="section-head"><div><h2>캠페인 · 광고그룹</h2>
      <p>켜진 파워링크 그룹을 다 합쳐 하루 최대 <b>{won(spend?.daily ?? null)}</b>{spend?.unlimited_groups ? ` · 하루 예산 없는(무제한) 그룹 ${spend.unlimited_groups}개` : ''} — 네이버가 이 선에서 멈춥니다.</p></div>
      <div className="mkc-toolbar">
        <Btn kind="quiet" onClick={() => setUtmOpen(true)}>측정 링크 만들기</Btn>
        <Btn kind="quiet" disabled={account.visible} onClick={() => account.reload(true)}><RefreshCw className={account.visible ? 'spin' : ''} />다시 읽기</Btn></div></div>
    {utmOpen && <UtmLinkDialog keywords={perf.map((row) => String(row.키워드 ?? '')).filter(Boolean)} landingUrl={tracking?.landingUrl ?? ''} onClose={() => setUtmOpen(false)} />}
    {account.loading && !account.data && <Busy label="광고그룹을 읽는 중" />}
    {account.error && <Blank title="광고 계정을 읽지 못했습니다" why={account.error} todo="잠시 뒤 다시 읽어 주세요." />}
    {account.data?.error && <Note tone="danger" title="광고 계정">{account.data.error}</Note>}
    {note && <Note tone={note.tone} title="광고그룹">{note.text}</Note>}
    {(account.data?.campaigns ?? []).length > 0 && <CampaignTable campaigns={account.data?.campaigns ?? []} byGroup={byGroup} onChanged={() => account.reload(true)} />}
    <strong className="ads-sub">광고그룹</strong>
    {write.note && <Note tone={write.note.tone} title="광고그룹">{write.note.text}</Note>}
    {allGroups.length > 0 && <div className="table-scroll"><table className="dense mkc-table">
      <thead><tr><th>광고그룹</th><th>캠페인</th><th>상태</th><th className="num">하루 최대</th><th>하루 예산 바꾸기</th><th className="num">검색어</th><th className="num">켜진 검색어</th><th className="num">90일 비용</th><th className="num">90일 클릭</th><th>광고 문구</th><th>누르면 가는 곳</th><th>막힌 이유</th><th><span className="sr-only">작업</span></th></tr></thead>
      <tbody>{allGroups.map((group) => {
        const sum = byGroup.get(group.name);
        const lockedOn = !group.usable && group.on;
        return <tr key={group.id} className={`${focus === group.id ? 'ads-open' : ''} ${group.on ? '' : 'ads-muted'}`}>
          <td><strong>{group.name}</strong> <small className={`ads-badge ${group.ours ? 'rec' : ''}`}>{group.ours ? '앱에서 만듦' : '기존 사무소'}</small></td>
          <td>{group.campaign}{!group.usable && <small className="ads-tags">{CAMPAIGN_TYPE[group.type] ?? group.type}</small>}</td>
          <td><span className="ads-row">{group.on ? '켜짐' : '꺼짐'}<Btn kind="quiet" disabled={write.busy} onClick={() => write.setAsk({
            title: `「${group.name}」 광고그룹을 ${group.on ? '끌' : '켤'}까요?`,
            lines: group.on ? ['이 그룹의 광고가 멈춥니다 — 돈이 나가지 않습니다. 검색어·문구는 그대로 남습니다.']
              : ['다시 광고가 나갑니다. 하루 예산이 설정의 하루 최대 안이어야 켜집니다(엔진이 검사합니다).'],
            confirm: group.on ? '끄기' : '켜기',
            run: () => write.send('ads/group/toggle', { adgroup: group.id, on: !group.on }, group.on ? '그룹 끄기' : '그룹 켜기')
          })}>{group.on ? '끄기' : '켜기'}</Btn></span></td>
          <td className="num">{group.budget.amount === null ? <span className="ads-warn">무제한</span> : won(group.budget.amount)}</td>
          <td><span className="ads-row"><input aria-label={`${group.name} 하루 예산`} inputMode="numeric" placeholder={group.own_budget.use ? String(group.own_budget.amount) : '원'}
            value={groupBudgets[group.id] ?? ''} onChange={(event) => setGroupBudgets((current) => ({ ...current, [group.id]: event.target.value }))} />
            <Btn kind="quiet" disabled={write.busy || !toAmount(groupBudgets[group.id])} onClick={() => {
              const amount = toAmount(groupBudgets[group.id]);
              write.setAsk({ title: `「${group.name}」 하루 예산을 ${won(amount)}으로 할까요?`, lines: [`지금: ${group.budget.text}`, '하루 최대·기간 총 한도는 엔진이 다시 검사합니다.'],
                confirm: '저장', run: () => write.send('ads/group/budget', { adgroup: group.id, daily: amount }, '그룹 하루 예산') });
            }}>저장</Btn></span></td>
          {!group.usable ? <><td className="num">—</td><td className="num">—</td></> : <><td className="num"><button type="button" className="ads-kw-toggle" aria-pressed={focus === group.id}
            onClick={() => setFocus((current) => current === group.id ? null : group.id)}>{count(group.keywords)}개 {focus === group.id ? '· 전체 보기' : '· 이 그룹만'}</button></td>
          <td className="num">{count(group.keywords_on)}</td></>}
          <td className="num">{sum ? won(sum.cost) : '—'}</td><td className="num">{sum ? count(sum.clk) : '—'}</td>
          <td>{group.usable ? <button type="button" className="ads-kw-toggle" aria-pressed={copyFor === group.id} onClick={() => setCopyFor((current) => current === group.id ? null : group.id)}>
            {copyText(group)} · 문구 관리</button> : '—'}</td>
          <td className="ads-site-cell">{group.site ?? '—'}{group.site && <small> {siteKind(group.site)}</small>}</td>
          <td>{group.usable ? group.blocked || '—' : '—'}</td>
          <td><Btn kind="quiet" disabled={busy || group.keywords_on > 0 || lockedOn} onClick={() => { setTarget(group); setTyped(''); setNote(null); }}>
            {group.keywords_on > 0 ? '켜진 검색어가 있어 못 지움' : lockedOn ? '끈 뒤 지우기' : '지우기'}</Btn></td>
        </tr>;
      })}</tbody></table></div>}
    {write.ask && <Confirm ask={write.ask} busy={write.busy} onCancel={() => write.setAsk(null)} />}
    {(() => { const target = groups.find((item) => item.id === copyFor); return target
      ? <AdsCopyPanel key={target.id} group={target} onChanged={() => account.reload(true)} /> : null; })()}
    {shown.length > 0 && <KeywordBoard key={shown.map((group) => group.id).join(',')} groups={shown} all={!focus} onAll={() => setFocus(null)} onChanged={() => account.reload(true)} />}
    {target && <div className="mkc-dialog-backdrop" role="presentation">
      <div className="mkc-confirm ads-confirm" role="alertdialog" aria-modal="true" aria-label="광고그룹 지우기 확인">
        <strong>「{target.name}」 광고그룹을 지울까요?</strong>
        <ul>
          <li><b>되돌릴 수 없습니다.</b> 그룹 안의 꺼진 검색어 {count(target.keywords)}개와 광고 문구 {count(target.ads)}개도 함께 사라집니다.</li>
          {!target.ours && <li className="ads-warn">사무소가 직접 만든 그룹입니다 — 멈추기만 하려면 「끄기」가 안전합니다.</li>}
          <li>확인하려면 아래 칸에 그룹 이름 <b>{target.name}</b> 을 그대로 적으세요.</li>
        </ul>
        <input className="ads-typed" aria-label="지울 그룹 이름" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={target.name} />
        <div><Btn kind="quiet" disabled={busy} onClick={() => setTarget(null)}>취소</Btn>
          <Btn kind="danger" disabled={busy || typed.trim() !== target.name.trim()} onClick={() => void removeGroup()}>{busy ? '지우는 중' : '확인하고 지우기'}</Btn></div>
      </div>
    </div>}
    <p className="mkc-foot">사무소가 만든 캠페인·그룹도 여기서 켜고 끄고, 예산을 바꾸고, 지웁니다. 끄기·지우기는 돈을 덜 쓰는 쪽이라 한도 확정 없이 되고, 켜기·예산은 설정의 한도 안에서만 됩니다.
      새 캠페인·새 광고그룹·홈페이지 등록은 「새로 등록하기」의 ③에서 합니다. 광고 문구는 파워링크 그룹 줄의 「문구 관리」에서 씁니다.</p>
  </section>;
}

// ── 검색어 성과 — 모든 그룹의 검색어를 한 표에 ──────────────────────
type GroupKeyword = {
  id: string; keyword: string; on: boolean; status?: string; status_reason?: string | null; say: string; inspect?: string | null;
  bid: number; group_bid: boolean; url?: string | null; registered_at?: string | null; by_app: boolean;
  perf: { imp?: number | null; clk?: number | null; cost?: number | null; avg_rank?: number | null } | null;
  verdict: { in: boolean; pending?: boolean; tier?: number; tier_name?: string; recommended?: boolean; volume?: number | null; hidden?: boolean; ads?: number; suggested?: number; why: string; gate?: string | null };
  page1?: Record<'모바일' | 'PC', { last: number | null; first: number | null; last_unknown?: boolean; first_unknown?: boolean }> | null;
  page1_source?: string | null; page1_mobile?: Page1Verdict | null; page1_pc?: Page1Verdict | null; expanded?: string | null;
  advice?: Advice | null;
};
/** 검색어 권장 — 엔진 `chiyu.adadvice` 가 이 계정 실측(입찰가마다 몇 위였나)으로 정한다. */
type Advice = { action: 'delete' | 'raise' | 'lower' | 'keep' | 'wait' | 'off'; label: string; reason: string; target_bid: number | null; min_page1_bid: number | null };
const ADVICE_ORDER: Advice['action'][] = ['raise', 'delete', 'lower', 'wait', 'keep', 'off'];
const ADVICE_TONE: Record<Advice['action'], string> = { raise: 'warn', delete: 'bad', lower: 'info', keep: 'rec', wait: '', off: '' };
type GroupKeywordsPayload = {
  error?: string; group?: { id: string; name: string; budget: Budget; blocked: string; site: string | null };
  rows?: GroupKeyword[]; count?: number; on?: number; perf_period?: { since?: string; until?: string; 일수?: number };
  perf_collected?: string | null; perf_source?: string; bid_cap?: number; limits_confirmed?: string | null;
  page1?: { calls?: number; error?: string | null; missing?: string[]; hours?: number };
};
type BoardRow = GroupKeyword & {
  group_id: string; group_name: string; cap: number | null; ctr: number | null; cpc: number | null;
  inquiries: { n: number; converted: number } | null; flags: string[];
};
type KwAction = 'pause' | 'resume' | 'bid' | 'delete';
const ACTION_WORD: Record<KwAction, string> = { pause: '끄기', resume: '켜기', bid: '입찰가 바꾸기', delete: '지우기(등록 해제)' };
type SortKey = 'advice' | 'cost' | 'clk' | 'ctr' | 'rank' | 'inquiry' | 'keyword';
const SORT_WORD: Record<SortKey, string> = { advice: '권장 순(손댈 것 먼저)', cost: '비용 많은 순', clk: '클릭 많은 순', ctr: '클릭률 낮은 순', rank: '평균 순위 나쁜 순', inquiry: '문의 많은 순', keyword: '가나다순' };

/**
 * 검색어 성과 — 지금 상태(네이버) · 90일 성과 · 문의 귀속(금고) · 1페이지 판정 · 선별 판단을 한 줄에.
 * 끄기·켜기·입찰가·지우기는 **검색어 ID 로, 그 검색어가 든 그룹 안에서만** 한다(그룹마다 따로 보낸다).
 *
 * 「살펴볼 것」 표시는 판정이 아니라 **눈길을 줄 자리**다 — 이 사무소는 검색어별 전환을 아직 재지
 * 않았으므로(문의 귀속은 문의에 유입 검색어가 적힌 것만) 끄라고 하지 않는다.
 */
function KeywordBoard({ groups, all, onAll, onChanged }: { groups: Group[]; all: boolean; onAll: () => void; onChanged: () => void }) {
  const cachedAll = groups.every((group) => isFreshKeywords(group.id));
  const [payloads, setPayloads] = useState<GroupKeywordsPayload[]>(() => groups.flatMap((group) => keywordCache.get(group.id)?.payload ?? []));
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(!cachedAll);
  const [attribution, setAttribution] = useState<Map<string, { n: number; converted: number }> | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [state, setState] = useState<'all' | 'on' | 'off'>('all');
  const [sort, setSort] = useState<SortKey>('advice');
  const [adviceFilter, setAdviceFilter] = useState<Advice['action'] | null>(null);
  const [watch, setWatch] = useState(false);
  const [bid, setBid] = useState('');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null);
  // 그룹 목록이 같은 한 다시 읽지 않는다 — 계정 값이 새로 와도(같은 그룹이면) 검색어 표를 다시 부르지 않는다.
  const groupKey = groups.map((group) => group.id).join(',');
  const load = useCallback((refresh = false, force = true) => {
    // force=false: 들어올 때. 10분 안에 읽은 그룹은 기억한 값을 그대로 쓴다.
    if (!force && groups.every((group) => isFreshKeywords(group.id))) {
      setPayloads(groups.flatMap((group) => keywordCache.get(group.id)?.payload ?? [])); setLoading(false); return;
    }
    setLoading(true); setError('');
    Promise.all(groups.map((group) => engineRead<GroupKeywordsPayload>('ad-group-keywords', { adgroup: group.id, ...(refresh ? { refresh: 1 } : {}) })
      .then((payload) => { if (!payload.error) keywordCache.set(group.id, { at: Date.now(), payload }); return payload; })
      .catch((reason: unknown) => ({ error: readable((reason as Error).message, `「${group.name}」 검색어`), group: { id: group.id, name: group.name, budget: group.budget, blocked: group.blocked, site: group.site } }) as GroupKeywordsPayload)))
      .then((results) => {
        setPayloads(results);
        const errors = results.filter((item) => item.error).map((item) => item.error);
        setError(errors.join(' / '));
        setPicked(new Set());
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 그룹 «목록»(ID)이 바뀔 때만 새로 만든다
  }, [groupKey]);
  useEffect(() => { load(false, false); }, [load]);
  useEffect(() => {
    // 문의 귀속 — 문의에 적힌 유입 검색어 기준(금고). 못 읽어도 표는 뜬다.
    requestApi<{ keywords?: Array<{ name: string; n: number; converted: number }> }>('marketingAnalytics', { days: 90, adSpend: 0 })
      .then((data) => setAttribution(new Map((data.keywords ?? []).map((row) => [row.name, { n: Number(row.n ?? 0), converted: Number(row.converted ?? 0) }] as const))))
      .catch(() => setAttribution(null));
  }, []);

  const rowsAll = useMemo<BoardRow[]>(() => {
    const out: BoardRow[] = [];
    for (const payload of payloads) {
      const group = payload.group;
      for (const row of payload.rows ?? []) {
        const imp = Number(row.perf?.imp ?? 0), clk = Number(row.perf?.clk ?? 0), cost = Number(row.perf?.cost ?? 0);
        const inquiries = attribution?.get(row.keyword) ?? null;
        const advice = row.advice && row.advice.action === 'delete' && inquiries && inquiries.n > 0
          ? { ...row.advice, action: 'keep' as const, label: '남기세요', target_bid: null,
            reason: `문의 ${inquiries.n}건이 붙은 말입니다 — 지우지 않습니다. (엔진 판정: ${row.advice.reason})` }
          : row.advice ?? null;
        out.push({ ...row, advice, group_id: group?.id ?? '', group_name: group?.name ?? '', cap: payload.bid_cap ?? null,
          ctr: imp ? clk / imp * 100 : null, cpc: clk ? cost / clk : null, inquiries, flags: [] });
      }
    }
    const totalClk = out.reduce((sum, row) => sum + Number(row.perf?.clk ?? 0), 0);
    const totalCost = out.reduce((sum, row) => sum + Number(row.perf?.cost ?? 0), 0);
    const avgCpc = totalClk ? totalCost / totalClk : null;
    for (const row of out) {
      const imp = Number(row.perf?.imp ?? 0), clk = Number(row.perf?.clk ?? 0);
      if (imp >= 300 && clk === 0) row.flags.push('노출만 많고 안 눌림');
      if (avgCpc && clk >= 3 && row.cpc !== null && row.cpc >= avgCpc * 2) row.flags.push('클릭당 비용이 평균의 2배 이상');
      if (row.page1_mobile?.state === '밖') row.flags.push('1페이지 밖일 수 있음');
      if (row.on && !row.verdict.in && !row.verdict.pending) row.flags.push('선별 기준 밖');
    }
    return out;
  }, [payloads, attribution]);
  const rows = useMemo(() => {
    const needle = filter.replace(/\s/g, '');
    const kept = rowsAll.filter((row) => (state === 'all' || (state === 'on') === row.on) && (!watch || row.flags.length > 0)
      && (!adviceFilter || row.advice?.action === adviceFilter)
      && (!needle || row.keyword.replace(/\s/g, '').includes(needle)));
    const value = (row: BoardRow): number => sort === 'advice' ? ADVICE_ORDER.indexOf(row.advice?.action ?? 'off') * 1e9 - Number(row.perf?.cost ?? 0) : sort === 'cost' ? -Number(row.perf?.cost ?? 0) : sort === 'clk' ? -Number(row.perf?.clk ?? 0)
      : sort === 'ctr' ? (row.ctr ?? Number.POSITIVE_INFINITY) : sort === 'rank' ? -Number(row.perf?.avg_rank ?? 0)
        : sort === 'inquiry' ? -Number(row.inquiries?.n ?? 0) : 0;
    return [...kept].sort((left, right) => sort === 'keyword' ? left.keyword.localeCompare(right.keyword) : value(left) - value(right) || left.keyword.localeCompare(right.keyword));
  }, [rowsAll, filter, state, watch, sort, adviceFilter]);
  const adviceCount = useMemo(() => {
    const out = new Map<Advice['action'], number>();
    for (const row of rowsAll) if (row.advice) out.set(row.advice.action, (out.get(row.advice.action) ?? 0) + 1);
    return out;
  }, [rowsAll]);
  const chosen = rowsAll.filter((row) => picked.has(`${row.group_id}:${row.id}`));
  const keyOf = (row: BoardRow) => `${row.group_id}:${row.id}`;
  const toggle = (row: BoardRow) => setPicked((current) => { const next = new Set(current); const key = keyOf(row); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const allShown = rows.length > 0 && rows.every((row) => picked.has(keyOf(row)));
  const caps = [...new Set(rowsAll.map((row) => row.cap).filter((value): value is number => value !== null))];
  const minCap = caps.length ? Math.min(...caps) : null;
  const totals = useMemo(() => {
    const imp = rowsAll.reduce((sum, row) => sum + Number(row.perf?.imp ?? 0), 0);
    const clk = rowsAll.reduce((sum, row) => sum + Number(row.perf?.clk ?? 0), 0);
    const cost = rowsAll.reduce((sum, row) => sum + Number(row.perf?.cost ?? 0), 0);
    const inquiries = rowsAll.reduce((sum, row) => sum + Number(row.inquiries?.n ?? 0), 0);
    return { imp, clk, cost, inquiries, ctr: imp ? clk / imp * 100 : null, cpc: clk ? cost / clk : null,
      on: rowsAll.filter((row) => row.on).length, watch: rowsAll.filter((row) => row.flags.length).length };
  }, [rowsAll]);
  const period = payloads.find((item) => item.perf_period?.since)?.perf_period;
  const limitsSet = payloads.some((item) => item.limits_confirmed);

  const act = (action: KwAction, targets: BoardRow[], preset?: number) => {
    if (!targets.length) return;
    const amount = action === 'bid' ? (preset ?? Number(bid.replace(/[,\s원]/g, ''))) : null;
    if (action === 'bid' && (!amount || !Number.isFinite(amount))) { setNote({ tone: 'warning', text: '바꿀 입찰가를 숫자로 넣어 주세요.' }); return; }
    const names = targets.slice(0, 10).map((row) => row.keyword).join(' · ') + (targets.length > 10 ? ` 외 ${targets.length - 10}개` : '');
    const lines: ReactNode[] = [names];
    const groupsHit = [...new Set(targets.map((row) => row.group_name))];
    if (groupsHit.length > 1) lines.push(`그룹 ${groupsHit.length}개(${groupsHit.join(' · ')})에 나눠 보냅니다.`);
    if (action === 'pause') lines.push('노출이 멈추고 돈도 더 나가지 않습니다. 언제든 다시 켤 수 있습니다.');
    if (action === 'resume') lines.push('켜면 검색될 때 광고가 나가고 클릭마다 돈이 나갑니다. 각 그룹 하루 최대에서 네이버가 멈춥니다.');
    if (action === 'bid') lines.push(`입찰가를 ${won(amount)}으로 바꿉니다. 그룹마다 허용 범위(70원~그룹 하루 예산의 절반·클릭 한 번 최대)를 엔진이 다시 검사합니다.`);
    if (action === 'delete') lines.push(<><b>되돌릴 수 없습니다.</b> 네이버 계정에서 등록이 해제됩니다. 다시 쓰려면 새로 넣어야 하고, 광고관리자의 그 검색어 성과 화면도 이어지지 않습니다. 잠깐 멈추려면 「끄기」를 쓰세요.</>);
    setAsk({
      title: `검색어 ${targets.length}개 ${ACTION_WORD[action]}`,
      lines, confirm: `확인하고 ${ACTION_WORD[action]}`,
      run: async () => {
        setBusy(true); setNote(null);
        const said: string[] = []; let failed = false;
        for (const groupId of [...new Set(targets.map((row) => row.group_id))]) {
          const mine = targets.filter((row) => row.group_id === groupId);
          try {
            const result = await engineWrite<{ 요약?: string; 검증됨?: boolean }>('ads/group/keywords', {
              adgroup: groupId, ids: mine.map((row) => row.id), action, ...(action === 'bid' ? { bid: amount } : {}), confirm: true });
            said.push(`「${mine[0]?.group_name}」 ${result.요약 ?? '보냈습니다.'}`);
            if (!result.검증됨) failed = true;
          } catch (reason) { failed = true; said.push(`「${mine[0]?.group_name}」 ${readable((reason as Error).message, ACTION_WORD[action])}`); }
        }
        setNote({ tone: failed ? 'warning' : 'success', text: said.join(' / ') });
        setBusy(false); setAsk(null); load(); onChanged();
      }
    });
  };

  return <div className="ads-kw">
    <div className="ads-kw-head">
      <strong>검색어 성과 — {all ? `전체 그룹 ${groups.length}개` : `「${groups[0]?.name}」`}</strong>
      {!all && <button type="button" className="mk-w-link" onClick={onAll}>전체 그룹 보기</button>}
      <span>{period?.since ? `성과는 ${period.since} ~ ${period.until}(${period.일수 ?? '?'}일) 합계` : '성과 수집 기록이 없습니다'}</span>
      <Btn kind="quiet" disabled={loading} onClick={() => load()}><RefreshCw className={loading ? 'spin' : ''} />다시 읽기</Btn>
      <Btn kind="quiet" disabled={loading} onClick={() => load(true)}>1페이지 값 새로 받기</Btn>
    </div>
    <dl className="ads-kw-sum">
      <div><dt>검색어</dt><dd>{count(rowsAll.length)}개<small> 켜짐 {count(totals.on)}</small></dd></div>
      <div><dt>비용</dt><dd>{won(totals.cost)}</dd></div>
      <div><dt>클릭</dt><dd>{count(totals.clk)}<small> 노출 {count(totals.imp)}</small></dd></div>
      <div><dt>클릭률</dt><dd>{totals.ctr === null ? '—' : `${totals.ctr.toFixed(2)}%`}</dd></div>
      <div><dt>평균 클릭당</dt><dd>{won(totals.cpc)}</dd></div>
      <div><dt>문의 귀속</dt><dd>{attribution ? `${count(totals.inquiries)}건` : '—'}<small>{attribution ? ' 유입 검색어가 적힌 문의만' : ' 읽지 못함'}</small></dd></div>
    </dl>
    {rowsAll.some((row) => row.advice) && <div className="ads-advice-bar">
      <strong>권장 조치</strong>
      <span>이 계정 실측(입찰가마다 실제로 몇 위였나)으로 검색어마다 판정했습니다. 누르면 그것만 보입니다.</span>
      <div className="ads-row">
        {ADVICE_ORDER.filter((action) => adviceCount.get(action)).map((action) => {
          const sample = rowsAll.find((row) => row.advice?.action === action)?.advice;
          return <button key={action} type="button" className={`ads-advice-chip ${ADVICE_TONE[action]}${adviceFilter === action ? ' on' : ''}`}
            aria-pressed={adviceFilter === action} onClick={() => setAdviceFilter((current) => current === action ? null : action)}>
            {sample?.label ?? action} <b>{count(adviceCount.get(action) ?? 0)}</b></button>;
        })}
        {adviceFilter && <button type="button" className="mk-w-link" onClick={() => setAdviceFilter(null)}>모두 보기</button>}
      </div>
      <small>판정은 «눈길을 줄 자리»입니다 — 검색어별 전환은 아직 재지 않았습니다. 적용은 줄마다 버튼을 누르고 확인창을 거쳐야 나갑니다.
        「올리세요」의 최소값은 이 계정에서 1페이지 비율이 90% 이상이었던 가장 싼 값, 「내려도 됨」은 한 단계 싼 값에서도 60% 이상 1페이지였던 값입니다.</small>
    </div>}
    <p className="mkc-foot ads-kw-help">「노출 가능」은 네이버가 이 검색어를 내보낼 수 있다는 뜻이지 지금 1페이지에 떠 있다는 뜻이 아닙니다. 「1페이지」 칸은 실측 평균 순위를 먼저 보고, 없으면 네이버 추정(모바일 5위·PC 10위)과 지금 입찰가를 견줍니다.
      직접 검색해 확인하면 노출 수만 늘고, 사무소 IP 를 노출 제한해 두었다면 안 보입니다 — 네이버 광고관리자의 노출 진단·미리보기 도구로 확인하세요.</p>
    {note && <Note tone={note.tone} title="검색어">{note.text}</Note>}
    {error && <Note tone="warning" title="일부를 읽지 못했습니다">{error}</Note>}
    {loading && !payloads.length && <Busy label="검색어와 성과를 읽는 중" />}
    {payloads.length > 0 && <>
      <div className="mkc-toolbar ads-kw-tools">
        <input type="search" aria-label="검색어 찾기" placeholder="검색어 찾기" value={filter} onChange={(event) => setFilter(event.target.value)} />
        <select aria-label="상태" value={state} onChange={(event) => setState(event.target.value as typeof state)}>
          <option value="all">전체</option><option value="on">켜짐만</option><option value="off">꺼짐만</option>
        </select>
        <select aria-label="정렬" value={sort} onChange={(event) => setSort(event.target.value as SortKey)}>
          {(Object.keys(SORT_WORD) as SortKey[]).map((key) => <option key={key} value={key}>{SORT_WORD[key]}</option>)}
        </select>
        <label className="ads-watch"><input type="checkbox" checked={watch} onChange={(event) => setWatch(event.target.checked)} />살펴볼 것만 ({count(totals.watch)})</label>
      </div>
      <div className="mkc-toolbar ads-kw-tools">
        <span className="ads-picked"><b>{count(chosen.length)}</b>개 고름</span>
        <Btn kind="secondary" disabled={busy || !chosen.length} onClick={() => act('pause', chosen)}>끄기</Btn>
        <Btn kind="secondary" disabled={busy || !chosen.length} onClick={() => act('resume', chosen)}>켜기</Btn>
        <span className="ads-row"><input aria-label="새 입찰가" inputMode="numeric" placeholder={`입찰가(~${minCap ?? '?'}원)`} value={bid} onChange={(event) => setBid(event.target.value)} />
          <Btn kind="secondary" disabled={busy || !chosen.length || !bid.trim()} onClick={() => act('bid', chosen)}>입찰가 바꾸기</Btn></span>
        <Btn kind="danger" disabled={busy || !chosen.length} onClick={() => act('delete', chosen)}>지우기(등록 해제)</Btn>
      </div>
      {!limitsSet && <p className="mkc-foot">켜기·입찰가 바꾸기는 「새로 등록하기 → ② 한도」를 정한 뒤에 됩니다. 끄기·지우기는 지금도 됩니다.</p>}
      {rows.length ? <div className="table-scroll"><table className="dense mkc-table ads-kw-table">
        <thead><tr>
          <th><input type="checkbox" aria-label="보이는 검색어 모두 고르기" checked={allShown}
            onChange={(event) => setPicked((current) => { const next = new Set(current); for (const row of rows) { if (event.target.checked) next.add(keyOf(row)); else next.delete(keyOf(row)); } return next; })} /></th>
          <th>검색어</th><th>지금 상태</th><th className="num">입찰가</th><th className="num">노출</th><th className="num">클릭</th><th className="num">클릭률</th><th className="num">비용</th><th className="num">클릭당</th><th className="num">평균 순위</th><th className="num">문의</th><th>권장</th><th>1페이지(모바일 · PC)</th><th>선별 판단</th><th><span className="sr-only">빠른 작업</span></th>
        </tr></thead>
        <tbody>{rows.map((row) => {
          const perf = row.perf;
          return <tr key={keyOf(row)} className={picked.has(keyOf(row)) ? 'on' : ''}>
            <td><input type="checkbox" aria-label={`${row.keyword} 고르기`} checked={picked.has(keyOf(row))} onChange={() => toggle(row)} /></td>
            <td><strong>{row.keyword}</strong>
              <small className="ads-tags">{row.group_name}{row.by_app ? ' · 이 앱으로 넣음' : ''}</small>
              {row.flags.length > 0 && <small className="ads-flags">{row.flags.join(' · ')}</small>}
              {row.url && <small className="ads-tags mkc-url" title={row.url}>{row.url}</small>}</td>
            <td><span className={`ads-badge ${row.on ? 'rec' : ''}`}>{row.on ? '켜짐' : '꺼짐'}</span><small className="ads-tags">{row.say}{row.inspect && row.inspect !== '통과' ? ` · 검수 ${row.inspect}` : ''}</small></td>
            <td className="num"><b>{won(row.bid)}</b>{row.group_bid && <small className="ads-tags">그룹 입찰가</small>}</td>
            <td className="num">{perf ? count(perf.imp ?? 0) : '—'}</td>
            <td className="num">{perf ? count(perf.clk ?? 0) : '—'}</td>
            <td className="num">{row.ctr === null ? '—' : `${row.ctr.toFixed(2)}%`}</td>
            <td className="num">{perf ? won(perf.cost ?? 0) : '—'}</td>
            <td className="num">{won(row.cpc)}</td>
            <td className="num">{perf?.avg_rank ? `${perf.avg_rank}위` : '—'}</td>
            <td className="num">{row.inquiries ? `${count(row.inquiries.n)}건${row.inquiries.converted ? ` · 착수 ${count(row.inquiries.converted)}` : ''}` : '—'}</td>
            <td className="ads-advice">{row.advice ? <>
              <span className={`ads-badge ${ADVICE_TONE[row.advice.action]}`}>{row.advice.label}{row.advice.min_page1_bid ? ` · 1페이지 최소 ${won(row.advice.min_page1_bid)}` : ''}</span>
              <small>{row.advice.reason}</small>
              {row.advice.action === 'raise' && row.advice.target_bid && row.advice.target_bid !== row.bid
                && <Btn kind="secondary" disabled={busy} onClick={() => act('bid', [row], row.advice?.target_bid ?? undefined)}>{won(row.advice.target_bid)}으로 올리기</Btn>}
              {row.advice.action === 'lower' && row.advice.target_bid
                && <Btn kind="secondary" disabled={busy} onClick={() => act('bid', [row], row.advice?.target_bid ?? undefined)}>{won(row.advice.target_bid)}으로 내리기</Btn>}
              {row.advice.action === 'delete'
                && <Btn kind="danger" disabled={busy} onClick={() => act('delete', [row])}>지우기</Btn>}
            </> : <small className="unknown">판정 없음</small>}</td>
            <td className="ads-page1">{([['모바일', row.page1_mobile], ['PC', row.page1_pc]] as const).map(([key, verdict]) => verdict
              ? <div key={key}><span className={`ads-badge ${page1Tone(verdict.state)}`}>{key} · {page1Label[verdict.state] ?? verdict.state}</span>
                <small>{verdict.say}</small></div> : null)}
              {!row.page1_mobile && !row.page1_pc && <small className="unknown">값을 받지 못했습니다</small>}
              {row.page1_mobile?.state === '밖' && !row.page1_mobile.over_cap && row.page1_mobile.target
                && <Btn kind="secondary" disabled={busy} onClick={() => act('bid', [row], row.page1_mobile?.target ?? undefined)}>1페이지 값 {won(row.page1_mobile.target)}으로</Btn>}
              {row.expanded && <small className="ads-expanded-say">{row.expanded}</small>}</td>
            <td className="ads-verdict">{row.verdict.in
              ? <><span className={`ads-badge ${row.verdict.recommended ? 'rec' : ''}`}>{row.verdict.tier}순위 · {row.verdict.tier_name}</span>
                <small>월 검색 {row.verdict.hidden ? '10회 미만' : count(row.verdict.volume ?? null)} · 광고주 {count(row.verdict.ads ?? null)} · 앱 기준 입찰가 {won(row.verdict.suggested)}</small></>
              : row.verdict.pending ? <><span className="ads-badge">수집 대기</span><small>{row.verdict.why}</small></>
                : <><span className="ads-badge warn">기준 밖{row.verdict.gate ? ` · ${row.verdict.gate}` : ''}</span><small>{row.verdict.why}</small></>}</td>
            <td className="ads-kw-quick">
              <Btn kind="quiet" disabled={busy} onClick={() => act(row.on ? 'pause' : 'resume', [row])}>{row.on ? '끄기' : '켜기'}</Btn>
              <Btn kind="quiet" disabled={busy} onClick={() => act('delete', [row])}>지우기</Btn>
            </td>
          </tr>;
        })}</tbody></table></div>
        : <Blank title="보여 줄 검색어가 없습니다" why={rowsAll.length ? '찾기·상태·「살펴볼 것만」 조건에 맞는 검색어가 없습니다.' : '이 그룹에는 검색어가 없습니다.'} todo="「새로 등록하기」에서 검색어를 넣을 수 있습니다." />}
      <p className="mkc-foot">「살펴볼 것」은 판정이 아니라 눈길을 줄 자리입니다 — 검색어별 전환은 아직 재지 않았으므로(문의 귀속은 문의에 유입 검색어가 적힌 것만) 끄라고 하지 않습니다. 「문의 —」은 0건이 아니라 적힌 문의가 없다는 뜻입니다.</p>
    </>}
    {ask && <Confirm ask={ask} busy={busy} onCancel={() => setAsk(null)} />}
  </div>;
}

// ── 우리 캠페인 · 광고 문구 (2026-09-28) ─────────────────────────────
//
// 대표님: "캠페인이랑 그룹 앱에서 따로 못 만들어? 기존 노무사가 설정한 거 건들지 않고 우리 그룹 새롭게
// 만들어서 테스트 해 보려 하는데 … 그룹별 성과라던가 캠페인이라던가 광고문구 등록이라던가".

/** 문구 글자 수 — 엔진 `adcopy` 와 같은 규칙(공백 포함, 제목 1~15자 · 설명 20~45자). 금지 표현은 엔진이 다시 본다. */
const copyLength = (text: string) => [...text.normalize('NFC')].length;
function copyIssues(title: string, description: string): string {
  const t = copyLength(title.trim()), d = copyLength(description.trim());
  if (!t) return '제목을 적어 주세요';
  if (t > 15) return `제목이 ${t}자입니다 — 15자까지`;
  if (d < 20) return `설명이 ${d}자입니다 — 20자 이상`;
  if (d > 45) return `설명이 ${d}자입니다 — 45자까지`;
  return '';
}

function CopyFields({ title, description, onTitle, onDescription, problem }: { title: string; description: string; onTitle: (value: string) => void; onDescription: (value: string) => void; problem: string }) {
  return <div className="ads-copy-fields">
    <label><span>제목 <small>{copyLength(title.trim())}/15자</small></span><input value={title} maxLength={30} placeholder="예: 산재 불승인 재심사 상담" onChange={(event) => onTitle(event.target.value)} /></label>
    <label><span>설명 <small>{copyLength(description.trim())}/45자 · 20자 이상</small></span><input value={description} maxLength={80} placeholder="예: 불승인·재심사 청구 도와드립니다. 치유 노동법률사무소 상담" onChange={(event) => onDescription(event.target.value)} /></label>
    <div className="ads-copy-preview" aria-label="검색 결과 미리보기"><small>검색 결과에서 이렇게 보입니다</small><b>{title.trim() || '제목'}</b><span>{description.trim() || '설명'}</span></div>
    {problem ? <small className="ads-warn">{problem}</small> : <small>과장·비교·「100% 승인」 같은 표현과 알선 표현(공인노무사법)은 엔진이 한 번 더 막습니다. 네이버 검수는 보통 몇 시간 걸립니다.</small>}
  </div>;
}

/** 우리 캠페인 — 기존 노무사 캠페인과 따로. 하루 예산을 켜고 균등 소진으로 만든다. */
function NewCampaignForm({ limits, confirmed, busy, onSubmit }: { limits: Limits | null; confirmed: boolean; busy: boolean; onSubmit: (name: string, amount: number) => void }) {
  const [name, setName] = useState('치유_앱테스트');
  const [daily, setDaily] = useState(String(limits?.maxDailyBudget ?? ''));
  const [touched, setTouched] = useState(false);
  useEffect(() => { if (!touched && limits?.maxDailyBudget) setDaily(String(limits.maxDailyBudget)); }, [touched, limits?.maxDailyBudget]);
  const amount = Number(daily.replace(/[,\s원]/g, ''));
  const maxDaily = limits?.maxDailyBudget ?? null;
  const periodTotal = limits?.adPeriodBudget ?? null;
  const periodDays = limits?.adPeriodDays ?? 14;
  const problem = !amount ? '하루 예산을 숫자로 넣어 주세요'
    : amount < 70 || amount % 10 ? '70원 이상, 10원 단위로 넣어 주세요(네이버 규칙)'
      : maxDaily !== null && amount > maxDaily ? `② 한도의 하루 최대 ${won(maxDaily)}보다 큽니다`
        : periodTotal && amount * periodDays > periodTotal ? `${periodDays}일 내내 쓰면 ${won(amount * periodDays)}으로 기간 총 한도 ${won(periodTotal)}를 넘습니다` : '';
  return <form onSubmit={(event) => { event.preventDefault(); if (!problem) onSubmit(name.trim(), amount); }}>
    <p className="ads-structure">기존 노무사가 만든 캠페인과 <b>따로</b> 우리 캠페인을 만듭니다. 캠페인 하루 예산이 안의 광고그룹 전체를 묶으므로, 테스트 돈을 이 선에서 가둘 수 있습니다.</p>
    <label><span>캠페인 이름</span><input required maxLength={30} value={name} onChange={(event) => setName(event.target.value)} /><small>사무소가 알아보기 위한 이름입니다. 같은 이름은 만들지 않습니다</small></label>
    <label><span>캠페인 하루 예산</span><input inputMode="numeric" value={daily} onChange={(event) => { setDaily(event.target.value); setTouched(true); }} />
      {problem ? <small className="ads-warn">{problem}</small> : <small>원 · 안의 그룹들이 나눠 쓰는 하루 최대. <b>균등 소진</b>으로 만들어 하루 동안 나눠 씁니다</small>}</label>
    <Btn type="submit" kind="secondary" disabled={!confirmed || busy || !name.trim() || Boolean(problem)}>{busy ? '만드는 중' : '캠페인 만들기'}</Btn>
    {!confirmed && <small className="ads-hint">① 계정 확인을 먼저 해 주세요.</small>}
  </form>;
}

/** 캠페인 유형 — 사람 말로. */
const CAMPAIGN_TYPE: Record<string, string> = { WEB_SITE: '파워링크', POWER_CONTENTS: '파워컨텐츠', PLACE: '플레이스', SHOPPING: '쇼핑검색', BRAND_SEARCH: '브랜드검색' };
const DELIVERY_TEXT: Record<string, string> = { STANDARD: '균등(하루에 나눠 씀)', ACCELERATED: '빠른 소진(몰아 씀)' };
const toAmount = (text: string | undefined) => Number(String(text ?? '').replace(/[,\s원]/g, ''));

/** 쓰기 한 번 — 확인창 뒤에만. 캠페인 표·그룹 표가 같이 쓴다. */
function useAdWrite(onChanged: () => void) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null);
  const send = async (name: string, body: Record<string, unknown>, label: string) => {
    setBusy(true); setNote(null);
    try {
      const result = await engineWrite<{ 요약?: string; 검증됨?: boolean }>(name, { ...body, confirm: true });
      setNote({ tone: result.검증됨 ? 'success' : 'warning', text: result.요약 ?? `${label}을 보냈습니다.` });
      onChanged();
    } catch (reason) { setNote({ tone: 'danger', text: readable((reason as Error).message, label) }); }
    finally { setBusy(false); setAsk(null); }
  };
  return { ask, setAsk, busy, note, send };
}

/**
 * 캠페인 표 — 사무소가 만든 것까지 전부: 켜기·끄기 · 하루 예산·소진 방식 · 지우기 · 90일 비용·클릭.
 * 대표님 2026-09-28: "대표가 해둔 거도 앱에서 지울 수 있고 뭐 관리할 수 있게".
 * 끄기·지우기는 돈을 덜 쓰는 쪽이라 한도 확정 없이 되고, 켜기·예산은 한도 안에서만 된다(엔진이 다시 본다).
 */
function CampaignTable({ campaigns, byGroup, onChanged }: { campaigns: Campaign[]; byGroup: Map<string, { imp: number; clk: number; cost: number }>; onChanged: () => void }) {
  const { ask, setAsk, busy, note, send } = useAdWrite(onChanged);
  const [budgets, setBudgets] = useState<Record<string, string>>({});
  const [deliveries, setDeliveries] = useState<Record<string, string>>({});
  const [deleting, setDeleting] = useState<Campaign | null>(null);
  const [typed, setTyped] = useState('');
  const sum = (campaign: Campaign) => campaign.groups.reduce((acc, group) => {
    const got = byGroup.get(group.name);
    return got ? { cost: acc.cost + got.cost, clk: acc.clk + got.clk } : acc;
  }, { cost: 0, clk: 0 });
  const toggle = (campaign: Campaign) => setAsk({
    title: `「${campaign.name}」 캠페인을 ${campaign.on ? '끌' : '켤'}까요?`,
    lines: campaign.on
      ? ['이 캠페인 안의 광고가 모두 멈춥니다 — 돈이 나가지 않습니다. 검색어·문구·설정은 그대로 남아 다시 켜면 돌아옵니다.']
      : ['다시 광고가 나갑니다. 안의 광고그룹이 모두 설정의 하루 최대 안에 묶여 있어야 켜집니다(아니면 엔진이 이유를 말하고 멈춥니다).'],
    confirm: campaign.on ? '끄기' : '켜기',
    run: () => send('ads/campaign/toggle', { campaign: campaign.id, on: !campaign.on }, campaign.on ? '캠페인 끄기' : '캠페인 켜기')
  });
  const saveBudget = (campaign: Campaign) => {
    const typedAmount = toAmount(budgets[campaign.id]);
    const amount = typedAmount || campaign.budget.amount || 0;
    const delivery = deliveries[campaign.id] || '';
    if (!amount) return;
    setAsk({
      title: `「${campaign.name}」 하루 예산 ${won(amount)}${delivery ? ` · ${DELIVERY_TEXT[delivery]}` : ''}`,
      lines: [`지금: ${campaign.budget.text} · ${DELIVERY_TEXT[campaign.delivery ?? ''] ?? '소진 방식 모름'}`,
        '캠페인 하루 예산은 안의 광고그룹 전체가 나눠 씁니다. 하루 최대·기간 총 한도는 엔진이 다시 검사합니다.',
        '균등은 하루 동안 나눠 쓰고, 빠른 소진은 이른 시간에 몰아 씁니다.'],
      confirm: '저장',
      run: () => send('ads/campaign/budget', { campaign: campaign.id, daily: amount, delivery: delivery || null }, '캠페인 하루 예산')
    });
  };
  const remove = async () => {
    if (!deleting) return;
    await send('ads/campaign/delete', { campaign: deleting.id, name: typed }, '캠페인 지우기');
    setDeleting(null); setTyped('');
  };
  return <div className="ads-campaigns">
    <strong>캠페인</strong>
    {note && <Note tone={note.tone} title="캠페인">{note.text}</Note>}
    <div className="table-scroll"><table className="dense mkc-table">
      <thead><tr><th>캠페인</th><th>유형</th><th>상태</th><th className="num">하루 예산</th><th>소진 방식</th><th className="num">그룹</th><th className="num">90일 비용</th><th className="num">90일 클릭</th><th>하루 예산 · 소진 방식 바꾸기</th><th><span className="sr-only">지우기</span></th></tr></thead>
      <tbody>{campaigns.map((campaign) => {
        const total = sum(campaign);
        const lockedOn = !campaign.usable && campaign.on;
        return <tr key={campaign.id} className={campaign.on ? '' : 'ads-muted'}>
          <td><strong>{campaign.name}</strong> <small className={`ads-badge ${campaign.ours ? 'rec' : ''}`}>{campaign.ours ? '앱에서 만듦' : '기존 사무소'}</small></td>
          <td>{CAMPAIGN_TYPE[campaign.type] ?? campaign.type}{!campaign.usable && <small className="ads-tags">검색어 등록은 파워링크만</small>}</td>
          <td><span className="ads-row">{campaign.on ? '켜짐' : '꺼짐'}<Btn kind="quiet" disabled={busy} onClick={() => toggle(campaign)}>{campaign.on ? '끄기' : '켜기'}</Btn></span></td>
          <td className="num">{campaign.budget.amount === null ? <span className="ads-warn">없음(무제한)</span> : won(campaign.budget.amount)}</td>
          <td>{DELIVERY_TEXT[campaign.delivery ?? ''] ?? '—'}</td>
          <td className="num">{count(campaign.groups.length)}</td>
          <td className="num">{won(total.cost)}</td><td className="num">{count(total.clk)}</td>
          <td><span className="ads-row">
            <input aria-label={`${campaign.name} 하루 예산`} inputMode="numeric" placeholder={campaign.budget.amount ? String(campaign.budget.amount) : '원'}
              value={budgets[campaign.id] ?? ''} onChange={(event) => setBudgets((current) => ({ ...current, [campaign.id]: event.target.value }))} />
            <select aria-label={`${campaign.name} 소진 방식`} value={deliveries[campaign.id] ?? ''} onChange={(event) => setDeliveries((current) => ({ ...current, [campaign.id]: event.target.value }))}>
              <option value="">소진 방식 그대로</option><option value="STANDARD">균등</option><option value="ACCELERATED">빠른 소진</option>
            </select>
            <Btn kind="quiet" disabled={busy || (!toAmount(budgets[campaign.id]) && !(deliveries[campaign.id] && campaign.budget.amount))} onClick={() => saveBudget(campaign)}>저장</Btn></span></td>
          <td><Btn kind="quiet" disabled={busy || lockedOn}
            onClick={() => { setDeleting(campaign); setTyped(''); }}>{lockedOn ? '끈 뒤 지우기' : '지우기'}</Btn></td>
        </tr>;
      })}</tbody></table></div>
    {ask && <Confirm ask={ask} busy={busy} onCancel={() => setAsk(null)} />}
    {deleting && <div className="mkc-dialog-backdrop" role="presentation">
      <div className="mkc-confirm ads-confirm" role="alertdialog" aria-modal="true" aria-label="캠페인 지우기 확인">
        <strong>「{deleting.name}」 캠페인을 지울까요?</strong>
        <ul>
          <li><b>되돌릴 수 없습니다.</b> 안의 광고그룹 {count(deleting.groups.length)}개와 그 검색어·문구가 함께 사라지고, 네이버 광고관리자에서도 없어집니다. 켜진 검색어가 있으면 엔진이 거부합니다.</li>
          {!deleting.ours && <li className="ads-warn">사무소가 직접 만든 캠페인입니다. 쌓인 성과 기록은 네이버 보고서에 남지만 캠페인 설정은 되살릴 수 없습니다 — 멈추기만 하려면 「끄기」가 안전합니다.</li>}
          <li>확인하려면 캠페인 이름 <b>{deleting.name}</b> 을 그대로 적으세요.</li>
        </ul>
        <input className="ads-typed" aria-label="지울 캠페인 이름" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={deleting.name} />
        <div><Btn kind="quiet" disabled={busy} onClick={() => setDeleting(null)}>취소</Btn>
          <Btn kind="danger" disabled={busy || typed.trim() !== deleting.name.trim()} onClick={() => void remove()}>{busy ? '지우는 중' : '확인하고 지우기'}</Btn></div>
      </div>
    </div>}
  </div>;
}

/** 홈페이지(웹사이트) 비즈채널 등록 — 광고를 누르면 블로그가 아니라 GA4 가 있는 홈페이지로. */
function SiteChannelForm({ channels, landing, confirmed, busy, onSubmit }: { channels: SiteChannel[]; landing: string; confirmed: boolean; busy: boolean; onSubmit: (site: string, name: string, siteName: string) => void }) {
  const suggested = landing && siteKind(landing) !== '네이버 블로그' ? landing : '';
  const [site, setSite] = useState(suggested);
  const [name, setName] = useState('치유 홈페이지');
  // 광고에 보일 사이트 이름(businessInfo.siteName, 1~10자) — 이게 비어 있으면 네이버가 400 으로 거절한다.
  const [siteName, setSiteName] = useState('노동법률사무소치유');
  useEffect(() => { if (!site && suggested) setSite(suggested); }, [site, suggested]);
  const host = hostOf(site);
  const dup = channels.find((item) => host && hostOf(item.site ?? '') === host);
  const problem = !site.trim() ? '홈페이지 주소를 넣어 주세요'
    : !/^(https?:\/\/)?[^\s/.]+\.[^\s]+$/.test(site.trim()) ? '주소 모양이 아닙니다 — 예: https://chiyusanjae.com'
      : siteKind(site) === '네이버 블로그' || /naver\.(com|me)/.test(host) ? '네이버 블로그·카페 말고 홈페이지 주소를 넣어 주세요'
        : dup ? `이미 등록돼 있습니다 — 「${dup.name}」(${channelState(dup)})`
          : !name.trim() ? '채널 이름을 적어 주세요'
            : /\s/.test(siteName.trim()) ? '사이트 이름에는 띄어쓰기를 넣을 수 없습니다(네이버 규칙) — 예: 노동법률사무소치유'
              : [...siteName.trim()].length < 1 || [...siteName.trim()].length > 10 ? `광고에 보일 사이트 이름은 1~10자입니다(지금 ${[...siteName.trim()].length}자)` : '';
  return <div className="ads-site-channel">
    <p className="ads-structure">광고를 누르면 가는 곳은 네이버에 <b>비즈채널</b>로 등록된 사이트만 고를 수 있습니다. 지금 계정에는 아래 {count(channels.length)}개가 있습니다.
      홈페이지를 등록하면 네이버가 검수하고, 통과하면 「새 광고그룹 만들기」에서 고를 수 있습니다. 홈페이지에는 GA4 가 있어서 검색어별 주소(UTM)로 <b>어느 검색어로 와서 무엇을 했는지</b>를 GA4 에서 볼 수 있습니다.</p>
    <ul className="ads-channel-list">{channels.map((item) => <li key={item.id}><b>{item.site ?? item.name}</b> — {siteKind(item.site)} · {item.name} · <span className={channelOk(item) ? 'ads-ok' : 'ads-warn'}>{channelState(item)}</span></li>)}</ul>
    <form onSubmit={(event) => { event.preventDefault(); if (!problem) onSubmit(site.trim(), name.trim(), siteName.trim()); }}>
      <label><span>홈페이지 주소</span><input value={site} placeholder="https://chiyusanjae.com" onChange={(event) => setSite(event.target.value)} />
        {problem ? <small className="ads-warn">{problem}</small> : <small>도메인까지만 등록합니다({host}). 검색어별 페이지·UTM 은 그 안의 주소로 붙습니다</small>}</label>
      <label><span>광고에 보일 사이트 이름</span><input maxLength={10} value={siteName} onChange={(event) => setSiteName(event.target.value)} /><small>1~10자·띄어쓰기 없이(네이버 규칙, 지금 {[...siteName.trim()].length}자) · 검색 결과 광고에 사이트 이름으로 나옵니다</small></label>
      <label><span>채널 이름</span><input maxLength={30} value={name} onChange={(event) => setName(event.target.value)} /><small>광고관리자에서 알아보기 위한 이름입니다</small></label>
      <Btn type="submit" kind="secondary" disabled={!confirmed || busy || Boolean(problem) || !name.trim()}>{busy ? '등록하는 중' : '홈페이지 등록(네이버 검수 요청)'}</Btn>
      {!confirmed && <small className="ads-hint">① 계정 확인을 먼저 해 주세요.</small>}
    </form>
  </div>;
}
/** 그룹의 문구 상태 — 통과 / 검수 중 / 반려 / 없음을 가른다. */
function copyText(group: Group): ReactNode {
  const review = group.ads_review ?? 0;
  if (group.ads_ok) return `검수 통과 ${group.ads_ok}개${review ? ` · 검수 중 ${review}개` : ''}`;
  if (review) return <span className="ads-pending">문구 {review}개 네이버 검수 중 — 통과하면 광고가 나갑니다</span>;
  if (group.ads) return <span className="ads-warn">문구 {group.ads}개가 검수를 통과하지 못했습니다 — 「문구 관리」에서 새로 쓰세요</span>;
  return <span className="ads-warn">문구가 없습니다 — 문구가 없으면 검색어를 넣어도 광고가 나가지 않습니다</span>;
}
const channelOk = (item: SiteChannel) => item.status === 'ELIGIBLE' || item.status === 'LIMITED_ELIGIBLE';
/** 그룹에 연결할 수 있는 사이트 — 검수 통과 또는 검수 중(광고는 통과 뒤에 나간다). */
const channelPickable = (item: SiteChannel) => channelOk(item) || item.status_reason === 'BUSINESS_CHANNEL_UNDER_REVIEW';
const channelState = (item: SiteChannel) => channelOk(item) ? '사용 가능'
  : item.status_reason === 'BUSINESS_CHANNEL_UNDER_REVIEW' ? '네이버 검수 중'
    : item.inspect ? `검수 ${item.inspect}` : `상태 ${item.status}${item.status_reason ? ` · ${item.status_reason}` : ''}`;

type AdCopy = { id: string; title: string; description: string; on: boolean; inspect?: string | null; status?: string; status_reason?: string | null; url?: string | null };

/** 그룹의 광고 문구 — 검수 상태를 보고 켜기·끄기·지우기, 새로 쓰기. */
function AdsCopyPanel({ group, onChanged }: { group: Group; onChanged: () => void }) {
  const [data, setData] = useState<{ ads?: AdCopy[]; error?: string; group?: { site?: string | null } } | null>(null);
  const [loading, setLoading] = useState(true);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const load = useCallback(() => {
    setLoading(true);
    engineRead<{ ads?: AdCopy[]; error?: string }>('ad-group-ads', { adgroup: group.id })
      .then(setData).catch((reason: unknown) => setData({ error: readable((reason as Error).message, '광고 문구') }))
      .finally(() => setLoading(false));
  }, [group.id]);
  useEffect(() => { load(); }, [load]);
  const send = async (body: Record<string, unknown>, label: string) => {
    setBusy(true); setNote(null);
    try {
      const result = await engineWrite<{ 요약?: string; 검증됨?: boolean }>('ads/group/ads', { adgroup: group.id, ...body, confirm: true });
      setNote({ tone: result.검증됨 ? 'success' : 'warning', text: result.요약 ?? `${label}을 보냈습니다.` });
      if (body.action === 'add') { setTitle(''); setDescription(''); }
      load(); onChanged();
    } catch (reason) { setNote({ tone: 'danger', text: readable((reason as Error).message, label) }); }
    finally { setBusy(false); setAsk(null); }
  };
  const act = (ad: AdCopy, action: 'pause' | 'resume' | 'delete') => setAsk({
    title: `문구 「${ad.title}」 ${action === 'pause' ? '끄기' : action === 'resume' ? '켜기' : '지우기'}`,
    lines: [ad.description, action === 'delete' ? <><b>되돌릴 수 없습니다.</b> 그룹에 문구가 하나도 없으면 광고가 나가지 않습니다.</>
      : action === 'pause' ? '이 문구는 검색 결과에 안 나옵니다. 다른 켜진 문구가 없으면 그룹 광고가 멈춥니다.' : '다시 검색 결과에 나올 수 있게 합니다.'],
    confirm: action === 'pause' ? '끄기' : action === 'resume' ? '켜기' : '지우기',
    run: () => send({ action, ids: [ad.id] }, '문구')
  });
  const problem = copyIssues(title, description);
  return <div className="ads-kw ads-copy">
    <div className="ads-kw-head"><strong>「{group.name}」 광고 문구</strong>
      <span>누르면 가는 곳: {data?.group?.site ?? group.site ?? '—'} ({siteKind(data?.group?.site ?? group.site)})</span>
      <Btn kind="quiet" disabled={loading} onClick={load}><RefreshCw className={loading ? 'spin' : ''} />다시 읽기</Btn></div>
    {note && <Note tone={note.tone} title="광고 문구">{note.text}</Note>}
    {data?.error && <Blank title="광고 문구를 읽지 못했습니다" why={data.error} todo="잠시 뒤 다시 읽어 주세요." />}
    {loading && !data && <Busy label="광고 문구를 읽는 중" />}
    {data?.ads && (data.ads.length ? <div className="table-scroll"><table className="dense mkc-table">
      <thead><tr><th>제목</th><th>설명</th><th>검수</th><th>상태</th><th><span className="sr-only">작업</span></th></tr></thead>
      <tbody>{data.ads.map((ad) => <tr key={ad.id}>
        <td><strong>{ad.title}</strong></td><td>{ad.description}</td>
        <td><span className={`ads-badge ${ad.inspect === '통과' ? 'rec' : ad.inspect === '반려' ? 'bad' : ''}`}>{ad.inspect ?? '—'}</span></td>
        <td>{ad.on ? '켜짐' : '꺼짐'}</td>
        <td className="ads-kw-quick"><Btn kind="quiet" disabled={busy} onClick={() => act(ad, ad.on ? 'pause' : 'resume')}>{ad.on ? '끄기' : '켜기'}</Btn>
          <Btn kind="quiet" disabled={busy} onClick={() => act(ad, 'delete')}>지우기</Btn></td>
      </tr>)}</tbody></table></div>
      : <p className="ads-warn">이 그룹에는 광고 문구가 없습니다 — 문구가 없으면 검색어를 켜도 광고가 나가지 않습니다.</p>)}
    <div className="ads-copy-new">
      <strong>새 문구 쓰기</strong>
      <CopyFields title={title} description={description} onTitle={setTitle} onDescription={setDescription} problem={problem} />
      <Btn kind="secondary" disabled={busy || Boolean(problem)} onClick={() => setAsk({
        title: '이 문구를 넣을까요?', lines: [<><b>{title.trim()}</b> — {description.trim()}</>, '켜진 채로 들어가고, 네이버 검수가 끝나야 검색 결과에 나옵니다.'],
        confirm: '문구 넣기', run: () => send({ action: 'add', items: [{ title: title.trim(), description: description.trim() }] }, '문구')
      })}>문구 넣기</Btn>
    </div>
    {ask && <Confirm ask={ask} busy={busy} onCancel={() => setAsk(null)} />}
  </div>;
}
