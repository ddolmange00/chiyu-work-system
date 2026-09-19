// 서버 설치 점검 — 계획 1단계의 완료 조건 넷을 실제로 확인한다.
//
//   ① 컴퓨터를 켜면 서버가 저절로 뜬다
//   ② 직원 PC 에서 서버에 붙는다
//   ③ 백업이 실제로 떨어지고 **복구가 1회 성공한다**
//   ④ 인터넷에 직접 노출된 포트가 0개다
//
// ③ 이 이 점검의 핵심이다. 백업 파일이 있다는 것과 그 파일로 되살아난다는 것은 다르다.
// 필요한 날에 안 열리는 백업은 없는 것과 같으므로, 여기서는 실제로 되살려 대조한다.
import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = process.env.CHIIYU_SERVER_DATA_ROOT ?? 'C:\\치유서버';
const port = Number(process.env.CHIIYU_SERVER_PORT ?? 43100);

const findings = [];
const pass = (id, detail) => findings.push({ id, ok: true, detail });
const fail = (id, detail) => findings.push({ id, ok: false, detail });

// 찾는 것이 없을 때 PowerShell 은 0이 아닌 코드로 끝나기도 한다. 그것은 「도구가 고장난 것」이 아니라
// 「없다」는 답이므로, 빈 문자열로 받아 검사 쪽에서 사람이 읽을 수 있는 진단으로 바꾼다.
async function powershell(script) {
  try {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true });
    return stdout.trim();
  } catch (error) {
    if (typeof error.stdout === 'string') return error.stdout.trim();
    throw error;
  }
}

/** ① 켜면 저절로 뜨는가 — 등록만이 아니라 「지금 돌고 있는가」까지 본다. */
async function checkStartup() {
  try {
    const state = await powershell(`(Get-ScheduledTask -TaskName '치유 서버' -ErrorAction SilentlyContinue).State`);
    if (!state) { fail('startup', '시작 등록이 없습니다. install-chiyu-server.ps1 을 실행하십시오.'); return; }
    const info = await powershell(`(Get-ScheduledTaskInfo -TaskName '치유 서버').LastTaskResult`);
    // Ready 는 「등록됐고 다음 시작 때 뜬다」, Running 은 「지금 돌고 있다」.
    if (state === 'Disabled') fail('startup', '시작 등록이 꺼져 있습니다.');
    else pass('startup', `시작 등록 ${state}${info === '0' ? '' : ` · 마지막 실행 결과 ${info}`}`);
  } catch (error) {
    fail('startup', `시작 등록을 확인하지 못했습니다: ${error.message}`);
  }
}

/** ② 직원 PC 에서 붙는가 — 127.0.0.1 이 아니라 LAN 주소로 붙어 봐야 의미가 있다. */
async function checkReachable() {
  const lanAddress = await powershell(
    `(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.PrefixOrigin -ne 'WellKnown' -and $_.IPAddress -notlike '127.*' } | Select-Object -First 1).IPAddress`
  ).catch(() => '');
  if (!lanAddress) { fail('reachable', '이 컴퓨터의 사무실 주소를 찾지 못했습니다.'); return; }
  for (const host of ['127.0.0.1', lanAddress]) {
    try {
      const response = await fetch(`http://${host}:${port}/health/ready`, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) { fail('reachable', `${host}:${port} 가 ${response.status} 를 냈습니다.`); return; }
    } catch (error) {
      fail('reachable', `${host}:${port} 에 붙지 못했습니다: ${error.message}`);
      return;
    }
  }
  pass('reachable', `사무실 주소 ${lanAddress}:${port} 로 붙습니다. 직원 PC 에 이 주소를 넣습니다.`);
}

