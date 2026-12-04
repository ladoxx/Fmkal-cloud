import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SecurityModule } from '../security/security.module';
import { StorageModule } from '../storage/storage.module';
import { BackupCleanupService } from './backup-cleanup.service';
import { MailService } from './mail.service';
import { SystemController } from './system.controller';
import { SystemMonitorService } from './system-monitor.service';

@Module({
  imports: [AuthModule, SecurityModule, StorageModule],
  controllers: [SystemController],
  providers: [MailService, SystemMonitorService, BackupCleanupService],
  exports: [MailService, SystemMonitorService, BackupCleanupService],
})
export class SystemModule {}
