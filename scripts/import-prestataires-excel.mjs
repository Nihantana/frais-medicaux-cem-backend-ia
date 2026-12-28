import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import XLSX from 'xlsx';
import puppeteer from 'puppeteer';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../dist/generated/prisma/client.js';
import { env } from '../dist/common/settings/env.validator.js';

if (env.NODE_ENV === 'production') {
  throw new Error(
    'Cet ancien script importe des identifiants et conventions de démonstration ; utilisez la page admin « Import Excel ».',
  );
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const defaultWorkbook = 'D:/AVOTRASINA/DATA FRM/LISTE PRESTATAIRE.xlsx';
const workbookPath = process.argv[2]?.trim() || defaultWorkbook;
const outputDir = path.join(projectRoot, env.STORAGE_ROOT, env.STORAGE_PDF_DIR, env.STORAGE_PDF_CONVENTION_DIR);

const addressOverrides = new Map([
  ['CDS - AMBATOMENA', { address: 'Ambatomena, Fianarantsoa', source: 'Adresse publique à vérifier.' }],
  ['PHARMACIE DES PLATEAUX', { address: "Lot II P 141 / 0610 H 0020, rue de l'Hôpital, Tambohobe, Fianarantsoa", source: 'Adresse publique à vérifier.' }],
  ['CLINIQUE SAINT LAURENT', { address: 'Lot 31, boulevard de la Libération, parcelle 32/23, Cité des Douanes, Toamasina', source: 'Adresse issue d’un arrêté public.' }],
  ['CENTRE MEDICAL SOAVA', { address: 'Rue Pasteur Rabe Jean, lot F77 parcelle 14/32, Ambohijafy Sud, Toamasina', source: 'Adresse publique à vérifier.' }],
  ['PHARMACIE BAZAR BE', { address: 'Angle rue Bertho et rue Bouvet, place du Marché, Toamasina 501', source: 'Adresse publique à vérifier.' }],
  ['PHARMACIE TSARASANDRY', { address: "Immeuble NY HAVANA, boulevard de l’O.U.A., Toamasina 501", source: 'Adresse publique à vérifier.' }],
  ['POLYCLINIQUE NEXT CMM ANTSIRANANA', { address: '2, rue de la Fraternité, fokontany Scama, Antsiranana', source: 'Adresse issue d’un arrêté public.' }],
  ['PHARMACIE HENINTSOA', { address: 'Lot 201/206, rue Justin Bezara, Tanambao IV, Antsiranana 201', source: 'Adresse publique à vérifier.' }],
  ['HOPITAL PLACE KABARY', { address: 'Place Kabary, Antsiranana', source: 'Adresse publique à vérifier.' }],
  ['CLINIQUE MEDICO CHIRURGICALE RAOLI-SON', { address: 'Ruelle n° 3, Tanambao, Toliara', source: 'Adresse publique à vérifier.' }],
  ['CLINIQUE MEDICO CHIRURGICALE SAINT-PAUL', { address: 'Fokontany Andaboly, Toliara', source: 'Adresse issue d’un arrêté public.' }],
  ['PHARMACIE NY SOA', { address: 'BP 495, Betela Morafeno, Toliara', source: 'Adresse publique à vérifier.' }],
  ['SALFA', { address: 'Tobilehibe Farihimena, Antsirabe', source: 'Adresse publique à vérifier.' }],
  ['CENTRE MEDICAL HERINIAINA', { address: 'Antsirabe — adresse détaillée à confirmer', source: 'Aucune adresse détaillée fiable trouvée.' }],
  ['PHARMACIE KANACIA', { address: 'Tanambao 614, Tolagnaro — localité à vérifier', source: 'Incohérence entre la localité Excel et les sources publiques.' }],
]);

const serviceByCategory = {
  'HÔPITAUX & CLINIQUES': 'Consultations, soins médicaux, examens, hospitalisation et actes spécialisés selon convention.',
  'CABINETS & CENTRES MÉDICAUX': 'Consultations médicales, soins courants et actes spécialisés selon convention.',
  'LABORATOIRES & IMAGERIE': 'Analyses biologiques, examens d’imagerie et actes techniques selon convention.',
  'PHARMACIES & OPTIQUE': 'Délivrance de médicaments, produits de santé et prestations d’optique selon convention.',
  'AUTRES PRESTATAIRES DE SANTÉ': 'Prestations de santé et actes spécialisés selon convention.',
};

const localityAliases = new Map([['TOLIARA', 'TOLIARY']]);

function text(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim();
}

function normalize(value) {
  return text(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
}

function escapeHtml(value) {
  return text(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function parseDate(value) {
  const [month, day, year] = text(value).split('/').map(Number);
  if (!month || !day || !year) throw new Error(`Date Excel invalide: ${value}`);
  return new Date(Date.UTC(year < 100 ? 2000 + year : year, month - 1, day));
}

function dateLabel(date) {
  return new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'UTC' }).format(date);
}

function slug(value) {
  return normalize(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function conventionHtmlModern(provider, reference) {
  const services = provider.listePrestation;
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><style>
  @page{size:A4;margin:20mm 18mm 18mm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#1f2937;font-size:10.5pt;line-height:1.48;margin:0}.top{display:flex;justify-content:space-between;border-bottom:3px solid #0f766e;padding-bottom:12px;margin-bottom:24px}.brand{font-size:17pt;font-weight:700;color:#115e59}.subtitle{color:#64748b;font-size:9pt;margin-top:4px}.tag{font-size:8pt;color:#b45309;border:1px solid #fbbf24;border-radius:12px;padding:5px 10px;height:max-content}.title{text-align:center;font-size:17pt;letter-spacing:.5px;color:#0f3d3a;margin:20px 0 24px}.parties{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:22px}.card{border:1px solid #cbd5e1;border-radius:8px;padding:12px}.label{font-size:8pt;font-weight:700;text-transform:uppercase;color:#0f766e;letter-spacing:.5px;margin-bottom:6px}.card strong{display:block;font-size:11pt;margin-bottom:4px}.meta{font-size:9pt;color:#475569}.intro{margin-bottom:16px}.article{margin:15px 0}.article h2{font-size:11pt;color:#0f766e;margin:0 0 5px;text-transform:uppercase}.article p{margin:0;text-align:justify}.summary{background:#f0fdfa;border-left:4px solid #0f766e;padding:10px 12px;margin:16px 0}.signatures{display:grid;grid-template-columns:1fr 1fr;gap:40px;margin-top:38px;text-align:center}.signature{border-top:1px solid #94a3b8;padding-top:8px;min-height:72px}.footer{margin-top:24px;border-top:1px solid #cbd5e1;padding-top:7px;color:#64748b;font-size:8pt;display:flex;justify-content:space-between}
  </style></head><body><div class="top"><div><div class="brand">CAISSE D’EPARGNE DE MADAGASCAR</div><div class="subtitle">Convention de soins — Réf. ${escapeHtml(reference)}</div></div><div class="tag">PROJET DE DÉMONSTRATION</div></div>
  <div class="title">CONVENTION DE SOINS</div><div class="parties"><div class="card"><div class="label">Entre</div><strong>La Caisse d’Epargne de Madagascar</strong><div class="meta">21, rue Karija Tsaralalàna, Antananarivo<br>RCS : 2006B00449 · NIF : 2000008416<br>Statistique : 64 192 11 2006 0 10338<br>Représentée par son représentant habilité.</div></div><div class="card"><div class="label">Et</div><strong>${escapeHtml(provider.nom)}</strong><div class="meta">${escapeHtml(provider.adresse)}<br>Catégorie : ${escapeHtml(provider.categorie)}<br>Statut : ${escapeHtml(provider.statut)}</div></div></div>
  <p class="intro">La présente convention définit les conditions dans lesquelles <strong>${escapeHtml(provider.nom)}</strong>, ci-après dénommé « le Prestataire », réalise des prestations de santé au bénéfice des salariés de la CEM et des membres de leur famille pris en charge.</p>
  <div class="summary"><strong>Prestations couvertes :</strong> ${escapeHtml(services)}<br><strong>Durée :</strong> du ${escapeHtml(dateLabel(provider.debut))} au ${escapeHtml(dateLabel(provider.fin))}</div>
  <div class="article"><h2>Article 1 — Objet</h2><p>Le Prestataire s’engage à réaliser les actes et services entrant dans son domaine d’activité, dans le respect des règles professionnelles applicables et des conditions de prise en charge communiquées par la CEM.</p></div>
  <div class="article"><h2>Article 2 — Conditions de prise en charge</h2><p>Les prestations sont réalisées sur présentation des justificatifs requis : prescription lorsque nécessaire, attestation de prise en charge et carte sociale, carte professionnelle ou carte de santé en cours de validité. Le Prestataire vérifie l’identité du bénéficiaire et conserve les pièces nécessaires à la facturation.</p></div>
  <div class="article"><h2>Article 3 — Facturation et règlement</h2><p>Les factures détaillées sont établies au nom du Prestataire et accompagnées des justificatifs prévus. Après contrôle et rapprochement des pièces, la CEM procède au règlement dans un délai indicatif de trente jours. Toute modification tarifaire fait l’objet d’un accord préalable écrit entre les parties.</p></div>
  <div class="article"><h2>Article 4 — Durée et renouvellement</h2><p>La présente convention est conclue pour une durée d’un an à compter de sa date de début. Son renouvellement est soumis à l’accord écrit des parties avant son échéance.</p></div>
  <div class="article"><h2>Article 5 — Résiliation</h2><p>Chaque partie peut résilier la convention moyennant un préavis écrit d’un mois. En cas de manquement grave ou répété aux obligations contractuelles, la résiliation peut intervenir sans préavis après notification du manquement.</p></div>
  <div class="article"><h2>Article 6 — Règlement des différends</h2><p>Les parties recherchent prioritairement une solution amiable. À défaut, le litige est soumis aux juridictions compétentes du lieu de signature de la convention.</p></div>
  <div class="article"><h2>Article 7 — Domiciliation</h2><p>La CEM élit domicile à son siège social. Le Prestataire élit domicile à l’adresse indiquée dans la présente convention.</p></div>
  <p style="margin-top:22px">Fait en deux exemplaires, le ${escapeHtml(dateLabel(new Date()))}.</p><div class="signatures"><div><div class="signature">Pour la Caisse d’Epargne de Madagascar<br><br>Nom, qualité et signature</div></div><div><div class="signature">Pour ${escapeHtml(provider.nom)}<br><br>Nom, qualité et signature</div></div></div><div class="footer"><span>Document généré à partir de la liste Excel des prestataires.</span><span>${escapeHtml(reference)}</span></div></body></html>`;
}

function conventionHtml(provider, reference) {
  const services = provider.listePrestation;
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><style>
  @page{size:A4;margin:22mm 20mm 20mm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#111;font-size:10.5pt;line-height:1.5;margin:0}.header{text-align:center;border-bottom:1px solid #111;padding-bottom:10px;margin-bottom:24px}.institution{font-size:13pt;font-weight:700;text-transform:uppercase}.address{font-size:9pt;margin-top:4px}.reference{text-align:right;font-size:9pt;margin:0 0 22px}.title{text-align:center;font-size:15pt;font-weight:700;text-transform:uppercase;margin:0 0 24px}.parties{margin-bottom:20px}.party{margin:0 0 12px}.party-label{display:inline-block;width:84px;font-weight:700}.party-name{font-weight:700}.party-details{margin-left:84px}.intro{text-align:justify;margin:18px 0}.article{margin:15px 0;text-align:justify}.article h2{font-size:10.5pt;margin:0 0 4px;font-weight:700}.article p{margin:0}.details{border:1px solid #777;padding:9px 11px;margin:18px 0}.details p{margin:3px 0}.signing{margin-top:24px}.signatures{display:grid;grid-template-columns:1fr 1fr;gap:35px;margin-top:42px;text-align:center}.signature{min-height:70px}.footer{margin-top:26px;padding-top:6px;border-top:1px solid #999;font-size:8pt;text-align:center}
  </style></head><body><div class="header"><div class="institution">CAISSE D&#39;EPARGNE DE MADAGASCAR</div><div class="address">21, rue Karija Tsaralalana - Antananarivo</div></div>
  <p class="reference">Réf. : ${escapeHtml(reference)}</p><h1 class="title">Convention de soins</h1>
  <div class="parties"><p class="party"><span class="party-label">Entre :</span><span class="party-name">La Caisse d&#39;Epargne de Madagascar</span><br><span class="party-details">RCS : 2006B00449 - NIF : 2000008416 - STAT : 64 192 11 2006 0 10338, représentée par son représentant habilité.</span></p>
  <p class="party"><span class="party-label">Et :</span><span class="party-name">${escapeHtml(provider.nom)}</span><br><span class="party-details">${escapeHtml(provider.adresse)}<br>Catégorie : ${escapeHtml(provider.categorie)} - Statut : ${escapeHtml(provider.statut)}</span></p></div>
  <p class="intro">Il a été convenu ce qui suit :</p>
  <div class="details"><p><strong>Prestations concernées :</strong> ${escapeHtml(services)}</p><p><strong>Durée de la convention :</strong> du ${escapeHtml(dateLabel(provider.debut))} au ${escapeHtml(dateLabel(provider.fin))}</p></div>
  <div class="article"><h2>Article 1 - Objet</h2><p>Le Prestataire s'engage à réaliser les actes et services entrant dans son domaine d'activité, dans le respect des règles professionnelles applicables et des conditions de prise en charge communiquées par la Caisse d'Epargne de Madagascar.</p></div>
  <div class="article"><h2>Article 2 - Conditions de prise en charge</h2><p>Les prestations sont réalisées sur présentation des justificatifs requis. Le Prestataire vérifie l'identité du bénéficiaire et conserve les pièces nécessaires à la facturation.</p></div>
  <div class="article"><h2>Article 3 - Facturation et règlement</h2><p>Les factures détaillées sont établies au nom du Prestataire et accompagnées des justificatifs prévus. Après contrôle des pièces, la Caisse d'Epargne de Madagascar procède au règlement dans un délai indicatif de trente jours. Toute modification tarifaire fait l'objet d'un accord écrit entre les parties.</p></div>
  <div class="article"><h2>Article 4 - Durée et renouvellement</h2><p>La présente convention est conclue pour la durée indiquée ci-dessus. Son renouvellement est soumis à l'accord écrit des parties avant son échéance.</p></div>
  <div class="article"><h2>Article 5 - Résiliation</h2><p>Chaque partie peut résilier la convention moyennant un préavis écrit d'un mois. En cas de manquement grave ou répété, la résiliation peut intervenir après notification du manquement.</p></div>
  <div class="article"><h2>Article 6 - Règlement des différends</h2><p>Les parties recherchent prioritairement une solution amiable. À défaut, le litige est soumis aux juridictions compétentes du lieu de signature de la convention.</p></div>
  <div class="article"><h2>Article 7 - Domiciliation</h2><p>La Caisse d'Epargne de Madagascar élit domicile à son siège social. Le Prestataire élit domicile à l'adresse indiquée dans la présente convention.</p></div>
  <p class="signing">Fait en deux exemplaires, le ${escapeHtml(dateLabel(new Date()))}.</p><div class="signatures"><div class="signature">Pour la Caisse d'Epargne de Madagascar<br><br>Nom, qualité et signature</div><div class="signature">Pour ${escapeHtml(provider.nom)}<br><br>Nom, qualité et signature</div></div><div class="footer">Convention de soins - ${escapeHtml(reference)}</div></body></html>`;
}

async function main() {
  const refreshConventions = process.argv.includes('--refresh-conventions');
  const workbook = XLSX.readFile(workbookPath, { cellDates: false });
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets.Liste, { defval: null, raw: false });
  const referenceRows = XLSX.utils.sheet_to_json(workbook.Sheets['Localité'], { header: 1, defval: null, raw: false }).slice(1);
  const categoryRows = XLSX.utils.sheet_to_json(workbook.Sheets['Catégorie'], { header: 1, defval: null, raw: false }).slice(1);
  const localities = [...new Set(referenceRows.map((row) => text(row[0])).filter(Boolean))];
  const categories = [...new Set(categoryRows.map((row) => text(row[0])).filter(Boolean))];
  const providers = rows.filter((row) => text(row['Nom de l\'établissement']));
  if (!providers.length) throw new Error('Aucun prestataire trouvé dans l’onglet Liste.');

  await fs.mkdir(outputDir, { recursive: true });
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL }) });
  let createdProviders = 0;
  let existingProviders = 0;
  try {
    await prisma.$connect();
    const categoryIds = new Map();
    for (const name of categories) {
      const existing = await prisma.categoriePrestataire.findFirst({ where: { nom: name } });
      const record = existing ?? await prisma.categoriePrestataire.create({ data: { nom: name } });
      categoryIds.set(normalize(name), record.id);
    }
    const localityIds = new Map();
    for (const name of localities) {
      const existing = await prisma.lieu.findFirst({ where: { nom: name } });
      const record = existing ?? await prisma.lieu.create({ data: { nom: name } });
      localityIds.set(normalize(name), record.id);
    }
    const page = await browser.newPage({ });
    for (const [index, row] of providers.entries()) {
      const name = text(row['Nom de l\'établissement']).replace(/^\s+/, '');
      const key = normalize(name);
      const locality = text(row.Localite);
      const category = text(row['Catégorie']);
      const override = addressOverrides.get(key);
      const address = text(row.Adresse) || override?.address || `${locality} — adresse à compléter`;
      const prestation = text(row['Acte / Prestation']) || serviceByCategory[normalize(category)] || 'Prestations de santé selon convention.';
      const observation = [override?.source, !text(row.Adresse) ? 'Adresse complétée ou estimée à partir de sources publiques.' : null, !text(row['Acte / Prestation']) ? 'Prestations complétées par catégorie pour la démonstration.' : null].filter(Boolean).join(' ');
      const nif = `99${String(index + 1).padStart(8, '0')}`;
      const stat = `99${String(index + 1).padStart(15, '0')}`;
      const lieuID = localityIds.get(localityAliases.get(normalize(locality)) || normalize(locality));
      const categorieID = categoryIds.get(normalize(category));
      if (!lieuID || !categorieID) throw new Error(`Référentiel introuvable pour ${name}.`);
      const existing = await prisma.prestataire.findFirst({ where: { nom: name, lieuID } });
      if (existing && !refreshConventions) { existingProviders++; continue; }
      const reference = `CEM-${new Date().getUTCFullYear()}-${String(index + 1).padStart(3, '0')}`;
      const debut = parseDate(row['Date Début Convention']);
      const fin = parseDate(row['Date Fin Convention']);
      const provider = { nom: name, adresse: address, categorie: category, statut: normalize(row['Statut (Public/Privé)']) === 'PUBLIC' ? 'Public' : 'Privé', listePrestation: prestation, debut, fin };
      await page.setContent(conventionHtml(provider, reference), { waitUntil: 'load' });
      const fileName = `${reference}-${slug(name)}.pdf`;
      const absolutePdf = path.join(outputDir, fileName);
      await page.pdf({ path: absolutePdf, format: 'A4', printBackground: true, margin: { top: '20mm', right: '18mm', bottom: '18mm', left: '18mm' } });
      if (existing) {
        await prisma.prestataire.update({ where: { id: existing.id }, data: { conventionPath: `${env.STORAGE_PDF_DIR}/${env.STORAGE_PDF_CONVENTION_DIR}/${fileName}` } });
        existingProviders++;
        continue;
      }
      await prisma.prestataire.create({ data: { nom: name, adresse: address, statut: provider.statut === 'Public' ? 'PUBLIC' : 'PRIVE', nif, stat, dateDebutConvention: debut, dateFinConvention: fin, listePrestation: prestation, echeanceRenouvellement: text(row['échéances de renouvellement']) || null, echeanceResiliation: text(row['échéances de résiliation']) || null, observation: observation || null, lieuID, categorieID, conventionPath: `${env.STORAGE_PDF_DIR}/${env.STORAGE_PDF_CONVENTION_DIR}/${fileName}` } });
      createdProviders++;
    }
    await page.close();
    console.log(JSON.stringify({ workbookPath, localities: localities.length, categories: categories.length, providers: providers.length, createdProviders, existingProviders, outputDir }, null, 2));
  } finally {
    await browser.close();
    await prisma.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
