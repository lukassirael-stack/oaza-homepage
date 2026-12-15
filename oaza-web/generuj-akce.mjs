#!/usr/bin/env node
/**
 * generuj-akce.mjs — Oáza Adamanthea
 * ----------------------------------
 * „Zapéká" aktuální akce přímo do oaza-web/akce.html, aby je viděly vyhledávače
 * i AI nástroje (ChatGPT, Claude, Perplexity, Gemini), které nespouští JavaScript.
 *
 * Je to JEDINÝ soubor, který je potřeba. Při prvním běhu si sám upraví akce.html
 * (vloží značky a přepne načítání na tichý fallback). Od té chvíle jen doplňuje
 * aktuální seznam akcí mezi značky.
 *
 * Běží automaticky každou noc přes GitHub Action (viz .github/workflows/generuj-akce.yml).
 *
 * Ruční spuštění:
 *   node generuj-akce.mjs
 *
 * Bezpečnost: když API selže, skript spadne s chybou a NIC nezapíše —
 * web zůstane v posledním funkčním stavu. JavaScript na stránce zůstává funkční:
 * po načtení dál stáhne živá data z API a obsah překreslí; při chybě ponechá
 * zapečený obsah, takže /akce nikdy nezůstane prázdné.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const KOREN   = dirname(fileURLToPath(import.meta.url));
// akce.html hledáme buď ve vlastní složce (když skript leží v oaza-web/),
// nebo v podsložce oaza-web/ (když skript leží v kořeni repa) — funguje v obou případech
const KANDIDATI = [
  join(KOREN, 'akce.html'),
  join(KOREN, 'oaza-web', 'akce.html')
];
const SOUBOR  = KANDIDATI.find(existsSync);

// titulka: stejná logika hledání jako u akce.html
const KANDIDATI_INDEX = [
  join(KOREN, 'index.html'),
  join(KOREN, 'oaza-web', 'index.html')
];
const TITULKA = KANDIDATI_INDEX.find(existsSync);
const POCET_NA_TITULCE = 3;

// sitemap.xml: stejná logika hledání — do ní se zapisují adresy aktuálních akcí
const KANDIDATI_SITEMAP = [
  join(KOREN, 'sitemap.xml'),
  join(KOREN, 'oaza-web', 'sitemap.xml')
];
const SITEMAP = KANDIDATI_SITEMAP.find(existsSync);
const WEB = 'https://oaza-adamanthea.cz';

const API_URL = 'https://oaza-adamanthea.cz/api/akce-list';

if(!SOUBOR){
  console.error('Nenašel jsem akce.html (hledal jsem: ' + KANDIDATI.join(', ') + '). Generování zastaveno.');
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/*  Načtení akcí z živého API                                          */
/* ------------------------------------------------------------------ */

async function nactiAkce(){
  // volitelně --vstup soubor.json pro lokální testování
  const arg = process.argv.indexOf('--vstup');
  if(arg !== -1){
    const data = JSON.parse(readFileSync(process.argv[arg + 1], 'utf8'));
    const a = Array.isArray(data) ? data : data.akce;
    if(!Array.isArray(a)) throw new Error('Vstupní soubor neobsahuje pole akcí.');
    return a;
  }
  const r = await fetch(API_URL, { headers: { accept: 'application/json' } });
  if(!r.ok) throw new Error(`API vrátilo stav ${r.status} — generování zastaveno, nic nebylo změněno.`);
  const data = await r.json();
  if(!data || !Array.isArray(data.akce)) throw new Error('API nevrátilo pole „akce" — generování zastaveno.');
  return data.akce;
}

/* ------------------------------------------------------------------ */
/*  Pomocné funkce (shodné s tím, co kreslí JavaScript na /akce)       */
/* ------------------------------------------------------------------ */

