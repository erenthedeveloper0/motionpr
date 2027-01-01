import { MOTIONPR_PACKAGE, type ScenarioConfig, type Step } from "@motionpr/core";
import type { RecordedSecret } from "./steps.ts";

/** A scenario to write, and the fill values it takes from the environment. */
export interface ScenarioSource {
  scenario: ScenarioConfig;
  secrets?: readonly RecordedSecret[];
}

export type SourceFormat = "ts" | "js" | "cjs" | "json";

/** A string literal; single quotes when it holds double ones, as selectors usually do. */
function literal(value: string): string {
  const json = JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  return value.includes('"') && !value.includes("'")
    ? `'${json.slice(1, -1).replace(/\\"/g, '"')}'`
    : json;
}

function value(v: unknown): string {
  if (typeof v === "string") return literal(v);
  if (Array.isArray(v)) return `[${v.map(value).join(", ")}]`;
  if (typeof v === "object" && v !== null)
    return `{ ${Object.entries(v)
      .filter(([, x]) => x !== undefined)
      .map(([k, x]) => `${k}: ${value(x)}`)
      .join(", ")} }`;
  return String(v);
}

function stepSource(step: Step, env: string | undefined): string {
  if (step.type !== "fill" || !env) return value(step);
  const { type, selector } = step;
  return `{ type: ${literal(type)}, selector: ${literal(selector)}, value: process.env.${env} ?? "" }`;
}

/** One scenario as the object literal of a config file, indented by `indent` spaces. */
export function scenarioSource({ scenario, secrets = [] }: ScenarioSource, indent = 0): string {
  const pad = " ".repeat(indent);
  const { steps = [], ...rest } = scenario;
  const lines = Object.entries(rest)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${pad}  ${k}: ${value(v)},`);
  const env = new Map(secrets.map((s) => [s.step, s.env]));
  return [
    `${pad}{`,
    ...lines,
    `${pad}  steps: [`,
    ...steps.map((step, i) => `${pad}    ${stepSource(step, env.get(i))},`),
    `${pad}  ],`,
    `${pad}}`,
  ].join("\n");
}

/** A module (or JSON file) that exports the scenarios, to spread into a config's `scenarios`. */
export function scenariosSource(list: readonly ScenarioSource[], format: SourceFormat): string {
  if (format === "json")
    return `${JSON.stringify(
      list.map((s) => s.scenario),
      null,
      2,
    )}\n`;
  const body = `[\n${list.map((s) => `${scenarioSource(s, 2)},`).join("\n")}\n]`;
  if (format === "ts")
    return `import type { ScenarioConfig } from "${MOTIONPR_PACKAGE}";\n\nexport default ${body} satisfies ScenarioConfig[];\n`;
  const type = `/** @type {import("${MOTIONPR_PACKAGE}").ScenarioConfig[]} */\n`;
  return format === "cjs"
    ? `${type}module.exports = ${body};\n`
    : `${type}const scenarios = ${body};\n\nexport default scenarios;\n`;
}

/** A whole config with these scenarios, for a project that has none. */
export function configSource(
  list: readonly ScenarioSource[],
  options: {
    baseURL?: string;
    viewport?: { width: number; height: number };
    format: "ts" | "js" | "cjs";
  },
): string {
  const head =
    options.format === "cjs"
      ? `// @ts-check\nconst { defineConfig } = require("${MOTIONPR_PACKAGE}");\n\nmodule.exports = defineConfig({`
      : `${options.format === "js" ? "// @ts-check\n" : ""}import { defineConfig } from "${MOTIONPR_PACKAGE}";\n\nexport default defineConfig({`;
  return [
    head,
    ...(options.baseURL ? [`  baseURL: ${literal(options.baseURL)},`] : []),
    ...(options.viewport ? [`  browser: { viewport: ${value(options.viewport)} },`] : []),
    "  scenarios: [",
    ...list.map((s) => `${scenarioSource(s, 4)},`),
    "  ],",
    "});",
    "",
  ].join("\n");
}
