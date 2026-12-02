import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { isPlainObject, readDeviceCache, writeDeviceCache, yen } from '@bussan/shared';
import { fetchDashboardDailySalesByNotice, type DashboardScope, type DailySalesSummary } from '../api';
import { dailySalesRange } from '../sales';
import DateInput from './DateInput';

// 縦軸は 1・2・5 の切りのいい間隔（例：5万・10万・15万・20万）。
function niceAxis(max: number, min: number) {
  const range = Math.max(1, max - Math.min(0, min));
  const raw = range / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map(m => m * power).find(v => v >= raw) ?? 10 * power;
  return { step, top: Math.max(step, Math.ceil(max / step) * step), bottom: Math.min(0, Math.floor(min / step) * step) };
}

function DailySalesSeries({ label, summary, axis, period }: { label: string; summary: DailySalesSummary; axis: { step: number; top: number; bottom: number }; period: string }) {
  const { days, conflicts } = summary;
  const [selected, setSelected] = useState<number | null>(null);
  const active = selected === null ? null : days[selected];
  const total = days.reduce((sum, day) => sum + day.amount, 0);
  const count = days.reduce((sum, day) => sum + day.count, 0);
  const profit = days.reduce((sum, day) => sum + (day.profit ?? 0), 0);
  const missing = days.reduce((sum, day) => sum + (day.missing ?? 0), 0);
  // 売上（折れ線）と利益（棒）を同じ縦軸で表示する。利益は0円の線より上が黒字、下が赤字。
  const span = Math.max(1, axis.top - axis.bottom);
  const y = (value: number) => 20 + (axis.top - value) / span * 147;
  const zeroY = y(0);
  const ticks: number[] = [];
  for (let v = axis.bottom; v <= axis.top; v += axis.step) ticks.push(v);
  const barWidth = Math.max(4, Math.min(18, 215 / Math.max(1, days.length) * 0.6));
  const x = (i: number) => days.length === 1 ? 202 : 95 + i * 215 / Math.max(1, days.length - 1);
  const dateIndices = new Set([0, Math.round((days.length - 1) / 2), days.length - 1]);
  const pick = (i: number) => ({
    onMouseEnter: () => setSelected(i), onFocus: () => setSelected(i), onClick: () => setSelected(i),
    onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(i); } },
  });

  return <div className="dashboard-comparison-panel">
    <h4>{label}</h4>
    <div className="sales-summary"><strong>{yen(total)}／{count}点</strong></div>
    <div className="sales-summary"><span>{yen(profit)}{total > 0 && `／${(profit / total * 100).toFixed(1)}%`}</span></div>
    {missing > 0 && <p className="sub">売値がまだ分からない商品が{missing}件あります（0円で表示）。</p>}
    {conflicts.length > 0 && <details className="error">
      <summary>販売記録の不一致 {conflicts.length}件（集計対象外）</summary>{conflicts.join('、')}
    </details>}
    <svg viewBox="0 0 336 205" className="sales-chart" role="group"
      aria-label={`${label} ${period}の日別売上（折れ線）と利益（棒）。各日を選択すると金額を表示します。`}>
      {ticks.map(v => <g key={v}>
        <line x1={95} x2={310} y1={y(v)} y2={y(v)} className="chart-grid" />
        <text x={90} y={y(v) + 5} textAnchor="end">{yen(v)}</text>
      </g>)}
      {days.map((day, i) => {
        const value = day.profit ?? 0;
        return <rect key={day.date} x={x(i) - barWidth / 2} y={Math.min(y(value), zeroY)} width={barWidth}
          height={Math.max(value === 0 ? 0 : 1, Math.abs(y(value) - zeroY))}
          fill={value < 0 ? 'var(--danger)' : 'var(--ok)'} opacity={selected === null || selected === i ? 1 : 0.55} />;
      })}
      <polyline points={days.map((day, i) => `${x(i)},${y(day.amount)}`).join(' ')} fill="none" stroke="var(--accent)" strokeWidth={3} />
      {days.map((day, i) => <g key={day.date}>
        {dateIndices.has(i) && <text x={x(i)} y={194} textAnchor="middle">{Number(day.date.slice(5, 7))}/{Number(day.date.slice(8, 10))}</text>}
        <circle cx={x(i)} cy={y(day.amount)} r={selected === i ? 7 : 4} fill="var(--accent)" />
        <rect x={x(i) - 14} y={15} width={28} height={160} className="chart-hit" tabIndex={0} role="button"
          aria-label={`${day.date} 売上 ${yen(day.amount)} ${day.count}点 利益 ${yen(day.profit ?? 0)}`} {...pick(i)}>
          <title>{day.date}：{yen(day.amount)}／{day.count}点、{yen(day.profit ?? 0)}</title>
        </rect>
      </g>)}
    </svg>
    <p className="sales-day" aria-live="polite">{active && <>{active.date}<br />{yen(active.amount)}／{active.count}点<br />{yen(active.profit ?? 0)}{active.amount > 0 && `／${((active.profit ?? 0) / active.amount * 100).toFixed(1)}%`}</>}</p>
  </div>;
}

