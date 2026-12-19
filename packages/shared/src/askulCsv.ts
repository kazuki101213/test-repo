export const askulCsvMaxBytes = 12 * 1024 * 1024;
export const askulExpenseBatchSize = 250;

export type AskulExpenseInput = {
  id: string;
  incurred_on: string;
  category: '変動費';
  name: string;
  amount: number;
  card_id: string | null;
  staff_id: string | null;
  memo: string;
  askul_item: string | null;
  askul_quantity: number | null;
};

const requiredColumns = {
  date: '出荷日',
  name: '注文時商品名',
  amount: '小計金額(税込)',
  order: '出荷オーダーNo',
  line: '出荷オーダー行No',
};
const addressColumns = ['注文時お届け先住所1', '注文時お届け先住所2', '注文時お届け先住所3'];

export function normalizeAskulDeliveryAddress(value: string) {
  return value.normalize('NFKC').replace(/^\s*〒\s*\d{3}[-‐–−]?\d{4}\s*/, '')
    .replace(/\s+/g, '').replace(/[‐‑‒–—―−]/g, '-')
    .replace(/(\d)(?:丁目|番地|番|号)(?=\d)/g, '$1-')
    .replace(/(\d)(?:番地|番|号)(?=\D|$)/g, '$1');
}

const lotMark = /(?<=\D)[甲乙丙丁](?=\d)/;

export function findAskulDeliveryAssignee(address: string, profiles: readonly { staff_id: string; address: string }[]) {
  const key = normalizeAskulDeliveryAddress(address);
  if (!key) return null;
  const known = profiles.map(profile => ({ id: profile.staff_id, key: normalizeAskulDeliveryAddress(profile.address) }));
  const exact = new Set(known.filter(profile => profile.key === key).map(profile => profile.id));
  if (exact.size) return exact.size === 1 ? exact.values().next().value ?? null : null;
  // 2026-12-19：番地の前の甲・乙・丙・丁が片方の住所にだけあるときは同じ住所とみなす（両方にあるときは区別する）。
  const loose = new Set(known.filter(profile => lotMark.test(profile.key) !== lotMark.test(key)
    && profile.key.replace(lotMark, '') === key.replace(lotMark, '')).map(profile => profile.id));
  return loose.size === 1 ? loose.values().next().value ?? null : null;
}

// 2026-12-19 ユーザー指示：アスクルの注文時に必ず選ぶ「注文者」（任意コード1）を経費の担当者にする。
//   CSVの列は「注文者」（担当者記号）と「注文者内容」（名前）。どちらかが1人に決まり、食い違わない時だけ採用する。
const ordererColumns = ['注文者', '注文者内容'];
const ordererKey = (value: string) => value.normalize('NFKC').replace(/^'/, '').replace(/\s+/g, '').toUpperCase();

export function findAskulOrderer(orderer: readonly string[], staff: readonly { id: string; code: string; name: string }[]) {
  const values = orderer.map(ordererKey).filter(Boolean);
  const matches = values.map(value => staff.filter(person => ordererKey(person.code) === value || ordererKey(person.name) === value));
  const ids = new Set(matches.flat().map(person => person.id));
  return ids.size === 1 && matches.every(found => found.length > 0) ? ids.values().next().value ?? null : null;
}

/** 注文者があればその人（分からない名前なら未特定）、無い明細だけ従来どおりお届け先の住所で照合する。 */
export function assignAskulStaff(report: Pick<AskulExpenseReport, 'rows' | 'deliveryAddresses' | 'orderers'>,
  staff: readonly { id: string; code: string; name: string }[],
  profiles: readonly { staff_id: string; address: string }[]): AskulExpenseInput[] {
  return report.rows.map((row, index) => {
    const orderer = report.orderers?.[index] ?? [];
    return { ...row, staff_id: orderer.some(value => ordererKey(value))
      ? findAskulOrderer(orderer, staff)
      : findAskulDeliveryAssignee(report.deliveryAddresses?.[index] ?? '', profiles) };
  });
}

export type AskulExpenseReport = {
  rows: AskulExpenseInput[];
  deliveryAddresses: string[] | null;
  orderers: string[][] | null;
};

function decodeCsv(bytes: ArrayBuffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('shift_jis', { fatal: true }).decode(bytes);
  }
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let state: 'field' | 'quoted' | 'closed' = 'field';

  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (state === 'quoted') {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') {
        field += char;
        index++;
      } else state = 'closed';
      continue;
    }
    if (char === ',' || char === '\r' || char === '\n') {
      row.push(field);
      field = '';
      state = 'field';
      if (char === ',') continue;
      if (char === '\r' && text[index + 1] === '\n') index++;
      rows.push(row);
      row = [];
    } else if (char === '"' && state === 'field' && !field) {
      state = 'quoted';
    } else if (char === '"' || state === 'closed') {
      throw new Error('CSVの引用符の形式を確認してください。');
    } else {
      field += char;
    }
  }

  if (state === 'quoted') throw new Error('CSVの引用符が閉じていません。');
  if (field || row.length || state === 'closed') rows.push([...row, field]);
  return rows;
}

