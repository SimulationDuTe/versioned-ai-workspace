import { CanonicalizationError } from '../domain/errors.js';

/**
 * RFC 8785 (JCS - JSON Canonicalization Scheme) serializer.
 * - Object keys sorted strictly by UTF-16 code units (Section 3.2.3).
 * - Undefined object properties omitted; undefined/function/symbol in arrays rejected.
 * - Non-finite numbers (NaN, +/-Infinity) rejected; -0 normalized to 0.
 * - ECMAScript JSON.stringify number and string escaping (Section 3.2.2).
 * - No insignificant whitespace.
 */
export function canonicalizeJcs(value: unknown): string {
  return serializeValue(value, '$');
}

function compareUtf16CodeUnits(a: string, b: string): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = a.charCodeAt(i) - b.charCodeAt(i);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function serializeValue(value: unknown, path: string): string {
  if (value === null) {
    return 'null';
  }
  const t = typeof value;
  if (t === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (t === 'number') {
    const n = value as number;
    if (!Number.isFinite(n)) {
      throw new CanonicalizationError(`Non-finite number at ${path} is not valid in RFC 8785 JCS`);
    }
    if (Object.is(n, -0)) {
      return '0';
    }
    return JSON.stringify(n);
  }
  if (t === 'string') {
    return JSON.stringify(value);
  }
  if (t === 'undefined' || t === 'function' || t === 'symbol' || t === 'bigint') {
    throw new CanonicalizationError(`Unsupported value type "${t}" at ${path} for RFC 8785 JCS`);
  }
  if (Array.isArray(value)) {
    const items = value.map((item, idx) => serializeValue(item, `${path}[${idx}]`));
    return `[${items.join(',')}]`;
  }
  if (value instanceof Date) {
    throw new CanonicalizationError(
      `Date instance at ${path} must be serialized as ISO-8601 string before JCS canonicalization`,
    );
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort(compareUtf16CodeUnits);

  const pairs: string[] = [];
  for (const key of keys) {
    const propVal = obj[key];
    pairs.push(`${JSON.stringify(key)}:${serializeValue(propVal, `${path}.${key}`)}`);
  }
  return `{${pairs.join(',')}}`;
}
