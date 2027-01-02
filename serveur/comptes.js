/* Mega Fight : comptes des joueurs (Cloudflare Worker + base SQLite d'un Durable Object, offre gratuite).
   Le jeu reste servi comme avant ; ce programme ne répond qu'aux adresses /api/...
   Trois réglages à créer dans Cloudflare (mega-fight > Settings > Variables and Secrets), jamais ici :
     CLE_MAIL       clé API Brevo, pour envoyer les codes par e-mail
     EXPEDITEUR     adresse d'envoi, validée chez Brevo
     MDP_SUPPORT    mot de passe de la page /support.html, 12 caractères ou plus */
import { DurableObject } from 'cloudflare:workers';

const MIN = 6e4, HEURE = 36e5, JOUR = 864e5, AN = 365 * JOUR;
const LET = 'ABCDEFGHJKMNPQRSTUVWXYZ', JOUEUR = new RegExp('^[' + LET + ']{5}$'), CODE12 = new RegExp('^[' + LET + ']{12}$');
const MAIL = /^[^\s@<>"',;:()\[\]\\]{1,64}@[a-z0-9](?:[a-z0-9.-]{0,180}[a-z0-9])?\.[a-z]{2,24}$/i, LOGIN = /^[A-Za-z0-9_-]{3,16}$/;
/* genres acceptés dans le journal quand c'est le jeu qui les envoie ; les autres sont écrits par le serveur seul */
const GENRES = ['achat', 'evolution', 'niveau', 'cadeau', 'palier', 'partie', 'paiement', 'remise', 'version', 'erreur', 'admin', 'pass', 'horsligne'];

const txt = new TextEncoder(), hex = b => [...new Uint8Array(b)].map(v => v.toString(16).padStart(2, '0')).join('');
const hasard = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha = async t => hex(await crypto.subtle.digest('SHA-256', txt.encode(t)));
const chiffres = () => { let v; do v = crypto.getRandomValues(new Uint32Array(1))[0]; while (v >= 4294e6); return String(v % 1e6).padStart(6, '0'); };
const pareil = (a, b) => { a = String(a); b = String(b); let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1)); return d === 0; };
const entier = v => Math.max(0, Math.min(2147483647, Math.floor(+v || 0)));
async function hache(mdp, sel) {
  const k = await crypto.subtle.importKey('raw', txt.encode(mdp.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: txt.encode(sel), iterations: 100000 }, k, 256));
}
const voile = m => { const [a, b] = m.split('@'); return a.slice(0, 2) + '•••@' + b; };
const court = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').slice(0, n);
class Refus extends Error { constructor(code, statut = 400, plus = {}) { super(code); this.statut = statut; this.plus = plus; } }

