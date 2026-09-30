// GA4 — 서명과 파싱만 본다. 네트워크는 부르지 않는다(시험이 구글에 기대면 시험이 아니다).
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildJwt, buildReportData, Ga4ConfigError, isPaidMedium, normalizePropertyId, parseRunReport, parseServiceAccount } from '../src/main/ga4.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const account = {
  type: 'service_account', project_id: 'chiyu-test', client_email: 'reader@chiyu-test.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
};

const decodeSegment = (value: string) => JSON.parse(Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as Record<string, unknown>;

describe('GA4 JWT', () => {
  it('세 조각짜리 RS256 토큰이고 서명이 실제로 검증된다', () => {
    const token = buildJwt(account, 1_757_000_000);
    const parts = token.split('.');
    expect(parts).toHaveLength(3);
    // base64url 이라 +, /, = 이 들어가면 안 된다.
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(decodeSegment(parts[0]!)).toEqual({ alg: 'RS256', typ: 'JWT' });

    const verifier = createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    expect(verifier.verify(publicKey, Buffer.from(parts[2]!.replace(/-/g, '+').replace(/_/g, '/'), 'base64'))).toBe(true);
  });

  it('본문은 읽기 권한 하나 · 한 시간짜리다 — 시계를 받아 결정적으로 만든다', () => {
    const claims = decodeSegment(buildJwt(account, 1_757_000_000.9).split('.')[1]!);
    expect(claims.iss).toBe(account.client_email);
    expect(claims.scope).toBe('https://www.googleapis.com/auth/analytics.readonly');
    expect(claims.aud).toBe('https://oauth2.googleapis.com/token');
    expect(claims.iat).toBe(1_757_000_000);
    expect(claims.exp).toBe(1_757_003_600);
    // 같은 시계면 같은 토큰이다.
    expect(buildJwt(account, 1_757_000_000)).toBe(buildJwt(JSON.stringify(account), 1_757_000_000));
  });

  it('서명할 수 없는 JSON 은 저장 단계에서 막는다 — 빈 토큰을 만들지 않는다', () => {
    expect(() => buildJwt({ client_email: 'a@b.com' }, 1)).toThrow(Ga4ConfigError);
    expect(() => parseServiceAccount('{')).toThrow(/읽지 못했습니다/);
    expect(() => parseServiceAccount({ private_key: account.private_key })).toThrow(/client_email/);
    // 줄바꿈이 \n 문자로 들어온 키도 그대로 쓴다(붙여 넣기에서 흔하다).
    expect(parseServiceAccount({ client_email: 'a@b.com', private_key: account.private_key.replace(/\n/g, '\\n') }).private_key)
      .toBe(account.private_key.trim());
  });

  it('속성 ID 는 숫자만 — properties/ 접두사는 떼고, 아니면 거절한다', () => {
    expect(normalizePropertyId('properties/123456789')).toBe('123456789');
    expect(normalizePropertyId(' 123456789 ')).toBe('123456789');
    expect(() => normalizePropertyId('G-ABC123')).toThrow(Ga4ConfigError);
  });
});

describe('runReport 파싱', () => {
  const report = (rows: Array<{ d: string[]; m: string[] }>, thresholded = false) => ({
    rows: rows.map((row) => ({ dimensionValues: row.d.map((value) => ({ value })), metricValues: row.m.map((value) => ({ value })) })),
    rowCount: rows.length,
    metadata: { subjectToThresholding: thresholded }
  });

  it('차원은 문자열 · 지표는 숫자로 읽고, 임계 처리 여부를 놓치지 않는다', () => {
    const parsed = parseRunReport(report([{ d: ['naver', 'cpc'], m: ['10', '7'] }], true));
    expect(parsed.rows).toEqual([{ dimensions: ['naver', 'cpc'], metrics: [10, 7] }]);
    expect(parsed.thresholded).toBe(true);
    expect(parsed.rowCount).toBe(1);
    // 빈 응답·모양이 다른 응답도 던지지 않고 빈 표로 읽는다(화면이 사유를 따로 받는다).
    expect(parseRunReport(null).rows).toEqual([]);
    expect(parseRunReport({ rows: 'nope' }).rows).toEqual([]);
  });

  it('유료·무료를 medium 으로 가르고 날짜를 YYYY-MM-DD 로 편다', () => {
    expect(isPaidMedium('CPC')).toBe(true);
    expect(isPaidMedium('organic')).toBe(false);
    expect(isPaidMedium('(none)')).toBe(false);

    const data = buildReportData({
      channels: report([
        { d: ['naver', 'cpc', 'Paid Search'], m: ['100', '60', '5'] },
        { d: ['google', 'organic', 'Organic Search'], m: ['200', '150', '4'] }
      ]),
      landing: report([{ d: ['/산재'], m: ['150', '6'] }, { d: ['/'], m: ['150', '1'] }]),
      daily: report([
        { d: ['20260901', 'cpc'], m: ['40', '2'] },
        { d: ['20260901', 'organic'], m: ['60', '1'] },
        { d: ['20260902', '(none)'], m: ['30', '0'] }
      ]),
      conversionMetric: 'keyEvents'
    });
    // 세션이 많은 순으로 선다.
    expect(data.channels.map((row) => row.source)).toEqual(['google', 'naver']);
    expect(data.channels[1]!.cvr.rate).toBe(0.05);
    expect(data.channels[1]!.cvr.low).toBeGreaterThan(0);
    expect(data.totals).toEqual({ sessions: 300, engaged: 210, conversions: 9 });
    expect(data.daily).toEqual([
      { date: '2026-09-01', paid: 40, organic: 60, conversions: 3 },
      { date: '2026-09-02', paid: 0, organic: 30, conversions: 0 }
    ]);
    expect(data.landing[0]!.page).toBe('/산재');
    expect(data.landing).toHaveLength(2);
    expect(data.conversionMetric).toBe('keyEvents');
    expect(data.thresholded).toBe(false);
  });

  it('광고 검색어(utm_term)별 방문 — 「(not set)」은 빼고 방문 많은 순', () => {
    const data = buildReportData({
      channels: report([]), landing: report([]), daily: report([]), conversionMetric: 'keyEvents',
      terms: report([
        { d: ['(not set)', 'google', 'organic'], m: ['900', '500', '9'] },
        { d: ['폐암산재', 'naver', 'cpc'], m: ['12', '8', '2'] },
        { d: ['산재노무사', 'naver', 'cpc'], m: ['30', '20', '1'] }
      ])
    });
    expect(data.terms.map((row) => row.term)).toEqual(['산재노무사', '폐암산재']);
    expect(data.terms[1]).toMatchObject({ source: 'naver', medium: 'cpc', sessions: 12, engaged: 8, conversions: 2 });
    // 옛 캐시처럼 terms 가 없으면 빈 목록 — 지어내지 않는다.
    expect(buildReportData({ channels: report([]), landing: report([]), daily: report([]), conversionMetric: 'conversions' }).terms).toEqual([]);
  });

  it('랜딩은 상위 10개까지만 준다', () => {
    const rows = Array.from({ length: 14 }, (_, index) => ({ d: [`/p${index}`], m: [String(100 - index), '1'] }));
    const data = buildReportData({ channels: report([]), landing: report(rows), daily: report([]), conversionMetric: 'conversions' });
    expect(data.landing).toHaveLength(10);
    expect(data.landing[0]!.page).toBe('/p0');
    expect(data.totals).toEqual({ sessions: 0, engaged: 0, conversions: 0 });
  });
});
