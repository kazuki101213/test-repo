// 2026-12-02：スマホの下のメニューに出すマーク（パソコンでは CSS で隠す）。
const PATHS: Record<string, JSX.Element> = {
  dashboard: <path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />,
  inventory: <path d="M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10" />,
  expenses: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M9 8l3 4 3-4M12 12v5M9.5 13h5M9.5 15.5h5" /></>,
  products: <path d="M8 6h13M8 12h13M8 18h13M3.5 6h1M3.5 12h1M3.5 18h1" />,
  ledger: <path d="M4 4h11a3 3 0 0 1 3 3v13H7a3 3 0 0 1-3-3z M4 17a3 3 0 0 1 3-3h11" />,
  account: <><circle cx="12" cy="9" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  sliders: <><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></>,
};

export default function AppTabIcon({ name, className = 'app-tab-icon' }: { name: string; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>;
}
