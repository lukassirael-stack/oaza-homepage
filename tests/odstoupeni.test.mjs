// Regresní testy odstoupení od smlouvy (§ 1830a OZ). Spuštění z kořene repa: node --test tests/*.test.mjs
// Supabase i Brevo jsou nahrazené atrapou, ven neodejde žádný požadavek.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const zdroj = readFileSync(fileURLToPath(new URL('../oaza-web/api/_odstoupeni.js', import.meta.url)));
const { odstoupeni, pouceniDoMailu } = await import('data:text/javascript;base64,' + zdroj.toString('base64'));

process.env.SUPABASE_URL = 'https://supabase.test'; process.env.SUPABASE_SERVICE_KEY = 'testovaci-klic-0123456789'; process.env.BREVO_API_KEY = 'test';
const OAZA = 'oaza.adamanthea@gmail.com';
const ID = '11111111-2222-4333-8444-555555555555';
const DATA = { id: ID, jmeno: 'Testovací Zákaznice', smlouva: 'Objednávka #TEST', email: 'test@example.com', duvod: '', kontrola: '' };

let radky, maily, volani, vypadek;
beforeEach(() => {
  radky = new Map(); maily = []; volani = []; vypadek = { db: false, zakaznik: false, oaza: false, limit: false };
  globalThis.fetch = async (url, o = {}) => {
    const m = o.method || 'GET', telo = o.body ? JSON.parse(o.body) : null, ok = (d, s = 200) => new Response(d === null ? null : JSON.stringify(d), { status: s });
    volani.push(`${m} ${url}`);
    if (url === 'https://api.brevo.com/v3/smtp/email') {
      const komu = telo.to[0].email;
      if (komu === OAZA ? vypadek.oaza : vypadek.zakaznik) return ok({ message: 'výpadek' }, 500);
      maily.push({ komu, predmet: telo.subject, html: telo.htmlContent, text: telo.textContent, odpoved: telo.replyTo.email }); return ok({ messageId: 'x' }, 201);
    }
    if (vypadek.db) throw new Error('databáze mimo provoz');
    const cesta = url.replace('https://supabase.test/rest/v1/', '');
    if (cesta === 'rpc/overeni_limit') return ok(vypadek.limit);
    if (cesta === 'overeni_pokusy') return ok(null, 201);
    if (cesta.startsWith('odstoupeni_smlouvy')) {
      const id = (cesta.match(/id=eq\.([^&]+)/) || [])[1];
      if (m === 'GET') return ok(radky.has(id) ? [radky.get(id)] : []);
      if (m === 'POST') { radky.set(telo.id, { ...telo }); return ok(null, 201); }
      if (m === 'PATCH') { Object.assign(radky.get(id), telo); return ok(null); }
    }
    throw new Error('nečekaný požadavek ' + m + ' ' + url);
  };
  console.log = () => {}; console.error = () => {};
});
async function posli(zmeny = {}, metoda = 'POST') {
  const v = { status: 0, telo: null };
  await odstoupeni({ method: metoda, body: { ...DATA, ...zmeny }, headers: { 'x-forwarded-for': '203.0.113.9' } }, { status(s) { v.status = s; return this; }, json(t) { v.telo = t; return v; } });
  return v;
}
const zakaznikovi = () => maily.filter(m => m.komu !== OAZA), oaze = () => maily.filter(m => m.komu === OAZA);

