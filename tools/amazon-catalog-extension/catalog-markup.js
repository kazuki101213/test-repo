export function createCatalogMarkup() {
  function element(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  }
  // 2026-12-02 斜め上矢印。文字の「↗」は矢じりが細く「／」に見えるので、線の太い図形で描く。
  function arrowIcon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    // 管理アプリの .external-link-arrow と同じ図形（16四方、線1.6）。
    for (const [name, value] of Object.entries({ viewBox: '0 0 16 16', width: '1em', height: '1em', fill: 'none', stroke: 'currentColor',
      'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(name, value);
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M4 12L12 4M6 4h6v6');
    svg.append(path);
    return svg;
  }
  const button = (id, label, className = '') => element('button', { id, type: 'button', class: className }, label);
  const status = (id, label = '') => element('p', { id, role: 'status' }, label);
  const field = (label, tag, name, attributes = {}, className = '') =>
    element('label', className ? { class: className } : {}, label, element(tag, { name, ...attributes }));
  const rateAttributes = { 'data-number': 'integer', maxlength: '2' };
  const priceAttributes = { 'data-number': 'money', maxlength: '11' }; // 999,999,999円まで（DBの上限21億より下）
  // 2026-12-22 数字の欄は data-number（number-input.js で全角→半角、金額はカンマ付き）。
  // 2026-12-07 ユーザー指示：品番・金額・利益率・追加（変更）の下の1行にメモ。管理アプリの商品リストのメモと同じ値。
  const memo = () => element('div', { class: 'reg-row memo-row' },
    element('textarea', { name: 'note', rows: '1', maxlength: '500', placeholder: 'メモ（任意）', 'aria-label': 'メモ' }));
  const entryRows = (buttonId, buttonLabel, withNumber, inherit = false) => buildEntryRows(element, memo, priceAttributes, rateAttributes, buttonId, buttonLabel, withNumber, inherit);

  return element('main', {},
    element('header', {},
      element('h1', { 'aria-label': '商品リスト' }, element('span', { id: 'catalog-status', role: 'status' }), element('span', { id: 'catalog-number', class: 'meta' })),
      // 2026-11-30 登録先は見出しの右（「Keepa設定」があった所）へ。Keepa設定はキーが使えないときだけ「Keepaのデータ」から開く。
      element('p', { id: 'catalog-destination', class: 'meta' })),
    element('div', { id: 'catalog-panel-body' },
      status('page-status', '商品情報を読み込んでいます…'),
      element('section', { id: 'product', hidden: '' },
        element('div', { id: 'catalog-summary' },
          // 2026-12-02 ユーザー指示：型番の右に矢印だけ（管理アプリの商品リストと同じ形）。押すとその型番のメルカリ検索結果を別タブで開く。
          // 矢印は型番の文字のすぐ後ろに置き、ASINを同じ行の右端から押し出さない。
          element('p', { id: 'model-display', class: 'product-title', hidden: '' },
            element('span', { id: 'model-text' }),
            element('a', { id: 'mercari-search', target: '_blank', rel: 'noopener noreferrer', title: 'メルカリで検索', 'aria-label': 'この型番をメルカリで検索', hidden: '' }, arrowIcon())),
          // ASINは型番と同じ行の右端（2026-11-30）。
          element('p', { id: 'asin', class: 'meta' })),
        // 2026-11-30 出品○×（左がAmazon1、右がAmazon2）・相場（手で直せる）・振込想定・仕入れ目標。
        element('section', { id: 'amazon-insight', hidden: '' },
          element('div', { class: 'line' },
            element('span', { id: 'eligible-1', class: 'eligible' }),
            element('span', { id: 'eligible-2', class: 'eligible' })),
          element('div', { class: 'line' },
            element('span', {}, '相場価格'),
            element('span', { class: 'market' },
              element('input', { ...priceAttributes, name: 'market', id: 'market-price', 'aria-label': '相場価格（円）' }),
              element('span', { 'aria-hidden': 'true' }, '円'))),
          element('div', { class: 'line' }, element('span', {}, '振込想定価格'), element('b', { id: 'insight-payout' })),
          // 2026-11-30 ユーザー指示：利益率（初めは決まりの%）を変えられる小さい入力欄。後ろに%。
          element('div', { class: 'line' },
            element('span', { class: 'target-label' },
              element('span', { id: 'insight-target-label' }, '仕入目標価格'),
              element('input', { 'data-number': 'integer', maxlength: '2', id: 'insight-rate', name: 'insight_rate', 'aria-label': '仕入目標価格の利益率（%）' }),
              element('span', { 'aria-hidden': 'true' }, '%')),
            element('b', { id: 'insight-target' })),
          element('p', { id: 'insight-status', class: 'meta', role: 'status' })),
        element('div', { class: 'meta' },
          element('span', { id: 'amazon-purchases' })),
        // 2026-11-30 登録済みの並び：Keepaの2つのボタン → 保存の行 → 追加の行 → 追加した通りの一覧。
        element('section', { class: 'keepa' },
          element('div', { class: 'status-row' },
            button('keepa', 'Keepaのデータ'),
            element('a', { id: 'chart', target: '_blank', rel: 'noopener noreferrer' }, 'Keepaのグラフ')),
          status('keepa-status'),
          element('dl', { id: 'keepa-metrics', hidden: '' })),
        // 2026-12-22 ユーザー指示：登録の欄（C）を基本に、変更・追加の欄も同じ5行にそろえる。
        // 型番｜メーカー／ジャンル｜サイズ区分／付属品・状態｜色｜回転／メモ／品番｜金額 円｜利益率 %｜ボタン
        element('form', { id: 'catalog-price-form', class: 'entry', hidden: '' }, ...entryRows('save-catalog-price', '変更', true)),
        // 付属品・状態の通りの追加：型番〜サイズ区分は元の商品のもの（通りは商品の型番などをそのまま使う）。
        // 2026-12-22 通りにも重ならない品番が付く（追加すると付く番号を出し、変えればその番号へ移す）。
        element('form', { id: 'option-form', class: 'entry add-rows', hidden: '' }, ...entryRows('add-option', '追加', true, true)),
        status('option-status'),
        status('catalog-message'),
        element('a', { id: 'catalog-login', href: 'https://test-repo-delivery.vercel.app/', target: '_blank',
          rel: 'noopener noreferrer', hidden: '' }, '管理アプリでログイン'),
        status('catalog-price-status'),
        element('form', { id: 'registration', class: 'entry', hidden: '' },
          // 2026-11-30 並び：型番｜メーカー／ジャンル｜サイズ区分／付属品・状態｜色｜回転／金額｜利益率｜追加。回転と追加は同じ幅。
          element('div', { class: 'reg-row base-row' },
            field('型番', 'input', 'model_no', { maxlength: '160', placeholder: '型番' }, 'base-field'),
            field('メーカー', 'input', 'maker', { maxlength: '160', placeholder: 'メーカー' }, 'base-field')),
          element('div', { class: 'reg-row base-row' },
            field('ジャンル', 'select', 'genre', {}, 'base-field'),
            field('サイズ区分', 'select', 'shipping_category', {}, 'base-field')),
          // 2026-12-19 ユーザー指示：Amazonの出品に電池の情報が要る商品だけ出す。値は自動で入る（直したいときだけ直す）。
          element('div', { class: 'reg-row base-row', id: 'battery-row', hidden: '' },
            element('span', { class: 'battery-cell' }, '電池',
              element('input', { name: 'battery_count', 'data-number': 'integer', maxlength: '3', placeholder: '自動', 'aria-label': '電池の数' }), '個'),
            element('span', { class: 'battery-cell' }, '電池の合計',
              element('input', { name: 'battery_weight', 'data-number': 'decimal', maxlength: '8', placeholder: '自動', 'aria-label': '電池の重量（合計グラム）' }), 'g')),
          element('div', { class: 'reg-row' },
            field('付属品・状態', 'input', 'variant_label', { maxlength: '80', placeholder: '付属品・状態（任意）' }, 'label-field'),
            field('色', 'input', 'color', { maxlength: '40', placeholder: '色（任意）' }, 'color-field'),
            field('回転', 'select', 'turnover', {}, 'fit')),
          // 2026-12-22 ユーザー指示：メモの行は品番・金額の行の上。
          memo(),
          // 2026-11-30 ユーザー指示：登録される品番を金額の左に出し、変えられるようにする（4桁が入る幅）。
          // 右端を上の行にそろえる：品番＋金額＋円は付属品・状態の幅、利益率＋%は色の幅、追加は回転の幅。
          element('div', { class: 'reg-row money-row' },
            element('span', { class: 'money-cell' },
              field('品番', 'input', 'product_no', { 'data-number': 'integer', maxlength: '5', placeholder: '品番' }, 'number-field'),
              field('販売想定金額（円）', 'input', 'list_price', { ...priceAttributes, placeholder: '金額' }, 'money-field'),
              element('span', { class: 'unit', 'aria-hidden': 'true' }, '円')),
            element('span', { class: 'rate-cell' },
              field('利益率（%）', 'input', 'target_profit_rate', { ...rateAttributes, placeholder: '利益率' }, 'rate-field'),
              element('span', { class: 'unit', 'aria-hidden': 'true' }, '%')),
            element('button', { id: 'register', type: 'submit', class: 'primary fit' }, '追加'))),
        // 通りの一覧は、どのページでも追加の行の下。
        element('div', { id: 'catalog-variants', hidden: '' }))));
}

// 2026-12-21 ユーザー指示：登録のカードと価格変更のカードを分ける（一緒だと分からなくなる）。
// 価格変更のカードは別の枠（content.js の priceHost）で、登録のカードの反対側に出す。このASINで出品中の在庫があるときだけ出す。
export function createPriceCardMarkup() {
  const element = (tag, attributes = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  };
  return element('section', { id: 'listing-prices', class: 'price-card', hidden: '' },
    element('header', {}, element('h2', {}, '価格変更')),
    element('div', { class: 'price-card-body' },
      element('div', { id: 'listing-market', class: 'meta' }),
      element('div', { id: 'listing-price-rows' }),
      element('p', { id: 'listing-price-status', role: 'status' })));
}

// 2026-12-22 ユーザー指示：登録の欄（C）を基本に、変更・追加・一覧の1件を同じ5行にそろえる。
// 型番｜メーカー／ジャンル｜サイズ区分／付属品・状態｜色｜回転／メモ／品番｜金額 円｜利益率 %｜ボタン。
// inherit は型番〜サイズ区分を触れない欄にする（通りは元の商品の値をそのまま使うため）。
function buildEntryRows(element, memo, priceAttributes, rateAttributes, buttonId, buttonLabel, withNumber, inherit) {
  const lock = inherit ? { disabled: '', 'data-inherit': '' } : {};
  return [
    element('div', { class: 'reg-row base-row' },
      element('input', { name: 'model_no', maxlength: '160', placeholder: '型番', 'aria-label': '型番', ...lock }),
      element('input', { name: 'maker', maxlength: '160', placeholder: 'メーカー', 'aria-label': 'メーカー', ...lock })),
    element('div', { class: 'reg-row base-row' },
      element('select', { name: 'genre', 'aria-label': 'ジャンル', ...lock }),
      element('select', { name: 'shipping_category', 'aria-label': 'サイズ区分', ...lock })),
    element('div', { class: 'reg-row' },
      element('input', { name: 'variant_label', maxlength: '80', placeholder: '付属品・状態（任意）', 'aria-label': '付属品・状態' }),
      element('input', { name: 'color', maxlength: '40', placeholder: '色（任意）', 'aria-label': '色' }),
      element('select', { name: 'turnover', class: 'fit', 'aria-label': '回転' })),
    memo(),
    element('div', { class: 'reg-row money-row' },
      element('span', { class: 'money-cell' },
        ...(withNumber ? [element('input', { 'data-number': 'integer', maxlength: '5', name: 'product_no', class: 'number', placeholder: '品番', 'aria-label': '品番' })] : []),
        element('input', { ...priceAttributes, name: 'list_price', class: 'money', placeholder: '金額', 'aria-label': '販売想定金額（円）' }),
        element('span', { class: 'unit', 'aria-hidden': 'true' }, '円')),
      element('span', { class: 'rate-cell' },
        element('input', { ...rateAttributes, name: 'target_profit_rate', class: 'rate', placeholder: '利益率', 'aria-label': '利益率（%）' }),
        element('span', { class: 'unit', 'aria-hidden': 'true' }, '%')),
      element('button', { ...(buttonId ? { id: buttonId } : {}), type: 'submit', class: 'primary fit' }, buttonLabel)),
  ];
}

// 一覧の1件（同じ型番の別のASIN・付属品の通り）。上にASINだけを出し、下は変更の欄と同じ5行。
export function createEntryForm({ asin, withNumber, inherit }) {
  const element = (tag, attributes = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  };
  const memo = () => element('div', { class: 'reg-row memo-row' },
    element('textarea', { name: 'note', rows: '1', maxlength: '500', placeholder: 'メモ（任意）', 'aria-label': 'メモ' }));
  return element('form', { class: 'entry variant-entry' },
    element('p', { class: 'entry-asin meta' }, asin ?? ''),
    ...buildEntryRows(element, memo, { 'data-number': 'money', maxlength: '11' }, { 'data-number': 'integer', maxlength: '2' }, '', '変更', withNumber, inherit),
    element('p', { class: 'entry-status meta', role: 'status' }));
}
