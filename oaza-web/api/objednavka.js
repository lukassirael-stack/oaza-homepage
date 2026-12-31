// api/objednavka.js — vytvoření objednávky v Bali Shopu
// Ceny se VŽDY přepočítávají na serveru (klientovi se nevěří).
// Platba: QR/SPAYD (bankovní převod) nebo karta / Apple Pay / Google Pay přes Stripe Checkout
// (session vytváří Supabase Edge Function stripe-session, zaplacení potvrzuje stripe-webhook).

const IBAN_CZK = 'CZ1655000000008159854004';      // Raiffeisenbank 8159854004/5500
const IBAN_EUR = 'CZ1820100000002500144501';      // Fio (EUR)
const VS_BASE  = 700000;                            // VS = 700000 + číslo objednávky


// ---------- Novinky z Bali Shopu (přihlášení k odběru → Supabase + seznam v Brevo + uvítací e-mail) ----------
import crypto from 'node:crypto';
import { poptavka } from './_poptavka.js';
import { sluzba } from './_sluzba.js';
import { odstoupeni, pouceniDoMailu } from './_odstoupeni.js';
const DOPIS_SEZNAM = 'Novinky z Bali Shopu', DOPIS_SEZNAM_PUV = 'Dopis z Bali Shopu';
let dopisListId = null;
async function brevo(path, opts = {}) {
  const r = await fetch('https://api.brevo.com/v3' + path, {
    ...opts,
    headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json', ...(opts.headers || {}) },
  });
  const t = await r.text(); let d = null; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { ok: r.ok, status: r.status, data: d };
}
async function dopisSeznam() {
  if (dopisListId) return dopisListId;
  const l = await brevo('/contacts/lists?limit=50&offset=0');
  const hit = l.ok && (l.data.lists || []).find(x => x.name === DOPIS_SEZNAM || x.name === DOPIS_SEZNAM_PUV);
  if (hit) {
    if (hit.name !== DOPIS_SEZNAM) await brevo(`/contacts/lists/${hit.id}`, { method: 'PUT', body: JSON.stringify({ name: DOPIS_SEZNAM }) });
    return (dopisListId = hit.id);
  }
  const f = await brevo('/contacts/folders?limit=10&offset=0');
  let folderId = f.ok && f.data.folders && f.data.folders[0] && f.data.folders[0].id;
  if (!folderId) { const nf = await brevo('/contacts/folders', { method: 'POST', body: JSON.stringify({ name: 'Oáza' }) }); folderId = nf.data && nf.data.id; }
  const nl = await brevo('/contacts/lists', { method: 'POST', body: JSON.stringify({ name: DOPIS_SEZNAM, folderId }) });
  return (dopisListId = nl.data && nl.data.id);
}
// Ochrana proti zahlcení: stejné počitadlo pokusů jako u formulářů služeb (Supabase overeni_pokusy).
// Když je počitadlo nedostupné, požadavek projde — přednost má objednávka zákazníka.
async function prekrocenLimit(req, druh, maxIp, maxCelkem, okno) {
  const URL = process.env.SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_KEY;
  if (!URL || !KEY) return false;
  const adresa = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || String(req.headers['x-real-ip'] || '');
  const ip = adresa ? crypto.createHash('sha256').update('eshop:' + KEY.slice(-16) + adresa).digest('hex').slice(0, 24) : null;
  const hlavicky = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  try {
    const r = await fetch(`${URL}/rest/v1/rpc/overeni_limit`, {
      method: 'POST', headers: hlavicky, signal: AbortSignal.timeout(2500),
      body: JSON.stringify({ p_druh: druh, p_ip: ip, p_max_ip: maxIp, p_max_celkem: maxCelkem, p_okno: okno }),
    });
    if (r.ok && (await r.json()) === true) return true;
    await fetch(`${URL}/rest/v1/overeni_pokusy`, {
      method: 'POST', headers: { ...hlavicky, Prefer: 'return=minimal' }, signal: AbortSignal.timeout(2500),
      body: JSON.stringify({ druh, ip }),
    });
  } catch {}
  return false;
}
const dopisPodpis = (email) => crypto.createHmac('sha256', process.env.SUPABASE_SERVICE_KEY || 'x').update('dopis:' + email).digest('hex').slice(0, 20);
const SITE = 'https://oaza-adamanthea.cz';

// ---------- Zboží.cz — program Data objednávek (druhá polovina měření konverzí; první posílá zbozi.js z pokladny) ----------
// Seznam spojí obě poloviny přes orderId. Posílá se obsah košíku v Kč, doprava a platba; e-mail zákazníka neposíláme.
// Tajný klíč z Centra prodejce (prodejce.seznam.cz) je v env ZBOZI_PRIVATE_KEY; bez něj se krok tiše přeskočí.
const ZBOZI_ID = parseInt(process.env.ZBOZI_ID, 10) || 295248;
async function zboziDataObjednavky(o) {
  const klic = process.env.ZBOZI_PRIVATE_KEY;
  if (!klic) return;
  const czk = v => Math.round(Number(v || 0) * (o.mena === 'EUR' ? o.kurz : 1));
  const dopravaTyp = { vydejni_misto: 'ZASILKOVNA', adresa: 'ZASILKOVNA_NA_ADRESU', mezi_nami: 'ZASILKOVNA', digital: 'ONLINE' }[o.doprava] || 'ZASILKOVNA';
  const telo = {
    PRIVATE_KEY: klic,
    sandbox: false,
    orderId: String(o.cislo),
    deliveryType: dopravaTyp,
    deliveryPrice: czk(o.doprava_cena),
    paymentType: o.platba === 'karta' ? 'kartou' : 'převodem',
    otherCosts: -czk(o.sleva_castka),
    cart: o.polozky.map(p => ({ itemId: String(p.id), productName: String(p.nazev || '').slice(0, 255), unitPrice: czk(o.mena === 'EUR' ? p.cena_eur : p.cena), quantity: 1 })),
  };
  const ctrl = new AbortController();
  const stop = setTimeout(() => ctrl.abort(), 4000);
  try {
    await fetch(`https://www.zbozi.cz/action/${ZBOZI_ID}/conversion/backend`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(telo), signal: ctrl.signal,
    });
  } catch (e) {} finally { clearTimeout(stop); }
}

