// Runs as a classic script in <head>, so it has no runtime imports or exports.
(() => {
  type Snapshot = ReturnType<Window["catchTheme"]["getSnapshot"]>;
  const key = "catch-theme";
  const system = window.matchMedia("(prefers-color-scheme: dark)");
  const listeners = new Set<() => void>();
  let writeWindowTheme: ((preference: Snapshot["preference"]) => Promise<void>) | undefined;
  let pendingWindowWrite = Promise.resolve();

  function readPreference(): Snapshot["preference"] {
    try {
      const stored = localStorage.getItem(key);
      if (stored === "light" || stored === "dark") return stored;
    } catch {
      // The system still supplies a theme if storage is unavailable at startup.
    }
    return "system";
  }

  let snapshot: Snapshot = { preference: readPreference(), saveError: null, windowError: null };

  function apply() {
    const { preference } = snapshot;
    document.documentElement.dataset.theme =
      preference === "system" ? (system.matches ? "dark" : "light") : preference;
  }

  function notify() {
    listeners.forEach((listener) => listener());
  }

  function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }

  function syncWindowTheme() {
    const write = writeWindowTheme;
    if (!write) return;
    const requested = snapshot;
    // Finish an in-flight window update before applying a newer choice.
    pendingWindowWrite = pendingWindowWrite.then(async () => {
      if (snapshot !== requested) return;
      try {
        await write(requested.preference);
      } catch (error) {
        if (snapshot !== requested) return;
        snapshot = { ...requested, windowError: errorMessage(error) };
        notify();
      }
    });
  }

  window.catchTheme = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setPreference(preference) {
      let saveError = null;
      try {
        localStorage.setItem(key, preference);
      } catch (error) {
        saveError = errorMessage(error);
      }
      snapshot = { preference, saveError, windowError: null };
      apply();
      notify();
      syncWindowTheme();
    },
    connectWindowTheme(write) {
      writeWindowTheme = write;
      syncWindowTheme();
    },
  };

  system.addEventListener("change", apply);
  apply();
})();
