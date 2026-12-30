import { isDeepStrictEqual } from "node:util";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readTrace } from "./trace.mjs";
import { initial, step, appendOnly } from "./projection.mjs";

function checkJSON(s) {
  let copy;
  try {
    copy = JSON.parse(JSON.stringify(s));
  } catch {
    throw Error("Reducer must return JSON data");
  }
  if (!isDeepStrictEqual(s, copy))
    throw Error("Reducer state must round-trip through JSON");
  return copy;
}

function difference(a, b) {
  if (a === b) return "";
  if (
    !a ||
    !b ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return "";
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const ptr = "/" + k.replaceAll("~", "~0").replaceAll("/", "~1");
    if (!Object.hasOwn(a, k) || !Object.hasOwn(b, k)) return ptr;
    if (!isDeepStrictEqual(a[k], b[k])) return ptr + difference(a[k], b[k]);
  }
  return "";
}

// For a deterministic reducer with all state explicit, invariance to EACH
// prior frame at a given prefix implies invariance to any string of them.
export function audit(frames, reducer = { initial, step }) {
  if (
    typeof reducer.initial !== "function" ||
    typeof reducer.step !== "function"
  )
    throw Error("Expected exports initial() and step(state, frame)");
  let s = checkJSON(reducer.initial()),
    checks = 0,
    failures = 0,
    first = null;
  const rows = [];
  for (const frame of frames) {
    s = checkJSON(reducer.step(s, structuredClone(frame)));
    const broken = [];
    for (let k = 1; k <= frame.seq; k++) {
      checks++;
      let result;
      try {
        const next = reducer.step(
          structuredClone(s),
          structuredClone(frames[k - 1]),
        );
        if (isDeepStrictEqual(s, next)) continue;
        result = { reason: "changed", pointer: difference(s, checkJSON(next)) };
      } catch {
        result = { reason: "reducer_error" };
      }
      failures++;
      broken.push(k);
      first ??= {
        after: frame.seq,
        repeated: k,
        event: frames[k - 1].event.type,
        ...result,
      };
    }
    if (broken.length) rows.push({ after: frame.seq, broken });
  }
  return { events: frames.length, checks, failures, first, rows };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const [file, adapter, ...extra] = process.argv.slice(2);
    if (!file || extra.length)
      throw Error(
        "Usage: node audit.mjs run.ndjson [--append-only | ./adapter.mjs]",
      );
    const frames = readTrace(readFileSync(file, "utf8"));
    const reducer =
      adapter === "--append-only"
        ? { initial, step: appendOnly }
        : adapter
          ? await import(pathToFileURL(resolve(adapter)).href)
          : { initial, step };
    const report = audit(frames, reducer);
    console.log(JSON.stringify(report));
    process.exitCode = report.failures ? 1 : 0;
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
  }
}
