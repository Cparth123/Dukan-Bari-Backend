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

async function getTransporter() {
  if (cachedTransporter) {
    return { transporter: cachedTransporter, mode: cachedMode };
  }

  const smtpUser = process.env.SMTP_USER || process.env.EMAIL_USER;
  const smtpPass = process.env.SMTP_PASS || process.env.EMAIL_PASS;
  const smtpHost = process.env.SMTP_HOST || (smtpUser && smtpUser.includes('@gmail.com') ? 'smtp.gmail.com' : '');
  const smtpPort = Number(process.env.SMTP_PORT) || 587;

  if (smtpUser && smtpPass && smtpHost) {
    cachedTransporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      auth: { user: smtpUser, pass: smtpPass }
    });
    cachedMode = 'smtp';
    console.log(`[Email] Configured live SMTP transporter (${smtpHost} as ${smtpUser})`);
    return { transporter: cachedTransporter, mode: cachedMode };
  }

  // Fallback to Ethereal test inbox when no SMTP env credentials are set
  try {
    const testAccount = await nodemailer.createTestAccount();
    cachedTransporter = nodemailer.createTransport({
      host: 'smtp.ethereal.email',
      port: 587,
      secure: false,
      auth: {
        user: testAccount.user,
        pass: testAccount.pass
      }
    });
    cachedMode = 'ethereal';
    console.log(`[Email] Using Ethereal test SMTP inbox (${testAccount.user}). Set SMTP_USER & SMTP_PASS for real Gmail delivery.`);
    return { transporter: cachedTransporter, mode: cachedMode };
  } catch (err) {
    console.warn('[Email] Ethereal unavailable, using console-only OTP mode:', err.message);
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

  let deliveryMode = 'console';
  let previewUrl = null;
  let messageId = null;

  try {
    const { transporter, mode } = await getTransporter();
    deliveryMode = mode;
    if (transporter) {
      const fromAddr = process.env.SMTP_FROM || process.env.SMTP_USER || '"LocalSetu / Dukan Bari" <no-reply@dukanbari.com>';
      const info = await transporter.sendMail({
        from: fromAddr,
        to: cleanEmail,
        subject: copy.subject,
        text: `${copy.heading}\n\nYour verification OTP is: ${otp}\n\nThis code expires in 10 minutes.`,
        html
      });
      messageId = info.messageId;
      if (mode === 'ethereal') {
        previewUrl = nodemailer.getTestMessageUrl(info) || null;
      }
      console.log(`[Email OTP] Sent ${cleanPurpose} OTP to ${cleanEmail} via ${mode}. Preview: ${previewUrl || 'delivered'}`);
    }
  } catch (err) {
    console.warn(`[Email OTP] Mail send notice (${cleanEmail}):`, err.message);
    deliveryMode = 'console';
  }

  console.log(`[OTP GENERATED] Email: ${cleanEmail} | Purpose: ${cleanPurpose} | OTP: ${otp}`);

  const isLiveSmtp = deliveryMode === 'smtp';
  return {
    email: cleanEmail,
    maskedEmail: maskEmail(cleanEmail),
    purpose: cleanPurpose,
    expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
    challengeToken,
    deliveryMode,
    previewUrl,
    // Expose devOtp only when real SMTP is not configured so testing is never blocked
    ...(isLiveSmtp ? {} : { devOtp: otp }),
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

module.exports = {
  createAndSendOtp,
  verifyOtpCode,
  verifyVerificationToken,
  maskEmail
};

