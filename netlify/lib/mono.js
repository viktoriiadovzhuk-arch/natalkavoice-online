// Статус рахунку Monobank: спільне для перевірки оплати і подій Meta.

const KOMPLEKSNYJ = "kompleksnyj";

// Токен магазину: окремий для комплексного курсу, основний для решти
function tokenFor(product) {
  return product === KOMPLEKSNYJ ? process.env.MONO_TOKEN_KOMPLEKSNYJ : process.env.MONO_TOKEN;
}

async function invoiceStatus(invoiceId, product) {
  const token = tokenFor(product);
  if (!token) throw new Error("Monobank token is not set");
  const res = await fetch(
    `https://api.monobank.ua/api/merchant/invoice/status?invoiceId=${encodeURIComponent(invoiceId)}`,
    { headers: { "X-Token": token } }
  );
  const data = await res.json();
  if (!res.ok) {
    const err = new Error(`Monobank status: HTTP ${res.status}`);
    err.status = res.status;
    err.details = data;
    throw err;
  }
  return data;
}

const validInvoiceId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{6,64}$/.test(id);

module.exports = { tokenFor, invoiceStatus, validInvoiceId, KOMPLEKSNYJ };

// Для вебхуків: не віримо тілу запиту, а питаємо Monobank.
// Повертає дані рахунку, якщо він справді оплачений на одну з очікуваних сум,
// інакше null. Кидає помилку лише при збої зв'язку (тоді Monobank повторить вебхук).
async function verifiedPayment(invoiceId, token, allowedAmounts) {
  if (!validInvoiceId(invoiceId) || !token) return null;
  const res = await fetch(
    `https://api.monobank.ua/api/merchant/invoice/status?invoiceId=${encodeURIComponent(invoiceId)}`,
    { headers: { "X-Token": token } }
  );
  if (res.status >= 400 && res.status < 500) return null; // такого рахунку немає
  if (!res.ok) throw new Error(`Monobank status: HTTP ${res.status}`);
  const inv = await res.json();
  if (inv.status !== "success") return null;
  const testMode = process.env.TEST_MODE === "true";
  if (allowedAmounts && !testMode && !allowedAmounts.includes(inv.amount)) return null;
  return inv;
}

module.exports.verifiedPayment = verifiedPayment;
