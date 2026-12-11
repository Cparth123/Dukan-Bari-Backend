const { db } = require('../config/firebase');
const { executeDataConnect, toUUID } = require('../config/dataconnect');
const { v4: uuidv4 } = require('uuid');

const COLLECTION = 'subscriptions';
const DAY_MS = 24 * 60 * 60 * 1000;

class SubscriptionModel {
  static sanitize(data) {
    const nowIso = new Date().toISOString();
    const createDate = data.create_date || data.created_at || data.createdAt || nowIso;
    const trialStart = data.trial_started_at || data.trialStartedAt || createDate;
    const trialEnd =
      data.trial_ends_at ||
      data.trialEndsAt ||
      new Date((Date.parse(trialStart) || Date.now()) + 7 * DAY_MS).toISOString();
    const expireDate = data.expire_date || data.expires_at || data.expiresAt || trialEnd;

    const status = data.status || 'trial'; // 'trial' | 'active' | 'pending' | 'expired'
    const isPending =
      data.is_pending !== undefined
        ? Boolean(data.is_pending)
        : data.pending !== undefined
        ? Boolean(data.pending)
        : data.isPending !== undefined
        ? Boolean(data.isPending)
        : status === 'pending';
    const isDone =
      data.is_done !== undefined
        ? Boolean(data.is_done)
        : data.done !== undefined
        ? Boolean(data.done)
        : data.isDone !== undefined
        ? Boolean(data.isDone)
        : status === 'active' || status === 'done';

    const paymentStatus =
      data.payment_status ||
      data.paymentStatus ||
      (isPending ? 'pending' : isDone ? 'done' : status === 'expired' ? 'expired' : 'trial');

    return {
      id: data.id || String(data.user_id || data.userId || uuidv4()),
      user_id: String(data.user_id || data.userId),
      store_id: data.store_id || data.storeId ? String(data.store_id || data.storeId) : null,
      plan: data.plan || 'trial_7d',
      plan_name: data.plan_name || data.planName || '7-Day Free Trial',
      amount: Number(data.amount) || 0,
      status,
      payment_status: paymentStatus, // 'pending' | 'done' | 'trial' | 'expired'
      pending: isPending,
      done: isDone,
      is_pending: isPending,
      is_done: isDone,
      payment_method: data.payment_method || data.paymentMethod || null,
      upi_vpa: data.upi_vpa || null,
      transaction_ref: data.transaction_ref || data.transactionRef || null,
      razorpay_order_id: data.razorpay_order_id || data.razorpayOrderId || null,
      razorpay_payment_id: data.razorpay_payment_id || data.razorpayPaymentId || null,
      razorpay_signature: data.razorpay_signature || data.razorpaySignature || null,
      deactivated_at: data.deactivated_at || null,
      deactivation_reason: data.deactivation_reason || null,
      create_date: createDate,
      created_at: createDate,
      trial_started_at: trialStart,
      trial_ends_at: trialEnd,
      activated_at: data.activated_at || data.activatedAt || null,
      expire_date: expireDate,
      expires_at: expireDate,
      updated_at: nowIso
    };
  }

  static mapCloudSqlSub(s, cached = {}) {
    return {
      ...cached,
      id: s.id,
      user_id: s.userId,
      store_id: s.storeId || cached.store_id || null,
      plan: s.plan,
      plan_name: s.planName,
      amount: Number(s.amount) || 0,
      payment_status: s.paymentStatus,
      status: s.status,
      pending: Boolean(s.isPending),
      done: Boolean(s.isDone),
      is_pending: Boolean(s.isPending),
      is_done: Boolean(s.isDone),
      payment_method: s.paymentMethod || cached.payment_method || null,
      transaction_ref: s.transactionRef || cached.transaction_ref || null,
      razorpay_order_id: s.razorpayOrderId || cached.razorpay_order_id || null,
      razorpay_payment_id: s.razorpayPaymentId || cached.razorpay_payment_id || null,
      razorpay_signature: s.razorpaySignature || cached.razorpay_signature || null,
      create_date: s.createdAt,
      created_at: s.createdAt,
      trial_started_at: s.trialStartedAt,
      trial_ends_at: s.trialEndsAt,
      activated_at: s.activatedAt,
      expire_date: s.expiresAt,
      expires_at: s.expiresAt,
      updated_at: s.updatedAt
    };
  }

