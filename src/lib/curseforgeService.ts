const CURSEFORGE_API_URL = "https://api.curseforge.com/v1/mods";
const CURSEFORGE_SEARCH_URL = "https://api.curseforge.com/v1/mods/search";
const CURSEFORGE_MODLOADER_URL = "https://api.curseforge.com/v1/minecraft/modloader";
import { extractVersionFromFileName } from "@/lib/modpack/version-comparator";
const CURSEFORGE_MINECRAFT_GAME_ID = 432;
const CURSEFORGE_MOD_CLASS_ID = 6;
const CURSEFORGE_BATCH_SIZE = 50;
export const FABRIC_BRIDGE_PROJECT_IDS = ["890127", "889079"] as const;
export const FABRIC_BRIDGE_PROJECT_SLUGS = {
  "sinytra-connector": "Sinytra Connector",
  "forgified-fabric-api": "Forgified Fabric API",
} as const;
const CURSEFORGE_LOADER_TYPES: Record<string, number> = {
  forge: 1,
  fabric: 4,
  quilt: 5,
  neoforge: 6,
};

const CURSEFORGE_MAX_CONCURRENT_REQUESTS = 6;
const CURSEFORGE_MAX_RETRIES = 3;
let curseForgeActiveRequests = 0;
const curseForgeWaiting: Array<() => void> = [];

async function acquireCurseForgeSlot(): Promise<void> {
  if (curseForgeActiveRequests < CURSEFORGE_MAX_CONCURRENT_REQUESTS) {
    curseForgeActiveRequests += 1;
    return;
  }
  await new Promise<void>((resolve) => curseForgeWaiting.push(resolve));
}

function releaseCurseForgeSlot(): void {
  const next = curseForgeWaiting.shift();
  if (next) next();
  else curseForgeActiveRequests -= 1;
}

async function curseforgeFetch(url: URL | string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    await acquireCurseForgeSlot();
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(15_000),
      });
    } finally {
      releaseCurseForgeSlot();
    }

    if (response.status !== 429 && response.status < 500) {
      return response;
    }
    if (attempt >= CURSEFORGE_MAX_RETRIES) {
      throw new Error(`Falha HTTP persistente da CurseForge: ${response.status}`);
    }

    const retryAfter = Number(response.headers.get("retry-after"));
    const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(retryAfter * 1000, 10_000)
      : 1000 * (attempt + 1);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
}

interface CurseForgeFile {
  id: number;
  displayName?: string;
  fileName?: string;
  fileDate?: string;
  gameVersions?: string[];
  modLoader?: number;
  releaseType?: number;
  downloadUrl?: string | null;
  dependencies?: CurseForgeFileDependency[];
}

interface CurseForgeFileDependency {
  modId: number;
  fileId?: number;
  relationType: number;
}

interface CurseForgeFileIndex {
  gameVersion: string;
  fileId: number;
  filename?: string;
  modLoader?: number;
}

interface CurseForgeApiMod {
  id: number;
  name?: string;
  latestFiles?: CurseForgeFile[];
  latestFilesIndexes?: CurseForgeFileIndex[];
  slug?: string;
  categories?: Array<{ name?: string }>;
}

interface CurseForgeApiResponse {
  data?: CurseForgeApiMod[];
}

interface CurseForgeProjectResponse {
  data?: CurseForgeApiMod;
}

interface CurseForgeModLoader {
  name?: string;
  gameVersion?: string;
  latest?: string;
  recommended?: string;
}

interface CurseForgeModLoaderResponse {
  data?: CurseForgeModLoader[];
}

interface CurseForgeFileResponse {
  data?: CurseForgeFile[];
}

export interface CurseForgeResolvedMod {
  projectId: string;
  fileId: string;
  displayName: string;
  installedVersion: string;
  latestVersion: string;
  latestFileId: string;
  latestFileName?: string;
  latestDownloadUrl?: string;
  updateAvailable: boolean;
  loaderCompatible: boolean;
  requiresFabricBridge: boolean;
  supportsFabric: boolean;
  supportsForge: boolean;
  requiredDependencies: Array<{
    projectId: string;
    fileId?: string;
  }>;
}

