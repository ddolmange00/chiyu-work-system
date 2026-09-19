// 브라우저에서 바로 열 수 있는 화면 미리보기 한 장을 만든다.
//
// 포장(설치본)은 800MB·30분이 걸린다. 화면만 확인하려고 그것을 기다릴 이유가 없다.
// 여기서는 렌더러만 빌드하고 CSS·JS·글꼴을 한 파일에 넣어, 파일 하나로 화면을 볼 수 있게 한다.
// 자료는 실제 앱에서 미리 받아 둔 응답을 쓴다(scripts/capture-preview-data.mjs).
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const productRoot = path.resolve('.');
const desktopRoot = path.join(productRoot, 'apps', 'desktop');
const snapshot = path.join(desktopRoot, 'preview', 'preview-data.json');
if (!existsSync(snapshot)) {
  console.error('미리보기 자료가 없습니다. 먼저 `pnpm preview:capture` 를 실행하십시오.');
  process.exit(1);
}

const outDir = path.join(desktopRoot, 'preview-dist');
if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });

console.log('렌더러를 미리보기 모드로 빌드합니다…');
execFileSync('npx', ['vite', 'build', '--outDir', path.relative(path.join(desktopRoot, 'src', 'renderer'), outDir), '--emptyOutDir'], {
  cwd: desktopRoot, stdio: 'inherit', shell: true,
  env: { ...process.env, VITE_CHIYU_PREVIEW: '1' }
});

const assetsDir = path.join(outDir, 'assets');
const assets = readdirSync(assetsDir);
const read = (suffix) => {
  const name = assets.find((file) => file.endsWith(suffix));
  if (!name) throw new Error(`${suffix} 산출물을 찾지 못했습니다`);
  return { name, buffer: readFileSync(path.join(assetsDir, name)) };
};

const css = read('.css');
const js = read('.js');

// 글꼴·그림은 data: 로 바꿔 파일 하나로 만든다. 링크 하나만 열면 되게.
const mime = { '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg' };
let cssText = css.buffer.toString('utf8');
let jsText = js.buffer.toString('utf8');
let inlined = 0;
for (const file of assets) {
  const ext = path.extname(file);
  if (!mime[ext]) continue;
  const dataUri = `data:${mime[ext]};base64,${readFileSync(path.join(assetsDir, file)).toString('base64')}`;
  const before = cssText.length + jsText.length;
  cssText = cssText.split(`./${file}`).join(dataUri).split(file).join(dataUri);
  jsText = jsText.split(`./assets/${file}`).join(dataUri).split(file).join(dataUri);
  if (cssText.length + jsText.length !== before) inlined++;
}

const title = '치유 업무 시스템';
const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${cssText}</style>
</head>
<body>
<div id="root"></div>
<script type="module">${jsText}</script>
</body>
</html>
`;

mkdirSync(path.join(productRoot, 'artifacts'), { recursive: true });
const target = path.join(productRoot, 'artifacts', 'chiyu-screen-preview.html');
writeFileSync(target, html, 'utf8');

// 발행용은 껍데기(doctype·html·head·body)를 발행 쪽이 씌우므로 알맹이만 낸다.
const shared = `<title>${title}</title>\n<style>${cssText}</style>\n<div id="root"></div>\n<script type="module">${jsText}</script>\n`;
const publishTarget = path.join(productRoot, 'artifacts', 'chiyu-screen-preview.artifact.html');
writeFileSync(publishTarget, shared, 'utf8');

rmSync(outDir, { recursive: true, force: true });

console.log(`\n한 파일로 만들었습니다 — ${(Buffer.byteLength(html) / 1048576).toFixed(1)}MB (자산 ${inlined}개 내장)`);
console.log(`  브라우저에서 바로 열기: ${target}`);
console.log(`  발행용(껍데기 없음):   ${publishTarget}`);
