export const REDIRECTS_ITEM_KEY = "redirects";

export type RedirectRule = {
  destination: string;
  status: number;
};

export type RedirectMap = Record<string, RedirectRule>;

/**
 * Statuses the site proxy can issue (NextResponse.redirect). One list for the form, the API and the CSV import.
 * 300/304/305/306 never fire on the site, so they are not accepted for new rules.
 */
export const SUPPORTED_REDIRECT_STATUSES: readonly number[] = [
  301, 302, 303, 307, 308,
];

/** 302 is the safe default: browsers remember a 301, so a mistaken rule can outlive its deletion. */
export const DEFAULT_REDIRECT_STATUS = 302;

export const REDIRECT_STATUS_LABELS: Record<number, string> = {
  301: "301 Permanent",
  302: "302 Temporary",
  303: "303 See Other",
  307: "307 Temporary (keeps method)",
  308: "308 Permanent (keeps method)",
};

/** Lower-cased, no trailing slash: the same comparison the site proxy uses. */
export function canonicalSourceKey(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return (trimmed || "/").toLowerCase();
}

/**
 * Reading stays lenient (any 3xx) on purpose: a rule with an unusual status must not be dropped, and then
 * silently deleted on the next save. New input is checked against SUPPORTED_REDIRECT_STATUSES instead.
 */
export function isRedirectRule(value: unknown): value is RedirectRule {
  if (!value || typeof value !== "object") return false;
  const rule = value as RedirectRule;
  return (
    typeof rule.destination === "string" &&
    rule.destination.length > 0 &&
    typeof rule.status === "number" &&
    rule.status >= 300 &&
    rule.status < 400
  );
}

/** Aligns with src/lib/redirects/global-config-redirects.ts */
export function parseRedirectsValue(value: unknown): RedirectMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  const map: RedirectMap = {};
  for (const [source, rule] of Object.entries(value)) {
    if (!source.startsWith("/")) continue;
    if (!isRedirectRule(rule)) continue;
    map[source] = rule;
  }
  return map;
}

export function normalizeSourcePath(source: string): string {
  const trimmed = source.trim();
  if (!trimmed.startsWith("/")) {
    return `/${trimmed.replace(/^\/+/, "")}`;
  }
  return trimmed;
}

/** Checks a source path (after normalizeSourcePath). Shared by the form, the API and the CSV import. */
export function validateSourcePath(source: string): string | null {
  if (!source.startsWith("/") || canonicalSourceKey(source) === "/") {
    return 'Source path must start with / (e.g. /old-path); "/" itself is not allowed.';
  }
  if (/[?#]/.test(source)) {
    return "Source can't contain ? or #; only paths are matched.";
  }
  if (/\s/.test(source)) {
    return "Source can't contain spaces (use %20).";
  }
  return null;
}

/** Checks a destination: a site path (/…) or an http(s) URL. Shared by the form, the API and the CSV import. */
export function validateDestination(destination: string): string | null {
  const value = destination.trim();
  if (!value) return "Destination is required";
  if (value.startsWith("//")) {
    return "Protocol-relative destinations (//host) aren't supported; use /path or https://…";
  }
  if (/^https?:\/\//i.test(value)) {
    try {
      new URL(value);
    } catch {
      return "Destination is not a valid URL.";
    }
    return null;
  }
  if (!value.startsWith("/")) {
    return "Destination must start with / or http(s)://.";
  }
  if (/\s/.test(value)) {
    return "Destination can't contain spaces (use %20).";
  }
  return null;
}

export function validateRedirectInput(
  source: string,
  destination: string,
  status: number,
): string | null {
  const sourceError = validateSourcePath(normalizeSourcePath(source));
  if (sourceError) return sourceError;
  const destinationError = validateDestination(destination);
  if (destinationError) return destinationError;
  if (!SUPPORTED_REDIRECT_STATUSES.includes(status)) {
    return `Status must be one of ${SUPPORTED_REDIRECT_STATUSES.join(", ")}`;
  }
  return null;
}

export type RedirectRowData = {
  source: string;
  destination: string;
  status: number;
};

/** Finds a row with the same source path, destination, and status. */
export function findDuplicateRedirect(
  rows: RedirectRowData[],
  source: string,
  destination: string,
  status: number,
): RedirectRowData | undefined {
  const normalizedSource = normalizeSourcePath(source);
  const normalizedDestination = destination.trim();

  return rows.find(
    (row) =>
      normalizeSourcePath(row.source) === normalizedSource &&
      row.destination.trim() === normalizedDestination &&
      row.status === status,
  );
}

export function redirectMapToRows(map: RedirectMap): Array<{
  source: string;
  destination: string;
  status: number;
}> {
  return Object.entries(map)
    .map(([source, rule]) => ({
      source,
      destination: rule.destination,
      status: rule.status,
    }))
    .sort((a, b) => a.source.localeCompare(b.source));
}
