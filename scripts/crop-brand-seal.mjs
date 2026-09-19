// 기존 호출 지점을 유지하면서 첨부된 치유 심볼을 공통 브랜드 자산으로 만든다.
//
//   node scripts/crop-brand-seal.mjs
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve('.');
const script = path.join(root, 'scripts', 'prepare-brand-assets.py');
const result = spawnSync('python', [script], { cwd: root, stdio: 'inherit' });

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
