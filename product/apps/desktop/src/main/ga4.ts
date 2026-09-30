// GA4 Data API — 사이트에 누가 와서 무엇을 했나.
//
// 라이브러리를 들이지 않는다. 필요한 것은 서비스 계정 JSON 으로 RS256 JWT 를 만들어
// 토큰을 받고 `runReport` 를 부르는 것뿐이고, 그 셋은 `node:crypto` 와 `fetch` 로 끝난다.
//
// 🔴 서비스 계정 JSON 원문(특히 private_key)은 화면으로 돌려주지 않는다. 저장은 운영체제
//    암호화 저장소(safeStorage)에 맡기고, 화면에는 「설정됨 · 계정 메일 · 마지막 조회 시각」만 준다.
// 🔴 미설정·실패를 빈 객체로 감추지 않는다. `configured:false` 와 `error` 에 사유를 적는다.

import { createSign } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { wilson, type Rate } from './analytics.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
const REPORT_HOST = 'https://analyticsdata.googleapis.com';

export type Ga4ServiceAccount = { client_email: string; private_key: string; project_id?: string; token_uri?: string };
export type Ga4Credentials = { propertyId: string; serviceAccount: Ga4ServiceAccount };

export class Ga4ConfigError extends Error {}

/** 속성 ID. 「properties/123456」으로 붙여 넣는 사람이 많아 숫자만 남긴다. */
export function normalizePropertyId(value: unknown): string {
  const text = String(value ?? '').trim().replace(/^properties\//, '');
  if (!/^\d{4,20}$/.test(text)) throw new Ga4ConfigError('GA4 속성 ID 는 숫자입니다. 관리 > 속성 세부정보에서 확인해 주세요.');
  return text;
}

/** 서비스 계정 JSON. 서명에 필요한 두 칸이 없으면 저장하지 않는다. */
export function parseServiceAccount(value: unknown): Ga4ServiceAccount {
  let source: unknown = value;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) throw new Ga4ConfigError('서비스 계정 JSON 을 붙여 넣어 주세요.');
    try { source = JSON.parse(text); }
    catch { throw new Ga4ConfigError('서비스 계정 JSON 을 읽지 못했습니다. 내려받은 키 파일의 내용을 그대로 붙여 넣어 주세요.'); }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Ga4ConfigError('서비스 계정 JSON 형식이 아닙니다.');
  const record = source as Record<string, unknown>;
  const email = String(record.client_email ?? '').trim();
  const key = String(record.private_key ?? '').replace(/\\n/g, '\n').trim();
  if (!email) throw new Ga4ConfigError('서비스 계정 JSON 에 client_email 이 없습니다.');
  if (!key.includes('PRIVATE KEY')) throw new Ga4ConfigError('서비스 계정 JSON 에 private_key 가 없습니다.');
  return {
    client_email: email, private_key: key,
    ...(record.project_id ? { project_id: String(record.project_id) } : {}),
    ...(record.token_uri ? { token_uri: String(record.token_uri) } : {})
  };
}

