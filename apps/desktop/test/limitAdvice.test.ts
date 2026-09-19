// 근거 산출 모델 — 권고는 여덟 칸이 다 차야 올라가고, 채택·기각이 남아야 같은 말을 되풀이하지 않는다.
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openLocalVault, type LocalVault } from '../src/main/localVault.js';

const roots: string[] = [];
const opened: LocalVault[] = [];
afterEach(async () => {
  for (const vault of opened.splice(0)) { try { vault.close(); } catch { /* 이미 닫힘 */ } }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** 금고는 공개 아카이브가 비어 있으면 열리지 않는다. 권고 시험에 판례는 필요 없지만 한 줄은 있어야 한다. */
function minimalArchive(filename: string): void {
  const db = new DatabaseSync(filename);
  db.exec(`CREATE TABLE archive_item(archive_id TEXT PRIMARY KEY, source_layer TEXT, source_id TEXT UNIQUE, disease_id TEXT, outcome TEXT, procedure_stage TEXT, tenure_months INTEGER, body_part TEXT, decided_on TEXT);
    CREATE VIRTUAL TABLE archive_fts USING fts5(title, summary, tokenize='unicode61');`);
  db.prepare('INSERT INTO archive_item VALUES(?,?,?,?,?,?,?,?,?)')
    .run('public:advice:1', 'public', 'comwel:advice:1', 'msk', '인정', 'jilbyung', 120, '어깨', '2025-01-02');
  db.close();
}

async function openVault(): Promise<LocalVault> {
  const root = await mkdtemp(path.join(tmpdir(), 'chiyu-advice-')); roots.push(root);
  const publicArchive = path.join(root, 'public.sqlite3');
  minimalArchive(publicArchive);
  const key = randomBytes(32);
  const vault = await openLocalVault({
    userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive,
    keyProvider: { loadOrCreateKey: async () => Buffer.from(key) }
  });
  opened.push(vault);
  return vault;
}

/** 여덟 칸을 다 채운 권고 한 건. 실제 실측에서 나온 값으로 적는다. */
const fullAdvice = {
  field: 'maxMonthCost',
  suggestedValue: '600000',
  evidence: '사무소 계정 90일 집행 10,129원 · 실제 클릭 단가 99원 · 상한 곡선 실측 3점',
  calculation: '지금 상한 40만원에서 클릭 약 4,000회. 실측 단가로 6,000회까지 늘리면 60만원에서 포화',
  confidence: '문의 2건 — 판단 보류 수준. 표본 12건부터 유효',
  counter: '유보가 목표 3개월에 미달하고, 계절상 비수기에 들어간다',
  revisit: '문의 12건 도달 시 또는 30일 후',
  sampleSize: 2
};

describe('기준값 권고', () => {
  it('여덟 칸을 다 채우면 저장되고 지금 값이 함께 남는다', async () => {
    const vault = await openVault();
    const saved = await vault.request('saveLimitAdvice', { body: fullAdvice }) as { adviceId: string; currentValue: string; field: string };
    expect(saved.field).toBe('maxMonthCost');
    // 권고한 때의 값이 함께 남아야 나중에 「그때는 얼마였나」를 읽을 수 있다.
    expect(saved.currentValue).toBe('400000');

    const list = await vault.request('limitAdvice', {}) as { items: Array<Record<string, unknown>> };
    expect(list.items).toHaveLength(1);
    expect(String(list.items[0]!.decision)).toBe('pending');
    expect(String(list.items[0]!.counter)).toContain('유보');
  });

  it('한 칸이라도 비면 올리지 않는다', async () => {
    const vault = await openVault();
    // 반대근거가 없는 권고는 채택 여부를 판단할 수 없다.
    const { counter, ...missing } = fullAdvice;
    await expect(vault.request('saveLimitAdvice', { body: missing })).rejects.toThrow('반대근거');
    // 근거 없이 숫자만 있는 권고도 막는다.
    await expect(vault.request('saveLimitAdvice', { body: { ...fullAdvice, evidence: '   ' } })).rejects.toThrow('근거자료');
    const list = await vault.request('limitAdvice', {}) as { items: unknown[] };
    expect(list.items).toHaveLength(0);
  });

  it('기준값에 없는 칸은 권고 대상이 아니다', async () => {
    const vault = await openVault();
    await expect(vault.request('saveLimitAdvice', { body: { ...fullAdvice, field: '없는칸' } })).rejects.toThrow('기준값에 없는 칸');
  });

  it('기각에는 사유가 필요하고, 두 번 답할 수 없다', async () => {
    const vault = await openVault();
    const saved = await vault.request('saveLimitAdvice', { body: fullAdvice }) as { adviceId: string };
    await expect(vault.request('decideLimitAdvice', { id: saved.adviceId, decision: 'rejected' })).rejects.toThrow('기각 사유');

    await vault.request('decideLimitAdvice', { id: saved.adviceId, decision: 'rejected', reason: '이번 달은 유보를 먼저 채운다' });
    // 이미 답한 권고에 다시 답하지 않는다.
    await expect(vault.request('decideLimitAdvice', { id: saved.adviceId, decision: 'accepted' })).rejects.toThrow('이미 답한');
  });

  it('채택해도 값은 저절로 바뀌지 않는다 — 사람이 누르는 통로는 하나다', async () => {
    const vault = await openVault();
    const saved = await vault.request('saveLimitAdvice', { body: fullAdvice }) as { adviceId: string };
    await vault.request('decideLimitAdvice', { id: saved.adviceId, decision: 'accepted' });
    const limits = await vault.request('marketingLimits', {}) as { maxMonthCost: number };
    // 권고를 채택했다고 기준값이 따라 바뀌면 사람이 모르는 사이에 예산이 움직인다.
    expect(limits.maxMonthCost).toBe(400_000);
  });

  it('기각된 권고는 AI 지표에 실려 같은 말을 되풀이하지 않게 한다', async () => {
    const vault = await openVault();
    const saved = await vault.request('saveLimitAdvice', { body: fullAdvice }) as { adviceId: string };
    await vault.request('decideLimitAdvice', { id: saved.adviceId, decision: 'rejected', reason: '유보 먼저' });
    const snapshot = await vault.request('analysisSnapshot', {}) as { rejectedAdvice: Array<Record<string, unknown>> };
    expect(snapshot.rejectedAdvice).toHaveLength(1);
    expect(String(snapshot.rejectedAdvice[0]!.decided_reason)).toBe('유보 먼저');
  });
});
