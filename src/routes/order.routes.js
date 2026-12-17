const express = require('express');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const router = express.Router();
const { requireAuth, requireAuthOrQueryToken } = require('../middleware/auth');
const { Store, User } = require('../models');
const { getIO } = require('../socket');
const { sendPushToUser } = require('../services/pushService');
const { round2 } = require('../services/gstService');
const { generateBillPdf, generateOrderPdf } = require('../services/pdfService');
const { filterActiveOrders } = require('../services/orderCleanupService');
const { sanitizeServerError } = require('../utils/errorSanitizer');
const {
  COLLECTIONS,
  listByField,
  getById,
  upsertDoc,
  deleteDocById,
  generateSeqCode,
  saveBillRecord
} = require('../services/erpDataService');

const ALLOWED_ORDER_STATUSES = ['pending', 'accepted', 'preparing', 'ready', 'out_for_delivery', 'completed', 'cancelled'];

function sanitizeOrderForStore(order) {
  if (!order) return order;
  const { delivery_otp, ...rest } = order;
  return {
    ...rest,
    has_delivery_otp: Boolean(delivery_otp),
    otp_verified: Boolean(order.otp_verified_at),
  };
}

async function canAccessStoreOrders(reqUser, store) {
  if (!reqUser || !store) return false;
  if (reqUser.role === 'superadmin') return true;
  if (String(store.owner_id) === String(reqUser.id)) return true;
  if (reqUser.role === 'team_member') {
    if (reqUser.store_id && String(reqUser.store_id) === String(store.id)) return true;
    const members = await listByField(COLLECTIONS.TEAM_MEMBERS, 'store_id', store.id).catch(() => []);
    return members.some((m) => String(m.user_id) === String(reqUser.id) || (reqUser.email && String(m.email).toLowerCase() === String(reqUser.email).toLowerCase()));
  }
  if (reqUser.role === 'rider' || reqUser.role === 'delivery_boy') {
    if (reqUser.store_id && String(reqUser.store_id) === String(store.id)) return true;
    const boys = await listByField(COLLECTIONS.DELIVERY_BOYS, 'store_id', store.id).catch(() => []);
    return boys.some((b) =>
      String(b.user_id) === String(reqUser.id) ||
      (reqUser.delivery_boy_id && String(b.id) === String(reqUser.delivery_boy_id)) ||
      (reqUser.email && b.email && String(b.email).toLowerCase() === String(reqUser.email).toLowerCase()) ||
      (reqUser.phone && b.phone && String(b.phone).replace(/\D/g, '') === String(reqUser.phone).replace(/\D/g, ''))
    );
  }
  return false;
}

function orderMatchesRider(order, user, riderProfile = null) {
  if (!order || !user) return false;
  if (riderProfile?.id && order.delivery_boy_id && String(order.delivery_boy_id) === String(riderProfile.id)) return true;
  if (user.delivery_boy_id && order.delivery_boy_id && String(order.delivery_boy_id) === String(user.delivery_boy_id)) return true;
  if (user.email && order.delivery_boy_email && String(order.delivery_boy_email).toLowerCase() === String(user.email).toLowerCase()) return true;
  if (user.phone && order.delivery_boy_phone && String(order.delivery_boy_phone).replace(/\D/g, '') === String(user.phone).replace(/\D/g, '')) return true;
  if (riderProfile?.phone && order.delivery_boy_phone && String(order.delivery_boy_phone).replace(/\D/g, '') === String(riderProfile.phone).replace(/\D/g, '')) return true;
  return false;
}

function emitOrderEvent(event, order, storeOwnerId = null) {
  try {
    const io = getIO();
    if (order.customer_id) io.to(`user:${order.customer_id}`).emit(event, order);
    const storePayload = sanitizeOrderForStore(order);
    if (order.store_id) io.to(`store:${order.store_id}`).emit(event, storePayload);
    if (storeOwnerId) io.to(`user:${storeOwnerId}`).emit(event, storePayload);
  } catch {
    // Ignore if socket not booted in standalone test script
  }
}

