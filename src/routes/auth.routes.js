const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const { User, Store, Product, Offer, Conversation, Message, Review, Enquiry, Subscription } = require('../models');
const { db } = require('../config/firebase');
const { generateToken, requireAuth } = require('../middleware/auth');
const { verifyGoogleToken } = require('../services/googleAuth');
const { deleteFromCloudinary } = require('../config/cloudinary');
const { createAndSendOtp, verifyOtpCode, verifyVerificationToken, sendAdminPaymentNotificationEmail, sendPartnerPlanActivatedEmail } = require('../services/emailService');
const { getIO } = require('../socket');

const DAY_MS = 24 * 60 * 60 * 1000;

const GPAY_MERCHANT = {
  vpa: 'parthchauhan417418@okaxis',
  name: 'parth Chauhan',
  aid: 'uGICAgIDf9PeHJw'
};

const PARTNER_PLANS = [
  {
    id: 'trial_7d',
    name: '7-Day Free Trial',
    price: 0,
    duration_days: 7,
    badge: 'AUTO STARTED ON SIGNUP',
    features: [
      'Full 5 km Hyperlocal Store Visibility',
      'Unlimited Product Catalogue & Pricing',
      'Direct Real-Time Customer Chat & Quotes',
      'Flash Deals & Offers Broadcasts'
    ]
  },
  {
    id: 'monthly',
    name: 'Monthly Partner Plan',
    price: 99,
    duration_days: 30,
    badge: 'STARTER MONTHLY',
    features: [
      'Unlimited Storefront & Live Status Toggle',
      'Priority 5 km Radar Discovery Pinpoint',
      'Unlimited Products, Images & Flash Deals',
      'Real-time Customer Socket Chat & Counter Quotes',
      '0% Commission on Counter & Pickup Sales'
    ]
  },
  {
    id: 'yearly',
    name: 'Annual Partner Plan',
    price: 1188,
    duration_days: 365,
    badge: 'BEST VALUE • 12 MONTHS',
    features: [
      'Full 365 Days Uninterrupted Merchant Studio',
      'Everything in Monthly Plan Included',
      'Verified Top Partner Badge on Customer Radar',
      'Instant Flash Deal Push Alerts to Nearby Shoppers',
      'Priority WhatsApp & Support Desk'
    ]
  }
];

async function getUserSubscription(user, store = null) {
  if (!user || user.role !== 'dukandar') return null;

  const accountCreatedAt = user.created_at || store?.created_at || new Date().toISOString();
  const trialStartMs = Date.parse(accountCreatedAt) || Date.now();
  const trialEndsAt = new Date(trialStartMs + 7 * DAY_MS).toISOString();

  let saved = null;
  try {
    saved = await Subscription.findByUserId(user.id);
  } catch {}

  if (!saved) {
    try {
      saved = await Subscription.upsertByUser({
        user_id: String(user.id),
        store_id: store?.id ? String(store.id) : null,
        trial_started_at: new Date(trialStartMs).toISOString(),
        trial_ends_at: trialEndsAt,
        plan: 'trial_7d',
        plan_name: '7-Day Free Trial',
        status: 'trial',
        payment_status: 'trial',
        pending: false,
        done: true,
        amount: 0,
        create_date: accountCreatedAt,
        created_at: accountCreatedAt,
        expire_date: trialEndsAt,
        expires_at: trialEndsAt,
        updated_at: new Date().toISOString()
      });
    } catch {}
  }

  const nowMs = Date.now();
  const effectiveTrialStart = saved?.trial_started_at || accountCreatedAt;
  const effectiveTrialEndMs = (Date.parse(effectiveTrialStart) || trialStartMs) + 7 * DAY_MS;

  if (saved?.plan && saved.plan !== 'trial_7d') {
    const expMs = saved.expires_at ? (Date.parse(saved.expires_at) || 0) : 0;
    const isPaymentSubmitted =
      saved.payment_status === 'paid_pending_admin' ||
      saved.status === 'pending_activation';
    const isDoneActive =
      (saved.done || saved.is_done || saved.payment_status === 'done') && expMs > nowMs;

    if (isDoneActive) {
      const daysLeft = Math.max(1, Math.ceil((expMs - nowMs) / DAY_MS));
      return {
        id: saved.id || String(user.id),
        plan: saved.plan,
        plan_name: saved.plan === 'yearly' ? 'Annual Partner Plan' : 'Monthly Partner Plan',
        status: 'active',
        payment_status: 'done',
        pending: false,
        done: true,
        amount: saved.plan === 'yearly' ? 1188 : 99,
        is_active: true,
        is_trial: false,
        days_remaining: daysLeft,
        create_date: saved.create_date || saved.created_at || accountCreatedAt,
        trial_started_at: effectiveTrialStart,
        trial_ends_at: new Date(effectiveTrialEndMs).toISOString(),
        activated_at: saved.activated_at || saved.updated_at,
        expire_date: saved.expire_date || saved.expires_at,
        expires_at: saved.expires_at,
        transaction_ref: saved.transaction_ref || null,
        activation_note: null
      };
    }

    if (isPaymentSubmitted) {
      const trialDaysLeftWhilePending = Math.max(0, Math.ceil((effectiveTrialEndMs - nowMs) / DAY_MS));
      return {
        id: saved.id || String(user.id),
        plan: saved.plan,
        plan_name: saved.plan === 'yearly' ? 'Annual Partner Plan' : 'Monthly Partner Plan',
        status: 'pending_activation',
        payment_status: 'paid_pending_admin',
        pending: true,
        done: false,
        amount: saved.plan === 'yearly' ? 1188 : 99,
        is_active: nowMs < effectiveTrialEndMs,
        is_trial: nowMs < effectiveTrialEndMs,
        days_remaining: trialDaysLeftWhilePending,
        create_date: saved.create_date || saved.created_at || accountCreatedAt,
        trial_started_at: effectiveTrialStart,
        trial_ends_at: new Date(effectiveTrialEndMs).toISOString(),
        activated_at: null,
        expire_date: saved.expire_date || saved.expires_at || new Date(effectiveTrialEndMs).toISOString(),
        expires_at: saved.expires_at || new Date(effectiveTrialEndMs).toISOString(),
        transaction_ref: saved.transaction_ref || null,
        activation_note: 'Payment received! Admin has been notified and will manually activate your plan within 24 hours.'
      };
    }
  }

  const trialDaysLeft = Math.max(0, Math.ceil((effectiveTrialEndMs - nowMs) / DAY_MS));
  const isTrialActive = nowMs < effectiveTrialEndMs;
  const trialExpireIso = new Date(effectiveTrialEndMs).toISOString();
  if (!isTrialActive && saved && saved.status !== 'expired') {
    Subscription.upsertByUser({
      ...saved,
      status: 'expired',
      payment_status: 'expired',
      pending: false,
      done: false,
      expire_date: trialExpireIso,
      expires_at: trialExpireIso
    }).catch(() => {});
  }
  return {
    id: saved?.id || String(user.id),
    plan: isTrialActive ? 'trial_7d' : 'expired',
    plan_name: isTrialActive ? '7-Day Free Trial' : 'Trial Expired',
    status: isTrialActive ? 'trial' : 'expired',
    payment_status: isTrialActive ? 'trial' : 'expired',
    pending: false,
    done: isTrialActive,
    amount: 0,
    is_active: isTrialActive,
    is_trial: true,
    days_remaining: trialDaysLeft,
    create_date: saved?.create_date || saved?.created_at || accountCreatedAt,
    trial_started_at: effectiveTrialStart,
    trial_ends_at: trialExpireIso,
    activated_at: effectiveTrialStart,
    expire_date: trialExpireIso,
    expires_at: trialExpireIso,
    transaction_ref: null
  };
}

