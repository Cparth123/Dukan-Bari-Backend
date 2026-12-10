const { db } = require('../config/firebase');
const { executeDataConnect, toUUID } = require('../config/dataconnect');
const { v4: uuidv4 } = require('uuid');

const COLLECTION = 'payment_logs';

class PaymentLogModel {
  static sanitize(data) {
    const nowIso = new Date().toISOString();
    let rawPayloadStr = null;
    if (data.raw_payload !== undefined && data.raw_payload !== null) {
      rawPayloadStr = typeof data.raw_payload === 'string'
        ? data.raw_payload
        : JSON.stringify(data.raw_payload);
    } else if (data.rawPayload !== undefined && data.rawPayload !== null) {
      rawPayloadStr = typeof data.rawPayload === 'string'
        ? data.rawPayload
        : JSON.stringify(data.rawPayload);
    }

    return {
      id: data.id ? String(data.id) : uuidv4(),
      user_id: String(data.user_id || data.userId),
      store_id: data.store_id || data.storeId ? String(data.store_id || data.storeId) : null,
      plan: String(data.plan || 'monthly'),
      plan_name: String(data.plan_name || data.planName || 'Monthly Partner Plan'),
      amount: Number(data.amount) || 0,
      currency: String(data.currency || 'INR'),
      gateway: String(data.gateway || 'razorpay'),
      payment_method: data.payment_method || data.paymentMethod || 'razorpay',
      event_type: String(data.event_type || data.eventType || 'order_created'),
      status: String(data.status || 'created'),
      razorpay_order_id: data.razorpay_order_id || data.razorpayOrderId || null,
      razorpay_payment_id: data.razorpay_payment_id || data.razorpayPaymentId || null,
      razorpay_signature: data.razorpay_signature || data.razorpaySignature || null,
      receipt: data.receipt || null,
      error_code: data.error_code || data.errorCode || null,
      error_description: data.error_description || data.errorDescription || null,
      message: data.message || null,
      raw_payload: rawPayloadStr,
      created_at: data.created_at || data.createdAt || nowIso
    };
  }

  static mapCloudSqlLog(row) {
    return {
      id: row.id,
      user_id: row.userId,
      store_id: row.storeId || null,
      plan: row.plan,
      plan_name: row.planName,
      amount: Number(row.amount) || 0,
      currency: row.currency || 'INR',
      gateway: row.gateway || 'razorpay',
      payment_method: row.paymentMethod || 'razorpay',
      event_type: row.eventType,
      status: row.status,
      razorpay_order_id: row.razorpayOrderId || null,
      razorpay_payment_id: row.razorpayPaymentId || null,
      razorpay_signature: row.razorpaySignature || null,
      receipt: row.receipt || null,
      error_code: row.errorCode || null,
      error_description: row.errorDescription || null,
      message: row.message || null,
      raw_payload: row.rawPayload || null,
      created_at: row.createdAt
    };
  }

  static async create(logData) {
    const log = this.sanitize(logData);
    const formattedId = toUUID(log.id);
    const formattedUserId = toUUID(log.user_id);
    const formattedStoreId = log.store_id ? toUUID(log.store_id) : null;

    const record = { ...log, id: formattedId || log.id };
    await db.collection(COLLECTION).doc(String(record.id)).set(record);

    try {
      const mut = `
        mutation CreatePaymentLog(
          $id: UUID!
          $userId: UUID!
          $storeId: UUID
          $plan: String!
          $planName: String!
          $amount: Float!
          $currency: String!
          $gateway: String!
          $paymentMethod: String
          $eventType: String!
          $status: String!
          $razorpayOrderId: String
          $razorpayPaymentId: String
          $razorpaySignature: String
          $receipt: String
          $errorCode: String
          $errorDescription: String
          $message: String
          $rawPayload: String
        ) {
          paymentLog_insert(data: {
            id: $id
            userId: $userId
            storeId: $storeId
            plan: $plan
            planName: $planName
            amount: $amount
            currency: $currency
            gateway: $gateway
            paymentMethod: $paymentMethod
            eventType: $eventType
            status: $status
            razorpayOrderId: $razorpayOrderId
            razorpayPaymentId: $razorpayPaymentId
            razorpaySignature: $razorpaySignature
            receipt: $receipt
            errorCode: $errorCode
            errorDescription: $errorDescription
            message: $message
            rawPayload: $rawPayload
          })
        }
      `;
      await executeDataConnect(mut, {
        id: record.id,
        userId: formattedUserId,
        storeId: formattedStoreId,
        plan: record.plan,
        planName: record.plan_name,
        amount: record.amount,
        currency: record.currency,
        gateway: record.gateway,
        paymentMethod: record.payment_method,
        eventType: record.event_type,
        status: record.status,
        razorpayOrderId: record.razorpay_order_id,
        razorpayPaymentId: record.razorpay_payment_id,
        razorpaySignature: record.razorpay_signature,
        receipt: record.receipt,
        errorCode: record.error_code,
        errorDescription: record.error_description,
        message: record.message,
        rawPayload: record.raw_payload
      });
    } catch (err) {
      console.warn('[PaymentLog] Cloud SQL insert notice:', err.message);
    }

    return record;
  }

