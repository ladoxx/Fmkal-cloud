import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AgentGatewayService } from './agent-gateway.service';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';

@Module({
  imports: [AuthModule],
  controllers: [DevicesController],
  providers: [DevicesService, AgentGatewayService],
  exports: [DevicesService, AgentGatewayService],
})
export class DevicesModule {}
