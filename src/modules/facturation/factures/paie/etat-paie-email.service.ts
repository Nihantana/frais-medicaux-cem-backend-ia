import { Injectable, Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';
import puppeteer from 'puppeteer';
import { env } from '../../../../common/settings/env.validator.js';
import { PaieEtatService } from './paie-etat.service.js';

type RapportAgent = Awaited<
  ReturnType<PaieEtatService['etatsIndividuelsPourFacture']>
>[number];

type ResultatEnvoi = {
  statut: 'ENVOYE' | 'PARTIEL' | 'ECHEC' | 'AUCUN_AGENT' | 'AUCUNE_ADRESSE';
  nombreAgents: number;
  envoyes: number;
  sansAdresse: number;
  echecs: Array<{ matricule: number; raison: string }>;
};

const echapperHtml = (valeur: string | number | null): string =>
  String(valeur ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const formaterMontant = (valeur: string): string =>
  Number(valeur).toLocaleString('fr-FR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

@Injectable()
export class EtatPaieEmailService {
  private readonly logger = new Logger(EtatPaieEmailService.name);

  constructor(private readonly paieEtat: PaieEtatService) {}

  async envoyerPourFacture(
    factureId: number,
    mois: string,
  ): Promise<ResultatEnvoi> {
    const rapports = await this.paieEtat.etatsIndividuelsPourFacture(factureId);
    if (rapports.length === 0) {
      return {
        statut: 'AUCUN_AGENT',
        nombreAgents: 0,
        envoyes: 0,
        sansAdresse: 0,
        echecs: [],
      };
    }

    const destinataires = rapports.filter(
      (rapport): rapport is RapportAgent & { email: string } =>
        rapport.email !== null && rapport.email.trim() !== '',
    );
    const sansAdresse = rapports.length - destinataires.length;
    if (destinataires.length === 0) {
      return {
        statut: 'AUCUNE_ADRESSE',
        nombreAgents: rapports.length,
        envoyes: 0,
        sansAdresse,
        echecs: [],
      };
    }

    if (!env.SMTP_HOST || !env.SMTP_FROM) {
      return {
        statut: 'ECHEC',
        nombreAgents: rapports.length,
        envoyes: 0,
        sansAdresse,
        echecs: destinataires.map((rapport) => ({
          matricule: rapport.im,
          raison: 'Configuration SMTP manquante.',
        })),
      };
    }
    if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASSWORD)) {
      return {
        statut: 'ECHEC',
        nombreAgents: rapports.length,
        envoyes: 0,
        sansAdresse,
        echecs: destinataires.map((rapport) => ({
          matricule: rapport.im,
          raison:
            'Configuration SMTP incomplète : identifiant et mot de passe requis ensemble.',
        })),
      };
    }

    const transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      ...(env.SMTP_USER && env.SMTP_PASSWORD
        ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } }
        : {}),
    });

    let browser: Awaited<ReturnType<typeof puppeteer.launch>>;
    try {
      browser = await puppeteer.launch({
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
        ],
      });
    } catch (error) {
      this.logger.error(
        'Impossible de démarrer Chromium pour générer les états PDF.',
        error instanceof Error ? error.stack : undefined,
      );
      transport.close();
      return {
        statut: 'ECHEC',
        nombreAgents: rapports.length,
        envoyes: 0,
        sansAdresse,
        echecs: destinataires.map((rapport) => ({
          matricule: rapport.im,
          raison: 'Génération PDF indisponible.',
        })),
      };
    }

    let envoyes = 0;
    const echecs: ResultatEnvoi['echecs'] = [];
    try {
      for (const rapport of destinataires) {
        try {
          const page = await browser.newPage();
          let pdf: Uint8Array;
          try {
            await page.setContent(this.construireHtml(rapport, mois), {
              waitUntil: 'load',
            });
            await page.emulateMediaType('print');
            pdf = await page.pdf({
              format: 'A4',
              landscape: true,
              printBackground: true,
              margin: {
                top: '12mm',
                right: '10mm',
                bottom: '12mm',
                left: '10mm',
              },
            });
          } finally {
            await page.close();
          }

          await transport.sendMail({
            from: env.SMTP_FROM,
            to: rapport.email,
            subject: `État individuel de frais médicaux – ${mois}`,
            text: `Veuillez trouver ci-joint votre état individuel de frais médicaux pour ${mois}.`,
            attachments: [
              {
                filename: `etat-frais-medicaux-${mois}-${rapport.im}.pdf`,
                content: Buffer.from(pdf),
                contentType: 'application/pdf',
              },
            ],
          });
          envoyes += 1;
        } catch (error) {
          this.logger.error(
            `Échec de génération ou d’envoi de l’état de l’agent ${rapport.im}.`,
            error instanceof Error ? error.stack : undefined,
          );
          echecs.push({
            matricule: rapport.im,
            raison: 'Génération PDF ou envoi SMTP échoué.',
          });
        }
      }
    } finally {
      await browser.close();
      transport.close();
    }

    return {
      statut:
        echecs.length === 0
          ? sansAdresse === 0
            ? 'ENVOYE'
            : 'PARTIEL'
          : envoyes > 0
            ? 'PARTIEL'
            : 'ECHEC',
      nombreAgents: rapports.length,
      envoyes,
      sansAdresse,
      echecs,
    };
  }

  private construireHtml(rapport: RapportAgent, mois: string): string {
    const groupes = rapport.groupes
      .map(
        (groupe) => `
          <tr class="group"><td colspan="10">${echapperHtml(groupe.nomEtablissement)}</td></tr>
          ${groupe.lignes
            .map(
              (ligne) => `
                <tr>
                  <td>${echapperHtml(ligne.dateActe)}</td>
                  <td>${echapperHtml(ligne.nomPrenomBeneficiaire)}</td>
                  <td>${echapperHtml(groupe.nomEtablissement)}</td>
                  <td>${echapperHtml(ligne.codeActe)}</td>
                  <td>${formaterMontant(ligne.montantActe)}</td>
                  <td>${formaterMontant(ligne.cem100)}</td>
                  <td>${formaterMontant(ligne.depassement)}</td>
                  <td>${echapperHtml(ligne.obsDepassement)}</td>
                  <td>${formaterMontant(ligne.cem80)}</td>
                  <td>${formaterMontant(ligne.agent20)}</td>
                </tr>`,
            )
            .join('')}
          <tr class="subtotal">
            <td colspan="4">Total établissement</td>
            <td>${formaterMontant(groupe.totalEtablissement.montantActe)}</td>
            <td>${formaterMontant(groupe.totalEtablissement.cem100)}</td>
            <td>${formaterMontant(groupe.totalEtablissement.depassement)}</td>
            <td></td>
            <td>${formaterMontant(groupe.totalEtablissement.cem80)}</td>
            <td>${formaterMontant(groupe.totalEtablissement.agent20)}</td>
          </tr>`,
      )
      .join('');
    const total = rapport.totalGeneral;

    return `<!doctype html>
      <html lang="fr">
        <head>
          <meta charset="utf-8">
          <style>
            body { font-family: Arial, sans-serif; color: #172033; font-size: 9px; }
            h1 { font-size: 16px; margin: 0 0 8px; }
            p { margin: 0 0 14px; font-size: 11px; }
            table { width: 100%; border-collapse: collapse; }
            th, td { border: 1px solid #cbd5e1; padding: 5px; text-align: left; }
            th { background: #e2e8f0; font-size: 8px; }
            .group { font-weight: bold; background: #f1f5f9; }
            .subtotal, tfoot { font-weight: bold; background: #e2e8f0; }
            @page { size: A4 landscape; }
          </style>
        </head>
        <body>
          <h1>État des retenues des frais médicaux – Paie du mois de ${echapperHtml(mois)}</h1>
          <p>Matricule : ${echapperHtml(rapport.im)} | Agent : ${echapperHtml(rapport.nomPrenom)}</p>
          <table>
            <thead><tr>
              <th>Date acte</th><th>Bénéficiaire</th><th>Établissement</th><th>Acte</th>
              <th>Montant acte</th><th>100% CEM</th><th>Dépassement</th><th>Observation</th>
              <th>80% CEM</th><th>20% Agent</th>
            </tr></thead>
            <tbody>${groupes}</tbody>
            <tfoot><tr>
              <td colspan="4">Total général</td>
              <td>${formaterMontant(total.montantActe)}</td>
              <td>${formaterMontant(total.cem100)}</td>
              <td>${formaterMontant(total.depassement)}</td>
              <td></td>
              <td>${formaterMontant(total.cem80)}</td>
              <td>${formaterMontant(total.agent20)}</td>
            </tr></tfoot>
          </table>
        </body>
      </html>`;
  }
}