export class Comptes extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.env = env; this.q = ctx.storage.sql; this.freins = new Map();
    this.q.exec(`
      CREATE TABLE IF NOT EXISTS comptes(id TEXT PRIMARY KEY, login TEXT UNIQUE, nom TEXT, mail TEXT, sel TEXT, hash TEXT, cree INT, vu INT, version INT DEFAULT 0, rev INT DEFAULT 0, sauve TEXT DEFAULT '', joueur TEXT DEFAULT '', paye INT DEFAULT 0, essais INT DEFAULT 0, bloque INT DEFAULT 0);
      CREATE INDEX IF NOT EXISTS parMail ON comptes(mail); CREATE INDEX IF NOT EXISTS parJoueur ON comptes(joueur);
      CREATE TABLE IF NOT EXISTS attente(id TEXT PRIMARY KEY, login TEXT, nom TEXT, mail TEXT, sel TEXT, hash TEXT, code TEXT, expire INT, essais INT DEFAULT 0, dernier INT, envois INT DEFAULT 1);
      CREATE TABLE IF NOT EXISTS oublis(compte TEXT PRIMARY KEY, code TEXT, expire INT, essais INT DEFAULT 0, dernier INT);
      CREATE TABLE IF NOT EXISTS sessions(jeton TEXT PRIMARY KEY, compte TEXT, cree INT, vu INT, appareil TEXT);
      CREATE INDEX IF NOT EXISTS parCompte ON sessions(compte);
      CREATE TABLE IF NOT EXISTS journal(n INTEGER PRIMARY KEY AUTOINCREMENT, compte TEXT, t INT, ta INT, genre TEXT, texte TEXT, version INT);
      CREATE INDEX IF NOT EXISTS journalCompte ON journal(compte, n);
      CREATE TABLE IF NOT EXISTS copies(n INTEGER PRIMARY KEY AUTOINCREMENT, compte TEXT, t INT, raison TEXT, sauve TEXT);
      CREATE INDEX IF NOT EXISTS copiesCompte ON copies(compte, n);
      CREATE TABLE IF NOT EXISTS reglages(k TEXT PRIMARY KEY, v TEXT);`);
  }
  un(s, ...a) { return this.q.exec(s, ...a).toArray()[0]; }
  tous(s, ...a) { return this.q.exec(s, ...a).toArray(); }
  /* frein : au plus n demandes par durée, gardé en mémoire seulement (aucune adresse IP n'est enregistrée) */
  frein(cle, n, duree) {
    const t = Date.now(), v = this.freins.get(cle); if (this.freins.size > 5000) this.freins.clear();
    if (!v || t - v.t > duree) { this.freins.set(cle, { n: 1, t }); return; }
    if (++v.n > n) throw new Refus('trop', 429);
  }
  note(compte, genre, texte, version = 0, ta = 0) { this.q.exec('INSERT INTO journal(compte,t,ta,genre,texte,version) VALUES(?,?,?,?,?,?)', compte, Date.now(), ta, genre, court(texte, 400), version | 0); }
  copie(compte, raison, sauve) {
    if (!sauve) return;
    this.q.exec('INSERT INTO copies(compte,t,raison,sauve) VALUES(?,?,?,?)', compte, Date.now(), raison, sauve);
    this.q.exec("DELETE FROM copies WHERE compte=? AND raison='jour' AND n NOT IN (SELECT n FROM copies WHERE compte=? AND raison='jour' ORDER BY n DESC LIMIT 30)", compte, compte);
  }
  async mail(a, sujet, lignes) {
    const jour = new Date().toISOString().slice(0, 10), c = JSON.parse(this.un("SELECT v FROM reglages WHERE k='mails'")?.v || '{}'), n = c.jour === jour ? c.n : 0;
    if (n >= 280) throw new Refus('mailplein', 503);
    const html = `<div style="font:17px/1.5 Georgia,serif;color:#1c1622;max-width:480px"><h2 style="margin:0 0 12px">Mega Fight</h2>${lignes.map(l => `<p style="margin:0 0 12px">${l}</p>`).join('')}</div>`;
    const r = await fetch(this.env.URL_MAIL || 'https://api.brevo.com/v3/smtp/email', { method: 'POST', headers: { 'api-key': this.env.CLE_MAIL, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ sender: { name: 'Mega Fight', email: this.env.EXPEDITEUR }, to: [{ email: a }], subject: sujet, htmlContent: html, textContent: lignes.join('\n\n').replace(/<[^>]+>/g, '') }) });
    const ok = r.ok, d = ok ? '' : court(await r.text(), 300);
    this.q.exec("INSERT OR REPLACE INTO reglages VALUES('mails',?)", JSON.stringify({ jour, n: n + 1, dernier: Date.now(), erreur: ok ? '' : r.status + ' ' + d }));
    if (!ok) { console.log('envoi du mail refusé', r.status, d); throw new Refus('mail', 502); }
  }
  async session(compte, appareil) {
    const jeton = hasard(32), t = Date.now();
    this.q.exec('INSERT INTO sessions VALUES(?,?,?,?,?)', await sha(jeton), compte, t, t, appareil);
    this.q.exec('DELETE FROM sessions WHERE compte=? AND jeton NOT IN (SELECT jeton FROM sessions WHERE compte=? ORDER BY vu DESC LIMIT 10)', compte, compte);
    return jeton;
  }
  async qui(jeton) {
    if (!/^[0-9a-f]{64}$/.test(jeton || '')) return null;
    const h = await sha(jeton), s = this.un('SELECT * FROM sessions WHERE jeton=?', h); if (!s) return null;
    if (Date.now() - s.vu > 400 * JOUR) { this.q.exec('DELETE FROM sessions WHERE jeton=?', h); return null; }
    if (Date.now() - s.vu > HEURE) this.q.exec('UPDATE sessions SET vu=? WHERE jeton=?', Date.now(), h);
    const c = this.un('SELECT * FROM comptes WHERE id=?', s.compte); return c ? { ...c, _jeton: h, _appareil: s.appareil } : null;
  }
  vue(c) { return { connu: true, nom: c.nom, mail: voile(c.mail), rev: c.rev, sauve: c.sauve ? JSON.parse(c.sauve) : null }; }
  propre(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Refus('sauve');
    const o = { ...s, admin: false, god: false }, t = JSON.stringify(o); if (t.length > 6e4) throw new Refus('sauve');
    return [o, t];
  }
  journalJeu(c, l, version) {
    if (!Array.isArray(l)) return 0; let n = 0;
    for (const e of l.slice(0, 120)) { if (e && GENRES.includes(e.g)) this.note(c.id, e.g, e.d, e.v || version, Math.min(Date.now(), entier(+e.t / 1e3) * 1e3)); n++; }
    return n;
  }
  ecrit(c, sauve, version, raison) {
    const [o, t] = this.propre(sauve), avant = c.sauve ? JSON.parse(c.sauve) : null, maintenant = Date.now();
    const d = this.un("SELECT t FROM copies WHERE compte=? AND raison='jour' ORDER BY n DESC LIMIT 1", c.id);
    if (avant && (!d || maintenant - d.t > 20 * HEURE)) this.copie(c.id, 'jour', c.sauve);
    if (raison) this.copie(c.id, raison, c.sauve);
    const j = JOUEUR.test(o.pid) ? o.pid : c.joueur, rev = c.rev + 1;
    this.q.exec('UPDATE comptes SET sauve=?, rev=?, vu=?, version=?, joueur=? WHERE id=?', t, rev, maintenant, version, j, c.id);
    if (avant) { // gros sauts : seulement notés, jamais corrigés
      const max = { coins: 3000, gems: 250, xp: 400 }, mot = { coins: 'pièces', gems: 'gemmes', xp: 'XP' }, e = Object.keys(max).map(k => [k, (+o[k] || 0) - (+avant[k] || 0)]).filter(([k, v]) => v > max[k]);
      if (e.length) this.note(c.id, 'ecart', 'Hausse rapide : ' + e.map(([k, v]) => '+' + v + ' ' + mot[k]).join(', '), version);
      if (avant.pid && o.pid && avant.pid !== o.pid) this.note(c.id, 'joueur', 'Numéro de joueur ' + avant.pid + ' devient ' + o.pid, version);
    }
    return { rev, o };
  }
  /* le pass royal est vérifié auprès du service de paiement, jamais cru sur parole */
  async verifiePass(id, o) {
    const c = this.un('SELECT * FROM comptes WHERE id=?', id); if (!c || c.paye || !o.roy || !this.env.PASSE || !JOUEUR.test(o.pid)) return;
    try {
      const r = await this.env.PASSE.fetch('https://passe/' + (CODE12.test(o.rc) ? 'verifier?joueur=' + o.pid + '&code=' + o.rc : 'retrouver?joueur=' + o.pid)), j = await r.json();
      if (j.etat === 'paye') { this.q.exec('UPDATE comptes SET paye=1 WHERE id=?', id); this.note(id, 'paye', 'Pass royal : paiement confirmé par Stripe, joueur ' + o.pid); }
      else if (j.etat === 'refus' && !this.un("SELECT n FROM journal WHERE compte=? AND genre='nonpaye'", id)) this.note(id, 'nonpaye', 'Pass royal ouvert sans paiement Stripe (cadeau, administrateur ou code), joueur ' + o.pid);
    } catch (e) { console.log('service du pass', e.message); }
  }
  async codeMail(a, code, pourquoi) { await this.mail(a, code + ' est ton code Mega Fight', [pourquoi, `<b style="font-size:30px;letter-spacing:6px">${code}</b>`, 'Ce code est valable 15 minutes. Ne le donne à personne.', "Si vous n'avez rien demandé, ignorez ce message : rien ne sera créé ni modifié."]); }

  async fetch(req) {
    const u = new URL(req.url), b = req.method === 'POST' ? await req.json().catch(() => ({})) || {} : {}, h = k => req.headers.get(k) || '';
    try { return Response.json(await this.agir(u.pathname.slice(5), b, u, h('x-ip'), h('x-jeton'), h('x-app'))); }
    catch (e) { if (e instanceof Refus) return Response.json({ erreur: e.message, ...e.plus }, { status: e.statut }); console.log('erreur', u.pathname, e.stack); return Response.json({ erreur: 'panne' }, { status: 500 }); }
  }
  async agir(quoi, b, u, ip, jeton, app) {
    const t = Date.now(), version = entier(b.version), pret = !!(this.env.CLE_MAIL && this.env.EXPEDITEUR);
    if (quoi.startsWith('support/')) return this.support(quoi.slice(8), b, u, ip, jeton);
    if (quoi === 'moi') { this.frein('moi' + ip, 120, MIN); const c = await this.qui(jeton); return c ? this.vue(c) : { connu: false, pret }; }

    if (quoi === 'inscrire') {
      if (!pret) throw new Refus('mail', 503);
      const nom = String(b.login || '').trim(), mail = String(b.mail || '').trim().toLowerCase(), mdp = String(b.mdp || '');
      if (!LOGIN.test(nom)) throw new Refus('login'); if (!MAIL.test(mail)) throw new Refus('adresse'); if (mdp.length < 8 || mdp.length > 100) throw new Refus('mdp');
      if (mdp.toLowerCase().includes(nom.toLowerCase())) throw new Refus('mdpfacile'); if (b.accord !== true) throw new Refus('accord');
      this.frein('ins' + ip, 12, HEURE); this.frein('m' + mail, 6, HEURE);
      if (this.un('SELECT id FROM comptes WHERE login=?', nom.toLowerCase())) throw new Refus('pris');
      if (this.un('SELECT count(*) n FROM comptes WHERE mail=?', mail).n >= 5) throw new Refus('mailmax');
      const id = hasard(16), sel = hasard(16), code = chiffres(), hash = await hache(mdp, sel);
      this.q.exec('INSERT INTO attente(id,login,nom,mail,sel,hash,code,expire,dernier) VALUES(?,?,?,?,?,?,?,?,?)', id, nom.toLowerCase(), nom, mail, sel, hash, await sha(id + code), t + 15 * MIN, t);
      await this.codeMail(mail, code, `Bonjour, un compte Mega Fight « ${nom} » est en cours de création avec cette adresse. Voici le code à taper dans le jeu :`);
      return { id, mail: voile(mail) };
    }
    if (quoi === 'renvoyer') {
      const a = this.un('SELECT * FROM attente WHERE id=?', String(b.id || '')); if (!a) throw new Refus('perdu');
      if (t - a.dernier < MIN) throw new Refus('patience', 429, { reste: Math.ceil((MIN - t + a.dernier) / 1e3) }); if (a.envois >= 5) throw new Refus('trop', 429);
      const code = chiffres(); this.q.exec('UPDATE attente SET code=?, expire=?, essais=0, dernier=?, envois=envois+1 WHERE id=?', await sha(a.id + code), t + 15 * MIN, t, a.id);
      await this.codeMail(a.mail, code, `Voici un nouveau code pour créer le compte Mega Fight « ${a.nom} » :`); return { ok: 1 };
    }
    if (quoi === 'confirmer') {
      this.frein('conf' + ip, 40, HEURE);
      const a = this.un('SELECT * FROM attente WHERE id=?', String(b.id || '')); if (!a) throw new Refus('perdu');
      if (t > a.expire) throw new Refus('vieux'); if (a.essais >= 5) throw new Refus('tropcode', 429);
      this.q.exec('UPDATE attente SET essais=essais+1 WHERE id=?', a.id);
      if (!pareil(await sha(a.id + String(b.code || '').replace(/\D/g, '')), a.code)) throw new Refus('code', 400, { reste: 4 - a.essais });
      if (this.un('SELECT id FROM comptes WHERE login=?', a.login)) throw new Refus('pris');
      const [o] = this.propre(b.sauve || {}), id = hasard(12);
      this.q.exec('INSERT INTO comptes(id,login,nom,mail,sel,hash,cree,vu,version) VALUES(?,?,?,?,?,?,?,?,?)', id, a.login, a.nom, a.mail, a.sel, a.hash, t, t, version); this.q.exec('DELETE FROM attente WHERE id=?', a.id);
      this.note(id, 'creation', `Compte créé, e-mail vérifié. Partie reprise : ${+o.coins || 0} pièces, ${+o.gems || 0} gemmes, ${+o.xp || 0} XP`, version);
      const c = this.un('SELECT * FROM comptes WHERE id=?', id); this.journalJeu(c, b.journal, version); const r = this.ecrit(c, o, version); await this.verifiePass(id, r.o);
      this.note(id, 'connexion', app, version); return { ...this.vue(this.un('SELECT * FROM comptes WHERE id=?', id)), jeton: await this.session(id, app) };
    }
    if (quoi === 'entrer') {
      this.frein('ent' + ip, 30, 10 * MIN);
      const l = String(b.login || '').trim().toLowerCase(), c = this.un('SELECT * FROM comptes WHERE login=?', l), h = await hache(String(b.mdp || '').slice(0, 100), c ? c.sel : 'personne');
      if (c && c.bloque > t) throw new Refus('bloque', 429, { reste: Math.ceil((c.bloque - t) / MIN) });
      if (!c || !pareil(h, c.hash)) {
        if (c) { const n = this.un('SELECT essais FROM comptes WHERE id=?', c.id).essais + 1; this.q.exec('UPDATE comptes SET essais=?, bloque=? WHERE id=?', n >= 8 ? 0 : n, n >= 8 ? t + 15 * MIN : 0, c.id); if (n >= 8) this.note(c.id, 'blocage', '8 mots de passe faux : connexion bloquée 15 minutes'); }
        throw new Refus('faux', 401);
      }
      this.q.exec('UPDATE comptes SET essais=0, bloque=0, vu=? WHERE id=?', t, c.id); this.note(c.id, 'connexion', app, version);
      return { ...this.vue(c), jeton: await this.session(c.id, app) };
    }
    if (quoi === 'oubli') {
      if (!pret) throw new Refus('mail', 503); this.frein('oub' + ip, 10, HEURE);
      const l = String(b.login || '').trim().toLowerCase(), L = l.includes('@') ? this.tous('SELECT * FROM comptes WHERE mail=?', l) : this.tous('SELECT * FROM comptes WHERE login=?', l);
      try {
        if (L.length > 1) { this.frein('m' + l, 4, HEURE); await this.mail(l, 'Tes identifiants Mega Fight', ['Plusieurs comptes utilisent cette adresse : <b>' + L.map(c => c.nom).join('</b>, <b>') + '</b>.', "Dans le jeu, touche « Mot de passe oublié » et tape l'identifiant voulu."]); }
        else if (L[0]) {
          const c = L[0], o = this.un('SELECT * FROM oublis WHERE compte=?', c.id);
          if (!o || t - o.dernier > MIN) { this.frein('m' + c.mail, 6, HEURE); const code = chiffres(); this.q.exec('INSERT OR REPLACE INTO oublis VALUES(?,?,?,0,?)', c.id, await sha(c.id + code), t + 15 * MIN, t); await this.codeMail(c.mail, code, `Voici le code pour choisir un nouveau mot de passe. Identifiant du compte : <b>${c.nom}</b>.`); }
        }
      } catch (e) { if (!(e instanceof Refus) || e.message !== 'trop') throw e; }
      return { ok: 1 }; // même réponse si le compte n'existe pas
    }
    if (quoi === 'nouveau') {
      this.frein('nouv' + ip, 30, HEURE); const l = String(b.login || '').trim().toLowerCase(), mdp = String(b.mdp || ''); if (mdp.length < 8 || mdp.length > 100) throw new Refus('mdp');
      const c = l.includes('@') ? this.un('SELECT * FROM comptes WHERE mail=?', l) : this.un('SELECT * FROM comptes WHERE login=?', l), o = c && this.un('SELECT * FROM oublis WHERE compte=?', c.id);
      if (!o) throw new Refus('code'); if (t > o.expire) throw new Refus('vieux'); if (o.essais >= 5) throw new Refus('tropcode', 429); if (mdp.toLowerCase().includes(c.login)) throw new Refus('mdpfacile');
      this.q.exec('UPDATE oublis SET essais=essais+1 WHERE compte=?', c.id);
      if (!pareil(await sha(c.id + String(b.code || '').replace(/\D/g, '')), o.code)) throw new Refus('code', 400, { reste: 4 - o.essais });
      const sel = hasard(16), h = await hache(mdp, sel); this.q.exec('UPDATE comptes SET sel=?, hash=?, essais=0, bloque=0, vu=? WHERE id=?', sel, h, t, c.id); this.q.exec('DELETE FROM oublis WHERE compte=?', c.id); this.q.exec('DELETE FROM sessions WHERE compte=?', c.id);
      this.note(c.id, 'motdepasse', 'Mot de passe changé avec un code par e-mail, autres appareils déconnectés'); this.note(c.id, 'connexion', app, version);
      return { ...this.vue(c), jeton: await this.session(c.id, app) };
    }

    const c = await this.qui(jeton); if (!c) throw new Refus('inconnu', 401);
    if (quoi === 'sauver') {
      this.frein('sau' + c.id, 60, 10 * MIN);
      const J = Array.isArray(b.journal) ? b.journal : [], conflit = b.base !== c.rev && !b.force; if (!conflit) this.propre(b.sauve);
      const recus = this.journalJeu(c, J, version);
      if (version && c.version && version !== c.version) this.note(c.id, 'version', `Version ${c.version} puis ${version}, ${app}`, version);
      if (conflit) { this.q.exec('UPDATE comptes SET version=? WHERE id=?', version, c.id); return { conflit: 1, recus, ...this.vue(c) }; }
      if (b.force) this.note(c.id, 'conflit', 'Deux parties différentes : le joueur a gardé celle de cet appareil, ' + app, version);
      const r = this.ecrit(c, b.sauve, version, b.force ? 'partie du serveur écartée' : J.some(e => e && e.g === 'remise') ? 'avant remise à zéro' : ''); await this.verifiePass(c.id, r.o); return { rev: r.rev, recus };
    }
    if (quoi === 'garder') { this.copie(c.id, "partie de l'appareil écartée", this.propre(b.sauve)[1]); this.note(c.id, 'conflit', 'Deux parties différentes : le joueur a gardé celle du serveur, ' + app, version); return { ok: 1 }; }
    if (quoi === 'sortir') { this.q.exec('DELETE FROM sessions WHERE jeton=?', c._jeton); this.note(c.id, 'deconnexion', c._appareil, version); return { ok: 1, sorti: 1 }; }
    throw new Refus('inconnu', 404);
  }

  /* ---------- Console d'assistance ---------- */
  async support(quoi, b, u, ip, jeton) {
    const m = this.env.MDP_SUPPORT || ''; if (m.length < 12) throw new Refus('reglage', 503);
    if (quoi === 'entrer') {
      this.frein('sup' + ip, 6, 15 * MIN); this.frein('sup', 40, HEURE); if (!pareil(await sha(String(b.mdp || '')), await sha(m))) throw new Refus('faux', 401);
      const j = hasard(32); this.q.exec("INSERT OR REPLACE INTO reglages VALUES('support',?)", JSON.stringify({ j: await sha(j + m), t: Date.now() })); return { jeton: j, ok: 1 };
    }
    const s = JSON.parse(this.un("SELECT v FROM reglages WHERE k='support'")?.v || '{}'); if (!jeton || !s.j || Date.now() - s.t > 12 * HEURE || !pareil(await sha(jeton + m), s.j)) throw new Refus('faux', 401);
    const q = k => u.searchParams.get(k) || '', n = (s, ...a) => this.un(s, ...a).n;
    if (quoi === 'etat') return { comptes: n('SELECT count(*) n FROM comptes'), actifs: n('SELECT count(*) n FROM comptes WHERE vu>?', Date.now() - 7 * JOUR), passes: n('SELECT count(*) n FROM comptes WHERE paye=1'), mails: JSON.parse(this.un("SELECT v FROM reglages WHERE k='mails'")?.v || 'null'), octets: this.q.databaseSize, pret: !!(this.env.CLE_MAIL && this.env.EXPEDITEUR), passe: !!this.env.PASSE,
      erreurs: this.tous("SELECT j.t,j.texte,j.version,c.nom FROM journal j JOIN comptes c ON c.id=j.compte WHERE j.genre='erreur' ORDER BY j.n DESC LIMIT 20") };
    if (quoi === 'chercher') { const x = '%' + q('q').trim().toLowerCase().replace(/[%_]/g, '') + '%'; return { liste: this.tous('SELECT id,nom,mail,joueur,cree,vu,version,paye FROM comptes WHERE login LIKE ? OR mail LIKE ? OR lower(joueur) LIKE ? ORDER BY vu DESC LIMIT 50', x, x, x) }; }
    const id = q('id') || String(b.id || ''), c = this.un('SELECT * FROM comptes WHERE id=?', id); if (!c) throw new Refus('inconnu', 404);
    if (quoi === 'fiche') return { id, nom: c.nom, mail: c.mail, joueur: c.joueur, cree: c.cree, vu: c.vu, version: c.version, rev: c.rev, paye: c.paye, sauve: c.sauve ? JSON.parse(c.sauve) : null, appareils: this.tous('SELECT cree,vu,appareil FROM sessions WHERE compte=? ORDER BY vu DESC', id),
      copies: this.tous('SELECT n,t,raison,sauve FROM copies WHERE compte=? ORDER BY n DESC LIMIT 60', id).map(k => { const o = JSON.parse(k.sauve); return { n: k.n, t: k.t, raison: k.raison, coins: o.coins, gems: o.gems, xp: o.xp }; }), journal: this.tous('SELECT n,t,ta,genre,texte,version FROM journal WHERE compte=? AND n<? ORDER BY n DESC LIMIT 500', id, entier(q('avant')) || 9e15) };
    if (quoi === 'restaurer') { const k = this.un('SELECT * FROM copies WHERE n=? AND compte=?', entier(b.n), id); if (!k) throw new Refus('inconnu', 404); this.copie(id, 'avant restauration', c.sauve); this.q.exec('UPDATE comptes SET sauve=?, rev=rev+1000 WHERE id=?', k.sauve, id); this.note(id, 'support', 'Assistance : partie du ' + new Date(k.t).toISOString().slice(0, 16).replace('T', ' à ') + ' (heure UTC) remise en place'); return { ok: 1 }; }
    if (quoi === 'deconnecter') { this.q.exec('DELETE FROM sessions WHERE compte=?', id); this.q.exec('UPDATE comptes SET bloque=0, essais=0 WHERE id=?', id); this.note(id, 'support', 'Assistance : tous les appareils déconnectés'); return { ok: 1 }; }
    if (quoi === 'supprimer') { if (String(b.nom) !== c.nom) throw new Refus('nom'); this.efface(id); return { ok: 1 }; }
    throw new Refus('inconnu', 404);
  }
  efface(id) { for (const T of ['journal', 'copies', 'sessions', 'oublis']) this.q.exec('DELETE FROM ' + T + ' WHERE compte=?', id); this.q.exec('DELETE FROM comptes WHERE id=?', id); }
  /* ménage : parties jouées et erreurs 90 jours, comptes inutilisés 3 ans */
  menage() {
    const t = Date.now(); this.q.exec("DELETE FROM journal WHERE t<? AND genre IN ('partie','erreur','connexion','horsligne')", t - 90 * JOUR); this.q.exec('DELETE FROM attente WHERE expire<?', t - JOUR); this.q.exec('DELETE FROM oublis WHERE expire<?', t - JOUR); this.q.exec('DELETE FROM sessions WHERE vu<?', t - 400 * JOUR);
    for (const c of this.tous('SELECT id FROM comptes WHERE vu<? LIMIT 50', t - 3 * AN)) this.efface(c.id);
  }
}

