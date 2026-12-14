CREATE TRIGGER payments_set_updated_at BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER refunds_set_updated_at BEFORE UPDATE ON refunds
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
-- Money owed to stores is a list of movements: corrections are new rows, never edits.
CREATE TRIGGER store_ledger_append_only
  BEFORE UPDATE OR DELETE ON store_ledger
  FOR EACH ROW EXECUTE FUNCTION reject_modification();
--> statement-breakpoint
CREATE TRIGGER payouts_append_only
  BEFORE UPDATE OR DELETE ON payouts
  FOR EACH ROW EXECUTE FUNCTION reject_modification();
