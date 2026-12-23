// Counts malloc-family calls made by the calling thread between mc_begin() and mc_end().
// macOS only: loaded with DYLD_INSERT_LIBRARIES (see rt_alloc_check.sh).
#include <stdlib.h>

static __thread int t_on = 0;
static __thread long t_count = 0;

void mc_begin(void) { t_count = 0; t_on = 1; }
long mc_end(void) { t_on = 0; return t_count; }

static void *my_malloc(size_t n) { if (t_on) t_count++; return malloc(n); }
static void *my_calloc(size_t c, size_t n) { if (t_on) t_count++; return calloc(c, n); }
static void *my_realloc(void *p, size_t n) { if (t_on) t_count++; return realloc(p, n); }
static int my_posix_memalign(void **p, size_t a, size_t n) { if (t_on) t_count++; return posix_memalign(p, a, n); }

#define INTERPOSE(rep, orig) \
  __attribute__((used)) static struct { const void *r; const void *o; } _interpose_##orig \
  __attribute__((section("__DATA,__interpose"))) = { (const void *)(unsigned long)&rep, (const void *)(unsigned long)&orig }
INTERPOSE(my_malloc, malloc);
INTERPOSE(my_calloc, calloc);
INTERPOSE(my_realloc, realloc);
INTERPOSE(my_posix_memalign, posix_memalign);
