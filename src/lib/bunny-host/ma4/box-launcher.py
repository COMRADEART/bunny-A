"""Bunny A agent box launcher (trusted; runs inside the dedicated BunnyA-Sandbox WSL2 distro as its 'bunny' user).

One long-lived box per agent. Isolation is enforced by the Linux kernel, as in sandbox-launcher.py:
  * systemd user scope: cgroup v2 memory.max, memory.swap.max=0, pids.max for the whole box
  * unshare: new user, mount, pid, net, ipc, uts and cgroup namespaces (the net namespace has no interfaces up: no network)
  * pivot_root into a read-only tmpfs root holding only /usr (read-only, the dedicated distro's own), a few device nodes,
    a private /proc, and size-capped noexec tmpfs /work and /tmp. /mnt, /home, /run (the WSL interop socket) and /init
    are never mounted, and /usr/lib/wsl (WSL's driver mounts) is covered by an empty read-only tmpfs.
  * every command: all capabilities dropped, no_new_privs, seccomp-BPF, rlimits, its own session, wall-clock SIGKILL

The dedicated distro adds a second wall: its wsl.conf turns automount and Windows interop off, so even the distro itself
mounts no Windows drive and cannot start Windows programs. --probe reports both, and the Host refuses a distro where either is on.

The box never sees a Windows path. Files arrive only through 'put' requests from the Host, which has already checked
them against the folders the owner approved for this agent; changes leave only through 'snapshot'.

Protocol: JSON lines. Host -> box on stdin: put, exec, cancel, snapshot, stop. Box -> Host on stdout: ready, output,
exit, put, snapshot, error, closed. EOF on stdin (the Host or wsl.exe died) ends the box and everything in it.
This file is delivered by the Host over stdin on every start and checked against its sha256, so the distro holds no
Bunny code of its own.
"""
import base64, ctypes, errno, hashlib, json, os, re, select, shutil, signal, struct, subprocess, sys, tempfile, time, uuid

BACKEND = "wsl2-box-userns-pivot_root-cgroupv2"
LIMITS = {"memoryMb": (64, 4096, 1024), "pids": (8, 512, 128), "diskMb": (16, 2048, 512)}
EXEC_LIMITS = {"timeoutMs": (100, 1_800_000, 120_000), "outputBytes": (1024, 4_194_304, 1_048_576)}
MAX_PUT_BYTES = 64 * 1024 * 1024
# One snapshot is one JSON line, and the Host stops a box that sends a line longer than 16,000,000 characters
# (MAX_LINE_CHARS in box-session.server.ts; a test keeps this below it). File bodies go inline only while the line fits.
MAX_SNAPSHOT_LINE = 12_000_000
MAX_SNAPSHOT_FILES = 5000
MAX_INLINE_FILE = 2 * 1024 * 1024
PROGRAM = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}$")
SEGMENT = re.compile(r"^[^/\0]{1,255}$")

# Same deny list as sandbox-launcher.py (a test keeps the two equal).
DENY = {101: "ptrace", 103: "syslog", 135: "personality", 153: "vhangup", 155: "pivot_root", 159: "adjtimex", 161: "chroot", 163: "acct", 164: "settimeofday",
        165: "mount", 166: "umount2", 167: "swapon", 168: "swapoff", 169: "reboot", 170: "sethostname", 171: "setdomainname", 172: "iopl", 173: "ioperm",
        175: "init_module", 176: "delete_module", 179: "quotactl", 212: "lookup_dcookie", 227: "clock_settime", 246: "kexec_load", 248: "add_key",
        249: "request_key", 250: "keyctl", 272: "unshare", 298: "perf_event_open", 303: "name_to_handle_at", 304: "open_by_handle_at", 305: "clock_adjtime",
        308: "setns", 310: "process_vm_readv", 311: "process_vm_writev", 312: "kcmp", 313: "finit_module", 320: "kexec_file_load", 321: "bpf",
        323: "userfaultfd", 425: "io_uring_setup", 426: "io_uring_enter", 427: "io_uring_register", 428: "open_tree", 429: "move_mount", 430: "fsopen",
        431: "fsconfig", 432: "fsmount", 433: "fspick", 442: "mount_setattr"}
CLONE_NS_FLAGS = 0x7E020000  # CLONE_NEWNS|NEWCGROUP|NEWUTS|NEWIPC|NEWUSER|NEWPID|NEWNET


