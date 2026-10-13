import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Claude Code CLI 연결 — 노무사님 계정으로 로그인시키는 통로.
 *
 * 🔴 이 파일은 로그인을 **대신 하지 않는다.**
 *    Anthropic 약관은 제3자 앱이 Claude 계정 자격증명·세션 토큰을 수집·저장·중개하는 것을
 *    금지하고("sign-in to a Claude account must complete through Anthropic's own flow"),
 *    대신 **미수정 Claude Code 바이너리에 사용자가 자기 구독으로 로그인하는 것**은
 *    명시적으로 허용한다. 그래서 우리가 하는 일은 `claude auth ...` 프로세스를 띄우고
 *    그 결과를 읽는 것뿐이다.
 *
 *    토큰은 Claude Code 가 %USERPROFILE%\.claude\.credentials.json 에 스스로 보관한다.
 *    이 파일도, 개인금고도 그 값을 읽거나 복사하지 않는다.
 *
 * 참고: code.claude.com/docs/en/legal-and-compliance · /docs/en/authentication
 */

export type ClaudeCliStatus = {
  installed: boolean;
  path?: string;
  version?: string;
  loggedIn: boolean;
  authMethod?: string;
  apiProvider?: string;
  /** 어느 계정으로 로그인돼 있나. 초안 팝업이 「이 계정으로 씁니다」를 보여 주는 데 쓴다. */
  account?: string;
  subscription?: string;
  busy?: 'login' | 'install' | null;
  error?: string;
};

/**
 * 초안을 맡길 수 있는 모델. CLI `--model` 은 별칭을 받는다(2026-09-18 `claude --help` 실측:
 * 「'fable', 'opus', or 'sonnet'」). 최상위 모델(fable)은 올리지 않는다 — 초안 한 장에 쓸 일이 아니다.
 */
const CLAUDE_DRAFT_MODELS = ['opus', 'sonnet'] as const;

export const DEFAULT_CLAUDE_DRAFT_MODEL = 'opus';

/** 화면이 보낸 모델 이름을 그대로 넘기지 않는다 — 위 목록에 있는 것만 CLI 로 간다. */
export function resolveDraftModel(requested: unknown): string {
  const wanted = typeof requested === 'string' ? requested.trim() : '';
  return CLAUDE_DRAFT_MODELS.some(model => model === wanted) ? wanted : DEFAULT_CLAUDE_DRAFT_MODEL;
}

const INSTALL_COMMAND = 'irm https://claude.ai/install.ps1 | iex';

/**
 * 인증 우선순위에서 환경변수 자격증명(3~5위)이 구독 로그인(7위)을 덮는다.
 * 목적이 "노무사님 구독으로 로그인"이므로 환경에 남은 키를 걷어내고 CLI 를 부른다.
 * 그러지 않으면 마케팅용 키가 생긴 날부터 로그인이 조용히 무시된다.
 */
function cliEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  delete env.ANTHROPIC_PROFILE;
  return env;
}

function candidatePaths(): string[] {
  const home = os.homedir();
  if (process.platform !== 'win32') return [path.join(home, '.local', 'bin', 'claude')];
  const localAppData = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
  return [
    path.join(home, '.local', 'bin', 'claude.exe'),
    path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'claude.exe')
  ];
}

type Captured = { code: number | null; stdout: string; stderr: string };
type CaptureOptions = { sanitize?: boolean; stdin?: string; cwd?: string };

function capture(command: string, args: string[], timeoutMs: number, options: CaptureOptions | boolean = {}): Promise<Captured> {
  const { sanitize = true, stdin, cwd } = typeof options === 'boolean' ? { sanitize: options } as CaptureOptions : options;
  return new Promise(resolve => {
    const child = spawn(command, args, {
      windowsHide: true,
      env: sanitize ? cliEnvironment() : process.env,
      ...(cwd ? { cwd } : {})
    });
    if (stdin !== undefined) {
      child.stdin?.on('error', () => { /* 프로세스가 먼저 끝나면 무시한다 */ });
      child.stdin?.end(stdin);
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(null);
    }, timeoutMs);
    child.stdout?.on('data', chunk => { stdout += String(chunk); });
    child.stderr?.on('data', chunk => { stderr += String(chunk); });
    child.once('error', () => finish(null));
    child.once('close', finish);
  });
}

