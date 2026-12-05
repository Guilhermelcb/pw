-- v0.8.1: server-authoritative reversal of committed changes.
-- inverse: the prior values of every row whose value the change altered (journal rows excluded: the journal is append-only).
-- touched: the [collection, row id] keys of those rows, used to detect conflicting later changes.
-- summary: the journal summaries the change recorded, for the change history.
-- reverted_by: the revision that reversed this change, if any.
ALTER TABLE pa_campaign_changes
  ADD COLUMN inverse json,
  ADD COLUMN touched json,
  ADD COLUMN summary text,
  ADD COLUMN reverted_by integer;