// 1. Customer Create Order
router.post('/', requireAuth, async (req, res) => {
  try {
    const storeId = req.body.store_id || req.body.storeId;
    if (!storeId) return res.status(400).json({ success: false, error: 'store_id is required' });
    const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
    if (!rawItems.length) return res.status(400).json({ success: false, error: 'Cart items cannot be empty' });

    const store = await Store.findById(storeId);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });
    if (store.online_orders_enabled === false) {
      return res.status(400).json({ success: false, error: 'Online ordering is currently disabled for this store.' });
    }

    const user = await User.findById(req.user.id).catch(() => null);
    let subtotal = 0;
    let gstTotal = 0;

    const items = rawItems.map((it) => {
      const qty = Math.max(1, Number(it.qty ?? it.quantity ?? 1) || 1);
      const price = Math.max(0, Number(it.price ?? it.rate ?? 0) || 0);
      const gstRate = Math.max(0, Number(it.gst_rate ?? 0) || 0);
      const lineTotal = round2(qty * price);
      const lineGst = round2((lineTotal * gstRate) / 100);
      subtotal = round2(subtotal + lineTotal);
      gstTotal = round2(gstTotal + lineGst);
      return {
        product_id: it.product_id || it.id || null,
        name: String(it.name || 'Item').trim(),
        hsn: String(it.hsn || '9997').trim(),
        qty,
        price: round2(price),
        gst_rate: gstRate,
        total: lineTotal
      };
    });

    const grandTotal = round2(subtotal + gstTotal);
    let deliveryLat = req.body.delivery_lat !== undefined ? Number(req.body.delivery_lat) : null;
    let deliveryLng = req.body.delivery_lng !== undefined ? Number(req.body.delivery_lng) : null;
    if ((deliveryLat === null || deliveryLng === null) && req.body.address_id) {
      const addrDoc = await getById(COLLECTIONS.ADDRESSES, req.body.address_id).catch(() => null);
      if (addrDoc) {
        if (deliveryLat === null && addrDoc.latitude !== null && addrDoc.latitude !== undefined) deliveryLat = Number(addrDoc.latitude);
        if (deliveryLng === null && addrDoc.longitude !== null && addrDoc.longitude !== undefined) deliveryLng = Number(addrDoc.longitude);
      }
    }

    const id = uuidv4();
    const nowIso = new Date().toISOString();
    const order = {
      id,
      order_no: generateSeqCode('ORD'),
      customer_id: String(req.user.id),
      customer_name: String(req.body.customer_name || user?.full_name || 'Customer').trim(),
      customer_phone: String(req.body.customer_phone || user?.phone || '').trim(),
      delivery_address: String(req.body.delivery_address || 'Store Pickup / Local Delivery').trim(),
      address_id: req.body.address_id || null,
      store_id: String(store.id),
      store_name: store.name,
      store_phone: store.phone || '',
      store_lat: store.latitude !== undefined && store.latitude !== null ? Number(store.latitude) : null,
      store_lng: store.longitude !== undefined && store.longitude !== null ? Number(store.longitude) : null,
      items,
      subtotal,
      gst_total: gstTotal,
      grand_total: grandTotal,
      payment_method: String(req.body.payment_method || 'Cash on Delivery / Store UPI').trim(),
      notes: String(req.body.notes || '').trim(),
      status: 'pending',
      cancel_reason: '',
      bill_id: null,
      bill_no: null,
      delivery_boy_id: null,
      delivery_boy_name: '',
      delivery_boy_phone: '',
      rider_lat: store.latitude !== undefined && store.latitude !== null ? Number(store.latitude) : null,
      rider_lng: store.longitude !== undefined && store.longitude !== null ? Number(store.longitude) : null,
      rider_updated_at: null,
      delivery_lat: Number.isFinite(deliveryLat) ? deliveryLat : null,
      delivery_lng: Number.isFinite(deliveryLng) ? deliveryLng : null,
      created_at: nowIso,
      updated_at: nowIso
    };

    await upsertDoc(COLLECTIONS.ORDERS, id, order);
    emitOrderEvent('new_order', order, store.owner_id);

    if (store.owner_id) {
      sendPushToUser({
        userId: store.owner_id,
        title: `New Order ${order.order_no}`,
        body: `${order.customer_name} ordered Rs. ${grandTotal} (${items.length} items)`,
        data: { type: 'new_order', orderId: order.id, storeId: store.id }
      }).catch(() => {});
    }

    return res.status(201).json({ success: true, order });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Customer Order History (only retains last 24 hours)
router.get('/my', requireAuth, async (req, res) => {
  try {
    const rawOrders = await listByField(COLLECTIONS.ORDERS, 'customer_id', req.user.id, 'created_at');
    const orders = filterActiveOrders(rawOrders);
    return res.json({ success: true, orders });
  } catch (err) {
    return res.status(500).json({ success: false, error: sanitizeServerError(err, 500) });
  }
});

// 3. Shopkeeper Store Orders (only retains last 24 hours)
router.get('/store/:storeId', requireAuth, async (req, res) => {
  try {
    const store = await Store.findById(req.params.storeId);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });
    if (!(await canAccessStoreOrders(req.user, store))) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }
    const rawOrders = await listByField(COLLECTIONS.ORDERS, 'store_id', store.id, 'created_at');
    const orders = filterActiveOrders(rawOrders).map(sanitizeOrderForStore);
    return res.json({ success: true, orders });
  } catch (err) {
    return res.status(500).json({ success: false, error: sanitizeServerError(err, 500) });
  }
});

