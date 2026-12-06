// Text that goes into innerHTML: every character HTML gives a meaning to is escaped.
/** @type {Record<string, string>} */
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** @param {string} text */
export const esc = text => text.replace(/[&<>"']/g, c => ENTITIES[c]);
