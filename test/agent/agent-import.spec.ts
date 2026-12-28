import { describe, expect, it, vi } from 'vitest';
import XLSX from 'xlsx';
import { AgentImportUseCase } from '../../src/modules/agent/use-cases/agent-import.js';

const headers = [
  'IM',
  'NOM et PRENOM AGENT',
  'Nom Agent',
  'Prenom Agent',
  'Fonction',
  'Statut PEC',
  'Sexe',
  'Catégorie',
  'Back_O & Front_O',
  'Cod_Dir',
  'Direction',
  'Cod_Serv / Cod_Agc',
  'SERVICE / Agence',
  'Date_Naissance',
  'Date_Entrée',
  'Email',
  'ObsIM',
];

function workbookBuffer(row: unknown[]): Buffer {
  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.aoa_to_sheet([headers, row]);
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Agents');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

function setup(existingIdps: string[] = []) {
  const transaction = {
    categorieAgent: {
      findMany: vi.fn().mockResolvedValue([{ codeCategory: 'I' }]),
    },
    direction: { findMany: vi.fn().mockResolvedValue([]) },
    agence: {
      findMany: vi
        .fn()
        .mockResolvedValue([
          { codeAgence: 'AG01', nomAgence: 'Agence Centre' },
        ]),
    },
    service: { findMany: vi.fn().mockResolvedValue([]) },
    agent: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue(undefined),
    },
    personne: {
      create: vi.fn().mockResolvedValue({ id: 45 }),
    },
    beneficiaire: {
      findMany: vi.fn().mockResolvedValue(existingIdps.map((idp) => ({ idp }))),
      create: vi.fn().mockResolvedValue(undefined),
    },
  };
  const prisma = {
    ...transaction,
    $transaction: vi.fn(
      async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
    ),
  };
  return {
    transaction,
    importer: new AgentImportUseCase(prisma as never),
  };
}

const validRow = [
  123,
  'RAKOTO Jean',
  'RAKOTO',
  'Jean',
  'Comptable',
  'Agent',
  'Homme',
  'I',
  'AGENCE',
  '',
  '',
  'AG01',
  'Agence Centre',
  '31/01/1980',
  '15/02/2001',
  'jean@example.mg',
  '',
];

