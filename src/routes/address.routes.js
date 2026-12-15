const express = require('express');
const { v4: uuidv4 } = require('uuid');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const {
  COLLECTIONS,
  listByField,
  getById,
  upsertDoc,
  deleteDocById
} = require('../services/erpDataService');

async function unsetOtherDefaults(userId, keepId) {
  const existing = await listByField(COLLECTIONS.ADDRESSES, 'user_id', userId);
  await Promise.all(
    existing
      .filter((a) => a.id !== keepId && a.is_default)
      .map((a) => upsertDoc(COLLECTIONS.ADDRESSES, a.id, { is_default: false, updated_at: new Date().toISOString() }))
  );
}

router.get('/', requireAuth, async (req, res) => {
  try {
    const rows = await listByField(COLLECTIONS.ADDRESSES, 'user_id', req.user.id);
    const addresses = rows.sort((a, b) => Number(Boolean(b.is_default)) - Number(Boolean(a.is_default)));
    return res.json({ success: true, addresses });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/', requireAuth, async (req, res) => {
  try {
    const existing = await listByField(COLLECTIONS.ADDRESSES, 'user_id', req.user.id);
    const id = uuidv4();
    const nowIso = new Date().toISOString();
    const isDefault = existing.length === 0 ? true : Boolean(req.body.is_default);

    if (!req.body.address_line && !req.body.city) {
      return res.status(400).json({ success: false, error: 'Address line and city are required' });
    }

    const doc = {
      id,
      user_id: String(req.user.id),
      label: String(req.body.label || 'Home').trim(),
      full_name: String(req.body.full_name || req.user.full_name || '').trim(),
      phone: String(req.body.phone || req.user.phone || '').trim(),
      address_line: String(req.body.address_line || '').trim(),
      landmark: String(req.body.landmark || '').trim(),
      city: String(req.body.city || '').trim(),
      state: String(req.body.state || 'Gujarat').trim(),
      pincode: String(req.body.pincode || '').trim(),
      latitude: req.body.latitude !== undefined ? Number(req.body.latitude) : null,
      longitude: req.body.longitude !== undefined ? Number(req.body.longitude) : null,
      is_default: isDefault,
      created_at: nowIso,
      updated_at: nowIso
    };

    if (isDefault) await unsetOtherDefaults(req.user.id, id);
    await upsertDoc(COLLECTIONS.ADDRESSES, id, doc);
    return res.status(201).json({ success: true, address: doc });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/:id', requireAuth, async (req, res) => {
  try {
    const existing = await getById(COLLECTIONS.ADDRESSES, req.params.id);
    if (!existing || String(existing.user_id) !== String(req.user.id)) {
      return res.status(404).json({ success: false, error: 'Address not found' });
    }

    const isDefault = req.body.is_default !== undefined ? Boolean(req.body.is_default) : existing.is_default;
    if (isDefault) await unsetOtherDefaults(req.user.id, existing.id);

    const updated = {
      ...existing,
      label: req.body.label !== undefined ? String(req.body.label).trim() : existing.label,
      full_name: req.body.full_name !== undefined ? String(req.body.full_name).trim() : existing.full_name,
      phone: req.body.phone !== undefined ? String(req.body.phone).trim() : existing.phone,
      address_line: req.body.address_line !== undefined ? String(req.body.address_line).trim() : existing.address_line,
      landmark: req.body.landmark !== undefined ? String(req.body.landmark).trim() : existing.landmark,
      city: req.body.city !== undefined ? String(req.body.city).trim() : existing.city,
      state: req.body.state !== undefined ? String(req.body.state).trim() : existing.state,
      pincode: req.body.pincode !== undefined ? String(req.body.pincode).trim() : existing.pincode,
      is_default: isDefault,
      updated_at: new Date().toISOString()
    };

    await upsertDoc(COLLECTIONS.ADDRESSES, existing.id, updated);
    return res.json({ success: true, address: updated });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch('/:id/default', requireAuth, async (req, res) => {
  try {
    const existing = await getById(COLLECTIONS.ADDRESSES, req.params.id);
    if (!existing || String(existing.user_id) !== String(req.user.id)) {
      return res.status(404).json({ success: false, error: 'Address not found' });
    }
    await unsetOtherDefaults(req.user.id, existing.id);
    const updated = { ...existing, is_default: true, updated_at: new Date().toISOString() };
    await upsertDoc(COLLECTIONS.ADDRESSES, existing.id, updated);
    return res.json({ success: true, address: updated });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const existing = await getById(COLLECTIONS.ADDRESSES, req.params.id);
    if (!existing || String(existing.user_id) !== String(req.user.id)) {
      return res.status(404).json({ success: false, error: 'Address not found' });
    }
    await deleteDocById(COLLECTIONS.ADDRESSES, existing.id);

    if (existing.is_default) {
      const remaining = await listByField(COLLECTIONS.ADDRESSES, 'user_id', req.user.id);
      if (remaining.length > 0) {
        await upsertDoc(COLLECTIONS.ADDRESSES, remaining[0].id, {
          is_default: true,
          updated_at: new Date().toISOString()
        });
      }
    }
    return res.json({ success: true, deleted_id: existing.id });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;

