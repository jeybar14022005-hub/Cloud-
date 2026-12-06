'use strict';
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const db = require('./db');
const U = require('./util');
const tenant = require('./tenant');
const { recuPdf, bulletinPdf } = require('./pdf');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '15mb' }));

const UPLOAD_DIR = process.env.UPLOAD_DIR
  || (process.env.VERCEL ? '/tmp/ecole-uploads' : path.join(__dirname, '..', 'uploads'));
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Mode multi-écoles / SaaS par défaut (conforme au guide « Isolation entre écoles »).
// Définir MODE=mono pour désactiver l'espace éditeur SaaS.
const MONO = process.env.MODE === 'mono';

// ------------------------------------------------------------------ sécurité de base
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'");
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (process.env.NODE_ENV === 'production' && req.path !== '/healthz' && proto === 'http' && req.headers.host)
    return res.redirect(req.method === 'GET' || req.method === 'HEAD' ? 301 : 308, 'https://' + req.headers.host + req.url);
  next();
});
const tentatives = new Map();
function limiteLogin(req, res, next) {
  const now = Date.now();
  if (tentatives.size > 1000) {
    for (const [ip, arr] of tentatives) {
      const fresh = arr.filter(x => now - x < 15 * 60 * 1000);
      if (fresh.length) tentatives.set(ip, fresh); else tentatives.delete(ip);
    }
  }
  const k = req.ip || 'unknown';
  const t = (tentatives.get(k) || []).filter(x => now - x < 15 * 60 * 1000);
  if (t.length >= 12) return res.status(429).json({ error: 'Trop de tentatives. Réessayez dans 15 minutes.' });
  t.push(now); tentatives.set(k, t); req._tent = k; next();
}
const wrap = fn => (req, res, next) => { try { const r = fn(req, res, next); if (r && r.catch) r.catch(next); } catch (e) { next(e); } };
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

// ------------------------------------------------------------------ session, école, RBAC
function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : (req.query.token || '');
  if (!token) return bad(res, 'Non authentifié', 401);
  const s = db.prepare('SELECT * FROM sessions WHERE token=? AND expires_at>?').get(token, Date.now());
  if (!s) return bad(res, 'Session expirée', 401);
  const u = db.prepare('SELECT * FROM users WHERE id=? AND actif=1 AND deleted_at IS NULL').get(s.user_id);
  if (!u) return bad(res, 'Compte désactivé', 401);
  // L'école vient de la session (jamais d'un paramètre du navigateur).
  let schoolId = u.school_id;
  if (u.role === 'super_admin') schoolId = s.school_context || null;
  if (schoolId) {
    const e = U.ecole(schoolId);
    if (!e) return bad(res, 'École introuvable', 403);
    const etat = U.etatAbonnement(e);
    if (!etat.ok && u.role !== 'super_admin') return bad(res, etat.motif, 403);
    req.school = e;
  } else req.school = null;
  req.user = u; req.school_id = schoolId; req.token = token;
  // rôle effectif : le super-admin qui a ouvert une école agit comme administrateur de cette école
  req.role = (u.role === 'super_admin' && schoolId) ? 'admin' : u.role;
  req.t = tenant.pourEcole(schoolId);            // connexion liée à l'école
  next();
}
// Autorise si le rôle effectif OU le rôle réel correspond (le super-admin garde ses routes
// même lorsqu'il a ouvert une école pour intervenir en tant qu'administrateur).
const roles = (...r) => (req, res, next) => (r.includes(req.role) || r.includes(req.user.role)) ? next() : bad(res, 'Accès refusé pour ce rôle', 403);
const ecoleRequise = (req, res, next) => req.school_id ? next() : bad(res, 'Aucune école sélectionnée', 400);
const auditCtx = req => ({ ...req.user, school_id: req.school_id ?? req.user.school_id });
const pub = u => ({ id: u.id, email: u.email, nom: u.nom, prenom: u.prenom, role: u.role, telephone: u.telephone, must_change_password: !!u.must_change_password, consentement_rgpd: !!u.consentement_rgpd, school_id: u.school_id });
const ecolePub = e => e && ({ id: e.id, slug: e.slug, nom: e.name, status: e.status, plan: e.plan, abonnement_fin: e.subscription_end, annee: e.annee_courante, adresse: e.adresse, telephone: e.telephone, url_publique: e.url_publique, contact_email: e.contact_email });

app.post('/api/auth/login', limiteLogin, wrap((req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return bad(res, 'Email et mot de passe requis');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email))) return bad(res, 'Format d\'email invalide');
  const u = db.prepare('SELECT * FROM users WHERE lower(email)=lower(?) AND deleted_at IS NULL').get(email);
  if (!u || !u.actif || !U.verifyPassword(password, u.password_hash)) return bad(res, 'Identifiants invalides', 401);
  let ecoleInfo = null;
  if (u.school_id) {
    const e = U.ecole(u.school_id);
    if (!e) return bad(res, 'École introuvable', 403);
    const etat = U.etatAbonnement(e);
    if (!etat.ok) return bad(res, etat.motif, 403);
    ecoleInfo = ecolePub(e);
  }
  tentatives.delete(req._tent);
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token,user_id,expires_at,school_context) VALUES (?,?,?,?)')
    .run(token, u.id, Date.now() + 8 * 3600 * 1000, u.school_id || null);
  U.audit({ id: u.id, email: u.email, school_id: u.school_id }, 'connexion', 'users', u.id);
  res.json({ token, user: pub(u), ecole: ecoleInfo });
}));
app.post('/api/auth/logout', auth, wrap((req, res) => { db.prepare('DELETE FROM sessions WHERE token=?').run(req.token); res.json({ ok: true }); }));
app.get('/api/auth/me', auth, wrap((req, res) => res.json({ ...pub(req.user), ecole: ecolePub(req.school), peut_basculer: req.user.role === 'super_admin' })));
app.post('/api/auth/password', auth, wrap((req, res) => {
  const { ancien, nouveau } = req.body || {};
  if (!nouveau || nouveau.length < 8) return bad(res, 'Le mot de passe doit contenir au moins 8 caractères');
  if (!U.verifyPassword(ancien || '', req.user.password_hash)) return bad(res, 'Ancien mot de passe incorrect', 401);
  db.prepare('UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?').run(U.hashPassword(nouveau), req.user.id);
  U.audit(req.user, 'changement_mdp', 'users', req.user.id); res.json({ ok: true });
}));
app.post('/api/auth/consentement', auth, wrap((req, res) => {
  db.prepare("UPDATE users SET consentement_rgpd=1, consentement_date=datetime('now') WHERE id=?").run(req.user.id);
  U.audit(req.user, 'consentement_rgpd', 'users', req.user.id); res.json({ ok: true });
}));

// ------------------------------------------------------------------ pages publiques (résolues par le slug de l'école)
function ecoleParSlug(slug) {
  if (!slug) return null;
  return db.prepare('SELECT * FROM schools WHERE slug=? AND deleted_at IS NULL').get(String(slug));
}
app.get('/api/public/info', wrap((req, res) => {
  const e = ecoleParSlug(req.query.ecole) || (req.query.ecole ? null : db.prepare("SELECT * FROM schools WHERE status<>'archived' AND deleted_at IS NULL ORDER BY id LIMIT 1").get());
  const mode = MONO ? 'mono' : 'saas';
  if (!e) return res.json({ ecole: 'École', slug: '', annee: '', mode });
  res.json({ ecole: e.name, slug: e.slug, annee: e.annee_courante, url: e.url_publique, plan: e.plan, mode });
}));
app.post('/api/public/pre-inscription', wrap((req, res) => {
  const b = req.body || {};
  const e = b.ecole
    ? ecoleParSlug(b.ecole)
    : db.prepare("SELECT * FROM schools WHERE status IN ('active','trial') AND deleted_at IS NULL ORDER BY id LIMIT 1").get();
  if (!e) return bad(res, 'École introuvable', 404);
  const etat = U.etatAbonnement(e); if (!etat.ok) return bad(res, etat.motif, 403);
  for (const f of ['eleve_nom', 'eleve_prenom', 'parent_nom', 'parent_email']) if (!b[f] || !String(b[f]).trim()) return bad(res, `Champ obligatoire : ${f}`);
  if (!/^\S+@\S+\.\S+$/.test(b.parent_email)) return bad(res, 'Email invalide');
  if (!b.consentement) return bad(res, 'Le consentement parental (RGPD) est obligatoire');
  const r = db.prepare(`INSERT INTO pre_inscriptions (school_id,eleve_nom,eleve_prenom,date_naissance,niveau_souhaite,parent_nom,parent_email,parent_telephone,adresse,antecedents_medicaux,consentement,annee_scolaire)
    VALUES (?,?,?,?,?,?,?,?,?,?,1,?)`).run(e.id, b.eleve_nom, b.eleve_prenom, b.date_naissance || null, b.niveau_souhaite || null, b.parent_nom, b.parent_email, b.parent_telephone || null, b.adresse || null, b.antecedents_medicaux || null, e.annee_courante);
  U.audit({ id: null, email: 'public', school_id: e.id }, 'creation', 'pre_inscriptions', r.lastInsertRowid, null, { eleve: b.eleve_nom + ' ' + b.eleve_prenom });
  for (const a of db.prepare("SELECT id FROM users WHERE school_id=? AND role IN ('admin','comptable') AND actif=1").all(e.id)) U.notify(e.id, a.id, 'Nouvelle pré-inscription', `${b.eleve_prenom} ${b.eleve_nom}`, '#/inscriptions');
  res.status(201).json({ id: r.lastInsertRowid, message: 'Pré-inscription enregistrée. L\'administration de l\'école la validera prochainement.' });
}));
app.get('/healthz', (req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({ status: 'ok', uptime: process.uptime(), version: 2 });
  } catch (e) {
    console.error('HEALTHZ', e);
    res.status(503).json({ status: 'error' });
  }
});

