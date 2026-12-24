import { render, screen } from "@testing-library/react";
import { GiftMessageText } from "../GiftMessageText";

describe("GiftMessageText", () => {
  it("renders Markdown emphasis and line breaks without interpreting HTML", () => {
    const { container } = render(
      <p>
        <GiftMessageText message={"**Hello** *there*\n<script>alert(1)</script>"} />
      </p>
    );

    expect(screen.getByText("Hello").tagName).toBe("STRONG");
    expect(screen.getByText("there").tagName).toBe("EM");
    expect(container.querySelector("br")).toBeInTheDocument();
    expect(container.querySelector("script")).not.toBeInTheDocument();
    expect(container.textContent).toContain("<script>alert(1)</script>");
  });
});