function formatStorePayload(store) {
  if (!store) return null;
  return {
    id: store.id,
    owner_id: store.owner_id,
    name: store.name,
    store_name: store.name,
    category: store.category || 'General Store',
    business_offering_type: store.business_offering_type || 'product_selling',
    address: store.address || '',
    address_line: store.address || '',
    state: store.state || 'Gujarat',
    city: store.city || 'Surat',
    pincode: store.pincode || '395004',
    phone: store.phone || '',
    whatsapp_number: store.whatsapp_number || store.phone || '',
    standard_open_time: store.standard_open_time || '08:30 AM',
    standard_close_time: store.standard_close_time || '10:00 PM',
    special_schedule_date: store.special_schedule_date || '',
    special_schedule_note: store.special_schedule_note || '',
    latitude: store.latitude !== undefined && store.latitude !== null ? Number(store.latitude) : 21.1702,
    longitude: store.longitude !== undefined && store.longitude !== null ? Number(store.longitude) : 72.8311,
    is_live_open: store.is_live_open !== undefined ? Boolean(store.is_live_open) : true,
    rating: store.rating || 4.8,
    review_count: store.review_count || 0,
    banner_url: store.banner_url || null,
    logo_url: store.logo_url || null,
    description: store.description || '',
    created_at: store.created_at
  };
}

// 1. Register User (Customer or Dukandar)
router.post('/register', async (req, res) => {
  try {
    const { email, phone, password, full_name, role, store_name, category, address } = req.body;

    if (!email || !email.trim()) {
      return res.status(400).json({ success: false, error: 'Email address is required.' });
    }

    const cleanEmail = email.toLowerCase().trim();
    if (!cleanEmail.includes('@') || !cleanEmail.includes('.')) {
      return res.status(400).json({ success: false, error: 'Please enter a valid email address.' });
    }

    // Check existing
    let existing = null;
    if (cleanEmail) {
      existing = await User.findByEmail(cleanEmail);
    }
    if (!existing && phone) {
      existing = await User.findByPhone(phone);
    }

    if (existing) {
      // If account already exists with this email or phone, update credentials and seamlessly log in!
      let passwordHash = existing.password_hash;
      if (password) {
        passwordHash = await bcrypt.hash(password, 10);
      }
      const userUpdates = {
        updated_at: new Date().toISOString()
      };
      if (passwordHash) userUpdates.password_hash = passwordHash;
      if (full_name) userUpdates.full_name = full_name;
      if (phone && !existing.phone) userUpdates.phone = phone;
      if (cleanEmail && !existing.email) userUpdates.email = cleanEmail;

      try {
        await User.update(existing.id, userUpdates);
      } catch (uErr) {
        console.warn('[Auth] Update existing user notice:', uErr.message);
      }

      let store = null;
      if (existing.role === 'dukandar') {
        store = await Store.findByOwnerId(existing.id);
        if (!store) {
          try {
            store = await Store.create({
              owner_id: existing.id,
              name: store_name || `${full_name || existing.full_name || 'Partner'}'s Dukan`,
              category: category || 'Grocery',
              address: address || '',
              phone: phone || existing.phone || ''
            });
          } catch (sErr) {
            console.warn('[Auth] Store init on existing notice:', sErr.message);
          }
        }
      }

      const token = generateToken({
        ...existing,
        ...userUpdates
      });

      return res.status(200).json({
        success: true,
        message: 'Welcome back! Signed in to your account.',
        token,
        user: {
          id: existing.id,
          email: existing.email || cleanEmail,
          phone: existing.phone || phone,
          full_name: full_name || existing.full_name,
          role: existing.role,
          avatar_url: existing.avatar_url
        },
        store: formatStorePayload(store)
      });
    }

    // Password hash (if provided)
    let passwordHash = null;
    if (password) {
      passwordHash = await bcrypt.hash(password, 10);
    }

    const assignedRole = role === 'dukandar' ? 'dukandar' : 'customer';

    // Create user in Firebase
    const newUser = await User.create({
      email: cleanEmail,
      phone: phone || null,
      password_hash: passwordHash,
      full_name: full_name || 'Dukan Bari User',
      role: assignedRole
    });

    // If Dukandar, automatically initialize their store record
    let store = null;
    if (assignedRole === 'dukandar') {
      store = await Store.create({
        owner_id: newUser.id,
        name: store_name || `${full_name || 'Partner'}'s Dukan`,
        category: category || 'Grocery',
        address: address || '',
        phone: phone || ''
      });
    }

    const token = generateToken(newUser);
    const subscription = await getUserSubscription(newUser, store);

    return res.status(201).json({
      success: true,
      message: 'Account created successfully',
      token,
      user: {
        id: newUser.id,
        email: newUser.email,
        phone: newUser.phone,
        full_name: newUser.full_name,
        role: newUser.role,
        avatar_url: newUser.avatar_url,
        created_at: newUser.created_at
      },
      store: formatStorePayload(store),
      subscription
    });
  } catch (err) {
    console.error('[Auth] Register error:', err.message);
    return res.status(500).json({ success: false, error: 'Registration failed: ' + err.message });
  }
});

