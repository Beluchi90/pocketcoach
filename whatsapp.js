const twilio = require('twilio');

const client = twilio(
  process.env.TWILIO_ACCOUNT_SID,
  process.env.TWILIO_AUTH_TOKEN
);

function toWhatsAppAddress(number) {
  const n = (number || '').replace(/\s/g, '');
  return n.startsWith('whatsapp:') ? n : `whatsapp:${n}`;
}

const FROM = toWhatsAppAddress(process.env.TWILIO_WHATSAPP_NUMBER);

async function sendMessage(to, body) {
  const toNumber = to.startsWith('whatsapp:') ? to : `whatsapp:${to}`;
  return client.messages.create({
    from: FROM,
    to: toNumber,
    body,
  });
}

function parseIncoming(body, from) {
  const fromAddress = from || '';
  return {
    body: (body || '').trim(),
    from: fromAddress,
    phone: fromAddress.replace('whatsapp:', '').trim(),
  };
}

/** Normalize Twilio sandbox webhook payload (form-urlencoded or JSON). */
function parseWebhookRequest(req) {
  const payload = req.body || {};
  return parseIncoming(payload.Body, payload.From);
}

module.exports = {
  sendMessage,
  parseIncoming,
  parseWebhookRequest,
  toWhatsAppAddress,
};
