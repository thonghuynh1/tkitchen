$env:DST_SEED = '7'
$env:DST_TRACE_OUT = Join-Path $PSScriptRoot 'waiter-trace-7.jsonl'
node --experimental-strip-types C:/Hackathon/tstack/app/worker.ts --journal C:/Users/920287/.pi/agent/tstack/tstack.db run-check --fresh --timeout 75 -- npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts --reporter=verbose
exit $LASTEXITCODE
