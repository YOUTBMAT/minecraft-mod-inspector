import { describe, expect, it } from "vitest";
import { extractVersionFromFileName } from "./version-comparator";

describe("extractVersionFromFileName", () => {
  it("remove somente a versão do Minecraft informada", () => {
    expect(extractVersionFromFileName("Mod-1.2.0-mc1.20.1.jar", "1.20.1")).toBe("1.2.0");
    expect(extractVersionFromFileName("modname-1.5.2-forge-1.20.1.jar", "1.20.1")).toBe("1.5.2");
  });

  it("preserva os padrões corretos já existentes", () => {
    expect(extractVersionFromFileName("sodium-fabric-0.5.8+mc1.20.1.jar", "1.20.1")).toBe("0.5.8");
    expect(extractVersionFromFileName("jei-1.20.1-forge-15.20.0.112.jar", "1.20.1")).toBe("15.20.0.112");
  });
});
