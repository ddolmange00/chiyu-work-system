// 저장소에 API 키·비밀번호·개인키가 들어가지 않았는지 보는 검사. 키는 노무사(사무소)가 앱의 API 설정 화면에서 직접 넣는다.
//   node scripts/check-secrets.mjs        # 추적 중인 파일만 본다. 걸리면 종료 코드 1
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..');
const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\0').filter(Boolean);
const SKIP = /(^|\/)(pnpm-lock\.yaml|.*\.lock)$|\.(png|jpe?g|gif|ico|woff2?|ttf|otf|pdf|docx?|xlsx?|hwpx?|zip|sqlite3?|enc)$/i;
const RULES = [
  ['공급자 API 키', /\b(sk-or-v1-[A-Za-z0-9]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/],
  ['개인키', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['키·비밀번호에 값을 직접 대입', /\b(NAVER_(?:API|SECRET)_KEY|NCP_[A-Z_]*KEY|EXA_API_KEY|OPENROUTER_API_KEY|ANTHROPIC_API_KEY|CHIYU_AD_CUSTOMER_ID|CUSTOMER_ID)\s*[=:]\s*['"]?[A-Za-z0-9_/+=-]{12,}/]
];
// 데모·예시로 일부러 둔 값(공개되어도 되는 가짜 값)
const ALLOW = [/^product\/\.env\.(demo|example)$/, /^product\/scripts\/check-secrets\.mjs$/, /\/test\//, /\.test\.[cm]?[jt]s$/];
let bad = 0;
for (const file of files) {
  if (SKIP.test(file) || ALLOW.some(rule => rule.test(file))) continue;
  let text; try { text = readFileSync(path.join(root, file), 'utf8'); } catch { continue; }
  if (text.length > 4 * 1024 * 1024) continue;
  for (const [name, rule] of RULES) {
    const hit = rule.exec(text);
    if (hit) { bad++; console.error(`비밀값 의심 [${name}] ${file}: ${hit[0].slice(0, 12)}… (값은 숨김)`); }
  }
}
if (bad) { console.error(`\n${bad}건. 키는 저장소에 두지 말고 앱의 API 설정 화면에서 입력하세요.`); process.exit(1); }
console.log(`비밀값 검사 통과 — 추적 파일 ${files.length}개`);
