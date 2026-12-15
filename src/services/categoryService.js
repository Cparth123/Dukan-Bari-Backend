const { db } = require('../config/firebase');

const COLLECTION = 'categories';

const DEFAULT_CATEGORIES = [
  { id: 'cat_all', name: 'All', label: 'All Shops', group: 'shop', icon_key: 'store', image_key: 'all', keywords: [], is_default: true, is_active: true, sort_order: 1 },
  { id: 'cat_grocery', name: 'Grocery & Kirana', label: 'Grocery & Kirana', group: 'shop', icon_key: 'shopping_basket', image_key: 'grocery', keywords: ['grocery', 'kirana', 'general store', 'supermarket', 'provision'], is_default: true, is_active: true, sort_order: 2 },
  { id: 'cat_dairy', name: 'Dairy, Milk & Bakery', label: 'Dairy & Bakery', group: 'shop', icon_key: 'milk', image_key: 'dairy', keywords: ['dairy', 'milk', 'bakery', 'sweet', 'cake'], is_default: true, is_active: true, sort_order: 3 },
  { id: 'cat_pharmacy', name: 'Pharmacy & Medical', label: 'Pharmacy & Medical', group: 'shop', icon_key: 'pill', image_key: 'medical', keywords: ['pharmacy', 'medical', 'chemist', 'medicine'], is_default: true, is_active: true, sort_order: 4 },
  { id: 'cat_chaat', name: 'Panipuri & Chaat Lari', label: 'Chaat & Snacks', group: 'shop', icon_key: 'utensils', image_key: 'food', keywords: ['panipuri', 'chaat', 'fast food', 'snacks', 'restaurant'], is_default: true, is_active: true, sort_order: 5 },
  { id: 'cat_chai', name: 'Chai Kitli & Nasta Point', label: 'Chai & Nasta', group: 'shop', icon_key: 'coffee', image_key: 'food', keywords: ['chai', 'kitli', 'nasta', 'tea', 'cafe'], is_default: true, is_active: true, sort_order: 6 },
  { id: 'cat_electronics', name: 'Electronics & Mobile', label: 'Electronics', group: 'shop', icon_key: 'smartphone', image_key: 'tech', keywords: ['electronic', 'mobile', 'appliance', 'phone'], is_default: true, is_active: true, sort_order: 7 },
  { id: 'cat_saloon', name: 'Hair Saloon & Grooming', label: 'Saloon & Care', group: 'shop', icon_key: 'scissors', image_key: 'saloon', keywords: ['saloon', 'salon', 'grooming', 'barber', 'parlour'], is_default: true, is_active: true, sort_order: 8 },
  { id: 'cat_paan', name: 'Pan Masala & Paan Parlour', label: 'Paan Parlour', group: 'shop', icon_key: 'store', image_key: 'all', keywords: ['pan', 'paan', 'masala'], is_default: true, is_active: true, sort_order: 9 },
  { id: 'cat_mochi', name: 'Mochi & Shoe Repair', label: 'Shoe & Repair', group: 'shop', icon_key: 'wrench', image_key: 'tech', keywords: ['mochi', 'shoe', 'footwear', 'repair'], is_default: true, is_active: true, sort_order: 10 },
  { id: 'cat_ca', name: 'CA & Tax Consultant', label: 'CA & Tax Audit', group: 'professional', icon_key: 'calculator', image_key: 'finance', keywords: ['ca', 'chartered', 'tax', 'audit', 'income tax'], is_default: true, is_active: true, sort_order: 11 },
  { id: 'cat_accountant', name: 'Accountant & GST', label: 'Accountant & GST', group: 'professional', icon_key: 'receipt', image_key: 'finance', keywords: ['account', 'gst', 'bookkeep', 'billing', 'itr'], is_default: true, is_active: true, sort_order: 12 },
  { id: 'cat_advocate', name: 'Advocate & Legal Services', label: 'Advocate & Legal', group: 'professional', icon_key: 'scale', image_key: 'finance', keywords: ['advocate', 'legal', 'lawyer', 'notary', 'court'], is_default: true, is_active: true, sort_order: 13 },
  { id: 'cat_doctor', name: 'Doctor & Clinic', label: 'Doctor & Clinic', group: 'professional', icon_key: 'stethoscope', image_key: 'medical', keywords: ['doctor', 'clinic', 'hospital', 'dental', 'physio'], is_default: true, is_active: true, sort_order: 14 },
  { id: 'cat_architect', name: 'Architect & Interior', label: 'Architect & Decor', group: 'professional', icon_key: 'compass', image_key: 'all', keywords: ['architect', 'interior', 'civil', 'builder'], is_default: true, is_active: true, sort_order: 15 },
  { id: 'cat_it', name: 'IT & Digital Studio', label: 'IT & Web Service', group: 'professional', icon_key: 'laptop', image_key: 'tech', keywords: ['it', 'web', 'software', 'digital', 'computer'], is_default: true, is_active: true, sort_order: 16 },
  { id: 'cat_electrician', name: 'Electrician & AC Repair', label: 'AC & Electrician', group: 'professional', icon_key: 'zap', image_key: 'tech', keywords: ['electrician', 'ac repair', 'plumber', 'technician'], is_default: true, is_active: true, sort_order: 17 },
  { id: 'cat_tutor', name: 'Tutor & Coaching', label: 'Tutor & Classes', group: 'professional', icon_key: 'book', image_key: 'finance', keywords: ['tutor', 'coach', 'classes', 'tuition', 'education'], is_default: true, is_active: true, sort_order: 18 },
];

