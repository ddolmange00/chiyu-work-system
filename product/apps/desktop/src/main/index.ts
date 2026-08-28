import { app, BrowserWindow, dialog, ipcMain, safeStorage, screen, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRecoveryPackage, importRecoveryPackage, openSensitiveData, operatorKeyStatus, sealSensitiveData } from './operatorVault.js';
import { folderFor, prepareDataFolders, type DataFolderKind } from './dataFolders.js';
import { LocalVaultError, openLocalVault, type LocalVault } from './localVault.js';

app.setName('치유 업무 시스템');
app.setAppUserModelId('kr.chiyu.worksystem');
const testUserData = process.env.CHIIYU_TEST_MODE === '1' ? process.env.CHIIYU_TEST_USER_DATA_DIR : undefined;
const userDataOverride = process.env.CHIIYU_USER_DATA_ROOT?.trim() || testUserData;
app.setPath('userData', userDataOverride ? path.resolve(userDataOverride) : path.join(app.getPath('appData'), '치유 업무 시스템'));

let localVault: LocalVault | null = null;
let localVaultError: Error | null = null;

let splashWindow: BrowserWindow | null = null;

function splashMarkup(): string {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>치유 업무 시스템</title>
<style>
  :root{color-scheme:light}
  body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;
    background:#edf3f1;color:#12332c;font-family:'Malgun Gothic','맑은 고딕',system-ui,sans-serif;-webkit-user-select:none}
  h1{margin:0;font-size:17px;font-weight:700;letter-spacing:-0.2px}
  p{margin:0;font-size:13px;color:#4a6b62;min-height:19px}
  .bar{width:280px;height:6px;border-radius:99px;background:#d3e2dd;overflow:hidden}
  .bar span{display:block;width:40%;height:100%;border-radius:99px;background:#1f7a63;
    animation:slide 1.25s ease-in-out infinite}
  @keyframes slide{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}
  small{font-size:11px;color:#6f8b83}
</style></head><body>
  <h1>치유 업무 시스템을 준비하고 있습니다</h1>
  <div class="bar"><span></span></div>
  <p id="step">시작하는 중…</p>
  <small>판례 아카이브는 이 컴퓨터 안에 설치되어 있어 인터넷 연결이 없어도 열립니다.</small>
</body></html>`;
}

async function openSplash(): Promise<void> {
  // 준비 화면이 실패해도 본 화면 기동을 막아서는 안 된다.
  try {
  splashWindow = new BrowserWindow({
    width: 460, height: 240, center: true, frame: false, resizable: false, movable: true,
    backgroundColor: '#edf3f1', show: false, skipTaskbar: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, devTools: false }
  });
  await splashWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(splashMarkup())}`);
  splashWindow.show();
  } catch { splashWindow = null; }
}

function splashStep(message: string): void {
  if (!splashWindow || splashWindow.isDestroyed()) return;
  const safe = JSON.stringify(message);
  void splashWindow.webContents.executeJavaScript(`document.getElementById('step').textContent=${safe}`).catch(() => undefined);
}

function closeSplash(): void {
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.destroy();
  splashWindow = null;
}

function publicArchivePath(): string {
  const override = process.env.CHIIYU_PUBLIC_ARCHIVE_PATH?.trim();
  if (override) return path.resolve(override);
  if (app.isPackaged) return path.join(process.resourcesPath, 'archive', 'public-archive.sqlite3');
  return path.resolve(app.getAppPath(), '..', '..', '.runtime', 'local', 'public-archive.sqlite3');
}

function localKeyPath(): string {
  return path.join(app.getPath('userData'), '개인금고', 'local-key.vault');
}

async function loadOrCreateLocalKey(): Promise<Buffer> {
  if (!safeStorage.isEncryptionAvailable()) throw new LocalVaultError('OS_SECURE_STORAGE_UNAVAILABLE', 'Windows 보안 저장소를 사용할 수 없습니다. Windows 로그인을 확인한 뒤 다시 실행해 주세요.');
  try {
    const decoded = safeStorage.decryptString(await readFile(localKeyPath()));
    const key = Buffer.from(decoded, 'base64');
    if (key.length !== 32) throw new Error('INVALID_LOCAL_KEY');
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const key = randomBytes(32);
    await writeFile(localKeyPath(), safeStorage.encryptString(key.toString('base64')), { mode: 0o600 });
    return key;
  }
}

function documentsPath(): string {
  return process.env.CHIIYU_TEST_DOCUMENTS_DIR?.trim() ? path.resolve(process.env.CHIIYU_TEST_DOCUMENTS_DIR) : app.getPath('documents');
}

async function ensureDataFolders() {
  return prepareDataFolders(documentsPath(), process.resourcesPath, process.env.CHIIYU_DATA_ROOT);
}

function parseDataFolderKind(value: unknown): DataFolderKind {
  if (value !== 'import' && value !== 'export' && value !== 'backup') throw new Error('INVALID_DATA_FOLDER_KIND');
  return value;
}

function safeExportFilename(value: string): string {
  const filename = path.basename(String(value)).replace(/[<>:"/\\|?*]/g, '_').trim();
  return filename || '치유-추출자료.csv';
}

async function prepareLocalVault(): Promise<void> {
  try {
    splashStep('자료 폴더를 확인하는 중…');
    await ensureDataFolders();
    splashStep('개인금고를 여는 중…');
    localVault = await openLocalVault({ userData: app.getPath('userData'), documents: documentsPath(), publicArchive: publicArchivePath(), keyProvider: { loadOrCreateKey: loadOrCreateLocalKey } });
    localVaultError = null;
    const count = localVault.status().publicArchiveCount ?? 0;
    splashStep(`판례 아카이브 ${count.toLocaleString('ko-KR')}건을 확인했습니다.`);
  } catch (error) {
    localVaultError = error instanceof Error ? error : new Error(String(error));
  }
}

function errorPayload(error: unknown) {
  const known = error instanceof LocalVaultError ? error : null;
  return { __chiyuError: { code: known?.code ?? 'LOCAL_VAULT_ERROR', message: error instanceof Error ? error.message : String(error), requestId: 'local-ipc' } };
}

const bootStartedAt = Date.now();
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
app.enableSandbox();

app.on('before-quit', () => {
  localVault?.close();
  localVault = null;
});

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  await openSplash();
  await prepareLocalVault();

  ipcMain.handle('app:info', async () => ({
    version: app.getVersion(),
    environment: app.isPackaged ? 'local' : process.env.APP_ENV ?? 'development',
    storageMode: 'local-only',
    operatorKey: await operatorKeyStatus(),
    ...(localVault ? { vault: localVault.status() } : { vaultError: localVaultError?.message ?? '개인금고를 열지 못했습니다.' })
  }));
  ipcMain.handle('local-vault:status', () => {
    const readyVault = localVault as LocalVault | null;
    if (!readyVault) throw localVaultError ?? new Error('LOCAL_VAULT_NOT_READY');
    return readyVault.status();
  });
  ipcMain.handle('local-vault:backup', async () => {
    const readyVault = localVault as LocalVault | null;
    if (!readyVault) throw localVaultError ?? new Error('LOCAL_VAULT_NOT_READY');
    return readyVault.backup();
  });
  ipcMain.handle('local-vault:retry', async () => {
    localVault?.close(); localVault = null;
    await prepareLocalVault();
    const readyVault = localVault as LocalVault | null;
    if (!readyVault) throw localVaultError ?? new Error('LOCAL_VAULT_NOT_READY');
    return readyVault.status();
  });
  ipcMain.handle('data:folders', async () => ensureDataFolders());
  ipcMain.handle('data:open-folder', async (_event, kind: unknown) => {
    const folders = await ensureDataFolders();
    const target = folderFor(folders, parseDataFolderKind(kind));
    const error = await shell.openPath(target);
    return { opened: !error, path: target, error: error || undefined };
  });
  ipcMain.handle('dialog:select-file', async () => {
    const folders = await ensureDataFolders();
    const chosen = await dialog.showOpenDialog({ defaultPath: folders.importDir, properties: ['openFile'], filters: [{ name: '가져오기 자료', extensions: ['xlsx', 'csv'] }] });
    if (chosen.canceled || !chosen.filePaths[0]) return { selected: false };
    const filePath = chosen.filePaths[0]; const bytes = await readFile(filePath);
    return { selected: true, filename: path.basename(filePath), base64: bytes.toString('base64'), size: bytes.length, path: filePath };
  });
  ipcMain.handle('dialog:save-base64', async (_event, input: { filename: string; base64: string }) => {
    const folders = await ensureDataFolders();
    const chosen = await dialog.showSaveDialog({ defaultPath: path.join(folders.exportDir, safeExportFilename(input.filename)), title: '치유 추출 자료 저장' });
    if (chosen.canceled || !chosen.filePath) return { saved: false, folder: folders.exportDir };
    await writeFile(chosen.filePath, Buffer.from(input.base64, 'base64'));
    return { saved: true, path: chosen.filePath, folder: folders.exportDir };
  });
  ipcMain.handle('vault:seal', async (_event, value: unknown) => sealSensitiveData(value));
  ipcMain.handle('vault:open', async (_event, envelope: unknown) => openSensitiveData(envelope as never));
  ipcMain.handle('vault:export-key', async (_event, passphrase: string) => {
    const chosen = await dialog.showSaveDialog({ defaultPath: '치유-B1-복구키.chiyukey', filters: [{ name: '치유 복구키', extensions: ['chiyukey'] }] });
    if (chosen.canceled || !chosen.filePath) return { saved: false };
    await writeFile(chosen.filePath, await createRecoveryPackage(passphrase)); return { saved: true, path: chosen.filePath };
  });
  ipcMain.handle('vault:import-key', async (_event, passphrase: string) => {
    const chosen = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: '치유 복구키', extensions: ['chiyukey'] }] });
    if (chosen.canceled || !chosen.filePaths[0]) return { imported: false };
    return { imported: true, ...await importRecoveryPackage(await readFile(chosen.filePaths[0]), passphrase) };
  });
  ipcMain.handle('shell:open-https', async (_event, url: string) => {
    const parsed = new URL(url); if (parsed.protocol !== 'https:') throw new Error('HTTPS_ONLY'); return shell.openExternal(parsed.toString());
  });
  ipcMain.handle('chiyu:request', async (_event, operation: string, payload: Record<string, unknown> = {}) => {
    try {
      if (!localVault) throw localVaultError ?? new LocalVaultError('LOCAL_VAULT_NOT_READY', '개인금고를 열지 못했습니다.');
      return await localVault.request(operation, payload);
    } catch (error) { return errorPayload(error); }
  });

  const { width: workWidth, height: workHeight } = screen.getPrimaryDisplay().workAreaSize;
  const window = new BrowserWindow({
    width: Math.min(1760, workWidth), height: Math.min(1080, workHeight), minWidth: Math.min(1180, workWidth), minHeight: Math.min(760, workHeight),
    center: true, backgroundColor: '#edf3f1', show: false,
    webPreferences: { preload: path.join(__dirname, '../preload/index.js'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, devTools: process.env.APP_ENV !== 'production' }
  });
  window.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  splashStep('화면을 여는 중…');
  await window.loadFile(path.join(__dirname, '../../dist-renderer/index.html'));
  window.once('ready-to-show', () => {
    closeSplash();
    window.show();
    // 기동 점검이 창이 실제로 열린 시점을 잡을 수 있도록 남긴다.
    process.stdout.write(`CHIYU_APP_READY ${JSON.stringify({ ms: Date.now() - bootStartedAt, archive: localVault?.status().publicArchiveCount ?? 0, vaultError: localVaultError?.message ?? null })}
`);
  });
});
