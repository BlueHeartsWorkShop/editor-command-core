export type SnapshotSelector<TSnapshot, TSelected> = (snapshot: TSnapshot) => TSelected;
export type EqualityFn<T> = (a: T, b: T) => boolean;

export const identity = <T>(value: T): T => value;