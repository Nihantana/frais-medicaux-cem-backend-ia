import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../../../generated/prisma/client.js';
import {
  AgentType,
  AgentConcerne,
  RegimeActe,
  StatutFacture,
  TypeRegle,
  TypeMouvement,
  TypeConsommationT6,
  UnitePlafond,
} from '../../../../generated/prisma/enums.js';
import { PrismaService } from '../../../../infrastructure/prisma/prisma.service.js';
import { RegleService } from '../../../regles-prise-en-charge/regle.service.js';
import {
  FactureCalculService,
  type CalculLigneFacture,
} from '../../shared/facture-calcul.service.js';
import { FacturePermissionsService } from '../../shared/facture-permissions.service.js';
import { MouvementFactureService } from '../../shared/mouvement-facture.service.js';
import { SuiviService } from '../../suivi/suivi.service.js';
import { ActionFacture } from '../../shared/action-facture.js';
import { FactureWorkflowService } from '../workflow/facture-workflow.service.js';
import { FactureClotureService } from '../../shared/facture-cloture.service.js';
import type { ActeurFacture } from '../globale/facture-globale.service.js';
import type { DbClient } from '../../../../infrastructure/prisma/db-client.type.js';
import type {
  AffecterRetenueDto,
  CreerFactureIndividuelleDto,
  ModifierFactureIndividuelleDto,
  PropositionDepassementDto,
} from '../../dtos/facture-individuelle.dto.js';
import type { DetailConsommationT6Dto } from '../../dtos/consommation-t6.dto.js';
import { VerificationFactureService } from '../../../verification-facture/verification-facture.service.js';
import { PlafondResolutionService } from '../../../plafond/plafond-resolution.service.js';
import { FactureActualisationGateway } from '../../shared/facture-actualisation.gateway.js';

export interface LigneFactureCalculee {
  id: number;
  numLigne: number;
  libelle: string;
  dateActe: string;
  dateSaisie: string;
  idp: string;
  nomPrenomBeneficiaire: string;
  codeFam: 'AGT' | 'CJT' | 'EFT' | null;
  obsIdp: string | null;
  im: number | null;
  nomPrenomAgent: string | null;
  codeDirection: string | null;
  categorieAgent: string | null;
  agentType: AgentType | null;
  acte: { id: number; code: string; nom: string };
  montantActe: string;
  montantDepassementActe: string;
  montantDepassementPlafond: string;
  observationDepassement: string | null;
  tauxCem: string;
  montantCemIntegral: string;
  montantCem: string;
  montantAgent: string;
  montantDepassement: string;
  totalChargeAgent: string;
  consommation: ConsommationT6Lue | null;
  numPec: number | null;
  refPaie: string | null;
  moisAffectation: string | null;
  avertissements: string[];
}

export interface ConsommationT6Lue {
  type: TypeConsommationT6;
  quantite: string | null;
  posologie: string | null;
  medicament: {
    id: number;
    nom: string;
    sourceId: string | null;
    rxcui: string | null;
    substanceActive: string | null;
    source: string;
    statut: string;
  } | null;
  lunettes: {
    typeVerre: string | null;
    monture: string | null;
    sphereOD: string | null;
    cylindreOD: string | null;
    axeOD: number | null;
    sphereOG: string | null;
    cylindreOG: string | null;
    axeOG: number | null;
  } | null;
  description: string | null;
}

export interface ControleTotaux {
  nombreLignes: number;
  concordant: boolean;
  sommes: {
    montantActe: string;
    montantCemIntegral: string;
    depassement: string;
  };
  facture: {
    montantTotal: string;
    total100Cem: string;
    totalDepassement: string;
  };
  ecarts: {
    montantActe: string;
    montantCemIntegral: string;
    depassement: string;
  };
}

export type RapprochementFacture =
  | { statut: 'CONFORME'; controle: ControleTotaux }
  | { statut: 'ECART'; controle: ControleTotaux }
  | { statut: 'INCOMPLET'; controle?: ControleTotaux };

export type StatutRapprochementFacture = RapprochementFacture['statut'];

export interface TotauxLignesFacture {
  montantActe: string;
  montantCemIntegral: string;
  montantCem: string;
  montantAgent: string;
  montantDepassement: string;
  totalChargeAgent: string;
}