function uvitaciEmail(email) {
  const odhl = `${SITE}/api/objednavka?odhlasit=${encodeURIComponent(email)}&t=${dopisPodpis(email)}`;
  return `<div style="font-family:Georgia,serif;color:#1B2A41;max-width:560px;margin:0 auto;padding:24px;background:#FBF8F1">
    <p style="font-family:Arial,sans-serif;letter-spacing:.3em;font-size:11px;color:#B8924A;text-transform:uppercase;margin:0 0 14px">✦ Novinky z Bali Shopu</p>
    <h1 style="font-weight:normal;font-size:26px;margin:0 0 14px">Vítej mezi námi</h1>
    <p style="font-size:17px;line-height:1.6">Děkujeme, že chceš být u toho. Napíšeme ti, když dorazí něco nového — jedinečné kousky z Bali, krystaly a malé rituály pro domov. Krátce a s příběhem.</p>
    <p style="font-size:17px;line-height:1.6">Na úvod ti posíláme pět kousků, které bychom dnes vybrali pro sebe nebo jako dar:</p>
    <p style="text-align:center;margin:26px 0"><a href="${SITE}/bali-shop#vybrano" style="background:#1B2A41;color:#F6F1E7;text-decoration:none;padding:13px 26px;border-radius:9px;font-family:Arial,sans-serif;font-size:13px;letter-spacing:.12em;text-transform:uppercase">Vybráno z Bali Shopu</a></p>
    <p style="font-size:17px;line-height:1.6">S láskou<br>Lukáš a Martina · Oáza Adamanthea</p>
    <p style="font-size:12px;color:#7A715F;margin-top:30px;border-top:1px solid #E2D6BC;padding-top:12px">Tento e-mail ti přišel, protože ses přihlásil(a) k Novinkám z Bali Shopu na oaza-adamanthea.cz. <a href="${odhl}" style="color:#7A715F">Odhlásit odběr</a></p>
  </div>`;
}
async function dopisPrihlasit(email, zdroj, rest) {
  await rest('rpc/eshop_dopis_prihlasit', { method: 'POST', body: JSON.stringify({ p_email: email, p_zdroj: zdroj }) });
  if (!process.env.BREVO_API_KEY) return;
  try {
    const listId = await dopisSeznam();
    const c = await brevo('/contacts', { method: 'POST', body: JSON.stringify({ email, listIds: listId ? [listId] : [], updateEnabled: true, attributes: { ZDROJ: 'Bali Shop' } }) });
    if (!c.ok && listId) await brevo(`/contacts/lists/${listId}/contacts/add`, { method: 'POST', body: JSON.stringify({ emails: [email] }) });
    await brevo('/smtp/email', { method: 'POST', body: JSON.stringify({
      sender: { name: 'Oáza Adamanthea', email: 'info@oaza-adamanthea.cz' }, to: [{ email }],
      replyTo: { email: 'oaza.adamanthea@gmail.com', name: 'Oáza Adamanthea' },
      subject: 'Vítej u Novinek z Bali Shopu ✦', htmlContent: uvitaciEmail(email),
    }) });
  } catch (e) { console.error('dopis brevo:', e && e.message); }
}
async function dopisOdhlasit(email, rest) {
  await rest(`eshop_dopis?email=eq.${encodeURIComponent(email)}`, { method: 'DELETE', prefer: 'return=minimal' });
  if (!process.env.BREVO_API_KEY) return;
  try { const listId = await dopisSeznam(); if (listId) await brevo(`/contacts/lists/${listId}/contacts/remove`, { method: 'POST', body: JSON.stringify({ emails: [email] }) }); } catch {}
}