describe('AgentImportUseCase', () => {
  it('validates agent references and normalizes spreadsheet values', async () => {
    const { importer } = setup();
    const preview = await importer.preview(
      workbookBuffer(validRow),
      'agents.xlsx',
    );

    expect(preview.resume).toEqual({
      total: 1,
      aImporter: 1,
      dejaPresents: 0,
      bloques: 0,
    });

    expect(preview.lignes[0]).toMatchObject({
      matricule: 123,
      statutPEC: 'Agent',
      sexe: 'Homme',
      dateNaissance: '1980-01-31',
      dateEntree: '2001-02-15',
      statut: 'A_IMPORTER',
      erreurs: [],
    });
  });

  it('ignores display values in the direction columns for agency agents', async () => {
    const { importer } = setup();
    const row = [...validRow];
    row[9] = 'AGC';
    row[10] = 'Agence';

    const preview = await importer.preview(
      workbookBuffer(row),
      'agents.xlsx',
    );

    expect(preview.lignes[0]).toMatchObject({
      backOfficeFrontOffice: 'AGENCE',
      codeDirection: 'AGC',
      direction: 'Agence',
      codeServiceAgence: 'AG01',
      statut: 'A_IMPORTER',
      erreurs: [],
    });
  });

  it('accepts the agency code prefixed to its registered name', async () => {
    const { importer, transaction } = setup();
    transaction.agence.findMany.mockResolvedValue([
      { codeAgence: 'CEM 021', nomAgence: 'ANALAVORY' },
    ]);
    const row = [...validRow];
    row[11] = 'CEM 021';
    row[12] = 'CEM 021 ANALAVORY';

    const preview = await importer.preview(
      workbookBuffer(row),
      'agents.xlsx',
    );

    expect(preview.lignes[0]).toMatchObject({
      codeServiceAgence: 'CEM 021',
      serviceAgence: 'CEM 021 ANALAVORY',
      statut: 'A_IMPORTER',
      erreurs: [],
    });
  });

  it('ignores service display markers for directors while validating the direction', async () => {
    const { importer, transaction } = setup();
    transaction.categorieAgent.findMany.mockResolvedValue([
      { codeCategory: 'HCIII' },
    ]);
    transaction.direction.findMany.mockResolvedValue([
      { codeDirection: 'DFC', nom: 'Direction Financière et Comptable' },
    ]);
    const row = [...validRow];
    row[4] = 'Directeur Financier et Comptable';
    row[5] = 'Directeur';
    row[6] = 'Homme';
    row[7] = 'HCIII';
    row[8] = 'DIRECTION';
    row[9] = 'DFC';
    row[10] = 'Direction Financière et Comptable';
    row[11] = 'DIRECTEUR';
    row[12] = '0';

    const buffer = workbookBuffer(row);
    const preview = await importer.preview(buffer, 'agents.xlsx');

    expect(preview.lignes[0]).toMatchObject({
      statutPEC: 'Directeur',
      backOfficeFrontOffice: 'DIRECTION',
      codeDirection: 'DFC',
      codeServiceAgence: 'DIRECTEUR',
      serviceAgence: '0',
      statut: 'A_IMPORTER',
      erreurs: [],
    });

    await importer.apply(buffer, 'agents.xlsx', preview.sha256);
    expect(transaction.agent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          statutPEC: 'DIRECTEUR',
          structureID: 'DFC',
          serviceID: null,
        }),
      }),
    );
  });

  it('treats a repeated direction code and zero service name as no service', async () => {
    const { importer, transaction } = setup();
    transaction.categorieAgent.findMany.mockResolvedValue([
      { codeCategory: 'HCII' },
    ]);
    transaction.direction.findMany.mockResolvedValue([
      { codeDirection: 'DG', nom: 'Direction Général' },
    ]);
    const row = [...validRow];
    row[4] = 'Coordonnateur de Projet Sénior';
    row[5] = 'Chef de service';
    row[6] = 'Femme';
    row[7] = 'HCII';
    row[8] = 'DIRECTION';
    row[9] = 'DG';
    row[10] = 'Direction Général';
    row[11] = 'DG';
    row[12] = '0';

    const buffer = workbookBuffer(row);
    const preview = await importer.preview(buffer, 'agents.xlsx');

    expect(preview.lignes[0]).toMatchObject({
      statutPEC: 'Chef de service',
      codeDirection: 'DG',
      codeServiceAgence: '',
      serviceAgence: '',
      statut: 'A_IMPORTER',
      erreurs: [],
    });

    await importer.apply(buffer, 'agents.xlsx', preview.sha256);
    expect(transaction.agent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          statutPEC: 'CHEF_SERVICE',
          structureID: 'DG',
          serviceID: null,
        }),
      }),
    );
  });

  it('creates the person, agent, and titular beneficiary atomically', async () => {
    const { importer, transaction } = setup();
    const buffer = workbookBuffer(validRow);
    const preview = await importer.preview(buffer, 'agents.xlsx');

    const result = await importer.apply(buffer, 'agents.xlsx', preview.sha256);

    expect(result.crees).toBe(1);
    expect(transaction.personne.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          nom: 'RAKOTO',
          prenom: 'Jean',
          sexe: 'MASCULIN',
        }),
      }),
    );
    expect(transaction.agent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          id: 45,
          matricule: 123,
          carteProfessionnellePath: null,
          agentType: 'AGENT_ACTIF',
          structureID: 'AG01',
        }),
      }),
    );
    expect(transaction.beneficiaire.create).toHaveBeenCalledWith({
      data: { id: 45, idp: '123AGT01' },
    });
  });

  it('blocks rows whose referenced agency is missing', async () => {
    const { importer } = setup();
    const row = [...validRow];
    row[11] = 'UNKNOWN';
    const preview = await importer.preview(workbookBuffer(row), 'agents.xlsx');

    expect(preview.resume.bloques).toBe(1);
    expect(preview.lignes[0]?.erreurs).toContain(
      'Code agence « UNKNOWN » introuvable.',
    );
  });

  it('blocks an agent IDP that already belongs to another person', async () => {
    const { importer } = setup(['123AGT01']);
    const preview = await importer.preview(
      workbookBuffer(validRow),
      'agents.xlsx',
    );

    expect(preview.resume.bloques).toBe(1);
    expect(preview.lignes[0]?.erreurs).toContain(
      'L’IDP de l’agent existe déjà pour une autre personne.',
    );
  });

  it('accepts Excel-style entry dates and ignores RET as a direction code', async () => {
    const { importer } = setup();
    const row = [...validRow];
    row[8] = 'RETRAITE';
    row[9] = 'RET';
    row[13] = '1980/1/31 00:00:00';
    row[14] = '15/02/20';
    row[11] = 'RET';
    row[12] = 'RET';
    const preview = await importer.preview(workbookBuffer(row), 'agents.xlsx');

    expect(preview.lignes[0]).toMatchObject({
      backOfficeFrontOffice: 'RETRAITE',
      dateNaissance: '1980-01-31',
      dateEntree: '2020-02-15',
      statut: 'A_IMPORTER',
      erreurs: [],
    });
  });

  it('allows an empty entry date and persists it as null', async () => {
    const { importer, transaction } = setup();
    const row = [...validRow];
    row[14] = '';
    const buffer = workbookBuffer(row);
    const preview = await importer.preview(buffer, 'agents.xlsx');

    expect(preview.lignes[0]).toMatchObject({
      dateEntree: '',
      statut: 'A_IMPORTER',
      erreurs: [],
    });

    await importer.apply(buffer, 'agents.xlsx', preview.sha256);

    expect(transaction.agent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ dateEntree: null }),
      }),
    );
  });

  it('treats a zero-valued Excel entry date as empty', async () => {
    const { importer } = setup();
    const row = [...validRow];
    row[14] = 0;
    const preview = await importer.preview(workbookBuffer(row), 'agents.xlsx');

    expect(preview.lignes[0]).toMatchObject({
      dateEntree: '',
      statut: 'A_IMPORTER',
      erreurs: [],
    });
  });

  it('accepts a retired-agent row with RET markers and no entry date', async () => {
    const { importer } = setup();
    const row = [...validRow];
    row[8] = 'RETRAITE';
    row[9] = 'RET';
    row[10] = 'RET';
    row[11] = 'RET';
    row[12] = 'RET';
    row[13] = '25/12/1964';
    row[14] = '';
    const preview = await importer.preview(workbookBuffer(row), 'agents.xlsx');

    expect(preview.lignes[0]).toMatchObject({
      backOfficeFrontOffice: 'RETRAITE',
      dateNaissance: '1964-12-25',
      dateEntree: '',
      codeDirection: 'RET',
      codeServiceAgence: 'RET',
      statut: 'A_IMPORTER',
      erreurs: [],
    });
  });

  it('imports a retired agent with marker codes and missing dates', async () => {
    const { importer, transaction } = setup();
    const row = [...validRow];
    row[8] = 'RETRAITE';
    row[9] = 'RET';
    row[10] = 'RETRAITE';
    row[11] = 'RET';
    row[12] = 'RETRAITE';
    row[13] = '';
    row[14] = '';
    const buffer = workbookBuffer(row);
    const preview = await importer.preview(buffer, 'agents.xlsx');

    expect(preview.lignes[0]).toMatchObject({
      dateNaissance: '',
      dateEntree: '',
      statut: 'A_IMPORTER',
      erreurs: [],
    });

    await importer.apply(buffer, 'agents.xlsx', preview.sha256);
    expect(transaction.personne.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ dateNaissance: null }),
      }),
    );
  });
});
