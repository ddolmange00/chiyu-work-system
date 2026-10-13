import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import * as claude from './claudeCliRuntime.js';
import { draftPrompt } from './nightlyDrafts.js';
import { OfficeConnection, OfficeConnectionError, fingerprint, serverAddress } from './officeConnection.js';

app.setName('치유 사무소 공유판');
app.setAppUserModelId('kr.chiyu.officeclient');
const testRoot = process.env.CHIIYU_TEST_MODE === '1' ? process.env.CHIIYU_OFFICE_TEST_USER_DATA : undefined;
app.setPath('userData', testRoot || path.join(app.getPath('appData'), '치유 사무소 공유판'));
const lock = app.requestSingleInstanceLock(); if (!lock) app.quit();
app.enableSandbox();
let mainWindow: BrowserWindow | null = null;
app.on('window-all-closed', () => app.quit());
app.on('second-instance', () => { mainWindow?.show(); mainWindow?.focus(); });

function errorResult(error: unknown) {
  const e = error as OfficeConnectionError;
  return { __chiyuError: { code: e.code || 'OFFICE_CONNECTION_FAILED', message: e.message || '서버에 연결하지 못했습니다.', requestId: e.requestId || 'office-client' } };
}
function safeName(value: unknown): string {
  const name = path.basename(String(value || '치유-내보내기.pdf')).replace(/[<>:"/\\|?*]/g, '_');
  if (!/\.(pdf|hwpx|xlsx|csv|json|txt|png)$/i.test(name)) throw new Error('허용하지 않는 내보내기 형식입니다.');
  return name;
}

app.whenReady().then(async () => {
  if (!lock) return;
  const connection = new OfficeConnection(app.getPath('userData'), safeStorage);
  let profileError: string | null = null;
  try { await connection.load(); } catch (error) { profileError = (error as Error).message; }
  const exportRoot = path.join(testRoot || app.getPath('documents'), '치유 공유판 내보내기');
  const folders = async () => { await mkdir(exportRoot, { recursive: true }); return { rootDir: exportRoot, importDir: exportRoot, exportDir: exportRoot, backupDir: '24시간 사무소 서버' }; };

  ipcMain.handle('office:status', async () => profileError ? { status: 'profile_error', error: profileError } : connection.status());
  ipcMain.handle('office:defaults', () => ({ deviceName: os.hostname(), profile: connection.publicProfile(), version: app.getVersion() }));
  ipcMain.handle('office:import-connection', async () => {
    const chosen = await dialog.showOpenDialog({ title: '서버 설치 때 만든 사무소 연결 파일', properties: ['openFile'], filters: [{ name: '사무소 연결 정보', extensions: ['json'] }] });
    if (chosen.canceled || !chosen.filePaths[0]) return null;
    const source = await readFile(chosen.filePaths[0], 'utf8'); if (source.length > 16384) throw new Error('연결 파일이 너무 큽니다.');
    const value = JSON.parse(source.replace(/^\uFEFF/, ''));
    if (value.format !== 'chiyu-office-connection' || value.version !== 1) throw new Error('치유 사무소 연결 파일이 아닙니다.');
    // 연결 비밀(pairingKey)은 이 파일을 받은 사람만 등록을 요청할 수 있게 하는 값이다. 화면에는 보이지 않게 넘긴다.
    const pairingKey = typeof value.pairingKey === 'string' && /^[A-Za-z0-9_-]{20,200}$/.test(value.pairingKey) ? value.pairingKey : undefined;
    return { serverUrl: serverAddress(value.serverUrl).origin, fingerprint: fingerprint(value.fingerprint), ...(pairingKey ? { pairingKey } : {}) };
  });
  ipcMain.handle('office:enroll', async (_event, input) => {
    try { const result = await connection.enroll(input); profileError = null; return { ok: true, ...result }; }
    catch (error) { return { ok: false, error: (error as Error).message, code: (error as OfficeConnectionError).code }; }
  });
  ipcMain.handle('office:manage', async (_event, operation: string, payload = {}) => {
    if (!['accessOverview','office.approveDevice','office.revokeDevice','office.serverStatus','office.backup','office.createInvite','office.revokeInvites','saveUser','removeUser'].includes(operation)) throw new Error('허용하지 않는 관리 작업입니다.');
    return connection.request(operation, payload);
  });
  ipcMain.handle('office:refresh', () => { connection.resetReadVersions(); mainWindow?.reload(); });
  ipcMain.handle('office:forget', async () => { await connection.forget(); profileError = null; mainWindow?.reload(); });
  ipcMain.handle('chiyu:request', async (_event, operation: string, payload = {}) => {
    try { return await connection.request(operation, payload); } catch (error) { return errorResult(error); }
  });
  ipcMain.handle('app:info', async () => {
    const state = await connection.status();
    let vault: unknown; if (state.status === 'active') { try { vault = await connection.request('localVaultStatus'); } catch { /* explicit vaultError below */ } }
    return { version: app.getVersion(), environment: 'office-preview', storageMode: 'office-server', operatorKey: { kid: 'office-server', ready: state.status === 'active', createdAt: '' }, ...(vault ? { vault } : { vaultError: state.error || '사무소 서버 연결을 확인해 주세요.' }) };
  });
  ipcMain.handle('local-vault:status', () => connection.request('localVaultStatus'));
  ipcMain.handle('local-vault:retry', () => connection.request('localVaultStatus'));
  ipcMain.handle('local-vault:backup', () => connection.request('backupLocalVault'));
  ipcMain.handle('vault:seal', (_event, value) => connection.request('sealSensitive', { value }));
  ipcMain.handle('vault:open', (_event, envelope) => connection.request('openSensitive', { envelope }));
  for (const name of ['vault:export-key','vault:import-key']) ipcMain.handle(name, () => { throw new Error('공유판 열쇠는 서버에서 관리합니다. 서버 설치 때 발급한 복구 코드와 암호화 백업을 사용하세요.'); });
  ipcMain.handle('data:folders', folders);
  ipcMain.handle('data:open-folder', async (_event, kind) => {
    if (kind === 'backup') return { opened: false, path: '24시간 사무소 서버', error: '서버의 backups 폴더에 암호화 백업이 저장됩니다.' };
    await folders(); const error = await shell.openPath(exportRoot); return { opened: !error, path: exportRoot, error };
  });
  ipcMain.handle('dialog:select-file', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: '자료', extensions: ['xlsx','csv','json'] }] });
    if (result.canceled || !result.filePaths[0]) return { selected: false };
    const bytes = await readFile(result.filePaths[0]); if (bytes.length > 18 * 1024 * 1024) throw new Error('가져올 파일은 18MB 이하여야 합니다.');
    return { selected: true, filename: path.basename(result.filePaths[0]), base64: bytes.toString('base64'), size: bytes.length };
  });
  ipcMain.handle('dialog:save-base64', async (_event, input) => {
    const filename = safeName(input.filename), bytes = Buffer.from(String(input.base64 || ''), 'base64');
    if (bytes.length > 64 * 1024 * 1024) throw new Error('내보내기 크기를 초과했습니다.');
    await folders(); const result = await dialog.showSaveDialog({ defaultPath: path.join(exportRoot, filename) });
    if (result.canceled || !result.filePath) return { saved: false };
    await writeFile(result.filePath, bytes); return { saved: true, path: result.filePath, folder: path.dirname(result.filePath) };
  });
  async function documentWindow(html: unknown): Promise<BrowserWindow> {
    const source = String(html || ''); if (!source.trim() || source.length > 8 * 1024 * 1024) throw new Error('문서 크기 또는 내용을 확인하세요.');
    const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, webSecurity: true } });
    const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(csp + source)}`); return window;
  }
  ipcMain.handle('document:pdf', async (_event, html, fileName) => {
    const sheet = await documentWindow(html);
    try { const bytes = await sheet.webContents.printToPDF({ pageSize: 'A4', printBackground: true }); await folders(); const output = path.join(exportRoot, `${Date.now()}-${safeName(fileName)}`); await writeFile(output, bytes); return { saved: true, path: output }; } finally { sheet.destroy(); }
  });
  ipcMain.handle('document:print', async (_event, html) => {
    const sheet = await documentWindow(html);
    try { return await new Promise(resolve => sheet.webContents.print({ printBackground: true }, (ok, reason) => resolve({ printed: ok, reason }))); } finally { sheet.destroy(); }
  });
  ipcMain.handle('shell:open-https', async (_event, raw) => { const url = new URL(String(raw)); if (url.protocol !== 'https:' || url.username || url.password) throw new Error('HTTPS 주소만 열 수 있습니다.'); await shell.openExternal(url.toString()); });
  ipcMain.handle('place:search', () => ({ items: [], error: '공유판 주소 검색 연결은 아직 설정하지 않았습니다. 주소를 직접 입력해 주세요.' }));

  const marketingRequest = async (action:string,payload:Record<string,unknown>={}) => {
    try{return await connection.request('marketing.'+action,payload);}catch(error){
      if(['console','console-write','settings-save','settings-clear','settings-test','knowledge-merge','kin-cloud-draft','draft-read'].includes(action))return {ok:false,error:(error as Error).message};
      throw error;
    }
  };
  ipcMain.handle('marketing:status',()=>marketingRequest('status'));
  ipcMain.handle('marketing:archive-path',()=>marketingRequest('archive-path'));
  ipcMain.handle('marketing:archive-open',async()=>{
    const listing=await marketingRequest('archive-list') as {items:unknown[]};
    await dialog.showMessageBox({type:'info',title:'서버 마케팅 자료',message:'마케팅 자료는 24시간 사무소 서버에 저장됩니다.',detail:JSON.stringify(listing.items,null,2).slice(0,12000)});
    return {opened:true,path:'24시간 사무소 서버 / marketing'};
  });
  for(const name of ['marketing:archive-path-set','marketing:archive-path-reset'])ipcMain.handle(name,()=>marketingRequest('archive-path'));
  ipcMain.handle('marketing:console',(_e,name,query)=>marketingRequest('console',{name,query}));
  ipcMain.handle('marketing:console-write',(_e,name,body)=>marketingRequest('console-write',{name,body}));
  ipcMain.handle('marketing:knowledge-merge',(_e,lines)=>marketingRequest('knowledge-merge',{lines}));
  for(const action of ['settings-status','settings-test','settings-clear','drafts-status','drafts-run','briefing-read','openrouter-setup'])ipcMain.handle('marketing:'+action,()=>marketingRequest(action));
  ipcMain.handle('marketing:settings-save',(_e,patch)=>marketingRequest('settings-save',{patch}));
  ipcMain.handle('marketing:openrouter-key-save',(_e,key)=>marketingRequest('openrouter-key-save',{key}));
  ipcMain.handle('marketing:draft-read',(_e,docId)=>marketingRequest('draft-read',{docId}));
  ipcMain.handle('marketing:draft-open',async(_e,docId)=>{
    const result=await marketingRequest('draft-read',{docId}) as {ok:boolean;text?:string;error?:string};
    if(!result.ok)return {opened:false,error:result.error};
    // Explicit user export only; the central draft remains authoritative.
    const chosen=await dialog.showSaveDialog({title:'서버 초안 내보내기',defaultPath:path.join(exportRoot,'지식iN_초안.txt')});
    if(chosen.canceled||!chosen.filePath)return {opened:false};
    await writeFile(chosen.filePath,result.text||'','utf8');return {opened:true,path:chosen.filePath};
  });
  ipcMain.handle('marketing:kin-cloud-draft',(_e,row,model)=>marketingRequest('kin-cloud-draft',{row,model}));
  // Manual subscription use stays the user's actual Claude CLI; never impersonate it with another provider.
  const prepareAgent = async () => {
    const context=await marketingRequest('agent-context') as {playbook:string;snapshot:unknown;summary:unknown};
    const cwd=path.join(app.getPath('userData'),'AI 작업실');
    const workspace=await claude.ensureWorkspace(cwd,undefined,path.join(app.getAppPath(),'agent-kit'));
    await writeFile(path.join(cwd,'마케팅_플레이북.md'),context.playbook,'utf8');
    await writeFile(path.join(cwd,'사무소_지표.json'),JSON.stringify(context.snapshot,null,2),'utf8');
    await writeFile(path.join(cwd,'마케팅_요약.json'),JSON.stringify(context.summary,null,2),'utf8');
    return workspace;
  };
  const askManual = async (prompt:string,sessionId?:string,model?:string) => {
    if(process.env.CHIIYU_TEST_MODE==='1')return {ok:false,error:'검증 모드에서는 개인 Claude 구독을 호출하지 않습니다.'};
    const workspace=await prepareAgent();
    return claude.ask(prompt,{cwd:workspace.path,...(sessionId?{sessionId}:{}),...(model?{model:claude.resolveDraftModel(model)}:{})});
  };
  ipcMain.handle('claude:ask',(_e,prompt,sessionId)=>askManual(prompt,sessionId));
  ipcMain.handle('claude:auth-status',()=>process.env.CHIIYU_TEST_MODE==='1'?{installed:false,loggedIn:false}:claude.readStatus());
  ipcMain.handle('claude:auth-login',()=>claude.startLogin());
  ipcMain.handle('claude:auth-logout',()=>claude.startLogout());
  ipcMain.handle('claude:install',()=>claude.startInstall());
  ipcMain.handle('claude:workspace',prepareAgent);
  ipcMain.handle('claude:terminal',async()=>{const w=await prepareAgent();return claude.openWorkspaceTerminal(w.path,path.join(app.getAppPath(),'agent-kit'));});
  ipcMain.handle('claude:workspace-open',async()=>{const w=await prepareAgent();const error=await shell.openPath(w.path);return {opened:!error,path:w.path,error};});
  ipcMain.handle('marketing:kin-claude-draft',async(_e,row,model)=>{
    const answer=await askManual(draftPrompt(row),'',model);
    if(answer.ok&&answer.text&&row.docId)await marketingRequest('draft-save',{row,text:answer.text});
    return {...answer,model:'Claude '+claude.resolveDraftModel(model)};
  });

  mainWindow = new BrowserWindow({ width: 1450, height: 980, minWidth: 1000, minHeight: 700, show: false, backgroundColor: '#edf3f1', webPreferences: { preload: path.join(__dirname, '../preload/office.js'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, devTools: process.env.CHIIYU_TEST_MODE === '1' } });
  mainWindow.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', event => event.preventDefault());
  mainWindow.once('ready-to-show', () => { if (process.env.CHIIYU_TEST_BACKGROUND !== '1') mainWindow?.show(); process.stdout.write('CHIYU_OFFICE_CLIENT_READY\n'); });
  await mainWindow.loadFile(path.join(__dirname, '../../dist-renderer/index.html'));
}).catch(error => { process.stderr.write(`OFFICE_START_FAILED ${error.message}\n`); app.exit(1); });
