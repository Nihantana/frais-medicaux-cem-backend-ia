import { describe, expect, it, vi } from 'vitest';
import { PermissionExpirationService } from '../../src/modules/utilisateur/permission-expiration.service.js';

describe('PermissionExpirationService', () => {
  it('notifie l’administrateur qui a accordé la permission expirée', async () => {
    const now = new Date('2026-11-24T10:00:00.000Z');
    const exception = {
      utilisateurId: 7,
      permissionId: 12,
      expireLe: new Date('2026-11-24T09:00:00.000Z'),
      accordeeParId: 3,
      utilisateur: { nom: 'Utilisateur test' },
      permission: { libelle: 'Accès spécial' },
    };
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const transaction = {
      utilisateurPermission: { updateMany },
      notificationSysteme: { createMany },
      utilisateur: { findMany: vi.fn() },
    };
    const prisma = {
      utilisateurPermission: {
        findMany: vi.fn().mockResolvedValue([exception]),
      },
      $transaction: vi.fn((operation) => operation(transaction)),
    };
    const service = new PermissionExpirationService(prisma as never);

    await service.traiterLesExpirations(now);

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        utilisateurId: 7,
        permissionId: 12,
        expireLe: exception.expireLe,
        expirationNotifieeLe: null,
      },
      data: { expirationNotifieeLe: now },
    });
    expect(createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          utilisateurId: 3,
          type: 'PERMISSION_EXPIREE',
          message: expect.stringContaining('Utilisateur test'),
        }),
      ],
    });
    expect(transaction.utilisateur.findMany).not.toHaveBeenCalled();
  });

  it('ne crée pas de doublon si une autre instance a déjà traité l’expiration', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const createMany = vi.fn();
    const prisma = {
      utilisateurPermission: {
        findMany: vi.fn().mockResolvedValue([
          {
            utilisateurId: 7,
            permissionId: 12,
            expireLe: new Date('2026-11-24T09:00:00.000Z'),
            accordeeParId: 3,
            utilisateur: { nom: 'Utilisateur test' },
            permission: { libelle: 'Accès spécial' },
          },
        ]),
      },
      $transaction: vi.fn((operation) =>
        operation({
          utilisateurPermission: { updateMany },
          notificationSysteme: { createMany },
          utilisateur: { findMany: vi.fn() },
        }),
      ),
    };
    const service = new PermissionExpirationService(prisma as never);

    await service.traiterLesExpirations(new Date());

    expect(createMany).not.toHaveBeenCalled();
  });
});
