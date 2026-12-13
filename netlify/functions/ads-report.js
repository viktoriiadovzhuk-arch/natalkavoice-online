// Netlify Function: щоденні заявки, продажі та ОТО для таблиці реклами
// GET /.netlify/functions/ads-report?from=2026-12-07&to=2026-12-13
// Заголовок: X-Report-Key: <REPORT_KEY зі змінних Netlify>
//
// Заявки беремо з Netlify Blobs, оплати з виписки Monobank.
// У відповіді лише підсумки по днях, без email і даних карток.

const crypto = require("crypto");
const { kyivDay, openStore } = require("../lib/leads");

const DAY = 86400000;
const MAX_DAYS = 31;
const BASE_AMOUNTS = [89900, 79900]; // «Голос на мільйон»: нова і стара ціна
const OTO_AMOUNTS = [34900];         // PRO після покупки

const json = (statusCode, body) => ({
  statusCode,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  body: JSON.stringify(body),
});

function keyMatches(given, expected) {
  const h = (s) => crypto.createHash("sha256").update(String(s)).digest();
  return crypto.timingSafeEqual(h(given), h(expected));
}

function parseDay(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return !isNaN(d) && d.toISOString().slice(0, 10) === s ? d.getTime() : null;
}

async function readLeads(event, days) {
  const store = openStore(event);
  const out = [];
  for (const day of days) {
    const { blobs } = await store.list({ prefix: `${day}/` });
    for (let i = 0; i < blobs.length; i += 25) {
      const part = await Promise.all(blobs.slice(i, i + 25).map(async (b) => {
        const lead = await store.get(b.key, { type: "json" });
        return lead && { ...lead, day, invoiceId: b.key.slice(day.length + 1) };
      }));
      out.push(...part.filter(Boolean));
    }
  }
  return out;
}

async function readPayments(token, fromMs, toMs) {
  // Запас у добу з обох боків, точний день рахуємо за Києвом
  const from = Math.floor((fromMs - DAY) / 1000);
  const to = Math.min(Math.floor((toMs + 2 * DAY) / 1000), Math.floor(Date.now() / 1000));
  const byId = new Map();
  // Частинами по 7 днів, щоб не впертися в обмеження довжини періоду
  for (let a = from; a < to; a += 7 * 86400) {
    const b = Math.min(a + 7 * 86400, to);
    const res = await fetch(`https://api.monobank.ua/api/merchant/statement?from=${a}&to=${b}`, {
      headers: { "X-Token": token },
    });
    if (!res.ok) throw new Error(`Monobank statement: HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data.list)) throw new Error("Monobank statement: unexpected response");
    for (const p of data.list) byId.set(p.invoiceId, p);
  }
  return [...byId.values()];
}

exports.handler = async (event) => {
  if (event.httpMethod !== "GET") return json(405, { error: "Method Not Allowed" });

  const { REPORT_KEY, MONO_TOKEN } = process.env;
  if (!REPORT_KEY || !MONO_TOKEN) return json(503, { error: "REPORT_KEY or MONO_TOKEN is not set" });
  if (!keyMatches(event.headers["x-report-key"] || "", REPORT_KEY)) return json(401, { error: "Unauthorized" });

  const q = event.queryStringParameters || {};
  const fromMs = parseDay(q.from);
  const toMs = parseDay(q.to);
  if (fromMs === null || toMs === null || toMs < fromMs || (toMs - fromMs) / DAY >= MAX_DAYS) {
    return json(400, { error: `from and to must be YYYY-MM-DD, at most ${MAX_DAYS} days` });
  }

  const days = {};
  for (let t = fromMs; t <= toMs; t += DAY) {
    days[new Date(t).toISOString().slice(0, 10)] = {
      leads: 0, sales: 0, salesUah: 0, oto: 0, otoUah: 0, refundsUah: 0, otherPayments: 0, otherUah: 0,
    };
  }

  try {
    const [leads, payments] = await Promise.all([
      readLeads(event, Object.keys(days)),
      readPayments(MONO_TOKEN, fromMs, toMs),
    ]);

    // Лід = унікальна людина за день, яка перейшла до оплати базового курсу
    const people = {};
    const leadByInvoice = new Map();
    for (const l of leads) {
      leadByInvoice.set(l.invoiceId, l);
      if (l.product === "base") (people[l.day] ||= new Set()).add(l.person);
    }
    for (const [day, set] of Object.entries(people)) days[day].leads = set.size;

    const campaigns = {};
    for (const p of payments) {
      if (p.status !== "success" || p.ccy !== 980) continue;
      const row = days[kyivDay(new Date(p.date))];
      if (!row) continue;
      const uah = p.amount / 100;
      const isBase = BASE_AMOUNTS.includes(p.amount);
      const isOto = OTO_AMOUNTS.includes(p.amount);
      if (isBase) { row.sales += 1; row.salesUah += uah; }
      else if (isOto) { row.oto += 1; row.otoUah += uah; }
      else { row.otherPayments += 1; row.otherUah += uah; }
      if (isBase || isOto) {
        for (const c of p.cancelList || []) row.refundsUah += c.amount / 100;
      }
      if (isBase) {
        const utm = leadByInvoice.get(p.invoiceId)?.utm || {};
        const name = [utm.utm_source, utm.utm_campaign].filter(Boolean).join(" / ") || "без мітки";
        campaigns[name] = (campaigns[name] || 0) + 1;
      }
    }

    return json(200, { from: q.from, to: q.to, timezone: "Europe/Kyiv", days, salesByCampaign: campaigns });
  } catch (err) {
    console.error("ads-report:", err.message);
    return json(502, { error: err.message });
  }
};