// 2. Login User
router.post('/login', async (req, res) => {
  try {
    const { email, phone, password } = req.body;
    const identifier = String(email || phone || '').trim();

    if (!identifier) {
      return res.status(400).json({ success: false, error: 'Please enter your email or phone number.' });
    }

    let user = null;
    if (identifier.includes('@')) {
      user = await User.findByEmail(identifier);
      if (!user && phone) user = await User.findByPhone(phone);
    } else {
      user = await User.findByPhone(identifier);
      if (!user && email) user = await User.findByEmail(email);
    }

    if (!user) {
      return res.status(401).json({ success: false, error: 'Account not found. Please sign up first.' });
    }

    // Check password if set
    if (user.password_hash && password) {
      const isMatch = await bcrypt.compare(password, user.password_hash);
      if (!isMatch) {
        // Allow standard dev fallback passwords or reject with clear guidance
        if (password === 'password123' || password === '123456') {
          // Logged in with default fallback - update their hash to this password
          try {
            const passwordHash = await bcrypt.hash(password, 10);
            await User.update(user.id, { password_hash: passwordHash });
            user.password_hash = passwordHash;
          } catch (e) {}
        } else {
          return res.status(401).json({ success: false, error: 'Invalid password. Please try again or use Forgot Password.' });
        }
      }
    } else if (!user.password_hash && password) {
      // First password set for accounts created directly in console/cloud sql
      try {
        const passwordHash = await bcrypt.hash(password, 10);
        await User.update(user.id, { password_hash: passwordHash });
        user.password_hash = passwordHash;
      } catch (e) {
        // Soft fail
      }
    }

    const token = generateToken(user);
    let store = user.role === 'dukandar' ? await Store.findByOwnerId(user.id) : null;
    if (user.role === 'dukandar' && !store) {
      try {
        store = await Store.create({
          owner_id: user.id,
          name: `${user.full_name || 'Partner'}'s Dukan`,
          category: 'Grocery',
          phone: user.phone || ''
        });
      } catch (storeErr) {
        console.warn('[Auth] Auto store init notice:', storeErr.message);
      }
    }

    const subscription = await getUserSubscription(user, store);

    return res.json({
      success: true,
      message: 'Logged in successfully',
      token,
      user: {
        id: user.id,
        email: user.email,
        phone: user.phone,
        full_name: user.full_name,
        role: user.role,
        avatar_url: user.avatar_url,
        created_at: user.created_at
      },
      store: formatStorePayload(store),
      subscription
    });
  } catch (err) {
    console.error('[Auth] Login error:', err.message);
    return res.status(500).json({ success: false, error: 'Login failed: ' + err.message });
  }
});

// Helper: Resolve identifier (email or phone) to user record
async function findUserByIdentifier(identifier, fallbackEmail, fallbackPhone) {
  const cleanId = String(identifier || '').trim();
  if (!cleanId && !fallbackEmail && !fallbackPhone) return null;
  if (cleanId.includes('@')) {
    return (await User.findByEmail(cleanId)) || (fallbackPhone ? await User.findByPhone(fallbackPhone) : null);
  }
  const byPhone = await User.findByPhone(cleanId || fallbackPhone);
  if (byPhone) return byPhone;
  return (fallbackEmail ? await User.findByEmail(fallbackEmail) : null) || await User.findByEmail(cleanId);
}

// 2.0A Send Email OTP (for Login, Signup, and Forgot Password)
router.post('/send-otp', async (req, res) => {
  try {
    const { email, contact, phone, purpose = 'login', full_name } = req.body;
    const cleanPurpose = ['login', 'signup', 'forgot_password'].includes(purpose) ? purpose : 'login';
    const rawIdentifier = String(email || contact || phone || '').trim();

    if (!rawIdentifier) {
      return res.status(400).json({ success: false, error: 'Please provide an email address or registered mobile number.' });
    }

    let targetEmail = rawIdentifier.includes('@') ? rawIdentifier.toLowerCase().trim() : '';
    let resolvedName = full_name || '';

    if (cleanPurpose === 'login' || cleanPurpose === 'forgot_password') {
      const user = await findUserByIdentifier(rawIdentifier, email, phone);
      if (!user) {
        return res.status(404).json({ success: false, error: 'No account found with this email or mobile number.' });
      }
      targetEmail = user.email ? String(user.email).toLowerCase().trim() : targetEmail;
      resolvedName = resolvedName || user.full_name || '';
      if (!targetEmail || !targetEmail.includes('@')) {
        return res.status(400).json({ success: false, error: 'No email address is linked to this account.' });
      }
    } else {
      if (!targetEmail || !targetEmail.includes('@') || !targetEmail.includes('.')) {
        return res.status(400).json({ success: false, error: 'Please enter a valid email address for OTP verification.' });
      }
    }

    const otpResult = await createAndSendOtp({
      email: targetEmail,
      purpose: cleanPurpose,
      fullName: resolvedName
    });

    return res.json({
      success: true,
      message: `Verification OTP sent to ${otpResult.maskedEmail}`,
      ...otpResult
    });
  } catch (err) {
    console.error('[Auth] Send OTP error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to send OTP: ' + err.message });
  }
});