// 3B. Delivery Boys Management (Shopkeeper / Partner)
router.get('/delivery-boys/:storeId', requireAuth, async (req, res) => {
  try {
    const store = await Store.findById(req.params.storeId);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });
    if (!(await canAccessStoreOrders(req.user, store))) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }
    const delivery_boys = await listByField(COLLECTIONS.DELIVERY_BOYS, 'store_id', store.id, 'created_at');
    return res.json({ success: true, delivery_boys });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/delivery-boys', requireAuth, async (req, res) => {
  try {
    const storeId = req.body.store_id || req.body.storeId;
    const store = storeId ? await Store.findById(storeId) : await Store.findByOwnerId(req.user.id);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });
    if (req.user.role !== 'superadmin' && String(store.owner_id) !== String(req.user.id)) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }
    const name = String(req.body.name || '').trim();
    const phone = String(req.body.phone || '').trim();
    const email = String(req.body.email || '').toLowerCase().trim();
    const dpUrl = String(req.body.dp_url || req.body.avatar_url || '').trim();
    const rawPassword = String(req.body.password || '').trim();
    if (!name || !phone) {
      return res.status(400).json({ success: false, error: 'Rider name and phone number are required' });
    }
    if (email && !email.includes('@')) {
      return res.status(400).json({ success: false, error: 'Please enter a valid rider email address' });
    }

    const id = uuidv4();
    const nowIso = new Date().toISOString();
    let userRecord = null;

    // Create or link Rider Login User account when email or password is supplied
    if (email) {
      const existingUser = await User.findByEmail(email).catch(() => null);
      if (existingUser && ['dukandar', 'superadmin'].includes(existingUser.role)) {
        return res.status(400).json({ success: false, error: 'This email is already used by a Store Owner account' });
      }
      const loginPassword = rawPassword.length >= 6 ? rawPassword : (phone.replace(/\D/g, '').length >= 6 ? phone.replace(/\D/g, '').slice(-6) : '123456');
      const passwordHash = await bcrypt.hash(loginPassword, 10);

      if (existingUser) {
        await User.update(existingUser.id, {
          full_name: name,
          phone: phone || existingUser.phone,
          password_hash: rawPassword.length >= 6 ? passwordHash : existingUser.password_hash,
          role: 'rider',
          store_id: String(store.id),
          delivery_boy_id: id,
          post: 'Delivery Rider',
          avatar_url: dpUrl || existingUser.avatar_url || null,
          is_active: true,
          account_status: 'active',
        });
        userRecord = await User.findById(existingUser.id);
      } else {
        userRecord = await User.create({
          email,
          phone,
          password_hash: passwordHash,
          full_name: name,
          role: 'rider',
          store_id: String(store.id),
          delivery_boy_id: id,
          post: 'Delivery Rider',
          avatar_url: dpUrl || null,
          is_active: true,
          account_status: 'active',
        });
      }
    }

    const delivery_boy = {
      id,
      store_id: String(store.id),
      user_id: userRecord?.id ? String(userRecord.id) : null,
      name,
      email,
      phone,
      vehicle_no: String(req.body.vehicle_no || '').trim().toUpperCase(),
      vehicle_type: String(req.body.vehicle_type || 'Bike').trim(),
      dp_url: dpUrl || null,
      avatar_url: dpUrl || null,
      is_available: req.body.is_available !== false,
      created_at: nowIso,
      updated_at: nowIso
    };
    await upsertDoc(COLLECTIONS.DELIVERY_BOYS, id, delivery_boy);
    return res.status(201).json({ success: true, delivery_boy });
  } catch (err) {
    return res.status(500).json({ success: false, error: sanitizeServerError(err, 500) });
  }
});

