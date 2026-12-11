const { db } = require('../config/firebase');
const { executeDataConnect, toUUID } = require('../config/dataconnect');
const { v4: uuidv4 } = require('uuid');

const COLLECTION = 'messages';

class MessageModel {
  static sanitize(data) {
    const msgText = data.text || data.message || data.content || '';
    return {
      id: data.id || uuidv4(),
      conversation_id: String(data.conversation_id),
      sender_id: String(data.sender_id),
      sender_role: data.sender_role || 'customer', // 'customer' | 'dukandar'
      text: msgText,
      content: msgText,
      media_url: data.media_url || null, // Cloudinary image or video
      media_type: data.media_type || 'none', // 'none' | 'image' | 'video' | 'audio'
      is_read: Boolean(data.is_read),
      created_at: data.created_at || new Date().toISOString()
    };
  }

  static async findById(id) {
    if (!id) return null;
    const doc = await db.collection(COLLECTION).doc(String(id)).get();
    return doc.exists ? doc.data() : null;
  }

  static async listByConversation(conversationId, { limit = 100 } = {}) {
    if (!conversationId) return [];

    // 1. Try Firebase Data Connect
    try {
      const q = `
        query ListMessagesByConv($convId: UUID!) {
          messages(where: { conversationId: { eq: $convId } }, limit: ${limit}, orderBy: [{ createdAt: ASC }]) {
            id
            conversationId
            senderId
            senderRole
            text
            mediaUrl
            mediaType
            isRead
            createdAt
          }
        }
      `;
      const res = await executeDataConnect(q, { convId: toUUID(conversationId) });
      if (Array.isArray(res.data?.messages)) {
        return res.data.messages.map(m => ({
          id: m.id,
          conversation_id: m.conversationId,
          sender_id: m.senderId,
          sender_role: m.senderRole,
          text: m.text,
          content: m.text,
          media_url: m.mediaUrl,
          media_type: m.mediaType,
          is_read: m.isRead,
          created_at: m.createdAt
        }));
      }
    } catch (err) {
      console.warn('[Message] Data Connect list fallback:', err.message);
    }

    // 2. Fallback to Firestore / in-memory cache
    const snap = await db.collection(COLLECTION)
      .where('conversation_id', '==', String(conversationId))
      .orderBy('created_at', 'asc')
      .limit(limit)
      .get();
    return snap.docs.map(d => d.data());
  }

  static async create(msgData) {
    const msg = this.sanitize(msgData);

    // Save locally & in Firestore / cache
    await db.collection(COLLECTION).doc(String(msg.id)).set(msg);

    // Persist to Firebase Data Connect Cloud SQL
    try {
      const convUUID = toUUID(msg.conversation_id);
      const senderUUID = toUUID(msg.sender_id);
      const msgUUID = toUUID(msg.id);

      // Step 1: Ensure conversation exists in Cloud SQL (to satisfy foreign key constraint)
      const checkConvQ = `
        query CheckConv($id: UUID!) {
          conversation(id: $id) {
            id
          }
        }
      `;
      const convCheckRes = await executeDataConnect(checkConvQ, { id: convUUID });

      if (!convCheckRes.data?.conversation) {
        // Conversation not yet committed to Cloud SQL; hydrate from cache and insert
        const ConversationModel = require('./Conversation');
        const convData = await ConversationModel.findById(msg.conversation_id);
        if (convData && convData.customer_id && convData.store_id) {
          const insertConvQ = `
            mutation EnsureConv($id: UUID!, $customerId: UUID!, $storeId: UUID!) {
              conversation_insert(data: {
                id: $id
                customerId: $customerId
                storeId: $storeId
              })
            }
          `;
          await executeDataConnect(insertConvQ, {
            id: convUUID,
            customerId: toUUID(convData.customer_id),
            storeId: toUUID(convData.store_id)
          });
        }
      }

      // Step 2: Insert Message into Cloud SQL
      const insertQ = `
        mutation CreateMsg($id: UUID!, $conversationId: UUID!, $senderId: UUID!, $senderRole: String!, $text: String!, $mediaUrl: String, $mediaType: String) {
          message_insert(data: {
            id: $id
            conversationId: $conversationId
            senderId: $senderId
            senderRole: $senderRole
            text: $text
            mediaUrl: $mediaUrl
            mediaType: $mediaType
          })
        }
      `;
      const res = await executeDataConnect(insertQ, {
        id: msgUUID,
        conversationId: convUUID,
        senderId: senderUUID,
        senderRole: msg.sender_role,
        text: msg.text,
        mediaUrl: msg.media_url,
        mediaType: msg.media_type
      });

      if (res.data?.message_insert?.id) {
        console.log(`[Firebase DataConnect] Message stored in Cloud SQL: ${res.data.message_insert.id}`);
        msg.id = res.data.message_insert.id;
      } else if (res.errors) {
        console.warn('[Firebase DataConnect] Message insert error:', JSON.stringify(res.errors));
      }
    } catch (err) {
      console.warn('[Firebase DataConnect] Message insert exception:', err.message);
    }

    return msg;
  }

