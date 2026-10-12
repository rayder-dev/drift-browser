import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useDialogs } from "./useDialogs";

let api: ReturnType<typeof useDialogs>;

function Host() {
  api = useDialogs();
  return <>{api.dialog}</>;
}

describe("useDialogs", () => {
  it("resolves a confirm with true on OK and false on Cancel", async () => {
    render(<Host />);
    let answer: Promise<boolean>;
    act(() => {
      answer = api.confirm("Delete it?");
    });
    expect(screen.getByText("Delete it?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await expect(answer!).resolves.toBe(true);

    act(() => {
      answer = api.confirm("Again?");
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await expect(answer!).resolves.toBe(false);
    expect(screen.queryByText("Again?")).not.toBeInTheDocument();
  });

  it("hands back what was typed into a prompt, or null when dismissed", async () => {
    render(<Host />);
    let answer: Promise<string | null>;
    act(() => {
      answer = api.prompt("Rename folder", "Music");
    });
    const input = screen.getByRole("textbox");
    expect(input).toHaveValue("Music");
    fireEvent.change(input, { target: { value: "Podcasts" } });
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await expect(answer!).resolves.toBe("Podcasts");

    act(() => {
      answer = api.prompt("Rename folder", "Music");
    });
    fireEvent.keyDown(window, { key: "Escape" });
    await expect(answer!).resolves.toBeNull();
  });

  it("settles an earlier question when a second one replaces it", async () => {
    render(<Host />);
    let first: Promise<boolean>;
    act(() => {
      first = api.confirm("First?");
      void api.confirm("Second?");
    });
    await expect(first!).resolves.toBe(false);
    expect(screen.getByText("Second?")).toBeInTheDocument();
  });
});
