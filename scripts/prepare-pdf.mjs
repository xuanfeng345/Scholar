import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
const pkg = JSON.parse(
  await readFile("node_modules/pdfjs-dist/package.json", "utf8"),
);
await mkdir("public/pdfjs", { recursive: true });
for (const dir of ["cmaps", "standard_fonts", "wasm"]) {
  await cp(`node_modules/pdfjs-dist/${dir}`, `public/pdfjs/${dir}`, {
    recursive: true,
  });
}
await writeFile(
  "public/pdfjs/version.json",
  JSON.stringify({ version: pkg.version }),
);
console.log(`Local PDF assets prepared: ${pkg.version}`);
