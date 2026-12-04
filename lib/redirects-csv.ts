import {
  buildRedirectEdges,
  describeLoop,
  findLoopFrom,
  getInternalDestinationKey,
} from "@/lib/redirect-loops";
import {
  DEFAULT_REDIRECT_STATUS,
  SUPPORTED_REDIRECT_STATUSES,
  canonicalSourceKey,
  validateDestination,
  validateSourcePath,
  type RedirectMap,
} from "@/lib/redirects";

/** Largest CSV accepted by the bulk import endpoint (bytes). */
export const MAX_CSV_BYTES = 1_000_000;
/** Most data rows accepted in one import. */
export const MAX_CSV_ROWS = 5000;
/** Global Config stores hold 1 MB; the whole `redirects` item must fit. */
export const MAX_ITEM_BYTES = 1_000_000;

export const CSV_TEMPLATE = [
  "source,destination,status",
  "/old-page,/new-page,301",
  "/old-blog,https://www.example.com/blog,302",
  "",
].join("\r\n");

export class CsvImportError extends Error {}

export type BulkImportIssue = {
  line: number;
  source: string;
  message: string;
};

export type BulkImportSummary = {
  totalRows: number;
  validRows: number;
  invalidRows: number;
  added: number;
  updated: number;
  unchanged: number;
  skippedExisting: number;
  /** Rows left out because they would create a redirect loop. */
  skippedLoops: number;
};

export type ParsedCsvRow = {
  line: number;
  source: string;
  destination: string;
  status: number;
};

export type CsvParseResult = {
  rows: ParsedCsvRow[];
  errors: BulkImportIssue[];
  totalRows: number;
  headerDetected: boolean;
};

type CsvRecord = { line: number; cells: string[] };
type ColumnMap = { source: number; destination: number; status?: number };

const HEADER_ALIASES = {
  source: ["source", "from", "old", "old url", "old path", "source path"],
  destination: [
    "destination",
    "to",
    "target",
    "new",
    "new url",
    "new path",
    "destination url",
  ],
  status: ["status", "code", "status code", "type"],
} as const;

const detectDelimiter = (text: string): string => {
  const firstLine = text.split(/\r\n|\n|\r/, 1)[0] ?? "";
  let best = ",";
  let bestCount = (firstLine.match(/,/g) ?? []).length;
  for (const candidate of [";", "\t"]) {
    const count = firstLine.split(candidate).length - 1;
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
};

/** RFC 4180 style parser: quoted fields, "" escapes, CRLF/LF, and a leading BOM. */
export const parseCsvRecords = (input: string): CsvRecord[] => {
  const text = input.replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(text);
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;

  const endField = () => {
    cells.push(field);
    field = "";
  };
  const endRecord = () => {
    endField();
    records.push({ line: recordLine, cells });
    cells = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (char === "\n") line += 1;
        field += char;
      }
      continue;
    }

    if (char === '"' && field === "") {
      inQuotes = true;
      continue;
    }
    if (char === delimiter) {
      endField();
      continue;
    }
    if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      endRecord();
      line += 1;
      recordLine = line;
      continue;
    }
    field += char;
  }

  if (inQuotes) {
    throw new CsvImportError("The CSV has an unterminated quoted field.");
  }
  if (field !== "" || cells.length > 0) endRecord();

  return records;
};

const isDataRecord = (record: CsvRecord): boolean => {
  if (record.cells.every((cell) => cell.trim() === "")) return false;
  return !record.cells[0].trim().startsWith("#");
};

const normalizeHeaderCell = (cell: string): string =>
  cell.trim().toLowerCase().replace(/[_-]+/g, " ");

/** A cell that is clearly a path or URL means the row is data, even if another cell is named like a column. */
const looksLikeData = (cell: string): boolean =>
  /^(\/|https?:\/\/)/i.test(cell.trim());

const detectHeader = (cells: string[]): Partial<ColumnMap> | null => {
  if (cells.some(looksLikeData)) return null;
  const map: Partial<ColumnMap> = {};
  let matched = false;

  cells.forEach((cell, index) => {
    const name = normalizeHeaderCell(cell);
    for (const key of ["source", "destination", "status"] as const) {
      if (
        map[key] === undefined &&
        (HEADER_ALIASES[key] as readonly string[]).includes(name)
      ) {
        map[key] = index;
        if (key !== "status") matched = true;
      }
    }
  });

  return matched ? map : null;
};

const normalizeSource = (
  raw: string,
): { source: string } | { error: string } => {
  let value = raw.trim();
  if (!value) return { error: "Source is empty." };

  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.search) {
        return { error: "Source has a query string; only paths are matched." };
      }
      value = url.pathname;
    } catch {
      return { error: "Source is not a valid URL." };
    }
  }

  if (!value.startsWith("/")) value = `/${value}`;
  const error = validateSourcePath(value);
  return error ? { error } : { source: value };
};

const checkDestination = (
  raw: string,
): { destination: string } | { error: string } => {
  const error = validateDestination(raw);
  return error ? { error } : { destination: raw.trim() };
};

const parseStatus = (
  raw: string | undefined,
): { status: number } | { error: string } => {
  const value = (raw ?? "").trim();
  if (!value) return { status: DEFAULT_REDIRECT_STATUS };
  const status = Number(value);
  if (!Number.isInteger(status) || !SUPPORTED_REDIRECT_STATUSES.includes(status)) {
    return {
      error: `Status must be one of ${SUPPORTED_REDIRECT_STATUSES.join(", ")} (got "${value}").`,
    };
  }
  return { status };
};

