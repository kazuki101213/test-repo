import { keptPageKeys, pruneKeptPages, switchKeptPage, type KeptPages as KeptPageTimes } from '@bussan/shared';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

// 2026-12-02：メルカリのように、一度開いたタブは離れてから3分間は画面を残し、戻ったらすぐ見せる。
// スクロール位置もタブごとに覚えて戻す。keep に入れない画面（請求書など）は今までどおり毎回作り直す。
export default function KeptPages({ active, pages, keep }: {
  active: string;
  pages: Record<string, () => ReactNode>;
  keep: readonly string[];
}) {
  const [kept, setKept] = useState<KeptPageTimes>(() => ({ [active]: null }));
  const shown = useRef(active);
  const scroll = useRef<Record<string, number>>({});
  // 切り替える瞬間（新しい画面を描く前）の位置も記録する。スクロールの知らせが届く前に切り替えても戻せるように。
  if (shown.current !== active) scroll.current[shown.current] = window.scrollY;

  // 開いている画面のスクロール位置を覚えておく（切り替えた後では位置が変わってしまうため、その都度記録する）。
  useEffect(() => {
    const save = () => { scroll.current[shown.current] = window.scrollY; };
    window.addEventListener('scroll', save, { passive: true });
    return () => window.removeEventListener('scroll', save);
  }, []);

  useLayoutEffect(() => {
    const from = shown.current;
    if (from === active) return;
    shown.current = active;
    setKept(current => switchKeptPage(current, from, active, Date.now()));
    window.scrollTo(0, kept[active] !== undefined && keep.includes(active) ? scroll.current[active] ?? 0 : 0);
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  // 長く離れた画面を外す（裏で動く読み込みを増やしすぎない）。
  useEffect(() => {
    const timer = window.setInterval(() => setKept(current => pruneKeptPages(current, Date.now())), 30_000);
    // アプリを裏に回したら、今の画面以外は外す。戻ったときに残した画面までまとめて読み直し、
    // DBを混ませないため（2026-12-02 の Load failed と同じ形を避ける。Codex検証の指摘）。
    const background = () => {
      if (document.visibilityState === 'hidden') setKept(current => pruneKeptPages(current, Number.POSITIVE_INFINITY));
    };
    document.addEventListener('visibilitychange', background);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', background); };
  }, []);

  // 外した画面のスクロール位置は忘れる（次に開いたときは一番上から）。
  useEffect(() => {
    for (const key of Object.keys(scroll.current)) if (!(key in kept)) delete scroll.current[key];
  }, [kept]);

  const available = Object.keys(pages);
  const keys = keptPageKeys(kept, active, available).filter(key => key === active || keep.includes(key));
  return <>
    {keys.map(key => <Fragment key={key}>
      <div className="kept-page" data-page={key} hidden={key !== active}>{pages[key]!()}</div>
    </Fragment>)}
  </>;
}
