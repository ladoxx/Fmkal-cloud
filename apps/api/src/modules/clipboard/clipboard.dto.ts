import type {
  ClipboardKind,
  CreateClipboardDropRequest,
} from '@fmkal/shared';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

const CLIPBOARD_KINDS: readonly ClipboardKind[] = ['TEXT', 'LINK'];

export class CreateClipboardDropDto implements CreateClipboardDropRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20_000)
  content!: string;

  @IsOptional()
  @IsIn(CLIPBOARD_KINDS)
  kind?: ClipboardKind;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  deviceLabel?: string | null;

  @IsOptional()
  @IsBoolean()
  isPinned?: boolean;
}
