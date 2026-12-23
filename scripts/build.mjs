import { cpSync, mkdirSync, rmSync } from "node:fs";
import { build, context } from "esbuild";

const serve = process.argv.includes("--serve");
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist");
cpSync("public", "dist", { recursive: true });
const options = {
  entryPoints: { main: "src/ui/main.ts", style: "src/style.css", index: "src/index.html" },
  loader: { ".html": "copy" },
  outdir: "dist", bundle: true, format: "esm", target: "es2023", minify: !serve, sourcemap: true, logLevel: "info",
};
if (serve) {
  const ctx = await context(options);
  await ctx.watch();
  const { port } = await ctx.serve({ servedir: "dist", host: "127.0.0.1", port: 5173 });
  console.log(`http://127.0.0.1:${port}/`);
} else await build(options);
