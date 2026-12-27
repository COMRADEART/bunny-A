/* macOS (Darwin arm64/x64), Node-API v8. Pure C11 + POSIX + Apple libproc.
 * Implements the exact same owned-process contract as native/bunny-owned-process.c:
 * launch, inspect, close, terminate, terminateVerified, write, endInput.
 */
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <pthread.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/proc.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
typedef void (*napi_finalize)(napi_env, void *, void *);

/* Resolved dynamically from the running Node process via -undefined dynamic_lookup */
extern int napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern int napi_get_value_string_utf8(napi_env, napi_value, char *, size_t, size_t *);
extern int napi_get_value_external(napi_env, napi_value, void **);
extern int napi_create_external(napi_env, void *, napi_finalize, void *, napi_value *);
extern int napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
extern int napi_set_named_property(napi_env, napi_value, const char *, napi_value);
extern int napi_create_object(napi_env, napi_value *);
extern int napi_create_array(napi_env, napi_value *);
extern int napi_set_element(napi_env, napi_value, uint32_t, napi_value);
extern int napi_create_double(napi_env, double, napi_value *);
extern int napi_create_string_utf8(napi_env, const char *, size_t, napi_value *);
extern int napi_get_null(napi_env, napi_value *);
extern int napi_throw_error(napi_env, const char *, const char *);
extern int napi_add_env_cleanup_hook(napi_env, void (*)(void *), void *);
extern int napi_is_buffer(napi_env, napi_value, bool *);
extern int napi_get_buffer_info(napi_env, napi_value, void **, size_t *);
extern int napi_get_value_bool(napi_env, napi_value, bool *);

#define BUNNY_MAX_INPUT (64u * 1024u * 1024u)
#define MAX_INTERACTIVE_INPUT (512u * 1024u)
#define KILL_ON_CLOSE_LIMIT_FLAG 0x2000

typedef struct InputPayload {
  int fd;
  char *data;
  size_t size;
} InputPayload;

typedef struct Group {
  pid_t pid;
  pid_t pgid;
  double createdAt;
  bool active;
  bool exited;
  int exitCode;
  int inputFd;
  size_t inputWritten;
  bool hasWriter;
  pthread_t writer;
  uint32_t totalSeen;
  uint32_t totalTerminated;
  napi_env env;
  struct Group *next;
} Group;

static Group *groups = NULL;

static uint64_t monotonic_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)ts.tv_nsec / 1000000ULL;
}

static napi_value fail(napi_env env, const char *stage, int err) {
  char message[256];
  snprintf(message, sizeof(message), "macOS ownership failed closed at %s (errno %d: %s).", stage, err, strerror(err));
  napi_throw_error(env, "BUNNY_JOB_FAILED", message);
  return NULL;
}

static double proc_created_ms(pid_t pid) {
  struct proc_bsdinfo info;
  int ret = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, (int)sizeof(info));
  if (ret != (int)sizeof(info)) return 0.0;
  return (double)info.pbi_start_tvsec * 1000.0 + (double)info.pbi_start_tvusec / 1000.0;
}

static bool is_live_member(pid_t pid, pid_t pgid, struct proc_bsdinfo *out_info) {
  struct proc_bsdinfo info;
  int ret = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, (int)sizeof(info));
  if (ret != (int)sizeof(info)) return false;
  if ((pid_t)info.pbi_pgid != pgid) return false;
  if (info.pbi_status == SZOMB) return false;
  if (out_info) *out_info = info;
  return true;
}

static void reap_root_nonblocking(Group *g) {
  if (!g || g->exited || g->pid <= 0) return;
  int status = 0;
  pid_t r = waitpid(g->pid, &status, WNOHANG);
  if (r == g->pid) {
    g->exited = true;
    if (WIFEXITED(status)) g->exitCode = WEXITSTATUS(status);
    else if (WIFSIGNALED(status)) g->exitCode = 128 + WTERMSIG(status);
    else g->exitCode = 1;
  } else if (r < 0 && errno == ECHILD) {
    g->exited = true;
    g->exitCode = 0;
  }
}

