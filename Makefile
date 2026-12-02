CC ?= gcc
CFLAGS ?= -O2 -Wall -Wextra

.PHONY: all test clean phase0 web-test sim-test

all: proto/world

proto/world: proto/world.c
	$(CC) $(CFLAGS) -o $@ $<

test: proto/world
	bash proto/test.sh

clean:
	rm -f proto/world

# Static aarch64 binary for Unkernel (build on an aarch64 machine)
build/world-aarch64: proto/world.c
	mkdir -p build && $(CC) $(CFLAGS) -static -o $@ $<

phase0: build/world-aarch64
	node --experimental-wasm-jspi phase0/run.mjs

web-test:
	node --test web/model.test.js

# Simulation of the carrier protocol (phase 2)
sim-test:
	node --test sim/sim.test.js
	node sim/run.js
