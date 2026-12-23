import { describe, expect, it, vi } from 'vitest';
import { UtilisateurService } from '../../src/modules/utilisateur/utilisateur.service.js';

describe('UtilisateurService.modifierPermission', () => {
  it('accorde une permission supplémentaire pour sept jours et notifie le bénéficiaire', async () => {
    const notificationCreate = vi.fn().mockResolvedValue({});
    const upsert = vi.fn().mockImplementation(({ create }) =>
      Promise.resolve({
        permission: { id: 12, code: 'permission.temporaire', libelle: 'Accès spécial' },
        autorisee: true,
        expireLe: create.expireLe,
      }),
    );
    const prisma = {
      utilisateur: {
        findUnique: vi.fn().mockResolvedValue({
          id: 7,
          rolesAssignees: [],
        }),
      },
      permission: {
        findUnique: vi.fn().mockResolvedValue({
          id: 12,
          code: 'permission.temporaire',
          libelle: 'Accès spécial',
        }),
      },
      roleConfigPermission: { findMany: vi.fn().mockResolvedValue([]) },
      utilisateurPermission: { deleteMany: vi.fn() },
      $transaction: vi.fn((operation) =>
        operation({
          utilisateurPermission: { upsert },
          notificationSysteme: { create: notificationCreate },
        }),
      ),
    };
    const service = new UtilisateurService(prisma as never);
    const avant = Date.now();

    const resultat = await service.modifierPermission(
      7,
      'permission.temporaire',
      true,
      3,
    );

    const expireLe = upsert.mock.calls[0]?.[0].create.expireLe as Date;
    expect(expireLe.getTime()).toBeGreaterThanOrEqual(
      avant + 7 * 24 * 60 * 60 * 1000,
    );
    expect(expireLe.getTime()).toBeLessThanOrEqual(
      Date.now() + 7 * 24 * 60 * 60 * 1000,
    );
    expect(resultat.expireLe).toEqual(expireLe);
    expect(notificationCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        utilisateurId: 7,
        type: 'PERMISSION_AJOUTEE',
      }),
    });
  });

  it('ne rend pas temporaire une permission déjà héritée du rôle', async () => {
    const upsert = vi.fn();
    const prisma = {
      utilisateur: {
        findUnique: vi.fn().mockResolvedValue({
          id: 7,
          rolesAssignees: [{ role: { code: 'ADJOINT' } }],
        }),
      },
      permission: {
        findUnique: vi.fn().mockResolvedValue({
          id: 12,
          code: 'notifications.read',
          libelle: 'Consulter les notifications',
        }),
      },
      roleConfigPermission: { findMany: vi.fn().mockResolvedValue([]) },
      utilisateurPermission: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
      $transaction: vi.fn(),
    };
    const service = new UtilisateurService(prisma as never);

    const resultat = await service.modifierPermission(
      7,
      'notifications.read',
      true,
      3,
    );

    expect(resultat).toMatchObject({ autorisee: true, expireLe: null });
    expect(prisma.utilisateurPermission.deleteMany).toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
