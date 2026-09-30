// 「검색광고 → 성과 한눈에」 — 캠페인·광고그룹·광고 문구·검색어 성과를 표와 차트로 한 화면에.
//
// 2026-09-29 대표님: "대시보드에서 관리 편하게 하자 … 표랑 차트 같은 거 해서 한눈에 보이게 …
// 광고별, 그룹별 성과 … 어떤 게 지금 성과가 좋은지 보이면 좋겠네". 네이버 광고관리자의 그룹 화면
// (일별 노출·클릭 두 축 차트 + 표)을 계정 전체로 모아 본다.
//
// 경계 — 값은 엔진 `addash`(ad-dashboard)가 네이버 `/stats` 에서 받는다. 이 화면은 합치고 정렬하고
// «잘 되는 것 / 손볼 것»을 가르는 기준을 글자로 함께 보인다. 쓰기는 없다(끄기·입찰가는 「등록한 광고 관리」).
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { requestApi } from './api.js';
import { DualLine, fmtNum } from './charts.js';
import { Blank, Btn, engineRead, readable } from './marketingChannels.js';

type Metrics = { imp: number; clk: number; cost: number; ctr: number | null; cpc: number | null; rank: number | null; prev?: { imp: number; clk: number; cost: number } };
type Day = { date: string; imp: number; clk: number; cost: number };
type Base = Metrics & { id: string; on: boolean };
type CampaignRow = Base & { name: string; type: string; ours?: boolean; groups: number };
type GroupRow = Base & { name: string; campaign_id: string; campaign: string; type: string; ours?: boolean; keywords: number };
type AdRow = Base & { group_id: string; group: string; campaign: string; title: string; description: string; inspect?: string | null };
type KeywordRow = Base & { group_id: string; group: string; campaign: string; campaign_id: string; keyword: string; bid: number; outside?: boolean; share?: number | null };
type Dash = {
  period: { since: string; until: string; days: number }; prev_period: { since: string; until: string };
  totals: Metrics; prev_totals: Metrics; daily: Day[]; series: Record<string, Day[]>;
  campaigns: CampaignRow[]; groups: GroupRow[]; ads: AdRow[]; keywords: KeywordRow[];
  collected_at?: string; cached?: boolean; error?: string;
};

const PERIODS = [7, 14, 30, 90] as const;
const METRIC: Record<'imp' | 'clk' | 'cost', { name: string; color: string; format: (value: number) => string }> = {
  imp: { name: '노출수', color: '#3b78d8', format: (value) => fmtNum(value) },
  clk: { name: '클릭수', color: '#2fb35a', format: (value) => fmtNum(value) },
  cost: { name: '광고비', color: '#bd8a35', format: (value) => `${fmtNum(value)}원` }
};
const won = (value: number | null | undefined) => value === null || value === undefined ? '—' : `${fmtNum(value)}원`;
const pct = (value: number | null | undefined) => value === null || value === undefined ? '—' : `${value.toFixed(2)}%`;
const TYPE: Record<string, string> = { WEB_SITE: '파워링크', POWER_CONTENTS: '파워컨텐츠', PLACE: '플레이스', SHOPPING: '쇼핑검색', BRAND_SEARCH: '브랜드검색' };
const INSPECT: Record<string, string> = { APPROVED: '통과', ELIGIBLE: '통과', UNDER_REVIEW: '검수 중', PENDING: '검수 중', REJECTED: '반려' };

// 「잘 되는 것 / 손볼 것」 기준 — 화면에 그대로 적는다.
const MIN_IMP_FOR_CTR = 100;      // 클릭률을 견줄 때 노출이 이만큼은 있어야 한다
const NO_CLICK_IMP = 300;         // 이만큼 노출됐는데 클릭 0 → 문구·검색어가 안 맞는다
const EXPENSIVE = 2;              // 평균 클릭당 비용의 2배 넘게 쓰면 «비싸게 클릭»
const MIN_CLK_FOR_CPC = 2;

/** 기간마다 한 번 받은 값은 기억한다 — 탭을 오가도 다시 부르지 않는다(「다시 읽기」만 새로). */
const dashCache = new Map<number, Dash>();

