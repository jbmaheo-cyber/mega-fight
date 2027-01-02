/* Mega Fight : serveur de rencontre des joueurs (Cloudflare Worker + Durable Object).
   Une salle par code de partie. Elle présente les appareils l'un à l'autre, puis ils jouent en direct.
   Rien n'est enregistré ici : ni nom, ni adresse IP, ni partie. Le classement public est à part, dans classement.js.
   Deux secrets facultatifs pour le relais (mega-fight > Settings > Variables and Secrets), jamais ici :
     TURN_KEY_ID          identifiant de la clé TURN
     TURN_KEY_API_TOKEN   secret de la clé TURN */
import { DurableObject } from 'cloudflare:workers';
import { Classement, classement } from './classement.js';
export { Classement };

const ORIGINES = ['https://mega-fight.jb-maheo.workers.dev', 'https://jbmaheo-cyber.github.io'];
const LET = '[ABCDEFGHJKMNPQRSTUVWXYZ]{5}', CODE = new RegExp('^' + LET + '$'), ID = new RegExp('^mega-fight-jb-(' + LET + ')(-[a-z0-9]{8,24})?$');
const GENRES = ['OFFER', 'ANSWER', 'CANDIDATE', 'LEAVE'], MAXS = 12, DUREE = 4 * 3600;
const STUN = [{ urls: ['stun:stun.cloudflare.com:3478'] }];

export class Salle extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // le battement de cœur est répondu par Cloudflare sans réveiller la salle
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"HEARTBEAT"}', '{"type":"OK"}'));
  }
  // un téléphone en veille garde sa prise ouverte mais ne donne plus signe de vie : au bout de 25 secondes, il compte comme parti
  vivant(w) { const b = this.ctx.getWebSocketAutoResponseTimestamp(w); return w.readyState === 1 && Date.now() - Math.max(b ? +b : 0, w.deserializeAttachment().ne) < 25e3; }
  qui(id) { return this.ctx.getWebSockets(id).find(w => this.vivant(w)); }
  async fetch(req) {
    const u = new URL(req.url), id = u.searchParams.get('id');
    if (u.pathname.endsWith('/partie')) return Response.json({ la: !!this.qui(id) });
    const jeton = u.searchParams.get('token') || '', [client, ws] = Object.values(new WebSocketPair());
    const avant = this.qui(id), refus = avant && avant.deserializeAttachment().jeton !== jeton ? 'ID-TAKEN' : !avant && this.ctx.getWebSockets().filter(w => this.vivant(w)).length >= MAXS ? 'ERROR' : '';
    if (refus) { ws.accept(); ws.send(JSON.stringify({ type: refus, payload: { msg: 'salle' } })); ws.close(1008, refus); return new Response(null, { status: 101, webSocket: client }); }
    for (const w of this.ctx.getWebSockets(id)) try { w.close(1000, 'remplace'); } catch { }
    this.ctx.acceptWebSocket(ws, [id]); ws.serializeAttachment({ id, jeton, n: 0, t: Date.now(), ne: Date.now() });
    ws.send('{"type":"OPEN"}');
    return new Response(null, { status: 101, webSocket: client });
  }
  webSocketMessage(ws, texte) {
    const a = ws.deserializeAttachment(), t = Date.now();
    if (t - a.t > 1e4) { a.t = t; a.n = 0; } // au plus 400 messages en 10 secondes
    a.n++; ws.serializeAttachment(a);
    if (typeof texte !== 'string' || texte.length > 65536 || a.n > 400) return ws.close(1008, 'trop');
    let m; try { m = JSON.parse(texte); } catch { return; }
    if (!m || !GENRES.includes(m.type) || typeof m.dst !== 'string') return;
    const w = this.qui(m.dst);
    if (w) w.send(JSON.stringify({ type: m.type, src: a.id, dst: m.dst, payload: m.payload }));
    else if (m.type === 'OFFER') ws.send(JSON.stringify({ type: 'EXPIRE', src: m.dst, dst: a.id, payload: {} }));
  }
  webSocketClose(ws, code) { try { ws.close(code === 1006 || code === 1005 ? 1000 : code); } catch { } }
  webSocketError() { }
}

/* accès au relais : des identifiants valables 4 heures. La clé reste ici */
async function glace(env) {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return { relais: false, iceServers: STUN };
  const r = await fetch('https://rtc.live.cloudflare.com/v1/turn/keys/' + encodeURIComponent(env.TURN_KEY_ID.trim()) + '/credentials/generate-ice-servers',
    { method: 'POST', headers: { Authorization: 'Bearer ' + env.TURN_KEY_API_TOKEN.trim(), 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: DUREE }) });
  if (!r.ok) { console.log('relais : réponse ' + r.status); return { relais: false, erreur: r.status, iceServers: STUN }; }
  const j = await r.json();
  return { relais: true, iceServers: j.iceServers };
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url), q = n => u.searchParams.get(n) || '', o = req.headers.get('Origin'), bon = ORIGINES.includes(o) || env.ESSAI === 'oui';
    if (!u.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    const h = { 'Cache-Control': 'no-store', Vary: 'Origin' }; if (bon && o) h['Access-Control-Allow-Origin'] = o;
    const dire = (j, status = 200) => Response.json(j, { status, headers: h });
    const clas = u.pathname.startsWith('/api/classement/');
    if (req.method !== 'GET' && !clas) return dire({ etat: 'inconnu' }, 405);
    try {
      const freine = async (b, n) => b && !(await b.limit({ key: n + (req.headers.get('CF-Connecting-IP') || '') })).success;
      const salle = code => env.SALLES.get(env.SALLES.idFromName(code));
      if (u.pathname === '/api/reseau/') { // page de contrôle, sans rien de secret
        if (await freine(env.FREIN_RELAIS, 'e')) return dire({ etat: 'trop' }, 429);
        const g = await glace(env); return dire({ etat: 'ok', relais: g.relais ? 'ok' : g.erreur ? 'cle refusee (' + g.erreur + ')' : 'a regler' });
      }
      // un autre site ne peut pas se servir du relais : le navigateur annonce toujours l'origine, sauf sur la même adresse
      if (o && !bon || !o && req.headers.get('Sec-Fetch-Site') === 'cross-site') return dire({ etat: 'refus' }, 403);
      if (clas) return await classement(req, env, u.pathname.slice(16), dire, freine);
      if (u.pathname === '/api/reseau/glace') { if (await freine(env.FREIN_RELAIS, 'g')) return dire({ etat: 'trop' }, 429); return dire(await glace(env)); }
      if (u.pathname === '/api/reseau/partie') {
        if (!CODE.test(q('code'))) return dire({ etat: 'inconnu' }, 400);
        if (await freine(env.FREIN, 'p')) return dire({ etat: 'trop' }, 429);
        const r = await salle(q('code')).fetch('https://salle/partie?id=mega-fight-jb-' + q('code')); return dire(await r.json());
      }
      if (u.pathname === '/api/reseau/peerjs') {
        const m = ID.exec(q('id'));
        if (!m || q('token').length > 64) return dire({ etat: 'inconnu' }, 400);
        if (req.headers.get('Upgrade') !== 'websocket') return dire({ etat: 'inconnu' }, 426);
        if (await freine(env.FREIN, 'w')) return dire({ etat: 'trop' }, 429);
        return salle(m[1]).fetch(req);
      }
      return dire({ etat: 'inconnu' }, 404);
    } catch (e) { console.log('panne : ' + e.message); return dire({ etat: 'panne' }, 502); }
  }
};
