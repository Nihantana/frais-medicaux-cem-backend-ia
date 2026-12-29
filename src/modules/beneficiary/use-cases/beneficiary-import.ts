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
import type { DbClient } from '../../../infrastructure/prisma/db-client.type.js';
import { FileStorageService } from '../../../infrastructure/storage/file-storage.service.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { CodeFamille } from '../types/idp.types.js';

type ImportStatus = 'A_IMPORTER' | 'DEJA_PRESENT' | 'BLOQUE';
type PhotoStatus = 'TROUVEE' | 'ABSENTE' | 'NOM_ABSENT' | 'AMBIGUE';
type SexeValue = 'MASCULIN' | 'FEMININ';

export interface BeneficiaryImportPreviewRow {
  ligneExcel: number;
  idp: string;
  nom: string;
  prenom: string;
  codeFamille: string;
  matricule: number | null;
  nomAgent: string;
  fonction: string;
  direction: string;
  serviceAgence: string;
  dateNaissance: string;
  sexe: string;
  observation: string;
  nomSurLaPhoto: string;
  photo: PhotoStatus;
  statut: ImportStatus;
  erreurs: string[];
}

export interface BeneficiaryImportPreview {
  sha256: string;
  nomFichier: string;
  resume: {
    total: number;
    aImporter: number;
    dejaPresents: number;
    bloques: number;
    photosTrouvees: number;
    photosAAssocier: number;
    observationsAAssocier: number;
  };
  lignes: BeneficiaryImportPreviewRow[];
}

export interface BeneficiaryImportResult {
  sha256: string;
  crees: number;
  dejaPresents: number;
  photosAssociees: number;
  observationsMisesAJour: number;
}

interface IdpParts {
  matricule: number;
  suffixe: string;
  rang: number;
}

interface ImportCandidate {
  preview: BeneficiaryImportPreviewRow;
  idp: string;
  matricule: number | null;
  codeFamille: CodeFamille | null;
  idpParts: IdpParts | null;
  dateNaissance: Date | null;
  sexe: SexeValue | null;
  observationIDP: string | null;
  photoPath: string | null;
  personneId: number | null;
  photoPathExistant: string | null;
  observationExistante: string | null;
  dejaPresent: boolean;
}

const REQUIRED_COLUMNS = [
  'IDP',
  'Nom Bénéficiaire',
  'Prénom Bénéficiaire',
  'Code_Fam',
  'Né(e) le',
  'Sexe',
  'IM',
];

const FAMILY_VALUES: Record<string, CodeFamille> = {
  AGENT: CodeFamille.AGENT,
  AGT: CodeFamille.AGENT,
  CONJOINT: CodeFamille.CONJOINT,
  CJT: CodeFamille.CONJOINT,
  ENFANT: CodeFamille.ENFANT,
  EFT: CodeFamille.ENFANT,
};

const FAMILY_SUFFIX: Record<CodeFamille, string> = {
  [CodeFamille.AGENT]: 'AGT',
  [CodeFamille.CONJOINT]: 'CJT',
  [CodeFamille.ENFANT]: 'EFT',
};

const SEX_VALUES: Record<string, SexeValue> = {
  MASCULIN: 'MASCULIN',
  HOMME: 'MASCULIN',
  FEMININ: 'FEMININ',
  FEMME: 'FEMININ',
};

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function dateText(value: Date | null): string {
  return value ? value.toISOString().slice(0, 10) : '';
}

function photoFileName(idp: string, nom: string, prenom: string): string {
  const cleanIdp = idp.trim().toLocaleUpperCase('fr-FR');
  const cleanNom = nom.trim().replace(/\s+/g, ' ').toLocaleUpperCase('fr-FR');
  const cleanPrenom = prenom.trim().replace(/\s+/g, ' ');
  if (!cleanIdp || !cleanNom) return '';
  return `${cleanIdp}_${cleanNom}${cleanPrenom ? ` ${cleanPrenom}` : ''}`;
}

