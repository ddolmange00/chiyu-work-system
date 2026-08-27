'use strict';
const assert = require('node:assert/strict');
const K = require('./keyword_engine.js');

const NOW = '2026-08-21T00:00:00.000Z';
const day = n => new Date(Date.parse(NOW) - n * 86400000).toISOString();
const news = [
  { title: '배달 기사 허리디스크 산재 승인', publishedAt: day(1), categories: ['근골격계'], sectors: ['물류·운수'] },
  { title: '배달 기사 허리디스크 산재 신청 증가', publishedAt: day(3), categories: ['근골격계'], sectors: ['물류·운수'] },
  { title: '조선소 소음성 난청 산재 판정', publishedAt: day(35), categories: ['소음성 난청'], sectors: ['조선'] },
  { title: '직업성 암 산재 인정', publishedAt: day(2), categories: ['직업성 암'], sectors: ['제조'] },
  { title: '직업성 암 업무상 질병', publishedAt: day(4), categories: ['직업성 암'], sectors: ['제조'] }
];
const customers = [
  { id: 'C1', occupation: '배달 기사' }, { id: 'C2', occupation: '배달 기사' },
  { id: 'C3', occupation: '조선소' }, { id: 'C4', occupation: '배달 기사' }
];
const cases = [
  { customerId: 'C1', diseaseGroup: '근골격계', sourceDetail: '배달기사 허리디스크 산재', retainedAt: '2026-08-01' },
  { customerId: 'C2', diseaseGroup: '근골격계', sourceDetail: '배달기사 허리디스크 산재' },
  { customerId: 'C3', diseaseGroup: '근골격계', sourceDetail: '' },
  { customerId: 'C4', diseaseGroup: '소음성 난청', sourceDetail: '' }
];
const keywordMetrics = [
  { 키워드: '배달 기사 허리디스크 산재', 월검색_순위값: 120, 월검색_표시: '120', 경쟁정도: '낮음', 노출광고수: 1.2 },
  { 키워드: '소음성 난청 산재', 월검색_순위값: 5000, 월검색_표시: '5000', 경쟁정도: '높음', 노출광고수: 8.0 },
  { 키워드: '직업성 암 산재', 월검색_순위값: 70, 월검색_표시: '70', 경쟁정도: '낮음', 노출광고수: 0.8 }
];

assert.equal(K.VERSION, '2.0.0');
assert.equal(K.normalizeTerm(' 배달-기사 산재 '), '배달기사산재');
assert.equal(K.wilsonLower(0, 0), 0);
assert.ok(K.wilsonLower(5, 5) < 1, '소표본 5/5를 전환율 100%로 확정하지 않아야 한다');
assert.ok(K.wilsonLower(8, 10) > K.wilsonLower(1, 2), '더 많은 근거의 높은 전환을 우선해야 한다');

const phrases = K.extractNewsPhrases(news, { now: NOW, minHotDocuments: 2 });
assert.ok(phrases.some(x => K.normalizeTerm(x.term).includes('허리디스크')), '최근 반복된 도메인 표현을 급상승 후보로 잡아야 한다');
assert.ok(!phrases.some(x => K.normalizeTerm(x.term).includes('소음성난청')), '오래된 단건 표현은 급상승으로 잡지 않아야 한다');

const rows = K.buildKeywordIdeas({ newsItems: news, cases, customers, keywordMetrics, suggestions: null, content: [], now: NOW });
const niche = rows.find(x => K.normalizeTerm(x.term) === '배달기사허리디스크산재');
assert.ok(niche, '검색광고 연관키워드를 후보군에 포함해야 한다');
assert.equal(niche.volumeLabel, '120');
assert.equal(niche.caseCount, 2);
assert.equal(niche.retainedCount, 1);
const saturated = rows.find(x => K.normalizeTerm(x.term) === '소음성난청산재');
assert.ok(saturated && niche.components.competition > saturated.components.competition,
  '낮은 경쟁과 낮은 광고 깊이는 고경쟁 후보보다 큰 기회 신호여야 한다');
const lowVolume = rows.find(x => K.normalizeTerm(x.term) === '직업성암산재');
assert.ok(lowVolume, '수집기와 같은 직업성 암 분류명을 지원해야 한다');
assert.equal(lowVolume.segment, '틈새 기회', '검색량이 작아도 저경쟁 후보는 틈새 경로에서 평가해야 한다');
const pair = rows.find(x => K.normalizeTerm(x.term) === '배달기사근골격계산재');
assert.equal(pair.caseCount, 2, '상병×직종 후보는 둘 중 하나가 아니라 실제 조합이 같은 사건만 세어야 한다');

const harvested = K.harvestSuggestions({ terms: {
  '산재': { 연관: ['배달기사 산재', '산재'] },
  '산재 신청': { 연관: ['배달기사 산재'] }
} }, 10);
assert.deepEqual(harvested[0], ['배달기사 산재', 2]);

const seeds = K.selectAdSeeds(rows, 5);
assert.ok(seeds.length <= 5 && new Set(seeds.map(K.normalizeTerm)).size === seeds.length);

console.log(`keyword_engine ${K.VERSION}: ${rows.length} candidates, ${phrases.length} hot phrases — PASS`);
