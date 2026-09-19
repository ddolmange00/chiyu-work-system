import { z } from 'zod';

const ConfigSchema = z.object({
  APP_ENV: z.enum(['demo', 'test', 'production']).default('demo'),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().positive().default(43100),
  DATABASE_URL: z.url(),
  A_LAYER_KEY_B64: z.string(),
  BLIND_INDEX_KEY_B64: z.string(),
  OLLAMA_ENDPOINT: z.url().default('http://127.0.0.1:11434'),
  OLLAMA_MODEL: z.string().default('qwen3.5:9b'),
  OFFICE_CIDRS: z.string().default('127.0.0.0/8'),
  // 공공 판례 아카이브는 읽기 전용 SQLite 한 파일이 정본이다. 업무 데이터(PostgreSQL)와 저장소를 나눈다.
  PUBLIC_ARCHIVE_PATH: z.string().default('.runtime/local/public-archive.sqlite3'),
  VPN_CIDRS: z.string().default('10.8.0.0/24')
});

const parsed = ConfigSchema.parse(process.env);
const aLayerKey = Buffer.from(parsed.A_LAYER_KEY_B64, 'base64');
const blindIndexKey = Buffer.from(parsed.BLIND_INDEX_KEY_B64, 'base64');
if (aLayerKey.length !== 32 || blindIndexKey.length !== 32) throw new Error('KEYS_MUST_BE_32_BYTES');

export const config = {
  env: parsed.APP_ENV, host: parsed.API_HOST, port: parsed.API_PORT, databaseUrl: parsed.DATABASE_URL,
  aLayerKey, blindIndexKey,
  ollamaEndpoint: parsed.OLLAMA_ENDPOINT.replace(/\/$/,''), ollamaModel: parsed.OLLAMA_MODEL,
  publicArchivePath: parsed.PUBLIC_ARCHIVE_PATH,
  officeCidrs: parsed.OFFICE_CIDRS.split(',').map((value) => value.trim()).filter(Boolean),
  vpnCidrs: parsed.VPN_CIDRS.split(',').map((value) => value.trim()).filter(Boolean)
};
