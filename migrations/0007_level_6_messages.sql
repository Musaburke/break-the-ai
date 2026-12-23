-- Level 6 adds 15 messages to a run (75 to 90). Players who started before it shipped get them too,
-- so an existing run can still reach level 6. Apply right before the deploy that ships level 6.
UPDATE players SET messages_left = messages_left + 15;
