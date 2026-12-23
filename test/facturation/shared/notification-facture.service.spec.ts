import { describe, expect, it, vi } from 'vitest';
import {
  PorteeNotification,
  TypeMouvement,
  TypeNotification,
} from '../../../src/generated/prisma/enums.js';
import { NotificationFactureService } from '../../../src/modules/facturation/shared/notification-facture.service.js';

describe('NotificationFactureService', () => {
  it('adresse l’avis d’envoi en validation au destinataire du mouvement', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = {
      factureGlobale: {
        findUnique: vi.fn().mockResolvedValue({
          id: 42,
          refSociale: 'FAC-42',
          statut: 'EN_VALIDATION',
        }),
      },
      utilisateur: { findMany: vi.fn() },
      notification: { createMany },
    };
    const service = new NotificationFactureService({} as never);

    await service.creerPourMouvement(tx as never, {
      id: 73,
      factureGlobaleId: 42,
      effectueParId: 3,
      adresseAId: 8,
      type: TypeMouvement.ENVOI_VALIDATION,
    } as never);

    expect(createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          utilisateurId: 8,
          factureGlobaleId: 42,
          mouvementId: 73,
          portee: PorteeNotification.INDIVIDUELLE,
          type: TypeNotification.ENVOI_VALIDATION,
          message: expect.stringContaining('FAC-42'),
        }),
      ],
      skipDuplicates: true,
    });
    expect(tx.utilisateur.findMany).not.toHaveBeenCalled();
  });

  it('combine les notifications de facture et les notifications système', async () => {
    const facture = {
      id: 1,
      utilisateurId: 7,
      factureGlobaleId: 42,
      mouvementId: 73,
      portee: PorteeNotification.INDIVIDUELLE,
      type: TypeNotification.ENVOI_VALIDATION,
      titre: 'Facture à valider',
      message: 'Une facture attend votre validation.',
      luLe: null,
      createdAt: new Date('2026-11-24T11:00:00.000Z'),
      factureGlobale: { refSociale: 'FAC-42', statut: 'EN_VALIDATION' },
    };
    const systeme = {
      id: 1,
      utilisateurId: 7,
      type: 'PERMISSION_AJOUTEE',
      titre: 'Permission temporaire accordée',
      message: 'Elle expire dans sept jours.',
      luLe: null,
      createdAt: new Date('2026-11-24T10:00:00.000Z'),
    };
    const prisma = {
      notification: { findMany: vi.fn().mockResolvedValue([facture]) },
      notificationSysteme: {
        findMany: vi.fn().mockResolvedValue([systeme]),
      },
    };
    const service = new NotificationFactureService(prisma as never);

    const notifications = await service.lister(7, true);

    expect(notifications.map(({ source }) => source)).toEqual([
      'FACTURE',
      'SYSTEME',
    ]);
    expect(notifications[1]).toMatchObject({
      factureGlobaleId: null,
      mouvementId: null,
      source: 'SYSTEME',
      type: 'PERMISSION_AJOUTEE',
    });
  });
});
