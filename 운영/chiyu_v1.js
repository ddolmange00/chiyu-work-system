/* 전달본 v1 규칙 — 화면(치유_대시보드.html)과 테스트가 같은 함수를 쓴다.
   Node: require('./chiyu_v1.js')  브라우저: ChiyuV1 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ChiyuV1 = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CHANNEL_PRIMARY = ['소개', '워킹', '온라인'];
  const CHANNEL_REST = ['네이버 블로그', '네이버 플레이스', '파워링크', '네이버 톡톡', '카카오 오픈채팅', '현수막', '지하철 광고', '직접 방문', '기타', '미확인'];
  const CHANNELS = CHANNEL_PRIMARY.concat(CHANNEL_REST);

  const MSK_CODES = [
    { code: 'MSK_TENURE', label: '직력' },
    { code: 'MSK_AWARE', label: '상병 인지' },
    { code: 'MSK_JOB', label: '대상 직종' },
    { code: 'MSK_LOAD', label: '신체부담 정도' },
    { code: 'MSK_DEGEN', label: '퇴행성 배제' }
  ];

  const DISEASE_SHEETS = {
    '난청': { disease: '소음성 난청', prefix: 'N' },
    '근골격계': { disease: '근골격계', prefix: 'G' },
    '진폐최초': { disease: '진폐·폐질환', prefix: 'J' },
    'COPD': { disease: '진폐·폐질환', prefix: 'ICO' },
    '직업성 암': { disease: '직업성 암', prefix: 'P' },
    '기타': { disease: '사고성 재해', prefix: 'K' }
  };
  const INDEX_SHEET = '전체';
  const SMALL_N = 10;
  const APPEAL_DAYS = 90;
  const STALE_DAYS = 180;
  const FORBIDDEN_ANALYSIS_KEYS = [
    'name', 'phone', 'rrn', 'addr', 'address', 'injuryDetail', 'injury_detail',
    '성명', '연락처', '주소', '주민번호', '경위', '재해경위', 'memo', '메모'
  ];

  const BODY_FIX = { '어꺠': '어깨', '어께': '어깨' };

  function normHeader(h) {
    return String(h == null ? '' : h).replace(/\s+/g, '').replace(/\n/g, '');
  }
  function pick(row, names) {
    const map = {};
    Object.keys(row).forEach(function (k) { map[normHeader(k)] = row[k]; });
    for (let i = 0; i < names.length; i++) {
      const want = normHeader(names[i]);
      if (map[want] != null && String(map[want]).trim() !== '') return map[want];
    }
    return '';
  }
  function digits(s) { return String(s == null ? '' : s).replace(/\D/g, ''); }
  function excelDate(v) {
    if (v == null || v === '') return '';
    if (typeof v === 'number' && v > 20000 && v < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5);
      return d.toISOString().slice(0, 10);
    }
    const s = String(v).trim();
    const m = s.match(/(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})/);
    if (m) return m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0');
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    return s;
  }
  function normalizeBodyPart(s) {
    const t = String(s == null ? '' : s).trim();
    return BODY_FIX[t] || t;
  }
  function normalizeChannel(s) {
    const t = String(s == null ? '' : s).trim();
    if (!t) return '미확인';
    if (t === '소개' || t === '워킹' || t === '온라인') return t;
    if (/블로그/.test(t)) return '네이버 블로그';
    if (/플레이스/.test(t)) return '네이버 플레이스';
    if (/파워링크|검색광고/.test(t)) return '파워링크';
    return t;
  }
  /* 영업 퍼널과 공단 파이프라인은 다른 칸. 특진중을 상담/수임으로 덮지 않는다. */
  function funnelFromProgress(label) {
    const t = String(label || '');
    if (/종결|이탈|타사/.test(t)) return '종결';
    if (/요양승인|장해승인|수임/.test(t) && !/불승인/.test(t)) return '수임';
    if (/약정|대기/.test(t)) return '상담';
    return '진행';
  }
  function maskRrn(v) {
    const d = digits(v);
    if (d.length < 7) return v ? '******' : '';
    return d.slice(0, 6) + '-' + d.slice(6, 7) + '******';
  }
  function ymd(iso) {
    const p = String(iso).slice(0, 10).split('-').map(Number);
    return { y: p[0], m: p[1], d: p[2] };
  }
  function addDays(iso, n) {
    const t = ymd(iso);
    const dt = new Date(Date.UTC(t.y, t.m - 1, t.d + n));
    return dt.toISOString().slice(0, 10);
  }
  function dday(iso, today) {
    if (!iso) return null;
    const a = ymd(iso), b = ymd(today || new Date().toISOString().slice(0, 10));
    const A = Date.UTC(a.y, a.m - 1, a.d), B = Date.UTC(b.y, b.m - 1, b.d);
    return Math.round((A - B) / 864e5);
  }
  function appealDueFromKnown(knownAt) {
    if (!knownAt) return null;
    return addDays(knownAt, APPEAL_DAYS);
  }
  function appealInfo(knownAt, today) {
    const due = appealDueFromKnown(knownAt);
    if (!due) return null;
    return { due, d: dday(due, today) };
  }

  function defaultUid(p) {
    return p + '-' + Math.random().toString(36).slice(2, 10).toUpperCase();
  }

  function sheetRows(sheets, name) {
    if (!sheets) return [];
    const keys = Object.keys(sheets);
    const hit = keys.find(k => normHeader(k) === normHeader(name) || normHeader(k).includes(normHeader(name)));
    const raw = hit ? sheets[hit] : [];
    return Array.isArray(raw) ? raw : [];
  }

  function isDataRow(row) {
    if (!row || typeof row !== 'object') return false;
    const name = String(pick(row, ['성명', '재해자명', '이름']) || '');
    const phone = digits(pick(row, ['연락처', '전화']));
    const no = String(pick(row, ['연번', '사건번호']) || '');
    if (/합계|소계|안내|비고설명/.test(name)) return false;
    return !!(name || phone.length >= 8 || no);
  }

  function importWorkbook(sheets, opts) {
    opts = opts || {};
    let n = 0;
    const uid = opts.uid || function (p) { n += 1; return p + '-' + n; };
    const now = opts.now || new Date().toISOString();
    const customers = [];
    const cases = [];
    const events = [];
    const byPhone = Object.create(null);
    const warnings = [];

    function upsertCustomer(row) {
      const phoneRaw = String(pick(row, ['연락처', '전화']) || '');
      const phoneKey = digits(phoneRaw);
      const name = String(pick(row, ['성명', '재해자명', '이름']) || '').trim();
      const rrn = String(pick(row, ['주민번호', '주민등록번호']) || '').trim();
      if (phoneKey && byPhone[phoneKey]) {
        const c = byPhone[phoneKey];
        if (rrn && !c.rrn) c.rrn = rrn;
        if (name && !c.name) c.name = name;
        return c;
      }
      const c = {
        id: uid('C'),
        name: name || '(이름 없음)',
        phone: phoneRaw,
        rrn: rrn,
        occupation: String(pick(row, ['직종']) || ''),
        sido: '',
        sigungu: '',
        addr: String(pick(row, ['주소']) || ''),
        referredBy: '',
        firstContactAt: excelDate(pick(row, ['접수일자', '접수일', '약정일자'])) || now,
        lastContactAt: now,
        memo: String(pick(row, ['비고']) || '')
      };
      customers.push(c);
      if (phoneKey) byPhone[phoneKey] = c;
      return c;
    }

    Object.keys(DISEASE_SHEETS).forEach(function (sheetName) {
      const meta = DISEASE_SHEETS[sheetName];
      sheetRows(sheets, sheetName).filter(isDataRow).forEach(function (row) {
        const c = upsertCustomer(row);
        const progress = String(pick(row, ['진행경과', '진행상황', '진행']) || '').trim();
        const channel = normalizeChannel(pick(row, ['영업경로', '영업 경로', '유입']));
        const body = normalizeBodyPart(pick(row, ['부위']));
        const tenureRaw = pick(row, ['직력']);
        const tenureYears = tenureRaw === '' ? null : Number(String(tenureRaw).replace(/[^\d.]/g, ''));
        const k = {
          id: uid('L'),
          customerId: c.id,
          caseNo: String(pick(row, ['연번']) || ''),
          diseaseSheet: sheetName,
          diseaseGroup: meta.disease,
          bodyPart: body,
          situation: String(pick(row, ['상황']) || ''),
          occupationSnapshot: c.occupation,
          injuryDetail: String(pick(row, ['경위', '재해경위']) || ''),
          sourceChannel: channel,
          sourceDetail: '',
          contactMethod: '',
          campaignCode: '',
          decisionKnownAt: excelDate(pick(row, ['있음을 안 날', '안날', '결정일'])) || '',
          decision: String(pick(row, ['처분결과', '처분']) || ''),
          progressLabel: progress,
          status: funnelFromProgress(progress),
          tenureYears: Number.isFinite(tenureYears) ? tenureYears : null,
          conditions: [],
          contractedFee: null,
          bookedAt: '',
          retainedAt: /승인/.test(progress) && !/불승인/.test(progress) ? excelDate(pick(row, ['약정일자'])) : '',
          nextActionDue: '',
          nextActionNote: '',
          relatedContacts: [],
          createdAt: excelDate(pick(row, ['접수일자', '접수일', '약정일자'])) || now
        };
        if (sheetName === '근골격계' && k.decision && /승인|불승인/.test(k.decision)) {
          k.conditions = MSK_CODES.map(function (m) { return { code: m.code, result: 'unknown' }; });
        }
        k.lesson = lessonFromCase(k);
        cases.push(k);
        events.push({
          id: uid('E'),
          caseId: k.id,
          type: '최초 문의',
          occurredAt: k.createdAt,
          note: '엑셀 가져오기'
        });
      });
    });

    const indexN = sheetRows(sheets, INDEX_SHEET).filter(isDataRow).length;
    const bodyN = cases.length;
    if (indexN && bodyN && indexN !== bodyN) {
      warnings.push('전체 ' + indexN + '행과 질병 탭 합 ' + bodyN + '이 다름');
    }

    return {
      customers: customers,
      cases: cases,
      events: events,
      indexCount: indexN,
      bodyCount: bodyN,
      warnings: warnings
    };
  }

  function analysisExport(db, opts) {
    opts = opts || {};
    const uid = opts.uid || defaultUid;
    const now = opts.now || new Date().toISOString();
    const cmap = Object.create(null);
    const kmap = Object.create(null);
    (db.customers || []).forEach(function (c) { cmap[c.id] = uid('C'); });
    (db.cases || []).forEach(function (k) { kmap[k.id] = uid('L'); });
    function eventsOf(kid) {
      return (db.events || []).filter(function (e) { return e.caseId === kid; });
    }
    return {
      generatedAt: now,
      note: '분석·보고용 비식별 사본. 이름·연락처·주소·주민번호·재해 경위는 포함되지 않음.',
      customers: (db.customers || []).map(function (c) {
        return {
          customer_id: cmap[c.id],
          occupation: c.occupation,
          age_band: c.ageBand || '',
          region_sido: c.sido || '',
          referred: !!c.referredBy,
          case_count: (db.cases || []).filter(function (k) { return k.customerId === c.id; }).length
        };
      }),
      cases: (db.cases || []).map(function (k) {
        return {
          lead_id: kmap[k.id],
          customer_id: cmap[k.customerId],
          source_channel: k.sourceChannel,
          customer_segment: k.occupationSnapshot,
          case_category: k.diseaseGroup,
          body_part: k.bodyPart || '',
          situation: k.situation,
          region_sido: k.sido || '',
          status: k.status,
          progress_label: k.progressLabel || '',
          decision: k.decision || '',
          tenure_years: k.tenureYears == null ? '' : k.tenureYears,
          reason_codes: (k.lesson && k.lesson.reason_codes) || ownFailCodes(k),
          why: k.whyNote || (k.lesson && k.lesson.why) || '',
          why_win: (k.lesson && k.lesson.why_win) || '',
          why_lose: (k.lesson && k.lesson.why_lose) || '',
          side: (k.lesson && k.lesson.side) || lessonSide(k.decision, 'own')
        };
      }),
      payments: (db.payments || []).map(function (p) {
        return {
          payment_id: uid('P'),
          lead_id: kmap[p.caseId],
          payment_date: p.date,
          payment_direction: p.direction,
          payment_amount: p.amount
        };
      })
    };
  }

  function walkKeys(obj, acc) {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) { obj.forEach(function (x) { walkKeys(x, acc); }); return; }
    Object.keys(obj).forEach(function (k) {
      acc.push(k);
      walkKeys(obj[k], acc);
    });
  }
  function analysisForbiddenFields(obj) {
    const keys = [];
    walkKeys(obj, keys);
    const hit = [];
    keys.forEach(function (k) {
      const n = String(k);
      FORBIDDEN_ANALYSIS_KEYS.forEach(function (f) {
        if (n === f) hit.push(n);
      });
    });
    return hit;
  }

  function mskCodesRequired(k) {
    if (!k) return false;
    if (k.diseaseGroup !== '근골격계' && k.diseaseSheet !== '근골격계') return false;
    return !!(k.decision && /승인|불승인/.test(k.decision));
  }
  function mskCodesComplete(k) {
    if (!mskCodesRequired(k)) return true;
    const have = {};
    (k.conditions || []).forEach(function (c) {
      if (c && c.code && c.result && c.result !== 'unknown') have[c.code] = true;
    });
    return MSK_CODES.every(function (m) { return have[m.code]; });
  }

  function processSteps(k) {
    const g = (k && (k.diseaseGroup || k.diseaseSheet)) || '';
    if (/사고|출퇴근|유족/.test(g) || (k && k.diseaseSheet === '기타')) {
      return ['약정완료', '접수', '조사', '처분'];
    }
    return ['약정완료', '접수', '특진', '질판위', '처분'];
  }
  function processActiveIndex(k) {
    const steps = processSteps(k);
    const t = String((k && k.progressLabel) || '');
    let idx = 0;
    steps.forEach(function (s, i) {
      if (s === '약정완료' && /약정/.test(t)) idx = i;
      if (s === '접수' && /접수/.test(t)) idx = i;
      if (s === '특진' && /특진/.test(t)) idx = i;
      if (s === '질판위' && /질판/.test(t)) idx = i;
      if (s === '조사' && /조사/.test(t)) idx = i;
      if (s === '처분' && /승인|불승인|반려|파기|수치미달/.test(t)) idx = i;
    });
    return { steps: steps, active: idx };
  }

  function isDecided(k) {
    const t = String((k && k.decision) || '') + ' ' + String((k && k.progressLabel) || '');
    if (/수치미달/.test(t)) return '수치미달';
    if (/불승인/.test(t)) return '불승인';
    if (/일부승인/.test(t)) return '일부승인';
    if (/승인/.test(t) && !/불승인/.test(t)) return '승인';
    if (/반려|파기/.test(t)) return '기타처분';
    return '';
  }
  function similarCases(target, all, opts) {
    opts = opts || {};
    const minN = opts.minRateN == null ? 5 : opts.minRateN;
    const list = (all || []).filter(function (k) {
      if (!target || k.id === target.id) return false;
      const sameDisease = (k.diseaseGroup || '') === (target.diseaseGroup || '');
      const sameBody = !target.bodyPart || !k.bodyPart || k.bodyPart === target.bodyPart;
      const sameJob = !target.occupationSnapshot || !k.occupationSnapshot || k.occupationSnapshot === target.occupationSnapshot;
      return sameDisease && sameBody && sameJob;
    });
    const decided = list.filter(function (k) { return !!isDecided(k); });
    let approved = 0, rejected = 0, other = 0;
    decided.forEach(function (k) {
      const d = isDecided(k);
      if (d === '불승인') rejected += 1;
      else if (d === '승인' || d === '일부승인') approved += 1;
      else other += 1;
    });
    const n = decided.length;
    return {
      n: n,
      listed: list.length,
      approved: approved,
      rejected: rejected,
      other: other,
      showRate: n >= minN,
      items: list.slice(0, 8),
      caption: '진행 중은 분모에서 뺐습니다. 이 손님의 결과를 맞힌 숫자가 아닙니다.'
    };
  }
  function similarPanelText(sim) {
    if (!sim || !sim.n) return '같은 조건의 자체 처분 건이 아직 없습니다';
    if (sim.showRate) {
      const p = Math.round(sim.approved / sim.n * 100);
      return '자체 처분 ' + sim.n + '건 중 승인 ' + sim.approved + ' (' + p + '%)';
    }
    return '자체 처분 ' + sim.n + '건 (승인 ' + sim.approved + ' · 불승인 ' + sim.rejected + ')';
  }

  const REASON_CODES = [
    { code: 'DEGEN', label: '퇴행성·기존증', re: /퇴행|기존증|자연경과|기왕증|진구성|기저질환|연령 증가에 따른/ },
    { code: 'CAUSAL_NO', label: '의학적 인과관계 없음', re: /인과관계.{0,12}없|인정할 수 없|관련성이 없|업무관련성.{0,8}없|업무와 무관/ },
    { code: 'CAUSAL_YES', label: '업무관련성 인정', re: /업무관련성이 인정된다|상당인과관계를 인정할 수 있다|업무상 질병으로 인정\s*된다|인과관계를 인정할 수 있다/ },
    { code: 'LOAD_NO', label: '신체부담 부족', re: /신체부담.{0,8}(부족|낮|인정되지)|부담 정도.{0,6}부족|부담작업으로 판단되지 않/ },
    { code: 'LOAD_YES', label: '신체부담 충족', re: /신체부담.{0,8}(인정|높)|부담작업으로 (판단|인정)/ },
    { code: 'TENURE_NO', label: '직력 부족', re: /직력.{0,6}(짧|부족|미달|불충족)|종사기간.{0,6}(짧|부족)|근무기간.{0,6}짧/ },
    { code: 'DX_NO', label: '상병 미확인', re: /상병이 확인되지|관찰되지 않는다|신청 상병.{0,20}확인되지/ },
    { code: 'OVERWORK_NO', label: '과로 기준 미달', re: /과로.{0,12}인정되지|업무시간.{0,10}미달/ },
    { code: 'WORKER_NO', label: '근로자성 다툼', re: /근로자가 아니|특수형태|개인사업/ },
    { code: 'NOISE_NO', label: '난청 수치미달', re: /수치미달|청력.?역치|25\s*dB/ }
  ];
  const MSK_FAIL_LABEL = {
    MSK_TENURE: '직력 부족',
    MSK_AWARE: '상병 미인지',
    MSK_JOB: '대상 직종 아님',
    MSK_LOAD: '신체부담 부족',
    MSK_DEGEN: '퇴행성 배제 실패'
  };
  function extractReasonCodes(text, result) {
    let t = String(text || '');
    const fav = publicFavorable({ result: result || '', layer: '' });
    if (fav === true && t.length > 400) {
      const parts = t.split(/3\.\s*판정|이 위원회는|따라서|결론|주문/);
      t = parts[parts.length - 1] || t.slice(-900);
    }
    const out = [];
    REASON_CODES.forEach(function (c) {
      if (c.re.test(t) && out.indexOf(c.code) < 0) out.push(c.code);
    });
    return out;
  }
  function reasonCodeLabel(code) {
    if (MSK_FAIL_LABEL[code]) return MSK_FAIL_LABEL[code];
    const hit = REASON_CODES.filter(function (c) { return c.code === code; })[0];
    return hit ? hit.label : code;
  }
  function reasonLine(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) return '';
    const org = t.match(/원처분기관은\s*(?:[''「『"’]\s*)?(.{20,240}?)(?:다는 의학적|라는 의학적|다['.』」”’]*는 의학적|이라고 판단)/);
    if (org) return org[1].replace(/^['"「『]+/, '').trim();
    const quoted = t.match(/『([^』]{20,180})』/) || t.match(/「([^」]{20,180})」/);
    if (quoted) return quoted[1].trim();
    const conc = t.match(/(인정되지 아니한다|인정된다|기각한다|취소한다)/);
    if (conc) {
      const i = t.lastIndexOf(conc[0]);
      return t.slice(Math.max(0, i - 90), i + conc[0].length).trim();
    }
    return t.slice(0, 160);
  }
  function parseJilbyungVerdictHtml(html) {
    const raw = String(html || '');
    const bodyStart = raw.search(/<div\b[^>]*class=["'][^"']*\border\b[^"']*["'][^>]*>/i);
    const bodyEnd = bodyStart >= 0 ? raw.indexOf('<!-- 본문 END', bodyStart) : -1;
    const body = (bodyStart >= 0 ? raw.slice(bodyStart, bodyEnd > bodyStart ? bodyEnd : raw.length) : raw).replace(/<!--[\s\S]*?-->/g, ' ');
    const headings = [];
    function sectionPlain(value) {
      const entities = { nbsp: ' ', amp: '&', quot: '"', lt: '<', gt: '>', apos: "'", ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', middot: '·', sim: '∼', times: '×' };
      return String(value || '').replace(/<br\s*\/?\s*>|<\/h4>|<\/p>|<\/li>/gi, '\n').replace(/<[^>]+>/g, ' ')
        .replace(/&([a-z]+);/gi, function (entity, name) { return entities[String(name).toLowerCase()] || entity; })
        .replace(/&#(\d+);/g, function (_, code) { return String.fromCodePoint(Number(code)); })
        .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    }
    const headingRe = /<h1\b[^>]*>([\s\S]*?)<\/h1>/gi;
    let headingMatch;
    while ((headingMatch = headingRe.exec(body))) headings.push({ heading: stripTags(headingMatch[1]), index: headingMatch.index, end: headingRe.lastIndex });
    const sections = headings.map(function (item, index) {
      const end = headings[index + 1] ? headings[index + 1].index : body.length;
      return { heading: item.heading, text: sectionPlain(body.slice(item.end, end)).slice(0, 48000) };
    }).filter(function (item) { return item.heading || item.text; });
    function sectionText(name) {
      const found = sections.find(function (item) { return item.heading.replace(/\s+/g, '') === name.replace(/\s+/g, ''); });
      return found ? found.text : '';
    }
    const order = sectionText('주문').slice(0, 6000);
    const verdict = sectionText('위원회 판단 및 결론').slice(0, 48000);
    const paras = verdict.split(/\n+/).map(function (item) { return item.trim(); }).filter(Boolean);
    const med = paras.filter(function (p) {
      return p.length > 40 && /의학적 소견|판단된다|인정\s*된다|인정되지|인과|부담|합병증/.test(p) && !/^가\.\s*우리 위원회에서/.test(p);
    }).pop() || paras.filter(function (p) { return p.length > 40; }).pop() || paras[paras.length - 1] || '';
    const blob = order + ' ' + verdict;
    return {
      order: order,
      verdict: verdict,
      reason_line: reasonLine(med || verdict || order),
      reason_codes: extractReasonCodes(blob),
      document_sections: sections,
      major_content_text: sections.map(function (item) { return '[' + item.heading + ']\n' + item.text; }).join('\n\n').slice(0, 120000)
    };
  }
  function ownFailCodes(k) {
    return (k && k.conditions || []).filter(function (c) {
      return c && c.code && c.result === 'fail';
    }).map(function (c) { return c.code; });
  }
  function tallyCodes(lists) {
    const map = Object.create(null);
    (lists || []).forEach(function (codes) {
      (codes || []).forEach(function (c) {
        map[c] = (map[c] || 0) + 1;
      });
    });
    return Object.keys(map).map(function (code) {
      return { code: code, label: reasonCodeLabel(code), n: map[code] };
    }).sort(function (a, b) { return b.n - a.n; });
  }
  function rowReasonCodes(r) {
    if (r && r.reason_codes && r.reason_codes.length) return r.reason_codes;
    return extractReasonCodes([r && r.reason_line, r && r.reason, r && r.issue, r && r.title].join(' '), r && r.result);
  }
  function summarizeReasons(rows) {
    const deny = [], approve = [];
    (rows || []).forEach(function (r) {
      const f = publicFavorable(r);
      const codes = rowReasonCodes(r);
      if (f === true) approve.push(codes);
      else if (f === false) deny.push(codes);
    });
    return {
      denyN: deny.length,
      approveN: approve.length,
      denyTop: tallyCodes(deny).slice(0, 4),
      approveTop: tallyCodes(approve).slice(0, 4)
    };
  }
  function topReasonText(top, n, side) {
    if (!n) return '';
    if (!top || !top.length) return side + ' ' + n + '건 · 이유 칸이 아직 없습니다';
    const bits = top.slice(0, 3).map(function (x) { return x.label + ' ' + x.n + '건'; });
    return side + ' ' + n + '건의 이유: ' + bits.join(', ');
  }
  function caseReasonBrief(target, ownCases, publicRows) {
    const sim = similarCases(target, ownCases || []);
    const pubRows = publicMatch(target, publicRows || []);
    const pub = publicStats(target, publicRows || []);
    const ownFail = [];
    (sim.items || []).forEach(function (k) {
      if (isDecided(k) === '불승인') ownFail.push(ownFailCodes(k));
    });
    const ownWhy = tallyCodes(ownFail).slice(0, 3);
    const reasons = summarizeReasons(pubRows);
    const lines = [];
    lines.push(similarPanelText(sim));
    if (ownWhy.length) lines.push('자체 불승인 칸: ' + ownWhy.map(function (x) { return x.label + ' ' + x.n + '건'; }).join(', '));
    lines.push(publicPanelText(pub));
    const denyLine = topReasonText(reasons.denyTop, reasons.denyN, '불인정·기각');
    const okLine = topReasonText(reasons.approveTop, reasons.approveN, '인정·취소');
    if (denyLine) lines.push(denyLine);
    if (okLine) lines.push(okLine);
    if (sim.n < 5 && pub.listed < 5) {
      lines.push('표본이 적습니다. 직력·부위·작업 동작을 받아 칸을 채우는 것이 먼저입니다.');
    } else if (reasons.denyTop[0]) {
      lines.push('상담에서 먼저 확인할 칸: ' + reasons.denyTop[0].label + '. 이 손님 결과가 아닙니다.');
    }
    const lessons = matchLessons(target, (publicRows || []).map(lessonFromPublic).filter(Boolean).concat(
      (ownCases || []).map(lessonFromCase).filter(Boolean)
    ));
    const details = lessons.slice(0, 5).map(function (L) {
      return {
        side: L.side,
        origin: L.origin,
        title: [L.disease_group, L.body_part, L.occupation].filter(Boolean).join(' · '),
        why: L.side === 'win' ? (L.why_win || L.why) : (L.why_lose || L.why),
        codes: L.reason_codes || [],
        watch: L.watch || ''
      };
    }).filter(function (d) { return d.why; });
    if (details.length) {
      details.slice(0, 3).forEach(function (d) {
        lines.push((d.side === 'win' ? '이긴 이유 · ' : '진 이유 · ') + d.title + ': ' + d.why);
      });
    }
    return {
      own: sim,
      pub: pub,
      reasons: reasons,
      ownWhy: ownWhy,
      details: details,
      lines: lines,
      text: lines.join('\n'),
      caption: '공개·자체 표본의 이유입니다. 이 손님 예측이 아닙니다.'
    };
  }

  const LESSON_V = 1;
  function lessonSide(decision, layer) {
    const t = String(decision || '');
    if (layer === 'court' && !/승소|패소/.test(t)) return 'other';
    if (/일부/.test(t)) return 'partial';
    if (/불인정|불승인|기각|각하|취하|패소/.test(t)) return 'lose';
    if (/인정|승인|취소|인용|승소/.test(t)) return 'win';
    return 'other';
  }
  function tenureBand(y) {
    if (y == null || y === '') return '';
    const n = Number(y);
    if (!Number.isFinite(n)) return '';
    if (n < 5) return '0-4';
    if (n < 10) return '5-9';
    return '10+';
  }
  function codesToWhy(codes, side) {
    const labels = (codes || []).map(reasonCodeLabel);
    if (!labels.length) return '';
    if (side === 'win') return '통과·인정 칸: ' + labels.join(', ');
    if (side === 'lose') return '탈락 칸: ' + labels.join(', ');
    return labels.join(', ');
  }
  function lessonWatch(codes, side) {
    if (side === 'lose' && codes && codes[0]) return '착수 때 먼저 볼 칸: ' + reasonCodeLabel(codes[0]);
    if (side === 'win' && codes && codes[0]) return '같은 키에서 통과했던 칸: ' + reasonCodeLabel(codes[0]);
    return '';
  }
  function lessonFromCase(k) {
    if (!k) return null;
    const decision = k.decision || '';
    if (!decision && !(k.whyNote || (k.conditions || []).length)) return null;
    const side = lessonSide(decision, 'own');
    const fail = ownFailCodes(k);
    const pass = (k.conditions || []).filter(function (c) { return c && c.result === 'pass'; }).map(function (c) { return c.code; });
    const codes = fail.length ? fail : (k.reason_codes || []);
    const why = String(k.whyNote || '').slice(0, 240);
    return {
      v: LESSON_V,
      origin: 'own',
      source_id: k.caseNo || k.id || '',
      layer: 'own',
      year: String(k.decisionOn || k.decisionKnownAt || k.createdAt || '').slice(0, 4),
      disease_group: k.diseaseGroup || '',
      body_part: k.bodyPart || '',
      occupation: k.occupationSnapshot || '',
      tenure_years: k.tenureYears == null ? '' : k.tenureYears,
      tenure_band: tenureBand(k.tenureYears),
      benefit_type: '',
      decision: decision,
      side: side,
      reason_codes: codes,
      conditions: k.conditions || [],
      why: why,
      why_win: side === 'win' ? (why || codesToWhy(pass.length ? pass : codes, 'win')) : '',
      why_lose: side === 'lose' ? (why || codesToWhy(fail, 'lose')) : '',
      watch: lessonWatch(fail.length ? fail : codes, side),
      url: '',
      license: 'office-analysis',
      updated_at: ''
    };
  }
  function lessonFromPublic(r) {
    if (!r) return null;
    const decision = r.result || r.decision || '';
    const side = lessonSide(decision, r.layer || '');
    const codes = rowReasonCodes(r);
    const why = String(r.reason_line || r.why || '').slice(0, 240);
    if (side === 'other' && !why && !codes.length) return null;
    return {
      v: LESSON_V,
      origin: r.layer || r.origin || 'public',
      source_id: r.source_id || r.case_no || '',
      layer: r.layer || '',
      year: String(r.year || r.decided_on || '').slice(0, 4),
      disease_group: r.disease_group || diseaseFromText([r.title, r.disease_type, r.disease_name].join(' ')),
      body_part: r.body_part || bodyFromText([r.title, r.disease_name, r.reason_line].join(' ')),
      occupation: r.occupation || r.occupation_text || '',
      tenure_years: '',
      tenure_band: '',
      benefit_type: r.benefit_type || '',
      decision: decision,
      side: side,
      reason_codes: codes,
      conditions: [],
      why: why,
      why_win: side === 'win' ? why : '',
      why_lose: side === 'lose' ? why : '',
      watch: lessonWatch(codes, side),
      url: r.url || '',
      license: r.license || '',
      updated_at: r.fetched_at || ''
    };
  }
  function matchLessons(target, lessons) {
    const d = (target && target.diseaseGroup) || '';
    const body = (target && target.bodyPart) || '';
    const job = (target && target.occupationSnapshot) || '';
    return (lessons || []).filter(function (L) {
      if (!L) return false;
      if (d && L.disease_group && L.disease_group !== d) return false;
      if (body) {
        const b = L.body_part || bodyFromText(L.why + ' ' + L.why_lose + ' ' + L.why_win);
        if (b && b !== body) return false;
      }
      if (job && L.occupation && L.occupation !== job) return false;
      return !!(L.why_win || L.why_lose || (L.reason_codes && L.reason_codes.length));
    });
  }
  function lessonToPrompt(L) {
    if (!L) return '';
    const bits = [
      L.origin, L.year, L.disease_group, L.body_part, L.occupation,
      L.decision,
      L.side === 'win' ? '유리' : L.side === 'lose' ? '불리' : L.side
    ];
    if (L.reason_codes && L.reason_codes.length) bits.push('코드 ' + L.reason_codes.join(','));
    if (L.why_win) bits.push('이긴 이유: ' + L.why_win);
    if (L.why_lose) bits.push('진 이유: ' + L.why_lose);
    if (L.watch) bits.push(L.watch);
    return bits.filter(Boolean).join(' · ');
  }
  function lessonPack(target, lessons, limit) {
    const hit = matchLessons(target, lessons || []);
    const n = limit == null ? 12 : limit;
    const items = hit.slice(0, n);
    return {
      schema: 'chiyu.lesson.v1',
      matched: hit.length,
      items: items,
      prompt: items.map(lessonToPrompt).join('\n'),
      note: '이 줄은 과거 표본의 이유입니다. 이 손님 예측이 아닙니다. 이름·연락처·경위는 없습니다.'
    };
  }

  function bodyFromText(s) {
    const t = String(s || '');
    if (/어깨|회전근|견관절/.test(t)) return '어깨';
    if (/허리|요추|요통|디스크/.test(t)) return '허리';
    if (/무릎|슬관절/.test(t)) return '무릎';
    if (/손목|수근/.test(t)) return '손목';
    if (/난청|청력|귀/.test(t)) return '귀';
    return '';
  }
  function diseaseFromText(s) {
    const t = String(s || '');
    if (/난청|청력/.test(t)) return '소음성 난청';
    if (/근골격|회전근|디스크|손목터널|요추|경추|무릎|어깨|허리/.test(t)) return '근골격계';
    if (/진폐|석면|COPD|만성폐쇄/.test(t)) return '진폐·폐질환';
    if (/뇌경색|뇌출혈|심근|과로|뇌심|뇌혈관|심장/.test(t)) return '뇌·심혈관';
    if (/암|백혈병|중피종/.test(t)) return '직업성 암';
    if (/출퇴근/.test(t)) return '출퇴근재해';
    return '';
  }
  function publicFavorable(r) {
    const t = String((r && r.result) || '');
    const layer = (r && r.layer) || '';
    if (/일부/.test(t)) return null;
    if (layer === 'court') {
      if (/패소/.test(t)) return false;
      if (/승소/.test(t)) return true;
      return null;
    }
    if (/불인정|불승인/.test(t)) return false;
    if (/기각|각하|취하/.test(t)) return false;
    if (/취소|인용|인정|승인/.test(t)) return true;
    return null;
  }
  function publicMatch(target, rows) {
    const d = (target && target.diseaseGroup) || '';
    const body = (target && target.bodyPart) || '';
    return (rows || []).filter(function (r) {
      const blob = String(r.title || '') + String(r.disease_group || '') + String(r.issue || '') + String(r.body_part || '');
      const dg = r.disease_group || diseaseFromText(blob);
      if (d && dg && dg !== d) return false;
      if (body) {
        const b = r.body_part || bodyFromText(blob);
        if (b && b !== body) return false;
        if (!b && blob.indexOf(body) < 0) return false;
      }
      return true;
    });
  }
  function publicStats(target, rows) {
    const list = publicMatch(target, rows);
    let fav = 0, unfav = 0, unk = 0;
    list.forEach(function (r) {
      const f = publicFavorable(r);
      if (f === true) fav += 1;
      else if (f === false) unfav += 1;
      else unk += 1;
    });
    const n = fav + unfav;
    return {
      n: n,
      listed: list.length,
      favorable: fav,
      unfavorable: unfav,
      unknown: unk,
      showRate: n >= 5,
      items: list.slice(0, 8),
      caption: '공단 질병판정서·법제처 재결·판례 표본입니다. 전국 승인률이 아니고, 이 손님 예측이 아닙니다.'
    };
  }
  function stripTags(s) {
    return String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function parseJilbyungListHtml(html) {
    const rows = [];
    const seen = Object.create(null);
    const trs = String(html || '').match(/<tr[\s\S]*?<\/tr>/gi) || [];
    for (let i = 0; i < trs.length; i++) {
      const tr = trs[i];
      if (/<th/i.test(tr)) continue;
      const idm = tr.match(/goViewNew\('(\d+)'\)/) || tr.match(/goView\('(\d+)'\)/);
      if (!idm) continue;
      const source_id = idm[1];
      if (seen[source_id]) continue;
      seen[source_id] = true;
      const commented = (tr.match(/<!--([\s\S]*?)-->/) || [])[1] || '';
      const case_no = (commented.match(/([가-힣]+-\d{4}\s*판정\s*제\s*\d+\s*호)/) || [])[1] || '';
      const disease_type = (commented.match(/<td class="text-left">\s*([^<]*질환[^<]*)/) || [])[1] || '';
      const vis = tr.replace(/<!--[\s\S]*?-->/g, '');
      const tds = [];
      vis.replace(/<td[^>]*>([\s\S]*?)<\/td>/gi, function (_, inner) {
        tds.push(stripTags(inner));
        return '';
      });
      const title = tds[1] || '';
      const result = tds[2] || '';
      const year = tds[3] || '';
      if (!title || title === '자료보기') continue;
      rows.push({
        source_id: source_id,
        title: title,
        result: result,
        year: year,
        case_no: case_no,
        disease_type: String(disease_type).trim()
      });
    }
    return rows;
  }
  function jilbyungLastPage(html) {
    let max = 1;
    const re = /pageIndex=(\d+)/g;
    let m;
    while ((m = re.exec(String(html || '')))) {
      const n = Number(m[1]);
      if (n > max) max = n;
    }
    return max;
  }
  const comwelLastPage = jilbyungLastPage;
  function parseSimsaListHtml(html) {
    return parseJilbyungListHtml(html);
  }
  function parseSanjaeCourtListHtml(html) {
    const rows = [];
    const seen = Object.create(null);
    const trs = String(html || '').match(/<tr[\s\S]*?<\/tr>/gi) || [];
    for (let i = 0; i < trs.length; i++) {
      const tr = trs[i];
      if (/<th/i.test(tr)) continue;
      const idm = tr.match(/goView\('([^']+)'\)/);
      if (!idm) continue;
      const source_id = idm[1];
      if (seen[source_id]) continue;
      seen[source_id] = true;
      const commented = (tr.match(/<!--([\s\S]*?)-->/) || [])[1] || '';
      const disease_name = stripTags(commented);
      const vis = tr.replace(/<!--[\s\S]*?-->/g, '');
      const tds = [];
      vis.replace(/<td[^>]*>([\s\S]*?)<\/td>/gi, function (_, inner) {
        tds.push(stripTags(inner));
        return '';
      });
      const disease_type = tds[1] || '';
      const courtCell = tds[2] || '';
      const title = tds[3] || '';
      const instance = tds[4] || '';
      const case_no = (courtCell.match(/\[([^\]]+)\]/) || [])[1] || '';
      const court = courtCell.replace(/\[[^\]]+\]/g, '').trim();
      if (!title) continue;
      rows.push({
        source_id: source_id,
        title: title,
        result: '',
        year: (case_no.match(/^(20\d{2})/) || [])[1] || '',
        case_no: case_no,
        court: court,
        instance: instance,
        disease_type: disease_type,
        disease_name: disease_name
      });
    }
    return rows;
  }
  const APPEAL_LAYERS = [
    { id: 'jilbyung', label: '질판위', short: '질병판정', role: '업무상 질병은 7인 위원회가 인정·불인정을 가른다. 결정서에 이유가 붙는다.', site: 'https://jilbyungcase.comwel.or.kr/', siteLabel: '질병판정서' },
    { id: 'simsa', label: '심사', short: '심사결정', role: '불승인 후 1차 불복. 원처분 취소·기각·각하.', site: 'https://simsacase.comwel.or.kr/', siteLabel: '심사결정서' },
    { id: 'jaesim', label: '재심사', short: '재결', role: '심사 다음, 또는 바로 재심사위원회.', site: 'https://www.iaciac.go.kr/adjudication/main.do', siteLabel: '재결 검색' },
    { id: 'court', label: '소송', short: '판결', role: '행정소송. 목록은 사건번호·원문이고 승패 칸은 사이트에 없다.', site: 'https://sanjaecase.comwel.or.kr/', siteLabel: '산재판례' }
  ];
  function layerRate(rows, layer) {
    const list = (rows || []).filter(function (r) { return (r.layer || '') === layer; });
    let fav = 0, unfav = 0, unk = 0;
    list.forEach(function (r) {
      const f = publicFavorable(r);
      if (f === true) fav += 1;
      else if (f === false) unfav += 1;
      else unk += 1;
    });
    const n = fav + unfav;
    const showRate = n >= 5;
    const winPct = showRate ? Math.round(fav / n * 100) : null;
    const failPct = showRate ? Math.round(unfav / n * 100) : null;
    const meta = APPEAL_LAYERS.filter(function (x) { return x.id === layer; })[0] || { id: layer, label: layer };
    return {
      id: layer,
      label: meta.label,
      short: meta.short || meta.label,
      role: meta.role || '',
      site: meta.site || '',
      siteLabel: meta.siteLabel || '',
      listed: list.length,
      n: n,
      favorable: fav,
      unfavorable: unfav,
      unknown: unk,
      showRate: showRate,
      winPct: winPct,
      failPct: failPct,
      caption: layer === 'court'
        ? '판결 목록은 사건명·원문입니다. 승패를 이 숫자로 단정하지 않습니다.'
        : '공단·법제처가 공개한 표본입니다. 전국 승인률이 아니고, 이 손님 예측이 아닙니다.'
    };
  }
  function appealLayerRates(rows) {
    return APPEAL_LAYERS.map(function (L) { return layerRate(rows, L.id); });
  }
  function layerRateText(st) {
    if (!st || !st.listed) return st && st.label ? st.label + ' 목록이 아직 없습니다' : '목록이 없습니다';
    if (!st.n) return st.label + ' ' + st.listed + '건 · 결과 칸이 없어 비율은 계산 불가';
    if (st.showRate) return st.label + ' 표본 ' + st.n + '건 · 인정·취소 ' + st.winPct + '% · 불인정·기각 ' + st.failPct + '%';
    return st.label + ' 표본 ' + st.n + '건 (인정·취소 ' + st.favorable + ' · 불인정·기각 ' + st.unfavorable + ')';
  }
  function raiseOddsTips() {
    return [
      { when: '질판위 전', do: '특진·직력(년)·작업내용·영상을 칸에 남긴다. 근골은 MSK 다섯 코드(직력·인지·직종·신체부담·퇴행성)가 비면 위원회가 볼 자료가 없다.' },
      { when: '결정서', do: '승인·불승인 이유를 그대로 옮긴다. 나중에 심사에서 메울 칸이 이 문장이다.' },
      { when: '불승인 직후', do: '있음을 안 날부터 90일. 심사·재심사·소송 셋을 같이 열어 두고, 기한을 놓치면 길이 끊긴다.' },
      { when: '심사·재심사', do: '목표는 원처분 취소다. 공개 표본에서 같은 상병·부위가 기각으로 많이 가면, 그 쟁점(작업력·의학적 판단)을 먼저 보강한다. 이 손님 승소 예측은 하지 않는다.' },
      { when: '소송', do: '사건번호로 산재판례 원문을 연다. 목록만으로 승패 비율을 그리지 않는다.' }
    ];
  }
  function archiveHay(r) {
    return [
      r.layer, r.source, r.title, r.case_no, r.disease_group, r.disease_name,
      r.disease_type, r.body_part, r.issue, r.result, r.occupation,
      r.benefit_type, r.year, r.decided_on
    ].map(function (x) { return x == null ? '' : String(x); }).join(' ');
  }
  function ownToArchiveRows(cases) {
    return (cases || []).map(function (k) {
      return {
        layer: 'own',
        source: 'office',
        source_id: k.caseNo || k.id || '',
        caseId: k.id || '',
        title: [k.diseaseGroup, k.bodyPart, k.occupationSnapshot].filter(Boolean).join(' · '),
        result: k.decision || k.progressLabel || k.status || '',
        disease_group: k.diseaseGroup || '',
        body_part: k.bodyPart || '',
        occupation: k.occupationSnapshot || '',
        decided_on: k.decisionOn || '',
        year: String(k.decisionOn || '').slice(0, 4),
        case_no: k.caseNo || '',
        url: '',
        conditions: k.conditions || []
      };
    });
  }
  function searchArchive(rows, opts) {
    opts = opts || {};
    const tokens = String(opts.q || '').trim().split(/\s+/).filter(Boolean);
    const layer = opts.layer || '';
    const result = opts.result || '';
    const disease = opts.disease_group || '';
    const body = opts.body_part || '';
    const list = (rows || []).filter(function (r) {
      if (layer && String(r.layer || '') !== layer) return false;
      if (result && String(r.result || '') !== result) return false;
      const hay = archiveHay(r);
      if (disease) {
        const dg = r.disease_group || diseaseFromText(hay);
        if (dg && dg !== disease) return false;
        if (!dg && hay.indexOf(disease) < 0) return false;
      }
      if (body) {
        const b = r.body_part || bodyFromText(hay);
        if (b && b !== body) return false;
        if (!b && hay.indexOf(body) < 0) return false;
      }
      for (let i = 0; i < tokens.length; i++) {
        if (hay.indexOf(tokens[i]) < 0) return false;
      }
      return true;
    }).slice().sort(function (a, b) {
      return String(b.decided_on || b.year || '').localeCompare(String(a.decided_on || a.year || ''));
    });
    const limit = opts.limit == null ? 50 : opts.limit;
    const offset = opts.offset || 0;
    return { total: list.length, items: list.slice(offset, offset + limit), offset: offset, limit: limit };
  }
  function publicPanelText(st) {
    if (!st || !st.listed) return '같은 키의 공개 판례가 없습니다';
    if (!st.n) return '공개 ' + st.listed + '건 · 결과 칸이 없어 비율은 계산 불가';
    if (st.showRate) {
      const p = Math.round(st.favorable / st.n * 100);
      return '공개 표본 ' + st.n + '건 중 인정·취소 ' + st.favorable + ' (' + p + '%)';
    }
    return '공개 표본 ' + st.n + '건 (인정·취소 ' + st.favorable + ' · 불인정·기각 ' + st.unfavorable + ')';
  }
  function nextStepGuide(k) {
    const pipe = processActiveIndex(k);
    const steps = pipe.steps;
    const now = steps[pipe.active];
    const next = steps[pipe.active + 1] || null;
    const blob = String((k && k.decision) || '') + String((k && k.progressLabel) || '') + String((k && k.situation) || '');
    let doNow = '다음 단계는 ' + (next || '처분 이후 장해·재요양 검토') + '입니다.';
    if (/불승인/.test(blob) && k && k.decisionKnownAt) {
      doNow = '불승인입니다. 있음을 안 날부터 90일 안에 심사청구 여부를 정하세요.';
    } else if (now === '특진') doNow = '특진 일정과 진찰요구서 회신을 확인하고 결과를 칸에 남기세요.';
    else if (now === '질판위') doNow = '질판위 심의일·출석·의견서를 확인하세요.';
    else if (now === '접수') doNow = '공단 접수번호·지사·보완 요청을 적어두세요.';
    else if (now === '약정완료') doNow = '위임 서류와 직력·부위 숫자를 받아 접수 준비를 하세요.';
    else if (now === '조사') doNow = '공단 조사·재해조사서를 확인하고 보완 자료가 있는지 봅니다.';
    else if (!next) doNow = '처분 이후면 장해·재요양 검토일을 후속으로 잡습니다.';
    return { steps: steps, active: pipe.active, now: now, next: next, doNow: doNow };
  }

  function isCommercialUsage(usage) {
    const t = String(usage || '');
    if (!t.trim()) return false;
    if (/행정|공공/.test(t) && !/상업/.test(t)) return false;
    return /상업|일반/.test(t);
  }
  function recommendPool(spots) {
    return (spots || []).filter(function (s) { return isCommercialUsage(s.usage); });
  }
  function isStaleAsOf(iso, today) {
    if (!iso) return true;
    const d = dday(addDays(iso, STALE_DAYS), today);
    return d != null && d < 0;
  }
  function haversineKm(a, b) {
    if (!a || !b || a.lat == null || b.lat == null) return null;
    const R = 6371, toR = Math.PI / 180;
    const dLat = (b.lat - a.lat) * toR, dLng = (b.lng - a.lng) * toR;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function scoreSpot(s, center) {
    let sc = 0;
    if (s.faces) sc += Math.min(3, Number(s.faces)) * 0.15;
    if (s.price && s.price > 0 && s.price < 80000) sc += 0.15;
    const km = center ? haversineKm(center, s) : null;
    if (km != null) sc += Math.max(0, 0.4 - km * 0.05);
    if (s.dataAsOf && !isStaleAsOf(s.dataAsOf)) sc += 0.1;
    return sc;
  }
  function slateWhy(s, rank) {
    const bits = [];
    if (isCommercialUsage(s.usage)) bits.push('상업용이라 이번 달에 신청할 수 있습니다');
    if (s.faces) bits.push((s.faces) + '면');
    if (s.price) bits.push('부착 ' + Number(s.price).toLocaleString('ko-KR') + '원');
    if (s.dataAsOf) bits.push('데이터 기준일 ' + s.dataAsOf);
    if (rank === 0) return '왜 1순위인가 · ' + (bits.join(', ') || s.name);
    return '같은 권역 다음 자리 · ' + (bits.join(', ') || s.name);
  }
  function buildSlate(opts) {
    opts = opts || {};
    const spots = recommendPool(opts.spots || []);
    const center = opts.center || null;
    const radiusKm = opts.radiusKm == null ? 1 : opts.radiusKm;
    const sigungu = opts.sigungu || '';
    let pool = spots.filter(function (s) { return s.lat && s.lng; });
    if (sigungu) {
      pool = pool.filter(function (s) { return String(s.sigungu || '').includes(sigungu) || String(s.sido || '').includes(sigungu); });
    }
    if (center && radiusKm) {
      pool = pool.filter(function (s) {
        const km = haversineKm(center, s);
        return km != null && km <= radiusKm;
      });
    }
    pool = pool.slice().sort(function (a, b) { return scoreSpot(b, center) - scoreSpot(a, center); });
    const top = pool.slice(0, 3);
    const ranks = ['1순위', '예비A', '예비B'];
    return {
      id: opts.id || 'SLATE',
      region: opts.region || sigungu || '권역',
      status: '미신청',
      dataAsOf: top.map(function (s) { return s.dataAsOf; }).filter(Boolean)[0] || opts.dataAsOf || '',
      items: top.map(function (s, i) {
        return {
          rank: ranks[i],
          spotId: s.id,
          name: s.name,
          usage: s.usage,
          price: s.price,
          faces: s.faces,
          lat: s.lat,
          lng: s.lng,
          dataAsOf: s.dataAsOf || '',
          roadview: roadviewUrl(s.lat, s.lng),
          why: slateWhy(s, i)
        };
      })
    };
  }
  function roadviewUrl(lat, lng) {
    if (lat == null || lng == null) return '';
    return 'https://map.kakao.com/link/roadview/' + lat + ',' + lng;
  }
  function slateLocked(slate) {
    return !!(slate && slate.status === '게시중');
  }
  function maybeRebuildSlate(existing, next, opts) {
    if (slateLocked(existing) && !(opts && opts.force)) return existing;
    return next;
  }
  function promoteOnFail(slate, reason) {
    if (!slate || !slate.items || slate.items.length < 2) return slate;
    const dropped = Object.assign({}, slate.items[0]);
    const rest = slate.items.slice(1);
    const ranks = ['1순위', '예비A', '예비B'];
    return Object.assign({}, slate, {
      status: '탈락→예비 승계',
      failReason: reason || '탈락',
      dropped: dropped,
      items: rest.map(function (it, i) {
        return Object.assign({}, it, { rank: ranks[i] || ('예비' + (i + 1)) });
      }),
      campaignCode: null
    });
  }

  return {
    CHANNELS: CHANNELS,
    CHANNEL_PRIMARY: CHANNEL_PRIMARY,
    MSK_CODES: MSK_CODES,
    DISEASE_SHEETS: DISEASE_SHEETS,
    INDEX_SHEET: INDEX_SHEET,
    SMALL_N: SMALL_N,
    APPEAL_DAYS: APPEAL_DAYS,
    FORBIDDEN_ANALYSIS_KEYS: FORBIDDEN_ANALYSIS_KEYS,
    normalizeBodyPart: normalizeBodyPart,
    normalizeChannel: normalizeChannel,
    funnelFromProgress: funnelFromProgress,
    maskRrn: maskRrn,
    addDays: addDays,
    dday: dday,
    appealDueFromKnown: appealDueFromKnown,
    appealInfo: appealInfo,
    importWorkbook: importWorkbook,
    analysisExport: analysisExport,
    analysisForbiddenFields: analysisForbiddenFields,
    mskCodesRequired: mskCodesRequired,
    mskCodesComplete: mskCodesComplete,
    processSteps: processSteps,
    processActiveIndex: processActiveIndex,
    similarCases: similarCases,
    similarPanelText: similarPanelText,
    isDecided: isDecided,
    REASON_CODES: REASON_CODES,
    extractReasonCodes: extractReasonCodes,
    reasonCodeLabel: reasonCodeLabel,
    reasonLine: reasonLine,
    parseJilbyungVerdictHtml: parseJilbyungVerdictHtml,
    ownFailCodes: ownFailCodes,
    summarizeReasons: summarizeReasons,
    caseReasonBrief: caseReasonBrief,
    lessonFromCase: lessonFromCase,
    lessonFromPublic: lessonFromPublic,
    matchLessons: matchLessons,
    lessonToPrompt: lessonToPrompt,
    lessonPack: lessonPack,
    lessonSide: lessonSide,
    LESSON_V: LESSON_V,
    publicMatch: publicMatch,
    publicStats: publicStats,
    publicPanelText: publicPanelText,
    publicFavorable: publicFavorable,
    parseJilbyungListHtml: parseJilbyungListHtml,
    parseSimsaListHtml: parseSimsaListHtml,
    parseSanjaeCourtListHtml: parseSanjaeCourtListHtml,
    jilbyungLastPage: jilbyungLastPage,
    comwelLastPage: comwelLastPage,
    APPEAL_LAYERS: APPEAL_LAYERS,
    layerRate: layerRate,
    appealLayerRates: appealLayerRates,
    layerRateText: layerRateText,
    raiseOddsTips: raiseOddsTips,
    ownToArchiveRows: ownToArchiveRows,
    searchArchive: searchArchive,
    nextStepGuide: nextStepGuide,
    bodyFromText: bodyFromText,
    diseaseFromText: diseaseFromText,
    isCommercialUsage: isCommercialUsage,
    recommendPool: recommendPool,
    isStaleAsOf: isStaleAsOf,
    buildSlate: buildSlate,
    slateLocked: slateLocked,
    maybeRebuildSlate: maybeRebuildSlate,
    promoteOnFail: promoteOnFail,
    roadviewUrl: roadviewUrl,
    haversineKm: haversineKm
  };
}));
