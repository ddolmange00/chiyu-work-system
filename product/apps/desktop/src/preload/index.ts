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
  openExternalHttps: (url: string) => ipcRenderer.invoke('shell:open-https', url)
});
