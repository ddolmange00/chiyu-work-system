const app: typeof import('electron').app = process.env.CHIIYU_OFFICE_SERVER === '1' ? undefined as never : require('electron').app;
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { MarketingCredentialStore, MarketingCredentialValues } from './marketingCredentials.js';

type RuntimeStatus = { state: 'stopped'|'starting'|'ready'|'error'; url?: string; archivePath: string; error?: string };

/**
 * 아카이브 폴더 위치 설정(계약 §10.2).
 *
 * 아카이브 폴더가 공유 저장소다 — 여러 명이 같은 폴더(OneDrive 공유·네트워크 드라이브)를 보면
 * 한 명이 최신화한 결과를 나머지가 그대로 읽는다. 그래서 위치는 고정이 아니라 사무소가 고른다.
 * 비밀이 아니므로 금고가 아니라 `userData/marketing-archive.json` 에 평문으로 둔다.
 */
export const ARCHIVE_SETTING_FILE = 'marketing-archive.json';
export type ArchivePathSetting = { path: string; isDefault: boolean };

export function archiveSettingFile(userDataDir: string): string {
  return path.join(userDataDir, ARCHIVE_SETTING_FILE);
}

/**
 * 저장된 아카이브 폴더. 파일이 없거나 읽을 수 없으면 기본 위치를 쓴다 —
 * 설정이 깨졌다고 마케팅 화면이 통째로 죽으면 안 된다.
 */
export async function readArchivePathSetting(userDataDir: string, fallback: string): Promise<ArchivePathSetting> {
  try {
    const raw = await readFile(archiveSettingFile(userDataDir), 'utf8');
    const saved = (JSON.parse(raw) as { archivePath?: unknown }).archivePath;
    const text = typeof saved === 'string' ? saved.trim() : '';
    if (!text) return { path: fallback, isDefault: true };
    const resolved = path.resolve(text);
    return { path: resolved, isDefault: resolved === path.resolve(fallback) };
  } catch {
    return { path: fallback, isDefault: true };
  }
}

/** 고른 폴더를 적어 둔다. 기본 위치를 고르면 설정 파일을 지워 「기본값」으로 되돌린다. */
export async function writeArchivePathSetting(userDataDir: string, archivePath: string, fallback: string): Promise<ArchivePathSetting> {
  const resolved = path.resolve(archivePath);
  if (resolved === path.resolve(fallback)) return clearArchivePathSetting(userDataDir, fallback);
  await mkdir(userDataDir, { recursive: true });
  await writeFile(archiveSettingFile(userDataDir), `${JSON.stringify({ archivePath: resolved }, null, 2)}
`, 'utf8');
  return { path: resolved, isDefault: false };
}

export async function clearArchivePathSetting(userDataDir: string, fallback: string): Promise<ArchivePathSetting> {
  await rm(archiveSettingFile(userDataDir), { force: true });
  return { path: path.resolve(fallback), isDefault: true };
}

function availablePort(start = 8765): Promise<number> {
  return new Promise((resolve, reject) => {
    const tryPort = (port: number) => {
      const probe = net.createServer();
      probe.once('error', () => port >= start + 20 ? reject(new Error('마케팅 엔진이 사용할 내부 포트를 찾지 못했습니다.')) : tryPort(port + 1));
      probe.once('listening', () => probe.close(() => resolve(port)));
      probe.listen(port, '127.0.0.1');
    };
    tryPort(start);
  });
}

