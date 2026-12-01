import { NextResponse } from "next/server";
import { getCurseForgeKeyState, probeCurseForgeApi } from "@/lib/curseforgeService";

export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get("check") !== "curseforge") {
    return NextResponse.json({ status: "ok" });
  }

  const secret = process.env.HEALTH_TOKEN;
  const authorized = secret
    ? request.headers.get("authorization") === "Bearer " + secret
    : process.env.NODE_ENV !== "production";
  if (!authorized) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  const curseforgeKey = getCurseForgeKeyState();
  return NextResponse.json({
    status: curseforgeKey === "missing" ? "unconfigured" : "configured",
    service: "minecraft-mod-inspector",
    curseforgeKey,
    curseforgeApi: await probeCurseForgeApi(),
  });
}