  static async findByUserId(userId) {
    if (!userId) return null;
    const formattedUserId = toUUID(userId);

    // 1. Try Firebase Data Connect (Cloud SQL PostgreSQL)
    try {
      const q = `
        query FindSubscriptionByUser($userId: UUID!) {
          partnerSubscriptions(where: { userId: { eq: $userId } }, limit: 1) {
            id
            userId
            storeId
            plan
            planName
            amount
            paymentStatus
            status
            isPending
            isDone
            paymentMethod
            transactionRef
            razorpayOrderId
            razorpayPaymentId
            razorpaySignature
            trialStartedAt
            trialEndsAt
            activatedAt
            expiresAt
            createdAt
            updatedAt
          }
        }
      `;
      const res = await executeDataConnect(q, { userId: formattedUserId });
      if (Array.isArray(res.data?.partnerSubscriptions) && res.data.partnerSubscriptions.length > 0) {
        const s = res.data.partnerSubscriptions[0];
        const cachedDoc = await db.collection(COLLECTION).doc(String(userId)).get();
        const cached = cachedDoc.exists ? cachedDoc.data() : {};
        return this.mapCloudSqlSub(s, cached);
      }
    } catch (err) {
      // Expected until Subscription table is deployed to Cloud SQL
    }

    // 2. Fallback / Local + Firestore `subscriptions` collection
    const doc = await db.collection(COLLECTION).doc(String(userId)).get();
    if (doc.exists) return doc.data();

    const snap = await db.collection(COLLECTION).where('user_id', '==', String(userId)).limit(1).get();
    return !snap.empty ? snap.docs[0].data() : null;
  }

  static async upsertByUser(subData) {
    const sub = this.sanitize(subData);
    const formattedUserId = toUUID(sub.user_id);
    const formattedStoreId = sub.store_id ? toUUID(sub.store_id) : null;
    const formattedSubId = toUUID(sub.id || sub.user_id);

    // 1. Save to Firestore & Disk-backed Firebase DB (`subscriptions` collection)
    await db.collection(COLLECTION).doc(String(sub.user_id)).set(sub, { merge: true });

    // 2. Sync to Firebase Data Connect (Cloud SQL `subscriptions` table)
    try {
      const checkQ = `
        query CheckSub($userId: UUID!) {
          partnerSubscriptions(where: { userId: { eq: $userId } }, limit: 1) {
            id
          }
        }
      `;
      const checkRes = await executeDataConnect(checkQ, { userId: formattedUserId });
      const existingId = checkRes.data?.partnerSubscriptions?.[0]?.id;

      if (existingId) {
        const updMut = `
          mutation UpdateSubscription($id: UUID!, $data: PartnerSubscription_Data!) {
            partnerSubscription_update(id: $id, data: $data)
          }
        `;
        await executeDataConnect(updMut, {
          id: existingId,
          data: {
            plan: sub.plan,
            planName: sub.plan_name,
            amount: sub.amount,
            paymentStatus: sub.payment_status,
            status: sub.status,
            isPending: sub.is_pending,
            isDone: sub.is_done,
            paymentMethod: sub.payment_method,
            transactionRef: sub.transaction_ref,
            razorpayOrderId: sub.razorpay_order_id,
            razorpayPaymentId: sub.razorpay_payment_id,
            razorpaySignature: sub.razorpay_signature,
            activatedAt: sub.activated_at,
            expiresAt: sub.expires_at,
            updatedAt: sub.updated_at
          }
        });
      } else {
        const insMut = `
          mutation CreateSubscription(
            $id: UUID!
            $userId: UUID!
            $storeId: UUID
            $plan: String!
            $planName: String!
            $amount: Float!
            $paymentStatus: String!
            $status: String!
            $isPending: Boolean!
            $isDone: Boolean!
            $paymentMethod: String
            $transactionRef: String
            $razorpayOrderId: String
            $razorpayPaymentId: String
            $razorpaySignature: String
            $trialStartedAt: Timestamp!
            $trialEndsAt: Timestamp!
            $activatedAt: Timestamp
            $expiresAt: Timestamp!
          ) {
            partnerSubscription_insert(data: {
              id: $id
              userId: $userId
              storeId: $storeId
              plan: $plan
              planName: $planName
              amount: $amount
              paymentStatus: $paymentStatus
              status: $status
              isPending: $isPending
              isDone: $isDone
              paymentMethod: $paymentMethod
              transactionRef: $transactionRef
              razorpayOrderId: $razorpayOrderId
              razorpayPaymentId: $razorpayPaymentId
              razorpaySignature: $razorpaySignature
              trialStartedAt: $trialStartedAt
              trialEndsAt: $trialEndsAt
              activatedAt: $activatedAt
              expiresAt: $expiresAt
            })
          }
        `;
        await executeDataConnect(insMut, {
          id: formattedSubId,
          userId: formattedUserId,
          storeId: formattedStoreId,
          plan: sub.plan,
          planName: sub.plan_name,
          amount: sub.amount,
          paymentStatus: sub.payment_status,
          status: sub.status,
          isPending: sub.is_pending,
          isDone: sub.is_done,
          paymentMethod: sub.payment_method,
          transactionRef: sub.transaction_ref,
          razorpayOrderId: sub.razorpay_order_id,
          razorpayPaymentId: sub.razorpay_payment_id,
          razorpaySignature: sub.razorpay_signature,
          trialStartedAt: sub.trial_started_at,
          trialEndsAt: sub.trial_ends_at,
          activatedAt: sub.activated_at,
          expiresAt: sub.expires_at
        });
      }
    } catch (err) {
      // Soft fallback if Cloud SQL schema migration hasn't been deployed yet
    }

    return sub;
  }

