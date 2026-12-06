import { useEffect, useRef, useState } from 'react';

/**
 * 2026-12-06 ユーザー指示：検索しても一覧を絞り込まず、前後の行もすべて並べたまま、
 * 当たった行が一番上に来るところまでスクロールする（在庫・予備・商品リスト）。
 * 当たりが複数あるときは ▲▼ で前後の当たりへ移る。
 */
/** 行が入っている一番近いスクロールの枠だけを動かす（ページ全体は動かさない）。枠が無ければページを動かす。 */
function scrollToTop(row: HTMLElement) {
  const margin = parseFloat(getComputedStyle(row).scrollMarginTop) || 0;
  for (let box = row.parentElement; box; box = box.parentElement) {
    const overflow = getComputedStyle(box).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && box.scrollHeight > box.clientHeight) {
      // 画面を縮めて表示しているとき（--app-fit）は、測った位置を CSS の px に直す（在庫画面と同じ扱い）。
      const scale = Number(document.documentElement.style.getPropertyValue('--app-fit')) || 1;
      box.scrollTop += (row.getBoundingClientRect().top - box.getBoundingClientRect().top) / scale - margin;
      return;
    }
  }
  row.scrollIntoView({ block: 'start' });
}

export function useSearchJump(orderedIds: readonly string[], hitIds: ReadonlySet<string> | null, searchKey: string, attribute = 'data-search-id') {
  const hits = hitIds ? orderedIds.filter(id => hitIds.has(id)) : [];
  const [pos, setPos] = useState(0);
  const scrolled = useRef('');
  useEffect(() => { setPos(0); scrolled.current = ''; }, [searchKey]);
  const index = hits.length ? Math.min(pos, hits.length - 1) : -1;
  const currentId = index >= 0 ? hits[index]! : null;
  // 行がまだ描かれていなければ、描かれるまで毎回の描画のあとで探す。同じ当たりへは1回だけ動かす
  // （定期的な読み直しのたびに、利用者が動かした位置を戻さないため）。
  useEffect(() => {
    if (!currentId || typeof requestAnimationFrame !== 'function') return;
    const mark = `${searchKey}\u0000${currentId}`;
    if (scrolled.current === mark) return;
    const frame = requestAnimationFrame(() => {
      const found = Array.from(document.querySelectorAll<HTMLElement>(`[${attribute}="${CSS.escape(currentId)}"]`))
        .find(element => element.getClientRects().length > 0);
      if (!found) return;
      scrollToTop(found);
      scrolled.current = mark;
    });
    return () => cancelAnimationFrame(frame);
  });
  const move = (step: number) => {
    if (!hits.length) return;
    setPos((index + step + hits.length) % hits.length);
    scrolled.current = '';
  };
  return {
    hits, index, currentId,
    /** 並びの中での今の当たりの位置（少しずつ描く一覧で、そこまで描くのに使う）。無ければ -1。 */
    currentPosition: currentId ? orderedIds.indexOf(currentId) : -1,
    hitClass: (id: string) => id === currentId ? ' search-hit search-current' : hitIds?.has(id) ? ' search-hit' : '',
    next: () => move(1), prev: () => move(-1),
  };
}

export function SearchJumpNav({ active, loading, jump }: { active: boolean; loading?: boolean; jump: ReturnType<typeof useSearchJump> }) {
  if (!active) return null;
  const label = jump.hits.length ? `${jump.hits.length}件中 ${jump.index + 1}件目` : loading ? '検索中…' : '該当なし';
  return <span className="search-jump" role="status" aria-live="polite">
    <span className="search-jump-count">{label}</span>
    <button type="button" className="search-jump-button" aria-label="前の当たりへ" disabled={jump.hits.length < 2} onClick={jump.prev}>▲</button>
    <button type="button" className="search-jump-button" aria-label="次の当たりへ" disabled={jump.hits.length < 2} onClick={jump.next}>▼</button>
  </span>;
}
