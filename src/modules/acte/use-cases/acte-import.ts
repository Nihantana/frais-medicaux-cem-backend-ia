import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import XLSX from 'xlsx';
import {
  normalizeImportText as normalize,
  readSpreadsheetText as text,
} from '../../../common/utils/excel-import.utils.js';
import { dateAujourdhuiAntananarivo } from '../../../common/date.util.js';
import {
  PorteePlafond,
  RegimeActe,
  UnitePlafond,
} from '../../../generated/prisma/enums.js';
import type { DbClient } from '../../../infrastructure/prisma/db-client.type.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import { CreatePlafondUseCase } from '../../plafond/use-cases/plafond.create.js';

type StatutImport = 'A_IMPORTER' | 'DEJA_PRESENT' | 'BLOQUE';
type PorteeAnnuelle = 'ACTE' | 'CATEGORIE';
type CeilingValue =
  | { unite: typeof UnitePlafond.MONTANT; montant: number }
  | { unite: typeof UnitePlafond.SEANCES; nbSeances: number };

interface SourceRow {
  ligneExcel: number;
  categorie: string;
  code: string;
  nomActe: string;
  listeLibelle: string;
  regime: RegimeActe;
  parActe: number | null;
  parAn: CeilingValue | null;
  porteeAnnuelle: PorteeAnnuelle | null;
  erreurs: string[];
}

interface CeilingRecord {
  porteePlafond: PorteePlafond;
  unite: UnitePlafond;
  montant: { toString(): string } | number | null;
  nbSeances: number | null;
  dateEffet: Date;
}

interface Candidate {
  source: SourceRow;
  statut: StatutImport;
  erreurs: string[];
  acteExistantId: number | null;
  creerPlafondParActe: boolean;
  creerPlafondParAn: boolean;
}

interface SharedAnnualCeiling {
  categorie: string;
  value: CeilingValue;
  creer: boolean;
}

export interface ActeImportPreviewRow {
  ligneExcel: number;
  categorie: string;
  code: string;
  nomActe: string;
  listeLibelle: string;
  regime: string;
  plafondParActe: string;
  plafondParAn: string;
  porteeAnnuelle: string;
  statut: StatutImport;
  erreurs: string[];
}

export interface ActeImportPreview {
  sha256: string;
  nomFichier: string;
  dateEffet: string;
  resume: {
    total: number;
    aImporter: number;
    dejaPresents: number;
    bloques: number;
    categoriesACreer: number;
    plafondsACreer: number;
  };
  categories: Array<{ nom: string; statut: 'A_CREER' | 'DEJA_PRESENT' }>;
  lignes: ActeImportPreviewRow[];
}

export interface ActeImportResult {
  sha256: string;
  categoriesCreees: number;
  actesCrees: number;
  plafondsCrees: number;
  dejaPresents: number;
}

const EMPTY_VALUES = new Set(['', '-', '—', '–', 'N/A', 'NA']);
const ACTE_SHEET_NAMES = new Set([
  'ACTE ET PRESTATION',
  'ACTES',
  'ACTES ET PRESTATIONS',
  'LISTE ACTE ET PRESTATION',
]);
const CATEGORY_SHEET_NAMES = new Set(['CATEGORIE', 'CATEGORIES']);
const REQUIRED_ACTE_HEADER_KINDS = [
  'code',
  'nomActe',
  'listeLibelle',
  'parActe',
  'parAn',
] as const;

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function cleanCategoryName(value: string): string {
  return value.replace(/^\s*\d{1,3}\s*[—–-]\s*/, '').trim();
}

function sameCeiling(left: CeilingValue, right: CeilingRecord): boolean {
  return (
    left.unite === right.unite &&
    (left.unite === UnitePlafond.MONTANT
      ? Number(right.montant) === left.montant && right.nbSeances === null
      : right.nbSeances === left.nbSeances && right.montant === null)
  );
}

function parseAmount(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) &&
      value > 0 &&
      Number(value.toFixed(2)) === value
      ? value
      : null;
  }
  let raw = text(value)
    .replace(/\s|[\u2019']/g, '')
    .replace(/MGA/gi, '');
  if (!raw) return null;

  if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(raw)) {
    raw = raw.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(raw)) {
    raw = raw.replace(/,/g, '');
  } else if (/^\d+(?:,\d{1,2})?$/.test(raw)) {
    raw = raw.replace(',', '.');
  } else if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) {
    return null;
  }

  const amount = Number(raw);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function isBlank(value: unknown): boolean {
  const raw = text(value);
  return EMPTY_VALUES.has(raw) || normalize(raw) === '';
}

