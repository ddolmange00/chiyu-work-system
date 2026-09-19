import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { EXAMPLE_WORKBOOK_FILENAME, prepareDataFolders } from '../src/main/dataFolders.js';

const temporaryRoots: string[] = [];

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) {
    const resolved = path.resolve(root);
    const tempPrefix = `${path.resolve(os.tmpdir())}${path.sep}`.toLowerCase();
    if (!`${resolved}${path.sep}`.toLowerCase().startsWith(tempPrefix) || !path.basename(resolved).startsWith('chiyu-data-folders-')) throw new Error(`INVALID_TEST_CLEANUP_PATH:${resolved}`);
    await rm(resolved, { recursive: true, force: true });
  }
});

it('creates data folders and copies the bundled example workbook once without overwriting user edits', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'chiyu-data-folders-'));
  temporaryRoots.push(root);
  const documentsDir = path.join(root, 'documents');
  const resourcesRoot = path.join(root, 'resources');
  const examplesDir = path.join(resourcesRoot, 'examples');
  await mkdir(examplesDir, { recursive: true });
  await writeFile(path.join(examplesDir, EXAMPLE_WORKBOOK_FILENAME), 'bundled-example');

  const folders = await prepareDataFolders(documentsDir, resourcesRoot);
  const target = path.join(folders.importDir, EXAMPLE_WORKBOOK_FILENAME);
  expect(existsSync(folders.exportDir)).toBe(true);
  expect(existsSync(folders.backupDir)).toBe(true);
  expect(await readFile(target, 'utf8')).toBe('bundled-example');

  await writeFile(target, 'user-edited');
  await prepareDataFolders(documentsDir, resourcesRoot);
  expect(await readFile(target, 'utf8')).toBe('user-edited');
});