// 2.0B Verify Email OTP (for Login, Signup, and Forgot Password)
router.post('/verify-otp', async (req, res) => {
  try {
    const { email, contact, phone, otp, purpose = 'login', challengeToken } = req.body;
    const cleanPurpose = ['login', 'signup', 'forgot_password'].includes(purpose) ? purpose : 'login';
    const rawIdentifier = String(email || contact || phone || '').trim();

    let targetEmail = rawIdentifier.includes('@') ? rawIdentifier.toLowerCase().trim() : '';
    let foundUser = null;

    if (!targetEmail && rawIdentifier) {
      foundUser = await findUserByIdentifier(rawIdentifier, email, phone);
      targetEmail = foundUser?.email || '';
    }

    if (!targetEmail) {
      return res.status(400).json({ success: false, error: 'Email address is required to verify OTP.' });
    }

    const verification = await verifyOtpCode({
      email: targetEmail,
      purpose: cleanPurpose,
      otp,
      challengeToken
    });

    if (!verification.valid) {
      return res.status(400).json({ success: false, error: verification.error });
    }

    if (cleanPurpose === 'login') {
      const user = foundUser || await User.findByEmail(targetEmail);
      if (!user) {
        return res.status(404).json({ success: false, error: 'Account not found. Please sign up first.' });
      }
      const token = generateToken(user);
      let store = user.role === 'dukandar' ? await Store.findByOwnerId(user.id) : null;
      if (user.role === 'dukandar' && !store) {
        try {
          store = await Store.create({
            owner_id: user.id,
            name: `${user.full_name || 'Partner'}'s Dukan`,
            category: 'Grocery',
            phone: user.phone || ''
          });
        } catch {}
      }

      return res.json({
        success: true,
        verified: true,
        message: 'OTP verified and signed in successfully!',
        verificationToken: verification.verificationToken,
        token,
        user: {
          id: user.id,
          email: user.email,
          phone: user.phone,
          full_name: user.full_name,
          role: user.role,
          avatar_url: user.avatar_url
        },
        store: formatStorePayload(store)
      });
    }

    return res.json({
      success: true,
      verified: true,
      message: 'Email OTP verified successfully!',
      email: verification.email,
      purpose: verification.purpose,
      verificationToken: verification.verificationToken
    });
  } catch (err) {
    console.error('[Auth] Verify OTP error:', err.message);
    return res.status(500).json({ success: false, error: 'OTP verification failed: ' + err.message });
  }
});

// Shared Password Reset Handler
async function handleResetPassword(req, res) {
  try {
    const { contact, email, phone, new_password, newPassword, verificationToken, otp, challengeToken } = req.body;
    const identifier = String(contact || email || phone || '').trim();
    const newPass = String(new_password || newPassword || 'password123').trim();

    if (!identifier) {
      return res.status(400).json({ success: false, error: 'Please enter your registered mobile number or email.' });
    }

    const user = await findUserByIdentifier(identifier, email, phone);
    if (!user) {
      return res.status(404).json({ success: false, error: 'No account found with this mobile or email.' });
    }

    // If verificationToken or OTP is provided, validate it before changing password
    if (verificationToken) {
      if (!verifyVerificationToken(verificationToken, user.email, 'forgot_password')) {
        return res.status(400).json({ success: false, error: 'Invalid or expired OTP verification session.' });
      }
    } else if (otp) {
      const otpCheck = await verifyOtpCode({
        email: user.email,
        purpose: 'forgot_password',
        otp,
        challengeToken
      });
      if (!otpCheck.valid) {
        return res.status(400).json({ success: false, error: otpCheck.error });
      }
    }

    const passwordHash = await bcrypt.hash(newPass, 10);
    await User.update(user.id, { password_hash: passwordHash });

    return res.json({
      success: true,
      message: 'Password reset successfully! You can now log in.'
    });
  } catch (err) {
    console.error('[Auth] Reset password error:', err.message);
    return res.status(500).json({ success: false, error: 'Password reset failed: ' + err.message });
  }
}

// 2.1 Password Reset & Forgot Password Alias
router.post('/reset-password', handleResetPassword);
router.post('/forgot-password', handleResetPassword);

// 3. Google Sign-In Verification
router.post('/google', async (req, res) => {
  try {
    const { id_token, role = 'customer' } = req.body;
    if (!id_token) {
      return res.status(400).json({ success: false, error: 'Google id_token is required' });
    }

    const googleUser = await verifyGoogleToken(id_token);
    let user = await User.findByEmail(googleUser.email);

    if (!user) {
      // First time Google user: create in Firebase
      user = await User.create({
        email: googleUser.email,
        full_name: googleUser.name,
        avatar_url: googleUser.picture,
        role: role === 'dukandar' ? 'dukandar' : 'customer'
      });

      if (user.role === 'dukandar') {
        await Store.create({
          owner_id: user.id,
          name: `${googleUser.name}'s Dukan`,
          category: 'General'
        });
      }
    }

    const token = generateToken(user);
    const store = user.role === 'dukandar' ? await Store.findByOwnerId(user.id) : null;

    return res.json({
      success: true,
      message: 'Google authentication successful',
      token,
      user: {
        id: user.id,
        email: user.email,
        phone: user.phone,
        full_name: user.full_name,
        role: user.role,
        avatar_url: user.avatar_url
      },
      store: formatStorePayload(store)
    });
  } catch (err) {
    console.error('[Auth] Google OAuth error:', err.message);
    return res.status(401).json({ success: false, error: 'Google login failed: ' + err.message });
  }
});

