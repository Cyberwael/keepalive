// keepalive — prototype v0 of the organism engine.
// Each organism is a real Linux process that runs a genome
// (1 byte = 1 instruction, every byte is valid). The genome can make
// raw system calls, read memory through a pointer (segfault = death)
// and reproduce with fork(), with mutations. The "world" process sets the
// carrying capacity and acts as the reaper (the oldest die first).
//
// Build: gcc -O2 -o world world.c
// Usage: ./world [seconds] [capacity]

#define _GNU_SOURCE
#include <errno.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <stddef.h>

#define GLEN 32          // length of the ancestor (bytes)
#define GMIN 8           // minimum genome length
#define GMAX 64          // maximum genome length (buffer size)
#define DUP_RATE 40      // 1 segment duplication per ~DUP_RATE births
#define DEL_RATE 40      // 1 segment deletion per ~DEL_RATE births
#define SLOTS 4096       // size of the shared registry
#define MUT_RATE 150     // 1 mutation per ~MUT_RATE bytes copied
#define FOOD_FD 3        // food arrives through this descriptor (a pipe)
#define FORK_COST 32     // energy needed to reproduce
#include <fcntl.h>

#define PAIR_NR 512      // possible syscall numbers (r0 % 512)
#define PAIR_CLS 136     // result classes: 0, positive, then -errno (1..133), other
#define RING_N 4096      // latest calls kept to replay a crash
#define NOVELTY_BONUS 64 // energy granted for a never-seen (call, result) pair
typedef struct { volatile uint64_t seq; uint32_t id; uint16_t nr; int64_t ret; uint64_t a1, a2, a3; } sc_rec_t;
static int res_class(long ret) { if (ret == 0) return 0; if (ret > 0) return 1; long e = -ret; return e <= 133 ? (int)(1 + e) : 135; }

enum { ALIVE = 1, DEAD_SEGV, DEAD_ILL, DEAD_REAPED, DEAD_EXIT, DEAD_OTHER, DEAD_METEOR };

typedef struct {
  volatile int pid;        // 0 = free
  volatile int state;
  uint64_t birth_ns;
  uint32_t id, parent;
  uint64_t instr;          // instructions executed (age in steps)
  uint64_t forks;
  uint64_t eaten;
  uint64_t eaten_seen;           // part of "eaten" already counted in the census (world side)
  volatile uint64_t exec_mask;  // genome positions actually executed
  uint32_t sp;                  // parent's species at the time of birth
  uint8_t clan;                 // arena clan (0 = none), passed on to descendants
  uint8_t glen;                 // genome length (GMIN..GMAX)
  uint8_t genome[GMAX];
} slot_t;

typedef struct {
  volatile int alive, cap;
  volatile uint32_t next_id;
  volatile uint64_t births, deaths[8], syscalls, syscall_ok, food_in, food_eaten, fork_starved;
  volatile int mut_rate, fork_cost;   // physics that seasons can change
  // Bug hunting (S.1): (call, result) pairs already seen, and a ring buffer
  // of the latest raw calls. Only active with KA_SYSLOG=1 or KA_NOVELTY=1.
  volatile int track, novelty;
  volatile uint64_t pairs_seen, novelty_bonus_paid;
  volatile uint8_t pairs[PAIR_NR * PAIR_CLS / 8];
  volatile uint64_t ring_head;
  sc_rec_t ring[RING_N];
  slot_t s[SLOTS];
} world_t;

static world_t *W;
static slot_t *me;
static uint64_t rng;

static uint64_t now_ns(void) {
  struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t);
  return (uint64_t)t.tv_sec * 1000000000ull + t.tv_nsec;
}
static uint32_t rnd(void) { rng ^= rng << 13; rng ^= rng >> 7; rng ^= rng << 17; return (uint32_t)rng; }

// Species = genome restricted to the executed positions (mutations in the
// never-executed part are neutral and do not make a new species).
// The genome length is part of the species.
static uint32_t ghash(const uint8_t *g, int len, uint64_t mask) {
  uint32_t h = 2166136261u ^ (uint32_t)mask ^ (uint32_t)(mask >> 32) ^ ((uint32_t)len << 24);
  for (int i = 0; i < len; i++) if (mask >> i & 1) { h ^= g[i]; h *= 16777619u; }
  return h;
}

// Death of an organism: the kernel killed it (segfault, illegal instruction).
static void on_fatal(int sig) {
  if (me) me->state = (sig == SIGSEGV || sig == SIGBUS) ? DEAD_SEGV : DEAD_ILL;
  _exit(128 + sig);
}

