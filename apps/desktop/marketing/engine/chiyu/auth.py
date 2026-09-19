"""네이버 검색광고 API 인증 (HMAC-SHA256 서명).

서명 규칙 (naver/searchad-apidoc 공식 자바 샘플 Signatures.java 기준):
    signature = BASE64( HMAC_SHA256( secret_key, "{timestamp}.{METHOD}.{path}" ) )

    - timestamp : epoch 밀리초 문자열
    - METHOD    : 대문자 HTTP 메서드 (GET, POST ...)
    - path      : 쿼리스트링을 제외한 경로 (예: "/keywordstool")

요청 헤더:
    X-Timestamp, X-API-KEY, X-Customer, X-Signature
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import time


def now_timestamp_ms() -> str:
    """서명·헤더에 사용할 현재 시각(epoch 밀리초) 문자열."""
    return str(int(time.time() * 1000))


def make_signature(timestamp: str, method: str, path: str, secret_key: str) -> str:
    """timestamp.METHOD.path 를 secret_key 로 HMAC-SHA256 서명 후 base64 인코딩."""
    message = f"{timestamp}.{method.upper()}.{path}"
    digest = hmac.new(
        secret_key.encode("utf-8"),
        message.encode("utf-8"),
        hashlib.sha256,
    ).digest()
    return base64.b64encode(digest).decode("utf-8")


def build_headers(
    method: str,
    path: str,
    api_key: str,
    secret_key: str,
    customer_id: str,
) -> dict[str, str]:
    """네이버 검색광고 API 호출용 인증 헤더를 만든다."""
    timestamp = now_timestamp_ms()
    return {
        "X-Timestamp": timestamp,
        "X-API-KEY": api_key,
        "X-Customer": str(customer_id),
        "X-Signature": make_signature(timestamp, method, path, secret_key),
        "Content-Type": "application/json; charset=UTF-8",
    }
