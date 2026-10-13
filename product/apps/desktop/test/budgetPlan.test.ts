// 배분 통로 — 금고가 성과·지출·기준값을 모아 배분 계산에 넘기는지 본다.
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

function minimalArchive(filename: string): void {
  const db = new DatabaseSync(filename);
  db.exec(`CREATE TABLE archive_item(archive_id TEXT PRIMARY KEY, source_layer TEXT, source_id TEXT UNIQUE, disease_id TEXT, outcome TEXT, procedure_stage TEXT, tenure_months INTEGER, body_part TEXT, decided_on TEXT);
    CREATE VIRTUAL TABLE archive_fts USING fts5(title, summary, tokenize='unicode61');`);
  db.prepare('INSERT INTO archive_item VALUES(?,?,?,?,?,?,?,?,?)')
    .run('public:plan:1', 'public', 'comwel:plan:1', 'msk', '인정', 'jilbyung', 120, '어깨', '2025-01-02');
  db.close();
}

async function openVault(): Promise<LocalVault> {
  const root = await mkdtemp(path.join(tmpdir(), 'chiyu-plan-')); roots.push(root);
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

type Plan = {
  total: number; exploreBudget: number; useBudget: number; leftover: number;
  consultValue: number | null; assumptionsNeeded: string[];
  rows: Array<{ name: string; amount: number; kind: string; why: string; lastMonth: number; basis: string | null; exploreWeight: number | null }>;
  notes: string[]; lastMonthKey: string;
  limits: { monthlyBudget: number; exploreShare: number; moveRate: number };
  overridesApplied: boolean;
};

/** 문의 몇 건을 넣어 매체별 성과를 만든다. */
async function seed(vault: LocalVault, source: string, count: number): Promise<void> {
  for (let index = 0; index < count; index++) {
    await vault.request('createInquiry', {
      idempotencyKey: `${source}-${index}`,
      body: { displayName: `시험${source}${index}`, phone: '010-1111-2222', source }
    });
  }
}

describe('배분 통로', () => {
  it('기준값의 예산을 그대로 쓰고 탐색 몫을 떼어 둔다', async () => {
    const vault = await openVault();
    const plan = await vault.request('budgetPlan', {}) as Plan;
    // 기본 40만원 · 탐색 35%
    expect(plan.total).toBe(400_000);
    expect(plan.exploreBudget).toBe(140_000);
    expect(plan.useBudget).toBe(260_000);
  });

  it('상담 1건 가치를 모르면 지어내지 않고 무엇이 필요한지 말한다', async () => {
    const vault = await openVault();
    const plan = await vault.request('budgetPlan', {}) as Plan;
    // 평균 성공보수를 넣기 전에는 효율로 순위를 매기지 않는다.
    expect(plan.consultValue).toBeNull();
    expect(plan.assumptionsNeeded).toContain('평균 성공보수');
    expect(plan.notes.join(' ')).toContain('순위를 매길 수 있는 매체가 아직 없습니다');
  });

  it('돈으로 사는 매체만 배분하고, 지인소개 같은 경로는 넣지 않는다', async () => {
    const vault = await openVault();
    await seed(vault, '온라인', 3);
    await seed(vault, '지인소개', 2);
    const plan = await vault.request('budgetPlan', {}) as Plan;
    const names = plan.rows.map((row) => row.name);
    expect(names).toContain('온라인');
    // 「지인소개에 6만원 배정」은 말이 되지 않는다. 성과 비교는 마케팅 분석 표가 따로 한다.
    expect(names).not.toContain('지인소개');
    // 상담 1건 가치를 모르는 동안은 순위를 매기지 않으므로 전부 탐색이다 — 지금 사무소가 이 상태다.
    expect(plan.rows.every((row) => row.kind === '탐색' || row.kind === '제외')).toBe(true);
  });

  it('지난달 지출을 달력상 전월에서 읽는다', async () => {
    const vault = await openVault();
    const now = new Date(Date.now() + 9 * 3_600_000);
    const previous = `${now.getUTCFullYear()}-${String(now.getUTCMonth()).padStart(2, '0')}`;
    const expected = now.getUTCMonth() === 0 ? `${now.getUTCFullYear() - 1}-12` : previous;
    const plan = await vault.request('budgetPlan', {}) as Plan;
    // 30일 빼기로 구하면 3월 31일에 이번 달이 나온다. 달력으로 세야 한다.
    expect(plan.lastMonthKey).toBe(expected);
  });

  it('배분 합계와 남은 돈이 예산과 맞는다', async () => {
    const vault = await openVault();
    await seed(vault, '온라인', 4);
    const plan = await vault.request('budgetPlan', {}) as Plan;
    const spent = plan.rows.reduce((sum, row) => sum + row.amount, 0);
    // 남은 돈을 조용히 삼키지 않는다.
    expect(spent + plan.leftover).toBe(plan.total);
  });

  // 계약 §12.2 — 실험 슬라이더. 값을 넣어 보되 기준값은 건드리지 않는다.
  it('실험값을 넣으면 그 값으로 다시 나누고 결과가 달라진다', async () => {
    const vault = await openVault();
    const base = await vault.request('budgetPlan', {}) as Plan;
    expect(base.overridesApplied).toBe(false);

    const trial = await vault.request('budgetPlan', {
      overrides: { monthlyBudget: 1_000_000, exploreShare: 0.5 }
    }) as Plan;
    expect(trial.overridesApplied).toBe(true);
    expect(trial.total).toBe(1_000_000);
    expect(trial.exploreBudget).toBe(500_000);
    expect(trial.useBudget).toBe(500_000);
    // 같은 수치가 나오면 실험이 아무 일도 안 한 것이다.
    expect(trial.total).not.toBe(base.total);
    expect(trial.exploreBudget).not.toBe(base.exploreBudget);
    expect(trial.limits.monthlyBudget).toBe(1_000_000);
    expect(trial.limits.exploreShare).toBe(0.5);
    // 넣지 않은 칸은 기준값 그대로다.
    expect(trial.limits.moveRate).toBe(base.limits.moveRate);
  });

  it('실험값은 저장하지 않는다 — 기준값과 다음 계산이 그대로다', async () => {
    const vault = await openVault();
    const before = await vault.request('marketingLimits', {}) as Plan['limits'];
    await vault.request('budgetPlan', { overrides: { monthlyBudget: 9_000_000, exploreShare: 0.8, moveRate: 1 } });

    const after = await vault.request('marketingLimits', {}) as Plan['limits'];
    expect(after.monthlyBudget).toBe(before.monthlyBudget);
    expect(after.exploreShare).toBe(before.exploreShare);
    expect(after.moveRate).toBe(before.moveRate);

    // 실험 뒤 그냥 물으면 원래 배분으로 돌아온다.
    const plan = await vault.request('budgetPlan', {}) as Plan;
    expect(plan.overridesApplied).toBe(false);
    expect(plan.total).toBe(before.monthlyBudget);
    expect(plan.limits.exploreShare).toBe(before.exploreShare);
  });
});

// ── 상담 1건 가치가 없을 때(지금 사무소 상태) ──────────────────
// 평균 성공보수가 비어 있어도 배분은 균등(n빵)이 아니다.
describe('배분 통로 — 상담 가치가 없을 때', () => {
  it('문의가 들어온 매체가 한 번도 안 써 본 매체보다 더 받는다', async () => {
    const vault = await openVault();
    await seed(vault, '온라인', 4);
    const plan = await vault.request('budgetPlan', {}) as Plan;
    const online = plan.rows.find((row) => row.name === '온라인')!;
    const place = plan.rows.find((row) => row.name === '플레이스')!;
    expect(plan.consultValue).toBeNull();
    expect(online.amount).toBeGreaterThan(place.amount);
    // 후보 둘을 균등으로 나누면 절반이다. 문의가 들어온 쪽은 그보다 더 받는다.
    expect(online.amount).toBeGreaterThan(plan.total / 2);
    expect(online.why).toContain('비용 미입력');
  });

  it('비용을 적으면 문의당 비용으로 순위가 서고 활용으로 올라간다', async () => {
    const vault = await openVault();
    await seed(vault, '온라인', 4);
    const month = `${new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 7)}`;
    await vault.request('saveChannelCost', { body: { month, source: '온라인', amount: 120_000 } });
    const plan = await vault.request('budgetPlan', {}) as Plan;
    const online = plan.rows.find((row) => row.name === '온라인')!;
    expect(online.kind).toBe('활용');
    expect(online.basis).toBe('문의당비용');
    expect(plan.notes.join(' ')).toContain('가정: 평균 성공보수 없음 → 문의당 비용 기준');
  });

  // 배분 후보는 돈을 넣는 두 매체(온라인·플레이스)뿐이다. 지하철·홍보는 문의 유입 경로로만 남고,
  // 당근·밴드는 걷어냈다 — 이 이름으로 문의가 들어와 있어도 배분 표에 올라오지 않는다.
  it('후보는 온라인·플레이스뿐이고 지하철·홍보·기타 경로에 문의가 있어도 배분하지 않는다', async () => {
    const vault = await openVault();
    await seed(vault, '온라인', 4);
    await seed(vault, '지하철', 3);
    await seed(vault, '홍보', 3);
    await seed(vault, '기타', 2);
    const plan = await vault.request('budgetPlan', {}) as Plan;
    expect(plan.rows.map((row) => row.name).sort()).toEqual(['온라인', '플레이스']);
    expect(plan.leftover).toBe(0);
    expect(plan.rows.reduce((sum, row) => sum + row.amount, 0)).toBe(plan.total);
  });
});