function change(now: number, before: number | undefined): ReactNode {
  if (before === undefined) return null;
  if (!before && !now) return <span className="dash-delta">변화 없음</span>;
  if (!before) return <span className="dash-delta up">새로 생김</span>;
  const rate = (now - before) / before * 100;
  const tone = Math.abs(rate) < 1 ? '' : rate > 0 ? 'up' : 'down';
  return <span className={`dash-delta ${tone}`}>{rate > 0 ? '▲' : rate < 0 ? '▼' : ''} {Math.abs(rate).toFixed(0)}%</span>;
}

export function AdDashboard() {
  const [days, setDays] = useState<number>(7);
  const [data, setData] = useState<Dash | null>(dashCache.get(7) ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback((period: number, fresh = false) => {
    const cached = dashCache.get(period);
    if (cached && !fresh) { setData(cached); setError(''); return; }
    setLoading(true); setError('');
    engineRead<Dash>('ad-dashboard', { days: period, ...(fresh ? { fresh: 1 } : {}) })
      .then((result) => {
        if (result.error) { setError(result.error); return; }
        dashCache.set(period, result); setData(result);
      })
      .catch((reason: unknown) => setError(readable((reason as Error).message, '광고 성과')))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(days); }, [days, load]);

  // 문의 귀속 — 문의에 적힌 유입 검색어(금고). 검색어 표에 붙인다. 못 읽어도 표는 뜬다.
  const [inquiries, setInquiries] = useState<Map<string, number>>(new Map());
  useEffect(() => {
    requestApi<{ keywords?: Array<{ name: string; n: number }> }>('marketingAnalytics', { days, adSpend: 0 })
      .then((result) => setInquiries(new Map((result.keywords ?? []).map((row) => [row.name, Number(row.n ?? 0)] as const))))
      .catch(() => setInquiries(new Map()));
  }, [days]);

  const [scope, setScope] = useState('');
  const [leftMetric, setLeftMetric] = useState<'imp' | 'clk' | 'cost'>('imp');
  const [rightMetric, setRightMetric] = useState<'imp' | 'clk' | 'cost'>('clk');

  const series = useMemo(() => !data ? [] : scope ? data.series[scope] ?? [] : data.daily, [data, scope]);
  const scopeName = useMemo(() => {
    if (!data || !scope) return '계정 전체';
    const campaign = data.campaigns.find((item) => item.id === scope);
    if (campaign) return `캠페인 「${campaign.name}」`;
    const group = data.groups.find((item) => item.id === scope);
    return group ? `광고그룹 「${group.name}」` : '계정 전체';
  }, [data, scope]);

  return <section className="mkc-section ads-dash">
    <div className="section-head"><div><h2>성과 한눈에</h2>
      <p>{data ? <>{data.period.since} ~ {data.period.until}({data.period.days}일, 어제까지) · 직전 {data.period.days}일({data.prev_period.since} ~ {data.prev_period.until})과 비교</> : '네이버 검색광고 실적(어제까지)'}</p></div>
      <div className="mkc-toolbar">
        <span className="dash-periods" role="tablist" aria-label="기간">{PERIODS.map((period) =>
          <button key={period} type="button" role="tab" aria-selected={days === period} className={days === period ? 'on' : ''} onClick={() => setDays(period)}>{period}일</button>)}</span>
        <Btn kind="quiet" disabled={loading} onClick={() => load(days, true)}><RefreshCw className={loading ? 'spin' : ''} />다시 읽기</Btn>
      </div></div>
    {loading && <div className="ads-activity" role="status"><RefreshCw className="spin" aria-hidden /><span>네이버에서 {days}일 성과를 읽는 중 — 캠페인·그룹·문구·검색어를 한꺼번에 받습니다(10~30초)</span><i aria-hidden /></div>}
    {error && <Blank title="성과를 읽지 못했습니다" why={error} todo="잠시 뒤 「다시 읽기」를 눌러 주세요." />}
    {data && <>
      <Tiles data={data} />
      <figure className="dash-chart">
        <figcaption>
          <strong>일별 추이 — {scopeName}</strong>
          <span className="ads-row">
            <select aria-label="차트 범위" value={scope} onChange={(event) => setScope(event.target.value)}>
              <option value="">계정 전체</option>
              <optgroup label="캠페인">{data.campaigns.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>
              <optgroup label="광고그룹">{data.groups.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.campaign}</option>)}</optgroup>
            </select>
            <MetricPick label="왼쪽 축" value={leftMetric} onChange={setLeftMetric} />
            <MetricPick label="오른쪽 축" value={rightMetric} onChange={setRightMetric} />
          </span>
        </figcaption>
        <div className="dash-legend"><i style={{ background: METRIC[leftMetric].color }} />{METRIC[leftMetric].name}(왼쪽) <i style={{ background: METRIC[rightMetric].color }} />{METRIC[rightMetric].name}(오른쪽) · 점에 마우스를 올리면 그날 값</div>
        <DualLine points={series.map((day) => ({ label: `${Number(day.date.slice(5, 7))}.${Number(day.date.slice(8, 10))}.`, a: day[leftMetric], b: day[rightMetric] }))}
          left={METRIC[leftMetric]} right={METRIC[rightMetric]} />
      </figure>
      <Verdicts data={data} inquiries={inquiries} onScope={setScope} />
      <Tables data={data} inquiries={inquiries} onScope={setScope} />
      <p className="mkc-foot">네이버 `/stats` 실측 · {data.collected_at ? `${data.collected_at.replace('T', ' ')} 받음` : ''}{data.cached ? '(10분 안에 받은 값)' : ''}. 오늘 값은 네이버가 집계 중이라 빼고 어제까지 봅니다.
        실적이 없는 캠페인·그룹·문구·검색어는 0 으로 보입니다. 끄기·입찰가 바꾸기는 「등록한 광고 관리」에서 합니다.</p>
    </>}
  </section>;
}

