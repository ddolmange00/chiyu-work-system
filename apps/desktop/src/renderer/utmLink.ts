/**
 * 측정 링크(UTM) — 매체별 규칙과 값 검사.
 *
 * 출처: 마케팅 대시보드 인수인계 꾸러미 「이식 가이드 — UTM 링크 생성기」(2026-09-17 수령).
 * 화면·CSS 는 가져오지 않고 **알고리즘만** 옮겼다 — `clean()`·`normBase()`·`build()` 와 매체 프리셋 6종.
 *
 * 🔴 그쪽이 밟은 함정 넷을 그대로 막는다.
 *  ① 도착 주소에는 값 정리를 **하지 않는다**(`:`·`/` 가 지워져 `httpschiyusanjae.com` 이 된 사고).
 *  ② 매체 매크로(`{{keyword}}`)는 인코딩하지 않는다 — 당근이 못 읽는다.
 *  ③ utm_content 에 기기 이름을 쓰려면 광고그룹이 실제로 기기별로 나뉘어 있어야 한다(프리셋 주석 참조).
 *  ④ 검색어 칸을 매체 사정으로 없애지 않는다 — 왜 없는지를 화면에 적는다(`termWhy`).
 *
 * 🔴 대표님 2026-09-18 결정: **검색어는 매체별로 다르게 다룬다.** 우리 광고 키워드는 전부 한글이라
 *    인수인계본의 `clean()` 을 검색어에 씌우면 utm_term 이 통째로 사라진다. 그래서 `clean` 은
 *    source·medium·campaign·content 에만 쓰고, 검색어는 매체의 `termMode` 를 따른다.
 */

export type TermMode =
  /** 파워링크 — 우리 검색어(한글)를 그대로 넣고 인코딩만 한다. */
  | 'keyword'
  /** 당근 — 매체가 실제 검색어로 바꿔 주는 매크로를 넣는다. */
  | 'macro'
  /** 검색어로 노출되지 않는 매체 — 칸을 열지 않고 이유를 적는다. */
  | 'none';

export type UtmChannel = {
  id: string; name: string;
  source: string; medium: string; campaign: string; content: string;
  /** 「넣은 위치」 기본값 */ place: string;
  termMode: TermMode;
  /** termMode 가 'none' 일 때 왜 없는지 — 비우지 않는다(비면 사용자가 버그로 읽는다) */ termWhy?: string;
  /** termMode 가 'macro' 일 때 기본값과 설명 */ termDefault?: string; termNote?: string;
  /** utm_content 를 목록에서 고르는 매체인가(파워링크의 광고그룹) */ contentOptions?: string[];
  where: string; note: string;
  /** 측정에 한계가 있는 매체 — 안내를 경고색으로 */ danger?: boolean;
};

