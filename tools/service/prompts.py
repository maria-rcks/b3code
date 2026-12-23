#!/usr/bin/env python3
"""prompts.py <t3-blood> <t3code checkout>: types at both CLIs in a real terminal and compares the bytes they draw.
Everything runs in throwaway homes; every answer leaves the machine as it was."""
import os, pty, re, select, shutil, sys, tempfile, time

binary, checkout = sys.argv[1:3]
root = tempfile.mkdtemp(prefix="t3-prompts-")
os.mkdir(f"{root}/bin")
shutil.copy(binary, f"{root}/bin/t3")
node = shutil.which("node")
HOW = {"blood": [f"{root}/bin/t3"], "ts": [node, f"{checkout}/apps/server/src/bin.ts"]}


def play(who, args, keys, columns):
    home = f"{root}/{who}"
    shutil.rmtree(home, ignore_errors=True)
    os.mkdir(home)
    env = {"HOME": home, "PATH": f"{root}/bin:{os.path.dirname(node)}:/usr/bin:/bin", "TERM": "xterm-256color", "LANG": "C.UTF-8"}
    pid, fd = pty.fork()
    if pid == 0:
        import fcntl, struct, termios
        fcntl.ioctl(1, termios.TIOCSWINSZ, struct.pack("HHHH", 40, columns, 0, 0))
        os.chdir(home)
        os.execve(HOW[who][0], HOW[who] + args, env)
    out, sent, quiet = b"", 0, time.time()
    while True:
        ready, _, _ = select.select([fd], [], [], 0.05)
        if ready:
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            out += chunk
            quiet = time.time()
        elif b"\x1b[?25l" in out and sent < len(keys) and time.time() - quiet > 0.4:
            os.write(fd, keys[sent])
            sent += 1
            quiet = time.time()
        elif time.time() - quiet > 30:
            os.kill(pid, 9)
            break
    _, status = os.waitpid(pid, 0)
    text = out.decode("utf8", "replace").replace(home, "HOME")
    return f"{text}\nexit {os.waitstatus_to_exitcode(status)}"


UP, DOWN = b"\x1b[A", b"\x1b[B"
CASES = [
    (["service", "protect"], [b"n", b"n"], 80), (["service", "protect"], [b"y", b"n"], 80), (["service", "protect"], [b"\r", b"\r"], 80),
    (["service", "protect"], [b"x", b"Y", b"N"], 40), (["service", "protect"], [b"\x03"], 80), (["service", "protect"], [b"n", b"\x1b"], 80), (["service", "protect"], [b"\x04"], 80),
    (["up"], [b"\x03"], 80), (["up"], [b"\x1b"], 80), (["up"], [b"\r"], 80), (["up"], [DOWN, DOWN, b" ", b" ", b"\r"], 80), (["up"], [UP, b"j", b"k", b"\t", b" ", b" ", b"\r"], 30),
    (["up"], [b" ", b" ", DOWN, b" ", b" ", b"q", b"\r"], 80),
]
differ = 0
for args, keys, columns in CASES:
    mine, theirs = play("blood", args, keys, columns), play("ts", args, keys, columns)
    same = mine == theirs
    differ += not same
    print("same   " if same else "DIFFER ", "t3", *args, keys, columns)
    if not same or os.environ.get("SHOW"):
        print("  blood", repr(mine)[-900:])
        print("  ts   ", repr(theirs)[-900:])
shutil.rmtree(root)
print(f"{differ} differ")
sys.exit(1 if differ else 0)
