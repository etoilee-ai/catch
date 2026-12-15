import { openAsBlob } from "node:fs";
import { repositoryName } from "./feed-address.ts";
import { versionOfTag } from "./release-plan.ts";

export interface Asset {
  name: string;
  size: number;
  digest: string;
  state: string;
}
export interface Release {
  id: number;
  tag_name: string;
  target_commitish: string;
  draft: boolean;
  prerelease: boolean;
  body: string;
  assets: Asset[];
}

export interface Upload {
  name: string;
  file: string;
  size: number;
  sha256: string;
}

export function stableVersion(release: Release) {
  const version = versionOfTag(release.tag_name);
  if (release.draft !== false || release.prerelease !== false || !version)
    throw new Error("Expected a published stable GitHub release");
  return version;
}

function checkedRelease(value: unknown): Release {
  const release = value as Release;
  if (
    !Number.isSafeInteger(release?.id) ||
    release.id < 1 ||
    !Array.isArray(release.assets) ||
    typeof release.tag_name !== "string" ||
    typeof release.draft !== "boolean" ||
    typeof release.prerelease !== "boolean"
  )
    throw new Error("Invalid GitHub release metadata");
  return release;
}

/** The authenticated API and unauthenticated download transport must never share headers. */
export function github(repository: string, token: string, request = fetch) {
  if (!token) throw new Error("Missing GitHub release token");
  const root = `repos/${repositoryName(repository)}`;
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
  async function api(path: string, method = "GET", body?: object, missing = false) {
    const response = await request(`https://api.github.com/${root}/${path}`, {
      headers: { ...headers, "Content-Type": "application/json" },
      method,
      redirect: "error",
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (missing && response.status === 404) return undefined;
    if (!response.ok) throw new Error(`GitHub ${method} ${path} failed (HTTP ${response.status})`);
    if (path.startsWith("git/matching-refs/") && response.headers.has("link"))
      throw new Error("Cannot verify paginated tag references");
    return response.json();
  }

  async function latest(): Promise<Release | null> {
    const value = await api("releases/latest", "GET", undefined, true);
    return value === undefined ? null : checkedRelease(value);
  }

  async function releases() {
    const result: Release[] = [];
    for (let page = 1; ; page++) {
      const batch = await api(`releases?per_page=100&page=${page}`);
      if (!Array.isArray(batch)) throw new Error("Invalid GitHub release listing");
      result.push(...batch.map(checkedRelease));
      if (batch.length < 100) return result;
    }
  }

  async function checkTag(tag: string, sha: string, required: boolean) {
    if (!versionOfTag(tag)) throw new Error("Invalid stable tag");
    const refs = await api(`git/matching-refs/tags/${tag}`);
    if (!Array.isArray(refs) || !refs.every((item) => typeof item?.ref === "string"))
      throw new Error("Invalid GitHub tag reference listing");
    const ref = `refs/tags/${tag}`;
    if (!refs.some((item) => item.ref === ref)) {
      if (required) throw new Error(`Missing release tag ${tag}`);
      return;
    }
    const commit = await api(`commits/${ref}`);
    if (commit?.sha !== sha) throw new Error(`${tag} points to a different commit`);
  }

  async function create(version: string, sha: string, notes: string) {
    const tag = `v${version}`;
    return checkedRelease(
      await api("releases", "POST", {
        tag_name: tag,
        target_commitish: sha,
        name: `Catch ${tag}`,
        body: notes,
        draft: true,
        prerelease: false,
      }),
    );
  }

  async function upload(release: Release, asset: Upload) {
    const url = new URL(`https://uploads.github.com/${root}/releases/${release.id}/assets`);
    url.searchParams.set("name", asset.name);
    const response = await request(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/octet-stream" },
      body: await openAsBlob(asset.file),
      redirect: "error",
      signal: AbortSignal.timeout(300_000),
    });
    if (!response.ok) throw new Error(`Could not upload ${asset.name} (HTTP ${response.status})`);
  }

  async function activate(release: Release, current: Release | null) {
    if ((await latest())?.id !== current?.id)
      throw new Error("GitHub Latest changed during verification; rerun after checking releases");
    const result = checkedRelease(
      await api(`releases/${release.id}`, "PATCH", {
        ...(release.draft ? { draft: false } : {}),
        make_latest: "true",
      }),
    );
    if (
      result.id !== release.id ||
      stableVersion(result) !== versionOfTag(release.tag_name) ||
      (await latest())?.id !== release.id
    )
      throw new Error("GitHub Latest does not match the requested stable release");
    return result;
  }
  return {
    repository,
    request,
    releases,
    latest,
    checkTag,
    create,
    upload,
    activate,
    byId: async (id: number) => checkedRelease(await api(`releases/${id}`)),
    byTag: async (version: string) => checkedRelease(await api(`releases/tags/v${version}`)),
  };
}

export type Github = ReturnType<typeof github>;

/** Only incomplete drafts can be resumed. Published assets stay immutable on retries. */
export function missingAssets(release: Release, expected: Upload[]) {
  const pending = new Map(expected.map((upload) => [upload.name, upload]));
  for (const asset of release.assets) {
    const upload = pending.get(asset.name);
    if (
      !upload ||
      asset.state !== "uploaded" ||
      asset.size !== upload.size ||
      asset.digest !== `sha256:${upload.sha256}`
    )
      throw new Error(`Unexpected or mismatched GitHub release asset: ${asset.name}`);
    pending.delete(asset.name);
  }
  if (!release.draft && pending.size) throw new Error("Existing GitHub release is incomplete");
  return [...pending.values()];
}
