import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type SeshatPlugin from "../main";
import { ApiError, errorMessage } from "../api/client";
import { confirmAction } from "../components/ConfirmModal";
import { defaultTokenPath } from "../api/token";
import { renderEngineSection } from "../components/engineUi";
import { keyStoreName, setupScript } from "../vault/osText";
import type { EmbeddingStatus, EngineSettings, ProviderId, ProviderInfo, ProviderModel } from "../types";

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/;

export class SeshatSettingTab extends PluginSettingTab {
  private eng: EngineSettings | null = null;
  private pending: Partial<EngineSettings> = {};
  private timer: number | undefined;
  private pollTimer: number | undefined;
  private modelCache: Partial<Record<ProviderId, ProviderModel[]>> = {};

  constructor(app: App, private plugin: SeshatPlugin) {
    super(app, plugin);
  }

  hide(): void {
    window.clearInterval(this.pollTimer);
  }

  async display(): Promise<void> {
    window.clearInterval(this.pollTimer);
    const el = this.containerEl;
    el.empty();
    await renderEngineSection(el, this.plugin, () => void this.display());
    this.renderConnection(el);

    let providers: ProviderInfo[];
    let emb: EmbeddingStatus;
    try {
      this.eng = await this.plugin.api.getSettings();
      providers = await this.plugin.api.providers();
      emb = await this.plugin.api.embeddingsStatus();
    } catch (e) {
      this.eng = null;
      el.createEl("p", { cls: "seshat-error", text: e instanceof ApiError ? e.message : errorMessage(e) });
      new Setting(el).setName("Engine settings unavailable").setDesc("Start the engine, then retry.").addButton((b) => b.setButtonText("Retry").onClick(() => void this.display()));
      this.renderPrivacy(el);
      return;
    }
    this.renderProviders(el, providers);
    this.renderKeys(el, providers);
    this.renderBilling(el);
    this.renderAnswers(el);
    this.renderIndexing(el);
    this.renderEmbeddings(el, emb);
    this.renderPrivacy(el);
    await this.renderAbout(el);
    if (emb.state === "downloading") this.pollDownload();
  }

  // ---- saving -----------------------------------------------------------
  private async patch(p: Partial<EngineSettings>, redraw = false) {
    if (!this.eng) return;
    try {
      this.eng = await this.plugin.api.putSettings({ ...this.eng, ...p });
      this.plugin.refreshViews();
    } catch (e) {
      new Notice(`Seshat: ${errorMessage(e)}`);
      redraw = true;
    }
    if (redraw) await this.display();
  }

