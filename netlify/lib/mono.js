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
