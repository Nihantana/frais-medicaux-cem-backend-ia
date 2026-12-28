import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import XLSX from 'xlsx';
import {
  isBlankSpreadsheetDate,
  normalizeImportText as normalize,
  parseExcelDate,
  readSpreadsheetText as text,
} from '../../../common/utils/excel-import.utils.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import type { DbClient } from '../../../infrastructure/prisma/db-client.type.js';
import { CodeFamille } from '../../beneficiary/types/idp.types.js';
import { buildCodeFamille } from '../../beneficiary/utils/build-idp.js';
import { AgentType, StatutPEC } from '../types/agent.types.js';
import { BackOfficeFrontOffice } from '../types/agent.enum.types.js';

type AgentImportStatus = 'A_IMPORTER' | 'DEJA_PRESENT' | 'BLOQUE';

export interface AgentImportPreviewRow {
  ligneExcel: number;
  matricule: number | null;
  nom: string;
  prenom: string;
  fonction: string;
  statutPEC: string;
  sexe: string;
  categorie: string;
  backOfficeFrontOffice: string;
  codeDirection: string;
  direction: string;
  codeServiceAgence: string;
  serviceAgence: string;
  dateNaissance: string;
  dateEntree: string;
  email: string;
  observation: string;
  statut: AgentImportStatus;
  erreurs: string[];
}

export interface AgentImportPreview {
  sha256: string;
  nomFichier: string;
  resume: {
    total: number;
    aImporter: number;
    dejaPresents: number;
    bloques: number;
  };
  lignes: AgentImportPreviewRow[];
}

export interface AgentImportResult {
  sha256: string;
  crees: number;
  dejaPresents: number;
}

interface AgentImportCandidate {
  preview: AgentImportPreviewRow;
  dateNaissance: Date | null;
  dateEntree: Date | null;
  sexe: 'MASCULIN' | 'FEMININ' | null;
  statutPEC: StatutPEC | null;
  agentType: AgentType | null;
  structureID: string | null;
  serviceID: string | null;
  categorieID: string | null;
  email: string | null;
  observationMatricule: string | null;
}

const REQUIRED_COLUMNS = [
  'IM',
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
];

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function dateText(value: Date | null): string {
  return value ? value.toISOString().slice(0, 10) : '';
}

function parseMatricule(value: unknown): number | null {
  const raw = text(value);
  if (!/^[0-9]+$/.test(raw)) return null;
  const matricule = Number(raw);
  return Number.isSafeInteger(matricule) ? matricule : null;
}

function enumValue<T extends string>(
  value: string,
  values: Record<string, T>,
): T | null {
  return values[normalize(value)] ?? null;
}

const PEC_VALUES: Record<string, StatutPEC> = {
  AGENT: StatutPEC.AGENT,
  'CHEF DE SERVICE': StatutPEC.CHEF_SERVICE,
  'CHEF D AGENCE': StatutPEC.CHEF_AGENCE,
  DIRECTEUR: StatutPEC.DIRECTEUR,
};

const SEX_VALUES: Record<string, 'MASCULIN' | 'FEMININ'> = {
  HOMME: 'MASCULIN',
  FEMME: 'FEMININ',
};

const OFFICE_VALUES: Record<string, BackOfficeFrontOffice> = {
  AGENCE: BackOfficeFrontOffice.AGENCE,
  DIRECTION: BackOfficeFrontOffice.DIRECTION,
  RETRAITE: BackOfficeFrontOffice.RETRAITE,
};

@Injectable()
export class AgentImportUseCase {
  constructor(private readonly prisma: PrismaService) {}

  async preview(buffer: Buffer, fileName: string): Promise<AgentImportPreview> {
    return (await this.analyze(buffer, fileName, this.prisma)).preview;
  }

