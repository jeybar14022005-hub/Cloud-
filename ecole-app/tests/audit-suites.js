'use strict';
module.exports = async ({ t, call, assert, db, ctx, login }) => {
  const { A, C, P1, E1, e1, el1, classe, mat, ens } = ctx;

  // ============ NOTES, MOYENNES, BULLETINS ============
  console.log('\n# NOTES — barèmes, coefficients, moyenne pondérée, rang');
  const mkEval = async (bareme, coeff, trimestre) => {
    const m = (await call('POST', '/api/matieres', { nom: 'Audit' + Math.random(), coefficient: coeff }, A)).json;
    const ev = (await call('POST', '/api/evaluations', { titre: 'Audit', matiere_id: m.id, classe_id: classe.id, trimestre: trimestre || 1, bareme }, A)).json;
    return { m, ev };
  };
  await t('NOTE-01 note au-dessus du barème refusée', async () => {
    const { ev } = await mkEval(20, 2);
    assert.equal((await call('POST', '/api/notes', { evaluation_id: ev.id, eleve_id: el1.id, valeur: 25 }, A)).status, 400);
  });
  await t('NOTE-02 note négative refusée', async () => {
    const { ev } = await mkEval(20, 2);
    assert.equal((await call('POST', '/api/notes', { evaluation_id: ev.id, eleve_id: el1.id, valeur: -1 }, A)).status, 400);
  });
  await t('NOTE-03 note 0 acceptée', async () => {
    const m = (await call('POST', '/api/matieres', { nom: 'Zero' + Math.random(), coefficient: 2 }, A)).json;
    const ev = (await call('POST', '/api/evaluations', { titre: 'Z', matiere_id: m.id, classe_id: el1.classe_id, trimestre: 1, bareme: 20 }, A)).json;
    assert.equal((await call('POST', '/api/notes', { evaluation_id: ev.id, eleve_id: el1.id, valeur: 0 }, A)).status, 201);
  });
  await t('NOTE-04 note en double refusée', async () => {
    const { ev } = await mkEval(20, 2);
    await call('POST', '/api/notes', { evaluation_id: ev.id, eleve_id: el1.id, valeur: 10 }, A);
    assert.equal((await call('POST', '/api/notes', { evaluation_id: ev.id, eleve_id: el1.id, valeur: 12 }, A)).status, 400);
  });
  await t('NOTE-05 barème 0 refusé (division par zéro)', async () => {
    const r = await call('POST', '/api/evaluations', { titre: 'B0', matiere_id: mat.id, classe_id: classe.id, trimestre: 1, bareme: 0 }, A);
    assert.equal(r.status, 400, 'statut ' + r.status);
  });
  await t('NOTE-06 moyenne normalisée sur 20 + coefficients exacts', async () => {
    const el = (await call('POST', '/api/eleves', { nom: 'Moy', prenom: 'Test', matricule: 'MOY' + Date.now(), classe_id: classe.id, annee_entree: '2026-2027', tuteur_nom: 'T', tuteur_telephone: '1' }, A)).json;
    const m1 = (await call('POST', '/api/matieres', { nom: 'Coef2', coefficient: 2 }, A)).json;
    const m2 = (await call('POST', '/api/matieres', { nom: 'Coef1', coefficient: 1 }, A)).json;
    const ev1 = (await call('POST', '/api/evaluations', { titre: 'E1', matiere_id: m1.id, classe_id: classe.id, trimestre: 1, bareme: 10 }, A)).json;
    const ev2 = (await call('POST', '/api/evaluations', { titre: 'E2', matiere_id: m2.id, classe_id: classe.id, trimestre: 1, bareme: 20 }, A)).json;
    await call('POST', '/api/notes', { evaluation_id: ev1.id, eleve_id: el.id, valeur: 8 }, A);   // 16/20, coef 2
    await call('POST', '/api/notes', { evaluation_id: ev2.id, eleve_id: el.id, valeur: 10 }, A);  // 10/20, coef 1
    const r = (await call('GET', `/api/eleves/${el.id}/moyennes?trimestre=1`, null, A)).json;
    const l1 = r.lignes.find(x => x.matiere_id === m1.id), l2 = r.lignes.find(x => x.matiere_id === m2.id);
    assert.equal(l1.moyenne, 16); assert.equal(l2.moyenne, 10);
    assert.equal(r.moyenne_generale, Math.round((16 * 2 + 10 * 1) / 3 * 100) / 100);
  });
  await t('NOTE-07 matière sans note exclue de la moyenne (pas de zéro inventé)', async () => {
    const el = (await call('POST', '/api/eleves', { nom: 'SansNote', prenom: 'T', matricule: 'SN' + Date.now(), classe_id: classe.id, annee_entree: '2026-2027', tuteur_nom: 'T', tuteur_telephone: '1' }, A)).json;
    const m = (await call('POST', '/api/matieres', { nom: 'Vide', coefficient: 5 }, A)).json;
    await call('POST', '/api/evaluations', { titre: 'V', matiere_id: m.id, classe_id: classe.id, trimestre: 1, bareme: 20 }, A);
    const r = (await call('GET', `/api/eleves/${el.id}/moyennes?trimestre=1`, null, A)).json;
    const ligne = r.lignes.find(x => x.matiere_id === m.id);
    assert.equal(ligne.moyenne, null); assert.equal(r.moyenne_generale, null);
  });
  await t('BULL-01 bulletin PDF valide et renseigné', async () => {
    const r = await call('GET', `/api/eleves/${el1.id}/bulletin.pdf?trimestre=1`, null, A);
    assert.equal(r.status, 200); assert.ok(r.text.startsWith('%PDF')); assert.ok(r.buf.length > 1200);
    assert.ok(/Moyenne g|MOYENNE/i.test(r.text) || r.buf.length > 1500);
  });
  await t('BULL-02 parent ne peut pas télécharger le bulletin d\'un autre enfant', async () => {
    const autre = (await call('GET', '/api/eleves', null, A)).json.find(x => x.id !== el1.id);
    assert.equal((await call('GET', `/api/eleves/${autre.id}/bulletin.pdf`, null, P1)).status, 403);
  });

  // ============ PAIEMENTS ============
  console.log('\n# PAIEMENTS — validation financière, reçu, notification automatique');
  const solde = async id => (await call('GET', `/api/eleves/${id}/finance`, null, A)).json;
  // élève dédié aux tests financiers : solde intact, parent rattaché
  const payEleve = (await call('POST', '/api/eleves', { nom: 'Finance', prenom: 'Audit', matricule: 'FIN' + Date.now(), classe_id: classe.id, annee_entree: '2026-2027', tuteur_nom: 'T', tuteur_telephone: '1', parent_user_id: 8 }, A)).json;
  assert.ok(payEleve && payEleve.id, 'création élève finance : ' + JSON.stringify(payEleve));
  const PE = payEleve.id;
  await t('PAY-01 montant 0 refusé', async () => assert.equal((await call('POST', '/api/paiements', { eleve_id: PE, montant: 0, mode: 'especes' }, A)).status, 400));
  await t('PAY-02 montant négatif refusé', async () => assert.equal((await call('POST', '/api/paiements', { eleve_id: PE, montant: -50, mode: 'especes' }, A)).status, 400));
  await t('PAY-03 mode de paiement invalide refusé', async () => assert.equal((await call('POST', '/api/paiements', { eleve_id: PE, montant: 10, mode: 'bitcoin' }, A)).status, 400));
  await t('PAY-04 montant supérieur au solde refusé', async () => {
    const s = await solde(PE);
    assert.equal((await call('POST', '/api/paiements', { eleve_id: PE, montant: s.solde + 100, mode: 'especes' }, A)).status, 400);
  });
  await t('PAY-05 paiement partiel : solde décrémenté exactement', async () => {
    const avant = await solde(PE);
    const r = (await call('POST', '/api/paiements', { eleve_id: PE, montant: 100, mode: 'especes' }, A)).json;
    assert.ok(Math.abs(r.solde_apres - (avant.solde - 100)) < 0.001);
    assert.equal((await solde(PE)).solde, r.solde_apres);
  });
  await t('PAY-06 reçu PDF généré et téléchargeable', async () => {
    const p = (await call('GET', '/api/paiements', null, A)).json[0];
    const r = await call('GET', `/api/paiements/${p.id}/recu.pdf`, null, A);
    assert.equal(r.status, 200); assert.ok(r.text.startsWith('%PDF'));
  });
  await t('PAY-07 message automatique au parent avec montant, date, mode, solde, reçu', async () => {
    const avant = await solde(PE);
    const r = (await call('POST', '/api/paiements', { eleve_id: PE, montant: 50, mode: 'virement' }, A)).json;
    const pEmail = db.prepare('SELECT u.email FROM users u JOIN eleves e ON e.parent_user_id=u.id WHERE e.id=?').get(PE).email;
    const PT = (await login(pEmail)).token;
    const msgs = (await call('GET', '/api/messages', null, PT)).json;
    const m = msgs.find(x => x.id === r.message_id);
    assert.ok(m, 'message absent'); assert.ok(/50/.test(m.corps) && /virement/.test(m.corps) && /recu/.test(m.corps));
    assert.ok(Math.abs((avant.solde - 50) - r.solde_apres) < 0.001);
  });
  await t('PAY-08 notification journalisée (destinataire + statut)', async () => {
    const j = db.prepare("SELECT * FROM journal_envois WHERE type='paiement' ORDER BY id DESC LIMIT 1").get();
    assert.ok(j && j.destinataire_id && j.statut);
  });
  await t('PAY-09 paiement pour un élève inexistant refusé', async () => assert.equal((await call('POST', '/api/paiements', { eleve_id: 99999, montant: 10, mode: 'especes' }, A)).status, 400));
  await t('PAY-10 comptable autorisé, parent interdit', async () => {
    assert.ok([201, 400].includes((await call('POST', '/api/paiements', { eleve_id: PE, montant: 1, mode: 'especes' }, C)).status));
    assert.equal((await call('POST', '/api/paiements', { eleve_id: PE, montant: 1, mode: 'especes' }, P1)).status, 403);
  });
};
