import { describe, expect, it } from "vitest";
import {
  configHash,
  parseReportLink,
  previewsConfigSchema,
  previewsMarkdown,
  previewsNote,
  reportLinkHash,
  resolveConfig,
  type ReportPreview,
} from "../src/index.ts";

describe("report links", () => {
  it("round-trip a scenario, a checkpoint and a time", () => {
    const hash = reportLinkHash({
      scenario: "menu@mobile",
      checkpoint: "open (fast) & #1",
      time: 120.4,
    });
    expect(hash).toBe("#scenario=menu%40mobile&checkpoint=open+%28fast%29+%26+%231&t=120");
    expect(parseReportLink(hash)).toEqual({
      scenario: "menu@mobile",
      checkpoint: "open (fast) & #1",
      time: 120,
    });
    expect(parseReportLink(reportLinkHash({ scenario: "é@x" }))).toEqual({ scenario: "é@x" });
    expect(reportLinkHash({ scenario: "a", time: -5 })).toBe("#scenario=a&t=0");
  });

  it("ignore what is not a report link", () => {
    expect(parseReportLink("")).toBeNull();
    expect(parseReportLink("#section-2")).toBeNull();
    expect(parseReportLink("#scenario=")).toBeNull();
    expect(parseReportLink("scenario=a&t=1.5")).toEqual({ scenario: "a", time: 1.5 });
    for (const t of ["-1", "abc", "1e3", ""])
      expect(parseReportLink(`#scenario=a&t=${t}`), t).toEqual({ scenario: "a" });
  });
});

const preview: ReportPreview = {
  file: "previews/01-menu-default-open.png",
  scenario: "menu@default",
  checkpoint: "open [x] | y",
  severity: "critical",
  time: 240,
  width: 806,
  height: 259,
  frames: 15,
  bytes: 1000,
};

describe("previewsMarkdown", () => {
  it("shows each preview linked to the report at its moment", () => {
    const md = previewsMarkdown([preview], [], { report: "index.html" });
    expect(md).toContain("### Animated previews");
    expect(md).toContain("#### 🔴 `menu@default` › open [x] \\| y");
    expect(md).toContain(
      "[![menu@default › open \\[x\\] \\| y: baseline and current](previews/01-menu-default-open.png)](index.html#scenario=menu%40default&checkpoint=open+%5Bx%5D+%7C+y&t=240)",
    );
    expect(md).toContain("[Open in the report at 240 ms]");
  });

  it("lists the changed checkpoints without one, and is empty with nothing to show", () => {
    const skipped = Array.from({ length: 22 }, (_, i) => ({
      scenario: `s${i}@default`,
      checkpoint: "c",
      severity: null,
      reason: i ? ("limit" as const) : ("no-frames" as const),
    }));
    const md = previewsMarkdown([], skipped);
    expect(md).toContain("No preview for 22 changed checkpoints:");
    expect(md).toContain("- `s0@default` › c: no filmstrip frames on one side");
    expect(md).toContain("- `s1@default` › c: beyond `previews.max`");
    expect(md).toContain("- …and 2 more");
    expect(previewsMarkdown([], [])).toBe("");
  });

  it("says where the previews are for the step summary", () => {
    expect(previewsNote(0, { path: "x" })).toBe("");
    expect(previewsNote(2, { path: "chromium/summary.md", artifactName: "motionpr-report" })).toBe(
      "Animated previews of 2 changed checkpoints, baseline and current side by side: `chromium/summary.md` in the `motionpr-report` artifact.\n",
    );
  });
});

describe("previews config", () => {
  it("is on by default, not part of the config hash, and validated", () => {
    const input = { baseURL: "http://localhost:3000", scenarios: [{ id: "a", steps: [] }] };
    const config = resolveConfig(input);
    expect(config.previews).toEqual({ enabled: true, max: 10, size: 400, crop: true });
    const other = resolveConfig({ ...input, previews: { enabled: false, size: 200 } });
    expect(configHash(other)).toBe(configHash(config));
    expect(() => previewsConfigSchema.parse({ max: 101 })).toThrow();
    expect(() => previewsConfigSchema.parse({ size: 32 })).toThrow();
    expect(previewsConfigSchema.parse({ enabled: false, max: 0 })).toMatchObject({ max: 0 });
  });
});
