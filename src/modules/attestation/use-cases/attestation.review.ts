import { Injectable } from '@nestjs/common';
import { AttestationRepository } from '../repositories/attestation.repository.js';

@Injectable()
export class ReviewAttestationUseCase {
  constructor(private readonly attestationRepository: AttestationRepository) {}

  async approve(
    attestationId: number,
    decisionParId: number,
    decisionPar: string,
  ) {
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
    await this.attestationRepository.updateStatus(
      attestationId,
      'REFUSEE',
      decisionParId,
      decisionPar,
    );
  }
}
