'use strict';
const crypto = require('crypto');
const db = require('./db');

// ------------------------------------------------------------------ mots de passe
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [alg, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const test = crypto.scryptSync(pw, salt, 64);
  const ref = Buffer.from(hash, 'hex');
  return ref.length === test.length && crypto.timingSafeEqual(ref, test);
}

// ------------------------------------------------------------------ école
function ecole(schoolId) {
  return db.prepare('SELECT * FROM schools WHERE id=? AND deleted_at IS NULL').get(schoolId) || null;
}
function anneeCourante(schoolId) {
  const e = ecole(schoolId);
  if (e) return e.annee_courante;
  const d = new Date(); const y = d.getMonth() >= 8 ? d.getFullYear() : d.getFullYear() - 1;
  return `${y}-${y + 1}`;
}
/** Une école peut-elle se connecter ? (essai, actif, suspendu, abonnement échu) */
function etatAbonnement(e) {
  if (!e) return { ok: false, motif: 'École inconnue' };
  if (e.status === 'suspended') return { ok: false, motif: 'École suspendue : contactez l\'éditeur.' };
  if (e.status === 'archived') return { ok: false, motif: 'École archivée.' };
  if (e.subscription_end && e.subscription_end < new Date().toISOString().slice(0, 10) && e.status !== 'trial')
    return { ok: false, motif: 'Abonnement échu le ' + e.subscription_end + '.' };
  return { ok: true };
}

// ------------------------------------------------------------------ journal d'audit
function audit(ctx, action, entite, entiteId, avant, apres) {
  const schoolId = ctx && ctx.school_id !== undefined ? ctx.school_id : null;
  db.prepare(`INSERT INTO audit_log (school_id,user_id,user_email,action,entite,entite_id,anciennes_valeurs,nouvelles_valeurs)
    VALUES (?,?,?,?,?,?,?,?)`).run(schoolId, ctx ? ctx.id : null, ctx ? ctx.email : 'systeme', action, entite, entiteId || null,
    avant ? JSON.stringify(avant) : null, apres ? JSON.stringify(apres) : null);
}

// ------------------------------------------------------------------ notifications (toujours dans l'école de l'utilisateur)
function notify(schoolId, userId, titre, corps, lien, important) {
  const u = db.prepare('SELECT id, email, school_id FROM users WHERE id=?').get(userId);
  if (!u || (schoolId && u.school_id !== schoolId)) return;   // jamais de notification hors école
  db.prepare('INSERT INTO notifications (school_id,user_id,titre,corps,lien,canal) VALUES (?,?,?,?,?,?)')
    .run(u.school_id, userId, titre, corps || '', lien || '', 'push');
  db.prepare('INSERT INTO journal_envois (school_id,type,destinataire_id,destinataire_email,canal,statut,detail) VALUES (?,?,?,?,?,?,?)')
    .run(u.school_id, 'notification', userId, u.email, 'push', 'envoye', titre);
  if (important) {
    const statut = process.env.SENDGRID_API_KEY ? 'file_attente' : 'simule';
    db.prepare('INSERT INTO journal_envois (school_id,type,destinataire_id,destinataire_email,canal,statut,detail) VALUES (?,?,?,?,?,?,?)')
      .run(u.school_id, 'notification', userId, u.email, 'email', statut, titre);
  }
}

// ------------------------------------------------------------------ message système
function sendSystemMessage({ schoolId, expediteurId, destinataires, objet, corps, eleveId, important, pieces, type, audience }) {
  const an = anneeCourante(schoolId);
  const dests = [...new Set(destinataires)].filter(id => {
    const u = db.prepare('SELECT school_id FROM users WHERE id=?').get(id);
    return u && u.school_id === schoolId;              // garde-fou : destinataires de la même école
  });
  db.exec('BEGIN');
  let id;
  try {
    id = db.prepare(`INSERT INTO messages (school_id,expediteur_id,objet,corps,pieces_jointes,eleve_id,statut,important,type,audience,annee_scolaire)
      VALUES (?,?,?,?,?,?,'brouillon',?,?,?,?)`).run(schoolId, expediteurId, objet, corps, JSON.stringify(pieces || []), eleveId || null, important ? 1 : 0, type || 'systeme', audience || null, an).lastInsertRowid;
    const ins = db.prepare('INSERT OR IGNORE INTO message_destinataires (school_id,message_id,user_id) VALUES (?,?,?)');
    for (const d of dests) ins.run(schoolId, id, d);
    db.prepare("UPDATE messages SET thread_id=?, statut='envoye', sent_at=datetime('now') WHERE id=? AND school_id=?").run(id, id, schoolId);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  for (const d of dests) notify(schoolId, d, objet, corps.slice(0, 140), '#/messages', important);
  return id;
}

// ------------------------------------------------------------------ finances
const fmtMontant = n => (Math.round(n * 1000) / 1000).toFixed(3) + ' TND';

/** Solde d'un élève, calculé strictement dans son école. */
function soldeEleve(schoolId, eleveId) {
  const e = db.prepare(`SELECT e.*, c.niveau FROM eleves e LEFT JOIN classes c ON c.id=e.classe_id AND c.school_id=e.school_id
    WHERE e.id=? AND e.school_id=? AND e.deleted_at IS NULL`).get(eleveId, schoolId);
  if (!e) return null;
  const du = db.prepare(`SELECT COALESCE(SUM(montant),0) s FROM grille_tarifaire
    WHERE school_id=? AND deleted_at IS NULL AND annee_scolaire=? AND (niveau='Tous' OR niveau=?)`)
    .get(schoolId, e.annee_scolaire, e.niveau || '').s;
  const paye = db.prepare('SELECT COALESCE(SUM(montant),0) s FROM paiements WHERE school_id=? AND deleted_at IS NULL AND eleve_id=? AND annee_scolaire=?')
    .get(schoolId, eleveId, e.annee_scolaire).s;
  return { du, paye, solde: Math.round((du - paye) * 1000) / 1000 };
}

/** Numéro de reçu séquentiel PAR école (et non dans toute la base). */
function numeroRecu(schoolId, annee) {
  const n = db.prepare('SELECT COUNT(*) c FROM paiements WHERE school_id=?').get(schoolId).c + 1;
  return `R${String(schoolId).padStart(2, '0')}-${annee.slice(0, 4)}-${String(n).padStart(5, '0')}`;
}

module.exports = { hashPassword, verifyPassword, ecole, anneeCourante, etatAbonnement, audit, notify, sendSystemMessage, fmtMontant, soldeEleve, numeroRecu };
