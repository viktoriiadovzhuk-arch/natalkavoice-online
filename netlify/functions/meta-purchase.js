// Netlify Function: подія Purchase для Meta лише за справжню оплату
// POST /.netlify/functions/meta-purchase  { invoiceId, source_url, user_agent, fbc, fbp }
//
// Сторінка подяки більше не шле Purchase сама. Вона питає цю функцію:
// функція перевіряє рахунок у Monobank і, якщо він оплачений, шле Purchase
// у Conversions API обох пікселів. Один рахунок = одна покупка: повторні
// відкриття сторінки, перезавантаження й невдалі оплати подію не дублюють.

const crypto = require("crypto");
const capi1 = require("./meta-capi");
const capi2 = require("./meta-capi-2");

const PIXELS = [capi1, capi2];
const STORE = "meta-purchases";
// Рахунки базового курсу: 899 грн (/ads), 799 грн (/funnel)
const BASE_AMOUNTS = [89900, 79900];

const json = (statusCode, body) => ({
  statusCode,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  body: JSON.stringify(body),
});

const sha256 = (v) => crypto.createHash("sha256").update(String(v).trim().toLowerCase()).digest("hex");

function openStore(event) {
  const { connectLambda, getStore } = require("@netlify/blobs");
  connectLambda(event);
  return getStore(STORE);
}

async function sendToPixel({ PIXEL_ID, ACCESS_TOKEN }, eventData) {
  const res = await fetch(`https://graph.facebook.com/v21.0/${PIXEL_ID}/events?access_token=${ACCESS_TOKEN}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: [eventData] }),
  });
  const result = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`pixel ${PIXEL_ID}: ${JSON.stringify(result)}`);
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method Not Allowed" });

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return json(400, { error: "Invalid JSON" });
  }
  const invoiceId = typeof body.invoiceId === "string" ? body.invoiceId.trim() : "";
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(invoiceId)) return json(400, { error: "invoiceId required" });

  const MONO_TOKEN = process.env.MONO_TOKEN || "mmxgPCuhuk3xWuKoPwJK7OA";
  let inv;
  try {
    const r = await fetch(
      `https://api.monobank.ua/api/merchant/invoice/status?invoiceId=${encodeURIComponent(invoiceId)}`,
      { headers: { "X-Token": MONO_TOKEN } }
    );
    inv = await r.json();
    if (!r.ok) return json(200, { status: "unknown" });
  } catch (err) {
    console.error("meta-purchase: Monobank status failed:", err.message);
    return json(200, { status: "unknown", retry: true });
  }

  // Оплата ще обробляється: сторінка спитає ще раз
  if (inv.status === "processing" || inv.status === "created") {
    return json(200, { status: inv.status, retry: true });
  }
  if (inv.status !== "success") return json(200, { status: inv.status || "unknown" });
  // Оплачено, але не базовий курс (напр. PRO): тут Purchase не шлемо
  if (!BASE_AMOUNTS.includes(inv.amount)) return json(200, { status: "other_product" });

  const value = (inv.finalAmount || inv.amount) / 100;
  const eventId = `pur_${invoiceId}`;
  const reply = { status: "success", eventId, value };

  // Сервером шлемо лише раз на рахунок
  let store;
  try {
    store = openStore(event);
    if (await store.get(invoiceId)) return json(200, reply);
  } catch (err) {
    console.error("meta-purchase: store unavailable:", err.message);
  }

  const user_data = {};
  if (inv.reference && inv.reference.includes("@")) user_data.em = [sha256(inv.reference)];
  if (typeof body.fbc === "string" && body.fbc) user_data.fbc = body.fbc;
  if (typeof body.fbp === "string" && body.fbp) user_data.fbp = body.fbp;
  if (typeof body.user_agent === "string") user_data.client_user_agent = body.user_agent.slice(0, 500);
  const ip = event.headers["x-nf-client-connection-ip"] || event.headers["x-forwarded-for"]?.split(",")[0]?.trim();
  if (ip) user_data.client_ip_address = ip;

  const eventData = {
    event_name: "Purchase",
    event_id: eventId,
    event_time: Math.floor(Date.now() / 1000),
    action_source: "website",
    event_source_url: typeof body.source_url === "string" ? body.source_url.slice(0, 500) : undefined,
    user_data,
    custom_data: { currency: "UAH", value: String(value), order_id: invoiceId },
  };

  const results = await Promise.allSettled(PIXELS.map((p) => sendToPixel(p, eventData)));
  results.forEach((r) => r.status === "rejected" && console.error("meta-purchase:", r.reason.message));
  console.log(`meta-purchase: invoice=${invoiceId} value=${value} sent=${results.filter((r) => r.status === "fulfilled").length}/2`);

  if (store && results.some((r) => r.status === "fulfilled")) {
    try {
      await store.setJSON(invoiceId, { at: new Date().toISOString(), value });
    } catch (err) {
      console.error("meta-purchase: store write failed:", err.message);
    }
  }
  return json(200, reply);
};
