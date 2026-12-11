const { Server } = require('socket.io');
const { verifyToken } = require('../middleware/auth');
const { Message, Conversation, Store, User } = require('../models');
const { sendPushToUser } = require('../services/pushService');

let io = null;
const convTargetsCache = new Map();

/**
 * Resolves store, owner, and customer IDs for a conversation (cached briefly in memory
 * so real-time typing/seen events don't stall on repeated DB lookups).
 */
async function resolveConversationTargets(conversationId, fallbackStoreId = null, fallbackCustomerId = null) {
  const key = String(conversationId);
  const cached = convTargetsCache.get(key);
  if (cached && Date.now() - cached.ts < 5 * 60 * 1000) {
    return cached;
  }

  let resolvedStoreId = fallbackStoreId ? String(fallbackStoreId) : null;
  let resolvedCustomerId = fallbackCustomerId ? String(fallbackCustomerId) : null;

  const conv = await Conversation.findById(key).catch(() => null);
  if (conv?.store_id) resolvedStoreId = String(conv.store_id);
  if (conv?.customer_id) resolvedCustomerId = String(conv.customer_id);

  if (!resolvedStoreId && key.startsWith('conv_')) {
    const parts = key.split('_');
    if (parts[1]) resolvedStoreId = parts[1];
    if (parts[2] && parts[2] !== 'guest') resolvedCustomerId = parts[2];
  } else if (!resolvedStoreId && key.startsWith('conv-')) {
    resolvedStoreId = key.slice(5);
  }

  const store = resolvedStoreId ? await Store.findById(resolvedStoreId).catch(() => null) : null;
  const result = {
    storeId: resolvedStoreId,
    ownerId: store?.owner_id ? String(store.owner_id) : null,
    storeName: store?.name || 'Local Store',
    storeLogo: store?.logo_url || null,
    customerId: resolvedCustomerId,
    ts: Date.now()
  };

  if (result.storeId || result.customerId) {
    convTargetsCache.set(key, result);
  }
  return result;
}

