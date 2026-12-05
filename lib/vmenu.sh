#!/usr/bin/env bash
# vmenu.sh — shared vicinae menu navigation for userscripts (source, don't run).
#
# Self-test:  bash ~/.config/userscripts/lib/vmenu.sh --test
#
# Gives every multi-level `vicinae dmenu` script the same behaviour as native
# vicinae extensions: Esc goes back one screen, Esc on the first screen closes.
#
# A *screen* is a function that shows one menu and then either:
#   - opens another screen:  `vm_go SCREEN [ARGS…]`  (make it the last command)
#   - goes back:             `return "$VM_BACK"`     (what Esc should do)
#   - shows itself again:    `return "$VM_STAY"`     (e.g. after bad input)
#   - finishes:              return 0 (or anything else)
# Screens are re-run when you come back to them, so they always redraw with
# fresh state. A screen that moves on without showing a menu (e.g. it already
# has its answer from the command line) is skipped when going back, so Esc
# never lands on it and loops forward again.
#
#   screen_main() {
#       local c
#       c=$(printf 'One\nTwo\n' | vm_pick -p "Pick") || return "$VM_BACK"
#       vm_go screen_detail "$c"
#   }
#   screen_detail() {
#       vm_confirm "Do $1?" || return "$VM_BACK"
#       echo "did $1"
#   }
#   vm_nav screen_main
#
# Scripts load this with a one-line fallback, so they still work (Esc simply
# closes) if this file is missing:
#
#   . "$HOME/.config/userscripts/lib/vmenu.sh" 2>/dev/null || {
#       VM_BACK=10 VM_STAY=12; vm_nav() { "$@"; }; vm_go() { "$@"; }
#       vm_pick() { "${VICINAE_BIN:-vicinae}" dmenu "$@" 2>/dev/null; }; }
#
# vm_confirm is only available with this file; the fallback scripts use
# `[[ "$(printf 'No\nYes\n' | vm_pick …)" == Yes ]]`, which works either way.

VM_BACK=10 # a screen returns this to go back (Esc)
VM_NEXT=11 # internal: vm_go returns this to open the next screen
VM_STAY=12 # a screen returns this to be shown again
VM_GAP=0.1 # pause between windows, so vicinae closes one before the next opens

_vm_stack=()
_vm_next=''
# The running screen's "a menu was shown" flag. vm_pick runs inside $(…), a
# subshell, so a variable wouldn't get back: it writes a byte to this fd
# instead, an already-deleted temp file, so nothing is left on disk however
# the script ends (Linux: checked through /proc).
_vm_fd=

# vm_pick [vicinae dmenu flags…] — show stdin as a menu, print the choice
# ($VICINAE_BIN overrides the vicinae binary).
# Fails on Esc or an empty choice, so `|| return "$VM_BACK"` goes back.
vm_pick() {
    local out
    [[ -n "$_vm_fd" ]] && echo 1 >&"$_vm_fd"
    out=$("${VICINAE_BIN:-vicinae}" dmenu "$@" 2>/dev/null) || return 1
    [[ -n "$out" ]] || return 1
    printf '%s\n' "$out"
}

# vm_confirm QUESTION [section-title] — No/Yes menu; succeeds only on Yes.
vm_confirm() {
    [[ "$(printf 'No\nYes\n' | vm_pick -p "$1" -s "${2:-Confirm}")" == Yes ]]
}

# vm_go SCREEN [ARGS…] — open SCREEN on top of the current one.
vm_go() {
    _vm_next=$(printf '%q ' "$@")
    return "$VM_NEXT"
}

