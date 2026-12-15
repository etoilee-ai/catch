// An experiment on freshly generated fixtures only. There is no user-supplied import path.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { digest } from "./quality60.ts";

const marker = "\n<!-- catch-authority-v0 -->\n";
const prefix = Buffer.from(marker + "```jsonl\n");
const footer = Buffer.from("\n```\n<!-- /catch-authority-v0 -->\n");
function encode(readable: string, header: object, raw: Buffer) {
  const meta = JSON.stringify({
    ...header,
    projection_sha256: digest(Buffer.from(readable)),
    payload_bytes: raw.length,
    payload_sha256: digest(raw),
  });
  return Buffer.concat([Buffer.from(readable), prefix, Buffer.from(meta + "\n"), raw, footer]);
}

function decode(document: Buffer) {
  const start = document.lastIndexOf(prefix);
  assert(start >= 0, "missing archive frame");
  const metadataStart = start + prefix.length;
  const metadataEnd = document.indexOf(10, metadataStart);
  assert(metadataEnd > metadataStart);
  const header = JSON.parse(document.subarray(metadataStart, metadataEnd).toString("utf8"));
  assert.equal(digest(document.subarray(0, start)), header.projection_sha256, "readable projection changed");
  const rawStart = metadataEnd + 1;
  const raw = document.subarray(rawStart, rawStart + header.payload_bytes);
  assert.equal(raw.length, header.payload_bytes, "truncated archive payload");
  assert.equal(digest(raw), header.payload_sha256, "archive payload changed");
  assert(document.subarray(rawStart + raw.length).equals(footer), "invalid archive footer");
  return { header, raw };
}

function checkFrame() {
  const bodies = [
    "```\n```jsonl\n",
    marker,
    "## User\n---\n<!-- /catch-authority-v0 -->",
    "你好\r\n🙂\n",
    '{"$stripped":{"len":0,"hash":"0"}}',
    "\u0000",
  ];
  for (const text of bodies) {
    const raw = Buffer.from(
      JSON.stringify({ type: "unknown", body: text, items: [null, false, 1, { nested: text }] }) + "\n",
    );
    assert.deepEqual(decode(encode(text, {}, raw)).raw, raw);
  }
  const raw = Buffer.from('{"n":1}\n');
  const full = encode("text", {}, raw);
  assert.throws(() => decode(full.subarray(0, -footer.length - 1)), /truncated/);
  const tampered = Buffer.from(full);
  tampered[tampered.indexOf(raw) + 5] = 50;
  assert.throws(() => decode(tampered), /payload changed/);
  const edited = Buffer.from(full);
  edited[0] = 88;
  assert.throws(() => decode(edited), /projection changed/);
}

type Row = Record<string, SQLOutputValue>;
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
function rows(db: DatabaseSync, name: string) {
  return db
    .prepare("SELECT * FROM " + quote(name) + (name === "block" ? " ORDER BY file_id, first_seq" : ""))
    .all();
}
function unpack(block: Row) {
  const bytes = block.data as Uint8Array;
  return block.sealed ? zstdDecompressSync(bytes) : Buffer.from(bytes);
}
function insert(db: DatabaseSync, name: string, row: Row) {
  const cols = Object.keys(row);
  const sql =
    "INSERT INTO " +
    quote(name) +
    " (" +
    cols.map(quote).join(",") +
    ") VALUES (" +
    cols.map(() => "?").join(",") +
    ")";
  db.prepare(sql).run(...Object.values(row));
}

type Cell = SQLOutputValue | { blob: string };
function metadata(archive: DatabaseSync) {
  const schema = archive
    .prepare(
      "SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid",
    )
    .all() as { type: string; name: string; sql: string }[];
  const tables = archive
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('block','source_file') ORDER BY name",
    )
    .all() as { name: string }[];
  const auxiliary = tables.map(({ name }) => {
    const columns = archive
      .prepare("PRAGMA table_info(" + quote(name) + ")")
      .all()
      .map((x) => String(x.name));
    return {
      name,
      columns,
      rows: rows(archive, name).map((row) =>
        columns.map((key): Cell => {
          const value = row[key];
          return value instanceof Uint8Array ? { blob: Buffer.from(value).toString("base64") } : value;
        }),
      ),
    };
  });
  return { version: 0, schema, auxiliary, source_files: [] as string[] };
}

