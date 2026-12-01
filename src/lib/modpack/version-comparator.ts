/** Extrai a versão do mod de um nome de arquivo JAR ou displayName. */
export function extractVersionFromFileName(fileName: string, gameVersion?: string): string {
  if (!fileName) {
    return "0.0.0";
  }

  let cleanName = fileName.replace(/\.jar$/i, "");
  if (gameVersion) {
    const escaped = gameVersion.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    cleanName = cleanName
      .replace(new RegExp(`(?:mc)?${escaped}(?:[-+_.]|$)`, "gi"), "")
      .replace(new RegExp(`[-_]${escaped}(?:[-+_.]|$)`, "gi"), "");
  }
  cleanName = cleanName.replace(/(?:neoforge|forge|fabric|quilt)[-_]/gi, "");

  const match = cleanName.match(/\d+(?:\.\d+)+/);
  return match?.[0] ?? fileName;
}

