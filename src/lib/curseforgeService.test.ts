import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveCurseForgeMods } from "./curseforgeService";

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.CURSEFORGE_API_KEY;
});

describe("resolveCurseForgeMods", () => {
  it("não reutiliza fallback depois de recuperar a CurseForge", async () => {
    process.env.CURSEFORGE_API_KEY = "test-key";
    let batchCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://api.curseforge.com/v1/mods" && init?.method === "POST") {
        batchCalls += 1;
        if (batchCalls <= 4) {
          return new Response(null, { status: 500 });
        }
        return new Response(JSON.stringify({
          data: [{
            id: 12345,
            name: "Mod Real",
            slug: "mod-real",
            latestFiles: [],
            latestFilesIndexes: [],
          }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.includes("/12345/files")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }));

    const mods = [{ id: "12345", fileId: "100" }];
    const first = await resolveCurseForgeMods(mods, "1.20.4", "fabric");
    const second = await resolveCurseForgeMods(mods, "1.20.4", "fabric");

    expect(first.get("12345")?.displayName).toBe("Mod 12345");
    expect(second.get("12345")?.displayName).toBe("Mod Real");
  }, 10_000);
});
