/**
 * Selectors for the scenario recorder (`motionpr record`). A recorded step is replayed by
 * Playwright against later builds, so the selector should survive changes to the markup: the
 * element's own `data-motionpr-id` or test id first, then its role and accessible name, then
 * attributes that mean something (id, name, placeholder, link target), and its position in the
 * DOM only when it has none of those.
 *
 * Every selector returned matches exactly one element when it is made (Playwright refuses to
 * click an ambiguous one), counted the way Playwright looks: in the document and through open
 * shadow roots.
 */
import { SHADOW_SEPARATOR, cssAttrValue, isLikelyGeneratedId } from "@motionpr/core/identity";
import { identifyElement, type IdentityOptions } from "./identity.ts";

export interface RecordedSelector {
  selector: string;
  /** `low`: the selector depends on where the element is in the page. */
  confidence: "high" | "medium" | "low";
}

type Scope = Document | ShadowRoot | Element;

/** Longest accessible name used in a selector; longer ones are content, not names. */
const MAX_NAME = 80;

/** The tree, and every open shadow root inside it: where Playwright's engines look. */
function trees(scope: Scope): ParentNode[] {
  const out: ParentNode[] = [scope];
  const own = scope instanceof Element ? scope.shadowRoot : null;
  if (own) out.push(own);
  for (let i = 0; i < out.length; i++)
    for (const el of out[i]!.querySelectorAll("*")) if (el.shadowRoot) out.push(el.shadowRoot);
  return out;
}

function matching(css: string, scope: Scope): Element[] {
  try {
    return trees(scope).flatMap((tree) => Array.from(tree.querySelectorAll(css)));
  } catch {
    return [];
  }
}

const INPUT_ROLES: Record<string, string> = {
  button: "button",
  submit: "button",
  reset: "button",
  image: "button",
  checkbox: "checkbox",
  radio: "radio",
  range: "slider",
  number: "spinbutton",
  search: "searchbox",
  text: "textbox",
  email: "textbox",
  tel: "textbox",
  url: "textbox",
};

/** The ARIA role of controls and links; null for elements that are not addressed by role. */
export function roleOf(el: Element): string | null {
  const explicit = el.getAttribute("role")?.trim().split(/\s+/)[0]?.toLowerCase();
  if (explicit) return explicit === "none" || explicit === "presentation" ? null : explicit;
  switch (el.tagName.toLowerCase()) {
    case "button":
      return "button";
    case "a":
    case "area":
      return el.hasAttribute("href") ? "link" : null;
    case "textarea":
      return "textbox";
    case "select":
      return (el as HTMLSelectElement).multiple || (el as HTMLSelectElement).size > 1
        ? "listbox"
        : "combobox";
    case "input": {
      const type = (el as HTMLInputElement).type;
      if (el.hasAttribute("list") && INPUT_ROLES[type] === "textbox") return "combobox";
      return INPUT_ROLES[type] ?? null;
    }
    default:
      return null;
  }
}

/** Roles whose name can come from their content; a text field's content is what someone typed. */
const NAMED_BY_CONTENT = new Set([
  "button",
  "checkbox",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "switch",
  "tab",
  "treeitem",
]);

const squash = (text: string) => text.replace(/[\s\u200b\u00ad]+/g, " ").trim();

const bare = (text: string) => squash(text).replace(/ /g, "");

function isHidden(el: Element): boolean {
  if (el.getAttribute("aria-hidden") === "true") return true;
  const style = getComputedStyle(el);
  return style.display === "none" || style.visibility !== "visible";
}

/** Whether the element or any ancestor is out of the accessibility tree. */
function isExcluded(el: Element): boolean {
  // Also what a closed <details> holds.
  if (typeof el.checkVisibility === "function" && !el.checkVisibility()) return true;
  for (let at: Element | null = el; at; at = at.parentElement) {
    if (at.getAttribute("aria-hidden") === "true" || at.hasAttribute("inert")) return true;
    if (getComputedStyle(at).display === "none") return true;
  }
  return getComputedStyle(el).visibility !== "visible";
}

/**
 * Text that CSS puts before or after an element (an icon font) is part of its name. Null when
 * the content is not plain text (an image, a counter).
 */
function generated(el: Element, pseudo: "::before" | "::after"): string | null {
  const style = getComputedStyle(el, pseudo);
  const { content } = style;
  if (!content || content === "none" || content === "normal") return "";
  if (!/^"(?:[^"\\]|\\.)*"$/.test(content)) return null;
  const text = content.slice(1, -1).replace(/\\(.)/g, "$1");
  return style.display === "inline" ? text : ` ${text} `;
}

