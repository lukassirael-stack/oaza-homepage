// Regresní testy strukturovaných dat akcí. Spuštění z kořene repa: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_DIR = fileURLToPath(new URL('../oaza-web/', import.meta.url));
const WEB = 'https://oaza-adamanthea.cz';
// modul načteme jako ESM bez závislosti na verzi Node (package.json webu nemá "type")
const { eventLd, akceHtml } = await import('data:text/javascript;base64,' +
  readFileSync(join(WEB_DIR, 'api/_akce-render.js')).toString('base64'));

const akce = zmeny => ({
  id: '1', slug: 'akce', nazev: 'Akce', popis: 'Popis ‎**akce** 🌿', datum_text: '1. 5. 2027', datum_od: '2027-05-01',
  datum_konec: '2027-05-01', misto: 'Oáza Adamanthea, Halenkovice 400', obrazek_url: null, platba_typ: 'online',
  cena_czk: 700, cena_eur: 28, stav: 'otevrena', vytvoreno: '2026-12-01T10:00:00+00:00', serie: null, host: null,
  prihlaska_url: '', poradatel: null, poradatel_email: null, poradatel_telefon: null, ...zmeny
});

const VZORKY = {
  dobrovolny: akce({ platba_typ: 'dobrovolny', cena_czk: null, cena_eur: null }),
  dobrovolnyNula: akce({ platba_typ: 'dobrovolny', cena_czk: 0, cena_eur: null }),
  dobrovolnyOnline: akce({ platba_typ: 'dobrovolny', cena_czk: null, cena_eur: null, misto: 'Online' }),
  dobrovolnyMinimum: akce({ platba_typ: 'dobrovolny', cena_czk: 200, cena_eur: null }),
  zdarma: akce({ platba_typ: 'zdarma', cena_czk: null, cena_eur: null }),
  placena: akce(),
  naMisteDesetinna: akce({ platba_typ: 'na_miste', cena_czk: 333, cena_eur: 13.33 }),
  bezCeny: akce({ cena_czk: null, cena_eur: null }),
  obsazena: akce({ stav: 'obsazena' }),
  zrusena: akce({ stav: 'zrusena' }),
  hostVlastniWeb: akce({ host: 'Maja Vaskova', prihlaska_url: 'https://www.majavaskova.com/' }),
  hostPodstranka: akce({ host: 'Lektorka', prihlaska_url: 'https://lektorka.cz/seminar/?a=1' }),
  hostFacebook: akce({ host: 'Lektorka', prihlaska_url: 'https://www.facebook.com/share/abc/' }),
  hostUNas: akce({ host: 'Lektorka' }),
  neplatnaRegistrace: akce({ host: 'Lektorka', prihlaska_url: 'javascript:alert(1)' }),
  poradatelBezWebu: akce({ misto: 'Prostějov', cena_eur: null, poradatel: 'Pořadatelka', poradatel_email: 'p@example.cz', poradatel_telefon: '123456789' })
};

/* Skutečný skript z akce-detail.html spuštěný nad minimální náhradou prohlížeče. */
async function stranka(slug, seznam) {
  const html = readFileSync(join(WEB_DIR, 'akce-detail.html'), 'utf8');
  const skript = [...html.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*ld\+json)[^>]*>([\s\S]*?)<\/script>/g)]
    .map(m => m[1]).find(k => k.includes('function vlozJsonLd'));
  const hlava = [], prvky = {};
  const prvek = tag => {
    const atr = {};
    return { tag, style: {}, classList: { toggle() {}, remove() {}, contains() {} }, addEventListener() {}, scrollIntoView() {},
      setAttribute(k, v) { atr[k] = v; }, getAttribute: k => atr[k] };
  };
  const document = {
    title: '', head: { appendChild: e => hlava.push(e) }, body: prvek('body'), documentElement: prvek('html'),
    createElement: prvek, addEventListener() {},
    getElementById: id => hlava.find(e => e.id === id) || (id === 'obsah' ? (prvky[id] ||= prvek('div')) : null),
    querySelector: s => s.includes('canonical') ? hlava.find(e => e.getAttribute('rel') === 'canonical') || null : (s === 'nav' ? prvek('nav') : null),
    querySelectorAll: () => []
  };
  const okno = { document, location: { search: '', pathname: '/akce/' + slug, hash: '' }, URL, URLSearchParams, console,
    addEventListener() {}, scrollY: 0, setTimeout, fetch: async () => ({ ok: true, json: async () => ({ akce: seznam }) }) };
  okno.window = okno;
  const ctx = vm.createContext(okno);
  vm.runInContext(skript, ctx);
  await new Promise(r => setTimeout(r, 5));
  return { ctx, obsah: prvky.obsah.innerHTML,
    canonical: hlava.filter(e => e.getAttribute('rel') === 'canonical').map(e => e.getAttribute('href')),
    ld: () => hlava.filter(e => e.type === 'application/ld+json').map(e => JSON.parse(e.textContent)) };
}

