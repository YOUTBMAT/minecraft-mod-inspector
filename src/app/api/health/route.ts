import { NextResponse } from "next/server";
import { getCurseForgeKeyState, probeCurseForgeApi } from "@/lib/curseforgeService";

export async function GET(request: Request) {
  const body: Record<string, unknown> = {
    status: "ok",
    service: "minecraft-mod-inspector",
    curseforgeKey: getCurseForgeKeyState(),
  };

  if (new URL(request.url).searchParams.get("check") === "curseforge") {
    const secret = process.env.HEALTH_TOKEN;
    const authorized = secret
      ? request.headers.get("authorization") === `Bearer ${secret}`
      : process.env.NODE_ENV !== "production";
    if (!authorized) {
      return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
    }
    body.curseforgeApi = await probeCurseForgeApi();
  }

  return NextResponse.json(body);
}
