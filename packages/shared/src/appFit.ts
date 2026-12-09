// 2026-12-02 ユーザー指示「Macの本体だと画面がギュッとなる。モニターの比率で変わるのをやめて、比率を統一して」：
// PCの幅（1280px以上）で幅1920px未満の画面では、画面をモニターと同じ幅1920pxで組み、画面の幅に合わせて全体を縮める。
// どの画面でも列の並び・折り返しがモニターと同じになる（文字は画面の幅に合わせて小さくなる）。
// 縮めた中では vh/vw/dvh も縮むので、CSS は var(--app-vh)・var(--app-vw)（縮めていないときは 1dvh・1vw）を使う。
// 画面上の位置（getBoundingClientRect など）は縮めた後の値なので、CSS の px に使うときは appFitScale() で割る。
export const APP_FIT_DESIGN_WIDTH = 1920;
export const APP_FIT_MIN_WIDTH = 1280;

export function appFitScaleFor(width: number): number {
  return width >= APP_FIT_MIN_WIDTH && width < APP_FIT_DESIGN_WIDTH ? Math.round(width / APP_FIT_DESIGN_WIDTH * 10000) / 10000 : 1;
}

export function appFitScale(): number {
  if (typeof document === 'undefined') return 1;
  return Number(document.documentElement.style.getPropertyValue('--app-fit')) || 1;
}

if (typeof document !== 'undefined' && typeof window !== 'undefined' && typeof window.addEventListener === 'function' && document.documentElement?.style && document.documentElement.dataset && !document.documentElement.dataset.appFitReady) {
  const root = document.documentElement;
  root.dataset.appFitReady = '1';
  // 2026-12-09：印刷では縮めない。画面の縮小（zoom）が印刷にも掛かり、幅1280〜1919pxのPCで
  // 商品ラベル・請求書などが小さく印刷されていた（例：幅1440pxで75%）。用紙はmmで組むので縮小は要らない。
  // 縮小用の --app-vw・--app-vh・--app-fit も、印刷では縮めていないときと同じ値に戻す（幅1920px以上の人と同じ印刷になる）。
  if (typeof document.createElement === 'function' && document.head) {
    const printStyle = document.createElement('style');
    printStyle.dataset.appFitPrint = '';
    printStyle.textContent = '@media print { html[data-app-fit] { zoom: 1 !important; --app-fit: 1 !important; --app-vw: 1vw !important; --app-vh: 1dvh !important; } }';
    document.head.appendChild(printStyle);
  }
  const update = () => {
    const scale = appFitScaleFor(window.innerWidth);
    if (scale < 1) {
      root.style.zoom = String(scale);
      root.dataset.appFit = '';
      root.style.setProperty('--app-fit', String(scale));
      root.style.setProperty('--app-vh', `${window.innerHeight / scale / 100}px`);
      root.style.setProperty('--app-vw', `${window.innerWidth / scale / 100}px`);
    } else if (root.dataset.appFit !== undefined) {
      root.style.zoom = '';
      delete root.dataset.appFit;
      for (const name of ['--app-fit', '--app-vh', '--app-vw']) root.style.removeProperty(name);
    }
  };
  update();
  window.addEventListener('resize', update);
}
