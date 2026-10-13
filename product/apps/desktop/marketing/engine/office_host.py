"""Headless office worker. Never binds LAN or starts a second scheduler.
All business API access goes through the authenticated central server.
"""
from __future__ import annotations
import os
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import argparse
import hmac
import json
import socket
import threading
import time
from http.server import ThreadingHTTPServer

TOKEN = os.environ.get('CHIYU_OFFICE_ENGINE_TOKEN', '')
if len(TOKEN) < 32:
    raise SystemExit('OFFICE_WORKER_TOKEN_REQUIRED')

# Test runs cannot accidentally call advertisers or public sites, even without API keys.
if os.environ.get('CHIYU_OFFICE_TEST_OFFLINE') == '1':
    original_connect = socket.socket.connect
    def offline_connect(self, address):
        if isinstance(address, tuple) and address[0] not in ('127.0.0.1', 'localhost', '::1'):
            raise OSError('OFFICE_TEST_EXTERNAL_NETWORK_BLOCKED')
        return original_connect(self, address)
    socket.socket.connect = offline_connect
    original_resolve = socket.getaddrinfo
    def offline_resolve(host, *args, **kwargs):
        if host not in (None, '127.0.0.1', 'localhost', '::1'):
            raise OSError('OFFICE_TEST_EXTERNAL_DNS_BLOCKED')
        return original_resolve(host, *args, **kwargs)
    socket.getaddrinfo = offline_resolve

import console_server
import serve

_job_handle = None

def guard_parent(parent_pid: int) -> None:
    """Windows job closes the entire worker subtree on kill; watch the Node parent."""
    global _job_handle
    if os.name != 'nt':
        def watch_posix():
            while True:
                try:
                    os.kill(parent_pid, 0)
                except ProcessLookupError:
                    os._exit(0)
                time.sleep(1)
        threading.Thread(target=watch_posix, daemon=True).start()
        return
    import ctypes
    from ctypes import wintypes as w
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    class BASIC(ctypes.Structure):
        _fields_ = [('per_process', ctypes.c_longlong), ('per_job', ctypes.c_longlong), ('flags', w.DWORD),
                    ('minimum', ctypes.c_size_t), ('maximum', ctypes.c_size_t), ('active', w.DWORD),
                    ('affinity', ctypes.c_size_t), ('priority', w.DWORD), ('scheduling', w.DWORD)]
    class IO(ctypes.Structure):
        _fields_ = [(name, ctypes.c_ulonglong) for name in ('read_op','write_op','other_op','read_bytes','write_bytes','other_bytes')]
    class EXTENDED(ctypes.Structure):
        _fields_ = [('basic', BASIC), ('io', IO), ('process_memory', ctypes.c_size_t), ('job_memory', ctypes.c_size_t),
                    ('peak_process', ctypes.c_size_t), ('peak_job', ctypes.c_size_t)]
    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, w.LPCWSTR]
    kernel.CreateJobObjectW.restype = w.HANDLE
    kernel.SetInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
    kernel.GetCurrentProcess.restype = w.HANDLE
    kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
    kernel.OpenProcess.restype = w.HANDLE
    kernel.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
    _job_handle = kernel.CreateJobObjectW(None, None)
    info = EXTENDED(); info.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not _job_handle or not kernel.SetInformationJobObject(_job_handle, 9, ctypes.byref(info), ctypes.sizeof(info)):
        raise OSError('OFFICE_WORKER_JOB_SETUP_FAILED')
    if not kernel.AssignProcessToJobObject(_job_handle, kernel.GetCurrentProcess()):
        raise OSError('OFFICE_WORKER_JOB_ASSIGN_FAILED')
    parent = kernel.OpenProcess(0x00100000, False, parent_pid)
    if not parent:
        raise OSError('OFFICE_PARENT_NOT_RUNNING')
    def watch():
        kernel.WaitForSingleObject(parent, 0xFFFFFFFF)
        os._exit(0)  # OS closes job handle and terminates all spawned collectors.
    threading.Thread(target=watch, daemon=True).start()

class Handler(console_server.ConsoleHandler):
    def authenticated(self) -> bool:
        supplied = self.headers.get('X-Chiyu-Worker', '')
        if not hmac.compare_digest(supplied, TOKEN):
            self._json({'error':'WORKER_AUTH_REQUIRED'}, 403)
            return False
        return True

    def do_GET(self):
        if not self.authenticated():
            return
        if self.path == '/office/health':
            self._json({'ok':True,'worker':'chiyu-office-marketing','pid':os.getpid()})
            return
        if self.path == '/office/jobs':
            self._json(serve.status())
            return
        super().do_GET()

    def do_POST(self):
        if self.authenticated():
            super().do_POST()

    def log_message(self, format, *args):
        # Request query strings can contain free text: do not write them to service logs.
        return

def main() -> int:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--parent', type=int, required=True)
    args = parser.parse_args()
    guard_parent(args.parent)
    serve.PORT = args.port
    serve.HTML = console_server.FRONTEND / 'index.html'
    serve.clear_stale_local_lock()
    serve.seed_workbook()
    # Node persists the daily schedule and catches missed runs. Never start serve.scheduler here.
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    server.daemon_threads = True
    print('CHIYU_MARKETING_WORKER_READY', flush=True)
    server.serve_forever()
    return 0

if __name__ == '__main__':
    raise SystemExit(main())
