import type { ReactNode } from "react";

interface GiftMessageTextProps {
  message: string;
}

export function GiftMessageText({ message }: GiftMessageTextProps) {
  const parts = message.split(/(\*\*[^*\n]+\*\*|\*[^*\n]+\*|\n)/g);

  return (
    <>
      {parts.map((part, index): ReactNode => {
        if (part === "\n") return <br key={index} />;
        if (part.startsWith("**") && part.endsWith("**")) {
          return <strong key={index}>{part.slice(2, -2)}</strong>;
        }
        if (part.startsWith("*") && part.endsWith("*")) {
          return <em key={index}>{part.slice(1, -1)}</em>;
        }
        return part;
      })}
    </>
  );
}
