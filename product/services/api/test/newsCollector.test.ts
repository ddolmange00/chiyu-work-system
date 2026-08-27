import { expect, it } from 'vitest';
import { collectNewsForWatches, parseGoogleNewsRss } from '../src/newsCollector.js';

const watch = { watchId: 'watch-1', source: '테스트신문', keyword: '산업재해' };
const rss = `<?xml version="1.0"?><rss><channel><item>
  <title><![CDATA[산재 인정 기준이 달라진다 - 테스트신문]]></title>
  <link>https://news.google.com/rss/articles/example</link>
  <pubDate>Thu, 20 Aug 2026 09:00:00 GMT</pubDate>
  <description><![CDATA[<b>산업재해</b>&amp;nbsp; 인정 기준을 설명합니다.]]></description>
  <source>테스트신문</source>
</item></channel></rss>`;

it('RSS 기사를 저장 계약에 맞게 정규화한다', () => {
  const [item] = parseGoogleNewsRss(rss, watch);
  expect(item).toMatchObject({ source: '테스트신문', title: '산재 인정 기준이 달라진다', keywords: ['산업재해'], sourceQuery: '테스트신문 산업재해' });
  expect(item?.summary).not.toContain('<b>');
  expect(item?.summary).not.toContain('&nbsp;');
  expect(item?.publishedAt).toBe('2026-08-20T09:00:00.000Z');
});

it('조건별 오류는 다른 조건의 수집 결과를 버리지 않는다', async () => {
  const fetcher = async (url: URL | RequestInfo) => {
    if (String(url).includes(encodeURIComponent('실패'))) throw new Error('network down');
    return new Response(rss, { status: 200 });
  };
  const result = await collectNewsForWatches([watch, { watchId: 'watch-2', source: '실패', keyword: '산재' }], fetcher as typeof fetch);
  expect(result.items).toHaveLength(1);
  expect(result.errors).toEqual([{ watchId: 'watch-2', query: '산재 실패', message: 'network down' }]);
});

it('뉴스사를 비운 기본 조건은 전체 뉴스에서 키워드만 검색한다', async () => {
  let requested='';
  const fetcher=async(url:URL|RequestInfo)=>{requested=String(url);return new Response(rss,{status:200})};
  const result=await collectNewsForWatches([{watchId:'watch-all',source:'',keyword:'산업재해'}],fetcher as typeof fetch);
  expect(new URL(requested).searchParams.get('q')).toBe('산업재해');
  expect(result.items).toHaveLength(1);
  expect(result.items[0]?.sourceQuery).toBe('산업재해');
});

it('같은 기사의 Google 뉴스 주소가 달라도 한 건으로 합친다',async()=>{
  let request=0;
  const fetcher=async()=>new Response(rss.replace('/example',`/example-${++request}`),{status:200});
  const result=await collectNewsForWatches([
    watch,
    {watchId:'watch-2',source:'테스트신문',keyword:'직업병'}
  ],fetcher as typeof fetch);
  expect(result.items).toHaveLength(1);
  expect(result.items[0]?.keywords).toEqual(['산업재해','직업병']);
});
