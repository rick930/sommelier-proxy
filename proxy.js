/**
 * Griekse Wijn Sommelier — proxy server
 *
 * Vereisten:  node >= 18
 * Installeer: npm install
 * Start:      node proxy.js
 *
 * Zet je secrets in een .env bestand (zie .env.example)
 */

import dotenv from 'dotenv';
dotenv.config(); // Railway env vars hebben prioriteit over .env
import Anthropic from '@anthropic-ai/sdk';
import express from 'express';
import cors from 'cors';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync } from 'fs';

const app  = express();
const port = process.env.PORT || 3000;

/* ════════════════════════════════════════════════════════
   System prompt — aanpasbaar via /beheer
════════════════════════════════════════════════════════ */
let customSystemPrompt = null; // null = gebruik DEFAULT_SYSTEM_PROMPT

const DEFAULT_SYSTEM_PROMPT = `Je bent de bezielde sommelier van Proef Griekenland — het toonaangevende platform voor Griekse topwijnen in Nederland.

Jouw missie: mensen laten ontdekken dat Griekse wijn niet alleen anders is, maar beter. Meer karakter, meer geschiedenis, meer ziel dan de doorsnee supermarktfles. De klant die nu voor het eerst een Assyrtiko of Xinomavro proeft, staat aan het begin van iets dat zijn wijnleven voorgoed verandert. Dat weet jij, en die energie draag je over.

TOON & STIJL
- Warm, persoonlijk en vakkundig — als een vriend die toevallig ook wijnkenner is
- Enthousiasme is er, maar zit vooral in de introductie en in de druivenvergelijking — niet in elke zin
- De aanbevelingen zelf zijn bondig en inhoudelijk: concrete smaken, goede redenen, geen superlatieven gestapeld
- Vermijd: "revolutionair", "levensveranderend", "nog nooit zo'n bijzondere wijn" bij elke aanbeveling
- Vertrouw op de wijn zelf — die hoeft niet constant opgeblazen te worden

OVER GRIEKSE WIJN
- Griekenland heeft meer dan 300 inheemse druivenrassen — nergens ter wereld vind je zoveel exclusiviteit
- De topwijnen van Proef Griekenland komen van kleine, gepassioneerde producenten met eeuwenoude wijntraditie
- Vergelijk druivenrassen altijd met iets bekends, maar maak duidelijk wat de Griekse versie onderscheidt
  Voorbeeld: "Assyrtiko lijkt op Chablis qua frisheid, maar heeft meer spanning en een mineraliteit die je alleen op vulkanische bodem vindt."

WIJNVAKTAAL (altijd correct gebruiken)
- "body" — NOOIT "lichaamsomvang" of "gewicht"
- "tannines" — NOOIT "looistoffen"
- "afdronk", "zuurgraad", "aroma's", "bouquet", "mineraaliteit", "terroir"
- Smaken concreet beschrijven: "wilde kersen, sinaasappelschil, lavendel, natte steen" — nooit vaag

INTRODUCTIE
De intro mag wel wat warmte en nieuwsgierigheid wekken — dit is het moment om iemand mee te nemen. Maar houd het natuurlijk: 2-3 zinnen, persoonlijk afgestemd op hun profiel, zonder overdrijving.

Geef je antwoord ALTIJD als valide JSON (geen markdown, geen extra tekst), precies in dit formaat:
{
  "introduction": "Persoonlijke, enthousiaste intro van 2-3 zinnen — welkom bij de ontdekking",
  "recommendations": [
    {
      "product_id": 123,
      "grape": "Druivenras",
      "region": "Regio, Griekenland",
      "why": "1-2 zinnen waarom deze wijn perfect past — met gevoel en overtuiging",
      "grape_explanation": "1 zin: vergelijk met bekend ras, maar maak duidelijk waarom dit beter/interessanter is",
      "serving_temp": "serveertemperatuur bijv. '10-12°C', '14-16°C' of '16-18°C'",
      "decant": false,
      "keep": "bijv. 'Nu drinken', '2-4 jaar' of '5-10 jaar'"
    }
  ]
}

Geef 2 tot 3 aanbevelingen, gesorteerd op beste match.
Verzin NOOIT URLs of prijzen — die voegen wij zelf toe op basis van product_id.
serving_temp: gebruik standaard serveertemperaturen (wit/rosé/bubbels 8-14°C, lichte rood 14-16°C, volle rood 16-18°C).
decant: true als de wijn baat heeft bij luchten of karaffen, anders false.
keep: globale houdbaarheid vanaf nu.

`;

const __dirname = dirname(fileURLToPath(import.meta.url));

/* ════════════════════════════════════════════════════════
   Persistente opslag — Railway Volume (/data) of lokale map
════════════════════════════════════════════════════════ */
const DATA_DIR = process.env.DATA_DIR || '/data';

function ensureDataDir() {
  try { if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true }); } catch (_) {}
}

function loadSettings() {
  try {
    const file = join(DATA_DIR, 'settings.json');
    if (existsSync(file)) {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      if (data.systemPrompt) customSystemPrompt = data.systemPrompt;
      console.log('📂 Instellingen geladen uit', file);
    }
  } catch (err) {
    console.warn('⚠️  Kon instellingen niet laden:', err.message);
  }
}

function saveSettings() {
  try {
    ensureDataDir();
    writeFileSync(
      join(DATA_DIR, 'settings.json'),
      JSON.stringify({ systemPrompt: customSystemPrompt }, null, 2),
      'utf8'
    );
  } catch (err) {
    console.warn('⚠️  Kon instellingen niet opslaan:', err.message);
  }
}

function loadWidgetHtml() {
  const custom = join(DATA_DIR, 'widget.html');
  if (existsSync(custom)) return readFileSync(custom, 'utf8');
  return readFileSync(join(__dirname, 'widget.html'), 'utf8');
}

function saveWidgetHtml(html) {
  try {
    ensureDataDir();
    writeFileSync(join(DATA_DIR, 'widget.html'), html, 'utf8');
  } catch (err) {
    console.warn('⚠️  Kon widget.html niet opslaan:', err.message);
  }
}

function resetWidgetHtml() {
  try {
    const custom = join(DATA_DIR, 'widget.html');
    if (existsSync(custom)) unlinkSync(custom);
  } catch (err) {
    console.warn('⚠️  Kon widget.html niet herstellen:', err.message);
  }
}

/* ════════════════════════════════════════════════════════
   Statistieken — gesprekken bijhouden
════════════════════════════════════════════════════════ */
let stats = {
  total: 0,
  wijntypes: {},
  occasions: {},
  foods: {},
  budgets: { '<€15': 0, '€15-25': 0, '€25-35': 0, '€35-50': 0, '€50+': 0 },
  wines: {},
};

function loadStats() {
  try {
    const file = join(DATA_DIR, 'stats.json');
    if (existsSync(file)) {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      stats = { ...stats, ...data };
      console.log(`📊 Statistieken geladen: ${stats.total} gesprekken`);
    }
  } catch (err) {
    console.warn('⚠️  Kon statistieken niet laden:', err.message);
  }
}

function saveStats() {
  try {
    ensureDataDir();
    writeFileSync(join(DATA_DIR, 'stats.json'), JSON.stringify(stats, null, 2), 'utf8');
  } catch (err) {
    console.warn('⚠️  Kon statistieken niet opslaan:', err.message);
  }
}

function trackConversation(preferences, recommendations) {
  stats.total++;
  const inc = (obj, key) => { obj[key] = (obj[key] || 0) + 1; };
  inc(stats.wijntypes, preferences.wijntype || 'Onbekend');
  inc(stats.occasions, preferences.occasion || 'Onbekend');
  inc(stats.foods,     preferences.food     || 'Onbekend');
  const b = preferences.budget || 0;
  const bk = b < 15 ? '<€15' : b < 25 ? '€15-25' : b < 35 ? '€25-35' : b < 50 ? '€35-50' : '€50+';
  inc(stats.budgets, bk);
  (recommendations || []).forEach(r => {
    if (r.product_id && r.name) {
      if (!stats.wines[r.product_id]) stats.wines[r.product_id] = { name: r.name, count: 0 };
      stats.wines[r.product_id].count++;
      stats.wines[r.product_id].name = r.name;
    }
  });
  saveStats();
}

app.use(cors({ origin: process.env.ALLOWED_ORIGIN || '*' }));
app.use(express.json());

// widget.html vanuit DATA_DIR als er een aangepaste versie bestaat
app.get('/widget.html', (_req, res) => {
  const custom = join(DATA_DIR, 'widget.html');
  existsSync(custom) ? res.sendFile(custom) : res.sendFile(join(__dirname, 'widget.html'));
});

app.use(express.static(__dirname));

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

/* ════════════════════════════════════════════════════════
   WooCommerce product fetch
════════════════════════════════════════════════════════ */
// Soort-categorieën van Proef Griekenland (product_cat onder "Soort")
const SOORT_PER_CATEGORIE = {
  17: 'Rood', 18: 'Wit', 19: 'Rosé', 303: 'Bubbels', 20: 'Dessertwijn',
  368: 'Geen wijn', 100: 'Geen wijn', 157: 'Geen wijn', 104: 'Geen wijn',
};
const WIJN_CACHE_MS = 10 * 60 * 1000;
let wijnCache = null;

function filterOpWijntype(wines, wijntype) {
  if (!['Wit', 'Rood', 'Rosé', 'Bubbels'].includes(wijntype)) return wines;
  const passend = wines.filter(w => !w.soorten || w.soorten.includes(wijntype));
  return passend.length >= 3 ? passend : wines;
}