async function handleUpdateDeliveryBoy(req, res) {
  try {
    const existing = await getById(COLLECTIONS.DELIVERY_BOYS, req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Rider not found' });
    const store = await Store.findById(existing.store_id).catch(() => null);
    if (req.user.role !== 'superadmin' && String(store?.owner_id) !== String(req.user.id)) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }

    const name = req.body.name !== undefined ? String(req.body.name || '').trim() : existing.name;
    const phone = req.body.phone !== undefined ? String(req.body.phone || '').trim() : existing.phone;
    const email = req.body.email !== undefined ? String(req.body.email || '').toLowerCase().trim() : String(existing.email || '').toLowerCase().trim();
    const vehicleType = req.body.vehicle_type !== undefined ? String(req.body.vehicle_type || 'Bike').trim() : (existing.vehicle_type || 'Bike');
    const vehicleNo = req.body.vehicle_no !== undefined ? String(req.body.vehicle_no || '').trim().toUpperCase() : (existing.vehicle_no || '');
    const dpUrl = req.body.dp_url !== undefined || req.body.avatar_url !== undefined
      ? String(req.body.dp_url || req.body.avatar_url || '').trim() || null
      : (existing.dp_url || existing.avatar_url || null);
    const isAvailable = req.body.is_available !== undefined ? Boolean(req.body.is_available) : (existing.is_available !== false);
    const rawPassword = String(req.body.password || '').trim();

    if (!name || !phone) {
      return res.status(400).json({ success: false, error: 'Rider name and phone number are required' });
    }
    if (email && !email.includes('@')) {
      return res.status(400).json({ success: false, error: 'Please enter a valid rider email address' });
    }

    let userId = existing.user_id || null;
    if (email || userId) {
      let userRecord = userId ? await User.findById(userId).catch(() => null) : null;
      if (!userRecord && email) {
        userRecord = await User.findByEmail(email).catch(() => null);
      }
      if (userRecord && ['dukandar', 'superadmin'].includes(userRecord.role)) {
        return res.status(400).json({ success: false, error: 'This email is already used by a Store Owner account' });
      }
      const passwordHash = rawPassword.length >= 6 ? await bcrypt.hash(rawPassword, 10) : null;
      if (userRecord) {
        const userPatch = {
          full_name: name,
          phone,
          role: 'rider',
          store_id: String(existing.store_id),
          delivery_boy_id: String(existing.id),
          post: 'Delivery Rider',
          avatar_url: dpUrl || userRecord.avatar_url || null,
          is_active: true,
        };
        if (email) userPatch.email = email;
        if (passwordHash) userPatch.password_hash = passwordHash;
        await User.update(userRecord.id, userPatch);
        userId = String(userRecord.id);
      } else if (email) {
        const fallbackPass = rawPassword.length >= 6 ? rawPassword : (phone.replace(/\D/g, '').length >= 6 ? phone.replace(/\D/g, '').slice(-6) : '123456');
        const createdUser = await User.create({
          email,
          phone,
          password_hash: await bcrypt.hash(fallbackPass, 10),
          full_name: name,
          role: 'rider',
          store_id: String(existing.store_id),
          delivery_boy_id: String(existing.id),
          post: 'Delivery Rider',
          avatar_url: dpUrl || null,
          is_active: true,
          account_status: 'active',
        });
        userId = String(createdUser.id);
      }
    }

    const updated = {
      ...existing,
      user_id: userId,
      name,
      email,
      phone,
      vehicle_no: vehicleNo,
      vehicle_type: vehicleType,
      dp_url: dpUrl,
      avatar_url: dpUrl,
      is_available: isAvailable,
      updated_at: new Date().toISOString(),
    };
    await upsertDoc(COLLECTIONS.DELIVERY_BOYS, existing.id, updated);

    // Sync active non-completed orders assigned to this rider
    const storeOrders = await listByField(COLLECTIONS.ORDERS, 'store_id', existing.store_id).catch(() => []);
    for (const ord of storeOrders) {
      if (String(ord.delivery_boy_id) === String(existing.id) && !['completed', 'cancelled'].includes(ord.status)) {
        const nextOrd = {
          ...ord,
          delivery_boy_name: name,
          delivery_boy_phone: phone,
          delivery_boy_email: email,
          delivery_boy_dp: dpUrl,
          delivery_boy_vehicle: vehicleNo || vehicleType,
          updated_at: new Date().toISOString(),
        };
        await upsertDoc(COLLECTIONS.ORDERS, ord.id, nextOrd).catch(() => {});
        emitOrderEvent('order_status_updated', nextOrd, store?.owner_id);
      }
    }

    return res.json({ success: true, delivery_boy: updated });
  } catch (err) {
    return res.status(500).json({ success: false, error: sanitizeServerError(err, 500) });
  }
}

router.put('/delivery-boys/:id', requireAuth, handleUpdateDeliveryBoy);
router.patch('/delivery-boys/:id', requireAuth, handleUpdateDeliveryBoy);

// 3C. Rider's Assigned Orders & Live Location Streamer (Broadcasts to Shopkeeper + Customer)
router.get('/rider/my', requireAuth, async (req, res) => {
  try {
    const storeId = req.query.storeId || req.user.store_id;
    let store = storeId ? await Store.findById(storeId).catch(() => null) : null;
    if (!store) {
      return res.status(404).json({ success: false, error: 'Store not found for rider account' });
    }
    const boys = await listByField(COLLECTIONS.DELIVERY_BOYS, 'store_id', store.id).catch(() => []);
    const riderProfile =
      boys.find((b) => req.user.delivery_boy_id && String(b.id) === String(req.user.delivery_boy_id)) ||
      boys.find((b) => b.user_id && String(b.user_id) === String(req.user.id)) ||
      boys.find((b) => req.user.email && b.email && String(b.email).toLowerCase() === String(req.user.email).toLowerCase()) ||
      boys.find((b) => req.user.phone && b.phone && String(b.phone).replace(/\D/g, '') === String(req.user.phone).replace(/\D/g, '')) ||
      null;

    const rawOrders = await listByField(COLLECTIONS.ORDERS, 'store_id', store.id, 'created_at');
    const activeOrders = filterActiveOrders(rawOrders).map(sanitizeOrderForStore);
    const assigned = req.user.role === 'dukandar' || req.user.role === 'superadmin'
      ? activeOrders
      : activeOrders.filter((ord) => orderMatchesRider(ord, req.user, riderProfile));

    return res.json({ success: true, orders: assigned, rider_profile: riderProfile });
  } catch (err) {
    return res.status(500).json({ success: false, error: sanitizeServerError(err, 500) });
  }
});

