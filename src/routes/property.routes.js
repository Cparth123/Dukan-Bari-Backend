const express = require('express');
const { v4: uuidv4 } = require('uuid');
const router = express.Router();
const { db } = require('../config/firebase');
const { requireAuth } = require('../middleware/auth');
const { User, Store } = require('../models');
const { getIO } = require('../socket');
const { filterAndSortListings, collectLocationFacets } = require('../services/geoService');

const COLLECTION = 'properties';

const DEAL_TYPES = ['sale', 'rent', 'lease'];
const PROPERTY_TYPES = [
  'Shop / Commercial',
  'Flat / Apartment',
  'House / Villa',
  'Plot / Land',
  'Office Space',
  'Warehouse / Godown',
  'PG / Hostel',
];

function emitPropertyEvent(event, payload) {
  try {
    const io = getIO();
    io.emit(event, payload);
  } catch { }
}

// 1. List Property Deals (Sale / Rent / Lease across Nearest / City / State / India)
router.get('/', async (req, res) => {
  try {
    const snap = await db.collection(COLLECTION).get();
    let properties = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((p) => p.is_active !== false);

    const dealFilter = String(req.query.deal_type || '').trim().toLowerCase();
    const propTypeFilter = String(req.query.property_type || '').trim().toLowerCase();
    const brokerageFilter = String(req.query.brokerage_type || '').trim().toLowerCase();
    const postedBy = String(req.query.posted_by || '').trim();

    if (dealFilter && dealFilter !== 'all') {
      properties = properties.filter((p) => String(p.deal_type || '').toLowerCase() === dealFilter);
    }
    if (propTypeFilter && propTypeFilter !== 'all') {
      properties = properties.filter((p) =>
        String(p.property_type || '').toLowerCase() === propTypeFilter ||
        String(p.property_type || '').toLowerCase().includes(propTypeFilter)
      );
    }
    if (brokerageFilter && brokerageFilter !== 'all') {
      if (brokerageFilter === 'without_brokerage') {
        properties = properties.filter((p) => p.brokerage_type !== 'with_brokerage' && p.has_brokerage !== true);
      } else if (brokerageFilter === 'with_brokerage') {
        properties = properties.filter((p) => p.brokerage_type === 'with_brokerage' || p.has_brokerage === true);
      }
    }
    if (postedBy) {
      properties = properties.filter((p) => String(p.posted_by_id || '') === postedBy);
    }

    const facets = collectLocationFacets(properties);
    const filtered = filterAndSortListings(properties, req.query, [
      'title',
      'deal_type',
      'property_type',
      'price_label',
      'address',
      'city',
      'state',
      'description',
      'contact_name',
    ]);

    return res.json({
      success: true,
      count: filtered.length,
      properties: filtered,
      deal_types: DEAL_TYPES,
      property_types: PROPERTY_TYPES,
      facets,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2. My Posted Property Deals
router.get('/my', requireAuth, async (req, res) => {
  try {
    const snap = await db.collection(COLLECTION).where('posted_by_id', '==', String(req.user.id)).get();
    const properties = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (Date.parse(b.created_at || 0) || 0) - (Date.parse(a.created_at || 0) || 0));
    return res.json({ success: true, count: properties.length, properties });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Create Property Deal (Sale / Rent / Lease - both Customer & Shopkeeper allowed)
router.post('/', requireAuth, async (req, res) => {
  try {
    const title = String(req.body?.title || '').trim();
    const dealType = String(req.body?.deal_type || 'rent').trim().toLowerCase();
    const contactPhone = String(req.body?.contact_phone || req.body?.phone || '').trim();
    const price = Number(req.body?.price || 0);

    if (!title || !contactPhone || !DEAL_TYPES.includes(dealType)) {
      return res.status(400).json({
        success: false,
        error: 'Property title, valid deal type (sale, rent, lease), and contact number are required.',
      });
    }

    const user = await User.findById(req.user.id).catch(() => null);
    const store = req.user.role === 'dukandar' ? await Store.findByOwnerId(req.user.id).catch(() => null) : null;

    const id = uuidv4();
    const nowIso = new Date().toISOString();
    const lat = req.body?.latitude !== undefined && req.body?.latitude !== '' ? Number(req.body.latitude) : (store?.latitude ?? user?.latitude ?? 21.1702);
    const lng = req.body?.longitude !== undefined && req.body?.longitude !== '' ? Number(req.body.longitude) : (store?.longitude ?? user?.longitude ?? 72.8311);
    const priceLabel = String(
      req.body?.price_label ||
      (price > 0 ? `₹${price.toLocaleString('en-IN')}${dealType === 'rent' || dealType === 'lease' ? '/mo' : ''}` : 'Price on Call')
    ).trim();

    const rawImages = Array.isArray(req.body?.images)
      ? req.body.images.map((u) => String(u || '').trim()).filter(Boolean).slice(0, 8)
      : [];
    const primaryImage = rawImages[0] || (req.body?.image_url ? String(req.body.image_url).trim() : null);
    const normalizedImages = rawImages.length > 0 ? rawImages : (primaryImage ? [primaryImage] : []);
    const videoUrl = req.body?.video_url ? String(req.body.video_url).trim() : null;
    const rawBrokType = String(req.body?.brokerage_type || '').trim().toLowerCase();
    const hasBrokerage = rawBrokType === 'with_brokerage' || req.body?.has_brokerage === true;
    const brokerageType = hasBrokerage ? 'with_brokerage' : 'without_brokerage';
    const brokerageAmount = hasBrokerage ? String(req.body?.brokerage_amount || '').trim() : '';

    const property = {
      id,
      title,
      deal_type: dealType,
      property_type: String(req.body?.property_type || 'Shop / Commercial').trim(),
      price: Number.isFinite(price) ? price : 0,
      price_label: priceLabel,
      area_sqft: String(req.body?.area_sqft || '').trim(),
      furnishing: String(req.body?.furnishing || 'Unfurnished').trim(),
      brokerage_type: brokerageType,
      has_brokerage: hasBrokerage,
      brokerage_amount: brokerageAmount,
      contact_name: String(req.body?.contact_name || user?.full_name || 'Owner / Broker').trim(),
      contact_phone: contactPhone,
      address: String(req.body?.address || store?.address || user?.address || '').trim(),
      city: String(req.body?.city || store?.city || 'Surat').trim(),
      state: String(req.body?.state || store?.state || 'Gujarat').trim(),
      country: 'India',
      latitude: Number.isFinite(lat) ? lat : 21.1702,
      longitude: Number.isFinite(lng) ? lng : 72.8311,
      image_url: primaryImage,
      images: normalizedImages,
      video_url: videoUrl,
      description: String(req.body?.description || '').trim(),
      posted_by_id: String(req.user.id),
      posted_by_name: user?.full_name || 'User',
      posted_by_role: req.user.role || 'customer',
      store_id: store?.id ? String(store.id) : null,
      is_active: true,
      created_at: nowIso,
      updated_at: nowIso,
    };

    await db.collection(COLLECTION).doc(id).set(property);
    emitPropertyEvent('property_created', property);

    return res.status(201).json({ success: true, property });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Update Own Property Listing
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const docRef = db.collection(COLLECTION).doc(String(req.params.id));
    const snap = await docRef.get();
    if (!snap.exists) {
      return res.status(404).json({ success: false, error: 'Property listing not found' });
    }
    const existing = snap.data() || {};
    if (String(existing.posted_by_id) !== String(req.user.id) && req.user.role !== 'superadmin') {
      return res.status(403).json({ success: false, error: 'You can only edit your own property listings' });
    }

    const editRawImages = Array.isArray(req.body?.images)
      ? req.body.images.map((u) => String(u || '').trim()).filter(Boolean).slice(0, 8)
      : null;
    const editHasBrokerage =
      req.body?.brokerage_type !== undefined || req.body?.has_brokerage !== undefined
        ? (String(req.body?.brokerage_type || '').toLowerCase() === 'with_brokerage' || req.body?.has_brokerage === true)
        : undefined;

    const updated = {
      ...existing,
      ...(req.body?.title !== undefined ? { title: String(req.body.title).trim() } : {}),
      ...(req.body?.deal_type !== undefined ? { deal_type: String(req.body.deal_type).trim().toLowerCase() } : {}),
      ...(req.body?.property_type !== undefined ? { property_type: String(req.body.property_type).trim() } : {}),
      ...(req.body?.price !== undefined ? { price: Number(req.body.price) || 0 } : {}),
      ...(req.body?.price_label !== undefined ? { price_label: String(req.body.price_label).trim() } : {}),
      ...(req.body?.area_sqft !== undefined ? { area_sqft: String(req.body.area_sqft).trim() } : {}),
      ...(editHasBrokerage !== undefined
        ? {
            has_brokerage: editHasBrokerage,
            brokerage_type: editHasBrokerage ? 'with_brokerage' : 'without_brokerage',
            brokerage_amount: editHasBrokerage
              ? String(req.body?.brokerage_amount ?? existing.brokerage_amount ?? '').trim()
              : '',
          }
        : req.body?.brokerage_amount !== undefined
          ? { brokerage_amount: String(req.body.brokerage_amount).trim() }
          : {}),
      ...(req.body?.contact_name !== undefined ? { contact_name: String(req.body.contact_name).trim() } : {}),
      ...(req.body?.contact_phone !== undefined ? { contact_phone: String(req.body.contact_phone).trim() } : {}),
      ...(req.body?.address !== undefined ? { address: String(req.body.address).trim() } : {}),
      ...(req.body?.city !== undefined ? { city: String(req.body.city).trim() } : {}),
      ...(req.body?.state !== undefined ? { state: String(req.body.state).trim() } : {}),
      ...(req.body?.description !== undefined ? { description: String(req.body.description).trim() } : {}),
      ...(editRawImages !== null
        ? { images: editRawImages, image_url: editRawImages[0] || null }
        : req.body?.image_url !== undefined
          ? { image_url: req.body.image_url, images: req.body.image_url ? [req.body.image_url] : [] }
          : {}),
      ...(req.body?.video_url !== undefined ? { video_url: req.body.video_url || null } : {}),
      ...(req.body?.is_active !== undefined ? { is_active: Boolean(req.body.is_active) } : {}),
      updated_at: new Date().toISOString(),
    };

    await docRef.set(updated, { merge: true });
    emitPropertyEvent('property_updated', updated);
    return res.json({ success: true, property: updated });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Delete Own Property Listing
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const docRef = db.collection(COLLECTION).doc(String(req.params.id));
    const snap = await docRef.get();
    if (!snap.exists) {
      return res.status(404).json({ success: false, error: 'Property listing not found' });
    }
    const existing = snap.data() || {};
    if (String(existing.posted_by_id) !== String(req.user.id) && req.user.role !== 'superadmin') {
      return res.status(403).json({ success: false, error: 'You can only delete your own property listings' });
    }

    await docRef.delete();
    emitPropertyEvent('property_deleted', { id: String(req.params.id) });
    return res.json({ success: true, deleted_id: String(req.params.id) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
