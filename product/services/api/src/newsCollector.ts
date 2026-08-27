import { createHash } from 'node:crypto';

export type NewsWatch = { watchId: string; source: string; keyword: string };
export type CollectedNews = {
  externalKey: string; source: string; title: string; summary: string; keywords: string[];
  publishedAt: string; sourceUrl: string; sourceQuery: string; watchId: string;
};
export type NewsCollectionResult = { items: CollectedNews[]; errors: Array<{ watchId: string; query: string; message: string }> };

const stripTags = (value: string) => value.replace(/<[^>]*>/g, '').trim();
function decodeXml(value: string): string {
  let decoded = value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  for (let pass = 0; pass < 2; pass += 1) decoded = decoded
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  return decoded;
}

function pickTag(block: string, tag: string): string {
  const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`).exec(block);
  return match ? decodeXml(match[1] ?? '').trim() : '';
}

export function parseGoogleNewsRss(xml: string, watch: NewsWatch): CollectedNews[] {
  const items: CollectedNews[] = [];
  const matcher = /<item>([\s\S]*?)<\/item>/g;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(xml))) {
    const block = match[1] ?? '';
    const rawTitle = stripTags(pickTag(block, 'title'));
    const cut = rawTitle.lastIndexOf(' - ');
    const title = cut > 10 ? rawTitle.slice(0, cut).trim() : rawTitle;
    const source = stripTags(pickTag(block, 'source')) || (cut > 10 ? rawTitle.slice(cut + 3).trim() : watch.source);
    const sourceUrl = pickTag(block, 'link');
    const published = pickTag(block, 'pubDate');
    const publishedAt = Number.isNaN(Date.parse(published)) ? new Date().toISOString() : new Date(published).toISOString();
    if (!title || !sourceUrl) continue;
    const summary = stripTags(pickTag(block, 'description')).slice(0, 500) || `${[watch.source,watch.keyword].filter(Boolean).join(' · ')} 수집 조건에서 찾은 기사입니다.`;
    const externalKey = createHash('sha256').update(sourceUrl || `${source}|${title}|${publishedAt}`).digest('hex');
    items.push({ externalKey, source, title, summary, keywords: [watch.keyword], publishedAt, sourceUrl, sourceQuery: `${watch.source} ${watch.keyword}`.trim(), watchId: watch.watchId });
  }
  return items;
}

export async function collectNewsForWatches(
  watches: NewsWatch[],
  fetcher: typeof fetch = fetch,
  timeoutMs = 12_000
): Promise<NewsCollectionResult> {
  const errors: NewsCollectionResult['errors'] = [];
  const batches = await Promise.all(watches.map(async (watch) => {
    const query = `${watch.keyword} ${watch.source}`.trim();
    const url = new URL('https://news.google.com/rss/search');
    url.searchParams.set('q', query); url.searchParams.set('hl', 'ko'); url.searchParams.set('gl', 'KR'); url.searchParams.set('ceid', 'KR:ko');
    try {
      const response = await fetcher(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Chiyu archive news collector)' }, signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const parsed = parseGoogleNewsRss(await response.text(), watch);
      const expectedSource = watch.source.replace(/\s/g, '').toLowerCase();
      if(!expectedSource)return parsed.slice(0,20);
      const exactSource = parsed.filter((item) => {
        const actual = item.source.replace(/\s/g, '').toLowerCase();
        return actual.includes(expectedSource) || expectedSource.includes(actual);
      });
      return (exactSource.length ? exactSource : parsed).slice(0, 20);
    } catch (error) {
      errors.push({ watchId: watch.watchId, query, message: error instanceof Error ? error.message : String(error) });
      return [];
    }
  }));
  const unique = new Map<string, CollectedNews>();
  for (const item of batches.flat()) {
    const identity=[item.source.trim().toLocaleLowerCase('ko-KR'),item.title.replace(/\s+/g,' ').trim().toLocaleLowerCase('ko-KR'),item.publishedAt].join('\u0000');
    const existing=unique.get(identity);
    if(existing)existing.keywords=[...new Set([...existing.keywords,...item.keywords])];
    else unique.set(identity,item);
  }
  return { items: [...unique.values()].sort((a,b) => b.publishedAt.localeCompare(a.publishedAt)), errors };
}
