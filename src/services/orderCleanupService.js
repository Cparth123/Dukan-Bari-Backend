const { db } = require('../config/firebase');
const { executeDataConnect, toUUID } = require('../config/dataconnect');
const { COLLECTIONS, deleteDocById } = require('./erpDataService');

const ORDER_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours / 1 day
const DEFAULT_CRON_INTERVAL_MS = 15 * 60 * 1000; // Run every 15 minutes

let cronTimer = null;
let startupTimer = null;
let runningSweep = false;

function getOrderTimestampMs(order) {
  if (!order) return NaN;
  const raw = order.created_at || order.createdAt || order.updated_at || order.updatedAt;
  if (!raw) return NaN;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function isOrderExpired(order, nowMs = Date.now(), maxAgeMs = ORDER_TTL_MS) {
  const createdMs = getOrderTimestampMs(order);
  if (!Number.isFinite(createdMs)) return false;
  return nowMs - createdMs >= maxAgeMs;
}

/**
 * Purges any orders older than `maxAgeMs` (default 24 hours) from Cloud Firestore,
 * Cloud SQL (Firebase Data Connect), and local disk/memory cache.
 */
async function purgeExpiredOrders(maxAgeMs = ORDER_TTL_MS) {
  if (runningSweep) return { checked: 0, deleted: 0, skipped: true };
  runningSweep = true;
  const nowMs = Date.now();
  const expiredIds = new Set();

  try {
    // 1. Scan Firestore / persistent local order collection
    const snap = await db.collection(COLLECTIONS.ORDERS).get();
    for (const doc of snap.docs) {
      const data = { id: doc.id, ...doc.data() };
      if (isOrderExpired(data, nowMs, maxAgeMs)) {
        expiredIds.add(String(data.id || doc.id));
      }
    }

    // 2. Also inspect Cloud SQL table (in case Data Connect holds older rows not cached yet)
    try {
      const sqlRes = await executeDataConnect(
        `query ListAllOrdersForCleanup { customerOrders(limit: 500) { id createdAt updatedAt } }`
      );
      const rows = sqlRes?.data?.customerOrders;
      if (Array.isArray(rows)) {
        for (const r of rows) {
          if (isOrderExpired(r, nowMs, maxAgeMs)) {
            expiredIds.add(String(toUUID(r.id) || r.id));
          }
        }
      }
    } catch {
      // Data Connect query might be optional/offline; Firestore scan above remains authoritative
    }

    let deleted = 0;
    for (const orderId of expiredIds) {
      await deleteDocById(COLLECTIONS.ORDERS, orderId);
      deleted += 1;
    }

    if (deleted > 0) {
      console.log(`[Order Cleanup Cron] Auto-removed ${deleted} expired order(s) older than 24 hours.`);
    }

    return { checked: snap.size, deleted, skipped: false };
  } catch (err) {
    console.warn('[Order Cleanup Cron] Sweep error:', err?.message || err);
    return { checked: 0, deleted: 0, error: true };
  } finally {
    runningSweep = false;
  }
}

/**
 * Filters an order list returned to clients so orders older than 24h are excluded
 * immediately and scheduled for deletion in both Data Connect & Firestore.
 */
function filterActiveOrders(orders = [], maxAgeMs = ORDER_TTL_MS) {
  const nowMs = Date.now();
  const active = [];
  const expiredIds = [];
  for (const order of orders) {
    if (isOrderExpired(order, nowMs, maxAgeMs)) {
      if (order?.id) expiredIds.push(String(order.id));
    } else {
      active.push(order);
    }
  }
  if (expiredIds.length > 0) {
    Promise.all(expiredIds.map((id) => deleteDocById(COLLECTIONS.ORDERS, id).catch(() => {}))).catch(() => {});
  }
  return active;
}

function startOrderCleanupCron(intervalMs = DEFAULT_CRON_INTERVAL_MS) {
  if (cronTimer) clearInterval(cronTimer);
  if (startupTimer) clearTimeout(startupTimer);

  // Run initial sweep shortly after server startup, then every 15 minutes
  startupTimer = setTimeout(() => {
    purgeExpiredOrders().catch(() => {});
  }, 5000);
  if (typeof startupTimer.unref === 'function') startupTimer.unref();

  cronTimer = setInterval(() => {
    purgeExpiredOrders().catch(() => {});
  }, intervalMs);
  if (typeof cronTimer.unref === 'function') cronTimer.unref();

  console.log(`[Order Cleanup Cron] Scheduled 24-hour order retention cleanup (interval: ${Math.round(intervalMs / 60000)}m)`);
}

function stopOrderCleanupCron() {
  if (startupTimer) clearTimeout(startupTimer);
  if (cronTimer) clearInterval(cronTimer);
  startupTimer = null;
  cronTimer = null;
}

module.exports = {
  ORDER_TTL_MS,
  isOrderExpired,
  purgeExpiredOrders,
  filterActiveOrders,
  startOrderCleanupCron,
  stopOrderCleanupCron
};
