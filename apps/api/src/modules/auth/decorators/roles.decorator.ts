import { SetMetadata } from '@nestjs/common';
import type { UserRole } from '@fmkal/shared';

export const ROLES_KEY = 'fmkal_roles';

export const Roles = (...roles: UserRole[]): ReturnType<typeof SetMetadata> =>
  SetMetadata(ROLES_KEY, roles);
