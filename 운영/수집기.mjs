/**
 * 치유 대시보드 — 외부 자료 수집기
 *
 * 왜 따로 있나
 *   브라우저는 다른 사이트의 데이터를 직접 받아올 수 없다(CORS). 네이버 검색광고 API는
 *   공식적으로 "브라우저에서 직접 호출 불가, 서버를 통해 접근"을 안내하고 있고,
 *   구글 뉴스 RSS·공공데이터포털도 브라우저 직접 호출이 막힌다.
 *   그래서 수집은 이 스크립트가 맡고, 대시보드는 결과 파일만 읽는다.
 *   나중에 exe(데스크톱 앱)로 묶으면 이 코드가 앱 안으로 들어가 버튼 하나로 돌아간다.
 *
 * 실행
 *   node 수집기.mjs              모든 항목 수집
 *   node 수집기.mjs news         뉴스만
 *   node 수집기.mjs spots        현수막 게시대만
 *   node 수집기.mjs ads          네이버 검색광고(키 필요)
 *   node 수집기.mjs precedents   공개 판례(법제처 재결·산재판례 + 공단 질병판정·심사·법원 목록)
 *   node 수집기.mjs jilbyung     질병판정서 웹 목록만
 *   node 수집기.mjs simsa        심사결정서 웹 목록만
 *   node 수집기.mjs sanjaecase   산재(법원)판례 웹 목록만
 *   node 수집기.mjs reasons      질병판정서 주문·신청·의학·인정사실·판단 원문 + lesson 학습셋
 *   node 수집기.mjs lessons      공개 판례를 lesson v1 JSONL로 정제(네트워크 없음)
 *
 * 설치할 것 없음 — Node 18 이상이면 바로 돈다.
 * 결과는 운영/data/ 아래 JSON 으로 떨어지고, 대시보드 설정 화면에서 가져오면 된다.
 */

import { writeFile, mkdir, readFile, open } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const ChiyuV1 = require('./chiyu_v1.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'data');
const CONF = path.join(HERE, '수집기_설정.json');

const log = (...a) => console.log(...a);
const warn = (...a) => console.log('  ⚠', ...a);

/* ------------------------------------------------------------------ */
/* 설정                                                                 */
/* ------------------------------------------------------------------ */
const DEFAULT_CONF = {
  뉴스검색어: [
    '산업재해', '산재 승인', '중대재해', '직업병 산재',
    '근로복지공단 산재', '소음성 난청 산재', '근골격계 산재', '과로사 산재 인정'
  ],
  뉴스_검색어당_건수: 20,
  뉴스_지역스윕: true,          // 시·도 이름을 붙여 한 번 더 돌아 구역 신호를 모은다
  네이버검색광고: { API_KEY: '', SECRET_KEY: '', CUSTOMER_ID: '', 조회키워드: ['산재', '산재전문노무사', '소음성난청'] },
  법령정보: { OC: 'test' }   // open.law.go.kr 에서 받은 OC 로 바꾸면 됨. test 는 공개 샘플키
};

async function loadConf() {
  if (!existsSync(CONF)) {
    await writeFile(CONF, JSON.stringify(DEFAULT_CONF, null, 2), 'utf8');
    log(`설정 파일을 만들었습니다: ${CONF}`);
    return DEFAULT_CONF;
  }
  try {
    return { ...DEFAULT_CONF, ...JSON.parse(await readFile(CONF, 'utf8')) };
  } catch {
    warn('설정 파일을 읽지 못해 기본값으로 진행합니다.');
    return DEFAULT_CONF;
  }
}

async function save(name, data) {
  if (!existsSync(OUT)) await mkdir(OUT, { recursive: true });
  const file = path.join(OUT, name);
  await writeFile(file, JSON.stringify(data, null, 1), 'utf8');
  log(`  → ${path.relative(HERE, file)} 저장`);
}

async function get(url, opts = {}) {
  const r = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (chiyu-dashboard collector)', ...(opts.headers || {}) },
    ...opts
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
}

/* ------------------------------------------------------------------ */
/* 1. 뉴스 — 구글 뉴스 RSS (인증키 불필요)                                */
/* ------------------------------------------------------------------ */
const stripTags = s => String(s || '').replace(/<[^>]*>/g, '').trim();
const unesc = s => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

function parseRSS(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml))) {
    const b = m[1];
    const pick = tag => {
      const r = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`).exec(b);
      return r ? unesc(r[1]).trim() : '';
    };
    items.push({
      title: stripTags(pick('title')),
      link: pick('link'),
      pubDate: pick('pubDate'),
      source: stripTags(pick('source')),
      summary: stripTags(pick('description')).slice(0, 300)
    });
  }
  return items;
}

/* 뉴스 자동 분류 — 사무소가 실제로 다루는 상병군 기준으로 미리 나눠 둔다.
   기사 제목에 어떤 말이 있으면 어느 분류인지를 표로 고정해, 나중에 사람이 고칠 수 있게 한다. */
const CATEGORIES = [
  { key: '근골격계', words: ['근골격', '디스크', '회전근개', '어깨', '허리', '무릎', '손목', '척추', '요추', '경추', '터널증후군'] },
  { key: '소음성 난청', words: ['난청', '소음성'] },
  { key: '뇌·심혈관', words: ['과로사', '뇌출혈', '뇌경색', '뇌졸중', '심근경색', '심장마비', '과로', '뇌심혈관'] },
  { key: '직업성 암', words: ['백혈병', '폐암', '중피종', '직업성 암', '발암'] },
  { key: '진폐·폐질환', words: ['진폐', '석면', '규폐', '폐질환', '천식'] },
  { key: '정신질병', words: ['우울', '자살', '정신질환', '적응장애', '외상후', '괴롭힘', '스트레스'] },
  { key: '사고성 재해', words: ['추락', '떨어져', '떨어짐', '끼임', '협착', '깔림', '붕괴', '무너', '폭발', '화재', '감전', '질식', '매몰', '절단', '충돌', '전도'] },
  { key: '출퇴근재해', words: ['출퇴근'] },
  { key: '중대재해', words: ['중대재해', '사망사고', '숨져', '사망자', '목숨'] },
  { key: '제도·판례', words: ['개정', '법안', '판결', '판례', '대법원', '행정소송', '심사청구', '재심사', '헌법재판'] },
  { key: '보상·급여', words: ['휴업급여', '장해급여', '유족급여', '요양급여', '평균임금', '보상금', '산재보험료'] }
];
const REGIONS = ['서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종', '경기', '강원', '충북', '충남',
  '전북', '전남', '경북', '경남', '제주', '수원', '성남', '용인', '고양', '창원', '천안', '청주', '전주', '포항', '거제', '평택', '화성', '김해'];
/* 주제어만으로 모으면 기사에 지역이 거의 안 붙는다(154건 중 지역 태그가 붙은 것이 30건).
   시·도 이름을 붙여 한 바퀴 더 돌면 "어디서 났는지" 가 적힌 기사가 들어오고,
   그 제목 안에 시·군·구까지 적히는 경우가 많아 구역 신호의 표본이 는다. */
const SIDO_SWEEP = ['서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종',
  '경기', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주'];
const SECTORS = [
  { key: '건설', words: ['건설', '공사', '현장', '아파트', '토목', '철거'] },
  { key: '제조', words: ['공장', '제조', '금속', '기계', '화학', '주물'] },
  { key: '조선', words: ['조선', '선박', '도크'] },
  { key: '물류·운수', words: ['물류', '택배', '배달', '라이더', '화물', '창고', '지게차'] },
  { key: '보건·요양', words: ['요양', '간병', '병원', '간호', '돌봄'] },
  { key: '급식·청소', words: ['급식', '조리', '청소', '환경미화'] },
  { key: '공공·철도', words: ['철도', '지하철', '공사현장', '지자체', '공단'] }
];

function classifyNews(title) {
  const t = String(title || '');
  const cats = CATEGORIES.filter(c => c.words.some(w => t.includes(w))).map(c => c.key);
  const regions = REGIONS.filter(r => t.includes(r));
  const sectors = SECTORS.filter(s => s.words.some(w => t.includes(w))).map(s => s.key);
  return { categories: cats, regions, sectors };
}

async function collectNews(conf) {
  log('\n[뉴스] 구글 뉴스 RSS 수집');
  const t0 = Date.now();
  const seen = new Set();
  const all = [];
  const runLog = [];   // 무엇을 어디서 몇 건 가져왔는지 — 대시보드에서 그대로 보여준다

  const queries = [...conf.뉴스검색어];
  if (conf.뉴스_지역스윕 !== false) SIDO_SWEEP.forEach(s => queries.push(`산업재해 ${s}`));
  log(`  검색어 ${queries.length}개 (주제 ${conf.뉴스검색어.length} + 지역 ${queries.length - conf.뉴스검색어.length})`);

  for (const q of queries) {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=ko&gl=KR&ceid=KR:ko`;
    const step = { keyword: q, source: 'news.google.com/rss', at: new Date().toISOString() };
    const s0 = Date.now();
    try {
      const xml = await (await get(url)).text();
      const items = parseRSS(xml).slice(0, conf.뉴스_검색어당_건수);
      let added = 0, dup = 0;
      for (const it of items) {
        const key = it.title.replace(/\s/g, '');
        if (!key) continue;
        if (seen.has(key)) { dup++; continue; }
        seen.add(key);
        // 구글 뉴스 제목은 "본문 - 언론사" 형태
        const cut = it.title.lastIndexOf(' - ');
        const clean = cut > 10 ? it.title.slice(0, cut) : it.title;
        const tag = classifyNews(clean + ' ' + (it.summary || ''));
        all.push({
          id: 'N-' + Math.random().toString(36).slice(2, 10).toUpperCase(),
          title: clean,
          press: it.source || (cut > 10 ? it.title.slice(cut + 3) : ''),
          link: it.link,
          publishedAt: it.pubDate ? new Date(it.pubDate).toISOString() : '',
          keyword: q,
          categories: tag.categories,
          regions: tag.regions,
          sectors: tag.sectors
        });
        added++;
      }
      Object.assign(step, { ok: true, fetched: items.length, added, duplicated: dup, ms: Date.now() - s0 });
      log(`  ${q} — 받음 ${items.length} / 새로 ${added} / 중복 ${dup} (${Date.now() - s0}ms)`);
    } catch (e) {
      Object.assign(step, { ok: false, error: e.message, fetched: 0, added: 0, duplicated: 0, ms: Date.now() - s0 });
      warn(`${q} 실패: ${e.message}`);
    }
    runLog.push(step);
    await new Promise(r => setTimeout(r, 400)); // 예의상 간격
  }

  all.sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''));
  const tally = (key) => {
    const m = {};
    all.forEach(n => (n[key] || []).forEach(v => { m[v] = (m[v] || 0) + 1; }));
    return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
  };
  const presses = {};
  all.forEach(n => { if (n.press) presses[n.press] = (presses[n.press] || 0) + 1; });
  const uncategorized = all.filter(n => !n.categories.length).length;

  await save('news.json', {
    collectedAt: new Date().toISOString(),
    count: all.length,
    elapsedMs: Date.now() - t0,
    run: runLog,
    byKeyword: Object.fromEntries(runLog.map(s => [s.keyword, s.added])),
    byPress: Object.fromEntries(Object.entries(presses).sort((a, b) => b[1] - a[1]).slice(0, 20)),
    byCategory: tally('categories'),
    byRegion: tally('regions'),
    bySector: tally('sectors'),
    uncategorized,
    categoryList: CATEGORIES.map(c => c.key),
    items: all
  });
  const bc = tally('categories'), br = tally('regions');
  log(`  분류 — ${Object.entries(bc).slice(0, 5).map(([k, v]) => `${k} ${v}`).join(' · ')}${uncategorized ? ` · 미분류 ${uncategorized}` : ''}`);
  log(`  지역 — ${Object.entries(br).slice(0, 6).map(([k, v]) => `${k} ${v}`).join(' · ') || '없음'}`);
  log(`[뉴스] 중복 제거 후 ${all.length}건 · ${((Date.now() - t0) / 1000).toFixed(1)}초`);
  return all.length;
}