const CACHE_TTL_MS = 15 * 60 * 1000;
const CACHE_MAX_ENTRIES = 500;
const resolvedModsCache = new Map<string, { expiresAt: number; value: Promise<Map<string, CurseForgeResolvedMod>> }>();
const modLoaderVersionCache = new Map<string, { expiresAt: number; value: Promise<string | undefined> }>();

function shortHash(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function cacheSet<T>(
  cache: Map<string, { expiresAt: number; value: T }>,
  key: string,
  value: T,
): void {
  while (cache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    cache.delete(oldestKey);
  }
  cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value });
}

export function resolveRecommendedModLoaderVersion(
  gameVersion: string,
  loader: string,
): Promise<string | undefined> {
  const cacheKey = `${gameVersion}|${loader.toLowerCase()}`;
  const cached = modLoaderVersionCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  modLoaderVersionCache.delete(cacheKey);

  const request = fetchRecommendedModLoaderVersion(gameVersion, loader).then((value) => {
    if (!value) modLoaderVersionCache.delete(cacheKey);
    return value;
  });
  cacheSet(modLoaderVersionCache, cacheKey, request);
  return request;
}

export function resolveCurseForgeMods(
  mods: Array<{ id: string; fileId?: string | number }>,
  gameVersion: string,
  loader: string,
): Promise<Map<string, CurseForgeResolvedMod>> {
  const ids = [...mods]
    .map((mod) => `${mod.id}:${mod.fileId ?? ""}`)
    .sort();
  const cacheKey = shortHash(`${ids.join(",")}|${gameVersion}|${loader.toLowerCase()}`);
  const cached = resolvedModsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  resolvedModsCache.delete(cacheKey);

  const request = fetchResolvedMods(mods, gameVersion, loader).then((result) => {
    if (
      Array.from(result.values()).some(
        (mod) => mod.displayName.startsWith("Mod ") || mod.latestVersion === "Não identificada",
      )
    ) {
      resolvedModsCache.delete(cacheKey);
    }
    return result;
  });
  cacheSet(resolvedModsCache, cacheKey, request);
  return request;
}

export async function resolveCurseForgeModsBySlug(
  slugs: string[],
  gameVersion: string,
  loader: string,
): Promise<Map<string, CurseForgeResolvedMod>> {
  const apiKey = process.env.CURSEFORGE_API_KEY;
  if (!apiKey || slugs.length === 0) {
    return new Map();
  }

  const projects = await Promise.all(
    slugs.map((slug) => fetchProjectBySlug(slug, apiKey)),
  );
  const resolved = await resolveCurseForgeMods(
    projects
      .filter((project): project is CurseForgeApiMod => project !== undefined)
      .map((project) => ({ id: String(project.id) })),
    gameVersion,
    loader,
  );

  return new Map(
    projects.flatMap((project) => {
      if (!project) {
        return [];
      }

      const resolvedMod = resolved.get(String(project.id));
      if (!resolvedMod) {
        return [];
      }

      const forcedName = FABRIC_BRIDGE_PROJECT_SLUGS[
        project.slug as keyof typeof FABRIC_BRIDGE_PROJECT_SLUGS
      ];
      return [[String(project.id), {
        ...resolvedMod,
        displayName: forcedName ?? resolvedMod.displayName,
      }] as const];
    }),
  );
}

