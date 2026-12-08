import type { DocId } from "../../../Indexing/Types";
import { compareDocId } from "../../../Indexing/docId";

/** Ordinary in-memory storage index, maintained on canonical map mutations.
 * Binary seek copies only a bounded page; it stores no request or cursor state. */
export class OrderedKeyMap<Key extends DocId, Value> extends Map<Key, Value> {
  private keysInOrder: Key[] = [];
  constructor(
    private readonly compare: (a: Key, b: Key) => number = compareDocId,
  ) {
    super();
  }
  private lowerBound(key: Key, inclusive: boolean): number {
    let lower = 0,
      upper = this.keysInOrder.length;
    while (lower < upper) {
      const middle = lower + Math.floor((upper - lower) / 2),
        comparison = this.compare(this.keysInOrder[middle], key);
      if (comparison < 0 || (!inclusive && comparison === 0))
        lower = middle + 1;
      else upper = middle;
    }
    return lower;
  }
  override set(key: Key, value: Value): this {
    if (!this.has(key))
      this.keysInOrder.splice(this.lowerBound(key, true), 0, key);
    return super.set(key, value);
  }
  override delete(key: Key): boolean {
    if (!this.has(key)) return false;
    this.keysInOrder.splice(this.lowerBound(key, true), 1);
    return super.delete(key);
  }
  override clear(): void {
    this.keysInOrder = [];
    super.clear();
  }
  /** Inclusive bounds, exclusive logical seek; no client offset. */
  page(options: {
    limit: number;
    after?: Key;
    reverse?: boolean;
    lower?: Key;
    upper?: Key;
  }): { values: Value[]; hasMore: boolean } {
    const { after, reverse, lower, upper, limit } = options;
    const minimum = lower === undefined ? 0 : this.lowerBound(lower, true);
    const maximum =
      upper === undefined
        ? this.keysInOrder.length
        : this.lowerBound(upper, false);
    let position = reverse
      ? Math.min(
          maximum - 1,
          after === undefined ? maximum - 1 : this.lowerBound(after, true) - 1,
        )
      : Math.max(
          minimum,
          after === undefined ? minimum : this.lowerBound(after, false),
        );
    const values: Value[] = [];
    while (position >= minimum && position < maximum && values.length < limit) {
      values.push(this.get(this.keysInOrder[position])!);
      position += reverse ? -1 : 1;
    }
    return { values, hasMore: position >= minimum && position < maximum };
  }
}
