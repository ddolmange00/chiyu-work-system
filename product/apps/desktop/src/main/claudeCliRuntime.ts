import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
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

function capture(command: string, args: string[], timeoutMs: number, sanitize = true): Promise<Captured> {
  return new Promise(resolve => {
    const child = spawn(command, args, {
      windowsHide: true,
      env: sanitize ? cliEnvironment() : process.env
    });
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
function openConsole(command: string, args: string[]): void {
  if (process.platform !== 'win32') {
    spawn(command, args, { detached: true, stdio: 'ignore', env: cliEnvironment() }).unref();
    return;
  }
  // start 의 첫 인자는 창 제목이다. 빈 제목을 주지 않으면 경로가 제목으로 먹힌다.
  const child = spawn('cmd.exe', ['/c', 'start', '', command, ...args], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    env: cliEnvironment()
  });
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

export const CLAUDE_INSTALL_COMMAND = INSTALL_COMMAND;