function MetricPick({ label, value, onChange }: { label: string; value: 'imp' | 'clk' | 'cost'; onChange: (value: 'imp' | 'clk' | 'cost') => void }) {
  return <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value as 'imp' | 'clk' | 'cost')}>
    {(['imp', 'clk', 'cost'] as const).map((key) => <option key={key} value={key}>{label}: {METRIC[key].name}</option>)}
  </select>;
}

function Tiles({ data }: { data: Dash }) {
  const t = data.totals; const p = data.prev_totals;
  const tiles: Array<{ label: string; value: string; delta: ReactNode; note?: string }> = [
    { label: '노출수', value: fmtNum(t.imp), delta: change(t.imp, p.imp) },
    { label: '클릭수', value: fmtNum(t.clk), delta: change(t.clk, p.clk) },
    { label: '클릭률', value: pct(t.ctr), delta: t.ctr !== null && p.ctr !== null ? change(t.ctr, p.ctr) : null, note: '클릭 ÷ 노출' },
    { label: '광고비', value: won(t.cost), delta: change(t.cost, p.cost), note: 'VAT 별도' },
    { label: '클릭당 비용', value: won(t.cpc), delta: t.cpc !== null && p.cpc !== null ? change(t.cpc, p.cpc) : null },
    { label: '평균 노출 순위', value: t.rank ? `${t.rank}위` : '—', delta: null, note: '노출 가중 평균' }
  ];
  return <div className="dash-tiles">{tiles.map((tile) => <div key={tile.label} className="dash-tile">
    <small>{tile.label}</small><b>{tile.value}</b>
    <span>{tile.delta ?? <span className="dash-delta">—</span>} {tile.note && <em>{tile.note}</em>}</span>
  </div>)}</div>;
}

