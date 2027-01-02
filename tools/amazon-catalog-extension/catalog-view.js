import {
  PRODUCT_GENRES, PRODUCT_TURNOVER, PRODUCT_SHIPPING_CATEGORIES, genreForCategory,
} from './product-estimates.js';
import { catalogShippingSize, missingCatalogFields, shippingCategory, sizeTier } from './shipping.js';
import { enhanceNumberInput, enhanceNumberInputs, formValues } from './number-input.js';
import { createEntryForm } from './catalog-markup.js';

// 2026-12-02 型番からメルカリの検索結果のURLを作る。Amazonの型番に混じる見えない文字（向きの印など）は除く。
// 2026-12-04 ユーザー指示：相場価格が入っていたら、自作フリマウォッチのような範囲と並びにする。
// 下限は仕入目標価格の0.5倍、上限は相場価格の1.2倍（どちらも円未満は切り上げ）。例：相場6,980円・仕入目標3,734円 → 1,867〜8,376円。
// 新しい順。販売状況では絞らない（ユーザー指示「販売中だけにはしないで」）。
export function mercariSearchUrl(model, range = null) {
  const keyword = String(model ?? '').replace(/[​-‏‪-‮⁠-⁤﻿]/g, '').trim();
  const params = new URLSearchParams({ keyword });
  const positive = value => Number.isSafeInteger(value) && value > 0;
  if (positive(range?.market)) {
    if (positive(range.target)) params.set('price_min', String(Math.floor((range.target * 5 + 9) / 10)));
    params.set('price_max', String(Math.floor((range.market * 12 + 9) / 10)));
    params.set('sort', 'created_time');
    params.set('order', 'desc');
  }
  return 'https://jp.mercari.com/search?' + params.toString().replace(/\+/g, '%20');
}

// 2026-12-07 ユーザー指示：付属品をメモに入れるのは石嶋さん（OO）だけ。
const ACCESSORY_MEMO_OWNERS = new Set(['0c0570bb-ee4d-4f44-9cb8-b81728d96083']);

