import { expect, it } from 'vitest';
import { trackedUrl } from '../src/renderer/marketingChannels.js';

// 계약 §14.2 — 화면이 광고에 실어 보내는 최종 주소. 금고의 `buildTrackedUrl` 과 같은 규칙이어야 한다.
// 규칙이 어긋나면 등록된 광고의 utm 이 화면이 보여 준 것과 달라진다(사무소는 그걸 볼 방법이 없다).

const base = { source: 'naver', medium: 'cpc', campaign: 'powerlink', termFromKeyword: true, content: '' };

it('utm 다섯 값을 정해진 차례로 잇고 검색어는 인코딩한다', () => {
  expect(trackedUrl({ ...base, landingUrl: 'https://chiyu.co.kr/산재' }, '어깨 산재'))
    .toBe('https://chiyu.co.kr/산재?utm_source=naver&utm_medium=cpc&utm_campaign=powerlink&utm_term=%EC%96%B4%EA%B9%A8%20%EC%82%B0%EC%9E%AC');
});

it('이미 쿼리가 있으면 물음표가 아니라 &로 잇는다', () => {
  expect(trackedUrl({ ...base, landingUrl: 'https://chiyu.co.kr/?page=2' }, '산재'))
    .toBe('https://chiyu.co.kr/?page=2&utm_source=naver&utm_medium=cpc&utm_campaign=powerlink&utm_term=%EC%82%B0%EC%9E%AC');
});

it('utm_content 는 값이 있을 때만 붙는다', () => {
  expect(trackedUrl({ ...base, landingUrl: 'https://chiyu.co.kr', content: '가을' }, '산재'))
    .toContain('&utm_content=%EA%B0%80%EC%9D%84');
  expect(trackedUrl({ ...base, landingUrl: 'https://chiyu.co.kr' }, '산재')).not.toContain('utm_content');
});

it('검색어를 붙이지 않기로 했으면 utm_term 이 빠진다', () => {
  expect(trackedUrl({ ...base, landingUrl: 'https://chiyu.co.kr', termFromKeyword: false }, '산재'))
    .toBe('https://chiyu.co.kr?utm_source=naver&utm_medium=cpc&utm_campaign=powerlink');
});

it('랜딩 URL 이 없거나 http(s) 로 시작하지 않으면 빈 문자열이다 — 엔진이 400 으로 거절하는 주소를 보내지 않는다', () => {
  expect(trackedUrl(null, '산재')).toBe('');
  expect(trackedUrl({ ...base, landingUrl: '' }, '산재')).toBe('');
  expect(trackedUrl({ ...base, landingUrl: 'chiyu.co.kr' }, '산재')).toBe('');
  expect(trackedUrl({ ...base, landingUrl: 'javascript:alert(1)' }, '산재')).toBe('');
});