static uint32_t count_active_pgrp(Group *g) {
  reap_root_nonblocking(g);
  if (g->pgid <= 0) return 0;
  int bytes = proc_listpids(PROC_PGRP_ONLY, (uint32_t)g->pgid, NULL, 0);
  if (bytes <= 0) bytes = 64 * (int)sizeof(pid_t);
  size_t cap = (size_t)bytes / sizeof(pid_t) + 32;
  pid_t *pids = calloc(cap, sizeof(pid_t));
  if (!pids) return 0;
  int got = proc_listpids(PROC_PGRP_ONLY, (uint32_t)g->pgid, pids, (int)(cap * sizeof(pid_t)));
  uint32_t alive = 0;
  if (got > 0) {
    int count = got / (int)sizeof(pid_t);
    for (int i = 0; i < count; i++) {
      if (pids[i] <= 0) continue;
      if (is_live_member(pids[i], g->pgid, NULL)) alive++;
    }
  }
  free(pids);
  return alive;
}

static void *write_input_thread(void *arg) {
  InputPayload *p = (InputPayload *)arg;
  size_t off = 0;
  while (off < p->size) {
    ssize_t n = write(p->fd, p->data + off, p->size - off);
    if (n <= 0) {
      if (n < 0 && errno == EINTR) continue;
      break;
    }
    off += (size_t)n;
  }
  close(p->fd);
  free(p->data);
  free(p);
  return NULL;
}

static uint32_t terminate_group(Group *g, uint64_t wait_ms) {
  if (!g->active) return 0;
  if (g->pgid > 0) killpg(g->pgid, SIGKILL);
  if (g->pid > 0 && !g->exited) kill(g->pid, SIGKILL);
  uint64_t deadline = monotonic_ms() + wait_ms;
  uint32_t active = count_active_pgrp(g);
  while (active > 0 && monotonic_ms() < deadline) {
    usleep(2000);
    killpg(g->pgid, SIGKILL);
    active = count_active_pgrp(g);
  }
  if (active == 0 && !g->exited) reap_root_nonblocking(g);
  return active;
}

static uint32_t close_group(Group *g) {
  uint32_t active = 0;
  if (g->active) {
    active = terminate_group(g, 1500);
    g->active = false;
  }
  if (g->inputFd >= 0) {
    close(g->inputFd);
    g->inputFd = -1;
  }
  if (g->hasWriter) {
    pthread_join(g->writer, NULL);
    g->hasWriter = false;
  }
  return active;
}

static void finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  Group *g = (Group *)data;
  Group **entry = &groups;
  close_group(g);
  while (*entry && *entry != g) entry = &(*entry)->next;
  if (*entry) *entry = g->next;
  free(g);
}

static void cleanup(void *env) {
  for (Group *g = groups; g; g = g->next) {
    if (g->env == (napi_env)env) close_group(g);
  }
}

static char *read_utf8(napi_env env, napi_value value, size_t *out_len) {
  size_t n = 0;
  if (napi_get_value_string_utf8(env, value, NULL, 0, &n) != 0 || n > 1048576) return NULL;
  char *buf = calloc(n + 2, 1);
  if (!buf) return NULL;
  if (napi_get_value_string_utf8(env, value, buf, n + 1, &n) != 0) {
    free(buf);
    return NULL;
  }
  if (out_len) *out_len = n;
  return buf;
}

static Group *get_group_arg(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value value;
  void *ptr = NULL;
  if (napi_get_cb_info(env, info, &count, &value, NULL, NULL) != 0 || count != 1 ||
      napi_get_value_external(env, value, &ptr) != 0) {
    return NULL;
  }
  for (Group *g = groups; g; g = g->next) {
    if (g == ptr && g->env == env) return g;
  }
  return NULL;
}

static void set_num(napi_env env, napi_value obj, const char *key, double val) {
  napi_value v;
  napi_create_double(env, val, &v);
  napi_set_named_property(env, obj, key, v);
}

static char **split_nul_block(const char *block, size_t len, size_t *out_count) {
  /* Every string ends in NUL and one more NUL ends the block. The length decides where it ends, not the first empty
   * string: "" is a real argument (`--setting-sources ""`), and stopping there dropped the restrictions after it. */
  if (len < 2 || block[len - 1] != '\0' || block[len - 2] != '\0') return NULL;
  size_t end = len - 1, count = 0;
  if (end == 1) end = 0; /* no strings at all */
  for (size_t i = 0; i < end; i++) if (block[i] == '\0') count++;
  char **vec = calloc(count + 1, sizeof(char *));
  if (!vec) return NULL;
  const char *next = block;
  for (size_t idx = 0; idx < count; idx++) {
    vec[idx] = (char *)next;
    next += strlen(next) + 1;
  }
  if (out_count) *out_count = count;
  return vec;
}