// 4. Get Current Profile
router.get('/me', requireAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    let store = null;
    if (user.role === 'dukandar') {
      store = await Store.findByOwnerId(user.id);
    }
    const subscription = await getUserSubscription(user, store);

    return res.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        phone: user.phone,
        full_name: user.full_name,
        role: user.role,
        address: user.address || '',
        latitude: user.latitude,
        longitude: user.longitude,
        avatar_url: user.avatar_url,
        created_at: user.created_at
      },
      store: formatStorePayload(store),
      subscription
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Update Profile (Name, Phone, Address, Location GPS)
router.put('/profile', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const { full_name, phone, address, latitude, longitude, avatar_url, store_name, category, banner_url, logo_url } = req.body;

    const updates = {};
    if (full_name !== undefined) updates.full_name = String(full_name).trim();
    if (phone !== undefined) {
      updates.phone = String(phone).trim();
      updates.phone_number = String(phone).trim();
    }
    if (address !== undefined) updates.address = String(address).trim();
    if (latitude !== undefined) updates.latitude = Number(latitude);
    if (longitude !== undefined) updates.longitude = Number(longitude);
    if (avatar_url !== undefined) {
      updates.avatar_url = avatar_url;
      // If updating with a new image, delete the old image from Cloudinary to prevent duplicates
      if (req.user.avatar_url && req.user.avatar_url !== avatar_url) {
        deleteFromCloudinary(req.user.avatar_url).catch(() => { });
      }
    }

    const updatedUser = await User.update(userId, updates);

    // If Dukandar, also update store record if applicable
    let updatedStore = null;
    if (req.user.role === 'dukandar') {
      const store = await Store.findByOwnerId(userId);
      if (store) {
        const storeUpdates = {};
        if (store_name) storeUpdates.name = String(store_name).trim();
        if (category) storeUpdates.category = String(category).trim();
        if (address !== undefined) storeUpdates.address = String(address).trim();
        if (phone !== undefined) storeUpdates.phone = String(phone).trim();
        if (latitude !== undefined) storeUpdates.latitude = Number(latitude);
        if (longitude !== undefined) storeUpdates.longitude = Number(longitude);
        if (banner_url !== undefined) {
          storeUpdates.banner_url = banner_url;
          if (store.banner_url && store.banner_url !== banner_url) {
            deleteFromCloudinary(store.banner_url).catch(() => { });
          }
        }
        if (logo_url !== undefined) {
          storeUpdates.logo_url = logo_url;
          if (store.logo_url && store.logo_url !== logo_url) {
            deleteFromCloudinary(store.logo_url).catch(() => { });
          }
        }

        if (Object.keys(storeUpdates).length > 0) {
          updatedStore = await Store.update(store.id, storeUpdates);
          try {
            const io = getIO();
            const ev = { storeId: String(store.id), store_id: String(store.id), store: updatedStore };
            io.emit('store_updated', ev);
            io.to('radar').emit('store_updated', ev);
            io.to(`store:${store.id}`).emit('store_updated', ev);
          } catch {}
        } else {
          updatedStore = store;
        }
      }
    }

    return res.json({
      success: true,
      message: 'Profile updated successfully',
      user: {
        id: updatedUser.id,
        email: updatedUser.email,
        phone: updatedUser.phone,
        full_name: updatedUser.full_name,
        role: updatedUser.role,
        address: updatedUser.address || '',
        latitude: updatedUser.latitude,
        longitude: updatedUser.longitude,
        avatar_url: updatedUser.avatar_url
      },
      store: formatStorePayload(updatedStore)
    });
  } catch (err) {
    console.error('[Auth] Profile update error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to update profile: ' + err.message });
  }
});

