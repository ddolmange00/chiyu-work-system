import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  briefingPath, briefingPrompt, capArrays, createNightlyDrafts, dayStamp, draftBlock, draftDocument,
  draftLimit, draftPath, draftPrompt, pendingRows, safeDocId, type KinQueueRow
} from '../src/main/nightlyDrafts.js';

// 계약 §15.4. 실제 Claude 는 부르지 않는다 — `ask` 를 인자로 받는 이유가 이것이다.

let archive = '';
beforeEach(async () => { archive = await mkdtemp(path.join(tmpdir(), 'chiyu-nightly-')); });
afterEach(async () => { await rm(archive, { recursive: true, force: true }); });

const 질문: KinQueueRow = {
  docId: '4Az19', url: 'https://kin.naver.com/qna/detail.naver?d1id=4&docId=4Az19',
  title: '회전근개파열 산재 불승인 재심사 가능할까요', keyword: '회전근개파열 산재 불승인',
  answers: 1, age_hours: 12, body: '작업 중 어깨를 다쳐 요양급여를 신청했는데 불승인이 나왔습니다.'
};

it('날짜 도장과 저장 경로는 계약이 정한 폴더로만 간다', () => {
  const at = new Date(2026, 8, 13, 6, 5);
  expect(dayStamp(at)).toBe('2026-09-13');
  expect(draftPath(archive, dayStamp(at), '4Az19')).toBe(path.join(archive, '지식iN_초안', '2026-09-13', '4Az19.md'));
  expect(briefingPath(archive, dayStamp(at))).toBe(path.join(archive, '브리핑', '2026-09-13.md'));
});

it('질문 번호가 경로로 새지 않는다', () => {
  expect(safeDocId('4Az19')).toBe('4Az19');
  expect(safeDocId('../../비밀')).toBe('');
  expect(safeDocId('a/b')).toBe('a_b');
  expect(safeDocId('')).toBe('');
  expect(safeDocId(null)).toBe('');
});

it('하루 상한은 설정값을 따르고 0~30 밖은 자른다', () => {
  expect(draftLimit(undefined)).toBe(10);
  expect(draftLimit({})).toBe(10);
  expect(draftLimit({ drafts: 0 })).toBe(0);
  expect(draftLimit({ drafts: 3 })).toBe(3);
  expect(draftLimit({ drafts: 99 })).toBe(30);
  expect(draftLimit({ drafts: -2 })).toBe(0);
});

it('프롬프트에 질문·검색어·지킬 것이 들어가고 본문은 잘라 보낸다', () => {
  const prompt = draftPrompt({ ...질문, body: '가'.repeat(2_000) });
  expect(prompt).toContain('회전근개파열 산재 불승인 재심사 가능할까요');
  expect(prompt).toContain('관련 검색어: 회전근개파열 산재 불승인');
  expect(prompt).toContain('수집 시점 답변 수: 1개');
  expect(prompt).toContain('마케팅_플레이북.md」 §11');
  expect(prompt).toContain('§13');
  expect(prompt).toContain('500~900자');
  expect(prompt).not.toContain('가'.repeat(1_201));
});

it('본문·답변 수를 모르면 모른다고 적지 지어내지 않는다', () => {
  const prompt = draftPrompt({ docId: '1', url: '', title: '제목만 있는 질문', answers: null });
  expect(prompt).toContain('수집 시점 답변 수: 모름');
  expect(prompt).toContain('본문을 읽지 못했습니다');
  expect(prompt).toContain('관련 검색어: (연결된 검색어 없음)');
});

it('초안 파일 머리에 무엇을 보고 만들었는지와 앱이 만든 것임을 적는다', () => {
  const text = draftDocument(질문, new Date(2026, 8, 13, 6, 7), '답변 본문입니다.');
  expect(text).toContain('# 회전근개파열 산재 불승인 재심사 가능할까요');
  expect(text).toContain('- 질문 주소: https://kin.naver.com/qna/detail.naver?d1id=4&docId=4Az19');
  expect(text).toContain('- 검색어: 회전근개파열 산재 불승인');
  expect(text).toContain('- 만든 시각: 2026-09-13 06:07');
  expect(text).toContain('- 답변 수(수집 시점): 1개');
  expect(text).toContain('치유 업무 시스템이 새벽에 만든 **초안**');
  expect(text).toContain('답변 본문입니다.');
});

