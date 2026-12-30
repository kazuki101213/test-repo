import { applicationModeKey, canOpenManagement, canUseBidCalculator, isAppOwner, opensManagementByDefault, switchApplication, staffDisplayName } from '@bussan/shared';
import { loadShopsProducts } from '@bussan/shared';
import { lazy, Suspense, useEffect, useState } from 'react';
import { getSupabase, loadSession, signOut } from '@bussan/shared';
import type { Session } from '@bussan/shared';
import Login from './components/Login';
import TaskList from './pages/TaskList';
import Invoices from './pages/Invoices';
import { findInvoice } from './invoices';
import { hasVisibleOutsourcedAccount } from './outsourced';
import Spares from './pages/Spares';
import PushSettings from './components/PushSettings';
import LineSettings from './components/LineSettings';
import { disableDevicePush } from './push';
import { useCompactBidViewport } from './hooks/useCompactBidViewport';
import KeptPages from './components/KeptPages';
import AppTabIcon from './components/AppTabIcon';

const BidTools = lazy(() => import('./pages/BidTools'));
const FbaDelivery = lazy(() => import('./pages/FbaDelivery'));
const OutsourcedSettlement = lazy(() => import('./pages/OutsourcedSettlement'));
type Tab = 'tasks' | 'fba' | 'spares' | 'invoices' | 'bid-calculator' | 'notifications';
// 入札計算ツールの中のタブ。#の後ろの名前で直接開ける（作業日はLINEなどから開く）。
type BidSub = 'calculator' | 'work-days';
const hashBidSub = (): BidSub | null => window.location.hash === '#bid-calculator' ? 'calculator' : window.location.hash === '#bid-work-days' ? 'work-days' : null;
type ApprovedInvoiceTarget = { id: string; month: string };

function approvedInvoiceTarget(): ApprovedInvoiceTarget | null {
  const query = new URLSearchParams(window.location.search);
  const id = query.get('invoiceId');
  const month = query.get('invoiceMonth');
  return id && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) &&
    month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? { id, month } : null;
}

