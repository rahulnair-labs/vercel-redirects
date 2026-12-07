import { NextRequest, NextResponse } from "next/server";
import {
  canReadGlobalConfig,
  canWriteGlobalConfig,
  getDefaultGlobalConfigId,
  readRedirectMap,
  writeRedirectMap,
} from "@/lib/global-config-store";
import { invalidateSiteRedirectCache } from "@/lib/invalidate-site-redirect-cache";
import { redirectMapToRows } from "@/lib/redirects";
import { conflictResponse } from "@/lib/conflict-response";
import { getRedirectsVersion, isStaleVersion } from "@/lib/redirects-version";
import {
  CsvImportError,
  MAX_CSV_BYTES,
  MAX_ITEM_BYTES,
  parseRedirectCsv,
  planBulkImport,
  type BulkImportSummary,
} from "@/lib/redirects-csv";

/** Cap on issues echoed back to the UI; the summary counts are always complete. */
const MAX_REPORTED_ISSUES = 200;

type BulkBody = {
  csv?: string;
  globalConfigId?: string;
  /** Validate and report only; nothing is written. */
  dryRun?: boolean;
  /** Replace an existing rule when its destination or status differs. Default true. */
  overwriteExisting?: boolean;
  /** The `version` the page loaded; the import is refused (409) if the rules changed since. Apply only. */
  expectedVersion?: string;
};

export async function POST(request: NextRequest) {
  if (!canWriteGlobalConfig()) {
    return NextResponse.json(
      { error: "VERCEL_API_TOKEN is required to import redirects" },
      { status: 503 },
    );
  }

  let body: BulkBody;
  try {
    body = (await request.json()) as BulkBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const csv = typeof body.csv === "string" ? body.csv : "";
  if (!csv.trim()) {
    return NextResponse.json({ error: "csv is required" }, { status: 400 });
  }
  if (Buffer.byteLength(csv) > MAX_CSV_BYTES) {
    return NextResponse.json(
      { error: `The CSV is larger than ${MAX_CSV_BYTES / 1_000_000} MB.` },
      { status: 413 },
    );
  }

  const globalConfigId =
    body.globalConfigId?.trim() ||
    request.nextUrl.searchParams.get("globalConfigId")?.trim() ||
    getDefaultGlobalConfigId()?.trim() ||
    null;
  if (!globalConfigId || !canReadGlobalConfig(globalConfigId)) {
    return NextResponse.json(
      { error: "Valid globalConfigId is required" },
      { status: 400 },
    );
  }

  const dryRun = body.dryRun === true;
  const overwriteExisting = body.overwriteExisting !== false;

  try {
    const parsed = parseRedirectCsv(csv);
    const { map: existing } = await readRedirectMap(globalConfigId);
    if (!dryRun && isStaleVersion(body.expectedVersion, existing)) {
      return conflictResponse();
    }
    const plan = planBulkImport(existing, parsed.rows, overwriteExisting);

    const summary: BulkImportSummary = {
      totalRows: parsed.totalRows,
      validRows: parsed.rows.length,
      invalidRows: parsed.errors.length,
      added: plan.added,
      updated: plan.updated,
      unchanged: plan.unchanged,
      skippedExisting: plan.skipped.length,
      skippedLoops: plan.loops.length,
    };
    const issues = {
      errors: parsed.errors.slice(0, MAX_REPORTED_ISSUES),
      skipped: [...plan.skipped, ...plan.loops]
        .sort((a, b) => a.line - b.line)
        .slice(0, MAX_REPORTED_ISSUES),
    };

    const resultingBytes = Buffer.byteLength(JSON.stringify(plan.map));
    const tooLarge = plan.changed && resultingBytes > MAX_ITEM_BYTES;

    if (dryRun) {
      return NextResponse.json({
        dryRun: true,
        globalConfigId,
        summary,
        tooLarge,
        ...issues,
      });
    }

    if (tooLarge) {
      return NextResponse.json(
        {
          error: `The resulting redirects (${(resultingBytes / 1_000_000).toFixed(2)} MB) exceed the ${MAX_ITEM_BYTES / 1_000_000} MB Global Config limit. Nothing was imported.`,
        },
        { status: 413 },
      );
    }

    let siteCacheRevalidated: boolean | null = null;
    if (plan.changed) {
      await writeRedirectMap(plan.map, globalConfigId);
      const siteCache = await invalidateSiteRedirectCache();
      siteCacheRevalidated = siteCache.revalidated;
      if (siteCache.attempted && !siteCache.revalidated) {
        console.warn(
          "[RedirectManager] Site redirect cache purge failed:",
          siteCache.errors.join("; "),
        );
      }
    }

    const { map: updated, digest } = await readRedirectMap(globalConfigId);
    return NextResponse.json({
      dryRun: false,
      globalConfigId,
      summary,
      ...issues,
      redirects: redirectMapToRows(updated),
      digest,
      version: getRedirectsVersion(updated),
      siteCacheRevalidated,
    });
  } catch (error) {
    if (error instanceof CsvImportError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("POST /api/redirects/bulk", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to import redirects",
      },
      { status: 500 },
    );
  }
}
