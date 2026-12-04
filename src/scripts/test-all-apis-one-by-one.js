/**
 * Dukan Bari / LocalSetu - Complete One-by-One API & Firebase Data Connect Verification Script
 *
 * Tests EVERY backend API endpoint sequentially AND verifies real persistence in Firebase Data Connect (Cloud SQL PostgreSQL).
 * Covers:
 *  - Health & Firebase Data Connect Status
 *  - Signup Email OTP -> Verify OTP -> Register (Customer & Dukandar) -> Verify in Firebase Data Connect
 *  - Password Login (Email & Phone) & OTP Login (Email & Phone)
 *  - Forgot Password Email OTP -> Verify OTP -> Reset Password -> Login with New Password
 *  - Profile Read/Update
 *  - Stores CRUD + GPS Radar + Live Toggle -> Verify in Firebase Data Connect
 *  - Products CRUD + Search -> Verify in Firebase Data Connect
 *  - Offers CRUD -> Verify in Firebase Data Connect
 *  - Enquiries + Bids -> Verify in Firebase Data Connect
 *  - Conversations + Messages -> Verify in Firebase Data Connect
 *  - Reviews -> Verify in Firebase Data Connect
 *  - Cloudinary Image Upload & Delete
 *  - Cascading Test Account Cleanup
 *
 * Usage:
 *   node src/scripts/test-all-apis-one-by-one.js
 *   node src/scripts/test-all-apis-one-by-one.js --url=https://dukan-bari-backend.onrender.com
 */

require('dotenv').config();
const { executeDataConnect, toUUID } = require('../config/dataconnect');

const argUrl = process.argv.find((a) => a.startsWith('--url='));
const SERVER_ROOT = (argUrl ? argUrl.split('=')[1] : 'http://localhost:5000').replace(/\/+$/, '');
const API_BASE = `${SERVER_ROOT}/api`;

const TINY_PNG_BASE64 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let passed = 0;
let failed = 0;
const report = [];

function record(stepName, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`  ✅ [PASS] ${stepName}${detail ? ` — ${detail}` : ''}`);
    report.push({ stepName, status: 'PASS', detail });
  } else {
    failed++;
    console.error(`  ❌ [FAIL] ${stepName}${detail ? ` — ${detail}` : ''}`);
    report.push({ stepName, status: 'FAIL', detail });
  }
}

async function req(url, method = 'GET', body = null, token = null) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = { rawText: await res.text().catch(() => '') };
  }
  return { status: res.status, ok: res.ok, data };
}

