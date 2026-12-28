import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import XLSX from 'xlsx';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import { StructureOrganisationnelleType } from '../types/structure-orga.types.js';

type ImportRowStatus = 'A_CREER' | 'DEJA_PRESENTE' | 'BLOQUE';

interface ImportRowBase {
  ligneExcel: number;
  statut: ImportRowStatus;
  erreurs: string[];
}

export interface DirectionImportPreviewRow extends ImportRowBase {
  codeDirection: string;
  nomDirection: string;
}

export interface ServiceImportPreviewRow extends ImportRowBase {
  codeService: string;
  nomService: string;
  codeDirection: string;
}

interface ImportSheetSummary<T> {
  total: number;
  aCreer: number;
  dejaPresentes: number;
  bloques: number;
  lignes: T[];
}

export interface OrganizationalStructureImportPreview {
  sha256: string;
  nomFichier: string;
  directions: ImportSheetSummary<DirectionImportPreviewRow>;
  services: ImportSheetSummary<ServiceImportPreviewRow>;
}

export interface OrganizationalStructureImportResult {
  sha256: string;
  directionsCreees: number;
  directionsDejaPresentes: number;
  servicesCrees: number;
  servicesDejaPresents: number;
}

interface ParsedSheet {
  rows: unknown[][];
  columns: Map<string, number>;
}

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

function parseSheet(
  worksheet: XLSX.WorkSheet,
  sheetName: string,
  requiredHeaders: string[],
): ParsedSheet {
  const rows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: true,
  });
  const columns = new Map<string, number>();
  (rows[0] ?? []).forEach((header, index) => {
    const key = normalize(text(header));
    if (!key) return;
    if (columns.has(key)) {
      throw new BadRequestException(
        `Un en-tête apparaît plusieurs fois dans l’onglet « ${sheetName} ».`,
      );
    }
    columns.set(key, index);
  });
  const missingHeaders = requiredHeaders.filter(
    (header) => !columns.has(normalize(header)),
  );
  if (missingHeaders.length > 0) {
    throw new BadRequestException(
      `En-têtes manquants dans l’onglet « ${sheetName} » : ${missingHeaders.join(', ')}.`,
    );
  }
  return { rows, columns };
}

function summarize<T extends ImportRowBase>(rows: T[]): ImportSheetSummary<T> {
  return {
    total: rows.length,
    aCreer: rows.filter(({ statut }) => statut === 'A_CREER').length,
    dejaPresentes: rows.filter(({ statut }) => statut === 'DEJA_PRESENTE')
      .length,
    bloques: rows.filter(({ statut }) => statut === 'BLOQUE').length,
    lignes: rows,
  };
}

function markDuplicateCodes<T extends ImportRowBase>(
  rows: T[],
  getCode: (row: T) => string,
  label: string,
): void {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const code = getCode(row);
    if (!code) continue;
    const group = groups.get(code) ?? [];
    group.push(row);
    groups.set(code, group);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const row of group) {
      row.erreurs.push(`${label} est dupliqué dans le fichier.`);
      row.statut = 'BLOQUE';
    }
  }
}

@Injectable()
export class OrganizationalStructureImportUseCase {
  constructor(private readonly prisma: PrismaService) {}

  async preview(
    buffer: Buffer,
    fileName: string,
  ): Promise<OrganizationalStructureImportPreview> {
    return (await this.analyze(buffer, fileName)).preview;
  }

