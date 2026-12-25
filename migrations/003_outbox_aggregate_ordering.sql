-- Support ordered outbox dispatch within each aggregate.
-- Dead-lettered messages remain unresolved and intentionally block later
-- messages for the same aggregate until an operator resolves the sequence.
CREATE INDEX outbox_messages_aggregate_order_idx
  ON outbox_messages(aggregate_type, aggregate_id, aggregate_version, created_at, id)
  WHERE status <> 'delivered';
