'use strict';
// 링크 설치용 웹 폴더를 만든다(build-office.cjs --package 다음에 실행).
//   node office/scripts/publish-web.cjs --base-url https://내려받을-주소/chiyu/
//   node office/scripts/publish-web.cjs --serve 8080      ← 만든 폴더를 사무실 LAN 에 잠깐 띄울 때
// 결과(office/dist/web): 서버 ZIP(공공 아카이브 제외) · 아카이브 조각(1.9GB 이하) · 대표·직원용 설치 파일 ·
// manifest.json(크기·SHA-256) · web-install.ps1 · chiyu-server-install.cmd · index.html.
// 이 폴더를 그대로 웹에 올리면 서버 PC 는 링크 하나(chiyu-server-install.cmd)로 설치된다.
// 비밀은 들어가지 않는다(연결 비밀·등록 코드·API 키는 서버 설치 때 그 PC 에서 만들어진다).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const VERSION = '0.8.0-office-preview.2';
const PART_BYTES = 1900 * 1024 * 1024;   // GitHub 릴리스 등 파일당 2GB 제한보다 작게
const office = path.resolve(__dirname, '..');
const STAGE_NAME = `치유_서버_설치_${VERSION}`;
const SERVER_ZIP = `chiyu-office-server-${VERSION}.zip`;
const CLIENT_EXE = `chiyu-office-client-setup-${VERSION}.exe`;

