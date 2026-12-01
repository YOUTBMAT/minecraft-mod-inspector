import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/curseforgeService", () => ({
  FABRIC_BRIDGE_PROJECT_IDS: ["890127", "889079"],
  FABRIC_BRIDGE_PROJECT_SLUGS: {
    "sinytra-connector": "Sinytra Connector",
    "forgified-fabric-api": "Forgified Fabric API",
  },
  resolveCurseForgeMods: vi.fn().mockResolvedValue(new Map()),
  resolveCurseForgeModsBySlug: vi.fn().mockResolvedValue(new Map()),
  resolveCurseForgeProjectNames: vi.fn().mockResolvedValue(new Map()),
  resolveRecommendedModLoaderVersion: vi.fn().mockResolvedValue("20.4.237"),
}));

vi.mock("@/lib/modrinthService", () => ({
  resolveModrinthInstalledVersions: vi.fn().mockResolvedValue(new Map()),
  resolveModrinthProjectMeta: vi.fn().mockResolvedValue(new Map()),
}));

import { POST } from "./route";

describe("POST /api/analyze-pack", () => {
  it("retorna 400 para JSON vazio", async () => {
    const response = await POST(new Request("http://localhost/api/analyze-pack", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }));
    expect(response.status).toBe(400);
  });

  it("preserva NeoForge 20.4.237 no Minecraft 1.20.4", async () => {
    const manifest = {
      name: "Teste",
      author: "Autor",
      version: "1.0",
      minecraft: {
        version: "1.20.4",
        modLoaders: [{ id: "neoforge-20.4.237", primary: true }],
      },
      files: [],
    };
    const response = await POST(new Request("http://localhost/api/analyze-pack", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(manifest),
    }));
    expect(response.status).toBe(200);
    expect((await response.json()).packInfo.loaderVersion).toBe("20.4.237");
  });
});
