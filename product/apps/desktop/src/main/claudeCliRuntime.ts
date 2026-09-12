import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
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
  busy?: 'login' | 'install' | null;
  error?: string;
};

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
    const parsed = JSON.parse(status.stdout.trim()) as {
      loggedIn?: boolean; authMethod?: string; apiProvider?: string;
    };
    return {
      ...base,
      loggedIn: parsed.loggedIn === true,
      ...(parsed.authMethod ? { authMethod: parsed.authMethod } : {}),
      ...(parsed.apiProvider ? { apiProvider: parsed.apiProvider } : {})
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
 * 작업실 지침. Claude Code 는 작업 폴더의 CLAUDE.md 를 스스로 읽으므로,
 * 이 파일 한 장이 터미널·대화 양쪽의 기본 지침이 된다.
 *
 * 이미 있으면 덮지 않는다 — 사무소가 고쳐 쓰는 파일이다.
 */
const WORKSPACE_GUIDE = `# 치유 마케팅 작업실

이 폴더는 노동법률사무소 치유의 마케팅 산출물이 쌓이는 곳입니다.
여기서 도는 AI 는 **마케팅 조언자**이며, 사건 판단을 하지 않습니다.

## 사무소

산업재해·직업병 전문 노무사 사무소입니다. 고객은 전국의 산재 근로자와 유족이고,
건설·제조·조선 종사자, 요양보호사, 조리원, 청소원, 배달기사가 주요 고객군입니다.
채널은 네이버 블로그·스마트플레이스·파워링크입니다.

## 전략

대표 키워드(\`산재 노무사\`)는 대형 법인이 선점했으므로 피합니다.
질병·직종이 붙은 롱테일(\`회전근개파열 산재 인정\`, \`요양보호사 허리디스크 산재\`)을 분산해서 잡고,
그중 **불승인·재심사 계열**을 최우선으로 봅니다. 이미 거절당한 사람이 곧 상담 수요입니다.

## 이 폴더의 자료

키워드 발굴 엑셀, 성과 리포트, 수집 결과가 이 폴더와 하위 폴더에 있습니다.
숫자를 말할 때는 **파일에서 실제로 읽은 값**만 씁니다. 없으면 없다고 말합니다.
기준과 방법은 \`마케팅_플레이북.md\`, 사무소 집계는 \`사무소_지표.json\` 에 있습니다(앱이 매번 새로 씁니다).

검색량 \`9\` 나 \`18\` 은 "월 9회"가 아니라 **"네이버가 값을 가렸다 = 모른다"** 는 뜻입니다.
\`참고\` 등급도 "가치가 낮다"가 아니라 "실측 근거가 없다"는 뜻입니다.

## 넘지 않는 선

- 광고·콘텐츠 문구에 승인 보장, 성공률 단정, \`100%\` 같은 과장을 쓰지 않습니다
  (표시광고법 제3조, 공인노무사법 제13조·제27조의2).
- 개별 사건의 승인 가능성을 예측하거나 확률로 말하지 않습니다. 노무사의 판단입니다.
- 고객 실명·연락처·주민등록번호·재해 경위를 이 폴더에 두지 않습니다.
- 확인하지 않은 수치를 지어내지 않습니다.

## 말투

한국어 존댓말. 사무소가 바로 쓸 수 있게 구체적으로. 근거가 된 파일명을 함께 적습니다.
`;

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
  'office_metrics', 'keyword_stats'
].map(tool => `mcp__${MARKETING_MCP_NAME}__${tool}`);

export type McpSpec = { command: string; args: string[]; env?: Record<string, string> };

function mcpConfigPath(cwd: string): string {
  return path.join(cwd, '.mcp.json');
}

/**
 * 작업 폴더를 만들고 지침과 MCP 설정을 깔아 둔다.
 *
 * 지침(CLAUDE.md)은 이미 있으면 손대지 않는다 — 사무소가 고쳐 쓰는 파일이다.
 * MCP 설정은 반대로 매번 다시 쓴다 — 설치 경로가 바뀌면 서버를 못 찾기 때문이다.
 */
