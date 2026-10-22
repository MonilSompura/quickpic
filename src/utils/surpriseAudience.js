/**
 * Surprise Audience
 *
 * Who the automatic surprise appears for.
 *
 * THE RULE. Everyone except Monil: a signed-in user sees the automatic surprise on
 * every app open unless their display name or email contains
 * `SURPRISE_EXCLUDED_TOKEN` (case-insensitive substring). A missing user never
 * does.
 *
 * WHAT IS AND IS NOT GATED. This controls only the AUTOMATIC surprise on app open.
 * It does not gate content: notes are addressed to a specific recipient and the
 * security rules enforce that independently, so this is a presentation preference,
 * not a privacy mechanism.
 *
 * PRONOUNS. The same split decides how UI copy refers to the partner: outside the
 * audience (Monil) the partner is she/her, inside it he/him. See `partnerPronouns`.
 *
 * TO CHANGE IT: set `SURPRISE_EXCLUDED_TOKEN` to another name fragment to exclude
 * someone else, or to '' to show the automatic surprise to everyone.
 */

/**
 * Lower-case fragment that, found in a user's display name or email, excludes
 * them from the automatic surprise.
 */
export const SURPRISE_EXCLUDED_TOKEN = 'monil';

/**
 * Whether the automatic surprise should be offered to this user.
 *
 * Returns false for a missing user rather than throwing, so a caller can pass the
 * hook's `user` straight through during the signed-out and loading states.
 *
 * @param {{ name?: string, email?: string }|null|undefined} user
 * @returns {boolean}
 */
export function isSurpriseAudience(user) {
  if (!user) {
    return false;
  }
  // An empty token excludes nobody.
  if (SURPRISE_EXCLUDED_TOKEN === '') {
    return true;
  }
  const token = SURPRISE_EXCLUDED_TOKEN.toLowerCase();
  const name = typeof user.name === 'string' ? user.name.toLowerCase() : '';
  const email = typeof user.email === 'string' ? user.email.toLowerCase() : '';
  return !name.includes(token) && !email.includes(token);
}

/** Pronouns for a partner referred to as "she". */
const SHE = Object.freeze({
  subject: 'she',
  object: 'her',
  possessive: 'her',
  Subject: 'She',
  Object: 'Her',
  Possessive: 'Her',
});

/** Pronouns for a partner referred to as "he". */
const HE = Object.freeze({
  subject: 'he',
  object: 'him',
  possessive: 'his',
  Subject: 'He',
  Object: 'Him',
  Possessive: 'His',
});

/**
 * The pronouns UI copy uses for the signed-in user's partner.
 *
 * Outside the surprise audience (Monil) the partner is "she"; everyone else's
 * partner is "he". A missing user is outside the audience, so gets "she".
 * Lower-case keys are for mid-sentence use, capitalised keys for sentence starts.
 *
 * @param {{ name?: string, email?: string }|null|undefined} user
 * @returns {{ subject: string, object: string, possessive: string,
 *   Subject: string, Object: string, Possessive: string }}
 */
export function partnerPronouns(user) {
  return isSurpriseAudience(user) ? HE : SHE;
}
