// 2026-12-22 ユーザー指示：拡張機能の数字の欄は、全角で打っても半角で入れる。金額の欄はカンマを付ける。
// 品番・利益率・電池の数と重さはカンマを付けない（数字だけ）。
// type="number" の欄は全角の数字もカンマも受け付けないので、文字の欄にして、ここで数字に直す。
// 欄の value は「数字だけ」（カンマなし・半角）を返すので、読む側は今までどおり Number(input.value) で読める。

// 全角の数字・小数点・カンマを半角に直す。
export function halfWidthNumber(text) {
  return String(text ?? '')
    .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/[．。]/g, '.')
    .replace(/[，、]/g, ',');
}

// 欄の文字から数字だけを取り出す（カンマ・空白・数字以外は捨てる）。decimal なら最初の小数点だけ残す。
export function numberText(text, decimal = false) {
  const half = halfWidthNumber(text);
  if (!decimal) return half.replace(/\D/g, '');
  const [whole, ...rest] = half.replace(/[^\d.]/g, '').split('.');
  return rest.length ? whole + '.' + rest.join('') : whole;
}

// 金額の表示：3桁ごとにカンマ。
export function moneyText(digits) {
  return String(digits ?? '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// kind：'money'（カンマあり）、'integer'（数字だけ）、'decimal'（小数点あり）。
export function enhanceNumberInput(input, kind = 'integer') {
  if (!input || input.dataset.numberKind) return input;
  const nativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const decimal = kind === 'decimal';
  const show = digits => (kind === 'money' ? moneyText(digits) : digits);
  input.dataset.numberKind = kind;
  input.type = 'text';
  input.inputMode = decimal ? 'decimal' : 'numeric';
  input.autocomplete = 'off';
  for (const name of ['min', 'max', 'step']) input.removeAttribute(name);
  // 金額は 999,999,999円（カンマ込み11文字）まで。DB・Amazonの上限（約21億）を超える金額を打てないようにする（Codex指摘）。
  if (kind === 'money' && !input.hasAttribute('maxlength')) input.maxLength = 11;
  // 読むときは数字だけ、入れるときは表示の形（金額はカンマ付き）。
  Object.defineProperty(input, 'value', {
    configurable: true,
    get() { return numberText(nativeValue.get.call(this), decimal); },
    set(next) { nativeValue.set.call(this, show(numberText(next, decimal))); },
  });
  // 打った文字を表示の形に直す。カーソルは、その前にあった数字の数で置き直す。
  const tidy = () => {
    const raw = nativeValue.get.call(input);
    const next = show(numberText(raw, decimal));
    if (next === raw) return;
    const caret = input.selectionStart ?? raw.length;
    const before = numberText(raw.slice(0, caret), decimal).length;
    nativeValue.set.call(input, next);
    let position = 0;
    for (let seen = 0; position < next.length && seen < before; position += 1) if (next[position] !== ',') seen += 1;
    try { input.setSelectionRange(position, position); } catch { /* 選べない欄は何もしない */ }
  };
  // 日本語入力で変換している間は触らない（確定してから直す）。
  input.addEventListener('input', event => { if (!event.isComposing) tidy(); });
  input.addEventListener('compositionend', tidy);
  input.addEventListener('blur', tidy);
  // 初めから入っていた値も表示の形にする。
  if (nativeValue.get.call(input)) tidy();
  return input;
}

// 画面の中の数字の欄（data-number="money|integer|decimal"）をまとめて直す。
export function enhanceNumberInputs(root) {
  for (const input of root.querySelectorAll('input[data-number]')) enhanceNumberInput(input, input.dataset.number);
}

// フォームの値（FormData は表示のままカンマが入るので、数字の欄は数字だけにする）。
export function formValues(form) {
  const values = Object.fromEntries(new FormData(form));
  for (const input of form.querySelectorAll('input[data-number-kind]')) {
    if (input.name && input.name in values) values[input.name] = input.value;
  }
  return values;
}
