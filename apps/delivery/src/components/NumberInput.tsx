import { useEffect, useRef, useState, type ChangeEvent, type CompositionEvent, type InputHTMLAttributes } from 'react';
import { caretAfterNumberFormat, cleanNumberInput, formatNumberInput, numberInputValue, type NumberInputOptions } from '@bussan/shared';

// 2026-12-21 ユーザー指示：数字の入力欄は全角でも半角でも入力できるようにする（type="number" は全角を受け付けないため使わない）。
// 金額の欄（comma）だけ「12,800」のように自動でカンマを付ける。通番号・品番・数量・日数などはカンマを付けない。
// 日本語入力（IME）で打っている途中は書き換えず、確定したときに半角へ直す（途中で書き換えると数字が二重に入るため）。
// onChange には、カンマの無い半角の数字（value）と、その数（valueAsNumber、空なら NaN）を渡す。

export type NumberInputChange = { target: { value: string; valueAsNumber: number } };

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'min' | 'max' | 'step' | 'inputMode'> & {
  value: string | number | null | undefined;
  onChange?: (event: NumberInputChange) => void;
  /** 金額の欄：3桁ごとにカンマを付ける */
  comma?: boolean;
  min?: number | string;
  max?: number | string;
  /** 1 なら整数、0.1・0.01・"any" なら小数を入れられる（従来の type="number" と同じ考え方） */
  step?: number | string;
};

const finite = (value: number | string | undefined) => value === undefined || value === '' ? undefined : Number(value);

export default function NumberInput({ value, onChange, comma = false, min, max, step, onCompositionStart, onCompositionEnd, onBlur, ...props }: Props) {
  const minValue = finite(min), maxValue = finite(max);
  const options: NumberInputOptions = {
    decimal: step === 'any' || (step !== undefined && step !== '' && !Number.isInteger(Number(step))),
    negative: minValue === undefined || minValue < 0,
  };
  const ref = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const [draft, setDraft] = useState<string | null>(null);
  // 入力途中（「1.」「-」など）の文字は、親の値と同じ数を表すあいだ残す。
  const [typed, setTyped] = useState<string | null>(null);
  const fromValue = cleanNumberInput(value === null || value === undefined || (typeof value === 'number' && !Number.isFinite(value)) ? '' : String(value), options);
  const sameNumber = typed !== null && (Object.is(numberInputValue(typed), numberInputValue(fromValue)) || (Number.isNaN(numberInputValue(typed)) && Number.isNaN(numberInputValue(fromValue))));
  const shown = draft ?? formatNumberInput(sameNumber ? typed! : fromValue, comma);

  // 最小・最大の確認は、type="number" のときと同じく送信の前にブラウザーが止める。
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    const number = numberInputValue(fromValue);
    const message = Number.isNaN(number) ? ''
      : !options.decimal && !Number.isInteger(number) ? '整数で入力してください。'
      : minValue !== undefined && number < minValue ? `${formatNumberInput(String(minValue), comma)}以上で入力してください。`
      : maxValue !== undefined && number > maxValue ? `${formatNumberInput(String(maxValue), comma)}以下で入力してください。`
      : '';
    input.setCustomValidity(message);
  }, [fromValue, minValue, maxValue, comma, options.decimal]);

  function commit(input: HTMLInputElement) {
    const raw = input.value;
    const caret = input.selectionStart ?? raw.length;
    const clean = cleanNumberInput(raw, options);
    const formatted = formatNumberInput(clean, comma);
    setDraft(null);
    setTyped(clean);
    onChange?.({ target: { value: clean, valueAsNumber: numberInputValue(clean) } });
    const next = caretAfterNumberFormat(raw, caret, formatted, options);
    requestAnimationFrame(() => { if (document.activeElement === input) input.setSelectionRange(next, next); });
  }

  return <input
    {...props}
    ref={ref}
    type="text"
    inputMode={options.decimal ? 'decimal' : 'numeric'}
    autoComplete={props.autoComplete ?? 'off'}
    value={shown}
    onChange={(event: ChangeEvent<HTMLInputElement>) => {
      if (composing.current) { setDraft(event.currentTarget.value); return; }
      commit(event.currentTarget);
    }}
    onCompositionStart={(event: CompositionEvent<HTMLInputElement>) => { composing.current = true; setDraft(event.currentTarget.value); onCompositionStart?.(event); }}
    onCompositionEnd={(event: CompositionEvent<HTMLInputElement>) => { composing.current = false; commit(event.currentTarget); onCompositionEnd?.(event); }}
    onBlur={event => { if (composing.current) { composing.current = false; commit(event.currentTarget); } setTyped(null); onBlur?.(event); }}
  />;
}

/** 通番号・追跡番号など文字の欄用：全角の英数字を半角に直して渡す（日本語入力の途中は直さず、確定したときに直す）。 */
export function halfWidthTextHandlers(onValue: (value: string) => void) {
  return {
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      const composingNow = !!(event.nativeEvent as InputEvent | undefined)?.isComposing;
      onValue(composingNow ? event.target.value : toHalfWidthText(event.target.value));
    },
    onCompositionEnd: (event: CompositionEvent<HTMLInputElement>) => onValue(toHalfWidthText((event.target as HTMLInputElement).value)),
  };
}

/** 全角の英数字・ハイフンだけを半角にする（かな・漢字はそのまま）。 */
export function toHalfWidthText(raw: string): string {
  return raw.replace(/[０-９Ａ-Ｚａ-ｚ－]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}
