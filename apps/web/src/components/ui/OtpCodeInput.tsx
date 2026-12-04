import { useEffect, useRef } from 'react';
import type { ChangeEvent, ClipboardEvent, KeyboardEvent } from 'react';

export type OtpCodeLength = 4 | 6;
export type OtpInputMode = 'numeric' | 'text';

export interface OtpCodeInputProps {
  readonly length?: OtpCodeLength;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onComplete?: (value: string) => void;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly autoFocus?: boolean;
  readonly inputMode?: OtpInputMode;
  readonly groupAriaLabel: string;
  readonly getDigitAriaLabel: (index: number, total: number) => string;
  readonly className?: string;
}

function sanitizeInput(raw: string, inputMode: OtpInputMode): string {
  if (inputMode === 'numeric') {
    return raw.replace(/\D+/g, '');
  }
  return raw.replace(/[^a-zA-Z0-9]+/g, '').toUpperCase();
}

export function OtpCodeInput({
  length = 6,
  value,
  onChange,
  onComplete,
  disabled = false,
  invalid = false,
  autoFocus = false,
  inputMode = 'numeric',
  groupAriaLabel,
  getDigitAriaLabel,
  className,
}: OtpCodeInputProps) {
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const normalizedValue = sanitizeInput(value, inputMode).slice(0, length);

  const cells: string[] = Array.from(
    { length },
    (_, idx) => normalizedValue[idx] ?? '',
  );

  useEffect(() => {
    if (autoFocus && !disabled) {
      inputRefs.current[0]?.focus();
    }
  }, [autoFocus, disabled]);

  const focusCell = (index: number): void => {
    const clamped = Math.max(0, Math.min(length - 1, index));
    const target = inputRefs.current[clamped];
    if (target) {
      target.focus();
      target.select();
    }
  };

  const commitValue = (nextChars: readonly string[]): void => {
    const joined = nextChars.join('').slice(0, length);
    onChange(joined);
    if (joined.length === length) {
      onComplete?.(joined);
    }
  };

  const handleChange = (
    index: number,
    event: ChangeEvent<HTMLInputElement>,
  ): void => {
    const cleaned = sanitizeInput(event.target.value, inputMode);

    if (cleaned.length === 0) {
      const next = [...cells];
      next[index] = '';
      commitValue(next);
      return;
    }

    const next = [...cells];
    for (let offset = 0; offset < cleaned.length && index + offset < length; offset += 1) {
      next[index + offset] = cleaned[offset] ?? '';
    }

    commitValue(next);
    const nextFocus = Math.min(length - 1, index + cleaned.length);
    focusCell(nextFocus);
  };

  const handleKeyDown = (
    index: number,
    event: KeyboardEvent<HTMLInputElement>,
  ): void => {
    if (event.key === 'Backspace') {
      event.preventDefault();
      const next = [...cells];
      if (next[index]) {
        next[index] = '';
        commitValue(next);
      } else if (index > 0) {
        next[index - 1] = '';
        commitValue(next);
        focusCell(index - 1);
      }
      return;
    }

    if (event.key === 'Delete') {
      event.preventDefault();
      const next = [...cells];
      next[index] = '';
      commitValue(next);
      return;
    }

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      focusCell(index - 1);
      return;
    }

    if (event.key === 'ArrowRight') {
      event.preventDefault();
      focusCell(index + 1);
      return;
    }

    if (event.key === 'Home') {
      event.preventDefault();
      focusCell(0);
      return;
    }

    if (event.key === 'End') {
      event.preventDefault();
      focusCell(length - 1);
    }
  };

  const handlePaste = (
    index: number,
    event: ClipboardEvent<HTMLInputElement>,
  ): void => {
    event.preventDefault();
    const pasted = sanitizeInput(
      event.clipboardData.getData('text'),
      inputMode,
    );
    if (!pasted) {
      return;
    }

    const next = [...cells];
    const startIndex = pasted.length >= length ? 0 : index;
    for (
      let offset = 0;
      offset < pasted.length && startIndex + offset < length;
      offset += 1
    ) {
      next[startIndex + offset] = pasted[offset] ?? '';
    }

    commitValue(next);
    const targetIndex = Math.min(length - 1, startIndex + pasted.length);
    focusCell(targetIndex);
  };

  const rootClasses = ['fmkal-otp', className ?? ''].filter(Boolean).join(' ');

  return (
    <div className={rootClasses} role="group" aria-label={groupAriaLabel}>
      {cells.map((char, index) => {
        const cellClasses = [
          'fmkal-otp__cell',
          char ? 'fmkal-otp__cell--filled' : '',
          invalid ? 'fmkal-otp__cell--invalid' : '',
        ]
          .filter(Boolean)
          .join(' ');

        return (
          <input
            key={index}
            ref={(el) => {
              inputRefs.current[index] = el;
            }}
            type="text"
            inputMode={inputMode}
            autoComplete={index === 0 ? 'one-time-code' : 'off'}
            maxLength={length}
            value={char}
            disabled={disabled}
            aria-label={getDigitAriaLabel(index + 1, length)}
            aria-invalid={invalid || undefined}
            className={cellClasses}
            onChange={(event) => handleChange(index, event)}
            onKeyDown={(event) => handleKeyDown(index, event)}
            onPaste={(event) => handlePaste(index, event)}
            onFocus={(event) => event.currentTarget.select()}
          />
        );
      })}
    </div>
  );
}
