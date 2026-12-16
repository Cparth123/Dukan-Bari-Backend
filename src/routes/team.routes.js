const express = require('express');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const { User, Store } = require('../models');
const { getIO } = require('../socket');
const { sendPushToUser } = require('../services/pushService');
const {
  COLLECTIONS,
  normUuid,
  listByField,
  getById,
  upsertDoc,
  deleteDocById
} = require('../services/erpDataService');

async function resolveStoreForActor(user) {
  if (!user?.id) return null;
  if (user.role === 'team_member') {
    const dbUser = await User.findById(user.id).catch(() => null);
    const byUser = await listByField(COLLECTIONS.TEAM_MEMBERS, 'user_id', String(user.id)).catch(() => []);
    const storeId = dbUser?.store_id || byUser[0]?.store_id;
    return storeId ? await Store.findById(storeId).catch(() => null) : null;
  }
  return await Store.findByOwnerId(user.id).catch(() => null);
}

function emitTeamEvent(event, payload) {
  try {
    const io = getIO();
    if (payload.store_id) io.to(`store:${payload.store_id}`).emit(event, payload);
    if (payload.assigned_to_user_id) io.to(`user:${payload.assigned_to_user_id}`).emit(event, payload);
    if (payload.user_id) io.to(`user:${payload.user_id}`).emit(event, payload);
  } catch {}
}