// ---------- Dárkový poukaz (/darkovy-poukaz) ----------
// Zákazník si volí hodnotu a texty; objednávka má jedinou digitální položku s daty poukazu.
// Kód, PDF a e-maily vznikají až po zaplacení v administraci (api/admin → poukazPoZaplaceni).
const POUKAZ_MIN = 300, POUKAZ_MAX = 30000, POUKAZ_ODESLAT_DNU = 60;
const POUKAZ_MIN_EUR = 12, POUKAZ_MAX_EUR = 1200;
// Poukaz na službu: cenu určuje server (Kč i €, jako na stránkách služeb).
// Stejný seznam (klíč, název, ceny) má stránka darkovy-poukaz.html — měň obojí.
const POUKAZ_SLUZBY = {
  'kranio':           { nazev: 'Kraniosakrální terapie & Divine Healing', cena: 1300, eur: 52, osoby: 10, sezeni: true }, // cena za sezení, nejvýš 10
  'aura':             { nazev: 'Focení aury a diagnostika čaker', cena: 700, eur: 28 },
  'terapie':          { nazev: 'Osobní terapie v Oáze', cena: 2200, eur: 88 },
  'hojnost':          { nazev: 'Terapie hojnosti a prosperity', cena: 2200, eur: 88 },
  'rodove-klice':     { nazev: 'Rodové klíče', cena: 2200, eur: 88 },
  'karma':            { nazev: 'Karma a minulé životy', cena: 2200, eur: 88 },
  'dalkova':          { nazev: 'Dálková harmonizace aury', cena: 1500, eur: 60 },
  'jmeno':            { nazev: 'Harmonizace jména a příjmení', cena: 1500, eur: 60 },
  'shamballa':        { nazev: 'Shamballa zasvěcení 1. a 2. stupeň', cena: 1200, eur: 50 },
  'zahrada-pruvodce': { nazev: 'Portálová zahrada s průvodcem', cena: 2000, eur: 75 },
  'zahrada':          { nazev: 'Vstup do Portálové zahrady', cena: 250, eur: 10, osoby: 10 }, // cena za osobu, nejvýš 10 osob
  'pobyt-noc':        { nazev: 'Pobyt ve světle – 1 noc (neděle až čtvrtek)', cena: 1700, eur: 70 },
  'pobyt-vikend':     { nazev: 'Pobyt ve světle – víkend (2 noci)', cena: 4000, eur: 160 },
};
// „pro 2 osoby“, „pro 5 osob“ — jedna osoba zůstává bez dovětku (stejně jako na stránce)
// terapie se počítají na sezení: „– 5 sezení“
const poukazOsoby = (n, sezeni) => n > 1 ? (sezeni ? ` – ${n} sezení` : ` pro ${n} ${n < 5 ? 'osoby' : 'osob'}`) : '';
const poukazText = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
function poukazVstup(v, mena) {
  const eur = mena === 'EUR';
  let castka, sluzba = null;
  if (v.sluzba) {
    const sl = Object.prototype.hasOwnProperty.call(POUKAZ_SLUZBY, String(v.sluzba)) ? POUKAZ_SLUZBY[String(v.sluzba)] : null;
    if (!sl) return { chyba: 'Vyber prosím službu ze seznamu.' };
    const osob = sl.osoby && v.osoby != null ? Number(v.osoby) : 1;
    if (!Number.isInteger(osob) || osob < 1 || osob > (sl.osoby || 1)) return { chyba: `Počet ${sl.sezeni ? 'sezení' : 'osob'} zvol od 1 do ${sl.osoby}.` };
    castka = (eur ? sl.eur : sl.cena) * osob; sluzba = sl.nazev + poukazOsoby(osob, sl.sezeni);
  } else {
    castka = Number(v.castka);
    const min = eur ? POUKAZ_MIN_EUR : POUKAZ_MIN, max = eur ? POUKAZ_MAX_EUR : POUKAZ_MAX;
    if (!Number.isInteger(castka) || castka < min || castka > max) {
      return { chyba: `Hodnota poukazu může být od ${min} do ${max.toLocaleString('cs-CZ')} ${eur ? '€' : 'Kč'}.` };
    }
  }
  const out = { motiv: v.motiv === 'krystaly' ? 'krystaly' : 'vanoce', castka, sluzba, ukazat_cenu: !!(sluzba && v.ukazat_cenu), pro: poukazText(v.pro, 60), od: poukazText(v.od, 60), venovani: poukazText(v.venovani, 200), obdarovany_email: null, odeslat_dne: null };
  const em = String(v.obdarovany_email || '').trim().toLowerCase();
  if (em) {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em) || em.length > 160) return { chyba: 'E-mail obdarovaného má jiný tvar.' };
    out.obdarovany_email = em;
    const den = String(v.odeslat_dne || '');
    if (den) {
      const dnes = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Prague' });
      const max = new Date(Date.now() + POUKAZ_ODESLAT_DNU * 86400000).toLocaleDateString('en-CA', { timeZone: 'Europe/Prague' });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(den) || den < dnes || den > max) return { chyba: `Den odeslání obdarovanému zvol v příštích ${POUKAZ_ODESLAT_DNU} dnech.` };
      if (den > dnes) out.odeslat_dne = den;
    }
  }
  return out;
}

