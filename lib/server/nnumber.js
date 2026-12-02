// US civil registrations (N-numbers) map to ICAO 24-bit addresses by a fixed scheme:
// the block a00001–adf7c7 enumerates every valid N-number in order. This lets us look up
// a US aircraft's track even when it isn't currently broadcasting.
//
// Valid forms: N, then 1–5 characters: a digit 1–9, up to 4 more digits, and an optional
// 1–2 letter suffix at the end (letters exclude I and O). Example: N1810R → a146cb.

const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const SUFFIX_SIZE = 1 + LETTERS.length * (1 + LETTERS.length);   // 601
const BUCKET4 = 1 + LETTERS.length + 10;                          // 35
const BUCKET3 = 10 * BUCKET4 + SUFFIX_SIZE;                       // 951
const BUCKET2 = 10 * BUCKET3 + SUFFIX_SIZE;                       // 10111
const BUCKET1 = 10 * BUCKET2 + SUFFIX_SIZE;                       // 101711
const BUCKETS = [BUCKET1, BUCKET2, BUCKET3, BUCKET4];

const PATTERN = /^N[1-9](?:\d{0,4}|\d{0,3}[A-HJ-NP-Z]|\d{0,2}[A-HJ-NP-Z]{2})$/;

/** Offset of a 1–2 letter suffix within its block. */
function suffixOffset(s) {
    if (!s) return 0;
    let n = (LETTERS.length + 1) * LETTERS.indexOf(s[0]) + 1;
    if (s.length === 2) n += LETTERS.indexOf(s[1]) + 1;
    return n;
}

/** "N1810R" → "a146cb"; null when the text isn't a valid N-number. */
export function nNumberToIcao(reg) {
    const n = reg.toUpperCase().replace(/-/g, "");
    if (n.length > 6 || !PATTERN.test(n)) return null;
    const s = n.slice(1);

    let out = 1 + (Number(s[0]) - 1) * BUCKET1;
    for (let i = 1; i < s.length; i++) {
        const ch = s[i];
        if (i === 4) {
            // Fifth character: a single letter or digit, no further suffix.
            out += LETTERS.includes(ch) ? 1 + LETTERS.indexOf(ch) : 1 + LETTERS.length + Number(ch);
            break;
        }
        if (LETTERS.includes(ch)) {
            out += suffixOffset(s.slice(i, i + 2));
            break;
        }
        out += SUFFIX_SIZE + Number(ch) * BUCKETS[i];
    }
    return (0xa00000 + out).toString(16);
}
