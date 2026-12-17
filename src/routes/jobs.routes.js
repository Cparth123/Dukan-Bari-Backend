const express = require('express');
const { v4: uuidv4 } = require('uuid');
const router = express.Router();
const { db } = require('../config/firebase');
const { requireAuth } = require('../middleware/auth');
const { User, Store } = require('../models');
const { getIO } = require('../socket');
const { filterAndSortListings, collectLocationFacets } = require('../services/geoService');

const COLLECTION = 'jobs';

const JOB_ROLES = [
  'Sales & Counter',
  'Delivery & Rider',
  'Accountant & CA',
  'Technician & Repair',
  'Office & Admin',
  'Helper & Loader',
  'Marketing & Field',
  'Manager & Supervisor',
  'Telecaller & Support',
  'Other',
];

const EMPLOYMENT_TYPES = ['Full-Time', 'Part-Time', 'Contract', 'Internship'];

function emitJobEvent(event, payload) {
  try {
    const io = getIO();
    io.emit(event, payload);
  } catch { }
}

// 1. List Jobs (Nearest / City / State / All India + Role Type filters)
router.get('/', async (req, res) => {
  try {
    const snap = await db.collection(COLLECTION).get();
    let jobs = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((j) => j.is_active !== false);

    const roleFilter = String(req.query.role_type || '').trim().toLowerCase();
    const empFilter = String(req.query.employment_type || '').trim().toLowerCase();
    const postedBy = String(req.query.posted_by || '').trim();

    if (roleFilter && roleFilter !== 'all') {
      jobs = jobs.filter((j) => String(j.role_type || '').toLowerCase() === roleFilter || String(j.role_type || '').toLowerCase().includes(roleFilter));
    }
    if (empFilter && empFilter !== 'all') {
      jobs = jobs.filter((j) => String(j.employment_type || '').toLowerCase() === empFilter);
    }
    if (postedBy) {
      jobs = jobs.filter((j) => String(j.posted_by_id || '') === postedBy);
    }

    const facets = collectLocationFacets(jobs);
    const filtered = filterAndSortListings(jobs, req.query, [
      'title',
      'company_name',
      'role_type',
      'employment_type',
      'salary_range',
      'address',
      'city',
      'state',
      'description',
    ]);

    return res.json({
      success: true,
      count: filtered.length,
      jobs: filtered,
      roles: JOB_ROLES,
      employment_types: EMPLOYMENT_TYPES,
      facets,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2. My Posted Jobs (Customer or Shopkeeper)
router.get('/my', requireAuth, async (req, res) => {
  try {
    const snap = await db.collection(COLLECTION).where('posted_by_id', '==', String(req.user.id)).get();
    const jobs = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (Date.parse(b.created_at || 0) || 0) - (Date.parse(a.created_at || 0) || 0));
    return res.json({ success: true, count: jobs.length, jobs });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Create Job Post (Both Customer & Shopkeeper can post)
router.post('/', requireAuth, async (req, res) => {
  try {
    const title = String(req.body?.title || '').trim();
    const roleType = String(req.body?.role_type || req.body?.role || '').trim();
    const hrPhone = String(req.body?.hr_phone || req.body?.phone || '').trim();

    if (!title || !roleType || !hrPhone) {
      return res.status(400).json({
        success: false,
        error: 'Job title, role type, and HR contact number are required.',
      });
    }

    const user = await User.findById(req.user.id).catch(() => null);
    const store = req.user.role === 'dukandar' ? await Store.findByOwnerId(req.user.id).catch(() => null) : null;

    const id = uuidv4();
    const nowIso = new Date().toISOString();
    const lat = req.body?.latitude !== undefined && req.body?.latitude !== '' ? Number(req.body.latitude) : (store?.latitude ?? user?.latitude ?? 21.1702);
    const lng = req.body?.longitude !== undefined && req.body?.longitude !== '' ? Number(req.body.longitude) : (store?.longitude ?? user?.longitude ?? 72.8311);

    const job = {
      id,
      title,
      company_name: String(req.body?.company_name || store?.name || user?.full_name || 'Local Employer').trim(),
      role_type: roleType,
      employment_type: String(req.body?.employment_type || 'Full-Time').trim(),
      salary_range: String(req.body?.salary_range || 'Negotiable').trim(),
      experience: String(req.body?.experience || 'Fresher / Experienced').trim(),
      hr_name: String(req.body?.hr_name || user?.full_name || 'HR Manager').trim(),
      hr_phone: hrPhone,
      address: String(req.body?.address || store?.address || user?.address || '').trim(),
      city: String(req.body?.city || store?.city || 'Surat').trim(),
      state: String(req.body?.state || store?.state || 'Gujarat').trim(),
      country: 'India',
      latitude: Number.isFinite(lat) ? lat : 21.1702,
      longitude: Number.isFinite(lng) ? lng : 72.8311,
      description: String(req.body?.description || '').trim(),
      posted_by_id: String(req.user.id),
      posted_by_name: user?.full_name || 'User',
      posted_by_role: req.user.role || 'customer',
      store_id: store?.id ? String(store.id) : null,
      is_active: true,
      created_at: nowIso,
      updated_at: nowIso,
    };

    await db.collection(COLLECTION).doc(id).set(job);
    emitJobEvent('job_created', job);

    return res.status(201).json({ success: true, job });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Update Own Job Post
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const docRef = db.collection(COLLECTION).doc(String(req.params.id));
    const snap = await docRef.get();
    if (!snap.exists) {
      return res.status(404).json({ success: false, error: 'Job post not found' });
    }
    const existing = snap.data() || {};
    if (String(existing.posted_by_id) !== String(req.user.id) && req.user.role !== 'superadmin') {
      return res.status(403).json({ success: false, error: 'You can only edit your own job posts' });
    }

    const updated = {
      ...existing,
      ...(req.body?.title !== undefined ? { title: String(req.body.title).trim() } : {}),
      ...(req.body?.company_name !== undefined ? { company_name: String(req.body.company_name).trim() } : {}),
      ...(req.body?.role_type !== undefined ? { role_type: String(req.body.role_type).trim() } : {}),
      ...(req.body?.employment_type !== undefined ? { employment_type: String(req.body.employment_type).trim() } : {}),
      ...(req.body?.salary_range !== undefined ? { salary_range: String(req.body.salary_range).trim() } : {}),
      ...(req.body?.experience !== undefined ? { experience: String(req.body.experience).trim() } : {}),
      ...(req.body?.hr_name !== undefined ? { hr_name: String(req.body.hr_name).trim() } : {}),
      ...(req.body?.hr_phone !== undefined ? { hr_phone: String(req.body.hr_phone).trim() } : {}),
      ...(req.body?.address !== undefined ? { address: String(req.body.address).trim() } : {}),
      ...(req.body?.city !== undefined ? { city: String(req.body.city).trim() } : {}),
      ...(req.body?.state !== undefined ? { state: String(req.body.state).trim() } : {}),
      ...(req.body?.description !== undefined ? { description: String(req.body.description).trim() } : {}),
      ...(req.body?.is_active !== undefined ? { is_active: Boolean(req.body.is_active) } : {}),
      updated_at: new Date().toISOString(),
    };

    await docRef.set(updated, { merge: true });
    emitJobEvent('job_updated', updated);
    return res.json({ success: true, job: updated });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Delete Own Job Post
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const docRef = db.collection(COLLECTION).doc(String(req.params.id));
    const snap = await docRef.get();
    if (!snap.exists) {
      return res.status(404).json({ success: false, error: 'Job post not found' });
    }
    const existing = snap.data() || {};
    if (String(existing.posted_by_id) !== String(req.user.id) && req.user.role !== 'superadmin') {
      return res.status(403).json({ success: false, error: 'You can only delete your own job posts' });
    }

    await docRef.delete();
    emitJobEvent('job_deleted', { id: String(req.params.id) });
    return res.json({ success: true, deleted_id: String(req.params.id) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
