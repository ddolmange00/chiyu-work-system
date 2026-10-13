import { expect, it } from 'vitest';
import {
  buildUtmUrl, channelById, cleanTag, normalizeBase, tagProblems, termFor, UTM_CHANNELS, valuesFor
} from '../src/renderer/utmLink.js';

// 인수인계 꾸러미(2026-09-17)의 알고리즘을 옮긴 것. 그쪽이 밟은 함정 넷과
// 대표님 2026-09-18 결정(검색어는 매체별로)이 지켜지는지를 본다.

const base = 'https://chiyusanjae.com/';

it('도착 주소는 정리하지 않고 스킴만 붙인다 — 콜론·빗금이 지워지면 안 된다', () => {
  expect(normalizeBase('chiyusanjae.com')).toBe('https://chiyusanjae.com');
  expect(normalizeBase(' https://chiyusanjae.com/산재 ')).toBe('https://chiyusanjae.com/산재');
  expect(normalizeBase('//chiyusanjae.com')).toBe('https://chiyusanjae.com');
  expect(normalizeBase('')).toBe('');
  // 값 정리 함수를 도착 주소에 씌우면 이렇게 된다(그쪽이 실제로 밟은 사고) — 우리는 쓰지 않는다.
  expect(cleanTag('https://chiyusanjae.com')).toBe('httpschiyusanjae.com');
});

it('utm 값은 소문자·밑줄로 정리하고 무엇이 문제였는지 알려 준다', () => {
  expect(cleanTag(' Powerlink Group ')).toBe('powerlink_group');
  expect(cleanTag('어깨_산재')).toBe('_');
  expect(tagProblems('어깨 산재')).toEqual(['한글은 보고서에서 깨져 보입니다', '띄어쓰기는 밑줄로 바꿉니다']);
  expect(tagProblems('')).toEqual([]);
});

it('매체 매크로는 정리도 경고도 하지 않는다', () => {
  expect(cleanTag('{{keyword}}')).toBe('{{keyword}}');
  expect(tagProblems('{{keyword}}')).toEqual([]);
});

it('검색어는 매체별로 다르게 정한다 (대표님 2026-09-18 결정)', () => {
  expect(termFor(channelById('powerlink'), '어깨 회전근개 산재')).toBe('어깨 회전근개 산재');
  expect(termFor(channelById('powercontents'), '어깨 회전근개 산재')).toBe('');
  expect(termFor({ ...channelById('powerlink'), termMode: 'macro', termDefault: '{{keyword}}' }, '어깨 회전근개 산재')).toBe('{{keyword}}');
});

it('한글 검색어가 utm_term 에 살아 있고 인코딩된다 — 우리 키워드는 전부 한글이다', () => {
  const built = buildUtmUrl(valuesFor(channelById('powerlink'), base, '어깨 회전근개 산재'));
  expect(built.ok && built.url).toContain('utm_term=%EC%96%B4%EA%B9%A8%20%ED%9A%8C%EC%A0%84%EA%B7%BC%EA%B0%9C%20%EC%82%B0%EC%9E%AC');
  expect(built.ok && built.url.startsWith('https://chiyusanjae.com/?utm_source=naver&utm_medium=cpc&utm_campaign=powerlink')).toBe(true);
});

it('매체 매크로는 %7B%7B 로 나가지 않는다 — 나가면 매체가 못 읽는다', () => {
  const macro = { ...channelById('powerlink'), termMode: 'macro' as const, termDefault: '{{keyword}}' };
  const built = buildUtmUrl(valuesFor(macro, base, '어깨 산재'));
  expect(built.ok && built.url).toContain('utm_term={{keyword}}');
  expect(built.ok && built.url).not.toContain('%7B%7B');
});

it('검색어를 쓰지 않는 매체는 utm_term 이 빠지고, 왜 없는지가 프리셋에 적혀 있다', () => {
  for (const id of ['powercontents', 'place', 'offline']) {
    const channel = channelById(id);
    const built = buildUtmUrl(valuesFor(channel, base, '어깨 산재'));
    expect(built.ok && built.url).not.toContain('utm_term');
    expect(channel.termWhy && channel.termWhy.length > 10).toBe(true);
  }
});

it('이미 쿼리가 있으면 &로 잇고, 조각(#)이 있으면 그 앞에 붙인다', () => {
  const withQuery = buildUtmUrl({ ...valuesFor(channelById('powercontents'), 'https://chiyusanjae.com/?page=2', ''), content: 'a' });
  expect(withQuery.ok && withQuery.url).toBe('https://chiyusanjae.com/?page=2&utm_source=naver&utm_medium=content&utm_campaign=powercontents&utm_content=a');
  const withHash = buildUtmUrl({ ...valuesFor(channelById('powercontents'), 'https://chiyusanjae.com/글#본문', ''), content: 'a' });
  expect(withHash.ok && withHash.url.endsWith('#본문')).toBe(true);
  expect(withHash.ok && withHash.url).toContain('?utm_source=naver');
});

it('도착 주소가 없거나 도메인이 없으면 주소를 내지 않고 사유를 낸다', () => {
  const empty = buildUtmUrl(valuesFor(channelById('powerlink'), '', '산재'));
  expect(empty.ok).toBe(false);
  expect(!empty.ok && empty.why).toContain('도착 주소');
  const scheme = buildUtmUrl(valuesFor(channelById('powerlink'), 'https://', '산재'));
  expect(scheme.ok).toBe(false);
});

it('걷어낸 매체(당근·밴드)의 id 가 남아 있어도 첫 매체로 받아 죽지 않는다', () => {
  expect(UTM_CHANNELS.map((channel) => channel.id)).toEqual(['powerlink', 'powercontents', 'place', 'offline']);
  expect(channelById('daangn').id).toBe('powerlink');
  expect(channelById('band').id).toBe('powerlink');
  expect(channelById('').id).toBe('powerlink');
});

it('매체 넷이 서로 다른 값을 내고 넣을 자리를 적어 둔다', () => {
  expect(UTM_CHANNELS).toHaveLength(4);
  const urls = UTM_CHANNELS.map((channel) => {
    const built = buildUtmUrl(valuesFor(channel, base, '산재'));
    expect(channel.where.length > 5 && channel.note.length > 20 && channel.place.length > 2).toBe(true);
    return built.ok ? built.url : '';
  });
  expect(new Set(urls).size).toBe(4);
});
