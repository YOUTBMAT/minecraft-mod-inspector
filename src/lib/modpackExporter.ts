import JSZip from "jszip";
import type {
  CurseForgeManifest,
  ModAnalysisReport,
  ModrinthIndex,
  UnifiedModpack,
} from "@/types";

export function createModrinthManifest(packInfo: UnifiedModpack): ModrinthIndex {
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
    files: collectUpdatedMods(packInfo, new Map()).map((mod) => mod.sourceFile).filter(
      (file): file is ModrinthIndex["files"][number] => file !== undefined,
    ),
  };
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
  reports: Map<string, ModAnalysisReport>,
  sourceArchive?: JSZip,
  addedDependencies?: UnifiedModpack["mods"],
): Promise<Blob> {
  const archive = new JSZip();
  const mods = [
    ...collectUpdatedMods(packInfo, reports),
    ...(addedDependencies ?? []),
  ];

  if (packInfo.format === "modrinth") {
    const dependencies: ModrinthIndex["dependencies"] = {
      minecraft: packInfo.gameVersion,
    };
    dependencies[
      packInfo.loader === "quilt" ? "quilt-loader" :
        packInfo.loader === "neoforge" ? "neoforge" :
          packInfo.loader === "forge" ? "forge" : "fabric-loader"
    ] = packInfo.loaderVersion;
    const manifest: ModrinthIndex = {
      formatVersion: 1,
      game: "minecraft",
      name: packInfo.name,
      versionId: packInfo.version ?? "1",
      dependencies,
      files: mods.flatMap((mod) => mod.sourceFile ? [mod.sourceFile] : []),
    };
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
      files: mods.flatMap((mod) =>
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
