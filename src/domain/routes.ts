// A single stable address survives renaming a session or moving a branch.
export const blockPath = (id: string) =>
  id ? "/b/" + encodeURIComponent(id) : "/";
export function routeBlock(path: string) {
  if (!/^\/b\/[^/]+$/.test(path)) return;
  try {
    const id = decodeURIComponent(path.slice(3));
    if (blockPath(id) === path) return id;
  } catch {
    // Malformed escapes are not application routes.
  }
}
