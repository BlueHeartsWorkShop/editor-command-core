/** Fixed-capacity buffer that retains the most recent items. */
export class RingBuffer<T> {
  private readonly items: T[];
  private head = 0;
  private count = 0;
  private revision = 0;

  constructor(readonly capacity: number) {
    this.items = new Array<T>(capacity);
  }

  get version(): number {
    return this.revision;
  }

  push(item: T): void {
    if (this.capacity === 0) return;
    this.items[(this.head + this.count) % this.capacity] = item;
    if (this.count < this.capacity) {
      this.count++;
    } else {
      this.head = (this.head + 1) % this.capacity;
    }
    this.revision++;
  }

  toArray(): T[] {
    const result = new Array<T>(this.count);
    for (let i = 0; i < this.count; i++) {
      result[i] = this.items[(this.head + i) % this.capacity]!;
    }
    return result;
  }
}
