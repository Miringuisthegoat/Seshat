import { Notice, Setting } from "obsidian";
import type SeshatPlugin from "../main";
import type { EngineLauncher, EngineState } from "../vault/engineProcess";
import { defaultProjectPath } from "../vault/engineProcess";
import { setupScript, venvPath } from "../vault/osText";

/** What the plugin offers the UI helpers: a launcher and a way to refresh open views. */
export interface EngineHost {
  engine: EngineLauncher;
  refreshViews(): void;
}

export function statusText(state: EngineState): { text: string; title: string } {
  switch (state) {
    case "running":
      return { text: "Seshat ● on", title: "Seshat engine is running. Click to stop it." };
    case "starting":
      return { text: "Seshat … starting", title: "Seshat engine is starting." };
    case "stopping":
      return { text: "Seshat … stopping", title: "Seshat engine is stopping." };
    default:
      return { text: "Seshat ○ off", title: "Seshat engine is off. Click to start it." };
  }
}

export async function runStart(host: EngineHost, quietIfOk = false): Promise<boolean> {
  if (!quietIfOk) new Notice("Seshat: starting the engine…");
  const res = await host.engine.start();
  if (!res.ok) new Notice(`Seshat: ${res.message}`, 12000);
  else if (!quietIfOk) new Notice(`Seshat: ${res.message}`);
  host.refreshViews();
  return res.ok;
}

export async function runStop(host: EngineHost): Promise<boolean> {
  const res = await host.engine.stop();
  new Notice(`Seshat: ${res.message}`, res.ok ? 5000 : 12000);
  host.refreshViews();
  return res.ok;
}

export async function toggleEngine(host: EngineHost): Promise<void> {
  const state = await host.engine.refresh();
  if (state === "starting" || state === "stopping") return void new Notice(`Seshat: the engine is ${state}.`);
  if (state === "running") await runStop(host);
  else await runStart(host);
}

/** Status-bar button, commands, periodic state check, stop-on-exit and optional auto-start. */
export function setupEngineUi(plugin: SeshatPlugin): void {
  const bar = plugin.addStatusBarItem();
  bar.addClass("seshat-engine-status");
  const paint = () => {
    const s = statusText(plugin.engine.state);
    bar.setText(s.text);
    bar.setAttr("title", s.title);
    bar.toggleClass("is-on", plugin.engine.state === "running");
  };
  bar.addEventListener("click", () => void toggleEngine(plugin));
  plugin.engine.onChange(paint);
  paint();

  plugin.addCommand({ id: "engine-start", name: "Start engine", callback: () => void runStart(plugin) });
  plugin.addCommand({ id: "engine-stop", name: "Stop engine", callback: () => void runStop(plugin) });
  plugin.addCommand({ id: "engine-toggle", name: "Toggle engine on/off", callback: () => void toggleEngine(plugin) });

  // A light local health check, so the button is right even if the engine was started or stopped elsewhere.
  plugin.registerInterval(window.setInterval(() => void plugin.engine.refresh(), 15_000));
  // Obsidian does not reliably call onunload when the app closes, so also react to the window closing.
  plugin.registerDomEvent(window, "beforeunload", () => plugin.engine.dispose());

  plugin.app.workspace.onLayoutReady(() => {
    void plugin.engine.refresh().then(() => {
      if (plugin.settings.autoStartEngine && plugin.engine.state === "stopped") void runStart(plugin, true);
    });
  });
}

/** The "Engine" block at the top of Seshat's settings tab. `redraw` re-renders the whole tab. */
export async function renderEngineSection(el: HTMLElement, plugin: SeshatPlugin, redraw: () => void): Promise<void> {
  const eng = plugin.engine;
  await eng.refresh();
  new Setting(el).setName("Engine").setHeading();

  const busy = eng.state === "starting" || eng.state === "stopping";
  const desc =
    eng.state === "running"
      ? eng.startedByPlugin
        ? "Running (started by Obsidian)."
        : "Running (started outside Obsidian)."
      : eng.state === "stopped"
        ? "Off. Turn on to start the local engine; turn off when you are not studying to free memory."
        : `The engine is ${eng.state}…`;
  new Setting(el)
    .setName("Run engine")
    .setDesc(desc)
    .addToggle((t) => {
      t.setValue(eng.state === "running" || eng.state === "starting").setDisabled(busy);
      t.onChange(async (on) => {
        t.setDisabled(true);
        if (on) await runStart(plugin);
        else await runStop(plugin);
        redraw();
      });
    });

  new Setting(el)
    .setName("Seshat project folder")
    .setDesc(
      eng.envFound()
        ? "Engine environment found."
        : "Engine environment not found here. Point this at the folder that contains " + venvPath() + " (after running " + setupScript() + ")."
    )
    .addText((t) =>
      t
        .setPlaceholder(defaultProjectPath())
        .setValue(plugin.settings.engineProjectPath)
        .onChange(async (v) => {
          plugin.settings.engineProjectPath = v.trim();
          await plugin.saveSettings();
        })
    );

  new Setting(el)
    .setName("Start the engine when Obsidian opens")
    .setDesc("Off by default, so nothing runs in the background unless you want it.")
    .addToggle((t) =>
      t.setValue(plugin.settings.autoStartEngine).onChange(async (v) => {
        plugin.settings.autoStartEngine = v;
        await plugin.saveSettings();
      })
    );

  new Setting(el)
    .setName("Stop the engine when Obsidian closes")
    .setDesc("Only stops an engine that Obsidian started itself. An engine you started in a terminal is left alone.")
    .addToggle((t) =>
      t.setValue(plugin.settings.stopEngineOnExit).onChange(async (v) => {
        plugin.settings.stopEngineOnExit = v;
        await plugin.saveSettings();
      })
    );

  if (eng.lastError) el.createEl("p", { cls: "seshat-error seshat-engine-error", text: eng.lastError });
}