export default function DailySalesChart({ purchaserName, cacheUser }: { purchaserName: string; cacheUser?: string }) {
  const [today, setToday] = useState(() => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10));
  // 2026-12-02：前回の直近7日間のグラフを端末に残し、開いた直後はそれをすぐ見せる（裏で最新に読み直す）。
  // 残すのは「直近7日間」の表示だけ（期間を選んだ表示は残さない）。形が違う値は使わない。
  type Snapshot = { key: string; value: Record<DashboardScope, DailySalesSummary> };
  const [snapshot, setSnapshot] = useState<Snapshot | null>(() => readDeviceCache<Snapshot>(cacheUser, 'daily-sales-7d', (v): v is Snapshot =>
    isPlainObject(v) && typeof v.key === 'string' && isPlainObject(v.value)
    && isPlainObject(v.value.all) && Array.isArray(v.value.all.days) && isPlainObject(v.value.mine) && Array.isArray(v.value.mine.days)));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const from = range?.from ?? new Date(Date.parse(today + 'T00:00:00Z') - 6 * 86400000).toISOString().slice(0, 10);
  const to = range?.to ?? today;
  useEffect(() => {
    const refreshDate = () => setToday(new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10));
    const timer = window.setInterval(refreshDate, 60000);
    return () => window.clearInterval(timer);
  }, []);
  const key = from + ':' + to;
  const rangeError = useMemo(() => {
    try { dailySalesRange([], from, to); return ''; }
    catch (e) { return e instanceof Error ? e.message : String(e); }
  }, [from, to]);
  useEffect(() => {
    if (rangeError) return;
    let active = true;
    setLoading(true);
    setError('');
    const timer = setTimeout(() => {
      // データベースが混んでいて時間切れになったときは、少し待って2回まで読み直す。
      const load = (retry: number): Promise<Record<DashboardScope, DailySalesSummary>> =>
        fetchDashboardDailySalesByNotice(from, to).catch(e => {
          const message = e instanceof Error ? e.message : String(e);
          if (!active || retry <= 0 || !/statement timeout/.test(message)) throw e;
          return new Promise(resolve => setTimeout(resolve, 1500)).then(() => load(retry - 1));
        });
      void load(2)
        .then(value => { if (active) { setSnapshot({ key, value }); if (!range) writeDeviceCache(cacheUser, 'daily-sales-7d', { key, value }); } })
        .catch(e => { if (active) setError(e instanceof Error ? e.message : String(e)); })
        .finally(() => { if (active) setLoading(false); });
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [from, to, key, rangeError]); // eslint-disable-line react-hooks/exhaustive-deps -- range と cacheUser は保存するかどうかの判断だけに使う
  const summary = snapshot?.key === key ? snapshot.value : null;
  const values = summary ? [summary.all, summary.mine].flatMap(series => series.days.flatMap(day => [day.amount, day.profit ?? 0])) : [];
  const axis = niceAxis(Math.max(1, ...values), Math.min(0, ...values));
  const period = `${from} 〜 ${to}`;

  return <section className="card daily-sales" aria-label="日別売上">
    <div className="toolbar">
      <h3>{range ? '日別売上' : '日別売上（直近7日間）'}</h3>
    </div>
    <div className="toolbar daily-sales-range">
      <label className="field"><span>開始日</span><DateInput value={from} max={to || undefined} onChange={e => setRange({ from: e.target.value, to })} /></label>
      <label className="field"><span>終了日</span><DateInput value={to} min={from || undefined} onChange={e => setRange({ from, to: e.target.value })} /></label>
      <button className="btn" onClick={() => setRange(null)}>直近7日間</button>
    </div>
    {/* 前回の表示を出している間は、更新中・更新失敗をグラフの上に小さく出す（2026-12-02） */}
    {!rangeError && summary && (error
      ? <div className="error" role="alert">最新の売上を読み込めませんでした（表示は前回の数字です）。{error}</div>
      : loading && <p className="muted" role="status">前回の表示を出しています・更新しています…</p>)}
    {rangeError || (error && !summary) ? <div className="error" role="alert">{rangeError || error}</div> :
      !summary ? <p role="status">{loading ? '売上を読み込み中…' : '売上がありません。'}</p> : <>
        <p className="sub">{period}</p>
        <div className="dashboard-comparison" key={key}>
          <DailySalesSeries label="全体" summary={summary.all} axis={axis} period={period} />
          <DailySalesSeries label={purchaserName} summary={summary.mine} axis={axis} period={period} />
        </div>
      </>}
  </section>;
}