function parseCeiling(
  value: unknown,
  isAnnual: boolean,
): {
  ceiling: number | CeilingValue | null;
  marker: 'EXCLU' | 'DG' | null;
  invalid: boolean;
} {
  if (isBlank(value)) return { ceiling: null, marker: null, invalid: false };
  const raw = text(value);
  const key = normalize(raw);
  if (['EXCLU', 'EXCLUE', 'EXCLUS'].includes(key)) {
    return { ceiling: null, marker: 'EXCLU', invalid: false };
  }
  if (
    ['DG', 'DECISION DG', 'SUR DECISION DG', 'SUR DECISION DU DG'].includes(key)
  ) {
    return { ceiling: null, marker: 'DG', invalid: false };
  }
  if (isAnnual) {
    const sessions = key.match(/^([0-9]+)\s*SEANCES?$/);
    if (sessions) {
      const nbSeances = Number(sessions[1]);
      return nbSeances > 0 && Number.isSafeInteger(nbSeances)
        ? {
            ceiling: { unite: UnitePlafond.SEANCES, nbSeances },
            marker: null,
            invalid: false,
          }
        : { ceiling: null, marker: null, invalid: true };
    }
  }
  const amount = parseAmount(value);
  return amount === null
    ? { ceiling: null, marker: null, invalid: true }
    : {
        ceiling: isAnnual
          ? { unite: UnitePlafond.MONTANT, montant: amount }
          : amount,
        marker: null,
        invalid: false,
      };
}

function parseAnnualSessions(
  countValue: unknown,
  unitValue: unknown,
): { ceiling: CeilingValue | null; invalid: boolean } {
  if (isBlank(countValue)) {
    return { ceiling: null, invalid: false };
  }
  const unit = normalize(text(unitValue));
  const rawCount = normalize(text(countValue));
  const match = rawCount.match(/^([0-9]+)(?:\s*(SEANCES?|SEANCE S))?$/);
  if (!match) {
    return { ceiling: null, invalid: true };
  }
  const unitIsSessions = [
    'SEANCE',
    'SEANCES',
    'SEANCE S',
    'NB SEANCES',
    'NOMBRE SEANCES',
    'NOMBRE DE SEANCES',
    'SEANCE PAR AN',
    'SEANCES PAR AN',
  ].includes(unit);
  if ((unit && !unitIsSessions) || (!unitIsSessions && !match[2])) {
    return { ceiling: null, invalid: true };
  }
  const nbSeances = Number(match[1]);
  return Number.isSafeInteger(nbSeances) && nbSeances > 0
    ? {
        ceiling: { unite: UnitePlafond.SEANCES, nbSeances },
        invalid: false,
      }
    : { ceiling: null, invalid: true };
}

function parseRegime(value: unknown): RegimeActe | null | undefined {
  if (isBlank(value)) return null;
  const key = normalize(text(value));
  if (['NORMAL', 'STANDARD'].includes(key)) return RegimeActe.NORMAL;
  if (['EXCLU', 'EXCLUE', 'EXCLUS'].includes(key)) return RegimeActe.EXCLU;
  if (
    ['SUR DECISION DG', 'SUR DECISION DU DG', 'DECISION DG', 'DG'].includes(key)
  ) {
    return RegimeActe.SUR_DECISION_DG;
  }
  return undefined;
}

function headerKind(value: unknown): string | null {
  const header = normalize(text(value));
  if (header === 'CODE' || header === 'CODE ACTE') return 'code';
  if (
    ['ACTE PRESTATION', 'NOM ACTE', 'DESIGNATION ACTE', 'ACTE'].includes(header)
  ) {
    return 'nomActe';
  }
  if (
    [
      'EXEMPLES LIBELLES SUR FACTURE',
      'EXEMPLES LIBELLE SUR FACTURE',
      'EXEMPLES LIBELLES',
      'LISTE LIBELLE',
      'LIBELLE',
    ].includes(header)
  ) {
    return 'listeLibelle';
  }
  if (header.startsWith('PLAFOND PAR ACTE')) return 'parActe';
  if (
    header.startsWith('PLAFOND PAR AN') ||
    header.startsWith('PLAFOND ANNUEL')
  ) {
    return 'parAn';
  }
  if (header === 'NOMBRE MAXIMAL PAR AN') return 'nbSeances';
  if (header === 'UNITE DU NOMBRE MAXIMAL') return 'uniteSeances';
  if (header === 'CATEGORIE' || header === 'NOM CATEGORIE') return 'categorie';
  if (header === 'REGIME') return 'regime';
  if (header.includes('PORTEE') && header.includes('ANNUEL')) {
    return 'porteeAnnuelle';
  }
  return null;
}

function hasRequiredActeHeaders(row: unknown[]): boolean {
  const headers = new Set(
    row.map(headerKind).filter((header): header is string => header !== null),
  );
  return REQUIRED_ACTE_HEADER_KINDS.every((required) => headers.has(required));
}

