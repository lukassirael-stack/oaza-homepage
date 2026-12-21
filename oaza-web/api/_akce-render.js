// řez po celých znacích: emoji (dvojice kódových jednotek) zůstane vcelku
const rez = (t, n) => Array.from(String(t ?? '')).slice(0, n).join('').trim();
// api/_akce-render.js — HTML verze detailu akce pro vyhledávače (Google, Seznam, Bing…).
// Lidé dostávají interaktivní akce-detail.html; vyhledávače přes rewrite ve vercel.json
// dostanou tuto stránku se stejným obsahem (název, termín, místo, cena, popis) + JSON-LD Event.
// Volá se z api/produkt-render.js: GET /api/produkt-render?akce=SLUG

const WEB = 'https://oaza-adamanthea.cz';

const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const fmt = x => Number(x).toLocaleString('cs-CZ');

function cenaText(a) {
  if (a.platba_typ === 'zdarma') return 'Vstup zdarma';
  if (a.platba_typ === 'dobrovolny') return 'Dobrovolný příspěvek';
  const c = [];
  if (a.cena_czk != null) c.push(fmt(a.cena_czk) + ' Kč');
  if (a.cena_eur != null) c.push(fmt(a.cena_eur) + ' €');
  let t = c.join(' / ');
  if (a.platba_typ === 'na_miste' && t) t += ' (na místě)';
  return t;
}

function datumText(a) {
  if (a.datum_text) return a.datum_text;
  if (a.datum_od) {
    try {
      return new Date(a.datum_od + 'T12:00:00').toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Prague' });
    } catch (e) {}
  }
  return '';
}

