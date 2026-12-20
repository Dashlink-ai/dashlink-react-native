//
// Phase 2 (G4): calling-convention trampolines for delegating to the native Dashlink iOS
// G4 API (DynamicLinks.createLink / setApiBaseUrl) that is looked up at runtime with dlsym.
//
// Swift instance methods receive `self` in a Swift context register (x20 on arm64,
// r13 on x86_64), which C / Objective-C callers cannot set. These trampolines move
// `self` into that register before jumping to the Swift function. arm64 (device and
// simulator) and x86_64 (Intel simulator) are supported.
//

#import <Foundation/Foundation.h>

#if defined(__arm64__)

__attribute__((naked)) void DashlinkRNCallSwiftMethod(const void *fn, const void *options, const void *closureFn,
                                                     const void *closureCtx, const void *self)
{
  __asm__ volatile(
      "stp x20, x30, [sp, #-16]!\n"
      "mov x20, x4\n"
      "mov x9, x0\n"
      "mov x0, x1\n"
      "mov x1, x2\n"
      "mov x2, x3\n"
      "blr x9\n"
      "ldp x20, x30, [sp], #16\n"
      "ret\n");
}

#elif defined(__x86_64__)

__attribute__((naked)) void DashlinkRNCallSwiftMethod(const void *fn, const void *options, const void *closureFn,
                                                     const void *closureCtx, const void *self)
{
  // SysV: fn=rdi, options=rsi, closureFn=rdx, closureCtx=rcx, self=r8
  // Swift: options=rdi, closureFn=rsi, closureCtx=rdx, self=r13
  __asm__ volatile(
      "pushq %r13\n"
      "movq %rdi, %rax\n"
      "movq %rsi, %rdi\n"
      "movq %rdx, %rsi\n"
      "movq %rcx, %rdx\n"
      "movq %r8, %r13\n"
      "callq *%rax\n"
      "popq %r13\n"
      "retq\n");
}

#else
// Unsupported architecture: G4 delegation reports unavailable.
void *DashlinkRNCallSwiftMethodUnsupported = NULL;
#endif
