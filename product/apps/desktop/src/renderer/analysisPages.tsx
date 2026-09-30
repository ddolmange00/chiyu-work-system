// 영업·경영·마케팅 분석 화면(2026-09-12).
//
// 경계 — 한 숫자는 한 곳에서만 계산한다(금고 localVault 의 salesAnalytics·managementAnalytics·marketingAnalytics).
//   마케팅  노출 → 문의        마케팅 작업대의 「성과 분석」
//   영업    문의 → 상담 → 착수  경영 분석 「영업」 탭 + 문의·상담 윗단 띠
//   경영    착수 이후          경영 분석 「경영」 탭 + 사건 상세 수납 기록
// 화면은 계산하지 않는다. 금고가 낸 값(표본 수·구간·당겨 잡은 값)을 그대로 그린다.
import { useCallback, useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { requestApi } from './api.js';
import {
  BoxRows, Bars, ChartEmpty, ChartFrame, DualBars, FitNote, Forest, Heatmap, LogitCurves, Pareto, Scatter, Undecided,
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
/** 보기 하나가 통째로 계산 중일 때. 다른 화면과 같은 뼈대를 쓴다(스피너는 위젯 안에서만). */
function Skeleton() {
  return <div className="skeleton-stack" aria-label="분석을 계산하는 중"><i /><i /><i /><i /></div>;
}
/**
 * 보기 하나가 통째로 뜨지 못했을 때. 다른 화면의 오류 규격(`.state-page`)과 같다.
 *
 * 금고가 준 원문을 제목 자리에 그대로 붙이면 「미리보기 화면입니다」 같은 문장이 실패 이유처럼
 * 읽힌다. 사람이 읽는 문장을 먼저 두고 원문은 「원인」으로 내려 적는다.
 */
function Failed({ title, cause, retry }: { title: string; cause?: string | undefined; retry?: (() => void) | undefined }) {
  return <div className="state-page analysis-failed">
    <AlertTriangle />
    <h2>{title}</h2>
    <p>자료를 읽지 못해 계산을 멈췄습니다. 다시 시도해도 같으면 아래 원인을 그대로 설치 담당자에게 전해 주십시오.</p>
    {cause && <code>원인 {cause}</code>}
    {retry && <Btn kind="secondary" icon={<RefreshCw />} onClick={retry}>다시 시도</Btn>}
  </div>;
}
/** 절 하나만 못 읽었을 때 — 화면은 남기고 그 자리에만 알린다. 원문은 「원인」으로 내려 적는다. */
function Trouble({ title, what, cause }: { title: string; what: string; cause?: string | undefined }) {
  return <div className="notice danger analysis-trouble"><AlertTriangle /><div><strong>{title}</strong><p>{what}</p>{cause && <code>원인 {cause}</code>}</div></div>;
}
/** 이 보기가 답하는 질문 한 줄. 숫자보다 먼저 읽힌다. */
function Question({ children, note }: { children: ReactNode; note?: string | undefined }) {
  return <p className="analysis-question">{children}{note && <small>{note}</small>}</p>;
}

export function useAnalysis<T>(operation: string, payload: Record<string, unknown> = {}) {
  const key = JSON.stringify(payload);
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>({ data: null, error: '', loading: true });
  const load = useCallback(() => {
    setState((current) => ({ ...current, loading: true, error: '' }));
    requestApi<T>(operation, JSON.parse(key) as Record<string, unknown>)
      .then((data) => setState({ data, error: '', loading: false }))
      .catch((error: unknown) => setState({ data: null, error: (error as Error).message, loading: false }));
  }, [operation, key]);
  useEffect(() => { load(); }, [load]);
  // 금고가 「집계 중」(pending)을 돌려주면 5초 뒤 다시 묻는다 — 공개 판례 집계처럼 워커가 뒤에서 하는 일.
  useEffect(() => {
    if (!(state.data && (state.data as { pending?: boolean }).pending === true)) return;
    const timer = window.setTimeout(load, 5_000);
    return () => window.clearTimeout(timer);
  }, [state.data, load]);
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
      setValue({ spend: found ? Number(found.replace(/,/g, '')) : null, demo: result.data?.demo === true || result.data?.spend_demo === true, ready: true });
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

/** `keyCount` 만큼 앞의 숫자를 핵심으로 크게 잡는다. 한 화면에 큰 숫자는 세 개까지다. */
function MetricLine({ items, keyCount = 0 }: { items: Array<{ label: string; value: ReactNode; note?: ReactNode; tone?: 'warn' | 'good' }>; keyCount?: number }) {
  return <dl className="analysis-metrics">{items.map((item, index) => <div key={item.label} className={`${index < keyCount ? 'key ' : ''}${item.tone ?? ''}`.trim()}>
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
  if (loading && !data) return <Skeleton />;
  if (error || !data) return <Failed title="영업 분석을 아직 계산하지 못했습니다" cause={error} retry={reload} />;
  const d = data;
  const stale = d.pipeline.items.filter((item) => item.stale || item.overdue);
  return <div className="analysis">
    <Question note="비율에는 표본 수와 95% 구간을 함께 적습니다.">들어온 문의가 상담과 착수로 얼마나 이어졌습니까?</Question>
    <SampleBanner n={d.total} what="문의" />
    <MetricLine keyCount={3} items={[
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
  if (loading && !data) return <Skeleton />;
  if (error || !data) return <Failed title="경영 분석을 아직 계산하지 못했습니다" cause={error} retry={reload} />;
  const d = data; const t = d.totals;
  return <div className="analysis">
    <Question note="금액은 부가세를 반영한 약정 기준입니다.">착수한 사건에서 돈과 일이 어떻게 돌고 있습니까?</Question>
    <SampleBanner n={t.cases} what="사건" threshold={10} advice="미수 금액·오래 머문 사건·기한 부하처럼 건별로 바로 확인할 수 있는 값을 먼저 보십시오." />
    <MetricLine keyCount={3} items={[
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
    {children}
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

type KeywordCatalogRow = {
  키워드?: string; 총검색량?: number | null; 검색량비고?: string | null;
  PC검색량?: number | null; 모바일검색량?: number | null; 경쟁정도?: string | null;
  예상CPC?: number | null; 최소노출입찰가?: number | null; 검색의도?: string | null;
  매칭질병?: string | null; 매칭직종?: string | null; 고객군?: string | null; 검색표현?: string | null;
  기회점수?: number | null; 추천등급?: string | null; 콘텐츠제안?: string | null;
  채널?: string | null; 채널사유?: string | null; 블로그문서수?: number | null;
  괴리도?: number | null; 사분면?: string | null; 행동?: string | null;
};
type KeywordCatalogPayload = {
  rows: KeywordCatalogRow[]; total: number; page: number; limit: number; pages: number;
  // 산재와 무관해 숨긴 줄 수. 「수집이 덜 됐나」로 읽히지 않게 화면이 말해야 한다.
  relevance?: string; excluded?: number;
  // `file`·`archive` 는 「어느 폴더의 어느 파일을 읽었나」다(계약 §14.4). 각주에 그대로 적는다.
  source?: { label?: string; warning?: string; file?: string | null; archive?: string | null; updated_at?: string | null };
};

const keywordNum = (value: unknown) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
/**
 * 금액은 원 단위로 그대로 적는다.
 *
 * `fmtWon` 은 1만원 이상을 만원 단위로 반올림한다(66,666원도 74,999원도 「7만원」).
 * 그림 눈금에는 맞지만 사무소가 광고 계정에 그대로 넣는 금액에는 안 된다.
 */
// 모름(null)을 받는다 — 예산 계획이 «값이 없다»와 «0원»을 갈라 보여야 한다.
const won = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : `${Math.round(value).toLocaleString('ko-KR')}원`;

/** 진입가 칸 — 만원 단위로 반올림하지 않는다. 사무소가 광고 계정에 그대로 넣는 금액이다. */
const keywordBid = (value: unknown) => {
  const number = keywordNum(value);
  return number === null ? '—' : won(number);
};
const keywordIntent = (value: unknown) => String(value ?? '').split(/[|,]/, 1)[0]?.trim() || '미확인';

const INTENT_STAGES = [1, 2, 3, 4] as const;
/** 엔진(analyze.INTENT_LABEL)이 정한 이름. 표에 한 행도 없을 때만 쓰는 대체 이름이다. */
const INTENT_FALLBACK: Record<number, string> = {
  1: '1_최우선(불승인·재심사)', 2: '2_실행(신청·보상)', 3: '3_정보탐색', 4: '4_기타'
};
const intentShort = (label: string) => label.replace(/^\d_/, '');
/** 말 사전(docs/30 §2.3) — 엔진의 채널 판정을 화면 말로 옮긴다. */
const CHANNEL_SAY: Record<string, string> = {
  '광고': '광고로 산다', '콘텐츠': '글로 먹는다', '광고+콘텐츠': '광고+글',
  '상담의도없음': '손대지 않는다', '건너뜀': '손대지 않는다', '판정불가': '판단 못 함'
};
const channelSay = (value: unknown) => {
  const text = String(value ?? '').trim();
  return text ? CHANNEL_SAY[text] ?? text : '판단 못 함';
};

async function readConsole<T>(name: string, query: Record<string, string | number>): Promise<T> {
  if (!window.chiyu?.marketingConsole) throw new Error('Windows 앱에서만 키워드 엔진에 닿습니다.');
  const result = await window.chiyu.marketingConsole(name, query);
  if (!result.ok) throw new Error(result.error ?? '엔진에 닿지 못했습니다.');
  return result.data as T;
}

/**
 * 엔진 문구의 `**굵게**` 표기를 풀어 그린다.
 * 엔진은 같은 문장을 앱 AI(MCP — 마크다운으로 읽는다)에도 보내므로 문구에서 별표를 지우지 않고
 * 화면에서 푼다. 전에는 「**묶음**」처럼 별표가 글자 그대로 보였다(2026-09-21).
 */
function Marked({ text }: { text: string }) {
  return <>{text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part))}</>;
}

/** 기준 저장 — 돈이 나가지 않는 쓰기라 확인창을 요구하지 않는다(엔진 계약과 같다). */
async function writeConsole<T>(name: string, body: Record<string, unknown>): Promise<T> {
  if (!window.chiyu?.marketingConsoleWrite) throw new Error('Windows 앱에서만 기준을 저장할 수 있습니다.');
  const result = await window.chiyu.marketingConsoleWrite(name, body);
  if (!result.ok) throw new Error(result.error ?? '엔진이 요청을 받지 못했습니다.');
  return result.data as T;
}

type IntentChip = { stage: number; label: string; count: number };

/**
 * 키워드 화면 — 검색창 하나, 요약 띠, 표 하나(계약 §11.2).
 *
 * 검색창은 표를 거르지 않는다. 엔터를 치면 그 검색어의 팝업이 열리고, 표에 있으면 그 행의
 * 근거를, 없으면 팝업이 지금 받아 온다(`found`/`live` 는 팝업이 가른다).
 * 의도 칩·등급·정렬을 바꾸면 버튼 없이 바로 다시 읽는다.
 */
export function KeywordAnalysis({ onSelect, collecting = false }: { onSelect?: (keyword: string) => void; collecting?: boolean } = {}) {
  const [draft, setDraft] = useState('');
  const [intent, setIntent] = useState('');
  const [grade, setGrade] = useState('all');
  const [sort, setSort] = useState('score');
  const [direction, setDirection] = useState('desc');
  const [page, setPage] = useState(1);
  // 기본은 산재 관련만. 실측에서 전체 26,093행 중 24,277행이 무관이었고,
  // 점수는 관련성과 무관하게 매겨져 「곽생로산후조리원」이 상위를 점령했다.
  const [relevance, setRelevance] = useState<'relevant' | 'all'>('relevant');
  const [data, setData] = useState<KeywordCatalogPayload | null>(null);
  const [chips, setChips] = useState<IntentChip[] | null>(null);
  const [summary, setSummary] = useState<{ total?: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setData(await readConsole<KeywordCatalogPayload>('keywords', { view: 'all', q: intent, grade, sort, direction, page, limit: 50, relevance })); }
    catch (reason) { setError((reason as Error).message); }
    finally { setLoading(false); }
  }, [direction, grade, intent, page, relevance, sort]);
  useEffect(() => { void load(); }, [load]);

  // 의도별 개수는 엔진이 센 것만 쓴다 — 한 쪽(50행)으로 전체를 추정하지 않는다.
  useEffect(() => {
    let alive = true;
    void Promise.all(INTENT_STAGES.map(async (stage) => {
      const payload = await readConsole<KeywordCatalogPayload>('keywords', { view: 'all', q: `${stage}_`, limit: 10 });
      const found = payload.rows?.[0]?.검색의도;
      return { stage, count: payload.total ?? 0, label: found ? keywordIntent(found) : INTENT_FALLBACK[stage] ?? String(stage) };
    })).then((found) => { if (alive) setChips(found); }).catch(() => { if (alive) setChips(null); });
    void readConsole<{ total?: number }>('summary', {})
      .then((value) => { if (alive) setSummary(value); }).catch(() => undefined);
    return () => { alive = false; };
  }, []);

  const choose = (keyword: string | undefined) => { if (keyword) onSelect?.(keyword); };
  const pick = (value: string) => { setIntent(value); setPage(1); };
  const rows = data?.rows ?? [];
  const updated = data?.source?.updated_at ? data.source.updated_at.replace('T', ' ') : null;
  const total = summary?.total ?? data?.total ?? 0;

  return <section className="surface keyword-catalog">
    <div className="section-head"><div><h2>키워드 목록</h2><p>검색어를 넣으면 표에 있으면 그 행의 근거를, 없으면 지금 받아 옵니다.</p></div></div>
    <form className="mkc-search" onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); choose(draft.trim()); }}>
      <label htmlFor="keyword-one-search">검색어</label>
      <input id="keyword-one-search" value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={100} placeholder="예: 어깨 회전근개 산재 불승인" />
      <Btn type="submit" kind="secondary">근거 열기</Btn>
    </form>

    <div className="keyword-strip">
      <span className="keyword-strip-count"><b>{total.toLocaleString('ko-KR')}</b> 검색어</span>
      {/* 🔴 「산재와 무관」은 엔진의 `제외사유` 판정이다. 여기서 다시 판정하지 않고
          숨길지 말지만 고른다. 몇 줄을 숨겼는지 반드시 적는다 — 안 적으면 수집이
          덜 된 것으로 읽힌다. */}
      <label className="keyword-strip-relevance">
        <input type="checkbox" checked={relevance === 'all'}
          onChange={(event) => { setRelevance(event.target.checked ? 'all' : 'relevant'); setPage(1); }} />
        <span>산재와 무관한 것도 보기{typeof data?.excluded === 'number' && data.excluded > 0
          ? ` (${data.excluded.toLocaleString('ko-KR')}개 숨김)` : ''}</span>
      </label>
      <div className="keyword-strip-chips" role="tablist" aria-label="검색 의도">
        <button type="button" role="tab" aria-selected={intent === ''} className={intent === '' ? 'active' : ''} onClick={() => pick('')}>전체</button>
        {(chips ?? INTENT_STAGES.map((stage) => ({ stage, count: 0, label: INTENT_FALLBACK[stage] ?? String(stage) }))).map((chip) => {
          const value = `${chip.stage}_`;
          return <button key={chip.stage} type="button" role="tab" aria-selected={intent === value} className={intent === value ? 'active' : ''} onClick={() => pick(value)}>
            {intentShort(chip.label)}<b>{chips ? chip.count.toLocaleString('ko-KR') : '—'}</b>
          </button>;
        })}
      </div>
      <span className="keyword-strip-source">{updated ? `${updated} 자료` : '수집 시각 모름'}</span>
    </div>

    {/* 수집이 도는 동안에도 표는 있는 워크북으로 그대로 보인다(계약 §14.4) — 비우지 않는다. */}
    {collecting && <p className="keyword-collecting" role="status">수집 중 — 끝나면 자동으로 갱신됩니다. 아래 표는 지금 가진 워크북 그대로입니다.</p>}
    <div className="keyword-catalog-toolbar">
      <select aria-label="추천 등급" value={grade} onChange={(event) => { setGrade(event.target.value); setPage(1); }}><option value="all">등급 전체</option><option value="S">S</option><option value="A">A</option><option value="B">B</option><option value="C">C</option></select>
      <select aria-label="정렬 기준" value={`${sort}:${direction}`} onChange={(event) => { const [nextSort, nextDirection] = event.target.value.split(':'); setSort(nextSort ?? 'score'); setDirection(nextDirection ?? 'desc'); setPage(1); }}>
        <option value="score:desc">기회 점수순</option><option value="volume:desc">검색량 많은 순</option><option value="keyword:asc">가나다순</option>
      </select>
    </div>
    {error && <Trouble title="키워드 목록을 불러오지 못했습니다" what="엔진이 읽어 둔 워크북에 닿지 못했습니다. 수집을 한 번 돌린 뒤 다시 열어 주십시오." cause={error} />}
    <div className="keyword-catalog-body"><div className="table-scroll"><table className="keyword-catalog-table">
      <thead><tr><th>키워드</th><th className="num">월 검색량</th><th>의도</th><th>경쟁</th><th className="num">진입가</th><th className="num">기회</th><th>채널</th><th>다음 행동</th></tr></thead>
      <tbody>{loading ? <tr><td colSpan={8} className="keyword-catalog-empty">키워드 목록을 불러오는 중입니다.</td></tr>
        : rows.length ? rows.map((row, index) => <tr key={`${row.키워드 ?? 'row'}-${index}`} onClick={() => choose(row.키워드)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') choose(row.키워드); }} tabIndex={0}>
          <td><strong>{row.키워드 ?? '—'}</strong>{(row.매칭질병 || row.고객군 || row.검색표현) && <small>{row.매칭질병 ?? row.고객군 ?? row.검색표현}</small>}</td>
          <td className="num">{row.검색량비고 ? <span className="unknown">가려짐</span> : fmtNum(keywordNum(row.총검색량))}</td>
          <td title={row.검색의도 ?? undefined}>{intentShort(keywordIntent(row.검색의도))}</td>
          <td>{row.경쟁정도 ?? '—'}</td>
          <td className="num">{keywordBid(row.최소노출입찰가)}</td>
          <td className="num"><b>{fmtNum(keywordNum(row.기회점수))}</b><small>{row.추천등급 ?? '미분류'}</small></td>
          <td>{channelSay(row.채널)}</td>
          <td>{row.행동 ?? '근거 확인'}</td>
        </tr>) : <tr><td colSpan={8} className="keyword-catalog-empty">{data?.source?.warning || '조건에 맞는 키워드가 없습니다.'}</td></tr>}</tbody>
    </table></div></div>
    {data?.pages && data.pages > 1 ? <nav className="keyword-catalog-pagination" aria-label="키워드 목록 페이지"><Btn kind="quiet" disabled={page <= 1 || loading} onClick={() => setPage((current) => Math.max(1, current - 1))}>이전</Btn><span>{page} / {data.pages} 페이지</span><Btn kind="quiet" disabled={page >= data.pages || loading} onClick={() => setPage((current) => Math.min(data.pages, current + 1))}>다음</Btn></nav> : null}
    {/* 어느 폴더의 어느 파일을 읽어 그린 표인지 각주에 남긴다(계약 §14.4). */}
    {data?.source && <p className="keyword-catalog-source">{data.source.label}
      {data.source.file ? ` · 파일 ${data.source.file}` : ''}{data.source.archive ? ` · 폴더 ${data.source.archive}` : ''}
      {updated ? ` · ${updated} 갱신` : ''}{data.source.warning ? ` · ${data.source.warning}` : ''}</p>}
  </section>;
}

/** 엔진 `budget_plan` 이 내는 모양. 화면은 계산하지 않고 옮기기만 한다. */
type PlanRung = { bid: number; imp: number; clicks: number; cost: number };
/** 클릭 → 문의 → 손님. 사슬이 덜 찼으면 엔진이 null 을 준다 — 0 으로 그리지 않는다. */
type Funnel = { inquiries: number; customers: number; low: number | null; high: number | null; cac: number | null };
type FunnelStage = { rate: number; source: string; basis: '업계평균' | '사무소실측' | '사무소입력';
                     measured: boolean; note?: string;
                     k?: number | null; n?: number | null; low?: number | null; high?: number | null };
type FunnelChain = { 클릭당문의: FunnelStage; 문의당착수: FunnelStage;
                     단계: { label: string; rate: number; k?: number; n?: number }[];
                     scenario: string; measured: boolean };
type ScaleRow = { 이름: string; 클릭당문의: number; 문의당착수: number;
                  문의: number; 손님: number; 손님당비용: number | null };
type PlanRow = {
  keyword: string; bid: number; volume: number | null; hidden: boolean;
  ctr: number; ctr_measured: boolean; ads: number;
  // 네이버가 준 노출 추정과, 그 위에서 센 클릭·금액. 「검색량 × 클릭률」이 아니다.
  imp: number; clicks: number; cost: number;
  // 「한 칸 더 올리면」. 남은 한도가 생겼을 때 사무소가 손으로 올릴 자리다.
  next: PlanRung | null; step: number; steps: number;
  funnel: Funnel | null;
  intent?: string | null; disease?: string | null; job?: string | null; grade?: string | null;
  why?: string;
};
type PlanGroup = {
  key: string; label: string; daily: number; budget: number;
  candidates: number; picked: number;
  clicks: number; cost: number; imp: number; ratio: number | null;
  rows: PlanRow[]; dropped: PlanRow[];
};
type BudgetPlan = {
  daily: number; days: number; limit: number; bid_cap: number; minClicks: number;
  target: number | null;
  criteria?: { 목표: Record<string, number | null>; 전환: Record<string, number | null> } | null;
  funnel: FunnelChain; funnel_limits?: string[];
  groups: PlanGroup[];
  totals?: { budget: number; cost: number; ratio: number | null; clicks: number; imp: number;
             picked: number; candidates: number; per_keyword: number; info: number;
             funnel: Funnel | null; scale: ScaleRow[];
             target: { reached: boolean; need_clicks: number; need_cost: number | null } | null } | null;
  source?: { label?: string; updated_at?: string | null; warning?: string | null } | null;
  notes?: string[];
};

/**
 * 한도로 키워드 고르기.
 *
 * ⚠️ `marketingChannels.BudgetPlanner` 와 다른 것이다 — 그쪽은 **매체 사이**에 돈을
 *    나누고(파워링크·블로그·플레이스), 이쪽은 **검색어 사이**에 나눈다.
 *
 * 🔴 「좋은 키워드를 다 켜는 것」이 아니라 「한도가 감당하는 만큼 켜는 것」이다
 *    (대표님 지시 2026-09-20). 계산은 전부 엔진(`budget_plan`)이 하고 화면은 값을 편다 —
 *    여기서 다시 세면 표와 화면이 다른 숫자를 말한다.
 *
 * 🔴 **이 화면은 네이버를 부르지 않는다** (대표님 지시 2026-09-21). 「얼마를 걸면 몇 번
 *    뜨나」는 `collect_estimate.py` 가 미리 받아 둔 창고에 들어 있고, 한도를 바꾸는 것은
 *    그 창고를 **필터**하는 일이다. 그래서 즉시 다시 세지고, 어제 고른 것과 오늘 고른
 *    것이 같은 자료 위에 선다.
 */
export function KeywordBudgetPlanner({ onSelect }: { onSelect?: (keyword: string) => void } = {}) {
  const [limit, setLimit] = useState('100000');
  const [days, setDays] = useState('14');
  const [floor, setFloor] = useState('10');
  const [want, setWant] = useState('');        // 원하는 손님 수
  const [rate, setRate] = useState('');        // 클릭당 문의(%) — 사무소가 정하는 값
  const [applied, setApplied] = useState<Record<string, string>>({ limit: '100000', days: '14', minClicks: '10' });
  const [saving, setSaving] = useState('');
  const [open, setOpen] = useState<string>('');
  const [data, setData] = useState<BudgetPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setLoading(true); setError('');
    void readConsole<BudgetPlan>('budget-plan', applied)
      .then((value) => {
        if (!alive) return;
        setData(value);
        const saved = (value.funnel?.클릭당문의?.rate ?? null);
        setRate((current) => (current === '' && saved !== null ? String(+(saved * 100).toFixed(2)) : current));
        const goal = value.criteria?.목표?.손님 ?? null;
        setWant((current) => (current === '' && goal ? String(goal) : current));
      })
      .catch((reason: Error) => { if (alive) setError(reason.message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [applied]);

  const totals = data?.totals ?? null;
  return <section className="surface budget-planner">
    <div className="section-head"><div><h2>한도로 고르기</h2>
      <p>쓸 수 있는 돈과 기간을 정하면, 그 안에서 <b>클릭이 모이는 검색어만</b> 뽑습니다.
        등록은 검색광고 화면에서 누릅니다.</p></div></div>
    <p className="budget-planner-rule">🔴 <b>검색어 개수를 늘리지 않습니다.</b> 같은 말이라도 입찰가를
      한 칸 올리면 클릭이 몇 배로 붙습니다 — 그래서 <b>검색어당 최소 클릭</b>을 먼저 넘기고,
      남은 한도는 «1,000원당 클릭이 가장 많이 붙는 쪽»에 붙입니다. 새 검색어를 켜는 것과
      입찰가를 올리는 것을 <b>같은 자로 재서</b> 고릅니다.</p>

    <form className="budget-planner-form" onSubmit={(event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setApplied({ limit, days, minClicks: floor, ...(want ? { targetCustomers: want } : {}) });
    }}>
      <label><span>한도</span>
        <input inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value.replace(/[^\d]/g, ''))} maxLength={9} />
        <small>원</small></label>
      <label><span>기간</span>
        <input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/[^\d]/g, ''))} maxLength={2} />
        <small>일</small></label>
      <label><span>검색어당 최소 클릭</span>
        <input inputMode="numeric" value={floor} onChange={(e) => setFloor(e.target.value.replace(/[^\d]/g, ''))} maxLength={3} />
        <small>회</small></label>
      <label><span>원하는 손님</span>
        <input inputMode="numeric" value={want} placeholder="—" onChange={(e) => setWant(e.target.value.replace(/[^\d]/g, ''))} maxLength={3} />
        <small>명</small></label>
      <Btn type="submit" kind="secondary" disabled={loading}>{loading ? '고르는 중' : '다시 고르기'}</Btn>
      {data && <span className="budget-planner-derived">하루 {won(data.daily)} · 클릭 한 번에 최대 {won(data.bid_cap)}까지</span>}
    </form>

    {error && <Trouble title="한도 안에서 고르지 못했습니다" what="엔진이 예상 성과 창고를 읽지 못했습니다." cause={error} />}
    {!error && totals && <>
      <div className="budget-planner-totals">
        <div><dt>검색어당 클릭</dt><dd><b>{totals.per_keyword.toLocaleString('ko-KR')}</b>회<small>최소 {data?.minClicks ?? 10}회로 잡았습니다</small></dd></div>
        <div><dt>고른 검색어</dt><dd><b>{totals.picked.toLocaleString('ko-KR')}</b>개<small>조건을 넘는 {totals.candidates.toLocaleString('ko-KR')}개 중</small></dd></div>
        <div><dt>예상 금액</dt><dd><b>{won(totals.cost)}</b><small>한도 {won(totals.budget)}의 {Math.round((totals.ratio ?? 0) * 100)}%</small></dd></div>
        <div><dt>예상 클릭</dt><dd><b>{totals.clicks.toLocaleString('ko-KR')}</b>회<small>노출 {totals.imp.toLocaleString('ko-KR')}회 기준</small></dd></div>
      </div>

      <section className="plan-funnel">
        <h3>클릭 → 문의 → 손님</h3>
        <p className="plan-funnel-chain">
          <b>클릭 {totals.clicks.toLocaleString('ko-KR')}회</b>
          <i aria-hidden="true">→</i>
          <span className={data?.funnel.클릭당문의.basis === '업계평균' ? 'plan-funnel-borrowed' : ''}>
            문의 <b>{totals.funnel?.inquiries ?? '—'}건</b>
            <small>클릭당 {((data?.funnel.클릭당문의.rate ?? 0) * 100).toFixed(1)}% · {data?.funnel.클릭당문의.basis}</small></span>
          <i aria-hidden="true">→</i>
          <span className={data?.funnel.문의당착수.basis === '업계평균' ? 'plan-funnel-borrowed' : ''}>
            손님 <b>{totals.funnel ? `${totals.funnel.customers}명` : '—'}</b>
            <small>문의당 {((data?.funnel.문의당착수.rate ?? 0) * 100).toFixed(0)}% · {data?.funnel.문의당착수.basis}</small></span>
        </p>

        {data && !data.funnel.measured && <p className="plan-funnel-ask">
          🔴 <b>이 전환율은 이 사무소가 잰 값이 아니라 업계 평균입니다.</b> 공개된 한국 산재 노무사
          수치가 없어 미국 구글애즈 법률 업종과 한국 일반 랜딩페이지 값을 가져왔습니다.
          <br />· 클릭당 문의 — {data.funnel.클릭당문의.source}
          <br />· 문의당 착수 — {data.funnel.문의당착수.source}
          {data.funnel.문의당착수.note && <><br />· {data.funnel.문의당착수.note}</>}
        </p>}

        {totals.funnel && <p className="plan-funnel-got">
          손님 <b>{totals.funnel.customers}명</b>
          {totals.funnel.cac !== null && <> · 손님 1명당 <b>{won(totals.funnel.cac)}</b></>}
          <span className="muted"> · 「{data?.funnel.scenario}」 기준</span>
        </p>}

        {totals.target && !totals.target.reached && <p className="plan-funnel-short">
          🔴 원하는 <b>{data?.target}명</b>은 이 한도로 못 채웁니다 — 클릭 {totals.target.need_clicks}회가 필요한데
          {' '}{won(totals.budget)}로는 {totals.clicks}회까지입니다
          {totals.target.need_cost !== null && <> (지금 단가면 약 <b>{won(totals.target.need_cost)}</b>).</>}
        </p>}

        {totals.scale.length > 0 && <table className="plan-funnel-scale">
          <thead><tr><th>보는 눈</th><th>클릭당 문의</th><th>문의당 착수</th><th>문의</th><th>손님</th><th>손님 1명당</th></tr></thead>
          <tbody>{totals.scale.map((row) => (
            <tr key={row.이름} className={row.이름 === data?.funnel.scenario ? 'is-now' : ''}>
              <th scope="row">{row.이름}{row.이름 === data?.funnel.scenario && ' ← 지금'}</th>
              <td>{(row.클릭당문의 * 100).toFixed(1)}%</td>
              <td>{(row.문의당착수 * 100).toFixed(0)}%</td>
              <td>{row.문의}건</td><td>{row.손님}명</td>
              <td>{row.손님당비용 === null ? '—' : won(row.손님당비용)}</td>
            </tr>))}</tbody>
        </table>}

        <form className="plan-funnel-save" onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault(); setSaving('저장 중');
          void writeConsole('criteria', {
            목표: { 한도: Number(limit), 기간: Number(days), 검색어당최소클릭: Number(floor),
                    손님: want ? Number(want) : null },
            전환: { 클릭당문의: rate ? Number(rate) / 100 : null }
          }).then(() => { setSaving('저장했습니다'); setApplied({ limit, days, minClicks: floor, ...(want ? { targetCustomers: want } : {}) }); })
            .catch((reason: Error) => setSaving(reason.message));
        }}>
          <label><span>클릭당 문의(사무소 값)</span>
            <input inputMode="decimal" value={rate} placeholder="업계 평균 사용 중"
              onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} maxLength={5} />
            <small>%</small></label>
          <Btn type="submit" kind="secondary">기준 저장</Btn>
          <span className="muted">{saving || '비워 두면 업계 평균을 씁니다. 사무소가 잰 값을 넣으면 그 값이 이깁니다. 한도·기간·최소 클릭·목표 손님과 함께 파일에 적어 둡니다.'}</span>
        </form>

        {(data?.funnel_limits ?? []).length > 0 && <details className="plan-funnel-limits">
          <summary>이 숫자를 읽을 때 함께 봐야 하는 것 {data?.funnel_limits?.length}가지</summary>
          <ul>{(data?.funnel_limits ?? []).map((line) => <li key={line}><Marked text={line} /></li>)}</ul>
        </details>}
      </section>

      <div className="budget-planner-groups">
        {(data?.groups ?? []).map((group) => {
          const pct = Math.round((group.ratio ?? 0) * 100);
          const expanded = open === group.key;
          return <article key={group.key} className="budget-wallet">
            <button type="button" className="budget-wallet-head" aria-expanded={expanded}
              onClick={() => setOpen(expanded ? '' : group.key)}>
              <span className="budget-wallet-name">{group.label}<small>후보 {group.candidates}개 중 {group.picked}개</small></span>
              <span className="budget-wallet-bar" aria-hidden="true"><i style={{ width: `${Math.min(pct, 100)}%` }} /></span>
              <span className="budget-wallet-num">{won(group.cost)}<small>{group.clicks}클릭 · 몫 {won(group.budget)}</small></span>
            </button>
            {expanded && <div className="budget-wallet-body">
              {group.rows.length ? <table className="budget-wallet-table">
                <thead><tr><th>검색어</th><th>월 검색량</th><th>클릭당 비용</th><th>예상 클릭</th><th>예상 금액</th><th>예상 노출</th><th>예상 손님</th><th>한 칸 올리면</th></tr></thead>
                <tbody>{group.rows.map((row) => (
                  <tr key={row.keyword}>
                    <th scope="row"><button type="button" className="linkish" onClick={() => onSelect?.(row.keyword)}>{row.keyword}</button></th>
                    <td>{row.hidden ? <span className="muted" title="네이버가 월 10회 미만은 값을 가립니다">가려짐</span> : (row.volume ?? 0).toLocaleString('ko-KR')}</td>
                    <td>{won(row.bid)}</td>
                    <td>{row.clicks}회</td>
                    <td>{won(row.cost)}</td>
                    <td>{row.imp.toLocaleString('ko-KR')}회</td>
                    <td>{row.funnel
                      ? <span title={`문의 ${row.funnel.inquiries}건 · 손님 1명당 ${row.funnel.cac === null ? '—' : won(row.funnel.cac)}`}>
                          {row.funnel.customers}명</span>
                      : <span className="muted" title="클릭당 문의를 아직 모릅니다">—</span>}</td>
                    <td>{row.next
                      ? <span title={`${won(row.next.bid)}로 올리면 ${row.next.clicks}클릭 · ${won(row.next.cost)}`}>
                          {won(row.next.bid)} → {row.next.clicks}회</span>
                      : <span className="muted" title="사다리 맨 위입니다">더 없음</span>}</td>
                  </tr>))}</tbody>
              </table> : <p className="budget-wallet-empty">이 지갑에 들어간 검색어가 없습니다.</p>}
              {group.dropped.length > 0 && <details className="budget-wallet-dropped">
                <summary>한도에 걸려 뺀 검색어 {group.dropped.length}개</summary>
                <ul>{group.dropped.map((row) => (
                  <li key={row.keyword}><b>{row.keyword}</b> {won(row.cost)} — {row.why}</li>))}</ul>
              </details>}
            </div>}
          </article>;
        })}
      </div>

      {(data?.notes ?? []).length > 0 && <ul className="budget-planner-notes">
        {(data?.notes ?? []).map((note) => <li key={note}><Marked text={note} /></li>)}</ul>}
    </>}
    {!error && !totals && !loading && <Trouble title="한도 안에서 고를 것이 없습니다"
      what={(data?.notes ?? [])[0] ?? '수집한 키워드 표나 예상 성과 창고가 없습니다.'}
      cause="「수집」에서 «입찰가별 예상 성과»를 한 번 돌리면 채워집니다." />}
  </section>;
}

