// 2단계 완료 조건을 실제 요청으로 확인한다.
//   ① 등록 안 된 기기가 거부된다
//   ② 사무실 밖에서는 실명이 보이지 않는다 (VPN·사무실 안에서만 열린다)
//   ③ 퇴사 처리하면 그 사람의 계정과 모든 기기가 즉시 막힌다
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildApp } from '../../services/api/src/app.js';
import { pool } from '../../services/api/src/db.js';

const app = buildApp();
const owner = { 'x-device-token': 'chiyu-demo-owner-device-2026' };
const staff = { 'x-device-token': 'chiyu-demo-staff-device-2026' };

beforeAll(async () => { await app.ready(); });
afterAll(async () => { await app.close(); await pool.end(); });

it('① 등록되지 않은 기기·짧은 토큰·빈 토큰을 모두 막는다', async () => {
  for (const token of ['unregistered-device-token-2026', 'short', '']) {
    const response = await app.inject({ method: 'GET', url: '/v1/session', headers: { 'x-device-token': token } });
    expect(response.statusCode).toBe(401);
  }
  // 헤더 자체가 없는 경우도 통과시키면 안 된다.
  expect((await app.inject({ method: 'GET', url: '/v1/session' })).statusCode).toBe(401);
});

it('② 접속 위치를 사무실·VPN·바깥으로 가른다', async () => {
  const zoneOf = async (address: string) =>
    (await app.inject({ method: 'GET', url: '/v1/session', headers: owner, remoteAddress: address })).json().device.networkZone;
  expect(await zoneOf('192.168.0.50')).toBe('office');
  expect(await zoneOf('10.8.0.7')).toBe('vpn');
  expect(await zoneOf('203.0.113.8')).toBe('external');
});

it('② 사무실 밖에서는 실명과 연락처가 가려진다', async () => {
  const inside = (await app.inject({ method: 'GET', url: '/v1/inquiries', headers: owner, remoteAddress: '192.168.0.50' })).json().items[0];
  const outside = (await app.inject({ method: 'GET', url: '/v1/inquiries', headers: owner, remoteAddress: '203.0.113.8' })).json().items[0];
  expect(inside.pii_masked).toBeFalsy();
  expect(outside.pii_masked).toBe(true);
  expect(outside.consultation_note).toBeNull();
});

it('③ 퇴사 처리하면 계정과 그 사람의 모든 기기가 한 번에 막힌다', async () => {
  const before = await app.inject({ method: 'GET', url: '/v1/session', headers: staff });
  expect(before.statusCode).toBe(200);
  const actorId = before.json().actor.id;
  // 되돌릴 때 쓰려고 기기별 원래 상태를 적어 둔다. 뭉뚱그려 active 로 돌리면
  // 승인 대기 기기까지 열려 다른 검사가 엉뚱하게 실패한다.
  const original = (await pool.query('select device_id,status from device where actor_id=$1', [actorId])).rows;
  expect(original.length).toBeGreaterThan(1);

  const result = await app.inject({
    method: 'POST', url: `/v1/actors/${actorId}/deactivate`, headers: owner,
    payload: { reason: '퇴사 처리 검증' }
  });
  expect(result.statusCode).toBe(200);
  expect(result.json().revoked_devices.length).toBeGreaterThan(0);

  // 막힌 뒤에는 같은 기기로 아무것도 할 수 없어야 한다.
  const after = await app.inject({ method: 'GET', url: '/v1/session', headers: staff });
  expect(after.statusCode).toBe(403);
  expect((await app.inject({ method: 'GET', url: '/v1/cases', headers: staff })).statusCode).toBe(403);

  // 검사 뒤에는 되돌려 다른 테스트에 영향을 주지 않는다.
  await pool.query('update actor set active=true where actor_id=$1', [actorId]);
  for (const row of original) await pool.query('update device set status=$2 where device_id=$1', [row.device_id, row.status]);
  expect((await app.inject({ method: 'GET', url: '/v1/session', headers: staff })).statusCode).toBe(200);
});

it('③ 본인 계정과 마지막 운영자는 막을 수 없다', async () => {
  const me = (await app.inject({ method: 'GET', url: '/v1/session', headers: owner })).json().actor.id;
  const self = await app.inject({
    method: 'POST', url: `/v1/actors/${me}/deactivate`, headers: owner, payload: { reason: '본인 차단 시도' }
  });
  expect(self.statusCode).toBe(409);
});

it('③ 직원은 퇴사 처리를 할 수 없다', async () => {
  const target = (await app.inject({ method: 'GET', url: '/v1/session', headers: owner })).json().actor.id;
  const response = await app.inject({
    method: 'POST', url: `/v1/actors/${target}/deactivate`, headers: staff, payload: { reason: '권한 없는 시도' }
  });
  expect(response.statusCode).toBe(403);
});
