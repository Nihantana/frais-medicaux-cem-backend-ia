import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import XLSX from 'xlsx';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import type { DbClient } from '../../../infrastructure/prisma/db-client.type.js';
import type { ProviderStatus } from '../types/provider.types.js';

export type ProviderImportRowStatus = 'A_IMPORTER' | 'DEJA_PRESENT' | 'BLOQUE';

export interface ProviderImportPreviewRow {
  ligneExcel: number;
  nom: string;
  adresse: string;
  nif: string;
  nstat: string;
  localite: string;
  categorie: string;
  actePrestation: string;
  statutPrestataire: string;
  dateDebutConvention: string;
  dateFinConvention: string;
  statut: ProviderImportRowStatus;
  erreurs: string[];
}

export interface ProviderImportPreview {
  sha256: string;
  nomFichier: string;
  referentiels: {
    localites: ProviderImportReferenceSummary;
    categories: ProviderImportReferenceSummary;
  };
  resume: {
    total: number;
    aImporter: number;
    dejaPresents: number;
    bloques: number;
  };
  lignes: ProviderImportPreviewRow[];
}

export interface ProviderImportReferenceSummary {
  total: number;
  aCreer: number;
  dejaPresentes: number;
}

export interface ProviderImportResult {
  sha256: string;
  crees: number;
  dejaPresents: number;
  localitesCreees: number;
  categoriesCreees: number;
}

interface ProviderImportCandidate {
  preview: ProviderImportPreviewRow;
  adresse: string;
  dateDebutConvention: Date | null;
  dateFinConvention: Date | null;
  listePrestation: string;
  echeanceRenouvellement: string | null;
  echeanceResiliation: string | null;
  observation: string | null;
  statut: ProviderStatus | null;
}

const REQUIRED_COLUMNS = [
  'Localite',
  "Nom de l'établissement",
  'Adresse',
  'Catégorie',
  'Acte / Prestation',
  'Statut (Public/Privé)',
  'Date Début Convention',
  'Date Fin Convention',
  'Échéances de renouvellement',
  'Échéances de résiliation',
  'Obs',
];

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

function text(value: unknown): string {
  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .trim();
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function parseExcelDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? null
      : new Date(
          Date.UTC(
            value.getUTCFullYear(),
            value.getUTCMonth(),
            value.getUTCDate(),
          ),
        );
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (!parsed?.y || !parsed.m || !parsed.d) return null;
    return new Date(Date.UTC(parsed.y, parsed.m - 1, parsed.d));
  }

  const raw = text(value);
  if (!raw) return null;

  const iso = raw.match(/^([0-9]{4})-([0-9]{2})-([0-9]{2})$/);
  if (iso) {
    return makeUtcDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }

  const separated = raw.match(/^([0-9]{1,2})[./-]([0-9]{1,2})[./-]([0-9]{4})$/);
  if (!separated) return null;
  const first = Number(separated[1]);
  const second = Number(separated[2]);
  const year = Number(separated[3]);
  if (first > 12) return makeUtcDate(year, second, first);
  if (second > 12) return makeUtcDate(year, first, second);
  return makeUtcDate(year, second, first);
}

function makeUtcDate(year: number, month: number, day: number): Date | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date
    : null;
}

function sheetRows(worksheet: XLSX.WorkSheet): unknown[][] {
  return XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: true,
    dateNF: 'yyyy-mm-dd',
  });
}

function referenceValues(worksheet: XLSX.WorkSheet): Map<string, string> {
  const rows = sheetRows(worksheet);
  const values = new Map<string, string>();
  for (const row of rows.slice(1)) {
    const value = text(row[0]);
    if (!value) continue;
    const key = normalize(value);
    if (values.has(key)) {
      throw new BadRequestException(
        `La valeur « ${value} » apparaît plusieurs fois dans un onglet de référence.`,
      );
    }
    values.set(key, value);
  }
  return values;
}

function sheetByName(
  workbook: XLSX.WorkBook,
  expectedName: string,
): XLSX.WorkSheet {
  const matchingName = workbook.SheetNames.find(
    (name) => normalize(name) === normalize(expectedName),
  );
  const worksheet = matchingName ? workbook.Sheets[matchingName] : undefined;
  if (!worksheet) {
    throw new BadRequestException(
      `L’onglet « ${expectedName} » est absent du fichier.`,
    );
  }
  return worksheet;
}

