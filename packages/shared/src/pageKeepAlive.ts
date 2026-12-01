// 2026-12-02 ユーザー指示「メルカリのように画面を滑らかに切り替えたい」（管理・納品アプリ共通、PC・スマホとも）。
// 一度開いたタブの画面を、離れてからしばらく（3分）残しておき、戻ったときは読み込み直さずにすぐ見せる。
// 長く離れた画面は外して、裏で動く読み込みが増えすぎないようにする（戻れば今までどおり読み込み直す）。
export const PAGE_KEEP_ALIVE_MS = 3 * 60_000;

/** 画面ごとの「離れた時刻」。今開いている画面は null。 */
export type KeptPages = Record<string, number | null>;

/** 画面を切り替えたときの記録を返す。離れた画面に時刻を付け、開いた画面は null にする。 */
export function switchKeptPage(kept: KeptPages, from: string, to: string, now: number): KeptPages {
  const next: KeptPages = { ...kept };
  if (from !== to && from in next) next[from] = now;
  next[to] = null;
  return pruneKeptPages(next, now);
}

/** 離れてから keepMs を過ぎた画面を外す。何も変わらなければ同じものを返す。 */
export function pruneKeptPages(kept: KeptPages, now: number, keepMs = PAGE_KEEP_ALIVE_MS): KeptPages {
  let changed = false;
  const next: KeptPages = {};
  for (const [key, leftAt] of Object.entries(kept)) {
    if (leftAt !== null && now - leftAt >= keepMs) { changed = true; continue; }
    next[key] = leftAt;
  }
  return changed ? next : kept;
}

/** 描く画面の並び。並びを固定して、切り替えで画面が作り直されないようにする。 */
export function keptPageKeys(kept: KeptPages, active: string, available: readonly string[]): string[] {
  return available.filter(key => key === active || key in kept);
}
