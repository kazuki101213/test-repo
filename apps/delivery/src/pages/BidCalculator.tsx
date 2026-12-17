import { useCallback, useEffect, useRef, useState } from 'react';
import { getSupabase } from '@bussan/shared';
import type { Session } from '@supabase/supabase-js';
import calculatorHtml from '../bid-calculator/calculator.html?raw';
// 画面を縮めて表示しているとき（@bussan/shared/appFit）の縮小率。測った位置を CSS の px に直すときに割る。
// 3アプリ化（2026-12-17）：入札計算の画面にも、アプリと同じ接続先を差し込む。
export function calculatorDocument(html: string, url: string, key: string): string {
  if (!url || !key) throw new Error('VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY が未設定です。');
  return html.replace("'__BUSSAN_SUPABASE_URL__'", () => JSON.stringify(url.replace(/\/+$/, '')))
    .replace("'__BUSSAN_SUPABASE_KEY__'", () => JSON.stringify(key));
}
const calculatorSource = calculatorDocument(calculatorHtml, import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY);
const appFitScale = (): number => Number(globalThis.document?.documentElement?.style?.getPropertyValue?.('--app-fit')) || 1;

type HostSession = { token: string; userId: string; expiresAt: number } | null;
type CalculatorWindow = Window & { setBussanHostSession?: (session: HostSession) => void };

export default function BidCalculator() {
  const frame = useRef<HTMLIFrameElement>(null);
  const session = useRef<Session | null>(null);
  const [error, setError] = useState('');
  const syncLayout = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (doc) doc.documentElement.dataset.layout = window.matchMedia('(min-width: 1024px)').matches ? 'desktop' : 'compact';
  }, []);
  const deliver = useCallback(() => {
    const target = frame.current?.contentWindow as CalculatorWindow | null;
    const current = session.current;
    target?.setBussanHostSession?.(current ? {
      token: current.access_token, userId: current.user.id,
      expiresAt: (current.expires_at ?? 0) * 1000,
    } : null);
    const doc = target?.document;
    if(doc) {
      doc.documentElement.style.fontFamily = getComputedStyle(document.documentElement).fontFamily;
      syncLayout();
    }
  }, [syncLayout]);

  useEffect(() => {
    window.addEventListener('resize', syncLayout);
    return () => window.removeEventListener('resize', syncLayout);
  }, [syncLayout]);

  // 2026-12-02 ユーザー指定（PC）：計算ツールを画面の下端まで伸ばし、下に余白を残さない。上端の位置を測ってCSSに渡す。
  useEffect(() => {
    const target = frame.current;
    if (!target) return;
    const fit = () => target.style.setProperty('--bid-frame-top', `${Math.max(0, Math.round((target.getBoundingClientRect().top + window.scrollY) / appFitScale()))}px`);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(target);
    window.addEventListener('resize', fit);
    return () => { observer.disconnect(); window.removeEventListener('resize', fit); };
  }, []);

  useEffect(() => {
    let active = true;
    const sb = getSupabase();
    // INITIAL_SESSION and subsequent refresh/sign-out events share the app's session.
    // Do not await other Supabase auth calls inside this callback.
    const { data: { subscription } } = sb.auth.onAuthStateChange((_event, next) => {
      if (!active) return;
      session.current = next;
      deliver();
    });
    return () => {
      active = false;
      subscription.unsubscribe();
      session.current = null;
      deliver();
    };
  }, [deliver]);

  return <section className="bid-calculator-page" aria-label="入札計算ツール">
    {error && <p role="alert" className="error">{error}</p>}
    <iframe ref={frame} title="ブルーレイ・モニター入札計算ツール" srcDoc={calculatorSource}
      onLoad={deliver} onError={() => setError('計算ツールを開けませんでした。ページを再読み込みしてください。')}
      className="bid-calculator-frame" />
  </section>;
}
