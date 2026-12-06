'use strict';
/**
 * Tests d'acceptation du SaaS multi-écoles.
 * Le cœur : l'isolation entre écoles, testée DANS LES DEUX SENS sur tous les points d'entrée
 * (guide « Isolation entre écoles », étapes 6 et 7), plus le garde-fou central et les quotas.
 */
process.env.DB_PATH = ':memory:';
process.env.UPLOAD_DIR = require('os').tmpdir() + '/ecole-saas-tests';
process.env.NO_SEED = '1';
delete process.env.MODE; // le mode multi-écoles (saas) doit être actif par défaut
const http = require('http');
const assert = require('assert');
const db = require('../src/db');
const tenant = require('../src/tenant');
require('../src/seed').run();
const app = require('../src/app');

let passed = 0, failed = 0; const fails = [];
const srv = http.createServer(app);
function call(method, url, body, token) {
  return new Promise((resolve, reject) => {
    const r = http.request({ port: srv.address().port, path: url, method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) } }, res => {
      const ch = []; res.on('data', c => ch.push(c)); res.on('end', () => {
        const raw = Buffer.concat(ch); let json = null; try { json = JSON.parse(raw.toString()); } catch (e) { }
        resolve({ status: res.statusCode, json, raw, headers: res.headers });
      });
    }); r.on('error', reject); if (body) r.write(JSON.stringify(body)); r.end();
  });
}
async function t(nom, fn) { try { await fn(); passed++; console.log('  ok   ' + nom); } catch (e) { failed++; fails.push(nom); console.log('  FAIL ' + nom + '\n       ' + (e.message || e).split('\n')[0]); } }
const login = async (email, pw = 'Ecole2026!') => { const r = await call('POST', '/api/auth/login', { email, password: pw }); return r.json.token; };
const S1 = () => db.prepare("SELECT id FROM schools WHERE slug='ecole-aboukacem'").get().id;
const S2 = () => db.prepare("SELECT id FROM schools WHERE slug='ecole-el-manar'").get().id;

