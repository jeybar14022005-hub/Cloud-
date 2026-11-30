'use strict';
/**
 * Isolation multi-écoles — un seul endroit qui décide de l'école.
 *
 * Principe (cf. guide « Isolation entre écoles », étapes 3 et 4) :
 *  - l'école vient de la session, jamais d'un paramètre du navigateur ;
 *  - toute requête sur une table métier doit contenir school_id, sinon elle est refusée
 *    avant même d'atteindre la base (échec fermé : une omission provoque une erreur, pas une fuite).
 */
const db = require('./db');

// Tables qui appartiennent à une école (toutes sauf plans / schools / sessions).
const TABLES_ECOLE = [
  'users', 'enseignants', 'salles', 'classes', 'matieres', 'affectations', 'eleves', 'pre_inscriptions',
  'creneaux', 'evaluations', 'notes', 'absences', 'grille_tarifaire', 'paiements', 'devoirs', 'depots',
  'messages', 'message_destinataires', 'notifications', 'journal_envois', 'audit_log', 'acces_historique',
  'abonnements_factures'
];
const TABLES_GLOBALES = ['plans', 'schools', 'sessions'];

const RE_TABLES = new Map(TABLES_ECOLE.map(t => [t, new RegExp(`(^|[^a-z0-9_])${t}([^a-z0-9_]|$)`, 'i')]));

class ErreurIsolation extends Error {
  constructor(sql) {
    super('Requête refusée : accès à une table d\'école sans filtre school_id → ' + sql.replace(/\s+/g, ' ').slice(0, 120));
    this.name = 'ErreurIsolation';
    this.code = 'ISOLATION';
  }
}

/** Vérifie qu'une requête touchant une table d'école porte bien le filtre d'école. */
function verifier(sql) {
  for (const [table, re] of RE_TABLES) {
    if (re.test(sql) && !/school_id/i.test(sql)) throw new ErreurIsolation(sql);
  }
  return sql;
}

/**
 * Connexion « liée à une école » : c'est l'unique voie d'accès aux données métier.
 * Toute requête passe par le garde-fou avant exécution.
 */
function pourEcole(schoolId, { strict = process.env.STRICT_TENANT !== '0' } = {}) {
  if (schoolId === undefined || schoolId === null) {
    // Pas d'école : seules les requêtes globales sont possibles (super-administrateur).
    const libre = (sql) => {
      for (const [table, re] of RE_TABLES) if (re.test(sql)) throw new ErreurIsolation(sql);
      return db.prepare(sql);
    };
    return {
      schoolId: null,
      all: (sql, ...a) => libre(sql).all(...a),
      get: (sql, ...a) => libre(sql).get(...a),
      run: (sql, ...a) => libre(sql).run(...a),
      raw: db
    };
  }
  const prep = sql => { if (strict) verifier(sql); return db.prepare(sql); };
  return {
    schoolId,
    all: (sql, ...a) => prep(sql).all(...a),
    get: (sql, ...a) => prep(sql).get(...a),
    run: (sql, ...a) => prep(sql).run(...a),
    raw: db
  };
}

/** Compte les lignes d'une table pour une école (utile aux contrôles de référence). */
function compter(t, where, args) {
  return db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE school_id=? AND deleted_at IS NULL ${where ? 'AND ' + where : ''}`)
    .get(...[].concat(args)).n;
}

module.exports = { pourEcole, verifier, ErreurIsolation, TABLES_ECOLE, TABLES_GLOBALES, compter };