function base64url(value: Buffer | string): string {
  return (typeof value === 'string' ? Buffer.from(value, 'utf8') : value)
    .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * 토큰 교환용 JWT. 머리·본문·서명 세 조각을 점으로 잇는다(RS256).
 * `now` 를 초 단위로 받아 순수 함수로 둔다 — 시험이 시계를 고정할 수 있어야 한다.
 */
export function buildJwt(json: Ga4ServiceAccount | string | Record<string, unknown>, now: number): string {
  const account = parseServiceAccount(json);
  const issuedAt = Math.floor(now);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(JSON.stringify({
    iss: account.client_email, scope: SCOPE, aud: account.token_uri || TOKEN_URL,
    iat: issuedAt, exp: issuedAt + 3600
  }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claims}`);
  signer.end();
  return `${header}.${claims}.${base64url(signer.sign(account.private_key))}`;
}

export type Ga4Row = { dimensions: string[]; metrics: number[] };
export type Ga4Parsed = { rows: Ga4Row[]; thresholded: boolean; rowCount: number };

/** runReport 응답 → 문자열 차원 · 숫자 지표. 없는 칸은 지어내지 않고 빈 문자열·0 으로 둔다. */
export function parseRunReport(body: unknown): Ga4Parsed {
  const payload = (body ?? {}) as Record<string, unknown>;
  const rawRows = Array.isArray(payload.rows) ? payload.rows : [];
  const rows = rawRows.map((raw) => {
    const row = (raw ?? {}) as Record<string, unknown>;
    const dimensions = (Array.isArray(row.dimensionValues) ? row.dimensionValues : [])
      .map((cell) => String(((cell ?? {}) as Record<string, unknown>).value ?? ''));
    const metrics = (Array.isArray(row.metricValues) ? row.metricValues : [])
      .map((cell) => Number(((cell ?? {}) as Record<string, unknown>).value ?? 0) || 0);
    return { dimensions, metrics };
  });
  const metadata = (payload.metadata ?? {}) as Record<string, unknown>;
  const thresholding = metadata.subjectToThresholding;
  return {
    rows,
    thresholded: thresholding === true || thresholding === 'true',
    rowCount: Number(payload.rowCount ?? rows.length) || rows.length
  };
}

const PAID_MEDIA = new Set(['cpc', 'ppc', 'paid', 'paidsearch', 'paid_search', 'display', 'cpm', 'retargeting']);
/** 유료 유입 판정. medium 이 이 목록에 있으면 돈을 쓴 유입이다. */
export function isPaidMedium(medium: string): boolean {
  return PAID_MEDIA.has(String(medium ?? '').trim().toLowerCase());
}

export type Ga4ChannelRow = { source: string; medium: string; group: string; sessions: number; engaged: number; conversions: number; cvr: Rate };
export type Ga4LandingRow = { page: string; sessions: number; conversions: number; cvr: Rate };
export type Ga4DailyRow = { date: string; paid: number; organic: number; conversions: number };
/** 광고 검색어별 방문 — 광고 주소의 `utm_term`(GA4 `sessionManualTerm`). 네이버 검색광고가 검색어마다 붙여 보낸다. */
export type Ga4TermRow = { term: string; source: string; medium: string; sessions: number; engaged: number; conversions: number; cvr: Rate };
export type Ga4ReportData = {
  channels: Ga4ChannelRow[];
  terms: Ga4TermRow[];
  landing: Ga4LandingRow[];
  daily: Ga4DailyRow[];
  totals: { sessions: number; engaged: number; conversions: number };
  thresholded: boolean;
  conversionMetric: string;
};

/** 세 응답을 화면이 읽는 모양으로 맞춘다. 계산은 여기 한 곳에서만 한다. */
export function buildReportData(input: { channels: unknown; landing: unknown; daily: unknown; terms?: unknown; conversionMetric: string }): Ga4ReportData {
  const channelsParsed = parseRunReport(input.channels);
  const termsParsed = parseRunReport(input.terms);
  // utm_term 이 없는 방문은 GA4 가 「(not set)」으로 준다 — 검색어가 아니다.
  const terms = termsParsed.rows
    .filter((row) => { const term = (row.dimensions[0] ?? '').trim(); return term !== '' && term !== '(not set)'; })
    .map((row) => {
      const sessions = row.metrics[0] ?? 0;
      const conversions = row.metrics[2] ?? 0;
      return { term: row.dimensions[0] ?? '', source: row.dimensions[1] ?? '', medium: row.dimensions[2] ?? '',
        sessions, engaged: row.metrics[1] ?? 0, conversions, cvr: wilson(conversions, sessions) };
    }).sort((left, right) => right.sessions - left.sessions || right.conversions - left.conversions);
  const landingParsed = parseRunReport(input.landing);
  const dailyParsed = parseRunReport(input.daily);

  const channels = channelsParsed.rows.map((row) => {
    const sessions = row.metrics[0] ?? 0;
    const conversions = row.metrics[2] ?? 0;
    return {
      source: row.dimensions[0] ?? '', medium: row.dimensions[1] ?? '', group: row.dimensions[2] ?? '',
      sessions, engaged: row.metrics[1] ?? 0, conversions, cvr: wilson(conversions, sessions)
    };
  }).sort((left, right) => right.sessions - left.sessions);

  const landing = landingParsed.rows.map((row) => {
    const sessions = row.metrics[0] ?? 0;
    const conversions = row.metrics[1] ?? 0;
    return { page: row.dimensions[0] ?? '', sessions, conversions, cvr: wilson(conversions, sessions) };
  }).sort((left, right) => right.sessions - left.sessions).slice(0, 10);

  // 일별은 (날짜 × 매체)로 받아 유료·무료로 접는다. 직접 유입((direct))은 무료 쪽에 둔다.
  const byDate = new Map<string, Ga4DailyRow>();
  for (const row of dailyParsed.rows) {
    const raw = row.dimensions[0] ?? '';
    const date = /^\d{8}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}` : raw;
    const cell = byDate.get(date) ?? { date, paid: 0, organic: 0, conversions: 0 };
    const sessions = row.metrics[0] ?? 0;
    if (isPaidMedium(row.dimensions[1] ?? '')) cell.paid += sessions; else cell.organic += sessions;
    cell.conversions += row.metrics[1] ?? 0;
    byDate.set(date, cell);
  }

  return {
    channels, landing, terms,
    daily: [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date)),
    totals: {
      sessions: channels.reduce((sum, row) => sum + row.sessions, 0),
      engaged: channels.reduce((sum, row) => sum + row.engaged, 0),
      conversions: channels.reduce((sum, row) => sum + row.conversions, 0)
    },
    thresholded: channelsParsed.thresholded || landingParsed.thresholded || dailyParsed.thresholded || termsParsed.thresholded,
    conversionMetric: input.conversionMetric
  };
}