/* ------------------------------------------------------------------ */
/* 2. 현수막 게시대 — 전국 표준데이터                                     */
/* ------------------------------------------------------------------ */
/* 표준데이터는 파일데이터(atchFileId)와 배포 경로가 다르다.
   포털 화면이 쓰는 두 단계를 그대로 밟는다 — 인증키가 필요 없다.
     ① columList.json  : 컬럼 목록·전체 건수·테이블명
     ② standard.json   : ①의 값을 그대로 넘겨 실제 행을 받는다 */
const STD_PK = '15129434';                       // 전국현수막게시대시설표준데이터
async function fetchStdData(pk) {
  const ref = {
    'User-Agent': 'Mozilla/5.0 (chiyu-dashboard collector)',
    Referer: `https://www.data.go.kr/data/${pk}/standard.do`,
    'X-Requested-With': 'XMLHttpRequest'
  };
  const meta = await (await get(`https://www.data.go.kr/download/columList.json?pk=${pk}&ext=CSV`, { headers: ref })).json();
  const cols = meta?.tableVO?.colNmList || [];
  if (!cols.length) throw new Error('컬럼 목록을 받지 못함');
  const total = Number(meta.totalCount) || 0;
  const perPage = 10000, pages = Math.max(1, Math.ceil(total / perPage));
  const rows = [];
  for (let page = 1; page <= pages; page++) {
    const p = new URLSearchParams();
    p.set('publicDataPk', pk);
    cols.forEach(c => p.append('colNmList', c));
    p.set('totalCount', String(total));
    p.set('svcTableNm', meta.tableVO.svcTableNm);
    p.set('perPage', String(perPage));
    p.set('page', String(page));
    const j = await (await get(`https://www.data.go.kr/download/standard.json?${p}`, { headers: ref })).json();
    const arr = Array.isArray(j) ? j : (j.data || j.records || []);
    rows.push(...arr);
  }
  return { rows, total, columns: meta.columList?.map(c => c.columNm) || [] };
}

