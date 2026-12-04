import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { FfmpegService } from './ffmpeg.service';
import { MediaQueueService } from './media-queue.service';

@Module({
  imports: [StorageModule],
  providers: [MediaQueueService, FfmpegService],
  exports: [MediaQueueService, FfmpegService],
})
export class MediaModule {}
