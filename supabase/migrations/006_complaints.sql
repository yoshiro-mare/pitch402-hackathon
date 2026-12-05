-- Complaints about a review, filed by the paying wallet. See docs/REVIEWS.md
-- "Complaints". Re-runnable.
--
-- One complaint per submission, stored on the submission:
--   {reason, details, filed_at, signature, status, resolved_at, resolution_note, refund_tx}
-- reason: copy_paste | did_not_listen | off_topic | abusive
-- status: open | upheld | dismissed
-- An upheld complaint is refunded by Pitch402 from its fee revenue (refund_tx,
-- checked onchain before it is recorded) and counts against the curator. No
-- contract change: the escrow payout already happened.

alter table spots add column if not exists complaint jsonb;

alter table spots drop constraint if exists spots_complaint_valid;
alter table spots add constraint spots_complaint_valid check (
  complaint is null or (
    complaint->>'reason' in ('copy_paste', 'did_not_listen', 'off_topic', 'abusive')
    and complaint->>'status' in ('open', 'upheld', 'dismissed')
  )
);

-- The operator's queue of complaints waiting for a ruling.
create index if not exists spots_open_complaints on spots ((complaint->>'status'))
  where complaint is not null;
