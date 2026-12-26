// How often one visitor may ask. A whole building can share one address, so this only stops a script gone wild. Addresses stay in memory, for a few minutes.
export function makeLimit({ burst, perSecond, most = 20000 }) {
  const visitors = new Map();
  // Gives back 0 when it's fine, or how many seconds to wait.
  return (who, now = Date.now()) => {
    const v = visitors.get(who) ?? { left: burst, at: now };
    v.left = Math.min(burst, v.left + ((now - v.at) / 1000) * perSecond);
    v.at = now;
    visitors.delete(who); // the ones not seen for the longest are first in the list
    visitors.set(who, v);
    if (visitors.size > most) visitors.delete(visitors.keys().next().value);
    if (v.left < 1) return Math.ceil((1 - v.left) / perSecond);
    v.left--;
    return 0;
  };
}
