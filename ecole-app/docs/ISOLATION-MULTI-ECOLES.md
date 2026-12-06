# Isolation entre écoles : ce qui a été fait, étape par étape

Correspondance avec le guide « Isolation entre écoles » (transformer une application
mono-école en SaaS multi-écoles).

## 1. Le principe

Chaque donnée appartient à une école. L'application ne montre que les données de l'école
de l'utilisateur connecté. **L'école vient de la session, jamais d'un paramètre d'URL.**

## 2. Étape 1 — lister les tables

Tables **appartenant à une école** (23) : `users, enseignants, salles, classes, matieres,
affectations, eleves, pre_inscriptions, creneaux, evaluations, notes, absences,
grille_tarifaire, paiements, devoirs, depots, messages, message_destinataires,
notifications, journal_envois, audit_log, acces_historique, abonnements_factures`.

Tables **globales** (3) : `schools` (les écoles), `plans` (les formules d'abonnement),
`sessions`. Dans le doute, une table a été classée comme appartenant à une école.

## 3. Étape 2 — table `schools` et colonne `school_id`

- `schools(id, slug, name, status, plan, subscription_end, annee_courante, adresse, telephone, url_publique, contact_email)`
- `school_id NOT NULL` sur **toutes** les tables métier (contrainte de clé étrangère + index).
- `users.school_id` est `NULL` uniquement pour le super-administrateur (l'éditeur du SaaS).
- Unicité **par école** : `UNIQUE(school_id, matricule)` pour les élèves et
  `UNIQUE(school_id, numero_recu)` pour les reçus. Les e-mails de connexion restent uniques
  dans toute la plateforme (deux écoles ne peuvent pas avoir le même identifiant).
- Migration d'une base mono-école existante : `node src/migrate.js chemin/ancienne-base.db`
  (l'ancienne base devient l'école n°1, toutes ses lignes reçoivent `school_id = 1`).

## 4. Étape 3 — l'école vient de la connexion

- À la connexion, l'école est enregistrée côté serveur dans la session (`sessions.school_context`).
- Le middleware `auth` recharge l'utilisateur puis fixe `req.school_id` **à partir de la session**.
- Aucune route n'accepte `school_id` en paramètre. Exemple correct : `GET /api/eleves`
  (le serveur sait déjà qui vous êtes), et non `/api/eleves?school_id=2`.
- Le super-administrateur ne peut « entrer » dans une école que via
  `POST /api/ecoles/:id/contexte`, qui écrit le choix **dans sa session serveur** et journalise
  l'opération (`ouverture_ecole` dans `audit_log`).

## 5. Étape 4 — filtrer en un seul endroit

`src/tenant.js` fournit une connexion liée à une école : `tenant.pourEcole(schoolId)`.
Toutes les routes passent par elle (`req.t.all/get/run`).

**Garde-fou (échec fermé)** : avant exécution, chaque requête touchant une table d'école est
vérifiée. Si elle ne contient pas `school_id`, elle est **refusée** (`ErreurIsolation`) au lieu
de s'exécuter. Une omission provoque donc une erreur visible, jamais une fuite silencieuse.
Une connexion sans école (`pourEcole(null)`) ne peut lire que les tables globales.

## 6. Étape 5 — les 8 zones de fuite, vérifiées une par une

| Zone | Traitement |
|---|---|
| Liens avec un numéro (`/eleve/123`) | Chaque lecture vérifie `id AND school_id` → un identifiant d'une autre école renvoie **404** |
| Fichiers | Un dossier par école (`uploads/ecole-<id>/`), nom de fichier aléatoire, contrôle d'accès avant envoi |
| Exports (CSV) | Requêtes filtrées par école |
| Recherche et statistiques | Tableau de bord, impayés, effectifs : tous filtrés |
| Tâches en arrière-plan | Relances d'impayés : l'école est passée **explicitement** (`sendSystemMessage({ schoolId })`), jamais déduite d'une session |
| Doublons | `UNIQUE(school_id, matricule)`, `UNIQUE(school_id, numero_recu)` ; numérotation des reçus propre à chaque école |
| Cache | Aucun cache serveur de données ; côté navigateur, le cache mémoire SPA (`ref()`) est préfixé par l'identifiant de l'école et vidé lors d'un changement d'école ou d'une déconnexion ; le service worker ne met **jamais** en cache `/api/*` |
| Noms d'utilisateur | E-mail unique dans toute la base (connexion sans ambiguïté entre écoles) |

Points complémentaires vérifiés : messagerie (destinataires limités à l'école, message d'une
autre école = 404), notifications et journal d'envois (toujours rattachés à l'école du
destinataire), historique d'accès aux messages, journal d'audit (une école ne voit que son
journal), import CSV.

## 7. Étape 6 — tester avec deux écoles fictives

Deux écoles réelles sont livrées dans la démo : **École A** (`ecole-aboukacem`) et
**École B** (`ecole-el-manar`), avec des noms reconnaissables (`E2026…` / `B-Élève1…`),
1 directeur, 1 enseignant, 1 parent et des paiements et notes de chaque côté.

Tests manuels puis automatisés (`npm test`, 72 tests, mode SaaS actif par défaut) : connexion avec l'école A et tentative
d'accès à **chaque** élément de l'école B, puis **l'inverse (B → A)** (un test dans un seul sens ne
prouve rien). Résultat attendu et vérifié : « refusé » (403) ou « introuvable » (404).