test('uloží prohlášení a čas, informuje Oázu a potvrdí zákazníkovi celé znění s datem a časem', async () => {
  const v = await posli({ duvod: 'Jiná velikost' });
  assert.equal(v.status, 200); assert.equal(v.telo.potvrzeni, true);
  const r = radky.get(ID);
  assert.ok(Math.abs(Date.now() - Date.parse(r.prijato)) < 5000); assert.ok(r.zakaznik_potvrzeno && r.oaza_upozorneno);
  assert.equal(zakaznikovi().length, 1); assert.equal(oaze().length, 1);
  const m = zakaznikovi()[0];
  assert.equal(m.komu, 'test@example.com');
  for (const kus of ['odstupuji od smlouvy', 'Objednávka #TEST', 'Testovací Zákaznice', 'test@example.com', 'Jiná velikost', v.telo.kdy]) { assert.ok(m.html.includes(kus), 'HTML: ' + kus); assert.ok(m.text.includes(kus), 'text: ' + kus); }
  assert.match(v.telo.kdy, /\d+\. \d+\. \d{4}.*\d{2}:\d{2}:\d{2}/);
  assert.equal(oaze()[0].odpoved, 'test@example.com');
});
test('objednávek, plateb ani přístupů se nedotkne', async () => {
  await posli();
  for (const u of volani) assert.match(u, /odstoupeni_smlouvy|overeni_limit|overeni_pokusy|api\.brevo\.com/);
});
test('důvod je nepovinný, ostatní pole povinná', async () => {
  assert.equal((await posli()).status, 200);
  for (const pole of ['jmeno', 'smlouva', 'email']) { const v = await posli({ [pole]: '  ' }); assert.equal(v.status, 400); assert.equal(v.telo.pole, pole); }
  assert.equal((await posli({ email: 'test@example' })).telo.pole, 'email');
  assert.equal((await posli({ smlouva: 'x'.repeat(501) })).telo.pole, 'smlouva');
  assert.equal((await posli({}, 'GET')).status, 405);
});
test('opakované odeslání téhož prohlášení se uloží i potvrdí jednou', async () => {
  const a = await posli(), b = await posli();
  assert.equal(b.status, 200); assert.equal(a.telo.kdy, b.telo.kdy);
  assert.equal(radky.size, 1); assert.equal(zakaznikovi().length, 1); assert.equal(oaze().length, 1);
});
test('výpadek potvrzení: prohlášení platí, Oáza ví, že má potvrdit ručně, další pokus potvrzení doplní', async () => {
  vypadek.zakaznik = true;
  const v = await posli(); assert.equal(v.status, 200); assert.equal(v.telo.potvrzeni, false);
  assert.match(oaze()[0].html, /poslat ručně/);
  vypadek.zakaznik = false;
  assert.equal((await posli()).telo.potvrzeni, true); assert.equal(zakaznikovi().length, 1); assert.equal(oaze().length, 1);
});
test('výpadek databáze: prohlášení převezme e-mail Oáze a zákazník dostane potvrzení', async () => {
  vypadek.db = true;
  const v = await posli(); assert.equal(v.status, 200); assert.equal(v.telo.potvrzeni, true);
  assert.match(oaze()[0].html, /jen v tomto e-mailu/); assert.match(oaze()[0].html, /Objednávka #TEST/);
});
test('výpadek databáze i pošty: chyba s náhradní cestou, žádné potvrzení', async () => {
  vypadek.db = vypadek.oaza = true;
  const v = await posli(); assert.equal(v.status, 502); assert.match(v.telo.error, /oaza\.adamanthea@gmail\.com/); assert.equal(maily.length, 0);
});
test('zahlcení: limit nabídne e-mail; automat se uloží, potvrzení čeká na člověka', async () => {
  vypadek.limit = true; assert.equal((await posli()).status, 429); assert.equal(radky.size, 0);
  vypadek.limit = false; const v = await posli({ kontrola: 'http://spam.test' });
  assert.equal(v.telo.potvrzeni, false); assert.equal(radky.size, 1); assert.equal(zakaznikovi().length, 0); assert.match(oaze()[0].predmet, /automat/);
});
test('HTML ze vstupu se v e-mailech zobrazí jako text', async () => {
  await posli({ jmeno: '<img src=x onerror=1>', smlouva: '<a href="https://zlo.test">klik</a>' });
  for (const m of maily) assert.ok(!/<img|zlo\.test">/.test(m.html));
});
test('poučení v e-mailu s objednávkou odpovídá obsahu', () => {
  const z = pouceniDoMailu({ zbozi: true, digital: false, poukaz: false }), p = pouceniDoMailu({ zbozi: false, digital: false, poukaz: true });
  assert.match(z, /od jeho převzetí/); assert.match(z, /přímé náklady/); assert.match(z, /Vzorový formulář/); assert.match(z, /odstoupeni-od-smlouvy/);
  assert.match(p, /poukazu do 14 dnů od uzavření/); assert.ok(!/převzetí/.test(p));
});
