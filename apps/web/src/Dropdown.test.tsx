import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Dropdown } from "./Dropdown";
import { click, mount, unmountAll } from "./test-support/dom";

afterEach(async () => {
  await unmountAll();
});

const options = [
  { value: "a", label: "Alpha", detail: "+1 −0" },
  { value: "b", label: "Beta", disabled: true },
  { value: "c", label: "Gamma" },
];

const press = async (target: Element | null | undefined, key: string) => {
  await act(async () => {
    target?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
};

describe("Dropdown", () => {
  it("opens a themed listbox and selects an option by click", async () => {
    const onChange = vi.fn();
    const { container } = await mount(
      <Dropdown ariaLabel="Letter" value="a" options={options} onChange={onChange} />,
    );
    const trigger = container.querySelector<HTMLButtonElement>('[role="combobox"]');
    expect(container.querySelector("select")).toBeNull();
    expect(trigger?.textContent).toContain("Alpha");
    expect(trigger?.getAttribute("data-value")).toBe("a");

    await click(trigger);
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    const choices = container.querySelectorAll<HTMLElement>('[role="option"]');
    expect([...choices].map((choice) => choice.getAttribute("aria-selected"))).toEqual([
      "true",
      "false",
      "false",
    ]);

    await click(choices[1]);
    expect(onChange).not.toHaveBeenCalled();
    await click(choices[2]);
    expect(onChange).toHaveBeenCalledWith("c");
    expect(container.querySelector('[role="listbox"]')).toBeNull();
  });

  it("stays closed after a pick inside a wrapping label and shows group headings", async () => {
    const onChange = vi.fn();
    const { container } = await mount(
      <label>
        <span>Field</span>
        <Dropdown
          value=""
          options={[
            { value: "", label: "Any" },
            { value: "t/f/1", label: "One", group: "Template: Size" },
            { value: "t/f/2", label: "Two", group: "Template: Size" },
          ]}
          onChange={onChange}
        />
      </label>,
    );
    await click(container.querySelector<HTMLElement>("label > span"));
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    expect([...container.querySelectorAll(".dropdown__group")].map((g) => g.textContent)).toEqual([
      "Template: Size",
    ]);

    await click(container.querySelectorAll<HTMLElement>('[role="option"]')[2]);
    expect(onChange).toHaveBeenCalledWith("t/f/2");
    expect(container.querySelector('[role="listbox"]')).toBeNull();
  });

  it("supports arrow keys that skip disabled options, Enter, and Escape", async () => {
    const onChange = vi.fn();
    const { container } = await mount(
      <Dropdown ariaLabel="Letter" value="a" options={options} onChange={onChange} />,
    );
    const trigger = container.querySelector<HTMLButtonElement>('[role="combobox"]');

    await press(trigger, "ArrowDown");
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    await press(trigger, "ArrowDown");
    expect(container.querySelector(".dropdown__option.is-active")?.textContent).toContain("Gamma");
    await press(trigger, "Enter");
    expect(onChange).toHaveBeenCalledWith("c");

    await press(trigger, "ArrowDown");
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => {
      trigger?.dispatchEvent(escape);
      await Promise.resolve();
    });
    expect(escape.defaultPrevented).toBe(true);
    expect(container.querySelector('[role="listbox"]')).toBeNull();
  });
});
