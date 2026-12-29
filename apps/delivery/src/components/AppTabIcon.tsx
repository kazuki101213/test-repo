// 2026-12-02：スマホの下のメニューに出すマーク（パソコンでは CSS で隠す）。
const PATHS: Record<string, JSX.Element> = {
  tasks: <path d="M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10" />,
  invoices: <path d="M6 3h9l4 4v14H6z M15 3v4h4 M9 12h7M9 16h7" />,
  'bid-calculator': <><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M8 7h8M8.5 12h1M12 12h1M15 12h1M8.5 16h1M12 16h1M15 16h1" /></>,
  'bid-days-off': <><rect x="4" y="5" width="16" height="16" rx="2" /><path d="M4 10h16M8 3v4M16 3v4M9.5 13l5 5M14.5 13l-5 5" /></>,
  notifications: <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z M10 20a2 2 0 0 0 4 0" />,
  account: <><circle cx="12" cy="9" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  sliders: <><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></>,
};

export default function AppTabIcon({ name, className = 'app-tab-icon' }: { name: string; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>;
}