// Prototype safeguard (on a real Linux): only harmless system calls
// get through, the others return EPERM. In Unkernel, the list could be
// much wider since everything stays inside the browser.
#include <sys/resource.h>
static void sandbox(void) {
  setpriority(PRIO_PROCESS, 0, 15);
  static const int allow[] = {
    SYS_read, SYS_write, SYS_getpid, SYS_getppid, SYS_gettid, SYS_sched_yield,
    SYS_nanosleep, SYS_clock_gettime, SYS_getuid, SYS_uname, SYS_getrusage,
    SYS_brk, SYS_mmap, SYS_munmap, SYS_mprotect, SYS_madvise, SYS_getrandom,
    SYS_clone,
#ifdef SYS_fork
    SYS_fork,
#endif
    SYS_exit, SYS_exit_group, SYS_rt_sigreturn,
    SYS_rt_sigaction, SYS_rt_sigprocmask, SYS_set_robust_list, SYS_rseq,
  };
  int n = sizeof allow / sizeof *allow;
  struct sock_filter f[64]; int k = 0;
  f[k++] = (struct sock_filter)BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr));
  for (int i = 0; i < n; i++) {
    f[k++] = (struct sock_filter)BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, allow[i], 0, 1);
    f[k++] = (struct sock_filter)BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW);
  }
  f[k++] = (struct sock_filter)BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM);
  struct sock_fprog p = { .len = (unsigned short)k, .filter = f };
  prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
  if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &p)) {
    // Without a filter (kernel without seccomp), only continue if explicitly asked:
    // in Unkernel, everything stays inside the browser sandbox anyway.
    if (!getenv("KA_NO_SANDBOX_OK")) { perror("seccomp"); _exit(1); }
  }
}

static slot_t *claim_slot(void) {
  for (int i = 0; i < SLOTS; i++)
    if (__sync_bool_compare_and_swap(&W->s[i].pid, 0, -1)) return &W->s[i];
  return NULL;
}

