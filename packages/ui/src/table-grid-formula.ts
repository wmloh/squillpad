/**
 * Spreadsheet formulas for the table editor: arithmetic, comparisons, `&` joins, A1 and A1:B3
 * references and a few core functions. Formulas live only in the editor; the table written to
 * Markdown holds their results.
 */

export type FormulaError = "#REF!" | "#DIV/0!" | "#NAME?" | "#VALUE!" | "#CIRC!" | "#ERROR!";

export type CellValue =
  | { readonly kind: "empty" }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "error"; readonly value: FormulaError };

export interface FormulaFunction {
  readonly name: string;
  readonly signature: string;
  readonly description: string;
}

/** Every function formulas can call, for suggestions and help. */
export const FORMULA_FUNCTIONS: readonly FormulaFunction[] = [
  { name: "ABS", signature: "ABS(value)", description: "Absolute value" },
  {
    name: "AVERAGE",
    signature: "AVERAGE(value1, [value2, …])",
    description: "Mean of the numbers",
  },
  { name: "AVG", signature: "AVG(value1, [value2, …])", description: "Same as AVERAGE" },
  { name: "COUNT", signature: "COUNT(value1, [value2, …])", description: "How many are numbers" },
  {
    name: "IF",
    signature: "IF(condition, if_true, [if_false])",
    description: "Chooses a value by a condition",
  },
  { name: "MAX", signature: "MAX(value1, [value2, …])", description: "Largest number" },
  { name: "MIN", signature: "MIN(value1, [value2, …])", description: "Smallest number" },
  {
    name: "ROUND",
    signature: "ROUND(value, [digits])",
    description: "Rounds halves away from zero",
  },
  { name: "SUM", signature: "SUM(value1, [value2, …])", description: "Total of the numbers" },
];

const EMPTY: CellValue = { kind: "empty" };
const error = (value: FormulaError): CellValue => ({ kind: "error", value });
const number = (value: number): CellValue =>
  Number.isFinite(value) ? { kind: "number", value } : error("#DIV/0!");

export function isFormula(input: string): boolean {
  return input.startsWith("=") && input.length > 1;
}

/** Column letters for a 0-based index: 0 → A, 26 → AA. */
export function columnLabel(index: number): string {
  let label = "";
  let rest = index + 1;
  while (rest > 0) {
    const digit = (rest - 1) % 26;
    label = String.fromCharCode(65 + digit) + label;
    rest = Math.floor((rest - 1) / 26);
  }
  return label;
}

export function cellLabel(row: number, column: number): string {
  return `${columnLabel(column)}${row + 1}`;
}

