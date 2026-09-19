-- 퇴사 처리(계정 차단 + 그 사람 기기 전부 폐기)를 앱 롤이 한 트랜잭션 안에서 하게 한다.
-- 지금까지 actor·device 는 앱 롤에 읽기만 열려 있어, 차단과 감사기록을 한 묶음으로 남길 수 없었다.

-- 바꿀 수 있는 칸을 딱 두 개로 묶는다. 이름·역할·소속은 이 통로로 바뀌지 않는다.
GRANT UPDATE(active) ON actor TO chiyu_app;
GRANT UPDATE(status) ON device TO chiyu_app;

-- 쓰기를 열었으니 사무실 경계를 데이터베이스가 직접 지키게 한다.
-- FORCE 는 걸지 않는다. 기기 인증은 사무실 값이 정해지기 전에 device 를 읽어야 하고,
-- 그 조회는 표 주인(chiyu_owner)으로 돌기 때문이다.
ALTER TABLE actor ENABLE ROW LEVEL SECURITY;
ALTER TABLE device ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS actor_office ON actor;
CREATE POLICY actor_office ON actor USING (office_id=current_setting('app.office_id')::uuid)
  WITH CHECK (office_id=current_setting('app.office_id')::uuid);

DROP POLICY IF EXISTS device_office ON device;
CREATE POLICY device_office ON device USING (office_id=current_setting('app.office_id')::uuid)
  WITH CHECK (office_id=current_setting('app.office_id')::uuid);