function addDuplicatesAsErrors(
  candidates: ProviderImportCandidate[],
  property: 'nif' | 'nstat',
  label: string,
): void {
  const groups = new Map<string, ProviderImportCandidate[]>();
  for (const candidate of candidates) {
    const value = normalize(candidate.preview[property]);
    if (!value) continue;
    const group = groups.get(value) ?? [];
    group.push(candidate);
    groups.set(value, group);
  }

  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const candidate of group) {
      candidate.preview.erreurs.push(`${label} est dupliqué dans le fichier.`);
    }
  }
}

@Injectable()
export class ProviderImportUseCase {
  constructor(private readonly prisma: PrismaService) {}

  async preview(
    buffer: Buffer,
    fileName: string,
  ): Promise<ProviderImportPreview> {
    return (await this.analyze(buffer, fileName)).preview;
  }

  async apply(
    buffer: Buffer,
    fileName: string,
    expectedSha256: string,
  ): Promise<ProviderImportResult> {
    if (!/^[a-f0-9]{64}$/i.test(expectedSha256)) {
      throw new BadRequestException('Empreinte de prévisualisation invalide.');
    }

    const actualSha256 = sha256(buffer);
    if (actualSha256 !== expectedSha256.toLowerCase()) {
      throw new ConflictException(
        'Le fichier a changé depuis sa prévisualisation. Relancez l’analyse.',
      );
    }

    const analysis = await this.analyze(buffer, fileName);
    if (analysis.preview.resume.bloques > 0) {
      throw new BadRequestException(
        'Corrigez toutes les lignes bloquées avant de confirmer l’import.',
      );
    }

    const toCreate = analysis.candidates.filter(
      ({ preview }) => preview.statut === 'A_IMPORTER',
    );

    const imported = await this.prisma.$transaction(async (transaction) => {
      const currentIdentifiers =
        await this.findProviderIdentifiers(transaction);
      const incomingIdentifiers = new Set(
        toCreate.flatMap(({ preview }) =>
          [preview.nif, preview.nstat]
            .filter((identifier) => identifier)
            .map(normalize),
        ),
      );
      if (
        currentIdentifiers.some(
          ({ nif, stat }) =>
            (nif !== null && incomingIdentifiers.has(normalize(nif))) ||
            (stat !== null && incomingIdentifiers.has(normalize(stat))),
        )
      ) {
        throw new ConflictException(
          'Les prestataires ont changé depuis la prévisualisation. Relancez l’analyse.',
        );
      }

      const localities = await transaction.lieu.findMany({
        select: { id: true, nom: true },
      });
      const categories = await transaction.categoriePrestataire.findMany({
        select: { id: true, nom: true },
      });
      const localityIds = this.uniqueReferenceIds(localities, 'Localité');
      const categoryIds = this.uniqueReferenceIds(categories, 'Catégorie');
      let localitesCreees = 0;
      let categoriesCreees = 0;

      for (const localite of analysis.localites) {
        if (localityIds.has(normalize(localite))) continue;
        await this.resolveReference(
          transaction,
          localite,
          localityIds,
          'Localité',
        );
        localitesCreees++;
      }

      for (const categorie of analysis.categories) {
        if (categoryIds.has(normalize(categorie))) continue;
        await this.resolveReference(
          transaction,
          categorie,
          categoryIds,
          'Catégorie',
        );
        categoriesCreees++;
      }

      let crees = 0;

      for (const candidate of toCreate) {
        const data = this.validatedData(candidate);
        const lieuID = await this.resolveReference(
          transaction,
          data.localite,
          localityIds,
          'Localité',
        );
        const categorieID = await this.resolveReference(
          transaction,
          data.categorie,
          categoryIds,
          'Catégorie',
        );

        await transaction.prestataire.create({
          data: {
            nom: data.nom,
            adresse: data.adresse,
            statut: data.statut,
            nif: data.nif,
            stat: data.nstat,
            dateDebutConvention: data.dateDebutConvention,
            dateFinConvention: data.dateFinConvention,
            listePrestation: data.listePrestation,
            echeanceRenouvellement: data.echeanceRenouvellement,
            echeanceResiliation: data.echeanceResiliation,
            observation: data.observation,
            lieuID,
            categorieID,
            conventionPath: null,
          },
        });
        crees++;
      }
      return { crees, localitesCreees, categoriesCreees };
    });

    return {
      sha256: actualSha256,
      ...imported,
      dejaPresents: analysis.preview.resume.dejaPresents,
    };
  }

