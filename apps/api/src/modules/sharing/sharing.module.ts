import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { SecurityModule } from '../security/security.module';
import { StorageModule } from '../storage/storage.module';
import { PublicFileDropGuard } from './public-file-drop.guard';
import { PublicLinkController } from './public-link.controller';
import { SharingController } from './sharing.controller';
import { SharingService } from './sharing.service';

@Module({
  imports: [AuthModule, BillingModule, SecurityModule, StorageModule],
  controllers: [SharingController, PublicLinkController],
  providers: [SharingService, PublicFileDropGuard],
  exports: [SharingService],
})
export class SharingModule {}
