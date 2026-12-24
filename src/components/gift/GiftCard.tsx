"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Gift, GiftStatus, RefundStatus } from "@/types";
import { GiftStatusBadge } from "@/components/ui/GiftStatusBadge";
import { formatNGN } from "@/lib/currency";
import { formatUnlockDate } from "@/lib/dateFormat";
import { giftThemeStyle } from "@/lib/giftThemes";
import { getGiftTemplate } from "@/lib/giftTemplates";
import { ClaimButton } from "./ClaimButton";
import { ShareGift } from "./ShareGift";
import { CancelGiftButton, RefundStatusNotice } from "./CancelGiftButton";
import { GiftReactionForm } from "./GiftReactionForm";
import { GiftMessageText } from "./GiftMessageText";
import styles from "./GiftCard.module.css";

interface GiftCardProps {
  gift: Gift;
  perspective: "sender" | "recipient";
  /** Recipient's Stellar public key — required when perspective="recipient" to enable claiming */
  recipientStellarKey?: string;
}

const EXPLORER_BASE = "https://stellar.expert/explorer/testnet/tx";

function explorerUrl(txHash: string) {
  return `${EXPLORER_BASE}/${txHash}`;
}

export function GiftCard({ gift, perspective, recipientStellarKey }: GiftCardProps) {
  const router = useRouter();
  const [status, setStatus] = useState<GiftStatus>(gift.status);
  const [refundStatus, setRefundStatus] = useState<RefundStatus | undefined>(gift.refundStatus);
  const isLocked = status === "locked";
  const reactionCount = gift.reactionCount ?? (gift.reaction ? 1 : 0);
  const themeStyle = giftThemeStyle(gift.themeId);
  const name = perspective === "sender" ? `To: ${gift.recipientName}` : "A gift for you";
  const occasionLabel = getGiftTemplate(gift.occasion)?.occasion;

  const theme = resolveTheme(gift.themeId);

  const amountLabel =
    isLocked && perspective === "recipient" ? "amount hidden" : formatNGN(gift.amountNgn);

  const unlockLabel = `${isLocked ? "Unlocks" : "Unlocked"} ${formatUnlockDate(gift.unlockAt)}`;

  const cardLabel = [name, amountLabel, unlockLabel, status].join(", ");

  const handleActivate = () => {
    router.push(`/gifts/${gift.id}`);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handleActivate();
    }
  };

  return (
    <article
      className={themeStyle ? `${styles.card} gift-theme` : styles.card}
      style={themeStyle}
      tabIndex={0}
      role="button"
      aria-label={cardLabel}
      onClick={handleActivate}
      onKeyDown={handleKeyDown}
      style={{
        background: theme.background,
        color: theme.textColor,
        borderColor: theme.accentColor,
      }}
    >
      <div className={styles.header}>
        <span className={styles.name}>{name}</span>
        <GiftStatusBadge status={status} />
      </div>

      {occasionLabel && <div className={styles.occasion}>{occasionLabel}</div>}

      <div className={styles.amount} aria-hidden="true">
        {isLocked && perspective === "recipient" ? (
          <span className={styles.hidden}>₦ ••••••</span>
        ) : (
          <span>{formatNGN(gift.amountNgn)}</span>
        )}
      </div>

      <div className={styles.meta} aria-hidden="true">
        <span>{unlockLabel}</span>
      </div>

      {gift.message && !isLocked && (
        <p className={styles.message}>
          <GiftMessageText message={gift.message} />
        </p>
      )}

      {gift.stellarTxHash && (
        <div className={styles.meta}>
          <span>Funding tx: </span>
          <a href={explorerUrl(gift.stellarTxHash)} target="_blank" rel="noopener noreferrer">
            {gift.stellarTxHash.slice(0, 8)}…
          </a>
        </div>
      )}

      {gift.claimTxHash && (
        <div className={styles.meta}>
          <span>Claim tx: </span>
          <a href={explorerUrl(gift.claimTxHash)} target="_blank" rel="noopener noreferrer">
            {gift.claimTxHash.slice(0, 8)}…
          </a>
        </div>
      )}

      {perspective === "recipient" && status === "unlocked" && recipientStellarKey && (
        <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <ClaimButton
            giftId={gift.id}
            recipientStellarKey={recipientStellarKey}
            onStatusChange={setStatus}
            themeId={gift.themeId}
          />
        </div>
      )}

      {perspective === "recipient" && status === "claimed" && (
        <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <GiftReactionForm giftId={gift.id} existing={gift.reaction} />
        </div>
      )}

      {perspective === "sender" && gift.reaction && (
        <p className={styles.reaction} aria-label="Recipient reaction">
          <span aria-hidden="true">{gift.reaction.emoji}</span>
          {gift.reaction.message && <> &ldquo;{gift.reaction.message}&rdquo;</>}
        </p>
      )}
      {perspective === "sender" && status === "claimed" && (
        <p className={styles.reactionCount} aria-label="Reaction count">
          {reactionCount} {reactionCount === 1 ? "reaction" : "reactions"}
        </p>
      )}

      {perspective === "sender" && (status === "locked" || status === "funded") && (
        <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <ShareGift giftId={gift.id} recipientName={gift.recipientName} />
        </div>
      )}

      {perspective === "sender" &&
        ["draft", "pending_payment", "funded", "locked", "unlocked"].includes(status) && (
          <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <CancelGiftButton
              giftId={gift.id}
              onCancelled={(cancelled) => {
                setStatus(cancelled.status);
                setRefundStatus(cancelled.refundStatus);
              }}
            />
          </div>
        )}

      {perspective === "sender" && status === "cancelled" && refundStatus && (
        <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <RefundStatusNotice status={refundStatus} />
        </div>
      )}
    </article>
  );
}
