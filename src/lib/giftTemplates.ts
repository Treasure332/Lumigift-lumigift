import type { GiftThemeId } from "./giftThemes";

export interface GiftTemplate {
  id: string;
  occasionType: GiftOccasionType;
  occasion: string;
  emoji: string;
  suggestedMessage: string;
  /** Default card theme for this occasion (issue #697). */
  themeId?: GiftThemeId;
}

/** Pre-written gift messages offered to the sender, one per occasion. */
export const GIFT_TEMPLATES: GiftTemplate[] = [
  {
    id: "birthday",
    occasion: "Birthday",
    emoji: "🎂",
    suggestedMessage:
      "Wishing you a wonderful birthday! This gift is locked until your special day — enjoy the surprise! 🎉",
    themeId: "birthday",
  },
  {
    id: "anniversary",
    occasion: "Anniversary",
    emoji: "💍",
    suggestedMessage:
      "Happy Anniversary! Every year with you is a blessing. This gift unlocks on our special day 🥂",
    themeId: "wedding",
  },
  {
    id: "graduation",
    occasion: "Graduation",
    emoji: "🎓",
    suggestedMessage:
      "Congratulations on your graduation! You worked so hard for this — here's a gift to celebrate your achievement 🌟",
    themeId: "graduation",
  },
  {
    id: "christmas",
    occasion: "Christmas",
    emoji: "🎄",
    suggestedMessage:
      "Merry Christmas! Wishing you warmth, laughter and a little extra magic this season. Enjoy your gift 🎁",
    themeId: "christmas",
  },
  {
    id: "eid",
    occasion: "Eid",
    emoji: "🌙",
    suggestedMessage:
      "Eid Mubarak! May this blessed occasion bring you joy and prosperity. A little gift from the heart 🤲",
    themeId: "celebration",
  },
  {
    id: "new-baby",
    occasion: "New Baby",
    emoji: "👶",
    suggestedMessage:
      "Congratulations on your new arrival! Wishing you endless cuddles and happy moments. Welcome to the world, little one 💙",
    themeId: "newbaby",
  },
  {
    id: "thank-you",
    occasion: "Thank You",
    emoji: "🙏",
    suggestedMessage:
      "Thank you for everything you do. This is a small way of saying how much it means to me 💛",
    themeId: "thankyou",
  },
];

/** Template for a gift with no occasion and an empty suggested message. */
export const BLANK_TEMPLATE: GiftTemplate = {
  id: "blank",
  occasionType: "birthday",
  occasion: "Custom",
  emoji: "🎁",
  suggestedMessage: "",
};

/** Occasion ids accepted by the gift API. Custom gifts send no occasion. */
export const OCCASION_IDS = GIFT_TEMPLATES.map((t) => t.id) as [string, ...string[]];

/** Looks up an occasion template by id; undefined for unknown or custom gifts. */
export function getGiftTemplate(id?: string | null): GiftTemplate | undefined {
  return GIFT_TEMPLATES.find((t) => t.id === id);
}