def install_seccomp():
    """Installs a seccomp-BPF filter on this process (inherited across execve). Needs only no_new_privs, no privilege."""
    ld_abs, jeq, jge, jset, ret = 0x20, 0x15, 0x35, 0x45, 0x06
    allow, kill, eperm, enosys = 0x7FFF0000, 0x80000000, 0x00050000 | 1, 0x00050000 | 38
    prog = [(ld_abs, 0, 0, 4), (jeq, 1, 0, 0xC000003E), (ret, 0, 0, kill),  # foreign ABI (i386) -> kill
            (ld_abs, 0, 0, 0), (jge, 0, 1, 0x40000000), (ret, 0, 0, eperm)]  # x32 ABI -> EPERM
    for nr in sorted(DENY):
        prog += [(jeq, 0, 1, nr), (ret, 0, 0, eperm)]
    prog += [(jeq, 0, 1, 435), (ret, 0, 0, enosys),
             (jeq, 0, 3, 56), (ld_abs, 0, 0, 16), (jset, 0, 1, CLONE_NS_FLAGS), (ret, 0, 0, eperm),
             (ret, 0, 0, allow)]
    filters = (ctypes.c_ubyte * (8 * len(prog)))()
    for i, (code, jt, jf, k) in enumerate(prog):
        ctypes.memmove(ctypes.byref(filters, 8 * i), struct.pack("=HBBI", code, jt, jf, k), 8)

    class Fprog(ctypes.Structure):
        _fields_ = [("len", ctypes.c_ushort), ("filter", ctypes.c_void_p)]
    fprog = Fprog(len(prog), ctypes.addressof(filters))
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(38, 1, 0, 0, 0) != 0:  # PR_SET_NO_NEW_PRIVS
        raise OSError(ctypes.get_errno(), "no_new_privs failed")
    if libc.prctl(22, 2, ctypes.byref(fprog), 0, 0) != 0:  # PR_SET_SECCOMP, SECCOMP_MODE_FILTER
        raise OSError(ctypes.get_errno(), "seccomp filter install failed")


def emit(message):
    os.write(1, (json.dumps(message, separators=(",", ":")) + "\n").encode())


def line_cost(entry):
    """Characters an entry adds to the snapshot line, as emit() writes it (plus its comma)."""
    return len(json.dumps(entry, separators=(",", ":"))) + 1


def file_digest(path):
    """sha256 and size of a whole file, read in chunks; the body only when it is small enough to send inline."""
    h, size, body = hashlib.sha256(), 0, bytearray()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(1 << 20)
            if not chunk:
                break
            h.update(chunk)
            size += len(chunk)
            if size <= MAX_INLINE_FILE:
                body += chunk
    return h.hexdigest(), size, (bytes(body) if size <= MAX_INLINE_FILE else None)


def limit(source, key, table):
    lo, hi, default = table[key]
    value = source.get(key, default)
    if not isinstance(value, int) or isinstance(value, bool) or not lo <= value <= hi:
        raise ValueError("%s out of range" % key)
    return value


def relative(path):
    """A box-relative path: no absolute, no '..', no empty segments. Returns the list of segments."""
    if not isinstance(path, str) or not path or path.startswith("/") or len(path) > 1024:
        raise ValueError("invalid path")
    parts = path.split("/")
    if len(parts) > 32 or any(p in (".", "..") or not SEGMENT.match(p) for p in parts):
        raise ValueError("invalid path")
    return parts


def run(cmd):
    r = subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    if r.returncode:
        raise RuntimeError("box setup failed: %s: %s" % (" ".join(cmd[:3]), r.stderr.strip()[:300]))