function columnIndex(letters: string): number {
  let index = 0;
  for (const letter of letters.toUpperCase()) index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

const NUMERIC = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;

/** The value of a plain (non-formula) cell input. */
export function literalValue(input: string): CellValue {
  const text = input.trim();
  if (text.length === 0) return EMPTY;
  if (NUMERIC.test(text)) return number(Number(text));
  if (/^(true|false)$/iu.test(text)) return { kind: "boolean", value: /^true$/iu.test(text) };
  return { kind: "text", value: input };
}

/** Text shown in the grid and written to Markdown for a value. */
export function displayValue(value: CellValue): string {
  switch (value.kind) {
    case "empty":
      return "";
    case "number":
      return formatNumber(value.value);
    case "boolean":
      return value.value ? "TRUE" : "FALSE";
    default:
      return value.value;
  }
}

function formatNumber(value: number): string {
  if (Object.is(value, -0)) return "0";
  // Trims binary float noise such as 0.1 + 0.2 = 0.30000000000000004.
  return String(Number(value.toPrecision(12)));
}

// ---------------------------------------------------------------------------------------------
// Tokens

type Token =
  | {
      readonly type: "number";
      readonly value: number;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "string";
      readonly value: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "ref";
      readonly row: number;
      readonly column: number;
      readonly absoluteRow: boolean;
      readonly absoluteColumn: boolean;
      readonly start: number;
      readonly end: number;
    }
  | { readonly type: "name"; readonly value: string; readonly start: number; readonly end: number }
  | { readonly type: "op"; readonly value: string; readonly start: number; readonly end: number };

const REF = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,5})(?![A-Za-z0-9_(])/u;

function tokenize(source: string): Token[] | undefined {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const rest = source.slice(index);
    const space = /^\s+/u.exec(rest);
    if (space !== null) {
      index += space[0].length;
      continue;
    }
    const numeric = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/u.exec(rest);
    if (numeric !== null) {
      tokens.push({
        type: "number",
        value: Number(numeric[0]),
        start: index,
        end: index + numeric[0].length,
      });
      index += numeric[0].length;
      continue;
    }
    if (rest.startsWith('"')) {
      let value = "";
      let end = index + 1;
      for (;;) {
        if (end >= source.length) return undefined;
        if (source[end] === '"') {
          if (source[end + 1] === '"') {
            value += '"';
            end += 2;
            continue;
          }
          break;
        }
        value += source[end];
        end += 1;
      }
      tokens.push({ type: "string", value, start: index, end: end + 1 });
      index = end + 1;
      continue;
    }
    const ref = REF.exec(rest);
    if (ref !== null) {
      tokens.push({
        type: "ref",
        absoluteColumn: ref[1] === "$",
        column: columnIndex(ref[2]!),
        absoluteRow: ref[3] === "$",
        row: Number(ref[4]) - 1,
        start: index,
        end: index + ref[0].length,
      });
      index += ref[0].length;
      continue;
    }
    // References lost to a deletion or fill stay readable, so the rest of the formula still works.
    const name = /^(?:#REF!|[A-Za-z_][A-Za-z0-9_.]*)/u.exec(rest);
    if (name !== null) {
      tokens.push({
        type: "name",
        value: name[0].toUpperCase(),
        start: index,
        end: index + name[0].length,
      });
      index += name[0].length;
      continue;
    }
    const op = /^(?:<=|>=|<>|[-+*/^&%=<>(),:;])/u.exec(rest);
    if (op === null) return undefined;
    tokens.push({
      type: "op",
      value: op[0] === ";" ? "," : op[0],
      start: index,
      end: index + op[0].length,
    });
    index += op[0].length;
  }
  return tokens;
}

// ---------------------------------------------------------------------------------------------
// Syntax tree

type Node =
  | { readonly type: "value"; readonly value: CellValue }
  | { readonly type: "ref"; readonly row: number; readonly column: number }
  | {
      readonly type: "range";
      readonly top: number;
      readonly left: number;
      readonly bottom: number;
      readonly right: number;
    }
  | { readonly type: "unary"; readonly op: string; readonly operand: Node }
  | { readonly type: "percent"; readonly operand: Node }
  | { readonly type: "binary"; readonly op: string; readonly left: Node; readonly right: Node }
  | { readonly type: "call"; readonly name: string; readonly args: readonly Node[] };

class FormulaSyntaxError extends Error {}

function parse(tokens: readonly Token[]): Node {
  let position = 0;
  const peek = () => tokens[position];
  const isOp = (value: string) => {
    const token = peek();
    return token?.type === "op" && token.value === value;
  };
  const expect = (value: string) => {
    if (!isOp(value)) throw new FormulaSyntaxError(value);
    position += 1;
  };

  const comparison = (): Node => {
    let left = concatenation();
    for (;;) {
      const token = peek();
      if (token?.type !== "op" || !["=", "<>", "<", ">", "<=", ">="].includes(token.value)) {
        return left;
      }
      position += 1;
      left = { type: "binary", op: token.value, left, right: concatenation() };
    }
  };
  const concatenation = (): Node => {
    let left = additive();
    while (isOp("&")) {
      position += 1;
      left = { type: "binary", op: "&", left, right: additive() };
    }
    return left;
  };
  const additive = (): Node => {
    let left = term();
    while (isOp("+") || isOp("-")) {
      const op = (peek() as { value: string }).value;
      position += 1;
      left = { type: "binary", op, left, right: term() };
    }
    return left;
  };
  const term = (): Node => {
    let left = power();
    while (isOp("*") || isOp("/")) {
      const op = (peek() as { value: string }).value;
      position += 1;
      left = { type: "binary", op, left, right: power() };
    }
    return left;
  };
  const power = (): Node => {
    let left = unary();
    while (isOp("^")) {
      position += 1;
      left = { type: "binary", op: "^", left, right: unary() };
    }
    return left;
  };
  const unary = (): Node => {
    if (isOp("-") || isOp("+")) {
      const op = (peek() as { value: string }).value;
      position += 1;
      return { type: "unary", op, operand: unary() };
    }
    let node = primary();
    while (isOp("%")) {
      position += 1;
      node = { type: "percent", operand: node };
    }
    return node;
  };
  const primary = (): Node => {
    const token = peek();
    if (token === undefined) throw new FormulaSyntaxError("end");
    position += 1;
    switch (token.type) {
      case "number":
        return { type: "value", value: number(token.value) };
      case "string":
        return { type: "value", value: { kind: "text", value: token.value } };
      case "ref": {
        if (isOp(":")) {
          position += 1;
          const end = peek();
          if (end?.type !== "ref") throw new FormulaSyntaxError("range");
          position += 1;
          return {
            type: "range",
            top: Math.min(token.row, end.row),
            bottom: Math.max(token.row, end.row),
            left: Math.min(token.column, end.column),
            right: Math.max(token.column, end.column),
          };
        }
        return { type: "ref", row: token.row, column: token.column };
      }
      case "name": {
        if (isOp("(")) {
          position += 1;
          const args: Node[] = [];
          if (!isOp(")")) {
            for (;;) {
              args.push(comparison());
              if (!isOp(",")) break;
              position += 1;
            }
          }
          expect(")");
          return { type: "call", name: token.value, args };
        }
        if (token.value === "TRUE" || token.value === "FALSE") {
          return { type: "value", value: { kind: "boolean", value: token.value === "TRUE" } };
        }
        if (token.value === "#REF!") return { type: "value", value: error("#REF!") };
        return { type: "value", value: error("#NAME?") };
      }
      case "op":
        if (token.value === "(") {
          const inner = comparison();
          expect(")");
          return inner;
        }
        throw new FormulaSyntaxError(token.value);
    }
  };

  const node = comparison();
  if (position !== tokens.length) throw new FormulaSyntaxError("trailing");
  return node;
}

// ---------------------------------------------------------------------------------------------
// Evaluation

/** Evaluates every cell of a grid of inputs, resolving references between them. */
export function evaluateGrid(inputs: readonly (readonly string[])[]): CellValue[][] {
  const rows = inputs.length;
  const columns = inputs[0]?.length ?? 0;
  const results: (CellValue | undefined)[][] = inputs.map((row) => row.map(() => undefined));
  const visiting = new Set<number>();
  const parsed = new Map<number, Node | FormulaError>();

  const cell = (row: number, column: number): CellValue => {
    if (row < 0 || column < 0 || row >= rows || column >= columns) return error("#REF!");
    const cached = results[row]![column];
    if (cached !== undefined) return cached;
    const key = row * columns + column;
    if (visiting.has(key)) return error("#CIRC!");
    const input = inputs[row]![column]!;
    if (!isFormula(input)) {
      const value = literalValue(input);
      results[row]![column] = value;
      return value;
    }
    visiting.add(key);
    let tree = parsed.get(key);
    if (tree === undefined) {
      tree = parseFormula(input);
      parsed.set(key, tree);
    }
    const value = typeof tree === "string" ? error(tree) : evaluate(tree);
    visiting.delete(key);
    // A cell inside a cycle reports the cycle rather than a stale partial value.
    results[row]![column] = value;
    return value;
  };

  const rangeValues = (node: Extract<Node, { type: "range" }>): CellValue[] | FormulaError => {
    if (node.bottom >= rows || node.right >= columns) return "#REF!";
    const values: CellValue[] = [];
    for (let row = node.top; row <= node.bottom; row += 1) {
      for (let column = node.left; column <= node.right; column += 1) {
        values.push(cell(row, column));
      }
    }
    return values;
  };

  const toNumber = (value: CellValue): number | FormulaError => {
    switch (value.kind) {
      case "empty":
        return 0;
      case "number":
        return value.value;
      case "boolean":
        return value.value ? 1 : 0;
      case "error":
        return value.value;
      case "text": {
        const text = value.value.trim();
        return NUMERIC.test(text) ? Number(text) : "#VALUE!";
      }
    }
  };

  const toText = (value: CellValue): string => displayValue(value);

  const evaluate = (node: Node): CellValue => {
    switch (node.type) {
      case "value":
        return node.value;
      case "ref":
        return cell(node.row, node.column);
      case "range":
        // A bare range outside a function reads its single cell, otherwise it is an error.
        return node.top === node.bottom && node.left === node.right
          ? cell(node.top, node.left)
          : error("#VALUE!");
      case "unary": {
        const operand = toNumber(evaluate(node.operand));
        if (typeof operand === "string") return error(operand);
        return number(node.op === "-" ? -operand : operand);
      }
      case "percent": {
        const operand = toNumber(evaluate(node.operand));
        return typeof operand === "string" ? error(operand) : number(operand / 100);
      }
      case "binary":
        return binary(node.op, evaluate(node.left), evaluate(node.right));
      case "call":
        return call(node.name, node.args);
    }
  };

  const binary = (op: string, left: CellValue, right: CellValue): CellValue => {
    if (left.kind === "error") return left;
    if (right.kind === "error") return right;
    if (op === "&") return { kind: "text", value: toText(left) + toText(right) };
    if (["=", "<>", "<", ">", "<=", ">="].includes(op)) {
      const order = compare(left, right);
      const result =
        op === "="
          ? order === 0
          : op === "<>"
            ? order !== 0
            : op === "<"
              ? order < 0
              : op === ">"
                ? order > 0
                : op === "<="
                  ? order <= 0
                  : order >= 0;
      return { kind: "boolean", value: result };
    }
    const a = toNumber(left);
    const b = toNumber(right);
    if (typeof a === "string") return error(a);
    if (typeof b === "string") return error(b);
    switch (op) {
      case "+":
        return number(a + b);
      case "-":
        return number(a - b);
      case "*":
        return number(a * b);
      case "/":
        return b === 0 ? error("#DIV/0!") : number(a / b);
      case "^":
        return Number.isNaN(a ** b) ? error("#VALUE!") : number(a ** b);
      default:
        return error("#ERROR!");
    }
  };

  /** Numbers from arguments: ranges skip text and blanks, direct arguments must convert. */
  const numericArguments = (args: readonly Node[]): number[] | FormulaError => {
    const values: number[] = [];
    for (const arg of args) {
      if (arg.type === "range") {
        const cells = rangeValues(arg);
        if (typeof cells === "string") return cells;
        for (const value of cells) {
          if (value.kind === "error") return value.value;
          if (value.kind === "number") values.push(value.value);
        }
        continue;
      }
      const value = evaluate(arg);
      if (arg.type === "ref") {
        if (value.kind === "error") return value.value;
        if (value.kind === "number") values.push(value.value);
        continue;
      }
      const converted = toNumber(value);
      if (typeof converted === "string") return converted;
      values.push(converted);
    }
    return values;
  };

  const call = (name: string, args: readonly Node[]): CellValue => {
    switch (name) {
      case "SUM":
      case "AVERAGE":
      case "AVG":
      case "MIN":
      case "MAX": {
        const values = numericArguments(args);
        if (typeof values === "string") return error(values);
        if (name === "SUM") return number(values.reduce((sum, value) => sum + value, 0));
        if (name === "MIN") return number(values.length === 0 ? 0 : Math.min(...values));
        if (name === "MAX") return number(values.length === 0 ? 0 : Math.max(...values));
        return values.length === 0
          ? error("#DIV/0!")
          : number(values.reduce((sum, value) => sum + value, 0) / values.length);
      }
      case "COUNT": {
        let count = 0;
        for (const arg of args) {
          const values = arg.type === "range" ? rangeValues(arg) : [evaluate(arg)];
          if (typeof values === "string") return error(values);
          count += values.filter((value) => value.kind === "number").length;
        }
        return number(count);
      }
      case "ROUND": {
        if (args.length < 1 || args.length > 2) return error("#VALUE!");
        const value = toNumber(evaluate(args[0]!));
        const digits = args[1] === undefined ? 0 : toNumber(evaluate(args[1]));
        if (typeof value === "string") return error(value);
        if (typeof digits === "string") return error(digits);
        const factor = 10 ** Math.trunc(digits);
        // Rounds halves away from zero, as spreadsheets do.
        return number((Math.sign(value) * Math.round(Math.abs(value) * factor + 1e-9)) / factor);
      }
      case "ABS": {
        if (args.length !== 1) return error("#VALUE!");
        const value = toNumber(evaluate(args[0]!));
        return typeof value === "string" ? error(value) : number(Math.abs(value));
      }
      case "IF": {
        if (args.length < 2 || args.length > 3) return error("#VALUE!");
        const condition = evaluate(args[0]!);
        if (condition.kind === "error") return condition;
        let truth: boolean;
        if (condition.kind === "text") {
          if (!/^(true|false)$/iu.test(condition.value.trim())) return error("#VALUE!");
          truth = /^true$/iu.test(condition.value.trim());
        } else {
          const numeric = toNumber(condition);
          if (typeof numeric === "string") return error(numeric);
          truth = numeric !== 0;
        }
        if (truth) return evaluate(args[1]!);
        return args[2] === undefined ? { kind: "boolean", value: false } : evaluate(args[2]);
      }
      default:
        return error("#NAME?");
    }
  };

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) cell(row, column);
  }
  return results as CellValue[][];
}