/** 엔진 `keyword_filters` 가 내는 모양. 점수·등급은 엔진이 매기고 화면은 편다. */
type FilterWeight = { key: string; weight: number; label: string; how: string };
type FilterRow = {
  keyword: string; score: number; grade: 'S' | 'A' | 'B' | 'C'; rank: number;
  volume: number | null; masked: boolean; ads: number | null; entry: number | null;
  blog: number | null; ctr: number | null; wh_clicks: number | null; wh_bid: number | null;
  intent: string | null; disease: string | null; job: string | null; area: boolean;
  also: string[]; parts: Record<string, number | null>;
};
type KeywordFilter = {
  id: string; name: string; what: string; channel: string; basis: string[]; caution: string | null;
  condition: string; params: Record<string, number>; weights: FilterWeight[];
  defaults: { params: Record<string, number>; weights: Record<string, number> };
  changed: boolean; count: number; shown: number; grades: Record<string, number>; rows: FilterRow[];
};
type FilterPayload = {
  filters: KeywordFilter[]; overlap: { keyword: string; filters: string[]; avg: number }[];
  total: number; blog: { with: number; collected: string | null }; notes: string[];
};

const FILTER_TOPS = [20, 50, 100, 0] as const;
const GRADES = ['S', 'A', 'B', 'C'] as const;