static int connect_unix_socket(const char *path) {
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0) return -1;
  struct sockaddr_un addr;
  memset(&addr, 0, sizeof(addr));
  addr.sun_family = AF_UNIX;
  if (strlen(path) >= sizeof(addr.sun_path)) {
    close(fd);
    errno = ENAMETOOLONG;
    return -1;
  }
  strncpy(addr.sun_path, path, sizeof(addr.sun_path) - 1);
  if (connect(fd, (struct sockaddr *)&addr, (socklen_t)sizeof(addr)) != 0) {
    int saved = errno;
    close(fd);
    errno = saved;
    return -1;
  }
  return fd;
}

static void set_cloexec(int fd) {
  int flags = fcntl(fd, F_GETFD);
  if (flags >= 0) fcntl(fd, F_SETFD, flags | FD_CLOEXEC);
}

/* launch(file, nulArgv, cwd, nulEnv, outSock, errSock, input?) */
static napi_value launch(napi_env env, napi_callback_info info) {
  napi_value values[7], result = NULL;
  size_t count = 7, lens[6] = {0};
  char *s[6] = {0};
  char **argv = NULL, **envp = NULL;
  int out_fd = -1, err_fd = -1, in_pipe[2] = {-1, -1}, sync_pipe[2] = {-1, -1}, exec_pipe[2] = {-1, -1};
  InputPayload *payload = NULL;
  Group *g = NULL;
  const char *stage = "arguments";
  int err = EINVAL;

  if (napi_get_cb_info(env, info, &count, values, NULL, NULL) != 0 || (count != 6 && count != 7)) {
    return fail(env, stage, err);
  }
  for (int i = 0; i < 6; i++) {
    s[i] = read_utf8(env, values[i], &lens[i]);
    if (!s[i]) goto failed;
    if (i != 1 && i != 3 && strlen(s[i]) != lens[i]) goto failed;
  }
  if (!lens[0] || !lens[1] || !lens[2] || lens[3] < 2) goto failed;

  bool interactive = false;
  if (count == 7) {
    bool flag = false;
    stage = "input";
    if (napi_get_value_bool(env, values[6], &flag) == 0) {
      if (!flag) goto failed;
      interactive = true;
    }
  }
  if (count == 7 && !interactive) {
    bool isBuf = false;
    void *data = NULL;
    size_t size = 0;
    stage = "input buffer";
    if (napi_is_buffer(env, values[6], &isBuf) != 0 || !isBuf ||
        napi_get_buffer_info(env, values[6], &data, &size) != 0 || size > BUNNY_MAX_INPUT) {
      goto failed;
    }
    payload = calloc(1, sizeof(InputPayload));
    if (!payload) { err = ENOMEM; goto failed; }
    payload->data = malloc(size ? size : 1);
    if (!payload->data) { err = ENOMEM; goto failed; }
    if (size) memcpy(payload->data, data, size);
    payload->size = size;
  }

  size_t argc = 0, envc = 0;
  stage = "argv/env";
  argv = split_nul_block(s[1], lens[1], &argc);
  envp = split_nul_block(s[3], lens[3], &envc);
  if (!argv || argc == 0 || !envp) { err = EINVAL; goto failed; }

  stage = "stdio sockets";
  out_fd = connect_unix_socket(s[4]);
  if (out_fd < 0) { err = errno; goto failed; }
  err_fd = connect_unix_socket(s[5]);
  if (err_fd < 0) { err = errno; goto failed; }
  set_cloexec(out_fd);
  set_cloexec(err_fd);

  if (payload || interactive) {
    if (pipe(in_pipe) != 0) { err = errno; goto failed; }
    set_cloexec(in_pipe[0]);
    set_cloexec(in_pipe[1]);
  }
  if (pipe(sync_pipe) != 0) { err = errno; goto failed; }
  set_cloexec(sync_pipe[0]);
  set_cloexec(sync_pipe[1]);
  if (pipe(exec_pipe) != 0) { err = errno; goto failed; }
  set_cloexec(exec_pipe[0]);
  set_cloexec(exec_pipe[1]);

  stage = "fork";
  pid_t pid = fork();
  if (pid < 0) { err = errno; goto failed; }

  if (pid == 0) {
    /* Child process: establish its own process group before running anything */
    setpgid(0, 0);
    close(sync_pipe[1]);
    close(exec_pipe[0]);
    /* Wait until parent records pgid and releases us */
    char go = 0;
    ssize_t rn = read(sync_pipe[0], &go, 1);
    close(sync_pipe[0]);
    if (rn != 1 || go != 'G') _exit(126);

    if (chdir(s[2]) != 0) {
      int e = errno;
      (void)write(exec_pipe[1], &e, sizeof(e));
      _exit(127);
    }

    int in_fd = -1;
    if (in_pipe[0] >= 0) {
      close(in_pipe[1]);
      in_fd = in_pipe[0];
    } else {
      in_fd = open("/dev/null", O_RDONLY);
    }
    if (in_fd >= 0) {
      dup2(in_fd, STDIN_FILENO);
      if (in_fd > 2) close(in_fd);
    }
    dup2(out_fd, STDOUT_FILENO);
    dup2(err_fd, STDERR_FILENO);
    if (out_fd > 2) close(out_fd);
    if (err_fd > 2) close(err_fd);

    /* Reset signal dispositions for the child */
    signal(SIGPIPE, SIG_DFL);
    execve(s[0], argv, envp);
    int e = errno;
    (void)write(exec_pipe[1], &e, sizeof(e));
    _exit(127);
  }

  /* Parent */
  setpgid(pid, pid);
  close(out_fd); out_fd = -1;
  close(err_fd); err_fd = -1;
  close(sync_pipe[0]); sync_pipe[0] = -1;
  close(exec_pipe[1]); exec_pipe[1] = -1;
  if (in_pipe[0] >= 0) { close(in_pipe[0]); in_pipe[0] = -1; }

  g = calloc(1, sizeof(Group));
  if (!g) {
    killpg(pid, SIGKILL);
    kill(pid, SIGKILL);
    waitpid(pid, NULL, 0);
    err = ENOMEM;
    goto failed;
  }
  g->pid = pid;
  g->pgid = pid;
  g->createdAt = proc_created_ms(pid);
  g->active = true;
  g->exited = false;
  g->exitCode = 0;
  g->inputFd = -1;
  g->inputWritten = 0;
  g->hasWriter = false;
  g->totalSeen = 1;
  g->totalTerminated = 0;
  g->env = env;
  g->next = groups;
  groups = g;

  if (napi_create_external(env, g, finalize, NULL, &result) != 0) {
    finalize(env, g, NULL);
    g = NULL;
    result = NULL;
    err = ENOMEM;
    goto failed;
  }

  if (payload) {
    payload->fd = in_pipe[1];
    in_pipe[1] = -1;
    if (pthread_create(&g->writer, NULL, write_input_thread, payload) != 0) {
      err = errno;
      close(payload->fd);
      free(payload->data);
      free(payload);
      payload = NULL;
      close_group(g);
      result = NULL;
      goto failed;
    }
    g->hasWriter = true;
    payload = NULL;
  } else if (interactive) {
    g->inputFd = in_pipe[1];
    in_pipe[1] = -1;
  }

  /* Release child to execve */
  char go = 'G';
  (void)write(sync_pipe[1], &go, 1);
  close(sync_pipe[1]); sync_pipe[1] = -1;

  /* Check if execve failed (exec_pipe closes with EOF on successful execve) */
  int exec_err = 0;
  ssize_t er = read(exec_pipe[0], &exec_err, sizeof(exec_err));
  close(exec_pipe[0]); exec_pipe[0] = -1;
  if (er == (ssize_t)sizeof(exec_err) && exec_err != 0) {
    err = exec_err;
    stage = "execve";
    close_group(g);
    result = NULL;
    goto failed;
  }

  goto done;

failed:
  result = fail(env, stage, err);

done:
  if (out_fd >= 0) close(out_fd);
  if (err_fd >= 0) close(err_fd);
  if (in_pipe[0] >= 0) close(in_pipe[0]);
  if (in_pipe[1] >= 0) close(in_pipe[1]);
  if (sync_pipe[0] >= 0) close(sync_pipe[0]);
  if (sync_pipe[1] >= 0) close(sync_pipe[1]);
  if (exec_pipe[0] >= 0) close(exec_pipe[0]);
  if (exec_pipe[1] >= 0) close(exec_pipe[1]);
  if (payload) { free(payload->data); free(payload); }
  free(argv);
  free(envp);
  for (int i = 0; i < 6; i++) free(s[i]);
  return result;
}

