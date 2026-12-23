import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { Observable, Subject } from 'rxjs';
import { PrismaService } from '../../infrastructure/prisma/prisma.service.js';
import { AuditQueryDto } from './dtos/audit-query.dto.js';
import { KeycloakAdminService } from './keycloak-admin.service.js';

export interface AuditActionEvent {
  id: number;
  utilisateurId: number;
  utilisateurNom: string;
  utilisateurEmail: string | null;
  methode: string;
  route: string;
  cibleId: string | null;
  statutHttp: number | null;
  resultat: 'SUCCES' | 'ECHEC';
  creeLe: Date;
  termineLe: Date | null;
}

interface AuditActor {
  id: number;
  nom?: string;
  email?: string;
}

interface AuditActionInput {
  actor: AuditActor;
  methode: string;
  route: string;
  cibleId: string | null;
}

const LIMITE_EXPORT_AUDIT = 10_000;

function celluleCsv(value: string | number | Date | null): string {
  const texte = value instanceof Date ? value.toISOString() : String(value ?? '');
  const securise = /^[\t\r ]*[=+\-@]/.test(texte) ? `'${texte}` : texte;
  return `"${securise.replace(/"/g, '""')}"`;
}

@Injectable()
export class AuditService {
  private readonly actionEvents = new Subject<AuditActionEvent>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly keycloakAdmin: KeycloakAdminService,
  ) {}

  async startAction(input: AuditActionInput): Promise<number> {
    const actor =
      input.actor.nom !== undefined && input.actor.email !== undefined
        ? { nom: input.actor.nom, email: input.actor.email }
        : await this.prisma.utilisateur.findUnique({
            where: { id: input.actor.id },
            select: { nom: true, email: true },
          });

    if (actor === null) {
      throw new InternalServerErrorException(
        `Impossible d'enregistrer l'action : utilisateur ${input.actor.id} introuvable.`,
      );
    }

    const action = await this.prisma.journalAction.create({
      data: {
        utilisateurId: input.actor.id,
        utilisateurNom: actor.nom,
        utilisateurEmail: actor.email,
        methode: input.methode,
        route: input.route,
        cibleId: input.cibleId,
      },
      select: { id: true },
    });
    return action.id;
  }

  async finishAction(
    id: number,
    statutHttp: number,
    resultat: 'SUCCES' | 'ECHEC',
  ): Promise<void> {
    const action = await this.prisma.journalAction.update({
      where: { id },
      data: { statutHttp, resultat, termineLe: new Date() },
      select: {
        id: true,
        utilisateurId: true,
        utilisateurNom: true,
        utilisateurEmail: true,
        methode: true,
        route: true,
        cibleId: true,
        statutHttp: true,
        resultat: true,
        creeLe: true,
        termineLe: true,
      },
    });
    this.actionEvents.next({ ...action, resultat });
  }

  watchActions(): Observable<AuditActionEvent> {
    return this.actionEvents.asObservable();
  }

  async listActions(query: AuditQueryDto) {
    const where = this.buildWhere(query);
    const skip = (query.page - 1) * query.limit;
    const [total, items] = await Promise.all([
      this.prisma.journalAction.count({ where }),
      this.prisma.journalAction.findMany({
        where,
        orderBy: [{ creeLe: 'desc' }, { id: 'desc' }],
        skip,
        take: query.limit,
        select: {
          id: true,
          utilisateurId: true,
          utilisateurNom: true,
          utilisateurEmail: true,
          methode: true,
          route: true,
          cibleId: true,
          statutHttp: true,
          resultat: true,
          creeLe: true,
          termineLe: true,
        },
      }),
    ]);

    return { items, total, page: query.page, limit: query.limit };
  }

  async exportActions(query: AuditQueryDto): Promise<string> {
    const where = this.buildWhere(query);
    const items = await this.prisma.journalAction.findMany({
      where,
      orderBy: [{ creeLe: 'desc' }, { id: 'desc' }],
      take: LIMITE_EXPORT_AUDIT + 1,
      select: {
        id: true,
        utilisateurNom: true,
        utilisateurEmail: true,
        methode: true,
        route: true,
        cibleId: true,
        statutHttp: true,
        resultat: true,
        creeLe: true,
        termineLe: true,
      },
    });
    if (items.length > LIMITE_EXPORT_AUDIT) {
      throw new BadRequestException(
        `L’export est limité à ${LIMITE_EXPORT_AUDIT.toLocaleString('fr-FR')} lignes. Réduisez la période ou ajoutez des filtres.`,
      );
    }

    const lignes = [
      [
        'ID',
        'Date',
        'Utilisateur',
        'Courriel',
        'Méthode',
        'Route',
        'Cible',
        'Statut HTTP',
        'Résultat',
        'Terminé le',
      ],
      ...items.map((action) => [
        action.id,
        action.creeLe,
        action.utilisateurNom,
        action.utilisateurEmail,
        action.methode,
        action.route,
        action.cibleId,
        action.statutHttp,
        action.resultat,
        action.termineLe,
      ]),
    ];
    return `\uFEFF${lignes
      .map((ligne) => ligne.map(celluleCsv).join(';'))
      .join('\r\n')}`;
  }

  private buildWhere(query: AuditQueryDto): Prisma.JournalActionWhereInput {
    if (
      query.dateDebut &&
      query.dateFin &&
      new Date(query.dateDebut) > new Date(query.dateFin)
    ) {
      throw new BadRequestException(
        'La date de début doit être antérieure ou égale à la date de fin.',
      );
    }

    const clauses: Prisma.JournalActionWhereInput[] = [];
    const q = query.q?.trim();
    const acteur = query.acteur?.trim();
    const cible = query.cible?.trim();
    if (q) {
      clauses.push({
        OR: [
          { utilisateurNom: { contains: q, mode: 'insensitive' } },
          { utilisateurEmail: { contains: q, mode: 'insensitive' } },
          { methode: { contains: q, mode: 'insensitive' } },
          { route: { contains: q, mode: 'insensitive' } },
          { cibleId: { contains: q, mode: 'insensitive' } },
        ],
      });
    }
    if (acteur) {
      clauses.push({
        OR: [
          { utilisateurNom: { contains: acteur, mode: 'insensitive' } },
          { utilisateurEmail: { contains: acteur, mode: 'insensitive' } },
        ],
      });
    }
    if (query.methode?.trim()) {
      clauses.push({
        methode: { equals: query.methode.trim(), mode: 'insensitive' },
      });
    }
    if (cible) {
      clauses.push({
        OR: [
          { route: { contains: cible, mode: 'insensitive' } },
          { cibleId: { contains: cible, mode: 'insensitive' } },
        ],
      });
    }
    if (query.dateDebut || query.dateFin) {
      clauses.push({
        creeLe: {
          ...(query.dateDebut
            ? { gte: new Date(query.dateDebut) }
            : {}),
          ...(query.dateFin
            ? { lte: new Date(query.dateFin) }
            : {}),
        },
      });
    }

    return {
      ...(query.resultat ? { resultat: query.resultat } : {}),
      ...(clauses.length > 0 ? { AND: clauses } : {}),
    };
  }

  async listUserSessions() {
    const [users, sessions] = await Promise.all([
      this.prisma.utilisateur.findMany({
        orderBy: { nom: 'asc' },
        select: {
          id: true,
          nom: true,
          email: true,
          oauthSubject: true,
        },
      }),
      this.keycloakAdmin.listSessions(),
    ]);
    const sessionsByUser = new Map<string, typeof sessions>();
    for (const session of sessions) {
      const userSessions = sessionsByUser.get(session.userId) ?? [];
      userSessions.push(session);
      sessionsByUser.set(session.userId, userSessions);
    }

    return users.map((user) => {
      const activeSessions =
        user.oauthSubject === null
          ? []
          : (sessionsByUser.get(user.oauthSubject) ?? []);
      const starts = activeSessions
        .map(({ start }) => start)
        .filter((timestamp): timestamp is number => timestamp !== null);
      const accesses = activeSessions
        .map(({ lastAccess }) => lastAccess)
        .filter((timestamp): timestamp is number => timestamp !== null);

      return {
        id: user.id,
        nom: user.nom,
        email: user.email,
        connecte: activeSessions.length > 0,
        nombreSessions: activeSessions.length,
        connecteDepuis:
          starts.length > 0 ? new Date(Math.min(...starts)) : null,
        derniereActivite:
          accesses.length > 0 ? new Date(Math.max(...accesses)) : null,
      };
    });
  }
}
