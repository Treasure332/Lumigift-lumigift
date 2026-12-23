-- Allow a recipient to change their one reaction for a gift.
DROP TRIGGER IF EXISTS trg_gift_reactions_immutable ON gift_reactions;
DROP FUNCTION IF EXISTS reject_gift_reaction_update();
