import { describe, expect, it, vi } from 'vitest';
import {
  AttestationRepository,
  formatAttestationDownloadFilename,
  formatAttestationReference,
} from '../../src/modules/attestation/repositories/attestation.repository.js';

describe('formatAttestationReference', () => {
  it('uses the creation year and a zero-padded database identifier', () => {
    expect(
      formatAttestationReference(42, new Date('2026-03-15T10:00:00.000Z')),
    ).toBe('2026 - 042');
  });

  it('does not truncate identifiers longer than three digits', () => {
    expect(
      formatAttestationReference(1234, new Date('2026-03-15T10:00:00.000Z')),
    ).toBe('2026 - 1234');
  });
});

describe('formatAttestationDownloadFilename', () => {
  it('uses the attestation year and identifier in the downloaded PDF name', () => {
    expect(
      formatAttestationDownloadFilename(
        42,
        new Date('2026-03-15T10:00:00.000Z'),
        'IDP-12345',
      ),
    ).toBe('ATTESTATION_PEC 2026-042 IDP-12345.pdf');
  });

  it('replaces characters that are invalid in Windows filenames', () => {
    expect(
      formatAttestationDownloadFilename(
        42,
        new Date('2026-03-15T10:00:00.000Z'),
        'IDP/42:AB',
      ),
    ).toBe('ATTESTATION_PEC 2026-042 IDP_42_AB.pdf');
  });
});

describe('AttestationRepository.create', () => {
  it('persists and returns the short human-readable reference', async () => {
    const createdAt = new Date('2026-03-15T10:00:00.000Z');
    const create = vi.fn().mockResolvedValue({
      id: 42,
      reference: 'temporary',
      attestationPath: null,
      dateValidation: null,
      dateDecision: null,
      naturePrestation: 'Consultation',
      servicePrestataire: null,
      statut: 'EN_ATTENTE',
      prestataireID: 8,
      idpBeneficiaire: 'IDP-1',
      datePEC: createdAt,
      creePar: 'Responsable',
      creeParId: 7,
      decisionPar: null,
      decisionParId: null,
      createdAt,
      updatedAt: createdAt,
    });
    const update = vi.fn().mockImplementation(({ data }) =>
      Promise.resolve({
        id: 42,
        reference: data.reference,
        attestationPath: null,
        dateValidation: null,
        dateDecision: null,
        naturePrestation: 'Consultation',
        servicePrestataire: null,
        statut: 'EN_ATTENTE',
        prestataireID: 8,
        idpBeneficiaire: 'IDP-1',
        datePEC: createdAt,
        creePar: 'Responsable',
        creeParId: 7,
        decisionPar: null,
        decisionParId: null,
        createdAt,
        updatedAt: createdAt,
      }),
    );
    const repository = new AttestationRepository({
      attestation: { create, update },
    } as never);

    const result = await repository.create({
      attestationPath: null,
      naturePrestation: 'Consultation',
      providerID: 8,
      idpBeneficiaire: 'IDP-1',
      datePEC: createdAt,
      creePar: 'Responsable',
      creeParId: 7,
    });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reference: expect.stringMatching(/^AT-/),
          creePar: 'Responsable',
          creeParId: 7,
        }),
      }),
    );
    expect(update).toHaveBeenCalledWith({
      where: { id: 42 },
      data: { reference: '2026 - 042' },
    });
    expect(result.reference).toBe('2026 - 042');
    expect(result.creePar).toBe('Responsable');
    expect(result.creeParId).toBe(7);
  });
});

describe('AttestationRepository.updateStatus', () => {
  it('stores the latest decision, date, and deciding user', async () => {
    const decidedAt = new Date('2026-12-28T00:00:00.000Z');
    vi.useFakeTimers();
    vi.setSystemTime(decidedAt);
    const update = vi.fn().mockResolvedValue({
      id: 42,
      reference: '2026 - 042',
      attestationPath: null,
      dateValidation: decidedAt,
      dateDecision: decidedAt,
      naturePrestation: 'Consultation',
      servicePrestataire: null,
      statut: 'VALIDEE',
      prestataireID: 8,
      idpBeneficiaire: 'IDP-1',
      datePEC: decidedAt,
      createdAt: decidedAt,
      creePar: 'Responsable',
      creeParId: 7,
      decisionPar: 'Validateur',
      decisionParId: 9,
      updatedAt: decidedAt,
    });
    const repository = new AttestationRepository({
      attestation: { update },
    } as never);

    try {
      const result = await repository.updateStatus(
        42,
        'VALIDEE',
        9,
        'Validateur',
      );

      expect(update).toHaveBeenCalledWith({
        where: { id: 42 },
        data: {
          statut: 'VALIDEE',
          dateValidation: decidedAt,
          dateDecision: decidedAt,
          decisionPar: 'Validateur',
          decisionParId: 9,
        },
      });
      expect(result.decisionPar).toBe('Validateur');
      expect(result.decisionParId).toBe(9);
      expect(result.dateDecision).toEqual(decidedAt);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the validation date when a rejection becomes the latest decision', async () => {
    const decisionParId = 11;
    const decisionPar = 'Autre validateur';
    const update = vi.fn().mockImplementation(({ data }) =>
      Promise.resolve({
        id: 42,
        reference: '2026 - 042',
        attestationPath: null,
        dateValidation: data.dateValidation,
        dateDecision: data.dateDecision,
        naturePrestation: 'Consultation',
        servicePrestataire: null,
        statut: data.statut,
        prestataireID: 8,
        idpBeneficiaire: 'IDP-1',
        datePEC: new Date('2026-03-15T10:00:00.000Z'),
        createdAt: new Date('2026-03-15T10:00:00.000Z'),
        creePar: 'Responsable',
        creeParId: 7,
        decisionPar: data.decisionPar,
        decisionParId: data.decisionParId,
        updatedAt: new Date('2026-03-15T10:00:00.000Z'),
      }),
    );
    const repository = new AttestationRepository({
      attestation: { update },
    } as never);

    const result = await repository.updateStatus(
      42,
      'REFUSEE',
      decisionParId,
      decisionPar,
    );

    expect(update).toHaveBeenCalledWith({
      where: { id: 42 },
      data: expect.objectContaining({
        statut: 'REFUSEE',
        dateValidation: null,
        dateDecision: expect.any(Date),
        decisionPar,
        decisionParId,
      }),
    });
    expect(result.statut).toBe('REFUSEE');
    expect(result.dateValidation).toBeNull();
    expect(result.decisionPar).toBe(decisionPar);
  });
});
