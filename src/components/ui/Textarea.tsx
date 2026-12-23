import { clsx } from "clsx";
import { forwardRef } from "react";

interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ label, error, hint, id, className, ...props }, ref) => {
    const textareaId = id ?? label?.toLowerCase().replace(/\s+/g, "-");
    return (
      <div className="input-group">
        {label && (
          <label className="input-label" htmlFor={textareaId}>
            {label}
          </label>
        )}
        <textarea
          ref={ref}
          id={textareaId}
          className={clsx("input", error && "input--error", className)}
          aria-invalid={!!error}
          aria-describedby={error ? `${textareaId}-error` : hint ? `${textareaId}-hint` : undefined}
          {...props}
        />
        {hint && !error && (
          <span id={`${textareaId}-hint`} className="input-error-msg input-hint">
            {hint}
          </span>
        )}
        {error && (
          <span id={`${textareaId}-error`} className="input-error-msg" role="alert">
            {error}
          </span>
        )}
      </div>
    );
  }
);

Textarea.displayName = "Textarea";
```

File: src/components/ui/Textarea.stories.tsx
```tsx
import type { Meta, StoryObj } from "@storybook/react";
import { Textarea } from "./Textarea";

const meta: Meta<typeof Textarea> = {
  title: "UI/Textarea",
  component: Textarea,
  tags: ["autodocs"],
  argTypes: {
    disabled: { control: "boolean" },
    readOnly: { control: "boolean" },
    placeholder: { control: "text" },
    rows: { control: "number" },
  },
  args: {
    label: "Description",
    placeholder: "Enter a description...",
    rows: 4,
  },
};

export default meta;
type Story = StoryObj<typeof Textarea>;

export const Default: Story = {};

export const WithHint: Story = {
  args: {
    hint: "Maximum 500 characters.",
  },
};

export const WithValue: Story = {
  args: {
    defaultValue: "This is a pre-filled description.",
  },
};

export const Disabled: Story = {
  args: {
    disabled: true,
    defaultValue: "This field is disabled.",
  },
};

export const Loading: Story = {
  args: {
    disabled: true,
    readOnly: true,
    "aria-busy": true,
    placeholder: "Loading...",
  },
};

export const Error: Story = {
  args: {
    error: "Description is required.",
    defaultValue: "",
  },
};

export const ErrorWithHint: Story = {
  args: {
    hint: "Maximum 500 characters.",
    error: "Description is too long.",
    defaultValue: "A very long description that exceeds the limit.",
  },
};