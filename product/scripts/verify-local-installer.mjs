import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { loadStructuredArchiveManifest } from './build-local-public-archive.mjs';

const runFile = promisify(execFile);
const productRoot = path.resolve('.');
const productPackage = JSON.parse(await readFile(path.join(productRoot, 'package.json'), 'utf8'));
const structuredManifest = loadStructuredArchiveManifest(path.join(productRoot, '.runtime', 'structured-archive-ready.json'));
const installer = path.resolve(process.argv[2] || path.join(productRoot, 'apps', 'desktop', 'release', `치유_업무시스템_설치_${productPackage.version}.exe`));
const sevenZip = path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache', '7zip@1.0.0', '7zip-win-x64-a34pt', 'bin', '7za.exe');
const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-installer-'));

async function filesBelow(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
}

try {
  process.stdout.write('installer verification: extracting\n');
  await runFile(sevenZip, ['x', installer, `-o${root}`, '-y'], { windowsHide: true, maxBuffer: 20 * 1024 * 1024 });

  process.stdout.write('installer verification: checking resources\n');
  const appRoot = path.join(root, 'resources', 'app');
  const archivePath = path.join(root, 'resources', 'archive', 'public-archive.sqlite3');
  const packageJson = JSON.parse(await readFile(path.join(appRoot, 'package.json'), 'utf8'));
  if (packageJson.version !== productPackage.version) throw new Error(`INSTALLER_VERSION_MISMATCH:${packageJson.version}/${productPackage.version}`);
  for (const runtimeModule of ['@chiyu/archive-query', '@chiyu/case-forms', '@chiyu/case-workbook', 'xlsx']) {
    try { await stat(path.join(appRoot, 'node_modules', ...runtimeModule.split('/'), 'package.json')); }
    catch { throw new Error(`INSTALLER_RUNTIME_MODULE_MISSING:${runtimeModule}`); }
  }
  process.stdout.write('installer verification: checking staged main files\n');
  if ((await filesBelow(path.join(appRoot, 'dist-main'))).some((file) => path.basename(file) === 'embeddedServer.js')) throw new Error('INSTALLER_CONTAINS_EMBEDDED_SERVER');
  process.stdout.write('installer verification: checking embedded directory\n');
  try { await stat(path.join(root, 'resources', 'embedded')); throw new Error('INSTALLER_CONTAINS_SERVER_RESOURCES'); } catch (error) { if (error.code !== 'ENOENT') throw error; }

  process.stdout.write('installer verification: checking archive database\n');
  const archive = new DatabaseSync(archivePath, { readOnly: true });
  let quickCheck;
  let publicArchive;
  let diseaseTenure;
  let coverage;
  let reasonItemIndex;
  try {
    quickCheck = archive.prepare('PRAGMA quick_check').get().quick_check;
    publicArchive = Number(archive.prepare('SELECT count(*) AS total FROM archive_item').get().total);
    reasonItemIndex = archive.prepare('PRAGMA index_info(archive_reason_item_code_idx)').all().map((row) => String(row.name)).join(',');
    diseaseTenure = archive.prepare("SELECT title,occupation,tenure_text,tenure_months,content_status FROM archive_item WHERE source_id='comwel_jilbyung_web:240020210001371'").get();
    coverage = archive.prepare(`SELECT
      COUNT(*) FILTER (WHERE structure_version=?) AS structured,
      COUNT(*) FILTER (WHERE tenure_months IS NOT NULL) AS tenure,
      COUNT(*) FILTER (WHERE NULLIF(occupation,'') IS NOT NULL) AS occupation,
      COUNT(*) FILTER (WHERE NULLIF(body_part,'') IS NOT NULL) AS body_part,
      COUNT(*) FILTER (WHERE NULLIF(COALESCE(disease_name_ko,disease_name),'') IS NOT NULL) AS disease,
      COUNT(*) FILTER (WHERE NULLIF(decision_reason,'') IS NOT NULL) AS decision_reason,
      COUNT(*) FILTER (WHERE NULLIF(why_win,'') IS NOT NULL OR NULLIF(why_lose,'') IS NOT NULL) AS decision_factors
      FROM archive_item`).get(structuredManifest.structure_version);
  } finally {
    archive.close();
  }
  process.stdout.write('installer verification: archive database ok\n');
  if (quickCheck !== 'ok' || publicArchive !== 149008
    || reasonItemIndex !== 'archive_id,code'
    || Number(coverage?.structured) !== 149008
    || Number(coverage?.tenure) < Number(structuredManifest.coverage?.withTenure ?? 0)
    || Number(coverage?.occupation) < Number(structuredManifest.coverage?.withOccupation ?? 0)
    || Number(coverage?.body_part) < 38000 || Number(coverage?.disease) < Number(structuredManifest.coverage?.diseaseRecords ?? 0)
    || Number(coverage?.decision_reason) < Number(structuredManifest.coverage?.withDecisionReason ?? 0)
    || Number(coverage?.decision_factors) < Math.floor(Number(coverage?.decision_reason) * 0.25)
    || diseaseTenure?.title !== '(우) 견관절 회전근개 파열 외 16개 상병'
    || diseaseTenure?.occupation !== '보항후산원, 굴진후산원'
    || diseaseTenure?.tenure_text !== '18년 10개월' || Number(diseaseTenure?.tenure_months) !== 226
    || diseaseTenure?.content_status !== 'source_extracted') throw new Error(`INSTALLER_ARCHIVE_INVALID:${quickCheck}:${publicArchive}:${JSON.stringify({ coverage, diseaseTenure })}`);

  process.stdout.write('installer verification: scanning local-only bundle\n');
  const textFiles = (await filesBelow(appRoot)).filter((file) => ['.js', '.html'].includes(path.extname(file)));
  for (const file of textFiles) {
    const source = await readFile(file, 'utf8');
    if (source.includes('127.0.0.1:43100') || source.includes('127.0.0.1:55439') || source.includes('서버·Vault 연결 설정')) {
      throw new Error(`INSTALLER_CONTAINS_SERVER_CONNECTION:${file}`);
    }
  }

  const rootEntries = await readdir(root, { withFileTypes: true });
  const executableCandidates = [];
  for (const entry of rootEntries) {
    if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.exe') continue;
    const candidate = path.join(root, entry.name);
    executableCandidates.push({ candidate, size: (await stat(candidate)).size });
  }
  executableCandidates.sort((left, right) => right.size - left.size);
  const executablePath = executableCandidates[0]?.candidate;
  if (!executablePath || executableCandidates[0].size < 100_000_000) throw new Error('PACKAGED_APP_EXECUTABLE_NOT_FOUND');

  process.stdout.write('installer verification: running extracted app UI\n');
  const ui = await runFile(process.execPath, [path.join(productRoot, 'scripts', 'verify-local-ui.mjs')], {
    cwd: productRoot,
    windowsHide: true,
    env: { ...process.env, CHIIYU_TEST_EXECUTABLE: executablePath },
    maxBuffer: 20 * 1024 * 1024
  });
  process.stdout.write(ui.stdout);

  process.stdout.write('installer verification: running extracted marketing console\n');
  const marketingUi = await runFile(process.execPath, [path.join(productRoot, 'scripts', 'verify-marketing-ui.mjs')], {
    cwd: productRoot,
    windowsHide: true,
    env: { ...process.env, CHIIYU_TEST_EXECUTABLE: executablePath },
    maxBuffer: 20 * 1024 * 1024
  });
  process.stdout.write(marketingUi.stdout);

  process.stdout.write('installer verification: hashing installer\n');
  const installerBytes = await readFile(installer);
  process.stdout.write(`${JSON.stringify({ installer, bytes: installerBytes.length, sha256: createHash('sha256').update(installerBytes).digest('hex').toUpperCase(), version: packageJson.version, resources: 'local-only', publicArchive, reasonItemIndex, coverage, diseaseTenure: { title: diseaseTenure.title, occupation: diseaseTenure.occupation, text: diseaseTenure.tenure_text, months: diseaseTenure.tenure_months }, quickCheck, extractedUi: 'ok', extractedMarketing: '50-rows-and-queues:ok' })}\n`);
} finally {
  const resolved = path.resolve(root);
  const prefix = path.resolve(tmpdir()) + path.sep;
  if (!resolved.startsWith(prefix) || !path.basename(resolved).startsWith('chiyu-local-installer-')) throw new Error(`UNSAFE_TEMP_PATH:${resolved}`);
  await rm(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
