import { packages, type Target } from "./targets.ts";

export function repositoryName(repository: string): string {
  if (!/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/u.test(repository))
    throw new Error("Expected a GitHub repository in owner/name form");
  return repository;
}

export function feedName(target: Target) {
  return `latest-${packages[target].platform}.json`;
}

export function updaterEndpoint(repository: string) {
  // Keep Tauri's placeholders literal. URL serialization percent-encodes braces.
  return `https://github.com/${repositoryName(repository)}/releases/latest/download/latest-{{target}}-{{arch}}.json`;
}

export function stableFeed(repository: string, target: Target) {
  return new URL(updaterEndpoint(repository).replace("{{target}}-{{arch}}", packages[target].platform));
}

export function installerName(version: string, target: Target) {
  return `Catch-v${version}-${packages[target].asset}`;
}

export function updateName(version: string, target: Target) {
  return target === "windows-x86_64"
    ? installerName(version, target)
    : `Catch-v${version}-${target}.app.tar.gz`;
}

export function assetUrl(repository: string, version: string, name: string) {
  return new URL(`https://github.com/${repositoryName(repository)}/releases/download/v${version}/${name}`);
}

export function updateUrl(repository: string, version: string, target: Target) {
  return assetUrl(repository, version, updateName(version, target));
}

/** Public downloads never carry the workflow token. GitHub redirects Latest to a tag and then to its CDN. */
export async function download(
  url: URL,
  request = fetch,
  method: "GET" | "HEAD" = "GET",
  timeout = 20_000,
): Promise<Response> {
  const signal = AbortSignal.timeout(timeout);
  const repository = url.pathname.split("/").slice(1, 3).join("/");
  for (let hop = 0; hop < 4; hop++) {
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      !(
        (url.hostname === "github.com" && url.pathname.startsWith(`/${repository}/releases/`)) ||
        ["release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(url.hostname)
      )
    )
      throw new Error("Unexpected GitHub release download redirect");
    const response = await request(url, { method, redirect: "manual", cache: "no-store", signal });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) throw new Error(`Download redirect HTTP ${response.status} has no location`);
    url = new URL(location, url);
  }
  throw new Error("Too many GitHub download redirects");
}