/**
 * 필터로 뽑기 — 목적이 다른 필터 여덟 개(A~H)로 키워드를 나눠 담고, 필터 안에서 점수를 매긴다.
 *
 * 🔴 「좋은 키워드」를 한 줄로 세우지 않는다 (대표님 지시 2026-09-21). 맡길 사람이 치는 말(A),
 *    검색량이 가려진 말(B), 글이 빈 말(C)은 쓰는 곳이 다르다 — 한 점수로 섞으면 그 차이가 지워진다.
 * 🔴 점수는 **필터 안의 순위**다. 필터끼리 견주지 않도록 화면에서도 다른 필터 점수를 나란히 두지 않는다.
 * 🔴 조건·가중치를 바꾸면 `키워드_선별기준.json` 에 저장된다. 다음 수집부터 같은 자로 줄이 선다.
 */
export function KeywordFilters({ onSelect }: { onSelect?: (keyword: string) => void } = {}) {
  const [active, setActive] = useState('A');
  const [top, setTop] = useState<number>(50);
  const [minScore, setMinScore] = useState('');
  const [grades, setGrades] = useState<string[]>([]);
  const [data, setData] = useState<FilterPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<{ params: Record<string, string>; weights: Record<string, string> }>({ params: {}, weights: {} });
  const [saving, setSaving] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError('');
    void readConsole<FilterPayload>('keyword-filters', {
      filter: active, top, ...(minScore ? { minScore } : {}), ...(grades.length ? { grade: grades.join(',') } : {})
    }).then((value) => { if (alive) setData(value); })
      .catch((reason: Error) => { if (alive) setError(reason.message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [active, top, minScore, grades, reload]);

  const current = data?.filters.find((item) => item.id === active) ?? null;
  const openEditor = () => {
    if (!current) return;
    setDraft({
      params: Object.fromEntries(Object.entries(current.params).map(([k, v]) => [k, String(v)])),
      weights: Object.fromEntries(current.weights.map((w) => [w.key, String(Math.round(w.weight * 100))]))
    });
    setSaving(''); setEditing(true);
  };
  const saveCriteria = (reset: boolean) => {
    if (!current) return;
    const body = reset ? {} : {
      조건: Object.fromEntries(Object.entries(draft.params).map(([k, v]) => [k, Number(v)])),
      가중치: Object.fromEntries(Object.entries(draft.weights).map(([k, v]) => [k, Number(v) / 100]))
    };
    setSaving('저장 중');
    void writeConsole('criteria', { 필터: { [current.id]: body } })
      .then(() => { setSaving(reset ? '기본값으로 되돌렸습니다' : '저장했습니다'); setEditing(false); setReload((n) => n + 1); })
      .catch((reason: Error) => setSaving(reason.message));
  };

  return <section className="surface keyword-filters">
    <div className="section-head"><div><h2>필터로 뽑기</h2>
      <p>목적이 다른 필터 여덟 개로 나눠 담고, <b>필터 안에서만</b> 점수를 매깁니다. 네이버를 부르지 않고
        이미 모아 둔 표에서 고릅니다 — 수집을 새로 돌리면 같은 자로 다시 줄이 섭니다.</p></div></div>

    <div className="keyword-filter-tabs" role="tablist" aria-label="필터">
      {(data?.filters ?? []).map((item) => (
        <button key={item.id} type="button" role="tab" aria-selected={item.id === active}
          className={item.id === active ? 'is-active' : ''} onClick={() => { setActive(item.id); setEditing(false); }}>
          <b>{item.id}</b><span>{item.name}</span><small>{item.count.toLocaleString('ko-KR')}개{item.changed ? ' · 바꿈' : ''}</small>
        </button>))}
    </div>

    {error && <Trouble title="필터를 계산하지 못했습니다" what="엔진이 키워드 표나 창고를 읽지 못했습니다." cause={error} />}
    {current && <div className="keyword-filter-body">
      <header className="keyword-filter-head">
        <h3><b>{current.id}</b> {current.name} <small className="keyword-filter-channel">{current.channel}</small></h3>
        <p>{current.what}</p>
        <dl className="keyword-filter-rule">
          <div><dt>담는 조건</dt><dd><Marked text={current.condition} /></dd></div>
          <div><dt>점수</dt><dd>{current.weights.map((w, i) => (
            <span key={w.key} title={w.how}>{i ? ' + ' : ''}{w.label} <b>{Math.round(w.weight * 100)}%</b></span>))}
            <small> — 각 항목을 이 필터 안의 순위(0~1)로 바꿔 더한 0~100점</small></dd></div>
          <div><dt>근거</dt><dd><ul>{current.basis.map((line) => <li key={line}>{line}</li>)}</ul></dd></div>
        </dl>
        {current.caution && <p className="keyword-filter-caution">⚠️ <Marked text={current.caution} /></p>}
      </header>

      <div className="keyword-filter-controls">
        <label><span>보기</span>
          <select value={top} onChange={(e) => setTop(Number(e.target.value))}>
            {FILTER_TOPS.map((n) => <option key={n} value={n}>{n ? `상위 ${n}개` : '전부'}</option>)}
          </select></label>
        <label><span>최소 점수</span>
          <input inputMode="numeric" value={minScore} placeholder="0" maxLength={3}
            onChange={(e) => setMinScore(e.target.value.replace(/[^\d]/g, ''))} /></label>
        <span className="keyword-filter-grades" role="group" aria-label="등급">
          {GRADES.map((g) => {
            const on = grades.includes(g);
            return <button key={g} type="button" aria-pressed={on} className={on ? 'is-on' : ''}
              onClick={() => setGrades(on ? grades.filter((x) => x !== g) : [...grades, g])}>
              {g}<small>{current.grades[g] ?? 0}</small></button>;
          })}
        </span>
        <span className="muted">{loading ? '고르는 중' : `${current.shown.toLocaleString('ko-KR')}개 중 ${current.rows.length.toLocaleString('ko-KR')}개 표시`}</span>
        <Btn kind="quiet" onClick={() => (editing ? setEditing(false) : openEditor())}>{editing ? '닫기' : '조건·점수 바꾸기'}</Btn>
      </div>

      {editing && <form className="keyword-filter-editor" onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); saveCriteria(false); }}>
        {Object.keys(draft.params).length > 0 && <fieldset><legend>담는 조건</legend>
          {Object.entries(draft.params).map(([k, v]) => (
            <label key={k}><span>{k}</span>
              <input inputMode="decimal" value={v} onChange={(e) => setDraft({ ...draft, params: { ...draft.params, [k]: e.target.value.replace(/[^\d.]/g, '') } })} />
              <small>기본 {current.defaults.params[k]}</small></label>))}
        </fieldset>}
        <fieldset><legend>점수 가중치(%)</legend>
          {current.weights.map((w) => (
            <label key={w.key} title={w.how}><span>{w.label}</span>
              <input inputMode="numeric" value={draft.weights[w.key] ?? ''} maxLength={3}
                onChange={(e) => setDraft({ ...draft, weights: { ...draft.weights, [w.key]: e.target.value.replace(/[^\d]/g, '') } })} />
              <small>기본 {Math.round((current.defaults.weights[w.key] ?? 0) * 100)}</small></label>))}
        </fieldset>
        <div className="keyword-filter-editor-actions">
          <Btn type="submit" kind="secondary">저장</Btn>
          <Btn kind="quiet" onClick={() => saveCriteria(true)}>기본값으로</Btn>
          <span className="muted">{saving || '가중치는 합이 100이 아니어도 됩니다 — 엔진이 합으로 나눕니다. 가중치는 측정값이 아니라 설계 선택입니다.'}</span>
        </div>
      </form>}

      {current.rows.length ? <div className="keyword-filter-scroll"><table className="keyword-filter-table">
        <thead><tr><th>순위</th><th>검색어</th><th>점수</th><th>등급</th><th>월 검색량</th><th>광고주</th>
          <th>블로그 글</th><th>2주 클릭<small>추정</small></th><th>다른 필터</th></tr></thead>
        <tbody>{current.rows.map((row) => (
          <tr key={row.keyword}>
            <td>{row.rank}</td>
            <th scope="row"><button type="button" className="linkish" onClick={() => onSelect?.(row.keyword)}>{row.keyword}</button>
              {(row.disease || row.job) && <small>{[row.job, row.disease].filter(Boolean).join(' · ')}</small>}</th>
            <td title={current.weights.map((w) => `${w.label} ${row.parts[w.key] === null || row.parts[w.key] === undefined ? '—' : Math.round((row.parts[w.key] ?? 0) * 100)}`).join(' · ')}>
              <span className="keyword-filter-score"><i style={{ width: `${(Math.min(row.score, 100) * 0.035).toFixed(2)}rem` }} aria-hidden="true" />{row.score.toFixed(1)}</span></td>
            <td><span className={`grade grade-${row.grade}`}>{row.grade}</span></td>
            <td>{row.masked ? <span className="muted" title="네이버가 월 10회 미만은 값을 가립니다">가려짐</span> : row.volume === null ? '—' : row.volume.toLocaleString('ko-KR')}</td>
            <td>{row.ads === null ? '—' : row.ads}</td>
            <td>{row.blog === null ? '—' : row.blog.toLocaleString('ko-KR')}</td>
            <td>{row.wh_clicks === null ? '—' : row.wh_clicks}</td>
            <td>{row.also.length ? row.also.map((id) => <button key={id} type="button" className="keyword-filter-chip"
              onClick={() => setActive(id)} title={`필터 ${id}에도 걸립니다`}>{id}</button>) : <span className="muted">—</span>}</td>
          </tr>))}</tbody>
      </table></div> : !loading && <p className="budget-wallet-empty">조건에 맞는 검색어가 없습니다.</p>}
    </div>}

    {(data?.overlap ?? []).length > 0 && <details className="keyword-filter-overlap">
      <summary>여러 필터에 걸린 말 {data?.overlap.length}개 — 이유가 겹칠수록 믿을 만합니다</summary>
      <ul>{(data?.overlap ?? []).slice(0, 30).map((item) => (
        <li key={item.keyword}><button type="button" className="linkish" onClick={() => onSelect?.(item.keyword)}>{item.keyword}</button>
          {item.filters.map((id) => <button key={id} type="button" className="keyword-filter-chip" onClick={() => setActive(id)}>{id}</button>)}
          <small className="muted"> 평균 {item.avg}점</small></li>))}</ul>
    </details>}

    {(data?.notes ?? []).length > 0 && <ul className="budget-planner-notes">
      {(data?.notes ?? []).map((note) => <li key={note}><Marked text={note} /></li>)}</ul>}
  </section>;
}

