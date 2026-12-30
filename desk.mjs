import { initial, step, appendOnly } from "./projection.mjs";

const $ = (id) => document.getElementById(id);
const node = (tag, text = "", cls = "") => {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = cls;
  return el;
};
let connection, meta, report;
const phase = (label, status = "") => {
  $("phase").textContent = label;
  $("light").className = status;
};
function stop() {
  connection?.close();
  connection = null;
}
function fail(error) {
  stop();
  phase("Stopped", "drop");
  $("error").textContent = error.message;
  $("error").hidden = false;
}
function render(id, state, correct) {
  const box = $(id);
  box.replaceChildren();
  if (!state.blocks.length) box.append(node("p", "Waiting for a message…"));
  for (const [i, b] of state.blocks.entries()) {
    const difference = correct && b.text !== correct.blocks[i]?.text;
    const row = node(
      "div",
      "",
      "entry" +
        (b.kind === "tool" ? " tool" : "") +
        (difference ? " wrong" : ""),
    );
    if (b.kind === "tool") {
      row.append(
        node("b", b.label + (b.closed ? "" : " …")),
        node("pre", b.text),
      );
      if ("result" in b) row.append(node("pre", "↳ " + b.result, "answer"));
    } else row.textContent = b.text + (b.closed ? "" : " ▍");
    box.append(row);
  }
  if (state.error) box.append(node("p", state.error));
}
function play() {
  stop();
  $("error").hidden = true;
  const cut = Number($("cut").value),
    overlap = Number($("overlap").value);
  const marks = meta.types.map((type, i) => {
    const dot = node("span", "", "" + (i + 1 === cut ? "cut" : ""));
    dot.title = i + 1 + " · " + type;
    return dot;
  });
  $("rail").replaceChildren(...marks);
  let good = initial(),
    bad = initial(),
    duplicates = 0,
    attempts = 0,
    opens = 0;
  const show = () => {
    render("safe", good);
    render("unsafe", bad, good);
    const wrong = good.blocks.filter(
      (b, i) => b.text !== bad.blocks[i]?.text,
    ).length;
    $("safeCount").textContent = duplicates + " ignored";
    $("safeCount").className = "flag good";
    $("unsafeCount").textContent = wrong
      ? wrong + " altered block" + (wrong === 1 ? "" : "s")
      : "Matches";
    $("unsafeCount").className = wrong ? "flag bad" : "flag";
    $("stats").textContent =
      good.seq + " / " + marks.length + " events · " + duplicates + " repeated";
    $("marker").textContent =
      "Cursor " + (good.seq ? good.run + ":" + good.seq : "—");
  };
  phase("Opening");
  show();
  const source = new EventSource("/stream?cut=" + cut + "&overlap=" + overlap);
  connection = source;
  source.onopen = () => {
    if (connection !== source) return;
    phase(opens++ ? "Reconnected" : "Streaming", "on");
  };
  source.onerror = () => {
    if (connection !== source) return;
    if (++attempts > 5 || source.readyState === EventSource.CLOSED)
      fail(Error("Stream unavailable. Check the recording and replay."));
    else phase("Reconnecting", "drop");
  };
  source.onmessage = ({ data }) => {
    if (connection !== source) return;
    try {
      const f = JSON.parse(data);
      if (f.run !== meta.run || f.seq > marks.length)
        throw Error("Unexpected run or cursor");
      const old = f.seq <= good.seq;
      good = step(good, f);
      bad = appendOnly(bad, f);
      if (old) duplicates++;
      marks[f.seq - 1].classList.add(old ? "repeated" : "passed");
      show();
      if (["finished", "failed"].includes(good.phase)) {
        stop();
        phase(
          good.phase === "finished" ? "Complete" : "Recorded run failed",
          good.phase === "finished" ? "on" : "drop",
        );
      }
    } catch (err) {
      fail(err);
    }
  };
}

function setCut(cut, overlap) {
  $("cut").value = String(cut);
  $("overlap").replaceChildren();
  for (let i = 0; i <= cut; i++) {
    $("overlap").add(
      new Option(
        i ? "Last " + i + (i === 1 ? " event" : " events") : "None",
        String(i),
      ),
    );
  }
  $("overlap").value = String(Math.min(cut, overlap));
  $("overlap").disabled = !cut;
}
function replayCell(after, repeated) {
  setCut(after, after - repeated + 1);
  play();
  $("controls").scrollIntoView({ block: "start" });
}
function matrix() {
  const table = $("cells");
  const errors = new Map(
    report.baseline.rows.map((r) => [r.after, new Set(r.broken)]),
  );
  const top = table.insertRow();
  top.append(node("th", "After"));
  for (let i = 1; i <= meta.types.length; i++) top.append(node("th", i));
  for (let i = 1; i <= meta.types.length; i++) {
    const row = table.insertRow();
    row.append(node("th", i));
    for (let j = 1; j <= i; j++) {
      const wrong = Boolean(errors.get(i)?.has(j));
      const b = node("button", "", wrong ? "bad" : "");
      b.title =
        "After " +
        i +
        ", repeat " +
        j +
        " · " +
        meta.types[j - 1] +
        (wrong ? " · changed" : " · unchanged");
      b.setAttribute("aria-label", b.title);
      b.disabled = i === meta.types.length;
      b.onclick = () => replayCell(i, j);
      row.insertCell().append(b);
    }
  }
}
async function json(path) {
  const r = await fetch(path);
  if (!r.ok) throw Error("Could not load " + path);
  return r.json();
}
async function boot() {
  meta = await json("/meta");
  $("run").textContent = meta.run;
  $("cut").add(new Option("No forced drop", "0"));
  meta.types.slice(0, -1).forEach((type, i) => {
    $("cut").add(
      new Option(
        "#" + (i + 1) + " · " + type.toLowerCase().replaceAll("_", " "),
        i + 1,
      ),
    );
  });
  const suggested = meta.types.findIndex(
    (t, i) => i >= 4 && t.endsWith("_CONTENT"),
  );
  setCut(suggested < 0 ? Math.min(3, meta.types.length - 1) : suggested + 1, 2);
  $("controls").onsubmit = (e) => {
    e.preventDefault();
    play();
  };
  $("cut").onchange = () => {
    setCut(Number($("cut").value), Number($("overlap").value) || 1);
    play();
  };
  $("overlap").onchange = play;
  $("play").disabled = false;
  play();
  report = await json("/audit");
  const { baseline, checked } = report;
  $("overview").textContent =
    baseline.failures +
    " of " +
    baseline.checks +
    " changed on append · " +
    checked.failures +
    " with cursor checks";
  const f = baseline.first;
  if (f) {
    $("witness").textContent =
      "First change after #" +
      f.after +
      " when #" +
      f.repeated +
      " repeats at " +
      f.pointer +
      ".";
    $("first").disabled = false;
    $("first").onclick = () => replayCell(f.after, f.repeated);
  } else
    $("witness").textContent = "No repeated frame changed the retained state.";
  $("inspect").disabled = false;
  $("inspect").onclick = () => {
    if (!$("cells").rows.length) matrix();
    const closed = ($("matrix").hidden = !$("matrix").hidden);
    $("inspect").textContent = closed ? "Show matrix" : "Hide matrix";
    $("inspect").setAttribute("aria-expanded", String(!closed));
  };
}
boot().catch(fail);
