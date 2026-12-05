/**
 * Report links: the part of a report URL after `#` that opens the report at a scenario, a
 * checkpoint and a time, e.g. `index.html#scenario=menu%40desktop&checkpoint=open&t=120`.
 * Browser-safe (the report viewer parses them).
 */

/** Where a report link opens. */
export interface ReportLink {
  /** Scenario key, `<scenario id>@<viewport>`. */
  scenario: string;
  /** Checkpoint label; the scenario's first checkpoint when absent or unknown. */
  checkpoint?: string;
  /** Time in the checkpoint's motion window, in ms. */
  time?: number;
}

/** The `#…` fragment of a link to `link` (scenario, checkpoint and time, URL-encoded). */
export function reportLinkHash(link: ReportLink): string {
  const params = new URLSearchParams();
  params.set("scenario", link.scenario);
  if (link.checkpoint !== undefined) params.set("checkpoint", link.checkpoint);
  if (link.time !== undefined && Number.isFinite(link.time))
    params.set("t", String(Math.max(0, Math.round(link.time))));
  return `#${params.toString()}`;
}

/** Reads a report link from a URL fragment (with or without `#`); null when it names none. */
export function parseReportLink(hash: string): ReportLink | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const scenario = params.get("scenario");
  if (!scenario) return null;
  const link: ReportLink = { scenario };
  const checkpoint = params.get("checkpoint");
  if (checkpoint) link.checkpoint = checkpoint;
  const t = params.get("t")?.trim();
  if (t && /^\d+(\.\d+)?$/.test(t)) link.time = Number(t);
  return link;
}