it('브리핑 프롬프트는 엔진이 낸 값만 붙이고 긴 목록은 줄인다', () => {
  const long = { items: Array.from({ length: 20 }, (_, index) => ({ label: `알림 ${index}` })) };
  const prompt = briefingPrompt({ recommendations: null, alerts: long, actions: null }, new Date(2026, 8, 13));
  expect(prompt).toContain('오늘(2026-09-13) 아침 브리핑을 **6줄 이내**로');
  expect(prompt).toContain('알림 7');
  expect(prompt).not.toContain('알림 9');
  expect(prompt).toContain('20건 중 위 8건만 첨부했습니다');
});

it('목록 줄이기는 짧은 목록을 건드리지 않는다', () => {
  expect(capArrays({ rows: [1, 2, 3] })).toEqual({ rows: [1, 2, 3] });
  expect(capArrays(null)).toBe(null);
});

it('초안이 있거나 답변을 마친 줄은 다시 만들지 않고 남은 몫만큼만 고른다', () => {
  const rows: KinQueueRow[] = [
    { docId: 'a' }, { docId: 'b', draft: { path: 'x.md' } }, { docId: 'c', done: { at: '2026-09-13' } },
    { docId: 'd' }, { docId: '' }, { docId: 'e' }
  ];
  expect(pendingRows(rows, 10, 0).map((row) => row.docId)).toEqual(['a', 'd', 'e']);
  expect(pendingRows(rows, 3, 2).map((row) => row.docId)).toEqual(['a']);
  expect(pendingRows(rows, 3, 3)).toEqual([]);
});

it('못 만드는 이유를 한국어 한 줄로 돌려준다(빈칸을 남기지 않는다)', () => {
  const base = { queueToday: true, waiting: 3, limit: 10 as number | null, generated: 0, isCollector: true as boolean | null };
  expect(draftBlock(base)).toBe('');
  expect(draftBlock({ ...base, limit: 0 })).toContain('초안 개수」가 0');
  // 「설정을 못 읽었다」와 「0 으로 적어 두셨다」를 섞지 않는다.
  expect(draftBlock({ ...base, limit: null })).toContain('설정을 읽지 못해');
  expect(draftBlock({ ...base, isCollector: null })).toContain('수집 주체를 알려 주지 않아');
  expect(draftBlock({ ...base, isCollector: false, serverHost: 'CHIYU-SERVER' })).toContain('CHIYU-SERVER');
  expect(draftBlock({ ...base, queueToday: false })).toContain('오늘 수집한 답변 대기열');
  expect(draftBlock({ ...base, generated: 10 })).toBe('오늘 몫 10건을 이미 만들었습니다.');
  expect(draftBlock({ ...base, waiting: 0 })).toContain('대기열에 남아 있지 않습니다');
  expect(draftBlock({ ...base, loggedIn: false })).toContain('Claude Code 에 로그인');
});

// ── 실행 ───────────────────────────────────────────────────────

function 엔진(rows: KinQueueRow[], options: { drafts?: number; isCollector?: boolean; today?: boolean } = {}) {
  const asked: string[] = [];
  const wrote: Array<{ name: string; body: Record<string, unknown> }> = [];
  const deps = {
    archivePath: () => archive,
    read: async <T,>(name: string) => {
      if (name === 'schedule') return { ok: true, data: { conf: { drafts: options.drafts ?? 10, collector: 'local' }, host: 'CHIYU-PC', is_collector: options.isCollector ?? true } as T };
      if (name === 'freshness') return { ok: true, data: { collector: { mode: 'local', is_collector: options.isCollector ?? true, host: 'CHIYU-PC' } } as T };
      if (name === 'kin-queue') return { ok: true, data: { today: options.today ?? true, collected_at: '2026-09-13T06:00:00', rows } as T };
      return { ok: true, data: { items: [] } as T };
    },
    write: async (name: string, body: Record<string, unknown>) => { wrote.push({ name, body }); return { ok: true, data: null }; },
    ask: async (prompt: string) => { asked.push(prompt); return { ok: true, text: `초안 ${asked.length}` }; },
    claudeStatus: async () => ({ installed: true, loggedIn: true }),
    prepareWorkspace: async () => ({ path: archive }),
    now: () => new Date(2026, 8, 13, 6, 30)
  };
  return { deps, asked, wrote };
}