function parseMatricule(value: unknown): number | null {
  const raw = text(value);
  if (!/^[0-9]+$/.test(raw)) return null;
  const matricule = Number(raw);
  return Number.isSafeInteger(matricule) && matricule > 0 ? matricule : null;
}

function parseIdp(value: string): IdpParts | null {
  const match = value.match(/^([0-9]+)(AGT|CJT|EFT)([0-9]{2})$/i);
  if (!match) return null;
  const matricule = Number(match[1]);
  const rang = Number(match[3]);
  return Number.isSafeInteger(matricule) && rang > 0
    ? { matricule, suffixe: match[2]!.toUpperCase(), rang }
    : null;
}

function isMatchingBeneficiary(
  existing: {
    personne: {
      agent: { matricule: number } | null;
      familleAgent: {
        agentMatricule: number;
        conjoint: { id: number } | null;
        enfant: { id: number } | null;
      } | null;
    };
  },
  codeFamille: CodeFamille,
  matricule: number,
): boolean {
  const { agent, familleAgent } = existing.personne;
  const existingCodeFamille = agent
    ? CodeFamille.AGENT
    : familleAgent?.conjoint
      ? CodeFamille.CONJOINT
      : familleAgent?.enfant
        ? CodeFamille.ENFANT
        : null;
  const existingMatricule = agent?.matricule ?? familleAgent?.agentMatricule;
  return existingCodeFamille === codeFamille && existingMatricule === matricule;
}

