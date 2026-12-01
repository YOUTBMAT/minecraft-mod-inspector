import { NextResponse } from "next/server";
import { searchCommunityReports } from "@/lib/modpack/community-search";

export async function POST(request: Request) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "O corpo da requisição não contém um JSON válido." },
        { status: 400 },
      );
    }
    const payload = body as {
      modName?: unknown;
      errorText?: unknown;
      gameVersion?: unknown;
    };

    if (typeof payload.modName !== "string" || !payload.modName.trim()) {
      return NextResponse.json(
        { error: "Nome do mod é obrigatório para realizar a busca." },
        { status: 400 },
      );
    }

    const errorText = typeof payload.errorText === "string"
      ? payload.errorText
      : undefined;
    const gameVersion = typeof payload.gameVersion === "string" && /^[\w.-]{1,20}$/.test(payload.gameVersion)
      ? payload.gameVersion
      : undefined;
    const result = await searchCommunityReports(payload.modName, errorText, gameVersion);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    console.error("[search-community-reports] Falha ao buscar relatos", error);
    return NextResponse.json(
      { error: "Falha ao buscar relatos da comunidade." },
      { status: 500 },
    );
  }
}