router.patch('/rider/live-location', requireAuth, async (req, res) => {
  try {
    const lat = Number(req.body.lat ?? req.body.rider_lat);
    const lng = Number(req.body.lng ?? req.body.rider_lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({ success: false, error: 'Valid GPS coordinates are required' });
    }

    const storeId = req.body.store_id || req.user.store_id;
    let store = storeId ? await Store.findById(storeId).catch(() => null) : null;
    if (!store && req.user.role === 'dukandar') {
      store = await Store.findByOwnerId(req.user.id).catch(() => null);
    }
    if (!store) {
      return res.status(404).json({ success: false, error: 'Store not found' });
    }
    if (!(await canAccessStoreOrders(req.user, store))) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }

    const boys = await listByField(COLLECTIONS.DELIVERY_BOYS, 'store_id', store.id).catch(() => []);
    const riderProfile =
      boys.find((b) => req.user.delivery_boy_id && String(b.id) === String(req.user.delivery_boy_id)) ||
      boys.find((b) => b.user_id && String(b.user_id) === String(req.user.id)) ||
      boys.find((b) => req.user.email && b.email && String(b.email).toLowerCase() === String(req.user.email).toLowerCase()) ||
      boys.find((b) => req.user.phone && b.phone && String(b.phone).replace(/\D/g, '') === String(req.user.phone).replace(/\D/g, '')) ||
      null;

    const nowIso = new Date().toISOString();
    if (riderProfile) {
      await upsertDoc(COLLECTIONS.DELIVERY_BOYS, riderProfile.id, {
        ...riderProfile,
        last_lat: lat,
        last_lng: lng,
        last_location_at: nowIso,
        updated_at: nowIso,
      }).catch(() => {});
    }

    const rawOrders = await listByField(COLLECTIONS.ORDERS, 'store_id', store.id, 'created_at');
    const targetOrders = rawOrders.filter((ord) => {
      if (['completed', 'cancelled'].includes(ord.status)) return false;
      if (req.body.order_id) return String(ord.id) === String(req.body.order_id);
      if (req.user.role === 'rider' || req.user.role === 'delivery_boy') {
        return orderMatchesRider(ord, req.user, riderProfile);
      }
      return ord.status === 'out_for_delivery';
    });

    const updatedOrders = [];
    for (const ord of targetOrders) {
      const updated = {
        ...ord,
        rider_lat: lat,
        rider_lng: lng,
        rider_updated_at: nowIso,
        updated_at: nowIso,
      };
      await upsertDoc(COLLECTIONS.ORDERS, ord.id, updated);
      emitOrderEvent('order_rider_location', updated, store.owner_id);
      updatedOrders.push(sanitizeOrderForStore(updated));
    }

    try {
      const io = getIO();
      const riderLivePayload = {
        store_id: String(store.id),
        rider_id: riderProfile?.id || req.user.delivery_boy_id || req.user.id,
        rider_name: riderProfile?.name || req.user.full_name,
        lat,
        lng,
        updated_at: nowIso,
      };
      io.to(`store:${store.id}`).emit('rider_location_updated', riderLivePayload);
      if (store.owner_id) io.to(`user:${store.owner_id}`).emit('rider_location_updated', riderLivePayload);
    } catch {}

    return res.json({
      success: true,
      updated_count: updatedOrders.length,
      lat,
      lng,
      updated_at: nowIso,
      orders: updatedOrders,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: sanitizeServerError(err, 500) });
  }
});

