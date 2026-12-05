import { build } from "esbuild";
import { copyFile, mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const source = dirname(fileURLToPath(import.meta.url));
const root = process.argv[2];
if (!root) throw new Error("Pass the Pi runtime output directory");
const destination = resolve(root);
const result = await build({
  absWorkingDir: source,
  entryPoints: ["worker.mjs"],
  outfile: join(destination, "worker.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  banner: { js: 'import {createRequire} from "node:module"; const require = createRequire(import.meta.url);' },
  legalComments: "external",
  metafile: true,
});
await copyFile(join(source, "PI-LICENSE.txt"), join(destination, "PI-LICENSE.txt"));

const dependencies = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  const parts = input.split("/");
  const index = parts.lastIndexOf("node_modules");
  if (index < 0) continue;
  const count = parts[index + 1].startsWith("@") ? 2 : 1;
  dependencies.add(resolve(source, ...parts.slice(0, index + 1 + count)));
}
for (const directory of dependencies) {
  const { name, version } = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
  const notices = (await readdir(directory)).filter((file) => /^(licen[sc]e|notice|copying)(\.|$)/i.test(file));
  const target = join(destination, "licenses", name, version);
  await mkdir(target, { recursive: true });
  for (const file of notices) await copyFile(join(directory, file), join(target, file));
}
console.log(relative(process.cwd(), destination));
