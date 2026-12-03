import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Debouncer } from "../src/vault/debounce";

describe("Debouncer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("collapses rapid triggers into one call", () => {
    const fn = vi.fn();
    const d = new Debouncer(fn, 5000);
    d.trigger();
    vi.advanceTimersByTime(3000);
    d.trigger();
    vi.advanceTimersByTime(3000);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it("cancel prevents the call and it can fire again later", () => {
    const fn = vi.fn();
    const d = new Debouncer(fn, 1000);
    d.trigger();
    d.cancel();
    vi.advanceTimersByTime(2000);
    expect(fn).not.toHaveBeenCalled();
    d.trigger();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
