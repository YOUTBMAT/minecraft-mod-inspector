import { NextResponse } from "next/server";
import type { InstalledMod } from "@/types";
import { analyzeModpack } from "@/lib/dependencyResolver";
import { parseModpackManifest } from "@/lib/modpackParser";
import {
  FABRIC_BRIDGE_PROJECT_IDS,
  FABRIC_BRIDGE_PROJECT_SLUGS,
  resolveCurseForgeMods,
  resolveCurseForgeModsBySlug,
  resolveCurseForgeProjectNames,
  resolveRecommendedModLoaderVersion,
} from "@/lib/curseforgeService";
import {
  resolveModrinthInstalledVersions,
  resolveModrinthProjectMeta,
} from "@/lib/modrinthService";
import { extractVersionFromFileName } from "@/lib/modpack/version-comparator";
import { detectKnownConflicts } from "@/lib/modConflicts";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) {
      return NextResponse.json(
        { error: "Envie apenas o JSON do manifesto em application/json." },
        { status: 400 },
      );
    }

    let manifest: unknown;
    try {
      manifest = await request.json();
    } catch {
      return NextResponse.json(
        { error: "O corpo da requisição não contém um JSON válido." },
        { status: 400 },
      );
    }

    let packInfo;
    try {
      packInfo = parseModpackManifest(manifest);
    } catch (error) {
      return NextResponse.json(
        {
          error:
            error instanceof Error
              ? error.message
              : "Manifesto de modpack não reconhecido.",
        },
        { status: 400 },
      );
    }
    const gameVersion = packInfo.gameVersion;
    const loader = packInfo.loader;
    const recommendedLoaderVersion = await resolveRecommendedModLoaderVersion(
      gameVersion,
      loader,
    );
    const loaderVersion = loader === "neoforge"
      ? maxVersion(packInfo.loaderVersion, recommendedLoaderVersion)
      : packInfo.loaderVersion;
    const curseForgeMods = packInfo.format === "curseforge"
      ? await resolveCurseForgeMods(packInfo.mods, gameVersion, loader)
      : undefined;
    const modrinthMeta = packInfo.format === "modrinth"
      ? await resolveModrinthProjectMeta(packInfo.mods.map((mod) => mod.id))
      : undefined;
    const modrinthInstalled = packInfo.format === "modrinth"
      ? await resolveModrinthInstalledVersions(
          packInfo.mods.flatMap((mod) => typeof mod.fileId === "string" ? [mod.fileId] : []),
        )
      : undefined;
    const enrichedPackInfo = {
      ...packInfo,
      loaderVersion,
      // Só sobrescreve quando há valor resolvido; `name: undefined` apagava o
      // nome que já vinha no pack.
      mods: packInfo.mods.map((mod) => {
        const cfMod = curseForgeMods?.get(mod.id);
        const mrTitle = modrinthMeta?.get(mod.id)?.title;
        const mrVersion = modrinthInstalled?.get(String(mod.fileId))?.versionNumber;
        return {
          ...mod,
          ...(cfMod?.displayName ? { name: cfMod.displayName } : {}),
          ...(cfMod?.installedVersion ? { version: cfMod.installedVersion } : {}),
          ...(mrTitle ? { name: mrTitle } : {}),
          ...(mrVersion ? { version: extractVersionFromFileName(mrVersion, gameVersion) } : {}),
        };
      }),
    };
    const installedMods: InstalledMod[] = packInfo.mods.map((mod) => {
      const installedVersion = modrinthInstalled?.get(String(mod.fileId));
      return {
        id: mod.id,
        currentVersion: curseForgeMods?.get(mod.id)?.installedVersion
          ?? (installedVersion
            ? extractVersionFromFileName(installedVersion.versionNumber, gameVersion)
            : packInfo.format === "modrinth" || mod.fileId === undefined
              ? "unknown"
              : String(mod.fileId)),
        name: curseForgeMods?.get(mod.id)?.displayName ?? modrinthMeta?.get(mod.id)?.title,
        ...(installedVersion
          ? { versionId: installedVersion.id, publishedAt: installedVersion.publishedAt }
          : {}),
      };
    });

    const reports = await analyzeModpack(
      installedMods,
      gameVersion,
      loader,
      packInfo.format,
      curseForgeMods,
    );

    const packHasContinuity = packInfo.mods.some((mod) =>
      isContinuityMod(mod.name ?? "", mod.id),
    );
    const requiresFabricBridge = loader === "neoforge" &&
      (packHasContinuity || Array.from(curseForgeMods?.values() ?? []).some(
        (mod) => isContinuityMod(mod.displayName, mod.projectId) ||
          mod.requiresFabricBridge || mod.requiredDependencies.some(
          (dependency) => FABRIC_BRIDGE_PROJECT_IDS.includes(
            dependency.projectId as (typeof FABRIC_BRIDGE_PROJECT_IDS)[number],
          ),
          ),
        ));
    const fabricBridgeMods = requiresFabricBridge
      ? await resolveCurseForgeModsBySlug(
          Object.keys(FABRIC_BRIDGE_PROJECT_SLUGS),
          gameVersion,
          loader,
        )
      : undefined;
    const addedDependencies = [
        ...(curseForgeMods
          ? Array.from(curseForgeMods.values()).flatMap((resolvedMod) => {
              if (packInfo.mods.some((mod) => mod.id === resolvedMod.projectId)) {
                return [];
              }

              return [{
                id: resolvedMod.projectId,
                fileId: resolvedMod.latestFileId,
                name: resolvedMod.displayName,
                version: resolvedMod.latestVersion,
              }];
            })
          : []),
        ...(fabricBridgeMods
          ? Array.from(fabricBridgeMods.values()).flatMap((bridgeMod) => {
              if (!isPositiveNumericId(bridgeMod.latestFileId)) {
                console.warn(
                  `[analyze-pack] Connector sem fileID válido; projeto ${bridgeMod.projectId} não será exportado.`,
                );
                return [];
              }

              return [{
                id: bridgeMod.projectId,
                fileId: Number(bridgeMod.latestFileId),
                name: bridgeMod.displayName,
                version: bridgeMod.latestVersion,
              }];
            })
          : []),
      ].filter(
        (mod, index, mods) => mods.findIndex((candidate) => candidate.id === mod.id) === index,
      );
    const exportPackInfo = {
      ...enrichedPackInfo,
      mods: enrichedPackInfo.mods,
    };

    const conflicts = detectKnownConflicts(
      installedMods.map((mod) => ({
        id: mod.id,
        name: mod.name,
        slug: modrinthMeta?.get(mod.id)?.slug,
      })),
      packInfo.loader,
    );
    const reportModIds = Array.from(reports.values()).flatMap((report) => [
      ...report.requiredNewMods,
      ...report.cascadingUpdates,
      ...report.conflictingMods,
    ]);
    const missingCurseForgeNames = packInfo.format === "curseforge"
      ? await resolveCurseForgeProjectNames(reportModIds)
      : new Map<string, string>();
    const allModrinthMeta = packInfo.format === "modrinth"
      ? await resolveModrinthProjectMeta([
          ...packInfo.mods.map((mod) => mod.id),
          ...reportModIds,
        ])
      : modrinthMeta;
    const modNames = new Map<string, string>();
    for (const mod of packInfo.mods) {
      if (mod.name) {
        modNames.set(mod.id, mod.name);
      }
    }
    for (const [id, mod] of curseForgeMods ?? []) {
      modNames.set(id, mod.displayName);
    }
    for (const [id, mod] of fabricBridgeMods ?? []) {
      modNames.set(id, mod.displayName);
    }
    for (const [id, mod] of allModrinthMeta ?? []) {
      modNames.set(id, mod.title);
    }
    for (const [id, name] of missingCurseForgeNames) {
      if (!modNames.has(id) || /^\d+$/.test(modNames.get(id) ?? "")) {
        modNames.set(id, name);
      }
    }
    const namedPackInfo = {
      ...exportPackInfo,
      mods: exportPackInfo.mods.map((mod) => {
        const resolvedName = modNames.get(mod.id);
        return resolvedName &&
          (/^\d+$/.test(mod.name?.trim() ?? "") || !mod.name)
          ? { ...mod, name: resolvedName }
          : mod;
      }),
    };
    const unknownModCount = Array.from(reports.values()).filter(
      (report) => report.status === "UNKNOWN",
    ).length;
    const warnings = unknownModCount > 0
      ? [`${unknownModCount} mod${unknownModCount === 1 ? "" : "s"} não pôde ser verificado.`]
      : [];

    return NextResponse.json(
      {
        packInfo: namedPackInfo,
        addedDependencies,
        reports: Object.fromEntries(reports),
        conflicts,
        modNames: Object.fromEntries(modNames),
        warnings,
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("[analyze-pack] Falha ao analisar manifesto", {
      contentType: request.headers.get("content-type"),
      error,
    });
    return NextResponse.json(
      {
        error: "Falha inesperada ao analisar o modpack.",
      },
      { status: 500 },
    );
  }
}

function maxVersion(...versions: Array<string | undefined>): string {
  return versions.filter((version): version is string => version !== undefined)
    .reduce((current, candidate) => compareVersions(candidate, current) > 0 ? candidate : current);
}

function isContinuityMod(displayName: string, projectId: string): boolean {
  return projectId.toLowerCase() === "continuity" ||
    displayName.toLowerCase().replace(/[\s:_-]+/g, "").includes("continuity");
}

function isPositiveNumericId(value: string | number | undefined): boolean {
  const numericValue = Number(value);
  return Number.isSafeInteger(numericValue) && numericValue > 0;
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.match(/\d+/g)?.map(Number) ?? [];
  const rightParts = right.match(/\d+/g)?.map(Number) ?? [];
  const length = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < length; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }

  return 0;
}
