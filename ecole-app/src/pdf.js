'use strict';
// Générateur PDF minimal, sans dépendance (texte, Helvetica, WinAnsi) : reçus et bulletins.
function esc(s) { return String(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)'); }
function win(s) {
  const map = { '€': '\x80', '–': '\x96', '—': '\x97', '’': '\x92', '‘': '\x91', '“': '\x93', '”': '\x94', '…': '\x85', 'œ': '\x9c' };
  return String(s).replace(/[^\x00-\xff]/g, c => map[c] || '?');
}
class Pdf {
  constructor() { this.pages = []; this.cur = null; this.newPage(); }
  newPage() { this.cur = []; this.pages.push(this.cur); this.y = 800; }
  text(x, y, str, size = 11, bold = false, color) {
    const c = color ? `${color[0]} ${color[1]} ${color[2]} rg ` : '0 g ';
    this.cur.push(`BT ${c}/${bold ? 'F2' : 'F1'} ${size} Tf ${x} ${y} Td (${esc(win(str))}) Tj ET`);
  }
  rect(x, y, w, h, fill) { this.cur.push(`${fill[0]} ${fill[1]} ${fill[2]} rg ${x} ${y} ${w} ${h} re f`); }
  line(x1, y1, x2, y2) { this.cur.push(`0.6 G ${x1} ${y1} m ${x2} ${y2} l S`); }
  build() {
    const objs = []; const add = s => { objs.push(s); return objs.length; };
    add('<< /Type /Catalog /Pages 2 0 R >>');
    add('PAGES');
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids = [];
    for (const p of this.pages) {
      const content = p.join('\n');
      const cid = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
      kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${cid} 0 R >>`));
    }
    objs[1] = `<< /Type /Pages /Kids [${kids.map(k => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
    let out = '%PDF-1.4\n'; const offs = [];
    objs.forEach((o, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return Buffer.from(out, 'latin1');
  }
}
const BLUE = [0.0, 0.29, 0.56];
function header(p, titre, ecole) {
  p.rect(0, 770, 595, 72, BLUE);
  p.text(40, 810, ecole, 18, true, [1, 1, 1]);
  p.text(40, 788, titre, 12, false, [1, 1, 1]);
}
function recuPdf({ ecole, recu, eleve, paiement, solde }) {
  const p = new Pdf(); header(p, `RECU DE PAIEMENT N° ${recu}`, ecole);
  let y = 730;
  const row = (k, v) => { p.text(40, y, k, 11, true); p.text(210, y, String(v), 11); y -= 24; };
  row('Élève', `${eleve.prenom} ${eleve.nom}`); row('Matricule', eleve.matricule);
  row('Année scolaire', paiement.annee_scolaire); row('Date', paiement.date);
  row('Mode de paiement', paiement.mode); row('Libellé', paiement.libelle || 'Frais de scolarité');
  p.line(40, y + 8, 555, y + 8); y -= 10;
  p.text(40, y, 'Montant payé', 14, true); p.text(210, y, `${paiement.montant.toFixed(3)} TND`, 14, true, BLUE); y -= 30;
  row('Solde restant', `${solde.toFixed(3)} TND`);
  p.text(40, 60, 'Document généré automatiquement - conservé dans le dossier de l\'élève.', 9);
  return p.build();
}
function bulletinPdf({ ecole, eleve, classe, annee, trimestre, lignes, moyenneGenerale, rang, effectif, absences }) {
  const p = new Pdf(); header(p, `BULLETIN - Trimestre ${trimestre} - ${annee}`, ecole);
  let y = 735;
  p.text(40, y, `Élève : ${eleve.prenom} ${eleve.nom}   (Matricule ${eleve.matricule})`, 12, true); y -= 20;
  p.text(40, y, `Classe : ${classe}`, 11); y -= 30;
  p.rect(40, y - 4, 515, 20, [0.9, 0.94, 0.98]);
  p.text(46, y, 'Matière', 10, true); p.text(300, y, 'Coef.', 10, true); p.text(360, y, 'Moyenne /20', 10, true); p.text(460, y, 'Appréciation', 10, true); y -= 24;
  for (const l of lignes) {
    p.text(46, y, l.matiere, 10); p.text(300, y, String(l.coefficient), 10);
    p.text(360, y, l.moyenne === null ? '-' : l.moyenne.toFixed(2), 10);
    p.text(460, y, l.moyenne === null ? '' : l.moyenne >= 16 ? 'Très bien' : l.moyenne >= 14 ? 'Bien' : l.moyenne >= 12 ? 'Assez bien' : l.moyenne >= 10 ? 'Passable' : 'Insuffisant', 10);
    p.line(40, y - 5, 555, y - 5); y -= 20;
  }
  y -= 10;
  p.text(40, y, `Moyenne générale : ${moyenneGenerale === null ? '-' : moyenneGenerale.toFixed(2)} / 20`, 13, true, BLUE); y -= 22;
  if (rang) { p.text(40, y, `Rang : ${rang} / ${effectif}`, 11); y -= 20; }
  p.text(40, y, `Absences : ${absences.total} (dont ${absences.justifiees} justifiée(s))`, 11);
  p.text(40, 60, 'Bulletin généré automatiquement.', 9);
  return p.build();
}
module.exports = { recuPdf, bulletinPdf };
