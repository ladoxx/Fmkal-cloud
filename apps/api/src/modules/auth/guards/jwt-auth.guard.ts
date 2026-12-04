import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { UserRole } from '@fmkal/shared';
import { PrismaService } from '../../../prisma/prisma.service';
import type { AuthenticatedRequest } from '../decorators/current-user.decorator';

interface JwtAccessPayload {
  sub: string;
  username: string;
  email: string;
  role: UserRole;
  sessionId: string;
  purpose: string;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extractBearerToken(request);

    if (!token) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        messageKey: 'auth.errors.unauthorized',
      });
    }

    let payload: JwtAccessPayload;
    try {
      payload = await this.jwtService.verifyAsync<JwtAccessPayload>(token);
    } catch {
      throw new UnauthorizedException({
        code: 'INVALID_TOKEN',
        messageKey: 'auth.errors.invalidToken',
      });
    }

    if (payload.purpose !== 'access' || !payload.sub || !payload.sessionId) {
      throw new UnauthorizedException({
        code: 'INVALID_TOKEN',
        messageKey: 'auth.errors.invalidToken',
      });
    }

    const session = await this.prisma.session.findUnique({
      where: { id: payload.sessionId },
      select: {
        id: true,
        userId: true,
        revokedAt: true,
        expiresAt: true,
        user: {
          select: {
            id: true,
            username: true,
            email: true,
            role: true,
            isActive: true,
          },
        },
      },
    });

    if (
      !session ||
      session.userId !== payload.sub ||
      session.revokedAt !== null ||
      session.expiresAt.getTime() <= Date.now() ||
      !session.user.isActive
    ) {
      throw new UnauthorizedException({
        code: 'SESSION_EXPIRED',
        messageKey: 'auth.errors.sessionExpired',
      });
    }

    request.user = {
      sub: session.user.id,
      username: session.user.username,
      email: session.user.email,
      role: session.user.role as UserRole,
      sessionId: session.id,
    };

    return true;
  }

  private extractBearerToken(request: AuthenticatedRequest): string | null {
    const authHeader = request.headers.authorization;
    if (!authHeader) {
      return null;
    }
    const [scheme, token] = authHeader.split(' ');
    if (scheme !== 'Bearer' || !token) {
      return null;
    }
    return token.trim();
  }
}