function parseWorkbook(buffer: Buffer): {
  categories: string[];
  rows: SourceRow[];
} {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  } catch {
    throw new BadRequestException(
      'Le fichier Excel est illisible ou endommagé.',
    );
  }
  const namedActSheet = workbook.SheetNames.find((name) =>
    ACTE_SHEET_NAMES.has(normalize(name)),
  );
  const matchingActSheets: string[] = [];
  const populatedActSheets: string[] = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet) continue;
    const sheetRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
      raw: true,
      blankrows: false,
    });
    const headerRowIndex = sheetRows.findIndex(hasRequiredActeHeaders);
    if (headerRowIndex < 0) continue;
    matchingActSheets.push(name);
    const headerRow = sheetRows[headerRowIndex]!;
    const codeIndex = headerRow.findIndex(
      (cell) => headerKind(cell) === 'code',
    );
    const nameIndex = headerRow.findIndex(
      (cell) => headerKind(cell) === 'nomActe',
    );
    const labelIndex = headerRow.findIndex(
      (cell) => headerKind(cell) === 'listeLibelle',
    );
    const hasData = sheetRows.slice(headerRowIndex + 1).some((row) => {
      const code = text(row[codeIndex]);
      if (
        headerKind(code) === 'code' ||
        /^\s*\d{1,3}\s*[—–-]\s*.+\s*$/.test(code)
      ) {
        return false;
      }
      return (
        !isBlank(code) || !isBlank(row[nameIndex]) || !isBlank(row[labelIndex])
      );
    });
    if (hasData) populatedActSheets.push(name);
  }
  const actSheetName =
    namedActSheet && populatedActSheets.includes(namedActSheet)
      ? namedActSheet
      : populatedActSheets.length === 1
        ? populatedActSheets[0]
        : populatedActSheets.length === 0 &&
            namedActSheet &&
            matchingActSheets.includes(namedActSheet)
          ? namedActSheet
          : matchingActSheets.length === 1
            ? matchingActSheets[0]
            : undefined;
  const categorySheetName = workbook.SheetNames.find((name) =>
    CATEGORY_SHEET_NAMES.has(normalize(name)),
  );
  if (!actSheetName) {
    throw new BadRequestException(
      matchingActSheets.length > 1
        ? 'Plusieurs onglets contiennent les colonnes d’actes; le nom de l’onglet principal doit être « Acte et Prestation ».'
        : 'Le classeur doit contenir l’onglet « Acte et Prestation » ou un onglet avec les colonnes d’actes requises.',
    );
  }

  const actesSheet = workbook.Sheets[actSheetName];
  const categoriesSheet = categorySheetName
    ? workbook.Sheets[categorySheetName]
    : undefined;
  if (!actesSheet || (categorySheetName && !categoriesSheet)) {
    throw new BadRequestException(
      'Un onglet requis du classeur est illisible.',
    );
  }

  const categoryRows = categoriesSheet
    ? XLSX.utils.sheet_to_json<unknown[]>(categoriesSheet, {
        header: 1,
        defval: '',
        raw: true,
        blankrows: false,
      })
    : [];
  let categoryHeader: { row: number; column: number } | null = null;
  if (categoriesSheet) {
    for (const [rowIndex, row] of categoryRows.entries()) {
      const column = row.findIndex((cell) => headerKind(cell) === 'categorie');
      if (column >= 0) {
        categoryHeader = { row: rowIndex, column };
        break;
      }
    }
  }
  if (categoriesSheet && !categoryHeader) {
    throw new BadRequestException(
      'L’onglet « Catégorie » doit contenir une colonne « Catégorie ».',
    );
  }

  const categories: string[] = [];
  const categoryKeys = new Set<string>();
  if (categoryHeader) {
    for (const row of categoryRows.slice(categoryHeader.row + 1)) {
      const rawName = text(row[categoryHeader.column]);
      if (isBlank(rawName)) continue;
      const name = cleanCategoryName(rawName);
      const key = normalize(name);
      if (categoryKeys.has(key)) {
        throw new BadRequestException(
          `La catégorie « ${name} » est présente plusieurs fois dans l’onglet Catégorie.`,
        );
      }
      categoryKeys.add(key);
      categories.push(name);
    }
  }
  if (categoriesSheet && categories.length === 0) {
    throw new BadRequestException('Aucune catégorie n’a été trouvée.');
  }

  const rows = XLSX.utils.sheet_to_json<unknown[]>(actesSheet, {
    header: 1,
    defval: '',
    raw: true,
    blankrows: true,
  });
  let headerRowIndex = -1;
  let indexes = new Map<string, number>();
  for (const [rowIndex, row] of rows.entries()) {
    const found = new Map<string, number>();
    for (const [columnIndex, cell] of row.entries()) {
      const kind = headerKind(cell);
      if (kind) {
        if (found.has(kind)) {
          throw new BadRequestException(
            `L’en-tête « ${text(cell)} » est dupliqué à la ligne ${rowIndex + 1}.`,
          );
        }
        found.set(kind, columnIndex);
      }
    }
    if (REQUIRED_ACTE_HEADER_KINDS.every((required) => found.has(required))) {
      headerRowIndex = rowIndex;
      indexes = found;
      break;
    }
  }
  if (headerRowIndex < 0) {
    throw new BadRequestException(
      'L’onglet « Acte et Prestation » doit contenir Code, Acte/Prestation, Exemples/libellés sur facture, Plafond par acte et Plafond par an.',
    );
  }

  const data: SourceRow[] = [];
  const headingValue = (row: unknown[]): string | null =>
    row.map(text).find((cell) => /^\s*\d{1,3}\s*[—–-]\s*.+\s*$/.test(cell)) ??
    null;
  let currentCategory = '';
  for (const row of rows.slice(0, headerRowIndex)) {
    const heading = headingValue(row);
    if (heading) currentCategory = heading;
  }
  for (const [index, row] of rows.slice(headerRowIndex + 1).entries()) {
    const actualRow = headerRowIndex + index + 2;
    if (
      REQUIRED_ACTE_HEADER_KINDS.every(
        (key) => headerKind(row[indexes.get(key)!]) === key,
      )
    ) {
      continue;
    }
    const categoryCell = indexes.get('categorie');
    const directCategory =
      categoryCell === undefined ? '' : text(row[categoryCell]);
    const codeCell = text(row[indexes.get('code')!]);
    const nameCell = row[indexes.get('nomActe')!];
    const labelCell = row[indexes.get('listeLibelle')!];
    const isCategoryHeading =
      /^\s*\d{1,3}\s*[—–-]\s*.+\s*$/.test(codeCell) &&
      isBlank(nameCell) &&
      isBlank(labelCell);
    const hasActValues =
      !isCategoryHeading &&
      [
        indexes.get('code'),
        indexes.get('nomActe'),
        indexes.get('listeLibelle'),
      ].some((column) => column !== undefined && !isBlank(row[column]));
    const heading = hasActValues ? null : headingValue(row);
    if (heading) {
      currentCategory = heading;
      continue;
    }

    const value = (key: string): unknown => {
      const column = indexes.get(key);
      return column === undefined ? '' : row[column];
    };
    const code = text(value('code'));
    const nomActe = text(value('nomActe'));
    const listeLibelle = text(value('listeLibelle'));
    if (!code && !nomActe && !listeLibelle) continue;

    const erreurs: string[] = [];
    const categorie = cleanCategoryName(directCategory || currentCategory);
    const rawParActe = value('parActe');
    const rawParAn = value('parAn');
    const parActeParsed = parseCeiling(rawParActe, false);
    const parAnParsed = parseCeiling(rawParAn, true);
    const sessionsParsed = parseAnnualSessions(
      value('nbSeances'),
      value('uniteSeances'),
    );
    const annualCeiling = sessionsParsed.ceiling ?? parAnParsed.ceiling;
    const explicitRegimeRaw = value('regime');
    const explicitRegime = parseRegime(explicitRegimeRaw);
    const markers = [parActeParsed.marker, parAnParsed.marker].filter(
      (marker): marker is 'EXCLU' | 'DG' => marker !== null,
    );

    if (!categorie) erreurs.push('Catégorie absente pour cet acte.');
    else if (!categoryKeys.has(normalize(categorie)) && categoriesSheet) {
      erreurs.push(`Catégorie « ${categorie} » absente de l’onglet Catégorie.`);
    } else if (!categoryKeys.has(normalize(categorie))) {
      categoryKeys.add(normalize(categorie));
      categories.push(categorie);
    }
    if (!code) erreurs.push('Code obligatoire.');
    if (!nomActe) erreurs.push('Acte/Prestation obligatoire.');
    if (!listeLibelle)
      erreurs.push('Exemples/libellés sur facture obligatoire.');
    if (explicitRegime === undefined) {
      erreurs.push(`Régime « ${text(explicitRegimeRaw)} » non reconnu.`);
    }
    if (parActeParsed.invalid) erreurs.push('Plafond par acte invalide.');
    if (parAnParsed.invalid) erreurs.push('Plafond par an invalide.');
    if (sessionsParsed.invalid) {
      erreurs.push(
        'Le nombre maximal annuel exige un nombre entier positif et une unité « séances » reconnue.',
      );
    }
    if (
      sessionsParsed.ceiling &&
      parAnParsed.ceiling &&
      !(
        typeof parAnParsed.ceiling === 'object' &&
        sameAnnual(sessionsParsed.ceiling, parAnParsed.ceiling)
      )
    ) {
      erreurs.push(
        'Le plafond annuel en MGA et le nombre maximal annuel en séances ne peuvent pas être renseignés simultanément.',
      );
    }
    if (markers.includes('EXCLU') && markers.includes('DG')) {
      erreurs.push('Les marqueurs Exclu et DG ne peuvent pas être combinés.');
    }
    if (
      (markers.length > 0 &&
        (parActeParsed.ceiling !== null || annualCeiling !== null)) ||
      (explicitRegime !== null &&
        explicitRegime !== undefined &&
        markers.length > 0 &&
        explicitRegime !==
          (markers[0] === 'EXCLU'
            ? RegimeActe.EXCLU
            : RegimeActe.SUR_DECISION_DG))
    ) {
      erreurs.push(
        'Les marqueurs de régime ne peuvent pas être combinés à des plafonds ou à un autre régime.',
      );
    }
    const regime =
      explicitRegime ??
      (markers[0] === 'EXCLU'
        ? RegimeActe.EXCLU
        : markers[0] === 'DG'
          ? RegimeActe.SUR_DECISION_DG
          : RegimeActe.NORMAL);
    if (
      regime === RegimeActe.EXCLU &&
      (parActeParsed.ceiling !== null || annualCeiling !== null)
    ) {
      erreurs.push('Un acte EXCLU ne peut pas avoir de plafond.');
    }
    const rawScope = normalize(text(value('porteeAnnuelle')));
    const porteeAnnuelle =
      rawScope === 'CATEGORIE' || rawScope === 'PARTAGEE'
        ? 'CATEGORIE'
        : rawScope === 'ACTE' || rawScope === 'INDIVIDUELLE'
          ? 'ACTE'
          : null;
    if (rawScope && porteeAnnuelle === null) {
      erreurs.push(
        `Portée annuelle « ${text(value('porteeAnnuelle'))} » non reconnue.`,
      );
    }
    data.push({
      ligneExcel: actualRow,
      categorie,
      code,
      nomActe,
      listeLibelle,
      regime,
      parActe:
        typeof parActeParsed.ceiling === 'number'
          ? parActeParsed.ceiling
          : null,
      parAn:
        typeof annualCeiling === 'object'
          ? annualCeiling
          : annualCeiling === null
            ? null
            : { unite: UnitePlafond.MONTANT, montant: annualCeiling },
      porteeAnnuelle,
      erreurs,
    });
  }
  if (data.length === 0) {
    throw new BadRequestException(
      `Aucun acte n’a été trouvé dans l’onglet « ${actSheetName} ». Vérifiez que des lignes de données suivent l’entête et que les colonnes Code acte et Acte/Prestation sont renseignées.`,
    );
  }
  if (categories.length === 0) {
    throw new BadRequestException(
      'Aucune catégorie n’a été trouvée dans le classeur.',
    );
  }
  return { categories, rows: data };
}

