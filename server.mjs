import { audit } from "./audit.mjs";
import { initial, appendOnly, step } from "./projection.mjs";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { cursor, readTrace, resumeAt } from "./trace.mjs";

const sample = new URL("./train.ndjson", import.meta.url);
const files = new Map([
  ["/", "index.html"],
  ["/desk.css", "desk.css"],
  ["/desk.mjs", "desk.mjs"],
  ["/projection.mjs", "projection.mjs"],
]);
const types = { html: "text/html", mjs: "text/javascript", css: "text/css" };

function param(query, key, limit) {
  const s = query.get(key) ?? "0";
  if (
    !/^(0|[1-9]\d*)$/.test(s) ||
    Number(s) > limit ||
    query.getAll(key).length > 1
  )
    throw new Error("Invalid " + key);
  return Number(s);
}

// A connection serves an immutable recorded run. No agent POST or tool handler.
export function createLab(
  text = readFileSync(sample, "utf8"),
  { interval = 270, retry = 850 } = {},
) {
  const frames = readTrace(text);
  const run = frames[0].run;
  let report;
  return createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store, no-transform");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    function reply(code, body = "", mime = "text/plain") {
      res.writeHead(code, { "Content-Type": mime + "; charset=utf-8" });
      res.end(body);
    }
    if (req.method !== "GET") return reply(405);
    let path, query;
    try {
      const url = new URL(req.url, "http://localhost");
      path = url.pathname;
      query = url.searchParams;
    } catch {
      return reply(400);
    }
    if (files.has(path)) {
      const file = files.get(path);
      return reply(
        200,
        readFileSync(new URL(file, import.meta.url)),
        types[file.split(".").at(-1)],
      );
    }
    if (path === "/meta")
      return reply(
        200,
        JSON.stringify({ run, types: frames.map((f) => f.event.type) }),
        "application/json",
      );
    if (path === "/audit") {
      report ??= JSON.stringify({
        baseline: audit(frames, { initial, step: appendOnly }),
        checked: audit(frames, { initial, step }),
      });
      return reply(200, report, "application/json");
    }
    if (path !== "/stream") return reply(404);
    let after, cut, overlap;
    try {
      after = resumeAt(frames, req.headers["last-event-id"]);
      cut = param(query, "cut", frames.length - 1);
      overlap = param(query, "overlap", frames.length);
    } catch (err) {
      return reply(400, err.message);
    }
    if (after === frames.length) return reply(204);
    // Only the initial response is intentionally interrupted. Omit the SSE id
    // for old deliveries so a second disconnect cannot roll back the cursor.
    const stop = !after && cut ? cut : frames.length;
    let pos = Math.max(0, after - overlap);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: " + retry + "\n\n");
    let timer;
    const schedule = () => {
      timer = setTimeout(send, interval);
    };
    function send() {
      if (res.destroyed) return;
      const frame = frames[pos++];
      const prefix =
        frame.seq > after ? "id: " + cursor(run, frame.seq) + "\n" : "";
      const ready = res.write(
        prefix + "data: " + JSON.stringify(frame) + "\n\n",
      );
      if (pos === stop) {
        res.end();
        return;
      }
      if (ready) schedule();
      else res.once("drain", schedule);
    }
    res.on("close", () => {
      clearTimeout(timer);
      res.off("drain", schedule);
    });
    send();
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const port = Number(process.env.PORT || 4280);
  const server = createLab(readFileSync(process.argv[2] || sample, "utf8"));
  server.listen(port, "127.0.0.1", () =>
    console.log("Replay desk: http://127.0.0.1:" + server.address().port),
  );
}
