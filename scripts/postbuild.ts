import { readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";

const buildIndex = join(process.cwd(), "build", "index.js");
const entrySourcePath = join(process.cwd(), "entry.ts");

if (existsSync(buildIndex) && existsSync(entrySourcePath)) {
  const tsSource = readFileSync(entrySourcePath, "utf-8")
    .replaceAll("./build/handler.js", "./handler.js")
    .replaceAll("./build/mime.conf.js", "./mime.conf.js");

  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const jsCode = transpiler.transformSync(tsSource);

  writeFileSync(buildIndex, jsCode);
  console.log(
    "✔ Successfully wrapped build/index.js from entry.ts with tenant reverse proxy",
  );
}
