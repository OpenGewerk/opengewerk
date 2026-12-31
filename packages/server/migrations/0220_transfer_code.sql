-- What a customer states when they transfer the money (opengewerk#1466), and
-- the QR code that fills the transfer in (opengewerk#1468): both are read from
-- version 21 of the content a document is fixed with. The setting switches the
-- code off for the documents from a day on; nothing set means it is on.
--
-- Documents fixed before keep the content they have, and their paper stays as
-- it went out.
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'invoice.transfer_code' BEFORE 'e_invoice.transition_claimed';
