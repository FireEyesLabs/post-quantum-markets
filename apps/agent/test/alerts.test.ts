import { describe, expect, it } from "vitest";

import { AlertStore } from "../src/alerts.js";

/** The subset of Durable Object storage the alert store uses, backed by a Map. */
function memoryStorage(): DurableObjectStorage {
  const map = new Map<string, unknown>();
  return {
    get: (key: string) => Promise.resolve(map.get(key)),
    put: (key: string, value: unknown) => {
      map.set(key, value);
      return Promise.resolve();
    },
    delete: (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) map.delete(key);
      return Promise.resolve(true);
    },
    list: ({ prefix }: { prefix: string }) =>
      Promise.resolve(new Map([...map].filter(([key]) => key.startsWith(prefix)))),
  } as unknown as DurableObjectStorage;
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 6, 12, minute));

describe("AlertStore", () => {
  it("refreshes one alert per key and counts repeats", async () => {
    const alerts = new AlertStore(memoryStorage());
    await alerts.raise("float-low", "info", "low", at(0));
    await alerts.raise("float-low", "warning", "still low", at(1));
    const [alert] = await alerts.list();
    expect(alert).toMatchObject({
      level: "warning",
      message: "still low",
      count: 2,
      firstSeenAt: at(0).toISOString(),
      lastSeenAt: at(1).toISOString(),
      resolvedAt: null,
    });
  });

  it("resolves, then starts a fresh alert if the condition returns", async () => {
    const alerts = new AlertStore(memoryStorage());
    await alerts.raise("lp-error", "warning", "boom", at(0));
    await alerts.clear("lp-error", at(2));
    expect((await alerts.list())[0]?.resolvedAt).toBe(at(2).toISOString());
    await alerts.raise("lp-error", "warning", "boom again", at(3));
    expect((await alerts.list())[0]).toMatchObject({ count: 1, firstSeenAt: at(3).toISOString() });
  });

  it("lists active alerts by severity before resolved ones, and prunes old resolved ones", async () => {
    const alerts = new AlertStore(memoryStorage());
    for (let i = 0; i < 25; i++) {
      await alerts.raise(`old-${String(i)}`, "info", "old", at(0));
      await alerts.clear(`old-${String(i)}`, at(i + 1));
    }
    await alerts.raise("a", "info", "info", at(30));
    await alerts.raise("b", "critical", "critical", at(29));
    const list = await alerts.list();
    expect(list.slice(0, 2).map((a) => a.key)).toEqual(["b", "a"]);
    expect(list).toHaveLength(22);
    expect((await alerts.list()).filter((a) => a.resolvedAt !== null)).toHaveLength(20);
  });
});
