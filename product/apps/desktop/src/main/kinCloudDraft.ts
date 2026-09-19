import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { screenOutbound } from './claudeCliRuntime.js';
import { draftPrompt, type KinQueueRow } from './nightlyDrafts.js';

/**
 * 지식iN 답변 초안 — 누른 그 자리에서 클라우드 무료 모델로 한 장 만든다.
 *
 * 새벽 초안(`nightlyDrafts`)은 대표님 Claude 구독으로 미리 만들어 둔다. 이 통로는 **목록에서 누른 한 건**을
 * 에이전트 탭으로 넘기지 않고 팝업 안에서 바로 받기 위한 것이다(대표님 2026-09-17 지시).
 *
 * 기본 모델 = Nemotron 3 Ultra(OpenRouter 무료). 2026-09-16 같은 질문 10건 비교에서 형식 규칙을 8/8 지킨 유일한
 * 무료 모델이었다. 다만 **법조 번호를 지어낸다**(대조 가능 인용 14건 중 10건 오인용) — 그래서 화면이 그 경고를
 * 숨기지 않는다. 보내는 것은 남의 공개 질문과 우리 답변 양식뿐이고, 고객·사무소 집계는 없다.
 *
 * 2026-09-18 대표님 지시로 팝업이 모델을 고른다. 고를 수 있는 것은 **값이 0 인 모델뿐**이고(`freeTextModels`),
 * 화면이 보낸 이름은 그 목록과 대조한 뒤에만 쓴다 — 값이 나가는 모델이 이 통로로 불리면 안 된다.
 * 로그인한 Claude 로 쓰는 길은 이 파일이 아니라 `claudeCliRuntime.ask` 다(구독 사용량을 쓰므로 통로를 나눠 둔다).
 */

export const CLOUD_DRAFT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b:free';
const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
const MODELS_ENDPOINT = 'https://openrouter.ai/api/v1/models';
const KEY_ENDPOINT = 'https://openrouter.ai/api/v1/key';
const TIMEOUT_MS = 120_000;
/** 목록·연결 확인은 사람이 버튼을 누르고 기다리는 자리다. 초안(2분)만큼 기다리게 두지 않는다. */
const LOOKUP_TIMEOUT_MS = 20_000;
/** 앱이 소유한 답변 양식. 새벽 초안 규칙 1번이 읽으라는 파일이고, API 모델은 파일을 못 읽으니 원문을 붙인다. */
export const ANSWER_FORM = path.join('양식', '지식iN_답변.md');

const SYSTEM = '당신은 산업재해·직업병 전문 노무사 사무소의 마케팅을 맡은 법률 서비스 마케팅 컨설턴트입니다. '
  + '개별 고객의 사건을 상담·판단하지 않고, 확인하지 않은 수치를 지어내지 않습니다.';

export type CloudDraftResult =
  | { ok: true; text: string; model: string; seconds: number }
  | { ok: false; error: string; blocked?: string[] };

export type CloudDraftDeps = {
  apiKey: () => Promise<string | undefined>;
  /** 작업 폴더(꾸러미가 깔린 곳). 양식 원문을 여기서 읽는다. */
  workspace: () => Promise<string>;
  fetch?: typeof fetch;
  now?: () => number;
};

// ── 연결·모델 목록 ─────────────────────────────────────────────

export type CloudModel = { id: string; name: string; context: number };
export type CloudSetup = {
  /** 키가 금고에 들어 있나. 맞는 키인지는 `connected` 가 답한다. */
  configured: boolean;
  connected: boolean;
  models: CloudModel[];
  /** 지금 고를 수 있는 것 중 기본. 목록에 기본 모델이 없으면 첫 줄. */
  defaultModel: string;
  error?: string;
};

/**
 * 고를 수 있는 무료 모델만 남긴다.
 *
 * 🔬 2026-09-18 실측(`GET /api/v1/models`, 인증 없이 HTTP 200): 모델 445개 중 값이 0 인 것 25개.
 *    그 안에 `google/lyria-3-*`(음악)처럼 **글이 아닌 것**이 섞여 있다 — 출력이 `["text","audio"]` 다.
 *    그래서 값이 0 인 것만으로 거르지 않고 **출력이 글 하나뿐인 모델**만 남긴다.
 *    돈이 나가는 모델은 목록에 올리지 않는다. 사무소 카드가 긁히는 선택지를 화면에 두지 않는다.
 */