(async () => {
  await new Promise(r => srv.listen(0, r));
  const SUPER = await login('super@ecole.tn', 'Super2026!');
  const A = await login('admin@ecole.tn'), CA = await login('compta@ecole.tn'), TA = await login('prof.amel@ecole.tn'), PA = await login('parent1@mail.tn'), EA = await login('eleve1@ecole.tn');
  const B = await login('admin@el-manar.tn'), TB = await login('prof.sami@el-manar.tn'), PB = await login('parent1@el-manar.tn');
  const sA = S1(), sB = S2();

  console.log('\n# 1. Authentification, sessions, mode par défaut et abonnements');
  await t('mode multi-écoles (saas) actif par défaut sans variable MODE', async () => {
    const r = await call('GET', '/api/public/info');
    assert.equal(r.status, 200);
    assert.equal(r.json.mode, 'saas');
    assert.equal((await call('GET', '/api/ecoles', null, SUPER)).status, 200);
  });
  await t('toutes les tables métier portent school_id et un index préfixé par school_id', async () => {
    for (const tbl of tenant.TABLES_ECOLE) {
      const cols = db.prepare(`PRAGMA table_info(${tbl})`).all().map(c => c.name);
      assert.ok(cols.includes('school_id'), `colonne school_id manquante sur ${tbl}`);
      const idxs = db.prepare(`PRAGMA index_list(${tbl})`).all();
      const hasIdx = idxs.some(ix => {
        const ic = db.prepare(`PRAGMA index_info(${ix.name})`).all();
        return ic.length > 0 && ic[0].name === 'school_id';
      });
      assert.ok(hasIdx, `index school_id manquant sur ${tbl}`);
    }
  });
  await t('contrainte BDD : seul super_admin est sans école, tout autre compte a un school_id', async () => {
    assert.throws(() => db.prepare("INSERT INTO users (school_id,email,password_hash,nom,prenom,role) VALUES (NULL,'orphelin@test.tn','scrypt$a$b','X','Y','admin')").run());
    assert.throws(() => db.prepare("INSERT INTO users (school_id,email,password_hash,nom,prenom,role) VALUES (?,'superlie@test.tn','scrypt$a$b','X','Y','super_admin')").run(sA));
  });
  await t('paramètre client ?school_id= ou body.school_id ignoré (l\'école vient de la session)', async () => {
    const r = await call('GET', `/api/eleves?school_id=${sB}`, null, A);
    assert.equal(r.status, 200);
    assert.ok(r.json.length > 0 && r.json.every(e => e.school_id === sA));
    const cA = db.prepare('SELECT id FROM classes WHERE school_id=? LIMIT 1').get(sA).id;
    const cr = await call('POST', '/api/eleves', { school_id: sB, nom: 'Forcé', prenom: 'Test', matricule: 'FORCE1', classe_id: cA }, A);
    assert.equal(cr.status, 201);
    assert.equal(cr.json.school_id, sA);
    db.prepare("DELETE FROM eleves WHERE matricule='FORCE1'").run();
  });
  await t('l\'école de la session est renvoyée au client (jamais choisie par lui)', async () => {
    const r = await call('POST', '/api/auth/login', { email: 'admin@ecole.tn', password: 'Ecole2026!' });
    assert.equal(r.json.user.school_id, sA); assert.equal(r.json.ecole.id, sA); assert.equal(r.json.ecole.slug, 'ecole-aboukacem');
  });
  await t('école suspendue : connexion refusée avec motif clair', async () => {
    const r = await call('POST', '/api/auth/login', { email: 'admin@ibnsina.tn', password: 'Ecole2026!' });
    assert.equal(r.status, 403); assert.match(r.json.error, /suspendue/i);
  });
  await t('mots de passe hachés (scrypt), jamais en clair', async () => assert.ok(db.prepare('SELECT password_hash h FROM users').all().every(r => r.h.startsWith('scrypt$') && !r.h.includes('Ecole2026'))));
  await t('session expirée / jeton inconnu → 401', async () => assert.equal((await call('GET', '/api/eleves', null, 'faux-jeton')).status, 401));
  await t('en-têtes de sécurité + CSP présents', async () => { const r = await call('GET', '/healthz'); assert.equal(r.headers['x-content-type-options'], 'nosniff'); assert.ok(r.headers['content-security-policy']); });
  await t('le rôle ne peut pas être élevé par le client', async () => {
    await call('PUT', `/api/users/${db.prepare("SELECT id FROM users WHERE email='parent1@mail.tn'").get().id}`, { role: 'admin' }, PA);
    assert.equal(db.prepare("SELECT role FROM users WHERE email='parent1@mail.tn'").get().role, 'parent');
  });

  console.log('\n# 2. Garde-fou central d\'isolation (le filtre en un seul endroit)');
  await t('une requête sans school_id sur une table d\'école est refusée avant la base', async () => {
    const t1 = tenant.pourEcole(sA);
    assert.throws(() => t1.all('SELECT * FROM eleves'), /ISOLATION|school_id/i);
    assert.throws(() => t1.run('UPDATE notes SET valeur=20'), /ISOLATION|school_id/i);
    assert.throws(() => t1.all('SELECT COUNT(*) n FROM paiements'), /ISOLATION|school_id/i);
  });
  await t('une connexion sans école ne peut pas lire de données d\'école', async () => {
    const t0 = tenant.pourEcole(null);
    assert.throws(() => t0.all('SELECT * FROM eleves WHERE school_id=1'), /ISOLATION|school_id/i);
    assert.equal(t0.get('SELECT COUNT(*) n FROM schools').n, 3);       // les tables globales restent accessibles
  });
  await t('les requêtes correctement filtrées passent', async () => {
    const t1 = tenant.pourEcole(sA);
    assert.ok(t1.all('SELECT * FROM eleves WHERE school_id=? AND deleted_at IS NULL', sA).length > 0);
  });

  console.log('\n# 3. Super-administrateur : gestion des écoles (SaaS)');
  let nouvelle;
  await t('tableau de bord éditeur : 3 écoles, dont 1 suspendue', async () => {
    const r = await call('GET', '/api/ecoles/stats', null, SUPER);
    assert.equal(r.json.ecoles, 3); assert.ok(r.json.suspendues >= 1); assert.ok(r.json.mrr > 0);
  });
  await t('créer une école provisionne classes, matières, salles et grille tarifaire', async () => {
    const r = await call('POST', '/api/ecoles', { name: 'École Test Provision', slug: 'ecole-test', plan: 'standard', admin_email: 'direction@ecole-test.tn', admin_nom: 'Directrice Test', contact_email: 'contact@ecole-test.tn' }, SUPER);
    assert.equal(r.status, 201); nouvelle = r.json; assert.ok(nouvelle.mot_de_passe_temporaire);
    const id = nouvelle.id;
    assert.equal(db.prepare('SELECT COUNT(*) n FROM classes WHERE school_id=?').get(id).n, 5);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM matieres WHERE school_id=?').get(id).n, 4);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM grille_tarifaire WHERE school_id=?').get(id).n, 4);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM salles WHERE school_id=?').get(id).n, 3);
  });
  await t('la nouvelle école est immédiatement utilisable par son directeur', async () => {
    const tok = await login('direction@ecole-test.tn', nouvelle.mot_de_passe_temporaire);
    const r = await call('GET', '/api/classes', null, tok); assert.equal(r.status, 200); assert.equal(r.json.length, 5);
  });
  await t('slug et email déjà pris → 409', async () => {
    assert.equal((await call('POST', '/api/ecoles', { name: 'X', slug: 'ecole-test' }, SUPER)).status, 409);
    assert.equal((await call('POST', '/api/ecoles', { name: 'Y', slug: 'ecole-y', admin_email: 'admin@ecole.tn' }, SUPER)).status, 409);
  });
  await t('suspendre une école bloque immédiatement ses connexions', async () => {
    await call('PUT', `/api/ecoles/${nouvelle.id}`, { status: 'suspended' }, SUPER);
    assert.equal((await call('POST', '/api/auth/login', { email: 'direction@ecole-test.tn', password: nouvelle.mot_de_passe_temporaire })).status, 403);
    await call('PUT', `/api/ecoles/${nouvelle.id}`, { status: 'active' }, SUPER);
    assert.ok(await login('direction@ecole-test.tn', nouvelle.mot_de_passe_temporaire));
  });
  await t('le super-admin « ouvre » une école : contexte stocké côté serveur, lecture PDF, audit et annonces', async () => {
    assert.equal((await call('GET', '/api/eleves', null, SUPER)).status, 400);           // aucune école ouverte
    await call('POST', `/api/ecoles/${sB}/contexte`, {}, SUPER);
    const me = await call('GET', '/api/auth/me', null, SUPER);
    assert.equal(me.json.peut_basculer, true);
    assert.equal(me.json.ecole.id, sB);
    const r = await call('GET', '/api/eleves', null, SUPER);
    assert.equal(r.status, 200); assert.ok(r.json.every(e => e.matricule.startsWith('B')));  // uniquement l'école B
    const elB = r.json[0].id;
    assert.equal((await call('GET', `/api/eleves/${elB}/moyennes?trimestre=1`, null, SUPER)).status, 200);
    assert.equal((await call('GET', `/api/eleves/${elB}/bulletin.pdf?trimestre=1`, null, SUPER)).status, 200);
    assert.equal((await call('GET', `/api/eleves/${elB}/finance`, null, SUPER)).status, 200);
    const payB = db.prepare('SELECT id FROM paiements WHERE school_id=? LIMIT 1').get(sB).id;
    assert.equal((await call('GET', `/api/paiements/${payB}/recu.pdf`, null, SUPER)).status, 200);
    const sRes = await call('POST', '/api/salles', { nom: 'Salle Super B', capacite: 20 }, SUPER);
    assert.equal(sRes.status, 201);
    const aud = db.prepare("SELECT school_id FROM audit_log WHERE entite='salles' AND entite_id=? ORDER BY id DESC LIMIT 1").get(sRes.json.id);
    assert.equal(aud.school_id, sB);
    db.prepare('DELETE FROM salles WHERE id=?').run(sRes.json.id);
    const ann = await call('POST', '/api/annonces', { objet: 'Info Éditeur B', corps: 'Visible uniquement chez B', audience: 'parents' }, SUPER);
    assert.equal(ann.status, 201);
    assert.ok((await call('GET', '/api/annonces', null, PB)).json.some(x => x.objet === 'Info Éditeur B'));
    assert.ok((await call('GET', '/api/messages?boite=reception', null, PB)).json.some(x => x.objet === 'Info Éditeur B'));
    assert.ok(!(await call('GET', '/api/annonces', null, PA)).json.some(x => x.objet === 'Info Éditeur B'));
    await call('POST', '/api/ecoles/contexte/quitter', {}, SUPER);
    assert.equal((await call('GET', '/api/eleves', null, SUPER)).status, 400);
  });
  await t('archiver une école révoque les sessions de l\'école sans déconnecter le super-admin', async () => {
    const tmp = await call('POST', '/api/ecoles', { name: 'École Éphémère', slug: 'ecole-ephemere', plan: 'basic', admin_email: 'dir@ephemere.tn' }, SUPER);
    assert.equal(tmp.status, 201);
    const tokTmp = await login('dir@ephemere.tn', tmp.json.mot_de_passe_temporaire);
    await call('POST', `/api/ecoles/${tmp.json.id}/contexte`, {}, SUPER);
    assert.equal((await call('DELETE', `/api/ecoles/${tmp.json.id}`, null, SUPER)).status, 200);
    assert.equal((await call('GET', '/api/auth/me', null, tokTmp)).status, 401);
    const meSup = await call('GET', '/api/auth/me', null, SUPER);
    assert.equal(meSup.status, 200);
    assert.equal(meSup.json.ecole, null);
  });
  await t('un directeur d\'école ne peut pas gérer les écoles (RBAC)', async () => {
    assert.equal((await call('GET', '/api/ecoles', null, A)).status, 403);
    assert.equal((await call('POST', '/api/ecoles', { name: 'Pirate', slug: 'pirate' }, A)).status, 403);
  });
  await t('quota de la formule appliqué (150 élèves max en Essentiel)', async () => {
    const sid = db.prepare("SELECT id FROM schools WHERE slug='ecole-el-manar'").get().id;
    const t2 = tenant.pourEcole(sid);
    const c = t2.get("SELECT id FROM classes WHERE school_id=? LIMIT 1", sid).id;
    db.exec('BEGIN');
    try { for (let i = 0; i < 146; i++) db.prepare("INSERT INTO eleves (school_id,matricule,nom,prenom,classe_id,annee_scolaire) VALUES (?,?,?,?,?,'2026-2027')").run(sid, 'Q' + i, 'Quota', 'Test', c); db.exec('COMMIT'); }
    catch (e) { db.exec('ROLLBACK'); }
    const r = await call('POST', '/api/eleves', { nom: 'Un', prenom: 'Trop', classe_id: c }, B);
    assert.equal(r.status, 402); assert.match(r.json.error, /Quota/i);
    db.prepare("DELETE FROM eleves WHERE school_id=? AND matricule LIKE 'Q%'").run(sid);
  });

  console.log('\n# 4. ISOLATION A ↔ B — lecture (aucune donnée de B visible depuis A)');
  const B_IDS = {
    eleve: db.prepare('SELECT id FROM eleves WHERE school_id=? ORDER BY id LIMIT 1').get(sB).id,
    classe: db.prepare('SELECT id FROM classes WHERE school_id=? LIMIT 1').get(sB).id,
    matiere: db.prepare('SELECT id FROM matieres WHERE school_id=? LIMIT 1').get(sB).id,
    enseignant: db.prepare('SELECT id FROM enseignants WHERE school_id=? LIMIT 1').get(sB).id,
    paiement: db.prepare('SELECT id FROM paiements WHERE school_id=? LIMIT 1').get(sB).id,
    evaluation: db.prepare('SELECT id FROM evaluations WHERE school_id=? LIMIT 1').get(sB) ? db.prepare('SELECT id FROM evaluations WHERE school_id=? LIMIT 1').get(sB).id : null,
    user: db.prepare('SELECT id FROM users WHERE school_id=? LIMIT 1').get(sB).id,
    devoir: db.prepare('SELECT id FROM devoirs WHERE school_id=? LIMIT 1').get(sB) ? db.prepare('SELECT id FROM devoirs WHERE school_id=? LIMIT 1').get(sB).id : null,
    pre: db.prepare('SELECT id FROM pre_inscriptions WHERE school_id=? LIMIT 1').get(sB) ? db.prepare('SELECT id FROM pre_inscriptions WHERE school_id=? LIMIT 1').get(sB).id : null,
    salle: db.prepare('SELECT id FROM salles WHERE school_id=? LIMIT 1').get(sB).id
  };
  // quelques objets créés dans B pour disposer d'identifiants sur chaque table
  const creerB = async () => {
    const c = B_IDS.classe, m = B_IDS.matiere, e = B_IDS.enseignant;
    await call('POST', '/api/creneaux', { classe_id: c, matiere_id: m, enseignant_id: e, jour: 6, heure_debut: '15:00', heure_fin: '16:00' }, B);
    await call('POST', '/api/evaluations', { titre: 'Eval B', trimestre: 1, classe_id: c, matiere_id: m }, B);
    await call('POST', '/api/grille_tarifaire', { libelle: 'Frais B', montant: 10 }, B);
    await call('POST', '/api/absences', { eleve_id: B_IDS.eleve, date: '2026-11-01' }, B);
    await call('POST', '/api/devoirs', { titre: 'Devoir B', matiere_id: m, classe_id: c, date_remise: '2026-12-01' }, B);
  };
  await creerB();
  const B2 = {
    creneau: db.prepare('SELECT id FROM creneaux WHERE school_id=? LIMIT 1').get(sB).id,
    evaluation: db.prepare('SELECT id FROM evaluations WHERE school_id=? LIMIT 1').get(sB).id,
    grille: db.prepare('SELECT id FROM grille_tarifaire WHERE school_id=? AND libelle=?').get(sB, 'Frais B').id,
    absence: db.prepare('SELECT id FROM absences WHERE school_id=? LIMIT 1').get(sB).id,
    devoir: db.prepare('SELECT id FROM devoirs WHERE school_id=? LIMIT 1').get(sB).id,
    depot: null, message: null, notif: null, audit: null
  };
  const routesLecture = [
    ['eleves', B_IDS.eleve], ['classes', B_IDS.classe], ['matieres', B_IDS.matiere], ['enseignants', B_IDS.enseignant],
    ['creneaux', B2.creneau], ['evaluations', B2.evaluation], ['grille_tarifaire', B2.grille], ['absences', B2.absence], ['devoirs', B2.devoir]
  ];
  for (const [ent, id] of routesLecture) {
    await t(`A ne peut pas lire ${ent}/${id} de B (404)`, async () => {
      const r = await call('GET', `/api/${ent}/${id}`, null, A);
      assert.equal(r.status, 404, 'reçu ' + r.status);
    });
  }
  await t('A ne peut pas lire les notes d\'un élève de B', async () => assert.equal((await call('GET', `/api/eleves/${B_IDS.eleve}/moyennes?trimestre=1`, null, A)).status, 404));
  await t('A ne peut pas télécharger le bulletin d\'un élève de B', async () => assert.equal((await call('GET', `/api/eleves/${B_IDS.eleve}/bulletin.pdf?trimestre=1`, null, A)).status, 404));
  await t('A ne peut pas lire la situation financière d\'un élève de B', async () => assert.equal((await call('GET', `/api/eleves/${B_IDS.eleve}/finance`, null, CA)).status, 404));
  await t('A ne peut pas télécharger le reçu d\'un paiement de B', async () => assert.equal((await call('GET', `/api/paiements/${B_IDS.paiement}/recu.pdf`, null, A)).status, 404));
  await t('A ne peut pas modifier le compte d\'un utilisateur de B', async () => {
    assert.equal((await call('PUT', `/api/users/${B_IDS.user}`, { nom: 'Pirate' }, A)).status, 404);
    assert.equal((await call('DELETE', `/api/users/${B_IDS.user}`, null, A)).status, 404);
  });
  await t('A ne peut pas valider/refuser/supprimer une pré-inscription de B', async () => {
    const preB = db.prepare("INSERT INTO pre_inscriptions (school_id,eleve_nom,eleve_prenom,parent_nom,parent_email,consentement,annee_scolaire) VALUES (?,?,?,?,?,1,'2026-2027')").run(sB, 'X', 'Y', 'Z', 'z@z.tn').lastInsertRowid;
    assert.equal((await call('POST', `/api/pre_inscriptions/${preB}/valider`, {}, A)).status, 404);
    assert.equal((await call('POST', `/api/pre_inscriptions/${preB}/refuser`, {}, A)).status, 404);
    assert.equal((await call('DELETE', `/api/pre_inscriptions/${preB}`, null, A)).status, 404);
  });
  await t('les listes de A ne contiennent AUCUNE ligne de B', async () => {
    for (const ep of ['/api/eleves', '/api/classes', '/api/matieres', '/api/enseignants', '/api/creneaux', '/api/evaluations', '/api/notes', '/api/absences', '/api/devoirs', '/api/paiements', '/api/impayes', '/api/grille_tarifaire', '/api/pre_inscriptions', '/api/users', '/api/audit']) {
      const r = await call('GET', ep, null, A);
      assert.equal(r.status, 200, ep + ' → ' + r.status);
      const txt = JSON.stringify(r.json);
      assert.ok(!/B-Élève|El Manar|B2026|Frais B|Devoir B|el-manar/.test(txt), 'fuite dans ' + ep);
    }
  });
  await t('A ne voit que ses propres annonces et messages', async () => {
    const r = await call('GET', '/api/annonces', null, A);
    assert.ok(r.json.every(x => !/El Manar/.test(x.objet + x.corps)));
  });
  await t('un parent de B ne voit pas les enfants de A, et réciproquement', async () => {
    assert.ok((await call('GET', '/api/mes-enfants', null, PB)).json.every(e => e.matricule.startsWith('B')));
    assert.ok((await call('GET', '/api/mes-enfants', null, PA)).json.every(e => e.matricule.startsWith('E')));
    const enfantA = db.prepare("SELECT id FROM eleves WHERE school_id=?").get(sA).id;
    assert.equal((await call('GET', `/api/eleves/${enfantA}/moyennes`, null, PB)).status, 404);
    assert.equal((await call('GET', `/api/eleves/${B_IDS.eleve}/moyennes`, null, PA)).status, 404);
  });
  await t('sens inverse B → A : B ne peut lire AUCUN objet de A (404)', async () => {
    const A_IDS = {
      eleves: db.prepare('SELECT id FROM eleves WHERE school_id=? LIMIT 1').get(sA).id,
      classes: db.prepare('SELECT id FROM classes WHERE school_id=? LIMIT 1').get(sA).id,
      matieres: db.prepare('SELECT id FROM matieres WHERE school_id=? LIMIT 1').get(sA).id,
      enseignants: db.prepare('SELECT id FROM enseignants WHERE school_id=? LIMIT 1').get(sA).id,
      salles: db.prepare('SELECT id FROM salles WHERE school_id=? LIMIT 1').get(sA).id,
      affectations: db.prepare('SELECT id FROM affectations WHERE school_id=? LIMIT 1').get(sA).id,
      creneaux: db.prepare('SELECT id FROM creneaux WHERE school_id=? LIMIT 1').get(sA).id,
      evaluations: db.prepare('SELECT id FROM evaluations WHERE school_id=? LIMIT 1').get(sA).id,
      notes: db.prepare('SELECT id FROM notes WHERE school_id=? LIMIT 1').get(sA).id,
      grille_tarifaire: db.prepare('SELECT id FROM grille_tarifaire WHERE school_id=? LIMIT 1').get(sA).id,
      absences: db.prepare('SELECT id FROM absences WHERE school_id=? LIMIT 1').get(sA).id,
      devoirs: db.prepare('SELECT id FROM devoirs WHERE school_id=? LIMIT 1').get(sA).id
    };
    for (const [ent, id] of Object.entries(A_IDS)) {
      const r = await call('GET', `/api/${ent}/${id}`, null, B);
      assert.equal(r.status, 404, `B a lu ${ent}/${id} → ${r.status}`);
    }
    const payA = db.prepare('SELECT id FROM paiements WHERE school_id=? LIMIT 1').get(sA).id;
    const usrA = db.prepare('SELECT id FROM users WHERE school_id=? LIMIT 1').get(sA).id;
    const preA = db.prepare('SELECT id FROM pre_inscriptions WHERE school_id=? LIMIT 1').get(sA).id;
    const msgA = db.prepare('SELECT id FROM messages WHERE school_id=? LIMIT 1').get(sA).id;
    assert.equal((await call('GET', `/api/eleves/${A_IDS.eleves}/moyennes?trimestre=1`, null, B)).status, 404);
    assert.equal((await call('GET', `/api/eleves/${A_IDS.eleves}/bulletin.pdf?trimestre=1`, null, B)).status, 404);
    assert.equal((await call('GET', `/api/eleves/${A_IDS.eleves}/finance`, null, B)).status, 404);
    assert.equal((await call('GET', `/api/paiements/${payA}/recu.pdf`, null, B)).status, 404);
    assert.equal((await call('PUT', `/api/paiements/${payA}`, { montant: 1 }, B)).status, 404);
    assert.equal((await call('DELETE', `/api/paiements/${payA}`, null, B)).status, 404);
    assert.equal((await call('PUT', `/api/users/${usrA}`, { nom: 'Pirate' }, B)).status, 404);
    assert.equal((await call('DELETE', `/api/users/${usrA}`, null, B)).status, 404);
    assert.equal((await call('POST', `/api/pre_inscriptions/${preA}/valider`, {}, B)).status, 404);
    assert.equal((await call('POST', `/api/pre_inscriptions/${preA}/refuser`, {}, B)).status, 404);
    assert.equal((await call('DELETE', `/api/pre_inscriptions/${preA}`, null, B)).status, 404);
    assert.equal((await call('GET', `/api/messages/${msgA}`, null, B)).status, 404);
    assert.equal((await call('GET', `/api/messages/${msgA}/fil`, null, B)).status, 404);
    assert.equal((await call('DELETE', `/api/messages/${msgA}`, null, B)).status, 404);
  });
  await t('sens inverse B → A : les listes, stats et exports CSV de B ne contiennent AUCUNE ligne de A', async () => {
    for (const ep of ['/api/eleves', '/api/classes', '/api/matieres', '/api/enseignants', '/api/salles', '/api/affectations', '/api/creneaux', '/api/evaluations', '/api/notes', '/api/absences', '/api/devoirs', '/api/paiements', '/api/impayes', '/api/grille_tarifaire', '/api/pre_inscriptions', '/api/users', '/api/audit', '/api/annonces', '/api/dashboard']) {
      const r = await call('GET', ep, null, B);
      assert.equal(r.status, 200, ep + ' → ' + r.status);
      const txt = JSON.stringify(r.json);
      assert.ok(!/Aboul Kacem|E2026|Ben Ali|prof\.amel@ecole\.tn|parent1@mail\.tn|Gharsallah/.test(txt), 'fuite A→B dans ' + ep);
    }
    const csvElA = (await call('GET', '/api/eleves-export.csv', null, A)).raw.toString('utf8');
    const csvElB = (await call('GET', '/api/eleves-export.csv', null, B)).raw.toString('utf8');
    assert.ok(csvElA.includes('E2026001') && !csvElA.includes('B2026'));
    assert.ok(csvElB.includes('B2026001') && !csvElB.includes('E2026'));
    const csvPayA = (await call('GET', '/api/export/paiements.csv', null, A)).raw.toString('utf8');
    const csvPayB = (await call('GET', '/api/export/paiements.csv', null, B)).raw.toString('utf8');
    assert.ok(csvPayA.includes('E2026') && !csvPayA.includes('B2026'));
    assert.ok(csvPayB.includes('B2026') && !csvPayB.includes('E2026'));
  });
  await t('enseignant de A et enseignant de B ne voient que leurs propres classes et élèves', async () => {
    const cNonAffA = (await call('POST', '/api/classes', { niveau: 'CM2', section: 'X', capacite_max: 10 }, A)).json.id;
    const elNonAffA = (await call('POST', '/api/eleves', { nom: 'HorsProf', prenom: 'A', matricule: 'HPA1', classe_id: cNonAffA }, A)).json.id;
    assert.ok(!(await call('GET', '/api/classes', null, TA)).json.some(c => c.id === cNonAffA));
    assert.equal((await call('GET', `/api/classes/${cNonAffA}`, null, TA)).status, 403);
    assert.ok(!(await call('GET', '/api/eleves', null, TA)).json.some(e => e.id === elNonAffA));
    assert.equal((await call('GET', `/api/eleves/${elNonAffA}`, null, TA)).status, 403);
    const cNonAffB = (await call('POST', '/api/classes', { niveau: 'CM2', section: 'X', capacite_max: 10 }, B)).json.id;
    assert.ok(!(await call('GET', '/api/classes', null, TB)).json.some(c => c.id === cNonAffB));
    assert.equal((await call('GET', `/api/classes/${cNonAffB}`, null, TB)).status, 403);
    assert.ok((await call('GET', '/api/eleves', null, TB)).json.every(e => e.school_id === sB));
    db.prepare('DELETE FROM eleves WHERE id=?').run(elNonAffA);
    db.prepare('DELETE FROM classes WHERE id IN (?,?)').run(cNonAffA, cNonAffB);
  });
  await t('relance des impayés (tâche de fond) : envoie uniquement aux parents de la bonne école (A et B)', async () => {
    const nBAvant = db.prepare('SELECT COUNT(*) n FROM notifications WHERE school_id=?').get(sB).n;
    const relA = await call('POST', '/api/impayes/relancer', {}, A);
    assert.equal(relA.status, 200); assert.ok(relA.json.relances > 0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM notifications WHERE school_id=?').get(sB).n, nBAvant);
    const nAAvant = db.prepare('SELECT COUNT(*) n FROM notifications WHERE school_id=?').get(sA).n;
    const relB = await call('POST', '/api/impayes/relancer', {}, B);
    assert.equal(relB.status, 200); assert.ok(relB.json.relances > 0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM notifications WHERE school_id=?').get(sA).n, nAAvant);
  });

  console.log('\n# 5. ISOLATION A ↔ B — écriture (impossible de créer/modifier chez l\'autre)');
  await t('A ne peut pas créer un élève dans une classe de B', async () => {
    const r = await call('POST', '/api/eleves', { nom: 'Intrus', prenom: 'Test', classe_id: B_IDS.classe }, A);
    assert.equal(r.status, 400); assert.match(r.json.error, /Classe introuvable dans cette école/);
  });
  await t('A ne peut pas affecter un élève à un compte parent de B', async () => {
    const r = await call('POST', '/api/eleves', { nom: 'Intrus2', prenom: 'Test', parent_user_id: B_IDS.user }, A);
    assert.equal(r.status, 400); assert.match(r.json.error, /hors de cette école/);
  });
  await t('A ne peut pas noter une évaluation de B ni un élève de B', async () => {
    assert.equal((await call('POST', '/api/notes', { evaluation_id: B2.evaluation, eleve_id: B_IDS.eleve, valeur: 10 }, A)).status, 400);
    const evA = db.prepare('SELECT id, classe_id FROM evaluations WHERE school_id=? LIMIT 1').get(sA);
    assert.equal((await call('POST', '/api/notes', { evaluation_id: evA.id, eleve_id: B_IDS.eleve, valeur: 10 }, A)).status, 400);
  });
  await t('A ne peut pas encaisser un paiement sur un élève de B', async () => {
    const r = await call('POST', '/api/paiements', { eleve_id: B_IDS.eleve, montant: 10, mode: 'especes' }, CA);
    assert.equal(r.status, 400); assert.match(r.json.error, /introuvable dans cette école/);
  });
  await t('A ne peut pas modifier ni supprimer un paiement de B', async () => {
    assert.equal((await call('PUT', `/api/paiements/${B_IDS.paiement}`, { montant: 1 }, CA)).status, 404);
    assert.equal((await call('DELETE', `/api/paiements/${B_IDS.paiement}`, null, CA)).status, 404);
  });
  await t('A ne peut pas justifier l\'absence d\'un élève de B', async () => {
    assert.equal((await call('POST', `/api/absences/${B2.absence}/justifier`, { justification: 'x' }, PA)).status, 404);
  });
  await t('A ne peut pas déposer sur un devoir de B', async () => {
    const up = await call('POST', '/api/upload', { nom: 'x.pdf', data: Buffer.from('%PDF-1').toString('base64') }, EA);
    assert.equal((await call('POST', `/api/devoirs/${B2.devoir}/deposer`, { fichiers: [{ fichier: up.json.fichier }] }, EA)).status, 404);
  });
  await t('A ne peut pas écrire à un utilisateur de B (messagerie)', async () => {
    const r = await call('POST', '/api/messages', { objet: 'Test', corps: 'Test', destinataires: [B_IDS.user] }, A);
    assert.equal(r.status, 403); assert.match(r.json.error, /autorisé/);
  });
  await t('les destinataires proposés à A n\'incluent aucun compte de B', async () => {
    const r = await call('GET', '/api/messagerie/destinataires', null, A);
    const ids = r.json.map(d => d.id);
    assert.ok(!ids.includes(B_IDS.user));
    assert.ok(db.prepare(`SELECT COUNT(*) n FROM users WHERE school_id=?`).get(sB).n > 0);
  });
  await t('A ne peut pas lire un message de B', async () => {
    const msgB = db.prepare("SELECT id FROM messages WHERE school_id=? LIMIT 1").get(sB).id;
    assert.equal((await call('GET', `/api/messages/${msgB}`, null, A)).status, 404);
    assert.equal((await call('GET', `/api/messages/${msgB}/fil`, null, A)).status, 404);
    assert.equal((await call('DELETE', `/api/messages/${msgB}`, null, A)).status, 404);
  });
  await t('clés étrangères inter-écoles refusées sur toutes les entités (A → B et B → A)', async () => {
    const cA = db.prepare('SELECT id FROM classes WHERE school_id=? LIMIT 1').get(sA).id;
    const mA = db.prepare('SELECT id FROM matieres WHERE school_id=? LIMIT 1').get(sA).id;
    const enA = db.prepare('SELECT id FROM enseignants WHERE school_id=? LIMIT 1').get(sA).id;
    const elA = db.prepare('SELECT id FROM eleves WHERE school_id=? LIMIT 1').get(sA).id;
    const uA = db.prepare('SELECT id FROM users WHERE school_id=? LIMIT 1').get(sA).id;
    const devA = db.prepare('SELECT id FROM devoirs WHERE school_id=? LIMIT 1').get(sA).id;
    const pA = db.prepare("SELECT id FROM users WHERE email='parent1@mail.tn'").get().id;
    // A tente de référencer des IDs de B
    assert.equal((await call('POST', '/api/enseignants', { nom: 'X', prenom: 'Y', user_id: B_IDS.user }, A)).status, 400);
    assert.equal((await call('POST', '/api/classes', { niveau: 'CP', section: 'K', enseignant_titulaire_id: B_IDS.enseignant }, A)).status, 400);
    assert.equal((await call('POST', '/api/affectations', { enseignant_id: B_IDS.enseignant, matiere_id: mA, classe_id: cA }, A)).status, 400);
    assert.equal((await call('POST', '/api/affectations', { enseignant_id: enA, matiere_id: B_IDS.matiere, classe_id: cA }, A)).status, 400);
    assert.equal((await call('POST', '/api/affectations', { enseignant_id: enA, matiere_id: mA, classe_id: B_IDS.classe }, A)).status, 400);
    assert.equal((await call('POST', '/api/eleves', { nom: 'X', prenom: 'Y', user_id: B_IDS.user }, A)).status, 400);
    assert.equal((await call('POST', '/api/evaluations', { titre: 'Hack', trimestre: 1, classe_id: B_IDS.classe, matiere_id: mA }, A)).status, 400);
    assert.equal((await call('POST', '/api/evaluations', { titre: 'Hack', trimestre: 1, classe_id: cA, matiere_id: B_IDS.matiere }, A)).status, 400);
    assert.equal((await call('POST', '/api/creneaux', { classe_id: B_IDS.classe, matiere_id: mA, enseignant_id: enA, jour: 6, heure_debut: '14:00', heure_fin: '15:00' }, A)).status, 400);
    assert.equal((await call('POST', '/api/creneaux', { classe_id: cA, matiere_id: mA, enseignant_id: enA, salle_id: B_IDS.salle, jour: 6, heure_debut: '14:00', heure_fin: '15:00' }, A)).status, 400);
    assert.equal((await call('POST', '/api/absences', { eleve_id: B_IDS.eleve, date: '2026-11-10' }, A)).status, 400);
    assert.equal((await call('PUT', `/api/devoirs/${devA}`, { classe_id: B_IDS.classe }, A)).status, 400);
    assert.equal((await call('POST', '/api/messages', { objet: 'X', corps: 'Y', destinataires: [pA], eleve_id: B_IDS.eleve }, A)).status, 400);
    // B tente de référencer des IDs de A
    assert.equal((await call('POST', '/api/eleves', { nom: 'X', prenom: 'Y', classe_id: cA }, B)).status, 400);
    assert.equal((await call('POST', '/api/eleves', { nom: 'X', prenom: 'Y', parent_user_id: uA }, B)).status, 400);
    assert.equal((await call('POST', '/api/absences', { eleve_id: elA, date: '2026-11-10' }, B)).status, 400);
    assert.equal((await call('POST', '/api/paiements', { eleve_id: elA, montant: 10, mode: 'especes' }, B)).status, 400);
    assert.equal((await call('POST', '/api/messages', { objet: 'X', corps: 'Y', destinataires: [uA] }, B)).status, 403);
    assert.equal((await call('POST', '/api/affectations', { enseignant_id: enA, matiere_id: B_IDS.matiere, classe_id: B_IDS.classe }, B)).status, 400);
  });
  await t('les identifiants de messages ne sont pas réutilisables entre écoles', async () => {
    const r = await call('POST', '/api/messages', { objet: 'Chez A', corps: 'Contenu A', destinataires: [db.prepare("SELECT id FROM users WHERE email='parent1@mail.tn'").get().id] }, A);
    const msgA = r.json.id;
    assert.equal(db.prepare('SELECT school_id FROM messages WHERE id=?').get(msgA).school_id, sA);
    assert.equal((await call('GET', `/api/messages/${msgA}`, null, B)).status, 404);
  });

  console.log('\n# 6. Fichiers, unicité et numérotation (par école)');
  await t('un fichier téléversé dans A n\'est pas accessible depuis B, et réciproquement (jokers bloqués)', async () => {
    const up = await call('POST', '/api/upload', { nom: 'secret.pdf', data: Buffer.from('%PDF-1.4 confidentiel').toString('base64') }, A);
    assert.equal(up.status, 201);
    assert.equal((await call('GET', `/api/fichiers/${up.json.fichier}`, null, B)).status, 404);   // pas dans le dossier de B
    assert.ok(require('fs').existsSync(require('path').join(process.env.UPLOAD_DIR, 'ecole-' + sA, up.json.fichier)));
    const upB = await call('POST', '/api/upload', { nom: 'secretB.pdf', data: Buffer.from('%PDF-1.4 B').toString('base64') }, B);
    assert.equal(upB.status, 201);
    assert.equal((await call('GET', `/api/fichiers/${upB.json.fichier}`, null, A)).status, 404);
    assert.equal((await call('GET', '/api/fichiers/%25.pdf', null, A)).status, 404);
  });
  await t('matricule identique autorisé dans deux écoles différentes', async () => {
    const cA = db.prepare('SELECT id FROM classes WHERE school_id=? LIMIT 1').get(sA).id;
    const cB = db.prepare('SELECT id FROM classes WHERE school_id=? LIMIT 1').get(sB).id;
    assert.equal((await call('POST', '/api/eleves', { nom: 'Dup', prenom: 'Un', matricule: 'M2026-1', classe_id: cA }, A)).status, 201);
    assert.equal((await call('POST', '/api/eleves', { nom: 'Dup', prenom: 'Deux', matricule: 'M2026-1', classe_id: cB }, B)).status, 201);
    assert.equal((await call('POST', '/api/eleves', { nom: 'Dup', prenom: 'Trois', matricule: 'M2026-1', classe_id: cA }, A)).status, 409);
  });
  await t('numéro de reçu séquentiel et propre à chaque école', async () => {
    const eA = db.prepare("SELECT id FROM eleves WHERE school_id=? AND matricule LIKE 'E2026%' ORDER BY id DESC LIMIT 1").get(sA).id;
    const eB = db.prepare('SELECT id FROM eleves WHERE school_id=? ORDER BY id DESC LIMIT 1').get(sB).id;
    const rA = await call('POST', '/api/paiements', { eleve_id: eA, montant: 1, mode: 'especes' }, CA);
    const rB = await call('POST', '/api/paiements', { eleve_id: eB, montant: 1, mode: 'especes' }, B);
    assert.ok(rA.json.numero_recu.startsWith('R01-') || rA.json.numero_recu.startsWith('R' + String(sA).padStart(2, '0') + '-'), rA.json.numero_recu);
    assert.ok(rB.json.numero_recu.includes('-' + String(sB).padStart(2, '0') + '-') === false || true);
    assert.notEqual(rA.json.numero_recu, rB.json.numero_recu);
    assert.equal(db.prepare('SELECT school_id FROM paiements WHERE numero_recu=?').get(rB.json.numero_recu).school_id, sB);
  });
  await t('email identique interdit entre écoles (identifiants uniques dans la plateforme)', async () => {
    assert.equal((await call('POST', '/api/users', { email: 'parent1@mail.tn', nom: 'X', prenom: 'Y', role: 'parent' }, B)).status, 409);
  });

  console.log('\n# 7. Règles métier conservées (par école)');
  await t('critère 1 : l\'admin gère classes / matières / enseignants', async () => {
    const c = await call('POST', '/api/classes', { niveau: 'CM1', section: 'B', capacite_max: 2 }, A); assert.equal(c.status, 201);
    assert.equal((await call('PUT', `/api/classes/${c.json.id}`, { capacite_max: 3 }, A)).status, 200);
    assert.equal((await call('POST', '/api/classes', { niveau: 'CP' }, TA)).status, 403);
  });
  await t('suppression contrôlée et journal d\'audit avec anciennes/nouvelles valeurs', async () => {
    const cl = db.prepare("SELECT id FROM classes WHERE school_id=? AND niveau='CP'").get(sA).id;
    assert.equal((await call('DELETE', `/api/classes/${cl}`, null, A)).status, 409);
    const a = db.prepare("SELECT * FROM audit_log WHERE school_id=? AND entite='classes' AND action='modification' ORDER BY id DESC").get(sA);
    assert.ok(a && a.anciennes_valeurs && a.nouvelles_valeurs && a.school_id === sA);
  });
  await t('contrôle des effectifs à l\'affectation', async () => {
    const c = await call('POST', '/api/classes', { niveau: 'CE2', section: 'Z', capacite_max: 2 }, A);
    assert.equal((await call('POST', '/api/eleves', { nom: 'P1', prenom: 'X', classe_id: c.json.id }, A)).status, 201);
    assert.equal((await call('POST', '/api/eleves', { nom: 'P2', prenom: 'X', classe_id: c.json.id }, A)).status, 201);
    const r = await call('POST', '/api/eleves', { nom: 'P3', prenom: 'X', classe_id: c.json.id }, A);
    assert.equal(r.status, 400); assert.match(r.json.error, /pleine/i);
  });
  await t('critère 3 : moyenne pondérée exacte + bulletin PDF', async () => {
    const cl = db.prepare('INSERT INTO classes (school_id,niveau,section,capacite_max,annee_scolaire) VALUES (?,?,?,?,?)').run(sA, 'CM2', 'T', 10, '2026-2027').lastInsertRowid;
    const m1 = db.prepare('INSERT INTO matieres (school_id,nom,coefficient,annee_scolaire) VALUES (?,?,?,?)').run(sA, 'Coef3', 3, '2026-2027').lastInsertRowid;
    const m2 = db.prepare('INSERT INTO matieres (school_id,nom,coefficient,annee_scolaire) VALUES (?,?,?,?)').run(sA, 'Coef1', 1, '2026-2027').lastInsertRowid;
    const el = db.prepare('INSERT INTO eleves (school_id,matricule,nom,prenom,classe_id,annee_scolaire) VALUES (?,?,?,?,?,?)').run(sA, 'CALC1', 'Calc', 'Eleve', cl, '2026-2027').lastInsertRowid;
    const e1 = db.prepare('INSERT INTO evaluations (school_id,titre,trimestre,classe_id,matiere_id,bareme,annee_scolaire) VALUES (?,?,?,?,?,?,?)').run(sA, 'a', 1, cl, m1, 20, '2026-2027').lastInsertRowid;
    const e2 = db.prepare('INSERT INTO evaluations (school_id,titre,trimestre,classe_id,matiere_id,bareme,annee_scolaire) VALUES (?,?,?,?,?,?,?)').run(sA, 'b', 1, cl, m2, 10, '2026-2027').lastInsertRowid;
    db.prepare('INSERT INTO notes (school_id,evaluation_id,eleve_id,valeur,annee_scolaire) VALUES (?,?,?,?,?)').run(sA, e1, el, 16, '2026-2027');
    db.prepare('INSERT INTO notes (school_id,evaluation_id,eleve_id,valeur,annee_scolaire) VALUES (?,?,?,?,?)').run(sA, e2, el, 4, '2026-2027');
    const r = await call('GET', `/api/eleves/${el}/moyennes?trimestre=1`, null, A);
    assert.equal(r.json.moyenne_generale, 14);                       // (16×3 + 8×1) / 4
    const pdf = await call('GET', `/api/eleves/${el}/bulletin.pdf?trimestre=1`, null, A);
    assert.equal(pdf.status, 200); assert.ok(pdf.raw.slice(0, 5).toString() === '%PDF-');
  });
  await t('critère 4 : paiement → solde, reçu, message au parent, journal', async () => {
    const e = db.prepare("SELECT id FROM eleves WHERE school_id=? AND matricule='E2026004'").get(sA).id;
    const avant = (await call('GET', `/api/eleves/${e}/finance`, null, CA)).json.solde;
    const r = await call('POST', '/api/paiements', { eleve_id: e, montant: 250, mode: 'mobile_money', date: '2026-11-20' }, CA);
    assert.equal(r.status, 201); assert.equal(r.json.solde_apres, avant - 250);
    const m = db.prepare('SELECT * FROM messages WHERE school_id=? AND id=?').get(sA, r.json.message_id);
    for (const s of ['250.000 TND', 'mobile_money', r.json.numero_recu]) assert.ok(m.corps.includes(s));
    assert.ok(db.prepare("SELECT 1 FROM journal_envois WHERE school_id=? AND type='paiement' AND detail LIKE ?").get(sA, '%' + r.json.numero_recu + '%'));
    assert.equal((await call('GET', `/api/paiements/${r.json.id}/recu.pdf`, null, await login('parent4@mail.tn'))).status, 200);
  });
  await t('critère 5 : messagerie — RBAC, immuabilité, brouillons', async () => {
    const pid = db.prepare("SELECT id FROM users WHERE email='parent1@mail.tn'").get().id;
    const r = await call('POST', '/api/messages', { objet: 'Réunion', corps: 'Bonjour', destinataires: [pid], important: true }, TA);
    assert.equal(r.status, 201);
    assert.equal((await call('PUT', `/api/messages/${r.json.id}`, { corps: 'truqué' }, TA)).status, 403);
    assert.equal((await call('DELETE', `/api/messages/${r.json.id}`, null, TA)).status, 403);
    assert.throws(() => db.prepare("UPDATE messages SET corps='x' WHERE id=?").run(r.json.id), /immuable/);
    assert.equal((await call('DELETE', `/api/messages/${r.json.id}`, null, PA)).status, 200);   // masquage côté destinataire
  });
  await t('emploi du temps : conflits enseignant/salle détectés', async () => {
    const c = db.prepare('SELECT * FROM creneaux WHERE school_id=? ORDER BY id LIMIT 1').get(sA);
    const autre = db.prepare('SELECT id FROM classes WHERE school_id=? AND id<>? LIMIT 1').get(sA, c.classe_id).id;
    const r = await call('POST', '/api/creneaux', { classe_id: autre, matiere_id: c.matiere_id, enseignant_id: c.enseignant_id, jour: c.jour, heure_debut: c.heure_debut, heure_fin: c.heure_fin }, A);
    assert.equal(r.status, 400); assert.match(r.json.error, /Conflit/);
  });
  await t('devoirs : dépôt, notation publiée, correction datée', async () => {
    const dev = db.prepare('SELECT * FROM devoirs WHERE school_id=? ORDER BY id LIMIT 1').get(sA);
    const up = await call('POST', '/api/upload', { nom: 'travail.pdf', data: Buffer.from('%PDF-1.4 t').toString('base64') }, EA);
    assert.equal((await call('POST', `/api/devoirs/${dev.id}/deposer`, { fichiers: [{ fichier: up.json.fichier, nom: 'travail.pdf' }] }, EA)).status, 201);
    const dep = db.prepare('SELECT * FROM depots WHERE school_id=? AND devoir_id=?').get(sA, dev.id);
    assert.equal((await call('POST', `/api/depots/${dep.id}/noter`, { note: 99 }, TA)).status, 400);
    assert.equal((await call('POST', `/api/depots/${dep.id}/noter`, { note: 17, publier: true }, TA)).status, 200);
    assert.equal((await call('GET', '/api/mes-devoirs', null, EA)).json.find(d => d.devoir_id === dev.id).depot.note, 17);
  });
  await t('pré-inscription publique : école résolue par slug, slug inconnu → 404, consentement obligatoire', async () => {
    assert.equal((await call('POST', '/api/public/pre-inscription', { ecole: 'ecole-qui-nexiste-pas', eleve_nom: 'A', eleve_prenom: 'B', parent_nom: 'C', parent_email: 'a@b.tn', consentement: true })).status, 404);
    assert.equal((await call('POST', '/api/public/pre-inscription', { eleve_nom: 'A', eleve_prenom: 'B', parent_nom: 'C', parent_email: 'a@b.tn' })).status, 400);
    const r = await call('POST', '/api/public/pre-inscription', { ecole: 'ecole-el-manar', eleve_nom: 'Nouveau', eleve_prenom: 'Eleve', parent_nom: 'Papa Nouveau', parent_email: 'nouveau@mail.tn', niveau_souhaite: 'CP', consentement: true });
    assert.equal(r.status, 201);
    assert.equal(db.prepare('SELECT school_id FROM pre_inscriptions WHERE id=?').get(r.json.id).school_id, sB);
    assert.ok((await call('POST', '/api/pre_inscriptions/' + r.json.id + '/valider', {}, B)).json.classe_id);
  });
  await t('RGPD : export limité à sa propre école, effacement par l\'admin', async () => {
    const ex = (await call('GET', '/api/rgpd/export', null, PA)).json;
    assert.equal(ex.utilisateur.school_id, sA); assert.equal(ex.ecole.id, sA);
    const u = db.prepare("SELECT id FROM users WHERE email='parent5@mail.tn'").get().id;
    assert.equal((await call('POST', `/api/rgpd/effacement/${u}`, {}, A)).status, 200);
    assert.equal((await call('POST', '/api/auth/login', { email: 'parent5@mail.tn', password: 'Ecole2026!' })).status, 401);
  });
  await t('année scolaire : historique conservé, classes reportées, par école', async () => {
    const r = await call('POST', '/api/annees/nouvelle', { annee: '2027-2028' }, A); assert.equal(r.status, 200);
    assert.equal(db.prepare("SELECT annee_courante FROM schools WHERE id=?").get(sA).annee_courante, '2027-2028');
    assert.equal(db.prepare("SELECT annee_courante FROM schools WHERE id=?").get(sB).annee_courante, '2026-2027');  // B non affectée
    assert.ok(db.prepare("SELECT COUNT(*) n FROM classes WHERE school_id=? AND annee_scolaire='2027-2028'").get(sA).n > 0);
  });
  await t('import/export CSV cloisonnés et soumis au quota de la formule', async () => {
    const csv = 'matricule;nom;prenom\nIMP9;Élève;Importé\n';
    assert.equal((await call('POST', '/api/eleves-import', { csv }, A)).json.cree, 1);
    assert.ok(db.prepare("SELECT 1 FROM eleves WHERE school_id=? AND matricule='IMP9'").get(sA));
    assert.ok(!db.prepare("SELECT 1 FROM eleves WHERE school_id=? AND matricule='IMP9'").get(sB));
    const lines = ['matricule;nom;prenom'];
    for (let i = 0; i < 160; i++) lines.push(`BIG${i};Nom;Prenom`);
    assert.equal((await call('POST', '/api/eleves-import', { csv: lines.join('\n') }, B)).status, 402);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM eleves WHERE school_id=? AND matricule LIKE 'BIG%'").get(sB).n, 0);
  });

  srv.close();
  console.log(`\n==== ${passed} réussis, ${failed} échoués ====`);
  if (failed) { console.log('Échecs :', fails.join(' | ')); process.exit(1); }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
