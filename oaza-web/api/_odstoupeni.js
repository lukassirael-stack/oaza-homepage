// api/_odstoupeni.js — odstoupení od smlouvy z webu (§ 1830a občanského zákoníku, účinné od 1. 1. 2027)
// Podtržítko = pomocný modul, Vercel z něj funkci nedělá. Volá se přes /api/objednavka?akce=odstoupeni.
// Formulář: /odstoupeni-od-smlouvy. Co se stane po odeslání:
//   1. prohlášení a čas odeslání se uloží do Supabase (odstoupeni_smlouvy)
//   2. Oáze přijde e-mail s úkolem
//   3. zákazník dostane potvrzení s celým prohlášením, datem a časem (§ 1830a odst. 5)
// Objednávky, platby ani přístupy se tím nemění — vyřizuje je vždy člověk.
// Klíčem je id z prohlížeče: opakované odeslání téhož prohlášení se uloží jednou a jen doplní chybějící e-mail.

import crypto from 'node:crypto';

const WEB = 'https://oaza-adamanthea.cz';
const OAZA_EMAIL = 'oaza.adamanthea@gmail.com';
const OAZA_TEL = '+420 737 869 752';
const PRODAVAJICI = 'Lukáš Hudeček — Oáza Adamanthea, IČO 76564410, Halenkovice 400, 763 63 Halenkovice';
const ZNOVU = `Odeslání se přerušilo. Zkuste to prosím znovu, nebo pošlete stejné prohlášení e-mailem na ${OAZA_EMAIL}.`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cisti = v => String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ').trim();
const radek = v => cisti(v).replace(/\s+/g, ' ');
const kdyCesky = iso => new Date(iso).toLocaleString('cs-CZ', { timeZone: 'Europe/Prague', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const denCesky = ms => new Date(ms).toLocaleDateString('cs-CZ', { timeZone: 'Europe/Prague', day: 'numeric', month: 'numeric', year: 'numeric' });

export const MAX = { jmeno: 120, smlouva: 500, email: 160, duvod: 1000 };

// Vstup z formuláře → čistá data, nebo { chyba, pole }. Delší text vracíme k úpravě, aby potvrzení obsahovalo prohlášení celé.
export function vstup(b) {
  const d = { jmeno: radek(b.jmeno), smlouva: cisti(b.smlouva), email: radek(b.email).toLowerCase(), duvod: cisti(b.duvod) };
  if (!d.jmeno) return { chyba: 'Vyplňte prosím jméno a příjmení.', pole: 'jmeno' };
  if (!d.smlouva) return { chyba: 'Napište prosím číslo objednávky, variabilní symbol, nebo co a kdy jste u nás koupili.', pole: 'smlouva' };
  if (!/^[^@\s,;<>"]+@[^@\s,;<>"]+\.[^@\s,;<>"]{2,}$/.test(d.email)) return { chyba: 'Zadejte prosím e-mail ve tvaru jmeno@domena.cz.', pole: 'email' };
  for (const k of Object.keys(MAX)) if (d[k].length > MAX[k]) return { chyba: `Zkraťte prosím text na ${MAX[k]} znaků.`, pole: k };
  return { d };
}

export function prohlaseni(d) {
  return [
    `Adresát: ${PRODAVAJICI}, ${OAZA_EMAIL}`,
    'Oznamuji, že tímto odstupuji od smlouvy.',
    `Smlouva / objednávka: ${d.smlouva}`,
    `Jméno a příjmení: ${d.jmeno}`,
    `E-mail pro potvrzení: ${d.email}`,
    ...(d.duvod ? [`Důvod (nepovinný údaj): ${d.duvod}`] : []),
  ].join('\n');
}

const obal = (nadpis, telo) => `<!doctype html><html lang="cs"><body style="margin:0;background:#f5f1e9">
  <div style="font-family:Georgia,'Times New Roman',serif;color:#3b332b;background:#f5f1e9;padding:26px 14px;font-size:16px;line-height:1.6">
    <div style="max-width:560px;margin:0 auto;background:#fffdf8;border:1px solid #e2d8c6;border-radius:12px;padding:26px">
      <div style="text-align:center;color:#8a6a24;letter-spacing:.3em;font-size:12px;text-transform:uppercase">Oáza Adamanthea</div>
      <h1 style="text-align:center;font-weight:500;font-size:24px;margin:8px 0 18px;color:#1c2a3a">${nadpis}</h1>
      ${telo}
      <p style="color:#6b6257;font-size:13px;text-align:center;margin-top:24px">${esc(PRODAVAJICI)}<br>${OAZA_EMAIL} · ${OAZA_TEL}</p>
    </div>
  </div></body></html>`;
const ramecek = (text, kdy) => `
  <div style="border:1px solid #d8c9a5;background:#fbf6ea;border-radius:10px;padding:16px 18px;margin:16px 0">${esc(text).replace(/\n/g, '<br>')}</div>
  <p><b>Datum a čas odeslání:</b> ${kdy} (pražský čas)</p>`;

export function mailZakaznik(text, iso) {
  const kdy = kdyCesky(iso);
  return {
    predmet: 'Potvrzení: přijali jsme vaše odstoupení od smlouvy · Oáza Adamanthea',
    html: obal('Odstoupení od smlouvy jsme přijali', `
      <p>Dobrý den,</p>
      <p>potvrzujeme, že jsme přijali vaše prohlášení o odstoupení od smlouvy v tomto znění:</p>
      ${ramecek(text, kdy)}
      <p><b>Jak to bude dál:</b> prohlášení osobně projdeme a k vyřízení se vám ozveme na tento e-mail. Máte-li od nás zboží, pošlete ho nebo předejte do 14 dnů od odstoupení na adresu Halenkovice 400, 763 63 Halenkovice.</p>
      <p>Celé poučení najdete v <a href="${WEB}/obchodni-podminky#odstoupeni" style="color:#8a6a24">obchodních podmínkách, čl. 6</a>. Cokoli chcete doplnit, stačí odpovědět na tento e-mail.</p>`),
    text: `Dobrý den,\n\npotvrzujeme, že jsme přijali vaše prohlášení o odstoupení od smlouvy v tomto znění:\n\n${text}\n\nDatum a čas odeslání: ${kdy} (pražský čas)\n\nProhlášení osobně projdeme a k vyřízení se vám ozveme na tento e-mail. Máte-li od nás zboží, pošlete ho nebo předejte do 14 dnů od odstoupení na adresu Halenkovice 400, 763 63 Halenkovice.\n\nCelé poučení: ${WEB}/obchodni-podminky#odstoupeni\n\n${PRODAVAJICI}\n${OAZA_EMAIL} · ${OAZA_TEL}`,
  };
}

export function mailOaza(d, text, iso, { ulozeno, potvrzeno, podezrele }) {
  const doKdy = denCesky(new Date(iso).getTime() + 14 * 86400000);
  const ukoly = [
    ...(potvrzeno ? [] : ['<b>Potvrzení zákazníkovi je potřeba poslat ručně.</b> Přepošli mu prohlášení i s datem a časem níže.']),
    ...(ulozeno ? [] : ['<b>Prohlášení je jen v tomto e-mailu</b> (databáze byla mimo provoz). Tenhle e-mail si uschovej.']),
    ...(podezrele ? ['Formulář vypadá na automat. Ověř, jestli objednávku znáš.'] : []),
    'Najdi objednávku a ověř 14denní lhůtu (zboží od převzetí, ostatní od nákupu).',
    `Platí-li odstoupení, vrať peníze stejnou cestou, jakou přišly, <b>nejpozději do ${doKdy}</b>. U zboží můžeš počkat, až dorazí zpět nebo zákazník doloží odeslání.`,
    'Objednávka, platba i přístupy zůstávají beze změny, dokud je neupravíš.',
  ];
  return {
    predmet: `👉 ${podezrele ? '[automat?] ' : ''}ODSTOUPENÍ OD SMLOUVY · ${d.jmeno} · ${radek(d.smlouva).slice(0, 80)}`,
    html: obal('Zákazník odstupuje od smlouvy', `
      <div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;padding:14px 16px;border-radius:10px;border:1px solid #d9a441;background:#fff6e0"><b>Co máš udělat:</b>
        <ol style="margin:8px 0 0;padding-left:20px">${ukoly.map(u => `<li style="margin:0 0 6px">${u}</li>`).join('')}</ol></div>
      ${ramecek(text, kdyCesky(iso))}
      <p style="color:#6b6257;font-size:13px">Odpovědí na tento e-mail píšeš rovnou zákazníkovi.</p>`),
  };
}

// Poučení do potvrzovacího e-mailu objednávky (textová podoba podle § 1824a). Volá ho api/objednavka.js.
export function pouceniDoMailu({ zbozi, digital, poukaz, souhlas }) {
  const lhuty = [
    ...(zbozi ? ['u zboží do 14 dnů od jeho převzetí (u více kusů od převzetí posledního)'] : []),
    ...(digital ? ['u digitálního obsahu do 14 dnů od uzavření smlouvy' + (souhlas ? ', nejdéle do jeho zpřístupnění, o které jsi v objednávce výslovně požádal/a před koncem lhůty' : '')] : []),
    ...(poukaz ? ['u dárkového poukazu do 14 dnů od uzavření smlouvy'] : []),
  ].join(', ');
  return `
    <div style="border-top:1px solid #E2D6BC;margin-top:18px;padding-top:14px;color:#5f5747;font-size:13px;line-height:1.55">
      <p style="margin:0 0 8px"><b>Poučení o odstoupení od smlouvy.</b> Jako spotřebitel můžeš od smlouvy odstoupit bez udání důvodu ${lhuty}. Stačí jakékoli jednoznačné prohlášení odeslané v této lhůtě: online přes <a href="${WEB}/odstoupeni-od-smlouvy" style="color:#8a6a24">${WEB.slice(8)}/odstoupeni-od-smlouvy</a> (přijetí ti hned potvrdíme e-mailem i s obsahem, datem a časem), e-mailem na ${OAZA_EMAIL}, nebo dopisem.</p>
      <p style="margin:0 0 8px">Všechny přijaté peníze včetně nejlevnějšího nabízeného dodání vrátíme do 14 dnů od odstoupení, a to stejnou cestou, jakou přišly.${zbozi ? ' U zboží je můžeme vrátit až po jeho obdržení nebo po doložení, že je odeslané zpět. Zboží pošli nebo předej do 14 dnů od odstoupení na adresu Halenkovice 400, 763 63 Halenkovice; přímé náklady na vrácení neseš ty. Odpovídáš pouze za snížení hodnoty, které vzniklo zacházením nad rámec seznámení se s povahou, vlastnostmi a funkčností zboží.' : ''}</p>
      <p style="margin:0"><b>Vzorový formulář</b> (jeho použití je dobrovolné): „Adresát: ${esc(PRODAVAJICI)}, ${OAZA_EMAIL}. Oznamuji, že tímto odstupuji od smlouvy o koupi tohoto zboží / o poskytnutí těchto služeb: … Datum objednání / datum obdržení: … Jméno a příjmení: … Adresa: … Datum: … Podpis (jen na listině): …“</p>
    </div>`;
}

export async function odstoupeni(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Použij POST.' });
  let b = req.body || {};
  if (typeof b === 'string') { try { b = JSON.parse(b || '{}'); } catch { b = {}; } }

  const v = vstup(b);
  if (v.chyba) return res.status(400).json({ error: v.chyba, pole: v.pole });
  const id = UUID.test(String(b.id || '')) ? String(b.id).toLowerCase() : crypto.randomUUID();
  const podezrele = !!b.kontrola; // skryté pole vyplní jen automat — uložíme a Oáze předáme, potvrzení posílá člověk

  const URL = process.env.SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_KEY, BREVO = process.env.BREVO_API_KEY;
  const h = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  const db = async (cesta, opts = {}) => {
    const r = await fetch(`${URL}/rest/v1/${cesta}`, { ...opts, headers: { ...h, ...(opts.headers || {}) }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(`Supabase ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
    const t = await r.text();
    return t ? JSON.parse(t) : null;
  };
  const posli = async (komu, m, odpoved) => {
    if (!BREVO) return false;
    try {
      const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST', signal: AbortSignal.timeout(8000),
        headers: { 'api-key': BREVO, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          sender: { name: 'Oáza Adamanthea', email: 'info@oaza-adamanthea.cz' }, to: [{ email: komu }], replyTo: { email: odpoved },
          subject: m.predmet, htmlContent: m.html, ...(m.text ? { textContent: m.text } : {}),
        }),
      });
      if (!r.ok) console.error('odstoupeni: Brevo', r.status, (await r.text().catch(() => '')).slice(0, 200));
      return r.ok;
    } catch (e) { console.error('odstoupeni: Brevo', e && e.message); return false; }
  };

  // Opakované odeslání téhož prohlášení (dvojklik, výpadek spojení) naváže na uložený záznam.
  let zaznam = null, ulozeno = false;
  if (URL && KEY) {
    try { zaznam = (await db(`odstoupeni_smlouvy?id=eq.${id}&select=*`) || [])[0] || null; ulozeno = !!zaznam; }
    catch (e) { console.error('odstoupeni: čtení', e && e.message); }
  }

  if (!zaznam && URL && KEY) {
    // Ochrana proti zahlcení: stejné počitadlo jako ostatní formuláře. Při výpadku počitadla prohlášení projde.
    try {
      const adresa = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || String(req.headers['x-real-ip'] || '');
      const ip = adresa ? crypto.createHash('sha256').update('odstoupeni:' + KEY.slice(-16) + adresa).digest('hex').slice(0, 24) : null;
      if (await db('rpc/overeni_limit', { method: 'POST', body: JSON.stringify({ p_druh: 'odstoupeni', p_ip: ip, p_max_ip: 10, p_max_celkem: 200, p_okno: '1 hour' }) }) === true)
        return res.status(429).json({ error: `Z vašeho připojení už přišlo více prohlášení. Pošlete prosím další e-mailem na ${OAZA_EMAIL}, platí stejně.` });
      await db('overeni_pokusy', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ druh: 'odstoupeni', ip }) });
    } catch (e) { console.error('odstoupeni: limit', e && e.message); }
  }

  if (!zaznam) {
    const novy = { id, prijato: new Date().toISOString(), ...v.d, duvod: v.d.duvod || null, prohlaseni: prohlaseni(v.d), podezrele };
    zaznam = novy;
    if (URL && KEY) {
      try { await db('odstoupeni_smlouvy', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(novy) }); ulozeno = true; }
      catch (e) { console.error('odstoupeni: uložení', e && e.message); }
    }
  }

  let potvrzeno = !!zaznam.zakaznik_potvrzeno;
  let oaza = !!zaznam.oaza_upozorneno;

  // Potvrzení odchází, až když je prohlášení bezpečně u nás: v databázi, nebo v poště Oázy.
  if (!ulozeno) {
    oaza = await posli(OAZA_EMAIL, mailOaza(zaznam, zaznam.prohlaseni, zaznam.prijato, { ulozeno, potvrzeno: false, podezrele: zaznam.podezrele }), zaznam.email);
    if (!oaza) return res.status(502).json({ error: ZNOVU });
  }
  if (!potvrzeno && !zaznam.podezrele) potvrzeno = await posli(zaznam.email, mailZakaznik(zaznam.prohlaseni, zaznam.prijato), OAZA_EMAIL);
  if (!oaza) oaza = await posli(OAZA_EMAIL, mailOaza(zaznam, zaznam.prohlaseni, zaznam.prijato, { ulozeno, potvrzeno, podezrele: zaznam.podezrele }), zaznam.email);

  if (ulozeno) {
    const ted = new Date().toISOString(), zmena = {};
    if (potvrzeno && !zaznam.zakaznik_potvrzeno) zmena.zakaznik_potvrzeno = ted;
    if (oaza && !zaznam.oaza_upozorneno) zmena.oaza_upozorneno = ted;
    if (Object.keys(zmena).length) {
      try { await db(`odstoupeni_smlouvy?id=eq.${id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(zmena) }); }
      catch (e) { console.error('odstoupeni: stav', e && e.message); }
    }
  }
  console.log('odstoupeni:', id, ulozeno ? 'ulozeno' : 'jen-mail', potvrzeno ? 'potvrzeno' : 'bez-potvrzeni', oaza ? 'oaza-vi' : 'oaza-nevi');
  return res.status(200).json({ ok: true, potvrzeni: potvrzeno, kdy: kdyCesky(zaznam.prijato) });
}