/** 실행파일을 찾는다. 표준 설치 경로 → PATH 순. 없으면 null. */
export async function locateCli(): Promise<string | null> {
  const direct = candidatePaths().find(existsSync);
  if (direct) return direct;
  const finder = process.platform === 'win32' ? 'where.exe' : 'which';
  const found = await capture(finder, ['claude'], 5_000, false);
  if (found.code !== 0) return null;
  const first = found.stdout.split(/\r?\n/).map(line => line.trim()).find(line => line.length > 0);
  return first && existsSync(first) ? first : null;
}

/**
 * 사용자가 직접 상호작용해야 하는 명령(브라우저 로그인·설치)은 **별도 콘솔 창**으로 띄운다.
 * 창을 숨기면 "Paste code here if prompted" 같은 프롬프트에서 막히고, 그 프롬프트는
 * Anthropic 자체 플로우의 일부라 우리가 대신 처리해서도 안 된다.
 */
function openConsole(command: string, args: string[], cwd?: string): void {
  const base = { detached: true, stdio: 'ignore' as const, env: cliEnvironment(), ...(cwd ? { cwd } : {}) };
  if (process.platform !== 'win32') {
    spawn(command, args, base).unref();
    return;
  }
  // start 의 첫 인자는 창 제목이다. 빈 제목을 주지 않으면 경로가 제목으로 먹힌다.
  const child = spawn('cmd.exe', ['/c', 'start', '치유 AI 작업실', command, ...args], { ...base, windowsHide: false });
  child.unref();
}

/** Windows 코드서명 확인. 우리가 실행을 유도한 파일이 진짜 Anthropic 것인지 본다. */
export async function verifySignature(executable: string): Promise<{ valid: boolean; subject: string; status: string }> {
  if (process.platform !== 'win32') return { valid: true, subject: '', status: 'skipped' };
  const script =
    `$s = Get-AuthenticodeSignature -LiteralPath '${executable.replace(/'/g, "''")}'; ` +
    `[pscustomobject]@{ status = $s.Status.ToString(); subject = "$($s.SignerCertificate.Subject)" } | ConvertTo-Json -Compress`;
  const result = await capture('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 20_000, false);
  try {
    const parsed = JSON.parse(result.stdout.trim()) as { status?: string; subject?: string };
    const status = parsed.status ?? 'unknown';
    const subject = parsed.subject ?? '';
    return { valid: status === 'Valid' && /Anthropic/i.test(subject), subject, status };
  } catch {
    return { valid: false, subject: '', status: 'unreadable' };
  }
}

let busy: 'login' | 'install' | null = null;

/** `claude auth status --json` 을 읽는다. 미설치·미로그인도 오류가 아니라 상태다. */
export async function readStatus(): Promise<ClaudeCliStatus> {
  const executable = await locateCli();
  if (!executable) return { installed: false, loggedIn: false, busy };

  const [status, version] = await Promise.all([
    capture(executable, ['auth', 'status', '--json'], 30_000),
    capture(executable, ['--version'], 15_000)
  ]);

  const versionText = version.stdout.trim().split(/\r?\n/)[0] ?? '';
  const base: ClaudeCliStatus = {
    installed: true,
    path: executable,
    loggedIn: false,
    busy,
    ...(versionText ? { version: versionText } : {})
  };

  if (status.code !== 0 && !status.stdout.trim()) {
    return { ...base, error: status.stderr.trim() || 'Claude Code 인증 상태를 읽지 못했습니다.' };
  }
  try {
    // 🔬 2026-09-18 실측(claude 2.1.276): loggedIn·authMethod·apiProvider·email·subscriptionType 이 온다.
    //    email·subscriptionType 은 「어느 계정으로 쓰고 있나」를 화면에 보여 주기 위해서만 읽고 저장하지 않는다.
    const parsed = JSON.parse(status.stdout.trim()) as {
      loggedIn?: boolean; authMethod?: string; apiProvider?: string; email?: string; subscriptionType?: string;
    };
    return {
      ...base,
      loggedIn: parsed.loggedIn === true,
      ...(parsed.authMethod ? { authMethod: parsed.authMethod } : {}),
      ...(parsed.apiProvider ? { apiProvider: parsed.apiProvider } : {}),
      ...(parsed.email ? { account: parsed.email } : {}),
      ...(parsed.subscriptionType ? { subscription: parsed.subscriptionType } : {})
    };
  } catch {
    return { ...base, error: 'Claude Code 인증 상태 형식을 알아보지 못했습니다.' };
  }
}

/** /LOGIN — Claude 구독 계정으로. 로그인 화면·브라우저·토큰 저장은 전부 Claude Code 가 한다. */
export async function startLogin(): Promise<ClaudeCliStatus> {
  const executable = await locateCli();
  if (!executable) {
    return { installed: false, loggedIn: false, error: 'Claude Code 가 아직 설치되지 않았습니다. 먼저 /설치 를 실행해 주세요.' };
  }
  const signature = await verifySignature(executable);
  if (!signature.valid) {
    return {
      installed: true,
      path: executable,
      loggedIn: false,
      error: `실행파일 서명을 확인하지 못했습니다 (${signature.status}). 설치를 다시 진행해 주세요.`
    };
  }
  busy = 'login';
  openConsole(executable, ['auth', 'login', '--claudeai']);
  const current = await readStatus();
  return { ...current, busy: 'login' };
}

/** /LOGOUT — 저장된 로그인을 Claude Code 가 지운다. */
export async function startLogout(): Promise<ClaudeCliStatus> {
  const executable = await locateCli();
  if (!executable) return { installed: false, loggedIn: false };
  await capture(executable, ['auth', 'logout'], 60_000);
  busy = null;
  return readStatus();
}

/** 최초 1회 설치. 공식 설치 절차를 콘솔 창으로 그대로 보여 준다. */
export async function startInstall(): Promise<ClaudeCliStatus> {
  if (process.platform !== 'win32') {
    return { installed: false, loggedIn: false, error: '자동 설치는 Windows 에서만 지원합니다.' };
  }
  busy = 'install';
  openConsole('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-NoExit', '-Command', INSTALL_COMMAND]);
  return { installed: false, loggedIn: false, busy: 'install' };
}