async function fetchResolvedMods(
  mods: Array<{ id: string; fileId?: string | number }>,
  gameVersion: string,
  loader: string,
): Promise<Map<string, CurseForgeResolvedMod>> {
  const fallback = new Map(
    mods.map((mod) => [
      mod.id,
      createFallbackMod(mod.id, String(mod.fileId ?? "unknown")),
    ]),
  );
  const apiKey = process.env.CURSEFORGE_API_KEY;

  if (!apiKey) {
    console.warn(
      "[CurseForge] CURSEFORGE_API_KEY não está definida; a análise usará dados de fallback.",
    );
    return fallback;
  }

  const resolved = new Map<string, CurseForgeResolvedMod>();
  const pending = [...mods];
  const queuedIds = new Set(mods.map((mod) => mod.id));

  for (let index = 0; index < pending.length; index += CURSEFORGE_BATCH_SIZE) {
    const batch = pending.slice(index, index + CURSEFORGE_BATCH_SIZE);
    const apiMods = await fetchBatch(
      batch.map((mod) => Number(mod.id)).filter(Number.isSafeInteger),
      apiKey,
    );
    const projectFiles = new Map<number, CurseForgeFile[]>();
    await Promise.all(
      batch
        .map((mod) => Number(mod.id))
        .filter(Number.isSafeInteger)
        .map(async (modId) => {
          const files = await fetchProjectFiles(modId, gameVersion, apiKey);
          projectFiles.set(modId, files);
          const apiMod = apiMods.get(modId);
          if (apiMod) {
            apiMod.latestFiles = Array.from(
              new Map([
                ...(apiMod.latestFiles ?? []).map((file) => [file.id, file] as const),
                ...files.map((file) => [file.id, file] as const),
              ]).values(),
            );
          }
        }),
    );
    const apiFiles = await fetchFileBatch(
      batch.map((mod) => Number(mod.fileId)).filter(Number.isSafeInteger),
      apiKey,
      loader,
    );
    const latestFileIds = batch
      .map((mod) => apiMods.get(Number(mod.id)))
      .map((mod) => mod && pickCompatibleFile(mod, gameVersion, loader)?.fileId)
      .filter((fileId): fileId is string => fileId !== undefined)
      .map(Number)
      .filter(Number.isSafeInteger)
      .filter((fileId) => !apiFiles.has(fileId));
    const latestFiles = await fetchFileBatch(latestFileIds, apiKey, loader);
    for (const [fileId, file] of latestFiles) {
      apiFiles.set(fileId, file);
    }

    for (const mod of batch) {
      let apiMod = apiMods.get(Number(mod.id));
      if (apiMod && isNumericModName(apiMod.name)) {
        const enrichedName = await fetchProjectNameById(Number(mod.id), apiKey);
        if (enrichedName) {
          apiMod = { ...apiMod, name: enrichedName };
        }
      }
      const fileId = String(mod.fileId ?? "unknown");
      resolved.set(
        mod.id,
        apiMod
          ? formatResolvedMod(
              apiMod,
              fileId,
              apiFiles,
              gameVersion,
              loader,
            )
          : createFallbackMod(mod.id, fileId),
      );

      for (const dependency of resolved.get(mod.id)?.requiredDependencies ?? []) {
        if (!queuedIds.has(dependency.projectId)) {
          queuedIds.add(dependency.projectId);
          pending.push({ id: dependency.projectId, fileId: dependency.fileId });
        }
      }
    }
  }

  return resolved;
}

async function fetchBatch(
  modIds: number[],
  apiKey: string,
): Promise<Map<number, CurseForgeApiMod>> {
  if (modIds.length === 0) {
    return new Map();
  }

  try {
    const response = await curseforgeFetch(CURSEFORGE_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({
        modIds,
      }),
    });

    if (!response.ok) {
      console.warn(
        `[CurseForge] POST /v1/mods falhou com HTTP ${response.status}.`,
      );
      return new Map();
    }

    const body = (await response.json()) as CurseForgeApiResponse;
    return new Map((body.data ?? []).map((mod) => [mod.id, mod]));
  } catch (error) {
    console.warn(
      "[CurseForge] Falha ao consultar POST /v1/mods:",
      error instanceof Error ? error.message : error,
    );
    return new Map();
  }
}

async function fetchFileBatch(
  fileIds: number[],
  apiKey: string,
  loader: string,
): Promise<Map<number, CurseForgeFile>> {
  if (fileIds.length === 0) {
    return new Map();
  }

  try {
    const response = await curseforgeFetch(`${CURSEFORGE_API_URL}/files`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({
        fileIds,
        modLoaderType: getCurseForgeLoaderType(loader),
      }),
    });

    if (!response.ok) {
      console.warn(
        `[CurseForge] POST /v1/mods/files falhou com HTTP ${response.status}.`,
      );
      return new Map();
    }

    const body = (await response.json()) as CurseForgeFileResponse;
    return new Map((body.data ?? []).map((file) => [file.id, file]));
  } catch (error) {
    console.warn(
      "[CurseForge] Falha ao consultar POST /v1/mods/files:",
      error instanceof Error ? error.message : error,
    );
    return new Map();
  }
}

