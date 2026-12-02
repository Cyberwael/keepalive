# keepalive — prototype v0 of the organism engine

> A Linux world that lives only while someone keeps it alive.

This prototype runs on a regular Linux, without Unkernel. It validates the world's "physics" before bringing it to the browser.

## What it does

- Each organism is **a real Linux process** that runs a 32-byte genome. One byte is one instruction, and every byte is valid.
- The genome can make **raw system calls**: the number and the arguments come from registers, so they mutate.
- The `LOAD` instruction reads memory through a raw pointer. A mutated address causes a **segfault, and the kernel kills the organism**.
- Reproduction goes through **`fork()`**, with a copy of the genome and about one mutation per 150 bytes copied.
- The world sets a **capacity**: beyond it, `fork` is refused. A **reaper** kills the oldest to make room.
- **Prototype safeguard:** a seccomp filter only allows harmless system calls. The others return `EPERM`. In Unkernel, the list can be widened, since everything stays inside the browser sandbox.

## Instruction set

`op = byte & 15`, `r = (byte >> 4) & 3`, `x = byte >> 4`

| op | Instruction | Effect |
|---|---|---|
| 0, 15 | NOP | nothing |
| 1 / 2 | INC r / DEC r | ±1 |
| 3 | ZERO r | r = 0 |
| 4 | SHL r | r <<= 1 |
| 5 | MOV r | r = r0 |
| 6 | ADD r | r0 += r |
| 7 | SKIPZ r | skip the next instruction if r = 0 |
| 8 | JMPB x | jump back x + 2 |
| 9 | SYSCALL | r0 = syscall(r0 % 512, r1, r2, r3) |
| 10 | LOAD r | r = *(byte*)r1 (may segfault) |
| 11 | ADDR r | r = address of its own genome (or of its stomach, see `proto/world.c`) |
| 12 | FORK | reproduce with mutations |
| 13 | DUP r | r1 = r |
| 14 | NOT r | r = ~r |

## Usage

```sh
gcc -O2 -o world world.c
./world 30 100   # 30 seconds, capacity 100
```

## First trial (30 s, capacity 100, 2 cores)

- 1,305 births, 1,207 deaths by the reaper, 7 deaths by segfault, 1 by illegal instruction.
- More than 2 million raw system calls attempted by mutants, of which 3 succeeded: most mutated numbers are refused.
- 39 distinct species at the end. One mutant copied the FORK instruction into its loop (`0x6c` at position 3) and reproduces twice per cycle: a first real adaptation.

## Known limitations (at the time of the first trial)

- Reproduction is provided by an instruction, not evolved through self-copying as in Tierra. The only selection pressure is therefore reproduction speed.
- There was no resource to win yet (food, territory). An economy is needed for varied strategies to emerge. (Food has since been added: see `FOOD_FD` and `KA_FOOD`.)
- Most "species" are neutral variants: mutations in the part of the genome that is never executed.

## Event log (`KA_EVENTS=1`)

With `KA_EVENTS=1`, the world also writes `EV ` lines to its standard output, each followed by a JSON object on one line. Readers should ignore any other line.

| Event | When | Example |
|---|---|---|
| `birth` | on every birth seen | `EV {"e":"birth","t":24,"id":1,"p":0,"sp":"6161acd3"}` |
| `death` | on every death detected | `EV {"e":"death","t":2244,"id":163,"cause":"segv","age":1}` |
| `census` | every second (`n` = total number of species, the list gives at most 12; 4th field = food eaten by the species since the previous census) | `EV {"e":"census","t":1001,"alive":45,"n":3,"species":[["cae64d81",38,"03131111112b333134343434090cd8",992],…]}` |
| `god` | on every visitor intervention (`KA_GOD_FILE`) | `EV {"e":"god","t":3010,"act":"meteor"}` |
| `world` | every second | `EV {"e":"world","t":1001,"cap":50,"food_in":3040,"eaten":3040,"births":84,"syscalls":4007375}` |

- `t`: milliseconds since the world began. `id`, `p`: identifiers of the organism and of its parent (0 for the ancestor).
- `sp`: the parent's species at the time of birth (8-hex-digit hash), since the child's genome has not been executed yet.
- `cause`: `segv`, `ill`, `reaped` (reaper), `meteor` or `other`. `age`: instructions executed.
- `species`: up to 12 species, sorted by decreasing count, each `[hash, count, executed genome in hex, food eaten]`. Only organisms that have executed at least 64 instructions are counted.
- At most 200 `birth` + `death` events per second; the surplus is counted in the `dropped` field of the next `world` event.

## Variable-length genomes, seasons and novelty (E.1)

- **Variable length:** each genome is 8 to 64 bytes long and loops over its own length. At each birth, in addition to substitutions (1 per ~150 bytes), there is a segment duplication (1 to 8 bytes, about 1 birth in 40) and a segment deletion (same rate). The ancestor is 32 bytes long; `-g HEX` sets the length to that of the hex string (at least 8, padded with NOPs).
- **Species:** the hash takes into account the length and the executed positions.
- **Seasons (`KA_SEASON_SECS=N`, off by default):** every N seconds, the physics changes, in a cycle: `abondance` (plenty: food ×3), `famine` (food ÷3), `cherte` (hard times: reproduction costs twice as much), `mutagene` (mutagenic: mutations ×5). Each season replaces the previous one. The season names are protocol identifiers; the page maps them to English labels. The world writes `SEASON <name>` and, with `KA_EVENTS=1`, `EV {"e":"season","t":ms,"name":"<name>"}`.
- **Novelty:** the world remembers the species it has already seen (up to ~49,000) and counts those that had never existed before. `novel=` field in `STATS` and `"novel"` in the `world` event.
- **`STATS` adds:** `novel=`, `len_min=`, `len_max=` (lengths of the living genomes at the end).

- **Visitor interventions (`KA_GOD_FILE=/path`, off by default):** on each tick (20 ms), the world reads this file and then empties it. `meteor` kills 80% of the creatures at random (deaths with cause `meteor`), `feast` multiplies food by 5 for 10 s, `famine` divides it by 5 for 10 s. The world writes `GOD <act>` and, with `KA_EVENTS=1`, `EV {"e":"god",…}`. In live mode, the page writes to the guest's `/tmp/god` with `vm.exec`.

## Bug hunting (S.1)
- `KA_SYSLOG=1`: the world tracks (call, result class) pairs and keeps the last 4,096 raw calls in a shared ring buffer. It writes `SCN nr=… cls=…` for each new pair, `SC <seq> id=… nr=… a1=… a2=… a3=… ret=…` for the latest calls (64 per second, 256 at the end), and `HUNT pairs=… novelty_bonus=…` at the end. Result class: 0 = zero, 1 = positive, 1+errno for an error.
- `KA_NOVELTY=1` (hunter mode): a never-seen pair earns the organism 64 energy; opcode 15 becomes `LDB r` (loads the next genome byte into r), to target a syscall number directly.
- Without these variables, nothing changes.