/** 설치·로그인 창이 끝난 뒤 화면이 다시 물어볼 때 진행 표시를 내린다. */
export function clearBusy(): void {
  busy = null;
}

// ── 작업실 ────────────────────────────────────────────────────────────────

/**
 * 작업실 꾸러미(계약 §16.1) — 지침·스킬·지식·양식을 앱이 소유하고 매번 새로 깐다.
 *
 * AI 가 보는 것은 작업 폴더뿐이다. 그래서 지침(CLAUDE.md)·스킬(`.claude/skills`)·
 * 지식·양식을 저장소 `marketing/agent-kit/` 에 두고 실행할 때마다 폴더째 복사한다.
 * 사무소가 고쳐도 다음 실행 때 되돌아온다 — 예외는 `사무소_메모.md` 한 장뿐이다.
 */
export const KIT_DIR_NAME = 'agent-kit';

/** 사무소가 고쳐 쓰는 단 하나의 파일. 있으면 덮지 않는다. */
export const OFFICE_MEMO_FILE = '사무소_메모.md';

/**
 * 꾸러미에서 뺀 파일. 폴더째 복사는 지우지 않으므로, 옛 작업 폴더에 남은 것을 깔 때마다 치운다.
 * 2026-10 당근·밴드를 걷어내면서 `플레이스_당근_밴드.md` 를 `플레이스.md` 로 줄였다 — 옛 파일이 남으면 AI 가 당근·밴드를 다시 권한다.
 */
export const RETIRED_KIT_FILES: readonly string[] = [path.join('지식', '플레이스_당근_밴드.md')];

