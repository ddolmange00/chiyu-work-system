import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * 새벽 초안 — 오늘 답할 지식iN 질문의 답변 초안을 미리 만들어 둔다(계약 §15.4).
 *
 * 🔴 이 파일은 **대표님 Claude 구독**을 쓴다. 그래서 세 가지를 문서가 아니라 코드가 막는다.
 *    ① 하루 상한 — 설정 `conf.drafts` 개를 넘겨 만들지 않는다(만든 수는 그날 폴더의 파일 수로 센다,
 *       앱을 껐다 켜도 같은 값이 나온다).
 *    ② 단일 실행 — 도는 중이면 같은 약속을 돌려준다. 10분 타이머와 「초안 지금 만들기」가 겹쳐도 한 번만 돈다.
 *    ③ 수집 주체만 — 이 컴퓨터가 수집 주체가 아니면(서버가 수집) 아무것도 만들지 않는다.
 *
 * 계산(프롬프트 조립·저장 경로·상태 판정)은 전부 아래 순수 함수에 있다. 바깥과 닿는 것(엔진 조회·
 * Claude 호출·파일 쓰기)은 `createNightlyDrafts` 가 받는 인자다 — 검증에서 실제 Claude 를 부르지 않는다.
 */

export const DRAFT_FOLDER = '지식iN_초안';
export const BRIEFING_FOLDER = '브리핑';
export const DEFAULT_DRAFT_LIMIT = 10;
export const MAX_DRAFT_LIMIT = 30;
/** 확인 주기 — 엔진 준비 뒤 한 번 돌고 그다음은 이 간격으로 오늘 몫이 남았는지만 본다(계약 §15.4). */
export const CHECK_INTERVAL_MS = 10 * 60 * 1000;
/** 상태를 묻는 화면이 엔진을 매번 두드리지 않도록 이 시간 안에는 방금 센 값을 그대로 준다. */
const SURVEY_TTL_MS = 60_000;

export type KinQueueRow = {
  docId?: string; url?: string; title?: string; keyword?: string;
  answers?: number | null; age_hours?: number | null; adopted?: boolean | null;
  body?: string; length?: number | null; score?: number | null;
  draft?: { path?: string; at?: string } | null;
  done?: { at?: string; by?: string } | null;
};
export type KinQueuePayload = {
  source?: unknown; collected_at?: string; today?: boolean;
  summary?: { total?: number; few?: number; fresh48h?: number; drafted?: number; done_today?: number };
  rows?: KinQueueRow[]; error?: string;
};
/** 엔진 `GET /api/console/schedule`(계약 §15.2). */
export type SchedulePayload = {
  conf?: { enabled?: boolean; time?: string; collector?: string; server_host?: string; drafts?: number };
  host?: string; is_collector?: boolean;
};
/** `freshness` 에서 이 컴퓨터가 수집 주체인지만 본다(계약 §15.2). */
export type CollectorPayload = { collector?: { mode?: string; server_host?: string; is_collector?: boolean; host?: string } };

export type NightlyDraftsStatus = {
  date: string; running: boolean; generated: number; pending: number; limit: number;
  error?: string; briefing?: string;
};

// ── 순수 계산 ──────────────────────────────────────────────────

