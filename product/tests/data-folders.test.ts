import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { folderFor, resolveDataFolders } from '../apps/desktop/src/main/dataFolders.js';

describe('desktop data folders', () => {
  it('uses one stable import/export root under Documents by default', () => {
    const folders = resolveDataFolders('C:\\Users\\tester\\Documents');

    expect(folders.rootDir).toBe(path.resolve('C:\\Users\\tester\\Documents', '치유 업무자료'));
    expect(folderFor(folders, 'import')).toBe(path.join(folders.rootDir, '가져오기'));
    expect(folderFor(folders, 'export')).toBe(path.join(folders.rootDir, '추출'));
  });

  it('honors an explicit test or deployment override', () => {
    const folders = resolveDataFolders('C:\\Users\\tester\\Documents', 'C:\\fixture\\치유');

    expect(folders.rootDir).toBe(path.resolve('C:\\fixture\\치유'));
    expect(folders.importDir).toBe(path.join(folders.rootDir, '가져오기'));
    expect(folders.exportDir).toBe(path.join(folders.rootDir, '추출'));
  });
});
