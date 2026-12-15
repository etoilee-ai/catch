// UI layering (docs/adr/0002-desktop-shell-and-ipc.md): app → features → widgets → shared → lib,
// features never import each other, and only src/api talks to Tauri or the generated bindings.
// widgets are the components and hooks several pages use that read through the API; shared only
// presents what it is given. src/queries holds every query key and fetch, for app, features and
// widgets, and reads only through src/api.
const ENTRIES = "^src/main[.]tsx$|^src/api/(tauri|engine)[.]ts$|^src/lib/theme[.]ts$";

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    { name: "no-circular", severity: "error", from: {}, to: { circular: true } },
    {
      name: "features-are-independent",
      comment: "Compose features in src/app; share code through src/widgets, src/shared or src/lib.",
      severity: "error",
      from: { path: "^src/features/([^/]+)/" },
      to: { path: "^src/features/", pathNot: "^src/features/$1/" },
    },
    {
      name: "conversation-has-a-public-entry",
      comment: "Import ConversationPane or the followup queue from outside the conversation.",
      severity: "error",
      from: { pathNot: "^src/features/projects/conversation/" },
      to: {
        path: "^src/features/projects/conversation/",
        pathNot: "^src/features/projects/conversation/(ConversationPane[.]tsx|followups[.]ts)$",
      },
    },
    {
      name: "conversation-does-not-import-board",
      severity: "error",
      from: { path: "^src/features/projects/conversation/" },
      to: { path: "^src/features/projects/board/" },
    },
    {
      name: "lower-layers-do-not-import-higher",
      comment: "Allowed direction: app → features → widgets → shared → lib.",
      severity: "error",
      from: { path: "^src/(lib|shared|widgets|features|api)/" },
      to: { path: "^src/app/" },
    },
    {
      name: "widgets-below-features",
      severity: "error",
      from: { path: "^src/(lib|shared|widgets)/" },
      to: { path: "^src/features/" },
    },
    {
      name: "shared-below-widgets",
      comment: "A module that reads through the API belongs in src/widgets, above shared.",
      severity: "error",
      from: { path: "^src/(lib|shared|api)/" },
      to: { path: "^src/widgets/" },
    },
    {
      name: "lib-is-the-bottom",
      severity: "error",
      from: { path: "^src/lib/" },
      to: { path: "^src/shared/" },
    },
    {
      name: "shared-does-not-fetch",
      comment:
        "src/shared presents what it is given. A component or hook that queries or mutates belongs " +
        "in src/widgets (several pages) or its feature (one page).",
      severity: "error",
      from: { path: "^src/shared/" },
      to: { path: "(^|/)node_modules/@tanstack/react-query/|^@tanstack/react-query$|^src/queries/" },
    },
    {
      name: "shared-takes-only-types-from-api",
      comment:
        "src/shared may name the API's types to describe what it shows; a type import is erased and " +
        "reads nothing. Values (useApi, error helpers, the API itself) reach the backend or its error " +
        "protocol: use them in src/widgets or a feature and pass the result down.",
      severity: "error",
      from: { path: "^src/shared/" },
      to: { path: "^src/api/", dependencyTypesNot: ["type-only"] },
    },
    {
      name: "reachable-from-an-entry",
      comment:
        "Every module is used by the app. The entries are src/main.tsx, the API implementations " +
        "vite.config.ts aliases as #api-impl (src/api/tauri.ts for the app, src/api/engine.ts for " +
        "--mode engine) and src/lib/theme.ts, which " +
        "vite.config.ts serves as theme.js. " +
        "Delete a module nothing reaches; tests alone do not keep it.",
      severity: "error",
      from: { path: ENTRIES },
      to: { path: "^src/", pathNot: ENTRIES, reachable: false },
    },
    {
      name: "queries-read-only-through-api",
      comment: "A query key or fetch that needs more than the Api belongs with the code that uses it.",
      severity: "error",
      from: { path: "^src/queries/" },
      to: { path: "^src/", pathNot: "^src/(queries|api)/" },
    },
    {
      name: "queries-above-api-and-lib",
      comment: "src/api and src/lib sit below src/queries and never use it.",
      severity: "error",
      from: { path: "^src/(api|lib)/" },
      to: { path: "^src/queries/" },
    },
    {
      name: "only-api-talks-to-tauri",
      comment: "Everything else goes through src/api, which has an in-memory implementation for tests.",
      severity: "error",
      from: { pathNot: ["^src/api/", "(^|/)packages/bindings/"] },
      to: { path: "(^|/)node_modules/@tauri-apps/|(^|/)packages/bindings/|@catch/bindings" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "types", "default"] },
  },
};
