const records = readFileSync(path, "utf8").split("\n");
for (const line of records) {
  parseLine(line);
}