export default async function handler(req, res) {
  // poptávka pronájmu prostor (sdílí funkci kvůli limitu 12 funkcí na Vercelu)
  if (req.query && req.query.akce === 'poptavka') return poptavka(req, res);
  // objednávky a dotazy ze stránek služeb (formulář /objednavka-sluzby.js)
  if (req.query && req.query.akce === 'sluzba') return sluzba(req, res);
  // odstoupení od smlouvy (formulář /odstoupeni-od-smlouvy)
  if (req.query && req.query.akce === 'odstoupeni') return odstoupeni(req, res);

  const URL = process.env.SUPABASE_URL;
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  if (!URL || !KEY) return res.status(500).json({ error: 'Chybí SUPABASE_URL nebo SUPABASE_SERVICE_KEY.' });

  async function rest(path, opts = {}) {
    const r = await fetch(`${URL}/rest/v1/${path}`, {
      ...opts,
      headers: {
        apikey: KEY, Authorization: `Bearer ${KEY}`,
        'Content-Type': 'application/json',
        Prefer: opts.prefer || 'return=representation',
        ...(opts.headers || {}),
      },
    });
    const txt = await r.text();
    let data = null; try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; }
    if (!r.ok) throw new Error(typeof data === 'string' ? data : (data?.message || `HTTP ${r.status}`));
    return data;
  }

  // GET = ceny dopravy + kurz (pro pokladnu), nebo živé ověření slevového kódu
  if (req.method === 'GET') {
    // ?odhlasit=email&t=podpis → odhlášení z Novinek
    if (req.query && req.query.odhlasit) {
      const em = String(req.query.odhlasit).trim().toLowerCase();
      const okPodpis = String(req.query.t || '') === dopisPodpis(em);
      if (okPodpis) { try { await dopisOdhlasit(em, rest); } catch {} }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Novinky z Bali Shopu</title><body style="margin:0;background:#F3ECDF;font-family:Georgia,serif;color:#1B2A41;display:grid;place-items:center;min-height:100vh;text-align:center;padding:20px"><div><p style="letter-spacing:.3em;font-size:12px;color:#B8924A;text-transform:uppercase">✦ Novinky z Bali Shopu</p><h1 style="font-weight:normal">${okPodpis ? 'Odběr je odhlášený' : 'Odkaz pro odhlášení je neúplný'}</h1><p style="font-style:italic;color:#33486A">${okPodpis ? 'Děkujeme za společný čas. Bali Shop tu pro tebe zůstává kdykoli.' : 'Napiš nám prosím na oaza.adamanthea@gmail.com a odhlásíme tě ručně.'}</p><p><a href="/bali-shop" style="color:#B8924A">Zpět do Bali Shopu</a></p></div></body>`);
    }
    // ?overit_kod=SVETLO10&mezisoucet=1000&mena=CZK  → { platny, sleva, duvod }
    if (req.query && req.query.overit_kod) {
      if (await prekrocenLimit(req, 'eshop_kod', 20, 300, '1 hour')) return res.status(200).json({ platny: false, sleva: 0, duvod: 'Zkus to prosím za chvíli znovu' });
      try {
        const ov = await rest('rpc/overit_slevovy_kod', {
          method: 'POST',
          body: JSON.stringify({
            p_kod: String(req.query.overit_kod),
            p_mezisoucet: parseInt(req.query.mezisoucet, 10) || 0,
            p_mena: req.query.mena === 'EUR' ? 'EUR' : 'CZK',
          }),
        });
        return res.status(200).json(ov || { platny: false, sleva: 0, duvod: 'Neznámý kód' });
      } catch (e) {
        return res.status(200).json({ platny: false, sleva: 0, duvod: 'Ověření se nezdařilo' });
      }
    }
    try {
      const nast = await rest('nastaveni?select=klic,hodnota');
      const N = Object.fromEntries((nast || []).map(x => [x.klic, x.hodnota]));
      return res.status(200).json({
        kurz: parseFloat(N.kurz_eur) || 25,
        doprava: {
          box_czk: parseInt(N.doprava_box_czk, 10) || 0,
          adresa_czk: parseInt(N.doprava_adresa_czk, 10) || 0,
          box_eur: parseInt(N.doprava_box_eur, 10) || 0,
          adresa_eur: parseInt(N.doprava_adresa_eur, 10) || 0,
          zdarma_od_czk: parseInt(N.doprava_zdarma_od_czk, 10) || 0,
          zdarma_od_eur: parseInt(N.doprava_zdarma_od_eur, 10) || 0,
        },
      });
    } catch (e) {
      return res.status(500).json({ error: e.message || String(e) });
    }
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Použij POST.' });

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  if (body.akce === 'dopis') {
    const em = String(body.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(em) || em.length > 200) return res.status(400).json({ error: 'E-mail' });
    if (await prekrocenLimit(req, 'eshop_dopis', 5, 80, '1 hour')) return res.status(429).json({ error: 'Zkus to prosím za chvíli znovu.' });
    if (body.seznam === 'oaza') {
      // Dopisy z Oázy (Beehiiv): uložit u nás + přihlásit v Beehiiv, jakmile je nastavený klíč
      try { await rest('rpc/eshop_dopis_prihlasit', { method: 'POST', body: JSON.stringify({ p_email: em, p_zdroj: 'dopisy-z-oazy' }) }); } catch {}
      const key = process.env.BEEHIIV_API_KEY, pub = process.env.BEEHIIV_PUBLICATION_ID || 'pub_827f8ea4-6d44-424a-9bfb-ef0936062ab1';
      if (key && pub) {
        try {
          const r = await fetch(`https://api.beehiiv.com/v2/publications/${pub}/subscriptions`, {
            method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: em, reactivate_existing: true, send_welcome_email: true, utm_source: 'oaza-adamanthea.cz', utm_medium: 'web', referring_site: 'https://oaza-adamanthea.cz' }),
          });
          if (!r.ok) console.error('beehiiv', r.status, (await r.text()).slice(0, 200));
        } catch (e) { console.error('beehiiv', e && e.message); }
      }
      return res.status(200).json({ ok: true });
    }
    if (body.seznam === 'kompas') {
      // zájemci o plnou verzi Nebeského kompasu: jen uložit (Brevo seznam Bali Shopu se jich netýká)
      try { await rest('rpc/eshop_dopis_prihlasit', { method: 'POST', body: JSON.stringify({ p_email: em, p_zdroj: 'nebesky-kompas' }) }); return res.status(200).json({ ok: true }); }
      catch (e) { return res.status(500).json({ error: 'Uložení se nepodařilo.' }); }
    }
    try { await dopisPrihlasit(em, String(body.zdroj || '').slice(0, 40), rest); return res.status(200).json({ ok: true }); }
    catch (e) { return res.status(500).json({ error: 'Uložení se nepodařilo.' }); }
  }
  const platba = body.platba === 'karta' ? 'karta' : 'qr';

  try {
    // --- nastavení (kurz + ceny dopravy) ---
    const nast = await rest('nastaveni?select=klic,hodnota');
    const N = Object.fromEntries((nast || []).map(x => [x.klic, x.hodnota]));
    const kurz = parseFloat(N.kurz_eur) || 25;
    const eur = (czk, override) => (override != null ? override : Math.round(czk / kurz));

    // --- měna ---
    const mena = (body.mena === 'EUR') ? 'EUR' : 'CZK';

    // --- dárkový poukaz: vlastní částka nebo služba, vlastní texty; hodnota je v měně objednávky (Kč nebo €) ---
    const poukaz = (body.poukaz && typeof body.poukaz === 'object') ? poukazVstup(body.poukaz, mena) : null;
    if (poukaz && poukaz.chyba) return res.status(400).json({ error: poukaz.chyba });

    // --- položky: ověř proti DB (skladem) a přepočítej ceny ---
    const vstupSlugy = poukaz ? ['darkovy-poukaz'] : (body.polozky || []).map(p => p && p.slug).filter(Boolean);
    // slug smí obsahovat jen malá písmena, číslice a pomlčky (jde přímo do dotazu na produkty)
    if (vstupSlugy.length > 30 || vstupSlugy.some(s => typeof s !== 'string' || !/^[a-z0-9][a-z0-9-]{0,119}$/.test(s))) {
      return res.status(400).json({ error: 'Neplatná položka v košíku.' });
    }
    const slugy = [...new Set(vstupSlugy)];
    if (!slugy.length) return res.status(400).json({ error: 'Košík je prázdný.' });

    const inList = slugy.join(',');
    const produkty = poukaz
      ? [{ id: null, slug: 'darkovy-poukaz', digitalni: true, pocet: 99,
          nazev: poukaz.sluzba ? `Dárkový poukaz – ${poukaz.sluzba}` : `Dárkový poukaz ${poukaz.castka.toLocaleString('cs-CZ')} ${mena === 'EUR' ? '€' : 'Kč'}`,
          // u poukazu v eurech je závazná částka v €, korunová je jen orientační přepočet
          cena: mena === 'EUR' ? Math.round(poukaz.castka * kurz) : poukaz.castka, cena_eur: mena === 'EUR' ? poukaz.castka : null }]
      : await rest(`produkty?slug=in.(${inList})&stav=eq.skladem&select=id,slug,nazev,cena,cena_eur,digitalni,pocet`);
    const mapa = Object.fromEntries((produkty || []).map(p => [p.slug, p]));

    const chybi = slugy.filter(s => !mapa[s]);
    if (chybi.length) {
      return res.status(409).json({ error: 'Některé položky už nejsou skladem.', nedostupne: chybi });
    }

    const polozky = slugy.map(s => {
      const p = mapa[s];
      return {
        slug: p.slug, nazev: p.nazev,
        cena: p.cena, cena_eur: eur(p.cena, p.cena_eur),
        digitalni: !!p.digitalni,
        // víc kusů skladem → kus se nerezervuje, po zaplacení se jen sníží počet
        vice_kusu: (p.pocet == null ? 1 : p.pocet) > 1,
        ...(poukaz ? { poukaz: { motiv: poukaz.motiv, sluzba: poukaz.sluzba, ukazat_cenu: poukaz.ukazat_cenu, pro: poukaz.pro, od: poukaz.od, venovani: poukaz.venovani, obdarovany_email: poukaz.obdarovany_email, odeslat_dne: poukaz.odeslat_dne } } : {}),
      };
    });
    const cena_zbozi = polozky.reduce((sum, p) => sum + (mena === 'EUR' ? p.cena_eur : p.cena), 0);

    // --- doprava ---
    const vseDigital = polozky.every(p => p.digitalni);
    let doprava, doprava_cena = 0, adresa = null, packeta_point = null;
    const zeme = (body.zeme === 'SK') ? 'SK' : 'CZ';

    if (vseDigital) {
      doprava = 'digital';
    } else {
      doprava = ['mezi_nami', 'vydejni_misto', 'adresa'].includes(body.doprava) ? body.doprava : null;
      if (!doprava) return res.status(400).json({ error: 'Zvol způsob dopravy.' });

      if (doprava === 'mezi_nami') {
        // zákazník si zásilku vytvoří ve své aplikaci a pošle nám podací kód; dopravu neúčtujeme
        doprava_cena = 0;
        const kod = String(body.podaci_kod || '').trim().slice(0, 40);
        packeta_point = { typ: 'mezi_nami', kod: kod || null };
      } else {
        const klic = (doprava === 'vydejni_misto' ? 'doprava_box_' : 'doprava_adresa_') + mena.toLowerCase();
        doprava_cena = parseInt(N[klic], 10) || 0;
        const prah = parseInt(N['doprava_zdarma_od_' + mena.toLowerCase()], 10) || 0;
        if (prah > 0 && cena_zbozi >= prah) doprava_cena = 0;

        if (doprava === 'adresa') {
          const a = body.adresa || {};
          if (!a.ulice || !a.mesto || !a.psc) return res.status(400).json({ error: 'Vyplň ulici, město a PSČ.' });
          adresa = { ulice: String(a.ulice).slice(0, 120), mesto: String(a.mesto).slice(0, 80), psc: String(a.psc).slice(0, 12) };
        } else {
          const vm = String(body.vydejni_misto || '').trim().slice(0, 200);
          if (!vm) return res.status(400).json({ error: 'Napiš výdejní místo Zásilkovny.' });
          const ppId = (body.packeta_id != null && body.packeta_id !== '') ? String(body.packeta_id).trim().slice(0, 40) : null;
          const ppPsc = body.packeta_psc ? String(body.packeta_psc).replace(/\s+/g, ' ').trim().slice(0, 12) : null;
          packeta_point = { typ: 'vydejni_misto', text: vm, id: ppId, psc: ppPsc };
        }
      }
    }

    // --- zákazník ---
    const jmeno = String(body.jmeno || '').trim().slice(0, 120);
    const email = String(body.email || '').trim().slice(0, 160);
    const telefon = String(body.telefon || '').trim().slice(0, 40);
    if (!jmeno) return res.status(400).json({ error: 'Vyplň jméno.' });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Vyplň platný e-mail.' });

    // --- slevový kód (ověření na serveru; klientovi se nevěří) ---
    let sleva_kod = null, sleva_castka = 0;
    const kodInput = poukaz ? '' : String(body.sleva_kod || '').trim().slice(0, 40); // poukaz se prodává v plné hodnotě
    if (kodInput) {
      try {
        const ov = await rest('rpc/overit_slevovy_kod', {
          method: 'POST',
          body: JSON.stringify({ p_kod: kodInput, p_mezisoucet: cena_zbozi, p_mena: mena }),
        });
        if (ov && ov.platny) { sleva_kod = ov.kod || kodInput.toUpperCase(); sleva_castka = ov.sleva || 0; }
        else return res.status(409).json({ error: (ov && ov.duvod) || 'Slevový kód neplatí.', sleva_neplatna: true });
      } catch (e) {
        return res.status(400).json({ error: 'Slevový kód se nepodařilo ověřit.' });
      }
    }

    const cena_celkem = cena_zbozi - sleva_castka + doprava_cena;

    // --- ochrana proti zahlcení: nejvýš 8 objednávek z jedné adresy a 60 celkem za den ---
    if (await prekrocenLimit(req, 'eshop_objednavka', 8, 60, '1 day')) {
      return res.status(429).json({ error: 'Dnes už od tebe dorazilo hodně objednávek. Napiš nám prosím na oaza.adamanthea@gmail.com a domluvíme se.' });
    }
    const poznamka = String(body.poznamka || '').slice(0, 1000);

    // --- 24h rezervace unikátů (digitální produkty a produkty s více kusy se nerezervují) ---
    // Podmíněný zápis: zabereme jen kusy, které jsou skladem a nejsou právě rezervované.
    // Když se vrátí míň kusů, než chceme, někdo nás předběhl -> uvolníme a odmítneme.
    const rezSlugy = polozky.filter(p => !p.digitalni && !p.vice_kusu).map(p => p.slug);
    let rezervovano = [];
    if (rezSlugy.length) {
      const nowIso = new Date().toISOString();
      // karta: držíme jen po dobu platební session (Stripe ji ukončí po hodině), QR: 24 h
      const doIso = new Date(Date.now() + (platba === 'karta' ? 70 * 60 : 24 * 3600) * 1000).toISOString();
      const filtr = `slug=in.(${rezSlugy.join(',')})&stav=eq.skladem`
        + `&or=(rezervovano_do.is.null,rezervovano_do.lt.${encodeURIComponent(nowIso)})`;
      const zabrano = await rest(`produkty?${filtr}`, {
        method: 'PATCH', body: JSON.stringify({ rezervovano_do: doIso }),
      });
      rezervovano = Array.isArray(zabrano) ? zabrano.map(x => x.slug) : [];
      if (rezervovano.length < rezSlugy.length) {
        const nedostupne = rezSlugy.filter(s => !rezervovano.includes(s));
        if (rezervovano.length) {
          try { await rest(`produkty?slug=in.(${rezervovano.join(',')})`, { method: 'PATCH', body: JSON.stringify({ rezervovano_do: null }), prefer: 'return=minimal' }); } catch (e) {}
        }
        return res.status(409).json({ error: 'Některé položky si právě rezervoval někdo jiný. Zkontroluj košík.', nedostupne });
      }
    }

    const souhlasDigital = body.souhlas_digital === true && !poukaz && polozky.some(p => p.digitalni);

    // --- vlož objednávku (při chybě uvolníme rezervaci) ---
    let obj, cislo, vs;
    try {
      const vlozeno = await rest('objednavky', {
        method: 'POST',
        body: JSON.stringify({
          stav: 'nova', zpusob_platby: platba,
          jmeno, email, telefon, zeme,
          doprava, doprava_cena, adresa, packeta_point,
          packeta_id: (packeta_point && packeta_point.id) ? packeta_point.id : null,
          polozky, mena, cena_zbozi, cena_celkem, poznamka,
          sleva_kod, sleva_castka,
          // žádost o dodání digitálního obsahu před koncem lhůty pro odstoupení (§ 1837 písm. l OZ); potvrzení odchází v e-mailu s odkazem
          ...(souhlasDigital ? { souhlas_digital: new Date().toISOString() } : {}),
        }),
      });
      obj = Array.isArray(vlozeno) ? vlozeno[0] : vlozeno;
      cislo = obj.cislo;
      vs = String(VS_BASE + Number(cislo));
      await rest(`objednavky?id=eq.${obj.id}`, { method: 'PATCH', body: JSON.stringify({ vs }) });
    } catch (e) {
      if (rezervovano.length) {
        try { await rest(`produkty?slug=in.(${rezervovano.join(',')})`, { method: 'PATCH', body: JSON.stringify({ rezervovano_do: null }), prefer: 'return=minimal' }); } catch (_) {}
      }
      throw e;
    }

    // zvýšení počtu použití slevového kódu
    if (sleva_kod && sleva_castka > 0) {
      try { await rest('rpc/pouzij_slevovy_kod', { method: 'POST', body: JSON.stringify({ p_kod: sleva_kod }) }); } catch (e) {}
    }

    // Zboží.cz — data objednávky (ID produktů = ITEM_ID z feedu); poukaz ve feedu není
    if (!poukaz) await zboziDataObjednavky({
      cislo, mena, kurz, doprava, doprava_cena, sleva_castka, platba,
      polozky: polozky.map(p => ({ ...p, id: mapa[p.slug] && mapa[p.slug].id })),
    });

    // --- karta: Stripe Checkout (e-maily pošle až administrace po zaplacení) ---
    if (platba === 'karta') {
      let url = null;
      try {
        const r = await fetch(`${URL}/functions/v1/stripe-session`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ druh: 'eshop', objednavka: obj.id }),
        });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.url) url = j.url;
      } catch (e) { url = null; }
      if (!url) {
        try { await rest(`objednavky?id=eq.${obj.id}`, { method: 'PATCH', body: JSON.stringify({ stav: 'zruseno' }), prefer: 'return=minimal' }); } catch (_) {}
        if (rezervovano.length) {
          try { await rest(`produkty?slug=in.(${rezervovano.join(',')})`, { method: 'PATCH', body: JSON.stringify({ rezervovano_do: null }), prefer: 'return=minimal' }); } catch (_) {}
        }
        return res.status(502).json({ error: 'Platební bránu se teď nepodařilo otevřít. Zkus to prosím znovu, nebo zvol QR platbu.' });
      }
      return res.status(200).json({ ok: true, karta: true, stripe_url: url, id: obj.id, cislo, cena_celkem, mena });
    }

    // --- QR / SPAYD ---
    const iban = mena === 'EUR' ? IBAN_EUR : IBAN_CZK;
    const am = `${cena_celkem}.00`;
    const spayd = `SPD*1.0*ACC:${iban}*AM:${am}*CC:${mena}*X-VS:${vs}*MSG:OAZA OBCHOD ${cislo}`;
    const symb = mena === 'EUR' ? '€' : 'Kč';
    const ucet = mena === 'EUR'
      ? { popis: 'Fio banka (EUR)', iban: IBAN_EUR }
      : { popis: 'Raiffeisenbank', cislo: '8159854004/5500', iban: IBAN_CZK };

    // QR obrázek (generátor českých QR plateb) — funguje v prohlížeči i v e-mailu, bez JS knihovny
    const qrMsg = encodeURIComponent(`OAZA OBCHOD ${cislo}`);
    const qr_url = mena === 'EUR'
      ? `https://api.paylibo.com/paylibo/generator/czech/image?accountNumber=2500144501&bankCode=2010&amount=${cena_celkem}&currency=EUR&vs=${vs}&message=${qrMsg}&size=240&branding=false`
      : `https://api.paylibo.com/paylibo/generator/czech/image?accountNumber=8159854004&bankCode=5500&amount=${cena_celkem}&currency=CZK&vs=${vs}&message=${qrMsg}&size=240&branding=false`;

    // --- e-mail (best-effort, nesmí shodit objednávku) ---
    let email_sent = false;
    try { email_sent = await posliMaily(); } catch (e) { email_sent = false; }

    async function posliMaily() {
      const API = process.env.BREVO_API_KEY;
      if (!API) return false;
      const esc = s => String(s == null ? '' : s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
      const cena = v => `${Number(v).toLocaleString('cs-CZ')} ${symb}`;

      const radkyPolozek = polozky.map(p =>
        `<tr><td style="padding:6px 0;border-bottom:1px solid #E2D6BC">${esc(p.nazev)}${p.digitalni ? ' · digitální' : ''}</td>
         <td style="padding:6px 0;border-bottom:1px solid #E2D6BC;text-align:right;white-space:nowrap">${cena(mena === 'EUR' ? p.cena_eur : p.cena)}</td></tr>`).join('');

      const slevaRadek = sleva_castka > 0
        ? `<tr><td style="padding:8px 0">Sleva${sleva_kod ? ` (${esc(sleva_kod)})` : ''}</td><td style="padding:8px 0;text-align:right">−${cena(sleva_castka)}</td></tr>`
        : '';

      const nazvySouhrn = (polozky && polozky.length)
        ? (polozky[0].nazev + (polozky.length > 1 ? ` +${polozky.length - 1} další` : ''))
        : `objednávka #${cislo}`;

      let dopravaText;
      if (poukaz) dopravaText = 'Dárkový poukaz v PDF ti pošleme e-mailem hned po připsání platby.';
      else if (doprava === 'digital') dopravaText = 'Digitální obsah zašleme e-mailem po zaplacení.';
      else if (doprava === 'mezi_nami') dopravaText = (packeta_point && packeta_point.kod)
        ? `Zásilkovna „Mezi námi“ — podací kód: <b>${esc(packeta_point.kod)}</b>.`
        : 'Zásilkovna „Mezi námi“ — vytvoř zásilku ve své aplikaci Zásilkovna a pošli nám podací kód na oaza.adamanthea@gmail.com.';
      else if (doprava === 'vydejni_misto') dopravaText = `Zásilkovna — výdejní místo: ${esc(packeta_point && packeta_point.text || '')}.`;
      else dopravaText = `Doručení na adresu: ${esc(adresa ? `${adresa.ulice}, ${adresa.psc} ${adresa.mesto}` : '')}.`;

      const platBlok = `
        <table style="width:100%;border-collapse:collapse;margin:6px 0 0">
          ${ucet.cislo ? `<tr><td style="color:#7A715F;padding:3px 0">Účet</td><td style="text-align:right">${ucet.cislo}</td></tr>` : `<tr><td style="color:#7A715F;padding:3px 0">Banka</td><td style="text-align:right">${ucet.popis}</td></tr>`}
          <tr><td style="color:#7A715F;padding:3px 0">IBAN</td><td style="text-align:right">${ucet.iban}</td></tr>
          <tr><td style="color:#7A715F;padding:3px 0">Částka</td><td style="text-align:right"><b>${cena(cena_celkem)}</b></td></tr>
          <tr><td style="color:#7A715F;padding:3px 0">Variabilní symbol</td><td style="text-align:right"><b>${vs}</b></td></tr>
          <tr><td style="color:#7A715F;padding:3px 0">Zpráva</td><td style="text-align:right">OAZA OBCHOD ${cislo}</td></tr>
        </table>`;

      const obal = (nadpis, telo) => `
        <div style="font-family:Georgia,'Times New Roman',serif;color:#1B2A41;background:#F6F1E7;padding:26px">
          <div style="max-width:560px;margin:0 auto;background:#FBF8F1;border:1px solid #E2D6BC;border-radius:12px;padding:26px">
            <div style="text-align:center;color:#B8924A;letter-spacing:.3em;font-size:12px;text-transform:uppercase">Oáza Adamanthea</div>
            <h1 style="text-align:center;font-weight:500;font-size:24px;margin:8px 0 4px">${nadpis}</h1>
            <div style="text-align:center;color:#B8924A;margin-bottom:14px">✦</div>
            ${telo}
            <p style="color:#7A715F;font-size:13px;text-align:center;margin-top:22px">Oáza Adamanthea · oaza.adamanthea@gmail.com</p>
          </div>
        </div>`;

      // ---- zákazník ----
      const teloZak = `
        <p>Děkujeme za tvou objednávku <b>#${cislo}</b>. Níže najdeš souhrn a údaje k platbě.</p>
        <table style="width:100%;border-collapse:collapse;margin:10px 0">${radkyPolozek}${slevaRadek}
          <tr><td style="padding:8px 0">Doprava</td><td style="padding:8px 0;text-align:right">${doprava_cena ? cena(doprava_cena) : (doprava === 'mezi_nami' ? 'platíš v aplikaci' : 'zdarma')}</td></tr>
          <tr><td style="padding:8px 0;font-size:18px"><b>Celkem</b></td><td style="padding:8px 0;text-align:right;font-size:18px"><b>${cena(cena_celkem)}</b></td></tr>
        </table>
        <p style="margin:4px 0 2px"><b>Doprava:</b> ${dopravaText}</p>
        <h3 style="margin:18px 0 4px;font-weight:500">Platba převodem / QR</h3>
        <div style="text-align:center;margin:8px 0"><img src="${qr_url}" alt="QR platba" width="200" height="200" style="border:1px solid #E2D6BC;border-radius:10px;padding:8px;background:#fff"></div>
        ${platBlok}
        ${!vseDigital ? `<p style="background:#F3ECD9;border:1px solid #E2D6BC;border-radius:8px;padding:11px 13px;color:#7A6A2E;font-size:13px;margin-top:14px">✦ Zboží pro tebe držíme <b>rezervované 24 hodin</b>. Zaplať prosím do té doby, ať o svůj kousek nepřijdeš — po připsání platby objednávku potvrdíme.</p>` : ''}
        <p style="color:#7A715F;font-size:13px;margin-top:14px">Po přijetí platby objednávku potvrdíme${poukaz ? ' a pošleme dárkový poukaz' : (doprava === 'digital' ? ' a zašleme digitální obsah' : '')}. Jakákoli otázka? Stačí odpovědět na tento e-mail.</p>
        ${pouceniDoMailu({ zbozi: !vseDigital, digital: !poukaz && polozky.some(p => p.digitalni), poukaz: !!poukaz, souhlas: souhlasDigital })}`;

      // ---- interní ----
      const poPlatbe = poukaz ? 'Zákazníkovi pak sám odejde poukaz v PDF a faktura.'
        : (vseDigital ? 'Zákazníkovi pak sama odejde faktura a odkaz ke stažení.' : 'Zákazníkovi pak sama odejde faktura a ty zabalíš a pošleš zboží.');
      const teloNas = `
        <div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;padding:14px 16px;margin:0 0 16px;border-radius:10px;border:1px solid #d9a441;background:#fff6e0;color:#3b332b"><b>Co máš udělat:</b> počkej na platbu v bance, <b>VS ${vs}</b>, částka <b>${cena(cena_celkem)}</b>. Až dorazí, otevři <a href="https://admin.oaza-adamanthea.cz/">Admin</a> → Objednávky → #${cislo} a přepni stav na <b>Zaplaceno</b>. ${poPlatbe}</div>
        <p><b>Nová objednávka #${cislo}</b> — ${esc(jmeno)} (${esc(email)}${telefon ? ', ' + esc(telefon) : ''}), ${zeme}.</p>
        <table style="width:100%;border-collapse:collapse;margin:10px 0">${radkyPolozek}${slevaRadek}
          <tr><td style="padding:8px 0">Doprava</td><td style="padding:8px 0;text-align:right">${doprava_cena ? cena(doprava_cena) : (doprava === 'mezi_nami' ? '0 (Mezi námi)' : 'zdarma')}</td></tr>
          <tr><td style="padding:8px 0"><b>Celkem</b></td><td style="padding:8px 0;text-align:right"><b>${cena(cena_celkem)}</b></td></tr>
        </table>
        <p><b>Doprava:</b> ${dopravaText}</p>
        ${poznamka ? `<p><b>Poznámka:</b> ${esc(poznamka)}</p>` : ''}
        <p style="color:#7A715F;font-size:13px">VS ${vs} · stav: čeká na platbu</p>`;

      async function send(to, subject, html, replyTo) {
        const r = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: { 'api-key': API, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            sender: { name: 'Oáza Adamanthea', email: 'info@oaza-adamanthea.cz' },
            to: [{ email: to }],
            replyTo: replyTo ? { email: replyTo } : undefined,
            subject, htmlContent: html,
          }),
        });
        return r.ok;
      }

      const okZak = await send(email, `Objednávka #${cislo}: ${nazvySouhrn} — Oáza Adamanthea`, obal('Objednávka přijata', teloZak), 'oaza.adamanthea@gmail.com');
      // interní upozornění (neblokuje výsledek zákaznického mailu)
      try { await send('oaza.adamanthea@gmail.com', `⏳ ČEKÁ NA PLATBU · VS ${vs} · #${cislo}: ${nazvySouhrn} (${cena(cena_celkem)})`, obal('Nová objednávka', teloNas), email); } catch (e) {}
      return okZak;
    }

    return res.status(200).json({
      ok: true, cislo, vs, mena, cena_zbozi, doprava_cena, cena_celkem,
      sleva_kod, sleva_castka,
      doprava, vseDigital, spayd, iban, ucet, email_sent, qr_url,
      polozky,
    });
  } catch (e) {
    console.error('objednavka:', e && e.message ? e.message : e);
    return res.status(500).json({ error: 'Objednávku se nepodařilo vytvořit. Zkus to prosím znovu, nebo nám napiš na oaza.adamanthea@gmail.com.' });
  }
}
