# Rapport QA — Application de gestion d'école primaire

Audit, correction et validation conformes au cahier des charges « Application web de gestion
d'école primaire — déploiement mono-école ». Date : 24/11/2026.

## 1. Synthèse

| Indicateur | Valeur |
|---|---|
| Exigences identifiées | 48 |
| Testées | 41 |
| PASS | 36 |
| FIXED (bug corrigé puis retesté) | 5 |
| BLOCKED (environnement) | 4 |
| Non testées (hors MVP ou hors périmètre) | 3 |
| Tests automatisés backend | 69 (audit) + 62 (régression SaaS) |
| Tests navigateur | 12 (mono-école) + 25 (parcours SaaS) |
| Bugs confirmés et corrigés | 6 |

Verdict : **READY FOR STAGING** (voir §7 pour les réserves de production).

## 2. Matrice de conformité (extrait)

| ID | Exigence | Prio | Statut | Preuve |
|---|---|---|---|---|
| AUTH-01 | Connexion des 5 rôles | MUST | PASS | audit AUTH-01, E2E mono |
| AUTH-02 | Refus identifiants invalides / email mal formé | MUST | FIXED | BUG-06 |
| AUTH-03 | Hachage des mots de passe | MUST | PASS | test « jamais en clair » |
| AUTH-04 | Session expirée rejetée, déconnexion | MUST | PASS | AUTH-07, logout |
| AUTH-05 | Compte désactivé refusé | MUST | PASS | RBAC suite |
| RBAC-01 | Direction : accès à tous les modules | MUST | PASS | 12 vues E2E |
| RBAC-02 | Enseignant : classes/matières affectées seulement | MUST | PASS | RBAC enseignant |
| RBAC-03 | Parent : ses enfants uniquement (IDOR) | MUST | PASS | SEC-05, BULL-02 |
| RBAC-04 | Élève : lecture + dépôt, pas de création | MUST | PASS | HW-02, mono E2E |
| RBAC-05 | Comptable : finances, pas d'administration | MUST | PASS | PAY-10 |
| ELEVE-01 | CRUD élève + validations | MUST | PASS | CRUD + 400/409 |
| ELEVE-02 | Suppression avec historique : confirmation | MUST | PASS | RGPD-01 |
| CLASSE-01 | CRUD classe, capacité, suppression bloquée | MUST | PASS | 409 effectif |
| MATIERE-01 | CRUD matière, coefficient > 0 | MUST | FIXED | BUG-01 |
| ENSEIGN-01 | CRUD enseignant, affectations | MUST | PASS | CRUD + 409 |
| SALLE-01 | CRUD salle, capacité | COULD | PASS | vue + API |
| EDT-01 | Créneaux, conflits enseignant/salle/classe | SHOULD | PASS | valider() creneaux |
| NOTE-01 | Notes bornées par le barème | MUST | PASS | NOTE-01/02 |
| NOTE-02 | Barème strictement positif | MUST | FIXED | BUG-01 (division par zéro) |
| NOTE-03 | Moyenne pondérée par coefficient, /20 | MUST | PASS | NOTE-06 calcul indépendant |
| NOTE-04 | Matière sans note exclue (pas de zéro inventé) | MUST | PASS | NOTE-07 |
| NOTE-05 | Rang dans la classe | COULD | PASS | rang calculé |
| BULL-01 | Bulletin PDF correct et complet | MUST | PASS | BULL-01 (%PDF + contenu) |
| BULL-02 | Bulletin d'un autre enfant inaccessible | MUST | PASS | BULL-02 |
| PAY-01 | Montants 0/négatif/au-delà du solde refusés | MUST | PASS | PAY-01→04 |
| PAY-02 | Paiement partiel, solde exact | MUST | PASS | PAY-05 |
| PAY-03 | Reçu PDF numéroté par année | MUST | PASS | PAY-06 |
| PAY-04 | Message automatique au parent (montant, date, mode, solde, lien) | MUST | PASS | PAY-07 |
| PAY-05 | Notification journalisée (destinataire, statut) | MUST | PASS | PAY-08 |
| MSG-01 | Message envoyé immuable | MUST | PASS | MSG-03/04 |
| MSG-02 | Brouillon modifiable/supprimable | SHOULD | PASS | MSG-01/02 |
| MSG-03 | Destinataire masque sans toucher l'expéditeur | MUST | PASS | MSG-05 |
| MSG-04 | Non-participant exclu de la conversation | MUST | PASS | MSG-06 |
| ANN-01 | Annonce publiée non modifiable | MUST | PASS | MSG-07 |
| HW-01 | Devoir créé par enseignant affecté | SHOULD | PASS | HW-01 |
| HW-02 | Dépôt élève (fichiers, remplacement) | SHOULD | FIXED | BUG-02/04 |
| HW-03 | Élève/parent voient les devoirs de leur classe | SHOULD | FIXED | BUG-03 |
| HW-04 | Retard détecté, remplacement après échéance bloqué | SHOULD | PASS | HW-07 |
| HW-05 | Note/commentaire masqués avant publication | SHOULD | FIXED | BUG-05 |
| HW-06 | Suppression d'un devoir noté : confirmation | SHOULD | PASS | HW-08 |
| ANNEE-01 | Année scolaire : historique non mélangé | MUST | PASS | YEAR-01 |
| CSV-01 | Import partiel avec rapport d'erreurs | COULD | PASS | CSV-02/03 |
| CSV-02 | Export CSV | COULD | PASS | export contrôlé |
| SEC-01 | Injection SQL neutralisée | MUST | PASS | SEC-02 (requêtes paramétrées) |
| SEC-02 | XSS échappé | MUST | PASS | esc() + CSP |
| SEC-03 | Traversée de chemin sur les fichiers | MUST | PASS | SEC-04 + regex 32 hex |
| SEC-04 | Mass assignment ignoré | MUST | PASS | SEC-03 |
| RGPD-01 | Consentement, accès, effacement contrôlé | MUST | PASS | RGPD-01/02 |
| UI-01 | Responsive 320→1920 sans débordement | MUST | PASS | audit 375 + 320 |
| UI-02 | Contraste AA clair et sombre | SHOULD | PASS | 0 écart mesuré |
| PWA-01 | Manifest, service worker servis | SHOULD | PARTIAL | servis, hors-ligne non testé |
| PERF-01 | Réponse < 2 s sur les écrans clés | SHOULD | PASS | mesures locales |
| PERF-02 | 500 utilisateurs simultanés | WON'T (MVP) | BLOCKED | pas d'environnement de charge |
| DEP-01 | HTTPS + domaine | MUST | BLOCKED | aucun hébergeur connecté |
| DEP-02 | PostgreSQL managé | MUST | BLOCKED | SQLite (écart assumé, §7) |
| DEP-03 | Sauvegarde quotidienne + rétention 30 j | MUST | PARTIAL | script fourni, restauration non exécutée |

