"use client";

import { Download, Upload } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_REDIRECT_STATUS,
  SUPPORTED_REDIRECT_STATUSES,
} from "@/lib/redirects";
import {
  CSV_TEMPLATE,
  MAX_CSV_BYTES,
  MAX_CSV_ROWS,
  type BulkImportIssue,
  type BulkImportSummary,
} from "@/lib/redirects-csv";

type RedirectRow = {
  source: string;
  destination: string;
  status: number;
};

type BulkResponse = {
  dryRun: boolean;
  summary: BulkImportSummary;
  errors: BulkImportIssue[];
  skipped: BulkImportIssue[];
  tooLarge?: boolean;
  redirects?: RedirectRow[];
  version?: string | null;
  siteCacheRevalidated?: boolean | null;
  error?: string;
};

type RedirectCsvImportProps = {
  globalConfigId: string | null;
  /** Version of the rules the page loaded; sent with the import so concurrent edits are caught. */
  version: string | null;
  disabled: boolean;
  onImported: (rows: RedirectRow[], version: string | null) => void;
  /** Called when the server reports the rules changed since they were loaded (409). */
  onConflict: () => void;
};

const buttonClassName =
  "inline-flex items-center justify-center gap-2 rounded-md border border-[var(--color-border)] px-4 py-2 text-sm font-medium disabled:opacity-50";

const formatImportResult = (data: BulkResponse): string => {
  const { added, updated, unchanged, invalidRows } = data.summary;
  const skippedExisting = data.summary.skippedExisting + data.summary.skippedLoops;
  if (added + updated === 0) {
    return `No changes: ${unchanged} already up to date, ${skippedExisting} skipped, ${invalidRows} invalid.`;
  }
  const cache =
    data.siteCacheRevalidated === false
      ? " The site cache purge failed; use Purge redirects cache."
      : " Site cache purged.";
  return `Imported ${added} new and ${updated} updated redirects (${unchanged} unchanged, ${skippedExisting} skipped, ${invalidRows} invalid).${cache}`;
};

