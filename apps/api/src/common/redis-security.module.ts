import { Global, Module } from '@nestjs/common';
import { RedisSecurityService } from './redis-security.service';

@Global()
@Module({
  providers: [RedisSecurityService],
  exports: [RedisSecurityService],
})
export class RedisSecurityModule {}
