import JSZip from "jszip";
import type {
  ModAnalysisReport,
  ModrinthIndex,
  PortCandidate,
  PortTargetFormat,
  UnifiedModpack,
} from "@/types";

interface ExportMod {
  id: string;
  version: string;
  fileId?: string | number;
  fileName?: string;
  downloadUrl?: string;
  fileSize?: number;
  sha1?: string;
  sha512?: string;
  sourceFile?: ModrinthIndex["files"][number];
}

export async function exportUpdatedModpack(
  originalPack: UnifiedModpack,
  reports: Record<string, ModAnalysisReport> | Map<string, ModAnalysisReport>,
  sourceArchive?: JSZip,
): Promise<Blob> {
  try {
    const mods = collectUpdatedMods(originalPack, reports);
    const manifest = originalPack.format === "modrinth"
      ? createModrinthManifest(originalPack, mods)
      : createCurseForgeManifest(originalPack, mods);
    const manifestName = originalPack.format === "modrinth"
      ? "modrinth.index.json"
      : "manifest.json";
    const filename = originalPack.format === "modrinth"
      ? "modpack-atualizado.mrpack"
      : "modpack-atualizado.zip";

    const archive = new JSZip();
    archive.file(normalizeZipPath(manifestName), JSON.stringify(manifest, null, 2));
    if (originalPack.format === "curseforge") {
      archive.folder(normalizeZipPath("overrides/"));
    }
    if (sourceArchive) {
      for (const [path, entry] of Object.entries(sourceArchive.files)) {
        if (!entry.dir && (
          path.startsWith("overrides/") ||
          path.startsWith("client-overrides/") ||
          path.startsWith("server-overrides/")
        )) {
          archive.file(path, await entry.async("uint8array"));
        }
      }
    }
    const blob = await archive.generateAsync({ type: "blob" });
    triggerDownload(blob, filename);
    return blob;
  } catch (error) {
    console.error("Falha ao exportar o modpack atualizado:", error);
    throw new Error("Não foi possível exportar o modpack atualizado.", { cause: error });
  }
}

export async function exportPortedModpack(
  packMeta: {
    name: string;
    gameVersion: string;
    loader: UnifiedModpack["loader"];
    loaderVersion: string;
  },
  targetFormat: PortTargetFormat,
  confirmedCandidates: PortCandidate[],
): Promise<void> {
  const mods: ExportMod[] = confirmedCandidates.map((candidate) => ({
    id: candidate.targetId,
    version: targetFormat === "curseforge" ? candidate.fileId ?? "0" : candidate.targetId,
    fileId: candidate.fileId,
    fileName: candidate.fileName,
    downloadUrl: candidate.downloadUrl,
    fileSize: candidate.fileSize,
    sha1: candidate.sha1,
    sha512: candidate.sha512,
  }));
  const pseudoPack: UnifiedModpack = {
    format: targetFormat,
    name: packMeta.name,
    gameVersion: packMeta.gameVersion,
    loader: packMeta.loader,
    loaderVersion: packMeta.loaderVersion,
    mods: [],
  };
  const manifest = targetFormat === "modrinth"
    ? createModrinthManifest(pseudoPack, mods)
    : createCurseForgeManifest(pseudoPack, mods);
  const archive = new JSZip();
  archive.file(
    targetFormat === "modrinth" ? "modrinth.index.json" : "manifest.json",
    JSON.stringify(manifest, null, 2),
  );
  triggerDownload(
    await archive.generateAsync({ type: "blob" }),
    targetFormat === "modrinth" ? "modpack-portado.mrpack" : "modpack-portado.zip",
  );
}

export function collectUpdatedMods(
  originalPack: UnifiedModpack,
  reports: Record<string, ModAnalysisReport> | Map<string, ModAnalysisReport>,
): ExportMod[] {
  const getReport = (id: string) =>
    reports instanceof Map ? reports.get(id) : reports[id];
  const mods = originalPack.mods.map((mod) => {
    const report = getReport(mod.id);
    const shouldUpdate =
      report?.status === "SAFE_UPDATE" ||
      report?.status === "CASCADING_REQUIRED";
    return {
      id: mod.id,
      version: shouldUpdate ? report?.latestVersion ?? String(mod.fileId ?? "unknown") : String(mod.fileId ?? "unknown"),
      fileId: shouldUpdate ? report?.latestFile?.fileId ?? mod.fileId : mod.fileId,
      fileName: shouldUpdate ? report?.latestFile?.fileName : mod.sourceFile?.path.split("/").pop(),
      downloadUrl: shouldUpdate ? report?.latestFile?.url : mod.sourceFile?.downloads[0],
      fileSize: shouldUpdate ? report?.latestFile?.fileSize : mod.sourceFile?.fileSize,
      sha1: shouldUpdate ? report?.latestFile?.sha1 : mod.sourceFile?.hashes?.sha1,
      sha512: shouldUpdate ? report?.latestFile?.sha512 : mod.sourceFile?.hashes?.sha512,
      sourceFile: mod.sourceFile,
    };
  });
  return mods;
}

export function createModrinthManifest(
  originalPack: UnifiedModpack,
  mods: ExportMod[] = [],
): ModrinthIndex {
  if (mods.length === 0) {
    mods = originalPack.mods.map((mod) => ({
      id: mod.id,
      version: String(mod.fileId ?? "unknown"),
      fileId: mod.fileId,
      sourceFile: mod.sourceFile,
      downloadUrl: mod.sourceFile?.downloads[0],
      fileSize: mod.sourceFile?.fileSize,
      sha1: mod.sourceFile?.hashes?.sha1,
      sha512: mod.sourceFile?.hashes?.sha512,
      fileName: mod.sourceFile?.path.split("/").pop(),
    }));
  }
  const loaderKey = {
    fabric: "fabric-loader",
    forge: "forge",
    neoforge: "neoforge",
    quilt: "quilt-loader",
  }[originalPack.loader];
  return {
    formatVersion: 1,
    game: "minecraft",
    name: originalPack.name,
    versionId: originalPack.version ?? `${originalPack.name}-updated`,
    dependencies: {
      minecraft: originalPack.gameVersion,
      [loaderKey]: originalPack.loaderVersion,
    },
    files: mods.flatMap((mod) => mod.sourceFile
      ? [mod.sourceFile]
      : mod.downloadUrl
        ? [{
            path: `mods/${mod.fileName ?? `${mod.id}-${mod.version}.jar`}`,
            downloads: [mod.downloadUrl],
            fileSize: mod.fileSize ?? 0,
            hashes: { sha1: mod.sha1 ?? "", sha512: mod.sha512 ?? "" },
          }]
        : []),
  };
}

function createCurseForgeManifest(originalPack: UnifiedModpack, mods: ExportMod[]) {
  const files = mods.flatMap((mod) => {
    const projectID = toPositiveNumericId(mod.id);
    const fileID = toPositiveNumericId(mod.fileId);
    return projectID && fileID ? [{ projectID, fileID, required: true }] : [];
  });
  return {
    manifestType: "minecraftModpack",
    manifestVersion: 1,
    name: originalPack.name,
    version: originalPack.version ?? "1.0.0",
    author: originalPack.author ?? "Minecraft Mod Inspector",
    minecraft: {
      version: originalPack.gameVersion,
      modLoaders: [{
        id: `${originalPack.loader}-${originalPack.loaderVersion}`,
        primary: true,
      }],
    },
    files,
    overrides: "overrides",
  };
}

function toPositiveNumericId(value: string | number | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function normalizeZipPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\/+/, "");
}

function triggerDownload(blob: Blob, filename: string): void {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") {
    return;
  }
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}
