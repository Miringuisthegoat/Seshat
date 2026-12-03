// Minimal stand-in so pure logic can be unit-tested outside Obsidian.
export const requestUrl = async (): Promise<never> => {
  throw new Error("requestUrl must be injected in tests");
};
export type RequestUrlParam = { url: string; method?: string; headers?: Record<string, string>; contentType?: string; body?: string; throw?: boolean };
export type RequestUrlResponse = { status: number; json: any; text: string };
