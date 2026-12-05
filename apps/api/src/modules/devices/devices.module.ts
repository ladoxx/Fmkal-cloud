import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { SecurityModule } from '../security/security.module';
import { AgentGatewayService } from './agent-gateway.service';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { SyncService } from './sync.service';
import { WebDavConnectorService } from './webdav-connector.service';
import { WebDavController } from './webdav.controller';

@Module({
  imports: [AuthModule, BillingModule, SecurityModule],
  controllers: [WebDavController, DevicesController],
  providers: [
    DevicesService,
    AgentGatewayService,
    SyncService,
    WebDavConnectorService,
  ],
  exports: [DevicesService, AgentGatewayService, SyncService],
})
export class DevicesModule {}
