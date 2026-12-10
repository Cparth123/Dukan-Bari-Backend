const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const { db } = require('../config/firebase');

const JWT_SECRET = process.env.JWT_SECRET || 'dukan_bari_jwt_secure_secret_key_2026_super_safe';
const OTP_COLLECTION = 'otp_codes';
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes

let cachedTransporter = null;
let cachedMode = null;

function hashOtp(email, purpose, otp) {
  return crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${String(email).toLowerCase().trim()}|${purpose}|${String(otp).trim()}`)
    .digest('hex');
}

function maskEmail(email) {
  const parts = String(email).split('@');
  if (parts.length !== 2) return email;
  const name = parts[0];
  const domain = parts[1];
  const visible = name.slice(0, Math.min(2, name.length));
  return `${visible}${'*'.repeat(Math.max(2, name.length - 2))}@${domain}`;
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms))
  ]);
}

function getConfiguredEmailProvider() {
  if (process.env.RESEND_API_KEY) return 'resend';
  if (process.env.BREVO_API_KEY) return 'brevo';
  const smtpUser = process.env.SMTP_USER || process.env.EMAIL_USER;
  const smtpPass = process.env.SMTP_PASS || process.env.EMAIL_PASS;
  if (smtpUser && smtpPass) return 'smtp';
  return 'dev-fallback';
}

async function sendViaResend({ to, subject, text, html }) {
  const from = process.env.RESEND_FROM || process.env.SMTP_FROM || 'LocalSetu Dukan Bari <onboarding@resend.dev>';
  const res = await withTimeout(
    fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ from, to: [to], subject, text, html })
    }),
    6000,
    'Resend API'
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `Resend failed with status ${res.status}`);
  }
  return { messageId: data.id || null };
}

async function sendViaBrevo({ to, subject, text, html }) {
  const senderEmail = process.env.BREVO_SENDER_EMAIL || process.env.SMTP_USER || 'no-reply@dukanbari.com';
  const senderName = process.env.BREVO_SENDER_NAME || 'LocalSetu Dukan Bari';
  const res = await withTimeout(
    fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': process.env.BREVO_API_KEY,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: to }],
        subject,
        textContent: text,
        htmlContent: html
      })
    }),
    6000,
    'Brevo API'
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `Brevo failed with status ${res.status}`);
  }
  return { messageId: data.messageId || null };
}

async function getTransporter() {
  if (cachedTransporter) {
    return { transporter: cachedTransporter, mode: cachedMode };
  }

  const smtpUser = (process.env.SMTP_USER || process.env.EMAIL_USER || '').trim();
  const rawPass = (process.env.SMTP_PASS || process.env.EMAIL_PASS || '').trim();
  const smtpHost = (process.env.SMTP_HOST || (smtpUser.includes('@gmail.com') ? 'smtp.gmail.com' : '')).trim();
  const smtpPort = Number(process.env.SMTP_PORT) || 587;
  // Gmail App Passwords may be pasted with spaces ("abcd efgh ijkl mnop"); strip spaces for Gmail
  const smtpPass = smtpHost === 'smtp.gmail.com' ? rawPass.replace(/\s+/g, '') : rawPass;

  if (smtpUser && smtpPass && smtpHost) {
    cachedTransporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      auth: { user: smtpUser, pass: smtpPass },
      connectionTimeout: 4000,
      greetingTimeout: 4000,
      socketTimeout: 5000
    });
    cachedMode = 'smtp';
    console.log(`[Email] Configured live SMTP transporter (${smtpHost}:${smtpPort} as ${smtpUser})`);
    return { transporter: cachedTransporter, mode: cachedMode };
  }

  // On cloud hosts (e.g., Render free tier where outbound SMTP port 587 may be blocked), skip Ethereal to avoid 120s hangs
  if (process.env.RENDER || process.env.NODE_ENV === 'production') {
    return { transporter: null, mode: 'console' };
  }

  // Local dev fallback to Ethereal test inbox with strict 3.5s timeout
  try {
    const testAccount = await withTimeout(nodemailer.createTestAccount(), 3500, 'Ethereal createTestAccount');
    cachedTransporter = nodemailer.createTransport({
      host: 'smtp.ethereal.email',
      port: 587,
      secure: false,
      auth: {
        user: testAccount.user,
        pass: testAccount.pass
      },
      connectionTimeout: 3000,
      greetingTimeout: 3000,
      socketTimeout: 4000
    });
    cachedMode = 'ethereal';
    console.log(`[Email] Using Ethereal test SMTP inbox (${testAccount.user}).`);
    return { transporter: cachedTransporter, mode: cachedMode };
  } catch (err) {
    console.warn('[Email] Ethereal unavailable, using fast console OTP fallback:', err.message);
    return { transporter: null, mode: 'console' };
  }
}

function getEmailCopy(purpose, otp) {
  switch (purpose) {
    case 'forgot_password':
      return {
        subject: `${otp} is your LocalSetu / Dukan Bari password reset code`,
        heading: 'Reset Your Password',
        intro: 'Use the 6-digit verification code below to reset your LocalSetu / Dukan Bari account password:'
      };
    case 'signup':
      return {
        subject: `${otp} is your LocalSetu / Dukan Bari signup verification code`,
        heading: 'Verify Your Email Address',
        intro: 'Welcome to LocalSetu / Dukan Bari! Enter this 6-digit OTP on the verification screen to complete your registration:'
      };
    case 'login':
    default:
      return {
        subject: `${otp} is your LocalSetu / Dukan Bari login OTP`,
        heading: 'One-Time Login Verification',
        intro: 'Use the 6-digit OTP below to verify your email and sign in to your account:'
      };
  }
}

async function dispatchEmail({ to, subject, text, html, logLabel = 'Email' }) {
  let deliveryMode = 'console';
  let previewUrl = null;
  let messageId = null;

  try {
    if (process.env.RESEND_API_KEY) {
      const res = await sendViaResend({ to, subject, text, html });
      deliveryMode = 'resend';
      messageId = res.messageId;
    } else if (process.env.BREVO_API_KEY) {
      const res = await sendViaBrevo({ to, subject, text, html });
      deliveryMode = 'brevo';
      messageId = res.messageId;
    } else {
      const { transporter, mode } = await getTransporter();
      deliveryMode = mode;
      if (transporter) {
        const fromAddr = process.env.SMTP_FROM || process.env.SMTP_USER || '"LocalSetu / Dukan Bari" <no-reply@dukanbari.com>';
        const info = await withTimeout(
          transporter.sendMail({ from: fromAddr, to, subject, text, html }),
          5000,
          'SMTP sendMail'
        );
        messageId = info.messageId;
        if (mode === 'ethereal') {
          previewUrl = nodemailer.getTestMessageUrl(info) || null;
        }
        console.log(`[${logLabel}] Sent to ${to} via ${mode}. Preview: ${previewUrl || 'delivered'}`);
      }
    }
  } catch (err) {
    console.warn(`[${logLabel}] Mail send notice (${to}):`, err.message);
    deliveryMode = 'console';
  }

  return { deliveryMode, previewUrl, messageId };
}

async function createAndSendOtp({ email, purpose = 'login', fullName = '' }) {
  const cleanEmail = String(email).toLowerCase().trim();
  const cleanPurpose = ['login', 'signup', 'forgot_password'].includes(purpose) ? purpose : 'login';
  const otp = String(crypto.randomInt(100000, 1000000));
  const otpHmac = hashOtp(cleanEmail, cleanPurpose, otp);
  const expiresAt = Date.now() + OTP_TTL_MS;

  // Store OTP record in local/Firestore collection
  const docId = `${cleanPurpose}_${Buffer.from(cleanEmail).toString('base64').replace(/[^a-zA-Z0-9]/g, '')}`;
  try {
    await db.collection(OTP_COLLECTION).doc(docId).set({
      id: docId,
      email: cleanEmail,
      purpose: cleanPurpose,
      otp_hmac: otpHmac,
      verified: false,
      attempts: 0,
      expires_at: expiresAt,
      created_at: new Date().toISOString()
    });
  } catch (err) {
    console.warn('[OTP] Could not persist OTP to collection:', err.message);
  }

  // Also create stateless signed challengeToken so verification works across restarts/containers
  const challengeToken = jwt.sign(
    {
      type: 'otp_challenge',
      email: cleanEmail,
      purpose: cleanPurpose,
      otpHmac
    },
    JWT_SECRET,
    { expiresIn: '10m' }
  );

  const copy = getEmailCopy(cleanPurpose, otp);
  const text = `${copy.heading}\n\nYour verification OTP is: ${otp}\n\nThis code expires in 10 minutes.`;
  const html = `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 520px; margin: 0 auto; background: #f8fafc; padding: 24px; border-radius: 16px;">
      <div style="background: #2874f0; padding: 20px 24px; border-radius: 12px 12px 0 0; text-align: center; color: #ffffff;">
        <h2 style="margin: 0; font-size: 22px; letter-spacing: 0.5px;">LocalSetu • Dukan Bari</h2>
        <p style="margin: 4px 0 0; font-size: 13px; opacity: 0.9;">Hyperlocal Neighborhood Commerce</p>
      </div>
      <div style="background: #ffffff; padding: 28px 24px; border-radius: 0 0 12px 12px; border: 1px solid #e2e8f0; border-top: none;">
        <h3 style="margin: 0 0 10px; color: #0f172a; font-size: 18px;">${copy.heading}</h3>
        <p style="margin: 0 0 20px; color: #475569; font-size: 14px; line-height: 1.6;">
          ${fullName ? `Hi ${fullName},<br/><br/>` : ''}${copy.intro}
        </p>
        <div style="background: #eff6ff; border: 1.5px dashed #2874f0; border-radius: 12px; padding: 18px; text-align: center; margin-bottom: 20px;">
          <span style="font-size: 32px; font-weight: 800; letter-spacing: 8px; color: #1d4ed8;">${otp}</span>
        </div>
        <p style="margin: 0; color: #64748b; font-size: 12px; line-height: 1.5;">
          This code expires in <strong>10 minutes</strong>. Do not share it with anyone.
        </p>
      </div>
    </div>
  `;

  const dispatchResult = await dispatchEmail({
    to: cleanEmail,
    subject: copy.subject,
    text,
    html,
    logLabel: 'Email OTP'
  });
  const deliveryMode = dispatchResult.deliveryMode;
  const previewUrl = dispatchResult.previewUrl;
  const messageId = dispatchResult.messageId;

  console.log(`[OTP GENERATED] Email: ${cleanEmail} | Purpose: ${cleanPurpose} | OTP: ${otp}`);

  const isLiveEmail = deliveryMode === 'smtp' || deliveryMode === 'resend' || deliveryMode === 'brevo';
  return {
    email: cleanEmail,
    maskedEmail: maskEmail(cleanEmail),
    purpose: cleanPurpose,
    expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
    challengeToken,
    deliveryMode,
    previewUrl,
    // Expose devOtp only when live email delivery is not configured/blocked so testing is never blocked
    ...(isLiveEmail ? {} : { devOtp: otp }),
    messageId
  };
}

async function verifyOtpCode({ email, purpose = 'login', otp, challengeToken }) {
  const cleanEmail = String(email).toLowerCase().trim();
  const cleanPurpose = ['login', 'signup', 'forgot_password'].includes(purpose) ? purpose : 'login';
  const cleanOtp = String(otp || '').trim();

  if (!cleanEmail || !cleanOtp) {
    return { valid: false, error: 'Email and 6-digit OTP code are required.' };
  }

  const submittedHmac = hashOtp(cleanEmail, cleanPurpose, cleanOtp);
  let verified = false;

  // 1. Check stateless signed challengeToken first (resilient across restarts/containers)
  if (challengeToken) {
    try {
      const decoded = jwt.verify(challengeToken, JWT_SECRET);
      if (
        decoded.type === 'otp_challenge' &&
        decoded.email === cleanEmail &&
        decoded.purpose === cleanPurpose &&
        decoded.otpHmac === submittedHmac
      ) {
        verified = true;
      }
    } catch (err) {
      if (err.name === 'TokenExpiredError') {
        return { valid: false, error: 'OTP has expired. Please request a new code.' };
      }
    }
  }

  // 2. Also check persisted OTP record in DB
  if (!verified) {
    const docId = `${cleanPurpose}_${Buffer.from(cleanEmail).toString('base64').replace(/[^a-zA-Z0-9]/g, '')}`;
    const doc = await db.collection(OTP_COLLECTION).doc(docId).get();
    if (doc.exists) {
      const record = doc.data();
      if (Date.now() > record.expires_at) {
        return { valid: false, error: 'OTP has expired. Please request a new code.' };
      }
      if ((record.attempts || 0) >= 5) {
        return { valid: false, error: 'Too many invalid attempts. Please request a new OTP.' };
      }
      if (record.otp_hmac === submittedHmac) {
        verified = true;
        await db.collection(OTP_COLLECTION).doc(docId).update({ verified: true });
      } else {
        await db.collection(OTP_COLLECTION).doc(docId).update({ attempts: (record.attempts || 0) + 1 });
      }
    }
  }

  if (!verified) {
    return { valid: false, error: 'Invalid OTP code. Please double-check and try again.' };
  }

  const verificationToken = jwt.sign(
    {
      type: 'otp_verified',
      email: cleanEmail,
      purpose: cleanPurpose,
      otpVerified: true
    },
    JWT_SECRET,
    { expiresIn: '15m' }
  );

  return {
    valid: true,
    email: cleanEmail,
    purpose: cleanPurpose,
    verificationToken
  };
}

function verifyVerificationToken(token, expectedEmail, expectedPurpose) {
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.type !== 'otp_verified' || !decoded.otpVerified) return false;
    if (expectedEmail && decoded.email !== String(expectedEmail).toLowerCase().trim()) return false;
    if (expectedPurpose && decoded.purpose !== expectedPurpose) return false;
    return true;
  } catch {
    return false;
  }
}

async function sendAdminPaymentNotificationEmail({
  partnerName,
  partnerEmail,
  partnerPhone,
  storeName,
  planId,
  planName,
  amount,
  transactionRef,
  razorpayOrderId,
  razorpayPaymentId,
  paymentMethod = 'razorpay',
  autoActivated = true,
  subscriptionId
}) {
  const adminEmail = (
    process.env.ADMIN_EMAIL ||
    process.env.SUPERADMIN_EMAIL ||
    'parthchauhan417418@gmail.com'
  ).trim();
  const planCycle = planId === 'yearly' ? 'Annual (Yearly)' : 'Monthly';
  const subject = autoActivated
    ? `Razorpay Payment Verified & Activated: ${storeName || partnerName || 'Partner'} paid ₹${amount} (${planCycle})`
    : `Payment Submitted: ${storeName || partnerName || 'Partner'} paid ₹${amount} (${planCycle}) — Review in Admin`;
  const text = [
    `LocalSetu Partner Subscription Payment Alert (Razorpay)`,
    ``,
    `Store: ${storeName || 'N/A'}`,
    `Owner / Customer: ${partnerName || 'N/A'}`,
    `Email: ${partnerEmail || 'N/A'}`,
    `Phone: ${partnerPhone || 'N/A'}`,
    `Plan: ${planName} (${planCycle})`,
    `Amount Paid: ₹${amount}`,
    `Gateway / Method: ${paymentMethod || 'razorpay'}`,
    `Razorpay Order ID: ${razorpayOrderId || 'N/A'}`,
    `Razorpay Payment ID: ${razorpayPaymentId || transactionRef || 'N/A'}`,
    `Subscription ID: ${subscriptionId || 'N/A'}`,
    ``,
    autoActivated
      ? `Status: Payment verified via Razorpay signature and Plan AUTO-ACTIVATED immediately. All statuses & logs are stored in payment_logs.`
      : `Status: Payment Submitted — Awaiting Admin review in Superadmin Portal (/admin).`
  ].join('\n');

  const html = `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 560px; margin: 0 auto; background: #f8fafc; padding: 24px; border-radius: 16px;">
      <div style="background: ${autoActivated ? '#16a34a' : '#2874f0'}; padding: 20px 24px; border-radius: 12px 12px 0 0; color: #ffffff;">
        <h2 style="margin: 0; font-size: 20px;">💳 Razorpay Partner Payment ${autoActivated ? 'Verified & Activated' : 'Received'}</h2>
        <p style="margin: 4px 0 0; font-size: 13px; opacity: 0.9;">Logged in Firebase DB • Visible in Superadmin Portal</p>
      </div>
      <div style="background: #ffffff; padding: 24px; border-radius: 0 0 12px 12px; border: 1px solid #e2e8f0; border-top: none;">
        <p style="margin: 0 0 14px; font-size: 14px; color: #0f172a;">
          A partner completed a <strong>Razorpay</strong> subscription payment:
        </p>
        <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 18px;">
          <tr><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; color: #64748b;">Store Name</td><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; font-weight: 700; color: #0f172a;">${storeName || 'N/A'}</td></tr>
          <tr><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; color: #64748b;">Partner / Customer</td><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; font-weight: 700; color: #0f172a;">${partnerName || 'N/A'}</td></tr>
          <tr><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; color: #64748b;">Email & Phone</td><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; color: #0f172a;">${partnerEmail || 'N/A'} • ${partnerPhone || 'N/A'}</td></tr>
          <tr><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; color: #64748b;">Plan Selected</td><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; font-weight: 800; color: #2874f0;">${planName} (${planCycle})</td></tr>
          <tr><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; color: #64748b;">Amount Paid</td><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; font-weight: 900; color: #16a34a;">₹${amount}</td></tr>
          <tr><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; color: #64748b;">Method</td><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; color: #0f172a;">${paymentMethod || 'razorpay'}</td></tr>
          <tr><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; color: #64748b;">Razorpay Order ID</td><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; font-family: monospace; color: #0f172a;">${razorpayOrderId || 'N/A'}</td></tr>
          <tr><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; color: #64748b;">Razorpay Payment ID</td><td style="padding: 8px; border-bottom: 1px solid #f1f5f9; font-family: monospace; color: #0f172a;">${razorpayPaymentId || transactionRef || 'N/A'}</td></tr>
        </table>
        <div style="background: ${autoActivated ? '#ecfdf5' : '#fffbeb'}; border: 1px solid ${autoActivated ? '#a7f3d0' : '#fde68a'}; border-radius: 10px; padding: 12px; font-size: 12.5px; color: ${autoActivated ? '#065f46' : '#92400e'};">
          ${autoActivated
            ? '✅ Plan has been <strong>auto-activated</strong> upon verified Razorpay signature. Full event logs are visible in Superadmin <code>/admin</code>.'
            : '⏳ Awaiting manual verification in Superadmin <code>/admin</code>.'}
        </div>
      </div>
    </div>
  `;

  const res = await dispatchEmail({ to: adminEmail, subject, text, html, logLabel: 'Admin Payment Alert' });
  console.log(`[Admin Email Alert] Payment ₹${amount} (${planCycle}) by ${partnerEmail || storeName} -> sent to ${adminEmail} (${res.deliveryMode})`);
  return { adminEmail, ...res };
}

async function sendPartnerPlanActivatedEmail({ to, partnerName, storeName, planName, amount, expiresAt }) {
  if (!to || !String(to).includes('@')) return { skipped: true };
  const expiryStr = expiresAt ? new Date(expiresAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
  const subject = `Plan Activated: ${planName} (₹${amount}) — LocalSetu Partner`;
  const text = `Hi ${partnerName || 'Partner'},\n\nYour ${planName} (₹${amount}) for ${storeName || 'your store'} has been manually verified and activated by Admin.\nValid until: ${expiryStr}.\n\nThank you for partnering with LocalSetu!`;
  const html = `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 520px; margin: 0 auto; background: #f8fafc; padding: 24px; border-radius: 16px;">
      <div style="background: #16a34a; padding: 20px 24px; border-radius: 12px 12px 0 0; color: #ffffff;">
        <h2 style="margin: 0; font-size: 20px;">✅ Subscription Plan Activated</h2>
      </div>
      <div style="background: #ffffff; padding: 24px; border-radius: 0 0 12px 12px; border: 1px solid #e2e8f0;">
        <p style="font-size: 14px; color: #0f172a;">Hi <strong>${partnerName || 'Partner'}</strong>,</p>
        <p style="font-size: 14px; color: #334155;">Your <strong>${planName} (₹${amount})</strong> for <strong>${storeName || 'your store'}</strong> is now <strong>ACTIVE</strong>!</p>
        <p style="font-size: 13px; color: #475569;">Valid until: <strong>${expiryStr}</strong></p>
      </div>
    </div>
  `;
  return dispatchEmail({ to: String(to).toLowerCase().trim(), subject, text, html, logLabel: 'Partner Activation Email' });
}

module.exports = {
  createAndSendOtp,
  verifyOtpCode,
  verifyVerificationToken,
  getConfiguredEmailProvider,
  maskEmail,
  sendAdminPaymentNotificationEmail,
  sendPartnerPlanActivatedEmail
};