const pow10 = (value: number) => fmtCompact(10 ** value);

/** 이력에 적힌 칸 이름을 사람 말로 옮긴다. 화면에 영문 필드명을 보여 주지 않는다. */
const LIMIT_LABELS: Record<string, string> = {
  monthlyBudget: '월 마케팅 예산', maxBid: '입찰가 상한', maxMonthCost: '월 최대비용', bidBasis: '입찰 기준',
  exploreShare: '탐색 비율', concentration: '집중 지수', moveRate: '이동률', minShare: '최소 잔류',
  fixedMarketingCost: '마케팅 고정비', officeFixedCost: '사무소 고정비', reserveMonths: '유보 목표 개월', reserveNow: '현재 유보',
  blogHoursPerWeek: '주당 블로그 시간', kinAnswersPerWeek: '주당 지식iN 답변', kinFewAnswerMax: '답변 적은 글 기준', keywordCacheHours: '키워드 보관 시간', keywordLookupsPerDay: '하루 조회 상한'
};

type Advice = {
  advice_id: string; created_at: string; field: string;
  current_value: string; suggested_value: string;
  evidence: string; calculation: string; confidence: string;
  counter: string; revisit: string; sample_size: number;
};

/**
 * 기준값 권고. AI 가 값 자체를 조언하되 **바꾸지는 않는다** — 채택·기각은 사람이 누른다.
 *
 * 여덟 칸(대상값·지금값·권고값·근거·계산·확신도·반대근거·재검토)이 다 찬 것만 금고에 들어오므로
 * 화면은 그대로 펼쳐 보여 준다. 기각에는 사유를 받는다. 그 사유가 다음 권고 때 다시 읽힌다.
 */