  private async analyze(
    buffer: Buffer,
    fileName: string,
  ): Promise<{
    preview: ProviderImportPreview;
    candidates: ProviderImportCandidate[];
    localites: string[];
    categories: string[];
  }> {
    let workbook: XLSX.WorkBook;
    try {
      workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    } catch {
      throw new BadRequestException(
        'Le fichier Excel est illisible ou endommagé.',
      );
    }

    const listWorksheet = sheetByName(workbook, 'Liste');
    const listSheet = sheetRows(listWorksheet);
    const localityValues = referenceValues(sheetByName(workbook, 'Localité'));
    const categoryValues = referenceValues(sheetByName(workbook, 'Catégorie'));
    const headers = listSheet[0] ?? [];
    const columnIndexes = new Map<string, number>();
    headers.forEach((header, index) => {
      const key = normalize(text(header));
      if (!key) return;
      if (columnIndexes.has(key)) {
        throw new BadRequestException(
          `L’en-tête « ${text(header)} » apparaît plusieurs fois.`,
        );
      }
      columnIndexes.set(key, index);
    });

    const missingColumns = REQUIRED_COLUMNS.filter(
      (column) => !columnIndexes.has(normalize(column)),
    );
    if (missingColumns.length > 0) {
      throw new BadRequestException(
        `Colonnes manquantes : ${missingColumns.join(', ')}.`,
      );
    }

    const column = (row: unknown[], name: string): unknown =>
      row[columnIndexes.get(normalize(name)) ?? -1] ?? '';
    const rawColumn = (rowIndex: number, name: string): unknown => {
      const columnIndex = columnIndexes.get(normalize(name));
      if (columnIndex === undefined) return '';
      const address = XLSX.utils.encode_cell({
        r: rowIndex,
        c: columnIndex,
      });
      return listWorksheet[address]?.v ?? '';
    };
    const candidates: ProviderImportCandidate[] = [];

    for (const [index, row] of listSheet.slice(1).entries()) {
      if (!row.some((value) => text(value) !== '')) continue;

      const nom = text(column(row, "Nom de l'établissement"));
      const nif = text(column(row, 'NIF'));
      const nstat = text(column(row, 'NSTAT'));
      const localiteRaw = text(column(row, 'Localite'));
      const categorieRaw = text(column(row, 'Catégorie'));
      const localite =
        localityValues.get(normalize(localiteRaw)) ?? localiteRaw;
      const categorie =
        categoryValues.get(normalize(categorieRaw)) ?? categorieRaw;
      const adresse = text(column(row, 'Adresse'));
      const listePrestation = text(column(row, 'Acte / Prestation'));
      const dateDebutRaw = rawColumn(index + 1, 'Date Début Convention');
      const dateFinRaw = rawColumn(index + 1, 'Date Fin Convention');
      const dateDebutConvention = parseExcelDate(dateDebutRaw);
      const dateFinConvention = parseExcelDate(dateFinRaw);
      const statutPrestataire = text(column(row, 'Statut (Public/Privé)'));
      const rawStatut = normalize(statutPrestataire);
      const statut: ProviderStatus | null =
        rawStatut === 'PUBLIC'
          ? 'PUBLIC'
          : rawStatut === 'PRIVE' || rawStatut === 'PRIVEE'
            ? 'PRIVE'
            : null;
      const erreurs: string[] = [];

      if (!nom) erreurs.push('Nom du prestataire manquant.');
      if (!adresse) erreurs.push('Adresse manquante.');
      if (!listePrestation) erreurs.push('Acte / prestation manquant.');
      if (!localiteRaw) erreurs.push('Localité manquante.');
      else if (!localityValues.has(normalize(localiteRaw))) {
        erreurs.push('Localité absente de l’onglet « Localité ».');
      }
      if (!categorieRaw) erreurs.push('Catégorie manquante.');
      else if (!categoryValues.has(normalize(categorieRaw))) {
        erreurs.push('Catégorie absente de l’onglet « Catégorie ».');
      }
      if (!dateDebutConvention) erreurs.push('Date de début invalide.');
      if (!dateFinConvention) erreurs.push('Date de fin invalide.');
      if (
        dateDebutConvention &&
        dateFinConvention &&
        dateFinConvention < dateDebutConvention
      ) {
        erreurs.push('La date de fin précède la date de début.');
      }
      if (!statut) erreurs.push('Statut invalide : indiquez Public ou Privé.');

      candidates.push({
        preview: {
          ligneExcel: index + 2,
          nom,
          adresse,
          nif,
          nstat,
          localite,
          categorie,
          actePrestation: listePrestation,
          statutPrestataire,
          dateDebutConvention:
            dateDebutConvention?.toISOString().slice(0, 10) ??
            text(dateDebutRaw),
          dateFinConvention:
            dateFinConvention?.toISOString().slice(0, 10) ?? text(dateFinRaw),
          statut: erreurs.length > 0 ? 'BLOQUE' : 'A_IMPORTER',
          erreurs,
        },
        adresse,
        dateDebutConvention,
        dateFinConvention,
        listePrestation,
        echeanceRenouvellement:
          text(column(row, 'échéances de renouvellement')) || null,
        echeanceResiliation:
          text(column(row, 'échéances de résiliation')) || null,
        observation: text(column(row, 'Obs')) || null,
        statut: statut,
      });
    }

    if (candidates.length === 0) {
      throw new BadRequestException(
        'Aucune ligne de prestataire trouvée dans l’onglet « Liste ».',
      );
    }

    addDuplicatesAsErrors(candidates, 'nif', 'NIF');
    addDuplicatesAsErrors(candidates, 'nstat', 'NSTAT');

    const existing = await this.findProviderIdentifiers(this.prisma);
    const byNif = this.indexExisting(existing, 'nif');
    const byNstat = this.indexExisting(existing, 'stat');
    const [existingLocalities, existingCategories] = await Promise.all([
      this.prisma.lieu.findMany({ select: { id: true, nom: true } }),
      this.prisma.categoriePrestataire.findMany({
        select: { id: true, nom: true },
      }),
    ]);
    const localityIds = this.uniqueReferenceIds(existingLocalities, 'Localité');
    const categoryIds = this.uniqueReferenceIds(
      existingCategories,
      'Catégorie',
    );

    for (const candidate of candidates) {
      const { preview } = candidate;
      if (preview.nif || preview.nstat) {
        const nifMatches = preview.nif
          ? (byNif.get(normalize(preview.nif)) ?? [])
          : [];
        const nstatMatches = preview.nstat
          ? (byNstat.get(normalize(preview.nstat)) ?? [])
          : [];
        const hasBothIdentifiers = Boolean(preview.nif && preview.nstat);
        if (nifMatches.length > 1 || nstatMatches.length > 1) {
          preview.erreurs.push(
            'NIF ou NSTAT ambigu dans les prestataires déjà enregistrés.',
          );
        } else if (
          hasBothIdentifiers &&
          nifMatches.length > 0 &&
          nstatMatches.length > 0
        ) {
          if (nifMatches[0]!.id === nstatMatches[0]!.id) {
            preview.statut = 'DEJA_PRESENT';
          } else {
            preview.erreurs.push(
              'NIF et NSTAT correspondent à deux prestataires différents.',
            );
          }
        } else if (
          hasBothIdentifiers &&
          (nifMatches.length > 0 || nstatMatches.length > 0)
        ) {
          preview.erreurs.push(
            'Un seul identifiant correspond à un prestataire existant.',
          );
        } else if (
          !hasBothIdentifiers &&
          (nifMatches.length || nstatMatches.length)
        ) {
          preview.statut = 'DEJA_PRESENT';
        }
      }
      if (preview.erreurs.length > 0) preview.statut = 'BLOQUE';
    }

    const resume = {
      total: candidates.length,
      aImporter: candidates.filter(
        ({ preview }) => preview.statut === 'A_IMPORTER',
      ).length,
      dejaPresents: candidates.filter(
        ({ preview }) => preview.statut === 'DEJA_PRESENT',
      ).length,
      bloques: candidates.filter(({ preview }) => preview.statut === 'BLOQUE')
        .length,
    };

    return {
      preview: {
        sha256: sha256(buffer),
        nomFichier: fileName,
        referentiels: {
          localites: this.referenceSummary(localityValues, localityIds),
          categories: this.referenceSummary(categoryValues, categoryIds),
        },
        resume,
        lignes: candidates.map(({ preview }) => preview),
      },
      candidates,
      localites: [...localityValues.values()],
      categories: [...categoryValues.values()],
    };
  }