/**
 * 설정 출처를 작업 폴더로 묶는다(계약 §16.2). 대화·터미널 두 경로에 같이 붙인다.
 *
 * 🔬 2026-09-13 실측(claude 2.1.269, 스크래치 폴더에 표식 CLAUDE.md·표식 스킬을 두고 `-p` 4회):
 *  - `--setting-sources project` — 폴더 CLAUDE.md 읽음(「호랑이」 규칙 그대로 답함) ·
 *    폴더 스킬 읽음(「표식」) · 이 컴퓨터 사용자의 스킬·플러그인은 목록에 없음.
 *  - `--restricted` — 폴더 CLAUDE.md 도 스킬도 **못 읽었다**("첫 도구 호출 전에…"라는 엉뚱한
 *    규칙을 답하고 스킬 목록에 「표식」이 없었다). 도움말대로 프로젝트 설정까지 무시하므로 쓰지 않는다.
 *
 * ⚠️ 남는 구멍: `--setting-sources project` 로도 사용자의 `~/.claude/CLAUDE.md` **본문 3줄은
 *    실려 온다**(실측으로 원문을 그대로 되뱉었다). 다만 그 파일이 `@import` 하는 실제 행동지침
 *    본문은 펼쳐지지 않는다(그 문서의 고유 낱말이 답에 없었다). 그래서 꾸러미 `CLAUDE.md`
 *    머리에 「이 폴더 밖 지침은 따르지 않는다」를 못 박아 둔다.
 */
const WORKSPACE_ONLY_SETTINGS = ['--setting-sources', 'project'] as const;

export type KitCopyStep = { file: string; action: 'write' | 'keep'; reason: string };

/**
 * 복사 계획 — 어느 파일을 쓰고 어느 파일을 건너뛰나.
 *
 * 순수 함수로 둔 이유: 「덮어쓰기가 맞나, 메모가 보존되나」는 파일을 만들지 않고도
 * 시험이 볼 수 있어야 한다(계약 §16.4).
 *
 * 규칙 셋:
 * - 꾸러미 파일은 **파일 단위로 덮어쓴다.** 앱이 소유하는 지침이라 사무소 수정본이 남으면 안 된다.
 * - `사무소_메모.md` 는 **없을 때만** 만들고 있으면 그대로 둔다.
 * - 꾸러미에서 사라진 옛 파일은 **지우지 않는다.** 작업 폴더에는 사무소 산출물이 섞여 있다.
 */
export function planKitCopy(
  kitFiles: readonly string[],
  existsInWorkspace: (relative: string) => boolean
): KitCopyStep[] {
  return [...kitFiles].sort().map(file => {
    if (path.basename(file) !== OFFICE_MEMO_FILE) {
      return { file, action: 'write', reason: '앱이 소유하는 파일이라 매번 새로 깝니다.' };
    }
    return existsInWorkspace(file)
      ? { file, action: 'keep', reason: '사무소가 쓰는 파일이라 그대로 둡니다.' }
      : { file, action: 'write', reason: '사무소 메모가 아직 없어 처음 만듭니다.' };
  });
}

/** 꾸러미 폴더의 파일을 상대경로로 모두 모은다(하위 폴더와 `.claude` 같은 숨은 폴더 포함). */
async function collectKitFiles(root: string, current = ''): Promise<string[]> {
  const entries = await readdir(path.join(root, current), { withFileTypes: true });
  const found: string[] = [];
  for (const entry of entries) {
    const relative = current ? path.join(current, entry.name) : entry.name;
    if (entry.isDirectory()) found.push(...await collectKitFiles(root, relative));
    else if (entry.isFile()) found.push(relative);
  }
  return found;
}

export type KitInstall = { installed: boolean; kitDir?: string; written: number; kept: number; error?: string };

/**
 * 꾸러미를 작업 폴더에 깐다. 못 깔면 **사유를 돌려준다** — 조용히 넘어가면
 * 지침 없는 폴더에서 AI 가 돌고, 그 사실을 아무도 모른다.
 */
export async function installKit(cwd: string, kitDir?: string): Promise<KitInstall> {
  if (!kitDir) return { installed: false, written: 0, kept: 0, error: '작업실 꾸러미 위치를 알지 못해 지침을 깔지 못했습니다.' };
  if (!existsSync(kitDir)) return { installed: false, kitDir, written: 0, kept: 0, error: `작업실 꾸러미 폴더를 찾지 못했습니다: ${kitDir}` };
  const files = await collectKitFiles(kitDir);
  if (files.length === 0) return { installed: false, kitDir, written: 0, kept: 0, error: `작업실 꾸러미가 비어 있습니다: ${kitDir}` };
  const plan = planKitCopy(files, relative => existsSync(path.join(cwd, relative)));
  let written = 0;
  let kept = 0;
  for (const step of plan) {
    if (step.action === 'keep') { kept += 1; continue; }
    const target = path.join(cwd, step.file);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(kitDir, step.file), target);
    written += 1;
  }
  for (const retired of RETIRED_KIT_FILES) await rm(path.join(cwd, retired), { force: true });
  return { installed: true, kitDir, written, kept };
}

