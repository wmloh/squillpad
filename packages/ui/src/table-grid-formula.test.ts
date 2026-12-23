import { describe, expect, it } from "vitest";

import { fillShift, fillValues } from "./table-grid-fill";
import {
  adjustFormulaForStructure,
  displayValue,
  evaluateGrid,
  shiftFormula,
} from "./table-grid-formula";

const shown = (inputs: string[][]) => evaluateGrid(inputs).map((row) => row.map(displayValue));

describe("formulas", () => {
  it("evaluates arithmetic, references, ranges and functions", () => {
    expect(
      shown([
        ["Item", "Qty", "Price", "Total"],
        ["Pen", "2", "1.5", "=B2*C2"],
        ["Ink", "3", "0.1", "=B3*C3"],
        ["", "=SUM(B2:B3)", "=AVERAGE(C2:C3)", "=ROUND(SUM(D2:D3), 1)"],
        ["", "=MAX(B2:B3)-MIN(B2:B3)", "=COUNT(A1:C3)", '=IF(D4>3,"big","small")'],
        ["", "=-2^2", "=(1+2)*3%", '="x"&B2'],
      ]),
    ).toEqual([
      ["Item", "Qty", "Price", "Total"],
      ["Pen", "2", "1.5", "3"],
      ["Ink", "3", "0.1", "0.3"],
      ["", "5", "0.8", "3.3"],
      ["", "1", "4", "big"],
      ["", "4", "0.09", "x2"],
    ]);
  });

  it("reports errors instead of throwing", () => {
    expect(
      shown([
        ["=1/0", "=B2+1", "=NOPE(1)", "=Z9", '="a"*2', "=(1"],
        ["=B2", "=A2", "", "", "", ""],
      ]),
    ).toEqual([
      ["#DIV/0!", "#CIRC!", "#NAME?", "#REF!", "#VALUE!", "#ERROR!"],
      ["#CIRC!", "#CIRC!", "", "", "", ""],
    ]);
  });

  it("keeps lost references readable and still moves the others", () => {
    expect(shown([["1", "=A1+#REF!", "=SUM(#REF!)", "=#NOPE"]])).toEqual([
      ["1", "#REF!", "#REF!", "#ERROR!"],
    ]);
    expect(shiftFormula("=A1+#REF!", 1, 0)).toBe("=A2+#REF!");
  });

  it("moves relative references and keeps absolute ones", () => {
    expect(shiftFormula("=A1+$B$1+B$2+$C3", 2, 1)).toBe("=B3+$B$1+C$2+$C5");
    expect(shiftFormula("=A1", -1, 0)).toBe("=#REF!");
  });

  it("follows inserted and deleted rows", () => {
    expect(adjustFormulaForStructure("=SUM(A2:A4)+A5", "row", 2, 1)).toBe("=SUM(A2:A5)+A6");
    expect(adjustFormulaForStructure("=SUM(A2:A4)+A3", "row", 2, -1)).toBe("=SUM(A2:A3)+#REF!");
    expect(adjustFormulaForStructure("=SUM(B1:B2)", "column", 1, -1)).toBe("=SUM(#REF!)");
  });
});

describe("fill handle", () => {
  const down = (source: string[], count: number, alternate = false) =>
    fillValues(source, count, { direction: 1, alternate, shift: fillShift("row") });

  it("continues numbers, dates, counted text and names", () => {
    expect(down(["0", "1"], 3)).toEqual(["2", "3", "4"]);
    expect(down(["1.5", "2"], 2)).toEqual(["2.5", "3"]);
    expect(down(["7"], 2)).toEqual(["7", "7"]);
    expect(down(["7"], 2, true)).toEqual(["8", "9"]);
    expect(down(["0", "1"], 2, true)).toEqual(["0", "1"]);
    expect(down(["2026-12-30"], 3)).toEqual(["2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(down(["2026-01-31", "2026-02-28"], 1)).toEqual(["2026-03-28"]);
    expect(down(["2026-01-15", "2026-02-15"], 2)).toEqual(["2026-03-15", "2026-04-15"]);
    expect(down(["2026-01-01", "2026-01-08"], 1)).toEqual(["2026-01-15"]);
    expect(down(["Item 09"], 2)).toEqual(["Item 10", "Item 11"]);
    expect(down(["Fri"], 3)).toEqual(["Sat", "Sun", "Mon"]);
    expect(down(["a", "b"], 3)).toEqual(["a", "b", "a"]);
  });

  it("fills backwards and shifts formulas", () => {
    expect(fillValues(["3", "4"], 2, { direction: -1, shift: fillShift("row") })).toEqual([
      "2",
      "1",
    ]);
    expect(down(["=A1*2"], 2)).toEqual(["=A2*2", "=A3*2"]);
    expect(fillValues(["=A2"], 1, { direction: -1, shift: fillShift("column") })).toEqual([
      "=#REF!",
    ]);
  });
});
