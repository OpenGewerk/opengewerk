-- Takes back 0202 (#798): the surcharge tables of DATANORM. Its lines came
-- from an import alone and come again with the next one; a position keeps its
-- surcharge in its unit price, so dropping them changes nothing written.
--
-- Run as the superuser, like every rollback.
DROP TABLE "supplier_article_metal_scales";
