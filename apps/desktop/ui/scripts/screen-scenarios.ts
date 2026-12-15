import { readdir } from "node:fs/promises";

import type { ServerName, Shot } from "./screen-capture.ts";

/**
 * Load each scene module in filename order so additions need no runner changes. Each module
 * exports the `server` its shots are taken on, the real engine's server of that name.
 */
export async function loadScreens(): Promise<(Shot & { server: ServerName })[]> {
  const directory = new URL(".", import.meta.url);
  const entries = await readdir(directory, { withFileTypes: true });
  // `SCREENS=artifact,home` takes only those modules' shots.
  const only = process.env.SCREENS?.split(",").map((name) => `${name.trim()}-screens.ts`);
  const modules = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith("-screens.ts"))
    .filter((entry) => only === undefined || only.includes(entry.name))
    .map((entry) => entry.name)
    .sort();
  const shots: (Shot & { server: ServerName })[] = [];
  const variants: (Shot & { server: ServerName })[] = [];
  const owners = new Map<string, string>();
  for (const name of modules) {
    const module = (await import(new URL(name, directory).href)) as {
      shots?: Shot[];
      server?: ServerName;
      platform?: NodeJS.Platform;
    };
    if (!Array.isArray(module.shots)) throw new Error(`${name} must export a shots array`);
    // A module whose states only one system's engine shows, as macOS's protected folders.
    if (module.platform !== undefined && module.platform !== process.platform) {
      console.warn(`${name}: skipped, its states show only on ${module.platform}`);
      continue;
    }
    for (const scene of module.shots) {
      const server = scene.server ?? module.server;
      if (server === undefined) throw new Error(`${name} must export the server its shots run on`);
      const shot = { ...scene, server };
      const light = shot.light
        ? { ...shot, file: `extra-light-${shot.file.replace(/^extra-/, "")}`, colorScheme: "light" as const }
        : undefined;
      for (const file of light === undefined ? [shot.file] : [shot.file, light.file]) {
        const owner = owners.get(file);
        if (owner !== undefined) throw new Error(`Duplicate screenshot ${file} in ${owner} and ${name}`);
        owners.set(file, name);
      }
      shots.push(shot);
      if (light !== undefined) variants.push(light);
    }
  }
  return [...shots, ...variants];
}
