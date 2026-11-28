// A value asked for once and then shared, unless the asking fails: a failed ask is forgotten, so
// the next `get` asks again (the line dropped meanwhile, say). `reset` forgets a good one too (a
// new connection, whose answer may differ).

export interface RetryableOnce<T> {
  get(): Promise<T>;
  reset(): void;
}

export function retryableOnce<T>(ask: () => Promise<T>): RetryableOnce<T> {
  let asked: Promise<T> | null = null;
  return {
    get() {
      if (asked) return asked;
      const p = ask();
      asked = p;
      p.catch(() => {
        if (asked === p) asked = null;
      });
      return p;
    },
    reset() {
      asked = null;
    },
  };
}
