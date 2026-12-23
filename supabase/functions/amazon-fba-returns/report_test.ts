import { downloadReport, parseCustomerReturns, parseRemovalShipments } from './report.ts';

const header = 'return-date\torder-id\tsku\tquantity\treason\tdetailed-disposition\tstatus\tlicense-plate-number\tcustomer-comments';
const first = '2026-11-15T20:00:00Z\t111-1234567-1234567\t1234-AAII-20261101-1000\t1\tDEFECTIVE\tCUSTOMER_DAMAGED\tUnit returned to inventory\tLPN1';
const assert = (condition: unknown) => { if (!condition) throw Error('Assertion failed'); };

Deno.test('reads the Amazon TSV, Tokyo date, quoted comments and identical duplicates', () => {
  const row = first + '\t"one ""quoted"" word\nand a tab\tinside"';
  const result = parseCustomerReturns('\uFEFF' + header + '\r\n' + row + '\r\n' + row, '2026-11-16');
  assert(result.length === 1);
  assert(result[0].returned_on === '2026-11-16' && result[0].quantity === 1 && result[0].reason === 'DEFECTIVE');
  // 購入者のコメントも取り込む（改行・タブは空白1つにまとめる）
  assert(!result[0].conflict && result[0].customer_comments === 'one "quoted" word and a tab inside');
  assert(parseCustomerReturns(header + '\n' + first, '2026-11-16')[0].customer_comments === '');
  assert(parseCustomerReturns(header + '\n' + row, '2026-11-17').length === 0);
});

Deno.test('marks conflicting lines for the same order and SKU and rejects a different report', () => {
  const result = parseCustomerReturns(header + '\n' + first + '\n' + first.replace('LPN1', 'LPN2'), '2026-11-15');
  assert(result.length === 1 && result[0].conflict);
  let bad = false;
  try { parseCustomerReturns('order-id\tsku\n123\tabc', '2026-11-15'); } catch { bad = true; }
  assert(bad);
});

Deno.test('downloads and decodes a gzip report without sending the Amazon token', async () => {
  const encoded = new Blob([header + '\n' + first]).stream().pipeThrough(new CompressionStream('gzip'));
  const result = await downloadReport('https://example.cloudfront.net/report', 'GZIP', (_url, options) => {
    assert(!options?.headers);
    return Promise.resolve(new Response(encoded));
  });
  assert(parseCustomerReturns(result, '2026-11-15').length === 1);
});

Deno.test('keeps all removal shipments for a SKU together, including packages without a tracking number', () => {
  const header = 'request-date\torder-id\tshipment-date\tsku\tfnsku\tshipped-quantity\tcarrier\ttracking-number';
  const first = '2026-11-15T20:00:00Z\tAb0987\t2026-11-17\t123a-AAII-20261114-1000\tX000123ABC\t1\tYAMATO\t008765432109';
  const second = first.replace('008765432109', '');
  const result = parseRemovalShipments('\uFEFF' + header + '\r\n' + first + '\r\n' + second);
  assert(result.length === 1 && result[0].source_sku === '123a-AAII-20261114-1000');
  const [shipped, untracked] = result[0].shipments;
  assert(shipped.removal_order_id === 'Ab0987' && shipped.requested_on === '2026-11-16');
  assert(shipped.tracking_no === '008765432109' && shipped.carrier === 'YAMATO');
  assert(untracked.tracking_no === '');
});

Deno.test('tells which row and field stopped the report without showing the value', () => {
  const header = 'return-date\torder-id\tsku\tquantity';
  let message = '';
  try { parseCustomerReturns(header + '\n2026-11-20T00:00:00+00:00\t503-1234567-1234567\tA-1\t1\n2026-11-20T00:00:00+00:00\tS01-123\tA-2\t1', '2026-11-15'); }
  catch (error) { message = (error as Error).message; }
  if (message !== '3行目の注文番号（形：A99-999）') throw Error(message);
});

Deno.test('reads a Shift_JIS report that has Japanese text', async () => {
  const ascii = (text: string) => [...text].map(c => c.charCodeAt(0));
  // 「返品」をShift_JISで表したバイト
  const bytes = new Uint8Array([
    ...ascii('return-date\torder-id\tsku\tquantity\treason\n2026-11-20T00:00:00+00:00\t503-1234567-1234567\tA-1\t1\t'),
    0x95, 0xd4, 0x95, 0x69, 0x0a,
  ]);
  for (const contentType of ['text/plain;charset=Cp1252', 'text/plain;charset=Shift_JIS', null]) {
    const text = await downloadReport('https://example.s3.amazonaws.com/r', null,
      (() => Promise.resolve(new Response(bytes, { headers: contentType ? { 'Content-Type': contentType } : {} }))) as typeof fetch);
    const rows = parseCustomerReturns(text, '2026-11-15');
    if (rows.length !== 1 || rows[0].reason !== '返品') throw Error(String(contentType) + ':' + JSON.stringify(rows));
  }
});

Deno.test('does not guess another encoding when the report says UTF-8, and hides non-ASCII values', async () => {
  const bytes = new Uint8Array([...'return-date\torder-id\tsku\tquantity\n'].map(c => c.charCodeAt(0)).concat([0x95, 0xd4, 0x0a]));
  let failed = '';
  try {
    await downloadReport('https://example.s3.amazonaws.com/r', null,
      (() => Promise.resolve(new Response(bytes, { headers: { 'Content-Type': 'text/plain;charset=UTF-8' } }))) as typeof fetch);
  } catch (error) { failed = (error as Error).message; }
  if (failed !== '文字コードを読み取れません（utf-8）') throw Error(failed);
  const header = 'return-date\torder-id\tsku\tquantity';
  let message = '';
  try { parseCustomerReturns(header + '\n2026-11-20\t山田 太郎@x\tA-1\t1', '2026-11-15'); }
  catch (error) { message = (error as Error).message; }
  if (message !== '2行目の注文番号（形：＊＊ ＊＊＊A）') throw Error(message);
});

Deno.test('stops instead of importing a SKU with non-ASCII characters', () => {
  let message = '';
  try { parseCustomerReturns('return-date\torder-id\tsku\tquantity\n2026-11-20\t503-1234567-1234567\t2606-ﾃ-1\t1', '2026-11-15'); }
  catch (error) { message = (error as Error).message; }
  if (message !== '2行目のSKU（形：9999-＊-9）') throw Error(message);
});