// Stejný převod Markdownu jako na stránce akce (nadpisy, tučně, kurzíva, odkazy, odrážky, odstavce).
function mdNaHtml(md) {
  const escMd = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const radky = escMd(md).split(/\r?\n/);
  const inline = s => s
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" rel="noopener">$1</a>');
  let html = '', vSeznamu = false, odst = [];
  const zavriSeznam = () => { if (vSeznamu) { html += '</ul>'; vSeznamu = false; } };
  const vypustOdst = () => { if (odst.length) { html += '<p>' + inline(odst.join('<br>')) + '</p>'; odst = []; } };
  for (const raw of radky) {
    const l = raw.trim();
    if (!l) { zavriSeznam(); vypustOdst(); continue; }
    const h = l.match(/^(#{1,3})\s+(.*)$/);
    if (h) { zavriSeznam(); vypustOdst(); const lvl = h[1].length + 1; html += '<h' + lvl + '>' + inline(h[2]) + '</h' + lvl + '>'; continue; }
    if (/^[-•*]\s+/.test(l)) { vypustOdst(); if (!vSeznamu) { html += '<ul>'; vSeznamu = true; } html += '<li>' + inline(l.replace(/^[-•*]\s+/, '')) + '</li>'; continue; }
    zavriSeznam();
    odst.push(l);
  }
  zavriSeznam(); vypustOdst();
  return html;
}

// Platná adresa http(s) externí registrace; cokoli jiného vrací prázdný text.
function registraceUrl(a) {
  try {
    const u = new URL(String(a.prihlaska_url || '').trim());
    return /^https?:$/.test(u.protocol) && u.hostname.includes('.') ? u.href : '';
  } catch (e) { return ''; }
}

// Web pořadatele odvozený z adresy jeho registrace. Sdílené služby (sociální sítě, formuláře,
// prodej vstupenek, hosting aplikací) patří provozovateli služby, proto u nich vrací prázdný text.
const SDILENE_SLUZBY = /(^|\.)(oaza-adamanthea\.cz|facebook\.com|fb\.com|fb\.me|instagram\.com|google\.com|forms\.gle|goo\.gl|bit\.ly|linktr\.ee|youtube\.com|wa\.me|whatsapp\.com|t\.me|vercel\.app|netlify\.app|github\.io|typeform\.com|jotform\.com|tally\.so|forms\.office\.com|eventbrite\.[a-z.]+|goout\.net|smsticket\.cz|ticketportal\.cz|simpleshop\.cz|fapi\.cz|reservio\.com|reenio\.cz)$/i;
function webPoradatele(a) {
  const reg = registraceUrl(a);
  if (!reg) return '';
  const u = new URL(reg);
  return SDILENE_SLUZBY.test(u.hostname) ? '' : u.origin + '/';
}

// JSON-LD Event — shodné s tím, co vkládá JavaScript na stránce akce (hlídá tests/akce-jsonld.test.mjs).
export function eventLd(a) {
  const url = WEB + '/akce/' + encodeURIComponent(a.slug);
  const misto = String(a.misto || '').trim();
  const jeOnline = /d[aá]lkov|online|p[řr]enos/i.test(misto);
  const jeOaza = !misto || /halenkovice|o[aá]za/i.test(misto);
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: a.nazev || '',
    url,
    eventStatus: a.stav === 'zrusena' ? 'https://schema.org/EventCancelled' : 'https://schema.org/EventScheduled',
    eventAttendanceMode: jeOnline ? 'https://schema.org/OnlineEventAttendanceMode' : 'https://schema.org/OfflineEventAttendanceMode',
    organizer: { '@type': 'Organization', name: 'Oáza Adamanthea', url: WEB },
    performer: String(a.host || '').trim()
      ? { '@type': 'Person', name: String(a.host).trim() }
      : { '@type': 'Organization', name: 'Oáza Adamanthea', url: WEB }
  };
  const poradatel = String(a.poradatel || '').trim();
  if (poradatel && !String(a.prihlaska_url || '').trim() && String(a.poradatel_email || a.poradatel_telefon || '').trim()) {
    ld.organizer = { '@type': 'Person', name: poradatel };
    if (String(a.poradatel_email || '').trim()) ld.organizer.email = String(a.poradatel_email).trim();
    if (String(a.poradatel_telefon || '').trim()) ld.organizer.telephone = String(a.poradatel_telefon).trim();
  } else if (String(a.host || '').trim() && registraceUrl(a)) {
    // hostující lektor s vlastní registrací je pořadatelem; adresu webu uvádíme, jen když ji známe
    ld.organizer = { '@type': 'Person', name: String(a.host).trim() };
    const web = webPoradatele(a);
    if (web) ld.organizer.url = web;
  }
  if (a.datum_od) ld.startDate = a.datum_od;
  if (a.datum_konec) ld.endDate = a.datum_konec;
  if (jeOnline) {
    ld.location = { '@type': 'VirtualLocation', url };
  } else if (jeOaza) {
    ld.location = { '@type': 'Place', name: 'Oáza Adamanthea',
      address: { '@type': 'PostalAddress', streetAddress: 'Halenkovice 400', addressLocality: 'Halenkovice', postalCode: '763 63', addressRegion: 'Zlínský kraj', addressCountry: 'CZ' } };
  } else {
    ld.location = { '@type': 'Place', name: misto, address: misto };
  }
  if (a.obrazek_url) ld.image = [a.obrazek_url];
  const popis = rez(String(a.popis || '').replace(/[#*\[\]\u200e\u200f]/g, '').replace(/\s+/g, ' ').trim(), 300);
  ld.description = popis || ((a.nazev || 'Akce') + (a.datum_text ? ' – ' + a.datum_text : '') +
    (jeOnline ? '. Dálková akce Oázy Adamanthea.' : '. Oáza Adamanthea, Crystal & Retreat centrum v Halenkovicích.'));
  // Nabídka nese jen to, co je v adminu: cenu, měnu a stav. Datum zahájení prodeje evidované není.
  const DOSTUPNOST = { otevrena: 'https://schema.org/InStock', obsazena: 'https://schema.org/SoldOut' };
  const nabidka = (cena, mena) => {
    const o = { '@type': 'Offer', url: registraceUrl(a) || url, price: Number(cena), priceCurrency: mena };
    if (DOSTUPNOST[a.stav]) o.availability = DOSTUPNOST[a.stav];
    return o;
  };
  const nabidky = [];
  // dobrovolný příspěvek s vyplněnou kladnou částkou = povinné minimum, uvádí se jako cena
  const maMinimum = Number(a.cena_czk) > 0 || Number(a.cena_eur) > 0;
  if (a.platba_typ === 'zdarma' || (a.platba_typ === 'dobrovolny' && !maMinimum)) {
    ld.isAccessibleForFree = true;
    nabidky.push(nabidka(0, 'CZK'));
  } else {
    if (a.cena_czk != null) nabidky.push(nabidka(a.cena_czk, 'CZK'));
    if (a.cena_eur != null) nabidky.push(nabidka(a.cena_eur, 'EUR'));
  }
  if (nabidky.length) ld.offers = nabidky.length === 1 ? nabidky[0] : nabidky;
  return ld;
}

export function akceHtml(a, vsechny) {
  const url = WEB + '/akce/' + encodeURIComponent(a.slug);
  // série: každý termín je samostatná událost s vlastní kanonickou adresou (stejně jako na stránce)
  const terminy = a.serie
    ? vsechny.filter(x => x.serie === a.serie && x.stav !== 'zrusena')
        .sort((x, y) => String(x.datum_od || '9999').localeCompare(String(y.datum_od || '9999')))
    : [a];

  const datum = datumText(a);
  const cena = cenaText(a);
  const host = String(a.host || '').trim();
  // přihlášení u pořadatele: Oáza přijíždí jinam, zájemci se hlásí pořadateli e-mailem nebo telefonem
  const porEmail = String(a.poradatel_email || '').trim(), porTel = String(a.poradatel_telefon || '').trim();
  const uPoradatele = !String(a.prihlaska_url || '').trim() && !!(porEmail || porTel);
  const poradatel = uPoradatele ? String(a.poradatel || '').trim() : '';
  const porKontakt = [porEmail ? `<a href="mailto:${esc(porEmail)}">${esc(porEmail)}</a>` : '', porTel ? `<a href="tel:${esc(porTel.replace(/[^\d+]/g, ''))}">${esc(porTel)}</a>` : ''].filter(Boolean).join(' · ');
  const popisCisty = String(a.popis || '').replace(/[#*\[\]\u200e\u200f]/g, '').replace(/\s+/g, ' ').trim();
  const desc = rez((popisCisty || `${a.nazev}${datum ? ' — ' + datum : ''}. Oáza Adamanthea, Crystal & Retreat centrum v Halenkovicích.`), 155);
  const titulek = `${a.nazev || 'Akce'}${datum ? ' — ' + datum : ''} | Oáza Adamanthea`;
  const stav = a.stav === 'obsazena' ? 'Obsazeno' : (a.stav === 'zrusena' ? 'Zrušeno' : '');

  const dalsiTerminy = terminy.filter(x => x.slug !== a.slug);
  const dalsiAkce = vsechny.filter(x => x.slug !== a.slug && x.stav !== 'zrusena' && (!a.serie || x.serie !== a.serie)).slice(0, 6);

  const crumbs = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Oáza Adamanthea', item: WEB + '/' },
      { '@type': 'ListItem', position: 2, name: 'Akce', item: WEB + '/akce' },
      { '@type': 'ListItem', position: 3, name: a.nazev || 'Akce', item: url }
    ]
  };
  const json = o => JSON.stringify(o).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="cs">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(titulek)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:title" content="${esc(a.nazev || 'Akce')} — Oáza Adamanthea">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Oáza Adamanthea">
<meta property="og:locale" content="cs_CZ">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(a.obrazek_url || WEB + '/img/og-nahled-zima-2026.jpg')}">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${json(eventLd(a))}</script>
<script type="application/ld+json">${json(crumbs)}</script>
<style>body{font-family:Georgia,serif;max-width:760px;margin:0 auto;padding:24px;color:#1c2a3a;background:#F6F1E7;line-height:1.6}img{max-width:100%;height:auto;border-radius:12px}a{color:#9a7628}</style>
</head>
<body>
<p><a href="${WEB}/akce">← Všechny akce</a> · <a href="${WEB}/">Oáza Adamanthea</a></p>
<article>
  <h1>${esc(a.nazev || 'Akce')}</h1>
  ${stav ? `<p><strong>${stav}</strong></p>` : ''}
  ${datum ? `<p><strong>Termín:</strong> ${esc(datum)}</p>` : ''}
  <p><strong>Místo:</strong> ${esc(a.misto || 'Oáza Adamanthea, Halenkovice 400, 763 63 Halenkovice')}</p>
  ${host ? `<p><strong>Hostuje:</strong> ${esc(host)}</p>` : ''}
  ${poradatel ? `<p><strong>Pořádá:</strong> ${esc(poradatel)}</p>` : ''}
  ${uPoradatele ? `<p><strong>Přihlášení u pořadatele:</strong> ${porKontakt}</p>` : ''}
  ${cena ? `<p><strong>Cena:</strong> ${esc(cena)}</p>` : ''}
  ${a.obrazek_url ? `<img src="${esc(a.obrazek_url)}" alt="${esc(a.nazev || 'Akce')}">` : ''}
  ${mdNaHtml(a.popis || '')}
  <p><a href="${esc(registraceUrl(a) || url + '#prihlaseni')}">Přihlásit se na akci</a> · <a href="${WEB}/kontakt">Kontakt</a></p>
</article>
${dalsiTerminy.length ? `<section><h2>Další termíny</h2><ul>${dalsiTerminy.map(x => `<li><a href="${WEB}/akce/${encodeURIComponent(x.slug)}">${esc(datumText(x) || x.nazev)}</a></li>`).join('')}</ul></section>` : ''}
${dalsiAkce.length ? `<section><h2>Další akce v Oáze</h2><ul>${dalsiAkce.map(x => `<li><a href="${WEB}/akce/${encodeURIComponent(x.slug)}">${esc(x.nazev)}</a>${datumText(x) ? ' — ' + esc(datumText(x)) : ''}</li>`).join('')}</ul></section>` : ''}
<footer><p>Oáza Adamanthea — Crystal &amp; Retreat centrum, Halenkovice 400, 763 63 Halenkovice · <a href="${WEB}/pobyt">Ubytování</a> · <a href="${WEB}/nabidka-sluzeb">Terapie a služby</a></p></footer>
</body>
</html>`;
}

export async function akceRender(req, res) {
  const URL = process.env.SUPABASE_URL;
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (!URL || !KEY) return res.status(500).send('Chybí SUPABASE_URL / SUPABASE_SERVICE_KEY.');

  const slug = String(req.query.akce || '');
  try {
    // stejný výběr jako /api/akce-list: publikované akce, které ještě neproběhly
    const cols = 'id,slug,nazev,popis,datum_text,datum_od,datum_konec,misto,obrazek_url,platba_typ,cena_czk,cena_eur,stav,poradi,vytvoreno,serie,host,prihlaska_url,poradatel,poradatel_email,poradatel_telefon';
    const dnes = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Prague' });
    const r = await fetch(`${URL}/rest/v1/akce?aktivni=eq.true&or=(datum_konec.gte.${dnes},and(datum_konec.is.null,datum_od.gte.${dnes}),and(datum_konec.is.null,datum_od.is.null))&select=${cols}&order=poradi.asc,datum_od.asc`,
      { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
    if (!r.ok) throw new Error('GET ' + r.status);
    const vsechny = await r.json();
    const a = vsechny.find(x => x.slug === slug);
    if (!a) throw { kod: 404 };

    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=3600');
    return res.status(200).send(akceHtml(a, vsechny));
  } catch (e) {
    const kod = e && e.kod === 404 ? 404 : 500;
    return res.status(kod).send(`<!DOCTYPE html><html lang="cs"><head><meta charset="UTF-8"><meta name="robots" content="noindex"><title>Akce — Oáza Adamanthea</title></head><body><p>${kod === 404 ? 'Tato akce už proběhla.' : 'Akci se teď nepodařilo načíst.'} <a href="${WEB}/akce">Zobrazit aktuální akce</a></p></body></html>`);
  }
}
