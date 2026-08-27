/* 치유 키워드 마케팅 엔진 v2
 * - 브라우저: window.ChiyuKeywordEngine
 * - Node 테스트: require('./keyword_engine.js')
 * 외부 상태를 직접 읽지 않는 순수 함수 모듈이다.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ChiyuKeywordEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = '2.0.0';
  const DAY = 86400000;
  const DEFAULTS = Object.freeze({
    recentDays: 14,
    baselineDays: 56,
    newsHalfLifeDays: 10,
    minHotDocuments: 2,
    maxNewsPhrases: 20
  });

  const INTENTS = [
    { suffix: '산재', stage: '넓게 찾는 단계' },
    { suffix: '산재 신청', stage: '절차를 찾는 단계' },
    { suffix: '산재 인정 기준', stage: '승인 여부를 재는 단계' },
    { suffix: '산재 노무사', stage: '대리인을 찾는 단계' }
  ];

  /* 수집기의 실제 분류명과 맞춘다. */
  const DISEASE = Object.freeze({
    '소음성 난청': '소음성 난청',
    '근골격계': '근골격계 질환',
    '뇌·심혈관': '뇌심혈관 질환',
    '정신질병': '업무상 정신질환',
    '진폐·폐질환': '진폐',
    '직업성 암': '직업성 암',
    '사고성 재해': '업무상 사고',
    '출퇴근재해': '출퇴근 재해'
  });

  const JOB = Object.freeze({
    '건설': '건설 일용직', '제조': '공장 근로자', '조선': '조선소',
    '물류·운수': '배달 기사', '보건·요양': '요양보호사',
    '급식·청소': '조리원', '공공·철도': '철도'
  });

  const STOP = new Set([
    '산재', '산업재해', '재해', '재해자', '근로자', '노동자', '사고', '발생', '관련', '대한', '위해',
    '통해', '지난', '대표', '기자', '단독', '속보', '종합', '영상', '사진', '오늘', '내일', '올해', '작년',
    '경우', '대상', '실시', '진행', '추진', '강화', '정부', '고용', '노동', '회사', '기업', '공단', '노조',
    '조사', '확인', '전날', '이후', '이상', '최근', '논란', '촉구', '요구', '대책', '방안', '계획', '개최',
    '참석', '자료', '기준', '확대', '지원', '운영'
  ]);

  const DOMAIN = [
    '산재', '난청', '근골격', '디스크', '허리', '어깨', '손목', '무릎', '과로', '뇌심혈관', '심근경색',
    '뇌출혈', '진폐', '폐질환', '폐암', '직업성', '직업병', '정신질환', '우울', '출퇴근', '업무상',
    '요양', '승인', '불승인', '보상', '노무사', '일용직', '건설', '조선소', '배달', '요양보호사',
    '조리원', '철도', '공장', '택배', '사망', '장해', '소음'
  ];

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, Number(v) || 0)); }
  function normalizeTerm(v) {
    return String(v == null ? '' : v).normalize('NFKC').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
  }
  function finite(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }
  function uniq(values) { return [...new Set(values.filter(Boolean))]; }
  function hasDomainSignal(term) {
    const n = normalizeTerm(term);
    return DOMAIN.some(w => n.includes(normalizeTerm(w)));
  }
  function percentile(value, sorted) {
    if (!sorted.length || value == null) return null;
    if (sorted.length === 1) return 1;
    let below = 0, equal = 0;
    for (const v of sorted) { if (v < value) below++; else if (v === value) equal++; }
    return clamp((below + Math.max(0, equal - 1) / 2) / (sorted.length - 1), 0, 1);
  }
  function wilsonLower(successes, trials, z) {
    const n = Math.max(0, Math.floor(Number(trials) || 0));
    const x = clamp(Math.floor(Number(successes) || 0), 0, n);
    if (!n) return 0;
    const zz = Number.isFinite(Number(z)) ? Number(z) : 1.96;
    const p = x / n;
    const den = 1 + zz * zz / n;
    const centre = p + zz * zz / (2 * n);
    const margin = zz * Math.sqrt((p * (1 - p) + zz * zz / (4 * n)) / n);
    return clamp((centre - margin) / den, 0, 1);
  }
  function dateMs(v) { const n = Date.parse(v); return Number.isFinite(n) ? n : null; }

  function phraseTokens(title) {
    const trim = w => {
      const t = w.replace(/(으로|에서|에게|까지|부터|이라|라며|하며|한다|했다|의|는|은|이|가|을|를|와|과|도|만|로|에)$/u, '');
      return t.length >= 2 ? t : w;
    };
    return String(title || '').split(/[^가-힣A-Za-z0-9]+/u)
      .map(trim).filter(w => w.length >= 2 && /[가-힣]/u.test(w));
  }

  function newsWindowStats(items, matcher, nowMs, cfg) {
    let recent = 0, baseline = 0, total = 0, decay = 0;
    for (const item of items) {
      const text = normalizeTerm(item.title || '');
      if (!matcher(item, text)) continue;
      total++;
      const published = dateMs(item.publishedAt);
      if (published == null) continue;
      const age = Math.max(0, (nowMs - published) / DAY);
      if (age < 0) continue; // 미래 시각은 점수에서 제외한다.
      if (age <= cfg.recentDays) recent++;
      else if (age <= cfg.baselineDays) baseline++;
      if (age <= cfg.baselineDays) decay += Math.exp(-Math.LN2 * age / cfg.newsHalfLifeDays);
    }
    const recentRate = recent / cfg.recentDays;
    const baseSpan = Math.max(1, cfg.baselineDays - cfg.recentDays);
    const baselineRate = baseline / baseSpan;
    const burst = Math.max(0, Math.log2((recentRate + 0.1) / (baselineRate + 0.1)));
    return { recent, baseline, total, decay, burst, burstNorm: clamp(burst / 3, 0, 1) };
  }

  function extractNewsPhrases(newsItems, options) {
    const cfg = { ...DEFAULTS, ...(options || {}) };
    const nowMs = dateMs(cfg.now) || Date.now();
    const docs = [];
    for (const item of (newsItems || [])) {
      const toks = phraseTokens(item.title);
      const seen = new Set();
      toks.forEach((w, i) => {
        if (!STOP.has(w)) seen.add(w);
        const nx = toks[i + 1];
        if (nx && !STOP.has(w) && !STOP.has(nx)) seen.add(w + ' ' + nx);
      });
      docs.push({ item, phrases: seen });
    }
    const all = new Set();
    docs.forEach(d => d.phrases.forEach(p => { if (hasDomainSignal(p)) all.add(p); }));
    const out = [];
    for (const phrase of all) {
      const stats = newsWindowStats(newsItems || [], (item) => {
        const d = docs.find(x => x.item === item);
        return !!d && d.phrases.has(phrase);
      }, nowMs, cfg);
      if (stats.recent < cfg.minHotDocuments || stats.burst <= 0) continue;
      out.push({ term: phrase, ...stats });
    }
    const decays = out.map(x => x.decay).sort((a, b) => a - b);
    out.forEach(x => {
      x.decayPercentile = percentile(x.decay, decays) || 0;
      x.trendScore = clamp(0.65 * x.decayPercentile + 0.35 * x.burstNorm, 0, 1);
    });
    return out.sort((a, b) => b.trendScore - a.trendScore || b.recent - a.recent || a.term.localeCompare(b.term, 'ko'))
      .slice(0, cfg.maxNewsPhrases);
  }

  function metricIndex(keywords) {
    const map = new Map();
    for (const k of (keywords || [])) {
      const key = normalizeTerm(k.키워드);
      if (key && !map.has(key)) map.set(key, k);
    }
    return map;
  }
  function numericVolume(k) {
    if (!k) return null;
    for (const field of ['월검색_순위값', '월검색_상한', '월검색_합계']) {
      const n = finite(k[field]);
      if (n != null) return Math.max(0, n);
    }
    return null;
  }
  function competitionLabelScore(v) {
    const s = String(v || '').trim().toLowerCase();
    if (/낮|low/.test(s)) return 0.9;
    if (/중|mid|medium/.test(s)) return 0.55;
    if (/높|high/.test(s)) return 0.15;
    return null;
  }

  function harvestSuggestions(suggestions, max) {
    const sg = suggestions && suggestions.terms ? suggestions.terms : {};
    const seeds = new Set(Object.keys(sg).map(normalizeTerm));
    const m = new Map();
    Object.values(sg).forEach(v => (v && v.연관 || []).forEach(raw => {
      const term = String(raw || '').trim();
      const key = normalizeTerm(term);
      if (!key || seeds.has(key)) return;
      const old = m.get(key) || { term, count: 0 };
      old.count++;
      if (term.length < old.term.length) old.term = term;
      m.set(key, old);
    }));
    return [...m.values()].sort((a, b) => b.count - a.count || a.term.length - b.term.length || a.term.localeCompare(b.term, 'ko'))
      .slice(0, max == null ? 30 : max).map(x => [x.term, x.count]);
  }

  function buildKeywordIdeas(input, options) {
    const data = input || {};
    const cfg = { ...DEFAULTS, ...(options || {}), now: data.now || options && options.now };
    const newsItems = Array.isArray(data.newsItems) ? data.newsItems : [];
    const cases = Array.isArray(data.cases) ? data.cases : [];
    const customers = Array.isArray(data.customers) ? data.customers : [];
    const content = Array.isArray(data.content) ? data.content : [];
    const customerMap = new Map(customers.map(c => [c.id, c]));
    const metrics = metricIndex(data.keywordMetrics);
    const suggestions = data.suggestions && data.suggestions.terms ? data.suggestions.terms : {};
    const rows = new Map();

    const add = (term, axis, evidence, matcher) => {
      term = String(term || '').replace(/\s+/g, ' ').trim();
      const key = normalizeTerm(term);
      if (key.length < 2) return null;
      let row = rows.get(key);
      if (!row) {
        row = { term, axes: [], evidence: [], diseaseKeys: [], occupationKeys: [], pairKeys: [], directKeys: [], phrase: null };
        rows.set(key, row);
      }
      row.axes = uniq(row.axes.concat(axis));
      row.evidence = uniq(row.evidence.concat(evidence));
      if (matcher) {
        row.diseaseKeys = uniq(row.diseaseKeys.concat(matcher.diseaseKeys || []));
        row.occupationKeys = uniq(row.occupationKeys.concat(matcher.occupationKeys || []));
        row.pairKeys = uniq(row.pairKeys.concat(matcher.pairKeys || []));
        row.directKeys = uniq(row.directKeys.concat(matcher.directKeys || []));
        if (matcher.phrase) row.phrase = matcher.phrase;
      }
      return row;
    };

    const cats = {}, sectors = {}, caseDisease = {}, caseOccupation = {}, pairs = {};
    newsItems.forEach(n => {
      (n.categories || []).forEach(v => { cats[v] = (cats[v] || 0) + 1; });
      (n.sectors || []).forEach(v => { sectors[v] = (sectors[v] || 0) + 1; });
    });
    cases.forEach(k => {
      const c = customerMap.get(k.customerId) || {};
      const dg = String(k.diseaseGroup || '').trim();
      const oc = String(k.occupationSnapshot || c.occupation || '').trim();
      if (dg) caseDisease[dg] = (caseDisease[dg] || 0) + 1;
      if (oc) caseOccupation[oc] = (caseOccupation[oc] || 0) + 1;
      if (dg && oc) pairs[oc + '|' + dg] = (pairs[oc + '|' + dg] || 0) + 1;
      const source = String(k.sourceDetail || '').trim();
      if (source && hasDomainSignal(source) && normalizeTerm(source).length >= 3)
        add(source, '우리 검색어', '문의 유입 검색어', { directKeys: [source] });
    });

    uniq(Object.keys(cats).filter(k => DISEASE[k]).concat(Object.keys(caseDisease))).forEach(k => {
      const n = cats[k] || 0, own = caseDisease[k] || 0;
      if (!n && !own) return;
      const word = DISEASE[k] || k;
      INTENTS.slice(0, 3).forEach(it => add(`${word} ${it.suffix}`, '상병', `${it.stage}`, { diseaseKeys: [k] }));
    });
    uniq(Object.keys(caseOccupation).concat(Object.keys(sectors).filter(k => JOB[k]))).forEach(k => {
      const n = sectors[k] || 0, own = caseOccupation[k] || 0;
      if (!n && !own) return;
      const word = JOB[k] || k;
      add(`${word} 산재`, '직종', '직종·업종 신호', { occupationKeys: [k] });
      add(`${word} 산재 노무사`, '직종', '대리인 탐색 의도', { occupationKeys: [k] });
    });
    Object.entries(pairs).forEach(([pair, n]) => {
      const [oc, dg] = pair.split('|');
      add(`${oc} ${dg.replace(/·/g, ' ')} 산재`, '상병×직종', `실제 사건 ${n}건의 조합`, {
        diseaseKeys: [dg], occupationKeys: [oc], pairKeys: [oc + '|' + dg]
      });
    });

    /* Keyword Tool의 연관키워드 전체를 후보로 넣어 저경쟁 롱테일을 놓치지 않는다. */
    (data.keywordMetrics || []).forEach(k => {
      if (k && k.키워드 && hasDomainSignal(k.키워드)) add(k.키워드, '검색광고 연관', '네이버 Keyword Tool 연관키워드');
    });

    const hot = extractNewsPhrases(newsItems, cfg);
    hot.forEach(p => add(p.term, '뉴스 급상승', `최근 ${p.recent}건 · 기준구간 ${p.baseline}건`, { phrase: p.term }));
    harvestSuggestions(data.suggestions, 60).forEach(([term, count]) => {
      if (count >= 2 && hasDomainSignal(term)) add(term, '자동완성 연관', `자동완성 ${count}개 seed에서 관찰`, { directKeys: [term] });
    });

    const nowMs = dateMs(cfg.now) || Date.now();
    const metricRows = [];
    for (const row of rows.values()) {
      const metric = metrics.get(normalizeTerm(row.term)) || null;
      const vol = numericVolume(metric);
      const adDepth = finite(metric && metric.노출광고수);
      const compLabel = metric && metric.경쟁정도 || '';
      const compLabelScore = competitionLabelScore(compLabel);
      const matcher = (item, text) => {
        if (row.phrase && text.includes(normalizeTerm(row.phrase))) return true;
        if (row.pairKeys.some(pair => {
          const [oc, dg] = pair.split('|');
          return (item.categories || []).includes(dg) && (item.sectors || []).includes(oc);
        })) return true;
        if (row.pairKeys.length) return false;
        if ((item.categories || []).some(v => row.diseaseKeys.includes(v))) return true;
        if ((item.sectors || []).some(v => row.occupationKeys.includes(v))) return true;
        const core = normalizeTerm(row.term).replace(/산재신청|산재인정기준|산재노무사|산재/g, '');
        return core.length >= 3 && text.includes(core);
      };
      const news = newsWindowStats(newsItems, matcher, nowMs, cfg);
      const matchedCases = cases.filter(k => {
        const c = customerMap.get(k.customerId) || {};
        const dg = String(k.diseaseGroup || '');
        const oc = String(k.occupationSnapshot || c.occupation || '');
        const src = normalizeTerm(k.sourceDetail);
        const direct = row.directKeys.some(x => {
          const nk = normalizeTerm(x); return nk && (src.includes(nk) || nk.includes(src) && src.length >= 3);
        });
        const exactPair = row.pairKeys.includes(oc + '|' + dg);
        const broadAxis = !row.pairKeys.length && (row.diseaseKeys.includes(dg) || row.occupationKeys.includes(oc));
        return direct || exactPair || broadAxis;
      });
      const retained = matchedCases.filter(k => !!k.retainedAt || k.status === '수임').length;
      const covered = content.some(x => {
        const hay = normalizeTerm([x.title, x.name, x.keyword, x.keywords, x.subject].flat().filter(Boolean).join(' '));
        const key = normalizeTerm(row.term);
        return hay && (hay.includes(key) || key.includes(hay) && hay.length >= 4);
      });
      const s = suggestions[row.term];
      row.axis = row.axes.join('·');
      row.근거 = uniq(row.evidence).join(' · ');
      row.metric = metric;
      row.vol = vol;
      row.volumeLabel = metric && metric.월검색_표시 != null ? String(metric.월검색_표시) : vol == null ? '' : String(vol);
      row.comp = compLabel || null;
      row.adDepth = adDepth;
      row.compLabelScore = compLabelScore;
      row.newsStats = news;
      row.caseCount = matchedCases.length;
      row.retainedCount = retained;
      row.wilson = wilsonLower(retained, matchedCases.length);
      row.coverageGap = covered ? 0 : 1;
      row.실검색어 = s && s.ok ? !!s.실검색어 : null;
      row.연관 = s && s.연관 || [];
      metricRows.push(row);
    }

    const volumes = metricRows.map(r => r.vol).filter(v => v != null).map(v => Math.log1p(v)).sort((a, b) => a - b);
    const adDepths = metricRows.map(r => r.adDepth).filter(v => v != null).sort((a, b) => a - b);
    const decays = metricRows.map(r => r.newsStats.decay).filter(v => v > 0).sort((a, b) => a - b);
    const caseLogs = metricRows.map(r => Math.log1p(r.caseCount)).filter(v => v > 0).sort((a, b) => a - b);
    const wilsons = metricRows.map(r => r.wilson).filter(v => v > 0).sort((a, b) => a - b);

    metricRows.forEach(r => {
      const demand = r.vol == null ? null : percentile(Math.log1p(r.vol), volumes);
      const depthOpportunity = r.adDepth == null ? null
        : adDepths.length === 1 ? 0.5 : 1 - (percentile(r.adDepth, adDepths) || 0);
      const competitionParts = [r.compLabelScore, depthOpportunity].filter(v => v != null);
      const competition = competitionParts.length ? competitionParts.reduce((a, b) => a + b, 0) / competitionParts.length : null;
      const decayRank = r.newsStats.decay > 0 ? percentile(r.newsStats.decay, decays) || 0 : 0;
      const trend = clamp(0.65 * decayRank + 0.35 * r.newsStats.burstNorm, 0, 1);
      const caseRank = r.caseCount ? percentile(Math.log1p(r.caseCount), caseLogs) || 0 : 0;
      const conversionRank = r.wilson > 0 ? percentile(r.wilson, wilsons) || 0 : 0;
      const firstParty = r.caseCount ? 0.45 * caseRank + 0.55 * conversionRank : 0;
      const demandFloor = demand == null ? 0 : 0.45 + 0.55 * demand;
      const lanes = [];
      if (demand != null && competition != null)
        lanes.push({ name: '틈새 기회', value: 0.35 * demandFloor + 0.40 * competition + 0.15 * trend + 0.10 * r.coverageGap });
      if (r.newsStats.recent >= cfg.minHotDocuments && r.newsStats.burst > 0 && trend > 0)
        lanes.push({ name: '급상승', value: 0.60 * trend + 0.15 * (demand == null ? 0.25 : demand) + 0.15 * (competition == null ? 0.25 : competition) + 0.10 * r.coverageGap });
      if (r.caseCount >= 2)
        lanes.push({ name: '검증 전환', value: 0.55 * firstParty + 0.15 * caseRank + 0.15 * (demand == null ? 0.25 : demand) + 0.10 * (competition == null ? 0.25 : competition) + 0.05 * r.coverageGap });
      if (demand != null)
        lanes.push({ name: '대형 수요', value: 0.55 * demand + 0.20 * (r.caseCount ? firstParty : 0.25) + 0.15 * (competition == null ? 0.25 : competition) + 0.10 * trend });
      const best = lanes.sort((a, b) => b.value - a.value)[0] || { name: '관찰', value: 0.20 * trend + 0.20 * firstParty };
      let confidence = 0;
      if (r.vol != null) confidence += 0.25;
      if (competition != null) confidence += 0.20;
      if (r.newsStats.recent + r.newsStats.baseline >= 2) confidence += 0.20;
      if (r.caseCount >= 2) confidence += 0.20;
      if (r.실검색어 != null) confidence += 0.10;
      if (content.length) confidence += 0.05;
      let score = 100 * best.value * (0.75 + 0.25 * confidence);
      if (r.실검색어 === true) score += 4;
      else if (r.실검색어 === false) score -= 4;
      score = clamp(score, 0, 100);
      const grade = score >= 70 && confidence >= 0.55 ? 'A' : score >= 55 && confidence >= 0.35 ? 'B' : 'C';
      Object.assign(r, {
        segment: best.name, grade, confidence, score, 뉴스: r.newsStats.total, 우리: r.caseCount,
        recentNews: r.newsStats.recent, baselineNews: r.newsStats.baseline,
        components: { demand, competition, trend, firstParty, coverageGap: r.coverageGap },
        action: best.name === '틈새 기회' ? '저경쟁 광고·콘텐츠 소액 검증'
          : best.name === '급상승' ? '48시간 내 해설 콘텐츠·검색광고 검토'
          : best.name === '검증 전환' ? '사례형 랜딩페이지와 전환 캠페인'
          : best.name === '대형 수요' ? '예산·전환율을 확인하며 핵심 캠페인'
          : '검색량·경쟁도 추가 확인 후 재평가'
      });
      delete r.metric;
      delete r.compLabelScore;
    });

    return metricRows.sort((a, b) => b.score - a.score || b.confidence - a.confidence || a.term.localeCompare(b.term, 'ko'));
  }

  function selectAdSeeds(rows, max) {
    const limit = clamp(max == null ? 5 : max, 1, 5);
    const chosen = [], axes = new Set();
    const candidates = (rows || []).filter(r => r && r.term && r.vol == null);
    for (const r of candidates) {
      const axis = String(r.axis || '').split('·')[0];
      if (axis && !axes.has(axis)) { chosen.push(r.term); axes.add(axis); }
      if (chosen.length >= limit) return chosen;
    }
    for (const r of candidates) {
      if (!chosen.some(x => normalizeTerm(x) === normalizeTerm(r.term))) chosen.push(r.term);
      if (chosen.length >= limit) break;
    }
    return chosen;
  }

  return { VERSION, DEFAULTS, normalizeTerm, wilsonLower, extractNewsPhrases, harvestSuggestions, buildKeywordIdeas, selectAdSeeds };
});
