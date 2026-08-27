ALTER TABLE device ADD COLUMN IF NOT EXISTS last_ip inet;

COMMENT ON COLUMN device.last_ip IS '최근 인증 요청의 접속 IP 한 건만 보존하며 이동 경로를 만들지 않는다.';