  private referenceSummary(
    source: Map<string, string>,
    existing: Map<string, number>,
  ): ProviderImportReferenceSummary {
    const dejaPresentes = [...source.keys()].filter((key) =>
      existing.has(key),
    ).length;
    return {
      total: source.size,
      aCreer: source.size - dejaPresentes,
      dejaPresentes,
    };
  }

  private indexExisting(
    providers: { id: number; nif: string | null; stat: string | null }[],
    key: 'nif' | 'stat',
  ): Map<string, { id: number }[]> {
    const index = new Map<string, { id: number }[]>();
    for (const provider of providers) {
      const identifier = provider[key];
      if (!identifier) continue;
      const value = normalize(identifier);
      const group = index.get(value) ?? [];
      group.push({ id: provider.id });
      index.set(value, group);
    }
    return index;
  }

  private findProviderIdentifiers(
    client: DbClient,
  ): Promise<{ id: number; nif: string | null; stat: string | null }[]> {
    return client.$queryRaw<
      { id: number; nif: string | null; stat: string | null }[]
    >`
      SELECT "id", "nif", "stat"
      FROM "pec"."prestataires"
    `;
  }

  private uniqueReferenceIds(
    records: { id: number; nom: string }[],
    label: string,
  ): Map<string, number> {
    const ids = new Map<string, number>();
    for (const record of records) {
      const key = normalize(record.nom);
      if (ids.has(key)) {
        throw new ConflictException(
          `Plusieurs ${label.toLowerCase()}s portent le même nom. Corrigez le référentiel avant l’import.`,
        );
      }
      ids.set(key, record.id);
    }
    return ids;
  }

