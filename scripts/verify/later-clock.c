// The wall clock LATER_CLOCK_SECONDS ahead, for a program started with this library in LD_PRELOAD (later-clock.ts).
// Timers, sleeps and the monotonic clock stay real. It is built without a C library of its own and takes these few
// functions from the program's, so the same file loads under glibc (node, the browser) and musl (the database image).
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdlib.h>
#include <sys/time.h>
#include <time.h>

static long ahead(void) {
  static long known = -1;
  if (known < 0) {
    long seconds = 0;
    const char *digit = getenv("LATER_CLOCK_SECONDS");
    // By hand: glibc's headers turn atol into a function that musl does not have.
    for (; digit && *digit >= '0' && *digit <= '9'; digit++) seconds = seconds * 10 + (*digit - '0');
    known = seconds;
  }
  return known;
}

int clock_gettime(clockid_t id, struct timespec *at) {
  static int (*real)(clockid_t, struct timespec *);
  if (!real) real = dlsym(RTLD_NEXT, "clock_gettime");
  int result = real(id, at);
  if (!result && (id == CLOCK_REALTIME || id == CLOCK_REALTIME_COARSE)) at->tv_sec += ahead();
  return result;
}

int gettimeofday(struct timeval *restrict at, void *restrict zone) {
  static int (*real)(struct timeval *, void *);
  if (!real) real = dlsym(RTLD_NEXT, "gettimeofday");
  int result = real(at, zone);
  if (!result) at->tv_sec += ahead();
  return result;
}

time_t time(time_t *out) {
  struct timespec at;
  clock_gettime(CLOCK_REALTIME, &at);
  if (out) *out = at.tv_sec;
  return at.tv_sec;
}