  static normKey(id) {
    return String(id || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  }

  static async listAll({ limit = 250 } = {}) {
    const byId = new Map();

    try {
      const q = `
        query ListAllPaymentLogs {
          paymentLogs(limit: ${Number(limit) || 250}, orderBy: [{ createdAt: DESC }]) {
            id
            userId
            storeId
            plan
            planName
            amount
            currency
            gateway
            paymentMethod
            eventType
            status
            razorpayOrderId
            razorpayPaymentId
            razorpaySignature
            receipt
            errorCode
            errorDescription
            message
            rawPayload
            createdAt
          }
        }
      `;
      const res = await executeDataConnect(q);
      for (const row of res.data?.paymentLogs || []) {
        byId.set(this.normKey(row.id), this.mapCloudSqlLog(row));
      }
    } catch (err) {
      console.warn('[PaymentLog] Cloud SQL listAll notice:', err.message);
    }

    try {
      const snap = await db.collection(COLLECTION).limit(limit).get();
      for (const doc of snap.docs) {
        const d = doc.data();
        const key = this.normKey(d.id || doc.id);
        if (!byId.has(key)) {
          byId.set(key, d);
        } else {
          byId.set(key, { ...d, ...byId.get(key) });
        }
      }
    } catch { }

    return Array.from(byId.values()).sort(
      (a, b) => (Date.parse(b.created_at || 0) || 0) - (Date.parse(a.created_at || 0) || 0)
    );
  }

  static async listByUserId(userId, { limit = 50 } = {}) {
    if (!userId) return [];
    const formattedUserId = toUUID(userId);
    const byId = new Map();

    try {
      const q = `
        query ListLogsByUser($userId: UUID!) {
          paymentLogs(where: { userId: { eq: $userId } }, limit: ${Number(limit) || 50}, orderBy: [{ createdAt: DESC }]) {
            id
            userId
            storeId
            plan
            planName
            amount
            currency
            gateway
            paymentMethod
            eventType
            status
            razorpayOrderId
            razorpayPaymentId
            razorpaySignature
            receipt
            errorCode
            errorDescription
            message
            rawPayload
            createdAt
          }
        }
      `;
      const res = await executeDataConnect(q, { userId: formattedUserId });
      for (const row of res.data?.paymentLogs || []) {
        byId.set(this.normKey(row.id), this.mapCloudSqlLog(row));
      }
    } catch { }

    try {
      const snap = await db.collection(COLLECTION).where('user_id', '==', String(userId)).get();
      for (const doc of snap.docs) {
        const d = doc.data();
        const key = this.normKey(d.id || doc.id);
        if (!byId.has(key)) {
          byId.set(key, d);
        } else {
          byId.set(key, { ...d, ...byId.get(key) });
        }
      }
    } catch { }

    return Array.from(byId.values())
      .sort((a, b) => (Date.parse(b.created_at || 0) || 0) - (Date.parse(a.created_at || 0) || 0))
      .slice(0, limit);
  }

  static async findLatestByOrderId(orderId) {
    if (!orderId) return null;
    try {
      const snap = await db.collection(COLLECTION).where('razorpay_order_id', '==', String(orderId)).get();
      if (!snap.empty) {
        const docs = snap.docs
          .map((d) => d.data())
          .sort((a, b) => (Date.parse(b.created_at || 0) || 0) - (Date.parse(a.created_at || 0) || 0));
        return docs[0];
      }
    } catch { }
    const all = await this.listAll({ limit: 150 });
    return all.find((l) => l.razorpay_order_id === String(orderId)) || null;
  }

  static async deleteByUserId(userId) {
    if (!userId) return false;
    const formattedUserId = toUUID(userId);
    try {
      const q = `
        query ListLogsToDelete($userId: UUID!) {
          paymentLogs(where: { userId: { eq: $userId } }) {
            id
          }
        }
      `;
      const res = await executeDataConnect(q, { userId: formattedUserId });
      for (const row of res.data?.paymentLogs || []) {
        await executeDataConnect(
          `mutation DeletePaymentLog($id: UUID!) { paymentLog_delete(id: $id) }`,
          { id: row.id }
        ).catch(() => {});
      }
    } catch { }

    try {
      const snap = await db.collection(COLLECTION).where('user_id', '==', String(userId)).get();
      for (const doc of snap.docs) {
        await db.collection(COLLECTION).doc(doc.id).delete().catch(() => {});
      }
    } catch { }
    return true;
  }
}

module.exports = PaymentLogModel;
