import { copyFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const productRoot = path.resolve(apiRoot, '..', '..');
const workspaceRoot = path.resolve(productRoot, '..');
const workbookPath = path.join(workspaceRoot, '치유 로우데이터.xlsx');
const backupRoot = path.join(productRoot, 'backups');
const backups = (await readdir(backupRoot)).filter((name) => /^치유 로우데이터_원본_\d+\.xlsx$/.test(name));
const candidates = await Promise.all(backups.map(async (name) => ({ name, stat: await stat(path.join(backupRoot, name)) })));
const source = candidates.sort((left, right) => right.stat.size - left.stat.size || right.name.localeCompare(left.name))[0];
if (!source) throw new Error('ORIGINAL_WORKBOOK_BACKUP_NOT_FOUND');
const sourceName = source.name;
const sourcePath = path.join(backupRoot, sourceName);
const sourceStat = source.stat;
await copyFile(sourcePath, workbookPath);
const targetStat = await stat(workbookPath);
console.log(JSON.stringify({ source: sourcePath, target: workbookPath, sourceBytes: sourceStat.size, targetBytes: targetStat.size }, null, 2));
