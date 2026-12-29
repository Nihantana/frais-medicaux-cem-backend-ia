import { ForbiddenException, Injectable } from '@nestjs/common';
import { AttestationRepository } from '../repositories/attestation.repository.js';

@Injectable()
export class ReviewAttestationUseCase {
  constructor(private readonly attestationRepository: AttestationRepository) {}

  async approve(
    attestationId: number,
    decisionParId: number,
    decisionPar: string,
  ) {
    const attestation =
      await this.attestationRepository.findById(attestationId);
    if (attestation.creeParId === decisionParId) {
      throw new ForbiddenException(
        'Vous ne pouvez pas valider une prise en charge que vous avez initiée.',
      );
    }

    await this.attestationRepository.updateStatus(
      attestationId,
      'VALIDEE',
      decisionParId,
      decisionPar,
    );
  }

  async reject(
    attestationId: number,
    decisionParId: number,
    decisionPar: string,
  ) {
    const attestation =
      await this.attestationRepository.findById(attestationId);
    if (attestation.creeParId === decisionParId) {
      throw new ForbiddenException(
        'Vous ne pouvez pas rejeter une prise en charge que vous avez initiée.',
      );
    }
    await this.attestationRepository.updateStatus(
      attestationId,
      'REFUSEE',
      decisionParId,
      decisionPar,
    );
  }
}
