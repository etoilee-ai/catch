/** The colors a user can give a project, as stored; theme.css draws each one (`--color-project-*`). */
export const PROJECT_COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"] as const;

export type ProjectColor = (typeof PROJECT_COLORS)[number];

/** A stored color the palette draws; a name it does not know is drawn as no color. */
export function projectColor(color: string | null): ProjectColor | null {
  return PROJECT_COLORS.find((known) => known === color) ?? null;
}
