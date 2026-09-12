// 영업·경영·마케팅 분석 화면(2026-09-12).
//
// 경계 — 한 숫자는 한 곳에서만 계산한다(금고 localVault 의 salesAnalytics·managementAnalytics·marketingAnalytics).
//   마케팅  노출 → 문의        마케팅 홈 아래 「분석」
//   영업    문의 → 상담 → 착수  경영 분석 「영업」 탭 + 문의·상담 윗단 띠
//   경영    착수 이후          경영 분석 「경영」 탭 + 사건 상세 수납 기록
// 화면은 계산하지 않는다. 금고가 낸 값(표본 수·구간·당겨 잡은 값)을 그대로 그린다.
import { useCallback, useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { requestApi } from './api.js';
import {
  BoxRows, Bars, ChartEmpty, ChartFrame, Donut, DualBars, FitNote, Forest, Heatmap, LogitCurves, Pareto, Scatter, Undecided,
  fmtCompact, fmtInterval, fmtNum, fmtPct, fmtWon, isUndecided, type Fit, type Interval
} from './charts.js';
import { diseaseLabels, inquirySources, LOST_REASON_OPTIONS, statusLabels } from './labels.js';

// ── 작은 부품 ────────────────────────────────────────────────────

function Btn({ children, onClick, type = 'button', kind = 'primary', disabled = false, icon }: { children: ReactNode; onClick?: () => void; type?: 'button' | 'submit'; kind?: 'primary' | 'secondary' | 'quiet' | 'danger'; disabled?: boolean; icon?: ReactNode }) {
  return <button type={type} onClick={onClick} disabled={disabled} className={`button ${kind}`}>{icon}{children}</button>;
}
function Note({ title, children, tone = 'info' }: { title: string; children: ReactNode; tone?: 'info' | 'warning' | 'danger' | 'success' }) {
  return <div className={`notice ${tone}`}>{tone === 'warning' || tone === 'danger' ? <AlertTriangle /> : <CheckCircle2 />}<div><strong>{title}</strong><p>{children}</p></div></div>;
}
function Waiting({ label = '분석을 계산하는 중' }: { label?: string }) {
  return <div className="integrated-busy"><RefreshCw className="spin" /><span>{label}</span></div>;
}

function useAnalysis<T>(operation: string, payload: Record<string, unknown> = {}) {
  const key = JSON.stringify(payload);
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>({ data: null, error: '', loading: true });
  const load = useCallback(() => {
    setState((current) => ({ ...current, loading: true, error: '' }));
    requestApi<T>(operation, JSON.parse(key) as Record<string, unknown>)
      .then((data) => setState({ data, error: '', loading: false }))
      .catch((error: unknown) => setState({ data: null, error: (error as Error).message, loading: false }));
  }, [operation, key]);
  useEffect(() => { load(); }, [load]);
  return { ...state, reload: load };
}

/** 엔진의 이번 달 네이버 광고비. 미리보기(데모) 값이면 실측이 아니므로 비용에 넣지 않는다. */
export function useAdSpend(): { spend: number | null; demo: boolean; ready: boolean } {
  const [value, setValue] = useState<{ spend: number | null; demo: boolean; ready: boolean }>({ spend: null, demo: false, ready: false });
  useEffect(() => {
    let alive = true;
    if (!window.chiyu?.marketingConsole) { setValue({ spend: null, demo: false, ready: true }); return; }
    void window.chiyu.marketingConsole('today').then((result) => {
      if (!alive) return;
      const line = String(result.data?.line ?? '');
      const found = line.match(/이번 달 ([\d,]+)원/)?.[1];
      setValue({ spend: found ? Number(found.replace(/,/g, '')) : null, demo: result.data?.demo === true, ready: true });
    }).catch(() => { if (alive) setValue({ spend: null, demo: false, ready: true }); });
    return () => { alive = false; };
  }, []);
  return value;
}

/** 표본이 작을 때 맨 위에 거는 한 줄. 무엇을 믿고 무엇을 보류해야 하는지 먼저 말한다. */
function SampleBanner({ n, what, threshold = 30, advice = '응답 속도·방치 문의처럼 건수로 바로 행동할 수 있는 지표를 먼저 보십시오.' }: { n: number; what: string; threshold?: number; advice?: string }) {
  if (n >= threshold) return null;
  return <Note tone="warning" title={`${what} ${fmtNum(n)}건 — 비율은 아직 판단 근거가 약합니다`}>
    표본이 {fmtNum(threshold)}건보다 적으면 비율의 95% 구간이 넓습니다. 그림은 건수 중심으로 읽고, 「판단 보류」가 붙은 비율로 결론을 내리지 마십시오. {advice}
  </Note>;
}

function MetricLine({ items }: { items: Array<{ label: string; value: ReactNode; note?: ReactNode; tone?: 'warn' | 'good' }> }) {
  return <dl className="analysis-metrics">{items.map((item) => <div key={item.label} className={item.tone ?? ''}>
    <dt>{item.label}</dt><dd>{item.value}</dd>{item.note !== undefined && <small>{item.note}</small>}
  </div>)}</dl>;
}

const rateText = (rate: Interval) => rate.rate === null ? '계산 불가' : <>{fmtInterval(rate)}{isUndecided(rate) && <Undecided />}</>;
const disease = (id: string) => diseaseLabels[id] ?? id;

// ── 영업 ────────────────────────────────────────────────────────

type Grouped = { prior: { mean: number; alpha: number; beta: number; fitted: boolean }; rows: Array<{ name: string; n: number; consulted: number; converted: number; lost: number; rate: Interval; shrunk: number; undecided: boolean }> };
type SalesData = {
  total: number; open: number; lost: number; converted: number;
  cohorts: Array<{ month: string; n: number; consulted: number; converted: number; open: number; lost: number; consultRate: Interval; convertRate: Interval; convertOfResolved: Interval }>;
  stages: { toConsult: Interval; toConvert: Interval; overall: Interval; overallResolved: Interval };
  speed: { n: number; missing: number; median: number | null; p90: number | null; within1h: Interval; within24h: Interval; bins: Array<{ label: string; count: number }>; box: { n: number; min: number; q1: number; median: number; q3: number; max: number } | null };
  pipeline: { byStatus: Array<{ status: string; count: number }>; items: Array<{ id: string; name: string; source: string; status: string; ageDays: number; nextContactAt: string | null; overdue: boolean; stale: boolean; responded: boolean }> };
  lostReasons: Array<{ label: string; count: number; share: number; cumulative: number }>;
  bySource: Grouped; byKeyword: Grouped; byCampaign: Grouped;
  velocity: { open: number; winRate: number; avgValue: number | null; avgValueSource: string | null; cycleDays: number | null; value: number | null };
  reference: { speed: string };
};

const hoursText = (hours: number | null) => hours === null ? '—' : hours < 1 ? `${Math.round(hours * 60)}분` : hours < 48 ? `${fmtNum(hours, 1)}시간` : `${fmtNum(hours / 24, 1)}일`;

export function SalesAnalysis() {
  const { data, error, loading, reload } = useAnalysis<SalesData>('salesAnalytics');
  if (loading && !data) return <Waiting />;
  if (error || !data) return <Note tone="danger" title="영업 분석을 불러오지 못했습니다">{error}</Note>;
  const d = data;
  const stale = d.pipeline.items.filter((item) => item.stale || item.overdue);
  return <div className="analysis">
    <SampleBanner n={d.total} what="문의" />
    <MetricLine items={[
      { label: '문의', value: fmtNum(d.total), note: `열림 ${d.open} · 착수 ${d.converted} · 놓침 ${d.lost}` },
      { label: '문의 → 착수', value: rateText(d.stages.overall), note: `끝난 건만 보면 ${fmtInterval(d.stages.overallResolved)}` },
      { label: '첫 회신 중앙값', value: hoursText(d.speed.median), note: `1시간 안 ${fmtInterval(d.speed.within1h)}`, ...(d.speed.median !== null && d.speed.median > 24 ? { tone: 'warn' as const } : {}) },
      { label: '방치·약속 지남', value: fmtNum(stale.length), note: '다음 연락이 없는 3일 넘은 문의 + 연락 약속이 지난 문의', ...(stale.length ? { tone: 'warn' as const } : {}) },
      { label: '파이프라인 속도', value: d.velocity.value === null ? '계산 불가' : `하루 ${fmtWon(d.velocity.value)}`, note: d.velocity.value === null ? '착수 기록과 착수금(또는 가정값)이 있어야 셉니다' : '열린 문의 × 착수율 × 평균 착수금 ÷ 주기' }
    ]} />

    <div className="analysis-grid">
      <ChartFrame title="문의 → 상담 → 착수" definition="모든 문의를 끝까지 따라갑니다. 막대는 건수, 오른쪽은 앞 단계 대비 비율과 95% 구간입니다." n={d.total}
        table={{ head: ['단계', '건수', '비율(95% 구간)'], rows: [['문의', d.total, '—'], ['상담까지', d.stages.toConsult.k, fmtInterval(d.stages.toConsult)], ['착수', d.stages.toConvert.k, fmtInterval(d.stages.toConvert)]] }}>
        <Bars items={[
          { label: '문의 접수', value: d.total },
          { label: '상담까지', value: d.stages.toConsult.k, note: `문의 대비 ${fmtInterval(d.stages.toConsult)}` },
          { label: '착수', value: d.stages.toConvert.k, note: `상담 대비 ${fmtInterval(d.stages.toConvert)}` }
        ]} />
      </ChartFrame>
      <ChartFrame title="접수 달별 코호트" definition="같은 달에 들어온 문의를 묶어 끝까지 따라갑니다. 칸의 진하기는 비율, 괄호는 건수입니다. 열린 문의가 많은 최근 달은 아직 끝나지 않았습니다." n={d.cohorts.length ? d.total : 0}
        table={{ head: ['접수 달', '문의', '상담률', '착수율', '끝난 건 중 착수', '열림'], rows: d.cohorts.map((row) => [row.month, row.n, fmtInterval(row.consultRate), fmtInterval(row.convertRate), fmtInterval(row.convertOfResolved), row.open]) }}>
        <div style={{ '--cols': 4 } as CSSProperties}>
          <Heatmap rows={d.cohorts.map((row) => row.month)} cols={['문의', '상담률', '착수율', '끝난 건 중 착수']} cell={(month, col) => {
            const row = d.cohorts.find((item) => item.month === month)!;
            if (col === '문의') return { value: null, text: `${row.n}건 · 열림 ${row.open}` };
            const rate = col === '상담률' ? row.consultRate : col === '착수율' ? row.convertRate : row.convertOfResolved;
            return { value: rate.rate, text: rate.rate === null ? '—' : `${fmtPct(rate.rate)} (${rate.k}/${rate.n})` };
          }} />
        </div>
      </ChartFrame>
    </div>

    <div className="analysis-grid">
      <ChartFrame title="첫 회신까지 걸린 시간" definition="접수에서 처음 상태를 바꾼 때(또는 적어 둔 첫 회신 시각)까지입니다. 응답 속도는 유효 문의 전환의 가장 큰 변수입니다." n={d.speed.n}
        badge={d.speed.missing ? <span className="chart-n">기록 없음 {d.speed.missing}</span> : null}
        footnote={<>{d.reference.speed}. 90% 문의가 {hoursText(d.speed.p90)} 안에 회신을 받았습니다.</>}
        table={{ head: ['구간', '건수'], rows: d.speed.bins.map((bin) => [bin.label, bin.count]) }}>
        {d.speed.n ? <><Bars items={d.speed.bins.map((bin, index) => ({ label: bin.label, value: bin.count, ...(index >= 2 && bin.count ? { tone: 'warn' as const } : {}) }))} />
          <BoxRows unit="시간" rows={[{ label: '분포', box: d.speed.box }]} /></> : <ChartEmpty title="아직 잴 응답이 없습니다" reason="문의 상태를 처음 바꾸면 그 시각이 첫 회신으로 기록됩니다." />}
      </ChartFrame>
      <ChartFrame title="놓친 이유" definition="미착수·종료로 끝난 문의의 이유를 큰 순으로 늘어놓고 누적 비율을 그립니다. 80% 선까지가 손볼 곳입니다." n={d.lost}
        table={{ head: ['이유', '건수', '비중', '누적'], rows: d.lostReasons.map((row) => [row.label, row.count, fmtPct(row.share), fmtPct(row.cumulative)]) }}>
        <Pareto items={d.lostReasons} />
        {d.lostReasons.find((row) => row.label === '미기록') && <p className="chart-note">「미기록」이 있으면 문의 상세에서 놓친 이유를 골라 주십시오. 이유가 쌓여야 처방이 보입니다.</p>}
      </ChartFrame>
    </div>

    <div className="analysis-grid">
      <ChartFrame title="경로별 착수율" definition="점은 관측 비율, 막대는 95% 구간, 속 빈 점은 전체 쪽으로 당겨 잡은 값입니다. 표본이 적은 경로의 극단값을 1등으로 올리지 않기 위해서입니다." n={d.total}
        footnote={`세로 점선은 사전값 ${fmtPct(d.bySource.prior.mean)}${d.bySource.prior.fitted ? '(경로들에서 잰 값)' : '(가정값 — 경로가 셋 미만)'}입니다.`}
        table={{ head: ['경로', '문의', '착수', '착수율(95% 구간)', '당겨 잡은 값'], rows: d.bySource.rows.map((row) => [row.name, row.n, row.converted, fmtInterval(row.rate), fmtPct(row.shrunk)]) }}>
        <Forest rows={d.bySource.rows.map((row) => ({ label: row.name, rate: row.rate, shrunk: row.shrunk }))} reference={d.bySource.prior.mean} referenceLabel="사전값" />
      </ChartFrame>
      <ChartFrame title="검색어·캠페인별 착수" definition="문의에 적은 유입 검색어·캠페인 코드로 묶습니다. 광고·글이 착수까지 이어졌는지 보는 성과 고리입니다." n={d.byKeyword.rows.reduce((sum, row) => sum + row.n, 0)}>
        {d.byKeyword.rows.length || d.byCampaign.rows.length ? <Forest rows={[...d.byKeyword.rows.map((row) => ({ label: row.name, rate: row.rate, shrunk: row.shrunk })), ...d.byCampaign.rows.map((row) => ({ label: `캠페인 ${row.name}`, rate: row.rate, shrunk: row.shrunk }))]} reference={d.byKeyword.prior.mean} />
          : <ChartEmpty title="아직 유입 검색어가 적힌 문의가 없습니다" reason="새 문의를 받을 때 「유입 검색어」·「캠페인 코드」를 적으면 여기에 쌓입니다." />}
      </ChartFrame>
    </div>

    <section className="surface analysis-table">
      <div className="section-head"><div><h2>열린 문의</h2><p>오래된 순입니다. 다음 연락이 없는 3일 넘은 문의와 약속이 지난 문의에 표시를 붙입니다.</p></div>
        <Btn kind="secondary" icon={<RefreshCw />} onClick={reload}>다시 계산</Btn></div>
      {d.pipeline.items.length ? <div className="table-scroll"><table><thead><tr><th>문의자</th><th>경로</th><th>상태</th><th className="num">경과</th><th>다음 연락</th><th>표시</th></tr></thead>
        <tbody>{d.pipeline.items.map((item) => <tr key={item.id}><td><strong>{item.name}</strong></td><td>{item.source}</td><td>{statusLabels[item.status] ?? item.status}</td>
          <td className="num">{fmtNum(item.ageDays, 1)}일</td><td>{item.nextContactAt ? new Date(item.nextContactAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '없음'}</td>
          <td>{[item.overdue && '약속 지남', item.stale && '방치', !item.responded && '미응답'].filter(Boolean).join(' · ') || '—'}</td></tr>)}</tbody></table></div>
        : <ChartEmpty title="열린 문의가 없습니다" reason="새 문의·상담 완료·착수 검토 상태의 문의가 여기에 모입니다." />}
    </section>
  </div>;
}

/** 문의·상담 화면 윗단 띠 — 영업의 지금 상태를 한 줄로. */
export function PipelineStrip() {
  const { data } = useAnalysis<SalesData>('salesAnalytics');
  if (!data) return null;
  const stale = data.pipeline.items.filter((item) => item.stale).length;
  const overdue = data.pipeline.items.filter((item) => item.overdue).length;
  return <div className="pipeline-strip" role="status">
    <span><b>{data.open}</b> 열린 문의 ({data.pipeline.byStatus.map((row) => `${statusLabels[row.status] ?? row.status} ${row.count}`).join(' · ')})</span>
    <span className={overdue ? 'warn' : ''}><b>{overdue}</b> 연락 약속 지남</span>
    <span className={stale ? 'warn' : ''}><b>{stale}</b> 방치(3일 넘게 다음 연락 없음)</span>
    <span><b>{hoursText(data.speed.median)}</b> 첫 회신 중앙값{data.speed.n ? ` · 1시간 안 ${fmtPct(data.speed.within1h.rate)}` : ''}</span>
  </div>;
}

// ── 경영 ────────────────────────────────────────────────────────

type Box = { n: number; min: number; q1: number; median: number; q3: number; max: number } | null;
type ManagementData = {
  totals: { cases: number; open: number; closed: number; withFee: number; retainerDue: number; retainerPaid: number; outstanding: number; contingencyOpen: number; contingencyPaid: number; refunded: number; collectionRate: number | null };
  months: Array<{ month: string; contracted: number; collected: number; refunded: number; newCases: number; closed: number; net: number }>;
  aging: Array<{ label: string; count: number; amount: number }>;
  stageAging: Array<{ stage: string; count: number; box: Box; known: number }>;
  stale: Array<{ caseId: string; title: string; stage: string; days: number; known: boolean }>;
  deadlineLoad: { overdue: number; weeks: Array<{ label: string; count: number }> };
  feeByDisease: Array<{ diseaseId: string; n: number; avgRetainer: number; avgContingency: number }>;
  cycleByDisease: Array<{ diseaseId: string; box: Box }>;
  acquisition: { marketingCost: number | null; intakes: number; cac: number | null; avgRetainer: number | null; paybackRatio: number | null };
};

export function ManagementAnalysis({ children }: { children?: ReactNode }) {
  const ad = useAdSpend();
  const adSpend = ad.ready && !ad.demo && ad.spend ? ad.spend : 0;
  const { data, error, loading, reload } = useAnalysis<ManagementData>('managementAnalytics', { adSpend });
  if (loading && !data) return <Waiting />;
  if (error || !data) return <Note tone="danger" title="경영 분석을 불러오지 못했습니다">{error}</Note>;
  const d = data; const t = d.totals;
  return <div className="analysis">
    <SampleBanner n={t.cases} what="사건" threshold={10} advice="미수 금액·오래 머문 사건·기한 부하처럼 건별로 바로 확인할 수 있는 값을 먼저 보십시오." />
    <MetricLine items={[
      { label: '약정 착수금(부가세 반영)', value: fmtWon(t.retainerDue), note: `약정이 적힌 사건 ${t.withFee} / ${t.cases}` },
      { label: '받은 착수금', value: fmtWon(t.retainerPaid), note: `수납률 ${fmtPct(t.collectionRate)}` },
      { label: '미수', value: fmtWon(t.outstanding), ...(t.outstanding > 0 ? { tone: 'warn' as const } : {}), note: '약정 − 받은 착수금(환불 차감)' },
      { label: '미확정 성공보수', value: fmtWon(t.contingencyOpen), note: '진행 중 사건의 약정 합계 · 확률을 곱하지 않습니다' },
      { label: '진행 / 종결', value: `${t.open} / ${t.closed}`, note: `받은 성공보수 ${fmtWon(t.contingencyPaid)}` }
    ]} />
    <div className="analysis-grid">
      <ChartFrame title="달별 약정과 수납" definition="약정은 약정일, 수납은 입금일 기준입니다. 같은 값으로 보지 않습니다 — 착수금은 나눠 들어오고 환불이 있습니다. 선은 그 달 약정 대비 순수납 비율입니다." n={d.months.length}
        table={{ head: ['달', '약정', '수납', '환불', '신규 사건', '종결'], rows: d.months.map((row) => [row.month, fmtWon(row.contracted), fmtWon(row.collected), fmtWon(row.refunded), row.newCases, row.closed]) }}>
        <DualBars labels={['약정', '수납']} months={d.months.map((row) => ({ label: row.month.slice(2).replace('-', '.'), a: row.contracted, b: row.net, rate: row.contracted > 0 ? row.net / row.contracted : null }))} />
      </ChartFrame>
      <ChartFrame title="미수 경과" definition="약정일부터 지난 날 수로 미수를 나눕니다. 90일 넘은 미수는 회수 가능성이 떨어집니다." n={d.aging.reduce((sum, row) => sum + row.count, 0)}
        table={{ head: ['경과', '건수', '금액'], rows: d.aging.map((row) => [row.label, row.count, fmtWon(row.amount)]) }}>
        <Bars format={fmtWon} items={d.aging.map((row, index) => ({ label: row.label, value: row.amount, note: `${row.count}건`, ...(index >= 2 && row.amount ? { tone: 'warn' as const } : {}) }))} />
      </ChartFrame>
    </div>
    <div className="analysis-grid">
      <ChartFrame title="지금 단계에 며칠째" definition="진행 중 사건이 현재 단계에 머문 날 수의 분포입니다(상자는 1~3사분위, 굵은 선은 중앙값). 단계 변경이 기록되기 전 사건은 착수일부터 셉니다." n={t.open}
        table={{ head: ['단계', '사건', '중앙값(일)', '변경 기록 있음'], rows: d.stageAging.map((row) => [row.stage, row.count, fmtNum(row.box?.median ?? null, 1), row.known]) }}>
        <BoxRows unit="일" rows={d.stageAging.map((row) => ({ label: row.stage, box: row.box, ...(row.known < row.count ? { note: `${row.count - row.known}건은 착수일 기준` } : {}) }))} />
      </ChartFrame>
      <ChartFrame title="오래 머문 사건" definition="현재 단계에 오래 머문 순입니다. 공단 처리 지연인지 사무소 자료 미비인지 먼저 가르십시오." n={d.stale.length}>
        {d.stale.length ? <ol className="stale-list">{d.stale.map((item) => <li key={item.caseId}><strong>{item.title}</strong><span>{item.stage}</span><b>{fmtNum(item.days, 1)}일</b>{!item.known && <em>착수일 기준</em>}</li>)}</ol>
          : <ChartEmpty title="진행 중 사건이 없습니다" reason="사건을 등록하면 단계 체류일이 쌓입니다." />}
      </ChartFrame>
    </div>
    <div className="analysis-grid">
      <ChartFrame title="앞으로 30일 기한 부하" definition="진행 중 사건의 기한을 주 단위로 셉니다. 한 주에 몰리면 미리 나눠야 합니다." n={d.deadlineLoad.weeks.reduce((sum, row) => sum + row.count, 0) + d.deadlineLoad.overdue}>
        <Bars items={[{ label: '이미 지남', value: d.deadlineLoad.overdue, ...(d.deadlineLoad.overdue ? { tone: 'warn' as const } : {}) }, ...d.deadlineLoad.weeks.map((row) => ({ label: row.label, value: row.count }))]} />
      </ChartFrame>
      <ChartFrame title="질병별 약정 단가" definition="약정이 적힌 사건만 평균합니다(부가세 반영). 표본이 적으면 평균이 크게 흔들립니다." n={d.feeByDisease.reduce((sum, row) => sum + row.n, 0)}
        table={{ head: ['질병', '사건', '평균 착수금', '평균 성공보수'], rows: d.feeByDisease.map((row) => [disease(row.diseaseId), row.n, fmtWon(row.avgRetainer), fmtWon(row.avgContingency)]) }}>
        {d.feeByDisease.length ? <Bars format={fmtWon} items={d.feeByDisease.map((row) => ({ label: `${disease(row.diseaseId)} (${row.n})`, value: row.avgRetainer, note: `성공보수 평균 ${fmtWon(row.avgContingency)}` }))} />
          : <ChartEmpty title="약정이 적힌 사건이 없습니다" reason="착수 전환 때 착수금·성공보수를 적으면 질병별 단가가 쌓입니다." />}
      </ChartFrame>
    </div>
    <section className="surface analysis-callout">
      <div className="section-head"><div><h2>광고비 회수</h2><p>마케팅과 경영을 잇는 지표입니다. 착수 1건을 데려오는 데 쓴 돈을 평균 착수금과 견줍니다.</p></div>
        <Btn kind="secondary" icon={<RefreshCw />} onClick={reload}>다시 계산</Btn></div>
      <MetricLine items={[
        { label: '마케팅 비용', value: fmtWon(d.acquisition.marketingCost), note: `입력한 채널 비용 전체${adSpend ? ` + 이번 달 네이버 광고비 ${fmtWon(adSpend)}` : ad.demo ? ' · 네이버 광고비는 미리보기 값이라 뺐습니다' : ''}` },
        { label: '착수 1건 획득비', value: fmtWon(d.acquisition.cac), note: `착수 ${d.acquisition.intakes}건 기준` },
        { label: '평균 착수금', value: fmtWon(d.acquisition.avgRetainer) },
        { label: '회수 배율', value: d.acquisition.paybackRatio === null ? '계산 불가' : fmtNum(d.acquisition.paybackRatio, 2), ...(d.acquisition.paybackRatio !== null && d.acquisition.paybackRatio > 1 ? { tone: 'warn' as const } : {}), note: '1 을 넘으면 착수금만으로는 광고비를 못 돌려받습니다' }
      ]} />
    </section>
    {children}
  </div>;
}

// ── 마케팅 ──────────────────────────────────────────────────────

type MarketingData = {
  windowDays: number; adSpend: number; adChannel: string; prior: { mean: number; alpha: number; beta: number; fitted: boolean };
  sources: Array<{ name: string; n: number; consulted: number; converted: number; cost: number | null; cpl: number | null; cpsc: number | null; rate: Interval; shrunk: number | null }>;
  keywords: Grouped['rows']; campaigns: Grouped['rows']; share: Array<{ label: string; count: number }>;
  totals: { inquiries: number; converted: number; cost: number | null; cpl: number | null; cpsc: number | null };
  assumptions: Assumptions;
};
type Assumptions = { avgRetainer: number | null; avgContingency: number | null; targetAcquisitionShare: number; clickToInquiry: number | null; engagePriorMean: number; engagePriorStrength: number };
type ArchiveData = {
  available: boolean; reason?: string; stage?: string; note?: string; span?: { from: string | null; to: string | null };
  byDisease?: Array<Interval & { diseaseId: string }>;
  tenureFits?: Array<{ diseaseId: string; n: number; oddsPerDoubling: number | null; fit: { b0: number; b1: number; p1: number; pseudoR2: number } | null; bins: Array<{ years: number; k: number; n: number; rate: Interval }> }>;
  bodyParts?: Array<Interval & { part: string }>;
};
type KeywordStats = {
  available: boolean; reason?: string; source?: { file: string; collected: string | null }; total?: number; hidden?: number; measured?: number;
  volume_bins?: Array<{ label: string; count: number; hidden?: boolean }>;
  depth_fit?: { n: number; slope: number; intercept: number; r2: number; p: number } | null; depth_points?: Array<[number, number]>;
  cpc_fit?: { n: number; slope: number; intercept: number; r2: number; p: number } | null; cpc_points?: Array<[number, number]>; cpc_note?: string;
  groups?: Array<{ label: string; keywords: number; volume: number; hidden_share: number; high_share: number }>;
};

const pow10 = (value: number) => fmtCompact(10 ** value);

export function MarketingAnalysis({ onOpenSettings }: { onOpenSettings: () => void }) {
  const ad = useAdSpend();
  const [days, setDays] = useState(90);
  const adSpend = ad.ready && !ad.demo && ad.spend ? ad.spend : 0;
  const marketing = useAnalysis<MarketingData>('marketingAnalytics', { days, adSpend });
  const archive = useAnalysis<ArchiveData>('archiveStats');
  const [stats, setStats] = useState<KeywordStats | null>(null);
  useEffect(() => {
    let alive = true;
    if (!window.chiyu?.marketingConsole) { setStats({ available: false, reason: 'Windows 앱에서만 엔진에 닿습니다.' }); return; }
    void window.chiyu.marketingConsole('stats').then((result) => { if (alive) setStats(result.ok ? result.data as KeywordStats : { available: false, reason: result.error ?? '엔진에 닿지 못했습니다.' }); })
      .catch((error: unknown) => { if (alive) setStats({ available: false, reason: (error as Error).message }); });
    return () => { alive = false; };
  }, []);
  const m = marketing.data;
  return <div className="analysis marketing-analysis">
    <div className="analysis-headline">
      <div><h2>마케팅 분석</h2><p>노출 → 문의 구간을 봅니다. 착수 이후 돈의 흐름은 「경영 분석」에서 봅니다. 비율마다 표본 수와 95% 구간을 붙입니다.</p></div>
      <div className="segmented" role="tablist" aria-label="분석 기간">{[[90, '최근 90일'], [365, '1년'], [0, '전체']].map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={days === value} className={days === value ? 'active' : ''} onClick={() => setDays(Number(value))}>{label}</button>)}</div>
    </div>
    {ad.demo && <Note tone="warning" title="네이버 광고비·성과는 미리보기 값입니다">엔진이 가진 광고 성과는 실측이 아니라 미리보기용 값이라 비용 계산에서 뺐습니다. 「API 설정」에서 사무소 광고 계정을 연결하고 수집하면 실측으로 바뀝니다.</Note>}
    {marketing.error && <Note tone="danger" title="채널 분석을 불러오지 못했습니다">{marketing.error}</Note>}
    {m && <>
      <SampleBanner n={m.totals.inquiries} what="이 기간 문의" advice="문의 건수와 비용 합계를 먼저 보고, 경로별 착수율 비교는 판단 보류로 두십시오." />
      <MetricLine items={[
        { label: '문의', value: fmtNum(m.totals.inquiries), note: `착수 ${m.totals.converted}` },
        { label: '마케팅 비용', value: fmtWon(m.totals.cost), note: m.adSpend ? `네이버 광고비 ${fmtWon(m.adSpend)} 포함(${m.adChannel} 경로에 붙임)` : '입력한 채널 비용 합계' },
        { label: '문의당 비용', value: fmtWon(m.totals.cpl) },
        { label: '착수당 비용', value: fmtWon(m.totals.cpsc), note: '채널 판단의 최종 기준' }
      ]} />
      <div className="analysis-grid">
        <ChartFrame title="경로별 성과 원장" definition="문의당 비용만으로 채널을 고르지 않습니다. 싸게 들어와도 착수가 안 되면 낭비입니다 — 착수당 비용과 착수율(95% 구간)을 함께 봅니다." n={m.totals.inquiries} className="span-2">
          {m.sources.length ? <div className="table-scroll"><table className="dense"><thead><tr><th>경로</th><th className="num">문의</th><th className="num">상담</th><th className="num">착수</th><th className="num">비용</th><th className="num">문의당</th><th className="num">착수당</th><th>착수율(95% 구간)</th><th className="num">당겨 잡은 값</th></tr></thead>
            <tbody>{m.sources.map((row) => <tr key={row.name}><td><strong>{row.name}</strong></td><td className="num">{row.n}</td><td className="num">{row.consulted}</td><td className="num">{row.converted}</td>
              <td className="num">{fmtWon(row.cost)}</td><td className="num">{fmtWon(row.cpl)}</td><td className="num">{fmtWon(row.cpsc)}</td><td>{rateText(row.rate)}</td><td className="num">{fmtPct(row.shrunk)}</td></tr>)}</tbody></table></div>
            : <ChartEmpty title="이 기간 문의가 없습니다" reason="문의를 등록하면 경로별로 나뉩니다." />}
        </ChartFrame>
        <ChartFrame title="문의 구성비" definition="이 기간 문의가 어느 경로에서 왔는지입니다." n={m.totals.inquiries}>
          <Donut slices={m.share.map((row) => ({ label: row.label, value: row.count }))} center={{ value: fmtNum(m.totals.inquiries), label: '문의' }} format={(value) => `${fmtNum(value)}건`} />
        </ChartFrame>
        <ChartFrame title="경로별 착수율 비교" definition="점은 관측, 막대는 95% 구간, 속 빈 점은 당겨 잡은 값입니다. 점선은 사전값입니다." n={m.totals.inquiries}>
          <Forest rows={m.sources.filter((row) => row.n > 0).map((row) => ({ label: row.name, rate: row.rate, shrunk: row.shrunk }))} reference={m.prior.mean} referenceLabel="사전값" />
        </ChartFrame>
      </div>
    </>}

    <div className="analysis-subhead"><h3>검색 수요와 가격 구조</h3><p>수집한 네이버 키워드 자료입니다{stats?.source ? ` — ${stats.source.file}${stats.source.collected ? `, ${stats.source.collected} 수집` : ''}` : ''}. 검색량·클릭률은 실측, 예상 클릭비용은 네이버 추정값입니다.</p></div>
    {!stats ? <Waiting label="키워드 통계를 읽는 중" /> : !stats.available ? <Note tone="warning" title="키워드 통계를 읽지 못했습니다">{stats.reason}</Note> : <div className="analysis-grid">
      <ChartFrame title="검색량 분포" definition={`검색어 ${fmtNum(stats.total)}개 중 ${fmtNum(stats.hidden)}개(${fmtPct((stats.hidden ?? 0) / Math.max(1, stats.total ?? 1))})는 네이버가 값을 가린 월 10회 미만입니다. 0 이 아니라 「모름」입니다.`} n={stats.total ?? 0}
        table={{ head: ['월 검색량', '검색어 수'], rows: (stats.volume_bins ?? []).map((bin) => [bin.label, bin.count]) }}>
        <Bars items={(stats.volume_bins ?? []).map((bin) => ({ label: bin.label, value: bin.count, ...(bin.hidden ? { tone: 'muted' as const } : {}) }))} />
      </ChartFrame>
      <ChartFrame title="질병·증상군 수요 지도" definition="가로는 검색량 합(로그), 세로는 값이 가려진 롱테일 비율, 원 크기는 검색어 수입니다. 오른쪽 위일수록 수요가 크고 경쟁 도구에 안 잡히는 긴 꼬리가 많습니다." n={(stats.groups ?? []).reduce((sum, row) => sum + row.keywords, 0)}
        table={{ head: ['군', '검색어', '검색량 합', '가려진 비율'], rows: (stats.groups ?? []).map((row) => [row.label, row.keywords, fmtNum(row.volume), fmtPct(row.hidden_share)]) }}>
        <Scatter labelTop={8} bubbles={(stats.groups ?? []).filter((row) => row.volume > 0).map((row, index) => ({ x: Math.log10(row.volume), y: row.hidden_share, size: row.keywords, label: row.label, tone: index, detail: `${row.label} · 검색어 ${fmtNum(row.keywords)}개 · 검색량 합 ${fmtNum(row.volume)} · 가려진 비율 ${fmtPct(row.hidden_share)}` }))}
          xLabel="월 검색량 합" yLabel="가려진 롱테일 비율" xFormat={pow10} yFormat={(value) => fmtPct(value)} />
      </ChartFrame>
      <ChartFrame title="검색량과 광고 수" definition="검색량(로그)이 클수록 광고가 몰리는지 봅니다. 실측끼리의 관계입니다(점은 무작위 500개 표본)." n={stats.depth_fit?.n ?? 0}
        footnote={<FitNote fit={(stats.depth_fit ?? null) as Fit} xLabel="log10(검색량)" yLabel="노출 광고 수" />}>
        <Scatter points={stats.depth_points ?? []} fit={(stats.depth_fit ?? null) as Fit} xLabel="월 검색량(로그 눈금)" yLabel="노출 광고 수" xFormat={pow10} yFormat={(value) => fmtNum(value)} />
      </ChartFrame>
      <ChartFrame title="검색량과 추정 클릭비용" definition="네이버 추정 클릭비용(로그)과 검색량(로그)의 관계입니다. 추정값끼리라 시장 가격 구조로만 읽습니다." n={stats.cpc_fit?.n ?? 0}
        footnote={<><FitNote fit={(stats.cpc_fit ?? null) as Fit} xLabel="log10(검색량)" yLabel="log10(클릭비용)" /><span>{stats.cpc_note}</span></>}>
        <Scatter points={stats.cpc_points ?? []} fit={(stats.cpc_fit ?? null) as Fit} xLabel="월 검색량(로그 눈금)" yLabel="추정 클릭비용(원, 로그)" xFormat={pow10} yFormat={pow10} />
      </ChartFrame>
    </div>}

    <div className="analysis-subhead"><h3>질병군별 판정 기준률(공개 판례)</h3><p>{archive.data?.note ?? '공개 판례의 질병판정위원회 판정 집계입니다.'}{archive.data?.span?.from ? ` 판정 연도 ${archive.data.span.from}~${archive.data.span.to}.` : ''}</p></div>
    {archive.loading && !archive.data ? <Waiting label="판정 통계를 계산하는 중" /> : !archive.data?.available ? <Note tone="warning" title="판정 통계를 읽지 못했습니다">{archive.data?.reason ?? archive.error}</Note> : <div className="analysis-grid">
      <ChartFrame title="질병군별 인정률" definition="질병판정위원회의 인정 ÷ (인정 + 불인정)입니다. 막대는 95% 구간입니다." n={(archive.data.byDisease ?? []).reduce((sum, row) => sum + row.n, 0)}
        table={{ head: ['질병', '판정', '인정', '인정률(95% 구간)'], rows: (archive.data.byDisease ?? []).map((row) => [disease(row.diseaseId), row.n, row.k, fmtInterval(row)]) }}>
        <Forest rows={(archive.data.byDisease ?? []).map((row) => ({ label: disease(row.diseaseId), rate: row }))} />
      </ChartFrame>
      <ChartFrame title="근속 연수와 인정률 — 로지스틱 회귀" definition="점은 근속 구간별 관측 인정률(세로선은 95% 구간), 곡선은 인정 확률 ~ log2(근속 연수) 로지스틱 회귀입니다. 판정 300건 이상인 질병만 맞춥니다." n={(archive.data.tenureFits ?? []).reduce((sum, row) => sum + row.n, 0)}
        table={{ head: ['질병', '판정', '근속 두 배당 오즈', '기울기 p', '의사 R²'], rows: (archive.data.tenureFits ?? []).map((row) => [disease(row.diseaseId), row.n, fmtNum(row.oddsPerDoubling, 3), row.fit ? (row.fit.p1 < 0.001 ? '< 0.001' : fmtNum(row.fit.p1, 3)) : '—', row.fit ? fmtNum(row.fit.pseudoR2, 3) : '—']) }}
        footnote={<>근속이 두 배가 될 때 인정 오즈가 {(archive.data.tenureFits ?? []).map((row) => `${disease(row.diseaseId)} ${fmtNum(row.oddsPerDoubling, 2)}배`).join(' · ')}가 됩니다. 집계 관계이며 개별 사건의 승인 가능성이 아닙니다.</>}>
        <LogitCurves series={(archive.data.tenureFits ?? []).map((row) => ({ label: disease(row.diseaseId), fit: row.fit, bins: row.bins.map((bin) => ({ years: bin.years, rate: bin.rate })) }))} />
        <div className="chart-legend inline">{(archive.data.tenureFits ?? []).map((row, index) => <span key={row.diseaseId}><i style={{ background: ['#218269', '#4b8d82', '#6db9a8', '#bd8a35', '#b2554c'][index % 5] }} />{disease(row.diseaseId)}</span>)}</div>
      </ChartFrame>
      <ChartFrame title="신체 부위별 인정률" definition="판정 수가 많은 부위 10곳입니다. 막대는 95% 구간입니다." n={(archive.data.bodyParts ?? []).reduce((sum, row) => sum + row.n, 0)}>
        <Forest rows={(archive.data.bodyParts ?? []).map((row) => ({ label: row.part, rate: row }))} />
      </ChartFrame>
      {m && <BidCaps archive={archive.data} marketing={m} onOpenSettings={onOpenSettings} />}
    </div>}

    <ChannelCostEditor onSaved={marketing.reload} />
  </div>;
}

/** 가치 기반 입찰 상한 — 경쟁 입찰가가 아니라 착수 가치로 상한을 정한다. */
function BidCaps({ archive, marketing, onOpenSettings }: { archive: ArchiveData; marketing: MarketingData; onOpenSettings: () => void }) {
  const a = marketing.assumptions;
  const rows = archive.byDisease ?? [];
  const k = rows.reduce((sum, row) => sum + row.k, 0); const n = rows.reduce((sum, row) => sum + row.n, 0);
  const overall = n ? k / n : null;
  const engage = (marketing.totals.converted + marketing.prior.alpha) / (marketing.totals.inquiries + marketing.prior.alpha + marketing.prior.beta);
  const missing = [a.clickToInquiry === null && '클릭→문의 전환율', a.avgRetainer === null && '평균 착수금'].filter(Boolean) as string[];
  const base = missing.length ? null : a.clickToInquiry! * engage * a.avgRetainer! * a.targetAcquisitionShare;
  return <ChartFrame title="질병군별 가치 기반 입찰 상한" definition="클릭당 기대 가치 = 클릭→문의 × 문의→착수(당겨 잡은 값) × 평균 착수금. 상한 = 기대 가치 × 획득비 목표 비율 × (질병군 인정률 ÷ 전체 인정률). 인정률은 우선순위 가중에만 씁니다." n={n}
    footnote={<>문의→착수 {fmtPct(engage)}(사무소 {marketing.totals.converted}/{marketing.totals.inquiries}건을 사전값 {fmtPct(marketing.prior.mean)} 쪽으로 당긴 값) · 획득비 목표 {fmtPct(a.targetAcquisitionShare)}. 네이버 추정 진입가를 입찰가로 쓰지 마십시오 — 실계정 대조에서 실제 입찰가가 중앙값 214배 낮았습니다.</>}
    table={{ head: ['질병', '인정률', '상대 가중', '입찰 상한'], rows: rows.map((row) => [disease(row.diseaseId), fmtPct(row.rate), overall && row.rate !== null ? fmtNum(row.rate / overall, 2) : '—', base !== null && overall && row.rate !== null ? fmtWon(base * row.rate / overall) : '가정 필요']) }}>
    {missing.length ? <div className="chart-empty"><strong>가정 필요 — {missing.join(', ')}</strong><p>모르는 값을 지어내지 않습니다. 설정의 「분석 가정」에 넣으면 질병군별 상한이 계산됩니다.</p><Btn kind="secondary" onClick={onOpenSettings}>분석 가정 넣기</Btn></div>
      : <Bars format={fmtWon} items={rows.map((row) => ({ label: disease(row.diseaseId), value: overall && row.rate !== null ? base! * row.rate / overall : 0, note: `가중 ${overall && row.rate !== null ? fmtNum(row.rate / overall, 2) : '—'}` }))} />}
  </ChartFrame>;
}

// ── 채널 비용 ───────────────────────────────────────────────────

function ChannelCostEditor({ onSaved }: { onSaved: () => void }) {
  const { data, reload } = useAnalysis<{ items: Array<{ month: string; source: string; amount: number }> }>('channelCosts');
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState('');
  const thisMonth = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 7);
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const form = new FormData(event.currentTarget); setBusy(true); setMessage('');
    try { await requestApi('saveChannelCost', { body: { month: form.get('month'), source: form.get('source'), amount: form.get('amount') } }); setMessage('저장했습니다.'); reload(); onSaved(); (event.target as HTMLFormElement).reset(); }
    catch (error) { setMessage((error as Error).message); } finally { setBusy(false); }
  };
  const remove = async (month: string, source: string) => {
    setBusy(true); setMessage('');
    try { await requestApi('saveChannelCost', { body: { month, source, amount: 0 } }); reload(); onSaved(); } catch (error) { setMessage((error as Error).message); } finally { setBusy(false); }
  };
  return <section className="surface channel-costs">
    <div className="section-head"><div><h2>채널 비용</h2><p>현수막·지하철·전단처럼 앱이 모르는 비용을 달마다 적습니다. 네이버 광고비는 엔진 실측이 자동으로 붙습니다(미리보기 값이면 빠집니다).</p></div></div>
    <form className="cost-form" onSubmit={save}>
      <label><span>달</span><input name="month" type="month" defaultValue={thisMonth} required /></label>
      <label><span>유입 경로</span><select name="source" defaultValue={inquirySources[0]}>{inquirySources.map((source) => <option key={source}>{source}</option>)}</select></label>
      <label><span>비용(원)</span><input name="amount" inputMode="numeric" placeholder="예: 120,000" required /></label>
      <Btn type="submit" disabled={busy} icon={<Plus />}>적기</Btn>
    </form>
    {message && <p className="form-message" role="status">{message}</p>}
    {data?.items.length ? <div className="table-scroll"><table className="dense"><thead><tr><th>달</th><th>경로</th><th className="num">비용</th><th /></tr></thead>
      <tbody>{data.items.map((row) => <tr key={`${row.month}-${row.source}`}><td>{row.month}</td><td>{row.source}</td><td className="num">{fmtWon(row.amount)}</td>
        <td><Btn kind="quiet" disabled={busy} icon={<Trash2 />} onClick={() => void remove(row.month, row.source)}>지우기</Btn></td></tr>)}</tbody></table></div>
      : <p className="chart-note">아직 적은 채널 비용이 없습니다.</p>}
  </section>;
}

