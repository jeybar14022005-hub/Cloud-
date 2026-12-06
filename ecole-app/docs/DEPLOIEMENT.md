# Déploiement et exploitation

## Mode d'exécution
- `MODE=saas` (défaut) : **multi-écoles (SaaS)** avec isolation stricte par `school_id`, espace
  éditeur (`/api/ecoles`) réservé au `super_admin`, et jeu de démonstration à 3 écoles
  (École A active, École B active, École C suspendue).
- `MODE=mono` (optionnel) : **un seul établissement**. L'espace éditeur SaaS (`/api/ecoles`)
  répond 404 et le jeu de démonstration ne crée qu'une école.

## Déploiement sur Render
Un Blueprint `render.yaml` est fourni à la racine du dépôt :
- **Blueprint** : dans Render → *New* → *Blueprint*, sélectionner ce dépôt. Il configure
  automatiquement `rootDir: ecole-app`, `buildCommand: npm ci --omit=dev`,
  `startCommand: node src/server.js`, `healthCheckPath: /healthz`, `NODE_VERSION=22`, `MODE=saas` et `NODE_ENV=production`.
- **Service manuel** : `Root Directory` = `ecole-app` (un `package.json` et un `package-lock.json`
  à la racine relaient aussi `npm ci --omit=dev` et `npm start` si le champ reste vide),
  `Build Command` = `npm ci --omit=dev`, `Start Command` = `npm start` (ou `node server.js` / `node src/server.js`),
  `Health Check Path` = `/healthz`.
- **Port** : lu depuis `process.env.PORT` (10000 par défaut sur Render), écoute sur `0.0.0.0`.
- **Persistance (plan payant)** : monter un *Persistent Disk* sur `/var/data` et définir
  `DB_PATH=/var/data/ecole-saas.db` et `UPLOAD_DIR=/var/data/uploads`. Sans disque (plan
  gratuit), la base SQLite est réinitialisée avec le jeu de démonstration à chaque redémarrage.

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
