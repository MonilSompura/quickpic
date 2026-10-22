/**
 * Build-time stand-in for `re2js` (aliased in vite.config.js).
 *
 * Firestore only calls RE2JS from the Pipelines expression evaluator (`like`,
 * `regex_contains`, `regex_match`), each wrapped in a try/catch that turns a
 * throw into an error result. The app never uses Pipelines, but the real
 * library (~42 KB gzip) would otherwise ship on the initial route.
 */
export const RE2JS = {
  compile() {
    throw new Error('re2js is not bundled: Firestore Pipelines regex functions are unsupported.');
  },
};
