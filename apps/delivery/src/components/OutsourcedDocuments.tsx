// 2026-12-07 ユーザー指示：アカウント外注の精算書類①〜④（スプレッドシート「外注Amazonアカウントからの入金証明」と同じ4枚）。
// 書き方は「アカウント主が代わりに受け取った長部の売上を、利用料を引いて長部に渡す」にそろえる（ユーザーと決めた形）。
import type { ReactNode } from 'react';
import type { Settlement } from '../outsourced';
import { dayLabel, monthLabel, payoutDate, payoutPeriod, taxSplit, yenText } from '../outsourced';

type Render = (page: ReactNode, index: number) => ReactNode;
const lines = (text: string) => text.split('\n').map((line, index) => <span key={index}>{line}<br /></span>);

function Party({ title, name, postal, address, suffix }: { title?: string; name: string; postal: string; address: string; suffix?: string }) {
  return <div className="outsource-party">
    {title && <div className="outsource-party-title">{title}</div>}
    <div>〒{postal || '　'}</div>
    <div>{address ? lines(address) : '　'}</div>
    <div className="outsource-party-name">{name || '　'}{suffix ? `　${suffix}` : ''}</div>
  </div>;
}

function PayoutTable({ s }: { s: Settlement }) {
  const counted = s.payouts.filter(p => p.counted);
  return <table className="outsource-table">
    <thead><tr><th>振込日</th><th>決済期間</th><th>追跡ID</th><th className="num">支払金額</th></tr></thead>
    <tbody>{counted.length ? counted.map(p => <tr key={p.group_id}><td>{payoutDate(p)}</td><td>{payoutPeriod(p)}</td><td>{p.trace_id || '—'}</td><td className="num">{yenText(p.total)}</td></tr>)
      : <tr><td colSpan={4}>この月の入金はありません。</td></tr>}</tbody>
    <tfoot><tr><td colSpan={3}>入金合計</td><td className="num">{yenText(s.total)}</td></tr></tfoot>
  </table>;
}

function TaxTable({ total }: { total: number }) {
  const { tax, net } = taxSplit(total);
  return <table className="outsource-table outsource-tax">
    <thead><tr><th className="num">入金額（税込み）</th><th className="num">入金額（税抜き）</th><th className="num">消費税額（10%）</th></tr></thead>
    <tbody><tr><td className="num">{yenText(total)}</td><td className="num">{yenText(net)}</td><td className="num">{yenText(tax)}</td></tr></tbody>
  </table>;
}

function SettleTable({ s }: { s: Settlement }) {
  return <table className="outsource-table outsource-settle">
    <tbody>
      <tr><th>Amazonストア売上金（代理受領分）入金合計</th><td className="num">{yenText(s.total)}</td></tr>
      <tr><th>アカウント利用料（{monthLabel(s.month)}分）</th><td className="num">−{yenText(s.fee)}</td></tr>
      <tr className="outsource-settle-total"><th>お振込み額</th><td className="num">{yenText(s.amount)}</td></tr>
    </tbody>
  </table>;
}

function Sheet({ title, issued, children }: { title: string; issued: string; children: ReactNode }) {
  return <article className="outsource-sheet">
    <header className="outsource-heading"><h1>{title}</h1></header>
    <div className="outsource-issued">発行日：{dayLabel(issued)}</div>
    {children}
  </article>;
}

export default function OutsourcedDocuments({ s, issued, renderPage }: { s: Settlement; issued: string; renderPage: Render }) {
  const a = s.account;
  const holder = { name: a.holder_name, postal: a.holder_postal, address: a.holder_address };
  const self = { name: a.self_name, postal: a.self_postal, address: a.self_address };
  const period = `${monthLabel(s.month)}分（${dayLabel(s.month + '-01')}〜${dayLabel(s.closing_date)} 締め）`;
  const pages: ReactNode[] = [
    <Sheet key="1" title="請　求　書" issued={issued}>
      <div className="outsource-parties">
        <Party {...holder} suffix="様" />
        <Party title="請求者" {...self} />
      </div>
      <p>件名：Amazonストア売上金の精算（{period}）</p>
      <p>下記の通り、ご請求申し上げます。</p>
      <div className="outsource-total"><span>ご請求金額</span><strong>{yenText(s.amount)}</strong></div>
      <SettleTable s={s} />
      <p>お支払期限：{dayLabel(s.due_date)}</p>
      <table className="outsource-table outsource-bank"><tbody>
        <tr><th colSpan={2}>お振込み先</th></tr>
        <tr><td>銀行名</td><td>{a.bank_name}</td></tr><tr><td>支店名</td><td>{a.bank_branch}</td></tr>
        <tr><td>口座</td><td>{a.bank_account_type}　{a.bank_account_number}</td></tr><tr><td>口座名義</td><td>{a.bank_holder}</td></tr>
      </tbody></table>
      <div className="outsource-note"><div>備考</div><p>{a.account_label}（ショップ名：{a.shop_name || '—'}）の売上金は請求者に帰属し、アカウント主が代わりに受領したものです。入金の明細は別紙「立替清算書」のとおりです。</p></div>
    </Sheet>,
    <Sheet key="2" title="立替清算書" issued={issued}>
      <div className="outsource-parties">
        <Party {...self} suffix="様" />
        <Party title="立替者（代理受領者）" {...holder} />
      </div>
      <p>ショップ名：{a.shop_name || '—'}（{a.account_label}）　対象：{period}</p>
      <p>下記の通り、Amazonストアの売上金を代わりに受領致しました。</p>
      <PayoutTable s={s} />
      <TaxTable total={s.total} />
    </Sheet>,
    <Sheet key="3" title="受　領　書" issued={issued}>
      <div className="outsource-parties">
        <Party {...holder} suffix="様" />
        <Party title="受領者" {...self} />
      </div>
      <p>ショップ名：{a.shop_name || '—'}（{a.account_label}）　対象：{period}</p>
      <p>下記の通り、代わりに受領いただいたAmazonストアの売上金を受領致しました。</p>
      <div className="outsource-total"><span>受領金額</span><strong>{yenText(s.amount)}</strong></div>
      <SettleTable s={s} />
      <PayoutTable s={s} />
    </Sheet>,
    <Sheet key="4" title="清算明細書" issued={issued}>
      <div className="outsource-parties">
        <Party {...self} suffix="様" />
        <Party title="立替者（代理受領者）" {...holder} />
      </div>
      <p>ショップ名：{a.shop_name || '—'}（{a.account_label}）　対象：{period}</p>
      <p>下記の通り、代わりに受領したAmazonストアの売上金を清算致します。</p>
      <SettleTable s={s} />
      <PayoutTable s={s} />
      <TaxTable total={s.total} />
    </Sheet>,
  ];
  return <div className="outsource-documents">{pages.map((page, index) => renderPage(page, index))}</div>;
}
