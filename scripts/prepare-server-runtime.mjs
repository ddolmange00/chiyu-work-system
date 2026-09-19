import { cp, lstat, mkdir, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtimeRoot = path.join(productRoot, '.runtime');
const stageRoot = path.join(runtimeRoot, 'embedded', 'server');
const publicSource = path.resolve(productRoot, '..', '운영', 'data');
const canonicalArchiveStructureSource = path.join(publicSource, 'precedents', 'archive_structure.jsonl');
const archiveStructureSource = canonicalArchiveStructureSource;
const requireArchiveStructure = process.argv.includes('--require-archive-structure');
const runtimePrefix = `${path.resolve(runtimeRoot)}${path.sep}`.toLowerCase();
if (!`${path.resolve(stageRoot)}${path.sep}`.toLowerCase().startsWith(runtimePrefix)) {
  throw new Error(`INVALID_SERVER_STAGE_PATH:${stageRoot}`);
}
if (requireArchiveStructure && !existsSync(archiveStructureSource)) {
  throw new Error(`ARCHIVE_STRUCTURE_REQUIRED:${archiveStructureSource}`);
}

async function sha256File(file) {
  const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');
}

await rm(stageRoot, { recursive: true, force: true });
await mkdir(path.dirname(stageRoot), { recursive: true });
const pnpmCliCandidates = [
  process.env.npm_execpath,
  process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules', 'pnpm', 'bin', 'pnpm.cjs') : undefined
].filter(Boolean);
const pnpmCli = pnpmCliCandidates.find((candidate) => existsSync(candidate));
if (!pnpmCli) throw new Error('PNPM_CLI_NOT_FOUND');
const deployed = spawnSync(process.execPath, [pnpmCli, '--config.inject-workspace-packages=true', '--config.node-linker=hoisted', '--filter', '@chiyu/api', 'deploy', stageRoot, '--prod'], {
  cwd: productRoot,
  stdio: 'inherit',
  env: { ...process.env, CI: 'true' }
});
if (deployed.status !== 0) throw new Error(`API_DEPLOY_FAILED:${deployed.status ?? 'spawn'}`);

for (const packageName of ['contracts', 'domain', 'security']) {
  const packageRoot = path.join(stageRoot, 'node_modules', '@chiyu', packageName);
  const packageStat = await lstat(packageRoot);
  let packageRootPhysical = await realpath(packageRoot);
  const stagePrefix = `${path.resolve(stageRoot)}${path.sep}`.toLowerCase();
  if (!`${path.resolve(packageRootPhysical)}${path.sep}`.toLowerCase().startsWith(stagePrefix)) {
    const workspacePrefix = `${path.resolve(productRoot, 'packages')}${path.sep}`.toLowerCase();
    if (!packageStat.isSymbolicLink() || !`${path.resolve(packageRootPhysical)}${path.sep}`.toLowerCase().startsWith(workspacePrefix)) {
      throw new Error(`DEPLOYED_PACKAGE_ESCAPES_STAGE:${packageName}:${packageRootPhysical}`);
    }
    const workspaceSource = packageRootPhysical;
    await unlink(packageRoot);
    await mkdir(packageRoot, { recursive: true });
    await cp(path.join(workspaceSource, 'package.json'), path.join(packageRoot, 'package.json'));
    await cp(path.join(workspaceSource, 'dist'), path.join(packageRoot, 'dist'), { recursive: true });
    packageRootPhysical = packageRoot;
  }
  const manifestPath = path.join(packageRootPhysical, 'package.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.exports = { '.': './dist/src/index.js' };
  // pnpm deploy may materialize workspace files as hard links. Unlink first so
  // rewriting the runtime manifest never changes the source workspace manifest.
  await rm(manifestPath, { force: true });
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await rm(path.join(packageRootPhysical, 'src'), { recursive: true, force: true });
  await rm(path.join(packageRootPhysical, 'test'), { recursive: true, force: true });
}

for (const relative of ['src', 'test', 'scripts', 'tsconfig.json']) {
  await rm(path.join(stageRoot, relative), { recursive: true, force: true });
}
await cp(path.join(productRoot, 'db'), path.join(stageRoot, 'db'), { recursive: true });
await mkdir(path.join(stageRoot, 'scripts', 'lib'), { recursive: true });
for (const relative of ['migrate.mjs', 'seed-core.mjs', 'import-existing-public-data.mjs', 'run-once.mjs']) {
  await cp(path.join(productRoot, 'scripts', relative), path.join(stageRoot, 'scripts', relative));
}
await cp(path.join(productRoot, 'scripts', 'lib', 'default-forms.mjs'), path.join(stageRoot, 'scripts', 'lib', 'default-forms.mjs'));
await cp(path.join(productRoot, 'scripts', 'lib', 'default-news-watches.mjs'), path.join(stageRoot, 'scripts', 'lib', 'default-news-watches.mjs'));
await cp(path.join(productRoot, 'scripts', 'lib', 'public-archive-upsert.mjs'), path.join(stageRoot, 'scripts', 'lib', 'public-archive-upsert.mjs'));

const publicTarget = path.join(stageRoot, 'public-data');
await mkdir(path.join(publicTarget, 'precedents'), { recursive: true });
const archiveFiles = [
  'court_scourt.jsonl', 'court_web.jsonl', 'court.jsonl', 'jaesim_body.jsonl', 'jaesim.jsonl',
  'jilbyung_reason.jsonl', 'jilbyung.jsonl', 'lessons.jsonl', 'simsa.jsonl'
];
for (const filename of archiveFiles) {
  await cp(path.join(publicSource, 'precedents', filename), path.join(publicTarget, 'precedents', filename));
}
if (existsSync(archiveStructureSource)) {
  const compressedName = 'archive_structure.jsonl.gz';
  await pipeline(
    createReadStream(archiveStructureSource),
    createGzip({ level: 9 }),
    createWriteStream(path.join(publicTarget, 'precedents', compressedName), { flags: 'w' })
  );
  archiveFiles.push(compressedName);
}
await cp(path.join(publicSource, 'spots.json'), path.join(publicTarget, 'spots.json'));
const publicDataFiles=[...archiveFiles.map(filename=>`precedents/${filename}`),'spots.json'];
const publicDataManifest=[];
for(const relative of publicDataFiles){const file=path.join(publicTarget,...relative.split('/'));publicDataManifest.push({file:relative,sha256:await sha256File(file)})}
const publicDataVersion=createHash('sha256').update(JSON.stringify(publicDataManifest)).digest('hex');

const required = [
  'dist/src/server.js', 'node_modules/pg/package.json', 'node_modules/@chiyu/domain/dist/src/index.js',
  'scripts/migrate.mjs', 'scripts/seed-core.mjs', 'scripts/import-existing-public-data.mjs',
  'scripts/run-once.mjs', 'scripts/lib/default-news-watches.mjs', 'scripts/lib/public-archive-upsert.mjs',
  'db/migrations/0001_roles.sql', 'public-data/precedents/jilbyung.jsonl', 'public-data/precedents/simsa.jsonl'
];
if (requireArchiveStructure) required.push('public-data/precedents/archive_structure.jsonl.gz');
for (const relative of required) await lstat(path.join(stageRoot, ...relative.split('/')));
await writeFile(path.join(stageRoot, 'runtime.json'), `${JSON.stringify({
  format: 2,
  preparedAt: new Date().toISOString(),
  archiveStructureRequired: requireArchiveStructure,
  archiveFiles,
  publicDataVersion,
  publicDataManifest
}, null, 2)}\n`, 'utf8');
process.stdout.write(`내장 API·공개 아카이브 런타임 준비 완료: ${stageRoot}\n`);
