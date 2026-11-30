'use strict';
module.exports = async ({ t, call, assert, db, ctx, login }) => {
  const { A, C, P1, E1, el1, classe, mat, ens } = ctx;
  const ensT = (await login('prof1@mail.tn')).token;
  const fs = require('fs'), path = require('path'), crypto = require('crypto');
  const updir = path.join(process.env.UPLOAD_DIR, 'ecole-1'); fs.mkdirSync(updir, { recursive: true });
  const fname = crypto.randomBytes(16).toString('hex') + '.pdf'; fs.writeFileSync(path.join(updir, fname), '%PDF-1.4 test');

  // ============ DEVOIRS ============
  console.log('\n# DEVOIRS — cycle prof / élève / parent');
  const dev = (await call('POST', '/api/devoirs', { titre: 'Devoir audit', description: 'x', matiere_id: mat.id, classe_id: el1.classe_id, date_remise: '2099-01-01', bareme: 20 }, A)).json;
  await t('HW-01 devoir créé par un enseignant affecté', async () => {
    const ensId = db.prepare("SELECT e.id FROM enseignants e JOIN users u ON u.id=e.user_id WHERE u.email='prof1@mail.tn'").get();
    const aff = ensId && db.prepare('SELECT * FROM affectations WHERE enseignant_id=? AND deleted_at IS NULL LIMIT 1').get(ensId.id);
    if (!aff) return;
    const r = await call('POST', '/api/devoirs', { titre: 'D2', matiere_id: aff.matiere_id, classe_id: aff.classe_id, date_remise: '2099-01-01' }, ensT);
    assert.equal(r.status, 201);
    const refus = await call('POST', '/api/devoirs', { titre: 'D3', matiere_id: mat.id, classe_id: el1.classe_id, date_remise: '2099-01-01' }, ensT);
    if (aff.matiere_id !== mat.id || aff.classe_id !== el1.classe_id) assert.equal(refus.status, 403);
  });
  await t('HW-02 élève ne peut pas créer de devoir', async () => assert.equal((await call('POST', '/api/devoirs', { titre: 'X', matiere_id: mat.id, classe_id: el1.classe_id, date_remise: '2099-01-01' }, E1)).status, 403));
  await t('HW-03 élève voit le devoir de sa classe', async () => {
    const r = (await call('GET', '/api/devoirs', null, E1)).json;
    assert.ok(r.some(x => x.id === dev.id));
  });
  await t('HW-04 dépôt avant échéance : non en retard', async () => {
    const r = await call('POST', `/api/devoirs/${dev.id}/deposer`, { fichiers: [{ fichier: fname, nom: 'travail.pdf' }] }, E1);
    assert.ok([200, 201].includes(r.status)); assert.equal(r.json.en_retard, false);
  });
  await t('HW-05 note non publiée invisible pour le parent', async () => {
    const dep = db.prepare('SELECT * FROM depots WHERE devoir_id=?').get(dev.id);
    await call('POST', `/api/depots/${dep.id}/noter`, { note: 15, commentaire: 'bien', publier: 0 }, A);
    const pEmail = db.prepare('SELECT u.email FROM users u JOIN eleves e ON e.parent_user_id=u.id WHERE e.id=?').get(el1.id).email;
    const PT = (await login(pEmail)).token;
    const v = (await call('GET', '/api/devoirs', null, PT)).json.find(x => x.id === dev.id);
    assert.equal(v.depot.note, null);
  });
  await t('HW-06 note publiée visible (note + commentaire)', async () => {
    const dep = db.prepare('SELECT * FROM depots WHERE devoir_id=?').get(dev.id);
    await call('POST', `/api/depots/${dep.id}/noter`, { note: 15, commentaire: 'bien', publier: 1 }, A);
    const pEmail = db.prepare('SELECT u.email FROM users u JOIN eleves e ON e.parent_user_id=u.id WHERE e.id=?').get(el1.id).email;
    const PT = (await login(pEmail)).token;
    const v = (await call('GET', '/api/devoirs', null, PT)).json.find(x => x.id === dev.id);
    assert.equal(v.depot.note, 15); assert.ok(v.depot.commentaire);
  });
  await t('HW-07 dépôt après échéance marqué en retard', async () => {
    const d2 = (await call('POST', '/api/devoirs', { titre: 'Retard', matiere_id: mat.id, classe_id: el1.classe_id, date_remise: '2020-01-01' }, A)).json;
    const r = await call('POST', `/api/devoirs/${d2.id}/deposer`, { fichiers: [{ fichier: fname, nom: 't.pdf' }] }, E1);
    assert.equal(r.json.en_retard, true, 'réponse : ' + JSON.stringify(r.json));
  });
  await t('HW-08 suppression d\'un devoir noté : confirmation exigée', async () => {
    assert.equal((await call('DELETE', `/api/devoirs/${dev.id}`, null, A)).status, 409);
    assert.equal((await call('DELETE', `/api/devoirs/${dev.id}?confirm=1`, null, A)).status, 200);
  });

  // ============ MESSAGERIE ============
  console.log('\n# MESSAGERIE — brouillons, immuabilité, masquage');
  const parentId = db.prepare('SELECT parent_user_id p FROM eleves WHERE id=?').get(el1.id).p;
  const brouillon = (await call('POST', '/api/messages', { objet: 'Brouillon', corps: 'test', destinataires: [parentId], brouillon: true }, A)).json;
  await t('MSG-01 brouillon modifiable', async () => {
    const r = await call('PUT', `/api/messages/${brouillon.id}`, { objet: 'Brouillon 2', corps: 'test 2', destinataires: [parentId] }, A);
    assert.equal(r.status, 200);
  });
  await t('MSG-02 brouillon supprimable', async () => {
    const b = (await call('POST', '/api/messages', { objet: 'B3', corps: 'x', destinataires: [parentId], brouillon: true }, A)).json;
    assert.equal((await call('DELETE', `/api/messages/${b.id}`, null, A)).status, 200);
  });
  const envoye = (await call('POST', '/api/messages', { objet: 'Envoyé', corps: 'contenu', destinataires: [parentId] }, A)).json;
  await t('MSG-03 message envoyé non modifiable', async () => assert.ok([403, 409].includes((await call('PUT', `/api/messages/${envoye.id}`, { objet: 'pirate', corps: 'pirate' }, A)).status)));
  await t('MSG-04 message envoyé non supprimable par l\'expéditeur', async () => assert.ok([403, 409].includes((await call('DELETE', `/api/messages/${envoye.id}`, null, A)).status)));
  await t('MSG-05 destinataire peut masquer sans toucher à l\'expéditeur', async () => {
    const pEmail = db.prepare('SELECT email FROM users WHERE id=?').get(parentId).email;
    const PT = (await login(pEmail)).token;
    assert.equal((await call('DELETE', `/api/messages/${envoye.id}`, null, PT)).status, 200);
    assert.ok((await call('GET', '/api/messages?boite=envoyes', null, A)).json.some(m => m.id === envoye.id));
  });
  await t('MSG-06 non-participant n\'accède pas au message', async () => {
    assert.ok([403, 404].includes((await call('GET', `/api/messages/${envoye.id}`, null, C)).status));
  });
  await t('MSG-07 annonce publiée non modifiable et non supprimable', async () => {
    const an = (await call('POST', '/api/annonces', { titre: 'Info', corps: 'texte', audience: 'tous' }, A)).json;
    assert.ok([404, 405, 409].includes((await call('PUT', `/api/annonces/${an.id}`, { titre: 'X' }, A)).status));
    assert.ok([404, 405, 409].includes((await call('DELETE', `/api/annonces/${an.id}`, null, A)).status));
  });

  // ============ SECURITE ============
  console.log('\n# SECURITE — injection, mass assignment, IDOR, fichiers');
  await t('SEC-01 injection SQL neutralisée (requête paramétrée)', async () => {
    const r = await call('GET', "/api/eleves?classe_id=1%20OR%201=1", null, A);
    assert.equal(r.status, 200); assert.ok(Array.isArray(r.json)); assert.equal(r.json.length, 0);
  });
  await t('SEC-02 mass assignment ignoré (school_id, id, deleted_at)', async () => {
    const r = (await call('POST', '/api/eleves', { nom: 'Mass', prenom: 'Assign', matricule: 'MA' + Date.now(), classe_id: classe.id, annee_entree: '2026-2027', tuteur_nom: 'T', tuteur_telephone: '1', school_id: 2, deleted_at: '2020-01-01' }, A)).json;
    assert.equal(r.school_id, 1); assert.equal(r.deleted_at, null);
  });
  await t('SEC-03 IDOR : parent bloqué sur un élève inconnu', async () => {
    const autre = (await call('GET', '/api/eleves', null, A)).json.find(x => x.id !== el1.id);
    assert.equal((await call('GET', `/api/eleves/${autre.id}`, null, P1)).status, 403);
  });
  await t('SEC-04 téléchargement de fichier : id invalide refusé', async () => {
    assert.ok([400, 404, 403].includes((await call('GET', '/api/fichiers/..%2f..%2fetc%2fpasswd', null, A)).status));
  });
  await t('SEC-05 en-têtes de sécurité et CSP', async () => {
    const r = await call('GET', '/');
    assert.ok(r.headers['content-security-policy'] && r.headers['x-content-type-options'] === 'nosniff');
  });
  await t('SEC-06 échappement HTML côté client (anti-XSS)', async () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../public/js/app.js'), 'utf8');
    assert.ok(/function esc|const esc/.test(src));
    assert.ok(!/\$\{row\.nom\}|\$\{e\.nom\}/.test(src), 'interpolation non échappée détectée');
  });
  await t('SEC-07 mot de passe jamais renvoyé par l\'API', async () => {
    const me = (await call('GET', '/api/auth/me', null, A)).json;
    assert.ok(!('password_hash' in me));
  });

  // ============ ANNEES SCOLAIRES ============
  console.log('\n# ANNEES SCOLAIRES — historique et cloisonnement');
  await t('YEAR-01 nouvelle année : les données de l\'ancienne ne polluent pas', async () => {
    await call('POST', '/api/annees/nouvelle', { annee: '2027-2028' }, A);
    const r = (await call('GET', '/api/eleves', null, A)).json;
    assert.equal(r.length, 0, 'des élèves de 2026-2027 apparaissent en 2027-2028');
    await call('POST', '/api/annees/nouvelle', { annee: '2026-2027' }, A);
    assert.ok((await call('GET', '/api/eleves', null, A)).json.length > 0);
  });
  await t('YEAR-02 historique consultable (?annee=toutes)', async () => {
    const r = (await call('GET', '/api/eleves?annee=toutes', null, A)).json;
    assert.ok(r.length > 0);
  });

  // ============ IMPORT / EXPORT ============
  console.log('\n# IMPORT / EXPORT');
  await t('CSV-01 export élèves : en-têtes + lignes', async () => {
    const r = await call('GET', '/api/eleves-export.csv', null, A);
    assert.equal(r.status, 200); assert.ok(/matricule/i.test(r.text)); assert.ok(r.text.split('\n').length > 1);
  });
  await t('CSV-02 import partiel : lignes valides créées, invalides signalées', async () => {
    const csv = 'nom,prenom,matricule,niveau,tuteur_nom,tuteur_telephone\nImport1,Test,IMP' + Date.now() + ',CP,T,1\nSansNom,,X' + Date.now() + ',CP,T,1\n';
    const r = await call('POST', '/api/eleves-import', { csv }, A);
    assert.equal(r.status, 200); assert.ok(r.json.cree >= 1); assert.ok(r.json.erreurs.length >= 1);
  });
  await t('CSV-03 import : fichier vide refusé proprement', async () => {
    const r = await call('POST', '/api/eleves-import', { csv: '' }, A);
    assert.equal(r.status, 400);
  });

  // ============ RGPD / INTEGRITE ============
  console.log('\n# RGPD & INTEGRITE');
  await t('RGPD-01 suppression d\'un élève avec paiements : confirmation + historique conservé', async () => {
    // élève dédié : ne jamais détruire les données de référence des autres tests
    const rp = (await call('POST', '/api/eleves', { nom: 'RGPD', prenom: 'Test', matricule: 'RG' + Date.now(), classe_id: classe.id, annee_entree: '2026-2027', tuteur_nom: 'T', tuteur_telephone: '1' }, A)).json;
    await call('POST', '/api/paiements', { eleve_id: rp.id, montant: 10, mode: 'especes' }, A);
    const avec = { eleve_id: rp.id };
    const r1 = await call('DELETE', `/api/eleves/${avec.eleve_id}`, null, A);
    assert.equal(r1.status, 409);
    const r2 = await call('DELETE', `/api/eleves/${avec.eleve_id}?confirm=1`, null, A);
    assert.equal(r2.status, 200);
    const p = db.prepare('SELECT COUNT(*) n FROM paiements WHERE eleve_id=? AND deleted_at IS NULL').get(avec.eleve_id);
    assert.ok(p.n > 0, 'historique financier perdu');
  });
  await t('RGPD-02 consentement exigé pour une pré-inscription', async () => {
    const r = await call('POST', '/api/public/pre-inscription', { nom: 'X', prenom: 'Y', niveau_souhaite: 'CP', tuteur_nom: 'T', tuteur_telephone: '1', consentement: false });
    assert.equal(r.status, 400);
  });
  await t('DATA-01 note modifiée : valeurs avant/après journalisées', async () => {
    const m = (await call('POST', '/api/matieres', { nom: 'AuditLog', coefficient: 1 }, A)).json;
    const ev = (await call('POST', '/api/evaluations', { titre: 'AL', matiere_id: m.id, classe_id: el1.classe_id, trimestre: 1, bareme: 20 }, A)).json;
    const n = (await call('POST', '/api/notes', { evaluation_id: ev.id, eleve_id: el1.id, valeur: 9 }, A)).json;
    const rp = await call('PUT', `/api/notes/${n.id}`, { valeur: 11 }, A);
    assert.equal(rp.status, 200, 'modification note : ' + JSON.stringify(rp.json));
    const a = db.prepare("SELECT * FROM audit_log WHERE entite='notes' AND entite_id=? ORDER BY id DESC LIMIT 1").get(n.id);
    assert.ok(a && a.anciennes_valeurs && a.nouvelles_valeurs);
  });
};
