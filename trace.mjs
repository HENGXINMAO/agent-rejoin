import { initial, step } from "./projection.mjs";

export function readTrace(text) {
  if (typeof text !== "string" || Buffer.byteLength(text) > 512 * 1024)
    throw new Error("Trace must fit in 512 KiB");
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim());
  if (lines.length < 2 || lines.length > 200)
    throw new Error("Expected 2 to 200 events");
  let state = initial();
  const frames = lines.map((line, i) => {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      throw new Error("Invalid JSON at event " + (i + 1));
    }
    const run = i ? state.run : event?.runId;
    if (typeof run !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(run))
      throw new Error("Invalid run ID");
    const frame = { run, seq: i + 1, event };
    try {
      state = step(state, frame);
    } catch (err) {
      throw new Error("Event " + (i + 1) + ": " + err.message);
    }
    return frame;
  });
  if (!["finished", "failed"].includes(state.phase))
    throw new Error("Missing terminal event");
  return frames;
}

export function cursor(run, seq) {
  return run + ":" + seq;
}

export function resumeAt(frames, header) {
  if (header === undefined) return 0;
  const m = /^([A-Za-z0-9_-]{1,100}):([1-9]\d*)$/.exec(header);
  if (!m || m[1] !== frames[0].run || Number(m[2]) > frames.length)
    throw new Error("Invalid Last-Event-ID");
  return Number(m[2]);
}
