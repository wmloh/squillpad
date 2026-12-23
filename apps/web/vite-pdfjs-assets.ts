import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

/** Folders PDF.js reads at run time, and the files each PDF feature needs from them. */
const FOLDERS: Readonly<Record<string, RegExp>> = {
  cmaps: /./,
  standard_fonts: /./,
  // The host's security policy blocks WebAssembly, so only the JavaScript image decoders ship.
  wasm: /_nowasm_fallback\.js$|^LICENSE_.*(?:JBIG2|OPENJPEG)$/,
};

/** Serves PDF.js character maps, fonts and image decoders from `pdfjs/`, so PDFs work offline. */
export function pdfjsAssets(): Plugin {
  const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  const files = new Map<string, string>();
  for (const [folder, wanted] of Object.entries(FOLDERS)) {
    for (const name of readdirSync(join(root, folder))) {
      if (wanted.test(name)) files.set(`pdfjs/${folder}/${name}`, join(root, folder, name));
    }
  }
  return {
    name: "squillpad-pdfjs-assets",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const file = files.get((request.url ?? "").split("?")[0]!.slice(1));
        if (file === undefined) return next();
        response.setHeader(
          "content-type",
          file.endsWith(".js") ? "text/javascript; charset=utf-8" : "application/octet-stream",
        );
        response.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [fileName, file] of files) {
        this.emitFile({ type: "asset", fileName, source: readFileSync(file) });
      }
    },
  };
}
