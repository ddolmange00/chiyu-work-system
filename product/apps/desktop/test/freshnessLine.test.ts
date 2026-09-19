import { expect, it } from 'vitest';
import { freshnessLine } from '../src/renderer/marketingChannels.js';

// 계약 §10.2 의 네 문구. 화면이 없는 이름·시각을 지어내지 않는지도 함께 본다.
const at = (hour: number, minute: number) => new Date(2026, 8, 13, hour, minute).toISOString();

it('수집 중이면 무엇을 누가 언제부터 돌리는지 적는다', () => {
  expect(freshnessLine({
    running: ['kin3'], lock: { owner: '홍길동', since: at(7, 30), tasks: ['kin3'] },
    tasks: [{ key: 'kin3', name: '지식iN 3부류' }]
  })).toEqual({ tone: 'running', text: '수집 중 — 지식iN 3부류 (홍길동, 07:30~)' });
});

it('다른 사람이 끝냈으면 그 결과를 그대로 본다고 적는다', () => {
  expect(freshnessLine({ running: [], stale: [], last_run: { by: '김노무', finished_at: at(8, 10) } }))
    .toEqual({ tone: 'shared', text: '김노무 님이 08:10 에 최신화했습니다 — 그대로 봅니다.' });
});

it('열쇠가 없으면 자동 수집을 못 한다고 적고 설정으로 보낸다', () => {
  const line = freshnessLine({ running: [], stale: ['keywords'], credentials: { searchAds: false } });
  expect(line.tone).toBe('blocked');
  expect(line.settingsLink).toBe(true);
});

it('최신이면 자료 기준 시각과 «최신»을, 낡았으면 무엇이 낡았는지 적는다', () => {
  expect(freshnessLine({ running: [], stale: [], tasks: [{ key: 'perf', collected_at: at(7, 21) }] }))
    .toEqual({ tone: 'fresh', text: '자료 기준 9.13 07:21 · 최신' });
  expect(freshnessLine({ running: [], stale: ['kin3'], tasks: [{ key: 'kin3', name: '지식iN 3부류', collected_at: at(7, 21) }] }))
    .toEqual({ tone: 'stale', text: '자료 기준 9.13 07:21 · 최신화가 필요한 자료 1종 (지식iN 3부류)' });
});

it('시각이 없으면 지어내지 않고 «모름»이라 적는다', () => {
  expect(freshnessLine({ running: [], stale: [], tasks: [] })).toEqual({ tone: 'fresh', text: '자료 기준 모름 · 최신' });
});

// 계약 §15.5 — 서버가 새벽에 수집하는 사무소. 이 컴퓨터는 읽기만 하므로
// 「최신화가 필요합니다」가 아니라 서버가 언제 끝냈는지를 적고, 오늘 기록이 없으면 숨기지 않는다.
it('서버가 수집하면 서버가 언제 끝냈는지 적는다', () => {
  expect(freshnessLine({
    running: [], stale: [], today: true,
    collector: { mode: 'server', server_host: 'CHIYU-SERVER', is_collector: false, host: 'CHIYU-PC' },
    auto: { time: '06:00' },
    last_run: { by: '새벽 자동수집', finished_at: at(6, 12), host: 'CHIYU-SERVER' }
  })).toEqual({ tone: 'fresh', text: '서버 CHIYU-SERVER 가 06:12 수집 완료 · 다음 06:00' });
});

it('시각을 엔진이 주지 않으면 「다음」을 지어내지 않는다', () => {
  expect(freshnessLine({
    running: [], stale: [], today: true,
    collector: { mode: 'server', server_host: 'CHIYU-SERVER', is_collector: false },
    tasks: [{ key: 'perf', collected_at: at(6, 12) }]
  })).toEqual({ tone: 'fresh', text: '서버 CHIYU-SERVER 가 06:12 수집 완료' });
});

it('서버가 오늘 수집하지 않았으면 숨기지 않고 관리자를 부른다', () => {
  const line = freshnessLine({
    running: [], stale: ['kin3'], today: false,
    collector: { mode: 'server', server_host: 'CHIYU-SERVER', is_collector: false },
    last_run: { finished_at: at(6, 12) }
  });
  expect(line.tone).toBe('blocked');
  expect(line.text).toContain('서버 수집이 오늘 없음 — 관리자 확인');
  expect(line.text).toContain('마지막 수집 9.13 06:12');
});
