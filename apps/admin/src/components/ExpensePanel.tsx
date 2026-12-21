import { useEffect, useRef, useState, type FormEvent } from 'react';
import { yen } from '@bussan/shared';
import { fetchCards, saveExpense, updateExpense } from '../api';
import { expenseCategories, expenseCategoryLabel, type ExpenseInput } from '../expenses';
import DateInput from './DateInput';
import { errorMessage } from '../errorMessage';
import NumberInput from '../../../delivery/src/components/NumberInput';


export default function ExpensePanel({ onSaved, onBusyChange, onClose, initial, template }: { onSaved: (saved: ExpenseInput) => void; onBusyChange: (busy: boolean) => void; onClose?: () => void; initial?: ExpenseInput; template?: { id: string; category: '固定費' | '外注費'; name: string; card_id: string | null; month: string; amount?: number | null } }) {
  const [date, setDate] = useState(() => initial?.incurred_on ?? (template ? '' : new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)));
  const [category, setCategory] = useState<ExpenseInput['category'] | ''>(initial ? expenseCategoryLabel(initial.category) : template?.category ?? '');
  const [name, setName] = useState(initial?.name ?? template?.name ?? '');
  const [amount, setAmount] = useState(initial ? String(initial.amount) : template?.amount != null ? String(template.amount) : '');
  const [card, setCard] = useState(initial?.card_id ?? template?.card_id ?? '');
  const [original, setOriginal] = useState(initial);
  const [cards, setCards] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  const id = useRef(initial?.id ?? template?.id ?? crypto.randomUUID());
  const saving = useRef(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (template && window.matchMedia('(max-width:1279px)').matches) panel.current?.scrollIntoView({ block: 'start' });
  }, [template?.id]);

  useEffect(() => {
    let active = true;
    fetchCards('expense').then(c => { if (active) setCards(c); })
      .catch(e => { if (active) setError(errorMessage(e)); });
    return () => { active = false; };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving.current) return;
    saving.current = true; setBusy(true); onBusyChange(true); setError(''); setDone('');
    try {
      if (!category) throw new Error('経費区分を選択してください。');
      if (!amount.trim()) throw new Error('金額を入力してください。');
      // 2026-12-04 ユーザー指示：経費を登録するときは支払い方法も必須。
      if (!card) throw new Error('支払い方法を選択してください。');
      if (template && date.slice(0, 7) !== template.month) throw new Error(`${template.month}の日付を入力してください。`);
      const input: ExpenseInput = {
        id: id.current, incurred_on: date, category, name: name.trim(), amount: Number(amount),
        card_id: card || null, staff_id: original?.staff_id ?? null, memo: original?.memo ?? null,
      };
      if (original) await updateExpense(input, original);
      else await saveExpense(input);
      setDone(`${date} ${input.name} ${yen(input.amount)}を保存しました。左メニューの「経費」で確認できます。`);
      if (initial || template) setOriginal(input);
      else { id.current = crypto.randomUUID(); setName(''); setAmount(''); }
      onSaved(input);
    } catch (e) { setError(errorMessage(e)); }
    finally { saving.current = false; setBusy(false); onBusyChange(false); }
  }

  return <aside ref={panel} id="expense-panel" className="expense-panel card registration-form" aria-label="経費登録パネル">
    <div className="toolbar"><h2>{original ? '経費編集' : '経費登録'}</h2>{onClose && <button type="button" className="btn expense-panel-close" disabled={busy} onClick={onClose}>閉じる</button>}</div>
    {error && <div className="error" role="alert">{error}</div>}
    {done && <div className="ok" role="status">{done}</div>}
    <form onSubmit={submit}>
      <fieldset disabled={busy} className="expense-fields registration-fields">
        <label className="field"><span>区分</span><select required value={category} onChange={e => setCategory(e.target.value as typeof category)}><option value="" disabled>選択してください</option>{expenseCategories.map(c => <option key={c}>{c}</option>)}</select></label>
        <label className="field expense-date-field"><span>日付</span><DateInput className="expense-date-input" required value={date} onChange={e => setDate(e.target.value)} /></label>
        <label className="field expense-wide"><span>内容</span><input type="text" required maxLength={200} value={name} onChange={e => setName(e.target.value)} placeholder="梱包資材、家賃など" /></label>
        <label className="field"><span>金額（円）</span><NumberInput comma required step={1} value={amount} onChange={e => setAmount(e.target.value)} /></label>
        <label className="field"><span>支払い方法</span><select required value={card} onChange={e => setCard(e.target.value)}><option value="" disabled>選択してください</option>{cards.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <button className="btn primary expense-submit" type="submit">{busy ? '保存中…' : '経費登録'}</button>
      </fieldset>
    </form>
  </aside>;
}