export function LimitAdvice() {
  const { data, reload } = useAnalysis<{ items: Advice[] }>('limitAdvice', { decision: 'pending', limit: 5 });
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const items = data?.items ?? [];
  if (!items.length) return null;
  const decide = async (advice: Advice, decision: 'accepted' | 'rejected') => {
    const reason = (reasons[advice.advice_id] ?? '').trim();
    if (decision === 'rejected' && !reason) { setMessage('기각 사유를 적어 주세요. 다음 권고 때 같은 말을 되풀이하지 않기 위해 씁니다.'); return; }
    setBusy(advice.advice_id); setMessage('');
    try {
      await requestApi('decideLimitAdvice', { id: advice.advice_id, decision, reason: reason || null });
      setMessage(decision === 'accepted'
        ? '채택으로 적었습니다. 값은 설정 화면에서 직접 바꾸셔야 실제로 적용됩니다.'
        : '기각으로 적었습니다.');
      reload();
    } catch (err) { setMessage(`권고를 처리하지 못했습니다 — ${(err as Error).message}`); } finally { setBusy(''); }
  };
  return <Panel span={12} title="기준값 권고" note="AI 가 자료를 읽고 낸 제안입니다. 값은 저절로 바뀌지 않습니다 — 채택해도 설정 화면에서 직접 바꾸셔야 합니다.">
    {items.map((advice) => <article className="advice-card" key={advice.advice_id}>
      <header>
        <b>{LIMIT_LABELS[advice.field] ?? advice.field}</b>
        <span className="advice-move">{advice.current_value} → <strong>{advice.suggested_value}</strong></span>
        <span className="advice-sample">표본 {advice.sample_size}건</span>
      </header>
      <p className="advice-why">{advice.evidence}</p>
      <p className="advice-counter">그런데 — {advice.counter}</p>
      {open === advice.advice_id && <dl className="advice-detail">
        <dt>계산</dt><dd>{advice.calculation}</dd>
        <dt>확신도</dt><dd>{advice.confidence}</dd>
        <dt>다시 볼 때</dt><dd>{advice.revisit}</dd>
      </dl>}
      <div className="advice-actions">
        <input value={reasons[advice.advice_id] ?? ''} placeholder="사유(기각에는 필수)"
          onChange={(event) => setReasons((current) => ({ ...current, [advice.advice_id]: event.target.value }))} />
        <Btn disabled={busy === advice.advice_id} onClick={() => void decide(advice, 'accepted')}>채택</Btn>
        <Btn kind="secondary" disabled={busy === advice.advice_id} onClick={() => void decide(advice, 'rejected')}>기각</Btn>
        <Btn kind="secondary" onClick={() => setOpen(open === advice.advice_id ? null : advice.advice_id)}>{open === advice.advice_id ? '접기' : '자세히'}</Btn>
      </div>
    </article>)}
    {message && <Note title="권고 처리">{message}</Note>}
  </Panel>;
}

