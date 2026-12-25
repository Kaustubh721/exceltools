// Named work kept in this browser, such as recipes and saved queries.

export interface Kept {
  name: string;
  savedAt: number;
}

export interface Store<T> {
  load(): T[];
  /** Save under its name, replacing one already called that. Throws if the
   *  browser refuses, so nobody believes work was kept when it was not. */
  save(item: T): void;
  remove(name: string): void;
}

/** @param read turns a stored value back into an item, or null if it is damaged. */
export function createStore<T extends Kept>(key: string, what: string, read: (v: unknown) => T | null): Store<T> {
  const load = (): T[] => {
    try {
      const list: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      return Array.isArray(list) ? list.map(read).filter((x): x is T => x !== null) : [];
    } catch {
      return [];
    }
  };
  return {
    load,
    save(item) {
      const rest = load().filter((x) => x.name !== item.name);
      try {
        localStorage.setItem(key, JSON.stringify([item, ...rest]));
      } catch {
        throw new Error(`This browser did not allow the ${what} to be saved.`);
      }
    },
    remove: (name) => localStorage.setItem(key, JSON.stringify(load().filter((x) => x.name !== name))),
  };
}