// ------------------------------------------------------------------ SUPER-ADMINISTRATEUR (éditeur du SaaS)
app.use('/api/ecoles', (req, res, next) => MONO ? bad(res, 'Espace éditeur indisponible : déploiement mono-école', 404) : next());
app.get('/api/plans', auth, wrap((req, res) => res.json(db.prepare('SELECT * FROM plans ORDER BY prix_mensuel').all())));
app.get('/api/ecoles', auth, roles('super_admin'), wrap((req, res) => {
  const rows = db.prepare('SELECT * FROM schools WHERE deleted_at IS NULL ORDER BY id').all();
  const stats = rows.map(e => ({
    ...ecolePub(e),
    eleves: db.prepare('SELECT COUNT(*) n FROM eleves WHERE school_id=? AND deleted_at IS NULL').get(e.id).n,
    utilisateurs: db.prepare('SELECT COUNT(*) n FROM users WHERE school_id=? AND deleted_at IS NULL').get(e.id).n,
    encaisse: db.prepare('SELECT COALESCE(SUM(montant),0) s FROM paiements WHERE school_id=? AND deleted_at IS NULL').get(e.id).s
  }));
  res.json(stats);
}));
app.post('/api/ecoles', auth, roles('super_admin'), wrap((req, res) => {
  const b = req.body || {};
  if (!b.name || !b.slug) return bad(res, 'Nom et identifiant (slug) obligatoires');
  const slug = String(b.slug).toLowerCase().replace(/[^a-z0-9-]/g, '-');
  if (!/^[a-z0-9][a-z0-9-]{2,40}$/.test(slug)) return bad(res, 'Identifiant invalide (3 à 40 caractères : a-z, 0-9, -)');
  if (db.prepare('SELECT 1 FROM schools WHERE slug=?').get(slug)) return bad(res, 'Cet identifiant est déjà utilisé', 409);
  if (b.admin_email && !/^\S+@\S+\.\S+$/.test(String(b.admin_email))) return bad(res, 'Email administrateur invalide');
  if (b.admin_email && db.prepare('SELECT 1 FROM users WHERE lower(email)=lower(?)').get(b.admin_email)) return bad(res, 'Cet email est déjà utilisé par un compte existant', 409);
  const plan = b.plan || 'basic';
  if (!db.prepare('SELECT 1 FROM plans WHERE code=?').get(plan)) return bad(res, 'Formule inconnue');
  const annee = b.annee || (new Date().getMonth() >= 8 ? new Date().getFullYear() : new Date().getFullYear() - 1) + '-' + (new Date().getMonth() >= 8 ? new Date().getFullYear() + 1 : new Date().getFullYear());
  let schoolId, adminPwd = null;
  db.exec('BEGIN');
  try {
    schoolId = db.prepare(`INSERT INTO schools (slug,name,status,plan,subscription_end,annee_courante,adresse,telephone,url_publique,contact_email)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(slug, b.name, b.status || 'trial', plan, b.subscription_end || null, annee, b.adresse || null, b.telephone || null, b.url_publique || null, b.contact_email || null).lastInsertRowid;
    provisionner(schoolId, annee);
    if (b.admin_email) {
      adminPwd = b.admin_password || genPwd();
      const [prenom, ...reste] = String(b.admin_nom || 'Direction ' + b.name).split(' ');
      db.prepare(`INSERT INTO users (school_id,email,password_hash,nom,prenom,role,must_change_password) VALUES (?,?,?,?,?,'admin',1)`)
        .run(schoolId, b.admin_email, U.hashPassword(adminPwd), reste.join(' ') || prenom, prenom);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  U.audit(req.user, 'creation_ecole', 'schools', schoolId, null, { slug, plan });
  res.status(201).json({ id: schoolId, slug, annee, admin_email: b.admin_email || null, mot_de_passe_temporaire: adminPwd });
}));
app.put('/api/ecoles/:id', auth, roles('super_admin'), wrap((req, res) => {
  const e = db.prepare('SELECT * FROM schools WHERE id=? AND deleted_at IS NULL').get(req.params.id); if (!e) return bad(res, 'Introuvable', 404);
  const d = {}; for (const c of ['name', 'status', 'plan', 'subscription_end', 'annee_courante', 'adresse', 'telephone', 'url_publique', 'contact_email']) if (req.body[c] !== undefined) d[c] = req.body[c];
  if (d.status && !['trial', 'active', 'suspended', 'archived'].includes(d.status)) return bad(res, 'Statut invalide');
  if (d.plan && !db.prepare('SELECT 1 FROM plans WHERE code=?').get(d.plan)) return bad(res, 'Formule inconnue');
  if (d.annee_courante && !/^\d{4}-\d{4}$/.test(d.annee_courante)) return bad(res, 'Année invalide');
  const keys = Object.keys(d); if (!keys.length) return bad(res, 'Aucune modification');
  db.prepare(`UPDATE schools SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`).run(...keys.map(k => d[k]), e.id);
  U.audit(req.user, 'modification_ecole', 'schools', e.id, { status: e.status, plan: e.plan, subscription_end: e.subscription_end }, d);
  res.json({ ok: true });
}));
app.delete('/api/ecoles/:id', auth, roles('super_admin'), wrap((req, res) => {
  const e = db.prepare('SELECT * FROM schools WHERE id=? AND deleted_at IS NULL').get(req.params.id); if (!e) return bad(res, 'Introuvable', 404);
  db.prepare("UPDATE schools SET deleted_at=datetime('now'), status='archived' WHERE id=?").run(e.id);
  db.prepare("UPDATE sessions SET school_context=NULL WHERE school_context=? AND user_id IN (SELECT id FROM users WHERE role='super_admin')").run(e.id);
  db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE school_id=?)').run(e.id);
  U.audit(req.user, 'archivage_ecole', 'schools', e.id, { status: e.status }, null); res.json({ ok: true });
}));
// Le super-admin « ouvre » une école : le choix est stocké côté serveur, dans sa session.
app.post('/api/ecoles/:id/contexte', auth, roles('super_admin'), wrap((req, res) => {
  const e = db.prepare('SELECT * FROM schools WHERE id=? AND deleted_at IS NULL').get(req.params.id);
  if (!e) return bad(res, 'Introuvable', 404);
  db.prepare('UPDATE sessions SET school_context=? WHERE token=?').run(e.id, req.token);
  U.audit(req.user, 'ouverture_ecole', 'schools', e.id); res.json({ ok: true, ecole: ecolePub(e) });
}));
app.post('/api/ecoles/contexte/quitter', auth, roles('super_admin'), wrap((req, res) => {
  db.prepare('UPDATE sessions SET school_context=NULL WHERE token=?').run(req.token); res.json({ ok: true });
}));
app.get('/api/ecoles/stats', auth, roles('super_admin'), wrap((req, res) => {
  const g = db.prepare('SELECT COUNT(*) n FROM schools WHERE deleted_at IS NULL').get().n;
  res.json({ ecoles: g, actives: db.prepare("SELECT COUNT(*) n FROM schools WHERE status='active' AND deleted_at IS NULL").get().n,
    essai: db.prepare("SELECT COUNT(*) n FROM schools WHERE status='trial' AND deleted_at IS NULL").get().n,
    suspendues: db.prepare("SELECT COUNT(*) n FROM schools WHERE status='suspended' AND deleted_at IS NULL").get().n,
    eleves: db.prepare('SELECT COUNT(*) n FROM eleves e JOIN schools s ON s.id=e.school_id AND s.deleted_at IS NULL WHERE e.deleted_at IS NULL').get().n,
    mrr: db.prepare("SELECT COALESCE(SUM(p.prix_mensuel),0) s FROM schools s JOIN plans p ON p.code=s.plan WHERE s.status='active' AND s.deleted_at IS NULL").get().s });
}));

/** Provisionnement : une école neuve est immédiatement utilisable. */
function provisionner(schoolId, annee) {
  const classes = ['CP', 'CE1', 'CE2', 'CM1', 'CM2'];
  const cIds = classes.map(n => db.prepare('INSERT INTO classes (school_id,niveau,section,capacite_max,annee_scolaire) VALUES (?,?,?,?,?)').run(schoolId, n, 'A', 25, annee).lastInsertRowid);
  ['Français', 'Mathématiques', 'Arabe', 'Éveil scientifique'].forEach((nom, i) =>
    db.prepare('INSERT INTO matieres (school_id,nom,coefficient,niveau,annee_scolaire) VALUES (?,?,?,?,?)').run(schoolId, nom, i < 3 ? 2 : 1, 'Tous', annee));
  ['Salle 1', 'Salle 2', 'Salle 3'].forEach(n => db.prepare('INSERT INTO salles (school_id,nom,capacite,annee_scolaire) VALUES (?,?,?,?)').run(schoolId, n, 25, annee));
  [['Frais d\'inscription', 'inscription', 100], ['Scolarité - Tranche 1', 'scolarite', 300], ['Scolarité - Tranche 2', 'scolarite', 300], ['Scolarité - Tranche 3', 'scolarite', 300]]
    .forEach(([libelle, type, montant]) => db.prepare('INSERT INTO grille_tarifaire (school_id,libelle,type,montant,niveau,annee_scolaire) VALUES (?,?,?,?,?,?)').run(schoolId, libelle, type, montant, 'Tous', annee));
  return cIds;
}
function genPwd() { return crypto.randomBytes(6).toString('base64').replace(/[^a-zA-Z0-9]/g, 'x') + '!7'; }

// ------------------------------------------------------------------ CRUD générique (toujours borné à l'école)
const nbRef = (req, sql, ...a) => req.t.get(sql, req.school_id, ...a).n;
const fkOk = (req, table, id) => !!req.t.get(`SELECT 1 x FROM ${table} WHERE school_id=? AND id=? AND deleted_at IS NULL`, req.school_id, id);
const ENT = {
  enseignants: {
    champs: ['nom', 'prenom', 'email', 'telephone', 'specialite', 'user_id'], requis: ['nom', 'prenom'], ecrire: ['admin'], lire: ['admin', 'enseignant', 'comptable'],
    refs: (req, id) => nbRef(req, 'SELECT COUNT(*) n FROM affectations WHERE school_id=? AND enseignant_id=? AND deleted_at IS NULL', id) + nbRef(req, 'SELECT COUNT(*) n FROM classes WHERE school_id=? AND enseignant_titulaire_id=? AND deleted_at IS NULL', id) + nbRef(req, 'SELECT COUNT(*) n FROM creneaux WHERE school_id=? AND enseignant_id=? AND deleted_at IS NULL', id),
    refMsg: 'Cet enseignant est affecté à des classes, matières ou créneaux : réaffectez-les d\'abord.',
    valider: (req, d) => {
      if (d.user_id && !fkOk(req, 'users', d.user_id)) return 'Compte utilisateur hors de cette école';
    }
  },
  salles: {
    champs: ['nom', 'capacite', 'disponible'], requis: ['nom'], ecrire: ['admin'], lire: ['admin', 'enseignant', 'comptable'],
    refs: (req, id) => nbRef(req, 'SELECT COUNT(*) n FROM creneaux WHERE school_id=? AND salle_id=? AND deleted_at IS NULL', id), refMsg: 'Cette salle est utilisée dans l\'emploi du temps.'
  },
  classes: {
    champs: ['niveau', 'section', 'capacite_max', 'enseignant_titulaire_id'], requis: ['niveau'], ecrire: ['admin'], lire: ['admin', 'enseignant', 'comptable', 'parent', 'eleve'],
    refs: (req, id) => nbRef(req, 'SELECT COUNT(*) n FROM eleves WHERE school_id=? AND classe_id=? AND deleted_at IS NULL', id), refMsg: 'Cette classe contient encore des élèves : réaffectez-les avant suppression.',
    valider: (req, d, id) => {
      if (d.capacite_max !== undefined && !(+d.capacite_max > 0)) return 'La capacité maximale doit être positive';
      if (d.enseignant_titulaire_id && !fkOk(req, 'enseignants', d.enseignant_titulaire_id)) return 'Enseignant introuvable dans cette école';
      if (id && d.capacite_max !== undefined) { const n = nbRef(req, 'SELECT COUNT(*) n FROM eleves WHERE school_id=? AND classe_id=? AND deleted_at IS NULL', id); if (+d.capacite_max < n) return `Capacité inférieure à l'effectif actuel (${n})`; }
    }
  },
  matieres: {
    champs: ['nom', 'coefficient', 'niveau'], requis: ['nom'], ecrire: ['admin'], lire: ['admin', 'enseignant', 'comptable', 'parent', 'eleve'],
    refs: (req, id) => nbRef(req, 'SELECT COUNT(*) n FROM evaluations WHERE school_id=? AND matiere_id=? AND deleted_at IS NULL', id) + nbRef(req, 'SELECT COUNT(*) n FROM affectations WHERE school_id=? AND matiere_id=? AND deleted_at IS NULL', id) + nbRef(req, 'SELECT COUNT(*) n FROM devoirs WHERE school_id=? AND matiere_id=? AND deleted_at IS NULL', id),
    refMsg: 'Cette matière est rattachée à des notes, devoirs ou affectations enseignant.',
    valider: d => (d.coefficient !== undefined && !(+d.coefficient > 0)) ? 'Le coefficient doit être positif' : null
  },
  affectations: {
    champs: ['enseignant_id', 'matiere_id', 'classe_id'], requis: ['enseignant_id', 'matiere_id', 'classe_id'], ecrire: ['admin'], lire: ['admin', 'enseignant'], refs: () => 0,
    valider: (req, d) => {
      if (!fkOk(req, 'enseignants', d.enseignant_id)) return 'Enseignant introuvable dans cette école';
      if (!fkOk(req, 'matieres', d.matiere_id)) return 'Matière introuvable dans cette école';
      if (!fkOk(req, 'classes', d.classe_id)) return 'Classe introuvable dans cette école';
    }
  },
  eleves: {
    champs: ['matricule', 'nom', 'prenom', 'date_naissance', 'sexe', 'adresse', 'photo_url', 'antecedents_medicaux', 'parent_user_id', 'user_id', 'tuteur_nom', 'tuteur_telephone', 'classe_id', 'annee_entree', 'statut'],
    requis: ['nom', 'prenom'], ecrire: ['admin', 'comptable'], lire: ['admin', 'enseignant', 'comptable'],
    refs: (req, id) => nbRef(req, 'SELECT COUNT(*) n FROM paiements WHERE school_id=? AND eleve_id=? AND deleted_at IS NULL', id) + nbRef(req, 'SELECT COUNT(*) n FROM notes WHERE school_id=? AND eleve_id=? AND deleted_at IS NULL', id),
    refMsg: 'Cet élève possède des notes ou paiements. Utilisez la suppression avec confirmation explicite (suppression logique).', confirmable: true,
    avantCreer: (req, d) => { if (!d.matricule) d.matricule = 'E' + new Date().getFullYear() + String(Date.now()).slice(-6); verifierQuota(req); },
    valider: (req, d, id) => {
      if (d.classe_id) {
        const c = req.t.get('SELECT * FROM classes WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, d.classe_id);
        if (!c) return 'Classe introuvable dans cette école';
        const n = nbRef(req, 'SELECT COUNT(*) n FROM eleves WHERE school_id=? AND classe_id=? AND deleted_at IS NULL AND id<>?', d.classe_id, id || 0);
        if (n >= c.capacite_max) return `Classe pleine (${n}/${c.capacite_max})`;
      }
      if (d.date_naissance && isNaN(Date.parse(d.date_naissance))) return 'Date de naissance invalide';
      if (d.parent_user_id && !fkOk(req, 'users', d.parent_user_id)) return 'Compte parent hors de cette école';
      if (d.user_id && !fkOk(req, 'users', d.user_id)) return 'Compte élève hors de cette école';
    }
  },
  evaluations: {
    champs: ['titre', 'type', 'trimestre', 'classe_id', 'matiere_id', 'date', 'bareme'], requis: ['titre', 'trimestre', 'classe_id', 'matiere_id'], ecrire: ['admin', 'enseignant'], lire: ['admin', 'enseignant'],
    refs: (req, id) => nbRef(req, 'SELECT COUNT(*) n FROM notes WHERE school_id=? AND evaluation_id=? AND deleted_at IS NULL', id), refMsg: 'Cette évaluation contient des notes.', confirmable: true,
    valider: (req, d) => {
      if (!fkOk(req, 'classes', d.classe_id)) return 'Classe introuvable dans cette école';
      if (!fkOk(req, 'matieres', d.matiere_id)) return 'Matière introuvable dans cette école';
      if (d.bareme === undefined || d.bareme === null || d.bareme === '') { d.bareme = 20; return null; }
      if (!(+d.bareme > 0)) return 'Le barème doit être un nombre strictement positif';
    }
  },
  creneaux: {
    champs: ['classe_id', 'matiere_id', 'enseignant_id', 'salle_id', 'jour', 'heure_debut', 'heure_fin'], requis: ['classe_id', 'matiere_id', 'enseignant_id', 'jour', 'heure_debut', 'heure_fin'], ecrire: ['admin'], lire: ['admin', 'enseignant', 'comptable', 'parent', 'eleve'],
    refs: () => 0,
    valider: (req, d, id) => {
      if (!fkOk(req, 'classes', d.classe_id)) return 'Classe introuvable dans cette école';
      if (!fkOk(req, 'matieres', d.matiere_id)) return 'Matière introuvable dans cette école';
      if (!fkOk(req, 'enseignants', d.enseignant_id)) return 'Enseignant introuvable dans cette école';
      if (d.salle_id && !fkOk(req, 'salles', d.salle_id)) return 'Salle introuvable dans cette école';
      if (!/^\d{2}:\d{2}$/.test(d.heure_debut || '') || !/^\d{2}:\d{2}$/.test(d.heure_fin || '')) return 'Format horaire HH:MM requis';
      if (d.heure_debut >= d.heure_fin) return 'L\'heure de fin doit être après l\'heure de début';
      const where = 'school_id=? AND deleted_at IS NULL AND jour=? AND id<>? AND heure_debut<? AND heure_fin>?';
      const a = [d.jour, id || 0, d.heure_fin, d.heure_debut];
      if (nbRef(req, `SELECT COUNT(*) n FROM creneaux WHERE ${where} AND enseignant_id=?`, ...a, d.enseignant_id)) return 'Conflit : cet enseignant a déjà un cours sur ce créneau';
      if (d.salle_id && nbRef(req, `SELECT COUNT(*) n FROM creneaux WHERE ${where} AND salle_id=?`, ...a, d.salle_id)) return 'Conflit : cette salle est déjà occupée sur ce créneau';
      if (nbRef(req, `SELECT COUNT(*) n FROM creneaux WHERE ${where} AND classe_id=?`, ...a, d.classe_id)) return 'Conflit : cette classe a déjà un cours sur ce créneau';
    }
  },
  notes: {
    champs: ['evaluation_id', 'eleve_id', 'valeur', 'commentaire'], requis: ['evaluation_id', 'eleve_id', 'valeur'], ecrire: ['admin', 'enseignant'], lire: ['admin', 'enseignant'], refs: () => 0,
    valider: (req, d, id) => {
      const ev = req.t.get('SELECT * FROM evaluations WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, d.evaluation_id);
      if (!ev) return 'Évaluation introuvable';
      if (isNaN(+d.valeur) || +d.valeur < 0 || +d.valeur > ev.bareme) return `La note doit être comprise entre 0 et ${ev.bareme}`;
      const el = req.t.get('SELECT * FROM eleves WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, d.eleve_id);
      if (!el) return 'Élève introuvable';
      if (el.classe_id !== ev.classe_id) return 'L\'élève n\'appartient pas à la classe de cette évaluation';
      if (nbRef(req, 'SELECT COUNT(*) n FROM notes WHERE school_id=? AND evaluation_id=? AND eleve_id=? AND deleted_at IS NULL AND id<>?', d.evaluation_id, d.eleve_id, id || 0)) return 'Une note existe déjà pour cet élève et cette évaluation';
    }
  },
  absences: {
    champs: ['eleve_id', 'date', 'motif', 'justifiee', 'justification'], requis: ['eleve_id', 'date'], ecrire: ['admin', 'enseignant'], lire: ['admin', 'enseignant'], refs: () => 0,
    valider: (req, d) => {
      if (!fkOk(req, 'eleves', d.eleve_id)) return 'Élève introuvable dans cette école';
    }
  },
  grille_tarifaire: {
    champs: ['libelle', 'type', 'montant', 'niveau', 'echeance'], requis: ['libelle', 'montant'], ecrire: ['admin', 'comptable'], lire: ['admin', 'comptable'], refs: () => 0,
    valider: d => (d.montant !== undefined && !(+d.montant >= 0)) ? 'Montant invalide' : null
  },
  devoirs: {
    champs: ['titre', 'description', 'matiere_id', 'classe_id', 'date_remise', 'bareme', 'piece_jointe', 'piece_jointe_nom'], requis: ['titre', 'matiere_id', 'classe_id', 'date_remise'], ecrire: ['admin', 'enseignant'], lire: ['admin', 'enseignant', 'parent', 'eleve'],
    refs: (req, id) => nbRef(req, 'SELECT COUNT(*) n FROM depots WHERE school_id=? AND devoir_id=? AND deleted_at IS NULL', id), refMsg: 'Des élèves ont déjà déposé un travail : confirmation explicite requise.', confirmable: true,
    valider: (req, d) => {
      if (!fkOk(req, 'classes', d.classe_id)) return 'Classe introuvable dans cette école';
      if (!fkOk(req, 'matieres', d.matiere_id)) return 'Matière introuvable dans cette école';
    }
  }
};
function verifierQuota(req) {
  const p = db.prepare('SELECT p.* FROM plans p JOIN schools s ON s.plan=p.code WHERE s.id=?').get(req.school_id);
  if (!p) return;
  const n = nbRef(req, 'SELECT COUNT(*) n FROM eleves WHERE school_id=? AND deleted_at IS NULL');
  if (n >= p.max_eleves) { const e = new Error(`Quota atteint : la formule « ${p.libelle} » est limitée à ${p.max_eleves} élèves.`); e.status = 402; throw e; }
}
function ctrlEnseignant(req, ent, data) {
  if (req.role !== 'enseignant') return null;
  const ens = req.t.get('SELECT id FROM enseignants WHERE school_id=? AND user_id=? AND deleted_at IS NULL', req.school_id, req.user.id);
  if (!ens) return 'Profil enseignant introuvable';
  if (['evaluations', 'devoirs'].includes(ent)) {
    if (!nbRef(req, 'SELECT COUNT(*) n FROM affectations WHERE school_id=? AND enseignant_id=? AND classe_id=? AND matiere_id=? AND deleted_at IS NULL', ens.id, data.classe_id, data.matiere_id)) return 'Vous n\'êtes pas affecté à cette classe/matière';
  }
  if (ent === 'notes') {
    const ev = req.t.get('SELECT * FROM evaluations WHERE school_id=? AND id=?', req.school_id, data.evaluation_id);
    if (ev && !nbRef(req, 'SELECT COUNT(*) n FROM affectations WHERE school_id=? AND enseignant_id=? AND classe_id=? AND matiere_id=? AND deleted_at IS NULL', ens.id, ev.classe_id, ev.matiere_id)) return 'Vous n\'êtes pas affecté à cette classe/matière';
  }
  if (ent === 'absences') {
    const el = req.t.get('SELECT classe_id FROM eleves WHERE school_id=? AND id=?', req.school_id, data.eleve_id);
    if (el && !nbRef(req, 'SELECT COUNT(*) n FROM affectations WHERE school_id=? AND enseignant_id=? AND classe_id=? AND deleted_at IS NULL', ens.id, el.classe_id)) return 'Cet élève n\'est pas dans vos classes';
  }
  return null;
}
function listFiltre(req, ent) {
  let where = ['t.school_id=?', 't.deleted_at IS NULL']; const args = [req.school_id];
  const an = req.query.annee || req.school.annee_courante;
  if (req.query.annee !== 'toutes') { where.push('t.annee_scolaire=?'); args.push(an); }
  for (const k of ['classe_id', 'matiere_id', 'eleve_id', 'enseignant_id', 'evaluation_id', 'trimestre', 'jour', 'niveau']) {
    if (req.query[k] !== undefined && ENT[ent].champs.includes(k)) { where.push(`t.${k}=?`); args.push(req.query[k]); }
  }
  if (req.role === 'enseignant' && ['evaluations', 'devoirs', 'notes', 'absences'].includes(ent)) {
    const ens = req.t.get('SELECT id FROM enseignants WHERE school_id=? AND user_id=?', req.school_id, req.user.id);
    const eid = ens ? ens.id : -1;
    if (ent === 'evaluations' || ent === 'devoirs') { where.push('EXISTS (SELECT 1 FROM affectations a WHERE a.school_id=t.school_id AND a.enseignant_id=? AND a.classe_id=t.classe_id AND a.matiere_id=t.matiere_id AND a.deleted_at IS NULL)'); args.push(eid); }
    if (ent === 'notes') { where.push('EXISTS (SELECT 1 FROM evaluations ev JOIN affectations a ON a.classe_id=ev.classe_id AND a.matiere_id=ev.matiere_id AND a.school_id=ev.school_id WHERE ev.id=t.evaluation_id AND a.enseignant_id=? AND a.deleted_at IS NULL)'); args.push(eid); }
    if (ent === 'absences') { where.push('EXISTS (SELECT 1 FROM eleves e JOIN affectations a ON a.classe_id=e.classe_id AND a.school_id=e.school_id WHERE e.id=t.eleve_id AND a.enseignant_id=? AND a.deleted_at IS NULL)'); args.push(eid); }
  }
  if (['eleve', 'parent'].includes(req.role) && ent === 'devoirs') {
    const col = req.role === 'eleve' ? 'e.user_id' : 'e.parent_user_id';
    where.push(`t.classe_id IN (SELECT e.classe_id FROM eleves e WHERE e.school_id=t.school_id AND e.deleted_at IS NULL AND ${col}=?)`);
    args.push(req.user.id);
  }
  if (req.role === 'enseignant' && ent === 'eleves') {
    const ens = req.t.get('SELECT id FROM enseignants WHERE school_id=? AND user_id=?', req.school_id, req.user.id);
    where.push('EXISTS (SELECT 1 FROM affectations a WHERE a.school_id=t.school_id AND a.classe_id=t.classe_id AND a.enseignant_id=? AND a.deleted_at IS NULL)'); args.push(ens ? ens.id : -1);
  }
  if (req.role === 'enseignant' && ent === 'classes') {
    const ens = req.t.get('SELECT id FROM enseignants WHERE school_id=? AND user_id=?', req.school_id, req.user.id);
    where.push('EXISTS (SELECT 1 FROM affectations a WHERE a.school_id=t.school_id AND a.classe_id=t.id AND a.enseignant_id=? AND a.deleted_at IS NULL)'); args.push(ens ? ens.id : -1);
  }
  if (['eleve', 'parent'].includes(req.role) && ent === 'classes') {
    const col = req.role === 'eleve' ? 'e.user_id' : 'e.parent_user_id';
    where.push(`t.id IN (SELECT e.classe_id FROM eleves e WHERE e.school_id=t.school_id AND e.deleted_at IS NULL AND ${col}=?)`);
    args.push(req.user.id);
  }
  return { where: where.join(' AND '), args };
}
const ENRICH = {
  eleves: "SELECT t.*, c.niveau||' '||c.section AS classe_nom FROM eleves t LEFT JOIN classes c ON c.id=t.classe_id AND c.school_id=t.school_id",
  classes: "SELECT t.*, (SELECT COUNT(*) FROM eleves e WHERE e.school_id=t.school_id AND e.classe_id=t.id AND e.deleted_at IS NULL) AS effectif, (SELECT en.prenom||' '||en.nom FROM enseignants en WHERE en.school_id=t.school_id AND en.id=t.enseignant_titulaire_id) AS titulaire_nom FROM classes t",
  creneaux: "SELECT t.*, c.niveau||' '||c.section AS classe_nom, m.nom AS matiere_nom, en.prenom||' '||en.nom AS enseignant_nom, s.nom AS salle_nom FROM creneaux t LEFT JOIN classes c ON c.id=t.classe_id AND c.school_id=t.school_id LEFT JOIN matieres m ON m.id=t.matiere_id AND m.school_id=t.school_id LEFT JOIN enseignants en ON en.id=t.enseignant_id AND en.school_id=t.school_id LEFT JOIN salles s ON s.id=t.salle_id AND s.school_id=t.school_id",
  evaluations: "SELECT t.*, c.niveau||' '||c.section AS classe_nom, m.nom AS matiere_nom FROM evaluations t LEFT JOIN classes c ON c.id=t.classe_id AND c.school_id=t.school_id LEFT JOIN matieres m ON m.id=t.matiere_id AND m.school_id=t.school_id",
  notes: "SELECT t.*, e.prenom||' '||e.nom AS eleve_nom, ev.titre AS evaluation_titre, ev.bareme AS bareme FROM notes t LEFT JOIN eleves e ON e.id=t.eleve_id AND e.school_id=t.school_id LEFT JOIN evaluations ev ON ev.id=t.evaluation_id AND ev.school_id=t.school_id",
  affectations: "SELECT t.*, en.prenom||' '||en.nom AS enseignant_nom, m.nom AS matiere_nom, c.niveau||' '||c.section AS classe_nom FROM affectations t LEFT JOIN enseignants en ON en.id=t.enseignant_id AND en.school_id=t.school_id LEFT JOIN matieres m ON m.id=t.matiere_id AND m.school_id=t.school_id LEFT JOIN classes c ON c.id=t.classe_id AND c.school_id=t.school_id",
  absences: "SELECT t.*, e.prenom||' '||e.nom AS eleve_nom FROM absences t LEFT JOIN eleves e ON e.id=t.eleve_id AND e.school_id=t.school_id",
  devoirs: "SELECT t.*, c.niveau||' '||c.section AS classe_nom, m.nom AS matiere_nom, (SELECT COUNT(*) FROM depots d WHERE d.school_id=t.school_id AND d.devoir_id=t.id AND d.deleted_at IS NULL) AS nb_depots FROM devoirs t LEFT JOIN classes c ON c.id=t.classe_id AND c.school_id=t.school_id LEFT JOIN matieres m ON m.id=t.matiere_id AND m.school_id=t.school_id"
};
// Certains validateurs s'écrivent (d), d'autres (req, d, id) : on respecte leur arité.
function appliquerValider(fn, req, d, id) {
  if (!fn) return null;
  return fn.length >= 3 ? fn(req, d, id) : (fn.length === 2 ? fn(req, d) : fn(d));
}
function mkCrud(ent) {
  const cfg = ENT[ent]; if (!cfg.champs.length) return;
  const base = `/api/${ent}`; const sansCreation = ent === 'devoirs';
  app.get(base, auth, ecoleRequise, wrap((req, res) => {
    if (!cfg.lire.includes(req.role)) return bad(res, 'Accès refusé pour ce rôle', 403);
    const { where, args } = listFiltre(req, ent);
    let rows = req.t.all(`${ENRICH[ent] || `SELECT t.* FROM ${ent} t`} WHERE ${where} ORDER BY t.id DESC`, ...args);
    // Élève et parent voient l'état de leur dépôt sur chaque devoir.
    if (ent === 'devoirs' && ['eleve', 'parent'].includes(req.role)) {
      const kids = req.t.all(`SELECT id, classe_id FROM eleves WHERE school_id=? AND deleted_at IS NULL AND ${req.role === 'eleve' ? 'user_id' : 'parent_user_id'}=?`, req.school_id, req.user.id);
      rows = rows.map(r => {
        const k = kids.find(x => x.classe_id === r.classe_id);
        const dep = k ? req.t.get('SELECT * FROM depots WHERE school_id=? AND devoir_id=? AND eleve_id=? AND deleted_at IS NULL', req.school_id, r.id, k.id) : null;
        if (!dep) return { ...r, depot: null };
        const d = { ...dep, fichiers: JSON.parse(dep.fichiers || '[]') };
        // Tant que l'enseignant n'a pas publié, la note et le commentaire restent privés.
        // Le commentaire exposé est celui de l'enseignant (et non celui de l'élève).
        d.commentaire = d.commentaire_enseignant || null;
        if (!d.note_publiee) { d.note = null; d.commentaire = null; d.correction = null; }
        return { ...r, depot: d };
      });
    }
    res.json(rows);
  }));
  app.get(`${base}/:id`, auth, ecoleRequise, wrap((req, res) => {
    if (!cfg.lire.includes(req.role)) return bad(res, 'Accès refusé pour ce rôle', 403);
    const r = req.t.get(`${ENRICH[ent] || `SELECT t.* FROM ${ent} t`} WHERE t.id=? AND t.school_id=? AND t.deleted_at IS NULL`, req.params.id, req.school_id);
    if (!r) return bad(res, 'Introuvable', 404);
    if (['eleve', 'parent'].includes(req.role) && ent !== 'matieres') {
      const col = req.role === 'eleve' ? 'user_id' : 'parent_user_id';
      const cid = ent === 'classes' ? r.id : r.classe_id;
      const ok = req.t.get(`SELECT 1 x FROM eleves WHERE school_id=? AND ${col}=? AND classe_id=? AND deleted_at IS NULL`, req.school_id, req.user.id, cid);
      if (!ok) return bad(res, 'Accès refusé', 403);
    }
    if (req.role === 'enseignant' && (ent === 'classes' || ent === 'eleves')) {
      const ens = req.t.get('SELECT id FROM enseignants WHERE school_id=? AND user_id=?', req.school_id, req.user.id);
      const cid = ent === 'classes' ? r.id : r.classe_id;
      if (!ens || !nbRef(req, 'SELECT COUNT(*) n FROM affectations WHERE school_id=? AND enseignant_id=? AND classe_id=? AND deleted_at IS NULL', ens.id, cid))
        return bad(res, 'Accès refusé', 403);
    }
    res.json(r);
  }));
  if (!sansCreation) app.post(base, auth, ecoleRequise, roles(...cfg.ecrire), wrap((req, res) => {
    const d = {}; for (const c of cfg.champs) if (req.body[c] !== undefined && req.body[c] !== '') d[c] = req.body[c];
    if (cfg.avantCreer) cfg.avantCreer(req, d);
    for (const r of cfg.requis) if (d[r] === undefined) return bad(res, `Champ obligatoire : ${r}`);
    const e1 = ctrlEnseignant(req, ent, d); if (e1) return bad(res, e1, 403);
    const e2 = appliquerValider(cfg.valider, req, d, null); if (e2) return bad(res, e2);
    d.school_id = req.school_id; d.annee_scolaire = req.body.annee_scolaire || req.school.annee_courante;
    const keys = Object.keys(d);
    try {
      const r = req.t.run(`INSERT INTO ${ent} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map(k => d[k]));
      U.audit(auditCtx(req), 'creation', ent, r.lastInsertRowid, null, { ...d, school_id: undefined });
      if (ent === 'devoirs') notifierDevoir(req, r.lastInsertRowid, d);
      if (ent === 'notes') notifierNote(req, r.lastInsertRowid);
      res.status(201).json(req.t.get(`SELECT * FROM ${ent} WHERE school_id=? AND id=?`, req.school_id, r.lastInsertRowid));
    } catch (e) { if (/UNIQUE/.test(e.message)) return bad(res, 'Valeur déjà utilisée dans cette école (doublon)', 409); throw e; }
  }));
  app.put(`${base}/:id`, auth, ecoleRequise, roles(...cfg.ecrire), wrap((req, res) => {
    const avant = req.t.get(`SELECT * FROM ${ent} WHERE school_id=? AND id=? AND deleted_at IS NULL`, req.school_id, req.params.id);
    if (!avant) return bad(res, 'Introuvable', 404);
    const d = {}; for (const c of cfg.champs) if (req.body[c] !== undefined) d[c] = req.body[c] === '' ? null : req.body[c];
    const merged = { ...avant, ...d };
    for (const r of cfg.requis) if (merged[r] === undefined || merged[r] === null || merged[r] === '') return bad(res, `Champ obligatoire : ${r}`);
    const e1 = ctrlEnseignant(req, ent, merged); if (e1) return bad(res, e1, 403);
    const e0 = ctrlEnseignant(req, ent, avant); if (e0) return bad(res, e0, 403);
    const e2 = appliquerValider(cfg.valider, req, merged, +req.params.id); if (e2) return bad(res, e2);
    const keys = Object.keys(d); if (!keys.length) return bad(res, 'Aucune modification');
    try { req.t.run(`UPDATE ${ent} SET ${keys.map(k => k + '=?').join(',')} WHERE school_id=? AND id=?`, ...keys.map(k => d[k]), req.school_id, req.params.id); }
    catch (e) { if (/UNIQUE/.test(e.message)) return bad(res, 'Valeur déjà utilisée dans cette école (doublon)', 409); throw e; }
    const apres = req.t.get(`SELECT * FROM ${ent} WHERE school_id=? AND id=?`, req.school_id, req.params.id);
    const dA = {}, dN = {}; for (const k of keys) if (avant[k] !== apres[k]) { dA[k] = avant[k]; dN[k] = apres[k]; }
    U.audit(auditCtx(req), 'modification', ent, +req.params.id, dA, dN);
    if (ent === 'notes') notifierNote(req, +req.params.id);
    res.json(apres);
  }));
  app.delete(`${base}/:id`, auth, ecoleRequise, roles(...cfg.ecrire), wrap((req, res) => {
    const avant = req.t.get(`SELECT * FROM ${ent} WHERE school_id=? AND id=? AND deleted_at IS NULL`, req.school_id, req.params.id);
    if (!avant) return bad(res, 'Introuvable', 404);
    const e0 = ctrlEnseignant(req, ent, avant); if (e0) return bad(res, e0, 403);
    const n = cfg.refs(req, +req.params.id);
    if (n > 0 && !(cfg.confirmable && (req.query.confirm === '1' || (req.body && req.body.confirm))))
      return res.status(409).json({ error: cfg.refMsg || 'Entité référencée', references: n, confirmable: !!cfg.confirmable });
    req.t.run(`UPDATE ${ent} SET deleted_at=datetime('now') WHERE school_id=? AND id=?`, req.school_id, req.params.id);
    U.audit(auditCtx(req), 'suppression', ent, +req.params.id, avant, null);
    res.json({ ok: true });
  }));
}
Object.keys(ENT).forEach(mkCrud);

// ------------------------------------------------------------------ comptes (bornés à l'école)
app.get('/api/users', auth, ecoleRequise, roles('admin', 'comptable'), wrap((req, res) => {
  const q = req.query.role ? 'AND role=?' : '';
  res.json(req.t.all(`SELECT id,email,nom,prenom,role,telephone,actif,consentement_rgpd,created_at FROM users WHERE school_id=? AND deleted_at IS NULL ${q} ORDER BY id DESC`, req.school_id, ...(req.query.role ? [req.query.role] : [])));
}));
app.post('/api/users', auth, ecoleRequise, roles('admin'), wrap((req, res) => {
  const { email, nom, prenom, role, telephone } = req.body || {};
  if (!email || !nom || !prenom || !role) return bad(res, 'email, nom, prenom et role sont obligatoires');
  if (!['admin', 'enseignant', 'parent', 'eleve', 'comptable'].includes(role)) return bad(res, 'Rôle invalide');
  if (!/^\S+@\S+\.\S+$/.test(email)) return bad(res, 'Email invalide');
  if (db.prepare('SELECT 1 FROM users WHERE lower(email)=lower(?)').get(email)) return bad(res, 'Cet email existe déjà (les identifiants sont uniques dans toute la plateforme)', 409);
  const plan = db.prepare('SELECT p.* FROM plans p JOIN schools s ON s.plan=p.code WHERE s.id=?').get(req.school_id);
  const nb = nbRef(req, 'SELECT COUNT(*) n FROM users WHERE school_id=? AND deleted_at IS NULL');
  if (plan && nb >= plan.max_utilisateurs) return bad(res, `Quota de la formule « ${plan.libelle} » atteint (${plan.max_utilisateurs} comptes)`, 402);
  const pwd = req.body.password || genPwd();
  const r = req.t.run('INSERT INTO users (school_id,email,password_hash,nom,prenom,role,telephone,must_change_password) VALUES (?,?,?,?,?,?,?,1)', req.school_id, email, U.hashPassword(pwd), nom, prenom, role, telephone || null);
  U.audit(auditCtx(req), 'creation', 'users', r.lastInsertRowid, null, { email, role });
  res.status(201).json({ id: r.lastInsertRowid, email, role, mot_de_passe_temporaire: pwd });
}));
app.put('/api/users/:id', auth, ecoleRequise, roles('admin'), wrap((req, res) => {
  const avant = req.t.get('SELECT * FROM users WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, req.params.id);
  if (!avant) return bad(res, 'Introuvable', 404);
  const d = {}; for (const c of ['nom', 'prenom', 'telephone', 'actif', 'role']) if (req.body[c] !== undefined) d[c] = req.body[c];
  if (d.role && !['admin', 'enseignant', 'parent', 'eleve', 'comptable'].includes(d.role)) return bad(res, 'Rôle invalide');
  if (avant.id === req.user.id && (d.actif === 0 || (d.role && d.role !== 'admin'))) return bad(res, 'Vous ne pouvez pas vous retirer vos propres droits');
  const keys = Object.keys(d); if (keys.length) req.t.run(`UPDATE users SET ${keys.map(k => k + '=?').join(',')} WHERE school_id=? AND id=?`, ...keys.map(k => d[k]), req.school_id, req.params.id);
  if (req.body.reset_password) { const p = genPwd(); req.t.run('UPDATE users SET password_hash=?, must_change_password=1 WHERE school_id=? AND id=?', U.hashPassword(p), req.school_id, req.params.id); U.audit(auditCtx(req), 'reset_mdp', 'users', avant.id); return res.json({ ok: true, mot_de_passe_temporaire: p }); }
  U.audit(auditCtx(req), 'modification', 'users', avant.id, { nom: avant.nom, role: avant.role, actif: avant.actif }, d); res.json({ ok: true });
}));
app.delete('/api/users/:id', auth, ecoleRequise, roles('admin'), wrap((req, res) => {
  if (+req.params.id === req.user.id) return bad(res, 'Vous ne pouvez pas supprimer votre propre compte');
  const u = req.t.get('SELECT * FROM users WHERE school_id=? AND id=?', req.school_id, req.params.id);
  if (!u) return bad(res, 'Introuvable', 404);
  req.t.run("UPDATE users SET deleted_at=datetime('now'), actif=0 WHERE school_id=? AND id=?", req.school_id, u.id);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
  U.audit(auditCtx(req), 'suppression', 'users', u.id); res.json({ ok: true });
}));

// ------------------------------------------------------------------ inscriptions
app.get('/api/pre_inscriptions', auth, ecoleRequise, roles('admin', 'comptable'), wrap((req, res) => {
  res.json(req.t.all('SELECT * FROM pre_inscriptions WHERE school_id=? AND deleted_at IS NULL ORDER BY id DESC', req.school_id));
}));
app.post('/api/pre_inscriptions/:id/valider', auth, ecoleRequise, roles('admin', 'comptable'), wrap((req, res) => {
  const p = req.t.get('SELECT * FROM pre_inscriptions WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, req.params.id);
  if (!p) return bad(res, 'Introuvable', 404); if (p.statut !== 'en_attente') return bad(res, 'Déjà traitée');
  verifierQuota(req);
  let classeId = req.body.classe_id || null;
  if (!classeId) classeId = affectationAuto(req, p.niveau_souhaite, p.date_naissance);
  if (classeId) {
    const c = req.t.get('SELECT * FROM classes WHERE school_id=? AND id=?', req.school_id, classeId);
    const n = nbRef(req, 'SELECT COUNT(*) n FROM eleves WHERE school_id=? AND classe_id=? AND deleted_at IS NULL', classeId);
    if (!c) return bad(res, 'Classe introuvable dans cette école'); if (n >= c.capacite_max) return bad(res, `Classe pleine (${n}/${c.capacite_max})`);
  }
  let parent = db.prepare("SELECT * FROM users WHERE lower(email)=lower(?)").get(p.parent_email);
  let mdp = null;
  if (parent && parent.school_id !== req.school_id) return bad(res, 'Cet email est déjà utilisé par un compte d\'une autre école', 409);
  if (parent && parent.deleted_at) return bad(res, 'Cet email correspond à un compte désactivé', 409);
  if (!parent) {
    mdp = genPwd(); const [pn, ...rest] = p.parent_nom.split(' ');
    parent = { id: req.t.run("INSERT INTO users (school_id,email,password_hash,nom,prenom,role,telephone,must_change_password,consentement_rgpd,consentement_date) VALUES (?,?,?,?,?,'parent',?,1,1,datetime('now'))",
      req.school_id, p.parent_email, U.hashPassword(mdp), rest.join(' ') || pn, pn, p.parent_telephone).lastInsertRowid };
  }
  const matricule = 'E' + new Date().getFullYear() + String(Date.now()).slice(-5);
  const r = req.t.run(`INSERT INTO eleves (school_id,matricule,nom,prenom,date_naissance,adresse,antecedents_medicaux,parent_user_id,tuteur_nom,tuteur_telephone,classe_id,annee_entree,annee_scolaire)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, req.school_id, matricule, p.eleve_nom, p.eleve_prenom, p.date_naissance, p.adresse, p.antecedents_medicaux, parent.id, p.parent_nom, p.parent_telephone, classeId, p.annee_scolaire, p.annee_scolaire);
  req.t.run("UPDATE pre_inscriptions SET statut='validee', eleve_id=? WHERE school_id=? AND id=?", r.lastInsertRowid, req.school_id, p.id);
  U.audit(auditCtx(req), 'validation', 'pre_inscriptions', p.id, { statut: 'en_attente' }, { statut: 'validee', eleve_id: r.lastInsertRowid });
  U.notify(req.school_id, parent.id, 'Inscription validée', `${p.eleve_prenom} ${p.eleve_nom} est inscrit(e).`, '#/accueil', true);
  res.json({ ok: true, eleve_id: r.lastInsertRowid, matricule, classe_id: classeId, compte_parent_cree: !!mdp, mot_de_passe_temporaire: mdp });
}));
app.post('/api/pre_inscriptions/:id/refuser', auth, ecoleRequise, roles('admin', 'comptable'), wrap((req, res) => {
  const p = req.t.get('SELECT * FROM pre_inscriptions WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, req.params.id);
  if (!p) return bad(res, 'Introuvable', 404); if (p.statut !== 'en_attente') return bad(res, 'Déjà traitée');
  req.t.run("UPDATE pre_inscriptions SET statut='refusee', motif_refus=? WHERE school_id=? AND id=?", req.body.motif || null, req.school_id, p.id);
  U.audit(auditCtx(req), 'refus', 'pre_inscriptions', p.id, { statut: 'en_attente' }, { statut: 'refusee' }); res.json({ ok: true });
}));
app.delete('/api/pre_inscriptions/:id', auth, ecoleRequise, roles('admin'), wrap((req, res) => {
  const r = req.t.run("UPDATE pre_inscriptions SET deleted_at=datetime('now') WHERE school_id=? AND id=? AND deleted_at IS NULL", req.school_id, req.params.id);
  if (!r.changes) return bad(res, 'Introuvable', 404);
  U.audit(auditCtx(req), 'suppression', 'pre_inscriptions', +req.params.id); res.json({ ok: true });
}));
const ORDRE = ['CP', 'CE1', 'CE2', 'CM1', 'CM2'];
function affectationAuto(req, niveau, dateNaissance) {
  let n = niveau;
  if (!n && dateNaissance) { const age = Math.floor((Date.now() - Date.parse(dateNaissance)) / 31557600000); n = ORDRE[Math.max(0, Math.min(4, age - 6))]; }
  if (!n) return null;
  const cl = req.t.all("SELECT c.id, c.capacite_max, (SELECT COUNT(*) FROM eleves e WHERE e.school_id=c.school_id AND e.classe_id=c.id AND e.deleted_at IS NULL) n FROM classes c WHERE c.school_id=? AND c.deleted_at IS NULL AND c.niveau=? AND c.annee_scolaire=? ORDER BY n", req.school_id, n, req.school.annee_courante);
  const libre = cl.find(c => c.n < c.capacite_max); return libre ? libre.id : null;
}
// CSV
function csvEsc(v) { v = v == null ? '' : String(v); return /[";\n,]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
app.get('/api/eleves-export.csv', auth, ecoleRequise, roles('admin', 'comptable'), wrap((req, res) => {
  const rows = req.t.all('SELECT e.matricule,e.nom,e.prenom,e.date_naissance,e.sexe,e.adresse,e.tuteur_nom,e.tuteur_telephone,c.niveau,c.section,e.annee_scolaire FROM eleves e LEFT JOIN classes c ON c.id=e.classe_id AND c.school_id=e.school_id WHERE e.school_id=? AND e.deleted_at IS NULL ORDER BY e.nom', req.school_id);
  const cols = ['matricule', 'nom', 'prenom', 'date_naissance', 'sexe', 'adresse', 'tuteur_nom', 'tuteur_telephone', 'niveau', 'section', 'annee_scolaire'];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', 'attachment; filename="eleves.csv"');
  res.send('\ufeff' + cols.join(',') + '\n' + rows.map(r => cols.map(c => csvEsc(r[c])).join(',')).join('\n'));
}));
function parseCsv(text) {
  const rows = []; let cur = [], f = '', q = false; text = String(text).replace(/^\ufeff/, '');
  const sep = (text.split('\n')[0].match(/;/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === sep) { cur.push(f); f = ''; }
    else if (c === '\n') { cur.push(f.replace(/\r$/, '')); rows.push(cur); cur = []; f = ''; } else f += c;
  }
  if (f || cur.length) { cur.push(f.replace(/\r$/, '')); rows.push(cur); }
  return rows.filter(r => r.some(x => x && x.trim()));
}
app.post('/api/eleves-import', auth, ecoleRequise, roles('admin', 'comptable'), wrap((req, res) => {
  const rows = parseCsv(req.body.csv || ''); if (rows.length < 2) return bad(res, 'Fichier CSV vide');
  const head = rows[0].map(h => h.trim().toLowerCase());
  if (!head.includes('nom') || !head.includes('prenom')) return bad(res, 'Colonnes nom et prenom obligatoires');
  let cree = 0, ignores = 0; const erreurs = []; const an = req.school.annee_courante;
  db.exec('BEGIN');
  try {
    rows.slice(1).forEach((r, i) => {
      const o = {}; head.forEach((h, j) => o[h] = (r[j] || '').trim());
      if (!o.nom || !o.prenom) { erreurs.push(`Ligne ${i + 2} : nom/prénom manquant`); return; }
      const mat = o.matricule || 'E' + new Date().getFullYear() + String(Date.now()).slice(-5) + i;
      if (req.t.get('SELECT 1 FROM eleves WHERE school_id=? AND matricule=?', req.school_id, mat)) { ignores++; return; }
      verifierQuota(req);
      let cid = null; if (o.niveau) { const c = req.t.get('SELECT id FROM classes WHERE school_id=? AND niveau=? AND section=? AND annee_scolaire=? AND deleted_at IS NULL', req.school_id, o.niveau, o.section || 'A', an); cid = c ? c.id : null; }
      req.t.run('INSERT INTO eleves (school_id,matricule,nom,prenom,date_naissance,sexe,adresse,tuteur_nom,tuteur_telephone,classe_id,annee_entree,annee_scolaire) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        req.school_id, mat, o.nom, o.prenom, o.date_naissance || null, o.sexe || null, o.adresse || null, o.tuteur_nom || null, o.tuteur_telephone || null, cid, an, an); cree++;
    });
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  U.audit(auditCtx(req), 'import_csv', 'eleves', null, null, { cree, ignores });
  res.json({ cree, ignores, erreurs });
}));

// ------------------------------------------------------------------ notes, moyennes, bulletins
function nomEcole(req) { return req.school.name; }
function notifierNote(req, noteId) {
  const n = req.t.get('SELECT n.*, e.parent_user_id, e.user_id, e.prenom, ev.titre FROM notes n JOIN eleves e ON e.id=n.eleve_id AND e.school_id=n.school_id JOIN evaluations ev ON ev.id=n.evaluation_id AND ev.school_id=n.school_id WHERE n.school_id=? AND n.id=?', req.school_id, noteId);
  if (!n) return; for (const uid of [n.parent_user_id, n.user_id].filter(Boolean)) U.notify(req.school_id, uid, 'Nouvelle note', `${n.prenom} : ${n.titre} = ${n.valeur}`, '#/notes');
}
function calcMoyennes(req, eleveId, trimestre) {
  const e = req.t.get('SELECT * FROM eleves WHERE school_id=? AND id=?', req.school_id, eleveId);
  const mats = req.t.all(`SELECT DISTINCT m.id, m.nom, m.coefficient FROM evaluations ev JOIN matieres m ON m.id=ev.matiere_id AND m.school_id=ev.school_id
    WHERE ev.school_id=? AND ev.classe_id=? AND ev.annee_scolaire=? AND ev.deleted_at IS NULL AND (?=0 OR ev.trimestre=?) ORDER BY m.nom`, req.school_id, e.classe_id, e.annee_scolaire, trimestre, trimestre);
  const lignes = mats.map(m => {
    const ns = req.t.all(`SELECT n.valeur, ev.bareme FROM notes n JOIN evaluations ev ON ev.id=n.evaluation_id AND ev.school_id=n.school_id
      WHERE n.school_id=? AND n.eleve_id=? AND ev.matiere_id=? AND ev.annee_scolaire=? AND n.deleted_at IS NULL AND ev.deleted_at IS NULL AND (?=0 OR ev.trimestre=?)`, req.school_id, eleveId, m.id, e.annee_scolaire, trimestre, trimestre);
    const moy = ns.length ? ns.reduce((s, x) => s + (x.valeur / x.bareme) * 20, 0) / ns.length : null;
    return { matiere_id: m.id, matiere: m.nom, coefficient: m.coefficient, moyenne: moy === null ? null : Math.round(moy * 100) / 100, nb_notes: ns.length };
  });
  const avec = lignes.filter(l => l.moyenne !== null); const sc = avec.reduce((s, l) => s + l.coefficient, 0);
  const mg = sc ? Math.round(avec.reduce((s, l) => s + l.moyenne * l.coefficient, 0) / sc * 100) / 100 : null;
  return { lignes, moyenne_generale: mg };
}
function rangClasse(req, eleve, trimestre) {
  const camarades = req.t.all('SELECT id FROM eleves WHERE school_id=? AND classe_id=? AND deleted_at IS NULL', req.school_id, eleve.classe_id);
  const moys = camarades.map(c => ({ id: c.id, m: calcMoyennes(req, c.id, trimestre).moyenne_generale })).filter(x => x.m !== null).sort((a, b) => b.m - a.m);
  const idx = moys.findIndex(x => x.id === eleve.id);
  return { rang: idx >= 0 ? idx + 1 : null, effectif: moys.length };
}
function peutVoirEleve(req, eleveId) {
  const e = req.t.get('SELECT * FROM eleves WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, eleveId);
  if (!e) return null;                                   // introuvable dans CETTE école
  const u = req.user;
  if (['admin', 'comptable'].includes(req.role)) return e;
  if (req.role === 'parent' && e.parent_user_id === u.id) return e;
  if (req.role === 'eleve' && e.user_id === u.id) return e;
  if (req.role === 'enseignant') {
    const ens = req.t.get('SELECT id FROM enseignants WHERE school_id=? AND user_id=?', req.school_id, u.id);
    if (ens && nbRef(req, 'SELECT COUNT(*) n FROM affectations WHERE school_id=? AND enseignant_id=? AND classe_id=? AND deleted_at IS NULL', ens.id, e.classe_id)) return e;
  }
  return false;
}
app.get('/api/eleves/:id/moyennes', auth, ecoleRequise, wrap((req, res) => {
  const e = peutVoirEleve(req, req.params.id); if (e === null) return bad(res, 'Introuvable', 404); if (e === false) return bad(res, 'Accès refusé', 403);
  const t = +req.query.trimestre || 0; const m = calcMoyennes(req, e.id, t);
  res.json({ eleve: { id: e.id, nom: e.nom, prenom: e.prenom }, trimestre: t, ...m, ...rangClasse(req, e, t) });
}));
app.get('/api/eleves/:id/bulletin.pdf', auth, ecoleRequise, wrap((req, res) => {
  const e = peutVoirEleve(req, req.params.id); if (e === null) return bad(res, 'Introuvable', 404); if (e === false) return bad(res, 'Accès refusé', 403);
  if (req.role === 'eleve') return bad(res, 'Accès refusé', 403);
  const t = +req.query.trimestre || 1; const m = calcMoyennes(req, e.id, t); const r = rangClasse(req, e, t);
  const cl = req.t.get("SELECT niveau||' '||section n FROM classes WHERE school_id=? AND id=?", req.school_id, e.classe_id);
  const abs = req.t.get('SELECT COUNT(*) total, COALESCE(SUM(justifiee),0) justifiees FROM absences WHERE school_id=? AND eleve_id=? AND annee_scolaire=? AND deleted_at IS NULL', req.school_id, e.id, e.annee_scolaire);
  const pdf = bulletinPdf({ ecole: nomEcole(req), eleve: e, classe: cl ? cl.n : '-', annee: e.annee_scolaire, trimestre: t, lignes: m.lignes, moyenneGenerale: m.moyenne_generale, rang: r.rang, effectif: r.effectif, absences: abs });
  U.audit(auditCtx(req), 'telechargement_bulletin', 'eleves', e.id);
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="bulletin-${e.matricule}-T${t}.pdf"`); res.send(pdf);
}));
function enfantsDe(req) {
  const u = req.user;
  if (u.role === 'parent') return req.t.all('SELECT * FROM eleves WHERE school_id=? AND parent_user_id=? AND deleted_at IS NULL', req.school_id, u.id);
  if (u.role === 'eleve') return req.t.all('SELECT * FROM eleves WHERE school_id=? AND user_id=? AND deleted_at IS NULL', req.school_id, u.id);
  return [];
}
app.get('/api/mes-absences', auth, ecoleRequise, roles('parent', 'eleve'), wrap((req, res) => {
  const col = req.role === 'parent' ? 'parent_user_id' : 'user_id';
  res.json(req.t.all(`SELECT a.*, e.prenom||' '||e.nom eleve_nom FROM absences a JOIN eleves e ON e.id=a.eleve_id AND e.school_id=a.school_id
    WHERE a.school_id=? AND e.${col}=? AND a.deleted_at IS NULL ORDER BY a.date DESC`, req.school_id, req.user.id));
}));
app.post('/api/absences/:id/justifier', auth, ecoleRequise, roles('parent'), wrap((req, res) => {
  const a = req.t.get('SELECT a.*, e.parent_user_id FROM absences a JOIN eleves e ON e.id=a.eleve_id AND e.school_id=a.school_id WHERE a.school_id=? AND a.id=? AND a.deleted_at IS NULL', req.school_id, req.params.id);
  if (!a || a.parent_user_id !== req.user.id) return bad(res, 'Introuvable', 404);
  if (!req.body.justification) return bad(res, 'Justification requise');
  req.t.run('UPDATE absences SET justifiee=1, justification=? WHERE school_id=? AND id=?', req.body.justification, req.school_id, a.id);
  U.audit(req.user, 'justification_absence', 'absences', a.id, { justifiee: a.justifiee }, { justifiee: 1 }); res.json({ ok: true });
}));

// ------------------------------------------------------------------ paiements
app.get('/api/paiements', auth, ecoleRequise, wrap((req, res) => {
  const base = "SELECT p.*, e.prenom||' '||e.nom AS eleve_nom, e.matricule FROM paiements p JOIN eleves e ON e.id=p.eleve_id AND e.school_id=p.school_id WHERE p.school_id=? AND p.deleted_at IS NULL";
  if (['admin', 'comptable'].includes(req.role)) return res.json(req.t.all(base + ' ORDER BY p.id DESC', req.school_id));
  if (req.role === 'parent') return res.json(req.t.all(base + ' AND e.parent_user_id=? ORDER BY p.id DESC', req.school_id, req.user.id));
  return bad(res, 'Accès refusé', 403);
}));
app.post('/api/paiements', auth, ecoleRequise, roles('admin', 'comptable'), wrap((req, res) => {
  const { eleve_id, montant, date, mode, reference, libelle } = req.body || {};
  const e = req.t.get('SELECT * FROM eleves WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, eleve_id);
  if (!e) return bad(res, 'Élève introuvable dans cette école');
  if (!(+montant > 0)) return bad(res, 'Le montant doit être positif');
  if (!['especes', 'virement', 'mobile_money', 'cheque'].includes(mode)) return bad(res, 'Mode de paiement invalide');
  const d = date || new Date().toISOString().slice(0, 10);
  const avant = U.soldeEleve(req.school_id, e.id);
  if (+montant > avant.solde + 0.0005) return bad(res, `Le montant dépasse le solde restant (${avant.solde.toFixed(3)} TND)`);
  const num = U.numeroRecu(req.school_id, e.annee_scolaire);
  db.exec('BEGIN'); let pid;
  try {
    pid = req.t.run('INSERT INTO paiements (school_id,eleve_id,montant,date,mode,reference,libelle,numero_recu,annee_scolaire,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)',
      req.school_id, e.id, +montant, d, mode, reference || null, libelle || 'Frais de scolarité', num, e.annee_scolaire, req.user.id).lastInsertRowid;
    req.t.run('UPDATE paiements SET solde_apres=? WHERE school_id=? AND id=?', U.soldeEleve(req.school_id, e.id).solde, req.school_id, pid);
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  const p = req.t.get('SELECT * FROM paiements WHERE school_id=? AND id=?', req.school_id, pid);
  U.audit(auditCtx(req), 'creation', 'paiements', pid, null, { montant: p.montant, eleve_id: e.id, recu: num });
  let message_id = null;
  if (e.parent_user_id) {
    const lien = `/api/paiements/${pid}/recu.pdf`;
    message_id = U.sendSystemMessage({ schoolId: req.school_id, expediteurId: req.user.id, destinataires: [e.parent_user_id], eleveId: e.id, important: true,
      objet: `Paiement reçu - ${e.prenom} ${e.nom}`,
      corps: `Nous avons bien enregistré votre paiement.\n\nMontant payé : ${U.fmtMontant(p.montant)}\nDate : ${p.date}\nMode : ${p.mode}\nNouveau solde restant : ${U.fmtMontant(p.solde_apres)}\nReçu n° ${num} : ${lien}`,
      pieces: [{ nom: `recu-${num}.pdf`, url: lien }] });
    req.t.run('INSERT INTO journal_envois (school_id,type,destinataire_id,canal,statut,detail) VALUES (?,?,?,?,?,?)', req.school_id, 'paiement', e.parent_user_id, 'messagerie', 'envoye', `message ${message_id} / ${num}`);
  } else req.t.run('INSERT INTO journal_envois (school_id,type,canal,statut,detail) VALUES (?,?,?,?,?)', req.school_id, 'paiement', 'messagerie', 'echec', `Aucun parent rattaché à l'élève ${e.id}`);
  res.status(201).json({ ...p, message_id });
}));
app.put('/api/paiements/:id', auth, ecoleRequise, roles('admin', 'comptable'), wrap((req, res) => {
  const a = req.t.get('SELECT * FROM paiements WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, req.params.id); if (!a) return bad(res, 'Introuvable', 404);
  const d = {}; for (const c of ['montant', 'date', 'mode', 'reference', 'libelle']) if (req.body[c] !== undefined) d[c] = req.body[c];
  if (d.montant !== undefined && !(+d.montant > 0)) return bad(res, 'Le montant doit être positif');
  if (d.mode && !['especes', 'virement', 'mobile_money', 'cheque'].includes(d.mode)) return bad(res, 'Mode de paiement invalide');
  const keys = Object.keys(d); if (!keys.length) return bad(res, 'Aucune modification');
  req.t.run(`UPDATE paiements SET ${keys.map(k => k + '=?').join(',')} WHERE school_id=? AND id=?`, ...keys.map(k => d[k]), req.school_id, a.id);
  req.t.run('UPDATE paiements SET solde_apres=? WHERE school_id=? AND id=?', U.soldeEleve(req.school_id, a.eleve_id).solde, req.school_id, a.id);
  const ap = req.t.get('SELECT * FROM paiements WHERE school_id=? AND id=?', req.school_id, a.id);
  const dA = {}, dN = {}; for (const k of keys) if (a[k] !== ap[k]) { dA[k] = a[k]; dN[k] = ap[k]; }
  U.audit(auditCtx(req), 'modification', 'paiements', a.id, dA, dN); res.json(ap);
}));
app.delete('/api/paiements/:id', auth, ecoleRequise, roles('admin', 'comptable'), wrap((req, res) => {
  const a = req.t.get('SELECT * FROM paiements WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, req.params.id); if (!a) return bad(res, 'Introuvable', 404);
  req.t.run("UPDATE paiements SET deleted_at=datetime('now') WHERE school_id=? AND id=?", req.school_id, a.id);
  U.audit(auditCtx(req), 'suppression', 'paiements', a.id, a, null); res.json({ ok: true });
}));
app.get('/api/paiements/:id/recu.pdf', auth, ecoleRequise, wrap((req, res) => {
  const p = req.t.get('SELECT * FROM paiements WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, req.params.id); if (!p) return bad(res, 'Introuvable', 404);
  const e = peutVoirEleve(req, p.eleve_id); if (!e || ['enseignant', 'eleve'].includes(req.role)) return bad(res, 'Accès refusé', 403);
  const pdf = recuPdf({ ecole: nomEcole(req), recu: p.numero_recu, eleve: e, paiement: p, solde: p.solde_apres ?? U.soldeEleve(req.school_id, e.id).solde });
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="${p.numero_recu}.pdf"`); res.send(pdf);
}));
app.get('/api/eleves/:id/finance', auth, ecoleRequise, wrap((req, res) => {
  const e = peutVoirEleve(req, req.params.id); if (e === null) return bad(res, 'Introuvable', 404);
  if (!e || !['admin', 'comptable', 'parent'].includes(req.role)) return bad(res, 'Accès refusé', 403);
  res.json({ ...U.soldeEleve(req.school_id, e.id), paiements: req.t.all('SELECT * FROM paiements WHERE school_id=? AND eleve_id=? AND deleted_at IS NULL ORDER BY date DESC', req.school_id, e.id) });
}));
app.get('/api/impayes', auth, ecoleRequise, roles('admin', 'comptable'), wrap((req, res) => {
  const out = req.t.all('SELECT id,matricule,nom,prenom,parent_user_id FROM eleves WHERE school_id=? AND deleted_at IS NULL', req.school_id)
    .map(e => ({ ...e, ...U.soldeEleve(req.school_id, e.id) })).filter(x => x.solde > 0.0005);
  res.json(out.sort((a, b) => b.solde - a.solde));
}));
app.post('/api/impayes/relancer', auth, ecoleRequise, roles('admin', 'comptable'), wrap((req, res) => {
  let n = 0;
  // tâche de fond : l'école est passée explicitement, jamais déduite d'une session (cf. guide §6)
  for (const e of req.t.all('SELECT id,nom,prenom,parent_user_id FROM eleves WHERE school_id=? AND deleted_at IS NULL AND parent_user_id IS NOT NULL', req.school_id)) {
    const s = U.soldeEleve(req.school_id, e.id); if (s.solde <= 0.0005) continue;
    U.sendSystemMessage({ schoolId: req.school_id, expediteurId: req.user.id, destinataires: [e.parent_user_id], eleveId: e.id, important: true,
      objet: `Rappel de paiement - ${e.prenom} ${e.nom}`, corps: `Un solde de ${U.fmtMontant(s.solde)} reste à régler pour ${e.prenom} ${e.nom}. Merci de régulariser votre situation.` }); n++;
  }
  U.audit(auditCtx(req), 'relance_impayes', 'paiements', null, null, { relances: n }); res.json({ relances: n });
}));
app.get('/api/export/paiements.csv', auth, ecoleRequise, roles('admin', 'comptable'), wrap((req, res) => {
  const rows = req.t.all('SELECT p.numero_recu,p.date,e.matricule,e.nom,e.prenom,p.montant,p.mode,p.libelle,p.annee_scolaire FROM paiements p JOIN eleves e ON e.id=p.eleve_id AND e.school_id=p.school_id WHERE p.school_id=? AND p.deleted_at IS NULL ORDER BY p.date', req.school_id);
  const cols = ['numero_recu', 'date', 'matricule', 'nom', 'prenom', 'montant', 'mode', 'libelle', 'annee_scolaire'];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', 'attachment; filename="paiements.csv"');
  res.send('\ufeff' + cols.join(',') + '\n' + rows.map(r => cols.map(c => csvEsc(r[c])).join(',')).join('\n'));
}));

// ------------------------------------------------------------------ fichiers : un dossier par école + contrôle d'accès
const EXT_OK = ['.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.doc', '.docx', '.txt', '.xls', '.xlsx', '.odt'];
app.post('/api/upload', auth, ecoleRequise, wrap((req, res) => {
  const { nom, data } = req.body || {};
  if (!nom || !data) return bad(res, 'Fichier invalide');
  const ext = path.extname(String(nom)).toLowerCase(); if (!EXT_OK.includes(ext)) return bad(res, 'Type de fichier non autorisé');
  const buf = Buffer.from(String(data).replace(/^data:[^,]*,/, ''), 'base64');
  if (!buf.length || buf.length > 10 * 1024 * 1024) return bad(res, 'Fichier vide ou supérieur à 10 Mo');
  const dir = path.join(UPLOAD_DIR, 'ecole-' + req.school_id); fs.mkdirSync(dir, { recursive: true });
  const id = crypto.randomBytes(16).toString('hex') + ext;
  fs.writeFileSync(path.join(dir, id), buf);
  res.status(201).json({ fichier: id, nom: path.basename(String(nom)), taille: buf.length });
}));
function fichierAutorise(req, id) {
  const like = `%${id}%`;
  const dev = req.t.get('SELECT * FROM devoirs WHERE school_id=? AND (piece_jointe=? OR correction_fichier=?) AND deleted_at IS NULL', req.school_id, id, id);
  if (dev) {
    if (['admin', 'enseignant'].includes(req.role)) return true;
    if (dev.correction_fichier === id && !(dev.correction_publiee && dev.date_remise <= new Date().toISOString().slice(0, 10))) return false;
    return enfantsDe(req).some(e => e.classe_id === dev.classe_id);
  }
  const dep = req.t.get('SELECT d.*, dv.classe_id FROM depots d JOIN devoirs dv ON dv.id=d.devoir_id AND dv.school_id=d.school_id WHERE d.school_id=? AND d.fichiers LIKE ? AND d.deleted_at IS NULL', req.school_id, like);
  if (dep) {
    if (['admin', 'enseignant'].includes(req.role)) return true;
    const e = req.t.get('SELECT * FROM eleves WHERE school_id=? AND id=?', req.school_id, dep.eleve_id);
    return (req.role === 'eleve' && e.user_id === req.user.id) || (req.role === 'parent' && e.parent_user_id === req.user.id);
  }
  const msg = req.t.get('SELECT id, expediteur_id FROM messages WHERE school_id=? AND pieces_jointes LIKE ?', req.school_id, like);
  if (msg) return msg.expediteur_id === req.user.id || !!req.t.get('SELECT 1 FROM message_destinataires WHERE school_id=? AND message_id=? AND user_id=?', req.school_id, msg.id, req.user.id);
  return false;
}
app.get('/api/fichiers/:id', auth, ecoleRequise, wrap((req, res) => {
  const id = path.basename(String(req.params.id || ''));
  if (!/^[a-f0-9]{32}\.[a-z0-9]+$/i.test(id)) return bad(res, 'Introuvable', 404);
  const f = path.join(UPLOAD_DIR, 'ecole-' + req.school_id, id);
  if (!fs.existsSync(f)) return bad(res, 'Introuvable', 404);
  if (!fichierAutorise(req, id)) return bad(res, 'Accès refusé', 403);
  const dlName = path.basename(String(req.query.nom || id)) || id;
  res.download(f, dlName);
}));

// ------------------------------------------------------------------ devoirs
function notifierDevoir(req, devoirId, d) {
  for (const e of req.t.all('SELECT user_id, parent_user_id FROM eleves WHERE school_id=? AND classe_id=? AND deleted_at IS NULL', req.school_id, d.classe_id))
    for (const uid of [e.user_id, e.parent_user_id].filter(Boolean)) U.notify(req.school_id, uid, 'Nouveau devoir', d.titre, '#/devoirs');
}
function enseignantDe(req) { return req.t.get('SELECT * FROM enseignants WHERE school_id=? AND user_id=? AND deleted_at IS NULL', req.school_id, req.user.id); }
function monDevoir(req, res, id) {
  const dv = req.t.get('SELECT * FROM devoirs WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, id);
  if (!dv) { bad(res, 'Introuvable', 404); return null; }
  if (req.role === 'enseignant') {
    const ens = enseignantDe(req);
    if (!ens || !nbRef(req, 'SELECT COUNT(*) n FROM affectations WHERE school_id=? AND enseignant_id=? AND classe_id=? AND matiere_id=? AND deleted_at IS NULL', ens.id, dv.classe_id, dv.matiere_id)) { bad(res, 'Vous n\'êtes pas affecté à cette classe/matière', 403); return null; }
  } else if (req.role !== 'admin') { bad(res, 'Accès refusé', 403); return null; }
  return dv;
}
app.post('/api/devoirs', auth, ecoleRequise, roles('admin', 'enseignant'), wrap((req, res) => {
  const b = req.body || {};
  for (const f of ['titre', 'matiere_id', 'classe_id', 'date_remise']) if (!b[f]) return bad(res, `Champ obligatoire : ${f}`);
  const classe = req.t.get('SELECT * FROM classes WHERE school_id=? AND id=?', req.school_id, b.classe_id);
  const matiere = req.t.get('SELECT * FROM matieres WHERE school_id=? AND id=?', req.school_id, b.matiere_id);
  if (!classe || !matiere) return bad(res, 'Classe ou matière introuvable dans cette école');
  let ens;
  if (req.role === 'enseignant') {
    ens = enseignantDe(req); if (!ens) return bad(res, 'Profil enseignant introuvable', 403);
    if (!nbRef(req, 'SELECT COUNT(*) n FROM affectations WHERE school_id=? AND enseignant_id=? AND classe_id=? AND matiere_id=? AND deleted_at IS NULL', ens.id, b.classe_id, b.matiere_id)) return bad(res, 'Vous n\'êtes pas affecté à cette classe/matière', 403);
  } else {
    const a = req.t.get('SELECT enseignant_id FROM affectations WHERE school_id=? AND classe_id=? AND matiere_id=? AND deleted_at IS NULL', req.school_id, b.classe_id, b.matiere_id);
    ens = a ? { id: a.enseignant_id } : req.t.get('SELECT id FROM enseignants WHERE school_id=? AND deleted_at IS NULL', req.school_id);
    if (!ens) return bad(res, 'Aucun enseignant disponible dans cette école');
  }
  const r = req.t.run('INSERT INTO devoirs (school_id,titre,description,matiere_id,classe_id,enseignant_id,date_remise,bareme,piece_jointe,piece_jointe_nom,annee_scolaire) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    req.school_id, b.titre, b.description || null, b.matiere_id, b.classe_id, ens.id, b.date_remise, +b.bareme || 20, b.piece_jointe || null, b.piece_jointe_nom || null, req.school.annee_courante);
  U.audit(auditCtx(req), 'creation', 'devoirs', r.lastInsertRowid, null, { titre: b.titre });
  notifierDevoir(req, r.lastInsertRowid, b);
  res.status(201).json(req.t.get('SELECT * FROM devoirs WHERE school_id=? AND id=?', req.school_id, r.lastInsertRowid));
}));
app.post('/api/devoirs/:id/correction', auth, ecoleRequise, roles('admin', 'enseignant'), wrap((req, res) => {
  const dv = monDevoir(req, res, req.params.id); if (!dv) return;
  if (!req.body.fichier) return bad(res, 'Fichier requis');
  req.t.run('UPDATE devoirs SET correction_fichier=?, correction_nom=?, correction_publiee=1 WHERE school_id=? AND id=?', req.body.fichier, req.body.nom || 'correction', req.school_id, dv.id);
  U.audit(auditCtx(req), 'correction_publiee', 'devoirs', dv.id);
  for (const e of req.t.all('SELECT user_id,parent_user_id FROM eleves WHERE school_id=? AND classe_id=? AND deleted_at IS NULL', req.school_id, dv.classe_id)) for (const uid of [e.user_id, e.parent_user_id].filter(Boolean)) U.notify(req.school_id, uid, 'Correction disponible', dv.titre, '#/devoirs');
  res.json({ ok: true });
}));
app.get('/api/devoirs/:id/depots', auth, ecoleRequise, roles('admin', 'enseignant'), wrap((req, res) => {
  const dv = monDevoir(req, res, req.params.id); if (!dv) return;
  const eleves = req.t.all('SELECT id,nom,prenom FROM eleves WHERE school_id=? AND classe_id=? AND deleted_at IS NULL ORDER BY nom', req.school_id, dv.classe_id);
  res.json(eleves.map(e => {
    const d = req.t.get('SELECT * FROM depots WHERE school_id=? AND devoir_id=? AND eleve_id=? AND deleted_at IS NULL', req.school_id, dv.id, e.id);
    return { eleve_id: e.id, eleve_nom: `${e.prenom} ${e.nom}`, statut: !d ? 'non rendu' : d.en_retard ? 'en retard' : 'rendu', depot: d ? { ...d, fichiers: JSON.parse(d.fichiers) } : null };
  }));
}));
app.post('/api/depots/:id/noter', auth, ecoleRequise, roles('admin', 'enseignant'), wrap((req, res) => {
  const dep = req.t.get('SELECT * FROM depots WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, req.params.id); if (!dep) return bad(res, 'Introuvable', 404);
  const dv = monDevoir(req, res, dep.devoir_id); if (!dv) return;
  const note = +req.body.note; if (isNaN(note) || note < 0 || note > dv.bareme) return bad(res, `La note doit être comprise entre 0 et ${dv.bareme}`);
  const publier = req.body.publier === undefined ? 1 : (req.body.publier ? 1 : 0);
  req.t.run('UPDATE depots SET note=?, commentaire_enseignant=?, note_publiee=? WHERE school_id=? AND id=?', note, req.body.commentaire || null, publier, req.school_id, dep.id);
  U.audit(auditCtx(req), 'notation_devoir', 'depots', dep.id, { note: dep.note }, { note });
  if (publier) { const e = req.t.get('SELECT user_id,parent_user_id FROM eleves WHERE school_id=? AND id=?', req.school_id, dep.eleve_id); for (const uid of [e.user_id, e.parent_user_id].filter(Boolean)) U.notify(req.school_id, uid, 'Note de devoir publiée', `${dv.titre} : ${note}/${dv.bareme}`, '#/devoirs'); }
  res.json({ ok: true });
}));
app.get('/api/mes-enfants', auth, ecoleRequise, roles('parent', 'eleve'), wrap((req, res) => {
  res.json(enfantsDe(req).map(e => ({ id: e.id, nom: e.nom, prenom: e.prenom, matricule: e.matricule, classe_id: e.classe_id,
    classe_nom: (req.t.get("SELECT niveau||' '||section n FROM classes WHERE school_id=? AND id=?", req.school_id, e.classe_id) || {}).n,
    ...(req.role === 'parent' ? { finance: U.soldeEleve(req.school_id, e.id) } : {}) })));
}));
app.get('/api/mes-devoirs', auth, ecoleRequise, roles('parent', 'eleve'), wrap((req, res) => {
  const today = new Date().toISOString().slice(0, 10); const out = [];
  for (const e of enfantsDe(req)) {
    for (const dv of req.t.all("SELECT d.*, m.nom matiere_nom FROM devoirs d JOIN matieres m ON m.id=d.matiere_id AND m.school_id=d.school_id WHERE d.school_id=? AND d.classe_id=? AND d.deleted_at IS NULL ORDER BY d.date_remise DESC", req.school_id, e.classe_id)) {
      const dep = req.t.get('SELECT * FROM depots WHERE school_id=? AND devoir_id=? AND eleve_id=? AND deleted_at IS NULL', req.school_id, dv.id, e.id);
      const corrVisible = dv.correction_publiee && dv.date_remise <= today;
      out.push({ devoir_id: dv.id, titre: dv.titre, description: dv.description, matiere_nom: dv.matiere_nom, date_remise: dv.date_remise, bareme: dv.bareme, piece_jointe: dv.piece_jointe, piece_jointe_nom: dv.piece_jointe_nom,
        eleve_id: e.id, eleve_nom: `${e.prenom} ${e.nom}`,
        statut: !dep ? (dv.date_remise < today ? 'non rendu' : 'à rendre') : dep.note_publiee ? 'noté' : dep.en_retard ? 'en retard' : 'rendu',
        depot: dep ? { id: dep.id, fichiers: JSON.parse(dep.fichiers), date_depot: dep.date_depot, vu_parent: !!dep.vu_parent, note: dep.note_publiee ? dep.note : null, commentaire: dep.note_publiee ? dep.commentaire_enseignant : null } : null,
        correction: corrVisisibleSafe(corrVisible, dv) });
    }
  }
  res.json(out);
}));
function corrVisisibleSafe(v, dv) { return v ? { fichier: dv.correction_fichier, nom: dv.correction_nom } : null; }
app.post('/api/devoirs/:id/deposer', auth, ecoleRequise, roles('eleve'), wrap((req, res) => {
  const dv = req.t.get('SELECT * FROM devoirs WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, req.params.id); if (!dv) return bad(res, 'Introuvable', 404);
  const e = enfantsDe(req).find(x => x.classe_id === dv.classe_id); if (!e) return bad(res, 'Ce devoir ne concerne pas votre classe', 403);
  const fichiers = Array.isArray(req.body.fichiers) ? req.body.fichiers : [];
  if (!fichiers.length) return bad(res, 'Au moins un fichier est requis');
  for (const f of fichiers) if (!f.fichier || !fs.existsSync(path.join(UPLOAD_DIR, 'ecole-' + req.school_id, path.basename(f.fichier)))) return bad(res, 'Fichier non téléversé');
  const today = new Date().toISOString().slice(0, 10);
  const ex = req.t.get('SELECT * FROM depots WHERE school_id=? AND devoir_id=? AND eleve_id=? AND deleted_at IS NULL', req.school_id, dv.id, e.id);
  if (ex && dv.date_remise < today) return bad(res, 'La date de remise est dépassée : le dépôt ne peut plus être modifié', 409);
  const retard = dv.date_remise < today ? 1 : 0;
  if (ex) req.t.run("UPDATE depots SET fichiers=?, commentaire_eleve=?, date_depot=datetime('now'), en_retard=? WHERE school_id=? AND id=?", JSON.stringify(fichiers), req.body.commentaire || null, retard, req.school_id, ex.id);
  else req.t.run("INSERT INTO depots (school_id,devoir_id,eleve_id,fichiers,commentaire_eleve,date_depot,en_retard,annee_scolaire) VALUES (?,?,?,?,?,datetime('now'),?,?)", req.school_id, dv.id, e.id, JSON.stringify(fichiers), req.body.commentaire || null, retard, dv.annee_scolaire);
  U.audit(req.user, ex ? 'modification' : 'creation', 'depots', null, null, { devoir_id: dv.id, eleve_id: e.id });
  const ens = req.t.get('SELECT user_id FROM enseignants WHERE school_id=? AND id=?', req.school_id, dv.enseignant_id);
  if (ens && ens.user_id) U.notify(req.school_id, ens.user_id, 'Travail déposé', `${e.prenom} ${e.nom} - ${dv.titre}`, '#/devoirs');
  res.status(ex ? 200 : 201).json({ ok: true, en_retard: !!retard });
}));
app.post('/api/depots/:id/vu', auth, ecoleRequise, roles('parent'), wrap((req, res) => {
  const d = req.t.get('SELECT d.*, e.parent_user_id FROM depots d JOIN eleves e ON e.id=d.eleve_id AND e.school_id=d.school_id WHERE d.school_id=? AND d.id=? AND d.deleted_at IS NULL', req.school_id, req.params.id);
  if (!d || d.parent_user_id !== req.user.id) return bad(res, 'Introuvable', 404);
  req.t.run("UPDATE depots SET vu_parent=1, vu_parent_date=datetime('now') WHERE school_id=? AND id=?", req.school_id, d.id); res.json({ ok: true });
}));
app.get('/api/mon-emploi-du-temps', auth, ecoleRequise, wrap((req, res) => {
  const an = req.school.annee_courante; let classes = [], ens = null;
  if (['parent', 'eleve'].includes(req.role)) classes = [...new Set(enfantsDe(req).map(e => e.classe_id).filter(Boolean))];
  else if (req.role === 'enseignant') ens = enseignantDe(req);
  else classes = req.t.all('SELECT id FROM classes WHERE school_id=? AND deleted_at IS NULL AND annee_scolaire=?', req.school_id, an).map(c => c.id);
  const sel = ENRICH.creneaux + ' WHERE t.school_id=? AND t.deleted_at IS NULL AND t.annee_scolaire=? ';
  let rows;
  if (ens) rows = req.t.all(sel + 'AND t.enseignant_id=? ORDER BY t.jour,t.heure_debut', req.school_id, an, ens.id);
  else if (!classes.length) rows = [];
  else rows = req.t.all(sel + `AND t.classe_id IN (${classes.map(() => '?').join(',')}) ORDER BY t.jour,t.heure_debut`, req.school_id, an, ...classes);
  res.json(rows);
}));

// ------------------------------------------------------------------ messagerie (jamais entre écoles)
function destinatairesPermis(req) {
  const out = []; const sid = req.school_id; const u = { ...req.user, role: req.role };
  const add = rows => rows.forEach(r => out.push({ id: r.id, nom: `${r.prenom} ${r.nom}`, role: r.role, eleve: r.eleve || null }));
  if (['admin', 'comptable'].includes(u.role)) add(req.t.all("SELECT id,prenom,nom,role FROM users WHERE school_id=? AND actif=1 AND deleted_at IS NULL AND id<>?", sid, u.id));
  else if (u.role === 'enseignant') {
    const ens = enseignantDe(req);
    if (ens) add(req.t.all(`SELECT DISTINCT us.id,us.prenom,us.nom,us.role, e.prenom||' '||e.nom AS eleve FROM eleves e JOIN affectations a ON a.classe_id=e.classe_id AND a.school_id=e.school_id JOIN users us ON us.id=e.parent_user_id AND us.school_id=e.school_id
      WHERE e.school_id=? AND a.enseignant_id=? AND a.deleted_at IS NULL AND e.deleted_at IS NULL AND us.actif=1`, sid, ens.id));
    add(req.t.all("SELECT id,prenom,nom,role FROM users WHERE school_id=? AND role='admin' AND actif=1 AND deleted_at IS NULL", sid));
  } else if (u.role === 'parent') {
    add(req.t.all("SELECT id,prenom,nom,role FROM users WHERE school_id=? AND role IN ('admin','comptable') AND actif=1 AND deleted_at IS NULL", sid));
    add(req.t.all(`SELECT DISTINCT us.id,us.prenom,us.nom,us.role, e.prenom||' '||e.nom AS eleve FROM eleves e JOIN affectations a ON a.classe_id=e.classe_id AND a.school_id=e.school_id JOIN enseignants en ON en.id=a.enseignant_id AND en.school_id=e.school_id JOIN users us ON us.id=en.user_id AND us.school_id=e.school_id
      WHERE e.school_id=? AND e.parent_user_id=? AND a.deleted_at IS NULL AND e.deleted_at IS NULL AND us.actif=1`, sid, u.id));
  } else if (u.role === 'eleve') add(req.t.all("SELECT id,prenom,nom,role FROM users WHERE school_id=? AND role='admin' AND actif=1 AND deleted_at IS NULL", sid));
  return out;
}
app.get('/api/messagerie/destinataires', auth, ecoleRequise, wrap((req, res) => res.json(destinatairesPermis(req))));
function envoyerBrouillon(req, msgId, dests) {
  db.exec('BEGIN');
  try {
    req.t.run("UPDATE messages SET statut='envoye', thread_id=COALESCE(thread_id,id), sent_at=datetime('now') WHERE school_id=? AND id=? AND statut='brouillon'", req.school_id, msgId);
    for (const d of dests) req.t.run('INSERT OR IGNORE INTO message_destinataires (school_id,message_id,user_id) VALUES (?,?,?)', req.school_id, msgId, d);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  const m = req.t.get('SELECT * FROM messages WHERE school_id=? AND id=?', req.school_id, msgId);
  for (const d of dests) U.notify(req.school_id, d, m.objet, m.corps.slice(0, 140), '#/messages', m.important);
}
app.post('/api/messages', auth, ecoleRequise, wrap((req, res) => {
  const b = req.body || {};
  if (!b.objet || !String(b.objet).trim()) return bad(res, 'L\'objet est obligatoire');
  if (!b.corps || !String(b.corps).trim()) return bad(res, 'Le message est vide');
  if (b.eleve_id && !fkOk(req, 'eleves', b.eleve_id)) return bad(res, 'Élève introuvable dans cette école');
  const dests = [...new Set((b.destinataires || []).map(Number))];
  const brouillon = !!b.brouillon;
  if (!brouillon && !dests.length) return bad(res, 'Au moins un destinataire est requis');
  const permis = new Set(destinatairesPermis(req).map(d => d.id));
  for (const d of dests) if (!permis.has(d)) return bad(res, 'Vous n\'êtes pas autorisé à écrire à ce destinataire', 403);
  let thread = null;
  if (b.reponse_a) {
    const o = req.t.get("SELECT * FROM messages WHERE school_id=? AND id=? AND statut='envoye'", req.school_id, b.reponse_a);
    if (o) { const ok = o.expediteur_id === req.user.id || req.t.get('SELECT 1 FROM message_destinataires WHERE school_id=? AND message_id=? AND user_id=?', req.school_id, o.id, req.user.id); if (ok) thread = o.thread_id || o.id; }
  }
  let id;
  db.exec('BEGIN');
  try {
    id = req.t.run(`INSERT INTO messages (school_id,expediteur_id,objet,corps,pieces_jointes,eleve_id,thread_id,statut,important,type,annee_scolaire)
      VALUES (?,?,?,?,?,?,?,'brouillon',?,'message',?)`, req.school_id, req.user.id, b.objet, b.corps, JSON.stringify(b.pieces_jointes || []), b.eleve_id || null, thread, b.important ? 1 : 0, req.school.annee_courante).lastInsertRowid;
    for (const d of dests) req.t.run('INSERT OR IGNORE INTO message_destinataires (school_id,message_id,user_id) VALUES (?,?,?)', req.school_id, id, d);
    if (!brouillon) req.t.run("UPDATE messages SET thread_id=COALESCE(thread_id,id), statut='envoye', sent_at=datetime('now') WHERE school_id=? AND id=?", req.school_id, id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  if (brouillon) return res.status(201).json({ id, statut: 'brouillon' });
  for (const d of dests) U.notify(req.school_id, d, b.objet, String(b.corps).slice(0, 140), '#/messages', b.important);
  U.audit(auditCtx(req), 'envoi_message', 'messages', id, null, { destinataires: dests });
  res.status(201).json({ id, statut: 'envoye' });
}));
app.put('/api/messages/:id', auth, ecoleRequise, wrap((req, res) => {
  const m = req.t.get('SELECT * FROM messages WHERE school_id=? AND id=?', req.school_id, req.params.id);
  if (!m || m.expediteur_id !== req.user.id) return bad(res, 'Introuvable', 404);
  if (m.statut === 'envoye') return bad(res, 'Un message envoyé est immuable : il ne peut être ni modifié ni supprimé', 403);
  const b = req.body || {};
  if (Array.isArray(b.destinataires)) {
    const permis = new Set(destinatairesPermis(req).map(d => d.id));
    for (const d of b.destinataires) if (!permis.has(+d)) return bad(res, 'Destinataire non autorisé', 403);
  }
  req.t.run('UPDATE messages SET objet=COALESCE(?,objet), corps=COALESCE(?,corps), important=COALESCE(?,important), pieces_jointes=COALESCE(?,pieces_jointes) WHERE school_id=? AND id=?',
    b.objet || null, b.corps || null, b.important === undefined ? null : (b.important ? 1 : 0), b.pieces_jointes ? JSON.stringify(b.pieces_jointes) : null, req.school_id, m.id);
  if (Array.isArray(b.destinataires)) {
    req.t.run('DELETE FROM message_destinataires WHERE school_id=? AND message_id=?', req.school_id, m.id);
    for (const d of b.destinataires) req.t.run('INSERT OR IGNORE INTO message_destinataires (school_id,message_id,user_id) VALUES (?,?,?)', req.school_id, m.id, +d);
  }
  if (b.envoyer) {
    const dests = req.t.all('SELECT user_id FROM message_destinataires WHERE school_id=? AND message_id=?', req.school_id, m.id).map(r => r.user_id);
    if (!dests.length) return bad(res, 'Au moins un destinataire est requis');
    envoyerBrouillon(req, m.id, dests);
    U.audit(auditCtx(req), 'envoi_message', 'messages', m.id, null, { destinataires: dests });
    return res.json({ ok: true, statut: 'envoye' });
  }
  res.json({ ok: true, statut: 'brouillon' });
}));
app.delete('/api/messages/:id', auth, ecoleRequise, wrap((req, res) => {
  const m = req.t.get('SELECT * FROM messages WHERE school_id=? AND id=?', req.school_id, req.params.id); if (!m) return bad(res, 'Introuvable', 404);
  if (m.expediteur_id === req.user.id) {
    if (m.statut === 'envoye') return bad(res, 'Un message envoyé est immuable : il ne peut être ni modifié ni supprimé', 403);
    req.t.run('DELETE FROM message_destinataires WHERE school_id=? AND message_id=?', req.school_id, m.id);
    req.t.run('DELETE FROM messages WHERE school_id=? AND id=?', req.school_id, m.id);
    return res.json({ ok: true });
  }
  const d = req.t.get('SELECT * FROM message_destinataires WHERE school_id=? AND message_id=? AND user_id=?', req.school_id, m.id, req.user.id);
  if (!d || m.statut !== 'envoye') return bad(res, 'Introuvable', 404);
  req.t.run('UPDATE message_destinataires SET masque=1 WHERE school_id=? AND id=?', req.school_id, d.id); res.json({ ok: true, masque: true });
}));
app.get('/api/messages', auth, ecoleRequise, wrap((req, res) => {
  const box = req.query.boite || 'reception'; const u = req.user.id; const sid = req.school_id;
  let rows;
  if (box === 'envoyes') rows = req.t.all(`SELECT m.*, (SELECT group_concat(us.prenom||' '||us.nom, ', ') FROM message_destinataires d JOIN users us ON us.id=d.user_id AND us.school_id=d.school_id WHERE d.school_id=m.school_id AND d.message_id=m.id) AS destinataires_noms FROM messages m WHERE m.school_id=? AND m.expediteur_id=? AND m.statut='envoye' ORDER BY m.sent_at DESC, m.id DESC`, sid, u);
  else if (box === 'brouillons') rows = req.t.all("SELECT m.*, (SELECT group_concat(d.user_id) FROM message_destinataires d WHERE d.school_id=m.school_id AND d.message_id=m.id) AS destinataires_ids FROM messages m WHERE m.school_id=? AND m.expediteur_id=? AND m.statut='brouillon' ORDER BY m.id DESC", sid, u);
  else rows = req.t.all(`SELECT m.*, d.lu_at, us.prenom||' '||us.nom AS expediteur_nom FROM messages m JOIN message_destinataires d ON d.message_id=m.id AND d.user_id=? AND d.school_id=m.school_id JOIN users us ON us.id=m.expediteur_id AND (us.school_id=m.school_id OR us.role='super_admin') WHERE m.school_id=? AND m.statut='envoye' AND d.masque=0 ORDER BY m.sent_at DESC, m.id DESC`, u, sid);
  res.json(rows.map(r => ({ ...r, pieces_jointes: JSON.parse(r.pieces_jointes || '[]') })));
}));
app.get('/api/messagerie/non-lus', auth, ecoleRequise, wrap((req, res) => {
  res.json({ messages: req.t.get("SELECT COUNT(*) n FROM message_destinataires d JOIN messages m ON m.id=d.message_id AND m.school_id=d.school_id WHERE d.school_id=? AND d.user_id=? AND d.lu_at IS NULL AND d.masque=0 AND m.statut='envoye'", req.school_id, req.user.id).n,
    notifications: req.t.get('SELECT COUNT(*) n FROM notifications WHERE school_id=? AND user_id=? AND lu=0', req.school_id, req.user.id).n });
}));
app.get('/api/messages/:id', auth, ecoleRequise, wrap((req, res) => {
  const m = req.t.get("SELECT m.*, us.prenom||' '||us.nom AS expediteur_nom FROM messages m JOIN users us ON us.id=m.expediteur_id AND (us.school_id=m.school_id OR us.role='super_admin') WHERE m.school_id=? AND m.id=?", req.school_id, req.params.id);
  if (!m) return bad(res, 'Introuvable', 404);
  const dest = req.t.get('SELECT * FROM message_destinataires WHERE school_id=? AND message_id=? AND user_id=?', req.school_id, m.id, req.user.id);
  const estExp = m.expediteur_id === req.user.id;
  if (!estExp && !(dest && m.statut === 'envoye')) return bad(res, 'Accès refusé', 403);
  if (dest && !dest.lu_at && m.statut === 'envoye') req.t.run("UPDATE message_destinataires SET lu_at=datetime('now') WHERE school_id=? AND id=?", req.school_id, dest.id);
  req.t.run('INSERT INTO acces_historique (school_id,user_id,message_id,thread_id) VALUES (?,?,?,?)', req.school_id, req.user.id, m.id, m.thread_id);
  const dst = req.t.all("SELECT u.id, u.prenom||' '||u.nom nom, d.lu_at FROM message_destinataires d JOIN users u ON u.id=d.user_id AND u.school_id=d.school_id WHERE d.school_id=? AND d.message_id=?", req.school_id, m.id);
  res.json({ ...m, pieces_jointes: JSON.parse(m.pieces_jointes || '[]'), destinataires: dst });
}));
app.get('/api/messages/:id/fil', auth, ecoleRequise, wrap((req, res) => {
  const m = req.t.get('SELECT * FROM messages WHERE school_id=? AND id=?', req.school_id, req.params.id); if (!m) return bad(res, 'Introuvable', 404);
  const tid = m.thread_id || m.id;
  const msgs = req.t.all("SELECT m.*, us.prenom||' '||us.nom AS expediteur_nom FROM messages m JOIN users us ON us.id=m.expediteur_id AND (us.school_id=m.school_id OR us.role='super_admin') WHERE m.school_id=? AND (m.thread_id=? OR m.id=?) AND m.statut='envoye' ORDER BY m.sent_at, m.id", req.school_id, tid, tid)
    .filter(x => x.expediteur_id === req.user.id || req.t.get('SELECT 1 FROM message_destinataires WHERE school_id=? AND message_id=? AND user_id=?', req.school_id, x.id, req.user.id));
  if (!msgs.length) return bad(res, 'Accès refusé', 403);
  req.t.run('INSERT INTO acces_historique (school_id,user_id,message_id,thread_id) VALUES (?,?,?,?)', req.school_id, req.user.id, m.id, tid);
  res.json(msgs.map(x => ({ ...x, pieces_jointes: JSON.parse(x.pieces_jointes || '[]') })));
}));
app.post('/api/annonces', auth, ecoleRequise, roles('admin'), wrap((req, res) => {
  const { objet, corps, audience } = req.body || {};
  if (!objet || !corps) return bad(res, 'Objet et contenu obligatoires');
  const aud = audience || 'tous'; if (!['tous', 'parents', 'enseignants', 'eleves'].includes(aud)) return bad(res, 'Audience invalide');
  const map = { tous: ['parent', 'eleve', 'enseignant', 'comptable', 'admin'], parents: ['parent'], enseignants: ['enseignant'], eleves: ['eleve'] };
  const ids = req.t.all(`SELECT id FROM users WHERE school_id=? AND actif=1 AND deleted_at IS NULL AND role IN (${map[aud].map(() => '?').join(',')})`, req.school_id, ...map[aud]).map(r => r.id).filter(i => i !== req.user.id);
  const id = U.sendSystemMessage({ schoolId: req.school_id, expediteurId: req.user.id, destinataires: ids, objet, corps, important: true, type: 'annonce', audience: aud });
  U.audit(auditCtx(req), 'annonce', 'messages', id, null, { audience: aud, destinataires: ids.length }); res.status(201).json({ id, destinataires: ids.length });
}));
app.get('/api/annonces', auth, ecoleRequise, wrap((req, res) => {
  res.json(req.t.all(`SELECT m.id,m.objet,m.corps,m.audience,m.sent_at, us.prenom||' '||us.nom expediteur_nom FROM messages m JOIN users us ON us.id=m.expediteur_id AND (us.school_id=m.school_id OR us.role='super_admin')
    WHERE m.school_id=? AND m.type='annonce' AND (m.expediteur_id=? OR EXISTS (SELECT 1 FROM message_destinataires d WHERE d.school_id=m.school_id AND d.message_id=m.id AND d.user_id=?)) ORDER BY m.id DESC LIMIT 50`, req.school_id, req.user.id, req.user.id));
}));
app.get('/api/notifications', auth, ecoleRequise, wrap((req, res) => res.json(req.t.all('SELECT * FROM notifications WHERE school_id=? AND user_id=? ORDER BY id DESC LIMIT 50', req.school_id, req.user.id))));
app.post('/api/notifications/lues', auth, ecoleRequise, wrap((req, res) => { req.t.run('UPDATE notifications SET lu=1 WHERE school_id=? AND user_id=?', req.school_id, req.user.id); res.json({ ok: true }); }));

// ------------------------------------------------------------------ tableau de bord, audit, RGPD, année
app.get('/api/dashboard', auth, ecoleRequise, wrap((req, res) => {
  const an = req.school.annee_courante; const sid = req.school_id;
  const c = (sql, ...a) => req.t.get(sql, sid, ...a).n;
  if (['admin', 'comptable'].includes(req.role)) {
    const dus = req.t.all('SELECT id FROM eleves WHERE school_id=? AND deleted_at IS NULL', sid).map(e => U.soldeEleve(sid, e.id));
    return res.json({ annee: an, ecole: req.school.name,
      eleves: c('SELECT COUNT(*) n FROM eleves WHERE school_id=? AND deleted_at IS NULL AND annee_scolaire=?', an),
      classes: c('SELECT COUNT(*) n FROM classes WHERE school_id=? AND deleted_at IS NULL AND annee_scolaire=?', an),
      enseignants: c('SELECT COUNT(*) n FROM enseignants WHERE school_id=? AND deleted_at IS NULL'),
      pre_inscriptions: c("SELECT COUNT(*) n FROM pre_inscriptions WHERE school_id=? AND statut='en_attente' AND deleted_at IS NULL"),
      encaisse: req.t.get('SELECT COALESCE(SUM(montant),0) s FROM paiements WHERE school_id=? AND deleted_at IS NULL AND annee_scolaire=?', sid, an).s,
      impayes: Math.round(dus.filter(x => x.solde > 0).reduce((s, x) => s + x.solde, 0) * 1000) / 1000, nb_impayes: dus.filter(x => x.solde > 0.0005).length });
  }
  if (req.role === 'enseignant') { const ens = enseignantDe(req); return res.json({ annee: an, ecole: req.school.name, classes: ens ? c('SELECT COUNT(DISTINCT classe_id) n FROM affectations WHERE school_id=? AND enseignant_id=? AND deleted_at IS NULL', ens.id) : 0, devoirs: ens ? c('SELECT COUNT(*) n FROM devoirs WHERE school_id=? AND enseignant_id=? AND deleted_at IS NULL', ens.id) : 0 }); }
  res.json({ annee: an, ecole: req.school.name, enfants: enfantsDe(req).length });
}));
app.get('/api/audit', auth, ecoleRequise, roles('admin'), wrap((req, res) => {
  const q = []; const a = [req.school_id]; if (req.query.entite) { q.push('entite=?'); a.push(req.query.entite); }
  if (req.query.entite_id) { q.push('entite_id=?'); a.push(req.query.entite_id); }
  res.json(req.t.all(`SELECT * FROM audit_log WHERE school_id=? ${q.length ? 'AND ' + q.join(' AND ') : ''} ORDER BY id DESC LIMIT 300`, ...a));
}));
app.get('/api/journal-envois', auth, ecoleRequise, roles('admin', 'comptable'), wrap((req, res) => res.json(req.t.all('SELECT j.*, u.email AS dest_email FROM journal_envois j LEFT JOIN users u ON u.id=j.destinataire_id AND u.school_id=j.school_id WHERE j.school_id=? ORDER BY j.id DESC LIMIT 200', req.school_id))));
app.get('/api/acces-historique', auth, ecoleRequise, roles('admin'), wrap((req, res) => res.json(req.t.all("SELECT a.*, u.email FROM acces_historique a JOIN users u ON u.id=a.user_id AND (u.school_id=a.school_id OR u.role='super_admin') WHERE a.school_id=? ORDER BY a.id DESC LIMIT 200", req.school_id))));
app.get('/api/annees', auth, ecoleRequise, wrap((req, res) => res.json({ courante: req.school.annee_courante })));
app.post('/api/annees/nouvelle', auth, ecoleRequise, roles('admin'), wrap((req, res) => {
  const a = req.body.annee; if (!/^\d{4}-\d{4}$/.test(a || '') || +a.slice(5) !== +a.slice(0, 4) + 1) return bad(res, 'Format attendu : 2027-2028');
  const ancienne = req.school.annee_courante; if (a === ancienne) return bad(res, 'Cette année est déjà l\'année courante');
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE schools SET annee_courante=? WHERE id=?').run(a, req.school_id);
    for (const c of req.t.all('SELECT * FROM classes WHERE school_id=? AND annee_scolaire=? AND deleted_at IS NULL', req.school_id, ancienne))
      req.t.run('INSERT INTO classes (school_id,niveau,section,capacite_max,enseignant_titulaire_id,annee_scolaire) VALUES (?,?,?,?,?,?)', req.school_id, c.niveau, c.section, c.capacite_max, c.enseignant_titulaire_id, a);
    for (const g of req.t.all('SELECT * FROM grille_tarifaire WHERE school_id=? AND annee_scolaire=? AND deleted_at IS NULL', req.school_id, ancienne))
      req.t.run('INSERT INTO grille_tarifaire (school_id,libelle,type,montant,niveau,echeance,annee_scolaire) VALUES (?,?,?,?,?,?,?)', req.school_id, g.libelle, g.type, g.montant, g.niveau, null, a);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  U.audit(auditCtx(req), 'nouvelle_annee', 'schools', req.school_id, { annee: ancienne }, { annee: a });
  res.json({ ok: true, annee: a, note: 'Les données de l\'année précédente sont conservées (historique).' });
}));
app.get('/api/parametres', auth, ecoleRequise, roles('admin'), wrap((req, res) => {
  const e = req.school;
  res.json({ nom_ecole: e.name, slug: e.slug, url_publique: e.url_publique || '', adresse_ecole: e.adresse || '', telephone_ecole: e.telephone || '', plan: e.plan, status: e.status, abonnement_fin: e.subscription_end || '' });
}));
app.put('/api/parametres', auth, ecoleRequise, roles('admin'), wrap((req, res) => {
  const map = { nom_ecole: 'name', url_publique: 'url_publique', adresse_ecole: 'adresse', telephone_ecole: 'telephone' };
  const d = {}; for (const k of Object.keys(map)) if (req.body[k] !== undefined) d[map[k]] = String(req.body[k]);
  if (!Object.keys(d).length) return bad(res, 'Aucune modification');
  db.prepare(`UPDATE schools SET ${Object.keys(d).map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(d), req.school_id);
  U.audit(auditCtx(req), 'modification', 'schools', req.school_id, null, d); res.json({ ok: true });
}));
app.get('/api/rgpd/export', auth, ecoleRequise, wrap((req, res) => {
  const data = { utilisateur: pub(req.user), ecole: ecolePub(req.school), enfants: enfantsDe(req),
    messages_envoyes: req.t.all("SELECT objet,corps,sent_at FROM messages WHERE school_id=? AND expediteur_id=? AND statut='envoye'", req.school_id, req.user.id),
    notifications: req.t.all('SELECT titre,corps,created_at FROM notifications WHERE school_id=? AND user_id=?', req.school_id, req.user.id) };
  res.setHeader('Content-Disposition', 'attachment; filename="mes-donnees.json"'); res.json(data);
}));
app.post('/api/rgpd/effacement/:id', auth, ecoleRequise, roles('admin'), wrap((req, res) => {
  const u = req.t.get('SELECT * FROM users WHERE school_id=? AND id=? AND deleted_at IS NULL', req.school_id, req.params.id); if (!u) return bad(res, 'Introuvable', 404);
  if (u.id === req.user.id) return bad(res, 'Impossible sur votre propre compte');
  req.t.run("UPDATE users SET nom='Anonyme', prenom='Utilisateur', email=?, telephone=NULL, actif=0, deleted_at=datetime('now') WHERE school_id=? AND id=?", `efface-${u.id}-${req.school_id}@anonyme.invalid`, req.school_id, u.id);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
  req.t.run('UPDATE eleves SET tuteur_nom=NULL, tuteur_telephone=NULL WHERE school_id=? AND parent_user_id=?', req.school_id, u.id);
  U.audit(auditCtx(req), 'effacement_rgpd', 'users', u.id, { email: u.email }, null); res.json({ ok: true });
}));

// ------------------------------------------------------------------ statique + erreurs
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h', setHeaders: (r, p) => { if (p.endsWith('sw.js') || p.endsWith('index.html')) r.setHeader('Cache-Control', 'no-cache'); } }));
app.use('/api', (req, res) => bad(res, 'Route inconnue', 404));
app.use((req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') return bad(res, 'Fichier trop volumineux', 413);
  if (err instanceof SyntaxError && err.status === 400) return bad(res, 'JSON invalide');
  if (err.name === 'ErreurIsolation') { console.error('ISOLATION', err.message); return bad(res, 'Requête refusée par l\'isolation des écoles', 500); }
  if (err.status === 402) return bad(res, err.message, 402);
  console.error(err); res.status(500).json({ error: 'Erreur interne du serveur' });
});

module.exports = app;
