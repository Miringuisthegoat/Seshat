// Minimal stand-in so pure logic and the study view can be tested outside Obsidian.
export const requestUrl = async (): Promise<never> => {
  throw new Error("requestUrl must be injected in tests");
};
export type RequestUrlParam = { url: string; method?: string; headers?: Record<string, string>; contentType?: string; body?: string; throw?: boolean };
export type RequestUrlResponse = { status: number; json: any; text: string };

export class Notice {
  static messages: string[] = [];
  constructor(message: string) {
    Notice.messages.push(message);
  }
}
export class TFile {
  extension = "md";
  constructor(public path: string) {}
}
export class WorkspaceLeaf {}
export class Modal {
  constructor(public app: unknown) {}
  open() {}
  close() {}
}
export class Setting {
  constructor(_el: unknown) {}
  addButton() {
    return this;
  }
}
export const setIcon = (el: HTMLElement, icon: string) => el.setAttribute("data-icon", icon);
export const MarkdownRenderer = {
  render: async (_app: unknown, md: string, el: HTMLElement) => {
    const p = document.createElement("p");
    p.textContent = md;
    el.appendChild(p);
  },
};
export class ItemView {
  contentEl: HTMLElement;
  app: any;
  constructor(public leaf: any) {
    this.contentEl = document.createElement("div");
    document.body.appendChild(this.contentEl); // Obsidian's views are attached to the page
    this.app = leaf.app;
  }
  registerDomEvent(el: HTMLElement, type: string, fn: (e: any) => void) {
    el.addEventListener(type, fn);
  }
}
