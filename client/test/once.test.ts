// retryableOnce: asked once and shared; a failed ask is asked again; reset forgets a good one.
import { expect, test } from "vitest";
import { retryableOnce } from "../src/shared/once";

test("one ask for every get while it holds; a failure is asked again; reset asks anew", async () => {
  let asks = 0;
  let fail = true;
  const once = retryableOnce(async () => {
    asks++;
    if (fail) throw new Error("line dropped");
    return asks;
  });
  const [a, b] = [once.get(), once.get()];
  expect(a).toBe(b);
  await expect(a).rejects.toThrow("line dropped");
  fail = false;
  expect(await once.get()).toBe(2);
  expect(await once.get()).toBe(2);
  expect(asks).toBe(2);
  once.reset();
  expect(await once.get()).toBe(3);
});

test("a reset while an ask is out: that ask's later failure doesn't drop the newer one", async () => {
  let reject: (e: Error) => void = () => {};
  let n = 0;
  const once = retryableOnce(() => (++n === 1 ? new Promise<number>((_, r) => (reject = r)) : Promise.resolve(n)));
  const first = once.get();
  once.reset();
  expect(await once.get()).toBe(2);
  reject(new Error("late"));
  await expect(first).rejects.toThrow("late");
  expect(await once.get()).toBe(2);
});
