import { canonicalSourceKey, type RedirectMap } from "@/lib/redirects";

/**
 * Redirect chains between site paths. Each edge goes from a rule's source to the path its destination points
 * to. External destinations (https://…) have no edge: the chain leaves the site there.
 */
export type RedirectEdges = Map<string, string>;

/** Path a destination points to on this site (lower-cased, no query/hash/trailing slash), or null if external. */
export const getInternalDestinationKey = (destination: string): string | null => {
  const value = destination.trim();
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  return canonicalSourceKey(value.split(/[?#]/)[0]);
};

export const buildRedirectEdges = (map: RedirectMap): RedirectEdges => {
  const edges: RedirectEdges = new Map();
  for (const [source, rule] of Object.entries(map)) {
    const target = getInternalDestinationKey(rule.destination);
    if (target !== null) edges.set(canonicalSourceKey(source), target);
  }
  return edges;
};

/**
 * Follows the chain from `startKey`. Returns the path (e.g. ["/a", "/b", "/a"]) when it comes back to the
 * start, otherwise null. A loop that doesn't include the start is not this change's fault, so it's ignored.
 */
export const findLoopFrom = (edges: RedirectEdges, startKey: string): string[] | null => {
  const path = [startKey];
  const seen = new Set([startKey]);
  let current = startKey;

  for (;;) {
    const next = edges.get(current);
    if (next === undefined) return null;
    path.push(next);
    if (next === startKey) return path;
    if (seen.has(next)) return null;
    seen.add(next);
    current = next;
  }
};

/** Checks `map` (already containing the new or changed rule) for a loop through `source`. */
export const findRedirectLoop = (map: RedirectMap, source: string): string[] | null =>
  findLoopFrom(buildRedirectEdges(map), canonicalSourceKey(source));

export const describeLoop = (path: string[]): string => path.join(" → ");
