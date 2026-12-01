import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { collectUpdatedMods, createModrinthManifest, exportUpdatedModpack } from "./modpackExporter";

describe("modpackExporter", () => {
  const pack = {
    format: "modrinth" as const,
    name: "Pack",
    gameVersion: "1.20.4",
    loader: "neoforge" as const,
    loaderVersion: "20.4.237",
    mods: [{
      id: "mod-a",
      fileId: "version-a",
      sourceFile: {
        path: "mods/mod-a.jar",
        downloads: ["https://cdn.modrinth.com/mod-a.jar"],
        hashes: { sha1: "abc" },
        fileSize: 10,
      },
    }],
  };

  it("gera manifesto Modrinth válido e preserva arquivo não atualizado", () => {
    const manifest = createModrinthManifest(pack);
    expect(manifest.formatVersion).toBe(1);
    expect(manifest.game).toBe("minecraft");
    expect(manifest.files[0].downloads).toEqual(["https://cdn.modrinth.com/mod-a.jar"]);
  });

  it("não atualiza mod em CONFLICT", () => {
    const mods = collectUpdatedMods(pack, new Map([["mod-a", {
      modId: "mod-a",
      status: "CONFLICT",
      latestVersion: "2.0.0",
      requiredNewMods: [],
      cascadingUpdates: [],
      conflictingMods: [],
      recommendations: [],
      latestFile: {
        url: "https://wrong/mod-a.jar",
        fileName: "mod-a-2.0.0.jar",
      },
    }]]));
    expect(mods[0].sourceFile?.downloads).toEqual(["https://cdn.modrinth.com/mod-a.jar"]);
  });

  it("preserva overrides da archive original", async () => {
    const source = new JSZip();
    source.file("overrides/config/example.txt", "teste");
    const blob = await exportUpdatedModpack(pack, new Map(), source);
    const exported = await JSZip.loadAsync(await blob.arrayBuffer());
    expect(await exported.file("overrides/config/example.txt")?.async("text")).toBe("teste");
  });

  it("mantém o loader NeoForge correto no export CurseForge", async () => {
    const cfPack = {
      format: "curseforge" as const,
      name: "Neo",
      author: "Autor Original",
      version: "2.0",
      gameVersion: "1.20.4",
      loader: "neoforge" as const,
      loaderVersion: "20.4.237",
      mods: [],
    };
    const blob = await exportUpdatedModpack(cfPack, new Map());
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("text"));
    expect(manifest.author).toBe("Autor Original");
    expect(manifest.version).toBe("2.0");
    expect(manifest.minecraft.modLoaders[0].id).toBe("neoforge-20.4.237");
  });
});
