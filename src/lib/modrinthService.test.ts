import { afterEach, describe, expect, it, vi } from "vitest";
import { checkModrinthUpdate } from "./modrinthService";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("checkModrinthUpdate", () => {
  it("distingue 404 de falha temporária", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    await expect(checkModrinthUpdate("missing", "1.20.4", "fabric")).resolves.toMatchObject({ kind: "not_found" });
  });

  it("não considera 500 como não encontrado", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 500 })));
    await expect(checkModrinthUpdate("transient", "1.20.4", "fabric")).resolves.toMatchObject({ kind: "error" });
  });
});