# vm_nav SCREEN [ARGS…] — run the screens, starting at SCREEN. Returns when a
# screen finishes (its status), or 0 when Esc backs out of the first screen.
vm_nav() {
    local rc mark flag
    mark=$(mktemp -t vmenu.XXXXXX) || return 1
    exec {_vm_fd}<>"$mark"
    rm -f "$mark"
    flag=/proc/$$/fd/$_vm_fd
    _vm_stack=("$(printf '%q ' "$@")")
    while ((${#_vm_stack[@]})); do
        _vm_next=''
        : >"$flag"
        rc=0
        eval "${_vm_stack[-1]}" || rc=$? # "|| rc=$?" so set -e scripts survive Back
        case $rc in
        "$VM_NEXT")
            if [[ -s "$flag" ]]; then
                _vm_stack+=("$_vm_next")
                sleep "$VM_GAP"
            else # nothing shown: replace it, so going back skips it
                _vm_stack[-1]=$_vm_next
            fi
            ;;
        "$VM_STAY") sleep "$VM_GAP" ;;
        "$VM_BACK")
            unset '_vm_stack[-1]'
            ((${#_vm_stack[@]})) && sleep "$VM_GAP"
            ;;
        *) break ;;
        esac
        rc=0
    done
    exec {_vm_fd}>&-
    _vm_fd=''
    return "$rc"
}

# ---------------------------------------------------------------- self-test ---
# Only when run directly (bash vmenu.sh --test); sourcing defines none of this.
# Every scenario runs in its own bash process against this file, with a fake
# vicinae that answers from a script ("ESC" = Esc, "EMPTY" = Enter on nothing)
# and a timeout, so a navigation loop fails the test instead of hanging.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    set -uo pipefail
    SELF=$(readlink -f -- "$0")
    USERSCRIPTS=$(dirname -- "$(dirname -- "$SELF")")
    # the one-line fallback every script must carry (see the header)
    FALLBACK_LOAD='. "$HOME/.config/userscripts/lib/vmenu.sh" 2>/dev/null || {'
    FALLBACK_SHIM='VM_BACK=10 VM_STAY=12; vm_nav() { "$@"; }; vm_go() { "$@"; }'
    FALLBACK_PICK='vm_pick() { "${VICINAE_BIN:-vicinae}" dmenu "$@" 2>/dev/null; }; }'

    case ${1-} in
    --test) ;;
    *)
        echo "vmenu.sh is a library: source it from a script. To self-test: bash $0 --test" >&2
        exit 2
        ;;
    esac

    if [[ -t 1 ]]; then C_G=$'\e[32m' C_R=$'\e[31m' C_B=$'\e[1m' C_0=$'\e[0m'; else C_G='' C_R='' C_B='' C_0=''; fi
    T_PASS=0 T_FAIL=0
    t_ok() {
        T_PASS=$((T_PASS + 1))
        printf '%s  PASS%s  %s\n' "$C_G" "$C_0" "$1"
    }
    t_bad() {
        T_FAIL=$((T_FAIL + 1))
        printf '%s  FAIL%s  %s\n' "$C_R" "$C_0" "$1"
        printf '          | windows: %s\n          | rc: %s\n' "${T_WIN-}" "${T_RC-}"
        local l
        while IFS= read -r l; do printf '          | %s\n' "$l"; done <<<"${T_OUT-}"
    }
    check() {
        local desc=$1
        shift
        if "$@"; then t_ok "$desc"; else t_bad "$desc"; fi
    }
    header() { printf '\n%s%s%s\n' "$C_B" "$1" "$C_0"; }
    rc_is() { [[ $T_RC == "$1" ]]; }
    win_is() { [[ $T_WIN == "$1" ]]; }
    out_is() { [[ $T_OUT == "$1" ]]; }
    has() { [[ $1 == *"$2"* ]]; }
    no_temp() { [[ -z $(ls -A "$T/tmp") ]]; }

    T=$(mktemp -d)
    trap 'rm -rf "$T"' EXIT
    mkdir -p "$T/tmp"
    # fake vicinae: logs each window's -p prompt, its argv and items; answers
    # from $T/ans one line at a time; out of answers = Esc
    cat >"$T/vicinae" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$VM_T/argv"
