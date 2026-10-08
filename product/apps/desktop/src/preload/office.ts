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
  // 아카이브 폴더 위치(공유 저장소). 고른 폴더를 적어 두고 엔진을 그 폴더로 다시 세운다.
  marketingArchivePath: () => ipcRenderer.invoke('marketing:archive-path'),
  chooseMarketingArchivePath: () => ipcRenderer.invoke('marketing:archive-path-set'),
  resetMarketingArchivePath: () => ipcRenderer.invoke('marketing:archive-path-reset'),
  // 엔진 조회 중계. 이름은 메인이 화이트리스트로 거른다.
  marketingConsole: (name: string, query?: Record<string, string | number>) => ipcRenderer.invoke('marketing:console', name, query),
  marketingConsoleWrite: (name: string, body?: Record<string, unknown>) => ipcRenderer.invoke('marketing:console-write', name, body ?? {}),
  marketingMergeKnowledge: (lines: string) => ipcRenderer.invoke('marketing:knowledge-merge', lines),
  // 새벽 초안(계약 §15.4). 만드는 것은 메인이 하고 화면은 상태를 묻고 결과를 읽기만 한다.
  marketingDraftsStatus: () => ipcRenderer.invoke('marketing:drafts-status'),
  marketingDraftsRun: () => ipcRenderer.invoke('marketing:drafts-run'),
  marketingDraftRead: (docId: string) => ipcRenderer.invoke('marketing:draft-read', docId),
  marketingDraftOpen: (docId: string) => ipcRenderer.invoke('marketing:draft-open', docId),
  marketingBriefingRead: () => ipcRenderer.invoke('marketing:briefing-read'),
  // 목록에서 누른 한 건의 초안. 무료 클라우드 모델로 쓰거나, 로그인한 Claude 로 쓴다(모델은 화면이 고른다).
  marketingKinCloudDraft: (row: Record<string, unknown>, model?: string) => ipcRenderer.invoke('marketing:kin-cloud-draft', row, model ?? ''),
  marketingKinClaudeDraft: (row: Record<string, unknown>, model?: string) => ipcRenderer.invoke('marketing:kin-claude-draft', row, model ?? ''),
  marketingOpenRouterSetup: () => ipcRenderer.invoke('marketing:openrouter-setup'),
  marketingOpenRouterKeySave: (key: string) => ipcRenderer.invoke('marketing:openrouter-key-save', key),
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

contextBridge.exposeInMainWorld('chiyuOffice', {
  status: () => ipcRenderer.invoke('office:status'),
  defaults: () => ipcRenderer.invoke('office:defaults'),
  importConnection: () => ipcRenderer.invoke('office:import-connection'),
  enroll: (input: Record<string, unknown>) => ipcRenderer.invoke('office:enroll', input),
  manage: (operation: string, payload?: Record<string, unknown>) => ipcRenderer.invoke('office:manage', operation, payload ?? {}),
  refresh: () => ipcRenderer.invoke('office:refresh'),
  forget: () => ipcRenderer.invoke('office:forget')
});
