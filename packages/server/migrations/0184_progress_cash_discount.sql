-- Version 18 of the content of a document (#1226): a deduction carries the
-- cash discount granted on its progress invoice. No table changes; the
-- migration is there so that its rollback stops while a document was fixed
-- with version 18 or a later one (#1229), which the version before cannot read.
SELECT 1;