/* nom simple de l'appareil : pas d'empreinte, juste « iPhone, Safari » */
function appareil(a) {
  const s = /iPad|Macintosh.*Mobile/.test(a) ? 'iPad' : /iPhone/.test(a) ? 'iPhone' : /Android/.test(a) ? 'Android' : /Windows/.test(a) ? 'Windows' : /Macintosh/.test(a) ? 'Mac ou iPad' : /Linux/.test(a) ? 'Linux' : 'Autre';
  return s + ', ' + (/Edg/.test(a) ? 'Edge' : /SamsungBrowser/.test(a) ? 'Samsung' : /CriOS|Chrome/.test(a) ? 'Chrome' : /FxiOS|Firefox/.test(a) ? 'Firefox' : /Safari/.test(a) ? 'Safari' : 'navigateur');
}
const LECTURES = ['moi', 'support/etat', 'support/chercher', 'support/fiche'], ENT = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const non = (e, s) => new Response(JSON.stringify({ erreur: e }), { status: s, headers: ENT });
export default {
  async fetch(req, env) {
    const u = new URL(req.url), quoi = u.pathname.slice(5), sup = quoi.startsWith('support/'); if (!u.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    if (!env.COMPTES) return non('reglage', 503);
    const lit = LECTURES.includes(quoi); if (req.method !== (lit ? 'GET' : 'POST')) return non('inconnu', 405);
    /* seules les pages du jeu peuvent parler au service : en-tête particulier et même origine */
    const o = req.headers.get('Origin'); if (req.headers.get('X-Mega') !== '1' || o && o !== u.origin) return non('origine', 403);
    let corps; if (!lit) { corps = await req.text(); if (corps.length > 2e5) return non('gros', 413); }
    const nom = sup ? 'mfs' : 'mf', c = (req.headers.get('Cookie') || '').match(new RegExp('(?:^|; )' + nom + '=([0-9a-f]{64})'));
    let r; try { r = await env.COMPTES.get(env.COMPTES.idFromName('v1')).fetch('https://do' + u.pathname + u.search, { method: req.method, body: corps, headers: { 'x-ip': req.headers.get('CF-Connecting-IP') || '', 'x-jeton': c ? c[1] : '', 'x-app': appareil(req.headers.get('User-Agent') || '') } }); } catch (e) { console.log('base', e.message); return non('panne', 503); }
    const j = await r.json(), h = new Headers(ENT), pose = (v, age) => h.append('Set-Cookie', `${nom}=${v}; Path=/api${sup ? '/support' : ''}; Max-Age=${age}; HttpOnly; Secure; SameSite=${sup ? 'Strict' : 'Lax'}`);
    if (j.jeton) { pose(j.jeton, sup ? 43200 : 34560000); delete j.jeton; } else if (j.sorti) pose('', 0); else if (quoi === 'moi' && j.connu && c) pose(c[1], 34560000); // 400 jours, renouvelés à chaque visite
    return new Response(JSON.stringify(j), { status: r.status, headers: h });
  },
  async scheduled(e, env) { await env.COMPTES.get(env.COMPTES.idFromName('v1')).menage(); }
};
