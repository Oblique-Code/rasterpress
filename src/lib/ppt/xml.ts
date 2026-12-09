/**
 * Namespace-agnostic XML helpers.
 *
 * OOXML element names are unambiguous inside a given context, so we match on
 * the local part of the qualified name. That keeps the code working both with
 * the browser's DOMParser and with the tiny DOM shim used by the node test
 * harness.
 */

export interface XmlNode {
  nodeName: string;
  nodeType: number;
  childNodes: ArrayLike<XmlNode>;
  attributes?: ArrayLike<{ name: string; value: string }>;
  textContent?: string | null;
}

export const ELEMENT_NODE = 1;
export const TEXT_NODE = 3;

export function parseXml(text: string): Document {
  const DP = (globalThis as { DOMParser?: new () => DOMParser }).DOMParser;
  if (!DP) throw new Error("DOMParser is not available in this environment");
  const doc = new DP().parseFromString(text, "application/xml");
  const err = doc.getElementsByTagName("parsererror");
  if (err && err.length) throw new Error("Malformed XML part");
  return doc;
}

export function localOf(node: XmlNode | null | undefined): string {
  if (!node) return "";
  const n = node.nodeName || "";
  const i = n.indexOf(":");
  return i >= 0 ? n.slice(i + 1) : n;
}

export function childNodes(el: XmlNode | null | undefined): XmlNode[] {
  if (!el || !el.childNodes) return [];
  return Array.from(el.childNodes as ArrayLike<XmlNode>);
}

export function kids(el: XmlNode | null | undefined, local?: string): Element[] {
  return childNodes(el)
    .filter((c) => c.nodeType === ELEMENT_NODE && (!local || localOf(c) === local)) as Element[];
}

export function kid(el: XmlNode | null | undefined, local: string): Element | null {
  return kids(el, local)[0] ?? null;
}

/** attribute lookup that ignores the namespace prefix */
export function attr(el: XmlNode | null | undefined, name: string): string | null {
  if (!el || !el.attributes) return null;
  const direct = (el as Element).getAttribute?.(name);
  if (direct != null) return direct;
  for (let i = 0; i < el.attributes.length; i++) {
    const a = el.attributes[i];
    const n = a.name || "";
    const local = n.includes(":") ? n.slice(n.indexOf(":") + 1) : n;
    if (local === name) return a.value;
  }
  return null;
}

export function attrNum(
  el: XmlNode | null | undefined,
  name: string,
  def = 0,
): number {
  const v = attr(el, name);
  if (v == null) return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

export function attrBool(el: XmlNode | null | undefined, name: string, def = false): boolean {
  const v = attr(el, name);
  if (v == null) return def;
  return v === "1" || v === "true" || v === "on";
}

export function text(el: XmlNode | null | undefined): string {
  if (!el) return "";
  if (typeof el.textContent === "string") return el.textContent;
  return childNodes(el)
    .filter((c) => c.nodeType === TEXT_NODE)
    .map((c) => (c as unknown as { data?: string }).data ?? "")
    .join("");
}
