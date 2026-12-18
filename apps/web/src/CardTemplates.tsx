import type { CardTemplate } from "@squillpad/core-model";
import type {
  KanbanBoardServices,
  KanbanCardTemplateRequest,
  KanbanCardTemplateResult,
} from "@squillpad/ui";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";

import { CardTemplateFormDialog } from "./CardTemplateFormDialog";
import { CardTemplatesDialog } from "./CardTemplatesDialog";

/**
 * Board services for project card templates and the dialogs they open: the template manager and
 * the form for a new card from a template.
 */
export function useKanbanCardTemplates({
  templates,
  assignees,
  username,
  canManage,
  onSave,
  onDelete,
}: {
  readonly templates: readonly CardTemplate[];
  readonly assignees: readonly string[];
  readonly username?: string | undefined;
  /** Templates can be changed: the viewer is not a read-only client. */
  readonly canManage: boolean;
  readonly onSave: (template: CardTemplate) => void;
  readonly onDelete: (templateId: string) => void;
}): { readonly services: KanbanBoardServices; readonly dialogs: ReactNode } {
  const [managerOpen, setManagerOpen] = useState(false);
  const [request, setRequest] = useState<KanbanCardTemplateRequest>();
  const resolveRef = useRef<((result: KanbanCardTemplateResult | undefined) => void) | undefined>(
    undefined,
  );

  const settle = useCallback((result: KanbanCardTemplateResult | undefined) => {
    const resolve = resolveRef.current;
    resolveRef.current = undefined;
    setRequest(undefined);
    resolve?.(result);
  }, []);
  const cancel = useCallback(() => settle(undefined), [settle]);

  const services = useMemo<KanbanBoardServices>(
    () => ({
      assignees,
      username,
      cardTemplates: templates,
      manageCardTemplates: canManage ? () => setManagerOpen(true) : undefined,
      fillCardTemplate: (next) =>
        new Promise((resolve) => {
          // A newer request replaces one still open.
          resolveRef.current?.(undefined);
          resolveRef.current = resolve;
          setRequest(next);
        }),
    }),
    [assignees, canManage, templates, username],
  );

  const dialogs = (
    <>
      <CardTemplatesDialog
        open={managerOpen && canManage}
        templates={templates}
        onSave={onSave}
        onDelete={onDelete}
        onClose={() => setManagerOpen(false)}
      />
      <CardTemplateFormDialog
        request={request}
        templates={templates}
        assignees={assignees}
        onSubmit={settle}
        onCancel={cancel}
      />
    </>
  );
  return { services, dialogs };
}
