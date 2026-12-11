const express = require('express');
const router = express.Router();
const { Store, Product, Review, User } = require('../models');
const { requireAuth, requireRole, optionalAuth } = require('../middleware/auth');
const { getIO } = require('../socket');
const { deleteFromCloudinary } = require('../config/cloudinary');

async function resolveOwnerIdForAdminCreate(req) {
  if (req.body?.owner_id && req.body.owner_id !== 'superadmin_root') {
    return String(req.body.owner_id);
  }
  const adminEmail = (req.user?.email || process.env.ADMIN_EMAIL || 'parthchauhan417418@gmail.com').trim().toLowerCase();
  let owner = await User.findByEmail(adminEmail).catch(() => null);
  if (!owner) {
    owner = await User.create({
      email: adminEmail,
      full_name: req.user?.full_name || 'Platform Superadmin',
      role: 'superadmin'
    }).catch(() => null);
  }
  if (owner?.id) return String(owner.id);
  const allUsers = await User.list({ limit: 1 }).catch(() => []);
  return allUsers[0]?.id ? String(allUsers[0].id) : String(req.user.id);
}

// Attach owner DP (avatar_url) to store objects
async function attachOwnerAvatars(storesList) {
  if (!Array.isArray(storesList) || storesList.length === 0) return storesList;
  const users = await User.list({ limit: 400 }).catch(() => []);
  const avatarMap = new Map();
  for (const u of users) {
    if (u?.id && u?.avatar_url) avatarMap.set(String(u.id), u.avatar_url);
  }
  return storesList.map((s) => ({
    ...s,
    owner_avatar: s.owner_avatar || avatarMap.get(String(s.owner_id)) || null
  }));
}

