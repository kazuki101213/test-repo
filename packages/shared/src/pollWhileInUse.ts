// 画面を使っている間だけ、決まった間隔で読み直す。
// 2026-12-29：管理アプリを開いたままの画面が、夜も5分ごと（一部は1分ごと）に読み続け、データベースの処理時間の約3割を使っていた。
// ユーザー指示「3つとも直す」：30分操作がないか、画面が裏に隠れている間は読まない。戻ったら、とばした分を1回だけすぐ読む。
export const POLL_IDLE_MS = 30 * 60_000;

/** 使っているとみなすか（画面が出ていて、最後の操作から30分たっていない）。 */
export const isInUse = (state: { now: number; lastActivity: number; visible: boolean }) =>
  state.visible && state.now - state.lastActivity < POLL_IDLE_MS;

let lastActivity = Date.now();
let watching = false;
const waiting = new Set<() => void>();
const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
const resume = () => { if (waiting.size) for (const run of [...waiting]) run(); };

function watch() {
  if (watching || typeof window.addEventListener !== 'function') return;
  watching = true;
  const active = () => { lastActivity = Date.now(); resume(); };
  // 操作だけを数える。プログラムが動かすスクロールや、タブが前に出ただけでは操作とみなさない。
  for (const name of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const)
    window.addEventListener(name, active, { passive: true, capture: true });
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function')
    document.addEventListener('visibilitychange', resume);
}

/** setInterval の代わり。返り値を呼ぶと止まる。最初の1回は呼ぶ側で読む。 */
export function pollWhileInUse(read: () => void, everyMs: number): () => void {
  watch();
  const inUse = () => isInUse({ now: Date.now(), lastActivity, visible: visible() });
  const catchUp = () => { if (!inUse()) return; waiting.delete(catchUp); read(); };
  const timer = window.setInterval(() => { if (inUse()) read(); else waiting.add(catchUp); }, everyMs);
  return () => { window.clearInterval(timer); waiting.delete(catchUp); };
}
