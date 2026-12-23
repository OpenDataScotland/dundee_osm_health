// A web link that is safe to use as an href, or null. Tag values are free text, so only http(s) is
// allowed (not e.g. `javascript:`), and https is assumed when the scheme was left off.
export function getSafeWebUrl(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const candidate = /^https?:/i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(candidate);
    return /^https?:$/.test(url.protocol) && url.hostname.includes(".") ? url.href : null;
  } catch (e) {
    return null;
  }
}
