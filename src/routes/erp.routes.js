const express = require('express');
const { v4: uuidv4 } = require('uuid');
const router = express.Router();
const { requireAuth, requireAuthOrQueryToken } = require('../middleware/auth');
const { Store, User } = require('../models');
const {
  computeProfitAndLoss,
  buildGstr1Payload,
  buildGstr2Payload,
  buildGstr3bPayload,
  buildGstGovSheetCsv,
  getGstPortalStatus,
  submitToGstPortal,
  getDefaultFp,
  filterByPeriod,
  isValidGstin,
  resolveStateCode,
  STATE_CODES
} = require('../services/gstService');
const {
  generateBillPdf,
  generateExpensesPdf,
  generatePnlPdf,
  generateGstReportPdf
} = require('../services/pdfService');
const {
  COLLECTIONS,
  listByField,
  getById,
  upsertDoc,
  deleteDocById,
  resolveAuthorizedStore,
  saveBillRecord,
  saveExpenseRecord
} = require('../services/erpDataService');

function sendPdf(res, buffer, filename, inline = false) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${filename}"`);
  res.setHeader('Content-Length', buffer.length);
  return res.send(buffer);
}

// ---------------------------------------------------------------------------
// 1. Store & Profile Management (+ GSTIN / State Code)
// ---------------------------------------------------------------------------
router.get('/store-profile', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const user = await User.findById(req.user.id).catch(() => null);
    return res.json({
      success: true,
      store: resolved.store,
      profile: user
        ? { id: user.id, full_name: user.full_name, email: user.email, phone: user.phone, avatar_url: user.avatar_url, role: user.role }
        : null,
      state_codes: STATE_CODES
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/store-profile', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const { store } = resolved;

    const cleanGstin = req.body.gstin !== undefined ? String(req.body.gstin).trim().toUpperCase() : store.gstin;
    if (cleanGstin && !isValidGstin(cleanGstin)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid 15-character GSTIN format (example: 24ABCDE1234F1Z5).'
      });
    }

    const derivedStateCode = cleanGstin
      ? cleanGstin.slice(0, 2)
      : resolveStateCode(req.body.state_code || req.body.state || store.state_code || store.state, '24');

    const storeUpdates = {};
    const storeFields = [
      'name', 'legal_name', 'category', 'business_offering_type', 'address', 'state',
      'city', 'pincode', 'phone', 'whatsapp_number', 'description', 'online_orders_enabled',
      'standard_open_time', 'standard_close_time', 'invoice_prefix', 'pan', 'logo_url', 'banner_url'
    ];
    for (const f of storeFields) {
      if (req.body[f] !== undefined) storeUpdates[f] = req.body[f];
    }
    if (req.body.gstin !== undefined) storeUpdates.gstin = cleanGstin;
    storeUpdates.state_code = req.body.state_code ? resolveStateCode(req.body.state_code, derivedStateCode) : derivedStateCode;

    const updatedStore = await Store.update(store.id, storeUpdates);

    let updatedProfile = null;
    if (req.body.owner_name !== undefined || req.body.owner_phone !== undefined || req.body.owner_avatar !== undefined) {
      const userUpdates = {};
      if (req.body.owner_name !== undefined) userUpdates.full_name = req.body.owner_name;
      if (req.body.owner_phone !== undefined) userUpdates.phone = req.body.owner_phone;
      if (req.body.owner_avatar !== undefined) userUpdates.avatar_url = req.body.owner_avatar;
      updatedProfile = await User.update(req.user.id, userUpdates).catch(() => null);
    }

    return res.json({
      success: true,
      store: updatedStore,
      profile: updatedProfile
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// 2. ERP Quick Dashboard Summary
// ---------------------------------------------------------------------------
router.get('/dashboard', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const { store } = resolved;

    const [purchaseBills, sellingBills, expenses, orders] = await Promise.all([
      listByField(COLLECTIONS.PURCHASE_BILLS, 'store_id', store.id, 'bill_date'),
      listByField(COLLECTIONS.SELLING_BILLS, 'store_id', store.id, 'invoice_date'),
      listByField(COLLECTIONS.EXPENSES, 'store_id', store.id, 'expense_date'),
      listByField(COLLECTIONS.ORDERS, 'store_id', store.id, 'created_at')
    ]);

    const pnl = computeProfitAndLoss({ purchaseBills, sellingBills, expenses });
    return res.json({
      success: true,
      store,
      portal_status: getGstPortalStatus(store),
      counts: {
        purchase_bills: purchaseBills.length,
        selling_bills: sellingBills.length,
        expenses: expenses.length,
        orders: orders.length,
        pending_orders: orders.filter((o) => o.status === 'pending').length
      },
      pnl
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// 3. Purchase Bills CRUD + PDF
// ---------------------------------------------------------------------------
router.get('/purchase-bills', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const bills = await listByField(COLLECTIONS.PURCHASE_BILLS, 'store_id', resolved.store.id, 'bill_date');
    return res.json({ success: true, bills });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/purchase-bills', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    if (!Array.isArray(req.body.items) || !req.body.items.length) {
      return res.status(400).json({ success: false, error: 'At least one item line is required' });
    }
    const bill = await saveBillRecord({
      kind: 'purchase',
      store: resolved.store,
      ownerId: req.user.id,
      payload: req.body
    });
    return res.status(201).json({ success: true, bill });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/purchase-bills/:id', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const existing = await getById(COLLECTIONS.PURCHASE_BILLS, req.params.id);
    if (!existing || String(existing.store_id) !== String(resolved.store.id)) {
      return res.status(404).json({ success: false, error: 'Purchase bill not found' });
    }
    const bill = await saveBillRecord({
      kind: 'purchase',
      store: resolved.store,
      ownerId: req.user.id,
      payload: { ...existing, ...req.body },
      existingId: existing.id
    });
    return res.json({ success: true, bill });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/purchase-bills/:id', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const existing = await getById(COLLECTIONS.PURCHASE_BILLS, req.params.id);
    if (!existing || String(existing.store_id) !== String(resolved.store.id)) {
      return res.status(404).json({ success: false, error: 'Purchase bill not found' });
    }
    await deleteDocById(COLLECTIONS.PURCHASE_BILLS, req.params.id);
    return res.json({ success: true, deleted_id: req.params.id });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/purchase-bills/:id/pdf', requireAuthOrQueryToken, async (req, res) => {
  try {
    const existing = await getById(COLLECTIONS.PURCHASE_BILLS, req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Purchase bill not found' });
    const store = await Store.findById(existing.store_id);
    if (req.user.role !== 'superadmin' && String(store?.owner_id) !== String(req.user.id)) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }
    const buf = await generateBillPdf(existing, store, 'purchase');
    return sendPdf(res, buf, `Purchase-${existing.bill_no || existing.id}.pdf`);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// 4. Selling Bills CRUD + PDF
// ---------------------------------------------------------------------------
router.get('/selling-bills', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const bills = await listByField(COLLECTIONS.SELLING_BILLS, 'store_id', resolved.store.id, 'invoice_date');
    return res.json({ success: true, bills });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/selling-bills', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    if (!Array.isArray(req.body.items) || !req.body.items.length) {
      return res.status(400).json({ success: false, error: 'At least one item line is required' });
    }
    const bill = await saveBillRecord({
      kind: 'selling',
      store: resolved.store,
      ownerId: req.user.id,
      payload: req.body
    });
    return res.status(201).json({ success: true, bill });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/selling-bills/:id', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const existing = await getById(COLLECTIONS.SELLING_BILLS, req.params.id);
    if (!existing || String(existing.store_id) !== String(resolved.store.id)) {
      return res.status(404).json({ success: false, error: 'Selling bill not found' });
    }
    const bill = await saveBillRecord({
      kind: 'selling',
      store: resolved.store,
      ownerId: req.user.id,
      payload: { ...existing, ...req.body },
      existingId: existing.id
    });
    return res.json({ success: true, bill });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/selling-bills/:id', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const existing = await getById(COLLECTIONS.SELLING_BILLS, req.params.id);
    if (!existing || String(existing.store_id) !== String(resolved.store.id)) {
      return res.status(404).json({ success: false, error: 'Selling bill not found' });
    }
    await deleteDocById(COLLECTIONS.SELLING_BILLS, req.params.id);
    return res.json({ success: true, deleted_id: req.params.id });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/selling-bills/:id/pdf', requireAuthOrQueryToken, async (req, res) => {
  try {
    const existing = await getById(COLLECTIONS.SELLING_BILLS, req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Selling bill not found' });
    const store = await Store.findById(existing.store_id);
    const isOwner = String(store?.owner_id) === String(req.user.id);
    const isBillCustomer = existing.customer_id && String(existing.customer_id) === String(req.user.id);
    if (req.user.role !== 'superadmin' && !isOwner && !isBillCustomer) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }
    const buf = await generateBillPdf(existing, store, 'selling');
    return sendPdf(res, buf, `Invoice-${existing.invoice_no || existing.id}.pdf`);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// 5. Expenses Management + PDF
// ---------------------------------------------------------------------------
router.get('/expenses', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const all = await listByField(COLLECTIONS.EXPENSES, 'store_id', resolved.store.id, 'expense_date');
    const expenses = filterByPeriod(all, 'expense_date', { from: req.query.from, to: req.query.to });
    return res.json({ success: true, expenses });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/expenses', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    if (!req.body.title || req.body.amount === undefined) {
      return res.status(400).json({ success: false, error: 'Expense title and amount are required' });
    }
    const expense = await saveExpenseRecord({
      store: resolved.store,
      ownerId: req.user.id,
      payload: req.body
    });
    return res.status(201).json({ success: true, expense });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/expenses/:id', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const existing = await getById(COLLECTIONS.EXPENSES, req.params.id);
    if (!existing || String(existing.store_id) !== String(resolved.store.id)) {
      return res.status(404).json({ success: false, error: 'Expense entry not found' });
    }
    const expense = await saveExpenseRecord({
      store: resolved.store,
      ownerId: req.user.id,
      payload: { ...existing, ...req.body },
      existingId: existing.id
    });
    return res.json({ success: true, expense });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/expenses/:id', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const existing = await getById(COLLECTIONS.EXPENSES, req.params.id);
    if (!existing || String(existing.store_id) !== String(resolved.store.id)) {
      return res.status(404).json({ success: false, error: 'Expense entry not found' });
    }
    await deleteDocById(COLLECTIONS.EXPENSES, req.params.id);
    return res.json({ success: true, deleted_id: req.params.id });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/expenses/pdf', requireAuthOrQueryToken, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const all = await listByField(COLLECTIONS.EXPENSES, 'store_id', resolved.store.id, 'expense_date');
    const expenses = filterByPeriod(all, 'expense_date', { from: req.query.from, to: req.query.to });
    const buf = await generateExpensesPdf({
      store: resolved.store,
      expenses,
      from: req.query.from,
      to: req.query.to
    });
    return sendPdf(res, buf, `Expenses-${resolved.store.id.slice(0, 6)}.pdf`);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// 6. Profit & Loss Report + PDF
// ---------------------------------------------------------------------------
async function loadPnlForStore(store, { from, to }) {
  const [purchaseBills, sellingBills, expenses] = await Promise.all([
    listByField(COLLECTIONS.PURCHASE_BILLS, 'store_id', store.id, 'bill_date'),
    listByField(COLLECTIONS.SELLING_BILLS, 'store_id', store.id, 'invoice_date'),
    listByField(COLLECTIONS.EXPENSES, 'store_id', store.id, 'expense_date')
  ]);
  return computeProfitAndLoss({ purchaseBills, sellingBills, expenses, from, to });
}

router.get('/reports/pnl', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const pnl = await loadPnlForStore(resolved.store, { from: req.query.from, to: req.query.to });
    return res.json({ success: true, store: resolved.store, pnl });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/reports/pnl/pdf', requireAuthOrQueryToken, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const pnl = await loadPnlForStore(resolved.store, { from: req.query.from, to: req.query.to });
    const buf = await generatePnlPdf({ store: resolved.store, pnl });
    return sendPdf(res, buf, `Profit-Loss-${resolved.store.id.slice(0, 6)}.pdf`);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// 7. GST Reports (GSTR-1, GSTR-2, GSTR-3B) + PDF + JSON + Portal Sync
// ---------------------------------------------------------------------------
async function computeGstData(type, store, { fp, from, to }) {
  const normType = String(type || 'gstr1').toLowerCase().replace(/[^a-z0-9]/g, '');
  const resolvedFp = fp || getDefaultFp();
  const [purchaseBills, sellingBills] = await Promise.all([
    listByField(COLLECTIONS.PURCHASE_BILLS, 'store_id', store.id, 'bill_date'),
    listByField(COLLECTIONS.SELLING_BILLS, 'store_id', store.id, 'invoice_date')
  ]);

  if (normType === 'gstr1') {
    return { returnType: 'GSTR-1', fp: resolvedFp, data: buildGstr1Payload({ store, sellingBills, fp: resolvedFp, from, to }) };
  }
  if (normType === 'gstr2' || normType === 'gstr2b' || normType === 'gstr2a') {
    return { returnType: 'GSTR-2', fp: resolvedFp, data: buildGstr2Payload({ store, purchaseBills, fp: resolvedFp, from, to }) };
  }
  if (normType === 'gstr3b') {
    return { returnType: 'GSTR-3B', fp: resolvedFp, data: buildGstr3bPayload({ store, sellingBills, purchaseBills, fp: resolvedFp, from, to }) };
  }
  return null;
}

router.get('/gst/portal/status', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const submissions = await listByField(COLLECTIONS.GST_SUBMISSIONS, 'store_id', resolved.store.id, 'created_at');
    return res.json({
      success: true,
      portal: getGstPortalStatus(resolved.store),
      submissions: submissions.slice(0, 20)
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/gst/portal/upload', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });

    const { return_type = 'gstr1', fp, from, to, auth_token, gstn_username } = req.body;
    const computed = await computeGstData(return_type, resolved.store, { fp, from, to });
    if (!computed) return res.status(400).json({ success: false, error: 'Unsupported return_type. Use gstr1, gstr2, or gstr3b.' });

    const result = await submitToGstPortal({
      store: resolved.store,
      returnType: computed.returnType,
      fp: computed.fp,
      payload: computed.data,
      authToken: auth_token,
      username: gstn_username
    });

    const logId = uuidv4();
    const submissionLog = {
      id: logId,
      store_id: String(resolved.store.id),
      gstin: computed.data.gstin,
      return_type: computed.returnType,
      fp: computed.fp,
      mode: result.mode,
      status: result.submitted_to_portal ? 'submitted_to_gstn' : (result.success ? 'offline_json_ready' : 'blocked'),
      arn: result.arn || null,
      note: result.message || result.error || '',
      created_at: new Date().toISOString()
    };
    await upsertDoc(COLLECTIONS.GST_SUBMISSIONS, logId, submissionLog);

    return res.json({
      ...result,
      submission: submissionLog,
      gstn_payload: computed.data
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/gst/:type', requireAuth, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const computed = await computeGstData(req.params.type, resolved.store, {
      fp: req.query.fp,
      from: req.query.from,
      to: req.query.to
    });
    if (!computed) return res.status(400).json({ success: false, error: 'Invalid GST return type' });
    return res.json({
      success: true,
      portal: getGstPortalStatus(resolved.store),
      report: computed.data
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/gst/:type/pdf', requireAuthOrQueryToken, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const computed = await computeGstData(req.params.type, resolved.store, {
      fp: req.query.fp,
      from: req.query.from,
      to: req.query.to
    });
    if (!computed) return res.status(400).json({ success: false, error: 'Invalid GST return type' });

    const buf = await generateGstReportPdf({
      store: resolved.store,
      returnType: computed.returnType,
      fp: computed.fp,
      data: computed.data
    });
    return sendPdf(res, buf, `${computed.returnType}_${computed.data.gstin}_${computed.fp}.pdf`);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/gst/:type/download-json', requireAuthOrQueryToken, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const computed = await computeGstData(req.params.type, resolved.store, {
      fp: req.query.fp,
      from: req.query.from,
      to: req.query.to
    });
    if (!computed) return res.status(400).json({ success: false, error: 'Invalid GST return type' });

    const filename = `${computed.returnType.replace('-', '')}_${computed.data.gstin}_${computed.fp}.json`;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(JSON.stringify(computed.data, null, 2));
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/gst/:type/sheet', requireAuthOrQueryToken, async (req, res) => {
  try {
    const resolved = await resolveAuthorizedStore(req);
    if (resolved.error) return res.status(resolved.status).json({ success: false, error: resolved.error });
    const computed = await computeGstData(req.params.type, resolved.store, {
      fp: req.query.fp,
      from: req.query.from,
      to: req.query.to
    });
    if (!computed) return res.status(400).json({ success: false, error: 'Invalid GST return type' });

    const csv = buildGstGovSheetCsv(computed);
    const filename = `${computed.returnType.replace('-', '')}_GOV_SHEET_${computed.data.gstin}_${computed.fp}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(`\uFEFF${csv}`);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;