// ── 사건 수납 기록 ───────────────────────────────────────────────

type Payments = { items: Array<{ paymentId: string; direction: 'in' | 'refund'; kind: string; amount: number; paidAt: string; memo: string | null }>; summary: { retainerDue: number; contingencyAgreed: number; retainerPaid: number; contingencyPaid: number; refunded: number; outstanding: number; hasFee: boolean }; kinds: string[] };

export function PaymentLedger({ caseId }: { caseId: string }) {
  const { data, error, reload } = useAnalysis<Payments>('payments', { caseId });
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState(''); const [removing, setRemoving] = useState<string | null>(null); const [reason, setReason] = useState('');
  const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const form = new FormData(event.currentTarget); setBusy(true); setMessage('');
    try {
      await requestApi('savePayment', { caseId, body: { paidAt: form.get('paidAt'), kind: form.get('kind'), direction: form.get('direction'), amount: form.get('amount'), memo: form.get('memo') || undefined } });
      setMessage('수납을 적었습니다.'); (event.target as HTMLFormElement).reset(); reload();
    } catch (err) { setMessage((err as Error).message); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!removing) return; setBusy(true); setMessage('');
    try { await requestApi('deletePayment', { id: removing, body: { reason } }); setRemoving(null); setReason(''); reload(); } catch (err) { setMessage((err as Error).message); } finally { setBusy(false); }
  };
  if (error) return <Note tone="danger" title="수납 기록을 불러오지 못했습니다">{error}</Note>;
  const s = data?.summary;
  return <section className="surface payment-ledger">
    <div className="section-head"><div><h2>수납 기록</h2><p>약정과 실제 입금을 다른 줄로 적습니다. 경영 분석의 수납률·미수는 이 기록에서 나옵니다.</p></div></div>
    {s && <MetricLine items={[
      { label: '약정 착수금(부가세 반영)', value: fmtWon(s.retainerDue) },
      { label: '받은 착수금', value: fmtWon(s.retainerPaid) },
      { label: '미수', value: fmtWon(s.outstanding), ...(s.outstanding > 0 ? { tone: 'warn' as const } : {}) },
      { label: '성공보수 약정 / 받음', value: `${fmtWon(s.contingencyAgreed)} / ${fmtWon(s.contingencyPaid)}` }
    ]} />}
    {s && !s.hasFee && <p className="chart-note">이 사건에는 약정 금액이 적혀 있지 않습니다. 사건 수정에서 착수금·성공보수를 적으면 미수가 계산됩니다.</p>}
    <form className="payment-form" onSubmit={save}>
      <label><span>입금일</span><input name="paidAt" type="date" defaultValue={today} required /></label>
      <label><span>구분</span><select name="kind" defaultValue="착수금">{(data?.kinds ?? ['착수금', '분할금', '잔금', '성공보수', '기타']).map((kind) => <option key={kind}>{kind}</option>)}</select></label>
      <label><span>방향</span><select name="direction" defaultValue="in"><option value="in">입금</option><option value="refund">환불</option></select></label>
      <label><span>금액(원)</span><input name="amount" inputMode="numeric" placeholder="예: 500,000" required /></label>
      <label className="wide"><span>메모</span><input name="memo" maxLength={500} placeholder="예: 계좌이체 · 1차 분할" /></label>
      <Btn type="submit" disabled={busy} icon={<Plus />}>적기</Btn>
    </form>
    {message && <p className="form-message" role="status">{message}</p>}
    {data?.items.length ? <div className="table-scroll"><table className="dense"><thead><tr><th>입금일</th><th>구분</th><th>방향</th><th className="num">금액</th><th>메모</th><th /></tr></thead>
      <tbody>{data.items.map((item) => <tr key={item.paymentId}><td>{new Date(item.paidAt).toLocaleDateString('ko-KR')}</td><td>{item.kind}</td><td>{item.direction === 'refund' ? '환불' : '입금'}</td>
        <td className="num">{item.direction === 'refund' ? '−' : ''}{fmtWon(item.amount)}</td><td>{item.memo ?? ''}</td>
        <td>{removing === item.paymentId ? <span className="inline-confirm"><input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="지우는 이유" aria-label="지우는 이유" /><Btn kind="danger" disabled={busy || !reason.trim()} onClick={() => void remove()}>지우기</Btn><Btn kind="quiet" onClick={() => { setRemoving(null); setReason(''); }}>취소</Btn></span>
          : <Btn kind="quiet" icon={<Trash2 />} onClick={() => setRemoving(item.paymentId)}>지우기</Btn>}</td></tr>)}</tbody></table></div>
      : <p className="chart-note">아직 적은 수납이 없습니다.</p>}
  </section>;
}

