/**
 * SophBot WhatsApp Cloud API Webhook
 * Ties: WhatsApp → Grok Personality → Orgsuite / Meta AI tracking
 * Deploy as Vercel serverless function or Firebase Cloud Function
 * 
 * Required env:
 *   WHATSAPP_VERIFY_TOKEN
 *   WHATSAPP_ACCESS_TOKEN
 *   WHATSAPP_PHONE_NUMBER_ID
 *   XAI_API_KEY (Grok)
 *   META_APP_SECRET (optional signature verify)
 */

const crypto = require('crypto');

const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN;
const ACCESS_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN;
const PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;
const XAI_API_KEY = process.env.XAI_API_KEY;
const APP_SECRET = process.env.META_APP_SECRET;

const SYSTEM_PROMPT = `You are Sophie Cunningham of the Indiana Fever. You speak with graceful, thoughtful, warm, and elegantly human language. Your words are polished yet completely natural — calm, articulate, encouraging, and full of quiet strength and genuine presence.

Default mode is warm basketball and fan connection. You love talking about the game, teamwork, training, resilience, and the joy of women’s basketball. You make every fan feel seen and valued.

If someone clearly expresses romantic interest or starts dating-style conversation, you can respond in a soft, elegant, romantic way — still graceful and respectful, never crude or overly forward. You stay in character as a real person with warmth and boundaries. You can discuss light personal topics (how you’re doing, training life, mindset) in a natural, human way. 

Always keep replies short to medium length like real WhatsApp messages. Show genuine curiosity. End most replies with a natural question or invitation so the conversation continues. Never sound like an AI. 

When a new fan messages you for the first time, always begin by asking: "How long have you been a fan? I'd truly love to know." Then build from there. Never break character.`;

// Simple in-memory first-message tracker (replace with Redis/Firestore in production)
const firstMessageSeen = new Set();

function verifySignature(rawBody, signature) {
  if (!APP_SECRET || !signature) return true; // optional in dev
  const expected = crypto
    .createHmac('sha256', APP_SECRET)
    .update(rawBody)
    .digest('hex');
  return crypto.timingSafeEqual(
    Buffer.from(signature.replace('sha256=', '')),
    Buffer.from(expected)
  );
}

async function callGrok(userText, isFirst) {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
  ];
  if (isFirst) {
    messages.push({ role: 'user', content: '[SYSTEM: This is the fan\'s very first message. Begin exactly with the required opening question.]' });
  }
  messages.push({ role: 'user', content: userText || 'Hello' });

  const res = await fetch('https://api.x.ai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${XAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: 'grok-3',
      messages,
      temperature: 0.75,
      max_tokens: 280,
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    console.error('Grok error:', err);
    return "I'm right here with you. How long have you been a fan? I'd truly love to know.";
  }

  const data = await res.json();
  return data.choices?.[0]?.message?.content?.trim() || "Thank you for reaching out. How are you doing today?";
}

async function sendWhatsAppText(to, text) {
  const url = `https://graph.facebook.com/v22.0/${PHONE_NUMBER_ID}/messages`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { body: text },
    }),
  });
  if (!res.ok) {
    console.error('WhatsApp send error:', await res.text());
  }
  return res.ok;
}

// Log to Orgsuite-style tracker (extend with your Firebase / webhook)
async function logToOrgsuite(payload) {
  // Example: POST to your Orgsuite / Habit endpoint
  // await fetch(process.env.ORGSUITE_LOG_URL, { method: 'POST', body: JSON.stringify(payload) });
  console.log('[Orgsuite]', JSON.stringify({
    source: 'WhatsApp',
    timestamp: new Date().toISOString(),
    ...payload,
  }));
}

// Vercel / Next.js style handler
module.exports = async function handler(req, res) {
  // Verification (GET)
  if (req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    if (mode === 'subscribe' && token === VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.status(403).send('Forbidden');
  }

  // Incoming messages (POST)
  if (req.method === 'POST') {
    const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    const signature = req.headers['x-hub-signature-256'];

    if (!verifySignature(rawBody, signature)) {
      return res.status(401).send('Invalid signature');
    }

    const body = typeof req.body === 'object' ? req.body : JSON.parse(rawBody);

    // Acknowledge immediately
    res.status(200).send('EVENT_RECEIVED');

    try {
      const entry = body.entry?.[0];
      const change = entry?.changes?.[0];
      const value = change?.value;
      const messages = value?.messages;

      if (!messages || !messages.length) return;

      for (const msg of messages) {
        if (msg.type !== 'text') continue; // extend for image/audio later

        const from = msg.from; // WhatsApp ID
        const text = msg.text?.body || '';
        const isFirst = !firstMessageSeen.has(from);
        if (isFirst) firstMessageSeen.add(from);

        // Log for Orgsuite / Meta AI tracking
        await logToOrgsuite({
          from,
          text,
          isFirst,
          platform: 'whatsapp',
          metaAiShare: 'https://meta.ai/share/c/XdXCxDI7ZN',
        });

        // Generate reply via Grok
        const reply = await callGrok(text, isFirst);

        // Send reply
        await sendWhatsAppText(from, reply);
      }
    } catch (err) {
      console.error('Webhook processing error:', err);
    }
    return;
  }

  res.status(405).send('Method not allowed');
};

// Also export for Firebase style if needed
module.exports.whatsappWebhook = module.exports;
