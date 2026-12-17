#!/usr/bin/env bash
# Install as root, outside the mutable checkout. Only manage the Workbench location.
set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

snippet=/etc/nginx/snippets/hermes-workbench.conf
upstream=/etc/nginx/conf.d/hermes-workbench-upstream.conf
group=hermes_workbench_release
direct='^[[:space:]]*proxy_pass[[:space:]]+http://127[.]0[.]0[.]1:8793/[[:space:]]*;[[:space:]]*$'
managed="^[[:space:]]*proxy_pass[[:space:]]+http://$group/[[:space:]]*;[[:space:]]*$"

slot() { [[ "$1" =~ ^879[345]$ ]]; }

current() {
    if grep -Eq "$managed" "$snippet"; then
        read -r hash label primary standby extra <"$upstream"
        [[ "$hash $label" == '# workbench-slots' && -z "$extra" ]]
        slot "$primary"
        [[ "$standby" == 0 ]] || slot "$standby"
        printf '%s %s\n' "$primary" "$standby"
    elif grep -Eq "$direct" "$snippet" && [[ ! -e "$upstream" ]]; then
        printf '8793 0\n'
    else
        echo 'Workbench proxy layout is not recognized' >&2
        return 1
    fi
}

[[ $(id -u) == 0 ]] || { echo 'Run the installed proxy helper as root' >&2; exit 1; }
exec 9>/run/lock/hermes-workbench-proxy.lock
flock -x 9

if [[ $# == 1 && "$1" == status ]]; then
    current
    exit
fi

if [[ $# != 3 || "$1" != set ]] || ! slot "$2" ||
   { [[ "$3" != 0 ]] && ! slot "$3"; } || [[ "$2" == "$3" ]]; then
    echo 'Usage: workbench-proxy-switch status | set PRIMARY STANDBY' >&2
    exit 2
fi
current >/dev/null
primary=$2
standby=$3
work=$(mktemp -d /etc/nginx/.workbench-switch.XXXXXXXX)
modified=0
complete=0

cleanup() {
    local code=$?
    if (( modified && ! complete )); then
        set +e
        mv -fT -- "$work/old-snippet" "$snippet"
        if [[ -f "$work/old-upstream" ]]; then
            mv -fT -- "$work/old-upstream" "$upstream"
        else
            rm -f -- "$upstream"
        fi
        nginx -t -q && systemctl reload nginx
    fi
    rm -rf -- "$work"
    return "$code"
}
trap cleanup EXIT

cp -p -- "$snippet" "$work/old-snippet"
if [[ -f "$upstream" ]]; then cp -p -- "$upstream" "$work/old-upstream"; fi
{
    printf '# workbench-slots %s %s\nupstream %s {\n' "$primary" "$standby" "$group"
    printf '    server 127.0.0.1:%s max_fails=1 fail_timeout=5s;\n' "$primary"
    if [[ "$standby" != 0 ]]; then
        printf '    server 127.0.0.1:%s backup;\n' "$standby"
    fi
    printf '}\n'
} >"$work/upstream"

awk -v direct="$direct" -v managed="$managed" -v group="$group" '
    $0 ~ direct {
        count++
        print "    proxy_pass http://" group "/;"
        print "    proxy_connect_timeout 2s;"
        print "    proxy_next_upstream error timeout http_502 http_503 http_504;"
        print "    proxy_next_upstream_tries 2;"
        next
    }
    $0 ~ managed { count++ }
    { print }
    END { if (count != 1) exit 1 }
' "$snippet" >"$work/snippet"
chmod 644 "$work/upstream" "$work/snippet"
modified=1
mv -fT -- "$work/upstream" "$upstream"
mv -fT -- "$work/snippet" "$snippet"
nginx -t -q
systemctl reload nginx
complete=1
printf '%s %s\n' "$primary" "$standby"
