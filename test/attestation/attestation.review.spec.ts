import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ReviewAttestationUseCase } from '../../src/modules/attestation/use-cases/attestation.review.js';

function setup(creeParId: number | null) {
  const attestationRepository = {
    findById: vi.fn().mockResolvedValue({ creeParId }),
    updateStatus: vi.fn().mockResolvedValue(undefined),
  };
  return {
    attestationRepository,
    useCase: new ReviewAttestationUseCase(attestationRepository as never),
  };
}

describe('ReviewAttestationUseCase.approve', () => {
  it('prevents the initiator from approving their own request', async () => {
    const { attestationRepository, useCase } = setup(17);

    await expect(useCase.approve(42, 17, 'Initiateur')).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    expect(attestationRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('allows another user to approve the request', async () => {
    const { attestationRepository, useCase } = setup(17);

    await useCase.approve(42, 21, 'Validateur');

    expect(attestationRepository.updateStatus).toHaveBeenCalledWith(
      42,
      'VALIDEE',
      21,
      'Validateur',
    );
  });

  it('allows approval of older requests without an initiator ID', async () => {
    const { attestationRepository, useCase } = setup(null);

    await useCase.approve(42, 21, 'Validateur');

    expect(attestationRepository.updateStatus).toHaveBeenCalledWith(
      42,
      'VALIDEE',
      21,
      'Validateur',
    );
  });
});
