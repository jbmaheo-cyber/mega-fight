/* Mega Fight : pseudos uniques et classement public (Durable Object).
   Un pseudo appartient au premier qui le réserve. Pour chaque joueur qui a choisi d'entrer au classement : son pseudo, son héros préféré, ses trophées et deux dates.
   Ni nom, ni e-mail, ni adresse IP, ni numéro de joueur du pass. La clé de l'appareil n'est jamais enregistrée : seulement son empreinte. */
import { DurableObject } from 'cloudflare:workers';
import { nomCle, nomPropre, nomOk } from './noms.js';

const HAUT = 100, GROS = 64, AN = 366 * 864e5;
/* Contre les scores inventés : à l'entrée, 3000 trophées au plus. Ensuite, une réserve qui se remplit de 1,5 trophée par minute
   (1500 au plus) : assez pour jouer des heures d'affilée, pas pour bondir en tête. Un vrai score en avance rattrape tout seul. */
const ENTREE = 3000, RESERVE = 1500, MINUTE = 1.5;
/* Ménage, à remplir au besoin : pseudos à retirer (le joueur devra en choisir un autre), et pseudos de tricheurs (leur appareil n'entre plus au classement) */
const RETIRES = [], TRICHEURS = [];

export async function empreinte(cle) {
  const o = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('mega-fight:classement:' + cle)));
  return [...o.slice(0, 16)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/* demande venue du jeu : tout est vérifié, rien de libre n'est affiché */
export function lire(j) {
  if (!j || typeof j !== 'object' || !/^[0-9a-f]{32}$/.test(j.cle)) return null;
  const t = Number.isInteger(j.t) && j.t >= 0 ? Math.min(j.t, 1e6) : -1;
  return { cle: j.cle, nom: nomPropre(String(j.nom ?? '').slice(0, 40)), h: /^[a-z]{3,10}$/.test(j.h) ? j.h : '', t };
}

export class Classement extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const q = this.q = (s, ...v) => ctx.storage.sql.exec(s, ...v).toArray();
    q('CREATE TABLE IF NOT EXISTS joueurs (id TEXT PRIMARY KEY, h TEXT NOT NULL, t INTEGER NOT NULL, depuis INTEGER NOT NULL, vu INTEGER NOT NULL, reserve REAL NOT NULL)');
    q('CREATE INDEX IF NOT EXISTS par_trophees ON joueurs (t DESC, depuis)');
    // combien de joueurs à chaque score, et par tranche de 64 : le rang se calcule sans relire tout le monde
    q('CREATE TABLE IF NOT EXISTS fins (t INTEGER PRIMARY KEY, nb INTEGER NOT NULL)');
    q('CREATE TABLE IF NOT EXISTS gros (g INTEGER PRIMARY KEY, nb INTEGER NOT NULL)');
    q('CREATE TABLE IF NOT EXISTS noms (cle TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, nom TEXT NOT NULL, vu INTEGER NOT NULL)');
    q('CREATE INDEX IF NOT EXISTS par_date ON noms (vu)');
    q('CREATE TABLE IF NOT EXISTS exclus (id TEXT PRIMARY KEY)');
    for (const n of [...RETIRES, ...TRICHEURS]) for (const l of q('SELECT id FROM noms WHERE cle = ?', nomCle(n))) {
      if (TRICHEURS.includes(n)) q('INSERT OR IGNORE INTO exclus (id) VALUES (?)', l.id);
      this.oublier(l.id);
    }
    this.haut = null;
  }
  compte(t, d) {
    this.q('INSERT INTO fins (t, nb) VALUES (?, ?) ON CONFLICT (t) DO UPDATE SET nb = nb + excluded.nb', t, d);
    this.q('INSERT INTO gros (g, nb) VALUES (?, ?) ON CONFLICT (g) DO UPDATE SET nb = nb + excluded.nb', Math.floor(t / GROS), d);
  }
  ote(l) { this.q('DELETE FROM joueurs WHERE id = ?', l.id); this.compte(l.t, -1); this.haut = null; }
  total() { return this.q('SELECT COALESCE(SUM(nb), 0) AS s FROM gros')[0].s; }
  rang(t) {
    const g = Math.floor(t / GROS);
    return 1 + this.q('SELECT COALESCE(SUM(nb), 0) AS s FROM gros WHERE g > ?', g)[0].s + this.q('SELECT COALESCE(SUM(nb), 0) AS s FROM fins WHERE t > ? AND t < ?', t, (g + 1) * GROS)[0].s;
  }
  nomDe(id) { const [l] = this.q('SELECT nom FROM noms WHERE id = ?', id); return l ? l.nom : ''; }
  /* réserve un pseudo ; l'ancien redevient libre */
  async nommer(id, nom) {
    if (!nomOk(nom) || [...RETIRES, ...TRICHEURS].some(n => nomCle(n) === nomCle(nom))) return { etat: 'interdit' };
    const c = nomCle(nom), [l] = this.q('SELECT id FROM noms WHERE cle = ?', c);
    if (l && l.id !== id) return { etat: 'pris' };
    this.q('DELETE FROM noms WHERE id = ?', id);
    this.q('INSERT INTO noms (cle, id, nom, vu) VALUES (?, ?, ?, ?)', c, id, nom, Date.now());
    this.haut = null; await this.reveil();
    return { etat: 'ok', nom };
  }
  oublier(id) { this.partir(id); this.q('DELETE FROM noms WHERE id = ?', id); return { etat: 'ok' }; }
  async reveil() { if (!await this.ctx.storage.getAlarm()) await this.ctx.storage.setAlarm(Date.now() + 864e5); }
  /* les 100 premiers, sans rien qui permette de retrouver un appareil */
  voir() {
    if (this.haut && Date.now() - this.haut.le < 15e3) return this.haut.v;
    let r = 0, avant = -1;
    const top = this.q('SELECT noms.nom AS nom, j.h AS h, j.t AS t FROM (SELECT id, h, t, depuis FROM joueurs WHERE t > 0 ORDER BY t DESC, depuis LIMIT ?) AS j JOIN noms ON noms.id = j.id ORDER BY j.t DESC, j.depuis', HAUT).map((l, i) => { if (l.t !== avant) { r = i + 1; avant = l.t; } return { r, nom: l.nom, h: l.h, t: l.t }; });
    this.haut = { le: Date.now(), v: { etat: 'ok', total: this.total(), top } };
    return this.haut.v;
  }
  async poser(id, j) {
    const a = Date.now(), [l] = this.q('SELECT * FROM joueurs WHERE id = ?', id), nom = this.nomDe(id);
    if (this.q('SELECT id FROM exclus WHERE id = ?', id).length) return { etat: 'refus' };
    if (!nom) return { etat: 'nom' }; // pas de pseudo réservé, ou pseudo retiré
    let t;
    if (!l) {
      t = Math.min(j.t, ENTREE);
      this.q('INSERT INTO joueurs (id, h, t, depuis, vu, reserve) VALUES (?, ?, ?, ?, ?, ?)', id, j.h, t, a, a, 300);
      this.compte(t, 1); this.haut = null;
      await this.reveil();
    } else {
      const res = Math.min(RESERVE, l.reserve + (a - l.vu) / 6e4 * MINUTE);
      t = Math.min(j.t, l.t + Math.floor(res));
      if (t !== l.t || j.h !== l.h || a - l.vu > 864e5) {
        this.q('UPDATE joueurs SET h = ?, t = ?, depuis = ?, vu = ?, reserve = ? WHERE id = ?', j.h, t, t === l.t ? l.depuis : a, a, res - Math.max(0, t - l.t), id);
        if (t !== l.t) { this.compte(l.t, -1); this.compte(t, 1); }
        this.q('UPDATE noms SET vu = ? WHERE id = ?', a, id);
        this.haut = null;
      }
    }
    return { etat: 'ok', nom, rang: this.rang(t), total: this.total(), t };
  }
  partir(id) { const [l] = this.q('SELECT id, t FROM joueurs WHERE id = ?', id); if (l) this.ote(l); return { etat: 'ok' }; }
  /* une fois par jour : efface les joueurs qu'on n'a pas vus depuis un an, et libère leur pseudo */
  async alarm() {
    for (const l of this.q('SELECT id FROM noms WHERE vu < ? LIMIT 2000', Date.now() - AN)) this.oublier(l.id);
    this.q('DELETE FROM fins WHERE nb <= 0');
    await this.ctx.storage.setAlarm(Date.now() + 864e5);
  }
}