  static async listAll({ limit = 200 } = {}) {
    const byUser = new Map();

    // 1. Firebase Data Connect (Cloud SQL PostgreSQL)
    try {
      const q = `
        query ListAllSubscriptions {
          partnerSubscriptions(limit: ${limit}) {
            id
            userId
            storeId
            plan
            planName
            amount
            paymentStatus
            status
            isPending
            isDone
            paymentMethod
            transactionRef
            razorpayOrderId
            razorpayPaymentId
            razorpaySignature
            trialStartedAt
            trialEndsAt
            activatedAt
            expiresAt
            createdAt
            updatedAt
          }
        }
      `;
      const res = await executeDataConnect(q);
      if (Array.isArray(res.data?.partnerSubscriptions)) {
        for (const s of res.data.partnerSubscriptions) {
          const cachedDoc = await db.collection(COLLECTION).doc(String(s.userId)).get();
          const cached = cachedDoc.exists ? cachedDoc.data() : {};
          byUser.set(String(s.userId), this.mapCloudSqlSub(s, cached));
        }
      }
    } catch (err) {
      console.warn('[Subscription] DataConnect listAll notice:', err.message);
    }

    // 2. Merge Firestore / Persistent Disk docs
    try {
      const snap = await db.collection(COLLECTION).limit(limit).get();
      for (const doc of snap.docs) {
        const d = doc.data();
        const uid = String(d.user_id || doc.id);
        if (!byUser.has(uid)) {
          byUser.set(uid, d);
        } else {
          byUser.set(uid, { ...d, ...byUser.get(uid) });
        }
      }
    } catch {}

    return Array.from(byUser.values());
  }

  static async deleteByUserId(userId) {
    if (!userId) return false;
    const formattedUserId = toUUID(userId);
    try {
      const q = `
        query ListSubsForDelete($userId: UUID!) {
          partnerSubscriptions(where: { userId: { eq: $userId } }) {
            id
          }
        }
      `;
      const res = await executeDataConnect(q, { userId: formattedUserId });
      for (const s of res.data?.partnerSubscriptions || []) {
        await executeDataConnect(
          `mutation DeleteSub($id: UUID!) { partnerSubscription_delete(id: $id) }`,
          { id: s.id }
        ).catch(() => {});
      }
    } catch {}

    await db.collection(COLLECTION).doc(String(userId)).delete().catch(() => {});
    try {
      const snap = await db.collection(COLLECTION).where('user_id', '==', String(userId)).get();
      for (const doc of snap.docs) {
        await db.collection(COLLECTION).doc(doc.id).delete().catch(() => {});
      }
    } catch {}
    return true;
  }
}

module.exports = SubscriptionModel;
