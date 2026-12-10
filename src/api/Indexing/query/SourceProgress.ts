/**
 * Detect repeated opaque receipts with constant memory. Brent's algorithm
 * retains a checkpoint at exponentially increasing distances.
 */
export class SourceProgress {
  private checkpoint?: string;
  private distance = 0;
  private span = 1;

  constructor(private readonly fail: () => never) {}

  advance(previous: string | undefined, next: string | undefined): void {
    if (next === undefined) return;
    if (!next || next === previous || next === this.checkpoint) this.fail();
    if (++this.distance === this.span) {
      this.checkpoint = next;
      this.distance = 0;
      this.span *= 2;
    }
  }
}
