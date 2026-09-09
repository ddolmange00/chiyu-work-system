import { app } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { MarketingCredentialStore, MarketingCredentialValues } from './marketingCredentials.js';

type RuntimeStatus = { state: 'stopped'|'starting'|'ready'|'error'; url?: string; archivePath: string; error?: string };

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
  const developmentRuntime = path.resolve(app.getAppPath(), '..', '..', '.runtime', 'marketing-python', 'Scripts', 'python.exe');
  const candidates = [
    // 설치본에 동봉한 독립 런타임. venv 와 달리 만든 PC 의 파이썬을 참조하지 않는다.
    path.join(marketingRoot, 'runtime', 'python.exe'),
    path.join(marketingRoot, '.venv', 'Scripts', 'python.exe'),
    developmentRuntime
  ];
  const match = candidates.find(existsSync);
  if (match) return { command: match, args: [] };
  return process.platform === 'win32' ? { command: 'py', args: ['-3'] } : { command: 'python3', args: [] };
}

function serverEnvironment(values: MarketingCredentialValues, archivePath: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CHIYU_DESKTOP_SETTINGS: '1', CHIYU_EMBEDDED_HOST: '1', OUTPUT_DIR: archivePath };
  for (const key of ['NAVER_API_KEY','NAVER_SECRET_KEY','NAVER_CUSTOMER_ID','NCP_APIGW_API_KEY_ID','NCP_APIGW_API_KEY','CHIYU_AD_CUSTOMER_ID'] as const) {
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

  constructor(readonly archivePath: string, private readonly credentials: MarketingCredentialStore) {
    this.queue = Promise.resolve({ state: 'stopped', archivePath });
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
        cwd: path.join(root, 'engine'), env: serverEnvironment(credentials, this.archivePath), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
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
      cwd: path.join(root, 'engine'), env: serverEnvironment(values, this.archivePath), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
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
