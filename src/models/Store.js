const { db } = require('../config/firebase');
const { executeDataConnect, toUUID } = require('../config/dataconnect');
const { v4: uuidv4 } = require('uuid');

const COLLECTION = 'stores';

class StoreModel {
  static sanitize(data) {
    const storeName = data.name || data.store_name || 'Local Dukan';
    const storeAddress = data.address || data.address_line || '';
    const storePhone = data.phone || data.phone_contact || '';

    return {
      id: data.id || uuidv4(),
      owner_id: data.owner_id || data.ownerId ? String(data.owner_id || data.ownerId) : null,
      name: storeName,
      store_name: storeName,
      description: data.description || '',
      category: data.category || 'General Store',
      business_offering_type: data.business_offering_type || data.businessOfferingType || data.offering_type || 'product_selling',
      address: storeAddress,
      address_line: storeAddress,
      state: data.state || 'Gujarat',
      city: data.city || 'Surat',
      pincode: data.pincode || '395004',
      latitude: typeof data.latitude === 'number' ? data.latitude : (parseFloat(data.latitude) || 21.1702),
      longitude: typeof data.longitude === 'number' ? data.longitude : (parseFloat(data.longitude) || 72.8311),
      phone: storePhone,
      phone_contact: storePhone,
      whatsapp_number: data.whatsapp_number || data.whatsappNumber || data.whatsapp || storePhone,
      standard_open_time: data.standard_open_time || data.standardOpenTime || data.open_time || data.openTime || '08:30 AM',
      standard_close_time: data.standard_close_time || data.standardCloseTime || data.close_time || data.closeTime || '10:00 PM',
      special_schedule_date: data.special_schedule_date || data.specialScheduleDate || '',
      special_schedule_note: data.special_schedule_note || data.specialScheduleNote || '',
      is_live_open: data.is_live_open !== undefined ? Boolean(data.is_live_open) : (data.isLiveOpen !== undefined ? Boolean(data.isLiveOpen) : true),
      online_orders_enabled: data.online_orders_enabled !== undefined ? Boolean(data.online_orders_enabled) : (data.onlineOrdersEnabled !== undefined ? Boolean(data.onlineOrdersEnabled) : true),
      rating: typeof data.rating === 'number' ? data.rating : (parseFloat(data.rating) || 4.5),
      review_count: parseInt(data.review_count || data.reviewCount, 10) || 0,
      banner_url: data.banner_url || data.bannerUrl || null,
      logo_url: data.logo_url || data.logoUrl || null,
      gstin: data.gstin ? String(data.gstin).trim().toUpperCase() : '',
      legal_name: data.legal_name || data.legalName || storeName,
      state_code: data.state_code || data.stateCode || '24',
      pan: data.pan || '',
      invoice_prefix: data.invoice_prefix || data.invoicePrefix || 'INV',
      verification_status: data.verification_status || (data.is_verified === false ? 'pending' : 'verified'),
      is_verified: data.verification_status ? data.verification_status === 'verified' : (data.is_verified !== undefined ? Boolean(data.is_verified) : true),
      created_at: data.created_at || data.createdAt || new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
  }

  static mapCloudSqlStore(s, cached = {}) {
    const verStatus =
      cached.verification_status ||
      (cached.is_verified === false ? 'pending' : 'verified');
    return {
      ...cached,
      id: s.id,
      owner_id: s.ownerId,
      name: s.name,
      store_name: s.name,
      category: s.category,
      business_offering_type: s.businessOfferingType || cached.business_offering_type || 'product_selling',
      address: s.address,
      address_line: s.address,
      state: s.state || cached.state || 'Gujarat',
      city: s.city || cached.city || 'Surat',
      pincode: s.pincode || cached.pincode || '395004',
      phone: s.phone,
      phone_contact: s.phone,
      whatsapp_number: s.whatsappNumber || cached.whatsapp_number || s.phone,
      standard_open_time: s.standardOpenTime || cached.standard_open_time || '08:30 AM',
      standard_close_time: s.standardCloseTime || cached.standard_close_time || '10:00 PM',
      special_schedule_date: s.specialScheduleDate || cached.special_schedule_date || '',
      special_schedule_note: s.specialScheduleNote || cached.special_schedule_note || '',
      latitude: s.latitude,
      longitude: s.longitude,
      is_live_open: s.isLiveOpen,
      online_orders_enabled: s.onlineOrdersEnabled !== undefined && s.onlineOrdersEnabled !== null
        ? Boolean(s.onlineOrdersEnabled)
        : (cached.online_orders_enabled !== undefined ? Boolean(cached.online_orders_enabled) : true),
      rating: s.rating !== undefined && s.rating !== null ? s.rating : (cached.rating || 4.8),
      review_count: s.reviewCount !== undefined && s.reviewCount !== null ? s.reviewCount : (cached.review_count || 0),
      banner_url: s.bannerUrl !== undefined && s.bannerUrl !== null ? s.bannerUrl : (cached.banner_url || null),
      logo_url: s.logoUrl !== undefined && s.logoUrl !== null ? s.logoUrl : (cached.logo_url || null),
      description: s.description !== undefined && s.description !== null ? s.description : (cached.description || ''),
      gstin: s.gstin !== undefined && s.gstin !== null ? s.gstin : (cached.gstin || ''),
      legal_name: s.legalName !== undefined && s.legalName !== null ? s.legalName : (cached.legal_name || s.name),
      state_code: s.stateCode !== undefined && s.stateCode !== null ? s.stateCode : (cached.state_code || '24'),
      pan: s.pan !== undefined && s.pan !== null ? s.pan : (cached.pan || ''),
      invoice_prefix: s.invoicePrefix !== undefined && s.invoicePrefix !== null ? s.invoicePrefix : (cached.invoice_prefix || 'INV'),
      verification_status: verStatus,
      is_verified: verStatus === 'verified',
      created_at: s.createdAt || cached.created_at
    };
  }

  static async findById(id) {
    if (!id) return null;
    const formattedId = toUUID(id);

    // 1. Try Firebase Data Connect
    try {
      const q = `
        query FindStoreById($id: UUID!) {
          stores(where: { id: { eq: $id } }, limit: 1) {
            id
            ownerId
            name
            category
            businessOfferingType
            address
            state
            city
            pincode
            phone
            whatsappNumber
            standardOpenTime
            standardCloseTime
            specialScheduleDate
            specialScheduleNote
            latitude
            longitude
            isLiveOpen
            onlineOrdersEnabled
            rating
            reviewCount
            bannerUrl
            logoUrl
            description
            gstin
            legalName
            stateCode
            pan
            invoicePrefix
            createdAt
          }
        }
      `;
      const res = await executeDataConnect(q, { id: formattedId });
      if (Array.isArray(res.data?.stores)) {
        if (res.data.stores.length === 0) return null;
        const s = res.data.stores[0];
        const cachedDoc = await db.collection(COLLECTION).doc(String(s.id)).get();
        const cached = cachedDoc.exists ? cachedDoc.data() : {};

        const storeObj = this.mapCloudSqlStore(s, cached);
        await db.collection(COLLECTION).doc(String(s.id)).set(storeObj, { merge: true });
        return storeObj;
      }
    } catch (err) {
      console.warn('[Firebase DataConnect] findById store notice:', err.message);
    }

    // 2. Fallback
    const doc = await db.collection(COLLECTION).doc(String(id)).get();
    return doc.exists ? doc.data() : null;
  }

  static async findByOwnerId(ownerId) {
    if (!ownerId) return null;
    const formattedOwnerId = toUUID(ownerId);

    // 1. Try Firebase Data Connect
    try {
      const q = `
        query FindStoreByOwnerId($ownerId: UUID!) {
          stores(where: { ownerId: { eq: $ownerId } }, limit: 1) {
            id
            ownerId
            name
            category
            businessOfferingType
            address
            state
            city
            pincode
            phone
            whatsappNumber
            standardOpenTime
            standardCloseTime
            specialScheduleDate
            specialScheduleNote
            latitude
            longitude
            isLiveOpen
            onlineOrdersEnabled
            rating
            reviewCount
            bannerUrl
            logoUrl
            description
            gstin
            legalName
            stateCode
            pan
            invoicePrefix
            createdAt
          }
        }
      `;
      const res = await executeDataConnect(q, { ownerId: formattedOwnerId });
      if (Array.isArray(res.data?.stores)) {
        if (res.data.stores.length === 0) return null;
        const s = res.data.stores[0];
        const cachedDoc = await db.collection(COLLECTION).doc(String(s.id)).get();
        const cached = cachedDoc.exists ? cachedDoc.data() : {};

        const storeObj = this.mapCloudSqlStore(s, cached);
        await db.collection(COLLECTION).doc(String(s.id)).set(storeObj, { merge: true });
        return storeObj;
      }
    } catch (err) {
      console.warn('[Firebase DataConnect] findByOwnerId notice:', err.message);
    }

    // 2. Fallback
    const snap = await db.collection(COLLECTION)
      .where('owner_id', '==', String(ownerId))
      .limit(1)
      .get();
    return !snap.empty ? snap.docs[0].data() : null;
  }

  static async create(storeData) {
    const store = this.sanitize(storeData);
    const formattedOwnerId = toUUID(store.owner_id);

    // 1. Commit to Firebase Data Connect (Cloud SQL PostgreSQL)
    try {
      const mutation = `
        mutation CreateStore(
          $ownerId: UUID!
          $name: String!
          $category: String!
          $address: String
          $city: String
          $pincode: String
          $phone: String
          $latitude: Float
          $longitude: Float
          $isLiveOpen: Boolean!
        ) {
          store_insert(data: {
            ownerId: $ownerId
            name: $name
            category: $category
            address: $address
            city: $city
            pincode: $pincode
            phone: $phone
            latitude: $latitude
            longitude: $longitude
            isLiveOpen: $isLiveOpen
          })
        }
      `;
      const res = await executeDataConnect(mutation, {
        ownerId: formattedOwnerId,
        name: store.name,
        category: store.category,
        address: store.address,
        city: store.city,
        pincode: store.pincode,
        phone: store.phone,
        latitude: store.latitude,
        longitude: store.longitude,
        isLiveOpen: store.is_live_open
      });

      if (res.data?.store_insert?.id) {
        store.id = res.data.store_insert.id;
        console.log('[Firebase DataConnect] Successfully inserted Store in Cloud SQL:', store.id, store.name);
      }
    } catch (err) {
      console.warn('[Firebase DataConnect] create store error:', err.message);
    }

    // 2. Save locally / Firestore cache
    await db.collection(COLLECTION).doc(String(store.id)).set(store);
    return store;
  }

  static async update(id, updates) {
    const formattedId = toUUID(id);
    const existing = await this.findById(id).catch(() => null);
    const targetDocId = existing?.id ? String(existing.id) : String(id);
    const cleanUpdates = {
      ...updates,
      updated_at: new Date().toISOString()
    };
    if (updates.store_name !== undefined && updates.name === undefined) cleanUpdates.name = updates.store_name;
    if (updates.name !== undefined && updates.store_name === undefined) cleanUpdates.store_name = updates.name;
    if (updates.address_line !== undefined && updates.address === undefined) cleanUpdates.address = updates.address_line;
    if (updates.address !== undefined && updates.address_line === undefined) cleanUpdates.address_line = updates.address;
    if (updates.phone_contact !== undefined && updates.phone === undefined) cleanUpdates.phone = updates.phone_contact;
    if (updates.phone !== undefined && updates.phone_contact === undefined) cleanUpdates.phone_contact = updates.phone;
    if (updates.verification_status !== undefined) {
      cleanUpdates.is_verified = updates.verification_status === 'verified';
    }
    delete cleanUpdates.id;
    delete cleanUpdates.products;
    delete cleanUpdates.reviews;

    // 1. Update in Firebase Data Connect
    try {
      const dataPayload = {};
      if (updates.name || updates.store_name) dataPayload.name = updates.name || updates.store_name;
      if (updates.category) dataPayload.category = updates.category;
      if (updates.business_offering_type || updates.businessOfferingType) {
        dataPayload.businessOfferingType = updates.business_offering_type || updates.businessOfferingType;
      }
      if (updates.address !== undefined || updates.address_line !== undefined) {
        dataPayload.address = updates.address !== undefined ? updates.address : updates.address_line;
      }
      if (updates.state !== undefined) dataPayload.state = updates.state;
      if (updates.city !== undefined) dataPayload.city = updates.city;
      if (updates.pincode !== undefined) dataPayload.pincode = updates.pincode;
      if (updates.phone !== undefined || updates.phone_contact !== undefined) {
        dataPayload.phone = updates.phone !== undefined ? updates.phone : updates.phone_contact;
      }
      if (updates.whatsapp_number !== undefined || updates.whatsappNumber !== undefined) {
        dataPayload.whatsappNumber = updates.whatsapp_number !== undefined ? updates.whatsapp_number : updates.whatsappNumber;
      }
      if (updates.standard_open_time !== undefined || updates.standardOpenTime !== undefined) {
        dataPayload.standardOpenTime = updates.standard_open_time !== undefined ? updates.standard_open_time : updates.standardOpenTime;
      }
      if (updates.standard_close_time !== undefined || updates.standardCloseTime !== undefined) {
        dataPayload.standardCloseTime = updates.standard_close_time !== undefined ? updates.standard_close_time : updates.standardCloseTime;
      }
      if (updates.special_schedule_date !== undefined || updates.specialScheduleDate !== undefined) {
        dataPayload.specialScheduleDate = updates.special_schedule_date !== undefined ? updates.special_schedule_date : updates.specialScheduleDate;
      }
      if (updates.special_schedule_note !== undefined || updates.specialScheduleNote !== undefined) {
        dataPayload.specialScheduleNote = updates.special_schedule_note !== undefined ? updates.special_schedule_note : updates.specialScheduleNote;
      }
      if (updates.description !== undefined) dataPayload.description = updates.description;
      if (updates.latitude !== undefined) dataPayload.latitude = parseFloat(updates.latitude);
      if (updates.longitude !== undefined) dataPayload.longitude = parseFloat(updates.longitude);
      if (updates.is_live_open !== undefined) dataPayload.isLiveOpen = Boolean(updates.is_live_open);
      if (updates.online_orders_enabled !== undefined) dataPayload.onlineOrdersEnabled = Boolean(updates.online_orders_enabled);
      if (updates.rating !== undefined) dataPayload.rating = parseFloat(updates.rating);
      if (updates.review_count !== undefined) dataPayload.reviewCount = parseInt(updates.review_count, 10);
      if (updates.banner_url !== undefined || updates.bannerUrl !== undefined) {
        dataPayload.bannerUrl = updates.banner_url !== undefined ? updates.banner_url : updates.bannerUrl;
      }
      if (updates.logo_url !== undefined || updates.logoUrl !== undefined) {
        dataPayload.logoUrl = updates.logo_url !== undefined ? updates.logo_url : updates.logoUrl;
      }
      if (updates.gstin !== undefined) dataPayload.gstin = String(updates.gstin || '').trim().toUpperCase();
      if (updates.legal_name !== undefined || updates.legalName !== undefined) {
        dataPayload.legalName = updates.legal_name !== undefined ? updates.legal_name : updates.legalName;
      }
      if (updates.state_code !== undefined || updates.stateCode !== undefined) {
        dataPayload.stateCode = updates.state_code !== undefined ? updates.state_code : updates.stateCode;
      }
      if (updates.pan !== undefined) dataPayload.pan = String(updates.pan || '').trim().toUpperCase();
      if (updates.invoice_prefix !== undefined || updates.invoicePrefix !== undefined) {
        dataPayload.invoicePrefix = String(updates.invoice_prefix !== undefined ? updates.invoice_prefix : updates.invoicePrefix || 'INV').trim().toUpperCase();
      }

      if (Object.keys(dataPayload).length > 0) {
        const mutation = `
          mutation UpdateStore($id: UUID!, $data: Store_Data!) {
            store_update(id: $id, data: $data)
          }
        `;
        await executeDataConnect(mutation, { id: formattedId, data: dataPayload });
        console.log('[Firebase DataConnect] Successfully updated Store in Cloud SQL:', id);
      }
    } catch (err) {
      console.warn('[Firebase DataConnect] update store error:', err.message);
    }

    // 2. Update locally (also remove any non-hyphenated duplicate key if targetDocId differs)
    await db.collection(COLLECTION).doc(targetDocId).set(cleanUpdates, { merge: true });
    if (targetDocId !== String(id)) {
      await db.collection(COLLECTION).doc(String(id)).set(cleanUpdates, { merge: true }).catch(() => {});
    }
    return this.findById(targetDocId);
  }

  static async toggleLiveStatus(id, isOpen) {
    return this.update(id, { is_live_open: Boolean(isOpen) });
  }

  static async list({ category, is_live_open, city, limit = 100, includeProducts = true } = {}) {
    // 1. Try Firebase Data Connect
    try {
      const q = `
        query ListStores {
          stores(limit: ${limit}) {
            id
            ownerId
            name
            category
            businessOfferingType
            address
            state
            city
            pincode
            phone
            whatsappNumber
            standardOpenTime
            standardCloseTime
            specialScheduleDate
            specialScheduleNote
            latitude
            longitude
            isLiveOpen
            onlineOrdersEnabled
            rating
            reviewCount
            bannerUrl
            logoUrl
            description
            gstin
            legalName
            stateCode
            pan
            invoicePrefix
            createdAt
          }
        }
      `;
      const res = await executeDataConnect(q);
      if (Array.isArray(res.data?.stores)) {
        const cachedSnap = await db.collection(COLLECTION).get().catch(() => ({ docs: [] }));
        const cachedMap = new Map();
        for (const doc of cachedSnap.docs || []) {
          const d = doc.data();
          const normId = String(d.id || doc.id).replace(/-/g, '').toLowerCase();
          cachedMap.set(normId, d);
        }

        let stores = res.data.stores.map(s => {
          const normId = String(s.id).replace(/-/g, '').toLowerCase();
          return {
            ...this.mapCloudSqlStore(s, cachedMap.get(normId) || {}),
            products: []
          };
        });

        if (category && category !== 'All') {
          stores = stores.filter(s => s.category.toLowerCase().includes(category.toLowerCase()));
        }
        if (is_live_open !== undefined) {
          stores = stores.filter(s => s.is_live_open === Boolean(is_live_open));
        }
        if (city) {
          stores = stores.filter(s => (s.city || '').toLowerCase() === city.toLowerCase());
        }

        if (includeProducts) {
          const ProductModel = require('./Product');
          for (const s of stores) {
            s.products = await ProductModel.listByStore(s.id);
          }
        }
        return stores;
      }
    } catch (err) {
      console.warn('[Firebase DataConnect] list stores notice:', err.message);
    }

    // 2. Fallback to local / Firestore
    let query = db.collection(COLLECTION);
    if (category && category !== 'All') query = query.where('category', '==', category);
    if (is_live_open !== undefined) query = query.where('is_live_open', '==', Boolean(is_live_open));
    if (city) query = query.where('city', '==', city);

    const snap = await query.limit(limit).get();
    const stores = snap.docs.map(d => d.data());

    if (includeProducts) {
      const ProductModel = require('./Product');
      for (const s of stores) {
        s.products = await ProductModel.listByStore(s.id);
      }
    }
    return stores;
  }

  static async findNearby({ lat, lng, radiusKm = 5, category } = {}) {
    const all = await this.list({ category });
    if (!lat || !lng) return all;

    const toRad = x => (x * Math.PI) / 180;
    const R = 6371; // Earth radius in km

    return all
      .map(store => {
        const dLat = toRad(store.latitude - lat);
        const dLon = toRad(store.longitude - lng);
        const a =
          Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos(toRad(lat)) * Math.cos(toRad(store.latitude)) *
          Math.sin(dLon / 2) * Math.sin(dLon / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        const distanceKm = Math.round(R * c * 10) / 10;
        return { ...store, distance_km: distanceKm };
      })
      .filter(s => s.distance_km <= radiusKm)
      .sort((a, b) => a.distance_km - b.distance_km);
  }

  static async delete(id) {
    if (!id) return false;
    const formattedId = toUUID(id);
    const normTarget = String(id).replace(/-/g, '').toLowerCase();
    try {
      const mutation = `
        mutation DeleteStore($id: UUID!) {
          store_delete(id: $id)
        }
      `;
      await executeDataConnect(mutation, { id: formattedId });
      console.log('[Firebase DataConnect] Successfully deleted Store from Cloud SQL:', id);
    } catch (err) {
      console.warn('[Firebase DataConnect] delete store error:', err.message);
    }
    await db.collection(COLLECTION).doc(String(id)).delete().catch(() => {});
    if (formattedId && formattedId !== String(id)) {
      await db.collection(COLLECTION).doc(String(formattedId)).delete().catch(() => {});
    }
    // Remove any hyphenless/hyphenated alias docs and orphan child products in Firestore/local DB
    try {
      const allDocs = await db.collection(COLLECTION).get();
      for (const d of allDocs.docs) {
        if (String(d.id).replace(/-/g, '').toLowerCase() === normTarget) {
          await db.collection(COLLECTION).doc(d.id).delete().catch(() => {});
        }
      }
      const prodSnap = await db.collection('products').where('store_id', '==', String(id)).get();
      for (const pd of prodSnap.docs) {
        await db.collection('products').doc(pd.id).delete().catch(() => {});
      }
    } catch {}
    return true;
  }
}

module.exports = StoreModel;