function sameAnnual(left: CeilingValue, right: CeilingValue): boolean {
  if (left.unite !== right.unite) return false;
  if (
    left.unite === UnitePlafond.MONTANT &&
    right.unite === UnitePlafond.MONTANT
  ) {
    return left.montant === right.montant;
  }
  return (
    left.unite === UnitePlafond.SEANCES &&
    right.unite === UnitePlafond.SEANCES &&
    left.nbSeances === right.nbSeances
  );
}

@Injectable()
export class ActeImportUseCase {
  constructor(
    private readonly prisma: PrismaService,
    private readonly createPlafond: CreatePlafondUseCase,
  ) {}

  async preview(buffer: Buffer, fileName: string): Promise<ActeImportPreview> {
    return (await this.analyze(buffer, fileName, this.prisma)).preview;
  }

  async apply(
    buffer: Buffer,
    fileName: string,
    expectedSha256: string,
    expectedDateEffet: string,
  ): Promise<ActeImportResult> {
    if (!/^[a-f0-9]{64}$/i.test(expectedSha256)) {
      throw new BadRequestException('Empreinte de prévisualisation invalide.');
    }
    const actualSha256 = sha256(buffer);
    if (actualSha256 !== expectedSha256.toLowerCase()) {
      throw new ConflictException(
        'Le fichier a changé depuis sa prévisualisation. Relancez l’analyse.',
      );
    }

    return this.prisma.$transaction(async (transaction) => {
      const analysis = await this.analyze(buffer, fileName, transaction);
      if (analysis.preview.dateEffet !== expectedDateEffet) {
        throw new ConflictException(
          'La date d’effet a changé depuis la prévisualisation. Relancez l’analyse.',
        );
      }
      if (analysis.preview.resume.bloques > 0) {
        throw new ConflictException(
          'Les données ou référentiels ont changé depuis la prévisualisation. Relancez l’analyse.',
        );
      }

      const categories = await transaction.categorieActe.findMany({
        select: { id: true, nomCategorie: true },
      });
      const categoryIdByKey = new Map(
        categories.map((item) => [normalize(item.nomCategorie), item.id]),
      );
      let categoriesCreees = 0;
      for (const item of analysis.preview.categories) {
        const key = normalize(item.nom);
        if (categoryIdByKey.has(key)) continue;
        const created = await transaction.categorieActe.create({
          data: { nomCategorie: item.nom },
          select: { id: true, nomCategorie: true },
        });
        categoryIdByKey.set(key, created.id);
        categoriesCreees++;
      }

      let actesCrees = 0;
      let plafondsCrees = 0;
      let dejaPresents = 0;
      for (const candidate of analysis.candidates) {
        if (candidate.statut === 'DEJA_PRESENT') {
          dejaPresents++;
          continue;
        }
        const categoryId = categoryIdByKey.get(
          normalize(candidate.source.categorie),
        );
        if (categoryId === undefined) {
          throw new ConflictException(
            `La catégorie « ${candidate.source.categorie} » a changé depuis l’aperçu.`,
          );
        }
        let acteId = candidate.acteExistantId;
        if (acteId === null) {
          const createdAct = await transaction.acte.create({
            data: {
              code: candidate.source.code,
              nomActe: candidate.source.nomActe,
              listeLibelle: candidate.source.listeLibelle,
              regime: candidate.source.regime,
              categorieActeId: categoryId,
            },
            select: { id: true },
          });
          acteId = createdAct.id;
          actesCrees++;
        }

        if (
          candidate.creerPlafondParActe &&
          candidate.source.parActe !== null
        ) {
          await this.createPlafond.execute(
            {
              dateEffet: analysis.preview.dateEffet,
              porteePlafond: PorteePlafond.PAR_ACTE,
              unite: UnitePlafond.MONTANT,
              montant: candidate.source.parActe,
              nbSeances: null,
              acteID: acteId,
              categorieActeID: null,
            },
            transaction,
          );
          plafondsCrees++;
        }

        if (
          candidate.creerPlafondParAn &&
          candidate.source.parAn !== null &&
          candidate.source.porteeAnnuelle !== 'CATEGORIE'
        ) {
          await this.createAnnualCeiling(
            transaction,
            candidate.source.parAn,
            acteId,
            null,
            analysis.preview.dateEffet,
          );
          plafondsCrees++;
        }
      }

      for (const shared of analysis.sharedAnnualCeilings) {
        if (!shared.creer) continue;
        const categoryId = categoryIdByKey.get(normalize(shared.categorie));
        if (categoryId === undefined) {
          throw new ConflictException(
            `La catégorie « ${shared.categorie} » a changé depuis l’aperçu.`,
          );
        }
        await this.createAnnualCeiling(
          transaction,
          shared.value,
          null,
          categoryId,
          analysis.preview.dateEffet,
        );
        plafondsCrees++;
      }

      return {
        sha256: actualSha256,
        categoriesCreees,
        actesCrees,
        plafondsCrees,
        dejaPresents,
      };
    });
  }

