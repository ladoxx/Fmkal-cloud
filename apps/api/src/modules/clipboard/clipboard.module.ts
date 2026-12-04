import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ClipboardController } from './clipboard.controller';
import { ClipboardService } from './clipboard.service';

@Module({
  imports: [AuthModule],
  controllers: [ClipboardController],
  providers: [ClipboardService],
  exports: [ClipboardService],
})
export class ClipboardModule {}
