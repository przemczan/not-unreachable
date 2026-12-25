import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Logo } from "./Logo.tsx";
import { markCut } from "./mark.ts";
import { nameOutline } from "./name-outline.ts";
import { Wordmark } from "./Wordmark.tsx";

/** The element's first child, which the test expects to be an HTML element. */
function firstChild(parent: Element | null): HTMLElement {
  const child = parent?.firstElementChild;
  if (!(child instanceof HTMLElement)) throw new Error("expected an HTML element");
  return child;
}

/** The paths of the name's two parts, inside the image named NotUnreachable. */
function nameParts(): { not: Element; unreachable: Element } {
  const [not, unreachable] = screen.getByRole("img", { name: "NotUnreachable" }).querySelectorAll("path");
  if (!not || !unreachable) throw new Error("expected the name's two parts");
  return { not, unreachable };
}

describe("Logo", () => {
  it("shows the mark and the name, announced once as NotUnreachable", () => {
    const { container } = render(<Logo />);
    const [mark, name, ...others] = container.querySelectorAll("svg");

    expect(others).toHaveLength(0);
    expect(mark?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getAllByRole("img")).toEqual([name]);
    expect(name?.getAttribute("aria-label")).toBe("NotUnreachable");
    expect(container.textContent).toBe("");
  });

  it("shows only the mark, named NotUnreachable, with variant mark", () => {
    const { container } = render(<Logo variant="mark" />);

    expect(screen.getByRole("img", { name: "NotUnreachable" })).toBeDefined();
    expect(container.querySelectorAll("svg")).toHaveLength(1);
  });

  it.each(["horizontal", "mark"] as const)("%s: draws mark.ts in currentColor, with no raw colour or <style>", (variant) => {
    const { container } = render(<Logo variant={variant} />);
    const route = container.querySelector("path");
    const node = container.querySelector("circle");

    expect(route?.getAttribute("d")).toBe(markCut.route);
    expect(route?.getAttribute("stroke")).toBe("currentColor");
    expect(node?.getAttribute("fill")).toBe("currentColor");
    expect(container.querySelector("style")).toBeNull();
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i);
  });

  it("draws the mark in the accent colour on a sunken square, sized by the size prop", () => {
    const { container } = render(<Logo size={32} />);
    const root = firstChild(container);
    const square = firstChild(root);

    expect(square.className).toContain("text-accent");
    expect(square.className).toContain("bg-surface-sunken");
    expect(square.className).toContain("rounded-control");
    expect(root.style.getPropertyValue("--nu-logo-size")).toBe("32px");
    expect(Number.parseFloat(root.style.getPropertyValue("--nu-logo-gap"))).toBeCloseTo(11.77);
    expect(screen.getByRole("img").style.getPropertyValue("--nu-wordmark-size")).toBe("32px");
  });

  it.each([
    ["auto", null, ["bg-surface-sunken", "text-accent"], "text-accent", "text-fg-1"],
    ["light", "light", ["bg-surface-sunken", "text-accent"], "text-accent", "text-fg-1"],
    ["dark", "dark", ["bg-surface-sunken", "text-accent"], "text-accent", "text-fg-1"],
    ["mono-ink", "light", ["bg-transparent", "text-fg-1"], "text-fg-1", "text-fg-1"],
    ["mono-white", "light", ["bg-transparent", "text-fg-inverse"], "text-fg-inverse", "text-fg-inverse"],
  ] as const)("tone %s reads its colours from the %s theme", (tone, theme, markClasses, notClass, textClass) => {
    const { container } = render(<Logo tone={tone} />);
    const square = firstChild(firstChild(container));

    expect(firstChild(container).getAttribute("data-theme")).toBe(theme);
    for (const markClass of markClasses) expect(square.className).toContain(markClass);
    expect(nameParts().not.getAttribute("class")).toBe(notClass);
    expect(nameParts().unreachable.getAttribute("class")).toBe(textClass);
  });
});

describe("Wordmark", () => {
  it("draws name-outline.ts in two tones, in currentColor", () => {
    render(<Wordmark />);
    const { not, unreachable } = nameParts();

    expect(not.getAttribute("d")).toBe(nameOutline.not);
    expect(not.getAttribute("class")).toBe("text-accent");
    expect(unreachable.getAttribute("d")).toBe(nameOutline.unreachable);
    expect(unreachable.getAttribute("class")).toBe("text-fg-1");
    for (const part of [not, unreachable]) expect(part.getAttribute("fill")).toBe("currentColor");
  });
});
