'use strict';
// Audit QA — matrice de conformité au cahier des charges (mono-école).
process.env.DB_PATH = ':memory:'; process.env.NO_SEED = '1'; process.env.MODE = 'mono';
process.env.UPLOAD_DIR = require('os').tmpdir() + '/ecole-audit-up';
const http = require('http'); const fs = require('fs'); const path = require('path');
const db = require('../src/db'); require('../src/seed').run();
const app = require('../src/app'); const srv = http.createServer(app);

let ok = 0; const ko = [];
const t = async (nom, fn) => { try { await fn(); ok++; console.log('  ok   ' + nom); } catch (e) { ko.push([nom, e.message]); console.log('  FAIL ' + nom + '\n       ' + e.message); } };
const assert = require('assert');

function call(method, url, body, token, raw) {
  return new Promise(res => {
    const r = http.request({ port: srv.address().port, path: url, method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) } }, x => {
      const ch = []; x.on('data', c => ch.push(c)); x.on('end', () => {
        const b = Buffer.concat(ch); let j = null; try { j = JSON.parse(b.toString()); } catch {}
        res({ status: x.statusCode, headers: x.headers, json: j, buf: b, text: b.toString('latin1') });
      });
    });
    if (body) r.write(JSON.stringify(body)); r.end();
  });
}
const login = async (e, p) => (await call('POST', '/api/auth/login', { email: e, password: p || 'Ecole2026!' })).json;

(async () => {
  await new Promise(r => srv.listen(0, r));
  const A = (await login('admin@ecole.tn')).token;
  const C = (await login('compta@ecole.tn')).token;
  const P1 = (await login('parent1@mail.tn')).token;
  const E1 = (await login('eleve1@ecole.tn')).token;
  const eleves = (await call('GET', '/api/eleves', null, A)).json;
  const e1 = eleves[0];
  const meE = (await call('GET', '/api/auth/me', null, E1)).json;
  const el1 = eleves.find(x => x.user_id === meE.id) || eleves.find(x => x.user_id);
  const classe = (await call('GET', '/api/classes', null, A)).json[0];
  const mat = (await call('GET', '/api/matieres', null, A)).json[0];
  const ens = (await call('GET', '/api/enseignants', null, A)).json[0];
  const T = (await call('GET', '/api/enseignants', null, A)).json;
  const ctx = { A, C, P1, E1, e1, el1, classe, mat, ens, T };

  // ================= AUTH =================
  console.log('\n# AUTH — connexion, session, comptes');
  await t('AUTH-01 identifiants vides -> 400', async () => assert.equal((await call('POST', '/api/auth/login', {})).status, 400));
  await t('AUTH-02 email au format invalide -> 400', async () => assert.equal((await call('POST', '/api/auth/login', { email: 'pas-un-mail', password: 'x' })).status, 400));
  await t('AUTH-03 mot de passe faux -> 401', async () => assert.equal((await call('POST', '/api/auth/login', { email: 'admin@ecole.tn', password: 'Faux12345!' })).status, 401));
  await t('AUTH-04 compte désactivé refusé', async () => {
    db.prepare("UPDATE users SET actif=0 WHERE email='compta@ecole.tn'").run();
    const r = await call('POST', '/api/auth/login', { email: 'compta@ecole.tn', password: 'Ecole2026!' });
    db.prepare("UPDATE users SET actif=1 WHERE email='compta@ecole.tn'").run();
    assert.equal(r.status, 401);
  });
  await t('AUTH-05 jeton invalide -> 401', async () => assert.equal((await call('GET', '/api/eleves', null, 'faux-jeton')).status, 401));
  await t('AUTH-06 déconnexion invalide le jeton', async () => {
    const tk = (await login('parent1@mail.tn')).token;
    assert.equal((await call('GET', '/api/auth/me', null, tk)).status, 200);
    await call('POST', '/api/auth/logout', {}, tk);
    assert.equal((await call('GET', '/api/auth/me', null, tk)).status, 401);
  });
  await t('AUTH-07 session expirée rejetée', async () => {
    const tk = (await login('parent1@mail.tn')).token;
    db.prepare('UPDATE sessions SET expires_at=0 WHERE token=?').run(tk);
    assert.equal((await call('GET', '/api/auth/me', null, tk)).status, 401);
  });
  await t('AUTH-08 mot de passe court refusé (min 8)', async () => {
    const r = await call('POST', '/api/auth/password', { ancien: 'Ecole2026!', nouveau: 'abc' }, P1);
    assert.equal(r.status, 400);
  });
  await t('AUTH-09 mots de passe hachés (jamais en clair)', async () => {
    const u = db.prepare('SELECT password_hash FROM users LIMIT 1').get();
    assert.ok(!/Ecole2026/.test(u.password_hash) && u.password_hash.length > 40);
  });

  // ================= RBAC =================
  console.log('\n# RBAC — matrice rôle × module (le backend décide, pas l\'UI)');
  const denied = [['/api/classes', 'POST', { niveau: 'CP', section: 'Z' }, P1], ['/api/classes', 'POST', { niveau: 'CP', section: 'Z' }, E1],
    ['/api/paiements', 'POST', { eleve_id: 1, montant: 1, mode: 'especes' }, P1], ['/api/paiements', 'POST', { eleve_id: 1, montant: 1, mode: 'especes' }, E1],
    ['/api/users', 'GET', null, P1], ['/api/audit', 'GET', null, P1], ['/api/enseignants', 'POST', { nom: 'X', prenom: 'Y' }, P1],
    ['/api/notes', 'POST', { evaluation_id: 1, eleve_id: 1, valeur: 10 }, P1], ['/api/grille_tarifaire', 'GET', null, P1],
    ['/api/matieres', 'DELETE', null, E1]];
  for (const [u, m, b, tk] of denied) {
    await t(`RBAC ${m} ${u} refusé pour ce rôle`, async () => {
      const r = await call(m, u, b, tk); assert.ok([401, 403, 404, 405].includes(r.status), 'statut ' + r.status);
    });
  }
  await t('RBAC enseignant ne peut pas noter une classe non affectée', async () => {
    const tk = (await login('prof1@mail.tn')).token;
    const ev = db.prepare('SELECT * FROM evaluations WHERE id NOT IN (SELECT evaluation_id FROM notes) LIMIT 1').get();
    if (!ev) return;
    const autre = db.prepare('SELECT id FROM eleves WHERE classe_id<>? LIMIT 1').get(ev.classe_id);
    if (!autre) return;
    const r = await call('POST', '/api/notes', { evaluation_id: ev.id, eleve_id: autre.id, valeur: 5 }, tk);
    assert.ok([400, 403].includes(r.status), 'statut ' + r.status);
  });

  const H = { t, call, assert, db, ctx, login };
  await require('./audit-suites')(H);
  await require('./audit-suites2')(H);
  console.log(`\n==== AUDIT : ${ok} réussis, ${ko.length} échoués ====`);
  if (ko.length) { console.log('Échecs :'); for (const [n, m] of ko) console.log(' - ' + n + ' : ' + m.split('\n')[0]); }
  srv.close(); db.close(); process.exit(ko.length ? 1 : 0);
})();
