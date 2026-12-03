/** Trailing-edge debounce: fires once, `ms` after the last trigger(). */
export class Debouncer {
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private fn: () => void, private ms: number) {}

  trigger(): void {
    this.cancel();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.fn();
    }, this.ms);
  }

  cancel(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}
