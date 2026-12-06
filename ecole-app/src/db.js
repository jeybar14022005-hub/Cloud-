'use strict';
/**
 * Schéma multi-écoles (SaaS).
 * Règle : chaque table métier porte school_id NOT NULL + annee_scolaire + deleted_at.
 * Seules les tables globales (plans) ne portent pas school_id.
 */
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

// Sur Vercel, seul /tmp est inscriptible (et non persistant).
const DB_PATH = process.env.DB_PATH
  || (process.env.VERCEL ? '/tmp/ecole-saas.db' : path.join(__dirname, '..', 'data', 'ecole-saas.db'));
if (DB_PATH !== ':memory:') fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');
db.pragma('foreign_keys = ON');

// ------------------------------------------------------------------ tables globales
db.exec(`
CREATE TABLE IF NOT EXISTS plans (
  code TEXT PRIMARY KEY,
  libelle TEXT NOT NULL,
  prix_mensuel REAL NOT NULL DEFAULT 0,
  max_eleves INTEGER NOT NULL DEFAULT 100,
  max_utilisateurs INTEGER NOT NULL DEFAULT 20,
  fonctionnalites TEXT
);

CREATE TABLE IF NOT EXISTS schools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'trial' CHECK (status IN ('trial','active','suspended','archived')),
  plan TEXT NOT NULL DEFAULT 'basic' REFERENCES plans(code),
  subscription_end TEXT,
  annee_courante TEXT NOT NULL,
  adresse TEXT, telephone TEXT, url_publique TEXT,
  contact_email TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);
`);