  async apply(
    buffer: Buffer,
    fileName: string,
    expectedSha256: string,
  ): Promise<AgentImportResult> {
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
      if (analysis.preview.resume.bloques > 0) {
        throw new ConflictException(
          'Les données ou référentiels ont changé depuis la prévisualisation. Relancez l’analyse.',
        );
      }

      let crees = 0;
      let dejaPresents = 0;
      for (const candidate of analysis.candidates) {
        if (candidate.preview.statut === 'DEJA_PRESENT') {
          dejaPresents++;
          continue;
        }

        const personne = await transaction.personne.create({
          data: {
            nom: candidate.preview.nom,
            prenom: candidate.preview.prenom,
            dateNaissance: candidate.dateNaissance,
            sexe: candidate.sexe!,
          },
          select: { id: true },
        });

        await transaction.agent.create({
          data: {
            id: personne.id,
            matricule: candidate.preview.matricule!,
            email: candidate.email,
            observationMatricule: candidate.observationMatricule,
            carteProfessionnellePath: null,
            dateEntree: candidate.dateEntree,
            statutPEC: candidate.statutPEC!,
            agentType: candidate.agentType!,
            structureID: candidate.structureID,
            serviceID: candidate.serviceID,
            fonction: candidate.preview.fonction || null,
            categorieID: candidate.categorieID,
          },
        });

        await transaction.beneficiaire.create({
          data: {
            id: personne.id,
            idp: buildCodeFamille(
              candidate.preview.matricule!,
              CodeFamille.AGENT,
            ),
          },
        });
        crees++;
      }

      return {
        sha256: actualSha256,
        crees,
        dejaPresents,
      };
    });
  }

  private async analyze(
    buffer: Buffer,
    fileName: string,
    client: DbClient,
  ): Promise<{
    preview: AgentImportPreview;
    candidates: AgentImportCandidate[];
  }> {
    let workbook: XLSX.WorkBook;
    try {
      workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    } catch {
      throw new BadRequestException(
        'Le fichier Excel est illisible ou endommagé.',
      );
    }
    if (workbook.SheetNames.length !== 1) {
      throw new BadRequestException(
        'Le fichier agents doit contenir un seul onglet.',
      );
    }
    const worksheet = workbook.Sheets[workbook.SheetNames[0]!];
    if (!worksheet) {
      throw new BadRequestException(
        'Le fichier agents ne contient pas d’onglet lisible.',
      );
    }

    const rows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
      header: 1,
      defval: '',
      raw: true,
      blankrows: true,
    });
    const headers = rows[0]?.map((value) => normalize(text(value))) ?? [];
    const headerIndexes = new Map<string, number>();
    for (const [index, header] of headers.entries()) {
      if (!header) continue;
      if (headerIndexes.has(header)) {
        throw new BadRequestException(
          `L’en-tête « ${text(rows[0]?.[index])} » est dupliqué.`,
        );
      }
      headerIndexes.set(header, index);
    }

    const missingColumns = REQUIRED_COLUMNS.filter(
      (column) => !headerIndexes.has(normalize(column)),
    );
    if (missingColumns.length > 0) {
      throw new BadRequestException(
        `Colonnes manquantes : ${missingColumns.join(', ')}.`,
      );
    }

    const value = (row: unknown[], column: string): unknown =>
      row[headerIndexes.get(normalize(column))!];
    const categories = await client.categorieAgent.findMany({
      select: { codeCategory: true },
    });
    const categoryByKey = new Map(
      categories.map((item) => [
        normalize(item.codeCategory),
        item.codeCategory,
      ]),
    );
    const directions = await client.direction.findMany({
      select: { codeDirection: true, nom: true },
    });
    const directionByKey = new Map(
      directions.map((item) => [normalize(item.codeDirection), item]),
    );
    const agencies = await client.agence.findMany({
      select: { codeAgence: true, nomAgence: true },
    });
    const agencyByKey = new Map(
      agencies.map((item) => [normalize(item.codeAgence), item]),
    );
    const services = await client.service.findMany({
      select: { codeService: true, nom: true, codeDirection: true },
    });
    const serviceByKey = new Map(
      services.map((item) => [normalize(item.codeService), item]),
    );
    const candidates: AgentImportCandidate[] = [];
    for (const [index, row] of rows.slice(1).entries()) {
      if (row.every((cell) => text(cell) === '')) continue;
      const matricule = parseMatricule(value(row, 'IM'));
      const nom = text(value(row, 'Nom Agent'));
      const prenom = text(value(row, 'Prenom Agent'));
      const fonction = text(value(row, 'Fonction'));
      const rawStatut = text(value(row, 'Statut PEC'));
      const rawSexe = text(value(row, 'Sexe'));
      const rawCategorie = text(value(row, 'Catégorie'));
      const rawOffice = text(value(row, 'Back_O & Front_O'));
      const codeDirection = text(value(row, 'Cod_Dir'));
      const directionIsRetMarker = normalize(codeDirection) === 'RET';
      const directionName = text(value(row, 'Direction'));
      const codeServiceAgence = text(value(row, 'Cod_Serv / Cod_Agc'));
      const serviceAgence = text(value(row, 'SERVICE / Agence'));
      const rawDateNaissance = value(row, 'Date_Naissance');
      const rawDateEntree = value(row, 'Date_Entrée');
      const dateNaissance = parseExcelDate(rawDateNaissance);
      const dateEntree = isBlankSpreadsheetDate(rawDateEntree)
        ? null
        : parseExcelDate(rawDateEntree);
      const statutPEC = enumValue(rawStatut, PEC_VALUES);
      const sexe = enumValue(rawSexe, SEX_VALUES);
      const office = enumValue(rawOffice, OFFICE_VALUES);
      const serviceIsDirectionPlaceholder =
        office === BackOfficeFrontOffice.DIRECTION &&
        normalize(codeDirection) !== '' &&
        normalize(codeServiceAgence) === normalize(codeDirection) &&
        normalize(serviceAgence) === '0';
      const erreurs: string[] = [];

      if (matricule === null) erreurs.push('IM doit être un entier positif.');
      if (!nom) erreurs.push('Nom Agent est obligatoire.');
      else if (nom.length > 100)
        erreurs.push('Nom Agent dépasse 100 caractères.');
      if (!prenom) erreurs.push('Prenom Agent est obligatoire.');
      else if (prenom.length > 100)
        erreurs.push('Prenom Agent dépasse 100 caractères.');
      if (!statutPEC) erreurs.push('Statut PEC non reconnu.');
      if (!sexe) erreurs.push('Sexe doit être Homme ou Femme.');
      if (!office) erreurs.push('Back_O & Front_O non reconnu.');
      if (!dateNaissance && !isBlankSpreadsheetDate(rawDateNaissance)) {
        erreurs.push(
          `Date_Naissance invalide${text(rawDateNaissance) ? ` (« ${text(rawDateNaissance)} »)` : ''}.`,
        );
      }
      if (!dateEntree && !isBlankSpreadsheetDate(rawDateEntree)) {
        erreurs.push(
          `Date_Entrée invalide${text(rawDateEntree) ? ` (« ${text(rawDateEntree)} »)` : ''}.`,
        );
      }

      let categorieID: string | null = null;
      if (rawCategorie) {
        categorieID = categoryByKey.get(normalize(rawCategorie)) ?? null;
        if (!categorieID) {
          erreurs.push(
            `Catégorie « ${rawCategorie} » absente des catégories agents.`,
          );
        }
      }

      let structureID: string | null = null;
      let serviceID: string | null = null;
      if (office === BackOfficeFrontOffice.DIRECTION) {
        const direction = directionByKey.get(normalize(codeDirection));
        if (!direction) {
          erreurs.push(
            directionIsRetMarker
              ? '« RET » est un indicateur, pas un code direction valide.'
              : `Code direction « ${codeDirection} » introuvable.`,
          );
        } else {
          structureID = direction.codeDirection;
          if (
            directionName &&
            normalize(directionName) !== normalize(direction.nom)
          ) {
            erreurs.push(
              'Le nom de la direction ne correspond pas à son code.',
            );
          }
        }
        if (
          statutPEC !== StatutPEC.DIRECTEUR &&
          !serviceIsDirectionPlaceholder &&
          codeServiceAgence
        ) {
          const service = serviceByKey.get(normalize(codeServiceAgence));
          if (!service) {
            erreurs.push(`Code service « ${codeServiceAgence} » introuvable.`);
          } else {
            if (structureID && service.codeDirection !== structureID) {
              erreurs.push(
                'Le service ne dépend pas de la direction indiquée.',
              );
            }
            if (
              serviceAgence &&
              normalize(serviceAgence) !== normalize(service.nom)
            ) {
              erreurs.push('Le nom du service ne correspond pas à son code.');
            }
            serviceID = service.codeService;
          }
        }
      } else if (office === BackOfficeFrontOffice.AGENCE) {
        const agency = agencyByKey.get(normalize(codeServiceAgence));
        if (!agency) {
          erreurs.push(`Code agence « ${codeServiceAgence} » introuvable.`);
        } else {
          structureID = agency.codeAgence;
          if (
            serviceAgence &&
            normalize(serviceAgence) !== normalize(agency.nomAgence) &&
            normalize(serviceAgence) !==
              normalize(`${agency.codeAgence} ${agency.nomAgence}`)
          ) {
            erreurs.push('Le nom de l’agence ne correspond pas à son code.');
          }
        }
      }

      const email = text(value(row, 'Email')) || null;
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        erreurs.push('Email invalide.');
      }
      const observation = text(value(row, 'ObsIM')) || null;
      const ligneExcel: AgentImportPreviewRow = {
        ligneExcel: index + 2,
        matricule,
        nom,
        prenom,
        fonction,
        statutPEC: rawStatut,
        sexe: rawSexe,
        categorie: rawCategorie,
        backOfficeFrontOffice: rawOffice,
        codeDirection,
        direction: directionName,
        codeServiceAgence: serviceIsDirectionPlaceholder
          ? ''
          : codeServiceAgence,
        serviceAgence: serviceIsDirectionPlaceholder ? '' : serviceAgence,
        dateNaissance: dateText(dateNaissance),
        dateEntree: dateText(dateEntree),
        email: email ?? '',
        observation: observation ?? '',
        statut: erreurs.length > 0 ? 'BLOQUE' : 'A_IMPORTER',
        erreurs,
      };
      candidates.push({
        preview: ligneExcel,
        dateNaissance,
        dateEntree,
        sexe,
        statutPEC,
        agentType:
          office === BackOfficeFrontOffice.RETRAITE
            ? AgentType.AGENT_RETRAITE
            : office
              ? AgentType.AGENT_ACTIF
              : null,
        structureID,
        serviceID,
        categorieID,
        email,
        observationMatricule: observation,
      });
    }

    if (candidates.length === 0) {
      throw new BadRequestException('Aucune ligne agent trouvée.');
    }
    const matricules = [
      ...new Set(
        candidates
          .map(({ preview }) => preview.matricule)
          .filter((matricule): matricule is number => matricule !== null),
      ),
    ];
    const idps = matricules.map((matricule) =>
      buildCodeFamille(matricule, CodeFamille.AGENT),
    );
    const [existingAgents, existingBeneficiaries] =
      matricules.length > 0
        ? await Promise.all([
            client.agent.findMany({
              where: { matricule: { in: matricules } },
              select: { matricule: true },
            }),
            client.beneficiaire.findMany({
              where: { idp: { in: idps } },
              select: { idp: true },
            }),
          ])
        : [[], []];
    const existingMatricules = new Set(
      existingAgents.map(({ matricule }) => matricule),
    );
    const existingIdps = new Set(existingBeneficiaries.map(({ idp }) => idp));

    const matriculeGroups = new Map<number, AgentImportCandidate[]>();
    for (const candidate of candidates) {
      const matricule = candidate.preview.matricule;
      if (matricule === null) continue;
      const group = matriculeGroups.get(matricule) ?? [];
      group.push(candidate);
      matriculeGroups.set(matricule, group);
    }
    for (const [matricule, group] of matriculeGroups) {
      if (group.length > 1) {
        for (const candidate of group) {
          candidate.preview.erreurs.push(
            `IM ${matricule} apparaît plusieurs fois dans le fichier.`,
          );
          candidate.preview.statut = 'BLOQUE';
        }
      }
    }
    for (const candidate of candidates) {
      if (
        candidate.preview.matricule !== null &&
        !existingMatricules.has(candidate.preview.matricule) &&
        existingIdps.has(
          buildCodeFamille(candidate.preview.matricule, CodeFamille.AGENT),
        ) &&
        candidate.preview.statut !== 'BLOQUE'
      ) {
        candidate.preview.erreurs.push(
          'L’IDP de l’agent existe déjà pour une autre personne.',
        );
        candidate.preview.statut = 'BLOQUE';
      }
      if (
        candidate.preview.statut !== 'BLOQUE' &&
        candidate.preview.matricule !== null &&
        existingMatricules.has(candidate.preview.matricule)
      ) {
        candidate.preview.statut = 'DEJA_PRESENT';
      }
    }

    const lignes = candidates.map(({ preview }) => preview);
    const aImporter = lignes.filter(
      ({ statut }) => statut === 'A_IMPORTER',
    ).length;
    const dejaPresents = lignes.filter(
      ({ statut }) => statut === 'DEJA_PRESENT',
    ).length;
    const bloques = lignes.filter(({ statut }) => statut === 'BLOQUE').length;
    return {
      preview: {
        sha256: sha256(buffer),
        nomFichier: fileName,
        resume: {
          total: lignes.length,
          aImporter,
          dejaPresents,
          bloques,
        },
        lignes,
      },
      candidates,
    };
  }
}
