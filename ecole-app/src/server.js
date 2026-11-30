'use strict';
const app = require('./app');
const db = require('./db');
const PORT = process.env.PORT || 3000;
// Premier démarrage : jeu de démonstration (3 écoles) si la base est vide.
if (!process.env.NO_SEED && db.prepare('SELECT COUNT(*) n FROM schools').get().n === 0) require('./seed').run();
const srv = app.listen(PORT, '0.0.0.0', () => console.log(`Application école primaire démarrée sur le port ${PORT}`));
process.on('SIGTERM', () => srv.close(() => process.exit(0)));
