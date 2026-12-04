import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CryptoService } from './crypto.service';
import { MailService } from './mail.service';
import { SecurityController } from './security.controller';
import { SecurityService } from './security.service';

@Module({
  imports: [forwardRef(() => AuthModule)],
  controllers: [SecurityController],
  providers: [CryptoService, MailService, SecurityService],
  exports: [CryptoService, MailService, SecurityService],
})
export class SecurityModule {}
