const express = require('express');
const { v4: uuidv4 } = require('uuid');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const { User, Store } = require('../models');
const { db } = require('../config/firebase');
const { getIO } = require('../socket');
const { sendPushToUser } = require('../services/pushService');
const {
  COLLECTIONS,
  listByField,
  listAllMeetings,
  getById,
  upsertDoc,
  deleteDocById
} = require('../services/erpDataService');

const ALLOWED_STATUSES = ['scheduled', 'confirmed', 'completed', 'cancelled'];

function emitMeetingEvent(event, payload) {
  try {
    const io = getIO();
    if (payload.client_id) io.to(`user:${payload.client_id}`).emit(event, payload);
    if (payload.organizer_id) io.to(`user:${payload.organizer_id}`).emit(event, payload);
    if (payload.store_id) io.to(`store:${payload.store_id}`).emit(event, payload);
    io.emit(event, payload);
  } catch {
    // Ignore when running outside full HTTP+Socket server
  }
}

// 1. Client picker list (customers + for superadmin also merchants/CA stores)
router.get('/clients', requireAuth, async (req, res) => {
  try {
    const snap = await db.collection('users').get();
    const isAdmin = req.user.role === 'superadmin';
    const allUsers = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const clients = allUsers
      .filter((u) => {
        if (String(u.id) === String(req.user.id)) return false;
        if (isAdmin) return u.role === 'customer' || u.role === 'dukandar';
        return u.role === 'customer' || u.role === 'dukandar';
      })
      .map((u) => ({
        id: String(u.id),
        full_name: u.full_name || u.email || 'Client',
        email: u.email || '',
        phone: u.phone || '',
        role: u.role || 'customer',
        avatar_url: u.avatar_url || null
      }))
      .sort((a, b) => a.full_name.localeCompare(b.full_name));

    return res.json({ success: true, clients });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Logged-in user's meetings (as Client OR as CA/Shopkeeper/Organizer)
router.get('/my', requireAuth, async (req, res) => {
  try {
    const uid = String(req.user.id);
    const [asClient, asOrganizer] = await Promise.all([
      listByField(COLLECTIONS.MEETINGS, 'client_id', uid, 'scheduled_date'),
      listByField(COLLECTIONS.MEETINGS, 'organizer_id', uid, 'scheduled_date')
    ]);

    let asStore = [];
    if (req.user.role === 'dukandar') {
      const store = await Store.findByOwnerId(uid).catch(() => null);
      if (store?.id) {
        asStore = await listByField(COLLECTIONS.MEETINGS, 'store_id', store.id, 'scheduled_date');
      }
    }

    const mergedMap = new Map();
    for (const m of [...asClient, ...asOrganizer, ...asStore]) {
      mergedMap.set(String(m.id), m);
    }
    const meetings = Array.from(mergedMap.values()).sort((a, b) => {
      const da = `${a.scheduled_date || ''}T${a.scheduled_time || '00:00'}`;
      const dbStr = `${b.scheduled_date || ''}T${b.scheduled_time || '00:00'}`;
      return dbStr.localeCompare(da);
    });
    return res.json({ success: true, meetings });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Superadmin Full Meeting History
router.get('/admin', requireAuth, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({ success: false, error: 'Superadmin access required' });
    }
    const meetings = await listAllMeetings();
    return res.json({ success: true, meetings });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Schedule New Meeting (CA / Shopkeeper Partner / Admin -> Client)
router.post('/', requireAuth, async (req, res) => {
  try {
    if (req.user.role !== 'dukandar' && req.user.role !== 'superadmin') {
      return res.status(403).json({ success: false, error: 'Only service partners, CA, or Admin can schedule meetings' });
    }

    const {
      title,
      client_id,
      scheduled_date,
      scheduled_time,
      meeting_mode = 'Video Call',
      meeting_link = '',
      agenda = '',
      store_id
    } = req.body || {};

    if (!title || !client_id || !scheduled_date || !scheduled_time) {
      return res.status(400).json({
        success: false,
        error: 'title, client_id, scheduled_date, and scheduled_time are required'
      });
    }

    const clientUser = await User.findById(client_id).catch(() => null);
    const organizerUser = req.user.role === 'superadmin'
      ? { full_name: 'LocalSetu Admin', role: 'superadmin' }
      : await User.findById(req.user.id).catch(() => null);

    let store = null;
    if (store_id) store = await Store.findById(store_id).catch(() => null);
    else if (req.user.role === 'dukandar') store = await Store.findByOwnerId(req.user.id).catch(() => null);

    const id = uuidv4();
    const nowIso = new Date().toISOString();
    const meeting = {
      id,
      title: String(title).trim(),
      organizer_id: String(req.user.id),
      organizer_name: req.body.organizer_name || store?.name || organizerUser?.full_name || 'LocalSetu Partner',
      organizer_role: req.user.role,
      store_id: store?.id ? String(store.id) : null,
      store_name: store?.name || '',
      client_id: String(client_id),
      client_name: String(req.body.client_name || clientUser?.full_name || 'Client').trim(),
      client_email: String(req.body.client_email || clientUser?.email || '').trim(),
      client_phone: String(req.body.client_phone || clientUser?.phone || '').trim(),
      scheduled_date: String(scheduled_date).trim(),
      scheduled_time: String(scheduled_time).trim(),
      meeting_mode: String(meeting_mode).trim(),
      meeting_link: String(meeting_link || '').trim(),
      agenda: String(agenda || '').trim(),
      status: 'scheduled',
      created_at: nowIso,
      updated_at: nowIso
    };

    await upsertDoc(COLLECTIONS.MEETINGS, id, meeting);
    emitMeetingEvent('meeting_scheduled', meeting);

    sendPushToUser({
      userId: meeting.client_id,
      title: `Meeting Scheduled: ${meeting.title}`,
      body: `${meeting.organizer_name} scheduled a ${meeting.meeting_mode} on ${meeting.scheduled_date} at ${meeting.scheduled_time}.`,
      data: { type: 'meeting_scheduled', meetingId: meeting.id }
    }).catch(() => {});

    return res.status(201).json({ success: true, meeting });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Update Meeting Status / Reschedule
router.patch('/:id/status', requireAuth, async (req, res) => {
  try {
    const existing = await getById(COLLECTIONS.MEETINGS, req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Meeting not found' });

    const uid = String(req.user.id);
    const isAllowed =
      req.user.role === 'superadmin' ||
      String(existing.organizer_id) === uid ||
      String(existing.client_id) === uid;
    if (!isAllowed) return res.status(403).json({ success: false, error: 'Forbidden' });

    const nextStatus = req.body.status ? String(req.body.status).toLowerCase() : existing.status;
    if (!ALLOWED_STATUSES.includes(nextStatus)) {
      return res.status(400).json({ success: false, error: `Invalid status. Allowed: ${ALLOWED_STATUSES.join(', ')}` });
    }

    const updated = {
      ...existing,
      status: nextStatus,
      scheduled_date: req.body.scheduled_date || existing.scheduled_date,
      scheduled_time: req.body.scheduled_time || existing.scheduled_time,
      meeting_link: req.body.meeting_link !== undefined ? String(req.body.meeting_link) : existing.meeting_link,
      agenda: req.body.agenda !== undefined ? String(req.body.agenda) : existing.agenda,
      updated_at: new Date().toISOString()
    };
    await upsertDoc(COLLECTIONS.MEETINGS, existing.id, updated);
    emitMeetingEvent('meeting_updated', updated);

    const notifyTarget = uid === String(existing.client_id) ? existing.organizer_id : existing.client_id;
    if (notifyTarget) {
      sendPushToUser({
        userId: notifyTarget,
        title: `Meeting ${nextStatus.toUpperCase()}: ${updated.title}`,
        body: `Date: ${updated.scheduled_date} at ${updated.scheduled_time}`,
        data: { type: 'meeting_updated', meetingId: updated.id, status: nextStatus }
      }).catch(() => {});
    }

    return res.json({ success: true, meeting: updated });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Delete Meeting
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const existing = await getById(COLLECTIONS.MEETINGS, req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Meeting not found' });

    const uid = String(req.user.id);
    if (req.user.role !== 'superadmin' && String(existing.organizer_id) !== uid) {
      return res.status(403).json({ success: false, error: 'Only meeting organizer or admin can delete it' });
    }
    await deleteDocById(COLLECTIONS.MEETINGS, req.params.id);
    emitMeetingEvent('meeting_deleted', { id: req.params.id, client_id: existing.client_id, organizer_id: existing.organizer_id });
    return res.json({ success: true, deleted_id: req.params.id });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;