export function freeTextModels(payload: unknown): CloudModel[] {
  const data = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  const models: CloudModel[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const model = raw as { id?: unknown; name?: unknown; context_length?: unknown;
      pricing?: { prompt?: unknown; completion?: unknown };
      architecture?: { output_modalities?: unknown } };
    const id = typeof model.id === 'string' ? model.id.trim() : '';
    if (!id) continue;
    if (String(model.pricing?.prompt ?? '') !== '0' || String(model.pricing?.completion ?? '') !== '0') continue;
    const output = model.architecture?.output_modalities;
    if (!Array.isArray(output) || output.length !== 1 || output[0] !== 'text') continue;
    const context = typeof model.context_length === 'number' && Number.isFinite(model.context_length) ? model.context_length : 0;
    models.push({ id, name: typeof model.name === 'string' && model.name.trim() ? model.name.trim() : id, context });
  }
  return models.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
}

/** 목록에 기본 모델이 남아 있으면 그것, 아니면 첫 줄. 제공처가 모델을 내려도 화면이 빈칸이 되지 않게 한다. */
export function pickDefaultModel(models: CloudModel[], preferred = CLOUD_DRAFT_MODEL): string {
  if (models.some((model) => model.id === preferred)) return preferred;
  return models[0]?.id ?? preferred;
}

/**
 * 화면이 보낸 모델 이름을 그대로 믿지 않는다 — **무료 목록에 있는 것만** 쓴다.
 * 목록을 받지 못했으면 요청을 버리고 기본으로 돌린다. 값이 나가는 모델이 이 통로로 불리면 안 된다.
 */
export function resolveModel(requested: unknown, models: CloudModel[]): string {
  const wanted = typeof requested === 'string' ? requested.trim() : '';
  if (!wanted) return pickDefaultModel(models);
  return models.some((model) => model.id === wanted) ? wanted : pickDefaultModel(models);
}

async function lookup(url: string, key: string, fetchImpl: typeof fetch): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  try { return await fetchImpl(url, { signal: controller.signal, headers: { Authorization: `Bearer ${key}`, 'X-Title': 'chiyu-kin-draft' } }); }
  finally { clearTimeout(timer); }
}

/**
 * 「연결됐나」 한 줄. 키 상태를 묻는 `GET /api/v1/key` 로 판정한다 —
 * 모델 목록은 키가 틀려도 200 이라 연결 확인에 쓸 수 없다(2026-09-18 실측: 인증 없이도 200).
 */
export async function checkCloudKey(key: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await lookup(KEY_ENDPOINT, key, fetchImpl);
    if (response.ok) return { ok: true };
    return { ok: false, error: cloudDraftHttpError(response.status) };
  } catch (error) {
    return { ok: false, error: (error as Error).name === 'AbortError'
      ? 'OpenRouter 가 20초 안에 답하지 않았습니다. 인터넷 연결을 확인해 주십시오.'
      : `OpenRouter 에 닿지 못했습니다 — ${(error as Error).message}` };
  }
}

/** 고를 수 있는 무료 모델 목록. 못 받으면 빈 목록과 사유를 함께 낸다 — 조용히 빈 화면으로 두지 않는다. */
export async function listFreeModels(key: string, fetchImpl: typeof fetch = fetch): Promise<{ models: CloudModel[]; error?: string }> {
  try {
    const response = await lookup(MODELS_ENDPOINT, key, fetchImpl);
    if (!response.ok) return { models: [], error: `모델 목록을 받지 못했습니다(HTTP ${response.status}). 기본 모델로 만듭니다.` };
    return { models: freeTextModels(await response.json()) };
  } catch (error) {
    return { models: [], error: `모델 목록을 받지 못했습니다 — ${(error as Error).message}. 기본 모델로 만듭니다.` };
  }
}

/**
 * 팝업이 열릴 때 한 번 묻는 것 — 키가 있나, 맞는 키인가, 고를 수 있는 모델은 무엇인가.
 * 키가 없으면 목록을 부르지 않는다. 화면은 그 자리에서 키를 받는다.
 */
export async function cloudSetup(deps: Pick<CloudDraftDeps, 'apiKey' | 'fetch'>): Promise<CloudSetup> {
  const key = (await deps.apiKey())?.trim();
  const empty: CloudSetup = { configured: false, connected: false, models: [], defaultModel: CLOUD_DRAFT_MODEL };
  if (!key) return empty;
  const fetchImpl = deps.fetch ?? fetch;
  const checked = await checkCloudKey(key, fetchImpl);
  if (!checked.ok) return { ...empty, configured: true, ...(checked.error ? { error: checked.error } : {}) };
  const { models, error } = await listFreeModels(key, fetchImpl);
  return { configured: true, connected: true, models, defaultModel: pickDefaultModel(models), ...(error ? { error } : {}) };
}

