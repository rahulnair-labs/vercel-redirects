import { createHash } from "node:crypto";
import type { RedirectMap } from "@/lib/redirects";

/**
 * A short fingerprint of the redirect rules. The dashboard sends back the one it loaded (`expectedVersion`);
 * if the rules changed in the meantime the write is refused, so two people can't silently overwrite each
 * other. It hashes only the rules, so edits to other Global Config items don't cause false conflicts.
 * Vercel offers no compare-and-swap, so a very small window remains between this check and the write.
 */
export const getRedirectsVersion = (map: RedirectMap): string => {
  const entries = Object.keys(map)
    .sort()
    .map((source) => [source, map[source].destination, map[source].status]);
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex").slice(0, 16);
};

/** True when the caller sent a version and it no longer matches the current rules. */
export const isStaleVersion = (
  expectedVersion: unknown,
  map: RedirectMap,
): boolean =>
  typeof expectedVersion === "string" &&
  expectedVersion !== "" &&
  expectedVersion !== getRedirectsVersion(map);
