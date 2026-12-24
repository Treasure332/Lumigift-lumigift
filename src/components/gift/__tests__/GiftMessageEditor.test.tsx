import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { GiftMessageEditor } from "../GiftMessageEditor";

describe("GiftMessageEditor", () => {
  it("wraps selected text in Markdown bold and italic markers", () => {
    const onChange = jest.fn();
    render(<GiftMessageEditor id="message" value="hello" onChange={onChange} />);
    const textarea = screen.getByRole("textbox", { name: "Personal Message (optional)" });

    textarea.setSelectionRange(0, 5);
    fireEvent.select(textarea);
    fireEvent.click(screen.getByRole("button", { name: "Bold" }));
    expect(onChange).toHaveBeenLastCalledWith("**hello**");

    textarea.setSelectionRange(0, 5);
    fireEvent.select(textarea);
    fireEvent.click(screen.getByRole("button", { name: "Italic" }));
    expect(onChange).toHaveBeenLastCalledWith("*hello*");
  });

  it("inserts a chosen emoji and displays the live character count", () => {
    function ControlledEditor() {
      const [value, setValue] = useState("Hi");
      return <GiftMessageEditor id="message" value={value} onChange={setValue} />;
    }

    render(<ControlledEditor />);
    const textarea = screen.getByRole("textbox", { name: "Personal Message (optional)" });

    textarea.setSelectionRange(2, 2);
    fireEvent.select(textarea);
    fireEvent.click(screen.getByRole("button", { name: "Choose emoji" }));
    fireEvent.click(screen.getByRole("button", { name: "Insert 🎁" }));

    expect(textarea).toHaveValue("Hi🎁");
    expect(screen.getByText("4/500")).toBeInTheDocument();
  });

  it("does not allow formatting to push the message over 500 characters", () => {
    const onChange = jest.fn();
    const value = "a".repeat(500);
    render(<GiftMessageEditor id="message" value={value} onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: "Bold" }));

    expect(screen.getByText("500/500")).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });
});