  private patchLater(p: Partial<EngineSettings>) {
    this.pending = { ...this.pending, ...p };
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      const toSave = this.pending;
      this.pending = {};
      void this.patch(toSave);
    }, 600);
  }

  // ---- sections ---------------------------------------------------------
  private renderConnection(el: HTMLElement) {
    new Setting(el).setName("Connection").setHeading();
    new Setting(el)
      .setName("Engine address")
      .setDesc("Loopback addresses only (127.0.0.1 or localhost).")
      .addText((t) =>
        t.setValue(this.plugin.settings.backendUrl).onChange(async (v) => {
          if (!LOOPBACK.test(v.trim())) return;
          this.plugin.settings.backendUrl = v.trim();
          await this.plugin.saveSettings();
        })
      );
    new Setting(el)
      .setName("Token file (optional)")
      .setDesc(`Leave empty to use ${defaultTokenPath()}`)
      .addText((t) =>
        t.setPlaceholder("Default location").setValue(this.plugin.settings.tokenFilePath).onChange(async (v) => {
          this.plugin.settings.tokenFilePath = v.trim();
          await this.plugin.saveSettings();
        })
      );
    new Setting(el).setName("Test connection").addButton((b) =>
      b.setButtonText("Test").onClick(async () => {
        try {
          const h = await this.plugin.api.health();
          await this.plugin.api.status(); // verifies the token too
          new Notice(`Seshat engine OK (v${h.version}), token accepted.`);
        } catch (e) {
          new Notice(`Seshat: ${errorMessage(e)}`);
        }
        this.plugin.refreshViews();
      })
    );
  }

  private renderProviders(el: HTMLElement, providers: ProviderInfo[]) {
    const e = this.eng!;
    new Setting(el).setName("AI provider").setHeading();
    new Setting(el)
      .setName("Active provider")
      .addDropdown((d) => {
        providers.forEach((p) => d.addOption(p.id, p.label));
        d.setValue(e.active_provider).onChange((v) => {
          const id = v as ProviderId;
          void this.patch({ active_provider: id, fallback_provider: e.fallback_provider === id ? null : e.fallback_provider }, true);
        });
      });
    const cached = this.modelCache[e.active_provider];
    const modelSetting = new Setting(el).setName("Model");
    if (cached && cached.length) {
      modelSetting.setDesc(`${cached.length} models from ${e.active_provider}. Pricing shown is what Seshat can verify.`);
      modelSetting.addDropdown((d) => {
        if (!cached.some((m) => m.id === e.model)) d.addOption(e.model, e.model || "Choose a model");
        cached.forEach((m) => d.addOption(m.id, `${m.label} (${m.id})${m.pricing === "paid" ? " · paid" : m.pricing === "unknown" ? " · pricing unverified" : ""}`));
        d.setValue(e.model).onChange((v) => void this.patch({ model: v }, true));
      });
    } else {
      modelSetting.setDesc("Load the model list from the provider (needs an API key; sends no note content), or type an id.");
      modelSetting.addText((t) => t.setPlaceholder("Model id").setValue(e.model).onChange((v) => this.patchLater({ model: v.trim() })));
    }
    modelSetting.addButton((b) =>
      b.setButtonText("Load models").onClick(async () => {
        try {
          const r = await this.plugin.api.providerModels(e.active_provider);
          this.modelCache[e.active_provider] = r.models;
          await this.display();
        } catch (err) {
          new Notice(`Seshat: ${errorMessage(err)}`);
        }
      })
    );
    new Setting(el)
      .setName("Test connection")
      .setDesc("Checks the API key by listing models. No tokens are used.")
      .addButton((b) =>
        b.setButtonText("Test").onClick(async () => {
          try {
            const r = await this.plugin.api.testProvider(e.active_provider);
            new Notice(`Seshat: ${e.active_provider} OK (${r.models_count} models, ${r.latency_ms} ms)`);
          } catch (err) {
            new Notice(`Seshat: ${errorMessage(err)}`);
          }
        })
      );
    if (e.active_provider === "gemini" || e.fallback_provider === "gemini") {
      new Setting(el)
        .setName("My Gemini key is from a free-tier project")
        .setDesc("Gemini does not report per-model pricing. Turn this on only if the key belongs to a Google AI Studio project with no billing account. Otherwise free-only mode blocks Gemini.")
        .addToggle((t) => t.setValue(e.gemini_free_tier_key).onChange((v) => void this.patch({ gemini_free_tier_key: v }, true)));
    }
    new Setting(el).setName("Temperature").addSlider((s) =>
      s.setLimits(0, 2, 0.1).setValue(e.temperature).setDynamicTooltip().onChange((v) => this.patchLater({ temperature: v }))
    );
    new Setting(el).setName("Maximum output tokens").addText((t) =>
      t.setValue(String(e.max_output_tokens)).onChange((v) => {
        const n = Number.parseInt(v, 10);
        if (Number.isFinite(n)) this.patchLater({ max_output_tokens: n });
      })
    );
    new Setting(el).setName("Stream responses").addToggle((t) => t.setValue(e.streaming).onChange((v) => void this.patch({ streaming: v })));
    new Setting(el)
      .setName("Fallback provider")
      .setDesc("Used only if the primary is unavailable, and only if you also approve it below.")
      .addDropdown((d) => {
        d.addOption("", "None");
        providers.filter((p) => p.id !== e.active_provider).forEach((p) => d.addOption(p.id, p.label));
        d.setValue(e.fallback_provider ?? "").onChange((v) => void this.patch({ fallback_provider: (v || null) as ProviderId | null }, true));
      });
    if (e.fallback_provider) {
      new Setting(el)
        .setName("Fallback model")
        .setDesc("Required for the fallback to be used. Subject to the same billing and approval checks.")
        .addText((t) => t.setPlaceholder("Model id").setValue(e.fallback_model).onChange((v) => this.patchLater({ fallback_model: v.trim() })));
    }

    new Setting(el).setName("Providers allowed to receive note excerpts").setHeading();
    providers.forEach((p) =>
      new Setting(el)
        .setName(p.label)
        .setDesc("Selected passages and your questions are sent to this provider only if enabled.")
        .addToggle((t) =>
          t.setValue(e.allowed_providers.includes(p.id)).onChange((v) => {
            const next = v ? [...new Set([...e.allowed_providers, p.id])] : e.allowed_providers.filter((x) => x !== p.id);
            void this.patch({ allowed_providers: next }, true);
          })
        )
    );
    if (!e.allowed_providers.includes(e.active_provider)) {
      el.createEl("p", { cls: "seshat-hint", text: "The active provider is not approved, so no note content will be sent anywhere." });
    }
  }

  private renderKeys(el: HTMLElement, providers: ProviderInfo[]) {
    new Setting(el).setName("API keys").setHeading();
    el.createEl("p", { cls: "seshat-hint", text: `Keys are stored in ${keyStoreName()} by the engine. They are never saved in Obsidian or in your vault.` });
    providers.forEach((p) => {
      let value = "";
      const desc =
        p.key_source === "keyring" ? `Key stored in ${keyStoreName()}.` : p.key_source === "env" ? "Using an environment variable." : "No key set.";
      const s = new Setting(el).setName(`${p.label} key`).setDesc(desc);
      s.addText((t) => {
        t.inputEl.type = "password";
        t.inputEl.autocomplete = "off";
        t.setPlaceholder(p.has_key ? "Replace key" : "Paste key").onChange((v) => (value = v));
      });
      s.addButton((b) =>
        b.setButtonText("Save").onClick(async () => {
          if (value.trim().length < 8) return void new Notice("Seshat: key looks too short.");
          try {
            await this.plugin.api.setKey(p.id, value.trim());
            value = "";
            new Notice(`${p.label} key saved.`);
            await this.display();
          } catch (e) {
            new Notice(`Seshat: ${errorMessage(e)}`);
          }
        })
      );
      if (p.key_source === "keyring") {
        s.addButton((b) =>
          b.setButtonText("Remove").setWarning().onClick(async () => {
            try {
              await this.plugin.api.deleteKey(p.id);
              await this.display();
            } catch (e) {
              new Notice(`Seshat: ${errorMessage(e)}`);
            }
          })
        );
      }
    });
  }

  private renderBilling(el: HTMLElement) {
    const e = this.eng!;
    new Setting(el).setName("Billing protection").setHeading();
    new Setting(el)
      .setName("Free-only mode")
      .setDesc("Recommended. Blocks any provider not verified as free (DeepSeek, and Gemini unless you confirm a free-tier key).")
      .addToggle((t) =>
        t.setValue(e.free_only).onChange(async (v) => {
          if (v) return void this.patch({ free_only: true, paid_requests_approved: false }, true);
          const ok = await confirmAction(
            this.app,
            "Turn off free-only mode?",
            "DeepSeek is billed per token, and Gemini is treated as paid unless you confirm a free-tier key. Paid requests still need separate approval.",
            "Turn off"
          );
          await this.patch({ free_only: ok ? false : true }, true);
        })
      );
    new Setting(el)
      .setName("Approve paid requests")
      .setDesc(e.free_only ? "Turn off free-only mode first." : "Allows requests that may be billed by the provider.")
      .addToggle((t) => {
        t.setValue(e.paid_requests_approved).setDisabled(e.free_only);
        t.onChange(async (v) => {
          if (!v) return void this.patch({ paid_requests_approved: false }, true);
          const ok = await confirmAction(this.app, "Approve paid requests?", "Requests may be billed by your provider. You are responsible for any charges.", "Approve");
          await this.patch({ paid_requests_approved: ok }, true);
        });
      });
  }

  private renderAnswers(el: HTMLElement) {
    const e = this.eng!;
    new Setting(el).setName("Answers").setHeading();
    new Setting(el)
      .setName("Answer mode")
      .setDesc("Vault-only answers strictly from retrieved notes. Extended knowledge adds general knowledge, clearly labelled.")
      .addDropdown((d) =>
        d.addOption("vault_only", "Vault-only").addOption("extended", "Extended knowledge").setValue(e.answer_mode).onChange((v) => void this.patch({ answer_mode: v as EngineSettings["answer_mode"] }))
      );
    new Setting(el)
      .setName("Include current note automatically")
      .addToggle((t) => t.setValue(e.include_current_note).onChange((v) => void this.patch({ include_current_note: v })));
    new Setting(el)
      .setName("Passages retrieved per question")
      .setDesc("How many note passages are found locally and used as context.")
      .addSlider((sl) => sl.setLimits(1, 20, 1).setValue(e.retrieval_top_k).setDynamicTooltip().onChange((v) => this.patchLater({ retrieval_top_k: v })));
    new Setting(el)
      .setName("Minimum semantic similarity")
      .setDesc("0 = off. Drops weak meaning-based matches (keyword matches are unaffected). Not calibrated for your notes yet, so raise it gradually.")
      .addSlider((sl) => sl.setLimits(0, 0.9, 0.05).setValue(e.retrieval_threshold).setDynamicTooltip().onChange((v) => this.patchLater({ retrieval_threshold: v })));
  }

  private renderIndexing(el: HTMLElement) {
    const e = this.eng!;
    new Setting(el).setName("Indexing").setHeading();
    el.createEl("p", { cls: "seshat-hint", text: "Indexing reads your notes and builds a local search index. Folder rules apply on the next sync." });
    new Setting(el)
      .setName("Sync automatically when notes change")
      .setDesc("Re-indexes changed notes a few seconds after you stop editing. Reads notes only; never modifies them.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.autoSync).onChange(async (v) => {
          this.plugin.settings.autoSync = v;
          await this.plugin.saveSettings();
        })
      );
    new Setting(el).setName("Enable indexing").addToggle((t) => t.setValue(e.indexing_enabled).onChange((v) => void this.patch({ indexing_enabled: v })));
    const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
    const area = (name: string, desc: string, key: "included_folders" | "excluded_folders" | "excluded_files") =>
      new Setting(el).setName(name).setDesc(desc).addTextArea((t) => {
        t.setValue(e[key].join("\n")).onChange((v) => this.patchLater({ [key]: lines(v) }));
        t.inputEl.rows = 3;
      });
    area("Included folders", "One vault-relative path per line. Empty means the whole vault.", "included_folders");
    area("Excluded folders", "One per line, e.g. Private", "excluded_folders");
    area("Excluded files", "One per line, e.g. Notes/diary.md", "excluded_files");
    this.renderSaving(el);
  }

  private renderSaving(el: HTMLElement) {
    const st = this.plugin.settings;
    new Setting(el).setName("Saving notes").setHeading();
    el.createEl("p", { cls: "seshat-hint", text: "Seshat only creates new notes, after you approve a preview. It never edits or replaces an existing note. Notes it saves are marked seshat_generated and are not indexed, so they never come back as lecture notes." });
    new Setting(el)
      .setName("Folder for saved notes")
      .setDesc("Vault-relative, e.g. Seshat or Revision/Generated. Created on first save.")
      .addText((t) =>
        t.setValue(st.noteFolder).onChange(async (v) => {
          st.noteFolder = v.trim();
          await this.plugin.saveSettings();
        })
      );
    new Setting(el)
      .setName("Flashcard format")
      .setDesc("One line per card works with the Spaced Repetition plugin; callouts read well on their own.")
      .addDropdown((d) =>
        d
          .addOption("inline", "One line per card (Front::Back)")
          .addOption("callout", "Collapsible callouts")
          .setValue(st.cardFormat)
          .onChange(async (v) => {
            st.cardFormat = v as typeof st.cardFormat;
            await this.plugin.saveSettings();
          })
      );
    new Setting(el)
      .setName("Tag for flashcard notes")
      .setDesc("Without the #. Leave empty for none.")
      .addText((t) =>
        t.setValue(st.cardTag).onChange(async (v) => {
          st.cardTag = v.trim();
          await this.plugin.saveSettings();
        })
      );
  }

  private pollDownload() {
    window.clearInterval(this.pollTimer);
    this.pollTimer = window.setInterval(async () => {
      try {
        const s = await this.plugin.api.embeddingsStatus();
        if (s.state !== "downloading") {
          window.clearInterval(this.pollTimer);
          await this.display();
        }
      } catch {
        window.clearInterval(this.pollTimer);
      }
    }, 2000);
  }

  private renderEmbeddings(el: HTMLElement, emb: EmbeddingStatus) {
    const e = this.eng!;
    new Setting(el).setName("Semantic search").setHeading();
    el.createEl("p", { cls: "seshat-hint", text: "Finds notes by meaning, not only keywords. Runs on your CPU; your notes are never sent anywhere to be embedded." });
    const desc = !emb.library_available
      ? `FastEmbed is not installed in the engine. Run ${setupScript()} and restart the engine.`
      : emb.state === "downloading"
        ? "Downloading… this can take a few minutes."
        : emb.installed
          ? `Installed · ${emb.model} · ${emb.dim} dimensions${emb.installed_size_mb ? ` · ${emb.installed_size_mb} MB on disk` : ""}`
          : emb.state === "error"
            ? `Last attempt failed: ${emb.error}`
            : "Not installed.";
    const row = new Setting(el).setName("Embedding model").setDesc(desc);
    if (emb.library_available && !emb.installed && emb.state !== "downloading") {
      row.addButton((b) =>
        b.setButtonText(emb.state === "error" ? "Retry download" : "Download model").setCta().onClick(async () => {
          const size = emb.declared_size_mb ? `about ${emb.declared_size_mb} MB (as declared by FastEmbed)` : "an unknown size";
          const ok = await confirmAction(
            this.app,
            "Download the embedding model?",
            `This downloads ${emb.model}, ${size}, from the internet into Seshat's local data folder. You have ${emb.disk_free_gb} GB free. Nothing from your notes is sent.`,
            "Download"
          );
          if (!ok) return;
          try {
            await this.plugin.api.embeddingsDownload();
          } catch (err) {
            new Notice(`Seshat: ${errorMessage(err)}`);
          }
          await this.display();
        })
      );
    }
    new Setting(el)
      .setName("Use semantic search")
      .setDesc(emb.installed ? "Embeds new and changed notes after each sync." : "Download the model first.")
      .addToggle((t) => {
        t.setValue(e.embeddings_enabled && emb.installed).setDisabled(!emb.installed);
        t.onChange(async (v) => {
          await this.patch({ embeddings_enabled: v });
          if (v) void this.plugin.syncNow();
        });
      });
    new Setting(el)
      .setName("CPU threads")
      .setDesc("Fewer threads keep your laptop responsive while embedding.")
      .addDropdown((d) => {
        ["1", "2", "3", "4"].forEach((n) => d.addOption(n, n));
        d.setValue(String(Math.min(e.embedding_threads, 4))).onChange((v) => void this.patch({ embedding_threads: Number(v) }));
      });
    new Setting(el)
      .setName("Batch size")
      .setDesc("Chunks embedded at a time (1 to 64). Smaller uses less memory.")
      .addText((t) =>
        t.setValue(String(e.embedding_batch_size)).onChange((v) => {
          const n = Number.parseInt(v, 10);
          if (Number.isFinite(n)) this.patchLater({ embedding_batch_size: n });
        })
      );
  }

  private renderPrivacy(el: HTMLElement) {
    new Setting(el).setName("Privacy").setHeading();
    const ul = el.createEl("ul", { cls: "seshat-privacy" });
    [
      "Your vault, search index and chat history stay on this computer.",
      "Only your question and the few passages needed to answer it are sent to the cloud provider you approve.",
      "Your whole vault is never uploaded.",
      "Semantic search runs on your CPU. The model is downloaded once, only when you click Download model.",
      `API keys live in ${keyStoreName()} and are never written to your notes or Obsidian settings.`,
      "Notes are never modified without a preview and your approval.",
    ].forEach((t) => ul.createEl("li", { text: t }));
  }

  private async renderAbout(el: HTMLElement) {
    new Setting(el).setName("About").setHeading();
    try {
      const s = await this.plugin.api.status();
      el.createEl("p", { cls: "seshat-hint", text: `Engine v${s.version} · Python ${s.python} · ${s.disk_free_gb} GB free · data in ${s.data_dir}` });
    } catch {
      /* already shown elsewhere */
    }
  }
}
