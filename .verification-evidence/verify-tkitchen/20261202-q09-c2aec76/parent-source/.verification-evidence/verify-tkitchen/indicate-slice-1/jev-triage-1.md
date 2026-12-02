# Jev worth-fixing triage, round 1

### FB-1
{
  "candidateId": "fix-now",
  "confidence": 1,
  "probabilities": {
    "fix-now": 1,
    "ticket-later": 0,
    "accept-residual": 0
  },
  "selectedCandidate": {
    "id": "fix-now",
    "description": "the fix session fixes it in this slice, and the slice stays open until it is verified.",
    "risk": "read",
    "requiresConfirmation": false
  },
  "advisoryStatus": "recommended",
  "reasons": [
    "The recommendation meets the configured confidence and risk policy."
  ],
  "model": "jev-1.14.0",
  "usage": {
    "input_tokens": 974,
    "output_tokens": 46
  },
  "disclaimer": "This is a semantic recommendation, not authorization or proof. The caller must validate current state, perm

### FB-2
{
  "candidateId": "fix-now",
  "confidence": 1,
  "probabilities": {
    "fix-now": 1,
    "ticket-later": 0,
    "accept-residual": 0
  },
  "selectedCandidate": {
    "id": "fix-now",
    "description": "the fix session fixes it in this slice, and the slice stays open until it is verified.",
    "risk": "read",
    "requiresConfirmation": false
  },
  "advisoryStatus": "recommended",
  "reasons": [
    "The recommendation meets the configured confidence and risk policy."
  ],
  "model": "jev-1.14.0",
  "usage": {
    "input_tokens": 959,
    "output_tokens": 46
  },
  "disclaimer": "This is a semantic recommendation, not authorization or proof. The caller must validate current state, perm

### FB-3
{
  "candidateId": "fix-now",
  "confidence": 0.64,
  "probabilities": {
    "fix-now": 0.76,
    "ticket-later": 0.23,
    "accept-residual": 0.01
  },
  "selectedCandidate": {
    "id": "fix-now",
    "description": "the fix session fixes it in this slice, and the slice stays open until it is verified.",
    "risk": "read",
    "requiresConfirmation": false
  },
  "advisoryStatus": "low_confidence",
  "reasons": [
    "Confidence 0.640 is below the configured minimum 0.800."
  ],
  "model": "jev-1.14.0",
  "usage": {
    "input_tokens": 1003,
    "output_tokens": 46
  },
  "disclaimer": "This is a semantic recommendation, not authorization or proof. The caller must validate current state, 

### FB-4
{
  "candidateId": "fix-now",
  "confidence": 0.98,
  "probabilities": {
    "fix-now": 0.99,
    "ticket-later": 0.01,
    "accept-residual": 0
  },
  "selectedCandidate": {
    "id": "fix-now",
    "description": "the fix session fixes it in this slice, and the slice stays open until it is verified.",
    "risk": "read",
    "requiresConfirmation": false
  },
  "advisoryStatus": "recommended",
  "reasons": [
    "The recommendation meets the configured confidence and risk policy."
  ],
  "model": "jev-1.14.0",
  "usage": {
    "input_tokens": 956,
    "output_tokens": 46
  },
  "disclaimer": "This is a semantic recommendation, not authorization or proof. The caller must validate current st

### FB-5
{
  "candidateId": "ticket-later",
  "confidence": 0.62,
  "probabilities": {
    "fix-now": 0.25,
    "ticket-later": 0.75,
    "accept-residual": 0
  },
  "selectedCandidate": {
    "id": "ticket-later",
    "description": "a wayfinder ticket (or a comment on the owning ticket) carries it, and the slice closes with a known gap.",
    "risk": "read",
    "requiresConfirmation": false
  },
  "advisoryStatus": "low_confidence",
  "reasons": [
    "Confidence 0.620 is below the configured minimum 0.800."
  ],
  "model": "jev-1.14.0",
  "usage": {
    "input_tokens": 935,
    "output_tokens": 47
  },
  "disclaimer": "This is a semantic recommendation, not authorization or proof. The caller must

### FB-6
{
  "candidateId": "fix-now",
  "confidence": 0.35,
  "probabilities": {
    "fix-now": 0.57,
    "ticket-later": 0.42,
    "accept-residual": 0.01
  },
  "selectedCandidate": {
    "id": "fix-now",
    "description": "the fix session fixes it in this slice, and the slice stays open until it is verified.",
    "risk": "read",
    "requiresConfirmation": false
  },
  "advisoryStatus": "low_confidence",
  "reasons": [
    "Confidence 0.350 is below the configured minimum 0.800."
  ],
  "model": "jev-1.14.0",
  "usage": {
    "input_tokens": 940,
    "output_tokens": 46
  },
  "disclaimer": "This is a semantic recommendation, not authorization or proof. The caller must validate current state, p

### FB-7
{
  "candidateId": "fix-now",
  "confidence": 0.3,
  "probabilities": {
    "fix-now": 0.53,
    "ticket-later": 0.41,
    "accept-residual": 0.06
  },
  "selectedCandidate": {
    "id": "fix-now",
    "description": "the fix session fixes it in this slice, and the slice stays open until it is verified.",
    "risk": "read",
    "requiresConfirmation": false
  },
  "advisoryStatus": "low_confidence",
  "reasons": [
    "Confidence 0.300 is below the configured minimum 0.800."
  ],
  "model": "jev-1.14.0",
  "usage": {
    "input_tokens": 912,
    "output_tokens": 46
  },
  "disclaimer": "This is a semantic recommendation, not authorization or proof. The caller must validate current state, pe