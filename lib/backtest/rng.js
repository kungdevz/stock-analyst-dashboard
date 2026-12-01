// Seeded deterministic random generator (mulberry32) for the bootstrap.
'use strict';
function createRng(seed) {
  let a = (Number.isFinite(seed) ? Math.trunc(seed) : 0) >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.int = (n) => Math.floor(next() * n); // integer in [0, n)
  return next;
}
module.exports = { createRng };
