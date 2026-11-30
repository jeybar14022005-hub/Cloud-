# Déploiement et exploitation

## Mode d'exécution
- `MODE=mono` (défaut) : **un seul établissement**, conforme au cahier des charges. L'espace
  éditeur SaaS (`/api/ecoles`) répond 404 et le jeu de démonstration ne crée qu'une école.
- `MODE=saas` : mode historique multi-écoles, réservé aux tests d'isolation (`tests/run.js`).

## Conteneur
```bash
cp .env.example .env
docker compose up -d --build
curl http://localhost:3000/healthz
```
Volumes persistants : `data/` (base SQLite), `uploads/` (pièces jointes), `backups/`.

## HTTPS
Le conteneur expose HTTP sur 3000 : **TLS doit être terminé par un proxy** (Caddy, Nginx, ou
le load-balancer de l'hébergeur). Exemple Caddy :
```
ecole.example.tn {
  reverse_proxy 127.0.0.1:3000
}
```
Caddy obtient et renouvelle le certificat automatiquement. Sans nom de domaine ni hébergeur
connecté, ce point reste **non vérifié** (voir rapport QA, exigence DEP-01).

## Sauvegardes
`scripts/backup.sh` utilise l'API `backup()` de SQLite (copie cohérente même avec WAL),
archive les pièces jointes et purge au-delà de 30 jours. À planifier :
```
0 2 * * * cd /srv/ecole && DB_PATH=./data/ecole.db ./scripts/backup.sh
```
Restauration : arrêter l'application, remplacer `data/ecole.db` par la sauvegarde, redémarrer,
vérifier `GET /healthz` puis une connexion réelle.

## Base de données
Le cahier des charges mentionne PostgreSQL. L'application utilise **SQLite** (mono-école,
un seul serveur) : ce choix est documenté comme écart, non comme conformité. Le passage à
PostgreSQL imposerait de réécrire la couche `src/db.js` et les requêtes `req.t.*`.

## Mots de passe
Hachage **scrypt** (Node `crypto`, KDF memory-hard recommandé par l'OWASP) avec sel aléatoire
et comparaison à temps constant. Écart assumé par rapport à bcrypt/Argon2 : même niveau de
protection, aucune dépendance native à compiler.

## Supervision
- `GET /healthz` : vivacité + accès base.
- Journal applicatif sur stdout (collecté par l'hébergeur).
- Erreurs 5xx : à brancher sur l'alerting de la plateforme d'hébergement.