function initSocket(httpServer) {
  io = new Server(httpServer, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
    }
  });

  // Socket Authentication Middleware
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.replace('Bearer ', '');
    if (token) {
      const decoded = verifyToken(token);
      if (decoded) {
        socket.user = decoded;
      }
    }
    next();
  });

  io.on('connection', (socket) => {
    const userDesc = socket.user ? `${socket.user.role}:${socket.user.id}` : 'Guest';
    console.log(`[Socket.io] Client connected: ${socket.id} (${userDesc})`);

    // Auto-join personal user room if authenticated
    if (socket.user?.id) {
      socket.join(`user:${socket.user.id}`);
      if (socket.user.role === 'dukandar') {
        Store.findByOwnerId(socket.user.id).then(st => {
          if (st) {
            socket.join(`store:${st.id}`);
            console.log(`[Socket.io] Auto-joined store room store:${st.id} for dukandar ${socket.user.id}`);
          }
        }).catch(() => {});
      }
    }

    socket.on('join_user', (userId) => {
      if (userId) {
        socket.join(`user:${userId}`);
        console.log(`[Socket.io] ${socket.id} joined user:${userId}`);
      }
    });

    socket.on('join_store', (storeId) => {
      if (storeId) {
        socket.join(`store:${storeId}`);
        console.log(`[Socket.io] ${socket.id} joined store:${storeId}`);
      }
    });

    // 1. Join / Leave Chat Conversation Room
    socket.on('join_conversation', (conversationId) => {
      if (conversationId) {
        socket.join(`conversation:${conversationId}`);
        console.log(`[Socket.io] ${socket.id} joined conversation:${conversationId}`);
      }
    });

    socket.on('leave_conversation', (conversationId) => {
      if (conversationId) {
        socket.leave(`conversation:${conversationId}`);
      }
    });

    // 2. Real-time Message Exchange + Push Notification API
    socket.on('send_message', async (data, ack) => {
      try {
        const { conversation_id, text, media_url, media_type } = data;
        if (!conversation_id || (!text && !media_url)) {
          if (ack) ack({ success: false, error: 'Invalid message payload' });
          return;
        }

        const senderId = socket.user?.id || data.sender_id || 'guest_user';
        const senderRole = socket.user?.role || data.sender_role || 'customer';
        const senderName = socket.user?.full_name || data.sender_name || (senderRole === 'dukandar' ? 'Shopkeeper' : 'Customer');

        const newMsg = Message.sanitize({
          id: data.id || undefined,
          conversation_id,
          sender_id: senderId,
          sender_role: senderRole,
          text: text || '',
          content: text || '',
          media_url: media_url || null,
          media_type: media_type || 'none',
          is_read: false
        });

        // 1. Broadcast to active conversation room
        io.to(`conversation:${conversation_id}`).emit('new_message', { ...newMsg, sender_name: senderName });
        if (ack) ack({ success: true, message: newMsg });

        // 2. Persist message & update conversation preview concurrently
        Message.create(newMsg).catch(e => console.warn('[Socket] Message save error:', e.message));
        Conversation.updateLastMessage(conversation_id, {
          text: text || (media_type === 'image' ? '📷 Photo' : '🎥 Video'),
          senderRole
        }).catch(() => {});

        // 3. Notify Store Owner + Store Room + Customer User Room + Expo Push Notification API
        resolveConversationTargets(conversation_id, data.store_id, data.customer_id).then(async (targets) => {
          const { storeId: resolvedStoreId, ownerId, storeName, customerId: resolvedCustomerId } = targets;
          const customer = resolvedCustomerId ? await User.findById(resolvedCustomerId).catch(() => null) : null;
          const resolvedCustName = senderRole === 'customer' ? (customer?.full_name || senderName) : (customer?.full_name || 'Customer');

          const enrichedMsg = {
            ...newMsg,
            sender_name: senderRole === 'customer' ? resolvedCustName : storeName,
            sender_avatar: senderRole === 'customer' ? (customer?.avatar_url || null) : (targets.storeLogo || null),
            customer_avatar: customer?.avatar_url || null,
            store_id: resolvedStoreId,
            store_name: storeName
          };

          const notifPayload = {
            conversation_id,
            store_id: resolvedStoreId,
            store_name: storeName,
            customer_id: resolvedCustomerId,
            customer_name: resolvedCustName,
            customer_avatar: customer?.avatar_url || null,
            message: enrichedMsg
          };

          if (resolvedStoreId) {
            io.to(`store:${resolvedStoreId}`).emit('new_message', enrichedMsg);
            io.to(`store:${resolvedStoreId}`).emit('chat_notification', notifPayload);
          }
          if (ownerId) {
            io.to(`user:${ownerId}`).emit('new_message', enrichedMsg);
            io.to(`user:${ownerId}`).emit('chat_notification', notifPayload);
          }
          if (resolvedCustomerId) {
            io.to(`user:${resolvedCustomerId}`).emit('new_message', enrichedMsg);
            io.to(`user:${resolvedCustomerId}`).emit('chat_notification', notifPayload);
          }

          // Trigger Expo Push API to the recipient
          if (senderRole === 'customer' && ownerId) {
            sendPushToUser({
              userId: ownerId,
              title: `New Customer Message (${resolvedCustName})`,
              body: text || 'Sent an enquiry',
              data: { conversationId: conversation_id, storeId: resolvedStoreId, type: 'chat' }
            }).catch(() => {});
          } else if (senderRole === 'dukandar' && resolvedCustomerId) {
            sendPushToUser({
              userId: resolvedCustomerId,
              title: `Reply from ${storeName}`,
              body: text || 'Sent a counter quote',
              data: { conversationId: conversation_id, storeId: resolvedStoreId, storeName, type: 'chat' }
            }).catch(() => {});
          }
        }).catch(() => {});
      } catch (err) {
        console.error('[Socket.io] send_message error:', err.message);
        if (ack) ack({ success: false, error: err.message });
      }
    });

    // 3. Typing Indicators across conversation, store, and user rooms
    socket.on('typing', ({ conversation_id, userName, sender_role }) => {
      if (!conversation_id) return;
      const role = sender_role || socket.user?.role || 'customer';
      const payload = {
        conversation_id,
        sender_role: role,
        userName: userName || socket.user?.full_name || (role === 'dukandar' ? 'Shopkeeper' : 'Customer')
      };
      socket.to(`conversation:${conversation_id}`).emit('user_typing', payload);
      resolveConversationTargets(conversation_id).then((targets) => {
        if (role === 'customer') {
          if (targets.storeId) socket.to(`store:${targets.storeId}`).emit('user_typing', payload);
          if (targets.ownerId) socket.to(`user:${targets.ownerId}`).emit('user_typing', payload);
        } else if (targets.customerId) {
          socket.to(`user:${targets.customerId}`).emit('user_typing', payload);
        }
      }).catch(() => {});
    });

    socket.on('stop_typing', ({ conversation_id, sender_role }) => {
      if (!conversation_id) return;
      const role = sender_role || socket.user?.role || 'customer';
      const payload = { conversation_id, sender_role: role };
      socket.to(`conversation:${conversation_id}`).emit('user_stop_typing', payload);
      resolveConversationTargets(conversation_id).then((targets) => {
        if (role === 'customer') {
          if (targets.storeId) socket.to(`store:${targets.storeId}`).emit('user_stop_typing', payload);
          if (targets.ownerId) socket.to(`user:${targets.ownerId}`).emit('user_stop_typing', payload);
        } else if (targets.customerId) {
          socket.to(`user:${targets.customerId}`).emit('user_stop_typing', payload);
        }
      }).catch(() => {});
    });

    // 4. Read / Seen Receipts
    socket.on('mark_seen', async ({ conversation_id, viewer_role }) => {
      if (!conversation_id) return;
      const role = viewer_role || socket.user?.role || 'customer';
      const readerId = socket.user?.id || 'viewer';
      const seenAt = new Date().toISOString();

      await Message.markConversationRead(conversation_id, readerId).catch(() => {});
      await Conversation.markAsRead(conversation_id, role).catch(() => {});

      const seenPayload = {
        conversation_id,
        viewer_role: role,
        reader_id: readerId,
        seen_at: seenAt
      };
      io.to(`conversation:${conversation_id}`).emit('messages_seen', seenPayload);
      resolveConversationTargets(conversation_id).then((targets) => {
        if (targets.storeId) io.to(`store:${targets.storeId}`).emit('messages_seen', seenPayload);
        if (targets.ownerId) io.to(`user:${targets.ownerId}`).emit('messages_seen', seenPayload);
        if (targets.customerId) io.to(`user:${targets.customerId}`).emit('messages_seen', seenPayload);
      }).catch(() => {});
    });

    // 5. Join Hyperlocal Radar
    socket.on('join_radar', () => {
      socket.join('radar');
    });

    // 6. Merchant Live Status Toggle (Real-time Broadcast)
    socket.on('toggle_store_status', async ({ storeId, isOpen }) => {
      try {
        const nextOpen = Boolean(isOpen);
        const updatedStore = await Store.toggleLiveStatus(storeId, nextOpen);
        const payload = {
          storeId: String(storeId),
          store_id: String(storeId),
          store_name: updatedStore?.name || 'Local Store',
          is_live_open: nextOpen,
          isLiveOpen: nextOpen
        };
        io.emit('store_status_changed', payload);
        io.to('radar').emit('store_status_changed', payload);
        io.to(`store:${storeId}`).emit('store_status_changed', payload);
        console.log(`[Socket.io] Broadcasted store_status_changed for store ${storeId}: ${nextOpen ? 'LIVE OPEN 🟢' : 'CLOSED 🔴'}`);
      } catch (err) {
        console.error('[Socket.io] toggle_store_status error:', err.message);
      }
    });

    socket.on('disconnect', () => {
      console.log(`[Socket.io] Client disconnected: ${socket.id}`);
    });
  });

  console.log('[Socket.io] Realtime engine initialized.');
  return io;
}

function getIO() {
  if (!io) throw new Error('Socket.io has not been initialized yet');
  return io;
}

module.exports = {
  initSocket,
  getIO
};
