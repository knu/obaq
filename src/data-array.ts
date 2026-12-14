type Selector<T, U> = (value: T, index: number, values: T[]) => U;
type Comparator<T> = (left: T, right: T) => number;

export function compareValues(left: unknown, right: unknown): number {
  if (left === right) return 0;
  if (left == null) return right == null ? 0 : -1;
  if (right == null) return 1;
  const a = comparable(left);
  const b = comparable(right);
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let index = 0; index < Math.min(a.length, b.length); index++) {
      const order = compareValues(a[index], b[index]);
      if (order) return order;
    }
    return a.length - b.length;
  }
  if (isRecord(a) && isRecord(b)) {
    const leftKeys = Object.keys(a).sort();
    const rightKeys = Object.keys(b).sort();
    const order = compareValues(leftKeys, rightKeys);
    if (order) return order;
    return compareValues(
      leftKeys.map((key) => a[key]),
      rightKeys.map((key) => b[key])
    );
  }
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean")
    return Number(a) - Number(b);
  const typeOrder = (typeof a).localeCompare(typeof b);
  return typeOrder || String(a).localeCompare(String(b));
}

function comparable(value: NonNullable<unknown>) {
  if (value instanceof DataArray) return value.array();
  return typeof value.valueOf === "function" ? value.valueOf() : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === "[object Object]";
}

export class DataArray<T> implements Iterable<T> {
  readonly [index: number]: T | undefined;

  constructor(private readonly values: T[]) {
    return new Proxy(this, {
      get(target, property, receiver) {
        if (Reflect.has(target, property)) {
          return Reflect.get(target, property, receiver);
        }
        if (typeof property !== "string") return undefined;
        if (/^(0|[1-9]\d*)$/.test(property)) return values[Number(property)];
        return target.to(property);
      },
    });
  }

  get length() {
    return this.values.length;
  }

  [Symbol.iterator]() {
    return this.values[Symbol.iterator]();
  }

  array() {
    return this.values.slice();
  }

  toJSON() {
    return this.values;
  }

  where(predicate: Selector<T, boolean>) {
    return new DataArray(this.values.filter(predicate));
  }

  filter(predicate: Selector<T, boolean>) {
    return this.where(predicate);
  }

  map<U>(selector: Selector<T, U>) {
    return new DataArray(this.values.map(selector));
  }

  flatMap<U>(selector: Selector<T, U[] | DataArray<U>>) {
    return new DataArray(
      this.values.flatMap((value, index, values) => {
        const result = selector(value, index, values);
        return result instanceof DataArray ? result.array() : result;
      })
    );
  }

  to(key: string) {
    return this.flatMap((value) => {
      const field = (value as Record<string, unknown> | null)?.[key];
      if (field == null) return [];
      return Array.isArray(field) || field instanceof DataArray
        ? field
        : [field];
    });
  }

  expand(key: string) {
    const seen = new Set<unknown>();
    const visit = (value: unknown) => {
      if (seen.has(value)) return;
      seen.add(value);
      const children = (value as Record<string, unknown> | null)?.[key];
      if (Array.isArray(children) || children instanceof DataArray) {
        children.forEach(visit);
      }
    };
    this.forEach(visit);
    return new DataArray([...seen]);
  }

  slice(start?: number, end?: number) {
    return new DataArray(this.values.slice(start, end));
  }

  limit(count: number) {
    return this.slice(0, Math.max(0, count));
  }

  concat(other: Iterable<T>) {
    return new DataArray([...this, ...other]);
  }

  sort<U>(
    selector: Selector<T, U>,
    direction: "asc" | "desc" = "asc",
    comparator: Comparator<U> = compareValues
  ) {
    const rows = this.sortedEntries(selector, comparator, direction);
    return new DataArray(rows.map(({ value }) => value));
  }

  groupBy<U>(
    selector: Selector<T, U>,
    comparator: Comparator<U> = compareValues
  ) {
    const groups: { key: U; rows: T[] }[] = [];
    for (const { value, key } of this.sortedEntries(selector, comparator)) {
      const group = groups.at(-1);
      if (group && comparator(group.key, key) === 0) {
        group.rows.push(value);
      } else {
        groups.push({ key, rows: [value] });
      }
    }
    return new DataArray(
      groups.map(({ key, rows }) => ({ key, rows: new DataArray(rows) }))
    );
  }

  distinct<U>(
    selector?: Selector<T, U>,
    comparator: Comparator<U | T> = compareValues
  ) {
    const groups = this.groupBy<U | T>(
      selector ?? ((value) => value),
      comparator
    );
    return groups.map(({ rows }) => rows.first());
  }

  find(predicate: Selector<T, boolean>) {
    return this.values.find(predicate);
  }

  findIndex(predicate: Selector<T, boolean>) {
    return this.values.findIndex(predicate);
  }

  indexOf(value: T, fromIndex = 0) {
    const start =
      fromIndex < 0 ? Math.max(this.length + fromIndex, 0) : fromIndex;
    return this.values.findIndex(
      (item, index) => index >= start && compareValues(item, value) === 0
    );
  }

  includes(value: T) {
    return this.indexOf(value) !== -1;
  }

  every(predicate: Selector<T, boolean>) {
    return this.values.every(predicate);
  }

  some(predicate: Selector<T, boolean>) {
    return this.values.some(predicate);
  }

  none(predicate: Selector<T, boolean>) {
    return !this.some(predicate);
  }

  forEach(callback: Selector<T, void>) {
    this.values.forEach(callback);
  }

  join(separator = ", ") {
    return this.values.join(separator);
  }

  first() {
    return this.values[0];
  }

  last() {
    return this.values.at(-1);
  }

  sum(this: DataArray<number>) {
    return this.values.reduce((total, value) => total + value, 0);
  }

  avg(this: DataArray<number>) {
    return this.sum() / this.length;
  }

  min(this: DataArray<number>) {
    return this.values.reduce((min, value) => Math.min(min, value), Infinity);
  }

  max(this: DataArray<number>) {
    return this.values.reduce((max, value) => Math.max(max, value), -Infinity);
  }

  private sortedEntries<U>(
    selector: Selector<T, U>,
    comparator: Comparator<U>,
    direction: "asc" | "desc" = "asc"
  ) {
    const sign = direction === "desc" ? -1 : 1;
    return this.values
      .map((value, index, values) => ({
        value,
        key: selector(value, index, values),
      }))
      .sort((left, right) => sign * comparator(left.key, right.key));
  }
}
