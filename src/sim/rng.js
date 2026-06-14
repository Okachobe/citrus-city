// rng.js — seedable mulberry32 PRNG so a day is fully deterministic and the
// headless sim / unit checks are reproducible. No Math.random anywhere in sim.

export function mulberry32(seed) {
  let a = seed >>> 0;
  const rng = function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // helpers hung off the function for convenience
  rng.int = (min, max) => min + Math.floor(rng() * (max - min + 1));
  rng.range = (min, max) => min + rng() * (max - min);
  rng.chance = (p) => rng() < p;
  // weighted pick over [{weight}] entries
  rng.pick = (items, weightFn = (x) => x.weight) => {
    let total = 0;
    for (const it of items) total += weightFn(it);
    let r = rng() * total;
    for (const it of items) {
      r -= weightFn(it);
      if (r <= 0) return it;
    }
    return items[items.length - 1];
  };
  return rng;
}
