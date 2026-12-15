// @vitest-environment node
// Components use the semantic tokens supplied by theme.css and its light-theme stylesheet.
// Reading the raw palette would skip the theme a person selects.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, win32 } from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "postcss";
import {
  ScriptKind,
  ScriptTarget,
  SyntaxKind,
  createSourceFile,
  forEachChild,
  isIdentifier,
  isJsxAttribute,
  isJsxExpression,
  isNoSubstitutionTemplateLiteral,
  isAsExpression,
  isBinaryExpression,
  isConditionalExpression,
  isNumericLiteral,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPrefixUnaryExpression,
  isPropertyAssignment,
  isSatisfiesExpression,
  isSpreadAssignment,
  isStringLiteral,
  isTemplateExpression,
  isVariableDeclaration,
  type Expression,
  type Node,
  type ObjectLiteralExpression,
} from "typescript";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const THEME = "shared/theme.css";
const LIGHT_THEME = "shared/theme-light.css";

/** Files allowed to name their own colours, and why. */
const OWN_COLOURS: Record<string, string> = {
  "shared/brand.tsx": "the brand mark is drawn in its own colours (PRD NFR-18)",
};

const HOW =
  "Use a variable from src/shared/theme.css; its values come from the v1 design (docs/design/v1, " +
  "source/ has the exact ones). If the design needs a value the theme lacks, add it there as a " +
  "palette value and a role. Only line geometry is written out (apps/desktop/AGENTS.md): border " +
  "and outline widths, an outline's offset and the 1px gap between adjacent rows.";

const COLOUR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/;
const HEX = /#[0-9a-fA-F]{3,8}\b/;
// What a colour property may hold besides a theme role: words that name no colour of their own.
const NO_COLOUR = new Set(["inherit", "initial", "unset", "revert", "transparent", "currentcolor", "none"]);
// The other words a shorthand holding a colour may contain (border and outline styles, decoration
// lines, background placement, table borders); none of them is a colour.
const NOT_A_COLOUR = new Set(
  (
    "solid dashed dotted double groove ridge inset outset hidden thin medium thick underline overline " +
    "line-through wavy auto repeat no-repeat repeat-x repeat-y space round center top bottom left right " +
    "cover contain fixed scroll local padding-box border-box content-box collapse separate"
  ).split(" "),
);
// Every colour CSS names, for variables, whose values may be words that are not colours.
const NAMED = new Set(
  (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet " +
    "brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue " +
    "darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange " +
    "darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise " +
    "darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia " +
    "gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo " +
    "ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan " +
    "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue " +
    "lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon " +
    "mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue " +
    "mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin " +
    "navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen " +
    "paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red " +
    "rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue " +
    "slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white " +
    "whitesmoke yellow yellowgreen"
  ).split(" "),
);

/** The words of a value, its `var(…)`s, functions' names, numbers and punctuation taken out. */
function words(value: string): string[] {
  let rest = value;
  while (/var\([^()]*\)/.test(rest)) rest = rest.replace(/var\([^()]*\)/g, " ");
  return rest
    .replace(/[a-z-]+\(/gi, " ")
    .split(/[\s,()/]+/)
    .filter((word) => /^[a-z][a-z-]*$/i.test(word))
    .map((word) => word.toLowerCase());
}

/**
 * Whether a value given to a colour property holds a colour of its own: anything but a theme role,
 * a word that names no colour, or (in a shorthand) a width, style or placement is one, so a colour
 * no list foresaw is still caught.
 */
function holdsColour(value: string): boolean {
  return words(value).some((word) => !NO_COLOUR.has(word) && !NOT_A_COLOUR.has(word));
}

const COLOUR_PROPERTIES =
  /^(?:color|background(?:-color)?|border(?:-[a-z]+)*|outline(?:-color)?|fill|stroke|box-shadow|text-shadow|text-decoration(?:-color)?|caret-color|accent-color|column-rule(?:-color)?|stop-color|flood-color|lighting-color)$/;
const SPACING_PROPERTIES =
  /^(?:padding|margin)(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?$|^(?:row-|column-)?gap$/;
const LENGTH = /(?<![\w-])-?\d*\.?\d+(?:px|rem|em|pt)\b/g;

/** A path below src as the constants above write it: forward slashes on every platform. */
function srcPath(relativePath: string): string {
  return relativePath.replaceAll("\\", "/");
}

function files(dir: string, extension: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path, extension);
    return entry.name.endsWith(extension) ? [srcPath(relative(SRC, path))] : [];
  });
}