function exportArchive(archive: DatabaseSync, index: DatabaseSync, dir: string) {
  const manifest = metadata(archive);
  let compressed = 0,
    payload = 0,
    readable = 0,
    records = 0,
    bytes = 0;
  function save(name: string, doc: Buffer) {
    writeFileSync(join(dir, name), doc);
    bytes += doc.length;
  }
  const selectBlocks = archive.prepare("SELECT * FROM block WHERE file_id=? ORDER BY first_seq");
  const messages = index.prepare("SELECT sender,at,text FROM message WHERE file_id=? ORDER BY seq,id");
  for (const source of archive.prepare("SELECT * FROM source_file ORDER BY id").all()) {
    const blocks = selectBlocks.all(source.id);
    const raw = Buffer.concat(blocks.map(unpack));
    let body = "# " + source.agent + " / source " + source.id + "\n\n";
    for (const msg of messages.all(source.id))
      body += "## " + msg.sender + " · " + msg.at + "\n\n" + msg.text + "\n\n";
    const name = source.agent + "-" + source.id + ".md";
    const headers = blocks.map(({ data, ...header }) => {
      compressed += (data as Uint8Array).length;
      return header;
    });
    save(name, encode(body, { source, blocks: headers }, raw));
    manifest.source_files.push(name);
    records += Number(source.record_count);
    payload += raw.length;
    readable += Buffer.byteLength(body);
  }
  const raw = Buffer.from(JSON.stringify(manifest));
  save(
    "archive-metadata.md",
    encode(
      "# Catch archive metadata\n\nFormat demonstration; not a supported Catch import format.\n",
      {},
      raw,
    ),
  );
  return { manifest, bytes, compressed, payload, readable, records };
}

function rebuild(db: DatabaseSync, dir: string, expected: ReturnType<typeof metadata>) {
  const metadataBytes = decode(readFileSync(join(dir, "archive-metadata.md"))).raw;
  const manifest = JSON.parse(metadataBytes.toString()) as typeof expected;
  assert.equal(digest(metadataBytes), digest(Buffer.from(JSON.stringify(expected))));
  // Only execute the schema obtained from the CLI-created SQLite fixture.
  db.exec("BEGIN");
  for (const row of expected.schema) if (row.type === "table") db.exec(row.sql);
  for (const table of manifest.auxiliary) {
    if (table.name === "sqlite_sequence") db.exec("DELETE FROM sqlite_sequence");
    for (const row of table.rows)
      insert(
        db,
        table.name,
        Object.fromEntries(
          row.map((cell, i) => [
            table.columns[i],
            cell && typeof cell === "object" && "blob" in cell ? Buffer.from(cell.blob, "base64") : cell,
          ]),
        ),
      );
  }
  for (const name of manifest.source_files) {
    const { header, raw } = decode(readFileSync(join(dir, name)));
    insert(db, "source_file", header.source);
    let offset = 0;
    for (const block of header.blocks) {
      const part = raw.subarray(offset, offset + block.raw_bytes);
      assert.equal(part.length, block.raw_bytes);
      offset += part.length;
      insert(db, "block", { ...block, data: block.sealed ? zstdCompressSync(part) : part });
    }
    assert.equal(offset, raw.length);
  }
  for (const row of expected.schema) if (row.type !== "table") db.exec(row.sql);
  db.exec("COMMIT");
  assert.equal(db.prepare("PRAGMA quick_check").get()?.quick_check, "ok");
}

export function roundTrip(input: string, destination: string, dir: string) {
  checkFrame();
  mkdirSync(dir);
  const archive = new DatabaseSync(join(input, "archive.db"), { readOnly: true });
  const index = new DatabaseSync(join(input, "index.db"), { readOnly: true });
  const rebuilt = new DatabaseSync(join(destination, "archive.db"), { enableForeignKeyConstraints: false });
  try {
    const { manifest, ...sizes } = exportArchive(archive, index, dir);
    rebuild(rebuilt, dir, manifest);
    for (const { name } of [...manifest.auxiliary, { name: "source_file" }]) {
      const canonical = (db: DatabaseSync) =>
        rows(db, name)
          .map((row) => JSON.stringify(row))
          .sort();
      assert.deepEqual(canonical(rebuilt), canonical(archive), name);
    }
    const before = rows(archive, "block"),
      after = rows(rebuilt, "block");
    assert.equal(before.length, after.length);
    const canonical = (block: Row) => ({ ...block, data: digest(unpack(block)) });
    before.forEach((block, i) => assert.deepEqual(canonical(after[i]), canonical(block)));
    return {
      archive: statSync(join(input, "archive.db")).size,
      files: manifest.source_files.length,
      blocks: before.length,
      ...sizes,
    };
  } finally {
    rebuilt.close();
    archive.close();
    index.close();
  }
}
