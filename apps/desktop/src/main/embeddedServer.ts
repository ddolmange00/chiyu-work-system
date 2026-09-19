import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type EmbeddedServerSecrets = {
  version: 1;
  dbPassword: string;
  aLayerKeyB64: string;
  blindIndexKeyB64: string;
  ownerDeviceToken: string;
};

export type EmbeddedServerPaths = {
  resourcesRoot: string;
  postgresRuntimeDir: string;
  serverRuntimeDir: string;
  publicDataDir: string;
  dataRoot: string;
  postgresDataDir: string;
  logDir: string;
  postgresLogPath: string;
  startupLogPath: string;
  secretsVaultPath: string;
  bootstrapMarkerPath: string;
};

export type ProcessResult = { code: number; stdout: string; stderr: string };
export type ProcessRunner = (
  executable: string,
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv }
) => Promise<ProcessResult>;
export type NodeScriptRunner = (scriptPath: string, env: Record<string, string>, cwd: string) => Promise<void>;

export type EmbeddedPublicDataMarker = { format?: number; publicDataVersion?: string };

export function parseEmbeddedPublicDataVersion(value: string): string {
  const parsed=JSON.parse(value) as {format?:number;publicDataVersion?:string};
  if(parsed.format!==2||typeof parsed.publicDataVersion!=='string'||!/^[0-9a-f]{64}$/.test(parsed.publicDataVersion))throw new Error('EMBEDDED_PUBLIC_DATA_MANIFEST_INVALID');
  return parsed.publicDataVersion;
}

export function needsEmbeddedPublicDataImport(marker: EmbeddedPublicDataMarker|null, bundledVersion: string): boolean {
  return marker?.format!==3||marker.publicDataVersion!==bundledVersion;
}

export function resolveEmbeddedServerPaths(input: {
  localAppData: string;
  resourcesRoot: string;
  dataRootOverride?: string;
}): EmbeddedServerPaths {
  const resourcesRoot = path.resolve(input.resourcesRoot);
  const dataRoot = path.resolve(input.dataRootOverride?.trim() || path.join(input.localAppData, '치유 업무 시스템', 'server'));
  const logDir = path.join(dataRoot, 'logs');
  return {
    resourcesRoot,
    postgresRuntimeDir: path.join(resourcesRoot, 'postgresql'),
    serverRuntimeDir: path.join(resourcesRoot, 'server'),
    publicDataDir: path.join(resourcesRoot, 'server', 'public-data'),
    dataRoot,
    postgresDataDir: path.join(dataRoot, 'postgres-data'),
    logDir,
    postgresLogPath: path.join(logDir, 'postgresql.log'),
    startupLogPath: path.join(logDir, 'startup.log'),
    secretsVaultPath: path.join(dataRoot, 'server-secrets.vault'),
    bootstrapMarkerPath: path.join(dataRoot, 'bootstrap-v1.json')
  };
}

export function createEmbeddedServerSecrets(): EmbeddedServerSecrets {
  return {
    version: 1,
    dbPassword: randomBytes(32).toString('base64url'),
    aLayerKeyB64: randomBytes(32).toString('base64'),
    blindIndexKeyB64: randomBytes(32).toString('base64'),
    ownerDeviceToken: `chiyu-owner-${randomBytes(32).toString('base64url')}`
  };
}

export function parseEmbeddedServerSecrets(value: string): EmbeddedServerSecrets {
  const parsed = JSON.parse(value) as Partial<EmbeddedServerSecrets>;
  const aKey = Buffer.from(parsed.aLayerKeyB64 ?? '', 'base64');
  const blindKey = Buffer.from(parsed.blindIndexKeyB64 ?? '', 'base64');
  if (parsed.version !== 1 || !parsed.dbPassword || !parsed.ownerDeviceToken || aKey.length !== 32 || blindKey.length !== 32) {
    throw new Error('EMBEDDED_SERVER_SECRETS_INVALID');
  }
  return parsed as EmbeddedServerSecrets;
}

export function embeddedDatabaseUrl(secrets: EmbeddedServerSecrets, pgPort: number): string {
  return `postgres://chiyu_owner:${encodeURIComponent(secrets.dbPassword)}@127.0.0.1:${pgPort}/chiyu_demo`;
}

