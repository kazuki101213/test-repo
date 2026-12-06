import type { ReactNode } from 'react';
import type { InvoiceReceipt } from '@bussan/shared';
export default function ReceiptSheets({ rows, month, name, part = 'all', renderPage }: { rows: InvoiceReceipt[]; month: string; name: string; part?: 'all' | 'summary' | 'photos'; renderPage?: (page: ReactNode, index: number) => ReactNode }) {
  // 2026-12-06 ユーザー指示「A4で10行で止まっている、もっと増やして」：A4の明細書に入る高さで区切る。
  // 実測：1行の明細は約5.3mm（文字の1行4.07mm＋余白1.26mm）。見出し〜表の始まり約45mm、合計欄約16mm、下の余白8mmで、270mmの紙に表は約201mm＝1行の明細なら37行。
  // ユーザー指示「入る行まで一枚でまとめて」：件数の上限は置かず、表の高さ200mm（1行の明細なら37行）まで入れてから次の紙へ。
  // 字の違いで少し高くなっても、印刷（A4・余白10mmで277mm）とPDF（277mmに収まるよう縮める）ではみ出さない。内容が長い明細は1行28字で折り返す分を高く数える。
  const pages: InvoiceReceipt[][] = []; let used = 0;
  for (const row of rows) {
    const lines = Math.max(1, Math.ceil((row.description || row.original_name).length / 28)) + Math.ceil((row.payee ?? '').length / 28);
    const height = 1.26 + 4.07 * lines;
    if (!pages.length || used + height > 200) { pages.push([]); used = 0; }
    pages[pages.length - 1]!.push(row); used += height;
  }
  const images = rows.filter(row => row.mime_type.startsWith('image/'));
  const photos = Array.from({ length: Math.ceil(images.length / 4) }, (_, i) => images.slice(i * 4, (i + 1) * 4));
  const wrap = (page: ReactNode, index: number) => renderPage ? renderPage(page, index) : page;
  return <div className="receipt-document is-preview" aria-label="明細表と添付写真プレビュー">
    {part !== 'photos' && pages.map((page, pageIndex) => wrap(<article className="receipt-summary-sheet" key={`details-${pageIndex}`}>
      <header className="document-heading"><h2>領収書明細書</h2></header><div className="receipt-summary-meta"><span>{month}　{name}</span><span>{pageIndex + 1} / {pages.length}</span></div>
      <table><thead><tr><th>No.</th><th>日付</th><th>内容</th><th>金額（円）</th></tr></thead><tbody>{page.map(row => <tr key={row.id}><td>{rows.findIndex(record => record.id === row.id) + 1}</td><td>{row.spent_on}</td><td>{row.description || row.original_name}{row.payee && <>　{row.payee}</>}</td><td>{row.amount == null ? '未登録' : `¥${row.amount.toLocaleString('ja-JP')}`}</td></tr>)}</tbody></table>
      {pageIndex === pages.length - 1 && <p className="receipt-summary-total">合計（税込）　¥{rows.reduce((sum, row) => sum + (row.amount ?? 0), 0).toLocaleString('ja-JP')}</p>}
    </article>, pageIndex))}
    {part !== 'summary' && photos.map((page, pageIndex) => wrap(<article className="receipt-photo-sheet" key={`photos-${pageIndex}`}>{page.map(row => <figure key={row.id}><figcaption>No.{rows.findIndex(record => record.id === row.id) + 1} {row.spent_on} {row.description || row.original_name} {row.amount == null ? '金額未登録' : `¥${row.amount.toLocaleString('ja-JP')}`}</figcaption><img src={row.url} alt={row.description || row.original_name} /></figure>)}</article>, pageIndex))}
  </div>;
}