const normalize = (value: string) => value.trim().normalize('NFKC');
const sourceNumber = (value: string) => normalize(value).replace(/^'/, '').toUpperCase();

function dateFromCsv(value: string) {
  const parts = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(normalize(value));
  if (!parts) return null;
  const [, year = "", month = "", day = ""] = parts;
  const date = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
  const millis = Date.parse(date);
  return Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 10) === date ? date : null;
}

async function expenseId(order: string, line: string) {
  const key = JSON.stringify(['askul-expense-v1', order, line]);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x80;
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(digest.subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

// 2026-11-12 ユーザー指示：アスクルの商品名は長すぎるので短くする。
//   OPPテープ（10巻入）→「OPPテープ10巻」、ウェットティッシュ→「ウェットティッシュ（出荷数量個）」、
//   プチプチ 幅600mm×42m巻→「プチプチ 600mm×42m」。同じ形の巻きダンボールも「巻きダンボール 1000mm×25m」。
//   2026-12-04：自動取り込みでも同じ名前にする（元の商品名は askul_item に残す）。
export function shortAskulName(name: string, quantity: number | null): string {
  const text = name.normalize('NFKC');
  const times = quantity !== null && quantity > 1 ? '×' + quantity : '';
  if (/ウェットティッシュ|ウエットティッシュ/.test(text)) return quantity !== null && quantity > 0 ? 'ウェットティッシュ（' + quantity + '個）' : 'ウェットティッシュ';
  const tape = /OPPテープ/.exec(text) && /(\d+)巻入/.exec(text);
  if (tape) return 'OPPテープ' + tape[1] + '巻' + times;
  const wrap = /プチプチ/.test(text) && /幅\s*(\d+)\s*mm\s*×\s*(\d+)\s*m/.exec(text);
  if (wrap) return 'プチプチ ' + wrap[1] + 'mm×' + wrap[2] + 'm' + times;
  const board = /巻きダンボール|巻きダンボ-ル|巻段ボール|巻きダンボ/.test(text) && /幅\s*(\d+)\s*mm\s*×\s*長さ\s*(\d+)\s*m/.exec(text);
  if (board) return '巻きダンボール ' + board[1] + 'mm×' + board[2] + 'm' + times;
  return name;
}

export async function parseAskulExpenseReport(bytes: ArrayBuffer): Promise<AskulExpenseReport> {
  if (bytes.byteLength === 0 || bytes.byteLength > askulCsvMaxBytes) throw new Error('12 MB以内のCSVを選択してください。');
  const [headers, ...body] = parseCsv(decodeCsv(bytes));
  const names = headers?.map(value => normalize(value).replace(/^\uFEFF/, '')) ?? [];
  const addressIndices = addressColumns.map(name => names.indexOf(name));
  const quantityIndex = names.indexOf('出荷数量');
  const expenseKindIndex = names.indexOf('経費区分');
  const hasDeliveryAddresses = addressIndices.some(index => index >= 0);
  if (hasDeliveryAddresses && addressIndices.some((index, column) => index < 0
      || names.lastIndexOf(addressColumns[column] ?? '') !== index)) {
    throw new Error('注文時お届け先住所1・2・3の列を確認してください。');
  }
  const ordererIndices = ordererColumns.map(name => names.indexOf(name)).filter(index => index >= 0);
  if (ordererColumns.some(name => names.indexOf(name) !== names.lastIndexOf(name))) throw new Error('CSVの列「注文者」を確認してください。');
  const indices = Object.fromEntries(Object.entries(requiredColumns).map(([key, name]) => {
    const first = names.indexOf(name);
    if (first === -1 || names.lastIndexOf(name) !== first) throw new Error('CSVの列「' + name + '」を確認してください。');
    return [key, first];
  })) as Record<keyof typeof requiredColumns, number>;
  const rows = body.filter(row => row.some(value => value.trim()));
  if (!rows.length || rows.length > 20_000) throw new Error('CSVに1〜20,000行の明細が必要です。');

  const seen = new Set<string>();
  const expenses = rows.map((row, index) => {
    const invalid = () => new Error('明細' + (index + 1) + '行目の出荷日、商品名、税込小計、出荷オーダー番号を確認してください。');
    if (row.length !== names.length) throw invalid();
    const date = dateFromCsv(row[indices.date] ?? "");
    const name = (row[indices.name] ?? "").trim();
    const rawAmount = normalize(row[indices.amount] ?? "");
    const amount = Number(rawAmount.replaceAll(',', ''));
    const order = sourceNumber(row[indices.order] ?? "");
    const line = sourceNumber(row[indices.line] ?? "");
    if (!date || !name || name.length > 200 || !/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(rawAmount)
        || !Number.isSafeInteger(amount) || !/^[A-Z0-9-]{1,48}$/.test(order) || !/^\d{1,12}$/.test(line)) throw invalid();
    const canonicalLine = String(Number(line));
    const isMaterial = quantityIndex >= 0 && expenseKindIndex >= 0
      && normalize(row[expenseKindIndex] ?? '') === '1';
    const quantityText = normalize(row[quantityIndex] ?? '');
    const quantity = isMaterial ? Number(quantityText) : null;
    if (quantity !== null && (!/^[+-]?\d+$/.test(quantityText) || !Number.isInteger(quantity)
        || quantity < -2147483648 || quantity > 2147483647)) {
      throw new Error('明細' + (index + 1) + '行目の出荷数量を確認してください。');
    }
    const key = order + '/' + canonicalLine;
    if (seen.has(key)) throw new Error('CSV内で同じ出荷オーダー番号・行番号が重複しています。明細' + (index + 1) + '行目を確認してください。');
    seen.add(key);
    const address = hasDeliveryAddresses ? addressIndices.map(column => row[column]?.trim() ?? '')
      .map(value => value.replace(/^'/, '')).join('') : '';
    const orderer = ordererIndices.map(column => (row[column] ?? '').trim());
    return { date, name, amount, order, line: canonicalLine, address, quantity, orderer };
  });
  // 送料などの行は注文者が空のことがある。同じ出荷オーダーの注文者が1通りなら、その人に合わせる。
  const orderersByOrder = new Map<string, Map<string, string[]>>();
  for (const row of expenses) {
    if (!row.orderer.some(value => ordererKey(value))) continue;
    const found = orderersByOrder.get(row.order) ?? new Map<string, string[]>();
    found.set(JSON.stringify(row.orderer.map(ordererKey)), row.orderer);
    orderersByOrder.set(row.order, found);
  }
  const ordererOf = (row: { order: string; orderer: string[] }) => {
    if (row.orderer.some(value => ordererKey(value))) return row.orderer;
    const found = orderersByOrder.get(row.order);
    return found?.size === 1 ? found.values().next().value ?? [] : [];
  };
  const inputs = await Promise.all(expenses.map(async (row): Promise<AskulExpenseInput> => ({
    id: await expenseId(row.order, row.line),
    incurred_on: row.date,
    category: '変動費',
    name: shortAskulName(row.name, row.quantity),
    amount: row.amount,
    card_id: null,
    staff_id: null,
    memo: 'アスクル ' + row.order + '/' + row.line,
    askul_item: row.quantity === null ? null : row.name,
    askul_quantity: row.quantity,
  })));
  return { rows: inputs, deliveryAddresses: hasDeliveryAddresses ? expenses.map(row => row.address) : null,
    orderers: ordererIndices.length ? expenses.map(ordererOf) : null };
}

export async function parseAskulExpenseCsv(bytes: ArrayBuffer): Promise<AskulExpenseInput[]> {
  return (await parseAskulExpenseReport(bytes)).rows;
}