/**
 * 마케팅 자료를 읽는 MCP 서버. 도구는 전부 읽기 전용이라 자동 허용한다 —
 * 광고를 등록·중지하는 도구는 서버가 아예 내지 않는다(mcp_server.py 머리말).
 */
export const MARKETING_MCP_NAME = 'chiyu-marketing';
export const MARKETING_MCP_TOOLS = [
  'keyword_search', 'keyword_summary', 'performance_summary',
  'knowledge_notes', 'output_files', 'scoring_method', 'ad_copy_draft',
  // 화면의 「오늘」·키워드 탭과 같은 값을 에이전트도 본다
  'today_decisions', 'channel_plan', 'content_queue',
  // 사무소 비식별 지표와 키워드 통계(2026-09-12)
  'office_metrics', 'keyword_stats',
  // 키워드 한 건의 근거·지식iN 기회·광고 등록 원장(2026-09-13, 계약 §3.5)
  'keyword_detail', 'kin_opportunities', 'ad_registry',
  // 새벽 수집이 만든 지식iN 답변 대기열(2026-09-13, 계약 §15.3)
  'kin_queue',
  // 화면의 실행 제안·목적별 추천·알림을 컨설턴트도 같은 값으로 본다(2026-09-14, 누락 보완)
  'actions', 'recommendations', 'alerts',
  // 네이버 공개 자료 읽기와 사무소 메모(2026-09-13, 계약 §16.3) — 전부 읽기 전용이다
  'naver_search', 'kin_question', 'blog_doc_count', 'search_trend', 'office_memo',
  // 서버에는 있었지만 허용 목록에서 빠져 dontAsk 모드에서 조용히 거부되던 둘(2026-10-13) — 둘 다 계산만 하고 네이버를 부르지 않는다
  'keyword_filters', 'budget_plan'
].map(tool => `mcp__${MARKETING_MCP_NAME}__${tool}`);

export type McpSpec = { command: string; args: string[]; env?: Record<string, string> };

function mcpConfigPath(cwd: string): string {
  return path.join(cwd, '.mcp.json');
}

/**
 * 작업 폴더를 만들고 꾸러미와 MCP 설정을 깔아 둔다.
 *
 * 지침·스킬·지식·양식은 꾸러미(`agent-kit`)가 통째로 깐다 — 앱이 소유하므로 매번 덮어쓴다.
 * MCP 설정도 매번 다시 쓴다 — 설치 경로가 바뀌면 서버를 못 찾기 때문이다.
 */
