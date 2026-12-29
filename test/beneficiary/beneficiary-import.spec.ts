import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import XLSX from 'xlsx';
import { STORAGE_SETTINGS } from '../../src/common/settings/storage.settings.js';
import { FileStorageService } from '../../src/infrastructure/storage/file-storage.service.js';
import { BeneficiaryImportUseCase } from '../../src/modules/beneficiary/use-cases/beneficiary-import.js';

const headers = [
  'IDP',
  'Nom Bénéficiaire',
  'Prénom Bénéficiaire',
  'Code_Fam',
  'Né(e) le',
  'Sexe',
  'Obs IDP',
  'Age',
  'IM',
  'NOM et PRENOM AGENT',
  'Fonction',
  'Direction',
  'SERVICE / Agence',
  'Nom sur la photo',
];

function workbookBuffer(...rows: unknown[][]): Buffer {
  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Base IDP');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

function workbookBufferWithExtraSheet(...rows: unknown[][]): Buffer {
  const workbook = XLSX.utils.book_new();
  const dataSheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  const extraSheet = XLSX.utils.aoa_to_sheet([['Notes']]);
  XLSX.utils.book_append_sheet(workbook, extraSheet, 'Instructions');
  XLSX.utils.book_append_sheet(workbook, dataSheet, 'Base IDP');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

function setup(options?: {
  agentRows?: unknown[];
  beneficiaryRows?: unknown[];
  familyRows?: unknown[];
  professionalPhotos?: Record<string, string[]>;
  socialPhotos?: Record<string, string[]>;
}) {
  const transaction = {
    agent: {
      findMany: vi.fn().mockResolvedValue(
        options?.agentRows ?? [
          {
            id: 114,
            matricule: 114,
            carteProfessionnellePath: null,
            personne: {
              nom: 'RANDRIANANTOANDRO',
              prenom: 'Lalatiana Samoelina',
            },
          },
        ],
      ),
      update: vi.fn().mockResolvedValue(undefined),
    },
    beneficiaire: {
      findMany: vi.fn().mockResolvedValue(options?.beneficiaryRows ?? []),
      create: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue(undefined),
    },
    personne: {
      create: vi.fn().mockResolvedValue({ id: 900 }),
    },
    conjoint: {
      create: vi.fn().mockResolvedValue(undefined),
    },
    enfant: {
      create: vi.fn().mockResolvedValue(undefined),
    },
    familleAgent: {
      findMany: vi.fn().mockResolvedValue(options?.familyRows ?? []),
      update: vi.fn().mockResolvedValue(undefined),
    },
  };
  const prisma = {
    ...transaction,
    $transaction: vi.fn(
      async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
    ),
  };
  const fileStorage = {
    findImagesByNames: vi.fn(
      async (
        names: string[],
        category: 'carteSociale' | 'carteProfessionnelle',
      ) => {
        const source =
          category === 'carteProfessionnelle'
            ? options?.professionalPhotos
            : options?.socialPhotos;
        return new Map(
          names.map((name) => [name, source?.[name] ?? []] as const),
        );
      },
    ),
  };

  return {
    transaction,
    importer: new BeneficiaryImportUseCase(
      prisma as never,
      fileStorage as never,
    ),
    fileStorage,
  };
}

const spouseRow = [
  '114CJT01',
  'RASOAMIHAJA',
  'Perle',
  'Conjoint',
  '05/06/1968',
  'Féminin',
  '',
  58,
  114,
  'RANDRIANANTOANDRO Lalatiana Samoelina',
  '',
  'RETRAITE',
  '',
  '114CJT01_RASOAMIHAJA  Perle',
];

describe('BeneficiaryImportUseCase', () => {
  it('builds the agreed filename when the photo name cell is empty', async () => {
    const { importer, fileStorage } = setup();
    const row = [...spouseRow];
    row[13] = '';

    const preview = await importer.preview(
      workbookBuffer(row),
      'base-idp.xlsx',
    );

    expect(preview.lignes[0]).toMatchObject({
      nomSurLaPhoto: '114CJT01_RASOAMIHAJA Perle',
      photo: 'ABSENTE',
    });
    expect(fileStorage.findImagesByNames).toHaveBeenCalledWith(
      ['114CJT01_RASOAMIHAJA Perle'],
      'carteSociale',
    );
  });

  it('uses the Base IDP sheet and ignores other workbook tabs', async () => {
    const { importer } = setup();
    const preview = await importer.preview(
      workbookBufferWithExtraSheet(spouseRow),
      'base-idp.xlsx',
    );

    expect(preview.resume).toMatchObject({
      total: 1,
      aImporter: 1,
      bloques: 0,
    });
    expect(preview.lignes[0]?.idp).toBe('114CJT01');
  });

  it('accepts and preserves beneficiary surnames longer than 25 characters', async () => {
    const { importer } = setup();
    const row = [...spouseRow];
    row[1] = 'ANDRIAMIHARIJAONA SANTANIAINA';

    const preview = await importer.preview(
      workbookBuffer(row),
      'base-idp.xlsx',
    );

    expect(preview.lignes[0]).toMatchObject({
      nom: 'ANDRIAMIHARIJAONA SANTANIAINA',
      statut: 'A_IMPORTER',
      erreurs: [],
    });
  });

  describe('FileStorageService.findImagesByNames', () => {
    it('matches convention-named PNG files despite repeated spaces', async () => {
      const category = 'carteSociale';
      const directory = join(
        STORAGE_SETTINGS.root,
        STORAGE_SETTINGS.imagesDir,
        STORAGE_SETTINGS.imageSubDirs[category],
      );
      const fileStem = `114CJT01_TEST_${randomUUID()}  Perle`;
      const lookupName = fileStem.replace(/\s+/g, ' ');
      const fullPath = join(directory, `${fileStem}.png`);
      const expectedPath = relative(STORAGE_SETTINGS.root, fullPath)
        .split(sep)
        .join('/');

      await mkdir(directory, { recursive: true });
      await writeFile(fullPath, Buffer.from('test image'));

      try {
        const matches = await new FileStorageService().findImagesByNames(
          [lookupName],
          category,
        );

        expect(matches.get(lookupName)).toEqual([expectedPath]);
      } finally {
        await unlink(fullPath);
      }
    });
  });

  it('imports a beneficiary with a blank first name without inventing one', async () => {
    const { importer, transaction } = setup();
    const row = [...spouseRow];
    row[2] = '';
    const buffer = workbookBuffer(row);
    const preview = await importer.preview(buffer, 'base-idp.xlsx');

    expect(preview.lignes[0]).toMatchObject({
      prenom: '',
      statut: 'A_IMPORTER',
      erreurs: [],
    });

    await importer.apply(buffer, 'base-idp.xlsx', preview.sha256);
    expect(transaction.personne.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ prenom: '' }),
      }),
    );
  });

  it('creates a spouse with the supplied IDP and allows a missing photo', async () => {
    const { importer, transaction } = setup();
    const buffer = workbookBuffer(spouseRow);
    const preview = await importer.preview(buffer, 'base-idp.xlsx');

    expect(preview.resume).toMatchObject({
      aImporter: 1,
      dejaPresents: 0,
      bloques: 0,
      photosTrouvees: 0,
    });
    expect(preview.lignes[0]).toMatchObject({
      idp: '114CJT01',
      codeFamille: 'Conjoint',
      photo: 'ABSENTE',
      statut: 'A_IMPORTER',
      erreurs: [],
    });

    const result = await importer.apply(
      buffer,
      'base-idp.xlsx',
      preview.sha256,
    );

    expect(result).toMatchObject({ crees: 1, dejaPresents: 0 });
    expect(transaction.personne.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          nom: 'RASOAMIHAJA',
          prenom: 'Perle',
          dateNaissance: new Date('1968-06-05T00:00:00.000Z'),
        }),
      }),
    );
    expect(transaction.conjoint.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          familleAgent: {
            create: expect.objectContaining({
              id: 900,
              agentMatricule: 114,
              rangConjoint: 1,
              rangEnfant: null,
              carteSocialePath: null,
            }),
          },
        },
      }),
    );
    expect(transaction.beneficiaire.create).toHaveBeenCalledWith({
      data: {
        id: 900,
        idp: '114CJT01',
        observationIDP: null,
      },
    });
  });

  it('links an imported IDP to an existing matching family member by rank', async () => {
    const existingSpouseId = 777;
    const { importer, transaction } = setup({
      familyRows: [
        {
          id: existingSpouseId,
          agentMatricule: 114,
          rangConjoint: 1,
          rangEnfant: null,
          carteSocialePath: null,
          conjoint: { id: existingSpouseId },
          enfant: null,
          personne: {
            nom: 'RASOAMIHAJA',
            prenom: 'Perle',
            dateNaissance: new Date('1968-06-05T00:00:00.000Z'),
            sexe: 'FEMININ',
            beneficiaire: null,
          },
        },
      ],
    });
    const buffer = workbookBuffer(spouseRow);
    const preview = await importer.preview(buffer, 'base-idp.xlsx');

    expect(preview.lignes[0]).toMatchObject({
      statut: 'A_IMPORTER',
      erreurs: [],
    });
    await importer.apply(buffer, 'base-idp.xlsx', preview.sha256);

    expect(transaction.beneficiaire.create).toHaveBeenCalledWith({
      data: {
        id: existingSpouseId,
        idp: '114CJT01',
        observationIDP: null,
      },
    });
    expect(transaction.personne.create).not.toHaveBeenCalled();
    expect(transaction.conjoint.create).not.toHaveBeenCalled();
  });

  it('blocks an occupied family rank when the identity does not match', async () => {
    const { importer, transaction } = setup({
      familyRows: [
        {
          id: 777,
          agentMatricule: 114,
          rangConjoint: 1,
          rangEnfant: null,
          carteSocialePath: null,
          conjoint: { id: 777 },
          enfant: null,
          personne: {
            nom: 'AUTRE',
            prenom: 'Personne',
            dateNaissance: new Date('1968-06-05T00:00:00.000Z'),
            sexe: 'FEMININ',
            beneficiaire: null,
          },
        },
      ],
    });
    const buffer = workbookBuffer(spouseRow);
    const preview = await importer.preview(buffer, 'base-idp.xlsx');

    expect(preview.lignes[0]).toMatchObject({
      statut: 'BLOQUE',
      erreurs: [
        'Le rang 1 de l’agent 114 correspond à une personne dont l’identité diffère de la ligne importée.',
      ],
    });
    await expect(
      importer.apply(buffer, 'base-idp.xlsx', preview.sha256),
    ).rejects.toThrow(
      'Les données ou référentiels ont changé depuis la prévisualisation. Relancez l’analyse.',
    );
    expect(transaction.conjoint.create).not.toHaveBeenCalled();
  });

  it('creates a child with the source IDP and allows an empty birth date', async () => {
    const { importer, transaction } = setup({
      agentRows: [
        {
          id: 113,
          matricule: 113,
          carteProfessionnellePath: null,
          personne: { nom: 'RAKOTOMIHAMINA', prenom: 'Parson' },
        },
      ],
    });
    const row = [
      '113EFT02',
      'RABIAZA',
      'Manohisoa Parson',
      'Enfant',
      '—',
      'Masculin',
      '',
      17,
      113,
      'RAKOTOMIHAMINA MANJAKATSIHOARANA Parson',
      '',
      'Direction des Moyens Généraux',
      '',
      '',
    ];
    const buffer = workbookBuffer(row);
    const preview = await importer.preview(buffer, 'base-idp.xlsx');

    expect(preview.lignes[0]).toMatchObject({
      idp: '113EFT02',
      codeFamille: 'Enfant',
      dateNaissance: '',
      statut: 'A_IMPORTER',
      erreurs: [],
    });

    await importer.apply(buffer, 'base-idp.xlsx', preview.sha256);
    expect(transaction.personne.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          dateNaissance: null,
          nom: 'RABIAZA',
          prenom: 'Manohisoa Parson',
        }),
      }),
    );
    expect(transaction.enfant.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          familleAgent: {
            create: expect.objectContaining({
              id: 900,
              agentMatricule: 113,
              rangConjoint: null,
              rangEnfant: 2,
              carteSocialePath: null,
            }),
          },
        },
      }),
    );
    expect(transaction.beneficiaire.create).toHaveBeenCalledWith({
      data: { id: 900, idp: '113EFT02', observationIDP: null },
    });
  });

  it('reconciles an existing agent row and associates its professional-card photo', async () => {
    const photoName = '114AGT01_RANDRIANANTOANDRO Lalatiana Samoelina';
    const existingAgent = {
      id: 114,
      matricule: 114,
      carteProfessionnellePath: null,
      personne: {
        nom: 'RANDRIANANTOANDRO',
        prenom: 'Lalatiana Samoelina',
      },
    };
    const existingBeneficiary = {
      id: 114,
      idp: '114AGT01',
      observationIDP: null,
      personne: {
        agent: { matricule: 114 },
        familleAgent: null,
      },
    };
    const { importer, transaction } = setup({
      agentRows: [existingAgent],
      beneficiaryRows: [existingBeneficiary],
      professionalPhotos: {
        [photoName]: ['images/cartes-professionnelles/agent.jpg'],
      },
    });
    const row = [
      '114AGT01',
      'RANDRIANANTOANDRO',
      'Lalatiana Samoelina',
      'Agent',
      '02/03/1966',
      'Masculin',
      'Observation importée',
      60,
      114,
      'RANDRIANANTOANDRO Lalatiana Samoelina',
      '',
      'RETRAITE',
      '',
      photoName,
    ];
    const buffer = workbookBuffer(row);
    const preview = await importer.preview(buffer, 'base-idp.xlsx');

    expect(preview.lignes[0]).toMatchObject({
      photo: 'TROUVEE',
      statut: 'DEJA_PRESENT',
      erreurs: [],
    });
    expect(preview.resume.photosAAssocier).toBe(1);

    const result = await importer.apply(
      buffer,
      'base-idp.xlsx',
      preview.sha256,
    );

    expect(result).toMatchObject({
      crees: 0,
      dejaPresents: 1,
      photosAssociees: 1,
      observationsMisesAJour: 1,
    });
    expect(transaction.agent.update).toHaveBeenCalledWith({
      where: { matricule: 114 },
      data: {
        carteProfessionnellePath: 'images/cartes-professionnelles/agent.jpg',
      },
    });
    expect(transaction.beneficiaire.create).not.toHaveBeenCalled();
    expect(transaction.beneficiaire.update).toHaveBeenCalledWith({
      where: { idp: '114AGT01' },
      data: { observationIDP: 'Observation importée' },
    });
  });

  it('blocks an IDP whose matricule does not match the row IM', async () => {
    const { importer } = setup();
    const row = [...spouseRow];
    row[0] = '115CJT01';
    const preview = await importer.preview(
      workbookBuffer(row),
      'base-idp.xlsx',
    );

    expect(preview.lignes[0]?.statut).toBe('BLOQUE');
    expect(preview.lignes[0]?.erreurs).toContain(
      'IM ne correspond pas au matricule intégré dans l’IDP.',
    );
  });
});