  static async markConversationRead(conversationId, readerId) {
    const convIdStr = String(conversationId);
    const readerStr = readerId ? String(readerId) : '';

    // 1. Update Firestore / local persistent store
    const updatedIds = new Set();
    try {
      const snap = await db.collection(COLLECTION)
        .where('conversation_id', '==', convIdStr)
        .where('is_read', '==', false)
        .get();

      const batch = db.batch ? db.batch() : null;
      for (const doc of snap.docs) {
        const data = doc.data();
        if (String(data.sender_id) !== readerStr) {
          const docId = String(data.id || doc.id);
          updatedIds.add(docId);
          if (batch && doc.ref) {
            batch.update(doc.ref, { is_read: true });
          } else if (doc.ref && typeof doc.ref.update === 'function') {
            await doc.ref.update({ is_read: true });
          } else {
            await db.collection(COLLECTION).doc(String(doc.id)).update({ is_read: true });
          }
        }
      }
      if (batch) await batch.commit();
    } catch (err) {
      console.warn('[Firestore] markConversationRead warning:', err.message);
    }

    // 2. Sync isRead: true to Firebase Data Connect Cloud SQL so listByConversation reflects seen receipts
    try {
      const convUUID = toUUID(convIdStr);
      const q = `
        query ListConvMessagesForRead($convId: UUID!) {
          messages(where: { conversationId: { eq: $convId } }, limit: 200) {
            id
            senderId
            isRead
          }
        }
      `;
      const res = await executeDataConnect(q, { convId: convUUID });
      if (res.errors) {
        console.warn('[Firebase DataConnect] ListConvMessagesForRead errors:', JSON.stringify(res.errors));
      }
      const rows = Array.isArray(res.data?.messages) ? res.data.messages : [];
      const readerUUID = readerStr ? toUUID(readerStr) : '';
      const idsToUpdate = new Set([...updatedIds].map((id) => toUUID(id)).filter(Boolean));
      for (const row of rows) {
        if (row.isRead !== true && (!readerUUID || toUUID(row.senderId) !== readerUUID)) {
          idsToUpdate.add(toUUID(row.id));
        }
      }
      const mut = `
        mutation MarkMessageRead($id: UUID!) {
          message_update(id: $id, data: { isRead: true })
        }
      `;
      await Promise.all(
        [...idsToUpdate].map(async (id) => {
          const r = await executeDataConnect(mut, { id }).catch((e) => ({ errors: [e.message] }));
          if (r?.errors) {
            console.warn('[Firebase DataConnect] message_update error:', JSON.stringify(r.errors));
          }
        })
      );
    } catch (err) {
      console.warn('[Firebase DataConnect] markConversationRead sync warning:', err.message);
    }

    return true;
  }

  static async listBySender(senderId) {
    if (!senderId) return [];
    const formattedSenderId = toUUID(senderId);
    try {
      const q = `
        query ListMessagesBySender($senderId: UUID!) {
          messages(where: { senderId: { eq: $senderId } }, limit: 200) {
            id
            conversationId
          }
        }
      `;
      const res = await executeDataConnect(q, { senderId: formattedSenderId });
      if (Array.isArray(res.data?.messages)) {
        return res.data.messages.map(m => ({ id: m.id, conversation_id: m.conversationId }));
      }
    } catch {}
    const snap = await db.collection(COLLECTION).where('sender_id', '==', String(senderId)).get();
    return snap.docs.map(d => d.data());
  }

  static async delete(id) {
    if (!id) return false;
    const formattedId = toUUID(id);
    try {
      const mutation = `
        mutation DeleteMessage($id: UUID!) {
          message_delete(id: $id)
        }
      `;
      await executeDataConnect(mutation, { id: formattedId });
    } catch (err) {
      console.warn('[Firebase DataConnect] delete message error:', err.message);
    }
    await db.collection(COLLECTION).doc(String(id)).delete();
    return true;
  }
}

module.exports = MessageModel;