// ------------------------------------------------------------------ tables par école
const TENANT_DDL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER REFERENCES schools(id),          -- NULL uniquement pour le super-administrateur
  email TEXT NOT NULL UNIQUE,                         -- unique dans toute la base (cf. guide §6)
  password_hash TEXT NOT NULL,
  nom TEXT NOT NULL, prenom TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('super_admin','admin','enseignant','parent','eleve','comptable')),
  telephone TEXT,
  actif INTEGER NOT NULL DEFAULT 1,
  consentement_rgpd INTEGER NOT NULL DEFAULT 0,
  consentement_date TEXT,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  CHECK ((role = 'super_admin' AND school_id IS NULL) OR (role <> 'super_admin' AND school_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  school_context INTEGER REFERENCES schools(id)      -- école « ouverte » par le super-admin (côté serveur)
);

CREATE TABLE IF NOT EXISTS enseignants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  user_id INTEGER REFERENCES users(id),
  nom TEXT NOT NULL, prenom TEXT NOT NULL, email TEXT, telephone TEXT, specialite TEXT,
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS salles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  nom TEXT NOT NULL, capacite INTEGER NOT NULL DEFAULT 25, disponible INTEGER NOT NULL DEFAULT 1,
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  niveau TEXT NOT NULL, section TEXT NOT NULL DEFAULT 'A', capacite_max INTEGER NOT NULL DEFAULT 25,
  enseignant_titulaire_id INTEGER REFERENCES enseignants(id),
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS matieres (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  nom TEXT NOT NULL, coefficient REAL NOT NULL DEFAULT 1, niveau TEXT NOT NULL DEFAULT 'Tous',
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS affectations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  enseignant_id INTEGER NOT NULL REFERENCES enseignants(id),
  matiere_id INTEGER NOT NULL REFERENCES matieres(id),
  classe_id INTEGER NOT NULL REFERENCES classes(id),
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS eleves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  user_id INTEGER REFERENCES users(id),
  matricule TEXT NOT NULL,
  nom TEXT NOT NULL, prenom TEXT NOT NULL, date_naissance TEXT, sexe TEXT, adresse TEXT,
  photo_url TEXT, antecedents_medicaux TEXT,
  parent_user_id INTEGER REFERENCES users(id),
  tuteur_nom TEXT, tuteur_telephone TEXT,
  classe_id INTEGER REFERENCES classes(id),
  annee_entree TEXT, annee_scolaire TEXT NOT NULL,
  statut TEXT NOT NULL DEFAULT 'inscrit',
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT,
  UNIQUE (school_id, matricule)                       -- unicité PAR école (cf. guide §6)
);

CREATE TABLE IF NOT EXISTS pre_inscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  eleve_nom TEXT NOT NULL, eleve_prenom TEXT NOT NULL, date_naissance TEXT, niveau_souhaite TEXT,
  parent_nom TEXT NOT NULL, parent_email TEXT NOT NULL, parent_telephone TEXT,
  adresse TEXT, antecedents_medicaux TEXT,
  consentement INTEGER NOT NULL DEFAULT 0,
  statut TEXT NOT NULL DEFAULT 'en_attente' CHECK (statut IN ('en_attente','validee','refusee')),
  motif_refus TEXT, eleve_id INTEGER REFERENCES eleves(id),
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS creneaux (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  classe_id INTEGER NOT NULL REFERENCES classes(id),
  matiere_id INTEGER NOT NULL REFERENCES matieres(id),
  enseignant_id INTEGER NOT NULL REFERENCES enseignants(id),
  salle_id INTEGER REFERENCES salles(id),
  jour INTEGER NOT NULL CHECK (jour BETWEEN 1 AND 6),
  heure_debut TEXT NOT NULL, heure_fin TEXT NOT NULL,
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS evaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  titre TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'controle' CHECK (type IN ('controle','examen')),
  trimestre INTEGER NOT NULL CHECK (trimestre BETWEEN 1 AND 3),
  classe_id INTEGER NOT NULL REFERENCES classes(id),
  matiere_id INTEGER NOT NULL REFERENCES matieres(id),
  date TEXT, bareme REAL NOT NULL DEFAULT 20,
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  evaluation_id INTEGER NOT NULL REFERENCES evaluations(id),
  eleve_id INTEGER NOT NULL REFERENCES eleves(id),
  valeur REAL NOT NULL, commentaire TEXT,
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS absences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  eleve_id INTEGER NOT NULL REFERENCES eleves(id),
  date TEXT NOT NULL, motif TEXT, justifiee INTEGER NOT NULL DEFAULT 0, justification TEXT,
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS grille_tarifaire (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  libelle TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'scolarite',
  montant REAL NOT NULL, niveau TEXT NOT NULL DEFAULT 'Tous', echeance TEXT,
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS paiements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  eleve_id INTEGER NOT NULL REFERENCES eleves(id),
  montant REAL NOT NULL CHECK (montant > 0),
  date TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('especes','virement','mobile_money','cheque')),
  reference TEXT, libelle TEXT,
  numero_recu TEXT NOT NULL,
  solde_apres REAL,
  annee_scolaire TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT,
  UNIQUE (school_id, numero_recu)                     -- numéro de reçu unique par école
);

CREATE TABLE IF NOT EXISTS devoirs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  titre TEXT NOT NULL, description TEXT,
  matiere_id INTEGER NOT NULL REFERENCES matieres(id),
  classe_id INTEGER NOT NULL REFERENCES classes(id),
  enseignant_id INTEGER NOT NULL REFERENCES enseignants(id),
  date_remise TEXT NOT NULL, bareme REAL NOT NULL DEFAULT 20,
  piece_jointe TEXT, piece_jointe_nom TEXT,
  correction_fichier TEXT, correction_nom TEXT, correction_publiee INTEGER NOT NULL DEFAULT 0,
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS depots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  devoir_id INTEGER NOT NULL REFERENCES devoirs(id),
  eleve_id INTEGER NOT NULL REFERENCES eleves(id),
  fichiers TEXT NOT NULL DEFAULT '[]', commentaire_eleve TEXT,
  date_depot TEXT NOT NULL, en_retard INTEGER NOT NULL DEFAULT 0,
  note REAL, commentaire_enseignant TEXT, note_publiee INTEGER NOT NULL DEFAULT 0,
  vu_parent INTEGER NOT NULL DEFAULT 0, vu_parent_date TEXT,
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT,
  UNIQUE (devoir_id, eleve_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  expediteur_id INTEGER NOT NULL REFERENCES users(id),
  objet TEXT NOT NULL, corps TEXT NOT NULL,
  pieces_jointes TEXT NOT NULL DEFAULT '[]',
  eleve_id INTEGER REFERENCES eleves(id),
  thread_id INTEGER,
  statut TEXT NOT NULL DEFAULT 'envoye' CHECK (statut IN ('brouillon','envoye')),
  important INTEGER NOT NULL DEFAULT 0,
  type TEXT NOT NULL DEFAULT 'message' CHECK (type IN ('message','annonce','systeme')),
  audience TEXT, annee_scolaire TEXT NOT NULL, sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS message_destinataires (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  message_id INTEGER NOT NULL REFERENCES messages(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  lu_at TEXT, masque INTEGER NOT NULL DEFAULT 0,
  UNIQUE (message_id, user_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  titre TEXT NOT NULL, corps TEXT, lien TEXT,
  canal TEXT NOT NULL DEFAULT 'app', lu INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS journal_envois (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  type TEXT NOT NULL, destinataire_id INTEGER, destinataire_email TEXT,
  canal TEXT NOT NULL, statut TEXT NOT NULL, detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER REFERENCES schools(id),
  user_id INTEGER, user_email TEXT,
  action TEXT NOT NULL, entite TEXT NOT NULL, entite_id INTEGER,
  anciennes_valeurs TEXT, nouvelles_valeurs TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS acces_historique (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  user_id INTEGER NOT NULL, message_id INTEGER, thread_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS abonnements_factures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  periode TEXT NOT NULL, montant REAL NOT NULL, statut TEXT NOT NULL DEFAULT 'emise',
  date_emission TEXT NOT NULL DEFAULT (datetime('now')), date_paiement TEXT,
  UNIQUE (school_id, periode)
);
`;
db.exec(TENANT_DDL);

// ------------------------------------------------------------------ index (tous préfixés par l'école)
const IDX = [
  'eleves', 'classes', 'matieres', 'enseignants', 'salles', 'affectations', 'creneaux', 'evaluations',
  'notes', 'absences', 'paiements', 'grille_tarifaire', 'devoirs', 'depots', 'messages',
  'message_destinataires', 'notifications', 'journal_envois', 'audit_log', 'acces_historique',
  'pre_inscriptions', 'users', 'abonnements_factures'
];
for (const t of IDX) {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_${t}_school ON ${t}(school_id)`);
  const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
  if (cols.includes('annee_scolaire')) db.exec(`CREATE INDEX IF NOT EXISTS idx_${t}_annee ON ${t}(school_id, annee_scolaire)`);
}
db.exec('CREATE INDEX IF NOT EXISTS idx_eleves_classe ON eleves(school_id, classe_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_notes_eleve ON notes(school_id, eleve_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_paiements_eleve ON paiements(school_id, eleve_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_creneaux_classe ON creneaux(school_id, classe_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_msgdest_user ON message_destinataires(school_id, user_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(school_id, user_id)');

// ------------------------------------------------------------------ immuabilité des messages
db.exec(`
CREATE TRIGGER IF NOT EXISTS trg_messages_immuables_update BEFORE UPDATE ON messages
WHEN OLD.statut = 'envoye' BEGIN SELECT RAISE(ABORT, 'Un message envoye est immuable'); END;
CREATE TRIGGER IF NOT EXISTS trg_messages_immuables_delete BEFORE DELETE ON messages
WHEN OLD.statut = 'envoye' BEGIN SELECT RAISE(ABORT, 'Un message envoye ne peut pas etre supprime'); END;
`);

module.exports = db;