/* /api/classement/ : les 100 premiers ; /nom : réserver un pseudo ; /moi : donner son score ; /partir : sortir du classement ; /oublier : tout effacer */
const GESTES = ['nom', 'moi', 'partir', 'oublier'];
let vu = null; // chaque serveur de Cloudflare garde la liste 20 secondes : mille lecteurs ne dérangent le registre qu'une fois
export async function classement(req, env, chemin, dire, freine) {
  const g = env.CLASSEMENT.get(env.CLASSEMENT.idFromName('monde'));
  if (chemin === '') {
    if (req.method !== 'GET') return dire({ etat: 'inconnu' }, 405);
    if (await freine(env.FREIN, 'c')) return dire({ etat: 'trop' }, 429);
    if (!vu || Date.now() - vu.le > 2e4) vu = { le: Date.now(), v: await g.voir() };
    return dire(vu.v);
  }
  if (!GESTES.includes(chemin)) return dire({ etat: 'inconnu' }, 404);
  if (req.method !== 'POST') return dire({ etat: 'inconnu' }, 405);
  if (await freine(env.FREIN_RELAIS, 'm')) return dire({ etat: 'trop' }, 429);
  const texte = await req.text();
  let j = null;
  if (texte.length < 400) try { j = lire(JSON.parse(texte)); } catch { }
  if (!j || chemin === 'moi' && j.t < 0) return dire({ etat: 'inconnu' }, 400);
  const id = await empreinte(j.cle);
  const r = chemin === 'nom' ? await g.nommer(id, j.nom) : chemin === 'moi' ? await g.poser(id, j) : chemin === 'partir' ? await g.partir(id) : await g.oublier(id);
  if (chemin !== 'moi' || r.rang <= HAUT) vu = null;
  return dire(r);
}