// ── 분석 가정 ───────────────────────────────────────────────────

export function AnalysisAssumptionsEditor() {
  const { data, reload } = useAnalysis<Assumptions>('analysisAssumptions');
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState('');
  if (!data) return null;
  const pct = (value: number | null) => value === null ? '' : String(Math.round(value * 1000) / 10);
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const form = new FormData(event.currentTarget); setBusy(true); setMessage('');
    const ratio = (name: string) => { const value = String(form.get(name) ?? '').trim(); return value === '' ? null : Number(value) / 100; };
    try {
      await requestApi('saveAnalysisAssumptions', { body: {
        avgRetainer: String(form.get('avgRetainer') ?? '').trim() || null, avgContingency: String(form.get('avgContingency') ?? '').trim() || null,
        targetAcquisitionShare: ratio('targetAcquisitionShare') ?? data.targetAcquisitionShare, clickToInquiry: ratio('clickToInquiry'),
        engagePriorMean: ratio('engagePriorMean') ?? data.engagePriorMean, engagePriorStrength: Number(form.get('engagePriorStrength') ?? data.engagePriorStrength)
      } });
      setMessage('분석 가정을 저장했습니다. 마케팅·경영 분석이 이 값으로 다시 계산됩니다.'); reload();
    } catch (err) { setMessage((err as Error).message); } finally { setBusy(false); }
  };
  return <section className="surface assumptions">
    <div className="section-head"><div><h2>분석 가정</h2><p>모르는 값을 지어내지 않기 위한 칸입니다. 비워 두면 그 값이 필요한 계산은 「가정 필요」로 섭니다. 사무소 기록이 쌓이면 기록이 이 값보다 우선합니다.</p></div></div>
    <form className="assumption-form" onSubmit={save}>
      <label><span>평균 착수금(원)</span><input name="avgRetainer" inputMode="numeric" defaultValue={data.avgRetainer ?? ''} placeholder="비워 두면 사건 약정 평균을 씁니다" /><small>입찰 상한·파이프라인 속도에 씁니다.</small></label>
      <label><span>평균 성공보수(원)</span><input name="avgContingency" inputMode="numeric" defaultValue={data.avgContingency ?? ''} /><small>참고용입니다. 결과 전까지 미확정이라 확률을 곱하지 않습니다.</small></label>
      <label><span>획득비 목표 비율(%)</span><input name="targetAcquisitionShare" type="number" step="0.5" min="1" max="50" defaultValue={pct(data.targetAcquisitionShare)} /><small>착수 1건에 쓸 수 있는 돈 ÷ 기대 수임료. 업계 벤치마크는 10~20%(미국 상해 사건 기준)입니다.</small></label>
      <label><span>클릭→문의 전환율(%)</span><input name="clickToInquiry" type="number" step="0.1" min="0" max="100" defaultValue={pct(data.clickToInquiry)} placeholder="모르면 비워 둡니다" /><small>광고 클릭 100번에 문의가 몇 건 오는지. 폼 전환 스크립트나 상담기록지로 재면 정확해집니다.</small></label>
      <label><span>착수율 사전값(%)</span><input name="engagePriorMean" type="number" step="1" min="1" max="99" defaultValue={pct(data.engagePriorMean)} /><small>표본이 적을 때 경로별 착수율을 당겨 잡는 출발점입니다. 미국 상해 사건 문의→계약 25~35%의 가운데를 기본으로 둡니다.</small></label>
      <label><span>사전값 강도(건)</span><input name="engagePriorStrength" type="number" step="1" min="1" max="200" defaultValue={data.engagePriorStrength} /><small>사전값을 가상의 몇 건만큼 믿을지. 클수록 적은 표본을 더 세게 당깁니다.</small></label>
      <div className="assumption-actions"><Btn type="submit" disabled={busy}>{busy ? '저장 중…' : '가정 저장'}</Btn>{message && <span role="status">{message}</span>}</div>
    </form>
  </section>;
}