/** 지금 잘 되는 것 / 손볼 것 — 기준을 글자로 함께 적는다. */
function Verdicts({ data, inquiries, onScope }: { data: Dash; inquiries: Map<string, number>; onScope: (id: string) => void }) {
  const avgCpc = data.totals.cpc;
  const kw = data.keywords.filter((row) => !row.outside);
  const outside = data.keywords.filter((row) => row.outside && (row.share ?? 0) >= 30 && row.cost > 0);
  const topClicks = [...kw].filter((row) => row.clk > 0).sort((a, b) => b.clk - a.clk || (a.cpc ?? 1e9) - (b.cpc ?? 1e9)).slice(0, 5);
  const topCtr = [...kw].filter((row) => row.imp >= MIN_IMP_FOR_CTR && row.clk > 0).sort((a, b) => (b.ctr ?? 0) - (a.ctr ?? 0)).slice(0, 3);
  const withInquiry = kw.filter((row) => (inquiries.get(row.keyword) ?? 0) > 0).sort((a, b) => (inquiries.get(b.keyword) ?? 0) - (inquiries.get(a.keyword) ?? 0)).slice(0, 5);
  const noClick = [...kw].filter((row) => row.imp >= NO_CLICK_IMP && row.clk === 0).sort((a, b) => b.imp - a.imp).slice(0, 5);
  const pricey = avgCpc ? [...kw].filter((row) => row.clk >= MIN_CLK_FOR_CPC && (row.cpc ?? 0) >= avgCpc * EXPENSIVE).sort((a, b) => b.cost - a.cost).slice(0, 5) : [];
  const silentGroups = data.groups.filter((row) => row.on && row.type === 'WEB_SITE' && row.imp === 0 && row.keywords > 0);
  const rejected = data.ads.filter((row) => row.inspect === 'REJECTED');
  const line = (row: KeywordRow, text: string) => <li key={`${row.group_id}-${row.keyword}`}><b>{row.keyword}</b> <small>{row.group}</small> — {text}</li>;
  return <div className="dash-verdicts">
    <div className="dash-card good">
      <strong>지금 잘 되는 것</strong>
      {topClicks.length ? <><small>클릭이 많은 검색어</small><ul>{topClicks.map((row) => line(row, `클릭 ${fmtNum(row.clk)} · 클릭당 ${won(row.cpc)} · ${row.rank ?? '—'}위`))}</ul></> : <p>이 기간에 클릭이 난 검색어가 없습니다.</p>}
      {topCtr.length > 0 && <><small>클릭률이 높은 검색어(노출 {MIN_IMP_FOR_CTR}회 이상)</small><ul>{topCtr.map((row) => line(row, `클릭률 ${pct(row.ctr)} · 노출 ${fmtNum(row.imp)}`))}</ul></>}
      {withInquiry.length > 0 && <><small>문의까지 온 검색어(문의에 적힌 유입 검색어)</small><ul>{withInquiry.map((row) => line(row, `문의 ${inquiries.get(row.keyword)}건 · 클릭 ${fmtNum(row.clk)}`))}</ul></>}
    </div>
    <div className="dash-card fix">
      <strong>손볼 것</strong>
      {outside.length > 0 && <><small>광고비 대부분이 등록하지 않은 검색어(확장검색 등)에서 나갔습니다 — 어떤 검색어였는지는 이 앱이 아직 못 받습니다</small>
        <ul>{outside.map((row) => <li key={row.id}><b>{row.group}</b> — 광고비 {won(row.cost)}({row.share}%) · 클릭 {fmtNum(row.clk)} · 클릭당 {won(row.cpc)}</li>)}</ul></>}
      {noClick.length > 0 && <><small>노출 {NO_CLICK_IMP}회 넘게 떴는데 클릭 0 — 검색어와 문구가 안 맞을 수 있습니다</small><ul>{noClick.map((row) => line(row, `노출 ${fmtNum(row.imp)} · ${row.rank ?? '—'}위`))}</ul></>}
      {pricey.length > 0 && <><small>클릭당 비용이 평균({won(avgCpc)})의 {EXPENSIVE}배 이상</small><ul>{pricey.map((row) => line(row, `클릭당 ${won(row.cpc)} · 광고비 ${won(row.cost)} · 입찰가 ${won(row.bid)}`))}</ul></>}
      {silentGroups.length > 0 && <><small>켜져 있는데 이 기간 노출 0 인 광고그룹 — 검수·입찰가·예산을 확인하세요</small>
        <ul>{silentGroups.map((row) => <li key={row.id}><button type="button" className="ads-kw-toggle" onClick={() => onScope(row.id)}>{row.name}</button> <small>{row.campaign}</small> — 검색어 {fmtNum(row.keywords)}개</li>)}</ul></>}
      {rejected.length > 0 && <><small>검수에서 반려된 광고 문구</small><ul>{rejected.map((row) => <li key={row.id}><b>{row.title}</b> <small>{row.group}</small></li>)}</ul></>}
      {!outside.length && !noClick.length && !pricey.length && !silentGroups.length && !rejected.length && <p>이 기간 기준에 걸린 것이 없습니다.</p>}
    </div>
  </div>;
}

