-- Takes back 0189 (#1299). The marks say only that somebody was told by push
-- today; without them a second finding of the same day may ring a device
-- once more, and nothing else is lost. The values of mail_kind and push_kind
-- stay, and so do the mails and push messages of the kind: the version before
-- neither writes nor offers it. They go with the rollbacks of 0125 and 0113,
-- which make the types anew (#1525).
DROP TABLE "infected_file_marks";
