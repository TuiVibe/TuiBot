import type { JsonObject } from "./html.ts";

export function isObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Return the balanced JSON object starting at `start` (`{`), honoring strings/escapes. */
export function balancedObject(text: string, start: number): string | null {
  if (text[start] !== "{") return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") inString = true;
    else if (char === "{") depth++;
    else if (char === "}") {
      depth--;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

/** Decode a JSON string literal starting at the opening quote without copying the whole HTML. */
export function jsonStringLiteral(text: string, quotePosition: number): { value: string; end: number } | null {
  if (text[quotePosition] !== "\"") return null;
  let index = quotePosition + 1;
  while (index < text.length) {
    const char = text[index]!;
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "\"") {
      try {
        const value = JSON.parse(text.slice(quotePosition, index + 1)) as unknown;
        return typeof value === "string" ? { value, end: index + 1 } : null;
      } catch {
        return null;
      }
    }
    index++;
  }
  return null;
}

export function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}
