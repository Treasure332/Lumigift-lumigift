import { clsx } from "clsx";
import type { CSSProperties } from "react";
import styles from "./Skeleton.module.css";

interface SkeletonProps {
  /** CSS width (number = px). Defaults to 100%. */
  width?: number | string;
  /** CSS height (number = px). Required for layout-stable placeholders. */
  height?: number | string;
  /** CSS border-radius override (number = px). */
  radius?: number | string;
  className?: string;
  style?: CSSProperties;
}

/**
 * A single placeholder block. Decorative only (`aria-hidden`): the surrounding
 * loading container is responsible for announcing the loading state.
 */
export function Skeleton({ width = "100%", height, radius, className, style }: SkeletonProps) {
  return (
    <span
      className={clsx(styles.skeleton, className)}
      style={{ width, height, ...(radius !== undefined ? { borderRadius: radius } : {}), ...style }}
      aria-hidden="true"
      data-testid="skeleton"
    />
  );
}