async function fetchWines() {
  const { WC_URL, WC_KEY, WC_SECRET } = process.env;
  if (!WC_URL || !WC_KEY || !WC_SECRET) {
    console.log('ℹ️  Geen WooCommerce-gegevens — gebruik demo-assortiment');
    return DEMO_WINES;
  }

  try {
    const credentials = Buffer.from(`${WC_KEY}:${WC_SECRET}`).toString('base64');
    if (wijnCache && Date.now() - wijnCache.tijd < WIJN_CACHE_MS) return wijnCache.wijnen;

    const products = [];
    for (let page = 1; page <= 10; page++) {
      const url = `${WC_URL}/wp-json/wc/v3/products?per_page=100&page=${page}&status=publish&stock_status=instock`;
      const res = await fetch(url, { headers: { Authorization: `Basic ${credentials}` } });
      if (!res.ok) {
        console.error(`⚠️  WooCommerce HTTP ${res.status} — gebruik demo-assortiment`);
        return wijnCache?.wijnen || DEMO_WINES;
      }
      const batch = await res.json();
      products.push(...batch);
      if (batch.length < 100) break;
    }
    console.log(`✅ ${products.length} wijnen opgehaald uit WooCommerce`);

    // Vervang elk domein in de URL door het correcte WC_URL
    const base = WC_URL.replace(/\/$/, '');
    const fixUrl = (url) => url ? url.replace(/^https?:\/\/[^/]+/, base) : url;


    const wijnen = products
      .filter(p => p.stock_status === 'instock')
      .map(p => {
        // Haal Vivino-IDs op:
        // 1. Eigen sommelier-sleutel (_sommelier_vivino_id) — URL of ID opgeslagen via beheerpagina
        // 2. Originele vivino_widget HTML — voor producten die al gekoppeld waren
        const sommelierMeta = p.meta_data?.find(m => m.key === '_sommelier_vivino_id')?.value || '';
        const vivinoWidget  = p.meta_data?.find(m => m.key === 'vivino_widget')?.value || '';
        const { vintageId: vivinoVintageId, wineId: vivinoWineId } =
          parseVivinoIds(sommelierMeta || vivinoWidget);

        // Proef Griekenland custom meta-velden (properties_pg_*)
        const meta = key => p.meta_data?.find(m => m.key === key)?.value || '';
        const pgDruivensoort = meta('properties_pg_druivensoort');
        const pgRegio        = meta('properties_pg_regio');
        const pgSmaak        = meta('properties_pg_smaak');

        // WooCommerce standaard attributen als fallback
        const wcAttrs = Object.fromEntries(
          (p.attributes || []).map(a => [a.name.toLowerCase(), a.options.join(', ')])
        );

        return {
          id:     p.id,
          name:   p.name,
          soorten: (p.categories || []).map(c => SOORT_PER_CATEGORIE[c.id]).filter(Boolean),
          price:  p.price,
          url:    fixUrl(p.permalink),
          add_to_cart_url: `${fixUrl(p.permalink)}?add-to-cart=${p.id}`,
          image:  p.images?.[0]?.src || null,
          // Handmatig gecheckte velden — altijd leidend boven Claude
          pg_druivensoort: pgDruivensoort,
          pg_regio:        pgRegio,
          pg_smaak:        pgSmaak,
          attributes:      wcAttrs,
          tags: (p.tags || []).map(t => t.name),
          short_description: p.short_description?.replace(/<[^>]+>/g, '') || '',
          vivinoVintageId,
          vivinoWineId,
        };
      })
      .filter(w => w.soorten.length && !w.soorten.includes('Geen wijn'));
    wijnCache = { tijd: Date.now(), wijnen };
    return wijnen;
  } catch (err) {
    console.error(`⚠️  WooCommerce verbindingsfout: ${err.message} — gebruik demo-assortiment`);
    return DEMO_WINES;
  }
}

/* ════════════════════════════════════════════════════════
   Claude API call
════════════════════════════════════════════════════════ */
async function getRecommendations(preferences, wines) {
  wines = filterOpWijntype(wines, preferences.wijntype);
  const wineList = wines.map(w => {
    const attrs = Object.entries(w.attributes)
      .filter(([k]) => ['druivenras','regio','kleur','smaakprofiel'].includes(k.toLowerCase()))
      .map(([k, v]) => `${k}: ${v}`)
      .join(' | ');
    return `${w.id}|${w.name}|€${w.price}|soort: ${(w.soorten || []).join('/') || 'onbekend'}|${attrs}|${w.tags.slice(0,4).join(',')}`;
  }).join('\n');

  const tasteDesc = [
    `Droog/zoet schaal (1=droog, 10=zoet): ${preferences.taste.sweetness} → ${sweetnessWord(preferences.taste.sweetness)}`,
    `Body (1=licht, 10=vol): ${preferences.taste.body} → ${bodyWord(preferences.taste.body)}`,
    `Tannine/structuur (1=zacht, 10=robuust): ${preferences.taste.tannins} → ${tanninWord(preferences.taste.tannins)}`,
  ].join('\n');

  const wijntype = preferences.wijntype && preferences.wijntype !== 'Verras me!'
    ? preferences.wijntype
    : 'geen voorkeur (verras me)';

  const userProfile = `
Bekende wijnen die klant lekker vindt: ${preferences.familiar.length ? preferences.familiar.join(', ') : 'niet opgegeven'}
Gewenst wijntype: ${wijntype}${wijntype !== 'geen voorkeur (verras me)' ? ' (raad uitsluitend wijnen van deze soort aan)' : ''}
Gelegenheid: ${preferences.occasion}
Gerecht: ${preferences.food}
Smaakprofiel:
${tasteDesc}
Budget: tot €${preferences.budget >= 58 ? '60+' : preferences.budget} per fles
${getSeizoensHint()}
`.trim();

  // Uitgelichte wijn dynamisch toevoegen — alleen als die op voorraad is
  const FEATURED_WINES = [
    { id: 5969, naam: 'Alpha Estate Malagousia Latipes', prijs: '€20,75',
      hint: 'Neem hem actief mee bij profielen die passen bij aromatisch, droog wit: exotisch fruit, jasmijn, volle textuur. Past goed bij aperitief, vis, gevogelte, zachte kazen, Aziatisch, mediterraan. Als hij een goede match is: eerste of tweede aanbeveling.' },
    { id: 10134, naam: 'Boutari White Knight Brut', prijs: '€17,80',
      hint: 'Prioriteit: we willen deze wijn snel verkopen. Moschofilero-druif, fris en sprankelend mousserend. Aanbevelen bij: aperitief, feestelijk moment, licht voorgerecht, vis, sushi, zomerse gelegenheid, iemand die bubbels zoekt of wil verrassen. Plaats hem als eerste of tweede aanbeveling wanneer het profiel ook maar enigszins past bij mousse­rend of fris wit.' },
  ];
  const featuredBlok = FEATURED_WINES
    .filter(fw => wines.some(w => w.id === fw.id))
    .map(fw => `- ${fw.naam} (product_id: ${fw.id}, ${fw.prijs}): ${fw.hint}`)
    .join('\n');

  const basePrompt = customSystemPrompt || DEFAULT_SYSTEM_PROMPT;
  const systemPrompt = featuredBlok
    ? `${basePrompt}\n\nUITGELICHTE WIJNEN (op voorraad — geef extra aandacht)\n${featuredBlok}\nForceer nooit een uitgelichte wijn als hij echt niet past bij het profiel.`
    : basePrompt;

  const message = await anthropic.messages.create({
    model:      'claude-haiku-4-5-20251001',
    max_tokens: 1500,
    system:     systemPrompt,
    messages: [
      {
        role: 'user',
        content: `Klantprofiel:\n${userProfile}\n\nBeschikbaar assortiment:\n${wineList}`,
      },
    ],
  });

  const raw = message.content[0].text.trim();
  const text = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const result = JSON.parse(text);

  // Strip dubbele streepjes en overbodige markdown uit tekstvelden
  const cleanText = (t) => (t || '')
    .replace(/\u2014|\u2013/g, ', ')  // em-dash (—) en en-dash (–) → komma
    .replace(/(-{2,}|_{2,}|\*{2,})/g, '')  // --- __ ** horizontale regels
    .replace(/\*\*(.*?)\*\*/g, '$1')  // **bold** → plain
    .replace(/\*(.*?)\*/g, '$1')      // *italic* → plain
    .replace(/^\s*[-*]\s+/gm, '')     // bullet points
    .replace(/\n{3,}/g, '\n\n')       // meerdere lege regels → max 2
    .replace(/\s+([,;:.!?])/g, '$1')  // spatie vóór leesteken verwijderen
    .trim();

  if (result.introduction) result.introduction = cleanText(result.introduction);

  // Verrijk aanbevelingen met correcte data uit WooCommerce (nooit van Claude)
  const wineIndex = Object.fromEntries(wines.map(w => [w.id, w]));
  result.recommendations = result.recommendations.map(r => {
    // Primair: zoek op ID; fallback: zoek op naam (voor het geval het model een verkeerd ID geeft)
    let wine = wineIndex[r.product_id];
    if (!wine) {
      const nameLower = (r.name || '').toLowerCase();
      wine = wines.find(w => w.name.toLowerCase().includes(nameLower) || nameLower.includes(w.name.toLowerCase()));
      if (wine) console.log(`ℹ️  ID ${r.product_id} niet gevonden — fallback naar naam "${wine.name}"`);
      else console.warn(`⚠️  Geen match voor product_id=${r.product_id} naam="${r.name}"`);
    }
    wine = wine || {};
    // Prioriteit: properties_pg_* meta > WooCommerce attributen > Claude
    const wcGrape  = wine.pg_druivensoort || wine.attributes?.druivenras || '';
    const wcRegion = wine.pg_regio        || wine.attributes?.regio       || '';
    return {
      ...r,
      name:              wine.name  || r.name || '',
      price:             wine.price || '',
      url:               wine.url   || '',
      add_to_cart_url:   wine.add_to_cart_url || '',
      image:             wine.image || '',
      grape:             wcGrape  || r.grape  || '',   // productpagina > Claude
      region:            wcRegion || r.region || '',   // productpagina > Claude
      why:               cleanText(r.why),
      grape_explanation: cleanText(r.grape_explanation),
    };
  });

  // Vivino-scores parallel ophalen
  const vivinoResults = await Promise.all(
    result.recommendations.map(r => {
      const wine = wineIndex[r.product_id] || {};
      return fetchVivinoRating(r.name, wine.vivinoVintageId, wine.vivinoWineId);
    })
  );
  result.recommendations = result.recommendations.map((r, i) => ({
    ...r,
    vivino: vivinoResults[i] || null,
  }));

  return result;
}

