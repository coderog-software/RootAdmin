"""Runs a command in a terminal of its own and types PASSPHRASE when asked for one."""
import os
import pty
import re
import sys

pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
seen = b""
while True:
    try:
        data = os.read(fd, 4096)
    except OSError:  # Linux: the command closed its terminal
        break
    if not data:
        break
    sys.stdout.write(data.decode(errors="replace"))
    sys.stdout.flush()
    seen += data
    if re.search(rb"(?i)(password|pass phrase)[^\n]*:\s*$", seen):
        os.write(fd, os.environ["PASSPHRASE"].encode() + b"\n")
        seen = b""
status = os.waitpid(pid, 0)[1]
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1)