// 1. Hyperlocal Store Discovery Radar
router.get('/', optionalAuth, async (req, res) => {
  try {
    const { lat, lng, radius = 5, category, is_live_open, owner_id } = req.query;

    if (owner_id) {
      const store = await Store.findByOwnerId(owner_id);
      const list = store ? await attachOwnerAvatars([store]) : [];
      return res.json({ success: true, count: list.length, stores: list });
    }

    if (lat && lng) {
      const stores = await Store.findNearby({
        lat: parseFloat(lat),
        lng: parseFloat(lng),
        radiusKm: parseFloat(radius),
        category
      });
      const hydrated = await attachOwnerAvatars(stores);
      return res.json({ success: true, count: hydrated.length, stores: hydrated });
    }

    const stores = await Store.list({
      category,
      is_live_open: is_live_open !== undefined ? is_live_open === 'true' : undefined
    });
    const hydrated = await attachOwnerAvatars(stores);
    return res.json({ success: true, count: hydrated.length, stores: hydrated });
  } catch (err) {
    console.error('[Store] List error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Get Single Store Details & Catalog
router.get('/:id', async (req, res) => {
  try {
    const store = await Store.findById(req.params.id);
    if (!store) {
      return res.status(404).json({ success: false, error: 'Store not found' });
    }

    const includeModerated = req.query.include_moderated === 'true';
    const products = await Product.listByStore(store.id, { includeModerated });
    const rawReviews = await Review.listByStore(store.id);
    const uniqueReviewerIds = [...new Set(rawReviews.map((r) => String(r.user_id)).filter(Boolean))];
    const reviewerUsers = await Promise.all(uniqueReviewerIds.map((uid) => User.findById(uid).catch(() => null)));
    const reviewerMap = new Map();
    for (const u of reviewerUsers) {
      if (u?.id) reviewerMap.set(String(u.id), u.avatar_url || null);
    }
    const reviews = rawReviews.map((r) => ({
      ...r,
      user_avatar: r.user_avatar || reviewerMap.get(String(r.user_id)) || null
    }));

    const ownerUser = store.owner_id ? await User.findById(store.owner_id).catch(() => null) : null;

    return res.json({
      success: true,
      store: {
        ...store,
        owner_avatar: store.owner_avatar || ownerUser?.avatar_url || null,
        products,
        reviews
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Create or Update Store (Dukandar or Superadmin)
router.post('/', requireAuth, requireRole('dukandar', 'superadmin'), async (req, res) => {
  try {
    let store = null;
    const storeId = req.body.id;
    if (storeId) {
      store = await Store.findById(storeId);
    }
    if (!store && req.user.role !== 'superadmin' && req.user.id) {
      store = await Store.findByOwnerId(req.user.id);
    }

    if (store) {
      // UPDATE existing store! Do NOT create a duplicate row!
      const updated = await Store.update(store.id, req.body);
      try {
        const io = getIO();
        const ev = { storeId: String(store.id), store_id: String(store.id), store: updated };
        io.emit('store_updated', ev);
        io.to('radar').emit('store_updated', ev);
      } catch {}
      return res.json({ success: true, store: updated });
    }

    const ownerId = req.user.role === 'superadmin'
      ? await resolveOwnerIdForAdminCreate(req)
      : req.user.id;

    const storeData = {
      ...req.body,
      owner_id: ownerId
    };
    const newStore = await Store.create(storeData);
    try {
      const io = getIO();
      const ev = { storeId: String(newStore.id), store_id: String(newStore.id), store: newStore };
      io.emit('store_created', ev);
      io.to('radar').emit('store_created', ev);
    } catch {}
    return res.status(201).json({ success: true, store: newStore });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Update Store Profile
router.put('/:id', requireAuth, requireRole('dukandar', 'superadmin'), async (req, res) => {
  try {
    const store = await Store.findById(req.params.id);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

    if (req.user.role !== 'superadmin' && store.owner_id !== req.user.id) {
      return res.status(403).json({ success: false, error: 'You are not authorized to edit this store' });
    }

    // If replacing banner or logo, delete the old Cloudinary asset to prevent duplicates
    if (req.body.banner_url && store.banner_url && req.body.banner_url !== store.banner_url) {
      deleteFromCloudinary(store.banner_url).catch(() => {});
    }
    if (req.body.logo_url && store.logo_url && req.body.logo_url !== store.logo_url) {
      deleteFromCloudinary(store.logo_url).catch(() => {});
    }

    const updated = await Store.update(req.params.id, req.body);

    try {
      const io = getIO();
      const updatePayload = {
        storeId: String(req.params.id),
        store_id: String(req.params.id),
        store: updated
      };
      io.emit('store_updated', updatePayload);
      io.to('radar').emit('store_updated', updatePayload);
      io.to(`store:${req.params.id}`).emit('store_updated', updatePayload);

      if (req.body.is_live_open !== undefined) {
        const statusPayload = {
          storeId: String(req.params.id),
          store_id: String(req.params.id),
          is_live_open: Boolean(req.body.is_live_open),
          isLiveOpen: Boolean(req.body.is_live_open)
        };
        io.emit('store_status_changed', statusPayload);
        io.to('radar').emit('store_status_changed', statusPayload);
        io.to(`store:${req.params.id}`).emit('store_status_changed', statusPayload);
      }
    } catch (e) {}

    return res.json({ success: true, store: updated, is_live_open: updated?.is_live_open ?? true });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Toggle Live Open / Closed Status
router.patch('/:id/status', requireAuth, requireRole('dukandar', 'superadmin'), async (req, res) => {
  try {
    const { is_live_open } = req.body;
    const store = await Store.findById(req.params.id);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

    if (req.user.role !== 'superadmin' && store.owner_id !== req.user.id) {
      return res.status(403).json({ success: false, error: 'Unauthorized to change store live status' });
    }

    const updated = await Store.toggleLiveStatus(req.params.id, Boolean(is_live_open));

    // Broadcast change via Socket.io to all clients
    try {
      const io = getIO();
      const payload = {
        storeId: String(store.id),
        store_id: String(store.id),
        store_name: store.name || updated?.name || 'Local Store',
        is_live_open: Boolean(is_live_open),
        isLiveOpen: Boolean(is_live_open)
      };
      io.emit('store_status_changed', payload);
      io.to('radar').emit('store_status_changed', payload);
      io.to(`store:${store.id}`).emit('store_status_changed', payload);
    } catch (e) {}

    return res.json({ success: true, store: updated, is_live_open: Boolean(is_live_open) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Delete Store
router.delete('/:id', requireAuth, requireRole('dukandar', 'superadmin'), async (req, res) => {
  try {
    const store = await Store.findById(req.params.id);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

    if (req.user.role !== 'superadmin' && store.owner_id !== req.user.id) {
      return res.status(403).json({ success: false, error: 'Unauthorized to delete this store' });
    }

    await Store.delete(req.params.id);
    try {
      const io = getIO();
      const ev = { storeId: String(req.params.id), store_id: String(req.params.id) };
      io.emit('store_deleted', ev);
      io.to('radar').emit('store_deleted', ev);
    } catch {}
    return res.json({ success: true, message: 'Store deleted successfully' });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;