async function collectSpots(conf) {
  log('\n[게시대] 전국현수막게시대 표준데이터');
  const t0 = Date.now();
  try {
    const { rows, total } = await fetchStdData(STD_PK);
    /* 쓰는 칸만 남긴다. 8천 건을 통째로 들고 있으면 대시보드 저장소가 금방 찬다. */
    const num = v => { const n = Number(String(v ?? '').replace(/[^\d.-]/g, '')); return Number.isFinite(n) ? n : null; };
    const asOfOf = r => {
      const k = Object.keys(r || {}).find(x => /기준|CRTR|STD_DT|DATA_STD|DATA_CRTR/i.test(x));
      const v = k ? r[k] : '';
      const s = String(v || '').trim();
      const m = s.match(/(\d{4})[.\-/]?(\d{2})[.\-/]?(\d{2})/);
      return m ? `${m[1]}-${m[2]}-${m[3]}` : s;
    };
    const items = rows.map(r => ({
      name: [r.BBS_PSTN_NM, r.BBS_NM].filter(Boolean).join(' ') || r.BBS_NM || '(이름 없음)',
      sido: r.CTPV_NM || '', sigungu: r.SGG_NM || '',
      addr: r.LCTN_ROAD_NM || r.LCTN_LOTNO_ADDR || '',
      lat: num(r.LAT), lng: num(r.LOT),
      price: num(r.PSTG_AMT), faces: num(r.BBS_CNT),
      usage: r.USG_SE_NM || '', inst: r.MNG_INST_NM || '', tel: r.MNG_INST_TELNO || '',
      dataAsOf: asOfOf(r)
    })).filter(s => s.sigungu || s.addr);

    const bySigungu = {};
    items.forEach(s => { const k = `${s.sido} ${s.sigungu}`.trim(); if (k) bySigungu[k] = (bySigungu[k] || 0) + 1; });
    const 상업용 = items.filter(s => /상업|일반/.test(s.usage)).length;

    const asOfs = items.map(s => s.dataAsOf).filter(Boolean).sort();
    await save('spots.json', {
      collectedAt: new Date().toISOString(),
      source: `https://www.data.go.kr/data/${STD_PK}/standard.do`,
      count: items.length, 공표건수: total,
      좌표있음: items.filter(s => s.lat && s.lng).length,
      상업용, bySigungu, items,
      dataAsOf: asOfs.length ? asOfs[asOfs.length - 1] : ''
    });
    log(`[게시대] ${items.length}건 · 좌표 ${items.filter(s => s.lat && s.lng).length}건 · ${((Date.now() - t0) / 1000).toFixed(1)}초`);
    log(`  많은 곳: ${Object.entries(bySigungu).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
    return items.length;
  } catch (e) {
    warn(`수집 실패 (${e.message})`);
    log(`  https://www.data.go.kr/data/${STD_PK}/standard.do 에서 CSV를 받아`);
    log('  대시보드 → 광고 배치 지도 → CSV 가져오기 로 넣어도 됩니다.');
    return 0;
  }
}

/* ------------------------------------------------------------------ */
/* 3. 네이버 검색광고 — 키가 있을 때만                                    */
/* ------------------------------------------------------------------ */
function naverSign(ts, method, uri, secret) {
  return createHmac('sha256', secret).update(`${ts}.${method}.${uri}`).digest('base64');
}
async function naverGet(uri, query, cfg) {
  const ts = Date.now().toString();
  const qs = query ? '?' + new URLSearchParams(query) : '';
  const r = await fetch(`https://api.searchad.naver.com${uri}${qs}`, {
    headers: {
      'X-Timestamp': ts,
      'X-API-KEY': cfg.API_KEY,
      'X-Customer': String(cfg.CUSTOMER_ID),
      'X-Signature': naverSign(ts, 'GET', uri, cfg.SECRET_KEY) // 서명에는 쿼리스트링을 넣지 않는다
    }
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

async function collectAds(conf) {
  /* 키는 대시보드 설정에서 넘어온 값(환경변수)을 먼저 쓴다 —
     사장님이 JSON 파일을 직접 열지 않아도 되게 하려는 것이다. 파일 값은 그 다음. */
  const env = process.env;
  const cfg = {
    ...(conf.네이버검색광고 || {}),
    ...(env.NAVER_AD_API_KEY ? { API_KEY: env.NAVER_AD_API_KEY } : {}),
    ...(env.NAVER_AD_SECRET ? { SECRET_KEY: env.NAVER_AD_SECRET } : {}),
    ...(env.NAVER_AD_CUSTOMER ? { CUSTOMER_ID: env.NAVER_AD_CUSTOMER } : {})
  };
  const dynamicHints = String(env.NAVER_AD_HINTS || '').split(',')
    .map(v => v.trim().slice(0, 50)).filter(Boolean).slice(0, 5);
  log('\n[검색광고] 네이버 검색광고 API');
  if (!cfg.API_KEY || !cfg.SECRET_KEY || !cfg.CUSTOMER_ID) {
    warn('키가 없어 건너뜁니다.');
    log('  대시보드 → 설정·내보내기 → "네이버 검색광고 키" 에 넣으면 바로 씁니다.');
    log('  키는 네이버 광고주센터 → 도구 → API 사용 관리 에서 발급합니다.');
    return 0;
  }
  const out = { collectedAt: new Date().toISOString(), run: [] };
  const step = (name, fn) => fn().then(
    v => { out.run.push({ name, ok: true }); return v; },
    e => { out.run.push({ name, ok: false, error: e.message }); warn(`${name} 실패: ${e.message}`); return null; });

  const n = v => {
    if (v == null) return null;
    const s = String(v).replace(/[^\d.]/g, '');   // "< 10" 같은 값이 온다
    return s === '' ? 0 : Number(s);
  };
  /* 검색량의 "<10"은 10이 아니라 0~9의 구간 검열값이다. */
  const queryCount = v => {
    if (v == null || String(v).trim() === '') return { lower: null, upper: null, label: '미확인', estimated: true };
    if (String(v).includes('<')) return { lower: 0, upper: 9, label: '<10', estimated: true };
    const value = n(v);
    return { lower: value, upper: value, label: String(value), estimated: false };
  };

  const campaigns = await step('캠페인 목록', () => naverGet('/ncc/campaigns', null, cfg));
  if (campaigns) {
    out.campaigns = campaigns.map(c => ({
      id: c.nccCampaignId, name: c.name, type: c.campaignTp,
      dailyBudget: c.dailyBudget, status: c.status, enabled: !!c.userLock === false
    }));
    log(`  캠페인 ${out.campaigns.length}개`);
  }

  /* 캠페인 성과 — 지난 30일 노출·클릭·비용 */
  if (out.campaigns?.length) {
    const until = new Date(); const since = new Date(Date.now() - 30 * 864e5);
    const iso = d => d.toISOString().slice(0, 10);
    const stats = await step('캠페인 성과', () => naverGet('/stats', {
      ids: out.campaigns.map(c => c.id).join(','),
      fields: JSON.stringify(['impCnt', 'clkCnt', 'salesAmt', 'ctr', 'cpc', 'avgRnk']),
      timeRange: JSON.stringify({ since: iso(since), until: iso(until) })
    }, cfg));
    if (stats) {
      out.campaignStats = (stats.data || []).map(d => ({
        id: d.id, 노출: n(d.impCnt), 클릭: n(d.clkCnt), 비용: n(d.salesAmt),
        클릭률: n(d.ctr), 클릭당비용: n(d.cpc), 평균순위: n(d.avgRnk)
      }));
      out.statsRange = { since: iso(since), until: iso(until) };
      log(`  캠페인 성과 ${out.campaignStats.length}건 (${iso(since)}~${iso(until)})`);
    }
  }

  /* 키워드 도구 — 검색량·경쟁 정도. 어떤 말로 글을 쓸지 정하는 근거 */
  const kw = (dynamicHints.length ? dynamicHints : (cfg.조회키워드 || []))
    .map(k => String(k).replace(/\s/g, '')).filter(Boolean).slice(0, 5).join(',');
  if (kw) {
    const j = await step('키워드 조회', () => naverGet('/keywordstool', { hintKeywords: kw, showDetail: '1' }, cfg));
    if (j) {
      out.keywords = (j.keywordList || []).map(k => {
        const pc = queryCount(k.monthlyPcQcCnt), mo = queryCount(k.monthlyMobileQcCnt);
        const hasSearch = pc.upper != null || mo.upper != null;
        const lower = hasSearch ? (pc.lower || 0) + (mo.lower || 0) : null;
        const upper = hasSearch ? (pc.upper || 0) + (mo.upper || 0) : null;
        return {
          키워드: k.relKeyword,
          /* 기존 소비자를 위해 숫자 상한 필드는 유지하고, 새 필드에 불확실성을 보존한다. */
          월검색_PC: pc.upper, 월검색_모바일: mo.upper, 월검색_합계: upper,
          월검색_PC_표시: pc.label, 월검색_모바일_표시: mo.label,
          월검색_하한: lower, 월검색_상한: upper,
          /* 구간값은 낙관적 상한 대신 중간값으로 순위화한다. 원 구간은 그대로 보존한다. */
          월검색_순위값: hasSearch ? (lower + upper) / 2 : null,
          월검색_표시: !hasSearch ? '미확인' : lower === upper ? String(lower) : `${lower}~${upper}`,
          월검색_추정: !hasSearch || pc.estimated || mo.estimated,
          평균클릭_PC: n(k.monthlyAvePcClkCnt), 평균클릭_모바일: n(k.monthlyAveMobileClkCnt),
          클릭률_PC: n(k.monthlyAvePcCtr), 클릭률_모바일: n(k.monthlyAveMobileCtr),
          노출광고수: n(k.plAvgDepth), 경쟁정도: k.compIdx || ''
        };
      }).sort((a, b) => (b.월검색_순위값 || 0) - (a.월검색_순위값 || 0));
      log(`  키워드 ${out.keywords.length}건 (검색량 상위: ${out.keywords.slice(0, 3).map(k => k.키워드).join(', ')})`);
    }
  }

  await save('naver_ads.json', out);
  return 1;
}

/* ------------------------------------------------------------------ */
/* 3-b. 공공데이터포털 파일데이터 — 산재 통계 원자료                       */
/*      "파일데이터는 로그인 없이 다운로드를 통해 이용" (포털 안내)         */
/* ------------------------------------------------------------------ */
const DATASETS = [
  { id: '15002274', key: '지역별', name: '고용노동부 산업재해현황(지방관서별)' },
  { id: '15064478', key: '지역별_질병_연도', name: '노동지청별 질병재해자수(2004~2024)' },
  { id: '15064486', key: '연령별_재해자', name: '연령별 재해자수(2004~2024)' },
  { id: '15064485', key: '연령별_사망자', name: '연령별 사망자수(2004~2024)' },
  { id: '15117909', key: '연령별_사고재해자', name: '연령별 사고재해자수(2004~2024)' },
  { id: '15064275', key: '규모별_재해자', name: '규모별 재해자수(2004~2024)' },
  { id: '15064493', key: '업종별_발생형태', name: '산업중분류별 발생형태별 재해자수' },
  { id: '15064494', key: '업종별_발생형태_사망', name: '산업중분류별 발생형태별 사망자수' }
];

function decodeKR(buf) {
  const u = new TextDecoder('utf-8').decode(buf);
  if (!/�/.test(u)) return u;
  for (const enc of ['euc-kr', 'cp949']) {
    try {
      const d = new TextDecoder(enc).decode(buf);
      if (!/�/.test(d)) return d;
    } catch { }
  }
  return u;
}
function csvRows(text) {
  const rows = [];
  let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur.trim()); cur = ''; }
    else if (c === '\n') { row.push(cur.trim()); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur || row.length) { row.push(cur.trim()); rows.push(row); }
  return rows.filter(r => r.some(v => v !== ''));
}

async function fetchDataset(ds) {
  const page = await (await get(`https://www.data.go.kr/tcs/dss/selectFileDataDetailView.do?publicDataPk=${ds.id}`)).text();
  const fid = (page.match(/atchFileId=([A-Z0-9_]+)/) || [])[1];
  const sn = (page.match(/fileDetailSn=(\d+)/) || [])[1] || '1';
  if (!fid) throw new Error('다운로드 링크를 찾지 못함');
  const url = `https://www.data.go.kr/cmm/cmm/fileDownload.do?atchFileId=${fid}&fileDetailSn=${sn}&publicDataDetailPk=uddi:${ds.id}`;
  const buf = await (await get(url)).arrayBuffer();
  const rows = csvRows(decodeKR(buf));
  if (rows.length < 2) throw new Error('내용이 비었음');
  const head = rows[0], body = rows.slice(1);
  // 순수 숫자 칸만 숫자로 바꾼다. "18~24", "50~54세" 같은 라벨은 문자로 남겨야 한다.
  const cell = raw => {
    const s = String(raw ?? '').trim();
    if (s === '' || s === '-') return s;
    return /^-?[\d,]+(\.\d+)?$/.test(s) ? Number(s.replace(/,/g, '')) : s;
  };
  return {
    name: ds.name, sourceId: ds.id,
    source: `https://www.data.go.kr/data/${ds.id}/fileData.do`,
    columns: head.map(h => h.trim()),
    rows: body.map(r => {
      const o = {};
      head.forEach((h, i) => { o[(h || `col${i}`).trim()] = i === 0 ? String(r[i] ?? '').trim() : cell(r[i]); });
      return o;
    })
  };
}

async function collectSanjae() {
  log('\n[산재 원자료] 공공데이터포털 파일데이터');
  const out = { collectedAt: new Date().toISOString(), datasets: {}, run: [] };
  for (const ds of DATASETS) {
    const t0 = Date.now();
    try {
      const d = await fetchDataset(ds);
      out.datasets[ds.key] = d;
      out.run.push({ name: ds.name, id: ds.id, ok: true, rows: d.rows.length, ms: Date.now() - t0 });
      log(`  ${ds.name} — ${d.rows.length}행 (${Date.now() - t0}ms)`);
    } catch (e) {
      out.run.push({ name: ds.name, id: ds.id, ok: false, error: e.message, ms: Date.now() - t0 });
      warn(`${ds.name} 실패: ${e.message}`);
    }
    await new Promise(r => setTimeout(r, 500));
  }
  out.주의 = '지역 구분은 지방고용노동관서 관할 기준이며 실제 행정구역과 일부 다르다. 시군구 단위 비교에는 쓸 수 없다.';
  await save('sanjae_raw.json', out);
  const ok = out.run.filter(r => r.ok).length;
  log(`[산재 원자료] ${ok}/${DATASETS.length}개 수집`);
  return ok;
}

/* ------------------------------------------------------------------ */
/* 3-c. 사업장 지형 — 국민연금 가입 사업장 내역                            */
/*                                                                      */
/*   왜 이걸 쓰나                                                        */
/*     산재 통계는 지방고용노동관서 단위가 한계라 동까지 못 내려간다.       */
/*     반면 이 자료는 사업장 하나하나가 시·군·구와 읍·면·동까지 찍혀 있고    */
/*     업종과 근로자 수(가입자 수)가 붙어 있다.                            */
/*     "어느 동에 어떤 일을 하는 사람이 몇 명 있나"를 여기서 얻는다.        */
/*                                                                      */
/*   주의                                                               */
/*     가입자 3인 이상 법인·10인 이상 개인만 들어 있어 영세 사업장은 빠진다. */
/*     또 사업장 소재지 기준이라 근로자의 거주지와 다르다.                  */
/*   파일이 100MB를 넘으므로 통째로 올리지 않고 흘려보내며 집계한다.        */
/* ------------------------------------------------------------------ */
const RISK_SECTORS = [
  { key: '건설', words: ['건설', '공사', '토목', '건축', '철근', '비계', '도장', '방수', '설비공사'] },
  { key: '제조', words: ['제조', '가공', '주조', '단조', '금속', '기계', '화학', '플라스틱', '고무', '섬유', '식료품', '전자부품'] },
  { key: '조선·중공업', words: ['선박', '조선', '중공업'] },
  { key: '운수·창고', words: ['운송', '운수', '화물', '택배', '창고', '하역', '배송', '퀵'] },
  { key: '보건·요양', words: ['요양', '병원', '의원', '간병', '노인복지', '사회복지', '재가복지'] },
  { key: '청소·시설', words: ['청소', '위생', '방역', '시설관리', '경비', '건물관리', '소독'] },
  { key: '음식·급식', words: ['음식점', '급식', '조리', '뷔페', '구내식당'] },
  { key: '인력공급', words: ['인력공급', '고용알선', '파견', '용역'] }
];
function riskOf(name) {
  const n = String(name || '');
  for (const s of RISK_SECTORS) if (s.words.some(w => n.includes(w))) return s.key;
  return null;
}
const splitCSVLine = line => {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur); return out;
};

async function collectWorkplaces(conf) {
  log('\n[사업장] 국민연금 가입 사업장 내역');
  const ID = '15083277';
  const cacheFile = path.join(OUT, '_nps_raw.csv');
  let buf;

  if (existsSync(cacheFile) && !process.argv.includes('--fresh')) {
    log('  내려받아 둔 파일을 씁니다 (다시 받으려면 --fresh)');
    buf = await readFile(cacheFile);
  } else {
    log('  내려받는 중… 100MB가 넘어 몇 분 걸릴 수 있습니다');
    try {
      const page = await (await get(`https://www.data.go.kr/tcs/dss/selectFileDataDetailView.do?publicDataPk=${ID}`)).text();
      const fid = (page.match(/atchFileId=([A-Z0-9_]+)/) || [])[1];
      const sn = (page.match(/fileDetailSn=(\d+)/) || [])[1] || '1';
      if (!fid) throw new Error('다운로드 링크를 찾지 못함');
      const r = await get(`https://www.data.go.kr/cmm/cmm/fileDownload.do?atchFileId=${fid}&fileDetailSn=${sn}&publicDataDetailPk=uddi:${ID}`);
      buf = Buffer.from(await r.arrayBuffer());
      if (!existsSync(OUT)) await mkdir(OUT, { recursive: true });
      await writeFile(cacheFile, buf);
      log(`  받음 ${(buf.length / 1048576).toFixed(0)}MB`);
    } catch (e) {
      warn(`실패: ${e.message}`);
      log(`  https://www.data.go.kr/data/${ID}/fileData.do 에서 직접 받아`);
      log(`  ${path.relative(HERE, cacheFile)} 로 저장한 뒤 다시 실행해도 됩니다.`);
      return 0;
    }
  }

  /* 흘려보내며 집계 */
  const dec = new TextDecoder('euc-kr');
  const CHUNK = 4 * 1024 * 1024;
  let tail = '', head = null, rows = 0, skipped = 0;
  const sigungu = {}, dong = {}, sector = {};
  let COL = {};

  const touch = (map, key, meta) => {
    if (!key) return null;
    if (!map[key]) map[key] = { name: key, ...meta, 사업장: 0, 근로자: 0, 위험사업장: 0, 위험근로자: 0, 업종: {} };
    return map[key];
  };

  for (let off = 0; off < buf.length; off += CHUNK) {
    const text = tail + dec.decode(buf.subarray(off, Math.min(off + CHUNK, buf.length)), { stream: true });
    const lines = text.split('\n');
    tail = lines.pop();
    for (const raw of lines) {
      const line = raw.replace(/\r$/, '');
      if (!line.trim()) continue;
      if (!head) {
        head = splitCSVLine(line).map(h => h.trim());
        const find = (...names) => head.findIndex(h => names.some(n => h.replace(/\s/g, '').includes(n)));
        COL = {
          name: find('사업장명'), addr: find('지번상세주소'), road: find('도로명상세주소'),
          sector: find('업종코드명'), cnt: find('가입자수'), status: find('가입상태코드'),
          newer: find('신규취득자수')
        };
        continue;
      }
      const c = splitCSVLine(line);
      if (c.length < 5) { skipped++; continue; }
      if (COL.status >= 0 && String(c[COL.status]).trim() === '2') continue;   // 탈퇴 사업장 제외
      const addr = String(c[COL.addr] || c[COL.road] || '').trim();
      if (!addr) { skipped++; continue; }
      const parts = addr.split(/\s+/);
      const sd = parts[0] || '', sg = parts[1] || '', dg = parts[2] || '';
      const n = Number(String(c[COL.cnt] || '').replace(/[^\d]/g, '')) || 0;
      const secName = String(c[COL.sector] || '').trim();
      const risk = riskOf(secName);
      rows++;

      const sgKey = sg ? `${sd} ${sg}` : sd;
      const a = touch(sigungu, sgKey, { sido: sd, sigungu: sg });
      if (a) { a.사업장++; a.근로자 += n; if (risk) { a.위험사업장++; a.위험근로자 += n; a.업종[risk] = (a.업종[risk] || 0) + n; } }

      if (dg) {
        const dKey = `${sd} ${sg} ${dg}`;
        const b = touch(dong, dKey, { sido: sd, sigungu: sg, dong: dg });
        if (b) { b.사업장++; b.근로자 += n; if (risk) { b.위험사업장++; b.위험근로자 += n; b.업종[risk] = (b.업종[risk] || 0) + n; } }
      }
      if (risk) {
        sector[risk] = sector[risk] || { name: risk, 사업장: 0, 근로자: 0 };
        sector[risk].사업장++; sector[risk].근로자 += n;
      }
    }
  }

  const top = (map, k) => Object.values(map).sort((a, b) => b.위험근로자 - a.위험근로자).slice(0, k);
  const out = {
    collectedAt: new Date().toISOString(),
    source: `https://www.data.go.kr/data/${ID}/fileData.do`,
    기준: head ? '국민연금 가입 사업장 내역' : '',
    주의: '가입자 3인 이상 법인·10인 이상 개인사업장만 포함되어 영세 사업장은 빠진다. 사업장 소재지 기준이라 근로자 거주지와 다르다.',
    처리행수: rows, 건너뜀: skipped,
    위험업종: Object.values(sector).sort((a, b) => b.근로자 - a.근로자),
    시군구: top(sigungu, 260).map(z => ({ ...z, 업종: Object.fromEntries(Object.entries(z.업종).sort((a, b) => b[1] - a[1]).slice(0, 5)) })),
    읍면동: top(dong, 900).map(z => ({ ...z, 업종: Object.fromEntries(Object.entries(z.업종).sort((a, b) => b[1] - a[1]).slice(0, 3)) }))
  };
  await save('workplaces.json', out);
  log(`[사업장] ${num(rows)}행 집계 · 시군구 ${out.시군구.length} · 읍면동 ${out.읍면동.length}`);
  log(`  위험업종 근로자 상위: ${out.위험업종.slice(0, 4).map(s => `${s.name} ${num(s.근로자)}명`).join(' · ')}`);
  log(`  위험근로자 많은 시군구: ${out.시군구.slice(0, 5).map(z => `${z.name}(${num(z.위험근로자)})`).join(' · ')}`);
  return rows;
}
const num = n => Number(n || 0).toLocaleString('ko-KR');

/* ------------------------------------------------------------------ */
/* 4. 산재 통계 — 공표 수치 (출처와 함께 고정)                            */
/* ------------------------------------------------------------------ */
async function collectStats() {
  log('\n[산재 통계] 공표 수치 정리');
  const data = {
    collectedAt: new Date().toISOString(),
    주의: '공개 산재 통계의 지역 구분은 지방고용노동관서 관할 단위이며 시군구 단위가 아니다. 구·동 단위 비교에는 쓸 수 없다.',
    전국: [
      { 지표: '산재 신청', 값: 123921, 단위: '건', 기간: '2020', 출처: 'https://webzine.comwel.or.kr/2026/vol166/sub_02_05.html' },
      { 지표: '산재 신청', 값: 185092, 단위: '건', 기간: '2025', 출처: 'https://webzine.comwel.or.kr/2026/vol166/sub_02_05.html' },
      { 지표: '업무상질병 신청', 값: 18634, 단위: '건', 기간: '2020', 출처: 'https://webzine.comwel.or.kr/2026/vol166/sub_02_05.html' },
      { 지표: '업무상질병 신청', 값: 50946, 단위: '건', 기간: '2025', 출처: 'https://webzine.comwel.or.kr/2026/vol166/sub_02_05.html' },
      { 지표: '질병 산재 승인율', 값: 57.1, 단위: '%', 기간: '2024', 출처: 'https://nabo.go.kr/board/file/down.do?fid=33318741' },
      { 지표: '질병 산재 평균 처리기간', 값: 227.7, 단위: '일', 기간: '2024', 출처: 'https://nabo.go.kr/board/file/down.do?fid=33318741' },
      { 지표: '사고 산재 승인율', 값: 96.1, 단위: '%', 기간: '2024', 출처: 'https://nabo.go.kr/board/file/down.do?fid=33318741' },
      { 지표: '사고 산재 평균 처리기간', 값: 17.4, 단위: '일', 기간: '2024', 출처: 'https://nabo.go.kr/board/file/down.do?fid=33318741' },
      { 지표: '출퇴근재해 승인율', 값: 94.2, 단위: '%', 기간: '2024', 출처: 'https://nabo.go.kr/board/file/down.do?fid=33318741' }
    ],
    구로구_산업별_종사자: [
      { 산업: '도소매', 사업체: 17104, 종사자: 40283, 산재접점: false },
      { 산업: '정보통신', 사업체: 3184, 종사자: 32091, 산재접점: false },
      { 산업: '사업시설관리·사업지원·임대', 사업체: 1207, 종사자: 26866, 산재접점: true },
      { 산업: '보건·사회복지', 사업체: 1297, 종사자: 21385, 산재접점: true },
      { 산업: '전문·과학·기술', 사업체: 2707, 종사자: 19079, 산재접점: false },
      { 산업: '제조', 사업체: 3796, 종사자: 16601, 산재접점: true },
      { 산업: '건설', 사업체: 2603, 종사자: 13912, 산재접점: true },
      { 산업: '숙박·음식', 사업체: 4862, 종사자: 13674, 산재접점: false },
      { 산업: '운수·창고', 사업체: 5980, 종사자: 9500, 산재접점: true }
    ],
    구로구_출처: 'https://www.guro.go.kr/www/selectBbsNttView.do?bbsNo=673&key=2151&nttNo=229373&pageIndex=1&pageUnit=10',
    심사청구: {
      심사청구_기한일: 90, 심사청구_기산: '보험급여 결정등이 있음을 안 날',
      심사청구_근거: '산업재해보상보험법 제103조 제3항',
      재심사청구_기한일: 90, 재심사청구_기산: '심사결정 통지를 받은 날',
      재심사청구_근거: '근로복지공단 산업재해보상보험 심사업무처리규정 제35조'
    }
  };
  await save('sanjae_stats.json', data);
  log('[산재 통계] 저장 완료');
  return 1;
}

/* ------------------------------------------------------------------ */
/* 실행                                                                 */
/* ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ */
/* 4. 공개 판례 — 법제처 국가법령정보 (고객 금고와 다른 폴더)              */
/*    공단 15110818·15110836 은 포털 키가 생기면 같은 폴더에 얹는다.      */
/*    재결 본문의 성명 칸은 저장하지 않는다.                              */
/* ------------------------------------------------------------------ */
const PREC_DIR = path.join(OUT, 'precedents');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PII_FIELDS = new Set(['청구인', '재해근로자', '재해자', '피재근로자', '진폐근로자', '수진자']);

function classifyResult(s) {
  const t = String(s || '');
  if (/일부취소|일부인정|일부인용/.test(t)) return '일부취소';
  if (/불인정/.test(t)) return '불인정';
  if (/불승인/.test(t)) return '불승인';
  if (/각하/.test(t)) return '각하';
  if (/취하/.test(t)) return '취하';
  if (/기각/.test(t)) return '기각';
  if (/취소|인용/.test(t)) return '취소';
  if (/인정/.test(t)) return '인정';
  if (/승인/.test(t)) return '승인';
  return '';
}
function classifyBenefit(s) {
  const t = String(s || '');
  if (/유족/.test(t)) return '유족';
  if (/휴업/.test(t)) return '휴업';
  if (/장해/.test(t)) return '장해';
  if (/재요양/.test(t)) return '재요양';
  if (/추가상병/.test(t)) return '추가상병';
  if (/평균임금/.test(t)) return '평균임금';
  if (/요양/.test(t)) return '요양';
  return '';
}
function classifyDisease(s) {
  const t = String(s || '');
  if (/난청|청력/.test(t)) return '소음성 난청';
  if (/근골격|회전근|디스크|손목터널|요추|경추|무릎|어깨/.test(t)) return '근골격계';
  if (/진폐|석면|COPD|만성폐쇄/.test(t)) return '진폐·폐질환';
  if (/뇌경색|뇌출혈|심근|과로|뇌심|뇌혈관|심장/.test(t)) return '뇌·심혈관';
  if (/암|백혈병|중피종/.test(t)) return '직업성 암';
  if (/출퇴근/.test(t)) return '출퇴근재해';
  return '';
}

const lawPrecedentReaderUrl = id => `https://www.law.go.kr/LSW/precInfoP.do?precSeq=${encodeURIComponent(id)}`;
const lawDecisionSearchUrl = query => `https://www.law.go.kr/LSW/decsnDocSc.do?menuId=11&subMenuId=713&tabMenuId=715&query=${encodeURIComponent(query)}`;

async function lawJson(url) {
  const r = await get(url);
  const t = await r.text();
  try { return JSON.parse(t); }
  catch { throw new Error('JSON 아님: ' + t.slice(0, 80)); }
}

async function knownIds(file) {
  const ids = new Set();
  if (!existsSync(file)) return ids;
  const text = await readFile(file, 'utf8');
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o.source_id) ids.add(String(o.source_id));
    } catch { /* 깨진 한 줄은 건너뜀 */ }
  }
  return ids;
}

