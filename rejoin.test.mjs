import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { step, initial, appendOnly } from "./projection.mjs";
import { readTrace, cursor, resumeAt } from "./trace.mjs";
import { audit } from "./audit.mjs";
import { createLab } from "./server.mjs";

const raw = readFileSync(new URL("./train.ndjson", import.meta.url), "utf8");
const frames = readTrace(raw);
const final = frames.reduce(step, initial());
const encode = (events) => events.map((e) => JSON.stringify(e)).join("\n");

test("all prefix and redelivery pairs, including terminal state", () => {
  const a = audit(frames);
  assert.deepEqual(a, {
    events: 21,
    checks: 231,
    failures: 0,
    first: null,
    rows: [],
  });
  const b = audit(frames, { initial, step: appendOnly });
  assert.equal(b.failures, 134);
  assert.deepEqual(b.first, {
    after: 3,
    repeated: 3,
    event: "TEXT_MESSAGE_CONTENT",
    reason: "changed",
    pointer: "/blocks/0/text",
  });
});
test("every suffix of every prefix, then the rest, gives the clean transcript", () => {
  for (let end = 1; end <= frames.length; end++) {
    const before = frames.slice(0, end).reduce(step, initial());
    for (let start = 0; start <= end; start++) {
      const recovered = frames.slice(start, end).reduce(step, before);
      assert.strictEqual(recovered, before);
      assert.deepEqual(frames.slice(end).reduce(step, recovered), final);
    }
  }
});
test("equal content with distinct sequence numbers is legitimate", () => {
  const first = frames.slice(0, 3).reduce(step, initial());
  const repeated = { ...frames[2], seq: 4 };
  assert.equal(step(first, repeated).blocks[0].text, "Checking Checking ");
  assert.equal(first.blocks[0].text, "Checking ");
  assert.strictEqual(step(first, frames[2]), first);
});
test("a partial tool call survives repeated delivery", () => {
  const prefix = frames.slice(0, 10).reduce(step, initial());
  const good = frames.slice(8).reduce(step, prefix);
  const bad = frames.slice(8).reduce(appendOnly, prefix);
  assert.deepEqual(JSON.parse(good.blocks[1].text), {
    to: "York",
    after: "18:00",
  });
  assert.throws(() => JSON.parse(bad.blocks[1].text));
  assert.equal(good.blocks[1].result, bad.blocks[1].result);
});
test("future gaps and cross-run stale packets cannot silently merge", () => {
  const s = step(initial(), frames[0]);
  assert.throws(() => step(s, frames[2]), /gap/);
  assert.throws(() => step(s, { ...frames[0], run: "other" }), /Different run/);
  assert.throws(() => step(s, { ...frames[0], seq: 0 }), /cursor/);
  assert.throws(() => step(final, { ...frames[1], seq: 22 }), /ended/);
});
test("interleaved messages route by message ID", () => {
  const event = (type, messageId, extra = {}) => ({
    type,
    messageId,
    ...extra,
  });
  const input = [
    frames[0].event,
    ...["a", "b"].map((id) =>
      event("TEXT_MESSAGE_START", id, { role: "assistant" }),
    ),
    ...["b", "a"].map((id) => event("TEXT_MESSAGE_CONTENT", id, { delta: id })),
    ...["b", "a"].map((id) => event("TEXT_MESSAGE_END", id)),
    frames.at(-1).event,
  ];
  assert.deepEqual(
    readTrace(encode(input))
      .reduce(step, initial())
      .blocks.map((b) => b.text),
    ["a", "b"],
  );
});
test("bad input is rejected before serving", () => {
  const start = frames[0].event,
    finish = frames.at(-1).event;
  for (const text of [
    "",
    "{} \n{",
    raw + raw,
    raw.replace("platform-demo", "x/y"),
    raw.replace("TOOL_CALL_ARGS", "SOMETHING"),
    encode([start, frames[2].event, finish]),
    encode([start, frames[1].event, finish]),
    encode([start, frames[1].event]),
    encode([start, frames[13].event, finish]),
    " ".repeat(524289),
  ]) {
    assert.throws(() => readTrace(text));
  }
});
test("explicit success replays like a legacy finish and keeps the result", () => {
  const events = frames.map((frame) => frame.event);
  const finish = {
    ...events.at(-1),
    outcome: { type: "success" },
    result: { station: "York" },
  };
  const explicit = readTrace(encode([...events.slice(0, -1), finish]));
  assert.deepEqual(explicit.at(-1).event, finish);
  assert.deepEqual(explicit.reduce(step, initial()), final);
  assert.deepEqual(audit(explicit), audit(frames));
});
test("interrupts and malformed outcomes cannot count as success", () => {
  for (const outcome of [
    { type: "interrupt", interrupts: [{ id: "approval" }] },
    { type: "unknown" },
    {},
    null,
    false,
    0,
    "",
  ]) {
    const finish = { ...frames.at(-1).event, outcome };
    assert.throws(
      () => readTrace(encode([frames[0].event, finish])),
      /Event 2: Unsupported run outcome/,
    );
  }
});
test("recorded error is terminal even with unfinished output", () => {
  const s = readTrace(
    encode([
      frames[0].event,
      frames[1].event,
      { type: "RUN_ERROR", message: "partial" },
    ]),
  ).reduce(step, initial());
  assert.equal(s.phase, "failed");
  assert.equal(s.error, "partial");
});
test("custom mutating reducers are isolated and pointers are escaped", () => {
  const report = audit(frames, {
    initial: () => ({ "a/b~": 0 }),
    step: (s) => {
      s["a/b~"]++;
      return s;
    },
  });
  assert.equal(report.first.pointer, "/a~1b~0");
  assert.equal(report.failures, 231);
  assert.equal(report.rows.length, 21);
  const thrown = audit(frames, {
    initial: () => 0,
    step: (s, f) => {
      if (f.seq <= s) throw Error("duplicate");
      return f.seq;
    },
  });
  assert.equal(thrown.first.reason, "reducer_error");
  assert.throws(
    () => audit(frames, { initial: () => new Map(), step }),
    /JSON/,
  );
});
test("CLI distinguishes clean runs, violations and invalid input", () => {
  const run = (...args) =>
    spawnSync(process.execPath, ["audit.mjs", ...args], {
      cwd: fileURLToPath(new URL(".", import.meta.url)),
      encoding: "utf8",
    });
  assert.equal(run("train.ndjson", "./projection.mjs").status, 0);
  const broken = run("train.ndjson", "--append-only");
  assert.equal(broken.status, 1);
  assert.ok(!broken.stdout.includes("York"));
  assert.equal(run("train.ndjson", "./trace.mjs").status, 2);
  assert.equal(run().status, 2);
});
test("resume header is scoped and bounded", () => {
  assert.equal(resumeAt(frames, undefined), 0);
  assert.equal(resumeAt(frames, cursor("platform-demo", 7)), 7);
  for (const invalid of [
    "",
    "a:3",
    "platform-demo:0",
    "platform-demo:22",
    "platform-demo:03",
    "platform-demo:1e0",
    "platform-demo:-1",
  ])
    assert.throws(() => resumeAt(frames, invalid));
});