function pickCompatibleFile(
  mod: CurseForgeApiMod,
  gameVersion: string,
  loader: string,
): { fileId: string; fileName: string; downloadUrl?: string } | undefined {
  const indexedCandidates = (mod.latestFilesIndexes ?? [])
    .filter((file) => file.gameVersion === gameVersion)
    .filter((file) => isCompatibleLoader(file.modLoader, loader))
    .map((file) => ({
      index: file,
      details: mod.latestFiles?.find((candidate) => candidate.id === file.fileId),
    }));
  const fileCandidates = [
    ...indexedCandidates
      .filter((candidate) => candidate.details)
      .map((candidate) => candidate.details as CurseForgeFile),
    ...(mod.latestFiles ?? []),
  ]
    .filter((file) => isCompatibleProjectFile(file, mod, gameVersion, loader));
  const uniqueCandidates = Array.from(
    new Map(fileCandidates.map((file) => [file.id, file])).values(),
  );
  const stableCandidates = uniqueCandidates.filter((file) => file.releaseType === 1);
  const candidates = stableCandidates.length > 0 ? stableCandidates : uniqueCandidates;
  const latestFile = candidates.sort(compareCurseForgeFiles)[0];

  if (!latestFile) {
    return undefined;
  }

  const fileId = String(latestFile.id);
  return {
    fileId,
    fileName: formatFile(latestFile, fileId),
    downloadUrl: latestFile?.downloadUrl ?? undefined,
  };
}

function formatResolvedMod(
  mod: CurseForgeApiMod,
  installedFileId: string,
  fileDetails: Map<number, CurseForgeFile>,
  gameVersion: string,
  loader: string,
): CurseForgeResolvedMod {
  const installedFile = fileDetails.get(Number(installedFileId));
  const knownInstalledFile = installedFile ?? mod.latestFiles?.find(
    (file) => String(file.id) === installedFileId,
  );
  const compatible = pickCompatibleFile(mod, gameVersion, loader);
  const latestFileId = compatible?.fileId ?? installedFileId;
  const installedVersion = knownInstalledFile
    ? extractVersionFromFileName(formatFile(knownInstalledFile, installedFileId), gameVersion)
    : "Não identificada";
  const latestVersion = compatible
    ? extractVersionFromFileName(compatible.fileName, gameVersion)
    : "Não identificada";
  const supportsFabric = hasProjectLoaderSupport(mod, "fabric") ||
    hasFileLoaderSupport(knownInstalledFile, "fabric");
  const supportsForge = hasProjectLoaderSupport(mod, "forge") ||
    hasFileLoaderSupport(knownInstalledFile, "forge") ||
    hasFileLoaderSupport(knownInstalledFile, "neoforge");
  const loaderCompatible = knownInstalledFile === undefined
    ? supportsLoaderSupport(mod, loader)
    : isCompatibleFile(knownInstalledFile, gameVersion, loader);
  const dependencyFile = compatible?.fileId
    ? fileDetails.get(Number(compatible.fileId)) ?? mod.latestFiles?.find(
        (file) => String(file.id) === compatible.fileId,
      )
    : knownInstalledFile;
  const requiredDependencies = (dependencyFile?.dependencies ?? [])
    .filter((dependency) => dependency.relationType === 3)
    .map((dependency) => ({
      projectId: String(dependency.modId),
      fileId: dependency.fileId !== undefined &&
        (fileDetails.has(dependency.fileId) || mod.latestFiles?.some(
          (file) => file.id === dependency.fileId,
        )) &&
        isCompatibleDependencyFile(
          fileDetails.get(dependency.fileId) ?? mod.latestFiles?.find(
            (file) => file.id === dependency.fileId,
          ),
          gameVersion,
          loader,
        )
        ? String(dependency.fileId)
        : undefined,
    }));

  return {
    projectId: String(mod.id),
    fileId: installedFileId,
    displayName: mod.name ?? `Mod ${mod.id}`,
    installedVersion,
    latestVersion,
    latestFileId,
    latestFileName: compatible?.fileName,
    latestDownloadUrl: compatible?.downloadUrl,
    updateAvailable: Boolean(compatible) && isNewerFile(
      fileDetails.get(Number(compatible?.fileId)) ?? mod.latestFiles?.find(
        (file) => String(file.id) === compatible?.fileId,
      ),
      knownInstalledFile,
      installedFileId,
    ),
    loaderCompatible,
    supportsFabric,
    supportsForge,
    requiresFabricBridge: (supportsFabric && !supportsForge) || requiredDependencies.some(
      (dependency) => FABRIC_BRIDGE_PROJECT_IDS.includes(
        dependency.projectId as (typeof FABRIC_BRIDGE_PROJECT_IDS)[number],
      ),
    ),
    requiredDependencies,
  };
}

