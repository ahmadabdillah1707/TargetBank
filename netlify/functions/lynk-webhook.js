const crypto = require('node:crypto');
const admin = require('firebase-admin');

// =============================================================================
// NETLIFY FUNCTION: WEBHOOK LYNK.ID -> AKTIVASI PRO OTOMATIS DI FIRESTORE
//
// Environment Variables yang wajib diisi di Dashboard Netlify:
// 1. LYNK_MERCHANT_KEY              -> Merchant Key dari Lynk.id > Settings > Integrations > Webhook
// 2. FIREBASE_SERVICE_ACCOUNT_JSON  -> Isi JSON utuh dari Firebase Console > Project Settings >
//                                      Service accounts > Generate new private key
// =============================================================================

function getFirestoreDb() {
  if (!admin.apps.length) {
    const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!rawJson) {
      throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON belum disetel di Netlify.');
    }
    const serviceAccount = JSON.parse(rawJson);
    if (serviceAccount.private_key) {
      serviceAccount.private_key = String(serviceAccount.private_key).replace(/\\n/g, '\n');
    }
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });
  }
  return admin.firestore();
}

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(payload),
  };
}

function getHeader(headers, name) {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return String(v || '').trim();
  }
  return '';
}

function safeEqualHex(a, b) {
  const bufA = Buffer.from(String(a || '').toLowerCase(), 'utf8');
  const bufB = Buffer.from(String(b || '').toLowerCase(), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyLynkSignature(payload, signature, merchantKey) {
  if (!signature || !merchantKey) return false;
  const data = payload?.data || {};
  const msg = data.message_data || {};
  const grandTotal = msg.totals?.grandTotal ?? msg.grandTotal ?? '';
  const refId = msg.refId ?? '';
  const messageId = data.message_id ?? '';

  // Format resmi Lynk.id: sha256(grandTotal + refId + message_id + merchantKey)
  const expected = crypto
    .createHash('sha256')
    .update(`${grandTotal}${refId}${messageId}${merchantKey}`)
    .digest('hex');

  return safeEqualHex(signature, expected);
}

exports.handler = async (event) => {
  if (event.httpMethod === 'GET') {
    return jsonResponse(200, { ok: true, service: 'targetbank-lynk-webhook' });
  }

  if (event.httpMethod !== 'POST') {
    return jsonResponse(405, { ok: false, error: 'Method Not Allowed' });
  }

  let payload = {};
  try {
    payload = event.body ? JSON.parse(event.body) : {};
  } catch {
    return jsonResponse(400, { ok: false, error: 'Invalid JSON payload' });
  }

  const eventName = String(payload.event || '').trim();
  const signature = getHeader(event.headers, 'x-lynk-signature');

  // Tombol "Test URL" dari Lynk.id biasanya mengirim ping tanpa event payment.received
  // atau tanpa signature; balas 200 OK tanpa menulis data apa pun ke Firestore.
  if (!eventName || eventName === 'test' || (!signature && !payload.data?.message_data?.refId)) {
    return jsonResponse(200, { ok: true, mode: 'test', message: 'Webhook URL aktif.' });
  }

  // Abaikan event selain pembayaran berhasil
  if (eventName !== 'payment.received') {
    return jsonResponse(200, { ok: true, ignored: true, event: eventName });
  }

  const merchantKey = String(process.env.LYNK_MERCHANT_KEY || '').trim();
  if (!merchantKey) {
    console.error('LYNK_MERCHANT_KEY belum disetel di Environment Variables Netlify.');
    return jsonResponse(500, { ok: false, error: 'Server misconfigured: missing LYNK_MERCHANT_KEY' });
  }

  if (!verifyLynkSignature(payload, signature, merchantKey)) {
    console.warn('Signature Lynk.id tidak valid.');
    return jsonResponse(401, { ok: false, error: 'Invalid X-Lynk-Signature' });
  }

  const msg = payload.data?.message_data || {};
  const rawEmail = msg.customer?.email || '';
  const email = String(rawEmail).trim().toLowerCase();

  if (!email || !email.includes('@')) {
    return jsonResponse(200, { ok: true, skipped: true, reason: 'Email pembeli tidak ditemukan.' });
  }

  try {
    const db = getFirestoreDb();
    await db.collection('pro_grants').doc(email).set(
      {
        active: true,
        email,
        customerName: msg.customer?.name || '',
        customerPhone: msg.customer?.phone || '',
        refId: msg.refId || '',
        messageId: payload.data?.message_id || '',
        amount: Math.round(Number(msg.totals?.grandTotal ?? msg.grandTotal ?? 0)),
        source: 'lynk.id',
        grantedAt: Date.now(),
      },
      { merge: true }
    );

    return jsonResponse(200, { ok: true, granted: true, email });
  } catch (err) {
    console.error('Gagal memproses webhook Lynk.id:', err);
    return jsonResponse(500, { ok: false, error: 'Internal error while activating Pro' });
  }
};