static napi_value inspect(napi_env env, napi_callback_info info) {
  Group *g = get_group_arg(env, info);
  if (!g) return fail(env, "live group identity", EINVAL);

  reap_root_nonblocking(g);

  napi_value result, list;
  napi_create_object(env, &result);
  napi_create_array(env, &list);

  set_num(env, result, "launcherPid", (double)g->pid);
  set_num(env, result, "closed", g->active ? 0 : 1);
  if (!g->active) return result;

  set_num(env, result, "launcherCreatedAt", g->createdAt);
  if (g->exited) {
    set_num(env, result, "exitCode", (double)g->exitCode);
  } else {
    napi_value nil;
    napi_get_null(env, &nil);
    napi_set_named_property(env, result, "exitCode", nil);
  }
  set_num(env, result, "limitFlags", (double)KILL_ON_CLOSE_LIMIT_FLAG);

  uint32_t alive = 0;
  uint32_t unverified = 0;
  uint32_t idx = 0;

  int bytes = proc_listpids(PROC_PGRP_ONLY, (uint32_t)g->pgid, NULL, 0);
  if (bytes <= 0) bytes = 64 * (int)sizeof(pid_t);
  if (bytes > 0) {
    size_t cap = (size_t)bytes / sizeof(pid_t) + 32;
    pid_t *pids = calloc(cap, sizeof(pid_t));
    if (pids) {
      int got = proc_listpids(PROC_PGRP_ONLY, (uint32_t)g->pgid, pids, (int)(cap * sizeof(pid_t)));
      int count = got > 0 ? got / (int)sizeof(pid_t) : 0;
      for (int i = 0; i < count; i++) {
        pid_t pid = pids[i];
        if (pid <= 0) continue;
        struct proc_bsdinfo bsd;
        if (!is_live_member(pid, g->pgid, &bsd)) continue;
        alive++;
        napi_value row;
        napi_create_object(env, &row);
        set_num(env, row, "pid", (double)pid);
        double birth = (double)bsd.pbi_start_tvsec * 1000.0 + (double)bsd.pbi_start_tvusec / 1000.0;
        set_num(env, row, "createdAt", birth);
        char pathbuf[PROC_PIDPATHINFO_MAXSIZE];
        int plen = proc_pidpath(pid, pathbuf, sizeof(pathbuf));
        if (plen > 0) {
          napi_value pval;
          napi_create_string_utf8(env, pathbuf, (size_t)plen, &pval);
          napi_set_named_property(env, row, "file", pval);
        }
        napi_set_element(env, list, idx++, row);
      }
      free(pids);
    }
  }
  if (alive > g->totalSeen) g->totalSeen = alive;
  set_num(env, result, "activeProcesses", (double)alive);
  set_num(env, result, "totalProcesses", (double)g->totalSeen);
  set_num(env, result, "totalTerminatedProcesses", (double)g->totalTerminated);
  napi_set_named_property(env, result, "members", list);
  set_num(env, result, "unverifiedMembers", (double)unverified);
  return result;
}

