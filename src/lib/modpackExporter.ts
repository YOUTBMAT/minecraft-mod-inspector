import JSZip from "jszip";
import type {
  CurseForgeManifest,
  ModAnalysisReport,
  ModrinthIndex,
  PortCandidate,
  PortTargetFormat,
  UnifiedModpack,
} from "@/types";

type ReportCollection =
  | Map<string, ModAnalysisReport>
  | Record<string, ModAnalysisReport>;

export function createModrinthManifest(packInfo: UnifiedModpack): ModrinthIndex {
  return createModrinthIndex(packInfo, collectUpdatedMods(packInfo, new Map()));
}

export function collectUpdatedMods(
  packInfo: UnifiedModpack,
  reports: Map<string, ModAnalysisReport>,
): UnifiedModpack["mods"] {
  return packInfo.mods.map((mod) => {
    const report = reports.get(mod.id);
    if (
      report &&
      (report.status === "SAFE_UPDATE" || report.status === "CASCADING_REQUIRED") &&
      report.latestFile
    ) {
      const path = mod.sourceFile?.path ?? `mods/${report.latestFile.fileName}`;
      return {
        ...mod,
        sourceFile: {
          path,
          downloads: [report.latestFile.url],
          hashes: {
            ...(report.latestFile.sha1 ? { sha1: report.latestFile.sha1 } : {}),
            ...(report.latestFile.sha512 ? { sha512: report.latestFile.sha512 } : {}),
          },
          fileSize: report.latestFile.fileSize,
          env: mod.sourceFile?.env,
        },
      };
    }
    return mod;
  });
}

export async function exportUpdatedModpack(
  packInfo: UnifiedModpack,
  reports: ReportCollection,
  sourceArchive?: JSZip,
  addedDependencies?: UnifiedModpack["mods"],
): Promise<Blob> {
  const blob = await buildModpackArchive(
    packInfo,
    toReportMap(reports),
    sourceArchive,
    addedDependencies,
  );
  downloadInBrowser(
    blob,
    packInfo.format === "modrinth" ? "modpack-atualizado.mrpack" : "modpack-atualizado.zip",
  );
  return blob;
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
  const pack: UnifiedModpack = {
    format: targetFormat,
    name: packMeta.name,
    gameVersion: packMeta.gameVersion,
    loader: packMeta.loader,
    loaderVersion: packMeta.loaderVersion,
    mods: confirmedCandidates.map((candidate) => ({
      id: candidate.targetId,
      fileId: candidate.fileId,
      name: candidate.targetName,
      ...(targetFormat === "modrinth"
        ? {
            sourceFile: {
              path: `mods/${candidate.fileName}`,
              downloads: candidate.downloadUrl ? [candidate.downloadUrl] : [],
              fileSize: candidate.fileSize,
              hashes: {
                ...(candidate.sha1 ? { sha1: candidate.sha1 } : {}),
                ...(candidate.sha512 ? { sha512: candidate.sha512 } : {}),
              },
            },
          }
        : {}),
    })),
  };
  const blob = await buildModpackArchive(pack, new Map());
  downloadInBrowser(
    blob,
    targetFormat === "modrinth" ? "modpack-portado.mrpack" : "modpack-portado.zip",
  );
}

async function buildModpackArchive(
  packInfo: UnifiedModpack,
  reports: Map<string, ModAnalysisReport>,
  sourceArchive?: JSZip,
  addedDependencies?: UnifiedModpack["mods"],
): Promise<Blob> {
  const mods = [
    ...collectUpdatedMods(packInfo, reports),
    ...(addedDependencies ?? []),
  ];
  const missingDependencies = getMissingDependencies(reports, mods, packInfo.format);
  const archive = new JSZip();

  if (packInfo.format === "modrinth") {
    const manifest = createModrinthIndex(packInfo, [
      ...mods,
      ...missingDependencies,
    ]);
    archive.file("modrinth.index.json", JSON.stringify(manifest, null, 2));
  } else {
    const manifest: CurseForgeManifest = {
      name: packInfo.name,
      author: packInfo.author ?? "Minecraft Mod Inspector",
      version: packInfo.version ?? "1.0.0",
      minecraft: {
        version: packInfo.gameVersion,
        modLoaders: [{
          id: `${packInfo.loader}-${packInfo.loaderVersion}`,
          primary: true,
        }],
      },
      files: [...mods, ...missingDependencies].flatMap((mod) =>
        mod.fileId !== undefined && /^\d+$/.test(String(mod.fileId))
          ? [{
              projectID: Number(mod.id),
              fileID: Number(mod.fileId),
              required: true,
            }]
          : [],
      ),
    };
    archive.file("manifest.json", JSON.stringify(manifest, null, 2));
  }

  if (sourceArchive) {
    for (const folder of ["overrides/", "client-overrides/", "server-overrides/"]) {
      for (const [path, entry] of Object.entries(sourceArchive.files)) {
        if (entry.dir || !path.startsWith(folder)) continue;
        archive.file(path, await entry.async("uint8array"));
      }
    }
  }

  return archive.generateAsync({ type: "blob" });
}

function createModrinthIndex(
  packInfo: UnifiedModpack,
  mods: UnifiedModpack["mods"],
): ModrinthIndex {
  const dependencies: ModrinthIndex["dependencies"] = {
    minecraft: packInfo.gameVersion,
  };
  dependencies[
    packInfo.loader === "quilt" ? "quilt-loader" :
      packInfo.loader === "neoforge" ? "neoforge" :
        packInfo.loader === "forge" ? "forge" : "fabric-loader"
  ] = packInfo.loaderVersion;

  return {
    formatVersion: 1,
    game: "minecraft",
    name: packInfo.name,
    versionId: packInfo.version ?? "1",
    dependencies,
    files: mods.flatMap((mod) => mod.sourceFile ? [mod.sourceFile] : []),
  };
}

function getMissingDependencies(
  reports: Map<string, ModAnalysisReport>,
  mods: UnifiedModpack["mods"],
  format: UnifiedModpack["format"],
): UnifiedModpack["mods"] {
  const existingIds = new Set(mods.map((mod) => mod.id));
  const missing: UnifiedModpack["mods"] = [];
  for (const report of reports.values()) {
    if (report.status !== "MISSING_DEPENDENCY") continue;
    for (const id of report.requiredNewMods) {
      if (existingIds.has(id)) continue;
      existingIds.add(id);
      missing.push({
        id,
        ...(format === "modrinth"
          ? {
              sourceFile: {
                path: `mods/${id}-unknown.jar`,
                downloads: [],
                fileSize: 0,
                hashes: { sha1: "", sha512: "" },
              },
            }
          : {}),
      });
    }
  }
  return missing;
}

function toReportMap(reports: ReportCollection): Map<string, ModAnalysisReport> {
  return reports instanceof Map ? reports : new Map(Object.entries(reports));
}

function downloadInBrowser(blob: Blob, filename: string): void {
  if (typeof document === "undefined") return;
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
