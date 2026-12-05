import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AgentGatewayService } from './agent-gateway.service';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { SyncService } from './sync.service';

@Module({
  imports: [AuthModule],
  controllers: [DevicesController],
  providers: [DevicesService, AgentGatewayService, SyncService],
  exports: [DevicesService, AgentGatewayService, SyncService],
})
export class DevicesModule {}