async function collectLawPages({ oc, target, qs, dest, layer, pick }) {
  if (!existsSync(PREC_DIR)) await mkdir(PREC_DIR, { recursive: true });
  const have = await knownIds(dest);
  const base = `https://www.law.go.kr/DRF/lawSearch.do?OC=${encodeURIComponent(oc)}&target=${target}&type=JSON&display=100`;
  const q = qs ? `&${qs}` : '';
  const first = await lawJson(`${base}${q}&page=1`);
  const root = first.Iaciac || first.PrecSearch || {};
  const total = Number(root.totalCnt || 0);
  const pages = Math.max(1, Math.ceil(total / 100));
  log(`  ${dest.split(/[\\/]/).pop()} 목록 ${total}건 · ${pages}쪽 · 이미 ${have.size}건`);
  const fh = await open(dest, 'a');
  let added = 0;
  try {
    for (let page = 1; page <= pages; page++) {
      const data = page === 1 ? first : await lawJson(`${base}${q}&page=${page}`);
      const arr = data.Iaciac?.iaciac || data.PrecSearch?.prec || [];
      const lines = [];
      for (const row of arr) {
        const rec = pick(row);
        if (!rec.source_id || have.has(rec.source_id)) continue;
        have.add(rec.source_id);
        rec.layer = layer;
        rec.fetched_at = rec.fetched_at || new Date().toISOString().slice(0, 10);
        lines.push(JSON.stringify(rec));
        added++;
      }
      if (lines.length) await fh.write(lines.join('\n') + '\n');
      if (page === pages || page % 25 === 0) log(`    ${page}/${pages}쪽 · 신규 ${added}`);
      if (page < pages) await sleep(220);
    }
  } finally {
    await fh.close();
  }
  return { total, added, kept: have.size };
}