p='?'
while (($#)); do case $1 in -p) p=$2; shift ;; esac; shift; done
cat >"$VM_T/items"
printf '%s\n' "$p" >>"$VM_T/log"
echo "noise on stderr" >&2
[[ -s "$VM_T/ans" ]] || exit 1
a=$(head -n 1 "$VM_T/ans"); sed -i 1d "$VM_T/ans"
case $a in ESC) exit 1 ;; EMPTY) exit 0 ;; esac
printf '%s\n' "$a"
STUB
    chmod +x "$T/vicinae"
    # decoy first on PATH: anything that bypasses $VICINAE_BIN lands here (Esc,
    # logged) and never reaches the real launcher on your screen
    mkdir -p "$T/path"
    printf '#!/bin/sh\ncat >/dev/null\necho "REAL-VICINAE-CALLED" >>"$VM_T/log"\nexit 1\n' >"$T/path/vicinae"
    chmod +x "$T/path/vicinae"

    # run ANSWERS BODY — run BODY (bash) in a fresh process that has sourced
    # this file; sets T_OUT (stdout+stderr), T_RC, T_WIN (prompts, "|"-joined)
    run() {
        printf '%b' "$1" >"$T/ans"
        : >"$T/log"
        : >"$T/argv"
        : >"$T/items"
        T_RC=0
        T_OUT=$(cd "$T" && timeout 5 env VM_T="$T" VICINAE_BIN="$T/vicinae" TMPDIR="$T/tmp" PATH="$T/path:$PATH" \
            "$BASH" -c '. "$1" || exit 99; VM_GAP=0; eval "$2"' vmenu-test "$SELF" "$2" 2>&1) || T_RC=$?
        T_WIN=$(paste -sd '|' "$T/log")
    }

    # A → B → C (confirm). Each prints which run it is, to prove redraws.
    SCREENS='
        A() { local c; c=$(printf "a1\na2\n" | vm_pick -p A) || return "$VM_BACK"; vm_go B "$c"; }
        B() { local c; c=$(printf "b1\n" | vm_pick -p "B:$1") || return "$VM_BACK"; vm_go C "$1" "$c"; }
        C() { vm_confirm "C:$1:$2" || return "$VM_BACK"; echo "DONE $1 $2"; }
        P() { vm_go B pass; }                  # moves on without a menu
        P2() { vm_go P; }
    '

    header "vm_pick / vm_confirm / vm_go"
    run 'hello world\n' 'printf "x\n" | vm_pick -n Title -p Prompt -s Sec; echo "rc=$?"'
    check "vm_pick prints the choice (spaces kept), rc 0" eval 'out_is "hello world
rc=0"'
    check "vm_pick passes its flags to 'vicinae dmenu' unchanged" eval '[[ $(cat "$T/argv") == "dmenu -n Title -p Prompt -s Sec" ]]'
    check "vm_pick feeds stdin to vicinae as the list" eval '[[ $(cat "$T/items") == x ]]'
    check "vm_pick hides vicinae's stderr" eval '[[ $T_OUT != *noise* ]]'
    run 'ESC\n' 'echo x | vm_pick -p P; echo "rc=$?"'
    check "vm_pick fails on Esc" eval 'out_is "rc=1"'
    run 'EMPTY\n' 'echo x | vm_pick -p P; echo "rc=$?"'
    check "vm_pick fails on an empty choice" eval 'out_is "rc=1"'
    run 'a\n' 'VICINAE_BIN=/nonexistent/vicinae; echo x | vm_pick -p P; echo "rc=$?"'
    check "vm_pick fails (no crash) when vicinae is missing" eval 'out_is "rc=1" && win_is ""'
    run 'a\n' 'unset VICINAE_BIN; echo x | vm_pick -p P; echo "rc=$?"'
    check "without \$VICINAE_BIN, vm_pick runs 'vicinae' from PATH" eval 'win_is REAL-VICINAE-CALLED && out_is "rc=1"'
    run 'a\n' 'echo x | vm_pick -p P'
    check "vm_pick uses \$VICINAE_BIN" eval 'out_is a && win_is P'
    run 'Yes\n' 'vm_confirm "Sure?"; echo "rc=$?"'
    check "vm_confirm: Yes → success" eval 'out_is "rc=0" && win_is "Sure?"'
    check "vm_confirm lists No first (Enter-by-reflex is safe)" eval '[[ $(paste -sd , "$T/items") == "No,Yes" ]]'
    run 'No\n' 'vm_confirm "Sure?"; echo "rc=$?"'
    check "vm_confirm: No → failure" eval 'out_is "rc=1"'
    run 'ESC\n' 'vm_confirm "Sure?"; echo "rc=$?"'
    check "vm_confirm: Esc → failure" eval 'out_is "rc=1"'
    run '' 'vm_go X 1; echo "rc=$? next=$_vm_next"'
    check "vm_go returns VM_NEXT and records the screen" eval 'out_is "rc=11 next=X 1 "'
    run '' 'echo "$VM_BACK $VM_NEXT $VM_STAY"'
    check "status codes are distinct and not 0/1" eval '[[ $T_OUT == "10 11 12" ]]'

    header "vm_nav: forward, back, close"
    run 'a1\nb1\nYes\n' "$SCREENS"'vm_nav A; echo "rc=$?"'
    check "straight through: A → B → C → done" eval 'win_is "A|B:a1|C:a1:b1" && out_is "DONE a1 b1
