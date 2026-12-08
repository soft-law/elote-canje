// Generates src/generated from ../idl/elote_canje.json (copy target/idl there after a build).
import { createFromRoot } from "codama";
import { rootNodeFromAnchor } from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";
import { readFileSync } from "node:fs";

const idl = JSON.parse(readFileSync(new URL("../idl/elote_canje.json", import.meta.url), "utf8"));
const out = new URL(".", import.meta.url).pathname;
await createFromRoot(rootNodeFromAnchor(idl)).accept(renderVisitor(out, { deleteFolderBeforeRendering: true, syncPackageJson: false }));
