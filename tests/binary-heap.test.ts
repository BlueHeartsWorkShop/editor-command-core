import { describe, expect, it } from "vitest";
import { BinaryHeap } from "../src/queue/binary-heap";

const min = (a: number, b: number) => a - b;

function heapOf(values: number[], comparator = min) {
  const heap = new BinaryHeap<number>(comparator);
  for (const value of values) heap.push(value);
  return heap;
}

function drain<T>(heap: BinaryHeap<T>): T[] {
  const result: T[] = [];
  while (!heap.isEmpty) result.push(heap.pop() as T);
  return result;
}

describe("BinaryHeap", () => {
  const values = [5, 1, 9, 3, 7, 3, 0];

  it("orders as a min heap", () => {
    expect(drain(heapOf(values))).toEqual([0, 1, 3, 3, 5, 7, 9]);
  });

  it("orders as a max heap", () => {
    expect(drain(heapOf(values, (a, b) => b - a))).toEqual([9, 7, 5, 3, 3, 1, 0]);
  });

  it("peeks without removing", () => {
    const heap = heapOf([2, 1]);
    expect(heap.peek()).toBe(1);
    expect(heap.size).toBe(2);
  });

  it("handles empty edge cases", () => {
    const heap = heapOf([]);
    expect(heap.pop()).toBeUndefined();
    expect(heap.peek()).toBeUndefined();
    expect(heap.removeWhere(() => true)).toEqual([]);
    expect(heap.replaceWhere(() => true, (x) => x)).toBe(false);
    expect(heap.isEmpty).toBe(true);
  });

  it("clears", () => {
    const heap = heapOf(values);
    heap.clear();
    expect(heap.size).toBe(0);
  });

  it("removeWhere keeps heap order", () => {
    const heap = heapOf(values);
    expect(heap.removeWhere((x) => x === 3 || x === 0).sort()).toEqual([0, 3, 3]);
    expect(drain(heap)).toEqual([1, 5, 7, 9]);
  });

  it("replaceWhere reorders in both directions", () => {
    const heap = heapOf([1, 4, 6, 8]);
    expect(heap.replaceWhere((x) => x === 8, () => 0)).toBe(true);
    expect(heap.replaceWhere((x) => x === 1, () => 10)).toBe(true);
    expect(drain(heap)).toEqual([0, 4, 6, 10]);
  });
});
