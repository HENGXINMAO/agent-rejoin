# Agent Rejoin

**Find the first reconnect that duplicates text or damages a tool call.** Feed an agent recording to a Node.js replay server, cut the connection at any event and watch two chat views recover. The CLI checks your own state reducer against every old frame at every prefix.

![A real SSE reconnect duplicates words on the left while the cursor-aware client keeps a single copy on the right](preview.png)

## Try the recording

Use Node.js 24. There are no npm dependencies or model calls.

```sh
git clone https://github.com/HENGXINMAO/agent-rejoin.git
cd agent-rejoin
node --test
node server.mjs
```

Open [the replay desk](http://127.0.0.1:4280). The default run disconnects after event 5 and the server repeats events 4 and 5 when the browser reconnects. The left view appends “departures from” twice. The right view discards the overlap. Change the cut to **10** and repeat **2** events to see a JSON argument break mid-call. Set the overlap to **None** to compare both views with exact suffix delivery.

**Show matrix** reveals which old frames change the append-only state. A row denotes the last accepted sequence number. A column denotes the single frame being tested. Select a cell to replay a suffix starting at that column. The terminal row is diagnostic because the browser closes the stream on a terminal event.

## Test your own reducer

```sh
node audit.mjs train.ndjson
node audit.mjs train.ndjson --append-only
node audit.mjs train.ndjson ./projection.mjs
```

The second command is intentionally faulty and exits with status 1. In this fictional 21-event recording, 134 of the 231 redelivery checks change the append-only state. The first failure occurs after event 3 when event 3 is repeated. The JSON pointer is `/blocks/0/text`. The cursor-aware example passes all 231.

Pass a trusted local ES module as the second argument. The CLI imports it as ordinary Node code. Here is a minimal example that counts text characters without double-counting a replay.

```js
export const initial = () => ({ run: null, last: 0, characters: 0 });

export function step(state, { run, seq, event }) {
  if (state.run !== null && state.run !== run) throw Error("wrong run");
  if (seq <= state.last) return state;
  if (seq !== state.last + 1) throw Error("missing frame");
  const added = event.type === "TEXT_MESSAGE_CONTENT" ? [...event.delta].length : 0;
  return { run, last: seq, characters: state.characters + added };
}
```

Both functions must be synchronous and deterministic. Include all state in the JSON-serializable return value. The test harness gives each retry a separate copy. Keep network requests, analytics, tool execution and other effects out of the adapter.

| Exit | Meaning |
| --- | --- |
| 0 | All redeliveries preserved state |
| 1 | At least one redelivery changed state or threw |
| 2 | Invalid recording, invalid adapter or failure on the uninterrupted path |

The report includes the first failure and the offending sequence numbers for each prefix. It omits frame bodies. A custom reducer can still put sensitive values in object keys or error messages.

## Why single-frame checks work

After each clean prefix of length **k**, the CLI calls the reducer separately with each of the **k** previously accepted frames. If every such step leaves the full state unchanged, any sequence of those same frames also leaves that state unchanged, by induction. A subsequent fresh event therefore begins from the clean prefix state. This argument requires a deterministic reducer with no hidden mutable state.

The check covers retained-state redelivery. It cannot detect missing application behavior in the clean path. For example, a reducer that ignores every event passes this test. Keep ordinary transcript assertions alongside it. The work is quadratic in frame count, plus the cost of cloning and comparing the state.

## Wire behavior

The server reads one immutable recording at startup. Supply a filename with `node server.mjs path/to/run.ndjson` or change the port with the `PORT` environment variable. The command binds to loopback. Use synthetic or sanitized recordings on a trusted development machine.

- `GET /stream?cut=5&overlap=2` serves real Server-Sent Events. Each data field contains a local `{run, seq, event}` envelope. Sequence numbers start at one.
- The first connection ends at the cut. Native `EventSource` retries with `Last-Event-ID: platform-demo:5`. The server sends the chosen overlap, then fresh events. Old deliveries omit the SSE id field so an interrupted replay cannot move the browser's cursor backwards.
- A cursor at the end returns HTTP 204. Foreign, malformed or future cursors return 400. The sample client rejects gaps and mismatched run IDs. Run IDs must identify immutable event streams.
- `GET /meta` returns event types and run ID. `GET /audit` runs and caches the two bundled reducer checks. Custom adapters run only through the CLI.

## Recording contract

Use one JSON object per nonempty line. The supported [AG-UI event](https://docs.ag-ui.com/concepts/events) subset consists of `RUN_STARTED`, assistant `TEXT_MESSAGE_START/CONTENT/END`, `TOOL_CALL_START/ARGS/END/RESULT`, and a terminal `RUN_FINISHED` or `RUN_ERROR`. See [train.ndjson](train.ndjson) for exact fields. The run ID must use 1–100 ASCII letters, digits, hyphens or underscores. Inputs are limited to 2–200 events and 512 KiB. JavaScript number semantics apply.

For a completed run, `RUN_FINISHED` accepts both an omitted `outcome` and an explicit `"outcome":{"type":"success"}`. An optional `result` stays on the event for custom reducers. An interrupt pauses the run, so the lab rejects it as an unsupported outcome.

This is a fault-injection lab with a custom transport envelope. It does not implement full AG-UI transport negotiation, snapshots, interrupts or durable agent execution. The desk renders recorded tool calls as text. It never dispatches them. Use short fixtures since large intermediate states can make the in-process audit expensive.

Motivated by public reports on [SSE cursor preservation](https://github.com/ag-ui-protocol/ag-ui/issues/1852), [duplicate text after reconnect](https://github.com/vercel/ai/issues/22288) and [passive tool replay](https://github.com/CopilotKit/CopilotKit/issues/6101).

[MIT license](LICENSE)
