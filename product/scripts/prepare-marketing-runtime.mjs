// 마케팅 엔진이 설치본 안에서 돌 파이썬을 만든다.
//
// 왜 venv 를 쓰지 않나
//   `.runtime/marketing-python` 은 venv 라 만든 컴퓨터의 시스템 파이썬을 참조한다
//   (pyvenv.cfg 의 home). 그대로 동봉하면 사무소 PC 에 같은 파이썬이 없어 실행되지 않는다.
//   그래서 python.org 의 embeddable 배포본을 받아 필요한 꾸러미만 깔아 통째로 넣는다.
//
// 이미 만들어져 있으면 아무것도 하지 않는다. 빌드마다 200MB 를 다시 받지 않기 위해서다.
// 다시 만들려면 `--force` 를 준다.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const PYTHON_VERSION = '3.12.10';
const ARCHIVE = `python-${PYTHON_VERSION}-embed-amd64.zip`;
const SOURCE = `https://www.python.org/ftp/python/${PYTHON_VERSION}/${ARCHIVE}`;
const GET_PIP = 'https://bootstrap.pypa.io/get-pip.py';

const productRoot = path.resolve(import.meta.dirname, '..');
const target = path.join(productRoot, '.runtime', 'marketing-embedded');
const requirements = path.join(productRoot, 'apps', 'desktop', 'marketing', 'engine', 'requirements.txt');
const python = path.join(target, 'python.exe');
const force = process.argv.includes('--force');

function run(command, args, options = {}) {
  execFileSync(command, args, { stdio: 'inherit', ...options });
}

function ready() {
  if (!existsSync(python)) return false;
  try {
    execFileSync(python, ['-c', 'import pandas, openpyxl, requests, dotenv'], { stdio: 'ignore' });
    return true;
  } catch { return false; }
}

if (!force && ready()) {
  console.log('마케팅 파이썬 런타임이 이미 준비돼 있습니다.');
  process.exit(0);
}

if (process.platform !== 'win32') {
  console.error('이 런타임은 Windows 설치본용입니다.');
  process.exit(1);
}

console.log(`마케팅 파이썬 런타임을 만듭니다 — Python ${PYTHON_VERSION} (${SOURCE})`);
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });

const archivePath = path.join(target, ARCHIVE);
run('curl.exe', ['-fsSL', '-o', archivePath, SOURCE]);
run('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${archivePath}' -DestinationPath '${target}' -Force`]);
rmSync(archivePath, { force: true });

// embeddable 배포본은 기본으로 site 를 끄기 때문에 pip 로 깐 꾸러미를 찾지 못한다.
writeFileSync(
  path.join(target, `python${PYTHON_VERSION.split('.').slice(0, 2).join('')}._pth`),
  // embeddable 파이썬은 ._pth 가 있으면 스크립트 폴더·PYTHONPATH 를 경로에 넣지 않아 `from chiyu import …` 가 죽는다
  // (2026-09-13 실사고: 기기별 진입가 종료코드 1). 엔진 폴더를 두 배치(설치본 marketing\runtime 옆 · 개발 .runtime 옆) 모두 적는다.
  ['python312.zip', '.', 'Lib/site-packages', '../engine', '../../apps/desktop/marketing/engine', '', '# site 를 켜야 pip 로 깐 꾸러미를 찾는다', 'import site', ''].join('\n'),
  'utf8'
);

const getPip = path.join(target, 'get-pip.py');
run('curl.exe', ['-fsSL', '-o', getPip, GET_PIP]);
run(python, [getPip, '--no-warn-script-location', '-q']);
rmSync(getPip, { force: true });

run(python, ['-m', 'pip', 'install', '-q', '--no-warn-script-location', '-r', requirements]);

if (!ready()) {
  console.error('런타임을 만들었지만 꾸러미를 불러오지 못했습니다.');
  process.exit(1);
}
const versions = execFileSync(python, ['-c', 'import pandas, openpyxl, requests; print(pandas.__version__, openpyxl.__version__, requests.__version__)'], { encoding: 'utf8' }).trim();
console.log(`준비 완료 — pandas·openpyxl·requests ${versions}`);
