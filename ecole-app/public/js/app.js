'use strict';
/* Application web - gestion d'école primaire (SaaS multi-écoles). SPA sans dépendance. */
(() => {
  // ------------------------------------------------------------------ utilitaires
  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const root = $('#app');
  const S = { token: localStorage.getItem('token'), user: null, ecole: null, info: { ecole: 'Plateforme scolaire', mode: 'saas' }, nav: false, cache: {} };
  const effRole = () => (S.user && S.user.role === 'super_admin' && S.ecole) ? 'admin' : (S.user ? S.user.role : null);
  const homeHash = () => (S.user && S.user.role === 'super_admin' && !S.ecole) ? '#/ecoles' : '#/accueil';
  const ROLES = { super_admin: 'Éditeur SaaS', admin: 'Administration', enseignant: 'Enseignant', parent: 'Parent', eleve: 'Élève', comptable: 'Comptabilité' };
  const JOURS = ['', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
  const MODES = { especes: 'Espèces', virement: 'Virement', mobile_money: 'Mobile money', cheque: 'Chèque' };
  const money = n => (Number(n) || 0).toLocaleString('fr-TN', { minimumFractionDigits: 3, maximumFractionDigits: 3 }) + ' TND';
  const fdate = d => d ? String(d).slice(0, 16).replace('T', ' ') : '';

  async function api(path, opt = {}) {
    const h = { 'Content-Type': 'application/json' }; if (S.token) h.Authorization = 'Bearer ' + S.token;
    let r; try { r = await fetch('/api' + path, { method: opt.method || 'GET', headers: h, body: opt.body ? JSON.stringify(opt.body) : undefined }); }
    catch (e) { throw new Error('Connexion au serveur impossible'); }
    if (r.status === 401 && S.token && !path.startsWith('/auth/login')) { logout(true); throw new Error('Session expirée'); }
    const ct = r.headers.get('content-type') || ''; const data = ct.includes('json') ? await r.json() : null;
    if (!r.ok) { const e = new Error((data && data.error) || 'Erreur ' + r.status); e.status = r.status; e.data = data; throw e; }
    return data;
  }
  async function download(path, nom) {
    const r = await fetch(path.startsWith('/api') ? path : '/api' + path, { headers: { Authorization: 'Bearer ' + S.token } });
    if (!r.ok) { let m = 'Téléchargement impossible'; try { m = (await r.json()).error || m; } catch (e) { } return toast(m); }
    const b = await r.blob(); const u = URL.createObjectURL(b);
    if (nom === null) { window.open(u, '_blank'); return; }
    const a = document.createElement('a'); a.href = u; a.download = nom; a.click(); setTimeout(() => URL.revokeObjectURL(u), 4000);
  }
  function toast(msg) { const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 3500); }
  function logout(silent) { if (S.token && !silent) api('/auth/logout', { method: 'POST' }).catch(() => { }); localStorage.removeItem('token'); S.token = null; S.user = null; S.ecole = null; S.cache = {}; location.hash = '#/login'; render(); }

  // modale générique
  function modal(titre, html, { ok = 'Enregistrer', onOk, wide, cancel = 'Annuler' } = {}) {
    const bg = document.createElement('div'); bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(titre)}" ${wide ? 'style="max-width:820px"' : ''}><h2>${esc(titre)}</h2><div class="mb">${html}</div><div class="err" hidden></div><div class="foot">${cancel ? `<button class="btn" data-x>${cancel}</button>` : ''}${onOk ? `<button class="btn p" data-ok>${ok}</button>` : ''}</div></div>`;
    document.body.appendChild(bg); const close = () => bg.remove();
    bg.addEventListener('click', e => { if (e.target === bg || e.target.dataset.x !== undefined) close(); });
    bg.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    const first = bg.querySelector('input,select,textarea,button'); first && first.focus();
    if (onOk) bg.querySelector('[data-ok]').addEventListener('click', async ev => {
      const btn = ev.target; btn.disabled = true; const er = bg.querySelector('.err'); er.hidden = true;
      try { const r = await onOk(bg); if (r !== false) close(); } catch (e) { er.textContent = e.message; er.hidden = false; }
      btn.disabled = false;
    });
    return { bg, close };
  }
  const confirmer = (msg, label = 'Confirmer') => new Promise(res => { let done = false; const m = modal('Confirmation', `<p>${esc(msg)}</p>`, { ok: label, onOk: () => { done = true; res(true); } }); m.bg.addEventListener('click', e => { if (e.target === m.bg || e.target.dataset.x !== undefined) setTimeout(() => !done && res(false)); }); });

  // formulaires déclaratifs
  function field(f, v) {
    const val = v?.[f.n] ?? f.def ?? ''; const id = 'f_' + f.n; const req = f.req ? ' required' : '';
    let inp;
    if (f.t === 'select') inp = `<select id="${id}" name="${f.n}"${req}>${f.empty === false ? '' : '<option value="">-</option>'}${(f.opts || []).map(o => `<option value="${esc(o.v)}" ${String(o.v) === String(val) ? 'selected' : ''}>${esc(o.l)}</option>`).join('')}</select>`;
    else if (f.t === 'textarea') inp = `<textarea id="${id}" name="${f.n}"${req}>${esc(val)}</textarea>`;
    else if (f.t === 'checkbox') inp = `<input id="${id}" name="${f.n}" type="checkbox" ${val ? 'checked' : ''}>`;
    else inp = `<input id="${id}" name="${f.n}" type="${f.t || 'text'}" value="${esc(val)}"${req} ${f.step ? `step="${f.step}"` : ''} ${f.min !== undefined ? `min="${f.min}"` : ''}>`;
    return `<div><label for="${id}">${esc(f.l)}${f.req ? ' *' : ''}</label>${inp}</div>`;
  }
  const formHtml = (fs, v) => `<form class="row" data-no-submit>${fs.map(f => field(f, v)).join('')}</form>`;
  document.addEventListener('submit', e => { if (e.target && e.target.matches('form[data-no-submit]')) e.preventDefault(); });
  function readForm(bg, fs) {
    const o = {}; for (const f of fs) { const el = bg.querySelector(`[name="${f.n}"]`); if (!el) continue;
      if (f.t === 'checkbox') o[f.n] = el.checked ? 1 : 0; else if (el.value !== '') o[f.n] = (f.t === 'number' || (f.t === 'select' && f.num)) ? Number(el.value) : el.value; else o[f.n] = f.t === 'number' ? undefined : ''; }
    return o;
  }

  // ------------------------------------------------------------------ définition des entités (CRUD)
  const opt = (arr, v, l) => arr.map(x => ({ v: x[v], l: typeof l === 'function' ? l(x) : x[l] }));
  async function ref(name, path) { const k = `${S.ecole ? S.ecole.id : 'global'}:${name}`; S.cache[k] = await api(path); return S.cache[k]; }
  const classeLbl = c => `${c.niveau} ${c.section}`;

  const ENTS = {
    classes: { titre: 'Classes', path: '/classes', roles: ['admin'], cols: [['niveau', 'Niveau'], ['section', 'Section'], ['effectif', 'Effectif', r => `${r.effectif}/${r.capacite_max}`], ['titulaire_nom', 'Titulaire']],
      fields: async () => { const e = await ref('ens', '/enseignants'); return [{ n: 'niveau', l: 'Niveau', t: 'select', req: 1, empty: false, opts: ['CP', 'CE1', 'CE2', 'CM1', 'CM2'].map(x => ({ v: x, l: x })) }, { n: 'section', l: 'Section', def: 'A', req: 1 }, { n: 'capacite_max', l: 'Capacité maximale', t: 'number', def: 25, min: 1 }, { n: 'enseignant_titulaire_id', l: 'Enseignant titulaire', t: 'select', num: 1, opts: opt(e, 'id', x => `${x.prenom} ${x.nom}`) }]; } },
    matieres: { titre: 'Matières', path: '/matieres', roles: ['admin'], cols: [['nom', 'Matière'], ['coefficient', 'Coefficient'], ['niveau', 'Niveau']],
      fields: () => [{ n: 'nom', l: 'Nom', req: 1 }, { n: 'coefficient', l: 'Coefficient', t: 'number', def: 1, step: '0.5', min: 0.5, req: 1 }, { n: 'niveau', l: 'Niveau concerné', t: 'select', empty: false, opts: ['Tous', 'CP', 'CE1', 'CE2', 'CM1', 'CM2'].map(x => ({ v: x, l: x })) }] },
    enseignants: { titre: 'Enseignants', path: '/enseignants', roles: ['admin'], cols: [['nom', 'Nom'], ['prenom', 'Prénom'], ['specialite', 'Spécialité'], ['email', 'E-mail'], ['telephone', 'Téléphone']],
      fields: async () => { const u = (await api('/users?role=enseignant')); return [{ n: 'nom', l: 'Nom', req: 1 }, { n: 'prenom', l: 'Prénom', req: 1 }, { n: 'specialite', l: 'Spécialité' }, { n: 'email', l: 'E-mail', t: 'email' }, { n: 'telephone', l: 'Téléphone' }, { n: 'user_id', l: 'Compte de connexion', t: 'select', num: 1, opts: opt(u, 'id', x => `${x.prenom} ${x.nom} (${x.email})`) }]; } },
    salles: { titre: 'Salles', path: '/salles', roles: ['admin'], cols: [['nom', 'Salle'], ['capacite', 'Capacité'], ['disponible', 'Disponible', r => r.disponible ? '<span class="badge ok">Oui</span>' : '<span class="badge bad">Non</span>']],
      fields: () => [{ n: 'nom', l: 'Nom', req: 1 }, { n: 'capacite', l: 'Capacité', t: 'number', def: 25, min: 1 }, { n: 'disponible', l: 'Disponible', t: 'checkbox', def: 1 }] },
    affectations: { titre: 'Affectations enseignants', path: '/affectations', roles: ['admin'], cols: [['enseignant_nom', 'Enseignant'], ['matiere_nom', 'Matière'], ['classe_nom', 'Classe']],
      fields: async () => { const [e, m, c] = await Promise.all([api('/enseignants'), api('/matieres'), api('/classes')]); return [{ n: 'enseignant_id', l: 'Enseignant', t: 'select', req: 1, num: 1, opts: opt(e, 'id', x => `${x.prenom} ${x.nom}`) }, { n: 'matiere_id', l: 'Matière', t: 'select', req: 1, num: 1, opts: opt(m, 'id', 'nom') }, { n: 'classe_id', l: 'Classe', t: 'select', req: 1, num: 1, opts: opt(c, 'id', classeLbl) }]; } },
    eleves: { titre: 'Élèves', path: '/eleves', roles: ['admin', 'comptable', 'enseignant'], readOnly: ['enseignant'], search: true, cols: [['matricule', 'Matricule'], ['nom', 'Nom'], ['prenom', 'Prénom'], ['classe_nom', 'Classe'], ['statut', 'Statut']],
      fields: async () => { const [c, u] = await Promise.all([api('/classes'), api('/users?role=parent').catch(() => [])]); return [{ n: 'nom', l: 'Nom', req: 1 }, { n: 'prenom', l: 'Prénom', req: 1 }, { n: 'matricule', l: 'Matricule (auto si vide)' }, { n: 'date_naissance', l: 'Date de naissance', t: 'date' }, { n: 'sexe', l: 'Sexe', t: 'select', opts: [{ v: 'M', l: 'Masculin' }, { v: 'F', l: 'Féminin' }] }, { n: 'classe_id', l: 'Classe', t: 'select', num: 1, opts: opt(c, 'id', x => `${classeLbl(x)} (${x.effectif}/${x.capacite_max})`) }, { n: 'parent_user_id', l: 'Compte parent', t: 'select', num: 1, opts: opt(u, 'id', x => `${x.prenom} ${x.nom} (${x.email})`) }, { n: 'tuteur_nom', l: 'Parent / tuteur' }, { n: 'tuteur_telephone', l: 'Téléphone' }, { n: 'adresse', l: 'Adresse' }, { n: 'antecedents_medicaux', l: 'Antécédents médicaux', t: 'textarea' }]; } },
    creneaux: { titre: 'Emploi du temps (créneaux)', path: '/creneaux', roles: ['admin'], cols: [['jour', 'Jour', r => JOURS[r.jour]], ['heure_debut', 'Début'], ['heure_fin', 'Fin'], ['classe_nom', 'Classe'], ['matiere_nom', 'Matière'], ['enseignant_nom', 'Enseignant'], ['salle_nom', 'Salle']],
      fields: async () => { const [c, m, e, s] = await Promise.all([api('/classes'), api('/matieres'), api('/enseignants'), api('/salles')]); return [{ n: 'classe_id', l: 'Classe', t: 'select', req: 1, num: 1, opts: opt(c, 'id', classeLbl) }, { n: 'matiere_id', l: 'Matière', t: 'select', req: 1, num: 1, opts: opt(m, 'id', 'nom') }, { n: 'enseignant_id', l: 'Enseignant', t: 'select', req: 1, num: 1, opts: opt(e, 'id', x => `${x.prenom} ${x.nom}`) }, { n: 'salle_id', l: 'Salle', t: 'select', num: 1, opts: opt(s, 'id', 'nom') }, { n: 'jour', l: 'Jour', t: 'select', req: 1, num: 1, empty: false, opts: [1, 2, 3, 4, 5, 6].map(i => ({ v: i, l: JOURS[i] })) }, { n: 'heure_debut', l: 'Début', t: 'time', req: 1 }, { n: 'heure_fin', l: 'Fin', t: 'time', req: 1 }]; } },
    evaluations: { titre: 'Évaluations', path: '/evaluations', roles: ['admin', 'enseignant'], cols: [['titre', 'Titre'], ['type', 'Type'], ['trimestre', 'Trim.'], ['classe_nom', 'Classe'], ['matiere_nom', 'Matière'], ['bareme', 'Barème']],
      fields: async () => { const [c, m] = await Promise.all([api('/classes'), api('/matieres')]); return [{ n: 'titre', l: 'Titre', req: 1 }, { n: 'type', l: 'Type', t: 'select', empty: false, opts: [{ v: 'controle', l: 'Contrôle continu' }, { v: 'examen', l: 'Examen trimestriel' }] }, { n: 'trimestre', l: 'Trimestre', t: 'select', req: 1, num: 1, empty: false, opts: [1, 2, 3].map(i => ({ v: i, l: 'Trimestre ' + i })) }, { n: 'classe_id', l: 'Classe', t: 'select', req: 1, num: 1, opts: opt(c, 'id', classeLbl) }, { n: 'matiere_id', l: 'Matière', t: 'select', req: 1, num: 1, opts: opt(m, 'id', 'nom') }, { n: 'date', l: 'Date', t: 'date' }, { n: 'bareme', l: 'Barème', t: 'number', def: 20, min: 1 }]; } },
    notes: { titre: 'Notes', path: '/notes', roles: ['admin', 'enseignant'], cols: [['eleve_nom', 'Élève'], ['evaluation_titre', 'Évaluation'], ['valeur', 'Note', r => `${r.valeur} / ${r.bareme}`], ['commentaire', 'Commentaire']],
      fields: async () => { const [e, el] = await Promise.all([api('/evaluations'), api('/eleves')]); return [{ n: 'evaluation_id', l: 'Évaluation', t: 'select', req: 1, num: 1, opts: opt(e, 'id', x => `${x.titre} - ${x.classe_nom} (/${x.bareme})`) }, { n: 'eleve_id', l: 'Élève', t: 'select', req: 1, num: 1, opts: opt(el, 'id', x => `${x.prenom} ${x.nom} (${x.classe_nom || '-'})`) }, { n: 'valeur', l: 'Note', t: 'number', step: '0.25', min: 0, req: 1 }, { n: 'commentaire', l: 'Commentaire' }]; } },
    absences: { titre: 'Absences', path: '/absences', roles: ['admin', 'enseignant'], cols: [['eleve_nom', 'Élève'], ['date', 'Date'], ['motif', 'Motif'], ['justifiee', 'Justifiée', r => r.justifiee ? '<span class="badge ok">Oui</span>' : '<span class="badge warn">Non</span>'], ['justification', 'Justification']],
      fields: async () => { const el = await api('/eleves'); return [{ n: 'eleve_id', l: 'Élève', t: 'select', req: 1, num: 1, opts: opt(el, 'id', x => `${x.prenom} ${x.nom}`) }, { n: 'date', l: 'Date', t: 'date', req: 1 }, { n: 'motif', l: 'Motif' }, { n: 'justifiee', l: 'Justifiée', t: 'checkbox' }, { n: 'justification', l: 'Justification', t: 'textarea' }]; } },
    grille_tarifaire: { titre: 'Grille tarifaire', path: '/grille_tarifaire', roles: ['admin', 'comptable'], cols: [['libelle', 'Libellé'], ['type', 'Type'], ['montant', 'Montant', r => money(r.montant)], ['niveau', 'Niveau'], ['echeance', 'Échéance']],
      fields: () => [{ n: 'libelle', l: 'Libellé', req: 1 }, { n: 'type', l: 'Type', t: 'select', empty: false, opts: [{ v: 'inscription', l: 'Inscription' }, { v: 'scolarite', l: 'Scolarité' }, { v: 'autre', l: 'Autre' }] }, { n: 'montant', l: 'Montant (TND)', t: 'number', step: '0.001', min: 0, req: 1 }, { n: 'niveau', l: 'Niveau', t: 'select', empty: false, opts: ['Tous', 'CP', 'CE1', 'CE2', 'CM1', 'CM2'].map(x => ({ v: x, l: x })) }, { n: 'echeance', l: 'Échéance', t: 'date' }] }
  };

  // ------------------------------------------------------------------ vue CRUD générique
  async function viewCrud(key) {
    const E = ENTS[key]; const ro = (E.readOnly || []).includes(S.user.role);
    const rows = await api(E.path);
    let q = '';
    const draw = () => {
      const list = q ? rows.filter(r => JSON.stringify(r).toLowerCase().includes(q.toLowerCase())) : rows;
      $('#tbody').innerHTML = list.length ? list.map(r => `<tr>${E.cols.map(c => `<td data-l="${esc(c[1])}">${c[2] ? c[2](r) : esc(r[c[0]] ?? '')}</td>`).join('')}${ro ? '' : `<td class="act"><button class="btn s" data-e="${r.id}" aria-label="Modifier">Modifier</button> <button class="btn s d" data-d="${r.id}" aria-label="Supprimer">Supprimer</button></td>`}</tr>`).join('') : `<tr><td colspan="${E.cols.length + 1}" class="empty">Aucun enregistrement.</td></tr>`;
    };
    setMain(`<div class="bar"><h1 class="grow">${E.titre}</h1>${E.search ? '<input id="q" type="search" placeholder="Rechercher..." style="max-width:240px" aria-label="Rechercher">' : ''}${key === 'eleves' && !ro ? '<button class="btn" id="imp">Importer CSV</button><button class="btn" id="exp">Exporter CSV</button>' : ''}${ro ? '' : '<button class="btn p" id="add">+ Ajouter</button>'}</div>
      <div class="card tw"><table class="resp"><thead><tr>${E.cols.map(c => `<th>${c[1]}</th>`).join('')}${ro ? '' : '<th></th>'}</tr></thead><tbody id="tbody"></tbody></table></div>`);
    draw();
    const edit = async (rec) => {
      const fs = await E.fields(); const m = modal(rec ? 'Modifier' : 'Ajouter', formHtml(fs, rec), { onOk: async bg => {
        const body = readForm(bg, fs); await api(rec ? `${E.path}/${rec.id}` : E.path, { method: rec ? 'PUT' : 'POST', body }); toast(rec ? 'Modifié' : 'Ajouté'); route();
      } });
    };
    if (!ro) {
      $('#add').onclick = () => edit(null).catch(e => toast(e.message));
      $('#tbody').onclick = async ev => {
        const b = ev.target.closest('button'); if (!b) return;
        if (b.dataset.e) edit(rows.find(r => r.id == b.dataset.e)).catch(e => toast(e.message));
        if (b.dataset.d) {
          if (!await confirmer('Supprimer cet enregistrement ? (suppression logique, l\'historique est conservé)', 'Supprimer')) return;
          try { await api(`${E.path}/${b.dataset.d}`, { method: 'DELETE' }); toast('Supprimé'); route(); }
          catch (e) { if (e.status === 409 && e.data && e.data.confirmable) { if (await confirmer(e.message + ' Confirmer la suppression ?', 'Supprimer quand même')) { await api(`${E.path}/${b.dataset.d}?confirm=1`, { method: 'DELETE' }); toast('Supprimé'); route(); } } else modal('Suppression impossible', `<p>${esc(e.message)}</p>`, { cancel: 'Fermer' }); }
        }
      };
    }
    if (E.search) $('#q').oninput = e => { q = e.target.value; draw(); };
    if (key === 'eleves' && !ro) {
      $('#exp').onclick = () => download('/api/eleves-export.csv', 'eleves.csv');
      $('#imp').onclick = () => modal('Importer des élèves (CSV)', `<p class="muted">Colonnes : <code>matricule, nom, prenom, date_naissance, sexe, niveau, section, adresse, tuteur_nom, tuteur_telephone</code> (nom et prenom obligatoires). Séparateur , ou ;</p><input type="file" id="csvf" accept=".csv,text/csv">`, { ok: 'Importer', onOk: async bg => {
        const f = bg.querySelector('#csvf').files[0]; if (!f) throw new Error('Choisissez un fichier'); const r = await api('/eleves-import', { method: 'POST', body: { csv: await f.text() } });
        toast(`${r.cree} créé(s), ${r.ignores} ignoré(s)${r.erreurs.length ? ', ' + r.erreurs.length + ' erreur(s)' : ''}`); route(); } });
    }
  }

  // ------------------------------------------------------------------ tableau de bord
  async function viewHome() {
    if (S.user.role === 'super_admin' && !S.ecole) return viewEcoles();
    const d = await api('/dashboard'); const u = S.user; const r = effRole();
    let h = `<h1>Bonjour ${esc(u.prenom)} 👋</h1><p class="muted">${esc(d.ecole || (S.ecole ? S.ecole.nom : S.info.ecole))} · Année ${esc(d.annee)} · ${ROLES[u.role]}</p>`;
    if (['admin', 'comptable'].includes(r)) {
      h += `<div class="grid g4" style="margin:16px 0"><div class="stat hl"><div class="n">${d.eleves}</div><div class="l">Élèves inscrits</div></div><div class="stat"><div class="n">${d.classes}</div><div class="l">Classes</div></div><div class="stat"><div class="n">${money(d.encaisse)}</div><div class="l">Encaissé</div></div><div class="stat"><div class="n" style="color:var(--bad)">${money(d.impayes)}</div><div class="l">Impayés (${d.nb_impayes} élèves)</div></div></div>`;
      if (d.pre_inscriptions) h += `<div class="card"><b>${d.pre_inscriptions} pré-inscription(s) en attente</b> <a class="btn s p" href="#/inscriptions">Traiter</a></div>`;
    } else if (r === 'enseignant') h += `<div class="grid g3" style="margin:16px 0"><div class="stat hl"><div class="n">${d.classes}</div><div class="l">Mes classes</div></div><div class="stat"><div class="n">${d.devoirs}</div><div class="l">Devoirs publiés</div></div></div>`;
    else {
      const kids = await api('/mes-enfants'); h += `<div class="grid g2" style="margin:16px 0">${kids.map(k => `<div class="card"><h2>${esc(k.prenom)} ${esc(k.nom)}</h2><p class="muted">${esc(k.classe_nom || 'Sans classe')} · ${esc(k.matricule)}</p>${k.finance ? `<p>Solde à payer : <b style="color:${k.finance.solde > 0 ? 'var(--bad)' : 'var(--ok)'}">${money(k.finance.solde)}</b></p>` : ''}</div>`).join('') || '<div class="card empty">Aucun élève rattaché à votre compte.</div>'}</div>`;
    }
    const an = await api('/annonces'); h += `<div class="card"><h2>📣 Annonces</h2>${an.length ? an.slice(0, 5).map(a => `<div class="msg"><b>${esc(a.objet)}</b><div class="muted">${fdate(a.sent_at)} · ${esc(a.expediteur_nom)}</div><div>${esc(a.corps)}</div></div>`).join('') : '<div class="empty">Aucune annonce.</div>'}</div>`;
    setMain(h);
  }

  // ------------------------------------------------------------------ inscriptions
  async function viewInscriptions() {
    const [rows, cl] = await Promise.all([api('/pre_inscriptions'), api('/classes')]);
    const lbl = { en_attente: 'warn', validee: 'ok', refusee: 'bad' };
    const pubUrl = S.ecole && S.ecole.slug ? `#/pre-inscription?ecole=${encodeURIComponent(S.ecole.slug)}` : '#/pre-inscription';
    setMain(`<div class="bar"><h1 class="grow">Inscriptions</h1><a class="btn" href="${pubUrl}" target="_blank">Formulaire public ↗</a></div><div class="card tw"><table class="resp"><thead><tr><th>Élève</th><th>Niveau</th><th>Parent</th><th>Contact</th><th>Statut</th><th></th></tr></thead><tbody>
      ${rows.map(r => `<tr><td data-l="Élève">${esc(r.eleve_prenom)} ${esc(r.eleve_nom)}<div class="muted">${esc(r.date_naissance || '')}</div></td><td data-l="Niveau">${esc(r.niveau_souhaite || '-')}</td><td data-l="Parent">${esc(r.parent_nom)}</td><td data-l="Contact">${esc(r.parent_email)}<div class="muted">${esc(r.parent_telephone || '')}</div></td><td data-l="Statut"><span class="badge ${lbl[r.statut]}">${r.statut.replace('_', ' ')}</span></td>
      <td class="act">${r.statut === 'en_attente' ? `<button class="btn s p" data-v="${r.id}">Valider</button> <button class="btn s d" data-r="${r.id}">Refuser</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Aucune pré-inscription.</td></tr>'}</tbody></table></div>`);
    document.querySelector('tbody').onclick = ev => {
      const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.v) modal('Valider la pré-inscription', `<p class="muted">Un dossier élève et un compte parent seront créés. Laissez la classe vide pour une affectation automatique selon le niveau.</p><label for="cid">Classe</label><select id="cid"><option value="">Affectation automatique</option>${cl.map(c => `<option value="${c.id}">${classeLbl(c)} (${c.effectif}/${c.capacite_max})</option>`).join('')}</select>`, { ok: 'Valider', onOk: async bg => {
        const v = bg.querySelector('#cid').value; const r = await api(`/pre_inscriptions/${b.dataset.v}/valider`, { method: 'POST', body: { classe_id: v ? Number(v) : undefined } }); route();
        modal('Inscription validée', `<p>Matricule : <b>${esc(r.matricule)}</b></p>${r.mot_de_passe_temporaire ? `<p>Compte parent créé. Mot de passe temporaire : <code>${esc(r.mot_de_passe_temporaire)}</code><br><span class="muted">À communiquer au parent (changement obligatoire à la première connexion).</span></p>` : '<p>Compte parent existant rattaché.</p>'}${r.classe_id ? '' : '<p class="badge warn">Aucune classe disponible : à affecter manuellement.</p>'}`, { cancel: 'Fermer' });
      } });
      if (b.dataset.r) modal('Refuser', '<label for="mo">Motif</label><textarea id="mo"></textarea>', { ok: 'Refuser', onOk: async bg => { await api(`/pre_inscriptions/${b.dataset.r}/refuser`, { method: 'POST', body: { motif: bg.querySelector('#mo').value } }); route(); } });
    };
  }

  // ------------------------------------------------------------------ finances
  async function viewFinance() {
    const [pay, imp, el] = await Promise.all([api('/paiements'), api('/impayes'), api('/eleves')]);
    setMain(`<div class="bar"><h1 class="grow">Paiements</h1><button class="btn" id="rel">Relancer les impayés</button><button class="btn" id="csv">Export comptable</button><button class="btn p" id="add">+ Enregistrer un paiement</button></div>
      <div class="grid g3" style="margin-bottom:16px"><div class="stat hl"><div class="n">${money(pay.reduce((s, p) => s + p.montant, 0))}</div><div class="l">Total encaissé</div></div><div class="stat"><div class="n" style="color:var(--bad)">${money(imp.reduce((s, x) => s + x.solde, 0))}</div><div class="l">Impayés</div></div><div class="stat"><div class="n">${imp.length}</div><div class="l">Élèves avec solde dû</div></div></div>
      <div class="card"><h2>Historique</h2><div class="tw"><table class="resp"><thead><tr><th>Reçu</th><th>Date</th><th>Élève</th><th>Montant</th><th>Mode</th><th>Solde après</th><th></th></tr></thead><tbody>${pay.map(p => `<tr><td data-l="Reçu">${esc(p.numero_recu)}</td><td data-l="Date">${esc(p.date)}</td><td data-l="Élève">${esc(p.eleve_nom)}</td><td data-l="Montant"><b>${money(p.montant)}</b></td><td data-l="Mode">${MODES[p.mode]}</td><td data-l="Solde">${money(p.solde_apres)}</td><td class="act"><button class="btn s" data-pdf="${p.id}">Reçu PDF</button> <button class="btn s" data-e="${p.id}">Modifier</button> <button class="btn s d" data-d="${p.id}">Supprimer</button></td></tr>`).join('') || '<tr><td colspan="7" class="empty">Aucun paiement.</td></tr>'}</tbody></table></div></div>
      <div class="card"><h2>Impayés</h2><div class="tw"><table class="resp"><thead><tr><th>Élève</th><th>Dû</th><th>Payé</th><th>Solde</th></tr></thead><tbody>${imp.map(x => `<tr><td data-l="Élève">${esc(x.prenom)} ${esc(x.nom)}</td><td data-l="Dû">${money(x.du)}</td><td data-l="Payé">${money(x.paye)}</td><td data-l="Solde"><span class="badge bad">${money(x.solde)}</span></td></tr>`).join('') || '<tr><td colspan="4" class="empty">Aucun impayé 🎉</td></tr>'}</tbody></table></div></div>`);
    const form = (p) => { const fs = [{ n: 'eleve_id', l: 'Élève', t: 'select', req: 1, num: 1, opts: opt(el, 'id', x => `${x.prenom} ${x.nom} (${x.matricule})`) }, { n: 'montant', l: 'Montant (TND)', t: 'number', step: '0.001', min: 0.001, req: 1 }, { n: 'date', l: 'Date', t: 'date', def: new Date().toISOString().slice(0, 10) }, { n: 'mode', l: 'Mode', t: 'select', req: 1, empty: false, opts: Object.entries(MODES).map(([v, l]) => ({ v, l })) }, { n: 'reference', l: 'Référence' }, { n: 'libelle', l: 'Libellé', def: 'Frais de scolarité' }];
      const f2 = p ? fs.filter(f => f.n !== 'eleve_id') : fs;
      modal(p ? 'Modifier le paiement' : 'Enregistrer un paiement', formHtml(f2, p) + (p ? '' : '<p class="muted">Un reçu PDF est généré et un message est envoyé automatiquement au parent.</p>'), { onOk: async bg => {
        const b = readForm(bg, f2); const r = await api(p ? `/paiements/${p.id}` : '/paiements', { method: p ? 'PUT' : 'POST', body: b }); toast(p ? 'Modifié' : `Paiement ${r.numero_recu} enregistré, parent notifié`); route(); } }); };
    $('#add').onclick = () => form(null);
    $('#csv').onclick = () => download('/api/export/paiements.csv', 'paiements.csv');
    $('#rel').onclick = async () => { if (await confirmer('Envoyer un rappel à tous les parents ayant un solde dû ?', 'Envoyer')) { const r = await api('/impayes/relancer', { method: 'POST', body: {} }); toast(`${r.relances} relance(s) envoyée(s)`); } };
    document.querySelector('tbody').onclick = async ev => { const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.pdf) download(`/api/paiements/${b.dataset.pdf}/recu.pdf`, null);
      if (b.dataset.e) form(pay.find(p => p.id == b.dataset.e));
      if (b.dataset.d && await confirmer('Supprimer ce paiement ? Le solde de l\'élève sera recalculé.', 'Supprimer')) { await api(`/paiements/${b.dataset.d}`, { method: 'DELETE' }); route(); } };
  }

  // ------------------------------------------------------------------ notes / bulletins (parent, élève, admin)
  async function viewBulletins() {
    let kids; if (['parent', 'eleve'].includes(S.user.role)) kids = await api('/mes-enfants'); else kids = (await api('/eleves')).map(e => ({ ...e, classe_nom: e.classe_nom }));
    setMain(`<h1>Notes et bulletins</h1><div class="bar"><select id="k" aria-label="Élève" style="max-width:300px">${kids.map(k => `<option value="${k.id}">${esc(k.prenom)} ${esc(k.nom)}</option>`).join('')}</select><div class="tabs" role="tablist" id="tr">${[0, 1, 2, 3].map(t => `<button role="tab" data-t="${t}" aria-selected="${t === 1}">${t ? 'Trimestre ' + t : 'Année'}</button>`).join('')}</div></div><div id="res"></div>`);
    let t = 1; const load = async () => { const id = $('#k').value; if (!id) { $('#res').innerHTML = '<div class="card empty">Aucun élève.</div>'; return; }
      const m = await api(`/eleves/${id}/moyennes?trimestre=${t}`);
      $('#res').innerHTML = `<div class="grid g3" style="margin-bottom:16px"><div class="stat hl"><div class="n">${m.moyenne_generale === null ? '-' : m.moyenne_generale.toFixed(2)}</div><div class="l">Moyenne générale / 20</div></div><div class="stat"><div class="n">${m.rang ? m.rang + ' / ' + m.effectif : '-'}</div><div class="l">Rang dans la classe</div></div>${S.user.role !== 'eleve' && t ? `<div class="stat"><button class="btn p" id="bpdf">⬇ Bulletin PDF</button><div class="l" style="margin-top:8px">Trimestre ${t}</div></div>` : ''}</div>
      <div class="card tw"><table class="resp"><thead><tr><th>Matière</th><th>Coef.</th><th>Moyenne /20</th><th>Notes</th></tr></thead><tbody>${m.lignes.map(l => `<tr><td data-l="Matière">${esc(l.matiere)}</td><td data-l="Coef.">${l.coefficient}</td><td data-l="Moyenne"><b>${l.moyenne === null ? '-' : l.moyenne.toFixed(2)}</b> ${l.moyenne !== null ? `<span class="badge ${l.moyenne >= 10 ? 'ok' : 'bad'}">${l.moyenne >= 10 ? 'Validé' : 'Insuffisant'}</span>` : ''}</td><td data-l="Notes">${l.nb_notes}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Aucune note pour cette période.</td></tr>'}</tbody></table></div>`;
      const bp = $('#bpdf'); if (bp) bp.onclick = () => download(`/api/eleves/${id}/bulletin.pdf?trimestre=${t}`, null); };
    $('#k').onchange = load; $('#tr').onclick = e => { const b = e.target.closest('button'); if (!b) return; t = +b.dataset.t; document.querySelectorAll('#tr button').forEach(x => x.setAttribute('aria-selected', x === b)); load(); }; load();
  }

  // ------------------------------------------------------------------ absences (parent)
  async function viewAbsences() {
    const rows = await api('/mes-absences'); const parent = S.user.role === 'parent';
    setMain(`<h1>Absences</h1><div class="card tw"><table class="resp"><thead><tr><th>Élève</th><th>Date</th><th>Motif</th><th>Statut</th><th></th></tr></thead><tbody>${rows.map(a => `<tr><td data-l="Élève">${esc(a.eleve_nom)}</td><td data-l="Date">${esc(a.date)}</td><td data-l="Motif">${esc(a.motif || '-')}</td><td data-l="Statut">${a.justifiee ? '<span class="badge ok">Justifiée</span>' : '<span class="badge warn">Non justifiée</span>'}<div class="muted">${esc(a.justification || '')}</div></td><td class="act">${parent && !a.justifiee ? `<button class="btn s p" data-j="${a.id}">Justifier</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">Aucune absence 👍</td></tr>'}</tbody></table></div>`);
    document.querySelector('tbody').onclick = ev => { const b = ev.target.closest('[data-j]'); if (b) modal('Justifier l\'absence', '<label for="ju">Justification</label><textarea id="ju" required></textarea>', { ok: 'Envoyer', onOk: async bg => { await api(`/absences/${b.dataset.j}/justifier`, { method: 'POST', body: { justification: bg.querySelector('#ju').value } }); toast('Absence justifiée'); route(); } }); };
  }

  // ------------------------------------------------------------------ emploi du temps (calendrier)
  async function viewEdt() {
    const rows = await api('/mon-emploi-du-temps'); const cls = [...new Set(rows.map(r => r.classe_nom))];
    const heures = [...new Set(rows.map(r => r.heure_debut + '-' + r.heure_fin))].sort();
    let mode = 'semaine', jour = Math.min(Math.max(new Date().getDay(), 1), 6), classe = cls[0];
    const draw = () => {
      const data = rows.filter(r => r.classe_nom === classe || !classe);
      let g;
      if (mode === 'semaine') g = `<div class="cal"><div></div>${[1, 2, 3, 4, 5, 6].map(j => `<div class="h">${JOURS[j]}</div>`).join('')}${heures.map(h => `<div class="t">${h.replace('-', '<br>')}</div>${[1, 2, 3, 4, 5, 6].map(j => `<div>${data.filter(r => r.jour === j && r.heure_debut + '-' + r.heure_fin === h).map(r => `<div class="slot"><b>${esc(r.matiere_nom)}</b>${esc(r.enseignant_nom)}<br>${esc(r.salle_nom || '')}${S.user.role === 'enseignant' ? ' · ' + esc(r.classe_nom) : ''}</div>`).join('')}</div>`).join('')}`).join('')}</div>`;
      else g = `<div>${data.filter(r => r.jour === jour).map(r => `<div class="slot" style="font-size:.9rem"><b>${r.heure_debut} - ${r.heure_fin} · ${esc(r.matiere_nom)}</b>${esc(r.enseignant_nom)} · ${esc(r.salle_nom || 'Salle à définir')}</div>`).join('') || '<div class="empty">Aucun cours ce jour.</div>'}</div>`;
      $('#cal').innerHTML = g;
    };
    setMain(`<div class="bar"><h1 class="grow">Emploi du temps</h1>${cls.length > 1 ? `<select id="cs" aria-label="Classe" style="max-width:180px">${cls.map(c => `<option>${esc(c)}</option>`).join('')}</select>` : ''}<div class="tabs" id="md" style="margin:0"><button data-m="semaine" aria-selected="true">Semaine</button><button data-m="jour" aria-selected="false">Jour</button></div><select id="js" aria-label="Jour" style="max-width:140px" hidden>${[1, 2, 3, 4, 5, 6].map(j => `<option value="${j}" ${j === jour ? 'selected' : ''}>${JOURS[j]}</option>`).join('')}</select></div><div class="card" id="cal" style="overflow-x:auto"></div>`);
    draw(); const cs = $('#cs'); if (cs) cs.onchange = () => { classe = cs.value; draw(); };
    $('#md').onclick = e => { const b = e.target.closest('button'); if (!b) return; mode = b.dataset.m; document.querySelectorAll('#md button').forEach(x => x.setAttribute('aria-selected', x === b)); $('#js').hidden = mode !== 'jour'; draw(); };
    $('#js').onchange = e => { jour = +e.target.value; draw(); };
  }

  // ------------------------------------------------------------------ devoirs
  async function uploadFile(file) {
    if (file.size > 9 * 1024 * 1024) throw new Error('Fichier supérieur à 9 Mo');
    const data = await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = ko; r.readAsDataURL(file); });
    return api('/upload', { method: 'POST', body: { nom: file.name, data } });
  }
  const dlf = (f, n) => `<a href="#" data-f="${esc(f)}" data-n="${esc(n || 'fichier')}">📎 ${esc(n || 'fichier')}</a>`;
  document.addEventListener('click', e => { const a = e.target.closest('a[data-f]'); if (a) { e.preventDefault(); download(`/api/fichiers/${a.dataset.f}?nom=${encodeURIComponent(a.dataset.n)}`, a.dataset.n); } });

  async function viewDevoirs() {
    const u = S.user;
    if (['parent', 'eleve'].includes(u.role)) {
      const rows = await api('/mes-devoirs'); const col = { 'à rendre': 'warn', rendu: 'ok', 'en retard': 'bad', noté: 'ok', 'non rendu': 'bad' };
      setMain(`<h1>Devoirs</h1>${rows.map(d => `<div class="card"><div class="bar"><h2 class="grow" style="margin:0">${esc(d.titre)}</h2><span class="badge ${col[d.statut]}">${d.statut}</span></div><p class="muted">${esc(d.matiere_nom)} · à rendre le <b>${esc(d.date_remise)}</b>${u.role === 'parent' ? ' · ' + esc(d.eleve_nom) : ''}</p><p>${esc(d.description || '')}</p>${d.piece_jointe ? `<p>${dlf(d.piece_jointe, d.piece_jointe_nom)}</p>` : ''}
        ${d.depot ? `<div class="msg">Dépôt du ${fdate(d.depot.date_depot)} : ${d.depot.fichiers.map(f => dlf(f.fichier, f.nom)).join(' ')}${d.depot.note !== null ? `<br><b>Note : ${d.depot.note} / ${d.bareme}</b>${d.depot.commentaire ? `<br>« ${esc(d.depot.commentaire)} »` : ''}` : ''}</div>` : ''}
        ${d.correction ? `<p>✅ Correction : ${dlf(d.correction.fichier, d.correction.nom)}</p>` : ''}
        ${u.role === 'eleve' ? `<button class="btn p s" data-dep="${d.devoir_id}">${d.depot ? 'Remplacer mon dépôt' : 'Déposer mon travail'}</button>` : ''}${u.role === 'parent' && d.depot && !d.depot.vu_parent ? `<button class="btn s" data-vu="${d.depot.id}">Marquer comme vu</button>` : (d.depot && d.depot.vu_parent ? '<span class="badge ok">Vu</span>' : '')}</div>`).join('') || '<div class="card empty">Aucun devoir.</div>'}`);
      $('#main').onclick = async ev => { const b = ev.target.closest('button'); if (!b) return;
        if (b.dataset.vu) { await api(`/depots/${b.dataset.vu}/vu`, { method: 'POST', body: {} }); route(); }
        if (b.dataset.dep) modal('Déposer mon travail', '<label for="fs">Fichiers (PDF, images, documents)</label><input id="fs" type="file" multiple><label for="cm">Commentaire</label><textarea id="cm"></textarea>', { ok: 'Déposer', onOk: async bg => {
          const fl = [...bg.querySelector('#fs').files]; if (!fl.length) throw new Error('Choisissez au moins un fichier'); const up = []; for (const f of fl) { const r = await uploadFile(f); up.push({ fichier: r.fichier, nom: r.nom }); }
          const r = await api(`/devoirs/${b.dataset.dep}/deposer`, { method: 'POST', body: { fichiers: up, commentaire: bg.querySelector('#cm').value } }); toast(r.en_retard ? 'Déposé (en retard)' : 'Travail déposé'); route(); } }); };
      return;
    }
    // enseignant / admin
    const [rows, cl, mt] = await Promise.all([api('/devoirs'), api('/classes'), api('/matieres')]);
    setMain(`<div class="bar"><h1 class="grow">Devoirs</h1><button class="btn p" id="add">+ Nouveau devoir</button></div>${rows.map(d => `<div class="card"><div class="bar"><h2 class="grow" style="margin:0">${esc(d.titre)}</h2><span class="badge">${d.nb_depots} dépôt(s)</span></div><p class="muted">${esc(d.matiere_nom)} · ${esc(d.classe_nom)} · remise le ${esc(d.date_remise)} · barème /${d.bareme}</p><p>${esc(d.description || '')}</p>${d.piece_jointe ? `<p>${dlf(d.piece_jointe, d.piece_jointe_nom)}</p>` : ''}
      <div class="pill"><button class="btn s" data-dp="${d.id}">Voir les dépôts</button><button class="btn s" data-co="${d.id}">${d.correction_fichier ? 'Remplacer la correction' : 'Publier la correction'}</button><button class="btn s d" data-del="${d.id}">Supprimer</button></div></div>`).join('') || '<div class="card empty">Aucun devoir.</div>'}`);
    $('#add').onclick = () => { const fs = [{ n: 'titre', l: 'Titre', req: 1 }, { n: 'matiere_id', l: 'Matière', t: 'select', req: 1, num: 1, opts: opt(mt, 'id', 'nom') }, { n: 'classe_id', l: 'Classe', t: 'select', req: 1, num: 1, opts: opt(cl, 'id', classeLbl) }, { n: 'date_remise', l: 'Date de remise', t: 'date', req: 1 }, { n: 'bareme', l: 'Barème', t: 'number', def: 20, min: 1 }, { n: 'description', l: 'Description', t: 'textarea' }];
      modal('Nouveau devoir', formHtml(fs) + '<label for="pj">Pièce jointe (optionnel)</label><input type="file" id="pj">', { onOk: async bg => { const b = readForm(bg, fs); const f = bg.querySelector('#pj').files[0]; if (f) { const r = await uploadFile(f); b.piece_jointe = r.fichier; b.piece_jointe_nom = r.nom; } await api('/devoirs', { method: 'POST', body: b }); toast('Devoir publié, élèves et parents notifiés'); route(); } }); };
    $('#main').onclick = async ev => { const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.del) { if (!await confirmer('Supprimer ce devoir ?', 'Supprimer')) return; try { await api(`/devoirs/${b.dataset.del}`, { method: 'DELETE' }); route(); } catch (e) { if (e.status === 409 && await confirmer(e.message + ' Confirmer ?', 'Supprimer quand même')) { await api(`/devoirs/${b.dataset.del}?confirm=1`, { method: 'DELETE' }); route(); } else if (e.status !== 409) toast(e.message); } }
      if (b.dataset.co) modal('Publier la correction', '<p class="muted">Visible par les élèves et parents après la date de remise.</p><input type="file" id="cf">', { ok: 'Publier', onOk: async bg => { const f = bg.querySelector('#cf').files[0]; if (!f) throw new Error('Choisissez un fichier'); const r = await uploadFile(f); await api(`/devoirs/${b.dataset.co}/correction`, { method: 'POST', body: { fichier: r.fichier, nom: r.nom } }); toast('Correction publiée'); route(); } });
      if (b.dataset.dp) { const dep = await api(`/devoirs/${b.dataset.dp}/depots`); const dv = rows.find(r => r.id == b.dataset.dp);
        const m = modal('Dépôts : ' + dv.titre, `<div class="tw"><table><thead><tr><th>Élève</th><th>Statut</th><th>Fichiers</th><th>Note</th><th></th></tr></thead><tbody>${dep.map(x => `<tr><td>${esc(x.eleve_nom)}</td><td><span class="badge ${x.statut === 'rendu' ? 'ok' : x.statut === 'en retard' ? 'warn' : 'bad'}">${x.statut}</span></td><td>${x.depot ? x.depot.fichiers.map(f => dlf(f.fichier, f.nom)).join('<br>') : ''}</td><td>${x.depot && x.depot.note !== null ? `${x.depot.note}/${dv.bareme}` : ''}</td><td>${x.depot ? `<button class="btn s p" data-n="${x.depot.id}" data-v="${x.depot.note ?? ''}" data-c="${esc(x.depot.commentaire_enseignant || '')}">Noter</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`, { wide: true, cancel: 'Fermer' });
        m.bg.onclick = ev2 => { const nb = ev2.target.closest('[data-n]'); if (!nb || nb.tagName !== 'BUTTON') return; modal('Noter le travail', `<label for="nn">Note (sur ${dv.bareme})</label><input id="nn" type="number" step="0.25" min="0" max="${dv.bareme}" value="${nb.dataset.v}"><label for="nc">Commentaire</label><textarea id="nc">${esc(nb.dataset.c)}</textarea><label><input type="checkbox" id="np" checked> Publier la note (notifie l'élève et le parent)</label>`, { ok: 'Enregistrer', onOk: async bg => { await api(`/depots/${nb.dataset.n}/noter`, { method: 'POST', body: { note: bg.querySelector('#nn').value, commentaire: bg.querySelector('#nc').value, publier: bg.querySelector('#np').checked } }); toast('Note enregistrée'); m.close(); route(); } }); }; }
    };
  }

  // ------------------------------------------------------------------ messagerie
  async function viewMessages() {
    let box = 'reception';
    const render = async () => {
      const rows = await api('/messages?boite=' + box); const nl = rows.filter(r => box === 'reception' && !r.lu_at).length;
      $('#ml').innerHTML = rows.map(m => `<div class="msg ${box === 'reception' && !m.lu_at ? 'unread' : ''}" tabindex="0" role="button" data-id="${m.id}" data-b="${box}"><b>${m.important ? '❗ ' : ''}${esc(m.objet)} ${m.type === 'annonce' ? '<span class="badge">Annonce</span>' : ''}</b><div class="muted">${box === 'reception' ? 'De ' + esc(m.expediteur_nom) : box === 'envoyes' ? 'À ' + esc(m.destinataires_noms || '') : 'Brouillon'} · ${fdate(m.sent_at || m.created_at)}</div><div>${esc(m.corps.slice(0, 120))}${m.corps.length > 120 ? '…' : ''}</div></div>`).join('') || '<div class="empty">Aucun message.</div>';
    };
    setMain(`<div class="bar"><h1 class="grow">Messagerie</h1>${effRole() === 'admin' ? '<button class="btn" id="ann">📣 Annonce</button>' : ''}<button class="btn p" id="new">✉ Nouveau message</button></div>
      <div class="tabs" id="bx" role="tablist">${[['reception', 'Réception'], ['envoyes', 'Envoyés'], ['brouillons', 'Brouillons']].map(([k, l]) => `<button role="tab" data-b="${k}" aria-selected="${k === box}">${l}</button>`).join('')}</div><div id="ml"></div>`);
    await render();
    $('#bx').onclick = async e => { const b = e.target.closest('button'); if (!b) return; box = b.dataset.b; document.querySelectorAll('#bx button').forEach(x => x.setAttribute('aria-selected', x === b)); await render(); };
    const compose = async (opts = {}) => {
      const dest = await api('/messagerie/destinataires'); const sel = new Set((opts.dests || []).map(String));
      const m = modal(opts.titre || 'Nouveau message', `<label for="mo">Destinataires * <span class="muted">(selon vos droits)</span></label><select id="md" multiple size="6">${dest.map(d => `<option value="${d.id}" ${sel.has(String(d.id)) ? 'selected' : ''}>${esc(d.nom)} (${ROLES[d.role]})${d.eleve ? ' - parent de ' + esc(d.eleve) : ''}</option>`).join('')}</select><label for="mo">Objet *</label><input id="mo" value="${esc(opts.objet || '')}"><label for="mc">Message *</label><textarea id="mc">${esc(opts.corps || '')}</textarea><label><input type="checkbox" id="mi" ${opts.important ? 'checked' : ''}> Important (notification e-mail)</label><label for="mf">Pièce jointe</label><input type="file" id="mf"><p class="muted">Un message envoyé ne peut plus être modifié ni supprimé.</p>`,
        { ok: 'Envoyer', wide: true, onOk: async bg => await send(bg, false, opts) });
      const foot = m.bg.querySelector('.foot'); const dr = document.createElement('button'); dr.className = 'btn'; dr.textContent = 'Enregistrer en brouillon'; foot.insertBefore(dr, foot.querySelector('[data-ok]'));
      dr.onclick = async () => { try { await send(m.bg, true, opts); m.close(); } catch (e) { const er = m.bg.querySelector('.err'); er.textContent = e.message; er.hidden = false; } };
    };
    const send = async (bg, brouillon, opts) => {
      const dests = [...bg.querySelector('#md').selectedOptions].map(o => Number(o.value)); const pj = []; const f = bg.querySelector('#mf').files[0]; if (f) { const r = await uploadFile(f); pj.push({ nom: r.nom, url: '/api/fichiers/' + r.fichier, fichier: r.fichier }); }
      const body = { destinataires: dests, objet: bg.querySelector('#mo').value, corps: bg.querySelector('#mc').value, important: bg.querySelector('#mi').checked, pieces_jointes: pj, brouillon, reponse_a: opts.reponse_a };
      if (opts.brouillonId) await api('/messages/' + opts.brouillonId, { method: 'PUT', body: { ...body, envoyer: !brouillon } }); else await api('/messages', { method: 'POST', body });
      toast(brouillon ? 'Brouillon enregistré' : 'Message envoyé'); route();
    };
    $('#new').onclick = () => compose().catch(e => toast(e.message));
    if ($('#ann')) $('#ann').onclick = () => modal('Publier une annonce', `<label for="ao">Objet *</label><input id="ao"><label for="aa">Audience</label><select id="aa"><option value="tous">Tous</option><option value="parents">Parents uniquement</option><option value="enseignants">Enseignants uniquement</option><option value="eleves">Élèves uniquement</option></select><label for="ac">Contenu *</label><textarea id="ac"></textarea><p class="muted">Une annonce publiée est immuable. En cas d'erreur, publiez une annonce corrective.</p>`, { ok: 'Publier', onOk: async bg => { const r = await api('/annonces', { method: 'POST', body: { objet: bg.querySelector('#ao').value, corps: bg.querySelector('#ac').value, audience: bg.querySelector('#aa').value } }); toast(`Annonce envoyée à ${r.destinataires} personne(s)`); route(); } });
    $('#ml').onclick = async ev => { const c = ev.target.closest('.msg'); if (!c) return; const id = c.dataset.id;
      if (c.dataset.b === 'brouillons') { const d = (await api('/messages?boite=brouillons')).find(x => x.id == id); const ids = (d.destinataires_ids || '').split(',').filter(Boolean);
        const m = compose({ titre: 'Brouillon', objet: d.objet, corps: d.corps, dests: ids, important: d.important, brouillonId: d.id }); await m;
        const bg = [...document.querySelectorAll('.modal-bg')].pop(); const del = document.createElement('button'); del.className = 'btn d'; del.textContent = 'Supprimer'; bg.querySelector('.foot').prepend(del); del.onclick = async () => { await api('/messages/' + id, { method: 'DELETE' }); bg.remove(); route(); }; return; }
      const m = await api('/messages/' + id); const fil = await api(`/messages/${id}/fil`).catch(() => [m]);
      const mine = m.expediteur_id === S.user.id;
      const md = modal(m.objet, `<div class="thread">${fil.map(x => `<div class="m ${x.expediteur_id === S.user.id ? 'me' : ''}"><b>${esc(x.expediteur_nom)}</b> <span class="muted">${fdate(x.sent_at)}</span><br>${esc(x.corps)}${x.pieces_jointes.map(p => `<br>${p.fichier ? dlf(p.fichier, p.nom) : p.url ? `<a href="#" data-pdf="${esc(p.url)}">📎 ${esc(p.nom)}</a>` : ''}`).join('')}</div>`).join('')}</div><p class="muted">Historique en lecture seule · accès journalisé</p>`, { wide: true, cancel: 'Fermer' });
      const foot = md.bg.querySelector('.foot'); const rep = document.createElement('button'); rep.className = 'btn p'; rep.textContent = 'Répondre'; foot.appendChild(rep);
      if (!mine) { const hide = document.createElement('button'); hide.className = 'btn d'; hide.textContent = 'Masquer de ma boîte'; foot.prepend(hide); hide.onclick = async () => { await api('/messages/' + id, { method: 'DELETE' }); md.close(); route(); }; }
      md.bg.onclick = e2 => { const a = e2.target.closest('[data-pdf]'); if (a) { e2.preventDefault(); download(a.dataset.pdf, null); } };
      rep.onclick = () => { md.close(); const to = mine ? m.destinataires.map(d => d.id) : [m.expediteur_id]; compose({ titre: 'Répondre', objet: m.objet.startsWith('Re:') ? m.objet : 'Re: ' + m.objet, dests: to, reponse_a: m.id }); };
      if (!mine) { const nl = await api('/messagerie/non-lus'); updateBadges(nl); } };
  }

  // ------------------------------------------------------------------ administration
  async function viewUsers() {
    const rows = await api('/users');
    setMain(`<div class="bar"><h1 class="grow">Comptes utilisateurs</h1><button class="btn p" id="add">+ Nouveau compte</button></div><div class="card tw"><table class="resp"><thead><tr><th>Nom</th><th>E-mail</th><th>Rôle</th><th>Actif</th><th>RGPD</th><th></th></tr></thead><tbody>${rows.map(u => `<tr><td data-l="Nom">${esc(u.prenom)} ${esc(u.nom)}</td><td data-l="E-mail">${esc(u.email)}</td><td data-l="Rôle"><span class="badge">${ROLES[u.role]}</span></td><td data-l="Actif">${u.actif ? '✅' : '⛔'}</td><td data-l="RGPD">${u.consentement_rgpd ? '✅' : '—'}</td><td class="act"><button class="btn s" data-rp="${u.id}">Réinit. mot de passe</button> <button class="btn s" data-tg="${u.id}" data-a="${u.actif}">${u.actif ? 'Désactiver' : 'Activer'}</button> <button class="btn s d" data-er="${u.id}">Effacer (RGPD)</button></td></tr>`).join('')}</tbody></table></div>`);
    $('#add').onclick = () => { const fs = [{ n: 'prenom', l: 'Prénom', req: 1 }, { n: 'nom', l: 'Nom', req: 1 }, { n: 'email', l: 'E-mail', t: 'email', req: 1 }, { n: 'role', l: 'Rôle', t: 'select', req: 1, empty: false, opts: Object.entries(ROLES).filter(([v]) => v !== 'super_admin').map(([v, l]) => ({ v, l })) }, { n: 'telephone', l: 'Téléphone' }];
      modal('Nouveau compte', formHtml(fs), { onOk: async bg => { const r = await api('/users', { method: 'POST', body: readForm(bg, fs) }); route(); modal('Compte créé', `<p>Mot de passe temporaire : <code>${esc(r.mot_de_passe_temporaire)}</code></p><p class="muted">Changement obligatoire à la première connexion. Notez-le : il ne sera plus affiché.</p>`, { cancel: 'Fermer' }); } }); };
    document.querySelector('tbody').onclick = async ev => { const b = ev.target.closest('button'); if (!b) return;
      try {
        if (b.dataset.rp) { const r = await api('/users/' + b.dataset.rp, { method: 'PUT', body: { reset_password: true } }); modal('Mot de passe réinitialisé', `<p><code>${esc(r.mot_de_passe_temporaire)}</code></p>`, { cancel: 'Fermer' }); }
        if (b.dataset.tg) { await api('/users/' + b.dataset.tg, { method: 'PUT', body: { actif: b.dataset.a === '1' ? 0 : 1 } }); route(); }
        if (b.dataset.er && await confirmer('Anonymiser ce compte (droit à l\'effacement RGPD) ? Action irréversible.', 'Effacer')) { await api('/rgpd/effacement/' + b.dataset.er, { method: 'POST', body: {} }); route(); }
      } catch (e) { toast(e.message); } };
  }
  async function viewAudit() {
    const canAudit = S.user.role === 'admin' || (S.user.role === 'super_admin' && !!S.ecole);
    const [a, j] = await Promise.all([canAudit ? api('/audit') : Promise.resolve([]), api('/journal-envois')]); let tab = canAudit ? 'a' : 'j';
    const draw = () => $('#at').innerHTML = tab === 'a'
      ? `<table class="resp"><thead><tr><th>Date</th><th>Utilisateur</th><th>Action</th><th>Entité</th><th>Anciennes → nouvelles valeurs</th></tr></thead><tbody>${a.map(x => `<tr><td data-l="Date">${fdate(x.created_at)}</td><td data-l="Utilisateur">${esc(x.user_email)}</td><td data-l="Action"><span class="badge">${esc(x.action)}</span></td><td data-l="Entité">${esc(x.entite)} ${x.entite_id || ''}</td><td data-l="Valeurs" style="font-size:.78rem;max-width:380px;word-break:break-word">${esc((x.anciennes_valeurs || '').slice(0, 120))} ${x.nouvelles_valeurs ? '→ ' + esc(x.nouvelles_valeurs.slice(0, 120)) : ''}</td></tr>`).join('')}</tbody></table>`
      : `<table class="resp"><thead><tr><th>Date</th><th>Type</th><th>Destinataire</th><th>Canal</th><th>Statut</th><th>Détail</th></tr></thead><tbody>${j.map(x => `<tr><td data-l="Date">${fdate(x.created_at)}</td><td data-l="Type">${esc(x.type)}</td><td data-l="Dest.">${esc(x.dest_email || x.destinataire_email || '')}</td><td data-l="Canal">${esc(x.canal)}</td><td data-l="Statut"><span class="badge ${x.statut === 'envoye' ? 'ok' : x.statut === 'echec' ? 'bad' : 'warn'}">${esc(x.statut)}</span></td><td data-l="Détail">${esc(x.detail || '')}</td></tr>`).join('')}</tbody></table>`;
    setMain(`<h1>${canAudit ? 'Journaux' : 'Journal des envois'}</h1>${canAudit ? '<div class="tabs" id="tb"><button data-t="a" aria-selected="true">Audit des modifications</button><button data-t="j" aria-selected="false">Journal des envois</button></div>' : ''}<div class="card tw" id="at"></div>`); draw();
    const tb = $('#tb'); if (tb) tb.onclick = e => { const b = e.target.closest('button'); if (!b) return; tab = b.dataset.t; document.querySelectorAll('#tb button').forEach(x => x.setAttribute('aria-selected', x === b)); draw(); };
  }
  async function viewParams() {
    const [p, an] = await Promise.all([api('/parametres'), api('/annees')]);
    setMain(`<h1>Paramètres</h1><div class="card"><h2>Établissement</h2>${formHtml([{ n: 'nom_ecole', l: 'Nom de l\'école' }, { n: 'url_publique', l: 'URL publique (HTTPS)' }, { n: 'adresse_ecole', l: 'Adresse' }, { n: 'telephone_ecole', l: 'Téléphone' }], p)}<button class="btn p" id="sv">Enregistrer</button></div>
      <div class="card"><h2>Année scolaire</h2><p>Année courante : <b>${esc(an.courante)}</b></p><p class="muted">Le passage à l'année suivante conserve tout l'historique (notes, paiements, classes) et reporte les classes et la grille tarifaire.</p><button class="btn" id="na">Passer à une nouvelle année…</button></div>`);
    $('#sv').onclick = async () => { const o = {}; document.querySelectorAll('.card form [name]').forEach(el => o[el.name] = el.value); await api('/parametres', { method: 'PUT', body: o }); const me = await api('/auth/me'); S.user = me; S.ecole = me.ecole || null; shell(); toast('Paramètres enregistrés'); route(); };
    $('#na').onclick = () => { const y = +an.courante.slice(0, 4) + 1; modal('Nouvelle année scolaire', `<label for="ny">Année (AAAA-AAAA)</label><input id="ny" value="${y}-${y + 1}">`, { ok: 'Créer', onOk: async bg => { await api('/annees/nouvelle', { method: 'POST', body: { annee: bg.querySelector('#ny').value } }); const me = await api('/auth/me'); S.user = me; S.ecole = me.ecole || null; shell(); toast('Nouvelle année activée'); route(); } }); };
  }
  async function viewCompte() {
    setMain(`<h1>Mon compte</h1><div class="card"><h2>${esc(S.user.prenom)} ${esc(S.user.nom)}</h2><p class="muted">${esc(S.user.email)} · ${ROLES[S.user.role]}${S.ecole ? ' · ' + esc(S.ecole.nom) : ''}</p></div><div class="card"><h2>Changer le mot de passe</h2>${formHtml([{ n: 'ancien', l: 'Mot de passe actuel', t: 'password', req: 1 }, { n: 'nouveau', l: 'Nouveau mot de passe (8 caractères min.)', t: 'password', req: 1 }])}<div class="err" id="pe" hidden></div><button class="btn p" id="pw">Modifier</button></div>
      ${S.ecole ? '<div class="card"><h2>Mes données (RGPD)</h2><p class="muted">Vous pouvez télécharger l\'ensemble de vos données personnelles. Pour exercer votre droit à l\'effacement, contactez l\'administration.</p><button class="btn" id="ex">Télécharger mes données</button></div>' : ''}`);
    $('#pw').onclick = async () => { const er = $('#pe'); er.hidden = true; try { await api('/auth/password', { method: 'POST', body: { ancien: $('[name=ancien]').value, nouveau: $('[name=nouveau]').value } }); S.user.must_change_password = false; toast('Mot de passe modifié'); $('[name=ancien]').value = ''; $('[name=nouveau]').value = ''; } catch (e) { er.textContent = e.message; er.hidden = false; } };
    const ex = $('#ex'); if (ex) ex.onclick = () => download('/api/rgpd/export', 'mes-donnees.json');
  }
  async function viewNotifs() {
    if (!S.ecole) { setMain('<h1>Notifications</h1><div class="card empty">Ouvrez une école pour consulter ses notifications.</div>'); return; }
    const n = await api('/notifications'); await api('/notifications/lues', { method: 'POST', body: {} }); updateBadges({ notifications: 0, messages: (await api('/messagerie/non-lus')).messages });
    setMain(`<h1>Notifications</h1>${n.map(x => `<div class="msg ${x.lu ? '' : 'unread'}"><b>${esc(x.titre)}</b><div class="muted">${fdate(x.created_at)}</div><div>${esc(x.corps || '')}</div></div>`).join('') || '<div class="card empty">Aucune notification.</div>'}`);
  }

  // ------------------------------------------------------------------ pages publiques
  function viewPreInscription() {
    const slugMatch = location.hash.match(/ecole=([a-z0-9-]+)/);
    const slug = slugMatch ? slugMatch[1] : (S.info.slug || '');
    const inconnue = !!slugMatch && !S.info.slug;
    root.innerHTML = `<div class="login"><div class="box" style="max-width:640px"><div class="brand"><div class="logo">É</div><div><b>${esc(S.info.ecole)}</b><small>Pré-inscription en ligne${S.info.annee ? ' · ' + esc(S.info.annee) : ''}</small></div></div><h1>Pré-inscrire mon enfant</h1>${inconnue ? '<div class="err">École introuvable. Vérifiez le lien transmis par votre établissement.</div><div class="bar" style="margin-top:14px"><a class="btn" href="#/login">← Connexion</a></div>' : `<p class="muted">Votre demande sera étudiée par l'administration, qui vous enverra vos identifiants.</p>${formHtml([{ n: 'eleve_prenom', l: 'Prénom de l\'enfant', req: 1 }, { n: 'eleve_nom', l: 'Nom de l\'enfant', req: 1 }, { n: 'date_naissance', l: 'Date de naissance', t: 'date' }, { n: 'niveau_souhaite', l: 'Niveau souhaité', t: 'select', opts: ['CP', 'CE1', 'CE2', 'CM1', 'CM2'].map(x => ({ v: x, l: x })) }, { n: 'parent_nom', l: 'Nom du parent / tuteur', req: 1 }, { n: 'parent_email', l: 'E-mail', t: 'email', req: 1 }, { n: 'parent_telephone', l: 'Téléphone' }, { n: 'adresse', l: 'Adresse' }])}<label for="f_am">Antécédents médicaux (facultatif)</label><textarea id="f_am"></textarea><label><input type="checkbox" id="cons"> J'atteste être le représentant légal et je consens au traitement des données de mon enfant (RGPD) *</label><div class="err" id="pe" hidden></div><div class="okmsg" id="po" hidden></div><div class="bar" style="margin-top:14px"><a class="btn" href="#/login">← Connexion</a><button class="btn p" id="go">Envoyer la demande</button></div>`}</div></div>`;
    const go = $('#go'); if (go) go.onclick = async () => { const er = $('#pe'); er.hidden = true; const b = {}; root.querySelectorAll('form [name]').forEach(el => b[el.name] = el.value); if (slug) b.ecole = slug; b.antecedents_medicaux = $('#f_am').value; b.consentement = $('#cons').checked;
      try { const r = await api('/public/pre-inscription', { method: 'POST', body: b }); $('#po').textContent = r.message; $('#po').hidden = false; go.disabled = true; } catch (e) { er.textContent = e.message; er.hidden = false; } };
  }
  function viewLogin() {
    const isSaas = S.info.mode !== 'mono';
    const hasSlug = /ecole=[a-z0-9-]+/.test(location.hash);
    const titre = (isSaas && !hasSlug) ? 'Plateforme scolaire' : S.info.ecole;
    const sousTitre = (isSaas && !hasSlug) ? 'SaaS multi-écoles · données isolées par établissement' : `Espace de gestion · ${S.info.annee || ''}`;
    const preUrl = (hasSlug && S.info.slug) ? `#/pre-inscription?ecole=${encodeURIComponent(S.info.slug)}` : '#/pre-inscription';
    const demos = isSaas
      ? [['super@ecole.tn', 'Éditeur SaaS', 'Super2026!'], ['admin@ecole.tn', 'École A', 'Ecole2026!'], ['admin@el-manar.tn', 'École B', 'Ecole2026!'], ['compta@ecole.tn', 'Comptabilité', 'Ecole2026!'], ['prof.amel@ecole.tn', 'Enseignant A', 'Ecole2026!'], ['prof.sami@el-manar.tn', 'Enseignant B', 'Ecole2026!'], ['parent1@mail.tn', 'Parent A', 'Ecole2026!'], ['parent1@el-manar.tn', 'Parent B', 'Ecole2026!'], ['eleve1@ecole.tn', 'Élève A', 'Ecole2026!']]
      : [['admin@ecole.tn', 'Administration', 'Ecole2026!'], ['compta@ecole.tn', 'Comptabilité', 'Ecole2026!'], ['prof.amel@ecole.tn', 'Enseignant', 'Ecole2026!'], ['parent1@mail.tn', 'Parent', 'Ecole2026!'], ['eleve1@ecole.tn', 'Élève', 'Ecole2026!']];
    root.innerHTML = `<main class="login" id="main"><div class="box"><div class="brand"><div class="logo">É</div><div><b>${esc(titre)}</b><small>${esc(sousTitre)}</small></div></div><h1>Connexion</h1><form id="lf"><label for="em">E-mail</label><input id="em" type="email" autocomplete="username" required><label for="pw">Mot de passe</label><input id="pw" type="password" autocomplete="current-password" required><div class="err" id="le" hidden></div><button class="btn p" style="width:100%;margin-top:14px;justify-content:center">Se connecter</button></form><p style="text-align:center;margin-top:14px"><a href="${preUrl}">Pré-inscrire mon enfant</a></p>
      <div class="demo"><b>Comptes de démonstration</b> (mot de passe : <code>Ecole2026!</code>${isSaas ? ' · éditeur : <code>Super2026!</code>' : ''})<br>${demos.map(([e, l, p]) => `<button type="button" data-e="${e}" data-p="${p}">${l}</button>`).join(' · ')}</div></div></main>`;
    root.querySelector('.demo').onclick = e => { const b = e.target.closest('button'); if (b) { $('#em').value = b.dataset.e; $('#pw').value = b.dataset.p || 'Ecole2026!'; } };
    $('#lf').onsubmit = async e => { e.preventDefault(); const er = $('#le'); er.hidden = true;
      try { const r = await api('/auth/login', { method: 'POST', body: { email: $('#em').value, password: $('#pw').value } }); S.token = r.token; localStorage.setItem('token', r.token); S.user = r.user; S.ecole = r.ecole || null; S.cache = {}; location.hash = homeHash(); render(); }
      catch (x) { er.textContent = x.message; er.hidden = false; } };
  }


  // ------------------------------------------------------------------ espace éditeur (SaaS)
  async function viewEcoles() {
    const [ecoles, stats, plans] = await Promise.all([api('/ecoles'), api('/ecoles/stats'), api('/plans')]);
    const badge = { active: 'ok', trial: 'warn', suspended: 'bad', archived: 'bad' };
    const lib = { active: 'Active', trial: 'Essai', suspended: 'Suspendue', archived: 'Archivée' };
    setMain(`<div class="bar"><h1 class="grow">Écoles</h1><button class="btn p" id="add">+ Créer une école</button></div>
      <div class="grid g4" style="margin-bottom:16px">
        <div class="stat hl"><div class="n">${stats.ecoles}</div><div class="l">Écoles</div></div>
        <div class="stat"><div class="n">${stats.actives}</div><div class="l">Actives · ${stats.essai} en essai</div></div>
        <div class="stat"><div class="n">${stats.eleves}</div><div class="l">Élèves au total</div></div>
        <div class="stat"><div class="n">${money(stats.mrr)}</div><div class="l">Revenu mensuel récurrent</div></div></div>
      <div class="card tw"><table class="resp"><thead><tr><th>École</th><th>Formule</th><th>Statut</th><th>Élèves</th><th>Comptes</th><th>Échéance</th><th></th></tr></thead><tbody>
      ${ecoles.map(e => `<tr><td data-l="École"><b>${esc(e.nom)}</b><div class="muted">${esc(e.slug)}</div></td><td data-l="Formule">${esc(e.plan)}</td>
        <td data-l="Statut"><span class="badge ${badge[e.status]}">${lib[e.status]}</span></td><td data-l="Élèves">${e.eleves}</td><td data-l="Comptes">${e.utilisateurs}</td>
        <td data-l="Échéance">${esc(e.abonnement_fin || '-')}</td>
        <td class="act"><button class="btn s p" data-open="${e.id}">Ouvrir</button> <button class="btn s" data-edit="${e.id}">Gérer</button></td></tr>`).join('')}
      </tbody></table></div>`);
    $('#add').onclick = () => { const fs = [
      { n: 'name', l: "Nom de l'école", req: 1 }, { n: 'slug', l: 'Identifiant (URL)', req: 1 },
      { n: 'plan', l: 'Formule', t: 'select', req: 1, empty: false, opts: plans.map(p => ({ v: p.code, l: `${p.libelle} — ${p.prix_mensuel} TND/mois (${p.max_eleves} élèves)` })) },
      { n: 'admin_email', l: 'E-mail du directeur', t: 'email', req: 1 }, { n: 'admin_nom', l: 'Nom du directeur' },
      { n: 'subscription_end', l: "Fin d'abonnement", t: 'date' }, { n: 'adresse', l: 'Adresse' }, { n: 'telephone', l: 'Téléphone' }];
      modal('Créer une école', formHtml(fs) + '<p class="muted">Classes (CP à CM2), matières, salles et grille tarifaire sont créées automatiquement. Un mot de passe temporaire est généré pour le directeur.</p>', { onOk: async bg => {
        const r = await api('/ecoles', { method: 'POST', body: readForm(bg, fs) }); route();
        modal('École créée', `<p><b>${esc(r.slug)}</b> · année ${esc(r.annee)}</p><p>Directeur : ${esc(r.admin_email || '-')}</p>${r.mot_de_passe_temporaire ? `<p>Mot de passe temporaire : <code>${esc(r.mot_de_passe_temporaire)}</code></p><p class="muted">À communiquer au directeur : changement obligatoire à la première connexion.</p>` : ''}`, { cancel: 'Fermer' });
      } }); };
    $('#main').onclick = async ev => {
      const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.open) {
        await api(`/ecoles/${b.dataset.open}/contexte`, { method: 'POST', body: {} });
        S.cache = {};
        toast('École ouverte : vous intervenez en tant qu’administrateur');
        S.user = await api('/auth/me'); S.ecole = S.user.ecole; location.hash = '#/accueil'; shell(); route();
      }
      if (b.dataset.edit) { const e = ecoles.find(x => x.id == b.dataset.edit);
        const fs = [{ n: 'name', l: 'Nom', req: 1 },
          { n: 'status', l: 'Statut', t: 'select', empty: false, opts: [['trial', 'Essai'], ['active', 'Active'], ['suspended', 'Suspendue'], ['archived', 'Archivée']].map(([v, l]) => ({ v, l })) },
          { n: 'plan', l: 'Formule', t: 'select', empty: false, opts: plans.map(p => ({ v: p.code, l: p.libelle })) },
          { n: 'subscription_end', l: "Fin d'abonnement", t: 'date' }, { n: 'annee_courante', l: 'Année scolaire' },
          { n: 'adresse', l: 'Adresse' }, { n: 'telephone', l: 'Téléphone' }, { n: 'contact_email', l: 'E-mail de contact', t: 'email' }];
        const init = { name: e.nom, status: e.status, plan: e.plan, subscription_end: e.abonnement_fin || '', annee_courante: e.annee || '', adresse: e.adresse || '', telephone: e.telephone || '', contact_email: e.contact_email || '' };
        modal('Gérer : ' + e.nom, formHtml(fs, init), { onOk: async bg => { await api('/ecoles/' + e.id, { method: 'PUT', body: readForm(bg, fs) }); toast('École mise à jour'); route(); } }); }
    };
  }
  async function quitterEcole() {
    await api('/ecoles/contexte/quitter', { method: 'POST', body: {} });
    S.cache = {};
    S.user = await api('/auth/me'); S.ecole = null; location.hash = '#/ecoles'; shell(); route();
  }

  // ------------------------------------------------------------------ coque + routage
  const MENU = {
    super_admin: [['ecoles', '🏫', 'Écoles'], ['compte', '👤', 'Mon compte']],
    admin: [['accueil', '🏠', 'Tableau de bord'], ['messages', '✉️', 'Messagerie'], ['h', 'Scolarité'], ['inscriptions', '📝', 'Inscriptions'], ['eleves', '🎒', 'Élèves'], ['classes', '🏫', 'Classes'], ['matieres', '📚', 'Matières'], ['enseignants', '👩‍🏫', 'Enseignants'], ['affectations', '🔗', 'Affectations'], ['salles', '🚪', 'Salles'], ['h', 'Pédagogie'], ['edt', '🗓️', 'Emploi du temps'], ['creneaux', '⏱️', 'Créneaux'], ['evaluations', '📝', 'Évaluations'], ['notes', '🔢', 'Notes'], ['bulletins', '📄', 'Bulletins'], ['absences', '🚫', 'Absences'], ['devoirs', '📖', 'Devoirs'], ['h', 'Finances'], ['paiements', '💳', 'Paiements'], ['grille_tarifaire', '🏷️', 'Grille tarifaire'], ['h', 'Administration'], ['users', '👥', 'Comptes'], ['audit', '🛡️', 'Journaux'], ['params', '⚙️', 'Paramètres']],
    comptable: [['accueil', '🏠', 'Tableau de bord'], ['messages', '✉️', 'Messagerie'], ['inscriptions', '📝', 'Inscriptions'], ['eleves', '🎒', 'Élèves'], ['paiements', '💳', 'Paiements'], ['grille_tarifaire', '🏷️', 'Grille tarifaire'], ['audit', '🛡️', 'Journal des envois']],
    enseignant: [['accueil', '🏠', 'Tableau de bord'], ['messages', '✉️', 'Messagerie'], ['edt', '🗓️', 'Mon emploi du temps'], ['eleves', '🎒', 'Mes élèves'], ['evaluations', '📝', 'Évaluations'], ['notes', '🔢', 'Notes'], ['absences', '🚫', 'Absences'], ['devoirs', '📖', 'Devoirs']],
    parent: [['accueil', '🏠', 'Accueil'], ['messages', '✉️', 'Messagerie'], ['bulletins', '📄', 'Notes et bulletins'], ['edt', '🗓️', 'Emploi du temps'], ['devoirs', '📖', 'Devoirs'], ['absences', '🚫', 'Absences'], ['paiements', '💳', 'Paiements']],
    eleve: [['accueil', '🏠', 'Accueil'], ['messages', '✉️', 'Messagerie'], ['edt', '🗓️', 'Emploi du temps'], ['devoirs', '📖', 'Mes devoirs'], ['bulletins', '📄', 'Mes notes'], ['absences', '🚫', 'Absences']]
  };
  const VIEWS = { ecoles: viewEcoles, accueil: viewHome, messages: viewMessages, inscriptions: viewInscriptions, paiements: null, edt: viewEdt, devoirs: viewDevoirs, bulletins: viewBulletins, absences: viewAbsences, users: viewUsers, audit: viewAudit, params: viewParams, compte: viewCompte, notifications: viewNotifs };
  async function viewParentPay() {
    const [kids, pay] = await Promise.all([api('/mes-enfants'), api('/paiements')]);
    setMain(`<h1>Paiements</h1><div class="grid g2">${kids.map(k => `<div class="stat ${k.finance.solde > 0 ? '' : 'hl'}"><div class="l">${esc(k.prenom)} ${esc(k.nom)}</div><div class="n">${money(k.finance.solde)}</div><div class="l">Reste à payer · payé ${money(k.finance.paye)} sur ${money(k.finance.du)}</div></div>`).join('')}</div><div class="card" style="margin-top:16px"><h2>Mes paiements</h2><div class="tw"><table class="resp"><thead><tr><th>Reçu</th><th>Date</th><th>Élève</th><th>Montant</th><th>Mode</th><th></th></tr></thead><tbody>${pay.map(p => `<tr><td data-l="Reçu">${esc(p.numero_recu)}</td><td data-l="Date">${esc(p.date)}</td><td data-l="Élève">${esc(p.eleve_nom)}</td><td data-l="Montant"><b>${money(p.montant)}</b></td><td data-l="Mode">${MODES[p.mode]}</td><td class="act"><button class="btn s" data-pdf="${p.id}">Reçu PDF</button></td></tr>`).join('') || '<tr><td colspan="6" class="empty">Aucun paiement.</td></tr>'}</tbody></table></div></div>`);
    document.querySelector('tbody').onclick = ev => { const b = ev.target.closest('[data-pdf]'); if (b) download(`/api/paiements/${b.dataset.pdf}/recu.pdf`, null); };
  }

  function setMain(html) { const m = $('#main'); if (m) { m.innerHTML = html; m.focus && m.focus({ preventScroll: true }); window.scrollTo(0, 0); } }
  function updateBadges(n) {
    const a = $('#nb'); if (a) { a.textContent = n.notifications; a.hidden = !n.notifications; }
    const m = $('#mb'); if (m) { m.textContent = n.messages; m.hidden = !n.messages; }
  }
  function shell() {
    const u = S.user; const cur = (location.hash.replace('#/', '') || (u.role === 'super_admin' && !S.ecole ? 'ecoles' : 'accueil')).split('?')[0];
    // Un super-admin qui a ouvert une école voit le menu de cette école, avec un bandeau de retour.
    const enEcole = u.role === 'super_admin' && !!S.ecole;
    const menuCourant = enEcole ? MENU.admin : MENU[u.role];
    const brandName = S.ecole ? S.ecole.nom : (u.role === 'super_admin' ? 'Espace éditeur SaaS' : S.info.ecole);
    const brandSub = S.ecole ? `Année ${S.ecole.annee || ''}` : 'Multi-écoles';
    const bandeau = enEcole ? `<div class="card" style="margin:0 0 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><b>Vous intervenez dans : ${esc(S.ecole.nom)}</b><span class="badge warn">Mode éditeur</span><span class="grow"></span><button class="btn s" id="quitter">Revenir à l'espace éditeur</button></div>` : '';
    root.innerHTML = `<div class="shell"><aside class="side ${S.nav ? 'open' : ''}" id="side" aria-label="Navigation principale"><div class="brand"><div class="logo">É</div><div><b>${esc(brandName)}</b><small>${esc(brandSub)}</small></div></div><nav class="nav">${menuCourant.map(m => m[0] === 'h' ? `<h4>${m[1]}</h4>` : `<a href="#/${m[0]}" ${m[0] === cur ? 'aria-current="page"' : ''}><span class="ico" aria-hidden="true">${m[1]}</span>${m[2]}${m[0] === 'messages' ? '<span class="dot badge" id="mb" hidden style="position:static;margin-left:auto"></span>' : ''}</a>`).join('')}</nav></aside>${S.nav ? '<div class="scrim" id="scrim"></div>' : ''}
      <div class="main"><header class="top"><button class="iconbtn burger" id="bg" aria-label="Menu">☰</button><div class="grow"></div>${S.ecole ? '<a class="iconbtn" href="#/notifications" aria-label="Notifications" style="display:grid;place-items:center;text-decoration:none">🔔<span class="dot" id="nb" hidden></span></a>' : ''}<a class="userchip" href="#/compte" style="text-decoration:none;color:inherit"><div class="avatar">${esc((u.prenom[0] || '') + (u.nom[0] || ''))}</div><span>${esc(u.prenom)} ${esc(u.nom)}<br><small class="muted">${ROLES[u.role]}</small></span></a><button class="btn s" id="lo">Déconnexion</button></header><div class="content">${bandeau}<main id="main" tabindex="-1"></main></div></div></div>`;
    $('#lo').onclick = () => logout();
    const qb = $('#quitter'); if (qb) qb.onclick = () => quitterEcole(); $('#bg').onclick = () => { S.nav = !S.nav; shell(); route(); };
    const sc = $('#scrim'); if (sc) sc.onclick = () => { S.nav = false; shell(); route(); };
    if (S.ecole) api('/messagerie/non-lus').then(updateBadges).catch(() => { });
  }
  async function route() {
    if (!S.token) return;
    const def = S.user.role === 'super_admin' && !S.ecole ? 'ecoles' : 'accueil';
    const h = (location.hash.replace('#/', '') || def).split('?')[0];
    if (!$('#main') || !$('#side')) shell();
    document.querySelectorAll('.nav a').forEach(a => a.getAttribute('href') === '#/' + h ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
    const enEcole = S.user.role === 'super_admin' && !!S.ecole;
    const menuActif = enEcole ? MENU.admin : MENU[S.user.role];
    const allowed = new Set(['compte', 'notifications', ...menuActif.filter(m => m[0] !== 'h').map(m => m[0])]);
    if (!allowed.has(h)) { location.hash = homeHash(); return; }
    $('#main').innerHTML = '<div class="empty">Chargement…</div>';
    try {
      if (S.user.must_change_password && h !== 'compte') { toast('Veuillez changer votre mot de passe temporaire'); location.hash = '#/compte'; return; }
      if (!S.user.consentement_rgpd && S.user.role === 'parent') await consent();
      const parentView = ['parent', 'eleve'].includes(S.user.role) && h === 'absences';
      if (ENTS[h] && h !== 'paiements' && !parentView) await viewCrud(h);
      else if (h === 'paiements') await (['parent'].includes(S.user.role) ? viewParentPay() : viewFinance());
      else await VIEWS[h]();
    } catch (e) { if (e.message !== 'Session expirée') { setMain(`<div class="card"><div class="err">${esc(e.message)}</div><button class="btn" type="button" id="retry-btn">Réessayer</button></div>`); const rb = $('#retry-btn'); if (rb) rb.onclick = () => location.reload(); } }
  }
  function consent() { return new Promise(res => { modal('Consentement parental (RGPD)', '<p>Pour utiliser la plateforme, vous consentez au traitement des données de votre enfant (scolarité, paiements, messages) par l\'établissement, conformément au RGPD. Vous pouvez à tout moment exporter vos données ou demander leur effacement.</p>', { ok: 'J\'accepte', cancel: null, onOk: async () => { await api('/auth/consentement', { method: 'POST', body: {} }); S.user.consentement_rgpd = true; res(); } }); }); }

  async function render() {
    try { const m = location.hash.match(/ecole=([a-z0-9-]+)/); S.info = await api('/public/info' + (m ? '?ecole=' + m[1] : '')); } catch (e) { }
    const h = location.hash;
    if (h.startsWith('#/pre-inscription')) return viewPreInscription();
    if (!S.token) { if (!h.startsWith('#/login')) location.hash = '#/login'; return viewLogin(); }
    if (!S.user) { try { const me = await api('/auth/me'); S.user = me; S.ecole = me.ecole || null; } catch (e) { return viewLogin(); } }
    if (h.startsWith('#/login') || !h) location.hash = homeHash();
    shell(); route();
  }
  window.addEventListener('hashchange', () => { if (location.hash.startsWith('#/pre-inscription') || !S.token) return render(); S.nav = false; if (S.user) { if (!$('#main')) return render(); const sd = $('#side'); sd && sd.classList.remove('open'); const sc = $('#scrim'); sc && sc.remove(); route(); } });
  setInterval(() => { if (S.token && S.user && S.ecole && document.visibilityState === 'visible') api('/messagerie/non-lus').then(updateBadges).catch(() => { }); }, 30000);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => { });
  render();
})();