/** 화면이 보낸 행에서 초안에 쓰는 칸만 꺼낸다. 제목이 없으면 초안을 만들 근거가 없다. */
export function cloudDraftRow(input: unknown): KinQueueRow | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : undefined;
  const title = text(raw.title, 300);
  if (!title) return null;
  const answers = typeof raw.answers === 'number' && Number.isFinite(raw.answers) ? raw.answers : null;
  const url = text(raw.url, 1_000);
  const keyword = text(raw.keyword, 200);
  const body = text(raw.body, 4_000);
  return { title, answers, ...(url ? { url } : {}), ...(keyword ? { keyword } : {}), ...(body ? { body } : {}) };
}

export function cloudDraftPrompt(row: KinQueueRow, form: string): string {
  return `${draftPrompt(row)}\n\n아래는 작업 폴더 「${ANSWER_FORM.replaceAll('\\', '/')}」 원문입니다. 이 모양대로 씁니다.\n\n${form}`;
}

/** 본문 칸만 초안으로 인정한다. 추론형 모델이 본문을 비워 보내면 초안이 아니다. */
export function cloudDraftText(payload: unknown): string | null {
  const choices = (payload as { choices?: Array<{ message?: { content?: unknown } }> } | null)?.choices;
  const content = choices?.[0]?.message?.content;
  return typeof content === 'string' && content.trim() ? content.trim() : null;
}

export function cloudDraftHttpError(status: number): string {
  if (status === 401 || status === 403) return 'OpenRouter 키가 맞지 않습니다. 「API 설정」의 OpenRouter API 키를 확인해 주십시오.';
  if (status === 402) return 'OpenRouter 가 결제를 요구했습니다. 무료 모델이 아닌 모델이 불렸거나 무료 제공이 끝났을 수 있습니다.';
  if (status === 429) return '무료 모델 하루 한도(키당 50건)를 다 썼거나 제공처가 잠시 막았습니다. 잠시 뒤 다시 만들어 주십시오.';
  if (status >= 500) return `모델 제공처가 응답하지 못했습니다(HTTP ${status}). 잠시 뒤 다시 만들어 주십시오.`;
  return `초안을 받지 못했습니다(HTTP ${status}).`;
}

export async function draftWithCloud(input: unknown, deps: CloudDraftDeps, requestedModel?: unknown): Promise<CloudDraftResult> {
  const row = cloudDraftRow(input);
  if (!row) return { ok: false, error: '질문 제목이 없어 초안을 만들 수 없습니다.' };
  // 게이트는 질문에서 온 글에만 건다 — 우리 양식 원문(「노무사님」 같은 호칭 예시)까지 검사하면 멀쩡한 호출이 막힌다.
  const blocked = screenOutbound(draftPrompt(row));
  if (blocked.length) return { ok: false, error: `보내기 전에 걸렀습니다(${blocked.join('·')}). 이 질문은 초안을 만들지 않습니다.`, blocked };
  const key = (await deps.apiKey())?.trim();
  if (!key) return { ok: false, error: 'OpenRouter API 키가 없습니다. 위 「모델」에서 키를 넣으면 이 자리에서 초안을 만듭니다.' };

  let form: string;
  try { form = await readFile(path.join(await deps.workspace(), ANSWER_FORM), 'utf8'); }
  catch (error) {
    // 양식 없이 보내면 모양이 틀린 초안이 표시 없이 나온다 — 보내지 않고 사유를 낸다.
    return { ok: false, error: `답변 양식(${ANSWER_FORM})을 읽지 못해 초안을 만들지 않았습니다 — ${(error as Error).message}` };
  }

  const fetchImpl = deps.fetch ?? fetch;
  // 기본 모델이면 목록을 묻지 않는다. 다른 모델을 골랐을 때만 **무료 목록에 있는지 확인하고** 쓴다.
  const wanted = typeof requestedModel === 'string' ? requestedModel.trim() : '';
  const model = !wanted || wanted === CLOUD_DRAFT_MODEL
    ? CLOUD_DRAFT_MODEL
    : resolveModel(wanted, (await listFreeModels(key, fetchImpl)).models);

  const now = deps.now ?? Date.now;
  const started = now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'chiyu-kin-draft' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: cloudDraftPrompt(row, form) }],
        temperature: 0.3,
        max_tokens: 1_400
      })
    });
    if (!response.ok) return { ok: false, error: cloudDraftHttpError(response.status) };
    const text = cloudDraftText(await response.json());
    if (!text) return { ok: false, error: '모델이 본문을 비워 보냈습니다. 다시 만들어 주십시오.' };
    return { ok: true, text, model, seconds: Math.round((now() - started) / 100) / 10 };
  } catch (error) {
    return { ok: false, error: (error as Error).name === 'AbortError'
      ? `모델이 ${TIMEOUT_MS / 1000}초 안에 답하지 않았습니다. 다시 만들어 주십시오.`
      : `초안을 받지 못했습니다 — ${(error as Error).message}` };
  } finally {
    clearTimeout(timer);
  }
}
