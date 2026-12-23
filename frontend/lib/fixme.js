// OSM mappers leave notes for each other in `fixme` tags (sometimes `FIXME`), or in subkeys such as
// `fixme:addr1` when the note is about one particular tag
const FIXME_KEY = /^fixme(?::(.+))?$/i;

// The fixme notes on a feature, e.g. ["Might be closed?", "addr1: 32 Nethergate"]
export function getFixmes(tags) {
  return Object.entries(tags || {}).flatMap(([key, value]) => {
    const match = FIXME_KEY.exec(key);
    const message = String(value ?? "").trim();
    if (!match || !message) return [];
    return [match[1] ? `${match[1]}: ${message}` : message];
  });
}
