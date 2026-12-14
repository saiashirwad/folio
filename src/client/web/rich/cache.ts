// Keeps expensive output by its source. The least recently used entries fall out
// once keys and values together pass `limit`, counted in characters.
export function cache<V>(limit: number, size: (value: V) => number) {
  const entries = new Map<string, V>();
  let used = 0;
  function remove(key: string) {
    const value = entries.get(key);
    if (value === undefined) return;
    entries.delete(key);
    used -= key.length + size(value);
  }
  function set(key: string, value: V) {
    remove(key);
    const cost = key.length + size(value);
    if (cost > limit) return value;
    entries.set(key, value);
    used += cost;
    for (const oldest of entries.keys()) {
      if (used <= limit) break;
      remove(oldest);
    }
    return value;
  }
  return {
    set,
    get(key: string) {
      const value = entries.get(key);
      if (value !== undefined) {
        entries.delete(key);
        entries.set(key, value);
      }
      return value;
    },
  };
}
