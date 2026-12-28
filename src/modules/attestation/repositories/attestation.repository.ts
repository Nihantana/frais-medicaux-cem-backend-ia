import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import type { Attestation } from '../../../generated/prisma/client.js';
import type { DbClient } from '../../../infrastructure/prisma/db-client.type.js';
import {
  StatutAttestation,
  type CreateAttestationRecord,
  type DecisionAttestation,
  type ReadAttestation,
  type UpdatePartialAttestation,
} from '../types/attestation.types.js';
import { HandlePrismaErrors } from '../../../common/decorators/handle-prisma-errors.decorator.js';
import { omitNullish } from '../../../common/utils/omit-nullish.js';

export function formatAttestationReference(
  id: number,
  createdAt: Date,
): string {
  return `${createdAt.getUTCFullYear()} - ${String(id).padStart(3, '0')}`;
}

export function formatAttestationDownloadFilename(
  id: number,
  createdAt: Date,
  idp: string,
): string {
  const safeIdp =
    Array.from(idp, (character) =>
      /[<>:"/\\|?*]/.test(character) ||
      character.charCodeAt(0) < 32 ||
      character.charCodeAt(0) === 127
        ? '_'
        : character,
    )
      .join('')
      .replace(/[. ]+$/g, '') || '_';
  return `ATTESTATION_PEC ${formatAttestationReference(id, createdAt).replace(' - ', '-')} ${safeIdp}.pdf`;
}

@Injectable()
@HandlePrismaErrors({ exclude: ['toReadAttestation'] })
export class AttestationRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: DbClient): DbClient {
    return tx ?? this.prisma;
  }

  private toReadAttestation(attestation: Attestation): ReadAttestation {
    return {
      id: attestation.id,
      reference: attestation.reference,
      attestationPath: attestation.attestationPath,
      dateValidation: attestation.dateValidation,
      naturePrestation: attestation.naturePrestation,
      servicePrestataire: attestation.servicePrestataire,
      statut: StatutAttestation[attestation.statut],
      prestataireID: attestation.prestataireID,
      idpBeneficiaire: attestation.idpBeneficiaire,
      datePEC: attestation.datePEC,
      createdAt: attestation.createdAt,
      creePar: attestation.creePar,
      creeParId: attestation.creeParId,
      decisionPar: attestation.decisionPar,
      decisionParId: attestation.decisionParId,
      dateDecision: attestation.dateDecision,
      attestationStatut: attestation.statut,
    };
  }

  async create(
    attestation: CreateAttestationRecord,
    tx?: DbClient,
  ): Promise<ReadAttestation> {
    const created = await this.client(tx).attestation.create({
      data: {
        reference: `AT-${randomUUID()}`,
        attestationPath: attestation.attestationPath,
        naturePrestation: attestation.naturePrestation,
        servicePrestataire: attestation.servicePrestataire ?? null,
        prestataireID: attestation.providerID,
        idpBeneficiaire: attestation.idpBeneficiaire,
        datePEC: attestation.datePEC,
        creePar: attestation.creePar,
        creeParId: attestation.creeParId,
      },
    });
    const updated = await this.client(tx).attestation.update({
      where: { id: created.id },
      data: {
        reference: formatAttestationReference(created.id, created.createdAt),
      },
    });
    return this.toReadAttestation(updated);
  }

  async findById(id: number, tx?: DbClient): Promise<ReadAttestation> {
    const attestation = await this.client(tx).attestation.findFirstOrThrow({
      where: { id },
    });
    return this.toReadAttestation(attestation);
  }

  async updateById(
    id: number,
    attestation: UpdatePartialAttestation,
    tx?: DbClient,
  ): Promise<ReadAttestation> {
    const updated = await this.client(tx).attestation.update({
      where: { id },
      data: omitNullish({
        reference: attestation.reference,
        attestationPath: attestation.attestationPath,
        naturePrestation: attestation.naturePrestation,
        servicePrestataire: attestation.servicePrestataire,
        prestataireID: attestation.prestataireID,
        idpBeneficiary: attestation.idpBenificiaire,
        datePEC: attestation.datePEC,
      }),
    });
    return this.toReadAttestation(updated);
  }

  async updateStatus(
    id: number,
    decision: DecisionAttestation,
    decisionParId: number,
    decisionPar: string,
    tx?: DbClient,
  ): Promise<ReadAttestation> {
    const dateDecision = new Date();
    const updated = await this.client(tx).attestation.update({
      where: { id },
      data: {
        statut: decision,
        dateValidation:
          decision === StatutAttestation.VALIDEE ? dateDecision : null,
        dateDecision,
        decisionPar,
        decisionParId,
      },
    });
    return this.toReadAttestation(updated);
  }

  async delete(id: number, tx?: DbClient): Promise<string | null> {
    const pathAttestation = await this.client(tx).attestation.findFirstOrThrow({
      where: {
        id,
      },
    });
    await this.client(tx).attestation.delete({ where: { id } });
    return pathAttestation.attestationPath;
  }

  async findAll(tx?: DbClient): Promise<ReadAttestation[]> {
    const attestations = await this.client(tx).attestation.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return attestations.map((a) => this.toReadAttestation(a));
  }

  async findByBeneficiaryIdp(
    beneficiaryIdp: string,
    tx?: DbClient,
  ): Promise<ReadAttestation[]> {
    const attestations = await this.client(tx).attestation.findMany({
      where: { idpBeneficiaire: beneficiaryIdp },
    });
    return attestations.map((attestation) =>
      this.toReadAttestation(attestation),
    );
  }
}