// The genome runs here. Instruction set (byte b):
//   op = b & 15, r = (b >> 4) & 3 (register), x = b >> 4 (small immediate)
static void live(void) {
  uint64_t r[4] = {0};
  uint8_t *g = me->genome;
  static uint8_t stomach[64];        // buffer the organism can read its food into
  long energy = FORK_COST / 2;
  int len = me->glen;
  int ip = 0;                        // always in [0, len): the genome loops over its length
  for (;;) {
    me->exec_mask |= 1ull << ip;
    uint8_t b = g[ip]; ip = (ip + 1) % len;
    unsigned op = b & 15, ri = (b >> 4) & 3, x = b >> 4;
    me->instr++;
    switch (op) {
      case 0: break;                                   // NOP
      case 1: r[ri]++; break;                          // INC r
      case 2: r[ri]--; break;                          // DEC r
      case 3: r[ri] = 0; break;                        // ZERO r
      case 4: r[ri] <<= 1; break;                      // SHL r
      case 5: r[ri] = r[0]; break;                     // MOV r <- r0
      case 6: r[0] += r[ri]; break;                    // ADD r0 += r
      case 7: if (r[ri] == 0) ip = (ip + 1) % len; break; // SKIPZ r
      case 8: ip = ((ip - (int)(x + 2)) % len + len) % len; break; // JMPB x
      case 9: {                                        // raw SYSCALL
        __sync_fetch_and_add(&W->syscalls, 1);
        long nr = (long)(r[0] % 512);
        long ret = syscall(nr, r[1], r[2], r[3]);
        if (ret >= 0) __sync_fetch_and_add(&W->syscall_ok, 1);
        if (W->track) {
          int cls = res_class(ret); unsigned bit = (unsigned)nr * PAIR_CLS + cls;
          uint8_t m = (uint8_t)(1u << (bit & 7));
          if (!(__sync_fetch_and_or(&W->pairs[bit >> 3], m) & m)) {     // pair never seen in this world
            __sync_fetch_and_add(&W->pairs_seen, 1);
            if (W->novelty) { energy += NOVELTY_BONUS; __sync_fetch_and_add(&W->novelty_bonus_paid, 1); }
          }
          uint64_t k = __sync_fetch_and_add(&W->ring_head, 1);
          sc_rec_t *q = &W->ring[k % RING_N];
          q->seq = 0; q->id = me->id; q->nr = (uint16_t)nr; q->ret = ret; q->a1 = r[1]; q->a2 = r[2]; q->a3 = r[3]; q->seq = k + 1;
        }
        if (nr == SYS_read && r[1] == FOOD_FD && ret > 0) {   // it ate
          energy += ret; me->eaten += ret; __sync_fetch_and_add(&W->food_eaten, ret);
        }
        r[0] = (uint64_t)ret; break;
      }
      case 10: r[ri] = *(volatile uint8_t *)(uintptr_t)r[1]; break; // LOAD (may segfault)
      case 11: r[ri] = (b >> 6) ? (uint64_t)(uintptr_t)g : (uint64_t)(uintptr_t)stomach; break; // ADDR: stomach (r0..r2 if bits 6-7 = 0) or genome
      case 12: {                                       // FORK: reproduction with mutations
        int cost = W->fork_cost;
        if (energy < cost) { __sync_fetch_and_add(&W->fork_starved, 1); r[0] = 0; break; }
        int a, full = 0;                               // reserve a place without ever going over
        do { a = W->alive; if (a >= W->cap) { full = 1; break; } }
        while (!__sync_bool_compare_and_swap(&W->alive, a, a + 1));
        if (full) break;                               // world is full
        slot_t *c = claim_slot();
        if (!c) { __sync_fetch_and_sub(&W->alive, 1); break; }
        int cl = len, mr = W->mut_rate > 0 ? W->mut_rate : MUT_RATE;
        memcpy(c->genome, g, len);
        for (int i = 0; i < cl; i++)                   // substitutions
          if (rnd() % mr == 0) c->genome[i] = (uint8_t)rnd();
        if (rnd() % DUP_RATE == 0) {                   // segment duplication
          int sl = 1 + rnd() % 8, st = rnd() % cl;
          if (st + sl > cl) sl = cl - st;
          if (cl + sl <= GMAX) {
            memmove(c->genome + st + 2 * sl, c->genome + st + sl, cl - st - sl);
            memcpy(c->genome + st + sl, c->genome + st, sl);
            cl += sl;
          }
        }
        if (rnd() % DEL_RATE == 0) {                   // segment deletion
          int sl = 1 + rnd() % 8, st = rnd() % cl;
          if (st + sl > cl) sl = cl - st;
          if (cl - sl >= GMIN) {
            memmove(c->genome + st, c->genome + st + sl, cl - st - sl);
            cl -= sl;
          }
        }
        c->glen = (uint8_t)cl;
        c->clan = me->clan; c->parent = me->id; c->instr = 0; c->forks = 0; c->exec_mask = 0; c->eaten = 0; c->eaten_seen = 0;
        c->sp = ghash(g, len, me->exec_mask);
        c->id = __sync_add_and_fetch(&W->next_id, 1);
        pid_t p = fork();
        if (p < 0) { c->pid = 0; __sync_fetch_and_sub(&W->alive, 1); break; }
        energy -= cost;                           // the cost is paid, the child starts with half
        if (p == 0) {
          energy = FORK_COST / 2;
          me = c; rng ^= now_ns() ^ (uint64_t)getpid() << 20;
          c->birth_ns = now_ns(); c->state = ALIVE; c->pid = getpid();
          __sync_fetch_and_add(&W->births, 1);
          g = c->genome; len = c->glen; ip = 0; memset(r, 0, sizeof r);
        } else { me->forks++; r[0] = 1; }
        break;
      }
      case 13: r[1] = r[ri]; break;                    // DUP r1 <- r
      case 14: r[ri] = ~r[ri]; break;                  // NOT r
      case 15:                                         // NOP2; in hunter mode: LDB r <- next byte
        if (W->novelty) { r[ri] = g[ip]; ip = (ip + 1) % len; }
        break;
    }
  }
}

// ---- Event log (KA_EVENTS=1): "EV {json}" lines on stdout ----
#define EV_MAX_PER_SEC 200
static int ev_on;
static uint64_t ev_t0, ev_win_start, ev_dropped;
static int ev_win_count;
static uint32_t seen_id[SLOTS];          // last id announced for each registry slot

