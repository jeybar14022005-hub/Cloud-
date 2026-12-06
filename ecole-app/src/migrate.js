'use strict';
/**
 * Migration d'une application MONO-ÉCOLE vers le schéma multi-écoles.
 * Usage : node src/migrate.js [chemin/vers/ancienne-base.db]
 * L'ancienne base devient l'école n°1 ; toutes ses données reçoivent school_id = 1.
 */
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const ANCIENNE = process.argv[2] || path.join(__dirname, '..', 'data', 'ecole.db');
if (!fs.existsSync(ANCIENNE)) { console.error('Base source introuvable : ' + ANCIENNE); process.exit(1); }

process.env.NO_SEED = '1';
const db = require('./db');                       // nouvelle base (data/ecole-saas.db)
const U = require('./util');
const src = new Database(ANCIENNE, { readonly: true });

const TABLES = ['enseignants', 'salles', 'classes', 'matieres', 'affectations', 'eleves', 'pre_inscriptions',
  'creneaux', 'evaluations', 'notes', 'absences', 'grille_tarifaire', 'paiements', 'devoirs', 'depots',
  'messages', 'message_destinataires', 'notifications', 'journal_envois', 'audit_log', 'acces_historique'];
const existe = t => src.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);

const p = existe('parametres') ? Object.fromEntries(src.prepare('SELECT cle,valeur FROM parametres').all().map(r => [r.cle, r.valeur])) : {};
const annee = p.annee_scolaire || (new Date().getFullYear() + '-' + (new Date().getFullYear() + 1));
const nom = p.nom_ecole || 'Mon école';

db.exec('BEGIN');
try {
  db.prepare('INSERT OR REPLACE INTO plans (code,libelle,prix_mensuel,max_eleves,max_utilisateurs) VALUES (?,?,?,?,?)').run('basic', 'Essentiel', 49, 150, 15);
  db.prepare('INSERT OR REPLACE INTO plans (code,libelle,prix_mensuel,max_eleves,max_utilisateurs) VALUES (?,?,?,?,?)').run('standard', 'Standard', 99, 500, 60);
  db.prepare('INSERT OR REPLACE INTO plans (code,libelle,prix_mensuel,max_eleves,max_utilisateurs) VALUES (?,?,?,?,?)').run('premium', 'Premium', 179, 2000, 250);
  const schoolId = db.prepare(`INSERT INTO schools (id,slug,name,status,plan,annee_courante,adresse,telephone,url_publique)
    VALUES (1,'mon-ecole',?,'active','basic',?,?,?,?)`).run(nom, annee, p.adresse_ecole || null, p.telephone_ecole || null, p.url_publique || null).lastInsertRowid;

  // comptes existants -> école 1
  if (existe('users')) {
    const cols = src.prepare('PRAGMA table_info(users)').all().map(c => c.name).filter(c => c !== 'school_id');
    const ins = db.prepare(`INSERT INTO users (school_id,${cols.join(',')}) VALUES (?,${cols.map(() => '?').join(',')})`);
    for (const r of src.prepare('SELECT * FROM users').all()) ins.run(schoolId, ...cols.map(c => r[c]));
  }
  for (const t of TABLES) {
    if (!existe(t)) continue;
    const cols = src.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name).filter(c => c !== 'school_id');
    const ins = db.prepare(`INSERT INTO ${t} (school_id,${cols.join(',')}) VALUES (?,${cols.map(() => '?').join(',')})`);
    for (const r of src.prepare(`SELECT * FROM ${t}`).all()) ins.run(schoolId, ...cols.map(c => r[c]));
    const n = src.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
    if (n) console.log(`  ${t.padEnd(24)} ${n} ligne(s) migrée(s)`);
  }
  db.exec('COMMIT');
  console.log(`\nMigration terminée : « ${nom} » est l'école n°${schoolId} (${annee}).`);
  console.log('Anciennes données conservées, filtrage par school_id actif.');
} catch (e) { db.exec('ROLLBACK'); console.error('Migration échouée :', e.message); process.exit(1); }
finally { try { src.close(); } catch {} try { db.close(); } catch {} }
