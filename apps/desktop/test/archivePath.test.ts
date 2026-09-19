import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { archiveSettingFile, clearArchivePathSetting, readArchivePathSetting, writeArchivePathSetting } from '../src/main/marketingRuntime.js';

const roots: string[] = [];
const makeRoot = async () => { const root = await mkdtemp(path.join(os.tmpdir(), 'chiyu-archive-path-')); roots.push(root); return root; };

afterEach(async () => {
  for (const root of roots.splice(0)) {
    const resolved = path.resolve(root);
    const prefix = `${path.resolve(os.tmpdir())}${path.sep}`.toLowerCase();
    if (!`${resolved}${path.sep}`.toLowerCase().startsWith(prefix) || !path.basename(resolved).startsWith('chiyu-archive-path-')) throw new Error(`INVALID_TEST_CLEANUP_PATH:${resolved}`);
    await rm(resolved, { recursive: true, force: true });
  }
});

it('설정 파일이 없으면 기본 폴더를 쓴다', async () => {
  const root = await makeRoot();
  const fallback = path.join(root, 'documents', '치유', '아카이브');
  expect(await readArchivePathSetting(path.join(root, 'user-data'), fallback)).toEqual({ path: fallback, isDefault: true });
});

it('고른 폴더를 적어 두고 다시 읽는다', async () => {
  const root = await makeRoot();
  const userData = path.join(root, 'user-data');
  const fallback = path.join(root, 'documents', '치유', '아카이브');
  const shared = path.join(root, 'OneDrive', '치유 공유');

  const saved = await writeArchivePathSetting(userData, shared, fallback);
  expect(saved).toEqual({ path: path.resolve(shared), isDefault: false });
  expect(JSON.parse(await readFile(archiveSettingFile(userData), 'utf8'))).toEqual({ archivePath: path.resolve(shared) });
  expect(await readArchivePathSetting(userData, fallback)).toEqual({ path: path.resolve(shared), isDefault: false });
});

it('기본 폴더를 고르면 설정 파일을 남기지 않는다', async () => {
  const root = await makeRoot();
  const userData = path.join(root, 'user-data');
  const fallback = path.join(root, 'documents', '치유', '아카이브');

  await writeArchivePathSetting(userData, path.join(root, 'somewhere'), fallback);
  const back = await writeArchivePathSetting(userData, fallback, fallback);
  expect(back).toEqual({ path: path.resolve(fallback), isDefault: true });
  await expect(readFile(archiveSettingFile(userData), 'utf8')).rejects.toThrow();
});

it('설정 파일이 깨져 있어도 기본 폴더로 돌아간다', async () => {
  const root = await makeRoot();
  const userData = path.join(root, 'user-data');
  const fallback = path.join(root, 'documents', '치유', '아카이브');
  await writeArchivePathSetting(userData, path.join(root, 'shared'), fallback);
  await writeFile(archiveSettingFile(userData), '{망가진 JSON', 'utf8');
  expect(await readArchivePathSetting(userData, fallback)).toEqual({ path: fallback, isDefault: true });

  expect(await clearArchivePathSetting(userData, fallback)).toEqual({ path: path.resolve(fallback), isDefault: true });
});