static uint64_t ev_ms(void) { return (now_ns() - ev_t0) / 1000000ull; }
static int ev_allow(void) {               // limits birth+death to EV_MAX_PER_SEC
  uint64_t t = ev_ms();
  if (t - ev_win_start >= 1000) { ev_win_start = t; ev_win_count = 0; }
  if (ev_win_count >= EV_MAX_PER_SEC) { ev_dropped++; return 0; }
  ev_win_count++; return 1;
}
static void ev_birth(slot_t *s) {
  if (ev_allow())
  { if (s->clan) printf("EV {\"e\":\"birth\",\"t\":%llu,\"id\":%u,\"p\":%u,\"sp\":\"%08x\",\"clan\":%u}\n",
      (unsigned long long)ev_ms(), s->id, s->parent, s->sp, s->clan);
    else printf("EV {\"e\":\"birth\",\"t\":%llu,\"id\":%u,\"p\":%u,\"sp\":\"%08x\"}\n",
      (unsigned long long)ev_ms(), s->id, s->parent, s->sp); }
}
static const char *cause_name(int st) {
  return st == DEAD_SEGV ? "segv" : st == DEAD_ILL ? "ill" : st == DEAD_REAPED ? "reaped" : st == DEAD_METEOR ? "meteor" : "other";
}
static void ev_death(slot_t *s, int st) {
  if (ev_allow())
    printf("EV {\"e\":\"death\",\"t\":%llu,\"id\":%u,\"cause\":\"%s\",\"age\":%llu}\n",
      (unsigned long long)ev_ms(), s->id, cause_name(st), (unsigned long long)s->instr);
}
// ---- Novelty: species never seen since the world began ----
#define SEEN_CAP 65536
static uint32_t seen_sp[SEEN_CAP];
static int seen_n;
static uint64_t novel_count;
static void novelty_scan(void) {
  for (int i = 0; i < SLOTS; i++) {
    slot_t *s = &W->s[i];
    if (s->pid <= 0 || s->state != ALIVE || s->instr < 64) continue;
    uint32_t h = ghash(s->genome, s->glen, s->exec_mask); if (!h) h = 1;
    if (seen_n >= SEEN_CAP * 3 / 4) return;          // table almost full: stop counting
    uint32_t k = h & (SEEN_CAP - 1);
    while (seen_sp[k] && seen_sp[k] != h) k = (k + 1) & (SEEN_CAP - 1);
    if (!seen_sp[k]) { seen_sp[k] = h; seen_n++; novel_count++; }
  }
}

// ---- Seasons (KA_SEASON_SECS=N): the physics changes in a cycle ----
static const char *season_names[] = { "abondance", "famine", "cherte", "mutagene" };

static void ev_census_world(void) {
  uint32_t hs[SLOTS]; int cnt[SLOTS], nh = 0, alive = 0; slot_t *rep[SLOTS];
  static uint64_t ate[SLOTS];                        // food eaten per species since the previous census
  for (int i = 0; i < SLOTS; i++) {
    slot_t *s = &W->s[i];
    if (s->pid <= 0 || s->state != ALIVE) continue;
    alive++;
    if (s->instr < 64) continue;                     // too young to be counted
    uint64_t e = s->eaten, d = e - s->eaten_seen; s->eaten_seen = e;
    uint32_t h = ghash(s->genome, s->glen, s->exec_mask); int j;
    for (j = 0; j < nh; j++) if (hs[j] == h) { cnt[j]++; ate[j] += d; break; }
    if (j == nh) { hs[nh] = h; cnt[nh] = 1; ate[nh] = d; rep[nh] = s; nh++; }
  }
  for (int k = 0; k < nh && k < 12; k++) {          // partial sort: the 12 largest species
    int b = k;
    for (int j = k + 1; j < nh; j++) if (cnt[j] > cnt[b]) b = j;
    int tc = cnt[k]; cnt[k] = cnt[b]; cnt[b] = tc;
    uint32_t th = hs[k]; hs[k] = hs[b]; hs[b] = th;
    slot_t *ts = rep[k]; rep[k] = rep[b]; rep[b] = ts;
    uint64_t ta = ate[k]; ate[k] = ate[b]; ate[b] = ta;
  }
  unsigned long long t = (unsigned long long)ev_ms();
  printf("EV {\"e\":\"census\",\"t\":%llu,\"alive\":%d,\"n\":%d,\"species\":[", t, alive, nh);
  for (int k = 0; k < nh && k < 12; k++) {
    printf("%s[\"%08x\",%d,\"", k ? "," : "", hs[k], cnt[k]);
    uint64_t m = rep[k]->exec_mask;
    for (int i = 0; i < rep[k]->glen; i++) if (m >> i & 1) printf("%02x", rep[k]->genome[i]);
    printf("\",%llu]", (unsigned long long)ate[k]);
  }
  printf("]}\n");
  printf("EV {\"e\":\"world\",\"t\":%llu,\"cap\":%d,\"food_in\":%llu,\"eaten\":%llu,\"births\":%llu,\"syscalls\":%llu",
    t, W->cap, (unsigned long long)W->food_in, (unsigned long long)W->food_eaten,
    (unsigned long long)W->births, (unsigned long long)W->syscalls);
  printf(",\"novel\":%llu", (unsigned long long)novel_count);
  if (ev_dropped) { printf(",\"dropped\":%llu", (unsigned long long)ev_dropped); ev_dropped = 0; }
  printf("}\n");
}

