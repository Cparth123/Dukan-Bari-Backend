/**
 * Sanitizes backend error messages so internal API routes, URLs, HTTP methods,
 * stack traces, or database internals are never leaked to end-user screens/modals.
 */
function sanitizeServerError(rawMessage, statusCode = 500) {
  const fallback =
    statusCode === 404
      ? 'Requested item or service could not be found.'
      : statusCode === 401
        ? 'Your session has expired. Please sign in again.'
        : statusCode === 403
          ? 'You do not have permission to perform this action.'
          : statusCode >= 500
            ? 'Something went wrong on our side. Please try again shortly.'
            : 'Unable to complete this request. Please check your details and try again.';

  if (!rawMessage) return fallback;
  let msg = String(typeof rawMessage === 'object' ? rawMessage.message || '' : rawMessage).trim();
  if (!msg) return fallback;

  const lower = msg.toLowerCase();
  const containsInternalLeak =
    lower.includes('/api/') ||
    lower.includes('api route not found') ||
    lower.includes('cannot get ') ||
    lower.includes('cannot post ') ||
    lower.includes('cannot put ') ||
    lower.includes('cannot patch ') ||
    lower.includes('cannot delete ') ||
    lower.includes('http://') ||
    lower.includes('https://') ||
    lower.includes('dataconnect') ||
    lower.includes('firestore') ||
    lower.includes('postgres') ||
    lower.includes('graphql') ||
    lower.includes('syntax error') ||
    lower.includes('econnrefused') ||
    lower.includes('etimedout') ||
    lower.includes('stack');

  if (containsInternalLeak || statusCode >= 500) {
    return fallback;
  }

  // Strip any stray path segments or URLs just in case
  msg = msg
    .replace(/https?:\/\/[^\s)]+/gi, '')
    .replace(/\/api\/[a-z0-9_/?=&.-]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return msg || fallback;
}

module.exports = { sanitizeServerError };