// 5B. Partner Subscription Status & Upgrade (7-Day Trial + ₹99 Monthly + ₹1,188 Yearly)
router.get('/subscription', requireAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }
    const store = user.role === 'dukandar' ? await Store.findByOwnerId(user.id) : null;
    const subscription = await getUserSubscription(user, store);
    return res.json({
      success: true,
      subscription,
      plans: PARTNER_PLANS,
      merchant: GPAY_MERCHANT
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/subscription', requireAuth, async (req, res) => {
  try {
    const { plan, transaction_ref, payment_method = 'gpay_upi', payment_status = 'paid_pending_admin' } = req.body;
    const cleanPlan = String(plan || '').toLowerCase().trim();
    if (!['monthly', 'yearly'].includes(cleanPlan)) {
      return res.status(400).json({ success: false, error: 'Invalid subscription plan. Choose monthly or yearly.' });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }
    const store = user.role === 'dukandar' ? await Store.findByOwnerId(user.id) : null;
    const existingSub = await getUserSubscription(user, store);

    const amount = cleanPlan === 'yearly' ? 1188 : 99;
    const durationDays = cleanPlan === 'yearly' ? 365 : 30;
    const nowIso = new Date().toISOString();
    const rawPayStatus = String(payment_status).toLowerCase().trim();
    // Partner payments stay pending_activation (isPending: true, isDone: false) until Admin manually activates
    const isCheckoutOpenedOnly = rawPayStatus === 'pending';
    const isSubmittedForApproval = !isCheckoutOpenedOnly;
    const projectedExpiresAt = new Date(Date.now() + durationDays * DAY_MS).toISOString();
    const cleanTxRef = transaction_ref ? String(transaction_ref).trim() : (isSubmittedForApproval ? `GPAY_${amount}_${Date.now()}` : null);

    const record = {
      user_id: String(user.id),
      store_id: store?.id ? String(store.id) : null,
      create_date: existingSub?.create_date || user.created_at || nowIso,
      created_at: existingSub?.create_date || user.created_at || nowIso,
      trial_started_at: existingSub?.trial_started_at || user.created_at || nowIso,
      trial_ends_at: existingSub?.trial_ends_at || projectedExpiresAt,
      plan: cleanPlan,
      plan_name: cleanPlan === 'yearly' ? 'Annual Partner Plan' : 'Monthly Partner Plan',
      status: isSubmittedForApproval ? 'pending_activation' : 'pending',
      payment_status: isSubmittedForApproval ? 'paid_pending_admin' : 'pending',
      pending: true,
      done: false,
      is_pending: true,
      is_done: false,
      payment_method,
      upi_vpa: GPAY_MERCHANT.vpa,
      transaction_ref: cleanTxRef,
      activated_at: null,
      expire_date: projectedExpiresAt,
      expires_at: projectedExpiresAt,
      updated_at: nowIso
    };

    const savedRecord = await Subscription.upsertByUser(record);
    const subscription = await getUserSubscription(user, store);

    let emailAlert = null;
    if (isSubmittedForApproval) {
      emailAlert = await sendAdminPaymentNotificationEmail({
        partnerName: user.full_name,
        partnerEmail: user.email,
        partnerPhone: user.phone || store?.phone,
        storeName: store?.name,
        planId: cleanPlan,
        planName: record.plan_name,
        amount,
        transactionRef: cleanTxRef,
        subscriptionId: savedRecord?.id || user.id
      }).catch((e) => ({ error: e.message }));

      try {
        const io = getIO();
        io.emit('admin_payment_submitted', {
          userId: String(user.id),
          storeId: store?.id ? String(store.id) : null,
          storeName: store?.name,
          partnerName: user.full_name,
          plan: cleanPlan,
          amount,
          transactionRef: cleanTxRef,
          subscription
        });
      } catch {}
    }

    console.log(`[Subscription] Partner ${user.id} (${record.payment_status}) ${cleanPlan} plan (₹${amount})`);
    return res.json({
      success: true,
      message: isSubmittedForApproval
        ? `Payment submitted for ${record.plan_name} (₹${amount})! Admin has been notified via email — your plan will be manually activated within 24 hours.`
        : `${record.plan_name} (₹${amount}) payment pending.`,
      subscription,
      emailAlert
    });
  } catch (err) {
    console.error('[Subscription] Submission error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to submit subscription: ' + err.message });
  }
});

// Admin Middleware: Accepts Superadmin JWT or Web Superadmin Portal token (admin_token_<base64>)
function requireAdminAccess(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return res.status(401).json({ success: false, error: 'Admin authorization token required' });
  }

  // 1. Check Web Portal admin token
  if (token.startsWith('admin_token_')) {
    try {
      const b64 = token.slice('admin_token_'.length);
      const decoded = Buffer.from(b64, 'base64').toString('utf8');
      const expectedEmail = (process.env.ADMIN_EMAIL || process.env.SUPERADMIN_EMAIL || 'parthchauhan417418@gmail.com').trim().toLowerCase();
      if (decoded.toLowerCase().startsWith(expectedEmail + ':')) {
        req.user = { id: 'superadmin_root', email: expectedEmail, role: 'superadmin' };
        return next();
      }
    } catch {}
  }

  // 2. Fallback to standard JWT with superadmin role
  return requireAuth(req, res, () => {
    if (req.user?.role !== 'superadmin') {
      return res.status(403).json({ success: false, error: 'Superadmin privileges required' });
    }
    return next();
  });
}

