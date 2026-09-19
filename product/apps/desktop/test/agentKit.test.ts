import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { installKit, OFFICE_MEMO_FILE, planKitCopy } from '../src/main/claudeCliRuntime.js';

// 계약 §16.1·§16.4 — 꾸러미 복사. 앱 소유 파일은 덮어쓰고, 사무소 메모는 보존하고,
// 꾸러미에서 사라진 옛 파일은 지우지 않는다.

const 꾸러미 = [
  'CLAUDE.md',
  path.join('.claude', 'skills', '지식in-답변', 'SKILL.md'),
  path.join('지식', 'README.md'),
  path.join('양식', '지식iN_답변.md'),
  OFFICE_MEMO_FILE
];

it('빈 작업 폴더에는 꾸러미를 전부 깐다', () => {
  const plan = planKitCopy(꾸러미, () => false);
  expect(plan.every(step => step.action === 'write')).toBe(true);
  expect(plan.map(step => step.file).sort()).toEqual([...꾸러미].sort());
  expect(plan.every(step => step.reason.length > 0)).toBe(true);
});

it('앱이 소유하는 파일은 사무소가 고쳐 놨어도 덮어쓴다', () => {
  const plan = planKitCopy(꾸러미, () => true);
  const 덮어쓰는것 = plan.filter(step => step.action === 'write').map(step => step.file);
  expect(덮어쓰는것.sort()).toEqual([
    path.join('.claude', 'skills', '지식in-답변', 'SKILL.md'),
    'CLAUDE.md',
    path.join('양식', '지식iN_답변.md'),
    path.join('지식', 'README.md')
  ].sort());
});

it('사무소 메모는 있으면 보존하고 사유를 남긴다', () => {
  const 있을때 = planKitCopy(꾸러미, file => file === OFFICE_MEMO_FILE);
  const 메모 = 있을때.find(step => step.file === OFFICE_MEMO_FILE);
  expect(메모?.action).toBe('keep');
  expect(메모?.reason).toContain('사무소');

  const 없을때 = planKitCopy(꾸러미, () => false);
  expect(없을때.find(step => step.file === OFFICE_MEMO_FILE)?.action).toBe('write');
});

it('꾸러미에 없는 파일은 계획에 아예 오르지 않는다(지우지 않는다)', () => {
  const plan = planKitCopy(꾸러미, () => true);
  expect(plan.some(step => step.file === '2026-09-13_키워드발굴.xlsx')).toBe(false);
  expect(plan).toHaveLength(꾸러미.length);
});

let kit = '';
let work = '';
beforeEach(async () => {
  kit = await mkdtemp(path.join(tmpdir(), 'chiyu-kit-'));
  work = await mkdtemp(path.join(tmpdir(), 'chiyu-work-'));
  await mkdir(path.join(kit, '.claude', 'skills', '지식in-답변'), { recursive: true });
  await mkdir(path.join(kit, '양식'), { recursive: true });
  await writeFile(path.join(kit, 'CLAUDE.md'), '꾸러미 지침', 'utf8');
  await writeFile(path.join(kit, '.claude', 'skills', '지식in-답변', 'SKILL.md'), '꾸러미 스킬', 'utf8');
  await writeFile(path.join(kit, '양식', '지식iN_답변.md'), '꾸러미 양식', 'utf8');
  await writeFile(path.join(kit, OFFICE_MEMO_FILE), '빈 메모', 'utf8');
});
afterEach(async () => {
  await rm(kit, { recursive: true, force: true });
  await rm(work, { recursive: true, force: true });
});

it('실제로 깔면 숨은 .claude 폴더까지 따라가고 사무소 산출물은 건드리지 않는다', async () => {
  await writeFile(path.join(work, 'CLAUDE.md'), '사무소가 고친 지침', 'utf8');
  await writeFile(path.join(work, OFFICE_MEMO_FILE), '사무소가 적어 둔 말', 'utf8');
  await writeFile(path.join(work, '2026-09-13_키워드발굴.xlsx'), '산출물', 'utf8');

  const result = await installKit(work, kit);

  expect(result.installed).toBe(true);
  expect(result.error).toBeUndefined();
  expect(result.written).toBe(3);
  expect(result.kept).toBe(1);
  expect(await readFile(path.join(work, 'CLAUDE.md'), 'utf8')).toBe('꾸러미 지침');
  expect(await readFile(path.join(work, '.claude', 'skills', '지식in-답변', 'SKILL.md'), 'utf8')).toBe('꾸러미 스킬');
  expect(await readFile(path.join(work, OFFICE_MEMO_FILE), 'utf8')).toBe('사무소가 적어 둔 말');
  expect(await readFile(path.join(work, '2026-09-13_키워드발굴.xlsx'), 'utf8')).toBe('산출물');
});

it('꾸러미를 못 찾으면 조용히 넘어가지 않고 사유를 돌려준다', async () => {
  const 없음 = await installKit(work, path.join(kit, '없는폴더'));
  expect(없음.installed).toBe(false);
  expect(없음.error).toContain('찾지 못했습니다');

  const 위치모름 = await installKit(work, undefined);
  expect(위치모름.installed).toBe(false);
  expect(위치모름.error).toContain('꾸러미 위치');

  const 빈폴더 = await mkdtemp(path.join(tmpdir(), 'chiyu-empty-kit-'));
  try {
    const 비었음 = await installKit(work, 빈폴더);
    expect(비었음.installed).toBe(false);
    expect(비었음.error).toContain('비어 있습니다');
  } finally {
    await rm(빈폴더, { recursive: true, force: true });
  }
});

it('저장소 꾸러미에는 계약이 정한 네 갈래가 실제로 들어 있다', async () => {
  const 저장소꾸러미 = path.join(__dirname, '..', 'marketing', 'agent-kit');
  const result = await installKit(work, 저장소꾸러미);
  expect(result.installed).toBe(true);
  expect(await readFile(path.join(work, 'CLAUDE.md'), 'utf8')).toContain('치유 마케팅 작업실');
  expect(await readFile(path.join(work, '.claude', 'skills', '지식in-답변', 'SKILL.md'), 'utf8')).toContain('지식iN');
  expect(await readFile(path.join(work, '지식', 'README.md'), 'utf8')).toContain('출처 없는 문장');
  expect(await readFile(path.join(work, '양식', '지식iN_답변.md'), 'utf8')).toContain('500~900자');
});