  private async createAnnualCeiling(
    transaction: DbClient,
    value: CeilingValue,
    acteID: number | null,
    categorieActeID: number | null,
    dateEffet: string,
  ): Promise<void> {
    const montant = value.unite === UnitePlafond.MONTANT ? value.montant : null;
    const nbSeances =
      value.unite === UnitePlafond.SEANCES ? value.nbSeances : null;
    await this.createPlafond.execute(
      {
        dateEffet,
        porteePlafond: PorteePlafond.PAR_AN,
        unite: value.unite,
        montant,
        nbSeances,
        acteID,
        categorieActeID,
      },
      transaction,
    );
  }

  private async analyze(
    buffer: Buffer,
    fileName: string,
    client: DbClient,
  ): Promise<{
    preview: ActeImportPreview;
    candidates: Candidate[];
    sharedAnnualCeilings: SharedAnnualCeiling[];
  }> {
    const parsed = parseWorkbook(buffer);
    const dateEffet = dateAujourdhuiAntananarivo();
    const dateReference = new Date(`${dateEffet}T00:00:00.000Z`);
    const categories = await client.categorieActe.findMany({
      include: {
        actes: { select: { code: true } },
        plafonds: {
          where: { porteePlafond: PorteePlafond.PAR_AN, dateFin: null },
        },
      },
    });
    const actes = await client.acte.findMany({
      include: {
        categorieActe: { select: { id: true, nomCategorie: true } },
        plafonds: { where: { dateFin: null } },
      },
    });

    const categoryByKey = new Map<string, (typeof categories)[number]>();
    const ambiguousCategoryKeys = new Set<string>();
    for (const category of categories) {
      const key = normalize(category.nomCategorie);
      if (categoryByKey.has(key)) ambiguousCategoryKeys.add(key);
      else categoryByKey.set(key, category);
    }
    const workbookCategoryNames = new Map(
      parsed.categories.map((name) => [normalize(name), name]),
    );
    const categoryStatuses = parsed.categories.map((name) => ({
      nom: name,
      statut: categoryByKey.has(normalize(name))
        ? ('DEJA_PRESENT' as const)
        : ('A_CREER' as const),
    }));

    const duplicateCodes = new Set<string>();
    const seenCodes = new Set<string>();
    for (const row of parsed.rows) {
      if (!row.code) continue;
      const key = row.code.toUpperCase();
      if (seenCodes.has(key)) duplicateCodes.add(key);
      seenCodes.add(key);
    }

    const grouped = new Map<string, SourceRow[]>();
    for (const row of parsed.rows) {
      const key = normalize(row.categorie);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push(row);
    }
    const sharedAnnualCeilings: SharedAnnualCeiling[] = [];
    for (const [key, categoryRows] of grouped) {
      const explicitShared = categoryRows.filter(
        (row) => row.porteeAnnuelle === 'CATEGORIE' && row.parAn !== null,
      );
      const actScoped = categoryRows.filter(
        (row) => row.porteeAnnuelle === 'ACTE' && row.parAn !== null,
      );
      const populatedAnnual = categoryRows.filter((row) => row.parAn !== null);
      let sharedValue: CeilingValue | null = null;
      if (explicitShared.length > 0) {
        sharedValue = explicitShared[0]!.parAn;
        if (
          populatedAnnual.some(
            (row) => row.parAn === null || !sameAnnual(sharedValue!, row.parAn),
          ) ||
          actScoped.length > 0
        ) {
          for (const row of categoryRows) {
            row.erreurs.push(
              'Les portées annuelles acte/catégorie sont incompatibles dans cette catégorie.',
            );
          }
        }
      } else if (
        actScoped.length === 0 &&
        populatedAnnual.length > 1 &&
        populatedAnnual.length ===
          categoryRows.filter(
            (row) =>
              row.regime === RegimeActe.NORMAL && row.erreurs.length === 0,
          ).length &&
        populatedAnnual.every(
          (row) =>
            row.parAn !== null &&
            sameAnnual(populatedAnnual[0]!.parAn!, row.parAn),
        )
      ) {
        sharedValue = populatedAnnual[0]!.parAn;
      }

      if (sharedValue !== null) {
        const workbookName =
          workbookCategoryNames.get(key) ?? categoryRows[0]!.categorie;
        sharedAnnualCeilings.push({
          categorie: workbookName,
          value: sharedValue,
          creer: true,
        });
        for (const row of populatedAnnual) {
          row.porteeAnnuelle = 'CATEGORIE';
        }
      }
    }

    const acteByCode = new Map(
      actes.map((acte) => [acte.code.toUpperCase(), acte]),
    );
    const candidates: Candidate[] = parsed.rows.map((source) => {
      const erreurs = [...source.erreurs];
      const categoryKey = normalize(source.categorie);
      const category = categoryByKey.get(categoryKey);
      if (ambiguousCategoryKeys.has(categoryKey)) {
        erreurs.push(
          `Plusieurs catégories en base correspondent à « ${source.categorie} ».`,
        );
      }
      if (!workbookCategoryNames.has(categoryKey)) {
        erreurs.push(
          `Catégorie « ${source.categorie} » absente de l’onglet Catégorie.`,
        );
      }
      if (duplicateCodes.has(source.code.toUpperCase())) {
        erreurs.push(
          `Le code « ${source.code} » est dupliqué dans le classeur.`,
        );
      }
      const existing = acteByCode.get(source.code.toUpperCase());
      let acteExistantId: number | null = null;
      let creerPlafondParActe = source.parActe !== null;
      let creerPlafondParAn =
        source.parAn !== null && source.porteeAnnuelle !== 'CATEGORIE';
      if (existing) {
        const exact =
          existing.code === source.code &&
          existing.nomActe === source.nomActe &&
          existing.listeLibelle === source.listeLibelle &&
          existing.regime === source.regime &&
          normalize(existing.categorieActe.nomCategorie) === categoryKey;
        if (!exact) {
          erreurs.push(
            `Le code « ${source.code} » existe déjà avec des données différentes; aucune mise à jour automatique n’est faite.`,
          );
        } else {
          acteExistantId = existing.id;
          const activeActCeilings = existing.plafonds.filter(
            (ceiling) => ceiling.dateEffet <= dateReference,
          );
          const futureActCeilings = existing.plafonds.filter(
            (ceiling) => ceiling.dateEffet > dateReference,
          );
          if (source.parActe !== null) {
            const current = activeActCeilings.find(
              (ceiling) => ceiling.porteePlafond === PorteePlafond.PAR_ACTE,
            );
            if (current) {
              if (
                !sameCeiling(
                  { unite: UnitePlafond.MONTANT, montant: source.parActe },
                  current,
                )
              ) {
                erreurs.push(
                  `Un plafond par acte différent existe déjà pour ${source.code}.`,
                );
              } else {
                creerPlafondParActe = false;
              }
            } else if (
              futureActCeilings.some(
                (ceiling) => ceiling.porteePlafond === PorteePlafond.PAR_ACTE,
              )
            ) {
              erreurs.push(
                `Un plafond par acte futur existe déjà pour ${source.code}.`,
              );
            }
          }
          if (source.parAn !== null && source.porteeAnnuelle !== 'CATEGORIE') {
            const current = activeActCeilings.find(
              (ceiling) => ceiling.porteePlafond === PorteePlafond.PAR_AN,
            );
            if (current) {
              if (!sameCeiling(source.parAn, current)) {
                erreurs.push(
                  `Un plafond annuel différent existe déjà pour ${source.code}.`,
                );
              } else {
                creerPlafondParAn = false;
              }
            } else if (
              futureActCeilings.some(
                (ceiling) => ceiling.porteePlafond === PorteePlafond.PAR_AN,
              )
            ) {
              erreurs.push(
                `Un plafond annuel futur existe déjà pour ${source.code}.`,
              );
            }
          }
        }
      }

      if (
        category &&
        source.parAn !== null &&
        source.porteeAnnuelle !== 'CATEGORIE' &&
        category.plafonds.some((ceiling) => ceiling.dateEffet >= dateReference)
      ) {
        erreurs.push(
          `La catégorie « ${source.categorie} » possède déjà un plafond annuel ouvert; l’import individuel serait incompatible.`,
        );
      }
      return {
        source,
        statut:
          erreurs.length > 0
            ? 'BLOQUE'
            : existing && !creerPlafondParActe && !creerPlafondParAn
              ? 'DEJA_PRESENT'
              : 'A_IMPORTER',
        erreurs,
        acteExistantId:
          existing && erreurs.length === 0 ? acteExistantId : null,
        creerPlafondParActe,
        creerPlafondParAn,
      };
    });

    for (const shared of sharedAnnualCeilings) {
      const category = categoryByKey.get(normalize(shared.categorie));
      if (!category) continue;
      const key = normalize(shared.categorie);
      const actAnnualCeilingInCategory = actes.some(
        (acte) =>
          acte.categorieActeId === category.id &&
          acte.plafonds.some(
            (ceiling) => ceiling.porteePlafond === PorteePlafond.PAR_AN,
          ),
      );
      if (actAnnualCeilingInCategory) {
        for (const candidate of candidates) {
          if (normalize(candidate.source.categorie) === key) {
            candidate.erreurs.push(
              `Un plafond annuel individuel existe déjà sur un acte de la catégorie « ${shared.categorie} ».`,
            );
            candidate.statut = 'BLOQUE';
          }
        }
      }
      const active = category.plafonds
        .filter((ceiling) => ceiling.dateEffet <= dateReference)
        .sort(
          (left, right) => right.dateEffet.getTime() - left.dateEffet.getTime(),
        )[0];
      const future = category.plafonds.some(
        (ceiling) => ceiling.dateEffet > dateReference,
      );
      if (active) {
        if (sameCeiling(shared.value, active)) {
          shared.creer = false;
        } else {
          for (const candidate of candidates) {
            if (normalize(candidate.source.categorie) === key) {
              candidate.erreurs.push(
                `Un plafond annuel différent existe déjà pour la catégorie « ${shared.categorie} ».`,
              );
              candidate.statut = 'BLOQUE';
            }
          }
        }
      } else if (future) {
        for (const candidate of candidates) {
          if (normalize(candidate.source.categorie) === key) {
            candidate.erreurs.push(
              `Un plafond annuel futur existe déjà pour la catégorie « ${shared.categorie} ».`,
            );
            candidate.statut = 'BLOQUE';
          }
        }
      }
    }

    const previewRows = candidates.map(({ source, statut, erreurs }) => ({
      ligneExcel: source.ligneExcel,
      categorie: source.categorie,
      code: source.code,
      nomActe: source.nomActe,
      listeLibelle: source.listeLibelle,
      regime: source.regime,
      plafondParActe: source.parActe === null ? '' : `${source.parActe} MGA`,
      plafondParAn:
        source.parAn === null
          ? ''
          : source.parAn.unite === UnitePlafond.MONTANT
            ? `${source.parAn.montant} MGA`
            : `${source.parAn.nbSeances} séance(s)`,
      porteeAnnuelle: source.parAn
        ? source.porteeAnnuelle === 'CATEGORIE'
          ? 'Catégorie (partagé)'
          : 'Acte'
        : '',
      statut,
      erreurs,
    }));
    const resume = {
      total: candidates.length,
      aImporter: candidates.filter((item) => item.statut === 'A_IMPORTER')
        .length,
      dejaPresents: candidates.filter((item) => item.statut === 'DEJA_PRESENT')
        .length,
      bloques: candidates.filter((item) => item.statut === 'BLOQUE').length,
      categoriesACreer: categoryStatuses.filter(
        (item) => item.statut === 'A_CREER',
      ).length,
      plafondsACreer:
        candidates.filter(
          (item) =>
            item.statut === 'A_IMPORTER' &&
            (item.creerPlafondParActe ||
              (item.creerPlafondParAn &&
                item.source.porteeAnnuelle !== 'CATEGORIE')),
        ).length + sharedAnnualCeilings.filter((item) => item.creer).length,
    };
    return {
      preview: {
        sha256: sha256(buffer),
        nomFichier: fileName,
        dateEffet,
        resume,
        categories: categoryStatuses,
        lignes: previewRows,
      },
      candidates,
      sharedAnnualCeilings,
    };
  }
}
