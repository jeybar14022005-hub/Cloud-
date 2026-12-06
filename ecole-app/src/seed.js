'use strict';
/**
 * Jeu de démonstration. Par défaut (mode multi-écoles / SaaS) :
 * super-administrateur + 3 écoles (A active, B active pour les tests d'isolation, C suspendue).
 * MODE=mono permet de limiter l'initialisation à un seul établissement.
 */
const MONO = process.env.MODE === 'mono';
const db = require('./db');
const U = require('./util');

const PW = 'Ecole2026!';
const AN = '2026-2027';

function plan(code, libelle, prix, maxEleves, maxUsers, f) {
  db.prepare('INSERT OR REPLACE INTO plans (code,libelle,prix_mensuel,max_eleves,max_utilisateurs,fonctionnalites) VALUES (?,?,?,?,?,?)')
    .run(code, libelle, prix, maxEleves, maxUsers, JSON.stringify(f));
}
function ecole(slug, name, status, planCode, fin, admin) {
  const id = db.prepare(`INSERT INTO schools (slug,name,status,plan,subscription_end,annee_courante,adresse,telephone,url_publique,contact_email)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(slug, name, status, planCode, fin, AN, 'Sousse, Tunisie', '+216 73 000 000', `https://${slug}.ecole.tn`, admin.email).lastInsertRowid;
  const classes = ['CP', 'CE1', 'CE2', 'CM1', 'CM2'].map(n =>
    db.prepare('INSERT INTO classes (school_id,niveau,section,capacite_max,annee_scolaire) VALUES (?,?,?,?,?)').run(id, n, 'A', 25, AN).lastInsertRowid);
  const mats = ['Français', 'Mathématiques', 'Arabe', 'Éveil scientifique'].map((nom, i) =>
    db.prepare('INSERT INTO matieres (school_id,nom,coefficient,niveau,annee_scolaire) VALUES (?,?,?,?,?)').run(id, nom, i < 3 ? 2 : 1, 'Tous', AN).lastInsertRowid);
  const salles = ['Salle 1', 'Salle 2', 'Salle 3'].map(n => db.prepare('INSERT INTO salles (school_id,nom,capacite,annee_scolaire) VALUES (?,?,?,?)').run(id, n, 25, AN).lastInsertRowid);
  [['Frais d\'inscription', 'inscription', 100], ['Scolarité - Tranche 1', 'scolarite', 300], ['Scolarité - Tranche 2', 'scolarite', 300], ['Scolarité - Tranche 3', 'scolarite', 300]]
    .forEach(([l, t, m]) => db.prepare('INSERT INTO grille_tarifaire (school_id,libelle,type,montant,niveau,annee_scolaire) VALUES (?,?,?,?,?,?)').run(id, l, t, m, 'Tous', AN));
  const pwd = U.hashPassword(admin.password || PW);
  const adminId = db.prepare("INSERT INTO users (school_id,email,password_hash,nom,prenom,role,consentement_rgpd,consentement_date) VALUES (?,?,?,?,?,'admin',1,datetime('now'))")
    .run(id, admin.email, pwd, admin.nom, admin.prenom).lastInsertRowid;
  return { id, classes, mats, salles, adminId, slug };
}

function utilisateur(schoolId, email, nom, prenom, role, tel) {
  return db.prepare("INSERT INTO users (school_id,email,password_hash,nom,prenom,role,telephone,consentement_rgpd,consentement_date) VALUES (?,?,?,?,?,?,?,1,datetime('now'))")
    .run(schoolId, email, U.hashPassword(PW), nom, prenom, role, tel || null).lastInsertRowid;
}
function enseignant(schoolId, uid, nom, prenom, spec, email) {
  return db.prepare('INSERT INTO enseignants (school_id,user_id,nom,prenom,email,specialite,annee_scolaire) VALUES (?,?,?,?,?,?,?)').run(schoolId, uid, nom, prenom, email, spec, AN).lastInsertRowid;
}
function eleve(schoolId, { uid, parent, nom, prenom, matricule, classe, naissance }) {
  return db.prepare(`INSERT INTO eleves (school_id,user_id,matricule,nom,prenom,date_naissance,sexe,adresse,parent_user_id,tuteur_nom,tuteur_telephone,classe_id,annee_entree,annee_scolaire)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(schoolId, uid || null, matricule, nom, prenom, naissance || '2018-04-12', 'M', 'Sousse', parent || null, nom + ' (parent)', '+216 90 000 000', classe || null, AN, AN).lastInsertRowid;
}
function paiement(schoolId, eleveId, montant, mode, date, by) {
  const num = U.numeroRecu(schoolId, AN);
  const id = db.prepare('INSERT INTO paiements (school_id,eleve_id,montant,date,mode,libelle,numero_recu,annee_scolaire,created_by) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(schoolId, eleveId, montant, date, mode, 'Frais de scolarité', num, AN, by).lastInsertRowid;
  db.prepare('UPDATE paiements SET solde_apres=? WHERE school_id=? AND id=?').run(U.soldeEleve(schoolId, eleveId).solde, schoolId, id);
  return id;
}

function run() {
  plan('basic', 'Essentiel', 49, 150, 15, ['Gestion des élèves', 'Notes et bulletins', 'Paiements', 'Messagerie']);
  plan('standard', 'Standard', 99, 500, 60, ['Tout Essentiel', 'Devoirs en ligne', 'Emploi du temps', 'SMS/e-mails']);
  plan('premium', 'Premium', 179, 2000, 250, ['Tout Standard', 'Support prioritaire', 'Exports avancés', 'Sauvegardes quotidiennes']);

  // ---------- super-administrateur : uniquement en mode SaaS (hors périmètre mono-école)
  if (!MONO) db.prepare("INSERT INTO users (school_id,email,password_hash,nom,prenom,role,consentement_rgpd) VALUES (NULL,?,?,?,?,'super_admin',1)")
    .run('super@ecole.tn', U.hashPassword('Super2026!'), 'Éditeur', 'Admin');

  // ---------- École A
  const A = ecole('ecole-aboukacem', 'École Primaire Aboul Kacem Chebbi', 'active', 'standard', '2027-06-30',
    { email: 'admin@ecole.tn', nom: 'Ben Salah', prenom: 'Karim' });
  const comptaA = utilisateur(A.id, 'compta@ecole.tn', 'Jlassi', 'Salma', 'comptable');
  const ensA = [['Trabelsi', 'Amel', 'Français', 'prof.amel@ecole.tn'], ['Mansour', 'Hichem', 'Mathématiques', 'prof.hichem@ecole.tn'], ['Gharbi', 'Rim', 'Arabe', 'prof.rim@ecole.tn'], ['Dridi', 'Walid', 'Sciences', 'prof.walid@ecole.tn']]
    .map(([n, p, s, e]) => enseignant(A.id, utilisateur(A.id, e, n, p, 'enseignant'), n, p, s, e));
  const aff = db.prepare('INSERT INTO affectations (school_id,enseignant_id,matiere_id,classe_id,annee_scolaire) VALUES (?,?,?,?,?)');
  ensA.forEach((e, i) => A.classes.forEach(c => aff.run(A.id, e, A.mats[i], c, AN)));
  const elevesA = [];
  [['Ben Ali', 'Sami'], ['Hamdi', 'Nour'], ['Chaabane', 'Yassine'], ['Mejri', 'Lina'], ['Zouari', 'Adam'], ['Khelifi', 'Ines'],
   ['Bouazizi', 'Omar'], ['Sassi', 'Maram'], ['Jebali', 'Rayan'], ['Ayari', 'Sarra'], ['Karray', 'Mehdi'], ['Tlili', 'Eya']]
    .forEach(([nom, prenom], i) => {
      const pid = utilisateur(A.id, `parent${i + 1}@mail.tn`, nom, i % 2 ? 'Fatma' : 'Mohamed', 'parent', `+216 9${i} 000 00${i}`);
      const uid = utilisateur(A.id, `eleve${i + 1}@ecole.tn`, nom, prenom, 'eleve');
      elevesA.push(eleve(A.id, { uid, parent: pid, nom, prenom, matricule: `E2026${String(i + 1).padStart(3, '0')}`, classe: A.classes[i % 5] }));
    });
  // emploi du temps
  const cr = db.prepare('INSERT INTO creneaux (school_id,classe_id,matiere_id,enseignant_id,salle_id,jour,heure_debut,heure_fin,annee_scolaire) VALUES (?,?,?,?,?,?,?,?,?)');
  [1, 2, 3, 4, 5].forEach(jour => [['08:00', '09:00'], ['09:15', '10:15'], ['10:30', '11:30']].forEach(([h1, h2], hi) =>
    A.classes.forEach((c, ci) => { const mi = (jour + hi + ci) % 4; cr.run(A.id, c, A.mats[mi], ensA[mi], A.salles[ci % 3], jour, h1, h2, AN); })));
  // évaluations + notes
  const ev = db.prepare('INSERT INTO evaluations (school_id,titre,type,trimestre,classe_id,matiere_id,date,bareme,annee_scolaire) VALUES (?,?,?,?,?,?,?,?,?)');
  const nt = db.prepare('INSERT INTO notes (school_id,evaluation_id,eleve_id,valeur,annee_scolaire) VALUES (?,?,?,?,?)');
  let seed = 7; const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  A.classes.forEach((c, ci) => A.mats.forEach((m, mi) => [1, 2].forEach(t => {
    const e = ev.run(A.id, `${t === 1 ? 'Contrôle' : 'Examen'} T${t}`, t === 1 ? 'controle' : 'examen', t, c, m, `2026-1${t}-10`, 20, AN).lastInsertRowid;
    elevesA.forEach((el, ei) => { if (ei % 5 === ci) nt.run(A.id, e, el, Math.round((8 + rnd() * 11.5) * 4) / 4, AN); });
  })));
  db.prepare('INSERT INTO absences (school_id,eleve_id,date,motif,justifiee,annee_scolaire) VALUES (?,?,?,?,?,?)').run(A.id, elevesA[0], '2026-11-05', 'Maladie', 0, AN);
  db.prepare('INSERT INTO absences (school_id,eleve_id,date,motif,justifiee,justification,annee_scolaire) VALUES (?,?,?,?,?,?,?)').run(A.id, elevesA[1], '2026-11-12', 'Rendez-vous médical', 1, 'Certificat fourni', AN);
  paiement(A.id, elevesA[0], 1000, 'virement', '2026-09-10', comptaA);
  paiement(A.id, elevesA[1], 400, 'especes', '2026-09-12', comptaA);
  paiement(A.id, elevesA[2], 700, 'mobile_money', '2026-10-01', comptaA);
  paiement(A.id, elevesA[3], 100, 'especes', '2026-09-14', comptaA);
  const devA = db.prepare('INSERT INTO devoirs (school_id,titre,description,matiere_id,classe_id,enseignant_id,date_remise,bareme,annee_scolaire) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(A.id, 'Rédaction : mon animal préféré', 'Rédige 10 lignes.', A.mats[0], A.classes[0], ensA[0], '2026-12-05', 20, AN).lastInsertRowid;
  db.prepare('INSERT INTO devoirs (school_id,titre,description,matiere_id,classe_id,enseignant_id,date_remise,bareme,annee_scolaire) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(A.id, 'Exercices de multiplication', 'Fiche page 42.', A.mats[1], A.classes[1], ensA[1], '2026-11-30', 20, AN);
  const tousA = db.prepare('SELECT id FROM users WHERE school_id=? AND id<>?').all(A.id, A.adminId).map(r => r.id);
  U.sendSystemMessage({ schoolId: A.id, expediteurId: A.adminId, destinataires: tousA, objet: 'Bienvenue sur la plateforme de l\'école', corps: 'La rentrée 2026-2027 est lancée. Retrouvez ici notes, devoirs, emploi du temps et paiements.', important: true, type: 'annonce', audience: 'tous' });
  db.prepare(`INSERT INTO pre_inscriptions (school_id,eleve_nom,eleve_prenom,date_naissance,niveau_souhaite,parent_nom,parent_email,parent_telephone,consentement,annee_scolaire)
    VALUES (?,?,?,?,?,?,?,?,1,?)`).run(A.id, 'Gharsallah', 'Youssef', '2020-03-14', 'CP', 'Hatem Gharsallah', 'hatem.g@mail.tn', '+216 22 333 444', AN);

  // ---------- École B (deuxième école réelle : sert aux tests d'isolation)
  let B, C, elevesB = [];
  if (!MONO) {
  B = ecole('ecole-el-manar', 'École El Manar', 'active', 'basic', '2027-03-31',
    { email: 'admin@el-manar.tn', nom: 'Ferchichi', prenom: 'Nadia' });
  const ensB = enseignant(B.id, utilisateur(B.id, 'prof.sami@el-manar.tn', 'Oueslati', 'Sami', 'enseignant'), 'Oueslati', 'Sami', 'Français', 'prof.sami@el-manar.tn');
  B.classes.forEach(c => aff.run(B.id, ensB, B.mats[0], c, AN));
  elevesB = [];
  for (let i = 1; i <= 5; i++) {
    const pid = utilisateur(B.id, `parent${i}@el-manar.tn`, 'Manar', 'Parent' + i, 'parent');
    elevesB.push(eleve(B.id, { parent: pid, nom: 'B-Élève' + i, prenom: 'B-' + i, matricule: 'B2026' + String(i).padStart(3, '0'), classe: B.classes[i % 5] }));
  }
  const evB = ev.run(B.id, 'Contrôle T1 El Manar', 'controle', 1, B.classes[1], B.mats[0], '2026-11-10', 20, AN).lastInsertRowid;
  nt.run(B.id, evB, elevesB[0], 15.5, AN);
  paiement(B.id, elevesB[0], 250, 'especes', '2026-10-05', B.adminId);
  U.sendSystemMessage({ schoolId: B.id, expediteurId: B.adminId, destinataires: db.prepare('SELECT id FROM users WHERE school_id=? AND id<>?').all(B.id, B.adminId).map(r => r.id), objet: 'Annonce El Manar', corps: 'Réunion des parents samedi à 9h.', important: true, type: 'annonce', audience: 'tous' });

  // ---------- École C : essai, puis suspendue (démonstration de la gestion d'abonnement)
  C = ecole('ecole-ibn-sina', 'École Ibn Sina', 'suspended', 'basic', '2026-12-31',
    { email: 'admin@ibnsina.tn', nom: 'Kacem', prenom: 'Slim' });

  }
  if (MONO) {
    console.log(`Démo créée (mono-école) : 1 établissement, ${elevesA.length} élèves.`);
    return { A };
  }
  console.log(`Démo créée : 3 écoles (A=${A.id} Aboul Kacem, B=${B.id} El Manar, C=${C.id} Ibn Sina suspendue), ${elevesA.length + elevesB.length} élèves.`);
  return { A, B, C };
}
module.exports = { run, AN, PW };
if (require.main === module) {
  const noSeed = ['1', 'true', 'yes'].includes(String(process.env.NO_SEED || '').toLowerCase());
  try {
    if (noSeed) console.log('Initialisation ignorée (NO_SEED).');
    else if (db.prepare('SELECT COUNT(*) n FROM schools').get().n) console.log('Base déjà initialisée.');
    else run();
  } finally {
    db.close();
  }
}
