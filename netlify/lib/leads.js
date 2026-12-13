// Журнал заявок для звіту ефективності реклами.
// Одна заявка (створений рахунок Monobank) = один запис у Netlify Blobs.
// Email у відкритому вигляді не зберігаємо, лише відбиток для підрахунку унікальних людей.

const crypto = require("crypto");

const STORE = "ad-leads";
const WRITE_TIMEOUT_MS = 1500;
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];

// Календарний день за Києвом: 2026-12-14
function kyivDay(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date);
}

function cleanUtm(utm) {
  const out = {};
  if (!utm || typeof utm !== "object") return out;
  for (const k of UTM_KEYS) {
    if (typeof utm[k] === "string" && utm[k]) out[k] = utm[k].slice(0, 200);
  }
  return out;
}

function openStore(event) {
  const { connectLambda, getStore } = require("@netlify/blobs");
  connectLambda(event);
  return getStore(STORE);
}

// Ніколи не кидає помилку і не тримає оплату довше за WRITE_TIMEOUT_MS
async function recordLead(event, { invoiceId, email, product, amount, utm }) {
  let timer;
  try {
    const now = new Date();
    const write = openStore(event).setJSON(`${kyivDay(now)}/${invoiceId}`, {
      at: now.toISOString(),
      person: crypto.createHash("sha256").update(String(email).trim().toLowerCase()).digest("hex").slice(0, 24),
      product: product || "base",
      amount,
      utm: cleanUtm(utm),
    });
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), WRITE_TIMEOUT_MS);
    });
    await Promise.race([write, timeout]);
  } catch (err) {
    console.error("Lead log failed:", err.message);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { kyivDay, openStore, recordLead };
