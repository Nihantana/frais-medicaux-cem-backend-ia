import { Injectable } from '@nestjs/common';
import XLSX from 'xlsx';
import { StatutAttestation } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../infrastructure/prisma/prisma.service.js';
import type { AttestationStatisticsQueryDto } from './dtos/attestation-statistics.dto.js';

type LigneStatistique = {
  id: number; reference: string; statut: string; naturePrestation: string;
  servicePrestataire: string | null; datePEC: Date; createdAt: Date;
  dateDecision: Date | null; creePar: string | null; creeParId: number | null;
  decisionPar: string | null; decisionParId: number | null;
};

@Injectable()
export class AttestationStatisticsService {
  constructor(private readonly prisma: PrismaService) {}

  async obtenir(query: AttestationStatisticsQueryDto) {
    const lignes = await this.charger(query);
    const total = lignes.length;
    const counts = this.compter(lignes, (ligne) => ligne.statut);
    const decisions = lignes.filter((ligne) => ligne.dateDecision !== null);
    const delais = decisions.map((ligne) => ligne.dateDecision!.getTime() - ligne.createdAt.getTime()).filter((value) => value >= 0);
    return {
      filters: query,
      summary: {
        total, enAttente: counts.EN_ATTENTE ?? 0, validees: counts.VALIDEE ?? 0, refusees: counts.REFUSEE ?? 0,
        tauxValidation: total === 0 ? 0 : Number((((counts.VALIDEE ?? 0) / total) * 100).toFixed(2)),
        delaiMoyenJours: delais.length === 0 ? 0 : Number((delais.reduce((sum, value) => sum + value, 0) / delais.length / 86_400_000).toFixed(2)),
      },
      byStatus: this.entries(counts),
      byMonth: this.entries(this.compter(lignes, (ligne) => ligne.createdAt.toISOString().slice(0, 7))).sort((a, b) => a.label.localeCompare(b.label)),
      byCreator: this.entries(this.compter(lignes, (ligne) => ligne.creePar ?? 'Inconnu')).sort((a, b) => b.count - a.count),
      byDecisionMaker: this.entries(this.compter(decisions, (ligne) => ligne.decisionPar ?? 'Inconnu')).sort((a, b) => b.count - a.count),
      byNature: this.entries(this.compter(lignes, (ligne) => ligne.naturePrestation)).sort((a, b) => b.count - a.count),
      byService: this.entries(this.compter(lignes, (ligne) => ligne.servicePrestataire ?? 'Non renseigné')).sort((a, b) => b.count - a.count),
    };
  }

  async exporter(query: AttestationStatisticsQueryDto): Promise<Buffer> {
    const lignes = await this.charger(query);
    const synthese = await this.obtenir(query);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet([
      { Indicateur: 'Total', Valeur: synthese.summary.total },
      { Indicateur: 'En attente', Valeur: synthese.summary.enAttente },
      { Indicateur: 'Validées', Valeur: synthese.summary.validees },
      { Indicateur: 'Refusées', Valeur: synthese.summary.refusees },
      { Indicateur: 'Taux de validation (%)', Valeur: synthese.summary.tauxValidation },
      { Indicateur: 'Délai moyen (jours)', Valeur: synthese.summary.delaiMoyenJours },
    ]), 'Synthèse');
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(lignes.map((ligne) => ({
      Référence: ligne.reference, Statut: ligne.statut, Nature: ligne.naturePrestation,
      Service: ligne.servicePrestataire ?? '', 'Date PEC': ligne.datePEC, 'Date création': ligne.createdAt,
      'Date décision': ligne.dateDecision ?? '', Créateur: ligne.creePar ?? '', Décideur: ligne.decisionPar ?? '',
    }))), 'Détails');
    return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  private async charger(query: AttestationStatisticsQueryDto): Promise<LigneStatistique[]> {
    const createdAt = query.from || query.to ? { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lte: new Date(`${query.to}T23:59:59.999Z`) } : {}) } : undefined;
    return this.prisma.attestation.findMany({
      where: {
        ...(createdAt ? { createdAt } : {}), ...(query.statut ? { statut: query.statut as StatutAttestation } : {}),
        ...(query.creeParId ? { creeParId: query.creeParId } : {}), ...(query.decisionParId ? { decisionParId: query.decisionParId } : {}),
        ...(query.naturePrestation ? { naturePrestation: { contains: query.naturePrestation, mode: 'insensitive' } } : {}),
        ...(query.servicePrestataire ? { servicePrestataire: { contains: query.servicePrestataire, mode: 'insensitive' } } : {}),
      },
      select: { id: true, reference: true, statut: true, naturePrestation: true, servicePrestataire: true, datePEC: true, createdAt: true, dateDecision: true, creePar: true, creeParId: true, decisionPar: true, decisionParId: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  private compter(lignes: LigneStatistique[], cle: (ligne: LigneStatistique) => string) {
    return lignes.reduce<Record<string, number>>((resultat, ligne) => { const label = cle(ligne); resultat[label] = (resultat[label] ?? 0) + 1; return resultat; }, {});
  }
  private entries(values: Record<string, number>) { return Object.entries(values).map(([label, count]) => ({ label, count })); }
}
