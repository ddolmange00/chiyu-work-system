import { existsSync } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

export type DataFolderKind = 'import' | 'export' | 'backup';

export type DataFolders = {
  rootDir: string;
  importDir: string;
  exportDir: string;
  backupDir: string;
};

export const EXAMPLE_WORKBOOK_FILENAME = '치유_예시데이터_입력검수.xlsx';

export function resolveDataFolders(documentsDir: string, rootOverride?: string): DataFolders {
  const rootDir = path.resolve(rootOverride?.trim() || path.join(documentsDir, '치유 업무자료'));
  return {
    rootDir,
    importDir: path.join(rootDir, '가져오기'),
    exportDir: path.join(rootDir, '추출'),
    backupDir: path.join(rootDir, '백업')
  };
}

export function folderFor(folders: DataFolders, kind: DataFolderKind): string {
  return kind === 'import' ? folders.importDir : kind === 'backup' ? folders.backupDir : folders.exportDir;
}

export async function prepareDataFolders(documentsDir: string, resourcesRoot: string, rootOverride?: string): Promise<DataFolders> {
  const folders = resolveDataFolders(documentsDir, rootOverride);
  await Promise.all([folders.rootDir, folders.importDir, folders.exportDir, folders.backupDir].map((directory) => mkdir(directory, { recursive: true })));
  const exampleSource = path.join(resourcesRoot, 'examples', EXAMPLE_WORKBOOK_FILENAME);
  const exampleTarget = path.join(folders.importDir, EXAMPLE_WORKBOOK_FILENAME);
  if (existsSync(exampleSource) && !existsSync(exampleTarget)) await copyFile(exampleSource, exampleTarget);
  return folders;
}
