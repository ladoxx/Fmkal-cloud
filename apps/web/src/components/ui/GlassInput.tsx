import { forwardRef, useId } from 'react';
import type { InputHTMLAttributes, ReactNode } from 'react';

export type GlassInputSize = 'sm' | 'md' | 'lg';

export interface GlassInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  readonly label?: string;
  readonly helperText?: string;
  readonly errorText?: string;
  readonly leftIcon?: ReactNode;
  readonly rightSlot?: ReactNode;
  readonly size?: GlassInputSize;
  readonly containerClassName?: string;
}

export const GlassInput = forwardRef<HTMLInputElement, GlassInputProps>(
  function GlassInput(
    {
      label,
      helperText,
      errorText,
      leftIcon,
      rightSlot,
      size = 'md',
      id,
      className,
      containerClassName,
      'aria-describedby': ariaDescribedBy,
      ...rest
    },
    ref,
  ) {
    const generatedId = useId();
    const inputId = id ?? generatedId;
    const helperId = `${inputId}-helper`;
    const errorId = `${inputId}-error`;
    const isInvalid = Boolean(errorText);

    const describedByParts = [
      ariaDescribedBy,
      errorText ? errorId : undefined,
      !errorText && helperText ? helperId : undefined,
    ].filter(Boolean);

    const wrapClasses = [
      'fmkal-input-wrap',
      `fmkal-input-wrap--${size}`,
      isInvalid ? 'fmkal-input-wrap--invalid' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const fieldClasses = ['fmkal-field', containerClassName ?? '']
      .filter(Boolean)
      .join(' ');

    const inputClasses = ['fmkal-input', className ?? '']
      .filter(Boolean)
      .join(' ');

    return (
      <div className={fieldClasses}>
        {label !== undefined && (
          <label className="fmkal-field__label" htmlFor={inputId}>
            {label}
          </label>
        )}
        <div className={wrapClasses}>
          {leftIcon !== undefined && (
            <span className="fmkal-input__icon" aria-hidden="true">
              {leftIcon}
            </span>
          )}
          <input
            ref={ref}
            id={inputId}
            className={inputClasses}
            aria-invalid={isInvalid || undefined}
            aria-describedby={
              describedByParts.length > 0
                ? describedByParts.join(' ')
                : undefined
            }
            {...rest}
          />
          {rightSlot !== undefined && rightSlot}
        </div>
        {errorText !== undefined && errorText.length > 0 ? (
          <span id={errorId} className="fmkal-field__error" role="alert">
            {errorText}
          </span>
        ) : helperText !== undefined && helperText.length > 0 ? (
          <span id={helperId} className="fmkal-field__helper">
            {helperText}
          </span>
        ) : null}
      </div>
    );
  },
);