rc=0"'
    run 'ESC\n' "$SCREENS"'vm_nav A; echo "rc=$?"'
    check "Esc on the first screen closes, rc 0" eval 'win_is A && out_is "rc=0"'
    run 'a1\nb1\nESC\nb1\nYes\n' "$SCREENS"'vm_nav A'
    check "Esc on C goes back to B (same args), then forward again" eval 'win_is "A|B:a1|C:a1:b1|B:a1|C:a1:b1" && out_is "DONE a1 b1"'
    run 'a1\nb1\nESC\nESC\nESC\n' "$SCREENS"'vm_nav A; echo "rc=$?"'
    check "Esc all the way out: C → B → A → closed" eval 'win_is "A|B:a1|C:a1:b1|B:a1|A" && out_is "rc=0"'
    run 'a1\nESC\na2\nb1\nYes\n' "$SCREENS"'vm_nav A'
    check "back to A, then a different branch" eval 'win_is "A|B:a1|A|B:a2|C:a2:b1" && out_is "DONE a2 b1"'
    run 'a1\nb1\nNo\nESC\nESC\n' "$SCREENS"'vm_nav A; echo "rc=$?"'
    check "'No' on a confirm goes back like Esc" eval 'win_is "A|B:a1|C:a1:b1|B:a1|A" && out_is "rc=0"'
    run 'a1\nEMPTY\nESC\n' "$SCREENS"'vm_nav A; echo "rc=$?"'
    check "an empty choice goes back like Esc" eval 'win_is "A|B:a1|A" && out_is "rc=0"'
    run 'x\nESC\nESC\n' 'n=0
        R() { n=$((n+1)); echo x | vm_pick -p "R$n" >/dev/null || return "$VM_BACK"; vm_go Q; }
        Q() { echo x | vm_pick -p Q >/dev/null || return "$VM_BACK"; }
        vm_nav R'
    check "screens are re-run (redrawn) when you come back to them" eval 'win_is "R1|Q|R2"'

    header "vm_nav: stay, finish, exit codes"
    run 'bad\nbad\nok\n' 'n=0
        S() { local c; n=$((n+1)); c=$(echo x | vm_pick -p "S$n") || return "$VM_BACK"
              [[ $c == ok ]] || return "$VM_STAY"; echo done; }
        vm_nav S; echo "rc=$?"'
    check "VM_STAY shows the same screen again" eval 'win_is "S1|S2|S3" && out_is "done
rc=0"'
    run 'a1\n' 'A() { echo x | vm_pick -p A >/dev/null || return "$VM_BACK"; vm_go F; }
        F() { return 3; }
        vm_nav A; echo "rc=$?"'
    check "a screen's own exit status comes back from vm_nav" eval 'out_is "rc=3"'
    run 'a1\n' 'A() { echo x | vm_pick -p A >/dev/null || return "$VM_BACK"; vm_go F; }
        F() { false; }
        vm_nav A; echo "rc=$?"'
    check "a screen failing with 1 ends navigation with 1 (not Back)" eval 'out_is "rc=1" && win_is A'
    run 'a1\nb1\nYes\n' 'set -euo pipefail; '"$SCREENS"'vm_nav A; echo "after rc=$?"'
    check "forward under set -euo pipefail" eval 'out_is "DONE a1 b1
