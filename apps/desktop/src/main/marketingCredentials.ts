import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MARKETING_CREDENTIAL_FIELDS = {
  NAVER_API_KEY: { label: '검색광고 액세스 라이선스', secret: true, maxLength: 4096 },
  NAVER_SECRET_KEY: { label: '검색광고 비밀키', secret: true, maxLength: 4096 },
  NAVER_CUSTOMER_ID: { label: '검색광고 CUSTOMER ID', secret: false, digits: true, maxLength: 32 },
  NCP_APIGW_API_KEY_ID: { label: 'API HUB Key ID', secret: true, maxLength: 4096 },
  NCP_APIGW_API_KEY: { label: 'API HUB Key', secret: true, maxLength: 4096 },
  CHIYU_AD_CUSTOMER_ID: { label: '치유 광고계정 확인 ID', secret: false, digits: true, maxLength: 32 },
  // 지식iN 기회 탐색(Exa). 없으면 엔진은 내부 저장물만으로 큐를 세우고 그 사유를 적는다.
  EXA_API_KEY: { label: 'Exa 검색 API 키', secret: true, maxLength: 4096 },
  // 지식iN 답변 초안을 목록 자리 팝업에서 바로 만든다(kinCloudDraft). 엔진에는 넘기지 않는다 — 메인 프로세스만 쓴다.
  OPENROUTER_API_KEY: { label: 'OpenRouter API 키', secret: true, maxLength: 4096 }
} as const;

export type MarketingCredentialKey = keyof typeof MARKETING_CREDENTIAL_FIELDS;
export type MarketingCredentialValues = Partial<Record<MarketingCredentialKey, string>>;

export class MarketingCredentialValidationError extends Error {
  constructor(message: string, readonly field = '') {
    super(message);
    this.name = 'MarketingCredentialValidationError';
  }
}

export function normalizeMarketingCredentialPatch(input: unknown): MarketingCredentialValues {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new MarketingCredentialValidationError('저장할 인증 정보 형식이 올바르지 않습니다.');
  }
  const patch: MarketingCredentialValues = {};
  for (const [key, raw] of Object.entries(input)) {
    if (!(key in MARKETING_CREDENTIAL_FIELDS)) throw new MarketingCredentialValidationError(`허용되지 않은 설정입니다: ${key}`);
    const typedKey = key as MarketingCredentialKey;
    const definition = MARKETING_CREDENTIAL_FIELDS[typedKey];
    if (typeof raw !== 'string') throw new MarketingCredentialValidationError(`${definition.label} 값은 문자열이어야 합니다.`, key);
    const value = raw.trim();
    if (!value) continue;
    if (value.length > definition.maxLength) throw new MarketingCredentialValidationError(`${definition.label} 값이 너무 깁니다.`, key);
    if ('digits' in definition && definition.digits && !/^\d+$/.test(value)) throw new MarketingCredentialValidationError(`${definition.label}에는 숫자만 입력해 주세요.`, key);
    if (/[\r\n\0]/.test(value)) throw new MarketingCredentialValidationError(`${definition.label}에 줄바꿈이나 제어 문자를 넣을 수 없습니다.`, key);
    patch[typedKey] = value;
  }
  return patch;
}

export function mergeMarketingCredentialPatch(current: MarketingCredentialValues, input: unknown): MarketingCredentialValues {
  return { ...current, ...normalizeMarketingCredentialPatch(input) };
}

function groupState(values: MarketingCredentialValues, keys: MarketingCredentialKey[]): 'missing'|'partial'|'configured' {
  const count = keys.filter(key => Boolean(values[key])).length;
  return count === 0 ? 'missing' : count === keys.length ? 'configured' : 'partial';
}

function maskedIdentifier(value = ''): string {
  if (!value) return '';
  const tail = value.slice(-4);
  return `${'•'.repeat(Math.min(4, Math.max(2, value.length - tail.length)))}${tail}`;
}

export function marketingCredentialStatus(values: MarketingCredentialValues, encryptionAvailable = true) {
  const fields = Object.fromEntries(Object.entries(MARKETING_CREDENTIAL_FIELDS).map(([key, definition]) => {
    const value = values[key as MarketingCredentialKey] ?? '';
    return [key, { configured: Boolean(value), hint: value && !definition.secret ? maskedIdentifier(value) : '' }];
  })) as Record<MarketingCredentialKey, { configured: boolean; hint: string }>;
  return {
    encryptionAvailable,
    hasAny: Object.values(fields).some(field => field.configured),
    searchAds: groupState(values, ['NAVER_API_KEY', 'NAVER_SECRET_KEY', 'NAVER_CUSTOMER_ID']),
    apiHub: groupState(values, ['NCP_APIGW_API_KEY_ID', 'NCP_APIGW_API_KEY']),
    // 키 한 장짜리 그룹이라 partial 이 없다.
    exa: values.EXA_API_KEY ? 'configured' as const : 'missing' as const,
    safetyAccount: Boolean(values.CHIYU_AD_CUSTOMER_ID),
    fields
  };
}

type SafeStorageLike = {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};

export function createMarketingCredentialStore(safeStorage: SafeStorageLike, filePath: string) {
  async function encryptionAvailable(): Promise<boolean> {
    return Boolean(safeStorage.isEncryptionAvailable());
  }

  async function load(): Promise<MarketingCredentialValues> {
    let encrypted: Buffer;
    try { encrypted = await readFile(filePath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
    if (!(await encryptionAvailable())) throw new Error('운영체제 암호화 저장소를 사용할 수 없어 인증 정보를 읽지 못했습니다.');
    try {
      const payload = JSON.parse(safeStorage.decryptString(encrypted)) as { version?: number; values?: unknown };
      if (payload.version !== 1 || !payload.values || typeof payload.values !== 'object') throw new Error('지원하지 않는 인증 정보 형식입니다.');
      return mergeMarketingCredentialPatch({}, payload.values);
    } catch (error) {
      throw new Error(`저장된 인증 정보를 해독하지 못했습니다: ${(error as Error).message}`);
    }
  }

  async function save(values: MarketingCredentialValues): Promise<MarketingCredentialValues> {
    const normalized = mergeMarketingCredentialPatch({}, values);
    if (!(await encryptionAvailable())) throw new Error('운영체제 암호화 저장소를 사용할 수 없습니다. 인증 정보를 저장하지 않았습니다.');
    const encrypted = safeStorage.encryptString(JSON.stringify({ version: 1, values: normalized }));
    await mkdir(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${process.pid}.tmp`;
    try {
      await writeFile(temporary, encrypted, { mode: 0o600 });
      await rename(temporary, filePath);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
    return normalized;
  }

  async function clear(): Promise<void> { await rm(filePath, { force: true }); }

  return { load, save, clear, encryptionAvailable };
}

export type MarketingCredentialStore = ReturnType<typeof createMarketingCredentialStore>;