def build_root(base, cfg):
    """Runs as uid 0 of a fresh user namespace (no host privilege), pid 1 of a fresh pid namespace."""
    root = os.path.join(base, "root")
    os.makedirs(root)
    run(["mount", "--make-rprivate", "/"])
    run(["mount", "-t", "tmpfs", "-o", "size=1m,mode=0755,nosuid,nodev", "box-root", root])
    for d in ("usr", "proc", "dev", "work", "tmp", "etc"):
        os.mkdir(os.path.join(root, d))
    for link in ("bin", "lib", "lib64", "sbin"):
        if os.path.exists("/usr/" + link) or link in ("bin", "lib", "sbin"):
            os.symlink("usr/" + link, os.path.join(root, link))
    run(["mount", "--rbind", "/usr", root + "/usr"])
    run(["mount", "-o", "remount,bind,ro,nosuid,nodev", root + "/usr"])
    # WSL mounts its GPU libraries and the Windows driver store under /usr/lib/wsl. Cover them: a box sees nothing of Windows.
    if os.path.isdir(root + "/usr/lib/wsl"):
        run(["mount", "-t", "tmpfs", "-o", "size=4k,mode=0555,ro,nosuid,nodev,noexec", "box-nowsl", root + "/usr/lib/wsl"])
    for dev in ("null", "zero", "urandom", "random"):
        open(os.path.join(root, "dev", dev), "w").close()
        run(["mount", "--bind", "/dev/" + dev, root + "/dev/" + dev])
    run(["mount", "-t", "proc", "-o", "nosuid,nodev,noexec", "proc", root + "/proc"])
    run(["mount", "-t", "tmpfs", "-o", "size=%dm,mode=0777,nosuid,nodev,noexec" % cfg["diskMb"], "box-work", root + "/work"])
    run(["mount", "-t", "tmpfs", "-o", "size=64m,mode=1777,nosuid,nodev,noexec", "box-tmp", root + "/tmp"])
    # Debian-style /usr/bin names are often links through /etc/alternatives. Copy only the links that land back in /usr.
    if os.path.isdir("/etc/alternatives"):
        os.mkdir(os.path.join(root, "etc", "alternatives"))
        for name in sorted(os.listdir("/etc/alternatives")):
            target = os.readlink(os.path.join("/etc/alternatives", name)) if os.path.islink(os.path.join("/etc/alternatives", name)) else ""
            if target.startswith("/usr/") and ".." not in target.split("/") and SEGMENT.match(name):
                os.symlink(target, os.path.join(root, "etc", "alternatives", name))
    with open(os.path.join(root, "etc", "passwd"), "w") as f:
        f.write("agent:x:0:0:agent:/work:/usr/sbin/nologin\n")
    with open(os.path.join(root, "etc", "group"), "w") as f:
        f.write("agent:x:0:\n")
    run(["mount", "-o", "remount,bind,ro,nosuid,nodev", root])
    libc = ctypes.CDLL(None, use_errno=True)
    os.chdir(root)
    if libc.syscall(155, b".", b".") != 0:  # pivot_root(".", ".") on x86_64, then detach the old root
        raise OSError(ctypes.get_errno(), "pivot_root failed")
    if libc.umount2(b".", 2) != 0:
        raise OSError(ctypes.get_errno(), "umount old root failed")
    os.chdir("/work")


