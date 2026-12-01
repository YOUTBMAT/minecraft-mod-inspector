import { describe, expect, it } from "vitest";
import { parseCrashReport } from "./crashLogParser";

describe("parseCrashReport", () => {
  it("detecta OutOfMemoryError", () => {
    expect(parseCrashReport("java.lang.OutOfMemoryError: Java heap space").type).toBe("OUT_OF_MEMORY");
  });

  it("detecta versão Java incompatível", () => {
    const log = "UnsupportedClassVersionError: class file version 65.0 while current runtime recognizes 61.0";
    expect(parseCrashReport(log).type).toBe("JAVA_VERSION_MISMATCH");
  });

  it("detecta conflito Mixin", () => {
    const log = "org.spongepowered.asm.mixin.transformer.throwables.MixinApplyError: Mixin [sodium.mixins.json:ExampleMixin]";
    expect(parseCrashReport(log).type).toBe("MIXIN_CONFLICT");
  });

  it("detecta arquivo ZIP corrompido", () => {
    expect(parseCrashReport("java.util.zip.ZipException: invalid CEN header bad.jar").type).toBe("CORRUPTED_MOD_FILE");
  });
});
