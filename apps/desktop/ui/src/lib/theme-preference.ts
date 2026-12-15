export type ThemePreference = "light" | "dark" | "system";

export interface ThemeSnapshot {
  preference: ThemePreference;
  saveError: string | null;
  windowError: string | null;
}

declare global {
  interface Window {
    catchTheme: {
      getSnapshot: () => ThemeSnapshot;
      subscribe: (listener: () => void) => () => void;
      setPreference: (preference: ThemePreference) => void;
      connectWindowTheme: (write: (preference: ThemePreference) => Promise<void>) => void;
    };
  }
}