/**
 * Parses and validates a redirect CSV. Columns: source, destination, status (optional, default 302).
 * A header row is detected automatically; without one the columns are read in that order.
 * Invalid rows are reported in `errors`; duplicate sources keep the first occurrence.
 */
export const parseRedirectCsv = (text: string): CsvParseResult => {
  const records = parseCsvRecords(text).filter(isDataRecord);
  if (records.length === 0) {
    throw new CsvImportError("The CSV file is empty.");
  }

  const header = detectHeader(records[0].cells);
  let columns: ColumnMap = { source: 0, destination: 1, status: 2 };
  let dataRecords = records;

  if (header) {
    if (header.source === undefined || header.destination === undefined) {
      throw new CsvImportError(
        'The header row must include "source" and "destination" columns.',
      );
    }
    columns = {
      source: header.source,
      destination: header.destination,
      status: header.status,
    };
    dataRecords = records.slice(1);
  }

  if (dataRecords.length === 0) {
    throw new CsvImportError("The CSV has a header row but no redirects.");
  }
  if (dataRecords.length > MAX_CSV_ROWS) {
    throw new CsvImportError(
      `The CSV has ${dataRecords.length} rows; the limit is ${MAX_CSV_ROWS} per import.`,
    );
  }

  const rows: ParsedCsvRow[] = [];
  const errors: BulkImportIssue[] = [];
  const firstLineBySource = new Map<string, number>();

  for (const record of dataRecords) {
    const rawSource = record.cells[columns.source] ?? "";
    const fail = (message: string) =>
      errors.push({ line: record.line, source: rawSource.trim(), message });

    const source = normalizeSource(rawSource);
    if ("error" in source) {
      fail(source.error);
      continue;
    }
    const destination = checkDestination(
      record.cells[columns.destination] ?? "",
    );
    if ("error" in destination) {
      fail(destination.error);
      continue;
    }
    const status = parseStatus(
      columns.status === undefined ? undefined : record.cells[columns.status],
    );
    if ("error" in status) {
      fail(status.error);
      continue;
    }

    if (
      destination.destination.startsWith("/") &&
      canonicalSourceKey(destination.destination.split(/[?#]/)[0]) ===
        canonicalSourceKey(source.source)
    ) {
      fail("Source and destination are the same path.");
      continue;
    }

    const key = canonicalSourceKey(source.source);
    const firstLine = firstLineBySource.get(key);
    if (firstLine !== undefined) {
      fail(`Duplicate source (first seen on line ${firstLine}); this row was skipped.`);
      continue;
    }
    firstLineBySource.set(key, record.line);

    rows.push({
      line: record.line,
      source: source.source,
      destination: destination.destination,
      status: status.status,
    });
  }

  return {
    rows,
    errors,
    totalRows: dataRecords.length,
    headerDetected: header !== null,
  };
};

export type BulkImportPlan = {
  map: RedirectMap;
  added: number;
  updated: number;
  unchanged: number;
  /** Existing rules left alone because overwrite is off. */
  skipped: BulkImportIssue[];
  /** Rows left out because they would create a redirect loop. */
  loops: BulkImportIssue[];
  changed: boolean;
};

/**
 * Merges parsed rows into the existing map. Sources are matched the way the site proxy matches them
 * (case-insensitive, trailing slash ignored). With `overwriteExisting`, a differing existing rule is
 * replaced; otherwise it is skipped and reported. Rows are applied in file order, and a row that would close a
 * redirect loop (with existing rules or earlier rows) is left out and reported.
 */
export const planBulkImport = (
  existing: RedirectMap,
  rows: ParsedCsvRow[],
  overwriteExisting: boolean,
): BulkImportPlan => {
  const map: RedirectMap = { ...existing };
  const keyByCanonical = new Map<string, string>();
  for (const key of Object.keys(map)) {
    keyByCanonical.set(canonicalSourceKey(key), key);
  }

  let added = 0;
  let updated = 0;
  let unchanged = 0;
  const skipped: BulkImportIssue[] = [];
  const loops: BulkImportIssue[] = [];
  const edges = buildRedirectEdges(map);

  for (const row of rows) {
    const canonical = canonicalSourceKey(row.source);
    const existingKey = keyByCanonical.get(canonical);
    const current = existingKey !== undefined ? map[existingKey] : undefined;

    if (current) {
      if (
        current.destination === row.destination &&
        current.status === row.status
      ) {
        unchanged += 1;
        continue;
      }
      if (!overwriteExisting) {
        skipped.push({
          line: row.line,
          source: row.source,
          message: `Already redirects to ${current.destination} (${current.status}); overwrite is off.`,
        });
        continue;
      }
    }

    // Try the new edge; keep it only if it doesn't close a loop.
    const previousEdge = edges.get(canonical);
    const nextEdge = getInternalDestinationKey(row.destination);
    if (nextEdge === null) edges.delete(canonical);
    else edges.set(canonical, nextEdge);

    const loop = findLoopFrom(edges, canonical);
    if (loop) {
      if (previousEdge === undefined) edges.delete(canonical);
      else edges.set(canonical, previousEdge);
      loops.push({
        line: row.line,
        source: row.source,
        message: `Would create a redirect loop (${describeLoop(loop)}); this row was skipped.`,
      });
      continue;
    }

    if (current && existingKey !== undefined) {
      delete map[existingKey];
      updated += 1;
    } else {
      added += 1;
    }

    map[row.source] = { destination: row.destination, status: row.status };
    keyByCanonical.set(canonical, row.source);
  }

  return {
    map,
    added,
    updated,
    unchanged,
    skipped,
    loops,
    changed: added + updated > 0,
  };
};
