/**
 * Greetings for the bootstrap loading screen.
 *
 * Shown before auth resolves, so none of them depend on who the user is.
 * Each is at most 28 characters and carries at most one emoji. None shares an
 * opening phrase, a pet name or any wording with the built-in sweet lines, so
 * the loading screen never reads like the surprise that follows it.
 *
 * The one exception is `PARTNER_GREETING`, which is shown only to the partner
 * (see `pickStartupGreeting`) and may break the length and emoji rules.
 */
export const GREETINGS = [
  'Hey, marshmallow ☁️',
  'Look who’s here 👀',
  'Hi, pumpkin',
  'Well hello, gorgeous soul',
  'Hello, cutie pie',
  'Oh hey, sweet pea 🌱',
  'Ah, there’s my pudding',
  'Howdy, honeybun 🍯',
  'Hello, little star ⭐',
  'Welcome back, peaches',
  'Special delivery for you 💌',
  'Hi, cupcake 🧁',
  'Good to see you, poppet',
  'Hello, lovely noodle',
  'Hey, ladybird 🐞',
  'Missed you already',
  'Hi, sweet thing',
  'You made it, hooray 🎉',
  'Hello, ray of light',
  'Hey there, honey bee 🐝',
  'Oh look, a familiar face',
  'Hi, my cosy person',
  'Hello, buttercup 🌼',
  'Hey, kindred spirit',
  'Peekaboo, cutie',
  'Hello, my little dumpling',
  'Hey, little sunbeam',
  'Hi there, teddy bear 🧸',
  'Back so soon? Lovely',
  'Hello, heart of gold',
  'Hey, sugarplum',
  'Hi, you absolute gem 💎',
  'Hello, sweet stuff',
  'Ahoy there, cutie',
  'Hi, light of my day',
  'Hey, sweet potato',
  'Hi, my moon and stars',
  'Hello, sunny soul',
  'Hey there, sweet bean',
  'Hi, lovebug',
];

/** The partner-only greeting, shown on half of their app opens. */
export const PARTNER_GREETING = 'Hello My Cutie Pandaaa🐼🫂💕';

/** Probability that the partner sees `PARTNER_GREETING` on an app open. */
export const PARTNER_GREETING_SHARE = 0.5;

const LAST_KEY = 'snapit.lastGreeting';

/**
 * localStorage key holding the last signed-in user's audience: `'partner'`,
 * `'monil'`, or absent when unknown (first launch or signed out).
 */
export const AUDIENCE_KEY = 'snapit.greetingAudience';

/**
 * Index of the next greeting, never equal to `lastIndex` when that is a valid
 * index. Pure: `random` returns a number in [0, 1).
 *
 * @param {number | null} lastIndex
 * @param {() => number} [random]
 * @returns {number}
 */
export function pickGreeting(lastIndex, random = Math.random) {
  const n = GREETINGS.length;
  const hasLast = Number.isInteger(lastIndex) && lastIndex >= 0 && lastIndex < n;
  if (!hasLast) return Math.floor(random() * n);
  const i = Math.floor(random() * (n - 1));
  return i >= lastIndex ? i + 1 : i;
}

/**
 * The startup greeting. Pure: `random` returns a number in [0, 1).
 *
 * The partner gets `PARTNER_GREETING` on a strict `PARTNER_GREETING_SHARE` of
 * opens, repeats allowed; otherwise, and for everyone else, a normal greeting
 * that never repeats `lastIndex`. `index` is the normal greeting's index, or
 * null for the partner line, so the caller knows what to remember.
 *
 * @param {{ isPartner?: boolean, random?: () => number, lastIndex?: number | null }} input
 * @returns {{ text: string, index: number | null }}
 */
export function pickStartupGreeting({ isPartner = false, random = Math.random, lastIndex = null } = {}) {
  if (isPartner === true && random() < PARTNER_GREETING_SHARE) {
    return { text: PARTNER_GREETING, index: null };
  }
  const index = pickGreeting(lastIndex, random);
  return { text: GREETINGS[index], index };
}

/**
 * Remembers who signed in last, so the next loading screen (which renders
 * before auth resolves) knows whether to offer the partner greeting. Pass
 * null on sign-out to forget. Storage failures are ignored.
 *
 * @param {boolean | null} isPartner
 */
export function rememberGreetingAudience(isPartner) {
  try {
    if (isPartner === null || isPartner === undefined) {
      localStorage.removeItem(AUDIENCE_KEY);
    } else {
      localStorage.setItem(AUDIENCE_KEY, isPartner ? 'partner' : 'monil');
    }
  } catch {
    // Without the flag the next load shows a normal greeting.
  }
}

/**
 * Whether the last signed-in user was the partner. False when unknown or when
 * storage is unavailable, so an unknown audience gets normal greetings only.
 *
 * @returns {boolean}
 */
export function readGreetingAudience() {
  try {
    return localStorage.getItem(AUDIENCE_KEY) === 'partner';
  } catch {
    return false;
  }
}

/**
 * The greeting for this app load. Normal greetings avoid the previous load's;
 * the partner line does not touch that memory. Storage failures fall back to
 * a plain random pick for an unknown audience.
 *
 * @param {() => number} [random]
 * @returns {string}
 */
export function nextGreeting(random = Math.random) {
  let last = null;
  try {
    const stored = localStorage.getItem(LAST_KEY);
    if (stored !== null) last = Number(stored);
  } catch {
    // Storage unavailable: pick without the no-repeat guard.
  }
  const { text, index } = pickStartupGreeting({
    isPartner: readGreetingAudience(),
    random,
    lastIndex: last,
  });
  if (index !== null) {
    try {
      localStorage.setItem(LAST_KEY, String(index));
    } catch {
      // Not remembering the pick only risks one repeat.
    }
  }
  return text;
}
