import type { DocId } from "../Types";
import type { VerifiedIndexCandidate } from "./Types";

/** Retain the best distinct requested rows and one lookahead in a max heap. */
export class OrderedPageSelection {
  private readonly heap: VerifiedIndexCandidate[] = [];
  private readonly retained = new Set<DocId>();

  constructor(
    private readonly limit: number,
    private readonly compare: (
      a: VerifiedIndexCandidate,
      b: VerifiedIndexCandidate,
    ) => number,
  ) {}

  get size(): number {
    return this.heap.length;
  }

  add(candidate: VerifiedIndexCandidate): void {
    if (this.retained.has(candidate.id)) return;
    const heap = this.heap;
    if (heap.length <= this.limit) {
      let index = heap.length;
      heap.push(candidate);
      while (index > 0) {
        const parent = Math.floor((index - 1) / 2);
        if (this.compare(heap[parent], candidate) >= 0) break;
        heap[index] = heap[parent];
        index = parent;
      }
      heap[index] = candidate;
    } else {
      if (this.compare(candidate, heap[0]) >= 0) return;
      this.retained.delete(heap[0].id);
      let index = 0;
      while (index * 2 + 1 < heap.length) {
        let child = index * 2 + 1;
        if (
          child + 1 < heap.length &&
          this.compare(heap[child + 1], heap[child]) > 0
        )
          child++;
        if (this.compare(candidate, heap[child]) >= 0) break;
        heap[index] = heap[child];
        index = child;
      }
      heap[index] = candidate;
    }
    this.retained.add(candidate.id);
  }

  sorted(): VerifiedIndexCandidate[] {
    return this.heap.sort(this.compare);
  }
}
