import { deliveryAppUrl } from './appUrls';
import { loadShopsProducts } from '@bussan/shared';
import { canOpenManagementPage, switchApplication, staffDisplayName } from '@bussan/shared';
import { useEffect, useState } from 'react';
import { loadSession, signOut } from '@bussan/shared';
import type { Session } from '@bussan/shared';
import Login from './components/Login';
import Dashboard from './pages/Dashboard';
import Inventory from './pages/Inventory';
import Products from './pages/Products';
import Ledger from './pages/Ledger';
import ExpenseList from './components/ExpenseList';
import Spares from './pages/Spares';
import FbaInboundHistory from './components/FbaInboundHistory';
import { disableDevicePush } from './push';
import { adminTaskNotice } from './taskNotice';
import KeptPages from './components/KeptPages';
import AppTabIcon from './components/AppTabIcon';
import { errorMessage } from './errorMessage';

type Page = 'dashboard' | 'inventory' | 'spares' | 'fba' | 'expenses' | 'products' | 'ledger';

const NAV: { key: Page; label: string }[] = [
  { key: 'dashboard', label: 'ダッシュボード' },
  { key: 'inventory', label: '在庫' },
  { key: 'expenses', label: '経費' },
  { key: 'products',  label: '商品リスト' },
  { key: 'ledger',    label: '古物台帳' },
];

const INVENTORY_NAV = [
  { key: 'inventory', label: '在庫' },
  { key: 'spares', label: '予備' },
  // FBA納品は予備の右のタブ（管理者だけ。2026-11-23 ユーザー指定）。
  { key: 'fba', label: 'FBA納品' },
] as const;

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  // 2026-12-25：メルカリShopsの商品ページ番号をログイン後に読み込み、読めたら画面を描き直す（↗を商品ページにするため）。
  const [, setShopsProductsVersion] = useState(0);
  useEffect(() => { if (!session) return; let live = true; void loadShopsProducts().then(ok => { if (live && ok) setShopsProductsVersion(v => v + 1); }); return () => { live = false; }; }, [session?.user.id]);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice] = useState(() => adminTaskNotice(globalThis.location?.search ?? ''));
  const [saleItemId, setSaleItemId] = useState(notice?.kind === 'sale' ? notice.itemId : null);
  const [page, setPage] = useState<Page>(() => saleItemId ? 'inventory' : 'dashboard');
  // スマホで右上の人のマークを押したときに開くメニュー（2026-12-02）
  const [accountOpen, setAccountOpen] = useState(false);
  // スマホ：在庫の商品数はサブのタブ（FBA納品）の右に出す（2026-12-02）
  const [stockCount, setStockCount] = useState('');
  function navigate(next: Page) {
    setSaleItemId(null);
    setAccountOpen(false);
    setPage(next);
  }
  const visiblePage: Page = session && canOpenManagementPage(session.staff, page) ? page : 'inventory';
  const inventoryPage = INVENTORY_NAV.some(({ key }) => key === visiblePage);
  const activeMainPage = inventoryPage ? 'inventory' : visiblePage;
  async function logout() {
    try { await disableDevicePush(); await signOut(); await refresh(); }
    catch { setError('通知の停止またはログアウトに失敗しました。再度お試しください。'); }
  }

  async function refresh() {
    try {
      setSession(await loadSession());
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
      setSession(null);
    } finally {
      setChecked(true);
    }
  }

  useEffect(() => { void refresh(); }, []);

  if (!checked) return <div className="empty">読み込み中…</div>;

  if (!session) {
    return (
      <>
        <Login />
        {error && <div className="login"><div className="error">{error}</div></div>}
      </>
    );
  }

  // 納品担当者は大元アプリを開けない（RLS でもデータは見えないが、入口でも止める）
  if (session.staff.role === 'deliverer') {
    return (
      <div className="login">
        <div className="error">
          このアプリは管理者・仕入担当者向けです。納品アプリをお使いください。
        </div>
        <button className="btn" onClick={() => switchApplication('delivery', deliveryAppUrl)}>納品アプリへ</button>
        <button className="btn" onClick={() => void signOut().then(refresh)}>ログアウト</button>
      </div>
    );
  }

  return (
    <div className="layout">
      <header className={`sidebar app-navigation-bar${accountOpen ? ' account-open' : ''}`}>
        <nav className="management-navigation" aria-label="管理アプリのメニュー">
          {NAV.filter(n => canOpenManagementPage(session.staff, n.key)).map((n) => (
            <button key={n.key} type="button" className="nav" aria-current={activeMainPage === n.key ? 'page' : undefined} data-active={activeMainPage === n.key} onClick={() => navigate(n.key)}>
              <AppTabIcon name={n.key} />{n.label}
            </button>
          ))}
        </nav>
        <div className="app-session-actions">
          <button type="button" className="btn ghost" onClick={() => switchApplication('delivery', deliveryAppUrl)}>納品アプリへ</button>
          {/* 2026-12-03 ユーザー指示：ログアウトの上に「更新」。押すとアプリを読み直して新しい情報（と新しい版）を出す。 */}
          <button type="button" className="btn ghost" onClick={() => window.location.reload()}>更新</button>
          <button type="button" className="btn ghost" onClick={() => void logout()}>ログアウト</button>
          <p className="who">{staffDisplayName(session.staff)}<span className="management-role">（{session.staff.role === 'admin' ? '管理者' : '仕入担当'}）</span></p>
        </div>
        <button type="button" className="mobile-account-button" aria-label="アカウント" aria-expanded={accountOpen} onClick={() => setAccountOpen(open => !open)}>
          <AppTabIcon name="account" className="" />
        </button>
      </header>
      {accountOpen && <button type="button" className="mobile-account-backdrop" aria-label="メニューを閉じる" onClick={() => setAccountOpen(false)} />}

      <main>
        {error && <p className="error" role="alert">{error}</p>}
        {inventoryPage && (
          <nav className="management-navigation management-inventory-navigation" aria-label="在庫の切り替え">
            {INVENTORY_NAV.filter(({ key }) => canOpenManagementPage(session.staff, key)).map(({ key, label }) => (
              <button key={key} type="button" className="nav" aria-current={visiblePage === key ? 'page' : undefined} onClick={() => navigate(key)}>
                {label}
              </button>
            ))}
            {visiblePage === 'inventory' && stockCount && <span className="stock-count mobile-only" aria-hidden="true">{stockCount}</span>}
          </nav>
        )}
        {/* 2026-12-02：一度開いたタブは3分間残し、戻ったらすぐ見せる（メルカリのような切り替え） */}
        <KeptPages active={visiblePage} keep={['dashboard', 'inventory', 'spares', 'fba', 'expenses', 'products', 'ledger']} pages={{
          dashboard: () => <Dashboard key={`${session.staff.id}:${session.staff.role}`} staff={session.staff} userId={session.user.id} />,
          inventory: () => <Inventory me={session.staff} saleItemId={session.staff.role === 'admin' ? saleItemId : null} onCountChange={setStockCount} />,
          spares: () => <Spares me={session.staff} />,
          ...(session.staff.role === 'admin' ? {
            fba: () => <FbaInboundHistory />,
            expenses: () => <ExpenseList revision={0} />,
          } : {}),
          products: () => <Products key={session.staff.id} me={session.staff} />,
          ledger: () => <Ledger />,
        }} />
      </main>
    </div>
  );
}