// Call log (KA_SYSLOG=1): new (call, result) pairs seen since the last dump,
// and the latest n raw calls, as "SC" lines. The log goes to standard output,
// so it reaches the host even if the kernel dies.
static uint64_t sc_last_dumped;
static uint8_t pairs_reported[PAIR_NR * PAIR_CLS / 8];
static void syslog_dump(int n) {
  for (unsigned i = 0; i < sizeof pairs_reported; i++) {
    uint8_t now = W->pairs[i], fresh = now & (uint8_t)~pairs_reported[i];
    if (!fresh) continue;
    pairs_reported[i] |= fresh;
    for (int b = 0; b < 8; b++) if (fresh >> b & 1) {
      unsigned bit = i * 8 + b;
      printf("SCN nr=%u cls=%u\n", bit / PAIR_CLS, bit % PAIR_CLS);
    }
  }
  uint64_t head = W->ring_head, from = head > (uint64_t)n ? head - n : 0;
  if (from < sc_last_dumped) from = sc_last_dumped;
  for (uint64_t k = from; k < head; k++) {
    sc_rec_t *q = &W->ring[k % RING_N];
    if (q->seq != k + 1) continue;                       // overwritten or being written
    printf("SC %llu id=%u nr=%u a1=%llx a2=%llx a3=%llx ret=%lld\n", (unsigned long long)k, q->id, q->nr,
      (unsigned long long)q->a1, (unsigned long long)q->a2, (unsigned long long)q->a3, (long long)q->ret);
  }
  sc_last_dumped = head;
  fflush(stdout);
}

