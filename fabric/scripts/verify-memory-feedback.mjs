import assert from "node:assert/strict";

const HTTP_OK = 200;
const FIRST = 0;
const ONE = 1;
const FEEDBACK_WINDOW = 7;
const SAMPLE_PATTERN = "mcp:tstack_wait_events:backgrounded_timeout";
const SAMPLE_STATION = "wk123456";

function samplePatternRow(sampleSid) {
  return {
    count: ONE,
    is_open: true,
    key: SAMPLE_PATTERN,
    last_seen: "2027-01-01T00:01:00Z",
    occurrences: [
      { args: "", result: "timeout", session_uuid: sampleSid, short_id: "11111111", ts: "2027-01-01T00:01:00Z" },
    ],
    regressed_count: FIRST,
    resolved_at: null,
    sample_summary: "timeout",
    sessions: [{ session_uuid: sampleSid, short_id: "11111111" }],
    severity: "warning",
    steering: "use wait_events",
    title: "tstack_wait_events timeout",
    verdict: null,
  };
}

function sampleStationRow() {
  return {
    branch: "feat/demo",
    brief: "demo brief",
    ended_at: "2027-01-01T00:01:00Z",
    model: "claude-sonnet",
    outcome: "completed",
    repo: "demo",
    result: "done",
    severity: "success",
    short_id: SAMPLE_STATION,
    source: "tstack-worker",
    started_at: "2027-01-01T00:00:00Z",
    total_msgs: ONE,
    user_msgs: ONE,
    verdict: null,
    worker_key: SAMPLE_STATION,
  };
}

function sampleFeedbackSnapshot(sampleSid) {
  return {
    synced_by: "HOME-PC",
    updated_at: "2027-01-01T00:02:00Z",
    version: ONE,
    windows: {
      7: {
        days: FEEDBACK_WINDOW,
        patterns: [samplePatternRow(sampleSid)],
        scorecard: [],
        totals: {
          open_occurrences: ONE,
          open_patterns: ONE,
          poll_calls: FIRST,
          resolved_patterns: FIRST,
          start_calls: ONE,
          steering_sessions: FIRST,
          wait_calls: ONE,
          wait_errors: ONE,
          workers_count: ONE,
        },
        workers: [sampleStationRow()],
      },
    },
  };
}

async function verifyFeedbackWriteBack(fetchJson, baseUrl) {
  const patRes = await fetchJson(`${baseUrl}/memory/api/workers/pattern`, {
    body: JSON.stringify({ pattern_key: SAMPLE_PATTERN, resolved: true, verdict: "fix_mcp" }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  assert.equal(patRes.status, HTTP_OK);
  const sRes = await fetchJson(`${baseUrl}/memory/api/workers/verdict`, {
    body: JSON.stringify({ verdict: "good", worker_key: SAMPLE_STATION }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  assert.equal(sRes.status, HTTP_OK);
  const getRes = await fetchJson(`${baseUrl}/memory/api/workers?days=7`);
  assert.equal(getRes.status, HTTP_OK);
  assert.equal(getRes.body.patterns[FIRST].verdict, "fix_mcp");
  assert.equal(getRes.body.patterns[FIRST].is_open, false);
  assert.equal(getRes.body.totals.resolved_patterns, ONE);
  assert.equal(getRes.body.workers[FIRST].verdict, "good");
}

export { sampleFeedbackSnapshot, verifyFeedbackWriteBack };