async function endpoint(t) {
  const server = createLab(raw, { interval: 1, retry: 10 });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return (path, after, method = "GET") =>
    fetch("http://127.0.0.1:" + server.address().port + path, {
      method,
      headers: after ? { "Last-Event-ID": after } : {},
    });
}
async function receive(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  const packets = (await response.text()).trim().split("\n\n").slice(1);
  return packets.map((packet) => ({
    id: packet.match(/^id: (.+)$/m)?.[1],
    frame: JSON.parse(packet.match(/^data: (.+)$/m)[1]),
  }));
}
test("HTTP stream cuts, reattaches and never rolls the SSE id backward", async (t) => {
  const get = await endpoint(t),
    route = "/stream?cut=10&overlap=2";
  const first = await receive(await get(route));
  assert.equal(first.length, 10);
  assert.equal(first.at(-1).id, "platform-demo:10");
  const tail = await receive(await get(route, first.at(-1).id));
  assert.deepEqual(
    tail.slice(0, 3).map((p) => p.id),
    [undefined, undefined, "platform-demo:11"],
  );
  const actual = [...first, ...tail]
    .map((p) => p.frame)
    .reduce(step, initial());
  assert.deepEqual(actual, final);
  assert.equal((await get(route, tail.at(-1).id)).status, 204);
});
test("multiple viewers have independent cursors and the default suffix is exact", async (t) => {
  const get = await endpoint(t);
  const data = await Promise.all(
    [2, 11, 19].map(async (n) =>
      (await receive(await get("/stream", "platform-demo:" + n))).map(
        (p) => p.frame,
      ),
    ),
  );
  for (const [i, n] of [2, 11, 19].entries())
    assert.deepEqual(data[i], frames.slice(n));
});
test("backend routes validate options and expose only intended assets", async (t) => {
  const get = await endpoint(t);
  for (const p of ["?cut=21", "?overlap=-1", "?cut=1&cut=2", "?cut=1.1"])
    assert.equal((await get("/stream" + p)).status, 400);
  assert.equal((await get("/stream", "another:1")).status, 400);
  assert.equal((await get("/stream", null, "POST")).status, 405);
  assert.equal((await get("/server.mjs")).status, 404);
  assert.equal((await (await get("/meta")).json()).types.length, 21);
  assert.equal((await (await get("/audit")).json()).baseline.failures, 134);
});
