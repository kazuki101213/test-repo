import { isPlainObject, readDeviceCache, staffDisplayName, writeDeviceCache, yen, type Staff } from '@bussan/shared';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { fetchDashboardPurchaseForecast, fetchDashboardPurchaserSummary, fetchDashboardSellThrough, fetchMonthly, fetchStockSummary, fetchWorkload, workloadMetrics } from '../api';
import type { DashboardMonth, DashboardPurchaserSummary, DashboardScope, DashboardSellThrough, DashboardStock, DelivererWorkload, WorkloadMetric } from '../api';
import DailySalesChart from '../components/DailySalesChart';
import { japanMonth } from '../sales';
import MonthlyDetail, { type MonthlyMetric } from '../components/MonthlyDetail';
import WorkloadDetail from '../components/WorkloadDetail';
import InvoiceTasks from '../components/InvoiceTasks';
import MalfunctionTasks from '../components/MalfunctionTasks';
import SpareShippingTasks from '../components/SpareShippingTasks';
import ExtensionInstalls from '../components/ExtensionInstalls';
import BidDaysOffCard from '../components/BidDaysOffCard';
import PushSettings from '../components/PushSettings';
import AmazonPayoutCard from '../components/AmazonPayoutCard';
import { errorMessage } from '../errorMessage';
// 2026-11-27：DBが混んで8秒で打ち切られた（57014）読み込みだけ、少し待って1回だけ読み直す
function isTimeout(cause: unknown): boolean {
  const value = cause as { code?: unknown; message?: unknown } | null;
  return Boolean(value && (value.code === '57014' || (typeof value.message === 'string' && value.message.includes('statement timeout'))));
}
async function retryOnTimeout<T>(load: () => Promise<T>): Promise<T> {
  try { return await load(); }
  catch (cause) {
    if (!isTimeout(cause)) throw cause;
    await new Promise(resolve => window.setTimeout(resolve, 2000));
    return load();
  }
}


const hiddenWorkloadNames = new Set(['長部一輝', '和田知佳', '神谷愛', '株式会社グレイス', '石川秀樹']);
const monthlyMetrics = ['仕入数', '仕入金額', '販売数', '売上', '振込金額', '粗利益', '経費', '純利益', '平均利益単価'] as const;
const scopes = ['all', 'mine'] as const;

function MetricPair({ children }: { children: (scope: DashboardScope) => ReactNode }) {
  return <span className="dashboard-metric-pair">
    {children('all')}<span className="dashboard-metric-divider"> / </span>{children('mine')}
  </span>;
}

function MoneyPair({ firstLabel, firstAmount, forecast }: { firstLabel: string; firstAmount?: number; forecast?: number }) {
  const amount = yen(firstAmount);
  const profit = yen(forecast);
  const profitClass = (forecast ?? 0) < 0 ? 'neg' : 'pos';
  return <>
    <div className="dashboard-money-wide">
      <div className="kpi-label">{firstLabel} / 見込利益</div>
      <div className="kpi-value dashboard-money-pair">
        <span>{amount}</span>
        <span className="dashboard-metric-divider">/</span>
        <span className={profitClass}>{profit}</span>
      </div>
    </div>
    <dl className="dashboard-money-stacked">
      <div><dt>{firstLabel}</dt><dd>{amount}</dd></div>
      <div><dt>見込利益</dt><dd className={profitClass}>{profit}</dd></div>
    </dl>
  </>;
}

// 利益率・はけ率の表示（分母が0や未取得なら —）。
function rate(part?: number | null, whole?: number | null) {
  return whole ? `${Math.round(((part ?? 0) / whole) * 100)}%` : '—';
}

function formatMonthlyMetric(metric: MonthlyMetric, month?: DashboardMonth) {
  if (metric === '平均利益単価') return month?.販売数 ? yen(Math.round(month.粗利益 / month.販売数)) : '—';
  if (metric === '仕入数' || metric === '販売数') return month?.[metric] ?? 0;
  return yen(month?.[metric]);
}

