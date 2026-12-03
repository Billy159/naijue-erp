import { types as utilTypes } from "node:util";

export function safeStandard27CapacitySnapshot(value: unknown): unknown {
  let nodes = 0, rawBytes = 0;
  const add = (s: string) => {
    rawBytes += Buffer.byteLength(s);
    if (rawBytes > 16 * 1024 * 1024) throw TypeError("Bounded evidence required");
  };
  const visit = (v: unknown, depth: number): unknown => {
    if (++nodes > 50000 || depth > 32) throw TypeError("Bounded data evidence required");
    if (v === null || typeof v === "boolean") return v;
    if (typeof v === "string") { add(v); return v; }
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v !== "object" || utilTypes.isProxy(v)) throw TypeError("Data evidence required");
    const array = Array.isArray(v);
    if (!array && Object.getPrototypeOf(v) !== Object.prototype) throw TypeError("Plain evidence required");
    if (Object.getOwnPropertySymbols(v).length > 0) throw TypeError("String fields required");
    if (array) {
      const a = v as unknown[];
      return Array.from({ length: a.length }, (_, i) => {
        if (!Object.hasOwn(a, i)) throw TypeError("Own data required");
        return visit(a[i], depth + 1);
      });
    }
    const src = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(src)) {
      add(k);
      if (["__proto__", "prototype", "constructor"].includes(k)) throw TypeError("Safe field required");
      out[k] = visit(src[k], depth + 1);
    }
    return out;
  };
  const result = visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(result)) > 16 * 1024 * 1024) throw TypeError("Bounded evidence required");
  return result;
}
