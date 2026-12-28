import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import { ConjointRepository } from '../repositories/conjoint.repository.js';
import { PersonneRepository } from '../../personne/repositories/personne.repository.js';
import { BeneficiaryRepository } from '../../beneficiary/repositories/beneficiary.repository.js';
import type { CreateConjoint } from '../types/conjoint.types.js';
import type { CreateBeneficiary } from '../../beneficiary/types/beneficiary.types.js';

@Injectable()
export class SaveConjointUseCase {
  constructor(
    private readonly prisma: PrismaService,
    private readonly personneRepository: PersonneRepository,
    private readonly conjointRepository: ConjointRepository,
    private readonly beneficiaryRepository: BeneficiaryRepository,
  ) {}

  async execute(input: CreateConjoint): Promise<number> {
    const { personne, agentMatricule, carteSocialePath } = input;

    return this.prisma.$transaction(async (tx) => {
      const createdPersonne = await this.personneRepository.create(
        personne,
        tx,
      );
      const lastSpouse = await tx.familleAgent.findFirst({
        where: { agentMatricule, rangConjoint: { not: null } },
        orderBy: { rangConjoint: 'desc' },
        select: { rangConjoint: true },
      });
      const rangConjoint = (lastSpouse?.rangConjoint ?? 0) + 1;
      const conjoint = await this.conjointRepository.create(
        {
          id: createdPersonne.id,
          agentMatricule,
          carteSocialePath,
          rangConjoint,
        },
        tx,
      );
      const beneficiary: CreateBeneficiary = {
        id: createdPersonne.id,
        codeFamille: 'CONJOINT',
        numConjoint: rangConjoint,
        agentMatricule: conjoint.familleAgent.agentMatricule,
      };
      await this.beneficiaryRepository.create(beneficiary, tx);

      return createdPersonne.id;
    });
  }
}