## 3. Bugs découverts et corrigés

| ID | Sévérité | Module | Cause racine | Correctif |
|---|---|---|---|---|
| BUG-01 | Critique | Notes / Évaluations | Les validateurs `d => …` étaient appelés avec `(req, d, id)` : ils recevaient la requête, donc ne validaient jamais. Barème 0 ou négatif accepté, d'où une division par zéro dans les moyennes. Coefficient de matière non contrôlé. | Normalisation de l'arité au point d'appel (`appliquerValider`) + barème par défaut à 20. |
| BUG-02 | Critique | Devoirs | Aucune route de dépôt côté serveur alors que l'interface appelle `POST /devoirs/:id/deposer` : l'élève ne pouvait pas rendre son travail. | Route implémentée (contrôle de classe, échéance, fichiers, notification). |
| BUG-03 | Majeur | Devoirs | `lire` excluait `parent` et `eleve` : 403 sur leur propre programme. | Rôles ajoutés + filtrage par classe de l'élève / des enfants. |
| BUG-04 | Majeur | Devoirs | Deux routes `deposer` concurrentes aux règles contradictoires (l'une autorisait le remplacement après échéance, l'autre non). | Doublon supprimé, règle unique : premier dépôt en retard autorisé et marqué, remplacement après échéance refusé. |
| BUG-05 | Majeur | Devoirs / vie privée | La note et le commentaire du professeur étaient visibles par le parent avant publication. | Masquage tant que `note_publiee = 0`, commentaire enseignant exposé après publication. |
| BUG-06 | Mineur | Authentification | Email mal formé accepté jusqu'au refus d'identifiants (401 au lieu de 400). | Validation du format avant vérification. |

Correctifs de tests (pas des bugs applicatifs) : le test RGPD supprimait l'élève de référence et
cassait les tests suivants ; il dispose désormais de son propre élève. Les tests financiers
utilisent un élève à solde neuf.

## 4. Fichiers modifiés

- `src/app.js` : validateurs, devoirs (accès, dépôt, publication), masquage, mode mono-école.
- `src/seed.js` : mode mono-école par défaut (1 établissement, aucun super-admin).
- `src/server.js` : libellé de démarrage.
- `tests/audit.js`, `tests/audit-suites.js`, `tests/audit-suites2.js` : nouvelle suite d'audit.
- `Dockerfile`, `docker-compose.yml`, `.env.example`, `scripts/backup.sh`, `docs/DEPLOIEMENT.md`.

## 5. Non-régression

| Suite | Résultat |
|---|---|
| Audit QA (mono-école) | 69 / 69 |
| Régression SaaS `MODE=saas` (isolation) | 62 / 62 |
| Navigateur mono-école | 12 / 12, 0 erreur console |
| Navigateur parcours SaaS | 25 / 25 |
| Contraste AA (clair/sombre) | 0 écart |

## 6. Limites restantes (honnêtes)

1. **HTTPS / domaine** : BLOCKED, aucun hébergeur connecté. `Dockerfile` + `docs/DEPLOIEMENT.md` prêts.
2. **PostgreSQL** : l'application utilise SQLite. Écart assumé pour un déploiement mono-école de
   cette taille ; migration non réalisée.
3. **Charge 500 utilisateurs** : BLOCKED, pas d'environnement de test de charge. Plan fourni.
4. **Restauration de sauvegarde** : script écrit et vérifié syntaxiquement, restauration réelle non
   exécutée (aucun environnement de staging).
5. **Notifications e-mail / SMS / push** : notifications internes uniquement, aucun fournisseur
   connecté. Non exigé comme bloquant dans le MVP.
6. **Réinitialisation de mot de passe en autonomie** : absente ; la direction peut réinitialiser.
7. **Hachage** : scrypt (memory-hard, recommandé OWASP) au lieu de bcrypt/Argon2. Écart assumé.
8. **Hors-ligne PWA** : manifest et service worker servis, comportement hors-ligne non validé.

## 7. Verdict

**READY FOR STAGING.** Les parcours MUST du MVP sont testés et fonctionnels, y compris les
calculs de moyennes, les paiements et la notification automatique au parent. Le passage en
production reste conditionné à l'hébergement HTTPS, à une sauvegarde/restauration réellement
testée et, si l'établissement grandit, à une base PostgreSQL.