/**
 * 시장 구조 — 수집한 키워드 전체의 통계 넉 장.
 *
 * 키워드 화면에서 「시장 구조 보기」를 펼쳤을 때만 마운트된다(그때 읽는다).
 */
export function KeywordMarketStats() {
  const [stats, setStats] = useState<KeywordStats | null>(null);
  useEffect(() => {
    let alive = true;
    if (!window.chiyu?.marketingConsole) { setStats({ available: false, reason: 'Windows 앱에서만 엔진에 닿습니다.' }); return; }
    void window.chiyu.marketingConsole('stats').then((result) => { if (alive) setStats(result.ok ? result.data as KeywordStats : { available: false, reason: result.error ?? '엔진에 닿지 못했습니다.' }); })
      .catch((error: unknown) => { if (alive) setStats({ available: false, reason: (error as Error).message }); });
    return () => { alive = false; };
  }, []);
  return <div className="analysis marketing-analysis">
    <div className="analysis-subhead"><h3>검색 수요와 가격 구조</h3><p>수집한 네이버 키워드 자료입니다{stats?.source ? ` — ${stats.source.file}${stats.source.collected ? `, ${stats.source.collected} 수집` : ''}` : ''}. 검색량·클릭률은 실측, 예상 클릭비용은 네이버 추정값입니다.</p></div>
    {!stats ? <Waiting label="키워드 통계를 읽는 중" /> : !stats.available ? <Trouble title="시장 구조를 읽지 못했습니다" what="수집한 키워드 워크북이 없거나 엔진에 닿지 못했습니다. 키워드 수집을 먼저 돌려 주십시오." cause={stats.reason} /> : <div className="analysis-grid">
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
  </div>;
}

export function PublicDataAnalysis() {
  const archive = useAnalysis<ArchiveData>('archiveStats');
  return <div className="analysis marketing-analysis marketing-public-analysis">
    <div className="analysis-subhead"><h3>공개 판정자료 범위</h3><p>{archive.data?.note ?? '공개 판례의 질병판정위원회 판정 집계입니다.'}{archive.data?.span?.from ? ` 판정 연도 ${archive.data.span.from}~${archive.data.span.to}.` : ''}</p></div>
    {archive.loading && !archive.data ? <Waiting label="판정 통계를 계산하는 중" /> : !archive.data?.available ? <Trouble title="공개 판정 통계를 읽지 못했습니다" what="공개 판례 집계가 아직 없거나 집계 중입니다. 잠시 뒤 다시 열어 주십시오." cause={archive.data?.reason ?? archive.error} /> : <div className="analysis-grid">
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
    </div>}
  </div>;
}

/**
 * 위젯 껍데기 — 마케팅 화면의 `.mk-w` 와 같은 모양(계약 §14.3).
 *
 * 마케팅 격자에 들어가는 절은 전부 이 모양이다. `marketingChannels` 의 `Widget` 과 같은 markup 이지만
 * 그쪽을 가져오면 두 파일이 서로를 부르게 되므로(이 파일이 `useAnalysis` 를 내보낸다) 여기서 짧게 둔다.
 */
function Panel({ span, title, note, action, children }: { span: 6 | 8 | 12; title: string; note?: string; action?: ReactNode; children: ReactNode }) {
  return <section className={`mk-w span-${span}`}>
    <header className="mk-w-head"><div><h3>{title}</h3>{note && <p>{note}</p>}</div>{action}</header>
    <div className="mk-w-body">{children}</div>
  </section>;
}

/**
 * 가치 기반 입찰 상한 — 경쟁 입찰가가 아니라 착수 가치로 상한을 정한다.
 *
 * 분석 격자의 한 칸이라 자기 자료를 스스로 읽는다(옛 성과 분석이 넘겨 주던 값이었다).
 */
export function BidCapsWidget({ adSpend, onOpenSettings }: { adSpend: number; onOpenSettings: () => void }) {
  const archiveRead = useAnalysis<ArchiveData>('archiveStats');
  const marketingRead = useAnalysis<MarketingData>('marketingAnalytics', { days: 90, adSpend });
  const archive = archiveRead.data; const marketing = marketingRead.data;
  if (!archive?.available || !marketing) return <Panel span={6} title="가치 기반 입찰 상한" note="클릭 한 번이 만들어 내는 착수 가치에서 거꾸로 정한 상한입니다.">
    {(archiveRead.loading && !archive) || (marketingRead.loading && !marketing) ? <Waiting label="입찰 상한을 계산하는 중" />
      : <div className="mk-w-blank"><p>공개 판정자료와 문의 원장이 함께 있어야 질병군별 상한이 계산됩니다.</p>
        <p className="mk-w-cause">원인 {archive?.reason ?? archiveRead.error ?? marketingRead.error ?? '판정 통계를 읽지 못했습니다.'}</p></div>}
  </Panel>;
  const a = marketing.assumptions;
  const rows = archive.byDisease ?? [];
  const k = rows.reduce((sum, row) => sum + row.k, 0); const n = rows.reduce((sum, row) => sum + row.n, 0);
  const overall = n ? k / n : null;
  const engage = (marketing.totals.converted + marketing.prior.alpha) / (marketing.totals.inquiries + marketing.prior.alpha + marketing.prior.beta);
  const missing = [a.clickToInquiry === null && '클릭→문의 전환율', a.avgRetainer === null && '평균 착수금'].filter(Boolean) as string[];
  const base = missing.length ? null : a.clickToInquiry! * engage * a.avgRetainer! * a.targetAcquisitionShare;
  return <Panel span={6} title="가치 기반 입찰 상한"
    note="클릭당 기대 가치 = 클릭→문의 × 문의→착수(당겨 잡은 값) × 평균 착수금. 상한 = 기대 가치 × 획득비 목표 비율 × (질병군 인정률 ÷ 전체 인정률).">
    {missing.length ? <div className="mk-w-blank"><p>가정 필요 — {missing.join(', ')}</p>
      <p>모르는 값을 지어내지 않습니다. 설정의 「분석 가정」에 넣으면 질병군별 상한이 계산됩니다.</p>
      <Btn kind="secondary" onClick={onOpenSettings}>분석 가정 넣기</Btn></div>
      : <Bars format={fmtWon} items={rows.map((row) => ({ label: disease(row.diseaseId), value: overall && row.rate !== null ? base! * row.rate / overall : 0, note: `가중 ${overall && row.rate !== null ? fmtNum(row.rate / overall, 2) : '—'}` }))} />}
    <p className="mk-w-note">판정 {fmtNum(n)}건 · 문의→착수 {fmtPct(engage)}(사무소 {marketing.totals.converted}/{marketing.totals.inquiries}건을 사전값 {fmtPct(marketing.prior.mean)} 쪽으로 당긴 값) · 획득비 목표 {fmtPct(a.targetAcquisitionShare)}. 인정률은 우선순위 가중에만 씁니다.</p>
    <p className="mk-w-note">네이버 추정 진입가를 입찰가로 쓰지 마십시오 — 실계정 대조에서 실제 입찰가가 중앙값 214배 낮았습니다.</p>
  </Panel>;
}

// ── 채널 비용 ───────────────────────────────────────────────────

export function ChannelCostEditor({ onSaved }: { onSaved?: () => void }) {
  const { data, reload } = useAnalysis<{ items: Array<{ month: string; source: string; amount: number }> }>('channelCosts');
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState('');
  const thisMonth = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 7);
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const form = new FormData(event.currentTarget); setBusy(true); setMessage('');
    try { await requestApi('saveChannelCost', { body: { month: form.get('month'), source: form.get('source'), amount: form.get('amount') } }); setMessage('저장했습니다.'); reload(); onSaved?.(); (event.target as HTMLFormElement).reset(); }
    catch (error) { setMessage(`저장하지 못했습니다 — ${(error as Error).message}`); } finally { setBusy(false); }
  };
  const remove = async (month: string, source: string) => {
    setBusy(true); setMessage('');
    try { await requestApi('saveChannelCost', { body: { month, source, amount: 0 } }); reload(); onSaved?.(); } catch (error) { setMessage(`지우지 못했습니다 — ${(error as Error).message}`); } finally { setBusy(false); }
  };
  return <Panel span={6} title="채널 비용" note="현수막·지하철·전단처럼 앱이 모르는 비용을 달마다 적습니다. 네이버 광고비는 엔진 실측이 자동으로 붙습니다(미리보기 값이면 빠집니다).">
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
      : <p className="mk-w-note">아직 적은 채널 비용이 없습니다. 매체에 쓴 돈을 적어야 문의당 비용과 배분이 실측으로 셉니다.</p>}
  </Panel>;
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
    } catch (err) { setMessage(`저장하지 못했습니다 — ${(err as Error).message}`); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!removing) return; setBusy(true); setMessage('');
    try { await requestApi('deletePayment', { id: removing, body: { reason } }); setRemoving(null); setReason(''); reload(); } catch (err) { setMessage(`지우지 못했습니다 — ${(err as Error).message}`); } finally { setBusy(false); }
  };
  if (error) return <Trouble title="수납 기록을 불러오지 못했습니다" what="이 사건의 입금 기록을 읽지 못했습니다. 화면을 다시 여시고, 같으면 아래 원인을 전해 주십시오." cause={error} />;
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

