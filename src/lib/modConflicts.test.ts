import { describe, expect, it } from "vitest";
import { detectKnownConflicts } from "./modConflicts";

describe("detectKnownConflicts", () => {
  it("não cria falso positivo para Forge Config API Port em Fabric", () => {
    expect(detectKnownConflicts([
      { id: "fabric-api", name: "Fabric API", slug: "fabric-api" },
      { id: "forge-config-api-port", name: "Forge Config API Port", slug: "forge-config-api-port" },
    ], "fabric")).toEqual([]);
  });

  it("detecta minimapas por nomes com pontuação", () => {
    const warnings = detectKnownConflicts([
      { id: "journeymap", name: "JourneyMap", slug: "journeymap" },
      { id: "xaeros-minimap", name: "Xaero's Minimap", slug: "xaeros-minimap" },
    ]);
    expect(warnings.some((warning) => warning.ruleId === "duplicate-minimap-mods")).toBe(true);
  });
});
