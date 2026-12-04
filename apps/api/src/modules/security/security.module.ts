import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CryptoService } from './crypto.service';
import { SecurityController } from './security.controller';
import { SecurityService } from './security.service';

@Module({
  imports: [forwardRef(() => AuthModule)],
  controllers: [SecurityController],
  providers: [CryptoService, SecurityService],
  exports: [CryptoService, SecurityService],
})
export class SecurityModule {}
