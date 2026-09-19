import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  ANSWER_FORM, CLOUD_DRAFT_MODEL, checkCloudKey, cloudDraftHttpError, cloudDraftPrompt, cloudDraftRow, cloudDraftText,
  cloudSetup, draftWithCloud, freeTextModels, pickDefaultModel, resolveModel
} from '../src/main/kinCloudDraft.js';
import { DEFAULT_CLAUDE_DRAFT_MODEL, resolveDraftModel } from '../src/main/claudeCliRuntime.js';
import { draftPrompt } from '../src/main/nightlyDrafts.js';

// 목록 자리 팝업 초안(대표님 2026-09-17). 실제 OpenRouter 는 부르지 않는다 — fetch 를 인자로 받는 이유다.

let workspace = '';
const FORM = '# 양식 — 지식iN 답변\n\n1. 질문에 대한 답 한두 문장.\n\n노동법률사무소 치유 드림';
const ROW = { title: '소음성 난청', url: 'https://kin.naver.com/qna/1', keyword: '소음성난청 산재', answers: 1,
  body: '건설 일용직 15년 정도 했습니다. 산재신청이 가능한지 알려주세요.' };

beforeEach(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'chiyu-cloud-draft-'));
  await mkdir(path.join(workspace, path.dirname(ANSWER_FORM)), { recursive: true });
  await writeFile(path.join(workspace, ANSWER_FORM), FORM, 'utf8');
});
afterEach(async () => { await rm(workspace, { recursive: true, force: true }); });

const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
const deps = (fetchImpl: typeof fetch, key: string | undefined = 'sk-test') => ({
  apiKey: async () => key, workspace: async () => workspace, fetch: fetchImpl, now: (() => { let t = 0; return () => (t += 1500); })()
});

it('화면 행에서 제목이 없으면 초안을 만들지 않고, 빈 칸은 넣지 않는다', () => {
  expect(cloudDraftRow({ url: 'x' })).toBeNull();
  expect(cloudDraftRow('제목')).toBeNull();
  expect(cloudDraftRow({ title: '  제목  ', keyword: '', answers: 'x' })).toEqual({ title: '제목', answers: null });
});

it('프롬프트는 새벽 초안 규칙을 그대로 쓰고 답변 양식 원문을 붙인다', () => {
  const prompt = cloudDraftPrompt(ROW, FORM);
  expect(prompt.startsWith(draftPrompt(ROW))).toBe(true);
  expect(prompt).toContain('양식/지식iN_답변.md');
  expect(prompt.endsWith(FORM)).toBe(true);
});

it('본문 칸이 비어 있으면 초안으로 인정하지 않는다', () => {
  expect(cloudDraftText({ choices: [{ message: { content: '  답변 본문  ' } }] })).toBe('답변 본문');
  expect(cloudDraftText({ choices: [{ message: { content: '', reasoning: '생각만' } }] })).toBeNull();
  expect(cloudDraftText({})).toBeNull();
});

it('HTTP 오류는 사무소가 할 일을 알 수 있는 문장으로 바꾼다', () => {
  expect(cloudDraftHttpError(401)).toContain('키가 맞지 않습니다');
  expect(cloudDraftHttpError(429)).toContain('하루 한도');
  expect(cloudDraftHttpError(402)).toContain('결제');
  expect(cloudDraftHttpError(503)).toContain('HTTP 503');
});

