import { useEffect } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useDialogs } from "./useDialogs";

const holder = { api: undefined as unknown as ReturnType<typeof useDialogs> };

function Host() {
  const current = useDialogs();
  useEffect(() => {
    holder.api = current;
  });
  return <>{current.dialog}</>;
}

describe("useDialogs", () => {
  it("resolves a confirm with true on OK and false on Cancel", async () => {
    render(<Host />);
    let answer: Promise<boolean>;
    act(() => {
      answer = holder.api.confirm("Delete it?");
    });
    expect(screen.getByText("Delete it?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await expect(answer!).resolves.toBe(true);

    act(() => {
      answer = holder.api.confirm("Again?");
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await expect(answer!).resolves.toBe(false);
    expect(screen.queryByText("Again?")).not.toBeInTheDocument();
  });

  it("hands back what was typed into a prompt, or null when dismissed", async () => {
    render(<Host />);
    let answer: Promise<string | null>;
    act(() => {
      answer = holder.api.prompt("Rename folder", "Music");
    });
    const input = screen.getByRole("textbox");
    expect(input).toHaveValue("Music");
    fireEvent.change(input, { target: { value: "Podcasts" } });
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await expect(answer!).resolves.toBe("Podcasts");

    act(() => {
      answer = holder.api.prompt("Rename folder", "Music");
    });
    fireEvent.keyDown(window, { key: "Escape" });
    await expect(answer!).resolves.toBeNull();
  });

  it("settles an earlier question when a second one replaces it", async () => {
    render(<Host />);
    let first: Promise<boolean>;
    act(() => {
      first = holder.api.confirm("First?");
      void holder.api.confirm("Second?");
    });
    await expect(first!).resolves.toBe(false);
    expect(screen.getByText("Second?")).toBeInTheDocument();
  });
});