function waitForHealth(port: number, child: ChildProcess, timeoutMs = 120_000): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let retryTimer: NodeJS.Timeout | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      if (retryTimer) clearTimeout(retryTimer);
      child.off('exit', onExit);
      child.off('error', onError);
      if (error) reject(error); else resolve();
    };
    const onExit = (code: number|null) => finish(new Error(`마케팅 엔진이 준비 전에 종료되었습니다${code === null ? '' : ` (코드 ${code})`}.`));
    const onError = () => finish(new Error('마케팅 엔진 프로세스를 시작하지 못했습니다.'));
    const deadlineTimer = setTimeout(() => finish(new Error('마케팅 엔진 준비 시간이 초과됐습니다.')), timeoutMs);
    const retry = () => {
      if (settled) return;
      retryTimer = setTimeout(check, 250);
    };
    const check = () => {
      if (settled) return;
      let requestFinished = false;
      const retryOnce = () => {
        if (requestFinished) return;
        requestFinished = true;
        retry();
      };
      const request = http.get(`http://127.0.0.1:${port}/health`, response => {
        response.resume();
        if (response.statusCode === 200) {
          requestFinished = true;
          finish();
        } else retryOnce();
      });
      request.once('error', retryOnce);
      request.setTimeout(1_000, () => request.destroy());
    };
    child.once('exit', onExit);
    child.once('error', onError);
    check();
  });
}

export function runtimeRoot(): string {
  const appRoot = app.getAppPath();
  const candidates = [path.join(appRoot, 'marketing'), path.join(process.resourcesPath, 'marketing')];
  const match = candidates.find(candidate => existsSync(path.join(candidate, 'engine', 'console_server.py')));
  if (!match) throw new Error('설치 리소스에서 마케팅 엔진을 찾지 못했습니다.');
  return match;
}

export function pythonExecutable(marketingRoot: string): { command: string; args: string[] } {
  // 개발 실행도 설치본과 같은 embeddable 런타임을 쓴다 — venv 로 돌리면 설치본에서만 터지는 결함
  // (._pth 가 스크립트 폴더를 경로에 안 넣음, 2026-09-13 기기별 진입가 종료코드 1)을 개발에서 못 본다.
  const embeddedRuntime = path.resolve(app.getAppPath(), '..', '..', '.runtime', 'marketing-embedded', 'python.exe');
  const developmentRuntime = path.resolve(app.getAppPath(), '..', '..', '.runtime', 'marketing-python', 'Scripts', 'python.exe');
  const candidates = [
    // 설치본에 동봉한 독립 런타임. venv 와 달리 만든 PC 의 파이썬을 참조하지 않는다.
    path.join(marketingRoot, 'runtime', 'python.exe'),
    path.join(marketingRoot, '.venv', 'Scripts', 'python.exe'),
    embeddedRuntime,
    developmentRuntime
  ];
  const match = candidates.find(existsSync);
  if (match) return { command: match, args: [] };
  return process.platform === 'win32' ? { command: 'py', args: ['-3'] } : { command: 'python3', args: [] };
}

/**
 * 엔진에 넘길 환경. 기준값(한도)은 금고에 있고, 여기서 환경변수로 실어 보낸다.
 * 엔진은 `.env` 대신 이 값을 읽으므로 화면에서 고친 값이 다음 실행부터 바로 쓰인다.
 */
/** 엔진이 쓰는 기준값만 추린 모양. 금고 타입 전체를 끌어오지 않는다. */
export type MarketingLimitEnv = {
  maxBid: number; maxMonthCost: number; bidBasis: string; monthlyBudget: number;
  // 광고그룹 하루 예산의 상한(2026-09-28). 엔진은 이 값을 넘는 그룹에 등록·생성하지 않는다.
  maxDailyBudget: number;
  // 사무소가 앱에서 광고 한도를 확정한 시각. 없으면 엔진이 모든 광고 쓰기를 막는다.
  adLimitsConfirmedAt: string | null;
  adPeriodDays: number; adPeriodStart: string | null; adPeriodBudget: number | null;
  // 조회 상한도 사무소가 정한다. 네이버 API 는 호출 수에 제한이 있고, 같은 키워드를
  // 하루에 몇 번씩 다시 묻는 것은 돈도 시간도 버리는 일이다.
  keywordCacheHours: number; keywordLookupsPerDay: number;
  // 「답변 적은 글」의 기준. 2 로 두면 후보가 거의 안 나와 기본은 5 다.
  kinFewAnswerMax: number;
};

