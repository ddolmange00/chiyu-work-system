/**
 * 화면과 앱 본체를 잇는 다리.
 * 화면에는 딱 필요한 것만 열어 준다 — 파일 시스템 전체를 넘기지 않는다.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('chiyu', {
  isDesktop: true,
  collect: (task, keys) => ipcRenderer.invoke('collect', task, keys),
  suggest: terms => ipcRenderer.invoke('suggest', terms),
  vaultKey: () => ipcRenderer.invoke('vault-key'),
  ready: () => ipcRenderer.send('app-ready'),
  progress: text => ipcRenderer.send('app-progress', text),
  onLog: cb => {
    const h = (_e, line) => cb(line);
    ipcRenderer.on('collect-log', h);
    return () => ipcRenderer.removeListener('collect-log', h);
  },
  readData: name => ipcRenderer.invoke('read-data', name),
  listData: () => ipcRenderer.invoke('list-data'),
  backup: payload => ipcRenderer.invoke('backup', payload),
  saveAs: (name, text) => ipcRenderer.invoke('save-as', { name, text }),
  openPath: which => ipcRenderer.invoke('open-path', which),
  info: () => ipcRenderer.invoke('app-info'),
  parseXlsx: buf => ipcRenderer.invoke('parse-xlsx', buf),
  readJsonl: rel => ipcRenderer.invoke('read-jsonl', rel)
});
