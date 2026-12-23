import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { gunzipSync, gzipSync } from "node:zlib";

// Redis über fetch simuliert (GET + Speichern-Skript); Anmeldung aus (getestet in _auth.test.js)
const db = new Map();
let handler;
beforeAll(async () => {
  process.env.UPSTASH_REDIS_REST_URL = "http://redis";
  process.env.UPSTASH_REDIS_REST_TOKEN = "t";
  process.env.SYNC_AUTH = "aus";
  vi.stubGlobal("fetch", async (_u, init) => {
    const [cmd, ...a] = JSON.parse(init.body);
    let result = null;
    if (cmd === "GET") result = db.get(a[0]) ?? null;
    if (cmd === "EVAL") {
      const [, , daten, version, , , , base, gz] = a;
      const cur = Number(db.get(version) ?? 0);
      if (base !== "" && Number(base) !== cur) result = [0, cur];
      else { db.set(daten, JSON.stringify({ gz, version: cur + 1 })); db.set(version, cur + 1); result = [1, cur + 1]; }
    }
    return { ok: true, json: async () => ({ result }) };
  });
  handler = (await import("./sync.js")).default;
});
afterAll(() => { vi.unstubAllGlobals(); delete process.env.SYNC_AUTH; });

const pack = o => gzipSync(JSON.stringify(o)).toString("base64");
const inhalt = r => JSON.parse(gunzipSync(Buffer.from(r.body.gz, "base64")).toString());
const aufruf = async (method, body, host = "app.vercel.app") => {
  const r = { code: 200, headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; } };
  await handler({ method, query: { projectId: "P" }, body, headers: { host } }, r);
  return r;
};

describe("Trennung Dev/Prod (api/sync)", () => {
  beforeEach(() => { db.clear(); db.set("4dsim:P", JSON.stringify({ gz: pack({ s: "prod" }), version: 7 })); db.set("4dsim-version:P", 7); });
  afterEach(() => { delete process.env.VERCEL_ENV; });

  it("Produktion nutzt die bisherigen Schlüssel", async () => {
    process.env.VERCEL_ENV = "production";
    const r = await aufruf("GET");
    expect(r.headers["X-Speicher"]).toBe("prod");
    expect(r.body.version).toBe(7);
    expect((await aufruf("POST", { gz: pack({ s: "neu" }), baseVersion: 7 })).body.version).toBe(8);
    expect([...db.keys()].some(k => k.startsWith("dev-"))).toBe(false);
  });
  it("Dev startet mit einer Kopie von Prod und speichert nur bei sich", async () => {
    process.env.VERCEL_ENV = "preview";
    const vorher = db.get("4dsim:P");
    const r = await aufruf("GET");
    expect(r.headers["X-Speicher"]).toBe("dev");
    expect(inhalt(r)).toEqual({ s: "prod" });
    expect(r.body.version).toBe(0);
    expect((await aufruf("POST", { gz: pack({ s: "dev" }), baseVersion: 0 })).body.version).toBe(1);
    expect(inhalt(await aufruf("GET"))).toEqual({ s: "dev" });
    expect(db.get("4dsim:P")).toBe(vorher);
    expect(db.get("4dsim-version:P")).toBe(7);
  });
  it("erkennt die Branch-Adresse auch ohne VERCEL_ENV", async () => {
    expect((await aufruf("GET", undefined, "app-git-dev-team.vercel.app")).headers["X-Speicher"]).toBe("dev");
  });
});