@Injectable()
export class BeneficiaryImportUseCase {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fileStorage: FileStorageService,
  ) {}

  async preview(
    buffer: Buffer,
    fileName: string,
  ): Promise<BeneficiaryImportPreview> {
    return (await this.analyze(buffer, fileName, this.prisma)).preview;
  }

  async apply(
    buffer: Buffer,
    fileName: string,
    expectedSha256: string,
  ): Promise<BeneficiaryImportResult> {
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
      let photosAssociees = 0;
      let observationsMisesAJour = 0;
      for (const candidate of analysis.candidates) {
        if (candidate.dejaPresent) {
          dejaPresents++;
          if (
            candidate.observationIDP &&
            candidate.observationIDP !== candidate.observationExistante
          ) {
            await transaction.beneficiaire.update({
              where: { idp: candidate.idp },
              data: { observationIDP: candidate.observationIDP },
            });
            observationsMisesAJour++;
          }
          if (
            candidate.photoPath &&
            !candidate.photoPathExistant &&
            candidate.personneId !== null
          ) {
            if (candidate.codeFamille === CodeFamille.AGENT) {
              await transaction.agent.update({
                where: { matricule: candidate.matricule! },
                data: { carteProfessionnellePath: candidate.photoPath },
              });
            } else {
              await transaction.familleAgent.update({
                where: { id: candidate.personneId },
                data: { carteSocialePath: candidate.photoPath },
              });
            }
            photosAssociees++;
          }
          continue;
        }

        if (
          candidate.codeFamille === CodeFamille.AGENT &&
          candidate.personneId !== null
        ) {
          await transaction.beneficiaire.create({
            data: {
              id: candidate.personneId,
              idp: candidate.idp,
              observationIDP: candidate.observationIDP,
            },
          });
          if (candidate.photoPath && !candidate.photoPathExistant) {
            await transaction.agent.update({
              where: { matricule: candidate.matricule! },
              data: { carteProfessionnellePath: candidate.photoPath },
            });
            photosAssociees++;
          }
          crees++;
          continue;
        }

        if (candidate.personneId !== null) {
          await transaction.beneficiaire.create({
            data: {
              id: candidate.personneId,
              idp: candidate.idp,
              observationIDP: candidate.observationIDP,
            },
          });
          if (candidate.photoPath && !candidate.photoPathExistant) {
            await transaction.familleAgent.update({
              where: { id: candidate.personneId },
              data: { carteSocialePath: candidate.photoPath },
            });
            photosAssociees++;
          }
          crees++;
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

        const familleAgentData = {
          id: personne.id,
          agentMatricule: candidate.matricule!,
          carteSocialePath: candidate.photoPath,
          rangConjoint:
            candidate.codeFamille === CodeFamille.CONJOINT
              ? candidate.idpParts!.rang
              : null,
          rangEnfant:
            candidate.codeFamille === CodeFamille.ENFANT
              ? candidate.idpParts!.rang
              : null,
        };
        if (candidate.codeFamille === CodeFamille.CONJOINT) {
          await transaction.conjoint.create({
            data: { familleAgent: { create: familleAgentData } },
          });
        } else {
          await transaction.enfant.create({
            data: { familleAgent: { create: familleAgentData } },
          });
        }

        await transaction.beneficiaire.create({
          data: {
            id: personne.id,
            idp: candidate.idp,
            observationIDP: candidate.observationIDP,
          },
        });
        if (candidate.photoPath) photosAssociees++;
        crees++;
      }

      return {
        sha256: actualSha256,
        crees,
        dejaPresents,
        photosAssociees,
        observationsMisesAJour,
      };
    });
  }

  private async analyze(
    buffer: Buffer,
    fileName: string,
    client: DbClient,
  ): Promise<{
    preview: BeneficiaryImportPreview;
    candidates: ImportCandidate[];
  }> {
    const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    const sheetName =
      workbook.SheetNames.find((name) => normalize(name) === 'BASE IDP') ??
      (workbook.SheetNames.length === 1 ? workbook.SheetNames[0] : undefined);
    if (!sheetName) {
      throw new BadRequestException(
        'Le classeur doit contenir un onglet nommé « Base IDP ».',
      );
    }

    const sheet = workbook.Sheets[sheetName];
    if (!sheet) {
      throw new BadRequestException('Le classeur ne contient aucune feuille.');
    }
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
      raw: true,
    });
    if (rows.length < 2) {
      throw new BadRequestException(
        'Le classeur doit contenir une ligne d’en-têtes et au moins une donnée.',
      );
    }

    const headerIndexes = new Map<string, number>();
    rows[0]!.forEach((header, index) => {
      const key = normalize(text(header));
      if (key && !headerIndexes.has(key)) headerIndexes.set(key, index);
    });
    const missingColumns = REQUIRED_COLUMNS.filter(
      (column) => !headerIndexes.has(normalize(column)),
    );
    if (missingColumns.length > 0) {
      throw new BadRequestException(
        `Colonnes manquantes : ${missingColumns.join(', ')}.`,
      );
    }

    const value = (row: unknown[], column: string): unknown => {
      const index = headerIndexes.get(normalize(column));
      return index === undefined ? '' : row[index];
    };

    const candidates: ImportCandidate[] = [];
    for (const [index, row] of rows.slice(1).entries()) {
      if (row.every((cell) => text(cell) === '')) continue;
      const idp = text(value(row, 'IDP'));
      const nom = text(value(row, 'Nom Bénéficiaire'));
      const prenom = text(value(row, 'Prénom Bénéficiaire'));
      const rawCodeFamille = text(value(row, 'Code_Fam'));
      const rawDateNaissance = value(row, 'Né(e) le');
      const rawSexe = text(value(row, 'Sexe'));
      const matricule = parseMatricule(value(row, 'IM'));
      const idpParts = parseIdp(idp);
      const codeFamille = FAMILY_VALUES[normalize(rawCodeFamille)] ?? null;
      const dateNaissance = isBlankSpreadsheetDate(rawDateNaissance)
        ? null
        : parseExcelDate(rawDateNaissance);
      const sexe = SEX_VALUES[normalize(rawSexe)] ?? null;
      const observationIDP = text(value(row, 'Obs IDP')) || null;
      const photoName =
        text(value(row, 'Nom sur la photo')) || photoFileName(idp, nom, prenom);
      const erreurs: string[] = [];

      if (!idp) erreurs.push('IDP est obligatoire.');
      else if (!idpParts) erreurs.push('Format IDP invalide.');
      if (matricule === null) erreurs.push('IM doit être un entier positif.');
      if (!codeFamille) erreurs.push('Code_Fam non reconnu.');
      if (!nom) erreurs.push('Nom Bénéficiaire est obligatoire.');
      else if (nom.length > 100) {
        erreurs.push('Nom Bénéficiaire dépasse 100 caractères.');
      }
      if (prenom.length > 100) {
        erreurs.push('Prénom Bénéficiaire dépasse 100 caractères.');
      }
      if (!sexe) erreurs.push('Sexe doit être Masculin ou Féminin.');
      if (!dateNaissance && !isBlankSpreadsheetDate(rawDateNaissance)) {
        erreurs.push('Date de naissance invalide.');
      }
      if (matricule !== null && codeFamille !== null && idpParts !== null) {
        const expectedIdp =
          `${String(matricule).padStart(3, '0')}` +
          `${FAMILY_SUFFIX[codeFamille]}${String(idpParts.rang).padStart(2, '0')}`;
        if (
          idpParts.matricule !== matricule ||
          idp.toUpperCase() !== expectedIdp
        ) {
          erreurs.push('IM ne correspond pas au matricule intégré dans l’IDP.');
        }
        if (idpParts.suffixe !== FAMILY_SUFFIX[codeFamille]) {
          erreurs.push('Code_Fam ne correspond pas au suffixe de l’IDP.');
        }
        if (codeFamille === CodeFamille.AGENT && idpParts.rang !== 1) {
          erreurs.push('Un IDP Agent doit se terminer par AGT01.');
        }
      }

      const preview: BeneficiaryImportPreviewRow = {
        ligneExcel: index + 2,
        idp,
        nom,
        prenom,
        codeFamille: rawCodeFamille,
        matricule,
        nomAgent: text(value(row, 'NOM et PRENOM AGENT')),
        fonction: text(value(row, 'Fonction')),
        direction: text(value(row, 'Direction')),
        serviceAgence: text(value(row, 'SERVICE / Agence')),
        dateNaissance: dateText(dateNaissance),
        sexe: rawSexe,
        observation: observationIDP ?? '',
        nomSurLaPhoto: photoName,
        photo: photoName ? 'ABSENTE' : 'NOM_ABSENT',
        statut: erreurs.length > 0 ? 'BLOQUE' : 'A_IMPORTER',
        erreurs,
      };
      candidates.push({
        preview,
        idp,
        matricule,
        codeFamille,
        idpParts,
        dateNaissance,
        sexe,
        observationIDP,
        photoPath: null,
        personneId: null,
        photoPathExistant: null,
        observationExistante: null,
        dejaPresent: false,
      });
    }

    if (candidates.length === 0) {
      throw new BadRequestException('Aucune ligne bénéficiaire à analyser.');
    }

    const idpCounts = new Map<string, number>();
    for (const candidate of candidates) {
      const key = candidate.idp.toUpperCase();
      idpCounts.set(key, (idpCounts.get(key) ?? 0) + 1);
    }
    for (const candidate of candidates) {
      if ((idpCounts.get(candidate.idp.toUpperCase()) ?? 0) > 1) {
        candidate.preview.erreurs.push(
          `IDP « ${candidate.idp} » apparaît plusieurs fois dans le fichier.`,
        );
        candidate.preview.statut = 'BLOQUE';
      }
    }

    const matricules = [
      ...new Set(
        candidates
          .map((candidate) => candidate.matricule)
          .filter((matricule): matricule is number => matricule !== null),
      ),
    ];
    const idps = [
      ...new Set(candidates.map((candidate) => candidate.idp).filter(Boolean)),
    ];
    const [agents, existingBeneficiaries] = await Promise.all([
      client.agent.findMany({
        where: { matricule: { in: matricules } },
        select: {
          id: true,
          matricule: true,
          carteProfessionnellePath: true,
          personne: { select: { nom: true, prenom: true } },
        },
      }),
      client.beneficiaire.findMany({
        where: { idp: { in: idps } },
        select: {
          id: true,
          idp: true,
          observationIDP: true,
          personne: {
            select: {
              agent: { select: { matricule: true } },
              familleAgent: {
                select: {
                  agentMatricule: true,
                  carteSocialePath: true,
                  conjoint: { select: { id: true } },
                  enfant: { select: { id: true } },
                },
              },
            },
          },
        },
      }),
    ]);
    const agentByMatricule = new Map(
      agents.map((agent) => [agent.matricule, agent]),
    );
    const beneficiaryByIdp = new Map(
      existingBeneficiaries.map((beneficiary) => [
        beneficiary.idp,
        beneficiary,
      ]),
    );
    const familyRankFilters: Prisma.FamilleAgentWhereInput[] = [];
    for (const candidate of candidates) {
      if (
        candidate.matricule === null ||
        candidate.idpParts === null ||
        candidate.codeFamille === null ||
        candidate.codeFamille === CodeFamille.AGENT ||
        beneficiaryByIdp.has(candidate.idp)
      ) {
        continue;
      }
      familyRankFilters.push(
        candidate.codeFamille === CodeFamille.CONJOINT
          ? {
              agentMatricule: candidate.matricule,
              rangConjoint: candidate.idpParts.rang,
            }
          : {
              agentMatricule: candidate.matricule,
              rangEnfant: candidate.idpParts.rang,
            },
      );
    }
    const existingFamilyMembers =
      familyRankFilters.length > 0
        ? await client.familleAgent.findMany({
            where: { OR: familyRankFilters },
            select: {
              id: true,
              agentMatricule: true,
              rangConjoint: true,
              rangEnfant: true,
              carteSocialePath: true,
              conjoint: { select: { id: true } },
              enfant: { select: { id: true } },
              personne: {
                select: {
                  nom: true,
                  prenom: true,
                  dateNaissance: true,
                  sexe: true,
                  beneficiaire: { select: { idp: true } },
                },
              },
            },
          })
        : [];

    const professionalPhotoNames = candidates
      .filter(
        (candidate) =>
          candidate.preview.nomSurLaPhoto &&
          candidate.codeFamille === CodeFamille.AGENT,
      )
      .map((candidate) => candidate.preview.nomSurLaPhoto);
    const socialPhotoNames = candidates
      .filter(
        (candidate) =>
          candidate.preview.nomSurLaPhoto &&
          candidate.codeFamille !== null &&
          candidate.codeFamille !== CodeFamille.AGENT,
      )
      .map((candidate) => candidate.preview.nomSurLaPhoto);
    const [professionalPhotos, socialPhotos] = await Promise.all([
      this.fileStorage.findImagesByNames(
        professionalPhotoNames,
        'carteProfessionnelle',
      ),
      this.fileStorage.findImagesByNames(socialPhotoNames, 'carteSociale'),
    ]);

    for (const candidate of candidates) {
      const { preview } = candidate;
      if (preview.statut === 'BLOQUE') continue;
      const codeFamille = candidate.codeFamille!;
      const matricule = candidate.matricule!;
      const agent = agentByMatricule.get(matricule);
      if (!agent) {
        preview.erreurs.push(
          `Agent titulaire IM « ${matricule} » introuvable. Importez d’abord les agents.`,
        );
        preview.statut = 'BLOQUE';
        continue;
      }

      const photoMatches =
        codeFamille === CodeFamille.AGENT
          ? (professionalPhotos.get(preview.nomSurLaPhoto) ?? [])
          : (socialPhotos.get(preview.nomSurLaPhoto) ?? []);
      if (photoMatches.length > 1) {
        preview.photo = 'AMBIGUE';
        preview.erreurs.push(
          `Plusieurs fichiers image correspondent à « ${preview.nomSurLaPhoto} ».`,
        );
        preview.statut = 'BLOQUE';
        continue;
      }
      candidate.photoPath = photoMatches[0] ?? null;
      preview.photo = candidate.photoPath
        ? 'TROUVEE'
        : preview.nomSurLaPhoto
          ? 'ABSENTE'
          : 'NOM_ABSENT';

      const existing = beneficiaryByIdp.get(candidate.idp);
      if (existing) {
        if (!isMatchingBeneficiary(existing, codeFamille, matricule)) {
          preview.erreurs.push(
            `IDP « ${candidate.idp} » est déjà lié à un autre bénéficiaire.`,
          );
          preview.statut = 'BLOQUE';
          continue;
        }
        candidate.dejaPresent = true;
        candidate.personneId = existing.id;
        candidate.observationExistante = existing.observationIDP;
        candidate.photoPathExistant =
          codeFamille === CodeFamille.AGENT
            ? agent.carteProfessionnellePath
            : (existing.personne.familleAgent?.carteSocialePath ?? null);
        preview.statut = 'DEJA_PRESENT';
      } else {
        if (codeFamille === CodeFamille.AGENT) {
          candidate.personneId = agent.id;
          candidate.photoPathExistant = agent.carteProfessionnellePath;
        } else {
          const familyMember = existingFamilyMembers.find(
            (member) =>
              member.agentMatricule === matricule &&
              (codeFamille === CodeFamille.CONJOINT
                ? member.rangConjoint === candidate.idpParts!.rang
                : member.rangEnfant === candidate.idpParts!.rang),
          );
          if (familyMember) {
            const correctType =
              codeFamille === CodeFamille.CONJOINT
                ? familyMember.conjoint !== null &&
                  familyMember.enfant === null
                : familyMember.enfant !== null &&
                  familyMember.conjoint === null;
            const sameIdentity =
              familyMember.personne.nom === preview.nom &&
              familyMember.personne.prenom === preview.prenom &&
              familyMember.personne.sexe === candidate.sexe &&
              (familyMember.personne.dateNaissance === null ||
              candidate.dateNaissance === null
                ? familyMember.personne.dateNaissance ===
                  candidate.dateNaissance
                : familyMember.personne.dateNaissance
                      .toISOString()
                      .slice(0, 10) ===
                  candidate.dateNaissance.toISOString().slice(0, 10));
            const existingIdp = familyMember.personne.beneficiaire?.idp;
            if (!correctType) {
              preview.erreurs.push(
                `Le rang ${candidate.idpParts!.rang} de l’agent ${matricule} est déjà occupé par une structure familiale incompatible.`,
              );
              preview.statut = 'BLOQUE';
              continue;
            }
            if (existingIdp) {
              preview.erreurs.push(
                `Le rang ${candidate.idpParts!.rang} de l’agent ${matricule} est déjà lié à l’IDP « ${existingIdp} ».`,
              );
              preview.statut = 'BLOQUE';
              continue;
            }
            if (!sameIdentity) {
              preview.erreurs.push(
                `Le rang ${candidate.idpParts!.rang} de l’agent ${matricule} correspond à une personne dont l’identité diffère de la ligne importée.`,
              );
              preview.statut = 'BLOQUE';
              continue;
            }
            candidate.personneId = familyMember.id;
            candidate.photoPathExistant = familyMember.carteSocialePath;
          }
        }
        preview.statut = 'A_IMPORTER';
      }
    }

    const lignes = candidates.map((candidate) => candidate.preview);
    return {
      preview: {
        sha256: sha256(buffer),
        nomFichier: fileName,
        resume: {
          total: lignes.length,
          aImporter: lignes.filter((row) => row.statut === 'A_IMPORTER').length,
          dejaPresents: lignes.filter((row) => row.statut === 'DEJA_PRESENT')
            .length,
          bloques: lignes.filter((row) => row.statut === 'BLOQUE').length,
          photosTrouvees: lignes.filter((row) => row.photo === 'TROUVEE')
            .length,
          photosAAssocier: candidates.filter(
            (candidate) =>
              candidate.preview.statut !== 'BLOQUE' &&
              candidate.photoPath !== null &&
              candidate.photoPathExistant === null,
          ).length,
          observationsAAssocier: candidates.filter(
            (candidate) =>
              candidate.preview.statut === 'DEJA_PRESENT' &&
              candidate.observationIDP !== null &&
              candidate.observationIDP !== candidate.observationExistante,
          ).length,
        },
        lignes,
      },
      candidates,
    };
  }
}