export const UTM_CHANNELS: UtmChannel[] = [
  { id: 'powerlink', name: '파워링크', source: 'naver', medium: 'cpc', campaign: 'powerlink', content: 'mobile_group',
    contentOptions: ['mobile_group', 'pc_group'], place: '소재 A 연결 URL', termMode: 'keyword',
    where: '넣는 곳 — 광고관리자 › 광고그룹 › 소재 › 연결 URL',
    note: '표시 URL 은 도메인만 두고 UTM 은 연결 URL 에만 넣습니다. 검수 통과 뒤 주소를 바꾸면 재검수 대상이라 처음 등록할 때 한 번에 넣습니다. 검색어는 직접 넣습니다 — 네이버 자동추적은 프리미엄 로그분석 가입자만 쓸 수 있고 우리 계정은 공통키가 비어 있습니다. 모바일/PC 값은 광고그룹을 기기별로 나눈 뒤에야 맞습니다(이름이 _MO 라는 것은 근거가 아닙니다).' },
  { id: 'daangn', name: '당근마켓', source: 'daangn', medium: 'cpc', campaign: 'daangn_search', content: 'guro_area',
    place: '키워드 대량관리 · 키워드URL', termMode: 'macro', termDefault: '{{keyword}}',
    termNote: '당근은 {{keyword}} 매크로를 지원합니다 — 그대로 두면 당근이 실제 검색어를 채웁니다. 특정 검색어만 따로 보려면 값을 직접 적습니다.',
    where: '넣는 곳 — 당근 광고관리자 › 랜딩 URL, 또는 키워드 대량관리의 「키워드URL」 열',
    note: '앱 안의 브라우저로 열려 유입 정보가 남지 않습니다. UTM 을 빼면 전부 「직접 유입」이 되어 측정이 불가능합니다.' },
  { id: 'band', name: '밴드', source: 'band', medium: 'feed', campaign: 'band', content: 'construction_a',
    place: '소재 1 랜딩 URL', termMode: 'none',
    termWhy: '밴드 광고는 검색어로 노출되지 않습니다 — 소재별로 utm_content 만 구분합니다.',
    where: '넣는 곳 — 밴드 광고관리자 › 소재 › 랜딩 URL(이미지별로 각각 지정 가능)',
    note: '이미지 슬라이드는 이미지마다 주소를 따로 넣을 수 있습니다. utm_content 를 _a, _b 로 반드시 다르게 적습니다.' },
  { id: 'powercontents', name: '파워컨텐츠', source: 'naver', medium: 'content', campaign: 'powercontents', content: 'hearing_post_01',
    place: '블로그 글 본문 링크', termMode: 'none', danger: true,
    termWhy: '블로그 글을 거쳐 들어오므로 검색어를 이 주소로 구분할 수 없습니다 — 글 단위(utm_content)로 봅니다.',
    where: '넣는 곳 — 블로그 글 본문에 넣는 홈페이지 링크',
    note: '랜딩이 블로그·카페·포스트여야 해서 홈페이지로 직접 보낼 수 없습니다. 「광고→블로그」는 네이버 화면에서, 「블로그→홈페이지」는 이 주소로 측정합니다. 글마다 utm_content 를 다르게 적고, 링크는 글 하나에 한 번만 넣습니다(반복 삽입은 검수 위반).' },
  { id: 'place', name: '플레이스', source: 'naver', medium: 'place', campaign: 'place', content: '',
    place: '스마트플레이스 › 홈페이지 주소', termMode: 'none', danger: true,
    termWhy: '스마트플레이스에 등록하는 주소는 하나뿐이어서 검색어를 구분할 수 없습니다.',
    where: '넣는 곳 — 스마트플레이스 › 내 업체 › 정보 수정 › 홈페이지 주소',
    note: '광고 클릭도 스마트플레이스 페이지로 연결되므로 광고와 무료 노출을 구분할 수 없습니다. 광고를 켠 기간과 끈 기간의 place 유입을 비교하는 방식으로만 봅니다.' },
  { id: 'offline', name: '오프라인 QR', source: 'banner', medium: 'offline', campaign: 'guro_banner', content: '',
    place: '현수막 QR', termMode: 'none', termWhy: '종이 매체에는 검색어가 없습니다.',
    where: '넣는 곳 — 현수막·지하철·리플렛 QR코드',
    note: 'source 를 banner / subway / leaflet 중 하나로 바꿔 씁니다. 종이 매체는 UTM 이 없으면 성과를 전혀 알 수 없습니다.' }
];

export const channelById = (id: string): UtmChannel => UTM_CHANNELS.find((channel) => channel.id === id) ?? UTM_CHANNELS[0]!;

/** 매체가 값을 채우는 매크로. 손대지 않고 그대로 통과시킨다. */
const MACRO = /^\{\{[A-Za-z_][A-Za-z0-9_]*\}\}$/;

/** utm 값 정리 — 소문자·밑줄·허용 문자만. **도착 주소와 검색어에는 쓰지 않는다.** */
export function cleanTag(value: string): string {
  const text = String(value ?? '').trim();
  if (MACRO.test(text)) return text;
  return text.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_.\-]/g, '');
}