// ── 네트워크 ────────────────────────────────────────────────────

type FetchLike = typeof fetch;

async function accessToken(account: Ga4ServiceAccount, nowSeconds: number, request: FetchLike): Promise<string> {
  const response = await request(account.token_uri || TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: buildJwt(account, nowSeconds) }).toString(),
    signal: AbortSignal.timeout(20_000)
  });
  const body = await response.json().catch(() => null) as { access_token?: string; error_description?: string; error?: string } | null;
  if (!response.ok || !body?.access_token) {
    throw new Ga4ConfigError(`구글 토큰 발급이 거절됐습니다: ${body?.error_description ?? body?.error ?? `HTTP ${response.status}`}`);
  }
  return body.access_token;
}

async function runReport(propertyId: string, token: string, request: FetchLike, body: Record<string, unknown>): Promise<unknown> {
  const response = await request(`${REPORT_HOST}/v1beta/properties/${propertyId}:runReport`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000)
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const detail = ((payload?.error ?? {}) as Record<string, unknown>).message;
    throw new Ga4ConfigError(`GA4 보고서 요청이 거절됐습니다: ${detail ? String(detail) : `HTTP ${response.status}`}`);
  }
  return payload ?? {};
}

const dateRange = (days: number) => [{ startDate: `${Math.max(1, Math.round(days))}daysAgo`, endDate: 'yesterday' }];

/**
 * 채널·랜딩·일별 세 장을 받아 온다.
 *
 * `keyEvents` 는 비교적 새 지표라 속성에 따라 거절된다. 그때 한 번만 `conversions` 로
 * 다시 부른다 — 어느 이름으로 셌는지는 `conversionMetric` 에 적어 화면이 말할 수 있게 한다.
 */
