import {
  CanActivate,
  ExecutionContext,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { SharingService } from './sharing.service';

/**
 * Validates that a public file-drop token is active, file-drop enabled, and
 * passes password verification BEFORE Multer buffers or writes any uploaded
 * files to disk.
 */
@Injectable()
export class PublicFileDropGuard implements CanActivate {
  constructor(private readonly sharingService: SharingService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const rawToken = req.params?.token;
    const token = Array.isArray(rawToken) ? rawToken[0] : (rawToken ?? '');
    const rawPassword = req.headers['x-link-password'];
    const password = Array.isArray(rawPassword)
      ? rawPassword[0]
      : rawPassword;

    await this.sharingService.assertPublicFileDropAllowed(token, password);
    return true;
  }
}