async function main() {
  console.log('====================================================================');
  console.log(`  DUKAN BARI ONE-BY-ONE API + FIREBASE DB VERIFICATION SUITE`);
  console.log(`  Target Backend: ${SERVER_ROOT}`);
  console.log('====================================================================\n');

  const ts = Date.now();
  const custEmail = `api_cust_${ts}@example.com`;
  const custPhone = `97${String(ts).slice(-8)}`;
  const shopEmail = `api_shop_${ts}@example.com`;
  const shopPhone = `96${String(ts).slice(-8)}`;
  const initialPass = 'TestPass@123';
  const resetPass = 'NewPass@456';

  let custToken = null;
  let custId = null;
  let shopToken = null;
  let shopUserId = null;
  let storeId = null;
  let productId = null;
  let offerId = null;
  let enquiryId = null;
  let convId = null;

  // ------------------------------------------------------------------
  // 1. HEALTH CHECK
  // ------------------------------------------------------------------
  console.log('--- 1. PLATFORM HEALTH & FIREBASE STATUS ---');
  const h = await req(`${SERVER_ROOT}/health`);
  record(
    'GET /health',
    h.ok && h.data.status === 'online',
    `Version: ${h.data.version || 'old'}, DataConnectReady: ${h.data.dataConnectReady}`
  );

  // ------------------------------------------------------------------
  // 2. CUSTOMER SIGNUP WITH EMAIL OTP + FIREBASE DB CHECK
  // ------------------------------------------------------------------
  console.log('\n--- 2. CUSTOMER SIGNUP (EMAIL OTP + REGISTER + FIREBASE CHECK) ---');
  const sendCustOtp = await req(`${API_BASE}/auth/send-otp`, 'POST', {
    email: custEmail,
    full_name: 'API Test Customer',
    purpose: 'signup',
  });
  record(
    'POST /auth/send-otp (Customer Signup)',
    sendCustOtp.ok && !!sendCustOtp.data.challengeToken,
    `Mode: ${sendCustOtp.data.deliveryMode}, OTP: ${sendCustOtp.data.devOtp || 'sent to mail'}`
  );

  if (sendCustOtp.data.devOtp) {
    const verifyCustOtp = await req(`${API_BASE}/auth/verify-otp`, 'POST', {
      email: custEmail,
      otp: sendCustOtp.data.devOtp,
      purpose: 'signup',
      challengeToken: sendCustOtp.data.challengeToken,
    });
    record('POST /auth/verify-otp (Customer Signup)', verifyCustOtp.ok && verifyCustOtp.data.verified === true);
  }

  const regCust = await req(`${API_BASE}/auth/register`, 'POST', {
    email: custEmail,
    phone: custPhone,
    password: initialPass,
    full_name: 'API Test Customer',
    role: 'customer',
  });
  custToken = regCust.data.token;
  custId = regCust.data.user?.id;
  record('POST /auth/register (Customer)', regCust.ok && !!custToken && !!custId, `User ID: ${custId}`);

  // Verify customer physically exists in Firebase Data Connect Cloud SQL
  if (custId) {
    const dcCust = await executeDataConnect(
      `query ($id: UUID!) { users(where: { id: { eq: $id } }) { id email phone role } }`,
      { id: toUUID(custId) }
    );
    record(
      'FIREBASE DB VERIFY: Customer stored in Cloud SQL',
      dcCust.data?.users?.length === 1 && dcCust.data.users[0].email === custEmail,
      `CloudSQL ID: ${dcCust.data?.users?.[0]?.id}`
    );
  }

  // ------------------------------------------------------------------
  // 3. SHOPKEEPER SIGNUP WITH EMAIL OTP + FIREBASE STORE CHECK
  // ------------------------------------------------------------------
  console.log('\n--- 3. SHOPKEEPER SIGNUP (EMAIL OTP + STORE INIT + FIREBASE CHECK) ---');
  const sendShopOtp = await req(`${API_BASE}/auth/send-otp`, 'POST', {
    email: shopEmail,
    full_name: 'API Test Merchant',
    purpose: 'signup',
  });
  record(
    'POST /auth/send-otp (Shopkeeper Signup)',
    sendShopOtp.ok && !!sendShopOtp.data.challengeToken,
    `Mode: ${sendShopOtp.data.deliveryMode}`
  );

  if (sendShopOtp.data.devOtp) {
    const verifyShopOtp = await req(`${API_BASE}/auth/verify-otp`, 'POST', {
      email: shopEmail,
      otp: sendShopOtp.data.devOtp,
      purpose: 'signup',
      challengeToken: sendShopOtp.data.challengeToken,
    });
    record('POST /auth/verify-otp (Shopkeeper Signup)', verifyShopOtp.ok && verifyShopOtp.data.verified === true);
  }

  const regShop = await req(`${API_BASE}/auth/register`, 'POST', {
    email: shopEmail,
    phone: shopPhone,
    password: initialPass,
    full_name: 'API Test Merchant',
    store_name: `API Test Store ${ts}`,
    category: 'Grocery',
    address: 'Surat Market',
    role: 'dukandar',
  });
  shopToken = regShop.data.token;
  shopUserId = regShop.data.user?.id;
  storeId = regShop.data.store?.id;
  record(
    'POST /auth/register (Dukandar + Store)',
    regShop.ok && !!shopToken && !!storeId,
    `User: ${shopUserId}, Store: ${storeId}`
  );

  if (storeId) {
    const dcStore = await executeDataConnect(
      `query ($id: UUID!) { stores(where: { id: { eq: $id } }) { id name ownerId } }`,
      { id: toUUID(storeId) }
    );
    record(
      'FIREBASE DB VERIFY: Store stored in Cloud SQL',
      dcStore.data?.stores?.length === 1,
      `CloudSQL Store: ${dcStore.data?.stores?.[0]?.name}`
    );
  }

  // ------------------------------------------------------------------
  // 4. LOGIN (PASSWORD + PHONE + EMAIL OTP LOGIN)
  // ------------------------------------------------------------------
  console.log('\n--- 4. LOGIN (PASSWORD, PHONE & EMAIL OTP) ---');
  const loginCustEmail = await req(`${API_BASE}/auth/login`, 'POST', { email: custEmail, password: initialPass });
  record('POST /auth/login (Customer Email)', loginCustEmail.ok && !!loginCustEmail.data.token);

  const loginCustPhone = await req(`${API_BASE}/auth/login`, 'POST', { phone: custPhone, password: initialPass });
  record('POST /auth/login (Customer Phone)', loginCustPhone.ok && !!loginCustPhone.data.token);

  const loginShopPhone = await req(`${API_BASE}/auth/login`, 'POST', { phone: shopPhone, password: initialPass });
  record('POST /auth/login (Dukandar Phone)', loginShopPhone.ok && !!loginShopPhone.data.store?.id);

  // OTP Login
  const sendLoginOtp = await req(`${API_BASE}/auth/send-otp`, 'POST', {
    contact: custPhone,
    purpose: 'login',
  });
  record('POST /auth/send-otp (Login via Phone -> Email)', sendLoginOtp.ok && sendLoginOtp.data.email === custEmail);

  if (sendLoginOtp.data.devOtp) {
    const verifyLoginOtp = await req(`${API_BASE}/auth/verify-otp`, 'POST', {
      contact: custPhone,
      otp: sendLoginOtp.data.devOtp,
      purpose: 'login',
      challengeToken: sendLoginOtp.data.challengeToken,
    });
    record(
      'POST /auth/verify-otp (OTP Login -> JWT)',
      verifyLoginOtp.ok && !!verifyLoginOtp.data.token && verifyLoginOtp.data.user?.id === custId
    );
  }

  // ------------------------------------------------------------------
  // 5. FORGOT PASSWORD (SEND OTP -> VERIFY -> RESET -> LOGIN NEW PASS)
  // ------------------------------------------------------------------
  console.log('\n--- 5. FORGOT PASSWORD (EMAIL OTP -> VERIFY -> RESET) ---');
  const sendForgotOtp = await req(`${API_BASE}/auth/send-otp`, 'POST', {
    contact: custEmail,
    purpose: 'forgot_password',
  });
  record('POST /auth/send-otp (Forgot Password)', sendForgotOtp.ok && !!sendForgotOtp.data.challengeToken);

  let resetVerifyToken = null;
  if (sendForgotOtp.data.devOtp) {
    const verifyForgot = await req(`${API_BASE}/auth/verify-otp`, 'POST', {
      email: custEmail,
      otp: sendForgotOtp.data.devOtp,
      purpose: 'forgot_password',
      challengeToken: sendForgotOtp.data.challengeToken,
    });
    resetVerifyToken = verifyForgot.data.verificationToken;
    record('POST /auth/verify-otp (Forgot Password)', verifyForgot.ok && !!resetVerifyToken);
  }

  const doReset = await req(`${API_BASE}/auth/reset-password`, 'POST', {
    contact: custEmail,
    newPassword: resetPass,
    verificationToken: resetVerifyToken,
  });
  record('POST /auth/reset-password (With Verification Token)', doReset.ok);

  const loginNewPass = await req(`${API_BASE}/auth/login`, 'POST', { email: custEmail, password: resetPass });
  record('POST /auth/login (Verify New Password Works)', loginNewPass.ok && !!loginNewPass.data.token);

  const aliasForgot = await req(`${API_BASE}/auth/forgot-password`, 'POST', {
    contact: shopPhone,
    newPassword: resetPass,
  });
  record('POST /auth/forgot-password (Shopkeeper Alias)', aliasForgot.ok);

  // ------------------------------------------------------------------
  // 6. PROFILE & STORES CRUD
  // ------------------------------------------------------------------
  console.log('\n--- 6. AUTH PROFILE & STORES CRUD ---');
  const meCust = await req(`${API_BASE}/auth/me`, 'GET', null, custToken);
  record('GET /auth/me (Customer)', meCust.ok && meCust.data.user?.id === custId);

  const profUpdate = await req(
    `${API_BASE}/auth/profile`,
    'PUT',
    { full_name: 'API Test Customer Updated', address: 'Vesu, Surat', latitude: 21.14, longitude: 72.77 },
    custToken
  );
  record('PUT /auth/profile (Customer)', profUpdate.ok && profUpdate.data.user?.full_name === 'API Test Customer Updated');

  const listStores = await req(`${API_BASE}/stores`);
  record('GET /stores', listStores.ok && Array.isArray(listStores.data.stores), `Count: ${listStores.data.count}`);

  const nearbyStores = await req(`${API_BASE}/stores?lat=21.1702&lng=72.8311&radius=10`);
  record('GET /stores (GPS Radar)', nearbyStores.ok && Array.isArray(nearbyStores.data.stores));

  if (storeId) {
    const getStore = await req(`${API_BASE}/stores/${storeId}`);
    record('GET /stores/:id', getStore.ok && getStore.data.store?.id === storeId);

    const updStore = await req(
      `${API_BASE}/stores/${storeId}`,
      'PUT',
      { name: `Updated Store ${ts}`, city: 'Surat', latitude: 21.1702, longitude: 72.8311 },
      shopToken
    );
    record('PUT /stores/:id', updStore.ok && updStore.data.store?.name === `Updated Store ${ts}`);

    const toggleOff = await req(`${API_BASE}/stores/${storeId}/status`, 'PATCH', { is_live_open: false }, shopToken);
    const toggleOn = await req(`${API_BASE}/stores/${storeId}/status`, 'PATCH', { is_live_open: true }, shopToken);
    record('PATCH /stores/:id/status', toggleOff.ok && toggleOff.data.is_live_open === false && toggleOn.data.is_live_open === true);
  }

  // ------------------------------------------------------------------
  // 7. PRODUCTS CRUD + FIREBASE DB CHECK
  // ------------------------------------------------------------------
  console.log('\n--- 7. PRODUCTS CRUD + FIREBASE VERIFICATION ---');
  if (storeId) {
    const addProd = await req(
      `${API_BASE}/products`,
      'POST',
      { store_id: storeId, name: `Sugar 1kg ${ts}`, price: 48, offer_price: 44, category: 'Grocery', in_stock: true },
      shopToken
    );
    productId = addProd.data.product?.id;
    record('POST /products', addProd.ok && !!productId, `ID: ${productId}`);

    const listProd = await req(`${API_BASE}/products/store/${storeId}`);
    record('GET /products/store/:storeId', listProd.ok && listProd.data.products.some((p) => p.id === productId));

    const searchProd = await req(`${API_BASE}/products/search?q=${ts}`);
    record('GET /products/search', searchProd.ok && searchProd.data.products.some((p) => p.id === productId));

    const updProd = await req(`${API_BASE}/products/${productId}`, 'PUT', { price: 50, offer_price: 45 }, shopToken);
    record('PUT /products/:id', updProd.ok && updProd.data.product?.price === 50);

    const dcProd = await executeDataConnect(
      `query ($id: UUID!) { products(where: { id: { eq: $id } }) { id name price } }`,
      { id: toUUID(productId) }
    );
    record('FIREBASE DB VERIFY: Product in Cloud SQL', dcProd.data?.products?.[0]?.price === 50);
  }

  // ------------------------------------------------------------------
  // 8. OFFERS CRUD + FIREBASE DB CHECK
  // ------------------------------------------------------------------
  console.log('\n--- 8. OFFERS CRUD + FIREBASE VERIFICATION ---');
  if (storeId) {
    const addOffer = await req(
      `${API_BASE}/offers`,
      'POST',
      { store_id: storeId, title: `Flash Deal ${ts}`, discount_tag: '25% OFF', radius_km: 5 },
      shopToken
    );
    offerId = addOffer.data.offer?.id;
    record('POST /offers', addOffer.ok && !!offerId);

    const listOffers = await req(`${API_BASE}/offers`);
    record('GET /offers', listOffers.ok && Array.isArray(listOffers.data.offers));

    const storeOffers = await req(`${API_BASE}/offers/store/${storeId}`);
    record('GET /offers/store/:storeId', storeOffers.ok && storeOffers.data.offers.some((o) => o.id === offerId));

    const updOffer = await req(`${API_BASE}/offers/${offerId}`, 'PUT', { title: `Updated Deal ${ts}` }, shopToken);
    record('PUT /offers/:id', updOffer.ok && updOffer.data.offer?.title === `Updated Deal ${ts}`);

    const dcOffer = await executeDataConnect(
      `query ($id: UUID!) { offers(where: { id: { eq: $id } }) { id title } }`,
      { id: toUUID(offerId) }
    );
    record('FIREBASE DB VERIFY: Offer in Cloud SQL', dcOffer.data?.offers?.[0]?.title === `Updated Deal ${ts}`);
  }

  // ------------------------------------------------------------------
  // 9. ENQUIRIES & BIDS CRUD
  // ------------------------------------------------------------------
  console.log('\n--- 9. ENQUIRIES & BIDS CRUD ---');
  const addEnq = await req(
    `${API_BASE}/enquiries`,
    'POST',
    { query: `Need Fresh Paneer ${ts}`, category: 'Dairy', budget: 200, latitude: 21.1702, longitude: 72.8311 },
    custToken
  );
  enquiryId = addEnq.data.enquiry?.id;
  record('POST /enquiries', addEnq.ok && !!enquiryId);

  if (enquiryId) {
    const dcEnq = await executeDataConnect(
      `query ($id: UUID!) { enquiries(where: { id: { eq: $id } }) { id query } }`,
      { id: toUUID(enquiryId) }
    );
    record('FIREBASE DB VERIFY: Enquiry in Cloud SQL', dcEnq.data?.enquiries?.length === 1);
  }

  const myEnq = await req(`${API_BASE}/enquiries/my`, 'GET', null, custToken);
  record('GET /enquiries/my', myEnq.ok && myEnq.data.enquiries.some((e) => e.id === enquiryId));

  const nearbyEnq = await req(`${API_BASE}/enquiries/nearby?lat=21.1702&lng=72.8311&radius=10`, 'GET', null, shopToken);
  record('GET /enquiries/nearby', nearbyEnq.ok && Array.isArray(nearbyEnq.data.enquiries));

  if (enquiryId && storeId) {
    const bidRes = await req(
      `${API_BASE}/enquiries/${enquiryId}/bid`,
      'POST',
      { store_id: storeId, price: 185, message: 'Ready at counter!' },
      shopToken
    );
    record('POST /enquiries/:id/bid', bidRes.ok);

    const respList = await req(`${API_BASE}/enquiries/${enquiryId}/responses`, 'GET', null, custToken);
    record('GET /enquiries/:id/responses', respList.ok && respList.data.responses.length > 0);
  }

  // ------------------------------------------------------------------
  // 10. CONVERSATIONS & MESSAGES CRUD
  // ------------------------------------------------------------------
  console.log('\n--- 10. CONVERSATIONS & MESSAGES CRUD ---');
  if (storeId) {
    const startConv = await req(`${API_BASE}/conversations`, 'POST', { store_id: storeId }, custToken);
    convId = startConv.data.conversation?.id;
    record('POST /conversations', startConv.ok && !!convId);

    const listConvs = await req(`${API_BASE}/conversations`, 'GET', null, custToken);
    record('GET /conversations', listConvs.ok && listConvs.data.conversations.some((c) => c.id === convId));

    if (convId) {
      const sendMsg = await req(
        `${API_BASE}/conversations/${convId}/messages`,
        'POST',
        { text: `Hello test ${ts}` },
        custToken
      );
      record('POST /conversations/:id/messages', sendMsg.ok && !!sendMsg.data.message?.id);

      const getMsgs = await req(`${API_BASE}/conversations/${convId}/messages`, 'GET', null, shopToken);
      record('GET /conversations/:id/messages', getMsgs.ok && getMsgs.data.messages.length > 0);

      const dcMsgs = await executeDataConnect(
        `query ($convId: UUID!) { messages(where: { conversationId: { eq: $convId } }) { id text } }`,
        { convId: toUUID(convId) }
      );
      record('FIREBASE DB VERIFY: Messages in Cloud SQL', (dcMsgs.data?.messages?.length || 0) > 0);
    }
  }

  // ------------------------------------------------------------------
  // 11. REVIEWS CRUD
  // ------------------------------------------------------------------
  console.log('\n--- 11. REVIEWS CRUD ---');
  if (storeId) {
    const postRev = await req(
      `${API_BASE}/reviews`,
      'POST',
      { store_id: storeId, rating: 5, comment: `Awesome test review ${ts}` },
      custToken
    );
    record('POST /reviews', postRev.ok && !!postRev.data.review?.id);

    const getRevs = await req(`${API_BASE}/reviews/store/${storeId}`);
    record('GET /reviews/store/:storeId', getRevs.ok && getRevs.data.reviews.length > 0);

    const dcRevs = await executeDataConnect(
      `query ($storeId: UUID!) { storeReviews(where: { storeId: { eq: $storeId } }) { id rating } }`,
      { storeId: toUUID(storeId) }
    );
    record('FIREBASE DB VERIFY: Review in Cloud SQL', (dcRevs.data?.storeReviews?.length || 0) > 0);
  }

  // ------------------------------------------------------------------
  // 11B. SECURITY GUARDS & NEGATIVE FLOW CHECKS + SOCKET.IO CHECK
  // ------------------------------------------------------------------
  console.log('\n--- 11B. AUTH GUARDS, ROLE ENFORCEMENT & SOCKET.IO ---');
  const badPass = await req(`${API_BASE}/auth/login`, 'POST', { email: custEmail, password: 'WrongPassword!99' });
  record('SECURITY: Wrong Password rejected (401)', badPass.status === 401);

  const badOtp = await req(`${API_BASE}/auth/verify-otp`, 'POST', {
    email: custEmail,
    otp: '000000',
    purpose: 'login',
    challengeToken: sendLoginOtp.data.challengeToken,
  });
  record('SECURITY: Invalid OTP rejected (400)', badOtp.status === 400);

  const noAuth = await req(`${API_BASE}/auth/me`);
  record('SECURITY: Unauthenticated /auth/me rejected (401)', noAuth.status === 401);

  const roleGuard = await req(
    `${API_BASE}/products`,
    'POST',
    { store_id: storeId, name: 'Unauthorized Item', price: 10 },
    custToken
  );
  record('SECURITY: Customer blocked from creating Store Product (403)', roleGuard.status === 403);

  try {
    const { io } = require('socket.io-client');
    const socketOk = await new Promise((resolve) => {
      const sock = io(SERVER_ROOT, { auth: { token: shopToken }, transports: ['websocket'] });
      const timer = setTimeout(() => {
        sock.disconnect();
        resolve(false);
      }, 4000);
      sock.on('connect', () => {
        sock.emit('join_store', storeId);
        clearTimeout(timer);
        sock.disconnect();
        resolve(true);
      });
    });
    record('SOCKET.IO: Authenticated Realtime Connection & Store Room Join', socketOk);
  } catch (e) {
    record('SOCKET.IO: Connection test', false, e.message);
  }

  // ------------------------------------------------------------------
  // 12. UPLOAD IMAGE (BASE64) & DELETE
  // ------------------------------------------------------------------
  console.log('\n--- 12. CLOUDINARY UPLOAD & REPLACE/DELETE ---');
  const uploadRes = await req(
    `${API_BASE}/upload/image`,
    'POST',
    { image: TINY_PNG_BASE64, folder: 'dukan-bari/api-test' },
    shopToken
  );
  record('POST /upload/image (Base64)', uploadRes.ok && !!uploadRes.data.url, uploadRes.data.url || uploadRes.data.error);

  if (uploadRes.data?.url) {
    const overwriteRes = await req(
      `${API_BASE}/upload/image`,
      'POST',
      { image: TINY_PNG_BASE64, folder: 'dukan-bari/api-test', existing_url: uploadRes.data.url },
      shopToken
    );
    record('POST /upload/image (Overwrite Existing Cloudinary URL)', overwriteRes.ok && overwriteRes.data.overwritten === true);

    const delUpload = await req(`${API_BASE}/upload`, 'DELETE', { url: overwriteRes.data?.url || uploadRes.data.url }, shopToken);
    record('DELETE /upload', delUpload.ok);
  }

  // ------------------------------------------------------------------
  // 13. DELETE TEST RESOURCES & CLEANUP ACCOUNTS
  // ------------------------------------------------------------------
  console.log('\n--- 13. DELETE CLEANUP (KEEPING FIREBASE DB CLEAN) ---');
  if (productId) {
    const delProd = await req(`${API_BASE}/products/${productId}`, 'DELETE', null, shopToken);
    record('DELETE /products/:id', delProd.ok);
  }
  if (offerId) {
    const delOffer = await req(`${API_BASE}/offers/${offerId}`, 'DELETE', null, shopToken);
    record('DELETE /offers/:id', delOffer.ok);
  }
  if (custToken) {
    const delCust = await req(`${API_BASE}/auth/account`, 'DELETE', null, custToken);
    record('DELETE /auth/account (Customer)', delCust.ok);
  }
  if (shopToken) {
    const delShop = await req(`${API_BASE}/auth/account`, 'DELETE', null, shopToken);
    record('DELETE /auth/account (Dukandar + Store)', delShop.ok);
  }

  console.log('\n====================================================================');
  console.log(`  RESULTS: ${passed} PASSED | ${failed} FAILED (${Math.round((passed / (passed + failed || 1)) * 100)}%)`);
  console.log('====================================================================\n');

  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal suite error:', err);
  process.exit(1);
});

