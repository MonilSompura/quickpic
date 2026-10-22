import { describe, expect, it } from 'vitest';
import { SURPRISE_EXCLUDED_TOKEN, isSurpriseAudience, partnerPronouns } from './surpriseAudience.js';

/**
 * Tests for the surprise audience gate.
 *
 * This one function decides whether the whole automatic experience appears, so it is
 * worth pinning precisely — a silent false would make the feature look broken, and a
 * silent true would put a surprise in front of the wrong person.
 *
 * The rule: everyone except Monil (matched on name or email, any case), and never a
 * missing user.
 */

describe('isSurpriseAudience', () => {
  it('excludes Monil by configuration', () => {
    // Guards against the token being blanked or renamed without the tests noticing.
    expect(SURPRISE_EXCLUDED_TOKEN).toBe('monil');
  });

  it('excludes Monil by display name, whatever its case', () => {
    expect(isSurpriseAudience({ name: 'Monil', email: 'x@y.com' })).toBe(false);
    expect(isSurpriseAudience({ name: 'monil', email: 'x@y.com' })).toBe(false);
    expect(isSurpriseAudience({ name: 'MONIL', email: 'x@y.com' })).toBe(false);
    expect(isSurpriseAudience({ name: 'Monil Sompura', email: 'x@y.com' })).toBe(false);
  });

  it('excludes Monil by email, whatever its case', () => {
    expect(isSurpriseAudience({ name: '', email: 'monil@example.com' })).toBe(false);
    expect(isSurpriseAudience({ name: 'M', email: 'Monil.Someone@Example.com' })).toBe(false);
    expect(isSurpriseAudience({ email: 'MONIL@x.com' })).toBe(false);
  });

  it('includes everyone else', () => {
    expect(isSurpriseAudience({ name: 'Anisha', email: 'partner@example.com' })).toBe(true);
    expect(isSurpriseAudience({ name: 'Test', email: 'test001@gmail.com' })).toBe(true);
    expect(isSurpriseAudience({ name: 'Partner' })).toBe(true);
    expect(isSurpriseAudience({ email: 'someone@x.com' })).toBe(true);
  });

  it('is false while signed out or mid-load, rather than throwing', () => {
    expect(isSurpriseAudience(null)).toBe(false);
    expect(isSurpriseAudience(undefined)).toBe(false);
  });

  it('tolerates missing or non-string fields on a signed-in user', () => {
    expect(isSurpriseAudience({})).toBe(true);
    expect(isSurpriseAudience({ name: 42, email: null })).toBe(true);
    expect(isSurpriseAudience({ name: null, email: 'monil@x.com' })).toBe(false);
  });
});

describe('partnerPronouns', () => {
  const SHE = {
    subject: 'she',
    object: 'her',
    possessive: 'her',
    Subject: 'She',
    Object: 'Her',
    Possessive: 'Her',
  };
  const HE = {
    subject: 'he',
    object: 'him',
    possessive: 'his',
    Subject: 'He',
    Object: 'Him',
    Possessive: 'His',
  };

  it('refers to Monil’s partner as she/her', () => {
    expect(partnerPronouns({ name: 'Monil', email: 'x@y.com' })).toEqual(SHE);
    expect(partnerPronouns({ email: 'monil@example.com' })).toEqual(SHE);
  });

  it('refers to everyone else’s partner as he/him', () => {
    expect(partnerPronouns({ name: 'Anisha', email: 'partner@example.com' })).toEqual(HE);
    expect(partnerPronouns({})).toEqual(HE);
  });

  it('follows the audience rule for a missing user', () => {
    expect(partnerPronouns(null)).toEqual(SHE);
    expect(partnerPronouns(undefined)).toEqual(SHE);
  });
});
