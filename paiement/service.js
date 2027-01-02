/* Mega Fight : service de paiement (Cloudflare Worker + Durable Object).
   Il demande à Stripe si le pass est payé, l'inscrit dans le registre des achats, puis fabrique le code du joueur.
   Registre : numéro de joueur, saison, date, montant et référence Stripe. Ni nom, ni e-mail, ni carte, ni adresse IP.
   Deux secrets à créer dans Cloudflare (Settings > Variables and Secrets), jamais ici :
     CLE_STRIPE   clé Stripe limitée, « Checkout Sessions » en lecture seule (rk_test_... puis rk_live_...)
     PHRASE       une longue phrase au hasard, 20 caractères ou plus, à ne plus changer */
import { DurableObject } from 'cloudflare:workers';

const ORIGINES = ['https://mega-fight.jb-maheo.workers.dev', 'https://jbmaheo-cyber.github.io'];
const PRIX = 1000, MONNAIE = 'eur'; // 10,00 €, avant réduction éventuelle
const LET = 'ABCDEFGHJKMNPQRSTUVWXYZ', JOUEUR = new RegExp('^[' + LET + ']{5}$');
// référence envoyée à Stripe : ABCDE pour la saison 1, ABCDE-2 pour la saison 2...
const REF = new RegExp('^([' + LET + ']{5})(?:-([1-9][0-9]?))?$'), SAISONS = 60;

const reel = env => /^(rk|sk)_live_/.test(env.CLE_STRIPE);

