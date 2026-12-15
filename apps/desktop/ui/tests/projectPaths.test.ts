import { describe, expect, it } from "vitest";

import { projectPathHints } from "../src/shared/projectPaths";

describe("project paths", () => {
  it("uses the shortest unique suffix, adding levels only for the projects that need them", () => {
    const projects = [
      { id: "/Users/dev/first/client/origin", name: "origin" },
      { id: "/Users/dev/second/client/origin", name: "origin" },
      { id: "/Users/dev/notes/origin", name: "origin" },
      { id: "/Users/dev/notes/other", name: "other" },
    ];
    expect(projectPathHints(projects)).toEqual(
      new Map([
        [projects[0]!.id, "first/client"],
        [projects[1]!.id, "second/client"],
        [projects[2]!.id, "notes"],
      ]),
    );
  });

  it("distinguishes nested roots and preserves Windows separators", () => {
    expect(
      projectPathHints([
        { id: "/notes/origin", name: "origin" },
        { id: "/home/dev/notes/origin", name: "origin" },
        { id: "C:\\work\\first\\client\\origin", name: "origin" },
        { id: "C:\\work\\second\\client\\origin", name: "origin" },
      ]),
    ).toEqual(
      new Map([
        ["/notes/origin", "/notes/origin"],
        ["/home/dev/notes/origin", "dev/notes"],
        ["C:\\work\\first\\client\\origin", "first\\client"],
        ["C:\\work\\second\\client\\origin", "second\\client"],
      ]),
    );
  });
});
