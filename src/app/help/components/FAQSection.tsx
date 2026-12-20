import { FAQItem, type FAQItemProps } from "./FAQItem";
import styles from "./FAQSection.module.css";

export interface FAQSectionProps {
  id: string;
  title: string;
  description?: string;
  items: Omit<FAQItemProps, "className">[];
  className?: string;
  highlight?: string;
}

export function FAQSection({
  id,
  title,
  description,
  items,
  className,
  highlight,
}: FAQSectionProps) {
  if (items.length === 0) {
    return null;
  }

  return (
    <section className={`${styles.section} ${className || ""}`} id={id}>
      <header className={styles.header}>
        <h2 className={styles.title}>{title}</h2>
        {description && <p className={styles.description}>{description}</p>}
      </header>

      <div className={styles.items}>
        {items.map((item) => (
          <FAQItem key={item.id} {...item} highlight={highlight} className={styles.item} />
        ))}
      </div>
    </section>
  );
}