// 0. Public/Lightweight Stores Picker for Team Member Sign Up
router.get('/stores', async (req, res) => {
  try {
    const stores = await Store.list({ includeProducts: false });
    return res.json({
      success: true,
      stores: stores.map((s) => ({
        id: s.id,
        name: s.name || s.store_name,
        category: s.category,
        city: s.city,
        phone: s.phone,
      })),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 1. List Team Members for Store
router.get('/members', requireAuth, async (req, res) => {
  try {
    const storeId = req.query.storeId || req.query.store_id;
    const store = storeId ? await Store.findById(storeId) : await resolveStoreForActor(req.user);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

    const isOwner = normUuid(store.owner_id) === normUuid(req.user.id);
    if (req.user.role !== 'superadmin' && !isOwner && req.user.role !== 'team_member') {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }

    const members = await listByField(COLLECTIONS.TEAM_MEMBERS, 'store_id', store.id, 'created_at');
    return res.json({ success: true, members });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Add Team Member / Employee (creates Login User + TeamMember record)
router.post('/members', requireAuth, async (req, res) => {
  try {
    const storeId = req.body.store_id || req.body.storeId;
    const store = storeId ? await Store.findById(storeId) : await Store.findByOwnerId(req.user.id);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

    const isOwner = normUuid(store.owner_id) === normUuid(req.user.id);
    if (req.user.role !== 'superadmin' && !isOwner) {
      return res.status(403).json({ success: false, error: 'Only Store Owner can add team members' });
    }

    const fullName = String(req.body.full_name || req.body.name || '').trim();
    const email = String(req.body.email || '').toLowerCase().trim();
    const password = String(req.body.password || '').trim();
    const phone = String(req.body.phone || '').trim();
    const post = String(req.body.post || req.body.designation || 'Staff Member').trim();

    if (!fullName || !email || !email.includes('@')) {
      return res.status(400).json({ success: false, error: 'Full name and valid email address are required' });
    }
    if (!password || password.length < 6) {
      return res.status(400).json({ success: false, error: 'Password (minimum 6 characters) is required for team login' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    let userRecord = await User.findByEmail(email).catch(() => null);
    if (userRecord && ['dukandar', 'superadmin'].includes(userRecord.role)) {
      return res.status(400).json({ success: false, error: 'Email is already registered as a Store Owner/Admin' });
    }

    if (userRecord) {
      await User.update(userRecord.id, {
        full_name: fullName,
        phone: phone || userRecord.phone,
        password_hash: passwordHash,
        role: 'team_member',
        store_id: String(store.id),
        post,
        is_active: true,
        account_status: 'active',
      });
      userRecord = await User.findById(userRecord.id);
    } else {
      userRecord = await User.create({
        email,
        phone: phone || null,
        password_hash: passwordHash,
        full_name: fullName,
        role: 'team_member',
        store_id: String(store.id),
        post,
      });
      await User.update(userRecord.id, {
        store_id: String(store.id),
        post,
      });
    }

    const memberId = uuidv4();
    const nowIso = new Date().toISOString();
    const member = {
      id: memberId,
      store_id: String(store.id),
      owner_id: String(store.owner_id),
      user_id: String(userRecord.id),
      full_name: fullName,
      email,
      phone,
      post,
      is_active: true,
      created_at: nowIso,
      updated_at: nowIso,
    };

    await upsertDoc(COLLECTIONS.TEAM_MEMBERS, memberId, member);
    emitTeamEvent('team_member_added', member);

    return res.status(201).json({ success: true, member });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Delete Team Member
router.delete('/members/:id', requireAuth, async (req, res) => {
  try {
    const existing = await getById(COLLECTIONS.TEAM_MEMBERS, req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Team member not found' });

    const store = await Store.findById(existing.store_id).catch(() => null);
    if (req.user.role !== 'superadmin' && normUuid(store?.owner_id) !== normUuid(req.user.id)) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }

    await deleteDocById(COLLECTIONS.TEAM_MEMBERS, req.params.id);
    return res.json({ success: true, deleted_id: req.params.id });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 4. List Assigned Tasks (Owner sees all Store tasks; Employee sees Store/Assigned tasks)
router.get('/tasks', requireAuth, async (req, res) => {
  try {
    const storeId = req.query.storeId || req.query.store_id;
    const store = storeId ? await Store.findById(storeId) : await resolveStoreForActor(req.user);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

    const tasks = await listByField(COLLECTIONS.TEAM_TASKS, 'store_id', store.id, 'created_at');
    return res.json({ success: true, tasks });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Assign Task to Team Member
router.post('/tasks', requireAuth, async (req, res) => {
  try {
    const storeId = req.body.store_id || req.body.storeId;
    const store = storeId ? await Store.findById(storeId) : await resolveStoreForActor(req.user);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

    const isOwner = normUuid(store.owner_id) === normUuid(req.user.id);
    if (req.user.role !== 'superadmin' && !isOwner) {
      return res.status(403).json({ success: false, error: 'Only Store Owner can assign team tasks' });
    }

    const { assigned_to_id, title, description = '', priority = 'medium', due_date = '' } = req.body || {};
    if (!assigned_to_id || !title || !String(title).trim()) {
      return res.status(400).json({ success: false, error: 'Team member selection and task title are required' });
    }

    const member = await getById(COLLECTIONS.TEAM_MEMBERS, assigned_to_id);
    if (!member) return res.status(404).json({ success: false, error: 'Selected team member not found' });

    const taskId = uuidv4();
    const nowIso = new Date().toISOString();
    const task = {
      id: taskId,
      store_id: String(store.id),
      assigned_to_id: String(member.id),
      assigned_to_user_id: member.user_id || '',
      assigned_to_name: member.full_name,
      assigned_to_post: member.post || 'Staff',
      created_by_id: String(req.user.id),
      title: String(title).trim(),
      description: String(description).trim(),
      priority: String(priority).toLowerCase(),
      due_date: String(due_date || nowIso.slice(0, 10)),
      status: 'pending',
      created_at: nowIso,
      updated_at: nowIso,
    };

    await upsertDoc(COLLECTIONS.TEAM_TASKS, taskId, task);
    emitTeamEvent('team_task_assigned', task);

    if (member.user_id) {
      sendPushToUser({
        userId: member.user_id,
        title: `New Task Assigned: ${task.title}`,
        body: `Post: ${task.assigned_to_post} · Priority: ${task.priority.toUpperCase()}${task.due_date ? ` · Due ${task.due_date}` : ''}`,
        data: { type: 'team_task_assigned', taskId: task.id, storeId: store.id },
      }).catch(() => {});
    }

    return res.status(201).json({ success: true, task });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Update Task Status (Shopkeeper OR Employee)
router.patch('/tasks/:id/status', requireAuth, async (req, res) => {
  try {
    const existing = await getById(COLLECTIONS.TEAM_TASKS, req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Task not found' });

    const nextStatus = String(req.body.status || '').toLowerCase();
    if (!['pending', 'in_progress', 'completed'].includes(nextStatus)) {
      return res.status(400).json({ success: false, error: 'Allowed statuses: pending, in_progress, completed' });
    }

    const updated = {
      ...existing,
      status: nextStatus,
      updated_at: new Date().toISOString(),
    };
    await upsertDoc(COLLECTIONS.TEAM_TASKS, existing.id, updated);
    emitTeamEvent('team_task_updated', updated);
    return res.json({ success: true, task: updated });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 7. Delete Task
router.delete('/tasks/:id', requireAuth, async (req, res) => {
  try {
    const existing = await getById(COLLECTIONS.TEAM_TASKS, req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Task not found' });
    const store = await Store.findById(existing.store_id).catch(() => null);
    if (req.user.role !== 'superadmin' && normUuid(store?.owner_id) !== normUuid(req.user.id)) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }
    await deleteDocById(COLLECTIONS.TEAM_TASKS, req.params.id);
    return res.json({ success: true, deleted_id: req.params.id });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