async function collectIaciacBodies(oc) {
  const listFile = path.join(PREC_DIR, 'jaesim.jsonl');
  const dest = path.join(PREC_DIR, 'jaesim_body.jsonl');
  if (!existsSync(listFile)) return { total: 0, added: 0 };
  const have = await knownIds(dest);
  const ids = [];
  for (const line of (await readFile(listFile, 'utf8')).split('\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o.source_id && !have.has(o.source_id)) ids.push(o.source_id);
    } catch { /* skip */ }
  }
  log(`  재결 본문 남은 ${ids.length}건 (이미 ${have.size})`);
  const fh = await open(dest, 'a');
  let added = 0, fail = 0;
  try {
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      try {
        const data = await lawJson(`https://www.law.go.kr/DRF/lawService.do?OC=${encodeURIComponent(oc)}&target=iaciac&ID=${encodeURIComponent(id)}&type=JSON`);
        const rec = data.IaciacService || {};
        const keep = {};
        for (const [k, v] of Object.entries(rec)) {
          if (PII_FIELDS.has(k)) continue;
          keep[k] = v;
        }
        const title = keep.사건 || keep.사건번호 || '';
        const row = {
          source: 'law_iaciac',
          source_id: String(keep.결정문일련번호 || id),
          layer: 'jaesim',
          case_no: keep.사건번호 || '',
          title,
          decided_on: keep.의결일자 || '',
          issue: keep.쟁점 || '',
          order: keep.주문 || '',
          reason: keep.이유 || '',
          result: classifyResult(keep.주문),
          benefit_type: classifyBenefit(title + ' ' + (keep.사건소분류 || '')),
          disease_group: classifyDisease([keep.사건, keep.쟁점, keep.사건소분류, keep.사건중분류].join(' ')),
          category: [keep.사건대분류, keep.사건중분류, keep.사건소분류].filter(Boolean).join(' · '),
          agency: keep.원처분기관 || '',
          url: lawDecisionSearchUrl(keep.사건번호 || id),
          license: 'public-decision',
          fetched_at: new Date().toISOString().slice(0, 10)
        };
        await fh.write(JSON.stringify(row) + '\n');
        have.add(row.source_id);
        added++;
      } catch (e) {
        fail++;
        if (fail <= 5) warn(`재결 본문 ${id}: ${e.message}`);
      }
      if ((i + 1) % 50 === 0 || i === ids.length - 1) log(`    본문 ${i + 1}/${ids.length} · 신규 ${added} · 실패 ${fail}`);
      await sleep(220);
    }
  } finally {
    await fh.close();
  }
  return { total: ids.length + have.size - added, added, fail };
}