  async apply(
    buffer: Buffer,
    fileName: string,
    expectedSha256: string,
  ): Promise<OrganizationalStructureImportResult> {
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
    if (
      analysis.preview.directions.bloques > 0 ||
      analysis.preview.services.bloques > 0
    ) {
      throw new BadRequestException(
        'Corrigez les lignes bloquées avant de confirmer l’import.',
      );
    }

    const imported = await this.prisma.$transaction(async (transaction) => {
      const currentDirections = await transaction.direction.findMany({
        select: { codeDirection: true, nom: true },
      });
      const currentServices = await transaction.service.findMany({
        select: { codeService: true, nom: true, codeDirection: true },
      });
      const directionsByCode = new Map(
        currentDirections.map((direction) => [
          direction.codeDirection,
          direction.nom,
        ]),
      );
      const servicesByCode = new Map(
        currentServices.map((service) => [service.codeService, service]),
      );
      let directionsCreees = 0;
      let servicesCrees = 0;

      for (const direction of analysis.directions) {
        const existingName = directionsByCode.get(direction.codeDirection);
        if (existingName !== undefined) {
          if (existingName !== direction.nomDirection) {
            throw new ConflictException(
              'Une direction a changé depuis la prévisualisation. Relancez l’analyse.',
            );
          }
          continue;
        }

        await transaction.structureOrganisationnelle.create({
          data: {
            id: direction.codeDirection,
            structureOrganisationnelleType:
              StructureOrganisationnelleType.DIRECTION,
          },
        });
        await transaction.direction.create({
          data: {
            codeDirection: direction.codeDirection,
            nom: direction.nomDirection,
          },
        });
        directionsByCode.set(direction.codeDirection, direction.nomDirection);
        directionsCreees++;
      }

      for (const service of analysis.services) {
        const existing = servicesByCode.get(service.codeService);
        if (existing) {
          if (
            existing.nom !== service.nomService ||
            existing.codeDirection !== service.codeDirection
          ) {
            throw new ConflictException(
              'Un service a changé depuis la prévisualisation. Relancez l’analyse.',
            );
          }
          continue;
        }
        if (!directionsByCode.has(service.codeDirection)) {
          throw new ConflictException(
            'Une direction référencée par un service a changé depuis la prévisualisation. Relancez l’analyse.',
          );
        }

        await transaction.service.create({
          data: {
            codeService: service.codeService,
            nom: service.nomService,
            codeDirection: service.codeDirection,
          },
        });
        servicesByCode.set(service.codeService, {
          codeService: service.codeService,
          nom: service.nomService,
          codeDirection: service.codeDirection,
        });
        servicesCrees++;
      }

      return { directionsCreees, servicesCrees };
    });

    return {
      sha256: actualSha256,
      ...imported,
      directionsDejaPresentes:
        analysis.directions.length - imported.directionsCreees,
      servicesDejaPresents: analysis.services.length - imported.servicesCrees,
    };
  }

