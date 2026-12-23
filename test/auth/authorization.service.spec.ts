import { describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from '../../src/modules/auth/authorization.service.js';

describe('AuthorizationService', () => {
  it('n’applique pas une permission personnalisée déjà expirée', async () => {
    const permissionExpiree = {
      autorisee: true,
      expireLe: new Date(Date.now() - 1_000),
      permission: { code: 'permission.temporaire' },
    };
    const prisma = {
      utilisateur: {
        findUnique: vi.fn().mockResolvedValue({
          rolesAssignees: [],
          permissionsPersonnalisees: [permissionExpiree],
        }),
      },
      roleConfigPermission: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const service = new AuthorizationService(prisma as never);

    const permissions = await service.obtenirPermissions(7);

    expect(permissions.has('permission.temporaire')).toBe(false);
    expect(
      prisma.utilisateur.findUnique.mock.calls[0]?.[0].select
        .permissionsPersonnalisees.where,
    ).toEqual({
      OR: [{ expireLe: null }, { expireLe: { gt: expect.any(Date) } }],
    });
  });
});