/** The text a subtree contributes to a name, or null when that is not certain. */
function textOf(el: Element): string | null {
  const before = generated(el, "::before");
  const after = generated(el, "::after");
  if (before === null || after === null) return null;
  let out = before;
  for (const node of el.shadowRoot ? el.shadowRoot.childNodes : el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue ?? "";
      continue;
    }
    if (!(node instanceof Element) || isHidden(node)) continue;
    const tag = node.tagName.toLowerCase();
    if (tag === "style" || tag === "script" || tag === "template") continue;
    if (tag === "br") {
      out += " ";
      continue;
    }
    // Controls and slots inside a name have rules of their own.
    if (["input", "textarea", "select", "slot", "iframe"].includes(tag)) return null;
    const label = node.getAttribute("aria-label");
    const own =
      label !== null && squash(label)
        ? label
        : tag === "img"
          ? (node.getAttribute("alt") ?? "")
          : tag === "svg"
            ? (node.querySelector(":scope > title")?.textContent ?? "")
            : textOf(node);
    if (own === null) return null;
    out += getComputedStyle(node).display === "inline" ? own : ` ${own} `;
  }
  return out + after;
}

/**
 * The accessible name of a control, as Playwright computes it, or null when this simplified
 * version of the algorithm cannot be sure of it.
 */
export function accessibleName(el: Element): string | null {
  const labelledBy = el.getAttribute("aria-labelledby");
  if (labelledBy !== null && labelledBy.trim()) {
    const root = el.getRootNode() as Document | ShadowRoot;
    const parts: string[] = [];
    for (const id of labelledBy.trim().split(/\s+/)) {
      const label = root.getElementById(id);
      if (!label || label.hasAttribute("aria-label")) return null;
      const text = textOf(label);
      if (text === null) return null;
      parts.push(text);
    }
    return squash(parts.join(" "));
  }
  const ariaLabel = squash(el.getAttribute("aria-label") ?? "");
  if (ariaLabel) return ariaLabel;
  if (el instanceof HTMLInputElement && ["button", "submit", "reset"].includes(el.type)) {
    if (el.labels?.length) return null;
    return (
      squash(el.value) || (el.type === "submit" ? "Submit" : el.type === "reset" ? "Reset" : "")
    );
  }
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    const labels = Array.from(el.labels ?? []);
    if (labels.length) {
      const parts: string[] = [];
      for (const label of labels) {
        if (label.hasAttribute("aria-label")) return null;
        // The control itself may sit inside its label: its own content is not part of the name.
        const clone = labelText(label, el);
        if (clone === null) return null;
        parts.push(clone);
      }
      return squash(parts.join(" "));
    }
    const fallback = el.getAttribute("title") ?? el.getAttribute("placeholder") ?? "";
    return squash(fallback);
  }
  const text = NAMED_BY_CONTENT.has(roleOf(el) ?? "") ? textOf(el) : "";
  return text === null ? null : squash(text) || squash(el.getAttribute("title") ?? "");
}

/** Text of a `<label>` without the control it wraps. */
function labelText(label: Element, control: Element): string | null {
  if (!label.contains(control)) return textOf(label);
  let out = "";
  for (const node of label.childNodes) {
    if (node === control) continue;
    if (node.nodeType === Node.TEXT_NODE) out += node.nodeValue ?? "";
    else if (node instanceof Element && !isHidden(node)) {
      const text = node.contains(control) ? labelText(node, control) : textOf(node);
      if (text === null) return null;
      out += getComputedStyle(node).display === "inline" ? text : ` ${text} `;
    }
  }
  return out;
}

const quoted = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;

interface Candidate {
  selector: string;
  confidence: RecordedSelector["confidence"];
  matches(scope: Scope): Element[];
}

const css = (selector: string, confidence: Candidate["confidence"]): Candidate => ({
  selector,
  confidence,
  matches: (scope) => matching(selector, scope),
});