/** 고치기 전에 무엇이 문제인지 알려 준다(고치는 것은 `cleanTag`). */
export function tagProblems(value: string): string[] {
  const text = String(value ?? '');
  if (!text || MACRO.test(text.trim())) return [];
  const out: string[] = [];
  if (/[가-힣ㄱ-ㅎㅏ-ㅣ]/.test(text)) out.push('한글은 보고서에서 깨져 보입니다');
  if (/[A-Z]/.test(text)) out.push('대문자는 다른 채널로 집계됩니다');
  if (/\s/.test(text)) out.push('띄어쓰기는 밑줄로 바꿉니다');
  return out;
}

/** 도착 주소 — 스킴만 붙이고 그대로 둔다(정리하지 않는다). */
export function normalizeBase(raw: string): string {
  const value = String(raw ?? '').trim().replace(/\s+/g, '');
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  if (/^https?:?\/?\/?$/i.test(value)) return 'https://';
  return `https://${value.replace(/^\/+/, '')}`;
}

export type UtmValues = { base: string; source: string; medium: string; campaign: string; content: string; term: string };

/** 매체가 정한 규칙대로 검색어 칸의 값을 정한다. */
export function termFor(channel: UtmChannel, keyword: string): string {
  if (channel.termMode === 'none') return '';
  if (channel.termMode === 'macro') return channel.termDefault ?? '{{keyword}}';
  return String(keyword ?? '').trim();
}

export function valuesFor(channel: UtmChannel, base: string, keyword: string): UtmValues {
  return { base, source: channel.source, medium: channel.medium, campaign: channel.campaign,
    content: channel.content, term: termFor(channel, keyword) };
}

export type BuiltUtm = { ok: true; url: string } | { ok: false; why: string };

/**
 * 완성 주소. 값 다섯을 정해진 차례로 잇는다.
 *
 * 🔴 조각(#)이 있으면 그 **앞**에 붙인다 — 뒤에 붙이면 브라우저가 쿼리로 읽지 않아 utm 이 조용히 사라진다.
 * 🔴 `{{매크로}}` 는 인코딩을 되돌린다 — `%7B%7B` 로 나가면 매체가 못 읽는다.
 */
export function buildUtmUrl(values: UtmValues): BuiltUtm {
  const base = normalizeBase(values.base);
  if (!base) return { ok: false, why: '도착 주소를 입력해 주십시오 (예: https://chiyusanjae.com/)' };
  if (!/^https?:\/\/[^/]/.test(base)) return { ok: false, why: '도착 주소는 https:// 뒤에 주소가 있어야 합니다' };
  // 차례는 금고(`buildTrackedUrl`)와 같다 — source·medium·campaign·term·content(계약 §14.2).
  // 인수인계본은 content 를 term 보다 앞에 두지만, 두 곳이 다른 문자열을 내면 사무소가 그 차이를 볼 방법이 없다.
  //
  // 🔴 여기서 값을 **정리하지 않는다.** 정리는 입력 칸에서 `cleanTag` 로 한다(원본도 그렇다).
  //    조립이 정리까지 하면 사무소가 설정에 적어 둔 한글 utm_content 가 말없이 사라진다.
  const pairs: Array<[string, string]> = [
    ['utm_source', String(values.source ?? '').trim()],
    ['utm_medium', String(values.medium ?? '').trim()],
    ['utm_campaign', String(values.campaign ?? '').trim()],
    ['utm_term', String(values.term ?? '').trim()],
    ['utm_content', String(values.content ?? '').trim()]
  ].filter((pair): pair is [string, string] => Boolean(pair[1]));
  if (!pairs.length) return { ok: true, url: base };
  const hash = base.indexOf('#');
  const head = hash >= 0 ? base.slice(0, hash) : base;
  const tail = hash >= 0 ? base.slice(hash) : '';
  const query = pairs
    .map(([key, value]) => `${key}=${MACRO.test(value) ? value : encodeURIComponent(value)}`)
    .join('&');
  const joiner = head.includes('?') ? (/[?&]$/.test(head) ? '' : '&') : '?';
  return { ok: true, url: `${head}${joiner}${query}${tail}` };
}