export async function ensureWorkspace(cwd: string, mcp?: McpSpec, kitDir?: string): Promise<{ path: string; guide: string; mcp: boolean; kit: KitInstall }> {
  await mkdir(cwd, { recursive: true });
  const guide = path.join(cwd, 'CLAUDE.md');
  const kit = await installKit(cwd, kitDir);
  if (kit.error) console.warn('[chiyu] 작업실 꾸러미를 깔지 못했습니다:', kit.error);
  if (mcp) {
    const config = {
      mcpServers: {
        [MARKETING_MCP_NAME]: {
          type: 'stdio',
          command: mcp.command,
          args: mcp.args,
          ...(mcp.env ? { env: mcp.env } : {})
        }
      }
    };
    await writeFile(mcpConfigPath(cwd), `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  }
  return { path: cwd, guide, mcp: Boolean(mcp), kit };
}

/**
 * 작업실 터미널을 연다. 실제 Claude Code 가 이 폴더를 작업공간으로 삼아 열린다.
 *
 * 터미널도 `ask()` 와 같은 지침 아래 돌아야 하므로 꾸러미를 깔고 설정 출처를 폴더로 묶는다.
 */
export async function openWorkspaceTerminal(cwd: string, kitDir?: string): Promise<{ ok: boolean; path?: string; error?: string }> {
  const executable = await locateCli();
  if (!executable) return { ok: false, error: 'Claude Code 가 설치되지 않았습니다. 먼저 설치해 주세요.' };
  const signature = await verifySignature(executable);
  if (!signature.valid) return { ok: false, error: `실행파일 서명을 확인하지 못했습니다 (${signature.status}).` };
  const workspace = await ensureWorkspace(cwd, undefined, kitDir);
  openConsole(executable, [...WORKSPACE_ONLY_SETTINGS], workspace.path);
  return { ok: true, path: workspace.path };
}

// ── 대화 ──────────────────────────────────────────────────────────────────

export type AskResult = {
  ok: boolean;
  text?: string;
  sessionId?: string;
  costUsd?: number;
  blocked?: string[];
  error?: string;
};

/**
 * 클라우드로 나가기 전에 거르는 것. 문서가 아니라 코드가 막는다.
 *
 * 치유 AI 는 마케팅만 맡는다. 마케팅 조언에 필요한 것은 「요양보호사 어깨 5건 중 승인 4건」
 * 같은 집계이지 「김○○님」이 아니다. 실명을 보내도 답이 좋아지지 않으면서 위험만 남으므로
 * 고객을 가리키는 것은 전부 막는다(2026-09-09 대표님 판정).
 *
 * 사람 이름은 문자열만으로 가릴 수 없어서 호칭이 붙은 꼴만 잡는다. 오탐이면 사용자가 문구를
 * 고치면 되지만, 놓치면 되돌릴 수 없다.
 */
const OUTBOUND_GUARDS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: '주민등록번호', pattern: /\d{6}\s*[-–]\s*[1-4]\d{6}/ },
  { label: '휴대전화 번호', pattern: /01[016-9][-–\s]?\d{3,4}[-–\s]?\d{4}/ },
  { label: '일반 전화번호', pattern: /0(2|3[1-3]|4[1-4]|5[1-5]|6[1-4])[-–\s]?\d{3,4}[-–\s]?\d{4}/ },
  { label: '계좌번호로 보이는 숫자', pattern: /\d{2,6}[-–]\d{2,6}[-–]\d{2,7}/ },
  { label: '이메일 주소', pattern: /[\w.+-]+@[\w-]+\.[\w.-]+/ },
  { label: '고객 실명으로 보이는 표현', pattern: /[가-힣]{2,4}\s*(씨|님|재해자|의뢰인)(?![\w가-힣])/ }
];

export function screenOutbound(text: string): string[] {
  return OUTBOUND_GUARDS.filter(guard => guard.pattern.test(text)).map(guard => guard.label);
}

/**
 * 세 줄만 남긴다(계약 §16.2) — 역할 한 줄, 경계 한 줄, 「CLAUDE.md 를 먼저 읽는다」 한 줄.
 *
 * 나머지 규칙(사무소·전략·할 수 있는 일·일하는 순서·넘지 않는 선·말투)은 전부 꾸러미
 * `agent-kit/CLAUDE.md` 로 옮겼다. 두 군데에 같은 규칙을 두면 한쪽만 고쳐지고, 매 호출마다
 * 같은 문단의 토큰을 다시 낸다. 작업 폴더 지침이 SSOT 다.
 */
const SYSTEM_PROMPT = [
  '당신은 산업재해·직업병 전문 노무사 사무소(노동법률사무소 치유)의 마케팅을 맡은 법률 서비스 마케팅 20년차 컨설팅 대표입니다.',
  '개별 고객의 사건을 상담·판단하지 않고, 읽고 쓰는 것은 지금 작업 폴더 안과 MCP 도구뿐이며, 확인하지 않은 수치를 지어내지 않습니다.',
  '답하기 전에 작업 폴더의 CLAUDE.md 를 먼저 읽고 그 지침만 따릅니다 — 이 컴퓨터의 다른 폴더·개인 지침은 이 일에 적용하지 않습니다.'
].join('\n');

// 셸과 바깥 세상은 막는다. 파일은 작업 폴더 안에서만 다루므로 열어 둔다 —
// 초안을 파일로 남기는 것이 이 도구의 일이기 때문이다.
const DENIED_TOOLS = ['Bash', 'KillShell', 'WebFetch', 'WebSearch', 'NotebookEdit'];
const ALLOWED_TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'TodoWrite'];

/**
 * 한 번 묻고 한 번 답받는다. 로그인한 자격증명을 Claude Code 가 그대로 쓰므로
 * 이 앱은 키를 알 필요가 없다.
 *
 * 파일을 고치거나 셸을 여는 도구는 뺀다 — 이 컴퓨터에는 사건 금고가 있다.
 */
export async function ask(prompt: string, options: { sessionId?: string; cwd?: string; model?: string } = {}): Promise<AskResult> {
  const question = prompt.trim();
  if (!question) return { ok: false, error: '물어볼 내용을 적어 주세요.' };

  const blocked = screenOutbound(question);
  if (blocked.length > 0) {
    return { ok: false, blocked, error: '보내기 전에 걸렀습니다. 아래 내용이 들어 있어 클라우드로 내보내지 않았습니다.' };
  }

  const executable = await locateCli();
  if (!executable) return { ok: false, error: 'Claude Code 가 설치되지 않았습니다. /INSTALL 을 먼저 실행해 주세요.' };

  const args = [
    '-p',
    '--output-format', 'json',
    '--permission-mode', 'dontAsk',
    '--disallowedTools', ...DENIED_TOOLS,
    '--append-system-prompt', SYSTEM_PROMPT,
    '--model', options.model ?? 'opus'
  ];
  // 작업 폴더에 MCP 설정이 있으면 마케팅 자료 도구를 붙인다.
  // dontAsk 모드에서는 MCP 도구도 기본 거부되므로 읽기 전용 도구를 이름으로 허용한다.
  const allowed = [...ALLOWED_TOOLS];
  if (options.cwd && existsSync(path.join(options.cwd, '.mcp.json'))) {
    args.push('--mcp-config', path.join(options.cwd, '.mcp.json'));
    allowed.push(...MARKETING_MCP_TOOLS);
  }
  // 🔴 이 컴퓨터 사용자의 전역 MCP 서버(검색·브라우저 도구 등)를 **물지 않는다** (2026-09-13 실사고).
  //    전역 서버까지 전부 연결하느라 첫 응답 전에 2분 넘게 걸렸고, 모델은 그 도구들을 쓰려다
  //    «허용 안 됨»을 거듭 받으며 5분 상한에 걸려 답을 못 냈다. 마케팅 자료 도구만 붙인다.
  args.push('--strict-mcp-config');
  // 🔴 지침·스킬도 작업 폴더 것만 문다(계약 §16.2 · 실측은 WORKSPACE_ONLY_SETTINGS 주석).
  args.push(...WORKSPACE_ONLY_SETTINGS);
  args.push('--allowedTools', ...allowed);
  if (options.sessionId) args.push('--resume', options.sessionId);

  const result = await capture(executable, args, 300_000, {
    stdin: question,
    ...(options.cwd ? { cwd: options.cwd } : {})
  });

  if (!result.stdout.trim()) {
    const reason = result.stderr.trim();
    return { ok: false, error: reason || (result.code === null ? '응답이 오지 않아 5분 만에 끊었습니다.' : 'AI 응답을 받지 못했습니다.') };
  }
  try {
    const parsed = JSON.parse(result.stdout.trim()) as {
      result?: string; session_id?: string; is_error?: boolean; total_cost_usd?: number; subtype?: string;
    };
    if (parsed.is_error) {
      return { ok: false, error: parsed.result || `AI 가 응답을 마치지 못했습니다 (${parsed.subtype ?? '원인 미상'}).` };
    }
    return {
      ok: true,
      text: parsed.result ?? '',
      ...(parsed.session_id ? { sessionId: parsed.session_id } : {}),
      ...(typeof parsed.total_cost_usd === 'number' ? { costUsd: parsed.total_cost_usd } : {})
    };
  } catch {
    return { ok: false, error: 'AI 응답 형식을 알아보지 못했습니다.' };
  }
}

export const CLAUDE_INSTALL_COMMAND = INSTALL_COMMAND;
