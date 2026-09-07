// 바탕화면 바로가기가 부르는 실행기.
//
// 소스를 빌드해 지금 코드로 앱을 띄운다. 설치본을 다시 굽지 않아도 최신 화면을 본다.
// 배치 파일에는 한글을 두지 않는다 — cmd 의 코드페이지에 따라 글자가 깨지고,
// 깨진 글자가 if 블록 안에 있으면 구문 해석까지 어긋난다(2026-09-03 실제로 멈춤).
// 그래서 판단과 안내는 전부 여기(Node)에서 한다.
import { spawnSync, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const productRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

console.log('치유 업무 시스템 — 최신 코드로 실행');
console.log('  소스를 준비하는 중입니다…');

const build = spawnSync('pnpm', ['--filter', '@chiyu/desktop', 'build'], {
  cwd: productRoot, encoding: 'utf8', shell: true
});

if (build.status !== 0) {
  console.error('\n준비하지 못했습니다. 아래 내용을 개발자에게 전달해 주십시오.\n');
  console.error((build.stdout ?? '') + (build.stderr ?? ''));
  console.error('\n창을 닫으셔도 됩니다.');
  await wait(120_000);                       // 사람이 읽을 시간을 준다. 키 입력을 기다리지 않는다.
  process.exit(1);
}

console.log('  앱을 엽니다.');
const child = spawn(process.execPath, [path.join(productRoot, 'scripts', 'open-demo-app.mjs')], {
  cwd: productRoot, stdio: 'inherit'
});
child.on('exit', (code) => process.exit(code ?? 0));