it('상한만큼만 만들고, 만든 초안을 대기열에 적는다', async () => {
  const { deps, asked, wrote } = 엔진([{ ...질문, docId: 'a' }, { ...질문, docId: 'b' }, { ...질문, docId: 'c' }], { drafts: 2 });
  const nightly = createNightlyDrafts(deps);
  const status = await nightly.run();
  // 초안 둘 + 브리핑 하나
  expect(asked).toHaveLength(3);
  expect(status.generated).toBe(2);
  expect(status.limit).toBe(2);
  expect(await readdir(path.join(archive, '지식iN_초안', '2026-09-13'))).toEqual(['a.md', 'b.md']);
  expect(wrote.filter((item) => item.name === 'kin-queue/draft').map((item) => item.body.docId)).toEqual(['a', 'b']);
  expect(await readFile(path.join(archive, '브리핑', '2026-09-13.md'), 'utf8')).toContain('초안 3');
});

it('이미 오늘 몫을 다 만들었으면 다시 부르지 않는다', async () => {
  const { deps } = 엔진([{ ...질문, docId: 'a' }, { ...질문, docId: 'b' }], { drafts: 1 });
  const nightly = createNightlyDrafts(deps);
  await nightly.run();
  const second = 엔진([{ ...질문, docId: 'a' }, { ...질문, docId: 'b' }], { drafts: 1 });
  const again = createNightlyDrafts(second.deps);
  const status = await again.run();
  expect(second.asked).toHaveLength(0);
  expect(status.error).toBe('오늘 몫 1건을 이미 만들었습니다.');
});

it('수집 주체가 아니면 한 건도 만들지 않고 사유를 적는다', async () => {
  const { deps, asked } = 엔진([{ ...질문, docId: 'a' }], { isCollector: false });
  const status = await createNightlyDrafts(deps).run();
  expect(asked).toHaveLength(0);
  expect(status.error).toContain('이 컴퓨터는 초안을 만들지 않습니다');
});

it('오늘 대기열이 아니면 만들지 않는다', async () => {
  const { deps, asked } = 엔진([{ ...질문, docId: 'a' }], { today: false });
  const status = await createNightlyDrafts(deps).run();
  expect(asked).toHaveLength(0);
  expect(status.error).toContain('오늘 수집한 답변 대기열');
});

it('두 번 불러도 한 번만 돈다(단일 실행)', async () => {
  const { deps, asked } = 엔진([{ ...질문, docId: 'a' }, { ...질문, docId: 'b' }], { drafts: 2 });
  const nightly = createNightlyDrafts(deps);
  const [first, second] = await Promise.all([nightly.run(), nightly.run()]);
  expect(first).toBe(second);
  expect(asked).toHaveLength(3);
});

it('만든 초안을 읽고 오늘 브리핑을 돌려준다', async () => {
  const { deps } = 엔진([{ ...질문, docId: 'a' }], { drafts: 1 });
  const nightly = createNightlyDrafts(deps);
  await nightly.run();
  const draft = await nightly.readDraft('a');
  expect(draft.ok).toBe(true);
  expect(draft.text).toContain('초안 1');
  expect(draft.path).toBe(path.join(archive, '지식iN_초안', '2026-09-13', 'a.md'));
  const missing = await nightly.readDraft('없는번호');
  expect(missing.ok).toBe(false);
  expect(missing.error).toBe('이 질문의 초안 파일을 찾지 못했습니다.');
  const briefing = await nightly.readBriefing();
  expect(briefing.ok).toBe(true);
  expect(briefing.date).toBe('2026-09-13');
});

it('엔진이 답하지 않으면 사유를 상태에 적고 Claude 를 부르지 않는다', async () => {
  const asked: string[] = [];
  const nightly = createNightlyDrafts({
    archivePath: () => archive,
    read: async () => ({ ok: false, error: '마케팅 엔진이 아직 준비되지 않았습니다.' }),
    write: async () => ({ ok: true }),
    ask: async (prompt: string) => { asked.push(prompt); return { ok: true, text: '초안' }; },
    claudeStatus: async () => ({ installed: true, loggedIn: true }),
    prepareWorkspace: async () => ({ path: archive }),
    now: () => new Date(2026, 8, 13, 6, 30)
  });
  const status = await nightly.run();
  expect(asked).toHaveLength(0);
  expect(status.error).toContain('마케팅 엔진이 아직 준비되지 않았습니다.');
  // 같은 사유가 세 번 붙지 않고, 상한을 못 읽었다는 사실이 0 으로 둔갑하지 않는다.
  expect(status.error?.match(/준비되지 않았습니다/g)).toHaveLength(1);
  expect(status.error).toContain('설정을 읽지 못해');
  expect(status.limit).toBe(0);
});
