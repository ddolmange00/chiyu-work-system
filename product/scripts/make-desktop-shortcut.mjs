// 바탕화면에 「최신 코드로 바로 뜨는 앱」 바로가기를 만든다.
//
// 설치본(.exe)은 800MB·30분이 걸리고, 화면을 고칠 때마다 다시 구울 수 없다.
// 이 바로가기는 누를 때마다 지금 소스를 빌드해 띄우므로 재설치가 필요 없다.
//
//   node scripts/make-desktop-shortcut.mjs           만들기
//   node scripts/make-desktop-shortcut.mjs --clean   옛 치유 바로가기를 휴지통으로 보내고 만들기
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const productRoot = path.resolve('.');
const assets = path.join(productRoot, 'apps', 'desktop', 'assets');
const sealPng = path.join(assets, 'brand-seal-chiyu.png');
const sealIco = path.join(assets, 'brand-seal-chiyu.ico');
const launcher = path.join(productRoot, 'scripts', 'run-latest-app.cmd');
const shortcutName = '치유 업무 시스템 (최신)';

// ── 인장 PNG 를 ICO 로 감싼다 ──────────────────────────────────
// ICO 는 PNG 를 그대로 담을 수 있다. 별도 도구 없이 머리말만 붙이면 된다.
// 바탕화면에서도 사무소 도장이 보이게 하려는 것이다.
if (existsSync(sealPng)) {
  const png = readFileSync(sealPng);
  const size = 64;                                  // 0 은 256 을 뜻한다. 64 는 그대로 적는다.
  const header = Buffer.alloc(6 + 16);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4);
  header[6] = size; header[7] = size; header[8] = 0; header[9] = 0;
  header.writeUInt16LE(1, 10); header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14); header.writeUInt32LE(22, 18);
  writeFileSync(sealIco, Buffer.concat([header, png]));
  console.log(`아이콘을 만들었습니다 — ${sealIco}`);
}

// ── 실행기 ────────────────────────────────────────────────────
// 배치에는 한글도 분기도 두지 않는다. cmd 의 코드페이지에 따라 글자가 깨지고, 깨진 글자가
// if 블록 안에 있으면 구문 해석까지 어긋나 아무 말 없이 멈춘다(2026-09-03 실제로 겪음).
// 판단과 안내는 전부 Node 쪽(launch-latest-app.mjs)에서 한다.
writeFileSync(launcher, [
  '@echo off',
  `cd /d "${productRoot}"`,
  `node "${path.join(productRoot, 'scripts', 'launch-latest-app.mjs')}"`,
  ''
].join('\r\n'), 'ascii');
console.log(`실행기를 만들었습니다 — ${launcher}`);

// ── 바탕화면 바로가기 ─────────────────────────────────────────
const clean = process.argv.includes('--clean');
const ps = [
  '$ErrorActionPreference = "Stop"',
  '$desktop = [Environment]::GetFolderPath("Desktop")',
  ...(clean ? [
    // 지우지 않고 휴지통으로 보낸다. 잘못 지웠을 때 되돌릴 수 있어야 한다.
    '$shellApp = New-Object -ComObject Shell.Application',
    'foreach ($old in @("치유 업무 시스템.lnk", "치유 운영 대시보드.lnk")) {',
    '  $p = Join-Path $desktop $old',
    '  if (Test-Path $p) {',
    '    $folder = $shellApp.Namespace((Split-Path $p))',
    '    $item = $folder.ParseName((Split-Path $p -Leaf))',
    '    $item.InvokeVerb("delete")',
    '    Write-Output ("휴지통으로 보냄: " + $old)',
    '  }',
    '}'
  ] : []),
  `$link = Join-Path $desktop "${shortcutName}.lnk"`,
  '$sh = New-Object -ComObject WScript.Shell',
  '$sc = $sh.CreateShortcut($link)',
  `$sc.TargetPath = "${launcher}"`,
  `$sc.WorkingDirectory = "${productRoot}"`,
  `$sc.IconLocation = "${sealIco}"`,
  '$sc.Description = "지금 소스를 빌드해 바로 띄웁니다. 재설치가 필요 없습니다."',
  '$sc.WindowStyle = 7',
  '$sc.Save()',
  'Write-Output ("바로가기: " + $link)'
].join('\n');

const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { encoding: 'utf8' });
process.stdout.write(out);