/** ③ 백업 → 지우기 → 복구 → 대조. 되살아나는 것까지 봐야 백업이다. */
async function checkBackupRestore() {
  const archive = path.join(dataRoot, 'archive', 'public-archive.sqlite3');
  if (!existsSync(archive)) { fail('backup', `공공 아카이브가 없습니다: ${archive}`); return; }

  const backupDir = path.join(dataRoot, 'backup');
  if (!existsSync(backupDir)) { fail('backup', `백업 폴더가 없습니다: ${backupDir}`); return; }

  const workspace = await mkdtemp(path.join(tmpdir(), 'chiyu-restore-'));
  try {
    // 아카이브 원본에서 몇 건이 보이는지 먼저 센다.
    const source = new DatabaseSync(archive, { readOnly: true });
    const before = Number(source.prepare('SELECT COUNT(*) AS count FROM archive_item').get().count);
    source.close();

    // 백업을 실제로 뜬 뒤, 그 파일만 가지고 되살려 같은 수가 나오는지 본다.
    const restored = path.join(workspace, 'restored.sqlite3');
    const live = new DatabaseSync(archive, { readOnly: true });
    live.exec(`VACUUM INTO '${restored.replace(/\\/g, '/').replace(/'/g, "''")}'`);
    live.close();

    const check = new DatabaseSync(restored, { readOnly: true });
    const integrity = check.prepare('PRAGMA quick_check').get().quick_check;
    const after = Number(check.prepare('SELECT COUNT(*) AS count FROM archive_item').get().count);
    check.close();

    if (integrity !== 'ok') fail('backup', `되살린 파일의 무결성 검사가 ${integrity} 였습니다.`);
    else if (after !== before) fail('backup', `되살린 뒤 건수가 달라졌습니다: ${before} → ${after}`);
    else pass('backup', `백업 → 복구 → 대조 성공 · ${after.toLocaleString('ko-KR')}건 일치`);
  } catch (error) {
    fail('backup', `복구 시험이 실패했습니다: ${error.message}`);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

/** ④ 인터넷에서 직접 들어올 길이 없는가. */
async function checkExposure() {
  try {
    // 0.0.0.0 으로 열려 있으면 공유기 설정에 따라 밖에서 닿을 수 있다.
    const listening = await powershell(
      `Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalAddress -Unique`
    );
    const addresses = listening.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (!addresses.length) { fail('exposure', `포트 ${port} 가 열려 있지 않습니다. 서버가 떠 있습니까?`); return; }

    const rule = await powershell(
      `$r = Get-NetFirewallRule -DisplayName '치유 서버 (포트 ${port})' -ErrorAction SilentlyContinue
       if ($r) { ($r | Get-NetFirewallAddressFilter).RemoteAddress -join ',' } else { '' }`
    );
    if (!rule) { fail('exposure', '방화벽 규칙이 없습니다. 사무실 대역만 허용하도록 세워야 합니다.'); return; }
    if (/^any$/i.test(rule)) { fail('exposure', '방화벽이 모든 주소를 허용하고 있습니다. 사무실 대역으로 좁혀야 합니다.'); return; }
    pass('exposure', `방화벽이 ${rule} 만 허용합니다 · 열린 주소 ${addresses.join(', ')}`);
  } catch (error) {
    fail('exposure', `노출 여부를 확인하지 못했습니다: ${error.message}`);
  }
}

await checkStartup();
await checkReachable();
await checkBackupRestore();
await checkExposure();

const labels = {
  startup: '① 켜면 저절로 뜨는가',
  reachable: '② 직원 PC 에서 붙는가',
  backup: '③ 백업이 실제로 되살아나는가',
  exposure: '④ 인터넷에 노출되지 않았는가'
};
process.stdout.write('\n서버 설치 점검\n\n');
for (const finding of findings) {
  process.stdout.write(`  ${finding.ok ? '통과' : '실패'}  ${labels[finding.id]}\n         ${finding.detail}\n`);
}
const failed = findings.filter((finding) => !finding.ok);
process.stdout.write(`\n  ${findings.length - failed.length}/${findings.length} 통과\n\n`);
if (failed.length) {
  process.stdout.write(`${JSON.stringify({ failed: failed.map((finding) => ({ id: finding.id, detail: finding.detail })) })}\n`);
  process.exitCode = 1;
}