type Limits = {
  monthlyBudget: number; maxBid: number; maxMonthCost: number; maxDailyBudget: number; bidBasis: string;
  exploreShare: number; concentration: number; moveRate: number; minShare: number;
  fixedMarketingCost: number; officeFixedCost: number | null; reserveMonths: number; reserveNow: number | null;
  blogHoursPerWeek: number; kinAnswersPerWeek: number; kinFewAnswerMax: number; keywordCacheHours: number; keywordLookupsPerDay: number;
};
type LimitChange = { changed_at: string; actor: string; field: string; before_value: string | null; after_value: string; reason: string | null };


/**
 * 마케팅 기준값. 한도·배분·자금·시간을 사무소가 직접 넣는다.
 *
 * 코드에 박아 두면 바꿀 때마다 프로그램을 다시 구워야 하고, 지난달 성과를 읽을 때
 * 그때 값이 무엇이었는지도 알 수 없다. 그래서 값은 금고에 두고 바뀐 칸마다 이력을 남긴다.
 */
export function MarketingLimitsEditor() {
  const { data, error, loading, reload } = useAnalysis<Limits>('marketingLimits');
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState('');
  const [history, setHistory] = useState<LimitChange[] | null>(null);
  const showHistory = async () => {
    try {
      const found = await requestApi<{ items: LimitChange[] }>('marketingLimitHistory', { limit: 30 });
      setHistory(found.items);
    } catch (err) { setMessage(`변경 이력을 읽지 못했습니다 — ${(err as Error).message}`); }
  };
  if (!data) return loading ? <Skeleton/> : <Failed title="마케팅 기준값을 읽지 못했습니다" cause={error} retry={reload}/>;
  const pct = (value: number) => String(Math.round(value * 1000) / 10);
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const form = new FormData(event.currentTarget); setBusy(true); setMessage('');
    const num = (name: string) => { const value = String(form.get(name) ?? '').trim(); return value === '' ? null : Number(value); };
    const ratio = (name: string) => { const value = num(name); return value === null ? null : value / 100; };
    try {
      await requestApi('saveMarketingLimits', { body: {
        monthlyBudget: num('monthlyBudget') ?? data.monthlyBudget,
        maxBid: num('maxBid') ?? data.maxBid,
        maxMonthCost: num('maxMonthCost') ?? data.maxMonthCost,
        maxDailyBudget: num('maxDailyBudget') ?? data.maxDailyBudget,
        bidBasis: String(form.get('bidBasis') ?? data.bidBasis),
        exploreShare: ratio('exploreShare') ?? data.exploreShare,
        moveRate: ratio('moveRate') ?? data.moveRate,
        fixedMarketingCost: num('fixedMarketingCost') ?? data.fixedMarketingCost,
        officeFixedCost: num('officeFixedCost'),
        reserveMonths: num('reserveMonths') ?? data.reserveMonths,
        reserveNow: num('reserveNow'),
        blogHoursPerWeek: num('blogHoursPerWeek') ?? data.blogHoursPerWeek,
        kinAnswersPerWeek: num('kinAnswersPerWeek') ?? data.kinAnswersPerWeek,
        kinFewAnswerMax: num('kinFewAnswerMax') ?? data.kinFewAnswerMax,
        keywordCacheHours: num('keywordCacheHours') ?? data.keywordCacheHours,
        keywordLookupsPerDay: num('keywordLookupsPerDay') ?? data.keywordLookupsPerDay,
        reason: String(form.get('reason') ?? '').trim() || null
      } });
      setMessage('기준값을 저장했습니다. 다음 엔진 실행부터 이 값으로 계산합니다.');
      reload(); if (history) void showHistory();
    } catch (err) { setMessage(`저장하지 못했습니다 — ${(err as Error).message}`); } finally { setBusy(false); }
  };
  return <section className="surface assumptions">
    <div className="section-head"><div><h2>마케팅 기준값</h2><p>한도와 배분, 자금과 시간을 사무소가 정합니다. 바꾼 칸은 사유와 함께 이력에 남습니다.</p></div></div>
    <form className="assumption-form" onSubmit={save}>
      <label><span>월 마케팅 예산(원)</span><input name="monthlyBudget" inputMode="numeric" defaultValue={data.monthlyBudget} /><small>실측 클릭 단가 99원 기준, 40만원이면 약 4,000회입니다.</small></label>
      <label><span>검색광고 하루 최대(원)</span><input name="maxDailyBudget" inputMode="numeric" defaultValue={data.maxDailyBudget} /><small>광고그룹 하루 예산의 상한입니다. 네이버는 그룹 하루 예산을 다 쓰면 그날 광고를 멈춥니다 — 실제로 돈을 막는 칸입니다.</small></label>
      <label><span>월 최대비용(원)</span><input name="maxMonthCost" inputMode="numeric" defaultValue={data.maxMonthCost} /><small>하루 최대로 한 달(30.4일)을 써도 이 안이어야 합니다. 넘는 하루 예산은 앱이 만들거나 켜지 않습니다.</small></label>
      <label><span>클릭 한 번 최대(원)</span><input name="maxBid" inputMode="numeric" defaultValue={data.maxBid} /><small>입찰가 상한입니다. 네이버 추정이 이보다 비싼 검색어는 빼지 않고 이 값까지만 겁니다.</small></label>
      <label><span>입찰 기준</span>
        <select name="bidBasis" defaultValue={data.bidBasis}>
          <option value="하루진입가">하루진입가 — 하루 기준 최소 노출가</option>
          <option value="진입가">진입가 — 한 달 기준(예전 기본값)</option>
          <option value="막차가">막차가 — 1페이지 마지막 자리</option>
        </select>
        <small>실측 40개 전수에서 한 달 기준이 하루 기준보다 비쌌습니다. 모바일 1.41배 · PC 2.64배.</small></label>
      <label><span>탐색 비율(%)</span><input name="exploreShare" type="number" step="1" min="0" max="80" defaultValue={pct(data.exploreShare)} /><small>안 써 본 매체에 남겨 두는 몫입니다. 0이면 새 매체는 영원히 0원이 됩니다.</small></label>
      <label><span>이동률(%)</span><input name="moveRate" type="number" step="5" min="5" max="100" defaultValue={pct(data.moveRate)} /><small>한 달에 예산을 최대 몇 퍼센트까지 옮길지입니다.</small></label>
      <label><span>마케팅 고정비(원)</span><input name="fixedMarketingCost" inputMode="numeric" defaultValue={data.fixedMarketingCost} /><small>매달 고정으로 나가는 광고비입니다.</small></label>
      <label><span>사무소 고정비(원)</span><input name="officeFixedCost" inputMode="numeric" defaultValue={data.officeFixedCost ?? ''} placeholder="임대·통신·보험 등" /><small>비워 두면 유보 계산을 하지 않습니다.</small></label>
      <label><span>유보 목표(개월)</span><input name="reserveMonths" type="number" step="1" min="0" max="24" defaultValue={data.reserveMonths} /><small>고정비 몇 달치를 남겨 둘지입니다.</small></label>
      <label><span>현재 유보(원)</span><input name="reserveNow" inputMode="numeric" defaultValue={data.reserveNow ?? ''} placeholder="통장 잔액을 적으셔도 됩니다" /><small>비워 두면 사다리 값만으로 상한을 정합니다.</small></label>
      <label><span>주당 블로그(시간)</span><input name="blogHoursPerWeek" type="number" step="0.5" min="0" max="40" defaultValue={data.blogHoursPerWeek} /><small>글쓰기에 쓸 수 있는 시간입니다.</small></label>
      <label><span>주당 지식iN 답변(건)</span><input name="kinAnswersPerWeek" type="number" step="1" min="0" max="200" defaultValue={data.kinAnswersPerWeek} /><small>답변 큐를 이 수에 맞춰 채웁니다.</small></label>
      <label><span>답변 적은 글 기준(개 이하)</span><input name="kinFewAnswerMax" type="number" step="1" min="1" max="50" defaultValue={data.kinFewAnswerMax} /><small>답변이 이 수 이하인 질문을 「답할 자리」로 봅니다. 2로 두면 후보가 거의 안 나와 기본은 5입니다.</small></label>
      <label><span>키워드 보관 시간(시간)</span><input name="keywordCacheHours" type="number" step="1" min="1" max="720" defaultValue={data.keywordCacheHours} /><small>키워드 근거 창이 받아 둔 값을 이 시간 동안 다시 씁니다. 같은 검색어를 하루에 몇 번씩 다시 사지 않습니다.</small></label>
      <label><span>하루 조회 상한(건)</span><input name="keywordLookupsPerDay" type="number" step="1" min="1" max="1000" defaultValue={data.keywordLookupsPerDay} /><small>새로 조회하는 검색어 수만 셉니다. 보관해 둔 값을 다시 보는 것은 세지 않습니다.</small></label>
      <label><span>바꾸는 사유</span><input name="reason" placeholder="예) 현수막 중단하고 검색광고로 옮김" /><small>나중에 성과를 읽을 때 이 한 줄이 판단 근거가 됩니다.</small></label>
      <div className="assumption-actions">
        <Btn type="submit" disabled={busy}>{busy ? '저장 중…' : '기준값 저장'}</Btn>
        <Btn kind="secondary" onClick={() => void showHistory()}>변경 이력 보기</Btn>
        {message && <span role="status">{message}</span>}
      </div>
    </form>
    {history && (history.length === 0
      ? <Note title="변경 이력">아직 바꾼 기록이 없습니다.</Note>
      : <div className="table-scroll"><table>
          <thead><tr><th>바뀐 때</th><th>항목</th><th>이전</th><th>이후</th><th>사유</th></tr></thead>
          <tbody>{history.map((row, index) => <tr key={row.changed_at + row.field + String(index)}>
            <td>{new Date(row.changed_at).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })}</td>
            <td>{LIMIT_LABELS[row.field] ?? row.field}</td>
            <td>{row.before_value ?? '—'}</td>
            <td>{row.after_value}</td>
            <td>{row.reason ?? '—'}</td>
          </tr>)}</tbody>
        </table></div>)}
  </section>;
}

export function AnalysisAssumptionsEditor() {
  const { data, error, loading, reload } = useAnalysis<Assumptions>('analysisAssumptions');
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState('');
  if (!data) return loading ? <Skeleton/> : <Failed title="분석 가정을 읽지 못했습니다" cause={error} retry={reload}/>;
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
    } catch (err) { setMessage(`저장하지 못했습니다 — ${(err as Error).message}`); } finally { setBusy(false); }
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
