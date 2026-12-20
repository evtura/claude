import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { build } from "esbuild";

// The bundle is committed so that .mcp.json works on a fresh clone with
// no build step. `make check-shim` rebuilds into SHIM_OUTFILE and compares
// it with the committed copy.
const outfile = process.env.SHIM_OUTFILE || "dist/evtura-mcp-shim.cjs";

const { metafile } = await build({
  entryPoints: ["src/index.ts"],
  outfile,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node18",
  legalComments: "none",
  external: ["node:*"],
  metafile: true,
});

// The bundle carries other people's code, so their licenses ship beside it.
const packages = new Set();
for (const input of Object.keys(metafile.inputs)) {
  const dir = input.match(/^.*node_modules\/(@[^/]+\/[^/]+|[^/]+)/)?.[0];
  if (dir) packages.add(dir);
}
const notices = [...packages].sort().map((dir) => {
  const { name, version, license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const texts = readdirSync(dir)
    .filter((file) => /^(licen[cs]e|notice|copying)/i.test(file))
    .sort()
    .map((file) => readFileSync(join(dir, file), "utf8").replace(/\r\n/g, "\n").trim());
  const text = texts.join("\n\n") || `(no license file in the package; declared license: ${license})`;
  return `${"=".repeat(72)}\n${name} ${version} (${license})\n${"=".repeat(72)}\n\n${text}\n`;
});
const noticesFile = join(dirname(outfile), "THIRD_PARTY_NOTICES.txt");
writeFileSync(noticesFile, `Third-party packages included in evtura-mcp-shim.cjs.\n\n${[...new Set(notices)].join("\n")}`);

console.log(`wrote ${outfile}`);
