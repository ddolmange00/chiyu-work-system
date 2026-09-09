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
      searchPlace(query:string,kind:'address'|'place'):Promise<PlaceSearchResult>;
      saveDocumentPdf(html:string,fileName:string):Promise<{saved:boolean;path:string}>;
      printDocument(html:string):Promise<{printed:boolean;reason?:string}>;
      marketingStatus():Promise<MarketingRuntimeStatus>;
      openMarketingArchive():Promise<{opened:boolean;path:string;error?:string}>;
      marketingConsole(name:string,query?:Record<string,string|number>):Promise<{ok:boolean;data?:any;state?:string;error?:string}>;
      marketingSettingsStatus():Promise<MarketingSettingsStatus>;
      saveMarketingSettings(patch:Record<string,string>):Promise<MarketingSettingsResult>;
      testMarketingSettings():Promise<MarketingSettingsResult>;
      clearMarketingSettings():Promise<MarketingSettingsResult>;
      claudeStatus(settle?:boolean):Promise<ClaudeCliStatus>;
      claudeLogin():Promise<ClaudeCliStatus>;
      claudeLogout():Promise<ClaudeCliStatus>;
      claudeInstall():Promise<ClaudeCliStatus>;
      claudeAsk(prompt:string,sessionId?:string):Promise<ClaudeAskResult>;
      claudeWorkspace():Promise<{path:string;guide:string}>;
      claudeTerminal():Promise<{ok:boolean;path?:string;error?:string}>;
      openClaudeWorkspace():Promise<{opened:boolean;path:string;error?:string}>;
    };
  }

  type ClaudeAskResult = {
    ok:boolean;
    text?:string;
    sessionId?:string;
    costUsd?:number;
    blocked?:string[];
    error?:string;
  };

  type ClaudeCliStatus = {
    installed:boolean;
    path?:string;
    version?:string;
    loggedIn:boolean;
    authMethod?:string;
    apiProvider?:string;
    busy?:'login'|'install'|null;
    error?:string;
  };

  type LocalVaultStatus = {
    state:'ready';
    databasePath:string;
    publicArchivePath:string;
    publicArchiveCount:number;
    officeArchiveCount:number;
    lastBackupAt:string|null;
  };

  type PlaceHit = {title:string;road:string;parcel:string;zipcode:string};
  type PlaceSearchResult = {items:PlaceHit[];error?:string};

  type MarketingRuntimeStatus = {state:'stopped'|'starting'|'ready'|'error';url?:string;archivePath:string;error?:string};
  type MarketingSettingsStatus = {
    encryptionAvailable:boolean;hasAny:boolean;searchAds:'missing'|'partial'|'configured';apiHub:'missing'|'partial'|'configured';safetyAccount:boolean;
    fields:Record<string,{configured:boolean;hint:string}>;
  };
  type MarketingSettingsResult = {ok:boolean;error?:string;field?:string;status?:MarketingSettingsStatus;runtime?:MarketingRuntimeStatus;connections?:Record<string,unknown>};
}
