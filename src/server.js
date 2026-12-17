require('dotenv').config();
const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');

// Internal Modules
const { initSocket } = require('./socket');
const { db, isMock } = require('./config/firebase');
const { securityHeaders, globalApiLimiter, authStrictLimiter } = require('./middleware/security');
const { sanitizeServerError } = require('./utils/errorSanitizer');
const { startOrderCleanupCron } = require('./services/orderCleanupService');

// Route Handlers
const authRoutes = require('./routes/auth.routes');
const storeRoutes = require('./routes/store.routes');
const productRoutes = require('./routes/product.routes');
const conversationRoutes = require('./routes/conversation.routes');
const enquiryRoutes = require('./routes/enquiry.routes');
const offerRoutes = require('./routes/offer.routes');
const reviewRoutes = require('./routes/review.routes');
const uploadRoutes = require('./routes/upload.routes');
const categoryRoutes = require('./routes/category.routes');
const erpRoutes = require('./routes/erp.routes');
const addressRoutes = require('./routes/address.routes');
const orderRoutes = require('./routes/order.routes');
const meetingRoutes = require('./routes/meeting.routes');
const teamRoutes = require('./routes/team.routes');
const jobsRoutes = require('./routes/jobs.routes');
const propertyRoutes = require('./routes/property.routes');

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);

// 1. Initialize Socket.io
const io = initSocket(server);

// 2. Security & Global Middleware
app.use(securityHeaders);
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
}));
app.use('/api', globalApiLimiter);
app.use(
  [
    '/api/auth/login',
    '/api/auth/register',
    '/api/auth/send-otp',
    '/api/auth/verify-otp',
    '/api/auth/forgot-password',
    '/api/auth/reset-password',
    '/api/auth/google',
    '/api/auth/admin',
  ],
  authStrictLimiter
);
app.use(express.json({
  limit: '10mb',
  verify: (req, res, buf) => {
    if (buf && buf.length) {
      req.rawBody = buf.toString('utf8');
    }
  }
}));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Static uploads folder for local fallback
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// Static APK downloads folder
app.use('/apk', express.static(path.join(__dirname, '../../apk')));

// 3. Request Logger in Development
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    if (process.env.NODE_ENV !== 'test') {
      console.log(`[HTTP] ${req.method} ${req.originalUrl} - ${res.statusCode} (${duration}ms)`);
    }
  });
  next();
});

// 4. Platform Health Check
  app.get('/', (req, res) => {
    res.json({
      status: 'online',
      service: 'Dukan Bari Node.js + Firebase Backend API',
      version: '2.1.1-otp-fast',
      health: '/health'
    });
  });

  app.get('/health', async (req, res) => {
    const { getServiceAccount } = require('./config/firebase');
    const { getAccessToken } = require('./config/dataconnect');
    const { getConfiguredEmailProvider } = require('./services/emailService');
    const sa = getServiceAccount ? getServiceAccount() : null;
    const dcToken = await getAccessToken().catch(() => null);
    const emailProvider = getConfiguredEmailProvider();
    res.json({
      status: 'online',
      version: '2.1.1-otp-fast',
      platform: 'Dukan Bari Node.js + Firebase Backend Server',
      database: dcToken ? 'Firebase DataConnect (Cloud SQL PostgreSQL)' : (isMock ? 'Local In-Memory Mode' : 'Cloud Firestore'),
      firebaseProject: sa?.project_id || sa?.projectId || null,
      dataConnectReady: Boolean(dcToken),
      smtpConfigured: emailProvider !== 'dev-fallback',
      emailProvider,
      socket: 'active',
      timestamp: new Date().toISOString()
    });
  });

  // 5. Mount API Routes
  app.all(['/api/reset-database', '/api/dev/reset-database'], (req, res) => {
    const { clearAllCache } = require('./config/firebase');
    const cacheResult = clearAllCache ? clearAllCache() : { purgedCollections: 0 };
    return res.json({
      success: true,
      message: 'Database memory cache wiped clean. All stale stores, users, and sessions have been reset.',
      details: cacheResult
    });
  });
  app.use('/api/auth', authRoutes);
  app.use('/api/stores', storeRoutes);
  app.use('/api/products', productRoutes);
  app.use('/api/conversations', conversationRoutes);
  app.use('/api/enquiries', enquiryRoutes);
  app.use('/api/offers', offerRoutes);
  app.use('/api/reviews', reviewRoutes);
  app.use('/api/upload', uploadRoutes);
  app.use('/api/categories', categoryRoutes);
  app.use('/api/erp', erpRoutes);
  app.use('/api/addresses', addressRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/meetings', meetingRoutes);
  app.use('/api/teams', teamRoutes);
  app.use('/api/jobs', jobsRoutes);
  app.use('/api/properties', propertyRoutes);

  // 6. 404 Handler (never expose internal route paths or HTTP methods to clients)
  app.use((req, res) => {
    console.warn(`[404] ${req.method} ${req.originalUrl}`);
    res.status(404).json({
      success: false,
      error: 'Service temporarily unavailable. Please try again shortly.'
    });
  });

  // 7. Global Error Handler (sanitize internal details before sending to clients)
  app.use((err, req, res, next) => {
    console.error('[Server Error]', err);
    const status = err.status || 500;
    res.status(status).json({
      success: false,
      error: sanitizeServerError(err?.message, status)
    });
  });

  // 8. Start Server
  const PORT = process.env.PORT || 5000;

  if (process.env.NODE_ENV !== 'test') {
    server.listen(PORT, () => {
      console.log('========================================================');
      console.log(`🚀 DUKAN BARI BACKEND RUNNING ON http://localhost:${PORT}`);
      console.log(`   Database: ${isMock ? 'In-Memory / Local Mode' : 'Cloud Firestore'}`);
      console.log(`   Socket.io: Ready for live chat, bids & radar`);
      console.log('========================================================');
      startOrderCleanupCron();
    });
  }

  module.exports = { app, server };

