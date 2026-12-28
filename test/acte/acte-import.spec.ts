import { describe, expect, it, vi } from 'vitest';
import XLSX from 'xlsx';
import { ActeImportUseCase } from '../../src/modules/acte/use-cases/acte-import.js';

const headers = [
  'Code',
  'Acte / Prestation',
  'Exemples / libellés sur facture',
  'Plafond par ACTE en MGA',
  'Plafond par AN en MGA',
];

function workbookBuffer(rows: unknown[][]): Buffer {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet(rows),
    'Acte et Prestation',
  );
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      ['Catégorie'],
      ['01 — Analyses biologiques'],
      ['02 — Prestations spécifiques'],
    ]),
    'Catégorie',
  );
  return XLSX.write(workbook, {
    type: 'buffer',
    bookType: 'xlsx',
  }) as Buffer;
}

function normalizedWorkbookBuffer(
  rows: unknown[][],
  sheetName = 'Acte et Prestation',
): Buffer {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet(rows),
    sheetName,
  );
  return XLSX.write(workbook, {
    type: 'buffer',
    bookType: 'xlsx',
  }) as Buffer;
}

function setup() {
  let nextCategoryId = 1;
  let nextActId = 1;
  const transaction = {
    categorieActe: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(async ({ data }: { data: { nomCategorie: string } }) => ({
        id: nextCategoryId++,
        nomCategorie: data.nomCategorie,
      })),
    },
    acte: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(async () => ({ id: nextActId++ })),
    },
  };
  const prisma = {
    ...transaction,
    $transaction: vi.fn(
      async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
    ),
  };
  const createPlafond = { execute: vi.fn().mockResolvedValue(undefined) };
  return {
    transaction,
    createPlafond,
    importer: new ActeImportUseCase(prisma as never, createPlafond as never),
  };
}

const rows = [
  ['01 — Analyses biologiques'],
  headers,
  ['LAB-01', 'Analyse sanguine', 'Bilan sanguin', 35000, 1000000],
  ['LAB-02', 'Analyse urinaire', 'Analyse urine', 25000, 1000000],
  ['02 — Prestations spécifiques'],
  headers,
  ['PHA-02', 'Produit exclu', 'Produit non remboursé', 'Exclu', ''],
  ['IMG-07', 'Endoscopie', 'Endoscopie', 'DG', 'DG'],
  ['DEN-02', 'Détartrage', 'Détartrage dentaire', '', '2 seances'],
];