@Injectable()
export class FactureIndividuelleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly regles: RegleService,
    private readonly calcul: FactureCalculService,
    private readonly permissions: FacturePermissionsService,
    private readonly mouvements: MouvementFactureService,
    private readonly suivi: SuiviService,
    private readonly workflow: FactureWorkflowService,
    private readonly verification: VerificationFactureService,
    private readonly plafonds: PlafondResolutionService,
    private readonly cloture: FactureClotureService = new FactureClotureService(),
    @Optional()
    private readonly actualisation?: FactureActualisationGateway,
  ) {}

  async creer(
    idFacture: number,
    acteur: ActeurFacture,
    donnees: CreerFactureIndividuelleDto,
  ): Promise<LigneFactureCalculee> {
    this.permissions.verifier(
      ActionFacture.SUIVI_CREER,
      '',
      acteur.permissions,
    );
    const ligne = await this.avecRetryNumLigne(() =>
      this.prisma.$transaction((tx) =>
        this.creerDansTransaction(tx, idFacture, acteur, donnees),
      ),
    );
    this.actualisation?.publier({
      factureId: idFacture,
      statut: StatutFacture.ENREGISTREE,
    });
    return ligne;
  }

  async modifier(
    idFacture: number,
    ligneId: number,
    acteur: ActeurFacture,
    donnees: ModifierFactureIndividuelleDto,
  ): Promise<LigneFactureCalculee> {
    this.permissions.verifier(
      ActionFacture.SUIVI_MODIFIER,
      '',
      acteur.permissions,
    );
    const ligneModifiee = await this.prisma.$transaction(async (tx) => {
      const ligne = await tx.factureIndividuelle.findFirst({
        where: { id: ligneId, factureGlobaleId: idFacture },
        include: { factureGlobale: true },
      });
      if (ligne === null)
        throw new NotFoundException(
          `La ligne ${ligneId} est introuvable dans la facture ${idFacture}.`,
        );
      this.cloture.verifierNonCloturee(ligne.factureGlobale.dateCloture);
      this.workflow.verifierEditionLigne(ligne.factureGlobale.statut);
      if (Object.keys(donnees).length === 0)
        throw new BadRequestException(
          'Au moins un champ doit être fourni pour modifier la ligne.',
        );
      const beneficiaire =
        donnees.idp === undefined
          ? await tx.beneficiaire.findUnique({
              where: { id: ligne.beneficiaireId },
              select: { idp: true },
            })
          : null;
      if (donnees.idp === undefined && beneficiaire === null) {
        throw new NotFoundException(
          `Le bénéficiaire ${ligne.beneficiaireId} est introuvable.`,
        );
      }
      const idp = donnees.idp ?? beneficiaire?.idp;
      if (idp === undefined) {
        throw new NotFoundException(
          `Le bénéficiaire ${ligne.beneficiaireId} est introuvable.`,
        );
      }
      const acteId = donnees.acteId ?? ligne.acteId;
      const dateActe =
        donnees.dateActe ?? ligne.dateActe.toISOString().slice(0, 10);
      const contexte = await this.resoudreContexte(
        tx,
        idFacture,
        idp,
        acteId,
        dateActe,
      );
      const montantActe = donnees.montantActe ?? ligne.montantActe;
      const depassements = await this.calculerDepassementsAutomatiques(
        tx,
        contexte.beneficiaireId,
        contexte.acte,
        dateActe,
        donnees.montantActe ?? ligne.montantActe,
        donnees.montantDepassementActe,
        donnees.montantDepassementPlafond,
        ligne.id,
      );
      const depActe = depassements.depassementActe;
      const depPlafond = depassements.depassementPlafond;
      const calcule = this.calcul.calculerLigne(
        montantActe,
        depActe,
        depPlafond,
        contexte.regle,
        donnees.montantCemIntegral ?? ligne.montantCemIntegral,
      );
      await this.enregistrerModificationFacture(
        tx,
        idFacture,
        acteur,
        ligne.factureGlobale.statut,
        `Modification de la ligne ${ligne.numLigne}.`,
      );
      const updated = await tx.factureIndividuelle.update({
        where: { id: ligneId },
        data: {
          libelle: donnees.libelle,
          dateActe: convertirDate(dateActe),
          acteId,
          beneficiaireId: contexte.beneficiaireId,
          montantActe: calcule.montantActe,
          montantDepassementActe: calcule.montantDepassementActe,
          montantDepassementPlafond: calcule.montantDepassementPlafond,
          observationDepassement: donnees.observationDepassement,
          refPaie:
            donnees.refPaie === undefined
              ? undefined
              : donnees.refPaie?.trim() || null,
          moisAffectation:
            donnees.moisAffectation === undefined
              ? undefined
              : donnees.moisAffectation === null
                ? null
                : convertirDate(donnees.moisAffectation),
          tauxCem: calcule.tauxCem,
          montantCemIntegral: calcule.montantCemIntegral,
          priseEnChargeId: donnees.numPec,
        },
      });
      if (donnees.consommation !== undefined) {
        await this.enregistrerConsommation(
          tx,
          updated.id,
          donnees.consommation,
        );
      }
      return this.formaterLigne(tx, updated.id, calcule, contexte);
    });
    this.actualisation?.publier({
      factureId: idFacture,
      statut: StatutFacture.ENREGISTREE,
    });
    return ligneModifiee;
  }

  async supprimer(
    idFacture: number,
    ligneId: number,
    acteur: ActeurFacture,
  ): Promise<void> {
    this.permissions.verifier(
      ActionFacture.SUIVI_SUPPRIMER,
      '',
      acteur.permissions,
    );
    await this.prisma.$transaction(async (tx) => {
      const ligne = await tx.factureIndividuelle.findFirst({
        where: { id: ligneId, factureGlobaleId: idFacture },
        include: { factureGlobale: true },
      });
      if (ligne === null)
        throw new NotFoundException(
          `La ligne ${ligneId} est introuvable dans la facture ${idFacture}.`,
        );
      this.cloture.verifierNonCloturee(ligne.factureGlobale.dateCloture);
      this.workflow.verifierEditionLigne(ligne.factureGlobale.statut);
      await this.enregistrerModificationFacture(
        tx,
        idFacture,
        acteur,
        ligne.factureGlobale.statut,
        `Suppression de la ligne ${ligne.numLigne}.`,
      );
      await tx.factureIndividuelle.delete({ where: { id: ligneId } });
    });
    this.actualisation?.publier({
      factureId: idFacture,
      statut: StatutFacture.ENREGISTREE,
    });
  }

  async lister(
    idFacture: number,
  ): Promise<{ lignes: LigneFactureCalculee[]; totaux: TotauxLignesFacture }> {
    await this.obtenirFacture(idFacture);
    const lignes = await this.prisma.factureIndividuelle.findMany({
      where: { factureGlobaleId: idFacture },
      include: {
        acte: true,
        beneficiaire: {
          include: {
            personne: {
              include: {
                agent: {
                  include: {
                    personne: true,
                    service: true,
                    structureOrganisationnelle: {
                      include: { direction: true },
                    },
                    categorie: true,
                  },
                },
                familleAgent: {
                  include: {
                    conjoint: true,
                    enfant: true,
                    agent: {
                      include: {
                        personne: true,
                        service: true,
                        structureOrganisationnelle: {
                          include: { direction: true },
                        },
                        categorie: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { numLigne: 'asc' },
    });
    const resultat = await Promise.all(
      lignes.map(async (ligne) => {
        const contexte = await this.resoudreContexteLecture(
          idFacture,
          ligne.beneficiaireId,
          ligne.acteId,
          ligne.dateActe,
        );
        const calcule: CalculLigneFacture = {
          montantActe: ligne.montantActe,
          montantDepassementActe: ligne.montantDepassementActe,
          montantDepassementPlafond: ligne.montantDepassementPlafond,
          tauxCem: ligne.tauxCem,
          montantCemIntegral: ligne.montantCemIntegral,
        };
        return this.formaterLigne(this.prisma, ligne.id, calcule, contexte);
      }),
    );
    const totaux = resultat.reduce<TotauxLignesFacture>(
      (somme, ligne) => ({
        montantActe: new Prisma.Decimal(somme.montantActe)
          .plus(ligne.montantActe)
          .toFixed(2),
        montantCemIntegral: new Prisma.Decimal(somme.montantCemIntegral)
          .plus(ligne.montantCemIntegral)
          .toFixed(2),
        montantCem: new Prisma.Decimal(somme.montantCem)
          .plus(ligne.montantCem)
          .toFixed(2),
        montantAgent: new Prisma.Decimal(somme.montantAgent)
          .plus(ligne.montantAgent)
          .toFixed(2),
        montantDepassement: new Prisma.Decimal(somme.montantDepassement)
          .plus(ligne.montantDepassement)
          .toFixed(2),
        totalChargeAgent: new Prisma.Decimal(somme.totalChargeAgent)
          .plus(ligne.totalChargeAgent)
          .toFixed(2),
      }),
      {
        montantActe: '0.00',
        montantCemIntegral: '0.00',
        montantCem: '0.00',
        montantAgent: '0.00',
        montantDepassement: '0.00',
        totalChargeAgent: '0.00',
      },
    );
    return { lignes: resultat, totaux };
  }

  async proposer(
    idFacture: number,
    donnees: PropositionDepassementDto,
  ): Promise<{
    montantDepassementActe: string;
    montantDepassementPlafond: string;
  } | null> {
    await this.obtenirFacture(idFacture);
    const ligne = await this.prisma.ligneSuivi.findFirst({
      where: {
        factureGlobaleId: idFacture,
        acteId: donnees.acteId,
        dateActe: convertirDate(donnees.dateActe),
        beneficiaire: { idp: donnees.idp },
      },
      select: { id: true },
    });
    if (ligne === null) return null;
    const feuille = await this.suivi.lire(
      donnees.idp,
      donnees.acteId,
      Number(donnees.dateActe.slice(0, 4)),
      idFacture,
    );
    const resultat = feuille.lignes.find((element) => element.id === ligne.id);
    return resultat === undefined
      ? null
      : {
          montantDepassementActe: resultat.depassementActe ?? '0.00',
          montantDepassementPlafond: resultat.depassementPlafond ?? '0.00',
        };
  }

  async affecterRetenue(
    idFacture: number,
    acteur: ActeurFacture,
    donnees: AffecterRetenueDto,
  ): Promise<{ ligneIds: number[]; refPaie: string }> {
    this.permissions.verifier(
      ActionFacture.SUIVI_MODIFIER,
      '',
      acteur.permissions,
    );
    if (donnees.ligneIds.length === 0)
      throw new BadRequestException(
        'Au moins une ligne doit être sélectionnée.',
      );
    if (new Set(donnees.ligneIds).size !== donnees.ligneIds.length)
      throw new BadRequestException(
        'La liste des lignes ne peut pas contenir de doublons.',
      );
    await this.prisma.$transaction(async (tx) => {
      const facture = await tx.factureGlobale.findUnique({
        where: { id: idFacture },
        select: { statut: true, dateCloture: true },
      });
      if (facture === null)
        throw new NotFoundException(`La facture ${idFacture} est introuvable.`);
      this.cloture.verifierNonCloturee(facture.dateCloture);
      this.workflow.verifierModificationRetenue(facture.statut);
      const lignes = await tx.factureIndividuelle.count({
        where: { id: { in: donnees.ligneIds }, factureGlobaleId: idFacture },
      });
      if (lignes !== donnees.ligneIds.length)
        throw new NotFoundException(
          'Une ou plusieurs lignes ne sont pas rattachées à cette facture.',
        );
      await tx.factureIndividuelle.updateMany({
        where: { id: { in: donnees.ligneIds }, factureGlobaleId: idFacture },
        data: {
          refPaie: donnees.refPaie,
        },
      });
    });
    return {
      ligneIds: donnees.ligneIds,
      refPaie: donnees.refPaie,
    };
  }

  async rapprochement(
    idFacture: number,
    tx?: DbClient,
  ): Promise<RapprochementFacture> {
    const client = tx ?? this.prisma;
    const facture = await client.factureGlobale.findUnique({
      where: { id: idFacture },
      select: { montantTotal: true },
    });
    if (facture === null)
      throw new NotFoundException(`La facture ${idFacture} est introuvable.`);
    if (facture.montantTotal === null) return { statut: 'INCOMPLET' };
    const controle = await this.controleTotaux(idFacture, client);
    if (controle.nombreLignes === 0) return { statut: 'INCOMPLET', controle };
    return controle.concordant
      ? { statut: 'CONFORME', controle }
      : { statut: 'ECART', controle };
  }

  async totalAgent(
    idFacture: number,
    tx?: DbClient,
  ): Promise<{ nombreLignes: number; totalAgent: string }> {
    const client = tx ?? this.prisma;
    const lignes = await client.factureIndividuelle.findMany({
      where: { factureGlobaleId: idFacture },
      select: {
        montantActe: true,
        montantDepassementActe: true,
        montantDepassementPlafond: true,
        tauxCem: true,
        montantCemIntegral: true,
      },
    });
    const total = lignes.reduce(
      (somme, ligne) =>
        somme.plus(
          this.calcul.calculerPartsLigne({
            montantActe: ligne.montantActe,
            montantDepassementActe: ligne.montantDepassementActe,
            montantDepassementPlafond: ligne.montantDepassementPlafond,
            tauxCem: ligne.tauxCem,
            montantCemIntegral: ligne.montantCemIntegral,
          }).totalChargeAgent,
        ),
      new Prisma.Decimal(0),
    );
    return { nombreLignes: lignes.length, totalAgent: total.toFixed(2) };
  }

  async controleTotaux(
    idFacture: number,
    tx?: DbClient,
  ): Promise<ControleTotaux> {
    const client = tx ?? this.prisma;
    const facture = await client.factureGlobale.findUnique({
      where: { id: idFacture },
      select: { montantTotal: true, total100Cem: true, totalDepassement: true },
    });
    if (facture === null)
      throw new NotFoundException(`La facture ${idFacture} est introuvable.`);
    if (facture.montantTotal === null) {
      throw new ConflictException(
        'Le contrôle des totaux est impossible tant que le montant total n’est pas saisi.',
      );
    }
    const lignes = await client.factureIndividuelle.findMany({
      where: { factureGlobaleId: idFacture },
      select: {
        montantActe: true,
        montantCemIntegral: true,
        montantDepassementActe: true,
        montantDepassementPlafond: true,
      },
    });
    const sommes = {
      montantActe: lignes.reduce(
        (s, l) => s.plus(l.montantActe),
        new Prisma.Decimal(0),
      ),
      montantCemIntegral: lignes.reduce(
        (s, l) => s.plus(l.montantCemIntegral),
        new Prisma.Decimal(0),
      ),
      depassement: lignes.reduce(
        (s, l) =>
          s.plus(l.montantDepassementActe).plus(l.montantDepassementPlafond),
        new Prisma.Decimal(0),
      ),
    };
    const ecarts = {
      montantActe: sommes.montantActe.minus(facture.montantTotal),
      montantCemIntegral: sommes.montantCemIntegral.minus(facture.total100Cem),
      depassement: sommes.depassement.minus(facture.totalDepassement),
    };
    return {
      nombreLignes: lignes.length,
      concordant:
        lignes.length > 0 && Object.values(ecarts).every((e) => e.isZero()),
      sommes: {
        montantActe: sommes.montantActe.toFixed(2),
        montantCemIntegral: sommes.montantCemIntegral.toFixed(2),
        depassement: sommes.depassement.toFixed(2),
      },
      facture: {
        montantTotal: facture.montantTotal.toFixed(2),
        total100Cem: facture.total100Cem.toFixed(2),
        totalDepassement: facture.totalDepassement.toFixed(2),
      },
      ecarts: {
        montantActe: ecarts.montantActe.toFixed(2),
        montantCemIntegral: ecarts.montantCemIntegral.toFixed(2),
        depassement: ecarts.depassement.toFixed(2),
      },
    };
  }

  async verifierAvantValidation(
    tx: Prisma.TransactionClient,
    idFacture: number,
  ): Promise<void> {
    const controle = await this.controleTotaux(idFacture, tx);
    // Une facture globale peut être validée sans lignes : ses montants sont
    // alors saisis et contrôlés manuellement. Le contrôle détaillé ne
    // s'applique que lorsqu'au moins une ligne est enregistrée.
    if (controle.nombreLignes === 0) return;
    if (!controle.concordant) {
      throw new ConflictException(
        `La validation est refusée car les totaux de la facture ne concordent pas${controle.nombreLignes === 0 ? ' et la facture ne contient aucune ligne' : ''}. Écarts : montantActe=${controle.ecarts.montantActe}, montantCemIntegral=${controle.ecarts.montantCemIntegral}, dépassement=${controle.ecarts.depassement}.`,
      );
    }
  }

  private async creerDansTransaction(
    tx: Prisma.TransactionClient,
    idFacture: number,
    acteur: ActeurFacture,
    donnees: CreerFactureIndividuelleDto,
  ): Promise<LigneFactureCalculee> {
    await this.verification.verifierT5Finalise(idFacture, tx);
    const contexte = await this.resoudreContexte(
      tx,
      idFacture,
      donnees.idp,
      donnees.acteId,
      donnees.dateActe,
    );
    const max = await tx.factureIndividuelle.findFirst({
      where: { factureGlobaleId: idFacture },
      orderBy: { numLigne: 'desc' },
      select: { numLigne: true },
    });
    const numLigne = (max?.numLigne ?? 0) + 1;
    const depassements = await this.calculerDepassementsAutomatiques(
      tx,
      contexte.beneficiaireId,
      contexte.acte,
      donnees.dateActe,
      donnees.montantActe,
      donnees.montantDepassementActe,
      donnees.montantDepassementPlafond,
    );
    const calcule = this.calcul.calculerLigne(
      donnees.montantActe,
      depassements.depassementActe,
      depassements.depassementPlafond,
      contexte.regle,
      donnees.montantCemIntegral,
    );
    const createdAt = new Date();
    const ligne = await tx.factureIndividuelle.create({
      data: {
        factureGlobaleId: idFacture,
        numLigne,
        libelle: donnees.libelle,
        dateActe: convertirDate(donnees.dateActe),
        acteId: donnees.acteId,
        beneficiaireId: contexte.beneficiaireId,
        montantActe: calcule.montantActe,
        montantDepassementActe: calcule.montantDepassementActe,
        montantDepassementPlafond: calcule.montantDepassementPlafond,
        observationDepassement: donnees.observationDepassement,
        refPaie: donnees.refPaie?.trim() || null,
        tauxCem: calcule.tauxCem,
        montantCemIntegral: calcule.montantCemIntegral,
        createdAt,
        moisAffectation: donnees.moisAffectation
          ? convertirDate(donnees.moisAffectation)
          : null,
        priseEnChargeId: donnees.numPec ?? null,
      },
    });
    await this.enregistrerConsommation(tx, ligne.id, donnees.consommation);
    await this.enregistrerModificationFacture(
      tx,
      idFacture,
      acteur,
      contexte.statut,
      `Création de la ligne ${numLigne}.`,
    );
    return this.formaterLigne(tx, ligne.id, calcule, contexte);
  }

  private async enregistrerConsommation(
    tx: Prisma.TransactionClient,
    ligneT6Id: number,
    donnees: DetailConsommationT6Dto | null | undefined,
  ): Promise<void> {
    if (donnees === undefined) return;
    if (donnees === null) {
      await tx.detailConsommationT6.deleteMany({ where: { ligneT6Id } });
      return;
    }

    let medicamentId: number | null = null;
    if (donnees.type === TypeConsommationT6.MEDICAMENT) {
      if (!donnees.medicament || donnees.quantite === undefined) {
        throw new BadRequestException(
          'Un médicament et une quantité sont obligatoires pour ce suivi.',
        );
      }
      const nom = donnees.medicament.nom.trim();
      const ancienRxcui = donnees.medicament.rxcui?.trim() || null;
      const sourceId = donnees.medicament.sourceId?.trim() || ancienRxcui;
      const source = sourceId
        ? (donnees.medicament.source ?? (ancienRxcui ? 'RXNORM' : 'BDPM'))
        : 'MANUEL';
      const cleNormalisee = sourceId
        ? `${source}:${sourceId}`
        : `MANUEL:${nom
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLocaleLowerCase()
            .replace(/\s+/g, ' ')}`;
      const medicament = await tx.medicamentReference.upsert({
        where: { cleNormalisee },
        create: {
          cleNormalisee,
          source,
          sourceId,
          nom,
          substanceActive: donnees.medicament.substanceActive?.trim() || null,
          statut: sourceId ? 'REFERENCE' : 'A_VERIFIER',
        },
        update: {
          nom,
          substanceActive: donnees.medicament.substanceActive?.trim() || null,
        },
        select: { id: true },
      });
      medicamentId = medicament.id;
    } else if (donnees.type === TypeConsommationT6.LUNETTES) {
      if (
        !donnees.lunettes ||
        (!donnees.lunettes.typeVerre?.trim() &&
          donnees.lunettes.sphereOD === undefined &&
          donnees.lunettes.sphereOG === undefined)
      ) {
        throw new BadRequestException(
          'Saisissez au moins le type de verre ou une correction pour les lunettes.',
        );
      }
    } else if (!donnees.description?.trim()) {
      throw new BadRequestException(
        'Une description est obligatoire pour un autre type de consommation.',
      );
    }

    const lunettes =
      donnees.type === TypeConsommationT6.LUNETTES
        ? donnees.lunettes
        : undefined;
    const data = {
      type: donnees.type,
      quantite:
        donnees.type === TypeConsommationT6.MEDICAMENT
          ? donnees.quantite
          : null,
      posologie:
        donnees.type === TypeConsommationT6.MEDICAMENT
          ? donnees.posologie?.trim() || null
          : null,
      medicamentId,
      typeVerre: lunettes?.typeVerre?.trim() || null,
      monture: lunettes?.monture?.trim() || null,
      sphereOD: lunettes?.sphereOD,
      cylindreOD: lunettes?.cylindreOD,
      axeOD: lunettes?.axeOD,
      sphereOG: lunettes?.sphereOG,
      cylindreOG: lunettes?.cylindreOG,
      axeOG: lunettes?.axeOG,
      description: donnees.description?.trim() || null,
    };
    await tx.detailConsommationT6.upsert({
      where: { ligneT6Id },
      create: { ligneT6Id, ...data },
      update: data,
    });
  }

  private async avecRetryNumLigne<T>(operation: () => Promise<T>): Promise<T> {
    for (let tentative = 0; tentative < 3; tentative += 1) {
      try {
        return await operation();
      } catch (error: unknown) {
        if (!estConflitNumLigne(error) || tentative === 2) throw error;
      }
    }
    throw new ConflictException(
      'La numérotation des lignes n’a pas pu être attribuée.',
    );
  }

  private async resoudreContexte(
    tx: DbClient,
    idFacture: number,
    idp: string,
    acteId: number,
    dateIso: string,
  ): Promise<{
    factureId: number;
    statut: StatutFacture;
    beneficiaireId: number;
    acte: {
      id: number;
      code: string;
      nomActe: string;
      regime: RegimeActe;
      categorieActeId: number;
    };
    regle: { type: TypeRegle; tauxCem: Prisma.Decimal };
    avertissements: string[];
  }> {
    const facture = await tx.factureGlobale.findUnique({
      where: { id: idFacture },
      select: {
        id: true,
        statut: true,
        dateCloture: true,
        moisPrestation: true,
        dateReception: true,
      },
    });
    if (facture === null)
      throw new NotFoundException(`La facture ${idFacture} est introuvable.`);
    this.workflow.verifierEditionLigne(facture.statut);
    this.cloture.verifierNonCloturee(facture.dateCloture);
    const dateActe = convertirDate(dateIso);
    const beneficiaire = await tx.beneficiaire.findUnique({
      where: { idp },
      include: {
        personne: {
          include: { agent: true, familleAgent: { include: { agent: true } } },
        },
      },
    });
    if (beneficiaire === null)
      throw new NotFoundException(`Le bénéficiaire ${idp} est introuvable.`);
    const acte = await tx.acte.findUnique({ where: { id: acteId } });
    if (acte === null)
      throw new NotFoundException(`L’acte ${acteId} est introuvable.`);
    const agent =
      beneficiaire.personne.agent ?? beneficiaire.personne.familleAgent?.agent;
    if (agent === undefined)
      throw new UnprocessableEntityException(
        `Le bénéficiaire ${idp} n’est rattaché à aucun agent.`,
      );
    let regle: Awaited<ReturnType<RegleService['obtenirEnVigueur']>>;
    try {
      regle = await this.regles.obtenirEnVigueur(
        agent.agentType === AgentType.AGENT_ACTIF
          ? AgentConcerne.ACTIF
          : AgentConcerne.NON_ACTIF,
        dateActe,
      );
    } catch (error: unknown) {
      if (error instanceof NotFoundException) {
        throw new UnprocessableEntityException(
          `Aucune règle de prise en charge n'est applicable à la date du ${dateIso}.`,
        );
      }
      throw error;
    }
    const avertissements: string[] = [];
    if (acte.regime !== RegimeActe.NORMAL)
      avertissements.push(`L’acte ${acte.code} est au régime ${acte.regime}.`);
    if (
      facture.moisPrestation !== null &&
      new Date(
        Date.UTC(
          facture.moisPrestation.getUTCFullYear(),
          facture.moisPrestation.getUTCMonth(),
          1,
        ),
      ).getTime() !==
        new Date(
          Date.UTC(dateActe.getUTCFullYear(), dateActe.getUTCMonth(), 1),
        ).getTime()
    )
      avertissements.push(
        'La date de l’acte est hors du mois de prestation de la facture.',
      );
    if (dateActe > facture.dateReception)
      avertissements.push(
        'La date de l’acte est postérieure à la date de réception de la facture.',
      );
    return {
      factureId: facture.id,
      statut: facture.statut,
      beneficiaireId: beneficiaire.id,
      acte: {
        id: acte.id,
        code: acte.code,
        nomActe: acte.nomActe,
        regime: acte.regime,
        categorieActeId: acte.categorieActeId,
      },
      regle: { type: regle.type, tauxCem: regle.tauxCem },
      avertissements,
    };
  }

  private async calculerDepassementsAutomatiques(
    tx: DbClient,
    beneficiaireId: number,
    acte: { id: number; categorieActeId: number },
    dateIso: string,
    montantActe: number | string | Prisma.Decimal,
    montantDepassementActeManuel?: number,
    montantDepassementPlafondManuel?: number,
    exclureLigneId?: number,
  ): Promise<{
    depassementActe: Prisma.Decimal;
    depassementPlafond: Prisma.Decimal;
  }> {
    const date = convertirDate(dateIso);
    const plafonds = await this.plafonds.resoudre(
      [{ type: 'ACTE', id: acte.id, categorieActeId: acte.categorieActeId }],
      date,
      false,
      tx,
    );
    const resolution = plafonds.get(`ACTE:${acte.id}`);

    let depassementActe = new Prisma.Decimal(0);
    if (montantDepassementActeManuel !== undefined) {
      depassementActe = new Prisma.Decimal(
        String(montantDepassementActeManuel),
      );
    } else if (resolution?.parActe?.unite === UnitePlafond.MONTANT) {
      const plafondActe = new Prisma.Decimal(String(resolution.parActe.valeur));
      const montant = new Prisma.Decimal(String(montantActe));
      depassementActe = Prisma.Decimal.max(
        new Prisma.Decimal(0),
        montant.minus(plafondActe),
      );
    }

    let depassementPlafond = new Prisma.Decimal(0);
    if (montantDepassementPlafondManuel !== undefined) {
      depassementPlafond = new Prisma.Decimal(
        String(montantDepassementPlafondManuel),
      );
    } else if (resolution?.parAn?.unite === UnitePlafond.MONTANT) {
      const plafondAnnuel = new Prisma.Decimal(String(resolution.parAn.valeur));
      const lignesAnnuelles = await tx.factureIndividuelle.findMany({
        where: {
          beneficiaireId,
          acte: { categorieActeId: acte.categorieActeId },
          dateActe: {
            gte: convertirDate(`${date.getUTCFullYear()}-01-01`),
            lte: convertirDate(`${date.getUTCFullYear()}-12-31`),
          },
          ...(exclureLigneId === undefined
            ? {}
            : { id: { not: exclureLigneId } }),
        },
        select: {
          montantActe: true,
          montantDepassementActe: true,
          montantDepassementPlafond: true,
        },
      });
      const couvertAnnuel = lignesAnnuelles.reduce(
        (total, ligne) =>
          total.plus(
            ligne.montantActe
              .minus(ligne.montantDepassementActe)
              .minus(ligne.montantDepassementPlafond),
          ),
        new Prisma.Decimal(0),
      );
      const retenuActuel = new Prisma.Decimal(String(montantActe)).minus(
        depassementActe,
      );
      const capaciteRestante = Prisma.Decimal.max(
        new Prisma.Decimal(0),
        plafondAnnuel.minus(couvertAnnuel),
      );
      depassementPlafond = Prisma.Decimal.max(
        new Prisma.Decimal(0),
        retenuActuel.minus(Prisma.Decimal.min(retenuActuel, capaciteRestante)),
      );
    }

    return { depassementActe, depassementPlafond };
  }

  private async enregistrerModificationFacture(
    tx: Prisma.TransactionClient,
    idFacture: number,
    acteur: ActeurFacture,
    statutActuel: StatutFacture,
    remarque: string,
  ): Promise<void> {
    const miseAJour = await tx.factureGlobale.updateMany({
      where: { id: idFacture, statut: statutActuel, dateCloture: null },
      data: {
        statut: StatutFacture.ENREGISTREE,
        dateValidation: null,
        valideParId: null,
      },
    });
    if (miseAJour.count === 0) {
      const facture = await tx.factureGlobale.findUnique({
        where: { id: idFacture },
        select: { dateCloture: true },
      });
      this.cloture.verifierNonCloturee(facture?.dateCloture);
      throw new ConflictException(
        `La facture n'est plus au statut ${StatutFacture.A_CORRIGER}; elle a été modifiée par une autre action.`,
      );
    }
    if (statutActuel === StatutFacture.ENREGISTREE) return;
    await this.mouvements.ecrire(tx, {
      factureGlobaleId: idFacture,
      type: TypeMouvement.MODIFICATION,
      effectueParId: acteur.id,
      remarque,
    });
  }

  private async resoudreContexteLecture(
    idFacture: number,
    beneficiaireId: number,
    acteId: number,
    dateActe: Date,
  ): Promise<{
    acte: { id: number; code: string; nomActe: string; regime: RegimeActe };
    beneficiaireId: number;
    avertissements: string[];
  }> {
    const [facture, beneficiaire, acte] = await Promise.all([
      this.prisma.factureGlobale.findUnique({
        where: { id: idFacture },
        select: { moisPrestation: true, dateReception: true },
      }),
      this.prisma.beneficiaire.findUnique({
        where: { id: beneficiaireId },
        select: { idp: true },
      }),
      this.prisma.acte.findUnique({ where: { id: acteId } }),
    ]);
    if (facture === null)
      throw new NotFoundException(`La facture ${idFacture} est introuvable.`);
    if (beneficiaire === null)
      throw new NotFoundException(
        `Le bénéficiaire ${beneficiaireId} est introuvable.`,
      );
    if (acte === null)
      throw new NotFoundException(`L’acte ${acteId} est introuvable.`);

    const avertissements: string[] = [];
    if (acte.regime !== RegimeActe.NORMAL)
      avertissements.push(`L’acte ${acte.code} est au régime ${acte.regime}.`);
    if (
      facture.moisPrestation !== null &&
      (facture.moisPrestation.getUTCFullYear() !== dateActe.getUTCFullYear() ||
        facture.moisPrestation.getUTCMonth() !== dateActe.getUTCMonth())
    )
      avertissements.push(
        'La date de l’acte est hors du mois de prestation de la facture.',
      );
    if (dateActe > facture.dateReception)
      avertissements.push(
        'La date de l’acte est postérieure à la date de réception de la facture.',
      );
    return {
      acte: {
        id: acte.id,
        code: acte.code,
        nomActe: acte.nomActe,
        regime: acte.regime,
      },
      beneficiaireId,
      avertissements,
    };
  }

  private async formaterLigne(
    client: DbClient,
    id: number,
    calcule: CalculLigneFacture,
    contexte: {
      acte: { id: number; code: string; nomActe: string };
      beneficiaireId: number;
      avertissements: string[];
    },
  ): Promise<LigneFactureCalculee> {
    const ligne = await client.factureIndividuelle.findUniqueOrThrow({
      where: { id },
      include: {
        consommation: {
          include: { medicament: true },
        },
        beneficiaire: {
          include: {
            personne: {
              include: {
                agent: {
                  include: {
                    personne: true,
                    service: true,
                    structureOrganisationnelle: {
                      include: { direction: true },
                    },
                    categorie: true,
                  },
                },
                familleAgent: {
                  include: {
                    conjoint: true,
                    enfant: true,
                    agent: {
                      include: {
                        personne: true,
                        service: true,
                        structureOrganisationnelle: {
                          include: { direction: true },
                        },
                        categorie: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const parts = this.calcul.calculerPartsLigne(calcule);
    const personne = ligne.beneficiaire.personne;
    const famille = personne?.familleAgent;
    const agent = personne?.agent ?? famille?.agent;
    const codeFam = personne?.agent
      ? 'AGT'
      : famille?.conjoint
        ? 'CJT'
        : famille?.enfant
          ? 'EFT'
          : null;
    const avertissements = [...contexte.avertissements];
    if (ligne.priseEnChargeId !== null) {
      const attestation = await client.attestation.findUnique({
        where: { id: ligne.priseEnChargeId },
        select: { id: true },
      });
      if (attestation === null) {
        avertissements.push(
          `L’attestation de prise en charge ${ligne.priseEnChargeId} est introuvable.`,
        );
      } else {
        const autreLigne = await client.factureIndividuelle.findFirst({
          where: {
            priseEnChargeId: ligne.priseEnChargeId,
            id: { not: ligne.id },
          },
          select: { id: true },
        });
        if (autreLigne !== null) {
          avertissements.push(
            `L’attestation de prise en charge ${ligne.priseEnChargeId} est déjà utilisée par une autre ligne.`,
          );
        }
      }
    }
    const suivi = await client.ligneSuivi.findFirst({
      where: {
        factureGlobaleId: ligne.factureGlobaleId,
        beneficiaireId: ligne.beneficiaireId,
        acteId: ligne.acteId,
        dateActe: ligne.dateActe,
      },
      select: { id: true },
    });
    if (suivi !== null) {
      try {
        const feuille = await this.suivi.lire(
          ligne.beneficiaire.idp,
          ligne.acteId,
          ligne.dateActe.getUTCFullYear(),
          ligne.factureGlobaleId,
        );
        const ligneSuivi = feuille.lignes.find(
          ({ id: suiviId }) => suiviId === suivi.id,
        );
        if (
          ligneSuivi !== undefined &&
          (!new Prisma.Decimal(ligneSuivi.depassementActe ?? '0.00').equals(
            ligne.montantDepassementActe,
          ) ||
            !new Prisma.Decimal(ligneSuivi.depassementPlafond ?? '0.00').equals(
              ligne.montantDepassementPlafond,
            ))
        ) {
          avertissements.push(
            'Les dépassements saisis diffèrent de ceux de la LigneSuivi correspondante.',
          );
        }
      } catch (error: unknown) {
        if (
          error instanceof NotFoundException ||
          error instanceof UnprocessableEntityException
        ) {
          avertissements.push(
            'La comparaison des dépassements avec la LigneSuivi correspondante est indisponible.',
          );
        } else {
          throw error;
        }
      }
    }
    return {
      id: ligne.id,
      numLigne: ligne.numLigne,
      libelle: ligne.libelle,
      dateActe: ligne.dateActe.toISOString().slice(0, 10),
      dateSaisie: ligne.createdAt?.toISOString() ?? new Date().toISOString(),
      idp: ligne.beneficiaire.idp,
      nomPrenomBeneficiaire: personne
        ? `${personne.nom} ${personne.prenom}`
        : ligne.beneficiaire.idp,
      codeFam,
      obsIdp: ligne.beneficiaire.observationIDP,
      im: agent?.matricule ?? null,
      nomPrenomAgent: agent?.personne
        ? `${agent.personne.nom} ${agent.personne.prenom}`
        : null,
      codeDirection:
        agent?.service?.codeDirection ??
        agent?.structureOrganisationnelle?.direction?.codeDirection ??
        null,
      categorieAgent: agent?.categorie?.codeCategory ?? null,
      agentType: agent?.agentType ?? null,
      acte: {
        id: contexte.acte.id,
        code: contexte.acte.code,
        nom: contexte.acte.nomActe,
      },
      montantActe: calcule.montantActe.toFixed(2),
      montantDepassementActe: calcule.montantDepassementActe.toFixed(2),
      montantDepassementPlafond: calcule.montantDepassementPlafond.toFixed(2),
      observationDepassement: ligne.observationDepassement,
      tauxCem: calcule.tauxCem.toFixed(2),
      montantCemIntegral: calcule.montantCemIntegral.toFixed(2),
      montantCem: parts.montantCem.toFixed(2),
      montantAgent: parts.montantAgent.toFixed(2),
      montantDepassement: parts.montantDepassement.toFixed(2),
      totalChargeAgent: parts.totalChargeAgent.toFixed(2),
      consommation: ligne.consommation
        ? {
            type: ligne.consommation.type,
            quantite: ligne.consommation.quantite?.toFixed(2) ?? null,
            posologie: ligne.consommation.posologie,
            medicament: ligne.consommation.medicament
              ? {
                  id: ligne.consommation.medicament.id,
                  nom: ligne.consommation.medicament.nom,
                  sourceId: ligne.consommation.medicament.sourceId,
                  rxcui:
                    ligne.consommation.medicament.source === 'RXNORM'
                      ? ligne.consommation.medicament.sourceId
                      : null,
                  substanceActive:
                    ligne.consommation.medicament.substanceActive,
                  source: ligne.consommation.medicament.source,
                  statut: ligne.consommation.medicament.statut,
                }
              : null,
            lunettes:
              ligne.consommation.type === TypeConsommationT6.LUNETTES
                ? {
                    typeVerre: ligne.consommation.typeVerre,
                    monture: ligne.consommation.monture,
                    sphereOD: ligne.consommation.sphereOD?.toFixed(2) ?? null,
                    cylindreOD:
                      ligne.consommation.cylindreOD?.toFixed(2) ?? null,
                    axeOD: ligne.consommation.axeOD,
                    sphereOG: ligne.consommation.sphereOG?.toFixed(2) ?? null,
                    cylindreOG:
                      ligne.consommation.cylindreOG?.toFixed(2) ?? null,
                    axeOG: ligne.consommation.axeOG,
                  }
                : null,
            description: ligne.consommation.description,
          }
        : null,
      numPec: ligne.priseEnChargeId,
      refPaie: ligne.refPaie,
      moisAffectation:
        ligne.moisAffectation?.toISOString().slice(0, 10) ?? null,
      avertissements,
    };
  }

  private async obtenirFacture(idFacture: number): Promise<{ id: number }> {
    const facture = await this.prisma.factureGlobale.findUnique({
      where: { id: idFacture },
      select: { id: true },
    });
    if (facture === null)
      throw new NotFoundException(`La facture ${idFacture} est introuvable.`);
    return facture;
  }
}

function convertirDate(date: string): Date {
  const result = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(result.getTime()))
    throw new BadRequestException('La date de l’acte est invalide.');
  return result;
}
function estConflitNumLigne(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== 'P2002'
  )
    return false;
  const cible = error.meta?.target;
  if (cible === undefined) return true;
  const cibleTexte = Array.isArray(cible)
    ? cible.join('_')
    : typeof cible === 'string'
      ? cible
      : '';
  return cibleTexte.includes('factureGlobaleId') ||
    cibleTexte.includes('facture_globale_id')
    ? cibleTexte.includes('numLigne') || cibleTexte.includes('num_ligne')
    : false;
}
