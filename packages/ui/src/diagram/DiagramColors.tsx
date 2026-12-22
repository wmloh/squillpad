import { useState } from "react";
import {
  availableDiagramColors,
  globalDiagramColor,
  type DiagramColorVariable,
  type DiagramDocument,
} from "@squillpad/core-model";
import { ColorField, TextField } from "./DiagramFields";
import { DiagramToolIcon } from "./diagram-tool-icons";
import type { Commit } from "./diagram-layout";

/** Distinct from the preset palette, so a new variable is visible where it is first used. */
const NEW_COLOR = "#2563eb";
const plainName = (value: string) => value.trim().replace(/^#/u, "");

/** Lists and edits the color variables of a module, or of the whole diagram when owner is null. */
export function ColorVariables({
  document,
  owner,
  variables,
  commit,
  disabled,
}: {
  document: DiagramDocument;
  owner: string | null;
  variables: readonly DiagramColorVariable[];
  commit: Commit;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState("");
  // Module variables can follow a diagram variable; diagram variables hold their own color.
  const globals = owner === null ? [] : availableDiagramColors(document, null);
  function add() {
    const name = plainName(draft);
    if (
      name &&
      !variables.some((variable) => variable.name === name) &&
      commit({
        kind: "set-color",
        owner,
        variable: { name, color: NEW_COLOR },
      })
    )
      setDraft("");
  }
  return (
    <div className="diagram-variables">
      {variables.map((variable) => (
        <div className="diagram-variable" key={variable.name}>
          <TextField
            name={`Name of #${variable.name}`}
            hideName
            value={`#${variable.name}`}
            set={(value) =>
              commit({ kind: "rename-color", owner, name: variable.name, to: plainName(value) })
            }
          />
          <ColorField
            name={`#${variable.name} color`}
            hideName
            disabled={disabled}
            value={variable.color}
            variable={
              variable.global === undefined ? undefined : globalDiagramColor(variable.global)
            }
            options={globals}
            set={(choice) =>
              choice &&
              commit({
                kind: "set-color",
                owner,
                variable: {
                  name: variable.name,
                  color: choice.color,
                  ...(choice.variable === undefined
                    ? {}
                    : {
                        global: globals.find((option) => option.reference === choice.variable)!
                          .name,
                      }),
                },
              })
            }
          />
          <button
            type="button"
            className="diagram-icon-button"
            aria-label={`Remove #${variable.name}`}
            title={`Remove #${variable.name}. Shapes keep its color.`}
            onClick={() => commit({ kind: "remove-color", owner, name: variable.name })}
          >
            <DiagramToolIcon name="remove" />
          </button>
        </div>
      ))}
      <div className="diagram-variable diagram-variable--new">
        <input
          aria-label={owner === null ? "New diagram color" : "New module color"}
          placeholder="#new-color"
          value={draft}
          maxLength={33}
          spellCheck={false}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            add();
          }}
        />
        <button
          type="button"
          className="diagram-icon-button"
          aria-label={owner === null ? "Add diagram color" : "Add module color"}
          title="Add color variable"
          disabled={!plainName(draft)}
          onClick={add}
        >
          <DiagramToolIcon name="add" />
        </button>
      </div>
    </div>
  );
}
