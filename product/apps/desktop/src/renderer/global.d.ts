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
      marketingArchivePath():Promise<MarketingArchivePath>;
      chooseMarketingArchivePath():Promise<MarketingArchivePath>;
      resetMarketingArchivePath():Promise<MarketingArchivePath>;
      marketingConsole(name:string,query?:Record<string,string|number>):Promise<{ok:boolean;data?:any;state?:string;error?:string}>;
      marketingConsoleWrite(name:string,body?:Record<string,unknown>):Promise<{ok:boolean;data?:any;state?:string;error?:string}>;
      marketingMergeKnowledge(lines:string):Promise<{ok:boolean;added?:number;skipped?:number;error?:string}>;
      marketingDraftsStatus():Promise<MarketingDraftsStatus>;
      marketingDraftsRun():Promise<MarketingDraftsStatus>;
      marketingDraftRead(docId:string):Promise<{ok:boolean;text?:string;path?:string;error?:string}>;
      marketingDraftOpen(docId:string):Promise<{opened:boolean;path?:string;error?:string}>;
      marketingBriefingRead():Promise<{ok:boolean;text?:string;date:string;path?:string;error?:string}>;
      marketingKinCloudDraft(row:KinDraftRow,model?:string):Promise<KinDraftResult>;
      marketingKinClaudeDraft(row:KinDraftRow,model?:string):Promise<KinDraftResult>;
      marketingOpenRouterSetup():Promise<OpenRouterSetup>;
      marketingOpenRouterKeySave(key:string):Promise<{ok:true;setup:OpenRouterSetup}|{ok:false;error:string}>;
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

  /** 지식iN 초안 — 무료 클라우드 모델과 로그인한 Claude 가 같은 모양으로 답한다(화면이 한 벌로 처리한다). */
  type KinDraftRow = {title:string;url?:string;keyword?:string;body?:string;answers?:number|null};
  type KinDraftResult = {ok:true;text:string;model:string;seconds:number}|{ok:false;error:string;blocked?:string[]};
  type OpenRouterSetup = {
    configured:boolean;
    connected:boolean;
    models:{id:string;name:string;context:number}[];
    defaultModel:string;
    error?:string;
  };

  type ClaudeCliStatus = {
    installed:boolean;
    path?:string;
    version?:string;
    loggedIn:boolean;
    authMethod?:string;
    apiProvider?:string;
    account?:string;
    subscription?:string;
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

  type MarketingArchivePath = {
    path:string;isDefault:boolean;defaultPath:string;
    ok?:boolean;changed?:boolean;runtime?:MarketingRuntimeStatus;error?:string;
  };
  /** 엔진 `GET /api/console/freshness` (계약 §10.1). 엔진이 아직 없으면 화면은 사유만 적는다. */
  type MarketingFreshness = {
    now?:string;archive?:string;
    /** `alive:false` 면 옛 엔진이 남긴 죽은 잠금 — 수집 중이 아니다. 「지금 최신화」가 넘겨받는다. */
    lock?:{owner?:string;host?:string;since?:string;tasks?:string[];alive?:boolean;reason?:string}|null;
    running?:string[];
    tasks?:{key:string;name?:string;file?:string;collected_at?:string|null;age_hours?:number|null;stale?:boolean;threshold_hours?:number;today?:boolean;state?:'idle'|'running'|'done'|'failed';log_tail?:string[]}[];
    stale?:string[];
    /** 물어본 작업이 전부 오늘 수집됐나. 달력 기준 판정은 엔진이 하고 화면은 받아 쓴다. */
    today?:boolean;
    /** 탭↔작업 표(엔진 `serve.TAB_TASKS`). 화면이 하드코딩하지 않는다. */
    tabs?:Record<string,string[]>;
    last_run?:{finished_at?:string;by?:string;host?:string;tasks?:string[];results?:Record<string,string>;logs?:Record<string,string[]>}|null;
    /** `time` 은 엔진이 실어 보낼 때만 적는다 — 없으면 「다음 hh:mm」을 지어내지 않는다. */
    auto?:{enabled?:boolean;daily?:string[];keywords_days?:number;time?:string};
    credentials?:{searchAds?:boolean;apiHub?:boolean};
    /** 수집 주체(계약 §15.2). `is_collector` 가 거짓이면 이 컴퓨터는 읽기만 한다. */
    collector?:{mode?:'local'|'server';server_host?:string;is_collector?:boolean;host?:string};
  };
  /** 새벽 초안 상태(계약 §15.4). `error` 는 왜 못 만들었는지이며 화면은 그대로 적는다. */
  type MarketingDraftsStatus = {
    date:string;running:boolean;generated:number;pending:number;limit:number;error?:string;briefing?:string;
  };
  /** 엔진 `GET /api/console/schedule`(계약 §15.2). */
  type MarketingSchedule = {
    conf?:{enabled?:boolean;time?:string;collector?:'local'|'server';server_host?:string;drafts?:number;tasks?:string[]};
    host?:string;is_collector?:boolean;
  };
  type MarketingRuntimeStatus = {state:'stopped'|'starting'|'ready'|'error';url?:string;archivePath:string;error?:string};
  type MarketingSettingsStatus = {
    encryptionAvailable:boolean;hasAny:boolean;searchAds:'missing'|'partial'|'configured';apiHub:'missing'|'partial'|'configured';
    exa:'missing'|'configured';safetyAccount:boolean;
    fields:Record<string,{configured:boolean;hint:string}>;
  };
  type MarketingSettingsResult = {ok:boolean;error?:string;field?:string;status?:MarketingSettingsStatus;runtime?:MarketingRuntimeStatus;connections?:Record<string,unknown>};

  /**
   * 매체 반응 모델(계약 §14.1). 금고 `channelModel` / `simulateAllocation` 의 답 모양이다.
   * 🔴 `null` 은 「아직 모른다」다 — 화면은 0 이 아니라 「—」로 적어야 한다.
   */
  type MarketingResponseBand = {low:number|null;mid:number|null;high:number|null};
  type MarketingResponsePoint = {month:string;spend:number;inquiries:number};
  type MarketingChannelFit = {
    channel:string;points:MarketingResponsePoint[];prior:number;
    intakeRate:number;intakeInterval:{low:number|null;high:number|null};
    fee:number|null;lastSpend:number;currentSpend:number;minUnit:number;
    /** 반응 계수 I=a·s^b. 어느 매체에도 지출 기록이 없으면 null. */
    a:number|null;aLow:number|null;aHigh:number|null;
    /** 체감 지수. `bFitted` 가 false 면 관행값 0.65 다(실측 아님). */
    b:number;bFitted:boolean;n:number;shrunk:boolean;note:string;
  };
  type MarketingChannelModel = {
    fitted:MarketingChannelFit[];
    excluded:{channel:string;why:string}[];
    months:string[];currentMonth:string;lastMonth:string;
    assumptions:{fee:number|null;contingency:number|null;b:number};
    dataQuality:{months:number;channelsWithData:number;monthsWithSpend:number;inquiries:number};
    notes:string[];
  };
  type MarketingAllocationRow = {
    channel:string;spend:number;locked:boolean;why:string;
    inquiries:MarketingResponseBand;intakes:MarketingResponseBand;revenue:MarketingResponseBand|null;
    marginal:{inquiriesPer10k:number|null;revenuePer10k:number|null};
    delta:{vsLast:number;vsCurrent:number};
  };
  type MarketingAllocationTotals = {spend:number;inquiries:number|null;intakes:number|null;revenue:number|null;roi:number|null};
  type MarketingAllocationSimulation = {
    budget:number;optimal:MarketingAllocationRow[];totals:MarketingAllocationTotals;
    custom:MarketingAllocationRow[]|null;customTotals:MarketingAllocationTotals|null;
    curves:{channel:string;grid:{spend:number;inquiries:number|null;revenue:number|null}[]}[];
    /** 반응 계수를 하나도 못 잡았다(지출 기록 0). 배분 대신 그 사실을 보여 준다. */
    coldStart:boolean;notes:string[];
    fitted:MarketingChannelFit[];excluded:{channel:string;why:string}[];
    dataQuality:MarketingChannelModel['dataQuality'];
    limits:{monthlyBudget:number;exploreShare:number;moveRate:number};
    assumptions:MarketingChannelModel['assumptions'];
    overridesApplied:boolean;
  };
  /** 랜딩 URL 과 UTM 규약(계약 §14.2). 금고 `marketingTracking` / `saveMarketingTracking`. */
  type MarketingTrackingSettings = {
    landingUrl:string;source:string;medium:string;campaign:string;termFromKeyword:boolean;content:string;
    configured:boolean;sampleKeyword:string;
    /** 보기 검색어로 만든 최종 URL. 랜딩 URL 이 없으면 null. */
    preview:string|null;
  };
}