// 付属品の文を整える：「付属品：」などの見出しは付けず付属品だけにし（2026-12-07 ユーザー指示「付属品の文言はいらない」）、同じ内容の行は1行にする。500文字まで。
export function tidyAccessories(value) {
  if (typeof value !== 'string') return null;
  // 見出しは【付属品】か「付属品：」の形だけ（「付属のケーブル」の「付属」は取らない）。
  const word = '(?:付属品|付属物|付属|同梱品|同梱物|内容物|セット内容)';
  const head = new RegExp('^(?:【\\s*' + word + '\\s*】\\s*[:：]?|' + word + '\\s*[:：])\\s*');
  const seen = new Set();
  const lines = [];
  for (const raw of value.split('\n')) {
    let line = raw.trim();
    if (!line) continue;
    let body = line;
    for (let i = 0; i < 10 && head.test(body); i += 1) body = body.replace(head, '');
    if (!body) continue;
    line = body;
    const key = body.normalize('NFKC').replace(/\s+/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(line);
  }
  const text = lines.join('\n');
  return text ? text.slice(0, 500) : null;
}

export function mountCatalogView(root, priceRoot = null) {
  const $ = selector => root.querySelector(selector);
  const $price = selector => priceRoot?.querySelector(selector) ?? null; // 価格変更のカード（別の枠）
  // 2026-12-22 数字の欄：全角でも半角で入り、金額はカンマが付く（number-input.js）。
  enhanceNumberInputs(root);
  const form = $('#registration');
  const fields = form.elements;
  const priceForm = $('#catalog-price-form');
  const priceInput = priceForm.elements.list_price;
  const rateInput = priceForm.elements.target_profit_rate;
  const noteInput = priceForm.elements.note;
  const modelInput = priceForm.elements.model_no; // 2026-12-22 登録済みの型番を直す欄
  const savePrice = $('#save-catalog-price');
  const loginLink = $('#catalog-login');
  const format = new Intl.NumberFormat('ja-JP');
  const dateFormat = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const yen = value => value === null ? '—' : format.format(value) + '円';
  let product;
  let catalogItem;

  let userId;
  let ownerId = '';
  let owners = [];
  let canRegister = false;
  let quota;
  let packageInfo;
  // AmazonのAPIで読んだ箱の大きさ。undefined＝まだ、null＝Amazonに無い・読めなかった。
  let amazonPackage;
  let shippingCategoryEdited = false;
  let makerEdited = false;
  fields.maker.addEventListener('input', () => { makerEdited = true; });
  let keepaBusy = false;
  let checking = false;
  let saving = false;
  let checkAgain = false;
  let checkedOnce = false; // 登録状況を1回でも確かめたか
  let keepaMessage = '';
  // 2026-11-30 出品○×・相場・振込想定・仕入れ目標（商品ページを開いたときに1回だけ読み込む）。
  const insight = $('#amazon-insight');
  const marketInput = $('#market-price');
  let insightAsin = null;
  let insightPayout = null;
  let insightAccessories = null;
  let payoutTimer = null;
  let payoutRequest = 0;
  // 決まりの利益率：振込想定1万円以下23%・5万円以下20%・5万円超は低回転20%／それ以外17%（5万円超の低回転は2026-12-04 ユーザー指定）。
  const ruleRate = (payout, rate, turnover = null) => rate ?? (payout <= 10000 ? 23 : payout <= 50000 ? 20 : turnover === '低' ? 20 : 17);
  // 回転：登録済みなら商品の回転、未登録なら登録欄で選んだ回転。
  const currentTurnover = () => catalogItem ? catalogItem.turnover ?? null : fields.turnover?.value || null;
  // 2026-11-30 ユーザー指示：出品○×を押すと、セラーセントラルのこのASINの出品ページ（×で申請が要るときは
  // AmazonのAPIが返した申請ページ）を新しいタブで開く。左がAmazon1、右がAmazon2（それぞれのアカウントでログインして使う）。
  const sellerLink = (asin, value) => {
    try {
      const url = new URL(value?.link || '');
      if (url.protocol === 'https:' && url.hostname === 'sellercentral.amazon.co.jp') return url.href;
    } catch { /* 下の出品ページを使う */ }
    return 'https://sellercentral.amazon.co.jp/abis/listing/syh?asin=' + encodeURIComponent(asin);
  };
  function showEligibility(id, side, value) {
    const node = $('#' + id);
    node.replaceChildren();
    node.className = 'eligible ' + side + (value === undefined ? '' : value === null ? ' unknown' : value.ok ? ' ok' : ' ng');
    if (value === undefined) { node.textContent = '確認中…'; return; }
    if (value === null) { node.textContent = '出品 確認できません'; return; }
    const account = id === 'eligible-1' ? 'Amazon1' : 'Amazon2';
    const link = Object.assign(document.createElement('a'), {
      href: sellerLink(product.asin, value), target: '_blank', rel: 'noopener noreferrer',
      title: account + '：' + (value.ok ? 'セラーセントラルで出品する' : 'セラーセントラルで確認・申請する'),
    });
    link.textContent = value.ok ? '出品○' : '出品×';
    if (!value.ok) {
      const why = document.createElement('span');
      why.className = 'why';
      why.textContent = value.reason || '';
      link.append(why);
    }
    node.append(link);
  }
  // 利益率：手で入れた値があればそれ、無ければ決まり（商品の利益率、空欄なら23／20／17%）。
  const insightRate = $('#insight-rate');
  let rateTouched = false;
  let mercariBase = null;
  let mercariRange = null;
  function showInsightAmounts() {
    const market = Number(marketInput.value);
    const ok = Number.isSafeInteger(market) && market > 0 && Number.isSafeInteger(insightPayout);
    if (!rateTouched) {
      const base = Number.isSafeInteger(insightPayout) ? insightPayout : market;
      insightRate.value = Number.isSafeInteger(base) && base > 0 ? ruleRate(base, catalogItem?.target_profit_rate ?? null, currentTurnover()) : '';
    }
    const rate = Number(insightRate.value);
    const rateOk = insightRate.value !== '' && Number.isSafeInteger(rate) && rate >= 0 && rate <= 99;
    $('#insight-payout').textContent = ok ? yen(insightPayout) : '—';
    const target = ok && rateOk ? Math.max(0, insightPayout - Math.round(market * rate / 100)) : null;
    $('#insight-target').textContent = target !== null ? yen(target) : '—';
    // メルカリの矢印：相場価格が入っていれば、下限＝仕入目標価格の0.5倍、上限＝相場価格の1.2倍で検索する。
    const nextBase = Number.isSafeInteger(market) && market > 0 ? market + ':' + (target ?? '') : null;
    if (mercariBase !== nextBase) { mercariBase = nextBase; mercariRange = nextBase === null ? null : { market, target }; showModel(); }
    fillBottomRates();
  }
  insightRate.addEventListener('input', () => {
    rateTouched = insightRate.value !== '';
    showInsightAmounts();
  });
  async function loadInsight() {
    if (!product || insightAsin === product.asin) return;
    const asin = product.asin;
    insightAsin = asin;
    rateTouched = false;
    // 前の商品の相場価格でメルカリを検索しないよう、読み直すまで範囲なしに戻す。
    if (mercariBase !== null) { mercariBase = null; mercariRange = null; showModel(); }
    // 2026-12-04（Codex指摘）：商品が変わったら前の商品の相場価格と、計算中の振込想定を捨てる。
    clearTimeout(payoutTimer);
    ++payoutRequest;
    insightPayout = null;
    marketInput.value = '';
    // 前の商品の付属品を入れた欄は空に戻す。手で直した欄と、新しい商品の保存済みメモが入った欄は残す
    // （2026-12-07 Codex指摘：欄の中身が前に入れた付属品そのもののときだけ消す）。
    const previousAccessories = insightAccessories;
    insightAccessories = null;
    for (const input of noteInputs()) {
      if (input.dataset.accessoryDefault && input.dataset.accessoryDefault !== asin && input.dataset.edited !== '1'
        && previousAccessories && input.value === previousAccessories) input.value = '';
      delete input.dataset.accessoryDefault;
    }
    for (const input of [...bottomPrices(), ...bottomRates()]) delete input.dataset.edited;
    insight.hidden = false;
    showEligibility('eligible-1', 'left');
    showEligibility('eligible-2', 'right');
    $('#insight-status').textContent = '';
    amazonPackage = undefined;
    showSizeTier();
    showBattery(null);
    try {
      const result = await send('catalog-insight', { asin });
      // 2026-12-04（Codex指摘）：待っているあいだに商品が変わっていたら、この結果は捨てる。
      if (insightAsin !== asin) return;
      showEligibility('eligible-1', 'left', result.eligibility?.['amazon-1'] ?? null);
      showEligibility('eligible-2', 'right', result.eligibility?.['amazon-2'] ?? null);
      const size = result.packageSize;
      amazonPackage = size ? { sidesMm: [size.lengthMm, size.widthMm, size.heightMm], weightG: size.weightG } : null;
      showSizeTier();
      // 待っているあいだに手で入れた値は消さない。
      if ($('#battery-row').dataset.edited !== '1') showBattery(result.battery);
      const apiGenre = genreForCategory(result.category?.root);
      if (apiGenre && genreSource !== 'user' && genreSource !== 'saved') { fields.genre.value = apiGenre; genreSource = 'api'; }
      if (!marketInput.value && result.market) marketInput.value = result.market;
      insightAccessories = tidyAccessories(result.accessories);
      // 振込想定は、欄の相場価格が取ってきた相場価格と同じときだけ使う（待っているあいだに手で入れた相場とは混ぜない）。
      insightPayout = Number.isSafeInteger(result.payout) && Number(marketInput.value) === Number(result.market) ? result.payout : null;
      // 取れなかった（Amazonの呼び出し制限など）と、出品が無いを分けて出す。
      // 2026-11-30 価格巡回と同じ決まり：実績ありはAmazon（FBA・非常に良いの最安値）、実績無しはKeepa（直近5件の中央値）。
      const keepa = result.marketSource === 'keepa';
      const marketFailed = !result.market && (result.trace ?? []).some(line => line.includes(keepa ? 'Keepa' : '中古の出品'));
      $('#insight-status').textContent = result.market
        ? (keepa ? '相場価格：Keepaの直近5件の中央値' : '相場価格：FBA・非常に良いの最安値')
        : marketFailed
          ? (keepa ? '相場価格をKeepaから取れませんでした。' : '相場価格をAmazonから取れませんでした。') + '少し待ってページを開き直すか、相場価格を入れてください。'
          : keepa ? 'Keepaに条件に合う出品なし' : 'FBA・非常に良いの出品なし';
      if (marketInput.value && insightPayout === null) await refreshPayout();
      if (insightAsin !== asin) return;
      fillBottomDefaults();
    } catch (error) {
      if (insightAsin !== asin) return;
      showEligibility('eligible-1', 'left', null);
      showEligibility('eligible-2', 'right', null);
      $('#insight-status').textContent = error.message;
      amazonPackage = null;
      showSizeTier();
      if (error.code === 'login-required') { insight.hidden = true; insightAsin = null; }
    }
    showInsightAmounts();
  }
  async function refreshPayout() {
    const market = Number(marketInput.value);
    const ticket = ++payoutRequest;
    insightPayout = null;
    if (!Number.isSafeInteger(market) || market <= 0) { showInsightAmounts(); return; }
    $('#insight-payout').textContent = '計算中…';
    try {
      const result = await send('catalog-payout', { asin: product.asin, price: market });
      if (ticket !== payoutRequest) return;
      insightPayout = result.payout;
      $('#insight-status').textContent = '';
    } catch (error) {
      if (ticket !== payoutRequest) return;
      $('#insight-status').textContent = error.message;
    }
    showInsightAmounts();
  }
  // 相場を書き換えたら、その金額で振込想定・仕入れ目標を出し直す（下の金額の欄とは別）。
  marketInput.addEventListener('input', () => {
    clearTimeout(payoutTimer);
    // 前の振込想定は捨てる（新しい相場と混ぜて仕入目標価格・メルカリの範囲を出さない）。計算中の古い結果も無効にする。
    ++payoutRequest;
    insightPayout = null;
    showInsightAmounts();
    payoutTimer = setTimeout(() => { void refreshPayout(); }, 700);
    fillBottomDefaults();
  });

  // 2026-12-22 ユーザー指示：サイズ区分は短く「モニター」「ブルーレイ」「Amazon（標準）」のように出す（Amazonは箱の大きさの区分）。
  const SHIPPING_SHORT = { モ: 'モニター', ブ: 'ブルーレイ', 小: 'Amazon' };
  const CHOICES = { genre: [PRODUCT_GENRES, 'ジャンル'], turnover: [PRODUCT_TURNOVER, '回転'], shipping_category: [PRODUCT_SHIPPING_CATEGORIES, 'サイズ区分'] };
  function fillSelect(select, name) {
    if (!select || select.options.length) return;
    const [values, placeholder] = CHOICES[name];
    select.add(new Option(placeholder, ''));
    for (const item of values) select.add(typeof item === 'string' ? new Option(item, item) : new Option(SHIPPING_SHORT[item.value] ?? item.label, item.value));
  }
  function fillChoices(target) { for (const name of Object.keys(CHOICES)) fillSelect(target.elements[name], name); }
  // 登録済みの商品のAmazonの区分（小型・標準・大型・特大型）を「Amazon（標準）」の形で出す。
  function setTierLabel(select, tier) {
    const option = [...select.options].find(entry => entry.value === '小');
    if (option) option.textContent = tier ? 'Amazon（' + tier + '）' : 'Amazon';
  }
  function options(name) { fillSelect(fields[name], name); }
  options('genre', PRODUCT_GENRES, 'ジャンル');
  // 2026-12-07 ジャンルの決め方：ページの表示（パンくず）で仮に入れ、AmazonのAPI（カタログのカテゴリ）が届いたらそちらで決め直す。
  // 手で選んだジャンルと、同じ型番の登録済みジャンルは変えない。
  let genreSource = '';
  fields.genre.addEventListener('change', () => { genreSource = 'user'; });
  options('turnover', PRODUCT_TURNOVER, '回転');
  options('shipping_category', PRODUCT_SHIPPING_CATEGORIES, 'サイズ区分');
  const optionForm = $('#option-form');
  // 2026-11-30 ユーザー指示：下の追加の行の金額も、相場価格と同じ金額を入れる（手で変えたらそのまま）。
  // 2026-12-04 ユーザー指示：下の利益率も、上の仕入目標価格の利益率と同じ決まり（23／20／17%、商品の利益率があればそれ）を初期値にする（手で変えたらそのまま）。
  const bottomPrices = () => [fields.list_price, optionForm.elements.list_price];
  const bottomRates = () => [fields.target_profit_rate, optionForm.elements.target_profit_rate];
  for (const input of [...bottomPrices(), ...bottomRates()]) input.addEventListener('input', () => {
    if (input.value === '') delete input.dataset.edited; else input.dataset.edited = '1';
  });
  function fillBottomRates() {
    // 金額がまだ無く上が空のときも、商品に登録済みの利益率があればそれを使う。
    const saved = catalogItem?.target_profit_rate;
    const rate = insightRate.value !== '' ? insightRate.value : saved === null || saved === undefined ? '' : String(saved);
    for (const input of bottomRates()) {
      if (input.dataset.edited === '1') continue;
      if (rate !== '') input.value = rate;
      else if (input.value === '') input.value = '20';
    }
  }
  // 2026-11-30 ユーザー指示：未登録の登録欄に、登録したら付く品番を出す（手で変えたらその番号で登録）。
  const numberInput = fields.product_no;
  let numberTimer;
  let numberTicket = 0;
  numberInput.addEventListener('input', () => {
    if (numberInput.value === '') delete numberInput.dataset.edited; else numberInput.dataset.edited = '1';
  });
  function refreshNumber() {
    clearTimeout(numberTimer);
    numberTimer = setTimeout(async () => {
      if (form.hidden || !ownerId || numberInput.dataset.edited === '1') return;
      const ticket = ++numberTicket;
      try {
        const next = await send('catalog-number-preview', { asin: product.asin, ownerId, model: fields.model_no.value, maker: fields.maker.value });
        if (ticket === numberTicket && numberInput.dataset.edited !== '1') numberInput.value = next ?? '';
      } catch {
        if (ticket === numberTicket && numberInput.dataset.edited !== '1') numberInput.value = '';
      }
    }, 300);
  }
  fields.model_no.addEventListener('input', refreshNumber);
  fields.maker.addEventListener('input', refreshNumber);
  // 2026-12-04 回転を選び直したら、決まりの利益率（振込5万円超は低回転20%）を出し直す。
  fields.turnover.addEventListener('change', showInsightAmounts);
  // 登録済みの変更の行：手で触った欄に印を付ける（読み直しで戻さないため）。
  for (const input of priceForm.elements) {
    if (input.tagName === 'BUTTON') continue;
    input.addEventListener('input', () => { input.dataset.edited = '1'; });
  }
  // 2026-12-22 ユーザー指示：追加の欄の金額・利益率は、元の商品（同じ型番の商品）の値を最初から入れる。無ければ相場。
  const basePrice = input => input === optionForm.elements.list_price ? catalogItem?.list_price
    : input === fields.list_price && !catalogItem ? group?.first?.list_price : null;
  const baseRate = input => input === optionForm.elements.target_profit_rate ? catalogItem?.target_profit_rate
    : input === fields.target_profit_rate && !catalogItem ? group?.first?.target_profit_rate : null;
  function fillBottomDefaults() {
    for (const input of bottomPrices()) {
      if (input.dataset.edited === '1') continue;
      const base = basePrice(input);
      input.value = base != null && base > 0 ? String(base) : marketInput.value;
    }
    fillBottomRates();
    for (const input of bottomRates()) {
      const base = baseRate(input);
      if (input.dataset.edited !== '1' && base != null) input.value = String(base);
    }
    fillAccessoryMemo();
  }
  // 2026-12-07 ユーザー指示（石嶋さんだけ）：メモの初めの値に、Amazonのカタログ（API）から読んだ付属品を入れる。
  // 欄が空で手で触っていないときだけ入れる。入れた後も手で直せる（直した欄は読み直しで戻さない）。
  const noteInputs = () => [fields.note, noteInput, optionForm.elements.note].filter(Boolean);
  for (const input of [fields.note, optionForm.elements.note].filter(Boolean)) {
    input.addEventListener('input', () => { input.dataset.edited = '1'; });
  }
  function fillAccessoryMemo() {
    if (!ACCESSORY_MEMO_OWNERS.has(ownerId) || !insightAccessories || !product || insightAsin !== product.asin) return;
    for (const input of noteInputs()) {
      if (input.dataset.edited === '1' || input.value.trim()) continue;
      input.value = insightAccessories;
      input.dataset.accessoryDefault = product.asin;
    }
  }
  fillChoices(priceForm);
  fillChoices(optionForm);
  // 通りの追加の欄：型番〜サイズ区分は元の商品の値（触れない欄）。
  // 2026-12-22 通りを追加したら付く品番を出す（手で変えたら、追加の後にその番号へ移す）。
  const optionNumber = optionForm.elements.product_no;
  optionNumber.addEventListener('input', () => { if (optionNumber.value === '') delete optionNumber.dataset.edited; else optionNumber.dataset.edited = '1'; });
  let optionNumberTicket = 0;
  async function refreshOptionNumber() {
    if (!catalogItem?.id || !product || optionNumber.dataset.edited === '1') return;
    const ticket = ++optionNumberTicket;
    try {
      const next = await send('catalog-option-number-preview', { asin: product.asin, productId: catalogItem.id });
      if (ticket === optionNumberTicket && optionNumber.dataset.edited !== '1') optionNumber.value = next ?? '';
    } catch {
      if (ticket === optionNumberTicket && optionNumber.dataset.edited !== '1') optionNumber.value = '';
    }
  }
  function fillInherited() {
    const target = optionForm.elements;
    for (const name of ['model_no', 'maker', 'genre', 'shipping_category']) target[name].value = catalogItem?.[name] ?? '';
    setTierLabel(target.shipping_category, catalogItem?.amazon_size_tier);
    if (optionForm.dataset.itemId !== (catalogItem?.id ?? '')) { delete optionNumber.dataset.edited; optionForm.dataset.itemId = catalogItem?.id ?? ''; }
    void refreshOptionNumber();
  }
  let group = null;

  // 同じ番号の通りを並べる。このASINの付属品・状態の通りは金額・利益率をその場で保存できる。
  function showGroup(item) {
    const list = $('#catalog-variants');
    // 2026-11-30 別の管理者の商品も、自分の商品と同じように保存・追加できる。
    const mine = Boolean(item?.is_active);
    const rows = (group?.items ?? []).filter(entry => !(item && entry.kind === 'product' && entry.id === item.id));
    // 2026-12-22 ユーザー指示：一覧の1件も、変更の欄と同じ5行。上にASINだけを出す。
    // 画面に戻るたびの読み直しで、打ちかけの1件は作り直さない（打った文字を消さない）。
    const kept = new Map([...list.querySelectorAll('.variant-entry')].map(block => [block.dataset.key, block]));
    list.replaceChildren(...rows.map(entry => {
      const old = kept.get(entry.kind + ':' + entry.id);
      return old?.dataset.edited === '1' ? old : entryBlock(entry, item);
    }));
    list.hidden = !list.childElementCount;
    optionForm.hidden = !mine || !canRegister;
    if (item?.turnover) optionForm.elements.turnover.value = item.turnover;
    $('#add-option').textContent = '追加';
    // 未登録で同じ型番がある：色・付属品・状態・金額だけ入れて、その番号に追加する。
    const join = !item && Boolean(group);
    form.dataset.mode = join ? 'group' : '';
    if (join) {
      const first = group.first;
      fields.model_no.value = first.model_no ?? fields.model_no.value;
      showModel();
      fields.maker.value = first.maker ?? fields.maker.value;
      if (first.genre) { fields.genre.value = first.genre; genreSource = 'saved'; }
      if (first.turnover) fields.turnover.value = first.turnover;
      if (first.shipping_category) fields.shipping_category.value = first.shipping_category;
      // 2026-12-22 ユーザー指示：同じ型番の別ASINのページも「未登録」のまま、登録の欄（C）で追加する。下に同じ型番の商品を並べる。
    }
    $('#register').textContent = '追加';
  }

  // 一覧の1件（同じ型番の別のASINの商品、付属品の通り）。「変更」でその商品・通りを直す。
  const sameText = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();
  function entryBlock(entry, item) {
    const isOption = entry.kind === 'option';
    const owner = isOption ? (group?.items.find(other => other.kind === 'product' && other.id === entry.product_id) ?? item ?? {}) : entry;
    const block = createEntryForm({ asin: owner.asin ?? '', withNumber: true, inherit: isOption });
    block.dataset.key = entry.kind + ':' + entry.id;
    block.addEventListener('input', () => { block.dataset.edited = '1'; });
    enhanceNumberInputs(block);
    fillChoices(block);
    const el = block.elements;
    const shown = {
      model_no: owner.model_no ?? '', maker: owner.maker ?? '', genre: owner.genre ?? '', shipping_category: owner.shipping_category ?? '',
      variant_label: (isOption ? entry.label : entry.variant_label) ?? '', color: entry.color ?? '', turnover: entry.turnover ?? '',
      note: entry.note ?? '', list_price: entry.list_price ?? '', target_profit_rate: entry.target_profit_rate ?? '',
    };
    for (const [name, value] of Object.entries(shown)) el[name].value = value;
    if (el.product_no) el.product_no.value = entry.product_no ?? '';
    setTierLabel(el.shipping_category, owner.amazon_size_tier);
    const status = block.querySelector('.entry-status');
    if (!canRegister) for (const control of el) control.disabled = true;
    block.addEventListener('submit', async event => {
      event.preventDefault();
      if (saving || !canRegister || !(await waitIdle()) || saving) return;
      const changes = {};
      for (const name of isOption ? ['variant_label', 'color', 'turnover', 'note'] : ['maker', 'genre', 'shipping_category', 'variant_label', 'color', 'turnover']) {
        if (!sameText(el[name].value, shown[name])) changes[name] = el[name].value;
      }
      if (!isOption && 'shipping_category' in changes) changes.shipping_size = catalogShippingSize(changes.shipping_category, null) || null;
      if (isOption && !el.variant_label.value.trim() && !el.color.value.trim()) { status.textContent = '付属品・状態か色を入れてください。'; return; }
      if (!isOption && !el.model_no.value.trim()) { status.textContent = '型番を入れてください。'; return; }
      saving = true;
      const controls = [...el].filter(control => !control.hasAttribute('data-inherit'));
      for (const control of controls) control.disabled = true;
      status.textContent = '変更しています…';
      try {
        if (isOption) {
          await send('catalog-update-option', {
            pageAsin: product.asin, asin: owner.asin ?? product.asin, id: entry.id, userId, previousPrice: entry.list_price ?? null, price: el.list_price.value,
            previousRate: entry.target_profit_rate ?? null, rate: el.target_profit_rate.value, payout: entry.payout_estimate ?? null,
            // 回転を空にした通りは元の商品の回転を使う（Codex指摘：計算も同じ回転で）。
            turnover: ('turnover' in changes ? changes.turnover || owner.turnover : entry.turnover ?? owner.turnover) ?? null, changes,
          });
          // 2026-12-22 通りの品番を変えたら、その番号へ移す（間の番号は1つずつずれる）。
          const wanted = Number(el.product_no.value);
          if (el.product_no.value !== '' && Number.isSafeInteger(wanted) && wanted >= 1 && wanted !== entry.product_no) {
            await send('catalog-move-option-number', { pageAsin: product.asin, asin: product.asin, id: entry.id, userId, to: wanted });
          }
        } else {
          const updated = await send('catalog-update-price', {
            pageAsin: product.asin, asin: entry.asin, id: entry.id, userId, previousPrice: entry.list_price ?? null, price: el.list_price.value,
            previousRate: entry.target_profit_rate ?? null, rate: el.target_profit_rate.value, payout: entry.payout_estimate ?? null,
            turnover: entry.turnover ?? null, note: el.note.value, previousModel: entry.model_no ?? null, model: el.model_no.value, changes,
          });
          const wanted = Number(el.product_no.value);
          if (el.product_no.value !== '' && Number.isSafeInteger(wanted) && wanted >= 1 && wanted !== updated.product_no) {
            await send('catalog-move-number', { pageAsin: product.asin, asin: entry.asin, id: entry.id, userId, to: wanted });
          }
        }
        status.textContent = '変更しました。';
        delete block.dataset.edited;
        checkAgain = true;
      } catch (error) {
        status.textContent = error.message;
      } finally {
        saving = false;
        for (const control of controls) control.disabled = false;
        if (checkAgain) {
          checkAgain = false;
          void check();
        }
      }
    });
    return block;
  }

  // 2026-12-22 押したときに登録状況の読み直し中でも、終わるのを待ってから保存する（1回目の押しを無視しない）。
  async function waitIdle() {
    for (let i = 0; i < 600 && checking; i += 1) await new Promise(resolve => setTimeout(resolve, 50));
    if (checking) $('#catalog-message').textContent = '登録状況の確認が終わらないため保存できませんでした。もう一度押してください。';
    return !checking;
  }

  async function send(type, payload = {}) {
    const response = await chrome.runtime.sendMessage({ type, ...payload });
    if (!response?.ok) throw Object.assign(
      new Error(response?.message || '拡張機能との通信に失敗しました。'), { code: response?.code });
    return response.data;
  }

  function showModel() {
    const model = fields.model_no.value.trim();
    $('#model-text').textContent = model;
    $('#model-display').hidden = !model;
    const mercari = $('#mercari-search');
    mercari.hidden = !model;
    if (model) mercari.href = mercariSearchUrl(model, mercariRange);
    else mercari.removeAttribute('href');
  }
  fields.model_no.addEventListener('input', showModel);
  fields.shipping_category.addEventListener('change', () => { shippingCategoryEdited = true; });

  function suggestShipping(keepa) {
    packageInfo = keepa?.packageInfo ?? packageInfo ?? product.packageInfo;
    if (!shippingCategoryEdited) {
      const categories = [...product.categories, ...(keepa?.categories ?? [])];
      fields.shipping_category.value = shippingCategory(categories, product.title || keepa?.title || '', packageInfo) || '小';
    }
    showSizeTier();
  }
  // 2026-12-19 ユーザー指示：サイズ区分は AmazonのAPI で読んだ箱の大きさから自動で入れる（モニター・ブルーレイは モ・ブ）。
  function showSizeTier() {
    const option = [...fields.shipping_category.options].find(entry => entry.value === '小');
    const tier = sizeTier(amazonPackage);
    if (option) option.textContent = tier ? 'Amazon（' + tier + '）' : amazonPackage === undefined ? 'Amazon（読み込み中…）' : 'Amazon（自動）';
  }

  // 2026-12-19 ユーザー指示：Amazonの出品に要る電池の数・重量。要る商品だけ、自動で決めた値を入れて出す。
  function showBattery(battery) {
    $('#battery-row').hidden = !battery;
    fields.battery_count.value = battery?.count ?? '';
    fields.battery_weight.value = battery?.weightGrams ?? '';
    delete $('#battery-row').dataset.edited;
  }
  for (const name of ['battery_count', 'battery_weight']) fields[name].addEventListener('input', () => { $('#battery-row').dataset.edited = '1'; });

  function showCatalog(item) {
    catalogItem = item;
    priceForm.hidden = !item?.is_active;
    // 2026-11-30 ユーザー指示：画面に戻るたびの読み直しで、手で入れた品番・金額・利益率を元に戻さない。
    // 同じ商品のあいだは手で変えた欄をそのまま残し、商品が変わったか「変更」で保存したときだけ入れ直す。
    const sameItem = Boolean(item) && priceForm.dataset.itemId === item.id;
    priceForm.dataset.itemId = item?.id ?? '';
    const put = (input, value) => {
      if (sameItem && input.dataset.edited === '1') return;
      delete input.dataset.edited;
      delete input.dataset.accessoryDefault;
      input.value = value;
    };
    put(priceInput, item?.list_price ?? product.amazonPrice ?? '');
    put(priceForm.elements.product_no, item?.product_no ?? '');
    put(noteInput, item?.note ?? '');
    put(modelInput, item?.model_no ?? '');
    // 2026-12-22 ユーザー指示：変更の欄も登録の欄と同じ項目（メーカー・ジャンル・サイズ区分・付属品・状態・色・回転）を出して直せる。
    for (const name of ['maker', 'genre', 'shipping_category', 'variant_label', 'color', 'turnover']) put(priceForm.elements[name], item?.[name] ?? '');
    setTierLabel(priceForm.elements.shipping_category, item?.amazon_size_tier);
    fillInherited();
    modelInput.hidden = !item;
    priceForm.elements.product_no.hidden = !item;
    // 2026-12-04 ユーザー指示：変更の左の利益率は、今の値を表示する。個別の登録がない（空欄）ときは、
    // 仕入れ目標の計算に使っている決まりの利益率を表示し、触らずに「変更」したときは空欄（決まりに従う）のまま送る。
    const ruleShown = item && item.target_profit_rate == null && Number.isSafeInteger(item.payout_estimate) && item.payout_estimate > 0
      ? String(ruleRate(item.payout_estimate, null, item.turnover ?? null)) : '';
    put(rateInput, item?.target_profit_rate ?? ruleShown);
    if (rateInput.dataset.edited !== '1') {
      if (ruleShown) rateInput.dataset.rule = ruleShown; else delete rateInput.dataset.rule;
    }
    $('#catalog-price-status').textContent = '';
    $('#catalog-message').textContent = '';
    const status = $('#catalog-status');
    status.dataset.registration = item ? 'registered' : (canRegister ? 'unregistered' : '');
    status.textContent = item ? (item.product_no == null ? '登録済み' : '品番 ' + item.product_no) : (canRegister ? '未登録' : '');
    $('#catalog-number').textContent = '';
    // 2026-12-05 ユーザー指示：名前は、登録済みでも未登録でも、操作している人（管理アプリにログインしている人）。
    const shownOwner = owners.find(owner => owner.id === ownerId);
    $('#catalog-destination').textContent = shownOwner ? [shownOwner.code, shownOwner.name].filter(Boolean).join(' ') : '';
    // 2026-11-30 ユーザー指示：登録済みは、ページの型番ではなく登録した型番を出す（管理アプリで直したらそれを出す）。
    if (item?.model_no) {
      fields.model_no.value = item.model_no;
      showModel();
    }
    if (!item && !canRegister) {
      $('#catalog-message').textContent = '管理アプリに管理者でログインしてから、商品ページを再読み込みしてください。';
    }
    form.hidden = Boolean(item) || !canRegister;
    showGroup(item);
    fillBottomDefaults();
    // 未登録の品番：ページ（ASIN）が変わったときだけ手入力を消す。同じページの読み直しでは手入力を残す。
    if (!item && canRegister) {
      if (numberInput.dataset.asin !== product.asin) { delete numberInput.dataset.edited; numberInput.dataset.asin = product.asin; }
      refreshNumber();
    }
  }

  async function check() {
    if (!product) return;
    if (checking || saving) {
      checkAgain = true;
      return;
    }
    checking = true;
    $('#register').disabled = true;
    // 2026-12-22 画面に戻ったときの確かめ直しでは、この1行を出さない（出すとパネルの高さが変わって位置がずれ、
    // 「閉じる」などの1回目の押しが外れていた）。最初の確認のときだけ出す。
    if (!checkedOnce) $('#catalog-message').textContent = '登録状況を確認しています…';
    try {
      const result = await send('catalog-lookup', { asin: product.asin });
      if (!Array.isArray(result?.owners)) {
        throw new Error('拡張機能を再読み込みしてから、Amazonの商品ページを更新してください。');
      }
      userId = result.userId;
      owners = result.owners;
      ownerId = result.ownerId;
      const destination = owners.find(owner => owner.id === ownerId);
      $('#catalog-destination').textContent = destination ? [destination.code, destination.name].filter(Boolean).join(' ') : '';
      group = result.group ?? null;
      if (!result.product && !makerEdited) fields.maker.value = result.maker || product.maker || fields.maker.value;
      canRegister = result.canRegister;
      loginLink.hidden = true;
      showCatalog(result.product);
      if (insightAsin === product.asin) showInsightAmounts();
      else void loadInsight();
    } catch (error) {
      form.hidden = true;
      priceForm.hidden = true;
      optionForm.hidden = true;
      $('#catalog-variants').hidden = true;
      catalogItem = null;
      group = null;
      if (error.code === 'login-required') { insight.hidden = true; insightAsin = null; }
      loginLink.hidden = error.code !== 'login-required';
      delete $('#catalog-status').dataset.registration;
      $('#catalog-status').textContent = '';
      $('#catalog-number').textContent = '';
      $('#catalog-message').textContent = error.message;
    } finally {
      checking = false;
      checkedOnce = true; // 失敗しても、次からの確かめ直しでは「確認しています」を出さない（Codex指摘）
      $('#register').disabled = false;
      if (checkAgain) {
        checkAgain = false;
        void check();
      }
    }
  }

  function displayMetrics(entry) {
    const metrics = $('#keepa-metrics');
    const { data } = entry;
    const values = [
      ['過去1か月の購入表示', data.monthlySold === null ? '—' : format.format(data.monthlySold) + '点以上'],
      ['ランキング降下回数（30日 / 90日）', [data.drops30, data.drops90].map(value => value === null ? '—' : value + '回').join(' / ')],
      ['新品の平均価格（30日 / 90日）', [data.new30, data.new90].map(yen).join(' / ')],
      ['中古の平均価格（30日 / 90日）', [data.used30, data.used90].map(yen).join(' / ')],
    ];
    metrics.replaceChildren(...values.flatMap(([label, value]) => {
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = label;
      description.textContent = value;
      return [term, description];
    }));
    metrics.hidden = false;
    if (!fields.model_no.value) fields.model_no.value = data.model;
    showModel();
    if (!fields.maker.value) fields.maker.value = data.maker;
    if (!fields.turnover.value && Number.isInteger(data.drops30) && data.drops30 >= 0) {
      fields.turnover.value = data.drops30 >= 20 ? '高' : data.drops30 <= 5 ? '低' : '中';
    }
    // 回転で決まりの利益率が変わる（振込5万円超）ので、上の仕入目標価格の%も出し直す。
    showInsightAmounts();
    suggestShipping(data);
  }

  priceForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || !(await waitIdle()) || saving || !catalogItem?.is_active) return;
    saving = true;
    const numberField = priceForm.elements.product_no;
    const controls = [...priceForm.elements];
    const saved = () => { for (const input of controls) delete input.dataset.edited; };
    const changes = {};
    for (const name of ['maker', 'genre', 'shipping_category', 'variant_label', 'color', 'turnover']) {
      if (!sameText(priceForm.elements[name].value, catalogItem[name])) changes[name] = priceForm.elements[name].value;
    }
    if ('shipping_category' in changes) changes.shipping_size = catalogShippingSize(changes.shipping_category, packageInfo) || null;
    // 2026-12-22 型番は空にできない（入札計算ツールで探せなくなるため）。
    if (!modelInput.value.trim()) {
      $('#catalog-price-status').textContent = '型番を入れてください。';
      saving = false;
      return;
    }
    for (const control of controls) control.disabled = true;
    const status = $('#catalog-price-status');
    status.textContent = '変更しています…';
    try {
      const item = await send('catalog-update-price', {
        asin: product.asin, id: catalogItem.id, userId, previousPrice: catalogItem.list_price, price: priceInput.value,
        previousRate: catalogItem.target_profit_rate ?? null,
        rate: rateInput.dataset.rule && rateInput.dataset.edited !== '1' && rateInput.value === rateInput.dataset.rule ? '' : rateInput.value,
        payout: catalogItem.payout_estimate ?? null, turnover: catalogItem.turnover ?? null, note: noteInput.value,
        previousModel: catalogItem.model_no ?? null, model: modelInput.value, changes,
      });
      // 2026-11-30 品番を変えたら、その番号へ移す（間の商品は1つずつずれる）。
      const wanted = Number(numberField.value);
      let moved = false;
      if (numberField.value !== '' && Number.isSafeInteger(wanted) && wanted >= 1 && wanted !== item.product_no) {
        item.product_no = await send('catalog-move-number', { asin: product.asin, id: item.id, userId, to: wanted });
        moved = true;
      }
      saved();
      showCatalog(item);
      status.textContent = moved ? '品番を' + item.product_no + 'に変え、販売想定金額・利益率も保存しました。' : '商品リストを変更しました。';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      saving = false;
      for (const control of controls) control.disabled = false;
      if (checkAgain) {
        checkAgain = false;
        void check();
      }
    }
  });

  function updateKeepaStatus() {
    const seconds = Math.max(0, Math.ceil(((quota?.blockedUntil ?? 0) - Date.now()) / 1000));
    $('#keepa').disabled = keepaBusy || seconds > 0;
    const remaining = Number.isInteger(quota?.tokens) ? ' ／ 前回の残り ' + quota.tokens + 'トークン' : '';
    $('#keepa-status').textContent = [keepaMessage, seconds ? '再取得まで約' + seconds + '秒。商品登録は続けられます。' : '']
      .filter(Boolean).join(' ') + remaining;
  }

  const keepaMessages = {
    fetched: 'Keepaから取得しました。',
    cached: '前回取得したデータを表示しています（トークン消費なし）。',
    waiting: 'トークンの回復待ちです。',
    'missing-key': 'KeepaのAPIキーを読み込めませんでした。開いたKeepa設定でキーを入れるか、管理アプリにログインしてから押し直してください。',
    'key-rejected': 'Keepa APIキーが使えませんでした。開いたKeepa設定でキーを確認してください。',
    'not-found': 'KeepaにこのASINのデータが見つかりませんでした。',
    unavailable: 'Keepaとの通信に失敗しました。時間をおいて再取得できます。',
  };
  $('#keepa').addEventListener('click', async () => {
    keepaBusy = true;
    keepaMessage = 'Keepaを確認しています…';
    updateKeepaStatus();
    try {
      const result = await send('keepa-lookup', { asin: product.asin });
      quota = result.quota;
      keepaMessage = keepaMessages[result.status] || '';
      // キーが読めない・使えないときは、Keepa設定を開いてキーを入れられるようにする（2026-11-30）。
      if (result.status === 'missing-key' || result.status === 'key-rejected') await send('open-options').catch(() => {});
      if (result.entry) {
        displayMetrics(result.entry);
        if (result.status !== 'fetched') keepaMessage += ' 取得日時 ' + dateFormat.format(result.entry.savedAt);
      }
    } catch (error) {
      keepaMessage = error.message;
    } finally {
      keepaBusy = false;
      updateKeepaStatus();
    }
  });

  optionForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || !(await waitIdle()) || saving || !product || !catalogItem?.is_active || !userId) return;
    const values = formValues(optionForm);
    if (!String(values.variant_label ?? '').trim() && !String(values.color ?? '').trim()) {
      $('#option-status').textContent = '付属品・状態か色を入れてください。';
      return;
    }
    // 通りの追加は、本体の型番・メーカー・ジャンルを引き継ぐので、回転と金額だけを確かめる
    const optionMissing = missingCatalogFields({ ...values, model_no: '-', maker: '-', genre: '-', shipping_category: '-' });
    if (optionMissing.length) {
      $('#option-status').textContent = optionMissing.join('・') + 'を入れてください（入札計算ツールで計算できないため追加できません）。';
      return;
    }
    saving = true;
    $('#add-option').disabled = true;
    $('#option-status').textContent = '追加しています…';
    try {
      const result = await send('catalog-register', {
        asin: product.asin, userId, ownerId, product: { ...values, model_no: catalogItem.model_no ?? '', maker: catalogItem.maker ?? '' },
      });
      if (!result.option) throw new Error([values.color, values.variant_label].map(v => String(v ?? '').trim()).filter(Boolean).join(' ') + 'は登録済みです。');
      const wantedNo = Number(optionNumber.value);
      if (optionNumber.dataset.edited === '1' && Number.isSafeInteger(wantedNo) && wantedNo >= 1 && wantedNo !== result.option.product_no) {
        await send('catalog-move-option-number', { asin: product.asin, id: result.option.id, userId, to: wantedNo });
      }
      delete optionNumber.dataset.edited;
      optionForm.reset();
      fillInherited();
      delete optionForm.elements.list_price.dataset.edited;
      delete optionForm.elements.target_profit_rate.dataset.edited;
      fillBottomDefaults();
      if (catalogItem?.turnover) optionForm.elements.turnover.value = catalogItem.turnover;
      $('#option-status').textContent = '追加しました。';
      checkAgain = true;
    } catch (error) {
      $('#option-status').textContent = error.message;
    } finally {
      saving = false;
      $('#add-option').disabled = false;
      if (checkAgain) {
        checkAgain = false;
        void check();
      }
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || !(await waitIdle()) || saving || !product || !userId || !ownerId || !canRegister) return;
    const missing = missingCatalogFields(formValues(form));
    if (missing.length) {
      $('#catalog-message').textContent = missing.join('・') + 'を入れてください（入札計算ツールで計算できないため追加できません）。';
      return;
    }
    saving = true;
    $('#register').disabled = true;
    $('#catalog-message').textContent = '登録しています…';
    try {
      const result = await send('catalog-register', {
        asin: product.asin, userId, ownerId, product: {
          ...formValues(form),
          shipping_size: catalogShippingSize(fields.shipping_category.value, packageInfo),
          shipping_category_by_hand: shippingCategoryEdited,  // 2027-01-03 人がサイズ区分を選んだか（入札の区分 bid_kind に使う）
          package_info: amazonPackage ?? null,
          battery: $('#battery-row').dataset.edited === '1' ? { count: fields.battery_count.value, weightGrams: fields.battery_weight.value } : null,
        },
      });
      // 2026-12-22 ユーザー指示：追加したら、ページを読み直さなくても、すぐ登録済みの形（変更＋追加）にする。
      showCatalog(result.product);
      if (result.created) $('#catalog-message').textContent = '商品リストに追加しました。';
    } catch (error) {
      $('#catalog-status').textContent = error.message;
    } finally {
      saving = false;
      $('#register').disabled = false;
      if (checkAgain) {
        checkAgain = false;
        void check();
      }
    }
  });

  // 2026-12-21 ユーザー指示：出品中の在庫の価格を、このパネルで入れて「反映」する。入力欄の横に
  // 「同じコンディションの最安値」「全体の最安値」「カートの価格」のボタン（押すとその価格が入る）。
  // 2026-12-31 ユーザー指示：窓を早く出す。在庫とアプリの金額ですぐ出し、手入力の「反映」はAmazonを待たずに押せる。
  // 今のAmazonの価格と相場は、読めた順に入れる。アプリの金額とずれていたら、書き込む直前の確認（Edge関数）で止まる。
  let listingBusy = false;
  let listingDisposed = false; // 商品が変わったら、前の商品の読み込み結果を新しいカードに出さない（Codex指摘）
  let listingLoad = 0; // 読み直しが重なったとき、古い結果で上書きしない（Codex指摘）
  let market; // 相場。undefined は読み込み中、null は読めなかった
  let marketRequest = null;
  const CUT_YEN = 500; // 2026-12-31 ユーザー指示：自分の価格が最安値の時は、その価格から500円引いた金額のボタンも出す
  const listingRows = new Map(); // 在庫のid → 1件分の欄。読み直しても作り直さない（入力中の文字とカーソルを残すため）
  function drawListingRow(entry) {
    const { row, head, input, chips, submit, note } = entry;
    head.textContent = row.serial + '　' + (row.condition || 'コンディション不明') + '　' + (row.salesChannel || '') + '　今 ' + (row.price == null ? '—' : yen(row.price));
    // 触っていない欄だけ、今の価格に合わせる。打った文字・選んだ価格は変えない。
    if (input.value === entry.filled && priceRoot.activeElement !== input) {
      entry.filled = row.price == null ? '' : String(row.price);
      if (input.value !== entry.filled) input.value = entry.filled;
    }
    const stopped = listingBusy || Boolean(row.error);
    const cheapest = Number.isSafeInteger(market?.lowest) && row.price != null && row.price <= market.lowest;
    const values = {
      same: row.conditionKey ? market?.byCondition?.[row.conditionKey] : null, lowest: market?.lowest, cart: market?.buyBox,
      cut: cheapest && row.price > CUT_YEN ? row.price - CUT_YEN : null,
    };
    for (const chip of chips) {
      const price = values[chip.key];
      if (chip.key === 'cut') chip.button.hidden = price == null;
      chip.price = Number.isSafeInteger(price) ? price : null;
      chip.button.textContent = chip.label + ' ' + (chip.price != null ? format.format(chip.price) : market === undefined ? '…' : '—');
      chip.button.disabled = stopped || chip.price == null;
    }
    input.disabled = Boolean(row.error);
    submit.disabled = stopped || entry.waiting || !row.accountId || row.price == null;
    note.textContent = row.error || entry.message;
  }
  const drawListingRows = () => { for (const entry of listingRows.values()) drawListingRow(entry); };
  function createListingRow(row) {
    const make = (tag, className) => Object.assign(document.createElement(tag), { className });
    const wrap = make('form', 'listing-row');
    const head = make('p', 'listing-head');
    const input = enhanceNumberInput(document.createElement('input'), 'money');
    input.setAttribute('aria-label', row.serial + 'のAmazon出品価格（円）');
    const chipBox = make('div', 'listing-chips');
    const chips = [['same', '同条件'], ['lowest', '最安'], ['cart', 'カート'], ['cut', '−' + CUT_YEN + '円']].map(([key, label]) => {
      const chip = { key, label, price: null, button: make('button', 'listing-chip') };
      chip.button.type = 'button';
      chip.button.title = key === 'cut' ? '今の価格から' + CUT_YEN + '円引いた価格を入れる' : label + 'の価格を入れる';
      chip.button.addEventListener('click', () => { input.value = String(chip.price); input.focus(); });
      chipBox.append(chip.button);
      return chip;
    });
    const submit = make('button', 'primary');
    submit.type = 'submit';
    submit.textContent = '反映';
    const unit = make('span', 'unit');
    unit.textContent = '円';
    const line = make('div', 'listing-input');
    line.append(input, unit, submit);
    const note = make('p', 'meta');
    note.setAttribute('role', 'status');
    wrap.append(head, chipBox, line, note);
    // filled：こちらで入れた金額（打ち直されたかの見分け）。fromAmazon：row.price がAmazonの価格か。
    // waiting：変えられなかった・反映を確かめられていないので、Amazonの価格を読み直すまで「反映」を押せない。
    const entry = { row: { ...row, error: null }, wrap, head, input, chips, submit, note, filled: '', message: '', fromAmazon: false, waiting: false };
    wrap.addEventListener('submit', event => { event.preventDefault(); void submitListingPrice(entry); });
    return entry;
  }
  async function submitListingPrice(entry) {
    const { row, input } = entry;
    if (listingBusy || entry.submit.disabled) return;
    const price = Number(input.value);
    if (!/^\d+$/.test(input.value) || !Number.isSafeInteger(price) || price < 1) { entry.message = '1円以上の整数を入れてください。'; drawListingRow(entry); return; }
    const status = $price('#listing-price-status');
    listingBusy = true;
    listingLoad += 1; // 読み込み中の古い価格を、変えたあとに出さない
    entry.message = 'Amazonに反映しています…';
    status.textContent = '';
    drawListingRows();
    let moved = false;
    try {
      const result = await send('listing-price-write', { asin: product.asin, itemId: row.id, accountId: row.accountId, sellerSku: row.sellerSku, expectedPrice: row.price, price });
      const parts = [result.verified ? '価格を反映しました。' : 'Amazonが変更を受け付けました。反映を確認中です。'];
      const list = items => items.map(d => d.serial + '（' + yen(d.price) + '）').join('、');
      if (result.done.length) parts.push('同じASIN・コンディションの' + list(result.done) + 'にも反映しました。');
      if (result.pending.length) parts.push(list(result.pending) + 'はAmazonが受け付けました。反映を確認中です。');
      if (result.failed.length) parts.push('反映できなかった在庫：' + result.failed.map(f => f.serial + '（' + f.reason + '）').join('、'));
      for (const done of [...(result.verified ? [{ id: row.id, price }] : []), ...result.done]) {
        const changed = listingRows.get(done.id);
        if (changed) { changed.row.price = done.price; changed.fromAmazon = true; }
      }
      if (result.verified) entry.filled = String(price);
      else entry.waiting = true;
      for (const waiting of result.pending) if (listingRows.has(waiting.id)) listingRows.get(waiting.id).waiting = true;
      if (!listingDisposed) status.textContent = parts.join('');
    } catch (error) {
      entry.waiting = true;
      moved = /価格が変更されています/.test(error.message);
      if (!listingDisposed) status.textContent = row.serial + '：' + (moved ? 'Amazonの今の価格が、出していた金額と違うため、変えていません。今の価格を読み直しています…' : error.message);
    } finally {
      listingBusy = false;
      entry.message = '';
      if (!listingDisposed) drawListingRows();
      await loadListingPrices(false);
      if (moved && !entry.waiting && !listingDisposed) status.textContent = row.serial + '：Amazonの今の価格が、出していた金額と違ったため、変えていません。今の価格を確かめて、もう一度「反映」を押してください。';
    }
  }
  function showListingItems(rows) {
    const box = $price('#listing-price-rows');
    $price('#listing-prices').hidden = !rows.length;
    for (const [id, entry] of listingRows) if (!rows.some(row => row.id === id)) { entry.wrap.remove(); listingRows.delete(id); }
    rows.forEach((row, index) => {
      let entry = listingRows.get(row.id);
      if (!entry) listingRows.set(row.id, entry = createListingRow(row));
      else {
        // Amazonから読んだ価格があれば、アプリの金額で古く戻さない。
        const { price, accountId, sellerSku, error } = entry.row;
        entry.row = { ...row, error, ...(entry.fromAmazon ? { price, accountId, sellerSku } : {}) };
      }
      if (box.children[index] !== entry.wrap) box.insertBefore(entry.wrap, box.children[index] ?? null);
      drawListingRow(entry);
    });
  }
  function loadListingMarket() {
    // 読み込み中なら、その結果を使う（Amazonへの読み込みを増やさない）。
    marketRequest ??= send('listing-market', { asin: product.asin }).then(
      data => { market = data; return ''; },
      error => { market = null; return error.message || '相場の価格を読めませんでした。'; },
    ).then(message => {
      marketRequest = null;
      if (listingDisposed) return;
      $price('#listing-market').textContent = message; // 2026-12-21 ユーザー指示：説明の文はいらない（相場を読めなかったときの知らせだけ出す）
      drawListingRows();
    });
    return marketRequest;
  }
  async function loadAmazonPrices(stale) {
    try {
      const data = await send('listing-prices', { asin: product.asin, itemIds: [...listingRows.keys()] });
      if (stale()) return;
      for (const { id, price, accountId, sellerSku, error } of data.rows) {
        const entry = listingRows.get(id);
        if (!entry) continue;
        entry.row = { ...entry.row, error, ...(error ? {} : { price, accountId, sellerSku }) };
        entry.fromAmazon = !error;
        entry.waiting = false;
      }
      drawListingRows();
    } catch (error) {
      if (stale()) return;
      if (error?.code === 'login-required' || /管理者のみ/.test(error.message)) { $price('#listing-prices').hidden = true; return; }
      // 読めなかっただけなら、アプリの金額のまま反映できる（書き込む直前にもう一度確かめる）。
      const status = $price('#listing-price-status');
      status.textContent += error.message + ([...listingRows.values()].some(entry => entry.waiting) ? 'ページを読み直してください。' : '');
    }
  }
  async function loadListingPrices(clearStatus = true) {
    if (!priceRoot || !product || listingDisposed) return; // 価格変更のカードを出さないときは読み込まない
    if (clearStatus) $price('#listing-price-status').textContent = '';
    const load = ++listingLoad;
    const stale = () => load !== listingLoad || listingDisposed;
    try {
      const data = await send('listing-items', { asin: product.asin });
      if (stale()) return;
      showListingItems(data.rows);
    } catch (error) {
      if (stale()) return;
      // 管理者でない・ログインしていないときは、出品中の在庫の欄を出さない（ほかの欄の動きは変えない）。
      if (error?.code === 'login-required') { $price('#listing-prices').hidden = true; return; }
      $price('#listing-prices').hidden = false;
      $price('#listing-price-status').textContent = error.message;
      if (!listingRows.size) return;
    }
    if (!listingRows.size) return;
    void loadListingMarket();
    await loadAmazonPrices(stale);
  }

  async function initialize() {
    try {


      product = await send('read-page');
      $('#page-status').hidden = true;
      $('#product').hidden = false;
      $('#asin').textContent = product.asin;
      $('#amazon-purchases').textContent = product.purchaseText;
      $('#amazon-purchases').hidden = !product.purchaseText;
      if (product.amazonPrice !== null) priceInput.title = 'Amazonの表示価格 ' + yen(product.amazonPrice);
      $('#chart').href = 'https://keepa.com/#!product/5-' + product.asin;
      fields.model_no.value = product.model;
      showModel();
      fields.maker.value = product.maker;
      suggestShipping();
      if (genreSource !== 'user' && genreSource !== 'saved' && genreSource !== 'api') {
        fields.genre.value = product.categories.map(genreForCategory).find(Boolean) || '';
        genreSource = fields.genre.value ? 'page' : '';
      }
      void check();
      void loadListingPrices();
    } catch (error) {
      $('#page-status').textContent = error.message;
    }
  }
  const timer = setInterval(updateKeepaStatus, 1000);
  const refreshOnFocus = () => {
    if (!document.hidden && !checking && !saving) void check();
  };
  document.addEventListener('visibilitychange', refreshOnFocus);
  window.addEventListener('focus', refreshOnFocus);
  void initialize();
  return {
    refresh: check,
    dispose() {
      listingDisposed = true;
      listingLoad += 1;
      clearInterval(timer);
      clearTimeout(payoutTimer);
      document.removeEventListener('visibilitychange', refreshOnFocus);
      window.removeEventListener('focus', refreshOnFocus);
    },
  };
}
