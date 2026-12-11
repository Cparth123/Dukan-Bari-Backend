const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const rateLimitHandler = (message) => (req, res) => {
  return res.status(429).json({
    success: false,
    rateLimited: true,
    error: message || 'Too many requests from this IP. Please try again shortly.',
  });
};

const securityHeaders = helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
});

// General API rate limiter: protects all /api/* routes from abuse while allowing normal mobile/web traffic
const globalApiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: Number(process.env.API_RATE_LIMIT_MAX || 450),
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) =>
    req.originalUrl.startsWith('/health') ||
    req.originalUrl.includes('/razorpay/webhook') ||
    req.originalUrl.includes('/razorpay/checkout'),
  handler: rateLimitHandler('Rate limit exceeded for API requests. Please wait a minute and retry.'),
});

// Strict limiter for Auth / OTP / Password Reset / Admin endpoints to mitigate brute-force and OTP spam
const authStrictLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.AUTH_RATE_LIMIT_MAX || 45),
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.method === 'GET' && !req.originalUrl.includes('/admin/'),
  handler: rateLimitHandler('Too many authentication or OTP attempts. Please wait a few minutes before retrying.'),
});

module.exports = {
  securityHeaders,
  globalApiLimiter,
  authStrictLimiter,
};
