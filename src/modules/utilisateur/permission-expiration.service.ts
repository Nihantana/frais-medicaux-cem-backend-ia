import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service.js';

const INTERVALLE_EXPIRATION_MS = 60_000;

@Injectable()
export class PermissionExpirationService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PermissionExpirationService.name);
  private intervalle: NodeJS.Timeout | undefined;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit(): void {
    void this.traiterLesExpirationsAvecJournalisation();
    this.intervalle = setInterval(
      () => void this.traiterLesExpirationsAvecJournalisation(),
      INTERVALLE_EXPIRATION_MS,
    );
    this.intervalle.unref();
  }

  onModuleDestroy(): void {
    if (this.intervalle !== undefined) clearInterval(this.intervalle);
  }

  async traiterLesExpirations(now = new Date()): Promise<void> {
    const exceptionsExpirees = await this.prisma.utilisateurPermission.findMany(
      {
        where: {
          autorisee: true,
          expireLe: { lte: now },
          expirationNotifieeLe: null,
        },
        select: {
          utilisateurId: true,
          permissionId: true,
          expireLe: true,
          accordeeParId: true,
          utilisateur: { select: { nom: true } },
          permission: { select: { libelle: true } },
        },
      },
    );

    for (const exception of exceptionsExpirees) {
      await this.prisma.$transaction(async (tx) => {
        const reclamation = await tx.utilisateurPermission.updateMany({
          where: {
            utilisateurId: exception.utilisateurId,
            permissionId: exception.permissionId,
            expireLe: exception.expireLe,
            expirationNotifieeLe: null,
          },
          data: { expirationNotifieeLe: now },
        });
        if (reclamation.count === 0) return;

        const destinataires =
          exception.accordeeParId === null
            ? await tx.utilisateur.findMany({
                where: {
                  rolesAssignees: {
                    some: { role: { code: 'ADMINISTRATEUR' } },
                  },
                },
                select: { id: true },
              })
            : [{ id: exception.accordeeParId }];
        if (destinataires.length === 0) {
          throw new Error(
            'Aucun administrateur ne peut recevoir le rappel d’expiration.',
          );
        }

        await tx.notificationSysteme.createMany({
          data: destinataires.map(({ id }) => ({
            utilisateurId: id,
            type: 'PERMISSION_EXPIREE',
            titre: 'Permission temporaire expirée',
            message: `La dérogation « ${exception.permission.libelle} » accordée à ${exception.utilisateur.nom} a expiré.`,
          })),
        });
      });
    }
  }

  private async traiterLesExpirationsAvecJournalisation(): Promise<void> {
    try {
      await this.traiterLesExpirations();
    } catch (error) {
      this.logger.error(
        'Impossible de traiter les permissions temporaires expirées.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
