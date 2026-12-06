-- The game picker for new members (06/12): its own channel at the top, pinned. Additive only: four new columns.
--   picker_channel_id  the channel PatchPing made for the picker (/updates panel create:True, the dashboard's
--                      "Make a picker channel"), so pressing it twice keeps the same channel
--   pinned_id          the picker message PatchPing pinned (= message_id while the posted picker is pinned)
--   pin_tried_id       the picker message the last pin was tried for (an update of the picker tries once per message)
--   pin_note           why the last pin didn't happen (NULL = pinned, or never tried)
ALTER TABLE panels ADD COLUMN picker_channel_id TEXT;
ALTER TABLE panels ADD COLUMN pinned_id TEXT;
ALTER TABLE panels ADD COLUMN pin_tried_id TEXT;
ALTER TABLE panels ADD COLUMN pin_note TEXT;
