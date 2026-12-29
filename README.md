# Backend — Frais médicaux CEM

API de gestion des frais médicaux de la Caisse d'Épargne de Madagascar. Elle
fournit les référentiels, règles de prise en charge, factures, suivis T5/T6,
contrôle visuel et états de paie. Le frontend associé est dans
`../FRM_FRONTEND_IA`.

### Technologies

- NestJS
- Prisma
- PostgreSQL

### Structure du projet

```text
FRM_BACKEND_IA/
├── prisma/                 # schéma, modèles par domaine et migrations
├── private-data/           # données SQL de référence non publiques
├── scripts/                # seeds de démonstration
├── src/
│   ├── common/             # configuration et comportements transverses
│   ├── infrastructure/     # Prisma et stockage de fichiers
│   └── modules/            # authentification et domaines métier
└── test/                   # tests unitaires, d'intégration et e2e
```

### Démarrage local

Prérequis : Node.js, PostgreSQL, et Keycloak pour les routes authentifiées.
Depuis ce dossier, préparer la configuration locale puis démarrer l'API :

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm install
npx prisma generate
npx prisma migrate deploy
npm run start:dev
```

Adapter `.env` à l'instance PostgreSQL et Keycloak utilisée. L'API écoute sur
le port `3000` par défaut (variable `PORT`) et publie Swagger sur `/docs`,
ainsi que le document OpenAPI sur `/docs-json`. Tesseract est utilisé pour
l'OCR; Ollama est utilisé par le contrôle visuel, le rapprochement sémantique
et l'assistant global.

### États PDF envoyés par e-mail

Chaque agent peut avoir une adresse e-mail professionnelle (`email`) renseignée
dans sa fiche. Lorsqu'une facture est clôturée, les agents concernés par ses
lignes reçoivent chacun, séparément, leur état PDF limité à cette facture.
Les agents sans adresse e-mail ne sont pas contactés; le résultat de l'envoi
(envoyés, sans adresse ou en échec) est inclus dans la réponse de clôture.

Configurer le transport SMTP dans `.env` avec `SMTP_HOST`, `SMTP_PORT`,
`SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` et `SMTP_FROM`. Ces réglages peuvent
pointer vers le relais de messagerie de l'entreprise ou un fournisseur SMTP
gratuit; aucun service payant n'est imposé. Sans configuration valide, la
clôture est conservée et la réponse indique explicitement les e-mails non
envoyés.

Scripts de vérification :

```powershell
npm run build
npm test
npm run test:e2e
npm run lint
```

### Permissions par rôle

Le catalogue des permissions et les profils du cahier des charges sont
initialisés après le déploiement du schéma avec `npm run seed:access-control`.
Les droits par défaut sont définis par profil dans le code; seules les
modifications faites par un administrateur sont enregistrées en base. Le seed
est idempotent et conserve ces personnalisations. Il doit être exécuté sur la
base cible avant d’activer l’application avec les nouveaux contrôles d’accès.
Déployer d’abord les migrations Prisma avec `npx prisma migrate deploy`.

Les droits des utilisateurs authentifiés sont exposés par
`GET /auth/me/permissions`. Les API et l’interface utilisent les mêmes codes
de permission. Les fonctions hors périmètre du cahier des charges ne sont pas
accordées par défaut aux rôles métier; l’administrateur peut les attribuer
depuis la gestion des rôles et des utilisateurs.

Une permission supplémentaire accordée à un utilisateur expire après sept
jours. Le bénéficiaire reçoit une notification à l’octroi; la permission cesse
d’être effective à l’échéance et l’administrateur qui l’a accordée reçoit un
rappel. Les refus personnalisés restent appliqués jusqu’à leur réinitialisation.

### Import des directions, services et agences

La commande suivante importe le classeur Excel de manière idempotente :

```powershell
npm run seed:organizational-structures -- "D:/chemin/Sheet AGENCE & SERVICE.xlsx"
```

Sans argument, le script recherche le fichier
`D:/AVOTRASINA/DATA FRM/Sheet AGENCE & SERVICE.xlsx`. Il lit l’onglet
`Direction Service`, met à jour les libellés existants et ignore les lignes
de direction sans code de service. Les codes des agences, directions et services
constituent les clés d’identification.

Le seed nettoie aussi les anciens codes dynamiques obsolètes `OPERATEUR` et
`CHEF` présents dans la table des rôles: les affectations sont déplacées vers
`ASSISTANT` et `CHEF_SERVICE`, et leurs dérogations de permissions sont
conservées. Les valeurs historiques `OPERATEUR`, `ADJOINT`, `CHEF` et
`ADMINISTRATEUR` restent nécessaires dans l’enum technique pour la compatibilité
des anciennes factures et workflows.

### Import des actes et prestations

L’import administrateur est disponible dans la page des imports de référentiels.
Le classeur `.xlsx` doit contenir un onglet d’actes avec les colonnes attendues
(le nom `Acte et Prestation` est recommandé); les catégories peuvent aussi être
indiquées dans une colonne `Catégorie`, sans onglet séparé. Si plusieurs onglets
correspondent, l’import choisit celui contenant des lignes d’actes renseignées.
L’aperçu valide les codes, les catégories et les plafonds; toute ligne bloquée
empêche l’écriture entière. Les catégories sont rapprochées par leur nom sans
le préfixe numérique du classeur, et les actes déjà présents ne sont jamais
écrasés.

Les plafonds par acte restent individuels. Dans le classeur actuel, un plafond
annuel est partagé au niveau de la catégorie seulement si la même valeur est
renseignée pour tous les actes normaux de cette catégorie; sinon, il reste
rattaché à chaque acte. Un classeur normalisé peut préciser la portée annuelle
`ACTE` ou `CATEGORIE`; les portées et montants incompatibles sont bloqués.
`Exclu` définit le régime `EXCLU`, `DG` le régime `SUR_DECISION_DG`. Un plafond
annuel en MGA ou les colonnes `Nombre maximal par an` / `Unité du nombre
maximal` (séances) créent le plafond correspondant; les deux unités ne peuvent
pas être combinées pour un même acte.
Les cellules vides ne créent pas de plafond. La date d’effet (date courante à
Antananarivo) est affichée dans l’aperçu et vérifiée lors de la confirmation.

### Photos des cartes à l'import des bénéficiaires

Déposez les cartes professionnelles dans `data/images/cartes-professionnelles/`
et les cartes sociales dans `data/images/cartes-sociales/`. Pour une ligne sans
valeur `Nom sur la photo`, l’import cherche un fichier nommé
`{IDP}_{NOM} {Prénom}` (ex. `659AGT01_RANDRIANATOANDRO Tiana Andrianina`),
avec une extension `.jpg`, `.jpeg`, `.png` ou `.webp`. Le nom reste
personnalisable via la colonne facultative `Nom sur la photo`. Ces dossiers
sont créés automatiquement par le stockage lors de la recherche ou du dépôt.
Les uploads directs de cartes restent stockés sous un nom UUID.

### Conventions du code et de l'API

- La logique métier est regroupée par domaine sous `src/modules/<module>`.
- Les dossiers `repositories/`, `use-cases/`, `dtos/` et `types/` organisent
  les accès aux données, cas d'usage, contrats HTTP et types de module.
- Les noms de dossiers et chemins HTTP utilisent le kebab-case; les noms de
  méthodes utilisent le camelCase.
- Les contrats partagés d'un module restent dans ses types. Les formes propres
  aux requêtes Prisma restent locales au dépôt qui les utilise.
- Les contrôleurs décrivent les réponses dans Swagger; les routes de fichiers
  documentent leur réponse binaire au lieu d'un DTO JSON.
- L'interface Swagger est disponible sur `/docs`, et le document OpenAPI sur
  `/docs-json`. Le frontend génère ses types avec `npm run api:types` dans
  `FRM_FRONTEND_IA`.
- Pour les demandes de suppression, consulter les routes de chaque contrôleur;
  les opérations usuelles sont `DELETE /<collection>/:id` puis les actions de
  validation ou de rejet.

Les routes ont été renommées sans alias de compatibilité. Les principaux
préfixes sont :

| Resource                  | Prefix                       |
| ------------------------- | ---------------------------- |
| Agents                   | `/agents`                    |
| Catégories d'agents      | `/agent-categories`          |
| Familles d'agents        | `/agent-families`            |
| Attestations             | `/attestations`              |
| Bénéficiaires            | `/beneficiaries`             |
| Actes                    | `/actes`                     |
| Catégories d'actes       | `/categories-actes`          |
| Plafonds                 | `/plafonds`                  |
| Prestataires             | `/providers`                 |
| Catégories de prestataire| `/provider-categories`       |
| Lieux                    | `/locations`                 |
| Structures organisationnelles | `/organizational-structures` |
| Factures                 | `/factures`                  |
| États de paie            | `/paies`                     |

Une attestation de prise en charge ne peut être approuvée que par un utilisateur
différent de celui qui l’a initiée. La règle est vérifiée par l’API et signalée
dans l’interface de validation.
| Assistant global         | `/assistant`                 |
| Audit et sessions        | `/audit`                     |
| Utilisateurs             | `/utilisateurs`              |

Les anciens préfixes et chemins d'action ne sont plus exposés. Les clients API
doivent utiliser les préfixes et les chemins normalisés ci-dessus.

### Audit et sessions

Les routes `/audit/actions`, `/audit/actions/stream` (SSE) et
`/audit/sessions` sont réservées aux administrateurs. Les mutations authentifiées
(`POST`, `PUT`, `PATCH`, `DELETE`) sont journalisées sans corps ni paramètres
de requête. Le flux temps réel diffuse les actions finalisées; la page se
reconnecte et recharge les données en cas d'interruption. Les événements SSE
sont locaux au processus backend : plusieurs instances exigent un mécanisme de
diffusion partagé.

La consultation des sessions utilise le compte de service Keycloak défini par
`KEYCLOAK_ADMIN_CLIENT_ID` et `KEYCLOAK_ADMIN_CLIENT_SECRET`. Dans le realm,
associer au client le scope client `kc-admin-api` et les rôles
`realm-management` nécessaires (`query-clients`, `view-clients`, `view-users`).

### Données de démonstration et référentiels

Le dépôt ne configure pas de commande `prisma db seed`. Les seeds de
démonstration et de scénarios de test ont été retirés; les commandes
d'initialisation métier restantes sont explicites dans `package.json`.

Le fichier `private-data/actes-et-plafonds.sql` contient des données de
référence. Il ne fait pas partie des migrations et ne doit être appliqué
qu'après vérification de son contenu et de la base cible.

Actes, catégories d'actes et plafonds sont gérés respectivement par
`/actes`, `/categories-actes` et `/plafonds`, avec les opérations CRUD.
Un plafond doit être rattaché à un seul acte ou à une seule catégorie. Son
unité `MONTANT` exige `montant` et exclut `nbSeances`; son unité `SEANCES`
exige `nbSeances` et exclut `montant`.
La création d'un acte peut aussi inclure ses plafonds dans `POST /actes`;
`POST /categories-actes` accepte de la même façon les plafonds partagés de la
catégorie. Les routes CRUD historiques, notamment `/plafonds`, restent
disponibles.

### Organisation du module Facturation

`src/modules/facturation/facturation.module.ts` compose les modules
fonctionnels des factures, du suivi, des pièces jointes, du contrôle visuel,
des notifications et des discussions.
`FacturationCoreModule` regroupe les services métier
partagés et leurs dépendances Nest (`PrismaModule`, `PlafondModule`,
`ReglesPriseEnChargeModule` et `StorageModule`). Les noms de fichiers suivent
le kebab-case et les classes de modules le suffixe `Module`.
La gestion transversale des comptes et la route `/utilisateurs` appartiennent
au `UtilisateurModule`, indépendant de Facturation et importé par
`AppModule`.

### Workflow Facturation

Les actions de workflow passent par `PATCH /factures/:id/statut`, avec un
`type` et les champs propres à l’action. `GET /factures/:id/transitions` expose
les actions disponibles et leurs champs requis. `GET /factures/:id/mouvements`
renvoie l’historique (filtrable par `type`) dans l’ordre de création; la date
du mouvement est métier et `createdAt` est son horodatage technique.
Les anciennes routes d’action `POST` et `GET /factures/:id/historique` ne sont
pas exposées; utiliser `PATCH /factures/:id/statut` et
`GET /factures/:id/mouvements`. `GET /utilisateurs?role=ADJOINT,CHEF` fournit
les valideurs disponibles. Les dates d’action sont limitées à la date
d’enregistrement de la facture et à aujourd’hui.

Les listes excluent `SUPPRIMEE` par défaut; `?statut=SUPPRIMEE` permet de
l’inclure. Les rôles sont désactivés par défaut; `PERMISSIONS_ROLES_ACTIVES=true`
active la table de permissions à confirmer.

### Suivi T5_x

Le suivi des consommations est indépendant de `FactureGlobale` :
`POST /factures/:id/suivis`, `GET /suivis`,
`PATCH /suivis/lignes/:ligneId` et `DELETE /suivis/lignes/:ligneId` gèrent les
saisies et recalculent la feuille à l’affichage. Les lignes d’une facture
`SUPPRIMEE` sont exclues des feuilles; une ligne déjà présente dans le T6 est
verrouillée. Les montants calculés sont renvoyés comme chaînes à deux
décimales. `GET /suivis` renvoie un `modele` (`PLAFOND_ANNUEL`, `SEANCES` ou
`PLAFOND_ACTE_ET_ANNUEL`) et les `colonnes` correspondantes. L’entête regroupe
les informations du bénéficiaire, de son agent, de sa direction et de son
service/agence. Chaque ligne expose toutes les clés de calcul, les clés
inapplicables étant `null`; les plafonds comprennent leur date d’effet et
l’indicateur de changement annuel. Les totaux utilisent `montantActe` et
`totalDepassement`.

### Lignes de facture et retenue sur salaire (T6)

Les lignes d’une facture globale sont adressées par son identifiant :
`POST /factures/:id/lignes`, `PUT /factures/:id/lignes/:ligneId`,
`DELETE /factures/:id/lignes/:ligneId` et `GET /factures/:id/lignes`.
Les montants calculés sont renvoyés comme chaînes à deux décimales. Les lignes
sont modifiables uniquement en `ENREGISTREE` ou `A_CORRIGER`; leur suppression
est physique. `GET /factures/:id/lignes/proposition?idp=&acteId=&dateActe=`
lit les dépassements T5_x sans les recopier automatiquement.
`numPec` est l’identifiant entier d’une `Attestation`; une attestation
introuvable ou déjà affectée à une autre ligne produit un avertissement.

`PATCH /factures/:id/retenue` ne saisit que la référence libre `refPaie` sur
les lignes sélectionnées. `moisAffectation` reste vide à la création et est
renseigné uniquement lors de la clôture mensuelle. Une facture clôturée refuse
les modifications; l'ajout d'une pièce jointe reste permis.
`GET /factures/:id/controle-totaux` compare les sommes des lignes aux montants
de la facture. L’envoi en validation et la validation exigent des totaux
concordants. Tout écart ou toute facture sans ligne bloque l’envoi en validation
et la validation.

### Clôture et états de paie

`POST /factures/:id/cloture` clôture une facture par requête. Le corps contient
`moisAffectation` (`AAAA-MM`) et `dateCloture` (`AAAA-MM-JJ`). La clôture
affecte le mois à la facture et à ses lignes T6, puis ajoute un mouvement
`CLOTURE`. Une facture déjà clôturée ne peut pas être réouverte par l'API.

Les routes `GET /paies`, `GET /paies/:mois/lignes`,
`GET /paies/:mois/consommation`, `GET /paies/:mois/etat` et
`GET /paies/:mois/agents/:im` sont en lecture seule. Elles utilisent les lignes
T6 affectées au premier jour du mois demandé, donc excluent les factures non
clôturées. Les montants sont renvoyés sous forme de chaînes décimales à deux
chiffres; les lignes sont paginées par défaut à 50, avec une limite maximale
de 200.

### Pièces jointes des factures

`POST /factures/:id/pieces-jointes` accepte un fichier multipart nommé
`fichier` (PDF, JPEG ou PNG, 10 Mo maximum). Le contenu est validé par sa
signature, indépendamment de son nom et du MIME déclaré. Une facture peut
contenir au plus 20 pièces jointes; l’ajout est permis dans tout statut sauf
`SUPPRIMEE`. Les fichiers sont stockés sous un nom UUID dans la catégorie
`factures` et leur nom d’origine est conservé après nettoyage.

`GET /factures/:id/pieces-jointes` liste les pièces; la route avec `:pieceId`
sert le fichier en ligne uniquement s’il appartient à la facture demandée.
`DELETE /factures/:id/pieces-jointes/:pieceId` est permis en `ENREGISTREE`,
`A_CORRIGER` ou `RETOURNEE`. Le détail `GET /factures/:id` expose aussi
`nombrePiecesJointes`.
