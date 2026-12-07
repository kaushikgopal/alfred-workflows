import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const builder = path.resolve(__dirname, "../scripts/build-places.py");

function countryRow(code = "US", name = "Testland"): string {
  const fields = Array<string>(19).fill("");
  fields[0] = code;
  fields[1] = "USA";
  fields[2] = "840";
  fields[3] = "US";
  fields[4] = name;
  return fields.join("\t");
}

function cityRow(overrides: Record<number, string> = {}): string {
  const fields = Array<string>(19).fill("");
  Object.assign(fields, {
    0: "123",
    1: "Testville",
    2: "Testville",
    4: "37.7",
    5: "-122.4",
    6: "P",
    7: "PPLC",
    8: "US",
    14: "100000",
    15: "0",
    16: "0",
    17: "America/Los_Angeles",
    18: "2026-01-01",
    ...overrides,
  });
  return fields.join("\t");
}

function runBuilder(cities: string, countries: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "world-time-places-test-"));
  const citiesPath = path.join(dir, "cities15000.txt");
  const countriesPath = path.join(dir, "countryInfo.txt");
  const outputPath = path.join(dir, "places.json");
  fs.writeFileSync(citiesPath, cities);
  fs.writeFileSync(countriesPath, countries);
  fs.writeFileSync(outputPath, "previous catalog");
  const result = spawnSync(
    "python3",
    [builder, "--cities", citiesPath, "--countries", countriesPath, "--output", outputPath],
    { encoding: "utf8" }
  );
  return {
    outputPath,
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

const malformedInputs = [
  {
    name: "truncated city row",
    cities: `${cityRow()}\n${cityRow({ 0: "124", 1: "Cutoff City" }).split("\t").slice(0, 17).join("\t")}\n`,
    countries: `${countryRow()}\n${countryRow("CA", "Elsewhere")}\n`,
    diagnostic: /cities15000\.txt:2: expected at least 18 fields, got 17/,
  },
  {
    name: "truncated country row",
    cities: `${cityRow()}\n${cityRow({ 0: "124", 1: "Elsewhere City", 8: "CA", 5: "-123.1" })}\n`,
    countries: `${countryRow()}\nCA\tCAN\t124\tCA\n`,
    diagnostic: /countryInfo\.txt:2: expected at least 5 fields, got 4/,
  },
  {
    name: "invalid numeric city field",
    cities: `${cityRow({ 4: "not-a-latitude" })}\n`,
    countries: `${countryRow()}\n`,
    diagnostic: /cities15000\.txt:1: invalid numeric city field/,
  },
  {
    name: "missing country code or name",
    cities: `${cityRow()}\n`,
    countries: `${countryRow()}\n${countryRow("", "")}\n`,
    diagnostic: /countryInfo\.txt:2: missing country code or name/,
  },
  {
    name: "empty city source",
    cities: "",
    countries: `${countryRow()}\n`,
    diagnostic: /cities15000\.txt: no usable city records/,
  },
  {
    name: "empty country source",
    cities: `${cityRow()}\n`,
    countries: "",
    diagnostic: /countryInfo\.txt: no country records/,
  },
];

for (const c of malformedInputs) {
  test(`build-places: rejects ${c.name} without replacing the catalog`, () => {
    const run = runBuilder(c.cities, c.countries);
    try {
      assert.equal(run.status, 1, run.stderr);
      assert.match(run.stderr, c.diagnostic);
      assert.equal(fs.readFileSync(run.outputPath, "utf8"), "previous catalog");
    } finally {
      run.cleanup();
    }
  });
}

test("build-places: valid GeoNames input keeps existing filtering and catalog output", () => {
  const cities = [
    "",
    cityRow(),
    cityRow({ 0: "124", 1: "Smalltown", 7: "PPL", 14: "1000" }),
    cityRow({ 0: "125", 1: "Unknown Zone", 17: "Mars/Nope" }),
  ].join("\n");
  const countries = `# GeoNames country data\n${countryRow()}\n`;
  const run = runBuilder(cities, countries);
  try {
    assert.equal(run.status, 0, run.stderr);
    const index = JSON.parse(fs.readFileSync(run.outputPath, "utf8"));
    assert.deepEqual(index.cities.map((row: unknown[]) => row[0]), ["Testville"]);
    assert.equal(index.countries.US[0], "Testland");
    assert.equal(index.tzs[index.cities[0][2]], "America/Los_Angeles");
  } finally {
    run.cleanup();
  }
});
