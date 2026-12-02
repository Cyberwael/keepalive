#!/usr/bin/env bash
# Tests for the keepalive organism engine (native). Each test runs a short
# world and checks the STATS line. Exits non-zero if any test fails.
set -u
cd "$(dirname "$0")"
# Absolute path: only count OUR world processes, not those of other runs
# started in parallel on the same machine (this caused false failures).
W="$(pwd)/world"
pass=0; fail=0
# The test genomes make raw system calls: their numbers
# depend on the architecture.
case "$(uname -m)" in
  x86_64)  G_KILL=0104010401040104010409          # r0 = 62 (kill); kill(0, 0)
           G_WRITE=030113112b33313434343409a8 ;;  # r0 = 1 (write); write(1, stomach, 16)
  aarch64) G_KILL=01040404040404040109            # r0 = 129 (kill); kill(0, 0)
           G_WRITE=030104040404040413112b33313434343409 ;;  # r0 = 64 (write); write(1, stomach, 16)
  *) echo "unsupported architecture"; exit 1 ;;
esac

stat() { sed -n 's/.*STATS.* '"$1"'=\([0-9-]*\).*/\1/p' <<<"$2"; }
check() { # name, condition (bash arithmetic expression)
  if (( $2 )); then echo "  ok   $1"; pass=$((pass+1)); else echo "  FAIL $1  ($2)"; fail=$((fail+1)); fi
}
leftovers() { pgrep -f "^$W( |$)" >/dev/null && echo 1 || echo 0; }

echo "Test 1: a null pointer kills the organism with a segfault"
# ZERO r1 (0x13) ; LOAD r0 <- *r1 (0x0a)
out=$(timeout 20 "$W" -g 130a 2 10)
check "1 birth (the genome does not eat)"          "$(stat births "$out") == 1"
check "1 segfault death"   "$(stat segv "$out") == 1"
check "nobody left"       "$(stat alive "$out") == 0"

echo "Test 2: a forbidden system call is refused (seccomp), the organism survives"
# r0 = 62 (kill) via INC/SHL, r1 = r2 = 0 → kill(0, 0), harmless even without a filter
out=$(timeout 20 "$W" -g $G_KILL 2 10)
check "calls attempted"   "$(stat syscalls "$out") > 0"
check "none succeeded"    "$(stat ok "$out") == 0"
check "still alive"       "$(stat alive "$out") == 1"

echo "Test 3: the capacity is respected and the reaper does its job"
out=$(timeout 30 "$W" 6 50)
check "peak <= capacity"  "$(stat peak "$out") <= 50"
check "births > cap"      "$(stat births "$out") > 50"
check "reaped > 0"        "$(stat reaped "$out") > 0"

echo "Test 4: the economy — without food nobody reproduces, with food it becomes scarce"
out=$(KA_FOOD=0 timeout 20 "$W" 2 50)
check "famine: only 1 birth"        "$(stat births "$out") == 1"
out=$(KA_FOOD=3000 timeout 30 "$W" 5 50)
check "fed: births > cap"           "$(stat births "$out") > 50"
check "food almost exhausted"       "$(stat eaten "$out") * 10 >= $(stat food_in "$out") * 9"

echo "Test 5: an organism writing to its standard output does not reach the terminal"
# r0 = 1 (write); r1 = 1 (stdout); r2 = stomach; r3 = 16; SYSCALL; back to the start
out2=$(KA_FOOD=0 timeout 20 "$W" -g $G_WRITE 2 10)
check "writes succeed"              "$(stat ok "$out2") > 0"
check "world output < 2 KB"         "$(KA_FOOD=0 timeout 20 "$W" -g $G_WRITE 2 10 | wc -c) < 2000"