/** cmd·PowerShell 안에 그대로 박아 넣으므로 안전한 글자만 허용하고 끝에 / 를 붙인다. */
function normalizeBaseUrl(value) {
  const url = String(value || '').trim().replace(/\/?$/, '/');
  if (!/^https?:\/\/[A-Za-z0-9.\-]+(:\d{1,5})?(\/[A-Za-z0-9._~\-/]*)?$/.test(url)) throw new Error('BASE_URL_INVALID: http(s)://주소/경로/ 형식으로, 영문·숫자·. - _ ~ / 만 쓸 수 있습니다.');
  return url;
}
async function sha256File(file) { const h = crypto.createHash('sha256'); for await (const chunk of fs.createReadStream(file)) h.update(chunk); return h.digest('hex').toUpperCase(); }
/** 큰 파일을 조각으로 나누며 조각별·전체 SHA-256 을 같이 구한다. */
async function splitFile(source, outDir, baseName, partBytes = PART_BYTES) {
  const whole = crypto.createHash('sha256'), parts = [];
  let index = 0, current = null, written = 0, total = 0;
  const open = () => { index++; const file = `${baseName}.part${String(index).padStart(3, '0')}`; current = { file, out: fs.openSync(path.join(outDir, file), 'w'), hash: crypto.createHash('sha256'), bytes: 0 }; written = 0; };
  const close = () => { fs.closeSync(current.out); parts.push({ file: current.file, bytes: current.bytes, sha256: current.hash.digest('hex').toUpperCase() }); current = null; };
  for await (const chunk of fs.createReadStream(source, { highWaterMark: 4 * 1024 * 1024 })) {
    whole.update(chunk); total += chunk.length;
    let offset = 0;
    while (offset < chunk.length) {
      if (!current) open();
      const slice = chunk.subarray(offset, offset + Math.min(chunk.length - offset, partBytes - written));
      fs.writeSync(current.out, slice); current.hash.update(slice); current.bytes += slice.length; written += slice.length; offset += slice.length;
      if (written >= partBytes) close();
    }
  }
  if (current) close();
  if (!parts.length) throw new Error('ARCHIVE_EMPTY');
  return { bytes: total, sha256: whole.digest('hex').toUpperCase(), parts };
}
function renderWebInstall({ manifestUrl, manifestSha256 }) {
  return `# 치유 사무소 서버 링크 설치 ${VERSION}
# 이 파일 하나로 서버 ZIP·공공 아카이브·대표·직원용 설치 파일을 받아 SHA-256 을 확인한 뒤 서버를 설치한다.
# 추가 인자는 Install-Server.ps1 로 그대로 넘긴다(예: -OfficeName '○○노무사사무소' -CheckOnly).
$ErrorActionPreference = 'Stop'
$ManifestUrl = '${manifestUrl}'
$ManifestSha256 = '${manifestSha256}'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  if (-not $PSCommandPath) { throw '관리자 권한 PowerShell 에서 실행하세요.' }
  $passThrough = ($args | ForEach-Object { [char]34 + ($_ -replace '"', '') + [char]34 }) -join ' '
  Start-Process powershell.exe -Verb RunAs -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -NoExit -File ' + [char]34 + $PSCommandPath + [char]34 + ' ' + $passThrough)
  return
}
function Get-Sha256([string]$File) { (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToUpperInvariant() }
function Receive-File([string]$Url, [string]$Destination, [string]$Sha256) {
  if ((Test-Path -LiteralPath $Destination) -and (Get-Sha256 $Destination) -eq $Sha256) { return }
  $temp = "$Destination.download"; Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
  Write-Host "내려받는 중: $Url"
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $previous = $ProgressPreference; $ProgressPreference = 'SilentlyContinue'
  try { Invoke-WebRequest -Uri $Url -OutFile $temp -UseBasicParsing } finally { $ProgressPreference = $previous }
  if ((Get-Sha256 $temp) -ne $Sha256) { Remove-Item -LiteralPath $temp -Force; throw "내려받은 파일이 예상한 SHA-256 과 다릅니다. 설치를 멈춥니다: $Url" }
  Move-Item -LiteralPath $temp -Destination $Destination -Force
}
$work = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'ChiyuOfficeSetup\\${VERSION}'
New-Item -ItemType Directory -Path $work -Force | Out-Null
$manifestFile = Join-Path $work 'manifest.json'
Receive-File $ManifestUrl $manifestFile $ManifestSha256
$manifest = Get-Content -LiteralPath $manifestFile -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.format -ne 'chiyu-office-web-install' -or $manifest.server.file -notmatch '^[A-Za-z0-9._-]+\\.zip$') { throw '치유 설치 목록이 아닙니다.' }
$zip = Join-Path $work $manifest.server.file
Receive-File ((New-Object Uri((New-Object Uri($ManifestUrl)), $manifest.server.file)).AbsoluteUri) $zip ([string]$manifest.server.sha256).ToUpperInvariant()
$extract = Join-Path $work 'server'
$script = Get-ChildItem -LiteralPath $extract -Recurse -Filter 'Install-Server.ps1' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $script) {
  Write-Host '서버 ZIP 을 푸는 중...'
  Expand-Archive -LiteralPath $zip -DestinationPath $extract -Force
  $script = Get-ChildItem -LiteralPath $extract -Recurse -Filter 'Install-Server.ps1' | Select-Object -First 1
}
if (-not $script) { throw '서버 ZIP 안에서 Install-Server.ps1 을 찾지 못했습니다.' }
& $script.FullName -ManifestUrl $ManifestUrl -ManifestSha256 $ManifestSha256 @args
if ($args -notcontains '-CheckOnly') {
  # 설치가 끝나면 받은 자료(수 GB)를 지운다. 실패했으면 남겨 두어 다시 실행할 때 이어서 쓴다.
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host '설치용 임시 자료를 정리했습니다.'
}
`;
}
/** 브라우저로 받아 두 번 누르면 되는 설치 파일. web-install.ps1 을 받아 관리자 권한으로 실행한다. */
function renderCmd(baseUrl) {
  const command = `$f=Join-Path $env:TEMP 'chiyu-web-install.ps1'; [Net.ServicePointManager]::SecurityProtocol=[Net.ServicePointManager]::SecurityProtocol -bor 3072; Invoke-WebRequest -UseBasicParsing -Uri '${baseUrl}web-install.ps1' -OutFile $f; Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -NoExit -File '+[char]34+$f+[char]34)`;
  return `@echo off\r\nsetlocal\r\necho Chiyu office server setup ${VERSION}\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -Command "${command}"\r\nif errorlevel 1 pause\r\n`;
}
const esc = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
function renderIndex({ baseUrl, manifest }) {
  const gb = bytes => (bytes / 1024 ** 3).toFixed(1) + 'GB';
  const oneLine = `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm ${baseUrl}web-install.ps1 -OutFile $env:TEMP\\chiyu-web-install.ps1; & $env:TEMP\\chiyu-web-install.ps1"`;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>치유 사무소 설치</title>
<style>body{margin:0;background:#f6f7f9;color:#1d232b;font:16px/1.6 "Malgun Gothic","Apple SD Gothic Neo",sans-serif}main{max-width:720px;margin:0 auto;padding:32px 16px}h1{font-size:24px}h2{font-size:18px;margin-top:28px}a.button{display:inline-block;background:#1f5eff;color:#fff;text-decoration:none;padding:10px 16px;border-radius:8px;font-weight:600}code{display:block;background:#e9edf2;padding:10px;border-radius:6px;font-size:13px;word-break:break-all}.muted{color:#5a6573;font-size:14px}</style></head><body><main>
<h1>치유 사무소 공유판 ${esc(VERSION)} 설치</h1>
<h2>1. 24시간 서버 PC (한 번만)</h2>
<p><a class="button" href="chiyu-server-install.cmd" download>서버 설치 파일 받기</a></p>
<p class="muted">받은 <b>chiyu-server-install.cmd</b> 를 두 번 눌러 실행하고 관리자 권한을 승인하세요. 서버 프로그램과 공공 아카이브(${esc(gb(manifest.archive.bytes))})를 받아 SHA-256 을 확인한 뒤 설치합니다. 여유공간이 C: 드라이브에 20GB 이상 필요합니다. 끊겨도 다시 실행하면 받은 조각부터 이어서 씁니다.</p>
<p class="muted">또는 관리자 PowerShell 에서:</p><code>${esc(oneLine)}</code>
<h2>2. 대표 PC</h2>
<p class="muted">서버 설치가 끝나면 서버 PC 에 열리는 handover 폴더의 <b>사무소연결.chiyuoffice.json</b> 과 <b>대표최초등록.txt</b> 를 대표 PC 로 옮깁니다. 아래 설치 파일로 프로그램을 설치하고 «최초 운영자 등록»을 합니다.</p>
<p><a class="button" href="${esc(manifest.client ? manifest.client.file : '#')}" download>대표·직원용 설치 파일 받기</a></p>
<h2>3. 직원 PC</h2>
<p class="muted">대표 앱 «서버·직원 관리 → 직원 초대 링크 만들기»로 만든 링크를 직원에게 보냅니다. 직원은 그 링크를 열어 설치 파일과 연결 파일을 받고 등록을 요청하고, 대표가 승인하면 씁니다. 초대 링크는 사무실 네트워크(또는 VPN) 안에서만 열립니다.</p>
<p class="muted">코드서명 없는 내부용입니다. Windows 가 경고하면 «추가 정보 → 실행»을 누르세요. 파일 목록과 SHA-256: <a href="manifest.json">manifest.json</a></p>
</main></body></html>`;
}
function serve(dir, port) {
  const http = require('node:http');
  const types = { '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.ps1': 'text/plain; charset=utf-8', '.cmd': 'application/octet-stream', '.exe': 'application/octet-stream', '.zip': 'application/zip' };
  const server = http.createServer((request, response) => {
    let name; try { name = decodeURIComponent((request.url || '/').split('?')[0]).replace(/^\/+/, '') || 'index.html'; } catch { response.writeHead(400); response.end(); return; }
    const file = path.join(dir, name);
    if (!['GET', 'HEAD'].includes(request.method) || name.includes('..') || path.dirname(file) !== dir || !fs.existsSync(file) || !fs.statSync(file).isFile()) { response.writeHead(404); response.end(); return; }
    const size = fs.statSync(file).size, range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range || '');
    const headers = { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    let start = 0, end = size - 1, status = 200;
    if (range) {
      start = range[1] ? Number(range[1]) : size - Number(range[2]); end = range[1] && range[2] ? Number(range[2]) : size - 1;
      if (!(start >= 0 && start <= end && end < size)) { response.writeHead(416, { 'Content-Range': `bytes */${size}` }); response.end(); return; }
      status = 206; headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['Content-Length'] = end - start + 1;
    response.writeHead(status, headers);
    if (request.method === 'HEAD') { response.end(); return; }
    fs.createReadStream(file, { start, end }).pipe(response);
  });
  server.listen(port, '0.0.0.0', () => console.log(`링크 설치 폴더를 http://<이 PC의 LAN 주소>:${server.address().port}/ 로 띄웠습니다. 설치가 끝나면 Ctrl+C 로 닫으세요.`));
  return server;
}
function argument(name) { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; }
async function main() {
  const out = path.resolve(argument('--out') || path.join(office, 'dist/web'));
  if (process.argv.includes('--serve')) { serve(out, Number(argument('--serve')) || 8080); return; }
  const baseUrl = normalizeBaseUrl(argument('--base-url'));
  const stage = path.join(office, '.build', STAGE_NAME);
  const archive = path.join(stage, 'app/archive/public-archive.sqlite3');
  const client = path.join(office, 'dist', `치유_대표직원용_설치_${VERSION}.exe`);
  for (const need of [path.join(stage, 'Install-Server.ps1'), archive, client]) if (!fs.existsSync(need)) throw new Error(`먼저 build-office.cjs --package 를 실행하세요. 없는 파일: ${need}`);
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
  const seven = process.env.CHIIYU_7ZA_PATH || path.join(require('node:os').homedir(), 'AppData/Local/electron-builder/Cache/7zip@1.0.0/7zip-win-x64-a34pt/bin/7za.exe');
  if (!fs.existsSync(seven)) throw new Error('ZIP 도구 경로 CHIIYU_7ZA_PATH를 지정하세요.');
  // 서버 ZIP 에는 공공 아카이브와 대표·직원용 설치 파일을 넣지 않는다(설치 스크립트가 목록의 링크에서 받는다). 이름은 UTF-8 로 적는다.
  const zipped = spawnSync(seven, ['a', '-tzip', '-mx=5', '-mcu=on', '-y', '-sse', '-x!' + path.join(STAGE_NAME, 'app', 'archive', 'public-archive.sqlite3'), '-x!' + path.join(STAGE_NAME, 'app', 'client'), path.join(out, SERVER_ZIP), STAGE_NAME], { cwd: path.join(office, '.build'), stdio: 'inherit' });
  if (zipped.status !== 0) throw new Error('SERVER_ZIP_FAILED');
  fs.copyFileSync(client, path.join(out, CLIENT_EXE));
  const split = await splitFile(archive, out, 'public-archive.sqlite3');
  const manifest = {
    format: 'chiyu-office-web-install', version: VERSION, createdAt: new Date().toISOString(),
    server: { file: SERVER_ZIP, bytes: fs.statSync(path.join(out, SERVER_ZIP)).size, sha256: await sha256File(path.join(out, SERVER_ZIP)) },
    archive: split,
    client: { file: CLIENT_EXE, bytes: fs.statSync(path.join(out, CLIENT_EXE)).size, sha256: await sha256File(path.join(out, CLIENT_EXE)) }
  };
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const manifestSha256 = await sha256File(path.join(out, 'manifest.json'));
  fs.writeFileSync(path.join(out, 'web-install.ps1'), '﻿' + renderWebInstall({ manifestUrl: baseUrl + 'manifest.json', manifestSha256 }).replace(/\r?\n/g, '\r\n'), 'utf8');
  fs.writeFileSync(path.join(out, 'chiyu-server-install.cmd'), renderCmd(baseUrl), 'ascii');
  fs.writeFileSync(path.join(out, 'index.html'), renderIndex({ baseUrl, manifest }));
  console.log(JSON.stringify({ out, link: baseUrl, serverInstaller: baseUrl + 'chiyu-server-install.cmd', parts: split.parts.length, archiveBytes: split.bytes, manifestSha256 }, null, 2));
}
module.exports = { VERSION, PART_BYTES, normalizeBaseUrl, splitFile, sha256File, renderWebInstall, renderCmd, renderIndex, serve };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