async function collectComwelPages(opts) {
  const dest = opts.dest;
  if (!existsSync(PREC_DIR)) await mkdir(PREC_DIR, { recursive: true });
  const have = await knownIds(dest);
  const pageUnit = opts.pageUnit || 100;
  const maxPages = opts.maxPages || 250;
  const delay = opts.delay == null ? 280 : opts.delay;
  const gubuns = opts.gubuns || [{ gubun: '' }];
  const ua = { Referer: opts.referer || opts.host };
  log(`  ${opts.label} 목록 (메타·URL만, 본문 없음) pageUnit=${pageUnit} 이미 ${have.size}건`);
  const fh = await open(dest, 'a');
  let added = 0, pages = 0, emptyStreak = 0;
  try {
    for (const g of gubuns) {
      const url1 = opts.listUrl(g, 1);
      const html1 = await (await get(url1, { headers: ua })).text();
      const last = Math.min(maxPages, ChiyuV1.comwelLastPage(html1) || 1);
      log(`    ${(g.gubun || '') + (g.gubun2 ? ' · ' + g.gubun2 : '')} 1~${last}쪽`);
      for (let page = 1; page <= last; page++) {
        const html = page === 1 ? html1 : await (await get(opts.listUrl(g, page), { headers: ua })).text();
        const parsed = opts.parse(html);
        const lines = [];
        for (const p of parsed) {
          if (!p.source_id || have.has(p.source_id)) continue;
          have.add(p.source_id);
          lines.push(JSON.stringify(opts.toRow(p, g)));
          added++;
        }
        if (lines.length) await fh.write(lines.join('\n') + '\n');
        pages++;
        if (!parsed.length) {
          emptyStreak++;
          if (emptyStreak >= 2) {
            log(`      ${page}쪽부터 목록이 비어 멈춤`);
            break;
          }
        } else emptyStreak = 0;
        if (page === last || page % 25 === 0 || page === 1) log(`      ${page}/${last}쪽 · 목록 ${parsed.length} · 신규 ${added}`);
        if (page < last) await sleep(delay);
      }
    }
  } finally {
    await fh.close();
  }
  return { total: have.size, added, pages };
}

async function collectSimsaWeb(conf) {
  const opt = (conf && conf.공개판례) || {};
  const pageUnit = Number(process.env.SIMSA_PAGE_UNIT || opt.심사_pageUnit || 100);
  const maxPages = Number(process.env.SIMSA_MAX_PAGES || opt.심사_최대쪽 || 250);
  const delay = Number(process.env.SIMSA_DELAY_MS || opt.심사_간격ms || 280);
  const gubuns = ['요양', '휴업', '장해', '유족', '진료비', '기타'].map(g => ({ gubun: g }));
  const today = new Date().toISOString().slice(0, 10);
  return collectComwelPages({
    dest: path.join(PREC_DIR, 'simsa.jsonl'),
    label: '심사결정서',
    host: 'https://simsacase.comwel.or.kr',
    referer: 'https://simsacase.comwel.or.kr/',
    pageUnit, maxPages, delay, gubuns,
    listUrl: (g, page) =>
      `https://simsacase.comwel.or.kr/service/dataList?gubun=${encodeURIComponent(g.gubun)}&pageIndex=${page}&pageUnit=${pageUnit}`,
    parse: html => ChiyuV1.parseSimsaListHtml(html),
    toRow: (p, g) => ({
      source: 'comwel_simsa_web',
      source_id: p.source_id,
      layer: 'simsa',
      title: p.title,
      case_no: p.case_no || p.source_id,
      result: String(p.result || '').trim(),
      year: p.year,
      decided_on: p.year ? `${p.year}-01-01` : '',
      benefit_type: classifyBenefit(g.gubun + ' ' + p.title),
      disease_group: classifyDisease(p.title),
      url: `https://simsacase.comwel.or.kr/service/dataView?id=${encodeURIComponent(p.source_id)}`,
      license: 'unrestricted',
      fetched_at: today
    })
  });
}

async function collectSanjaeCourtWeb(conf) {
  const opt = (conf && conf.공개판례) || {};
  const pageUnit = Number(process.env.COURTWEB_PAGE_UNIT || opt.산재판례_pageUnit || 100);
  const maxPages = Number(process.env.COURTWEB_MAX_PAGES || opt.산재판례_최대쪽 || 150);
  const delay = Number(process.env.COURTWEB_DELAY_MS || opt.산재판례_간격ms || 350);
  const today = new Date().toISOString().slice(0, 10);
  return collectComwelPages({
    dest: path.join(PREC_DIR, 'court_web.jsonl'),
    label: '산재(법원)판례 웹',
    host: 'https://sanjaecase.comwel.or.kr',
    referer: 'https://sanjaecase.comwel.or.kr/',
    pageUnit, maxPages, delay,
    gubuns: [{ gubun: '요양' }],
    listUrl: (g, page) =>
      `https://sanjaecase.comwel.or.kr/service/dataList?gubun=${encodeURIComponent(g.gubun)}&pageIndex=${page}&pageUnit=${pageUnit}`,
    parse: html => ChiyuV1.parseSanjaeCourtListHtml(html),
    toRow: (p) => ({
      source: 'comwel_court_web',
      source_id: p.source_id,
      layer: 'court',
      title: p.title,
      case_no: p.case_no,
      court: p.court,
      instance: p.instance,
      result: '',
      year: p.year,
      decided_on: p.year ? `${p.year}-01-01` : '',
      disease_type: p.disease_type,
      disease_name: p.disease_name,
      disease_group: classifyDisease([p.disease_type, p.disease_name, p.title].join(' ')),
      body_part: ChiyuV1.bodyFromText([p.disease_name, p.title].join(' ')),
      url: `https://sanjaecase.comwel.or.kr/service/dataView?id=${encodeURIComponent(p.source_id)}`,
      license: 'kogl-1',
      fetched_at: today
    })
  });
}