router.delete('/delivery-boys/:id', requireAuth, async (req, res) => {
  try {
    const existing = await getById(COLLECTIONS.DELIVERY_BOYS, req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Delivery boy not found' });
    const store = await Store.findById(existing.store_id).catch(() => null);
    if (req.user.role !== 'superadmin' && String(store?.owner_id) !== String(req.user.id)) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }
    await deleteDocById(COLLECTIONS.DELIVERY_BOYS, req.params.id);
    return res.json({ success: true, deleted_id: req.params.id });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Single Order Details
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const order = await getById(COLLECTIONS.ORDERS, req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    const store = await Store.findById(order.store_id).catch(() => null);
    const isAllowed =
      req.user.role === 'superadmin' ||
      String(order.customer_id) === String(req.user.id) ||
      (await canAccessStoreOrders(req.user, store));
    if (!isAllowed) return res.status(403).json({ success: false, error: 'Forbidden' });
    const safeOrder = String(order.customer_id) === String(req.user.id) ? order : sanitizeOrderForStore(order);
    return res.json({ success: true, order: safeOrder });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Shopkeeper Order Status Update
router.patch('/:id/status', requireAuth, async (req, res) => {
  try {
    const order = await getById(COLLECTIONS.ORDERS, req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    const store = await Store.findById(order.store_id);
    if (!(await canAccessStoreOrders(req.user, store))) {
      return res.status(403).json({ success: false, error: 'Only the store owner or authorized staff can update order status' });
    }

    const nextStatus = String(req.body.status || '').toLowerCase();
    if (!ALLOWED_ORDER_STATUSES.includes(nextStatus)) {
      return res.status(400).json({ success: false, error: `Invalid status. Allowed: ${ALLOWED_ORDER_STATUSES.join(', ')}` });
    }

    const updated = {
      ...order,
      status: nextStatus,
      cancel_reason: req.body.reason || order.cancel_reason || '',
      updated_at: new Date().toISOString()
    };
    await upsertDoc(COLLECTIONS.ORDERS, order.id, updated);
    emitOrderEvent('order_status_updated', updated, store?.owner_id);

    sendPushToUser({
      userId: updated.customer_id,
      title: `Order ${updated.order_no}: ${nextStatus.toUpperCase()}`,
      body: `Update from ${updated.store_name}: Your order is now ${nextStatus}.`,
      data: { type: 'order_status_updated', orderId: updated.id, status: nextStatus }
    }).catch(() => {});

    return res.json({ success: true, order: updated });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5B. Assign Delivery Boy (+ initial Rider coordinates & out_for_delivery)
router.patch('/:id/assign-delivery', requireAuth, async (req, res) => {
  try {
    const order = await getById(COLLECTIONS.ORDERS, req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    const store = await Store.findById(order.store_id);
    if (!(await canAccessStoreOrders(req.user, store))) {
      return res.status(403).json({ success: false, error: 'Only the store owner or authorized staff can assign delivery riders' });
    }

    let riderName = String(req.body.delivery_boy_name || '').trim();
    let riderPhone = String(req.body.delivery_boy_phone || '').trim();
    let riderEmail = String(req.body.delivery_boy_email || '').trim();
    let riderDp = req.body.delivery_boy_dp || null;
    let riderVehicle = String(req.body.delivery_boy_vehicle || '').trim();
    let riderId = req.body.delivery_boy_id ? String(req.body.delivery_boy_id) : null;

    if (riderId) {
      const dbBoy = await getById(COLLECTIONS.DELIVERY_BOYS, riderId).catch(() => null);
      if (dbBoy) {
        riderName = riderName || dbBoy.name;
        riderPhone = riderPhone || dbBoy.phone;
        riderEmail = riderEmail || dbBoy.email || '';
        riderDp = riderDp || dbBoy.dp_url || dbBoy.avatar_url || null;
        riderVehicle = riderVehicle || dbBoy.vehicle_no || dbBoy.vehicle_type || '';
      }
    }
    if (!riderName) return res.status(400).json({ success: false, error: 'Delivery boy selection or name is required' });

    const nowIso = new Date().toISOString();
    const lat = req.body.rider_lat !== undefined ? Number(req.body.rider_lat) : (order.rider_lat ?? store?.latitude ?? 21.1702);
    const lng = req.body.rider_lng !== undefined ? Number(req.body.rider_lng) : (order.rider_lng ?? store?.longitude ?? 72.8311);
    const nextStatus = order.status === 'completed' ? 'completed' : 'out_for_delivery';
    const deliveryOtp = order.delivery_otp || String(Math.floor(1000 + Math.random() * 9000));

    const updated = {
      ...order,
      status: nextStatus,
      delivery_boy_id: riderId,
      delivery_boy_name: riderName,
      delivery_boy_phone: riderPhone,
      delivery_boy_email: riderEmail,
      delivery_boy_dp: riderDp,
      delivery_boy_vehicle: riderVehicle,
      delivery_otp: deliveryOtp,
      delivery_otp_generated_at: order.delivery_otp_generated_at || nowIso,
      rider_lat: Number.isFinite(lat) ? lat : order.rider_lat,
      rider_lng: Number.isFinite(lng) ? lng : order.rider_lng,
      rider_updated_at: nowIso,
      updated_at: nowIso
    };
    await upsertDoc(COLLECTIONS.ORDERS, order.id, updated);
    emitOrderEvent('order_status_updated', updated, store?.owner_id);
    emitOrderEvent('order_rider_location', updated, store?.owner_id);

    sendPushToUser({
      userId: updated.customer_id,
      title: `Order ${updated.order_no}: Out for Delivery`,
      body: `${riderName}${riderPhone ? ` (${riderPhone})` : ''} is on the way. Track live & check your Delivery OTP in Orders!`,
      data: { type: 'order_out_for_delivery', orderId: updated.id, riderName, riderPhone }
    }).catch(() => {});

    return res.json({ success: true, order: sanitizeOrderForStore(updated) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5C. Live Rider Location Update (Real-time Socket.io tracking)
router.patch('/:id/rider-location', requireAuth, async (req, res) => {
  try {
    const order = await getById(COLLECTIONS.ORDERS, req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    const store = await Store.findById(order.store_id).catch(() => null);
    const isAllowed =
      req.user.role === 'superadmin' ||
      String(store?.owner_id) === String(req.user.id) ||
      req.user.role === 'team_member' ||
      req.user.role === 'rider' ||
      req.user.role === 'delivery_boy';
    if (!isAllowed) {
      return res.status(403).json({ success: false, error: 'Only store partner or admin can broadcast rider GPS' });
    }

    const lat = Number(req.body.lat ?? req.body.rider_lat);
    const lng = Number(req.body.lng ?? req.body.rider_lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({ success: false, error: 'Valid lat and lng coordinates are required' });
    }

    const nowIso = new Date().toISOString();
    const updated = {
      ...order,
      rider_lat: lat,
      rider_lng: lng,
      rider_updated_at: nowIso,
      updated_at: nowIso
    };
    await upsertDoc(COLLECTIONS.ORDERS, order.id, updated);
    emitOrderEvent('order_rider_location', updated, store?.owner_id);
    return res.json({ success: true, order: sanitizeOrderForStore(updated) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5D. Customer Generate / Refresh Delivery Verification OTP
router.post('/:id/delivery-otp', requireAuth, async (req, res) => {
  try {
    const order = await getById(COLLECTIONS.ORDERS, req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    if (String(order.customer_id) !== String(req.user.id) && req.user.role !== 'superadmin') {
      return res.status(403).json({ success: false, error: 'Only the customer can generate delivery OTP for this order' });
    }
    if (['completed', 'cancelled'].includes(order.status)) {
      return res.status(400).json({ success: false, error: `Order is already ${order.status}` });
    }

    const nowIso = new Date().toISOString();
    const deliveryOtp = String(Math.floor(1000 + Math.random() * 9000));
    const store = await Store.findById(order.store_id).catch(() => null);
    const updated = {
      ...order,
      delivery_otp: deliveryOtp,
      delivery_otp_generated_at: nowIso,
      updated_at: nowIso
    };
    await upsertDoc(COLLECTIONS.ORDERS, order.id, updated);
    emitOrderEvent('order_status_updated', updated, store?.owner_id);

    return res.json({ success: true, delivery_otp: deliveryOtp, order: updated });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5E. Rider / Partner Dashboard Complete Order via Customer Delivery OTP
router.patch('/:id/complete-with-otp', requireAuth, async (req, res) => {
  try {
    const order = await getById(COLLECTIONS.ORDERS, req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    const store = await Store.findById(order.store_id).catch(() => null);
    if (!(await canAccessStoreOrders(req.user, store))) {
      return res.status(403).json({ success: false, error: 'Only the store rider or partner can complete delivery' });
    }
    if (order.status === 'cancelled') {
      return res.status(400).json({ success: false, error: 'Cancelled order cannot be completed' });
    }
    if (order.status === 'completed') {
      return res.json({ success: true, order: sanitizeOrderForStore(order) });
    }
    if (!order.delivery_otp) {
      return res.status(400).json({
        success: false,
        error: 'Customer has not generated a Delivery OTP yet. Ask customer to tap Generate Delivery OTP on their Orders page.'
      });
    }

    const providedOtp = String(req.body?.otp || '').trim();
    if (!providedOtp || providedOtp !== String(order.delivery_otp).trim()) {
      return res.status(400).json({
        success: false,
        error: 'Invalid Delivery OTP. Please verify the 4-digit OTP with the customer.'
      });
    }

    const nowIso = new Date().toISOString();
    const updated = {
      ...order,
      status: 'completed',
      otp_verified_at: nowIso,
      completed_at: nowIso,
      updated_at: nowIso
    };
    await upsertDoc(COLLECTIONS.ORDERS, order.id, updated);
    emitOrderEvent('order_status_updated', updated, store?.owner_id);

    sendPushToUser({
      userId: updated.customer_id,
      title: `Order ${updated.order_no} Delivered!`,
      body: `Delivery verified with OTP and completed by ${updated.delivery_boy_name || updated.store_name}.`,
      data: { type: 'order_completed', orderId: updated.id }
    }).catch(() => {});

    return res.json({ success: true, order: sanitizeOrderForStore(updated) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Customer Cancel Order
router.patch('/:id/cancel', requireAuth, async (req, res) => {
  try {
    const order = await getById(COLLECTIONS.ORDERS, req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    if (String(order.customer_id) !== String(req.user.id) && req.user.role !== 'superadmin') {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }
    if (['completed', 'cancelled'].includes(order.status)) {
      return res.status(400).json({ success: false, error: `Order is already ${order.status}` });
    }

    const store = await Store.findById(order.store_id).catch(() => null);
    const updated = {
      ...order,
      status: 'cancelled',
      cancel_reason: String(req.body.reason || 'Cancelled by customer').trim(),
      updated_at: new Date().toISOString()
    };
    await upsertDoc(COLLECTIONS.ORDERS, order.id, updated);
    emitOrderEvent('order_status_updated', updated, store?.owner_id);

    if (store?.owner_id) {
      sendPushToUser({
        userId: store.owner_id,
        title: `Order ${updated.order_no} Cancelled`,
        body: `${updated.customer_name} cancelled this order.`,
        data: { type: 'order_cancelled', orderId: updated.id }
      }).catch(() => {});
    }

    return res.json({ success: true, order: updated });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 7. Shopkeeper 1-Click Selling Bill Creation from Customer Order (pushes Invoice PDF to Customer)
router.post('/:id/bill', requireAuth, async (req, res) => {
  try {
    const order = await getById(COLLECTIONS.ORDERS, req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    const store = await Store.findById(order.store_id);
    if (req.user.role !== 'superadmin' && String(store?.owner_id) !== String(req.user.id)) {
      return res.status(403).json({ success: false, error: 'Only the store owner can generate a bill' });
    }

    const billItems = (Array.isArray(req.body.items) && req.body.items.length ? req.body.items : order.items).map((it) => ({
      name: it.name,
      hsn: it.hsn || '9997',
      qty: it.qty,
      rate: it.rate ?? it.price,
      gst_rate: it.gst_rate ?? req.body.default_gst_rate ?? 0
    }));

    const bill = await saveBillRecord({
      kind: 'selling',
      store,
      ownerId: store.owner_id || req.user.id,
      existingId: order.bill_id || undefined,
      payload: {
        order_id: order.id,
        customer_id: order.customer_id,
        customer_name: req.body.customer_name || order.customer_name,
        customer_gstin: req.body.customer_gstin || '',
        customer_phone: order.customer_phone,
        customer_address: order.delivery_address,
        payment_mode: req.body.payment_mode || order.payment_method,
        payment_status: req.body.payment_status || 'paid',
        notes: req.body.notes || `Bill for Order ${order.order_no}`,
        items: billItems
      }
    });

    const nextStatus = req.body.mark_completed ? 'completed' : (order.status === 'pending' ? 'accepted' : order.status);
    const updatedOrder = {
      ...order,
      status: nextStatus,
      bill_id: bill.id,
      bill_no: bill.invoice_no,
      updated_at: new Date().toISOString()
    };
    await upsertDoc(COLLECTIONS.ORDERS, order.id, updatedOrder);

    emitOrderEvent('order_bill_received', { ...updatedOrder, bill }, store?.owner_id);
    sendPushToUser({
      userId: order.customer_id,
      title: `Bill Received: ${bill.invoice_no}`,
      body: `${store.name} issued Tax Invoice (${bill.invoice_no}) for Rs. ${bill.grand_total}.`,
      data: { type: 'order_bill_received', orderId: order.id, billId: bill.id }
    }).catch(() => {});

    return res.status(201).json({ success: true, bill, order: updatedOrder });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 8. Order Summary PDF
router.get('/:id/pdf', requireAuthOrQueryToken, async (req, res) => {
  try {
    const order = await getById(COLLECTIONS.ORDERS, req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    const store = await Store.findById(order.store_id).catch(() => null);
    const isAllowed =
      req.user.role === 'superadmin' ||
      String(order.customer_id) === String(req.user.id) ||
      String(store?.owner_id) === String(req.user.id);
    if (!isAllowed) return res.status(403).json({ success: false, error: 'Forbidden' });

    const buf = await generateOrderPdf(order, store);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.inline === '1' ? 'inline' : 'attachment'}; filename="Order-${order.order_no || order.id}.pdf"`);
    res.setHeader('Content-Length', buf.length);
    return res.send(buf);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 9. Customer Bill PDF Received from Shopkeeper
router.get('/:id/bill/pdf', requireAuthOrQueryToken, async (req, res) => {
  try {
    const order = await getById(COLLECTIONS.ORDERS, req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    if (!order.bill_id) return res.status(404).json({ success: false, error: 'Shopkeeper has not issued a bill for this order yet' });
    const store = await Store.findById(order.store_id).catch(() => null);
    const isAllowed =
      req.user.role === 'superadmin' ||
      String(order.customer_id) === String(req.user.id) ||
      String(store?.owner_id) === String(req.user.id);
    if (!isAllowed) return res.status(403).json({ success: false, error: 'Forbidden' });

    const bill = await getById(COLLECTIONS.SELLING_BILLS, order.bill_id);
    if (!bill) return res.status(404).json({ success: false, error: 'Bill record not found' });

    const buf = await generateBillPdf(bill, store, 'selling');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.inline === '1' ? 'inline' : 'attachment'}; filename="Bill-${bill.invoice_no || bill.id}.pdf"`);
    res.setHeader('Content-Length', buf.length);
    return res.send(buf);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;

