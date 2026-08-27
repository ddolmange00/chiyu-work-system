export {};
declare global {
  interface Window {
    chiyu?: {
      appInfo(): Promise<{version:string;environment:string;storageMode:string;operatorKey?:{kid:string;ready:boolean;createdAt:string};vault?:LocalVaultStatus;vaultError?:string}>;
      localVaultStatus(): Promise<LocalVaultStatus>;
      backupLocalVault(): Promise<{path:string;size:number}>;
      retryLocalVault(): Promise<LocalVaultStatus>;
      request(operation:string,payload?:Record<string,unknown>): Promise<unknown>;
      dataFolders():Promise<{rootDir:string;importDir:string;exportDir:string;backupDir:string}>;
      openDataFolder(kind:'import'|'export'|'backup'):Promise<{opened:boolean;path:string;error?:string}>;
      selectFile():Promise<{selected:boolean;filename?:string;base64?:string;size?:number;path?:string}>;
      saveBase64(input:{filename:string;base64:string}):Promise<{saved:boolean;path?:string;folder?:string}>;
      sealSensitive(value:unknown):Promise<unknown>;
      openSensitive(envelope:unknown):Promise<unknown>;
      exportOperatorKey(passphrase:string):Promise<{saved:boolean;path?:string}>;
      importOperatorKey(passphrase:string):Promise<{imported:boolean;kid?:string}>;
      openExternalHttps(url:string): Promise<void>;
    };
  }

  type LocalVaultStatus = {
    state:'ready';
    databasePath:string;
    publicArchivePath:string;
    publicArchiveCount:number;
    officeArchiveCount:number;
    lastBackupAt:string|null;
  };
}
