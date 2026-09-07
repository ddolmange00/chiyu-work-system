// 치유 서버 실행 — 컴퓨터를 켤 때 작업 스케줄러가 이 파일을 부른다.
//
// 하는 일은 셋뿐이다. 업무 데이터베이스를 띄우고, API 서버를 띄우고, 둘 중 하나가 죽으면 같이 내린다.
// 사람이 없는 컴퓨터에서 도는 프로그램이므로 「조용히 반쯤 살아 있는」 상태를 만들지 않는다.
// 반쯤 살아 있으면 직원 화면에는 오류가 뜨는데 서버는 떠 있는 것으로 보여 원인을 찾기 어렵다.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = process.env.CHIIYU_SERVER_DATA_ROOT ?? 'C:\\치유서버';
const logDir = path.join(dataRoot, 'logs');
const logFile = path.join(logDir, `server-${new Date().toISOString().slice(0, 10)}.log`);

function log(event, detail = {}) {
  const line = `${JSON.stringify({ at: new Date().toISOString(), event, ...detail })}\n`;
  process.stdout.write(line);
  try {
    if (!existsSync(logDir)) mkdirSync(logDir, { recursive: true });
    appendFileSync(logFile, line, 'utf8');
  } catch {
    // 로그를 못 남기는 것이 서버를 못 뜨게 할 이유는 아니다. 표준출력에는 이미 남겼다.
  }
}

function readInstallRecord() {
  const file = path.join(dataRoot, 'install-record.json');
  if (!existsSync(file)) {
    log('설치기록없음', { file, 안내: 'install-chiyu-server.ps1 을 먼저 실행하십시오.' });
    process.exit(1);
  }
  return JSON.parse(readFileSync(file, 'utf8'));
}

const record = readInstallRecord();
const port = Number(process.env.CHIIYU_SERVER_PORT ?? record.port ?? 43100);
const archivePath = path.join(dataRoot, 'archive', 'public-archive.sqlite3');

// 공공 아카이브가 없으면 아카이브 검색이 통째로 비는데, 화면에는 「결과 없음」으로 보인다.
// 그것은 조용한 실패이므로 아예 뜨지 않고 이유를 남긴다.
if (!existsSync(archivePath)) {
  log('아카이브없음', { archivePath, 안내: '설치 스크립트를 다시 실행해 아카이브를 복사하십시오.' });
  process.exit(1);
}

const serverEntry = path.join(productRoot, 'services', 'api', 'dist', 'src', 'server.js');
if (!existsSync(serverEntry)) {
  log('서버파일없음', { serverEntry, 안내: 'pnpm build 로 서버를 빌드해야 합니다.' });
  process.exit(1);
}

log('시작', { port, dataRoot, archivePath });

const child = spawn(process.execPath, [serverEntry], {
  cwd: productRoot,
  windowsHide: true,
  env: {
    ...process.env,
    APP_ENV: 'production',
    // 사무실 안 어디서든 붙어야 하므로 127.0.0.1 이 아니라 모든 주소에서 받는다.
    // 밖에서 들어오는 길은 방화벽이 사무실 대역으로 좁혀 막는다(설치 스크립트가 세운다).
    API_HOST: '0.0.0.0',
    API_PORT: String(port),
    PUBLIC_ARCHIVE_PATH: archivePath
  },
  stdio: ['ignore', 'pipe', 'pipe']
});

child.stdout.setEncoding('utf8');
child.stderr.setEncoding('utf8');
child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => { process.stderr.write(chunk); log('서버오류출력', { chunk: String(chunk).slice(0, 400) }); });

child.on('exit', (code, signal) => {
  log('서버종료', { code, signal });
  // 작업 스케줄러가 다시 띄우도록 실패 코드로 끝낸다. 0으로 끝내면 죽은 채로 남는다.
  process.exit(code === 0 ? 1 : (code ?? 1));
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { log('중지요청', { signal }); child.kill(); });
}
