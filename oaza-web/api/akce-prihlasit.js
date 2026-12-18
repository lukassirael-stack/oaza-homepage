// akce-prihlasit.js — přihlášení na akci + potvrzovací e-mail (+ QR u online platby a u dobrovolného příspěvku)
// POST /api/akce-prihlasit  { slug, jmeno, email, telefon?, pocet_osob?, mena?, poznamka?, souhlas }

const QRCode = require('qrcode');
const {
  supaRest, supaUpload, spayd, brevoSend, asciiClean,
  BANKY, ADMIN_EMAIL, cors,
} = require('./_lib');

// Pokyny před akcí: kdo se přihlásí do POKYNY_DNY_PREDEM dnů před akcí, dostane je rovnou v potvrzení
// (ranní rozesílka v adminu je posílá ve stejném okně; přihláška se označí, aby nepřišly podruhé).
const POKYNY_DNY_PREDEM = 2;
function dnesPraha() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Prague' }); }
function ymdPlus(ymd, n) { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function pokynyVPotvrzeni(akce) {
  if (!String(akce.pokyny || '').trim() || !akce.datum_od) return false;
  const dnes = dnesPraha(), od = String(akce.datum_od).slice(0, 10);
  return od >= dnes && od <= ymdPlus(dnes, POKYNY_DNY_PREDEM);
}
// Text pokynů z adminu → HTML: odstavce, odrážky („- "), **tučně**, odkazy
function pokynyText2Html(txt) {
  const e = s => String(s == null ? '' : s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const inline = s => e(s)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#9a7628">$1</a>');
  const P = 'margin:0 0 10px;font-family:Arial,sans-serif;font-size:15px;color:#4a3b33;line-height:1.7';
  let html = '', ul = [], para = [];
  const flushUl = () => { if (ul.length) { html += `<ul style="margin:0 0 12px;padding-left:22px;${P}">${ul.map(l => `<li style="margin:3px 0">${l}</li>`).join('')}</ul>`; ul = []; } };
  const flushP = () => { if (para.length) { html += `<p style="${P}">${para.join('<br>')}</p>`; para = []; } };
  for (const raw of String(txt || '').replace(/\r/g, '').split('\n')) {
    const l = raw.trim();
    if (!l) { flushUl(); flushP(); continue; }
    const m = l.match(/^[-•*]\s+(.*)$/);
    if (m) { flushP(); ul.push(inline(m[1])); } else { flushUl(); para.push(inline(l)); }
  }
  flushUl(); flushP();
  return html;
}

function esc(s) {
  return String(s || '').replace(/[&<>"]/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
  ));
}

module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  // odhlášení z akce odkazem z e-mailu (stránka /odhlaseni) — viz _odhlaseni.js
  if (req.query && req.query.odhlaseni != null) return require('./_odhlaseni')(req, res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Jen POST' });

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    let { slug, jmeno, email, telefon, pocet_osob, mena, poznamka, souhlas, prespani } = body;

    // --- validace ---
    if (!slug) return res.status(400).json({ error: 'Chybí akce.' });
    jmeno = (jmeno || '').trim();
    email = (email || '').trim().toLowerCase();
    if (jmeno.length < 2) return res.status(400).json({ error: 'Vyplňte prosím jméno.' });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Neplatný e-mail.' });
    if (!souhlas) return res.status(400).json({ error: 'Je potřeba souhlas se zpracováním údajů.' });
    pocet_osob = Math.max(1, parseInt(pocet_osob, 10) || 1);

    // --- načti akci ---
    const rows = await supaRest(`akce?slug=eq.${encodeURIComponent(slug)}&aktivni=eq.true&select=*`);
    if (!rows || !rows.length) return res.status(404).json({ error: 'Akce nenalezena.' });
    const akce = rows[0];

    if (akce.stav === 'zrusena') return res.status(409).json({ error: 'Tato akce byla zrušena.' });
    if (akce.stav === 'obsazena') return res.status(409).json({ error: 'Tato akce je obsazená.' });
    // akce s pořadatelem jinde: přihlášky vede on (e-mail / telefon na stránce akce)
    if (!String(akce.prihlaska_url || '').trim() && String(akce.poradatel_email || akce.poradatel_telefon || '').trim())
      return res.status(409).json({ error: 'Na tuto akci se přihlásíte přímo u pořadatele — kontakt najdete na stránce akce.' });
    if (akce.dalkove_udaje && String(poznamka || '').trim().length < 10) return res.status(400).json({ error: 'Vyplňte prosím jméno, datum narození a místo, kde budete během meditace.' });

    // --- kapacita ---
    if (akce.kapacita) {
      const pr = await supaRest(`prihlasky_akce?akce_id=eq.${akce.id}&stav_platby=neq.zruseno&select=pocet_osob`);
      const obsazeno = (pr || []).reduce((s, r) => s + (r.pocet_osob || 1), 0);
      if (obsazeno + pocet_osob > akce.kapacita) {
        const volno = Math.max(0, akce.kapacita - obsazeno);
        return res.status(409).json({ error: volno > 0
          ? `Zbývá už jen ${volno} volných míst.`
          : 'Akce je bohužel obsazená.' });
      }
    }

    // --- platba ---
    const platba = akce.platba_typ; // 'online' | 'na_miste' | 'dobrovolny' | 'zdarma'
    let castka = null;
    let prespani_castka = null;
    // Příplatek za přespání se počítá za osobu. Pro cenu za celou přihlášku
    // (jeden nocleh bez ohledu na počet lidí) přepni na false.
    const PRESPANI_ZA_OSOBU = true;

    if (platba !== 'zdarma') {
      // výběr měny: pokud je zadaná a cena v ní existuje, jinak default CZK
      if (mena === 'eur' && akce.cena_eur != null) mena = 'eur';
      else if (akce.cena_czk != null) mena = 'czk';
      else if (akce.cena_eur != null) mena = 'eur';
      else mena = 'czk';
      // dobrovolný příspěvek: výši volí účastník na místě, vstup se neúčtuje
      const jednotka = platba === 'dobrovolny' ? null : (mena === 'eur' ? akce.cena_eur : akce.cena_czk);
      castka = jednotka != null ? Number(jednotka) * pocet_osob : null;

      // příplatek za přespání v meditační místnosti — částku určuje vždy server,
      // z prohlížeče bereme jen ano/ne
      if (prespani && akce.prespani_nabidnout) {
        const jednotkaP = mena === 'eur' ? akce.prespani_cena_eur : akce.prespani_cena_czk;
        if (jednotkaP != null) {
          prespani_castka = Number(jednotkaP) * (PRESPANI_ZA_OSOBU ? pocet_osob : 1);
          castka = Number(castka || 0) + prespani_castka;
        }
      }
    } else {
      mena = null;
    }
    // přespání platí jen tehdy, když se ho podařilo i nacenit
    prespani = prespani_castka != null;

    // počáteční stav platby
    const stav_platby = platba === 'zdarma' ? 'zdarma'
      : (platba === 'na_miste' || platba === 'dobrovolny') ? 'na_miste'
      : 'ceka_na_platbu';

    // --- zápis přihlášky (VS přidělí sekvence automaticky) ---
    const inserted = await supaRest('prihlasky_akce', {
      method: 'POST',
      prefer: 'return=representation',
      body: [{
        akce_id: akce.id,
        akce_slug: akce.slug,
        akce_nazev: akce.nazev,
        jmeno, email,
        telefon: telefon || null,
        pocet_osob,
        mena,
        castka,
        platba_typ: platba,
        stav_platby,
        prespani,
        prespani_castka,
        poznamka: poznamka || null,
      }],
    });
    const prihlaska = inserted[0];
    const vs = prihlaska.vs;

    // --- QR kód (jen u online platby) ---
    let qrUrl = null;
    let bankaInfo = null;
    if (platba === 'online' && castka != null) {
      const spaydStr = spayd({ mena, amount: castka, vs, msg: `Akce ${akce.nazev}` });
      const pngBuffer = await QRCode.toBuffer(spaydStr, { type: 'png', width: 520, margin: 2 });
      qrUrl = await supaUpload(`qr/akce-vs-${vs}.png`, pngBuffer, 'image/png');
      bankaInfo = BANKY[mena];
    } else if (platba === 'dobrovolny' && akce.prispevek_qr) {
      // dobrovolný příspěvek se zapnutým QR v adminu: kód bez částky, výši doplní plátce ve své bance
      // (potíž s obrázkem nesmí zastavit přihlášku — e-mail pak odejde s údaji k účtu)
      try {
        const spaydStr = spayd({ mena: 'czk', vs, msg: `Prispevek ${akce.nazev}` });
        const pngBuffer = await QRCode.toBuffer(spaydStr, { type: 'png', width: 520, margin: 2 });
        qrUrl = await supaUpload(`qr/akce-vs-${vs}.png`, pngBuffer, 'image/png');
      } catch (e) { console.error('prispevek_qr', e && e.message); }
    }

    // --- potvrzovací e-mail zákazníkovi ---
    const sPokyny = pokynyVPotvrzeni(akce);
    const html = buildEmail({ akce, prihlaska, castka, mena, platba, vs, qrUrl, bankaInfo, prespani_castka, sPokyny });
    await brevoSend({
      to: email,
      toName: jmeno,
      subject: sPokyny ? `Přihláška na akci: ${akce.nazev} · pokyny k akci` : `Přihláška na akci: ${akce.nazev}`,
      html,
      bcc: ADMIN_EMAIL,
    });
    if (sPokyny) {
      await supaRest(`prihlasky_akce?id=eq.${prihlaska.id}`, {
        method: 'PATCH', prefer: 'return=minimal', body: { pripominka_odeslana: new Date().toISOString() },
      }).catch(e => console.error('pripominka_odeslana', e && e.message));
    }

    return res.status(200).json({
      ok: true,
      vs,
      platba_typ: platba,
      castka,
      mena,
      prespani,
      prespani_castka,
      qrUrl,
      online: /^\s*online/i.test(String(akce.misto || '')),
    });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
};

// ------------------------------------------------------------------
// QR kód pro dobrovolný příspěvek (bez částky) — řádek do potvrzovacího e-mailu
function prispevekQr(qrUrl, popisek) {
  return `<tr><td align="center" style="padding:20px 0 4px;">
        <div style="font-family:Arial,sans-serif;font-size:13px;color:#8a7d72;margin-bottom:10px;">${popisek}</div>
        <img src="${qrUrl}" width="220" height="220" alt="QR kód pro dobrovolný příspěvek" style="border:1px solid #eadcc4;border-radius:12px;">
      </td></tr>`;
}

function buildEmail({ akce, prihlaska, castka, mena, platba, vs, qrUrl, bankaInfo, prespani_castka, sPokyny }) {
  const G = '#9a7628', GOLD = '#c9a14a', TXT = '#4a3b33', CREAM = '#fdfaf5';
  const symbol = mena === 'eur' ? '€' : 'Kč';
  const cistka = v => `${Number(v).toLocaleString('cs-CZ')} ${symbol}`;
  const castkaStr = castka != null ? cistka(castka) : '';

  // rozpis, když se k ceně akce přidal nocleh — ať je jasné, z čeho částka vznikla
  const rozpis = (prespani_castka != null && castka != null)
    ? `<div style="font-size:13.5px;color:#8a7d72;padding-top:4px;line-height:1.6">
         vstup ${cistka(Number(castka) - Number(prespani_castka))} + přespání ${cistka(prespani_castka)}
       </div>`
    : '';

  let platebniSekce = '';
  if (platba === 'online' && !bankaInfo) {
    // online akce bez vyplněné ceny — platební údaje nejsou k dispozici, e-mail nesmí spadnout
    platebniSekce = `
      <tr><td style="padding:24px 0 8px;font-family:Georgia,serif;font-size:18px;color:${G};">Platba</td></tr>
      <tr><td style="font-family:Arial,sans-serif;font-size:15px;color:${TXT};line-height:1.7;">
        Platební údaje vám zašleme v samostatném e-mailu.
      </td></tr>`;
  } else if (platba === 'online') {
    platebniSekce = `
      <tr><td style="padding:24px 0 8px;font-family:Georgia,serif;font-size:18px;color:${G};">Platební údaje</td></tr>
      <tr><td style="font-family:Arial,sans-serif;font-size:15px;color:${TXT};line-height:1.7;">
        Částka: <b>${castkaStr}</b>${rozpis}
        Číslo účtu: <b>${bankaInfo.cislo}</b> (${bankaInfo.banka})<br>
        IBAN: <b>${bankaInfo.iban}</b><br>
        Variabilní symbol: <b>${vs}</b><br>
        Zpráva pro příjemce: <b>${esc(akce.nazev)}</b>
      </td></tr>
      ${qrUrl ? `<tr><td align="center" style="padding:20px 0;">
        <div style="font-family:Arial,sans-serif;font-size:13px;color:#8a7d72;margin-bottom:10px;">Naskenujte v mobilní bankovní aplikaci:</div>
        <img src="${qrUrl}" width="220" height="220" alt="QR platba" style="border:1px solid #eadcc4;border-radius:12px;">
      </td></tr>` : ''}
      <tr><td style="font-family:Arial,sans-serif;font-size:13px;color:#8a7d72;padding-top:6px;">
        Místo na akci vám rezervujeme po připsání platby. Pokud QR nejde naskenovat, zadejte údaje ručně.
      </td></tr>`;
  } else if (platba === 'dobrovolny' && /^\s*online/i.test(String(akce.misto || ''))) {
    // online akce za dobrovolný příspěvek: příspěvek jde převodem
    const ud = BANKY[mena] || BANKY.czk;
    platebniSekce = `
      <tr><td style="padding:24px 0 8px;font-family:Georgia,serif;font-size:18px;color:${G};">Dobrovolný příspěvek</td></tr>
      <tr><td style="font-family:Arial,sans-serif;font-size:15px;color:${TXT};line-height:1.7;">
        Setkání je za <b>dobrovolný příspěvek</b> a jeho výši necháváme na vás. Poslat ho můžete na účet:<br>
        Číslo účtu: <b>${ud.cislo}</b> (${ud.banka})<br>
        IBAN: <b>${ud.iban}</b><br>
        Zpráva pro příjemce: <b>${esc(akce.nazev)}</b>
      </td></tr>
      ${qrUrl ? prispevekQr(qrUrl, 'Nebo naskenujte QR kód v mobilní bankovní aplikaci a částku doplňte podle sebe:') : ''}`;
  } else if (platba === 'dobrovolny') {
    platebniSekce = `
      <tr><td style="padding:24px 0 8px;font-family:Georgia,serif;font-size:18px;color:${G};">Dobrovolný příspěvek</td></tr>
      <tr><td style="font-family:Arial,sans-serif;font-size:15px;color:${TXT};line-height:1.7;">
        Vstup je za <b>dobrovolný příspěvek</b>. Jeho výši necháváme na vás ${qrUrl ? '— předáte ho na místě, nebo ho pošlete převodem přes QR kód.' : 'a předáte ho na místě.'}
        ${castka != null ? `<br>Přespání <b>${castkaStr}</b> se hradí na místě při příchodu.` : ''}
      </td></tr>
      ${qrUrl ? prispevekQr(qrUrl, 'Naskenujte QR kód v mobilní bankovní aplikaci a částku doplňte podle sebe:') : ''}`;
  } else if (platba === 'na_miste') {
    platebniSekce = `
      <tr><td style="padding:24px 0 8px;font-family:Georgia,serif;font-size:18px;color:${G};">Platba</td></tr>
      <tr><td style="font-family:Arial,sans-serif;font-size:15px;color:${TXT};line-height:1.7;">
        ${castka != null ? `Částka <b>${castkaStr}</b> se hradí <b>na místě</b> při příchodu.${rozpis}` : 'Platba probíhá na místě.'}
      </td></tr>`;
  } else {
    platebniSekce = `
      <tr><td style="padding:24px 0 8px;font-family:Georgia,serif;font-size:18px;color:${G};">Účast zdarma</td></tr>
      <tr><td style="font-family:Arial,sans-serif;font-size:15px;color:${TXT};line-height:1.7;">
        Tato akce je zdarma. Těšíme se na vás.
      </td></tr>`;
  }

  return `<!doctype html><html lang="cs"><body style="margin:0;padding:0;background:${CREAM};">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:${CREAM};padding:32px 0;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border:1px solid #eadcc4;border-radius:16px;overflow:hidden;">
        <tr><td style="height:6px;background:linear-gradient(90deg,${GOLD},${G});"></td></tr>
        <tr><td style="padding:32px 36px;">
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr><td style="font-family:Georgia,serif;font-size:13px;letter-spacing:2px;text-transform:uppercase;color:${GOLD};">Oáza Adamanthea</td></tr>
            <tr><td style="font-family:Georgia,serif;font-size:26px;color:${TXT};padding:6px 0 2px;">${esc(akce.nazev)}</td></tr>
            <tr><td style="font-family:Arial,sans-serif;font-size:15px;color:${TXT};line-height:1.7;padding-top:14px;">
              Milý/á <b>${esc(prihlaska.jmeno)}</b>,<br>
              děkujeme za přihlášku. Tady je shrnutí:
            </td></tr>
            <tr><td style="padding:16px 0 0;font-family:Arial,sans-serif;font-size:15px;color:${TXT};line-height:1.8;">
              ${akce.datum_text ? `📅 <b>${esc(akce.datum_text)}</b><br>` : ''}
              ${/^\s*online/i.test(String(akce.misto || '')) ? `🌐 Online — odkaz na připojení ${sPokyny ? 'najdete níže v pokynech' : 'vám pošleme e-mailem v pokynech před akcí'}<br>` : (akce.misto ? `📍 ${esc(akce.misto)}<br>` : '')}
              👤 Počet osob: <b>${prihlaska.pocet_osob}</b>
              ${prihlaska.prespani ? `<br>🌙 Přespání po akci v meditační místnosti s krystaly` : ''}
              ${String(prihlaska.poznamka || '').trim() ? `<br>💬 Poznámka: <b>${esc(String(prihlaska.poznamka).trim()).replace(/\r?\n/g, '<br>')}</b>` : ''}
            </td></tr>
            ${sPokyny ? `<tr><td style="padding:24px 0 8px;font-family:Georgia,serif;font-size:18px;color:${G};">Pokyny před akcí</td></tr>
            <tr><td>${pokynyText2Html(akce.pokyny)}</td></tr>` : ''}
            ${platebniSekce}
            ${!sPokyny ? `<tr><td style="padding:24px 0 8px;font-family:Georgia,serif;font-size:18px;color:${G};">Co bude dál</td></tr>
            <tr><td style="font-family:Arial,sans-serif;font-size:15px;color:${TXT};line-height:1.7;">
              Den až dva před akcí vám pošleme e-mail s pokyny. Jeho předmět začíná slovem <b>Pokyny</b>. Pro jistotu nahlédněte i do složky Hromadné nebo Spam.
            </td></tr>` : ''}
            <tr><td style="padding:22px 0 24px;font-family:Arial,sans-serif;font-size:14px;color:${TXT};line-height:1.7;">
              Změní se vám plány? <a href="https://oaza-adamanthea.cz/odhlaseni?p=${prihlaska.id}" style="color:${G};">Odhlaste se jedním kliknutím</a> a místo uvolníte dalším zájemcům.
            </td></tr>
            <tr><td style="padding-top:28px;border-top:1px solid #f0e6d5;font-family:Arial,sans-serif;font-size:13px;color:#8a7d72;line-height:1.7;">
              V případě dotazů odpovězte na tento e-mail nebo volejte +420 737 869 752.<br>
              S láskou, tým Oázy Adamanthea 🌿
            </td></tr>
          </table>
        </td></tr>
      </table>
      <div style="font-family:Arial,sans-serif;font-size:11px;color:#b3a896;padding-top:16px;">Oáza Adamanthea · Halenkovice 400, 763 63 · IČO 76564410</div>
    </td></tr>
  </table></body></html>`;
}
