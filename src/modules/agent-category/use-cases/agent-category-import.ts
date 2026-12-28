import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import XLSX from 'xlsx';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import type { DbClient } from '../../../infrastructure/prisma/db-client.type.js';

type AgentCategoryImportRowStatus = 'A_CREER' | 'DEJA_PRESENTE';

export interface AgentCategoryImportPreview {
  sha256: string;
  nomFichier: string;
  total: number;
  aCreer: number;
  dejaPresentes: number;
  lignes: {
    ligneExcel: number;
    codeCategory: string;
    statut: AgentCategoryImportRowStatus;
  }[];
}

export interface AgentCategoryImportResult {
  sha256: string;
  total: number;
  creees: number;
  dejaPresentes: number;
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

@Injectable()
export class AgentCategoryImportUseCase {
  constructor(private readonly prisma: PrismaService) {}

  async preview(
    buffer: Buffer,
    fileName: string,
  ): Promise<AgentCategoryImportPreview> {
    return (await this.analyze(buffer, fileName)).preview;
  }

  async apply(
    buffer: Buffer,
    fileName: string,
    expectedSha256: string,
  ): Promise<AgentCategoryImportResult> {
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
    const codesToCreate = analysis.codes.filter(
      (code) => !analysis.existingCodes.has(code),
    );
    if (codesToCreate.length === 0) {
      return {
        sha256: actualSha256,
        total: analysis.codes.length,
        creees: 0,
        dejaPresentes: analysis.codes.length,
      };
    }

    const creees = await this.prisma.$transaction(async (transaction) => {
      const currentCodes = await this.findExistingCodes(transaction);
      let created = 0;
      for (const codeCategory of codesToCreate) {
        if (currentCodes.has(codeCategory)) continue;
        await transaction.categorieAgent.create({
          data: { codeCategory },
        });
        currentCodes.add(codeCategory);
        created++;
      }
      return created;
    });

    return {
      sha256: actualSha256,
      total: analysis.codes.length,
      creees,
      dejaPresentes: analysis.codes.length - creees,
    };
  }

  private async analyze(
    buffer: Buffer,
    fileName: string,
  ): Promise<{
    preview: AgentCategoryImportPreview;
    codes: string[];
    existingCodes: Set<string>;
  }> {
    let workbook: XLSX.WorkBook;
    try {
      workbook = XLSX.read(buffer, { type: 'buffer' });
    } catch {
      throw new BadRequestException(
        'Le fichier Excel est illisible ou endommagé.',
      );
    }

    if (workbook.SheetNames.length !== 1) {
      throw new BadRequestException(
        'Le fichier des catégories agents doit contenir un seul onglet.',
      );
    }

    const worksheet = workbook.Sheets[workbook.SheetNames[0]!];
    if (!worksheet) {
      throw new BadRequestException(
        'Le fichier des catégories agents ne contient pas d’onglet lisible.',
      );
    }

    const rows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
      header: 1,
      defval: '',
      raw: false,
      blankrows: true,
    });
    const header = text(rows[0]?.[0]);
    if (normalize(header) !== normalize('Catégorie Agent')) {
      throw new BadRequestException(
        'La cellule A1 doit contenir l’en-tête « Catégorie Agent ».',
      );
    }

    const codes: string[] = [];
    const seen = new Set<string>();
    for (const [index, row] of rows.slice(1).entries()) {
      if (row.slice(1).some((value) => text(value) !== '')) {
        throw new BadRequestException(
          `La ligne ${index + 2} contient des données hors de la colonne A.`,
        );
      }
      const codeCategory = text(row[0]);
      if (!codeCategory) continue;
      if (seen.has(codeCategory)) {
        throw new BadRequestException(
          `La catégorie « ${codeCategory} » apparaît plusieurs fois dans le fichier.`,
        );
      }
      seen.add(codeCategory);
      codes.push(codeCategory);
    }

    if (codes.length === 0) {
      throw new BadRequestException(
        'Aucune catégorie agent trouvée dans le fichier.',
      );
    }

    const existingCodes = await this.findExistingCodes(this.prisma);
    const lignes = codes.map((codeCategory) => ({
      ligneExcel:
        rows.findIndex(
          (row, index) => index > 0 && text(row[0]) === codeCategory,
        ) + 1,
      codeCategory,
      statut: existingCodes.has(codeCategory)
        ? ('DEJA_PRESENTE' as const)
        : ('A_CREER' as const),
    }));
    const dejaPresentes = lignes.filter(
      ({ statut }) => statut === 'DEJA_PRESENTE',
    ).length;

    return {
      preview: {
        sha256: sha256(buffer),
        nomFichier: fileName,
        total: codes.length,
        aCreer: codes.length - dejaPresentes,
        dejaPresentes,
        lignes,
      },
      codes,
      existingCodes,
    };
  }

  private async findExistingCodes(client: DbClient): Promise<Set<string>> {
    const categories = await client.categorieAgent.findMany({
      select: { codeCategory: true },
    });
    return new Set(categories.map(({ codeCategory }) => codeCategory));
  }
}