export function serverEnvironment(values: MarketingCredentialValues, archivePath: string, limits?: MarketingLimitEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CHIYU_DESKTOP_SETTINGS: '1', CHIYU_EMBEDDED_HOST: '1', OUTPUT_DIR: archivePath };
  if (limits) {
    env.CHIYU_MAX_BID = String(limits.maxBid);
    env.CHIYU_MAX_MONTH_COST = String(limits.maxMonthCost);
    env.CHIYU_MAX_DAILY_BUDGET = String(limits.maxDailyBudget);
    env.CHIYU_AD_LIMITS_CONFIRMED = limits.adLimitsConfirmedAt ?? '';
    env.CHIYU_AD_PERIOD_DAYS = String(limits.adPeriodDays ?? 14);
    env.CHIYU_AD_PERIOD_START = limits.adPeriodStart ?? '';
    env.CHIYU_AD_PERIOD_BUDGET = limits.adPeriodBudget === null || limits.adPeriodBudget === undefined ? '' : String(limits.adPeriodBudget);
    env.CHIYU_BID_BASIS = limits.bidBasis;
    env.CHIYU_MONTHLY_BUDGET = String(limits.monthlyBudget);
    env.CHIYU_KEYWORD_CACHE_HOURS = String(limits.keywordCacheHours);
    env.CHIYU_KEYWORD_LOOKUPS_PER_DAY = String(limits.keywordLookupsPerDay);
    env.CHIYU_KIN_FEW_ANSWER_MAX = String(limits.kinFewAnswerMax);
  }
  for (const key of ['NAVER_API_KEY','NAVER_SECRET_KEY','NAVER_CUSTOMER_ID','NCP_APIGW_API_KEY_ID','NCP_APIGW_API_KEY','CHIYU_AD_CUSTOMER_ID','EXA_API_KEY'] as const) {
    env[key] = values[key] ?? '';
  }
  return env;
}

async function terminateTree(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || !child.pid) return;
  if (process.platform === 'win32') {
    await new Promise<void>(resolve => {
      const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.once('error', () => resolve());
      killer.once('exit', () => resolve());
    });
    return;
  }
  child.kill('SIGTERM');
}

export class MarketingRuntime {
  private child: ChildProcess | null = null;
  private port: number | null = null;
  private state: RuntimeStatus['state'] = 'stopped';
  private error = '';
  private queue: Promise<RuntimeStatus>;

  /**
   * `limits` 는 금고에서 기준값을 읽어 오는 함수다. 런타임이 금고를 직접 알면
   * 시험에서 금고를 통째로 세워야 하므로 함수 하나만 받는다. 없으면 예전대로 돈다.
   */
  constructor(readonly archivePath: string, private readonly credentials: MarketingCredentialStore,
              private readonly limits?: () => MarketingLimitEnv | null) {
    this.queue = Promise.resolve({ state: 'stopped', archivePath });
  }

  /** 엔진에 넘길 기준값. 읽지 못하면 넘기지 않는다 — 지어낸 값으로 광고를 걸지 않는다. */
  private limitEnv(): MarketingLimitEnv | undefined {
    try { return this.limits?.() ?? undefined; } catch { return undefined; }
  }

  async prepareArchive(): Promise<void> {
    await mkdir(this.archivePath, { recursive: true });
    const guide = path.join(this.archivePath, '아카이브_안내.txt');
    if (!existsSync(guide)) await writeFile(guide, [
      '치유 마케팅 데이터 아카이브', '',
      '이 폴더가 분석·지식iN·광고·성과 데이터의 단일 저장 위치입니다.',
      '앱 업데이트와 관계없이 위치가 바뀌지 않으며 예시 데이터는 실측 화면에 섞지 않습니다.'
    ].join('\r\n'), 'utf8');
  }