static napi_value close_owned(napi_env env, napi_callback_info info) {
  Group *g = get_group_arg(env, info);
  if (!g) return fail(env, "live group identity", EINVAL);
  uint32_t active = close_group(g);
  napi_value result;
  napi_create_object(env, &result);
  set_num(env, result, "activeProcesses", (double)active);
  return result;
}

static napi_value terminate_owned(napi_env env, napi_callback_info info) {
  Group *g = get_group_arg(env, info);
  if (!g) return fail(env, "live group identity", EINVAL);
  if (!g->active) return fail(env, "closed group", EINVAL);
  uint32_t before = count_active_pgrp(g);
  uint32_t active = terminate_group(g, 0);
  if (before > active) g->totalTerminated += (before - active);
  napi_value result;
  napi_create_object(env, &result);
  set_num(env, result, "activeProcesses", (double)active);
  return result;
}

static napi_value write_input_owned(napi_env env, napi_callback_info info) {
  size_t count = 2;
  napi_value values[2];
  void *ptr = NULL, *data = NULL;
  size_t size = 0;
  bool isBuf = false;
  if (napi_get_cb_info(env, info, &count, values, NULL, NULL) != 0 || count != 2 ||
      napi_get_value_external(env, values[0], &ptr) != 0) {
    return fail(env, "input arguments", EINVAL);
  }
  Group *g = NULL;
  for (Group *row = groups; row; row = row->next) {
    if (row == ptr && row->env == env) g = row;
  }
  if (!g || !g->active || g->inputFd < 0) return fail(env, "interactive input", EBADF);
  if (napi_is_buffer(env, values[1], &isBuf) != 0 || !isBuf ||
      napi_get_buffer_info(env, values[1], &data, &size) != 0 ||
      size > MAX_INTERACTIVE_INPUT - g->inputWritten) {
    return fail(env, "interactive input budget", EINVAL);
  }
  size_t offset = 0;
  while (offset < size) {
    ssize_t n = write(g->inputFd, (const char *)data + offset, size - offset);
    if (n < 0) {
      if (errno == EINTR) continue;
      return fail(env, "interactive input write", errno);
    }
    if (n == 0) return fail(env, "interactive input write", EPIPE);
    g->inputWritten += (size_t)n;
    offset += (size_t)n;
  }
  napi_value result;
  napi_get_null(env, &result);
  return result;
}

