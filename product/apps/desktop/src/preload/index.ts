import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('chiyu', {
  appInfo: () => ipcRenderer.invoke('app:info'),
  localVaultStatus: () => ipcRenderer.invoke('local-vault:status'),
  backupLocalVault: () => ipcRenderer.invoke('local-vault:backup'),
  retryLocalVault: () => ipcRenderer.invoke('local-vault:retry'),
  request: (operation: string, payload?: Record<string, unknown>) => ipcRenderer.invoke('chiyu:request', operation, payload ?? {}),
  dataFolders: () => ipcRenderer.invoke('data:folders'),
  openDataFolder: (kind: 'import'|'export'|'backup') => ipcRenderer.invoke('data:open-folder', kind),
  selectFile: () => ipcRenderer.invoke('dialog:select-file'),
  saveBase64: (input:{filename:string;base64:string}) => ipcRenderer.invoke('dialog:save-base64',input),
  sealSensitive: (value:unknown) => ipcRenderer.invoke('vault:seal',value),
  openSensitive: (envelope:unknown) => ipcRenderer.invoke('vault:open',envelope),
  exportOperatorKey: (passphrase:string) => ipcRenderer.invoke('vault:export-key',passphrase),
  importOperatorKey: (passphrase:string) => ipcRenderer.invoke('vault:import-key',passphrase),
  openExternalHttps: (url: string) => ipcRenderer.invoke('shell:open-https', url),
  searchPlace: (query: string, kind: 'address'|'place') => ipcRenderer.invoke('place:search', { query, kind }),
  // 서식을 종이로 뽑는 두 길. 화면은 창을 열 수 없어 메인 프로세스에 맡긴다.
  saveDocumentPdf: (html: string, fileName: string) => ipcRenderer.invoke('document:pdf', html, fileName),
  printDocument: (html: string) => ipcRenderer.invoke('document:print', html),
  marketingStatus: () => ipcRenderer.invoke('marketing:status'),
  openMarketingArchive: () => ipcRenderer.invoke('marketing:archive-open'),
  // 엔진 조회 중계. 이름은 메인이 화이트리스트로 거른다.
  marketingConsole: (name: string, query?: Record<string, string | number>) => ipcRenderer.invoke('marketing:console', name, query),
  marketingSettingsStatus: () => ipcRenderer.invoke('marketing:settings-status'),
  saveMarketingSettings: (patch: Record<string,string>) => ipcRenderer.invoke('marketing:settings-save', patch),
  testMarketingSettings: () => ipcRenderer.invoke('marketing:settings-test'),
  clearMarketingSettings: () => ipcRenderer.invoke('marketing:settings-clear'),
  // Claude Code 연결. 화면은 상태를 묻고 절차를 시작할 수만 있고, 자격증명에는 닿지 않는다.
  claudeStatus: (settle?: boolean) => ipcRenderer.invoke('claude:auth-status', settle === true),
  claudeLogin: () => ipcRenderer.invoke('claude:auth-login'),
  claudeLogout: () => ipcRenderer.invoke('claude:auth-logout'),
  claudeInstall: () => ipcRenderer.invoke('claude:install'),
  claudeAsk: (prompt: string, sessionId?: string) => ipcRenderer.invoke('claude:ask', prompt, sessionId ?? ''),
  claudeWorkspace: () => ipcRenderer.invoke('claude:workspace'),
  claudeTerminal: () => ipcRenderer.invoke('claude:terminal'),
  openClaudeWorkspace: () => ipcRenderer.invoke('claude:workspace-open')
});
