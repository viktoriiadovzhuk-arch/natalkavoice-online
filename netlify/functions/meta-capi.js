// Netlify Function: Meta Conversions API (CAPI)
// POST /.netlify/functions/meta-capi
//
// Приймає події з клієнта, хешує user_data,
// і відправляє в Facebook Conversions API.
 
const crypto = require("crypto");
const { invoiceStatus, validInvoiceId } = require("../lib/mono");

const BASE_AMOUNTS = [89900, 79900]; // «Голос на мільйон»: 899 і 799 грн
 
const PIXEL_ID = "2104850950366655";
const ACCESS_TOKEN =
  "EAALdBwuTrv0BRFzjH2cNZCT5VgsdLQIZBICkZB7FZAeaaMDyWI7bLRuTffVCEl9XSFWLcCqV0OdFsTPoPOxNAleQZClHfFZCPxPw5hxokoFQPsjpLfDGzyFvHzCtdkjIBlnf57x7yx4IKWatyIrHJXlMG1UABmEcbW3ZAxhUq43sX6r1INny1KvSeOWnGZBLk78ZB8gZDZD";
 
function sha256(value) {
  if (!value) return null;
  return crypto
    .createHash("sha256")
    .update(value.trim().toLowerCase())
    .digest("hex");
}
 
exports.handler = async (event) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json",
  };
 
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 200, headers, body: "" };
  }
 
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }
 
  let body;
  try {
    body = JSON.parse(event.body);
  } catch {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "Invalid JSON" }) };
  }
 
  const {
    event_name,
    event_id,
    email,
    phone,
    value,
    currency,
    source_url,
    user_agent,
    fbc,
    fbp,
    invoice_id,
  } = body;
 
  if (!event_name) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "event_name required" }) };
  }
 
  // Purchase приймаємо лише для рахунку, який Monobank підтвердив як оплачений.
  // Сума й ідентифікатор події беруться з рахунку, а не з браузера.
  const user_data_extra = {};
  let purchaseValue = value;
  let purchaseEventId = event_id;
  if (event_name === "Purchase") {
    if (!validInvoiceId(invoice_id)) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "invoice_id required for Purchase" }) };
    }
    try {
      const inv = await invoiceStatus(invoice_id);
      if (inv.status !== "success" || !BASE_AMOUNTS.includes(inv.amount)) {
        return { statusCode: 409, headers, body: JSON.stringify({ error: "Invoice is not a paid course purchase" }) };
      }
      purchaseValue = inv.amount / 100;
      // Пошта з рахунку: є навіть тоді, коли браузер її не зберіг
      if (!email && typeof inv.reference === "string" && inv.reference.includes("@")) {
        user_data_extra.em = [sha256(inv.reference)];
      }
      purchaseEventId = `pur_${invoice_id}`;
    } catch (err) {
      console.error("Meta CAPI: invoice check failed:", err.message);
      return { statusCode: 502, headers, body: JSON.stringify({ error: "Invoice check failed" }) };
    }
  }

  const user_data = {};
  if (email) user_data.em = [sha256(email)];
  if (phone) user_data.ph = [sha256(phone)];
  if (fbc) user_data.fbc = fbc;
  if (fbp) user_data.fbp = fbp;
  if (user_agent) user_data.client_user_agent = user_agent;
  Object.assign(user_data, user_data_extra);
  // Стабільний анонімний ідентифікатор відвідувача для зіставлення подій
  if (fbp) user_data.external_id = [sha256(fbp)];
 
  const clientIp =
    event.headers["x-nf-client-connection-ip"] ||
    event.headers["client-ip"] ||
    event.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
    null;
  if (clientIp) user_data.client_ip_address = clientIp;
 
  const eventData = {
    event_name: event_name,
    event_time: Math.floor(Date.now() / 1000),
    action_source: "website",
    user_data: user_data,
  };
 
  if (purchaseEventId) eventData.event_id = purchaseEventId;
  if (source_url) eventData.event_source_url = source_url;
 
  if (purchaseValue || currency) {
    eventData.custom_data = {};
    if (currency) eventData.custom_data.currency = currency;
    if (purchaseValue) eventData.custom_data.value = String(purchaseValue);
  }
 
  const payload = { data: [eventData] };
 
  console.log("Meta CAPI sending:", JSON.stringify(payload));
 
  try {
    const url = `https://graph.facebook.com/v21.0/${PIXEL_ID}/events?access_token=${ACCESS_TOKEN}`;
 
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
 
    const result = await res.json();
    console.log("Meta CAPI response:", JSON.stringify(result));
 
    return {
      statusCode: res.ok ? 200 : res.status,
      headers,
      body: JSON.stringify(res.ok
        ? { success: true, events_received: result.events_received }
        : { error: "Meta API error", details: result }),
    };
  } catch (err) {
    console.error("Meta CAPI failed:", err.message);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "Server error", message: err.message }),
    };
  }
};