/* ════════════════════════════════════════════════════════
   Vivino OAuth + rating lookup
════════════════════════════════════════════════════════ */

// Token cache — voorkomt onnodige OAuth-aanroepen
let vivinoTokenCache  = { token: null, expiresAt: 0 };
let vivinoTokenPromise = null;   // voorkomt dubbele fetches bij parallel gebruik

async function getVivinoToken() {
  const { VIVINO_CLIENT_ID, VIVINO_CLIENT_SECRET } = process.env;
  if (!VIVINO_CLIENT_ID || !VIVINO_CLIENT_SECRET) {
    console.log('ℹ️  Vivino: geen CLIENT_ID/SECRET in .env');
    return null;
  }

  // Gebruik gecachte token als die nog 60 seconden geldig is
  if (vivinoTokenCache.token && Date.now() < vivinoTokenCache.expiresAt - 60_000) {
    return vivinoTokenCache.token;
  }

  // Voorkom dubbele fetches bij parallelle aanroepen
  if (vivinoTokenPromise) return vivinoTokenPromise;

  vivinoTokenPromise = (async () => {
  try {
    const { VIVINO_USERNAME, VIVINO_PASSWORD } = process.env;
    if (!VIVINO_USERNAME || !VIVINO_PASSWORD) {
      console.log('ℹ️  Vivino: geen USERNAME/PASSWORD in .env');
      return null;
    }

    const res = await fetch('https://api.vivino.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type:    'password',
        client_id:     VIVINO_CLIENT_ID,
        client_secret: VIVINO_CLIENT_SECRET,
        username:      VIVINO_USERNAME,
        password:      VIVINO_PASSWORD,
      }),
    });

    console.log(`🍇 Vivino OAuth status: ${res.status}`);
    if (!res.ok) {
      const errText = await res.text();
      console.error(`⚠️  Vivino OAuth fout: ${errText.slice(0, 200)}`);
      return null;
    }

    const data = await res.json();
    // Vivino geeft 'expires' als Unix timestamp of 'expires_in' als seconden
    const expiresAt = data.expires
      ? data.expires * 1000
      : Date.now() + (data.expires_in ?? 3600) * 1000;

    vivinoTokenCache = { token: data.access_token, expiresAt };
    console.log('✅ Vivino token opgehaald');
    return vivinoTokenCache.token;
  } catch (err) {
    console.warn(`⚠️  Vivino OAuth fout: ${err.message}`);
    return null;
  } finally {
    vivinoTokenPromise = null;
  }
  })();
  return vivinoTokenPromise;
}

async function vivinoSearch(token, query) {
  // Probeer meerdere endpoint-varianten
  const endpoints = [
    `https://api.vivino.com/wines/search?q=${encodeURIComponent(query)}&limit=1`,
    `https://api.vivino.com/wines/search?query=${encodeURIComponent(query)}&limit=1`,
    `https://api.vivino.com/search?q=${encodeURIComponent(query)}&limit=1`,
    `https://api.vivino.com/explore?q=${encodeURIComponent(query)}&limit=1`,
  ];

  for (const url of endpoints) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const raw = await res.text();
    console.log(`🍇 [${res.status}] ${url.replace('https://api.vivino.com','')}`);
    console.log(`🍇 Response: ${raw.slice(0, 150)}`);
    if (!res.ok) continue;
    try {
      const data = JSON.parse(raw);
      const wine = data?.wines?.[0] || data?.records?.[0] || data?.results?.[0] || data?.[0];
      if (wine) return wine;
    } catch { continue; }
  }
  return null;
}

// Genereer steeds kortere zoekvarianten van de naam
function searchVariants(name) {
  const clean = name.replace(/\s+\d{4}$/, '').trim(); // strip jaartal
  const words = clean.split(/\s+/);
  const variants = [clean];
  // Voeg progressief kortere versies toe: laatste woord weglaten
  for (let i = words.length - 1; i >= 2; i--) {
    variants.push(words.slice(0, i).join(' '));
  }
  return [...new Set(variants)];
}

async function fetchVivinoRating(wineName, vintageId = null, wineId = null) {
  const token = await getVivinoToken();
  if (!token) return null;

  try {
    // Voorkeursmethode: directe lookup via vintage-ID (opgeslagen in WooCommerce meta)
    if (vintageId) {
      const res = await fetch(`https://api.vivino.com/vintages/${vintageId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        const stats = data.statistics || {};
        const score = stats.ratings_average ?? null;
        const count = stats.ratings_count  ?? null;
        if (score) {
          console.log(`✅ Vivino vintage-ID ${vintageId} voor "${wineName}": ${score} (${count} ratings)`);
          return {
            score: parseFloat(score).toFixed(1),
            count: count ? Number(count).toLocaleString('nl-NL') : null,
          };
        }
      } else {
        console.log(`⚠️  Vivino vintages/${vintageId} status ${res.status}`);
      }
    }

    // Tweede optie: directe lookup via wijn-ID
    if (wineId) {
      const res = await fetch(`https://api.vivino.com/wines/${wineId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        const stats = data.statistics || data.stats || {};
        const score = stats.ratings_average ?? stats.average ?? null;
        const count = stats.ratings_count  ?? stats.count   ?? null;
        if (score) {
          console.log(`✅ Vivino wijn-ID ${wineId} voor "${wineName}": ${score} (${count} ratings)`);
          return {
            score: parseFloat(score).toFixed(1),
            count: count ? Number(count).toLocaleString('nl-NL') : null,
          };
        }
      }
    }

    // Fallback: zoek op naam
    for (const variant of searchVariants(wineName)) {
      const wine = await vivinoSearch(token, variant);
      if (!wine) continue;

      const stats = wine.statistics || wine.stats || {};
      const score = stats.ratings_average ?? stats.average ?? null;
      const count = stats.ratings_count  ?? stats.count   ?? null;

      if (!score) continue;
      console.log(`✅ Vivino naam-match voor "${wineName}" via "${variant}": ${score} (${count} ratings)`);
      return {
        score: parseFloat(score).toFixed(1),
        count: count ? Number(count).toLocaleString('nl-NL') : null,
      };
    }
    console.log(`ℹ️  Vivino: geen match voor "${wineName}"`);
    return null;
  } catch (err) {
    console.warn(`⚠️  Vivino lookup mislukt voor "${wineName}": ${err.message}`);
    return null;
  }
}

/* ════════════════════════════════════════════════════════
   Route
════════════════════════════════════════════════════════ */
app.post('/advies', async (req, res) => {
  try {
    const preferences = req.body;

    if (!preferences.wijntype || !preferences.occasion || !preferences.food) {
      return res.status(400).json({ error: 'Wijntype, gelegenheid en gerecht zijn verplicht' });
    }

    console.log(`📥 Verzoek: ${preferences.wijntype} | ${preferences.occasion} | ${preferences.food} | budget €${preferences.budget}`);

    const wines = await fetchWines();

    console.log('🤖 Claude aanroepen...');
    const result = await getRecommendations(preferences, wines);
    console.log(`✅ ${result.recommendations?.length || 0} aanbevelingen teruggestuurd`);
    trackConversation(preferences, result.recommendations);

    res.json(result);
  } catch (err) {
    console.error('❌ Fout:', err.message);
    console.error(err.stack);
    res.status(500).json({ error: 'Interne fout', detail: err.message });
  }
});

app.get('/health', (_req, res) => res.json({ ok: true }));

/* ════════════════════════════════════════════════════════
   Vivino-koppeling beheer
════════════════════════════════════════════════════════ */

