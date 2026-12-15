import { useState, type FormEvent, type ReactNode } from 'react';
import { CONDITIONS, type ItemCondition } from '@bussan/shared';

// 2026-12-15 ユーザー指示：納品アプリからも追跡番号と商品状態（コンディション）を変えられるようにする。
// 誰が変えたかは app.items の変更履歴（audit_log の changed_by＝ログイン中の担当者）に残る。

// 全角の英数字・ハイフンを半角に直し、空白を取る（貼り付けた番号の表記ゆれをなくす）
export function normalizeTrackingInput(raw: string): string {
  return raw
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[‐－―ー−]/g, '-')
    .replace(/\s+/g, '')
    .trim();
}

export function trackingInputError(value: string): string | null {
  if (!value) return '追跡番号を入れてください';
  if (value.length > 40) return '追跡番号が長すぎます（40文字まで）';
  if (!/^[0-9A-Za-z-]+$/.test(value)) return '追跡番号は数字・英字・ハイフンで入れてください';
  return null;
}

type Props = {
  label: string;
  kind: 'tracking' | 'condition';
  current: string | null;
  display: ReactNode;
  onSave: (value: string) => Promise<void>;
};

export default function InlineFieldEditor({ label, kind, current, display, onSave }: Props) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function open() {
    setValue(current ?? (kind === 'condition' ? '' : ''));
    setError(null);
    setEditing(true);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    const next = kind === 'tracking' ? normalizeTrackingInput(value) : value;
    const problem = kind === 'tracking' ? trackingInputError(next) : (next ? null : 'コンディションを選んでください');
    if (problem) { setError(problem); return; }
    if (next === (current ?? '')) { setEditing(false); return; }
    setSaving(true);
    setError(null);
    try {
      await onSave(next);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存できませんでした');
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return <span className="inline-field-editor">
      {display}
      <button type="button" className="inline-field-edit-button" aria-label={`${label}を変更`} title={`${label}を変更`}
        onClick={event => { event.stopPropagation(); open(); }}>変更</button>
    </span>;
  }

  return <form className="inline-field-editor editing" onSubmit={submit} onClick={event => event.stopPropagation()}>
    <span className="inline-field-editor-label">{label}</span>
    {kind === 'tracking'
      ? <input type="text" inputMode="text" autoComplete="off" autoFocus aria-label={label} value={value} maxLength={60}
          onChange={event => setValue(event.target.value)} disabled={saving} />
      : <select aria-label={label} value={value} autoFocus onChange={event => setValue(event.target.value)} disabled={saving}>
          {!current && <option value="">選んでください</option>}
          {CONDITIONS.map((condition: ItemCondition) => <option key={condition} value={condition}>{condition}</option>)}
        </select>}
    <button type="submit" className="inline-field-save" disabled={saving}>{saving ? '保存中…' : '保存'}</button>
    <button type="button" className="inline-field-cancel" disabled={saving} onClick={() => setEditing(false)}>やめる</button>
    {error && <span className="error inline-field-error" role="alert">{error}</span>}
  </form>;
}