echo "Test 6: event log (KA_EVENTS=1)"
ev=$(KA_EVENTS=1 KA_FOOD=4000 timeout 30 "$W" 4 50)
evcheck=$(python3 -c '
import sys, json
req = {"birth": {"t","id","p","sp"}, "death": {"t","id","cause","age"},
       "census": {"t","alive","species"}, "world": {"t","cap","food_in","eaten","births","syscalls"}}
seen = dropped = bad = census = 0; births = None
for l in sys.stdin:
    if l.startswith("STATS"):
        births = int(l.split("births=")[1].split()[0])
    if not l.startswith("EV "): continue
    try: o = json.loads(l[3:])
    except Exception: bad += 1; continue
    e = o.get("e")
    if e not in req or not req[e] <= o.keys(): bad += 1; continue
    if e == "birth": seen += 1
    if e == "death" and o["cause"] not in ("segv","ill","reaped","other","meteor"): bad += 1
    if e == "census":
        census += 1; counts = [s[1] for s in o["species"]]
        if len(counts) > 12 or counts != sorted(counts, reverse=True): bad += 1
        if any(len(s) != 4 or not isinstance(s[3], int) or s[3] < 0 for s in o["species"]): bad += 1  # food eaten per species
    dropped += o.get("dropped", 0)
ok_births = births is not None and births - 5 <= seen + dropped <= births
print(bad, census, 1 if ok_births else 0, seen, dropped, births)
' <<<"$ev")
read -r ev_bad ev_census ev_births ev_seen ev_dropped ev_total <<<"$evcheck"
check "valid EV lines (JSON + fields)"            "$ev_bad == 0"
check "census every second"                      "$ev_census >= 3"
check "births seen + dropped ≈ births ($ev_seen+$ev_dropped/$ev_total)" "$ev_births == 1"
noev=$(KA_FOOD=4000 timeout 30 "$W" 2 20 | grep -c '^EV ' || true)
check "no EV lines without KA_EVENTS"            "$noev == 0"

echo "Test 7: seasons, variable-length genomes and novelty"
out=$(KA_SEASON_SECS=1 KA_FOOD=4000 timeout 30 "$W" 5 50)
check "at least 3 distinct seasons" "$(grep '^SEASON ' <<<"$out" | sort -u | wc -l) >= 3"
check "new species counted"          "$(stat novel "$out") > 0"
out=$(KA_FOOD=6000 timeout 40 "$W" 20 100)
check "genome lengths vary"             "$(stat len_max "$out") > $(stat len_min "$out")"
check "lengths within [8, 64]"         "$(stat len_min "$out") >= 8 && $(stat len_max "$out") <= 64"

echo "Test 8: visitors take action (KA_GOD_FILE)"
GF=$(mktemp); : > "$GF"
( sleep 2; echo meteor > "$GF"; sleep 1.5; echo feast > "$GF" ) &
god=$(KA_EVENTS=1 KA_FOOD=4000 KA_GOD_FILE="$GF" timeout 30 "$W" 5 100)
wait
check "meteorite announced"                "$(grep -c '\"act\":\"meteor\"' <<<"$god") == 1"
check "the meteorite kills (>= 30 deaths)" "$(grep -c '\"cause\":\"meteor\"' <<<"$god") >= 30"
check "feast announced"                    "$(grep -c '\"act\":\"feast\"' <<<"$god") == 1"
check "the file is emptied after reading"  "$(wc -c < "$GF") == 0"
rm -f "$GF"

echo "Test 9: bug hunting — call log (KA_SYSLOG) and hunter mode (KA_NOVELTY)"
out=$(KA_SYSLOG=1 KA_FOOD=4000 timeout 30 "$W" 3 30)
check "SC lines (latest raw calls)"        "$(grep -c '^SC ' <<<"$out") > 0"
check "SCN lines (new pairs)"              "$(grep -c '^SCN ' <<<"$out") > 0"
hp=$(sed -n 's/^HUNT pairs=\([0-9]*\).*/\1/p' <<<"$out")
check "(call, result) pairs counted"       "${hp:-0} > 0"
out=$(KA_NOVELTY=1 KA_FOOD=4000 timeout 30 "$W" 3 30)
nb=$(sed -n 's/^HUNT .*novelty_bonus=\([0-9]*\).*/\1/p' <<<"$out")
check "hunter mode: bonuses paid"          "${nb:-0} > 0"
out=$(KA_FOOD=4000 timeout 30 "$W" 2 30)
check "without KA_SYSLOG or KA_NOVELTY: no SC/SCN/HUNT lines" "$(grep -cE '^(SC|SCN|HUNT) ' <<<"$out") == 0"

echo "Test 10: arena — several camps of founders, lineage passed on (KA_SEED_FILE)"
SF=$(mktemp)
case "$(uname -m)" in
  x86_64)  printf '# two camps\n1 131111112b333134343434343403090c 5\n2 1111112b3134343434343403090c28 5\n9 130a 2\n' > "$SF" ;;
  aarch64) printf '1 030104010401040104010401131111112b3331343434343434090c 5\n2 030104010401040104010401131111112b3331343434343434090c 5\n9 130a 2\n' > "$SF" ;;
esac
out=$(KA_SEED_FILE="$SF" KA_FOOD=4000 KA_EVENTS=1 timeout 30 "$W" 4 100)
clans=$(sed -n 's/^CLANS//p' <<<"$out")
check "CLANS line present"              "$(grep -c '^CLANS' <<<"$out") == 1"
check "12 founders born"                "$(grep -c '"e":"birth".*"clan"' <<<"$out" | head -1) >= 12"
check "camp 9 (segfault) has died out"  "$(grep -c ' 9=' <<<" $clans") == 0"
c1=$(grep -o ' 1=[0-9]*' <<<" $clans" | cut -d= -f2); c2=$(grep -o ' 2=[0-9]*' <<<" $clans" | cut -d= -f2)
check "camps 1 and 2 add up to the population" "${c1:-0} + ${c2:-0} == $(stat alive "$out")"
check "births carry their camp" "$(grep '"e":"birth"' <<<"$out" | grep -vc '"clan"') == 0"
rm -f "$SF"

echo "Test 11: clean shutdown"
sleep 1
check "no processes left" "$(leftovers) == 0"

echo "Result: $pass ok, $fail failed"
(( fail == 0 ))
