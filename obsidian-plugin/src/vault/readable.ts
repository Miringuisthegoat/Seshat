/** Which open files Seshat can work with. PDFs are read by the engine from its index, never by the plugin. */
export function isPdfPath(path: string | null | undefined): boolean {
  return !!path && /\.pdf$/i.test(path);
}

export function isReadable(file: { extension?: string } | null | undefined): boolean {
  return file?.extension === "md" || file?.extension === "pdf";
}