  private async analyze(
    buffer: Buffer,
    fileName: string,
  ): Promise<{
    preview: OrganizationalStructureImportPreview;
    directions: DirectionImportPreviewRow[];
    services: ServiceImportPreviewRow[];
  }> {
    let workbook: XLSX.WorkBook;
    try {
      workbook = XLSX.read(buffer, { type: 'buffer' });
    } catch {
      throw new BadRequestException(
        'Le fichier Excel est illisible ou endommagé.',
      );
    }

    if (
      workbook.SheetNames.length !== 2 ||
      !workbook.SheetNames.some(
        (name) => normalize(name) === normalize('Directions'),
      ) ||
      !workbook.SheetNames.some(
        (name) => normalize(name) === normalize('Services'),
      )
    ) {
      throw new BadRequestException(
        'Le classeur doit contenir exactement deux onglets : « Directions » et « Services ».',
      );
    }

    const directionsSheet = parseSheet(
      sheetByName(workbook, 'Directions'),
      'Directions',
      ['Code Direction', 'Nom Direction'],
    );
    const servicesSheet = parseSheet(
      sheetByName(workbook, 'Services'),
      'Services',
      ['Code Service', 'Nom Service', 'Code Direction'],
    );
    const readCell = (
      sheet: ParsedSheet,
      row: unknown[],
      columnName: string,
    ): string => text(row[sheet.columns.get(normalize(columnName)) ?? -1]);

    const directions: DirectionImportPreviewRow[] = [];
    for (const [index, row] of directionsSheet.rows.slice(1).entries()) {
      if (!row.some((value) => text(value) !== '')) continue;
      const codeDirection = readCell(directionsSheet, row, 'Code Direction');
      const nomDirection = readCell(directionsSheet, row, 'Nom Direction');
      const erreurs: string[] = [];
      if (!codeDirection) erreurs.push('Code Direction manquant.');
      if (!nomDirection) erreurs.push('Nom Direction manquant.');
      directions.push({
        ligneExcel: index + 2,
        codeDirection,
        nomDirection,
        statut: erreurs.length > 0 ? 'BLOQUE' : 'A_CREER',
        erreurs,
      });
    }

    const services: ServiceImportPreviewRow[] = [];
    for (const [index, row] of servicesSheet.rows.slice(1).entries()) {
      if (!row.some((value) => text(value) !== '')) continue;
      const codeService = readCell(servicesSheet, row, 'Code Service');
      const nomService = readCell(servicesSheet, row, 'Nom Service');
      const codeDirection = readCell(servicesSheet, row, 'Code Direction');
      const erreurs: string[] = [];
      if (!codeService) erreurs.push('Code Service manquant.');
      if (!nomService) erreurs.push('Nom Service manquant.');
      if (!codeDirection) erreurs.push('Code Direction manquant.');
      services.push({
        ligneExcel: index + 2,
        codeService,
        nomService,
        codeDirection,
        statut: erreurs.length > 0 ? 'BLOQUE' : 'A_CREER',
        erreurs,
      });
    }

    if (directions.length === 0 && services.length === 0) {
      throw new BadRequestException(
        'Aucune direction ni aucun service trouvé dans le fichier.',
      );
    }

    markDuplicateCodes(
      directions,
      ({ codeDirection }) => codeDirection,
      'Code Direction',
    );
    markDuplicateCodes(
      services,
      ({ codeService }) => codeService,
      'Code Service',
    );

    const [existingDirections, existingServices] = await Promise.all([
      this.prisma.direction.findMany({
        select: { codeDirection: true, nom: true },
      }),
      this.prisma.service.findMany({
        select: { codeService: true, nom: true, codeDirection: true },
      }),
    ]);
    const directionsByCode = new Map(
      existingDirections.map((direction) => [
        direction.codeDirection,
        direction.nom,
      ]),
    );
    const servicesByCode = new Map(
      existingServices.map((service) => [service.codeService, service]),
    );

    for (const direction of directions) {
      if (direction.statut === 'BLOQUE') continue;
      const existingName = directionsByCode.get(direction.codeDirection);
      if (existingName === undefined) continue;
      if (existingName === direction.nomDirection) {
        direction.statut = 'DEJA_PRESENTE';
      } else {
        direction.erreurs.push(
          'Ce code direction existe déjà avec un autre nom.',
        );
        direction.statut = 'BLOQUE';
      }
    }

    const validDirectionCodes = new Set(
      directions
        .filter(({ statut }) => statut !== 'BLOQUE')
        .map(({ codeDirection }) => codeDirection),
    );
    for (const service of services) {
      if (service.statut === 'BLOQUE') continue;
      if (!validDirectionCodes.has(service.codeDirection)) {
        service.erreurs.push(
          'Code Direction absent ou invalide dans l’onglet « Directions ».',
        );
        service.statut = 'BLOQUE';
        continue;
      }
      const existing = servicesByCode.get(service.codeService);
      if (!existing) continue;
      if (
        existing.nom === service.nomService &&
        existing.codeDirection === service.codeDirection
      ) {
        service.statut = 'DEJA_PRESENTE';
      } else {
        service.erreurs.push(
          'Ce code service existe déjà avec un autre nom ou une autre direction.',
        );
        service.statut = 'BLOQUE';
      }
    }

    const preview: OrganizationalStructureImportPreview = {
      sha256: sha256(buffer),
      nomFichier: fileName,
      directions: summarize(directions),
      services: summarize(services),
    };
    return { preview, directions, services };
  }
}