async function listCategories({ includeInactive = false } = {}) {
  const byId = new Map();
  for (const def of DEFAULT_CATEGORIES) {
    byId.set(def.id, { ...def });
  }

  try {
    const snap = await db.collection(COLLECTION).get();
    for (const d of snap.docs) {
      const data = d.data() || {};
      const id = String(data.id || d.id);
      const existing = byId.get(id) || {};
      byId.set(id, {
        ...existing,
        ...data,
        id,
        name: data.name || existing.name || 'Category',
        label: data.label || data.name || existing.label || 'Category',
        group: data.group === 'professional' ? 'professional' : 'shop',
        image_url: data.image_url || existing.image_url || null,
        image_key: data.image_key || existing.image_key || 'all',
        icon_key: data.icon_key || existing.icon_key || (data.group === 'professional' ? 'briefcase' : 'store'),
        keywords: Array.isArray(data.keywords)
          ? data.keywords
          : typeof data.keywords === 'string'
            ? data.keywords.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
            : existing.keywords || [String(data.name || '').toLowerCase()],
        is_active: data.is_active !== undefined ? Boolean(data.is_active) : true,
        is_default: Boolean(existing.is_default),
        sort_order: Number(data.sort_order ?? existing.sort_order ?? 100),
      });
    }
  } catch (err) {
    console.warn('[CategoryService] list fallback notice:', err.message);
  }

  let list = Array.from(byId.values()).sort((a, b) => (a.sort_order || 100) - (b.sort_order || 100));
  if (!includeInactive) {
    list = list.filter((c) => c.is_active !== false);
  }
  return list;
}

async function createCategory(payload) {
  const cleanName = String(payload.name || '').trim();
  if (!cleanName) throw new Error('Category name is required');
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const id = payload.id ? String(payload.id) : `cat_custom_${slug}_${Date.now().toString(36)}`;
  const nowIso = new Date().toISOString();

  const keywordsArr = Array.isArray(payload.keywords)
    ? payload.keywords
    : typeof payload.keywords === 'string' && payload.keywords.trim()
      ? payload.keywords.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
      : [cleanName.toLowerCase()];

  const record = {
    id,
    name: cleanName,
    label: String(payload.label || cleanName).trim(),
    group: payload.group === 'professional' ? 'professional' : 'shop',
    image_url: payload.image_url ? String(payload.image_url).trim() : null,
    image_key: payload.image_key || (payload.group === 'professional' ? 'finance' : 'all'),
    icon_key: payload.icon_key || (payload.group === 'professional' ? 'briefcase' : 'store'),
    keywords: keywordsArr,
    is_active: payload.is_active !== undefined ? Boolean(payload.is_active) : true,
    is_default: false,
    sort_order: Number(payload.sort_order || 50),
    created_at: nowIso,
    updated_at: nowIso,
  };

  await db.collection(COLLECTION).doc(id).set(record);
  return record;
}

async function updateCategory(id, updates) {
  const cleanId = String(id);
  const existingDefault = DEFAULT_CATEGORIES.find((c) => c.id === cleanId) || null;
  const doc = await db.collection(COLLECTION).doc(cleanId).get().catch(() => ({ exists: false }));
  const existing = doc.exists ? doc.data() : existingDefault;
  if (!existing) throw new Error('Category not found');

  const merged = {
    ...existing,
    ...updates,
    id: cleanId,
    updated_at: new Date().toISOString(),
  };
  if (typeof updates.keywords === 'string') {
    merged.keywords = updates.keywords.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  }
  await db.collection(COLLECTION).doc(cleanId).set(merged, { merge: true });
  return merged;
}

async function deleteCategory(id) {
  const cleanId = String(id);
  const isDefault = DEFAULT_CATEGORIES.some((c) => c.id === cleanId);
  if (isDefault) {
    // Soft-disable built-in defaults instead of hard-deleting them
    await db.collection(COLLECTION).doc(cleanId).set({ id: cleanId, is_active: false, updated_at: new Date().toISOString() }, { merge: true });
  } else {
    await db.collection(COLLECTION).doc(cleanId).delete();
  }
  return true;
}

module.exports = {
  DEFAULT_CATEGORIES,
  listCategories,
  createCategory,
  updateCategory,
  deleteCategory,
};

