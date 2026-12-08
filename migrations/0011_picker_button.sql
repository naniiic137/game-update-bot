-- 08/12: the "Pick my games" button under the game picker is a choice (members can just react).
-- 0 = hidden (the default, also for pickers already posted), 1 = shown.
ALTER TABLE panels ADD COLUMN button INTEGER NOT NULL DEFAULT 0;