const zHtml = html => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]));
const canonicalZ = html => [...html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map(m => m[1]);

test('dobrovolný příspěvek bez minima a vstup zdarma: cena 0 a isAccessibleForFree', () => {
  for (const k of ['dobrovolny', 'dobrovolnyNula', 'dobrovolnyOnline', 'zdarma']) {
    const ld = eventLd(VZORKY[k]);
    assert.equal(ld.isAccessibleForFree, true, k);
    assert.deepEqual(ld.offers, { '@type': 'Offer', url: WEB + '/akce/akce', price: 0, priceCurrency: 'CZK', availability: 'https://schema.org/InStock' }, k);
  }
});

test('dobrovolný příspěvek s povinným minimem uvádí minimum jako cenu', () => {
  const ld = eventLd(VZORKY.dobrovolnyMinimum);
  assert.equal(ld.offers.price, 200);
  assert.ok(!('isAccessibleForFree' in ld));
});

test('placené akce zachovají ceny v CZK i EUR, akce bez ceny je bez nabídky', () => {
  const ceny = a => eventLd(a).offers.map(o => [o.price, o.priceCurrency]);
  assert.deepEqual(ceny(VZORKY.placena), [[700, 'CZK'], [28, 'EUR']]);
  assert.deepEqual(ceny(VZORKY.naMisteDesetinna), [[333, 'CZK'], [13.33, 'EUR']]);
  assert.ok(!('isAccessibleForFree' in eventLd(VZORKY.placena)));
  assert.ok(!('offers' in eventLd(VZORKY.bezCeny)));
});

test('dostupnost vychází ze stavu v adminu a datum prodeje se neuvádí', () => {
  const dost = a => eventLd(a).offers[0].availability;
  assert.equal(dost(VZORKY.placena), 'https://schema.org/InStock');
  assert.equal(dost(VZORKY.obsazena), 'https://schema.org/SoldOut');
  assert.equal(dost(VZORKY.zrusena), undefined);
  for (const a of Object.values(VZORKY)) assert.ok(!JSON.stringify(eventLd(a)).includes('validFrom'));
});

test('registrační URL: externí adresa, u ostatních a u neplatné adresy stránka akce', () => {
  const url = a => eventLd(a).offers[0].url;
  assert.equal(url(VZORKY.hostVlastniWeb), 'https://www.majavaskova.com/');
  assert.equal(url(VZORKY.hostPodstranka), 'https://lektorka.cz/seminar/?a=1');
  assert.equal(url(VZORKY.placena), WEB + '/akce/akce');
  assert.equal(url(VZORKY.neplatnaRegistrace), WEB + '/akce/akce');
  assert.ok(akceHtml(VZORKY.hostVlastniWeb, []).includes('<a href="https://www.majavaskova.com/">Přihlásit se na akci'));
  assert.ok(akceHtml(VZORKY.placena, []).includes(`<a href="${WEB}/akce/akce#prihlaseni">Přihlásit se na akci`));
  assert.ok(!akceHtml(VZORKY.neplatnaRegistrace, []).includes('javascript:'));
});

test('organizer: externí pořadatel má svůj web, bez známého webu je url vynechané', () => {
  const org = k => eventLd(VZORKY[k]).organizer;
  assert.deepEqual(org('hostVlastniWeb'), { '@type': 'Person', name: 'Maja Vaskova', url: 'https://www.majavaskova.com/' });
  assert.equal(org('hostPodstranka').url, 'https://lektorka.cz/');
  assert.deepEqual(org('hostFacebook'), { '@type': 'Person', name: 'Lektorka' });
  assert.deepEqual(org('poradatelBezWebu'), { '@type': 'Person', name: 'Pořadatelka', email: 'p@example.cz', telephone: '123456789' });
  for (const k of ['placena', 'hostUNas', 'neplatnaRegistrace'])
    assert.deepEqual(org(k), { '@type': 'Organization', name: 'Oáza Adamanthea', url: WEB }, k);
});

test('stránka akce vkládá jediný Event, shodný s verzí pro vyhledávače', async () => {
  for (const [k, a] of Object.entries(VZORKY)) {
    const s = await stranka(a.slug, [a]);
    s.ctx.vlozJsonLd(a); // ani opakované vykreslení blok nezdvojí
    assert.equal(s.ld().length, 1, k);
    assert.deepEqual(s.ld()[0], JSON.parse(JSON.stringify(eventLd(a))), k);
    assert.equal(zHtml(akceHtml(a, [a])).filter(x => x['@type'] === 'Event').length, 1, k);
  }
});

test('každý termín série má vlastní kanonickou adresu', async () => {
  const t = [akce({ slug: 'kurz', serie: 'kurz' }), akce({ id: '2', slug: 'kurz-2027-06-01', serie: 'kurz', datum_od: '2027-06-01' })];
  for (const a of t) {
    const url = WEB + '/akce/' + a.slug;
    assert.deepEqual(canonicalZ(akceHtml(a, t)), [url]);
    const s = await stranka(a.slug, t);
    assert.deepEqual(s.canonical, [url]);
    assert.equal(s.ld()[0].url, url);
    assert.ok(s.obsah.includes('Vyberte si termín'));
  }
});

test('stránka akce zachová přihlášku, externí registraci i kontakt na pořadatele', async () => {
  const obsah = async a => (await stranka(a.slug, [a])).obsah;
  const nas = await obsah(VZORKY.placena);
  assert.ok(nas.includes('id="f_odeslat"') && nas.includes('name="f_mena"') && nas.includes('id="f_souhrn"'));
  const ext = await obsah(VZORKY.hostVlastniWeb);
  assert.ok(ext.includes('href="https://www.majavaskova.com/"') && !ext.includes('id="f_odeslat"'));
  assert.ok((await obsah(VZORKY.poradatelBezWebu)).includes('mailto:p@example.cz'));
});

test('přehled /akce: ItemList s adresami všech termínů, Event zůstává na detailu', () => {
  const dir = mkdtempSync(join(tmpdir(), 'akce-'));
  try {
    for (const f of ['generuj-akce.mjs', 'akce.html', 'index.html', 'sitemap.xml']) copyFileSync(join(WEB_DIR, f), join(dir, f));
    const vstup = [akce({ slug: 'kurz', serie: 'kurz', nazev: 'Kurz </script>' }), akce({ slug: 'kurz-2', serie: 'kurz' }),
      { ...VZORKY.dobrovolny, slug: 'prispevek' }, akce({ slug: 'zrusena', stav: 'zrusena' })];
    writeFileSync(join(dir, 'vstup.json'), JSON.stringify(vstup));
    const beh = () => { execFileSync(process.execPath, ['generuj-akce.mjs', '--vstup', 'vstup.json'], { cwd: dir }); return readFileSync(join(dir, 'akce.html'), 'utf8'); };
    const html = beh();
    assert.equal(beh(), html); // opakovaný běh nic nepřidává
    const ld = zHtml(html);
    assert.ok(!JSON.stringify(ld).includes('"Event"'));
    const seznamy = ld.filter(x => x['@type'] === 'ItemList');
    assert.equal(seznamy.length, 1);
    const adresy = ['kurz', 'kurz-2', 'prispevek'].map(s => WEB + '/akce/' + s);
    assert.deepEqual(seznamy[0].itemListElement.map(x => x.url), adresy);
    assert.deepEqual(seznamy[0].itemListElement.map(x => x.position), [1, 2, 3]);
    assert.deepEqual(canonicalZ(html), [WEB + '/akce']);
    assert.ok(html.includes('<div class="price">Dobrovolný příspěvek</div>'));
    const mapa = readFileSync(join(dir, 'sitemap.xml'), 'utf8');
    assert.deepEqual([...mapa.matchAll(/<loc>([^<]*\/akce\/[^<]+)<\/loc>/g)].map(m => m[1]), adresy);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('nasazený soubor akce.html je bez Event', () => {
  assert.ok(!JSON.stringify(zHtml(readFileSync(join(WEB_DIR, 'akce.html'), 'utf8'))).includes('"Event"'));
});
