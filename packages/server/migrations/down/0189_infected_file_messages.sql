-- Takes back 0189 (#1299). The marks say only that somebody was told by push
-- today; without them a second finding of the same day may ring a device
-- once more, and nothing else is lost. The values of mail_kind and push_kind
-- stay, PostgreSQL cannot take one back; the mails and push messages of the
-- kind stay as the record of what was told, and the version before neither
-- writes nor offers the kind.
DROP TABLE "infected_file_marks";
