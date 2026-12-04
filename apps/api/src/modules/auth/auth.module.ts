import { forwardRef, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { randomBytes } from 'crypto';
import { SecurityModule } from '../security/security.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { SuperAdminApprovalGuard } from './guards/super-admin-approval.guard';
import { SetupController } from './setup.controller';
import { SetupService } from './setup.service';

@Module({
  imports: [
    forwardRef(() => SecurityModule),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const logger = new Logger('AuthModule');
        const configuredSecret = configService
          .get<string>('JWT_ACCESS_SECRET')
          ?.trim();
        const nodeEnv = configService.get<string>('NODE_ENV', 'development');

        let secret = configuredSecret;
        if (!secret) {
          if (nodeEnv === 'production') {
            throw new Error(
              'JWT_ACCESS_SECRET environment variable is required in production',
            );
          }
          secret = randomBytes(32).toString('hex');
          logger.warn(
            'JWT_ACCESS_SECRET is not set; using an ephemeral per-process JWT secret for non-production mode.',
          );
        }

        return {
          secret,
          signOptions: {
            expiresIn: configService.get<string>('JWT_ACCESS_TTL', '15m'),
          },
        };
      },
    }),
  ],
  controllers: [AuthController, SetupController],
  providers: [
    AuthService,
    SetupService,
    JwtAuthGuard,
    RolesGuard,
    SuperAdminApprovalGuard,
  ],
  exports: [
    JwtModule,
    AuthService,
    SetupService,
    JwtAuthGuard,
    RolesGuard,
    SuperAdminApprovalGuard,
  ],
})
export class AuthModule {}
