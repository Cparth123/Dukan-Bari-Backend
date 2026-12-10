const crypto = require('crypto');

const SANDBOX_SECRET = process.env.JWT_SECRET || 'dukan_bari_razorpay_sandbox_secret_2026';

function getKeyId() {
  return String(process.env.RAZORPAY_KEY_ID || '').trim();
}

function getKeySecret() {
  return String(process.env.RAZORPAY_KEY_SECRET || '').trim();
}

function getWebhookSecret() {
  return String(process.env.RAZORPAY_WEBHOOK_SECRET || process.env.RAZORPAY_KEY_SECRET || SANDBOX_SECRET).trim();
}

function isRazorpayConfigured() {
  return Boolean(getKeyId() && getKeySecret());
}

function getRazorpayMode() {
  const key = getKeyId();
  if (!isRazorpayConfigured()) return 'sandbox';
  return key.startsWith('rzp_live_') ? 'live' : 'test';
}

function getAuthHeader() {
  const token = Buffer.from(`${getKeyId()}:${getKeySecret()}`).toString('base64');
  return `Basic ${token}`;
}

/**
 * Creates a Razorpay Order using the official REST API when keys are set,
 * or creates a local Sandbox order when keys are not yet configured.
 */
async function createRazorpayOrder({ amountInInr, currency = 'INR', receipt, notes = {} }) {
  const amountPaise = Math.round(Number(amountInInr) * 100);
  const cleanReceipt = String(receipt || `rcpt_${Date.now()}`).slice(0, 40);

  if (!isRazorpayConfigured()) {
    const sandboxOrderId = `order_sandbox_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    return {
      is_sandbox: true,
      mode: 'sandbox',
      key_id: 'rzp_test_sandbox_mode',
      order: {
        id: sandboxOrderId,
        entity: 'order',
        amount: amountPaise,
        amount_paid: 0,
        amount_due: amountPaise,
        currency,
        receipt: cleanReceipt,
        status: 'created',
        attempts: 0,
        notes,
        created_at: Math.floor(Date.now() / 1000)
      }
    };
  }

  const res = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: getAuthHeader(),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency,
      receipt: cleanReceipt,
      payment_capture: 1,
      notes
    })
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.id) {
    const errMsg = body?.error?.description || body?.error?.reason || `Razorpay order creation failed (${res.status})`;
    throw new Error(errMsg);
  }

  return {
    is_sandbox: false,
    mode: getRazorpayMode(),
    key_id: getKeyId(),
    order: body
  };
}

/**
 * Generates an HMAC-SHA256 Razorpay signature (used for server verification & sandbox checkout).
 */
function signOrderPayment(orderId, paymentId, isSandbox = false) {
  const secret = isSandbox || !isRazorpayConfigured() ? SANDBOX_SECRET : getKeySecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

/**
 * Verifies Razorpay Checkout signature: hmac_sha256(order_id + "|" + payment_id, secret).
 */
function verifyPaymentSignature({ orderId, paymentId, signature, isSandbox = false }) {
  if (!orderId || !paymentId || !signature) return false;
  const useSandbox = isSandbox || String(orderId).startsWith('order_sandbox_') || !isRazorpayConfigured();
  const expected = signOrderPayment(orderId, paymentId, useSandbox);
  try {
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(String(signature).trim(), 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function verifyWebhookSignature(rawBodyString, signatureHeader) {
  if (!rawBodyString || !signatureHeader) return false;
  const expected = crypto
    .createHmac('sha256', getWebhookSecret())
    .update(rawBodyString)
    .digest('hex');
  try {
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(String(signatureHeader).trim(), 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

async function fetchRazorpayPayment(paymentId) {
  if (!isRazorpayConfigured() || !paymentId || String(paymentId).startsWith('pay_sandbox_')) {
    return null;
  }
  try {
    const res = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
      headers: { Authorization: getAuthHeader() }
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

module.exports = {
  isRazorpayConfigured,
  getRazorpayMode,
  getKeyId,
  createRazorpayOrder,
  signOrderPayment,
  verifyPaymentSignature,
  verifyWebhookSignature,
  fetchRazorpayPayment
};
