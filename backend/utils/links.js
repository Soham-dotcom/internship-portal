/**
 * Links students submit (weekly reports, documents). Only plain https links to a
 * real host: no http (readable in transit), no javascript:/data: (would run code
 * when the office clicks), no user:password@ (a phishing trick that hides the real
 * host). Documents are links only, by decision of 2026-10-22, so this is the whole
 * "upload" surface.
 */
const MAX_LINK_LENGTH = 500;

/** The normalised link, or null if it isn't an acceptable https link. */
const parseHttpsLink = (value) => {
  const text = String(value ?? '').trim();
  if (!text || text.length > MAX_LINK_LENGTH) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) return null;
  return url.href;
};

module.exports = { MAX_LINK_LENGTH, parseHttpsLink };
