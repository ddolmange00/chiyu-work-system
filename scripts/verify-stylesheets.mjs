// 화면 CSS 를 브라우저 파서에 그대로 먹여 「조용히 죽은 규칙」을 잡는다.
//
// 2026-09-03 실제 사고: 스타일시트를 손으로 고치다 구문을 깨뜨렸는데 빌드는 통과했다.
// CSS 파서는 잘못된 규칙을 만나도 오류를 내지 않는다 — 그 규칙 하나를 버리거나(경미),
// 열린 구문을 만나면 파일 끝까지 통째로 버린다(치명, 실제로 150개가 사라졌다).
// 빌드도 타입 검사도 이것을 못 잡으므로 여기서 잡는다.
//
// 검사 둘:
//   ① 파서가 파일 끝까지 갔는가 — 마지막 최상위 선택자가 결과에 있는가.
//   ② 스타일 규칙 수가 원본과 같은가 — 하나라도 조용히 버려지면 실패.
// at-rule(@media·@keyframes·@container)은 브라우저가 세는 방식이 달라 셈에서 뺀다.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const renderer = path.join(path.resolve('.'), 'apps', 'desktop', 'src', 'renderer');
const files = readdirSync(renderer).filter((name) => name.endsWith('.css')).sort();
if (!files.length) { console.error('검사할 스타일시트가 없습니다.'); process.exit(1); }

/** 최상위 규칙을 훑어 일반 스타일 규칙 수와 마지막 선택자를 낸다. */
function scan(css) {
  let depth = 0, selStart = 0, bodyStart = -1, styleRules = 0, last = '', broken = false;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '{') { if (depth === 0) bodyStart = i; depth++; }
    else if (ch === '}') {
      depth--;
      if (depth < 0) { broken = true; break; }
      if (depth === 0) {
        const sel = css.slice(selStart, bodyStart).replace(/\/\*[\s\S]*?\*\//g, '').trim();
        if (sel && !sel.startsWith('@')) { styleRules++; last = sel; }
        selStart = i + 1;
      }
    }
  }
  return { styleRules, last, broken: broken || depth !== 0 };
}

const browser = await chromium.launch();
const page = await browser.newPage();
let failed = 0;

for (const name of files) {
  const css = readFileSync(path.join(renderer, name), 'utf8');
  const source = scan(css);
  if (source.broken) { console.log(`  ✗ ${name.padEnd(20)} 중괄호가 맞지 않습니다`); failed++; continue; }

  const result = await page.evaluate(({ text, tail }) => {
    const style = document.createElement('style');
    style.textContent = text; document.head.appendChild(style);
    const rules = [...style.sheet.cssRules];
    const norm = (s) => s.replace(/\s+/g, ' ').trim();
    const styleRules = rules.filter((r) => r.selectorText);
    const reachedEnd = !tail || styleRules.some((r) => norm(r.selectorText) === norm(tail));
    style.remove();
    return { count: styleRules.length, reachedEnd, last: rules.at(-1)?.selectorText ?? '(없음)' };
  }, { text: css, tail: source.last });

  if (!result.reachedEnd) {
    console.log(`  ✗ ${name.padEnd(20)} 파서가 중간에서 끊겼습니다 — 파일 끝의 「${source.last.slice(0, 44)}」를 못 읽었습니다`);
    console.log(`      마지막으로 살아남은 규칙: ${result.last}`);
    failed++;
  } else if (result.count !== source.styleRules) {
    console.log(`  ✗ ${name.padEnd(20)} 규칙 ${source.styleRules - result.count}개를 파서가 조용히 버립니다 (${source.styleRules} → ${result.count})`);
    failed++;
  } else {
    console.log(`  ✓ ${name.padEnd(20)} 규칙 ${result.count}개 전부 읽힘`);
  }
}
await browser.close();
if (failed) { console.error(`\n스타일시트 ${failed}개에 문제가 있습니다.`); process.exit(1); }
console.log('\n모든 스타일시트가 온전합니다.');