function read(file: string): string {
  return readFileSync(join(SRC, file), "utf8");
}

/**
 * Every declaration of a stylesheet with its line, read by a CSS parser: those of nested rules and
 * at-rules included, and never a selector, an at-rule's condition or a comment.
 */
function declarations(css: string): { line: number; property: string; value: string }[] {
  const found: { line: number; property: string; value: string }[] = [];
  parse(css).walkDecls((declaration) => {
    found.push({
      line: declaration.source?.start?.line ?? 0,
      property: declaration.prop,
      value: declaration.value.trim(),
    });
  });
  return found;
}

/**
 * What is wrong with `value` given to the CSS `property`, if anything. Stylesheets and components'
 * inline styles both come here, so they allow and refuse the same things.
 */
function problem(property: string, value: string): string | null {
  if (/var\(--palette-/.test(value)) return "reads the palette instead of a theme role";
  // The theme defines every role, so a fallback could only carry a literal past the rules below.
  if (/var\(\s*--[\w-]+\s*,/.test(value)) return "gives a theme role a fallback; roles are always defined";
  if (HEX.test(value) || COLOUR_FUNCTION.test(value)) return "names a colour";
  // 1px is line geometry (a row gap, a border's width), the only length written out.
  const lengths = (value.match(LENGTH) ?? []).filter((length) => length !== "1px");
  if (property.startsWith("--")) {
    // A variable of a stylesheet's own would carry a literal past every rule below.
    if (words(value).some((word) => NAMED.has(word))) return "names a colour";
    return lengths.length > 0 ? "keeps a size of its own in a variable" : null;
  }
  if (/^border(?:-[a-z]+)*-radius$/.test(property)) {
    return /^(?:(?:var\(--radius-[a-z]+\)|0|50%)\s*)+$/.test(value) ? null : "sets its own corner";
  }
  if (property === "font") {
    return value === "inherit" || value.replace(/var\(--[a-z0-9-]+\)|[\s/]/g, "") === ""
      ? null
      : "sets its own font";
  }
  if (property === "font-size") {
    return /^(?:var\(--text-[a-z0-9-]+\)|inherit)$/.test(value) ? null : "sets its own font size";
  }
  if (property === "font-family") {
    return /^(?:var\(--font-[a-z]+\)|inherit)$/.test(value) ? null : "sets its own font";
  }
  if (COLOUR_PROPERTIES.test(property) && holdsColour(value)) return "names a colour";
  if (SPACING_PROPERTIES.test(property) && lengths.length > 0) return "sets its own spacing";
  return null;
}

/** Every declaration of a stylesheet that leaves the theme, as `file:line property: value — why`. */
function stylesheetProblems(file: string, css: string): string[] {
  return declarations(css).flatMap(({ line, property, value }) => {
    const wrong = problem(property, value);
    return wrong === null ? [] : [`${file}:${line} ${property}: ${value} — ${wrong}`];
  });
}

/** SVG attributes that take a colour, as JSX writes them. */
const COLOUR_ATTRIBUTES = new Set(["fill", "stroke", "color", "stopColor", "floodColor", "lightingColor"]);

/**
 * What an inline style's value reads as in CSS, or `null` when the source cannot tell. React adds
 * `px` to a bare number, so `borderRadius: 4` is `4px` and `margin: 0` is `0`. In a template each
 * substitution reads as 9, a number the source does not know: `${n}px` is a size of its own while
 * `var(--space-${n})` is still a role, and a value only computed elsewhere is left to its source.
 */
function styleValue(node: Expression): string | null {
  if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (isNumericLiteral(node)) return Number(node.text) === 0 ? "0" : `${node.text}px`;
  if (
    isPrefixUnaryExpression(node) &&
    node.operator === SyntaxKind.MinusToken &&
    isNumericLiteral(node.operand)
  ) {
    return `-${node.operand.text}px`;
  }
  if (isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((span) => `9${span.literal.text}`).join("");
  }
  return null;
}

const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/**
 * Every place a component leaves the theme, as `file:line what — why`, one per line, read with the
 * TypeScript parser so strings, templates and numbers are told apart.
 *
 * Checked: a colour written anywhere in the text; SVG colour attributes; the literal values of a
 * `style` attribute, and of the same file's objects it reaches through a variable, either branch of
 * a condition, `&&`, `||` or `??`, and spreads. Not checked: values that come from props, function
 * calls or other modules; the 设计对照 screens of each UI pull request review those (match-design).
 */
function componentProblems(file: string, source: string): string[] {
  const found = new Map<number, string>();
  const report = (line: number, what: string, why: string | null) => {
    if (why !== null && !found.has(line)) found.set(line, `${file}:${line} ${what} — ${why}`);
  };
  const tree = createSourceFile(file, source, ScriptTarget.Latest, true, ScriptKind.TSX);
  const lineOf = (node: Node) => tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
  // What each name of the file is first set to, for a style object written under a name.
  const named = new Map<string, Expression>();
  const collect = (node: Node) => {
    if (isVariableDeclaration(node) && isIdentifier(node.name) && node.initializer !== undefined) {
      if (!named.has(node.name.text)) named.set(node.name.text, node.initializer);
    }
    forEachChild(node, collect);
  };
  collect(tree);
  /** The object literals a style expression can be, as far as this file shows. */
  const objects = (node: Expression, seen = new Set<Node>()): ObjectLiteralExpression[] => {
    if (seen.has(node)) return [];
    seen.add(node);
    if (isObjectLiteralExpression(node)) {
      return [
        node,
        ...node.properties.flatMap((property) =>
          isSpreadAssignment(property) ? objects(property.expression, seen) : [],
        ),
      ];
    }
    if (isParenthesizedExpression(node) || isAsExpression(node) || isSatisfiesExpression(node)) {
      return objects(node.expression, seen);
    }
    if (isConditionalExpression(node)) {
      return [...objects(node.whenTrue, seen), ...objects(node.whenFalse, seen)];
    }
    if (
      isBinaryExpression(node) &&
      [SyntaxKind.AmpersandAmpersandToken, SyntaxKind.BarBarToken, SyntaxKind.QuestionQuestionToken].includes(
        node.operatorToken.kind,
      )
    ) {
      return [...objects(node.left, seen), ...objects(node.right, seen)];
    }
    if (isIdentifier(node)) {
      const value = named.get(node.text);
      return value === undefined ? [] : objects(value, seen);
    }
    return [];
  };
  const visit = (node: Node) => {
    if (isJsxAttribute(node) && isIdentifier(node.name) && node.initializer !== undefined) {
      const name = node.name.text;
      const value = node.initializer;
      // `fill="red"` and `fill={"red"}` write the same colour.
      const written = isStringLiteral(value)
        ? value.text
        : isJsxExpression(value) && value.expression !== undefined
          ? styleValue(value.expression)
          : null;
      if (COLOUR_ATTRIBUTES.has(name) && written !== null) {
        report(lineOf(node), `${name}=${value.getText(tree)}`, problem(kebab(name), written));
      }
      if (name === "style" && isJsxExpression(value) && value.expression !== undefined) {
        for (const object of objects(value.expression)) {
          for (const property of object.properties) {
            if (!isPropertyAssignment(property)) continue;
            const key =
              isIdentifier(property.name) || isStringLiteral(property.name) ? property.name.text : null;
            const css = styleValue(property.initializer);
            if (key === null || css === null) continue;
            report(
              lineOf(property),
              `${key}: ${property.initializer.getText(tree)}`,
              problem(kebab(key), css),
            );
          }
        }
      }
    }
    forEachChild(node, visit);
  };
  visit(tree);
  source.split("\n").forEach((text, index) => {
    report(
      index + 1,
      text.trim(),
      HEX.test(text) || COLOUR_FUNCTION.test(text)
        ? "names a colour"
        : /var\(--palette-/.test(text)
          ? "reads the palette instead of a theme role"
          : null,
    );
  });
  return [...found].sort(([a], [b]) => a - b).map(([, message]) => message);
}

describe("design tokens", () => {
  // Every rule and allowance of the token bullet in apps/desktop/AGENTS.md, run through reading
  // and judging together, as each file is. For components the check reaches what componentProblems
  // says: literals written in a style attribute, SVG colour attributes, and the same file's objects,
  // branches and spreads they reference; values from props, calls or other modules are reviewed
  // with the 设计对照 screens instead.
  const refusedCss: [string, string][] = [
    [".x { color: #fff; }", "names a colour"],
    [".x { background: rgb(0 0 0 / 50%); }", "names a colour"],
    [".x { border: 1px solid red; }", "names a colour"],
    [".x { box-shadow: 0 2px 6px black; }", "names a colour"],
    [".x { color: var(--palette-grey-100); }", "reads the palette instead of a theme role"],
    [".x { font: 600 12px/1.4 sans-serif; }", "sets its own font"],
    [".x { font-size: 12px; }", "sets its own font size"],
    [".x { font-family: Georgia; }", "sets its own font"],
    [".x { padding: 3px var(--space-1); }", "sets its own spacing"],
    [".x { gap: 13px; }", "sets its own spacing"],
    [".x { margin-inline-start: 2px; }", "sets its own spacing"],
    [".x { border-radius: 4px; }", "sets its own corner"],
    [".x { border-top-left-radius: 6px; }", "sets its own corner"],
    [".x { --space-2: 13px; padding: var(--space-2); }", "keeps a size of its own in a variable"],
    [".x { --accent: teal; }", "names a colour"],
    [".x { color: crimson; }", "names a colour"],
    [".x { border-left: 2px solid rebeccapurple; }", "names a colour"],
    [".x { background: linear-gradient(90deg, var(--color-bg), papayawhip); }", "names a colour"],
    [".x { --accent: rebeccapurple; }", "names a colour"],
    [".x { color: var(--color-text, red); }", "gives a theme role a fallback; roles are always defined"],
    [".x { --accent: var(--color-link, red); }", "gives a theme role a fallback; roles are always defined"],
    [
      ".x { padding: var(--space-2, var(--space-1, 3px)); }",
      "gives a theme role a fallback; roles are always defined",
    ],
    ["@media (max-width: 720px) { .x { margin: 5px; } }", "sets its own spacing"],
    ["@supports (display: grid) { .x { gap: 5px; } }", "sets its own spacing"],
    [".row { padding: 13px; &:hover { color: var(--color-text); } }", "sets its own spacing"],
    [".row { padding: var(--space-2); &:hover { color: red; } }", "names a colour"],
  ];
  const allowedCss = [
    ".x { color: var(--color-text); background: transparent; fill: none; stroke: currentColor; }",
    ".x { color: inherit; border: 0; border-color: transparent; text-decoration: underline; }",
    ".x { border-bottom: 1px dashed var(--color-divider); outline: none; border-collapse: collapse; }",
    ".x { background: var(--gradient-brand); accent-color: var(--color-focus); }",
    ".x { border: 1px solid var(--color-border); outline: 2px solid var(--color-focus); outline-offset: -2px; }",
    "li + li { margin-top: 1px; }",
    ".x { font: inherit; font-size: inherit; font-family: inherit; }",
    ".x { font: var(--weight-semibold) var(--text-sm) / var(--line-height) var(--font-sans); }",
    ".x { border-radius: 50%; padding: 0; margin: 0 auto; gap: var(--space-2); }",
    ".x { border-radius: var(--radius-card) var(--radius-card) 0 0; }",
    ".x { --row-gap: 1px; --inset: calc(var(--space-2) + var(--space-1)); }",
    ".rows li:hover { color: var(--color-link-hover); }",
    ".row { padding: var(--space-2); &:hover { background: var(--color-hover); } }",
    "/* color: #fff; padding: 3px */ .x { color: var(--color-text); }",
    "@media (max-width: 720px) { .x { padding: var(--space-1); } }",
  ];
  const refusedTsx: [string, string][] = [
    ['<path fill="#ff0000" />', "names a colour"],
    ['<div style={{ color: "white" }} />', "names a colour"],
    ['<div style={{ color: "crimson" }} />', "names a colour"],
    ['<div style={{ background: "rebeccapurple" }} />', "names a colour"],
    [
      '<div style={{ background: "var(--palette-grey-900)" }} />',
      "reads the palette instead of a theme role",
    ],
    ["<div style={{ fontSize: 12 }} />", "sets its own font size"],
    ['<div style={{ fontFamily: "Georgia" }} />', "sets its own font"],
    ['<div style={{ padding: "3px" }} />', "sets its own spacing"],
    ["<div style={{ rowGap: 3 }} />", "sets its own spacing"],
    ["<div style={{ borderRadius: 4 }} />", "sets its own corner"],
    ['<div style={{ borderTopLeftRadius: "6px" }} />', "sets its own corner"],
    ["<div style={{ padding: `3px` }} />", "sets its own spacing"],
    ["<div style={{ gap: `${size}px` }} />", "sets its own spacing"],
    ["<div style={{ fontSize: `${size}px` }} />", "sets its own font size"],
    ["<div style={{ borderRadius: -4 }} />", "sets its own corner"],
    ['<div style={{ "--accent": "crimson" }} />', "names a colour"],
    ['<circle stroke="crimson" />', "names a colour"],
    ['<stop stopColor="crimson" />', "names a colour"],
    ['<path fill={"crimson"} />', "names a colour"],
    ['const s = { padding: "3px" };\n<div style={s} />', "sets its own spacing"],
    ['<div style={open ? { gap: "var(--space-2)" } : { gap: 5 }} />', "sets its own spacing"],
    ['<div style={wide && { borderRadius: "4px" }} />', "sets its own corner"],
    ['const base = { color: "crimson" };\n<div style={{ ...base, padding: 0 }} />', "names a colour"],
    [
      "const a = { fontSize: 12 };\nconst b = { ...a };\n<div style={b as CSSProperties} />",
      "sets its own font size",
    ],
    ["<path stroke={`crimson`} />", "names a colour"],
    ['<feFlood floodColor="crimson" />', "names a colour"],
    ['<div style={{ lightingColor: "crimson" }} />', "names a colour"],
    [
      '<div style={{ color: "var(--color-text, red)" }} />',
      "gives a theme role a fallback; roles are always defined",
    ],
  ];
  const allowedTsx = [
    '<div style={{ color: "var(--color-text)", padding: "var(--space-2)" }} />',
    '<div style={{ color: "inherit", background: "transparent" }} />',
    '<div style={{ fill: "none", stroke: "currentColor", borderRadius: 0 }} />',
    "<li style={{ marginTop: 1 }} />",
    '<svg fill="none" stroke="currentColor" />',
    '<svg fill={"none"} stroke={colour} />',
    'const s = { padding: "var(--space-2)" };\n<div style={open ? s : { ...s, gap: 0 }} />',
    "<div style={{ ...props.style, ...styleFor(kind) }} />",
    "<div style={{ height: virtual.total, transform: `translateY(${row.start}px)` }} />",
    "<div style={{ padding: `var(--space-${size})`, color: `${colour}`, gap: spacing }} />",
  ];
  const reasons = (found: string[]) => found.map((line) => line.split(" — ")[1]);

  it.each(refusedCss)("refuses the stylesheet %s", (css, reason) => {
    expect(reasons(stylesheetProblems("x.css", css))).toEqual([reason]);
  });

  it.each(allowedCss)("allows the stylesheet %s", (css) => {
    expect(stylesheetProblems("x.css", css)).toEqual([]);
  });

  it.each(refusedTsx)("refuses the component line %s", (source, reason) => {
    expect(reasons(componentProblems("x.tsx", source))).toEqual([reason]);
  });

  it.each(allowedTsx)("allows the component line %s", (source) => {
    expect(componentProblems("x.tsx", source)).toEqual([]);
  });

  it("judges every SVG colour attribute as a colour property", () => {
    expect([...COLOUR_ATTRIBUTES].filter((name) => !COLOUR_PROPERTIES.test(kebab(name)))).toEqual([]);
  });

  it("says where a stylesheet leaves the theme", () => {
    expect(stylesheetProblems("x.css", ".x {\n  --space-2: 13px;\n  padding: var(--space-2);\n}")).toEqual([
      "x.css:2 --space-2: 13px — keeps a size of its own in a variable",
    ]);
  });

  it("names files the way its exceptions do on Windows too", () => {
    // Windows paths come back with backslashes; the theme and brand.tsx must still be recognised.
    expect(srcPath(win32.relative("C:\\ui\\src", "C:\\ui\\src\\shared\\theme.css"))).toBe(THEME);
    expect(srcPath(win32.relative("C:\\ui\\src", "C:\\ui\\src\\shared\\brand.tsx"))).toBe(
      Object.keys(OWN_COLOURS)[0],
    );
  });

  it("leaves every colour, font size, spacing and corner of a stylesheet to the theme", () => {
    const found = files(SRC, ".css")
      .filter((file) => file !== THEME && file !== LIGHT_THEME)
      .flatMap((file) => stylesheetProblems(file, read(file)));
    expect(found, `${found.join("\n")}\n\n${HOW}`).toEqual([]);
  });

  it("leaves colours, font sizes and spacing of components to the theme", () => {
    const found = files(SRC, ".tsx")
      .filter((file) => !(file in OWN_COLOURS))
      .flatMap((file) => componentProblems(file, read(file)));
    expect(found, `${found.join("\n")}\n\n${HOW}`).toEqual([]);
  });

  it("keeps the palette inside the theme, where only a theme block reads it", () => {
    const theme = `${read(THEME)}\n${read(LIGHT_THEME)}`;
    const palette = new Set([...theme.matchAll(/(--palette-[a-z0-9-]+)\s*:/g)].map((match) => match[1]));
    const used = new Set([...theme.matchAll(/var\((--palette-[a-z0-9-]+)\)/g)].map((match) => match[1]));
    // Every palette value a role reads exists; a typo would leave the role without a colour.
    expect([...used].filter((name) => !palette.has(name))).toEqual([]);
  });

  it("defines the same roles in both themes", () => {
    const roles = (file: string, mode: string) => {
      const found: string[] = [];
      parse(read(file)).walkRules(`:root[data-theme="${mode}"]`, (rule) => {
        rule.walkDecls(/^--(?:color|gradient|shadow)-/, (decl) => {
          found.push(decl.prop);
        });
      });
      return found.sort();
    };
    const dark = roles(THEME, "dark");
    expect(dark).toContain("--color-bg");
    expect(roles(LIGHT_THEME, "light")).toEqual(dark);
  });
});