function compare(left: CellValue, right: CellValue): number {
  const rank = (value: CellValue) => (value.kind === "text" ? 1 : value.kind === "boolean" ? 2 : 0);
  const leftValue = left.kind === "empty" ? (right.kind === "text" ? "" : 0) : left.value;
  const rightValue = right.kind === "empty" ? (left.kind === "text" ? "" : 0) : right.value;
  const leftRank = left.kind === "empty" ? rank(right) : rank(left);
  const rightRank = right.kind === "empty" ? rank(left) : rank(right);
  if (leftRank !== rightRank) return leftRank - rightRank;
  if (typeof leftValue === "string" && typeof rightValue === "string") {
    return leftValue.localeCompare(rightValue, undefined, { sensitivity: "accent" });
  }
  return Number(leftValue) - Number(rightValue);
}

function parseFormula(input: string): Node | FormulaError {
  const tokens = tokenize(input.slice(1));
  if (tokens === undefined || tokens.length === 0) return "#ERROR!";
  try {
    return parse(tokens);
  } catch (caught) {
    if (caught instanceof FormulaSyntaxError) return "#ERROR!";
    throw caught;
  }
}

// ---------------------------------------------------------------------------------------------
// Reference rewriting for fills, pastes and row or column changes

/** Which end of a range a reference is, so deletions can shrink ranges instead of breaking. */
export type ReferenceRole = "single" | "start" | "end";

