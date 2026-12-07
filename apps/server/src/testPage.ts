// The page behind "Test in a web page": a built riv playing in a container
// whose size can be changed, beside everything the app around it could reach
// into. What it lists is read from the file as the web runtime loads it, not
// from the project, so it shows what a host would really find: the view
// model's properties, the state machine's inputs, and the events it reports.

export interface TestPageOptions {
  /** The .riv, as a name in the Build folder. */
  fileName: string;
  /** Where the page fetches it from. */
  fileUrl: string;
  /** The web runtime release to load. */
  runtime: string;
  /** The size the riv was authored at, which the container starts at. */
  width: number;
  height: number;
  /** Names of the project's scenes, offered as suggestions for the `scene` property. */
  scenes: string[];
  /** When the file was built, in milliseconds since the epoch. */
  built: number;
  /** Every built file, newest first, to switch between. */
  files: string[];
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
/** JSON that is safe inside a script element. */
const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

const STYLE = `
  :root {
    color-scheme: dark;
    --bg: #16171b; --panel: #1e2025; --line: #2e3138; --text: #e6e7ea; --muted: #8f949e;
    --field: #14151a; --accent: #3b8eea; --ok: #34d399; --warn: #fbbf24; --bad: #f87171;
    font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; background: var(--bg); color: var(--text); }
  body { display: grid; grid-template-columns: minmax(0, 1fr) 340px; grid-template-rows: auto minmax(0, 1fr); }
  header { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; padding: 6px 10px; background: var(--panel); border-bottom: 1px solid var(--line); }
  header h1 { margin: 0; font-size: 13px; font-weight: 600; }
  header label { display: inline-flex; align-items: center; gap: 5px; color: var(--muted); }
  input, select, button { font: inherit; color: var(--text); }
  input[type=number], input[type=text], select {
    height: 22px; padding: 0 6px; background: var(--field); border: 1px solid var(--line); border-radius: 3px; outline: none; min-width: 0;
  }
  input[type=number] { width: 64px; font-variant-numeric: tabular-nums; }
  input:focus-visible, select:focus-visible, button:focus-visible { border-color: var(--accent); outline: 1px solid var(--accent); }
  input[type=color] { width: 34px; height: 22px; padding: 0; background: var(--field); border: 1px solid var(--line); border-radius: 3px; }
  input[type=checkbox] { width: 14px; height: 14px; accent-color: var(--accent); margin: 0; }
  button { height: 22px; padding: 0 9px; background: #2b2e36; border: 1px solid var(--line); border-radius: 3px; cursor: pointer; }
  button:hover { background: #363a44; }
  .status { margin-left: auto; color: var(--muted); font-variant-numeric: tabular-nums; }
  .status.bad { color: var(--bad); }

  #stage { overflow: auto; padding: 24px; display: grid; place-items: start center; min-width: 0;
    background-image: linear-gradient(45deg, #1b1c21 25%, transparent 25%), linear-gradient(-45deg, #1b1c21 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #1b1c21 75%), linear-gradient(-45deg, transparent 75%, #1b1c21 75%);
    background-size: 20px 20px; background-position: 0 0, 0 10px, 10px -10px, -10px 0; }
  /* The container the riv sits in. Its corner drags, like a textarea's. */
  #container { position: relative; resize: both; overflow: hidden; min-width: 80px; min-height: 60px; flex: none;
    background: #000; outline: 1px solid var(--accent); box-shadow: 0 6px 30px #0008; }
  #container canvas { display: block; width: 100%; height: 100%; outline: none; }
  #container::after { content: ""; position: absolute; right: 0; bottom: 0; width: 14px; height: 14px; pointer-events: none;
    background: linear-gradient(135deg, transparent 50%, var(--accent) 50%); }
  .hint { color: var(--muted); padding-top: 10px; text-align: center; }

  aside { overflow: auto; background: var(--panel); border-left: 1px solid var(--line); }
  section { border-bottom: 1px solid var(--line); padding: 8px 10px 10px; }
  section h2 { margin: 0 0 6px; font-size: 12px; font-weight: 600; display: flex; align-items: baseline; gap: 6px; }
  section h2 small { font-weight: 400; color: var(--muted); }
  section h2 button { margin-left: auto; }
  .empty { color: var(--muted); margin: 0; }
  .row { display: grid; grid-template-columns: minmax(0, 1fr) 150px; align-items: center; gap: 8px; min-height: 26px; border-radius: 3px; }
  .row .name { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row .name small { font-family: system-ui, sans-serif; color: var(--muted); padding-left: 6px; }
  .row .control { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .row .control > input[type=text], .row .control > input[type=number], .row .control > select { flex: 1; width: auto; }
  .row .count { color: var(--muted); font-variant-numeric: tabular-nums; }
  .row.changed { animation: flash 0.7s ease-out; }
  @keyframes flash { from { background: #3b8eea55; } to { background: transparent; } }
  @media (prefers-reduced-motion: reduce) { .row.changed { animation: none; } }
  .group { margin: 4px 0 0 0; padding-left: 8px; border-left: 2px solid var(--line); }
  .group > .title { color: var(--muted); padding: 2px 0; }
  dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 10px; margin: 0; }
  dt { color: var(--muted); }
  dd { margin: 0; overflow-wrap: anywhere; }
  #log { margin: 0; padding: 0; list-style: none; max-height: 240px; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
  #log li { display: flex; gap: 8px; padding: 1px 0; }
  #log time { color: var(--muted); flex: none; }
  #log .in { color: var(--muted); }
  #log .out { color: var(--ok); }
  #log .bad { color: var(--bad); }
  @media (max-width: 800px) { body { grid-template-columns: 1fr; grid-template-rows: auto minmax(300px, 1fr) auto; } aside { border-left: 0; border-top: 1px solid var(--line); } }
`;

// The page's own script. It takes its settings from `window.TEST`.
const SCRIPT = String.raw`
  const { fileName, fileUrl, width, height, scenes, built } = window.TEST;
  const $ = (id) => document.getElementById(id);
  const container = $("container"), stage = $("stage"), status = $("status");
  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };
  let riv = null;
  let canvas = null;

  // ------------------------------------------------------------------ log
  const logList = $("log");
  function log(kind, text) {
    const time = new Date().toLocaleTimeString([], { hour12: false });
    logList.prepend(el("li", { className: kind }, el("time", { textContent: time }), el("span", { textContent: text })));
    while (logList.children.length > 200) logList.lastChild.remove();
  }
  $("clearLog").onclick = () => logList.replaceChildren();

  // ----------------------------------------------------------------- size
  const widthInput = $("width"), heightInput = $("height"), preset = $("preset");
  function setSize(w, h) {
    container.style.width = Math.max(80, Math.round(w)) + "px";
    container.style.height = Math.max(60, Math.round(h)) + "px";
  }
  function fillStage() {
    setSize(stage.clientWidth - 48, stage.clientHeight - 80);
  }
  widthInput.onchange = heightInput.onchange = () => {
    preset.value = "";
    setSize(Number(widthInput.value) || width, Number(heightInput.value) || height);
  };
  preset.onchange = () => {
    if (preset.value === "fill") fillStage();
    else if (preset.value) setSize(...preset.value.split("x").map(Number));
  };
  // Dragging the corner changes the size too, so the boxes follow the container.
  let surfaceQueued = false;
  new ResizeObserver(() => {
    const w = container.clientWidth, h = container.clientHeight;
    if (document.activeElement !== widthInput) widthInput.value = w;
    if (document.activeElement !== heightInput) heightInput.value = h;
    if (![...preset.options].some((o) => o.value === w + "x" + h && o.selected)) {
      if (preset.value !== "fill" || w !== Math.max(80, stage.clientWidth - 48)) preset.value = [...preset.options].find((o) => o.value === w + "x" + h)?.value ?? "";
    }
    if (surfaceQueued) return;
    surfaceQueued = true;
    requestAnimationFrame(() => {
      surfaceQueued = false;
      if (riv && canvas) {
        riv.resizeDrawingSurfaceToCanvas();
        $("surface").textContent = canvas.width + " × " + canvas.height + " px";
      }
    });
  }).observe(container);

  // ------------------------------------------------------------ the file
  // The player is made once. Making a second one for the same page breaks
  // the runtime's script engine, so the fit changes in place and a reload
  // of the file is a reload of the page.
  $("fit").onchange = () => {
    if (!riv) return;
    riv.layout = new rive.Layout({ fit: $("fit").value });
    // Layout fit resizes the artboard to the container; the others show it as authored.
    if ($("fit").value !== "layout") riv.resetArtboardSize();
    riv.resizeDrawingSurfaceToCanvas();
    sessionStorage.setItem("rive3d-test-fit", $("fit").value);
    log("in", "fit " + $("fit").value);
  };
  // Another of the project's built files.
  if ($("file")) $("file").onchange = () => { location.href = "/api/build/test/" + encodeURIComponent($("file").value); };
  $("reload").onclick = () => {
    sessionStorage.setItem("rive3d-test-size", container.clientWidth + "x" + container.clientHeight);
    location.reload();
  };

  // This page shows the older ways into a riv on purpose, beside the view
  // model that replaces them, so the runtime need not warn about each.
  if (typeof rive !== "undefined") {
    rive.Rive.suppressDeprecationWarnings = ["rive-events", "state-change-events", "state-machine-inputs"];
  }

  function start() {
    canvas = el("canvas", { tabIndex: 0 });
    canvas.setAttribute("aria-label", "The riv");
    container.replaceChildren(canvas);
    $("data").replaceChildren(el("p", { className: "empty", textContent: "Loading…" }));
    $("inputs").replaceChildren();
    status.className = "status";
    status.textContent = "Loading…";
    const started = performance.now();
    const instance = new rive.Rive({
      src: fileUrl + "?t=" + Date.now(),
      canvas,
      autoplay: true,
      stateMachine: "Scene",
      // The scene is 3D drawn by script on a GPU canvas. Without this the
      // file loads and shows only its background.
      enableGPUCanvas: true,
      // Binds the file's view model, which is what the panel reads and writes.
      autoBind: true,
      layout: new rive.Layout({ fit: $("fit").value }),
      onLoad: () => {
        instance.resizeDrawingSurfaceToCanvas();
        status.textContent = "Playing · loaded in " + Math.round(performance.now() - started) + " ms";
        log("in", "loaded " + fileName);
        describe(instance);
        // The runtime's own count, once a second: frames drawn, and the time
        // it spent advancing and drawing each, which leaves out the GPU's.
        instance.enableFPSCounter((fps) => {
          $("fps").textContent = " · " + Math.round(fps) + " fps, " + Number(instance.frameTime).toFixed(1) + " ms a frame";
        });
        canvas.focus();
      },
      onLoadError: (event) => {
        status.className = "status bad";
        status.textContent = "The file did not load";
        log("bad", "load error: " + (event && event.data ? event.data : "unknown"));
        $("data").replaceChildren(el("p", { className: "empty", textContent: "Nothing to show: the file did not load." }));
      },
    });
    riv = instance;
    // What the file reports on its own: classic Rive events and state changes.
    instance.on(rive.EventType.RiveEvent, (event) => {
      const data = event.data || {};
      const extra = data.properties && Object.keys(data.properties).length ? " " + JSON.stringify(data.properties) : "";
      log("out", "event " + (data.name ?? "?") + extra);
    });
    instance.on(rive.EventType.StateChange, (event) => {
      const states = [].concat(event.data ?? []).filter(Boolean);
      if (states.length) log("out", "state " + states.join(", "));
    });
  }

  function describe(instance) {
    // ---- the file
    const contents = instance.contents || {};
    const artboard = (contents.artboards || [])[0];
    const facts = [
      ["File", fileName],
      ["Artboard", artboard ? artboard.name : "?"],
      ["State machines", artboard && artboard.stateMachines.length ? artboard.stateMachines.map((s) => s.name).join(", ") : "none"],
      ["Authored at", width + " × " + height],
      ["Built", new Date(built).toLocaleString()],
    ];
    $("facts").replaceChildren(...facts.flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", { textContent: v })]));
    $("surface").textContent = canvas.width + " × " + canvas.height + " px";

    // ---- the view model
    const data = $("data");
    const vmi = instance.viewModelInstance;
    if (!vmi) {
      $("dataName").textContent = "";
      data.replaceChildren(el("p", { className: "empty", textContent: "This file has no view model bound to its artboard, so there is nothing for an app to set." }));
    } else {
      $("dataName").textContent = vmi.viewModelName || "";
      const rows = properties(vmi, "", 0);
      data.replaceChildren(...(rows.length ? rows : [el("p", { className: "empty", textContent: "The view model has no properties." })]));
    }

    // ---- the state machine's inputs
    const inputs = $("inputs");
    const machines = artboard ? artboard.stateMachines : [];
    const groups = [];
    for (const machine of machines) {
      const found = instance.stateMachineInputs(machine.name) || [];
      for (const input of found) groups.push(inputRow(machine.name, input));
    }
    inputs.replaceChildren(...(groups.length ? groups : [el("p", {
      className: "empty",
      textContent: machines.length ? "No inputs. Files built here are driven through the view model above instead." : "The file has no state machine.",
    })]));
  }

  function flash(row) {
    row.classList.remove("changed");
    void row.offsetWidth;
    row.classList.add("changed");
  }

  const hex = (n) => n.toString(16).padStart(2, "0");

  // One row per property, with a control that fits its type. A change made
  // by the riv itself comes back through its listener, moves the control and is logged.
  function properties(vmi, prefix, depth) {
    const rows = [];
    for (const property of vmi.properties) {
      const type = String(property.type);
      const path = prefix + property.name;
      const name = el("span", { className: "name", title: path + " (" + type + ")" }, property.name, el("small", { textContent: type === "enumType" ? "enum" : type }));
      const control = el("span", { className: "control" });
      const row = el("div", { className: "row" }, name, control);
      // Skips the log line for a change this page made itself.
      let mine = false;
      const watch = (value, show) => {
        value.on(() => {
          show();
          flash(row);
          if (!mine) log("out", path + " = " + JSON.stringify(value.value));
          mine = false;
        });
      };
      const set = (value, next) => {
        mine = true;
        value.value = next;
        log("in", "set " + path + " = " + JSON.stringify(next));
      };

      if (type === "number" || type === "integer") {
        const value = vmi.number(path.slice(prefix.length));
        if (!value) continue;
        const input = el("input", { type: "number", step: "any", value: value.value });
        input.setAttribute("aria-label", path);
        input.onchange = () => input.value !== "" && set(value, Number(input.value));
        watch(value, () => { if (document.activeElement !== input) input.value = value.value; });
        control.append(input);
      } else if (type === "string") {
        const value = vmi.string(path.slice(prefix.length));
        if (!value) continue;
        const input = el("input", { type: "text", value: value.value });
        input.setAttribute("aria-label", path);
        // The current scene: the project's scene names are worth offering.
        if (path === "scene" && scenes.length) input.setAttribute("list", "sceneNames");
        input.onchange = () => set(value, input.value);
        input.onkeydown = (event) => event.key === "Enter" && input.blur();
        watch(value, () => { if (document.activeElement !== input) input.value = value.value; });
        control.append(input);
      } else if (type === "boolean") {
        const value = vmi.boolean(path.slice(prefix.length));
        if (!value) continue;
        const input = el("input", { type: "checkbox", checked: value.value });
        input.setAttribute("aria-label", path);
        input.onchange = () => set(value, input.checked);
        watch(value, () => { input.checked = value.value; });
        control.append(input);
      } else if (type === "color") {
        const value = vmi.color(path.slice(prefix.length));
        if (!value) continue;
        const text = el("span", { className: "count" });
        const input = el("input", { type: "color" });
        input.setAttribute("aria-label", path);
        const show = () => {
          const argb = value.value >>> 0;
          input.value = "#" + hex((argb >> 16) & 255) + hex((argb >> 8) & 255) + hex(argb & 255);
          text.textContent = input.value.toUpperCase();
        };
        show();
        input.oninput = () => {
          const rgb = parseInt(input.value.slice(1), 16);
          set(value, (0xff000000 | rgb) >>> 0);
          text.textContent = input.value.toUpperCase();
        };
        watch(value, show);
        control.append(input, text);
      } else if (type === "enumType") {
        const value = vmi.enum(path.slice(prefix.length));
        if (!value) continue;
        const select = el("select", {}, ...value.values.map((v) => el("option", { value: v, textContent: v })));
        select.setAttribute("aria-label", path);
        select.value = value.value;
        select.onchange = () => set(value, select.value);
        watch(value, () => { select.value = value.value; });
        control.append(select);
      } else if (type === "trigger") {
        const value = vmi.trigger(path.slice(prefix.length));
        if (!value) continue;
        // A trigger goes both ways: the app fires it, or the riv does and the app listens.
        let fired = 0;
        const count = el("span", { className: "count", textContent: "not fired yet" });
        const button = el("button", { type: "button", textContent: "Fire" });
        button.setAttribute("aria-label", "Fire " + path);
        button.onclick = () => {
          mine = true;
          value.trigger();
          log("in", "fire " + path);
        };
        value.on(() => {
          fired++;
          count.textContent = "fired × " + fired;
          flash(row);
          if (!mine) log("out", path + " fired");
          mine = false;
        });
        control.append(button, count);
      } else if (type === "viewModel" && depth < 6) {
        const nested = vmi.viewModel(path.slice(prefix.length));
        if (!nested) continue;
        rows.push(el("div", { className: "group" }, el("div", { className: "title", textContent: property.name + " · view model" }), ...properties(nested, "", depth + 1)));
        continue;
      } else if (type === "list") {
        const value = vmi.list(path.slice(prefix.length));
        control.append(el("span", { className: "count", textContent: value ? value.length + " items" : "list" }));
      } else {
        control.append(el("span", { className: "count", textContent: "not editable here" }));
      }
      rows.push(row);
    }
    return rows;
  }

  // Inputs of a state machine, the way of driving a riv that view models replace.
  function inputRow(machine, input) {
    const kind = input.type === rive.StateMachineInputType.Number ? "number" : input.type === rive.StateMachineInputType.Boolean ? "boolean" : "trigger";
    const control = el("span", { className: "control" });
    const row = el("div", { className: "row" },
      el("span", { className: "name", title: machine + " / " + input.name }, input.name, el("small", { textContent: kind })), control);
    if (kind === "number") {
      const field = el("input", { type: "number", step: "any", value: input.value });
      field.setAttribute("aria-label", input.name);
      field.onchange = () => { input.value = Number(field.value); log("in", "input " + input.name + " = " + field.value); };
      control.append(field);
    } else if (kind === "boolean") {
      const field = el("input", { type: "checkbox", checked: input.value });
      field.setAttribute("aria-label", input.name);
      field.onchange = () => { input.value = field.checked; log("in", "input " + input.name + " = " + field.checked); };
      control.append(field);
    } else {
      const button = el("button", { type: "button", textContent: "Fire" });
      button.setAttribute("aria-label", "Fire " + input.name);
      button.onclick = () => { input.fire(); log("in", "fire input " + input.name); };
      control.append(button);
    }
    return row;
  }

  $("sceneNames").replaceChildren(...scenes.map((name) => el("option", { value: name })));
  // A reload of the file keeps the container and the fit as they were.
  const keptFit = sessionStorage.getItem("rive3d-test-fit");
  if (keptFit && [...$("fit").options].some((o) => o.value === keptFit)) $("fit").value = keptFit;
  const keptSize = (sessionStorage.getItem("rive3d-test-size") || "").split("x").map(Number);
  sessionStorage.removeItem("rive3d-test-size");
  if (keptSize.length === 2 && keptSize.every((n) => n > 0)) setSize(keptSize[0], keptSize[1]);
  else setSize(width, height);
  if (typeof rive === "undefined") {
    status.className = "status bad";
    status.textContent = "The Rive web runtime did not load. This page needs the network for it.";
  } else {
    start();
  }
`;

export function testPage(options: TestPageOptions): string {
  const { width, height } = options;
  const sizes: Array<[string, string]> = [
    [`${width}x${height}`, `Authored size, ${width} × ${height}`],
    ["1280x720", "1280 × 720"],
    ["640x360", "640 × 360"],
    ["390x844", "Phone upright, 390 × 844"],
    ["844x390", "Phone sideways, 844 × 390"],
    ["600x600", "Square, 600 × 600"],
    ["fill", "Fill this window"],
  ];
  const presets = sizes
    .filter(([value], i) => sizes.findIndex(([v]) => v === value) === i)
    .map(([value, label]) => `<option value="${value}">${escapeHtml(label)}</option>`)
    .join("");
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Test ${escapeHtml(options.fileName)}</title>
<link rel="icon" href="data:,">
<style>${STYLE}</style>
<header>
  ${options.files.length > 1
    ? `<label>File <select id="file">${options.files.map((name) =>
      `<option value="${escapeHtml(name)}"${name === options.fileName ? " selected" : ""}>${escapeHtml(name)}</option>`).join("")}</select></label>`
    : `<h1>${escapeHtml(options.fileName)}</h1>`}
  <label>Width <input id="width" type="number" min="80" max="8000" value="${width}"></label>
  <label>Height <input id="height" type="number" min="60" max="8000" value="${height}"></label>
  <label>Size <select id="preset">${presets}<option value="">Custom</option></select></label>
  <label title="How the riv fills a container that is not its authored shape">Fit
    <select id="fit">
      <option value="layout">Layout: the scene takes the container's shape</option>
      <option value="contain">Contain: whole frame, with bars</option>
      <option value="cover">Cover: fills, cropping the frame</option>
      <option value="fill">Fill: stretched</option>
    </select>
  </label>
  <button id="reload" type="button" title="Fetch the file again and start it over, as after a new build">Reload file</button>
  <span id="status" class="status" role="status">Loading…</span>
</header>
<main id="stage">
  <div>
    <div id="container"></div>
    <p class="hint">Drag the blue corner to resize the container. Click the riv to give it the keyboard. Drawing at <span id="surface">…</span><span id="fps"></span></p>
  </div>
</main>
<aside>
  <section>
    <h2>File</h2>
    <dl id="facts"></dl>
  </section>
  <section>
    <h2>View model <small id="dataName"></small></h2>
    <div id="data"></div>
  </section>
  <section>
    <h2>State machine inputs</h2>
    <div id="inputs"></div>
  </section>
  <section>
    <h2>Log <small>newest first</small> <button id="clearLog" type="button">Clear</button></h2>
    <ul id="log" aria-live="polite"></ul>
  </section>
</aside>
<datalist id="sceneNames"></datalist>
<script>window.TEST = ${json({
    fileName: options.fileName, fileUrl: options.fileUrl, width, height, scenes: options.scenes, built: options.built,
  })};</script>
<script src="https://unpkg.com/@rive-app/webgl2@${options.runtime}"></script>
<script>${SCRIPT}</script>
</html>
`;
}

/** What the test page's address shows before anything has been built. */
export function emptyTestPage(): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Test page</title>
<link rel="icon" href="data:,">
<style>
  html, body { height: 100%; margin: 0; background: #16171b; color: #e6e7ea; font: 13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  body { display: grid; place-items: center; text-align: center; }
  p { margin: 4px 0; color: #8f949e; }
  h1 { margin: 0 0 6px; font-size: 15px; }
</style>
<main>
  <h1>Nothing has been built yet</h1>
  <p>This page plays a built .riv and lists what an app can reach in it.</p>
  <p>In the editor, choose <strong>Build .riv</strong> and then <strong>Build</strong>. Reload this page afterwards.</p>
</main>
</html>
`;
}
