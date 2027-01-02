/* Mega Fight : service de paiement (Cloudflare Worker).
   Il demande à Stripe si le pass est payé, puis fabrique le code du joueur.
   Deux secrets à créer dans Cloudflare (Settings > Variables and Secrets), jamais ici :
     CLE_STRIPE   clé Stripe limitée, « Checkout Sessions » en lecture seule (rk_test_... puis rk_live_...)
     PHRASE       une longue phrase au hasard, 20 caractères ou plus, à ne plus changer */
const ORIGINES = ['https://mega-fight.jb-maheo.workers.dev', 'https://jbmaheo-cyber.github.io'];
const PRIX = 1000, MONNAIE = 'eur'; // 10,00 €, avant réduction éventuelle
const LET = 'ABCDEFGHJKMNPQRSTUVWXYZ', JOUEUR = new RegExp('^[' + LET + ']{5}$');

const reel = env => /^(rk|sk)_live_/.test(env.CLE_STRIPE);

/* code de 12 lettres, propre à un joueur ; sans la PHRASE, impossible à calculer */
async function code(env, joueur) {
  const t = new TextEncoder(), cle = await crypto.subtle.importKey('raw', t.encode(env.PHRASE), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const o = new Uint8Array(await crypto.subtle.sign('HMAC', cle, t.encode('mega-fight:pass-royal:' + (reel(env) ? 'reel' : 'test') + ':' + joueur)));
  let c = '';
  for (const b of o) if (b < 230 && c.length < 12) c += LET[b % 23];
  return c;
}

async function stripe(env, chemin) {
  const r = await fetch('https://api.stripe.com/v1/checkout/sessions' + chemin, { headers: { Authorization: 'Bearer ' + env.CLE_STRIPE } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('Stripe ' + r.status);
  return r.json();
}

const paye = s => s && s.status === 'complete' && (s.payment_status === 'paid' || s.payment_status === 'no_payment_required')
  && s.amount_subtotal === PRIX && s.currency === MONNAIE && JOUEUR.test(s.client_reference_id || '');

// preuve pour l'acheteur : heure de la commande, somme payée, référence retrouvable dans Stripe. Ni nom, ni e-mail, ni carte
const preuve = s => ({ le: s.created || 0, total: s.amount_total ?? null, ref: typeof s.payment_intent === 'string' ? s.payment_intent : s.id });

async function repondre(u, env) {
  if (!env.CLE_STRIPE || !env.PHRASE || env.PHRASE.length < 20) return [500, { etat: 'reglage' }];
  const q = n => u.searchParams.get(n) || '';
  if (u.pathname === '/') return [200, { etat: 'ok', mode: reel(env) ? 'reel' : 'test' }];
  if (u.pathname === '/code') { // retour de Stripe
    if (!/^cs_[A-Za-z0-9_]{10,200}$/.test(q('session'))) return [400, { etat: 'inconnu' }];
    const s = await stripe(env, '/' + q('session'));
    if (!s) return [404, { etat: 'inconnu' }];
    if (!paye(s)) return [200, { etat: s.status === 'complete' && s.payment_status === 'unpaid' ? 'attente' : 'refus' }];
    return [200, { etat: 'paye', joueur: s.client_reference_id, code: await code(env, s.client_reference_id), preuve: preuve(s) }];
  }
  const joueur = q('joueur');
  if (!JOUEUR.test(joueur)) return [400, { etat: 'inconnu' }];
  if (u.pathname === '/verifier') return [200, { etat: q('code') === await code(env, joueur) ? 'paye' : 'refus' }];
  if (u.pathname === '/retrouver') { // « J'ai déjà payé » : les 300 derniers paiements
    let apres = '';
    for (let i = 0; i < 3; i++) {
      const l = await stripe(env, '?limit=100&status=complete' + apres);
      const s = l.data.find(s => s.client_reference_id === joueur && paye(s));
      if (s) return [200, { etat: 'paye', joueur, code: await code(env, joueur), preuve: preuve(s) }];
      if (!l.has_more || !l.data.length) break;
      apres = '&starting_after=' + l.data[l.data.length - 1].id;
    }
    return [200, { etat: 'refus' }];
  }
  return [404, { etat: 'inconnu' }];
}

export default {
  async fetch(req, env) {
    const o = req.headers.get('Origin'), h = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (ORIGINES.includes(o)) h['Access-Control-Allow-Origin'] = o;
    let r;
    if (req.method !== 'GET') r = [405, { etat: 'inconnu' }];
    else try { r = await repondre(new URL(req.url), env); } catch (e) { console.log(e.message); r = [502, { etat: 'panne' }]; }
    return new Response(JSON.stringify(r[1]), { status: r[0], headers: h });
  }
};