async function collectJilbyungWeb(conf) {
  const dest = path.join(PREC_DIR, 'jilbyung.jsonl');
  if (!existsSync(PREC_DIR)) await mkdir(PREC_DIR, { recursive: true });
  const have = await knownIds(dest);
  const opt = (conf && conf.공개판례) || {};
  const pageUnit = Number(process.env.JILBYUNG_PAGE_UNIT || opt.질병판정_pageUnit || 100);
  const maxPages = Number(process.env.JILBYUNG_MAX_PAGES || opt.질병판정_최대쪽 || 650);
  const delay = Number(process.env.JILBYUNG_DELAY_MS || opt.질병판정_간격ms || 280);
  const gubun = opt.질병판정_gubun || '허리';
  const ua = { Referer: 'https://jilbyungcase.comwel.or.kr/' };
  const listUrl = (page) =>
    `https://jilbyungcase.comwel.or.kr/service/dataList?gubun=${encodeURIComponent(gubun)}&pageIndex=${page}&pageUnit=${pageUnit}`;

  log(`  질병판정서 웹 목록 (메타·URL만, 본문 없음) pageUnit=${pageUnit} 이미 ${have.size}건`);
  const first = await get(listUrl(1), { headers: ua });
  const html1 = await first.text();
  const last = Math.min(maxPages, ChiyuV1.jilbyungLastPage(html1) || 1);
  const startPage = have.size && pageUnit ? Math.max(1, Math.floor(have.size / pageUnit)) : 1;
  const fh = await open(dest, 'a');
  let added = 0, pages = 0, empty = 0;
  const writePage = async (html) => {
    const parsed = ChiyuV1.parseJilbyungListHtml(html);
    if (!parsed.length) return 0;
    const lines = [];
    for (const p of parsed) {
      if (!p.source_id || have.has(p.source_id)) continue;
      have.add(p.source_id);
      const blob = [p.title, p.disease_type, p.case_no].join(' ');
      lines.push(JSON.stringify({
        source: 'comwel_jilbyung_web',
        source_id: p.source_id,
        layer: 'jilbyung',
        title: p.title,
        case_no: p.case_no,
        result: String(p.result || '').trim(),
        year: p.year,
        decided_on: p.year ? `${p.year}-01-01` : '',
        disease_type: p.disease_type,
        disease_group: classifyDisease(blob),
        body_part: ChiyuV1.bodyFromText(p.title),
        url: `https://jilbyungcase.comwel.or.kr/service/dataView?id=${p.source_id}`,
        license: 'unrestricted',
        fetched_at: new Date().toISOString().slice(0, 10)
      }));
      added++;
    }
    if (lines.length) await fh.write(lines.join('\n') + '\n');
    return parsed.length;
  };
  try {
    if (startPage > 1) log(`    ${startPage}쪽부터 이어받음 (이미 ${have.size}건)`);
    for (let page = startPage; page <= last; page++) {
      const html = page === 1 ? html1 : await (await get(listUrl(page), { headers: ua })).text();
      const n = await writePage(html);
      pages++;
      if (!n) {
        empty++;
        if (empty >= 2) {
          log(`    ${page}쪽부터 목록이 비어 멈춤`);
          break;
        }
      } else empty = 0;
      if (page === last || page % 25 === 0 || page === startPage) log(`    ${page}/${last}쪽 · 목록 ${n} · 신규 ${added}`);
      if (page < last) await sleep(delay);
    }
  } finally {
    await fh.close();
  }
  return { total: have.size, added, pages, last, startPage };
}

async function collectPrecedents(conf) {
  log('\n[공개 판례] 법제처 재결·산재판례 · 공단 질병판정서 목록');
  const oc = (conf.법령정보 && conf.법령정보.OC) || 'test';
  if (!existsSync(PREC_DIR)) await mkdir(PREC_DIR, { recursive: true });
  const today = new Date().toISOString();
  const run = { fetched_at: today, oc: oc === 'test' ? 'test' : 'custom', sources: {} };
  const portalKey = (conf.공공데이터 && (conf.공공데이터.serviceKey || conf.공공데이터.키)) || '';
  if (portalKey) {
    log('  공공데이터포털 키는 있습니다. 15110836 엔드포인트 문자열은 문서에 없어 웹 목록으로 받습니다.');
  } else {
    log('  15110836 포털 키 없음 → 질병판정서 사이트 목록(메타·원문 URL)으로 받습니다. 본문은 긁지 않습니다.');
  }
  run.sources.jilbyung_web = await collectJilbyungWeb(conf);
  run.sources.simsa_web = await collectSimsaWeb(conf);
  log('  재심사 웹(iaciac.go.kr)은 스크랩하지 않습니다. 법제처 재결 API를 씁니다.');
  run.sources.court_web = await collectSanjaeCourtWeb(conf);

  run.sources.jaesim = await collectLawPages({
    oc, target: 'iaciac', qs: '', dest: path.join(PREC_DIR, 'jaesim.jsonl'), layer: 'jaesim',
    pick: row => ({
      source: 'law_iaciac',
      source_id: String(row.결정문일련번호 || ''),
      case_no: row.사건번호 || '',
      title: row.사건 || '',
      decided_on: row.의결일자 || '',
      result: classifyResult(row.사건),
      benefit_type: classifyBenefit(row.사건),
      disease_group: classifyDisease(row.사건),
      url: lawDecisionSearchUrl(row.사건번호 || row.결정문일련번호),
      license: 'public-decision'
    })
  });

  run.sources.court_comwel = await collectLawPages({
    oc, target: 'prec', qs: `datSrcNm=${encodeURIComponent('근로복지공단산재판례')}`,
    dest: path.join(PREC_DIR, 'court.jsonl'), layer: 'court',
    pick: row => ({
      source: 'law_prec_comwel',
      source_id: String(row.판례일련번호 || ''),
      case_no: row.사건번호 || '',
      title: row.사건명 || '',
      decided_on: row.선고일자 && row.선고일자 !== '0001.01.01' ? row.선고일자 : '',
      court: row.법원명 || '',
      case_type: row.사건종류명 || '',
      result: classifyResult(row.사건명),
      benefit_type: classifyBenefit(row.사건명),
      disease_group: classifyDisease(row.사건명),
      url: lawPrecedentReaderUrl(row.판례일련번호),
      license: 'kogl-1'
    })
  });

  run.sources.court_scourt = await collectLawPages({
    oc, target: 'prec', qs: `query=${encodeURIComponent('산업재해보상보험')}`,
    dest: path.join(PREC_DIR, 'court_scourt.jsonl'), layer: 'court',
    pick: row => ({
      source: 'law_prec',
      source_id: String(row.판례일련번호 || ''),
      case_no: row.사건번호 || '',
      title: row.사건명 || '',
      decided_on: row.선고일자 || '',
      court: row.법원명 || '',
      data_from: row.데이터출처명 || '',
      result: classifyResult(row.사건명),
      benefit_type: classifyBenefit(row.사건명),
      disease_group: classifyDisease(row.사건명),
      url: lawPrecedentReaderUrl(row.판례일련번호),
      license: 'public-decision'
    })
  });

  run.sources.jaesim_body = await collectIaciacBodies(oc);
  await save(path.join('precedents', '_source_meta.json'), run);
  const ok = Object.values(run.sources).reduce((n, s) => n + (s.added || 0), 0);
  log(`[공개 판례] 이번 실행 신규 ${ok}건 → data/precedents/`);
  return 1;
}