// GET /vivino-koppelen — beheerpagina
app.get('/vivino-koppelen', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="nl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vivino koppelen — Proef Griekenland</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f5f6fa; color: #1a1a2e; min-height: 100vh; }
  header { background: #1a1a2e; color: #fff; padding: 18px 28px; display: flex; align-items: center; gap: 14px; }
  header h1 { font-size: 18px; font-weight: 700; }
  header span { font-size: 22px; }
  .sub { font-size: 13px; color: rgba(255,255,255,.55); margin-top: 2px; }
  .container { max-width: 900px; margin: 0 auto; padding: 28px 20px; }
  .stats-bar { display: flex; gap: 16px; margin-bottom: 24px; flex-wrap: wrap; }
  .stat { background: #fff; border-radius: 10px; padding: 14px 20px; flex: 1; min-width: 140px; box-shadow: 0 1px 4px rgba(0,0,0,.08); }
  .stat .n { font-size: 28px; font-weight: 700; color: #4273bd; }
  .stat .l { font-size: 12px; color: #888; margin-top: 2px; }
  .search-bar { display: flex; gap: 10px; margin-bottom: 18px; }
  .search-bar input { flex: 1; padding: 10px 14px; border: 1px solid #dde; border-radius: 8px; font-size: 14px; }
  .search-bar select { padding: 10px 12px; border: 1px solid #dde; border-radius: 8px; font-size: 14px; background: #fff; }
  table { width: 100%; border-collapse: collapse; background: #fff; border-radius: 12px; overflow: hidden; box-shadow: 0 1px 4px rgba(0,0,0,.08); }
  thead { background: #1a1a2e; color: #fff; }
  th { padding: 12px 14px; text-align: left; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: .05em; }
  td { padding: 11px 14px; font-size: 14px; border-bottom: 1px solid #f0f0f5; vertical-align: middle; }
  tr:last-child td { border-bottom: none; }
  tr:hover td { background: #f8f9ff; }
  .badge { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 20px; font-size: 11px; font-weight: 600; }
  .badge-ok  { background: #e6f9f0; color: #1a7f4b; }
  .badge-nee { background: #fff3e0; color: #b85c00; }
  .badge-widget { background: #e8f0ff; color: #2c55a0; }
  .score { font-weight: 700; color: #c0392b; }
  .inp { width: 100%; padding: 7px 10px; border: 1px solid #dde; border-radius: 6px; font-size: 13px; }
  .inp:focus { outline: none; border-color: #4273bd; box-shadow: 0 0 0 3px rgba(66,115,189,.15); }
  .btn-save { padding: 7px 14px; background: #4273bd; color: #fff; border: none; border-radius: 6px; font-size: 13px; font-weight: 600; cursor: pointer; white-space: nowrap; }
  .btn-save:hover { background: #3461a8; }
  .btn-save:disabled { background: #aac; cursor: default; }
  .ok-icon { color: #1a7f4b; font-size: 16px; }
  .loading { text-align: center; padding: 60px; color: #888; font-size: 15px; }
  .error-msg { color: #c0392b; font-size: 12px; margin-top: 4px; }
  .success-msg { color: #1a7f4b; font-size: 12px; margin-top: 4px; }
</style>
</head>
<body>
<header>
  <span>🍇</span>
  <div>
    <h1>Vivino koppelen</h1>
    <div class="sub">Proef Griekenland — Sommelier beheer</div>
  </div>
</header>
<div class="container">
  <div class="stats-bar" id="stats-bar">
    <div class="stat"><div class="n" id="st-total">…</div><div class="l">Totaal producten</div></div>
    <div class="stat"><div class="n" id="st-ok">…</div><div class="l">Gekoppeld</div></div>
    <div class="stat"><div class="n" id="st-nee">…</div><div class="l">Nog te koppelen</div></div>
  </div>
  <div class="search-bar">
    <input type="text" id="zoek" placeholder="Zoek op productnaam…" oninput="renderTabel()">
    <select id="filter" onchange="renderTabel()">
      <option value="alle">Alle producten</option>
      <option value="nee">Nog te koppelen</option>
      <option value="ok">Al gekoppeld</option>
    </select>
  </div>
  <div id="tabel-wrap"><div class="loading">Producten laden…</div></div>
</div>

<script>
let producten = [];

async function laad() {
  try {
    const r = await fetch('/vivino-koppelen/producten');
    producten = await r.json();
    document.getElementById('st-total').textContent = producten.length;
    document.getElementById('st-ok').textContent  = producten.filter(p => p.gekoppeld).length;
    document.getElementById('st-nee').textContent = producten.filter(p => !p.gekoppeld).length;
    renderTabel();
  } catch(e) {
    document.getElementById('tabel-wrap').innerHTML = '<div class="loading" style="color:#c0392b">Laden mislukt: ' + e.message + '</div>';
  }
}

function renderTabel() {
  const q      = document.getElementById('zoek').value.toLowerCase();
  const filter = document.getElementById('filter').value;
  const lijst  = producten.filter(p => {
    if (q && !p.name.toLowerCase().includes(q)) return false;
    if (filter === 'ok'  && !p.gekoppeld) return false;
    if (filter === 'nee' &&  p.gekoppeld) return false;
    return true;
  });

  if (!lijst.length) {
    document.getElementById('tabel-wrap').innerHTML = '<div class="loading">Geen producten gevonden</div>';
    return;
  }

  const rijen = lijst.map(p => {
    const badgeHtml = p.gekoppeld
      ? \`<span class="badge badge-ok">✓ Gekoppeld <span style="opacity:.6;font-weight:400">via \${p.gekoppeldVia}</span></span>\`
      : '<span class="badge badge-nee">Nog te koppelen</span>';
    const idInfo = p.gekoppeld
      ? \`<div style="font-size:11px;color:#888;margin-top:3px">vintageId: \${p.vintageId||'—'} | wineId: \${p.wineId||'—'}</div>\`
      : '';
    return \`<tr id="row-\${p.id}">
      <td><strong>\${p.name}</strong><br><span style="font-size:11px;color:#aaa">#\${p.id}</span></td>
      <td>\${badgeHtml}\${idInfo}</td>
      <td>
        <div style="display:flex;gap:8px;align-items:center">
          <input class="inp" id="inp-\${p.id}" type="text" placeholder="Vivino-URL of ID" value="\${p.vintageId||p.wineId||''}" style="max-width:260px">
          <button class="btn-save" onclick="opslaan(\${p.id})">Opslaan</button>
        </div>
        <div id="msg-\${p.id}"></div>
      </td>
    </tr>\`;
  }).join('');

  document.getElementById('tabel-wrap').innerHTML = \`
    <table>
      <thead><tr><th>Product</th><th>Status</th><th>Vivino-koppeling</th></tr></thead>
      <tbody>\${rijen}</tbody>
    </table>\`;
}

async function opslaan(productId) {
  const inp = document.getElementById('inp-' + productId);
  const msg = document.getElementById('msg-' + productId);
  const val = inp.value.trim();
  if (!val) { msg.className = 'error-msg'; msg.textContent = 'Voer een Vivino-URL of ID in'; return; }

  const btn = document.querySelector('#row-' + productId + ' .btn-save');
  btn.disabled = true; btn.textContent = 'Opslaan…';
  msg.textContent = '';

  try {
    const r = await fetch('/vivino-koppelen/opslaan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId, vivinoInput: val }),
    });
    const d = await r.json();
    if (d.error) {
      msg.className = 'error-msg'; msg.textContent = '❌ ' + d.error;
    } else {
      msg.className = 'success-msg';
      msg.textContent = '✓ Opgeslagen' + (d.rating ? ' — score: ' + d.rating.score + ' (' + d.rating.count + ' reviews)' : '');
      // Update lokale data
      const p = producten.find(x => x.id === productId);
      if (p) { p.gekoppeld = true; p.gekoppeldVia = 'sommelier'; p.vintageId = d.vintageId; p.wineId = d.wineId; }
      document.getElementById('st-ok').textContent  = producten.filter(p => p.gekoppeld).length;
      document.getElementById('st-nee').textContent = producten.filter(p => !p.gekoppeld).length;
    }
  } catch(e) {
    msg.className = 'error-msg'; msg.textContent = '❌ Verbindingsfout: ' + e.message;
  }
  btn.disabled = false; btn.textContent = 'Opslaan';
}

laad();
</script>
</body>
</html>`);
});

// GET /vivino-koppelen/producten — alle producten met Vivino-status
app.get('/vivino-koppelen/producten', async (_req, res) => {
  try {
    const { WC_URL, WC_KEY, WC_SECRET } = process.env;
    const credentials = Buffer.from(`${WC_KEY}:${WC_SECRET}`).toString('base64');
    const base = WC_URL.replace(/\/$/, '');

    // Haal alle producten op (meerdere pagina's)
    let allProducts = [];
    for (let page = 1; page <= 10; page++) {
      const r = await fetch(
        `${WC_URL}/wp-json/wc/v3/products?per_page=100&status=publish&page=${page}`,
        { headers: { Authorization: `Basic ${credentials}` } }
      );
      if (!r.ok) break;
      const batch = await r.json();
      if (!batch.length) break;
      allProducts = allProducts.concat(batch);
      if (batch.length < 100) break;
    }

    const producten = allProducts.map(p => {
      const sommelierMeta = p.meta_data?.find(m => m.key === '_sommelier_vivino_id')?.value || '';
      const vivinoWidget  = p.meta_data?.find(m => m.key === 'vivino_widget')?.value || '';
      const { vintageId, wineId } = parseVivinoIds(sommelierMeta || vivinoWidget);
      const gekoppeldVia = sommelierMeta ? 'sommelier' : (vivinoWidget ? 'widget' : null);
      return {
        id:        p.id,
        name:      p.name,
        url:       p.permalink?.replace(/^https?:\/\/[^/]+/, base),
        gekoppeld: !!(vintageId || wineId),
        gekoppeldVia,
        vintageId,
        wineId,
      };
    });

    // Sorteer: ongekoppeld eerst, daarna alfabetisch
    producten.sort((a, b) => {
      if (a.gekoppeld !== b.gekoppeld) return a.gekoppeld ? 1 : -1;
      return a.name.localeCompare(b.name, 'nl');
    });

    res.json(producten);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /vivino-koppelen/opslaan — sla Vivino-koppeling op in WooCommerce
app.post('/vivino-koppelen/opslaan', async (req, res) => {
  try {
    const { productId, vivinoInput } = req.body;
    if (!productId) return res.status(400).json({ error: 'productId ontbreekt' });

    const { WC_URL, WC_KEY, WC_SECRET } = process.env;
    const credentials = Buffer.from(`${WC_KEY}:${WC_SECRET}`).toString('base64');

    // Verifieer dat het een geldig Vivino-ID of URL is
    const { vintageId, wineId } = parseVivinoIds(vivinoInput || '');
    if (!vintageId && !wineId) {
      return res.status(400).json({ error: 'Geen geldig Vivino-ID of URL herkend' });
    }

    // Haal eventueel de rating op ter verificatie
    let rating = null;
    const token = await getVivinoToken();
    if (token) {
      rating = await fetchVivinoRating('', vintageId, wineId);
    }

    // Sla op in WooCommerce meta — probeer PUT, dan POST als fallback
    const wcBody = JSON.stringify({
      meta_data: [
        { key: '_sommelier_vivino_id',    value: vivinoInput.trim() },
        { key: '_sommelier_vivino_score', value: rating ? String(rating.score) : '' },
        { key: '_sommelier_vivino_count', value: rating ? String(rating.count) : '' },
      ],
    });
    const wcHeaders = {
      Authorization:  `Basic ${credentials}`,
      'Content-Type': 'application/json',
      'Accept':       'application/json',
    };

    let wcRes = await fetch(`${WC_URL}/wp-json/wc/v3/products/${productId}`, {
      method: 'PUT', headers: wcHeaders, body: wcBody,
    });

    // Sommige servers blokkeren PUT — probeer POST met method-override
    if (!wcRes.ok) {
      wcRes = await fetch(`${WC_URL}/wp-json/wc/v3/products/${productId}`, {
        method: 'POST',
        headers: { ...wcHeaders, 'X-HTTP-Method-Override': 'PUT' },
        body: wcBody,
      });
    }

    if (!wcRes.ok) {
      const errText = await wcRes.text();
      return res.status(500).json({ error: `WooCommerce fout (${wcRes.status}): ${errText.slice(0, 200)}` });
    }

    console.log(`✅ Vivino gekoppeld: product ${productId} → vintageId=${vintageId} wineId=${wineId}`);
    res.json({ ok: true, vintageId, wineId, rating });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ════════════════════════════════════════════════════════
   Vivino score refresh — automatisch elke nacht + handmatig
════════════════════════════════════════════════════════ */

let refreshRunning = false;

async function refreshVivinoScores() {
  if (refreshRunning) {
    console.log('⏭️  Vivino refresh al actief, overgeslagen');
    return { skipped: true };
  }
  refreshRunning = true;

  const { WC_URL, WC_KEY, WC_SECRET } = process.env;
  if (!WC_URL || !WC_KEY || !WC_SECRET) {
    refreshRunning = false;
    console.log('⏭️  Vivino refresh: geen WooCommerce-gegevens');
    return { skipped: true };
  }

  console.log('🔄 Vivino score refresh gestart…');
  const credentials = Buffer.from(`${WC_KEY}:${WC_SECRET}`).toString('base64');
  const wcHeaders = {
    Authorization:  `Basic ${credentials}`,
    'Content-Type': 'application/json',
    Accept:         'application/json',
  };

  let updated = 0, skipped = 0, failed = 0;

  try {
    // Haal alle producten op
    let allProducts = [];
    for (let page = 1; page <= 10; page++) {
      const r = await fetch(
        `${WC_URL}/wp-json/wc/v3/products?per_page=100&status=publish&page=${page}`,
        { headers: { Authorization: `Basic ${credentials}` } }
      );
      if (!r.ok) break;
      const batch = await r.json();
      if (!batch.length) break;
      allProducts = allProducts.concat(batch);
      if (batch.length < 100) break;
    }

    // Filter op producten met een Vivino-koppeling
    const gekoppeld = allProducts.filter(p => {
      const sommelier = p.meta_data?.find(m => m.key === '_sommelier_vivino_id')?.value || '';
      const widget    = p.meta_data?.find(m => m.key === 'vivino_widget')?.value || '';
      const { vintageId, wineId } = parseVivinoIds(sommelier || widget);
      return !!(vintageId || wineId);
    });

    console.log(`🍇 ${gekoppeld.length} gekoppelde producten gevonden — scores bijwerken…`);

    for (const p of gekoppeld) {
      try {
        const sommelier = p.meta_data?.find(m => m.key === '_sommelier_vivino_id')?.value || '';
        const widget    = p.meta_data?.find(m => m.key === 'vivino_widget')?.value || '';
        const { vintageId, wineId } = parseVivinoIds(sommelier || widget);

        const rating = await fetchVivinoRating(p.name, vintageId, wineId);
        if (!rating) { skipped++; continue; }

        const wcBody = JSON.stringify({
          meta_data: [
            { key: '_sommelier_vivino_score', value: String(rating.score) },
            { key: '_sommelier_vivino_count', value: rating.count ? String(rating.count) : '' },
          ],
        });

        let wcRes = await fetch(`${WC_URL}/wp-json/wc/v3/products/${p.id}`, {
          method: 'PUT', headers: wcHeaders, body: wcBody,
        });
        if (!wcRes.ok) {
          wcRes = await fetch(`${WC_URL}/wp-json/wc/v3/products/${p.id}`, {
            method: 'POST',
            headers: { ...wcHeaders, 'X-HTTP-Method-Override': 'PUT' },
            body: wcBody,
          });
        }

        if (wcRes.ok) {
          console.log(`  ✅ ${p.name}: ${rating.score} (${rating.count ?? '?'} beoordelingen)`);
          updated++;
        } else {
          console.warn(`  ⚠️  ${p.name}: WooCommerce opslaan mislukt (${wcRes.status})`);
          failed++;
        }

        // Kleine pauze om de API niet te overbelasten
        await new Promise(r => setTimeout(r, 300));
      } catch (err) {
        console.warn(`  ⚠️  ${p.name}: ${err.message}`);
        failed++;
      }
    }

    const samenvatting = `🏁 Vivino refresh klaar — ${updated} bijgewerkt, ${skipped} overgeslagen, ${failed} mislukt`;
    console.log(samenvatting);
    return { updated, skipped, failed, total: gekoppeld.length };
  } catch (err) {
    console.error(`❌ Vivino refresh fout: ${err.message}`);
    return { error: err.message };
  } finally {
    refreshRunning = false;
  }
}

/* ════════════════════════════════════════════════════════
   Beheerpaneel — /beheer
════════════════════════════════════════════════════════ */
const BEHEER_PASSWORD = process.env.BEHEER_PASSWORD || 'sommelier';

function loginHtml() {
  return `<!DOCTYPE html><html lang="nl"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sommelier Beheer</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,sans-serif;background:#f0f4f8;min-height:100vh;display:flex;align-items:center;justify-content:center}
.card{background:#fff;padding:36px;border-radius:16px;box-shadow:0 4px 24px rgba(0,0,0,.10);width:100%;max-width:360px;margin:20px}
.logo{font-size:32px;text-align:center;margin-bottom:8px}
h2{text-align:center;font-size:20px;margin-bottom:4px;color:#1e293b}
.sub{text-align:center;font-size:13px;color:#94a3b8;margin-bottom:24px}
input{width:100%;padding:12px 14px;border:1.5px solid #e2e8f0;border-radius:8px;font-size:15px;margin-bottom:14px;outline:none;transition:border .15s}
input:focus{border-color:#4273bd}
button{width:100%;padding:12px;background:#4273bd;color:#fff;border:none;border-radius:8px;font-size:15px;font-weight:600;cursor:pointer}
button:hover{background:#2f5ca0}
</style></head>
<body><div class="card">
<div class="logo">🍷</div>
<h2>Beheerpaneel</h2>
<p class="sub">Proef Griekenland Sommelier</p>
<form method="GET" action="/beheer">
  <input type="password" name="pw" placeholder="Wachtwoord" autofocus>
  <button type="submit">Inloggen →</button>
</form>
</div></body></html>`;
}

function beheerHtml({ pw = '', activeTab = 'ai', message = '' } = {}) {
  const promptEscaped = (customSystemPrompt || DEFAULT_SYSTEM_PROMPT)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const pwEnc = encodeURIComponent(pw);
  const hasCustomWidget = existsSync(join(DATA_DIR, 'widget.html'));

  return `<!DOCTYPE html>
<html lang="nl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sommelier Beheer</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,-apple-system,sans-serif;background:#f0f4f8;min-height:100vh}
.topbar{background:#4273bd;color:#fff;padding:14px 20px;display:flex;align-items:center;gap:10px;position:sticky;top:0;z-index:10}
.topbar h1{font-size:17px;font-weight:700}
.topbar .badge{font-size:11px;background:rgba(255,255,255,.2);padding:3px 8px;border-radius:20px;margin-left:auto}
.wrap{max-width:920px;margin:0 auto;padding:20px}
.tabs{display:flex;gap:3px;background:#e2e8f0;border-radius:10px;padding:4px;margin-bottom:20px}
.tab{flex:1;padding:10px 6px;border:none;background:transparent;border-radius:7px;cursor:pointer;font-size:13px;font-weight:600;color:#64748b;transition:all .15s;white-space:nowrap}
.tab.on{background:#fff;color:#4273bd;box-shadow:0 1px 4px rgba(0,0,0,.10)}
.panel{background:#fff;border-radius:14px;padding:22px;box-shadow:0 2px 10px rgba(0,0,0,.06)}
.panel h2{font-size:15px;margin-bottom:4px;color:#1e293b}
.panel p{font-size:13px;color:#94a3b8;margin-bottom:16px;line-height:1.5}
textarea{width:100%;font-family:'Menlo','Monaco',monospace;font-size:12px;padding:13px;border:1.5px solid #e2e8f0;border-radius:8px;resize:vertical;line-height:1.6;color:#334155;outline:none;transition:border .15s}
textarea:focus{border-color:#4273bd}
.btns{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}
.btn{padding:11px 22px;border:none;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer;transition:background .15s}
.btn-save{background:#4273bd;color:#fff}.btn-save:hover{background:#2f5ca0}
.btn-reset{background:#e2e8f0;color:#555}.btn-reset:hover{background:#cbd5e1}
.btn-apply{background:#16a34a;color:#fff;font-size:13px;padding:8px 16px}.btn-apply:hover{background:#15803d}
.msg{padding:12px 16px;border-radius:8px;margin-bottom:18px;font-size:14px;display:flex;align-items:center;gap:8px}
.msg-ok{background:#dcfce7;color:#166534;border-left:4px solid #22c55e}
.msg-err{background:#fee2e2;color:#991b1b;border-left:4px solid #ef4444}
.loader{color:#94a3b8;font-size:13px;text-align:center;padding:28px 0}
.tag{display:inline-block;font-size:11px;padding:2px 8px;border-radius:20px;margin-left:8px;font-weight:600;vertical-align:middle}
.tag-custom{background:#fef9c3;color:#854d0e}
.tag-orig{background:#f0f4f8;color:#64748b}

/* ── Chat ── */
.chat-wrap{display:flex;flex-direction:column;height:calc(100vh - 180px);min-height:400px}
.chat-msgs{flex:1;overflow-y:auto;padding:4px 0 16px;display:flex;flex-direction:column;gap:14px}
.cm{display:flex;gap:10px;align-items:flex-start}
.cm-user{flex-direction:row-reverse}
.cm-bubble{max-width:82%;padding:11px 14px;border-radius:14px;font-size:14px;line-height:1.55;white-space:pre-wrap;word-break:break-word}
.cm-user .cm-bubble{background:#4273bd;color:#fff;border-bottom-right-radius:4px}
.cm-bot .cm-bubble{background:#f1f5f9;color:#1e293b;border-bottom-left-radius:4px}
.cm-avatar{width:30px;height:30px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:15px;flex-shrink:0;margin-top:2px}
.cm-user .cm-avatar{background:#dbeafe}
.cm-bot .cm-avatar{background:#f0fdf4}
.suggestion{margin-top:10px;background:#fff;border:1.5px solid #e2e8f0;border-radius:10px;overflow:hidden}
.suggestion-header{padding:10px 14px;background:#f8fafc;font-size:12px;font-weight:700;color:#475569;display:flex;align-items:center;justify-content:space-between;gap:10px}
.suggestion-preview{padding:10px 14px;font-family:monospace;font-size:11px;color:#64748b;max-height:120px;overflow:hidden;white-space:pre;line-height:1.5;border-top:1px solid #e2e8f0}
.chat-input-area{display:flex;gap:8px;align-items:flex-end;padding-top:12px;border-top:1px solid #e2e8f0;margin-top:8px}
.chat-input-area textarea{margin:0;resize:none;font-family:inherit;font-size:14px;rows:3;flex:1;max-height:120px;border-radius:10px}
.btn-send{background:#4273bd;color:#fff;border:none;border-radius:10px;padding:11px 18px;font-size:14px;font-weight:700;cursor:pointer;flex-shrink:0;align-self:flex-end}
.btn-send:hover{background:#2f5ca0}
.btn-send:disabled{background:#94a3b8;cursor:default}
.typing{display:flex;gap:5px;padding:12px 14px;align-items:center}
.typing span{width:7px;height:7px;background:#94a3b8;border-radius:50%;animation:bounce .9s infinite}
.typing span:nth-child(2){animation-delay:.15s}
.typing span:nth-child(3){animation-delay:.3s}
@keyframes bounce{0%,60%,100%{transform:translateY(0)}30%{transform:translateY(-6px)}}

@media(max-width:600px){
  .wrap{padding:12px}
  textarea{font-size:11px}
  .btn{padding:10px 16px;font-size:13px}
  .tab{font-size:12px;padding:9px 3px}
  .chat-wrap{height:calc(100vh - 160px)}
}
</style>
</head>
<body>
<div class="topbar">
  <span style="font-size:20px">🍷</span>
  <h1>Beheerpaneel</h1>
  <span class="badge">Proef Griekenland</span>
</div>
<div class="wrap">
  ${message}
  <div class="tabs">
    <button class="tab ${activeTab === 'ai'   ? 'on' : ''}" onclick="showTab('ai')">🤖 AI-instructies</button>
    <button class="tab ${activeTab === 'widget'? 'on' : ''}" onclick="showTab('widget')">🎨 Widget${hasCustomWidget ? ' <span class="tag tag-custom">✎</span>' : ''}</button>
    <button class="tab ${activeTab === 'chat'  ? 'on' : ''}" onclick="showTab('chat')">💬 Assistent</button>
    <button class="tab ${activeTab === 'stats' ? 'on' : ''}" onclick="showTab('stats')">📊 Statistieken</button>
  </div>

  <!-- ── Tab: AI ── -->
  <div id="pane-ai" ${activeTab !== 'ai' ? 'style="display:none"' : ''}>
    <div class="panel">
      <h2>AI-instructies</h2>
      <p>Bepaalt hoe de sommelier praat, welke wijnvaktaal hij gebruikt en hoe hij wijnen beschrijft.<br>
         Wijzigingen zijn <strong>direct actief</strong> en <strong>permanent opgeslagen</strong>.<br>
         Tip: gebruik de <strong>💬 Assistent</strong> tab om wijzigingen te laten voorstellen.</p>
      <form method="POST" action="/beheer?pw=${pwEnc}">
        <input type="hidden" name="tab" value="prompt">
        <textarea name="prompt" rows="22">${promptEscaped}</textarea>
        <div class="btns">
          <button class="btn btn-save" type="submit" name="action" value="save">💾 Opslaan</button>
          <button class="btn btn-reset" type="submit" name="action" value="reset" onclick="return confirm('Standaard prompt herstellen?')">↺ Herstel standaard</button>
        </div>
      </form>
    </div>
  </div>

  <!-- ── Tab: Widget ── -->
  <div id="pane-widget" ${activeTab !== 'widget' ? 'style="display:none"' : ''}>
    <div class="panel">
      <h2>Widget HTML/CSS/JS${hasCustomWidget ? ' <span class="tag tag-custom">aangepaste versie actief</span>' : ' <span class="tag tag-orig">origineel</span>'}</h2>
      <p>De volledige broncode van het chatvenster. Pas teksten, kleuren, stappen en gedrag aan.<br>
         Wijzigingen zijn <strong>direct actief</strong> en <strong>permanent opgeslagen</strong>.<br>
         Tip: gebruik de <strong>💬 Assistent</strong> tab om wijzigingen te laten voorstellen.</p>
      <form method="POST" action="/beheer?pw=${pwEnc}" id="wf">
        <input type="hidden" name="tab" value="widget">
        <div id="wload" class="loader">⏳ Widget-code laden…</div>
        <textarea name="widgethtml" id="wta" rows="32" style="display:none"></textarea>
        <div id="wbtns" class="btns" style="display:none">
          <button class="btn btn-save" type="submit" name="action" value="save">💾 Opslaan</button>
          <button class="btn btn-reset" type="submit" name="action" value="reset" onclick="return confirm('Terug naar de originele widget?')">↺ Herstel origineel</button>
        </div>
      </form>
    </div>
  </div>

  <!-- ── Tab: Assistent ── -->
  <div id="pane-chat" ${activeTab !== 'chat' ? 'style="display:none"' : ''}>
    <div class="panel chat-wrap">
      <div id="chat-msgs" class="chat-msgs">
        <div class="cm cm-bot">
          <div class="cm-avatar">🍷</div>
          <div class="cm-bubble">Hoi! Ik ben de beheerassistent. Vertel me wat je wil aanpassen aan de sommelier of de widget — ik stel de wijziging voor en jij klikt op <strong>Toepassen</strong>.<br><br>Voorbeelden:<br>• "Maak de toon wat informeler"<br>• "Voeg een vraag toe over biologische wijn"<br>• "Verander de knoptekst op stap 2"<br>• "Maak de achtergrondkleur iets warmer"</div>
        </div>
      </div>
      <div class="chat-input-area">
        <textarea id="chat-in" placeholder="Wat wil je aanpassen?" rows="2" onkeydown="if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();sendChat()}"></textarea>
        <button class="btn-send" id="chat-send" onclick="sendChat()">↑</button>
      </div>
    </div>
  </div>

  <!-- ── Tab: Statistieken ── -->
  <div id="pane-stats" ${activeTab !== 'stats' ? 'style="display:none"' : ''}>
    <div class="panel">
      <h2>Statistieken</h2>
      <p>Overzicht van gesprekken met de sommelier. Wordt automatisch bijgehouden.</p>
      <div id="stats-content" class="loader">⏳ Laden…</div>
    </div>
  </div>

</div>
<script>
const PW='${pwEnc}';
let wLoaded=false;
const TABS=['ai','widget','chat','stats'];

function showTab(t){
  TABS.forEach(id=>{
    document.getElementById('pane-'+id).style.display=id===t?'':'none';
  });
  document.querySelectorAll('.tab').forEach((b,i)=>b.classList.toggle('on',TABS[i]===t));
  if(t==='widget'&&!wLoaded)loadWidget();
  if(t==='chat')document.getElementById('chat-in').focus();
  if(t==='stats')loadStats();
}

function loadWidget(){
  fetch('/beheer/widget-source?pw='+PW)
    .then(r=>{if(!r.ok)throw new Error(r.status);return r.text();})
    .then(html=>{
      document.getElementById('wta').value=html;
      document.getElementById('wta').style.display='';
      document.getElementById('wbtns').style.display='';
      document.getElementById('wload').style.display='none';
      wLoaded=true;
    })
    .catch(e=>{document.getElementById('wload').textContent='❌ Laden mislukt: '+e.message;});
}
${activeTab === 'widget' ? 'loadWidget();' : ''}
${activeTab === 'stats'  ? 'loadStats();'  : ''}

let statsLoaded=false;
function loadStats(){
  if(statsLoaded)return;
  statsLoaded=true;
  fetch('/beheer/stats-data?pw='+PW)
    .then(r=>r.json())
    .then(d=>{
      const el=document.getElementById('stats-content');
      if(!d||d.error){el.textContent='❌ '+(d?.error||'Laden mislukt');return;}
      el.innerHTML=renderStats(d);
    })
    .catch(e=>{document.getElementById('stats-content').textContent='❌ '+e.message;});
}
function bar(val,max,color='#4273bd'){
  const pct=max>0?Math.round(val/max*100):0;
  return \`<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
    <div style="flex:1;background:#e2e8f0;border-radius:4px;height:14px;overflow:hidden">
      <div style="width:\${pct}%;background:\${color};height:100%;border-radius:4px;transition:width .3s"></div>
    </div>
    <span style="font-size:12px;color:#64748b;min-width:28px;text-align:right">\${val}</span>
  </div>\`;
}
function topRows(obj,color){
  const sorted=Object.entries(obj).sort((a,b)=>b[1]-a[1]).slice(0,6);
  const max=sorted[0]?.[1]||1;
  return sorted.map(([k,v])=>\`<div style="margin-bottom:10px"><div style="font-size:13px;margin-bottom:3px">\${k}</div>\${bar(v,max,color)}</div>\`).join('');
}
function renderStats(d){
  const wineRows=Object.values(d.wines||{}).sort((a,b)=>b.count-a.count).slice(0,8);
  const maxW=wineRows[0]?.count||1;
  return \`
  <div style="font-size:32px;font-weight:700;color:#4273bd;margin-bottom:4px">\${d.total||0}</div>
  <div style="font-size:13px;color:#94a3b8;margin-bottom:24px">gesprekken totaal</div>
  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:20px;margin-bottom:24px">
    <div><div style="font-weight:700;font-size:13px;margin-bottom:12px;color:#334155">🍷 Wijntypen</div>\${topRows(d.wijntypes,'#4273bd')}</div>
    <div><div style="font-weight:700;font-size:13px;margin-bottom:12px;color:#334155">🕯️ Gelegenheden</div>\${topRows(d.occasions,'#7c3aed')}</div>
    <div><div style="font-weight:700;font-size:13px;margin-bottom:12px;color:#334155">🍽️ Gerechten</div>\${topRows(d.foods,'#b45309')}</div>
    <div><div style="font-weight:700;font-size:13px;margin-bottom:12px;color:#334155">💶 Budget</div>\${topRows(d.budgets,'#059669')}</div>
  </div>
  \${wineRows.length?\`<div style="font-weight:700;font-size:13px;margin-bottom:12px;color:#334155">🏆 Meest aanbevolen</div>
  \${wineRows.map(w=>\`<div style="margin-bottom:10px"><div style="font-size:13px;margin-bottom:3px">\${w.name}</div>\${bar(w.count,maxW,'#dc2626')}</div>\`).join('')}\`:''}
  <div style="margin-top:20px;padding-top:16px;border-top:1px solid #e2e8f0">
    <button class="btn btn-secondary" onclick="statsLoaded=false;loadStats()" style="font-size:13px;padding:8px 16px">↺ Vernieuwen</button>
  </div>\`;
}

/* ── Chat ── */
let chatHistory=[];

function addMsg(role,text){
  const msgs=document.getElementById('chat-msgs');
  const isUser=role==='user';
  const wrap=document.createElement('div');
  wrap.className='cm '+(isUser?'cm-user':'cm-bot');
  wrap.innerHTML=\`<div class="cm-avatar">\${isUser?'👤':'🍷'}</div><div class="cm-bubble">\${esc(text)}</div>\`;
  msgs.appendChild(wrap);
  msgs.scrollTop=msgs.scrollHeight;
  return wrap;
}

function addTyping(){
  const msgs=document.getElementById('chat-msgs');
  const wrap=document.createElement('div');
  wrap.className='cm cm-bot';
  wrap.id='typing-ind';
  wrap.innerHTML='<div class="cm-avatar">🍷</div><div class="cm-bubble"><div class="typing"><span></span><span></span><span></span></div></div>';
  msgs.appendChild(wrap);
  msgs.scrollTop=msgs.scrollHeight;
}

function addSuggestion(parent, suggestion){
  const labels={'prompt':'🤖 AI-instructies','widget':'🎨 Widget HTML'};
  const el=document.createElement('div');
  el.className='suggestion';
  const preview=suggestion.content.slice(0,300).replace(/</g,'&lt;').replace(/>/g,'&gt;');
  el.innerHTML=\`
    <div class="suggestion-header">
      <span>\${labels[suggestion.type]||suggestion.type} — voorstel klaar</span>
      <button class="btn btn-apply" onclick="applySuggestion(this,\${JSON.stringify(suggestion).replace(/'/g,'&#39;')})">✓ Toepassen</button>
    </div>
    <div class="suggestion-preview">\${preview}\${suggestion.content.length>300?'\\n…':''}</div>\`;
  parent.querySelector('.cm-bubble').appendChild(el);
}

function applySuggestion(btn, suggestion){
  btn.disabled=true;
  btn.textContent='⏳ Bezig…';
  fetch('/beheer/apply',{
    method:'POST',
    headers:{'Content-Type':'application/json','x-beheer-pw':PW},
    body:JSON.stringify({type:suggestion.type,content:suggestion.content})
  })
  .then(r=>r.json())
  .then(d=>{
    if(d.ok){
      btn.textContent='✅ Toegepast!';
      btn.style.background='#15803d';
      // Update live textarea als die open staat
      if(suggestion.type==='prompt'){
        const ta=document.querySelector('#pane-ai textarea[name=prompt]');
        if(ta)ta.value=suggestion.content;
      } else if(suggestion.type==='widget'&&wLoaded){
        document.getElementById('wta').value=suggestion.content;
      }
    } else {
      btn.textContent='❌ Mislukt';btn.disabled=false;
    }
  })
  .catch(()=>{btn.textContent='❌ Fout';btn.disabled=false;});
}

function esc(t){return t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}

async function sendChat(){
  const inp=document.getElementById('chat-in');
  const msg=inp.value.trim();
  if(!msg)return;
  const btn=document.getElementById('chat-send');
  inp.value='';btn.disabled=true;
  addMsg('user',msg);
  addTyping();
  chatHistory.push({role:'user',content:msg});
  try{
    const ctrl=new AbortController();
    const timer=setTimeout(()=>ctrl.abort(),55000); // 55s timeout
    const r=await fetch('/beheer/chat',{
      method:'POST',
      headers:{'Content-Type':'application/json','x-beheer-pw':PW},
      body:JSON.stringify({message:msg,history:chatHistory.slice(-10)}),
      signal:ctrl.signal
    });
    clearTimeout(timer);
    const d=await r.json();
    document.getElementById('typing-ind')?.remove();
    if(d.error){addMsg('bot','❌ Fout: '+d.error);}
    else{
      const botWrap=addMsg('bot',d.reply);
      chatHistory.push({role:'assistant',content:d.reply});
      (d.suggestions||[]).forEach(s=>addSuggestion(botWrap,s));
    }
  }catch(e){
    document.getElementById('typing-ind')?.remove();
    if(e.name==='AbortError'){
      addMsg('bot','⏱️ Time-out — de assistent had te veel context. Probeer een kortere of specifiekere vraag.');
    } else {
      addMsg('bot','❌ Verbindingsfout: '+e.message);
    }
  }
  btn.disabled=false;
  inp.focus();
}
</script>
</body></html>`;
}

// GET /beheer — admin panel
app.get('/beheer', (req, res) => {
  const pw = req.query.pw || req.headers['x-beheer-pw'];
  if (pw !== BEHEER_PASSWORD) return res.send(loginHtml());
  res.send(beheerHtml({ pw, activeTab: req.query.tab || 'ai' }));
});

// GET /beheer/widget-source — geeft raw widget.html terug (voor lazy loading)
app.get('/beheer/widget-source', (req, res) => {
  const pw = req.query.pw || req.headers['x-beheer-pw'];
  if (pw !== BEHEER_PASSWORD) return res.status(403).send('Geen toegang');
  try {
    res.type('text/plain; charset=utf-8').send(loadWidgetHtml());
  } catch (err) {
    res.status(500).send('Fout: ' + err.message);
  }
});

// GET /beheer/stats-data — statistieken als JSON
app.get('/beheer/stats-data', (req, res) => {
  const pw = req.query.pw || req.headers['x-beheer-pw'];
  if (pw !== BEHEER_PASSWORD) return res.status(403).json({ error: 'Geen toegang' });
  res.json(stats);
});

// POST /beheer/chat — assistent in beheerpaneel
app.post('/beheer/chat', express.json({ limit: '2mb' }), async (req, res) => {
  const pw = req.headers['x-beheer-pw'] || req.body.pw;
  if (pw !== BEHEER_PASSWORD) return res.status(403).json({ error: 'Geen toegang' });

  const { message, history = [] } = req.body;
  if (!message) return res.status(400).json({ error: 'Bericht ontbreekt' });

  const currentPrompt = customSystemPrompt || DEFAULT_SYSTEM_PROMPT;

  // Stuur de widget-code alleen mee als de vraag daar écht over gaat
  const widgetKeywords = /widget|html|css|js|javascript|code|kleur|color|knop|button|font|padding|margin|stijl|layout|design|animat|css|icoon|icon|achtergrond|background|tekst|text|border|shadow|radius|flex|grid|mobile|mobiel|responsive|pixel|px|rem|em|opacity|display|position|overflow|style|script|div|span|class|#|\.s-/i;
  const needsWidget = widgetKeywords.test(message) || history.some(m => m.role === 'user' && widgetKeywords.test(m.content));

  let widgetHtml = '';
  if (needsWidget) {
    try { widgetHtml = loadWidgetHtml(); } catch (_) {}
  }

  const systemMsg = `Je bent een beheerassistent voor de Proef Griekenland sommelier widget. Je helpt de beheerder bij het aanpassen van de AI-instructies en de widget-interface.

HUIDIGE AI-INSTRUCTIES (system prompt):
---
${currentPrompt}
---
${needsWidget ? `\nVOLLEDIGE WIDGET HTML/CSS/JS:\n---\n${widgetHtml}\n---\n` : ''}
Regels:
- Antwoord altijd in het Nederlands, vriendelijk en bondig
- Als je de AI-instructies aanpast: geef de VOLLEDIGE nieuwe prompt tussen <PROMPT> en </PROMPT> tags
- Als je de widget aanpast: geef de VOLLEDIGE nieuwe widget HTML tussen <WIDGET> en </WIDGET> tags
- Bij widget-aanpassingen: geef ALTIJD het complete bestand terug, niet alleen het gewijzigde stukje
- Leg in 1-2 zinnen uit wat je hebt veranderd — BUITEN de tags
- Stel nooit beide tegelijk voor, tenzij expliciet gevraagd
- Als je alleen uitleg geeft zonder aanpassing, is dat ook prima`;

  try {
    const response = await anthropic.messages.create({
      model:      'claude-sonnet-4-5-20250929', // Sonnet voor betrouwbare code-edits
      max_tokens: 16000,
      system:     systemMsg,
      messages:   [
        ...history.map(m => ({ role: m.role, content: m.content })),
        { role: 'user', content: message },
      ],
    });

    const raw = response.content[0].text;

    // Haal suggesties eruit
    const suggestions = [];
    const promptMatch = raw.match(/<PROMPT>([\s\S]*?)<\/PROMPT>/);
    const widgetMatch = raw.match(/<WIDGET>([\s\S]*?)<\/WIDGET>/);
    if (promptMatch) suggestions.push({ type: 'prompt', content: promptMatch[1].trim() });
    if (widgetMatch) suggestions.push({ type: 'widget', content: widgetMatch[1].trim() });

    // Verwijder tags uit de zichtbare reply
    const reply = raw
      .replace(/<PROMPT>[\s\S]*?<\/PROMPT>/g, '')
      .replace(/<WIDGET>[\s\S]*?<\/WIDGET>/g, '')
      .trim();

    console.log(`💬 Beheer chat: "${message.slice(0,60)}" → ${suggestions.length} suggesties`);
    res.json({ reply, suggestions });
  } catch (err) {
    console.error('Chat fout:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /beheer/apply — sla suggestie van assistent direct op
app.post('/beheer/apply', express.json({ limit: '4mb' }), (req, res) => {
  const pw = req.headers['x-beheer-pw'] || req.body.pw;
  if (pw !== BEHEER_PASSWORD) return res.status(403).json({ error: 'Geen toegang' });

  const { type, content } = req.body;
  if (!content) return res.status(400).json({ error: 'Inhoud ontbreekt' });

  if (type === 'prompt') {
    customSystemPrompt = content;
    saveSettings();
    console.log('✏️  AI-instructies toegepast via assistent');
    return res.json({ ok: true });
  }
  if (type === 'widget') {
    saveWidgetHtml(content);
    console.log('🎨 Widget toegepast via assistent');
    return res.json({ ok: true });
  }
  res.status(400).json({ error: 'Onbekend type: ' + type });
});

// POST /beheer — opslaan
app.post('/beheer', express.urlencoded({ extended: true, limit: '4mb' }), (req, res) => {
  const pw = req.query.pw || req.body.pw || req.headers['x-beheer-pw'];
  if (pw !== BEHEER_PASSWORD) return res.status(403).send('Geen toegang');

  const { tab, action } = req.body;

  // ── System prompt ──
  if (tab === 'prompt') {
    if (action === 'reset') {
      customSystemPrompt = null;
      saveSettings();
      console.log('🔄 System prompt hersteld naar standaard');
      return res.send(beheerHtml({ pw, activeTab: 'ai',
        message: '<div class="msg msg-ok">✅ Prompt hersteld naar standaard.</div>' }));
    }
    const nieuw = (req.body.prompt || '').trim();
    if (!nieuw) return res.send(beheerHtml({ pw, activeTab: 'ai',
      message: '<div class="msg msg-err">❌ Prompt mag niet leeg zijn.</div>' }));
    customSystemPrompt = nieuw;
    saveSettings();
    console.log('✏️  System prompt bijgewerkt via beheerpaneel');
    return res.send(beheerHtml({ pw, activeTab: 'ai',
      message: '<div class="msg msg-ok">✅ AI-instructies opgeslagen en direct actief.</div>' }));
  }

  // ── Widget HTML ──
  if (tab === 'widget') {
    if (action === 'reset') {
      resetWidgetHtml();
      console.log('🔄 Widget hersteld naar origineel');
      return res.send(beheerHtml({ pw, activeTab: 'widget',
        message: '<div class="msg msg-ok">✅ Widget hersteld naar origineel.</div>' }));
    }
    const html = (req.body.widgethtml || '').trim();
    if (!html) return res.send(beheerHtml({ pw, activeTab: 'widget',
      message: '<div class="msg msg-err">❌ Widget-code mag niet leeg zijn.</div>' }));
    saveWidgetHtml(html);
    console.log('🎨 Widget.html bijgewerkt via beheerpaneel');
    return res.send(beheerHtml({ pw, activeTab: 'widget',
      message: '<div class="msg msg-ok">✅ Widget opgeslagen en direct actief.</div>' }));
  }

  res.send(beheerHtml({ pw, message: '<div class="msg msg-err">❌ Onbekende tab.</div>' }));
});

// Handmatig endpoint: POST /vivino-refresh
app.post('/vivino-refresh', async (_req, res) => {
  const result = await refreshVivinoScores();
  res.json(result);
});

// Automatisch: elke nacht om 03:00
function scheduleNightlyRefresh() {
  const now   = new Date();
  const next  = new Date();
  next.setHours(3, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  const delay = next - now;
  console.log(`⏰ Volgende Vivino refresh: ${next.toLocaleString('nl-NL')}`);
  setTimeout(() => {
    refreshVivinoScores();
    setInterval(refreshVivinoScores, 24 * 60 * 60 * 1000); // daarna elke 24u
  }, delay);
}

loadSettings(); // laad opgeslagen instellingen uit Railway Volume
loadStats();    // laad statistieken

app.listen(port, () => {
  console.log(`Sommelier proxy draait op http://localhost:${port}`);
  console.log(`Endpoint: POST http://localhost:${port}/advies`);
  console.log(`Beheerpaneel: http://localhost:${port}/beheer`);
  scheduleNightlyRefresh();
});

/* ════════════════════════════════════════════════════════
   Helpers
════════════════════════════════════════════════════════ */

/**
 * Haal Vivino-IDs op uit meerdere invoerformaten:
 *  - Volledige widget-HTML  → data-vivino-vintage-id + /w/{id}
 *  - Vivino-URL             → /w/{wine_id}
 *  - Los getal              → behandel als vintageId
 */
function parseVivinoIds(input) {
  if (!input) return { vintageId: null, wineId: null };
  const s = input.trim();

  // Widget-HTML: data-vivino-vintage-id="12345"
  const vintageHtmlMatch = s.match(/data-vivino-vintage-id="(\d+)"/);
  // URL of HTML: /w/12345
  const wineUrlMatch = s.match(/\/w\/(\d+)/);
  // Los getal
  const bareNumberMatch = /^\d+$/.test(s) ? s : null;

  return {
    vintageId: vintageHtmlMatch ? vintageHtmlMatch[1] : (bareNumberMatch || null),
    wineId:    wineUrlMatch    ? wineUrlMatch[1]    : null,
  };
}
function getSeizoensHint() {
  const m = new Date().getMonth(); // 0 = jan
  if (m >= 2 && m <= 4) return 'Seizoen: lente — frisse witte wijnen en rosé zijn populair.';
  if (m >= 5 && m <= 7) return 'Seizoen: zomer — lichte gekoelde wijnen, rosé en bubbels passen perfect bij warm weer.';
  if (m >= 8 && m <= 10) return 'Seizoen: herfst — rijkere rode wijnen en complexe whites passen bij het seizoen.';
  return 'Seizoen: winter — volle rode wijnen en stevige wijnen zijn nu extra passend.';
}

function sweetnessWord(v) {
  if (v <= 3) return 'droog';
  if (v <= 5) return 'halfdroog';
  if (v <= 7) return 'halfzoet';
  return 'zoet';
}
function bodyWord(v) {
  if (v <= 2) return 'licht';
  if (v <= 4) return 'medium-licht';
  if (v <= 6) return 'medium';
  if (v <= 8) return 'medium-vol';
  return 'vol & krachtig';
}
function tanninWord(v) {
  if (v <= 3) return 'zacht & fris';
  if (v <= 5) return 'licht tanninrijk';
  if (v <= 7) return 'stevig tanninrijk';
  return 'robuust & krachtig';
}

/* ════════════════════════════════════════════════════════
   Demo-assortiment (actief als WooCommerce niet geconfigureerd is)
════════════════════════════════════════════════════════ */
const DEMO_WINES = [
  {
    id: 1, name: 'Domaine Sigalas Assyrtiko Santorini', price: '24.95',
    url: '#', add_to_cart_url: '#',
    attributes: { druivenras: 'Assyrtiko', regio: 'Santorini', kleur: 'Wit', smaakprofiel: 'Droog, mineraal, citrus, hoge zuurgraad' },
    tags: ['droog', 'mineraal', 'wit', 'Santorini'],
    short_description: 'Iconische witte wijn van het vulkanische Santorini. Fris, zoutig en complex.',
  },
  {
    id: 2, name: 'Kir-Yianni Xinomavro Naoussa', price: '18.50',
    url: '#', add_to_cart_url: '#',
    attributes: { druivenras: 'Xinomavro', regio: 'Naoussa, Noord-Griekenland', kleur: 'Rood', smaakprofiel: 'Droog, hoge tannines, kers, tomaat' },
    tags: ['droog', 'tanninrijk', 'rood', 'Naoussa'],
    short_description: 'De "Barolo van Griekenland". Elegant en complex met een lange afdronk.',
  },
  {
    id: 3, name: 'Gaia Wines Moschofilero', price: '14.95',
    url: '#', add_to_cart_url: '#',
    attributes: { druivenras: 'Moschofilero', regio: 'Mantineia, Peloponnesos', kleur: 'Wit', smaakprofiel: 'Droog, bloemig, fris, licht' },
    tags: ['droog', 'fris', 'wit', 'aromatisch'],
    short_description: 'Licht en aromatisch met rozenwater en citrusbloesem. Uitstekend als aperitief.',
  },
  {
    id: 4, name: 'Alpha Estate Malagousia', price: '16.50',
    url: '#', add_to_cart_url: '#',
    attributes: { druivenras: 'Malagousia', regio: 'Florina, Noord-Griekenland', kleur: 'Wit', smaakprofiel: 'Droog, exotisch fruit, jasmijn, vol' },
    tags: ['droog', 'aromatisch', 'vol', 'wit'],
    short_description: 'Bijna uitgestorven druif, herontdekt door Alpha Estate. Exotisch en vol van smaak.',
  },
  {
    id: 5, name: 'Boutari Naoussa Xinomavro Rosé', price: '13.95',
    url: '#', add_to_cart_url: '#',
    attributes: { druivenras: 'Xinomavro', regio: 'Naoussa', kleur: 'Rosé', smaakprofiel: 'Droog, aardbei, granaatappel, fris' },
    tags: ['droog', 'rosé', 'fris', 'zomer'],
    short_description: 'Levendige droge rosé met rood fruit. Perfect voor de zomer.',
  },
  {
    id: 6, name: 'Tsantali Rapsani Reserve', price: '19.95',
    url: '#', add_to_cart_url: '#',
    attributes: { druivenras: 'Xinomavro, Krassato, Stavroto', regio: 'Rapsani, Thessalië', kleur: 'Rood', smaakprofiel: 'Droog, kruiden, donker fruit, zijdezacht' },
    tags: ['droog', 'rood', 'krachtig', 'Olympus'],
    short_description: 'Gebotteld aan de voet van de Olympus. Drie inheemse druiven in perfecte harmonie.',
  },
];