/* code de 12 lettres, propre à un joueur et à une saison ; sans la PHRASE, impossible à calculer */
async function graveur(env, joueur) {
  const t = new TextEncoder(), cle = await crypto.subtle.importKey('raw', t.encode(env.PHRASE), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return async saison => {
    const o = new Uint8Array(await crypto.subtle.sign('HMAC', cle, t.encode('mega-fight:pass-royal:' + (reel(env) ? 'reel' : 'test') + ':' + joueur + (saison > 1 ? ':' + saison : ''))));
    let c = '';
    for (const b of o) if (b < 230 && c.length < 12) c += LET[b % 23];
    return c;
  };
}

async function stripe(env, chemin) {
  const r = await fetch('https://api.stripe.com/v1/checkout/sessions' + chemin, { headers: { Authorization: 'Bearer ' + env.CLE_STRIPE } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('Stripe ' + r.status);
  return r.json();
}

const paye = s => s && s.status === 'complete' && (s.payment_status === 'paid' || s.payment_status === 'no_payment_required')
  && s.amount_subtotal === PRIX && s.currency === MONNAIE && REF.test(s.client_reference_id || '');

// une ligne du registre, tirée d'un paiement Stripe
const ligne = s => {
  const [, joueur, n] = REF.exec(s.client_reference_id);
  return { session: s.id, joueur, saison: +n || 1, le: s.created || 0, total: s.amount_total ?? null, ref: typeof s.payment_intent === 'string' ? s.payment_intent : s.id };
};
// preuve pour l'acheteur : heure de la commande, somme payée, référence retrouvable dans Stripe
const preuve = a => ({ le: a.le, total: a.total, ref: a.ref });

/* ---------- Registre des achats : un seul pour tout le jeu, avec sa petite base de données ---------- */
export class Registre extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql; this.vu = 0; this.encours = null;
    this.sql.exec('CREATE TABLE IF NOT EXISTS achats (session TEXT PRIMARY KEY, joueur TEXT NOT NULL, saison INTEGER NOT NULL, le INTEGER NOT NULL, total INTEGER, ref TEXT NOT NULL)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS par_joueur ON achats (joueur)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS etat (cle TEXT PRIMARY KEY, val TEXT NOT NULL)');
  }
  lis(cle) { const [l] = this.sql.exec('SELECT val FROM etat WHERE cle = ?', cle).toArray(); return l ? JSON.parse(l.val) : null; }
  note(cle, v) { this.sql.exec('INSERT OR REPLACE INTO etat (cle, val) VALUES (?, ?)', cle, JSON.stringify(v)); }
  etat() { return 'ok'; }
  inscrire(a) { this.sql.exec('INSERT OR IGNORE INTO achats (session, joueur, saison, le, total, ref) VALUES (?, ?, ?, ?, ?, ?)', a.session, a.joueur, a.saison, a.le, a.total, a.ref); }
  session(id) { return this.sql.exec('SELECT * FROM achats WHERE session = ?', id).toArray()[0] || null; }
  de(joueur) { return this.sql.exec('SELECT * FROM achats WHERE joueur = ? ORDER BY saison, le', joueur).toArray(); }
  /* achats d'un joueur. S'il manque ce qu'il cherche, on demande d'abord à Stripe les paiements récents */
  async chercher(joueur, saison) {
    const a = this.de(joueur);
    if (a.length && (!saison || a.some(x => x.saison === saison))) return a;
    await this.recents();
    return this.de(joueur);
  }
  // mille joueurs qui demandent ensemble ne font qu'une seule question à Stripe, et au plus une toutes les 2 secondes
  recents() {
    return this.encours ??= (async () => {
      const t = 2000 - (Date.now() - this.vu);
      if (t > 0) await new Promise(f => setTimeout(f, t));
      await this.lire({ debut: Math.floor(Date.now() / 1000), depuis: this.depart(26 * 3600), apres: '' }, 5);
    })().finally(() => { this.vu = Date.now(); this.encours = null; });
  }
  // un paiement peut être validé jusqu'à un jour après l'ouverture de la page, et certains moyens de paiement prennent plusieurs jours
  depart(marge) { const vu = this.lis('vu'); return vu ? Math.max(0, vu - marge) : 0; }
  async lire(r, pages) {
    for (let i = 0; i < pages; i++) {
      const l = await stripe(this.env, '?limit=100&status=complete&created%5Bgte%5D=' + r.depuis + (r.apres && '&starting_after=' + r.apres));
      for (const s of l.data) if (paye(s)) this.inscrire(ligne(s));
      if (!l.has_more || !l.data.length) { this.note('vu', r.debut); return null; }
      r.apres = l.data[l.data.length - 1].id;
    }
    return r;
  }
  /* toutes les heures : recoupe le registre avec Stripe, même si un acheteur n'est jamais revenu dans le jeu. Une fois par jour, remonte 15 jours */
  async recouper(heure) {
    const r = this.lis('reprise') || { debut: Math.floor(Date.now() / 1000), depuis: this.depart(heure === 3 ? 15 * 86400 : 26 * 3600), apres: '' };
    this.note('reprise', await this.lire(r, 40));
  }
}

const registre = env => env.REGISTRE && env.REGISTRE.get(env.REGISTRE.idFromName(reel(env) ? 'reel' : 'test'));

/* sans registre (service collé à la main), on relit les 300 derniers paiements, comme avant */
async function chercher(env, joueur, saison) {
  const g = registre(env);
  if (g) return g.chercher(joueur, saison);
  const a = [];
  let apres = '';
  for (let i = 0; i < 3; i++) {
    const l = await stripe(env, '?limit=100&status=complete' + apres);
    for (const s of l.data) if (paye(s)) { const x = ligne(s); if (x.joueur === joueur) a.push(x); }
    if (!l.has_more || !l.data.length) break;
    apres = '&starting_after=' + l.data[l.data.length - 1].id;
  }
  return a.sort((x, y) => x.saison - y.saison || x.le - y.le);
}

/* réponse pour un joueur : un achat par saison, et en tête celui qu'il cherche (sinon le plus récent) */
async function rendre(env, joueur, L, voulu) {
  const grave = await graveur(env, joueur), achats = [];
  for (const a of L) if (!achats.some(x => x.saison === a.saison)) achats.push({ saison: a.saison, code: await grave(a.saison), preuve: preuve(a) });
  const t = achats.find(x => x.saison === voulu) || achats[achats.length - 1];
  return { etat: 'paye', joueur, ...t, achats };
}

async function repondre(u, env) {
  if (!env.CLE_STRIPE || !env.PHRASE || env.PHRASE.length < 20) return [500, { etat: 'reglage' }];
  const q = n => u.searchParams.get(n) || '';
  const g = registre(env);
  if (u.pathname === '/') return [200, { etat: 'ok', mode: reel(env) ? 'reel' : 'test', registre: g ? await g.etat() : 'absent', saisons: 'ok' }];
  if (u.pathname === '/code') { // retour de Stripe
    if (!/^cs_[A-Za-z0-9_]{10,200}$/.test(q('session'))) return [400, { etat: 'inconnu' }];
    let a = g && await g.session(q('session'));
    if (!a) {
      const s = await stripe(env, '/' + q('session'));
      if (!s) return [404, { etat: 'inconnu' }];
      if (!paye(s)) return [200, { etat: s.status === 'complete' && s.payment_status === 'unpaid' ? 'attente' : 'refus' }];
      a = ligne(s);
      if (g) await g.inscrire(a);
    }
    return [200, await rendre(env, a.joueur, [a], a.saison)];
  }
  const joueur = q('joueur');
  if (!JOUEUR.test(joueur)) return [400, { etat: 'inconnu' }];
  if (u.pathname === '/verifier') {
    const c = q('code'), grave = await graveur(env, joueur);
    if (/^[A-Z]{12}$/.test(c)) for (let n = 1; n <= SAISONS; n++) if (c === await grave(n)) return [200, { etat: 'paye', saison: n }];
    return [200, { etat: 'refus' }];
  }
  if (u.pathname === '/retrouver') { // « J'ai déjà payé »
    const n = Math.floor(+q('saison')) || 0, L = await chercher(env, joueur, n);
    return [200, L.length ? await rendre(env, joueur, L, n) : { etat: 'refus' }];
  }
  return [404, { etat: 'inconnu' }];
}

export default {
  async fetch(req, env) {
    const o = req.headers.get('Origin'), h = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (ORIGINES.includes(o)) h['Access-Control-Allow-Origin'] = o;
    let r;
    if (req.method !== 'GET') r = [405, { etat: 'inconnu' }];
    else if (env.FREIN && !(await env.FREIN.limit({ key: req.headers.get('CF-Connecting-IP') || '' })).success) r = [429, { etat: 'panne' }];
    else try { r = await repondre(new URL(req.url), env); } catch (e) { console.log(e.message); r = [502, { etat: 'panne' }]; }
    return new Response(JSON.stringify(r[1]), { status: r[0], headers: h });
  },
  async scheduled(ev, env) {
    const g = env.CLE_STRIPE && registre(env);
    if (g) await g.recouper(new Date(ev.scheduledTime).getUTCHours());
  }
};
