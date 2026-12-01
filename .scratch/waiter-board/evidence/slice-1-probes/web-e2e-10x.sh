#!/usr/bin/env bash
# FB-4 probe: the checked-in browser test passes 10 runs in a row. Exit 0 = 10/10.
cd C:/Hackathon/tkitchen; fails=0
for i in $(seq 1 10); do npx vitest run modules/board-http/tests/web-e2e.test.ts >/dev/null 2>&1 || fails=$((fails+1)); done
echo "web-e2e failures: $fails/10"; [ $fails -eq 0 ]