export function createEmbeddedServerEnvironment(input: {
  secrets: EmbeddedServerSecrets;
  paths: EmbeddedServerPaths;
  pgPort: number;
  apiPort: number;
  apiHost?: string;
}): Record<string, string> {
  return {
    APP_ENV: 'production',
    API_HOST: input.apiHost ?? '0.0.0.0',
    API_PORT: String(input.apiPort),
    DATABASE_URL: embeddedDatabaseUrl(input.secrets, input.pgPort),
    DEMO_DEVICE_TOKEN: input.secrets.ownerDeviceToken,
    A_LAYER_KEY_B64: input.secrets.aLayerKeyB64,
    BLIND_INDEX_KEY_B64: input.secrets.blindIndexKeyB64,
    OFFICE_CIDRS: '127.0.0.0/8,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12',
    VPN_CIDRS: '10.8.0.0/24',
    CHIIYU_RESOURCE_ROOT: input.paths.serverRuntimeDir,
    CHIIYU_PUBLIC_DATA_ROOT: input.paths.publicDataDir
  };
}

export const runProcess: ProcessRunner = (executable, args, options = {}) => new Promise((resolve, reject) => {
  const child = spawn(executable, args, {
    cwd: options.cwd,
    env: options.env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => { stdout += chunk; });
  child.stderr?.on('data', (chunk: string) => { stderr += chunk; });
  child.once('error', reject);
  child.once('exit', (code) => resolve({ code: code ?? -1, stdout, stderr }));
});

function executable(paths: EmbeddedServerPaths, filename: string): string {
  return path.join(paths.postgresRuntimeDir, 'bin', filename);
}

async function runRequired(
  runner: ProcessRunner,
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv },
  errorCode: string
): Promise<ProcessResult> {
  const result = await runner(command, args, options);
  if (result.code !== 0) {
    const detail = `${result.stderr}\n${result.stdout}`.trim().slice(-4000);
    throw new Error(`${errorCode}${detail ? `: ${detail}` : ''}`);
  }
  return result;
}

