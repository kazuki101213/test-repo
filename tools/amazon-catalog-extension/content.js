function mountAmazonCatalog(panelStyle) {
  const id = 'bussan-amazon-catalog-panel';
  globalThis.disposeBussanAmazonCatalog?.();
  document.getElementById(id)?.remove();
  const host = document.createElement('div');
  host.id = id;
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(panelStyle);
  root.adoptedStyleSheets = [sheet];
  // 2026-12-21 ユーザー指示：価格変更は登録のカードとは別のカード。登録のカードの位置・高さ・中身を変えないよう、
  // 別の枠（別のshadow root）にして画面の反対側に出す。出品中の在庫があるときだけ見える。
  const priceHost = document.createElement('div');
  priceHost.id = id + '-price';
  const priceRoot = priceHost.attachShadow({ mode: 'closed' });
  const priceSheet = new CSSStyleSheet();
  // 2026-12-31 ユーザー指示：相場のボタンはどの金額でも1段。ボタンが4つの時や6桁の金額の時は、その分だけカードを横に広げる（登録のカードの幅は変えない）。
  priceSheet.replaceSync(':host { inset: 50% auto auto 16px !important; width: max-content !important; min-width: min(268px, calc(100vw - 24px)) !important; max-width: calc(100vw - 24px) !important; }'
    + ' :host(.panel-closed) { min-width: 0 !important; } :host(.on-left) { inset: 50% 16px auto auto !important; }');
  priceRoot.adoptedStyleSheets = [sheet, priceSheet];
  let pricePosition;
  // 2026-12-22 ユーザー指示：入力している途中に新しい版へ自動で切り替わらないよう、パネルで打ったことを知らせる
  // （background.js が最後に打ってから30分は切り替えを待つ）。知らせるのは20秒に1回まで。
  let typingSent = 0;
  const noteTyping = event => {
    if (!event.isTrusted) return;
    const now = Date.now();
    if (now - typingSent < 20000) return;
    typingSent = now;
    void chrome.runtime.sendMessage({ type: 'panel-typing' }).catch(() => {});
  };
  for (const target of [root, priceRoot]) {
    target.addEventListener('input', noteTyping, true);
    target.addEventListener('compositionstart', noteTyping, true);
  }
  // 2026-12-21 ユーザー指示：価格変更のカードは、管理アプリの在庫の価格欄の「Amazon」ボタンから開いたとき
  // （URLの最後が #bussan-price）だけ出す。読み直してもそのタブでは出るよう、ASINごとにタブの記憶（sessionStorage）に残す。
  function priceCardWanted(asin) {
    const key = 'bussan-price-card:' + asin;
    const marked = location.hash === '#bussan-price';
    try {
      if (marked) sessionStorage.setItem(key, '1');
      return sessionStorage.getItem(key) === '1';
    } catch {
      return marked;
    }
  }

  let currentAsin;
  let view;
  let main;
  let openButton;
  let closed = false; // 登録のカード（商品リスト）だけの開け閉め。価格変更のカードは mountPriceCard で別に持つ
  let side = 'right';
  let position;
  let layoutRequest;
  let layoutReady = false;
  const onMessage = message => {
    if (message.type === 'catalog-owner-changed') void view?.refresh();
  };
  const sizeObserver = new ResizeObserver(placePanel);
  sizeObserver.observe(host);
  sizeObserver.observe(priceHost);
  window.addEventListener('resize', placePanel);

  function closePanel() {
    view?.dispose();
    if (chrome.runtime?.id) chrome.runtime.onMessage.removeListener(onMessage);
    host.remove();
    priceHost.remove();
    sizeObserver.disconnect();
    window.removeEventListener('resize', placePanel);
    clearInterval(timer);
  }

  function boundedPosition(point) {
    return {
      x: Math.max(0, Math.min(point.x, document.documentElement.clientWidth - host.offsetWidth)),
      y: Math.max(0, Math.min(point.y, document.documentElement.clientHeight - host.offsetHeight)),
    };
  }

  // 動かした価格変更のカードが、幅が広がった時も画面からはみ出さないようにする。
  function placePriceCard() {
    if (!pricePosition) return;
    priceHost.classList.add('positioned');
    priceHost.style.setProperty('--panel-x', Math.max(0, Math.min(pricePosition.x, document.documentElement.clientWidth - priceHost.offsetWidth)) + 'px');
    priceHost.style.setProperty('--panel-y', Math.max(0, Math.min(pricePosition.y, document.documentElement.clientHeight - priceHost.offsetHeight)) + 'px');
  }

  function placePanel() {
    placePriceCard();
    host.classList.toggle('positioned', Boolean(position));
    if (!position) return;
    const point = boundedPosition(position);
    host.style.setProperty('--panel-x', point.x + 'px');
    host.style.setProperty('--panel-y', point.y + 'px');
  }

  function enableDrag(header) {
    let drag;
    header.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || event.target.closest('button, a')) return;
      const box = host.getBoundingClientRect();
      drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: box.left, y: box.top, moved: false };
      header.setPointerCapture(event.pointerId);
    });
    header.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      position = boundedPosition({ x: drag.x + dx, y: drag.y + dy });
      placePanel();
    });
    header.addEventListener('lostpointercapture', event => {
      if (drag?.id !== event.pointerId) return;
      const moved = drag.moved;
      drag = undefined;
      if (moved) updatePreference({ type: 'set-panel-position', position });
    });
  }

  function updateLayout() {
    host.classList.toggle('on-left', side === 'left');
    host.classList.toggle('panel-closed', closed);
    main.hidden = closed;
    openButton.hidden = !closed;
    placePanel();
    if (!closed && !view) view = mountCatalogView(root, priceHost.isConnected ? priceRoot : null);
  }

  function updatePreference(message) {
    void chrome.runtime.sendMessage(message).catch(() => {});
  }

  function makeButton(label, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    // 2026-12-22 押した瞬間（ボタンを下げたとき）に動かす。離すまでのあいだにパネルの位置が変わっても1回で効く。
    // キーボード（Enter・スペース）は click で動かす。
    button.addEventListener('pointerdown', event => { if (event.isPrimary && event.button === 0) { event.preventDefault(); onClick(); } });
    button.addEventListener('click', event => { if (event.detail === 0) onClick(); });
    return button;
  }

  function mountPanel() {
    main = createCatalogMarkup();
    const header = main.querySelector('header');
    header.querySelector('h1').title = 'ドラッグで移動';
    enableDrag(header);
    const controls = document.createElement('div');
    controls.className = 'panel-controls';
    const closeButton = makeButton('閉じる', () => {
      closed = true;
      updateLayout();
      openButton.focus();
    });
    closeButton.id = 'panel-close';
    controls.append(closeButton);
    header.append(controls);
    openButton = makeButton('商品リストを表示', () => {
      closed = false;
      updateLayout();
      closeButton.focus();
    });
    openButton.className = 'panel-open primary';
    openButton.id = 'panel-show';
    root.replaceChildren(main, openButton);
    if (priceCardWanted(currentAsin)) mountPriceCard();
    else priceHost.remove();
    updateLayout();
  }

  function mountPriceCard() {
    const card = createPriceCardMarkup();
    const header = card.querySelector('header');
    header.title = 'ドラッグで移動';
    // 2026-12-31 ユーザー指示：2つの窓は、押した方の「閉じる」でその窓だけを閉じる（2026-12-22の「1回で全部閉じる」はやめた）。
    // 閉じたあとは登録のカードと同じく小さいボタンを残し、押すと戻る。カードは隠すだけなので、入れかけの金額は消えない。
    const setPriceClosed = value => {
      card.classList.toggle('closed', value);
      show.hidden = !value;
      priceHost.classList.toggle('panel-closed', value);
      (value ? show : close).focus();
    };
    const close = makeButton('閉じる', () => setPriceClosed(true));
    close.id = 'price-close';
    const show = makeButton('価格変更を表示', () => setPriceClosed(false));
    show.id = 'price-show';
    show.className = 'panel-open primary';
    show.hidden = true;
    priceHost.classList.remove('panel-closed'); // 前の商品で閉じていても、次の商品では開いて出す
    header.append(close);
    // 価格変更のカードは自分だけで動かせる（登録のカードの位置は変えない）。
    let drag;
    header.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || event.target.closest('button, a')) return;
      const box = priceHost.getBoundingClientRect();
      drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: box.left, y: box.top };
      header.setPointerCapture(event.pointerId);
    });
    header.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return;
      pricePosition = {
        x: Math.max(0, Math.min(drag.x + event.clientX - drag.startX, document.documentElement.clientWidth - priceHost.offsetWidth)),
        y: Math.max(0, Math.min(drag.y + event.clientY - drag.startY, document.documentElement.clientHeight - priceHost.offsetHeight)),
      };
      placePriceCard();
    });
    header.addEventListener('lostpointercapture', () => { drag = undefined; });
    priceRoot.replaceChildren(card, show);
    priceHost.classList.toggle('on-left', side === 'left');
    if (!priceHost.isConnected) document.documentElement.append(priceHost);
  }

  function syncProduct() {
    if (!chrome.runtime?.id) {
      closePanel();
      return;
    }
    const urlAsin = asinFromUrl(location.href);
    const asin = urlAsin ? readAmazonProduct(urlAsin, true) : null;
    if (asin && !layoutReady) {
      layoutRequest ??= chrome.runtime.sendMessage({ type: 'panel-layout' }).then(response => {
        side = response?.data?.panelSide === 'left' ? 'left' : 'right';
        const saved = response?.data?.panelPosition;
        if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) position = saved;
      }).catch(() => {}).finally(() => {
        layoutReady = true;
        syncProduct();
      });
      return;
    }
    if (asin === currentAsin) {
      if (asin && !host.isConnected) document.documentElement.append(host);
      return;
    }
    currentAsin = asin;
    closed = false;
    view?.dispose();
    view = undefined;
    if (asin) {
      if (!host.isConnected) document.documentElement.append(host);
      mountPanel();
    } else {
      host.remove();
      priceHost.remove();
    }
  }
  const timer = setInterval(syncProduct, 750);
  chrome.runtime.onMessage.addListener(onMessage);
  globalThis.disposeBussanAmazonCatalog = closePanel;
  syncProduct();
}