it('성공하면 무료 Nemotron Ultra 로 한 번 부르고 본문·모델·걸린 시간을 돌려준다', async () => {
  const calls: Array<{ url: string; body: { model: string; messages: Array<{ content: string }> }; auth: string }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)), auth: String((init.headers as Record<string, string>).Authorization) });
    return new Response(JSON.stringify({ choices: [{ message: { content: '제37조에 따라…\n\n노동법률사무소 치유 드림' } }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const result = await draftWithCloud(ROW, deps(fetchImpl));
  expect(result).toEqual({ ok: true, text: '제37조에 따라…\n\n노동법률사무소 치유 드림', model: CLOUD_DRAFT_MODEL, seconds: 1.5 });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe('https://openrouter.ai/api/v1/chat/completions');
  expect(calls[0]!.body.model).toBe('nvidia/nemotron-3-ultra-550b-a55b:free');
  expect(calls[0]!.body.messages[1]!.content.endsWith(FORM)).toBe(true);
  expect(calls[0]!.auth).toBe('Bearer sk-test');
});

it('질문에 전화번호가 있으면 보내기 전에 막고 밖으로 부르지 않는다', async () => {
  let called = false;
  const fetchImpl = (async () => { called = true; return new Response('{}'); }) as unknown as typeof fetch;
  const result = await draftWithCloud({ ...ROW, body: '연락은 010-1234-5678 로 주세요' }, deps(fetchImpl));
  expect(result.ok).toBe(false);
  expect(!result.ok && result.blocked).toContain('휴대전화 번호');
  expect(called).toBe(false);
});

it('양식에 「노무사님」 같은 호칭이 있어도 게이트는 질문 글만 본다', async () => {
  await writeFile(path.join(workspace, ANSWER_FORM), `${FORM}\n노무사님께 여쭙는 질문에도 같은 모양으로 씁니다.`, 'utf8');
  const result = await draftWithCloud(ROW, deps(reply(200, { choices: [{ message: { content: '본문' } }] }) as unknown as typeof fetch));
  expect(result.ok).toBe(true);
});

it('키가 없거나 양식을 못 읽으면 부르지 않고 사유를 낸다', async () => {
  let called = false;
  const fetchImpl = (async () => { called = true; return new Response('{}'); }) as unknown as typeof fetch;
  const noKey = await draftWithCloud(ROW, deps(fetchImpl, '  '));
  expect(!noKey.ok && noKey.error).toContain('OpenRouter API 키가 없습니다');
  await rm(path.join(workspace, ANSWER_FORM));
  const noForm = await draftWithCloud(ROW, deps(fetchImpl));
  expect(!noForm.ok && noForm.error).toContain('답변 양식');
  expect(called).toBe(false);
});

it('한도 초과·빈 본문·네트워크 오류는 초안 없이 사유를 돌려준다', async () => {
  const limited = await draftWithCloud(ROW, deps(reply(429, { error: {} }) as unknown as typeof fetch));
  expect(!limited.ok && limited.error).toContain('하루 한도');
  const empty = await draftWithCloud(ROW, deps(reply(200, { choices: [{ message: { content: '' } }] }) as unknown as typeof fetch));
  expect(!empty.ok && empty.error).toContain('본문을 비워');
  const broken = await draftWithCloud(ROW, deps((async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch));
  expect(!broken.ok && broken.error).toContain('ECONNRESET');
});

// ── 모델 고르기(대표님 2026-09-18) ────────────────────────────

/** `GET /api/v1/models` 한 줄의 모양. 2026-09-18 실측 응답에서 판정에 쓰는 칸만 옮겨 왔다. */
const model = (id: string, price: string, out: string[], name = id) =>
  ({ id, name, context_length: 262_144, pricing: { prompt: price, completion: price }, architecture: { output_modalities: out } });

const CATALOG = {
  data: [
    model('nvidia/nemotron-3-ultra-550b-a55b:free', '0', ['text'], 'NVIDIA: Nemotron 3 Ultra (free)'),
    model('z-ai/glm-5.2:free', '0', ['text'], 'Z.ai: GLM 5.2 (free)'),
    model('google/lyria-3-pro-preview', '0', ['text', 'audio'], 'Google: Lyria 3 Pro Preview'),
    model('anthropic/claude-opus-5', '0.000015', ['text'], 'Anthropic: Claude Opus 5')
  ]
};

it('고를 수 있는 모델은 값이 0 이고 글만 내는 것뿐이다 — 음악 모델도 유료 모델도 올리지 않는다', () => {
  const ids = freeTextModels(CATALOG).map((row) => row.id);
  expect(ids).toEqual(['nvidia/nemotron-3-ultra-550b-a55b:free', 'z-ai/glm-5.2:free']);
  expect(freeTextModels(CATALOG)[0]).toEqual({ id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'NVIDIA: Nemotron 3 Ultra (free)', context: 262_144 });
  expect(freeTextModels({})).toEqual([]);
});

it('기본 모델이 목록에서 사라지면 첫 줄로 내려앉고, 목록에 없는 요청은 기본으로 되돌린다', () => {
  const models = freeTextModels(CATALOG);
  expect(pickDefaultModel(models)).toBe(CLOUD_DRAFT_MODEL);
  expect(pickDefaultModel(models.filter((row) => row.id !== CLOUD_DRAFT_MODEL))).toBe('z-ai/glm-5.2:free');
  expect(resolveModel('z-ai/glm-5.2:free', models)).toBe('z-ai/glm-5.2:free');
  expect(resolveModel('anthropic/claude-opus-5', models)).toBe(CLOUD_DRAFT_MODEL);
  expect(resolveModel('아무거나', [])).toBe(CLOUD_DRAFT_MODEL);
});

it('고른 무료 모델이 실제 요청에 실린다 — 목록을 먼저 확인하고 부른다', async () => {
  const urls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    urls.push(url);
    if (url.endsWith('/models')) return new Response(JSON.stringify(CATALOG), { status: 200 });
    return new Response(JSON.stringify({ choices: [{ message: { content: `${JSON.parse(String(init!.body)).model} 가 씀` } }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const result = await draftWithCloud(ROW, deps(fetchImpl), 'z-ai/glm-5.2:free');
  expect(result.ok && result.model).toBe('z-ai/glm-5.2:free');
  expect(result.ok && result.text).toBe('z-ai/glm-5.2:free 가 씀');
  expect(urls[0]).toBe('https://openrouter.ai/api/v1/models');
});

it('값이 나가는 모델을 고르면 기본 무료 모델로 되돌려 부른다', async () => {
  const fetchImpl = (async (url: string, init?: RequestInit) => url.endsWith('/models')
    ? new Response(JSON.stringify(CATALOG), { status: 200 })
    : new Response(JSON.stringify({ choices: [{ message: { content: JSON.parse(String(init!.body)).model } }] }), { status: 200 })) as unknown as typeof fetch;
  const result = await draftWithCloud(ROW, deps(fetchImpl), 'anthropic/claude-opus-5');
  expect(result.ok && result.text).toBe(CLOUD_DRAFT_MODEL);
});

it('기본 모델이면 목록을 묻지 않는다 — 초안 한 번에 호출도 한 번이다', async () => {
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => { urls.push(url); return new Response(JSON.stringify({ choices: [{ message: { content: '본문' } }] }), { status: 200 }); }) as unknown as typeof fetch;
  await draftWithCloud(ROW, deps(fetchImpl), CLOUD_DRAFT_MODEL);
  expect(urls).toEqual(['https://openrouter.ai/api/v1/chat/completions']);
});

it('연결 확인은 키 상태로 판정한다 — 모델 목록은 키가 틀려도 200 이라 쓰지 않는다', async () => {
  expect(await checkCloudKey('sk-test', reply(200, { data: { label: 'chiyu' } }) as unknown as typeof fetch)).toEqual({ ok: true });
  const bad = await checkCloudKey('sk-test', reply(401, { error: {} }) as unknown as typeof fetch);
  expect(bad.ok).toBe(false);
  expect(bad.error).toContain('키가 맞지 않습니다');
});

it('팝업이 묻는 연결 상태 — 키가 없으면 밖으로 부르지 않고, 키가 틀리면 모델 목록도 받지 않는다', async () => {
  let called = 0;
  const counting = (async () => { called += 1; return new Response('{}', { status: 401 }); }) as unknown as typeof fetch;
  expect(await cloudSetup({ apiKey: async () => '  ', fetch: counting }))
    .toEqual({ configured: false, connected: false, models: [], defaultModel: CLOUD_DRAFT_MODEL });
  expect(called).toBe(0);

  const wrongKey = await cloudSetup({ apiKey: async () => 'sk-bad', fetch: counting });
  expect(wrongKey.configured).toBe(true);
  expect(wrongKey.connected).toBe(false);
  expect(called).toBe(1);

  const good = (async (url: string) => url.endsWith('/key')
    ? new Response(JSON.stringify({ data: {} }), { status: 200 })
    : new Response(JSON.stringify(CATALOG), { status: 200 })) as unknown as typeof fetch;
  const ready = await cloudSetup({ apiKey: async () => 'sk-test', fetch: good });
  expect(ready).toMatchObject({ configured: true, connected: true, defaultModel: CLOUD_DRAFT_MODEL });
  expect(ready.models.map((row) => row.id)).toEqual(['nvidia/nemotron-3-ultra-550b-a55b:free', 'z-ai/glm-5.2:free']);
});

it('로그인한 Claude 로 보내는 모델도 목록에 있는 것만 나간다', () => {
  expect(resolveDraftModel('sonnet')).toBe('sonnet');
  expect(resolveDraftModel('opus')).toBe('opus');
  expect(resolveDraftModel('fable')).toBe(DEFAULT_CLAUDE_DRAFT_MODEL);
  expect(resolveDraftModel('')).toBe(DEFAULT_CLAUDE_DRAFT_MODEL);
  expect(resolveDraftModel(undefined)).toBe(DEFAULT_CLAUDE_DRAFT_MODEL);
});
