import type { DiagramModuleDefinition, DiagramModuleSummary } from "@squillpad/core-model";
import type { DiagramModuleLibrary } from "@squillpad/ui";
import { requestJson } from "./host-api";

const path = "/api/diagram-modules";
function write(url: string, method: string, body: object) {
  return requestJson(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function diagramModuleLibrary(revision: number): DiagramModuleLibrary {
  return {
    revision,
    async list() {
      return (await requestJson<{ modules: DiagramModuleSummary[] }>(path, {})).modules;
    },
    load: (id) => requestJson<DiagramModuleDefinition>(`${path}/${id}`, {}),
    save: (name, document, replace) =>
      replace
        ? write(`${path}/${replace.id}`, "PUT", { name, document, revision: replace.revision })
        : write(path, "POST", { name, document }),
    rename: (module, name) =>
      write(`${path}/${module.id}`, "PATCH", { name, revision: module.revision }),
    delete: (module) => write(`${path}/${module.id}`, "DELETE", { revision: module.revision }),
  };
}