class Supervisor:
    """pid 1 inside the box. Holds no Windows handle and no network; talks to the Host only over stdin/stdout."""

    def __init__(self, cfg):
        self.cfg = cfg
        self.inbox = b""
        self.queue = []
        self.current = None  # {"id", "pid", "fds": {fd: stream}, "started", "deadline", "limit", "sent", "truncated", "cancelled"}

    def put(self, req):
        files = req.get("files")
        if not isinstance(files, dict) or not files:
            raise ValueError("files must be a non-empty object")
        decoded, total = [], 0
        for path, content in files.items():
            parts = relative(path)
            if not isinstance(content, str):
                raise ValueError("invalid file content")
            body = base64.b64decode(content, validate=True)
            total += len(body)
            decoded.append((parts, body))
        if total > MAX_PUT_BYTES:
            raise ValueError("put exceeds %d bytes" % MAX_PUT_BYTES)
        for parts, body in decoded:
            target = os.path.join("/work", *parts)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            # A link planted by an earlier command never redirects a put: the target is replaced, never followed.
            if os.path.islink(target):
                os.unlink(target)
            fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o644)
            with os.fdopen(fd, "wb") as f:
                f.write(body)
        emit({"op": "put", "id": req["id"], "ok": True, "written": len(decoded), "bytes": total})

    def snapshot(self, req):
        # Every file carries its size and sha256, so the Host can tell a changed file from an unchanged one even when its
        # body is left out. Bodies go inline until the line budget is spent; past that a file is listed as omitted, and
        # if even the listing would not fit, the snapshot stops and says truncated (the Host then reports no deletions).
        files, used, truncated = [], 256, False
        for dirpath, dirnames, filenames in os.walk("/work", followlinks=False):
            dirnames.sort()
            for name in sorted(filenames):
                if len(files) >= MAX_SNAPSHOT_FILES:
                    truncated = True
                    break
                full = os.path.join(dirpath, name)
                rel = os.path.relpath(full, "/work")
                if os.path.islink(full) or not os.path.isfile(full):
                    entry = {"path": rel, "kind": "link" if os.path.islink(full) else "other"}
                else:
                    digest, size, body = file_digest(full)
                    entry = {"path": rel, "kind": "file", "size": size, "sha256": digest, "omitted": True}
                    if body is not None:
                        inline = {"path": rel, "kind": "file", "size": size, "sha256": digest, "content": base64.b64encode(body).decode()}
                        if used + line_cost(inline) <= MAX_SNAPSHOT_LINE:
                            entry = inline
                cost = line_cost(entry)
                if used + cost > MAX_SNAPSHOT_LINE:
                    truncated = True
                    break
                used += cost
                files.append(entry)
            if truncated:
                break
        emit({"op": "snapshot", "id": req["id"], "files": files, "truncated": truncated})

    def start(self, req):
        argv = req.get("argv")
        if not isinstance(argv, list) or not argv or len(argv) > 64 or not all(isinstance(a, str) and len(a) <= 4096 and "\0" not in a for a in argv):
            raise ValueError("argv must be a non-empty list of strings")
        if not PROGRAM.match(argv[0]):
            raise ValueError("argv[0] must be a program name from the box image, not a path")
        program = "/usr/bin/" + argv[0]
        if not os.path.isfile(program) or not os.access(program, os.X_OK):
            raise ValueError("%s is not in the box image" % argv[0])
        cwd = "/work" if not req.get("cwd") else os.path.join("/work", *relative(req["cwd"]))
        if not os.path.isdir(cwd):
            raise ValueError("cwd does not exist in the box")
        timeout_ms = limit(req, "timeoutMs", EXEC_LIMITS)
        output_bytes = limit(req, "outputBytes", EXEC_LIMITS)
        out_r, out_w = os.pipe()
        err_r, err_w = os.pipe()
        pid = os.fork()
        if pid == 0:
            try:
                os.setsid()
                null = os.open("/dev/null", os.O_RDONLY)
                os.dup2(null, 0)
                os.dup2(out_w, 1)
                os.dup2(err_w, 2)
                os.closerange(3, 1024)
                os.chdir(cwd)
                seconds = max(1, -(-timeout_ms // 1000))
                install_seccomp()  # last step before exec: fails closed
                os.execve("/usr/bin/setpriv", [
                    "setpriv", "--no-new-privs", "--inh-caps=-all", "--ambient-caps=-all", "--bounding-set=-all", "--",
                    "/usr/bin/prlimit", "--cpu=%d" % seconds, "--fsize=%d" % (self.cfg["diskMb"] * 1024 * 1024), "--nofile=256", "--core=0", "--",
                    "/usr/bin/timeout", "-s", "KILL", "%.3f" % (timeout_ms / 1000), program, *argv[1:],
                ], {"PATH": "/usr/bin", "HOME": "/work", "TMPDIR": "/tmp", "LANG": "C.UTF-8", "PYTHONDONTWRITEBYTECODE": "1"})
            except BaseException:
                os._exit(127)
        os.close(out_w)
        os.close(err_w)
        started = time.monotonic()
        self.current = {"id": req["id"], "pid": pid, "fds": {out_r: "stdout", err_r: "stderr"}, "started": started,
                        "deadline": started + timeout_ms / 1000 + 5, "limit": output_bytes, "sent": 0, "truncated": False,
                        "cancelled": False, "timeoutMs": timeout_ms}

    def kill_current(self):
        if self.current:
            try:
                os.killpg(self.current["pid"], signal.SIGKILL)
            except ProcessLookupError:
                pass

    def handle(self, req):
        op = req.get("op")
        if not isinstance(req.get("id", 0), int):
            raise ValueError("id must be an integer")
        if op in ("put", "exec", "snapshot"):
            # Kept in arrival order: a snapshot taken after an exec sees what that exec wrote.
            self.queue.append(req)
        elif op == "cancel":
            if self.current and self.current["id"] == req.get("id"):
                self.current["cancelled"] = True
                self.kill_current()
            else:
                self.queue = [q for q in self.queue if q.get("id") != req.get("id")]
        elif op == "stop":
            raise SystemExit(0)
        else:
            raise ValueError("unknown op")

    def read_requests(self):
        chunk = os.read(0, 1 << 20)
        if not chunk:
            raise SystemExit(0)  # the Host side closed: the box ends with everything in it
        self.inbox += chunk
        if len(self.inbox) > 96 * 1024 * 1024:
            raise SystemExit(3)
        while b"\n" in self.inbox:
            line, self.inbox = self.inbox.split(b"\n", 1)
            if not line.strip():
                continue
            req = {}
            try:
                req = json.loads(line)
                if not isinstance(req, dict):
                    raise ValueError("request must be an object")
                self.handle(req)
            except (ValueError, OSError, base64.binascii.Error) as e:
                emit({"op": "error", "id": req.get("id") if isinstance(req, dict) else None, "error": str(e)[:300]})

    def pump_output(self, fd):
        cur = self.current
        chunk = os.read(fd, 65536)
        if not chunk:
            os.close(fd)
            del cur["fds"][fd]
            return
        room = cur["limit"] - cur["sent"]
        if room > 0:
            part = chunk[:room]
            cur["sent"] += len(part)
            emit({"op": "output", "id": cur["id"], "stream": cur["fds"][fd], "data": part.decode("utf-8", "replace")})
        if len(chunk) > room and not cur["truncated"]:
            cur["truncated"] = True
            self.kill_current()

    def reap(self):
        while True:
            try:
                pid, status = os.waitpid(-1, os.WNOHANG)
            except ChildProcessError:
                return
            if pid == 0:
                return
            cur = self.current
            if cur and pid == cur["pid"]:
                cur["status"] = status

    def finish_if_done(self):
        cur = self.current
        if not cur or cur["fds"] or "status" not in cur:
            return
        # Background processes the command left behind end with it.
        try:
            os.killpg(cur["pid"], signal.SIGKILL)
        except ProcessLookupError:
            pass
        status = cur["status"]
        code = os.waitstatus_to_exitcode(status)
        duration = int((time.monotonic() - cur["started"]) * 1000)
        killed = code in (137, -9)
        emit({"op": "exit", "id": cur["id"], "exitCode": code if code >= 0 else None, "signal": -code if code < 0 else (code - 128 if code > 128 else None),
              "timedOut": killed and not cur["truncated"] and not cur["cancelled"] and duration >= cur["timeoutMs"],
              "cancelled": cur["cancelled"], "outputTruncated": cur["truncated"], "durationMs": duration})
        self.current = None

    def loop(self):
        emit({"op": "ready", "backend": BACKEND, "limits": {k: self.cfg[k] for k in LIMITS}})
        while True:
            while not self.current and self.queue:
                req = self.queue.pop(0)
                try:
                    {"put": self.put, "snapshot": self.snapshot, "exec": self.start}[req["op"]](req)
                except (ValueError, OSError, base64.binascii.Error) as e:
                    emit({"op": "error", "id": req.get("id"), "error": str(e)[:300]})
            fds = [0] + (list(self.current["fds"]) if self.current else [])
            ready, _, _ = select.select(fds, [], [], 0.25)
            for fd in ready:
                if fd == 0:
                    self.read_requests()
                elif self.current and fd in self.current["fds"]:
                    self.pump_output(fd)
            self.reap()
            if self.current and time.monotonic() > self.current["deadline"]:
                self.kill_current()
            self.finish_if_done()


def inner(base, config_path):
    with open(config_path) as f:
        cfg = json.load(f)
    build_root(base, cfg)
    try:
        Supervisor(cfg).loop()
    except SystemExit:
        pass
    # pid 1 leaving ends every process in the namespace.


def box_config(argv_json):
    req = json.loads(argv_json)
    if not isinstance(req, dict) or set(req) - set(LIMITS):
        raise ValueError("invalid box config")
    return {k: limit(req, k, LIMITS) for k in LIMITS}


def windows_drive_mounts(mounts="/proc/self/mounts"):
    """Mount points of Windows drives (/mnt/<letter> and below). An empty /mnt/c folder that WSL left from the first
    boot (automount was still on then) is not a mount, and /mnt/wsl is WSL's own tmpfs, not a drive."""
    try:
        with open(mounts) as f:
            points = [line.split()[1] for line in f if len(line.split()) >= 2]
    except OSError:
        return ["(mount table unreadable)"]
    return [p for p in points if re.match(r"^/mnt/[A-Za-z](/|$)", p)]


def windows_interop():
    return os.path.exists("/proc/sys/fs/binfmt_misc/WSLInterop") or os.path.exists("/proc/sys/fs/binfmt_misc/WSLInterop-late")


def outer(config_json):
    """Runs in the distro as the 'bunny' user. Starts the box's systemd scope and namespaces; stdin/stdout pass through."""
    try:
        cfg = box_config(config_json)
    except (ValueError, json.JSONDecodeError) as e:
        emit({"op": "fatal", "error": str(e)[:300]})
        sys.exit(2)
    if windows_drive_mounts() or windows_interop():
        emit({"op": "fatal", "error": "this distro still mounts Windows drives or runs Windows programs; re-run the Bunny sandbox distro setup"})
        sys.exit(2)
    base = tempfile.mkdtemp(prefix="bunny-box-")
    unit = "bunny-box-" + uuid.uuid4().hex[:16]
    code = 1
    try:
        config = os.path.join(base, "config.json")
        with open(config, "w") as f:
            json.dump(cfg, f)
        cmd = ["systemd-run", "--user", "--scope", "--quiet", "--collect", "--unit", unit,
               "-p", "MemoryMax=%dM" % cfg["memoryMb"], "-p", "MemorySwapMax=0", "-p", "TasksMax=%d" % (cfg["pids"] + 8), "--",
               "unshare", "--user", "--map-root-user", "--mount", "--pid", "--net", "--ipc", "--uts", "--cgroup", "--fork", "--kill-child", "--",
               "/usr/bin/python3", "-I", os.path.abspath(__file__), "--inner", base, config]
        code = subprocess.call(cmd)
    finally:
        subprocess.run(["systemctl", "--user", "kill", "--signal=SIGKILL", unit + ".scope"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        shutil.rmtree(base, ignore_errors=True)
    emit({"op": "closed", "unit": unit, "code": code, "workspaceRemoved": not os.path.exists(base)})


def probe():
    checks = {}
    for tool in ("systemd-run", "unshare", "setpriv", "prlimit", "timeout", "mount"):
        checks[tool] = shutil.which(tool) is not None
    try:
        r = subprocess.run(["unshare", "--user", "--map-root-user", "--mount", "--pid", "--net", "--fork", "true"], capture_output=True, timeout=10)
        checks["userns"] = r.returncode == 0
    except Exception:
        checks["userns"] = False
    try:
        r = subprocess.run(["systemd-run", "--user", "--scope", "--quiet", "--collect", "-p", "MemoryMax=64M", "-p", "TasksMax=8", "--",
                            "sh", "-c", "cat /sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)/memory.max /sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)/pids.max"],
                           capture_output=True, text=True, timeout=15)
        checks["cgroupLimits"] = r.stdout.split() == ["67108864", "8"]
    except Exception:
        checks["cgroupLimits"] = False
    checks["arch"] = os.uname().machine == "x86_64"
    # The dedicated distro's own walls: no Windows drives, no Windows interop, no Windows PATH.
    checks["noAutomount"] = not windows_drive_mounts()
    checks["noInterop"] = not windows_interop()
    checks["noWindowsPath"] = "/mnt/" not in os.environ.get("PATH", "")
    try:
        r = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), "--seccomp-selftest"], capture_output=True, text=True, timeout=10)
        checks["seccomp"] = r.stdout.strip() == "seccomp-ok"
    except Exception:
        checks["seccomp"] = False
    emit({"op": "probe", "ok": all(checks.values()), "checks": checks, "kernel": os.uname().release, "backend": BACKEND})


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--inner":
        inner(sys.argv[2], sys.argv[3])
    elif sys.argv[1:] == ["--probe"]:
        probe()
    elif sys.argv[1:] == ["--seccomp-selftest"]:
        install_seccomp()
        try:
            os.unshare(os.CLONE_NEWUSER)
        except PermissionError:
            print("seccomp-ok")
    elif len(sys.argv) == 3 and sys.argv[1] == "--box":
        outer(sys.argv[2])
    else:
        emit({"op": "fatal", "error": "usage: --box <config-json> | --probe"})
        sys.exit(2)
