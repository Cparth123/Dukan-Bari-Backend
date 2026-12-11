const { db } = require('../config/firebase');

const COLLECTION = 'push_tokens';

async function registerPushToken({ userId, pushToken, platform = 'android', appType = 'customer' }) {
  if (!userId || !pushToken) return null;
  const cleanUid = String(userId);
  const cleanToken = String(pushToken).trim();
  if (!cleanToken) return null;

  const doc = {
    user_id: cleanUid,
    push_token: cleanToken,
    platform: String(platform || 'android'),
    app_type: String(appType || 'customer'),
    updated_at: new Date().toISOString(),
  };

  await db.collection(COLLECTION).doc(cleanUid).set(doc, { merge: true });
  return doc;
}

async function getPushTokenForUser(userId) {
  if (!userId) return null;
  try {
    const snap = await db.collection(COLLECTION).doc(String(userId)).get();
    return snap.exists ? snap.data()?.push_token || null : null;
  } catch {
    return null;
  }
}

async function sendPushToUser({ userId, title, body, data = {} }) {
  try {
    const token = await getPushTokenForUser(userId);
    if (!token || !String(token).startsWith('ExponentPushToken[')) {
      return { sent: false, reason: 'no_expo_token' };
    }

    const res = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Accept-encoding': 'gzip, deflate',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        to: token,
        sound: 'default',
        priority: 'high',
        channelId: 'chat_alerts',
        title: String(title || 'LocalSetu'),
        body: String(body || ''),
        data,
      }),
    });

    const json = await res.json().catch(() => ({}));
    return { sent: res.ok, response: json };
  } catch (err) {
    return { sent: false, error: err.message };
  }
}

module.exports = {
  registerPushToken,
  getPushTokenForUser,
  sendPushToUser,
};