async function collectJilbyungReasons(conf) {
  const listFile = path.join(PREC_DIR, 'jilbyung.jsonl');
  const dest = path.join(PREC_DIR, 'jilbyung_reason.jsonl');
  if (!existsSync(listFile)) {
    log('  질병판정서 목록이 없어 이유를 받을 수 없습니다. 먼저 jilbyung 을 받으세요.');
    return { total: 0, added: 0 };
  }
  const have = await knownIds(dest);
  const max = Number(process.env.JILBYUNG_REASON_MAX || (conf.공개판례 && conf.공개판례.질병판정_이유최대) || 400);
  const delay = Number(process.env.JILBYUNG_REASON_DELAY_MS || 320);
  const requestedIds = new Set(String(process.env.JILBYUNG_REASON_IDS || '').split(',').map(value => value.trim()).filter(Boolean));
  const ids = [];
  for (const line of (await readFile(listFile, 'utf8')).split('\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o.source_id && !have.has(o.source_id) && (!requestedIds.size || requestedIds.has(String(o.source_id)))) ids.push({ id: o.source_id, title: o.title || '', result: o.result || '', year: o.year || '', disease_group: o.disease_group || '', body_part: o.body_part || '' });
    } catch { /* skip */ }
  }
  const take = requestedIds.size ? ids : ids.slice(0, Math.max(0, max - have.size));
  const missingRequested = requestedIds.size ? [...requestedIds].filter(id => !have.has(id) && !ids.some(row => row.id === id)) : [];
  if (missingRequested.length) warn(`목록에서 찾지 못한 질병판정서 ID: ${missingRequested.join(', ')}`);
  log(`  질병판정서 원문 주요 영역 ${take.length}건${requestedIds.size ? ' (지정 ID)' : ` (이미 ${have.size})`} · 주문·신청·의학·인정사실·판단 전체`);
  if (!take.length) return { total: have.size, added: 0 };
  const fh = await open(dest, 'a');
  let added = 0, fail = 0;
  const ua = { Referer: 'https://jilbyungcase.comwel.or.kr/' };
  try {
    for (let i = 0; i < take.length; i++) {
      const row = take[i];
      try {
        const r = await get(`https://jilbyungcase.comwel.or.kr/service/dataView?id=${encodeURIComponent(row.id)}`, { headers: ua });
        const html = await r.text();
        const parsed = ChiyuV1.parseJilbyungVerdictHtml(html);
        const rec = {
          source: 'comwel_jilbyung_web',
          source_id: row.id,
          layer: 'jilbyung',
          title: row.title,
          result: row.result,
          year: row.year,
          disease_group: row.disease_group || ChiyuV1.diseaseFromText(row.title + ' ' + parsed.order),
          body_part: row.body_part || ChiyuV1.bodyFromText(row.title + ' ' + parsed.order),
          reason_line: parsed.reason_line,
          decision_reason: parsed.verdict,
          document_sections: parsed.document_sections,
          major_content_text: parsed.major_content_text,
          reason_codes: parsed.reason_codes,
          order: String(parsed.order || '').slice(0, 240),
          url: `https://jilbyungcase.comwel.or.kr/service/dataView?id=${row.id}`,
          license: 'unrestricted',
          fetched_at: new Date().toISOString().slice(0, 10)
        };
        await fh.write(JSON.stringify(rec) + '\n');
        have.add(row.id);
        added++;
      } catch (e) {
        fail++;
        if (fail <= 5) warn(`판정 이유 ${row.id}: ${e.message}`);
      }
      if ((i + 1) % 25 === 0 || i === take.length - 1) log(`    이유 ${i + 1}/${take.length} · 신규 ${added} · 실패 ${fail}`);
      await sleep(delay);
    }
  } finally {
    await fh.close();
  }
  return { total: have.size, added, fail };
}

async function collectLessonsFile() {
  if (!existsSync(PREC_DIR)) await mkdir(PREC_DIR, { recursive: true });
  const dest = path.join(PREC_DIR, 'lessons.jsonl');
  const files = [
    ['jaesim_body.jsonl', 'jaesim'],
    ['jilbyung_reason.jsonl', 'jilbyung'],
    ['simsa.jsonl', 'simsa']
  ];
  const seen = new Set();
  const fh = await open(dest, 'w');
  let added = 0, scanned = 0;
  try {
    for (const [name, layer] of files) {
      const file = path.join(PREC_DIR, name);
      if (!existsSync(file)) continue;
      for (const line of (await readFile(file, 'utf8')).split('\n')) {
        if (!line.trim()) continue;
        scanned++;
        try {
          const raw = JSON.parse(line);
          if (!raw.layer) raw.layer = layer;
          if (raw.reason && !raw.reason_line) raw.reason_line = ChiyuV1.reasonLine(raw.reason);
          if (raw.reason && !(raw.reason_codes && raw.reason_codes.length))
            raw.reason_codes = ChiyuV1.extractReasonCodes(raw.reason, raw.result);
          const L = ChiyuV1.lessonFromPublic(raw);
          if (!L || !L.source_id || seen.has(L.origin + ':' + L.source_id)) continue;
          if (!L.why && !(L.reason_codes && L.reason_codes.length)) continue;
          seen.add(L.origin + ':' + L.source_id);
          await fh.write(JSON.stringify(L) + '\n');
          added++;
        } catch { /* skip */ }
      }
    }
  } finally {
    await fh.close();
  }
  log(`  학습셋 lessons.jsonl ${added}건 (읽은 줄 ${scanned})`);
  return { total: added, scanned };
}

async function collectReasonsOnly(conf) {
  log('\n[판정 원문] 주문·신청 내용·주장·의학 소견·인정 사실·법령·판단 영역 전체');
  if (!existsSync(PREC_DIR)) await mkdir(PREC_DIR, { recursive: true });
  let run = {};
  const metaFile = path.join(PREC_DIR, '_source_meta.json');
  if (existsSync(metaFile)) {
    try { run = JSON.parse(await readFile(metaFile, 'utf8')); } catch { run = {}; }
  }
  run.fetched_at = new Date().toISOString();
  run.sources = run.sources || {};
  run.sources.jilbyung_reason = await collectJilbyungReasons(conf);
  run.sources.lessons = await collectLessonsFile();
  await save(path.join('precedents', '_source_meta.json'), run);
  log(`[판정 이유] 신규 ${run.sources.jilbyung_reason.added}건 · 누적 ${run.sources.jilbyung_reason.total}건`);
  return 1;
}

async function collectLessonsOnly() {
  log('\n[학습셋] 공개 판례를 lesson v1 한 줄로 정제');
  if (!existsSync(PREC_DIR)) await mkdir(PREC_DIR, { recursive: true });
  let run = {};
  const metaFile = path.join(PREC_DIR, '_source_meta.json');
  if (existsSync(metaFile)) {
    try { run = JSON.parse(await readFile(metaFile, 'utf8')); } catch { run = {}; }
  }
  run.fetched_at = new Date().toISOString();
  run.sources = run.sources || {};
  run.sources.lessons = await collectLessonsFile();
  await save(path.join('precedents', '_source_meta.json'), run);
  return 1;
}

async function collectJilbyungOnly(conf) {
  log('\n[질병판정서] 웹 목록 메타·원문 URL');
  if (!existsSync(PREC_DIR)) await mkdir(PREC_DIR, { recursive: true });
  let run = {};
  const metaFile = path.join(PREC_DIR, '_source_meta.json');
  if (existsSync(metaFile)) {
    try { run = JSON.parse(await readFile(metaFile, 'utf8')); } catch { run = {}; }
  }
  run.fetched_at = new Date().toISOString();
  run.sources = run.sources || {};
  run.sources.jilbyung_web = await collectJilbyungWeb(conf);
  await save(path.join('precedents', '_source_meta.json'), run);
  log(`[질병판정서] 이번 실행 신규 ${run.sources.jilbyung_web.added}건 · 누적 ${run.sources.jilbyung_web.total}건`);
  return 1;
}

async function collectSimsaOnly(conf) {
  log('\n[심사결정서] 웹 목록 메타·원문 URL');
  if (!existsSync(PREC_DIR)) await mkdir(PREC_DIR, { recursive: true });
  let run = {};
  const metaFile = path.join(PREC_DIR, '_source_meta.json');
  if (existsSync(metaFile)) {
    try { run = JSON.parse(await readFile(metaFile, 'utf8')); } catch { run = {}; }
  }
  run.fetched_at = new Date().toISOString();
  run.sources = run.sources || {};
  run.sources.simsa_web = await collectSimsaWeb(conf);
  await save(path.join('precedents', '_source_meta.json'), run);
  log(`[심사결정서] 이번 실행 신규 ${run.sources.simsa_web.added}건 · 누적 ${run.sources.simsa_web.total}건`);
  return 1;
}

async function collectSanjaeCourtOnly(conf) {
  log('\n[산재판례] 웹 목록 메타·원문 URL');
  if (!existsSync(PREC_DIR)) await mkdir(PREC_DIR, { recursive: true });
  let run = {};
  const metaFile = path.join(PREC_DIR, '_source_meta.json');
  if (existsSync(metaFile)) {
    try { run = JSON.parse(await readFile(metaFile, 'utf8')); } catch { run = {}; }
  }
  run.fetched_at = new Date().toISOString();
  run.sources = run.sources || {};
  run.sources.court_web = await collectSanjaeCourtWeb(conf);
  await save(path.join('precedents', '_source_meta.json'), run);
  log(`[산재판례] 이번 실행 신규 ${run.sources.court_web.added}건 · 누적 ${run.sources.court_web.total}건`);
  return 1;
}

const TASKS = {
  news: collectNews, spots: collectSpots, ads: collectAds, stats: collectStats, sanjae: collectSanjae, workplaces: collectWorkplaces,
  precedents: collectPrecedents, jilbyung: collectJilbyungOnly, simsa: collectSimsaOnly, sanjaecase: collectSanjaeCourtOnly,
  reasons: collectReasonsOnly, lessons: collectLessonsOnly
};

const arg = process.argv[2];
const conf = await loadConf();

log('치유 대시보드 자료 수집기');
log('='.repeat(46));

if (arg && TASKS[arg]) {
  await TASKS[arg](conf);
} else if (arg) {
  log(`알 수 없는 항목: ${arg}`);
  log(`사용 가능: ${Object.keys(TASKS).join(', ')}`);
} else {
  await collectNews(conf);
  await collectStats(conf);
  await collectSanjae(conf);
  await collectSpots(conf);
  await collectAds(conf);
}

log('\n' + '='.repeat(46));
log(`끝났습니다. 결과 폴더: ${path.relative(process.cwd(), OUT) || OUT}`);
log('대시보드 → 콘텐츠·뉴스 화면에서 news.json 을 가져오면 뉴스가 목록에 뜹니다.');
