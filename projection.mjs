// Pure client reducer. Frames use a local {run, seq, event} envelope.
export const initial = () => ({ run: null, seq: 0, phase: "idle", blocks: [] });

function need(ok, why) {
  if (!ok) throw new Error(why);
}

function update(previous, frame, checked) {
  const { run, seq, event: e } = frame;
  need(
    typeof run === "string" &&
      run.length > 0 &&
      Number.isSafeInteger(seq) &&
      seq >= 1,
    "Invalid cursor",
  );
  need(previous.run === null || previous.run === run, "Different run");
  if (checked && seq <= previous.seq) return previous;
  need(seq <= previous.seq + 1, "Sequence gap");
  const duplicate = seq <= previous.seq;
  need(
    duplicate || !["finished", "failed"].includes(previous.phase),
    "Run already ended",
  );
  need(typeof e?.type === "string", "Event type missing");
  const s = structuredClone(previous);
  s.run = run;
  s.seq = Math.max(s.seq, seq);
  if (seq === 1) {
    need(
      e.type === "RUN_STARTED" &&
        e.runId === run &&
        typeof e.threadId === "string" &&
        e.threadId,
      "Expected RUN_STARTED",
    );
    if (!duplicate) {
      s.phase = "live";
      s.thread = e.threadId;
    }
    return s;
  }
  const tool = e.type.startsWith("TOOL_CALL_");
  const id = tool ? e.toolCallId : e.messageId;
  const nonempty = (v) => typeof v === "string" && v.length > 0;
  const block = s.blocks.find(
    (b) => b.kind === (tool ? "tool" : "text") && b.id === id,
  );
  switch (e.type) {
    case "TEXT_MESSAGE_START":
    case "TOOL_CALL_START":
      if (duplicate) break;
      need(nonempty(id) && !block, "Invalid or reused block ID");
      if (tool) need(nonempty(e.toolCallName), "Missing tool name");
      else need(e.role === "assistant", "Only assistant messages supported");
      s.blocks.push({
        kind: tool ? "tool" : "text",
        id,
        label: tool ? e.toolCallName : "Assistant",
        text: "",
        closed: false,
      });
      break;
    case "TEXT_MESSAGE_CONTENT":
    case "TOOL_CALL_ARGS":
      need(
        block && (duplicate || !block.closed) && nonempty(e.delta),
        "Unexpected delta",
      );
      block.text += e.delta;
      break;
    case "TEXT_MESSAGE_END":
    case "TOOL_CALL_END":
      need(block && (duplicate || !block.closed), "Unexpected block end");
      block.closed = true;
      break;
    case "TOOL_CALL_RESULT":
      need(
        block?.closed &&
          (duplicate || !Object.hasOwn(block, "result")) &&
          typeof e.content === "string",
        "Unexpected tool result",
      );
      block.result = e.content;
      break;
    case "RUN_FINISHED":
      need(e.runId === run && e.threadId === s.thread, "Unexpected finish");
      need(
        e.outcome === undefined || e.outcome?.type === "success",
        "Unsupported run outcome",
      );
      need(
        s.blocks.every((b) => b.closed),
        "Open block at finish",
      );
      s.phase = "finished";
      break;
    case "RUN_ERROR":
      need(nonempty(e.message), "Error message missing");
      s.phase = "failed";
      s.error = e.message;
      break;
    default:
      throw new Error("Unsupported event");
  }
  return s;
}

export function step(state, frame) {
  return update(state, frame, true);
}

// Deliberately faulty baseline for illustrating a retained-state reconnect.
export function appendOnly(state, frame) {
  return update(state, frame, false);
}