  status(): RuntimeStatus {
    return { state: this.state, ...(this.port ? { url: `http://127.0.0.1:${this.port}/?embedded=1` } : {}), archivePath: this.archivePath, ...(this.error ? { error: this.error } : {}) };
  }

  ensureStarted(): Promise<RuntimeStatus> {
    this.queue = this.queue.then(async () => this.state === 'ready' && this.child?.exitCode === null ? this.status() : this.start()).catch(async error => {
      this.state = 'error'; this.error = error instanceof Error ? error.message : String(error); await terminateTree(this.child); this.child = null; this.port = null; return this.status();
    });
    return this.queue;
  }

  async restart(): Promise<RuntimeStatus> {
    this.queue = this.queue.then(async () => { await this.stopInternal(); return this.start(); });
    return this.queue;
  }

  async checkConnections(values?: MarketingCredentialValues): Promise<Record<string, unknown>> {
    const root = runtimeRoot();
    const python = pythonExecutable(root);
    const credentials = values ?? await this.credentials.load();
    return new Promise(resolve => {
      const child = spawn(python.command, [...python.args, path.join(root, 'engine', 'check_connections.py')], {
        cwd: path.join(root, 'engine'), env: serverEnvironment(credentials, this.archivePath, this.limitEnv()), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
      });
      let output = ''; let diagnostics = ''; let settled = false;
      const finish = (value: Record<string, unknown>) => { if (settled) return; settled = true; clearTimeout(timeout); resolve(value); };
      const timeout = setTimeout(() => { child.kill(); finish({ ok: false, error: '연결 확인 시간이 초과됐습니다.' }); }, 65_000);
      child.stdout?.on('data', chunk => { if (output.length < 1_000_000) output += chunk.toString('utf8'); });
      child.stderr?.on('data', chunk => { if (diagnostics.length < 20_000) diagnostics += chunk.toString('utf8'); });
      child.once('error', () => finish({ ok: false, error: '연결 확인 프로세스를 시작하지 못했습니다.' }));
      child.once('exit', code => {
        try { finish(JSON.parse(output.trim()) as Record<string, unknown>); }
        catch { finish({ ok: false, error: code === null ? '연결 확인 시간이 초과됐습니다.' : '연결 확인 결과를 읽지 못했습니다.', ...(diagnostics ? { detail: '진단 프로세스 오류가 기록됐습니다.' } : {}) }); }
      });
    });
  }

  async stop(): Promise<void> { await this.queue.catch(() => undefined); await this.stopInternal(); }

  private async start(): Promise<RuntimeStatus> {
    this.state = 'starting'; this.error = '';
    await this.prepareArchive();
    const root = runtimeRoot();
    const python = pythonExecutable(root);
    const port = await availablePort();
    const values = await this.credentials.load();
    const child = spawn(python.command, [...python.args, path.join(root, 'engine', 'console_server.py'), '--port', String(port)], {
      cwd: path.join(root, 'engine'), env: serverEnvironment(values, this.archivePath, this.limitEnv()), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    this.child = child; this.port = port;
    let diagnostics = '';
    child.stdout?.on('data', chunk => process.stdout.write(chunk));
    child.stderr?.on('data', chunk => { if (diagnostics.length < 8_000) diagnostics += chunk.toString('utf8'); process.stderr.write(chunk); });
    child.once('exit', code => {
      if (this.child !== child) return;
      this.child = null; this.port = null;
      if (this.state !== 'stopped') { this.state = 'error'; this.error = `마케팅 엔진이 종료되었습니다${code === null ? '' : ` (코드 ${code})`}.${diagnostics ? ' 진단 로그를 확인해 주세요.' : ''}`; }
    });
    child.once('error', error => { if (this.child === child) { this.state = 'error'; this.error = error.message; } });
    await waitForHealth(port, child);
    this.state = 'ready';
    return this.status();
  }

  private async stopInternal(): Promise<void> {
    const child = this.child;
    this.child = null; this.port = null; this.state = 'stopped'; this.error = '';
    await terminateTree(child);
  }
}
