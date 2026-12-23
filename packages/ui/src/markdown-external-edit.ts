import { Transaction, type EditorState, type TransactionSpec } from "@codemirror/state";
import { minimalTextChange } from "@squillpad/core-model";

/**
 * Brings the editor to a source changed elsewhere. Only the differing text is replaced, so the
 * caret stays in place, and the edit stays out of this editor's undo history.
 */
export function externalSourceEdit(
  state: EditorState,
  source: string,
): TransactionSpec | undefined {
  const change = minimalTextChange(state.doc.toString(), source);
  if (change === undefined) return undefined;
  return {
    changes: change,
    annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
  };
}

export function isExternalEdit(transactions: readonly Transaction[]): boolean {
  return transactions.some((transaction) => transaction.annotation(Transaction.remote) === true);
}