type TabKey = 'campaigns' | 'groups' | 'ads' | 'keywords';
type SortKey = 'name' | 'imp' | 'clk' | 'ctr' | 'cost' | 'cpc' | 'rank' | 'delta' | 'inq';
const PAGE = 50;

function Tables({ data, inquiries, onScope }: { data: Dash; inquiries: Map<string, number>; onScope: (id: string) => void }) {
  const [tab, setTab] = useState<TabKey>('groups');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'clk', dir: -1 });
  const [activeOnly, setActiveOnly] = useState(true);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const totalCost = Math.max(1, data.totals.cost);
  type Row = Base & { key: string; name: string; sub: string; extra?: ReactNode; scope?: string; inq?: number };
  const rows = useMemo<Row[]>(() => {
    const pick: Record<TabKey, Row[]> = {
      campaigns: data.campaigns.map((row) => ({ ...row, key: row.id, name: row.name, sub: `${TYPE[row.type] ?? row.type} · 그룹 ${row.groups}개${row.ours ? ' · 앱에서 만듦' : ''}`, scope: row.id })),
      groups: data.groups.map((row) => ({ ...row, key: row.id, name: row.name, sub: `${row.campaign} · ${TYPE[row.type] ?? row.type}${row.type === 'WEB_SITE' ? ` · 검색어 ${row.keywords}개` : ''}${row.ours ? ' · 앱에서 만듦' : ''}`, scope: row.id })),
      ads: data.ads.map((row) => ({ ...row, key: row.id, name: row.title || '(제목 없음)', sub: `${row.group} · ${row.campaign}`, extra: <><small className="dash-desc">{row.description}</small>{row.inspect && <small className={`ads-badge ${INSPECT[row.inspect] === '통과' ? 'rec' : ''}`}>{INSPECT[row.inspect] ?? row.inspect}</small>}</> })),
      keywords: data.keywords.map((row) => ({ ...row, key: `${row.group_id}-${row.id}`, name: row.keyword,
        sub: row.outside ? `${row.group} · 그룹 합계 − 등록 검색어 합 · 그룹 광고비의 ${row.share ?? 0}%` : `${row.group} · 입찰가 ${won(row.bid)}`,
        inq: row.outside ? 0 : inquiries.get(row.keyword) ?? 0 }))
    };
    const needle = query.trim().toLowerCase();
    const value = (row: Row): number | string => sort.key === 'name' ? row.name
      : sort.key === 'delta' ? row.clk - (row.prev?.clk ?? 0) : sort.key === 'inq' ? row.inq ?? 0
        : sort.key === 'rank' ? row.rank ?? (sort.dir === 1 ? 1e9 : -1) : (row[sort.key] ?? -1);
    return pick[tab]
      .filter((row) => !activeOnly || row.imp > 0 || (row.prev?.imp ?? 0) > 0)
      .filter((row) => !needle || `${row.name} ${row.sub}`.toLowerCase().includes(needle))
      .sort((a, b) => { const x = value(a); const y = value(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
  }, [data, tab, sort, activeOnly, query, inquiries]);
  const counts: Record<TabKey, number> = { campaigns: data.campaigns.length, groups: data.groups.length, ads: data.ads.length, keywords: data.keywords.length };
  const labels: Record<TabKey, string> = { campaigns: '캠페인', groups: '광고그룹', ads: '광고 문구', keywords: '검색어' };
  const head = (key: SortKey, text: string, num = true) => <th className={num ? 'num' : ''} aria-sort={sort.key === key ? (sort.dir === -1 ? 'descending' : 'ascending') : 'none'}>
    <button type="button" className="dash-sort" onClick={() => setSort((current) => ({ key, dir: current.key === key ? (current.dir === -1 ? 1 : -1) : (key === 'name' || key === 'rank' || key === 'cpc' ? 1 : -1) }))}>
      {text}{sort.key === key ? (sort.dir === -1 ? ' ▼' : ' ▲') : ''}</button></th>;
  const topClick = Math.max(0, ...rows.map((row) => row.clk));
  return <div className="dash-tables">
    <div className="dash-tabbar">
      <span role="tablist" aria-label="표">{(Object.keys(labels) as TabKey[]).map((key) =>
        <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => { setTab(key); setLimit(PAGE); }}>{labels[key]} <small>{fmtNum(counts[key])}</small></button>)}</span>
      <span className="ads-row">
        <input aria-label="찾기" placeholder={`${labels[tab]} 찾기`} value={query} onChange={(event) => { setQuery(event.target.value); setLimit(PAGE); }} />
        <label className="dash-check"><input type="checkbox" checked={activeOnly} onChange={(event) => setActiveOnly(event.target.checked)} /> 노출 있는 것만</label>
      </span>
    </div>
    <div className="table-scroll"><table className="dense mkc-table dash-table">
      <thead><tr>{head('name', labels[tab], false)}<th>상태</th>{head('imp', '노출')}{head('clk', '클릭')}{head('ctr', '클릭률')}{head('cost', '광고비')}<th className="dash-share">광고비 비중</th>{head('cpc', '클릭당 비용')}{head('rank', '평균 순위')}{head('delta', '클릭 변화')}{tab === 'keywords' && head('inq', '문의')}</tr></thead>
      <tbody>{rows.slice(0, limit).map((row) => <tr key={row.key} className={row.on ? '' : 'ads-muted'}>
        <td><div className="dash-name">
          <span className="dash-title">{row.scope ? <button type="button" className="ads-kw-toggle" title="차트를 이것으로 좁혀 보기" onClick={() => onScope(row.scope ?? '')}><b>{row.name}</b></button> : <b>{row.name}</b>}
            {row.clk > 0 && row.clk === topClick && <small className="ads-badge rec">클릭 1위</small>}</span>
          <small>{row.sub}</small>{row.extra}
        </div></td>
        <td>{row.on ? '켜짐' : '꺼짐'}</td>
        <td className="num">{fmtNum(row.imp)}</td><td className="num"><b>{fmtNum(row.clk)}</b></td>
        <td className="num">{pct(row.ctr)}</td><td className="num">{won(row.cost)}</td>
        <td className="dash-share"><span className="dash-bar"><i style={{ width: `${Math.min(100, row.cost / totalCost * 100)}%` }} /></span><small>{row.cost ? `${(row.cost / totalCost * 100).toFixed(0)}%` : ''}</small></td>
        <td className="num">{won(row.cpc)}</td><td className="num">{row.rank ? `${row.rank}위` : '—'}</td>
        <td className="num">{change(row.clk, row.prev?.clk)}</td>
        {tab === 'keywords' && <td className="num">{row.inq ? `${row.inq}건` : '—'}</td>}
      </tr>)}</tbody></table></div>
    {!rows.length && <p className="mkc-foot">{activeOnly ? '이 기간에 노출된 것이 없습니다 — 「노출 있는 것만」을 끄면 전부 보입니다.' : '찾는 것이 없습니다.'}</p>}
    {rows.length > limit && <div className="ads-row"><Btn kind="quiet" onClick={() => setLimit((current) => current + PAGE)}>더 보기 ({fmtNum(rows.length - limit)}개 남음)</Btn></div>}
    <p className="mkc-foot">「클릭 변화」는 직전 같은 길이 기간 대비입니다. 이름을 누르면 위 차트가 그 캠페인·그룹으로 좁혀집니다{tab === 'keywords' ? ' · 「문의」는 문의에 적힌 유입 검색어 기준입니다' : ''}. 짧은 기간·적은 노출은 우연이 크게 섞입니다.</p>
  </div>;
}

