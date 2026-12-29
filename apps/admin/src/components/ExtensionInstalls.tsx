// 2026-12-12 ユーザー指示：拡張機能「Amazon 商品リスト登録」が、どのPCで・どの版で動いているかを一覧にする。
// 各PCの拡張機能が起動時・版が変わったとき・1時間ごとに知らせてくる（Edge関数 extension-report）。
// 新しいPCに入れれば自動で行が増える。いちばん新しい版より古いPCは赤字で出す。
// 「いちばん新しい版」は、管理アプリのログインが確かめられた知らせの版（verified_version）だけで決める
// （知らせはログインなしでも送れるので、偽の高い版で正しいPCが古く見えないように。Codex指摘）。
import { useEffect, useState } from 'react';
import { getSupabase, pollWhileInUse, staffDisplayName } from '@bussan/shared';

type Install = {
  install_id: string; version: string; update_result: string | null; update_files: string | null; platform: string | null;
  staff_id: string | null; verified_version: string | null; verified_at: string | null; label: string | null; first_seen_at: string; last_seen_at: string; version_since: string;
  staff: { code: string | null; name: string } | null;
};

const parts = (v: string) => v.split('.').map(Number);
export function compareVersion(a: string, b: string) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d; }
  return 0;
}
const ago = (iso: string) => {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return min < 60 ? `${min}分前` : min < 48 * 60 ? `${Math.round(min / 60)}時間前` : `${Math.round(min / 1440)}日前`;
};
const OFFLINE_MS = 2 * 60 * 60 * 1000;

export default function ExtensionInstalls() {
  const [rows, setRows] = useState<Install[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  async function load() {
    const { data, error } = await getSupabase().from('extension_installs')
      .select('install_id,version,update_result,update_files,platform,staff_id,verified_version,verified_at,label,first_seen_at,last_seen_at,version_since,staff:staff_id(code,name)')
      .order('last_seen_at', { ascending: false });
    if (error) { setError(error.message); return; }
    setRows((data ?? []) as unknown as Install[]);
  }
  // 各PCの知らせは1時間ごとなので、5分ごとで足りる（2026-12-29 までは画面が裏でも1分ごとに読んでいた）。
  useEffect(() => { void load(); return pollWhileInUse(() => void load(), 300000); }, []);
  async function saveLabel(id: string) {
    const { error } = await getSupabase().rpc('set_extension_install_label', { p_install_id: id, p_label: label });
    if (error) { setError(error.message); return; }
    setEditing(null); void load();
  }
  if (error) return <div className="card"><h3>拡張機能の版（PCごと）</h3><div className="error">読み込めませんでした: {error}</div></div>;
  if (!rows) return null;
  const latest = rows.reduce<string | null>((max, row) => row.verified_version && (!max || compareVersion(row.verified_version, max) > 0) ? row.verified_version : max, null);
  return <div className="card extension-installs-card" style={{ marginTop: 16 }}>
    <h3>拡張機能の版（PCごと・Amazon 商品リスト登録）</h3>
    {latest && <p className="sub">いちばん新しい版：{latest}（ログインが確かめられた知らせのうち、いちばん新しい版）</p>}
    {!rows.length ? <p className="sub">まだどのPCからも知らせが届いていません（0.1.89 以降の拡張機能が知らせます）。</p> :
    <div className="scroll"><table>
      <thead><tr><th>PC</th><th>使っている人</th><th>版</th><th>状態</th><th>最後の知らせ</th></tr></thead>
      <tbody>{rows.map(row => {
        const offline = Date.now() - new Date(row.last_seen_at).getTime() > OFFLINE_MS;
        const old = latest && compareVersion(row.version, latest) < 0;
        const waiting = row.update_result === 'waiting-files' || row.update_result === 'waiting';
        const state = old ? (offline ? '古い版（2時間以上知らせなし。PCかChromeが止まっている見込み）' : waiting ? `切り替え待ち（${row.update_files || 'ファイルの到着待ち'}）` : '古い版のまま') : '最新';
        return <tr key={row.install_id}>
          <td>{editing === row.install_id
            ? <><input value={label} maxLength={40} onChange={e => setLabel(e.target.value)} style={{ width: 120 }} /> <button type="button" className="btn" onClick={() => void saveLabel(row.install_id)}>保存</button></>
            : <button type="button" className="btn" title="PCの名前を付ける" onClick={() => { setEditing(row.install_id); setLabel(row.label ?? ''); }}>{row.label || `名前なし（${row.platform || '不明'}・${row.install_id.slice(0, 4)}）`}</button>}</td>
          <td>{row.staff ? <>{staffDisplayName({ name: row.staff.name, code: row.staff.code ?? undefined })}{row.verified_at && <div className="sub">最後にログインを確認：{ago(row.verified_at)}</div>}</> : '不明（そのPCで管理アプリを開くと分かります）'}</td>
          <td>{row.version}<div className="sub">{ago(row.version_since)}から</div></td>
          <td style={{ color: old ? '#c62828' : undefined, fontWeight: old ? 600 : undefined }}>{state}</td>
          <td>{ago(row.last_seen_at)}</td>
        </tr>;
      })}</tbody>
    </table></div>}
  </div>;
}
