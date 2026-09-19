(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const number = new Intl.NumberFormat('ko-KR');
  const won = new Intl.NumberFormat('ko-KR', { style: 'currency', currency: 'KRW', maximumFractionDigits: 0 });
  const embedded = new URLSearchParams(location.search).get('embedded') === '1';
  const requestedTab = new URLSearchParams(location.search).get('tab');
  const initialTab = ['today', 'analysis', 'knowledge', 'ads', 'performance', 'operations', 'algorithms', 'archive'].includes(requestedTab || '') ? requestedTab : 'today';
  document.body.classList.toggle('embedded', embedded);
  document.body.classList.toggle('knowledge-embed', embedded && initialTab === 'knowledge');
  if (embedded) {
    const appMain = $('.app-main');
    const commandBar = $('.command-bar');
    const tabs = $('.subtabs');
    if (appMain && commandBar && tabs) appMain.insertBefore(tabs, commandBar);
  }

  const state = {
    section: 'marketing',
    tab: initialTab,
    view: 'all',
    grade: 'all',
    competition: 'all',
    query: '',
    sort: 'score',
    direction: 'desc',
    page: 1,
    pages: 1,
    limit: 50,
    rows: [],
    liveRows: [],
    total: 0,
    selected: null,
    selectedKeywords: new Map(),
    source: null,
    knowledge: null,
    knowledgeCategory: 'overlap',
    adPlan: null,
    adCopy: null,
    pendingAdAction: 'keywords',
    performance: null,
    selectedPerformance: new Set(),
    pendingPause: null,
    algorithms: [],
    algorithmCategory: '전체',
    algorithmQuery: '',
    lastJobState: '',
    settingsStatus: null,
  };

  // 출처 배너는 표·목록이 어느 산출물에서 나왔는지 말해 주는 것이라 그 표를 그리는 탭에서만 띄운다.
  // 오늘 탭에는 자체 안내(#today-demo)가 따로 있어 겹치면 서로 다른 말을 하는 배너가 둘이 된다.
  const SOURCE_NOTICE_TABS = ['analysis', 'knowledge', 'performance'];

  const knowledgeQueueMeta = {
    overlap: { label: '교차 노출', title: '교차 노출 질문이 없습니다.', description: '통합검색과 지식iN 내부검색에 함께 나타난 질문만 모으는 큐입니다.', source: '통합검색 + 내부검색', criterion: '두 검색면 동시 노출', next: '우선 답변 후보 검토' },
    internal: { label: '지식iN 내부검색', title: '지식iN 내부검색 결과가 없습니다.', description: 'API HUB로 수집한 지식iN 질문을 검색어별로 확인하는 큐입니다.', source: '네이버 API HUB', criterion: '질문 제목·본문 일치', next: '키워드별 질문 선별' },
    few: { label: '무답변 기회', title: '무답변 기회가 없습니다.', description: '답변이 0–1개라 새 답변의 가치가 높은 질문만 모으는 큐입니다.', source: '지식iN 답변 수', criterion: '답변 0–1개', next: '답변 가치 검토' },
    total: { label: '통합검색 확인함', title: '통합검색 확인 대기가 없습니다.', description: '네이버 통합검색에서 직접 확인해 등록한 결과를 보관하는 수동 큐입니다.', source: '사람이 직접 확인', criterion: '수동 등록·확인 대기', next: '확인 결과 등록' },
  };

  const escapeHTML = (value) => String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');

  const fmt = (value) => value === null || value === undefined || value === '' ? '—' : number.format(Number(value));
  const fmtWon = (value) => value === null || value === undefined || value === '' ? '—' : won.format(Number(value));
  const shortIntent = (value) => String(value || '확인 필요').replace(/^\d_/, '').replace(/[()]/g, ' ');
  const gradeClass = (grade) => grade === 'S' || grade === 'A' ? 'good' : grade === '대형' ? 'warn' : 'muted';
  const actionClass = (action) => /우선|실행/.test(action) ? 'good' : /회피/.test(action) ? 'warn' : 'muted';
  // 표 안에서는 열 폭이 좁아 짧게 부른다. 뜻은 같고, 상세 패널에는 원래 이름이 뜬다.
  const CHANNEL_SHORT = { '광고+콘텐츠': '광고·글', '콘텐츠': '글' };
  const channelShort = (value) => CHANNEL_SHORT[String(value || '')] || value || '판정불가';
  // 채널 배정 — 광고로 살 것인가, 글로 먹을 것인가, 건너뛸 것인가
  const channelClass = (value) => {
    const text = String(value || '');
    if (text === '건너뜀') return 'warn';
    if (text === '판정불가' || !text) return 'muted';
    return 'good';
  };
  // 괴리 = 광고 경쟁 백분위 − 블로그 공급 백분위. 클수록 「돈은 몰리는데 글이 적다」
  const gapText = (value) => {
    if (value === null || value === undefined || value === '') return '—';
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return (n > 0 ? '+' : '') + n.toFixed(0);
  };
  const gapClass = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return 'muted';
    return n >= 25 ? 'good' : n <= -25 ? 'warn' : 'muted';
  };

  async function api(url, options = {}) {
    const response = await fetch(url, options);
    const body = await response.json().catch(() => ({ error: `응답을 읽지 못했습니다 (${response.status})` }));
    if (!response.ok) throw new Error(body.error || `요청 실패 (${response.status})`);
    return body;
  }

  function postAPI(url, body) {
    return api(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.CSRF_TOKEN || '' },
      body: JSON.stringify(body || {}),
    });
  }

  function toast(message, isError = false) {
    const node = $('#toast');
    node.textContent = message;
    node.classList.toggle('error', isError);
    node.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => node.classList.remove('show'), 3200);
  }

  function sourceNotice(source) {
    if (!source) return;
    state.source = source;
    const notice = $('#source-notice');
    notice.dataset.mode = source.mode;
    const updated = source.updated_at ? ` · ${source.updated_at.replace('T', ' ')} 갱신` : '';
    notice.textContent = `${source.label}${updated} — ${source.warning}`;
    // 문구를 채우는 쪽이 표시 여부까지 책임진다. 다른 탭에서 loadSummary·loadKeywords 가 다시 돌아도 배너가 되살아나면 안 된다.
    notice.hidden = !SOURCE_NOTICE_TABS.includes(state.tab);
    $('#freshness').textContent = source.updated_at ? `${source.updated_at.slice(5).replace('T', ' ')} 갱신` : source.label;
  }

  async function loadSummary() {
    try {
      const data = await api('/api/console/summary');
      $('#summary-total').textContent = number.format(data.total);
      $('#summary-recommended').textContent = number.format(data.recommended);
      $('#summary-priority').textContent = number.format(data.priority);
      $('#summary-hidden').textContent = number.format(data.hidden);
      $('#pipeline-tail').textContent = `검토 대기 ${number.format(data.priority)}`;
      sourceNotice(data.source);
    } catch (error) {
      toast(error.message, true);
    }
  }

  function keywordURL() {
    const params = new URLSearchParams({
      view: state.view,
      q: state.query,
      competition: state.competition,
      grade: state.grade,
      sort: state.sort,
      direction: state.direction,
      page: String(state.page),
      limit: String(state.limit),
    });
    return `/api/console/keywords?${params}`;
  }

  async function loadKeywords({ keepSelection = false } = {}) {
    const body = $('#keyword-rows');
    body.setAttribute('aria-busy', 'true');
    try {
      const data = await api(keywordURL());
      state.rows = data.rows;
      state.total = data.total;
      state.pages = data.pages;
      state.page = Math.min(data.page, data.pages);
      sourceNotice(data.source);
      if (!keepSelection || !state.rows.some((row) => row.키워드 === state.selected?.키워드)) {
        state.selected = state.rows[0] || null;
      }
      renderRows();
      renderPagination();
      renderDetail();
    } catch (error) {
      body.innerHTML = `<tr><td colspan="10" class="empty-row">${escapeHTML(error.message)}</td></tr>`;
      toast(error.message, true);
    } finally {
      body.removeAttribute('aria-busy');
    }
  }

  function renderRows() {
    const body = $('#keyword-rows');
    if (!state.rows.length) {
      body.innerHTML = '<tr><td colspan="10" class="empty-row">조건에 맞는 키워드가 없습니다.</td></tr>';
      $('#select-page').checked = false;
      $('#select-page').indeterminate = false;
      updateSelectionDock();
      return;
    }
    body.innerHTML = state.rows.map((row, index) => {
      const selected = row.키워드 === state.selected?.키워드;
      const picked = state.selectedKeywords.has(row.키워드);
      const sub = row.매칭질병 || row.매칭직종 || row.고객군 || row.검색표현 || row.추천등급 || '';
      return `<tr class="keyword-row${selected ? ' selected' : ''}" data-index="${index}" tabindex="0" aria-selected="${selected}">
        <td class="select-col"><input class="pick-keyword" type="checkbox" data-index="${index}" aria-label="${escapeHTML(row.키워드)} 광고 등록 선택" ${picked ? 'checked' : ''}></td>
        <td><span class="keyword-name">${escapeHTML(row.키워드)}</span><span class="keyword-sub">${escapeHTML(sub)}</span></td>
        <td class="num">${fmt(row.총검색량)}${row.검색량비고 ? '<span class="keyword-sub">미공개 포함</span>' : ''}</td>
        <td class="intent" title="${escapeHTML(shortIntent(row.검색의도).trim())}">${escapeHTML(shortIntent(row.검색의도))}</td>
        <td>${escapeHTML(row.경쟁정도 || '—')}</td>
        <td class="num">${fmtWon(row.예상CPC)}</td>
        <td class="num score">${fmt(row.기회점수)}</td>
        <td><span class="tag ${channelClass(row.채널)}" title="${escapeHTML(row.채널 ? `${row.채널}${row.채널사유 ? ` — ${row.채널사유}` : ''}` : '판정불가')}">${escapeHTML(channelShort(row.채널))}</span></td>
        <td class="num gap ${gapClass(row.괴리도)}" title="${escapeHTML(row.블로그문서수 ? `블로그 ${Number(row.블로그문서수).toLocaleString()}건` : '블로그 문서수 미확인')}">${gapText(row.괴리도)}</td>
        <td><span class="tag ${actionClass(row.행동)}">${escapeHTML(row.행동)}</span></td>
      </tr>`;
    }).join('');
    $$('.keyword-row', body).forEach((row) => {
      const select = () => {
        state.selected = state.rows[Number(row.dataset.index)];
        renderRows();
        renderDetail();
      };
      row.addEventListener('click', select);
      row.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          select();
        }
      });
    });
    $$('.pick-keyword', body).forEach((checkbox) => checkbox.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleKeyword(state.rows[Number(checkbox.dataset.index)], checkbox.checked);
    }));
    const pagePicked = state.rows.filter((row) => state.selectedKeywords.has(row.키워드)).length;
    $('#select-page').checked = Boolean(state.rows.length) && pagePicked === state.rows.length;
    $('#select-page').indeterminate = pagePicked > 0 && pagePicked < state.rows.length;
    updateSelectionDock();
  }

  function toggleKeyword(row, checked) {
    if (!row?.키워드) return;
    if (checked) state.selectedKeywords.set(row.키워드, row);
    else state.selectedKeywords.delete(row.키워드);
    updateSelectionDock();
    renderAdSelection();
  }

  function updateSelectionDock() {
    const rows = [...state.selectedKeywords.values()];
    const dock = $('#selection-dock');
    const visibleTab = state.tab === 'analysis' || state.tab === 'ads';
    dock.hidden = !rows.length || !visibleTab;
    $('#selected-count').textContent = number.format(rows.length);
    const volume = rows.reduce((sum, row) => sum + (Number(row.총검색량) || 0), 0);
    $('#selected-summary').textContent = rows.length
      ? `월간 수요 ${number.format(volume)}회 · 스크롤해도 이 실행 메뉴가 유지됩니다.`
      : '등록할 키워드를 체크하세요.';
  }

  function rationale(row) {
    const items = [];
    if (row.추천등급) items.push(`원본 점수 모델의 추천등급은 ${row.추천등급}입니다.`);
    if (row.검색의도) items.push(`검색 의도: ${shortIntent(row.검색의도).trim()}`);
    if (row.검색량비고) items.push(`검색량 일부가 비공개라 숫자의 불확실성이 있습니다.`);
    else if (row.총검색량 !== null) items.push(`월간 검색 수요 ${fmt(row.총검색량)}회가 공개돼 있습니다.`);
    if (row.예상CPC !== null) items.push(`예상 클릭비 ${fmtWon(row.예상CPC)}는 추정치이며 실제 낙찰가는 달라질 수 있습니다.`);
    return items.slice(0, 4);
  }

  function renderDetail() {
    const panel = $('#keyword-detail');
    const row = state.selected;
    if (!row) {
      panel.innerHTML = '<p class="detail-empty">키워드를 선택하면 근거를 표시합니다.</p>';
      return;
    }
    const score = Math.max(0, Math.min(100, Number(row.기회점수) || 0));
    const volumeSignal = Math.max(4, Math.min(100, Math.log10((Number(row.총검색량) || 1) + 1) / 5 * 100));
    const cpcSignal = Math.max(4, Math.min(100, (Number(row.예상CPC) || 0) / 10000 * 100));
    const reasons = rationale(row);
    const sourceLabel = row.매칭질병 || row.매칭직종 || row.고객군 || row.검색표현 || '';
    panel.innerHTML = `
      <h2 class="detail-title">${escapeHTML(row.키워드)}</h2>
      <p class="detail-state">기회 점수 <b>${fmt(row.기회점수)}</b> · ${escapeHTML(row.행동)}</p>
      <dl class="evidence-list">
        <div class="evidence-row"><dt>월간 수요</dt><dd>${fmt(row.총검색량)}회</dd></div>
        <div class="evidence-row"><dt>광고 경쟁</dt><dd>${escapeHTML(row.경쟁정도 || '미확인')}</dd></div>
        <div class="evidence-row"><dt>예상 클릭비</dt><dd>${fmtWon(row.예상CPC)}</dd></div>
        <div class="evidence-row"><dt>추천등급</dt><dd><span class="tag ${gradeClass(row.추천등급)}">${escapeHTML(row.추천등급 || '미분류')}</span></dd></div>
        <div class="evidence-row"><dt>채널</dt><dd><span class="tag ${channelClass(row.채널)}">${escapeHTML(row.채널 || '판정불가')}</span>${row.채널사유 ? `<span class="evidence-note">${escapeHTML(row.채널사유)}</span>` : ''}</dd></div>
        <div class="evidence-row"><dt>광고·블로그 괴리</dt><dd><b class="${gapClass(row.괴리도)}">${gapText(row.괴리도)}</b>${row.블로그문서수 ? `<span class="evidence-note">블로그 ${Number(row.블로그문서수).toLocaleString()}건${row.사분면 ? ` · ${escapeHTML(String(row.사분면).replace(/^\d_/, ''))}` : ''}</span>` : '<span class="evidence-note">블로그 문서수 미확인</span>'}</dd></div>
        ${sourceLabel ? `<div class="evidence-row"><dt>분류 근거</dt><dd>${escapeHTML(sourceLabel)}</dd></div>` : ''}
      </dl>
      <section class="signal-block" aria-labelledby="signal-title"><h3 id="signal-title">비교 신호</h3>
        <div class="signal"><span>기회 점수</span><progress class="signal-track" max="100" value="${score}" aria-label="기회 점수 ${score}%"></progress><b>${fmt(row.기회점수)}</b></div>
        <div class="signal"><span>검색 수요</span><progress class="signal-track" max="100" value="${volumeSignal}" aria-label="검색 수요 신호 ${Math.round(volumeSignal)}%"></progress><b>${fmt(row.총검색량)}</b></div>
        <div class="signal"><span>클릭 비용</span><progress class="signal-track" max="100" value="${cpcSignal}" aria-label="클릭 비용 신호 ${Math.round(cpcSignal)}%"></progress><b>${fmt(row.예상CPC)}</b></div>
      </section>
      <section class="reason-block" aria-labelledby="reason-title"><h3 id="reason-title">추천 근거와 한계</h3><ul class="reason-list">${reasons.map((item) => `<li>${escapeHTML(item)}</li>`).join('')}</ul></section>
      <div class="detail-actions"><button class="button primary" id="add-plan" type="button">검토 목록에 추가</button><button class="button quiet" id="copy-draft" type="button">콘텐츠 초안 복사</button></div>
      <details class="detail-note"><summary>산식과 원자료 보기</summary><p>등급과 기회점수는 GitHub 원본 scoring·analyze 모듈이 만든 리포트 값을 그대로 표시합니다. 화면에서 재계산하지 않습니다.</p><p>발견 깊이 ${fmt(row.발견깊이)} · 조회일 ${escapeHTML(row.조회일 || '미확인')} · 제외 사유 ${escapeHTML(row.제외사유 || '없음')}</p></details>`;
    $('#add-plan').addEventListener('click', () => addToReview(row));
    $('#copy-draft').addEventListener('click', () => copyDraft(row));
  }

  function addToReview(row) {
    const current = JSON.parse(localStorage.getItem('chiyu-review-list') || '[]');
    if (!current.some((item) => item.키워드 === row.키워드)) current.push(row);
    localStorage.setItem('chiyu-review-list', JSON.stringify(current));
    toast(`“${row.키워드}”을 검토 목록에 추가했습니다.`);
  }

  async function copyDraft(row) {
    const text = row.콘텐츠제안 || `${row.키워드} — 상담 전에 확인할 핵심 내용`;
    try {
      await navigator.clipboard.writeText(text);
      toast('콘텐츠 초안을 복사했습니다.');
    } catch {
      toast(`복사할 초안: ${text}`);
    }
  }

  function renderPagination() {
    const start = state.total ? (state.page - 1) * state.limit + 1 : 0;
    const end = Math.min(state.total, state.page * state.limit);
    $('#result-count').textContent = `${number.format(state.total)}개 · 현재 ${number.format(state.rows.length)}개 표시`;
    $('#pagination-label').textContent = `${number.format(state.total)}개 중 ${number.format(start)}–${number.format(end)}`;
    $('#page-label').textContent = `${number.format(state.page)} / ${number.format(state.pages)}`;
    $('#prev-page').disabled = state.page <= 1;
    $('#next-page').disabled = state.page >= state.pages;
  }

  async function searchLiveKeywords() {
    const query = $('#keyword-search').value.trim();
    if (!query) return toast('실시간 조회할 키워드를 입력하세요.', true);
    const button = $('#live-keyword-search');
    button.disabled = true;
    button.textContent = '조회 중…';
    switchTab('analysis');
    const panel = $('#live-keyword-results');
    panel.hidden = false;
    $('#live-keyword-rows').innerHTML = '<tr><td colspan="7" class="empty-row">네이버 검색광고 API를 호출하고 있습니다.</td></tr>';
    try {
      const data = await postAPI('/api/console/search/live', { kind: 'keywords', query });
      state.liveRows = data.rows || [];
      $('#live-keyword-meta').textContent = `${data.source.label} · ${number.format(data.total)}개 · API ${data.calls}회`;
      $('#live-keyword-rows').innerHTML = state.liveRows.length ? state.liveRows.map((row, index) => `
        <tr><td><input class="pick-live-keyword" data-index="${index}" type="checkbox" aria-label="${escapeHTML(row.키워드)} 선택" ${state.selectedKeywords.has(row.키워드) ? 'checked' : ''}></td>
        <td><b>${escapeHTML(row.키워드)}</b>${row.검색량비고 ? `<span class="keyword-sub">${escapeHTML(row.검색량비고)}</span>` : ''}</td>
        <td class="num">${fmt(row.총검색량)}</td><td class="num">${fmt(row.PC검색량)}</td><td class="num">${fmt(row.모바일검색량)}</td><td>${escapeHTML(row.경쟁정도 || '—')}</td><td class="num">${fmtWon(row.최소노출입찰가)}</td></tr>`).join('') : '<tr><td colspan="7" class="empty-row">실시간 검색 결과가 없습니다.</td></tr>';
      $$('.pick-live-keyword').forEach((checkbox) => checkbox.addEventListener('change', () => {
        const raw = state.liveRows[Number(checkbox.dataset.index)];
        toggleKeyword({ ...raw, 행동: '실시간 조회', 추천등급: '', 검색의도: '', 예상CPC: raw.최소노출입찰가 }, checkbox.checked);
      }));
      sourceNotice(data.source);
      panel.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    } catch (error) {
      $('#live-keyword-rows').innerHTML = `<tr><td colspan="7" class="empty-row">${escapeHTML(error.message)}</td></tr>`;
      toast(error.message, true);
    } finally {
      button.disabled = false;
      button.textContent = '실시간 조회';
    }
  }

  function draftText(draft) {
    if (!draft) return '';
    return [
      ...(draft.문단 || []),
      draft.근거,
      draft.준비물?.length ? `준비할 자료: ${draft.준비물.join(', ')}` : '',
      draft.맺음,
      draft.검토,
    ].filter(Boolean).join('\n\n');
  }

  function knowledgeRows() {
    return state.knowledge?.[state.knowledgeCategory] || [];
  }

  function renderKnowledge(rows = knowledgeRows(), label = '') {
    const root = $('#knowledge-content');
    if (!rows.length) {
      const meta = knowledgeQueueMeta[state.knowledgeCategory] || knowledgeQueueMeta.overlap;
      const key = state.knowledgeCategory;
      const queue = meta;
      const count = Array.isArray(state.knowledge?.[key]) ? state.knowledge[key].length : 0;
      const queueCards = `<section class="knowledge-queue-card active">
          <header><div><span class="knowledge-queue-source">${escapeHTML(queue.source)}</span><h3>${escapeHTML(queue.label)}</h3></div><strong>${fmt(count)}건</strong></header>
          <p>${escapeHTML(queue.description)}</p>
          <dl><div><dt>수집 기준</dt><dd>${escapeHTML(queue.criterion)}</dd></div><div><dt>다음 행동</dt><dd>${escapeHTML(queue.next)}</dd></div></dl>
          <footer><span><i aria-hidden="true"></i>현재 실측 데이터 없음</span><button class="button quiet knowledge-empty-queue" type="button" data-category="${key}">현재 큐 새로 보기</button></footer>
        </section>`;
      root.innerHTML = `<div class="knowledge-empty"><div class="knowledge-empty-lead"><div><h3>${escapeHTML(label || meta.title)}</h3><p>${escapeHTML(label ? '다른 검색어를 입력하거나 출처별 작업 큐를 확인해 보세요.' : meta.description)}</p></div><button class="button quiet knowledge-empty-action" type="button">${state.knowledgeCategory === 'total' && !label ? '통합검색 결과 등록' : '검색창으로 이동'}</button></div><div class="knowledge-queue-grid">${queueCards}</div></div>`;
      $('.knowledge-empty-action', root).addEventListener('click', () => {
        if (state.knowledgeCategory === 'total' && !label) $('#kin-collect-dialog').showModal();
        else $('#knowledge-query').focus();
      });
      $$('.knowledge-empty-queue', root).forEach((button) => button.addEventListener('click', () => {
        const category = button.dataset.category;
        state.knowledgeCategory = category;
        $$('.knowledge-categories .category-button').forEach((node) => {
          const active = node.dataset.knowledge === category;
          node.classList.toggle('active', active);
          node.setAttribute('aria-pressed', String(active));
        });
        renderKnowledge();
      }));
      return;
    }
    root.innerHTML = rows.map((row, index) => {
      const draft = row.답변초안;
      const tags = row.표시 || (row.답변적음 ? ['답변 적음'] : row.수동수집 ? ['수동 확인 대기'] : []);
      return `<article class="knowledge-row">
        <div class="knowledge-rank"><span>${number.format(index + 1)}</span>${row.답변수 !== undefined ? `<small>답변 ${fmt(row.답변수)}</small>` : ''}</div>
        <div class="knowledge-main"><div class="knowledge-meta">${escapeHTML(row.검색어 || '')}${tags.map((tag) => `<span class="tag muted">${escapeHTML(tag)}</span>`).join('')}</div>
          <h3>${escapeHTML(row.제목 || '(통합검색 결과 수동 확인 대기)')}</h3>
          <div class="knowledge-actions">${row.링크 ? `<a class="button quiet" href="${escapeHTML(row.링크)}" target="_blank" rel="noreferrer">${row.수동수집 ? '네이버 통합검색 확인' : '지식iN 열기'}</a>` : ''}${draft ? `<button class="button quiet copy-kin-draft" data-index="${index}" type="button">답변 초안 복사</button>` : ''}</div>
          ${draft ? `<details class="draft-disclosure"><summary>답변 초안 · ${escapeHTML(draft.유형 || '검토 필요')}</summary><div class="draft-body">${(draft.문단 || []).map((text) => `<p>${escapeHTML(text)}</p>`).join('')}${draft.근거 ? `<p class="draft-evidence">${escapeHTML(draft.근거)}</p>` : ''}<p class="draft-review">${escapeHTML(draft.검토 || '')}</p></div></details>` : ''}
        </div></article>`;
    }).join('');
    $$('.copy-kin-draft', root).forEach((button) => button.addEventListener('click', async () => {
      const row = rows[Number(button.dataset.index)];
      try { await navigator.clipboard.writeText(draftText(row.답변초안)); toast('검토 전제 답변 초안을 복사했습니다.'); }
      catch { toast('답변 초안을 복사하지 못했습니다.', true); }
    }));
  }

  async function loadKnowledge() {
    const root = $('#knowledge-content');
    root.innerHTML = '<p class="loading-line">실측 지식iN 데이터를 불러오는 중입니다.</p>';
    try {
      const data = await api('/api/console/knowledge');
      state.knowledge = data;
      const summary = data.summary || {};
      $('#knowledge-summary').innerHTML = `<span><b>${fmt(summary.검색어)}</b> 검색 키워드</span><span><b>${fmt(summary.겹침)}</b> 교차 노출</span><span><b>${fmt(summary.답변적은글)}</b> 무답변 기회</span><span><b>${fmt(summary.통합검색_비었음)}</b> 통합검색 확인 대기</span>`;
      [['overlap', 'kin-overlap-count'], ['internal', 'kin-internal-count'], ['few', 'kin-few-count'], ['total', 'kin-total-count']].forEach(([key, id]) => { $(`#${id}`).textContent = number.format((data[key] || []).length); });
      renderKnowledge();
      sourceNotice(data.source);
    } catch (error) {
      root.innerHTML = `<p class="loading-line">${escapeHTML(error.message)}</p>`;
      toast(error.message, true);
    }
  }

  async function searchLiveKnowledge(event) {
    event.preventDefault();
    const query = $('#knowledge-query').value.trim();
    if (!query) return toast('지식iN 검색어를 입력하세요.', true);
    const root = $('#knowledge-content');
    root.innerHTML = '<p class="loading-line">네이버 API HUB에서 질문을 조회하고 있습니다.</p>';
    try {
      const data = await postAPI('/api/console/search/live', { kind: 'knowledge', query });
      $$('.knowledge-categories .category-button').forEach((button) => {
        button.classList.remove('active');
        button.setAttribute('aria-pressed', 'false');
      });
      renderKnowledge(data.rows || [], `“${query}” 결과가 없습니다.`);
      $('#knowledge-summary').innerHTML = `<span><b>${number.format(data.returned)}</b> 고유 질문</span><span><b>${number.format(data.total)}</b> API 검색 결과</span><span><b>${number.format((data.rows || []).filter((row) => row.답변적음).length)}</b> 답변 적음</span><span><b>${number.format(data.calls)}</b> API 호출</span>`;
      sourceNotice(data.source);
    } catch (error) {
      root.innerHTML = `<p class="loading-line">${escapeHTML(error.message)}</p>`;
      toast(error.message, true);
    }
  }

  async function copyKnowledgeBookmarklet() {
    try {
      const data = await api('/api/console/knowledge/bookmarklet');
      await navigator.clipboard.writeText(data.bookmarklet);
      toast('북마클릿을 복사했습니다. 브라우저 북마크 주소에 붙여넣으세요.');
    } catch (error) {
      toast(error.message || '북마클릿을 복사하지 못했습니다.', true);
    }
  }

  async function saveKnowledgeLines() {
    const lines = $('#kin-collect-lines').value.trim();
    if (!lines) return toast('등록할 수집 결과를 붙여넣으세요.', true);
    const button = $('#save-kin-lines');
    button.disabled = true;
    try {
      const data = await postAPI('/api/console/knowledge/merge', { lines });
      if (!data.added) throw new Error(`등록된 결과가 없습니다. 형식이 맞지 않은 줄 ${data.skipped || 0}개를 확인하세요.`);
      $('#kin-collect-lines').value = '';
      $('#kin-collect-dialog').close();
      toast(`${data.added}개 통합검색 결과를 고정 아카이브에 등록했습니다.`);
      await refreshTask('kin3');
    } catch (error) {
      toast(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  function selectedRows() {
    return [...state.selectedKeywords.values()];
  }

  function renderAdSelection() {
    const root = $('#ad-selected-list');
    const rows = selectedRows();
    if (!root) return;
    root.innerHTML = rows.length ? rows.map((row) => `<button class="selected-token" type="button" data-keyword="${escapeHTML(row.키워드)}" aria-label="${escapeHTML(row.키워드)} 선택 해제"><span>${escapeHTML(row.키워드)}</span><b>×</b></button>`).join('') : '<p>분석표 또는 실시간 조회에서 키워드를 체크하세요.</p>';
    $$('.selected-token', root).forEach((button) => button.addEventListener('click', () => {
      state.selectedKeywords.delete(button.dataset.keyword);
      updateSelectionDock(); renderAdSelection(); renderRows();
    }));
    const ready = $('#ads-ready-state');
    ready.className = `status-chip ${rows.length ? 'good' : 'muted'}`;
    ready.textContent = rows.length ? `${rows.length}개 선택` : '선택 대기';
  }

  async function loadAdGroups() {
    const select = $('#ad-group');
    select.innerHTML = '<option value="">계정 조회 중…</option>';
    try {
      const data = await api('/api/ads/groups');
      if (data.error) throw new Error(data.error);
      select.innerHTML = (data.groups || []).length ? data.groups.map((group) => `<option value="${escapeHTML(group.id)}">${escapeHTML(group.name)} · ${escapeHTML(group.device || group.기기 || '')}</option>`).join('') : '<option value="">등록 가능한 광고그룹 없음</option>';
    } catch (error) {
      select.innerHTML = '<option value="">광고그룹 조회 실패</option>';
      toast(error.message, true);
    }
  }

  function adRequest(confirm = false) {
    return {
      keywords: selectedRows().map((row) => row.키워드),
      device: $('#ad-device').value,
      basis: $('#ad-basis').value,
      adgroup: $('#ad-group').value || null,
      max_bid: Number($('#ad-max-bid').value),
      max_month_cost: Number($('#ad-max-month').value),
      max_keywords: 20,
      confirm,
    };
  }

  function renderAdPlan(data, pushed = false) {
    const root = $('#ad-plan-result');
    const plan = data.plan || {};
    const rows = plan.rows || [];
    const skipped = [...(plan.skipped || []), ...(data.제외 || [])];
    root.innerHTML = `${data.error ? `<div class="inline-error">${escapeHTML(data.error)}</div>` : ''}
      <dl class="preview-summary"><div><dt>계정 진단</dt><dd>${escapeHTML(data.diag?.통과 ? '통과' : data.diag?.사유 || '미통과')}</dd></div><div><dt>광고그룹</dt><dd>${escapeHTML(data.target?.name || '선택 필요')}</dd></div><div><dt>등록 예정</dt><dd>${fmt(plan.n || rows.length)}개</dd></div><div><dt>월 최대 추정</dt><dd>${fmtWon(plan.month_cost)}</dd></div></dl>
      ${data.hint ? `<p class="inline-warning">${escapeHTML(data.hint)}</p>` : ''}
      ${rows.length ? `<div class="table-scroll"><table class="compact-table"><thead><tr><th>키워드</th><th class="num">입찰가</th><th class="num">월 최대</th></tr></thead><tbody>${rows.map((row) => `<tr><td><b>${escapeHTML(row.키워드)}</b></td><td class="num">${fmtWon(row.입찰가 || row.bidAmt)}</td><td class="num">${fmtWon(row.월최대비용)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="preview-empty">안전 관문을 통과해 등록할 키워드가 없습니다.</p>'}
      ${skipped.length ? `<details><summary>제외 ${number.format(skipped.length)}개와 이유</summary><ul class="reason-list">${skipped.slice(0, 30).map((row) => `<li>${escapeHTML(row.키워드 || row.검색어 || '')} — ${escapeHTML(row.사유 || '')}</li>`).join('')}</ul></details>` : ''}
      ${pushed && data.result ? `<div class="result-receipt"><b>등록 결과</b><p>${escapeHTML(data.result.요약 || '네이버 응답을 확인했습니다.')}</p></div>` : ''}`;
    state.adPlan = data;
    $('#push-ads').disabled = pushed || !rows.length || !data.diag?.통과 || !data.target;
  }

  async function planAds(event) {
    event.preventDefault();
    if (!selectedRows().length) return toast('등록할 키워드를 먼저 선택하세요.', true);
    const root = $('#ad-plan-result');
    root.innerHTML = '<p class="loading-line">계정 진단과 중복·상한을 확인하고 있습니다.</p>';
    try { renderAdPlan(await postAPI('/api/ads/plan', adRequest(false))); }
    catch (error) { root.innerHTML = `<p class="inline-error">${escapeHTML(error.message)}</p>`; toast(error.message, true); }
  }

  async function executeAds() {
    $('#ad-confirm-dialog').close();
    $('#push-ads').disabled = true;
    try {
      if (state.pendingAdAction === 'creative') {
        await planAdCopy(true);
      } else {
        const data = await postAPI('/api/ads/push', adRequest(true));
        renderAdPlan(data, true);
        toast(data.error || '광고 키워드 등록 요청을 완료했습니다.', Boolean(data.error));
      }
      loadArchive();
    } catch (error) { toast(error.message, true); }
  }

  async function generateAdCopy() {
    if (!selectedRows().length) return toast('문구를 만들 키워드를 먼저 선택하세요.', true);
    const root = $('#ad-copy-content');
    root.innerHTML = '<p class="loading-line">원본 문구 규격과 금지 표현을 검사하고 있습니다.</p>';
    try {
      state.adCopy = await postAPI('/api/console/ad-copy', { items: selectedRows() });
      root.innerHTML = (state.adCopy.items || []).map((item, index) => `<fieldset class="copy-candidate" data-copy-index="${index}"><legend>${escapeHTML(item.키워드)}</legend><div class="copy-options"><div><b>제목</b>${(item.제목 || []).map((candidate, i) => `<label><input type="radio" name="copy-title-${index}" value="${i}" ${i === 0 ? 'checked' : ''}><span>${escapeHTML(candidate.문구)}</span><small>${fmt(candidate.글자)}자</small></label>`).join('')}</div><div><b>설명</b>${(item.설명 || []).map((candidate, i) => `<label><input type="radio" name="copy-desc-${index}" value="${i}" ${i === 0 ? 'checked' : ''}><span>${escapeHTML(candidate.문구)}</span><small>${fmt(candidate.글자)}자</small></label>`).join('')}</div></div>${item.경고?.length ? `<p class="inline-warning">${escapeHTML(item.경고.join(' · '))}</p>` : ''}</fieldset>`).join('') + '<div class="form-actions"><button class="button quiet" id="plan-ad-copy" type="button">소재 등록 전 검토</button><button class="button primary" id="push-ad-copy" type="button" disabled>소재 실제 등록</button></div><div id="ad-copy-plan"></div>';
      $('#plan-ad-copy').addEventListener('click', () => planAdCopy(false));
      $('#push-ad-copy').addEventListener('click', () => { state.pendingAdAction = 'creative'; $('#ad-confirm-title').textContent = '선택한 광고 소재를 등록할까요?'; $('#ad-confirm-dialog').showModal(); });
    } catch (error) { root.innerHTML = `<p class="inline-error">${escapeHTML(error.message)}</p>`; toast(error.message, true); }
  }

  function selectedCopyItems() {
    return (state.adCopy?.items || []).map((item, index) => {
      const titleIndex = Number($(`input[name="copy-title-${index}"]:checked`)?.value || 0);
      const descIndex = Number($(`input[name="copy-desc-${index}"]:checked`)?.value || 0);
      return { 제목: item.제목?.[titleIndex]?.문구 || '', 설명: item.설명?.[descIndex]?.문구 || '' };
    }).filter((item) => item.제목 && item.설명);
  }

  async function planAdCopy(push) {
    const root = $('#ad-copy-plan');
    root.innerHTML = '<p class="loading-line">광고그룹의 기존 소재와 규격을 확인하고 있습니다.</p>';
    const path = push ? '/api/ads/copy/push' : '/api/ads/copy/plan';
    try {
      const data = await postAPI(path, { items: selectedCopyItems(), adgroup: $('#ad-group').value || null, confirm: push });
      const plan = data.plan || {};
      root.innerHTML = `${data.error ? `<p class="inline-error">${escapeHTML(data.error)}</p>` : ''}<dl class="preview-summary"><div><dt>계정</dt><dd>${data.diag?.통과 ? '진단 통과' : escapeHTML(data.diag?.사유 || '미통과')}</dd></div><div><dt>광고그룹</dt><dd>${escapeHTML(data.target?.name || '선택 필요')}</dd></div><div><dt>소재</dt><dd>${fmt(plan.n)}개</dd></div><div><dt>상태</dt><dd>${push ? '등록 응답 확인' : '미리보기'}</dd></div></dl>${plan.rows?.length ? `<table class="compact-table"><thead><tr><th>제목</th><th>설명</th></tr></thead><tbody>${plan.rows.map((row) => `<tr><td><b>${escapeHTML(row.제목)}</b></td><td>${escapeHTML(row.설명)}</td></tr>`).join('')}</tbody></table>` : ''}`;
      const pushButton = $('#push-ad-copy');
      if (pushButton) pushButton.disabled = push || !plan.rows?.length || !data.diag?.통과 || !data.target;
      if (push) toast(data.error || '광고 소재 등록 요청을 완료했습니다.', Boolean(data.error));
    } catch (error) { root.innerHTML = `<p class="inline-error">${escapeHTML(error.message)}</p>`; if (push) throw error; }
  }

  function sparkline(rows) {
    if (!rows?.length) return '<div class="chart-empty">추세 데이터 없음</div>';
    const values = rows.map((row) => Number(row.클릭수) || 0);
    const max = Math.max(1, ...values);
    const width = 720; const height = 150;
    const points = values.map((value, index) => `${values.length === 1 ? width / 2 : index / (values.length - 1) * width},${height - value / max * (height - 18) - 9}`).join(' ');
    return `<svg class="performance-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="일별 클릭수 추세"><line x1="0" y1="${height - 9}" x2="${width}" y2="${height - 9}" class="chart-axis"></line><polyline points="${points}" class="chart-line"></polyline>${values.map((value, index) => `<circle cx="${values.length === 1 ? width / 2 : index / (values.length - 1) * width}" cy="${height - value / max * (height - 18) - 9}" r="3"><title>${escapeHTML(rows[index].날짜)} · 클릭 ${fmt(value)}</title></circle>`).join('')}</svg>`;
  }

  function renderPerformance(data) {
    const root = $('#performance-content');
    if (data.source?.mode === 'empty') {
      root.innerHTML = `<div class="empty-state action-empty"><h3>실측 광고 성과가 없습니다.</h3><p>${escapeHTML(data.source.warning)}</p><button class="button primary" data-refresh-performance type="button">광고 성과 수집 시작</button></div>`;
      $('[data-refresh-performance]', root)?.addEventListener('click', () => refreshTask('perf'));
      return;
    }
    const totals = data.totals || {};
    const warnings = data.warnings || [];
    root.innerHTML = `${warnings.length ? `<div class="persistent-banner">${warnings.map((warning) => `<p>${escapeHTML(warning)}</p>`).join('')}</div>` : ''}
      <div class="metric-rail"><div><span>클릭</span><b>${fmt(totals.클릭수)}</b><small>${escapeHTML(data.period?.since || '')}–${escapeHTML(data.period?.until || '')}</small></div><div><span>광고비</span><b>${fmtWon(totals.광고비)}</b><small>실제 계정 집계</small></div><div><span>클릭률</span><b>${totals.클릭률 === null ? '—' : `${totals.클릭률}%`}</b><small>클릭 ÷ 노출</small></div><div><span>클릭당 비용</span><b>${fmtWon(totals.클릭당비용)}</b><small>광고비 ÷ 클릭</small></div><div><span>노출</span><b>${fmt(totals.노출수)}</b><small>성과가 아닌 집행 상태</small></div></div>
      <section class="trend-panel"><div><h3>일별 클릭 추세</h3><p>방향을 보고, 정확값은 아래 표에서 확인합니다.</p></div>${sparkline(data.daily)}</section>
      <section class="performance-table-panel"><div class="performance-actions"><div><b><span id="performance-selected-count">0</span>개 광고 선택</b><span>선택한 키워드만 중지하거나 다시 켭니다.</span></div><div><button class="button quiet" id="resume-selected" type="button">다시 켜기</button><button class="button danger-quiet" id="pause-selected" type="button">광고 내리기</button></div></div>
      <div class="table-scroll"><table class="compact-table"><thead><tr><th><span class="sr-only">선택</span></th><th>키워드</th><th>광고그룹</th><th class="num">클릭</th><th class="num">광고비</th><th class="num">평균순위</th><th class="num">입찰가</th></tr></thead><tbody>${(data.keywords || []).map((row, index) => `<tr><td><input class="performance-pick" data-index="${index}" type="checkbox" aria-label="${escapeHTML(row.키워드)} 광고 선택" ${state.selectedPerformance.has(row.키워드) ? 'checked' : ''}></td><td><b>${escapeHTML(row.키워드)}</b><span class="keyword-sub">${escapeHTML(row.캠페인 || '')}</span></td><td>${escapeHTML(row.광고그룹 || '—')}</td><td class="num">${fmt(row.클릭수)}</td><td class="num">${fmtWon(row.광고비)}</td><td class="num">${fmt(row.평균순위)}</td><td class="num">${fmtWon(row.입찰가)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty-row">등록된 광고 키워드가 없습니다.</td></tr>'}</tbody></table></div></section>
      <section class="creative-status"><h3>소재 검수 상태</h3>${(data.creatives || []).length ? `<div class="table-scroll"><table class="compact-table"><thead><tr><th>광고그룹</th><th>제목</th><th>검수</th><th>사유</th></tr></thead><tbody>${data.creatives.map((row) => `<tr><td>${escapeHTML(row.광고그룹)}</td><td><b>${escapeHTML(row.제목)}</b><span class="keyword-sub">${escapeHTML(row.설명)}</span></td><td><span class="tag ${String(row.검수상태).toUpperCase() === 'APPROVED' ? 'good' : 'muted'}">${escapeHTML(row.검수상태 || '미확인')}</span></td><td>${escapeHTML(row.검수사유 || '—')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="preview-empty">조회된 광고 소재가 없습니다.</p>'}</section>`;
    const updatePerformanceCount = () => { $('#performance-selected-count').textContent = number.format(state.selectedPerformance.size); };
    $$('.performance-pick', root).forEach((checkbox) => checkbox.addEventListener('change', () => {
      const keyword = data.keywords[Number(checkbox.dataset.index)].키워드;
      if (checkbox.checked) state.selectedPerformance.add(keyword); else state.selectedPerformance.delete(keyword);
      updatePerformanceCount();
    }));
    updatePerformanceCount();
    $('#pause-selected').addEventListener('click', () => previewPause(true));
    $('#resume-selected').addEventListener('click', () => previewPause(false));
  }

  async function loadPerformance() {
    try {
      state.performance = await api('/api/console/performance');
      renderPerformance(state.performance);
      sourceNotice(state.performance.source);
    } catch (error) {
      $('#performance-content').innerHTML = `<p class="loading-line">${escapeHTML(error.message)}</p>`;
      toast(error.message, true);
    }
  }

  async function previewPause(pause) {
    const keywords = [...state.selectedPerformance];
    if (!keywords.length) return toast('상태를 바꿀 광고 키워드를 선택하세요.', true);
    try {
      const preview = await postAPI('/api/ads/pause/plan', { keywords, pause });
      if (preview.error) throw new Error(preview.error);
      state.pendingPause = { keywords, pause, preview };
      $('#pause-confirm-title').textContent = pause ? '선택한 광고를 내릴까요?' : '선택한 광고를 다시 켤까요?';
      $('#pause-confirm-copy').textContent = `${keywords.length}개 키워드 · ${pause ? '일시중지' : '재개'} 예정. 계정 진단과 실제 키워드 ID를 실행 직전에 다시 확인합니다.`;
      $('#confirm-pause-ads').textContent = pause ? '확인하고 내리기' : '확인하고 다시 켜기';
      $('#pause-confirm-dialog').showModal();
    } catch (error) { toast(error.message, true); }
  }

  async function executePause() {
    $('#pause-confirm-dialog').close();
    if (!state.pendingPause) return;
    try {
      const data = await postAPI('/api/ads/pause', { ...state.pendingPause, confirm: true, preview: undefined });
      toast(data.error || `${state.pendingPause.keywords.length}개 광고 상태 변경을 확인했습니다.`, Boolean(data.error));
      state.selectedPerformance.clear();
      await Promise.all([loadPerformance(), loadArchive()]);
    } catch (error) { toast(error.message, true); }
    finally { state.pendingPause = null; }
  }

  async function refreshTask(what) {
    try {
      const data = await postAPI('/api/refresh', { what });
      toast(`${(data.started || []).join(', ')} 작업을 시작했습니다.`);
      state.lastJobState = 'running';
      pollStatus();
    } catch (error) { toast(error.message, true); }
  }

  function fmtBytes(value) {
    const bytes = Number(value) || 0;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  }

  async function loadArchive() {
    try {
      const data = await api('/api/console/archive');
      $('#archive-summary').innerHTML = `<div><span>고정 위치</span><b>${escapeHTML(data.path)}</b><small>${escapeHTML(data.contract)}</small></div><div><span>실측 산출물</span><b>${number.format(data.live_count)}</b><small>분석 화면이 읽는 정본</small></div><div><span>격리 데모</span><b>${number.format(data.demo_count)}</b><small>실측 화면에 표시하지 않음</small></div>`;
      $('#archive-rows').innerHTML = data.files.length ? data.files.map((file) => `<tr><td><b>${escapeHTML(file.label)}</b></td><td class="module-name">${escapeHTML(file.relative_path)}</td><td><span class="tag ${file.scope === 'live' ? 'good' : 'muted'}">${file.scope === 'live' ? '실측' : '격리 데모'}</span></td><td class="num">${fmtBytes(file.bytes)}</td><td>${escapeHTML(file.updated_at.replace('T', ' '))}</td></tr>`).join('') : '<tr><td colspan="5" class="empty-row">아직 저장된 실측 산출물이 없습니다. 실제 수집을 실행하세요.</td></tr>';
    } catch (error) { toast(error.message, true); }
  }

  async function openArchive() {
    if (embedded && window.parent !== window) {
      window.parent.postMessage({ type: 'chiyu-marketing', action: 'open-archive' }, '*');
      return;
    }
    if (!window.chiyuDesktop?.archive) return toast('설치된 데스크톱 앱에서 폴더를 열 수 있습니다.', true);
    const response = await window.chiyuDesktop.archive.open();
    if (!response.ok) toast(response.error || '아카이브 폴더를 열지 못했습니다.', true);
  }

  async function loadOperations() {
    const root = $('#operations-content');
    try {
      const data = await api('/api/console/operations');
      const taskRows = Object.entries(data.tasks || {}).map(([key, task]) => {
        const job = data.jobs?.[key];
        const status = job?.state === 'running' ? '실행 중' : task.data?.exists ? `${task.data.days}일 전` : '데이터 없음';
        return `<tr><td><b>${escapeHTML(task.name)}</b><span class="keyword-sub">${escapeHTML(task.why)}</span></td><td>${fmt(task.minutes)}분</td><td><span class="tag ${job?.state === 'running' ? 'good' : 'muted'}">${status}</span></td><td><button class="button quiet task-run" data-task="${escapeHTML(key)}" type="button" ${job?.state === 'running' ? 'disabled' : ''}>실행</button></td></tr>`;
      }).join('');
      const jobs = Object.entries(data.jobs || {});
      const running = jobs.find(([, job]) => job.state === 'running') || jobs.at(-1);
      const log = running ? running[1].log.join('\n') : '현재 실행 중인 작업이 없습니다.';
      const safety = data.safety || {};
      root.innerHTML = `<div class="ops-column">
        <section class="ops-group"><div class="ops-head"><div><h3>데이터 갱신</h3><p>각 작업은 실제 API를 호출하고 고정 아카이브에 저장합니다.</p></div><button class="button primary" id="run-all-tasks" type="button">전체 갱신</button></div><table class="ops-table"><thead><tr><th>작업</th><th>예상</th><th>상태</th><th>실행</th></tr></thead><tbody>${taskRows}</tbody></table></section>
        <section class="ops-group"><h3>최근 실행 로그</h3><p>긴 분석은 단계와 처리 개수를 계속 기록합니다.</p><pre class="job-log">${escapeHTML(log)}</pre></section>
      </div><div class="ops-column">
        <section class="ops-group"><h3>자동 갱신 일정</h3><p>앱이 열려 있을 때만 순서대로 실행합니다.</p><form id="schedule-form" class="schedule-form"><label><input id="schedule-enabled" type="checkbox" ${data.conf?.enabled ? 'checked' : ''}> 매일 자동 갱신</label><label>시각 <input id="schedule-time" type="time" value="${escapeHTML(data.conf?.time || '07:00')}"></label><button class="button quiet" type="submit">일정 저장</button></form></section>
        <section class="ops-group"><h3>광고 안전 상한</h3><p>웹 요청으로 완화할 수 없는 엔진 상한입니다.</p><dl class="guard-list">
          <div class="guard-row"><dt>키워드 1건 입찰가</dt><dd>${fmtWon(safety.bid_ceiling)}</dd></div>
          <div class="guard-row"><dt>한 번의 등록 월 최대비용</dt><dd>${fmtWon(safety.month_ceiling)}</dd></div>
          <div class="guard-row"><dt>광고그룹 일예산 상한</dt><dd>${fmtWon(safety.daily_budget_ceiling)}</dd></div>
          <div class="guard-row"><dt>한 번에 등록</dt><dd>${fmt(safety.max_keywords)}개 이하</dd></div>
          <div class="guard-row"><dt>등록 초기 상태</dt><dd>${escapeHTML(safety.write_default)}</dd></div>
          <div class="guard-row"><dt>실행 관문</dt><dd>${escapeHTML(safety.confirmation)}</dd></div>
        </dl></section>
        <section class="ops-group"><h3>운영 원칙</h3><p>광고·콘텐츠 후보는 엔진이 제안하고 최종 집행은 대표님이 결정합니다. 데이터 누락은 통과가 아니라 미확인 상태로 남습니다.</p></section>
      </div>`;
      $$('.task-run', root).forEach((button) => button.addEventListener('click', () => refreshTask(button.dataset.task)));
      $('#run-all-tasks').addEventListener('click', () => refreshTask('all'));
      $('#schedule-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        try {
          await postAPI('/api/schedule', { enabled: $('#schedule-enabled').checked, time: $('#schedule-time').value, tasks: data.conf?.tasks || ['support', 'kin3', 'device', 'perf', 'html'] });
          toast('자동 갱신 일정을 저장했습니다.');
        } catch (error) { toast(error.message, true); }
      });
    } catch (error) {
      root.innerHTML = `<p class="loading-line">${escapeHTML(error.message)}</p>`;
      toast(error.message, true);
    }
  }

  async function loadAlgorithms() {
    if (!state.algorithms.length) {
      try {
        const data = await api('/api/console/algorithms');
        state.algorithms = data.modules;
        $('#algorithm-count').textContent = number.format(data.total);
        renderAlgorithmCategories(data.categories);
      } catch (error) {
        toast(error.message, true);
        return;
      }
    }
    renderAlgorithms();
  }

  function renderAlgorithmCategories(categories) {
    const root = $('#algorithm-categories');
    root.innerHTML = `<button class="category-button active" type="button" data-category="전체"><span>전체</span><span>${state.algorithms.length}</span></button>${categories.map((category) => `<button class="category-button" type="button" data-category="${escapeHTML(category.name)}"><span>${escapeHTML(category.name)}</span><span>${category.count}</span></button>`).join('')}`;
    $$('.category-button', root).forEach((button) => button.addEventListener('click', () => {
      state.algorithmCategory = button.dataset.category;
      $$('.category-button', root).forEach((node) => node.classList.toggle('active', node === button));
      renderAlgorithms();
    }));
  }

  function renderAlgorithms() {
    const q = state.algorithmQuery.toLowerCase();
    const modules = state.algorithms.filter((module) => {
      const inCategory = state.algorithmCategory === '전체' || module.category === state.algorithmCategory;
      const inSearch = !q || [module.title, module.module, module.description, module.category].join(' ').toLowerCase().includes(q);
      return inCategory && inSearch;
    });
    $('#algorithm-rows').innerHTML = modules.length ? modules.map((module) => `<tr><td><span class="algorithm-title">${escapeHTML(module.title)}</span><span class="keyword-sub">${escapeHTML(module.category)}</span></td><td class="module-name">${escapeHTML(module.module)}.py</td><td class="module-description">${escapeHTML(module.description)}</td><td>${escapeHTML(module.surface)}</td><td><span class="tag ${module.state === '보호 실행' ? 'warn' : 'good'}">${escapeHTML(module.state)}</span></td></tr>`).join('') : '<tr><td colspan="5" class="empty-row">일치하는 알고리즘이 없습니다.</td></tr>';
  }

  // ── 오늘 ─────────────────────────────────────────────────────────────
  // 결정할 것만 보여준다. 차트도 마케팅 용어도 넣지 않는다(build_ops.py 머리말).
  //
  // 이 화면이 답하는 질문: 오늘 사무소가 고를 것은 무엇이고, 지금 무엇이 막혀 있는가.
  // 답하지 않는 질문: 왜 그 숫자가 나왔는가(→ 근거 탭), 얼마를 썼는가(→ 성과 탭).

  // 로드에 «성공했는지» 를 담는다. 예전에는 요청을 보내기 전에 true 로 세워서,
  // 한 번 실패하면 탭을 아무리 다시 눌러도 영영 재시도하지 않았다.
  let todayLoaded = false;
  // 카드의 선택·접기는 이 화면 안에서만 산다. 새로고침하면 사라진다는 것을
  // 접힌 줄에 적어 둔다 — 저장된 줄 알고 넘어가면 안 된다.
  const todayChoice = new Map();
  const todayFolded = new Set();
  let todayCards = [];

  // 엔진 내부 채널 이름을 사무소가 쓰는 말로. 「콘텐츠」는 사무소 말이 아니다.
  const CHANNEL_WORD = {
    '광고': '광고로 산다',
    '콘텐츠': '글로 먹는다',
    '광고+콘텐츠': '광고와 글 둘 다',
    '건너뜀': '손대지 않는다',
    '상담의도없음': '손대지 않는다',
    '판정불가': '판단 못 함',
  };
  // 채널 요약(chiyu/channel.py summary)은 한국어 라벨과 내부 집계키 n 을 한 dict 에
  // 섞어 보낸다. n 은 채널이 아니라 판정 대상 행수라서 라벨 자리에 끼면 「n 912」로 읽힌다.
  const CHANNEL_META = new Set(['n']);
  // 지갑 키는 엔진 내부 이름이다. 화면에는 리포트가 쓰는 이름(engine/build_ops.py #48)을 쓴다.
  const WALLET_LABEL = { longtail: '롱테일', common: '생활어' };

  function optionHTML(option, index, lead, chosen) {
    const tags = (option.tags || []).filter((tag) => tag !== '추천');
    const badges = [
      ...(option.recommended ? ['추천'] : []),
      ...tags,
    ].map((tag) => `<span class="dcard-tag">${escapeHTML(tag)}</span>`).join('');
    return `<button type="button" class="dcard-opt" data-opt="${index}"`
      + ` data-lead="${lead ? '1' : '0'}" data-over="${option.over ? '1' : '0'}"`
      + ` aria-pressed="${chosen ? 'true' : 'false'}">`
      + `<span class="dcard-opt-text">${escapeHTML(option.text || option.label || '')}</span>`
      + `${badges}</button>`;
  }

  function cardHTML(card, index) {
    if (todayFolded.has(index)) {
      return `<div class="dcard-folded" data-card="${index}">`
        + `<b>${escapeHTML(card.title)}</b>`
        + '<span>내일 다시 여쭙겠습니다. 이 접기는 화면을 새로 열면 풀립니다.</span>'
        + `<button type="button" data-unfold="${index}">도로 펴기</button></div>`;
    }

    const parts = [`<article class="dcard" data-card="${index}" data-auto="${card.auto ? '1' : '0'}">`];
    const numbered = todayCards.length > 1;
    parts.push('<header class="dcard-head">'
      + (numbered ? `<span class="dcard-no" aria-hidden="true">${index + 1}</span>` : '')
      + `<h4>${escapeHTML(card.title)}</h4></header>`);
    if (card.detail) parts.push(`<p class="dcard-detail">${escapeHTML(card.detail)}</p>`);

    // 자동 처리된 카드에는 고를 것이 없다. 빈 버튼 줄을 그리지 않는다.
    if (card.auto) {
      parts.push('<p class="dcard-auto-note">이미 처리했습니다. 고르실 것은 없습니다.</p>');
    } else if (card.options && card.options.length) {
      // 엔진이 추천으로 표시한 칸만 채운다. 표시가 없으면 아무 칸도 채우지 않는다 —
      // 첫 칸을 대신 채우면 「282개 전부 켠다」처럼 돈이 나가는 쪽을 앱이 권하는
      // 것처럼 읽힌다. 추천이 없는 카드는 그냥 둘 중 하나를 고르는 질문이다.
      const lead = card.options.findIndex((option) => option.recommended);
      const picked = todayChoice.get(index);
      const pickedAt = picked && picked.state === 'picked' ? picked.option : -1;
      parts.push('<div class="dcard-opts">'
        + card.options.map((option, i) => optionHTML(option, i, i === lead, i === pickedAt)).join('')
        + '</div>');
    }

    const chosen = todayChoice.get(index);
    if (chosen && chosen.state === 'confirm') {
      const option = card.options[chosen.option];
      parts.push('<div class="dcard-confirm" role="group">'
        + `<p>이 금액은 이번 달 예산을 넘깁니다 — ${escapeHTML(option.text || option.label || '')}.</p>`
        + '<div><button type="button" data-confirm="1">그래도 이걸로</button>'
        + '<button type="button" data-confirm="0">그만두기</button></div></div>');
    } else if (chosen && chosen.state === 'picked') {
      const option = card.options[chosen.option];
      parts.push('<p class="dcard-picked">'
        + `<b>${escapeHTML(option.text || option.label || '')}</b> 로 정하셨습니다. `
        + '실제 등록은 「광고 등록」에서 한 번 더 확인하고, 거기서 바꾸실 수 있습니다.</p>');
    }

    // 엔진 한계 문구는 **강조** 를 마크다운으로 적는다(리포트가 그렇게 쓴다).
    // 화면에 별표를 그대로 내보내면 오타로 읽힌다 — 이스케이프한 뒤에 굵게 바꾼다.
    if (card.limit) {
      const limit = escapeHTML(card.limit).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
      parts.push(`<p class="dcard-limit">※ ${limit}</p>`);
    }
    parts.push('<footer class="dcard-foot">'
      + `<button type="button" class="dcard-ask" data-ask="${escapeHTML(card.title)}">왜 이걸 권하나요</button>`
      + (card.auto ? '' : `<button type="button" class="dcard-later" data-fold="${index}">나중에</button>`)
      + '</footer>');
    parts.push('</article>');
    return parts.join('');
  }

  function renderTodayCards() {
    const host = $('#today-cards');
    const head = $('#today-deck-head');
    if (!todayCards.length) return;
    const open = todayCards.length - todayFolded.size;
    head.textContent = open === todayCards.length
      ? `오늘 정하실 것 ${todayCards.length}가지`
      : `오늘 정하실 것 ${todayCards.length}가지 · ${todayFolded.size}가지는 미뤄 두셨습니다`;
    host.innerHTML = todayCards.map((card, index) => cardHTML(card, index)).join('');
  }

  // 근거는 오른쪽 칸에 선다. 카드와 경쟁하지 않도록 줄 수를 줄였다 —
  // 「채널 배정 대상」과 「생활어 브릿지」는 사무소가 오늘 쓸 일이 없어 뺐다.
  function evidenceHTML(e) {
    if (!e) return '';
    const rows = [];
    if (e.hidden && e.hidden.count) {
      rows.push(['검색량이 가려진 검색어',
        `<b>${fmt(e.hidden.count)}개</b> · 월 최대 <b>${fmt(e.hidden.month_cost)}원</b>`]);
    }
    if (e.channel) {
      // 0건 버킷은 읽는 사람에게 결정할 거리가 없어 뺀다.
      const buckets = Object.entries(e.channel)
        .filter(([key, value]) => !CHANNEL_META.has(key) && Number(value) > 0)
        .map(([key, value]) => `${escapeHTML(CHANNEL_WORD[key] || key)} <b>${fmt(value)}개</b>`);
      if (buckets.length) rows.push(['검색어를 어떻게 나눴나', buckets.join(' · ')]);
    }
    if (e.wallet) {
      rows.push(['따로 잡아 둔 예산', Object.entries(e.wallet)
        .map(([key, value]) => `${escapeHTML(WALLET_LABEL[key] || key)} <b>${fmt(value)}원</b>`)
        .join(' · ')]);
    }
    if (e.scout && !e.scout.ready) rows.push(['소액 정찰', escapeHTML(e.scout.reason)]);
    // daypart.warn 한 줄에 사실과 방법론이 함께 온다. 오늘 화면에는 사실 한 문장만
    // 세우고 나머지는 「근거」 탭 몫으로 둔다. 자르지 못하면 원문을 그대로 쓴다.
    if (e.daypart && e.daypart.length) {
      const first = /^[^.]+\./.exec(e.daypart[0]);
      rows.push(['시간대·요일', escapeHTML(first ? first[0] : e.daypart[0])]);
    }

    if (!rows.length) return '<p class="today-none">아직 근거로 보여 드릴 실측이 없습니다.</p>';
    return '<dl class="today-dl">' + rows
      .map(([term, body]) => `<div><dt>${escapeHTML(term)}</dt><dd>${body}</dd></div>`)
      .join('') + '</dl>';
  }

  function setTodayBand(mode, text, stamp) {
    const band = $('#today-band');
    band.dataset.mode = mode;
    $('#today-band-text').textContent = text;
    $('#today-stamp').textContent = stamp || '';
    $('#today-band-go').hidden = mode !== 'demo';
  }

  function openSettings() {
    window.parent.postMessage({ type: 'chiyu-marketing', action: 'open-settings' }, '*');
  }

  async function loadToday(force) {
    if (todayLoaded && !force) return;
    setTodayBand('loading', '자료를 확인하고 있습니다.', '');
    let data;
    try {
      data = await api('/api/console/today');
    } catch (error) {
      // 실패했으면 플래그를 세우지 않는다. 다시 들어오면 다시 시도해야 한다.
      setTodayBand('error', '오늘 자료를 불러오지 못했습니다.', '');
      $('#today-line').textContent = error.message || '엔진에 닿지 못했습니다.';
      $('#today-deck-head').textContent = '';
      $('#today-cards').innerHTML = '<div class="today-empty">'
        + '<p><b>오늘의 제안을 아직 만들지 못했습니다.</b></p>'
        + '<p>수집이 도는 중이거나 엔진이 응답하지 않습니다. 「운영」에서 상태를 확인해 주세요.</p>'
        + '<button type="button" data-goto="operations">운영으로 가기</button></div>';
      $('#today-evidence').innerHTML = '';
      $('#today-connect').hidden = true;
      return;
    }
    todayLoaded = true;
    todayChoice.clear();
    todayFolded.clear();

    const stamp = data.generated_at ? data.generated_at.replace('T', ' ') + ' 기준' : '';
    if (data.demo) {
      setTodayBand('demo', '연습용 자료입니다 — 아래 숫자는 사무소의 실제 값이 아닙니다.', stamp);
      $('#today-connect-body').textContent = '광고 계정을 연결하면 실제 노출·클릭·비용을 가져옵니다. '
        + '지금 화면의 「미확인」은 결과가 0이라는 뜻이 아닙니다.';
      $('#today-connect').hidden = false;
    } else {
      setTodayBand('live', '', stamp || '기준 시각을 알 수 없습니다.');
      $('#today-connect').hidden = true;
    }

    // 엔진 문장을 그대로 쓴다. 쪼개지 않는다 — 분기가 네 종이라 정규식이 조용히 깨진다.
    const line = data.line || '';
    $('#today-line').textContent = line;
    $('#today-line').dataset.fall = line.includes('🔴') ? '1' : '0';

    todayCards = data.cards || [];
    if (todayCards.length) {
      renderTodayCards();
    } else if (data.error) {
      $('#today-deck-head').textContent = '';
      $('#today-cards').innerHTML = '<div class="today-empty">'
        + '<p><b>오늘의 제안을 아직 만들지 못했습니다.</b></p>'
        + `<p>${escapeHTML(data.error)}</p>`
        + '<button type="button" data-goto="operations">운영으로 가기</button></div>';
    } else {
      $('#today-deck-head').textContent = '';
      $('#today-cards').innerHTML = '<div class="today-empty">'
        + '<p><b>오늘 새로 정하실 것은 없습니다.</b></p>'
        + '<p>새 수집이 끝나면 다시 여쭙겠습니다.</p>'
        + '<button type="button" data-goto="operations">운영으로 가기</button></div>';
    }

    $('#today-evidence').innerHTML = evidenceHTML(data.evidence);
  }

  function switchTab(tab) {
    state.tab = tab;
    $$('.subtab').forEach((button) => {
      const active = button.dataset.tab === tab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    });
    $$('.view').forEach((view) => {
      const active = view.id === `${tab}-view`;
      view.classList.toggle('active', active);
      view.hidden = !active;
    });
    // sourceNotice 를 다시 부르지 않는 탭(ads·operations·algorithms·archive)도 여기서 함께 감춘다.
    $('#source-notice').hidden = !SOURCE_NOTICE_TABS.includes(tab);
    updateSelectionDock();
    if (tab === 'today') loadToday();
    if (tab === 'knowledge') loadKnowledge();
    if (tab === 'ads') {
      renderAdSelection();
      if ($('#ad-group').options.length <= 1) loadAdGroups();
    }
    if (tab === 'performance') loadPerformance();
    if (tab === 'operations') loadOperations();
    if (tab === 'algorithms') loadAlgorithms();
    if (tab === 'archive') loadArchive();
  }

  function switchSection(section) {
    const settings = section === 'settings';
    state.section = settings ? 'settings' : 'marketing';
    document.body.classList.toggle('settings-active', settings);
    $('#marketing-workspace').hidden = settings;
    $('#settings-workspace').hidden = !settings;
    $('#settings-command').hidden = !settings;
    $('.pipeline-strip').hidden = settings;
    $$('[data-section]').forEach((button) => {
      const active = button.dataset.section === state.section;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    if (settings) {
      loadSettings();
      $('#settings-title').focus({ preventScroll: true });
    } else {
      $('#mobile-settings').focus({ preventScroll: true });
    }
  }

  function setConnectionRow(name, connection, fallbackState, fallbackMessage) {
    const dot = $(`#${name}-dot`);
    const label = $(`#${name}-state`);
    const current = connection?.state || fallbackState;
    dot.classList.toggle('good', current === 'connected' || current === 'configured');
    dot.classList.toggle('error', current === 'error' || current === 'partial');
    label.textContent = connection?.message || fallbackMessage;
  }

  function renderSettingsStatus(status, connections = null) {
    if (!status) return;
    state.settingsStatus = status;
    const storedLabel = (group) => group === 'configured' ? '저장 완료 · 연결 확인 필요'
      : group === 'partial' ? '일부 값만 저장됨' : '인증 정보 미입력';
    setConnectionRow('searchads', connections?.searchAds, status.searchAds, storedLabel(status.searchAds));
    setConnectionRow('apihub', connections?.apiHub, status.apiHub, storedLabel(status.apiHub));
    setConnectionRow(
      'encryption',
      null,
      status.encryptionAvailable ? 'connected' : 'error',
      status.encryptionAvailable ? 'OS 암호화 사용 가능' : 'OS 암호화를 사용할 수 없음',
    );

    Object.entries(status.fields || {}).forEach(([name, field]) => {
      const hint = $(`#${name}-hint`);
      const input = $(`#${name}`);
      if (!hint || !input) return;
      hint.classList.remove('error');
      hint.textContent = field.configured
        ? `저장됨${field.hint ? ` · ${field.hint}` : ''}`
        : '미저장';
      input.placeholder = field.configured ? '저장된 값 유지' : (input.inputMode === 'numeric' ? '숫자만 입력' : '변경할 때만 입력');
    });

    const serviceStates = [connections?.searchAds?.state, connections?.apiHub?.state].filter(Boolean);
    const allConnected = serviceStates.length === 2 && serviceStates.every((value) => value === 'connected');
    const hasError = serviceStates.includes('error') || !status.encryptionAvailable;
    const overall = $('#overall-connection');
    overall.className = `status-chip ${hasError ? 'error' : allConnected ? 'good' : 'muted'}`;
    overall.textContent = hasError ? '확인 필요' : allConnected ? '연동 정상' : status.hasAny ? '저장됨' : '미설정';
  }

  function settingsMessage(message, mode = '') {
    const node = $('#settings-message');
    node.className = `settings-message${mode ? ` ${mode}` : ''}`;
    node.textContent = message;
  }

  function setSettingsBusy(busy, action = '') {
    ['save-settings', 'test-connections', 'clear-credentials'].forEach((id) => { $(`#${id}`).disabled = busy; });
    $('#save-settings').textContent = busy && action === 'save' ? '저장·확인 중…' : '저장하고 연결 확인';
    $('#test-connections').textContent = busy && action === 'test' ? '연결 확인 중…' : '연결 다시 확인';
  }

  function clearSettingsErrors() {
    $$('.field input').forEach((input) => {
      input.classList.remove('field-error');
      input.removeAttribute('aria-invalid');
    });
    $$('.field small').forEach((hint) => hint.classList.remove('error'));
  }

  function setFieldError(name, message) {
    const input = $(`#${name}`);
    const hint = $(`#${name}-hint`);
    if (!input || !hint) return;
    input.classList.add('field-error');
    input.setAttribute('aria-invalid', 'true');
    hint.classList.add('error');
    hint.textContent = message;
  }

  function settingsPatch() {
    clearSettingsErrors();
    const patch = {};
    new FormData($('#settings-form')).forEach((value, key) => {
      const clean = String(value).trim();
      if (clean) patch[key] = clean;
    });
    let valid = true;
    ['NAVER_CUSTOMER_ID', 'CHIYU_AD_CUSTOMER_ID'].forEach((name) => {
      if (patch[name] && !/^\d+$/.test(patch[name])) {
        setFieldError(name, '숫자만 입력해 주세요.');
        valid = false;
      }
    });
    const groups = [
      ['NAVER_API_KEY', 'NAVER_SECRET_KEY', 'NAVER_CUSTOMER_ID'],
      ['NCP_APIGW_API_KEY_ID', 'NCP_APIGW_API_KEY'],
    ];
    groups.forEach((names) => {
      const resulting = names.map((name) => Boolean(patch[name] || state.settingsStatus?.fields?.[name]?.configured));
      if (resulting.some(Boolean) && !resulting.every(Boolean)) {
        names.forEach((name, index) => {
          if (!resulting[index]) setFieldError(name, '이 연동의 필수 값을 함께 입력해 주세요.');
        });
        valid = false;
      }
    });
    return valid ? patch : null;
  }

  async function loadSettings() {
    if (!window.chiyuDesktop?.settings) {
      settingsMessage('보안 설정은 설치된 치유 데스크톱 앱에서 사용할 수 있습니다.', 'error');
      setSettingsBusy(true);
      $('#app-version').textContent = '브라우저 미리보기';
      return;
    }
    try {
      const [version, response] = await Promise.all([
        window.chiyuDesktop.version(),
        window.chiyuDesktop.settings.getStatus(),
      ]);
      $('#app-version').textContent = `치유 v${version}`;
      if (!response.ok) throw new Error(response.error || '저장 상태를 읽지 못했습니다.');
      renderSettingsStatus(response.status);
      settingsMessage(response.status.hasAny ? '저장된 인증 정보가 있습니다. 연결 확인을 실행할 수 있습니다.' : 'API 인증 정보를 입력해 연동을 시작하세요.');
    } catch (error) {
      settingsMessage(error.message, 'error');
    }
  }

  async function saveSettings(event) {
    event.preventDefault();
    const patch = settingsPatch();
    if (!patch) {
      settingsMessage('표시된 입력값을 확인해 주세요.', 'error');
      $('.field-error')?.focus();
      return;
    }
    setSettingsBusy(true, 'save');
    settingsMessage('인증 정보를 암호화해 저장하고 두 API의 읽기 전용 연결을 확인하고 있습니다.');
    try {
      const response = await window.chiyuDesktop.settings.save(patch);
      if (!response.ok) {
        if (response.field) {
          setFieldError(response.field, response.error);
          $(`#${response.field}`)?.focus();
        }
        throw new Error(response.error || '인증 정보를 저장하지 못했습니다.');
      }
      $('#settings-form').reset();
      renderSettingsStatus(response.status, response.connections);
      const hasError = ['searchAds', 'apiHub'].some((name) => response.connections?.[name]?.state === 'error');
      settingsMessage(hasError ? '저장은 완료됐지만 연결되지 않은 서비스가 있습니다. 아래 상태를 확인해 주세요.' : '저장과 연결 확인을 마쳤습니다. 다음 데이터 호출부터 자동으로 사용합니다.', hasError ? 'error' : 'success');
    } catch (error) {
      settingsMessage(error.message, 'error');
    } finally {
      setSettingsBusy(false);
    }
  }

  async function testConnections() {
    if (!window.chiyuDesktop?.settings) return;
    setSettingsBusy(true, 'test');
    settingsMessage('두 API에 읽기 전용 요청을 보내 연결을 확인하고 있습니다.');
    try {
      const response = await window.chiyuDesktop.settings.test();
      if (!response.ok) throw new Error(response.error || '연결을 확인하지 못했습니다.');
      renderSettingsStatus(response.status, response.connections);
      const hasError = ['searchAds', 'apiHub'].some((name) => response.connections?.[name]?.state === 'error');
      settingsMessage(hasError ? '연결 오류가 있습니다. 입력값과 네이버 콘솔 권한을 확인해 주세요.' : '연결 확인을 마쳤습니다.', hasError ? 'error' : 'success');
    } catch (error) {
      settingsMessage(error.message, 'error');
    } finally {
      setSettingsBusy(false);
    }
  }

  async function clearCredentials(event) {
    event.preventDefault();
    if (!window.chiyuDesktop?.settings) return;
    setSettingsBusy(true);
    try {
      const response = await window.chiyuDesktop.settings.clear();
      if (!response.ok) throw new Error(response.error || '저장값을 삭제하지 못했습니다.');
      $('#clear-dialog').close();
      $('#settings-form').reset();
      renderSettingsStatus(response.status);
      settingsMessage('저장된 API 인증 정보를 모두 삭제했습니다.', 'success');
    } catch (error) {
      settingsMessage(error.message, 'error');
      $('#clear-dialog').close();
    } finally {
      setSettingsBusy(false);
    }
  }

  async function startAnalysis(kind) {
    $('#run-dialog').close();
    try {
      const data = await api(`/api/console/${kind}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.CSRF_TOKEN || '' },
        body: JSON.stringify({ confirm: true }),
      });
      toast('실제 키워드 수집을 시작했습니다.');
      state.lastJobState = 'running';
      pollStatus();
      return data;
    } catch (error) {
      toast(error.message, true);
    }
  }

  async function pollStatus() {
    try {
      const data = await api('/api/status');
      const jobs = Object.entries(data.jobs || {});
      const running = jobs.filter(([, job]) => job.state === 'running');
      if (running.length) {
        const [, job] = running[0];
        const last = job.log.at(-1) || '분석 중';
        $('#analysis-state').textContent = last.length > 34 ? `${last.slice(0, 34)}…` : last;
        $('#pipeline-tail').textContent = `분석 중 ${job.초}초`;
        state.lastJobState = 'running';
      } else {
        $('#analysis-state').textContent = `${number.format(state.total)}개 분석 준비`;
        if (state.lastJobState === 'running') {
          state.lastJobState = 'done';
          // 오늘 카드는 새 수집 결과로 다시 계산된다. 여기서 갱신하지 않으면
          // 분석을 돌린 사람이 어제 카드를 보고 오늘을 정한다.
          const refreshes = [loadSummary(), loadKeywords(), loadArchive(), loadToday(true)];
          if (state.tab === 'knowledge') refreshes.push(loadKnowledge());
          if (state.tab === 'performance') refreshes.push(loadPerformance());
          if (state.tab === 'operations') refreshes.push(loadOperations());
          await Promise.all(refreshes);
          toast('실측 결과를 화면과 고정 아카이브에 반영했습니다.');
        }
      }
    } catch {
      $('#analysis-state').textContent = '상태 확인 지연';
    }
  }

  function exportCSV() {
    if (!state.rows.length) return toast('내보낼 데이터가 없습니다.', true);
    // 화면이 보여 주는 판정(채널·괴리)은 파일에도 그대로 있어야 한다. 빠지면 화면과 파일이 다른 말을 한다.
    const columns = ['키워드', '총검색량', '검색의도', '경쟁정도', '예상CPC', '기회점수', '추천등급', '채널', '채널사유', '괴리도', '블로그문서수', '행동', '콘텐츠제안'];
    const quote = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
    const csv = '\ufeff' + [columns.join(','), ...state.rows.map((row) => columns.map((column) => quote(row[column])).join(','))].join('\r\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    // toISOString 은 UTC 라 한국 시각 오전 9시 전에는 파일명이 어제로 찍혔다.
    // 사무소가 아침에 내려받은 파일이 전날 날짜를 달고 있으면 어느 날 것인지 헷갈린다.
    const today = new Date();
    const stamp = [today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0')].join('-');
    link.download = `치유_마케팅_${stamp}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
    toast('현재 페이지를 CSV로 내보냈습니다.');
  }

  function debounce(callback, delay = 240) {
    let timer;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => callback(...args), delay);
    };
  }

  function attachEvents() {
    // 오늘 카드는 매번 innerHTML 로 다시 그려진다. 그릴 때마다 리스너를 새로 붙이면
    // 그린 횟수만큼 쌓이므로, 컨테이너 한 곳에서 위임으로 받는다.
    $('#today-cards').addEventListener('click', (event) => {
      const target = event.target.closest('button');
      if (!target) return;

      if (target.dataset.goto) { switchTab(target.dataset.goto); return; }
      if (target.dataset.ask !== undefined) {
        window.parent.postMessage({ type: 'chiyu-marketing', action: 'open-ai',
          question: `「${target.dataset.ask}」 이 추천의 근거를 자료에서 찾아 설명해 주세요.` }, '*');
        return;
      }
      if (target.dataset.fold !== undefined) {
        todayFolded.add(Number(target.dataset.fold));
        renderTodayCards();
        return;
      }
      if (target.dataset.unfold !== undefined) {
        todayFolded.delete(Number(target.dataset.unfold));
        renderTodayCards();
        return;
      }

      const card = target.closest('[data-card]');
      if (!card) return;
      const index = Number(card.dataset.card);

      if (target.dataset.confirm !== undefined) {
        const pending = todayChoice.get(index);
        if (target.dataset.confirm === '1' && pending) todayChoice.set(index, { option: pending.option, state: 'picked' });
        else todayChoice.delete(index);
        renderTodayCards();
        return;
      }
      if (target.dataset.opt !== undefined) {
        const option = Number(target.dataset.opt);
        // 예산을 넘기는 칸은 한 단계를 더 거친다. 여기서 돈이 나가지는 않지만
        // 「넘긴다」는 사실을 모르고 지나가면 광고 등록에서야 알게 된다.
        const over = target.dataset.over === '1';
        todayChoice.set(index, { option, state: over ? 'confirm' : 'picked' });
        renderTodayCards();
      }
    });
    $('#today-band-go').addEventListener('click', openSettings);
    $('#today-connect-go').addEventListener('click', openSettings);

    $$('[data-section]').forEach((button) => button.addEventListener('click', () => switchSection(button.dataset.section)));
    $('#mobile-settings').addEventListener('click', () => switchSection('settings'));
    $('#settings-back').addEventListener('click', () => switchSection('marketing'));
    $('#settings-command-back').addEventListener('click', () => switchSection('marketing'));
    const tabs = $$('.subtab');
    // AI 탭은 콘솔 안에서 그리지 않는다. 앱 화면이 대화창을 갖고 있으므로 그쪽으로 넘긴다.
    const activate = (button) => {
      if (button.dataset.jump) {
        window.parent.postMessage({ type: 'chiyu-marketing', action: `open-${button.dataset.jump}` }, '*');
        return;
      }
      switchTab(button.dataset.tab);
    };
    tabs.forEach((button, index) => {
      button.addEventListener('click', () => activate(button));
      button.addEventListener('keydown', (event) => {
        const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
        if (!keys.includes(event.key)) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        tabs[next].focus();
        activate(tabs[next]);
      });
    });
    $('#keyword-search').addEventListener('input', debounce((event) => {
      if (state.tab === 'algorithms') {
        state.algorithmQuery = event.target.value.trim();
        $('#algorithm-search').value = state.algorithmQuery;
        renderAlgorithms();
      } else {
        state.query = event.target.value.trim();
        state.page = 1;
        loadKeywords();
      }
    }));
    $('#keyword-search').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        searchLiveKeywords();
      }
    });
    document.addEventListener('keydown', (event) => {
      if (state.section === 'marketing' && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        $('#keyword-search').focus();
      }
    });
    $('#view-filter').addEventListener('change', (event) => { state.view = event.target.value; state.page = 1; loadKeywords(); });
    $('#competition-filter').addEventListener('change', (event) => { state.competition = event.target.value; state.page = 1; loadKeywords(); });
    $('[data-grade="S"]').addEventListener('click', (event) => {
      state.grade = state.grade === 'S' ? 'all' : 'S';
      event.currentTarget.classList.toggle('active', state.grade === 'S');
      state.page = 1;
      loadKeywords();
    });
    $('#clear-filters').addEventListener('click', () => {
      state.view = 'all'; state.grade = 'all'; state.competition = 'all'; state.query = ''; state.page = 1;
      $('#view-filter').value = 'all'; $('#competition-filter').value = 'all'; $('#keyword-search').value = '';
      $('[data-grade="S"]').classList.remove('active');
      loadKeywords();
    });
    $$('.sort-button').forEach((button) => button.addEventListener('click', () => {
      if (state.sort === button.dataset.sort) state.direction = state.direction === 'desc' ? 'asc' : 'desc';
      else { state.sort = button.dataset.sort; state.direction = button.dataset.sort === 'keyword' ? 'asc' : 'desc'; }
      $$('.sort-button').forEach((node) => node.classList.toggle('active', node === button));
      state.page = 1;
      loadKeywords({ keepSelection: true });
    }));
    $('#prev-page').addEventListener('click', () => { if (state.page > 1) { state.page -= 1; loadKeywords(); } });
    $('#next-page').addEventListener('click', () => { if (state.page < state.pages) { state.page += 1; loadKeywords(); } });
    $('#select-page').addEventListener('change', (event) => {
      state.rows.forEach((row) => {
        if (event.target.checked) state.selectedKeywords.set(row.키워드, row);
        else state.selectedKeywords.delete(row.키워드);
      });
      renderRows();
      renderAdSelection();
    });
    $('#live-keyword-search').addEventListener('click', searchLiveKeywords);
    $('#close-live-keywords').addEventListener('click', () => { $('#live-keyword-results').hidden = true; });
    $('#clear-selection').addEventListener('click', () => {
      state.selectedKeywords.clear();
      renderRows();
      renderAdSelection();
      updateSelectionDock();
    });
    $('#review-ads').addEventListener('click', () => switchTab('ads'));
    $('#knowledge-search-form').addEventListener('submit', searchLiveKnowledge);
    $('#manual-kin').addEventListener('click', () => $('#kin-collect-dialog').showModal());
    $('#copy-kin-bookmarklet').addEventListener('click', copyKnowledgeBookmarklet);
    $('#save-kin-lines').addEventListener('click', saveKnowledgeLines);
    $$('.knowledge-categories .category-button').forEach((button) => button.addEventListener('click', () => {
      state.knowledgeCategory = button.dataset.knowledge;
      $$('.knowledge-categories .category-button').forEach((node) => {
        const active = node === button;
        node.classList.toggle('active', active);
        node.setAttribute('aria-pressed', String(active));
      });
      renderKnowledge();
    }));
    $('#refresh-knowledge').addEventListener('click', () => refreshTask('kin3'));
    $('#ad-plan-form').addEventListener('submit', planAds);
    $('#load-ad-groups').addEventListener('click', loadAdGroups);
    $('#push-ads').addEventListener('click', () => {
      state.pendingAdAction = 'keywords';
      $('#ad-confirm-title').textContent = '미리보기의 키워드를 등록할까요?';
      $('#ad-confirm-copy').textContent = '대상 계정과 광고그룹, 입찰 상한을 다시 확인하세요. 등록 직후에는 모두 일시중지 상태입니다.';
      $('#ad-confirm-dialog').showModal();
    });
    $('#confirm-push-ads').addEventListener('click', (event) => { event.preventDefault(); executeAds(); });
    $('#generate-ad-copy').addEventListener('click', generateAdCopy);
    $('#refresh-performance').addEventListener('click', () => refreshTask('perf'));
    $('#confirm-pause-ads').addEventListener('click', (event) => { event.preventDefault(); executePause(); });
    $('#open-archive').addEventListener('click', openArchive);
    $('#run-analysis').addEventListener('click', () => $('#run-dialog').showModal());
    $('#run-live').addEventListener('click', () => startAnalysis('live'));
    $('#refresh-operations').addEventListener('click', loadOperations);
    $('#algorithm-search').addEventListener('input', (event) => { state.algorithmQuery = event.target.value.trim(); renderAlgorithms(); });
    $('#export-view').addEventListener('click', exportCSV);
    $('#saved-view').addEventListener('click', () => {
      localStorage.setItem('chiyu-saved-view', JSON.stringify({ view: state.view, grade: state.grade, competition: state.competition, sort: state.sort, direction: state.direction }));
      toast('현재 필터와 정렬을 기본 보기로 저장했습니다.');
    });
    $('#settings-form').addEventListener('submit', saveSettings);
    $('#test-connections').addEventListener('click', testConnections);
    $('#clear-credentials').addEventListener('click', () => $('#clear-dialog').showModal());
    $('#confirm-clear').addEventListener('click', clearCredentials);
    $$('.reveal-button').forEach((button) => button.addEventListener('click', (event) => {
      event.preventDefault();
      const input = $(`#${button.dataset.reveal}`);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.textContent = show ? '숨김' : '보기';
      button.setAttribute('aria-label', `${input.name} ${show ? '숨기기' : '표시'}`);
    }));
  }

  function restoreView() {
    try {
      const saved = JSON.parse(localStorage.getItem('chiyu-saved-view') || 'null');
      if (!saved) return;
      Object.assign(state, saved, { page: 1 });
      $('#view-filter').value = state.view;
      $('#competition-filter').value = state.competition;
      $('[data-grade="S"]').classList.toggle('active', state.grade === 'S');
    } catch {
      localStorage.removeItem('chiyu-saved-view');
    }
  }

  async function init() {
    attachEvents();
    restoreView();
    // 탭별 표시 규칙(근거 배너·선택 도크)은 첫 화면에도 적용돼야 한다. 오늘 탭 데이터는 switchTab 이 부른다.
    switchTab(state.tab);
    await Promise.all([loadSummary(), loadKeywords()]);
    pollStatus();
    setInterval(pollStatus, 2500);
  }

  init();
})();
