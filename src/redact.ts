/**
 * Removes personal data and secrets before anything leaves the server
 * (including before evidence is sent to an LLM for the writeup).
 */

const SENSITIVE_KEY =
  /pass(word)?|secret|token|api[-_]?key|authorization|cookie|session[-_]?id|card[-_]?number|cvv|cvc|ssn/i;

const PATTERNS: Array<[RegExp, string]> = [
  // API keys / tokens first so they are not partially matched by later rules
  [/\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_API_KEY]"],
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, "[REDACTED_GITHUB_TOKEN]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[REDACTED_GITHUB_TOKEN]"],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED_JWT]"],
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]"],
  // OS usernames inside file paths (stack traces)
  [/(\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^/\\\s]+/g, "$1[user]"],
];

// 13-19 digit card numbers, optionally separated by spaces or dashes.
// Luhn-checked so timestamps and order ids are left alone.
const CARD = /\b(?:\d[ -]?){12,18}\d\b/g;
const PHONE = /(?<![\d.])(?:\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g;

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

export function redactString(value: string): string {
  let out = value;
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  out = out.replace(CARD, (m) => (luhn(m.replace(/[ -]/g, "")) ? "[REDACTED_CARD]" : m));
  out = out.replace(PHONE, "[REDACTED_PHONE]");
  return out;
}

export function redact<T>(value: T, depth = 0): T {
  if (depth > 12) return "[TRUNCATED]" as unknown as T;
  if (typeof value === "string") return redactString(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) && v != null && v !== "" ? "[REDACTED]" : redact(v, depth + 1);
    }
    return out as T;
  }
  return value;
}

/** Keeps payloads small: long strings and big arrays are cut down. */
export function truncate<T>(value: T, maxString = 2000, maxArray = 25, depth = 0): T {
  if (depth > 8) return "[TRUNCATED]" as unknown as T;
  if (typeof value === "string") {
    return (value.length > maxString ? value.slice(0, maxString) + "…[truncated]" : value) as unknown as T;
  }
  if (Array.isArray(value)) {
    const items = value.slice(0, maxArray).map((v) => truncate(v, maxString, maxArray, depth + 1));
    if (value.length > maxArray) items.push(`…[${value.length - maxArray} more]`);
    return items as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = truncate(v, maxString, maxArray, depth + 1);
    }
    return out as T;
  }
  return value;
}