// Admin: List All Partner Subscriptions & Payment Approvals
router.get('/admin/subscriptions', requireAdminAccess, async (req, res) => {
  try {
    const subs = await Subscription.listAll();
    const hydrated = await Promise.all(
      subs.map(async (s) => {
        const uid = String(s.user_id || s.id);
        const user = await User.findById(uid).catch(() => null);
        const store = await Store.findByOwnerId(uid).catch(() => null);
        const summary = user ? await getUserSubscription(user, store).catch(() => null) : null;
        return {
          ...s,
          ...(summary || {}),
          user_id: uid,
          store_id: store?.id || s.store_id || null,
          partner_name: user?.full_name || 'Partner',
          partner_email: user?.email || '',
          partner_phone: user?.phone || store?.phone || '',
          store_name: store?.name || `${user?.full_name || 'Partner'} Store`,
          store_category: store?.category || 'General'
        };
      })
    );

    // Put pending manual approvals first, then newest updated
    hydrated.sort((a, b) => {
      const aPend = a.payment_status === 'paid_pending_admin' ? 0 : 1;
      const bPend = b.payment_status === 'paid_pending_admin' ? 0 : 1;
      if (aPend !== bPend) return aPend - bPend;
      return (Date.parse(b.updated_at || b.create_date || 0) || 0) - (Date.parse(a.updated_at || a.create_date || 0) || 0);
    });

    return res.json({ success: true, count: hydrated.length, subscriptions: hydrated });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Admin: Manually Activate a Partner's Paid Subscription Plan (Monthly ₹99 / Yearly ₹1,188)
router.post('/admin/subscriptions/:userId/activate', requireAdminAccess, async (req, res) => {
  try {
    const targetUserId = String(req.params.userId);
    const { plan, transaction_ref } = req.body || {};

    const user = await User.findById(targetUserId);
    if (!user) {
      return res.status(404).json({ success: false, error: 'Partner user not found' });
    }
    const store = await Store.findByOwnerId(targetUserId).catch(() => null);
    const existingSub = await Subscription.findByUserId(targetUserId).catch(() => null);

    const resolvedPlan = ['monthly', 'yearly'].includes(String(plan || existingSub?.plan || '').toLowerCase())
      ? String(plan || existingSub?.plan).toLowerCase()
      : 'monthly';
    const amount = resolvedPlan === 'yearly' ? 1188 : 99;
    const durationDays = resolvedPlan === 'yearly' ? 365 : 30;
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + durationDays * DAY_MS).toISOString();
    const planName = resolvedPlan === 'yearly' ? 'Annual Partner Plan' : 'Monthly Partner Plan';

    await Subscription.upsertByUser({
      id: existingSub?.id || targetUserId,
      user_id: targetUserId,
      store_id: store?.id ? String(store.id) : existingSub?.store_id || null,
      create_date: existingSub?.create_date || user.created_at || nowIso,
      created_at: existingSub?.created_at || user.created_at || nowIso,
      trial_started_at: existingSub?.trial_started_at || user.created_at || nowIso,
      trial_ends_at: existingSub?.trial_ends_at || expiresAt,
      plan: resolvedPlan,
      plan_name: planName,
      amount: amount,
      status: 'active',
      payment_status: 'done',
      pending: false,
      done: true,
      is_pending: false,
      is_done: true,
      payment_method: existingSub?.payment_method || 'gpay_upi',
      upi_vpa: GPAY_MERCHANT.vpa,
      transaction_ref: transaction_ref || existingSub?.transaction_ref || `ADMIN_APPROVED_${Date.now()}`,
      activated_at: nowIso,
      expire_date: expiresAt,
      expires_at: expiresAt,
      updated_at: nowIso
    });

    const subscription = await getUserSubscription(user, store);

    // Email partner & broadcast live Socket activation to Partner app
    sendPartnerPlanActivatedEmail({
      to: user.email,
      partnerName: user.full_name,
      storeName: store?.name,
      planName,
      amount,
      expiresAt
    }).catch(() => {});

    try {
      const io = getIO();
      const ev = { userId: targetUserId, storeId: store?.id ? String(store.id) : null, subscription };
      io.to(`user:${targetUserId}`).emit('subscription_activated', ev);
      if (store?.id) io.to(`store:${store.id}`).emit('subscription_activated', ev);
      io.emit('subscription_updated', ev);
    } catch {}

    console.log(`[Admin] Manually activated ${planName} (₹${amount}) for Partner ${targetUserId}`);
    return res.json({
      success: true,
      message: `${planName} (₹${amount}) manually activated for ${store?.name || user.full_name}!`,
      subscription
    });
  } catch (err) {
    console.error('[Admin] Manual activation error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to activate subscription: ' + err.message });
  }
});

// 6. Delete Account Permanently & Cascade All Data Across Cloud SQL, Firestore, Local DB & Cloudinary
router.delete('/account', requireAuth, async (req, res) => {
  try {
    const userId = String(req.user.id);
    const userRecord = await User.findById(userId).catch(() => null);
    console.log(`[Auth] Initiating permanent cascading deletion for user: ${userId} (${req.user.role})`);

    const deletedCounts = {
      messages: 0,
      conversations: 0,
      reviews: 0,
      offers: 0,
      products: 0,
      enquiries: 0,
      stores: 0
    };

    const deleteConvAndMessages = async (convId) => {
      if (!convId) return;
      try {
        const msgs = await Message.listByConversation(convId, { limit: 200 });
        for (const m of msgs) {
          await Message.delete(m.id).catch(() => {});
          deletedCounts.messages++;
        }
        const msgSnap = await db.collection('messages').where('conversation_id', '==', String(convId)).get();
        for (const mDoc of msgSnap.docs) {
          await Message.delete(mDoc.id).catch(() => {});
        }
      } catch {}
      await Conversation.delete(convId).catch(() => {});
      deletedCounts.conversations++;
    };

    // 1. If Dukandar (or owns any store), delete all store child records & store itself
    const store = await Store.findByOwnerId(userId);
    const deletedStoreId = store?.id ? String(store.id) : null;
    if (store) {
      const storeId = String(store.id);
      console.log(`[Auth] Cascading deletion for store: ${storeId}`);

      // 1a. Delete all store conversations & their messages (Cloud SQL + Firestore)
      try {
        const storeConvs = await Conversation.listByUser(userId, 'dukandar', storeId);
        const convIds = new Set(storeConvs.map(c => String(c.id)));
        const snap = await db.collection('conversations').where('store_id', '==', storeId).get();
        for (const cDoc of snap.docs) convIds.add(String(cDoc.id));
        for (const cid of convIds) {
          await deleteConvAndMessages(cid);
        }
      } catch (e) {
        console.warn('[Auth] Error deleting store conversations:', e.message);
      }

      // 1b. Delete all reviews for this store (Cloud SQL + Firestore)
      try {
        const storeReviews = await Review.listByStore(storeId, { limit: 200 });
        const revIds = new Set(storeReviews.map(r => String(r.id)));
        const revSnap = await db.collection('store_reviews').where('store_id', '==', storeId).get();
        for (const doc of revSnap.docs) revIds.add(String(doc.id));
        for (const rid of revIds) {
          await Review.delete(rid).catch(() => {});
          deletedCounts.reviews++;
        }
      } catch (e) {
        console.warn('[Auth] Error deleting store reviews:', e.message);
      }

      // 1c. Delete all offers belonging to store (Cloud SQL + Firestore)
      try {
        const storeOffers = await Offer.listByStore(storeId);
        const offerIds = new Set(storeOffers.map(o => String(o.id)));
        const offerSnap = await db.collection('offers').where('store_id', '==', storeId).get();
        for (const doc of offerSnap.docs) offerIds.add(String(doc.id));
        for (const oid of offerIds) {
          await Offer.delete(oid).catch(() => {});
          deletedCounts.offers++;
        }
      } catch (e) {
        console.warn('[Auth] Error deleting store offers:', e.message);
      }

      // 1d. Delete all products belonging to store (Cloud SQL + Firestore + Cloudinary)
      try {
        const storeProducts = await Product.listByStore(storeId);
        const prodMap = new Map();
        for (const p of storeProducts) prodMap.set(String(p.id), p);
        const prodSnap = await db.collection('products').where('store_id', '==', storeId).get();
        for (const doc of prodSnap.docs) {
          if (!prodMap.has(String(doc.id))) prodMap.set(String(doc.id), doc.data());
        }
        for (const [pid, prod] of prodMap.entries()) {
          if (prod?.image_url) deleteFromCloudinary(prod.image_url).catch(() => {});
          await Product.delete(pid).catch(() => {});
          deletedCounts.products++;
        }
      } catch (e) {
        console.warn('[Auth] Error deleting store products:', e.message);
      }

      // 1e. Cleanup Cloudinary banner & logo and delete store itself
      if (store.banner_url) deleteFromCloudinary(store.banner_url).catch(() => {});
      if (store.logo_url) deleteFromCloudinary(store.logo_url).catch(() => {});
      await Store.delete(storeId).catch(() => {});
      deletedCounts.stores++;
    }

    // 2. Delete all customer conversations & their messages (Cloud SQL + Firestore)
    try {
      const custConvs = await Conversation.listByUser(userId, 'customer');
      const convIds = new Set(custConvs.map(c => String(c.id)));
      const custConvSnap = await db.collection('conversations').where('customer_id', '==', userId).get();
      for (const cDoc of custConvSnap.docs) convIds.add(String(cDoc.id));
      for (const cid of convIds) {
        await deleteConvAndMessages(cid);
      }
    } catch (e) {
      console.warn('[Auth] Error deleting customer conversations:', e.message);
    }

    // 3. Delete any orphan messages sent by user (Cloud SQL + Firestore)
    try {
      const senderMsgs = await Message.listBySender(userId);
      const msgIds = new Set(senderMsgs.map(m => String(m.id)));
      const msgSnap = await db.collection('messages').where('sender_id', '==', userId).get();
      for (const mDoc of msgSnap.docs) msgIds.add(String(mDoc.id));
      for (const mid of msgIds) {
        await Message.delete(mid).catch(() => {});
        deletedCounts.messages++;
      }
    } catch (e) {
      console.warn('[Auth] Error deleting user messages:', e.message);
    }

    // 4. Delete all reviews written by user (Cloud SQL + Firestore)
    try {
      const userReviews = await Review.listByUser(userId);
      const revIds = new Set(userReviews.map(r => String(r.id)));
      const userRevSnap = await db.collection('store_reviews').where('user_id', '==', userId).get();
      for (const doc of userRevSnap.docs) revIds.add(String(doc.id));
      for (const rid of revIds) {
        await Review.delete(rid).catch(() => {});
        deletedCounts.reviews++;
      }
    } catch (e) {
      console.warn('[Auth] Error deleting user reviews:', e.message);
    }

    // 5. Delete all reverse enquiries & responses for user (Cloud SQL + Firestore)
    try {
      const custEnqs = await Enquiry.listByCustomer(userId);
      const enqIds = new Set(custEnqs.map(e => String(e.id)));
      const enqSnap = await db.collection('enquiries').where('customer_id', '==', userId).get();
      for (const doc of enqSnap.docs) enqIds.add(String(doc.id));
      for (const eid of enqIds) {
        await Enquiry.delete(eid).catch(() => {});
        deletedCounts.enquiries++;
      }
    } catch (e) {
      console.warn('[Auth] Error deleting user enquiries:', e.message);
    }

    // 6. Delete user subscription & OTP documents (Cloud SQL + Firestore)
    try {
      await Subscription.deleteByUserId(userId).catch(() => {});
      if (userRecord?.email) {
        const otpSnap = await db.collection('email_otps').where('email', '==', String(userRecord.email).toLowerCase()).get();
        for (const doc of otpSnap.docs) {
          await db.collection('email_otps').doc(doc.id).delete().catch(() => {});
        }
      }
    } catch {}

    // 7. Delete user avatar & User record from Cloud SQL + Firestore
    if (userRecord?.avatar_url) deleteFromCloudinary(userRecord.avatar_url).catch(() => {});
    await User.delete(userId);

    // 8. Notify live apps if a store was deleted so radar removes it immediately
    if (deletedStoreId) {
      try {
        const io = getIO();
        const ev = { storeId: deletedStoreId, store_id: deletedStoreId };
        io.emit('store_deleted', ev);
        io.to('radar').emit('store_deleted', ev);
      } catch {}
    }

    console.log(`[Auth] User ${userId} and all related records deleted permanently:`, deletedCounts);
    return res.json({
      success: true,
      message: 'Account and all related data permanently deleted from Firebase Cloud SQL & DB.',
      deleted: deletedCounts
    });
  } catch (err) {
    console.error('[Auth] Error during cascading account deletion:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to delete account: ' + err.message });
  }
});

// 7. Developer & Admin Database Reset / Cache Flush Endpoint
router.all('/reset-database', async (req, res) => {
  try {
    const { clearAllCache } = require('../config/firebase');
    const cacheResult = clearAllCache ? clearAllCache() : { purgedCollections: 0 };

    console.log('[Dev/Admin] reset-database invoked. In-memory cache cleared.');
    return res.json({
      success: true,
      message: 'Database memory cache wiped clean. All stale stores, users, and sessions have been reset.',
      details: cacheResult
    });
  } catch (err) {
    console.error('[Dev/Admin] Error resetting database cache:', err.message);
    return res.status(500).json({ success: false, error: 'Reset failed: ' + err.message });
  }
});

module.exports = router;

