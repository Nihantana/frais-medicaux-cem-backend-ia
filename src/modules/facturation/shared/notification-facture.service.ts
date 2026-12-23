import { Injectable, NotFoundException } from '@nestjs/common';
import type {
  MouvementFacture,
  Prisma,
} from '../../../generated/prisma/client.js';
import {
  PorteeNotification,
  TypeMouvement,
  TypeNotification,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';

const TYPES_NOTIFIABLES = new Set<TypeMouvement>([
  TypeMouvement.ENVOI_VALIDATION,
  TypeMouvement.RETOUR_POUR_CORRECTION,
  TypeMouvement.RETOUR_PRESTATAIRE,
  TypeMouvement.RECEPTION_APRES_MODIFICATION,
  TypeMouvement.VALIDATION,
  TypeMouvement.SORTIE,
  TypeMouvement.DEMANDE_SUPPRESSION,
]);

type ClientTransaction = Prisma.TransactionClient;

export type NotificationFactureVue = {
  id: number;
  source: 'FACTURE' | 'SYSTEME';
  factureGlobaleId: number | null;
  mouvementId: number | null;
  portee: PorteeNotification | null;
  type: string;
  titre: string;
  message: string;
  luLe: Date | null;
  createdAt: Date;
  facture: { refSociale: string; statut: string } | null;
};

@Injectable()
export class NotificationFactureService {
  constructor(private readonly prisma: PrismaService) {}

  async creerPourMouvement(
    tx: ClientTransaction,
    mouvement: MouvementFacture,
  ): Promise<void> {
    if (!TYPES_NOTIFIABLES.has(mouvement.type)) return;

    const facture = await tx.factureGlobale.findUnique({
      where: { id: mouvement.factureGlobaleId },
      select: { id: true, refSociale: true, statut: true },
    });
    if (facture === null) {
      throw new NotFoundException(
        `La facture ${mouvement.factureGlobaleId} du mouvement est introuvable.`,
      );
    }

    const type = mouvement.type as TypeNotification;
    const contenu = contenuNotification(type, facture.refSociale);
    const portee = mouvement.adresseAId === null
      ? PorteeNotification.GLOBALE
      : PorteeNotification.INDIVIDUELLE;
    const utilisateurs = mouvement.adresseAId === null
      ? await tx.utilisateur.findMany({
          where: { id: { not: mouvement.effectueParId } },
          select: { id: true },
        })
      : [{ id: mouvement.adresseAId }];

    if (utilisateurs.length === 0) return;

    await tx.notification.createMany({
      data: utilisateurs.map(({ id }) => ({
        utilisateurId: id,
        factureGlobaleId: facture.id,
        mouvementId: mouvement.id,
        portee,
        type,
        titre: contenu.titre,
        message: contenu.message,
      })),
      skipDuplicates: true,
    });
  }

  async lister(
    utilisateurId: number,
    nonLuesSeulement = false,
  ): Promise<NotificationFactureVue[]> {
    const filtreLecture = nonLuesSeulement ? { luLe: null } : {};
    const [notificationsFacture, notificationsSysteme] = await Promise.all([
      this.prisma.notification.findMany({
        where: { utilisateurId, ...filtreLecture },
        include: {
          factureGlobale: { select: { refSociale: true, statut: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      this.prisma.notificationSysteme.findMany({
        where: { utilisateurId, ...filtreLecture },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);

    return [
      ...notificationsFacture.map(
        ({ factureGlobale, ...notification }): NotificationFactureVue => ({
          ...notification,
          source: 'FACTURE',
          facture: factureGlobale,
        }),
      ),
      ...notificationsSysteme.map((notification): NotificationFactureVue => ({
        ...notification,
        source: 'SYSTEME',
        factureGlobaleId: null,
        mouvementId: null,
        portee: null,
        facture: null,
      })),
    ]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, 100);
  }

  async compterNonLues(utilisateurId: number): Promise<number> {
    const [factures, systeme] = await Promise.all([
      this.prisma.notification.count({
        where: { utilisateurId, luLe: null },
      }),
      this.prisma.notificationSysteme.count({
        where: { utilisateurId, luLe: null },
      }),
    ]);
    return factures + systeme;
  }

  async marquerLue(
    utilisateurId: number,
    id: number,
    source: 'FACTURE' | 'SYSTEME' = 'FACTURE',
  ): Promise<void> {
    if (source === 'SYSTEME') {
      const resultat = await this.prisma.notificationSysteme.updateMany({
        where: { id, utilisateurId },
        data: { luLe: new Date() },
      });
      if (resultat.count === 0) {
        throw new NotFoundException('La notification est introuvable.');
      }
      return;
    }

    const resultat = await this.prisma.notification.updateMany({
      where: { id, utilisateurId },
      data: { luLe: new Date() },
    });
    if (resultat.count === 0) {
      throw new NotFoundException('La notification est introuvable.');
    }
  }

  async marquerToutesLues(utilisateurId: number): Promise<void> {
    await Promise.all([
      this.prisma.notification.updateMany({
        where: { utilisateurId, luLe: null },
        data: { luLe: new Date() },
      }),
      this.prisma.notificationSysteme.updateMany({
        where: { utilisateurId, luLe: null },
        data: { luLe: new Date() },
      }),
    ]);
  }
}

function contenuNotification(type: TypeNotification, refSociale: string): {
  titre: string;
  message: string;
} {
  const contenus: Record<TypeNotification, { titre: string; message: string }> = {
    ENVOI_VALIDATION: {
      titre: 'Facture à valider',
      message: `La facture ${refSociale} vous est adressée pour validation.`,
    },
    RETOUR_POUR_CORRECTION: {
      titre: 'Facture à corriger',
      message: `La facture ${refSociale} nécessite une correction.`,
    },
    RETOUR_PRESTATAIRE: {
      titre: 'Retour de facture',
      message: `La facture ${refSociale} a été retournée au prestataire.`,
    },
    RECEPTION_APRES_MODIFICATION: {
      titre: 'Correction reçue',
      message: `La facture ${refSociale} a reçu une modification.`,
    },
    VALIDATION: {
      titre: 'Facture validée',
      message: `La facture ${refSociale} a été validée.`,
    },
    SORTIE: {
      titre: 'Facture sortie',
      message: `La facture ${refSociale} a été enregistrée comme sortie.`,
    },
    DEMANDE_SUPPRESSION: {
      titre: 'Suppression demandée',
      message: `La suppression de la facture ${refSociale} est demandée.`,
    },
  };
  return contenus[type];
}