export type ReferenceMapper = (
  reference: {
    readonly row: number;
    readonly column: number;
    readonly absoluteRow: boolean;
    readonly absoluteColumn: boolean;
  },
  role: ReferenceRole,
) => { readonly row: number; readonly column: number } | undefined;

/** Rewrites every reference in a formula; a reference mapped to nothing becomes `#REF!`. */
export function mapFormulaReferences(input: string, mapper: ReferenceMapper): string {
  if (!isFormula(input)) return input;
  const body = input.slice(1);
  const tokens = tokenize(body);
  if (tokens === undefined) return input;
  let output = "";
  let cursor = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.type !== "ref") continue;
    const colon = tokens[index + 1];
    const end = tokens[index + 2];
    const isRange = colon?.type === "op" && colon.value === ":" && end?.type === "ref";
    const write = (ref: Extract<Token, { type: "ref" }>, mapped: { row: number; column: number }) =>
      `${ref.absoluteColumn ? "$" : ""}${columnLabel(mapped.column)}${ref.absoluteRow ? "$" : ""}${mapped.row + 1}`;
    if (isRange) {
      const endRef = end;
      const start = mapper(token, "start");
      const finish = mapper(endRef, "end");
      output += body.slice(cursor, token.start);
      output +=
        start === undefined ||
        finish === undefined ||
        start.row < 0 ||
        start.column < 0 ||
        finish.row < 0 ||
        finish.column < 0 ||
        // A range written in order whose ends crossed was deleted entirely.
        (token.row <= endRef.row && start.row > finish.row) ||
        (token.column <= endRef.column && start.column > finish.column)
          ? "#REF!"
          : `${write(token, start)}:${write(endRef, finish)}`;
      cursor = endRef.end;
      index += 2;
      continue;
    }
    const mapped = mapper(token, "single");
    output += body.slice(cursor, token.start);
    output +=
      mapped === undefined || mapped.row < 0 || mapped.column < 0 ? "#REF!" : write(token, mapped);
    cursor = token.end;
  }
  return `=${output}${body.slice(cursor)}`;
}

/** Moves relative references by an offset, as copying or filling a formula does. */
export function shiftFormula(input: string, rows: number, columns: number): string {
  if (rows === 0 && columns === 0) return input;
  return mapFormulaReferences(input, (reference) => ({
    row: reference.absoluteRow ? reference.row : reference.row + rows,
    column: reference.absoluteColumn ? reference.column : reference.column + columns,
  }));
}

/** Updates references after inserting (`count` > 0) or deleting rows or columns at `index`. */
export function adjustFormulaForStructure(
  input: string,
  axis: "row" | "column",
  index: number,
  count: number,
): string {
  return mapFormulaReferences(input, (reference, role) => {
    const position = axis === "row" ? reference.row : reference.column;
    let next = position;
    if (count > 0) {
      if (position >= index) next = position + count;
    } else {
      const removed = -count;
      if (position >= index + removed) next = position - removed;
      else if (position >= index) {
        if (role === "single") return undefined;
        // A range end inside the deleted span shrinks to the nearest kept row or column.
        next = role === "start" ? index : index - 1;
      }
    }
    return axis === "row"
      ? { row: next, column: reference.column }
      : { row: reference.row, column: next };
  });
}
