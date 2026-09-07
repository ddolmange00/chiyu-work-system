-- 「상담 예정」 상태를 문의 상태에서 뺀다(2026-09-08 사무소 요청).
-- 상담을 잡았다는 사실은 일정(calendar_event)에 남으므로 상태로 또 들고 있을 이유가 없었다.

-- 이미 그 상태인 문의는 아직 상담 전이다. 「상담 완료」로 올리면 하지 않은 상담을 했다고
-- 적는 것이 되므로 「새 문의」로 되돌린다.
UPDATE inquiry SET status='new', updated_at=now() WHERE status='scheduled';

-- 제약을 새 목록으로 갈아 끼운다. 이름은 0002 에서 인라인으로 만들어져 표준 이름을 따른다.
ALTER TABLE inquiry DROP CONSTRAINT IF EXISTS inquiry_status_check;
ALTER TABLE inquiry ADD CONSTRAINT inquiry_status_check
  CHECK (status IN ('new','consulted','engagement_review','converted','not_engaged','closed'));
