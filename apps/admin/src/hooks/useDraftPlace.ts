import { useEffect, useLayoutEffect, useRef } from 'react';
import { appFit, findScrollBox } from './useSearchJump';

/**
 * 2026-12-29 ユーザー指示「仕入れリストの反映をした時に画面が上に行っちゃうの、これ上に行かないようにしてほしい」。
 * 反映・登録・閉じるの前に、画面に見えていた行と位置を控え、描き直したあとも同じ高さに置く。
 * 登録して行が消えたときは、次の行を同じ高さに置く（続きから作業できるように）。
 */
type Row = { key: string; draft: boolean; top: number };
export type DraftPlace = { rows: Row[]; index: number };

const rowSelector = '[data-draft-id], .approved-inventory-row[data-item-id]';
const keyOf = (row: HTMLElement) => row.dataset.draftId ? `draft:${row.dataset.draftId}` : `item:${row.dataset.itemId ?? ''}`;
const shownRows = () => Array.from(document.querySelectorAll<HTMLElement>(rowSelector)).filter(row => row.getClientRects().length > 0);

function isVisible(row: HTMLElement): boolean {
  const { top, bottom } = row.getBoundingClientRect();
  const box = findScrollBox(row)?.getBoundingClientRect();
  return bottom > Math.max(0, box?.top ?? 0) && top < Math.min(window.innerHeight, box?.bottom ?? Infinity);
}

/** 今の位置を控える。draftId の行が見えていればその行、見えていなければ一番上に見えている行を目印にする。 */
export function captureDraftPlace(draftId?: string): DraftPlace | null {
  const elements = shownRows();
  let index = draftId ? elements.findIndex(row => row.dataset.draftId === draftId && isVisible(row)) : -1;
  if (index < 0) index = elements.findIndex(isVisible);
  if (index < 0) return null;
  return { index, rows: elements.map(row => ({ key: keyOf(row), draft: !!row.dataset.draftId, top: row.getBoundingClientRect().top })) };
}

/** 目印にする行と、その行を置く高さ。目印の行が消えていれば次の行を同じ高さに、次が無ければ前の行を元の高さに置く。 */
export function draftPlaceTarget(place: DraftPlace, exists: (key: string) => boolean): { key: string; top: number } | null {
  const held = place.rows[place.index]!;
  if (exists(held.key)) return held;
  const next = place.rows.slice(place.index + 1).find(row => row.draft === held.draft && exists(row.key));
  if (next) return { key: next.key, top: held.top };
  return place.rows.slice(0, place.index).reverse().find(row => exists(row.key)) ?? null;
}

function restoreDraftPlace(place: DraftPlace) {
  const elements = new Map(shownRows().map(row => [keyOf(row), row]));
  const target = draftPlaceTarget(place, key => elements.has(key));
  const row = target && elements.get(target.key);
  if (!row) return;
  const moved = () => row.getBoundingClientRect().top - target.top;
  if (Math.abs(moved()) < 1) return;
  // 表の枠の中で動かせる分を先に動かし、足りない分だけページを動かす。
  const box = findScrollBox(row);
  if (box) box.scrollTop += moved() / appFit();
  if (Math.abs(moved()) >= 1) window.scrollBy(0, moved());
}

/** 登録したあとの読み直しが終わるまで（最長20秒）位置を保つ。利用者が画面を動かしたら、そこでやめる。 */
const holdMs = 20_000;
const releaseEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

export function useDraftPlace() {
  const held = useRef<{ place: DraftPlace; until: number } | null>(null);
  const hold = useRef((place: DraftPlace | null) => { held.current = place && { place, until: Date.now() + holdMs }; }).current;
  // 描き直すたびに確かめる（一覧の読み直しは何回かに分かれて届くため）。
  useLayoutEffect(() => {
    if (!held.current) return;
    if (Date.now() > held.current.until) { held.current = null; return; }
    restoreDraftPlace(held.current.place);
  });
  useEffect(() => {
    const release = () => { held.current = null; };
    for (const name of releaseEvents) window.addEventListener(name, release, { capture: true, passive: true });
    return () => { for (const name of releaseEvents) window.removeEventListener(name, release, { capture: true }); };
  }, []);
  return { capture: captureDraftPlace, hold };
}
