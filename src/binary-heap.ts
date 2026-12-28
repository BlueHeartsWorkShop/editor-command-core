export class BinaryHeap<T> {
  private items: T[] = [];

  constructor(private readonly comparator: (a: T, b: T) => number) {}

  get size(): number {
    return this.items.length;
  }

  get isEmpty(): boolean {
    return this.size === 0;
  }

  peek(): T | undefined {
    return this.items[0];
  }

  push(item: T): void {
    this.items.push(item);
    this.siftUp(this.size - 1);
  }

  pop(): T | undefined {
    if (this.isEmpty) return undefined;
    const first = this.at(0);
    const last = this.at(this.size - 1);
    this.items.pop();
    if (!this.isEmpty) {
      this.items[0] = last;
      this.siftDown(0);
    }
    return first;
  }

  clear(): void {
    this.items = [];
  }

  toArray(): T[] {
    return this.items.slice();
  }

  find(predicate: (item: T) => boolean): T | undefined {
    return this.items.find(predicate);
  }

  removeWhere(predicate: (item: T) => boolean): T[] {
    const removed: T[] = [];
    const kept: T[] = [];
    for (const item of this.items) {
      (predicate(item) ? removed : kept).push(item);
    }
    if (removed.length > 0) {
      this.items = kept;
      for (let index = Math.floor(this.size / 2) - 1; index >= 0; index--) {
        this.siftDown(index);
      }
    }
    return removed;
  }

  replaceWhere(predicate: (item: T) => boolean, updater: (item: T) => T): boolean {
    const index = this.items.findIndex(predicate);
    if (index < 0) return false;
    this.items[index] = updater(this.at(index));
    this.siftDown(this.siftUp(index));
    return true;
  }

  private at(index: number): T {
    // All callers check the index or derive it from an occupied heap position.
    return this.items[index] as T;
  }

  private siftUp(index: number): number {
    const item = this.at(index);
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      const parentItem = this.at(parent);
      if (this.comparator(item, parentItem) >= 0) break;
      this.items[index] = parentItem;
      index = parent;
    }
    this.items[index] = item;
    return index;
  }

  private siftDown(index: number): void {
    const item = this.at(index);
    while (index * 2 + 1 < this.size) {
      let child = index * 2 + 1;
      if (child + 1 < this.size && this.comparator(this.at(child + 1), this.at(child)) < 0) {
        child++;
      }
      const childItem = this.at(child);
      if (this.comparator(item, childItem) <= 0) break;
      this.items[index] = childItem;
      index = child;
    }
    this.items[index] = item;
  }
}