function esc(s){
  return String(s ?? '')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function fmt(x){ return Number(x).toLocaleString('cs-CZ'); }
// řez po celých znacích: emoji (dvojice kódových jednotek) zůstane vcelku
function rez(s, n){ return Array.from(String(s ?? '')).slice(0, n).join('').trim(); }
function zkrat(s, n = 140){
  if(!s) return '';
  const t = String(s).replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
  return Array.from(t).length > n ? rez(t, n) + '…' : t;
}
function cenaText(a){
  if(a.platba_typ === 'zdarma') return 'Vstup zdarma';
  const c = [];
  if(a.cena_czk != null) c.push(fmt(a.cena_czk) + ' Kč');
  if(a.cena_eur != null) c.push(fmt(a.cena_eur) + ' €');
  let t = c.join(' / ');
  if(a.platba_typ === 'na_miste' && t) t += ' (na místě)';
  return t;
}

const STAVY = {
  otevrena: { cls:'',       txt:'' },
  obsazena: { cls:'full',   txt:'Obsazeno' },
  zrusena:  { cls:'cancel', txt:'Zrušeno' }
};

function kartaAkce(a){
  const st    = STAVY[a.stav] || STAVY.otevrena;
  const badge = st.txt ? `<span class="badge ${st.cls}">${st.txt}</span>` : '';
  const img   = a.obrazek_url
    ? `<img src="${esc(a.obrazek_url)}" alt="${esc((a.nazev||'').replace(/"/g,''))}" loading="lazy">`
    : `<div class="ph">Oáza Adamanthea</div>`;
  const cena  = cenaText(a);
  return `<a class="card ${a.stav==='zrusena'?'cancelled':''}" href="/akce/${encodeURIComponent(a.slug)}">
        <div class="thumb">${img}${badge}</div>
        <div class="body">
          <h3>${esc(a.nazev||'')}</h3>
          <div class="meta">
            ${a.datum_text?`<span>📅 ${esc(a.datum_text)}</span>`:''}
            ${a.misto?`<span>📍 ${esc(a.misto)}</span>`:''}
          </div>
          <div class="excerpt">${esc(zkrat(a.popis))}</div>
          ${cena?`<div class="price">${cena}</div>`:''}
          <span class="more">Více o akci</span>
        </div>
      </a>`;
}

/* ------------------------------------------------------------------ */
/*  Karta pro titulku — musí odpovídat značkování v index.html         */
/*  a tomu, co po načtení dokresluje JavaScript na stránce.            */
/* ------------------------------------------------------------------ */

const SIPKA = '<svg width="18" height="12" viewBox="0 0 18 12" fill="none">'
            + '<path d="M1 6 H16 M11 1 L16 6 L11 11" stroke="#b06a6c" stroke-width="1.3"/></svg>';

function kartaTitulka(a){
  const foto = a.obrazek_url
    ? `<img class="akce-foto" src="${esc(a.obrazek_url)}" alt="${esc(a.nazev)}" loading="lazy">`
    : `<div class="akce-foto" style="display:flex;align-items:center;justify-content:center;background:#efe4cd;color:#9a7628;font-family:Cinzel,serif;letter-spacing:2px">OÁZA</div>`;
  return `<article class="akce-card">${foto}
      <div class="akce-body">
        ${a.datum_text ? `<p class="datum">${esc(a.datum_text)}</p>` : ''}
        <h3>${esc(a.nazev || '')}</h3>
        <p>${esc(zkrat(a.popis, 105))}</p>
        <a class="vice" href="/akce/${encodeURIComponent(a.slug)}">Více o akci ${SIPKA}</a>
      </div>
    </article>`;
}

/* ------------------------------------------------------------------ */
/*  Vyhledávače: JSON-LD Event pro /akce a adresy akcí do sitemap.xml  */
/*  (shodné s tím, co vkládá JavaScript na stránce detailu akce)       */
/* ------------------------------------------------------------------ */

function eventLd(a){
  const url   = WEB + '/akce/' + encodeURIComponent(a.slug);
  const misto = String(a.misto || '').trim();
  const jeOnline = /d[aá]lkov|online|p[řr]enos/i.test(misto);
  const jeOaza   = !misto || /halenkovice|o[aá]za/i.test(misto);
  const ld = {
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
  if(poradatel && !String(a.prihlaska_url || '').trim() && String(a.poradatel_email || a.poradatel_telefon || '').trim()){
    ld.organizer = { '@type': 'Person', name: poradatel };
    if(String(a.poradatel_email || '').trim()) ld.organizer.email = String(a.poradatel_email).trim();
    if(String(a.poradatel_telefon || '').trim()) ld.organizer.telephone = String(a.poradatel_telefon).trim();
  }
  if(a.datum_od)    ld.startDate = a.datum_od;
  if(a.datum_konec) ld.endDate   = a.datum_konec;
  if(jeOnline){
    ld.location = { '@type': 'VirtualLocation', url };
  } else if(jeOaza){
    ld.location = { '@type': 'Place', name: 'Oáza Adamanthea',
      address: { '@type': 'PostalAddress', streetAddress: 'Halenkovice 400', addressLocality: 'Halenkovice', postalCode: '763 63', addressRegion: 'Zlínský kraj', addressCountry: 'CZ' } };
  } else {
    ld.location = { '@type': 'Place', name: misto, address: misto };
  }
  if(a.obrazek_url) ld.image = [a.obrazek_url];
  const popis = rez(String(a.popis || '').replace(/[#*\[\]\u200e\u200f]/g,'').replace(/\s+/g,' ').trim(), 300);
  ld.description = popis || ((a.nazev || 'Akce') + (a.datum_text ? ' – ' + a.datum_text : '') +
    (jeOnline ? '. Dálková akce Oázy Adamanthea.' : '. Oáza Adamanthea, Crystal & Retreat centrum v Halenkovicích.'));
  const nabidka = (cena, mena) => {
    const o = { '@type': 'Offer', url, price: String(cena), priceCurrency: mena,
      availability: a.stav === 'obsazena' ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock' };
    if(a.vytvoreno) o.validFrom = String(a.vytvoreno).slice(0, 10);
    return o;
  };
  const nabidky = [];
  if(a.platba_typ === 'zdarma') nabidky.push(nabidka(0, 'CZK'));
  else if(a.platba_typ !== 'dobrovolny'){
    if(a.cena_czk != null) nabidky.push(nabidka(a.cena_czk, 'CZK'));
    if(a.cena_eur != null) nabidky.push(nabidka(a.cena_eur, 'EUR'));
  }
  if(nabidky.length) ld.offers = nabidky.length === 1 ? nabidky[0] : nabidky;
  return ld;
}

function jsonLdAkci(akce){
  const platne = akce.filter(a => a.slug && a.datum_od);
  if(!platne.length) return '';
  const ld = { '@context': 'https://schema.org', '@graph': platne.map(eventLd) };
  return '<script type="application/ld+json">' + JSON.stringify(ld).replace(/</g, '\\u003c') + '</script>';
}

function sitemapAkci(akce){
  return akce
    .filter(a => a.slug && a.stav !== 'zrusena')
    .map(a => `  <url><loc>${WEB}/akce/${encodeURIComponent(a.slug)}</loc>`
            + (a.vytvoreno ? `<lastmod>${String(a.vytvoreno).slice(0, 10)}</lastmod>` : '')
            + `<changefreq>weekly</changefreq><priority>0.7</priority></url>`)
    .join('\n');
}

/* ------------------------------------------------------------------ */
/*  Samoinstalace: při prvním běhu vloží značky do akce.html           */
/* ------------------------------------------------------------------ */

function pripravSoubor(html){
  if(html.includes('<!-- AKCE:START -->')) return html; // už upraveno dřív

  // 1) mřížka + odstranění „Načítám akce…"
  const puvodniMain = `<main class="wrap">
  <div id="grid" class="grid"></div>
  <div id="loading" class="loading">Načítám akce…</div>
</main>`;
  const novyMain = `<main class="wrap">
  <div id="grid" class="grid"><!-- AKCE:START --><!-- AKCE:END --></div>
</main>`;
  if(!html.includes(puvodniMain)){
    throw new Error('V akce.html nebyla nalezena očekávaná struktura <main>. Soubor se možná změnil — generování zastaveno.');
  }
  html = html.replace(puvodniMain, novyMain);

  // 2) JavaScript: při chybě/nedostupném API tiše ponechat zapečený obsah
  const puvodniLoad = `  try{
    const r = await fetch('/api/akce-list');
    const {akce} = await r.json();
    document.getElementById('loading').style.display='none';
    const grid = document.getElementById('grid');
    if(!akce || !akce.length){`;
  const novyLoad = `  try{
    const r = await fetch('/api/akce-list');
    if(!r.ok) return; // ponecháme předgenerovaný statický obsah
    const {akce} = await r.json();
    if(!Array.isArray(akce)) return;
    const grid = document.getElementById('grid');
    if(!akce.length){`;
  if(html.includes(puvodniLoad)) html = html.replace(puvodniLoad, novyLoad);

  const puvodniCatch = `  }catch(e){
    document.getElementById('loading').textContent='Akce se nepodařilo načíst. Zkuste obnovit stránku.';
  }`;
  const novyCatch = `  }catch(e){ /* ponecháme předgenerovaný statický obsah */ }`;
  if(html.includes(puvodniCatch)) html = html.replace(puvodniCatch, novyCatch);

  return html;
}

/* ------------------------------------------------------------------ */
/*  Hlavní běh                                                         */
/* ------------------------------------------------------------------ */

function nahradMeziZnackami(html, start, konec, obsah, kde){
  const i = html.indexOf(start);
  const j = html.indexOf(konec);
  if(i === -1 || j === -1 || j < i){
    throw new Error(`Značky ${start} / ${konec} se v ${kde} nepodařilo najít — nic nebylo zapsáno.`);
  }
  return html.slice(0, i + start.length) + '\n' + obsah + '\n' + html.slice(j);
}

const akce = await nactiAkce();
console.log(`Načteno ${akce.length} akcí.`);

/* --- /akce ---------------------------------------------------------- */
let html = readFileSync(SOUBOR, 'utf8');
html = pripravSoubor(html);

const grid = akce.length
  ? akce.map(kartaAkce).join('\n      ')
  : `<div class="empty">Zatím nejsou vypsané žádné akce. Sledujte nás na Facebooku a Instagramu. 🌿</div>`;

html = nahradMeziZnackami(html, '<!-- AKCE:START -->', '<!-- AKCE:END -->', grid, 'akce.html');

// JSON-LD Event všech vypsaných akcí do hlavičky (značky se při prvním běhu vloží samy)
if(!html.includes('<!-- AKCE-LD:START -->')){
  if(!html.includes('</head>')) throw new Error('V akce.html chybí </head> — generování zastaveno.');
  html = html.replace('</head>', '<!-- AKCE-LD:START --><!-- AKCE-LD:END -->\n</head>');
}
html = nahradMeziZnackami(html, '<!-- AKCE-LD:START -->', '<!-- AKCE-LD:END -->', jsonLdAkci(akce), 'akce.html');

/* --- sitemap.xml ---------------------------------------------------- */
let xmlSitemap = null;
if(SITEMAP){
  xmlSitemap = readFileSync(SITEMAP, 'utf8');
  if(!xmlSitemap.includes('<!-- AKCE:START -->')){
    if(!xmlSitemap.includes('</urlset>')) throw new Error('V sitemap.xml chybí </urlset> — generování zastaveno.');
    xmlSitemap = xmlSitemap.replace('</urlset>', '<!-- AKCE:START --><!-- AKCE:END -->\n</urlset>');
  }
  xmlSitemap = nahradMeziZnackami(xmlSitemap, '<!-- AKCE:START -->', '<!-- AKCE:END -->', sitemapAkci(akce), 'sitemap.xml');
}

/* --- titulka -------------------------------------------------------- */
// API už proběhlé akce nevrací, takže bereme prostě první tři.
// Zrušené na titulku nepatří — ty ať si člověk najde v kalendáři.
let htmlTitulka = null;
if(TITULKA){
  const nejblizsi = akce.filter(a => a.stav !== 'zrusena').slice(0, POCET_NA_TITULCE);
  const karty = nejblizsi.length
    ? nejblizsi.map(kartaTitulka).join('\n\n    ')
    : `<p class="datum" style="text-align:center;grid-column:1/-1">Právě chystáme další setkání. Sledujte nás na Facebooku a Instagramu. 🌿</p>`;
  htmlTitulka = nahradMeziZnackami(
    readFileSync(TITULKA, 'utf8'),
    '<!-- AKCE-TITULKA:START -->', '<!-- AKCE-TITULKA:END -->',
    karty, 'index.html'
  );
}

/* --- zápis až na konci: když cokoli selže, nezmění se nic ----------- */
writeFileSync(SOUBOR, html);
console.log(`✓ Zapečeno ${akce.length} akcí do akce.html.`);
if(htmlTitulka){
  writeFileSync(TITULKA, htmlTitulka);
  console.log(`✓ Zapečeny nejbližší akce (max ${POCET_NA_TITULCE}) do index.html.`);
} else {
  console.warn('! index.html jsem nenašel — titulka nebyla aktualizována.');
}
if(xmlSitemap){
  writeFileSync(SITEMAP, xmlSitemap);
  console.log('✓ Adresy akcí zapsány do sitemap.xml.');
} else {
  console.warn('! sitemap.xml jsem nenašel — adresy akcí nebyly zapsány.');
}
console.log('Hotovo.');