/** Ways to address an element by what it is, best first. */
function candidates(el: Element, options: IdentityOptions): Candidate[] {
  const out: Candidate[] = [];
  const attribute = (name: string, prefix: string, confidence: Candidate["confidence"]) => {
    const value = el.getAttribute(name);
    if (value && value.length <= 200 && !/[\n\r]/.test(value))
      out.push(css(`${prefix}[${name}="${cssAttrValue(value)}"]`, confidence));
  };
  attribute(options.motionprIdAttribute, "", "high");
  attribute(options.testIdAttribute, "", "high");
  const role = roleOf(el);
  const name = role && !isExcluded(el) ? accessibleName(el) : null;
  if (role && name && name.length <= MAX_NAME)
    out.push({
      selector: `role=${role}[name=${quoted(name)}]`,
      confidence: "high",
      matches: (scope) =>
        trees(scope)
          .flatMap((tree) => Array.from(tree.querySelectorAll("*")))
          .filter((other) => {
            if (roleOf(other) !== role || isExcluded(other)) return false;
            const theirs = accessibleName(other);
            if (theirs !== null) return theirs === name;
            // A name this cannot be sure of counts as the same when the text is.
            return bare(other.textContent ?? "") === bare(name);
          }),
    });
  const tag = el.tagName.toLowerCase();
  if (el.id && !isLikelyGeneratedId(el.id)) out.push(css(`#${CSS.escape(el.id)}`, "medium"));
  attribute("name", tag, "medium");
  attribute("placeholder", tag, "medium");
  attribute("aria-label", tag, "medium");
  const value = el.getAttribute("value");
  const group = el.getAttribute("name");
  if (group && value && /^(radio|checkbox)$/.test(el.getAttribute("type") ?? ""))
    out.push(
      css(`${tag}[name="${cssAttrValue(group)}"][value="${cssAttrValue(value)}"]`, "medium"),
    );
  if (el instanceof HTMLLabelElement && el.control) {
    // The label of a control drawn by other elements: by the control it belongs to.
    attribute("for", tag, "medium");
    if (el.contains(el.control))
      for (const inner of candidates(el.control, options))
        if (!inner.selector.startsWith("role="))
          out.push(css(`label:has(${inner.selector})`, "medium"));
  }
  if (tag === "input" && (el as HTMLInputElement).type === "password")
    out.push(css('input[type="password"]', "medium"));
  const href = tag === "a" ? el.getAttribute("href") : null;
  if (href && !/[?#]./.test(href)) attribute("href", tag, "medium");
  return out;
}

/** The single selector of an element in `scope` (everything, or inside one shadow host). */
function within(el: Element, list: Candidate[], scope: Scope): Candidate | null {
  return (
    list.find((c) => {
      const found = c.matches(scope);
      return found.length === 1 && found[0] === el;
    }) ?? null
  );
}

const parentOf = (el: Element): Element | null =>
  el.parentElement ?? (el.getRootNode() instanceof ShadowRoot ? hostOf(el) : null);
const hostOf = (el: Element) => (el.getRootNode() as ShadowRoot).host;

/** The element's place among its siblings, all the way up: always one element. */
function positionOf(el: Element): string {
  const parts: string[] = [];
  const root = el.getRootNode();
  const top = root instanceof ShadowRoot ? null : el.ownerDocument.body;
  for (let at: Element | null = el; at && at !== top; at = at.parentElement) {
    const tag = at.tagName.toLowerCase();
    const same = Array.from((at.parentNode as ParentNode | null)?.children ?? []).filter(
      (c) => c.tagName === (at as Element).tagName,
    );
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(at) + 1})` : tag);
  }
  return `${top ? "body" : ":scope"} > ${parts.join(" > ")}`;
}

/** The selector a recorded step uses for an element. */
export function selectorFor(el: Element, options: IdentityOptions): RecordedSelector {
  const doc = el.ownerDocument;
  if (el === doc.documentElement) return { selector: "html", confidence: "high" };
  if (el === doc.body) return { selector: "body", confidence: "high" };
  const own = candidates(el, options);
  const direct = within(el, own, doc);
  if (direct) return { selector: direct.selector, confidence: direct.confidence };

  // Repeated in the page (a button in every card): inside the nearest ancestor that is not.
  if (own.length) {
    for (let p = parentOf(el); p && p !== doc.body && p !== doc.documentElement; p = parentOf(p)) {
      const inner = within(el, own, p);
      const outer = inner && within(p, candidates(p, options), doc);
      if (inner && outer)
        return {
          selector: `${outer.selector}${SHADOW_SEPARATOR}${inner.selector}`,
          confidence: outer.confidence === "medium" ? "medium" : inner.confidence,
        };
    }
    const best = own[0]!;
    const all = best.matches(doc);
    const index = all.indexOf(el);
    if (index !== -1 && best.confidence === "high" && !best.selector.startsWith("role="))
      return { selector: `${best.selector}${SHADOW_SEPARATOR}nth=${index}`, confidence: "low" };
  }
  const root = el.getRootNode();
  if (root instanceof ShadowRoot)
    return {
      selector: `${selectorFor(root.host, options).selector}${SHADOW_SEPARATOR}${positionOf(el)}`,
      confidence: "low",
    };
  const { selector } = identifyElement(el, null, options);
  const unique = matching(selector, doc).length === 1;
  return { selector: unique ? selector : positionOf(el), confidence: "low" };
}

/** What to call an element in a checkpoint label; never text someone typed. */
export function nameOf(el: Element, options: IdentityOptions): string | null {
  // Password fields have no role, but they have a label; no field is named by what it contains.
  const named = roleOf(el) !== null || el instanceof HTMLInputElement;
  const name = named ? accessibleName(el) : squash(el.getAttribute("aria-label") ?? "");
  if (name) return name.slice(0, MAX_NAME);
  return (
    el.getAttribute(options.motionprIdAttribute) ??
    el.getAttribute(options.testIdAttribute) ??
    (el.id && !isLikelyGeneratedId(el.id) ? el.id : null) ??
    el.getAttribute("name") ??
    null
  );
}