describe('ActeImportUseCase', () => {
  it('maps workbook sections, shared category ceilings, regimes and sessions', async () => {
    const { importer } = setup();
    const preview = await importer.preview(workbookBuffer(rows), 'actes.xlsx');

    expect(preview.resume).toMatchObject({
      total: 5,
      aImporter: 5,
      dejaPresents: 0,
      bloques: 0,
      categoriesACreer: 2,
      plafondsACreer: 4,
    });
    expect(preview.categories.map(({ nom }) => nom)).toEqual([
      'Analyses biologiques',
      'Prestations spécifiques',
    ]);
    expect(preview.lignes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'LAB-01',
          porteeAnnuelle: 'Catégorie (partagé)',
          plafondParAn: '1000000 MGA',
        }),
        expect.objectContaining({
          code: 'PHA-02',
          regime: 'EXCLU',
          statut: 'A_IMPORTER',
        }),
        expect.objectContaining({
          code: 'IMG-07',
          regime: 'SUR_DECISION_DG',
          statut: 'A_IMPORTER',
        }),
        expect.objectContaining({
          code: 'DEN-02',
          plafondParAn: '2 séance(s)',
          porteeAnnuelle: 'Acte',
        }),
      ]),
    );
  });

  it('applies categories, acts and ceilings in one transaction', async () => {
    const { importer, transaction, createPlafond } = setup();
    const buffer = workbookBuffer(rows);
    const preview = await importer.preview(buffer, 'actes.xlsx');

    const result = await importer.apply(
      buffer,
      'actes.xlsx',
      preview.sha256,
      preview.dateEffet,
    );

    expect(transaction.categorieActe.create).toHaveBeenCalledTimes(2);
    expect(transaction.acte.create).toHaveBeenCalledTimes(5);
    expect(createPlafond.execute).toHaveBeenCalledTimes(4);
    expect(result).toMatchObject({
      categoriesCreees: 2,
      actesCrees: 5,
      plafondsCrees: 4,
      dejaPresents: 0,
    });
  });

  it('blocks a decision marker combined with a numeric ceiling', async () => {
    const { importer } = setup();
    const invalidRows = [
      ['02 — Prestations spécifiques'],
      headers,
      ['IMG-08', 'Acte ambigu', 'Acte', 'DG', 50000],
    ];

    const preview = await importer.preview(
      workbookBuffer(invalidRows),
      'actes.xlsx',
    );

    expect(preview.resume.bloques).toBe(1);
    expect(preview.lignes[0]?.erreurs).toContain(
      'Les marqueurs de régime ne peuvent pas être combinés à des plafonds ou à un autre régime.',
    );
  });

  it('accepts the generated header with inline categories and annual sessions', async () => {
    const { importer } = setup();
    const normalizedRows = [
      [
        'Catégorie',
        'Code acte',
        'Acte / prestation',
        'Exemples / libellés sur facture',
        'Régime',
        'Plafond par acte (MGA)',
        'Plafond annuel (MGA)',
        'Nombre maximal par an',
        'Unité du nombre maximal',
      ],
      [
        'Analyses biologiques',
        'LAB-01',
        'Analyse sanguine',
        'Bilan sanguin',
        'NORMAL',
        '',
        '',
        12,
        'Séances',
      ],
      [
        'Optique',
        'OPH-01',
        'Consultation optique',
        'Examen optique',
        'NORMAL',
        '',
        500000,
        '',
        '',
      ],
    ];

    const preview = await importer.preview(
      normalizedWorkbookBuffer(normalizedRows, 'Référentiel actes'),
      'actes-normalises.xlsx',
    );

    expect(preview.resume).toMatchObject({
      total: 2,
      aImporter: 2,
      bloques: 0,
      categoriesACreer: 2,
    });
    expect(preview.lignes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'LAB-01',
          plafondParAn: '12 séance(s)',
          statut: 'A_IMPORTER',
        }),
        expect.objectContaining({
          code: 'OPH-01',
          plafondParAn: '500000 MGA',
          statut: 'A_IMPORTER',
        }),
      ]),
    );
  });

  it('blocks monetary and session ceilings entered for the same annual scope', async () => {
    const { importer } = setup();
    const buffer = normalizedWorkbookBuffer([
      [
        'Catégorie',
        'Code acte',
        'Acte / prestation',
        'Exemples / libellés sur facture',
        'Régime',
        'Plafond par acte (MGA)',
        'Plafond annuel (MGA)',
        'Nombre maximal par an',
        'Unité du nombre maximal',
      ],
      [
        'Analyses biologiques',
        'LAB-88',
        'Analyse spéciale',
        'Analyse',
        'NORMAL',
        '',
        50000,
        2,
        'Séances',
      ],
    ]);

    const preview = await importer.preview(buffer, 'actes-ambigus.xlsx');

    expect(preview.resume.bloques).toBe(1);
    expect(preview.lignes[0]?.erreurs).toContain(
      'Le plafond annuel en MGA et le nombre maximal annuel en séances ne peuvent pas être renseignés simultanément.',
    );
  });

  it('selects the populated act sheet when a named template sheet is empty', async () => {
    const { importer } = setup();
    const headers = [
      'Catégorie',
      'Code acte',
      'Acte / prestation',
      'Exemples / libellés sur facture',
      'Régime',
      'Plafond par acte (MGA)',
      'Plafond annuel (MGA)',
      'Nombre maximal par an',
      'Unité du nombre maximal',
    ];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([headers]),
      'Acte et Prestation',
    );
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([
        headers,
        [
          'Analyses biologiques',
          'LAB-99',
          'Analyse ciblée',
          'Analyse',
          'NORMAL',
          '',
          '',
          '',
          '',
        ],
      ]),
      'Référentiel actes',
    );
    const buffer = XLSX.write(workbook, {
      type: 'buffer',
      bookType: 'xlsx',
    }) as Buffer;

    const preview = await importer.preview(buffer, 'actes-generes.xlsx');

    expect(preview.resume).toMatchObject({
      total: 1,
      aImporter: 1,
      bloques: 0,
    });
    expect(preview.lignes[0]?.code).toBe('LAB-99');
  });

  it('does not treat a numbered inline category as a section heading', async () => {
    const { importer } = setup();
    const rows = [
      [
        'Catégorie',
        'Code acte',
        'Acte / prestation',
        'Exemples / libellés sur facture',
        'Régime',
        'Plafond par acte (MGA)',
        'Plafond annuel (MGA)',
        'Nombre maximal par an',
        'Unité du nombre maximal',
      ],
      [
        '01 — CONSULTATIONS MÉDICALES',
        'CON-01',
        'Consultation généraliste',
        'Consultation médecin généraliste; consultation médecine générale; consultation MG',
        '',
        '35\u202f000',
        '',
        '',
        '',
      ],
      [
        '01 — CONSULTATIONS MÉDICALES',
        'CON-02',
        'Consultation spécialiste',
        'Consultation cardiologue; dermatologue; neurologue',
        '',
        '60\u202f000',
        '',
        '',
        '',
      ],
    ];

    const preview = await importer.preview(
      normalizedWorkbookBuffer(rows),
      'actes-generes.xlsx',
    );

    expect(preview.resume).toMatchObject({
      total: 2,
      aImporter: 2,
      bloques: 0,
      categoriesACreer: 1,
    });
    expect(preview.categories[0]?.nom).toBe('CONSULTATIONS MÉDICALES');
    expect(preview.lignes[0]).toMatchObject({
      code: 'CON-01',
      plafondParActe: '35000 MGA',
      statut: 'A_IMPORTER',
    });
  });
});