/** 날짜 도장 — 폴더 이름이자 상태의 `date`. 사무소가 보는 달력(현지 시각) 기준이다. */
export function dayStamp(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function hourStamp(now: Date): string {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

/**
 * 하루 상한. 설정에 없으면 기본 10, 0~30 밖은 자른다.
 * 🔴 숫자가 아니면 기본값으로 **올리지 않는다** — 설정을 못 읽은 것과 0 을 적어 둔 것은 다르다.
 */
export function draftLimit(conf: SchedulePayload['conf'] | undefined): number {
  const raw = conf?.drafts as unknown;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_DRAFT_LIMIT;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_DRAFT_LIMIT;
  return Math.max(0, Math.min(MAX_DRAFT_LIMIT, Math.floor(parsed)));
}

/**
 * 질문 번호를 파일 이름으로 쓴다. 엔진이 준 값이어도 경로로 새지 않게 여기서 자른다
 * (`..`·슬래시가 섞이면 아카이브 밖에 파일을 쓰게 된다). 쓸 수 없으면 빈 문자열.
 */
export function safeDocId(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const safe = text.replace(/[^0-9A-Za-z_-]/g, '_').replace(/^_+/, '').slice(0, 80);
  return /[0-9A-Za-z]/.test(safe) ? safe : '';
}

export function draftDir(archive: string, date: string): string {
  return path.join(archive, DRAFT_FOLDER, date);
}
export function draftPath(archive: string, date: string, docId: string): string {
  return path.join(draftDir(archive, date), `${docId}.md`);
}
export function briefingPath(archive: string, date: string): string {
  return path.join(archive, BRIEFING_FOLDER, `${date}.md`);
}

const DRAFT_RULES = [
  '작업 폴더의 「마케팅_플레이북.md」 §11 의 「지식iN」 절과 §13 「쓰지 않는 표현」을 먼저 읽고 그대로 지킵니다.',
  '지식파트너 약관이 홍보성 글과 반복 게시를 금지합니다 — 본문은 정보만 쓰고, 사무소 이름은 맨 끝 서명 한 줄에만 둡니다.',
  '근거가 되는 고시·법조·판례 번호를 본문 안에 적습니다. 확인하지 못한 번호는 적지 않습니다.',
  '500~900자로 씁니다. 승인율·성공률·100%·최고·무료 같은 표현은 쓰지 않습니다.',
  '개별 사건의 승인 가능성을 예측하거나 확률로 말하지 않습니다.',
  '답변 본문만 냅니다 — 머리말·설명·마크다운 제목을 붙이지 않습니다.'
];

/** 질문 한 건의 프롬프트. 본문이 길면 잘라 보낸다(프롬프트가 길수록 매 호출의 값이 커진다). */
export function draftPrompt(row: KinQueueRow): string {
  const title = String(row.title ?? '').trim();
  const body = String(row.body ?? '').trim();
  const answers = row.answers;
  return [
    '다음 지식iN 질문에 올릴 답변 초안을 써 주십시오.',
    '',
    `질문 제목: ${title || '(제목을 읽지 못했습니다)'}`,
    `질문 주소: ${String(row.url ?? '').trim() || '(주소 없음)'}`,
    `관련 검색어: ${String(row.keyword ?? '').trim() || '(연결된 검색어 없음)'}`,
    `수집 시점 답변 수: ${answers === null || answers === undefined ? '모름' : `${answers}개`}`,
    '',
    '질문 본문:',
    body ? body.slice(0, 1_200) : '(본문을 읽지 못했습니다 — 제목으로만 쓰고, 본문을 확인해야 답할 수 있는 부분은 그렇게 적으십시오.)',
    '',
    '지킬 것:',
    ...DRAFT_RULES.map((rule) => `- ${rule}`)
  ].join('\n');
}

/**
 * 저장할 초안 한 장. 머리에 무엇을 보고 만든 것인지와 **앱이 만들었다는 사실**을 적는다 —
 * 사람이 쓴 답변과 섞이면 검토 없이 올라간다.
 */
export function draftDocument(row: KinQueueRow, madeAt: Date, answer: string): string {
  const answers = row.answers;
  return [
    `# ${String(row.title ?? '').trim() || '제목을 읽지 못한 질문'}`,
    '',
    `- 질문 주소: ${String(row.url ?? '').trim() || '(주소 없음)'}`,
    `- 검색어: ${String(row.keyword ?? '').trim() || '(연결된 검색어 없음)'}`,
    `- 만든 시각: ${dayStamp(madeAt)} ${hourStamp(madeAt)}`,
    `- 답변 수(수집 시점): ${answers === null || answers === undefined ? '모름' : `${answers}개`}`,
    '- 만든 것: 치유 업무 시스템이 새벽에 만든 **초안**입니다. 올리기 전에 노무사가 검토해 주십시오.',
    '',
    '---',
    '',
    answer.trim(),
    ''
  ].join('\n');
}

/**
 * 프롬프트에 붙일 JSON 을 줄인다. 엔진 응답을 통째로 붙이면 목록 하나가 수백 줄이라
 * 6줄 브리핑에 쓸 값보다 옮기는 값이 커진다. 목록은 위에서 `max` 개만 남기고 줄인 사실을 적는다.
 */
export function capArrays<T>(value: T, max = 8, depth = 0): T {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const kept = value.slice(0, max).map((item) => capArrays(item, max, depth + 1));
    return (value.length > max ? [...kept, `… 이 목록은 ${value.length}건 중 위 ${max}건만 첨부했습니다`] : kept) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = capArrays(item, max, depth + 1);
  return out as T;
}

/** 오늘 브리핑 한 장의 프롬프트. 엔진이 낸 추천·알림·실행 제안만 근거로 쓴다. */
export function briefingPrompt(payload: { recommendations?: unknown; alerts?: unknown; actions?: unknown }, now: Date): string {
  return [
    `오늘(${dayStamp(now)}) 아침 브리핑을 **6줄 이내**로 써 주십시오.`,
    '아래 JSON 은 오늘 엔진이 낸 목적별 추천·알림·실행 제안입니다. 이 안에 있는 값만 쓰고, 없는 숫자는 지어내지 마십시오.',
    '한 줄에 하나씩 「무엇을 · 왜(숫자) · 다음 행동」 순으로 적습니다. 머리말·맺음말·마크다운 제목은 붙이지 마십시오.',
    '근거가 비어 있으면 「오늘은 엔진이 낸 근거가 없습니다」 한 줄만 적습니다.',
    '',
    '```json',
    JSON.stringify(capArrays(payload), null, 1),
    '```'
  ].join('\n');
}

/** 브리핑 파일 한 장. 6줄 요약과 언제 것인지를 함께 둔다. */
export function briefingDocument(text: string, madeAt: Date): string {
  return [
    `# ${dayStamp(madeAt)} 오늘 브리핑`,
    '',
    `- 만든 시각: ${dayStamp(madeAt)} ${hourStamp(madeAt)}`,
    '- 만든 것: 치유 업무 시스템이 오늘 수집한 추천·알림·실행 제안을 읽고 만든 요약입니다.',
    '',
    '---',
    '',
    text.trim(),
    ''
  ].join('\n');
}

/** 아직 초안이 없고 답변도 끝나지 않은 질문. 남은 몫만큼만 자른다. */
export function pendingRows(rows: KinQueueRow[] | undefined, limit: number, generated: number): KinQueueRow[] {
  const room = Math.max(0, limit - generated);
  if (!room) return [];
  return (rows ?? [])
    .filter((row) => !row.draft?.path && !row.done?.at && safeDocId(row.docId))
    .slice(0, room);
}

/**
 * 초안을 만들 수 있는 상태인가. 못 만들면 **왜 못 만드는지**를 한국어 한 줄로 돌려준다.
 * 빈 문자열이면 만들 수 있다 — 화면은 이 문장을 그대로 적는다(빈칸을 남기지 않는다).
 */
export function draftBlock(input: {
  queueToday?: boolean | undefined; waiting: number; limit: number | null; generated: number;
  isCollector: boolean | null; serverHost?: string | undefined; loggedIn?: boolean | null | undefined;
}): string {
  // `limit` 가 null 이면 설정을 **못 읽은** 것이다 — 0 으로 적어 두신 것과 섞지 않는다.
  if (input.limit === null) return '엔진에서 새벽 자동수집 설정을 읽지 못해 초안을 만들지 않았습니다.';
  if (input.limit <= 0) return '설정의 「초안 개수」가 0 이라 새벽 초안을 만들지 않습니다.';
  if (input.isCollector === null) return '엔진이 수집 주체를 알려 주지 않아 초안을 만들지 않았습니다.';
  if (input.isCollector === false) {
    return `수집 주체가 서버(${input.serverHost?.trim() || '다른 컴퓨터'})라 이 컴퓨터는 초안을 만들지 않습니다.`;
  }
  if (input.queueToday !== true) return '오늘 수집한 답변 대기열이 아직 없습니다. 새벽 수집이 끝나면 초안을 만듭니다.';
  if (input.generated >= input.limit) return `오늘 몫 ${input.limit}건을 이미 만들었습니다.`;
  if (input.waiting <= 0) return '초안이 없는 질문이 대기열에 남아 있지 않습니다.';
  if (input.loggedIn === false) return 'Claude Code 에 로그인되어 있지 않아 초안을 만들지 못합니다. 「치유 마케팅 에이전트」 화면에서 로그인해 주십시오.';
  return '';
}

// ── 실행 ───────────────────────────────────────────────────────

export type ConsoleAnswer<T> = { ok: boolean; data?: T; error?: string };
export type NightlyDeps = {
  /** 지금 아카이브 폴더. 사무소가 공유 폴더로 옮기면 이 값도 따라간다. */
  archivePath: () => string;
  read: <T>(name: string, query?: Record<string, string | number>) => Promise<ConsoleAnswer<T>>;
  write: (name: string, body: Record<string, unknown>) => Promise<ConsoleAnswer<unknown>>;
  ask: (prompt: string, options: { cwd: string }) => Promise<{ ok: boolean; text?: string; error?: string; blocked?: string[] }>;
  claudeStatus: () => Promise<{ installed: boolean; loggedIn: boolean }>;
  /** AI 작업 폴더(플레이북·지표·MCP 설정)를 세워 두고 그 경로를 준다. */
  prepareWorkspace: () => Promise<{ path: string }>;
  now?: () => Date;
};

type Survey = {
  /** `null` = 엔진에서 설정을 못 읽었다(0 과 다르다). */
  date: string; limit: number | null; isCollector: boolean | null; serverHost: string;
  queue: KinQueuePayload | null; generated: number; waiting: KinQueueRow[]; error: string;
};

export function createNightlyDrafts(deps: NightlyDeps) {
  const now = () => deps.now?.() ?? new Date();
  let running: Promise<NightlyDraftsStatus> | null = null;
  let last: NightlyDraftsStatus | null = null;
  let surveyedAt = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  /** 그날 폴더의 파일 수 = 오늘 만든 초안 수. 앱을 다시 켜도 같은 값이라 상한이 흔들리지 않는다. */
  const countDrafts = async (date: string): Promise<number> => {
    try {
      const names = await readdir(draftDir(deps.archivePath(), date));
      return names.filter((name) => name.endsWith('.md')).length;
    } catch { return 0; }
  };

  const survey = async (): Promise<Survey> => {
    const date = dayStamp(now());
    const reasons: string[] = [];
    const schedule = await deps.read<SchedulePayload>('schedule');
    if (!schedule.ok) reasons.push(schedule.error ?? '엔진에서 새벽 자동수집 설정을 읽지 못했습니다.');
    const conf = schedule.data?.conf;
    const limit = schedule.ok ? draftLimit(conf) : null;
    const fresh = await deps.read<CollectorPayload>('freshness');
    if (!fresh.ok) reasons.push(fresh.error ?? '엔진에서 수집 상태를 읽지 못했습니다.');
    const collector = fresh.data?.collector;
    const isCollector = typeof collector?.is_collector === 'boolean' ? collector.is_collector
      : typeof schedule.data?.is_collector === 'boolean' ? schedule.data.is_collector : null;
    const serverHost = String(collector?.server_host ?? conf?.server_host ?? '').trim();
    const queueRead = await deps.read<KinQueuePayload>('kin-queue', { limit: 30 });
    if (!queueRead.ok) reasons.push(queueRead.error ?? '엔진에서 지식iN 답변 대기열을 읽지 못했습니다.');
    const queue = queueRead.data ?? null;
    const generated = await countDrafts(date);
    return {
      date, limit, isCollector, serverHost, queue, generated,
      waiting: pendingRows(queue?.rows, limit ?? 0, generated),
      error: [...new Set(reasons)].join(' · ')
    };
  };

  const statusFrom = (found: Survey, isRunning: boolean, extra?: string): NightlyDraftsStatus => {
    const briefing = briefingPath(deps.archivePath(), found.date);
    const message = [found.error, extra].filter(Boolean).join(' · ');
    return {
      date: found.date, running: isRunning, generated: found.generated,
      pending: found.waiting.length, limit: found.limit ?? 0,
      ...(message ? { error: message } : {}),
      ...(existsSync(briefing) ? { briefing } : {})
    };
  };

  /** 브리핑 한 장. 실패해도 초안은 남는다 — 여기서 던지지 않고 사유만 돌려준다. */
  const makeBriefing = async (date: string, cwd: string): Promise<string> => {
    const target = briefingPath(deps.archivePath(), date);
    if (existsSync(target)) return '';
    const [recommendations, alerts, actions] = await Promise.all([
      deps.read<unknown>('recommendations'), deps.read<unknown>('alerts'), deps.read<unknown>('actions')
    ]);
    if (!recommendations.ok && !alerts.ok && !actions.ok) {
      return recommendations.error ?? '브리핑에 쓸 오늘 자료를 엔진에서 읽지 못했습니다.';
    }
    const answer = await deps.ask(briefingPrompt({
      recommendations: recommendations.data ?? null, alerts: alerts.data ?? null, actions: actions.data ?? null
    }, now()), { cwd });
    if (!answer.ok || !answer.text?.trim()) {
      return answer.blocked?.length
        ? `브리핑을 보내기 전에 걸렀습니다(${answer.blocked.join('·')}).`
        : answer.error ?? '브리핑을 받지 못했습니다.';
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, briefingDocument(answer.text, now()), 'utf8');
    return '';
  };

  const runOnce = async (): Promise<NightlyDraftsStatus> => {
    let found = await survey();
    let block = draftBlock({
      queueToday: found.queue?.today, waiting: found.waiting.length, limit: found.limit,
      generated: found.generated, isCollector: found.isCollector, serverHost: found.serverHost
    });
    // 로그인 확인은 실제로 만들 것이 있을 때만 한다(`claude auth status` 는 프로세스를 띄운다).
    let loggedIn: boolean | null = null;
    if (!block) {
      const claude = await deps.claudeStatus().catch(() => ({ installed: false, loggedIn: false }));
      loggedIn = claude.loggedIn;
      block = draftBlock({
        queueToday: found.queue?.today, waiting: found.waiting.length, limit: found.limit,
        generated: found.generated, isCollector: found.isCollector, serverHost: found.serverHost, loggedIn
      });
    }
    if (block) return statusFrom(found, false, block);

    const workspace = await deps.prepareWorkspace();
    const notes: string[] = [];
    for (const row of found.waiting) {
      if (found.limit !== null && found.generated >= found.limit) break;
      const docId = safeDocId(row.docId);
      if (!docId) continue;
      const answer = await deps.ask(draftPrompt(row), { cwd: workspace.path });
      if (!answer.ok || !answer.text?.trim()) {
        notes.push(answer.blocked?.length
          ? `「${String(row.title ?? docId).slice(0, 20)}」은 보내기 전에 걸렀습니다(${answer.blocked.join('·')}).`
          : `「${String(row.title ?? docId).slice(0, 20)}」 초안을 받지 못했습니다 — ${answer.error ?? '사유 없음'}`);
        continue;
      }
      const target = draftPath(deps.archivePath(), found.date, docId);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, draftDocument(row, now(), answer.text), 'utf8');
      found = { ...found, generated: found.generated + 1 };
      const marked = await deps.write('kin-queue/draft', { docId: row.docId, path: target });
      if (!marked.ok) notes.push(`초안은 만들었으나 대기열에 적지 못했습니다 — ${marked.error ?? '사유 없음'}`);
    }
    // 초안이 끝나면 브리핑 한 번. 이미 오늘 것이 있으면 다시 만들지 않는다.
    const briefingNote = await makeBriefing(found.date, workspace.path).catch((error: unknown) => (error as Error).message);
    if (briefingNote) notes.push(briefingNote);
    found = { ...found, waiting: pendingRows(found.queue?.rows, found.limit ?? 0, found.generated) };
    return statusFrom(found, false, notes.join(' · '));
  };

  /** 🔴 단일 실행 — 도는 중이면 새로 시작하지 않고 도는 약속을 그대로 돌려준다. */
  const run = (): Promise<NightlyDraftsStatus> => {
    if (running) return running;
    running = runOnce()
      .catch((error: unknown) => {
        const date = dayStamp(now());
        return { date, running: false, generated: 0, pending: 0, limit: 0, error: (error as Error).message };
      })
      .then((result) => { last = result; surveyedAt = Date.now(); running = null; return result; });
    return running;
  };

  /** 오늘 만든 초안 한 장을 찾는다 — 오늘 것이 없으면 최근 날짜 폴더에서 찾는다(어제 만든 것도 열린다). */
  const findDraft = async (docIdRaw: unknown): Promise<string> => {
    const docId = safeDocId(docIdRaw);
    if (!docId) return '';
    const archive = deps.archivePath();
    const today = draftPath(archive, dayStamp(now()), docId);
    if (existsSync(today)) return today;
    let days: string[] = [];
    try { days = (await readdir(path.join(archive, DRAFT_FOLDER), { withFileTypes: true })).filter((item) => item.isDirectory()).map((item) => item.name); }
    catch { return ''; }
    for (const date of days.sort().reverse()) {
      const candidate = draftPath(archive, date, docId);
      if (existsSync(candidate)) return candidate;
    }
    return '';
  };

  return {
    /** 화면이 묻는 상태. 방금 센 값이 있으면 그대로 주고, 낡았으면 다시 센다(Claude 는 부르지 않는다). */
    async status(): Promise<NightlyDraftsStatus> {
      if (running) return { ...(last ?? { date: dayStamp(now()), generated: 0, pending: 0, limit: 0 }), running: true };
      if (last && Date.now() - surveyedAt < SURVEY_TTL_MS) return last;
      const found = await survey();
      const block = draftBlock({
        queueToday: found.queue?.today, waiting: found.waiting.length, limit: found.limit,
        generated: found.generated, isCollector: found.isCollector, serverHost: found.serverHost
      });
      last = statusFrom(found, false, block);
      surveyedAt = Date.now();
      return last;
    },
    run,
    async readDraft(docId: unknown): Promise<{ ok: boolean; text?: string; path?: string; error?: string }> {
      const target = await findDraft(docId);
      if (!target) return { ok: false, error: '이 질문의 초안 파일을 찾지 못했습니다.' };
      try { return { ok: true, text: await readFile(target, 'utf8'), path: target }; }
      catch (error) { return { ok: false, path: target, error: (error as Error).message }; }
    },
    findDraft,
    async readBriefing(): Promise<{ ok: boolean; text?: string; date: string; path?: string; error?: string }> {
      const date = dayStamp(now());
      const target = briefingPath(deps.archivePath(), date);
      try { return { ok: true, text: await readFile(target, 'utf8'), date, path: target }; }
      catch { return { ok: false, date, error: '오늘 브리핑이 아직 없습니다.' }; }
    },
    /** 엔진이 준비된 뒤 한 번 돌고, 그다음은 10분마다 오늘 몫이 남았는지만 본다. */
    start(): void {
      if (timer) return;
      void run();
      timer = setInterval(() => { void run(); }, CHECK_INTERVAL_MS);
    },
    stop(): void {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    }
  };
}

export type NightlyDrafts = ReturnType<typeof createNightlyDrafts>;
