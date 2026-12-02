# keepalive

**A Linux world that lives only while someone keeps it alive.**

<p align="center"><a href="https://cyberwael.github.io/keepalive/web/"><img src="docs/demo.gif" alt="A keepalive world: species of real Linux processes competing for food, and the X-ray view of one genome" width="900"></a></p>

**[▶ Open a living world](https://cyberwael.github.io/keepalive/web/)**: the page boots a real Linux kernel in your tab and a new world is born there, in the "aquarium" view, with an X-ray view of genomes and raw syscalls one click away. Browsers that cannot run it get the replay of a real recorded world instead ([replay only](https://cyberwael.github.io/keepalive/web/?replay)).

A colony of digital organisms evolves inside a **real Linux kernel**, running in a browser tab.
Every organism is a real process: it is born with `fork()`, eats with `read()`, and dies of a segfault.
The goal: a world passed from browser to browser, that dies if everyone closes the tab.

> **Status: early experiment.** The organism engine works and has been tested inside a real Linux kernel running in WebAssembly. The browser page boots Linux and a living world in your own tab (about 6 MB to download, compressed, then about a second to boot on a desktop with recent Chrome or Edge); other browsers get a recorded replay. The "pass it on" network is **not built yet**. See [Roadmap](#roadmap).

## How it works

- **The kernel is real.** keepalive runs on [Unkernel](https://unkernel.dev/): Linux 7.3 compiled to a single WebAssembly module, with a real MMU. Programs on top are unmodified aarch64 binaries. Nothing is simulated: the scheduler, memory management and syscalls are Linux's own.
- **Organisms are processes.** Each one runs a 32-byte genome: one byte is one instruction, and every byte is valid. The world is a normal Linux process that watches them.
- **Linux is the physics.**

  | Biology | Linux |
  |---|---|
  | Reproduction | `fork()`, with copy errors (mutations) |
  | Food | bytes poured into a pipe, eaten with a raw `read(3, …)` |
  | Energy | reproducing costs 32 bytes of food |
  | Death | a segfault, an illegal instruction, or the reaper |
  | Carrying capacity | a shared counter; the reaper kills the oldest when the world is full |

- **Syscalls are raw.** A genome sets registers and calls `syscall(r0, r1, r2, r3)`. The syscall number and its arguments mutate. To eat, an organism must find the right syscall, the right file descriptor, and a valid buffer address. Most mutants get it wrong.

## What we have seen so far

Real numbers from our test logs, no extrapolation.

**Natively** (Linux aarch64 VM, 4 cores, 20 s):
- 100 organisms max: 2,536 births, about 12 million raw syscalls per second, 19 species.
- 400 organisms max: 4,161 births, 87 species, and the world stays responsive.

**Inside Unkernel** (Linux 7.3 in WebAssembly, under Node.js, 1 CPU):
- The kernel boots in about 180 ms.
- 93 organisms alive at once, 1.27 million raw syscalls per second.
- **A living world can be frozen and resurrected.** A world of about 96 organisms was snapshotted into a 40 MiB file, restored into a brand-new kernel, and kept on living. In one relay test, freezing took 0.9 s and resuming took 1.1 s.

**Evolution, already:**
- A mutant copied its `FORK` instruction into its own loop and started reproducing twice as fast.
- Another mutant discovered `write(1, …)` and dumped 1.3 MB into the terminal (organisms now get `/dev/null` for stdout).

## Run the engine natively

You need Linux (x86_64 or aarch64), `gcc` and `make`.

```sh
make test              # deterministic checks of the engine (segfault, seccomp, capacity, economy, clean shutdown)
proto/world 30 100     # a 30-second world with room for 100 organisms
```

Outside Unkernel, organisms run under a seccomp allowlist, in their own process group, with a capacity limit and a time limit. Raw syscalls with random numbers are not something to run unsandboxed on your own machine.

## Roadmap

- [x] **Phase 0: does it work in a real kernel?** Segfault deaths, crowds of ~100 organisms and freeze/resume of a living world, all validated inside Unkernel. Long-run stability is being tested by relaying the world from kernel to kernel.
- [x] **Phase 1: a world in a tab** *(done)*. A static page on GitHub Pages that boots the kernel and the world, with an "aquarium" view (creatures, generated species names, a chronicle of what happened) and an X-ray view (genomes, raw syscalls).
- [ ] **Phase 2: immortality** *(coming later)*. The world is handed from carrier to carrier with live snapshots, backup carriers, seeds anyone can resurrect, and a public register of carriers. Zero infrastructure: a static page, compute on visitors' machines.
- [ ] **Phase 3: the archipelago** *(coming later)*. Several worlds exchanging migrants.

## Credits

- [Unkernel](https://github.com/pithings/unkernel) by Pooya Parsa (pithings): the Linux kernel in WebAssembly that makes all of this possible.
- [Tierra](https://en.wikipedia.org/wiki/Tierra_(computer_simulation)) by Tom Ray: the original inspiration for digital evolution with a reaper.

## License

keepalive's own code is released under the [MIT License](LICENSE).

Unkernel is licensed **MIT and GPL-2.0-only** (its SDK is MIT; the Linux kernel inside it is GPL-2.0). This repository ships an unmodified copy of Unkernel's browser build in `web/vendor/unkernel/`, with its license texts; see [THIRD-PARTY.md](THIRD-PARTY.md) for the exact version and its source.
