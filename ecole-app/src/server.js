'use strict';
const app = require('./app');
const db = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const NO_SEED = ['1', 'true', 'yes'].includes(String(process.env.NO_SEED || '').toLowerCase());

// Premier démarrage : jeu de démonstration si la base est vide.
if (!NO_SEED && db.prepare('SELECT COUNT(*) n FROM schools').get().n === 0) {
  require('./seed').run();
}

const srv = app.listen(PORT, '0.0.0.0', () => {
  const mode = process.env.MODE === 'mono' ? 'mono' : 'saas';
  console.log(`Application école primaire démarrée sur 0.0.0.0:${PORT} (mode ${mode})`);
});

// Recommended timeouts behind Render's load balancer to prevent 502 Bad Gateway errors.
srv.keepAliveTimeout = 120 * 1000;
srv.headersTimeout = 121 * 1000;

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`Signal ${signal} reçu, arrêt propre…`);
  const timer = setTimeout(() => {
    try { db.close(); } catch {}
    process.exit(0);
  }, 10000);
  timer.unref();
  srv.close(() => {
    try { db.close(); } catch {}
    process.exit(0);
  });
  if (typeof srv.closeIdleConnections === 'function') srv.closeIdleConnections();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
