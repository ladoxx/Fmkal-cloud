import { Controller, Get, UseGuards } from '@nestjs/common';
import {
  UserRole,
  type ApiResponse,
  type StoragePoolInfo,
} from '@fmkal/shared';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { StorageEngineService } from './storage-engine.service';

@Controller('storage')
@UseGuards(JwtAuthGuard, RolesGuard)
export class StorageController {
  constructor(private readonly storageEngine: StorageEngineService) {}

  @Get('pools')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  async listPools(): Promise<ApiResponse<StoragePoolInfo[]>> {
    const data = await this.storageEngine.listPoolsWithStats();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