export async function ensureWorkspace(cwd: string, mcp?: McpSpec): Promise<{ path: string; guide: string; mcp: boolean }> {
  await mkdir(cwd, { recursive: true });
  const guide = path.join(cwd, 'CLAUDE.md');
  if (!existsSync(guide)) await writeFile(guide, WORKSPACE_GUIDE, 'utf8');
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
  return { path: cwd, guide, mcp: Boolean(mcp) };
}

/** 작업실 터미널을 연다. 실제 Claude Code 가 이 폴더를 작업공간으로 삼아 열린다. */
export async function openWorkspaceTerminal(cwd: string): Promise<{ ok: boolean; path?: string; error?: string }> {
  const executable = await locateCli();
  if (!executable) return { ok: false, error: 'Claude Code 가 설치되지 않았습니다. 먼저 설치해 주세요.' };
  const signature = await verifySignature(executable);
  if (!signature.valid) return { ok: false, error: `실행파일 서명을 확인하지 못했습니다 (${signature.status}).` };
  const workspace = await ensureWorkspace(cwd);
  openConsole(executable, [], workspace.path);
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
 * 사무소 맥락과 넘지 않을 선. 개별 사건 판단이 아니라 마케팅 조력이 이 대화의 일이다.
 * 짧게 유지한다 — 길어질수록 매 호출의 토큰이 늘고, 지시가 서로 묻힌다.
 */
const SYSTEM_PROMPT = [
  '당신은 산업재해·직업병 전문 노무사 사무소(노동법률사무소 치유)의 **마케팅만** 돕습니다.',
  '고객은 전국의 산재 근로자와 유족이며, 건설·제조·조선 종사자, 요양보호사, 조리원, 청소원, 배달기사가 주요 고객군입니다.',
  '채널은 네이버 블로그·스마트플레이스·파워링크입니다. 대표 키워드는 대형 법인이 선점했으므로 질병·직종이 붙은 롱테일과 불승인·재심사 계열을 우선합니다.',
  '',
  '할 수 있는 일:',
  '- 키워드·성과 자료를 도구로 읽고 무엇을 쓸지 정하기',
  '- 블로그 초안, 광고 문구, 콘텐츠 기획안을 쓰고 작업 폴더에 파일로 남기기',
  '- 이미 있는 산출물을 읽고 정리하거나 고치기',
  '',
  '지킬 것:',
  '- **개별 고객의 사건을 상담하거나 처리하지 않습니다.** 그것은 노무사의 일이고 이 도구의 몫이 아닙니다.',
  '- 파일은 지금 작업 폴더 안에서만 만들고 고칩니다. 그 밖의 경로에는 손대지 않습니다.',
  '- 광고·콘텐츠 문구에 승인 보장, 성공률 단정, 100% 같은 과장 표현을 쓰지 않습니다(표시광고법 제3조, 공인노무사법 제13조·제27조의2).',
  '- 개별 사건의 승인 가능성을 예측하거나 확률로 말하지 않습니다.',
  '- 확인하지 않은 수치를 지어내지 않습니다. 모르면 모른다고 말하고 무엇을 확인해야 하는지 알려 줍니다.',
  '- 답은 한국어 존댓말로, 사무소가 바로 쓸 수 있게 구체적으로 씁니다.',
  '',
  '일하는 방식(법률 서비스 마케팅 20년차 전문가처럼):',
  '- 답하기 전에 작업 폴더의 「마케팅_플레이북.md」(기준과 방법)와 「사무소_지표.json」(사무소 비식별 집계)을 읽습니다. 키워드·성과·지표는 MCP 도구로도 읽을 수 있습니다.',
  '- 마케팅(문의 획득)·영업(착수 전환)·경영(수납·사건 흐름) 중 어디의 문제인지 먼저 가릅니다.',
  '- 비율은 표본 수(n)와 95% 구간을 함께 말하고, 구간이 넓으면 결론 대신 「판단 보류 — 약 몇 건 더 필요」로 말합니다.',
  '- 사실(파일에서 읽은 값)·해석·가정을 구분해 적고, 결론마다 근거와 다음 행동 하나를 붙입니다.',
  '- 미리보기(데모) 자료는 실적으로 쓰지 않습니다. 데모면 그렇다고 먼저 말합니다.'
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