export function RedirectCsvImport({
  globalConfigId,
  version,
  disabled,
  onImported,
  onConflict,
}: RedirectCsvImportProps) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [csvText, setCsvText] = useState<string | null>(null);
  const [overwrite, setOverwrite] = useState(true);
  const [preview, setPreview] = useState<BulkResponse | null>(null);
  const [checking, setChecking] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const reset = useCallback(() => {
    setFileName(null);
    setCsvText(null);
    setPreview(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, []);

  useEffect(() => {
    reset();
    setNotice(null);
  }, [globalConfigId, reset]);

  const requestBulk = async (
    csv: string,
    dryRun: boolean,
    overwriteExisting: boolean,
  ): Promise<BulkResponse> => {
    const res = await fetch("/api/redirects/bulk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        globalConfigId,
        csv,
        dryRun,
        overwriteExisting,
        ...(!dryRun && version ? { expectedVersion: version } : {}),
      }),
    });
    const data = (await res.json()) as BulkResponse;
    if (res.status === 409) {
      onConflict();
    }
    if (!res.ok) {
      throw new Error(data.error ?? "Failed to import redirects");
    }
    return data;
  };

  const runPreview = async (csv: string, overwriteExisting: boolean) => {
    setChecking(true);
    setError(null);
    setPreview(null);
    try {
      setPreview(await requestBulk(csv, true, overwriteExisting));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to read the CSV");
    } finally {
      setChecking(false);
    }
  };

  const handleFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    reset();
    setNotice(null);
    if (!file) return;

    if (file.size > MAX_CSV_BYTES) {
      setError(
        `That file is ${(file.size / 1_000_000).toFixed(1)} MB; the limit is ${MAX_CSV_BYTES / 1_000_000} MB.`,
      );
      return;
    }

    const text = await file.text();
    setFileName(file.name);
    setCsvText(text);
    await runPreview(text, overwrite);
  };

  const handleOverwriteChange = (value: boolean) => {
    setOverwrite(value);
    if (csvText) void runPreview(csvText, value);
  };

  const handleImport = async () => {
    if (!csvText) return;
    setImporting(true);
    setError(null);
    try {
      const data = await requestBulk(csvText, false, overwrite);
      onImported(data.redirects ?? [], data.version ?? null);
      reset();
      setNotice(formatImportResult(data));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to import redirects");
    } finally {
      setImporting(false);
    }
  };

  const downloadTemplate = () => {
    const url = URL.createObjectURL(
      new Blob([CSV_TEMPLATE], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "redirects-template.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  const busy = checking || importing;
  const toApply = preview ? preview.summary.added + preview.summary.updated : 0;
  const issues = preview
    ? [
        ...preview.errors.map((issue) => ({ ...issue, kind: "Invalid" })),
        ...preview.skipped.map((issue) => ({ ...issue, kind: "Skipped" })),
      ].sort((a, b) => a.line - b.line)
    : [];
  const skippedTotal = preview
    ? preview.summary.skippedExisting + preview.summary.skippedLoops
    : 0;
  const issueTotal = preview ? preview.summary.invalidRows + skippedTotal : 0;

  return (
    <section
      className="rounded-lg border border-[var(--color-border)] p-6"
      aria-labelledby="csv-import-heading"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <h2 id="csv-import-heading" className="text-lg font-semibold">
            Bulk import (CSV)
          </h2>
          <p className="text-sm text-[var(--color-muted-foreground)]">
            Columns: <code>source</code>, <code>destination</code>,{" "}
            <code>status</code> (optional, default {DEFAULT_REDIRECT_STATUS}; allowed:{" "}
            {SUPPORTED_REDIRECT_STATUSES.join(", ")}). Up to {MAX_CSV_ROWS}{" "}
            rows. You can review the changes before anything is saved.
          </p>
        </div>
        <button
          type="button"
          className={buttonClassName}
          onClick={downloadTemplate}
        >
          <Download className="h-4 w-4" aria-hidden />
          Download template
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-4">
        <label
          className={`${buttonClassName} cursor-pointer ${
            disabled || busy ? "pointer-events-none opacity-50" : ""
          }`}
        >
          <Upload className="h-4 w-4" aria-hidden />
          Choose CSV file
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            className="sr-only"
            disabled={disabled || busy}
            onChange={(e) => void handleFileChange(e)}
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={overwrite}
            disabled={disabled || busy}
            onChange={(e) => handleOverwriteChange(e.target.checked)}
          />
          Overwrite existing redirects with a different destination
        </label>
        {fileName ? (
          <span className="text-sm text-[var(--color-muted-foreground)]">
            {fileName}
          </span>
        ) : null}
      </div>

      {notice ? (
        <div
          className="mt-4 rounded-md border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900"
          role="status"
        >
          {notice}
        </div>
      ) : null}

      {error ? (
        <div
          className="mt-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          role="alert"
        >
          {error}
        </div>
      ) : null}

      {checking ? (
        <p className="mt-4 text-sm text-[var(--color-muted-foreground)]">
          Checking {fileName}…
        </p>
      ) : null}

      {preview ? (
        <div className="mt-4 space-y-4">
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
            {[
              ["Rows", preview.summary.totalRows],
              ["New", preview.summary.added],
              ["Updated", preview.summary.updated],
              ["Unchanged", preview.summary.unchanged],
              ["Skipped", skippedTotal],
              ["Invalid", preview.summary.invalidRows],
            ].map(([label, value]) => (
              <div
                key={label}
                className="rounded-md bg-[var(--color-muted)] px-3 py-2"
              >
                <dt className="text-[var(--color-muted-foreground)]">
                  {label}
                </dt>
                <dd className="text-lg font-semibold">{value}</dd>
              </div>
            ))}
          </dl>

          {issues.length > 0 ? (
            <div className="rounded-md border border-[var(--color-border)]">
              <div className="max-h-64 overflow-auto">
                <table className="w-full text-left text-sm">
                  <thead className="sticky top-0 bg-[var(--color-muted)]">
                    <tr>
                      <th className="px-3 py-2 font-medium">Line</th>
                      <th className="px-3 py-2 font-medium">Result</th>
                      <th className="px-3 py-2 font-medium">Source</th>
                      <th className="px-3 py-2 font-medium">Problem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {issues.map((issue) => (
                      <tr
                        key={`${issue.kind}-${issue.line}`}
                        className="border-t border-[var(--color-border)]"
                      >
                        <td className="px-3 py-2">{issue.line}</td>
                        <td className="px-3 py-2">{issue.kind}</td>
                        <td className="px-3 py-2 font-mono text-xs break-all">
                          {issue.source || "—"}
                        </td>
                        <td className="px-3 py-2">{issue.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {issueTotal > issues.length ? (
                <p className="border-t border-[var(--color-border)] px-3 py-2 text-xs text-[var(--color-muted-foreground)]">
                  Showing the first {issues.length} of {issueTotal} rows that
                  need attention.
                </p>
              ) : null}
            </div>
          ) : null}

          {preview.tooLarge ? (
            <p className="text-sm text-red-800">
              The result would exceed the 1 MB Global Config limit, so this
              file can&apos;t be imported.
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="rounded-md bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)] disabled:opacity-50"
              disabled={disabled || busy || toApply === 0 || preview.tooLarge}
              onClick={() => void handleImport()}
            >
              {importing
                ? "Importing…"
                : toApply === 0
                  ? "Nothing to import"
                  : `Import ${toApply} redirect${toApply === 1 ? "" : "s"}`}
            </button>
            <button
              type="button"
              className={buttonClassName}
              disabled={busy}
              onClick={reset}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