after rc=0"'
    run 'a1\nb1\nESC\nESC\nESC\n' 'set -euo pipefail; '"$SCREENS"'vm_nav A; echo "after rc=$?"'
    check "Back under set -euo pipefail doesn't kill the script" eval 'win_is "A|B:a1|C:a1:b1|B:a1|A" && out_is "after rc=0"'

    header "vm_nav: arguments"
    run 'go\nESC\ngo\nok\n' '
        args=("sp ace" "q'"'"'uote" "d\"q" "\$HOME" "*" "" $'"'"'new\nline'"'"' "-p" "a;b|c" "\\back")
        A() { echo x | vm_pick -p A >/dev/null || return "$VM_BACK"; vm_go W "${args[@]}"; }
        W() { echo x | vm_pick -p W >/dev/null || return "$VM_BACK"
              [[ $# == ${#args[@]} ]] || { echo "count $#"; return 1; }
              local i=0 a; for a in "$@"; do [[ $a == "${args[i]}" ]] || { echo "arg $i: [$a]"; return 1; }; i=$((i+1)); done
              echo intact; }
        vm_nav A'
    check "awkward args survive forward and back (spaces, quotes, \$, *, empty, newline…)" eval 'win_is "A|W|A|W" && out_is intact'
    run 'ok\n' 'W() { echo x | vm_pick -p W >/dev/null || return "$VM_BACK"; printf "[%s]" "$@"; }
        vm_nav W "first arg" ""'
    check "vm_nav passes args to the first screen" eval 'out_is "[first arg][]"'

    header "vm_nav: screens that show no menu"
    run 'a1\nESC\nESC\n' "$SCREENS"'A() { echo x | vm_pick -p A >/dev/null || return "$VM_BACK"; vm_go P; }; vm_nav A; echo "rc=$?"'
    check "a pass-through screen is skipped going back (A → P → B, Esc → A)" eval 'win_is "A|B:pass|A" && out_is "rc=0"'
    run 'ESC\n' "$SCREENS"'vm_nav P; echo "rc=$?"'
    check "starting on a pass-through: Esc on the next screen closes (no loop)" eval 'win_is "B:pass" && out_is "rc=0"'
    run 'ESC\n' "$SCREENS"'vm_nav P2; echo "rc=$?"'
    check "a chain of pass-throughs is skipped too" eval 'win_is "B:pass" && out_is "rc=0"'
    run 'b1\nESC\nESC\n' "$SCREENS"'vm_nav P; echo "rc=$?"'
    check "pass-through start: B → C, Esc → B, Esc → closed" eval 'win_is "B:pass|C:pass:b1|B:pass" && out_is "rc=0"'
    run '' 'N() { echo finished; }; vm_nav N; echo "rc=$?"'
    check "a screen that finishes without a menu just finishes" eval 'win_is "" && out_is "finished
rc=0"'
    run 'a\nESC\nESC\n' 'A() { echo x | vm_pick -p A >/dev/null || return "$VM_BACK"; vm_go B; }
        B() { vm_confirm "B?" || return "$VM_BACK"; }
        vm_nav A; echo "rc=$?"'
    check "a menu shown only through vm_confirm counts as shown" eval 'win_is "A|B?|A" && out_is "rc=0"'
    run 'a\nESC\nESC\n' 'A() { vm_pick -p A </dev/null >/dev/null || return "$VM_BACK"; vm_go B; }
        B() { echo x | vm_pick -p B >/dev/null || return "$VM_BACK"; }
        vm_nav A; echo "rc=$?"'
    check "a menu whose output is discarded still counts as shown" eval 'win_is "A|B|A" && out_is "rc=0"'

    header "vm_nav: clean-up and timing"
    run 'a1\nb1\nYes\n' "$SCREENS"'vm_nav A >/dev/null; ls /proc/$$/fd | wc -l; vm_nav A >/dev/null; ls /proc/$$/fd | wc -l'
    check "no file descriptor left open after vm_nav" eval '[[ $(sed -n 1p <<<"$T_OUT") == $(sed -n 2p <<<"$T_OUT") ]]'
    run 'a1\nb1\nYes\n' "$SCREENS"'vm_nav A >/dev/null'
    check "no temp file left after finishing" no_temp
    run 'a1\nb1\nESC\nESC\nESC\n' "$SCREENS"'vm_nav A'
    check "no temp file left after Esc all the way out" no_temp
    run 'a1\n' 'A() { echo x | vm_pick -p A >/dev/null || return "$VM_BACK"; vm_go X; }; X() { exit 4; }; vm_nav A'
    check "no temp file left when a screen calls exit" eval 'rc_is 4 && no_temp'
    run 'a1\nb1\nYes\nESC\n' "$SCREENS"'vm_nav A; vm_nav A; echo "rc=$?"'
    check "two vm_nav runs in a row are independent" eval 'win_is "A|B:a1|C:a1:b1|A" && out_is "DONE a1 b1
rc=0"'
    run 'a1\nESC\nESC\n' "$SCREENS"'sleep() { echo "sleep $1" >>"$VM_T/log"; }; VM_GAP=0.1; vm_nav A'
    check "VM_GAP pause between windows, none after the last Esc" eval 'win_is "A|sleep 0.1|B:a1|sleep 0.1|A"'
    run 'bad\nok\n' 'sleep() { echo "sleep $1" >>"$VM_T/log"; }; VM_GAP=0.1
        S() { local c; c=$(echo x | vm_pick -p S) || return "$VM_BACK"; [[ $c == ok ]] || return "$VM_STAY"; }; vm_nav S'
    check "VM_GAP pause before a VM_STAY redraw" eval 'win_is "S|sleep 0.1|S"'

    header "fallback (library missing)"
    run 'a1\nb1\nYes\n' "unset -f vm_nav vm_go vm_pick vm_confirm; ${FALLBACK_LOAD/\$HOME\/.config\/userscripts\/lib\/vmenu.sh//nonexistent/vmenu.sh}
        $FALLBACK_SHIM
        $FALLBACK_PICK
        A() { local c; c=\$(printf 'a1\n' | vm_pick -p A) || return \"\$VM_BACK\"; vm_go B \"\$c\"; }
        B() { local c; c=\$(printf 'b1\n' | vm_pick -p B) || return \"\$VM_BACK\"; echo \"DONE \$1 \$c\"; }
        vm_nav A; echo \"rc=\$?\""
    check "fallback: menus still work" eval 'win_is "A|B" && out_is "DONE a1 b1
rc=0"'
    run 'a1\nESC\n' "unset -f vm_nav vm_go vm_pick vm_confirm; ${FALLBACK_LOAD/\$HOME\/.config\/userscripts\/lib\/vmenu.sh//nonexistent/vmenu.sh}
        $FALLBACK_SHIM
        $FALLBACK_PICK
        A() { local c; c=\$(printf 'a1\n' | vm_pick -p A) || return \"\$VM_BACK\"; vm_go B \"\$c\"; }
        B() { local c; c=\$(printf 'b1\n' | vm_pick -p B) || return \"\$VM_BACK\"; echo \"DONE\"; }
        vm_nav A; echo end"
    check "fallback: Esc simply closes (no loop, no error)" eval 'win_is "A|B" && out_is end'

    header "scripts using this library"
    # squash TEXT — drop whitespace and ";" so a formatter's line breaks and
    # indentation don't matter, only the code itself
    squash() { tr -d ' \t\n;' <<<"$1"; }
    # fallback_block FILE — the fallback block, from the load line to its
    # closing brace, squashed (empty if missing)
    fallback_block() {
        squash "$(awk -v want="$FALLBACK_LOAD" '
            !on && index($0, want) { on = 1 }
            on { print; t = $0; o = gsub(/\{/, "", t); t = $0; c = gsub(/\}/, "", t); d += o - c; if (d <= 0) exit }
        ' "$1")"
    }
    users=()
    for f in "$USERSCRIPTS"/bin/*; do
        [[ -f $f && $f != "$SELF" ]] && grep -q 'lib/vmenu.sh' "$f" && users+=("$f")
    done
    check "found scripts that use vmenu (${#users[@]})" eval '((${#users[@]} > 0))'
    for f in "${users[@]}"; do
        n=${f##*/}
        T_OUT=$(bash -n "$f" 2>&1) T_RC=$? T_WIN=''
        check "$n: parses (bash -n)" rc_is 0
        T_OUT='expected, in this order:'$'\n'"$FALLBACK_LOAD"$'\n'"$FALLBACK_SHIM"$'\n'"$FALLBACK_PICK"
        check "$n: has the standard fallback lines (any formatting)" eval '[[ "$(fallback_block "$f")" == "$(squash "$FALLBACK_LOAD$FALLBACK_SHIM$FALLBACK_PICK")" ]]'
        T_OUT=$(grep -n 'vm_go[^#]*&&' "$f")
        check "$n: no 'vm_go … &&' (vm_go returns non-zero on purpose)" eval '[[ -z $T_OUT ]]'
    done

    printf '\n%s%d passed, %d failed%s\n' "$C_B" "$T_PASS" "$T_FAIL" "$C_0"
    ((T_FAIL == 0))
    exit
fi