## 8. Étape 7 — automatiser

`tests/run.js` rejoue ces vérifications à chaque exécution :
- lecture (A → B **et** B → A) : `eleves, classes, matieres, enseignants, salles, affectations, creneaux, evaluations, notes, grille_tarifaire, absences, devoirs` par identifiant, moyennes, bulletin PDF, situation financière, reçu PDF, comptes, pré-inscriptions, messages ;
- écriture (A → B **et** B → A) : validation stricte de **toutes** les clés étrangères dans l'école (`enseignants.user_id`, `classes.enseignant_titulaire_id`, `affectations`, `eleves.classe_id/parent_user_id/user_id`, `evaluations`, `creneaux`, `notes`, `absences`, `devoirs`, `paiements`, `messages.eleve_id/destinataires`, `pre_inscriptions`) ;
- listes, statistiques et exports CSV (`eleves-export.csv`, `export/paiements.csv`) : aucune fuite dans les deux sens ;
- tâches de fond (`POST /api/impayes/relancer`) : notifications et rappels envoyés uniquement aux parents de l'école concernée ;
- rôles dans l'école : enseignant limité à ses classes/élèves affectés, parent limité à ses propres enfants.

## 9. Les comptes

- Mots de passe hachés avec sel (`scrypt`), jamais en clair.
- Chaque compte a une école et un rôle : `super_admin`, `admin`, `comptable`, `enseignant`, `parent`, `eleve`.
- Le super-administrateur (éditeur) est séparé des directeurs d'école.
- Mot de passe temporaire + changement obligatoire à la première connexion.
- Limitation des tentatives de connexion (12 / 15 min), sessions expirantes (8 h).

## 10. Ordre de travail suivi

1. Sauvegarde / versionnement (Git).
2. Liste des tables, puis `school_id` partout.
3. Connexion et session porteuses de l'école.
4. Filtre automatique en un seul endroit (`tenant.js`).
5. Vérification des 8 zones de fuite.
6. Tests avec deux écoles fictives, puis tests automatisés.

## 11. Ce qui reste optionnel (non demandé pour la V1)

- Double authentification pour les comptes de direction.
- Sécurité au niveau des lignes (RLS) côté PostgreSQL si migration depuis SQLite.
- Facturation automatique des abonnements (le modèle `abonnements_factures` est prêt).