async function fetchRecommendedModLoaderVersion(
  gameVersion: string,
  loader: string,
): Promise<string | undefined> {
  const apiKey = process.env.CURSEFORGE_API_KEY;
  if (!apiKey || loader.toLowerCase() !== "neoforge") {
    return undefined;
  }

  try {
    const url = new URL(CURSEFORGE_MODLOADER_URL);
    url.searchParams.set("gameVersion", gameVersion);
    const response = await curseforgeFetch(url, { headers: { "x-api-key": apiKey } });
    if (!response.ok) {
      return undefined;
    }

    const body = (await response.json()) as CurseForgeModLoaderResponse;
    const match = (body.data ?? []).find(
      (entry) => entry.gameVersion === gameVersion &&
        entry.name?.toLowerCase().includes("neoforge"),
    );
    return match?.recommended ?? match?.latest;
  } catch {
    return undefined;
  }
}

async function fetchProjectBySlug(
  slug: string,
  apiKey: string,
): Promise<CurseForgeApiMod | undefined> {
  try {
    const url = new URL(CURSEFORGE_SEARCH_URL);
    url.searchParams.set("gameId", String(CURSEFORGE_MINECRAFT_GAME_ID));
    url.searchParams.set("classId", String(CURSEFORGE_MOD_CLASS_ID));
    url.searchParams.set("searchFilter", slug);
    url.searchParams.set("pageSize", "10");
    const response = await curseforgeFetch(url, { headers: { "x-api-key": apiKey } });
    if (!response.ok) {
      return undefined;
    }

    const body = (await response.json()) as CurseForgeApiResponse;
    return (body.data ?? []).find(
      (project) => project.slug?.toLowerCase() === slug.toLowerCase(),
    );
  } catch {
    return undefined;
  }
}

function compareCurseForgeFiles(left: CurseForgeFile, right: CurseForgeFile): number {
  return (right.fileDate ?? "").localeCompare(left.fileDate ?? "") || right.id - left.id;
}

function isNewerFile(
  latest: CurseForgeFile | undefined,
  installed: CurseForgeFile | undefined,
  installedFileId: string,
): boolean {
  if (!latest || installedFileId === "unknown") {
    return Boolean(latest);
  }

  if (!installed) {
    return latest.id > Number(installedFileId);
  }

  return compareCurseForgeFiles(installed, latest) > 0;
}

function isCompatibleDependencyFile(
  file: CurseForgeFile | undefined,
  gameVersion: string,
  loader: string,
): boolean {
  return file !== undefined && isCompatibleFile(file, gameVersion, loader);
}

export interface CurseForgeSearchCandidate {
  id: string;
  name: string;
  fileId?: string;
  fileName?: string;
}

/**
 * Searches CurseForge's public mod index by name. Used for best-effort
 * cross-platform matching (e.g. finding a Modrinth mod's CurseForge
 * counterpart) — there is no official ID crosswalk between the two
 * platforms, so this is a heuristic, not a guaranteed match.
 */
