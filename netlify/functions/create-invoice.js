// Netlify Function: створення платежу Monobank
// POST /.netlify/functions/create-invoice

const { recordLead } = require("../lib/leads");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }

  const MONO_TOKEN = process.env.MONO_TOKEN || "mmxgPCuhuk3xWuKoPwJK7OA";
  const MONO_TOKEN_KOMPLEKSNYJ = process.env.MONO_TOKEN_KOMPLEKSNYJ || "m3w_nXlpEsN3aoDL5eoQGnA";

  // Визначаємо базовий URL сайту для вебхуку
  const siteUrl = process.env.URL || "https://golosnamillion.netlify.app";

  let body;
  try {
    body = JSON.parse(event.body);
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid JSON" }) };
  }

  const { amount, description, redirectUrl, email, product, utm } = body;

  if (!amount || !redirectUrl) {
    return { statusCode: 400, body: JSON.stringify({ error: "amount and redirectUrl required" }) };
  }

  if (!email) {
    return { statusCode: 400, body: JSON.stringify({ error: "email is required" }) };
  }

  // Вибираємо вебхук і токен залежно від продукту
  let webhookFunction, activeToken;
  if (product === "kompleksnyj") {
    webhookFunction = "mono-webhook-kompleksnyj";
    activeToken = MONO_TOKEN_KOMPLEKSNYJ;
  } else if (product === "pro") {
    webhookFunction = "mono-webhook-pro";
    activeToken = MONO_TOKEN;
  } else {
    webhookFunction = "mono-webhook";
    activeToken = MONO_TOKEN;
  }

  try {
    const response = await fetch("https://api.monobank.ua/api/merchant/invoice/create", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Token": activeToken,
      },
      body: JSON.stringify({
        amount: amount,
        ccy: 980,
        merchantPaymInfo: {
          // Зберігаємо email в reference — повернеться у вебхуку
          reference: email,
          destination: description || "Оплата курсу «Голос на мільйон»",
        },
        redirectUrl: redirectUrl,
        // Monobank надішле POST на відповідний вебхук
        webHookUrl: `${siteUrl}/.netlify/functions/${webhookFunction}`,
        validity: 3600,
        paymentType: "debit",
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      console.error("Monobank error:", JSON.stringify(data));
      return {
        statusCode: response.status,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: "Monobank API error", details: data }),
      };
    }

    // Заявка для звіту реклами. Помилка запису не заважає оплаті.
    await recordLead(event, { invoiceId: data.invoiceId, email, product, amount, utm });

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        invoiceId: data.invoiceId,
        pageUrl: data.pageUrl,
      }),
    };
  } catch (err) {
    console.error("Server error:", err.message);
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: "Server error", message: err.message }),
    };
  }
};