function ApprovedInvoiceLink({ target, staff, onNavigationChange }: {
  target: ApprovedInvoiceTarget; staff: Session['staff']; onNavigationChange: (state: 'busy' | 'dirty' | null) => void;
}) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'denied' | 'error'>('loading');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setStatus('loading');
    void findInvoice(staff.id, target.month).then(invoice => {
      if (active) setStatus(invoice?.id === target.id && !!invoice.approved_at ? 'ready' : 'denied');
    }).catch(() => { if (active) setStatus('error'); });
    return () => { active = false; };
  }, [staff.id, target.id, target.month, revision]);
  if (status === 'loading') return <p role="status">承認済みの請求書を確認しています…</p>;
  if (status === 'error') return <p className="error" role="alert">請求書を確認できませんでした。 <button className="btn" onClick={() => setRevision(value => value + 1)}>再読み込み</button></p>;
  if (status === 'denied') return <p className="error" role="alert">この請求書を確認できません。通知を受け取った納品担当者のアカウントでログインしてください。</p>;
  return <Invoices staff={staff} onNavigationChange={onNavigationChange} initialMonth={target.month} />;
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  // 2026-12-25：メルカリShopsの商品ページ番号をログイン後に読み込み、読めたら画面を描き直す（↗を商品ページにするため）。
  const [, setShopsProductsVersion] = useState(0);
  useEffect(() => { if (!session) return; let live = true; void loadShopsProducts().then(ok => { if (live && ok) setShopsProductsVersion(v => v + 1); }); return () => { live = false; }; }, [session?.user.id]);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fbaSelectedIds,setFbaSelectedIds] = useState<string[]>([]);
  const [createFbaDrafts,setCreateFbaDrafts] = useState(false);
  const [invoiceTarget, setInvoiceTarget] = useState(approvedInvoiceTarget);
  const [tab, setTab] = useState<Tab>(() => invoiceTarget ? 'invoices' : hashBidSub() ? 'bid-calculator' : 'tasks');
  // 2026-12-29 ユーザー指示：下のメニューは増やさず、入札計算ツールの中のタブに「作業日」を入れる。
  const [bidSubTab, setBidSubTab] = useState<BidSub>(() => hashBidSub() ?? 'calculator');
  const [invoiceNavigation, setInvoiceNavigation] = useState<'busy' | 'dirty' | null>(null);
  // 2026-12-07 ユーザー指示：請求書・領収書の中にサブタブ（今までの請求書・領収書／委託業務報酬）。委託業務報酬は管理者だけ。
  const [invoiceSub, setInvoiceSub] = useState<'documents' | 'outsourced'>('documents');
  // 2026-12-07 ユーザー指示：長部（AA）はすべて、ほかの人は自分が「見られる人」になっている外注アカウントがあるときだけ出す。
  const [outsourcedVisible, setOutsourcedVisible] = useState(false);
  // 2026-12-30 ユーザー指示：管理者のログインでは、担当者だけに出していた「作業日」も見られるようにする（見るだけ）。入札の担当者がいないアプリでは出さない。
  const [adminWorkDays, setAdminWorkDays] = useState(false);
  // スマホ：右上の人のマークのメニューと、在庫の「検索・絞り込み」（2026-12-02）
  const [accountOpen, setAccountOpen] = useState(false);
  const [stockFiltersOpen, setStockFiltersOpen] = useState(false);
  const [stockFiltersActive, setStockFiltersActive] = useState(false);
  const [stockCount, setStockCount] = useState('');
  const compactBidViewport = useCompactBidViewport();
  const canLeave = () => invoiceNavigation !== 'busy' && (invoiceNavigation !== 'dirty' || window.confirm('保存していない請求書の変更を破棄しますか？'));
  function navigate(next: Tab, createDrafts = false) {
    if (next === tab) return;
    if (!canLeave()) return;
    if (invoiceTarget) {
      const url = new URL(window.location.href);
      url.searchParams.delete('invoiceId');
      url.searchParams.delete('invoiceMonth');
      history.replaceState(null, '', url);
      setInvoiceTarget(null);
    }
    if (next === 'fba') setCreateFbaDrafts(createDrafts);
    setAccountOpen(false);
    setStockFiltersOpen(false);
    setTab(next);
    if(next === 'bid-calculator') { setBidSubTab('calculator'); history.pushState(null,'',window.location.pathname+window.location.search+'#bid-calculator'); }
    else if(hashBidSub()) history.replaceState(null,'',window.location.pathname+window.location.search);
  }
  useEffect(() => {
    const sync=()=>{
      const target = hashBidSub();
      if (!target) { if(tab === 'bid-calculator') setTab('tasks'); return; }
      if (tab === 'bid-calculator') { setBidSubTab(target); return; }
      if (!canLeave()) { history.replaceState(null,'',window.location.pathname+window.location.search); return; }
      setBidSubTab(target);
      setTab('bid-calculator');
    };
    window.addEventListener('hashchange',sync);
    return ()=>window.removeEventListener('hashchange',sync);
  },[invoiceNavigation,tab]);
  async function logout() {
    if (!canLeave()) return;
    try { await disableDevicePush(); await signOut(); await refresh(); }
    catch { setError('通知の停止またはログアウトに失敗しました。再度お試しください。'); }
  }

  async function refresh() {
    try {
      const current = await loadSession();
      let selectedApplication: string | null = null;
      try { selectedApplication = window.sessionStorage.getItem(applicationModeKey); } catch { /* No explicit switch was saved. */ }
      if (current && opensManagementByDefault(current.staff, window.location.search, window.location.hash, selectedApplication)) {
        switchApplication('management');
        return;
      }
      setSession(current);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSession(null);
    } finally {
      setChecked(true);
    }
  }

  useEffect(() => { void refresh(); }, []);
  useEffect(() => {setFbaSelectedIds([]);}, [session?.user.id]);
  useEffect(() => {
    let active = true;
    setOutsourcedVisible(false); setInvoiceSub('documents');
    if (!session) return;
    if (isAppOwner(session.staff)) { setOutsourcedVisible(true); return; }
    void hasVisibleOutsourcedAccount().then(visible => { if (active) setOutsourcedVisible(visible); });
    return () => { active = false; };
  }, [session?.user.id]);

  useEffect(() => {
    let active = true;
    setAdminWorkDays(false);
    if (session?.staff.role !== 'admin') return;
    void getSupabase().rpc('bid_days_off_overview').then(({ data }) => { if (active) setAdminWorkDays(Array.isArray(data) && data.length > 0); });
    return () => { active = false; };
  }, [session?.user.id]);

  if (!checked) return <div className="empty">読み込み中…</div>;

  if (!session) {
    return (
      <>
        <Login />
        {error && <div className="app"><div className="error">{error}</div></div>}
      </>
    );
  }

  const isAdmin = session.staff.role === 'admin';
  const bidContractor = session.staff.can_use_bid_calculator === true;
  const showWorkDays = isAdmin ? adminWorkDays : bidContractor;
  const bidSub: BidSub = showWorkDays ? bidSubTab : 'calculator';
  const openBidSub = (next: BidSub) => { setBidSubTab(next); history.replaceState(null,'',window.location.pathname+window.location.search+(next === 'work-days' ? '#bid-work-days' : '#bid-calculator')); };
  const inventoryTab=tab==='tasks'||tab==='fba'||tab==='spares';
  return (
    <div className={tab === 'bid-calculator' && bidSub === 'calculator' && compactBidViewport ? 'app app-bid-calculator' : 'app'}>
      <header className={`topbar app-navigation-bar no-print${accountOpen ? ' account-open' : ''}`}>
        <nav className="row invoice-tabs delivery-navigation" aria-label="納品アプリのメニュー">
          <button type="button" className="btn ghost" data-tab="tasks" disabled={invoiceNavigation === 'busy'} aria-current={inventoryTab ? 'page' : undefined} onClick={() => navigate('tasks')}><AppTabIcon name="tasks" />在庫</button>
          <button type="button" className="btn ghost" data-tab="invoices" disabled={invoiceNavigation === 'busy'} aria-current={tab === 'invoices' ? 'page' : undefined} onClick={() => navigate('invoices')}><AppTabIcon name="invoices" />請求書・領収書</button>
          {canUseBidCalculator(session.staff) && <button type="button" className="btn ghost" data-tab="bid-calculator" disabled={invoiceNavigation === 'busy'} aria-current={tab === 'bid-calculator' ? 'page' : undefined} onClick={() => navigate('bid-calculator')}><AppTabIcon name="bid-calculator" />入札計算ツール</button>}
          <button type="button" className="btn ghost" data-tab="notifications" disabled={invoiceNavigation === 'busy'} aria-current={tab === 'notifications' ? 'page' : undefined} aria-controls="notification-settings" onClick={() => navigate('notifications')}><AppTabIcon name="notifications" />通知設定</button>
        </nav>
        <div className="app-session-actions">
          {canOpenManagement(session.staff) && <button type="button" className="btn ghost" disabled={invoiceNavigation === 'busy'} onClick={() => { if (canLeave()) switchApplication('management'); }}>管理アプリへ</button>}
          {/* 2026-12-05 ユーザー指示：管理アプリと同じく、ログアウトの上に「更新」。押すとアプリを読み直して新しい情報（と新しい版）を出す。
              保存していない請求書の変更があるときは確認してから。 */}
          <button type="button" className="btn ghost" disabled={invoiceNavigation === 'busy'} onClick={() => { if (canLeave()) window.location.reload(); }}>更新</button>
          <button type="button" className="btn ghost" disabled={invoiceNavigation === 'busy'} onClick={() => void logout()}>ログアウト</button>
          <span className="who">{staffDisplayName(session.staff)}</span>
        </div>
        <button type="button" className="mobile-account-button" aria-label="アカウント" aria-expanded={accountOpen} onClick={() => setAccountOpen(open => !open)}>
          <AppTabIcon name="account" className="" />
        </button>
      </header>
      {accountOpen && <button type="button" className="mobile-account-backdrop" aria-label="メニューを閉じる" onClick={() => setAccountOpen(false)} />}
      {error && <p className="error" role="alert">{error}</p>}
      {inventoryTab&&<nav className="row delivery-stock-navigation no-print" aria-label="在庫の切り替え">
        <button type="button" className="btn" aria-current={tab==='tasks'?'page':undefined} onClick={()=>navigate('tasks')}>在庫</button>
        <button type="button" className="btn" aria-current={tab==='fba'?'page':undefined} onClick={()=>navigate('fba')}>FBA納品</button>
        <button type="button" className="btn" aria-current={tab==='spares'?'page':undefined} onClick={()=>navigate('spares')}>予備</button>
        {tab==='tasks'&&stockCount&&<span className="stock-count mobile-only" aria-hidden="true">{stockCount}</span>}
        {tab==='tasks'&&<button type="button" className="stock-filter-toggle mobile-only" aria-label="検索・絞り込み" aria-expanded={stockFiltersOpen} data-active={stockFiltersActive} onClick={()=>setStockFiltersOpen(open=>!open)}><AppTabIcon name="sliders" className="" /></button>}
      </nav>}
      {tab==='invoices'&&outsourcedVisible&&!invoiceTarget&&<nav className="row delivery-stock-navigation invoice-subtabs no-print" aria-label="請求書・領収書の切り替え">
        <button type="button" className="btn" aria-current={invoiceSub==='documents'?'page':undefined} onClick={()=>setInvoiceSub('documents')}>請求書・領収書</button>
        <button type="button" className="btn" aria-current={invoiceSub==='outsourced'?'page':undefined} onClick={()=>{if(invoiceSub!=='outsourced'&&canLeave()){setInvoiceNavigation(null);setInvoiceSub('outsourced');}}}>委託業務報酬</button>
      </nav>}
      {/* 入札を頼んでいる担当者（吉光さん）と管理者だけ。ほかの人の計算ツールは今までどおり。 */}
      {tab==='bid-calculator'&&showWorkDays&&<nav className="row delivery-stock-navigation invoice-subtabs no-print" aria-label="入札計算ツールの切り替え">
        <button type="button" className="btn" aria-current={bidSub==='calculator'?'page':undefined} onClick={()=>openBidSub('calculator')}>計算ツール</button>
        <button type="button" className="btn" aria-current={bidSub==='work-days'?'page':undefined} onClick={()=>openBidSub('work-days')}>作業日</button>
      </nav>}
      {/* 2026-12-02：一度開いたタブは3分間残し、戻ったらすぐ見せる（メルカリのような切り替え）。
          請求書（未保存の確認がある）とFBA納品（開くたびに選んだ商品で作る）は今までどおり毎回作り直す。 */}
      <KeptPages active={tab} keep={['tasks', 'spares', 'bid-calculator', 'notifications']} pages={{
        tasks: () => <TaskList staff={session.staff} selectedIds={fbaSelectedIds} onSelectionChange={setFbaSelectedIds} onFbaDelivery={()=>navigate('fba',true)} filtersOpen={stockFiltersOpen} onFiltersClose={()=>setStockFiltersOpen(false)} onFiltersActiveChange={setStockFiltersActive} onCountChange={setStockCount} />,
        fba: () => <Suspense fallback={<p>納品する商品を読み込み中…</p>}><FbaDelivery key={session.user.id} staff={session.staff} itemIds={fbaSelectedIds} createSelectedDrafts={createFbaDrafts} onSelectionChange={setFbaSelectedIds} /></Suspense>,
        spares: () => <Spares staff={session.staff} />,
        invoices: () => invoiceSub==='outsourced'&&outsourcedVisible&&!invoiceTarget ? <Suspense fallback={<p>委託業務報酬を読み込み中…</p>}><OutsourcedSettlement /></Suspense> : invoiceTarget ? <ApprovedInvoiceLink key={session.user.id} staff={session.staff} target={invoiceTarget} onNavigationChange={setInvoiceNavigation} /> : <Invoices key={session.user.id} staff={session.staff} onNavigationChange={setInvoiceNavigation} />,
        'bid-calculator': () => canUseBidCalculator(session.staff) ? <Suspense fallback={<p>計算ツールを読み込み中…</p>}><BidTools key={session.user.id} workDays={bidSub === 'work-days'} admin={isAdmin} /></Suspense> : <p className="error" role="alert">入札計算ツールは管理者・仕入担当者と、使える設定の担当者向けです。管理者に確認してください。</p>,
        notifications: () => <div id="notification-settings">
          <PushSettings key={session.user.id} userId={session.user.id} />
          <LineSettings key={`line-${session.user.id}`} userId={session.user.id} />
        </div>,
      }} />
    </div>
  );
}