export async function fetchReport(
  credentials: Ga4Credentials, days: number,
  options: { now?: number; fetchImpl?: FetchLike } = {}
): Promise<Ga4ReportData> {
  const request = options.fetchImpl ?? fetch;
  const token = await accessToken(credentials.serviceAccount, (options.now ?? Date.now()) / 1000, request);
  const range = dateRange(days);

  const load = async (metric: string) => {
    const channels = await runReport(credentials.propertyId, token, request, {
      dateRanges: range,
      dimensions: [{ name: 'sessionSource' }, { name: 'sessionMedium' }, { name: 'sessionDefaultChannelGroup' }],
      metrics: [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: metric }],
      limit: 100
    });
    const landing = await runReport(credentials.propertyId, token, request, {
      dateRanges: range,
      dimensions: [{ name: 'landingPagePlusQueryString' }],
      metrics: [{ name: 'sessions' }, { name: metric }],
      limit: 50
    });
    const daily = await runReport(credentials.propertyId, token, request, {
      dateRanges: range,
      dimensions: [{ name: 'date' }, { name: 'sessionMedium' }],
      metrics: [{ name: 'sessions' }, { name: metric }],
      limit: 2000
    });
    const terms = await runReport(credentials.propertyId, token, request, {
      dateRanges: range,
      dimensions: [{ name: 'sessionManualTerm' }, { name: 'sessionSource' }, { name: 'sessionMedium' }],
      metrics: [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: metric }],
      limit: 500
    });
    return buildReportData({ channels, landing, daily, terms, conversionMetric: metric });
  };

  try { return await load('keyEvents'); }
  catch (error) {
    // 지표 이름 때문에 거절된 경우에만 옛 이름으로 한 번 더 묻는다. 인증 실패는 그대로 올린다.
    if (!/keyEvents/i.test(error instanceof Error ? error.message : '')) throw error;
    return load('conversions');
  }
}

// ── 저장소 ──────────────────────────────────────────────────────

type SafeStorageLike = {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};

export type Ga4Store = {
  load(): Promise<Ga4Credentials | null>;
  save(credentials: Ga4Credentials): Promise<Ga4Credentials>;
  clear(): Promise<void>;
  encryptionAvailable(): Promise<boolean>;
};

/** `marketingCredentials` 와 같은 방식 · 다른 파일(`ga4.json.enc`). 키가 섞이지 않게 둘을 나눠 둔다. */
export function createGa4Store(safeStorage: SafeStorageLike, filePath: string): Ga4Store {
  const available = async () => Boolean(safeStorage.isEncryptionAvailable());
  return {
    encryptionAvailable: available,
    async load() {
      let encrypted: Buffer;
      try { encrypted = await readFile(filePath); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
      if (!(await available())) throw new Ga4ConfigError('운영체제 암호화 저장소를 사용할 수 없어 GA4 설정을 읽지 못했습니다.');
      const payload = JSON.parse(safeStorage.decryptString(encrypted)) as { version?: number; propertyId?: unknown; serviceAccount?: unknown };
      if (payload.version !== 1) throw new Ga4ConfigError('지원하지 않는 GA4 설정 형식입니다. 다시 저장해 주세요.');
      return { propertyId: normalizePropertyId(payload.propertyId), serviceAccount: parseServiceAccount(payload.serviceAccount) };
    },
    async save(credentials) {
      if (!(await available())) throw new Ga4ConfigError('운영체제 암호화 저장소를 사용할 수 없습니다. GA4 설정을 저장하지 않았습니다.');
      const normalized: Ga4Credentials = {
        propertyId: normalizePropertyId(credentials.propertyId),
        serviceAccount: parseServiceAccount(credentials.serviceAccount)
      };
      const encrypted = safeStorage.encryptString(JSON.stringify({ version: 1, ...normalized }));
      await mkdir(path.dirname(filePath), { recursive: true });
      const temporary = `${filePath}.${process.pid}.tmp`;
      try {
        await writeFile(temporary, encrypted, { mode: 0o600 });
        await rename(temporary, filePath);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined);
        throw error;
      }
      return normalized;
    },
    async clear() { await rm(filePath, { force: true }); }
  };
}
