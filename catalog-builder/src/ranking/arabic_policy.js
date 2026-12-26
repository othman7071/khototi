"use strict";

/**
 * Arabic script detection and font name normalization policy for v9 ranking.
 */

function isArabicCatalogFont(f) {
  return Boolean(
    (Array.isArray(f?.scripts) && f.scripts.some((s) => /arab/i.test(String(s)))) ||
    (Array.isArray(f?.arabicStyles) && f.arabicStyles.length > 0)
  );
}

function normalizeArabicFontName(str) {
  if (str == null) return "";
  let s = String(str);
  // Strip tashkeel (harakat) and tatweel (kashida)
  s = s.replace(/[\u064B-\u065F\u0670\u0640]/g, "");
  // Normalize Alef forms, Alef Maksura, and Ta Marbuta
  s = s
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");
  // Collapse whitespace and trim
  s = s.replace(/\s+/g, " ").trim();
  // Strip leading "خط " or "font " prefixes (case-insensitive for Latin)
  s = s.replace(/^(?:خط\s+|font\s+)+/i, "");
  // Final whitespace collapse and trim
  return s.replace(/\s+/g, " ").trim();
}

module.exports = {
  isArabicCatalogFont,
  normalizeArabicFontName,
};