export default function Dashboard({ staff, userId }: { staff: Staff; userId: string }) {
  const isAdmin = staff.role === 'admin';
  const thisMonth = japanMonth();
  const [expenseRevision, setExpenseRevision] = useState(0);
  const freshRevision = useRef(0);
  // 2026-12-02：前回の数字を端末に残し、開いた直後はそれをすぐ見せる（裏で最新に読み直して置き換える）。
  // 利用者・権限・月ごとに分ける。形が違う値は使わない（Codex検証の指摘）。
  type DashboardCache = {
    stock?: DashboardStock | null; months?: DashboardMonth[]; mine?: DashboardPurchaserSummary | null;
    purchaseForecast?: Record<DashboardScope, number> | null; sellThrough?: DashboardSellThrough | null; workload?: DelivererWorkload[];
  };
  const cacheKey = `dashboard:${staff.id}:${staff.role}:${thisMonth}`;
  const [cached] = useState(() => readDeviceCache<DashboardCache>(staff.id, cacheKey, (value): value is DashboardCache =>
    isPlainObject(value)
    && (value.months === undefined || Array.isArray(value.months))
    && (value.workload === undefined || Array.isArray(value.workload))
    && (value.stock == null || isPlainObject(value.stock))
    && (value.mine == null || (isPlainObject(value.mine) && Array.isArray(value.mine.months) && Array.isArray(value.mine.workload)))
    && (value.purchaseForecast == null || isPlainObject(value.purchaseForecast))
    && (value.sellThrough == null || (isPlainObject(value.sellThrough) && isPlainObject(value.sellThrough.all) && isPlainObject(value.sellThrough.mine)))));
  const [refreshing, setRefreshing] = useState(true);
  const [stock, setStock] = useState<DashboardStock | null>(cached?.stock ?? null);
  const [months, setMonths] = useState<DashboardMonth[]>(cached?.months ?? []);
  const [mine, setMine] = useState<DashboardPurchaserSummary | null>(cached?.mine ?? null);
  const [purchaseForecast, setPurchaseForecast] = useState<Record<DashboardScope, number> | null>(cached?.purchaseForecast ?? null);
  const [sellThrough, setSellThrough] = useState<DashboardSellThrough | null>(cached?.sellThrough ?? null);
  const [workload, setWorkload] = useState<DelivererWorkload[]>(cached?.workload ?? []);
  const latest = useRef<{ key: string; value: DashboardCache }>({ key: cacheKey, value: cached ?? {} });
  const remember = (key: string, part: DashboardCache) => {
    if (latest.current.key !== key) latest.current = { key, value: {} };
    latest.current.value = { ...latest.current.value, ...part };
    writeDeviceCache(staff.id, key, latest.current.value);
  };
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ month: string; metric: MonthlyMetric; scope: DashboardScope } | null>(null);
  const [workloadDetail, setWorkloadDetail] = useState<{ delivererId: string; name: string; metric: WorkloadMetric; scope: DashboardScope } | null>(null);

  useEffect(() => {
    let active = true;
    const key = cacheKey;
    setError(null);
    setRefreshing(true);
    // 経費を承認した直後の1回だけ、DBに残した残した結果を使わずに計算し直す（Codex検証の指摘）。
    const fresh = expenseRevision > freshRevision.current;
    freshRevision.current = expenseRevision;
    // 読み直しの間は前の数字を出したままにする（消して「—」にしない）。
    void fetchDashboardSellThrough(fresh)
      .then(value => { if (active) { setSellThrough(value); remember(key, { sellThrough: value }); } })
      .catch(() => { if (active) setSellThrough(null); });
    void retryOnTimeout(() => fetchDashboardPurchaseForecast(thisMonth, fresh))
      .then(value => { if (active) { setPurchaseForecast(value); remember(key, { purchaseForecast: value }); } })
      .catch((e) => { if (active) setError(errorMessage(e)); });
    Promise.all([retryOnTimeout(() => fetchStockSummary(fresh)), retryOnTimeout(() => fetchMonthly(fresh)), retryOnTimeout(() => fetchWorkload(fresh)), retryOnTimeout(() => fetchDashboardPurchaserSummary(fresh))])
      .then(([s, m, w, purchaser]) => {
        if (active) {
          setStock(s);
          setMonths(m);
          setWorkload(w);
          setMine(purchaser);
          remember(key, { stock: s, months: m, workload: w, mine: purchaser });
        }
      })
      .catch((e) => { if (active) setError(cached ? `最新の数字を読み込めませんでした（表示は前回の数字です）。${errorMessage(e)}` : errorMessage(e)); })
      .finally(() => { if (active) setRefreshing(false); });
    return () => { active = false; };
  }, [expenseRevision, staff.id, thisMonth, cacheKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const mineByMonth = new Map(mine?.months.map(row => [row.month, row]));
  const mineByDeliverer = new Map(mine?.workload.map(row => [row.deliverer_id, row]));
  const visibleMonths = months.filter(row => row.month?.slice(0, 7) <= thisMonth);
  const visibleWorkload = workload.filter(row => !hiddenWorkloadNames.has(row.deliverer_name));
  const scopeNames = { all: '全体', mine: staffDisplayName(staff) };
  const comparisonLabel = `${scopeNames.all} / ${scopeNames.mine}`;
  const summaries = scopes.map(scope => ({
    scope,
    name: scopeNames[scope],
    month: (scope === 'all' ? months : mine?.months)?.find(row => row.month?.startsWith(thisMonth)),
    stock: scope === 'all' ? stock : mine?.stock,
  }));

  return (
    <div className="dashboard-workspace">
      <section className={`dashboard-content${isAdmin ? ' management-dashboard' : ''}`} aria-label="ダッシュボード">
        {error && <div className="error" role="alert">{error}</div>}
        {!error && refreshing && cached && <p className="muted dashboard-refreshing" role="status">前回の数字を表示中・更新しています…</p>}

        <div className={`grid kpi dashboard-kpis${isAdmin ? ' management-kpis' : ''}`}>
          {isAdmin && <InvoiceTasks staff={staff} onApproved={() => setExpenseRevision(n => n + 1)} />}
          <div className="card sales-summary-card">
            <h3>今月販売</h3>
            <div className="dashboard-comparison">
              {summaries.map(({ scope, name, month, stock: inventory }) => <div className="dashboard-comparison-panel" key={scope}>
                <h4>{name}</h4>
                <div className="kpi-label">売上</div>
                <div className="kpi-value dashboard-sales-line">
                  <span>{yen(month?.売上)}</span>
                  <span className="dashboard-metric-divider dashboard-sub">/</span>
                  <span className="dashboard-sub">{month?.販売数 ?? 0}点</span>
                </div>
                <div className="kpi-label">粗利益</div>
                <div className={`kpi-value dashboard-sales-line ${(month?.粗利益 ?? 0) >= 0 ? 'pos' : 'neg'}`}>
                  <span>{yen(month?.粗利益)}</span>
                  <span className="dashboard-metric-divider dashboard-sub">/</span>
                  <span className="dashboard-sub">{rate(month?.粗利益, month?.売上)}</span>
                </div>
                <div className="kpi-label">純利益</div>
                <div className={`kpi-value dashboard-sales-line ${(month?.純利益 ?? 0) >= 0 ? 'pos' : 'neg'}`}>
                  <span>{yen(month?.純利益)}</span>
                  <span className="dashboard-metric-divider dashboard-sub">/</span>
                  <span className="dashboard-sub">{rate(month?.純利益, month?.売上)}</span>
                </div>
                <div className="kpi-label">保有在庫</div>
                <div className="kpi-value dashboard-sales-line" title="はけ率：31〜60日前に仕入れた商品のうち、仕入れから30日以内に売れた割合">
                  <span>{inventory?.現在庫数 ?? 0}点</span>
                  <span className="dashboard-metric-divider dashboard-sub">/</span>
                  <span className="dashboard-sub">{rate(sellThrough?.[scope].sold, sellThrough?.[scope].items)}</span>
                </div>
              </div>)}
            </div>
          </div>
          {isAdmin && <AmazonPayoutCard cacheUser={staff.id} />}
          <div className="card purchase-summary-card">
            <h3>今月仕入</h3>
            <div className="dashboard-comparison">
              {summaries.map(({ scope, name, month }) => <div className="dashboard-comparison-panel" key={scope}>
                <h4>{name}</h4>
                <MoneyPair firstLabel="仕入金額" firstAmount={month?.仕入金額} forecast={purchaseForecast?.[scope]} />
                <span className="dashboard-kpi-count">{month?.仕入数 ?? 0} 点</span>
              </div>)}
            </div>
          </div>
          <div className="card stock-summary-card">
            <h3>在庫見込</h3>
            <div className="dashboard-comparison">
              {summaries.map(({ scope, name, stock: inventory }) => <div className="dashboard-comparison-panel" key={scope}>
                <h4>{name}</h4>
                <MoneyPair firstLabel="見込売上" firstAmount={inventory?.売上見込み合計} forecast={inventory?.見込み利益合計} />
              </div>)}
            </div>
          </div>
        </div>

        {staff.role === 'purchaser' && <section className="card" style={{ marginTop: 16 }} aria-label="動作不良の報告">
          <h3>動作不良の報告</h3>
          <p className="muted">納品担当者から届いた報告です。返信は納品アプリの商品詳細のコメント欄に表示されます。</p>
          <ul className="invoice-task-rows"><MalfunctionTasks staff={staff} /><SpareShippingTasks staff={staff} management /></ul>
        </section>}

        {isAdmin && <BidDaysOffCard />}

        <div className="dashboard-charts">
          <DailySalesChart key={staff.id} purchaserName={scopeNames.mine} cacheUser={staff.id} />
          <div className="card workload-card">
            <h3>納品担当者の稼働</h3>
            <p className="dashboard-scope-legend">{comparisonLabel}</p>
            {visibleWorkload.length === 0 && <p className="empty">データがありません。</p>}
            <div className="scroll workload-table" tabIndex={0} role="region" aria-label="納品担当者別の在庫"><table>
              <thead>
                <tr>
                  <th scope="col">納品担当者</th>
                  {workloadMetrics.map(metric => <th scope="col" className="num" key={metric.key}>{metric.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {visibleWorkload.map(row => (
                  <tr key={row.deliverer_id}>
                    <th scope="row">{staffDisplayName(row.deliverer_name)}</th>
                    {workloadMetrics.map(metric => <td className={`num${metric.key === 'on_hand' || metric.key === 'listed_on_hand' ? ' workload-emphasis' : ''}`} key={metric.key}>
                      <MetricPair>{scope => {
                        const count = scope === 'all' ? row[metric.key] : mineByDeliverer.get(row.deliverer_id)?.[metric.key] ?? 0;
                        const name = staffDisplayName(row.deliverer_name);
                        return count > 0 ? <button className="metric-link"
                          aria-label={`${name} ${metric.label} ${scopeNames[scope]} ${count}点の詳細`}
                          onClick={() => setWorkloadDetail({ delivererId: row.deliverer_id, name, metric, scope })}>{count}</button> : '0';
                      }}</MetricPair>
                    </td>)}
                  </tr>
                ))}
              </tbody>
              {visibleWorkload.length > 0 && <tfoot><tr><th scope="row">合計</th>
                {workloadMetrics.map(metric => <td className="num" key={metric.key}>
                  <MetricPair>{scope => visibleWorkload.reduce((sum, row) => sum +
                    (scope === 'all' ? row[metric.key] : mineByDeliverer.get(row.deliverer_id)?.[metric.key] ?? 0), 0)}</MetricPair>
                </td>)}
              </tr></tfoot>}
            </table></div>
          </div>
        </div>

        {isAdmin && <ExtensionInstalls />}

        <div className="card monthly-trend-card" style={{ marginTop: 16 }}>
          <h3>月次推移</h3>
          <p className="dashboard-scope-legend">{comparisonLabel}</p>
          <div className="scroll" style={{ maxHeight: 'calc(40 * var(--app-vh,1vh))', border: 0 }}>
            <table>
              <thead><tr><th scope="col">月</th>{monthlyMetrics.map(metric =>
                <th key={metric} scope="col" className="num" title={metric === '平均利益単価' ? '粗利益 ÷ 販売商品数（同じ通番号は1商品）' : undefined}>{metric}</th>)}</tr></thead>
              <tbody>
                {visibleMonths.map(row => {
                  const monthLabel = row.month.slice(0, 7);
                  return <tr key={row.month}>
                    <th scope="row">{monthLabel}</th>
                    {monthlyMetrics.map(metric => <td className="num" key={metric}>
                      <MetricPair>{scope => {
                        const month = scope === 'all' ? row : mineByMonth.get(row.month);
                        const color = metric === '純利益' ? ((month?.純利益 ?? 0) >= 0 ? 'var(--ok)' : 'var(--danger)') : undefined;
                        return <button className="metric-link" style={{ color }} aria-label={`${monthLabel} ${metric} ${scopeNames[scope]}の内訳`}
                          onClick={() => setDetail({ month: monthLabel, metric, scope })}>{formatMonthlyMetric(metric, month)}</button>;
                      }}</MetricPair>
                    </td>)}
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>
      <div className="dashboard-notification-settings"><PushSettings key={userId} userId={userId} /></div>
      {detail && <MonthlyDetail {...detail} scopeLabel={scopeNames[detail.scope]} onClose={() => setDetail(null)} />}
      {workloadDetail && <WorkloadDetail {...workloadDetail} scopeLabel={scopeNames[workloadDetail.scope]} onClose={() => setWorkloadDetail(null)} />}
    </div>
  );
}