export async function searchCurseForgeMods(
  query: string,
  gameVersion: string,
  loader: string,
  apiKey: string,
): Promise<CurseForgeSearchCandidate[]> {
  try {
    const url = new URL(CURSEFORGE_SEARCH_URL);
    url.searchParams.set("gameId", String(CURSEFORGE_MINECRAFT_GAME_ID));
    url.searchParams.set("classId", String(CURSEFORGE_MOD_CLASS_ID));
    url.searchParams.set("searchFilter", query);
    url.searchParams.set("pageSize", "5");
    url.searchParams.set(
      "modLoaderType",
      String(getCurseForgeLoaderType(loader)),
    );

    const response = await curseforgeFetch(url, {
      headers: { "x-api-key": apiKey },
    });

    if (!response.ok) {
      return [];
    }

    const body = (await response.json()) as CurseForgeApiResponse;
    return (body.data ?? []).map((mod) => {
      const compatible = pickCompatibleFile(mod, gameVersion, loader);
      return {
        id: String(mod.id),
        name: mod.name ?? `Mod ${mod.id}`,
        fileId: compatible?.fileId,
        fileName: compatible?.fileName,
      };
    });
  } catch {
    return [];
  }
}

const FALLBACK_VERSION_LABEL = "Não identificada";

/** true quando o mod veio do modo de contingência (a API do CurseForge não respondeu para ele). */
export function isUnresolvedCurseForgeMod(mod: CurseForgeResolvedMod): boolean {
  return mod.installedVersion === FALLBACK_VERSION_LABEL &&
    mod.displayName === `Mod ${mod.projectId}`;
}

export interface CurseForgeProbeResult {
  ok: boolean;
  /** Código HTTP devolvido pela API (ausente se nem conectou). */
  status?: number;
  /** Cabeçalho `server` da resposta (ex.: "cloudflare" indica bloqueio na borda). */
  server?: string;
  contentType?: string;
  /** Início do corpo da resposta, para distinguir JSON de erro de uma página de bloqueio. */
  bodySnippet?: string;
  error?: string;
}

/**
 * Faz uma chamada mínima e barata (GET /v1/games/432) para descobrir por que a
 * API não está respondendo. Nunca inclui a chave no resultado.
 */
