// The handful of Obsidian HTMLElement helpers the views use, for tests running in happy-dom.
type Opts = { cls?: string | string[]; text?: string; attr?: Record<string, string>; type?: string; value?: string };
export function installObsidianDom() {
  const P = HTMLElement.prototype as any;
  P.createEl = function (tag: string, o?: Opts | string, cb?: (el: HTMLElement) => void) {
    const opts: Opts = typeof o === "string" ? { cls: o } : o ?? {};
    const el = document.createElement(tag) as any;
    if (opts.cls) el.className = Array.isArray(opts.cls) ? opts.cls.join(" ") : opts.cls;
    if (opts.text !== undefined) el.textContent = opts.text;
    if (opts.type) el.type = opts.type;
    if (opts.value !== undefined) el.value = opts.value;
    for (const [k, v] of Object.entries(opts.attr ?? {})) el.setAttribute(k, v);
    this.appendChild(el);
    cb?.(el);
    return el;
  };
  P.createDiv = function (o?: Opts | string, cb?: (el: HTMLElement) => void) {
    return this.createEl("div", o, cb);
  };
  P.createSpan = function (o?: Opts | string, cb?: (el: HTMLElement) => void) {
    return this.createEl("span", o, cb);
  };
  P.empty = function () {
    this.replaceChildren();
  };
  P.setText = function (t: string) {
    this.textContent = t;
  };
  P.addClass = function (...c: string[]) {
    this.classList.add(...c.flatMap((x) => x.split(" ")).filter(Boolean));
  };
  P.removeClass = function (...c: string[]) {
    this.classList.remove(...c.flatMap((x) => x.split(" ")).filter(Boolean));
  };
  P.toggleClass = function (c: string, on: boolean) {
    this.classList.toggle(c, on);
  };
  P.hasClass = function (c: string) {
    return this.classList.contains(c);
  };
}