int main(int argc, char **argv) {
  uint8_t custom[GMAX] = {0}; int has_custom = 0, custom_len = 0;
  if (argc > 2 && strcmp(argv[1], "-g") == 0) {      // -g HEX: forced starting genome
    const char *h = argv[2];
    for (int i = 0; i < GMAX && h[2*i] && h[2*i+1]; i++) { unsigned v; sscanf(h + 2*i, "%2x", &v); custom[i] = (uint8_t)v; custom_len = i + 1; }
    if (custom_len < GMIN) custom_len = GMIN;        // padded with NOPs
    has_custom = 1; argv += 2; argc -= 2;
  }
  int secs = argc > 1 ? atoi(argv[1]) : 20;
  int cap = argc > 2 ? atoi(argv[2]) : 100;
  W = mmap(NULL, sizeof *W, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  if (W == MAP_FAILED) { perror("mmap"); return 1; }
  memset(W, 0, sizeof *W);
  W->cap = cap; W->mut_rate = MUT_RATE; W->fork_cost = FORK_COST;
  prctl(PR_SET_CHILD_SUBREAPER, 1);   // the world adopts orphans

  // Ancestor: eats then reproduces, in a loop. System call numbers
  // depend on the architecture, so the ancestor does too.
#if defined(__x86_64__)
  //   r0 = 0 (read); r1 = 3 (food pipe); r2 = stomach; r3 = 16
  //   SYSCALL; FORK; JMPB 13 (back to the start)
  static const uint8_t ancestor[GLEN] = {
    0x03, 0x13, 0x11, 0x11, 0x11, 0x2b, 0x33, 0x31, 0x34, 0x34, 0x34, 0x34, 0x09, 0x0c, 0xd8 };
#elif defined(__aarch64__)
  //   r0 = 63 (read) via INC/SHL; r1 = 3; r2 = stomach; r3 = 16
  //   SYSCALL; FORK; then NOPs to the end: the genome loops back on its own
  static const uint8_t ancestor[GLEN] = {
    0x03, 0x01, 0x04, 0x01, 0x04, 0x01, 0x04, 0x01, 0x04, 0x01, 0x04, 0x01,
    0x13, 0x11, 0x11, 0x11, 0x2b, 0x33, 0x31, 0x34, 0x34, 0x34, 0x34, 0x09, 0x0c };
#else
#error "unsupported architecture: write an ancestor for it"
#endif
  const char *fr = getenv("KA_FOOD");                // food poured in per second
  long food_base = fr ? atol(fr) : 4000, food_rate = food_base;
  const char *god_file = getenv("KA_GOD_FILE");      // visitor interventions (live mode)
  long god_mult_num = 1, god_mult_den = 1; uint64_t god_until = 0;
  const char *ss = getenv("KA_SEASON_SECS");
  int season_secs = ss ? atoi(ss) : 0, season = -1;
  int pfd[2];
  if (pipe(pfd)) { perror("pipe"); return 1; }
  if (pfd[0] != FOOD_FD) { dup2(pfd[0], FOOD_FD); close(pfd[0]); }
  fcntl(FOOD_FD, F_SETFL, O_NONBLOCK);
  int food_w = pfd[1]; fcntl(food_w, F_SETFL, O_NONBLOCK);

  // Founders: the ancestor (default), the genome from -g, or, in arena mode,
  // the "clan HEX [count]" lines of the KA_SEED_FILE file (one camp per clan,
  // passed on to descendants; at the end, a CLANS line gives the headcount per camp).
  typedef struct { uint8_t g[GMAX]; int len, clan; } founder_t;
  static founder_t fz[SLOTS]; int nf = 0;
  const char *seed_file = getenv("KA_SEED_FILE");
  if (seed_file) {
    FILE *sf = fopen(seed_file, "r");
    if (!sf) { perror("KA_SEED_FILE"); return 1; }
    char line[512];
    while (fgets(line, sizeof line, sf)) {
      int clan = 0, count = 1; char hex[256] = {0};
      if (line[0] == '#' || sscanf(line, "%d %255s %d", &clan, hex, &count) < 2) continue;
      founder_t f = { .clan = clan };
      for (int i = 0; i < GMAX && hex[2*i] && hex[2*i+1]; i++) { unsigned v; sscanf(hex + 2*i, "%2x", &v); f.g[i] = (uint8_t)v; f.len = i + 1; }
      if (f.len < GMIN) f.len = GMIN;
      for (int k = 0; k < count && nf < cap && nf < SLOTS; k++) fz[nf++] = f;
    }
    fclose(sf);
    if (!nf) { fprintf(stderr, "KA_SEED_FILE: no founders\n"); return 1; }
  } else {
    memcpy(fz[0].g, has_custom ? custom : ancestor, has_custom ? custom_len : GLEN);
    fz[0].len = has_custom ? custom_len : GLEN; fz[0].clan = 0; nf = 1;
  }
  ev_on = getenv("KA_EVENTS") && atoi(getenv("KA_EVENTS")) == 1;
  int syslog_on = getenv("KA_SYSLOG") && atoi(getenv("KA_SYSLOG")) == 1;
  W->novelty = getenv("KA_NOVELTY") && atoi(getenv("KA_NOVELTY")) == 1;
  W->track = syslog_on || W->novelty;
  // Shuffled start order so that no camp gets the advantage of being born first
  // (the reaper kills the oldest).
  { uint64_t sh = now_ns() | 1;
    for (int i = nf - 1; i > 0; i--) { sh ^= sh << 13; sh ^= sh >> 7; sh ^= sh << 17; int j = (int)(sh % (uint64_t)(i + 1)); founder_t t = fz[i]; fz[i] = fz[j]; fz[j] = t; } }
  pid_t p = 0;
  for (int fi = 0; fi < nf; fi++) {
    slot_t *a = claim_slot();
    __sync_fetch_and_add(&W->alive, 1);
    memcpy(a->genome, fz[fi].g, fz[fi].len);
    a->glen = (uint8_t)fz[fi].len; a->clan = (uint8_t)fz[fi].clan;
    a->id = __sync_add_and_fetch(&W->next_id, 1);
    a->sp = ghash(a->genome, a->glen, ~0ull);
    pid_t q = fork();
    if (q == 0) {
      close(food_w);
      int dn = open("/dev/null", O_RDWR);                // organisms do not inherit the terminal
      dup2(dn, 0); dup2(dn, 1); dup2(dn, 2); if (dn > 2) close(dn);
      setpgid(0, fi == 0 ? 0 : p);      // all organisms in a single process group
      signal(SIGSEGV, on_fatal); signal(SIGBUS, on_fatal);
      signal(SIGILL, on_fatal); signal(SIGFPE, on_fatal);
      signal(SIGCHLD, SIG_IGN);
      me = a; rng = (now_ns() ^ ((uint64_t)getpid() << 20)) | 1;
      a->birth_ns = now_ns(); a->state = ALIVE; a->pid = getpid();
      __sync_fetch_and_add(&W->births, 1);
      sandbox();
      live();
    }
    if (fi == 0) { p = q; setpgid(q, q); } else setpgid(q, p);
  }

  uint64_t t0 = now_ns(), last = t0, last_ev = t0, last_nov = t0, last_season = t0, last_sc = t0;
  ev_t0 = t0;
  rng = t0 | 1;                                      // the world's randomness (meteorites)
  int peak = 0;
  printf("keepalive proto v0 — capacity %d, duration %ds\n", cap, secs);
  while (now_ns() - t0 < (uint64_t)secs * 1000000000ull) {
    while (waitpid(-1, NULL, WNOHANG) > 0) {}
    int alive = 0, no = 0;
    for (int i = 0; i < SLOTS; i++) {
      slot_t *s = &W->s[i];
      if (s->pid <= 0) continue;
      if (ev_on && seen_id[i] != s->id) { seen_id[i] = s->id; ev_birth(s); }   // birth seen
      if (s->state != ALIVE || kill(s->pid, 0) != 0) {    // death detected
        int st = s->state == ALIVE ? DEAD_OTHER : s->state;
        if (ev_on) ev_death(s, st);
        __sync_fetch_and_add(&W->deaths[st], 1);
        s->state = 0; s->pid = 0; __sync_fetch_and_sub(&W->alive, 1); continue;
      }
      alive++;
    }
    if (alive > peak) peak = alive;
    // Reaper: while the world is over capacity, the oldest dies.
    while (alive > cap * 9 / 10 && no < 64) {
      slot_t *o = NULL;
      for (int i = 0; i < SLOTS; i++) {
        slot_t *s = &W->s[i];
        if (s->pid > 0 && s->state == ALIVE && (!o || s->birth_ns < o->birth_ns)) o = s;
      }
      if (!o) break;
      o->state = DEAD_REAPED; kill(o->pid, SIGKILL); no++; alive--;
    }
    if (now_ns() - last > 2000000000ull) {
      last = now_ns();
      printf("t=%2llus alive=%3d births=%llu segfault=%llu illegal=%llu reaped=%llu syscalls=%llu (ok %llu)\n",
        (unsigned long long)((last - t0) / 1000000000ull), alive,
        (unsigned long long)W->births, (unsigned long long)W->deaths[DEAD_SEGV],
        (unsigned long long)W->deaths[DEAD_ILL], (unsigned long long)W->deaths[DEAD_REAPED],
        (unsigned long long)W->syscalls, (unsigned long long)W->syscall_ok);
      fflush(stdout);
    }
    if (now_ns() - last_nov >= 1000000000ull) { last_nov = now_ns(); novelty_scan(); }
    if (season_secs > 0 && now_ns() - last_season >= (uint64_t)season_secs * 1000000000ull) {
      last_season = now_ns(); season = (season + 1) % 4;
      food_rate = food_base; W->fork_cost = FORK_COST; W->mut_rate = MUT_RATE;   // back to normal
      if (season == 0) food_rate = food_base * 3;          // plenty (abondance)
      if (season == 1) food_rate = food_base / 3;          // famine
      if (season == 2) W->fork_cost = FORK_COST * 2;       // costly reproduction (cherte)
      if (season == 3) W->mut_rate = MUT_RATE / 5;         // mutagenic (mutagene): 5 times more mutations
      printf("SEASON %s\n", season_names[season]);
      if (ev_on) printf("EV {\"e\":\"season\",\"t\":%llu,\"name\":\"%s\"}\n", (unsigned long long)ev_ms(), season_names[season]);
      fflush(stdout);
    }
    if (god_file) {                                     // one line: meteor | feast | famine
      char cmd[32] = {0}; int fd = open(god_file, O_RDWR);
      if (fd >= 0) {
        ssize_t n = read(fd, cmd, sizeof cmd - 1);
        if (n > 0) { if (ftruncate(fd, 0)) {} }
        close(fd);
        if (n > 0) {
          const char *act = NULL;
          if (!strncmp(cmd, "meteor", 6)) {             // 80% of creatures die, at random
            act = "meteor";
            for (int i = 0; i < SLOTS; i++) {
              slot_t *s = &W->s[i];
              if (s->pid > 0 && s->state == ALIVE && rnd() % 5 != 0) { s->state = DEAD_METEOR; kill(s->pid, SIGKILL); }
            }
          } else if (!strncmp(cmd, "feast", 5)) { act = "feast"; god_mult_num = 5; god_mult_den = 1; god_until = now_ns() + 10000000000ull; }
          else if (!strncmp(cmd, "famine", 6)) { act = "famine"; god_mult_num = 1; god_mult_den = 5; god_until = now_ns() + 10000000000ull; }
          if (act) {
            printf("GOD %s\n", act);
            if (ev_on) printf("EV {\"e\":\"god\",\"t\":%llu,\"act\":\"%s\"}\n", (unsigned long long)ev_ms(), act);
            fflush(stdout);
          }
        }
      }
      if (god_until && now_ns() > god_until) { god_until = 0; god_mult_num = god_mult_den = 1; }
    }
    if (ev_on && now_ns() - last_ev >= 1000000000ull) { last_ev = now_ns(); ev_census_world(); }
    if (syslog_on && now_ns() - last_sc >= 1000000000ull) { last_sc = now_ns(); syslog_dump(64); }
    if (ev_on) fflush(stdout);
    { static char crumbs[4096]; long n = food_rate * god_mult_num / god_mult_den / 50;  // one pour every 20 ms
      while (n > 0) { ssize_t w = write(food_w, crumbs, n > 4096 ? 4096 : n); if (w <= 0) break; n -= w; W->food_in += w; } }
    usleep(20000);
  }

  // End: census of species (identical genomes), then extinction.
  uint32_t hs[SLOTS]; int cnt[SLOTS]; int nh = 0; int total = 0, len_min = GMAX, len_max = 0;
  slot_t *rep[SLOTS];
  novelty_scan();
  for (int i = 0; i < SLOTS; i++) {
    slot_t *s = &W->s[i];
    if (s->pid <= 0 || s->state != ALIVE) continue;
    total++;
    if (s->glen < len_min) len_min = s->glen;
    if (s->glen > len_max) len_max = s->glen;
    if (s->instr < 64) continue;                       // too young to be counted
    uint32_t h = ghash(s->genome, s->glen, s->exec_mask); int j;
    for (j = 0; j < nh; j++) if (hs[j] == h) { cnt[j]++; break; }
    if (j == nh) { hs[nh] = h; cnt[nh] = 1; rep[nh] = s; nh++; }
  }
  printf("\nPeak population: %d. Alive at the end: %d, distinct species: %d\n", peak, total, nh);
  for (int k = 0; k < 5 && k < nh; k++) {
    int best = k;
    for (int j = k + 1; j < nh; j++) if (cnt[j] > cnt[best]) best = j;
    int tc = cnt[k]; cnt[k] = cnt[best]; cnt[best] = tc;
    uint32_t th = hs[k]; hs[k] = hs[best]; hs[best] = th;
    slot_t *ts = rep[k]; rep[k] = rep[best]; rep[best] = ts;
    printf("  species %08x: %3d individuals, genome:", hs[k], cnt[k]);
    for (int i = 0; i < 8; i++) printf(" %02x", rep[k]->genome[i]);
    printf(" ...\n");
  }
  if (syslog_on) syslog_dump(RING_N < 256 ? RING_N : 256);
  if (W->track) printf("HUNT pairs=%llu novelty_bonus=%llu\n", (unsigned long long)W->pairs_seen, (unsigned long long)W->novelty_bonus_paid);
  if (seed_file) {                                   // final headcount per camp
    int cc[256] = {0};
    for (int i = 0; i < SLOTS; i++) { slot_t *s = &W->s[i]; if (s->pid > 0 && s->state == ALIVE) cc[s->clan]++; }
    printf("CLANS");
    for (int c = 0; c < 256; c++) if (cc[c]) printf(" %d=%d", c, cc[c]);
    printf("\n");
  }
  if (getenv("KA_TOP")) {                            // full genomes of the top 5 species
    for (int k = 0; k < 5 && k < nh; k++) {
      printf("TOP %08x %d ", hs[k], cnt[k]);
      for (int i = 0; i < rep[k]->glen; i++) printf("%02x", rep[k]->genome[i]);
      printf("\n");
    }
  }
  printf("STATS food_in=%llu eaten=%llu starved=%llu births=%llu segv=%llu ill=%llu reaped=%llu syscalls=%llu ok=%llu peak=%d alive=%d species=%d novel=%llu len_min=%d len_max=%d\n",
    (unsigned long long)W->food_in, (unsigned long long)W->food_eaten, (unsigned long long)W->fork_starved,
    (unsigned long long)W->births, (unsigned long long)W->deaths[DEAD_SEGV], (unsigned long long)W->deaths[DEAD_ILL],
    (unsigned long long)W->deaths[DEAD_REAPED], (unsigned long long)W->syscalls, (unsigned long long)W->syscall_ok,
    peak, total, nh, (unsigned long long)novel_count, total ? len_min : 0, len_max);
  fflush(stdout);
  W->cap = 0;                         // no more births possible
  kill(-p, SIGKILL);                  // extinction of the whole group
  for (int i = 0; i < 50 && waitpid(-1, NULL, 0) > 0; ) {}
  kill(-p, SIGKILL);
  return 0;
}
