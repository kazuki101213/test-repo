import { useRef, useState } from 'react';
import type { ChangeEvent, CompositionEvent, FocusEvent, InputHTMLAttributes } from 'react';

type DateInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange' | 'onBlur'> & {
  onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void;
};

function normalizeDate(input: string, finalize = false) {
  // 2026-12-21 全角の数字・スラッシュ・ハイフン（２０２６／１２／２１）も半角に直して受け付ける。
  const value = input.normalize('NFKC').replace(/[ー−‐]/g, '-');
  const parts = value.split(/[-/]/);
  const hasSeparator = parts.length > 1;
  if (hasSeparator) {
    const year = (parts[0] ?? '').replace(/\D/g, '').slice(0, 4);
    const monthAndDay = (parts[1] ?? '').replace(/\D/g, '');
    const month = monthAndDay.slice(0, 2);
    const day = `${monthAndDay.slice(2)}${(parts[2] ?? '').replace(/\D/g, '')}`.slice(0, 2);
    if (year.length < 4) return year;
    if (month.length === 1 && /^[2-9]$/.test(month) && !day) return `${year}-0${month}-`;
    const paddedMonth = month.length === 1 && finalize ? `0${month}` : month;
    const paddedDay = day.length === 1 && finalize ? `0${day}` : day;
    let result = `${year}-${paddedMonth}`;
    if (parts.length > 2 || day) result += `-${paddedDay}`;
    return result;
  }

  const digits = value.replace(/\D/g, '').slice(0, 8);
  if (digits.length < 4) return digits;
  if (digits.length === 4) return `${digits}-`;
  if (digits.length === 5) {
    const monthDigit = digits.slice(4);
    if (monthDigit === '1') return `${digits.slice(0, 4)}-1`;
    return `${digits.slice(0, 4)}-0${monthDigit}-`;
  }
  if (digits.length === 6) return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-`;
  const month = digits.slice(4, 6);
  const day = digits.slice(6);
  return `${digits.slice(0, 4)}-${month}-${finalize && day.length === 1 ? `0${day}` : day}`;
}

function withValue(event: ChangeEvent<HTMLInputElement>, value: string) {
  if (event.currentTarget.value !== value) event.currentTarget.value = value;
  return event;
}

export default function DateInput({ onChange, onBlur, value, disabled, min, max, className, style, ...props }: DateInputProps) {
  const pickerRef = useRef<HTMLInputElement>(null);
  const rawValue = value == null ? '' : String(value);
  const textValue = normalizeDate(rawValue);
  // 日本語入力（IME）で打っている途中は書き換えず、確定したときに直す（途中で書き換えると数字が二重に入るため）。
  const [composingText, setComposingText] = useState<string | null>(null);

  const handleTextChange = (event: ChangeEvent<HTMLInputElement>) => {
    if ((event.nativeEvent as InputEvent | undefined)?.isComposing) { setComposingText(event.currentTarget.value); return; }
    setComposingText(null);
    const raw = event.currentTarget.value.normalize('NFKC');
    const formatted = normalizeDate(raw);
    const caret = event.currentTarget.selectionStart ?? raw.length;
    const digitsBeforeCaret = raw.slice(0, caret).replace(/\D/g, '').length;
    const nextCaret = formatted.endsWith('-') ? formatted.length : Math.min(formatted.length, digitsBeforeCaret + (digitsBeforeCaret > 4 ? 1 : 0) + (digitsBeforeCaret > 6 ? 1 : 0));
    withValue(event, formatted);
    onChange?.(event);
    requestAnimationFrame(() => event.currentTarget?.setSelectionRange(nextCaret, nextCaret));
  };

  const handleTextBlur = (event: FocusEvent<HTMLInputElement>) => {
    const formatted = normalizeDate(event.currentTarget.value, true);
    const changed = event.currentTarget.value !== formatted;
    event.currentTarget.value = formatted;
    if (changed) onChange?.(event as unknown as ChangeEvent<HTMLInputElement>);
    onBlur?.(event);
  };

  const openPicker = () => {
    if (disabled) return;
    const picker = pickerRef.current as (HTMLInputElement & { showPicker?: () => void }) | null;
    if (!picker) return;
    if (typeof picker.showPicker === 'function') picker.showPicker();
    else picker.focus();
  };

  return (
    <span className="calendar-control">
      <input
        {...props}
        className={className}
        style={{ font: 'inherit', fontSize: 'inherit', ...style }}
        type="text"
        inputMode="numeric"
        pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}"
        placeholder={props.placeholder ?? 'YYYY-MM-DD'}
        value={composingText ?? textValue}
        disabled={disabled}
        onChange={handleTextChange}
        onCompositionEnd={(event: CompositionEvent<HTMLInputElement>) => handleTextChange(event as unknown as ChangeEvent<HTMLInputElement>)}
        onBlur={handleTextBlur}
      />
      <button type="button" className="calendar-button" aria-label="カレンダーを開く" title="カレンダーを開く" disabled={disabled} onClick={openPicker}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="17" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></svg>
      </button>
      <input ref={pickerRef} className="calendar-native-picker" type="date" disabled={disabled} readOnly={props.readOnly} value={textValue} min={min} max={max} tabIndex={-1} aria-label={`${props['aria-label'] ?? '日付'}をカレンダーから選択`} onChange={onChange} />
    </span>
  );
}
