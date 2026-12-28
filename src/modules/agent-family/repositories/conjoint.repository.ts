import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { DbClient } from '../../../infrastructure/prisma/db-client.type.js';
import { Sexe } from '../../personne/personne.types.js';
import type {
  ReadConjoint,
  CreateConjointRecord,
} from '../types/conjoint.types.js';
import { HandlePrismaErrors } from '../../../common/decorators/handle-prisma-errors.decorator.js';
import { SuppressionStatut } from '../../../generated/prisma/enums.js';

type ConjointWithFamilyPerson = Prisma.ConjointGetPayload<{
  include: { familleAgent: { include: { personne: true } } };
}>;

type CreatedConjointWithFamily = Prisma.ConjointGetPayload<{
  include: { familleAgent: true };
}>;

@Injectable()
@HandlePrismaErrors()
export class ConjointRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: DbClient): DbClient {
    return tx ?? this.prisma;
  }

  private toReadConjoint(conjoint: ConjointWithFamilyPerson): ReadConjoint {
    const { familleAgent } = conjoint;
    const { personne } = familleAgent;
    return {
      id: conjoint.id,
      nom: personne.nom,
      prenom: personne.prenom,
      dateNaissance: personne.dateNaissance,
      sexe: Sexe[personne.sexe],
      numConjoint: familleAgent.rangConjoint!,
      agentMatricule: familleAgent.agentMatricule,
      carteSocialePath: familleAgent.carteSocialePath,
    };
  }

  async findDeletionRequests(tx?: DbClient): Promise<ReadConjoint[]> {
    const conjoints = await this.client(tx).conjoint.findMany({
      where: { suppressionStatut: SuppressionStatut.EN_ATTENTE },
      include: { familleAgent: { include: { personne: true } } },
      orderBy: { numConjoint: 'asc' },
    });
    return conjoints.map((conjoint) => this.toReadConjoint(conjoint));
  }

  async create(
    conjoint: CreateConjointRecord,
    tx?: DbClient,
  ): Promise<CreatedConjointWithFamily> {
    const { id, agentMatricule, carteSocialePath, rangConjoint } = conjoint;

    return this.client(tx).conjoint.create({
      data: {
        familleAgent: {
          create: {
            id,
            agentMatricule,
            rangConjoint,
            carteSocialePath,
          },
        },
      },
      include: { familleAgent: true },
    });
  }

  async updateCarteSociale(
    id: number,
    newCardPath: string,
    tx?: DbClient,
  ): Promise<void> {
    await this.client(tx).conjoint.update({
      where: { id },
      data: {
        familleAgent: {
          update: { carteSocialePath: newCardPath },
        },
      },
    });
  }

  async findById(id: number, tx?: DbClient): Promise<ReadConjoint> {
    const conjoint = await this.client(tx).conjoint.findFirstOrThrow({
      where: { id },
      include: { familleAgent: { include: { personne: true } } },
    });
    return this.toReadConjoint(conjoint);
  }
}
