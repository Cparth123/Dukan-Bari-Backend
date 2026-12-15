const { v4: uuidv4 } = require('uuid');
const { db } = require('../config/firebase');
const { Store } = require('../models');
const {
  computeInvoiceItemsAndTotals,
  resolveStateCode,
  round2
} = require('./gstService');

const COLLECTIONS = {
  PURCHASE_BILLS: 'purchase_bills',
  SELLING_BILLS: 'selling_bills',
  EXPENSES: 'expenses',
  ADDRESSES: 'customer_addresses',
  ORDERS: 'orders',
  GST_SUBMISSIONS: 'gst_portal_submissions'
};

async function listByField(collection, field, value, sortField = 'created_at') {
  if (!value) return [];
  const snap = await db.collection(collection).where(field, '==', String(value)).get();
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  return rows.sort((a, b) => new Date(b[sortField] || b.created_at || 0) - new Date(a[sortField] || a.created_at || 0));
}

async function getById(collection, id) {
  const snap = await db.collection(collection).doc(String(id)).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

async function upsertDoc(collection, id, data) {
  await db.collection(collection).doc(String(id)).set(data, { merge: true });
  return data;
}

async function deleteDocById(collection, id) {
  await db.collection(collection).doc(String(id)).delete();
}

async function resolveAuthorizedStore(req) {
  const requestedStoreId = req.query.storeId || req.query.store_id || req.body?.store_id || req.body?.storeId;
  let store = null;

  if (requestedStoreId) {
    store = await Store.findById(requestedStoreId);
  } else if (req.user?.id) {
    store = await Store.findByOwnerId(req.user.id);
  }

  if (!store) return { error: 'Store not found for merchant account', status: 404 };

  if (req.user?.role !== 'superadmin' && String(store.owner_id) !== String(req.user?.id)) {
    return { error: 'Forbidden: You do not own this store', status: 403 };
  }
  return { store };
}

function generateSeqCode(prefix) {
  const now = new Date();
  const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const rnd = Math.floor(1000 + Math.random() * 9000);
  return `${prefix}-${ymd}-${rnd}`;
}

async function saveBillRecord({ kind = 'selling', store, ownerId, payload = {}, existingId = null }) {
  const isPurchase = kind === 'purchase';
  const collection = isPurchase ? COLLECTIONS.PURCHASE_BILLS : COLLECTIONS.SELLING_BILLS;
  const sellerStateCode = resolveStateCode(store?.state_code || store?.gstin || store?.state, '24');
  const partyGstin = isPurchase ? (payload.supplier_gstin || '') : (payload.customer_gstin || '');
  const posInput = payload.place_of_supply || (partyGstin.length >= 2 ? partyGstin.slice(0, 2) : sellerStateCode);

  const calc = computeInvoiceItemsAndTotals({
    items: payload.items || [],
    sellerStateCode,
    placeOfSupplyCode: posInput
  });

  const id = existingId || payload.id || uuidv4();
  const nowIso = new Date().toISOString();

  if (isPurchase) {
    const doc = {
      id,
      store_id: String(store.id),
      owner_id: String(ownerId || store.owner_id || ''),
      bill_no: String(payload.bill_no || generateSeqCode('PUR')).trim(),
      bill_date: payload.bill_date || nowIso.slice(0, 10),
      supplier_name: String(payload.supplier_name || 'Supplier').trim(),
      supplier_gstin: String(payload.supplier_gstin || '').trim().toUpperCase(),
      supplier_phone: String(payload.supplier_phone || '').trim(),
      place_of_supply: calc.place_of_supply,
      place_of_supply_name: calc.place_of_supply_name,
      is_inter_state: calc.is_inter_state,
      items: calc.items,
      subtotal: calc.subtotal,
      cgst_total: calc.cgst_total,
      sgst_total: calc.sgst_total,
      igst_total: calc.igst_total,
      gst_total: calc.gst_total,
      grand_total: calc.grand_total,
      payment_mode: payload.payment_mode || 'Bank / UPI',
      payment_status: payload.payment_status || 'paid',
      notes: payload.notes || '',
      created_at: payload.created_at || nowIso,
      updated_at: nowIso
    };
    await upsertDoc(collection, id, doc);
    return doc;
  }

  const prefix = store?.invoice_prefix || 'INV';
  const cleanBuyerGstin = String(payload.customer_gstin || '').trim().toUpperCase();
  const doc = {
    id,
    store_id: String(store.id),
    owner_id: String(ownerId || store.owner_id || ''),
    order_id: payload.order_id || null,
    customer_id: payload.customer_id || null,
    invoice_no: String(payload.invoice_no || generateSeqCode(prefix)).trim(),
    invoice_date: payload.invoice_date || nowIso.slice(0, 10),
    customer_name: String(payload.customer_name || 'Walk-in Customer').trim(),
    customer_gstin: cleanBuyerGstin,
    customer_phone: String(payload.customer_phone || '').trim(),
    customer_address: String(payload.customer_address || '').trim(),
    supply_type: cleanBuyerGstin.length === 15 ? 'B2B' : 'B2CS',
    place_of_supply: calc.place_of_supply,
    place_of_supply_name: calc.place_of_supply_name,
    is_inter_state: calc.is_inter_state,
    items: calc.items,
    subtotal: calc.subtotal,
    cgst_total: calc.cgst_total,
    sgst_total: calc.sgst_total,
    igst_total: calc.igst_total,
    gst_total: calc.gst_total,
    grand_total: calc.grand_total,
    payment_mode: payload.payment_mode || 'Cash / UPI',
    payment_status: payload.payment_status || 'paid',
    notes: payload.notes || '',
    created_at: payload.created_at || nowIso,
    updated_at: nowIso
  };
  await upsertDoc(collection, id, doc);
  return doc;
}

async function saveExpenseRecord({ store, ownerId, payload = {}, existingId = null }) {
  const id = existingId || payload.id || uuidv4();
  const nowIso = new Date().toISOString();
  const doc = {
    id,
    store_id: String(store.id),
    owner_id: String(ownerId || store.owner_id || ''),
    title: String(payload.title || 'Store Expense').trim(),
    category: String(payload.category || 'Utilities & Rent').trim(),
    amount: round2(payload.amount),
    gst_amount: round2(payload.gst_amount || 0),
    expense_date: payload.expense_date || nowIso.slice(0, 10),
    payment_mode: String(payload.payment_mode || 'Cash / UPI').trim(),
    notes: String(payload.notes || '').trim(),
    created_at: payload.created_at || nowIso,
    updated_at: nowIso
  };
  await upsertDoc(COLLECTIONS.EXPENSES, id, doc);
  return doc;
}

module.exports = {
  COLLECTIONS,
  listByField,
  getById,
  upsertDoc,
  deleteDocById,
  resolveAuthorizedStore,
  generateSeqCode,
  saveBillRecord,
  saveExpenseRecord
};

