import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { SmartToolsController } from './smart-tools.controller';
import { SmartToolsService } from './smart-tools.service';
import { StorageController } from './storage.controller';
import { StorageEngineService } from './storage-engine.service';

@Module({
  imports: [AuthModule],
  controllers: [StorageController, DashboardController, SmartToolsController],
  providers: [StorageEngineService, DashboardService, SmartToolsService],
  exports: [StorageEngineService, DashboardService, SmartToolsService],
})
export class StorageModule {}
