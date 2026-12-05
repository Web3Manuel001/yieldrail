-- Close two holes in 0001: lines could be appended to a posted entry, and a
-- line's asset was never checked against its account's asset.
CREATE TRIGGER trg_lines_insert_posted_guard BEFORE INSERT ON journal_lines
WHEN (SELECT posted FROM journal_entries WHERE id = NEW.entry_id) = 1
BEGIN SELECT RAISE(ABORT,'cannot insert lines into a posted entry'); END;

CREATE TRIGGER trg_lines_asset_match BEFORE INSERT ON journal_lines
WHEN (SELECT asset FROM accounts WHERE id = NEW.account_id) IS NOT NEW.asset
BEGIN SELECT RAISE(ABORT,'line asset does not match account asset'); END;