export async function probeCurseForgeApi(): Promise<CurseForgeProbeResult> {
  const apiKey = process.env.CURSEFORGE_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, error: "CURSEFORGE_API_KEY não definida" };
  }

  try {
    const response = await fetch(
      `https://api.curseforge.com/v1/games/${CURSEFORGE_MINECRAFT_GAME_ID}`,
      {
        headers: { "x-api-key": apiKey, Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      },
    );
    const text = await response.text().catch(() => "");
    return {
      ok: response.ok,
      status: response.status,
      server: response.headers.get("server") ?? undefined,
      contentType: response.headers.get("content-type") ?? undefined,
      bodySnippet: text.replace(/\s+/g, " ").slice(0, 200),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export type CurseForgeKeyState = "missing" | "malformed" | "present";

/**
 * Estado da chave sem expor o valor. Chaves do CurseForge são hashes bcrypt
 * ("$2a$10$..." com 60 caracteres). Em arquivos .env o Next expande `$...` como
 * variável e descarta a chave, a menos que cada `$` seja escapado com `\$`
 * (aspas não ajudam). Na Vercel a chave é lida sem expansão.
 */
export function getCurseForgeKeyState(): CurseForgeKeyState {
  const key = process.env.CURSEFORGE_API_KEY?.trim();
  if (!key) {
    return "missing";
  }
  return key.startsWith("$2a$") && key.length === 60 ? "present" : "malformed";
}

function createFallbackMod(projectId: string, fileId: string): CurseForgeResolvedMod {
  return {
    projectId,
    fileId,
    displayName: `Mod ${projectId}`,
    installedVersion: FALLBACK_VERSION_LABEL,
    latestVersion: FALLBACK_VERSION_LABEL,
    latestFileId: fileId,
    updateAvailable: false,
    loaderCompatible: true,
    requiresFabricBridge: false,
    supportsFabric: false,
    supportsForge: true,
    requiredDependencies: [],
  };
}

function formatFile(file: CurseForgeFile | undefined, fallbackId: string): string {
  return file?.displayName ?? file?.fileName ?? `Arquivo ${fallbackId}`;
}

function isCompatibleLoader(modLoader: number | undefined, loader: string): boolean {
  if (modLoader === undefined) {
    return true;
  }

  if (loader.toLowerCase() === "neoforge") {
    return modLoader === CURSEFORGE_LOADER_TYPES.neoforge ||
      modLoader === CURSEFORGE_LOADER_TYPES.forge;
  }

  return modLoader === getCurseForgeLoaderType(loader);
}

function isCompatibleFile(
  file: CurseForgeFile,
  gameVersion: string,
  loader: string,
): boolean {
  const gameVersions = file.gameVersions ?? [];
  const normalizedLoader = loader.toLowerCase();
  const hasGameVersion = gameVersions.includes(gameVersion);
  const loaderTags = gameVersions.map((version) => version.toLowerCase());
  const hasNeoForgeTag = loaderTags.includes("neoforge") || loaderTags.includes("forge");

  return hasGameVersion &&
    isCompatibleLoader(file.modLoader, loader) &&
    (normalizedLoader !== "neoforge" || hasNeoForgeTag || file.modLoader === CURSEFORGE_LOADER_TYPES.forge);
}

function hasProjectLoaderSupport(mod: CurseForgeApiMod, loader: string): boolean {
  return (mod.categories ?? []).some((category) =>
    category.name?.toLowerCase().includes(loader.toLowerCase()),
  );
}

function hasFileLoaderSupport(file: CurseForgeFile | undefined, loader: string): boolean {
  return file?.gameVersions?.some(
    (version) => version.toLowerCase() === loader.toLowerCase(),
  ) ?? false;
}

function supportsLoaderSupport(mod: CurseForgeApiMod, loader: string): boolean {
  return hasProjectLoaderSupport(mod, loader) ||
    (loader.toLowerCase() === "neoforge" && hasProjectLoaderSupport(mod, "forge"));
}

function getCurseForgeLoaderType(loader: string): number | undefined {
  return CURSEFORGE_LOADER_TYPES[loader.toLowerCase()];
}

function isCompatibleProjectFile(
  file: CurseForgeFile,
  mod: CurseForgeApiMod,
  gameVersion: string,
  loader: string,
): boolean {
  if (mod.slug?.toLowerCase() === "sinytra-connector") {
    return (file.gameVersions ?? []).includes(gameVersion);
  }

  return isCompatibleFile(file, gameVersion, loader);
}

async function fetchProjectFiles(
  modId: number,
  gameVersion: string,
  apiKey: string,
): Promise<CurseForgeFile[]> {
  try {
    const url = new URL(`${CURSEFORGE_API_URL}/${modId}/files`);
    url.searchParams.set("gameVersion", gameVersion);
    url.searchParams.set("pageSize", "50");
    url.searchParams.set("index", "0");
    const response = await curseforgeFetch(url, {
      headers: { "x-api-key": apiKey },
    });
    if (!response.ok) {
      return [];
    }

    const body = (await response.json()) as CurseForgeFileResponse;
    return body.data ?? [];
  } catch (error) {
    console.warn(
      `[CurseForge] Falha ao consultar arquivos do mod ${modId}:`,
      error instanceof Error ? error.message : error,
    );
    return [];
  }
}

async function fetchProjectNameById(
  projectId: number,
  apiKey: string,
): Promise<string | undefined> {
  try {
    const response = await curseforgeFetch(`${CURSEFORGE_API_URL}/${projectId}`, {
      headers: { "x-api-key": apiKey },
    });
    if (!response.ok) {
      return undefined;
    }

    const body = (await response.json()) as CurseForgeProjectResponse;
    const project = body.data;
    return isNumericModName(project?.name) ? undefined : project?.name;
  } catch (error) {
    console.warn(
      `[ModInspector] Não foi possível obter o nome do mod para o ID ${projectId}.`,
      error,
    );
    return undefined;
  }
}

function isNumericModName(name: string | undefined): boolean {
  return /^\d+$/.test(name?.trim() ?? "");
}

export async function resolveCurseForgeProjectNames(
  projectIds: string[],
): Promise<Map<string, string>> {
  const apiKey = process.env.CURSEFORGE_API_KEY;
  const numericIds = Array.from(new Set(projectIds)).filter((id) => /^\d+$/.test(id));
  if (!apiKey || numericIds.length === 0) {
    return new Map();
  }

  const names = await Promise.all(
    numericIds.map(async (projectId) => {
      const name = await fetchProjectNameById(Number(projectId), apiKey);
      return name ? ([projectId, name] as const) : undefined;
    }),
  );
  return new Map(names.filter((entry): entry is readonly [string, string] => entry !== undefined));
}