# Gestion d'école primaire — SaaS multi-écoles

Application web de gestion d'école primaire en **mode SaaS multi-écoles par défaut** (`MODE=saas`),
avec isolation stricte des données entre établissements conforme au guide « Isolation entre écoles »
(`docs/ISOLATION-MULTI-ECOLES.md`). Un mode `MODE=mono` (établissement unique) reste disponible en option.

> Déploiement et sauvegardes : `docs/DEPLOIEMENT.md`. Audit QA et corrections : `docs/RAPPORT-QA.md`.

Réalisé à partir du cahier des charges « Application de gestion d'école primaire »
(Dr Hamdi Hassen — ISG Sousse, 3LIG), puis étendu au modèle SaaS multi-écoles.

## 1. Démarrage en 3 commandes

```bash
npm install       # installe Express + SQLite (2 dépendances)
npm start         # démarre sur http://localhost:3000
```

Au premier démarrage, la base `data/ecole-saas.db` est créée **avec un jeu de démonstration** :
3 écoles (dont une suspendue), 17 élèves, 5 classes, 5 enseignants, notes, paiements, emploi du
temps, devoirs et messages. Base vierge : `NO_SEED=1 npm start`.

### Comptes de démonstration (mot de passe : `Ecole2026!`)

| Rôle | École | E-mail |
|---|---|---|
| Éditeur SaaS | — | super@ecole.tn (mot de passe `Super2026!`) |
| Administration | A · Aboul Kacem Chebbi | admin@ecole.tn |
| Comptabilité | A | compta@ecole.tn |
| Enseignant | A | prof.amel@ecole.tn |
| Parent | A | parent1@mail.tn |
| Élève | A | eleve1@ecole.tn |
| Administration | B · El Manar | admin@el-manar.tn |
| Parent | B | parent1@el-manar.tn |
| Administration | C · Ibn Sina (suspendue) | admin@ibnsina.tn |

Les écoles A et B servent de jeu de test d'isolation : leurs élèves portent des noms
reconnaissables (`E2026…` pour A, `B-Élève1…` pour B).



## 2. Tests

```bash
npm test          # 72 tests : isolation A↔B dans les deux sens, garde-fou, FK inter-écoles, quotas, règles métier, PDF
```
Les tests couvrent l'**isolation entre écoles** (lecture, écriture, listes, fichiers,
messagerie, dans les deux sens), le garde-fou central, les quotas d'abonnement, la suspension
d'une école, les 5 critères d'acceptation du cahier des charges, le RBAC, l'immuabilité des
messages, les moyennes pondérées, les conflits d'emploi du temps, le RGPD et le changement d'année.

### Migration d'une base mono-école existante

```bash
node src/migrate.js data/ecole.db     # l'ancienne base devient l'école n°1
```

## 3. Ce qui est implémenté (chapitre par chapitre)

| Chapitre | Contenu |
|---|---|
| 4. Inscriptions | Formulaire public de pré-inscription, validation/refus par l'administration, création automatique du dossier élève **et du compte parent** (mot de passe temporaire), affectation automatique par niveau avec contrôle des effectifs, import/export CSV |
| 5. Emploi du temps | Créneaux par classe/matière/enseignant/salle, **détection des conflits** (enseignant, salle, classe), vues semaine et jour |
| 6-7. Notes | Évaluations (contrôle/examen, 3 trimestres, barème), notes contrôlées (0..barème, pas de doublon, élève de la classe), **moyennes pondérées par coefficient**, rang, bulletin **PDF** |
| 8. Paiements | Grille tarifaire, paiements (espèces, virement, mobile money, chèque), numéro de reçu, **solde recalculé**, reçu **PDF**, message automatique au parent, **journal des envois**, relances d'impayés, export comptable |
| 9. Devoirs | Publication + pièce jointe, notification des élèves et parents, dépôt de fichiers par l'élève (remplacement avant la date limite), correction publiée, notation, statut « vu » par le parent, correction visible seulement après la date de remise |
| 10. Messagerie | Messages, annonces par audience, brouillons, fils de discussion, RBAC strict (qui peut écrire à qui), **messages envoyés immuables** (garanti aussi par un trigger SQLite), masquage côté destinataire, historique d'accès |
| 11. Sécurité | Rôles admin/enseignant/parent/élève/comptable, mots de passe hachés (scrypt + sel), sessions, limitation des tentatives, en-têtes de sécurité + CSP, requêtes préparées partout, fichiers protégés par autorisation, HTTPS en production |
| 12. RGPD | Consentement explicite, export des données personnelles, droit à l'effacement (anonymisation), journal des accès, traçabilité |
| 13. Base de données | 22 tables, `annee_scolaire` sur toutes les tables métier, **suppression logique** (`deleted_at`) partout, index, clés étrangères |
| 15. Journal | `audit_log` : qui, quand, entité, **anciennes et nouvelles valeurs**, consultable dans l'interface |
| 19. Année scolaire | Passage à l'année suivante **par école**, historique conservé, classes et grille reportées |
| **SaaS multi-écoles** | Table `schools`, `school_id` partout, école issue de la session, filtre centralisé avec garde-fou, espace éditeur (création/provisionnement d'école, formules, suspension, MRR), ouverture d'école par le super-admin, quotas, migration mono → multi |

## 4. Architecture

```
src/
  db.js       schéma multi-écoles (25 tables), index, triggers d'immuabilité
  tenant.js   isolation : connexion liée à une école + garde-fou (filtre en un seul endroit)
  migrate.js  migration d'une base mono-école vers le multi-écoles
  app.js      API REST Express : auth, RBAC, CRUD contrôlé, règles métier, PDF
  util.js     hachage, audit, notifications, soldes, messages système
  pdf.js      générateur PDF sans dépendance (reçus, bulletins)
  seed.js     jeu de démonstration réaliste
public/
  index.html  coque PWA
  css/app.css design responsive, mode sombre, accessibilité AA
  js/app.js   SPA : routeur, vues par rôle, formulaires, calendrier
  sw.js       service worker (coque hors-ligne, données jamais mises en cache)
tests/run.js  72 tests d'acceptation et d'isolation A↔B
```

Stack : Node.js + Express + SQLite (better-sqlite3). Aucune dépendance front, PWA installable.

## 5. Obtenir une URL publique

L'application n'est pas hébergée : elle tourne sur la machine où tu la lances.
Pour une vraie adresse HTTPS, deux options simples :

- **Render / Railway / Fly.io** : dépôt GitHub, build `npm install`, start `npm start`,
  volume persistant monté sur `data/` (sinon la base est effacée à chaque redéploiement).
- **VPS** : `npm install --omit=dev`, reverse proxy Nginx + certificat Let's Encrypt,
  `NODE_ENV=production` (force la redirection HTTPS), service systemd.

Variables d'environnement : `PORT`, `DB_PATH`, `UPLOAD_DIR`, `NO_SEED=1`, `NODE_ENV=production`, `STRICT_TENANT=0` (désactive le garde-fou, déconseillé).

## 6. Limites connues

- Mono-base SQLite : pour plusieurs serveurs, prévoir PostgreSQL et sa sécurité au niveau des lignes (RLS) en second rideau.
- E-mails et SMS : journalisés (mode démonstration). Brancher SendGrid/Twilio dans `util.js → notify()`.
- Paiement en ligne : non inclus (saisie manuelle par la comptabilité, comme demandé).
