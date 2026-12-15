// Bare session IDs are useful in text output only when they identify one source.
export function mentionsSession(
  text: string,
  evidence: { agent: string; session: string },
  sessions: Set<string>,
  source: "input" | "output" | "cli" = "input",
) {
  const { agent, session } = evidence;
  if (!text.includes(session)) return false;
  if (![...sessions].some((key) => key !== agent + "/" + session && key.endsWith("/" + session))) {
    const id = session.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp("(?<![\\p{L}\\p{N}_.-])" + id + "(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}_-])", "u").test(
      text,
    );
  }
  function matches(value: unknown): boolean {
    if (!value || typeof value !== "object") return false;
    if ("session_id" in value && "agent" in value && value.agent === agent && value.session_id === session)
      return true;
    return Object.values(value).some(matches);
  }
  try {
    return matches(JSON.parse(text));
  } catch {
    // CLI input names the two fields together. Search output prints a project in between.
    const lines = text.split(/\r?\n/);
    return lines.some((line, index) => {
      if (
        line.endsWith("# " + agent + " · " + session) ||
        line.includes("[" + agent + " · " + session + "](")
      )
        return true;
      if (source !== "input") {
        // Only CLI headings guarantee the outer columns. SQL projections
        // can put an arbitrary project label in the first column.
        const time = /^(?:\d{4}-\d\d-\d\d \d\d:\d\dZ|\(no time\))  /;
        const status = /  (?:messages \d+-\d+ of \d+|no prompts or replies)$/;
        const row = line.trim();
        if (source === "cli" && (time.test(row) || status.test(row))) {
          const body = time.test(row)
            ? row.replace(time, "").replace(/  \(some words only\)$/, "")
            : row.replace(status, "");
          return (
            body.split("  ").length >= 3 && body.startsWith(agent + "  ") && body.endsWith("  " + session)
          );
        }
        const table = labeledRow(lines, index, agent, session);
        if (table !== null) return table;
        return row.split(/[\s|'"()]+/).includes(agent + "/" + session);
      }
      return line.split(/[;|&()<>]+/).some((command) => {
        const fields = command.split(/[\s/'"]+/);
        return fields.some((field, i) => field === agent && fields[i + 1] === session);
      });
    });
  }
}

// Accept just one table with an explicit header. Never infer column order
// from the values, even if one happens to be a known agent.
function labeledRow(lines: string[], index: number, agent: string, session: string) {
  if (index === 0) return null;
  const header = lines[0].trim();
  const separator = header.includes("|") ? /\s*\|\s*/ : header.includes("\t") ? /\t/ : / {2,}/;
  const columns = header.split(separator);
  const a = columns.indexOf("agent"),
    id = columns.indexOf("session_id");
  if (a < 0 || id < 0) return null;
  if (a !== columns.lastIndexOf("agent") || id !== columns.lastIndexOf("session_id")) return false;
  const fields = lines[index].trim().split(separator);
  return fields.length === columns.length && fields[a] === agent && fields[id] === session;
}