  private async resolveReference(
    transaction: DbClient,
    name: string,
    ids: Map<string, number>,
    label: string,
  ): Promise<number> {
    const key = normalize(name);
    const existing = ids.get(key);
    if (existing !== undefined) return existing;

    const created =
      label === 'Localité'
        ? await transaction.lieu.create({ data: { nom: name } })
        : await transaction.categoriePrestataire.create({
            data: { nom: name },
          });
    ids.set(key, created.id);
    return created.id;
  }

  private validatedData(candidate: ProviderImportCandidate): {
    nom: string;
    adresse: string;
    nif: string | null;
    nstat: string | null;
    localite: string;
    categorie: string;
    statut: ProviderStatus;
    dateDebutConvention: Date;
    dateFinConvention: Date;
    listePrestation: string;
    echeanceRenouvellement: string | null;
    echeanceResiliation: string | null;
    observation: string | null;
  } {
    if (
      !candidate.statut ||
      !candidate.dateDebutConvention ||
      !candidate.dateFinConvention
    ) {
      throw new BadRequestException(
        'Une ligne déclarée valide ne contient pas les données requises.',
      );
    }
    return {
      nom: candidate.preview.nom,
      adresse: candidate.adresse,
      nif: candidate.preview.nif || null,
      nstat: candidate.preview.nstat || null,
      localite: candidate.preview.localite,
      categorie: candidate.preview.categorie,
      statut: candidate.statut,
      dateDebutConvention: candidate.dateDebutConvention,
      dateFinConvention: candidate.dateFinConvention,
      listePrestation: candidate.listePrestation,
      echeanceRenouvellement: candidate.echeanceRenouvellement,
      echeanceResiliation: candidate.echeanceResiliation,
      observation: candidate.observation,
    };
  }
}
