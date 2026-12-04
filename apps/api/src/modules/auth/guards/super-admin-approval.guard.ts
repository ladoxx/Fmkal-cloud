import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { UserRole } from '@fmkal/shared';
import { PrismaService } from '../../../prisma/prisma.service';
import { RedisSecurityService } from '../../../common/redis-security.service';
import { extractRequestMeta } from '../../../common/request-ip.util';
import { CryptoService } from '../../security/crypto.service';
import type { AuthenticatedRequest } from '../decorators/current-user.decorator';

const MASTER_PIN_HEADER = 'x-master-approval-pin';

@Injectable()
export class SuperAdminApprovalGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly redisSecurity: RedisSecurityService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;

    if (!user) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        messageKey: 'auth.errors.unauthorized',
      });
    }

    if (user.role === UserRole.SUPER_ADMIN) {
      return true;
    }

    if (user.role !== UserRole.ADMIN) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        messageKey: 'auth.errors.forbidden',
      });
    }

    const { ipAddress, userAgent } = extractRequestMeta(request);
    const rateState = await this.redisSecurity.increment(
      `${user.sub}:${ipAddress ?? 'unknown'}`,
      60_000,
      6,
      300_000,
      'master_pin',
    );
    if (rateState.isBlocked || rateState.totalHits > 6) {
      throw new HttpException(
        {
          code: 'TOO_MANY_REQUESTS',
          messageKey: 'errors.tooManyRequests',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const rawHeader = request.headers[MASTER_PIN_HEADER];
    const providedPin = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;

    const systemConfig = await this.prisma.systemConfig.findUnique({
      where: { id: 'default' },
      select: { superAdminApprovalHash: true },
    });

    const isValid =
      typeof providedPin === 'string' &&
      providedPin.length > 0 &&
      typeof systemConfig?.superAdminApprovalHash === 'string' &&
      (await this.crypto.verifySecret(
        systemConfig.superAdminApprovalHash,
        providedPin,
      ));

    if (!isValid) {
      await this.prisma.auditLog.create({
        data: {
          actorId: user.sub,
          action: 'ADMIN_APPROVAL_FAILED',
          targetType: 'AdminAction',
          ipAddress,
          userAgent,
          approvedByMasterPin: false,
          metadata: {
            method: request.method,
            path: request.originalUrl,
          },
        },
      });

      throw new ForbiddenException({
        code: 'MASTER_PIN_REQUIRED',
        messageKey: 'admin.errors.masterPinInvalid',
      });
    }

    request.approvedByMasterPin = true;
    return true;
  }
}
