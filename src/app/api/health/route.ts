import { NextResponse } from "next/server";

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("check") !== "curseforge") {
    return NextResponse.json({ status: "ok" });
  }

  const secret = process.env.HEALTH_TOKEN;
  const authorized = secret
    ? request.headers.get("authorization") === `Bearer ${secret}`
    : process.env.NODE_ENV !== "production";
  if (!authorized) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  const apiKey = process.env.CURSEFORGE_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ status: "unconfigured" });
  }
  return NextResponse.json({ status: "configured" });
}