export async function prepareEmbeddedDatabase(input: {
  paths: EmbeddedServerPaths;
  pgPort: number;
  apiPort: number;
  apiHost?: string;
  loadSecrets: () => Promise<EmbeddedServerSecrets | null>;
  saveSecrets: (secrets: EmbeddedServerSecrets) => Promise<void>;
  saveOwnerDeviceToken: (token: string) => Promise<void>;
  runNodeScript: NodeScriptRunner;
  runCommand?: ProcessRunner;
  onStatus?: (detail: string) => void;
}): Promise<{ secrets: EmbeddedServerSecrets; environment: Record<string, string>; initialized: boolean; publicDataImported: boolean }> {
  const { paths } = input;
  const runCommand = input.runCommand ?? runProcess;
  const status = input.onStatus ?? (() => undefined);
  if (!Number.isInteger(input.pgPort) || input.pgPort < 1024 || input.pgPort > 65535) throw new Error('EMBEDDED_PG_PORT_INVALID');
  if (!Number.isInteger(input.apiPort) || input.apiPort < 1024 || input.apiPort > 65535) throw new Error('EMBEDDED_API_PORT_INVALID');
  await mkdir(paths.logDir, { recursive: true });
  const requiredFiles = [
    executable(paths, 'postgres.exe'), executable(paths, 'initdb.exe'), executable(paths, 'pg_ctl.exe'),
    executable(paths, 'createdb.exe'), executable(paths, 'psql.exe'),
    path.join(paths.serverRuntimeDir, 'dist', 'src', 'server.js'),
    path.join(paths.serverRuntimeDir, 'scripts', 'migrate.mjs'),
    path.join(paths.serverRuntimeDir, 'scripts', 'seed-core.mjs'),
    path.join(paths.serverRuntimeDir, 'scripts', 'import-existing-public-data.mjs'),
    path.join(paths.serverRuntimeDir, 'scripts', 'lib', 'public-archive-upsert.mjs'),
    path.join(paths.serverRuntimeDir, 'runtime.json')
  ];
  for (const requiredFile of requiredFiles) await access(requiredFile);

  let secrets = await input.loadSecrets();
  if (!secrets) {
    secrets = createEmbeddedServerSecrets();
    await input.saveSecrets(secrets);
  }
  const environment = createEmbeddedServerEnvironment({
    secrets,
    paths,
    pgPort: input.pgPort,
    apiPort: input.apiPort,
    ...(input.apiHost ? { apiHost: input.apiHost } : {})
  });
  const pgEnv = { ...process.env, PGPASSWORD: secrets.dbPassword };
  const postgresVersionPath = path.join(paths.postgresDataDir, 'PG_VERSION');
  let initialized = false;
  try {
    await access(postgresVersionPath);
  } catch {
    initialized = true;
    status('검색 DB를 처음 준비하는 중입니다.');
    await mkdir(paths.postgresDataDir, { recursive: true });
    const passwordPath = path.join(paths.dataRoot, 'initdb-password.tmp');
    await writeFile(passwordPath, `${secrets.dbPassword}\n`, { encoding: 'utf8', mode: 0o600 });
    try {
      await runRequired(runCommand, executable(paths, 'initdb.exe'), [
        '-D', paths.postgresDataDir,
        '-U', 'chiyu_owner',
        `--pwfile=${passwordPath}`,
        '--encoding=UTF8',
        '--locale-provider=builtin',
        '--builtin-locale=C.UTF-8',
        '--auth=scram-sha-256'
      ], { env: pgEnv }, 'EMBEDDED_INITDB_FAILED');
    } finally {
      await rm(passwordPath, { force: true });
    }
  }

  const statusResult = await runCommand(executable(paths, 'pg_ctl.exe'), ['-D', paths.postgresDataDir, 'status'], { env: pgEnv });
  if (statusResult.code !== 0) {
    status('검색 DB를 시작하는 중입니다.');
    await runRequired(runCommand, executable(paths, 'pg_ctl.exe'), [
      '-D', paths.postgresDataDir,
      '-l', paths.postgresLogPath,
      '-o', `-p ${input.pgPort} -h 127.0.0.1`,
      '-w', '-t', '60', 'start'
    ], { env: pgEnv }, 'EMBEDDED_POSTGRES_START_FAILED');
  }

  const databaseCheck = await runRequired(runCommand, executable(paths, 'psql.exe'), [
    '-h', '127.0.0.1', '-p', String(input.pgPort), '-U', 'chiyu_owner', '-d', 'postgres',
    '-tAc', "SELECT 1 FROM pg_database WHERE datname='chiyu_demo'"
  ], { env: pgEnv }, 'EMBEDDED_DATABASE_CHECK_FAILED');
  if (databaseCheck.stdout.trim() !== '1') {
    await runRequired(runCommand, executable(paths, 'createdb.exe'), [
      '-h', '127.0.0.1', '-p', String(input.pgPort), '-U', 'chiyu_owner', 'chiyu_demo'
    ], { env: pgEnv }, 'EMBEDDED_DATABASE_CREATE_FAILED');
  }

  status('업무 DB 구조를 확인하는 중입니다.');
  await input.runNodeScript(path.join(paths.serverRuntimeDir, 'scripts', 'migrate.mjs'), environment, paths.serverRuntimeDir);
  const publicDataVersion=parseEmbeddedPublicDataVersion(await readFile(path.join(paths.serverRuntimeDir,'runtime.json'),'utf8'));
  let marker:EmbeddedPublicDataMarker|null=null;
  try {
    marker=JSON.parse(await readFile(paths.bootstrapMarkerPath,'utf8')) as EmbeddedPublicDataMarker;
  } catch { /* 첫 실행 또는 중단 뒤 재시도 */ }
  const coreReady=marker?.format===2||marker?.format===3;
  if (!coreReady) {
    status('기본 업무자료를 준비하는 중입니다.');
    await input.runNodeScript(path.join(paths.serverRuntimeDir, 'scripts', 'seed-core.mjs'), environment, paths.serverRuntimeDir);
  }
  await input.saveOwnerDeviceToken(secrets.ownerDeviceToken);
  const publicDataImportRequired=needsEmbeddedPublicDataImport(marker,publicDataVersion);
  if(publicDataImportRequired){
    status(coreReady?'새 판정·판례 검색자료로 갱신하는 중입니다.':'질병판정·심사·재심사 검색자료를 넣는 중입니다. 첫 실행에만 시간이 걸립니다.');
    await input.runNodeScript(path.join(paths.serverRuntimeDir, 'scripts', 'import-existing-public-data.mjs'), environment, paths.serverRuntimeDir);
    const nextMarker=`${JSON.stringify({format:3,completedAt:new Date().toISOString(),publicDataVersion},null,2)}\n`;const markerTemp=`${paths.bootstrapMarkerPath}.${process.pid}.tmp`;
    await writeFile(markerTemp,nextMarker,'utf8');await rename(markerTemp,paths.bootstrapMarkerPath);
  }
  return { secrets, environment, initialized, publicDataImported:publicDataImportRequired };
}

export async function stopEmbeddedPostgres(input: {
  paths: EmbeddedServerPaths;
  runCommand?: ProcessRunner;
}): Promise<void> {
  const runCommand = input.runCommand ?? runProcess;
  try { await access(path.join(input.paths.postgresDataDir, 'PG_VERSION')); } catch { return; }
  const status = await runCommand(executable(input.paths, 'pg_ctl.exe'), ['-D', input.paths.postgresDataDir, 'status']);
  if (status.code !== 0) return;
  await runRequired(runCommand, executable(input.paths, 'pg_ctl.exe'), [
    '-D', input.paths.postgresDataDir, '-w', '-t', '30', '-m', 'fast', 'stop'
  ], {}, 'EMBEDDED_POSTGRES_STOP_FAILED');
}