static napi_value end_input_owned(napi_env env, napi_callback_info info) {
  Group *g = get_group_arg(env, info);
  if (!g) return fail(env, "live group identity", EINVAL);
  if (g->inputFd >= 0) {
    close(g->inputFd);
    g->inputFd = -1;
  }
  napi_value result;
  napi_get_null(env, &result);
  return result;
}

static napi_value terminate_verified(napi_env env, napi_callback_info info) {
  napi_value values[3], result = NULL;
  size_t count = 3;
  char *s[3] = {0};
  const char *stage = "process identity arguments";
  int err = EINVAL;

  if (napi_get_cb_info(env, info, &count, values, NULL, NULL) != 0 || count != 3) {
    return fail(env, stage, err);
  }
  for (int i = 0; i < 3; i++) {
    size_t len = 0;
    s[i] = read_utf8(env, values[i], &len);
    if (!s[i] || !len || strlen(s[i]) != len) goto done;
  }
  char *end = NULL;
  unsigned long pid_ul = strtoul(s[0], &end, 10);
  if (!pid_ul || *end || (pid_t)pid_ul == getpid()) goto done;
  double birth = strtod(s[1], &end);
  if (*end || birth <= 0 || birth > 9007199254740991.0) goto done;
  if (strchr(s[2], '/') || strchr(s[2], '\\')) goto done;

  pid_t pid = (pid_t)pid_ul;
  stage = "current process lifetime/image";
  double actual_birth = proc_created_ms(pid);
  if (actual_birth == 0.0 || actual_birth != birth) { err = ESRCH; goto done; }
  char pathbuf[PROC_PIDPATHINFO_MAXSIZE];
  int plen = proc_pidpath(pid, pathbuf, sizeof(pathbuf));
  if (plen <= 0) { err = ESRCH; goto done; }
  const char *base = strrchr(pathbuf, '/');
  base = base ? base + 1 : pathbuf;
  if (strcmp(base, s[2]) != 0) { err = EINVAL; goto done; }

  stage = "identity-verified termination";
  if (kill(pid, SIGKILL) != 0 && errno != ESRCH) { err = errno; goto done; }
  napi_get_null(env, &result);

done:
  for (int i = 0; i < 3; i++) free(s[i]);
  return result ? result : fail(env, stage, err);
}

__attribute__((visibility("default"))) int32_t node_api_module_get_api_version_v1(void) { return 8; }

__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  const char *names[] = {"launch", "inspect", "close", "terminate", "terminateVerified", "write", "endInput"};
  napi_callback callbacks[] = {launch, inspect, close_owned, terminate_owned, terminate_verified, write_input_owned, end_input_owned};
  for (int i = 0; i < 7; i++) {
    napi_value fn;
    napi_create_function(env, names[i], (size_t)-1, callbacks[i], NULL, &fn);
    napi_set_named_property(env, exports, names[i], fn);
  }
  napi_add_env_cleanup_hook(env, cleanup, env);
  return exports;
}
